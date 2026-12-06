// Hanabi's type on its blocks (src/folia/upstream.json's patch to color.ts, 4.0.0): paper-white type over a pale block
// takes the dark ink, never a grey pushed out of the white; a keyword's colour is still pushed along its own lightness.
import { describe, expect, it } from 'vitest';
import { resolveHanabiGlyphColors, contrastRatio } from '../../src/folia/vendor/components/visualizer/hanabi/color';

const palette = {
  ink: 0x2b1f3d,
  paper: 0xffffff,
  blocks: [0x7fd8ff, 0xeaf6ff],
  sparks: [0xffb3d9, 0xffffff],
  accent: 0xff5fa2,
  glow: 0xffd1e8,
};

describe('Hanabi type on a block of its own lightness', () => {
  it('paper-white type over a pale block takes the dark ink', () => {
    for (const under of [0x7fd8ff, 0xeaf6ff, 0x00e5ff]) {
      const c = resolveHanabiGlyphColors(palette, 0xffffff, under);
      expect(c.ink).toBe(0x2b1f3d);
      expect(contrastRatio(c.ink, under)).toBeGreaterThanOrEqual(3);
    }
  });
  it('type that already reads stays as it is, and a keyword colour keeps its hue', () => {
    expect(resolveHanabiGlyphColors(palette, 0xffffff, 0x1d2b7a).ink).toBe(0xffffff);
    const kw = resolveHanabiGlyphColors(palette, 0xff5fa2, 0xff7eb6).ink;
    expect(kw).not.toBe(0x2b1f3d);
    expect(contrastRatio(kw, 0xff7eb6)).toBeGreaterThanOrEqual(3);
  });
});
