// Shared by the director's tests (not a test file itself): the long fixture song and a plan of it per camera style.
import { readFileSync } from 'node:fs';
import { parse, parseLyrics } from '../../src/lyrics/parse';
import { respace } from '../../src/lyrics/spacing';
import { buildLyrics } from '../../src/lyrics/model';
import { RhythmMap } from '../../src/rhythm/map';
import { presetStyle, normalizeStyle } from '../../src/theme/style';
import { approxMeasurer } from '../../src/text/metrics';
import { plan, corners, type ScenePlan } from '../../src/director';

export const LRC = readFileSync(new URL('../fixtures/long.lrc', import.meta.url), 'utf8');
export function make(
  cut: 'punch' | 'glide' | 'waltz' | 'close' | 'hover',
  src = LRC,
  opts: { frame?: boolean; trigger?: number; aspect?: number } = {},
) {
  const map = RhythmMap.grid(112, 0.3, 160);
  const p = src.trimStart().startsWith('<') ? respace(parseLyrics(src)) : parse(src),
    musicEnd = Math.max(...p.lines.map((l) => l.t)) + 6;
  const doc = buildLyrics(p, map, musicEnd);
  const base = presetStyle(cut === 'punch' ? 'liquid' : 'cover'),
    st = normalizeStyle({
      ...base,
      preset: 'custom',
      cut,
      fx: { ...presetStyle('cover').fx, frame: opts.frame ?? true },
      ...(opts.trigger ? { k: { ...base.k, trigger: opts.trigger } } : {}),
    });
  return plan({
    doc,
    map,
    style: st,
    measure: approxMeasurer(),
    aspect: opts.aspect ?? 16 / 9,
    musicEnd,
    endLen: 3.5,
    song: { on: true, title: 'T', artist: 'A' },
    labels: { composer: 'c', lyricist: 'l', artist: 'a' },
  });
}
export const styles = ['punch', 'glide', 'waltz', 'close', 'hover'] as const;
/** The corners of the character of S being sung at t (the last one already reached; the first before any). */
export function singing(S: ScenePlan['words'][0], t: number, first = false): [number, number][] {
  const n = S.units.length,
    span = Math.max(0.05, S.end - S.w.t);
  let k = 0;
  if (!first)
    S.units.forEach((u, i) => {
      if ((u.t ?? S.w.t + (span * 0.85 * i) / n) <= t) k = i;
    });
  const u = S.units[k],
    c = Math.cos((S.tilt * Math.PI) / 180),
    sn = Math.sin((S.tilt * Math.PI) / 180);
  return corners({ x: S.x + c * u.ox - sn * u.oy, y: S.y + sn * u.ox + c * u.oy, lw: u.w, lh: u.h, tilt: S.tilt });
}
