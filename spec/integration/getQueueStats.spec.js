require('../setup');
const rabbit = require('../../src/index.js');

describe('Queue Stats', function () {
  const connectionName = 'queueStats';

  before(function () {
    return rabbit.configure({
      connection: { name: connectionName },
      exchanges: [
        { name: 'rabbot-ex.stats', type: 'fanout', autoDelete: true }
      ],
      queues: [
        { name: 'rabbot-q.stats', autoDelete: true, subscribe: false },
        { name: 'rabbot-q.stats-subscribed', autoDelete: true, subscribe: true }
      ],
      bindings: [
        { exchange: 'rabbot-ex.stats', target: 'rabbot-q.stats', keys: [] }
      ]
    }).then(() =>
      // publishes are confirmed, so once they resolve the broker has enqueued them
      Promise.all([1, 2, 3].map((n) =>
        rabbit.publish('rabbot-ex.stats', { type: 'stats', body: n }, connectionName)
      ))
    );
  });

  describe('when the queue has messages and no consumers', function () {
    let stats;
    before(function () {
      return rabbit.getQueueStats('rabbot-q.stats', connectionName)
        .then((result) => { stats = result; });
    });

    it('should report the queue name', function () {
      stats.queue.should.equal('rabbot-q.stats');
    });

    it('should report the number of ready messages', function () {
      stats.messageCount.should.equal(3);
    });

    it('should report no consumers', function () {
      stats.consumerCount.should.equal(0);
    });
  });

  describe('when the queue is subscribed', function () {
    it('should report the consumer', function () {
      return rabbit.getQueueStats('rabbot-q.stats-subscribed', connectionName)
        .then((stats) => {
          stats.consumerCount.should.equal(1);
        });
    });
  });

  describe('when the queue is not defined', function () {
    it('should reject', function () {
      return rabbit.getQueueStats('rabbot-q.not-defined', connectionName)
        .should.be.rejectedWith(`Queue stats failed - no queue rabbot-q.not-defined on connection ${connectionName} is defined`);
    });
  });

  describe('when the connection is not configured', function () {
    it('should reject', function () {
      return rabbit.getQueueStats('rabbot-q.stats', 'not-a-connection')
        .should.be.rejectedWith('Queue stats failed - no connection not-a-connection has been configured');
    });
  });

  after(function () {
    return rabbit.deleteQueue('rabbot-q.stats', connectionName)
      .then(() => {
        rabbit.reset();
        return rabbit.shutdown(connectionName);
      });
  });
});
