// Lumière (绘光) on Cadenza's engine: Folia's stage-light PV — volumetric beams through smoke and drifting motes, the
// lyrics lit word by word like carved letters, line drawings traced and wiped as the lights swing — is its own code
// (vendor/components/visualizer/lumiere), drawn by real Pixi on the host's renderer. This replaces upstream's
// createLumierePixiRuntime.ts, kept step for step: the dark field under the scenes, the scene cache of the paragraphs a
// frame shows with at most one costly step a frame (a retired scene let go, the next paragraph built, the credits card,
// the previous paragraph), the quality profile on the graphics groups, the credits card and the frame. Upstream's song
// hand-over, its resize debounce and its own clock are Cadenza's (its song change, its frame size, song time).
import type * as Pixi from 'pixi.js';
import { foliaPixi as pixi } from '../pixi';
import { TextWarmer } from '../warm';
import type { WorldLayer } from '../../core/layer';
import { HostHandle } from '../host';
import type { LumiereTuning } from '../vendor/types';
import { DEFAULT_LUMIERE_TUNING } from '../vendor/types';
import { normalizeLumiereTuning } from '../vendor/utils/lumiereTuning';
import { compileLumiereProgram, type LumiereProgram } from '../vendor/components/visualizer/lumiere/lumiereProgram';
import {
  createLumiereAudioSampler,
  type LumiereAudioSampler,
} from '../vendor/components/visualizer/lumiere/lumiereAudio';
import {
  requiresLumiereSceneRebuild,
  resolveLumiereBloomLevelDrop,
  resolveLumiereCompileOptions,
  resolveLumiereGraphicsResolution,
  toLumiereSceneTuning,
} from '../vendor/components/visualizer/lumiere/lumiereRuntimeTuning';
import { resolveLumiereSceneFrames } from '../vendor/components/visualizer/lumiere/lumiereSceneFrames';
import {
  applyLumiereLayerFrame,
  applyLumiereSceneQuality,
  buildLumiereSceneEntry,
  destroyLumiereSceneEntry,
  type LumiereSceneEntry,
  type LumiereSceneQuality,
} from '../vendor/components/visualizer/lumiere/lumiereSceneEntry';
import {
  LumiereCreditsLayer,
  type LumiereCreditsMetadata,
} from '../vendor/components/visualizer/lumiere/lumiereCreditsLayer';
import { LumiereDarkFieldLayer } from '../vendor/components/visualizer/lumiere/lumiereDarkField';
import { buildLumiereOverlay } from '../vendor/components/visualizer/lumiere/overlay';
import { createLightSprites, type LightSprites } from '../vendor/components/visualizer/lumiere/light/sprites';
import type { LumiereSceneTuning } from '../vendor/components/visualizer/lumiere/types';
import { PixiSceneCache } from '../vendor/components/visualizer/pixiSceneCache';
import { liveBands, livePower } from '../live';
import { nextTask } from '../../core/frames';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

const D = DEFAULT_LUMIERE_TUNING;
const range = (
  key: keyof LumiereTuning & string,
  label: string,
  min: number,
  max: number,
  step = 0.05,
): EngineParam => ({
  key,
  label,
  kind: 'range',
  min,
  max,
  step,
  def: D[key] as number,
  group: 'style',
});
const toggle = (key: keyof LumiereTuning & string, label: string): EngineParam => ({
  key,
  label,
  kind: 'toggle',
  def: D[key] as boolean,
  group: 'style',
});
/** Lumière's settings on the style pages (upstream's LumiereSettingsPanel in its order: light, atmosphere, text,
 *  theme; its resolution and quality are Cadenza's own picture settings). */
export const LUMIERE_PARAMS: EngineParam[] = [
  range('lightIntensity', 'eng.light', 0.3, 2),
  range('audioResponse', 'eng.lightMusic', 0, 2),
  range('bloom', 'eng.shapeGlow', 0, 2),
  range('textBloom', 'eng.textGlow', 0, 2),
  range('darkField', 'eng.darkField', 0, 1, 0.01),
  range('fogDensity', 'eng.smoke', 0, 2),
  range('fogOctaves', 'eng.smokeDetail', 2, 6, 1),
  range('moteAmount', 'eng.motes', 0, 2),
  toggle('frontBokeh', 'eng.bokeh'),
  toggle('lineArt', 'eng.lineArt'),
  toggle('overlayFrame', 'eng.frame'),
  toggle('textOnly', 'eng.onlyText'),
  range('unlitOpacity', 'eng.unlit', 0.05, 0.6, 0.01),
  {
    key: 'windowNeighbors',
    label: 'eng.neighbours',
    kind: 'select',
    options: [
      ['1', 'eng.neighbours.prev'],
      ['2', 'eng.neighbours.both'],
    ],
    def: String(D.windowNeighbors),
    group: 'style',
  },
  range('decay', 'eng.decay', 0, 2),
  range('echo', 'eng.echo', 0, 2),
  toggle('trails', 'eng.trails'),
  toggle('hideTrails', 'eng.hideTrails'),
  toggle('seamlessTransitions', 'eng.seamless'),
  range('themeColorMix', 'eng.themeMix', 0, 1, 0.01),
  toggle('keywordColors', 'eng.keywords'),
  toggle('themeIcons', 'eng.themeIcons'),
  { key: 'credits', label: 'eng.credits', kind: 'toggle', def: true, group: 'style' },
];

export interface LumiereOptions extends FoliaEngineSpec {
  tuning?: Record<string, unknown>;
}

// (the picture's quality is Cadenza's own setting: upstream's per-style override stays at its default; the neighbour
// count comes from a select as a string)
const tuningOf = (t: Record<string, unknown> | undefined): LumiereTuning =>
  normalizeLumiereTuning({
    ...t,
    windowNeighbors: Number(t?.windowNeighbors ?? D.windowNeighbors),
    render: D.render,
    renderQuality: D.renderQuality,
  });

export class LumiereEngine implements FoliaEngine {
  readonly id = 'lumiere';
  private readonly gpu: HostHandle;
  private readonly stage = new pixi.Container();
  private readonly darkField = new LumiereDarkFieldLayer(pixi);
  private readonly sceneLayer = new pixi.Container();
  private readonly overlayLayer = new pixi.Container();
  private readonly sprites: LightSprites = createLightSprites(pixi);
  /** shared by the scenes and the credits for groups at full quality (upstream's passthrough) */
  private readonly passthrough: Pixi.Filter = new pixi.AlphaFilter({ alpha: 1, antialias: 'inherit' });
  private readonly credits: LumiereCreditsLayer;
  private readonly sceneCache: PixiSceneCache<LumiereSceneEntry>;
  private readonly metadata: LumiereCreditsMetadata;
  private readonly audio: LumiereAudioSampler = createLumiereAudioSampler({
    audioPower: livePower,
    audioBands: liveBands,
  });
  private readonly audioAt = () => this.audio.frame;
  private readonly quality: LumiereSceneQuality = {
    bloom: 1,
    textBloom: 1,
    graphicsResolution: null,
    bloomLevelDrop: 0,
    passthrough: null,
  };
  /** the scene tuning every scene shares, changed in place (what is read each frame takes effect at once) */
  private readonly sceneTuning: LumiereSceneTuning;
  private program: LumiereProgram;
  private tuning: LumiereTuning;
  private activeIndex = -1;
  private width = 0;
  private height = 0;
  private resolution = 1;
  private destroyed = false;
  /** the glyphs of the scenes built, made a little each frame before they show */
  private readonly warmer = new TextWarmer();

  constructor(private readonly spec: LumiereOptions) {
    this.tuning = tuningOf(spec.tuning);
    this.sceneTuning = toLumiereSceneTuning(this.tuning, { showText: true });
    this.program = this.compile();
    this.metadata = { title: spec.title ?? null, artist: spec.artist ?? null, album: spec.album ?? null };
    this.quality.passthrough = this.passthrough;
    this.credits = new LumiereCreditsLayer(pixi, this.sprites);
    this.sceneCache = new PixiSceneCache<LumiereSceneEntry>({
      count: () => this.program.paragraphs.length,
      build: (index) => {
        const entry = this.buildEntry(index);
        this.sceneLayer.addChild(entry.holder);
        return entry;
      },
      destroy: (entry) => destroyLumiereSceneEntry(entry, this.passthrough),
      detach: (entry) => entry.holder.parent?.removeChild(entry.holder),
    });
    // (two paragraphs cross-fading lie in paragraph order)
    this.sceneLayer.sortableChildren = true;
    this.stage.addChild(this.darkField.view, this.sceneLayer, this.credits.holder, this.overlayLayer);
    // (its canvas is see-through, as upstream's: the dark field darkens Cadenza's backdrop under the light)
    this.gpu = new HostHandle(spec.purpose, { backBuffer: false, antialias: false });
  }

  get ready() {
    return !!this.gpu.renderer;
  }

  // (an instrumental is a program of interlude shots over the song's length, as upstream: it always has a picture)
  get hasLyrics() {
    return this.program.paragraphs.length > 0;
  }

  private compile() {
    return compileLumiereProgram(
      this.spec.lines,
      this.spec.seed,
      {},
      {
        duration: this.spec.duration,
        ...resolveLumiereCompileOptions(this.tuning),
      },
    );
  }

  private buildEntry(index: number) {
    return buildLumiereSceneEntry(
      pixi,
      {
        width: this.width,
        height: this.height,
        resolution: this.resolution,
        program: this.program,
        theme: this.spec.theme,
        tuning: this.sceneTuning,
        sprites: this.sprites,
        audioAt: this.audioAt,
        showText: true,
        quality: this.quality,
      },
      index,
    );
  }

  private creditBuildContext() {
    return {
      width: this.width,
      height: this.height,
      resolution: this.resolution,
      theme: this.spec.theme,
      metadata: this.metadata,
      tuning: this.sceneTuning,
      quality: this.quality,
    };
  }

  /** The quality profile and the frame give the graphics groups' resolution and bloom levels (upstream's
   *  refreshQuality), written on every scene and the credits. */
  private refreshQuality() {
    const graphics = resolveLumiereGraphicsResolution(
      this.width,
      this.height,
      this.resolution,
      this.tuning.renderQuality,
    );
    this.quality.bloom = this.sceneTuning.bloom;
    this.quality.textBloom = this.sceneTuning.textBloom;
    this.quality.graphicsResolution = graphics < this.resolution ? graphics : null;
    this.quality.bloomLevelDrop = resolveLumiereBloomLevelDrop(this.resolution, graphics);
    this.sceneCache.forEach((entry) => applyLumiereSceneQuality(entry.unit.scene, this.quality));
    this.credits.applyQuality(this.quality);
  }

  private drawOverlay() {
    // (the frame is Graphics with a context of its own: destroyed with it, as upstream)
    this.overlayLayer.removeChildren().forEach((child) => child.destroy({ children: true, context: true }));
    if (!this.tuning.overlayFrame || this.tuning.textOnly || this.width === 0) return;
    this.overlayLayer.addChild(
      buildLumiereOverlay(pixi, {
        width: this.width,
        height: this.height,
        theme: this.spec.theme,
        themeColorMix: this.tuning.themeColorMix,
      }),
    );
  }

  /** Everything built for the scenes let go: they are made again at the frame's size (their size is baked in). */
  private rebuild() {
    this.sceneCache.clear();
    this.warmer.clear();
    this.activeIndex = -1;
    this.credits.invalidate();
    this.refreshQuality();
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
  private update(time: number, playing: boolean, nowMs: number) {
    const program = this.program;
    this.audio.sample(nowMs, !playing);
    this.darkField.update(this.spec.theme, this.sceneTuning.darkField, this.width, this.height);
    const frames = resolveLumiereSceneFrames(program, time, !this.spec.still);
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

    const credits = this.spec.credits;
    const creditsFrame = this.credits.resolveFrame(time, program, this.metadata);
    if (!builtThisFrame) {
      // One costly step a frame, in upstream's order: a retired scene let go → the next paragraph built → the credits
      // card → the previous paragraph built.
      const next = frames.activeIndex + 1;
      const previous = frames.activeIndex - 1;
      if (this.sceneCache.hasRetired) this.sceneCache.drainRetired();
      else if (next < program.paragraphs.length && !this.sceneCache.has(next)) this.sceneCache.ensure(next);
      else if (credits && this.credits.needsBuild(time, program, this.metadata))
        this.credits.build(this.creditBuildContext());
      else if (previous >= 0 && !this.sceneCache.has(previous)) this.sceneCache.ensure(previous);
    }
    if (credits && creditsFrame.active && !this.credits.built && this.credits.hasMetadata(this.metadata))
      this.credits.build(this.creditBuildContext());
    this.sceneCache.forEach((entry) => this.warmer.add(entry.holder));
    this.warmer.run(this.gpu.renderer);

    const showCredits = credits && creditsFrame.active;
    const lyricAlpha = showCredits ? creditsFrame.lyricAlpha : 1;
    const lyricBlur = showCredits ? creditsFrame.lyricBlur : 0;
    const blurResolution = this.resolution * 0.5;
    this.sceneCache.forEach((entry, index) => {
      const layer = frames.layers.find((candidate) => candidate.index === index);
      const alpha = (layer?.alpha ?? 0) * lyricAlpha;
      entry.holder.visible = alpha > 0.002;
      if (!entry.holder.visible || !layer) return;
      entry.unit.update(time);
      applyLumiereLayerFrame(
        pixi,
        entry,
        { alpha, scale: layer.scale, blur: Math.max(layer.blur, lyricBlur) },
        blurResolution,
      );
    });
    this.credits.holder.visible = credits;
    if (credits) this.credits.update(time, creditsFrame, this.width, this.height);
  }

  /** The clock the light's response to the music is smoothed on: the screen's, or song time for an export (so the
   *  same frame always comes out the same). */
  private nowMs(f: FoliaEngineFrame) {
    return f.purpose === 'offline' ? f.t * 1000 : performance.now();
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
    this.update(f.t, f.playing, this.nowMs(f));
    await this.gpu.link(this.stage, 'Lumiere', signal);
  }

  /** Its picture of the frame, drawn by real Pixi on the host's renderer (docs/records/WORLD-LAYERS.md). */
  render(f: FoliaEngineFrame): WorldLayer | null {
    if (this.destroyed || !this.hasLyrics || !this.gpu.usable) return null;
    this.gpu.size(f.W, f.H, f.px);
    this.resize(f.W, f.H, f.px);
    this.update(f.t, f.playing, this.nowMs(f));
    this.stage.alpha = f.alpha;
    return this.gpu.render(this.stage, f.W, f.H, f.px);
  }

  /** The tuning applied in place (upstream's setTuning): what scenes read each frame changes the shared scene tuning,
   *  the bloom strengths go into the filters, what is baked into the scenes rebuilds them, the seamless setting
   *  compiles the program again. */
  setTuning(tuning: Record<string, unknown>) {
    const next = tuningOf(tuning);
    if (JSON.stringify(next) === JSON.stringify(this.tuning)) return;
    const previousTuning = this.tuning;
    this.tuning = next;
    const previous = { ...this.sceneTuning };
    Object.assign(this.sceneTuning, toLumiereSceneTuning(next, { showText: true }));
    if (previousTuning.seamlessTransitions !== next.seamlessTransitions) {
      this.program = this.compile();
      this.rebuild();
      return;
    }
    this.refreshQuality();
    if (requiresLumiereSceneRebuild(previous, this.sceneTuning)) this.rebuild();
    else if (
      previousTuning.overlayFrame !== next.overlayFrame ||
      previousTuning.textOnly !== next.textOnly ||
      previousTuning.themeColorMix !== next.themeColorMix
    )
      this.drawOverlay();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.sceneCache.destroyAll();
    this.warmer.clear();
    this.credits.destroy();
    this.darkField.destroy();
    this.overlayLayer.removeChildren().forEach((child) => child.destroy({ children: true, context: true }));
    // (the light sprites and the passthrough filter are the runtime's: the scenes and the credits that used them are
    // gone)
    this.sprites.destroy();
    this.passthrough.destroy();
    this.gpu.release();
  }
}
