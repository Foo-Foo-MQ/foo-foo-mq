# foo-foo-mq

[![Build Status][build-image]][build-url]
[![Coverage Status][coveralls-image]][coveralls-url]
[![Version npm][version-image]][version-url]
[![npm Downloads][downloads-image]][downloads-url]
[![Commitizen friendly](https://img.shields.io/badge/commitizen-friendly-brightgreen.svg)](http://commitizen.github.io/cz-cli/)

This is a very opinionated abstraction over amqplib to help simplify the implementation of several messaging patterns on RabbitMQ.

> !Important! - successful use of this library will require a conceptual knowledge of AMQP and an understanding of RabbitMQ.

### Features:

 * Attempt to gracefully handle lost connections and channels
 * Automatically re-assert all topology on re-connection
 * Support the majority of RabbitMQ's extensions
 * Handle batching of acknowledgements and rejections
 * Topology & configuration via JSON (thanks to @JohnDMathis!)
 * Built-in support for JSON, binary and text message bodies
 * Support for custom serialization

### Assumptions & Defaults:

 * Fault-tolerance/resilience over throughput
 * Prefer "at least once delivery"
 * Default to publish confirmation
 * Default to ack mode on consumers
 * Heterogenous services that include statically typed languages
 * JSON as the default serialization provider for object based message bodies

## Documentation You Should Read

 * [Connection Management](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/docs/connections.md) - connection management
 * [Topology Setup](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/docs/topology.md) - topology configuration
 * [Publishing Guide](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/docs/publishing.md) - publishing and requesting
 * [Receiving Guide](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/docs/receiving.md) - subscribing and handling of messages
 * [Logging](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/docs/logging.md) - how foo-foo-mq logs

## Other Documents

 * [Contributor Guide](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/HOW_TO_CONTRIBUTE.md)
 * [Code of Conduct](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/CODE_OF_CONDUCT.md)
 * [Resources](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/RESOURCES.md)
 * [Maintainers](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/MAINTAINERS.md)
 * [Contributors](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/CONTRIBUTORS.md)
 * [Acknowledgements](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/ACKNOWLEDGEMENTS.md)
 * [Change Log](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/CHANGELOG.md)
 * [Differences From Wascally](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/docs/notwascally.md)

## Demos

 * [pubsub](https://github.com/Foo-Foo-MQ/foo-foo-mq/blob/main/demo/pubsub/README.md)

## API Example

This contrived example is here to make it easy to see what the API looks like now that documentation is broken up across multiple pages.



```js
const rabbit = require('foo-foo-mq');

rabbit.handle('MyMessage', (msg) => {
  console.log('received msg', msg.body);
  msg.ack();
});

rabbit.handle('MyRequest', (req) => {
  req.reply('yes?');
});

rabbit.configure({
  connection: {
    name: 'default',
    user: 'guest',
    pass: 'guest',
    host: 'my-rabbitmq-server',
    port: 5672,
    vhost: '%2f',
    replyQueue: 'customReplyQueue'
  },
  exchanges: [
    { name: 'ex.1', type: 'fanout', autoDelete: true }
  ],
  queues: [
    { name: 'q.1', autoDelete: true, subscribe: true },
  ],
  bindings: [
    { exchange: 'ex.1', target: 'q.1', keys: [] }
  ]
}).then(
  () => console.log('connected!');
);

rabbit.request('ex.1', { type: 'MyRequest' })
  .then(
    reply => {
      console.log('got response:', reply.body);
      reply.ack();
    }
  );

rabbit.publish('ex.1', { type: 'MyMessage', body: 'hello!' });


setTimeout(() => {
  rabbit.shutdown(true)
},5000);
```

## Roadmap
 * improve support RabbitMQ backpressure mechanisms
 * add support for Rabbit's HTTP API

[build-image]: https://github.com/Foo-Foo-MQ/foo-foo-mq/actions/workflows/test-coverage-actions.yml/badge.svg?branch=main
[build-url]: https://github.com/Foo-Foo-MQ/foo-foo-mq/actions/workflows/test-coverage-actions.yml
[coveralls-url]: https://coveralls.io/github/Foo-Foo-MQ/foo-foo-mq?branch=main
[coveralls-image]: https://coveralls.io/repos/github/Foo-Foo-MQ/foo-foo-mq/badge.svg?branch=main
[version-image]: https://img.shields.io/npm/v/foo-foo-mq.svg?style=flat
[version-url]: https://www.npmjs.com/package/foo-foo-mq
[downloads-image]: https://img.shields.io/npm/dm/foo-foo-mq.svg?style=flat
[downloads-url]: https://www.npmjs.com/package/foo-foo-mq
