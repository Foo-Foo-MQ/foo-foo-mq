require('../setup.js');
const _ = require('lodash');
const queueFsm = require('../../src/queueFsm');
const noOp = function () {};
const emitter = require('./emitter');
const AckBatch = require('../../src/ackBatch.js');

function channelFn (options) {
  const channel = {
    name: options.name,
    type: options.type,
    channel: emitter(),
    define: noOp,
    destroy: noOp,
    finalize: noOp,
    purge: noOp,
    release: noOp,
    getMessageCount: noOp,
    subscribe: noOp,
    unsubscribe: noOp
  };
  const channelMock = sinon.mock(channel);

  return {
    channel,
    mock: channelMock,
    factory: function () {
      return Promise.resolve(channel);
    }
  };
}

describe('Queue FSM', function () {
  describe('when initialization fails', function () {
    let connection, topology, queue, channel, channelMock, options, error;

    before(function (done) {
      options = { name: 'test', type: 'test' };
      connection = emitter();
      connection.addQueue = noOp;
      topology = emitter();

      const ch = channelFn(options);
      channel = ch.channel;
      channelMock = ch.mock;
      channelMock
        .expects('define')
        .once()
        .returns(Promise.reject(new Error('nope')));

      queue = queueFsm(options, connection, topology, {}, ch.factory);
      queue.on('failed', function (err) {
        error = err;
        done();
      }).once();
    });

    it('should have failed with an error', function () {
      error.toString().should.equal('Error: nope');
    });

    it('should be in failed state', function () {
      queue.state.should.equal('failed');
    });

    describe('when subscribing in failed state', function () {
      it('should reject subscribe with an error', function () {
        return queue.subscribe().should.be.rejectedWith(/nope/);
      });
    });

    describe('when purging in failed state', function () {
      it('should reject purge with an error', function () {
        return queue.purge().should.be.rejectedWith(/nope/);
      });
    });

    describe('when checking in failed state', function () {
      it('should reject check with an error', function () {
        return queue.check().should.be.rejectedWith(/nope/);
      });
    });

    describe('when releasing in failed state', function () {
      before(function () {
        channelMock
          .expects('release')
          .once()
          .resolves();

        return queue.release();
      });

      it('should release the channel', function () {
        channelMock.verify();
      });

      it('should stop listening to the channel and connection', function () {
        // otherwise the channel's retries would keep redeclaring the queue after release
        _.flatten(_.values(channel.channel.handlers)).length.should.equal(0);
        _.flatten(_.values(connection.handlers)).length.should.equal(0);
      });

      it('should be released', function () {
        queue.state.should.equal('released');
      });
    });

    after(function () {
      channelMock.restore();
    });
  });

  describe('when the channel cannot be acquired', function () {
    let queue;

    before(function (done) {
      const options = { name: 'test', type: 'test' };
      const connection = emitter();
      connection.addQueue = noOp;
      const topology = emitter();

      queue = queueFsm(options, connection, topology, {}, () => Promise.reject(new Error('no channel')));
      queue.on('failed', function () {
        done();
      }).once();
    });

    it('should be in failed state', function () {
      queue.state.should.equal('failed');
    });

    describe('when releasing', function () {
      before(function () {
        return queue.release();
      });

      it('should be released', function () {
        queue.state.should.equal('released');
      });
    });
  });

  describe('when initializing succeeds', function () {
    let connection, topology, queue, ch, channelMock, options, error;

    before(function (done) {
      options = { name: 'test', type: 'test' };
      connection = emitter();
      connection.addQueue = noOp;
      topology = emitter();

      ch = channelFn(options);
      channelMock = ch.mock;
      channelMock
        .expects('define')
        .once()
        .resolves(true);

      queue = queueFsm(options, connection, topology, {}, ch.factory);
      queue.once('failed', function (err) {
        error = err;
        done();
      }).once();
      queue.once('defined', function () {
        done();
      }).once();
    });

    it('should not have failed', function () {
      should.not.exist(error);
    });

    it('should be in ready state', function () {
      queue.state.should.equal('ready');
    });

    describe('when subscribing in ready state', function () {
      before(function () {
        channelMock
          .expects('subscribe')
          .once()
          .resolves(true);
      });

      it('should resolve subscribe without error', function () {
        queue.subscribe();
        return queue.subscribe().should.be.fulfilled;
      });

      it('should change options.subscribe to true', function () {
        options.subscribe.should.equal(true);
      });

      it('should be in subscribed state', function () {
        queue.state.should.equal('subscribed');
      });
    });

    describe('when purging in ready state', function () {
      before(function () {
        channelMock
          .expects('purge')
          .once()
          .resolves(10);

        channelMock
          .expects('subscribe')
          .once()
          .resolves(true);
      });

      it('should resolve purge without error and resubscribe', function (done) {
        queue.on('subscribed', function () {
          queue.state.should.equal('subscribed');
          done();
        });
        queue.purge().should.eventually.equal(10);
      });
    });

    describe('when checking after subscribed state', function () {
      it('should be in subscribed state', function () {
        return queue.state.should.equal('subscribed');
      });

      it('should resolve check without error', function () {
        return queue.check().should.be.fulfilled;
      });
    });

    describe('when unsubscribing', function () {
      before(function () {
        channelMock
          .expects('unsubscribe')
          .once()
          .resolves(true);
      });

      it('should resolve unsubscribe without error', function () {
        return queue.unsubscribe().should.be.fulfilled;
      });

      it('should change options.subscribe to false', function () {
        options.subscribe.should.equal(false);
      });
    });

    describe('when channel is closed remotely', function () {
      let channel;
      before(function (done) {
        channelMock
          .expects('define')
          .once()
          .resolves();

        queue.once('defined', function () {
          done();
        });

        queue.once('closed', function () {
          queue.check();
        });

        ch.factory().then(function (q) {
          channel = q.channel;
          q.channel.raise('closed');
        });
      });

      it('should reinitialize without error on check', function () {
        should.not.exist(error);
      });

      it('should be in a ready state', function () {
        queue.state.should.equal('ready');
      });

      it('should not duplicate subscriptions to channel events', function () {
        _.each(channel.handlers, function (list, name) {
          list.length.should.equal(1);
        });
      });
    });

    describe('when releasing', function () {
      before(function () {
        channelMock
          .expects('release')
          .once()
          .resolves();

        return queue.release();
      });

      it('should remove handlers from topology and connection', function () {
        _.flatten(_.values(connection.handlers)).length.should.equal(0);
        _.flatten(_.values(topology.handlers)).length.should.equal(0);
      });

      it('should release channel instance', function () {
        should.not.exist(queue.channel);
      });

      describe('when checking a released queue', function () {
        it('should be released', function () {
          return queue.state.should.equal('released');
        });

        it('should reject check', function () {
          return queue.check().should.be.rejectedWith('Cannot establish queue \'test\' after intentionally closing its connection');
        });
      });
    });

    after(function () {
      connection.reset();
      topology.reset();
      channelMock.restore();
    });
  });

  describe('when a subscribed queue\'s channel fails with an ack still batched', function () {
    let connection, topology, queue, ch;
    const resolved = [];

    before(function () {
      const options = { name: 'stale-acks', type: 'test' };
      connection = emitter();
      connection.addQueue = noOp;
      topology = emitter();
      ch = channelFn(options);
      ch.channel.messages = new AckBatch(options.name, 'test', (status, data) => {
        if (status !== 'waiting') {
          resolved.push({ status, tag: data.tag });
        }
        return Promise.resolve(true);
      });
      ch.mock.expects('define').atLeast(1).resolves(true);
      ch.mock.expects('subscribe').atLeast(1).resolves(true);

      queue = queueFsm(options, connection, topology, {}, ch.factory);
      return new Promise((resolve) => queue.once('defined', resolve))
        .then(() => queue.subscribe())
        .then(() => {
          // acked by the handler, but only queued until the next batch flush
          const message = ch.channel.messages.getMessageOps(1);
          ch.channel.messages.addMessage(message);
          message.ack();
          ch.channel.channel.raise('failed', new Error('406 (PRECONDITION-FAILED)'));
          // the batch flushes before the channel has been re-acquired: anything sent now
          // would be replayed on the new channel, where tag 1 is unknown
          ch.channel.messages._processBatch();
          return new Promise((resolve) => setTimeout(resolve, 0));
        });
    });

    it('should not send the stale ack', function () {
      resolved.should.eql([]);
    });

    after(function () {
      ch.channel.messages.ignoreSignal();
      connection.reset();
      topology.reset();
      ch.mock.restore();
    });
  });

  // When a queue's channel is reacquired the queue is declared again. If the queue is released
  // while that declare is still in flight, its outcome must not move the queue out of 'released':
  // a 'failed' there also makes the topology forget the queue, so it isn't rebuilt on reconnect.
  ['rejects', 'resolves'].forEach(function (outcome) {
    describe(`when released while a redeclare is in flight and the redeclare ${outcome}`, function () {
      let queue, pending, defines;
      const events = [];

      before(function () {
        defines = 0;
        const options = { name: 'test', type: 'test' };
        const connection = emitter();
        connection.addQueue = noOp;
        const channel = {
          channel: emitter(),
          messages: { changeName: noOp },
          define: function () {
            defines++;
            if (defines === 1) {
              return Promise.resolve({ queue: 'test' });
            }
            return new Promise(function (resolve, reject) {
              pending = { resolve, reject };
            });
          },
          release: () => Promise.resolve(),
          getMessageCount: () => 0
        };
        queue = queueFsm(options, connection, emitter(), {}, () => Promise.resolve(channel));
        return new Promise((resolve) => queue.once('defined', resolve))
          .then(() => {
            queue.on('failed', () => events.push('failed'));
            queue.on('defined', () => events.push('defined'));
            channel.channel.raise('acquired');
            return queue.release();
          })
          .then(() => {
            if (outcome === 'rejects') {
              pending.reject(new Error('Channel ended, no reply will be forthcoming'));
            } else {
              pending.resolve({ queue: 'test' });
            }
            return new Promise((resolve) => setTimeout(resolve, 10));
          });
      });

      it('should have started the redeclare before releasing', function () {
        defines.should.equal(2);
      });

      it('should stay released', function () {
        queue.state.should.equal('released');
      });

      it('should not emit failed or defined after release', function () {
        events.should.eql([]);
      });
    });
  });
});
