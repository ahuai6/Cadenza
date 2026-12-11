// Pendolo (擒纵) on Cadenza's engine: Folia's escapement style — a wireframe gear train at the frame's left edge, the
// lyrics laid along an arc round its hub, the wheel stepping one line at a time on a spring as the song moves on, the
// line being sung largest and filled glyph by glyph, the balance swinging with the bass. Upstream is React: framer-motion
// springs and CSS transforms on DOM lines (pendolo/VisualizerPendolo.tsx, PendoloRotatingLine.tsx,
// PendoloActiveLyricSweep.tsx) over a canvas of the gears (PendoloClockworkCanvas.tsx). Its layout, motion, text and
// clockwork modules are vendored as they are; this redraws the DOM part on a 2D canvas step for step — the rail's turn
// about the hub, each line's counter-turn, lean and scale about its box's left middle, the visible arc's fade, the sweep's
// soft mask, the chorus halo and glow, the subtitle rows — and draws the gears with upstream's own Canvas2D renderer
// (its fallback, matched to the WebGL one). Upstream's tilted and hub views are CSS 3D perspective, which a 2D canvas
// cannot draw (upstream turns them off on its 2D fallback too): they are not offered. The drumhead (仿真鼓面) plays on
// Cadenza's drum hits; the retired beat-list effects stay retired, as upstream keeps them.
import type { Line, PendoloTuning } from '../vendor/types';
import { DEFAULT_PENDOLO_TUNING } from '../vendor/types';
import { buildLineGraphemeTimeline, splitLyricGraphemes } from '../vendor/utils/lyrics/graphemeTiming';
import {
  resolveThemeFontStack,
  resolveThemeFontWeight,
  resolveThemeTranslationFontStack,
} from '../vendor/utils/fontStacks';
import { colorWithAlpha, mixColors } from '../vendor/utils/colorMix';
import {
  buildWordColorRangesFromMatchers,
  prepareWordColorMatchers,
  resolveTokenColorMap,
  type WordColorToken,
} from '../vendor/components/visualizer/wordColoring';
import { measureMonetGraphemeOffsets } from '../vendor/components/visualizer/monet/monetLyricsModel';
import { lucideIconPath2d } from '../vendor/components/visualizer/lucidePath2d';
import {
  calculatePendoloWheelLayout,
  resolvePendoloWheelCenterX,
  type PendoloLineItem,
} from '../vendor/components/visualizer/pendolo/pendoloGeometry';
import {
  buildPendoloDialProjection,
  buildPendoloTiltProjection,
} from '../vendor/components/visualizer/pendolo/pendoloDialProjection';
import {
  buildPendoloTextLayout,
  type PendoloTextLayout,
} from '../vendor/components/visualizer/pendolo/pendoloTextLayout';
import {
  buildPendoloSubtitleFontSpec,
  resolvePendoloSubtitleTracks,
  sumPendoloSubtitleTrackHeights,
  type PendoloSubtitleTrackSpec,
} from '../vendor/components/visualizer/pendolo/pendoloSubtitleTracks';
import {
  resolvePendoloChorusPresentation,
  resolvePendoloMotionProfile,
  type PendoloMotionProfile,
} from '../vendor/components/visualizer/pendolo/pendoloMotionProfile';
import {
  resolvePendoloFallbackAnchorIndex,
  resolvePendoloRotatingLineOpacity,
} from '../vendor/components/visualizer/pendolo/pendoloTimeline';
import { buildPendoloColorRuns, type PendoloColorRun } from '../vendor/components/visualizer/pendolo/pendoloColorRuns';
import { drawPendoloClockwork2d } from '../vendor/components/visualizer/pendolo/pendoloClockworkDraw2d';
import {
  createPendoloClockworkMotionState,
  stepPendoloClockworkMotion,
} from '../vendor/components/visualizer/pendolo/pendoloClockworkMotion';
import type { PendoloClockworkFrameInput } from '../vendor/components/visualizer/pendolo/pendoloClockworkScene';
import {
  createPendoloBeatCounter,
  createPendoloBeatFxState,
  lightPendoloDials,
  readPendoloBeatTriggers,
  resolvePendoloBeatFxColor,
  resolvePendoloShake,
  resolvePendoloWave,
  resolvePendoloWavePunch,
  stepPendoloBeatFx,
  type PendoloBeatFxState,
} from '../vendor/components/visualizer/pendolo/pendoloBeatFx';
import {
  drawPendoloBeatFxOverlay2d,
  drawPendoloWaveLens2d,
  type PendoloBeatFxDrawFrame,
} from '../vendor/components/visualizer/pendolo/pendoloBeatFxDraw';
import { getBeatEffectStrength, getBeatFxBeatPeriod, getBeatFxHeard } from '../vendor/services/beatFx/beatFxLive';
import { BEAT_EFFECT_IDS } from '../vendor/services/beatFx/beatEffects';
import { DRUM_HAT, DRUM_KICK, DRUM_SNARE, getDrumHits, type DrumHits } from '../shim/drumHits';
import { resolveLucideIconNode } from '../shim/lucideIconResolver';
import type { WorldLayer } from '../../core/layer';
import { liveBands } from '../live';
import { MotionProp } from '../motion';
import { lineIndexAt } from './lineIndex';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

const D = DEFAULT_PENDOLO_TUNING;
const range = (key: keyof PendoloTuning, label: string, min: number, max: number, step: number): EngineParam => ({
  key,
  label,
  kind: 'range',
  min,
  max,
  step,
  def: D[key] as number,
  group: 'style',
});
const toggle = (key: string, label: string, def: boolean): EngineParam => ({
  key,
  label,
  kind: 'toggle',
  def,
  group: 'style',
});
/** Pendolo's settings on the style pages (upstream's PendoloSettingsPanel in its order and ranges; its tilted and hub
 *  views left out, see the header). */
export const PENDOLO_PARAMS: EngineParam[] = [
  toggle('mirrorLayout', 'eng.pdMirror', D.mirrorLayout === true),
  range('wheelCenterX', 'eng.pdCenterX', -0.2, 0.4, 0.01),
  range('arcRadius', 'eng.pdRadius', 0.25, 0.8, 0.01),
  range('arcAngleDeg', 'eng.pdArc', 40, 160, 5),
  range('tickSnappiness', 'eng.pdSnap', 0.5, 2, 0.1),
  range('activeScale', 'eng.pdActive', 1, 1.6, 0.05),
  {
    key: 'showGearDecor',
    label: 'eng.pdGears',
    kind: 'select',
    options: [
      ['none', 'eng.pdGears.none'],
      ['subtle', 'eng.pdGears.subtle'],
      ['full', 'eng.pdGears.full'],
    ],
    def: D.showGearDecor,
    group: 'style',
  },
  toggle('showCenterGradient', 'eng.pdShade', D.showCenterGradient !== false),
  toggle('showCoverOnWatchFace', 'eng.pdCover', D.showCoverOnWatchFace === true),
  toggle('enableLineGlow', 'eng.pdGlow', D.enableLineGlow === true),
  toggle('showTranslation', 'eng.pdTranslation', false),
  {
    key: 'drumhead',
    label: 'eng.pdDrumhead',
    kind: 'range',
    min: 0,
    max: 2,
    step: 0.05,
    def: 1,
    group: 'style',
  },
];

const num = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
/** Upstream's tuning from what the style keeps (tuning.ts's ranges), always flat. */
function tuningOf(t: Record<string, unknown> | undefined): PendoloTuning & { showTranslation: boolean } {
  const decor = t?.showGearDecor;
  return {
    ...D,
    arcRadius: num(t?.arcRadius, 0.25, 0.8, D.arcRadius),
    arcAngleDeg: num(t?.arcAngleDeg, 40, 160, D.arcAngleDeg),
    wheelCenterX: num(t?.wheelCenterX, -0.3, 0.5, D.wheelCenterX),
    wheelCenterY: num(t?.wheelCenterY, 0.2, 0.8, D.wheelCenterY),
    tickSnappiness: num(t?.tickSnappiness, 0.5, 2, D.tickSnappiness),
    activeScale: num(t?.activeScale, 1, 1.6, D.activeScale),
    showGearDecor: decor === 'none' || decor === 'subtle' || decor === 'full' ? decor : D.showGearDecor,
    showCenterGradient: bool(t?.showCenterGradient, D.showCenterGradient !== false),
    showCoverOnWatchFace: bool(t?.showCoverOnWatchFace, D.showCoverOnWatchFace === true),
    enableLineGlow: bool(t?.enableLineGlow, D.enableLineGlow === true),
    mirrorLayout: bool(t?.mirrorLayout, D.mirrorLayout === true),
    tiltDeg: 0,
    hubView: false,
    showTranslation: t?.showTranslation === true,
  };
}

/** The lyric sizes (CSS px at lyric size 1): the line being sung, the others on the wheel. */
const FOCAL_FONT_PX = 28;
const IDLE_FONT_PX = 22;
/** Lines on the arc's window (the angle step is the arc over this less one). */
const VISIBLE_WINDOW = 9;
/** Line heights: the focal sweep's own, and the page's 1.5 the other lines inherit. */
const FOCAL_LINE_HEIGHT = 1.2;
const IDLE_LINE_HEIGHT = 1.5;
/** The CSS em the chorus halo is inset by (the page's font size: the line's own is set on its text, not its box). */
const PAGE_EM = 16;
/** Peak alpha of the drum halo's front (additive). */
const HALO_ALPHA = 0.45;
/** The drumhead's constants (usePendoloBeatFx.ts). */
const DRUM_MAX_STEP_SECONDS = 0.25;
const DRUM_TILT_SHARE = 0.4;
const DRUM_TILT_PX = 10;
const DRUM_TILT_DECAY = 9;
const DRUM_TILT_HZ = 8;
const DRUM_BREATH = 0.035;
const DRUM_BREATH_HZ = 6;
const DRUM_BREATH_SECONDS = 0.15;
const DRUM_SHAKE_SHARE = 0.6;
const DRUM_GLOW_FALL_SECONDS = 0.15;
const DRUM_GLOW_SCALE = 0.55;
const DRUM_HAT_LIGHT = 0.7;
/** The wheel's turn to the next line: framer-motion's useSpring as upstream sets it (stiffness and damping scaled by
 *  the snappiness and the theme's intensity). */
const tickSpring = (snap: number, profile: PendoloMotionProfile) => ({
  type: 'spring',
  stiffness: 180 * snap * profile.escapementSpringMultiplier,
  damping: (18 + 4 / Math.max(0.5, snap)) * profile.escapementDampingMultiplier,
  mass: 0.8,
});

/** The focal line's text, laid out and coloured once per size. */
interface Sweep {
  font: string;
  fontPx: number;
  layout: PendoloTextLayout;
  /** each wrapped row's runs of one colour, and its glyphs' left edges (CSS px; one more than glyphs) */
  rows: { runs: PendoloColorRun[]; offsets: number[]; timings: ReturnType<typeof buildLineGraphemeTimeline> }[];
}
/** A chorus line's emphasis, eased in and out as upstream's motion does over its transition. */
interface Emphasis {
  scale: number;
  halo: number;
}
const easeOut = (k: number) => 1 - (1 - k) * (1 - k);

export class PendoloEngine implements FoliaEngine {
  readonly id = 'pendolo';
  private readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  /** the gears, when their glow is a filter over them; the sweep's masked fill */
  private readonly gears = document.createElement('canvas');
  private readonly scratch = document.createElement('canvas');
  private readonly waveScratch = document.createElement('canvas');
  private readonly lines: Line[];
  private tuning: ReturnType<typeof tuningOf>;
  private readonly profile: PendoloMotionProfile;
  private readonly tick = new MotionProp('tick', 0);
  private ticked = false;
  private target = 0;
  private lastValid = 0;
  private observed = false;
  private readonly motion = createPendoloClockworkMotionState();
  private readonly heights = new Map<number, number>();
  private readonly sweeps = new Map<number, Sweep>();
  private readonly layouts = new Map<string, PendoloTextLayout>();
  private readonly emphasis = new Map<number, Emphasis>();
  private sizeKey = '';
  private W = 0;
  private H = 0;
  private px = 1;
  private lastNow = -1;
  private fontReady = false;
  private destroyed = false;
  // the drumhead
  private fx: PendoloBeatFxState = createPendoloBeatFxState();
  private readonly counter = createPendoloBeatCounter();
  private readonly triggers = readPendoloBeatTriggers(createPendoloBeatCounter());
  private readonly drumCursor = {
    key: null as string | null,
    time: null as number | null,
    next: 0,
    list: null as DrumHits | null,
  };
  private glow = 0;
  private readonly lean = { x: 0, y: 0, amount: 0, at: -1e9 };
  private readonly swell = { amount: 0, at: -1e9 };
  private fxFrame: PendoloBeatFxDrawFrame | null = null;
  private icon: Path2D | null | undefined;

  constructor(private readonly spec: FoliaEngineSpec & { tuning?: Record<string, unknown> }) {
    this.lines = spec.lines;
    this.tuning = tuningOf(spec.tuning);
    this.profile = resolvePendoloMotionProfile(spec.theme.animationIntensity);
  }

  get ready() {
    return true;
  }

  get hasLyrics() {
    return this.lines.length > 0;
  }

  private get theme() {
    return this.spec.theme;
  }
  private get family() {
    return resolveThemeFontStack(this.theme);
  }
  private get weight() {
    return resolveThemeFontWeight(this.theme, 400);
  }
  private get subtitleFamily() {
    return resolveThemeTranslationFontStack(this.theme);
  }
  private get primary() {
    return this.theme.primaryColor || '#FFFFFF';
  }
  private get accent() {
    return this.theme.accentColor || '#3B82F6';
  }
  private get secondary() {
    return this.theme.secondaryColor || '#9CA3AF';
  }
  private fontPx(focal: boolean) {
    return Math.round((focal ? FOCAL_FONT_PX : IDLE_FONT_PX) * this.spec.fontScale);
  }
  private font(focal: boolean) {
    return `${this.weight} ${this.fontPx(focal)}px ${this.family}`;
  }

  /** The wheel's frame: its hub, radii and the width a line may take (CSS px). */
  private geometry() {
    const { W, H, tuning } = this;
    const mirrored = tuning.mirrorLayout === true;
    const centerX = resolvePendoloWheelCenterX(W, tuning);
    const centerY = H * tuning.wheelCenterY;
    const short = Math.min(W, H);
    const baseRadius = short * tuning.arcRadius;
    const lyricRadiusOffset = short * 0.06;
    const maxItemX = centerX + baseRadius;
    const availableTextWidth = Math.max(
      140,
      Math.min(W * 0.46, mirrored ? centerX - baseRadius - 48 : W - maxItemX - 48),
    );
    return {
      mirrored,
      sideSign: mirrored ? -1 : 1,
      centerX,
      centerY,
      baseRadius,
      lyricRadiusOffset,
      lyricRingRadius: baseRadius + lyricRadiusOffset,
      availableTextWidth,
      angleStepRad: (tuning.arcAngleDeg * Math.PI) / 180 / Math.max(1, VISIBLE_WINDOW - 1),
    };
  }

  private textLayout(text: string, font: string, maxWidth: number, lineHeight: number) {
    const key = `${font}|${Math.round(maxWidth * 10)}|${lineHeight}|${text}`;
    let laid = this.layouts.get(key);
    if (!laid) {
      laid = buildPendoloTextLayout(text, font, maxWidth, lineHeight);
      if (this.layouts.size > 256) this.layouts.clear();
      this.layouts.set(key, laid);
    }
    return laid;
  }

  private tracks(line: Line, focal: boolean): PendoloSubtitleTrackSpec[] {
    return resolvePendoloSubtitleTracks(line, {
      mode: 'translation',
      hidden: !this.tuning.showTranslation,
      focal,
      subtitleFontScale: 1,
    });
  }
  private trackFont(track: PendoloSubtitleTrackSpec) {
    return buildPendoloSubtitleFontSpec(
      track,
      resolveThemeFontWeight(this.theme, track.fontWeightFallback),
      this.subtitleFamily,
    );
  }

  /** A line's reserved height on the wheel: its focal size, scaled up as the focal line is (lineBlockHeights). */
  private blockHeight(index: number, measureWidth: number) {
    let h = this.heights.get(index);
    if (h === undefined) {
      const line = this.lines[index]!;
      const fontPx = this.fontPx(true);
      const main = this.textLayout(
        line.fullText,
        this.font(true),
        measureWidth,
        Math.round(fontPx * FOCAL_LINE_HEIGHT),
      );
      const sub = sumPendoloSubtitleTrackHeights(
        this.tracks(line, true),
        (track) => this.textLayout(track.text, this.trackFont(track), measureWidth, track.lineHeightPx).height,
      );
      h = (main.height + sub) * this.tuning.activeScale;
      this.heights.set(index, h);
    }
    return h;
  }

  private sweep(index: number, maxWidth: number, accentMix: number): Sweep {
    const key = index * 8 + Math.round(accentMix * 4);
    const cached = this.sweeps.get(key);
    if (cached) return cached;
    const line = this.lines[index]!;
    const text = line.fullText;
    const fontPx = this.fontPx(true);
    const font = this.font(true);
    const lineHeight = Math.round(fontPx * FOCAL_LINE_HEIGHT);
    const layout = this.textLayout(text, font, maxWidth, lineHeight);
    const timings = buildLineGraphemeTimeline(line);
    const matchers = prepareWordColorMatchers(this.theme.wordColors ?? [], true);
    const ranges = buildWordColorRangesFromMatchers(text, matchers);
    let cursor = 0;
    const tokens: WordColorToken[] = splitLyricGraphemes(text).map((char, i) => {
      const startOffset = cursor;
      cursor += char.length;
      return { key: String(i), timed: true, startOffset, endOffset: cursor };
    });
    const colors = resolveTokenColorMap(tokens, ranges);
    const fill = mixColors(this.primary, this.accent, accentMix);
    const rows = layout.lines.map((row) => ({
      runs: buildPendoloColorRuns(row.text, row.graphemeStart, colors, fill),
      offsets: measureMonetGraphemeOffsets(row.text, fontPx, font),
      timings: timings.slice(row.graphemeStart, row.graphemeEnd),
    }));
    const made = { font, fontPx, layout, rows };
    if (this.sweeps.size > 32) this.sweeps.clear();
    this.sweeps.set(key, made);
    return made;
  }

  private resize(f: FoliaEngineFrame) {
    const px = Math.min(2, f.px);
    const width = Math.max(1, Math.round(f.W * px));
    const height = Math.max(1, Math.round(f.H * px));
    for (const c of [this.canvas, this.gears]) {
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
      this.heights.clear();
      this.sweeps.clear();
      this.layouts.clear();
    }
  }

  /** The wheel's anchor: the line playing, else half a step past the last one, else before the first (upstream's
   *  fallback anchor; no hand scrolling here). */
  private anchor(t: number) {
    const current = lineIndexAt(this.lines, t);
    if (current >= 0) {
      this.lastValid = current;
      this.observed = true;
    }
    return {
      current,
      target: resolvePendoloFallbackAnchorIndex(this.lines, current, this.lastValid, this.observed, t),
    };
  }

  /** 仿真鼓面: the drum hits heard since the last frame light the hub's halo, the jewels and the dials; a snare tilts
   *  the face toward where it struck, a kick swells it and, hard, shakes it. Returns the shake, the swell and the halo. */
  private stepDrums(now: number, dt: number, idle: boolean) {
    const strength =
      this.spec.beatFx && !this.spec.still && !idle ? getBeatEffectStrength(BEAT_EFFECT_IDS.pendoloDrumhead) : 0;
    const heard = getBeatFxHeard();
    const known = strength > 0 ? getDrumHits(heard.key) : null;
    const hits = known && (known.until === undefined || heard.time === null || heard.time < known.until) ? known : null;
    if (!hits) {
      this.counter.synced = false;
      this.glow = 0;
      this.fx = createPendoloBeatFxState();
      this.fxFrame = null;
      return { x: 0, y: 0, breath: 1, halo: 0, haloScale: DRUM_GLOW_SCALE };
    }
    const drum = this.readDrums(hits, heard.key, heard.time);
    const triggers = readPendoloBeatTriggers(this.counter, this.triggers);
    triggers.beats = 0;
    triggers.downbeats = 0;
    triggers.beatAccentGain = 0;
    triggers.downbeatAccentGain = 0;
    const state = stepPendoloBeatFx(this.fx, triggers, {
      now,
      dt,
      beatPeriod: getBeatFxBeatPeriod(),
      meshPoints: [],
      random: Math.random,
    });
    this.glow *= Math.exp(-dt / DRUM_GLOW_FALL_SECONDS);
    const hit = Math.max(drum.kick, drum.snare);
    if (hit > 0) {
      const punch = resolvePendoloWavePunch(hit, strength);
      this.glow = Math.max(this.glow, punch);
      state.jewelFlare = Math.max(state.jewelFlare, punch);
      state.smallJewelFlare = Math.max(state.smallJewelFlare, punch);
      state.tickDialLight = Math.max(state.tickDialLight, punch);
      state.outerDialLight = Math.max(state.outerDialLight, punch);
    }
    if (drum.snare > drum.kick) {
      const angle = Math.random() * Math.PI * 2;
      if (drum.snare >= DRUM_TILT_SHARE)
        Object.assign(this.lean, { x: Math.cos(angle), y: Math.sin(angle), amount: drum.snare * strength, at: now });
    } else if (drum.kick > 0) {
      Object.assign(this.swell, { amount: drum.kick * strength, at: now });
      if (drum.kick >= DRUM_SHAKE_SHARE) state.shake = Math.max(state.shake, Math.min(1.5, drum.kick * strength));
    }
    if (drum.hat > 0)
      state.tickDialLight = Math.max(state.tickDialLight, Math.min(1, DRUM_HAT_LIGHT * drum.hat * strength));
    if (this.glow < 0.005) this.glow = 0;
    const g = this.geometry();
    const wave = resolvePendoloWave(state, now, g.baseRadius, this.reach(g.centerX, g.centerY));
    lightPendoloDials(state, wave, g.baseRadius);
    const frame = (this.fxFrame ??= {
      jewelFlare: 0,
      smallJewelFlare: 0,
      tickDialLight: 0,
      outerDialLight: 0,
      sparks: state.sparks,
      offsetX: 0,
      offsetY: 0,
      wave: null,
      color: resolvePendoloBeatFxColor(this.accent),
    });
    frame.jewelFlare = state.jewelFlare;
    frame.smallJewelFlare = state.smallJewelFlare;
    frame.tickDialLight = state.tickDialLight;
    frame.outerDialLight = state.outerDialLight;
    frame.sparks = state.sparks;
    frame.wave = wave;
    const shake = resolvePendoloShake(state, Math.random);
    const since = now - this.lean.at;
    const lean = this.lean.amount * Math.exp(-DRUM_TILT_DECAY * since) * Math.cos(2 * Math.PI * DRUM_TILT_HZ * since);
    if (Math.abs(lean) >= 0.01) {
      shake.x += this.lean.x * DRUM_TILT_PX * lean;
      shake.y += this.lean.y * DRUM_TILT_PX * lean;
    }
    const grown = now - this.swell.at;
    const swell =
      this.swell.amount * Math.exp(-grown / DRUM_BREATH_SECONDS) * Math.cos(2 * Math.PI * DRUM_BREATH_HZ * grown);
    return {
      x: shake.x,
      y: shake.y,
      breath: Math.abs(swell) < 0.01 ? 1 : 1 + DRUM_BREATH * swell,
      halo: this.glow,
      haloScale: DRUM_GLOW_SCALE + (1 - DRUM_GLOW_SCALE) * this.glow,
    };
  }

  /** The strongest kick, snare and hat heard since the last frame (none across a seek). */
  private readDrums(hits: DrumHits, key: string | null, time: number | null) {
    const out = { kick: 0, snare: 0, hat: 0 };
    const c = this.drumCursor;
    if (time === null) {
      c.time = null;
      return out;
    }
    const seek = c.key !== key || c.time === null || time < c.time || time - c.time > DRUM_MAX_STEP_SECONDS;
    const from = seek ? time : c.list !== hits ? (c.time ?? time) : null;
    if (from !== null) {
      let next = 0;
      while (next < hits.times.length && hits.times[next]! <= from) next += 1;
      c.next = next;
      c.list = hits;
      c.key = key;
      if (seek) {
        c.time = time;
        return out;
      }
    }
    while (c.next < hits.times.length && hits.times[c.next]! <= time) {
      const strength = hits.strengths[c.next]!;
      const kind = hits.kinds[c.next];
      if (kind === DRUM_KICK) out.kick = Math.max(out.kick, strength);
      else if (kind === DRUM_SNARE) out.snare = Math.max(out.snare, strength);
      else if (kind === DRUM_HAT) out.hat = Math.max(out.hat, strength);
      c.next += 1;
    }
    c.time = time;
    return out;
  }

  /** How far the halo reaches: past the far corner, wherever the wheel sits. */
  private reach(cx: number, cy: number) {
    return Math.hypot(Math.max(cx, this.W - cx), Math.max(cy, this.H - cy)) * 1.05;
  }

  private draw(f: FoliaEngineFrame) {
    const now = f.purpose === 'offline' ? f.t : performance.now() / 1000;
    const dt = this.lastNow < 0 ? 1 / 60 : Math.min(0.05, Math.max(0, now - this.lastNow));
    this.lastNow = now;
    const t = f.t;
    const geo = this.geometry();
    const { centerX, centerY, baseRadius, sideSign, mirrored } = geo;

    // the escapement: the wheel steps to the anchor on its spring
    const { current, target } = this.anchor(t);
    if (!this.ticked) {
      this.tick.set(target);
      this.ticked = true;
    } else if (target !== this.target) this.tick.to(target, tickSpring(this.tuning.tickSnappiness, this.profile), now);
    this.target = target;
    const value = this.tick.get(now) as number;
    const wheelDeg = (-(value - target) * geo.angleStepRad * 180) / Math.PI;
    const railDeg = wheelDeg * sideSign;
    const correctionDeg = -railDeg * 0.65;

    const g = this.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.setTransform(this.px, 0, 0, this.px, 0, 0);

    const drums = this.stepDrums(now, dt, !f.playing);
    if (drums.halo > 0) this.drawHalo(g, centerX, centerY, drums.halo, drums.haloScale);

    // the shake and the kick's swell move the clockwork and the lyrics together, about the hub
    g.save();
    g.translate(drums.x, drums.y);
    g.translate(centerX, centerY);
    g.scale(drums.breath, drums.breath);
    g.translate(-centerX, -centerY);
    this.drawClockwork(g, f, geo, value * geo.angleStepRad, dt);
    if (this.tuning.showGearDecor !== 'none')
      this.drawBalanceIcon(g, centerX + sideSign * baseRadius * 0.2, centerY - baseRadius * 0.75, baseRadius);

    const measureWidth = geo.availableTextWidth / this.tuning.activeScale;
    const heights: number[] = [];
    for (let i = 0; i < this.lines.length; i++)
      heights[i] = Math.abs(i - target) > 10 ? 0 : this.blockHeight(i, measureWidth);
    const items = calculatePendoloWheelLayout(
      this.lines,
      target,
      0,
      this.W,
      this.H,
      this.tuning,
      geo.lyricRadiusOffset,
      heights,
    );
    g.translate(centerX, centerY);
    g.rotate((railDeg * Math.PI) / 180);
    g.translate(-centerX, -centerY);
    for (const item of items) this.drawLine(g, item, current, wheelDeg, correctionDeg, geo, t, now, dt, mirrored);
    g.restore();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.filter = 'none';
    g.globalCompositeOperation = 'source-over';
  }

  /** The drum halo: a soft band at the front of a circle out of the hub, clear behind it (additive). */
  private drawHalo(g: CanvasRenderingContext2D, cx: number, cy: number, opacity: number, scale: number) {
    const r = this.reach(cx, cy) * scale;
    const [cr, cg, cb] = resolvePendoloBeatFxColor(this.accent);
    const at = (a: number) => `rgba(${cr},${cg},${cb},${a * opacity})`;
    const grad = g.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, at(0));
    grad.addColorStop(0.45, at(0));
    grad.addColorStop(0.65, at(HALO_ALPHA * 0.15));
    grad.addColorStop(0.88, at(HALO_ALPHA));
    grad.addColorStop(1, at(0));
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = grad;
    g.fillRect(cx - r, cy - r, r * 2, r * 2);
    g.restore();
  }

  /** The gear train with upstream's Canvas2D renderer, mirrored as its projection says, the line glow (a CSS
   *  drop-shadow upstream) a filter over it. */
  private drawClockwork(
    g: CanvasRenderingContext2D,
    f: FoliaEngineFrame,
    geo: ReturnType<PendoloEngine['geometry']>,
    escapementAngle: number,
    dt: number,
  ) {
    const tuning = this.tuning;
    const showCover = tuning.showCoverOnWatchFace === true;
    if (tuning.showGearDecor === 'none' && !tuning.showCenterGradient && !showCover) return;
    const motion = stepPendoloClockworkMotion(
      this.motion,
      this.spec.still ? 0 : dt,
      liveBands.bass.get(),
      !f.playing || this.spec.still,
      this.profile,
      null,
    );
    const projection = geo.mirrored
      ? buildPendoloDialProjection(buildPendoloTiltProjection(0, 0, this.W, this.H), true).matrix
      : null;
    const input: PendoloClockworkFrameInput = {
      centerX: geo.centerX,
      centerY: geo.centerY,
      baseRadius: geo.baseRadius,
      lyricRingRadius: geo.lyricRingRadius,
      escapementAngle,
      phase: motion.phase,
      bassOscillation: motion.bassOscillation,
      secondGearAngle: motion.secondGearAngle,
      transBeatAngle: motion.transBeatAngle,
      primaryTextColor: this.primary,
      accentTextColor: this.accent,
      backgroundColor: this.theme.backgroundColor || '#000000',
      showGearDecor: tuning.showGearDecor,
      showCenterGradient: tuning.showCenterGradient !== false,
      showCover,
      coverImage: showCover ? (f.cover ?? null) : null,
      projection,
      projectionPerspective: false,
      mirrored: geo.mirrored,
      parallaxScalePx: 0,
    };
    const glow = tuning.enableLineGlow === true;
    let c = g;
    if (glow) {
      c = this.gears.getContext('2d')!;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, this.gears.width, this.gears.height);
      c.setTransform(g.getTransform());
    }
    const dial = () => {
      if (!projection) return;
      const m = projection;
      c.translate(input.centerX, input.centerY);
      c.transform(m[0]!, m[3]!, m[1]!, m[4]!, 0, 0);
      c.translate(-input.centerX, -input.centerY);
    };
    c.save();
    dial();
    drawPendoloClockwork2d(c, input);
    c.restore();
    const fx = this.fxFrame;
    if (fx) {
      if (fx.wave)
        drawPendoloWaveLens2d(
          c,
          c.canvas as HTMLCanvasElement,
          this.waveScratch,
          input,
          fx.wave,
          fx.color,
          this.W,
          this.H,
        );
      c.save();
      dial();
      drawPendoloBeatFxOverlay2d(c, input, fx);
      c.restore();
    }
    if (glow) {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      const k = this.px;
      g.filter = `drop-shadow(0 0 ${4 * k}px ${colorWithAlpha(this.accent, 0.65)}) drop-shadow(0 0 ${12 * k}px ${colorWithAlpha(this.accent, 0.3)})`;
      g.drawImage(this.gears, 0, 0);
      g.restore();
    }
  }

  /** The theme's first lyric icon (a star where it has none) over the balance wheel, as upstream's lucide icon:
   *  its size a share of the radius, a 1.2 px stroke, the accent at 62 %. */
  private drawBalanceIcon(g: CanvasRenderingContext2D, x: number, y: number, baseRadius: number) {
    if (this.icon === undefined) {
      const node = resolveLucideIconNode(this.theme.lyricsIcons?.[0]) ?? resolveLucideIconNode('star');
      this.icon = node ? lucideIconPath2d(node) : null;
    }
    if (!this.icon) return;
    const size = Math.max(14, baseRadius * 0.13);
    const k = size / 24;
    g.save();
    g.translate(x - size / 2, y - size / 2);
    g.scale(k, k);
    g.lineWidth = 1.2 / k;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = colorWithAlpha(this.accent, 0.62);
    g.stroke(this.icon);
    g.restore();
  }

  /** One line on the rail (the rail's turn already applied): its box hangs from its anchor, turned back by most of the
   *  rail's turn and leaning with its place on the arc about the box's left middle (right, mirrored), scaled there,
   *  its content lifted by half the box (upstream's translateY(-50%) inside the box the transforms are about). */
  private drawLine(
    g: CanvasRenderingContext2D,
    item: PendoloLineItem,
    current: number,
    wheelDeg: number,
    correctionDeg: number,
    geo: ReturnType<PendoloEngine['geometry']>,
    t: number,
    now: number,
    dt: number,
    mirrored: boolean,
  ) {
    const opacity = resolvePendoloRotatingLineOpacity(item.angleDeg, wheelDeg, item.alpha);
    const chorus = resolvePendoloChorusPresentation(
      item.line.isChorus,
      item.isActive && item.index === current,
      this.profile,
    );
    const emphasis = this.ease(item.index, chorus.haloScale, chorus.isActive ? 1 : 0, chorus.transitionDuration, dt);
    if (opacity < 0.003) return;
    const focal = item.isActive;
    const maxWidth = geo.availableTextWidth / item.scale;
    const fontPx = this.fontPx(focal);
    const tracks = this.tracks(item.line, focal);
    // the box: the text, then each subtitle row below it with its gap
    let textHeight: number;
    let textWidth: number;
    let sweep: Sweep | null = null;
    let idle: PendoloTextLayout | null = null;
    if (focal) {
      sweep = this.sweep(item.index, maxWidth, chorus.accentMix);
      textHeight = sweep.layout.height;
      textWidth = maxWidth;
    } else {
      idle = this.textLayout(item.line.fullText, this.font(false), maxWidth, fontPx * IDLE_LINE_HEIGHT);
      textHeight = idle.height;
      textWidth = Math.max(0, ...idle.lines.map((l) => l.width));
    }
    const rows = tracks.map((track) => {
      const laid = this.textLayout(track.text, this.trackFont(track), maxWidth, track.lineHeightPx);
      return { track, laid, gap: track.gapEm * track.fontPx };
    });
    let h = textHeight;
    for (const r of rows) {
      h += r.gap + r.laid.height;
      textWidth = Math.max(textWidth, ...r.laid.lines.map((l) => l.width));
    }

    g.save();
    g.globalAlpha = Math.min(1, opacity);
    g.translate(item.x, item.y + h / 2);
    g.rotate((correctionDeg * Math.PI) / 180);
    g.rotate((geo.sideSign * item.angleDeg * 0.35 * Math.PI) / 180);
    const s = item.scale * emphasis.scale;
    g.scale(s, s);
    // (the box's left edge at 0, its top at -h/2; the content lifted by half of it; mirrored, its right edge at 0)
    const left = mirrored ? -textWidth : 0;
    if (emphasis.halo > 0.002)
      this.drawChorusHalo(g, left, -h / 2, textWidth, h, chorus.haloOpacity * easeOut(emphasis.halo), mirrored);
    let y = -h;
    if (sweep) this.drawSweep(g, sweep, item.line, left, y, maxWidth, t, chorus, mirrored);
    else if (idle) {
      g.font = this.font(false);
      g.fillStyle = colorWithAlpha(this.primary, 0.75);
      this.rows(g, idle, left, y, mirrored ? textWidth : 0, mirrored, fontPx * 0.01);
    }
    y += textHeight;
    for (const { track, laid, gap } of rows) {
      y += gap;
      g.save();
      g.globalAlpha *= track.opacityFactor;
      g.font = this.trackFont(track);
      g.fillStyle = focal ? this.secondary : colorWithAlpha(this.secondary, 0.6);
      this.rows(g, laid, left, y, mirrored ? textWidth : 0, mirrored, track.fontPx * 0.01);
      g.restore();
      y += laid.height;
    }
    g.restore();
    void now;
  }

  /** A chorus line's emphasis, moving to its targets over upstream's transition (easeOut): the scale both ways, the
   *  halo in (it is gone at once when the chorus ends, as upstream unmounts it). */
  private ease(index: number, scaleTo: number, haloTo: number, duration: number, dt: number): Emphasis {
    let e = this.emphasis.get(index);
    if (!e) {
      e = { scale: scaleTo, halo: 0 };
      this.emphasis.set(index, e);
      if (this.emphasis.size > 64) this.emphasis.delete(this.emphasis.keys().next().value as number);
    }
    const k = Math.min(1, (dt / Math.max(0.05, duration)) * 3);
    e.scale += (scaleTo - e.scale) * k;
    e.halo = haloTo === 0 ? 0 : Math.min(1, e.halo + dt / Math.max(0.05, duration));
    return e;
  }

  /** Wrapped rows of one colour, each its line height, the glyph centred in it as a CSS line box sets it. */
  private rows(
    g: CanvasRenderingContext2D,
    laid: PendoloTextLayout,
    left: number,
    top: number,
    boxWidth: number,
    alignRight: boolean,
    spacing: number,
  ) {
    g.letterSpacing = `${spacing}px`;
    const m = g.measureText('Hg');
    const lift = (laid.lineHeight - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent;
    laid.lines.forEach((row, i) => {
      const x = alignRight ? left + boxWidth - row.width : left;
      g.fillText(row.text, x, top + i * laid.lineHeight + lift);
    });
    g.letterSpacing = '0px';
  }

  /** The chorus halo: a blurred radial wash of the accent behind the line, 0.7 em × 1.1 em past its box. */
  private drawChorusHalo(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    alpha: number,
    mirrored: boolean,
  ) {
    const ix = 1.1 * PAGE_EM,
      iy = 0.7 * PAGE_EM;
    const bx = x - ix,
      by = y - iy,
      bw = w + ix * 2,
      bh = h + iy * 2;
    const cx = bx + bw * (mirrored ? 0.58 : 0.42),
      cy = by + bh / 2;
    // (CSS's farthest-corner circle)
    const r = Math.hypot(Math.max(cx - bx, bx + bw - cx), bh / 2);
    const grad = g.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, colorWithAlpha(this.accent, 0.14 * alpha));
    grad.addColorStop(0.55, colorWithAlpha(this.accent, 0.035 * alpha));
    grad.addColorStop(0.82, colorWithAlpha(this.accent, 0));
    g.save();
    g.filter = `blur(${Math.round(10 * this.profile.chorusGlowMultiplier) * this.px * Math.abs(g.getTransform().a / this.px)}px)`;
    g.fillStyle = grad;
    g.beginPath();
    g.roundRect(bx, by, bw, bh, 16);
    g.fill();
    g.restore();
  }

  /** The line being sung: its text dimmed, and over it the coloured text revealed glyph by glyph through a mask with a
   *  soft edge (PendoloActiveLyricSweep), glowing in a chorus. */
  private drawSweep(
    g: CanvasRenderingContext2D,
    sweep: Sweep,
    line: Line,
    left: number,
    top: number,
    boxWidth: number,
    t: number,
    chorus: ReturnType<typeof resolvePendoloChorusPresentation>,
    alignRight: boolean,
  ) {
    const { layout, fontPx, font } = sweep;
    g.font = font;
    const m = g.measureText('Hg');
    const lh = layout.lineHeight;
    const lift = (lh - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent;
    const fill = mixColors(this.primary, this.accent, chorus.accentMix);
    const glowPad = chorus.isActive ? Math.ceil(fontPx * 0.7 * chorus.glowMultiplier + 10) : 0;
    const soft = Math.min(Math.max(fontPx * 0.42, 8), 16);
    const scale = Math.abs(Math.hypot(g.getTransform().a, g.getTransform().b));
    layout.lines.forEach((row, i) => {
      const x = alignRight ? left + boxWidth - row.width : left;
      const y = top + i * lh;
      g.fillStyle = colorWithAlpha(this.primary, 0.52);
      g.fillText(row.text, x, y + lift);
      const r = sweep.rows[i]!;
      const full = r.offsets[r.offsets.length - 1] ?? row.width;
      let width = full;
      if (r.timings.length === 0) width = t >= line.endTime ? full : 0;
      else if (t <= r.timings[0]!.startTime) width = 0;
      else
        for (let k = 0; k < r.timings.length; k++) {
          const tm = r.timings[k]!;
          const a = r.offsets[k] ?? 0,
            b = r.offsets[k + 1] ?? a;
          if (t < tm.startTime) {
            width = a;
            break;
          }
          if (t <= tm.endTime) {
            width = a + (b - a) * ((t - tm.startTime) / Math.max(0.001, tm.endTime - tm.startTime));
            break;
          }
        }
      if (t < (r.timings[0]?.startTime ?? line.endTime) || width <= 0) return;
      // the fill on a scratch of its own at device scale, masked, then set over the dimmed text (with its glow)
      const sw = Math.ceil((row.width + glowPad * 2 + soft) * scale) + 2,
        sh = Math.ceil((lh + glowPad * 2) * scale) + 2;
      const c = this.scratch;
      if (c.width < sw || c.height < sh) {
        c.width = Math.max(c.width, sw);
        c.height = Math.max(c.height, sh);
      }
      const s = c.getContext('2d')!;
      s.setTransform(1, 0, 0, 1, 0, 0);
      s.clearRect(0, 0, sw, sh);
      s.setTransform(scale, 0, 0, scale, glowPad * scale, glowPad * scale);
      s.font = font;
      let cx = 0;
      for (const run of r.runs) {
        s.fillStyle = run.color;
        s.fillText(run.text, cx, lift);
        cx += s.measureText(run.text).width;
      }
      const mask = s.createLinearGradient(0, 0, width + soft, 0);
      const edge = Math.max(width - soft, 0) / (width + soft);
      mask.addColorStop(0, '#000');
      mask.addColorStop(edge, '#000');
      mask.addColorStop(width / (width + soft), 'rgba(0,0,0,0.84)');
      mask.addColorStop(1, 'rgba(0,0,0,0)');
      s.globalCompositeOperation = 'destination-in';
      s.fillStyle = mask;
      s.fillRect(-glowPad, -glowPad, sw / scale, sh / scale);
      s.globalCompositeOperation = 'source-over';
      g.save();
      if (chorus.isActive) {
        const k = scale;
        g.filter =
          `drop-shadow(0 0 ${Math.round(fontPx * 0.3 * chorus.glowMultiplier) * k}px ${colorWithAlpha(fill, 0.72)}) ` +
          `drop-shadow(0 0 ${Math.round(fontPx * 0.62 * chorus.glowMultiplier) * k}px ${colorWithAlpha(this.accent, 0.28)})`;
      }
      g.drawImage(c, 0, 0, sw, sh, x - glowPad, y - glowPad, sw / scale, sh / scale);
      g.restore();
    });
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    if (this.destroyed || !this.hasLyrics) return;
    if (!this.fontReady) {
      const load = document.fonts.load(this.font(true).replace(/[\d.]+px/, '48px')).catch(() => []);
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
    if (f.alpha >= 0.999) return { source: this.canvas, width: this.canvas.width, height: this.canvas.height };
    // the effect view's own fade
    const c = this.gears;
    const g = c.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.width, c.height);
    g.globalAlpha = Math.max(0, f.alpha);
    g.drawImage(this.canvas, 0, 0);
    g.globalAlpha = 1;
    return { source: c, width: c.width, height: c.height };
  }

  setTuning(tuning: Record<string, unknown>) {
    this.tuning = tuningOf(tuning);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.heights.clear();
    this.sweeps.clear();
    this.layouts.clear();
    for (const c of [this.canvas, this.gears, this.scratch, this.waveScratch]) {
      c.width = 0;
      c.height = 0;
    }
  }
}
