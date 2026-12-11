// Metaphor (隐喻) on Cadenza's engine: Folia's page of ink — molten blobs, halftone dots and line drawings laid out
// around the line, the camera cutting hard on the beats — is its own code (vendor/components/visualizer/metaphor),
// drawn by three.js on a WebGL canvas of its own. This replaces upstream's createMetaphorRuntime.ts, kept step for step:
// the shot list compiled from the song, one set (layout, glyph atlas, geometry, blobs) per cue made as needed and the
// next one made ahead while the page is idle, two passes a frame (glyphs and blobs added into an ink field, then
// developed into paper, ink, dots and grain). Upstream's own animation frames, its resize observer and its debug hook
// are Cadenza's (frames asked for by the engine, the frame's size, the harness).
import * as THREE from 'three';
import type { WorldLayer } from '../../core/layer';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../vendor/utils/fontStacks';
import { BEAT_EFFECT_IDS } from '../vendor/services/beatFx/beatEffects';
import {
  getBeatEffectStrength,
  getBeatFxEvents,
  getBeatFxTrackScale,
  isBeatFxReady,
} from '../vendor/services/beatFx/beatFxLive';
import type { BeatFxEvent } from '../vendor/services/beatFx/clock';
import { whenIdle } from '../vendor/utils/whenIdle';
import { createVisualizerRng } from '../vendor/components/visualizer/visualizerSeedHash';
import {
  buildWordColorRangesFromMatchers,
  prepareWordColorMatchers,
  resolveTokenColorMap,
} from '../vendor/components/visualizer/wordColoring';
import {
  snapMetaphorCollisions,
  writeMetaphorBeatRings,
} from '../vendor/components/visualizer/metaphor/metaphorBeatFx';
import {
  METAPHOR_EMPTY_STAGE,
  resolveMetaphorMelt,
  resolveMetaphorPose,
  resolveMetaphorReveal,
  resolveMetaphorStillPose,
  resolveMetaphorTransitionFx,
  type MetaphorPose,
  type MetaphorTransitionFx,
} from '../vendor/components/visualizer/metaphor/metaphorCamera';
import {
  layoutMetaphorNotes,
  planMetaphorBackdrop,
  planMetaphorFigures,
} from '../vendor/components/visualizer/metaphor/metaphorFigures';
import {
  buildMetaphorAtlas,
  METAPHOR_GLYPH_WORLD,
  METAPHOR_NOTE_PREFIX,
  MetaphorGlyphSource,
} from '../vendor/components/visualizer/metaphor/metaphorGlyphs';
import {
  buildMetaphorLayout,
  buildMetaphorTextTokens,
  buildMetaphorTokens,
  type MetaphorLayout,
  type MetaphorToken,
} from '../vendor/components/visualizer/metaphor/metaphorLayout';
import {
  resolveMetaphorKeywordColor,
  resolveMetaphorPalette,
  type MetaphorPalette,
} from '../vendor/components/visualizer/metaphor/metaphorPalette';
import {
  compileMetaphorProgram,
  findMetaphorCue,
  findMetaphorShot,
  resolveMetaphorCueTime,
  type MetaphorCue,
  type MetaphorProgram,
} from '../vendor/components/visualizer/metaphor/metaphorProgram';
import {
  METAPHOR_DEVELOP_FRAGMENT,
  METAPHOR_DEVELOP_VERTEX,
  METAPHOR_GLYPH_FRAGMENT,
  METAPHOR_GLYPH_VERTEX,
  METAPHOR_SHAPE_FRAGMENT,
  METAPHOR_SHAPE_VERTEX,
} from '../vendor/components/visualizer/metaphor/metaphorShaders';
import {
  METAPHOR_COLLISION_APPROACH,
  METAPHOR_COLLISION_LIFE,
  METAPHOR_SHAPE_CAPACITY,
  METAPHOR_SHAPE_STRIDE,
  joinMetaphorShapes,
  planMetaphorShapes,
  planMetaphorCollisions,
  writeMetaphorCollisions,
  writeMetaphorPairs,
  writeMetaphorShapes,
  type MetaphorCollision,
  type MetaphorShape,
} from '../vendor/components/visualizer/metaphor/metaphorShapes';
import {
  DEFAULT_METAPHOR_TUNING,
  METAPHOR_BOOLEAN_KEYS,
  METAPHOR_LIMITS,
  type MetaphorTuning,
} from '../vendor/components/visualizer/metaphor/types';
import { livePower } from '../live';
import type { EngineParam, FoliaEngine, FoliaEngineFrame, FoliaEngineSpec } from './types';

interface MetaphorSet {
  layout: MetaphorLayout;
  shapes: MetaphorShape[];
  collisions: MetaphorCollision[];
  /** the collisions moved onto the beats (湮灭对撞), with the beat list they were moved by */
  snapped?: { from: readonly BeatFxEvent[]; collisions: MetaphorCollision[] };
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null;
  texture: THREE.DataTexture | null;
  /** it has keyword colours (set against the paper and ink: rebuilt when those change) */
  tinted: boolean;
}

/** the end time a note's glyphs carry (the shader tells notes by it: metaphorShaders.ts) */
const NOTE_END = -100000;
/** the weight when the theme names none: a light one (upstream's choice; the ink is cut a size fatter than the glyph) */
const DEFAULT_WEIGHT = 300;
/** how far the decoration wobbles with the displacement field (world units, flow 1) */
const WOBBLE = 0.05;
/** how long ahead (s) the next cue's set is made */
const PREPARE_LEAD = 2.5;
/** how long (ms) making the next set waits for the page to be idle */
const PREPARE_IDLE_TIMEOUT = 1000;
/** the halftone cell (CSS px) */
const DOT_SIZE = 7;
const DEG = Math.PI / 180;
const ANNIHILATION = BEAT_EFFECT_IDS.metaphorAnnihilation;

const additive = (material: THREE.ShaderMaterial) => {
  material.blending = THREE.CustomBlending;
  material.blendEquation = THREE.AddEquation;
  material.blendSrc = THREE.OneFactor;
  material.blendDst = THREE.OneFactor;
  material.blendSrcAlpha = THREE.OneFactor;
  material.blendDstAlpha = THREE.OneFactor;
  material.depthTest = false;
  material.depthWrite = false;
  material.transparent = true;
  material.side = THREE.DoubleSide;
  return material;
};

const D = DEFAULT_METAPHOR_TUNING;
const range = (key: keyof typeof METAPHOR_LIMITS, label: string): EngineParam => ({
  key,
  label,
  kind: 'range',
  min: METAPHOR_LIMITS[key].min,
  max: METAPHOR_LIMITS[key].max,
  step: 0.05,
  def: D[key],
  group: 'style',
});
const toggle = (key: (typeof METAPHOR_BOOLEAN_KEYS)[number], label: string): EngineParam => ({
  key,
  label,
  kind: 'toggle',
  def: D[key],
  group: 'style',
});
/** Metaphor's settings on the style pages (upstream's panel; its resolution is Cadenza's own picture setting). */
export const METAPHOR_PARAMS: EngineParam[] = [
  range('cutPace', 'eng.mtCut'),
  range('cameraMotion', 'eng.mtCamera'),
  range('flow', 'eng.mtFlow'),
  range('blobs', 'eng.mtBlobs'),
  range('halftone', 'eng.mtDots'),
  range('grain', 'eng.mtGrain'),
  toggle('negative', 'eng.mtNegative'),
  toggle('flip', 'eng.mtFlip'),
  toggle('keywordColors', 'eng.keywords'),
  toggle('transitions', 'eng.mtTransitions'),
  {
    key: 'annihilation',
    label: 'eng.mtAnnihilation',
    kind: 'range',
    min: 0,
    max: 2,
    step: 0.05,
    def: 1,
    group: 'style',
  },
];

/** Upstream's tuning from what the style keeps: each number in its range, each toggle a boolean. */
function tuningOf(t: Record<string, unknown> | undefined): MetaphorTuning {
  const out: MetaphorTuning = { ...D };
  for (const [k, lim] of Object.entries(METAPHOR_LIMITS) as [
    keyof typeof METAPHOR_LIMITS,
    { min: number; max: number },
  ][]) {
    const v = Number(t?.[k] ?? D[k]);
    out[k] = Number.isFinite(v) ? Math.min(lim.max, Math.max(lim.min, v)) : D[k];
  }
  for (const k of METAPHOR_BOOLEAN_KEYS) out[k] = Boolean(t?.[k] ?? D[k]);
  return out;
}

export interface MetaphorOptions extends FoliaEngineSpec {
  tuning?: Record<string, unknown>;
}

export class MetaphorEngine implements FoliaEngine {
  readonly id = 'metaphor';
  private readonly renderer: THREE.WebGLRenderer;
  private readonly fieldTarget: THREE.WebGLRenderTarget;
  private readonly fieldScene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.05, 400);
  private readonly developScene = new THREE.Scene();
  private readonly developCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly glyphMaterial: THREE.ShaderMaterial;
  private readonly shapeMaterial: THREE.ShaderMaterial;
  private readonly developMaterial: THREE.ShaderMaterial;
  private readonly shapeData = new Float32Array(METAPHOR_SHAPE_CAPACITY * METAPHOR_SHAPE_STRIDE);
  private readonly shapeBuffer: THREE.InstancedInterleavedBuffer;
  private readonly shapeGeometry = new THREE.InstancedBufferGeometry();
  private readonly developGeometry = new THREE.BufferGeometry();
  private readonly glyphs: MetaphorGlyphSource;
  private readonly sets = new Map<number, MetaphorSet>();
  private readonly fx: MetaphorTransitionFx = { flood: 0 };
  /** the picture at the frame's fade, while it fades (a WebGL canvas is set in whole) */
  private faded: HTMLCanvasElement | null = null;
  private program: MetaphorProgram;
  private shown: MetaphorSet | null = null;
  private tuning: MetaphorTuning;
  private fontReady: boolean;
  private width = 0;
  private height = 0;
  private pixelRatio = 0;
  /** the aspect the line drawings were laid out for */
  private layoutAspect = 1.6;
  private disposed = false;
  private lost = false;
  /** the level 0..1 (fast attack, slow release); a value past 1 seen once means 0..255 */
  private audio = 0;
  private audioRaw = false;
  private audioAt = 0;
  private palette: MetaphorPalette | null = null;
  private paletteKey = '';
  /** the cue being drawn */
  private current = -1;
  /** bumped each time sets are dropped: a set made while the page was idle knows it is stale by it */
  private generation = 0;
  private preparing = -1;
  private cancelPrepare: (() => void) | null = null;
  private readonly seeThrough: boolean;

  constructor(private readonly spec: MetaphorOptions) {
    this.tuning = tuningOf(spec.tuning);
    this.seeThrough = spec.transparent;
    // (what can throw — a 2D canvas, the shot list — before the WebGL context: nothing to clean up if it does)
    this.glyphs = new MetaphorGlyphSource(
      resolveThemeFontStack(spec.theme),
      resolveThemeFontWeight(spec.theme, DEFAULT_WEIGHT),
    );
    this.fontReady = this.glyphs.fontReady();
    this.program = this.compile();

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: this.seeThrough,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    this.renderer.autoClear = false;
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    // (the ink field adds past 1 where blobs overlap: half float, else 8 bit — capped, the picture only a little flatter)
    const floatTarget =
      this.renderer.extensions.has('EXT_color_buffer_float') ||
      this.renderer.extensions.has('EXT_color_buffer_half_float');
    // (the second texture is the accent ink's colour: uTint in metaphorShaders.ts)
    this.fieldTarget = new THREE.WebGLRenderTarget(1, 1, {
      count: 2,
      type: floatTarget ? THREE.HalfFloatType : THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });

    this.glyphMaterial = additive(
      new THREE.ShaderMaterial({
        vertexShader: METAPHOR_GLYPH_VERTEX,
        fragmentShader: METAPHOR_GLYPH_FRAGMENT,
        uniforms: {
          uAtlas: { value: null },
          uTime: { value: 0 },
          uReveal: { value: 1 },
          uMelt: { value: 0 },
          uPop: { value: 1 },
          uShakeTime: { value: 0 },
          uWobble: { value: WOBBLE },
        },
      }),
    );
    this.shapeMaterial = additive(
      new THREE.ShaderMaterial({
        vertexShader: METAPHOR_SHAPE_VERTEX,
        fragmentShader: METAPHOR_SHAPE_FRAGMENT,
        uniforms: { uTime: { value: 0 }, uWobble: { value: WOBBLE }, uAccent: { value: new THREE.Vector3() } },
      }),
    );

    this.shapeGeometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3),
    );
    this.shapeGeometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.shapeBuffer = new THREE.InstancedInterleavedBuffer(this.shapeData, METAPHOR_SHAPE_STRIDE);
    this.shapeBuffer.setUsage(THREE.DynamicDrawUsage);
    this.shapeGeometry.setAttribute('iPos', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 2, 0));
    this.shapeGeometry.setAttribute('iScale', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 2, 2));
    this.shapeGeometry.setAttribute('iRot', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 1, 4));
    this.shapeGeometry.setAttribute('iMix', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 3, 5));
    this.shapeGeometry.setAttribute('iShape', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 1, 8));
    this.shapeGeometry.setAttribute('iParam', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 1, 9));
    this.shapeGeometry.instanceCount = 0;
    const shapeMesh = new THREE.Mesh(this.shapeGeometry, this.shapeMaterial);
    shapeMesh.frustumCulled = false;
    this.fieldScene.add(shapeMesh);

    this.developMaterial = new THREE.ShaderMaterial({
      vertexShader: METAPHOR_DEVELOP_VERTEX,
      fragmentShader: METAPHOR_DEVELOP_FRAGMENT,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uField: { value: this.fieldTarget.textures[0] },
        uTint: { value: this.fieldTarget.textures[1] },
        uRes: { value: new THREE.Vector2(1, 1) },
        uPixelRatio: { value: 1 },
        uTime: { value: 0 },
        uFlow: { value: 1 },
        uGrain: { value: 1 },
        uDot: { value: DOT_SIZE },
        uAngle: { value: 0.5 },
        uFlood: { value: 0 },
        uInvert: { value: 0 },
        uSeed: { value: 0 },
        uSeeThrough: { value: this.seeThrough ? 1 : 0 },
        uPaper: { value: new THREE.Vector3() },
        uInk: { value: new THREE.Vector3() },
        uAccent: { value: new THREE.Vector3() },
        uTone: { value: new THREE.Vector3() },
      },
    });
    // (one triangle over the whole screen)
    this.developGeometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const developMesh = new THREE.Mesh(this.developGeometry, this.developMaterial);
    developMesh.frustumCulled = false;
    this.developScene.add(developMesh);

    this.applyPalette();
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    document.fonts?.addEventListener('loadingdone', this.handleFontsLoaded);
  }

  get ready() {
    return true;
  }

  get hasLyrics() {
    return !this.spec.instrumental && this.spec.lines.length > 0;
  }

  setTuning(tuning: Record<string, unknown>) {
    const previous = this.tuning;
    const next = tuningOf(tuning);
    this.tuning = next;
    // (cut pace, negatives and transitions are compiled into the shot list; the blobs are each cue's plan)
    if (
      previous.cutPace !== next.cutPace ||
      previous.negative !== next.negative ||
      previous.transitions !== next.transitions
    )
      this.rebuildProgram();
    else if (previous.blobs !== next.blobs || previous.keywordColors !== next.keywordColors) this.clearSets();
    if (previous.flip !== next.flip) this.applyPalette();
  }

  /** Waits a little for the theme's font (so the first line is not drawn in the fallback and then all redrawn), then
   *  makes the set of the cue at `f.t`. */
  async prepare(f: FoliaEngineFrame, signal: AbortSignal) {
    if (!this.fontReady && document.fonts) {
      await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 400))]);
      signal.throwIfAborted();
      this.fontReady = this.glyphs.fontReady();
    }
    if (!this.hasLyrics || this.disposed) return;
    this.resize(f);
    const time = Math.max(0, f.t);
    this.ensureSet(findMetaphorCue(this.program, time));
  }

  /** Its picture of the frame on its own WebGL canvas, read while it is drawn (docs/records/WORLD-LAYERS.md). */
  render(f: FoliaEngineFrame): WorldLayer | null {
    if (!this.hasLyrics || this.disposed || this.lost) return null;
    this.resize(f);
    this.draw(f);
    const canvas = this.renderer.domElement;
    const { width, height } = canvas;
    if (f.alpha >= 1) return { source: canvas, width, height };
    // (the frame's fade, as the Pixi styles take it on their stage: the picture copied at that opacity)
    const out = (this.faded ??= document.createElement('canvas'));
    if (out.width !== width || out.height !== height) {
      out.width = width;
      out.height = height;
    }
    const g = out.getContext('2d')!;
    g.clearRect(0, 0, width, height);
    g.globalAlpha = f.alpha;
    g.drawImage(canvas, 0, 0);
    g.globalAlpha = 1;
    return { source: out, width, height };
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    document.fonts?.removeEventListener('loadingdone', this.handleFontsLoaded);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.clearSets();
    this.shapeGeometry.dispose();
    this.developGeometry.dispose();
    this.glyphMaterial.dispose();
    this.shapeMaterial.dispose();
    this.developMaterial.dispose();
    this.fieldTarget.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    if (this.faded) this.faded.width = this.faded.height = 0;
  }

  // (a lost context draws nothing: the engine layer makes the runtime again with the next style or song)
  private handleContextLost = (event: Event) => {
    event.preventDefault();
    this.lost = true;
  };

  // (other fonts loading fire this too: only the theme's font arriving lays the page out again)
  private handleFontsLoaded = () => {
    if (this.disposed) return;
    const ready = this.glyphs.fontReady();
    const arrived = ready && !this.fontReady;
    this.fontReady = ready;
    if (!arrived) return;
    this.glyphs.clear();
    this.clearSets();
  };

  private compile() {
    const { lines, seed, title } = this.spec;
    return compileMetaphorProgram(lines, {
      seed,
      title: title ?? '',
      cutPace: this.tuning.cutPace,
      negative: this.tuning.negative,
      transitions: this.tuning.transitions,
      intensity: this.spec.theme.animationIntensity,
    });
  }

  private rebuildProgram() {
    this.program = this.compile();
    this.clearSets();
  }

  private applyPalette() {
    const palette = resolveMetaphorPalette(this.spec.theme, this.tuning.flip);
    const { uniforms } = this.developMaterial;
    (uniforms.uPaper.value as THREE.Vector3).fromArray(palette.paper);
    (uniforms.uInk.value as THREE.Vector3).fromArray(palette.ink);
    (uniforms.uAccent.value as THREE.Vector3).fromArray(palette.accent);
    (this.shapeMaterial.uniforms.uAccent.value as THREE.Vector3).fromArray(palette.accent);
    // (keyword colours are set against the paper and ink, in the cue's geometry: only sets with keywords are rebuilt)
    const key = [...palette.paper, ...palette.ink, ...palette.accent].join(',');
    if (this.palette && key !== this.paletteKey) this.dropSets((set) => set.tinted);
    this.paletteKey = key;
    this.palette = palette;
    (uniforms.uTone.value as THREE.Vector3).fromArray(palette.tone);
  }

  private resize(f: FoliaEngineFrame) {
    const width = Math.max(1, Math.round(f.W)),
      height = Math.max(1, Math.round(f.H));
    const pixelRatio = Math.min(2, f.px);
    if (width === this.width && height === this.height && pixelRatio === this.pixelRatio) return;
    this.width = width;
    this.height = height;
    this.pixelRatio = pixelRatio;
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    const pixelWidth = Math.max(1, Math.round(width * pixelRatio));
    const pixelHeight = Math.max(1, Math.round(height * pixelRatio));
    this.fieldTarget.setSize(pixelWidth, pixelHeight);
    (this.developMaterial.uniforms.uRes.value as THREE.Vector2).set(pixelWidth, pixelHeight);
    this.developMaterial.uniforms.uPixelRatio.value = pixelRatio;
    this.camera.aspect = width / height;
    // (the line drawings are laid out for the aspect: a much different one lays them out again)
    if (Math.abs(Math.log(width / height / this.layoutAspect)) > 0.25) {
      this.layoutAspect = width / height;
      this.clearSets();
    }
  }

  private disposeSet(set: MetaphorSet) {
    if (set.mesh) {
      this.fieldScene.remove(set.mesh);
      set.mesh.geometry.dispose();
    }
    set.texture?.dispose();
    if (this.shown === set) this.shown = null;
  }

  private clearSets() {
    this.dropSets(() => true);
  }

  /** Drops the sets that match, and the one waiting to be made while idle (it was laid out as things were). */
  private dropSets(which: (set: MetaphorSet) => boolean) {
    this.sets.forEach((set, index) => {
      if (!which(set)) return;
      this.disposeSet(set);
      this.sets.delete(index);
    });
    this.generation += 1;
    this.cancelPrepare?.();
    this.cancelPrepare = null;
    this.preparing = -1;
  }

  /** Makes the next cue's set when the page is idle (a glyph atlas is rasterised, read back and blurred twelve times
   *  for each new character: not in a frame); one not ready in time is made in the frame. */
  private prepareNext(cueIndex: number) {
    if (this.preparing === cueIndex) return;
    this.cancelPrepare?.();
    this.preparing = cueIndex;
    const generation = this.generation;
    this.cancelPrepare = whenIdle(() => {
      this.cancelPrepare = null;
      this.preparing = -1;
      if (this.disposed || generation !== this.generation || cueIndex !== this.current + 1 || this.sets.has(cueIndex))
        return;
      this.ensureSet(cueIndex);
    }, PREPARE_IDLE_TIMEOUT);
  }

  /** A cue's set: layout, atlas, geometry, blobs. */
  private buildSet(cueIndex: number): MetaphorSet {
    const cue = this.program.cues[cueIndex];
    const rng = createVisualizerRng(`metaphor:${this.spec.seed}:${cueIndex}`);
    const line = cue.lineIndex >= 0 ? this.spec.lines[cue.lineIndex] : null;
    const tokens = line ? buildMetaphorTokens(line) : cue.text ? buildMetaphorTextTokens(cue.text, cue.start - 10) : [];
    const layout: MetaphorLayout = tokens.some((token) => !token.space)
      ? buildMetaphorLayout({
          tokens,
          composition: cue.composition,
          measure: this.glyphs.measure,
          rng,
          tints: line ? this.keywordTints(tokens) : undefined,
        })
      : { composition: 'block', glyphs: [], words: [], bounds: METAPHOR_EMPTY_STAGE };
    const interlude = cue.lineIndex < 0;
    const blobs = planMetaphorShapes(layout.bounds, rng, this.tuning.blobs, interlude);
    const collisions = planMetaphorCollisions(
      layout.bounds,
      rng,
      this.collisionTimes(cue, layout, rng),
      this.tuning.blobs,
      interlude,
    );
    const backdrop = planMetaphorBackdrop(layout.bounds, rng, this.tuning.blobs, interlude, {
      index: cue.lineIndex + 1,
      time: cue.singStart,
    });
    const figures = planMetaphorFigures(layout.bounds, rng, this.tuning.blobs, interlude, this.layoutAspect);
    // (the backdrop's dots at the bottom, the line drawings on top: all added, so order only decides what is dropped
    // when the capacity is full)
    const shapes = joinMetaphorShapes(backdrop.shapes, blobs, figures.shapes);
    const notes = layoutMetaphorNotes([...backdrop.notes, ...figures.notes], this.glyphs.measureNote);
    // (the line's glyphs first, then the notes', which start when they appear and end at NOTE_END)
    const entries = [
      ...layout.glyphs.map((glyph) => ({ ...glyph, key: glyph.char })),
      ...notes.map((note) => ({
        key: METAPHOR_NOTE_PREFIX + note.char,
        x: note.x,
        y: note.y,
        size: note.size,
        rot: note.rot,
        t0: cue.start + note.born,
        t1: NOTE_END,
        accent: false,
        tint: null as string | null,
        seed: rng(),
      })),
    ];
    if (entries.length === 0) return { layout, shapes, collisions, mesh: null, texture: null, tinted: false };

    const atlas = buildMetaphorAtlas(
      this.glyphs,
      entries.map((entry) => entry.key),
    );
    const texture = new THREE.DataTexture(
      atlas.data,
      atlas.width,
      atlas.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;

    const count = entries.length;
    const positions = new Float32Array(count * 12);
    const offsets = new Float32Array(count * 8);
    const uvs = new Float32Array(count * 8);
    const times = new Float32Array(count * 8);
    const metas = new Float32Array(count * 12);
    const tints = new Float32Array(count * 12);
    const palette = this.palette ?? resolveMetaphorPalette(this.spec.theme, this.tuning.flip);
    const tintCache = new Map<string, readonly number[]>();
    const tintOf = (color: string | null | undefined): readonly number[] => {
      if (!color) return palette.accent;
      let rgb = tintCache.get(color);
      if (!rgb) tintCache.set(color, (rgb = resolveMetaphorKeywordColor(color, palette)));
      return rgb;
    };
    const indices: number[] = [];
    // (the four corners: bottom left, bottom right, top right, top left)
    const CORNERS = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    entries.forEach((glyph, index) => {
      const half = (glyph.size * METAPHOR_GLYPH_WORLD) / 2;
      const cos = Math.cos(glyph.rot);
      const sin = Math.sin(glyph.rot);
      const [u0, v0, u1, v1] = atlas.rects.get(glyph.key) ?? [0, 0, 0, 0];
      const tint = tintOf(glyph.tint);
      CORNERS.forEach(([cx, cy], corner) => {
        const vertex = index * 4 + corner;
        positions.set([glyph.x, glyph.y, 0], vertex * 3);
        offsets.set([(cx * cos - cy * sin) * half, (cx * sin + cy * cos) * half], vertex * 2);
        // (the atlas's first row is the glyph's top)
        uvs.set([cx < 0 ? u0 : u1, cy > 0 ? v0 : v1], vertex * 2);
        times.set([glyph.t0, glyph.t1], vertex * 2);
        metas.set([glyph.seed, glyph.accent ? 1 : 0, glyph.size], vertex * 3);
        tints.set(tint, vertex * 3);
      });
      indices.push(index * 4, index * 4 + 1, index * 4 + 2, index * 4, index * 4 + 2, index * 4 + 3);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aOffset', new THREE.BufferAttribute(offsets, 2));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aTime', new THREE.BufferAttribute(times, 2));
    geometry.setAttribute('aMeta', new THREE.BufferAttribute(metas, 3));
    geometry.setAttribute('aTint', new THREE.BufferAttribute(tints, 3));
    geometry.setIndex(indices);
    const mesh = new THREE.Mesh(geometry, this.glyphMaterial);
    mesh.frustumCulled = false;
    return { layout, shapes, collisions, mesh, texture, tinted: layout.glyphs.some((glyph) => glyph.accent) };
  }

  /** Each token's keyword colour (null for the rest), matched as every style matches them (wordColoring). */
  private keywordTints(tokens: readonly MetaphorToken[]): Array<string | null> {
    const matchers = prepareWordColorMatchers(this.spec.theme.wordColors, this.tuning.keywordColors);
    const none = tokens.map(() => null);
    if (matchers.length === 0) return none;
    const ranges = buildWordColorRangesFromMatchers(tokens.map((token) => token.text).join(''), matchers);
    if (ranges.length === 0) return none;
    let offset = 0;
    const spans = tokens.map((token, index) => {
      const span = {
        key: String(index),
        timed: !token.space,
        startOffset: offset,
        endOffset: offset + token.text.length,
      };
      offset += token.text.length;
      return span;
    });
    const colors = resolveTokenColorMap(spans, ranges);
    return tokens.map((_, index) => colors.get(String(index)) ?? null);
  }

  /** When a cue's collisions happen: a line's every third word onset (on the words), an interlude's every few s. */
  private collisionTimes(cue: MetaphorCue, layout: MetaphorLayout, rng: () => number): number[] {
    if (cue.lineIndex >= 0) {
      const onsets = [...new Set(layout.words.map((word) => word.t0))].sort((a, b) => a - b);
      const first = Math.floor(rng() * Math.min(3, onsets.length));
      return onsets.filter((_, index) => index >= first && (index - first) % 3 === 0).slice(0, 3);
    }
    const times: number[] = [];
    const end = cue.loop > 0 ? cue.start + cue.loop : cue.end;
    // (in a looping cue the last one's fragments are gone before it folds back)
    for (
      let at = cue.start + METAPHOR_COLLISION_APPROACH;
      at < end - METAPHOR_COLLISION_LIFE && times.length < 12;
      at += 5 + rng() * 4
    )
      times.push(at);
    return times;
  }

  /** The collisions moved onto the beats; a looping cue's time folds back, off the beats: not moved. */
  private snappedCollisions(set: MetaphorSet, cue: MetaphorCue, events: readonly BeatFxEvent[]): MetaphorCollision[] {
    if (cue.loop > 0) return set.collisions;
    if (set.snapped?.from !== events) {
      set.snapped = { from: events, collisions: snapMetaphorCollisions(set.collisions, events, cue.start) };
    }
    return set.snapped.collisions;
  }

  /** A cue's set (made if missing); only it and its neighbours are kept. */
  private ensureSet(cueIndex: number): MetaphorSet {
    let set = this.sets.get(cueIndex);
    if (!set) {
      set = this.buildSet(cueIndex);
      this.sets.set(cueIndex, set);
      this.sets.forEach((other, index) => {
        if (Math.abs(index - cueIndex) > 1) {
          this.disposeSet(other);
          this.sets.delete(index);
        }
      });
    }
    return set;
  }

  private show(set: MetaphorSet) {
    if (this.shown === set) return;
    if (this.shown?.mesh) this.fieldScene.remove(this.shown.mesh);
    this.shown = set;
    if (set.mesh) this.fieldScene.add(set.mesh);
    this.glyphMaterial.uniforms.uAtlas.value = set.texture;
  }

  private sampleAudio(now: number, playing: boolean) {
    const raw = livePower.get();
    if (raw > 1) this.audioRaw = true;
    const level = !playing || !Number.isFinite(raw) ? 0 : Math.min(1, Math.max(0, this.audioRaw ? raw / 255 : raw));
    const dt = this.audioAt > 0 ? Math.min(0.1, Math.max(0, now - this.audioAt) / 1000) : 0.016;
    this.audioAt = now;
    this.audio += (level - this.audio) * (1 - Math.exp(-dt / (level > this.audio ? 0.3 : 0.9)));
  }

  private aim(pose: MetaphorPose) {
    this.camera.fov = pose.fov;
    // (always square to the page: only panning, distance and a roll about the line of sight)
    this.camera.position.set(pose.x, pose.y, pose.distance);
    this.camera.rotation.set(0, 0, pose.roll);
    this.camera.updateProjectionMatrix();
  }

  /** Upstream's render(): the page at song time `f.t`. */
  private draw(f: FoliaEngineFrame) {
    const still = this.spec.still;
    const tuning = this.tuning;
    const safeTime = Number.isFinite(f.t) ? Math.max(0, f.t) : 0;
    const cueIndex = findMetaphorCue(this.program, safeTime);
    const cue: MetaphorCue = this.program.cues[cueIndex];
    this.current = cueIndex;
    const set = this.ensureSet(cueIndex);
    this.show(set);
    // (the next one close: made while the page is idle, not in a frame; an export makes it in its frame)
    const following = cueIndex + 1;
    if (
      f.purpose !== 'offline' &&
      following < this.program.cues.length &&
      this.program.cues[following].start - safeTime < PREPARE_LEAD &&
      !this.sets.has(following)
    )
      this.prepareNext(following);

    const cueTime = resolveMetaphorCueTime(cue, safeTime);
    const shot = findMetaphorShot(cue, cueTime);
    const fx = resolveMetaphorTransitionFx(this.program, cueIndex, safeTime, this.fx);
    const aspect = this.width / this.height;
    this.aim(
      still
        ? resolveMetaphorStillPose(set.layout, aspect)
        : resolveMetaphorPose({ shot, layout: set.layout, time: cueTime, aspect, motion: tuning.cameraMotion }),
    );

    // (the still picture: the glyphs sung as usual, the blobs held as the cue began, the flow still, no transitions)
    const fluidTime = still ? cue.start : safeTime;
    this.sampleAudio(f.purpose === 'offline' ? f.t * 1000 : performance.now(), f.playing);
    const audio = still ? 0 : this.audio;
    const glyph = this.glyphMaterial.uniforms;
    glyph.uTime.value = safeTime;
    glyph.uReveal.value = resolveMetaphorReveal(cue, safeTime);
    glyph.uMelt.value = resolveMetaphorMelt(cue, safeTime);
    glyph.uPop.value = still ? 0 : 1;

    // (line drawings appear stroke by stroke; the still picture has them finished)
    let count = writeMetaphorShapes(
      set.shapes,
      fluidTime,
      audio,
      tuning.flow,
      this.shapeData,
      still ? Number.POSITIVE_INFINITY : safeTime - cue.start,
    );
    if (!still) {
      count = writeMetaphorPairs(set.layout.glyphs, safeTime, this.shapeData, count);
      // (湮灭对撞: the collisions moved onto the beats and small rings from them on the other beats; else upstream's own)
      const strength = this.spec.beatFx && isBeatFxReady() ? getBeatEffectStrength(ANNIHILATION) : 0;
      const events = strength > 0 ? getBeatFxEvents() : null;
      const collisions = events ? this.snappedCollisions(set, cue, events) : set.collisions;
      count = writeMetaphorCollisions(collisions, cueTime, this.shapeData, count);
      if (events)
        count = writeMetaphorBeatRings(
          collisions,
          events,
          safeTime,
          cueTime - safeTime,
          strength,
          getBeatFxTrackScale(),
          this.shapeData,
          count,
        );
    }
    // (stepping 8 times a second, as the flow field does)
    this.shapeMaterial.uniforms.uTime.value = Math.floor(fluidTime * 8) / 8;
    glyph.uShakeTime.value = Math.floor(fluidTime * 8) / 8;
    glyph.uWobble.value = WOBBLE * tuning.flow;
    this.shapeMaterial.uniforms.uWobble.value = WOBBLE * tuning.flow;
    this.shapeGeometry.instanceCount = count;
    // (only the part written this frame is uploaded)
    if (count > 0) {
      this.shapeBuffer.addUpdateRange(0, count * METAPHOR_SHAPE_STRIDE);
      this.shapeBuffer.needsUpdate = true;
    }

    const develop = this.developMaterial.uniforms;
    develop.uTime.value = fluidTime;
    develop.uFlow.value = still ? tuning.flow * 0.5 : tuning.flow * (1 + audio * 0.6);
    develop.uGrain.value = tuning.grain;
    develop.uDot.value = DOT_SIZE * tuning.halftone;
    develop.uAngle.value = still ? 30 * DEG : shot.screenAngle;
    develop.uFlood.value = still ? 0 : fx.flood;
    develop.uInvert.value = !still && shot.invert ? 1 : 0;
    develop.uSeed.value = still ? 0.37 : shot.seed;

    this.renderer.setRenderTarget(this.fieldTarget);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear();
    this.renderer.render(this.fieldScene, this.camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.developScene, this.developCamera);
  }
}
