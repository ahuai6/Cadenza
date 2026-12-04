// The director's ending (4.0.0 phase 7): it begins just after the last words are sung, so the end card comes over the
// music that is left and the song keeps its own length; a card with too little time is left out, not flashed.
import { describe, it, expect } from 'vitest';
import { outroAt, planTitles, OUTRO_GAP, END_CARD_MIN } from '../../src/director/titles';
import { RhythmMap } from '../../src/rhythm/map';

const labels = { composer: '作曲', lyricist: '作词', artist: '演唱' };
const song = { on: true, title: 'Fixture', artist: 'Cadenza Tests' };
const map = RhythmMap.grid(120, 0, 60);

describe('the ending', () => {
  it('begins just after the last words, within the music', () => {
    expect(outroAt([{ sung: 10 }, { sung: 41.2 }], 50)).toBeCloseTo(41.2 + OUTRO_GAP, 6);
  });
  it('never begins before the last words are over, nor after the music where words end before it', () => {
    expect(outroAt([{ sung: 49.9 }], 50)).toBe(50);
    expect(outroAt([{ sung: 52 }], 50)).toBe(52);
  });
  it('a song without words: its last few seconds', () => {
    expect(outroAt([], 50)).toBe(46);
  });
  it('the end card comes at the ending, or not at all when the song is over too soon after it', () => {
    const at = outroAt([{ sung: 41 }], 50);
    expect(planTitles(song, 2, map, 50, labels, { at, dur: 50.05 }).end).toEqual({ t0: at });
    const late = 50.05 - END_CARD_MIN + 0.1;
    expect(planTitles(song, 2, map, 50, labels, { at: late, dur: 50.05 }).end).toBeNull();
  });
  it('a world of its own keeps its card after the music', () => {
    expect(planTitles(song, 2, map, 50, labels).end).toEqual({ t0: 50 + OUTRO_GAP });
  });
});
