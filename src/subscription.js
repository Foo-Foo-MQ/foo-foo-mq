const { isDeepStrictEqual } = require('util');
const { debounce, throttle } = require('./timing');

// A subscription returned by `on`/`once` (events) and `rabbit.handle` (message handlers).
//
// It keeps the chainable API foo-foo-mq has always exposed through monologue and postal:
// `unsubscribe`/`off`, `catch`, `context`, `once`, `disposeAfter`, `constraint(s)`, `distinct`,
// `distinctUntilChanged`, `defer`, `delay`, `debounce`, `throttle` and `logError`.
// Steps added by those methods run in order before the callback.

function assertNumber (value, message) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new Error(message);
  }
}

function shallowCopy (data) {
  if (Array.isArray(data)) {
    return data.slice();
  }
  if (data && typeof data === 'object') {
    return Object.assign(Object.create(Object.getPrototypeOf(data)), data);
  }
  return data;
}

class Subscription {
  constructor (topic, callback, owner) {
    this.topic = topic;
    this.callback = callback;
    this.pipeline = [];
    this.inactive = false;
    // topics whose delivery cache includes this subscription (see emitter.js)
    this.cacheKeys = [];
    this._context = undefined;
    this._owner = owner;
    // like postal's subscriptions on a channel, and monologue's on an emitter
    if (owner && typeof owner.channel === 'string') {
      this.channel = owner.channel;
    } else {
      this.emitter = owner;
    }
  }

  // Replaces the callback (postal compatibility).
  subscribe (callback) {
    this.callback = callback;
    return this;
  }

  // Runs the pipeline and callback. Returns whether the callback was invoked synchronously.
  invoke (data, envelope) {
    if (this.inactive) {
      return false;
    }
    const context = this._context;
    const steps = this.pipeline;
    if (!steps.length) {
      this.callback.call(context, data, envelope);
      return true;
    }
    let invoked = false;
    let index = -1;
    const next = (d, e) => {
      index += 1;
      if (index < steps.length) {
        steps[index].call(context, d, e, next);
      } else {
        this.callback.call(context, d, e);
        invoked = true;
      }
    };
    next(data, envelope);
    return invoked;
  }

  unsubscribe () {
    if (!this.inactive) {
      this._owner._removeSubscription(this);
    }
  }

  catch (errorHandler) {
    const original = this.callback;
    this.callback = function () {
      try {
        original.apply(this, arguments);
      } catch (err) {
        errorHandler(err, arguments[0]);
      }
    };
    return this;
  }

  context (context) {
    this._context = context;
    return this;
  }

  constraint (predicate) {
    if (typeof predicate !== 'function') {
      throw new Error('Predicate constraint must be a function');
    }
    this.pipeline.push(function (data, envelope, next) {
      if (predicate.call(this, data, envelope)) {
        next(data, envelope);
      }
    });
    return this;
  }

  constraints (predicates) {
    if (Array.isArray(predicates)) {
      predicates.forEach((predicate) => this.constraint(predicate));
    }
    return this;
  }

  disposeAfter (maxCalls) {
    if (typeof maxCalls !== 'number' || maxCalls <= 0) {
      throw new Error('The value provided to disposeAfter (maxCalls) must be a number greater than zero.');
    }
    let calls = 0;
    this.pipeline.push((data, envelope, next) => {
      next(data, envelope);
      calls += 1;
      if (calls >= maxCalls) {
        this.unsubscribe();
      }
    });
    return this;
  }

  once () {
    return this.disposeAfter(1);
  }

  distinct () {
    const seen = [];
    return this.constraint(function (data) {
      const isDistinct = !seen.some((previous) =>
        data && typeof data === 'object' ? isDeepStrictEqual(data, previous) : data === previous
      );
      if (isDistinct) {
        seen.push(data);
      }
      return isDistinct;
    });
  }

  distinctUntilChanged () {
    let previous;
    return this.constraint(function (data) {
      const unchanged = typeof data === 'string' ? data === previous : isDeepStrictEqual(data, previous);
      previous = typeof data === 'string' ? data : shallowCopy(data);
      return !unchanged;
    });
  }

  delay (milliseconds) {
    assertNumber(milliseconds, 'Milliseconds must be a number');
    this.pipeline.push(function (data, envelope, next) {
      setTimeout(function () {
        next(data, envelope);
      }, milliseconds);
    });
    return this;
  }

  defer () {
    return this.delay(0);
  }

  // Passes on the latest message once none has arrived for `milliseconds`. With `immediate`, it
  // passes on the first message right away instead and ignores the rest until things go quiet,
  // as postal and the original monologue did. (node-monologue 0.4.0 to 2.x silently ignored
  // `immediate`: moving to lodash 4 dropped the boolean form of `_.debounce`'s third argument.)
  debounce (milliseconds, immediate) {
    assertNumber(milliseconds, 'Milliseconds must be a number');
    const options = immediate ? { leading: true, trailing: false } : {};
    this.pipeline.push(debounce(function (data, envelope, next) {
      next(data, envelope);
    }, milliseconds, options));
    return this;
  }

  // Passes on the first message right away, then at most one per `milliseconds`,
  // delivering the latest message seen in each wait when it ends.
  throttle (milliseconds) {
    assertNumber(milliseconds, 'Milliseconds must be a number');
    this.pipeline.push(throttle(function (data, envelope, next) {
      next(data, envelope);
    }, milliseconds));
    return this;
  }

  logError () {
    if (console) {
      this.catch(console.warn ? console.warn : console.log);
    }
    return this;
  }
}

Subscription.prototype.off = Subscription.prototype.unsubscribe;

// Deprecated aliases kept for compatibility; they warn and forward to the current methods.
const deprecated = {
  withConstraint: 'constraint',
  withConstraints: 'constraints',
  withContext: 'context',
  withDebounce: 'debounce',
  withDelay: 'delay',
  withThrottle: 'throttle'
};
Object.keys(deprecated).forEach(function (oldMethod) {
  const newMethod = deprecated[oldMethod];
  Subscription.prototype[oldMethod] = function () {
    console.warn('Warning, the ' + oldMethod + ' method has been deprecated. Please use ' + newMethod + ' instead.');
    return Subscription.prototype[newMethod].apply(this, arguments);
  };
});

module.exports = Subscription;
