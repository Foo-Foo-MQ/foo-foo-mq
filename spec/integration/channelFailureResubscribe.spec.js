require('../setup');
const rabbit = require('../../src/index.js');

/*
  When the broker closes a subscribed queue's channel while the connection stays up
  (e.g. 406 PRECONDITION_FAILED - unknown delivery tag after a reconnect to another cluster node),
  the channel is re-acquired automatically and the subscription must be restored.
*/
describe('Channel Failure Resubscribe', function () {
  this.timeout(10000);
  const connectionName = 'channelFailureResubscribe';
  const exchangeName = 'rabbot-ex.resubscribe';
  const queueName = 'rabbot-q.resubscribe';
  const received = [];
  const failures = [];
  let unflushed;
  let redelivered;
  let failureSubscription;
  let handler;

  function waitFor (predicate) {
    return new Promise((resolve) => {
      const check = () => predicate() ? resolve() : setTimeout(check, 20);
      check();
    });
  }

  function delay (ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function forceChannelFailure () {
    // acking a delivery tag the broker doesn't know closes the channel with a 406
    const queue = rabbit.getQueue(queueName, connectionName);
    const resubscribed = new Promise((resolve) => queue.once('subscribed', resolve));
    queue.lastQueue.channel.ack({ fields: { deliveryTag: 999999 } });
    return resubscribed;
  }

  before(function () {
    failureSubscription = rabbit.on(`${connectionName}.channel.failed`, (failure) => failures.push(failure));
    handler = rabbit.handle({ queue: queueName, type: 'resubscribe' }, (message) => {
      received.push(message.body);
      if (message.body === 'unflushed' && !message.fields.redelivered) {
        // acked by the test immediately before the channel is failed
        unflushed = message;
      } else if (message.body === 'unflushed') {
        // still "processing" the redelivered message so it stays pending across a batch flush
        redelivered = message;
      } else {
        message.ack();
      }
    });
    return rabbit.configure({
      connection: { name: connectionName },
      exchanges: [{ name: exchangeName, type: 'fanout' }],
      queues: [{ name: queueName, subscribe: true }],
      bindings: [{ exchange: exchangeName, target: queueName, keys: [] }]
    });
  });

  describe('when the channel of a subscribed queue is closed by the broker', function () {
    before(function () {
      return rabbit.publish(exchangeName, { type: 'resubscribe', body: 'before' }, connectionName)
        .then(() => waitFor(() => received.includes('before')))
        // let the batched ack flush so 'before' isn't requeued when the channel closes
        .then(() => delay(600))
        .then(forceChannelFailure)
        .then(() => rabbit.publish(exchangeName, { type: 'resubscribe', body: 'after' }, connectionName))
        .then(() => waitFor(() => received.includes('after')));
    });

    it('should report the channel failure', function () {
      failures.length.should.equal(1);
      failures[0].error.message.should.contain('406 (PRECONDITION-FAILED)');
    });

    it('should restore the subscription and keep consuming', function () {
      received.should.eql(['before', 'after']);
    });
  });

  describe('when the channel fails before batched acks are flushed', function () {
    before(function () {
      // let earlier acks flush so only the ack under test is outstanding
      return delay(600)
        .then(() => rabbit.publish(exchangeName, { type: 'resubscribe', body: 'unflushed' }, connectionName))
        .then(() => waitFor(() => unflushed !== undefined))
        .then(() => {
          // the ack is only queued in the batch; the channel fails before it is sent
          unflushed.ack();
          return forceChannelFailure();
        })
        // the broker never received the ack, so it redelivers the message to the new consumer
        .then(() => waitFor(() => redelivered !== undefined))
        // outlast a batch flush while the redelivered message is pending; a stale tag from the
        // failed channel would be acked on the new channel here
        .then(() => delay(1200))
        .then(() => {
          redelivered.ack();
          return rabbit.publish(exchangeName, { type: 'resubscribe', body: 'last' }, connectionName);
        })
        .then(() => waitFor(() => received.includes('last')))
        // give the ack batch time to flush
        .then(() => delay(1200));
    });

    it('should redeliver the message to the restored subscription', function () {
      redelivered.fields.redelivered.should.equal(true);
      received.filter((body) => body === 'unflushed').length.should.equal(2);
    });

    it('should not ack stale delivery tags from the failed channel', function () {
      // a stale tag sent on the new channel is rejected by the broker with another 406
      failures.length.should.equal(2);
    });

    it('should leave the queue empty with a single consumer', function () {
      return rabbit.getQueue(queueName, connectionName).lastQueue.channel.checkQueue(queueName)
        .then((stats) => {
          stats.messageCount.should.equal(0);
          stats.consumerCount.should.equal(1);
        });
    });
  });

  after(function () {
    failureSubscription.off();
    handler.remove();
    return rabbit.deleteQueue(queueName, connectionName)
      .then(() => rabbit.deleteExchange(exchangeName, connectionName))
      .then(() => {
        rabbit.reset();
        return rabbit.shutdown(connectionName);
      });
  });
});
