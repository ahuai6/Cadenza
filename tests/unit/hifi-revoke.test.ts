import { beforeEach, expect, test, vi } from 'vitest';

// (5.0.3, audit D01: the next song taken out of the queue was let go only when the 1500 ms preload timer fired, so a
// song ending inside that window was followed by one no longer in the queue)
const sent: Record<string, unknown>[] = [];
let emit: (e: Record<string, unknown>) => void = () => {};
vi.mock('../../src/app/bridge', () => ({
  AudioOut: {
    cmd: (o: Record<string, unknown>) => {
      sent.push(o);
      return Promise.resolve(true);
    },
    onEvent: (f: (e: Record<string, unknown>) => void) => {
      emit = f;
    },
    state: () => Promise.resolve({}),
  },
  NativePlayerLine: null,
}));
vi.mock('../../src/app/state', () => ({
  settings: { get: () => ({ audioOut: 'hifi' }) },
}));

const flush = () => new Promise((r) => setTimeout(r, 0));
const ev = (e: Record<string, unknown>) => emit({ processEpoch: 1, epoch: 1, ...e });

beforeEach(() => {
  sent.length = 0;
  vi.resetModules();
});

async function playing() {
  const hifi = await import('../../src/app/playback/hifi');
  const ready = hifi.load('a', new AbortController().signal);
  await flush();
  const load = sent.find((o) => o.cmd === 'load')!;
  ev({ ev: 'ready', seq: load.seq, dur: 100, src: {}, out: {} });
  await ready;
  const events: unknown[] = [];
  hifi.start(load.seq as number, 0, (e) => events.push(e));
  const play = sent.find((o) => o.cmd === 'play')!;
  return { hifi, seq: load.seq as number, run: play.run as number, events };
}

test('a next song no longer in the queue is let go at once', async () => {
  const { hifi } = await playing();
  await hifi.preload('b');
  expect(sent.some((o) => o.cmd === 'chain')).toBe(true);
  sent.length = 0;
  // (the same next song: nothing to let go)
  hifi.revokeNext('b');
  expect(sent).toEqual([]);
  hifi.revokeNext(null);
  expect(sent).toEqual([{ cmd: 'clearnext' }]);
});

test('one already joined into the stream is stopped as the song before it ends', async () => {
  const { hifi, run, seq, events } = await playing();
  await hifi.preload('b');
  const next = sent.find((o) => o.cmd === 'chain')!;
  ev({ ev: 'joined', seq: next.next, runId: next.run });
  sent.length = 0;
  hifi.revokeNext('c');
  // (the song before is still heard: nothing stops yet)
  expect(sent).toEqual([]);
  ev({ ev: 'ended', seq, runId: run });
  expect(sent).toEqual([{ cmd: 'stop', seq: next.next }]);
  expect(events).toEqual(['ended']);
});
