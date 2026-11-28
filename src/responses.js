// Routes replies to the requests waiting on them, keyed by correlation id.
//
// Correlation ids are always exact (never wildcards), so a Map gives a constant-time lookup
// per reply. This used to be a postal channel, which compares a reply's topic against every
// pending subscription; with thousands of requests awaiting replies that made each reply O(n)
// and blocked the event loop for long enough to miss heartbeats (#24).
const pending = new Map();

function subscribe (correlationId, handler) {
  pending.set(correlationId, handler);
  return {
    unsubscribe: function () {
      if (pending.get(correlationId) === handler) {
        pending.delete(correlationId);
      }
    }
  };
}

// Delivers a reply to the request waiting on it. Returns whether one was waiting.
function publish (correlationId, message) {
  const handler = pending.get(correlationId);
  if (!handler) {
    return false;
  }
  handler(message);
  return true;
}

function count () {
  return pending.size;
}

module.exports = {
  count,
  publish,
  subscribe
};
