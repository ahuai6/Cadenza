// Visual worlds (4.0.0 phase 4): the registry's capabilities, and the plan a world that lays out its own words gets —
// what every world shares, the same as the director's, without the director's layout or camera.
import { describe, it, expect, vi } from 'vitest';
// (the render modules make their scratch canvases as they load: a canvas that draws nothing is enough here)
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
import { readFileSync } from 'node:fs';
import { parse } from '../../src/lyrics/parse';
import { buildLyrics } from '../../src/lyrics/model';
import { RhythmMap } from '../../src/rhythm/map';
import { presetStyle, normalizeStyle, type Style } from '../../src/theme/style';
import { approxMeasurer } from '../../src/text/metrics';
import { plan, stagePlan } from '../../src/director';
import { WORLDS, worldOf, layoutOf } from '../../src/render/worlds';
import { ENGINES, ENGINE_PARAMS, drawsSame } from '../../src/render/engines';
import { effects, effectSupported } from '../../src/render/effects/registry';
import '../../src/render/renderer'; // (every effect registered)

const LRC = readFileSync(new URL('../fixtures/long.lrc', import.meta.url), 'utf8');
function input(style: Style, src = LRC) {
  const map = RhythmMap.grid(112, 0.3, 160);
  const p = parse(src),
    musicEnd = Math.max(...p.lines.map((l) => l.t)) + 6;
  return {
    doc: buildLyrics(p, map, musicEnd),
    map,
    style,
    aspect: 16 / 10,
    musicEnd,
    endLen: 3.5,
    song: { on: true, title: 'T', artist: 'A', composer: 'C' },
    labels: { composer: 'c', lyricist: 'l', artist: 'a' },
  };
}
const sonnet = normalizeStyle({
  ...presetStyle('cover'),
  preset: 'custom',
  engine: 'sonnet',
  fx: { ...presetStyle('cover').fx, glass: true },
});

describe('the registry', () => {
  it('has the director and every Folia style, each saying what it does', () => {
    expect(WORLDS.map((w) => w.id)).toEqual(['director', ...ENGINES]);
    expect(worldOf(presetStyle('cover')).caps).toEqual({ layout: 'director', swap: 'passage', passes: 'director' });
    for (const id of ENGINES) {
      const w = worldOf({ engine: id });
      expect(w.id).toBe(id);
      expect(w.caps).toEqual({ layout: 'own', swap: 'line', passes: 'none' });
      expect(w.params).toBe(ENGINE_PARAMS[id]);
    }
    // (a style naming no world it knows is the director's)
    expect(layoutOf({ engine: 'nowhere' })).toBe('director');
  });
  // (4.0.0: a world of its own takes none of Cadenza's effects — its finishing is its own — only a song's video and what
  // belongs to a public backdrop; the screen's effects were composed over it before)
  it('lets a world that lays out its own words take only a song’s video and its backdrop’s own parts', () => {
    const all = effects('effect');
    const own = all.filter((e) => effectSupported(e, 'own')).map((e) => e.id);
    expect(all.every((e) => effectSupported(e, 'director'))).toBe(true);
    expect(own).toContain('mv');
    expect(own).toContain('gothic-chains');
    for (const id of ['glass', 'glyph', 'finish', 'grain', 'vignette']) expect(own).not.toContain(id);
  });
});

describe('the plan of a world that lays out its own words', () => {
  const inp = input(sonnet),
    whole = plan({ ...inp, measure: approxMeasurer() }),
    staged = stagePlan(inp);
  it('lays out and moves nothing', () => {
    expect(staged.lines).toEqual([]);
    expect(staged.words).toEqual([]);
    expect(staged.passages).toEqual([]);
    expect(staged.camera.stops).toEqual([]);
    expect(staged.camera.cuts).toEqual([]);
    expect(staged.cues.glyphSlots).toEqual([]);
  });
  it("shares what every world reads with the director's", () => {
    for (const k of ['doc', 'map', 'style', 'W', 'H', 'dur', 'endLen', 'musicEnd', 'hasSubs'] as const)
      expect(staged[k]).toEqual(whole[k]);
    // (4.0.0 phase 7: the titles are the same but for the end card's moment — the director's comes just after the last
    // words, within the music; a world of its own keeps its card after the music's end)
    expect({ ...staged.titles, end: null }).toEqual({ ...whole.titles, end: null });
    expect(staged.titles.end?.t0).toBeCloseTo(staged.musicEnd + 0.45, 6);
    if (whole.titles.end) expect(whole.titles.end.t0).toBeLessThanOrEqual(whole.musicEnd);
    expect(whole.outro).toBeLessThanOrEqual(whole.musicEnd);
    // (the screen's effects strike on the rhythm alone: the same moments)
    for (const k of ['flash', 'impacts', 'glass', 'chroma', 'glitch', 'rings'] as const)
      expect(staged.cues[k]).toEqual(whole.cues[k]);
    expect(staged.cues.glass.length).toBeGreaterThan(0);
  });
  it('says when two plans of a song draw the same', () => {
    const again = stagePlan({ ...inp, map: RhythmMap.grid(100, 0.1, 160) });
    expect(drawsSame(staged, again, sonnet)).toBe(true);
    const other = stagePlan(input(sonnet, LRC.replace(/\](.)/, ']X$1')));
    expect(drawsSame(staged, other, sonnet)).toBe(false);
    // (the director has no runtime to share)
    expect(drawsSame(whole, whole, presetStyle('cover'))).toBe(false);
  });
});
