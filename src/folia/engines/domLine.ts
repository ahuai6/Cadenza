// What Folia's DOM line styles (classic 流光, partita 云阶) share once redrawn on a canvas: the lyric area (70vh with 2rem
// padding, centred in the frame) and its breathing float, the line playing in it under AnimatePresence popLayout (the
// new line enters with its container's initial → animate, the old one leaves with its exit where it stood), the
// theme's font waited for, the canvas at the frame's size and the frame's fade. Each style lays out and draws its line.
import type { Line } from '../vendor/types';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../vendor/utils/fontStacks';
import {
  getGlowWordLineContainerMotion,
  resolveGlowWordRenderProfile,
} from '../vendor/components/visualizer/glowWordTiming';
import type { WorldLayer } from '../../core/layer';
import { blurOf, loopKeyframes, MotionNode, type Target } from '../motion';
import { REM_PX } from '../cssLength';
import type { GlowDrawState } from './glowWord';
import { lineIndexAt } from './lineIndex';
import { SubpixelText } from './subpixel';
import type { FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

/** The lyric area: 70vh tall with 2rem padding. */
export const AREA_HEIGHT = 0.7;
export const AREA_PADDING = 2 * REM_PX;
/** Never shrink a line below this share of its size, and a hair more than the ratio (useOverlapFit). */
export const MIN_FIT = 0.5;
export const FIT_SLACK = 0.98;

/** The breathing float per intensity (upstream's configByIntensity): its reach (px) and period (s). */
const FLOAT_BY_INTENSITY = {
  calm: { distance: 10, duration: 8.5 },
  normal: { distance: 14, duration: 7 },
  chaotic: { distance: 18, duration: 5.8 },
} as const;

/** A font size as upstream's clamp(min rem, vw, max rem) at a frame `width` px wide. */
export const clampFont = (minRem: number, vw: number, maxRem: number, width: number) =>
  Math.max(minRem * REM_PX, Math.min((vw * width) / 100, maxRem * REM_PX));

/** the room around a line's box its words may draw in (their turns, offsets and glow), in the box's heights */
const LINE_PAD = 1.5;

/** A line on screen: its box in the frame (CSS px), its container's motion, and how it updates and draws. */
export interface ShownLine {
  key: number;
  box: { x: number; y: number; w: number; h: number };
  container: MotionNode;
  leaving: boolean;
  /** its words' states at song time `t` (they keep changing while it leaves) */
  update(t: number, now: number): void;
  /** draws it with its box's top left at the origin of the current transform */
  draw(g: CanvasRenderingContext2D, now: number, state: GlowDrawState): void;
}

export interface DomLineOptions extends FoliaEngineSpec {
  tuning?: Record<string, unknown>;
}

export abstract class DomLineEngine implements FoliaEngine {
  abstract readonly id: string;
  protected readonly canvas = document.createElement('canvas');
  protected readonly g = this.canvas.getContext('2d')!;
  /** each line set in at its sub-pixel place (the breathing float and a leaving line move slowly: subpixel.ts) */
  private readonly smooth = new SubpixelText();
  protected readonly lines: Line[];
  protected W = 0;
  protected H = 0;
  private px = 1;
  private shown: ShownLine[] = [];
  private shownIndex = -2;
  private sizeKey = '';
  private fontReady = false;
  private destroyed = false;

  constructor(protected readonly spec: DomLineOptions) {
    this.lines = spec.lines;
  }

  get ready() {
    return true;
  }

  get hasLyrics() {
    return this.lines.length > 0;
  }

  protected get fontStack() {
    return resolveThemeFontStack(this.spec.theme);
  }

  protected get fontWeight() {
    return resolveThemeFontWeight(this.spec.theme, 700);
  }

  /** The line laid out in a frame W × H and made, its container sent from its initial to its animate at `now`. */
  protected abstract enter(line: Line, now: number): ShownLine;
  /** What the layout is made from beyond the frame's size (a change lays the line out again). */
  protected abstract layoutKey(): string;
  /** The breathing float's strength (0 = none). */
  protected abstract floatMultiplier(): number;

  /** The line's container motion (its initial, animate and exit), as GlowWord's line timing gives it. */
  protected containerFor(line: Line, now: number) {
    const motion = getGlowWordLineContainerMotion(resolveGlowWordRenderProfile(line));
    const container = new MotionNode({}, null, motion.initial as Target, { opacity: 1, scale: 1, filter: 'none' });
    container.to(motion.animate as Target, now);
    return container;
  }

  /** The line playing at `t` on screen: a new one enters, the one it replaces leaves where it stood. */
  private follow(t: number, now: number) {
    const index = lineIndexAt(this.lines, t);
    if (index === this.shownIndex) return;
    this.shownIndex = index;
    const line = index >= 0 ? this.lines[index] : null;
    for (const shown of this.shown) {
      if (shown.leaving) continue;
      shown.leaving = true;
      const old = this.lines.find((l) => l.startTime === shown.key) ?? null;
      shown.container.to(getGlowWordLineContainerMotion(resolveGlowWordRenderProfile(old)).exit as Target, now);
    }
    if (line) this.shown.push(this.enter(line, now));
  }

  private resize(f: FoliaEngineFrame) {
    const px = Math.min(2, f.px);
    const width = Math.max(1, Math.round(f.W * px));
    const height = Math.max(1, Math.round(f.H * px));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.W = f.W;
    this.H = f.H;
    this.px = px;
    const key = `${f.W}|${f.H}|${this.spec.fontScale}|${this.layoutKey()}`;
    if (key !== this.sizeKey) {
      // (a new size or layout setting lays the line out again in place, as a re-render does)
      this.sizeKey = key;
      this.shown = [];
      this.shownIndex = -2;
    }
  }

  /** The clock the motion runs on: the screen's, or song time for an export (so a frame always comes out the same). */
  private now(f: FoliaEngineFrame) {
    return f.purpose === 'offline' ? f.t : performance.now() / 1000;
  }

  private draw(f: FoliaEngineFrame) {
    const now = this.now(f);
    const g = this.g;
    this.follow(f.t, now);
    for (const shown of this.shown) shown.update(f.t, now);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    // the lyric area's breathing float, about its centre
    const multiplier = this.floatMultiplier();
    let floatY = 0;
    let floatScale = 1;
    if (multiplier > 0 && !this.spec.still) {
      const { distance, duration } =
        FLOAT_BY_INTENSITY[this.spec.theme.animationIntensity] ?? FLOAT_BY_INTENSITY.normal;
      const reach = distance * multiplier;
      floatY = loopKeyframes([0, -reach, 0, reach * 0.45, 0], duration, now);
      floatScale = loopKeyframes([1, 1 + 0.01 * multiplier, 1, 1 - 0.005 * multiplier, 1], duration, now);
    }
    const cx = this.W / 2;
    const cy = this.H / 2;
    for (const shown of this.shown) {
      const opacity = shown.container.get('opacity', now, 1);
      if (opacity <= 0.002) continue;
      const scale = shown.container.get('scale', now, 1);
      const blur = blurOf(shown.container.get('filter', now, 'none'));
      g.setTransform(this.px, 0, 0, this.px, 0, 0);
      g.translate(cx, cy + floatY);
      g.scale(floatScale, floatScale);
      g.translate(shown.box.x + shown.box.w / 2 - cx, shown.box.y + shown.box.h / 2 - cy);
      g.scale(scale, scale);
      g.translate(-shown.box.w / 2, -shown.box.h / 2);
      const state = { alpha: opacity, sigma: blur * this.px * floatScale * scale };
      // (room around the line's box for its words' turns, offsets and glow)
      const pad = shown.box.h * LINE_PAD + 120;
      this.smooth.draw(g, { x: 0, y: 0, w: shown.box.w, h: shown.box.h }, pad, (h) => shown.draw(h, now, state));
    }
    // (a line that has left is let go)
    this.shown = this.shown.filter(
      (s) => !s.leaving || s.container.moving(now) || s.container.get('opacity', now, 1) > 0.002,
    );
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    if (this.destroyed || !this.hasLyrics) return;
    if (!this.fontReady) {
      // (the theme's font, waited for a moment so the first line is laid out in it)
      const load = document.fonts.load(`${this.fontWeight} 48px ${this.fontStack}`).catch(() => []);
      await Promise.race([load, new Promise((r) => setTimeout(r, 400))]);
      this.fontReady = true;
      if (signal.aborted || this.destroyed) return;
    }
    this.resize(f);
    this.draw(f);
  }

  render(f: FoliaEngineFrame): WorldLayer | null {
    if (this.destroyed || !this.hasLyrics) return null;
    this.resize(f);
    this.draw(f);
    if (f.alpha < 1) {
      this.g.globalCompositeOperation = 'destination-in';
      this.g.globalAlpha = f.alpha;
      this.g.fillRect(0, 0, this.canvas.width, this.canvas.height);
      this.g.globalCompositeOperation = 'source-over';
      this.g.globalAlpha = 1;
    }
    return { source: this.canvas, width: this.canvas.width, height: this.canvas.height };
  }

  abstract setTuning(tuning: Record<string, unknown>): void;

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.shown = [];
    this.smooth.dispose();
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
