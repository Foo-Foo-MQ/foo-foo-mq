// Topic matching for events and message handler dispatch.
//
// Topics are dot-delimited. In a subscription pattern, `*` matches exactly one segment and `#`
// matches any number of characters (e.g. `#.connection.failed`, `my-queue.*`, `#`).
//
// These are the rules foo-foo-mq has always used through postal and monologue (which share the
// same implementation), reproduced exactly. They differ from RabbitMQ's routing, where `#` is zero
// or more dot-separated words, because of how a pattern is compiled: the separator placed between
// two segments depends only on the one before it.
//
// - After a literal segment or `*`, the separator is `\.\b`: a dot, then a word boundary.
//   So a trailing `.#` needs the dot: `a.#` matches `a.b` but not `a` (RabbitMQ: both). And in a
//   wildcard pattern, a segment after a dot must start with a word character: `a.*` doesn't match
//   `a.-b`.
// - After `#`, the separator is only `\b`, with no dot. So a leading `#.` can match nothing
//   (`#.failed` matches `failed`), but it also matches across any word boundary, not just a dot:
//   `#.failed` matches `connection-failed`, and `a.#.c` matches `a.b-c` (RabbitMQ: neither).
// - Literal segments are placed into the regular expression as-is, so in a wildcard pattern
//   `a|b.*` matches `b.x`, and a segment that isn't valid regex source makes matching throw.
//
// spec/behavior/topics.spec.js covers each of these.

const compiled = new Map();

function compile (pattern) {
  let previous;
  const source = pattern.split('.').map(function (segment) {
    let part = '';
    if (previous) {
      part = previous !== '#' ? '\\.\\b' : '\\b';
    }
    if (segment === '#') {
      part += '[\\s\\S]*';
    } else if (segment === '*') {
      part += '[^.]+';
    } else {
      part += segment;
    }
    previous = segment;
    return part;
  }).join('');
  return new RegExp('^' + source + '$');
}

function matches (pattern, topic) {
  if (pattern.indexOf('#') === -1 && pattern.indexOf('*') === -1) {
    return pattern === topic;
  }
  let regex = compiled.get(pattern);
  if (!regex) {
    regex = compile(pattern);
    compiled.set(pattern, regex);
  }
  return regex.test(topic);
}

module.exports = {
  matches
};
