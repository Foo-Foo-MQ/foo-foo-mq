const Subscription = require('./subscription');
const { matches } = require('./topics');

// Topic-based pub/sub with wildcard subscriptions (see topics.js), replacing node-monologue
// (events on the broker, topology, state machines and ack batches) and postal (message handler
// dispatch and the ack signal).
//
// Subscriptions are kept per instance in `_subscriptions`, keyed by pattern. Matching
// subscriptions are invoked grouped by pattern (in the order each pattern was first subscribed),
// then in subscription order. A subscription removed while an event is being delivered is not
// invoked for that event; one added during delivery is first invoked for the next event.

const methods = {
  on (topic, callback) {
    const subscriptions = this._subscriptions || (this._subscriptions = {});
    const subscription = new Subscription(topic, callback, this);
    (subscriptions[topic] || (subscriptions[topic] = [])).push(subscription);
    return subscription;
  },

  once (topic, callback) {
    return this.on(topic, callback).once();
  },

  // off()                - removes every subscription
  // off(topic)           - removes the subscriptions made with exactly that topic pattern
  // off(subscription)    - removes one subscription
  // off(context)         - removes the subscriptions whose context is `context`
  // off(topic, context)  - removes the subscriptions on that topic pattern with that context
  off (topic, context) {
    const subscriptions = this._subscriptions || {};
    const remove = (predicate) => {
      Object.keys(subscriptions).forEach((pattern) => {
        subscriptions[pattern].slice().forEach((subscription) => {
          if (predicate(subscription, pattern)) {
            this._removeSubscription(subscription);
          }
        });
      });
    };
    if (arguments.length === 0) {
      remove(() => true);
      this._subscriptions = {};
    } else if (arguments.length === 1) {
      if (typeof topic === 'string') {
        remove((subscription, pattern) => pattern === topic);
      } else if (topic instanceof Subscription) {
        topic.unsubscribe();
      } else {
        remove((subscription) => subscription._context === topic);
      }
    } else {
      remove((subscription, pattern) => pattern === topic && subscription._context === context);
    }
  },

  // Delivers `data` to every matching subscription and returns how many callbacks were invoked.
  emit (topic, data) {
    return this._deliver(topic, data, { topic, timeStamp: new Date(), data });
  },

  _deliver (topic, data, envelope) {
    const subscriptions = this._subscriptions;
    if (!subscriptions) {
      return 0;
    }
    let invoked = 0;
    Object.keys(subscriptions).forEach(function (pattern) {
      if (matches(pattern, topic)) {
        subscriptions[pattern].slice().forEach(function (subscription) {
          if (subscription.invoke(data, envelope)) {
            invoked += 1;
          }
        });
      }
    });
    return invoked;
  },

  _removeSubscription (subscription) {
    subscription.inactive = true;
    const list = this._subscriptions && this._subscriptions[subscription.topic];
    if (list) {
      const index = list.indexOf(subscription);
      if (index >= 0) {
        list.splice(index, 1);
      }
    }
  }
};

// Adds the emitter methods to a class (replacing any it already has, as monologue did; for
// machina.Fsm this routes machina's own events through the same emitter).
function mixInto (target) {
  Object.keys(methods).forEach(function (name) {
    Object.defineProperty(target.prototype, name, {
      value: methods[name],
      writable: true,
      configurable: true
    });
  });
  return target;
}

// A named, module-wide channel (as postal channels were). `publish` returns how many subscribers
// were invoked, which message dispatch uses to tell whether a message was handled.
class Channel {
  constructor (name) {
    this.channel = name;
  }

  subscribe (topic, callback) {
    return this.on(topic, callback);
  }

  publish (topic, data, headers) {
    return this._deliver(topic, data, {
      channel: this.channel,
      topic,
      data,
      headers: headers || {},
      timeStamp: new Date()
    });
  }
}
mixInto(Channel);
// postal honored `debounce(ms, immediate)`; monologue did not (see Subscription#debounce)
Channel.prototype.supportsImmediateDebounce = true;

module.exports = {
  Channel,
  mixInto,
  // message handlers registered with `rabbit.handle`, by `<queue>.<type>` topic
  dispatch: new Channel('rabbit.dispatch'),
  // signals ack batches to flush their pending acknowledgements
  ackSignal: new Channel('rabbit.ack')
};
