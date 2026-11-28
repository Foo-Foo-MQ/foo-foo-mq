require('../setup.js');
const { matches } = require('../../src/topics');
const { Channel, mixInto } = require('../../src/emitter');

function Emitter () {}
mixInto(Emitter);

describe('Topic matching', function () {
  const cases = [
    // pattern, topic, expected
    ['a.b', 'a.b', true],
    ['a.b', 'a.c', false],
    ['a.*', 'a.b', true],
    ['a.*', 'a.b.c', false],
    ['a.*', 'a', false],
    ['*.b', 'a.b', true],
    ['a.#', 'a.b.c', true],
    // unlike RabbitMQ routing, a trailing `.#` needs at least the `.`, while a leading `#.` can
    // match nothing; long-standing behavior from postal/monologue, kept as-is
    ['a.#', 'a', false],
    ['#.failed', 'default.connection.failed', true],
    ['#.failed', 'failed', true],
    ['#', 'anything.at.all', true],
    ['my-queue.order.created', 'my-queue.order.created', true],
    ['*.order.created', 'other-queue.order.created', true],
    ['my-queue.#', 'my-queue', false],
    ['my-queue.#', 'my-queue.order.created', true],
    ['my-queue.#', 'my-queue2.order', false]
  ];
  cases.forEach(([pattern, topic, expected]) => {
    it(`should ${expected ? '' : 'not '}match '${topic}' with '${pattern}'`, function () {
      matches(pattern, topic).should.equal(expected);
    });
  });
});

describe('Emitter', function () {
  describe('when emitting', function () {
    let calls, emitter;
    before(function () {
      calls = [];
      emitter = new Emitter();
      emitter.on('a.b', (data, envelope) => calls.push(['A', data, envelope.topic]));
      emitter.on('#', (data) => calls.push(['B', data]));
      emitter.on('a.b', (data) => calls.push(['C', data]));
      emitter.on('a.*', (data) => calls.push(['D', data]));
      emitter.emit('a.b', 1);
    });

    it('should invoke matching subscriptions grouped by pattern in subscription order', function () {
      calls.should.eql([['A', 1, 'a.b'], ['C', 1], ['B', 1], ['D', 1]]);
    });

    it('should return how many subscriptions were invoked', function () {
      emitter.emit('a.b', 2).should.equal(4);
      emitter.emit('nothing-matches.here.but-hash', 3).should.equal(1);
    });
  });

  describe('when a subscription has a context', function () {
    it('should invoke the callback with that context', function () {
      const emitter = new Emitter();
      const context = { name: 'ctx' };
      let seen;
      emitter.on('t', function () { seen = this; }).context(context);
      emitter.emit('t');
      seen.should.equal(context);
    });
  });

  describe('when subscribing once', function () {
    it('should only invoke the callback for the first event', function () {
      const emitter = new Emitter();
      const seen = [];
      emitter.once('t', (data) => seen.push(data));
      emitter.on('t', () => {}).once();
      emitter.emit('t', 1);
      emitter.emit('t', 2);
      seen.should.eql([1]);
      emitter._subscriptions.t.should.have.lengthOf(0);
    });
  });

  describe('when a subscription is removed while an event is delivered', function () {
    it('should not invoke the removed subscription for that event', function () {
      const emitter = new Emitter();
      const seen = [];
      let second = null;
      emitter.on('t', () => { seen.push('first'); second.unsubscribe(); });
      second = emitter.on('t', () => seen.push('second'));
      emitter.emit('t');
      seen.should.eql(['first']);
    });
  });

  describe('when removing subscriptions with off', function () {
    let emitter, seen, context;
    beforeEach(function () {
      emitter = new Emitter();
      seen = [];
      context = {};
      emitter.on('a', () => seen.push('a1'));
      emitter.on('a', () => seen.push('a2')).context(context);
      emitter.on('a', () => seen.push('a3'));
      emitter.on('b', () => seen.push('b1')).context(context);
    });

    const emitAll = () => { emitter.emit('a'); emitter.emit('b'); };

    it('should remove every subscription with no arguments', function () {
      emitter.off();
      emitAll();
      seen.should.eql([]);
    });

    it('should remove every subscription on a topic pattern', function () {
      // node-monologue threw here once a pattern had three or more subscriptions
      emitter.off('a');
      emitAll();
      seen.should.eql(['b1']);
    });

    it('should remove the subscriptions with a context', function () {
      emitter.off(context);
      emitAll();
      seen.should.eql(['a1', 'a3']);
    });

    it('should remove the subscriptions on a topic pattern with a context', function () {
      emitter.off('a', context);
      emitAll();
      seen.should.eql(['a1', 'a3', 'b1']);
    });

    it('should remove a single subscription', function () {
      emitter.off(emitter._subscriptions.a[0]);
      emitAll();
      seen.should.eql(['a2', 'a3', 'b1']);
    });
  });

  describe('when a subscription catches errors', function () {
    it('should pass the error and data to the error handler', function () {
      const emitter = new Emitter();
      let caught;
      emitter.on('t', () => { throw new Error('boom'); }).catch((err, data) => { caught = [err.message, data]; });
      emitter.emit('t', 7).should.equal(1);
      caught.should.eql(['boom', 7]);
    });
  });

  describe('when a subscription has constraints', function () {
    it('should only invoke the callback for data that passes them', function () {
      const emitter = new Emitter();
      const seen = [];
      emitter.on('t', (data) => seen.push(data)).constraint((data) => data % 2 === 0);
      [1, 2, 3, 4].forEach((n) => emitter.emit('t', n));
      seen.should.eql([2, 4]);
    });
  });

  describe('when a subscription is disposed after a number of calls', function () {
    it('should stop after that many calls', function () {
      const emitter = new Emitter();
      const seen = [];
      emitter.on('t', (data) => seen.push(data)).disposeAfter(2);
      [1, 2, 3].forEach((n) => emitter.emit('t', n));
      seen.should.eql([1, 2]);
    });
  });

  describe('when a subscription is distinct', function () {
    it('should skip data it has already seen', function () {
      const emitter = new Emitter();
      const seen = [];
      emitter.on('t', (data) => seen.push(data)).distinct();
      [1, { a: 1 }, 1, { a: 1 }, 2].forEach((n) => emitter.emit('t', n));
      seen.should.eql([1, { a: 1 }, 2]);
    });

    it('should skip only consecutive repeats with distinctUntilChanged', function () {
      const emitter = new Emitter();
      const seen = [];
      emitter.on('t', (data) => seen.push(data)).distinctUntilChanged();
      [1, 1, { a: 1 }, { a: 1 }, 1].forEach((n) => emitter.emit('t', n));
      seen.should.eql([1, { a: 1 }, 1]);
    });
  });

  describe('when a subscription is deferred', function () {
    it('should invoke the callback asynchronously and not count it as invoked', function (done) {
      const emitter = new Emitter();
      const seen = [];
      emitter.on('t', (data) => { seen.push(data); seen.should.eql(['sync', 1]); done(); }).defer();
      emitter.emit('t', 1).should.equal(0);
      seen.push('sync');
    });
  });
});

describe('Subscription timing', function () {
  // these follow lodash's debounce/throttle exactly, as monologue and postal did
  let clock;
  beforeEach(function () {
    clock = sinon.useFakeTimers();
  });
  afterEach(function () {
    clock.restore();
  });

  describe('when a throttled callback throws', function () {
    it('should keep delivering later events', function () {
      const emitter = new Emitter();
      const seen = [];
      emitter.on('t', (data) => {
        if (data === 1) {
          throw new Error('boom');
        }
        seen.push(data);
      }).throttle(20);
      (() => emitter.emit('t', 1)).should.throw('boom');
      [2, 3, 4, 5].forEach((n) => {
        clock.tick(50);
        emitter.emit('t', n);
      });
      clock.tick(50);
      seen.should.eql([2, 3, 4, 5]);
    });
  });

  describe('when throttling message handlers', function () {
    it('should run a message after a quiet period immediately, so it counts as handled', function () {
      const channel = new Channel('throttle-test');
      const seen = [];
      const handler = channel.subscribe('q.t', (data) => seen.push([data, Date.now()])).throttle(100);
      channel.publish('q.t', 'first').should.equal(1);
      clock.tick(10);
      channel.publish('q.t', 'second').should.equal(0);
      clock.tick(140);
      // 140ms after the previous message, so this is a new leading edge rather than a deferred one
      channel.publish('q.t', 'third').should.equal(1);
      handler.unsubscribe();
      seen.should.eql([['first', 0], ['second', 100], ['third', 150]]);
    });
  });

  describe('when debouncing with immediate', function () {
    it('should run the first message right away on a channel, so it counts as handled', function () {
      const channel = new Channel('debounce-test');
      const seen = [];
      const handler = channel.subscribe('q.t', (data) => seen.push(data)).debounce(50, true);
      channel.publish('q.t', 1).should.equal(1);
      channel.publish('q.t', 2).should.equal(0);
      clock.tick(100);
      channel.publish('q.t', 3).should.equal(1);
      handler.unsubscribe();
      seen.should.eql([1, 3]);
    });

    it('should ignore immediate on an emitter and deliver the latest event once quiet', function () {
      const emitter = new Emitter();
      const seen = [];
      emitter.on('t', (data) => seen.push(data)).debounce(50, true);
      emitter.emit('t', 1).should.equal(0);
      emitter.emit('t', 2).should.equal(0);
      clock.tick(60);
      seen.should.eql([2]);
    });
  });
});

describe('Channel', function () {
  let channel;
  before(function () {
    channel = new Channel('test-channel');
  });

  it('should report how many handlers were invoked, so unhandled messages can be detected', function () {
    const handler = channel.subscribe('my-queue.order.*', () => {});
    channel.publish('my-queue.order.created', {}).should.equal(1);
    channel.publish('other-queue.order.created', {}).should.equal(0);
    handler.unsubscribe();
    channel.publish('my-queue.order.created', {}).should.equal(0);
  });

  it('should pass the message and an envelope to handlers', function () {
    let received;
    const handler = channel.subscribe('q.*', (data, envelope) => { received = { data, envelope }; });
    channel.publish('q.x', { body: 1 }, { resolverNoCache: true });
    handler.unsubscribe();
    received.data.should.eql({ body: 1 });
    received.envelope.should.include({ channel: 'test-channel', topic: 'q.x' });
    received.envelope.headers.should.eql({ resolverNoCache: true });
    received.envelope.timeStamp.should.be.an.instanceOf(Date);
  });
});
