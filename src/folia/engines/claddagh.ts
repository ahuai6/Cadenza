// Claddagh (回环) on Cadenza's engine: Folia's ring style — each line laid along a slender ellipse tilted across the
// frame, the glyph being sung brought round to the front, largest and sharpest, the rest receding round the back
// smaller and blurred; the ring turns half a revolution to the next line on a spring and swells with the bass, and a
// short axis line through its centre pulses with the music. Upstream is React writing each glyph span's transform and
// style every frame (claddagh/VisualizerCladdagh.tsx, CladdaghRingLine.tsx); its timeline and spacing modules are
// vendored as they are, and this redraws the per-frame placement on a 2D canvas step for step: depth, focus,
// opacity fades, scale, tilt, blur, the sung colour with its flash and glow, the chorus stagger, the translation run
// under the line, the axis line, and the stage's entry. Subtitles are Cadenza's.
import type { CladdaghTuning, Line } from '../vendor/types';
import { DEFAULT_CLADDAGH_TUNING } from '../vendor/types';
import { buildLineGraphemeTimeline, splitLyricGraphemes } from '../vendor/utils/lyrics/graphemeTiming';
import {
  resolveThemeFontStack,
  resolveThemeFontWeight,
  resolveThemeTranslationFontStack,
} from '../vendor/utils/fontStacks';
import { colorWithAlpha, mixColors } from '../vendor/utils/colorMix';
import { buildWordColorRanges } from '../vendor/components/visualizer/wordColoring';
import { getRecentCompletedLine } from '../vendor/components/visualizer/runtime';
import {
  adjustCladdaghTimeline,
  clamp,
  getLinePlaybackProgress,
  getLineWordOffset,
  getVisualLength,
} from '../vendor/components/visualizer/claddagh/claddaghTimeline';
import {
  CLADDAGH_BACK_FOLLOW_RATIO,
  CLADDAGH_BACK_ORBIT_FOLLOW_RATIO,
  CLADDAGH_LETTER_SPACING_EM,
  CLADDAGH_NEXT_LINE_ENTRY_LEAD_SECONDS,
  buildMeasuredSpacingInfo,
  normalizeReadableAngle,
} from '../vendor/components/visualizer/claddagh/claddaghLayout';
import type { WorldLayer } from '../../core/layer';
import { liveBands } from '../live';
import { MotionNode, MotionProp } from '../motion';
import { measurer, shadowOnly } from './glowWord';
import { lineIndexAt } from './lineIndex';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

const D = DEFAULT_CLADDAGH_TUNING;
/** How far the ring's centre may move, a share of the frame (upstream's CLADDAGH_POSITION_LIMIT_PERCENT). */
const POSITION_LIMIT = 40;
/** Claddagh's settings on the style pages (upstream's CladdaghSettingsPanel in its order and ranges). */
export const CLADDAGH_PARAMS: EngineParam[] = [
  {
    key: 'focusScaleRatio',
    label: 'eng.cdFocus',
    kind: 'range',
    min: 0,
    max: 1.5,
    step: 0.05,
    def: D.focusScaleRatio,
    group: 'style',
  },
  {
    key: 'radiusScale',
    label: 'eng.cdRadius',
    kind: 'range',
    min: 0.5,
    max: 1.5,
    step: 0.05,
    def: D.radiusScale,
    group: 'style',
  },
  {
    key: 'positionX',
    label: 'eng.cdX',
    kind: 'range',
    min: -POSITION_LIMIT,
    max: POSITION_LIMIT,
    step: 1,
    def: 0,
    group: 'style',
  },
  {
    key: 'positionY',
    label: 'eng.cdY',
    kind: 'range',
    min: -POSITION_LIMIT,
    max: POSITION_LIMIT,
    step: 1,
    def: 0,
    group: 'style',
  },
  {
    key: 'ellipseTiltDeg',
    label: 'eng.cdTilt',
    kind: 'range',
    min: 0,
    max: 60,
    step: 1,
    def: D.ellipseTiltDeg,
    group: 'style',
  },
  { key: 'showAxisLine', label: 'eng.cdAxis', kind: 'toggle', def: D.showAxisLine, group: 'style' },
  {
    key: 'letterSpacingOffset',
    label: 'eng.cdTracking',
    kind: 'range',
    min: -5,
    max: 20,
    step: 0.5,
    def: 0,
    group: 'style',
  },
  { key: 'showTranslation', label: 'eng.cdTranslation', kind: 'toggle', def: false, group: 'style' },
  {
    key: 'translationScale',
    label: 'eng.cdTrScale',
    kind: 'range',
    min: 0.5,
    max: 2,
    step: 0.05,
    def: 1,
    group: 'style',
    when: 'showTranslation',
  },
  {
    key: 'translationLetterSpacingOffset',
    label: 'eng.cdTrTracking',
    kind: 'range',
    min: -5,
    max: 20,
    step: 0.5,
    def: 0,
    group: 'style',
    when: 'showTranslation',
  },
];

const num = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const tuningOf = (t: Record<string, unknown> | undefined): CladdaghTuning => ({
  focusScaleRatio: num(t?.focusScaleRatio, 0, 1.5, D.focusScaleRatio),
  radiusScale: num(t?.radiusScale, 0.5, 1.5, D.radiusScale),
  ellipseTiltDeg: num(t?.ellipseTiltDeg, 0, 60, D.ellipseTiltDeg),
  showAxisLine: typeof t?.showAxisLine === 'boolean' ? t.showAxisLine : D.showAxisLine,
  letterSpacingOffset: num(t?.letterSpacingOffset, -5, 20, D.letterSpacingOffset),
  positionX: num(t?.positionX, -POSITION_LIMIT, POSITION_LIMIT, 0),
  positionY: num(t?.positionY, -POSITION_LIMIT, POSITION_LIMIT, 0),
  showTranslation: t?.showTranslation === true,
  translationScale: num(t?.translationScale, 0.5, 2, 1),
  translationLetterSpacingOffset: num(t?.translationLetterSpacingOffset, -5, 20, 0),
});

/** The lyric's size at scale 1 (CSS px) and the translation's against it. */
const BASE_FONT_PX = 72;
const TRANSLATION_FONT_RATIO = 0.5;
/** The ring's turn to the next line (framer-motion's animate on the line offset). */
const TURN = { type: 'spring', stiffness: 55, damping: 14, mass: 0.9 };
/** The stage's entry: opacity, scale and blur, 0.8 s on cubic-bezier(0.16, 1, 0.3, 1). */
const ENTRY = { duration: 0.8, ease: [0.16, 1, 0.3, 1] };
/** The axis line's box (CSS px) and how fast its chorus glow fades in or out (per second; upstream steps 0.05 a
 *  frame at 60 fps). */
const AXIS_W = 300;
const AXIS_H = 4;
const AXIS_GLOW_RATE = 3;

/** A value following its target on a spring, as framer-motion's useSpring does for the bands. */
class Follow {
  value = 0;
  private velocity = 0;
  constructor(
    private readonly stiffness: number,
    private readonly damping: number,
  ) {}
  step(target: number, dt: number) {
    // (semi-implicit Euler in steps of at most 1/240 s: stable at these stiffnesses)
    const n = Math.max(1, Math.ceil(dt * 240));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.velocity += (this.stiffness * (target - this.value) - this.damping * this.velocity) * h;
      this.value += this.velocity * h;
    }
    return this.value;
  }
}

interface Spacing {
  char: string;
  nominalAngle: number;
  startTime: number;
  endTime: number;
  scaleFactor: number;
  charColor?: string | null;
  /** its box's width (CSS px, its advance and the letter spacing after it) */
  w: number;
}

/** One line's glyphs on the ring, laid out once per size and tuning. */
interface RingLine {
  spacing: Spacing[];
  translation: Spacing[];
}

/** A glyph's look this frame, before it is drawn. */
interface GlyphDraw {
  x: number;
  y: number;
  angle: number;
  scale: number;
  opacity: number;
  color: string;
  /** device px sigma of its own blur */
  blur: number;
  /** its glow: [CSS px radius, colour] layers, outermost last */
  glow: [number, string][];
}

export class CladdaghEngine implements FoliaEngine {
  readonly id = 'claddagh';
  private readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private readonly work = document.createElement('canvas');
  private readonly w = this.work.getContext('2d')!;
  private readonly lines: Line[];
  private tuning: CladdaghTuning;
  private readonly ring = new Map<number, RingLine>();
  private activeSpacing: Spacing[] = [];
  private activeIndex = -2;
  private sizeKey = '';
  private W = 0;
  private H = 0;
  private px = 1;
  private readonly offset = new MotionProp('lineOffset', 0);
  private lastIndex = -2;
  private readonly stage = new MotionNode({}, null, { opacity: 0, scale: 0.96, filter: 'blur(4px)' });
  private entered = false;
  private readonly bass = new Follow(150, 25);
  private readonly vocal = new Follow(120, 24);
  private rawScale = false;
  private glowLevel = 0;
  private lastNow = -1;
  private fontReady = false;
  private destroyed = false;

  constructor(private readonly spec: FoliaEngineSpec & { tuning?: Record<string, unknown> }) {
    this.lines = spec.lines;
    this.tuning = tuningOf(spec.tuning);
  }

  get ready() {
    return true;
  }

  get hasLyrics() {
    return this.lines.length > 0;
  }

  private get fontPx() {
    return BASE_FONT_PX * this.spec.fontScale;
  }

  private get fontSpec() {
    const theme = this.spec.theme;
    return `${resolveThemeFontWeight(theme, 700)} ${this.fontPx}px ${resolveThemeFontStack(theme)}`;
  }

  private get translationFont() {
    const theme = this.spec.theme;
    const px = this.fontPx * TRANSLATION_FONT_RATIO * (this.tuning.translationScale ?? 1);
    return `${resolveThemeFontWeight(theme, 600)} ${px}px ${resolveThemeTranslationFontStack(theme)}`;
  }

  /** The ring's radius along its major axis (CSS px). */
  private get rx() {
    return (this.W > 0 ? Math.min(this.W * 0.44, 560) : 360) * this.tuning.radiusScale;
  }

  private get spacingScale() {
    return (1 + this.tuning.focusScaleRatio) / (1 + D.focusScaleRatio);
  }

  /** Glyph boxes: each glyph's advance plus its trailing letter spacing (an absolutely placed span's width). */
  private withWidths<T extends { char: string }>(items: T[], font: string, px: number) {
    const measure = measurer(font);
    return items.map((item) => ({ ...item, w: measure(item.char) + px * CLADDAGH_LETTER_SPACING_EM }));
  }

  private ringLine(index: number): RingLine {
    const cached = this.ring.get(index);
    if (cached) return cached;
    const line = this.lines[index]!;
    const theme = this.spec.theme;
    const timeline = adjustCladdaghTimeline(buildLineGraphemeTimeline(line), line);
    const ranges = buildWordColorRanges(line.fullText, theme.wordColors);
    let cursor = 0;
    const data = timeline.map((t) => {
      const start = cursor;
      cursor += t.char.length;
      const range = ranges.find((r) => start < r.endOffset && r.startOffset < cursor);
      return { ...t, charColor: range ? range.color : null };
    });
    const spacing = this.withWidths(
      buildMeasuredSpacingInfo(
        data,
        this.fontSpec,
        this.fontPx,
        this.rx,
        this.spacingScale,
        this.tuning.letterSpacingOffset,
      ),
      this.fontSpec,
      this.fontPx,
    );
    let translation: Spacing[] = [];
    const text = this.tuning.showTranslation ? line.translation?.trim() : '';
    if (text) {
      const px = this.fontPx * TRANSLATION_FONT_RATIO * (this.tuning.translationScale ?? 1);
      const items = splitLyricGraphemes(text).map((char) => ({ char, startTime: 0, endTime: 0 }));
      translation = this.withWidths(
        buildMeasuredSpacingInfo(
          items,
          this.translationFont,
          px,
          this.rx,
          1,
          this.tuning.translationLetterSpacingOffset ?? 0,
        ),
        this.translationFont,
        px,
      );
    }
    const laid = { spacing, translation };
    this.ring.set(index, laid);
    return laid;
  }

  private normalize(power: number) {
    if (!Number.isFinite(power)) return 0;
    if (power > 1) this.rawScale = true;
    return Math.max(0, Math.min(1, this.rawScale ? power / 255 : power));
  }

  private resize(f: FoliaEngineFrame) {
    const px = Math.min(2, f.px);
    const width = Math.max(1, Math.round(f.W * px));
    const height = Math.max(1, Math.round(f.H * px));
    for (const c of [this.canvas, this.work]) {
      if (c.width !== width || c.height !== height) {
        c.width = width;
        c.height = height;
      }
    }
    this.W = f.W;
    this.H = f.H;
    this.px = px;
    const key = `${f.W}|${f.H}|${this.spec.fontScale}|${JSON.stringify(this.tuning)}`;
    if (key !== this.sizeKey) {
      this.sizeKey = key;
      this.ring.clear();
      this.activeIndex = -2;
    }
  }

  /** The line in focus: the one playing, else the last one finished, else none (-1). */
  private focusIndex(t: number) {
    const current = lineIndexAt(this.lines, t);
    if (current !== -1) return current;
    const done = getRecentCompletedLine({ lines: this.lines, currentLineIndex: -1, currentTime: t });
    return done ? this.lines.indexOf(done) : -1;
  }

  private draw(f: FoliaEngineFrame) {
    const now = f.purpose === 'offline' ? f.t : performance.now() / 1000;
    const dt = this.lastNow < 0 ? 1 / 60 : Math.min(0.1, Math.max(0, now - this.lastNow));
    this.lastNow = now;
    const t = f.t;
    const tuning = this.tuning;
    const playing = f.playing && !this.spec.still;
    const bassPower = playing ? this.normalize(this.bass.step(liveBands.bass.get(), dt)) : 0;
    const vocalPower = playing ? this.normalize(this.vocal.step(liveBands.vocal.get(), dt)) : 0;
    if (!this.entered) {
      this.entered = true;
      this.stage.to({ opacity: 1, scale: 1, filter: 'blur(0px)', transition: ENTRY }, now);
    }

    // The ring's turn: half a revolution a line, on a spring; a jump of more than one line is not animated.
    const center = Math.max(-1, this.focusIndex(t));
    if (center !== this.lastIndex) {
      if (this.lastIndex === -2 || Math.abs(center - this.lastIndex) > 1) this.offset.set(center * Math.PI);
      else this.offset.to(center * Math.PI, TURN, now);
      this.lastIndex = center;
    }
    const base = center;
    if (base !== this.activeIndex) {
      this.activeIndex = base;
      this.activeSpacing = base >= 0 && this.lines[base] ? this.ringLine(base).spacing : [];
    }

    const g = this.w;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.work.width, this.work.height);
    const cx = this.W / 2 + ((tuning.positionX ?? 0) / 100) * this.W;
    const cy = this.H / 2 + ((tuning.positionY ?? 0) / 100) * this.H;
    if (tuning.showAxisLine) this.drawAxis(g, cx, cy, bassPower, vocalPower, center, dt);
    if (this.rx > 0 && this.lines.length) {
      const indices: number[] = [];
      for (let i = base - 1; i <= base + 2; i++) if (i >= 0 && i < this.lines.length) indices.push(i);
      if (!indices.length) indices.push(Math.max(0, Math.min(center, this.lines.length - 1)));
      const lineOffset = this.offset.get(now) as number;
      const power = playing ? this.normalize(this.bass.value) : 0;
      for (const index of indices) this.drawLine(g, index, center, base, lineOffset, power, t, cx, cy);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.filter = 'none';
  }

  private drawAxis(
    g: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    bassPower: number,
    vocalPower: number,
    center: number,
    dt: number,
  ) {
    const theme = this.spec.theme;
    const from = theme.primaryColor || '#ffffff';
    let to = theme.accentColor || '#ffffff';
    if (to === from && theme.secondaryColor) to = theme.secondaryColor;
    if (to === from) to = '#ffffff';
    const ratio = Math.min(1, Math.max(0, Math.max(bassPower, vocalPower) - 0.02) / 0.58);
    const mixed = mixColors(from, to, ratio, 0.2 + 0.75 * ratio);
    const bassSqr = bassPower * bassPower;
    const chorus = this.lines[center]?.isChorus ?? false;
    const target = chorus ? 1 : 0;
    const step = AXIS_GLOW_RATE * dt;
    this.glowLevel =
      Math.abs(target - this.glowLevel) > step ? this.glowLevel + Math.sign(target - this.glowLevel) * step : target;
    g.setTransform(this.px, 0, 0, this.px, 0, 0);
    g.translate(cx, cy);
    g.rotate(((90 - this.tuning.ellipseTiltDeg) * Math.PI) / 180);
    g.scale(1 + bassSqr * 1.5, 1 + bassSqr * 0.5);
    const grad = g.createLinearGradient(-AXIS_W / 2, 0, AXIS_W / 2, 0);
    // (CSS fades to `transparent` in premultiplied colour, so the ends keep the line's hue: the same colour at alpha 0)
    const clear = colorWithAlpha(mixed, 0);
    grad.addColorStop(0, clear);
    grad.addColorStop(0.2, mixed);
    grad.addColorStop(0.8, mixed);
    grad.addColorStop(1, clear);
    if (this.glowLevel > 0.001) {
      // (the chorus glow: a drop-shadow, whose blur is one sigma per px of its radius)
      const size = (4 + bassPower * 12) * this.glowLevel;
      g.shadowColor = colorWithAlpha(mixed, this.glowLevel);
      g.shadowBlur = 2 * size * this.px;
    }
    g.fillStyle = grad;
    g.fillRect(-AXIS_W / 2, -AXIS_H / 2, AXIS_W, AXIS_H);
    g.shadowColor = 'transparent';
    g.shadowBlur = 0;
  }

  /** One line's glyphs at this frame (upstream's RingLine handler, glyph for glyph). */
  private drawLine(
    g: CanvasRenderingContext2D,
    lineIndex: number,
    center: number,
    base: number,
    lineOffset: number,
    power: number,
    t: number,
    cx: number,
    cy: number,
  ) {
    const theme = this.spec.theme;
    const tuning = this.tuning;
    const line = this.lines[lineIndex]!;
    const { spacing, translation } = this.ringLine(lineIndex);
    if (!spacing.length) return;
    const intensity = theme.animationIntensity || 'normal';
    const [mult, maxScale] =
      intensity === 'calm' ? [0.08, 1.08] : intensity === 'chaotic' ? [0.95, 1.95] : [0.25, 1.25];
    const rx = this.rx * Math.min(1 + power * mult, maxScale);
    const upcoming = lineIndex > center;
    const entry = upcoming
      ? clamp(
          (t - (line.startTime - CLADDAGH_NEXT_LINE_ENTRY_LEAD_SECONDS)) / CLADDAGH_NEXT_LINE_ENTRY_LEAD_SECONDS,
          0,
          1,
        )
      : 0;
    const lineDiff = Math.abs(lineOffset - lineIndex * Math.PI) / Math.PI;

    // (a long line in focus fades and shrinks the next one as the ring turns, so the two do not overlap)
    const currentLen = this.lines[center] ? getVisualLength(this.lines[center]!.fullText) : 0;
    const targetLen = getVisualLength(line.fullText);
    let lengthFade = 1;
    let lengthScale = 1;
    if (lineIndex > center && currentLen > 10) {
      const strength = clamp((currentLen - 10) / 8, 0, 1) * clamp((targetLen - 5) / 5, 0.4, 1);
      const progress = clamp((lineDiff - 0.4) / 0.5, 0, 1);
      lengthFade = 1 - strength * progress;
      lengthScale = 1 - strength * 0.25 * progress;
    }
    const renderEnd = (l: Line | undefined, next: Line | undefined) =>
      l
        ? Math.max(
            l.renderHints?.renderEndTime ?? l.endTime,
            next ? next.startTime - CLADDAGH_NEXT_LINE_ENTRY_LEAD_SECONDS : l.endTime + 10,
          )
        : undefined;
    const activeEnd = renderEnd(this.lines[base], this.lines[base + 1]);
    const ownEnd = renderEnd(line, this.lines[lineIndex + 1])!;
    const activeWord = getLineWordOffset(this.activeSpacing, t, activeEnd);
    const ownWord = getLineWordOffset(spacing, t, ownEnd);
    const activeProgress = getLinePlaybackProgress(this.activeSpacing, t, activeEnd);
    const orbit = Math.PI * CLADDAGH_BACK_ORBIT_FOLLOW_RATIO * (1 - Math.pow(1 - activeProgress, 1.35));
    let wordOffset = ownWord;
    if (lineIndex >= center) {
      const follow = lineIndex > center ? 1 : clamp(lineDiff, 0, 1);
      wordOffset += (activeWord * CLADDAGH_BACK_FOLLOW_RATIO + orbit) * follow;
    }
    const rMinor = rx * 0.09;
    const rot = -((tuning.ellipseTiltDeg ?? 45) * Math.PI) / 180;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const activeFactor = Math.max(0, 1 - lineDiff);
    const maxVisible = rx * 0.48;
    const focusRatio = tuning.focusScaleRatio ?? 0.65;
    const baseColor = colorWithAlpha(theme.primaryColor, 0.55);
    const highlight = theme.accentColor || theme.primaryColor;

    /** Where a glyph at `angle` on this line sits, and how deep and focused it is. */
    const place = (nominal: number, lift: number, liftScaled: boolean) => {
      const psi = lineIndex * Math.PI + nominal - lineOffset - wordOffset;
      const dist = psi * rx;
      const curve = dist / rx;
      const localCos = Math.cos(curve);
      const depth = (localCos + 1) / 2;
      const depthScale = 0.22 + 0.98 * Math.pow(depth, 1.5);
      const rawX = Math.sin(curve) * rx * (0.35 + 0.65 * Math.pow(depth, 1.2));
      const rawY = localCos * rMinor + (liftScaled ? lift * depthScale : lift);
      const tx = Math.cos(curve) * rx;
      const ty = -Math.sin(curve) * rMinor;
      const tangent = normalizeReadableAngle((Math.atan2(tx * sin + ty * cos, tx * cos - ty * sin) * 180) / Math.PI);
      const focus = activeFactor * Math.pow(1 - Math.min(1, Math.abs(dist) / maxVisible), 1.8);
      let opacity = (0.35 + 0.65 * Math.pow(depth, 1.5) * (0.35 + 0.65 * focus)) * (0.68 + 0.32 * Math.pow(depth, 1.9));
      opacity *= clamp(2 - lineDiff, 0, 1);
      if (lineIndex < center) opacity *= Math.max(0, 1 - lineDiff);
      opacity *= lengthFade;
      if (upcoming) opacity *= 0.18 + 0.82 * entry;
      if (lineDiff > 0.02) {
        const threshold = 1 - 1.2 * clamp((lineDiff - 0.3) / 0.6, 0, 1);
        if (localCos > threshold) opacity *= clamp(1 - (localCos - threshold) / 0.15, 0, 1);
      }
      return {
        x: rawX * cos - rawY * sin,
        y: rawX * sin + rawY * cos,
        depth,
        depthScale,
        focus,
        opacity,
        angle: clamp(tangent * (0.4 + 0.6 * depth), -38, 38),
        blur: 8 * (1 - depth) * (1 - 0.5 * focus),
      };
    };

    const font = this.fontSpec;
    g.font = font;
    for (let i = 0; i < spacing.length; i++) {
      const item = spacing[i]!;
      const chorusLift = line.isChorus ? (i % 2 === 0 ? 1 : -1) * this.fontPx * (0.06 + power * 0.12) : 0;
      const p = place(item.nominalAngle, chorusLift, false);
      if (Number(p.opacity.toFixed(3)) === 0) continue;
      const scale = p.depthScale * (1 + focusRatio * p.focus) * lengthScale * (item.scaleFactor ?? 1);
      let progress = 0;
      if (t >= item.endTime) progress = 1;
      else if (t > item.startTime) {
        const dur = item.endTime - item.startTime;
        progress = dur > 0 ? (t - item.startTime) / dur : 1;
      }
      const baseGlow = line.isChorus ? (36 + power * 24) * Math.pow(p.focus, 1.5) : 24 * Math.pow(p.focus, 2);
      const sungColor = item.charColor || highlight;
      let color = baseColor;
      let alpha = 0.55;
      let flash = 0;
      if (progress >= 1) {
        color = sungColor;
        alpha = 1;
      } else if (progress > 0) {
        // (the colour snaps in almost at once, and the glow pops and decays: a camera flash)
        const k = Math.min(1, progress * 15);
        alpha = 0.55 + 0.45 * k;
        color = mixColors(baseColor, sungColor, k, alpha);
        if (progress < 0.4) flash = Math.pow(1 - progress / 0.4, 2) * 0.65;
      }
      const radius = baseGlow * (1 + flash);
      const fade = clamp((radius - 0.5) / 2, 0, 1);
      const glow: [number, string][] = [];
      if (radius > 0.5 && fade > 0.01) {
        const faded = mixColors(color, color, 0, alpha * fade);
        if (line.isChorus) {
          const inner = mixColors(color, theme.primaryColor || '#ffffff', 0.65, fade);
          glow.push([radius * 0.35, inner], [radius, faded], [radius * 1.6, faded]);
        } else glow.push([radius, faded]);
      }
      this.glyph(g, item, cx, cy, {
        x: p.x,
        y: p.y,
        angle: p.angle,
        scale,
        opacity: Number(p.opacity.toFixed(3)),
        color,
        blur: p.blur < 0.2 ? 0 : p.blur,
        glow,
      });
    }

    if (translation.length) {
      g.font = this.translationFont;
      const trPx = this.fontPx * TRANSLATION_FONT_RATIO * (tuning.translationScale ?? 1);
      const gap = this.fontPx * 0.62 * (1 + focusRatio * 0.5) + trPx * 0.8;
      const sung = getLinePlaybackProgress(spacing, t, ownEnd) * translation.length;
      for (let i = 0; i < translation.length; i++) {
        const item = translation[i]!;
        const p = place(item.nominalAngle, gap, true);
        const opacity = Number((p.opacity * 0.9).toFixed(3));
        if (opacity === 0) continue;
        const s = clamp(sung - i, 0, 1);
        this.glyph(g, item, cx, cy, {
          x: p.x,
          y: p.y,
          angle: p.angle,
          scale: p.depthScale * (1 + focusRatio * 0.35 * p.focus) * lengthScale * item.scaleFactor,
          opacity,
          color: s > 0 ? mixColors(baseColor, highlight, s, 0.55 + 0.3 * s) : baseColor,
          blur: p.blur < 0.2 ? 0 : p.blur,
          glow: [],
        });
      }
    }
  }

  /** Draws one glyph span: centred at the ring point, rotated and scaled about its box's centre, its glow layers
   *  behind it and its own blur over both (canvas shadows ignore the transform, so blurs are given in device px). */
  private glyph(g: CanvasRenderingContext2D, item: Spacing, cx: number, cy: number, d: GlyphDraw) {
    const k = this.px * d.scale;
    g.setTransform(this.px, 0, 0, this.px, 0, 0);
    g.translate(cx + d.x, cy + d.y);
    g.rotate((d.angle * Math.PI) / 180);
    g.scale(d.scale, d.scale);
    const m = g.measureText('Hg');
    const baseline = (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
    const x = -item.w / 2;
    g.globalAlpha = Math.min(1, d.opacity);
    g.letterSpacing = '0px';
    const blur = d.blur * k;
    // (text shadows paint last-listed first, under the glyph; the element's blur filter blurs them too)
    for (let i = d.glow.length - 1; i >= 0; i--) {
      const [radius, color] = d.glow[i]!;
      shadowOnly(g, color, Math.hypot((radius / 2) * k, blur), (dx) => g.fillText(item.char, x + dx, baseline));
    }
    if (blur < 0.05) {
      g.fillStyle = d.color;
      g.fillText(item.char, x, baseline);
    } else shadowOnly(g, d.color, blur, (dx) => g.fillText(item.char, x + dx, baseline));
  }

  /** The stage onto the output: its entry fade, scale and blur, the frame's own fade. */
  private composite(f: FoliaEngineFrame, now: number) {
    const opacity = (this.stage.get('opacity', now, 1) as number) * f.alpha;
    const scale = this.stage.get('scale', now, 1) as number;
    const blur = Number(/blur\(([\d.]+)px\)/.exec(String(this.stage.get('filter', now, 'blur(0px)')))?.[1] ?? 0);
    if (opacity >= 0.999 && Math.abs(scale - 1) < 1e-4 && blur < 0.01) return this.work;
    const g = this.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.globalAlpha = Math.max(0, Math.min(1, opacity));
    g.filter = blur >= 0.01 ? `blur(${blur * this.px}px)` : 'none';
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    g.translate(cw / 2, ch / 2);
    g.scale(scale, scale);
    g.drawImage(this.work, -cw / 2, -ch / 2);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.filter = 'none';
    g.globalAlpha = 1;
    return this.canvas;
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    if (this.destroyed || !this.hasLyrics) return;
    if (!this.fontReady) {
      const load = document.fonts.load(this.fontSpec.replace(/[\d.]+px/, '48px')).catch(() => []);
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
    const source = this.composite(f, f.purpose === 'offline' ? f.t : performance.now() / 1000);
    return { source, width: source.width, height: source.height };
  }

  setTuning(tuning: Record<string, unknown>) {
    this.tuning = tuningOf(tuning);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.ring.clear();
    for (const c of [this.canvas, this.work]) {
      c.width = 0;
      c.height = 0;
    }
  }
}
