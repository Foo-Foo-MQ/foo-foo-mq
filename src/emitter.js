const Subscription = require('./subscription');
const { matches } = require('./topics');

// Topic-based pub/sub with wildcard subscriptions (see topics.js), replacing node-monologue
// (events on the broker, topology, state machines and ack batches) and postal (message handler
// dispatch and the ack signal). Delivery order and caching reproduce what each library did:
//
// - The first time a topic is delivered, matching subscriptions run grouped by pattern (in the
//   order each pattern was first subscribed), then in subscription order, and that list is cached
//   for the topic. Later deliveries of the topic use the cached list, to which new matching
//   subscriptions are appended in the order they are made.
// - Emitters (monologue) always cache, even when nothing matched yet. Channels (postal) cache once
//   a subscription matches, and not at all for deliveries with the `resolverNoCache` header, which
//   the `noCacheKeys` queue option sets to stop the cache growing with every distinct topic.
// - A subscription removed while an event is delivered is not invoked for that event.
// - Channels also drop a pattern's entry when its last subscription is removed, as postal did.
//
// This was verified against node-monologue's own spec suite and side by side with node-monologue
// and postal; see spec/behavior/emitterCompatibility.spec.js for details and the ported scenarios.

const methods = {
  on (topic, callback) {
    const subscriptions = this._subscriptions || (this._subscriptions = {});
    const subscription = new Subscription(topic, callback, this);
    (subscriptions[topic] || (subscriptions[topic] = [])).push(subscription);
    const cache = this._cache;
    if (cache) {
      Object.keys(cache).forEach(function (cachedTopic) {
        if (matches(topic, cachedTopic)) {
          cache[cachedTopic].push(subscription);
          subscription.cacheKeys.push(cachedTopic);
        }
      });
    }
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
        (subscriptions[pattern] || []).slice().forEach((subscription) => {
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
    return this._deliver(topic, data, this.getEnvelope(topic, data), true);
  },

  // Builds the envelope passed to subscribers as their second argument. As with monologue, an
  // object can override it to customize every envelope it emits.
  getEnvelope (topic, data) {
    return { topic, timeStamp: new Date(), data };
  },

  _deliver (topic, data, envelope, cacheable) {
    const cache = this._cache || (this._cache = {});
    let invoked = 0;
    const invoke = function (subscription) {
      if (subscription.invoke(data, envelope)) {
        invoked += 1;
      }
    };
    const cached = cache[topic];
    if (cached) {
      cached.slice().forEach(invoke);
      return invoked;
    }
    if (cacheable && this._cacheUnmatchedTopics) {
      cache[topic] = [];
    }
    const subscriptions = this._subscriptions || {};
    Object.keys(subscriptions).forEach(function (pattern) {
      (subscriptions[pattern] || []).slice().forEach(function (subscription) {
        if (!matches(subscription.topic, topic)) {
          return;
        }
        if (cacheable && subscription.cacheKeys.indexOf(topic) === -1) {
          (cache[topic] || (cache[topic] = [])).push(subscription);
          subscription.cacheKeys.push(topic);
        }
        invoke(subscription);
      });
    });
    return invoked;
  },

  _removeSubscription (subscription) {
    subscription.inactive = true;
    const subscriptions = this._subscriptions;
    const list = subscriptions && subscriptions[subscription.topic];
    if (list) {
      const index = list.indexOf(subscription);
      if (index >= 0) {
        list.splice(index, 1);
      }
      if (list.length === 0 && this._dropEmptyPatterns) {
        delete subscriptions[subscription.topic];
      }
    }
    const cache = this._cache || {};
    subscription.cacheKeys.splice(0).forEach(function (cachedTopic) {
      const cached = cache[cachedTopic];
      if (cached) {
        const index = cached.indexOf(subscription);
        if (index >= 0) {
          cached.splice(index, 1);
        }
        if (cached.length === 0) {
          delete cache[cachedTopic];
        }
      }
    });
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
  // monologue semantics: cache every delivered topic, even before anything matches it
  if (!Object.prototype.hasOwnProperty.call(target.prototype, '_cacheUnmatchedTopics')) {
    target.prototype._cacheUnmatchedTopics = true;
  }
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
    headers = headers || {};
    return this._deliver(topic, data, {
      channel: this.channel,
      topic,
      data,
      headers,
      timeStamp: new Date()
    }, !headers.resolverNoCache);
  }
}
// postal semantics: only cache topics once something matches, and drop empty pattern entries
Channel.prototype._cacheUnmatchedTopics = false;
Channel.prototype._dropEmptyPatterns = true;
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
