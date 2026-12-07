require('../setup');
const rabbit = require('../../src/index.js');

/*
  With noBatch, each ack goes to the queue's channel as soon as the handler calls it. A delivery
  tag only means something on the channel that delivered it, so once that channel has failed the
  ack must be dropped (the broker has already requeued the message). Sent to the replacement
  channel instead, the tag is unknown there and the broker closes that channel too, redelivering
  whatever it was processing.
*/
describe('No Batch Acks After A Channel Failure', function () {
  this.timeout(10000);
  const connectionName = 'noBatchChannelFailure';
  const exchangeName = 'rabbot-ex.nobatch-failure';
  const queueName = 'rabbot-q.nobatch-failure';
  const failures = [];
  const deliveries = [];
  const inProgress = {};
  let failureSubscription;
  let handler;

  function waitFor (predicate) {
    return new Promise((resolve) => {
      const check = () => predicate() ? resolve() : setTimeout(check, 10);
      check();
    });
  }

  function delay (ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function queueChannel () {
    return rabbit.getQueue(queueName, connectionName).lastQueue.channel;
  }

  function failChannel () {
    // acking a delivery tag the broker doesn't know closes the channel with a 406
    queueChannel().ack({ fields: { deliveryTag: 999999 } }).catch(() => {});
  }

  function publish (body) {
    return rabbit.publish(exchangeName, { type: 'nobatch', body }, connectionName);
  }

  before(function () {
    failureSubscription = rabbit.on(`${connectionName}.channel.failed`, (failure) => failures.push(failure));
    handler = rabbit.handle({ queue: queueName, type: 'nobatch' }, (message) => {
      deliveries.push({ body: message.body, redelivered: message.fields.redelivered });
      if (message.fields.redelivered) {
        message.ack();
      } else {
        // the test acks these itself, at the moment it needs to
        inProgress[message.body] = message;
      }
    });
    return rabbit.configure({
      connection: { name: connectionName },
      exchanges: [{ name: exchangeName, type: 'fanout' }],
      queues: [{ name: queueName, subscribe: true, noBatch: true }],
      bindings: [{ exchange: exchangeName, target: queueName, keys: [] }]
    });
  });

  describe('when the handler acks while the channel is down', function () {
    let failuresBefore;
    before(function () {
      failuresBefore = failures.length;
      return publish('acked-while-down')
        .then(() => waitFor(() => inProgress['acked-while-down']))
        .then(() => {
          // runs after the channel has entered its failed state, before it is re-acquired
          queueChannel().once('failed', () => setImmediate(() => inProgress['acked-while-down'].ack()));
          failChannel();
        })
        .then(() => waitFor(() => deliveries.some((d) => d.body === 'acked-while-down' && d.redelivered)))
        .then(() => delay(500));
    });

    it('should redeliver the message on the new channel', function () {
      deliveries.filter((d) => d.body === 'acked-while-down').length.should.equal(2);
    });

    it('should not replay the ack on the new channel', function () {
      // only the failure the test forced
      (failures.length - failuresBefore).should.equal(1);
    });
  });

  describe('when the handler acks after the channel was replaced', function () {
    let failuresBefore;
    before(function () {
      failuresBefore = failures.length;
      return publish('acked-after')
        .then(() => waitFor(() => inProgress['acked-after']))
        .then(failChannel)
        .then(() => waitFor(() => deliveries.some((d) => d.body === 'acked-after' && d.redelivered)))
        // delivered on the new channel and still being processed when the old ack arrives. Its
        // tag on the new channel can equal the old message's tag, so a stale ack would ack it.
        .then(() => publish('in-progress'))
        .then(() => waitFor(() => inProgress['in-progress']))
        .then(() => inProgress['acked-after'].ack())
        .then(() => delay(300))
        // the message's own handler finishes; the broker rejects this if the stale ack took it
        .then(() => inProgress['in-progress'].ack())
        .then(() => delay(300));
    });

    it('should leave the message being processed to be acked by its own handler', function () {
      // only the failure the test forced
      (failures.length - failuresBefore).should.equal(1);
    });

    it('should not redeliver the message being processed', function () {
      deliveries.filter((d) => d.body === 'in-progress').should.eql([{ body: 'in-progress', redelivered: false }]);
    });
  });

  after(function () {
    failureSubscription.off();
    handler.remove();
    return rabbit.deleteQueue(queueName, connectionName)
      .then(() => rabbit.deleteExchange(exchangeName, connectionName))
      .then(() => rabbit.shutdown())
      .then(() => rabbit.reset());
  });
});
