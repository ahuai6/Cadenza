import { describe, expect, it } from 'vitest';
import { BLEND_MODES, BLEND_GLSL, blendColor, composite, type RGBA } from '../../src/render/blend';

// (values worked out by hand from W3C Compositing and Blending Level 1, §9 and §10)
const close = (a: number[], b: number[], eps = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) <= eps);

describe('blend modes as CSS writes them', () => {
  it('the separable modes on one channel', () => {
    const b = 0.6,
      s = 0.3;
    const at = (mode: (typeof BLEND_MODES)[number]) => blendColor(mode, [b, b, b], [s, s, s])[0];
    expect(at('normal')).toBeCloseTo(0.3);
    expect(at('multiply')).toBeCloseTo(0.18);
    expect(at('screen')).toBeCloseTo(0.72);
    // overlay = hard-light with the two swapped: b > 0.5 → screen(s, 2b − 1)
    expect(at('overlay')).toBeCloseTo(0.3 + 0.2 - 0.3 * 0.2);
    expect(at('darken')).toBeCloseTo(0.3);
    expect(at('lighten')).toBeCloseTo(0.6);
    expect(at('color-dodge')).toBeCloseTo(0.6 / 0.7);
    expect(at('color-burn')).toBeCloseTo(0);
    expect(at('hard-light')).toBeCloseTo(0.6 * 0.6);
    expect(at('soft-light')).toBeCloseTo(0.6 - 0.4 * 0.6 * 0.4);
    expect(at('difference')).toBeCloseTo(0.3);
    expect(at('exclusion')).toBeCloseTo(0.6 + 0.3 - 2 * 0.18);
  });

  it('the edge cases of dodge, burn and soft light', () => {
    expect(blendColor('color-dodge', [0, 0, 0], [1, 1, 1])[0]).toBe(0);
    expect(blendColor('color-dodge', [0.2, 0.2, 0.2], [1, 1, 1])[0]).toBe(1);
    expect(blendColor('color-burn', [1, 1, 1], [0, 0, 0])[0]).toBe(1);
    expect(blendColor('color-burn', [0.5, 0.5, 0.5], [0, 0, 0])[0]).toBe(0);
    // soft light over a dark backdrop takes the polynomial D(Cb)
    const b = 0.2;
    expect(blendColor('soft-light', [b, b, b], [0.8, 0.8, 0.8])[0]).toBeCloseTo(
      b + 0.6 * (((16 * b - 12) * b + 4) * b - b),
    );
  });

  it('the non-separable modes keep the luminosity they are meant to', () => {
    const lum = (c: number[]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    const cb: [number, number, number] = [0.8, 0.3, 0.2],
      cs: [number, number, number] = [0.1, 0.4, 0.9];
    expect(lum(blendColor('hue', cb, cs))).toBeCloseTo(lum(cb));
    expect(lum(blendColor('saturation', cb, cs))).toBeCloseTo(lum(cb));
    expect(lum(blendColor('color', cb, cs))).toBeCloseTo(lum(cb));
    expect(lum(blendColor('luminosity', cb, cs))).toBeCloseTo(lum(cs));
    // a grey has no hue to give: hue from a grey source makes the backdrop grey at its own luminosity
    const grey = blendColor('hue', cb, [0.5, 0.5, 0.5]);
    expect(close(grey, [lum(cb), lum(cb), lum(cb)])).toBe(true);
  });

  it('source-over with the blend mixed in by the backdrop alpha (premultiplied)', () => {
    const backdrop: RGBA = [0.25, 0, 0, 0.5]; // red at half
    const source: RGBA = [0, 0.4, 0, 0.8]; // green at 0.8
    // normal: co = cs + cb·(1 − αs), αo = αs + αb·(1 − αs)
    expect(close(composite('normal', backdrop, source), [0.05, 0.4, 0, 0.9])).toBe(true);
    // over nothing every mode is the source itself
    for (const mode of BLEND_MODES) expect(close(composite(mode, [0, 0, 0, 0], source), source), mode).toBe(true);
    // multiply, by hand: Cb = (0.5,0,0), Cs = (0,0.5,0), B = (0,0,0); Cs' = 0.5·Cs + 0.5·B
    const m = composite('multiply', backdrop, source);
    expect(close(m, [0.5 * 0.2 * 0.5, 0.8 * 0.5 * 0.5, 0, 0.9])).toBe(true);
    // opacity scales the source first
    expect(close(composite('normal', [0, 0, 0, 0], source, 0.5), [0, 0.2, 0, 0.4])).toBe(true);
    // plus-lighter adds, clamped
    expect(close(composite('plus-lighter', [0.6, 0, 0, 0.6], [0.6, 0.2, 0, 0.6]), [1, 0.2, 0, 1])).toBe(true);
  });

  it('the shader has every mode the list has, at the same number', () => {
    for (let i = 1; i < BLEND_MODES.length - 1; i++) expect(BLEND_GLSL).toContain(`if (m == ${i}) return`);
    expect(BLEND_GLSL).toContain(`if (m == ${BLEND_MODES.indexOf('plus-lighter')}) return min(vec4(1.0), bd + sr)`);
  });
});
