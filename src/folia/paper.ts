// Folia's backgrounds draw with Paper shaders (@paper-design/shaders, Apache-2.0): the same fragment programs and the
// same vertex program that its ShaderMount (what Folia's React components wrap) runs, set up the same way — its sizing
// uniforms, its resolution and pixel ratio, its textures and their aspect ratios — but on Cadenza's one WebGL2 device,
// into a surface of the frame compositor (core/compositor.ts), at the song's time. No element, observer or context of
// its own: the backgrounds put the surfaces together with the compositor (folia/backgrounds.ts).
import {
  ShaderFitOptions,
  defaultObjectSizing,
  defaultPatternSizing,
  getShaderColorFromString,
  getShaderNoiseTexture,
} from '@paper-design/shaders';
import { compositor, type Surface } from '../core/compositor';
import { paperVertexShader } from './shim/paper-vertex';

type Sizing = typeof defaultObjectSizing;
/** The sizing uniforms of a shader component: its own defaults (object or pattern sizing, its preset's overrides),
 *  then what the caller sets. */
export function sizing(base: 'object' | 'pattern', over: Partial<Sizing> = {}) {
  const s = { ...(base === 'object' ? defaultObjectSizing : defaultPatternSizing), ...over } as Sizing;
  return {
    u_fit: ShaderFitOptions[s.fit as keyof typeof ShaderFitOptions],
    u_scale: s.scale,
    u_rotation: s.rotation,
    u_offsetX: s.offsetX,
    u_offsetY: s.offsetY,
    u_originX: s.originX,
    u_originY: s.originY,
    u_worldWidth: s.worldWidth,
    u_worldHeight: s.worldHeight,
  };
}
export const color = (hex: string) => getShaderColorFromString(hex);

type Uniforms = Record<string, unknown>;
/** the pixels a shader draws at most when its caller sets no limit (Folia's mounts: 1920 × 1080) */
const MAX_PIXELS = 1920 * 1080;

/** The size ShaderMount gives its canvas for a box of `w` × `h` CSS px (handleResize, its CSS-pixel branch, minimum
 *  pixel ratio 1 as Folia mounts it): device pixels, at most `maxPixels`; and the pixels per CSS px. */
export function paperSize(w: number, h: number, dpr: number, maxPixels: number) {
  const scale = Math.max(dpr, 1);
  const tw = Math.round(w) * scale,
    th = Math.round(h) * scale;
  const k = Math.min(1, Math.sqrt(maxPixels) / Math.sqrt(tw * th));
  const pw = Math.max(1, Math.round(tw * k)),
    ph = Math.max(1, Math.round(th * k));
  return { w: pw, h: ph, ratio: pw / Math.max(1, Math.round(w)) };
}

interface Program {
  prog: WebGLProgram;
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  at: Map<string, WebGLUniformLocation | null>;
  /** what each uniform was last set to (as ShaderMount caches it), and each texture with its unit */
  cache: Map<string, unknown>;
  textures: Map<string, { tex: WebGLTexture; unit: number }>;
}

/** One Paper shader drawn when asked, into a surface of its own on the shared device. */
export class PaperLayer {
  private program: Program | null = null;
  private key = '';
  private out: Surface | null = null;
  private generation: unknown = null;
  failed = false;

  /** Draws `frag` with `uniforms` at `frameMs` (the shader's own time) for a box of `w`×`h` CSS px: the surface (valid
   *  until this layer draws again), or null. */
  draw(
    frag: string,
    uniforms: Uniforms,
    o: { w: number; h: number; frameMs: number; mipmaps?: string[]; maxPixels?: number },
  ): Surface | null {
    if (this.failed) return null;
    const c = compositor();
    if (!c) return null;
    const gl = c.device;
    try {
      // (a new compositor is a new device after a loss: what was made on the old one is gone with it)
      if (this.generation !== c) {
        this.generation = c;
        this.program = null;
        this.out = null;
      }
      const key = frag + '\u0000' + (o.mipmaps || []).join();
      if (!this.program || key !== this.key) {
        this.drop(gl);
        this.program = build(gl, frag);
        this.key = key;
      }
      const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
      const size = paperSize(o.w, o.h, dpr, o.maxPixels ?? MAX_PIXELS);
      if (!this.out || this.out.w !== size.w || this.out.h !== size.h) {
        if (this.out) c.release(this.out);
        this.out = c.surface(size.w, size.h);
      }
      const P = this.program;
      gl.useProgram(P.prog);
      setUniforms(gl, P, uniforms, o.mipmaps ?? []);
      gl.uniform1f(loc(gl, P, 'u_time'), o.frameMs * 1e-3);
      gl.uniform2f(loc(gl, P, 'u_resolution'), size.w, size.h);
      gl.uniform1f(loc(gl, P, 'u_pixelRatio'), size.ratio);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.out.fbo);
      gl.viewport(0, 0, size.w, size.h);
      gl.disable(gl.BLEND);
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindVertexArray(P.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return this.out;
    } catch (e) {
      console.warn('[paper] shader failed', e);
      this.failed = true;
      this.dispose();
      return null;
    }
  }
  private drop(gl: WebGL2RenderingContext) {
    const P = this.program;
    if (!P) return;
    for (const t of P.textures.values()) gl.deleteTexture(t.tex);
    gl.deleteProgram(P.prog);
    gl.deleteVertexArray(P.vao);
    gl.deleteBuffer(P.buffer);
    this.program = null;
  }
  dispose() {
    const c = compositor();
    if (c && this.generation === c) {
      this.drop(c.device);
      if (this.out) c.release(this.out);
    }
    this.program = null;
    this.out = null;
    this.key = '';
  }
}

function loc(gl: WebGL2RenderingContext, P: Program, name: string) {
  if (!P.at.has(name)) P.at.set(name, gl.getUniformLocation(P.prog, name));
  return P.at.get(name)!;
}

/** The program as ShaderMount builds it: its vertex program (precision raised as it does where the fragment program
 *  asks for highp), a full-screen pair of triangles at location 0. */
function build(gl: WebGL2RenderingContext, frag: string): Program {
  let vert = paperVertexShader;
  // (where medium precision is short of a float's 23 bits, as on most phones, both programs are raised to high)
  const medium = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.MEDIUM_FLOAT);
  if (medium && medium.precision < 23) {
    vert = vert.replace(/precision\s+(lowp|mediump)\s+float;/g, 'precision highp float;');
    frag = frag
      .replace(/precision\s+(lowp|mediump)\s+float/g, 'precision highp float')
      .replace(/\b(uniform|varying|attribute)\s+(lowp|mediump)\s+(\w+)/g, '$1 highp $3');
  }
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  };
  const prog = gl.createProgram()!;
  const vs = shader(gl.VERTEX_SHADER, vert),
    fs = shader(gl.FRAGMENT_SHADER, frag);
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'program');
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  const buffer = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return { prog, vao, buffer, at: new Map(), cache: new Map(), textures: new Map() };
}

const same = (a: unknown, b: unknown): boolean =>
  a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i])));

/** ShaderMount's setUniformValues: numbers, booleans, vectors and matrices by their length, arrays of vectors flattened,
 *  pictures as textures (with `<name>AspectRatio`, mipmapped where asked); a value set before is not set again. The
 *  texture units are the program's own (0, 1, … in the order its pictures first come): every unit is bound again each
 *  draw, as other passes on the device bind theirs between. */
function setUniforms(gl: WebGL2RenderingContext, P: Program, uniforms: Uniforms, mipmaps: string[]) {
  for (const [key, value] of Object.entries(uniforms)) {
    const isPicture = typeof HTMLImageElement !== 'undefined' && value instanceof HTMLImageElement;
    const cacheValue = isPicture ? `${value.src.slice(0, 200)}|${value.naturalWidth}x${value.naturalHeight}` : value;
    const at = loc(gl, P, key);
    if (isPicture) {
      if (!same(P.cache.get(key), cacheValue)) {
        P.cache.set(key, cacheValue);
        upload(gl, P, key, value, mipmaps.includes(key));
      }
      continue;
    }
    if (same(P.cache.get(key), cacheValue)) continue;
    P.cache.set(key, cacheValue);
    if (!at) continue;
    if (Array.isArray(value)) {
      const nested = value[0] !== undefined && Array.isArray(value[0]);
      const flat = (nested ? (value as number[][]).flat() : value) as number[];
      const n = nested ? (value[0] as number[]).length : flat.length;
      if (n === 2) gl.uniform2fv(at, flat);
      else if (n === 3) gl.uniform3fv(at, flat);
      else if (n === 4) gl.uniform4fv(at, flat);
      else if (n === 9) gl.uniformMatrix3fv(at, false, flat);
      else if (n === 16) gl.uniformMatrix4fv(at, false, flat);
    } else if (typeof value === 'number') gl.uniform1f(at, value);
    else if (typeof value === 'boolean') gl.uniform1i(at, value ? 1 : 0);
  }
  for (const t of P.textures.values()) {
    gl.activeTexture(gl.TEXTURE0 + t.unit);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
  }
  gl.activeTexture(gl.TEXTURE0);
}

/** A picture as ShaderMount uploads one: straight alpha, top row first, clamped, linear (mipmapped where asked). */
function upload(gl: WebGL2RenderingContext, P: Program, name: string, image: HTMLImageElement, mip: boolean) {
  const old = P.textures.get(name);
  if (old) gl.deleteTexture(old.tex);
  const unit = old?.unit ?? P.textures.size;
  const tex = gl.createTexture()!;
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  // (the device's other passes upload premultiplied; a Paper context uploads as WebGL does by default)
  const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL),
    flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
  if (mip) {
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }
  P.textures.set(name, { tex, unit });
  const at = loc(gl, P, name);
  if (at) gl.uniform1i(at, unit);
  const ratio = loc(gl, P, name + 'AspectRatio');
  if (ratio) gl.uniform1f(ratio, image.naturalWidth / image.naturalHeight);
}

/** A picture as the image shaders take it (a loaded <img>), made once per key; null until it has loaded. */
const images = new Map<string, HTMLImageElement | null>();
export function imageOf(
  src: CanvasImageSource & { width: number; height: number },
  key: string,
): HTMLImageElement | null {
  if (images.has(key)) return images.get(key)!;
  if (src instanceof HTMLImageElement && src.complete && src.naturalWidth > 0) {
    images.set(key, src);
    return src;
  }
  images.set(key, null);
  try {
    const k = Math.min(1, 1024 / Math.max(src.width, src.height, 1));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * k));
    c.height = Math.max(1, Math.round(src.height * k));
    c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
    const img = new Image();
    img.onload = () => images.set(key, img);
    img.src = c.toDataURL('image/jpeg', 0.92);
  } catch {
    /* a picture that cannot be read: no image shader for it */
  }
  if (images.size > 8) images.delete(images.keys().next().value as string);
  return null;
}

let noise: HTMLImageElement | null | undefined;
/** Paper's noise texture (the paper shader's fibres), once it has loaded. */
export function noiseTexture(): HTMLImageElement | null {
  if (noise === undefined) {
    const img = getShaderNoiseTexture() as HTMLImageElement | undefined;
    noise = null;
    if (img) {
      if (img.complete) noise = img;
      else img.onload = () => (noise = img);
    }
  }
  return noise;
}
