// This is probably not a true monad, but it seems close based on my current understanding.

const StateMachine = require('../stateMachine');
const log = require('../log.js')('foo-foo-mq');
let staticId = 0;

/* state definitions
  acquiring - waiting to get back a connection or channel
  acquired - an open connection or channel was established
  closed - the broker closed the channel or connection
  failed - a temporary state between retries
  released - release happens due to user action _or_ after all attempts to connect are exhausted
*/

/* events emitted:
  `acquiring` - in the process of acquisition
  `acquired` - channel or connection is available
  `return` - published message was returned by AMQP
  `failed` - acquisition failed
  `closed` - broker terminated the connection or channel
  `released` - closed in response to a user action _or_ after exhausting allowed attempts
*/

/* log:
  * `foo-foo-mq`
    * `debug`:
      * attempting acquisition
      * successful acquisition
    * `info`:
    * closing due to a user call
    * operation is called on a closed resource
    * `warn`:
    * closed by the broker
    * operation is called on a released resource
    * exception when calling built-in close
    * the channel/connection is blocked
    * the channel/connection is unblocked
    * `error`:
    * failure due to protocol or connectivity
    * failure due to an exception (bad code)
*/

module.exports = function (options, type, factory, target, close) {
  const machine = Object.assign(new StateMachine(), {
    id: staticId++,
    item: undefined,
    name: options.name,
    waitInterval: options.waitMin || 0,
    waitMin: options.waitMin || 0,
    waitMax: options.waitMax || 5000,
    waitIncrement: options.waitIncrement || 100,
    eventHandlers: [],
    _acquire: function () {
      process.nextTick(function () {
        this.emit('acquiring');
      }.bind(this));
      log.debug(`Attempting acquisition of ${type} '${this.name}'`);
      factory()
        .then(
          this._onAcquisition.bind(this),
          this._onAcquisitionError.bind(this)
        );
    },
    _clearBackoffReset: function () {
      if (this.backoffReset) {
        clearTimeout(this.backoffReset);
        this.backoffReset = null;
      }
    },
    _scheduleBackoffReset: function () {
      // the retry backoff is only reset once the resource has stayed acquired for waitMax;
      // resetting it as soon as the resource opens would let a failure that happens right
      // after acquisition (e.g. a queue redeclare rejected by the broker) retry in a tight loop
      this._clearBackoffReset();
      this.backoffReset = setTimeout(function () {
        this.backoffReset = null;
        this.waitInterval = this.waitMin;
      }.bind(this), this.waitMax);
      if (this.backoffReset.unref) {
        this.backoffReset.unref();
      }
    },
    _clearEventHandlers: function () {
      if (this.item) {
        this.item.removeAllListeners('blocked');
        this.item.removeAllListeners('unblocked');
      }
    },
    _finalize: function () {
      if (this.item && this.item.removeAllListeners) {
        this.item.removeAllListeners();
      }
      this.item = null;
    },
    _onAcquisition: function (instance) {
      this.item = instance;
      this._scheduleBackoffReset();
      log.debug(`Acquired ${type} '${this.name}' successfully`);
      // amqplib primitives emit close and error events
      this.item.on('return', function (raw) {
        this.handle('return', raw);
      }.bind(this));
      this.item.once('close', function (info) {
        info = info || 'No information provided';
        this._clearEventHandlers();
        this.handle('released', info);
      }.bind(this));
      this.item.on('error', function (err) {
        log.error(`Error emitted by ${type} '${this.name}' - '${err.stack}'`);
        this._clearEventHandlers();
        this.emit('failed', err);
        this.handle('failed', err);
      }.bind(this));
      this.item
        .on('unblocked', function () {
          log.warn(`${type} '${this.name}' was unblocked by the broker`);
          this.emit('unblocked');
          this.handle('unblocked');
        }.bind(this))
        .on('blocked', function () {
          log.warn(`${type} '${this.name}' was blocked by the broker`);
          this.emit('blocked');
          this.handle('blocked');
        }.bind(this));
      this.transition('acquired');
    },
    _onAcquisitionError: function (err) {
      log.error(`Acquisition of ${type} '${this.name}' failed with '${err}'`);
      this.emit('failed', err);
      this.handle('failed');
    },
    _release: function () {
      if (this.retry) {
        clearTimeout(this.retry);
      }
      if (this.item) {
        // go through close procedure for resource
        if (close) {
          try {
            close(this.item);
          } catch (ex) {
            log.warn(`${type} '${this.name}' threw an exception on close: ${ex}`);
            this.handle('released');
          }
        } else {
          try {
            this.item.close();
          } catch (ex) {
            log.warn(`${type} '${this.name}' threw an exception on close: ${ex}`);
            this.handle('released');
          }
        }
      } else {
        this.handle('released');
      }
    },
    acquire: function () {
      this.handle('acquire');
      return new Promise(function (resolve, reject) {
        this.once('acquired', function () {
          resolve(this);
        }.bind(this));
        this.once('released', function () {
          reject(new Error(`Cannot reacquire released ${type} '${this.name}'`));
        });
      }.bind(this));
    },
    operate: function (call, args) {
      const op = { operation: call, argList: args, index: this.index };
      const promise = new Promise(function (resolve, reject) {
        op.resolve = resolve;
        op.reject = reject;
      });
      this.handle('operate', op);
      return promise.then(null, function (err) {
        return Promise.reject(err);
      });
    },
    release: function () {
      if (this.retry) {
        clearTimeout(this.retry);
      }
      return new Promise(function (resolve) {
        this.once('released', function () {
          resolve();
        });
        this.handle('release');
      }.bind(this));
    }
  });

  machine._start(`${type}:${options.name}`, 'acquiring', {
    acquiring: {
      _onEnter: ({ ctx }) => {
        ctx._acquire();
      },
      blocked: ({ defer }) => {
        defer({ until: 'acquired' });
      },
      failed: 'failed',
      operate: ({ defer }) => {
        defer({ until: 'acquired' });
      },
      release: 'released',
      released: 'released'
    },
    acquired: {
      _onEnter: ({ ctx }) => {
        ctx.emit('acquired');
      },
      acquire: ({ ctx }) => {
        ctx.emit('acquired');
      },
      return: ({ ctx }, raw) => {
        ctx.emit('return', raw);
      },
      blocked: 'blocked',
      failed: 'failed',
      operate: ({ ctx }, call) => {
        try {
          const result = ctx.item[call.operation].apply(ctx.item, call.argList);
          if (result && result.then) {
            result
              .then(call.resolve, call.reject);
          } else {
            call.resolve(result);
          }
        } catch (err) {
          call.reject(err);
        }
      },
      release: ({ ctx }) => {
        // the user has called release during acquired state
        log.info(`${type} '${ctx.name}' was closed by the user`);
        ctx.transition('releasing');
      },
      released: ({ ctx }, reason) => {
        // the remote end initiated close
        log.warn(`${type} '${ctx.name}' was closed by the broker with reason '${reason}'`);
        ctx.closeReason = reason;
        ctx.transition('closed');
      }
    },
    blocked: {
      failed: 'failed',
      operate: ({ defer }) => {
        defer({ until: 'acquired' });
      },
      release: ({ ctx }) => {
        // the user has called release during acquired state
        log.info(`${type} '${ctx.name}' was closed by the user`);
        ctx.transition('releasing');
      },
      released: ({ ctx }, reason) => {
        // the remote end initiated close
        log.warn(`${type} '${ctx.name}' was closed by the broker with reason '${reason}'`);
        ctx.closeReason = reason;
        ctx.transition('closed');
      },
      unblocked: 'acquired'
    },
    closed: {
      _onEnter: ({ ctx }) => {
        ctx._clearBackoffReset();
        if (ctx.retry) {
          clearTimeout(ctx.retry);
        }
        ctx.emit('closed', ctx.closeReason);
        ctx.item = null;
        ctx.closeReason = null;
      },
      acquire: 'acquiring',
      operate: ({ ctx, defer }, call) => {
        log.info(`Operation '${call.operation}' invoked on closed ${type} '${ctx.name}'`);
        defer({ until: 'acquired' });
        ctx.transition('acquiring');
      },
      release: 'released',
      released: 'released'
    },
    failed: {
      _onEnter: ({ ctx }) => {
        ctx._clearBackoffReset();
        ctx.retry = setTimeout(() => {
          if ((ctx.waitInterval + ctx.waitIncrement) < ctx.waitMax) {
            ctx.waitInterval += ctx.waitIncrement;
          }
          ctx.transition('acquiring');
        }, ctx.waitInterval);
      },
      acquire: ({ ctx }) => {
        if (ctx.retry) {
          clearTimeout(ctx.retry);
        }
        ctx.transition('acquiring');
      },
      operate: ({ defer }) => {
        defer({ until: 'acquired' });
      },
      release: 'released',
      released: () => {
        // this is expected because the close event fires after the error event on a channel or connection
      }
    },
    releasing: {
      _onEnter: ({ ctx }) => {
        ctx._release();
      },
      acquire: ({ defer }) => {
        defer({ until: 'released' });
      },
      operate: ({ defer }) => {
        defer({ until: 'released' });
      },
      release: ({ defer }) => {
        defer({ until: 'released' });
      },
      released: 'released'
    },
    released: {
      _onEnter: ({ ctx }) => {
        ctx._clearBackoffReset();
        ctx._finalize();
        ctx.emit('released', ctx.id);
      },
      acquire: 'acquiring',
      operate: ({ ctx }, call) => {
        log.warn(`Operation '${call.operation}' invoked on released ${type} '${ctx.name}' - reacquisition is required.`);
        call.reject(new Error(`Cannot invoke operation '${call.operation}' on released ${type} '${ctx.name}'`));
      },
      release: ({ ctx }) => {
        ctx.emit('released');
      },
      released: ({ ctx }) => {
        ctx.emit('released');
      }
    }
  });

  const names = Object.getOwnPropertyNames(target.prototype);
  names.forEach(name => {
    const prop = target.prototype[name];
    if (typeof prop === 'function') {
      machine[name] = function () {
        const list = Array.prototype.slice.call(arguments, 0);
        return machine.operate(name, list);
      };
    }
  });
  return machine;
};
