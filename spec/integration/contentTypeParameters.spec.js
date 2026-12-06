require('../setup');
const amqp = require('amqplib');
const rabbit = require('../../src/index.js');

/*
  Content types are case-insensitive and may carry parameters (e.g. `; charset=UTF-8`).
  Messages from other clients commonly use these forms and must still be deserialized
  by the serializer registered for the bare media type (issue #38).
*/
describe('Content Type Parameters', function () {
  const connectionName = 'contentTypeParameters';
  // amqplib 0.8 defaults frameMax to 4096, which RabbitMQ 4.1 and later refuse
  const externalUri = 'amqp://guest:guest@127.0.0.1:5672?frameMax=131072';
  const queueName = 'rabbot-q.content-type';
  const exchangeName = 'rabbot-ex.content-type';
  const received = {};
  let handler;
  let external;

  function waitFor (predicate) {
    return new Promise((resolve) => {
      const check = () => predicate() ? resolve() : setTimeout(check, 20);
      check();
    });
  }

  before(function () {
    rabbit.addSerializer('application/json; profile=custom', {
      deserialize: (bytes) => ({ custom: true, raw: bytes.toString() }),
      serialize: (object) => Buffer.from(JSON.stringify(object))
    });
    handler = rabbit.handle({ queue: queueName, type: 'content-type' }, (message) => {
      received[message.properties.messageId] = message;
      message.ack();
    });
    return rabbit.configure({
      connection: { name: connectionName },
      exchanges: [{ name: exchangeName, type: 'fanout', autoDelete: true }],
      queues: [{ name: queueName, autoDelete: true, subscribe: true }],
      bindings: [{ exchange: exchangeName, target: queueName, keys: [] }]
    }).then(() => amqp.connect(externalUri))
      .then((connection) => {
        external = connection;
        return connection.createChannel();
      })
      .then((channel) => {
        // publish as another (non foo-foo-mq) client would, directly to the queue
        const publishExternal = (id, contentType, content) =>
          channel.sendToQueue(queueName, Buffer.from(content), { messageId: id, type: 'content-type', contentType });
        publishExternal('json-charset', 'application/json; charset=UTF-8', '{"value":1}');
        publishExternal('json-trailing-semicolon', 'application/json;', '{"value":2}');
        publishExternal('json-mixed-case', 'Application/JSON', '{"value":3}');
        publishExternal('text-charset', 'text/plain; charset=utf-8', 'hello');
        publishExternal('json-custom-profile', 'application/json; profile=custom', '{"value":4}');
        return rabbit.publish(exchangeName, {
          type: 'content-type',
          messageId: 'published-with-charset',
          contentType: 'application/json; charset=UTF-8',
          body: { value: 5 }
        }, connectionName);
      })
      .then(() => waitFor(() => Object.keys(received).length === 6));
  });

  it('should deserialize json sent with a charset parameter', function () {
    received['json-charset'].body.should.eql({ value: 1 });
  });

  it('should deserialize json sent with a trailing semicolon', function () {
    received['json-trailing-semicolon'].body.should.eql({ value: 2 });
  });

  it('should deserialize json sent with a mixed case content type', function () {
    received['json-mixed-case'].body.should.eql({ value: 3 });
  });

  it('should deserialize text sent with a charset parameter', function () {
    received['text-charset'].body.should.equal('hello');
  });

  it('should prefer a serializer registered for the full content type', function () {
    received['json-custom-profile'].body.should.eql({ custom: true, raw: '{"value":4}' });
  });

  it('should publish with a parameterized content type and keep it on the message', function () {
    const message = received['published-with-charset'];
    message.body.should.eql({ value: 5 });
    message.properties.contentType.should.equal('application/json; charset=UTF-8');
  });

  after(function () {
    handler.remove();
    return external.close()
      .then(() => {
        rabbit.reset();
        return rabbit.shutdown(connectionName);
      });
  });
});
