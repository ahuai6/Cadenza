// Visual worlds, phase 4b: a Folia runtime made for the screen is prepared between frames before it is drawn — its first
// build never lands in a frame the listener sees — while an offline frame (an export's) still draws at once.
import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.hoisted(() => {
  const inert: object = new Proxy(() => inert, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : inert),
    apply: () => inert,
  });
  (globalThis as Record<string, unknown>).OffscreenCanvas ??= class {
    constructor(
      public width = 0,
      public height = 0,
    ) {}
    getContext() {
      return inert;
    }
  };
});
// (a runtime that records what it is asked to do; its preparation finishes when the test says)
const made = vi.hoisted(() => [] as FakeWorld[]);
interface FakeWorld {
  prepares: number;
  draws: number;
  destroyed: boolean;
  finish: () => void;
}
vi.mock('../../src/folia/engines/sonnet', async (original) => ({
  ...(await original<typeof import('../../src/folia/engines/sonnet')>()),
  SonnetEngine: class {
    readonly id = 'sonnet';
    readonly hasLyrics = true;
    readonly ready = true;
    rec: FakeWorld = { prepares: 0, draws: 0, destroyed: false, finish: () => {} };
    constructor() {
      made.push(this.rec);
    }
    prepare() {
      this.rec.prepares++;
      return new Promise<void>((resolve) => (this.rec.finish = resolve));
    }
    render() {
      this.rec.draws++;
      return { source: {} as CanvasImageSource, width: 1, height: 1 };
    }
    setTuning() {}
    destroy() {
      this.rec.destroyed = true;
    }
  },
}));
import { readFileSync } from 'node:fs';
import { parse } from '../../src/lyrics/parse';
import { buildLyrics } from '../../src/lyrics/model';
import { RhythmMap } from '../../src/rhythm/map';
import { presetStyle, normalizeStyle } from '../../src/theme/style';
import { stagePlan } from '../../src/director';
import { paletteOf } from '../../src/render/palette';
import { ENGINE_WAIT, engineLayer, engineFor, prepareWorld, releaseWorld } from '../../src/render/engines';
import type { RenderFrame } from '../../src/render/frame';

const LRC = readFileSync(new URL('../fixtures/long.lrc', import.meta.url), 'utf8');
const style = normalizeStyle({ ...presetStyle('cover'), preset: 'custom', engine: 'sonnet' });
function frame(offline = false): RenderFrame {
  const map = RhythmMap.grid(112, 0.3, 160);
  const p = parse(LRC),
    musicEnd = Math.max(...p.lines.map((l) => l.t)) + 6;
  const plan = stagePlan({
    doc: buildLyrics(p, map, musicEnd),
    map,
    style,
    aspect: 16 / 10,
    musicEnd,
    endLen: 3.5,
    song: { on: true, title: 'T', artist: 'A', composer: 'C' },
    labels: { composer: 'c', lyricist: 'l', artist: 'a' },
  });
  return {
    plan,
    style,
    pal: paletteOf(style),
    ambient: { base: [20, 20, 30], cols: [] },
    t: 12,
    W: plan.W,
    H: plan.H,
    px: 1,
    motion: 1,
    offline,
    playing: true,
    view: { effect: 1 },
    // (4.5.0 after: engines get the frame's cover, so the frame has its media, none of it here)
    media: { cover: null, coverKey: '', video: null, mv: null },
  } as unknown as RenderFrame;
}

describe('preparing a world before it is drawn', () => {
  beforeEach(() => {
    made.length = 0;
  });
  it('waits, on the screen, until its runtime is prepared, preparing it once', async () => {
    const f = frame();
    const engine = engineFor(f)!;
    engineLayer(f, engine);
    engineLayer(f, engine);
    expect(made).toHaveLength(1);
    expect(made[0].prepares).toBe(1);
    expect(made[0].draws).toBe(0);
    expect(ENGINE_WAIT.on).toBe(true);
    // (the engine asking before it shows the song waits on the same preparation)
    const shown = prepareWorld(f, new AbortController().signal);
    made[0].finish();
    await shown;
    expect(made[0].prepares).toBe(1);
    engineLayer(f, engine);
    expect(made[0].draws).toBe(1);
    expect(ENGINE_WAIT.on).toBe(false);
    releaseWorld(f.plan);
    expect(made[0].destroyed).toBe(true);
  });
  it('draws an offline frame at once', () => {
    const f = frame(true);
    expect(engineLayer(f, engineFor(f)!)).not.toBeNull();
    expect(made[0].draws).toBe(1);
    expect(made[0].prepares).toBe(0);
    releaseWorld(f.plan);
  });
  // (4.0.0 phase 5: a runtime draws on its own surface at one size; an export's frames would resize the screen's)
  it('gives the screen and an offline render of the same plan runtimes of their own', () => {
    const screen = frame(),
      offline = { ...frame(true), plan: screen.plan } as RenderFrame;
    const shown = engineFor(screen);
    expect(engineFor(offline)).not.toBe(shown);
    expect(made).toHaveLength(2);
    releaseWorld(screen.plan, 'offline');
    expect(made.map((m) => m.destroyed)).toEqual([false, true]);
    releaseWorld(screen.plan);
    expect(made[0].destroyed).toBe(true);
  });
  it('stops waiting when the song is left, and the runtime goes with its plan', async () => {
    const f = frame();
    const left = new AbortController();
    const waiting = prepareWorld(f, left.signal);
    left.abort(new Error('left'));
    await expect(waiting).rejects.toThrow('left');
    releaseWorld(f.plan);
    expect(made[0].destroyed).toBe(true);
  });
});
