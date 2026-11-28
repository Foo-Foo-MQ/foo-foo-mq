require('../setup');
const rabbit = require('../../src/index.js');

describe('Channel Failure', function () {
  const connectionName = 'channelFailure';
  const failures = [];
  const specificFailures = [];
  let connectionFailed = false;
  let subscriptions = [];

  function onFailure (failure) {
    failures.push(failure);
  }

  function onSpecificFailure (failure) {
    specificFailures.push(failure);
  }

  function onConnectionFailed () {
    connectionFailed = true;
  }

  before(function () {
    subscriptions = [
      rabbit.on('channel.failed', onFailure),
      rabbit.on(`${connectionName}.channel.failed`, onSpecificFailure),
      rabbit.on(`${connectionName}.connection.failed`, onConnectionFailed)
    ];
    return rabbit.configure({
      connection: { name: connectionName }
    }).then(() =>
      // a passive declare of a missing queue causes the broker to close the channel with a 404
      rabbit.addQueue('channel-failure-missing-queue', { passive: true }, connectionName)
        .then(
          () => { throw new Error('passive declare of a missing queue should not succeed'); },
          () => {}
        )
    );
  });

  it('should emit a generic channel.failed event with failure details', function () {
    const failure = failures.find((f) => f.connectionName === connectionName);
    failure.should.include({
      connectionName: connectionName,
      channelName: 'queue:channel-failure-missing-queue'
    });
    failure.context.should.equal('queue channel for channel-failure-missing-queue');
    failure.error.message.should.contain('404 (NOT-FOUND)');
  });

  it('should emit a connection specific channel.failed event', function () {
    specificFailures.length.should.equal(1);
    specificFailures[0].channelName.should.equal('queue:channel-failure-missing-queue');
  });

  it('should not fail the connection', function () {
    connectionFailed.should.equal(false);
  });

  it('should still be able to use the connection', function () {
    return rabbit.addExchange('channel-failure-ex', 'fanout', { autoDelete: true }, connectionName)
      .then(() => rabbit.publish('channel-failure-ex', { type: 'test', body: 'ok' }, connectionName));
  });

  after(function () {
    subscriptions.forEach((subscription) => subscription.off());
    rabbit.reset();
    return rabbit.shutdown(connectionName);
  });
});
