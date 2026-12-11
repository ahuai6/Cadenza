// Partita (云阶) on Cadenza's engine: Folia's line as a staggered score — the line cut into uneven chunks stacked in a
// column, each chunk pushed left or right of the centre, sliding in from its side with a guide line under it as it is
// sung, its words lighting one by one (GlowWord, engines/glowWord.ts). Upstream is React and framer-motion
// (partita/VisualizerPartita.tsx, PartitaChunk.tsx); its layout (partitaLayout.ts) and its overlap spacing
// (partitaOverlap.ts) are vendored as they are, and this redraws the rest on a 2D canvas step for step: the column's
// flex layout (chunks centred, stacked with their margins, the column at least 24rem tall), each chunk's own motion
// and guide lines, the long-line density and the overlap fit. The lyric area, its float and the line's entry and exit
// are the DOM styles' shared stage (engines/domLine.ts).
import type { Line, PartitaTuning, Word } from '../vendor/types';
import { DEFAULT_PARTITA_TUNING } from '../vendor/types';
import { resolveLyricTextDirection } from '../vendor/utils/lyrics/textDirection';
import {
  getGlowWordActiveEndTime,
  resolveGlowWordRenderProfile,
  type GlowWordRenderProfile,
} from '../vendor/components/visualizer/glowWordTiming';
import { buildGlowWordLayoutVariants, glowWordBodyVariants } from '../vendor/components/visualizer/glowWordVariants';
import { GLOW_WORD_LINE_HEIGHT, measureGlowWordWidth } from '../vendor/components/visualizer/glowWordOverlap';
import {
  buildPartitaWordConfigs,
  getActiveColor,
  getOrBuildPartitaLayout,
  PARTITA_WORD_LAYOUT_STYLE,
  resolvePartitaTuning,
  type PartitaSequentialLayout,
  type WordLayoutConfig,
} from '../vendor/components/visualizer/partita/partitaLayout';
import {
  getPartitaOverlapSpacing,
  type PartitaRowSpacing,
} from '../vendor/components/visualizer/partita/partitaOverlap';
import { MotionNode, MotionProp, type Variants } from '../motion';
import { cssLength, REM_PX } from '../cssLength';
import { deviceScale, GlowWordSprite, type GlowDrawState, type GlowStatus } from './glowWord';
import { AREA_HEIGHT, AREA_PADDING, clampFont, DomLineEngine, FIT_SLACK, MIN_FIT, type ShownLine } from './domLine';
import type { EngineParam } from './types';

const D = DEFAULT_PARTITA_TUNING;
/** Partita's settings on the style pages (upstream's PartitaSettingsPanel in its order). */
export const PARTITA_PARAMS: EngineParam[] = [
  { key: 'showGuideLines', label: 'eng.ptGuides', kind: 'toggle', def: D.showGuideLines, group: 'style' },
  { key: 'useSemanticLayout', label: 'eng.ptSemantic', kind: 'toggle', def: D.useSemanticLayout, group: 'style' },
  {
    key: 'staggerMin',
    label: 'eng.ptStaggerMin',
    kind: 'range',
    min: 0,
    max: 180,
    step: 1,
    def: D.staggerMin,
    group: 'style',
  },
  {
    key: 'staggerMax',
    label: 'eng.ptStaggerMax',
    kind: 'range',
    min: 0,
    max: 180,
    step: 1,
    def: D.staggerMax,
    group: 'style',
  },
  { key: 'avoidOverlap', label: 'eng.avoidOverlap', kind: 'toggle', def: D.avoidOverlap ?? false, group: 'style' },
];

const partitaTuningOf = (t: Record<string, unknown> | undefined): PartitaTuning =>
  resolvePartitaTuning({
    showGuideLines: typeof t?.showGuideLines === 'boolean' ? t.showGuideLines : D.showGuideLines,
    useSemanticLayout: typeof t?.useSemanticLayout === 'boolean' ? t.useSemanticLayout : D.useSemanticLayout,
    staggerMin: typeof t?.staggerMin === 'number' ? t.staggerMin : D.staggerMin,
    staggerMax: typeof t?.staggerMax === 'number' ? t.staggerMax : D.staggerMax,
    avoidOverlap: typeof t?.avoidOverlap === 'boolean' ? t.avoidOverlap : D.avoidOverlap,
  });

/** The line at most max-w-5xl wide, at least 320px tall, its column at least 24rem tall, padded px-3 (CSS px). */
const LINE_MAX_WIDTH = 64 * REM_PX;
const LINE_MIN_HEIGHT = 320;
const COLUMN_MIN_HEIGHT = 24 * REM_PX;
/** A chunk's padding: 0.2rem above and below, 0.5rem either side. */
const CHUNK_PAD_Y = 0.2 * REM_PX;
const CHUNK_PAD_X = 0.5 * REM_PX;
/** Words are measured at this size and divided back down to em for the overlap spacing (upstream's own). */
const OVERLAP_MEASURE_PX = 100;
/** A guide line's colour while waiting and once passed (upstream's inline styles), its glow while active. */
const GUIDE_WAITING = 'rgba(255,255,255,0.14)';
const GUIDE_PASSED = 'rgba(255,255,255,0.22)';
const GUIDE_GLOW_BLUR = 10;

/** `color` at alpha 0x`hex` as upstream writes `${activeColor}45` (a hex colour; anything else as it is). */
const withHexAlpha = (color: string, hex: string) => (/^#[0-9a-f]{6}$/i.test(color) ? color + hex : color);

/** One chunk: its box in the line (CSS px), its words placed in it, its motion and guide lines. */
class ChunkSprite {
  status: GlowStatus = 'waiting';
  private readonly motion: MotionNode;
  private readonly guide: { scale: MotionProp; opacity: MotionProp };
  private readonly start: number;
  private readonly end: number;

  constructor(
    private readonly box: { x: number; y: number; w: number; h: number },
    private readonly words: { sprite: GlowWordSprite; x: number; y: number }[],
    private readonly config: WordLayoutConfig,
    private readonly guideLeft: boolean,
    private readonly showGuides: boolean,
    private readonly activeColor: string,
    chunkWords: Word[],
    private readonly profile: GlowWordRenderProfile,
  ) {
    this.start = chunkWords[0]!.startTime;
    this.end = getGlowWordActiveEndTime(chunkWords[chunkWords.length - 1]!, profile);
    // (no `initial`: it mounts at its waiting target)
    const target = this.target('waiting');
    this.motion = new MotionNode({}, null, target, {});
    this.guide = { scale: new MotionProp('scaleX', 0), opacity: new MotionProp('opacity', 0) };
  }

  private target(status: GlowStatus) {
    const c = this.config;
    return {
      opacity: status === 'waiting' ? 0 : 1,
      scale: status === 'waiting' ? 0.85 : 1,
      x: status === 'waiting' ? c.x + (this.guideLeft ? -40 : 40) : c.x,
      y: c.y,
      rotate: c.rotate,
    };
  }

  update(t: number, now: number) {
    let next: GlowStatus = 'waiting';
    if (t >= this.start - this.profile.wordLookahead && t <= this.end) next = 'active';
    else if (t > this.end) next = 'passed';
    if (next !== this.status) {
      this.status = next;
      const transition =
        next === 'active'
          ? { type: 'spring', stiffness: 200, damping: 20, opacity: { duration: 0.1 } }
          : { duration: 0.4, ease: 'easeOut' };
      this.motion.to({ ...this.target(next), transition }, now);
      const guideTransition = { duration: 0.4, ease: 'easeOut' };
      this.guide.scale.to(next === 'waiting' ? 0 : 1, guideTransition, now);
      this.guide.opacity.to(next === 'waiting' ? 0 : 1, guideTransition, now);
    }
    for (const w of this.words) w.sprite.update(t, now);
  }

  /** Its two guide lines (a vertical stroke growing up from below its corner, a rule growing along under it). */
  private drawGuides(g: CanvasRenderingContext2D, now: number, state: GlowDrawState, alpha: number) {
    const opacity = alpha * Number(this.guide.opacity.get(now));
    const grow = Number(this.guide.scale.get(now));
    if (opacity <= 0.002 || grow <= 0) return;
    const { w, h } = this.box;
    const color = this.status === 'active' ? this.activeColor : this.status === 'passed' ? GUIDE_PASSED : GUIDE_WAITING;
    const k = deviceScale(g);
    const glow = this.status === 'active';
    const rect = (x: number, y: number, rw: number, rh: number, glowHex: string) => {
      g.globalAlpha = Math.min(1, opacity);
      if (glow) {
        g.shadowColor = withHexAlpha(this.activeColor, glowHex);
        g.shadowBlur = GUIDE_GLOW_BLUR * k;
      }
      // (the line's blur, in canvas px as a canvas filter takes it)
      if (state.sigma > 0.05) g.filter = `blur(${state.sigma}px)`;
      g.fillStyle = color;
      g.fillRect(x, y, rw, rh);
      g.filter = 'none';
      g.shadowColor = 'transparent';
      g.shadowBlur = 0;
    };
    // (the vertical stroke: 32px tall from 16px below the box, scaled from its bottom)
    const vh = 32 * grow;
    const vx = this.guideLeft ? -8 : w + 8 - 1;
    rect(vx, h + 16 - vh, 1, vh, '45');
    // (the rule: the box's width plus 36px, from 16px outside its side, 8px below it, scaled from that side)
    const rw = (w + 36) * grow;
    const rx = this.guideLeft ? -16 : w + 16 - rw;
    rect(rx, h + 8 - 1, rw, 1, '35');
  }

  draw(g: CanvasRenderingContext2D, now: number, state: GlowDrawState) {
    const opacity = this.motion.get('opacity', now, 0);
    const alpha = state.alpha * opacity;
    if (alpha <= 0.002) return;
    const { x, y, w, h } = this.box;
    g.save();
    g.translate(x + w / 2 + this.motion.get('x', now, 0), y + h / 2 + this.motion.get('y', now, 0));
    const scale = this.motion.get('scale', now, 1);
    g.scale(scale, scale);
    g.rotate((this.motion.get('rotate', now, 0) * Math.PI) / 180);
    g.translate(-w / 2, -h / 2);
    if (this.showGuides) this.drawGuides(g, now, state, alpha);
    const inner = { alpha, sigma: state.sigma };
    for (const word of this.words) word.sprite.draw(g, word.x, word.y, now, inner);
    g.restore();
    g.globalAlpha = 1;
  }
}

export class PartitaEngine extends DomLineEngine {
  readonly id = 'partita';
  private tuning: PartitaTuning = partitaTuningOf(this.spec.tuning);
  private readonly layoutCache = new Map<string, PartitaSequentialLayout>();

  protected layoutKey() {
    return JSON.stringify(this.tuning);
  }

  protected floatMultiplier() {
    return 1;
  }

  setTuning(tuning: Record<string, unknown>) {
    this.tuning = partitaTuningOf(tuning);
  }

  /** avoidOverlap: every chunk's gaps, worked out once per line from its words measured in em (upstream's own). */
  private overlapSpacing(layout: PartitaSequentialLayout) {
    if (!this.tuning.avoidOverlap) return null;
    const theme = this.spec.theme;
    const spacing = new Map<string, PartitaRowSpacing>();
    for (const column of layout.columns) {
      const rows = column.words.map(({ displayWords, config }) => ({
        widthsEm: displayWords.map(
          (w) => measureGlowWordWidth(w.text, OVERLAP_MEASURE_PX, this.fontStack, this.fontWeight) / OVERLAP_MEASURE_PX,
        ),
        wordConfigs: buildPartitaWordConfigs(displayWords, config, theme.animationIntensity),
        config,
        rtl: resolveLyricTextDirection(displayWords.map((w) => w.text).join(' ')) === 'rtl',
      }));
      getPartitaOverlapSpacing(rows).forEach((rowSpacing, index) => {
        spacing.set(column.words[index]!.config.id, rowSpacing);
      });
    }
    return spacing;
  }

  protected enter(line: Line, now: number): ShownLine {
    const theme = this.spec.theme;
    const layout = getOrBuildPartitaLayout(this.layoutCache, line, theme, this.H, this.tuning);
    const spacing = this.overlapSpacing(layout);
    const profile = resolveGlowWordRenderProfile(line)!;
    const layoutVariants = buildGlowWordLayoutVariants(theme.animationIntensity) as unknown as Variants;
    const lineWidth = Math.min(this.W - AREA_PADDING * 2, LINE_MAX_WIDTH);
    const availableHeight = this.H * AREA_HEIGHT - AREA_PADDING * 2;
    const availableWidth = this.W - AREA_PADDING * 2;
    const rows = layout.columns.flatMap((column) => column.words);

    // (the chunks' boxes at a font size: the overlap fit shrinks it until the column fits the area)
    const measure = (fontPx: number) => {
      const wordH = fontPx * GLOW_WORD_LINE_HEIGHT;
      // (a chunk's em is the lyric size only when the overlap spacing sets it; else the page's)
      const chunkEm = spacing ? fontPx : REM_PX;
      let stack = 0;
      let widest = 0;
      const chunks = rows.map((row) => {
        const rowSpacing = spacing?.get(row.config.id);
        const widths = row.displayWords.map((w) =>
          measureGlowWordWidth(w.text, fontPx, this.fontStack, this.fontWeight),
        );
        const margins = row.displayWords.map((_, i) =>
          cssLength(
            (rowSpacing?.words[i]?.marginInlineEnd ?? PARTITA_WORD_LAYOUT_STYLE.marginInlineEnd) as string,
            fontPx,
          ),
        );
        const w = widths.reduce((a, b) => a + b, 0) + margins.reduce((a, b) => a + b, 0) + CHUNK_PAD_X * 2;
        const h = wordH + CHUNK_PAD_Y * 2;
        const top = cssLength(rowSpacing?.marginTop, chunkEm);
        const bottom = cssLength(rowSpacing?.marginBottom ?? row.config.marginBottom, chunkEm);
        const y = stack + top;
        stack += top + h + bottom;
        widest = Math.max(widest, w);
        return { row, widths, margins, w, h, y };
      });
      return { chunks, stack, widest, wordH };
    };
    let fit = 1;
    let fontPx = 0;
    let measured: ReturnType<typeof measure>;
    for (let pass = 0; ; pass++) {
      const density = (layout.totalGraphemes > 40 ? 0.8 : 1) * fit * this.spec.fontScale;
      fontPx = clampFont(2.5 * density, 5.5 * density, 4.5 * density, this.W);
      measured = measure(fontPx);
      if (!spacing || pass >= 4) break;
      const ratio = Math.min(availableHeight / measured.stack, availableWidth / measured.widest);
      if (!(ratio < 1)) break;
      const next = Math.max(MIN_FIT, fit * ratio * FIT_SLACK);
      if (!(next < fit - 0.005)) break;
      fit = next;
    }
    const columnHeight = Math.max(measured.stack, spacing ? 0 : COLUMN_MIN_HEIGHT);
    const lineHeight = Math.max(columnHeight, spacing ? 0 : LINE_MIN_HEIGHT);
    const stackTop = (lineHeight - measured.stack) / 2;
    const font = `${this.fontWeight} ${fontPx}px ${this.fontStack}`;

    const chunks = measured.chunks.map(({ row, widths, margins, w, h, y }) => {
      const text = row.displayWords.map((word) => word.text).join(' ');
      const rtl = resolveLyricTextDirection(text) === 'rtl';
      const wordConfigs = buildPartitaWordConfigs(row.displayWords, row.config, theme.animationIntensity);
      let cursor = CHUNK_PAD_X;
      const placed = row.displayWords.map((word, i) => {
        const x = rtl ? w - cursor - widths[i]! : cursor;
        cursor += widths[i]! + margins[i]!;
        const roll = Math.sin(word.startTime * 7.31 + i * 12.97) * 43758.5453;
        return {
          x,
          y: CHUNK_PAD_Y,
          sprite: new GlowWordSprite({
            word,
            config: wordConfigs[i]! as WordLayoutConfig & Record<string, unknown>,
            layoutVariants,
            bodyVariants: glowWordBodyVariants as unknown as Variants,
            baseColor: theme.primaryColor,
            activeColor: getActiveColor(word.text, theme),
            profile,
            isChorus: Boolean(line.isChorus),
            font,
            fontPx,
            width: widths[i]!,
            rippleRoll: roll - Math.floor(roll),
          }),
        };
      });
      return new ChunkSprite(
        { x: (lineWidth - w) / 2, y: stackTop + y, w, h },
        placed,
        row.config,
        row.rowIndex % 2 === 0,
        this.tuning.showGuideLines,
        getActiveColor(text, theme),
        row.chunkWords,
        profile,
      );
    });
    return {
      key: line.startTime,
      box: { x: (this.W - lineWidth) / 2, y: (this.H - lineHeight) / 2, w: lineWidth, h: lineHeight },
      container: this.containerFor(line, now),
      leaving: false,
      update(t, now) {
        for (const chunk of chunks) chunk.update(t, now);
      },
      draw(g, now, state) {
        for (const chunk of chunks) chunk.draw(g, now, state);
      },
    };
  }
}
