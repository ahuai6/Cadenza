// Fume (浮名) on Cadenza's engine: Folia's printed article — the whole song set as one page of type, a camera gliding
// from line to line as each one is printed glyph by glyph with its stamp, sung lines dimming behind, an overview of the
// page at the end — is its own code (vendor/components/visualizer/fume), drawn on a canvas of its own. This replaces
// upstream's useFumeCanvasStage.ts and the part of VisualizerFume.tsx that runs it, kept step for step: the article laid
// out a slice at a time (between frames, in prepare), the paper's background objects under a trailing camera, the
// blocks on screen from cached snapshots or printed live, the stage easing in as the first line prints. Upstream's
// subtitle overlay is Cadenza's own captions; its layout-pending card is Cadenza's preparation.
import type { WorldLayer } from '../../core/layer';
import type { Line } from '../vendor/types';
import { DEFAULT_FUME_TUNING, type FumeTuning } from '../vendor/types';
import { getLineRenderEndTime } from '../vendor/utils/lyrics/renderHints';
import { isGlowBlurQuantized } from '../vendor/utils/glowBlurQuantize';
import { buildFumeBackgroundScene, drawFumeBackground } from '../vendor/components/visualizer/fume/FumeBackground';
import { buildArticleLayout } from '../vendor/components/visualizer/fume/fumeArticleLayout';
import { resolveArticleOverviewCamera } from '../vendor/components/visualizer/fume/fumeCamera';
import {
  createFumeCameraState,
  resolveFumeBackgroundView,
  stepFumeCamera,
  syncFumeCameraToArticle,
  type FumeCameraState,
} from '../vendor/components/visualizer/fume/fumeCameraStep';
import {
  isFumeBlockOnScreen,
  resolveFumeBlockTiming,
  resolveFumeGlowBases,
  resolveFumeStaticLayers,
  type FumeStaticLayerInput,
} from '../vendor/components/visualizer/fume/fumeBlockFrame';
import {
  createStaticBlockSnapshot,
  drawFumeLiveBlock,
  type FumeLiveBlockParams,
} from '../vendor/components/visualizer/fume/fumeCanvasText';
import { FumeLiveRaster } from '../vendor/components/visualizer/fume/fumeLiveRaster';
import { clamp, easeOutCubic } from '../vendor/components/visualizer/fume/fumeMath';
import { resolveFumePassedFadeDuration } from '../vendor/components/visualizer/fume/fumeTextStyle';
import type {
  FumeBackgroundAudioLevels,
  FumeBackgroundScene,
} from '../vendor/components/visualizer/fume/FumeBackground';
import type {
  CameraViewTarget,
  FumeArticleLayout,
  StaticBlockSnapshot,
  ViewportSize,
} from '../vendor/components/visualizer/fume/fumeTypes';
import { liveBands, livePower } from '../live';
import { nextTask } from '../../core/frames';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

const D = DEFAULT_FUME_TUNING;
/** Fume's settings on the style pages (upstream's panel; its resolution is Cadenza's own picture setting, its
 *  geometric-background switch is about Folia's shared background, which Cadenza's backdrop replaces). */
export const FUME_PARAMS: EngineParam[] = [
  {
    key: 'cameraTrackingMode',
    label: 'eng.fumeCamera',
    kind: 'select',
    options: [
      ['smooth', 'eng.fumeCamera.smooth'],
      ['stepped', 'eng.fumeCamera.stepped'],
    ],
    def: D.cameraTrackingMode,
    group: 'style',
  },
  {
    key: 'cameraSpeed',
    label: 'eng.fumeSpeed',
    kind: 'range',
    min: 0.55,
    max: 1.85,
    step: 0.05,
    def: D.cameraSpeed,
    group: 'style',
  },
  {
    key: 'heroScale',
    label: 'eng.fumeHero',
    kind: 'range',
    min: 0.82,
    max: 1.32,
    step: 0.02,
    def: D.heroScale,
    group: 'style',
  },
  {
    key: 'glowIntensity',
    label: 'eng.glow2',
    kind: 'range',
    min: 0,
    max: 1.8,
    step: 0.05,
    def: D.glowIntensity,
    group: 'style',
  },
  {
    key: 'textHoldRatio',
    label: 'eng.fumeHold',
    kind: 'range',
    min: 0,
    max: 1,
    step: 0.05,
    def: D.textHoldRatio,
    group: 'style',
  },
  {
    key: 'backgroundObjectOpacity',
    label: 'eng.fumeObjects',
    kind: 'range',
    min: 0,
    max: 1,
    step: 0.05,
    def: D.backgroundObjectOpacity,
    group: 'style',
  },
  { key: 'hidePrintSymbols', label: 'eng.fumeNoStamps', kind: 'toggle', def: D.hidePrintSymbols, group: 'style' },
];

/** Upstream's tuning as VisualizerFume resolves it (each number kept in its range, an unknown mode the default). */
function tuningOf(t: Record<string, unknown> | undefined): FumeTuning {
  const num = (k: keyof FumeTuning, lo: number, hi: number) => {
    const v = Number(t?.[k] ?? D[k]);
    return Number.isFinite(v) ? clamp(v, lo, hi) : (D[k] as number);
  };
  const mode = t?.cameraTrackingMode;
  return {
    ...D,
    hidePrintSymbols: Boolean(t?.hidePrintSymbols ?? D.hidePrintSymbols),
    backgroundObjectOpacity: num('backgroundObjectOpacity', 0, 1),
    textHoldRatio: num('textHoldRatio', 0, 1),
    cameraTrackingMode: mode === 'stepped' || mode === 'smooth' ? mode : D.cameraTrackingMode,
    cameraSpeed: num('cameraSpeed', 0.55, 1.85),
    glowIntensity: num('glowIntensity', 0, 1.8),
    heroScale: num('heroScale', 0.82, 1.32),
  };
}

/** The line playing at `time` (upstream's findLatestActiveLineIndex, the player's line read-head). */
function lineIndexAt(lines: Line[], time: number) {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line || time < line.startTime) continue;
    if (time <= (line.renderHints?.renderEndTime ?? line.endTime)) return index;
  }
  return -1;
}

/** A snapshot unused this long is released; it is cheap to draw again (upstream's SNAPSHOT_IDLE_MS). */
const SNAPSHOT_IDLE_MS = 15_000;
/** The stage eases in from this scale as the first line prints, over FIRST_PRINT_S (upstream's motion.div). */
const UNPRINTED_SCALE = 0.985;
const FIRST_PRINT_S = 0.45;

export interface FumeOptions extends FoliaEngineSpec {
  tuning?: Record<string, unknown>;
}

export class FumeEngine implements FoliaEngine {
  readonly id = 'fume';
  private readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private readonly lines: Line[];
  private tuning: FumeTuning;
  private viewport: ViewportSize = { width: 0, height: 0 };
  private px = 1;
  /** the article laid out for the frame's size and the tuning that shapes it (null while it is laid out) */
  private article: FumeArticleLayout | null = null;
  private articleKey = '';
  private laying: { key: string; steps: Generator<void, FumeArticleLayout | null> } | null = null;
  private background: FumeBackgroundScene | null = null;
  private overviewCamera: CameraViewTarget | null = null;
  private readonly overviewStartTime: number;
  private passedFadeDuration: number;
  private readonly camera: FumeCameraState = createFumeCameraState();
  private readonly snapshots = new Map<string, { snapshot: StaticBlockSnapshot; lastUsed: number }>();
  private readonly liveRaster = new FumeLiveRaster();
  private lastNow: number | null = null;
  private destroyed = false;
  private readonly audio: FumeBackgroundAudioLevels = { power: 0, bass: 0, lowMid: 0, mid: 0, vocal: 0, treble: 0 };

  constructor(private readonly spec: FumeOptions) {
    this.lines = spec.lines;
    this.tuning = tuningOf(spec.tuning);
    this.passedFadeDuration = resolveFumePassedFadeDuration(this.lines, this.tuning.textHoldRatio);
    // (the overview shot starts half way through the last line with words, as upstream)
    let last: Line | null = null;
    for (let i = this.lines.length - 1; i >= 0 && !last; i--)
      if (this.lines[i]?.fullText.trim().length) last = this.lines[i]!;
    this.overviewStartTime = last
      ? last.startTime + Math.max(getLineRenderEndTime(last) - last.startTime, 0) * 0.5
      : Number.POSITIVE_INFINITY;
  }

  get ready() {
    return true;
  }

  get hasLyrics() {
    return this.lines.length > 0;
  }

  /** What the article's geometry is made from (upstream's layout cache key, less what Cadenza keeps the same). */
  private layoutKey() {
    return [this.viewport.width, this.viewport.height, this.spec.fontScale, this.tuning.heroScale].join('|');
  }

  private layoutTheme() {
    const t = this.spec.theme;
    return {
      name: t.name,
      fontStyle: t.fontStyle,
      fontFamily: t.fontFamily,
      fontFamilyStack: t.fontFamilyStack,
      fontWeight: t.fontWeight,
    };
  }

  /** Starts the article's layout for the frame's size when it is not that one already. */
  private ensureLayout() {
    const key = this.layoutKey();
    if (this.articleKey === key || this.laying?.key === key) return;
    this.laying = {
      key,
      steps: buildArticleLayout(this.lines, this.viewport, this.layoutTheme(), this.spec.fontScale, {
        ...D,
        heroScale: this.tuning.heroScale,
      }),
    };
  }

  /** Runs the layout for up to `budgetMs`; true when it is done. */
  private layOut(budgetMs: number) {
    const run = this.laying;
    if (!run) return true;
    const deadline = performance.now() + budgetMs;
    for (;;) {
      const step = run.steps.next();
      if (step.done) {
        this.laying = null;
        this.setArticle(step.value, run.key);
        return true;
      }
      if (performance.now() >= deadline) return false;
    }
  }

  private setArticle(article: FumeArticleLayout | null, key: string) {
    this.article = article;
    this.articleKey = key;
    this.releaseSnapshots(Number.POSITIVE_INFINITY);
    this.liveRaster.clear();
    this.background = buildFumeBackgroundScene({
      viewport: this.viewport,
      world: {
        width: article?.width ?? Math.max(this.viewport.width * 1.8, this.viewport.width),
        height: article?.height ?? Math.max(this.viewport.height * 1.8, this.viewport.height),
      },
      paperBounds: article?.paperBounds,
      seed: `${this.spec.seed ?? 'fume'}:${this.spec.theme.name}`,
    });
    this.overviewCamera = article ? resolveArticleOverviewCamera(article, this.viewport) : null;
    syncFumeCameraToArticle(this.camera, article);
  }

  private resize(f: FoliaEngineFrame) {
    const width = Math.max(Math.floor(f.W), 1);
    const height = Math.max(Math.floor(f.H), 1);
    if (width !== this.viewport.width || height !== this.viewport.height) {
      this.viewport = { width, height };
      this.ensureLayout();
    }
    this.px = f.px;
    const cw = Math.floor(width * f.px),
      ch = Math.floor(height * f.px);
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
  }

  private releaseSnapshots(now: number) {
    for (const [key, entry] of this.snapshots) {
      if (now - entry.lastUsed <= SNAPSHOT_IDLE_MS) continue;
      // (the backing store given back now rather than whenever the canvas is collected, as upstream)
      entry.snapshot.canvas.width = 0;
      entry.snapshot.canvas.height = 0;
      this.snapshots.delete(key);
    }
  }

  private readAudio(playing: boolean) {
    const a = this.audio;
    // (paused, the background objects rest: upstream's driver reads silence then)
    a.power = playing ? livePower.get() : 0;
    a.bass = playing ? liveBands.bass.get() : 0;
    a.lowMid = playing ? liveBands.lowMid.get() : 0;
    a.mid = playing ? liveBands.mid.get() : 0;
    a.vocal = playing ? liveBands.vocal.get() : 0;
    a.treble = playing ? liveBands.treble.get() : 0;
    return a;
  }

  /** Upstream's draw(): one frame of the stage at song time `time`, wall clock `now`. */
  private draw(time: number, now: number, playing: boolean) {
    const { g, viewport, article, tuning } = this;
    const staticMode = this.spec.still;
    const theme = this.spec.theme;
    const dt = this.lastNow === null ? 1 / 60 : clamp((now - this.lastNow) / 1000, 1 / 240, 0.05);
    this.lastNow = now;
    const dpr = this.px;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalAlpha = 1;
    g.clearRect(0, 0, viewport.width, viewport.height);
    const cx = viewport.width * 0.5,
      cy = viewport.height * 0.5;
    const background = this.background;
    const audioLevels = this.readAudio(playing);
    if (!article || !background) {
      if (!staticMode && background) {
        g.save();
        g.translate(cx, cy);
        g.translate(-background.width * 0.5, -background.height * 0.5);
        drawFumeBackground({
          context: g,
          scene: background,
          theme,
          time: time + now * 0.00018,
          audioLevels,
          objectOpacityMultiplier: tuning.backgroundObjectOpacity * 2,
        });
        g.restore();
      }
      return;
    }

    // (the stage eases in from a hair smaller as the first line prints: upstream's motion.div round the canvas)
    const printed = (time - article.firstRenderableStartTime) / FIRST_PRINT_S;
    const stageScale = printed <= 0 ? UNPRINTED_SCALE : 1 - (1 - UNPRINTED_SCALE) * (1 - easeOutCubic(printed));
    if (stageScale !== 1) {
      g.translate(cx, cy);
      g.scale(stageScale, stageScale);
      g.translate(-cx, -cy);
    }

    const { overviewTextRestoreProgress } = stepFumeCamera(this.camera, {
      article,
      time,
      now,
      dt,
      lineIndex: lineIndexAt(this.lines, time),
      viewport,
      overviewCamera: this.overviewCamera,
      overviewStartTime: this.overviewStartTime,
      cameraSpeed: tuning.cameraSpeed,
      cameraTrackingMode: tuning.cameraTrackingMode,
      staticMode,
      animationIntensity: theme.animationIntensity,
    });
    const camera = this.camera.camera;
    const screenScale = camera.scale;

    if (!staticMode) {
      const view = resolveFumeBackgroundView(background, camera, viewport);
      g.save();
      g.translate(cx, cy);
      g.scale(view.backgroundScale, view.backgroundScale);
      g.translate(-view.backgroundCameraX, -view.backgroundCameraY);
      drawFumeBackground({
        context: g,
        scene: background,
        theme,
        time,
        audioLevels,
        objectOpacityMultiplier: tuning.backgroundObjectOpacity * 2,
        parallax: {
          cameraX: view.backgroundCameraX,
          cameraY: view.backgroundCameraY,
          originX: view.backgroundCenterX,
          originY: view.backgroundCenterY,
          strength: 0.72,
        },
      });
      g.restore();
    }

    g.save();
    g.translate(cx, cy);
    g.scale(screenScale, screenScale);
    g.translate(-camera.x, -camera.y);
    const glowIntensity = tuning.glowIntensity;
    const { activeGlowBoost, passedGlowBase } = resolveFumeGlowBases(theme.animationIntensity, glowIntensity);
    const liveParams: FumeLiveBlockParams = {
      time,
      theme,
      glowIntensity,
      activeGlowBoost,
      passedGlowBase,
      showPrintStamp: !tuning.hidePrintSymbols,
    };
    const staticInput: FumeStaticLayerInput = {
      time,
      theme,
      passedGlowBase,
      passedFadeDuration: this.passedFadeDuration,
      overviewTextRestoreProgress,
      snapshotScale: clamp(dpr, 1, 2),
    };
    const rasterLive = isGlowBlurQuantized();
    // (a little margin, so glyphs entering the screen are already drawn)
    const margin = 32 / screenScale;
    const liveFrame = {
      deviceScale: screenScale * dpr,
      visible: {
        left: camera.x - cx / screenScale - margin,
        top: camera.y - cy / screenScale - margin,
        right: camera.x + cx / screenScale + margin,
        bottom: camera.y + cy / screenScale + margin,
      },
    };
    for (const block of article.blocks) {
      if (!isFumeBlockOnScreen(block, camera, viewport)) continue;
      const timing = resolveFumeBlockTiming(
        block,
        time,
        this.lines[block.sourceLineIndex + 1]?.startTime ?? null,
        tuning.textHoldRatio,
      );
      const layers = resolveFumeStaticLayers(block, timing, staticInput, (spec) => {
        let entry = this.snapshots.get(spec.key);
        if (!entry) {
          const snapshot = createStaticBlockSnapshot(
            block,
            theme,
            spec.fill,
            spec.shadowBlur,
            spec.shadowColor,
            staticInput.snapshotScale,
          );
          if (!snapshot) return undefined;
          entry = { snapshot, lastUsed: now };
          this.snapshots.set(spec.key, entry);
        }
        entry.lastUsed = now;
        return entry.snapshot;
      });
      if (layers) {
        for (const { snapshot, alpha } of layers) {
          g.globalAlpha = alpha;
          g.drawImage(
            snapshot.canvas,
            block.x - snapshot.padding,
            block.y - snapshot.padding,
            block.width + snapshot.padding * 2,
            block.height + snapshot.padding * 2,
          );
        }
        g.globalAlpha = 1;
        continue;
      }
      if (!rasterLive) {
        drawFumeLiveBlock(g, block, timing, liveParams);
        continue;
      }
      const image = this.liveRaster.draw(block, timing, liveParams, liveFrame, now);
      if (image)
        g.drawImage(
          image.canvas,
          0,
          0,
          image.width,
          image.height,
          image.x,
          image.y,
          image.worldWidth,
          image.worldHeight,
        );
    }
    g.restore();
    this.liveRaster.sweep(now);
    this.releaseSnapshots(now);
  }

  /** The clock the camera's spring and the paper's idle float run on: the screen's, or song time for an export (so
   *  the same frame always comes out the same). */
  private nowMs(f: FoliaEngineFrame) {
    return f.purpose === 'offline' ? f.t * 1000 : performance.now();
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    if (this.destroyed || !this.hasLyrics) return;
    this.resize(f);
    // (the article laid out a slice at a time between frames, as upstream's runLayoutInSlices)
    while (!this.layOut(8)) {
      await nextTask(signal);
      if (this.destroyed) return;
    }
    this.draw(f.t, this.nowMs(f), f.playing);
  }

  /** Its picture of the frame on its own canvas (docs/records/WORLD-LAYERS.md); nothing while the article is laid
   *  out the first time. */
  render(f: FoliaEngineFrame): WorldLayer | null {
    if (this.destroyed || !this.hasLyrics) return null;
    this.resize(f);
    // (a new size lays out again a little each frame, the old article drawn meanwhile)
    this.layOut(this.article ? 4 : 12);
    if (!this.article) return null;
    this.draw(f.t, this.nowMs(f), f.playing);
    // (the frame's fade, as the Pixi styles take it on their stage)
    if (f.alpha < 1) {
      this.g.setTransform(1, 0, 0, 1, 0, 0);
      this.g.globalCompositeOperation = 'destination-in';
      this.g.globalAlpha = f.alpha;
      this.g.fillRect(0, 0, this.canvas.width, this.canvas.height);
      this.g.globalCompositeOperation = 'source-over';
      this.g.globalAlpha = 1;
    }
    return { source: this.canvas, width: this.canvas.width, height: this.canvas.height };
  }

  /** The tuning applied in place: what shapes the article (the hero lines' size) lays it out again; the rest is read
   *  each frame, the passed lines' fade with the hold. */
  setTuning(tuning: Record<string, unknown>) {
    const next = tuningOf(tuning);
    if (JSON.stringify(next) === JSON.stringify(this.tuning)) return;
    const heroChanged = next.heroScale !== this.tuning.heroScale;
    this.tuning = next;
    this.passedFadeDuration = resolveFumePassedFadeDuration(this.lines, next.textHoldRatio);
    if (heroChanged) this.ensureLayout();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.laying = null;
    this.liveRaster.clear();
    this.releaseSnapshots(Number.POSITIVE_INFINITY);
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
