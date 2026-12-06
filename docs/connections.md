# Connection Management

This document covers:

 * API methods related to connecting to a broker
 * connection options
 * connection level events
 * how connectivity affects publish and subscribe behaviors

## `rabbit.addConnection ( options )`

The call returns a promise that can be used to determine when the connection to the server has been established.

Options is a hash that can contain the following:

| Option | Description | Default  |
| --: | :-- | :-- |
| **uri** | the AMQP URI. No default. This will be parsed and missing defaults will be supplied. |   |
| **name** | the name of this connection. | `"default"` |
| **host** | the IP address or DNS name of the RabbitMQ server. | `"localhost"` |
| **port** | the TCP/IP port on which RabbitMQ is listening. | `5672` |
| **vhost** | the named vhost to use in RabbitMQ. | `"%2f"` ~ `"/"` |
| **protocol** | the connection protocol to use. | `"amqp"` |
| **user** | the username used for authentication / authorization with this connection | `"guest"` |
| **pass** | the password for the specified user. | `"guest"` |
| **timeout** | how long to wait for a connection to be established in milliseconds. | `2000` |
| **heartbeat** | how often the client and server check to see if they can still reacheach other, specified in seconds. | `30` |
| **frameMax** | the size in bytes of the maximum frame allowed over the connection. RabbitMQ 4.1 and later refuse values below `8192`. | `131072` |
| **replyQueue** | the name of the reply queue to use. | unique to the process |
| **publishTimeout** | the default timeout in milliseconds for a publish call. | |
| **replyTimeout** | the default timeout in milliseconds to wait for a reply. | |
| **failAfter** | limits how long foofoomq will attempt to connect (in seconds). | `60` |
| **retryLimit** | limits how many consecutive failed attempts foofoomq will make. | `3` |
| **waitMin** | how long to delay (in ms) before initial reconnect. | `0` |
| **waitMax** | maximum delay (in ms) between retry attempts. The delay resets to `waitMin` once a connection or channel has stayed up for this long. | `5000` |
| **waitIncrement** | how much to increase the delay (in ms) with each retry attempt. | `100` |
| **clientProperties** | custom client properties which show up under connection in the management console. | |

> Note that the "default" connection (by name) is used when any method is called without a connection name supplied.

__Options Example__
```javascript
rabbit.addConnection( {
  user: "someUser",
  pass: "sup3rs3cr3t",
  host: "my-rqm.server",
  port: 5672,
  timeout: 2000,
  vhost: "%2f",
  heartbeat: 10,
  clientProperties: {
    service: "my-awesome-service"
  }
} );
```

__Equivalent URI Example__
```javascript
rabbit.addConnection( {
  uri: "amqp://someUser:sup3rs3cr3t@my-rqm.server:5672/%2f?heartbeat=10"
} );
```

## `failAfter` and `retryLimit`

foo-foo-mq will stop trying to connect/re-connect if either of these thresholds is reached (whichever comes first).

## `clientProperties`

The client properties are shown in the RabbitMQ management console under a specific connection.
This is an example of the default client properties provided by foo-foo-mq:

```json
{
  "lib": "rabbot - 1.0.6",
  "process": "node (pid: 14)",
  "host": "my-pc (linux x64)"
}
```

By setting `clientProperties` you extend that list with your custom properties.
For example, it can be used to identify which service a connection belongs to.

## Cluster Support

foo-foo-mq provides the ability to define multiple nodes per connections by supplying either a comma delimited list
or an array of server IPs or names to the `host` property.
You can also specify multiple ports in the same way, but make certain that you either provide a single port for all servers
or that the number of ports matches the number and order of servers.

## Shutting Down

Both exchanges and queues have asynchronous processes that work behind the scenes processing publish confirms and batching message acknowledgements.
To shutdown things in a clean manner, foo-foo-mq provides a `shutdown` method
that returns a promise which will resolve once all outstanding confirmations and batching have completed, and once the connection is closed.

## Events

foo-foo-mq emits both generic and specific connectivity events that you can bind to in order to handle various states:

* Any Connection
 * `connected` - connection to a broker succeeds
 * `closed` - connection to a broker has closed (intentional)
 * `failed` - connection to a broker was lost (unintentional)
 * `unreachable` - connection failures have reached the limit, no further attempts will be made
* Specific Connection
 * `[connectionName].connection.opened`
 * `[connectionName].connection.closed`
 * `[connectionName].connection.failed`
 * `[connectionName].connection.configured` - emitted once all exchanges, queues and bindings are resolved

The connection object is passed to the event handler for each event.
Use the `name` property of the connection object to determine which connection the generic events fired for.

### Channel Failures

When the broker closes an individual channel while its connection is still established
(e.g. `406 PRECONDITION_FAILED - unknown delivery tag`, or `404 NOT_FOUND` from a passive declare), foo-foo-mq emits:

 * `channel.failed` - for any connection
 * `[connectionName].channel.failed` - for a specific connection

These events are informational and do not fail the connection. The failed channel is re-acquired automatically, and if it belonged to a subscribed queue, the subscription is restored. Any messages that were delivered on the failed channel but not yet acknowledged are redelivered by the broker, so handlers may see them again with `message.fields.redelivered` set to `true`.

The handler receives an object with the following properties:

| property | description |
|--:|:--|
| **connectionName** | name of the connection the channel belongs to |
| **channelName** | name of the channel that failed (e.g. `queue:my-queue` for a queue, the exchange name for an exchange, or `control`) |
| **context** | description of what the channel is used for |
| **error** | the error reported by amqplib |

```js
rabbit.on('channel.failed', ({ connectionName, channelName, error }) => {
  console.error(`channel '${channelName}' on '${connectionName}' failed: ${error.message}`);
});
```

> !IMPORTANT! - foo-foo-mq handles connectivity for you.
> Modifying the connection directly isn't supported, *just don't*.

## Channels

foo-foo-mq opens one AMQP channel per queue and per exchange on a connection, plus a few of its own:

| channel | when it is opened |
|--:|:--|
| one per **exchange** | for each exchange you define |
| one per **queue** | for each queue you define |
| default exchange (`''`) | always, so messages can be published directly to a queue by name |
| reply queue | unless `replyQueue: false`, for `request` / `reply` |
| control | when there are bindings to create or exchanges/queues to delete |

For example, one queue, one exchange and a binding between them use 5 channels with the default settings.

Giving every queue and exchange its own channel is deliberate:

 * a queue's `limit` (prefetch) is set per channel, so queues sharing a channel couldn't have independent limits
 * exchanges with and without publisher confirms (`noConfirm`) need different kinds of channel
 * a channel-level error from the broker closes only that channel (see [Channel Failures](#channel-failures)), so one queue or exchange failing doesn't take down the others

Channels are lightweight in RabbitMQ, so a few per connection is normal. To keep the count down:

 * set `replyQueue: false` on connections that don't use `request` / `reply`
 * run publish-only and subscribe-only processes separately, so each only opens channels for what it uses

The maximum number of channels per connection (`channel_max`, 2047 by default) is negotiated with the broker; it is a limit, not a number of channels foo-foo-mq opens.

## Managing Connections - Retry, Close and Shutdown

These methods should not see regular use inside of a typical long-running service
unless you have a highly specialized use-case where you can pre-empt error conditions effectively and perform a graceful shutdown.

Realize that this is rare and that it's ok for services to fail and restart by a service management layer or cluster orchestrator (especially in the context of something like Kubernetes).

During intentional connection close or shutdown, foo-foo-mq will attempt to resolve all outstanding publishes and received messages (ack/nack/reject) before closing the channels and connection intentionally.
If you would like to defer certain actions until after everything has been safely resolved, then use the promise returned from either close call.

> !!! CAUTION !!! - passing reset is dangerous. All topology associated with the connection will be removed locally,
> meaning foo-foo-mq will _not_ be able to re-establish it all should you decide to reconnect.
> It's really there to support integration teardown.

### `rabbit.close( [connectionName], [reset] )`

Closes the connection, optionally resetting all previously defined topology for the connection.
The `connectionName` is `default` if one is not provided.

### `rabbit.closeAll( [reset] )`

Closes __all__ connections, optionally resetting the topology for all of them.

### `rabbit.retry()`

After an `unhandled` event is raised by foo-foo-mq, no further attempts to connect will be made unless `retry` is called.

It's worth noting that you should be pairing this with monitoring and alerting on your broker so that you aren't relying on indefinite retry.
Your goal should not be for services to never restart.
Your goal should be building systems resilient to failures (by allowing them to crash and restart gracefully).

```js
// How to create a zombie
const rabbit = require( "foo-foo-mq" );

rabbit.on( "unreachable", function() {
  rabbit.retry();
} );

```

### `rabbit.shutdown()`

Once a connection is established, foo-foo-mq will keep the process running unless you call `shutdown`.
This is because most services shouldn't automatically shutdown at the first accidental disconnection`.
Shutdown attempts to provide the same guarantees as close,
that is only allowing the process to exit after publishing and resolving received messages.

## AMQPS, SSL/TLS Support

Providing the following configuration options by setting the related environment variables will cause foo-foo-mq to attempt connecting via AMQPS.
For more details about which settings perform what role, refer to the [amqplib's page on SSL](http://www.squaremobius.net/amqp.node/doc/ssl.html).

```javascript
connection: {     // sample connection hash
  caPath: "",   // comma delimited paths to CA files. RABBIT_CA
  certPath: "",   // path to cert file. RABBIT_CERT
  keyPath: "",  // path to key file. RABBIT_KEY
  passphrase: "", // passphrase associated with cert/pfx. RABBIT_PASSPHRASE
  pfxPath: ""   // path to pfx file. RABBIT_PFX
}
```

## Details about publishing & subscribing related to connectivity

### Publishing

For exchanges in confirm mode (the default), foo-foo-mq will attempt to retain messages you publish during the attempt to connect
which it will publish if a connection can be successfully established.
It is important to handle rejection of this publish.
Only resolved publishes are guaranteed to have been delivered to the broker.

Foo-foo-mq limits the number of messages it will retain for each exchange to 100 by default.
After the limit is reached, all further publishes will be rejected automatically.
This limit was put in place to prevent unbounded memory consumption.

### Subscribing

The default batch acknowledgement behavior is the default mode for all queues unless you turn off acknowledgements or turn off batching.

> Warning: batching, while complicated, pays off in terms of throughput and decreased broker load.

If a connection is lost before all the batched resolutions (acks, nacks, rejections) have completed,
the unresolved messages will be returned to their respective queues and be delivered to the next consumer.
_This is an unavoidable aspect of "at least once delivery"; foo-foo-mq's default behavior._

If this is undesirable, your options are to turn of acknowledgements (which puts you in "at most once delivery")
or to turn off batching (which will incur a significant perf penalty in terms of service throughput and broker load).
