// Folia's GlowWord (vendor/components/visualizer: GlowWord.tsx) on a 2D canvas: the word classic (流光) and partita
// (云阶) light one at a time. Upstream is a framer-motion element with three layers — the per-glyph glow (text shadows
// faded by opacity), the body (colour and blur) and the chorus ripple — each driven by the variants it is handed; here
// the same variants are sampled by src/folia/motion.ts and the layers drawn as text. Every blur on these layers is a
// Gaussian of a glyph (CSS blur(r) and text-shadow are both one), so it is drawn as a canvas shadow of that glyph
// whose blur adds up the element's own and its line's, the way the browser stacks them.
import type { Word } from '../vendor/types';
import type { Variants as FramerVariants } from '../shim/framerMotion';
import { buildWordGraphemeTimings } from '../vendor/utils/lyrics/graphemeTiming';
import { wordGlowVariants } from '../vendor/components/visualizer/wordGlow';
import {
  getGlowWordActiveEndTime,
  getGlowWordDisplayDuration,
  type GlowWordRenderProfile,
} from '../vendor/components/visualizer/glowWordTiming';
import { GLOW_WORD_LINE_HEIGHT } from '../vendor/components/visualizer/glowWordOverlap';
import { blurOf, MotionNode, MotionProp, type Variants } from '../motion';

export type GlowStatus = 'waiting' | 'active' | 'passed';

/** CSS px a text-shadow's blur radius is wide per Gaussian sigma (and canvas shadowBlur the same). */
const SHADOW_RADIUS_PER_SIGMA = 2;
/** The chorus ripple: its box is this many word heights (upstream's h-[150%] aspect-square) and its ring 1px. */
const RIPPLE_HEIGHTS = 1.5;
/** How far off the canvas a glyph is drawn when only its shadow is wanted (device px, past any canvas). */
const OFFSTAGE = 32768;

/** The layer state an element draws its glyphs with: its opacity and the blur (device px sigma) it sits under. */
export interface GlowDrawState {
  alpha: number;
  sigma: number;
}

/** A glyph run at (x, y) in the current transform, filled in `color` at `alpha` and blurred by `sigma` device px. */
export function fillBlurred(
  g: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  alpha: number,
  sigma: number,
) {
  if (alpha <= 0.002) return;
  g.globalAlpha = Math.min(1, alpha);
  if (sigma < 0.05) {
    g.fillStyle = color;
    g.fillText(text, x, y);
    return;
  }
  shadowOnly(g, color, sigma, (dx) => g.fillText(text, x + dx, y));
}

/** Draws `paint` far off the canvas (shifted `dx` along the current x axis) and casts only its shadow back in
 *  place: a blurred copy whose blur, in device px, is the transform's own business (canvas shadows ignore it). */
export function shadowOnly(g: CanvasRenderingContext2D, color: string, sigma: number, paint: (dx: number) => void) {
  const m = g.getTransform();
  const k = Math.hypot(m.a, m.b) || 1;
  const dx = OFFSTAGE / k;
  g.shadowColor = color;
  g.shadowBlur = sigma * SHADOW_RADIUS_PER_SIGMA;
  g.shadowOffsetX = -m.a * dx;
  g.shadowOffsetY = -m.b * dx;
  g.fillStyle = '#000';
  g.strokeStyle = '#000';
  paint(dx);
  g.shadowColor = 'transparent';
  g.shadowBlur = 0;
  g.shadowOffsetX = 0;
  g.shadowOffsetY = 0;
}

/** The radii of a `0 0 Apx c, 0 0 Bpx c` text shadow (the glow's), or none. */
function shadowRadii(shadow: unknown): number[] {
  if (typeof shadow !== 'string' || shadow === 'none') return [];
  return [...shadow.matchAll(/0 0 ([\d.]+)px/g)].map((m) => Number(m[1]));
}

/** Device px per CSS px of the current transform (its scale; the styles never skew). */
export function deviceScale(g: CanvasRenderingContext2D) {
  const m = g.getTransform();
  return Math.hypot(m.a, m.b);
}

export interface GlowWordInput {
  word: Word;
  config: { id: string } & Record<string, unknown>;
  layoutVariants: Variants;
  bodyVariants: Variants;
  baseColor: string;
  activeColor: string;
  profile: GlowWordRenderProfile;
  isChorus: boolean;
  /** the word's font (canvas shorthand) and size (CSS px) */
  font: string;
  fontPx: number;
  /** its layout box's width (CSS px, as the line measured it) */
  width: number;
  /** what its chorus ripple's size is drawn from (upstream rolls Math.random once per word) */
  rippleRoll: number;
}

interface Glyph {
  node: MotionNode;
  text: string;
  /** its x within the word (CSS px) */
  dx: number;
}

/** One GlowWord: its three-state status from song time, its layers' motion, and how it draws. */
export class GlowWordSprite {
  status: GlowStatus = 'waiting';
  readonly height: number;
  private readonly layout: MotionNode;
  private readonly body: MotionNode;
  private readonly glyphs: Glyph[];
  private readonly activeEnd: number;
  private ripple: { opacity: MotionProp; scale: MotionProp; leaving: boolean } | null = null;
  private readonly rippleScale: number;

  constructor(readonly input: GlowWordInput) {
    const { word, config, profile, activeColor, baseColor } = input;
    this.height = input.fontPx * GLOW_WORD_LINE_HEIGHT;
    this.activeEnd = getGlowWordActiveEndTime(word, profile);
    this.rippleScale = 1.5 + input.rippleRoll * 2;
    const duration = getGlowWordDisplayDuration(word, profile);
    const custom = { config, activeColor, baseColor, duration, wordRevealMode: profile.wordRevealMode };
    // (initial="waiting" on the word, which its glow and body inherit: each starts at its waiting values, unanimated)
    this.layout = new MotionNode(input.layoutVariants, custom, 'waiting', { opacity: 1, scale: 1, rotate: 0 });
    this.body = new MotionNode(input.bodyVariants, custom, 'waiting', { filter: 'none' });
    const timings = buildWordGraphemeTimings(word);
    const glow = wordGlowVariants as FramerVariants as Variants;
    if (timings.length > 1) {
      const measure = measurer(input.font);
      let prefix = '';
      this.glyphs = timings.map((timing, index) => {
        const dx = measure(prefix);
        prefix += timing.char;
        return {
          dx,
          text: timing.char,
          node: new MotionNode(
            glow,
            {
              ...custom,
              index,
              total: timings.length,
              charStartTime: timing.startTime,
              charEndTime: timing.endTime,
              wordStartTime: word.startTime,
            },
            'waiting',
            { opacity: 0 },
          ),
        };
      });
    } else {
      this.glyphs = [{ dx: 0, text: word.text, node: new MotionNode(glow, custom, 'waiting', { opacity: 0 }) }];
    }
  }

  /** Its status at song time `t`, the layers sent to it at `now` when it changes (upstream's useMotionValueEvent). */
  update(t: number, now: number) {
    const { word, profile } = this.input;
    let next: GlowStatus = 'waiting';
    if (t >= word.startTime - profile.wordLookahead && t <= this.activeEnd) next = 'active';
    else if (t > this.activeEnd) next = 'passed';
    if (next === this.status) return;
    const was = this.status;
    this.status = next;
    this.layout.animate(next, now);
    this.body.animate(next, now);
    for (const glyph of this.glyphs) glyph.node.animate(next, now);
    // (AnimatePresence around the ripple: it mounts as a chorus word turns active and fades out when it is not)
    if (this.input.isChorus && next === 'active') {
      const opacity = new MotionProp('opacity', 0.8);
      const scale = new MotionProp('scale', 0.2);
      const transition = { duration: 0.5, ease: 'easeOut' };
      opacity.to(0, transition, now);
      scale.to(this.rippleScale, transition, now);
      this.ripple = { opacity, scale, leaving: false };
    } else if (was === 'active' && this.ripple && !this.ripple.leaving) {
      this.ripple.leaving = true;
      this.ripple.opacity.to(0, undefined, now);
    }
  }

  /** Still moving at `now` (a frame is needed for it). */
  moving(now: number) {
    return this.layout.moving(now) || this.body.moving(now) || this.glyphs.some((g) => g.node.moving(now));
  }

  /** Draws the word with its layout box's top left at (x, y) in the current transform (the line's space), under
   *  `state` (its line's opacity and blur). */
  draw(g: CanvasRenderingContext2D, x: number, y: number, now: number, state: GlowDrawState) {
    const { width, font, activeColor } = this.input;
    const h = this.height;
    const opacity = this.layout.get('opacity', now, 1);
    const alpha = state.alpha * opacity;
    if (alpha <= 0.002) return;
    g.save();
    // (framer-motion's transform: translate, then scale and rotate about the box's centre)
    g.translate(x + width / 2 + this.layout.get('x', now, 0), y + h / 2 + this.layout.get('y', now, 0));
    const scale = this.layout.get('scale', now, 1);
    g.scale(scale, scale);
    g.rotate((this.layout.get('rotate', now, 0) * Math.PI) / 180);
    g.font = font;
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    const k = deviceScale(g);
    const baseline = baselineOf(g, font, h) - h / 2;
    const left = -width / 2;

    // glow layer: transparent glyphs casting the halo, faded by opacity
    for (const glyph of this.glyphs) {
      const glowAlpha = alpha * glyph.node.get('opacity', now, 0);
      if (glowAlpha <= 0.002) continue;
      const color = String(glyph.node.get('color', now, 'transparent'));
      const radii = shadowRadii(glyph.node.get('textShadow', now, 'none'));
      const halo = radii.length ? activeColor : color;
      for (const radius of radii) {
        const sigma = Math.hypot(state.sigma, (radius / SHADOW_RADIUS_PER_SIGMA) * k);
        fillBlurred(g, glyph.text, left + glyph.dx, baseline, halo, glowAlpha, sigma);
      }
      if (!radii.length && color !== 'transparent')
        fillBlurred(g, glyph.text, left + glyph.dx, baseline, color, glowAlpha, state.sigma);
    }

    // chorus ripple (under the body, over the glow)
    if (this.ripple) {
      const rippleAlpha = alpha * Number(this.ripple.opacity.get(now));
      if (rippleAlpha > 0.002) {
        const r = ((h * RIPPLE_HEIGHTS) / 2) * Number(this.ripple.scale.get(now));
        g.globalAlpha = Math.min(1, rippleAlpha);
        g.lineWidth = 1;
        shadowOnly(g, activeColor, Math.hypot(state.sigma, k), (dx) => {
          g.beginPath();
          g.arc(dx, 0, r, 0, Math.PI * 2);
          g.stroke();
        });
      } else if (this.ripple.leaving || !this.ripple.opacity.moving(now)) this.ripple = null;
    }

    // body
    const bodyColor = String(this.body.get('color', now, this.input.baseColor));
    const sigma = Math.hypot(state.sigma, blurOf(this.body.get('filter', now, 'none')) * k);
    fillBlurred(g, this.input.word.text, left, baseline, bodyColor, alpha, sigma);
    g.restore();
    g.globalAlpha = 1;
  }
}

const measurers = new Map<string, (text: string) => number>();
let measureContext: CanvasRenderingContext2D | null = null;

/** The width of a run in `font` (CSS px), cached per font. */
export function measurer(font: string) {
  let measure = measurers.get(font);
  if (!measure) {
    measureContext ??= document.createElement('canvas').getContext('2d')!;
    const cache = new Map<string, number>();
    measure = (text: string) => {
      let width = cache.get(text);
      if (width === undefined) {
        measureContext!.font = font;
        width = measureContext!.measureText(text).width;
        cache.set(text, width);
      }
      return width;
    };
    measurers.set(font, measure);
    if (measurers.size > 16) measurers.delete(measurers.keys().next().value!);
  }
  return measure;
}

const baselines = new Map<string, number>();

/** Where a line box `h` tall puts the alphabetic baseline of `font`: CSS centres the font's ascent plus descent in
 *  the line box. */
export function baselineOf(g: CanvasRenderingContext2D, font: string, h: number) {
  const key = `${font}|${h}`;
  let y = baselines.get(key);
  if (y === undefined) {
    const m = g.measureText('Hg');
    const ascent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent;
    const descent = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent;
    y = (h - (ascent + descent)) / 2 + ascent;
    baselines.set(key, y);
    if (baselines.size > 64) baselines.delete(baselines.keys().next().value!);
  }
  return y;
}
