import { describe, expect, it, vi } from 'vitest';

// Every word the interface adds to the dictionary comes in all six of its languages ([zh-Hant, zh-Hans, en, ja, ko,
// es]): one missing falls back to English on screen. 4.0.0 phase 7: the edit mode's six words had only three.
const added: [string, string[]][] = [];
vi.mock('../../src/i18n', () => ({
  add: (words: Record<string, string[]>) => {
    for (const entry of Object.entries(words)) added.push(entry);
  },
}));

describe('the interface words', () => {
  it('come in all six languages, none empty', async () => {
    await import('../../src/app/words');
    await import('../../src/app/lyric-words');
    await import('../../src/app/lyric-editor-words');
    expect(added.length).toBeGreaterThan(100);
    const short = added.filter(([, v]) => v.length !== 6 || v.some((w) => !w || !w.trim())).map(([k]) => k);
    expect(short).toEqual([]);
  });
});
