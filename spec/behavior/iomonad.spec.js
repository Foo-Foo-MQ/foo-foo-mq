require('../setup.js');
const Monad = require('../../src/amqp/iomonad.js');
const EventEmitter = require('events');
const util = require('util');

const Resource = function () {
  this.closed = false;
  EventEmitter.call(this);
};

util.inherits(Resource, EventEmitter);

Resource.prototype.sayHi = function () {
  return 'hello';
};

Resource.prototype.close = function () {
  this.closed = true;
};

describe('IO Monad', function () {
  describe('when resource is acquired successfully', function () {
    let resource, acquiring, releasedHandle, opResult;
    before(function (done) {
      const factory = function () {
        return Promise.resolve(new Resource());
      };

      resource = new Monad({ name: 'test' }, 'resource', factory, Resource, (x) => {
        x.close();
        x.emit('released');
      });

      resource.once('acquiring', function () {
        acquiring = true;
      });

      resource.once('acquired', function () {
        opResult = resource.sayHi()
          .then(function (result) {
            opResult = result;
            resource.release();
            resource.item.emit('close', 'closed');
          });
      });

      releasedHandle = resource.on('released', function () {
        done();
      });
    });

    it('should emit acquiring', function () {
      acquiring.should.equal(true);
    });

    it('should end in released state', function () {
      resource.state.should.equal('released');
    });

    it('should not retain handle to resource', function () {
      should.not.exist(resource.item);
    });

    it('should resolve operation successfully', function () {
      opResult.should.equal('hello');
    });

    after(function () {
      releasedHandle.off();
    });
  });

  describe('when resource is unavailable', function () {
    let resource, error;
    let acquiring = 0;
    let acquiringHandle, failedHandle;
    before(function (done) {
      const factory = function () {
        return Promise.reject(new Error('because no one likes you'));
      };

      resource = new Monad({ name: 'test' }, 'resource', factory, Resource, (x) => {
        x.close();
        x.raise('closed', '');
      });
      acquiringHandle = resource.on('acquiring', function () {
        acquiring++;
      });

      failedHandle = resource.on('failed', function (err) {
        if (acquiring > 1) {
          error = err;
          resource.release();
        }
      });

      resource.once('released', function () {
        done();
      });
    });

    it('should end in released state', function () {
      resource.state.should.equal('released');
    });

    it('should have retried acquisition', function () {
      acquiring.should.be.greaterThan(1);
    });

    it('should not retain handle to resource', function () {
      should.not.exist(resource.item);
    });

    it('should have called resource rejection handler', function () {
      error.should.match(/^Error: because no one likes you$/);
    });

    after(function () {
      acquiringHandle.off();
      failedHandle.off();
    });
  });

  describe('when acquired resource emits an error', function () {
    let resource, error;
    let acquiring = 0;
    let acquiredHandle, acquiringHandle, failedHandle;
    before(function (done) {
      const factory = function () {
        return Promise.resolve(new Resource());
      };

      resource = new Monad({ name: 'test' }, 'resource', factory, Resource, (x) => {
        x.close();
        x.emit('released');
      });

      acquiringHandle = resource.on('acquiring', function () {
        acquiring++;
      });

      acquiredHandle = resource.on('acquired', function () {
        if (acquiring > 1) {
          resource.release();
          resource.item.emit('close', 'closed');
        } else {
          resource.item.emit('error', 'E_TOO_MUCH_BUNNIES - the rabbits caught fire');
        }
      });

      failedHandle = resource.on('failed', function (err) {
        error = error || err;
      });

      resource.once('released', function () {
        done();
      });
    });

    it('should re-acquire (retry)', function () {
      acquiring.should.equal(2);
    });

    it('should end in released state', function () {
      resource.state.should.equal('released');
    });

    it('should have called resource rejection handler', function () {
      error.should.match(/^E_TOO_MUCH_BUNNIES - the rabbits caught fire$/);
    });

    it('should not retain handle to resource', function () {
      should.not.exist(resource.item);
    });

    after(function () {
      acquiredHandle.off();
      acquiringHandle.off();
      failedHandle.off();
    });
  });

  describe('when acquired resource is closed remotely', function () {
    let resource, closeReason;
    let acquiring = 0;
    let acquiredHandle, acquiringHandle;
    before(function (done) {
      const factory = function () {
        return new Promise(function (resolve) {
          process.nextTick(function () {
            resolve(new Resource());
          });
        });
      };

      resource = new Monad({ name: 'test' }, 'resource', factory, Resource, (x) => {
        x.close();
      });

      acquiringHandle = resource.on('acquiring', function () {
        acquiring++;
      });

      acquiredHandle = resource.on('acquired', function () {
        if (acquiring > 1) {
          resource.item.emit('close', 'RabbitMQ hates your face');
        } else {
          resource.item.emit('error', new Error('you didda dum ting'));
        }
      });

      resource.once('closed', function (reason) {
        closeReason = reason;
        done();
      });
    });

    it('should re-acquire (retry)', function () {
      acquiring.should.equal(2);
    });

    it('should capture that resource was closed', function () {
      closeReason.should.eql('RabbitMQ hates your face');
    });

    it('should end in closed state', function () {
      resource.state.should.equal('closed');
    });

    it('should not retain handle to resource', function () {
      should.not.exist(resource.item);
    });

    after(function () {
      acquiredHandle.off();
      acquiringHandle.off();
    });
  });

  describe('when acquired resource is released locally', function () {
    let resource, closeReason;
    let acquiring = 0;
    let acquiredHandle, acquiringHandle;
    before(function (done) {
      const factory = function () {
        return new Promise(function (resolve) {
          process.nextTick(function () {
            resolve(new Resource());
          });
        });
      };

      resource = new Monad({ name: 'test' }, 'resource', factory, Resource, (x) => {
        x.close();
        x.emit('released');
      });

      acquiringHandle = resource.on('acquiring', function () {
        acquiring++;
      });

      acquiredHandle = resource.on('acquired', function () {
        resource.release();
        resource.item.emit('close', 'Blah blah blah closed');
      });

      resource.once('released', function () {
        done();
      });
    });

    it('should emit acquiring once (no retries)', function () {
      acquiring.should.equal(1);
    });

    it('should capture that resource was closed', function () {
      should.not.exist(closeReason);
    });

    it('should end in released state', function () {
      resource.state.should.equal('released');
    });

    it('should not retain handle to resource', function () {
      should.not.exist(resource.item);
    });

    after(function () {
      acquiredHandle.off();
      acquiringHandle.off();
    });
  });

  describe('when operating against a released resource', function () {
    let resource;
    let acquiring = 0;
    let acquiredHandle, acquiringHandle;
    before(function (done) {
      const factory = function () {
        return new Promise(function (resolve) {
          process.nextTick(function () {
            resolve(new Resource());
          });
        });
      };

      resource = new Monad({ name: 'test' }, 'resource', factory, Resource, (x) => {
        x.close();
        x.emit('close', 'closed');
      });

      acquiringHandle = resource.on('acquiring', function () {
        acquiring++;
      });

      acquiredHandle = resource.on('acquired', function () {
        if (acquiring === 1) {
          resource.release();
        }
      });

      resource.once('releasing', function () {
        resource.item.emit('close', 'user closed closefully');
      });

      resource.once('released', function () {
        done();
      });
    });

    it('should not re-acquire on operation', function () {
      acquiring.should.equal(1);
    });

    it('should not resolve operation after release', function () {
      return resource.sayHi().should.be.rejectedWith("Cannot invoke operation 'sayHi' on released resource 'test'");
    });

    it('should end in a released state', function () {
      resource.state.should.equal('released');
    });

    it('should not retain handle to resource', function () {
      should.not.exist(resource.item);
    });

    after(function () {
      acquiredHandle.off();
      acquiringHandle.off();
    });
  });

  describe('when operating against a closed resource', function () {
    let resource, opResult;
    let acquiring = 0;
    let acquiredHandle, acquiringHandle;
    before(function (done) {
      const factory = function () {
        return new Promise(function (resolve) {
          process.nextTick(function () {
            resolve(new Resource());
          });
        });
      };

      resource = new Monad({ name: 'test' }, 'resource', factory, Resource, (x) => {
        x.close();
        x.emit('close', 'you did this');
      });

      acquiringHandle = resource.on('acquiring', function () {
        acquiring++;
      });

      acquiredHandle = resource.on('acquired', function () {
        if (acquiring === 1) {
          resource.item.emit('close', 'RabbitMQ is sleepy now');
        }
      });

      resource.once('closed', function () {
        opResult = resource.sayHi()
          .then(
            (result) => {
              opResult = result;
              resource.release();
            });
      });

      resource.once('released', function () {
        done();
      });
    });

    it('should re-acquire on operation', function () {
      acquiring.should.equal(2);
    });

    it('should resolve operation after close', function () {
      opResult.should.equal('hello');
    });

    it('should end in a released state', function () {
      resource.state.should.equal('released');
    });

    it('should not retain handle to resource', function () {
      should.not.exist(resource.item);
    });

    after(function () {
      acquiredHandle.off();
      acquiringHandle.off();
    });
  });

  describe('when custom wait options are defined', function () {
    let resource, releasedHandle;
    const options = {
      name: 'test',
      waitMin: 1000,
      waitMax: 30000,
      waitIncrement: 1000
    };
    before(function (done) {
      const factory = function () {
        return Promise.resolve(new Resource());
      };

      resource = new Monad(options, 'resource', factory, Resource, (x) => {
        x.close();
        x.emit('released');
      });

      resource.once('acquired', function () {
        resource.sayHi()
          .then((result) => {
            resource.release();
            resource.item.emit('close', 'closed');
          });
      });

      releasedHandle = resource.on('released', function () {
        done();
      });
    });

    it('should have parameters set by options', function () {
      resource.name.should.equal(options.name);
      resource.waitMin.should.equal(options.waitMin);
      resource.waitMax.should.equal(options.waitMax);
      resource.waitIncrement.should.equal(options.waitIncrement);
    });

    it('should have waitInterval equal to waitMin', function () {
      resource.waitInterval.should.equal(options.waitMin);
    });

    after(function () {
      releasedHandle.off();
    });
  });

  describe('when an acquired resource keeps failing right after acquisition', function () {
    let resource;
    let acquisitions = 0;
    let acquiredHandle;
    before(function (done) {
      const factory = function () {
        return Promise.resolve(new Resource());
      };

      resource = new Monad({ name: 'test', waitIncrement: 100, waitMax: 1000 }, 'resource', factory, Resource, (x) => {
        x.close();
        x.emit('released');
      });

      acquiredHandle = resource.on('acquired', function () {
        acquisitions++;
        const item = resource.item;
        process.nextTick(() => item.emit('error', new Error('rejected right after acquisition')));
      });

      setTimeout(function () {
        resource.once('released', function () {
          done();
        });
        resource.release();
      }, 700);
    });

    it('should back off between retries instead of retrying in a tight loop', function () {
      // retries wait 0, 100, 200, 300ms ... so only a handful fit in 700ms;
      // without backoff this would be hundreds of acquisitions
      acquisitions.should.be.within(3, 6);
    });

    after(function () {
      acquiredHandle.off();
    });
  });

  describe('when an acquired resource stays healthy after failures', function () {
    let resource;
    let acquisitions = 0;
    let acquiredHandle;
    let intervalBeforeHealthy;
    before(function (done) {
      const factory = function () {
        return Promise.resolve(new Resource());
      };

      resource = new Monad({ name: 'test', waitMin: 0, waitIncrement: 50, waitMax: 300 }, 'resource', factory, Resource, (x) => {
        x.close();
        x.emit('released');
      });

      acquiredHandle = resource.on('acquired', function () {
        acquisitions++;
        const item = resource.item;
        if (acquisitions <= 3) {
          process.nextTick(() => item.emit('error', new Error('flapping')));
        } else {
          intervalBeforeHealthy = resource.waitInterval;
          // stay acquired for longer than waitMax
          setTimeout(done, 400);
        }
      });
    });

    it('should have grown the backoff while failing', function () {
      intervalBeforeHealthy.should.be.above(0);
    });

    it('should reset the backoff once the resource has stayed acquired for waitMax', function () {
      resource.waitInterval.should.equal(0);
    });

    after(function () {
      acquiredHandle.off();
      const released = resource.release();
      resource.item.emit('close', 'closed');
      return released;
    });
  });
});
