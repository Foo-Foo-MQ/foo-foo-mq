const { createBehavioralFsm } = require('machina');
const { mixInto } = require('./emitter');

// The base for foo-foo-mq's state machines: connections, queues, exchanges and the channel and
// connection wrappers (amqp/iomonad.js).
//
// Each instance is the machina client: state handlers receive it as `ctx`, and everything an
// instance keeps (timers, pending operations, the underlying amqplib object) lives on it. Instances
// are also emitters (see emitter.js), which is how the rest of foo-foo-mq follows them.
//
// Handlers are machina 8 handlers, `({ ctx, defer }, ...args)`. `ctx.transition()` and
// `ctx.handle()` act immediately, as `this.transition()` and `this.handle()` did with machina 4, so
// a transition made inside a handler or `_onEnter` happens at that point rather than after it
// returns. `defer()` replaces `deferUntilTransition()`: `defer({ until: 'ready' })` replays the
// input once the machine enters `ready`, and `defer()` on the next transition.
class StateMachine {
  // Defines the instance's behavior and enters `initialState`. A behavioral FSM is used, rather
  // than `createFsm`, because it doesn't enter the initial state until asked to, so the instance is
  // complete before the first `_onEnter` runs.
  //
  // The machine starts in an empty `uninitialized` state and then transitions to `initialState`,
  // as machina 4 did. Starting directly in `initialState` would run its `_onEnter` twice when that
  // `_onEnter` moves on to another state (as `setup` does for exchanges): machina 8.2.0 first
  // enters the initial state while initializing the client, then performs the requested
  // transition to it again from wherever `_onEnter` went. `createFsm` does the same.
  _start (id, initialState, states) {
    this._fsm = createBehavioralFsm({
      id,
      initialState: 'uninitialized',
      states: Object.assign({ uninitialized: {} }, states)
    });
    this._fsm.transition(this, initialState);
  }

  get state () {
    return this._fsm.currentState(this);
  }

  handle (inputName, ...args) {
    this._fsm.handle(this, inputName, ...args);
  }

  transition (state) {
    this._fsm.transition(this, state);
  }
}

mixInto(StateMachine);

module.exports = StateMachine;
