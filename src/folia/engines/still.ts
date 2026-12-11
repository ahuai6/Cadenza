// Still on Cadenza's engine: Folia's low-resource style — the line playing and its neighbours as plain text, centred
// one above the other with their translations, under a dark vignette; nothing moves. Upstream is a React component
// (still/VisualizerStill.tsx) laid out with Tailwind; this draws the same boxes on a 2D canvas: the three slots in a
// centred column with its gaps and bottom padding, each line wrapped in max-w-4xl at its size, weight, tracking and
// drop shadow, the translation under it, the line kept through the gaps between lines.
import type { Line } from '../vendor/types';
import {
  resolveThemeFontStack,
  resolveThemeFontWeight,
  resolveThemeTranslationFontStack,
} from '../vendor/utils/fontStacks';
import type { WorldLayer } from '../../core/layer';
import { REM_PX } from '../cssLength';
import { isDaylight } from './daylight';
import { lineIndexAt } from './lineIndex';
import { measurer } from './glowWord';
import type { FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

/** The column: px-12 either side, pb-16 below, gap-8 between the slots, an empty slot h-20 (CSS px). */
const PAD_X = 3 * REM_PX;
const PAD_BOTTOM = 4 * REM_PX;
const GAP = 2 * REM_PX;
const EMPTY_SLOT = 5 * REM_PX;
/** A slot's box: at most max-w-4xl wide. */
const SLOT_MAX_WIDTH = 56 * REM_PX;

/** One text's look in a slot, the line's or its translation's, current or not (upstream's Tailwind classes). */
interface TextStyle {
  size: number;
  lineHeight: number;
  opacity: number;
  marginTop: number;
  weight: number;
  tracking: number;
  /** its drop shadow: y offset, blur radius, alpha of black */
  shadow: [number, number, number];
}
const LINE_CURRENT: TextStyle = {
  size: 2.5 * REM_PX,
  lineHeight: 1.25,
  opacity: 1,
  marginTop: 0,
  weight: 700,
  tracking: 0.02,
  shadow: [3, 3, 0.12],
};
const LINE_OTHER: TextStyle = {
  size: 1.875 * REM_PX,
  lineHeight: 2.25 / 1.875,
  opacity: 0.3,
  marginTop: 0,
  weight: 600,
  tracking: 0.02,
  shadow: [3, 3, 0.12],
};
const TRANSLATION_CURRENT: TextStyle = {
  size: 1.5 * REM_PX,
  lineHeight: 2 / 1.5,
  opacity: 0.8,
  marginTop: 0.75 * REM_PX,
  weight: 500,
  tracking: 0.025,
  shadow: [1, 2, 0.15],
};
const TRANSLATION_OTHER: TextStyle = {
  size: 1.25 * REM_PX,
  lineHeight: 1.75 / 1.25,
  opacity: 0.3,
  marginTop: 0.5 * REM_PX,
  weight: 400,
  tracking: 0.025,
  shadow: [1, 2, 0.15],
};
/** The vignette over the frame: its opacity by night and by day. */
const VIGNETTE_NIGHT = 0.65;
const VIGNETTE_DAY = 0.3;

/** `text` broken into lines no wider than `width` (at spaces where it has them, else between any characters). */
function wrap(text: string, width: number, measure: (s: string) => number) {
  const tokens = text.includes(' ') ? text.split(/(?<= )/) : Array.from(text);
  const out: string[] = [];
  let current = '';
  for (const token of tokens) {
    const next = current + token;
    if (current && measure(next.trimEnd()) > width) {
      out.push(current.trimEnd());
      current = token.trimStart();
    } else current = next;
  }
  if (current.trim()) out.push(current.trimEnd());
  return out;
}

export class StillEngine implements FoliaEngine {
  readonly id = 'still';
  private readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private readonly lines: Line[];
  private effectiveIndex = 0;
  private fontReady = false;
  private destroyed = false;

  constructor(private readonly spec: FoliaEngineSpec) {
    this.lines = spec.lines;
  }

  get ready() {
    return true;
  }

  get hasLyrics() {
    return this.lines.length > 0;
  }

  /** The texts of a slot laid out: each wrapped line with its style, font and colour, and the slot's height. */
  private slot(line: Line | undefined, current: boolean, width: number) {
    if (!line)
      return { height: EMPTY_SLOT, runs: [] as { text: string[]; style: TextStyle; font: string; color: string }[] };
    const theme = this.spec.theme;
    const runs: { text: string[]; style: TextStyle; font: string; color: string }[] = [];
    if (line.fullText) {
      const style = current ? LINE_CURRENT : LINE_OTHER;
      const font = `${resolveThemeFontWeight(theme, style.weight)} ${style.size}px ${resolveThemeFontStack(theme)}`;
      runs.push({ text: this.wrapped(line.fullText, font, style, width), style, font, color: theme.primaryColor });
    }
    if (line.translation) {
      const style = current ? TRANSLATION_CURRENT : TRANSLATION_OTHER;
      const font = `${resolveThemeFontWeight(theme, style.weight)} ${style.size}px ${resolveThemeTranslationFontStack(theme)}`;
      runs.push({ text: this.wrapped(line.translation, font, style, width), style, font, color: theme.secondaryColor });
    }
    const height = runs.reduce((h, r) => h + r.style.marginTop + r.text.length * r.style.size * r.style.lineHeight, 0);
    return { height, runs };
  }

  private wrapped(text: string, font: string, style: TextStyle, width: number) {
    const measure = measurer(font);
    const spacing = style.tracking * style.size;
    return wrap(text, width, (s) => measure(s) + spacing * Array.from(s).length);
  }

  private draw(f: FoliaEngineFrame) {
    const g = this.g;
    const px = Math.min(2, f.px);
    const W = f.W,
      H = f.H;
    const index = lineIndexAt(this.lines, f.t);
    // (the line playing, or the last one through a gap; back to the first past the end)
    if (index !== -1) this.effectiveIndex = index;
    else if (this.effectiveIndex >= this.lines.length) this.effectiveIndex = 0;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.setTransform(px, 0, 0, px, 0, 0);

    // the vignette (an ellipse to the farthest corner, clear at the centre, black at the rim)
    g.save();
    g.translate(W / 2, H / 2);
    g.scale((W / 2) * Math.SQRT2, (H / 2) * Math.SQRT2);
    const vignette = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(1, '#000');
    g.globalAlpha = isDaylight(this.spec.theme) ? VIGNETTE_DAY : VIGNETTE_NIGHT;
    g.fillStyle = vignette;
    g.fillRect(-1, -1, 2, 2);
    g.restore();

    const width = Math.min(SLOT_MAX_WIDTH, W - PAD_X * 2);
    const slots = [-1, 0, 1].map((offset) => this.slot(this.lines[this.effectiveIndex + offset], offset === 0, width));
    const total = slots.reduce((h, s) => h + s.height, 0) + GAP * (slots.length - 1);
    let y = (H - PAD_BOTTOM - total) / 2;
    const scale = this.spec.fontScale;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    for (const slot of slots) {
      // (CSS `scale` on each text: drawn about its box's centre after layout)
      let ry = y;
      for (const run of slot.runs) {
        ry += run.style.marginTop;
        const boxH = run.text.length * run.style.size * run.style.lineHeight;
        g.save();
        g.translate(W / 2, ry + boxH / 2);
        g.scale(scale, scale);
        g.translate(0, -boxH / 2);
        g.font = run.font;
        g.letterSpacing = `${run.style.tracking * run.style.size}px`;
        const m = g.measureText('Hg');
        const ascent = m.fontBoundingBoxAscent;
        const descent = m.fontBoundingBoxDescent;
        const [dy, blur, shadowAlpha] = run.style.shadow;
        g.shadowColor = `rgba(0,0,0,${shadowAlpha})`;
        g.shadowBlur = blur * px * scale;
        g.shadowOffsetY = dy * px * scale;
        g.globalAlpha = run.style.opacity;
        g.fillStyle = run.color;
        const lh = run.style.size * run.style.lineHeight;
        run.text.forEach((text, i) => {
          g.fillText(text, 0, i * lh + (lh - (ascent + descent)) / 2 + ascent);
        });
        g.restore();
        ry += boxH;
      }
      y += slot.height + GAP;
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
  }

  private resize(f: FoliaEngineFrame) {
    const px = Math.min(2, f.px);
    const width = Math.max(1, Math.round(f.W * px));
    const height = Math.max(1, Math.round(f.H * px));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    if (this.destroyed || !this.hasLyrics) return;
    if (!this.fontReady) {
      const theme = this.spec.theme;
      const load = document.fonts.load(`700 40px ${resolveThemeFontStack(theme)}`).catch(() => []);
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

  setTuning() {}

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
