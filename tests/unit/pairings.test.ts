// The themes (theme/style.ts PAIRINGS): each pairs a style and a look that exist, Folia's on a backdrop that exists, and
// a style taken whole from a theme reads as that theme until it is changed.
import { describe, it, expect } from 'vitest';
import { PAIRINGS, MOTIONS, PRESETS, isPairing, presetStyle, withMotion } from '../../src/theme/style';
import { effects } from '../../src/render/effects/registry';
import '../../src/render/effects/foliaBackdrops';

describe('themes', () => {
  it('pair styles and looks that exist, each style once', () => {
    for (const p of PAIRINGS) {
      expect(MOTIONS[p.motion], p.id).toBeTruthy();
      expect(PRESETS[p.look], p.id).toBeTruthy();
      if (p.bg)
        expect(
          effects('backdrop').some((e) => e.id === p.bg),
          p.bg,
        ).toBe(true);
    }
    expect(new Set(PAIRINGS.map((p) => p.motion)).size).toBe(PAIRINGS.length);
    expect(PAIRINGS.map((p) => p.motion).sort()).toEqual(Object.keys(MOTIONS).sort());
  });
  it('the director’s styles go with the look each one’s tuning came from; Folia’s with latent', () => {
    const look = Object.fromEntries(PAIRINGS.map((p) => [p.motion, p.bg ? p.bg : p.look]));
    expect(look).toEqual({
      story: 'cover',
      close: 'cover',
      waltz: 'liquid',
      float: 'liquid',
      groove: 'gothic',
      stage: 'vinyl',
      sonnet: 'f-latent',
      tempera: 'f-latent',
    });
  });
  it('a style taken from a theme reads as it until changed', () => {
    const p = PAIRINGS.find((x) => x.id === 'waltz')!;
    const st = { ...withMotion(presetStyle(p.look), p.motion), preset: 'custom', from: p.look, edited: false };
    expect(isPairing(st, p)).toBe(true);
    expect(isPairing({ ...st, edited: true }, p)).toBe(false);
    expect(isPairing({ ...st, bgStyle: 'gothic' }, p)).toBe(false);
  });
  it('a look’s own preset with its style is the theme that pairs them', () => {
    const cover = presetStyle('cover');
    expect(isPairing(cover, PAIRINGS[0])).toBe(true);
    expect(isPairing(cover, PAIRINGS.find((x) => x.id === 'close')!)).toBe(false);
  });
});
