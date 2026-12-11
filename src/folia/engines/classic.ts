// Classic (流光) on Cadenza's engine: Folia's baseline style — the line playing, its words spread loosely across the
// frame, each lighting as it is sung (a glow sweeping its glyphs, the body turning the accent colour, a ripple on
// chorus lines) and drifting on once passed. Upstream is React and framer-motion (classic/Visualizer.tsx); this
// redraws it on a 2D canvas step for step: the line's random-but-stable layout (its justify and align options, the
// word offsets, turns and scale, the spacing that keeps scaled words apart, the overlap fit), the line's flex-wrap
// rows, the entry and exit of a line (AnimatePresence popLayout: the old one leaves where it stood), the whole
// lyric area's breathing float and each word's GlowWord (engines/glowWord.ts). The motion runs on framer-motion's own
// generators (src/folia/motion.ts). Subtitles and the waiting text are Cadenza's.
import type { ClassicTuning, Line, Word } from '../vendor/types';
import { DEFAULT_CLASSIC_TUNING } from '../vendor/types';
import { buildDisplayWordsFromLayoutUnits, buildPostLyricLayoutUnits } from '../vendor/utils/lyrics/cjkSemanticLayout';
import { resolveLyricTextDirection } from '../vendor/utils/lyrics/textDirection';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../vendor/utils/fontStacks';
import { resolveWordColor } from '../vendor/components/visualizer/wordColoring';
import {
  getGlowWordLineContainerMotion,
  resolveGlowWordRenderProfile,
} from '../vendor/components/visualizer/glowWordTiming';
import { buildGlowWordLayoutVariants, glowWordBodyVariants } from '../vendor/components/visualizer/glowWordVariants';
import {
  getGlowWordOverflow,
  getGlowWordPairGap,
  GLOW_WORD_LINE_HEIGHT,
  measureGlowWordWidth,
  type GlowWordPlacement,
} from '../vendor/components/visualizer/glowWordOverlap';
import type { WorldLayer } from '../../core/layer';
import { blurOf, loopKeyframes, MotionNode, type Target, type Variants } from '../motion';
import { GlowWordSprite } from './glowWord';
import { lineIndexAt } from './lineIndex';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

const D = DEFAULT_CLASSIC_TUNING;
/** Classic's settings on the style pages (upstream's ClassicSettingsPanel in its order). */
export const CLASSIC_PARAMS: EngineParam[] = [
  { key: 'enableWordRotation', label: 'eng.clRotate', kind: 'toggle', def: D.enableWordRotation, group: 'style' },
  {
    key: 'useLegacyLayout',
    label: 'eng.clLayout',
    kind: 'select',
    options: [
      ['adaptive', 'eng.clLayout.adaptive'],
      ['legacy', 'eng.clLayout.legacy'],
    ],
    def: D.useLegacyLayout ? 'legacy' : 'adaptive',
    group: 'style',
  },
  {
    key: 'breathingFloatMultiplier',
    label: 'eng.clFloat',
    kind: 'range',
    min: 0,
    max: 2,
    step: 0.05,
    def: D.breathingFloatMultiplier,
    group: 'style',
  },
  {
    key: 'wordSpacing',
    label: 'eng.clSpacing',
    kind: 'range',
    min: 0,
    max: 2,
    step: 0.05,
    def: D.wordSpacing ?? 0.7,
    group: 'style',
  },
  { key: 'avoidOverlap', label: 'eng.avoidOverlap', kind: 'toggle', def: D.avoidOverlap ?? false, group: 'style' },
];

const zeroToTwo = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(2, Math.max(0, value)) : fallback;

/** upstream's resolveClassicTuning, from the style page's values (the layout is a select there) */
export const classicTuningOf = (t: Record<string, unknown> | undefined): ClassicTuning => ({
  enableWordRotation: typeof t?.enableWordRotation === 'boolean' ? t.enableWordRotation : D.enableWordRotation,
  breathingFloatMultiplier: zeroToTwo(t?.breathingFloatMultiplier, D.breathingFloatMultiplier),
  useLegacyLayout:
    t?.useLegacyLayout === undefined ? D.useLegacyLayout : t.useLegacyLayout === 'legacy' || t.useLegacyLayout === true,
  wordSpacing: zeroToTwo(t?.wordSpacing, D.wordSpacing ?? 0.7),
  avoidOverlap: typeof t?.avoidOverlap === 'boolean' ? t.avoidOverlap : (D.avoidOverlap ?? false),
});

/** CSS px per rem (the page's root size upstream). */
const REM = 16;
/** The lyric area: 70vh tall with 2rem padding, its line at most max-w-6xl wide. */
const AREA_HEIGHT = 0.7;
const AREA_PADDING = 32;
const LINE_MAX_WIDTH = 1152;
/** The line box's height when the overlap spacing does not set it (upstream's min-height 300px). */
const LINE_MIN_HEIGHT = 300;
/** Never shrink a line below this share of its size, and a hair more than the ratio (useOverlapFit). */
const MIN_FIT = 0.5;
const FIT_SLACK = 0.98;

/** The breathing float per intensity (upstream's configByIntensity): its reach (px) and period (s). */
const FLOAT_BY_INTENSITY = {
  calm: { distance: 10, duration: 8.5 },
  normal: { distance: 14, duration: 7 },
  chaotic: { distance: 18, duration: 5.8 },
} as const;

interface WordLayoutConfig {
  id: string;
  x: number;
  y: number;
  rotate: number;
  scale: number;
  marginRight: string;
  alignSelf: string;
  passedRotate: number;
  [key: string]: unknown;
}

interface LineLayoutConfig {
  justifyContent: string;
  alignItems: string;
  perspective: number;
  rowGap?: number;
  reachTop?: number;
  reachBottom?: number;
}

/** A line on screen: its words placed in its box, its container's motion, and whether it is on its way out. */
interface ShownLine {
  key: number;
  words: { sprite: GlowWordSprite; x: number; y: number }[];
  /** its box in the frame (CSS px) */
  box: { x: number; y: number; w: number; h: number };
  container: MotionNode;
  leaving: boolean;
}

/** A length as upstream writes the margins ('0.8rem', '12.3px'). */
const lengthPx = (value: string) => (value.endsWith('rem') ? parseFloat(value) * REM : parseFloat(value) || 0);

/** upstream's isCJK is unused by its layout; the font size is its CSS clamp() at the frame's width */
const pixelFontSize = (fontScale: number, width: number) =>
  Math.max(2.25 * fontScale * REM, Math.min((6 * fontScale * width) / 100, 4.5 * fontScale * REM));

export interface ClassicOptions extends FoliaEngineSpec {
  tuning?: Record<string, unknown>;
}

export class ClassicEngine implements FoliaEngine {
  readonly id = 'classic';
  private readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private readonly lines: Line[];
  private tuning: ClassicTuning;
  private shown: ShownLine[] = [];
  private shownIndex = -2;
  private sizeKey = '';
  private W = 0;
  private H = 0;
  private px = 1;
  private fontReady = false;
  private destroyed = false;

  constructor(private readonly spec: ClassicOptions) {
    this.lines = spec.lines;
    this.tuning = classicTuningOf(spec.tuning);
  }

  get ready() {
    return true;
  }

  get hasLyrics() {
    return this.lines.length > 0;
  }

  private get fontStack() {
    return resolveThemeFontStack(this.spec.theme);
  }

  private get fontWeight() {
    return resolveThemeFontWeight(this.spec.theme, 700);
  }

  /** The words a line shows (upstream's displayWords: its layout units, or its raw words in the legacy layout). */
  private displayWords(line: Line): Word[] {
    if (this.tuning.useLegacyLayout) return line.words;
    return buildDisplayWordsFromLayoutUnits(buildPostLyricLayoutUnits(line, { semantic: true, sticky: true }));
  }

  /** upstream's wordConfigs and lineConfig for `line` at a font size of `pxFontSize`, step for step. */
  private configure(line: Line, words: Word[], pxFontSize: number) {
    const theme = this.spec.theme;
    const tuning = this.tuning;
    const seed = line.startTime;
    const intensity = theme.animationIntensity;
    const isChaotic = intensity === 'chaotic';
    const isCalm = intensity === 'calm';
    const justifyOptions = isCalm
      ? ['justify-center']
      : ['justify-start', 'justify-center', 'justify-end', 'justify-around', 'justify-between'];
    const alignOptions = isCalm ? ['items-center'] : ['items-start', 'items-center', 'items-end'];
    const isInterlude = line.fullText === '......';
    const lineConfig: LineLayoutConfig = {
      justifyContent: isInterlude ? 'justify-center' : justifyOptions[Math.floor(seed % justifyOptions.length)]!,
      alignItems: alignOptions[Math.floor((seed * 2) % alignOptions.length)]!,
      perspective: isChaotic ? 500 + (seed % 500) : 1000,
    };
    const wordWidths = words.map((w) => measureGlowWordWidth(w.text, pxFontSize, this.fontStack, this.fontWeight));
    const baseSpread = isChaotic ? 60 : isCalm ? 0 : 20;
    const baseRotate = isChaotic ? 30 : isCalm ? 0 : 5;
    const rtl = resolveLyricTextDirection(line.fullText) === 'rtl';
    const avoidOverlap = Boolean(tuning.avoidOverlap) && !tuning.useLegacyLayout;
    let rowReachTop = 0;
    let rowReachBottom = 0;
    const placementOf = (i: number): Required<GlowWordPlacement> => {
      const random = (offset: number) => {
        const x = Math.sin(seed + i + offset) * 10000;
        return x - Math.floor(x);
      };
      return {
        width: wordWidths[i] ?? 0,
        pose: {
          scale: isChaotic ? 0.8 + random(4) * 0.6 : 1.1 + random(4) * 0.2,
          rotate: tuning.enableWordRotation ? (random(3) - 0.5) * baseRotate * 2 : 0,
          passedRotate: tuning.enableWordRotation ? (random(8) - 0.5) * 45 : 0,
        },
        offset: { x: (random(1) - 0.5) * baseSpread * 2, y: (random(2) - 0.5) * baseSpread * 2 },
      };
    };
    const wordConfigs: WordLayoutConfig[] = words.map((w, i) => {
      const wordSeed = seed + i;
      const random = (offset: number) => {
        const x = Math.sin(wordSeed + offset) * 10000;
        return x - Math.floor(x);
      };
      if (isInterlude) {
        return {
          id: `${w.text}-${i}-${seed}`,
          x: 0,
          y: (random(2) - 0.5) * 15,
          rotate: 0,
          scale: 1.5,
          marginRight: '3rem',
          alignSelf: 'center',
          passedRotate: 0,
        };
      }
      const placement = placementOf(i);
      const wordConfigScale = placement.pose.scale;
      const xVal = placement.offset.x;
      const yVal = placement.offset.y;
      let marginRight = isChaotic ? `${random(5) * 1.5}rem` : '0.8rem';
      if (!tuning.useLegacyLayout) {
        const w_i = wordWidths[i] ?? 0;
        const s_i = wordConfigScale * 1.4;
        let w_next = 0;
        let s_next = 1.0;
        let x_next = 0;
        if (i + 1 < words.length) {
          const next = placementOf(i + 1);
          s_next = next.pose.scale * 1.4;
          x_next = next.offset.x;
          w_next = next.width;
        }
        const spacingMultiplier = tuning.wordSpacing ?? 0.7;
        const gap = 0.05 * pxFontSize;
        const halfOverflow_i = (w_i * (s_i - 1)) / 2;
        const halfOverflow_next = (w_next * (s_next - 1)) / 2;
        const xOffsetDiff = rtl ? x_next - xVal : xVal - x_next;
        const calculatedMargin = (halfOverflow_i + halfOverflow_next + xOffsetDiff + gap) * spacingMultiplier;
        const minMargin = (isChaotic ? 0.08 * pxFontSize : 0.12 * pxFontSize) * spacingMultiplier;
        let finalMargin = Math.max(minMargin, calculatedMargin);
        if (avoidOverlap) {
          if (i + 1 < words.length) {
            const pairGap = getGlowWordPairGap(placement, placementOf(i + 1), pxFontSize, rtl ? 'rtl' : 'ltr');
            finalMargin = Math.max(finalMargin, pairGap + gap);
          }
          const overflow = getGlowWordOverflow(placement.width, pxFontSize, placement.pose, placement.offset);
          rowReachTop = Math.max(rowReachTop, overflow.top);
          rowReachBottom = Math.max(rowReachBottom, overflow.bottom);
        }
        marginRight = `${finalMargin.toFixed(1)}px`;
      }
      return {
        id: `${w.text}-${i}-${seed}`,
        x: xVal,
        y: yVal,
        rotate: placement.pose.rotate,
        scale: wordConfigScale,
        marginRight,
        alignSelf: isChaotic && random(6) > 0.7 ? (random(7) > 0.5 ? 'flex-start' : 'flex-end') : 'auto',
        passedRotate: placement.pose.passedRotate,
      };
    });
    if (avoidOverlap) {
      lineConfig.rowGap = Math.ceil(rowReachTop + rowReachBottom);
      lineConfig.reachTop = Math.ceil(rowReachTop);
      lineConfig.reachBottom = Math.ceil(rowReachBottom);
    }
    return { wordConfigs, lineConfig, wordWidths, rtl };
  }

  /** The line's flex-wrap rows in its box: each word's box (left, top) and the box's height, as the browser lays
   *  out a wrapping flex row of inline-blocks with their end margins. */
  private flow(
    widths: number[],
    margins: number[],
    lineConfig: LineLayoutConfig,
    innerWidth: number,
    wordHeight: number,
    rtl: boolean,
  ) {
    const rows: number[][] = [];
    let row: number[] = [];
    let used = 0;
    widths.forEach((width, i) => {
      const outer = width + margins[i]!;
      if (row.length && used + outer > innerWidth) {
        rows.push(row);
        row = [];
        used = 0;
      }
      row.push(i);
      used += outer;
    });
    if (row.length) rows.push(row);
    const gap = lineConfig.rowGap ?? 0;
    const padTop = lineConfig.reachTop ?? 0;
    const padBottom = lineConfig.reachBottom ?? 0;
    const content = rows.length * wordHeight + Math.max(0, rows.length - 1) * gap;
    const height = Math.max(content + padTop + padBottom, lineConfig.rowGap === undefined ? LINE_MIN_HEIGHT : 0);
    // (content-center: the rows sit in the middle of the box between its paddings)
    const top0 = padTop + (height - padTop - padBottom - content) / 2;
    const places: { x: number; y: number }[] = [];
    rows.forEach((indices, r) => {
      const outers = indices.map((i) => widths[i]! + margins[i]!);
      const total = outers.reduce((a, b) => a + b, 0);
      const free = innerWidth - total;
      let start = 0;
      let between = 0;
      switch (lineConfig.justifyContent) {
        case 'justify-end':
          start = free;
          break;
        case 'justify-center':
          start = free / 2;
          break;
        case 'justify-between':
          if (indices.length > 1 && free > 0) between = free / (indices.length - 1);
          break;
        case 'justify-around':
          if (free > 0) {
            between = free / indices.length;
            start = between / 2;
          } else start = free / 2;
          break;
      }
      let cursor = start;
      indices.forEach((i, n) => {
        const x = rtl ? innerWidth - cursor - widths[i]! : cursor;
        places[i] = { x, y: top0 + r * (wordHeight + gap) };
        cursor += outers[n]! + between;
      });
    });
    return { places, height };
  }

  /** The line laid out in the frame and its words made, entering at `now`. */
  private enter(line: Line, now: number): ShownLine {
    const theme = this.spec.theme;
    const words = this.displayWords(line);
    const innerWidth = Math.min(this.W - AREA_PADDING * 2, LINE_MAX_WIDTH);
    const available = this.H * AREA_HEIGHT - AREA_PADDING * 2;
    const avoid = Boolean(this.tuning.avoidOverlap) && !this.tuning.useLegacyLayout;
    // (the overlap fit: laid out, measured, shrunk until it fits the area, as useOverlapFit re-renders it)
    let fit = 1;
    let pxFontSize = 0;
    let built: ReturnType<ClassicEngine['configure']>;
    let flowed: ReturnType<ClassicEngine['flow']>;
    for (let pass = 0; ; pass++) {
      pxFontSize = pixelFontSize(this.spec.fontScale * fit, this.W);
      built = this.configure(line, words, pxFontSize);
      const margins = built.wordConfigs.map((c) => lengthPx(c.marginRight));
      flowed = this.flow(
        built.wordWidths,
        margins,
        built.lineConfig,
        innerWidth,
        pxFontSize * GLOW_WORD_LINE_HEIGHT,
        built.rtl,
      );
      const ratio = available / flowed.height;
      if (!avoid || !(ratio < 1) || pass >= 4) break;
      const next = Math.max(MIN_FIT, fit * ratio * FIT_SLACK);
      if (!(next < fit - 0.005)) break;
      fit = next;
    }
    const profile = resolveGlowWordRenderProfile(line)!;
    const layoutVariants = buildGlowWordLayoutVariants(
      theme.animationIntensity,
      this.tuning.enableWordRotation,
    ) as unknown as Variants;
    const font = `${this.fontWeight} ${pxFontSize}px ${this.fontStack}`;
    const motion = getGlowWordLineContainerMotion(profile);
    const container = new MotionNode({}, null, motion.initial as Target, { opacity: 1, scale: 1, filter: 'none' });
    container.to(motion.animate as Target, now);
    const box = {
      x: (this.W - innerWidth) / 2,
      y: (this.H - flowed.height) / 2,
      w: innerWidth,
      h: flowed.height,
    };
    return {
      key: line.startTime,
      box,
      container,
      leaving: false,
      words: words.map((word, i) => {
        const config = built.wordConfigs[i]!;
        const roll = Math.sin(line.startTime * 7.31 + i * 12.97) * 43758.5453;
        return {
          ...flowed.places[i]!,
          sprite: new GlowWordSprite({
            word,
            config,
            layoutVariants,
            bodyVariants: glowWordBodyVariants as unknown as Variants,
            baseColor: theme.primaryColor,
            activeColor: resolveWordColor(word.text, theme.wordColors, theme.accentColor),
            profile,
            isChorus: Boolean(line.isChorus),
            font,
            fontPx: pxFontSize,
            width: built.wordWidths[i] ?? 0,
            rippleRoll: roll - Math.floor(roll),
          }),
        };
      }),
    };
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
      const profile = resolveGlowWordRenderProfile(this.lines.find((l) => l.startTime === shown.key) ?? null);
      shown.container.to(getGlowWordLineContainerMotion(profile).exit as Target, now);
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
    const key = `${f.W}|${f.H}|${this.spec.fontScale}|${JSON.stringify(this.tuning)}`;
    if (key !== this.sizeKey) {
      // (a new size lays the line out again in place, as a re-render does)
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
    for (const shown of this.shown) for (const w of shown.words) w.sprite.update(f.t, now);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    // the lyric area's breathing float, about its centre
    const multiplier = this.tuning.breathingFloatMultiplier;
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
      const bx = shown.box.x + shown.box.w / 2;
      const by = shown.box.y + shown.box.h / 2;
      g.setTransform(this.px, 0, 0, this.px, 0, 0);
      g.translate(cx, cy + floatY);
      g.scale(floatScale, floatScale);
      g.translate(bx - cx, by - cy);
      g.scale(scale, scale);
      g.translate(-shown.box.w / 2, -shown.box.h / 2);
      const k = this.px * floatScale * scale;
      const state = { alpha: opacity, sigma: blur * k };
      for (const w of shown.words) w.sprite.draw(g, w.x, w.y, now, state);
    }
    // (a line that has left is let go)
    this.shown = this.shown.filter(
      (s) => !s.leaving || s.container.moving(now) || s.container.get('opacity', now, 1) > 0.002,
    );
    g.setTransform(1, 0, 0, 1, 0, 0);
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

  setTuning(tuning: Record<string, unknown>) {
    this.tuning = classicTuningOf(tuning);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.shown = [];
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
