import { beforeEach, expect, test, vi } from 'vitest';

// (5.0.3, audit D03 and D05: an open cancelled while the reader had not answered never settled, and a seek whose new
// stream failed kept that stream in the player's map. The real PcmTrack and PcmOutput, with a player that records the
// streams it holds.)
vi.mock('../../src/engine/stream/pcm-feed.worker.ts?worker&inline', () => ({ default: class {} }));
const held = new Map<number, import('../../src/engine/stream/pcm-player').PcmTrack>();
let seg = 0;
vi.mock('../../src/engine', async () => {
  const { PcmTrack } = await import('../../src/engine/stream/pcm-player');
  class PcmPlayer {
    async open(_source: unknown, at: number) {
      const track = new PcmTrack(this as never, ++seg, at, 48000);
      held.set(track.seg, track);
      return track;
    }
    command() {}
    release(track: { seg: number }) {
      held.delete(track.seg);
    }
    heardFrame() {
      return 0;
    }
  }
  return { PcmPlayer };
});
vi.mock('../../src/app/playback/stage', () => ({
  engine: { clock: { gain() {} }, muted: false, volume: 1 },
}));
vi.mock('../../src/app/playback/balance', () => ({ balanceFor: () => 0 }));
vi.mock('../../src/app/bridge', () => ({ mediaUrl: () => 'm', pcmUrl: () => 'p' }));
vi.mock('../../src/app/playback/pcm', () => ({ decodeFile: () => Promise.reject(new Error('unused')) }));

const { PcmOutput } = await import('../../src/app/playback/pcm-output');
const song = { id: 'a', duration: 100 } as never;
const flush = () => new Promise((r) => setTimeout(r, 0));
const meta = { t: 'meta', seg: 0, length: 100, first: 0, srcRate: 48000, srcChannels: 2, bits: 16, native: true };
const answer = (n: number) => held.get(n)!.feedReport({ ...meta, seg: n } as never);
const refuse = (n: number) => held.get(n)!.feedReport({ t: 'error', seg: n, message: 'bad' } as never);

beforeEach(() => {
  held.clear();
});

test('an open cancelled before the reader answers settles at once and holds nothing', { timeout: 2000 }, async () => {
  const abort = new AbortController();
  const opening = PcmOutput.open(song, 0, false, abort.signal);
  await flush();
  expect(held.size).toBe(1);
  abort.abort(new Error('superseded'));
  await expect(opening).rejects.toThrow('superseded');
  expect(held.size).toBe(0);
});

test('a seek whose stream fails, then a stop, leaves no stream behind', async () => {
  const opening = PcmOutput.open(song, 0, false);
  await flush();
  answer(seg);
  const out = await opening;
  const events: unknown[] = [];
  out.start(12, (e) => events.push(e));
  await flush();
  refuse(seg);
  await flush();
  expect(events).toEqual([{ error: 'bad' }]);
  out.stop();
  expect(held.size).toBe(0);
});

test('a seek given up by a pause, another seek or a stop lets its stream go', async () => {
  const opening = PcmOutput.open(song, 0, false);
  await flush();
  answer(seg);
  const out = await opening;
  out.start(12, () => {});
  await flush();
  out.pause();
  expect(held.size).toBe(0);
  out.start(20, () => {});
  await flush();
  out.start(30, () => {});
  await flush();
  expect(held.size).toBe(1);
  answer(seg);
  await flush();
  expect(held.size).toBe(1);
  out.stop();
  expect(held.size).toBe(0);
});
