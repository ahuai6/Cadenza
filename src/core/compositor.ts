/* The frame's compositing layer on the GPU: layers put together as CSS puts boxes together — each an image (a canvas,
   a bitmap, a picture, or the result of another pass on the same device) with a blend mode, an opacity and a 2D
   transform, or a group of layers that is composited apart first and then over what is under it as one (an isolated
   group: what CSS makes of an element with opacity below 1, a blend mode, or `isolation: isolate`). The blend modes and
   the source-over step are W3C Compositing and Blending Level 1's, written once in blend.ts.

   It runs on the window's one WebGL2 device (core/webgl.ts), as the lyric layer does (gpu.ts), and keeps nothing of a
   frame but its surfaces: the result is a surface on the device, which `present` sets into the device's canvas for one
   copy onto the page (or a later pass on the device reads it as it is).

   How a layer is drawn: in normal mode with the fixed-function blend (premultiplied source-over, one draw); in any other
   mode the frame so far is first copied (a blit), and the layer's fragments read that copy as their backdrop and write
   the whole result — CSS's formula, not an approximation by blend factors.

   A layer may also be a plain colour over its box (a CSS background-color), and an image may carry the colour filters
   CSS writes as saturate() and brightness() (Filter Effects Level 1, §13: an feColorMatrix and an feComponentTransfer
   each, applied in turn and clamped between, in sRGB as Chromium applies the filter shorthands).

   This is the frame compositor (docs/DIRECTION.md, 合成层): what the director's and Folia's layers are put together
   with. Passes that draw onto the device themselves (Folia's Paper shaders) draw into its surfaces (`compositor()`). */
import { webglDevice, observeWebgl, fitWebglSurface } from './webgl';
import { BLEND_GLSL, blendIndex, type BlendMode, type RGBA } from './blend';

/** a 2D transform as CSS and the canvas write it: [a, b, c, d, e, f], x' = a·x + c·y + e, y' = b·x + d·y + f (px) */
export type Matrix = [number, number, number, number, number, number];
/** A surface on the device: a texture with its framebuffer, `w` × `h` device pixels, top row first. */
export interface Surface {
  readonly tex: WebGLTexture;
  readonly fbo: WebGLFramebuffer;
  readonly w: number;
  readonly h: number;
}
type Image = HTMLCanvasElement | OffscreenCanvas | ImageBitmap | HTMLImageElement | HTMLVideoElement;
export interface ImageLayer {
  source: Image | Surface;
  blend?: BlendMode;
  /** 0..1 */
  opacity?: number;
  /** where it is drawn: its own top left at the origin, then this (identity if left out) */
  transform?: Matrix;
  /** the size it is drawn at before the transform (px; its own size if left out) */
  width?: number;
  height?: number;
  /** colour filters, in order (CSS filter) */
  filter?: Filter[];
  /** the picture does not change between compositions (a sprite, a baked gradient): uploaded once, not every time */
  steady?: boolean;
}
/** A colour filter as CSS writes one: saturate(s) or brightness(b). */
export type Filter = { saturate: number } | { brightness: number };
/** A plain colour (straight alpha, 0..1) over a box: the whole target, or `width` × `height` placed by `transform`. */
export interface ColorLayer {
  color: RGBA;
  blend?: BlendMode;
  opacity?: number;
  transform?: Matrix;
  width?: number;
  height?: number;
}
export interface GroupLayer {
  layers: Layer[];
  blend?: BlendMode;
  opacity?: number;
  /** composited apart first, then as one (CSS isolation). Opacity below 1 or a blend mode other than normal isolate
   *  the group whatever this says, as in CSS. */
  isolate?: boolean;
  /** CSS mask-image (alpha): a picture over the whole target whose alpha the group is multiplied by; it isolates the
   *  group. Taken as steady (uploaded once). */
  mask?: Image;
}
export type Layer = ImageLayer | ColorLayer | GroupLayer;
const isGroup = (l: Layer): l is GroupLayer => 'layers' in l;
const isColor = (l: Layer): l is ColorLayer => 'color' in l;
/** the most filters one layer takes */
const MAX_FILTERS = 4;
/** A filter's matrix (column-major mat3, as WebGL takes it): Filter Effects Level 1 §13.2 (saturate) and §13.2's
 *  brightness, a linear transfer with slope b. */
export function filterMatrix(f: Filter): number[] {
  if ('brightness' in f) {
    const b = Math.max(0, f.brightness);
    return [b, 0, 0, 0, b, 0, 0, 0, b];
  }
  const s = Math.max(0, f.saturate);
  // (rows as the spec writes them, R' = r0·R + r1·G + r2·B …, stored column by column)
  const rows = [
    [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
  ];
  return [0, 1, 2].flatMap((c) => rows.map((r) => r[c]));
}
const isSurface = (s: Image | Surface): s is Surface => 'fbo' in s;

/** how many compositions an uploaded image's texture is kept without being used again */
const IMAGE_KEEP = 3;
/** spare surfaces kept for the next frame's groups and copies, at most */
const SPARE_KEEP = 6;

const VERTEX = /* glsl */ `#version 300 es
layout(location = 0) in vec2 corner;
uniform mat3 matrix;
uniform vec2 size;
uniform vec2 target;
uniform float flipSource;
out vec2 uv;
void main() {
  vec2 px = (matrix * vec3(corner * size, 1.0)).xy;
  // (top-down pixels to clip space: the target's top row at +1)
  gl_Position = vec4(px.x / target.x * 2.0 - 1.0, 1.0 - px.y / target.y * 2.0, 0.0, 1.0);
  uv = vec2(corner.x, flipSource > 0.5 ? 1.0 - corner.y : corner.y);
}`;
const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D source;
uniform sampler2D backdrop;
uniform float opacity;
uniform int mode;
uniform int solid;
uniform vec4 fill;
uniform mat3 filters[${MAX_FILTERS}];
uniform int filterCount;
uniform int masked;
uniform sampler2D maskImage;
uniform vec2 targetSize;
in vec2 uv;
out vec4 color;
${BLEND_GLSL}
void main() {
  vec4 s = solid == 1 ? vec4(fill.rgb * fill.a, fill.a) : texture(source, uv);
  if (filterCount > 0 && s.a > 0.0) {
    // (filters work on the colour itself: unpremultiplied, each step clamped)
    vec3 c = s.rgb / s.a;
    for (int i = 0; i < ${MAX_FILTERS}; i++) {
      if (i >= filterCount) break;
      c = clamp(filters[i] * c, 0.0, 1.0);
    }
    s = vec4(c * s.a, s.a);
  }
  // (a mask covers the whole target, its top row first)
  if (masked == 1) s *= texture(maskImage, vec2(gl_FragCoord.x / targetSize.x, 1.0 - gl_FragCoord.y / targetSize.y)).a;
  s *= opacity;
  // (normal: the fixed-function blend does source-over; the others write the whole result over a copy of the frame)
  if (mode == 0) { color = s; return; }
  color = compositeOver(texelFetch(backdrop, ivec2(gl_FragCoord.xy), 0), s, mode);
}`;

/* The blur (CSS blur(): a Gaussian of standard deviation σ, Filter Effects Level 1 §13.1). The picture is first halved
   until σ is at most BLUR_SIGMA_MAX of its pixels (each halving a 2×2 average, one bilinear tap: nothing aliases), then
   blurred by two one-dimensional Gaussians (across, then down) at that size: at a few hundred pixels whatever σ was.
   The result stays small; it is scaled up where it is drawn (bilinear), as the canvas paths did with their working
   pictures. Outside the picture is either its own edge carried on (a frame: the borders blur like the middle) or
   nothing (a picture with room around it: CSS's transparent black). */
const BLUR_SIGMA_MAX = 3;
/** taps either side of the middle at the most (3σ at BLUR_SIGMA_MAX) */
const BLUR_TAPS = 9;
const BLUR_VERTEX = /* glsl */ `#version 300 es
layout(location = 0) in vec2 corner;
void main() { gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0); }`;
const BLUR_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D source;
// the texture's size, the part of it read (its first rows and columns, as kept), the target's size (px); the step
// between taps in the part's px (zero: no blur, a plain resample), σ in the part's px
uniform vec2 texSize;
uniform vec2 readSize;
uniform vec2 targetSize;
uniform vec2 dir;
uniform float sigma;
// 1: an uploaded picture, its top row first (read upside down, so every surface keeps the top at the top row);
// 1: nothing outside the part (else its edge carried on)
uniform int flip;
uniform int clear;
out vec4 color;
vec4 tap(vec2 px) {
  if (clear == 1 && (px.x < 0.0 || px.y < 0.0 || px.x > readSize.x || px.y > readSize.y)) return vec4(0.0);
  px = clamp(px, vec2(0.5), readSize - 0.5);
  if (flip == 1) px.y = readSize.y - px.y;
  return texture(source, px / texSize);
}
void main() {
  // (where this pixel's middle falls in the part read)
  vec2 at = gl_FragCoord.xy / targetSize * readSize;
  if (sigma <= 0.0) { color = tap(at); return; }
  vec4 sum = tap(at);
  float total = 1.0;
  for (int i = 1; i <= ${BLUR_TAPS}; i++) {
    float x = float(i);
    if (x > 3.0 * sigma + 0.5) break;
    float k = exp(-0.5 * x * x / (sigma * sigma));
    sum += (tap(at + dir * x) + tap(at - dir * x)) * k;
    total += 2.0 * k;
  }
  color = sum / total;
}`;

function compile(gl: WebGL2RenderingContext, vertex = VERTEX, fragment = FRAGMENT) {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, shader(gl.VERTEX_SHADER, vertex));
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'program');
  return p;
}

export class Compositor {
  private readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private readonly generation: number;
  private readonly prog: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly u: Record<
    | 'matrix'
    | 'size'
    | 'target'
    | 'flipSource'
    | 'opacity'
    | 'mode'
    | 'solid'
    | 'fill'
    | 'filters'
    | 'filterCount'
    | 'masked'
    | 'targetSize',
    WebGLUniformLocation
  >;
  private blurProg: WebGLProgram | null = null;
  private blurU: Record<
    'texSize' | 'readSize' | 'targetSize' | 'dir' | 'sigma' | 'flip' | 'clear',
    WebGLUniformLocation
  > | null = null;
  private readonly images = new Map<Image, { tex: WebGLTexture; used: number }>();
  private spare: Surface[] = [];
  private held: Surface[] = [];
  private frame = 0;
  private lost = false;
  private readonly stop: () => void;
  /** draws, copies and uploads of the last composition (for the profiler and the tests) */
  stats = { draws: 0, copies: 0, uploads: 0, groups: 0 };

  private constructor(device: NonNullable<ReturnType<typeof webglDevice>>) {
    const gl = (this.gl = device.gl);
    this.canvas = device.canvas;
    this.generation = device.generation;
    this.prog = compile(gl);
    const at = (n: string) => gl.getUniformLocation(this.prog, n)!;
    this.u = {
      matrix: at('matrix'),
      size: at('size'),
      target: at('target'),
      flipSource: at('flipSource'),
      opacity: at('opacity'),
      mode: at('mode'),
      solid: at('solid'),
      fill: at('fill'),
      filters: at('filters'),
      filterCount: at('filterCount'),
      masked: at('masked'),
      targetSize: at('targetSize'),
    };
    gl.useProgram(this.prog);
    gl.uniform1i(at('source'), 0);
    gl.uniform1i(at('backdrop'), 1);
    gl.uniform1i(at('maskImage'), 2);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    // (a lost device takes every texture with it: nothing here is used again, a new compositor is made)
    this.stop = observeWebgl(() => {
      if (device.lost || device.generation !== this.generation) this.lost = true;
    });
  }
  static create(): Compositor | null {
    const device = webglDevice();
    if (!device || device.lost) return null;
    try {
      return new Compositor(device);
    } catch (e) {
      console.warn('GPU compositor unavailable', e);
      return null;
    }
  }
  alive() {
    return !this.lost && !this.gl.isContextLost();
  }
  /** the device this compositor draws on (for passes that draw into its surfaces themselves) */
  get device(): WebGL2RenderingContext {
    return this.gl;
  }

  /** A surface of its own for a pass to draw into (kept until `release`). */
  surface(w: number, h: number): Surface {
    const s = this.take(w, h);
    this.held.push(s);
    return s;
  }
  release(s: Surface) {
    this.held = this.held.filter((x) => x !== s);
    this.give(s);
  }

  /** Put the layers together, bottom first, over `background` (transparent if left out): the frame, w × h device
   *  pixels, valid until the next composition. */
  compose(w: number, h: number, layers: Layer[], background: RGBA = [0, 0, 0, 0]): Surface {
    const gl = this.gl;
    this.frame++;
    this.stats = { draws: 0, copies: 0, uploads: 0, groups: 0 };
    // (the composition before this one is no longer anyone's to read)
    const before = this.lastOut;
    this.lastOut = null;
    if (before) this.spare.push(before);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    const out = this.flatten(w, h, layers, background);
    gl.bindVertexArray(null);
    this.trim();
    // (the result stays out of the spare surfaces until the next composition)
    this.lastOut = out;
    return out;
  }
  private lastOut: Surface | null = null;

  /** Set a composition into the device's canvas, its top left w × h, for one copy onto the page (drawImage). With
   *  `guard`, its last row and column are repeated once beyond it: a copy scaled up samples a texel past the part it
   *  reads, which is otherwise whatever the shared canvas last held there (a sliver of another layer at the edge). */
  present(s: Surface, guard = false) {
    const gl = this.gl;
    const g = guard ? 1 : 0;
    const y = fitWebglSurface(this.canvas, s.w + g, s.h + g) + g;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, s.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    // (a surface keeps its top row at the bottom, as a framebuffer does; the canvas shows its top at the top)
    gl.blitFramebuffer(0, 0, s.w, s.h, 0, y, s.w, y + s.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    if (guard) {
      // (the bottom row below it, the right column beside it, and the corner: the surface's own edge carried on)
      gl.blitFramebuffer(0, 0, s.w, 1, 0, y - 1, s.w, y, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.blitFramebuffer(s.w - 1, 0, s.w, s.h, s.w, y, s.w + 1, y + s.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.blitFramebuffer(s.w - 1, 0, s.w, 1, s.w, y - 1, s.w + 1, y, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return this.canvas;
  }

  /** `source` blurred by σ = `sigma` of its pixels, as CSS blur() does — its top left `sw` × `sh` px (an image or a
   *  surface may be larger than the part wanted). The result is a surface `scale` times smaller than that part (a power
   *  of two, to be scaled up where it is drawn), valid until the next composition or blur. `edge`: 'extend' carries the
   *  picture's own edge on beyond it, 'clear' leaves nothing there (CSS). */
  blur(
    source: Image | Surface,
    sw: number,
    sh: number,
    sigma: number,
    edge: 'extend' | 'clear' = 'clear',
  ): { surface: Surface; scale: number } {
    const gl = this.gl;
    this.frame++;
    this.stats = { draws: 0, copies: 0, uploads: 0, groups: 0 };
    // (the composition or blur before this one is no longer anyone's to read)
    const before = this.lastOut;
    this.lastOut = null;
    if (before) this.spare.push(before);
    if (!this.blurProg) {
      const p = (this.blurProg = compile(gl, BLUR_VERTEX, BLUR_FRAGMENT));
      const at = (n: string) => gl.getUniformLocation(p, n)!;
      this.blurU = {
        texSize: at('texSize'),
        readSize: at('readSize'),
        targetSize: at('targetSize'),
        dir: at('dir'),
        sigma: at('sigma'),
        flip: at('flip'),
        clear: at('clear'),
      };
      gl.useProgram(p);
      gl.uniform1i(at('source'), 0);
    }
    const u = this.blurU!;
    gl.useProgram(this.blurProg);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.clear, edge === 'clear' ? 1 : 0);
    const uploaded = !isSurface(source);
    // what is read: a texture, its size, the part of it wanted, and whether its top row is first (an uploaded picture)
    let tex = isSurface(source) ? source.tex : this.upload(source),
      [tw, th] = isSurface(source) ? [source.w, source.h] : sizeOf(source),
      w = sw,
      h = sh,
      flip = uploaded ? 1 : 0;
    const pass = (into: Surface, dir: [number, number], s: number) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, into.fbo);
      gl.viewport(0, 0, into.w, into.h);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform2f(u.texSize, tw, th);
      gl.uniform2f(u.readSize, w, h);
      gl.uniform2f(u.targetSize, into.w, into.h);
      gl.uniform2f(u.dir, dir[0], dir[1]);
      gl.uniform1f(u.sigma, s);
      gl.uniform1i(u.flip, flip);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.stats.draws++;
      // (what is read next: this surface, all of it, kept as a framebuffer keeps it)
      tex = into.tex;
      tw = w = into.w;
      th = h = into.h;
      flip = 0;
    };
    let scale = 1;
    const used: Surface[] = [];
    // the halvings, until σ is at most BLUR_SIGMA_MAX of the working picture's pixels
    while (sigma / scale > BLUR_SIGMA_MAX && w > 8 && h > 8) {
      const into = this.take(Math.max(2, Math.ceil(w / 2)), Math.max(2, Math.ceil(h / 2)));
      pass(into, [0, 0], 0);
      used.push(into);
      scale *= 2;
    }
    const s = sigma / scale,
      across = this.take(w, h),
      down = this.take(w, h);
    pass(across, [1, 0], s);
    pass(down, [0, 1], s);
    used.push(across);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
    for (const x of used) this.give(x);
    this.trim();
    // (the result stays out of the spare surfaces until the next composition or blur)
    this.lastOut = down;
    return { surface: down, scale };
  }

  dispose() {
    this.stop();
    if (this.lost) return;
    const gl = this.gl;
    for (const { tex } of this.images.values()) gl.deleteTexture(tex);
    for (const s of [...this.spare, ...this.held, ...(this.lastOut ? [this.lastOut] : [])]) {
      gl.deleteTexture(s.tex);
      gl.deleteFramebuffer(s.fbo);
    }
    this.images.clear();
    this.spare = this.held = [];
    this.lastOut = null;
    gl.deleteProgram(this.prog);
    if (this.blurProg) gl.deleteProgram(this.blurProg);
    gl.deleteVertexArray(this.vao);
  }

  /* ---------- inside ---------- */
  /** The layers composited into a new surface over `background`. */
  private flatten(w: number, h: number, layers: Layer[], background: RGBA): Surface {
    const gl = this.gl;
    let target = this.take(w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(...background);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const layer of this.unwrap(layers)) target = this.draw(target, layer);
    return target;
  }
  /** A group that need not be apart (normal, opaque, not asked to be isolated) is its layers in its parent's place. */
  private *unwrap(layers: Layer[]): Generator<Layer> {
    for (const l of layers) {
      if (isGroup(l) && !l.isolate && !l.mask && (l.opacity ?? 1) >= 1 && (l.blend ?? 'normal') === 'normal')
        yield* this.unwrap(l.layers);
      else yield l;
    }
  }
  /** One layer over the target: the target it is in afterwards (another surface when the frame had to be copied). */
  private draw(target: Surface, layer: Layer): Surface {
    const gl = this.gl;
    const opacity = Math.max(0, Math.min(1, layer.opacity ?? 1));
    const mode = blendIndex(layer.blend ?? 'normal');
    if (opacity <= 0) return target;
    let source: Surface | Image | null = null,
      own: Surface | null = null,
      width: number,
      height: number,
      transform: Matrix | undefined,
      filters: Filter[] = [],
      fill: RGBA | null = null,
      mask: Image | undefined,
      steady = false;
    if (isColor(layer)) {
      fill = layer.color;
      width = layer.width ?? target.w;
      height = layer.height ?? target.h;
      transform = layer.transform;
    } else if (isGroup(layer)) {
      this.stats.groups++;
      own = this.flatten(target.w, target.h, layer.layers, [0, 0, 0, 0]);
      source = own;
      mask = layer.mask;
      width = target.w;
      height = target.h;
    } else {
      source = layer.source;
      const [sw, sh] = isSurface(source) ? [source.w, source.h] : sizeOf(source);
      width = layer.width ?? sw;
      height = layer.height ?? sh;
      transform = layer.transform;
      filters = (layer.filter ?? []).slice(0, MAX_FILTERS);
      steady = layer.steady === true;
    }
    let backdrop: Surface | null = null;
    if (mode !== 0) {
      // (the frame so far, for the layer's fragments to read; the layer is drawn over that copy in a surface of its
      // own, which becomes the target)
      backdrop = target;
      target = this.take(backdrop.w, backdrop.h);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, backdrop.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.fbo);
      gl.blitFramebuffer(0, 0, backdrop.w, backdrop.h, 0, 0, backdrop.w, backdrop.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      this.stats.copies++;
    }
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.w, target.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(
      gl.TEXTURE_2D,
      source === null ? null : isSurface(source) ? source.tex : this.upload(source, steady),
    );
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, mask ? this.upload(mask, true) : null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, backdrop ? backdrop.tex : null);
    const m = transform ?? [1, 0, 0, 1, 0, 0];
    gl.uniformMatrix3fv(this.u.matrix, false, [m[0], m[1], 0, m[2], m[3], 0, m[4], m[5], 1]);
    gl.uniform2f(this.u.size, width, height);
    gl.uniform2f(this.u.target, target.w, target.h);
    // (a surface keeps its top row at the bottom: read upside down; an uploaded image keeps its top row first)
    gl.uniform1f(this.u.flipSource, source !== null && isSurface(source) ? 1 : 0);
    gl.uniform1i(this.u.solid, fill ? 1 : 0);
    if (fill) gl.uniform4f(this.u.fill, ...fill);
    gl.uniform1i(this.u.filterCount, filters.length);
    gl.uniform1i(this.u.masked, mask ? 1 : 0);
    gl.uniform2f(this.u.targetSize, target.w, target.h);
    if (filters.length) gl.uniformMatrix3fv(this.u.filters, false, filters.flatMap(filterMatrix));
    gl.uniform1f(this.u.opacity, opacity);
    gl.uniform1i(this.u.mode, mode);
    if (mode === 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.stats.draws++;
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    if (backdrop) this.give(backdrop);
    if (own) this.give(own);
    return target;
  }
  private upload(image: Image, steady = false) {
    const gl = this.gl;
    let entry = this.images.get(image);
    let fresh = false;
    if (!entry) {
      fresh = true;
      entry = { tex: gl.createTexture()!, used: 0 };
      gl.bindTexture(gl.TEXTURE_2D, entry.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.images.set(image, entry);
    }
    // (an image is taken as it is now, each composition — a canvas is drawn again between frames — unless it is
    // steady: then once)
    if (fresh || (!steady && entry.used !== this.frame)) {
      gl.bindTexture(gl.TEXTURE_2D, entry.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      this.stats.uploads++;
    }
    entry.used = this.frame;
    return entry.tex;
  }
  private take(w: number, h: number): Surface {
    const i = this.spare.findIndex((s) => s.w === w && s.h === h && s !== this.lastOut);
    if (i >= 0) return this.spare.splice(i, 1)[0];
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { tex, fbo, w, h };
  }
  private give(s: Surface) {
    if (s !== this.lastOut) this.spare.push(s);
  }
  /** Let go what the last compositions did not use: images not drawn lately, spare surfaces past a few. */
  private trim() {
    const gl = this.gl;
    for (const [image, entry] of this.images)
      if (this.frame - entry.used > IMAGE_KEEP) {
        gl.deleteTexture(entry.tex);
        this.images.delete(image);
      }
    while (this.spare.length > SPARE_KEEP) {
      const s = this.spare.shift()!;
      gl.deleteTexture(s.tex);
      gl.deleteFramebuffer(s.fbo);
    }
  }
}

function sizeOf(image: Image): [number, number] {
  if (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement)
    return [image.naturalWidth, image.naturalHeight];
  if (typeof HTMLVideoElement !== 'undefined' && image instanceof HTMLVideoElement)
    return [image.videoWidth, image.videoHeight];
  return [image.width, image.height];
}

/** The window's compositor on its one device (made again when the device is lost and restored); null without WebGL2. */
let shared: Compositor | null = null;
export function compositor(): Compositor | null {
  if (shared && !shared.alive()) {
    shared = null;
  }
  return (shared ??= Compositor.create());
}
