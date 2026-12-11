// Diorama (镜台) on Cadenza's engine: Folia's flythrough — the lyric lines staged as objects along a winding path, the
// camera travelling it with a shot per line, point clouds and dust around them — is its own React Three Fiber scene
// (vendor/components/visualizer/diorama: CameraRig, DioramaScene and what they draw). This replaces upstream's
// VisualizerDiorama.tsx: the scene is mounted on a canvas of its own through R3F's own root (createRoot), its frame
// loop set to 'never' and advanced once per Cadenza frame at the song's time (an export steps it frame by frame). The
// corridor, the instrumental phantom lines, interludes held on the last line and the camera flight back to the top on
// a loop are upstream's; a song change is Cadenza's (each song has a runtime of its own, its own transition between),
// and so are the subtitles and the waiting text.
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import {
  advance,
  createRoot,
  extend,
  flushSync,
  useFrame,
  type ReconcilerRoot,
  type RootState,
} from '@react-three/fiber';
import type { StoreApi, UseBoundStore } from 'zustand';
import type { WorldLayer } from '../../core/layer';
import type { Line } from '../vendor/types';
import {
  DEFAULT_DIORAMA_TUNING,
  DIORAMA_MOTE_CIRCUMFERENCE_MAX,
  DIORAMA_MOTE_CIRCUMFERENCE_MIN,
  DIORAMA_MOTE_RADIAL_MAX,
  DIORAMA_MOTE_RADIAL_MIN,
  DIORAMA_PARTICLE_DENSITY_MAX,
  DIORAMA_PARTICLE_DENSITY_MIN,
  DIORAMA_PARTICLE_DENSITY_STEP,
  DIORAMA_PARTICLE_GLOW_INTENSITY_MAX,
  DIORAMA_PARTICLE_GLOW_INTENSITY_MIN,
  DIORAMA_PARTICLE_SIZE_MAX,
  DIORAMA_PARTICLE_SIZE_MIN,
  type DioramaTuning,
} from '../vendor/types';
import { motionValue, type MotionValue } from '../shim/framerMotion';
import { isInterludeLine } from '../shim/parserCore';
import CameraRig from '../vendor/components/visualizer/diorama/CameraRig';
import DioramaScene from '../vendor/components/visualizer/diorama/DioramaScene';
import { resolveDioramaMotionParams } from '../vendor/components/visualizer/diorama/cameraPath';
import {
  activeSegment,
  appendSegment,
  createSequencerState,
  pruneSegments,
} from '../vendor/components/visualizer/diorama/dioramaSequencer';
import { TRANSITION_DURATION } from '../vendor/components/visualizer/diorama/dioramaTransition';
import { liveBands, livePower } from '../live';
import { lineIndexAt } from './lineIndex';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

/** how far behind the current line the mounted window reaches (upstream's PRUNE_MARGIN_BEHIND) */
const PRUNE_MARGIN_BEHIND = 4;
/** a line index this near the top, after the song went past it, is a loop back to the start */
const LOOP_RESTART_MAX_INDEX = 1;
/** the instrumental flythrough: phantom lines, one every few seconds (upstream's) */
const INSTRUMENTAL_FRAMES = 96;
const INSTRUMENTAL_SECONDS_PER_FRAME = 5;
/** the device pixel ratio range it draws at (upstream's dpr={[1, 2]}) */
const DPR_MIN = 1;
const DPR_MAX = 2;

const buildInstrumentalPhantomLines = (): Line[] =>
  Array.from({ length: INSTRUMENTAL_FRAMES }, (_, i) => {
    const block = Math.floor(i / 4);
    const isChorus = block % 3 === 2;
    return {
      words: [],
      startTime: i * INSTRUMENTAL_SECONDS_PER_FRAME,
      endTime: (i + 1) * INSTRUMENTAL_SECONDS_PER_FRAME,
      fullText: '',
      blockIndex: block,
      songPart: isChorus ? 'chorus' : 'verse',
      isChorus,
    } as Line;
  });

const D = DEFAULT_DIORAMA_TUNING;
const range = (key: keyof DioramaTuning, label: string, min: number, max: number, step: number): EngineParam => ({
  key,
  label,
  kind: 'range',
  min,
  max,
  step,
  def: D[key] as number,
  group: 'style',
});
const toggle = (key: keyof DioramaTuning, label: string, when?: string): EngineParam => ({
  key,
  label,
  kind: 'toggle',
  def: D[key] as boolean,
  group: 'style',
  when,
});
/** Diorama's settings on the style pages (upstream's panel; the point-cloud shapes keep upstream's defaults, its
 *  resolution is Cadenza's own picture setting). */
export const DIORAMA_PARAMS: EngineParam[] = [
  range('cameraSpeed', 'eng.drCamSpeed', 0.55, 1.85, 0.05),
  range('motionAmount', 'eng.drMotion', 0.4, 1.6, 0.05),
  range('audioReactivity', 'eng.drAudio', 0, 1.5, 0.05),
  toggle('showParticles', 'eng.drParticles'),
  range(
    'particleDensity',
    'eng.drDensity',
    DIORAMA_PARTICLE_DENSITY_MIN,
    DIORAMA_PARTICLE_DENSITY_MAX,
    DIORAMA_PARTICLE_DENSITY_STEP,
  ),
  range('particleScale', 'eng.drScale', DIORAMA_PARTICLE_SIZE_MIN, DIORAMA_PARTICLE_SIZE_MAX, 0.05),
  toggle('particleGlowEnabled', 'eng.drCloudGlow'),
  range(
    'particleGlowIntensity',
    'eng.drCloudGlowAmount',
    DIORAMA_PARTICLE_GLOW_INTENSITY_MIN,
    DIORAMA_PARTICLE_GLOW_INTENSITY_MAX,
    0.05,
  ),
  range(
    'backgroundParticleCircumference',
    'eng.drDustRing',
    DIORAMA_MOTE_CIRCUMFERENCE_MIN,
    DIORAMA_MOTE_CIRCUMFERENCE_MAX,
    2,
  ),
  range('backgroundParticleRadial', 'eng.drDustDepth', DIORAMA_MOTE_RADIAL_MIN, DIORAMA_MOTE_RADIAL_MAX, 1),
  toggle('glowEnabled', 'eng.drGlow'),
  range('glowIntensity', 'eng.drGlowAmount', 0.1, 1.5, 0.05),
  toggle('soulEnabled', 'eng.drSoul'),
  range('soulIntensity', 'eng.drSoulAmount', 0.1, 1.5, 0.05),
  toggle('soulActiveEnabled', 'eng.drSoulActive', 'soulEnabled'),
  toggle('gradientEnabled', 'eng.drGradient'),
  range('gradientIntensity', 'eng.drGradientAmount', 0.1, 1.5, 0.05),
  toggle('keywordColoringEnabled', 'eng.keywords'),
];

/** Upstream's tuning from what the style keeps: each number in upstream's range, each toggle a boolean. */
function tuningOf(t: Record<string, unknown> | undefined): DioramaTuning {
  const out: DioramaTuning = { ...D };
  for (const p of DIORAMA_PARAMS) {
    const k = p.key as keyof DioramaTuning;
    if (p.kind === 'toggle') (out as unknown as Record<string, unknown>)[k] = Boolean(t?.[k] ?? D[k]);
    else {
      const v = Number(t?.[k] ?? D[k]);
      (out as unknown as Record<string, unknown>)[k] = Number.isFinite(v)
        ? Math.min(p.max!, Math.max(p.min!, v))
        : D[k];
    }
  }
  return out;
}

/** What the stage is drawn from each time the line or the flight changes (a root render: R3F's own props). */
interface StageProps {
  spec: DioramaOptions;
  tuning: DioramaTuning;
  time: MotionValue<number>;
  seq: ReturnType<typeof createSequencerState>;
  globalIndex: number;
  outgoing: number | null;
  epoch: number;
  lineWidth: { current: number };
  onDrawn: () => void;
}

/** The first draw waits for the scene's shader programs to link (upstream's FirstFrame, priority 1: it draws each
 *  frame after the scene's own callbacks). */
function FirstFrame({ onDrawn }: { onDrawn: () => void }) {
  const linking = useRef<'not yet' | 'started' | 'done'>('not yet');
  const frames = useRef(0);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useFrame(({ gl, scene, camera }) => {
    if (linking.current === 'not yet') {
      linking.current = 'started';
      const materials = gl.compile(scene, camera);
      const look = () => {
        if (!mounted.current) return;
        const started = performance.now();
        for (const material of materials) {
          const { currentProgram } = gl.properties.get(material) as {
            currentProgram?: { isReady: () => boolean; getUniforms: () => unknown };
          };
          if (currentProgram && !currentProgram.isReady()) break;
          currentProgram?.getUniforms();
          materials.delete(material);
          if (performance.now() - started > 4) break;
        }
        if (materials.size === 0) linking.current = 'done';
        else window.setTimeout(look, 10);
      };
      look();
    }
    if (linking.current !== 'done') return;
    gl.render(scene, camera);
    frames.current += 1;
    if (frames.current === 2) onDrawn();
  }, 1);
  return null;
}

function Stage({ spec, tuning, time, seq, globalIndex, outgoing, epoch, lineWidth, onDrawn }: StageProps) {
  const motion = resolveDioramaMotionParams(tuning, spec.theme.animationIntensity);
  return (
    <>
      <FirstFrame onDrawn={onDrawn} />
      <CameraRig
        currentTime={time}
        sequencer={seq}
        globalIndex={globalIndex}
        activeLineWidthRef={lineWidth}
        motion={motion}
        transitionEpoch={epoch}
      />
      <DioramaScene
        theme={spec.theme}
        sequencer={seq}
        globalIndex={globalIndex}
        transitionOutgoingIndex={outgoing}
        currentTime={time}
        activeLineWidthRef={lineWidth}
        audioPower={livePower}
        audioBands={liveBands}
        motion={motion}
        showLyrics
        geometryVisibility={tuning.geometryVisibility}
        particleDensity={tuning.particleDensity}
        particleScale={tuning.particleScale}
        particleGlowEnabled={tuning.particleGlowEnabled}
        particleGlowIntensity={tuning.particleGlowIntensity}
        showParticles={tuning.showParticles}
        backgroundParticleCircumference={tuning.backgroundParticleCircumference}
        backgroundParticleRadial={tuning.backgroundParticleRadial}
        lyricsFontScale={spec.fontScale}
        glowIntensity={tuning.glowEnabled ? tuning.glowIntensity : 0}
        soulIntensity={tuning.soulEnabled ? tuning.soulIntensity : 0}
        soulActiveEnabled={tuning.soulEnabled && tuning.soulActiveEnabled}
        gradientIntensity={tuning.gradientEnabled ? tuning.gradientIntensity : 0}
        keywordColoringEnabled={tuning.keywordColoringEnabled}
      />
    </>
  );
}

export interface DioramaOptions extends FoliaEngineSpec {
  tuning?: Record<string, unknown>;
}

export class DioramaEngine implements FoliaEngine {
  readonly id = 'diorama';
  private readonly canvas = document.createElement('canvas');
  private root: ReconcilerRoot<HTMLCanvasElement> | null = null;
  private store: UseBoundStore<StoreApi<RootState>> | null = null;
  private configuring: Promise<void> | null = null;
  private readonly time = motionValue(0);
  private readonly seq = createSequencerState();
  private readonly lines: Line[];
  private readonly instrumental: boolean;
  private readonly lineWidth = { current: 0 };
  private tuning: DioramaTuning;
  private drawn = false;
  private disposed = false;
  private lost = false;
  private size = { width: 0, height: 0, dpr: 0 };
  /** the sticky line within the corridor (the parent's -1 in gaps keeps the last one) */
  private lastLocal = 0;
  private epoch = 0;
  private outgoing: number | null = null;
  /** when (render clock, s) the flight back to the top ends */
  private flightEnds = 0;
  /** what the stage was last rendered with: a root render only when it changes */
  private shown = '';
  /** the render clock (s): the screen's, or song time for an export */
  private clock = 0;

  constructor(private readonly spec: DioramaOptions) {
    this.tuning = tuningOf(spec.tuning);
    this.instrumental = spec.instrumental || spec.lines.length === 0;
    this.lines = this.instrumental ? buildInstrumentalPhantomLines() : spec.lines;
    appendSegment(this.seq, {
      seed: spec.seed,
      lines: this.lines,
      round: 0,
      placementOrigin: { x: 0, y: 0, z: 0 },
    });
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
  }

  get ready() {
    return this.drawn || this.disposed || this.lost;
  }

  get hasLyrics() {
    return !this.lost;
  }

  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    await this.configure(f);
    // (its shaders link in the background: frames advanced until its first is drawn, as its first frame's callback
    // asks again every 10 ms)
    for (let i = 0; i < 400 && !this.drawn && !this.disposed && !this.lost; i++) {
      this.step(f);
      await new Promise((resolve) => setTimeout(resolve, 10));
      signal.throwIfAborted();
    }
  }

  render(f: FoliaEngineFrame): WorldLayer | null {
    if (this.disposed || this.lost) return null;
    if (!this.store) {
      void this.configure(f);
      return null;
    }
    this.step(f);
    if (!this.drawn) return null;
    return { source: this.canvas, width: this.canvas.width, height: this.canvas.height };
  }

  setTuning(tuning: Record<string, unknown>) {
    this.tuning = tuningOf(tuning);
    this.shown = '';
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    const gl = this.store?.getState().gl;
    this.root?.unmount();
    gl?.dispose();
    gl?.forceContextLoss();
    this.root = null;
    this.store = null;
  }

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.lost = true;
  };

  private configure(f: FoliaEngineFrame) {
    this.configuring ??= (async () => {
      // (R3F's <Canvas> puts three.js's classes in its catalogue itself; a root made by hand does it here)
      extend(THREE as unknown as Parameters<typeof extend>[0]);
      const root = createRoot(this.canvas);
      this.root = root;
      await root.configure({
        gl: { alpha: true, antialias: true },
        camera: { position: [0, 0.6, 9], fov: 55 },
        frameloop: 'never',
        dpr: Math.min(DPR_MAX, Math.max(DPR_MIN, f.px)),
        size: { width: Math.max(1, Math.round(f.W)), height: Math.max(1, Math.round(f.H)), top: 0, left: 0 },
        events: undefined,
      });
      if (this.disposed) return;
      this.size = { width: Math.round(f.W), height: Math.round(f.H), dpr: f.px };
      this.renderStage(0, true);
    })();
    return this.configuring;
  }

  private onDrawn = () => {
    this.drawn = true;
  };

  /** The read-head the corridor runs on: the sung line (an interlude held as a gap), or the instrumental's frame. */
  private readHead(t: number) {
    if (this.instrumental)
      return Math.min(Math.max(Math.floor(t / INSTRUMENTAL_SECONDS_PER_FRAME), 0), INSTRUMENTAL_FRAMES - 1);
    const index = lineIndexAt(this.lines, t);
    return index >= 0 && isInterludeLine(this.lines[index]) ? -1 : index;
  }

  /** Upstream's index machine (one corridor: a song change is Cadenza's), then one frame advanced at song time. */
  private step(f: FoliaEngineFrame) {
    const t = Number.isFinite(f.t) ? Math.max(0, f.t) : 0;
    this.time.set(t);
    this.clock = f.purpose === 'offline' ? t : performance.now() / 1000;
    const width = Math.max(1, Math.round(f.W)),
      height = Math.max(1, Math.round(f.H));
    if (width !== this.size.width || height !== this.size.height || f.px !== this.size.dpr) {
      this.size = { width, height, dpr: f.px };
      void this.root?.configure({
        size: { width, height, top: 0, left: 0 },
        dpr: Math.min(DPR_MAX, Math.max(DPR_MIN, f.px)),
      });
    }

    const segment = activeSegment(this.seq)!;
    const index = this.readHead(t);
    const outgoingLocal = Math.min(Math.max(this.lastLocal, 0), segment.span - 1);
    const outgoingGlobal = segment.globalStart + outgoingLocal;
    // (a loop back to the top: the camera flies back to the corridor's start, from where it is)
    const loopRestart = index >= 0 && index <= LOOP_RESTART_MAX_INDEX && this.lastLocal > index;
    if (loopRestart) {
      this.lastLocal = 0;
      this.epoch += 1;
      this.outgoing = outgoingGlobal;
      this.flightEnds = this.clock + TRANSITION_DURATION;
    }
    if (this.outgoing !== null && (this.clock >= this.flightEnds || this.clock < this.flightEnds - TRANSITION_DURATION))
      this.outgoing = null;
    if (index >= 0) this.lastLocal = index;
    const local = Math.min(Math.max(index >= 0 ? index : this.lastLocal, 0), Math.max(segment.span - 1, 0));
    const globalIndex = segment.globalStart + local;
    pruneSegments(this.seq, Math.min(globalIndex, this.outgoing ?? globalIndex) - PRUNE_MARGIN_BEHIND);
    this.renderStage(globalIndex);
    if (this.store) advance(this.clock, true, this.store.getState());
  }

  /** Renders the stage's React tree again when what it is drawn from changed (synchronously: the frame advanced right
   *  after sees it). */
  private renderStage(globalIndex: number, force = false) {
    if (!this.root) return;
    const key = `${globalIndex}|${this.outgoing}|${this.epoch}`;
    if (!force && key === this.shown) return;
    this.shown = key;
    const element = (
      <Stage
        spec={this.spec}
        tuning={this.tuning}
        time={this.time}
        seq={this.seq}
        globalIndex={globalIndex}
        outgoing={this.outgoing}
        epoch={this.epoch}
        lineWidth={this.lineWidth}
        onDrawn={this.onDrawn}
      />
    );
    flushSync(() => {
      this.store = this.root!.render(element) as unknown as UseBoundStore<StoreApi<RootState>>;
    });
  }
}
