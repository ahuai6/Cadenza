// Blending and compositing as CSS does them: the W3C "Compositing and Blending Level 1" recommendation
// (https://www.w3.org/TR/compositing-1/) — its blend modes (§10) and simple alpha compositing with source-over (§5.1,
// §9.1.4), the source's colour first mixed with the blend result by the backdrop's alpha (§9.1.4: Cs' = (1 − αb)·Cs +
// αb·B(Cb, Cs)) — and plus-lighter from Level 2 (the additive mode that glows and particles use).
//
// One description, two forms: `composite` computes a pixel on the CPU (the reference the GPU's output is checked
// against, and the way to read the formulas), and BLEND_GLSL is the same formulas for the compositor's shader
// (compositor.ts). Colours are premultiplied RGBA in 0..1, as the GPU and the canvas keep them.

export const BLEND_MODES = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
  'plus-lighter',
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];
/** the mode's number in the shader (BLEND_GLSL's uMode) */
export const blendIndex = (mode: BlendMode) => BLEND_MODES.indexOf(mode);

type RGB = [number, number, number];
export type RGBA = [number, number, number, number];

/* ---------- the separable modes (§10.2), one channel at a time ---------- */
const multiply = (b: number, s: number) => b * s;
const screen = (b: number, s: number) => b + s - b * s;
const hardLight = (b: number, s: number) => (s <= 0.5 ? multiply(b, 2 * s) : screen(b, 2 * s - 1));
function colorDodge(b: number, s: number) {
  if (b === 0) return 0;
  if (s >= 1) return 1;
  return Math.min(1, b / (1 - s));
}
function colorBurn(b: number, s: number) {
  if (b >= 1) return 1;
  if (s <= 0) return 0;
  return 1 - Math.min(1, (1 - b) / s);
}
function softLight(b: number, s: number) {
  if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
  const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
  return b + (2 * s - 1) * (d - b);
}
const SEPARABLE: Partial<Record<BlendMode, (b: number, s: number) => number>> = {
  normal: (_b, s) => s,
  multiply,
  screen,
  overlay: (b, s) => hardLight(s, b),
  darken: Math.min,
  lighten: Math.max,
  'color-dodge': colorDodge,
  'color-burn': colorBurn,
  'hard-light': hardLight,
  'soft-light': softLight,
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
};

/* ---------- the non-separable modes (§10.3): hue, saturation and luminosity of the whole colour ---------- */
const lum = ([r, g, b]: RGB) => 0.3 * r + 0.59 * g + 0.11 * b;
function clipColor(c: RGB): RGB {
  const l = lum(c),
    n = Math.min(...c),
    x = Math.max(...c);
  let out = c;
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n)) as RGB;
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as RGB;
  return out;
}
const setLum = (c: RGB, l: number) => {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
};
const sat = (c: RGB) => Math.max(...c) - Math.min(...c);
function setSat(c: RGB, s: number): RGB {
  const max = Math.max(...c),
    min = Math.min(...c);
  // (the channel that is the largest takes s, the smallest 0, the middle one its share; all 0 when they are equal)
  return c.map((v) => (max > min ? ((v - min) * s) / (max - min) : 0)) as RGB;
}
const NON_SEPARABLE: Partial<Record<BlendMode, (b: RGB, s: RGB) => RGB>> = {
  hue: (b, s) => setLum(setSat(s, sat(b)), lum(b)),
  saturation: (b, s) => setLum(setSat(b, sat(s)), lum(b)),
  color: (b, s) => setLum(s, lum(b)),
  luminosity: (b, s) => setLum(b, lum(s)),
};

/** B(Cb, Cs): the blend of two colours (not premultiplied). */
export function blendColor(mode: BlendMode, cb: RGB, cs: RGB): RGB {
  const whole = NON_SEPARABLE[mode];
  if (whole) return whole(cb, cs);
  const f = SEPARABLE[mode] ?? SEPARABLE.normal!;
  return [f(cb[0], cs[0]), f(cb[1], cs[1]), f(cb[2], cs[2])];
}

/** A source pixel over a backdrop pixel, both premultiplied, the source first taken to `opacity`: the result,
 *  premultiplied. */
export function composite(mode: BlendMode, backdrop: RGBA, source: RGBA, opacity = 1): RGBA {
  const ab = backdrop[3],
    as = source[3] * opacity;
  if (mode === 'plus-lighter') return [0, 1, 2, 3].map((i) => Math.min(1, backdrop[i] + source[i] * opacity)) as RGBA;
  const un = (p: RGBA, a: number): RGB => (a > 0 ? [p[0] / a, p[1] / a, p[2] / a] : [0, 0, 0]);
  const cb = un(backdrop, ab),
    cs = un(source, source[3]);
  const mixed = blendColor(mode, cb, cs);
  const ao = as + ab * (1 - as);
  return [...[0, 1, 2].map((i) => as * ((1 - ab) * cs[i] + ab * mixed[i]) + ab * cb[i] * (1 - as)), ao] as RGBA;
}

/** The same formulas for the GPU: `vec4 compositeOver(vec4 backdrop, vec4 source, int mode)`, premultiplied in and
 *  out, the source's opacity already in its alpha. */
export const BLEND_GLSL = /* glsl */ `
float bLum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 bClip(vec3 c) {
  float l = bLum(c), n = min(min(c.r, c.g), c.b), x = max(max(c.r, c.g), c.b);
  if (n < 0.0) c = l + (c - l) * l / (l - n);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / (x - l);
  return c;
}
vec3 bSetLum(vec3 c, float l) { return bClip(c + (l - bLum(c))); }
float bSat(vec3 c) { return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b); }
vec3 bSetSat(vec3 c, float s) {
  float mx = max(max(c.r, c.g), c.b), mn = min(min(c.r, c.g), c.b);
  return mx > mn ? (c - mn) * s / (mx - mn) : vec3(0.0);
}
float bDodge(float b, float s) { return b == 0.0 ? 0.0 : s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s)); }
float bBurn(float b, float s) { return b >= 1.0 ? 1.0 : s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s); }
float bHard(float b, float s) { return s <= 0.5 ? b * 2.0 * s : b + (2.0 * s - 1.0) - b * (2.0 * s - 1.0); }
float bSoft(float b, float s) {
  if (s <= 0.5) return b - (1.0 - 2.0 * s) * b * (1.0 - b);
  float d = b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b);
  return b + (2.0 * s - 1.0) * (d - b);
}
vec3 blendColor(vec3 b, vec3 s, int m) {
  if (m == 1) return b * s;
  if (m == 2) return b + s - b * s;
  if (m == 3) return vec3(bHard(s.r, b.r), bHard(s.g, b.g), bHard(s.b, b.b));
  if (m == 4) return min(b, s);
  if (m == 5) return max(b, s);
  if (m == 6) return vec3(bDodge(b.r, s.r), bDodge(b.g, s.g), bDodge(b.b, s.b));
  if (m == 7) return vec3(bBurn(b.r, s.r), bBurn(b.g, s.g), bBurn(b.b, s.b));
  if (m == 8) return vec3(bHard(b.r, s.r), bHard(b.g, s.g), bHard(b.b, s.b));
  if (m == 9) return vec3(bSoft(b.r, s.r), bSoft(b.g, s.g), bSoft(b.b, s.b));
  if (m == 10) return abs(b - s);
  if (m == 11) return b + s - 2.0 * b * s;
  if (m == 12) return bSetLum(bSetSat(s, bSat(b)), bLum(b));
  if (m == 13) return bSetLum(bSetSat(b, bSat(s)), bLum(b));
  if (m == 14) return bSetLum(s, bLum(b));
  if (m == 15) return bSetLum(b, bLum(s));
  return s;
}
vec4 compositeOver(vec4 bd, vec4 sr, int m) {
  if (m == 16) return min(vec4(1.0), bd + sr);
  float ba = bd.a, sa = sr.a;
  vec3 cb = ba > 0.0 ? bd.rgb / ba : vec3(0.0);
  vec3 cs = sa > 0.0 ? sr.rgb / sa : vec3(0.0);
  vec3 mixed = blendColor(cb, cs, m);
  return vec4(sa * ((1.0 - ba) * cs + ba * mixed) + ba * cb * (1.0 - sa), sa + ba * (1.0 - sa));
}
`;
