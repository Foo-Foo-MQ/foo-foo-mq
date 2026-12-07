const StateMachine = require('./stateMachine');
const publishLog = require('./publishLog');
const exLog = require('./log.js')('rabbot.exchange');
const format = require('util').format;
const defer = require('./defer');

/* log
  * `rabbot.exchange`
    * `debug`:
      * release called
    * publish called
    * `warn`:
      * exchange was released with unconfirmed messages
    * on publish to released exchange
    * publish is rejected because exchange has reached the limit because of pending connection
 */

function unhandle (handlers) {
  handlers.forEach((handle) =>
    handle.unsubscribe()
  );
}

const Factory = function (options, connection, topology, serializers, exchangeFn) {
  // allows us to optionally provide a mock
  exchangeFn = exchangeFn || require('./amqp/exchange');
  const machine = Object.assign(new StateMachine(), {
    name: options.name,
    type: options.type,
    publishTimeout: options.publishTimeout || 0,
    replyTimeout: options.replyTimeout || 0,
    limit: (options.limit || 100),
    publisher: undefined,
    releasers: [],
    deferred: [],
    published: publishLog(),

    _define: function (exchange, stateOnDefined) {
      function onDefinitionError (err) {
        this.failedWith = err;
        this.transition('failed');
      }
      function onDefined () {
        this.transition(stateOnDefined);
      }
      exchange.define()
        .then(onDefined.bind(this), onDefinitionError.bind(this));
    },

    _listen: function () {
      connection.on('unreachable', function (err) {
        err = err || new Error('Could not establish a connection to any known nodes.');
        this._onFailure(err);
        this.transition('unreachable');
      }.bind(this));
    },

    _onAcquisition: function (transitionTo, exchange) {
      const handlers = [];

      handlers.push(exchange.channel.once('released', function () {
        this.handle('released', exchange);
      }.bind(this)));

      handlers.push(exchange.channel.once('closed', function () {
        this.handle('closed', exchange);
      }.bind(this)));

      function cleanup () {
        unhandle(handlers);
        exchange.release()
          .then(function () {
            this.transition('released');
          }.bind(this)
          );
      }

      function onCleanupError () {
        const count = this.published.count();
        if (count > 0) {
          exLog.warn("%s exchange '%s', connection '%s' was released with %d messages unconfirmed",
            this.type,
            this.name,
            connection.name,
            count);
        }
        cleanup.bind(this)();
      }

      const releaser = function () {
        return this.published.onceEmptied()
          .then(cleanup.bind(this), onCleanupError.bind(this));
      }.bind(this);

      const publisher = function (message) {
        return exchange.publish(message);
      };

      this.publisher = publisher;
      this.releasers.push(releaser);
      this._define(exchange, transitionTo);
    },

    _onClose: function () {
      exLog.info(`Rejecting ${this.published.count()} published messages`);
      this.published.reset();
    },

    _onFailure: function (err) {
      this.failedWith = err;
      this.deferred.forEach((x) => x(err));
      this.deferred = [];
      this.published.reset();
    },

    _removeDeferred: function (reject) {
      const index = this.deferred.indexOf(reject);
      if (index >= 0) {
        this.deferred.splice(index, 1);
      }
    },

    _release: function (closed) {
      const release = this.releasers.shift();
      if (release) {
        return release(closed);
      } else {
        return Promise.resolve();
      }
    },

    check: function () {
      const deferred = defer();
      this.handle('check', deferred);
      return deferred.promise;
    },

    reconnect: function () {
      if (/releas/.test(this.state)) {
        this.transition('initializing');
      }
      return this.check();
    },

    release: function () {
      exLog.debug('Release called on exchange %s - %s (%d messages pending)', this.name, connection.name, this.published.count());
      return new Promise(function (resolve) {
        this.once('released', function () {
          resolve();
        });
        this.handle('release');
      }.bind(this));
    },

    publish: function (message) {
      if (this.state !== 'ready' && this.published.count() >= this.limit) {
        exLog.warn("Exchange '%s' has reached the limit of %d messages waiting on a connection",
          this.name,
          this.limit
        );
        return Promise.reject(new Error('Exchange has reached the limit of messages waiting on a connection'));
      }
      const publishTimeout = message.timeout || options.publishTimeout || message.connectionPublishTimeout || 0;
      return new Promise(function (resolve, reject) {
        let timeout;
        let timedOut;
        let failedSub = null;
        let closedSub = null;
        if (publishTimeout > 0) {
          timeout = setTimeout(function () {
            timedOut = true;
            onRejected.bind(this)(new Error('Publish took longer than configured timeout'));
          }.bind(this), publishTimeout);
        }
        function onPublished () {
          resolve();
          this._removeDeferred(reject);
          failedSub.unsubscribe();
          closedSub.unsubscribe();
        }
        function onRejected (err) {
          reject(err);
          this._removeDeferred(reject);
          failedSub.unsubscribe();
          closedSub.unsubscribe();
        }
        const op = function (err) {
          if (err) {
            onRejected.bind(this)(err);
          } else {
            if (timeout) {
              clearTimeout(timeout);
              timeout = null;
            }
            if (!timedOut) {
              return this.publisher(message)
                .then(onPublished.bind(this), onRejected.bind(this));
            }
          }
        }.bind(this);
        failedSub = this.once('failed', (err) => {
          onRejected.bind(this)(err);
        });
        // the 'closed' event carries no error, so in-flight publishes need one of their own
        closedSub = this.once('closed', () => {
          onRejected.bind(this)(new Error(format("Exchange '%s' on connection '%s' was closed before the publish was confirmed", this.name, connection.name)));
        });
        this.deferred.push(reject);
        this.handle('publish', op);
      }.bind(this));
    },

    retry: function () {
      this.transition('initializing');
    }
  });

  machine._start(`exchange:${options.name}`, 'setup', {
    closed: {
      _onEnter: ({ ctx }) => {
        ctx._onClose();
        ctx.emit('closed');
      },
      check: ({ ctx, defer }) => {
        defer({ until: 'ready' });
        ctx.transition('initializing');
      },
      publish: ({ ctx, defer }) => {
        defer({ until: 'ready' });
        ctx.transition('initializing');
      }
    },
    failed: {
      _onEnter: ({ ctx }) => {
        ctx._onFailure(ctx.failedWith);
        ctx.emit('failed', ctx.failedWith);
      },
      check: ({ ctx }, deferred) => {
        deferred.reject(ctx.failedWith);
        ctx.emit('failed', ctx.failedWith);
      },
      release: ({ ctx }, exchange) => {
        ctx._release(exchange)
          .then(() => {
            ctx.transition('released');
          });
      },
      publish: ({ ctx }, op) => {
        op(ctx.failedWith);
      }
    },
    initializing: {
      _onEnter: ({ ctx }) => {
        exchangeFn(options, topology, ctx.published, serializers)
          .then((exchange) => {
            ctx.handle('acquired', exchange);
          });
      },
      acquired: ({ ctx }, exchange) => {
        ctx._onAcquisition('ready', exchange);
      },
      check: ({ defer }) => {
        defer({ until: 'ready' });
      },
      closed: ({ defer }) => {
        defer({ until: 'ready' });
      },
      release: ({ defer }) => {
        defer({ until: 'ready' });
      },
      released: 'initializing',
      publish: ({ defer }) => {
        defer({ until: 'ready' });
      }
    },
    ready: {
      _onEnter: ({ ctx }) => {
        ctx.emit('defined');
      },
      check: ({ ctx }, deferred) => {
        deferred.resolve();
        ctx.emit('defined');
      },
      release: ({ ctx, defer }) => {
        defer({ until: 'released' });
        ctx.transition('releasing');
      },
      closed: 'closed',
      released: ({ defer }) => {
        defer({ until: 'releasing' });
      },
      publish: (args, op) => {
        op();
      }
    },
    releasing: {
      _onEnter: ({ ctx }) => {
        ctx._release()
          .then(() => {
            ctx.transition('released');
          });
      },
      publish: ({ defer }) => {
        defer({ until: 'released' });
      },
      release: ({ defer }) => {
        defer({ until: 'released' });
      }
    },
    released: {
      _onEnter: ({ ctx }) => {
        ctx.emit('released');
      },
      check: ({ defer }) => {
        defer({ until: 'ready' });
      },
      release: ({ ctx }) => {
        ctx.emit('released');
      },
      publish: ({ ctx }, op) => {
        exLog.warn("Publish called on exchange '%s' after connection was released intentionally. Released connections must be re-established explicitly.", ctx.name);
        op(new Error(format("Cannot publish to exchange '%s' after intentionally closing its connection", ctx.name)));
      }
    },
    setup: {
      _onEnter: ({ ctx }) => {
        ctx._listen();
        ctx.transition('initializing');
      },
      publish: ({ defer }) => {
        defer({ until: 'ready' });
      }
    },
    unreachable: {
      _onEnter: ({ ctx }) => {
        ctx.emit('failed', ctx.failedWith);
      },
      check: ({ ctx }, deferred) => {
        deferred.reject(ctx.failedWith);
        ctx.emit('failed', ctx.failedWith);
      },
      publish: ({ ctx }, op) => {
        op(ctx.failedWith);
      }
    }
  });

  connection.addExchange(machine);
  return machine;
};

module.exports = Factory;
