require('../setup.js');
const { matches } = require('../../src/topics');
const { Channel, mixInto } = require('../../src/emitter');
const Subscription = require('../../src/subscription');

/*
  Compatibility with the libraries src/emitter.js replaced (#86, #92).

  The emitter, subscriptions and topic matching were verified against the originals in three ways:
  - node-monologue's own spec suite (https://github.com/Foo-Foo-MQ/node-monologue/tree/main/spec)
    was run against src/emitter.js through a thin Monologue-shaped shim. Every scenario passes
    except those asserting monologue internals foo-foo-mq does not expose: the resolver's
    per-topic match cache and purge(), and riveter's static extend/inherits helpers.
  - postal 2.0.6's own spec suite (https://github.com/postaljs/postal.js/tree/v2.0.6/spec) was run
    against src/emitter.js's Channel through a thin postal-shaped shim. Every scenario within what
    foo-foo-mq uses from postal passes, including postal's subscriber cache tests. Excluded: the
    resolver's match cache and autoCompactResolver, `skipped` counts (foo-foo-mq only reads
    `activated`), the SubscriptionDefinition constructor's argument checks, and postal-global
    utilities (wiretaps, system messages, getSubscribersFor, unsubscribeFor, reset, noConflict).
  - node-monologue 2.0.0 and postal 2.0.6 were run side by side with src/emitter.js on the same
    inputs: topic matching, emitter and dispatch scenarios (ordering, caching, envelopes, off(),
    pipeline and timing operators, handled counts).

  One deliberate difference from node-monologue: `debounce(ms, true)` runs the first event right
  away, as postal and the original monologue (on lodash 3) did. node-monologue ignored `immediate`
  after moving to lodash 4, whose `_.debounce` no longer accepts a boolean third argument; its spec
  suite never exercised `immediate`.

  The scenarios below are ported from those spec suites where spec/behavior/emitter.spec.js did not
  already cover them, so they keep being checked without the original libraries. postal's 44 topic
  matching cases are the same as node-monologue's, so they appear once.
*/

function Emitter () {}
mixInto(Emitter);

describe('Emitter compatibility with node-monologue', function () {
  describe('topic matching (node-monologue resolver.spec.js)', function () {
    // [binding, topic, should match], as asserted by node-monologue's spec
    const cases = [
      ['*.Middle.Bottom', 'Top.Middle.Bottom', true],
      ['Top.*.Bottom', 'Top.Middle.Bottom', true],
      ['Top.Middle.*', 'Top.Middle.Bottom', true],
      ['Top.*.*', 'Top.Middle.Bottom', true],
      ['*.*.Bottom', 'Top.Middle.Bottom', true],
      ['*.Middle.*', 'Top.Middle.Bottom', true],
      ['*.*.*', 'Top.Middle.Bottom', true],
      ['*.Middle.Bottom', 'Top.Middle.SubMiddle.Bottom', false],
      ['Top.*.Bottom', 'Top.Middle.SubMiddle.Bottom', false],
      ['Top.Middle.*', 'Top.Middle.SubMiddle.Bottom', false],
      ['Top.*.*', 'Top.Middle.SubMiddle.Bottom', false],
      ['*.*.Bottom', 'Top.Middle.SubMiddle.Bottom', false],
      ['*.Middle.*', 'Top.Middle.SubMiddle.Bottom', false],
      ['*.*.*', 'Top.Middle.SubMiddle.Bottom', false],
      ['#.Middle.Bottom', 'Top.Middle.Bottom', true],
      ['#.Middle.Bottom', 'Top.SubTop.Middle.Bottom', true],
      ['#.Middle.Bottom', 'Middle.Bottom', true],
      ['Top.#.Bottom', 'Top.Middle.Bottom', true],
      ['Top.#.Bottom', 'Top.Middle.SubMiddle.Bottom', true],
      ['Top.#.Bottom', 'Top.SubTop.Middle.SubMiddle.Bottom', true],
      ['Top.#.Bottom', 'Top.Bottom', true],
      ['Top.Middle.#', 'Top.Middle.Bottom', true],
      ['Top.SubTop.#', 'Top.SubTop.Middle.Bottom', true],
      ['Middle.#', 'Middle.Bottom', true],
      ['#.Middle.Bottom', 'Top.Middle.SubMiddle.Bottom', false],
      ['#.Middle.Bottom', 'Top.SubTop.Middle.SubMiddle.Bottom', false],
      ['#.Middle.Bottom', 'Middle.SubMiddle.Bottom', false],
      ['Top.SubTop.#.Bottom', 'Top.Middle.Bottom', false],
      ['Top.#.Bottom', 'Top.Middle.SubMiddle.Bottom.SubBottom', false],
      ['Top.#.Middle.Bottom', 'Top.SubTop.Middle.SubMiddle.Bottom', false],
      ['SubTop.#.Bottom', 'Top.SubTop.Bottom', false],
      ['Top.Middle.#', 'Top.Bottom', false],
      ['Top.SubTop.#', 'Top.Middle.Bottom', false],
      ['Middle.#', 'Bottom', false],
      ['#.*.Bottom', 'Top.Middle.Bottom', true],
      ['#.*.Bottom', 'Top.Middle.SubMiddle.Bottom', true],
      ['#.*.Bottom', 'Top.Bottom', true],
      ['*.#.Bottom', 'Top.Bottom', true],
      ['#.*.Bottom', 'Bottom', false],
      ['Top.Middle.SubMiddle.#.*.Bottom', 'Top.Middle.SubMiddle.Bottom', false],
      ['#.*.Middle.Bottom', 'Top.Bottom', false],
      ['Top.Middle.Bottom', 'Top.Middle.Bottom', true],
      ['Topic', 'Topic', true],
      ['/sample/topic', '/sample/topic', true]
    ];
    cases.forEach(([binding, topic, expected]) => {
      it(`should ${expected ? '' : 'not '}match '${topic}' with '${binding}'`, function () {
        matches(binding, topic).should.equal(expected);
      });
    });
  });

  describe('envelopes (node-monologue emitting.spec.js)', function () {
    it('should build a default envelope with the topic, data and a timestamp', function () {
      const envelope = new Emitter().getEnvelope('some.topic', { a: 1 });
      envelope.topic.should.equal('some.topic');
      envelope.data.should.eql({ a: 1 });
      envelope.timeStamp.should.be.an.instanceOf(Date);
    });

    it('should pass a customized envelope to subscribers', function () {
      const emitter = new Emitter();
      emitter.getEnvelope = (topic, data) => ({ topic, timeStamp: new Date(), senderId: 8675309, data });
      let received;
      emitter.on('Anything', (data, envelope) => { received = envelope; });
      emitter.emit('Anything', { msg: 'Oh, hai' });
      received.senderId.should.equal(8675309);
      received.timeStamp.should.be.an.instanceOf(Date);
      received.data.should.eql({ msg: 'Oh, hai' });
    });

    it('should give classes it is mixed into getEnvelope alongside on, once, off and emit', function () {
      const instance = new Emitter();
      ['on', 'once', 'off', 'emit', 'getEnvelope'].forEach((method) => {
        instance[method].should.be.a('function');
      });
    });

    it('should deliver events emitted without data', function () {
      const emitter = new Emitter();
      let fired = false;
      let received;
      emitter.on('Empty', (data, envelope) => { fired = true; received = { data, envelope }; });
      emitter.emit('Empty');
      fired.should.equal(true);
      should.not.exist(received.data);
      received.envelope.topic.should.equal('Empty');
    });
  });

  describe('once while delivery caches are being resolved (node-monologue subscriptionOptions.spec.js)', function () {
    let count = 0;
    before(function (done) {
      const emitter = new Emitter();
      emitter.once('signal', function () {
        count++;
        setTimeout(function () {
          emitter.once('signal', function () {
            count++;
          });
        }, 0);
      });
      emitter.once('signal', function () {
        count++;
        setTimeout(function () {
          emitter.once('signal', function () {
            count++;
            done();
          });
          emitter.emit('signal', {});
        }, 15);
      });
      emitter.emit('signal', {});
      emitter.emit('signal', {});
    });

    it('should invoke all four callbacks with no exceptions', function () {
      count.should.equal(4);
    });
  });

  describe('argument validation (node-monologue subscriptionOptions.spec.js)', function () {
    let subscription;
    beforeEach(function () {
      subscription = new Emitter().on('t', () => {});
    });

    it('should reject a disposeAfter count that is not a number greater than zero', function () {
      const message = 'The value provided to disposeAfter (maxCalls) must be a number greater than zero.';
      (() => subscription.disposeAfter('three')).should.throw(message);
      (() => subscription.disposeAfter(0)).should.throw(message);
    });

    it('should reject a constraint that is not a function', function () {
      (() => subscription.constraint('not a function')).should.throw('Predicate constraint must be a function');
    });

    ['debounce', 'delay', 'throttle'].forEach((method) => {
      it(`should reject ${method} milliseconds that are not a number`, function () {
        (() => subscription[method]('soon')).should.throw('Milliseconds must be a number');
      });
    });
  });

  describe('logError (node-monologue subscriptionOptions.spec.js)', function () {
    let warn, log;
    beforeEach(function () {
      warn = console.warn;
      log = console.log;
    });
    afterEach(function () {
      console.warn = warn;
      console.log = log;
    });

    it('should report exceptions through console.warn', function () {
      const reported = [];
      console.warn = (err) => reported.push(err.message);
      const emitter = new Emitter();
      emitter.on('t', () => { throw new Error('logged'); }).logError();
      emitter.emit('t');
      reported.should.eql(['logged']);
    });

    it('should fall back to console.log when console.warn is undefined', function () {
      const reported = [];
      console.warn = undefined;
      console.log = (err) => reported.push(err.message);
      const emitter = new Emitter();
      emitter.on('t', () => { throw new Error('logged'); }).logError();
      emitter.emit('t');
      reported.should.eql(['logged']);
    });
  });

  describe('subscription options (node-monologue subscriptionOptions.spec.js)', function () {
    it('should invoke the callback with its context until disposed after the given count', function () {
      const emitter = new Emitter();
      const context = { name: 'ctx' };
      const contexts = [];
      emitter.on('t', function () { contexts.push(this); }).context(context).disposeAfter(3);
      [1, 2, 3, 4].forEach((n) => emitter.emit('t', n));
      contexts.should.eql([context, context, context]);
    });

    it('should only invoke the callback when every one of several constraints passes', function () {
      const emitter = new Emitter();
      const seen = [];
      emitter.on('t', (data) => seen.push(data)).constraints([
        (data) => data > 1,
        (data) => data % 2 === 0
      ]);
      [1, 2, 3, 4].forEach((n) => emitter.emit('t', n));
      seen.should.eql([2, 4]);
    });

    it('should skip arrays it has already seen with distinct', function () {
      const emitter = new Emitter();
      const seen = [];
      emitter.on('t', (data) => seen.push(data)).distinct();
      [[1, 2], [1, 2], [2, 1]].forEach((data) => emitter.emit('t', data));
      seen.should.eql([[1, 2], [2, 1]]);
    });

    describe('when delaying', function () {
      let clock;
      beforeEach(function () {
        clock = sinon.useFakeTimers();
      });
      afterEach(function () {
        clock.restore();
      });

      it('should invoke the callback after the delay and not count it as invoked', function () {
        const emitter = new Emitter();
        const seen = [];
        emitter.on('t', (data) => seen.push(data)).delay(50);
        emitter.emit('t', 1).should.equal(0);
        clock.tick(49);
        seen.should.eql([]);
        clock.tick(1);
        seen.should.eql([1]);
      });
    });
  });
});

describe('Channel compatibility with postal', function () {
  describe('handled counts (postal publishing.spec.js)', function () {
    it('should count only the handlers that ran, leaving out ones a constraint filtered', function () {
      // a message whose only matching handler is filtered out counts as unhandled
      const channel = new Channel('rose');
      const counts = { A: 0, B: 0, C: 0, D: 0 };
      channel.subscribe('bad.wolf', () => counts.A++);
      channel.subscribe('*.wolf', () => counts.B++);
      channel.subscribe('bad.*', () => counts.C++);
      channel.subscribe('#', () => counts.D++).constraint((x) => [1, 2, 4].includes(x.series));
      const activated = [
        ['bad.wolf', { ep: 1, series: 1 }],
        ['sonic.wolf', { ep: 2, series: 2 }],
        ['bad.sushi', { ep: 3, series: 3 }],
        ['good.doctor', { ep: 4, series: 4 }]
      ].map(([topic, data]) => channel.publish(topic, data));
      counts.should.eql({ A: 1, B: 2, C: 2, D: 3 });
      activated.should.eql([4, 2, 1, 1]);
    });
  });

  describe('subscriber cache (postal publishing.spec.js and subscriptions.spec.js)', function () {
    it('should cache a published topic\'s subscribers', function () {
      const channel = new Channel('Doctor');
      const subscription = channel.subscribe('Dont.Blink', () => {});
      should.not.exist(channel._cache && channel._cache['Dont.Blink']);
      channel.publish('Dont.Blink', {});
      channel._cache['Dont.Blink'].should.eql([subscription]);
    });

    it('should not cache a topic published with resolverNoCache set', function () {
      const channel = new Channel('no-cache');
      channel.subscribe('run.you.clever.*', () => {});
      channel.publish('run.you.clever.boy', {}, { resolverNoCache: true });
      should.not.exist(channel._cache['run.you.clever.boy']);
    });

    it('should cache a topic published with resolverNoCache explicitly false', function () {
      const channel = new Channel('cache');
      channel.subscribe('run.you.clever.*', () => {});
      channel.publish('run.you.clever.boy', {}, { resolverNoCache: false });
      channel._cache['run.you.clever.boy'].should.have.lengthOf(1);
    });

    it('should add new subscribers to the cache and deliver to them', function () {
      const channel = new Channel('lookup');
      const calls = { A: 0, B: 0 };
      channel.subscribe('Some.Topic', () => calls.A++);
      channel.publish('Some.Topic', 'hai');
      channel._cache['Some.Topic'].should.have.lengthOf(1);
      channel.subscribe('Some.Topic', () => calls.B++);
      channel._cache['Some.Topic'].should.have.lengthOf(2);
      channel.publish('Some.Topic', 'hai');
      calls.should.eql({ A: 2, B: 1 });
    });
  });
});

describe('Deprecated subscription methods (node-monologue and postal)', function () {
  // both libraries kept these aliases, with a warning, for their pre-1.0 method names
  const aliases = {
    withConstraint: ['constraint', () => true],
    withConstraints: ['constraints', [() => true]],
    withContext: ['context', { name: 'ctx' }],
    withDebounce: ['debounce', 10],
    withDelay: ['delay', 10],
    withThrottle: ['throttle', 10]
  };
  let warn;
  beforeEach(function () {
    warn = console.warn;
  });
  afterEach(function () {
    console.warn = warn;
    sinon.restore();
  });

  Object.keys(aliases).forEach((alias) => {
    const [method, argument] = aliases[alias];
    it(`should forward ${alias} to ${method} with a deprecation warning`, function () {
      const warnings = [];
      console.warn = (message) => warnings.push(message);
      const target = sinon.spy(Subscription.prototype, method);
      const subscription = new Channel('aliases').subscribe('t', () => {});
      subscription[alias](argument).should.equal(subscription);
      target.calledOnceWithExactly(argument).should.equal(true);
      warnings.should.eql([`Warning, the ${alias} method has been deprecated. Please use ${method} instead.`]);
    });
  });
});
