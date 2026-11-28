// Topic matching for events and message handler dispatch.
//
// Topics are dot-delimited. In a subscription pattern, `*` matches exactly one segment and `#`
// matches any number of characters (e.g. `#.connection.failed`, `my-queue.*`, `#`). Unlike
// RabbitMQ's own routing, a trailing `.#` still needs the `.`: `a.#` matches `a.b` but not `a`,
// while a leading `#.` can match nothing: `#.failed` matches `failed`.
//
// These are the rules foo-foo-mq has always used through postal and monologue (which share the
// same implementation), reproduced exactly, including that literal segments are placed into the
// regular expression as-is.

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
