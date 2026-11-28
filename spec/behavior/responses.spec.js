require('../setup.js');
const responses = require('../../src/responses');

describe('Responses', function () {
  describe('when a reply arrives for a pending request', function () {
    let received, activated;
    before(function () {
      const subscription = responses.subscribe('request-1', (message) => { received = message; });
      activated = responses.publish('request-1', { body: 'reply' });
      subscription.unsubscribe();
    });

    it('should deliver the reply to that request', function () {
      received.should.eql({ body: 'reply' });
    });

    it('should report that a request was waiting', function () {
      activated.should.equal(true);
    });
  });

  describe('when a request expects several replies', function () {
    const received = [];
    before(function () {
      const subscription = responses.subscribe('request-2', (message) => received.push(message));
      responses.publish('request-2', 1);
      responses.publish('request-2', 2);
      subscription.unsubscribe();
    });

    it('should deliver each reply until unsubscribed', function () {
      received.should.eql([1, 2]);
    });
  });

  describe('when a reply arrives for an unknown or finished request', function () {
    let calls = 0;
    let unknown, finished;
    before(function () {
      unknown = responses.publish('request-never-made', {});
      const subscription = responses.subscribe('request-3', () => { calls++; });
      subscription.unsubscribe();
      finished = responses.publish('request-3', {});
    });

    it('should report that no request was waiting', function () {
      unknown.should.equal(false);
      finished.should.equal(false);
    });

    it('should not call a handler that was unsubscribed', function () {
      calls.should.equal(0);
    });

    it('should not keep finished requests around', function () {
      responses.count().should.equal(0);
    });
  });

  describe('when many requests are waiting for replies', function () {
    // matching used to scan every pending request for each reply, so 20k pending requests
    // took minutes of blocked event loop; a lookup per reply keeps this well under a second
    const pending = 20000;
    let delivered = 0;
    let elapsed;
    before(function () {
      const ids = Array.from({ length: pending }, (_, i) => `bulk-${i}`);
      const subscriptions = ids.map((id) => responses.subscribe(id, () => { delivered++; }));
      const start = Date.now();
      ids.forEach((id, i) => {
        responses.publish(id, {});
        subscriptions[i].unsubscribe();
      });
      elapsed = Date.now() - start;
    });

    it('should deliver every reply', function () {
      delivered.should.equal(pending);
    });

    it('should match replies without scanning every pending request', function () {
      elapsed.should.be.below(1000);
    });
  });
});
