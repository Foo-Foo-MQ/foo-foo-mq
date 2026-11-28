require('../setup');
const rabbit = require('../../src/index.js');

/*
  Publishing continuously while the connection is lost (issue #25). Publishes that were in
  flight when the connection dropped may be rejected, but always with an Error and never as an
  unhandled rejection (which crashes the process on Node 15+), and every publish that resolved
  is delivered once the connection is re-established.

  The queue and exchange are not autoDelete: the broker deletes those as soon as the dropped
  connection's consumer goes away, so confirmed publishes would legitimately route nowhere.
*/
describe('Publishing During Connection Loss', function () {
  this.timeout(15000);
  const connectionName = 'publishDuringConnectionLoss';
  const exchangeName = 'rabbot-ex.connection-loss';
  const queueName = 'rabbot-q.connection-loss';
  const unhandled = [];
  const rejections = [];
  const confirmed = [];
  const received = new Set();
  const onUnhandled = (reason) => unhandled.push(reason);
  let handler;
  let topology;
  let lastPublished = 0;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function dropConnection () {
    const rebuilt = new Promise((resolve) => topology.once('bindings.completed', resolve));
    rabbit.getQueue(queueName, connectionName).lastQueue.channel.item.connection.stream
      .destroy(new Error('simulated network failure'));
    return rebuilt;
  }

  before(function () {
    process.on('unhandledRejection', onUnhandled);
    handler = rabbit.handle({ queue: queueName, type: 'connection-loss' }, (message) => {
      received.add(message.body.sequence);
      message.ack();
    });
    return rabbit.configure({
      connection: { name: connectionName, publishTimeout: 5000 },
      exchanges: [{ name: exchangeName, type: 'fanout' }],
      queues: [{ name: queueName, subscribe: true }],
      bindings: [{ exchange: exchangeName, target: queueName, keys: [] }]
    }).then(() => {
      topology = rabbit.connections[connectionName];
      const pumping = { active: true };
      const pending = [];
      const pump = (async () => {
        while (pumping.active) {
          const sequence = ++lastPublished;
          pending.push(rabbit.publish(exchangeName, { type: 'connection-loss', body: { sequence } }, connectionName)
            .then(() => confirmed.push(sequence), (err) => rejections.push(err)));
          await sleep(5);
        }
      })();
      return sleep(300)
        .then(dropConnection)
        .then(() => sleep(300))
        .then(dropConnection)
        .then(() => sleep(300))
        .then(() => { pumping.active = false; })
        .then(() => pump)
        .then(() => Promise.all(pending))
        // let deliveries (including redeliveries of messages unacked on a dropped channel) arrive
        .then(() => sleep(1000));
    });
  });

  it('should not leave any unhandled rejections', function () {
    unhandled.should.eql([]);
  });

  it('should only reject publishes with errors', function () {
    rejections.forEach((err) => err.should.be.an.instanceOf(Error));
  });

  it('should deliver every publish that resolved', function () {
    confirmed.length.should.be.above(0);
    confirmed.filter((sequence) => !received.has(sequence)).should.eql([]);
  });

  after(function () {
    process.removeListener('unhandledRejection', onUnhandled);
    handler.remove();
    return rabbit.deleteQueue(queueName, connectionName)
      .then(() => rabbit.deleteExchange(exchangeName, connectionName))
      .then(() => {
        rabbit.reset();
        return rabbit.shutdown(connectionName);
      });
  });
});
