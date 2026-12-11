// Folia's backgrounds (通用, 隱現, 空, 莫奈, 漫遊) drawn onto Cadenza's canvas. Upstream they are React layers over the
// visualizer; here each is a function of the frame: the same shaders and pictures, timed by the song (a pause holds
// them), fed by Cadenza's rhythm analysis for the bands, and coloured only by Cadenza's own look — its colours and the
// cover's — never by Folia's generated themes. The parts that are plain computation are vendored (see upstream.json);
// what upstream does with CSS and React (layers, blend modes, keyframe loops, springs) is done here the same way.
import {
  meshGradientFragmentShader,
  ditheringFragmentShader,
  imageDitheringFragmentShader,
  flutedGlassFragmentShader,
  paperTextureFragmentShader,
  halftoneDotsFragmentShader,
  lensDistortionFragmentShader,
  DitheringShapes,
  DitheringTypes,
  GlassDistortionShapes,
  GlassGridShapes,
  HalftoneDotsGrids,
  HalftoneDotsTypes,
} from '@paper-design/shaders';
import { PaperLayer, sizing, color, imageOf, noiseTexture } from './paper';
import { compositor, type Layer, type Surface, type Filter } from '../core/compositor';
import {
  resolveLatentBroadbandEnergy,
  resolveLatentOnsetPulse,
  resolveLatentAudioSpeedTarget,
  resolveLatentShaderSpeed,
  resolveLatentShaderColors,
  MAX_SHADER_PIXELS,
} from './vendor/components/visualizer/backgrounds/latent/LatentBackground';
import {
  PARTICLE_COUNT,
  VERTEX_SHADER,
  FRAGMENT_SHADER,
} from './vendor/components/visualizer/backgrounds/sora/SoraBackground';
import {
  bakeBlurredCover,
  drawCover,
  COVER_CANVAS_WIDTH,
} from './vendor/components/visualizer/backgrounds/common/FluidBackground';
import {
  getShapeScaleKey,
  type BackgroundShape,
  type BackgroundParticle,
} from './vendor/components/visualizer/backgrounds/common/GeometricBackground';
import { buildMonetDriftTrack } from './vendor/components/visualizer/backgrounds/monet/monetBackgroundDrift';
import {
  NOMAND_PAPER_TEXTURE_SHAPE,
  NOMAND_LENS_SHAPE,
  getPaperTextureOverscan,
  getLensDistortionOverscan,
  resolveDaylightInversion,
  resolveHalftoneInversion,
} from './vendor/components/visualizer/backgrounds/nomand/nomandShaderAdjustments';
import {
  paintMonetBackground,
  MONET_BACKGROUND_WIDTH,
  MONET_BACKGROUND_HEIGHT,
} from './vendor/components/visualizer/monet/monetBackgroundPaint';
import { colorWithAlpha } from './vendor/utils/colorMix';
import type { MonetBackgroundRequest } from './monetWorker';
import {
  DEFAULT_LATENT_BACKGROUND_TUNING,
  DEFAULT_MONET_BACKGROUND_TUNING,
  DEFAULT_NOMAND_BACKGROUND_TUNING,
  type LatentBackgroundTuning,
  type MonetBackgroundTuning,
  type NomandBackgroundTuning,
} from './vendor/types';
import type { Theme } from './vendor/types';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Pic = CanvasImageSource & { width: number; height: number };
export type Bands = { bass: number; lowMid: number; mid: number; vocal: number; treble: number; power: number };

/** What a background draws from, one frame. */
export interface BgFrame {
  /** song time and the time since the last frame (s) */ t: number;
  dt: number;
  /** the area to cover (frame units) and device pixels per unit */ x: number;
  y: number;
  w: number;
  h: number;
  px: number;
  playing: boolean;
  /** reduced motion or a still picture: nothing moves on its own */ still: boolean;
  /** Cadenza's look as Folia's four colours */ theme: Pick<
    Theme,
    'backgroundColor' | 'primaryColor' | 'accentColor' | 'secondaryColor'
  >;
  /** a light look (Folia's daylight) */ daylight: boolean;
  cover: Pic | null;
  coverKey: string;
  /** the cover's colours as Cadenza reads them (the now-playing page's ambient field) */ coverColors: string[];
  bands: Bands;
  seed: number;
}
type P = Record<string, number | string | boolean>;
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const str = <T extends string>(v: unknown, d: T) => (typeof v === 'string' ? (v as T) : d);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** framer-motion's 'easeTowards' per frame at 60 fps, made frame-rate independent */
const ease = (cur: number, to: number, k: number, dt: number) => cur + (to - cur) * (1 - Math.pow(1 - k, dt * 60));

/** A scratch canvas at device pixels. */
function scratch(slot: { c?: HTMLCanvasElement }, w: number, h: number) {
  const c = (slot.c ||= document.createElement('canvas'));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}
/** '#rrggbb' as a straight RGBA colour, 0..1 */
const rgba = (hex: string, a = 1): [number, number, number, number] => [
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255,
  a,
];
/** A full-area layer (upstream: an absolutely positioned box over the whole background) scaled by `s` about its middle
 *  (CSS `transform: scale(s)`), in a target `w` × `h`. */
const box = (source: Surface, w: number, h: number, s = 1, more: Partial<Layer> = {}): Layer => ({
  source,
  width: w * s,
  height: h * s,
  transform: [1, 0, 0, 1, (w - w * s) / 2, (h - h * s) / 2],
  ...more,
});
/** The background's layers put together on the GPU (core/compositor.ts), bottom first as upstream stacks them, and set
 *  into the frame in one copy. False without a GPU compositor. */
function composite(g: Ctx, f: BgFrame, layers: (w: number, h: number) => Layer[]): boolean {
  const c = compositor();
  if (!c) return false;
  const W = Math.max(1, Math.round(f.w * f.px)),
    H = Math.max(1, Math.round(f.h * f.px));
  const all = layers(W, H);
  // Only the part that shows on the canvas is put together: the frame's area carries a bleed for the backdrop camera's
  // widest turn and pull-back over the whole song, and most frames see its middle — a phone's playing page composed
  // 1413 × 1728 units to show 405 × 720 of them (measured 2026-12-11). The layers keep the whole area's geometry,
  // moved by the part's corner. (Not where a group's mask covers the whole area: a mask is not moved.)
  const part = shownPart(g, f, W, H);
  if (part && !all.some(masked)) {
    const [x0, y0, w, h] = part,
      canvas = c.present(
        c.compose(
          w,
          h,
          all.map((l) => moved(l, -x0, -y0)),
        ),
      );
    g.drawImage(canvas, 0, 0, w, h, f.x + x0 / f.px, f.y + y0 / f.px, w / f.px, h / f.px);
    return true;
  }
  const canvas = c.present(c.compose(W, H, all));
  g.drawImage(canvas, 0, 0, W, H, f.x, f.y, f.w, f.h);
  return true;
}
/** The part of the frame's area (`W` × `H` device pixels) the canvas shows through the context's transform, as
 *  [x, y, w, h] device pixels with a two-pixel margin for the edge's filtering; null when it is most of the area. */
function shownPart(g: Ctx, f: BgFrame, W: number, H: number): [number, number, number, number] | null {
  const cv = g.canvas;
  if (!cv) return null;
  const inv = g.getTransform().inverse();
  let ux0 = Infinity,
    uy0 = Infinity,
    ux1 = -Infinity,
    uy1 = -Infinity;
  for (const [x, y] of [
    [0, 0],
    [cv.width, 0],
    [0, cv.height],
    [cv.width, cv.height],
  ]) {
    const p = inv.transformPoint({ x, y });
    ux0 = Math.min(ux0, p.x);
    uy0 = Math.min(uy0, p.y);
    ux1 = Math.max(ux1, p.x);
    uy1 = Math.max(uy1, p.y);
  }
  if (![ux0, uy0, ux1, uy1].every(Number.isFinite)) return null;
  const x0 = Math.max(0, Math.floor((ux0 - f.x) * f.px) - 2),
    y0 = Math.max(0, Math.floor((uy0 - f.y) * f.px) - 2),
    x1 = Math.min(W, Math.ceil((ux1 - f.x) * f.px) + 2),
    y1 = Math.min(H, Math.ceil((uy1 - f.y) * f.px) + 2);
  if (x1 <= x0 || y1 <= y0) return null;
  // (hardly smaller: the whole, as it always was)
  return (x1 - x0) * (y1 - y0) < W * H * 0.85 ? [x0, y0, x1 - x0, y1 - y0] : null;
}
const masked = (l: Layer): boolean => 'layers' in l && (!!l.mask || l.layers.some(masked));
/** A layer moved by (dx, dy) device pixels: a placed one's transform shifted; a plain colour over the whole target
 *  stays over the whole (part of the) target. */
function moved(l: Layer, dx: number, dy: number): Layer {
  if ('layers' in l) return { ...l, layers: l.layers.map((x) => moved(x, dx, dy)) };
  if ('color' in l && l.width === undefined && l.height === undefined && !l.transform) return l;
  const t = l.transform ?? [1, 0, 0, 1, 0, 0];
  return { ...l, transform: [t[0], t[1], t[2], t[3], t[4] + dx, t[5] + dy] };
}
const fill = (g: Ctx, f: BgFrame, c: string, alpha = 1) => {
  g.save();
  g.globalAlpha = alpha;
  g.fillStyle = c;
  g.fillRect(f.x, f.y, f.w, f.h);
  g.restore();
};

/* ---------------- 通用 (common): theme colour, the cover's colours under it, drifting shapes and a vignette ---------------- */
function rand(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** GeometricBackground's layout, from the song's seed (upstream reads Math.random once per song). */
function geometry(seed: number) {
  const r = rand(seed * 2654435761);
  const types = ['circle', 'square', 'triangle', 'cross'] as const;
  let slots = 0;
  const shapes: BackgroundShape[] = Array.from({ length: 15 }, (_, id) => {
    const iconSlot = slots < 6 && r() > 0.7 ? r() : null;
    if (iconSlot !== null) slots += 1;
    return {
      id,
      type: types[Math.floor(r() * 4)],
      iconSlot,
      initialX: r() * 100,
      initialY: r() * 100,
      size: 40 + r() * 100,
      duration: iconSlot !== null ? 20 + r() * 20 : 30 + r() * 30,
      delay: r() * 5,
      opacity: 0.11 + r() * 0.08,
      reverse: r() > 0.5,
      filled: r() < 0.3,
      initialRotation: r() * 360,
    };
  });
  const particles: BackgroundParticle[] = Array.from({ length: 20 }, (_, id) => ({
    id,
    size: r() * 4 + 1,
    left: r() * 100,
    top: r() * 100,
    opacity: r() * 0.3,
    duration: 15 + r() * 20,
    delay: r() * 10,
  }));
  return { shapes, particles };
}
/** A CSS keyframe loop's progress at time t: its first frame through the delay (fill-mode backwards), then 0..1 loops. */
const loop = (t: number, dur: number, delay: number) => (t < delay ? 0 : ((t - delay) / dur) % 1);
const common = {
  seed: NaN,
  geo: null as ReturnType<typeof geometry> | null,
  /** the band springs (framer useSpring, stiffness 300, damping 30) */
  springs: {} as Record<string, { x: number; v: number }>,
  cover: { key: '', baked: null as HTMLCanvasElement | null, out: {} as { c?: HTMLCanvasElement }, colours: '' },
};
function spring(key: string, to: number, dt: number) {
  const s = (common.springs[key] ||= { x: to, v: 0 });
  // (sub-stepped: the spring is stiff)
  const n = Math.max(1, Math.ceil(dt / 0.004));
  for (let i = 0; i < n; i++) {
    const h = dt / n,
      a = 300 * (to - s.x) - 30 * s.v;
    s.v += a * h;
    s.x += s.v * h;
  }
  return s.x;
}
const bandScale = (v: number) => 0.95 + clamp((v - 10) / 190, 0, 1) * 0.5;
const CLIP = {
  triangle: [
    [0.5, 0],
    [0, 1],
    [1, 1],
  ],
  cross: [
    [0.2, 0],
    [0, 0.2],
    [0.3, 0.5],
    [0, 0.8],
    [0.2, 1],
    [0.5, 0.7],
    [0.8, 1],
    [1, 0.8],
    [0.7, 0.5],
    [1, 0.2],
    [0.8, 0],
    [0.5, 0.3],
  ],
};
export function drawCommon(g: Ctx, f: BgFrame, p: P) {
  const useCover = bool(p.cover, false) && !!f.cover;
  let coverPic: HTMLCanvasElement | null = null;
  if (useCover) {
    // FluidBackground: the theme ground at 0.8, the blurred cover (its overlay gradient baked in) over it
    const C = common.cover;
    const cw = COVER_CANVAS_WIDTH,
      ch = Math.max(1, Math.round((cw * f.h) / f.w));
    const ck = `${f.coverKey}|${cw}x${ch}`;
    if (C.key !== ck) {
      C.key = ck;
      C.baked = bakeBlurredCover(f.cover as unknown as ImageBitmap, cw, ch, f.w);
      C.colours = '';
    }
    const colours = `${ck}|${f.theme.primaryColor}|${f.theme.secondaryColor}`;
    // (a new canvas for new colours: the compositor takes the picture as steady, uploaded once)
    if (C.colours !== colours) C.out = {};
    const out = scratch(C.out, cw, ch);
    if (C.colours !== colours) {
      C.colours = colours;
      drawCover(out, C.baked, f.theme.primaryColor, f.theme.secondaryColor);
    }
    coverPic = out;
  }
  if (common.seed !== f.seed || !common.geo) {
    common.seed = f.seed;
    common.geo = geometry(f.seed);
  }
  if (commonOnGpu(g, f, p, coverPic)) return;
  if (coverPic) {
    fill(g, f, f.theme.backgroundColor, 0.8);
    g.save();
    g.imageSmoothingEnabled = true;
    (g as CanvasRenderingContext2D).imageSmoothingQuality = 'high';
    g.drawImage(coverPic, f.x, f.y, f.w, f.h);
    g.restore();
  }
  fill(g, f, f.theme.backgroundColor, coverPic ? clamp(num(p.opacity, 0.75), 0, 1) : 1);
  if (f.still) return vignette(g, f, p);
  const t = f.t;
  if (bool(p.shapes, true)) {
    const scales = shapeScales(f);
    // (sizes are CSS px on Folia's page; Cadenza's frame is 720 units tall, a 1080p page's 2/3)
    const unit = f.h / 1080;
    for (const s of common.geo.shapes) {
      const u = loop(t, s.duration, s.delay),
        dir = s.reverse ? -1 : 1,
        tri = u < 0.5 ? u * 2 : 2 - u * 2;
      const dx = (-15 + 30 * tri) * dir * unit,
        dy = (30 - 60 * tri) * dir * unit,
        rot = ((s.initialRotation + 360 * u) * Math.PI) / 180;
      const size = s.size * unit * scales[getShapeScaleKey(s)];
      const cx = f.x + (s.initialX / 100) * f.w + (s.size * unit) / 2 + dx,
        cy = f.y + (s.initialY / 100) * f.h + (s.size * unit) / 2 + dy;
      g.save();
      g.translate(cx, cy);
      g.rotate(rot);
      g.globalAlpha = s.opacity;
      const half = size / 2;
      g.beginPath();
      if (s.type === 'circle') g.arc(0, 0, half, 0, Math.PI * 2);
      else if (s.type === 'square') g.rect(-half, -half, size, size);
      else
        CLIP[s.type].forEach(([px, py], i) =>
          i ? g.lineTo(-half + px * size, -half + py * size) : g.moveTo(-half + px * size, -half + py * size),
        );
      g.closePath();
      if ((s.type === 'circle' || s.type === 'square') && !s.filled) {
        g.strokeStyle = f.theme.secondaryColor;
        g.lineWidth = 1;
        g.stroke();
      } else {
        g.fillStyle = f.theme.secondaryColor;
        g.fill();
      }
      g.restore();
    }
    g.save();
    g.fillStyle = f.theme.accentColor;
    for (const q of common.geo.particles) {
      const u = loop(t, q.duration, q.delay),
        a = q.opacity * (u < 0.5 ? u * 2 : 2 - u * 2);
      if (a <= 0.002) continue;
      g.globalAlpha = a;
      g.beginPath();
      g.arc(
        f.x + (q.left / 100) * f.w + (q.size * unit) / 2,
        f.y + (q.top / 100) * f.h + (q.size * unit) / 2 - 100 * unit * u,
        (q.size * unit) / 2,
        0,
        Math.PI * 2,
      );
      g.fill();
    }
    g.restore();
  }
  vignette(g, f, p);
}
/** The band scales the shapes are drawn at, from the springs (GeometricBackground's useSpring per band). */
function shapeScales(f: BgFrame) {
  const band = (k: string) =>
    k === 'default' ? f.bands.power : (f.bands as Record<string, number>)[k === 'lowMid' ? 'lowMid' : k];
  const scales: Record<string, number> = {};
  for (const k of ['bass', 'lowMid', 'mid', 'treble', 'default'])
    scales[k] = bandScale(spring(k, f.playing ? band(k) : 0, f.dt));
  return scales;
}

/* The common background on the GPU: GeometricBackground's stack as layers — the ground, the cover, the shapes and the
   particles (each a small picture drawn once and placed by a CSS-like transform every frame, as the browser moves a
   laid-out element), the vignette (a picture per size). Nothing is rasterised again per frame. */
/** the band scale's steps a shape's picture is made at (it is drawn at its exact size from the next step up) */
const SCALE_STEP = 0.05;
const sprites = new Map<string, HTMLCanvasElement>();
/** the pictures kept at most (shapes × scale steps of a song or two) */
const SPRITES_KEEP = 400;
function sprite(key: string, w: number, h: number, draw: (q: CanvasRenderingContext2D) => void) {
  let c = sprites.get(key);
  if (c) {
    // (kept in use order: the least recent go first)
    sprites.delete(key);
    sprites.set(key, c);
    return c;
  }
  c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  draw(c.getContext('2d')!);
  sprites.set(key, c);
  while (sprites.size > SPRITES_KEEP) sprites.delete(sprites.keys().next().value as string);
  return c;
}
/** a picture of `side` px placed with its middle at (x, y), turned by `rot` and scaled by `k` */
const placed = (side: number, x: number, y: number, rot: number, k: number) => {
  const a = k * Math.cos(rot),
    b = k * Math.sin(rot),
    h = side / 2;
  return [a, b, -b, a, x - h * a + h * b, y - h * b - h * a] as [number, number, number, number, number, number];
};
function commonOnGpu(g: Ctx, f: BgFrame, p: P, coverPic: HTMLCanvasElement | null): boolean {
  if (!compositor() || typeof document === 'undefined') return false;
  const px = f.px,
    th = f.theme;
  return composite(g, f, (w, h) => {
    const layers: Layer[] = [];
    if (coverPic) {
      layers.push({ color: rgba(th.backgroundColor), opacity: 0.8 });
      layers.push({ source: coverPic, width: w, height: h, steady: true });
    }
    layers.push({ color: rgba(th.backgroundColor), opacity: coverPic ? clamp(num(p.opacity, 0.75), 0, 1) : 1 });
    if (!f.still && bool(p.shapes, true) && common.geo) {
      const scales = shapeScales(f);
      const unit = f.h / 1080,
        t = f.t;
      for (const s of common.geo.shapes) {
        const u = loop(t, s.duration, s.delay),
          dir = s.reverse ? -1 : 1,
          tri = u < 0.5 ? u * 2 : 2 - u * 2;
        const dx = (-15 + 30 * tri) * dir * unit,
          dy = (30 - 60 * tri) * dir * unit,
          rot = ((s.initialRotation + 360 * u) * Math.PI) / 180;
        const scale = scales[getShapeScaleKey(s)];
        const step = 0.95 + Math.ceil((scale - 0.95) / SCALE_STEP - 1e-6) * SCALE_STEP;
        // (the picture at the next scale step up, with room for the outline; drawn down to the exact size)
        const base = s.size * unit * px * step,
          side = Math.ceil(base + 4 * px);
        const outline = (s.type === 'circle' || s.type === 'square') && !s.filled;
        const pic = sprite(
          `s|${s.type}|${outline}|${th.secondaryColor}|${side}|${base.toFixed(2)}|${px}`,
          side,
          side,
          (q) => {
            q.translate(side / 2, side / 2);
            const half = base / 2;
            q.beginPath();
            if (s.type === 'circle') q.arc(0, 0, half, 0, Math.PI * 2);
            else if (s.type === 'square') q.rect(-half, -half, base, base);
            else
              CLIP[s.type].forEach(([cx, cy], i) =>
                i ? q.lineTo(-half + cx * base, -half + cy * base) : q.moveTo(-half + cx * base, -half + cy * base),
              );
            q.closePath();
            if (outline) {
              q.strokeStyle = th.secondaryColor;
              q.lineWidth = px;
              q.stroke();
            } else {
              q.fillStyle = th.secondaryColor;
              q.fill();
            }
          },
        );
        const cx = (s.initialX / 100) * f.w + (s.size * unit) / 2 + dx,
          cy = (s.initialY / 100) * f.h + (s.size * unit) / 2 + dy;
        layers.push({
          source: pic,
          steady: true,
          opacity: s.opacity,
          transform: placed(pic.width, cx * px, cy * px, rot, scale / step),
        });
      }
      for (const q of common.geo.particles) {
        const u = loop(t, q.duration, q.delay),
          a = q.opacity * (u < 0.5 ? u * 2 : 2 - u * 2);
        if (a <= 0.002) continue;
        const r = (q.size * unit * px) / 2,
          side = Math.ceil(2 * r + 2);
        const dot = sprite(`p|${th.accentColor}|${side}|${r.toFixed(2)}`, side, side, (c) => {
          c.fillStyle = th.accentColor;
          c.beginPath();
          c.arc(side / 2, side / 2, r, 0, Math.PI * 2);
          c.fill();
        });
        const x = (q.left / 100) * f.w + (q.size * unit) / 2,
          y = (q.top / 100) * f.h + (q.size * unit) / 2 - 100 * unit * u;
        layers.push({ source: dot, steady: true, opacity: a, transform: placed(side, x * px, y * px, 0, 1) });
      }
    }
    if (bool(p.vignette, true)) {
      // radial-gradient(circle, transparent 40%, rgba(0,0,0,.6) 100%): a circle to the farthest corner
      const v = sprite(`v|${w}x${h}`, w, h, (c) => {
        const r = Math.hypot(w, h) / 2,
          gr = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, r);
        gr.addColorStop(0.4, 'rgba(0,0,0,0)');
        gr.addColorStop(1, 'rgba(0,0,0,0.6)');
        c.fillStyle = gr;
        c.fillRect(0, 0, w, h);
      });
      layers.push({ source: v, steady: true });
    }
    return layers;
  });
}

function vignette(g: Ctx, f: BgFrame, p: P) {
  if (!bool(p.vignette, true)) return;
  // radial-gradient(circle, transparent 40%, rgba(0,0,0,.6) 100%): a circle to the farthest corner
  const cx = f.x + f.w / 2,
    cy = f.y + f.h / 2,
    r = Math.hypot(f.w, f.h) / 2,
    gr = g.createRadialGradient(cx, cy, 0, cx, cy, r);
  gr.addColorStop(0.4, 'rgba(0,0,0,0)');
  gr.addColorStop(1, 'rgba(0,0,0,0.6)');
  g.save();
  g.fillStyle = gr;
  g.fillRect(f.x, f.y, f.w, f.h);
  g.restore();
}

/* ---------------- 隱現 (latent): the cover's colours as a mesh gradient, a warp dithering over it, both breathing with the music ---------------- */
const latent = {
  mesh: new PaperLayer(),
  dither: new PaperLayer(),
  meshFrame: 0,
  ditherFrame: 0,
  playing: 1,
  power: 0,
  bass: 0,
  midv: 0,
  beat: 0,
  prevEnergy: 0,
  onset: 0,
};
export function latentTuning(p: P): LatentBackgroundTuning {
  const d = DEFAULT_LATENT_BACKGROUND_TUNING;
  return {
    ...d,
    displayMode: str(p.display, d.displayMode),
    colorSource: str(p.colors, d.colorSource),
    enhancedBeatResponse: bool(p.beat, d.enhancedBeatResponse),
    meshSpeed: num(p.meshSpeed, d.meshSpeed),
    meshDistortion: num(p.meshDistortion, d.meshDistortion),
    meshSwirl: num(p.meshSwirl, d.meshSwirl),
    ditheringSize: num(p.ditheringSize, d.ditheringSize),
    ditheringOpacity: num(p.ditheringOpacity, d.ditheringOpacity),
    overlayEnabled: bool(p.overlay, d.overlayEnabled),
    overlayOpacity: num(p.overlayOpacity, d.overlayOpacity),
  };
}
export function drawLatent(g: Ctx, f: BgFrame, p: P) {
  const tu = latentTuning(p),
    L = latent,
    dt = f.dt;
  const cols = resolveLatentShaderColors(f.coverColors, f.theme as Theme, tu.colorSource);
  const paused = !f.playing;
  // LatentBackground's frame loop, step for step
  L.playing = ease(L.playing, paused ? 0 : 1, 1 - Math.exp(-(dt * 1000) / 300), 1 / 60);
  const B = f.bands;
  const energy = paused ? 0 : resolveLatentBroadbandEnergy(B.bass, B.lowMid, B.mid, B.vocal, B.treble);
  L.power = ease(L.power, paused ? 0 : Math.min(1, B.power / 255), 0.12, dt);
  L.bass = ease(L.bass, paused ? 0 : Math.min(1, B.bass / 255), 0.16, dt);
  L.midv = ease(L.midv, paused ? 0 : Math.min(1, Math.max(B.mid, B.vocal) / 255), 0.13, dt);
  L.onset = tu.enhancedBeatResponse ? resolveLatentOnsetPulse(energy, L.prevEnergy, L.onset) : 0;
  L.prevEnergy = energy;
  const target = resolveLatentAudioSpeedTarget(energy, L.onset, tu.enhancedBeatResponse);
  L.beat = ease(L.beat, target, target > L.beat ? 0.42 : 0.14, dt);
  const speedOf = (base: number, audio: number) =>
    f.still
      ? 0
      : resolveLatentShaderSpeed(base, audio, L.beat, true) +
        (resolveLatentShaderSpeed(base, audio, L.beat, false) - resolveLatentShaderSpeed(base, audio, L.beat, true)) *
          L.playing;
  L.meshFrame += dt * 1000 * speedOf(tu.meshSpeed, tu.meshAudioSpeed);
  L.ditherFrame += dt * 1000 * speedOf(tu.ditheringSpeed, tu.ditheringAudioSpeed);
  const showMesh = tu.displayMode !== 'dithering',
    showDither = tu.displayMode !== 'mesh';
  const size = { w: Math.round(f.w), h: Math.round(f.h), maxPixels: MAX_SHADER_PIXELS };
  let mesh: Surface | null = null,
    dither: Surface | null = null;
  if (showMesh) {
    mesh = L.mesh.draw(
      meshGradientFragmentShader,
      {
        u_colors: cols.mesh.map(color),
        u_colorsCount: cols.mesh.length,
        u_distortion: tu.meshDistortion + L.power * 0.62,
        u_swirl: tu.meshSwirl + L.midv * 0.38,
        u_grainMixer: 0,
        u_grainOverlay: 0.01,
        ...sizing('object'),
      },
      { ...size, frameMs: L.meshFrame },
    );
  }
  if (showDither) {
    dither = L.dither.draw(
      ditheringFragmentShader,
      {
        u_colorBack: color(cols.ditheringBack),
        u_colorFront: color(cols.ditheringFront),
        u_shape: DitheringShapes.warp,
        u_type: DitheringTypes['4x4'],
        u_pxSize: Math.max(0.5, tu.ditheringSize - L.bass * tu.ditheringSize * 0.34),
        ...sizing('pattern', { scale: 0.6 }),
      },
      { ...size, frameMs: L.ditherFrame },
    );
  }
  // LatentBackground's stack: the ground, the mesh (its motion filter), the dithering (soft light over the mesh), the
  // overlay
  const drawn = composite(g, f, (w, h) => {
    const layers: Layer[] = [{ color: rgba(f.theme.backgroundColor) }];
    // (held still, Folia's loop never runs, so the layer keeps no filter)
    const filter: Filter[] = f.still ? [] : [{ saturate: 1.04 + L.midv * 0.34 }, { brightness: 0.94 + L.power * 0.16 }];
    if (mesh) layers.push(box(mesh, w, h, 1.025 + L.power * 0.018, { filter }));
    if (dither)
      layers.push(
        box(dither, w, h, 1.015 + L.bass * 0.025, {
          opacity: showMesh ? Math.min(1, tu.ditheringOpacity + L.bass * 0.25) : 1,
          blend: showMesh ? 'soft-light' : 'normal',
        }),
      );
    if (tu.overlayEnabled && tu.overlayOpacity > 0)
      layers.push({ color: rgba(f.theme.backgroundColor), opacity: tu.overlayOpacity });
    return layers;
  });
  if (!drawn) fill(g, f, f.theme.backgroundColor);
}

/* ---------------- 空 (sora): sparse drifting stars on black (or white in a light look) ---------------- */
const sora = {
  /** the compositor the program below was made on (a new one is a new device: made again) */
  on: null as unknown,
  prog: null as WebGLProgram | null,
  vao: null as WebGLVertexArrayObject | null,
  out: null as Surface | null,
  time: 0,
  failed: false,
};
/** The starfield's program on the shared device (upstream's own WebGL1 shaders, which WebGL2 runs as they are). */
function soraProgram(gl: WebGL2RenderingContext) {
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'program');
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(Array.from({ length: PARTICLE_COUNT }, (_, i) => i)), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'a_index');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 1, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return { prog, vao };
}
const rgb01 = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export function drawSora(g: Ctx, f: BgFrame, p: P) {
  fill(g, f, f.daylight ? '#ffffff' : '#000000');
  if (bool(p.blank, false) || sora.failed) return;
  const c = compositor();
  if (!c) return;
  const gl = c.device;
  if (f.playing && !f.still) sora.time += f.dt;
  const w = Math.max(1, Math.round(f.w * f.px)),
    h = Math.max(1, Math.round(f.h * f.px));
  try {
    if (sora.on !== c) {
      Object.assign(sora, { on: c, out: null }, soraProgram(gl));
    }
    if (!sora.out || sora.out.w !== w || sora.out.h !== h) {
      if (sora.out) c.release(sora.out);
      sora.out = c.surface(w, h);
    }
  } catch (e) {
    console.warn('[sora] no starfield', e);
    sora.failed = true;
    return;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, sora.out.fbo);
  gl.viewport(0, 0, w, h);
  gl.disable(gl.SCISSOR_TEST);
  const bg = f.daylight ? 1 : 0;
  gl.clearColor(bg, bg, bg, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(sora.prog);
  const u = (n: string) => gl.getUniformLocation(sora.prog!, n);
  gl.uniform2f(u('u_resolution'), w, h);
  gl.uniform1f(u('u_time'), sora.time);
  gl.uniform3fv(u('u_particle_color'), rgb01(f.theme.primaryColor));
  gl.uniform3fv(u('u_particle_accent_color'), rgb01(f.theme.accentColor));
  gl.bindVertexArray(sora.vao);
  gl.drawArrays(gl.POINTS, 0, PARTICLE_COUNT);
  gl.bindVertexArray(null);
  gl.disable(gl.BLEND);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const out = sora.out;
  composite(g, f, (cw, ch) => [box(out, cw, ch)]);
}

/* ---------------- 莫奈 (monet): the cover made a poster (blurred, washed in the look's colours), drifting slowly ---------------- */
export function monetTuning(p: P): MonetBackgroundTuning {
  const d = DEFAULT_MONET_BACKGROUND_TUNING;
  return {
    ...d,
    backgroundLayout: str(p.layout, d.backgroundLayout),
    backgroundBlurPx: num(p.blur, d.backgroundBlurPx),
    backgroundOverlayOpacity: num(p.overlay, d.backgroundOverlayOpacity),
    backgroundGrayscale: num(p.grayscale, d.backgroundGrayscale),
    backgroundSaturation: num(p.saturation, d.backgroundSaturation),
    backgroundWash: num(p.wash, d.backgroundWash),
    backgroundDriftEnabled: bool(p.drift, d.backgroundDriftEnabled),
    backgroundDriftStrength: num(p.driftStrength, d.backgroundDriftStrength),
    backgroundStreaksEnabled: bool(p.streaks, d.backgroundStreaksEnabled),
    backgroundWashColorMode: 'theme',
  };
}
const monet = {
  key: '',
  pic: null as Pic | null,
  busy: '',
  worker: null as Worker | null | false,
  drift: { strength: -1, frames: [] as [number, number, number][], ms: 1 },
};
async function paintMonet(req: MonetBackgroundRequest): Promise<Pic | null> {
  if (monet.worker === null) {
    try {
      const W = (await import('./monetWorker.ts?worker&inline')).default;
      monet.worker = new W();
    } catch {
      monet.worker = false;
    }
  }
  if (monet.worker) {
    const w = monet.worker;
    return new Promise((res) => {
      w.onmessage = (ev: MessageEvent<{ picture?: ImageBitmap }>) => res(ev.data.picture ?? null);
      w.postMessage(req, [req.image]);
    });
  }
  const c = new OffscreenCanvas(MONET_BACKGROUND_WIDTH, MONET_BACKGROUND_HEIGHT);
  paintMonetBackground(c.getContext('2d')!, req.image, req.colors, req.tuning, req.blurPx);
  return c.transferToImageBitmap();
}
function driftAt(strength: number, t: number): [number, number, number] {
  const D = monet.drift;
  if (D.strength !== strength) {
    const track = buildMonetDriftTrack(strength);
    D.strength = strength;
    D.ms = track.durationMs;
    D.frames = track.keyframes.map((k) => {
      const m = String(k.transform).match(/translate3d\(([-\d.]+)%, ([-\d.]+)%, 0\) scale\(([-\d.]+)\)/)!;
      return [+m[1], +m[2], +m[3]];
    });
  }
  const n = D.frames.length - 1,
    u = (((t * 1000) % D.ms) / D.ms) * n,
    i = Math.floor(u),
    k = u - i,
    a = D.frames[i],
    b = D.frames[Math.min(n, i + 1)];
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
/** CSS background-size: cover, at background-position (px, 50%) in the box */
function drawCovered(g: Ctx, pic: Pic, x: number, y: number, w: number, h: number, posX = 0.5) {
  const s = Math.max(w / pic.width, h / pic.height),
    dw = pic.width * s,
    dh = pic.height * s;
  g.drawImage(pic, x + (w - dw) * posX, y + (h - dh) / 2, dw, dh);
}
export function drawMonet(g: Ctx, f: BgFrame, p: P) {
  const tu = monetTuning(p),
    th = f.theme as Theme;
  const key = f.cover ? JSON.stringify([f.coverKey, th.backgroundColor, th.primaryColor, th.accentColor, tu]) : '';
  if (key !== monet.key && f.cover && monet.busy !== key) {
    monet.busy = key;
    void createImageBitmap(f.cover)
      .then((image) =>
        paintMonet({
          image,
          colors: { backgroundColor: th.backgroundColor, primaryColor: th.primaryColor, accentColor: th.accentColor },
          tuning: tu,
          blurPx: clamp(tu.backgroundBlurPx, 0, 60),
        }),
      )
      .then((pic) => {
        if (monet.busy !== key) return;
        monet.key = key;
        monet.pic = pic;
      })
      .catch(() => {});
  }
  const pic = f.cover && monet.key ? monet.pic : null;
  const bg = th.backgroundColor;
  const drift =
    tu.backgroundDriftEnabled && !f.still && tu.backgroundDriftStrength > 0
      ? driftAt(clamp(tu.backgroundDriftStrength, 0, 1), f.t)
      : null;
  if (monetOnGpu(g, f, tu, pic, drift)) return;
  const inDrift = (x: number, y: number, w: number, h: number, draw: () => void) => {
    g.save();
    if (drift) {
      g.translate(x + w / 2 + (drift[0] / 100) * w, y + h / 2 + (drift[1] / 100) * h);
      g.scale(drift[2], drift[2]);
      g.translate(-(x + w / 2), -(y + h / 2));
    }
    draw();
    g.restore();
  };
  const grad = (stops: [number, string][], x0: number, x1: number) => {
    const gr = g.createLinearGradient(x0, 0, x1, 0);
    for (const [o, c] of stops) gr.addColorStop(o, c);
    g.fillStyle = gr;
    g.fillRect(f.x, f.y, f.w, f.h);
  };
  const readability = () =>
    grad(
      [
        [0, colorWithAlpha(bg, 0.18)],
        [0.34, colorWithAlpha(bg, 0.32)],
        [0.7, colorWithAlpha(bg, 0.66)],
        [1, colorWithAlpha(bg, 0.82)],
      ],
      f.x,
      f.x + f.w,
    );
  const fallback = () => {
    // linear-gradient(135deg, accent .22, bg .96 50%, primary .18) over the ground
    fill(g, f, bg);
    const len = (Math.abs(f.w) + Math.abs(f.h)) / Math.SQRT2 / 2,
      cx = f.x + f.w / 2,
      cy = f.y + f.h / 2,
      d = len / Math.SQRT2;
    const gr = g.createLinearGradient(cx - d, cy - d, cx + d, cy + d);
    gr.addColorStop(0, colorWithAlpha(th.accentColor, 0.22));
    gr.addColorStop(0.5, colorWithAlpha(bg, 0.96));
    gr.addColorStop(1, colorWithAlpha(th.primaryColor, 0.18));
    g.fillStyle = gr;
    g.fillRect(f.x, f.y, f.w, f.h);
  };
  g.save();
  if (tu.backgroundLayout === 'full-overlay') {
    fill(g, f, bg);
    if (pic) inDrift(f.x, f.y, f.w, f.h, () => drawCovered(g, pic, f.x, f.y, f.w, f.h));
    else fallback();
    readability();
  } else {
    fallback();
    if (pic) {
      // a pane over the left 60 %, faded out toward its right edge (the CSS mask)
      const pw = f.w * 0.6;
      const pane = (scratchPane.c ||= document.createElement('canvas'));
      const dw = Math.max(1, Math.round(pw * f.px)),
        dh = Math.max(1, Math.round(f.h * f.px));
      if (pane.width !== dw || pane.height !== dh) {
        pane.width = dw;
        pane.height = dh;
      }
      const q = pane.getContext('2d')!;
      q.setTransform(1, 0, 0, 1, 0, 0);
      q.clearRect(0, 0, dw, dh);
      q.save();
      q.globalAlpha = (f.daylight ? 0.7 : 0.3) + clamp(tu.backgroundOverlayOpacity, 0, 1) * 0.16;
      const sub: Ctx = q;
      if (drift) {
        q.translate(dw / 2 + (drift[0] / 100) * dw, dh / 2 + (drift[1] / 100) * dh);
        q.scale(drift[2], drift[2]);
        q.translate(-dw / 2, -dh / 2);
      }
      drawCovered(sub, pic, 0, 0, dw, dh, clamp(50 + tu.backgroundHalfPaneOffsetX, 10, 90) / 100);
      q.restore();
      q.globalCompositeOperation = 'destination-in';
      const m = q.createLinearGradient(0, 0, dw, 0);
      m.addColorStop(0, 'rgba(0,0,0,1)');
      m.addColorStop(0.48, 'rgba(0,0,0,0.94)');
      m.addColorStop(0.74, 'rgba(0,0,0,0.46)');
      m.addColorStop(1, 'rgba(0,0,0,0)');
      q.fillStyle = m;
      q.fillRect(0, 0, dw, dh);
      q.globalCompositeOperation = 'source-over';
      g.drawImage(pane, f.x, f.y, pw, f.h);
    }
    grad(
      [
        [0, colorWithAlpha(bg, 0.14)],
        [0.28, colorWithAlpha(bg, 0.28)],
        [0.64, colorWithAlpha(bg, 0.62)],
        [1, colorWithAlpha(bg, 0.86)],
      ],
      f.x,
      f.x + f.w,
    );
    const r = Math.hypot(f.w, f.h) * 0.36,
      bx = f.x + f.w * 0.18,
      by = f.y + f.h * 0.34,
      bl = g.createRadialGradient(bx, by, 0, bx, by, r);
    bl.addColorStop(0, colorWithAlpha(th.accentColor, 0.18));
    bl.addColorStop(1, colorWithAlpha(th.accentColor, 0));
    g.fillStyle = bl;
    g.fillRect(f.x, f.y, f.w, f.h);
    readability();
  }
  g.restore();
}
const scratchPane: { c?: HTMLCanvasElement } = {};

/* Monet on the GPU: MonetBackground's stack as layers — the painted poster (a picture made once per cover and look)
   moved by the drift as a transform, in the half layout a pane masked toward its right edge (CSS mask-image), and the
   gradients over and under it (pictures made once per size and look). */
function monetOnGpu(
  g: Ctx,
  f: BgFrame,
  tu: MonetBackgroundTuning,
  pic: Pic | null,
  drift: [number, number, number] | null,
): boolean {
  if (!compositor() || typeof document === 'undefined') return false;
  const th = f.theme,
    bg = th.backgroundColor;
  return composite(g, f, (w, h) => {
    const looks = `${w}x${h}|${bg}|${th.accentColor}|${th.primaryColor}`;
    const linear = (
      c: CanvasRenderingContext2D,
      stops: [number, string][],
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ) => {
      const gr = c.createLinearGradient(x0, y0, x1, y1);
      for (const [o, col] of stops) gr.addColorStop(o, col);
      c.fillStyle = gr;
      c.fillRect(0, 0, w, h);
    };
    const readability = (c: CanvasRenderingContext2D) =>
      linear(
        c,
        [
          [0, colorWithAlpha(bg, 0.18)],
          [0.34, colorWithAlpha(bg, 0.32)],
          [0.7, colorWithAlpha(bg, 0.66)],
          [1, colorWithAlpha(bg, 0.82)],
        ],
        0,
        0,
        w,
        0,
      );
    // linear-gradient(135deg, accent .22, bg .96 50%, primary .18) over the ground
    const fallback = sprite(`m-under|${looks}`, w, h, (c) => {
      c.fillStyle = bg;
      c.fillRect(0, 0, w, h);
      const d = (w + h) / Math.SQRT2 / 2 / Math.SQRT2;
      linear(
        c,
        [
          [0, colorWithAlpha(th.accentColor, 0.22)],
          [0.5, colorWithAlpha(bg, 0.96)],
          [1, colorWithAlpha(th.primaryColor, 0.18)],
        ],
        w / 2 - d,
        h / 2 - d,
        w / 2 + d,
        h / 2 + d,
      );
    });
    /** the poster cover-fitted to a box (CSS background-size: cover at (posX, 50%)), moved by the drift about the box's
     *  middle (translate3d in % of the box, then scale) */
    const poster = (p: Pic, bw: number, bh: number, posX: number): Layer => {
      const k = Math.max(bw / p.width, bh / p.height),
        dw = p.width * k,
        dh = p.height * k,
        ox = (bw - dw) * posX,
        oy = (bh - dh) / 2;
      const [mx, my, z] = drift ?? [0, 0, 1];
      const cx = bw / 2,
        cy = bh / 2;
      const ex = cx + (mx / 100) * bw - z * cx,
        ey = cy + (my / 100) * bh - z * cy;
      // (the poster is a bitmap or a canvas, painted once per cover and look)
      const source = p as unknown as ImageBitmap;
      return { source, steady: true, width: dw, height: dh, transform: [z, 0, 0, z, z * ox + ex, z * oy + ey] };
    };
    if (tu.backgroundLayout === 'full-overlay') {
      const over = sprite(`m-read|${looks}`, w, h, readability);
      return [
        { color: rgba(bg) },
        pic ? poster(pic, w, h, 0.5) : { source: fallback, steady: true },
        { source: over, steady: true },
      ];
    }
    const layers: Layer[] = [{ source: fallback, steady: true }];
    if (pic) {
      const pw = Math.max(1, Math.round(w * 0.6));
      // (the pane's CSS mask: opaque at its left, clear at its right edge and beyond)
      const mask = sprite(`m-mask|${w}x${h}|${pw}`, w, h, (c) => {
        const m = c.createLinearGradient(0, 0, pw, 0);
        m.addColorStop(0, 'rgba(0,0,0,1)');
        m.addColorStop(0.48, 'rgba(0,0,0,0.94)');
        m.addColorStop(0.74, 'rgba(0,0,0,0.46)');
        m.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = m;
        c.fillRect(0, 0, pw, h);
      });
      layers.push({
        layers: [poster(pic, pw, h, clamp(50 + tu.backgroundHalfPaneOffsetX, 10, 90) / 100)],
        opacity: (f.daylight ? 0.7 : 0.3) + clamp(tu.backgroundOverlayOpacity, 0, 1) * 0.16,
        mask,
      });
    }
    const over = sprite(`m-over|${looks}`, w, h, (c) => {
      linear(
        c,
        [
          [0, colorWithAlpha(bg, 0.14)],
          [0.28, colorWithAlpha(bg, 0.28)],
          [0.64, colorWithAlpha(bg, 0.62)],
          [1, colorWithAlpha(bg, 0.86)],
        ],
        0,
        0,
        w,
        0,
      );
      const r = Math.hypot(w, h) * 0.36,
        bx = w * 0.18,
        by = h * 0.34,
        bl = c.createRadialGradient(bx, by, 0, bx, by, r);
      bl.addColorStop(0, colorWithAlpha(th.accentColor, 0.18));
      bl.addColorStop(1, colorWithAlpha(th.accentColor, 0));
      c.fillStyle = bl;
      c.fillRect(0, 0, w, h);
      readability(c);
    });
    layers.push({ source: over, steady: true });
    return layers;
  });
}

/* ---------------- 漫遊 (nomand): the cover through one of Paper's image shaders ---------------- */
export function nomandTuning(p: P): NomandBackgroundTuning {
  const d = DEFAULT_NOMAND_BACKGROUND_TUNING;
  const out: NomandBackgroundTuning = { ...d };
  for (const k of Object.keys(d) as (keyof NomandBackgroundTuning)[]) {
    const v = p[k];
    if (v !== undefined && typeof v === typeof d[k]) (out as unknown as Record<string, unknown>)[k] = v;
  }
  out.imageSource = 'cover-derived';
  return out;
}
const nomandLayer = new PaperLayer();
export function drawNomand(g: Ctx, f: BgFrame, p: P) {
  const tu = nomandTuning(p),
    th = f.theme;
  fill(g, f, th.backgroundColor);
  const img = f.cover ? imageOf(f.cover, f.coverKey) : null;
  if (!img) return;
  const fit = (scale = 1) => sizing('object', { fit: 'cover', scale });
  let frag = imageDitheringFragmentShader,
    mip: string[] = [],
    u: Record<string, unknown>;
  switch (tu.effect) {
    case 'fluted-glass':
      frag = flutedGlassFragmentShader;
      mip = ['u_image'];
      u = {
        u_image: img,
        u_colorBack: color(th.backgroundColor),
        u_colorShadow: color(th.secondaryColor),
        u_colorHighlight: color(th.primaryColor),
        u_shadows: 0.25,
        u_size: tu.flutedGlassSize,
        u_angle: 0,
        u_distortion: tu.flutedGlassDistortion,
        u_shift: 0,
        u_blur: tu.flutedGlassBlur,
        u_edges: 0.25,
        u_stretch: 0,
        u_distortionShape: GlassDistortionShapes.prism,
        u_highlights: 0.1,
        u_shape: GlassGridShapes.lines,
        u_marginLeft: 0,
        u_marginRight: 0,
        u_marginTop: 0,
        u_marginBottom: 0,
        u_grainMixer: 0,
        u_grainOverlay: 0,
        ...fit(),
      };
      break;
    case 'paper-texture': {
      const noise = noiseTexture();
      if (!noise) return;
      frag = paperTextureFragmentShader;
      mip = ['u_image'];
      const S = NOMAND_PAPER_TEXTURE_SHAPE;
      u = {
        u_image: img,
        u_colorFront: color(th.accentColor),
        u_colorBack: color(th.backgroundColor),
        u_contrast: tu.paperTextureContrast,
        u_roughness: tu.paperTextureRoughness,
        u_fiber: tu.paperTextureFiber,
        u_fiberSize: S.fiberSize,
        u_crumples: S.crumples,
        u_crumpleSize: S.crumpleSize,
        u_foldCount: S.foldCount,
        u_folds: S.folds,
        u_fade: 0,
        u_drops: S.drops,
        u_seed: S.seed,
        u_noiseTexture: noise,
        ...fit(getPaperTextureOverscan(tu.paperTextureRoughness, tu.paperTextureFiber)),
      };
      break;
    }
    case 'halftone-dots':
      frag = halftoneDotsFragmentShader;
      u = {
        u_image: img,
        u_colorFront: color(th.accentColor),
        u_colorBack: color(th.backgroundColor),
        u_size: tu.halftoneDotsSize,
        u_radius: tu.halftoneDotsRadius,
        u_contrast: tu.halftoneDotsContrast,
        u_originalColors: tu.halftoneDotsOriginalColors,
        u_inverted: resolveHalftoneInversion(tu.halftoneDotsInverted, tu.halftoneDotsOriginalColors, f.daylight),
        u_grainMixer: 0.12,
        u_grainOverlay: 0.06,
        u_grainSize: 0.5,
        u_grid: HalftoneDotsGrids.hex,
        u_type: HalftoneDotsTypes.gooey,
        ...fit(),
      };
      break;
    case 'lens-distortion': {
      frag = lensDistortionFragmentShader;
      mip = ['u_image'];
      const S = NOMAND_LENS_SHAPE;
      u = {
        u_image: img,
        u_spread: tu.lensDistortionSpread,
        u_bias: 1,
        u_angle: 0,
        u_perspective: S.perspective,
        u_count: S.count,
        u_dispersion: tu.lensDistortionDispersion,
        u_dispersionShift: 0,
        u_dispersionColor: 0.6,
        u_focusCenter: S.focusCenter,
        u_focusEdges: S.focusEdges,
        u_swirl: S.swirl,
        u_noise: 0,
        u_noiseFrequency: 0.25,
        u_noiseOffset: 0,
        u_lensBulge: tu.lensDistortionBulge,
        u_lensCircle: S.lensCircle,
        u_grainMixer: 0,
        u_grainOverlay: 0,
        u_imageX: 0,
        u_imageY: 0,
        ...fit(getLensDistortionOverscan(tu.lensDistortionBulge, tu.lensDistortionSpread)),
      };
      break;
    }
    default:
      u = {
        u_image: img,
        u_colorFront: color(th.accentColor),
        u_colorBack: color(th.backgroundColor),
        u_colorHighlight: color(th.primaryColor),
        u_type: DitheringTypes[tu.ditheringType],
        u_pxSize: tu.size,
        u_colorSteps: tu.colorSteps,
        u_originalColors: tu.originalColors,
        u_inverted: resolveDaylightInversion(tu.inverted, tu.originalColors, f.daylight),
        ...fit(),
      };
  }
  const pic = nomandLayer.draw(frag, u, { w: Math.round(f.w), h: Math.round(f.h), frameMs: 0, mipmaps: mip });
  if (!pic) return;
  composite(g, f, (w, h) => [
    { color: rgba(th.backgroundColor) },
    box(pic, w, h),
    ...(tu.overlayEnabled && tu.overlayOpacity > 0
      ? [{ color: rgba(th.backgroundColor), opacity: tu.overlayOpacity }]
      : []),
  ]);
}
