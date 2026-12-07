require('../setup');
const amqp = require('amqplib');
const rabbit = require('../../src/index.js');

/*
  When a queue's channel is reacquired after a channel failure, the queue is declared again.
  Closing the connection while that redeclare was in flight used to leave the queue 'failed',
  which also removed it from the topology, so reconnecting never declared it again.
*/
describe('Close During Redeclare', function () {
  this.timeout(5000);
  const connectionName = 'closeDuringRedeclare';
  const queueName = 'rabbot-q.close-during-redeclare';
  // amqplib 0.8 defaults frameMax to 4096, which RabbitMQ 4.1 and later refuse
  const adminUri = 'amqp://guest:guest@127.0.0.1:5672?frameMax=131072';
  let admin, topology, queue, stateAfterClose, recreated;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function withAdminChannel (fn) {
    return admin.createChannel().then((channel) => {
      // a passive check of a missing queue closes the channel with a 404
      channel.on('error', () => {});
      return fn(channel).then(
        (result) => channel.close().then(() => result, () => result),
        () => false
      );
    });
  }

  function waitForQueueOnBroker (deadline) {
    return withAdminChannel((channel) => channel.checkQueue(queueName).then(() => true))
      .then((exists) => {
        if (exists || Date.now() > deadline) {
          return exists;
        }
        return sleep(50).then(() => waitForQueueOnBroker(deadline));
      });
  }

  before(function () {
    return amqp.connect(adminUri)
      .then((connection) => {
        admin = connection;
        admin.on('error', () => {});
        return withAdminChannel((channel) => channel.deleteQueue(queueName));
      })
      .then(() => rabbit.configure({
        connection: { name: connectionName, host: '127.0.0.1', replyQueue: false },
        queues: [{ name: queueName, durable: true, autoDelete: false }]
      }))
      .then(() => {
        topology = rabbit.connections[connectionName];
        queue = rabbit.getQueue(queueName, connectionName);
        const channel = queue.lastQueue.channel;
        const closed = new Promise((resolve, reject) => {
          let closing = false;
          channel.on('acquired', () => {
            if (closing) {
              return;
            }
            closing = true;
            // the queue's own 'acquired' handler was registered first and has just sent the
            // redeclare, so this closes the connection while that redeclare is in flight
            rabbit.close(connectionName).then(resolve, reject);
          });
        });
        // a passive declare of a missing queue makes the broker close the queue's channel,
        // which then reacquires itself and redeclares the queue
        channel.item.checkQueue(`${queueName}.missing`).catch(() => {});
        return closed;
      })
      .then(() => sleep(100))
      .then(() => {
        stateAfterClose = queue.state;
        // delete the queue so that only a redeclare on reconnect can bring it back
        return withAdminChannel((channel) => channel.deleteQueue(queueName));
      })
      .then(() => {
        rabbit.addConnection({ name: connectionName });
        return waitForQueueOnBroker(Date.now() + 2000);
      })
      .then((exists) => {
        recreated = exists;
      });
  });

  it('should leave the queue released after closing', function () {
    stateAfterClose.should.equal('released');
  });

  it('should keep the queue in the topology', function () {
    should.exist(topology.channels[`queue:${queueName}`]);
    should.exist(topology.definitions.queues[queueName]);
  });

  it('should declare the queue again on reconnect', function () {
    recreated.should.equal(true);
  });

  after(function () {
    return withAdminChannel((channel) => channel.deleteQueue(queueName))
      .then(() => admin.close())
      .then(() => rabbit.close(connectionName, true))
      .then(() => rabbit.reset());
  });
});
