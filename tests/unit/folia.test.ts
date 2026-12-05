// Folia's visualizers on Cadenza (drawn by real Pixi 8 since 4.0.0 phase 5): the lyric model reaches Folia intact, and
// a style's composition depends on the song alone.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parse } from '../../src/lyrics/parse';
import { respace, spacingKey } from '../../src/lyrics/spacing';
import { buildLyrics } from '../../src/lyrics/model';
import { RhythmMap } from '../../src/rhythm/map';
import { foliaLines, foliaTheme } from '../../src/folia/adapt';
import { resolveThemeFontStack } from '../../src/folia/vendor/utils/fontStacks';
import { backTextureSize } from '../../src/folia/host';
import { beatEvents, FoliaFrameMusic, installBeats } from '../../src/folia/live';
import {
  getBeatFxHeard,
  getBeatEffectStrength,
  getBeatFxTrackScale,
} from '../../src/folia/vendor/services/beatFx/beatFxLive';
import { compileSonnetProgram } from '../../src/folia/vendor/components/visualizer/sonnet/sonnetProgram';

const LRC = readFileSync(new URL('../fixtures/long.lrc', import.meta.url), 'utf8');
const docOf = () => {
  const map = RhythmMap.grid(112, 0.3, 160),
    p = parse(LRC);
  return { doc: buildLyrics(p, map, Math.max(...p.lines.map((l) => l.t)) + 6), map };
};

it('binds each stage to its own media time and strength even across an interleaved render', () => {
  const first = new FoliaFrameMusic();
  const next = new FoliaFrameMusic();
  const map = RhythmMap.grid(96, 0, 12);
  const inspect = () => [getBeatFxHeard(), getBeatEffectStrength('effect')];
  const start = inspect();
  const result = first.frame('first', map, { effect: 0.3 }, 3.7, true, undefined, inspect);
  expect(result).toEqual([{ key: 'first', time: 3.7 }, 0.3]);
  expect(next.frame('next', map, { effect: 1.2 }, 8, true, undefined, inspect)).toEqual([
    { key: 'next', time: 8 },
    1.2,
  ]);
  expect(first.frame('first', map, { effect: 0.3 }, 3.7, true, undefined, inspect)).toEqual(result);
  expect(inspect()).toEqual(start);
});

describe('Cadenza’s lyrics reach Folia intact', () => {
  // (4.0.0 phase 5: the whole stack given as one family made it one quoted name the canvas could not read; real Pixi's
  // text then fell back to the canvas's 10 px)
  it('the lyric font reaches Folia as its theme has it: each family by name, joined by Folia', () => {
    const theme = foliaTheme({
      name: 'x',
      bg: '#000000',
      text: '#ffffff',
      accent: '#ff0000',
      secondary: '#00ff00',
      font: '"Noto Sans TC","Noto Sans SC","Microsoft YaHei",sans-serif',
      weight: 700,
      motion: 0.5,
    });
    expect(theme.fontFamily).toBe('Noto Sans TC');
    expect(
      resolveThemeFontStack(theme).startsWith('"Noto Sans TC", "Noto Sans SC", "Microsoft YaHei", sans-serif'),
    ).toBe(true);
  });
  // (4.0.0: a Folia style splits the words as Folia does — the switch for Cadenza's split is gone — except the lines the
  // listener spaced themselves)
  it('each line is split as Folia splits it, and its segments join to its text', () => {
    const { doc } = docOf();
    const lines = foliaLines(doc);
    expect(lines.length).toBe(doc.lines.filter((L) => L.words.length).length);
    for (const L of lines) {
      expect(L.wordSegments).toBeUndefined();
      expect(L.autoWordSegments!.join('')).toBe(L.fullText);
      expect(L.endTime).toBeGreaterThanOrEqual(L.startTime);
    }
  });
  it('a line the listener spaced keeps their words', () => {
    const map = RhythmMap.grid(112, 0.3, 160),
      p = parse(LRC),
      sung = p.lines.find((L) => L.words.length > 1)!,
      own = sung.words.map((w) => w.text).join('');
    const doc = buildLyrics(respace(p, { [spacingKey(own)]: own }), map, Math.max(...p.lines.map((l) => l.t)) + 6);
    const line = foliaLines(doc).find((L) => L.fullText.replace(/\s+/g, '') === spacingKey(own))!;
    expect(line.wordSegments).toEqual([line.fullText]);
    expect(line.autoWordSegments).toBeUndefined();
  });
  it('the beat clock gets every beat, downbeats marked', () => {
    const { map } = docOf();
    const ev = beatEvents(map);
    expect(ev.length).toBe(map.beats.length);
    expect(ev.some((e) => e.kind === 'downbeat')).toBe(true);
  });
  it('consumes shared beat strength, tone and evidence at scene time', () => {
    const { a } = RhythmMap.grid(120, 0, 3);
    const values = (v: number) => a.beats.map(() => v);
    const map = new RhythmMap(
      {
        ...a,
        source: 'audio',
        accents: {
          impact: values(0.8),
          low: values(0.6),
          mid: values(0.3),
          high: values(0.1),
          rhythmic: a.beats.map((_, i) => Number(i > 0)),
          conf: values(4),
          trackScale: 0.5,
        },
      },
      0.25,
    );
    expect(beatEvents(map).slice(0, 2)).toEqual([
      { t: -0.25, kind: 'downbeat', impact: 0.8, tone: { low: 0.6, mid: 0.3, high: 0.1 }, barPos: 0, rhythmic: false },
      { t: 0.25, kind: 'beat', impact: 0.8, tone: { low: 0.6, mid: 0.3, high: 0.1 }, barPos: 1, rhythmic: true },
    ]);
    installBeats('shared-beat-evidence', map);
    expect(getBeatFxTrackScale()).toBe(0.5);
  });
  it('Sonnet’s program depends on the song alone (same song, same shots)', () => {
    const { doc } = docOf();
    const a = compileSonnetProgram(foliaLines(doc), 'song'),
      b = compileSonnetProgram(foliaLines(doc), 'song');
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.paragraphs.length).toBeGreaterThan(1);
    expect(new Set(a.paragraphs.flatMap((p) => p.shots.map((s) => s.kind))).size).toBeGreaterThan(2);
  });
});

describe('the vendored Folia tree', () => {
  it('matches its manifest (scripts/folia-sync.mjs --check, when an upstream checkout is at hand)', () => {
    const up = process.env.FOLIA_UPSTREAM;
    if (!up) return;
    expect(() => execFileSync('node', ['scripts/folia-sync.mjs', '--check', up], { stdio: 'pipe' })).not.toThrow();
  });
});

describe('Folia backgrounds', () => {
  it('registers the five as backdrops whose settings read back as Folia tunings', async () => {
    await import('../../src/render/effects/foliaBackdrops');
    const { effect } = await import('../../src/render/effects/registry');
    const { latentTuning, monetTuning, nomandTuning } = await import('../../src/folia/backgrounds');
    const types = await import('../../src/folia/vendor/types');
    for (const id of ['f-common', 'f-latent', 'f-sora', 'f-monet', 'f-nomand']) {
      const e = effect(id);
      expect(e?.kind).toBe('backdrop');
      for (const p of e!.params || []) if (p.showIf) expect(e!.params!.some((q) => q.key === p.showIf![0])).toBe(true);
    }
    // every setting left at its default gives Folia's own defaults back
    const defs = (id: string) => Object.fromEntries(effect(id)!.params!.map((p) => [p.key, p.def]));
    expect(latentTuning(defs('f-latent'))).toEqual(types.DEFAULT_LATENT_BACKGROUND_TUNING);
    expect(monetTuning(defs('f-monet'))).toEqual(types.DEFAULT_MONET_BACKGROUND_TUNING);
    expect(nomandTuning(defs('f-nomand'))).toEqual(types.DEFAULT_NOMAND_BACKGROUND_TUNING);
  });
});

// (4.0.0 phase 5: at a fractional resolution content bounds came out a hair over a whole pixel, and Pixi copied one row
// more into Tempera's difference-filter back buffer than its pooled texture had)
it('copies into a back buffer no more pixels than the pool gave it', () => {
  // (bounds of 500.0000001 px at resolution 2.048: 1024.0000002 device px, the pool's 1024)
  expect(backTextureSize(1024.0000002 / 2.048, 2.048)).toBe(1024);
  expect(backTextureSize(500, 2)).toBe(1000);
  expect(backTextureSize(500.4, 2)).toBe(1001);
});
