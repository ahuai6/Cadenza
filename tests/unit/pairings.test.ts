// The themes (theme/style.ts PAIRINGS): each pairs a style and a look that exist, Folia's on a backdrop that exists, and
// a style taken whole from a theme reads as that theme until it is changed.
import { vi, describe, it, expect } from 'vitest';
// (the render modules make their scratch canvases as they load: a canvas that draws nothing is enough here)
vi.hoisted(() => {
  const inert: object = new Proxy(() => inert, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : inert),
    apply: () => inert,
  });
  (globalThis as Record<string, unknown>).OffscreenCanvas ??= class {
    constructor(
      public width = 0,
      public height = 0,
    ) {}
    getContext() {
      return inert;
    }
  };
});
import {
  PAIRINGS,
  MOTIONS,
  PRESETS,
  isCustom,
  isPairing,
  pairedMotion,
  pairingStyle,
  presetStyle,
  storedStyle,
  styleFromStored,
  withMotion,
} from '../../src/theme/style';
import { effects } from '../../src/render/effects/registry';
import '../../src/render/effects/foliaBackdrops';
// (4.5.0 after: Folia's Still pairs with Cadenza's plain ground, which is one of Cadenza's own backdrops)
import '../../src/render/effects/backdrops';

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
      hanabi: 'f-latent',
      // (4.5.0 after: Lumiere joins Folia's themes, with latent as upstream)
      lumiere: 'f-latent',
      fume: 'f-latent',
      nebbia: 'f-latent',
      metaphor: 'f-latent',
      machi: 'f-latent',
      diorama: 'f-latent',
      classic: 'f-latent',
      partita: 'f-latent',
      still: 'solid',
      tilt: 'f-latent',
      claddagh: 'f-latent',
      cadenze: 'f-latent',
      cappella: 'f-latent',
      pendolo: 'f-latent',
    });
  });
  // (4.0.0: a theme chosen is locked as a look's preset is — it was an unsaved custom copy, and edits went into it
  // unasked; one's own theme made from it is never the built-in one)
  it('a theme as chosen is locked and reads as it; one’s own made from it does not', () => {
    const p = PAIRINGS.find((x) => x.id === 'waltz')!;
    const st = pairingStyle(p.id);
    expect(isCustom(st)).toBe(false);
    expect(st.pairing).toBe('waltz');
    expect(isPairing(st, p)).toBe(true);
    expect(isPairing({ ...st, preset: 'custom' }, p)).toBe(false);
    const folia = pairingStyle('tempera');
    expect(folia.engine).toBe('tempera');
    expect(folia.bgStyle).toBe('f-latent');
    expect(folia.fx).toEqual({});
    expect(pairedMotion(folia)).toBe(true);
    expect(pairedMotion(st)).toBe(false);
  });
  it('a stored theme comes back as that theme, with its colours; 4.0.0’s unsaved copies become it again', () => {
    const st = { ...pairingStyle('float'), bg: '#123456' };
    const back = styleFromStored(storedStyle(st));
    expect(back.pairing).toBe('float');
    expect(back.motion).toBe('float');
    expect(back.bg).toBe('#123456');
    const copy = { ...withMotion(presetStyle('gothic'), 'groove'), preset: 'custom', from: 'gothic', edited: false };
    const again = styleFromStored(storedStyle(copy));
    expect(isCustom(again)).toBe(false);
    expect(again.pairing).toBe('groove');
    // (one changed, or saved under a name, stays one's own)
    expect(isCustom(styleFromStored(storedStyle({ ...copy, edited: true })))).toBe(true);
    expect(isCustom(styleFromStored(storedStyle({ ...copy, id: 'x1', name: 'Mine' })))).toBe(true);
  });
  it('a look’s own preset with its style is the theme that pairs them', () => {
    const cover = presetStyle('cover');
    expect(isPairing(cover, PAIRINGS[0])).toBe(true);
    expect(isPairing(cover, PAIRINGS.find((x) => x.id === 'close')!)).toBe(false);
  });
});
