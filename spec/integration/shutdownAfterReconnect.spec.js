require('../setup');
const rabbit = require('../../src/index.js');

/*
  After a connection is lost and re-established, the topology is rebuilt. Rebuilding must reuse
  the existing default exchange: creating another one left the original registered on the
  connection in a closed state, where its release never resolved, so close/shutdown hung forever.
*/
describe('Close After Reconnect', function () {
  this.timeout(10000);
  const connectionName = 'closeAfterReconnect';
  const queueName = 'rabbot-q.close-after-reconnect';
  let topology;
  let defaultExchange;

  function dropConnection () {
    // destroy the socket the way a network failure would (amqplib's onSocketError path)
    const rebuilt = new Promise((resolve) => topology.once('bindings.completed', resolve));
    const socket = rabbit.getQueue(queueName, connectionName).lastQueue.channel.item.connection.stream;
    socket.destroy(new Error('simulated network failure'));
    return rebuilt;
  }

  before(function () {
    return rabbit.configure({
      connection: { name: connectionName },
      queues: [{ name: queueName, autoDelete: true, subscribe: false }]
    }).then(() => {
      topology = rabbit.connections[connectionName];
      defaultExchange = topology.channels['exchange:'];
    })
      .then(dropConnection)
      .then(dropConnection);
  });

  it('should reuse the default exchange instead of creating another one', function () {
    topology.channels['exchange:'].should.equal(defaultExchange);
  });

  it('should still publish to the default exchange', function () {
    return rabbit.publish('', { routingKey: queueName, type: 'close-after-reconnect', body: 'ok' }, connectionName);
  });

  it('should resolve close instead of hanging', function () {
    // the queue never has a consumer, so autoDelete never removes it; delete it explicitly
    return rabbit.deleteQueue(queueName, connectionName)
      .then(() => rabbit.close(connectionName, true))
      .then(() => {
        rabbit.connections[connectionName].connection.state.should.equal('closed');
      });
  });
});
