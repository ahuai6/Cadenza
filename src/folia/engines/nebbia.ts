// Nebbia (雾笺) on Cadenza's engine: Folia's fogged window — the lyrics written with a fingertip on a misted pane, the
// rainy night street (or an aquarium) seen through the strokes, drops running down the glass, the bus jolting on the
// kick — is its own code (vendor/components/visualizer/nebbia), drawn on a WebGL2 canvas of its own. This replaces
// upstream's createNebbiaRuntime.ts, kept step for step: the song laid out on the pane, the glass's motion and its
// drops, the vocal energy and the rain hits, the mask of what is written and wiped, the spotlight, the aquarium, the
// snow and the dew, the frame's uniforms. Upstream's own animation frames, its resize observer and its React shell are
// Cadenza's (frames asked for by the engine, the frame's size, its captions).
import type { WorldLayer } from '../../core/layer';
import type { Theme } from '../vendor/types';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../vendor/utils/fontStacks';
import { resolveLucideIconNames } from '../shim/lucideIconResolver';
import { buildNebbiaLines, NEBBIA_DEFAULT_DOODLES } from '../vendor/components/visualizer/nebbia/nebbiaChars';
import { appendNebbiaCredits } from '../vendor/components/visualizer/nebbia/nebbiaCredits';
import { NEBBIA_FIXED } from '../vendor/components/visualizer/nebbia/nebbiaConstants';
import { NebbiaGlassMotion } from '../vendor/components/visualizer/nebbia/nebbiaDrops';
import { NebbiaGl } from '../vendor/components/visualizer/nebbia/nebbiaGl';
import { NebbiaGlyphCache } from '../vendor/components/visualizer/nebbia/nebbiaGlyphs';
import { NebbiaHits, VocalEnergy } from '../vendor/components/visualizer/nebbia/nebbiaHits';
import { NebbiaMask } from '../vendor/components/visualizer/nebbia/nebbiaMask';
import { resolveNebbiaPalette } from '../vendor/components/visualizer/nebbia/nebbiaPalette';
import { buildNebbiaScene, type LaidLine } from '../vendor/components/visualizer/nebbia/nebbiaScene';
import { NebbiaSpot } from '../vendor/components/visualizer/nebbia/nebbiaSpot';
import { NebbiaDrizzleRide } from '../vendor/components/visualizer/nebbia/nebbiaDrizzleRide';
import { nebbiaFrameUniforms } from '../vendor/components/visualizer/nebbia/nebbiaFrameUniforms';
import { NebbiaSceneClock } from '../vendor/components/visualizer/nebbia/nebbiaSceneClock';
import { NebbiaCondensation } from '../vendor/components/visualizer/nebbia/nebbiaCondensation';
import { NebbiaSnow } from '../vendor/components/visualizer/nebbia/nebbiaSnow';
import { NebbiaFireflies } from '../vendor/components/visualizer/nebbia/nebbiaFireflies';
import { NebbiaAquarium, type NebbiaAquaBeats } from '../vendor/components/visualizer/nebbia/nebbiaAquarium';
import {
  DEFAULT_NEBBIA_TUNING,
  NEBBIA_APPEAR_STYLES,
  NEBBIA_BEHIND,
  NEBBIA_FADE_STYLES,
  NEBBIA_GLASS,
  NEBBIA_LAYOUTS,
  NEBBIA_LIMITS,
  NEBBIA_RAIN,
  NEBBIA_SCENERY,
  type NebbiaTuning,
} from '../vendor/components/visualizer/nebbia/types';
import { hashVisualizerSeed } from '../vendor/components/visualizer/visualizerSeedHash';
import { BEAT_EFFECT_IDS, beatEffectPartId } from '../vendor/services/beatFx/beatEffects';
import {
  getBeatEffectStrength,
  getBeatFxEvents,
  getBeatFxHeard,
  isBeatEffectPlaying,
  isBeatFxReady,
} from '../vendor/services/beatFx/beatFxLive';
import { liveBands } from '../live';
import { nextTask } from '../../core/frames';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

const AQUA_BEAT = BEAT_EFFECT_IDS.nebbiaAquaBeat;
const AQUA_JELLY = beatEffectPartId(AQUA_BEAT, 'jelly'),
  AQUA_WEED = beatEffectPartId(AQUA_BEAT, 'weed'),
  AQUA_BUBBLE = beatEffectPartId(AQUA_BEAT, 'bubble'),
  AQUA_SPOT = beatEffectPartId(AQUA_BEAT, 'spot');
/** The tuning that lays the whole song out again when it changes (upstream's LAYOUT_KEYS). */
const LAYOUT_KEYS: (keyof NebbiaTuning)[] = [
  'appear',
  'fade',
  'layouts',
  'credits',
  'jitter',
  'warp',
  'hold',
  'refog',
  'writeSpeed',
  'doodle',
];
const sameValue = (a: unknown, b: unknown) => (Array.isArray(a) && Array.isArray(b) ? a.join() === b.join() : a === b);

const D = DEFAULT_NEBBIA_TUNING;
const range = (key: keyof typeof NEBBIA_LIMITS, label: string, step = 0.05): EngineParam => ({
  key,
  label,
  kind: 'range',
  min: NEBBIA_LIMITS[key].min,
  max: NEBBIA_LIMITS[key].max,
  step,
  def: D[key] as number,
  group: 'style',
});
const choice = (key: 'behind' | 'glass' | 'rain', label: string, values: readonly string[]): EngineParam => ({
  key,
  label,
  kind: 'select',
  options: values.map((v) => [v, `${label}.${v}`] as [string, string]),
  def: D[key],
  group: 'style',
});
/** Nebbia's settings on the style pages (upstream's panel; the multiple choices — how lines appear and fade, the
 *  compositions, the scenery — keep upstream's defaults, all on; its resolution is Cadenza's own picture setting). */
export const NEBBIA_PARAMS: EngineParam[] = [
  choice('behind', 'eng.nbBehind', NEBBIA_BEHIND),
  choice('glass', 'eng.nbGlass', NEBBIA_GLASS),
  choice('rain', 'eng.nbRain', NEBBIA_RAIN),
  range('mist', 'eng.nbMist'),
  range('strokeWidth', 'eng.nbStroke', 0.005),
  range('writeSpeed', 'eng.nbWrite'),
  range('hold', 'eng.nbHold', 0.1),
  range('refog', 'eng.nbRefog', 0.1),
  range('jitter', 'eng.nbJitter'),
  range('warp', 'eng.nbWarp'),
  range('doodle', 'eng.nbDoodle'),
  range('busSpeed', 'eng.nbBus'),
  range('neon', 'eng.nbNeon'),
  range('spot', 'eng.nbSpot'),
  range('rainHit', 'eng.nbRainHit'),
  range('rainBig', 'eng.nbRainBig'),
  range('bump', 'eng.nbBump'),
  { key: 'credits', label: 'eng.credits', kind: 'toggle', def: D.credits, group: 'style' },
  { key: 'drizzleRide', label: 'eng.nbRide', kind: 'range', min: 0, max: 2, step: 0.05, def: 1, group: 'style' },
  { key: 'aquaBeat', label: 'eng.nbAquaBeat', kind: 'range', min: 0, max: 2, step: 0.05, def: 1, group: 'style' },
];

/** Upstream's tuning from what the style keeps: each number in its range, each choice one of its values; the
 *  multiple choices as upstream's defaults. */
function tuningOf(t: Record<string, unknown> | undefined): NebbiaTuning {
  const out: NebbiaTuning = { ...D, appear: [...NEBBIA_APPEAR_STYLES.filter((s) => D.appear.includes(s))] };
  for (const [k, lim] of Object.entries(NEBBIA_LIMITS) as [
    keyof typeof NEBBIA_LIMITS,
    { min: number; max: number },
  ][]) {
    const v = Number(t?.[k] ?? D[k]);
    (out as unknown as Record<string, number>)[k] = Number.isFinite(v) ? Math.min(lim.max, Math.max(lim.min, v)) : D[k];
  }
  const pick = <T extends string>(v: unknown, all: readonly T[], def: T): T => (all.includes(v as T) ? (v as T) : def);
  out.behind = pick(t?.behind, NEBBIA_BEHIND, D.behind);
  out.glass = pick(t?.glass, NEBBIA_GLASS, D.glass);
  out.rain = pick(t?.rain, NEBBIA_RAIN, D.rain);
  out.credits = Boolean(t?.credits ?? D.credits);
  out.fade = [...NEBBIA_FADE_STYLES.filter((s) => D.fade.includes(s))];
  out.layouts = [...NEBBIA_LAYOUTS];
  out.scenery = [...NEBBIA_SCENERY];
  return out;
}

/** A theme is the daytime one when its ground is light (upstream reads the app's day or night). */
function daylight(theme: Theme) {
  const hex = theme.backgroundColor.replace('#', '');
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 0.5;
}

export interface NebbiaOptions extends FoliaEngineSpec {
  tuning?: Record<string, unknown>;
}

export class NebbiaEngine implements FoliaEngine {
  readonly id = 'nebbia';
  private readonly canvas = document.createElement('canvas');
  /** the picture at the frame's fade, while it fades (a WebGL canvas is set in whole) */
  private faded: HTMLCanvasElement | null = null;
  private gl: NebbiaGl | null = null;
  private readonly mask = new NebbiaMask();
  private readonly motion = new NebbiaGlassMotion();
  private readonly spot = new NebbiaSpot();
  private readonly energy = new VocalEnergy();
  private readonly fieldInst: number[] = [];
  private readonly condensation: NebbiaCondensation | null;
  private readonly snow: NebbiaSnow | null = null;
  private readonly fireflies: NebbiaFireflies | null;
  private readonly glyphs: NebbiaGlyphCache;
  private hits = new NebbiaHits(0);
  private laid: LaidLine[] = [];
  private words: number[][][] = [];
  private vocalEnv: NebbiaDrizzleRide['env'] = null;
  private readonly drizzleRide = new NebbiaDrizzleRide();
  private readonly clock = new NebbiaSceneClock();
  private readonly aquarium: NebbiaAquarium | null;
  private readonly aquaBeatsOut: NebbiaAquaBeats = { events: [], heard: 0, jelly: 0, weed: 0, bubble: 0, spot: 0 };
  private tuning: NebbiaTuning;
  /** what the shaders and the glass were built for (a change of these makes the engine again: render/engines.ts) */
  private readonly behind: NebbiaTuning['behind'];
  private readonly glass: NebbiaTuning['glass'];
  private W = 0;
  private H = 0;
  private px = 0;
  private laidFor = '';
  private dead = false;
  private fontReady = true;

  constructor(private readonly spec: NebbiaOptions) {
    this.tuning = tuningOf(spec.tuning);
    this.behind = this.tuning.behind;
    this.glass = this.tuning.glass;
    const scene = this.behind === 'aquarium' ? 'aquarium' : 'night';
    // (the street or the aquarium drawn by Nebbia itself, else Cadenza's backdrop seen through the fog)
    const seeThrough = this.behind === 'backdrop';
    this.aquarium = scene === 'aquarium' ? new NebbiaAquarium() : null;
    this.condensation = this.glass === 'dew' ? new NebbiaCondensation() : null;
    this.fireflies = this.glass === 'dew' ? new NebbiaFireflies() : null;
    if (this.glass !== 'rain') {
      this.mask.sweeps = [];
      this.mask.wet = [];
    }
    if (this.glass === 'snow') this.mask.ice = [];
    this.motion.bump = this.tuning.bump;
    this.glyphs = new NebbiaGlyphCache(resolveThemeFontStack(spec.theme), resolveThemeFontWeight(spec.theme, 600));
    try {
      this.gl = new NebbiaGl(this.canvas, seeThrough, scene, this.glass);
      if (this.glass === 'snow') {
        this.snow = new NebbiaSnow();
        this.gl.setFlakeAtlas(...this.snow.atlas());
      }
      this.gl.mistTint = daylight(spec.theme) ? [0.86, 0.89, 0.92] : [0.07, 0.08, 0.1];
      this.applyTheme();
    } catch (error) {
      // (a shader that does not build: no picture, as upstream's shell then shows only the line)
      console.warn('[Nebbia] could not start', error);
      this.dead = true;
      this.gl = null;
    }
    this.fontReady = this.glyphs.fontReady();
    document.fonts?.addEventListener('loadingdone', this.handleFontsLoaded);
  }

  /** Its shaders are built (in the background, as upstream: until then it draws nothing). */
  get ready() {
    if (this.dead || !this.gl) return true;
    try {
      return this.gl.ready;
    } catch (error) {
      console.warn('[Nebbia] shaders failed to build', error);
      this.dead = true;
      return true;
    }
  }

  get hasLyrics() {
    return !this.dead && !this.spec.instrumental && this.spec.lines.length > 0;
  }

  private applyTheme() {
    const p = resolveNebbiaPalette(this.spec.theme);
    this.gl?.setPalette(p.sky0, p.sky1, p.la, p.lb, p.lc);
    this.aquarium?.setPalette(p.la, p.lb, p.lc);
    this.fireflies?.setPalette(p.la, p.lb, p.lc);
  }

  // (a font that arrives late: the skeletons were traced on the fallback, so the song is laid out again)
  private handleFontsLoaded = () => {
    if (this.dead) return;
    const ready = this.glyphs.fontReady();
    const arrived = ready && !this.fontReady;
    this.fontReady = ready;
    if (!arrived) return;
    this.glyphs.clear();
    this.laidFor = '';
  };

  private resize(f: FoliaEngineFrame) {
    const W = Math.max(1, Math.round(f.W)),
      H = Math.max(1, Math.round(f.H));
    const px = Math.min(2, f.px);
    if (W === this.W && H === this.H && px === this.px) return;
    const sized = W !== this.W || H !== this.H;
    this.W = W;
    this.H = H;
    this.px = px;
    this.gl!.resize(W, H, px);
    this.mask.resize(W, H);
    this.snow?.resize(W, H);
    this.fireflies?.resize(W, H);
    if (sized) {
      if (this.condensation) this.condensation.build(W, H);
      else if (!this.snow) this.motion.buildField(W, H);
      this.laidFor = '';
    }
  }

  /** The song laid out on the pane for the frame's size (upstream's rebuild, without its icon loading: Cadenza's icons
   *  are kept with it). */
  private layOut() {
    const key = `${this.W}x${this.H}`;
    if (this.laidFor === key) return;
    this.laidFor = key;
    const { lines, seed, title, artist } = this.spec;
    const themeIcons = resolveLucideIconNames(this.spec.theme.lyricsIcons);
    const doodles = themeIcons.length ? themeIcons : NEBBIA_DEFAULT_DOODLES;
    const source = appendNebbiaCredits(
      buildNebbiaLines(lines, seed, this.tuning.doodle, doodles),
      this.tuning.credits && this.spec.credits ? (title ?? null) : null,
      artist ?? null,
    );
    this.laid = buildNebbiaScene(
      source,
      this.glyphs,
      this.tuning,
      { W: this.W, H: this.H, fontScale: this.spec.fontScale },
      seed,
    );
    this.hits = new NebbiaHits(hashVisualizerSeed(String(seed)));
    this.words = source.map((l) => l.words);
    this.hits.buildBig(this.laid, this.words, this.W, this.H, this.vocalEnv);
    this.spot.reset();
  }

  /** 舞潮踏拍 (the aquarium on the beats): on, its beats in, not the still picture. */
  private aquaBeats(): NebbiaAquaBeats | null {
    if (this.spec.still || !this.spec.beatFx || !isBeatFxReady() || !isBeatEffectPlaying(AQUA_BEAT)) return null;
    const heard = getBeatFxHeard().time;
    if (heard === null) return null;
    const out = this.aquaBeatsOut;
    out.events = getBeatFxEvents();
    out.heard = heard;
    out.jelly = getBeatEffectStrength(AQUA_JELLY);
    out.weed = getBeatEffectStrength(AQUA_WEED);
    out.bubble = getBeatEffectStrength(AQUA_BUBBLE);
    out.spot = getBeatEffectStrength(AQUA_SPOT);
    return out;
  }

  /** Upstream's frame(): the pane at song time `T`, wall clock `nowS` (seconds). */
  private frame(T: number, nowS: number, paused: boolean) {
    const gl = this.gl!;
    const still = this.spec.still;
    const frozen = paused || still;
    const dt = this.clock.tick(nowS, paused);
    const t = this.tuning;
    const ride = this.drizzleRide;
    const rainGlass = this.glass === 'rain';
    if (rainGlass || !this.aquarium) ride.step(this.motion, nowS, T, frozen, t.bump, !this.aquarium);
    else this.motion.beginFrame(nowS, frozen, false);
    const vocalStrength = rainGlass ? ride.rain : 0;
    if (rainGlass && ride.env !== this.vocalEnv) {
      this.vocalEnv = ride.env;
      this.hits.buildBig(this.laid, this.words, this.W, this.H, this.vocalEnv);
    }
    const e = this.energy.update(paused ? 0 : liveBands.vocal.get(), Math.max(dt, 1 / 60));
    this.hits.advance(
      T,
      e,
      still ? 0 : t.rainHit * vocalStrength,
      NebbiaHits.lifeOf(t.refog, NEBBIA_FIXED.beadHold),
      this.W,
      this.H,
    );
    this.mask.draw(this.laid, T, nowS, t, this.motion, this.hits, t.rainBig * vocalStrength);
    this.spot.update(this.laid, T, dt);
    const aqua = this.aquarium?.step(dt, this.clock.time, this.W / this.H, t, this.aquaBeats()) ?? null;
    if (this.snow) {
      this.snow.step(
        frozen ? 0 : dt,
        t,
        this.mask.sweeps ?? [],
        this.mask.wet ?? [],
        this.aquarium ? 0 : t.busSpeed,
        !this.aquarium,
      );
      this.snow.drawFog(this.mask.ctx, t);
    } else if (this.condensation) this.condensation.touchInk(this.mask.sweeps ?? [], this.mask.wet ?? [], t.dewSize);
    const field = this.condensation
      ? this.condensation.instances(frozen ? 0 : dt, t.dew, t.dewSize)
      : this.snow
        ? this.snow.instances(this.fieldInst)
        : this.motion.fieldInstances(this.fieldInst, t.busSpeed);
    const u = nebbiaFrameUniforms(t, this.motion.shake(), this.spot, this.W, this.H, this.clock.time, aqua);
    gl.render(
      this.mask.ctx,
      this.mask.breath.active ? this.mask.breath : null,
      this.motion.drops,
      field,
      u,
      this.condensation?.changed ?? this.snow?.changed ?? true,
    );
    if (this.snow) gl.drawFlakes(...this.snow.flakeInstances(this.mask.ice ?? []), u.glassShift);
    if (this.fireflies) gl.drawFireflies(...this.fireflies.step(frozen ? 0 : dt));
  }

  /** The clock the glass, the rain and the scenery run on: the screen's, or song time for an export (so the same frame
   *  always comes out the same). */
  private nowS(f: FoliaEngineFrame) {
    return f.purpose === 'offline' ? f.t : performance.now() / 1000;
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    // (the shaders build in the background: asked again each task until they are)
    while (!this.ready) {
      await nextTask(signal);
      if (this.dead) return;
    }
    if (!this.hasLyrics || !this.gl) return;
    this.resize(f);
    await nextTask(signal);
    this.layOut();
  }

  /** Its picture of the frame on its own WebGL canvas, read while it is drawn (docs/records/WORLD-LAYERS.md). */
  render(f: FoliaEngineFrame): WorldLayer | null {
    if (!this.hasLyrics || !this.gl || !this.ready || this.gl.isContextLost) return null;
    this.resize(f);
    this.layOut();
    this.frame(f.t, this.nowS(f), !f.playing);
    const { width, height } = this.canvas;
    if (f.alpha >= 1) return { source: this.canvas, width, height };
    // (the frame's fade, as the Pixi styles take it on their stage: the picture copied at that opacity, read while it is
    // drawn)
    const out = (this.faded ??= document.createElement('canvas'));
    if (out.width !== width || out.height !== height) {
      out.width = width;
      out.height = height;
    }
    const g = out.getContext('2d')!;
    g.clearRect(0, 0, width, height);
    g.globalAlpha = f.alpha;
    g.drawImage(this.canvas, 0, 0);
    g.globalAlpha = 1;
    return { source: out, width, height };
  }

  /** The tuning applied in place: what lays the song out lays it out again, the rest is read each frame. (Behind and
   *  glass build the shaders: a change of them makes the engine again.) */
  setTuning(tuning: Record<string, unknown>) {
    const next = tuningOf(tuning);
    const prev = this.tuning;
    this.tuning = next;
    this.motion.bump = next.bump;
    if (LAYOUT_KEYS.some((k) => !sameValue(prev[k], next[k]))) this.laidFor = '';
  }

  destroy() {
    this.dead = true;
    document.fonts?.removeEventListener('loadingdone', this.handleFontsLoaded);
    this.gl?.destroy();
    this.gl = null;
    if (this.faded) this.faded.width = this.faded.height = 0;
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
