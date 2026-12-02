// The frame-rate cap (engine/pace.ts): evenly spaced frames, the nearest whole number of display frames to the cap.
import { describe, it, expect } from 'vitest';
import { frameDue } from '../../src/engine/pace';

/** Frames drawn in a second on a display of `hz` under a cap of `fps`, with the display's frame time known or not. */
function rate(hz: number, fps: number, known = true) {
  const refresh = 1000 / hz;
  let last = -Infinity,
    n = 0;
  const gaps = new Set<number>();
  for (let i = 0; i < hz * 4; i++) {
    const now = i * refresh;
    if (frameDue(now, last, fps, known ? refresh : Infinity)) {
      if (isFinite(last) && now >= 1000) gaps.add(Math.round((now - last) / refresh));
      last = now;
      if (now >= 1000 && now < 3000) n++;
    }
  }
  return { fps: n / 2, gaps: [...gaps] };
}

describe('frame-rate cap', () => {
  it('draws every frame with no cap', () => {
    expect(rate(240, 0).fps).toBe(240);
  });
  it('halves a 240 Hz display for a cap of 120, evenly', () => {
    expect(rate(240, 120)).toEqual({ fps: 120, gaps: [2] });
  });
  it('draws every frame of a 165 or 144 Hz display under 120, never fewer (the old timing gave 82 at 165 Hz)', () => {
    expect(rate(165, 120)).toEqual({ fps: 165, gaps: [1] });
    expect(rate(144, 120)).toEqual({ fps: 144, gaps: [1] });
  });
  it('keeps a 60 Hz display at 60, and a cap of 30 at every second frame', () => {
    expect(rate(60, 120).fps).toBe(60);
    expect(rate(60, 30)).toEqual({ fps: 30, gaps: [2] });
  });
  it('times by the cap alone until the display is known', () => {
    expect(rate(240, 120, false).fps).toBe(120);
  });
});
