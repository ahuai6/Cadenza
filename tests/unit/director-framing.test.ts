// The director's lyric frames and pages: every frame stays in the picture while it is up; a page never overfills.
import { describe, it, expect } from 'vitest';
import { parse } from '../../src/lyrics/parse';
import { buildLyrics } from '../../src/lyrics/model';
import { RhythmMap } from '../../src/rhythm/map';
import { Signals } from '../../src/rhythm/signals';
import { presetStyle, normalizeStyle } from '../../src/theme/style';
import { approxMeasurer } from '../../src/text/metrics';
import { plan, cameraAt, project, corners, transK, type ScenePlan } from '../../src/director';
import { LRC, styles } from './director-kit';

describe('framing and the page', async () => {
  const { PAGE_UNITS, pageUnits } = await import('../../src/director/layout');
  // (the lyrics as the app has them: broken into words by the segmenter)
  const { loadSegmenter } = await import('../../src/text/segment'),
    { respace } = await import('../../src/lyrics/spacing');
  await loadSegmenter();
  const line = (t: number, s: string) => {
    const m = Math.floor(t / 60),
      x = (t % 60).toFixed(2).padStart(5, '0');
    return `[0${m}:${x}]${s}`;
  };
  const WORDS = [
    '看見遠方的光',
    '我們一起走 到天亮',
    'hold me close tonight',
    '夜色',
    '風吹過山丘與海洋之間',
    '慢慢地醒來吧',
    'we are young',
  ];
  const SONGS = [
    LRC,
    ...[0, 1, 2].map((k) =>
      Array.from({ length: 30 }, (_, i) => line(2 + i * (2.4 + k * 0.4), WORDS[(i * (k + 1) + k) % 7])).join('\n'),
    ),
    Array.from({ length: 40 }, (_, i) => line(2 + i * 2.2, `這是第${i + 1}句歌詞`)).join('\n'),
  ];
  // (each plan is built once: both checks read the 16:9 ones)
  const built = new Map<string, ScenePlan>();
  const build = (src: string, cut: (typeof styles)[number], aspect: number) => {
    const key = `${SONGS.indexOf(src)}|${cut}|${aspect}`;
    let P = built.get(key);
    if (!P) built.set(key, (P = draft(src, cut, aspect)));
    return P;
  };
  const draft = (src: string, cut: (typeof styles)[number], aspect: number) => {
    const map = RhythmMap.grid(112, 0.3, 160),
      p = respace(parse(src)),
      musicEnd = Math.max(...p.lines.map((l) => l.t)) + 6,
      doc = buildLyrics(p, map, musicEnd);
    const st = normalizeStyle({
      ...presetStyle('cover'),
      preset: 'custom',
      cut,
      fx: { ...presetStyle('cover').fx, frame: true },
    });
    return plan({
      doc,
      map,
      style: st,
      measure: approxMeasurer(),
      aspect,
      musicEnd,
      endLen: 3.5,
      song: { on: true, title: 'T', artist: 'A' },
      labels: { composer: 'c', lyricist: 'l', artist: 'a' },
    });
  };
  it.each(styles)('every frame stays in the picture while it is up (%s; 16:9, 1:1, 9:16)', (cut) => {
    const bad: string[] = [];
    for (const src of SONGS)
      for (const aspect of [16 / 9, 1, 9 / 16]) {
        const P = build(src, cut, aspect),
          sig = new Signals(P.map),
          frames = [...new Set(P.words.map((S) => S.frame).filter(Boolean))] as NonNullable<
            ScenePlan['words'][0]['frame']
          >[];
        for (let t = 1; t < P.musicEnd; t += 0.1) {
          if (transK(P.passages, t) > 0.02) continue;
          const f = cameraAt(P, sig, t, 1);
          for (const F of frames) {
            const L = F.words[0].line;
            if (t < F.ts + 0.85 || t > Math.min(L.L.end - 0.8, F.until ?? Infinity, L.secEnd - L.secIn)) continue;
            for (const S of F.words)
              for (const [x, y] of corners({
                x: S.x,
                y: S.y,
                lw: S.lw + F.pad * 2,
                lh: S.lh + F.pad * 2,
                tilt: S.tilt,
              })) {
                const q = project(x, y, S.d, f.cam, f.fx, P.W, P.H);
                const out = Math.max(Math.abs(q.sx) - P.W / 2, Math.abs(q.sy) - P.H / 2);
                if (out > 3)
                  bad.push(
                    `${aspect.toFixed(2)} ${t.toFixed(1)} ${F.words.map((w) => w.w.text).join('')} +${out.toFixed(0)}`,
                  );
              }
          }
        }
      }
    expect(bad.slice(0, 5)).toEqual([]);
  });
  it.each(styles)(
    'a page keeps at most PAGE_UNITS of its words and line breaks up — never more than the lines still being sung need (%s)',
    (cut) => {
      for (const src of SONGS) {
        const P = build(src, cut, 16 / 9);
        let worst = 0,
          at = 0;
        for (let t = 1; t < P.musicEnd; t += 0.1) {
          const up = P.lines.filter((L) => L.words.length && L.words[0].show <= t && t < L.secEnd - L.secIn - 0.02);
          const n = up.reduce((a, L) => a + pageUnits(L), 0),
            sung = up
              .filter(
                (L, i) =>
                  i === up.length - 1 ||
                  (Math.min(L.L.sung, L.L.end) > L.words[0].show - 0.05 && Math.min(L.L.sung, L.L.end) > t - 0.3),
              )
              .reduce((a, L) => a + pageUnits(L), 0);
          const over = n - Math.max(PAGE_UNITS, sung);
          if (over > worst) {
            worst = over;
            at = t;
          }
        }
        expect(worst, `at ${at.toFixed(1)}`).toBeLessThanOrEqual(0);
      }
    },
  );
});
