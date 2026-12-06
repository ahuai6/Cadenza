import { describe, expect, it } from 'vitest';
import { NativeClock } from '../../src/app/playback/native-clock';

/** A player that renews its position every `renewMs` and reports every 50 ms, each report arriving 0-8 ms late. */
function run(renewMs: number, frames = 240) {
  const clock = new NativeClock();
  clock.reset(10, 0);
  const frameMs = 1000 / 60;
  let reportAt = 0,
    worst = 0,
    stood = 0,
    prev = -Infinity;
  const delays = [3, 8, 0, 5, 1, 7, 2, 6];
  let k = 0;
  for (let f = 0; f < frames; f++) {
    const now = f * frameMs;
    while (reportAt <= now) {
      const renewed = 10 + (Math.floor(reportAt / renewMs) * renewMs) / 1000;
      clock.observe({ epoch: 1, t: renewed, run: true, limit: 300 }, reportAt + delays[k++ % delays.length]);
      reportAt += 50;
    }
    const t = clock.time(now);
    if (f > 30) worst = Math.max(worst, Math.abs(t - (10 + now / 1000)));
    if (t <= prev) stood++;
    prev = t;
  }
  return { worst, stood };
}

describe('the Android standard output clock', () => {
  it('runs steadily where the player renews its position only every 250 ms (2026-12-07)', () => {
    const { worst, stood } = run(250);
    expect(stood).toBeLessThanOrEqual(1);
    expect(worst).toBeLessThan(0.06);
  });
  it('follows a player that renews it at every report', () => {
    const { worst, stood } = run(50);
    expect(stood).toBeLessThanOrEqual(1);
    expect(worst).toBeLessThan(0.03);
  });
  it('stands at a seek until the new run reports, then takes it at once', () => {
    const c = new NativeClock();
    c.observe({ epoch: 1, t: 50, run: true, limit: 300 }, 0);
    c.reset(20, 100);
    expect(c.time(150)).toBe(20);
    c.observe({ epoch: 2, t: 20.01, run: true, limit: 300 }, 160);
    expect(c.time(160)).toBeCloseTo(20.01, 3);
    // (a report from before the seek is not taken)
    expect(c.observe({ epoch: 1, t: 50.2, run: true, limit: 300 }, 170)).toBe(false);
  });
  it('never goes back when the player stalls without a word', () => {
    const c = new NativeClock();
    c.observe({ epoch: 1, t: 5, run: true, limit: 300 }, 0);
    let prev = 0;
    for (let now = 0; now < 3000; now += 16) {
      const t = c.time(now);
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
    expect(prev).toBeLessThan(5.9);
  });
});
