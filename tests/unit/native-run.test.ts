import { expect, test, vi } from 'vitest';

// (5.0.3, audit D04: an end the Android player sent for a run the page had already replaced — a seek, a play again —
// was taken as the new run's end, and the song was left for the next one)
const sent: Record<string, unknown>[] = [];
let tell: (m: { data: string }) => void = () => {};
vi.mock('../../src/app/bridge', () => ({
  NativePlayerLine: {
    postMessage: (s: string) => sent.push(JSON.parse(s)),
    addEventListener: (_: string, f: (m: { data: string }) => void) => (tell = f),
  },
  mediaUrl: () => 'm',
  pictureUrl: () => 'p',
}));
vi.mock('../../src/app/state', () => ({ settings: { get: () => ({}), subscribe: () => () => {} } }));
vi.mock('../../src/app/playback/hifi', () => ({ hifi: { get: () => ({}), set() {} }, refresh: async () => {} }));
vi.mock('../../src/app/playback/pcm', () => ({ decodeFile: () => Promise.reject(new Error('unused')) }));
vi.mock('../../src/app/playback/pcm-output', () => ({ balanceOf: () => 1, END_FADE_SECONDS: 1.6 }));
vi.mock('../../src/app/playback/stage', () => ({ engine: { volume: 1, muted: false, clock: { gain() {} } } }));

const { openNative } = await import('../../src/app/playback/native-out');
const from = (o: Record<string, unknown>) => tell({ data: JSON.stringify(o) });

test('an end from a run the page has replaced is not the new run’s', async () => {
  const opening = openNative({ id: 'a', duration: 100 } as never, 0, false, new AbortController().signal);
  const load = sent.find((o) => o.op === 'load')!;
  from({ e: 'ready', seq: load.seq, dur: 100 });
  const out = await opening;
  const first: unknown[] = [];
  out.start(0, (e) => first.push(e));
  const firstRun = sent.filter((o) => o.op === 'play').at(-1)!.epoch as number;
  const second: unknown[] = [];
  out.start(40, (e) => second.push(e));
  // (the first run's end, sent before the player took the seek)
  from({ e: 'ended', seq: load.seq, epoch: firstRun });
  from({ e: 'error', seq: load.seq, epoch: firstRun, msg: 'old' });
  expect(second).toEqual([]);
  const secondRun = sent.filter((o) => o.op === 'play').at(-1)!.epoch as number;
  from({ e: 'ended', seq: load.seq, epoch: secondRun });
  expect(second).toEqual(['ended']);
});
