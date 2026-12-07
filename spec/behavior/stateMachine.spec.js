require('../setup.js');
const StateMachine = require('../../src/stateMachine');

function start (states, initialState = 'idle') {
  const machine = new StateMachine();
  machine.log = [];
  machine._start('test', initialState, states);
  return machine;
}

describe('StateMachine', function () {
  describe('when started', function () {
    it('should enter the initial state', function () {
      const machine = start({
        idle: {
          _onEnter: ({ ctx }) => ctx.log.push('enter idle')
        }
      });
      machine.state.should.equal('idle');
      machine.log.should.eql(['enter idle']);
    });

    // machina 8.2.0 runs such an `_onEnter` twice when the machine starts in that state directly
    it("should run the initial state's _onEnter once when it moves on to another state", function () {
      const machine = start({
        setup: {
          _onEnter: ({ ctx }) => {
            ctx.log.push('enter setup');
            ctx.transition('running');
          }
        },
        running: {
          _onEnter: ({ ctx }) => ctx.log.push('enter running')
        }
      }, 'setup');
      machine.state.should.equal('running');
      machine.log.should.eql(['enter setup', 'enter running']);
    });
  });

  describe('when handling an input', function () {
    it('should pass its arguments to the handler', function () {
      const machine = start({
        idle: {
          go: ({ ctx }, a, b) => ctx.log.push([a, b])
        }
      });
      machine.handle('go', 1, 2);
      machine.log.should.eql([[1, 2]]);
    });

    it('should transition to the state a handler names with a string', function () {
      const machine = start({
        idle: { go: 'running' },
        running: {}
      });
      machine.handle('go');
      machine.state.should.equal('running');
    });

    it('should ignore an input the current state has no handler for', function () {
      const machine = start({ idle: {} });
      machine.handle('unknown');
      machine.state.should.equal('idle');
    });
  });

  describe('when deferring an input', function () {
    let machine;
    beforeEach(function () {
      machine = start({
        idle: {
          go: ({ defer }) => defer({ until: 'ready' }),
          later: ({ defer }) => defer(),
          prepare: 'preparing'
        },
        preparing: {
          later: ({ ctx }) => ctx.log.push('later in preparing'),
          ready: 'ready'
        },
        ready: {
          go: ({ ctx }, n) => ctx.log.push(`go ${n} in ready`)
        }
      });
    });

    it('should replay it, with its arguments, once the machine enters the named state', function () {
      machine.handle('go', 1);
      machine.handle('prepare');
      machine.log.should.eql([]);
      machine.handle('ready');
      machine.log.should.eql(['go 1 in ready']);
    });

    it('should replay it on the next transition when no state is named', function () {
      machine.handle('later');
      machine.handle('prepare');
      machine.log.should.eql(['later in preparing']);
    });
  });

  // ctx.transition() acts immediately, as this.transition() did with machina 4. Returning the state
  // name from _onEnter instead would run the entered state's deferred inputs before moving on.
  describe('when _onEnter moves on to another state', function () {
    it('should not replay inputs deferred until the state it left', function () {
      const machine = start({
        idle: {
          fail: ({ ctx, defer }) => {
            defer({ until: 'failed' });
            ctx.transition('failed');
          }
        },
        failed: {
          _onEnter: ({ ctx }) => ctx.transition('unreachable'),
          fail: ({ ctx }) => ctx.log.push('fail replayed in failed')
        },
        unreachable: {
          retry: 'failed',
          fail: ({ ctx }) => ctx.log.push('fail replayed in unreachable')
        }
      });
      machine.handle('fail');
      machine.state.should.equal('unreachable');
      machine.log.should.eql([]);
    });
  });

  describe('as an emitter', function () {
    it('should deliver its events to subscribers', function () {
      const machine = start({ idle: { go: ({ ctx }) => ctx.emit('went', 1) } });
      const seen = [];
      machine.on('went', (data) => seen.push(data));
      machine.handle('go');
      seen.should.eql([1]);
    });
  });
});
