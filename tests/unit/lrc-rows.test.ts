import { describe, expect, it } from 'vitest';
import {
  addLrcRow,
  editLrc,
  lrcRowText,
  withLrcLines,
  lrcSeconds,
  parseLrcRows,
  removeLrcRow,
  retimeLrc,
  writeLrcRows,
  wordFormat,
  backToWordFormat,
} from '../../src/lyrics/lrc-rows';
import { asTimedLrc } from '../../src/lyrics/parse';

// Made-up lines; nothing here is from a real song.
const LRC = [
  '[ti:Test]',
  '[00:01.00]<00:01.00>Driving <00:01.60>through',
  '[00:01.00]翻译一行',
  '',
  '[00:05.00][00:20.00]City lights',
  'not a lyric',
].join('\r\n');

describe('LRC rows', () => {
  it('writes back exactly what it read', () => {
    expect(writeLrcRows(parseLrcRows(LRC))).toBe(LRC);
    const lf = LRC.replace(/\r\n/g, '\n');
    expect(writeLrcRows(parseLrcRows(lf))).toBe(lf);
  });
  it('reads times, word anchors, sub lines and verbatim lines', () => {
    const { rows } = parseLrcRows(LRC);
    expect(rows[0].raw).toBe('[ti:Test]');
    expect(rows[1].times).toEqual(['00:01.00']);
    expect(rows[1].words).toEqual([
      { at: '00:01.00', text: 'Driving ' },
      { at: '00:01.60', text: 'through' },
    ]);
    expect(lrcRowText(rows[1])).toBe('Driving through');
    expect(rows[2].sub).toBe(true);
    expect(rows[4].times).toEqual(['00:05.00', '00:20.00']);
    expect(rows[5].raw).toBe('not a lyric');
  });
  it('changes one thing and leaves the rest as written', () => {
    const t = editLrc(LRC, { row: 1, word: 1, text: 'into' });
    expect(t.split('\r\n')[1]).toBe('[00:01.00]<00:01.00>Driving <00:01.60>into');
    expect(t.split('\r\n')[4]).toBe('[00:05.00][00:20.00]City lights');
    expect(editLrc(LRC, { row: 4, time: 1, value: '00:21.50' }).split('\r\n')[4]).toBe(
      '[00:05.00][00:21.50]City lights',
    );
    expect(editLrc(LRC, { row: 1, word: 0, at: '00:01.10' }).split('\r\n')[1]).toContain('<00:01.10>Driving');
    expect(editLrc(LRC, { row: 2, text: '另一行' }).split('\r\n')[2]).toBe('[00:01.00]另一行');
  });
  it('refuses what is not a time, and lines that are not lyrics', () => {
    expect(editLrc(LRC, { row: 1, time: 0, value: 'soon' })).toBe(LRC);
    expect(editLrc(LRC, { row: 0, text: 'x' })).toBe(LRC);
    expect(addLrcRow(LRC, 1, 'x')).toBe(LRC);
  });
  it('adds and removes lines', () => {
    const t = addLrcRow(LRC, 1, '00:03.00');
    expect(t.split('\r\n')[2]).toBe('[00:03.00]');
    expect(removeLrcRow(t, 2)).toBe(LRC);
  });
  it('reads seconds', () => {
    expect(lrcSeconds('01:02.50')).toBeCloseTo(62.5);
    expect(lrcSeconds('1:02')).toBe(62);
    expect(lrcSeconds('x')).toBeNaN();
  });
});

describe('withLrcLines', () => {
  it('lays each translation line after its lyric line, with the lyric line own stamp', () => {
    const main = '[ti:T]\n[00:01.00]one\n[00:03.50]two\n[00:06.00]three';
    const tr = '[00:01.00]一\n[00:03.52]二\n[00:09.00]无';
    const r = withLrcLines(main, tr);
    expect(r.added).toBe(2);
    expect(r.text).toBe('[ti:T]\n[00:01.00]one\n[00:01.00]一\n[00:03.50]two\n[00:03.50]二\n[00:06.00]three');
    const rows = parseLrcRows(r.text).rows;
    expect(rows[2].sub).toBe(true);
    expect(rows[4].sub).toBe(true);
  });
  it('goes after a line own translation, and keeps the line ending', () => {
    const r = withLrcLines('[00:01.00]one\r\n[00:01.00]uno\r\n[00:02.00]two', '[00:01.00]一');
    expect(r.text).toBe('[00:01.00]one\r\n[00:01.00]uno\r\n[00:01.00]一\r\n[00:02.00]two');
  });
  // 4.0.0-alpha.27.1: a source's translation is timed on its line-timed LRC, a few tenths off its word-timed lyrics
  it('pairs a line a few tenths off when the two are each other nearest', () => {
    const main = '[00:30.43]one\n[00:37.33]two\n[00:44.29]three';
    const r = withLrcLines(main, '[00:30.63]一\n[00:37.49]二\n[00:44.44]三');
    expect(r.added).toBe(3);
    expect(r.text).toBe('[00:30.43]one\n[00:30.43]一\n[00:37.33]two\n[00:37.33]二\n[00:44.29]three\n[00:44.29]三');
    // (a line nearer another lyric line than to the one it is nearest to waits, and is not forced onto a neighbour)
    const tight = withLrcLines('[00:01.00]a\n[00:01.40]b', '[00:01.30]x');
    expect(tight.text).toBe('[00:01.00]a\n[00:01.40]b\n[00:01.40]x');
  });
  it('marks a reading laid in, which the parser keeps apart from translations', async () => {
    const { parseLyrics } = await import('../../src/lyrics/parse');
    const r = withLrcLines('[00:01.00]晨光', '[00:01.00]san gwong', { reading: true });
    expect(r.text).toBe('[00:01.00]晨光\n[00:01.00]{read}san gwong');
    const [line] = parseLyrics(withLrcLines(r.text, '[00:01.00]morning').text).lines;
    expect(line.subs).toEqual(['morning']);
    expect(line.reads).toEqual(['san gwong']);
  });
});

describe('retimeLrc', () => {
  it('moves a translation onto the word-timed cut by pairing the two cuts line by line', async () => {
    const { asTimedLrc } = await import('../../src/lyrics/parse');
    // (the line-timed cut drifts twelve seconds from the word-timed one after its second line)
    const timing = '[00:10.00]Morning light\n[00:20.00]You changed\n[00:30.00]Not the same';
    const yrc =
      '[10100,900](10100,900,0)Morning light\n[20200,900](20200,900,0)You changed\n[42000,900](42000,900,0)Not the same';
    const main = asTimedLrc(yrc);
    const moved = retimeLrc('[by:x]\n[00:10.00]晨光\n[00:20.00]你变了\n[00:30.00]不复往昔', timing, main);
    expect(moved).toBe('[by:x]\n[0:10.100]晨光\n[0:20.200]你变了\n[0:42.000]不复往昔');
    expect(withLrcLines(main, moved).added).toBe(3);
  });
});

describe('asTimedLrc', () => {
  it('reads YRC and KRC as the word-timed LRC they play as, and leaves LRC as it is', async () => {
    const { asTimedLrc } = await import('../../src/lyrics/parse');
    const yrc = '[1000,1200](1000,400,0)晨(1400,800,0)光';
    const rows = parseLrcRows(asTimedLrc(yrc)).rows;
    expect(rows[0].times[0]).toBe('0:01.000');
    expect(lrcRowText(rows[0])).toBe('晨光');
    expect(rows[0].words.map((w) => w.at)).toContain('0:01.400');
    const krc = '[2000,500]<0,250,0>a<250,250,0>b';
    expect(lrcRowText(parseLrcRows(asTimedLrc(krc)).rows[0])).toBe('ab');
    expect(asTimedLrc('[00:01.00]x')).toBe('[00:01.00]x');
    // (and a translation goes into it as into any LRC)
    expect(withLrcLines(asTimedLrc(yrc), '[00:01.00]morning').added).toBe(1);
  });
});

// Made-up word-timed lines in the platforms' formats; nothing here is from a real song.
describe('the word-timed formats the editor reads', () => {
  it('folds each word end into its word, and writes it back', () => {
    const line = '[0:01.000]<0:01.000>晨<0:01.400><0:01.400>光<0:02.000>';
    const { rows } = parseLrcRows(line);
    expect(rows[0].words).toEqual([
      { at: '0:01.000', text: '晨', end: '0:01.400' },
      { at: '0:01.400', text: '光', end: '0:02.000' },
    ]);
    expect(writeLrcRows(parseLrcRows(line))).toBe(line);
    // (a start moved: the word before, which ended there, ends there still)
    expect(editLrc(line, { row: 0, word: 1, at: '0:01.500' })).toBe(
      '[0:01.000]<0:01.000>晨<0:01.500><0:01.500>光<0:02.000>',
    );
  });
  it('reads word times in square brackets and marks before the words, and keeps both', () => {
    const t = '[00:02.00]走[00:02.50]过\n[00:02.00]{read}zou guo';
    const { rows } = parseLrcRows(t);
    expect(rows[0].square).toBe(true);
    expect(rows[0].words.map((w) => w.text)).toEqual(['走', '过']);
    expect(rows[1].mark).toBe('{read}');
    expect(lrcRowText(rows[1])).toBe('zou guo');
    expect(writeLrcRows(parseLrcRows(t))).toBe(t);
    expect(editLrc(t, { row: 1, text: 'zǒu guò' }).split('\n')[1]).toBe('[00:02.00]{read}zǒu guò');
  });
  it('writes a YRC or KRC back as it was, but for the line changed', () => {
    const yrc = [
      '{"t":0,"c":[{"tx":"credit"}]}',
      '[1000,1500](1000,400,0)晨(1400,600,0)光',
      '[3000,800](3000,800,0)窗',
    ].join('\n');
    const lrc = asTimedLrc(yrc);
    expect(wordFormat(yrc)).toBe('yrc');
    expect(backToWordFormat(lrc, yrc, asTimedLrc)).toBe(yrc);
    const moved = editLrc(lrc, { row: 1, word: 1, at: '0:01.500' });
    expect(backToWordFormat(moved, yrc, asTimedLrc).split('\n')).toEqual([
      '{"t":0,"c":[{"tx":"credit"}]}',
      '[1000,1500](1000,500,0)晨(1500,500,0)光',
      '[3000,800](3000,800,0)窗',
    ]);
    const krc = '[1000,1500]<0,400,0>晨<400,600,0>光';
    const back = backToWordFormat(editLrc(asTimedLrc(krc), { row: 0, word: 0, text: '朝' }), krc, asTimedLrc);
    expect(back).toBe('[1000,1500]<0,400,0>朝<400,600,0>光');
  });
});
