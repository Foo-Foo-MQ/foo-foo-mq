require('../setup.js');
const _ = require('lodash');
const { debounce, throttle } = require('../../src/timing');

/*
  src/timing.js is a line-for-line port of lodash 4.18.1's debounce and throttle, which monologue
  and postal used for the subscription timing operators. These specs check it against lodash itself
  (a dev dependency), driving both with the same call schedules under a fake clock.

  Calls are scheduled with setTimeout before the function under test creates its own timers, so a
  call and an internal timer due in the same millisecond run call-first, as they would in practice.
*/

// Runs `schedule` ([time, value] pairs) through the function `make` wraps and records each
// delivery as [time, value].
function record (make, schedule, horizon) {
  const clock = sinon.useFakeTimers();
  try {
    const deliveries = [];
    const wrapped = make((value) => deliveries.push([Date.now(), value]));
    schedule.forEach(([at, value]) => setTimeout(() => wrapped(value), at));
    clock.tick(horizon);
    return deliveries;
  } finally {
    clock.restore();
  }
}

describe('Timing', function () {
  describe('when debouncing a burst of calls', function () {
    it('should deliver only the latest value, once the wait has passed since the last call', function () {
      record((fn) => debounce(fn, 30), [[0, 1], [10, 2], [20, 3]], 200).should.eql([[50, 3]]);
    });
  });

  describe('when throttling a steady stream of calls', function () {
    it('should deliver once per window, with the latest value', function () {
      const stream = Array.from({ length: 30 }, (unused, i) => [i * 10, i + 1]);
      record((fn) => throttle(fn, 100), stream, 400).should.eql([[0, 1], [100, 11], [200, 21], [300, 30]]);
    });
  });

  describe('compared with lodash 4.18.1', function () {
    // the configurations monologue and postal used
    const configurations = {
      'debounce (trailing)': (wait) => [(fn) => debounce(fn, wait), (fn) => _.debounce(fn, wait)],
      'debounce with immediate (leading only)': (wait) => [
        (fn) => debounce(fn, wait, { leading: true, trailing: false }),
        (fn) => _.debounce(fn, wait, { leading: true, trailing: false })
      ],
      throttle: (wait) => [(fn) => throttle(fn, wait), (fn) => _.throttle(fn, wait)]
    };

    // a small deterministic generator, so any failure reproduces. It uses the high bits: an LCG's
    // low bits cycle with a very short period (taking them made every schedule use the same wait).
    let seed = 20261128;
    const random = (n) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return Math.floor((seed / 0x80000000) * n);
    };
    const waits = [10, 25, 50, 100];
    const schedules = Array.from({ length: 150 }, () => {
      let at = 0;
      return {
        wait: waits[random(waits.length)],
        calls: Array.from({ length: 1 + random(25) }, (unused, i) => {
          at += random(60);
          return [at, i + 1];
        })
      };
    });

    Object.keys(configurations).forEach((name) => {
      it(`should deliver exactly what lodash does for ${name}`, function () {
        schedules.forEach(({ wait, calls }) => {
          const [ours, theirs] = configurations[name](wait);
          const horizon = calls[calls.length - 1][0] + wait * 3;
          const expected = record(theirs, calls, horizon);
          record(ours, calls, horizon).should.eql(expected, `wait ${wait}, calls ${JSON.stringify(calls)}`);
        });
      });
    });
  });
});
