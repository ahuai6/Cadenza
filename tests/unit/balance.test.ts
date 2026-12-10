// The volume balance per song, and the stand-in for a song not yet measured (4.5.0).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { lib, settings } from '../../src/app/state';
import type { Track } from '../../src/app/bridge';
import { balanceFor, typicalBalance } from '../../src/app/playback/balance';
import { balanceDb } from '../../src/rhythm/loudness';

// (the engine's entry draws on canvases this test has none of: only the rule is needed)
vi.mock('../../src/engine', async () => ({ balanceDb: (await import('../../src/rhythm/loudness')).balanceDb }));

const song = (id: string, lufs?: number, peak = 0.5) =>
  ({ id, title: id, album: 'A', ...(lufs === undefined ? {} : { loudness: { lufs, peak } }) }) as Track;
const library = (tracks: Track[]) => lib.set({ folders: [], tracks, favorites: [], playlists: [] });

afterEach(() => {
  library([]);
  settings.set({ volBalance: true });
});

describe('volume balance', () => {
  it("is a measured song's own balance", () => {
    const t = song('a', -9);
    library([t]);
    expect(balanceFor(t)).toBe(balanceDb(t.loudness));
    expect(balanceFor(t)).toBe(-9);
  });

  it('gives a song not yet measured the middle of the measured ones, not 0 dB beside songs turned down', () => {
    const measured = [-8, -9, -10, -11, -12, -13, -14, -15, -16].map((lufs, i) => song('m' + i, lufs));
    const fresh = song('new');
    library([...measured, fresh]);
    // balances -10 .. -2 dB (target -18 LUFS); the middle is -6
    expect(typicalBalance()).toBe(-6);
    expect(balanceFor(fresh)).toBe(-6);
  });

  it('has no stand-in with too few measured songs, and never boosts one not yet measured', () => {
    library([song('a', -10), song('b'), song('c')]);
    expect(balanceFor(song('b'))).toBe(0);
    // a quiet library (balances above 0): an unmeasured song is left as it is
    const quiet = Array.from({ length: 9 }, (_, i) => song('q' + i, -24, 0.05));
    library([...quiet, song('x')]);
    expect(balanceFor(song('x'))).toBe(0);
  });

  it('is 0 dB with the setting off', () => {
    const t = song('a', -9);
    library([t]);
    settings.set({ volBalance: false });
    expect(balanceFor(t)).toBe(0);
  });
});
