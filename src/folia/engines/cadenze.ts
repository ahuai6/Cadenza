// Cadenze (心象) on Cadenza's engine: Folia's heavy-layout style, upstream named "cadenza" (renamed here so it does not
// read as the app). Each line is laid out word by word ahead of time, every word given its own place, size, tilt and
// drift; a word waits small, tilted and blurred, swells and glows while it is sung, then drifts off and fades. Upstream
// is React writing each word's DOM node every frame and a canvas for the chorus ripples (cadenza/VisualizerCadenza.tsx);
// its layout, placement and envelope modules are vendored as they are, and this redraws the frame loop on a 2D canvas
// step for step: each word's eased state, its body with its blur, its glyph glow, the chorus ripple, and the line's
// own fade, blur and scale. Subtitles and the waiting text are Cadenza's.
import type { Line } from '../vendor/types';
import { DEFAULT_CADENZA_TUNING } from '../vendor/types';
import { colorWithAlpha, mixColors } from '../vendor/utils/colorMix';
import { buildPreparedState } from '../vendor/components/visualizer/cadenza/cadenzaPreparedState';
import type {
  AnimatedPlacementState,
  PreparedState,
  WordPlacement,
} from '../vendor/components/visualizer/cadenza/cadenzaTypes';
import {
  ACTIVE_PULSE_FREQUENCY,
  clamp,
  getClassicBodyMix,
  getClassicCharGlow,
  getClassicGlowEnvelope,
  getClassicLineEnvelope,
  getClassicPassedDrift,
  getWordProgress,
  getWordStatus,
  isCJK,
  mix,
  resolveLineRenderTiming,
  splitGraphemes,
} from '../vendor/components/visualizer/cadenza/cadenzaEnvelopes';
import type { WorldLayer } from '../../core/layer';
import { livePower } from '../live';
import { fillBlurred, measurer, shadowOnly } from './glowWord';
import { lineIndexAt } from './lineIndex';
import type { FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

/** Words are drawn waiting first and active last, so the word being sung sits on top. */
const STATUS_DRAW_ORDER = ['waiting', 'passed', 'active'] as const;
/** The line layer's transform origin: centred, 42% down (where the line's focus sits). */
const ORIGIN_Y = 0.42;
/** A word's glow: three 40px text shadows (upstream's buildDomTextShadow), their alphas against the intensity. */
const GLOW_RADIUS = 40;
const GLOW_LAYERS: [number, number][] = [
  [0.98, 1],
  [0.92, 0.92],
  [0.35, 0.26],
];

/** What one word's glyphs need, worked out once per prepared line. */
interface WordText {
  glyphs: string[];
  /** each glyph's left in the word (CSS px) */
  lefts: number[];
  cjk: boolean;
  /** the word's ink ascent and where its baseline sits in a line-height:1 box (CSS px) */
  ascent: number;
  baseline: number;
}

export class CadenzeEngine implements FoliaEngine {
  readonly id = 'cadenze';
  private readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private readonly work = document.createElement('canvas');
  private readonly w = this.work.getContext('2d')!;
  private readonly lines: Line[];
  private readonly prepared = new Map<number, PreparedState | null>();
  private readonly animated = new Map<string, AnimatedPlacementState>();
  private readonly texts = new Map<WordPlacement, WordText>();
  /** the words on screen in the order they appeared (upstream appends a word's node when it first shows) */
  private shownOrder: string[] = [];
  private shownLine: PreparedState | null = null;
  private sizeKey = '';
  private W = 0;
  private H = 0;
  private px = 1;
  private lastNow = -1;
  private lineEnvelope = { opacity: 0, blur: 0, scale: 1 };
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

  private preparedFor(index: number) {
    if (this.prepared.has(index)) return this.prepared.get(index)!;
    const t = DEFAULT_CADENZA_TUNING;
    const state = buildPreparedState(this.lines[index]!, {
      showText: true,
      viewport: { width: this.W, height: this.H },
      theme: this.spec.theme,
      tuning: { fontScale: t.fontScale * this.spec.fontScale, widthRatio: t.widthRatio },
    });
    this.prepared.set(index, state);
    return state;
  }

  private textOf(placement: WordPlacement, state: PreparedState) {
    let entry = this.texts.get(placement);
    if (entry) return entry;
    const measure = measurer(state.font);
    const glyphs = splitGraphemes(placement.text);
    const lefts: number[] = [];
    let prefix = '';
    for (const glyph of glyphs) {
      lefts.push(prefix ? measure(prefix) : 0);
      prefix += glyph;
    }
    const g = this.w;
    g.font = state.font;
    const ink = g.measureText(placement.text);
    const box = g.measureText('Hg');
    const a = box.fontBoundingBoxAscent;
    const d = box.fontBoundingBoxDescent;
    entry = {
      glyphs,
      lefts,
      cjk: isCJK(placement.text),
      ascent: ink.actualBoundingBoxAscent || state.fontPx * 0.78,
      // (a line-height:1 box: the font's content area centred in one em, the baseline at its ascent)
      baseline: (state.fontPx - (a + d)) / 2 + a,
    };
    this.texts.set(placement, entry);
    return entry;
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
    const key = `${f.W}|${f.H}|${this.spec.fontScale}`;
    if (key !== this.sizeKey) {
      this.sizeKey = key;
      this.prepared.clear();
      this.texts.clear();
      this.animated.clear();
      this.shownOrder = [];
    }
  }

  private draw(f: FoliaEngineFrame) {
    const now = f.purpose === 'offline' ? f.t : performance.now() / 1000;
    // (upstream's animation frames always move on; a second draw of the same moment, which Cadenza makes, does not ease)
    const step = now - this.lastNow;
    const dt = this.lastNow < 0 ? 1 / 60 : step <= 1e-6 ? 0 : clamp(step, 1 / 240, 0.05);
    this.lastNow = now;
    const g = this.w;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.work.width, this.work.height);
    const index = lineIndexAt(this.lines, f.t);
    const line = index >= 0 ? this.lines[index]! : null;
    const state = line ? this.preparedFor(index) : null;
    // (the next line laid out ahead, as upstream's prepareActiveAndUpcoming does)
    if (index + 1 < this.lines.length && index + 1 >= 0) this.preparedFor(index + 1);
    if (state !== this.shownLine) {
      // (a new line's placements: the eased states of the last one's words are dropped)
      this.shownLine = state;
      const ids = new Set(state?.placements.map((p) => p.id));
      for (const key of [...this.animated.keys()]) if (!ids.has(key)) this.animated.delete(key);
    }
    if (!line || !state) {
      this.lineEnvelope = { opacity: 0, blur: 0, scale: 1 };
      this.shownOrder = [];
      return;
    }
    const theme = this.spec.theme;
    const tuning = DEFAULT_CADENZA_TUNING;
    const time = f.t;
    const W = this.W;
    const timing = resolveLineRenderTiming(line);
    this.lineEnvelope = getClassicLineEnvelope(time, line, timing);
    const reveal = timing.wordRevealMode;
    const instant = reveal === 'instant';
    const playing = f.playing && !this.spec.still;
    const energy = playing ? clamp(livePower.get() / 255, 0, 1) : 0;
    const motionEnergy = energy * tuning.motionAmount;
    const focusY = this.H * 0.42 + Math.sin(time * 2.3) * (3 + motionEnergy * 8);
    const byStatus: Record<(typeof STATUS_DRAW_ORDER)[number], WordPlacement[]> = {
      waiting: [],
      passed: [],
      active: [],
    };
    for (const p of state.placements) byStatus[getWordStatus(time, timing, p.word)].push(p);

    interface Drawn {
      placement: WordPlacement;
      s: AnimatedPlacementState;
      status: (typeof STATUS_DRAW_ORDER)[number];
      progress: number;
    }
    const drawn = new Map<string, Drawn>();
    let order = -1;
    for (const status of STATUS_DRAW_ORDER) {
      for (const p of byStatus[status]) {
        order += 1;
        const progress = getWordProgress(time, reveal, p.word);
        const passedAlpha = instant ? 0 : theme.animationIntensity === 'chaotic' ? 0.9 : 0.82;
        const pulse =
          status === 'active' && !instant
            ? 1 + Math.sin(time * ACTIVE_PULSE_FREQUENCY + p.word.startTime * 5) * 0.04 * tuning.motionAmount
            : 1;
        const drift = instant ? 0 : getClassicPassedDrift(time, p.word);
        const targetScale =
          status === 'waiting'
            ? instant
              ? p.scale
              : Math.max(p.scale * 0.5, 0.5)
            : status === 'active'
              ? instant
                ? p.scale
                : p.scale * 1.3 * pulse
              : p.scale;
        const targetRotation =
          status === 'waiting'
            ? instant
              ? p.rotate
              : p.rotate + 20
            : status === 'passed'
              ? instant
                ? p.rotate
                : p.rotate + p.passedRotate * drift
              : p.rotate;
        const floatX = Math.sin(time * 1.2 + order * 0.6) * motionEnergy * 4;
        const floatY = Math.cos(time * 1.5 + order * 0.4) * motionEnergy * 2.5;
        const driftX = status === 'passed' ? p.passedDriftX * drift : 0;
        const driftY = status === 'passed' ? p.passedDriftY * drift : 0;
        const targetX = W / 2 + p.x + floatX + driftX + (status === 'waiting' ? p.entryOffsetX : 0);
        const targetY = focusY + p.y + floatY + driftY + (status === 'waiting' ? p.entryOffsetY : 0);
        const targetBody = status === 'waiting' ? 0 : status === 'active' ? 1 : passedAlpha;
        const targetBlur = status === 'waiting' && !instant ? 10 : 0;
        const targetMix = getClassicBodyMix(time, timing, p.word);
        const targetGlow = getClassicGlowEnvelope(time, timing, p.word);
        const move = 1 - Math.exp(-11 * dt);
        const look = 1 - Math.exp(-14 * dt);
        const startActive = instant && time >= p.word.startTime;
        const s = this.animated.get(p.id) ?? {
          x: W / 2 + p.x + p.entryOffsetX,
          y: focusY + p.y + p.entryOffsetY,
          rotation: startActive ? targetRotation : targetRotation + 16,
          scale: startActive ? targetScale : Math.max(p.scale * 0.5, 0.5),
          bodyAlpha: startActive ? targetBody : 0,
          blur: startActive ? targetBlur : 10,
          activeMix: startActive ? targetMix : 0,
          glowAlpha: startActive ? targetGlow : 0,
        };
        s.x = mix(s.x, targetX, move);
        s.y = mix(s.y, targetY, move);
        s.rotation = mix(s.rotation, targetRotation, move);
        s.scale = mix(s.scale, targetScale, move);
        s.bodyAlpha = mix(s.bodyAlpha, targetBody, look);
        s.blur = mix(s.blur, targetBlur, look);
        s.activeMix = mix(s.activeMix, targetMix, look);
        s.glowAlpha = mix(s.glowAlpha, targetGlow, 1 - Math.exp(-16 * dt));
        this.animated.set(p.id, s);
        if (s.bodyAlpha < 0.015 && s.glowAlpha < 0.015) continue;
        drawn.set(p.id, { placement: p, s, status, progress });
      }
    }

    // (upstream stacks the words' DOM nodes in the order they appeared: a word that drops out and comes back is on top)
    this.shownOrder = this.shownOrder.filter((id) => drawn.has(id));
    const known = new Set(this.shownOrder);
    for (const id of drawn.keys()) if (!known.has(id)) this.shownOrder.push(id);
    for (const id of this.shownOrder) this.word(g, drawn.get(id)!, state, time, timing, reveal);

    // The chorus ripples, on the canvas above the words.
    if (line.isChorus) {
      g.setTransform(this.px, 0, 0, this.px, 0, 0);
      g.lineWidth = 1.2;
      for (const status of STATUS_DRAW_ORDER) {
        for (const p of byStatus[status]) {
          const d = drawn.get(p.id);
          if (!d || status !== 'active' || p.isInterlude) continue;
          const vw = p.width * d.s.scale;
          const vh = p.height * d.s.scale;
          const radius = Math.max(vw, vh * 1.08) * (0.55 + d.progress * 0.45);
          g.strokeStyle = colorWithAlpha(p.color, 0.45 * (1 - d.progress) * d.s.bodyAlpha);
          g.beginPath();
          g.arc(d.s.x - (vw - p.width) / 2 + vw / 2, d.s.y - vh * 0.42, radius, 0, Math.PI * 2);
          g.stroke();
        }
      }
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
  }

  /** One word: its glow spans (transparent text casting the glow, under the body) and its body with its blur, in the
   *  word's rotated and scaled frame anchored at its centre line. */
  private word(
    g: CanvasRenderingContext2D,
    d: { placement: WordPlacement; s: AnimatedPlacementState },
    state: PreparedState,
    time: number,
    timing: ReturnType<typeof resolveLineRenderTiming>,
    reveal: string,
  ) {
    const { placement: p, s } = d;
    const text = this.textOf(p, state);
    const theme = this.spec.theme;
    const tuning = DEFAULT_CADENZA_TUNING;
    g.setTransform(this.px, 0, 0, this.px, 0, 0);
    g.translate(s.x + p.width / 2, s.y - p.height * 0.42);
    g.rotate((s.rotation * Math.PI) / 180);
    g.scale(s.scale, s.scale);
    g.translate(-p.width / 2, p.height * 0.42 - text.ascent);
    g.font = state.font;
    g.letterSpacing = '0px';
    const k = this.px * s.scale;
    const glowAlpha = clamp(s.glowAlpha, 0, 1) * Math.max(tuning.glowIntensity, 0);
    const split = reveal === 'normal' && !text.cjk && text.glyphs.length > 1;
    const glow = (str: string, x: number, intensity: number) => {
      const level = clamp(intensity, 0, 1.6);
      if (level <= 0.01) return;
      g.globalAlpha = 1;
      // (text shadows paint last-listed first)
      for (let i = GLOW_LAYERS.length - 1; i >= 0; i--) {
        const [cap, gain] = GLOW_LAYERS[i]!;
        const color = colorWithAlpha(p.color, Math.min(cap, level * gain));
        shadowOnly(g, color, (GLOW_RADIUS / 2) * k, (dx) => g.fillText(str, x + dx, text.baseline));
      }
    };
    if (split) {
      text.glyphs.forEach((glyph, i) => {
        const intensity =
          getClassicCharGlow(
            time,
            p.word,
            p.fragmentStartInWord + i,
            Math.max(p.wordGraphemeCount, text.glyphs.length),
            p.wordGraphemeTimings,
          ) * glowAlpha;
        glow(glyph, text.lefts[i]!, intensity);
      });
    } else glow(p.text, 0, getClassicGlowEnvelope(time, timing, p.word) * glowAlpha);
    const color = mixColors(theme.primaryColor, p.color, s.activeMix);
    fillBlurred(g, p.text, 0, text.baseline, color, s.bodyAlpha, s.blur > 0.05 ? s.blur * k : 0);
  }

  /** The line layer onto the output: its envelope's opacity, blur and scale about (50%, 42%), the frame's fade. */
  private composite(f: FoliaEngineFrame) {
    const env = this.lineEnvelope;
    const opacity = env.opacity * f.alpha;
    const g = this.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (opacity <= 0.002) return this.canvas;
    if (opacity >= 0.999 && Math.abs(env.scale - 1) < 1e-4 && env.blur <= 0.05) return this.work;
    g.globalAlpha = Math.min(1, opacity);
    g.filter = env.blur > 0.05 ? `blur(${env.blur * this.px}px)` : 'none';
    const ox = this.canvas.width / 2;
    const oy = this.canvas.height * ORIGIN_Y;
    g.translate(ox, oy);
    g.scale(env.scale, env.scale);
    g.drawImage(this.work, -ox, -oy);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.filter = 'none';
    g.globalAlpha = 1;
    return this.canvas;
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    if (this.destroyed || !this.hasLyrics) return;
    if (!this.fontReady) {
      this.resize(f);
      const first = this.preparedFor(Math.max(0, lineIndexAt(this.lines, f.t)));
      const load = first ? document.fonts.load(first.font).catch(() => []) : Promise.resolve();
      await Promise.race([load, new Promise((r) => setTimeout(r, 400))]);
      this.fontReady = true;
      // (laid out again in the loaded font)
      this.prepared.clear();
      this.texts.clear();
      if (signal.aborted || this.destroyed) return;
    }
    this.resize(f);
    this.draw(f);
  }

  render(f: FoliaEngineFrame): WorldLayer | null {
    if (this.destroyed || !this.hasLyrics) return null;
    this.resize(f);
    this.draw(f);
    const source = this.composite(f);
    return { source, width: source.width, height: source.height };
  }

  setTuning() {}

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.prepared.clear();
    this.texts.clear();
    this.animated.clear();
    for (const c of [this.canvas, this.work]) {
      c.width = 0;
      c.height = 0;
    }
  }
}
