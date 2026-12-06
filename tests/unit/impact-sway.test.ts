// An impact as the frame takes it (4.0.0-alpha.19): a hit for most camera programs, a sway for the waltz's family. A
// waltz's held line in a driving outro twitched on every bar — the hit's spring struck at once and swung back past rest.
// 4.0.0: every program takes it as a sway while the camera is idle (a long intro, an instrumental, the outro): the close
// style's idle shot, a word or two drawn large, twitched on the heavy beats the same way (the listener). The hard-cutting
// programs keep the hit while the words are sung.
import { describe, it, expect } from 'vitest';
import { parse } from '../../src/lyrics/parse';
import { buildLyrics } from '../../src/lyrics/model';
import { RhythmMap } from '../../src/rhythm/map';
import { Signals } from '../../src/rhythm/signals';
import { analyze } from '../../src/rhythm/analyze';
import { presetStyle, normalizeStyle } from '../../src/theme/style';
import { approxMeasurer } from '../../src/text/metrics';
import { plan, cameraAt } from '../../src/director';
import { impactPush } from '../../src/director/evaluate';
import { render, groove } from './synth';

const STEP = 1 / 240;
describe('an impact, as the frame takes it', () => {
  it('a hit strikes at once and swings back past rest', () => {
    expect(impactPush(STEP, false)).toBeGreaterThan(0.1);
    let low = 0;
    for (let t = STEP; t < 0.9; t += STEP) low = Math.min(low, impactPush(t, false));
    expect(low).toBeLessThan(-0.05);
  });
  it('a sway starts from still, peaks at 1 and never goes past rest', () => {
    expect(impactPush(0, true)).toBe(0);
    expect(impactPush(STEP, true)).toBeLessThan(0.01);
    let top = 0;
    for (let t = STEP; t < 0.9; t += STEP) {
      const v = impactPush(t, true);
      expect(v).toBeGreaterThanOrEqual(0);
      top = Math.max(top, v);
    }
    expect(top).toBeCloseTo(1, 3);
    expect(impactPush(0.9, true)).toBeLessThan(0.02);
  });
});

const SR = 22050;
const LRC = Array.from({ length: 8 }, (_, i) => `[00:${String(2 + i * 3).padStart(2, '0')}.00]歌詞 第${i}行 測試`).join(
  '\n',
);
function framePath(cut: string) {
  const g = groove(128, 48, { sr: SR }),
    dur = g.end + 1,
    a = analyze([render({ sr: SR, dur, hits: g.hits })], SR),
    map = new RhythmMap(a, 0),
    doc = buildLyrics(parse(LRC), map, dur);
  const P = plan({
    doc,
    map,
    style: normalizeStyle({ ...presetStyle('cover'), preset: 'custom', cut }),
    measure: approxMeasurer(),
    aspect: 16 / 9,
    musicEnd: dur,
    endLen: 3.5,
    song: { on: true, title: 'T', artist: 'A' },
    labels: { composer: 'c', lyricist: 'l', artist: 'a' },
  });
  const sig = new Signals(P.map);
  // the frame's own offset along each impact's push, over the impacts of the wordless outro (after the last line)
  const along = (e: { t: number; ang: number }, dt: number) => {
    const f = cameraAt(P, sig, e.t + dt).fx;
    return f.x * Math.cos(e.ang) + f.y * Math.sin(e.ang);
  };
  const outro = P.cues.impacts.filter((e) => e.t > 30 && e.t < dur - 4);
  // (the impacts while the lines are sung, every three seconds: never an idle stretch)
  const sung = P.cues.impacts.filter((e) => e.t > 3 && e.t < 22);
  return { outro, sung, along };
}
describe('a waltz in a driving outro', () => {
  it('has impacts there, and takes each as a sway: no jump on the hit, no swing back against it', () => {
    const { outro, along } = framePath('waltz');
    expect(outro.length).toBeGreaterThan(3);
    for (const e of outro) {
      // (the push's own share of the offset: what the frame does just before the hit is the float and the sway)
      const base = along(e, -STEP),
        first = along(e, STEP) - base,
        peak = along(e, 0.18) - base;
      expect(Math.abs(first)).toBeLessThan(Math.abs(peak) * 0.05);
    }
  });
  it('a hard-cutting program sways too in the outro (the camera is idle there)', () => {
    const { outro, along } = framePath('punch');
    expect(outro.length).toBeGreaterThan(3);
    for (const e of outro) {
      const base = along(e, -STEP),
        first = along(e, STEP) - base,
        peak = along(e, 0.18) - base;
      expect(Math.abs(first)).toBeLessThan(Math.abs(peak) * 0.05);
    }
  });
  it('a hard-cutting program keeps the hit while the words are sung', () => {
    const { sung, along } = framePath('punch');
    expect(sung.length).toBeGreaterThan(0);
    const e = sung[0];
    const base = along(e, -STEP),
      first = along(e, STEP) - base,
      peak = Math.max(...[0.03, 0.05, 0.07, 0.09].map((d) => Math.abs(along(e, d) - base)));
    expect(Math.abs(first)).toBeGreaterThan(peak * 0.08);
  });
});
