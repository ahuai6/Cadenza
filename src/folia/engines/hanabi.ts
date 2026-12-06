// Hanabi (花火) on Cadenza's engine: Folia's lyric-PV director — lyrics popping in on bright blocks, fireworks and
// stickers blooming along the words, the whole world rising and turning shot after shot — is its own code
// (vendor/components/visualizer/hanabi), drawn by real Pixi on the host's renderer. This replaces upstream's
// createHanabiPixiRuntime.ts, kept step for step: the night sky under the scenes, the scene cache of the paragraphs a
// frame shows with at most one costly step a frame (a retired scene let go, a shot about to show prepared, the next
// paragraph built, the credits card, the previous paragraph), the beat bursts handed to the scenes, the beat pulse on
// the scene layer, the screen bloom, the credits card and the frame. Upstream's song hand-over, its resize debounce
// and its own clock are Cadenza's (its song change, its frame size, song time).
import type * as Pixi from 'pixi.js';
import { foliaPixi as pixi } from '../pixi';
import { TextWarmer } from '../warm';
import type { WorldLayer } from '../../core/layer';
import { HostHandle } from '../host';
import type { Theme } from '../vendor/types';
import type { HanabiTextures, HanabiTuning } from '../vendor/components/visualizer/hanabi/types';
import { DEFAULT_HANABI_TUNING } from '../vendor/components/visualizer/hanabi/types';
import { compileHanabiProgram, type HanabiProgram } from '../vendor/components/visualizer/hanabi/hanabiProgram';
import {
  applyHanabiLayerFrame,
  buildHanabiSceneEntry,
  destroyHanabiSceneEntry,
  hanabiSpinDirection,
  type HanabiSceneEntry,
} from '../vendor/components/visualizer/hanabi/hanabiSceneEntry';
import { resolveHanabiSceneFrames } from '../vendor/components/visualizer/hanabi/hanabiSceneFrames';
import { HanabiSkyLayer } from '../vendor/components/visualizer/hanabi/hanabiSky';
import {
  changedHanabiKeys,
  HANABI_OVERLAY_KEYS,
  normalizeHanabiTuning,
  requiresHanabiSceneRebuild,
} from '../vendor/components/visualizer/hanabi/hanabiTuning';
import { createBloomFilter, type BloomFilter } from '../vendor/components/visualizer/pixi/bloomFilter';
import { rescaleBeatEnvelope, resolveHanabiBeatPulse } from '../vendor/components/visualizer/hanabi/hanabiBeatFx';
import {
  resolveHanabiChorusWeight,
  resolveHanabiScreenBloomStrength,
} from '../vendor/components/visualizer/hanabi/hanabiScreenBloom';
import { createHanabiTextures } from '../vendor/components/visualizer/hanabi/mg/textures';
import { setHanabiGlyphTextureLimit } from '../vendor/components/visualizer/hanabi/text/glyphs';
import type { HanabiBeatSource } from '../vendor/components/visualizer/hanabi/scene';
import { buildHanabiOverlay } from '../vendor/components/visualizer/hanabi/overlay';
import {
  HanabiCreditsLayer,
  type HanabiCreditsMetadata,
} from '../vendor/components/visualizer/hanabi/hanabiCreditsLayer';
import { destroyPixiContainerChildren } from '../vendor/components/visualizer/pixi/pixiDisplayResources';
import { PixiSceneCache } from '../vendor/components/visualizer/pixiSceneCache';
import {
  getBeatEffectStrength,
  getBeatFxEvents,
  getBeatFxIntensities,
  getBeatFxRotationSign,
  getBeatFxTrackScale,
  isBeatFxReady,
} from '../vendor/services/beatFx/beatFxLive';
import { BEAT_EFFECT_IDS } from '../vendor/services/beatFx/beatEffects';
import { beatImpact, downbeatImpact } from '../shim/motionSignals';
import { resolveLucideIconNames } from '../shim/lucideIconResolver';
import { nextTask } from '../../core/frames';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

/** the night sky's opacity from which the scenes take a dark ground's colours (paper-white type, bright edges), as
 *  upstream */
const DARK_SKY = 0.5;
/** the ground the scenes take their colours against over a dark sky, as upstream */
const NIGHT_BACKGROUND = '#0b0d24';

const D = DEFAULT_HANABI_TUNING;
const range = (key: keyof HanabiTuning & string, label: string, max = 2): EngineParam => ({
  key,
  label,
  kind: 'range',
  min: 0,
  max,
  step: 0.05,
  def: D[key] as number,
  group: 'style',
});
/** Hanabi's settings on the style pages (upstream's HanabiSettingsPanel; its resolution and quality are Cadenza's
 *  own picture settings). */
export const HANABI_PARAMS: EngineParam[] = [
  {
    key: 'colorMode',
    label: 'eng.colorMode',
    kind: 'select',
    options: [
      ['mixed', 'eng.colorMode.mixed'],
      ['vivid', 'eng.colorMode.vivid'],
      ['theme', 'eng.colorMode.theme'],
    ],
    def: D.colorMode,
    group: 'style',
  },
  range('textMotion', 'eng.typeMotion'),
  range('blockOpacity', 'eng.blockOpacity', 1),
  range('sparkAmount', 'eng.sparks'),
  range('ornamentAmount', 'eng.ornaments'),
  range('collage', 'eng.collage'),
  range('ambient', 'eng.ambient'),
  range('riseSpeed', 'eng.rise'),
  range('spin', 'eng.spin'),
  range('sky', 'eng.sky', 1),
  range('glow', 'eng.glow'),
  range('bloom', 'eng.bloom'),
  range('chorusBloom', 'eng.chorusBloom'),
  { key: 'launches', label: 'eng.launches', kind: 'toggle', def: D.launches, group: 'style' },
  { key: 'overlayFrame', label: 'eng.frame', kind: 'toggle', def: D.overlayFrame, group: 'style' },
  { key: 'textOnly', label: 'eng.onlyText', kind: 'toggle', def: D.textOnly, group: 'style' },
  { key: 'credits', label: 'eng.credits', kind: 'toggle', def: true, group: 'style' },
  { key: 'beatBursts', label: 'eng.beatBursts', kind: 'range', min: 0, max: 2, step: 0.05, def: 1, group: 'style' },
  { key: 'beatPulse', label: 'eng.beatPulse', kind: 'range', min: 0, max: 2, step: 0.05, def: 1, group: 'style' },
];

export interface HanabiOptions extends FoliaEngineSpec {
  tuning?: Record<string, unknown>;
}

// (the picture's quality is Cadenza's own setting: upstream's per-style override stays at its default)
const tuningOf = (t: Record<string, unknown> | undefined): HanabiTuning =>
  normalizeHanabiTuning({ ...t, render: D.render, renderQuality: D.renderQuality });

export class HanabiEngine implements FoliaEngine {
  readonly id = 'hanabi';
  private readonly gpu: HostHandle;
  private readonly stage = new pixi.Container();
  private readonly sky = new HanabiSkyLayer(pixi);
  private readonly sceneLayer = new pixi.Container();
  private readonly overlayLayer = new pixi.Container();
  private readonly credits = new HanabiCreditsLayer(pixi);
  private readonly program: HanabiProgram;
  private readonly sceneCache: PixiSceneCache<HanabiSceneEntry>;
  private readonly metadata: HanabiCreditsMetadata;
  private tuning: HanabiTuning;
  private activeIndex = -1;
  private width = 0;
  private height = 0;
  private resolution = 1;
  private destroyed = false;
  /** the theme the scenes, the credits and the frame are drawn in: over a dark enough sky its ground is the night's */
  private sceneTheme: { dark: boolean; theme: Theme } | null = null;
  private textures: HanabiTextures | null = null;
  private texturesResolution = 0;
  /** textures replaced at another resolution: scenes built with them may still draw until they are cleared */
  private readonly retiredTextures: HanabiTextures[] = [];
  private screenBloom: BloomFilter | null = null;
  private screenBloomArea: Pixi.Rectangle | null = null;
  /** the beat bursts handed to the scenes each frame (changed in place) */
  private readonly beatSource: HanabiBeatSource = { events: [], strength: 0, trackScale: 1 };
  /** the glyphs of the scenes built, made a little each frame before they show */
  private readonly warmer = new TextWarmer();
  private glyphLimitSet = false;

  constructor(private readonly spec: HanabiOptions) {
    this.tuning = tuningOf(spec.tuning);
    this.program = compileHanabiProgram(spec.lines, spec.seed);
    this.metadata = { title: spec.title ?? null, artist: spec.artist ?? null, album: spec.album ?? null };
    this.sceneCache = new PixiSceneCache<HanabiSceneEntry>({
      count: () => this.program.paragraphs.length,
      build: (index) => {
        const entry = this.buildEntry(index);
        this.sceneLayer.addChild(entry.holder);
        return entry;
      },
      destroy: (entry) => destroyHanabiSceneEntry(entry),
      detach: (entry) => entry.holder.parent?.removeChild(entry.holder),
    });
    // (two paragraphs cross-fading lie in paragraph order)
    this.sceneLayer.sortableChildren = true;
    this.stage.addChild(this.sky.view, this.sceneLayer, this.credits.holder, this.overlayLayer);
    // (its canvas is see-through, as upstream's: below an opaque sky the backdrop shows where the sky is thin)
    this.gpu = new HostHandle(spec.purpose, { backBuffer: false, antialias: true });
  }

  get ready() {
    return !!this.gpu.renderer;
  }

  get hasLyrics() {
    return this.program.paragraphs.length > 0;
  }

  private get still() {
    return this.spec.still;
  }

  private themeFor() {
    const dark = !this.tuning.textOnly && this.tuning.sky >= DARK_SKY;
    if (this.sceneTheme?.dark !== dark) {
      const theme = this.spec.theme;
      this.sceneTheme = { dark, theme: dark ? { ...theme, backgroundColor: NIGHT_BACKGROUND } : theme };
    }
    return this.sceneTheme.theme;
  }

  private texturesNow() {
    if (!this.textures || this.texturesResolution !== this.resolution) {
      if (this.textures) this.retiredTextures.push(this.textures);
      this.textures = createHanabiTextures(pixi, this.resolution);
      this.texturesResolution = this.resolution;
    }
    return this.textures;
  }

  /** the words the collage repeats: the song's title first, then HANABI and 花火, as upstream */
  private motifs() {
    const title = this.spec.title?.trim();
    return [...(title ? [title] : []), 'HANABI', '花火'];
  }

  private buildEntry(index: number) {
    return buildHanabiSceneEntry(
      pixi,
      {
        width: this.width,
        height: this.height,
        resolution: this.resolution,
        program: this.program,
        theme: this.themeFor(),
        tuning: this.tuning,
        textures: this.texturesNow(),
        showText: true,
        motifs: this.motifs(),
        songTitle: this.spec.title?.trim() || null,
        songArtist: this.spec.artist?.trim() || null,
        icons: resolveLucideIconNames(this.spec.theme.lyricsIcons),
      },
      index,
    );
  }

  private creditBuildContext() {
    return {
      width: this.width,
      height: this.height,
      resolution: this.resolution,
      theme: this.themeFor(),
      metadata: this.metadata,
      tuning: this.tuning,
      textures: this.texturesNow(),
      icons: resolveLucideIconNames(this.spec.theme.lyricsIcons),
    };
  }

  private drawOverlay() {
    destroyPixiContainerChildren(this.overlayLayer);
    if (!this.tuning.overlayFrame || this.tuning.textOnly || this.width === 0) return;
    this.overlayLayer.addChild(
      buildHanabiOverlay(pixi, this.width, this.height, this.themeFor(), this.tuning.colorMode, this.resolution),
    );
  }

  /** Everything built for the scenes let go: they are made again at the frame's size (their size is baked in). */
  private rebuild() {
    this.sceneCache.clear();
    this.warmer.clear();
    this.activeIndex = -1;
    this.credits.invalidate();
    this.texturesNow();
    // (the scenes that used the textures replaced are gone with the cache)
    this.retiredTextures.splice(0).forEach((t) => t.destroy());
    this.drawOverlay();
  }

  private resize(width: number, height: number, resolution: number) {
    if (width === this.width && height === this.height && resolution === this.resolution) return;
    this.width = width;
    this.height = height;
    this.resolution = resolution;
    this.rebuild();
  }

  /** Upstream's renderFrame. */
  private update(time: number) {
    const program = this.program;
    const tuning = this.tuning;
    if (!this.glyphLimitSet && this.gpu.renderer) {
      // (the glyph atlases are capped in device px by the largest texture the graphics card takes)
      const gl = (this.gpu.renderer as unknown as { gl?: WebGL2RenderingContext }).gl;
      if (gl) setHanabiGlyphTextureLimit(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
      this.glyphLimitSet = true;
    }
    this.sky.update(this.spec.theme, tuning.textOnly ? 0 : tuning.sky, this.width, this.height);
    const frames = resolveHanabiSceneFrames(program, time, !this.still);
    let builtThisFrame = false;
    if (frames.activeIndex !== this.activeIndex) {
      this.activeIndex = frames.activeIndex;
      this.sceneCache.prune(frames.activeIndex, new Set(frames.layers.map((layer) => layer.index)));
    }
    frames.layers.forEach((layer) => {
      if (!this.sceneCache.has(layer.index)) {
        this.sceneCache.ensure(layer.index);
        builtThisFrame = true;
      }
    });

    const creditsFrame = this.credits.resolveFrame(time, program, this.metadata);
    const credits = this.spec.credits;
    if (!builtThisFrame) {
      // One costly step a frame, in upstream's order: a retired scene let go → a shot about to show prepared → the
      // next paragraph built → the credits card → the previous paragraph built.
      const next = frames.activeIndex + 1;
      const previous = frames.activeIndex - 1;
      if (this.sceneCache.hasRetired) this.sceneCache.drainRetired();
      else if (this.prepareShots(time)) {
        // (a shot's glyph atlas drawn, or its fireworks, ornaments and collage built)
      } else if (next < program.paragraphs.length && !this.sceneCache.has(next)) this.sceneCache.ensure(next);
      else if (credits && this.credits.needsBuild(time, program, this.metadata))
        this.credits.build(this.creditBuildContext());
      else if (previous >= 0 && !this.sceneCache.has(previous)) this.sceneCache.ensure(previous);
    }
    if (credits && creditsFrame.active && !this.credits.built && this.credits.hasMetadata(this.metadata))
      this.credits.build(this.creditBuildContext());
    this.sceneCache.forEach((entry) => this.warmer.add(entry.holder));
    this.warmer.run(this.gpu.renderer);

    const beats = this.readBeatSource();
    this.applyBeatPulse();
    this.applyScreenBloom(time);

    const showCredits = credits && creditsFrame.active;
    const lyricAlpha = showCredits ? creditsFrame.lyricAlpha : 1;
    const lyricBlur = showCredits ? creditsFrame.lyricBlur : 0;
    const blurResolution = this.resolution * 0.5;
    const spinTurn = tuning.textOnly ? 0 : tuning.spin * hanabiSpinDirection(program.seed);
    this.sceneCache.forEach((entry, index) => {
      const layer = frames.layers.find((candidate) => candidate.index === index);
      const alpha = (layer?.alpha ?? 0) * lyricAlpha;
      entry.holder.visible = alpha > 0.002;
      if (!entry.holder.visible || !layer) return;
      entry.scene.update(time, beats);
      applyHanabiLayerFrame(
        pixi,
        entry,
        {
          alpha,
          scale: layer.scale,
          blur: Math.max(layer.blur, lyricBlur),
          y: layer.y,
          // (a paragraph's turn follows the spin setting and the song's direction; none with the words alone)
          rotation: layer.rotation * spinTurn,
        },
        { width: this.width, height: this.height },
        blurResolution,
      );
    });
    this.credits.holder.visible = credits;
    if (credits) this.credits.update(time, creditsFrame, this.width, this.height);
  }

  /** A scene in the cache with a shot about to show prepares it; true when one did. */
  private prepareShots(time: number) {
    let done = false;
    this.sceneCache.forEach((entry) => {
      if (!done) done = entry.scene.prepare(time);
    });
    return done;
  }

  /** The beat bursts' input this frame; null with no beat list, the effect off, or the still picture. */
  private readBeatSource(): HanabiBeatSource | null {
    if (this.still || this.tuning.textOnly || !this.spec.beatFx || !isBeatFxReady()) return null;
    const strength = getBeatEffectStrength(BEAT_EFFECT_IDS.hanabiBeatBursts);
    if (strength <= 0) return null;
    this.beatSource.events = getBeatFxEvents();
    this.beatSource.strength = strength;
    this.beatSource.trackScale = getBeatFxTrackScale();
    return this.beatSource;
  }

  /** The screen bloom: off at no strength, else on the scene layer over the whole frame. */
  private applyScreenBloom(time: number) {
    const strength = resolveHanabiScreenBloomStrength(
      this.tuning.bloom,
      this.tuning.chorusBloom,
      resolveHanabiChorusWeight(this.program.chorus, time),
    );
    if (strength <= 0.01) {
      if (this.sceneLayer.filters?.length) this.sceneLayer.filters = [];
      return;
    }
    if (!this.screenBloom) {
      // (only the bright parts bloom — the type's white, the fireworks, the stickers' edges — as upstream)
      this.screenBloom = createBloomFilter(pixi, {
        strength,
        threshold: 0.5,
        knee: 0.3,
        levels: 5,
        spread: 0.85,
        tint: [1, 0.95, 0.98],
        padding: 0,
      });
      this.screenBloom.resolution = 'inherit';
      this.screenBloom.antialias = 'inherit';
      this.screenBloomArea = new pixi.Rectangle();
    }
    this.screenBloom.options.strength = strength;
    const area = this.screenBloomArea!;
    area.x = 0;
    area.y = 0;
    area.width = this.width;
    area.height = this.height;
    this.sceneLayer.filterArea = area;
    if (!this.sceneLayer.filters?.includes(this.screenBloom)) this.sceneLayer.filters = [this.screenBloom];
  }

  /** The beat pulse: the scene layer pushed in from the frame's centre and swayed on the beats; at rest without. */
  private applyBeatPulse() {
    const strength =
      this.still || this.tuning.textOnly || !this.spec.beatFx || !isBeatFxReady()
        ? 0
        : getBeatEffectStrength(BEAT_EFFECT_IDS.hanabiBeatPulse);
    this.sceneLayer.pivot.set(this.width / 2, this.height / 2);
    this.sceneLayer.position.set(this.width / 2, this.height / 2);
    if (strength <= 0) {
      this.sceneLayer.scale.set(1);
      this.sceneLayer.rotation = 0;
      return;
    }
    const clock = getBeatFxIntensities();
    const pulse = resolveHanabiBeatPulse(
      rescaleBeatEnvelope(beatImpact.get(), clock.beat, strength),
      rescaleBeatEnvelope(downbeatImpact.get(), clock.downbeat, strength),
      getBeatFxRotationSign(),
    );
    this.sceneLayer.scale.set(pulse.scale);
    this.sceneLayer.rotation = pulse.rotation;
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    await this.gpu.ready();
    if (this.destroyed || !this.hasLyrics) return;
    await nextTask(signal);
    if (this.destroyed) return;
    this.gpu.size(f.W, f.H, f.px);
    this.resize(f.W, f.H, f.px);
    await nextTask(signal);
    if (this.destroyed) return;
    this.update(f.t);
    await this.gpu.link(this.stage, 'Hanabi', signal);
  }

  /** Its picture of the frame, drawn by real Pixi on the host's renderer (docs/records/WORLD-LAYERS.md). */
  render(f: FoliaEngineFrame): WorldLayer | null {
    if (this.destroyed || !this.hasLyrics || !this.gpu.usable) return null;
    this.gpu.size(f.W, f.H, f.px);
    this.resize(f.W, f.H, f.px);
    this.update(f.t);
    this.stage.alpha = f.alpha;
    return this.gpu.render(this.stage, f.W, f.H, f.px);
  }

  /** The tuning applied in place: the sky is read each frame, the frame drawn again as needed, what is baked into the
   *  scenes (the sky's darkness choosing their colours among it) rebuilds them. */
  setTuning(tuning: Record<string, unknown>) {
    const next = tuningOf(tuning);
    if (JSON.stringify(next) === JSON.stringify(this.tuning)) return;
    const previous = this.tuning;
    this.tuning = next;
    const darkChanged = previous.sky >= DARK_SKY !== next.sky >= DARK_SKY;
    if (requiresHanabiSceneRebuild(previous, next) || darkChanged) this.rebuild();
    else if (changedHanabiKeys(previous, next, HANABI_OVERLAY_KEYS)) this.drawOverlay();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.sceneCache.destroyAll();
    this.warmer.clear();
    this.credits.destroy();
    this.sky.destroy();
    this.sceneLayer.filters = [];
    this.screenBloom?.destroy();
    this.screenBloom = null;
    destroyPixiContainerChildren(this.overlayLayer);
    // (the particle textures are the runtime's: the scenes and the credits that drew with them are gone)
    this.textures?.destroy();
    this.retiredTextures.splice(0).forEach((t) => t.destroy());
    this.gpu.release();
  }
}
