import { expect, it, vi } from 'vitest';
import { AudioClock } from '../../src/engine/audio';

it('holds its last output position on suspend, even while the wall clock advances', () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  try {
    const source = { connect() {}, start() {}, stop() {}, disconnect() {} };
    let state: AudioContextState = 'running';
    let currentTime = 1;
    const context = {
      get state() {
        return state;
      },
      get currentTime() {
        return currentTime;
      },
      getOutputTimestamp: () => ({ contextTime: 0.25, performanceTime: 50 }),
      createGain: () => ({ connect() {} }),
      createBufferSource: () => source,
      resume: () => Promise.resolve(),
    };
    const clock = new AudioClock(() => context as unknown as AudioContext);
    clock.start(3, { getChannelData: () => new Float32Array() } as unknown as AudioBuffer, 0, 20);
    vi.advanceTimersByTime(1000);
    currentTime = 1.3;
    const before = clock.now(0);
    expect(before).toBeGreaterThan(3);
    state = 'suspended';
    vi.advanceTimersByTime(500);
    expect(clock.now(0)).toBe(before);
    clock.stop();
  } finally {
    vi.useRealTimers();
  }
});

it("follows an output timestamp that names a frame still ahead (Android's), moving on every frame and never back", () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  try {
    // the frame truly heard at a moment (ms): context time 10 s at the start, one second per second
    const truth = (ms: number) => 10 + ms / 1000;
    let ts = { contextTime: 10, performanceTime: 1 };
    const context = {
      state: 'running' as AudioContextState,
      get currentTime() {
        // (the context renders ahead of the speaker by its output's latency)
        return truth(performance.now()) + 0.12;
      },
      getOutputTimestamp: () => ts,
      createGain: () => ({ connect() {} }),
      createBufferSource: () => ({ connect() {}, start() {}, stop() {}, disconnect() {} }),
      resume: () => Promise.resolve(),
    };
    const clock = new AudioClock(() => context as unknown as AudioContext);
    clock.start(0, { getChannelData: () => new Float32Array() } as unknown as AudioBuffer, 0, 60);
    const leads = [140, 20, 90, 0, 120, 60];
    let prev = -Infinity,
      worst = 0;
    for (let frame = 0; frame < 120; frame++) {
      const now = 1 + frame * 16;
      vi.advanceTimersByTime(now - performance.now());
      // renewed every 90 ms, naming the frame that will be heard `lead` ms from now
      if (frame % 6 === 0) {
        const lead = leads[(frame / 6) % leads.length];
        ts = { contextTime: truth(now + lead), performanceTime: now + lead };
      }
      const heard = clock.heardTime();
      if (frame > 0) expect(heard).toBeGreaterThan(prev);
      worst = Math.max(worst, Math.abs(heard - truth(now)));
      prev = heard;
    }
    expect(worst).toBeLessThan(0.005);
    clock.stop();
  } finally {
    vi.useRealTimers();
  }
});
