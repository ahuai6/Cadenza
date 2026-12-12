// Tilt (倾诉) on Cadenza's engine: Folia's close, whispered style — the line broken into one to four rows, one of them
// sometimes set large in light italic with its glyphs staggered up and down; rows appear in order as they are reached,
// glyph by glyph, each glyph swelling as it is sung. Upstream is React and framer-motion (tilt/VisualizerTilt.tsx); its
// layout and timing functions are vendored from that file as they are (the frame's width in place of the window's),
// and this redraws the rest on a 2D canvas step for step: the rows' column with its gaps, each row's entry and exit,
// each glyph's fade, stagger and pulse. Subtitles and the waiting text are Cadenza's.
import type { Line, TiltColorScheme, TiltTuning } from '../vendor/types';
import { DEFAULT_TILT_TUNING } from '../vendor/types';
import { getLineRenderEndTime } from '../vendor/utils/lyrics/renderHints';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../vendor/utils/fontStacks';
import {
  buildCharTimings,
  buildTiltLayout,
  findSegmentWordRange,
  getCharPulseIntensity,
  GRAPHEME_SEGMENTER,
  tiltViewport,
  type CharTiming,
  type TiltSegment,
} from '../vendor/components/visualizer/tilt/VisualizerTilt';
import type { WorldLayer } from '../../core/layer';
import { MotionNode, type Target } from '../motion';
import { REM_PX } from '../cssLength';
import { measurer } from './glowWord';
import { lineIndexAt } from './lineIndex';
import { SubpixelText } from './subpixel';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

const D = DEFAULT_TILT_TUNING;
/** Tilt's settings on the style pages (upstream's TiltSettingsPanel in its order). */
export const TILT_PARAMS: EngineParam[] = [
  {
    key: 'splitProbability',
    label: 'eng.tlSplit',
    kind: 'range',
    min: 0,
    max: 1,
    step: 0.05,
    def: D.splitProbability,
    group: 'style',
  },
  {
    key: 'tiltStyleProbability',
    label: 'eng.tlItalic',
    kind: 'range',
    min: 0,
    max: 1,
    step: 0.05,
    def: D.tiltStyleProbability,
    group: 'style',
  },
  {
    key: 'colorScheme',
    label: 'eng.tlColors',
    kind: 'select',
    options: [
      ['default', 'eng.tlColors.default'],
      ['swap', 'eng.tlColors.swap'],
      ['accentAll', 'eng.tlColors.accentAll'],
      ['primaryAll', 'eng.tlColors.primaryAll'],
    ],
    def: D.colorScheme ?? 'default',
    group: 'style',
  },
];

const unit = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback;
const SCHEMES: TiltColorScheme[] = ['default', 'swap', 'accentAll', 'primaryAll'];
const tiltTuningOf = (t: Record<string, unknown> | undefined): TiltTuning => ({
  splitProbability: unit(t?.splitProbability, D.splitProbability),
  tiltStyleProbability: unit(t?.tiltStyleProbability, D.tiltStyleProbability),
  colorScheme: SCHEMES.includes(t?.colorScheme as TiltColorScheme)
    ? (t!.colorScheme as TiltColorScheme)
    : (D.colorScheme ?? 'default'),
});

/** upstream's row and glyph curve: cubic-bezier(0.25, 0.46, 0.45, 0.94) */
const EASE = [0.25, 0.46, 0.45, 0.94];
/** The rows' gap (gap-y-3, gap-y-4 from the sm breakpoint) and that breakpoint (CSS px). */
const ROW_GAP = 0.75 * REM_PX;
const ROW_GAP_SM = REM_PX;
const SM = 640;
/** A short last row is set this much larger; a glyph swells this much at its peak (normal row, tilted row). */
const SHORT_LAST_BOOST = 1.18;
const PULSE_NORMAL = 0.15;
const PULSE_TILT = 0.18;

interface Glyph {
  text: string;
  space: boolean;
  /** its box's left in the row and its width (CSS px) */
  x: number;
  w: number;
  timing: CharTiming | undefined;
  node: MotionNode;
}

/** One row: its glyphs laid out at its font, its own motion, shown or not. */
class Row {
  readonly width: number;
  readonly height: number;
  readonly node: MotionNode;
  private readonly glyphs: Glyph[];
  private visible = false;

  constructor(
    readonly segment: TiltSegment,
    private readonly font: string,
    fontPx: number,
    private readonly color: string,
    yOffset: number,
    readonly start: number,
    end: number,
    line: Line,
  ) {
    const tilt = segment.isTilt;
    const tracking = (tilt ? 0.15 : 0.08) * fontPx;
    this.height = fontPx * (tilt ? 1.25 : 1.35);
    const measure = measurer(font);
    const timings = buildCharTimings(segment.charOffset, segment.text, start, end, line);
    let x = 0;
    let visual = 0;
    this.glyphs = [...GRAPHEME_SEGMENTER.segment(segment.text)].map(({ segment: text }) => {
      const space = /^\s+$/.test(text);
      // (an inline-block glyph: its advance and the letter spacing after it; a space at least 0.25em, 0.35em tilted)
      let w = measure(space ? ' ' : text) + tracking;
      if (space) w = Math.max(w, (tilt ? 0.35 : 0.25) * fontPx);
      const ci = visual;
      if (!space) visual += 1;
      const stagger = tilt && !space ? (ci % 2 === 0 ? -1 : 1) : 0;
      const hidden = { opacity: 0, y: stagger * yOffset * 2 };
      const node = new MotionNode(
        {
          hidden: { ...hidden, transition: { duration: 0.5, delay: 0, ease: EASE } },
          shown: {
            opacity: 1,
            y: stagger * yOffset,
            transition: { duration: 0.5, delay: space ? 0 : ci * (tilt ? 0.05 : 0.04), ease: EASE },
          },
        },
        null,
        hidden,
      );
      const glyph = { text, space, x, w, timing: space ? undefined : timings[ci], node };
      x += w;
      return glyph;
    });
    this.width = x;
    const initial = tilt ? { opacity: 0, y: 24, scale: 0.92 } : { opacity: 0, y: 20 };
    const transition = { duration: tilt ? 0.6 : 0.55, ease: EASE };
    this.node = new MotionNode(
      {
        hidden: { ...initial, transition },
        shown: { opacity: 1, y: 0, ...(tilt ? { scale: 1 } : {}), transition },
        exit: tilt ? { opacity: 0, y: -16, scale: 0.95, transition } : { opacity: 0, y: -12, transition },
      },
      null,
      initial,
      { scale: 1 },
    );
  }

  /** Shown or hidden at `now` (its glyphs follow, each with its own delay). */
  show(visible: boolean, now: number) {
    if (visible === this.visible) return;
    this.visible = visible;
    this.node.animate(visible ? 'shown' : 'hidden', now);
    for (const g of this.glyphs) g.node.animate(visible ? 'shown' : 'hidden', now);
  }

  leave(now: number) {
    this.node.animate('exit', now);
  }

  draw(
    g: CanvasRenderingContext2D,
    smooth: SubpixelText,
    cx: number,
    top: number,
    t: number,
    now: number,
    alpha: number,
  ) {
    const opacity = alpha * this.node.get('opacity', now, 0);
    if (opacity <= 0.002) return;
    const scale = this.node.get('scale', now, 1);
    g.save();
    g.translate(cx, top + this.height / 2 + this.node.get('y', now, 0));
    g.scale(scale, scale);
    g.translate(-this.width / 2, -this.height / 2);
    g.font = this.font;
    g.letterSpacing = '0px';
    const m = g.measureText('Hg');
    const baseline = (this.height - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent;
    g.fillStyle = this.color;
    const pulse = this.segment.isTilt ? PULSE_TILT : PULSE_NORMAL;
    // (the row set in at its sub-pixel place: it slides slowly — subpixel.ts)
    smooth.draw(g, { x: 0, y: 0, w: this.width, h: this.height }, this.height, (h) => {
      for (const glyph of this.glyphs) {
        if (glyph.space) continue;
        const a = opacity * glyph.node.get('opacity', now, 0);
        if (a <= 0.002) continue;
        // (the glyph's swell while it is sung: upstream's charScale, about its box's centre)
        const s = this.visible && glyph.timing ? 1 + getCharPulseIntensity(t, glyph.timing) * pulse : 1;
        h.save();
        h.translate(glyph.x + glyph.w / 2, this.height / 2 + glyph.node.get('y', now, 0));
        h.scale(s, s);
        h.globalAlpha = Math.min(1, a);
        h.fillText(glyph.text, -glyph.w / 2, baseline - this.height / 2);
        h.restore();
      }
    });
    g.restore();
  }
}

/** A line on screen: its rows, its own fade, whether it is leaving. */
interface Shown {
  line: Line;
  rows: Row[];
  starts: number[];
  gap: number;
  node: MotionNode;
  leaving: boolean;
}

export class TiltEngine implements FoliaEngine {
  readonly id = 'tilt';
  private readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private readonly smooth = new SubpixelText();
  private readonly lines: Line[];
  private tuning: TiltTuning;
  private shown: Shown[] = [];
  private shownIndex = -2;
  private sizeKey = '';
  private W = 0;
  private H = 0;
  private px = 1;
  private fontReady = false;
  private destroyed = false;

  constructor(private readonly spec: FoliaEngineSpec & { tuning?: Record<string, unknown> }) {
    this.lines = spec.lines;
    this.tuning = tiltTuningOf(spec.tuning);
  }

  get ready() {
    return true;
  }

  get hasLyrics() {
    return this.lines.length > 0;
  }

  /** The line's rows laid out at the frame's width, its fade in from `now`. */
  private enter(line: Line, now: number): Shown {
    const theme = this.spec.theme;
    tiltViewport.width = this.W;
    const layout = buildTiltLayout(line.fullText, line.startTime, this.tuning, theme, this.spec.fontScale);
    const stack = resolveThemeFontStack(theme);
    const base = this.spec.fontScale * layout.scaleMultiplier;
    const accent = theme.accentColor || theme.primaryColor;
    const colors = {
      default: { normal: theme.primaryColor, tilt: accent },
      swap: { normal: accent, tilt: theme.primaryColor },
      accentAll: { normal: accent, tilt: accent },
      primaryAll: { normal: theme.primaryColor, tilt: theme.primaryColor },
    }[this.tuning.colorScheme ?? 'default'];
    const tiltFontPx = Math.min(this.W * 0.06875 * base, 5.625 * REM_PX * base);
    const rows = layout.segments.map((segment) => {
      const { startWordIndex, endWordIndex } = findSegmentWordRange(
        segment.charOffset,
        segment.text,
        line.fullText,
        line.words,
      );
      const words = line.words.slice(startWordIndex, endWordIndex);
      const start = words.length ? words[0]!.startTime : line.startTime;
      const end = words.length ? words[words.length - 1]!.endTime : getLineRenderEndTime(line);
      const boost = segment.isShortLastLine ? SHORT_LAST_BOOST : 1;
      const k = segment.isTilt ? base : base * boost;
      const fontPx = Math.max(3.125 * k * REM_PX, Math.min((6.875 * k * this.W) / 100, 5.625 * k * REM_PX));
      const font = segment.isTilt
        ? `italic ${resolveThemeFontWeight(theme, 300)} ${fontPx}px ${stack}`
        : `${resolveThemeFontWeight(theme, 400)} ${fontPx}px ${stack}`;
      return new Row(
        segment,
        font,
        fontPx,
        segment.isTilt ? colors.tilt : colors.normal,
        tiltFontPx / 6,
        start,
        end,
        line,
      );
    });
    const node = new MotionNode({}, null, { opacity: 0 });
    node.to({ opacity: 1 }, now);
    return {
      line,
      rows,
      starts: rows.map((r) => r.start),
      gap: this.W >= SM ? ROW_GAP_SM : ROW_GAP,
      node,
      leaving: false,
    };
  }

  private follow(t: number, now: number) {
    const index = lineIndexAt(this.lines, t);
    if (index === this.shownIndex) return;
    this.shownIndex = index;
    for (const s of this.shown) {
      if (s.leaving) continue;
      s.leaving = true;
      s.node.to({ opacity: 0, transition: { duration: 0.45, ease: 'easeInOut' } } as Target, now);
      for (const row of s.rows) row.leave(now);
    }
    const line = index >= 0 ? this.lines[index] : null;
    if (line?.fullText) this.shown.push(this.enter(line, now));
  }

  /** Which rows are shown at `t`: those reached (a quarter second early), none before the line or past its end. */
  private reveal(s: Shown, t: number, now: number) {
    if (s.leaving) return;
    let target = -1;
    s.starts.forEach((start, i) => {
      if (t >= start - 0.25) target = i;
    });
    if (t < s.line.startTime - 0.1 || t > getLineRenderEndTime(s.line)) target = -1;
    s.rows.forEach((row, i) => row.show(i <= target, now));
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
      this.sizeKey = key;
      this.shown = [];
      this.shownIndex = -2;
    }
  }

  private draw(f: FoliaEngineFrame) {
    const now = f.purpose === 'offline' ? f.t : performance.now() / 1000;
    const g = this.g;
    this.follow(f.t, now);
    for (const s of this.shown) this.reveal(s, f.t, now);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.setTransform(this.px, 0, 0, this.px, 0, 0);
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    // (the lyric area is centred in the frame, and the rows' column in it)
    for (const s of this.shown) {
      const alpha = s.node.get('opacity', now, 1);
      if (alpha <= 0.002) continue;
      const total = s.rows.reduce((h, r) => h + r.height, 0) + s.gap * Math.max(0, s.rows.length - 1);
      let top = (this.H - total) / 2;
      for (const row of s.rows) {
        row.draw(g, this.smooth, this.W / 2, top, f.t, now, alpha);
        top += row.height + s.gap;
      }
    }
    this.shown = this.shown.filter((s) => !s.leaving || s.node.moving(now) || s.node.get('opacity', now, 1) > 0.002);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    if (this.destroyed || !this.hasLyrics) return;
    if (!this.fontReady) {
      const stack = resolveThemeFontStack(this.spec.theme);
      const load = Promise.all([
        document.fonts.load(`400 48px ${stack}`),
        document.fonts.load(`italic 300 48px ${stack}`),
      ]).catch(() => []);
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
    this.tuning = tiltTuningOf(tuning);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.shown = [];
    this.smooth.dispose();
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
