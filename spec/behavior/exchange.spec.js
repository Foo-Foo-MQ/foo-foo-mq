require('../setup.js');
const exchangeFn = require('../../src/amqp/exchange');
const publishLog = require('../../src/publishLog');
const { createDefaultSerializers } = require('../../src/amqp/serializers');

/*
  When the connection drops, amqplib can throw from `publish` (e.g. 'Connection closing').
  The channel turns that into a rejected promise, which must reach the publish caller (or be
  logged for unconfirmed publishes) instead of becoming an unhandled rejection, which crashes
  the process on Node 15+.
*/
describe('AMQP Exchange', function () {
  function createExchange (options, channelPublish) {
    const channel = { publish: channelPublish };
    const topology = {
      replyQueue: { name: false },
      connection: {
        name: 'test-connection',
        getChannel: () => Promise.resolve(channel)
      }
    };
    return exchangeFn(options, topology, publishLog(), createDefaultSerializers());
  }

  function trackUnhandledRejections () {
    const unhandled = [];
    const listener = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    return {
      unhandled,
      // give any unhandled rejection a chance to be reported before checking
      settle: () => new Promise((resolve) => setTimeout(resolve, 20)),
      stop: () => process.removeListener('unhandledRejection', listener)
    };
  }

  const failingChannelPublish = () => Promise.reject(new Error('Connection closing'));

  describe('when the channel rejects a confirmed publish', function () {
    let tracker, result;
    before(function () {
      tracker = trackUnhandledRejections();
      return createExchange({ name: 'ex', type: 'fanout' }, failingChannelPublish)
        .then((exchange) => exchange.publish({ type: 'test', body: { a: 1 } }))
        .then(() => { result = 'resolved'; }, (err) => { result = err; })
        .then(tracker.settle);
    });

    after(function () {
      tracker.stop();
    });

    it('should reject the publish with the channel error', function () {
      result.should.be.an.instanceOf(Error);
      result.message.should.equal('Connection closing');
    });

    it('should not leave an unhandled rejection', function () {
      tracker.unhandled.should.eql([]);
    });
  });

  describe('when the channel rejects an unconfirmed publish', function () {
    let tracker, result;
    before(function () {
      tracker = trackUnhandledRejections();
      return createExchange({ name: 'ex', type: 'fanout', noConfirm: true }, failingChannelPublish)
        .then((exchange) => exchange.publish({ type: 'test', body: { a: 1 } }))
        .then(() => { result = 'resolved'; }, (err) => { result = err; })
        .then(tracker.settle);
    });

    after(function () {
      tracker.stop();
    });

    it('should still resolve without waiting on the broker', function () {
      result.should.equal('resolved');
    });

    it('should not leave an unhandled rejection', function () {
      tracker.unhandled.should.eql([]);
    });
  });
});
