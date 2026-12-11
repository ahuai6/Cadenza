// Machi (町景) on Cadenza's engine: Folia's little town at night — a corner shop, a station forecourt or a walled-city
// bar, its signs and screen showing the lyrics, rain or snow on wet asphalt, neon on the beats — is its own code
// (vendor/components/visualizer/machi), drawn by three.js on a WebGL canvas of its own. This replaces upstream's
// createMachiRuntime.ts, kept step for step: the renderer, sky light, weather, wet ground, reflections and post chain;
// the scene built in parts with its shaders compiled in the background before the first frame; the environment (time
// of day and weather) eased towards its target; the director (board, chorus, flicker, lightning, audio); a scene change
// faded through black. Upstream's own animation frames, resize observer, camera dragging, automatic degrading and debug
// hook are Cadenza's (frames asked for by the engine, the frame's size, Cadenza's own picture setting).
import * as THREE from 'three';
import type { WorldLayer } from '../../core/layer';
import type { Theme } from '../vendor/types';
import { getDrumHits, type DrumHits } from '../shim/drumHits';
import { BEAT_EFFECT_IDS } from '../vendor/services/beatFx/beatEffects';
import {
  getBeatEffectStrength,
  getBeatFxEvents,
  getBeatFxHeard,
  getBeatFxTrackScale,
  isBeatFxReady,
} from '../vendor/services/beatFx/beatFxLive';
import { resolveLucideIconNames } from '../shim/lucideIconResolver';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../vendor/utils/fontStacks';
import { DEFAULT_LYRIC_RENDER_QUALITY } from '../vendor/utils/lyricRenderQuality';
import {
  createMachiBeatFrame,
  MACHI_BEAT,
  machiDrumHitsAt,
  machiRippleWetness,
  resetMachiBeatFrame,
  resolveMachiDrumRipples,
  resolveMachiNeonPulse,
  resolveMachiSteadyNeonPulse,
  resolveMachiSteadyScreenFlash,
  resolveMachiScreenFlash,
  type MachiBeatFrame,
} from '../vendor/components/visualizer/machi/engine/beatFx';
import { MachiCamera } from '../vendor/components/visualizer/machi/engine/camera';
import { MachiClock } from '../vendor/components/visualizer/machi/engine/clock';
import {
  buildMachiLightningTimes,
  MachiAudioFollower,
  resolveMachiBoardTarget,
  resolveMachiChorus,
  resolveMachiFlicker,
  resolveMachiLightning,
  sameBoardTarget,
  type MachiBoardTarget,
} from '../vendor/components/visualizer/machi/engine/director';
import {
  createMachiEnvironmentState,
  MACHI_DAYLIGHT,
  resolveMachiDaylight,
  resolveMachiEnvironmentLook,
  resolveMachiEnvironmentTarget,
  resolveMachiWeatherKind,
  sameMachiEnvironment,
  stepMachiEnvironment,
  type MachiEnvironmentLook,
  type MachiEnvironmentState,
  type MachiEnvironmentTarget,
} from '../vendor/components/visualizer/machi/engine/environment';
import { MachiGround } from '../vendor/components/visualizer/machi/engine/fx/ground';
import { MachiPost, type MachiAtmosphereFrame } from '../vendor/components/visualizer/machi/engine/fx/post';
import { resolveMachiLens } from '../vendor/components/visualizer/machi/engine/lens';
import {
  resolveMachiRenderQuality,
  type MachiRenderQuality,
} from '../vendor/components/visualizer/machi/engine/quality';
import { MachiReflection } from '../vendor/components/visualizer/machi/engine/fx/reflection';
import {
  compileInto,
  reportBrokenPrograms,
  waitForPrograms,
  yieldToMain,
} from '../vendor/components/visualizer/machi/engine/programWarmup';
import { MachiWeather } from '../vendor/components/visualizer/machi/engine/fx/weather';
import { MachiColorBlend, MachiMaterials } from '../vendor/components/visualizer/machi/engine/materials';
import { resolveMachiPalette } from '../vendor/components/visualizer/machi/engine/palette';
import { MachiSky } from '../vendor/components/visualizer/machi/engine/sky';
import { MachiSkyLights } from '../vendor/components/visualizer/machi/engine/skyLights';
import { createMachiSnowUniforms, setMachiSnowRoofs } from '../vendor/components/visualizer/machi/engine/snow';
import { normalizeMachiTuning, resolveMachiSceneId } from '../vendor/components/visualizer/machi/machiTuning';
import type { MachiSongContext } from '../vendor/components/visualizer/machi/createMachiRuntime';
import { MACHI_SCENES } from '../vendor/components/visualizer/machi/scenes';
import type {
  MachiScene,
  MachiSceneContent,
  MachiSceneContext,
} from '../vendor/components/visualizer/machi/scenes/types';
import {
  MACHI_DOF_LIMITS,
  MACHI_FOCUS_MODES,
  MACHI_MOTION_SPEED_LIMITS,
  MACHI_QUALITY_PRESETS,
  MACHI_QUALITY_PRESET_IDS,
  MACHI_SCENE_IDS,
  MACHI_TIMES_OF_DAY,
  MACHI_WEATHERS,
  DEFAULT_MACHI_TUNING,
  type MachiQualityPresetId,
  type MachiSceneId,
  type MachiTuning,
} from '../vendor/components/visualizer/machi/types';
import { livePower } from '../live';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

/** the theme's animation intensity → how strong rain and flicker are */
const INTENSITY_SCALE: Record<Theme['animationIntensity'], number> = { calm: 0.7, normal: 1, chaotic: 1.3 };
/** the chance a car passes each window, by the theme's animation intensity */
const TRAFFIC_CHANCE: Record<Theme['animationIntensity'], number> = { calm: 0.4, normal: 0.6, chaotic: 0.78 };
/** how long ahead (s) the next line's board is painted */
const PREHEAT_LEAD_SECONDS = 2.5;
/** how often (ms) the clock is looked at while the time of day is automatic */
const CLOCK_CHECK_MS = 30_000;
/** a scene change's fade out and in (s) */
const SCENE_FADE_OUT = 0.18;
const SCENE_FADE_IN = 0.32;
/** the signs' icons when the theme has none (upstream's VisualizerMachi) */
const MACHI_FALLBACK_ICONS = ['Store', 'Umbrella', 'CloudRain', 'Moon'];

const WHITE = new THREE.Color(1, 1, 1);
const lerpColor = (out: THREE.Color, a: THREE.Color, b: THREE.Color, t: number) => out.copy(a).lerp(b, t);

const D = DEFAULT_MACHI_TUNING;
const select = (key: string, label: string, values: readonly string[], def: string): EngineParam => ({
  key,
  label,
  kind: 'select',
  options: values.map((v) => [v, `${label}.${v}`] as [string, string]),
  def,
  group: 'style',
});
const range = (key: keyof typeof MACHI_DOF_LIMITS, label: string, step: number): EngineParam => ({
  key,
  label,
  kind: 'range',
  min: MACHI_DOF_LIMITS[key].min,
  max: MACHI_DOF_LIMITS[key].max,
  step,
  def: D[key],
  group: 'style',
});
const strength = (key: string, label: string): EngineParam => ({
  key,
  label,
  kind: 'range',
  min: 0,
  max: 2,
  step: 0.05,
  def: 1,
  group: 'style',
});
/** Machi's settings on the style pages (upstream's panel; the camera is its default framing, as Cadenza has no
 *  dragging; the detail levels are upstream's three presets, never degraded on their own). */
export const MACHI_PARAMS: EngineParam[] = [
  select('scene', 'eng.mcScene', ['auto', ...MACHI_SCENE_IDS], D.scene),
  select('timeOfDay', 'eng.mcTime', MACHI_TIMES_OF_DAY, D.timeOfDay),
  select('weather', 'eng.mcWeather', MACHI_WEATHERS, D.weather),
  { key: 'motion', label: 'eng.mcMotion', kind: 'toggle', def: D.motion, group: 'style' },
  {
    key: 'motionSpeed',
    label: 'eng.mcMotionSpeed',
    kind: 'range',
    min: MACHI_MOTION_SPEED_LIMITS.min,
    max: MACHI_MOTION_SPEED_LIMITS.max,
    step: 0.05,
    def: D.motionSpeed,
    group: 'style',
    when: 'motion',
  },
  range('aperture', 'eng.mcAperture', 0.1),
  range('dof', 'eng.mcDof', 0.05),
  range('dofRange', 'eng.mcDofRange', 0.05),
  range('tiltShift', 'eng.mcTilt', 0.05),
  select('focus', 'eng.mcFocus', MACHI_FOCUS_MODES, D.focus),
  range('focusOffset', 'eng.mcFocusOffset', 0.1),
  select('detail', 'eng.mcDetail', MACHI_QUALITY_PRESET_IDS, 'high'),
  { key: 'simulatedBeat', label: 'eng.mcSteadyBeat', kind: 'toggle', def: D.simulatedBeat, group: 'style' },
  strength('neonPulse', 'eng.mcNeon'),
  strength('drumRipple', 'eng.mcRipple'),
  strength('screenFlash', 'eng.mcFlash'),
];

/** Upstream's tuning from what the style keeps (its own normalising: each value in its range or choices). */
function tuningOf(t: Record<string, unknown> | undefined): MachiTuning {
  const preset = (MACHI_QUALITY_PRESET_IDS as readonly unknown[]).includes(t?.detail)
    ? (t!.detail as MachiQualityPresetId)
    : 'high';
  return normalizeMachiTuning({
    ...t,
    camera: 'default',
    quality: { ...MACHI_QUALITY_PRESETS[preset], adaptive: false, revision: D.quality.revision },
  });
}

const qualityKey = (t: MachiTuning) => {
  const q = t.quality;
  return [q.renderScale, q.antialias, q.shadows, q.reflections, q.glow].join('|');
};

export interface MachiOptions extends FoliaEngineSpec {
  tuning?: Record<string, unknown>;
}

export class MachiEngine implements FoliaEngine {
  readonly id = 'machi';
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new MachiCamera();
  private readonly clock = new MachiClock();
  private readonly blend: MachiColorBlend;
  private readonly materials: MachiMaterials;
  private readonly skyLights: MachiSkyLights;
  private readonly sky = new MachiSky();
  private readonly ground: MachiGround;
  private readonly reflection: MachiReflection;
  private readonly post: MachiPost;
  private stage: MachiScene | null = null;
  private stageContext!: MachiSceneContext;
  private stageId!: MachiSceneId;
  private weather: MachiWeather | null = null;
  private readonly snow = createMachiSnowUniforms();
  private environmentTarget: MachiEnvironmentTarget;
  private environment: MachiEnvironmentState;
  private look: MachiEnvironmentLook;
  private environmentDirty = true;
  private clockCheckedAt = 0;
  /** a scene change's fade: brightness, phase, the scene to build once faded out */
  private fade = 1;
  private fadePhase: 'idle' | 'out' | 'building' | 'in' = 'idle';
  private pendingScene: MachiSceneId | null = null;
  /** the first scene is not in yet (prepare builds it and waits for its shaders) */
  private loading: Promise<boolean> | null = null;
  private loaded = false;
  private readonly lifetime = new AbortController();
  private readonly scratchColor = new THREE.Color();
  private readonly scratchColorB = new THREE.Color();
  private readonly lightningTimes: number[];
  private readonly beat: MachiBeatFrame = createMachiBeatFrame();
  private readonly kickRings = new Float32Array(MACHI_BEAT.ripple.max * 2);
  private renderQuality: MachiRenderQuality;
  private size = { width: 1, height: 1 };
  private devicePixelRatio = 1;
  private readonly audio = new MachiAudioFollower();
  private boardTarget: MachiBoardTarget | null = null;
  private chorus = 0;
  private readonly atmosphere: MachiAtmosphereFrame = {
    time: 0,
    mistColor: new THREE.Color(),
    mistAmount: 0.2,
    cloudColor: new THREE.Color(),
    cloudAmount: 1,
    stars: 0,
    haze: 0,
    lightning: 0,
    glowA: new THREE.Vector4(),
    glowColorA: new THREE.Color(),
    glowB: new THREE.Vector4(),
    glowColorB: new THREE.Color(),
    wind: new THREE.Vector2(),
  };
  private disposed = false;
  private lost = false;
  private readonly song: MachiSongContext;
  private readonly theme: Theme;
  private tuning: MachiTuning;
  private pixelRatio: number;
  /** the frame's song time, read by the director */
  private songTime = 0;
  /** the clock frames are timed by: the screen's, or song time for an export */
  private offline = false;

  constructor(private readonly spec: MachiOptions) {
    this.song = {
      seed: spec.seed,
      lines: spec.lines,
      isInstrumental: spec.instrumental,
      title: spec.title ?? '',
      artist: spec.artist ?? '',
      album: spec.album ?? '',
    };
    this.theme = spec.theme;
    this.tuning = tuningOf(spec.tuning);
    this.offline = spec.purpose === 'offline';
    this.devicePixelRatio = window.devicePixelRatio || 1;
    this.renderQuality = this.resolveQuality();
    this.pixelRatio = this.renderQuality.pixelRatio;

    // (antialiasing is the post chain's — MSAA on the scene target, FXAA / SMAA at the end, supersampling — not the
    // canvas's; a see-through canvas carries premultiplied alpha)
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: spec.transparent,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.info.autoReset = false;
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);

    const sceneId = resolveMachiSceneId(this.tuning, this.song.seed);
    this.blend = new MachiColorBlend(resolveMachiPalette(this.theme, this.song.seed, MACHI_SCENES[sceneId].resolveArt));
    this.materials = new MachiMaterials(this.blend, this.snow);
    this.lightningTimes = buildMachiLightningTimes(this.song.lines);
    this.environmentTarget = this.resolveEnvironmentTarget();
    this.environment = createMachiEnvironmentState(this.environmentTarget);
    this.look = resolveMachiEnvironmentLook(this.environment);
    this.ground = new MachiGround(this.materials, this.blend, this.snow);
    const quality = this.renderQuality;
    this.skyLights = new MachiSkyLights(this.blend, quality.shadowMapSize);
    this.scene.add(this.skyLights.group);
    this.reflection = new MachiReflection(0.06, quality.reflectionScale || 0.3);
    this.ground.uniforms.uReflection.value = this.reflection.target.texture;
    this.ground.setReflections(quality.reflectionScale > 0);
    this.post = new MachiPost(this.renderer, this.scene, this.camera.camera, quality, spec.transparent);
    this.scene.background = spec.transparent ? null : this.sky.texture;
    this.camera.setMotion(this.tuning.motion, this.tuning.motionSpeed);
    this.clock.paused = true;
    this.clock.timeScale = 1;
  }

  /** The first scene is built and its shaders compiled (until then it draws nothing). */
  get ready() {
    return this.loaded || this.disposed;
  }

  get hasLyrics() {
    return !this.lost && this.spec.lines.length > 0;
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    this.resize(f);
    await this.ensureLoaded();
    signal.throwIfAborted();
  }

  render(f: FoliaEngineFrame): WorldLayer | null {
    if (this.disposed || this.lost) return null;
    if (!this.loaded) {
      void this.ensureLoaded();
      return null;
    }
    this.resize(f);
    // (building a new scene in the black: nothing is drawn, as upstream holds its frames)
    if (this.fadePhase === 'building') return null;
    this.clock.paused = !f.playing || this.spec.still;
    this.songTime = Number.isFinite(f.t) ? Math.max(0, f.t) : 0;
    this.checkClock();
    this.renderFrame(this.offline ? f.t * 1000 : performance.now());
    const canvas = this.renderer.domElement;
    return { source: canvas, width: canvas.width, height: canvas.height };
  }

  setTuning(tuning: Record<string, unknown>) {
    const previous = this.tuning;
    const next = tuningOf(tuning);
    this.tuning = next;
    if (previous.scene !== next.scene) {
      const sceneId = resolveMachiSceneId(next, this.song.seed);
      if (this.loaded && sceneId !== this.targetSceneId) this.requestScene(sceneId);
    }
    if (previous.timeOfDay !== next.timeOfDay || previous.weather !== next.weather) this.refreshEnvironmentTarget();
    this.camera.setMotion(next.motion, next.motionSpeed);
    if (qualityKey(previous) !== qualityKey(next)) this.applyQuality();
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    this.lifetime.abort();
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.camera.dispose();
    this.stage?.dispose();
    this.weather?.dispose();
    this.materials.dispose();
    this.skyLights.dispose();
    this.reflection.dispose();
    this.post.dispose();
    this.sky.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  private ensureLoaded() {
    this.loading ??= this.loadScene(resolveMachiSceneId(this.tuning, this.song.seed)).then(
      (ok) => {
        if (ok) {
          this.loaded = true;
          this.environmentDirty = true;
        }
        return ok;
      },
      (error) => {
        if (!this.disposed) console.warn('[Machi] could not build its scene', error);
        // (a scene that cannot be built: nothing is drawn, not a frame asked for again and again)
        this.lost = true;
        return false;
      },
    );
    return this.loading;
  }

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    // (a lost context draws nothing: the engine layer makes the runtime again with the next style or song)
    this.lost = true;
  };

  private sceneContent(
    palette = resolveMachiPalette(this.theme, this.song.seed, MACHI_SCENES[this.stageId].resolveArt),
  ): MachiSceneContent {
    return {
      song: this.song,
      theme: this.theme,
      palette,
      font: { stack: resolveThemeFontStack(this.theme), weight: resolveThemeFontWeight(this.theme, 700) },
      icons: resolveLucideIconNames(this.theme.lyricsIcons),
      fallbacks: MACHI_FALLBACK_ICONS,
    };
  }

  /** Builds a scene (the old one taken down first), yields, paints its signs, then compiles the frame's shaders in the
   *  background and waits for them. False when the runtime was destroyed on the way. */
  private async loadScene(id: MachiSceneId) {
    const signal = this.lifetime.signal;
    this.buildStage(id);
    await yieldToMain();
    if (this.disposed) return false;
    this.fillStage();
    await yieldToMain();
    if (this.disposed) return false;
    this.compilePrograms();
    await waitForPrograms(this.renderer, signal);
    if (this.disposed) return false;
    reportBrokenPrograms(this.renderer);
    return true;
  }

  /** Every shader the frame uses, handed to the GPU to compile into the same targets it is drawn into. */
  private compilePrograms() {
    const camera = this.camera.camera;
    compileInto(this.renderer, this.post.sceneTarget, this.scene, camera, this.scene, (object) =>
      object.layers.test(camera.layers),
    );
    if (this.renderQuality.reflectionScale > 0) this.reflection.compile(this.renderer, this.scene);
    this.post.compile();
  }

  private buildStage(id: MachiSceneId) {
    if (this.stage) {
      this.stage.dispose();
      this.weather!.group.removeFromParent();
      this.weather!.dispose();
    }
    const definition = MACHI_SCENES[id];
    const palette = resolveMachiPalette(this.theme, this.song.seed, definition.resolveArt);
    this.blend.setTarget(palette, !this.stage || this.spec.still);
    this.stageId = id;
    this.stageContext = {
      materials: new MachiMaterials(this.blend, this.snow, id),
      blend: this.blend,
      geometryCache: new Map(),
      song: this.song,
      previewMode: false,
      invalidateShadows: () => this.skyLights.invalidateShadows(),
    };
    const stage = definition.create(this.stageContext);
    this.stage = stage;
    stage.surfaces.road.forEach((surface) => {
      surface.material = this.ground.asphalt;
    });
    stage.surfaces.lot.forEach((surface) => {
      surface.material = this.ground.concrete;
    });
    this.ground.uniforms.uPuddleOffset.value.set(stage.puddles.offset[0], stage.puddles.offset[1]);
    this.ground.uniforms.uPuddleAmount.value = stage.puddles.amount;
    this.scene.add(stage.root);
    this.weather = new MachiWeather(this.stageContext.materials, this.blend, stage.weather, {
      rain: 2000,
      splash: 560,
      snow: 1400,
    });
    this.scene.add(this.weather.group);
    setMachiSnowRoofs(this.snow, stage.weather.roofs);
    this.atmosphere.wind.set(Math.sin(stage.weather.windYaw), Math.cos(stage.weather.windYaw)).multiplyScalar(0.06);
    this.reflection.planeY = stage.reflectionPlaneY;
    this.camera.setFraming(stage.framing, null);
  }

  private fillStage() {
    this.stage!.setContent(this.sceneContent());
    this.boardTarget = null;
    this.environmentDirty = true;
    this.syncColors();
    this.skyLights.invalidateShadows();
  }

  /** A scene change: fade out, take down and build in the black (its shaders compiled meanwhile), fade in. */
  private requestScene(id: MachiSceneId) {
    this.pendingScene = id;
    if (this.fadePhase === 'building') return;
    // (an export or the still picture changes at once: no fade to wait out between frames)
    if (this.offline || this.spec.still) {
      this.fadePhase = 'building';
      this.fade = 0;
      void this.switchScene();
      return;
    }
    this.fadePhase = 'out';
  }

  private async switchScene() {
    try {
      await yieldToMain();
      while (this.pendingScene && !this.disposed) {
        const id = this.pendingScene;
        this.pendingScene = null;
        if (!(await this.loadScene(id))) return;
      }
    } catch (error) {
      if (this.disposed) return;
      console.warn('[Machi] scene switch failed', error);
      this.pendingScene = null;
    }
    if (this.disposed) return;
    this.fadePhase = 'in';
    if (this.offline || this.spec.still) {
      this.fade = 1;
      this.fadePhase = 'idle';
    }
  }

  private stepFade(delta: number) {
    const step = Math.min(delta, 1 / 30);
    if (this.fadePhase === 'out') {
      this.fade = Math.max(0, this.fade - step / SCENE_FADE_OUT);
      if (this.fade === 0) {
        if (this.pendingScene) {
          this.fadePhase = 'building';
          void this.switchScene();
        } else {
          this.fadePhase = 'in';
        }
      }
    } else if (this.fadePhase === 'in') {
      this.fade = Math.min(1, this.fade + step / SCENE_FADE_IN);
      if (this.fade === 1) this.fadePhase = 'idle';
    }
  }

  private get targetSceneId() {
    return this.pendingScene ?? this.stageId;
  }

  private resize(f: FoliaEngineFrame) {
    const w = Math.max(1, Math.round(f.W));
    const h = Math.max(1, Math.round(f.H));
    const px = Math.max(0.5, f.px);
    if (px !== this.devicePixelRatio) {
      this.devicePixelRatio = px;
      this.applyQuality(false);
    }
    if (w === this.size.width && h === this.size.height) return;
    this.setSize(w, h);
  }

  private setSize(w: number, h: number) {
    this.size = { width: w, height: h };
    this.renderer.setSize(w, h, false);
    this.camera.setAspect(w, h);
    this.post.setSize();
    this.reflection.setSize(w * this.pixelRatio, h * this.pixelRatio);
  }

  /** The detail preset and the frame's device pixels → what is drawn (upstream's resolveMachiRenderQuality, never
   *  degraded on its own: Cadenza's picture setting is the user's). */
  private resolveQuality(): MachiRenderQuality {
    return resolveMachiRenderQuality(this.tuning.quality, {
      degrade: 0,
      devicePixelRatio: this.devicePixelRatio,
      previewMode: false,
      global: DEFAULT_LYRIC_RENDER_QUALITY,
    });
  }

  private applyQuality(resize = true) {
    const quality = this.resolveQuality();
    this.renderQuality = quality;
    this.pixelRatio = quality.pixelRatio;
    this.renderer.setPixelRatio(quality.pixelRatio);
    if (quality.reflectionScale > 0)
      this.reflection.setScale(
        quality.reflectionScale,
        this.size.width * quality.pixelRatio,
        this.size.height * quality.pixelRatio,
      );
    this.ground.setReflections(quality.reflectionScale > 0);
    this.skyLights.setShadowMapSize(quality.shadowMapSize);
    this.post.setQuality(quality);
    if (resize) this.setSize(this.size.width, this.size.height);
  }

  /** Sky, sky light and moon or sun coloured by the environment: night, dusk and day blended, overcast greyer, snow
   *  cover lighting the ground. */
  private applyEnvironmentColors() {
    const { daylight, snowCover } = this.environment;
    const { overcast } = this.look;
    const color = this.scratchColor;
    const other = this.scratchColorB;
    const dusk = MACHI_DAYLIGHT.dusk;
    (['skyTop', 'skyBottom', 'hemiSky', 'hemiGround', 'moon'] as const).forEach((key) => {
      if (daylight <= dusk) lerpColor(color, this.blend.raw(key), this.blend.raw(`${key}Dusk`), daylight / dusk);
      else lerpColor(color, this.blend.raw(`${key}Dusk`), this.blend.raw(`${key}Day`), (daylight - dusk) / (1 - dusk));
      const luminance = color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
      other.setRGB(luminance, luminance, luminance).multiplyScalar(key === 'moon' ? 1 : 0.9 + 0.35 * daylight);
      color.lerp(other, overcast * (key === 'moon' ? 0.45 : 0.7));
      if (key === 'hemiGround')
        color.lerp(other.setRGB(0.55, 0.6, 0.7).multiplyScalar(0.35 + 0.65 * daylight), snowCover * 0.5);
      this.blend.setDerived(key, color);
    });
  }

  private syncColors() {
    this.applyEnvironmentColors();
    this.materials.syncColors();
    this.skyLights.sync();
    this.sky.paint(this.blend.get('skyTop'), this.blend.get('skyBottom'));
    this.ground.syncColors();
    this.weather?.syncColors();
    this.stage?.syncColors();
  }

  private renderFrame(now: number) {
    this.clock.tick(now);
    this.stepFade(this.clock.realDelta);
    this.camera.update(this.clock.realDelta, this.clock.delta);
    this.stepEnvironment(this.clock.realDelta);
    if (this.blend.step(this.clock.realDelta) || this.environmentDirty) {
      this.environmentDirty = false;
      this.syncColors();
    }
    this.direct();

    this.renderer.info.reset();
    if (this.skyLights.moon.shadow.needsUpdate) this.renderer.shadowMap.needsUpdate = true;
    const camera = this.camera.camera;
    // (a dry road and reflections turned off skip the reflection pass)
    if (this.environment.wetness > 0.02 && this.renderQuality.reflectionScale > 0) {
      this.reflection.render(this.renderer, this.scene, camera);
      this.ground.uniforms.uReflectMatrix.value.copy(this.reflection.textureMatrix);
    }
    const pixelWorldSize = (camera.top - camera.bottom) / camera.zoom / Math.max(1, this.size.height * this.pixelRatio);
    const zoom = camera.zoom / this.camera.defaultView.zoom;
    this.post.render(pixelWorldSize, this.camera.focusDistance, this.atmosphere, {
      focus: this.focusDepth(),
      ...resolveMachiLens(this.tuning, zoom),
      aberration: 0.014,
      vignette: 0.55,
      grain: 0.032,
      fade: this.fade,
    });
    this.camera.rendered();
  }

  private resolveEnvironmentTarget(): MachiEnvironmentTarget {
    return resolveMachiEnvironmentTarget(
      resolveMachiDaylight(this.tuning.timeOfDay, new Date()),
      resolveMachiWeatherKind(this.tuning.weather, this.song.seed),
    );
  }

  private refreshEnvironmentTarget(immediate = this.spec.still) {
    this.environmentTarget = this.resolveEnvironmentTarget();
    if (immediate) {
      this.environment = createMachiEnvironmentState(this.environmentTarget);
      this.look = resolveMachiEnvironmentLook(this.environment);
      this.skyLights.invalidateShadows();
    }
    this.environmentDirty = true;
  }

  /** While the time of day is automatic, the local clock is looked at now and then (dusk eased into as it comes). */
  private checkClock() {
    if (this.tuning.timeOfDay !== 'auto') return;
    const now = performance.now();
    if (now - this.clockCheckedAt < CLOCK_CHECK_MS) return;
    this.clockCheckedAt = now;
    const daylight = resolveMachiDaylight('auto', new Date());
    if (Math.abs(daylight - this.environmentTarget.daylight) > 1e-3) this.refreshEnvironmentTarget();
  }

  private stepEnvironment(delta: number) {
    const next = stepMachiEnvironment(this.environment, this.environmentTarget, Math.min(delta, 0.1));
    if (sameMachiEnvironment(next, this.environment)) return;
    this.environment = next;
    this.look = resolveMachiEnvironmentLook(next);
    this.environmentDirty = true;
    if (next.daylight === this.environmentTarget.daylight) this.skyLights.settleShadows();
  }

  /** The board, chorus and lightning by song time; flicker by the ambient clock; the audio envelope smoothed; the
   *  scene stepped. */
  private direct() {
    const stage = this.stage!;
    const weather = this.weather!;
    const still = this.spec.still;
    const songTime = this.songTime;
    const beat = this.stepBeat(songTime);
    const lines = this.song.lines;
    const target: MachiBoardTarget = resolveMachiBoardTarget(lines, songTime);
    const targetChanged = !sameBoardTarget(this.boardTarget, target);
    let preheat: MachiBoardTarget | null = null;
    if (targetChanged) {
      this.boardTarget = target;
    } else if (target.kind === 'line' && !this.clock.paused) {
      const next = lines[target.index + 1];
      if (next && next.startTime - songTime < PREHEAT_LEAD_SECONDS) preheat = { kind: 'line', index: target.index + 1 };
    }
    const chorusTarget = resolveMachiChorus(lines, target);
    this.chorus += (chorusTarget - this.chorus) * (1 - Math.exp(-this.clock.delta * 2.5));
    if (still) this.chorus = chorusTarget;
    const audio = this.clock.paused ? this.audio.step(0, 0) : this.audio.step(livePower.get(), this.clock.delta);
    const flicker = still ? 1 : resolveMachiFlicker(this.clock.elapsed, this.song.seed);
    const intensity = INTENSITY_SCALE[this.theme.animationIntensity] ?? 1;
    const environment = this.environment;
    const look = this.look;
    const rain = environment.rain * (0.62 + 0.22 * audio + 0.12 * this.chorus) * intensity;
    const camera = this.camera.camera;
    const pixelsPerUnit = (this.size.height * this.pixelRatio) / ((camera.top - camera.bottom) / camera.zoom);
    weather.update({
      time: this.clock.elapsed,
      rain,
      snow: environment.snow * (0.75 + 0.25 * intensity),
      wetness: environment.wetness,
      glint: 1 - 0.9 * environment.daylight,
      pixelsPerUnit,
    });
    // (lightning only while it rains)
    const lightning =
      still || environment.rain < 0.5 ? 0 : resolveMachiLightning(this.lightningTimes, songTime) * environment.rain;
    this.skyLights.update({
      daylight: environment.daylight,
      sunIntensity: look.sunIntensity,
      hemiIntensity: look.hemiIntensity,
      flash: lightning,
    });
    this.post.setGlow(look.bloom * beat.bloom, look.streaks);
    const atmosphere = this.atmosphere;
    atmosphere.lightning = lightning;
    atmosphere.time = this.clock.elapsed;
    const skyBottom = this.blend.get('skyBottom');
    atmosphere.mistColor.copy(skyBottom).multiplyScalar(1.35 - 0.4 * environment.daylight);
    atmosphere.mistAmount = look.mist + 0.06 * Math.min(1, rain);
    lerpColor(this.scratchColor, skyBottom, this.blend.get('moon'), 0.25).multiplyScalar(0.7);
    this.scratchColorB
      .copy(skyBottom)
      .lerp(WHITE, 0.55 - 0.25 * look.overcast)
      .multiplyScalar(0.55);
    atmosphere.cloudColor.copy(this.scratchColor).lerp(this.scratchColorB, environment.daylight);
    atmosphere.cloudAmount = look.clouds;
    atmosphere.stars = look.stars;
    atmosphere.haze = look.haze;
    this.ground.uniforms.uTime.value = this.clock.elapsed;
    this.ground.uniforms.uRain.value = environment.rain > 0.02 ? Math.min(1, 0.45 + 0.5 * rain) : 0;
    this.ground.uniforms.uWet.value = environment.wetness;
    this.snow.uMachiSnow.value = environment.snowCover;
    this.snow.uMachiWet.value = environment.wetness;
    this.snow.uMachiViewUp.value.set(0, 1, 0).transformDirection(camera.matrixWorldInverse);
    stage.direct({
      songTime,
      ambientTime: this.clock.elapsed,
      delta: this.clock.delta,
      staticMode: still,
      immediate: still || this.clock.paused,
      showText: true,
      seed: this.song.seed,
      lines,
      target,
      targetChanged,
      preheat,
      chorus: this.chorus,
      audio,
      flicker,
      rain,
      trafficChance: TRAFFIC_CHANCE[this.theme.animationIntensity] ?? 0.6,
      environment,
      look,
      pixelsPerUnit,
      atmosphere,
      beat,
    });
  }

  /** The beat effects (智能動感): neon on the beat list, ripples and the screen's flash on the song's drum hits, all at
   *  the heard time; without them, the steady beat when 模拟节拍 is on. Idle (paused) and the still picture rest. */
  private stepBeat(songTime: number): MachiBeatFrame {
    const beat = resetMachiBeatFrame(this.beat);
    const idle = this.clock.paused;
    const focus = this.stage!.focusPoint;
    if (!this.spec.beatFx || this.spec.still) {
      resolveMachiDrumRipples(null, 0, 0, this.kickRings);
      this.ground.setKicks(focus.x, focus.z, this.kickRings);
      if (idle || !this.tuning.simulatedBeat || this.spec.still) return beat;
      resolveMachiSteadyNeonPulse(this.clock.elapsed, 1, beat);
      resolveMachiSteadyScreenFlash(this.clock.elapsed, 1, beat);
      return beat;
    }
    const neonStrength = idle ? 0 : getBeatEffectStrength(BEAT_EFFECT_IDS.machiNeonPulse);
    const rippleStrength = idle ? 0 : getBeatEffectStrength(BEAT_EFFECT_IDS.machiDrumRipple);
    const flashStrength = idle ? 0 : getBeatEffectStrength(BEAT_EFFECT_IDS.machiScreenFlash);
    const heard = getBeatFxHeard();
    const time = heard.time ?? songTime;
    if (neonStrength > 0 && isBeatFxReady()) {
      resolveMachiNeonPulse(getBeatFxEvents(), time, neonStrength, getBeatFxTrackScale(), beat);
    }
    let hits: DrumHits | null = null;
    if (rippleStrength > 0 || flashStrength > 0) hits = machiDrumHitsAt(getDrumHits(heard.key), time);
    // (the light's thump only on dry ground: wet ground has the ripples)
    beat.thump =
      resolveMachiDrumRipples(hits, time, rippleStrength, this.kickRings) *
      (1 - machiRippleWetness(this.environment.wetness));
    resolveMachiScreenFlash(hits, time, flashStrength, beat);
    this.ground.setKicks(focus.x, focus.z, this.kickRings);
    return beat;
  }

  private focusDepth() {
    const tuning = this.tuning;
    if (tuning.focus === 'lyrics') return this.camera.depthOf(this.stage!.focusPoint);
    const center = this.camera.focusDistance;
    return tuning.focus === 'manual' ? center + tuning.focusOffset : center;
  }
}
