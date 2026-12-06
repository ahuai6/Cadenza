/* The lyric layer on the GPU (WebGL2). The lyric pass (lyrics.ts) is drawn unchanged into a recording context that
   looks like a 2D canvas to it; everything it draws is an image — the glyph ladder's blurred levels, the shadows, the
   sharp glyphs (all from bitmaps here: glyphs.ts setAllBitmap), the outlines — so each draw becomes one textured quad
   with its full transform and opacity. The bitmaps live in a few large atlas textures (uploaded once), and a frame's
   quads go out in a handful of instanced draws, in the order they were drawn (source-over, premultiplied: what the
   canvas does). The finished layer is set into the frame in one copy.
   What it saves: the 2D canvas records and replays each of those hundreds of image draws and state changes one by one
   on the page's thread; here they are a few numbers each in one buffer.
   Whenever WebGL2 is not there, or its context is lost, the lyric pass draws onto the frame as before. */
import { setAllBitmap, sharpBm, sdfGlyph, standIn, sdfTier, SDF_SPREAD, SDF_MAX, type Sdf, type Paint } from './glyphs';
import { EM } from '../text/metrics';
import { makeCanvas } from './palette';
import type { Ctx } from './effects/registry';
import { fitWebglSurface, webglDevice } from '../core/webgl';

type Src = ((ImageBitmap | HTMLCanvasElement | OffscreenCanvas) & { width: number; height: number }) | Sdf;
const isSdf = (s: Src): s is Sdf => 'sdf' in s;
type M = [number, number, number, number, number, number];
const mul = (m: M, a: number, b: number, c: number, d: number, e: number, f: number): M => [
  m[0] * a + m[2] * b,
  m[1] * a + m[3] * b,
  m[0] * c + m[2] * d,
  m[1] * c + m[3] * d,
  m[0] * e + m[2] * f + m[4],
  m[1] * e + m[3] * f + m[5],
];

/* ---------- the atlas: shelves on 2048² pages; a bitmap too big for a shelf gets a texture of its own ---------- */
// Wide but narrow text rasters can share an atlas page. Give dense rasters and images that cannot fit a
// padded shelf their own texture, with a separate graphics memory budget.
// (MAX_PAGES: the atlas's usual size; HARD_PAGES: what one frame may grow it to when it needs more than that at once —
// a close-up at 2160p with every character in three layers — rather than leave glyphs out of the frame, which flickered:
// a different few missing each frame. The extra pages go again once unused for a couple of seconds.)
const PAGE = 2048,
  MAX_PAGES = 10,
  HARD_PAGES = 24,
  ATLAS_AREA = 1100 ** 2,
  GUT = 2,
  OWN_MAX = 64e6;
interface Slot {
  tex: WebGLTexture;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  page: Page | null;
}
interface Page {
  tex: WebGLTexture;
  shelves: { y: number; h: number; x: number }[];
  top: number;
  /** what is on it */ srcs: object[];
  /** the layer it was last drawn from */ used: number;
}

/* ---------- the recording context ---------- */
const norm = (makeCanvas(1, 1) as HTMLCanvasElement).getContext('2d')!;
const colours = new Map<string, string>(),
  fonts = new Map<string, string>();
const normColour = (c: unknown) => {
  if (typeof c !== 'string') return c;
  let v = colours.get(c);
  if (v == null) {
    norm.fillStyle = '#000';
    norm.fillStyle = c;
    v = norm.fillStyle as string;
    colours.set(c, v);
  }
  return v;
};
const normFont = (f: string) => {
  let v = fonts.get(f);
  if (v == null) {
    norm.font = f;
    v = norm.font;
    fonts.set(f, v);
  }
  return v;
};
/** A colour as a canvas reports it back ('#rrggbb' or 'rgba(r, g, b, a)'), premultiplied, 0..1. */
const rgbaOf = new Map<string, [number, number, number, number]>();
function premul(c: string): [number, number, number, number] {
  let v = rgbaOf.get(c);
  if (v) return v;
  let r = 0,
    g = 0,
    b = 0,
    a = 1;
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (m) {
    const n = parseInt(m[1], 16);
    r = (n >> 16) & 255;
    g = (n >> 8) & 255;
    b = n & 255;
  } else {
    const k = (c.match(/-?[\d.]+/g) || []).map(Number);
    [r = 0, g = 0, b = 0] = k;
    a = k.length > 3 ? k[3] : 1;
  }
  v = [(r / 255) * a, (g / 255) * a, (b / 255) * a, a];
  rgbaOf.set(c, v);
  return v;
}
const DUMMY_GRAD = {
  addColorStop() {
    /* (a sharp glyph's gradient is the bitmap's own here) */
  },
};
class Rec {
  m: M = [1, 0, 0, 1, 0, 0];
  globalAlpha = 1;
  private _fill: unknown = '#000';
  private _stroke: unknown = '#000';
  private _font = '10px sans-serif';
  textAlign = 'center';
  textBaseline = 'middle';
  imageSmoothingEnabled = true;
  globalCompositeOperation = 'source-over';
  filter = 'none';
  private stack: { m: M; a: number; f: unknown; s: unknown; font: string }[] = [];
  constructor(private out: GpuLyrics) {}
  get canvas() {
    return this.out.canvas;
  }
  get fillStyle() {
    return this._fill;
  }
  set fillStyle(v: unknown) {
    this._fill = normColour(v);
  }
  get strokeStyle() {
    return this._stroke;
  }
  set strokeStyle(v: unknown) {
    this._stroke = normColour(v);
  }
  get font() {
    return this._font;
  }
  set font(v: string) {
    this._font = normFont(v);
  }
  save() {
    this.stack.push({ m: this.m, a: this.globalAlpha, f: this._fill, s: this._stroke, font: this._font });
  }
  restore() {
    const s = this.stack.pop();
    if (!s) return;
    this.m = s.m;
    this.globalAlpha = s.a;
    this._fill = s.f;
    this._stroke = s.s;
    this._font = s.font;
  }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
    this.m = [a, b, c, d, e, f];
  }
  getTransform() {
    const [a, b, c, d, e, f] = this.m;
    return { a, b, c, d, e, f } as DOMMatrix;
  }
  transform(a: number, b: number, c: number, d: number, e: number, f: number) {
    this.m = mul(this.m, a, b, c, d, e, f);
  }
  translate(x: number, y: number) {
    this.m = mul(this.m, 1, 0, 0, 1, x, y);
  }
  scale(x: number, y: number) {
    this.m = mul(this.m, x, 0, 0, y, 0, 0);
  }
  rotate(r: number) {
    const c = Math.cos(r),
      s = Math.sin(r);
    this.m = mul(this.m, c, s, -s, c, 0, 0);
  }
  createLinearGradient() {
    return DUMMY_GRAD as unknown as CanvasGradient;
  }
  drawImage(src: Src, ...a: number[]) {
    if (a.length === 8) this.out.quad(src, a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], this.m, this.globalAlpha);
    else if (a.length === 4)
      this.out.quad(src, 0, 0, src.width, src.height, a[0], a[1], a[2], a[3], this.m, this.globalAlpha);
    else this.out.quad(src, 0, 0, src.width, src.height, a[0], a[1], src.width, src.height, this.m, this.globalAlpha);
  }
  /** A sharp glyph (or its outline) from its distance field: the face's em in this context's EM units, seen G device px
   *  (glyphs.ts sharpGlyph, strokeGlyph). */
  sdf(txt: string, G: number, paint: Paint, x: number, y: number, font = this._font, k = 1) {
    if (G >= SDF_MAX) return false;
    // (a face still loading: drawn from a bitmap kept for this frame only, never a field of its stand-in — glyphs.ts)
    if (standIn(font, txt)) return false;
    const e = sdfGlyph(font, txt, sdfTier(G));
    if (!e) return true; // (a pass ahead past its budget: made by its next slice)
    const s = e.s * k,
      dw = e.width * s,
      dh = e.height * s;
    this.out.sdfQuad(e, paint, x - dw / 2, y - dh / 2, dw, dh, y, this.m, this.globalAlpha, (G / EM) * e.s);
    return true;
  }
  /** Text (a harmony): from its distance field (its sharp bitmap past SDF_MAX), as the glyphs are — at the size it is seen. */
  fillText(txt: string, x: number, y: number) {
    const px = +(this._font.match(/([\d.]+)px/)?.[1] ?? EM),
      k = px / EM,
      font = this._font.replace(/[\d.]+px/, `${EM}px`);
    const G = px * Math.sqrt(Math.abs(this.m[0] * this.m[3] - this.m[1] * this.m[2]));
    if (G < 0.5) return;
    if (this.sdf(txt, G, typeof this._fill === 'string' ? this._fill : '#fff', x, y, font, k)) return;
    const e = sharpBm(font, txt, G, typeof this._fill === 'string' ? this._fill : '#fff'),
      s = e.s * k;
    this.out.quad(
      e.bm as Src,
      0,
      0,
      e.w,
      e.h,
      x - (e.w / 2) * s,
      y - (e.h / 2) * s,
      e.w * s,
      e.h * s,
      this.m,
      this.globalAlpha,
    );
  }
}

/* ---------- the GPU side ---------- */
/** (a bitmap is uploaded through a 2D canvas: for an ImageBitmap WebGL ignores how it is asked to premultiply, and
 *  leaves it to how the bitmap was made — a canvas is uploaded as asked) */
const UP = makeCanvas(16, 16) as HTMLCanvasElement,
  upg = UP.getContext('2d', { willReadFrequently: true })!; // (in memory: uploaded without a read back from the graphics card)
// (uploaded as a w × h rectangle from its top left corner: WebGL2's sized texSubImage2D)
function viaCanvas(src: Src): TexImageSource {
  if (!(typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap)) return src as TexImageSource;
  if (UP.width < src.width || UP.height < src.height) {
    UP.width = Math.max(UP.width, src.width);
    UP.height = Math.max(UP.height, src.height);
  }
  upg.setTransform(1, 0, 0, 1, 0, 0);
  upg.globalCompositeOperation = 'copy';
  upg.drawImage(src, 0, 0);
  upg.globalCompositeOperation = 'source-over';
  return UP;
}
const VS = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec4 m0;      // a, b, c, d
layout(location=2) in vec4 m1;      // e, f, alpha, the glyph's centre y (a distance field's gradient)
layout(location=3) in vec4 rect;    // dx, dy, dw, dh
layout(location=4) in vec4 uv;      // u0, v0, u1, v1
layout(location=5) in vec4 cA;      // a distance field's colours (premultiplied): the fill or the gradient's top, middle,
layout(location=6) in vec4 cB;      // bottom
layout(location=7) in vec4 cC;
layout(location=8) in vec4 sdf;     // kind (0 an image, 1 a filled glyph, 2 one lit by its gradient, 3 its outline),
                                    // field px either side of the edge, device px per field px, the outline's width
uniform vec2 size;
uniform float rowDirection;
out vec2 vUv; out float vA; out float vT; flat out vec4 vC0; flat out vec4 vC1; flat out vec4 vC2; flat out vec4 vS;
void main() {
  vec2 p = rect.xy + corner * rect.zw;
  vec2 q = vec2(m0.x * p.x + m0.z * p.y + m1.x, m0.y * p.x + m0.w * p.y + m1.y);
  gl_Position = vec4(q.x / size.x * 2.0 - 1.0, (1.0 - q.y / size.y * 2.0) * rowDirection, 0.0, 1.0);
  vUv = mix(uv.xy, uv.zw, corner); vA = m1.z;
  // (the lit gradient: top at -0.55 em, middle at 55 % of the way, bottom at 0.6 em — as the canvas draws it)
  vT = (p.y - m1.w + 0.55 * ${EM}.0) / (1.15 * ${EM}.0);
  vC0 = cA; vC1 = cB; vC2 = cC; vS = sdf;
}`;
const FS = `#version 300 es
precision highp float;
uniform sampler2D tex; in vec2 vUv; in float vA; in float vT; flat in vec4 vC0; flat in vec4 vC1; flat in vec4 vC2; flat in vec4 vS; out vec4 o;
void main() {
  vec4 t = texture(tex, vUv);
  if (vS.x < 0.5) { o = t * vA; return; }
  if (vS.x > 3.5) { o = t * vC0 * vA; return; }
  // the distance to the edge in field px, positive inside, then in device px by how fast it changes from one pixel to the
  // next on screen — whatever the glyph's transform does to it (its lean in depth, the frame's shear, a squash): a pixel's
  // coverage is its share of a ramp exactly one device pixel wide across the edge. (A scale worked out on the CPU from
  // the glyph's size missed those, and the ramp came out too sharp — jagged — or too soft.)
  float df = (t.a * 255.0 - 128.0) / 127.0 * vS.y;
  float w = length(vec2(dFdx(df), dFdy(df)));
  // (where the field does not change across the pixel — far inside or out, or between two equal texels — the CPU's scale)
  // (the ramp 1.3 px wide, not 1: what a glyph bitmap drawn a touch smaller than it was made shows — the canvas's own look,
  // which a 1 px ramp edged too sharply on a slant; measured against the canvas, 1.3 is the closest)
  float d = df / max(w, 0.25 / vS.z) / 1.3;
  float cov = vS.x > 2.5 ? clamp(d + vS.w + 0.5, 0.0, 1.0) - clamp(d + 0.5, 0.0, 1.0) : clamp(d + 0.5, 0.0, 1.0);
  float u = clamp(vT, 0.0, 1.0);
  vec4 c = vS.x > 1.5 && vS.x < 2.5 ? (u < 0.55 ? mix(vC0, vC1, u / 0.55) : mix(vC1, vC2, (u - 0.55) / 0.45)) : vC0;
  o = c * (cov * vA);
}`;
const F = 32; // floats per quad

/** The lyric program, its compiling and linking asked for. With KHR_parallel_shader_compile the driver does it off the
 *  page, and asking its status before it is done waits for it: 210 ms in the effect lyrics' first frame, the first time
 *  they opened (4.0.0). So it is started in a quiet moment (warmGpuQuads) and its status asked only once it is done. */
interface Compiling {
  gl: WebGL2RenderingContext;
  generation: number;
  program: WebGLProgram;
  vertex: WebGLShader;
  fragment: WebGLShader;
  /** the extension's COMPLETION_STATUS_KHR; null without it (then the status is asked at once) */
  done: number | null;
}
function startProgram(gl: WebGL2RenderingContext, generation: number): Compiling {
  const ext = gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const program = gl.createProgram()!,
    vertex = sh(gl.VERTEX_SHADER, VS),
    fragment = sh(gl.FRAGMENT_SHADER, FS);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  return { gl, generation, program, vertex, fragment, done: ext ? ext.COMPLETION_STATUS_KHR : null };
}
/** The program linked, or the reason it is not (asked once it is done; before then this waits for the driver). */
function finishProgram(c: Compiling): WebGLProgram {
  const { gl, program, vertex, fragment } = c;
  const fail = !gl.getProgramParameter(program, gl.LINK_STATUS)
    ? gl.getShaderInfoLog(vertex) || gl.getShaderInfoLog(fragment) || gl.getProgramInfoLog(program) || 'link'
    : '';
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (fail) {
    gl.deleteProgram(program);
    throw new Error(fail);
  }
  return program;
}
let compiling: Compiling | null = null;

export class GpuLyrics {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly ctx: Ctx;
  private gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private buf: WebGLBuffer;
  private vao: WebGLVertexArrayObject | null;
  private uSize: WebGLUniformLocation;
  private uRows: WebGLUniformLocation;
  private drawingTarget: WebGLFramebuffer | null = null;
  private data = new Float32Array(F * 1024);
  private n = 0;
  private tex: WebGLTexture | null = null;
  private slots = new WeakMap<object, Slot>();
  private pages: Page[] = [];
  private own: WebGLTexture[] = [];
  private ownSize = new Map<WebGLTexture, number>();
  private ownBytes = 0;
  private bigOf = new Map<WebGLTexture, object[]>();
  private dry = false;
  private readonly device = webglDevice();
  readonly generation = this.device?.generation;
  w = 0;
  h = 0;
  /** the live layers drawn so far (a look ahead counts as the layer before it: it never empties a page that one used) */ private frameNo = 0;
  private fbo: WebGLFramebuffer | null = null;
  /** quads drawn and bitmaps uploaded in the last frame (for the profiler) */ stats = {
    quads: 0,
    uploads: 0,
    draws: 0,
    skipped: 0,
  };
  private constructor(canvas: HTMLCanvasElement | OffscreenCanvas, gl: WebGL2RenderingContext, p: WebGLProgram) {
    this.canvas = canvas;
    this.gl = gl;
    this.ctx = new Rec(this) as unknown as Ctx;
    this.prog = p;
    this.uSize = gl.getUniformLocation(p, 'size')!;
    this.uRows = gl.getUniformLocation(p, 'rowDirection')!;
    const vao = gl.createVertexArray();
    this.vao = vao;
    gl.bindVertexArray(vao);
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    for (let i = 0; i < 8; i++) {
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, F * 4, i * 16);
      gl.vertexAttribDivisor(1 + i, 1);
    }
    gl.useProgram(p);
    gl.uniform1i(gl.getUniformLocation(p, 'tex'), 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }
  static create(): GpuLyrics | null {
    try {
      const device = webglDevice();
      if (!device || device.lost) return null;
      // (the program started in a quiet moment, if it was: done or not, it is taken now — a frame needs it)
      const c =
        compiling && compiling.gl === device.gl && compiling.generation === device.generation
          ? compiling
          : startProgram(device.gl, device.generation);
      compiling = null;
      return new GpuLyrics(device.canvas, device.gl, finishProgram(c));
    } catch (e) {
      console.warn('GPU lyrics unavailable', e);
      return null;
    }
  }
  alive() {
    return this.device && !this.device.lost && this.generation === this.device.generation && !this.gl.isContextLost();
  }
  /** Start a layer of w × h device pixels (dry: make and upload what it needs, draw nothing — a look ahead). */
  begin(w: number, h: number, dry = false, target: { fbo: WebGLFramebuffer; w: number; h: number } | null = null) {
    const gl = this.gl;
    this.drawingTarget = target?.fbo ?? null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.drawingTarget);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.dry = dry;
    this.n = 0;
    if (!dry) {
      this.frameNo++;
      this.trim();
    }
    this.stats = { quads: 0, uploads: 0, draws: 0, skipped: 0 };
    if (!dry) {
      const y = target ? 0 : fitWebglSurface(this.canvas, w, h);
      gl.viewport(0, y, w, h);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, y, target?.w ?? w, target?.h ?? h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (target) gl.scissor(0, y, w, h);
      gl.useProgram(this.prog);
      gl.uniform2f(this.uSize, w, h);
      gl.uniform1f(this.uRows, target ? -1 : 1);
      this.w = w;
      this.h = h;
    }
    setAllBitmap(true);
    const r = this.ctx as unknown as Rec;
    r.setTransform(1, 0, 0, 1, 0, 0);
    r.globalAlpha = 1;
  }
  /** The finished layer: its top left w × h (to be drawn over the frame at its origin, 1:1). */
  end() {
    this.flush();
    setAllBitmap(false);
    return this.canvas;
  }
  private slot(src: Src): Slot | null {
    let s = this.slots.get(src);
    if (s) {
      // Dedicated textures hold Sonnet's largest rasters. Keep a frequently reused one hot.
      if (!s.page) {
        const at = this.own.indexOf(s.tex);
        if (at >= 0 && at !== this.own.length - 1) {
          this.own.splice(at, 1);
          this.own.push(s.tex);
        }
      }
      return s;
    }
    const gl = this.gl,
      w = src.width,
      h = src.height;
    if (!w || !h) return null;
    this.stats.uploads++;
    if (w + GUT * 2 > PAGE || h + GUT * 2 > PAGE || w * h > ATLAS_AREA) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      this.params();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.upload(src, 0, 0);
      this.own.push(tex);
      this.ownSize.set(tex, w * h * 4);
      this.ownBytes += w * h * 4;
      while (this.own.length > 1 && (this.ownBytes > OWN_MAX || this.own.length > 48)) {
        this.flush();
        const old = this.own.shift()!;
        this.ownBytes -= this.ownSize.get(old) ?? 0;
        this.ownSize.delete(old);
        for (const k of this.bigOf.get(old) ?? []) this.slots.delete(k);
        this.bigOf.delete(old);
        if (this.tex === old) this.tex = null;
        gl.deleteTexture(old);
      } // (the oldest big one goes — what is waiting to be drawn with it first: it is made again if it is seen again)
      s = { tex, u0: 0, v0: 0, u1: 1, v1: 1, page: null };
      this.slots.set(src, s);
      this.bigOf.set(tex, [src]);
      return s;
    }
    let at = this.place(w + GUT * 2, h + GUT * 2);
    // (all pages full: the page drawn from longest ago is emptied and filled again — its texture kept, nothing made anew;
    // never one this layer is drawing from: then the glyph waits for the next frame. Emptying every page at once and
    // refilling them made a close-up zooming along a long word allocate and upload the whole atlas every frame.)
    if (!at) {
      const old = this.pages.filter((p) => p.used !== this.frameNo).sort((a, b) => a.used - b.used)[0];
      if (!old) {
        at = this.place(w + GUT * 2, h + GUT * 2, HARD_PAGES);
        if (!at) {
          this.stats.skipped++;
          return null;
        }
      } else {
        this.flush();
        for (const k of old.srcs) this.slots.delete(k);
        old.srcs = [];
        old.shelves = [];
        old.top = 0;
        if (this.tex === old.tex) this.tex = null;
        // (emptied for real: a glyph is uploaded over its own rectangle only, and what was round it before showed through
        // its gutter as stray lines)
        const fb = (this.fbo ||= gl.createFramebuffer()!);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, old.tex, 0);
        const sc = gl.isEnabled(gl.SCISSOR_TEST);
        gl.disable(gl.SCISSOR_TEST);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (sc) gl.enable(gl.SCISSOR_TEST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.drawingTarget);
        at = this.place(w + GUT * 2, h + GUT * 2);
        if (!at) return null;
      }
    }
    const [pg, x, y] = at;
    gl.bindTexture(gl.TEXTURE_2D, pg.tex);
    this.upload(src, x + GUT, y + GUT);
    s = {
      tex: pg.tex,
      u0: (x + GUT) / PAGE,
      v0: (y + GUT) / PAGE,
      u1: (x + GUT + w) / PAGE,
      v1: (y + GUT + h) / PAGE,
      page: pg,
    };
    this.slots.set(src, s);
    pg.srcs.push(src);
    return s;
  }
  /** Into the bound texture at (x, y): a bitmap (premultiplied, through a 2D canvas when it is an ImageBitmap) or a
   *  distance field (its bytes as they are). */
  private upload(src: Src, x: number, y: number) {
    const gl = this.gl;
    if (isSdf(src)) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, src.width, src.height, gl.RGBA, gl.UNSIGNED_BYTE, src.sdf);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      return;
    }
    const c = viaCanvas(src);
    if (c === UP) gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, src.width, src.height, gl.RGBA, gl.UNSIGNED_BYTE, UP);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, c);
  }
  private params() {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  /** The pages beyond the usual number, unused for a couple of seconds of layers: let go. */
  private trim() {
    if (this.pages.length <= MAX_PAGES || this.frameNo % 30) return;
    const gl = this.gl;
    for (let i = this.pages.length - 1; i >= 0 && this.pages.length > MAX_PAGES; i--) {
      const pg = this.pages[i];
      if (this.frameNo - pg.used < 120) continue;
      for (const k of pg.srcs) this.slots.delete(k);
      if (this.tex === pg.tex) this.tex = null;
      gl.deleteTexture(pg.tex);
      this.pages.splice(i, 1);
    }
  }
  private place(w: number, h: number, cap = MAX_PAGES): [Page, number, number] | null {
    for (const pg of this.pages) {
      for (const sh of pg.shelves)
        if (h <= sh.h && sh.h <= h * 1.5 + 8 && sh.x + w <= PAGE) {
          const x = sh.x;
          sh.x += w;
          return [pg, x, sh.y];
        }
      if (pg.top + h <= PAGE) {
        const sh = { y: pg.top, h, x: w };
        pg.shelves.push(sh);
        pg.top += h;
        return [pg, 0, sh.y];
      }
    }
    if (this.pages.length >= cap) return null;
    const gl = this.gl,
      tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this.params();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, PAGE, PAGE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const pg: Page = { tex, shelves: [{ y: 0, h, x: w }], top: h, srcs: [], used: this.frameNo };
    this.pages.push(pg);
    return [pg, 0, 0];
  }
  /** (true when a quad was added: it is then the last in the buffer — a flush on the way may have emptied it before) */
  quad(
    src: Src,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
    m: M,
    alpha: number,
    tint?: number,
  ): boolean {
    if (alpha <= 0.002 || !dw || !dh) return false;
    const s = this.slot(src);
    if (!s) return false;
    if (s.page) s.page.used = this.frameNo;
    if (this.dry) return false;
    // (the quads waiting are drawn with their own texture, bound as they are drawn: an upload meanwhile binds another)
    if (this.tex !== s.tex) {
      this.flush();
      this.tex = s.tex;
    }
    if ((this.n + 1) * F > this.data.length) {
      if (this.n >= 16384) this.flush();
      else {
        const d = new Float32Array(this.data.length * 2);
        d.set(this.data);
        this.data = d;
      }
    }
    const W = src.width,
      H = src.height,
      du = s.u1 - s.u0,
      dv = s.v1 - s.v0,
      o = this.n * F,
      d = this.data;
    d[o] = m[0];
    d[o + 1] = m[1];
    d[o + 2] = m[2];
    d[o + 3] = m[3];
    d[o + 4] = m[4];
    d[o + 5] = m[5];
    d[o + 6] = Math.min(1, alpha);
    d[o + 7] = 0;
    d[o + 8] = dx;
    d[o + 9] = dy;
    d[o + 10] = dw;
    d[o + 11] = dh;
    d[o + 12] = s.u0 + (sx / W) * du;
    d[o + 13] = s.v0 + (sy / H) * dv;
    d[o + 14] = s.u0 + ((sx + sw) / W) * du;
    d[o + 15] = s.v0 + ((sy + sh) / H) * dv;
    if (tint !== undefined) {
      d[o + 16] = ((tint >> 16) & 255) / 255;
      d[o + 17] = ((tint >> 8) & 255) / 255;
      d[o + 18] = (tint & 255) / 255;
      d[o + 19] = 1;
    }
    d[o + 28] = tint === undefined ? 0 : 4;
    this.n++;
    this.stats.quads++;
    return true;
  }
  /** A glyph from its distance field: filled (a colour or the lit gradient) or its outline. cy: its centre's y (EM
   *  units), for the gradient; k: device px per field px. */
  sdfQuad(
    e: Sdf,
    paint: Paint,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
    cy: number,
    m: M,
    alpha: number,
    k: number,
  ) {
    if (!this.quad(e, 0, 0, e.width, e.height, dx, dy, dw, dh, m, alpha)) return;
    const o = (this.n - 1) * F,
      d = this.data;
    d[o + 7] = cy;
    const set = (i: number, c: [number, number, number, number]) => {
      d[o + i] = c[0];
      d[o + i + 1] = c[1];
      d[o + i + 2] = c[2];
      d[o + i + 3] = c[3];
    };
    if (typeof paint === 'string') {
      set(16, premul(paint));
      d[o + 28] = 1;
      d[o + 31] = 0;
    } else if (Array.isArray(paint)) {
      set(16, premul(paint[0]));
      set(20, premul(paint[1]));
      set(24, premul(paint[2]));
      d[o + 28] = 2;
      d[o + 31] = 0;
    } else {
      set(16, premul(paint.stroke));
      d[o + 28] = 3;
      d[o + 31] = Math.max(0.6, ((paint.w * k) / e.s) * 0.6);
    } // (as sharpBm traces it: 0.6 of its width in EM units, in device px)
    d[o + 29] = SDF_SPREAD;
    d[o + 30] = k;
  }
  private flush() {
    if (!this.n || this.dry) {
      this.n = 0;
      return;
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, this.n * F), gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n);
    this.n = 0;
    this.stats.draws++;
  }
}

let active: GpuLyrics | null = null;
let activeGeneration: number | undefined;
/** Make the lyric layer's GPU context and program ahead of the effect lyrics' first frame, the program compiled off
 *  the page where the driver can (KHR_parallel_shader_compile): resolves once gpuQuads() is quick, or at once when
 *  there is no GPU lyric layer to make. */
export async function warmGpuQuads(): Promise<void> {
  const device = webglDevice();
  if (!device || device.lost || device.gl.isContextLost()) return;
  if (activeGeneration === device.generation && active) return;
  if (!compiling || compiling.gl !== device.gl || compiling.generation !== device.generation)
    compiling = startProgram(device.gl, device.generation);
  const c = compiling;
  if (c.done != null) {
    // (polled between frames until the driver is done: asking its status never waits then)
    for (let i = 0; i < 300 && compiling === c && !device.gl.getProgramParameter(c.program, c.done); i++)
      await new Promise((r) => setTimeout(r, 16));
  }
  if (compiling === c) gpuQuads();
}
export function gpuQuads(): GpuLyrics | null {
  const device = webglDevice();
  if (!device || device.lost || device.gl.isContextLost()) return null;
  if (activeGeneration !== device.generation) {
    active = GpuLyrics.create();
    activeGeneration = device.generation;
  }
  return active;
}
