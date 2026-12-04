// Lyrics found for a song by themselves (electron/auto-lyrics.cjs): which match is sure enough, which is best, and
// what is kept. Every lyric here is made up.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { autoLyrics, bestMatch } = require('../../electron/auto-lyrics.cjs');

const candidate = (o: Record<string, unknown>) => ({
  id: 'x:1',
  source: '网易云音乐',
  synced: '[00:01.00]一行',
  format: 'lrc',
  precision: 'line',
  score: 80,
  warnings: [],
  delta: 1,
  ...o,
});

describe('a sure match', () => {
  it('takes none that is unsure: another title, artist or version, or a length off by more than 3 s', () => {
    expect(bestMatch([candidate({ warnings: ['artist'] })])).toBe(null);
    expect(bestMatch([candidate({ warnings: ['version'] })])).toBe(null);
    expect(bestMatch([candidate({ delta: 3.5 })])).toBe(null);
    expect(bestMatch([candidate({ delta: null })])).toBe(null);
    expect(bestMatch([candidate({ synced: '' })])).toBe(null);
  });
  it('prefers one with a translation, then AMLL, QQ Music, NetEase, KuGou, then word timing', () => {
    const kugou = candidate({ id: 'k', source: '酷狗音乐', format: 'krc', precision: 'word' }),
      netease = candidate({ id: 'n', source: '网易云音乐', translation: '[00:01.00]A line' }),
      amll = candidate({ id: 'a', source: 'AMLL', format: 'ttml', synced: '<tt></tt>', precision: 'word' }),
      qq = candidate({ id: 'q', source: 'QQ 音乐' }),
      qqWords = candidate({ id: 'qw', source: 'QQ 音乐', format: 'yrc', precision: 'word' });
    expect(bestMatch([kugou, netease, amll, qq]).id).toBe('n');
    expect(bestMatch([kugou, amll, qq]).id).toBe('a');
    expect(bestMatch([kugou, qq, qqWords]).id).toBe('qw');
    const amllTranslated = { ...amll, id: 'at', synced: '<tt><span ttm:role="x-translation">A</span></tt>' };
    expect(bestMatch([netease, amllTranslated]).id).toBe('at');
  });
});

describe('the store', () => {
  let dir = '';
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  it('keeps the match with its translation in the profile, and asks once', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadenza-auto-'));
    let asked = 0;
    const found: string[] = [];
    const store = autoLyrics({
      root: () => dir,
      enabled: () => true,
      search: async () => {
        asked++;
        return [candidate({ translation: '[00:01.00]A line' })];
      },
      onFound: (id: string) => found.push(id),
    });
    store.request({ id: 't1', title: '晨光', artist: '某人', duration: 40 });
    store.request({ id: 't1', title: '晨光', artist: '某人', duration: 40 });
    await store.idle();
    expect(asked).toBe(1);
    expect(found).toEqual(['t1']);
    const kept = store.kept('t1');
    expect(kept.source).toBe('网易云音乐');
    expect(kept.files.map((f: { role: string }) => f.role)).toEqual(['lyrics', 'translation']);
    expect(fs.readFileSync(kept.files[0].file, 'utf8')).toBe('[00:01.00]一行');
    // (asked about already: not again)
    store.request({ id: 't1', title: '晨光', artist: '某人', duration: 40 });
    await store.idle();
    expect(asked).toBe(1);
  });
  it('asks nothing when turned off, or for a song with no artist; nothing sure is noted, not kept', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadenza-auto-'));
    let asked = 0,
      on = false;
    const store = autoLyrics({
      root: () => dir,
      enabled: () => on,
      search: async () => {
        asked++;
        return [candidate({ warnings: ['title'] })];
      },
      onFound: () => {},
    });
    store.request({ id: 't2', title: '晨光', artist: '某人' });
    on = true;
    store.request({ id: 't2', title: '晨光', artist: '' });
    await store.idle();
    expect(asked).toBe(0);
    store.request({ id: 't2', title: '晨光', artist: '某人' });
    await store.idle();
    expect(asked).toBe(1);
    expect(store.kept('t2')).toBe(null);
  });
});
