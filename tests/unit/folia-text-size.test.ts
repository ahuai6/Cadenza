import { describe, expect, it } from 'vitest';
import { snapFontSpec, snapTextSize, TEXT_SIZE_STEP } from '../../src/folia/textSize';
import { foliaPixi } from '../../src/folia/pixi';

describe('Folia type sizes on a grid', () => {
  it('snaps within half a step of the size asked, and the same sizes to the same size', () => {
    const half = Math.sqrt(TEXT_SIZE_STEP);
    for (let px = 6; px < 400; px += 0.37) {
      const s = snapTextSize(px);
      expect(s / px).toBeLessThanOrEqual(half + 1e-3);
      expect(px / s).toBeLessThanOrEqual(half + 1e-3);
      expect(snapTextSize(s)).toBe(s);
    }
    // (a continuous fit loop over 40–42 px, 200 sizes asked, lands on the few steps that span it)
    const sizes = new Set(Array.from({ length: 200 }, (_, i) => snapTextSize(40 + i * 0.01)));
    expect(sizes.size).toBeLessThanOrEqual(Math.ceil(Math.log(42 / 40) / Math.log(TEXT_SIZE_STEP)) + 1);
  });

  it('leaves what is not a size alone', () => {
    expect(snapTextSize(0)).toBe(0);
    expect(snapTextSize(-3)).toBe(-3);
    expect(Number.isNaN(snapTextSize(NaN))).toBe(true);
    expect(snapTextSize(Infinity)).toBe(Infinity);
  });

  it('snaps the size of a font shorthand and nothing else in it', () => {
    const s = snapTextSize(34.5);
    expect(snapFontSpec('700 34.5px "Noto Sans"')).toBe(`700 ${s}px "Noto Sans"`);
    expect(snapFontSpec('italic 34.5px/1.2 Family')).toBe(`italic ${s}px/1.2 Family`);
    expect(snapFontSpec('bold serif')).toBe('bold serif');
  });

  it('draws text at the snapped size however its style is given', () => {
    const asked = 33.3;
    const want = snapTextSize(asked);
    const style = new foliaPixi.TextStyle({ fontSize: asked });
    expect(style.fontSize).toBe(want);
    style.fontSize = 51.7;
    expect(style.fontSize).toBe(snapTextSize(51.7));
    const text = new foliaPixi.Text({ text: 'a', style: { fontSize: asked } });
    expect(text.style.fontSize).toBe(want);
    text.style = { fontSize: 20.3 };
    expect(text.style.fontSize).toBe(snapTextSize(20.3));
    text.destroy();
  });
});
