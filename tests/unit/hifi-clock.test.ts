import { expect, test } from 'vitest';
import { HifiClock } from '../../src/app/playback/hifi-clock';

// (4.0.0-alpha.21: a running stream goes on through a late report — up to 160 ms past it — instead of stopping at the
// frames submitted as of that report, 55 ms at most: the picture stalled and jumped on an idle computer)
test('a running stream goes on past a late report, up to its grace, and no further', () => {
  const clock = new HifiClock();
  clock.reset(4);
  expect(clock.time(9_000)).toBe(4);
  expect(clock.observe({ epoch: 2, t: 4.01, run: true, limit: 4.035 }, 9_000)).toBe(true);
  expect(clock.time(9_010)).toBeCloseTo(4.02, 6);
  // (a report 120 ms late: the time has gone on with the music)
  expect(clock.time(9_120)).toBeCloseTo(4.13, 6);
  expect(clock.time(9_900)).toBeCloseTo(4.17, 6);
  expect(clock.observe({ epoch: 2, t: 4.18, run: true, limit: 5 }, 9_900)).toBe(true);
  expect(clock.time(10_400)).toBeCloseTo(4.34, 6);
});

test('jitter stays monotonic, a device loss freezes, and a new device rejects the old epoch', () => {
  const clock = new HifiClock();
  clock.reset(1);
  clock.observe({ epoch: 7, t: 1.02, run: true, limit: 1.06 }, 100);
  expect(clock.time(128)).toBeCloseTo(1.048, 6);
  // (a report behind the time shown: the time holds, never steps back)
  clock.observe({ epoch: 7, t: 1.04, run: true, limit: 1.08 }, 128);
  expect(clock.time(128)).toBeCloseTo(1.048, 6);
  clock.observe({ epoch: 7, t: 1.04, run: false, limit: 1.04 }, 142);
  expect(clock.time(1500)).toBe(1.04);
  expect(clock.observe({ epoch: 8, t: 1.05, run: true, limit: 1.1 }, 1510)).toBe(true);
  expect(clock.observe({ epoch: 7, t: 2, run: true, limit: 3 }, 1515)).toBe(false);
  expect(clock.time(1515)).toBeCloseTo(1.055, 6);
  expect(clock.time(2000)).toBeCloseTo(1.21, 6);
  clock.reset(0.3);
  expect(clock.time(3000)).toBe(0.3);
});
