// Cappella (群唱) on Cadenza's engine: Folia's chat style — the song as a group chat, each line a message bubble from
// one of a few singers (an avatar beside it), typed out letter by letter while it is sung, the bubble growing to fit,
// now and then a sticker; the newest messages at the bottom, older ones sliding up and out. Upstream is React with
// framer-motion and CSS (cappella/VisualizerCappella.tsx, CappellaMessageRow.tsx, CappellaBubbleParts.tsx); its message,
// sequencing, reveal, measuring and layout modules are vendored as they are, and this redraws the chat on a 2D canvas
// box for box: the column with its padding and gaps, each row's entry and exit, the rows sliding when the list changes
// (framer-motion's layout animation), the singer's group swelling or fading with its spring, the bubble's size tween,
// shadow, border, sweep of light and typed text, the avatar, the sticker's wiggle and the timestamp.
import type { CappellaTuning, Line, Theme } from '../vendor/types';
import { DEFAULT_CAPPELLA_TUNING } from '../vendor/types';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../vendor/utils/fontStacks';
import { mixColors } from '../vendor/utils/colorMix';
// (the text is wrapped as the DOM wraps it, in the font as drawn: pretext itself, not the shim that snaps the size to
// Pixi's grid for the measures the bubbles are sized by)
import { prepareWithSegments, layoutWithLines } from '@chenglou/pretext';
import { builtinEmoImages } from '../vendor/components/visualizer/cappella/emoImages';
import { builtinAvatarImages, resolveCappellaAvatarUrl } from '../vendor/components/visualizer/cappella/avatarImages';
import type {
  CappellaIntensityConfig,
  CappellaMessage,
  PreparedBubbleMetrics,
} from '../vendor/components/visualizer/cappella/cappellaTypes';
import { isTimedMessage } from '../vendor/components/visualizer/cappella/cappellaTypes';
import {
  CAPPELLA_BUBBLE_FONT_WEIGHT,
  CAPPELLA_BUBBLE_TEXT_OPTIONS,
  LEFT_AVATAR_INDICES,
  RIGHT_AVATAR_INDEX,
} from '../vendor/components/visualizer/cappella/cappellaConstants';
import { getCappellaIntensityConfig } from '../vendor/components/visualizer/cappella/cappellaIntensity';
import { buildCappellaMessages } from '../vendor/components/visualizer/cappella/cappellaMessages';
import {
  formatTimestamp,
  getBubbleColors,
  getTimedMessageState,
  getVisibleLineIndexAtTime,
  getVisibleMessages,
} from '../vendor/components/visualizer/cappella/cappellaMessageLayout';
import {
  getOrBuildBubbleMetrics,
  measureBubbleText,
} from '../vendor/components/visualizer/cappella/cappellaBubbleMetrics';
import {
  buildCharacterFadeDurationsMs,
  getBubbleTargetCharacterCount,
  getCharacterCountAtTime,
  getTimestampReadyTime,
} from '../vendor/components/visualizer/cappella/cappellaReveal';
import type { WorldLayer } from '../../core/layer';
import { MotionNode, MotionProp, loopKeyframes } from '../motion';
import { REM_PX } from '../cssLength';
import { lineIndexAt } from './lineIndex';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';
import { SubpixelText } from './subpixel';

/** Cappella's settings on the style pages (upstream's panel, less the packs a user uploads there). */
export const CAPPELLA_PARAMS: EngineParam[] = [
  { key: 'showEmoMessages', label: 'eng.cpStickers', kind: 'toggle', def: true, group: 'style' },
  {
    key: 'avatarSource',
    label: 'eng.cpAvatars',
    kind: 'select',
    options: [
      ['cover', 'eng.cpAvatars.cover'],
      ['builtin', 'eng.cpAvatars.builtin'],
      ['color', 'eng.cpAvatars.color'],
    ],
    def: DEFAULT_CAPPELLA_TUNING.avatarSource,
    group: 'style',
  },
];

const tuningOf = (t: Record<string, unknown> | undefined): CappellaTuning => ({
  showEmoMessages:
    typeof t?.showEmoMessages === 'boolean' ? t.showEmoMessages : DEFAULT_CAPPELLA_TUNING.showEmoMessages,
  emojiPackSource: 'builtin',
  avatarSource:
    t?.avatarSource === 'builtin' || t?.avatarSource === 'color' || t?.avatarSource === 'cover'
      ? t.avatarSource
      : DEFAULT_CAPPELLA_TUNING.avatarSource,
});

/** Tailwind's breakpoints and the column's padding at each (px-4 pb-36 pt-12, sm: px-8 pt-16, lg: px-14 pt-20). */
const SM = 640;
const LG = 1024;
const COLUMN_MAX = 56 * REM_PX;
const GAP = 0.75 * REM_PX;
/** an avatar's box, the gap beside it, a sticker row's top padding (pt-12) */
const AVATAR = 40;
const AVATAR_GAP = 12;
const EMO_PAD_TOP = 48;
/** the bubble's corners (rounded-3xl, the tail rounded-md), border, size tween, the sticker's corners */
const RADIUS = 24;
const TAIL_RADIUS = 6;
const BORDER = 1;
const SIZE_TWEEN = { duration: 0.2, ease: 'easeOut' };
const EMO_RADIUS = 16;
/** the timestamp: 11px medium at the page's 1.5 line height, 0.62 once in, 8px beside the bubble */
const STAMP_PX = 11;
const STAMP_LINE = 1.5;
const STAMP_OPACITY = 0.62;
const STAMP_GAP = 8;
/** the sticker's wiggle: ±1.6° over 1.9 s */
const WIGGLE_DEG = 1.6;
const WIGGLE_PERIOD = 1.9;
/** CSS ease-out, cubic-bezier(0, 0, 0.58, 1), for the letters' fade: solved for x by bisection. */
const easeOut = (p: number) => {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const s = (lo + hi) / 2;
    if (3 * (1 - s) * s * s * 0.58 + s * s * s < p) lo = s;
    else hi = s;
  }
  const s = (lo + hi) / 2;
  return 3 * (1 - s) * s * s + s * s * s;
};

interface Row {
  message: CappellaMessage;
  /** the row's entry (opacity, y, scale) or exit */
  node: MotionNode;
  /** the singer's group: opacity, scale, margin above (one spring) */
  group: MotionNode;
  /** the bubble's (or sticker's) box */
  w: MotionProp;
  h: MotionProp;
  /** the active shadow's share (box-shadow's 200ms transition) */
  shadow: MotionProp;
  /** the slide when the list changes (framer-motion's layout animation) */
  slide: MotionProp;
  stamp: MotionNode | null;
  avatarIn: MotionProp;
  emoIn: MotionNode | null;
  exiting: boolean;
  /** where it was last laid out (its exit runs from there) */
  top: number;
  height: number;
  active: boolean;
  passed: boolean;
}

export class CappellaEngine implements FoliaEngine {
  readonly id = 'cappella';
  private readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private readonly smooth = new SubpixelText();
  private readonly lines: Line[];
  private tuning: CappellaTuning;
  private config: CappellaIntensityConfig;
  private messages: CappellaMessage[] = [];
  private readonly metrics = new Map<string, PreparedBubbleMetrics>();
  private readonly images = new Map<string, HTMLImageElement>();
  private rows: Row[] = [];
  private renderKey = '';
  private sizeKey = '';
  private W = 0;
  private H = 0;
  private px = 1;
  private cover: (CanvasImageSource & { width: number; height: number }) | null = null;
  private loading: Promise<void> | null = null;
  private loaded = false;
  private destroyed = false;

  constructor(private readonly spec: FoliaEngineSpec & { tuning?: Record<string, unknown> }) {
    this.lines = spec.lines;
    this.tuning = tuningOf(spec.tuning);
    this.config = getCappellaIntensityConfig(spec.theme.animationIntensity);
    this.build();
  }

  get ready() {
    return this.loaded;
  }

  get hasLyrics() {
    return this.lines.length > 0;
  }

  private get theme(): Theme {
    return this.spec.theme;
  }

  private build() {
    const title = this.spec.title?.trim() || '';
    this.messages = buildCappellaMessages(this.lines, title, this.config, this.tuning, builtinEmoImages, false);
    this.rows = [];
    this.renderKey = '';
  }

  /** The pictures it shows: the stickers in the conversation and the avatars (loaded once). */
  private load() {
    if (this.loading) return this.loading;
    const urls = new Set<string>(builtinAvatarImages.map((a) => a.url));
    for (const m of this.messages) if (m.kind === 'emo') urls.add(m.emoImageUrl);
    this.loading = Promise.all(
      [...urls].map(
        (url) =>
          new Promise<void>((resolve) => {
            const img = new Image();
            img.decoding = 'async';
            img.onload = img.onerror = () => resolve();
            img.src = url;
            this.images.set(url, img);
          }),
      ),
    ).then(() => {
      this.loaded = true;
    });
    return this.loading;
  }

  private get baseFontSize() {
    return Math.max(15, Math.min(26, 18 * this.spec.fontScale));
  }

  private get columnWidth() {
    return Math.min(COLUMN_MAX, this.W - 2 * (this.W >= LG ? 3.5 * REM_PX : this.W >= SM ? 2 * REM_PX : REM_PX));
  }

  private get maxTextWidth() {
    const panel = Math.min(Math.max(this.W - 32, 1), COLUMN_MAX);
    return Math.max(96, Math.floor(panel * (this.W >= SM ? 0.68 : 0.78) - 56));
  }

  private font(size: number) {
    return `${resolveThemeFontWeight(this.theme, CAPPELLA_BUBBLE_FONT_WEIGHT)} ${size}px ${resolveThemeFontStack(this.theme)}`;
  }

  /** A message's look in its state: font size, padding, box (or null to fit its text), margin above. */
  private looks(message: CappellaMessage, active: boolean, passed: boolean, t: number) {
    const m = this.config.motion;
    const base = this.baseFontSize;
    const fontSize = active
      ? base * m.activeFontMultiplier
      : message.kind === 'title'
        ? base
        : base * m.inactiveFontMultiplier;
    const padX = active ? m.activePaddingX : m.inactivePaddingX;
    const padY = active ? m.activePaddingY : m.inactivePaddingY;
    const lineHeight = fontSize * 1.45;
    const emoSize = active ? m.emoActiveSize : m.emoInactiveSize;
    const args = {
      theme: this.theme,
      fontSize,
      lineHeightPx: lineHeight,
      maxTextWidth: this.maxTextWidth,
      paddingX: padX,
      paddingY: padY,
    };
    let size: { width: number; height: number };
    let prepared: PreparedBubbleMetrics | null = null;
    if (message.kind === 'emo') size = { width: emoSize, height: emoSize };
    else if (message.kind === 'lyric' && active) {
      prepared = getOrBuildBubbleMetrics(this.metrics, { line: message.line, ...args });
      const target = getBubbleTargetCharacterCount(prepared, t);
      size = prepared.sizes[Math.max(0, Math.min(target, prepared.sizes.length - 1))]!;
    } else {
      const text = message.kind === 'title' ? message.text : message.line.fullText;
      size = measureBubbleText({ text, ...args });
    }
    const overflow =
      active && m.activeScale > 1
        ? Math.ceil(
            Math.max(
              message.kind === 'emo'
                ? emoSize
                : prepared
                  ? (prepared.sizes[prepared.sizes.length - 1]?.height ?? m.activeMinHeight)
                  : m.activeMinHeight,
              40,
            ) *
              (m.activeScale - 1),
          )
        : 0;
    return {
      fontSize,
      padX,
      padY,
      lineHeight,
      size,
      prepared,
      overflow,
      opacity: passed ? m.passedOpacity : 1,
      scale: active ? m.activeScale : passed ? m.passedScale : 1,
      minHeight: Math.max(active ? m.activeMinHeight : m.inactiveMinHeight, lineHeight + padY * 2),
    };
  }

  private newRow(message: CappellaMessage, t: number, now: number, enter: boolean, current: number): Row {
    const m = this.config.motion;
    const state = isTimedMessage(message) ? getTimedMessageState(message, t, current) : null;
    const active = state?.isActive ?? false;
    const passed = state?.isPassed ?? false;
    const look = this.looks(message, active, passed, t);
    const start = enter ? { opacity: 0, y: m.rowEnterY, scale: m.rowEnterScale } : { opacity: 1, y: 0, scale: 1 };
    const node = new MotionNode({}, null, start);
    if (enter)
      node.to({ opacity: 1, y: 0, scale: 1, transition: { duration: m.rowEnterDuration, ease: 'easeOut' } }, now);
    const avatarIn = new MotionProp('opacity', enter ? 0 : 1);
    if (enter) avatarIn.to(1, { duration: 0.2, ease: 'easeOut' }, now);
    let emoIn: MotionNode | null = null;
    if (message.kind === 'emo') {
      emoIn = new MotionNode({}, null, enter ? { opacity: 0, scale: m.emoEnterScale } : { opacity: 1, scale: 1 });
      if (enter) emoIn.to({ opacity: 1, scale: 1, transition: { duration: m.rowEnterDuration, ease: 'easeOut' } }, now);
    }
    return {
      message,
      node,
      group: new MotionNode({}, null, { opacity: look.opacity, scale: look.scale, marginTop: look.overflow }),
      w: new MotionProp('width', look.size.width),
      h: new MotionProp('height', look.size.height),
      shadow: new MotionProp('shadow', active ? 1 : 0),
      slide: new MotionProp('y', 0),
      stamp: null,
      avatarIn,
      emoIn,
      exiting: false,
      top: 0,
      height: 0,
      active,
      passed,
    };
  }

  /** Each row's box this frame (the column from the top, rows one below another with the gap). */
  private layout(now: number) {
    const top = this.W >= LG ? 5 * REM_PX : this.W >= SM ? 4 * REM_PX : 3 * REM_PX;
    let y = top;
    for (const row of this.rows) {
      if (row.exiting) continue;
      const frameH = row.h.get(now) as number;
      const groupH = Math.max(AVATAR, frameH);
      const height =
        (row.message.kind === 'emo' ? EMO_PAD_TOP : 0) + (row.group.get('marginTop', now, 0) as number) + groupH;
      row.top = y;
      row.height = height;
      y += height + GAP;
    }
  }

  /** A render of upstream's list (the line or the lines shown changed): rows come and go, every row takes its new
   *  state, and the rows that stay slide from where they were to where they now fall. */
  private rerender(t: number, now: number, current: number, visibleIndex: number, first: boolean) {
    const m = this.config.motion;
    const visible = getVisibleMessages(
      this.messages,
      visibleIndex,
      this.H,
      current,
      t,
      m,
      this.theme,
      this.baseFontSize,
      this.maxTextWidth,
    );
    this.layout(now);
    const before = new Map<string, number>();
    for (const row of this.rows) if (!row.exiting) before.set(row.message.id, row.top + (row.slide.get(now) as number));
    const keep = new Set(visible.map((v) => v.id));
    for (const row of this.rows) {
      if (row.exiting || keep.has(row.message.id)) continue;
      // (popLayout: out of the column at once, its exit running where it was)
      row.exiting = true;
      row.top += row.slide.get(now) as number;
      row.node.to(
        {
          opacity: 0,
          y: m.rowExitY,
          scale: m.rowExitScale,
          transition: { duration: m.rowExitDuration, ease: 'easeIn' },
        },
        now,
      );
    }
    const byId = new Map(this.rows.filter((r) => !r.exiting).map((r) => [r.message.id, r]));
    const next: Row[] = [];
    for (const message of visible) {
      const row = byId.get(message.id) ?? this.newRow(message, t, now, !first, current);
      const state = isTimedMessage(message) ? getTimedMessageState(message, t, current) : null;
      row.active = state?.isActive ?? false;
      row.passed = state?.isPassed ?? false;
      const look = this.looks(message, row.active, row.passed, t);
      const spring = { type: 'spring', ...m.avatarSpring };
      row.group.to({ opacity: look.opacity, scale: look.scale, marginTop: look.overflow, transition: spring }, now);
      const sizeTween =
        message.kind === 'emo' ? { duration: m.emoSizeTransitionDuration, ease: 'easeOut' } : SIZE_TWEEN;
      row.w.to(look.size.width, sizeTween, now);
      row.h.to(look.size.height, sizeTween, now);
      row.shadow.to(row.active ? 1 : 0, SIZE_TWEEN, now);
      next.push(row);
    }
    this.rows = [...next, ...this.rows.filter((r) => r.exiting)];
    this.layout(now);
    for (const row of next) {
      const was = before.get(row.message.id);
      if (was === undefined) continue;
      const delta = was - row.top;
      if (Math.abs(delta) < 0.5) continue;
      row.slide.set(delta);
      row.slide.to(0, { duration: m.rowEnterDuration, ease: 'easeOut' }, now);
    }
  }

  /** Within a line: the active bubble's box follows the letters typed (its size table looked ahead), the timestamps
   *  come in when they are due. */
  private follow(t: number, now: number, current: number) {
    for (const row of this.rows) {
      if (row.exiting) continue;
      const message = row.message;
      if (row.active && message.kind === 'lyric') {
        const look = this.looks(message, true, false, t);
        row.w.to(look.size.width, SIZE_TWEEN, now);
        row.h.to(look.size.height, SIZE_TWEEN, now);
      }
      if (!row.stamp && isTimedMessage(message)) {
        const prepared = row.active && message.kind === 'lyric' ? this.looks(message, true, false, t).prepared : null;
        const due =
          message.kind === 'emo'
            ? t >= message.activationEndTime
            : row.passed || message.lineIndex < current || t >= getTimestampReadyTime(prepared, message.line);
        if (due) {
          row.stamp = new MotionNode({}, null, { opacity: 0, y: 4 });
          row.stamp.to({ opacity: STAMP_OPACITY, y: 0, transition: { duration: 0.18, ease: 'easeOut' } }, now);
        }
      }
    }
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
    if (f.cover !== undefined) this.cover = f.cover;
    const key = `${f.W}|${f.H}|${this.spec.fontScale}|${JSON.stringify(this.tuning)}`;
    if (key !== this.sizeKey) {
      const rebuild = this.sizeKey !== '' && !this.sizeKey.endsWith(JSON.stringify(this.tuning));
      this.sizeKey = key;
      this.metrics.clear();
      if (rebuild) this.build();
      this.rows = [];
      this.renderKey = '';
    }
  }

  private draw(f: FoliaEngineFrame) {
    const now = f.purpose === 'offline' ? f.t : performance.now() / 1000;
    const t = f.t;
    const current = lineIndexAt(this.lines, t);
    const visibleIndex = getVisibleLineIndexAtTime(this.lines, t);
    const key = `${visibleIndex}|${current}`;
    if (key !== this.renderKey) {
      const first = this.renderKey === '';
      this.renderKey = key;
      this.rerender(t, now, current, visibleIndex, first);
    }
    this.follow(t, now, current);
    this.layout(now);
    this.rows = this.rows.filter((r) => !r.exiting || r.node.moving(now));
    const g = this.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    for (const row of this.rows) this.drawRow(g, row, t, now);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
  }

  private drawRow(g: CanvasRenderingContext2D, row: Row, t: number, now: number) {
    const message = row.message;
    const right = message.side === 'right';
    const rowW = this.columnWidth;
    const rowX = (this.W - rowW) / 2;
    const rowOpacity = row.node.get('opacity', now, 1) as number;
    if (rowOpacity <= 0.002) return;
    const top = row.top + (row.exiting ? 0 : (row.slide.get(now) as number));
    const rowY = row.node.get('y', now, 0) as number;
    const rowScale = row.node.get('scale', now, 1) as number;
    const frameW = row.w.get(now) as number;
    const frameH = row.h.get(now) as number;
    const groupW = rowW * (this.W >= SM ? 0.68 : 0.78);
    const groupH = Math.max(AVATAR, frameH);
    const groupX = right ? rowX + rowW - groupW : rowX;
    const groupTop = top + (message.kind === 'emo' ? EMO_PAD_TOP : 0) + (row.group.get('marginTop', now, 0) as number);
    const groupBottom = groupTop + groupH;
    const groupScale = row.group.get('scale', now, 1) as number;
    const groupOpacity = row.group.get('opacity', now, 1) as number;

    g.setTransform(this.px, 0, 0, this.px, 0, 0);
    // (the row's entry or exit: about its box's centre)
    g.translate(rowX + rowW / 2, top + row.height / 2 + rowY);
    g.scale(rowScale, rowScale);
    g.translate(-(rowX + rowW / 2), -(top + row.height / 2));
    // (the singer's group: about its bottom corner on the singer's side)
    const ox = right ? groupX + groupW : groupX;
    g.translate(ox, groupBottom);
    g.scale(groupScale, groupScale);
    g.translate(-ox, -groupBottom);
    const alpha = rowOpacity * groupOpacity;
    const k = this.px * rowScale * groupScale;

    const avatarX = right ? groupX + groupW - AVATAR : groupX;
    this.avatar(g, row, avatarX, groupBottom - AVATAR, alpha * (row.avatarIn.get(now) as number), k);
    const frameX = right ? groupX + groupW - AVATAR - AVATAR_GAP - frameW : groupX + AVATAR + AVATAR_GAP;
    const frameY = groupBottom - frameH;
    if (message.kind === 'emo') this.sticker(g, row, frameX, frameY, frameW, frameH, alpha, now, t);
    else this.bubble(g, row, frameX, frameY, frameW, frameH, alpha, k, now, t);
    if (row.stamp && isTimedMessage(message)) {
      const a = alpha * (row.stamp.get('opacity', now, 0) as number);
      if (a > 0.002) {
        const text = formatTimestamp(message.line.endTime);
        g.font = `${resolveThemeFontWeight(this.theme, 500)} ${STAMP_PX}px ${resolveThemeFontStack(this.theme)}`;
        g.letterSpacing = '0px';
        const tm = g.measureText(text);
        const box = g.measureText('Hg');
        const lineBox = STAMP_PX * STAMP_LINE;
        const bottom = frameY + frameH - (message.kind === 'emo' ? -2 : 4);
        const boxTop = bottom - lineBox + (row.stamp.get('y', now, 0) as number);
        const baseline =
          boxTop + (lineBox - (box.fontBoundingBoxAscent + box.fontBoundingBoxDescent)) / 2 + box.fontBoundingBoxAscent;
        const x = right ? frameX - STAMP_GAP - tm.width : frameX + frameW + STAMP_GAP;
        g.globalAlpha = Math.min(1, a);
        g.fillStyle = this.theme.secondaryColor;
        g.fillText(text, x, baseline);
      }
    }
  }

  /** The avatar: a 40px circle, a built-in face, the cover's ninth or the theme's gradient, a faint border, shadow-lg. */
  private avatar(g: CanvasRenderingContext2D, row: Row, x: number, y: number, alpha: number, k: number) {
    if (alpha <= 0.002) return;
    const message = row.message;
    const cover = this.tuning.avatarSource === 'cover' && this.cover ? this.cover : null;
    const url = resolveCappellaAvatarUrl({
      avatarSource: this.tuning.avatarSource,
      coverUrl: cover ? 'cover' : null,
      avatarIndex: message.avatarIndex,
      side: message.side,
      seed: this.spec.seed ?? this.spec.title,
      avatars: builtinAvatarImages,
    });
    const image = url === 'cover' ? cover : url ? this.images.get(url) : null;
    const grid = !!cover || !url;
    const index = grid
      ? message.side === 'right'
        ? RIGHT_AVATAR_INDEX
        : LEFT_AVATAR_INDICES[message.avatarIndex % LEFT_AVATAR_INDICES.length]!
      : message.avatarIndex;
    const cx = x + AVATAR / 2;
    const cy = y + AVATAR / 2;
    const inner = AVATAR / 2 - BORDER;
    g.globalAlpha = Math.min(1, alpha);
    shadowLg(g, k, () => {
      g.beginPath();
      g.arc(cx, cy, AVATAR / 2, 0, Math.PI * 2);
    });
    g.save();
    g.beginPath();
    g.arc(cx, cy, inner, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = this.theme.secondaryColor;
    g.fillRect(x, y, AVATAR, AVATAR);
    const box = inner * 2;
    const bx = cx - inner;
    const by = cy - inner;
    if (grid) {
      // (background-size 300%, position col·50% row·50%: the picture's ninth at that cell, stretched to the circle)
      const col = ((index % 9) + 9) % 3;
      const r = Math.floor((((index % 9) + 9) % 9) / 3);
      const gx = bx - col * box;
      const gy = by - r * box;
      if (image && (image as HTMLImageElement).complete !== false && image.width > 0)
        g.drawImage(image, gx, gy, box * 3, box * 3);
      else {
        const grad = g.createLinearGradient(gx, gy, gx + box * 3, gy + box * 3);
        grad.addColorStop(0, this.theme.primaryColor);
        grad.addColorStop(1, this.theme.accentColor);
        g.fillStyle = grad;
        g.fillRect(gx, gy, box * 3, box * 3);
      }
    } else if (image && image.width > 0) {
      // (background-size cover, centred)
      const s = Math.max(box / image.width, box / image.height);
      g.drawImage(image, cx - (image.width * s) / 2, cy - (image.height * s) / 2, image.width * s, image.height * s);
    }
    g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.24)';
    g.lineWidth = BORDER;
    g.beginPath();
    g.arc(cx, cy, AVATAR / 2 - BORDER / 2, 0, Math.PI * 2);
    g.stroke();
  }

  private sticker(
    g: CanvasRenderingContext2D,
    row: Row,
    x: number,
    y: number,
    w: number,
    h: number,
    alpha: number,
    now: number,
    t: number,
  ) {
    const message = row.message;
    if (message.kind !== 'emo' || !row.emoIn) return;
    const img = this.images.get(message.emoImageUrl);
    const a = alpha * (row.emoIn.get('opacity', now, 1) as number);
    if (!img || !img.width || a <= 0.002) return;
    const s = row.emoIn.get('scale', now, 1) as number;
    const wiggle = loopKeyframes([-WIGGLE_DEG, WIGGLE_DEG, -WIGGLE_DEG], WIGGLE_PERIOD, t, 'easeInOut');
    g.save();
    g.translate(x + w / 2, y + h / 2);
    g.scale(s, s);
    g.rotate((wiggle * Math.PI) / 180);
    g.beginPath();
    g.roundRect(-w / 2, -h / 2, w, h, EMO_RADIUS);
    g.clip();
    // (object-fit: contain)
    const k = Math.min(w / img.width, h / img.height);
    g.globalAlpha = Math.min(1, a);
    g.drawImage(img, (-img.width * k) / 2, (-img.height * k) / 2, img.width * k, img.height * k);
    g.restore();
  }

  private bubble(
    g: CanvasRenderingContext2D,
    row: Row,
    x: number,
    y: number,
    w: number,
    h: number,
    alpha: number,
    k: number,
    now: number,
    t: number,
  ) {
    const m = this.config.motion;
    const message = row.message;
    const right = message.side === 'right';
    const look = this.looks(message, row.active, row.passed, t);
    const colors = getBubbleColors(message, this.theme);
    // (the inner box: the frame's height, at least its min-height, spilling below the frame if taller)
    const ih = Math.max(h, look.minHeight);
    const radii = right ? [RADIUS, RADIUS, TAIL_RADIUS, RADIUS] : [RADIUS, RADIUS, RADIUS, TAIL_RADIUS];
    const path = () => {
      g.beginPath();
      g.roundRect(x, y, w, ih, radii);
    };
    g.globalAlpha = Math.min(1, alpha);
    const active = row.shadow.get(now) as number;
    if (active < 0.999) shadowLg(g, k, path, 1 - active);
    if (active > 0.001) {
      const color = mixColors(this.theme.backgroundColor, this.theme.accentColor, 0.2, m.activeShadowAlpha * active);
      boxShadow(g, k, path, color, 18, 48);
    }
    path();
    g.fillStyle = colors.backgroundColor;
    g.fill();
    g.save();
    path();
    g.clip();
    if (row.active) {
      // (the sweep of light: a 105° band across a box twice the bubble's width, panned by half of it, repeating)
      const sweepW = w * 2;
      const pan = -((t % m.glowDuration) / m.glowDuration) * w;
      const ang = (105 * Math.PI) / 180;
      const dx = Math.sin(ang);
      const dy = -Math.cos(ang);
      const len = Math.abs(sweepW * dx) + Math.abs(ih * dy);
      const cx = x + pan + sweepW / 2;
      const cy = y + ih / 2;
      const grad = g.createLinearGradient(
        cx - (dx * len) / 2,
        cy - (dy * len) / 2,
        cx + (dx * len) / 2,
        cy + (dy * len) / 2,
      );
      const glow = `rgba(255,255,255,${right ? m.glowRightAlpha : m.glowLeftAlpha})`;
      const clear = 'rgba(255,255,255,0)';
      grad.addColorStop(0, clear);
      grad.addColorStop(0.23, glow);
      grad.addColorStop(0.34, clear);
      grad.addColorStop(0.73, glow);
      grad.addColorStop(0.84, clear);
      grad.addColorStop(1, clear);
      g.globalAlpha = Math.min(1, alpha * m.glowOpacity);
      g.fillStyle = grad;
      g.fillRect(x + pan, y, sweepW, ih);
      g.globalAlpha = Math.min(1, alpha);
    }
    this.text(g, row, look, x, y, w, t);
    g.restore();
    path();
    g.strokeStyle = colors.borderColor;
    g.lineWidth = BORDER;
    g.beginPath();
    g.roundRect(
      x + BORDER / 2,
      y + BORDER / 2,
      w - BORDER,
      ih - BORDER,
      radii.map((r) => Math.max(0, r - BORDER / 2)),
    );
    g.stroke();
  }

  /** The bubble's text, wrapped at its box's width as it is now (pre-wrap); an active lyric typed out letter by letter,
   *  each letter fading in over its own time. */
  private text(
    g: CanvasRenderingContext2D,
    row: Row,
    look: ReturnType<CappellaEngine['looks']>,
    x: number,
    y: number,
    w: number,
    t: number,
  ) {
    const message = row.message;
    if (message.kind === 'emo') return;
    const colors = getBubbleColors(message, this.theme);
    const font = this.font(look.fontSize);
    const typing = message.kind === 'lyric' && row.active && look.prepared;
    let text = message.kind === 'title' ? message.text : message.line.fullText;
    let fades: number[] = [];
    let reveals: number[] = [];
    if (typing && message.kind === 'lyric') {
      const prepared = look.prepared!;
      const count = getCharacterCountAtTime(prepared.revealTimes, t);
      text = prepared.characters.slice(0, count).join('');
      reveals = prepared.revealTimes;
      fades = buildCharacterFadeDurationsMs(message.line, prepared.characters);
    }
    if (!text) return;
    // (wrapped at the width the bubble is going to, not the one it has on the way there: upstream's layout animation
    // lays the text out at the box's end size. At the width on the way, a word just typed wrapped to the next line and
    // jumped back up as the box caught up — the listener, 2026-12-11; the bubble's clip hides what is not in it yet)
    const contentW = Math.max(1, look.size.width - 2 * look.padX - 2 * BORDER);
    const laid = layoutWithLines(
      prepareWithSegments(text, font, CAPPELLA_BUBBLE_TEXT_OPTIONS),
      contentW,
      Math.round(look.lineHeight),
    );
    g.font = font;
    g.letterSpacing = '0px';
    g.fillStyle = colors.textColor;
    const box = g.measureText('Hg');
    const A = box.fontBoundingBoxAscent;
    const D = box.fontBoundingBoxDescent;
    const base = g.globalAlpha;
    // (set in at its sub-pixel place: the column slides up slowly as lines come — subpixel.ts; the bubble's clip on the
    // frame still bounds it)
    const area = {
      x,
      y,
      w: Math.max(w, look.size.width),
      h: laid.lines.length * look.lineHeight + 2 * look.padY + 2 * BORDER,
    };
    this.smooth.draw(g, area, look.lineHeight, (g) => {
      let index = 0;
      laid.lines.forEach((line, i) => {
        const baseline = y + BORDER + look.padY + i * look.lineHeight + (look.lineHeight - (A + D)) / 2 + A;
        const left = x + BORDER + look.padX;
        if (!typing) {
          g.fillText(line.text, left, baseline);
          return;
        }
        // (letters still fading drawn one by one; the rest of the line at once)
        const chars = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(line.text)].map(
          (s) => s.segment,
        );
        let solid = '';
        let cursor = left;
        for (const ch of chars) {
          const at = reveals[index] ?? 0;
          const fade = (fades[index] ?? 220) / 1000;
          const p = fade > 0 ? Math.min(1, Math.max(0, (t - at) / fade)) : 1;
          index += 1;
          if (p >= 1) {
            solid += ch;
            continue;
          }
          if (solid) {
            g.globalAlpha = base;
            g.fillText(solid, cursor, baseline);
            cursor += g.measureText(solid).width;
            solid = '';
          }
          g.globalAlpha = base * easeOut(p);
          g.fillText(ch, cursor, baseline);
          cursor += g.measureText(ch).width;
        }
        if (solid) {
          g.globalAlpha = base;
          g.fillText(solid, cursor, baseline);
        }
      });
      g.globalAlpha = base;
    });
    g.globalAlpha = base;
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    if (this.destroyed) return;
    await this.load();
    const stack = resolveThemeFontStack(this.theme);
    await Promise.race([
      document.fonts.load(`400 18px ${stack}`).catch(() => []),
      new Promise((r) => setTimeout(r, 400)),
    ]);
    if (signal.aborted || this.destroyed) return;
    this.metrics.clear();
    this.resize(f);
    this.draw(f);
  }

  render(f: FoliaEngineFrame): WorldLayer | null {
    if (this.destroyed) return null;
    if (!this.loaded) {
      void this.load();
      return null;
    }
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
    const next = tuningOf(tuning);
    const rebuild = next.showEmoMessages !== this.tuning.showEmoMessages;
    this.tuning = next;
    if (rebuild) {
      this.build();
      this.loading = null;
      void this.load();
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.rows = [];
    this.images.clear();
    this.smooth.dispose();
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}

/** A CSS box shadow under the shape `path` traces, `k` device px per CSS px (the element's transform scales its shadow's
 *  offset and blur): the shape drawn far off the canvas and its shadow cast back, so only the shadow lands. CSS blur
 *  radius and canvas shadowBlur are both two sigmas. */
function boxShadow(
  g: CanvasRenderingContext2D,
  k: number,
  path: () => void,
  color: string,
  offsetY: number,
  blur: number,
) {
  const OFFSTAGE = 32768;
  const m = g.getTransform();
  const s = Math.hypot(m.a, m.b) || 1;
  const dx = OFFSTAGE / s;
  g.save();
  g.shadowColor = color;
  g.shadowBlur = blur * k;
  g.shadowOffsetX = -m.a * dx;
  g.shadowOffsetY = -m.b * dx + offsetY * k;
  g.translate(dx, 0);
  path();
  g.fillStyle = '#000';
  g.fill();
  g.restore();
}

/** Tailwind's shadow-lg: 0 10px 15px -3px and 0 4px 6px -4px, black at 10% (its negative spreads left out). */
function shadowLg(g: CanvasRenderingContext2D, k: number, path: () => void, share = 1) {
  boxShadow(g, k, path, `rgba(0,0,0,${0.1 * share})`, 10, 15);
  boxShadow(g, k, path, `rgba(0,0,0,${0.1 * share})`, 4, 6);
}
