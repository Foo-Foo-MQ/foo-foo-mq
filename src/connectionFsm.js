const StateMachine = require('./stateMachine');
const format = require('util').format;
const log = require('./log.js')('rabbot.connection');
const defer = require('./defer');

/* events emitted:
  'closing' - close is initiated by user
  'closed' - initiated close has completed
  'connecting' - connection initiated
  'connected' - connection established
  'reconnected' - lost connection recovered
  'failed' - connection lost
  'unreachable' - no end points could be reached within threshold
  'return' - published message was returned by AMQP
  'channel.failed' - a channel failed while the connection was established
*/

/* logs:
    * `rabbot.connection`
    * `debug`:
      * on successful acquisition of a new channel
    * `info`:
      * user initiated close started
      * user initiated close completed
    * `warn`:
      * attempt to acquire a channel during user initiated connection close
      * attempt to acquire a channel on a user-closed connection
      * channel failure while connected
    * `error`:
      * on failed channel creation
      * failed reconnection
*/

const Connection = function (options, connectionFn, channelFn) {
  channelFn = channelFn || require('./amqp/channel');
  connectionFn = connectionFn || require('./amqp/connection');

  let connection;
  let queues = [];
  let exchanges = [];
  const channels = {};

  const machine = Object.assign(new StateMachine(), {
    name: options.name || 'default',
    connected: false,
    consecutiveFailures: 0,
    connectTimeout: undefined,
    failAfter: (options.failAfter || 60) * 1000,

    _closer: function () {
      connection.close();
    },

    _getChannel: function (name, confirm, context) {
      let channel = channels[name];
      if (!channel || /releas/.test(channel.state)) {
        return new Promise((resolve) => {
          channel = channelFn.create(connection, name, confirm);
          channels[name] = channel;
          channel.on('acquired', () => {
            this._onChannel(name, context, channel);
            resolve(channel);
          });
          channel.on('return', (raw) => {
            this.emit('return', raw);
          });
          channel.on('failed', (err) => {
            this._onChannelFailed(name, context, err);
          });
        });
      } else {
        return Promise.resolve(channel);
      }
    },

    _onChannel: function (name, context, channel) {
      log.debug("Acquired channel '%s' on '%s' successfully for '%s'", name, this.name, context);
      return channel;
    },

    _onChannelFailed: function (name, context, error) {
      // channel failures while the connection itself is down are a consequence
      // of the connection failure, which is already reported via 'failed'
      if (this.state !== 'connected') {
        return;
      }
      log.warn("Channel '%s' on '%s' for '%s' failed with %s", name, this.name, context, error);
      this.emit('channel.failed', {
        connectionName: this.name,
        channelName: name,
        context,
        error
      });
    },

    _onChannelFailure: function (name, context, error) {
      log.error("Failed to create channel '%s' on '%s' for '%s' with %s", name, this.name, error);
      return Promise.reject(error);
    },

    _reconnect: function () {
      const keys = Object.keys(channels);
      const reacquisitions = keys.map((channelName) =>
        new Promise((resolve) => {
          const channel = channels[channelName];
          channel.once('acquired', function () {
            resolve(channel);
          });
          channel.acquire();
        })
      );

      function reacquired () {
        this.emit('reconnected');
      }

      function reacquireFailed (err) {
        log.error("Could not complete reconnection of '%s' due to %s", err);
        this.transition('failed');
        this.handle('failed', err);
      }

      Promise.all(reacquisitions)
        .then(
          reacquired.bind(this),
          reacquireFailed.bind(this)
        );
    },

    _replay: function (ev) {
      return function (x) {
        this.handle(ev, x);
      }.bind(this);
    },

    // A queue or exchange that is recreated (e.g. while rebuilding topology after a reconnect)
    // replaces the earlier one with the same name. Otherwise the stale one, which never
    // releases, would stay registered here and make close/shutdown wait on it forever.
    addQueue: function (queue) {
      queues = queues.filter((q) => q.name !== queue.name).concat(queue);
    },

    addExchange: function (exchange) {
      exchanges = exchanges.filter((e) => e.name !== exchange.name).concat(exchange);
    },

    clearConnectionTimeout: function () {
      if (this.connectionTimeout) {
        clearTimeout(this.connectionTimeout);
        this.connectionTimeout = null;
      }
    },

    getChannel: function (name, confirm, context) {
      const deferred = defer();
      this.handle('channel', {
        name,
        confirm,
        context,
        deferred
      });
      return deferred.promise;
    },

    close: function (reset) {
      log.info("Close initiated on connection '%s'", this.name);
      const deferred = defer();
      this.handle('close', deferred);
      return deferred.promise
        .then(function () {
          if (reset) {
            queues = [];
            exchanges = [];
          }
        });
    },

    connect: function () {
      this.consecutiveFailures = 0;
      const deferred = defer();
      this.handle('connect', deferred);
      return deferred.promise;
    },

    lastError: function () {
      return connection.lastError;
    },

    setConnectionTimeout: function () {
      if (!this.connectionTimeout) {
        this.connectionTimeout = setTimeout(() => {
          this.transition('unreachable');
        }, this.failAfter);
      }
    }
  });
  options.name = machine.name;

  machine._start(`connection:${machine.name}`, 'initializing', {
    initializing: {
      _onEnter: ({ ctx }) => {
        connection = connectionFn(options);
        ctx.setConnectionTimeout();
        connection.on('acquiring', ctx._replay('acquiring'));
        connection.on('acquired', ctx._replay('acquired'));
        connection.on('failed', ctx._replay('failed'));
        connection.on('closed', ctx._replay('closed'));
        connection.on('released', ctx._replay('released'));
      },
      acquiring: 'connecting',
      acquired: 'connected',
      channel: ({ defer }) => {
        defer({ until: 'connected' });
      },
      close: ({ ctx, defer }) => {
        defer({ until: 'connected' });
        ctx.transition('connected');
      },
      connect: ({ ctx, defer }) => {
        defer({ until: 'connected' });
        ctx.transition('connecting');
      },
      failed: ({ ctx, defer }) => {
        defer();
        ctx.transition('connecting');
      }
    },
    connecting: {
      _onEnter: ({ ctx }) => {
        ctx.setConnectionTimeout();
        connection.acquire()
          .then(null, function () {});
        ctx.emit('connecting');
      },
      acquired: 'connected',
      channel: ({ defer }) => {
        defer({ until: 'connected' });
      },
      close: ({ defer }) => {
        defer();
      },
      connect: ({ defer }) => {
        defer({ until: 'connected' });
      },
      failed: ({ ctx, defer }) => {
        defer({ until: 'failed' });
        ctx.transition('failed');
      }
    },
    connected: {
      _onEnter: ({ ctx }) => {
        ctx.clearConnectionTimeout();
        ctx.uri = connection.item.uri;
        ctx.consecutiveFailures = 0;
        if (ctx.connected) {
          ctx._reconnect();
        }
        ctx.connected = true;
        ctx.emit('connected', connection);
      },
      acquired: ({ defer }) => {
        defer({ until: 'connecting' });
      },
      channel: ({ ctx }, request) => {
        ctx._getChannel(request.name, request.confirm, request.context)
          .then(
            request.deferred.resolve,
            request.deferred.reject
          );
      },
      close: ({ ctx, defer }) => {
        defer({ until: 'closed' });
        ctx.transition('closing');
      },
      connect: ({ ctx }, deferred) => {
        deferred.resolve();
        ctx.emit('already-connected', connection);
      },
      failed: ({ ctx, defer }) => {
        defer({ until: 'failed' });
        ctx.transition('failed');
      },
      closed: 'connecting'
    },
    closed: {
      _onEnter: ({ ctx }) => {
        ctx.clearConnectionTimeout();
        log.info('Close on connection \'%s\' resolved', ctx.name);
        ctx.emit('closed', {});
      },
      acquiring: 'connecting',
      channel: ({ defer }) => {
        log.warn("Channel '%s' on '%s' was requested for '%s' which was closed by user. Request will be deferred until connection is re-established explicitly by user.");
        defer({ until: 'connected' });
      },
      close: ({ ctx }, deferred) => {
        deferred.resolve();
        connection.release();
        ctx.emit('closed');
      },
      connect: ({ ctx, defer }) => {
        defer({ until: 'connected' });
        ctx.transition('connecting');
      },
      failed: ({ ctx, defer }) => {
        defer({ until: 'failed' });
        ctx.transition('failed');
      }
    },
    closing: {
      _onEnter: ({ ctx }) => {
        ctx.emit('closing');
        const closeList = queues.concat(exchanges);
        if (closeList.length) {
          Promise
            .all(closeList.map((channel) => channel.release()))
            .then(() => ctx._closer());
        } else {
          ctx._closer();
        }
      },
      channel: ({ ctx }, request) => {
        log.warn("Channel '%s' on '%s' was requested for '%s' during user initiated close. Request will be rejected.");
        request.deferred.reject(new Error(
          format("Illegal request for channel '%s' during close of connection '%s' initiated by user",
            request.name,
            ctx.name
          )
        ));
      },
      connect: ({ defer }) => {
        defer({ until: 'closed' });
      },
      close: ({ defer }) => {
        defer({ until: 'closed' });
      },
      closed: 'closed',
      released: 'closed'
    },
    failed: {
      _onEnter: ({ ctx }) => {
        ctx.setConnectionTimeout();
        ctx.consecutiveFailures++;
        const tooManyFailures = ctx.consecutiveFailures >= options.retryLimit;
        if (tooManyFailures) {
          ctx.transition('unreachable');
        }
      },
      failed: ({ ctx }, err) => {
        ctx.emit('failed', err);
      },
      acquiring: 'connecting',
      channel: ({ defer }) => {
        defer({ until: 'connected' });
      },
      close: ({ ctx }, deferred) => {
        deferred.resolve();
        connection.release();
        ctx.emit('closed');
      },
      connect: ({ ctx, defer }) => {
        defer({ until: 'connected' });
        ctx.transition('connecting');
      }
    },
    unreachable: {
      _onEnter: ({ ctx }) => {
        ctx.clearConnectionTimeout();
        connection
          .release()
          .then(() => {
            ctx.emit('unreachable');
          });
      },
      close: ({ ctx }, deferred) => {
        // the underlying connection was already released on entering unreachable,
        // so there is nothing left to tear down
        deferred.resolve();
        ctx.transition('closed');
      },
      connect: ({ ctx }) => {
        ctx.consecutiveFailures = 0;
        ctx.transition('connecting');
      }
    }
  });

  return machine;
};

module.exports = Connection;
