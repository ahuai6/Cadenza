import { describe, expect, it } from 'vitest';
import { alignImport, applyImport, importSources, importTargets } from '../../src/lyrics/translation-import';
import { parse } from '../../src/lyrics/parse';

// (made-up lyrics: four lines, the third sung again as the fourth)
const MAIN = [
  '[ti:Probe]',
  '[00:01.00]晨光落在窗台',
  '[00:05.00]风吹过旧街道',
  '[00:05.00]an old line',
  '[00:09.00]我们一起唱',
  '[00:13.00]我们一起唱',
].join('\n');

const pairs = (main: string, other: string) => {
  const targets = importTargets(main, 'translation');
  const sources = importSources(other, 'translation', targets);
  return { targets, sources, matches: alignImport(targets, sources) };
};

describe('a translation taken from other lyrics', () => {
  it('reads the lines being edited with the translation each has now', () => {
    const t = importTargets(MAIN, 'translation');
    expect(t.map((x) => x.text)).toEqual(['晨光落在窗台', '风吹过旧街道', '我们一起唱', '我们一起唱']);
    expect(t[1].current).toBe('an old line');
    expect(t[0].current).toBe('');
  });

  it('pairs a bilingual LRC shifted by half a second by its words, the repeated line by time', () => {
    const other = [
      '[00:01.50]晨光落在窗台',
      '[00:01.50]Dawn on the sill',
      '[00:05.50]风吹过旧街道',
      '[00:05.50]Wind down the old street',
      '[00:09.50]我们一起唱',
      '[00:09.50]We sing together',
      '[00:13.50]我们一起唱',
      '[00:13.50]We sing it again',
    ].join('\n');
    const { sources, matches } = pairs(MAIN, other);
    expect(matches.map((m) => m.evidence)).toEqual(['text', 'text', 'text', 'text']);
    expect(matches.map((m) => sources[m.source!].value)).toEqual([
      'Dawn on the sill',
      'Wind down the old street',
      'We sing together',
      'We sing it again',
    ]);
  });

  it('takes a timed translation alone (a lookup’s translation LRC) by time', () => {
    const other = ['[00:01.02]Dawn', '[00:05.01]Wind', '[00:09.00]Sing', '[00:13.00]Again'].join('\n');
    const { sources, matches } = pairs(MAIN, other);
    expect(matches.every((m) => m.evidence === 'time')).toBe(true);
    expect(matches.map((m) => sources[m.source!].value)).toEqual(['Dawn', 'Wind', 'Sing', 'Again']);
  });

  it('pairs pasted bilingual text by its words, and plain translated lines in order', () => {
    const bilingual = '晨光落在窗台\nDawn\n风吹过旧街道\nWind\n我们一起唱\nSing\n我们一起唱\nAgain';
    let r = pairs(MAIN, bilingual);
    expect(r.matches.map((m) => r.sources[m.source!].value)).toEqual(['Dawn', 'Wind', 'Sing', 'Again']);
    expect(r.matches.every((m) => m.evidence === 'text')).toBe(true);
    r = pairs(MAIN, 'Dawn\n\nWind\nSing\nAgain\n');
    expect(r.matches.map((m) => m.evidence)).toEqual(['order', 'order', 'order', 'order']);
    // (one line too many: no guess)
    r = pairs(MAIN, 'Dawn\nWind\nSing\nAgain\nExtra');
    expect(r.matches.every((m) => m.source === null)).toBe(true);
  });

  it('leaves out what the source has not written, and lyrics that bring nothing', () => {
    const other = '[00:01.00]晨光落在窗台\n[00:01.00]//\n[00:05.00]风吹过旧街道\n[00:05.00]Wind';
    const { sources, matches } = pairs(MAIN, other);
    expect(sources.map((s) => s.value)).toEqual(['Wind']);
    expect(matches[1].source).toBe(0);
    expect(matches[0].source).toBe(null);
    expect(
      importSources(MAIN.replace('[00:05.00]an old line\n', ''), 'translation', importTargets(MAIN, 'translation')),
    ).toEqual([]);
  });

  it('writes into an LRC in place of the translation a line had, the rest as it was', () => {
    const next = applyImport(MAIN, 'translation', '', ['Dawn', 'Wind', null, 'Again'])!;
    expect(next.changed).toBe(3);
    expect(next.text.split('\n')).toEqual([
      '[ti:Probe]',
      '[00:01.00]晨光落在窗台',
      '[00:01.00]Dawn',
      '[00:05.00]风吹过旧街道',
      '[00:05.00]Wind',
      '[00:09.00]我们一起唱',
      '[00:13.00]我们一起唱',
      '[00:13.00]Again',
    ]);
    const lines = parse(next.text).lines;
    expect(lines.map((l) => l.subs.join())).toEqual(['Dawn', 'Wind', '', 'Again']);
  });

  it('writes a reading after the translation, marked as one', () => {
    const next = applyImport(MAIN, 'transliteration', '', [null, 'feng chui guo', null, null])!;
    expect(next.text).toContain('[00:05.00]an old line\n[00:05.00]{read}feng chui guo');
    expect(parse(next.text).lines[1].reads).toEqual(['feng chui guo']);
  });
});
