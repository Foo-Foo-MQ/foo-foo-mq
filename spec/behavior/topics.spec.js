require('../setup.js');
const { matches } = require('../../src/topics');

/*
  src/topics.js decides which subscriptions receive an event or message. Every expectation below
  was checked against postal 2.0.6's and node-monologue 2.0.0's resolvers, which src/topics.js
  replaces, including the quirks, so that existing handler patterns keep matching what they did.
  emitterCompatibility.spec.js also runs the 44 matching cases from those libraries' spec suites.
*/

function check (cases) {
  cases.forEach(([pattern, topic, expected]) => {
    it(`should ${expected ? '' : 'not '}match ${JSON.stringify(topic)} with ${JSON.stringify(pattern)}`, function () {
      matches(pattern, topic).should.equal(expected);
    });
  });
}

describe('Topic matching', function () {
  describe('without wildcards', function () {
    // compared as plain strings, so regex characters in them are literal
    check([
      ['a.b', 'a.b', true],
      ['a.b', 'a.c', false],
      ['a.b', 'aXb', false],
      ['a+.b', 'a+.b', true],
      ['a+.b', 'aa.b', false],
      ['my-queue.order.created', 'my-queue.order.created', true],
      ['A.b', 'a.b', false]
    ]);
  });

  describe('with `*`, which matches exactly one segment', function () {
    check([
      ['*', 'a', true],
      ['*', 'a.b', false],
      ['*', '', false],
      ['a.*', 'a.b', true],
      ['a.*', 'a.b.c', false],
      ['a.*', 'a', false],
      ['a.*', 'a.', false],
      ['*.b', 'a.b', true],
      ['*.*', 'a.b', true],
      ['*.*', 'a.b.c', false],
      ['a.*.c', 'a..c', false],
      ['*.order.created', 'other-queue.order.created', true]
    ]);
  });

  describe('with `#`, which matches any number of characters', function () {
    check([
      ['#', '', true],
      ['#', 'anything.at.all', true],
      ['#.#', 'a', true],
      ['#.#', 'a.b', true],
      ['a.#', 'a.b.c', true],
      ['a.#.c', 'a.c', true],
      ['a.#.c', 'a.b.c', true],
      ['a.#.c', 'a.b.d.c', true],
      ['a.#.c', 'a.bc', false],
      ['a.#.c', 'a.b.cd', false],
      ['#.failed', 'default.connection.failed', true],
      ['#.c', 'ab.c', true],
      ['#.c', 'abc', false],
      ['#c', 'abc', false],
      ['my-queue.#', 'my-queue.order.created', true],
      ['my-queue.#', 'my-queue2.order', false]
    ]);
  });

  // A pattern compiles to a regular expression whose separator between two segments depends only on
  // the segment before it: `\.\b` (a dot, then a word boundary) after a literal segment or `*`, and
  // just `\b` after `#`. For example, `a.#` compiles to /^a\.\b[\s\S]*$/ and `#.failed` to
  // /^[\s\S]*\bfailed$/. Each quirk below follows from that (see src/topics.js).
  describe('quirks kept from postal and node-monologue', function () {
    describe('a trailing `.#` needs the `.`, because the separator after a literal segment is `\\.\\b`', function () {
      // unlike RabbitMQ's routing, where `a.#` matches `a`
      check([
        ['a.#', 'a', false],
        ['a.#', 'a.', false],
        ['my-queue.#', 'my-queue', false]
      ]);
    });

    describe('the separator after `#` is only `\\b`, so a leading `#.` matches at any word boundary', function () {
      // the dot is dropped: `#.failed` behaves like "ends with the word `failed`"; RabbitMQ would
      // only match the first two of these
      check([
        ['#.failed', 'failed', true],
        ['#.failed', 'x.failed', true],
        ['#.failed', 'connection-failed', true],
        ['#.failed', 'x failed', true],
        ['#.failed', 'unfailed', false],
        ['a.#.c', 'a.b-c', true]
      ]);
    });

    describe('after a `.`, a segment must start with a word character, because of the `\\b` that follows it', function () {
      // `\b` fails between a `.` and `-`, `@` and the like
      check([
        ['a.*', 'a.-b', false],
        ['a.*', 'a._b', true],
        ['a.*.c', 'a.b.-c', false],
        ['*.b', '-a.b', true],
        ['#.failed', 'x.-failed', true]
      ]);
    });

    describe('in a pattern with wildcards, literal segments are regular expression source', function () {
      check([
        ['a+.*', 'aaa.x', true],
        ['a+.*', 'a+.x', false],
        ['a|b.*', 'b.x', true]
      ]);

      it('should throw when they do not form a valid regular expression', function () {
        (() => matches('v1.?.*', 'v1.x')).should.throw(SyntaxError);
      });
    });

    describe('`*` and `#` match line breaks within a segment', function () {
      check([
        ['q.*', 'q.b\nc', true],
        ['q.#', 'q.b\nc', true]
      ]);
    });
  });

  describe('when a pattern is used again', function () {
    it('should reuse the compiled pattern for any topic, without remembering earlier results', function () {
      matches('reuse.*', 'reuse.a').should.equal(true);
      matches('reuse.*', 'other.a').should.equal(false);
      matches('reuse.*', 'reuse.b').should.equal(true);
      matches('reuse.*', 'reuse.a.b').should.equal(false);
      matches('reuse.*', 'reuse.a').should.equal(true);
    });
  });
});
