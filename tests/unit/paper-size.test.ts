import { describe, expect, it } from 'vitest';
import { paperSize } from '../../src/folia/paper';
import { filterMatrix } from '../../src/core/compositor';

describe('Paper shaders on the shared device', () => {
  it('get the canvas size ShaderMount gives them', () => {
    // a 1280 × 720 box at 1.5 device pixels per CSS px, under Folia's 1920 × 1080 limit
    expect(paperSize(1280, 720, 1.5, 1920 * 1080)).toEqual({ w: 1920, h: 1080, ratio: 1.5 });
    // at 2× it would be 2560 × 1440: scaled down to the same pixel count, the ratio following
    const s = paperSize(1280, 720, 2, 1920 * 1080);
    expect([s.w, s.h]).toEqual([1920, 1080]);
    expect(s.ratio).toBeCloseTo(1.5);
    // below 1 device pixel per CSS px the mount still draws one per CSS px
    expect(paperSize(400, 300, 0.75, 1e9)).toEqual({ w: 400, h: 300, ratio: 1 });
  });
});

describe('CSS colour filters', () => {
  const apply = (m: number[], c: number[]) => [0, 1, 2].map((r) => m[r] * c[0] + m[3 + r] * c[1] + m[6 + r] * c[2]);
  it('saturate(1) and brightness(1) leave a colour as it is', () => {
    const c = [0.2, 0.5, 0.9];
    apply(filterMatrix({ saturate: 1 }), c).forEach((v, i) => expect(v).toBeCloseTo(c[i]));
    apply(filterMatrix({ brightness: 1 }), c).forEach((v, i) => expect(v).toBeCloseTo(c[i]));
  });
  it('saturate(0) gives the luminance grey of the spec’s coefficients', () => {
    const [r, g, b] = apply(filterMatrix({ saturate: 0 }), [1, 0, 0]);
    expect([r, g, b].map((v) => +v.toFixed(3))).toEqual([0.213, 0.213, 0.213]);
  });
  it('brightness scales the colour', () => {
    expect(apply(filterMatrix({ brightness: 0.5 }), [0.8, 0.4, 0.2])).toEqual([0.4, 0.2, 0.1]);
  });
});
