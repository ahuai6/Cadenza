/* The engine: one canvas, one clock, one loop. Each frame it reads the clock once, builds one RenderFrame (camera,
   rhythm sample, view, media) and draws it; the interface hears about the same moment through a single 'tick'.
   - sessions: whatever is shown (a song, the workshop's project) is a Session; showing another one crossfades them;
   - views: hidden (nothing drawn, time still runs), ambient (the now-playing page's backdrop), effect (the full picture),
     with the shared-element handoff between ambient and effect;
   - render settings only change how many pixels are drawn and how often, never which effects;
   - coming moments are drawn ahead into a tiny canvas while there is time to spare, so their glyphs are ready. */
import { frameDue } from './pace';
import { clamp, sstep } from '../core/math';
import { Emitter } from '../core/emitter';
import { frameLoop, nextTask, type FrameLoop } from '../core/frames';
import { cameraAt, settleAt, worldFrame, type CamFrame } from '../director/evaluate';
import { pathDiag, basePose } from '../director/camera';
import { drawFrame, PROFILE } from '../render/renderer';
import { ENGINE_WAIT, drawsSame, prepareWorld, releaseWorld, retainWorld, worldLoaded } from '../render/engines';
import { hostsReady } from '../folia/host';
import { layoutOf, worldOf } from '../render/worlds';
import { observeWebgl } from '../core/webgl';
import { setGpuLyrics, gpuLyrics } from '../render/gfx';
import { warmGpuQuads } from '../render/gpu';
import { MV_LOOK, type RenderFrame, type MvLook, type BackdropPose } from '../render/frame';
import { makeCanvas } from '../render/palette';
import type { RhythmSample } from '../rhythm/signals';
import { AudioClock, type ExternalOut, type LiveMusic } from './audio';
import { VideoSource, MvSource } from './media';
import { Handoff, type HandoffSpec, type WinRect } from './handoff';
import type { Session } from './session';
import { ssDown, ssFactor } from './ssaa';
import {
  prewarmGlyphs,
  prewarmSharp,
  prewarmSdf,
  SDF_MAX,
  withMakeBudget,
  setGlyphCacheFor,
  STATS as GLYPHS,
} from '../render/glyphs';
import { GPU_STATS } from '../render/lyrics';
import { DEBUG, r3 } from './debug';
import { EM } from '../text/metrics';

/** how far past the size its framing gives a word is baked a distance field for (a word comes in and swells larger) */
const SDF_REACH = 1.6;
/** How far past the time prepared the words' distance fields are made before the probe frame (s): the stops in view. */
const FIELDS_AHEAD = 6;
/** … their masks drawn this long a task (ms): nothing moves meanwhile, the picture before held */
const FIELDS_SLICE_MS = 8;
/** Work for a moment the page is not busy: within 400 ms whatever happens (urgent), or only when there is idle time —
 *  never forced into a frame that has none (at 144 Hz and over, forced work is a stutter in whatever is on screen). */
const idle = (fn: (d?: { timeRemaining(): number }) => void, urgent = true) =>
  typeof requestIdleCallback !== 'undefined'
    ? requestIdleCallback((d) => fn(d), urgent ? { timeout: 400 } : undefined)
    : setTimeout(() => fn(), urgent ? 30 : 120);

export type View = 'hidden' | 'ambient' | 'effect';
/** how long the effect lyrics' opening over the playing page moves, at most (the cover's flight and the cross-fade
 *  after it, layers.ts coverSwap), ms */
const OPENING_MS = 1200;
export type AspectBox = 'fill' | number | { cover: number };
export interface Tick {
  t: number;
  dur: number;
  musicEnd: number;
  playing: boolean;
  rs: RhythmSample | null;
  session: Session | null;
}
export interface EngineEvents extends Record<string, unknown> {
  tick: Tick;
  change: void;
  musicend: Session;
  ended: Session;
  session: Session | null;
  frame: number;
  /** the canvas came to show a picture, or stopped (Engine.pictured) */
  picture: boolean;
}
export interface RenderSettings {
  scale: 'auto' | number;
  fps: number;
  prerender: boolean;
  /** the lyric layer on the GPU where it can be (render/gpu.ts) */ gpu?: boolean;
  /** measure where each frame's time goes (Engine.perf: the settings' performance overlay) */ stats?: boolean;
  /** the detailed debug log (engine/debug.ts) */ debug?: boolean;
  /** the captions under the effect lyrics: translations, readings (both shown unless set false) */ capSubs?: boolean;
  capReads?: boolean;
  /** the line's own words over its translation in the captions (shown unless set false) */ capOrig?: boolean;
}
/** The live picture's own measures, while asked for (RenderSettings.stats): frames a second, the page's time per frame
 *  and per layer, smoothed; what the GPU lyric layer drew; the last plan. */
export interface PerfStats {
  fps: number;
  frameMs: number;
  drawMs: number;
  layers: Record<string, number>;
  w: number;
  h: number;
}

const BD_CARRY = 2.6; // seconds the backdrop takes from the old song's pose to the new one's, in album play
const CARRY = 3.2; // seconds the song before stays on in album play
const HOLD_MAX = 4; // seconds the song before is held while the next one's scene is not ready (then it fades anyway)
const SWAP_FADE = 0.9; // seconds a newer rhythm's picture takes over from the one before (with no blur to hide it)
const SWAP_UNDER = 0.4; // … and at a blur's peak (the picture before, nearly all blur, dissolves into the new one)
const RM = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** the player bar's ground (setDocked): its share of the pixels, and its frames a second */
const DOCKED_SCALE = 0.5;
/** the song time drawn, past this far from the time heard (s), is put back on it at once (a seek, a stall) */
const PACE_JUMP_S = 0.06;
/** how much of the difference from the time heard the song time drawn takes up each frame (a few dozen ms to settle) */
const PACE_PULL = 0.12;
const DOCKED_FPS = 30;
/** how far ahead the look-ahead draws, in turn (s) */
const AHEAD = [0.5, 1, 1.5];
export class Engine extends Emitter<EngineEvents> {
  readonly canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  session: Session | null = null;
  readonly clock: AudioClock;
  readonly video = new VideoSource();
  readonly mv = new MvSource();
  readonly handoff = new Handoff();
  view: View = 'hidden';
  loop = false;
  volume = 1;
  muted = false;
  render: RenderSettings = { scale: 'auto', fps: 0, prerender: true, gpu: true, stats: false };
  readonly perf: PerfStats = { fps: 0, frameMs: 0, drawMs: 0, layers: {}, w: 0, h: 0 };
  private lastFrameAt = 0;
  labels: Record<string, string> = {};
  /** what the play page is drawn over: the song's ambient field, or a backdrop of the listener's choice (Folia's) */
  pageBackdrop = 'ambient';
  setPageBackdrop(id: string) {
    if (id === this.pageBackdrop) return;
    this.pageBackdrop = id;
    this.dirty = true;
  }
  /** Whether the picture is the player bar's ground (the playing page at rest, clipped to the bar's block): drawn at
   *  half its pixels and at most DOCKED_FPS frames a second — a small, quiet patch of the window — until the page
   *  opens. */
  private docked = false;
  setDocked(on: boolean) {
    if (on === this.docked) return;
    this.docked = on;
    this.applyScale();
    this.dirty = true;
  }
  /** how the song's own video (MV mode) is graded and framed (an app setting) */
  mvLook: MvLook = { ...MV_LOOK };
  private t = 0;
  private playing = false;
  private scrub = false;
  private lastDraw = 0;
  private dirty = true;
  /** Whether the canvas shows a picture: a scene drawn, or the song before's held over while the next is made (not once
   *  it has begun to fade). Without one the canvas is empty, and the effect lyrics cover it with the song's cover. */
  pictured = false;
  /** a change of style being made ready (restyle): the picture is covered and nothing is drawn until it is — the last
   *  frame stays on the canvas, under the cover */
  private covered = 0;
  /** Whether the picture is covered for a change of style (restyle): the canvas still holds the style before's last
   *  frame, so what covers it is a veil over that frame, the song's cover on it — not the cover's blurred ground, which
   *  stands in for a canvas with no picture at all (the effect lyrics' Waiting). */
  get restyling() {
    return this.covered > 0;
  }
  private pictureIs(on: boolean) {
    on = on && !this.covered;
    if (on === this.pictured) return;
    this.pictured = on;
    this.emit('picture', on);
  }
  private pscale = 1;
  private ema = 0;
  private fast = 0;
  private scaleAt = 0;
  /** The display's own frame interval (the steadiest second of animation frames seen), and the last second's: a frame
   *  rate under the display's with little work on the page is the graphics card falling behind — the picture is drawn
   *  smaller then too, not only when the page's own work is slow. */
  private refresh = Infinity;
  private ivs: number[] = [];
  private ivMed = 0;
  private prevRaf = 0;
  private scaleJob: { to: number; i: number; s: Session } | null = null;
  /** Go to another resolution: the glyphs the coming seconds need at its size made first, a slice at a time in idle
   *  time, then the switch in one frame. */
  private toScale(s: Session, to: number) {
    if (this.scaleJob?.to === to) return;
    this.scaleJob = { to, i: 0, s };
    this.ema = 0;
    const step = (dl?: { timeRemaining(): number }) => {
      const j = this.scaleJob;
      if (!j || j.s !== this.session || !this.playing) {
        this.scaleJob = null;
        return;
      }
      const px = Math.round(this.box.h * this.baseDpr() * j.to) / j.s.plan.H,
        AHEAD = [0, 0.3, 0.6, 1, 1.5, 2.2];
      // (each slice makes glyphs for a few ms at most; a moment ahead is done once none of its glyphs is missing)
      // (at least one small slice each call: at a high refresh rate the idle time between frames is a few ms at most, and
      // asking for more than that left the switch waiting for ever)
      const t0 = performance.now();
      let n = 0;
      while (j.i < AHEAD.length) {
        const left = dl ? dl.timeRemaining() - 2 : 6 - (performance.now() - t0);
        if (left < 2 && n++) break;
        let done = true;
        try {
          done = withMakeBudget(Math.max(2, left), () => this.lookAhead(j.s, this.t + AHEAD[j.i], px));
        } catch {
          /* ignore */
        }
        if (done) j.i++;
        else break;
      }
      if (j.i < AHEAD.length) {
        idle(step);
        return;
      }
      this.scaleJob = null;
      this.pscale = j.to;
      this.scaleAt = performance.now();
      this.applyScale();
      this.ema = 0;
    };
    idle(step);
  }
  /** The lowest resolution scale: one CSS pixel, or 0.7 of it while the graphics card falls behind. */
  private floorScale() {
    return (this.gpuBehind() ? 0.7 : 1) / this.baseDpr();
  }
  // (the page's work small, yet the frame callbacks come a fifth or more later than the display's frames: the GPU. Under a
  // frame-rate cap the callbacks still come every display frame — the frames between are skipped, not waited for — so a
  // cap does not read as falling behind)
  private gpuBehind() {
    return isFinite(this.refresh) && this.ivMed > this.refresh * 1.2 && this.ema < this.ivMed * 0.5;
  }
  /** Frames that took too long (over 150 ms), the latest few, with what happened in them: for the performance overlay. */
  readonly stalls: {
    ms: number;
    at: number;
    t: number;
    where: 'frame' | 'between';
    glyphs: number;
    uploads: number;
    resized: boolean;
    replanned: boolean;
    view: string;
  }[] = [];
  private mark = { t0: 0, miss: 0, ver: -1, resized: false, uploads: 0 };
  private stall(ms: number, where: 'frame' | 'between', s: Session) {
    const m = this.mark;
    this.stalls.push({
      ms: Math.round(ms),
      at: Date.now(),
      t: +this.t.toFixed(2),
      where,
      glyphs: GLYPHS.miss - m.miss,
      uploads: GPU_STATS.uploads,
      resized: m.resized,
      replanned: s.version !== m.ver && m.ver >= 0,
      view: this.view,
    });
    if (this.stalls.length > 8) this.stalls.shift();
    if (ms > 600) console.warn('[stall]', JSON.stringify(this.stalls[this.stalls.length - 1]));
  }
  /** the picture of the song before, fading out over the next one; `t0` null while the next one is not ready yet (the
   *  picture is held as it was, rather than leaving the screen empty while the next song's scene is built) */
  private fadeOut: { cv: HTMLCanvasElement; t0: number | null; held: number } | null = null;
  /** album play: the song before, still running on in the picture for a moment (see show); `fadeAt` null while held,
   *  `held` when the wait for the next scene (re)began */
  private carry: { s: Session; t0: number; at: number; held: number; fadeAt: number | null } | null = null;
  private drawnPlan: Session['plan'] | null = null;
  private retireWorld(plan?: Session['plan']) {
    if (plan && plan !== this.session?.plan && plan !== this.carry?.s.plan && plan !== this.swapFade?.s.plan)
      releaseWorld(plan);
  }
  private carryCv: HTMLCanvasElement | null = null;
  private box = { x: 0, y: 0, w: 1, h: 1 };
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private ro: ResizeObserver | null = null;
  private host: HTMLElement | null = null;
  private frames: FrameLoop | null = null;
  private readonly offWebgl: () => void;
  private endedFired = false;
  private musicEndFired = false;
  aspectBox: AspectBox = 'fill'; // fill the host, letterbox an aspect inside it, or cover the host with it
  letterbox = '#000';

  constructor(canvas: HTMLCanvasElement, opts: { audioContext: () => AudioContext; manual?: boolean }) {
    super();
    this.canvas = canvas;
    this.g = canvas.getContext('2d')!;
    this.clock = new AudioClock(opts.audioContext);
    this.offWebgl = observeWebgl(() => this.invalidate());
    // (the graphics card reset under the page — a driver fault, a GPU timeout: the canvas comes back empty; it is drawn
    // again at once, and the event noted for the performance overlay)
    canvas.addEventListener('contextlost', () => {
      console.warn('[gpu] canvas context lost at', this.t.toFixed(2));
      this.stalls.push({
        ms: 0,
        at: Date.now(),
        t: +this.t.toFixed(2),
        where: 'frame',
        glyphs: 0,
        uploads: -1,
        resized: false,
        replanned: false,
        view: 'context lost',
      });
    });
    canvas.addEventListener('contextrestored', () => {
      this.dirty = true;
    });
    this.handoff.toRef = (r) => this.toRef(r);
    // (drawn on even when the browser stops giving frames while the page is shown: core/frames)
    if (!opts.manual) this.frames = frameLoop((n) => this.frame(n));
  }
  /** Where the song's sound goes (AudioClock.route): a host's own audio graph, or null for straight out. */
  audioRoute(node: AudioNode | null) {
    this.clock.route(node);
  }
  destroy() {
    this.offWebgl();
    if (this.session) releaseWorld(this.session.plan);
    if (this.carry) releaseWorld(this.carry.s.plan);
    if (this.swapFade) releaseWorld(this.swapFade.s.plan);
    if (this.drawnPlan) releaseWorld(this.drawnPlan);
    this.drawnPlan = null;
    this.frames?.stop();
    this.ro?.disconnect();
    this.clock.stop();
    this.video.close();
    this.mv.close();
  }

  /* ---------- mounting and size ---------- */
  mount(host: HTMLElement) {
    if (this.canvas.parentNode !== host) host.prepend(this.canvas);
    this.host = host;
    this.ro?.disconnect();
    this.ro = new ResizeObserver(() => this.fit());
    this.ro.observe(host);
    this.fit();
  }
  /** where the canvas is in the window, as last read (null: to be read again — coverWindowRect) */
  private canvasRect: DOMRect | null = null;
  private fit() {
    const h = this.host;
    this.canvasRect = null;
    if (!h) return;
    const r = h.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    this.cssW = Math.round(r.width);
    this.cssH = Math.round(r.height);
    // 'fill': the host's own shape; a number: that aspect inside the host (letterboxed); { cover }: that aspect over the
    // whole host (cropped by the host, as a backdrop is)
    const ab = this.aspectBox,
      cover = typeof ab === 'object',
      a = ab === 'fill' ? this.cssW / this.cssH : cover ? ab.cover : ab;
    let w = this.cssW,
      hh = this.cssH;
    if (cover) {
      if (w / hh > a) hh = Math.round(w / a);
      else w = Math.round(hh * a);
    } else if (w / hh > a) w = Math.round(hh * a);
    else hh = Math.round(w / a);
    this.box = { x: Math.round((this.cssW - w) / 2), y: Math.round((this.cssH - hh) / 2), w, h: hh };
    // the canvas is exactly the picture's box; the host shows the letterbox around it
    Object.assign(this.canvas.style, {
      position: 'absolute',
      left: this.box.x + 'px',
      top: this.box.y + 'px',
      width: w + 'px',
      height: hh + 'px',
    });
    h.style.background = this.aspectBox === 'fill' || cover ? '' : this.letterbox;
    this.applyScale(false);
    this.session?.aspectChanged();
    this.dirty = true;
    this.redrawNow();
  }
  /** Draw at once (a resize clears the canvas: waiting for the next frame showed it black for a moment). */
  private redrawNow() {
    const s = this.session;
    if (!s || this.view === 'hidden' || this.covered) return;
    try {
      this.pictureIs(this.draw(s));
      this.dirty = false;
    } catch (e) {
      console.warn(e);
    }
  }
  /** Measure the host again now (the screen back from the background: a size taken while it was out of sight, or one
   *  the window had for a moment as it came back, is not kept). */
  refit() {
    this.fit();
  }
  setAspectBox(a: AspectBox, letterbox = '#000') {
    const same = JSON.stringify(a) === JSON.stringify(this.aspectBox);
    this.aspectBox = a;
    this.letterbox = letterbox;
    if (!same) this.fit();
  }
  /** The part of the picture's box the host shows, as shares of its height (cropped where the box covers the host). */
  private shownPart() {
    const { y, h } = this.box;
    if (h <= 0 || (y >= 0 && y + h <= this.cssH)) return undefined;
    return { top: Math.max(0, -y / h), bottom: Math.min(1, (this.cssH - y) / h) };
  }
  /** The aspect of the picture's box (for sessions whose style fills the view). */
  viewAspect = () => this.box.w / Math.max(1, this.box.h);
  private baseDpr() {
    const d = Math.min(2, devicePixelRatio || 1) * (this.docked ? DOCKED_SCALE : 1);
    return this.render.scale === 'auto' ? d : Math.max(0.5, d * clamp(+this.render.scale || 1, 0.3, 1));
  }
  private applyScale(redraw = true) {
    this.dpr = this.baseDpr() * this.pscale;
    const W = Math.round(this.box.w * this.dpr),
      H = Math.round(this.box.h * this.dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
      setGlyphCacheFor(W, H);
      this.mark.resized = true;
      if (redraw) this.redrawNow();
    }
  }
  setRender(o: Partial<RenderSettings>) {
    Object.assign(this.render, o);
    this.dirty = true;
    if (o.gpu !== undefined) setGpuLyrics(o.gpu);
    if (o.debug !== undefined && o.debug !== DEBUG.on) {
      DEBUG.setOn(o.debug);
      if (o.debug && this.session) this.debugSetup(this.session);
    }
    PROFILE.on = !!this.render.stats;
    if (o.stats) Object.assign(this.perf, { fps: 0, frameMs: 0, drawMs: 0, layers: {} }), (this.lastFrameAt = 0);
    if (this.render.scale !== 'auto') this.pscale = 1;
    this.applyScale();
    this.dirty = true;
  }
  /** A window rect (CSS px) in the picture's reference px. */
  toRef(r: WinRect) {
    const c = this.canvas.getBoundingClientRect(),
      s = this.session,
      H = s ? s.plan.H : 720,
      k = H / Math.max(1, c.height);
    return { x: (r.left - c.left) * k, y: (r.top - c.top) * k, w: r.width * k, h: r.height * k };
  }
  /** The cover's resting rect in window px, for the page to fly its own cover there (null when the theme draws none). */
  coverWindowRect(): (WinRect & { rot: number; radius: number }) | null {
    const f = this.frameAt(this.t);
    if (!f) return null;
    const s = this.session!;
    if (s.style.bgStyle !== 'cover') return null;
    const { coverTarget } = require_handoff();
    // (the canvas's place read once until it is fitted again or the view changes: asked in every frame of the cover's
    // flight, after the flight had moved the page's copy, it laid the page out each frame — 143 ms of the effect
    // lyrics' first second, 4.0.0)
    const tg = coverTarget(f),
      c = (this.canvasRect ??= this.canvas.getBoundingClientRect()),
      k = this.box.h / s.plan.H;
    return {
      left: c.left + (tg.cx - tg.S / 2) * k,
      top: c.top + (tg.cy - tg.S / 2) * k,
      width: tg.S * k,
      height: tg.S * k,
      rot: tg.rot,
      radius: tg.radius * k,
    };
  }

  /** The desktop player owns its audio. The workshop keeps the engine's standalone transport. */
  private transport: {
    time(): number;
    playing(): boolean;
    ended(): boolean;
    liveAnalysis?(): LiveMusic | null;
    play(): void;
    pause(): void;
    toggle(): void;
    seek(t: number, scrubbing: boolean): void;
    gain(): void;
  } | null = null;
  private outroAt: number | null = null;
  followTransport(transport: NonNullable<Engine['transport']>) {
    this.transport = transport;
  }
  transportChanged() {
    if (this.transport?.ended()) this.outroAt ??= performance.now();
    else this.outroAt = null;
    this.dirty = true;
  }
  private fileTime() {
    return this.transport ? this.transport.time() - (this.session?.audioStart ?? 0) : this.t;
  }

  /* ---------- sessions ---------- */
  /** Show a session. 'song': the picture crossfades from the previous one, which is snapshot and fades out softly.
   *  'album' (in the effect view): one continuous shot — the song before keeps running on, its picture dissolving into
   *  the new one's (the same look) without a blur, and its last words stay on, drifting with its camera and fading,
   *  while the new song begins; the audio is not touched. */
  show(s: Session, o: { transition?: 'song' | 'album' | 'none'; at?: number; play?: boolean } = {}) {
    const was = this.playing;
    const previous = this.session?.plan;
    const carried = this.carry?.s.plan;
    if (!this.transport) {
      this.stopAudio();
      this.carry = null;
      this.bdCarry = null;
    }
    this.goodCf = null;
    this.badFrames = 0;
    if (DEBUG.on) {
      DEBUG.event('song shown', { title: s.spec.song?.title, at: o.at ?? 0 });
      this.debugSetup(s);
    }
    const now = performance.now();
    if (o.transition === 'album' && this.session && this.view === 'effect') {
      this.carry = { s: this.session, t0: this.t, at: now, held: now, fadeAt: now };
      this.bdCarry = this.lastBd ? { ...this.lastBd, at: now } : null;
    } else if (o.transition && o.transition !== 'none' && this.session && this.view !== 'hidden') {
      const cv = makeCanvas(this.canvas.width, this.canvas.height) as HTMLCanvasElement;
      cv.getContext('2d')!.drawImage(this.canvas, 0, 0);
      this.fadeOut = { cv, t0: now, held: now };
    }
    // the picture held since the song before was cleared now gives way to this one
    if (this.fadeOut && this.fadeOut.t0 === null) this.fadeOut.t0 = now;
    if (this.carry && this.carry.fadeAt === null) this.carry.fadeAt = now;
    if (this.bdCarry) this.bdCarry.at = Math.max(this.bdCarry.at, now - 1);
    this.session = s;
    this.retireWorld(previous);
    this.retireWorld(carried);
    this.t = clamp(this.transport ? this.fileTime() : (o.at ?? 0), 0, Math.max(0, s.dur - 0.01));
    this.endedFired = false;
    this.musicEndFired = false;
    if (!this.transport) this.clock.hold(this.t);
    this.dirty = true;
    this.emit('session', s);
    this.emit('change', undefined);
    if (!this.transport && (o.play ?? was)) this.play();
  }
  clear(transition?: 'song' | 'album') {
    const previous = this.session?.plan;
    const carried = this.carry?.s.plan;
    if (!this.transport) this.stopAudio();
    else if (!this.session) {
      // asked again before the next scene arrived (songs skipped in a row): the picture already held stays, and the
      // wait for a scene begins anew, so the screen is not left empty
      const now = performance.now();
      if (this.fadeOut && this.fadeOut.t0 === null) this.fadeOut.held = now;
      if (this.carry && this.carry.fadeAt === null) this.carry.held = now;
    } else {
      this.fadeOut = this.carry = this.bdCarry = null;
      const now = performance.now();
      if (this.view === 'effect' && transition === 'album') {
        this.carry = { s: this.session, t0: this.t, at: now, held: now, fadeAt: null };
        this.bdCarry = this.lastBd ? { ...this.lastBd, at: now } : null;
      } else if (this.view !== 'hidden' && transition) {
        const cv = makeCanvas(this.canvas.width, this.canvas.height) as HTMLCanvasElement;
        cv.getContext('2d')!.drawImage(this.canvas, 0, 0);
        this.fadeOut = { cv, t0: null, held: now };
      }
      this.video.sync(0, false, 0, false);
      this.mv.sync(0, false, 0, false);
    }
    this.session = null;
    this.retireWorld(previous);
    this.retireWorld(carried);
    this.playing = false;
    this.dirty = true;
    this.emit('session', null);
    this.emit('change', undefined);
  }

  /* ---------- transport ---------- */
  get time() {
    return this.transport ? Math.max(0, this.fileTime()) : this.t;
  }
  get isPlaying() {
    return this.transport?.playing() ?? this.playing;
  }
  play() {
    if (this.transport) return this.transport.play();
    const s = this.session;
    if (!s) return;
    if (this.t >= s.dur - 0.02) this.t = 0;
    this.playing = true;
    this.startAudio();
    this.emit('change', undefined);
  }
  pause() {
    if (this.transport) return this.transport.pause();
    if (!this.playing) return;
    this.t = this.clock.now(this.session?.audioStart ?? 0);
    this.playing = false;
    this.stopAudio();
    this.clock.hold(this.t);
    this.dirty = true;
    this.emit('change', undefined);
  }
  toggle() {
    if (this.transport) return this.transport.toggle();
    this.playing ? this.pause() : this.play();
  }
  seek(x: number, scrubbing = false) {
    if (this.transport) return this.transport.seek(x + (this.session?.audioStart ?? 0), scrubbing);
    const s = this.session;
    if (!s) return;
    this.t = clamp(x, 0, Math.max(0, s.dur - 0.01));
    this.dirty = true;
    this.endedFired = false;
    this.musicEndFired = this.t >= s.musicEnd;
    if (scrubbing) {
      this.scrub = true;
      if (this.playing) this.clock.stop();
      this.clock.hold(this.t);
    } else {
      this.scrub = false;
      this.clock.hold(this.t);
      if (this.playing) this.startAudio();
    }
  }
  setOutput(o: ExternalOut | null) {
    const on = this.playing;
    this.stopAudio();
    this.clock.setExternal(o);
    if (on) this.startAudio();
  }
  private startAudio() {
    const s = this.session;
    if (!s) return;
    const end = s.audio ? s.audioStart + s.musicEnd : 0;
    this.clock.start(this.t, s.audio, s.audioStart, end);
    this.gain();
  }
  private stopAudio() {
    this.clock.stop();
  }
  private gain() {
    if (this.transport) return this.transport.gain();
    const s = this.session;
    if (!s) return;
    const e = s.musicEnd,
      f = s.spec.fade !== false ? 1 - clamp((this.t - (e - 1.6)) / 1.6) : 1;
    this.clock.gain(this.muted ? 0 : f * this.volume * this.balance);
  }
  /** The volume balance: one steady factor for the whole song (its loudness towards the others'), nothing that moves
   *  with the music — no compression, no limiting; a boost stays within the song's own headroom (rhythm/loudness.ts). */
  balance = 1;
  setBalance(k: number) {
    this.balance = Math.max(0, Math.min(4, isFinite(k) ? k : 1));
    this.gain();
  }
  setVolume(v: number) {
    this.volume = clamp(v);
    this.gain();
  }
  setMuted(m: boolean) {
    this.muted = m;
    this.gain();
  }

  /* ---------- views ---------- */
  /** Change what is drawn. ambient ↔ effect runs the shared-element handoff (spec: where the page's elements are). */
  setView(v: View, spec: HandoffSpec = {}, o: { instant?: boolean } = {}): Promise<void> {
    const prev = this.view;
    this.view = v;
    this.dirty = true;
    this.canvasRect = null;
    DEBUG.event('view', { from: prev, to: v });
    // (the effect lyrics come up with a bake still waiting for idle time: it is urgent from now on)
    if (v === 'effect' && prev !== 'effect' && this.bake) idle(this.runBake, true);
    if (o.instant) {
      this.handoff.jump(v === 'effect' ? 1 : 0);
      return Promise.resolve();
    }
    if (v === 'hidden') {
      this.handoff.jump(0);
      return Promise.resolve();
    }
    // coming out of hidden: draw now, so the stage never shows a stale picture for the frame it becomes visible
    if (prev === 'hidden' && this.session) {
      this.handoff.jump(0);
      try {
        this.pictureIs(this.draw(this.session));
        this.dirty = false;
      } catch (e) {
        console.warn(e);
      }
    }
    if (v === 'ambient' && prev === 'effect') return this.handoff.go(0, spec);
    if (v === 'effect' && prev !== 'effect') {
      if (prev === 'hidden') this.handoff.jump(0);
      return this.handoff.go(1, spec);
    }
    if (v === 'ambient') this.handoff.jump(0);
    return Promise.resolve();
  }
  invalidate() {
    this.dirty = true;
  }
  /** Draw the page's picture once while nothing shows it (the now-playing page warming up out of sight): the canvas, the
   *  ambient field and the cover's layers are then made before the page first opens. */
  warmPicture() {
    const s = this.session;
    if (!s || s.needsFlush || this.view !== 'hidden') return false;
    try {
      this.pictureIs(this.draw(s));
    } catch (e) {
      console.warn(e);
    }
    this.dirty = true;
    return true;
  }

  /** how long a change of style waits, at most, for a Folia world's own loading before the picture comes back (ms) */
  private static readonly RESTYLE_LOAD = 10000;
  /** Change the shown song's style (a theme, a look, a motion) as one change: while the effect lyrics show, the picture
   *  is covered at once (the page's veil over the last frame: `restyling`) and nothing more is drawn, the change is
   *  made, the song is planned again, and what the new style draws with — a Folia world's runtime, the renderers of its
   *  effects, its type — is made out of sight; then the picture comes back whole. Before, the new style was drawn from
   *  the next frame, half made (4.0.0-alpha.20). The cover was the waiting cover — the song's cover over the picture,
   *  which a phone, slower to make a style, showed for seconds at each change; leaving the picture uncovered instead
   *  (2026-12-07) lost the veil, which 4.1.0 brings back as a veil of its own (the listener). `apply` makes the change
   *  (false: none was made). A later change takes over from an earlier one still being made. */
  async restyle(apply: () => boolean): Promise<boolean> {
    const s = this.session;
    if (!s || this.view !== 'effect') {
      const done = apply();
      if (done) this.invalidate();
      return done;
    }
    const my = ++this.restyles;
    this.covered++;
    this.pictureIs(false);
    try {
      if (!apply()) return false;
      if (s.needsFlush) await s.flush();
      if (this.session !== s || my !== this.restyles) return true;
      const ac = new AbortController();
      await this.prepare(s, ac.signal, 4000);
      // (the renderers the probe frame asked for, and the type it set)
      await Promise.race([hostsReady(), new Promise((r) => setTimeout(r, 4000))]);
      await Promise.race([document.fonts?.ready, new Promise((r) => setTimeout(r, 1500))]);
      // (and a Folia world's own loading — its models, textures, type —: the picture came back half in, its loading
      // seen, with the newer styles; the listener, 2026-12-11)
      const until = performance.now() + Engine.RESTYLE_LOAD;
      while (worldLoaded(s.plan) === false && performance.now() < until && this.session === s && my === this.restyles)
        await new Promise((r) => setTimeout(r, 80));
      return true;
    } finally {
      this.covered--;
      this.dirty = true;
    }
  }
  private restyles = 0;

  /** Prepares a session's first picture before it is shown, out of sight and between frames, rather than in the first
   *  frames it shows in: a world that lays out its own words (a Folia style) makes its runtime and the scene where the
   *  song is; then the frame is drawn once on a canvas nobody sees, so its rasters, fonts, cover and backdrop are made.
   *  The picture before stays held meanwhile. Gives up after `within` ms: the session is then shown as it is, finishing
   *  in the frames (the waiting cover covers a world not in yet). `at`: the song time to prepare (else where the song
   *  playing is — a song made ahead is prepared where it will begin). */
  async prepare(s: Session, signal: AbortSignal, within = 1500, at?: number) {
    // (only while the effect lyrics show: what the other views draw is light, and the effect lyrics prepare on opening —
    // readyEffect)
    if (this.view !== 'effect') return;
    this.effectReady.add(s);
    const t0 = performance.now();
    // (the lyric layer's GPU program first, a task of its own: in the same task as the probe frame, the two made one
    // stall — the workshop's first picture, 160-250 ms, 4.0.0)
    if (gpuLyrics()) await Promise.race([warmGpuQuads(), new Promise((r) => setTimeout(r, within))]);
    if (signal.aborted) return;
    return this.makeFirst(s, signal, Math.max(0, within - (performance.now() - t0)), at);
  }
  /** The sessions whose effect lyrics' first picture has been made (prepare, readyEffect). */
  private effectReady = new WeakSet<Session>();
  /** Make the effect lyrics' first picture before they open over another view, out of sight: the lyric layer's GPU
   *  program, then — once a song — one frame drawn where the song is, so its glyphs, distance fields, cover and backdrop
   *  are made before anything moves. Made in the opening's first frames instead, they stalled them (450 ms the first
   *  time, 4.0.0) while the page's fades ran on: the cover blinked and the fades left the picture behind, the first
   *  openings only. Gives up after `within` ms (the rest is then made in the frames, as before). */
  async readyEffect(within = 800) {
    const s = this.session;
    if (!s || this.view === 'effect') return;
    const t0 = performance.now();
    if (gpuLyrics()) await Promise.race([warmGpuQuads(), new Promise((r) => setTimeout(r, within))]);
    if (this.session !== s || (this.view as View) === 'effect' || this.effectReady.has(s) || s.needsFlush) return;
    this.effectReady.add(s);
    const left = within - (performance.now() - t0);
    if (left > 0) await this.makeFirst(s, new AbortController().signal, left);
    // (and the bake left as it is off screen while the opening plays: made urgent the moment the view changed, it drew
    // whole frames in the opening's flight — 125 ms the first time — though its first picture was made already)
    this.bakeQuietUntil = performance.now() + OPENING_MS;
  }
  private bakeQuietUntil = 0;
  private async makeFirst(s: Session, signal: AbortSignal, within: number, at?: number) {
    const t0 = performance.now();
    const when = at;
    const now = () =>
      clamp(when ?? (this.transport ? this.transport.time() - s.audioStart : 0), 0, Math.max(0, s.dur - 0.01));
    let timer = 0;
    try {
      await Promise.race([
        (async () => {
          const f = layoutOf(s.style) === 'own' ? this.frameAt(now(), {}, s) : null;
          if (f) await prepareWorld(f, signal);
          await this.fieldsNear(s, now(), signal, t0 + within);
          await nextTask(signal);
          this.probe(s, now(), false);
          // (the opening title, when it is still to come: its large type is set the first time it is drawn)
          const intro = s.plan.titles.intro,
            t = now();
          if (intro && t < intro.t1 && intro.t0 - t < 8) {
            await nextTask(signal);
            this.probe(s, Math.max(t, Math.min(intro.t0 + 0.4, intro.t1)), false);
          }
        })(),
        new Promise<void>((resolve) => (timer = window.setTimeout(resolve, within))),
      ]);
    } catch (e) {
      if (!signal.aborted) console.warn('[world] preparation', e);
    } finally {
      clearTimeout(timer);
      // (given up: the session never shows, its runtime goes with it)
      if (signal.aborted) this.retireWorld(s.plan);
    }
    s.timings.prepare = performance.now() - t0;
  }

  /** The distance fields of the words framed about `t`, made off the page before the probe frame draws them: made by
   *  the probe itself, on the page, they were the longest part of its stall (the workshop's first picture, 4.0.0). Waits
   *  no later than `until` (ms); what is left the probe makes, as before. */
  private async fieldsNear(s: Session, t: number, signal: AbortSignal, until: number) {
    if (!gpuLyrics()) return;
    const f = this.frameAt(t, {}, s);
    if (!f) return;
    const font = require_lyrics().lyricBake(f).font,
      pxK = this.canvas.height / s.plan.H,
      all: [string, number][] = [];
    for (const st of s.plan.camera.stops) {
      if (st.t > t + FIELDS_AHEAD || st.sungEnd < t - 1) continue;
      for (const S of st.words) {
        const G = EM * S.s * st.z * pxK;
        for (const u of S.units) all.push([u.c, G], [u.c, G * SDF_REACH]);
      }
    }
    if (!all.length) return;
    const step = prewarmSdf(font, all);
    while (step(FIELDS_SLICE_MS) !== false && performance.now() < until) await nextTask(signal);
  }

  /** A session that will not be shown after all (one made ahead and dropped): what it made goes with it. */
  discard(s: Session) {
    this.retireWorld(s.plan);
  }

  /** The debug log's header: this song, its style, its analysis in short, the canvas and the render settings. */
  private debugSetup(s: Session) {
    const a = s.map.a;
    Object.assign(DEBUG.setup, {
      song: s.spec.song?.title,
      style: {
        look: s.style.preset,
        from: s.style.from,
        motion: s.style.motion,
        cut: s.style.cut,
        ltype: s.style.ltype,
        bg: s.style.bgStyle,
      },
      render: { ...this.render },
      canvas: [this.canvas.width, this.canvas.height],
      dpr: typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1,
      analysis: {
        source: a.source,
        bpm: a.tempo?.bpm,
        beats: a.beats?.length,
        events: a.events?.length,
        rate: a.rate,
        accents: !!a.accents,
        repairs: s.map.repairs,
      },
      planWarnings: s.plan.camera.warnings || [],
      words: s.plan.words.length,
      lines: s.plan.lines.length,
      passages: s.plan.passages.map((p) => +p.t.toFixed(2)),
    });
  }
  /* ---------- the frame ---------- */
  frameAt(t: number, opts: { offline?: boolean; px?: number } = {}, sess?: Session): RenderFrame | null {
    const s = sess || this.session;
    if (!s) return null;
    const plan = s.plan,
      motion = RM ? 0.25 : 1;
    let cf = layoutOf(s.style) === 'own' ? worldFrame(plan, s.sig, t) : cameraAt(plan, s.sig, t, motion);
    // (a value that is not a number anywhere in the frame's camera, motion or rhythm sample: drawn with the last good
    // frame's instead — a canvas silently ignores what is drawn with a NaN in it, the picture stuck or black — and noted)
    const bad = nonFinite(cf);
    if (bad) {
      this.badFrames++;
      // (the first frame of a run that is not a number: everything about how the camera was read, for the log)
      if (!this.lastBad && !sess) {
        try {
          const d = {
            ...pathDiag(plan.camera, t),
            settle: settleAt(plan, t),
            base: basePose(plan.camera, t),
            cam: cf.cam,
            cont: cf.cont,
            fx: cf.fx,
            hand: cf.hand,
            idle: cf.idle,
            calm: cf.calm,
            trans: cf.trans,
            hold: cf.hold,
            fields: bad,
            passages: plan.passages.map((p) => ({ t: p.t, inn: p.inn, out: p.out })),
          };
          console.warn('[frame] NaN diagnosis', JSON.stringify(d));
          DEBUG.event('NAN DIAGNOSIS', d);
        } catch (e) {
          DEBUG.event('NAN DIAGNOSIS failed', String(e));
        }
      }
      if (this.badFrames === 1 || DEBUG.on) {
        console.warn('[frame] not a number at', t.toFixed(3), bad);
        DEBUG.event('NON-FINITE frame values', { t: +t.toFixed(3), fields: bad });
      }
      cf = this.goodCf ? { ...this.goodCf, rs: { ...this.goodCf.rs } } : sanitize(cf);
      this.lastBad = bad;
    } else if (!sess && !opts.offline) {
      this.goodCf = cf;
      this.lastBad = '';
    }
    const live = !opts.offline && !sess && this.playing && !s.analysis ? this.transport?.liveAnalysis?.() : null;
    const rs = live ? { ...cf.rs, level: live.level, loud: live.level, sounding: live.level } : cf.rs,
      M = s.style.m;
    const mvEnd = this.mv.k > 0 ? this.mv.endK(t, s.audioStart) : 1; // (an MV shorter than the song: fading out at its end, the song then as it is without one)
    const p = this.handoff.p,
      scene = opts.offline ? 1 : this.handoff.scene;
    return {
      plan,
      style: s.style,
      pal: s.pal,
      ambient: s.ambient,
      t,
      dt: 0,
      W: plan.W,
      H: plan.H,
      px: opts.px ?? this.canvas.height / plan.H,
      cam: cf,
      rs,
      spectrum: live?.spectrum,
      media: {
        cover: s.cover,
        coverKey: s.coverKey,
        video: s.style.bgStyle === 'video' ? this.video.drawable() : null,
        mv:
          this.mv.k > 0 && mvEnd > 0
            ? { ...(this.mv.drawable() || { frame: null, w: 16, h: 9 }), k: this.mv.k * mvEnd }
            : null,
        mvLook: this.mvLook,
      },
      view: { effect: opts.offline ? 1 : this.view === 'effect' || p > 0 ? scene : 0 },
      motion,
      offline: !!opts.offline,
      playing: opts.offline ? true : this.playing,
      labels: this.labels,
      npBg: this.pageBackdrop,
      I: clamp(0.35 + 0.65 * rs.level),
      P: rs.pulse * clamp(M.pulse, 0, 2) * cf.calm * (1 - rs.still),
      ink: s.pal.text,
      coverOwner: opts.offline ? 'backdrop' : this.handoff.coverOwner,
      vinylOut: opts.offline ? 1 : this.handoff.vinyl,
      wordAlpha: opts.offline ? undefined : (i: number, k: number) => this.handoff.wordAlpha(i, k),
    } as RenderFrame;
  }
  /** The song time a frame is drawn at, paced by the frames' own timestamps — the moments the display shows them —
   *  and drawn towards the time heard a little each frame. The time heard is read part way through a frame (0.5-3.4 ms
   *  in, varying) off an output clock renewed in steps, so frame to frame it stepped 0.3-8 ms where the frames were
   *  4.2 ms apart (measured 2026-12-12, 240 Hz): whatever the camera moved trembled with it — the listener's drift and
   *  jitter of the effect lyrics in a camera move. A difference past PACE_JUMP_S (a seek, a stall, a new song) is taken
   *  at once; paused, or not yet paced, the time heard is the time. */
  private paced(heard: number, now: number, playing: boolean, s: Session | null): number {
    const p = this.pace;
    const was = p.s === s && p.playing && playing && now > p.at;
    const pred = this.t + (now - p.at) / 1000;
    let t = heard;
    if (was) {
      const err = heard - pred;
      if (Math.abs(err) <= PACE_JUMP_S) t = Math.max(this.t, pred + err * PACE_PULL);
    }
    Object.assign(p, { s, at: now, playing });
    return t;
  }
  private readonly pace: { s: Session | null; at: number; playing: boolean } = { s: null, at: 0, playing: false };
  private frame(now: number) {
    const t0 = performance.now(),
      s = this.session;
    if (this.transport) {
      const outro = s && this.outroAt !== null ? Math.max(0, (now - this.outroAt) / 1000) : 0;
      const heard = Math.max(0, Math.min(s?.dur ?? Infinity, this.fileTime() + outro));
      const playing = this.transport.playing();
      const t = this.paced(heard, now, playing, s);
      if (t !== this.t || this.playing !== playing) this.dirty = true;
      this.t = t;
      this.playing = playing;
    }
    if (this.prevRaf) {
      this.ivs.push(now - this.prevRaf);
      if (this.ivs.length >= 60) {
        const q = [...this.ivs].sort((a, b) => a - b);
        this.ivMed = q[30];
        if (q[30] >= 4) this.refresh = Math.min(this.refresh, q[30]);
        this.ivs.length = 0;
      }
    }
    this.prevRaf = now;
    // (a long wait since the last frame — work outside the frames held them up — is noted with what changed meanwhile)
    if (s && this.playing && this.view !== 'hidden' && this.mark.t0 && t0 - this.mark.t0 > 250)
      this.stall(t0 - this.mark.t0, 'between', s);
    if (!s) {
      if ((this.dirty || this.fadeOut || this.carry) && this.view !== 'hidden') {
        this.dirty = false;
        this.g.setTransform(1, 0, 0, 1, 0, 0);
        this.g.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.drawHeld(now);
      }
      this.pictureIs(!!this.carry || (!!this.fadeOut && this.fadeOut.t0 === null));
      if (this.transport)
        this.emit('tick', { t: this.t, dur: 0, musicEnd: 0, playing: this.playing, rs: null, session: null });
      return;
    }
    if (s.needsFlush) {
      // (every frame asks while a rebuild runs, and is given the same rebuild: its end is told once, not once a frame)
      const run = s.flush();
      if (run !== this.flushHeard) {
        this.flushHeard = run;
        run
          .then(() => {
            this.dirty = true;
            this.emit('change', undefined);
          })
          .catch((e) => console.warn(e));
      }
    }
    if (!this.transport && this.playing && !this.scrub) {
      this.t = this.clock.now(s.audioStart);
      if (!this.musicEndFired && this.t >= s.musicEnd) {
        this.musicEndFired = true;
        this.emit('musicend', s);
      }
      if (this.t >= s.dur) {
        if (this.loop) {
          this.seek(0);
        } else {
          this.t = s.dur;
          this.playing = false;
          this.stopAudio();
          this.clock.hold(this.t);
          if (!this.endedFired) {
            this.endedFired = true;
            this.emit('ended', s);
          }
          this.emit('change', undefined);
        }
      }
      this.gain();
      this.dirty = true;
    }
    const vis = this.view !== 'hidden';
    this.video.sync(this.t, this.playing, s.audioStart, vis && s.style.bgStyle === 'video');
    this.mv.sync(this.t, this.playing, s.audioStart, vis && (this.mv.on || this.mv.k > 0));
    if (this.mv.tick()) this.dirty = true;
    if (this.handoff.tick()) this.dirty = true;
    if (this.playing && this.mv.k > 0) this.dirty = true;
    if (this.fadeOut || this.carry || ENGINE_WAIT.on) this.dirty = true;
    if (this.view === 'ambient') this.dirty = true; // the ambient field is alive even while paused
    const fps = this.docked
      ? Math.min(DOCKED_FPS, this.render.fps > 0 ? this.render.fps : DOCKED_FPS)
      : this.render.fps;
    const due = frameDue(now, this.lastDraw, fps, this.refresh);
    let drew = false;
    if (vis && this.dirty && due && !this.covered) {
      this.dirty = false;
      this.lastDraw = now;
      drew = true;
      try {
        this.pictureIs(this.draw(s));
      } catch (e) {
        console.warn(e);
        DEBUG.event('draw threw', String((e as Error)?.stack || e));
      }
    }
    // (the debug log looks at the canvas from the frame loop itself — drawn this frame or not — and notes how many frames
    // were drawn: a picture that stops changing while nothing is drawn is a different fault from one drawn but not shown)
    // (a plan put in place — a song, a replan, the full analysis arriving — and what came out wrong in it)
    if (s.plan !== this.loggedPlan) {
      this.loggedPlan = s.plan;
      for (const w of s.plan.camera.warnings || []) {
        console.warn('[plan]', w);
        DEBUG.event('PLAN WARNING', w);
      }
    }
    if (DEBUG.on) {
      DEBUG.t = this.t;
      DEBUG.heartbeat(drew, this.playing, this.view, this.t, this.dirty);
      DEBUG.probe(this.canvas, this.playing, this.view, this.t);
    }
    if (s.staged) this.trySwap(s);
    if (!s.needsFlush && (!this.bake || this.bake.plan !== s.plan)) this.startBake(s);
    const f = this.playing ? this.frameRs(s) : null;
    this.emit('tick', { t: this.t, dur: s.dur, musicEnd: s.musicEnd, playing: this.playing, rs: f, session: s });
    // adapt the resolution while playing (never below one CSS pixel), restore it when paused
    // (never in a blur transition, nor just before or after one: a change of resolution re-samples the whole picture and
    // the blur's own working size with it, which read as a twitch as the blur cleared; the transition's own heavier frames
    // are not counted either, so they cannot force a change just after it)
    const inPass = s.plan.passages.some((P) => this.t > P.t - P.inn - 0.5 && this.t < P.t + P.out + 0.5);
    if (vis && this.render.scale === 'auto' && !inPass) {
      const d = performance.now() - t0;
      // (the frames drawn only: under a cap the frames in between cost nothing and would halve the average)
      if (drew) this.ema = this.ema ? this.ema * 0.9 + d * 0.1 : d;
      if (!this.playing && this.pscale < 1) {
        this.pscale = 1;
        this.applyScale();
        this.dirty = true;
      }
      // (a change of resolution makes every glyph of the picture anew at the new size — in one frame, it was a stall of a
      // second with the canvas cleared: the new size's glyphs are made ahead in idle time, then it is switched in one
      // frame; and after a switch the resolution rests for a while, so it never goes up and down)
      // (never below one CSS pixel for the page's own slowness; the graphics card falling behind may take it to 0.7 —
      // a big window at 100 % has no finer pixels to give up)
      else if (
        this.playing &&
        (this.ema > 22 || this.gpuBehind()) &&
        this.pscale > this.floorScale() + 1e-3 &&
        now - this.scaleAt > 6000
      )
        this.toScale(s, Math.max(this.floorScale(), this.pscale - 0.25));
      else if (
        this.playing &&
        this.ema < 9 &&
        this.ivMed <= this.refresh * 1.05 &&
        this.pscale < 1 &&
        now - this.scaleAt > 12000
      ) {
        if (++this.fast > 240) {
          this.fast = 0;
          this.toScale(s, Math.min(1, this.pscale + 0.25));
        }
      } else this.fast = 0;
    }
    // before each blur transition, whatever the frame's spare time: the picture after the cut is drawn once ahead into a
    // tiny canvas (its words' glyphs made then, not in the frame where the blur clears and they first show)
    if (vis && this.view === 'effect' && this.playing && layoutOf(s.style) === 'director')
      for (const P of s.plan.passages) {
        if (this.t < P.t - P.inn - 0.8 || this.t > P.t - P.inn || this.warmedPass.has(P)) continue;
        // (a few ms a frame until all of it is made: never one long frame of new glyphs)
        try {
          if (
            withMakeBudget(6, () => {
              this.lookAhead(s, P.t + 0.02);
              this.lookAhead(s, P.t + P.out);
            })
          )
            this.warmedPass.add(P);
        } catch {
          this.warmedPass.add(P);
        }
        break;
      }
    // look ahead: draw a moment ahead into a tiny canvas (fills the glyph caches), in turn half a second, one and one and
    // a half seconds on — a line's words come in over a while, at sizes that change as they do. Every frame that has any
    // time left, with less of it on a busy one: only on frames under 9 ms, a busy machine never looked ahead, and each new
    // line made all its glyphs in the frame it came in (the hitch as lines appear)
    if (vis && this.view === 'effect' && this.render.prerender && this.playing && layoutOf(s.style) === 'director') {
      const used = performance.now() - t0;
      if (used < 14)
        try {
          this.aheadK = (this.aheadK + 1) % AHEAD.length;
          withMakeBudget(used < 9 ? 4 : 2, () => this.lookAhead(s, this.t + AHEAD[this.aheadK]));
        } catch {
          /* ignore */
        }
    }
    {
      const d = performance.now() - t0;
      if (d > 150 && this.playing && vis) this.stall(d, 'frame', s);
    }
    this.mark = { t0: performance.now(), miss: GLYPHS.miss, ver: s.version, resized: false, uploads: 0 };
    this.emit('frame', now);
  }
  /** the session's rebuild whose end this engine waits on (Session.flush) */
  private flushHeard: Promise<void> | null = null;
  private warmedPass = new WeakSet<object>();
  private aheadK = 0;
  /** the last frame whose numbers were all numbers (stood in for one that is not), how many were not, the last one's fields */
  private goodCf: CamFrame | null = null;
  badFrames = 0;
  private lastBad = '';
  private loggedPlan: unknown = null;
  private rsCache: { t: number; v: RhythmSample } | null = null;
  private frameRs(s: Session) {
    if (this.rsCache && this.rsCache.t === this.t) return this.rsCache.v;
    const v = s.sig.sample(this.t);
    this.rsCache = { t: this.t, v };
    return v;
  }
  /** album play: the backdrop's pose the song before ended on, eased away from over BD_CARRY seconds (renderer.ts) */
  private lastBd: BackdropPose | null = null;
  private bdCarry: (BackdropPose & { at: number }) | null = null;
  /** Draws the session's frame; whether it is a picture (false: no frame, or the style still loading what it draws). */
  private draw(s: Session): boolean {
    // (a style still loading says so as it draws, every frame: a frame of any other style is never waiting)
    ENGINE_WAIT.on = false;
    const f = this.frameAt(this.t);
    if (!f) return false;
    if (this.drawnPlan !== f.plan) {
      this.retireWorld(this.drawnPlan ?? undefined);
      this.drawnPlan = f.plan;
    }
    const g = this.g,
      cw = this.canvas.width,
      ch = this.canvas.height;
    if (this.bdCarry) {
      const u = (performance.now() - this.bdCarry.at) / 1000 / BD_CARRY;
      if (u >= 1) this.bdCarry = null;
      else {
        f.bdFrom = { ...this.bdCarry, k: 1 - sstep(u) };
        this.dirty = true;
      }
    }
    const N = !this.playing ? ssFactor(s.style.aa, cw, ch) : 1,
      target = N > 1 ? this.ssCanvas(cw * N, ch * N) : null,
      tg = target ? target.getContext('2d')! : g;
    tg.setTransform(1, 0, 0, 1, 0, 0);
    tg.globalAlpha = 1;
    tg.globalCompositeOperation = 'source-over';
    f.px = (ch * N) / s.plan.H;
    const t0 = this.render.stats ? performance.now() : 0,
      t1 = DEBUG.on ? performance.now() : 0;
    drawFrame(tg, f, {
      sig: s.sig,
      captions: true,
      capSubs: this.render.capSubs !== false,
      capReads: this.render.capReads !== false,
      capOrig: this.render.capOrig !== false,
      shown: this.shownPart(),
      under: (gg, ff) => this.handoff.drawCover(gg, ff),
      overlay: (gg, ff) => this.handoff.draw(gg, ff),
    });
    this.lastBd = f.bdOut || null;
    if (this.render.stats) {
      const P = this.perf,
        now = performance.now(),
        k = 0.1,
        dt = this.lastFrameAt ? now - this.lastFrameAt : 0;
      this.lastFrameAt = now;
      // (smoothed; each starts at its first reading)
      P.drawMs = P.drawMs ? P.drawMs + (now - t0 - P.drawMs) * k : now - t0;
      if (dt > 0 && dt < 1000) {
        P.frameMs = P.frameMs ? P.frameMs + (dt - P.frameMs) * k : dt;
        P.fps = 1000 / Math.max(1, P.frameMs);
      }
      for (const [n, v] of Object.entries(PROFILE.ms)) P.layers[n] = (P.layers[n] ?? v) + (v - (P.layers[n] ?? v)) * k;
      P.w = cw;
      P.h = ch;
    }
    if (target) ssDown(target, this.canvas, N);
    if (DEBUG.on) {
      const c = f.cam.cam,
        x = f.cam.fx,
        r = f.rs;
      DEBUG.t = this.t;
      DEBUG.frame({
        w: Math.round(performance.now()),
        t: r3(this.t),
        v: this.view,
        ms: r3(performance.now() - t1),
        cw,
        ch,
        px: r3(f.px),
        cam: [c.x, c.y, c.z, c.r, c.d, c.yaw, c.pitch].map(r3),
        fx: [x.x, x.y, x.r, x.z].map(r3),
        rs: [r.level, r.loud, r.pulse, r.cone, r.coneRoll, r.sounding, r.bt].map(r3),
        gpu: [GPU_STATS.on ? 1 : 0, GPU_STATS.quads, GPU_STATS.uploads, GPU_STATS.draws ?? 0],
        ...(this.lastBad ? { bad: this.lastBad } : {}),
      });
    }
    if (this.carry) {
      const now = performance.now();
      const fading = (now - (this.carry.fadeAt ?? now)) / 1000;
      if (fading >= CARRY || this.carry.s.needsFlush) {
        const plan = this.carry.s.plan;
        this.carry = null;
        this.retireWorld(plan);
      } else this.drawCarry(this.carry, (now - this.carry.at) / 1000, fading);
    }
    // (a newer rhythm put in place without a blur to hide it: the picture as it was fades out over the new one)
    if (this.swapFade) {
      const u = (performance.now() - this.swapFade.at) / 1000 / this.swapFade.len;
      if (u >= 1) {
        const plan = this.swapFade.s.plan;
        this.swapFade = null;
        this.retireWorld(plan);
      } else this.drawSwapFade(this.swapFade.s, u);
    }
    if (this.fadeOut) {
      const u = clamp((performance.now() - (this.fadeOut.t0 ?? performance.now())) / 900);
      if (u >= 1) this.fadeOut = null;
      else {
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = (1 - u) ** 1.5;
        g.filter = `blur(${(u * 18 * this.dpr).toFixed(1)}px)`;
        g.drawImage(this.fadeOut.cv, 0, 0, cw, ch);
        g.filter = 'none';
        g.restore();
      }
    }
    // (a style still loading draws nothing of its own: the picture is only what the song before left, while it lasts)
    return !ENGINE_WAIT.on || !!this.fadeOut || !!this.carry;
  }
  /** The song before, over the new one: its whole picture for the first second (dissolving), then its words alone. */
  private swapFade: { s: Session; at: number; len: number } | null = null;
  private drawSwapFade(before: Session, u: number) {
    const f = this.frameAt(this.t, {}, before);
    if (!f) return;
    const g = this.g,
      cw = this.canvas.width,
      ch = this.canvas.height;
    f.px = ch / before.plan.H;
    if (!this.carryCv || this.carryCv.width !== cw || this.carryCv.height !== ch)
      this.carryCv = makeCanvas(cw, ch) as HTMLCanvasElement;
    const cg = this.carryCv.getContext('2d')!;
    cg.setTransform(1, 0, 0, 1, 0, 0);
    cg.globalAlpha = 1;
    cg.clearRect(0, 0, cw, ch);
    drawFrame(cg, f, { sig: before.sig });
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1 - sstep(u);
    g.drawImage(this.carryCv, 0, 0);
    g.restore();
    this.dirty = true;
  }
  /** Put a session's staged rhythm in place at the moment it shows least: at once where the effect lyrics are not on
   *  screen; playing, at the peak of the next blur transition (the picture before, all blur by then, dissolving quickly
   *  into the new one) — however far off, as long as the scene already follows a reading (the opening's, carried on: the
   *  beat is there meanwhile; 4.0.0-alpha.7 waited at most 8 s, then crossfaded in plain view); with no reading yet, or no
   *  transition left in the song, now, the picture before fading out over the new one. */
  private trySwap(s: Session) {
    if (!s.staged || s.needsFlush) return;
    const t = this.t,
      live = this.view === 'effect' && this.playing,
      { swap } = worldOf(s.style).caps;
    if (live && swap === 'passage') {
      const P = s.plan.passages.find((P) => P.t >= t - 0.03);
      if (P && (s.analysis || P.t - t < 8)) {
        if (Math.abs(t - P.t) > 0.04) return;
        this.swapNow(s, SWAP_UNDER);
        return;
      }
    }
    if (live && swap === 'line') {
      // (a world that lays out its own words: a reading that leaves them as they were changes only what moves with the
      // beat, and goes in at once; one that changes them — the lines phrased anew on the voice — as the next line begins)
      if (drawsSame(s.plan, s.staged.plan, s.style)) {
        this.swapNow(s, 0);
        return;
      }
      const L = s.plan.doc.lines.find((L) => L.t >= t - 0.03);
      if (L && (s.analysis || L.t - t < 8)) {
        if (Math.abs(t - L.t) > 0.04) return;
        this.swapNow(s, SWAP_FADE);
        return;
      }
    }
    this.swapNow(s, this.view === 'effect' ? SWAP_FADE : 0);
  }
  private swapNow(s: Session, len: number) {
    const before = s.takeStaged();
    if (!before) return;
    const previous = this.swapFade?.s.plan;
    const continued = retainWorld(before.plan, s.plan, s.style);
    this.swapFade = len > 0 && !continued ? { s: before, at: performance.now(), len } : null;
    this.retireWorld(previous);
    this.retireWorld(before.plan);
    this.dirty = true;
    this.emit('change', undefined);
  }
  /** While the next song's scene is being built: the song before as it was (its picture, or in album play the song itself
   *  running on), so the screen is never left empty between two songs. Held at most HOLD_MAX seconds. */
  private drawHeld(now: number) {
    const fo = this.fadeOut,
      c = this.carry;
    if (fo && fo.t0 === null && now - fo.held > HOLD_MAX * 1000) fo.t0 = now;
    if (c && c.fadeAt === null && now - c.held > HOLD_MAX * 1000) c.fadeAt = now;
    if (c) {
      const fading = (now - (c.fadeAt ?? now)) / 1000;
      if (fading >= CARRY) {
        const plan = c.s.plan;
        this.carry = null;
        this.retireWorld(plan);
      } else {
        // its own picture, whole, until the fade begins
        this.drawCarry(c, (now - c.at) / 1000, fading, true);
      }
    }
    if (fo) {
      const u = clamp((now - (fo.t0 ?? now)) / 900);
      if (u >= 1) this.fadeOut = null;
      else {
        const g = this.g;
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = (1 - u) ** 1.5;
        if (u > 0) g.filter = `blur(${(u * 18 * this.dpr).toFixed(1)}px)`;
        g.drawImage(fo.cv, 0, 0, this.canvas.width, this.canvas.height);
        g.filter = 'none';
        g.restore();
      }
    }
  }
  private drawCarry(c: { s: Session; t0: number }, el: number, fading = el, whole = false) {
    const f = this.frameAt(c.t0 + el, {}, c.s);
    if (!f) return;
    const g = this.g,
      cw = this.canvas.width,
      ch = this.canvas.height,
      u = clamp(fading / 1.0);
    f.px = ch / c.s.plan.H;
    if (u < 1) {
      if (!this.carryCv || this.carryCv.width !== cw || this.carryCv.height !== ch)
        this.carryCv = makeCanvas(cw, ch) as HTMLCanvasElement;
      const cg = this.carryCv.getContext('2d')!;
      cg.setTransform(1, 0, 0, 1, 0, 0);
      cg.globalAlpha = 1;
      cg.clearRect(0, 0, cw, ch);
      drawFrame(cg, f, { sig: c.s.sig });
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = (1 - u) ** 1.3;
      g.drawImage(this.carryCv, 0, 0);
      g.restore();
    }
    // (held whole: no separate words over its own picture)
    if (whole && u === 0) return;
    const L = 1 - sstep(clamp((fading - 0.6) / (CARRY - 0.6))),
      k = L * (1 - (1 - u) ** 1.3);
    if (k < 0.01) return;
    const { visibleWords, paintLyrics } = require_lyrics();
    f.view = { effect: k };
    f.vis = visibleWords(f, false);
    paintLyrics(g, f, f.vis, [{ ink: f.pal.text, split: 0 }]);
  }
  private ss: HTMLCanvasElement | null = null;
  private ssCanvas(w: number, h: number) {
    if (!this.ss) this.ss = makeCanvas(w, h) as HTMLCanvasElement;
    if (this.ss.width !== w || this.ss.height !== h) {
      this.ss.width = w;
      this.ss.height = h;
    }
    return this.ss;
  }
  private warm: CanvasRenderingContext2D | null = null;
  /* ---------- baking ahead ----------
     Once a song is planned, idle time is spent making what it will need before it is needed: the glyph ladder of every
     character in its lyrics (in the colours the lyric pass blurs), then one full frame drawn off screen at each moment
     that first uses something costly — each transition's blur, each glyph contour, the start of the words, and a frame
     half-way through the hand-over (its layer, the cover's layers) — so no transition is slow the first time it plays. */
  private bake: {
    plan: unknown;
    /** each a slice of work: true while it has more, 'wait' while what it handed over is not back yet, false when done */
    steps: (() => boolean | 'wait')[];
    i: number;
    heavy: boolean[];
    /** steps whose work is done off the page (a slice only hands it over): taken in any idle moment with a little room */
    light: Set<number>;
    since: number;
  } | null = null;
  private probeCv: HTMLCanvasElement | null = null;
  private startBake(s: Session) {
    const f0 = this.frameAt(0);
    if (!f0) return;
    const plan = s.plan,
      { lyricBake } = require_lyrics(),
      spec = lyricBake(f0);
    const glyphs = prewarmGlyphs(spec.font, spec.cols, spec.chars, [1, 2, 3, 4, 5], spec.grad),
      steps: (() => boolean | 'wait')[] = [],
      heavy: boolean[] = [],
      light = new Set<number>();
    const pxK = this.canvas.height / plan.H,
      gpu = gpuLyrics();
    // (the lyric layer's GPU context and program, made once a run: in a quiet moment now, not in the effect lyrics'
    // first frame, where the context's making was 137 ms and the program's 230 — the program compiled off the page)
    if (gpu) idle(() => void warmGpuQuads(), false);
    // (on the GPU lyric layer the words are drawn from distance fields: those first, as they are made off the page —
    // only their masks are drawn here. Last in line, behind the blur levels, they were not ready when the effect lyrics
    // came up a few seconds into a song, and the first frames made them on the page: half a second, 4.0.0)
    if (gpu) {
      const all: [string, number][] = [];
      for (const st of plan.camera.stops)
        for (const S of st.words) {
          const G = EM * S.s * st.z * pxK;
          // (and at a little over its size: the words come in and swell larger than their framing says — the entry and
          // the emphasis — and a field of the next tier up was made on the page in the frames that showed it, 4.0.0)
          for (const u of S.units) all.push([u.c, G], [u.c, G * SDF_REACH]);
        }
      if (all.length) {
        const sdf = prewarmSdf(spec.font, all);
        light.add(steps.length);
        steps.push(() => sdf(this.bakeSlice()));
        heavy.push(false);
      }
    }
    steps.push(() => glyphs(3));
    heavy.push(false);
    // the glyph panes (the large frosted character): each made once, ahead, never in the frame its slot comes in
    {
      const panes = require_glyph().glyphPaneWarm(f0);
      steps.push(() => panes());
      heavy.push(false);
    }
    // the large levels only for the glyphs the camera will frame large (the plan knows each framing's closeness)
    const big = new Set<string>();
    for (const st of plan.camera.stops)
      for (const S of st.words) if (EM * S.s * st.z * pxK > 150) for (const u of S.units) big.add(u.c);
    if (big.size) {
      const large = prewarmGlyphs(spec.font, [], [...big], [0, 1], spec.grad);
      steps.push(() => large(3));
      heavy.push(false);
    }
    // and the sharp bitmaps they are drawn from at those sizes (the face, its edge, an unsung character's outline): a
    // close-up otherwise made them in the frames that first showed them
    {
      const seen = new Set<string>(),
        items: [string, number][] = [];
      for (const st of plan.camera.stops)
        for (const S of st.words) {
          const G = EM * S.s * st.z * pxK;
          if (G < 150) continue;
          for (const u of S.units)
            for (const g of [G, G * 1.12]) {
              const k = u.c + '|' + Math.round(Math.log2(g) * 4);
              if (!seen.has(k)) {
                seen.add(k);
                items.push([u.c, g]);
              }
            }
        }
      // (on the GPU lyric layer a sharp glyph under SDF_MAX is drawn from its distance field — one per character, whatever
      // its size and paint: those are made instead; the bitmaps only for the closest close-ups)
      // (every character of the song at the sizes it is seen, the small ones too, is a field on the GPU: made first,
      // above)
      const bigItems = gpu ? items.filter(([, G]) => G >= SDF_MAX) : items;
      if (bigItems.length) {
        const sharp = prewarmSharp(spec.font, bigItems.slice(0, 600), [
          spec.grad,
          spec.edge,
          { stroke: spec.ink, w: 2.4 },
        ]);
        steps.push(() => sharp(this.bakeSlice()));
        heavy.push(false);
      }
      // (the emphasised words' own fill, at the same sizes)
      const em = new Set(spec.emph.chars),
        emItems = items.filter(([c]) => em.has(c));
      const emBig = gpu ? emItems.filter(([, G]) => G >= SDF_MAX) : emItems;
      if (emBig.length) {
        const sharpE = prewarmSharp(spec.font, emBig.slice(0, 200), [spec.emph.grad]);
        steps.push(() => sharpE(this.bakeSlice()));
        heavy.push(false);
      }
    }
    // the emphasised words' blur levels in the flash's colour
    if (spec.emph.chars.length) {
      const emG = prewarmGlyphs(spec.font, [], spec.emph.chars, [1, 2, 3, 4, 5], spec.emph.grad);
      steps.push(() => emG(this.bakeSlice()));
      heavy.push(false);
    }
    // (the first transition at several depths of its blur: each depth works at its own size)
    const first = plan.words[0]?.show ?? 0,
      p0 = plan.passages[0],
      ramp = p0 ? [0.2, 0.4, 0.6, 0.8].map((u) => p0.t - p0.inn * (1 - u)) : [];
    const times = [
      first + 0.3,
      ...ramp,
      ...plan.passages.map((p) => p.t),
      ...plan.cues.glyphSlots.map((g) => g.t + 0.6),
      // (and the first shatter at a few moments of it: the cracks, the pieces breaking out, flying — its first frames were
      // the slow ones; once drawn, every later shatter is as quick as any frame)
      ...plan.cues.glass.slice(0, 1).flatMap((g) => [g.t + 0.04, g.t + 0.15, g.t + 0.4, g.t + 0.9]),
    ];
    for (const T of [...new Set(times.map((x) => Math.round(x * 10) / 10))].filter((x) => x >= 0 && x < plan.dur)) {
      steps.push(() => {
        this.probe(s, T, false);
        return false;
      });
      heavy.push(true);
    }
    steps.push(() => {
      this.probe(s, first + 0.3, true);
      return false;
    });
    heavy.push(true);
    this.bake = { plan, steps, i: 0, heavy, light, since: performance.now() };
    idle(this.runBake, this.view === 'effect');
  }
  /* The bake is for the effect lyrics' first moments. While they are not on screen (the library, the playing page) it is
     done only in idle time with room to spare, never forced: done there as it was, three glyphs or a whole probe frame
     in a frame that had no time to spare, it was the stutter of a song change in the library (32 forced slices, up to
     38 ms each, in the half second after it). Once the effect lyrics are up it is urgent again, as it was. */
  private bakeSlice() {
    return this.view === 'effect' && performance.now() >= this.bakeQuietUntil ? 3 : 1;
  }
  private runBake = (dl?: { timeRemaining(): number }) => {
    const b = this.bake,
      s = this.session;
    if (!b || !s || b.plan !== s.plan) return;
    const t0 = performance.now(),
      budget = () => (dl ? dl.timeRemaining() : (this.playing ? 3 : 8) - (performance.now() - t0));
    // a full frame only when there is room for one — room as long as a frame of this song takes here, not a 60 Hz frame:
    // at 144 or 240 Hz the time between frames is never 16 ms, and the bake waited for it for ever (so the first blur and
    // the first shatter were made in the frames that showed them, as if never baked); and one left waiting over a second
    // and a half runs anyway, between two frames
    const shown = this.view === 'effect' && performance.now() >= this.bakeQuietUntil,
      room = Math.min(16, Math.max(3, this.ema * 1.5)),
      overdue = shown && performance.now() - b.since > 1500;
    let n = 0;
    while (b.i < b.steps.length) {
      // (a whole probe frame is never forced on a still picture — the workshop as it opens, the effect lyrics paused —:
      // nothing there moves into a transition until it plays, and forced there, each was a 130-300 ms task as the
      // workshop came up, 4.0.0. They wait for the music, then go as below)
      if (b.heavy[b.i] && shown && !this.playing) break;
      if (b.heavy[b.i] && budget() < room && !overdue) break;
      // (one small slice at least, each call, while the effect lyrics are up; off screen, only with room for one: a
      // glyph's distance field takes a few ms, and one made in the last millisecond of an idle moment ran into the frame)
      // (a step whose work is done off the page needs only a millisecond: at 144 Hz and more an idle moment of three
      // seldom comes while the playing page moves, and none of the bake was done before the effect lyrics came up)
      const need = b.light.has(b.i) ? 1 : 3;
      if (!b.heavy[b.i] && (shown ? budget() < 1 && n : budget() < need)) break;
      const h = b.heavy[b.i];
      n++;
      try {
        const more = b.steps[b.i]();
        if (more === 'wait') break;
        if (!more) b.i++;
      } catch (e) {
        console.warn(e);
        b.i++;
      }
      if (h) {
        b.since = performance.now();
        break;
      }
    }
    if (b.i < b.steps.length) idle(this.runBake, shown);
    else this.probeCv = null;
  };
  private probe(s: Session, t: number, mid: boolean) {
    const f = this.frameAt(t, {}, s);
    if (!f) return;
    const W = this.canvas.width,
      H = this.canvas.height;
    if (W < 4 || H < 4) return;
    if (!this.probeCv || this.probeCv.width !== W || this.probeCv.height !== H) {
      this.probeCv = makeCanvas(W, H) as HTMLCanvasElement;
    }
    const g = this.probeCv.getContext('2d')!;
    f.px = H / s.plan.H;
    if (mid) {
      f.view = { effect: 0.5 };
      f.coverOwner = 'backdrop';
    } else f.view = { effect: 1 };
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    drawFrame(g, f, { sig: s.sig });
  }
  private lookAhead(s: Session, t: number, px?: number) {
    if (t >= s.dur || layoutOf(s.style) === 'own') return;
    if (!this.warm) this.warm = (makeCanvas(2, 2) as HTMLCanvasElement).getContext('2d')!;
    const f = this.frameAt(t);
    if (!f) return;
    f.px = px ?? this.canvas.height / s.plan.H;
    const { visibleWords, paintLyrics } = require_lyrics();
    f.vis = visibleWords(f, !!f.plan.titles.end);
    this.warm.setTransform(f.px, 0, 0, f.px, 0, 0);
    paintLyrics(this.warm, f, f.vis, [{ ink: f.pal.text, split: 0 }], true);
  }
}
import * as handoffMod from './handoff';
import * as lyricsMod from '../render/lyrics';
const require_handoff = () => handoffMod;
const require_lyrics = () => lyricsMod;
import * as glyphMod from '../render/effects/glyph';
const require_glyph = () => glyphMod;

/** The names of the frame's numbers that are not numbers (empty string: none). */
function nonFinite(cf: CamFrame): string {
  const out: string[] = [],
    chk = (pre: string, o: object | undefined) => {
      if (!o) return;
      for (const [k, v] of Object.entries(o)) {
        if (typeof v === 'number' && !Number.isFinite(v)) out.push(pre + k);
        else if (Array.isArray(v))
          v.forEach((x, i) => {
            if (typeof x === 'number' && !Number.isFinite(x)) out.push(`${pre}${k}[${i}]`);
          });
      }
    };
  chk('cam.', cf.cam);
  chk('fx.', cf.fx);
  chk('cont.', cf.cont);
  chk('rs.', cf.rs);
  for (const k of ['rest', 'hold', 'split', 'idle', 'trans', 'ov', 'calm'] as const)
    if (!Number.isFinite(cf[k])) out.push(k);
  if (!Number.isFinite(cf.hand[0]) || !Number.isFinite(cf.hand[1])) out.push('hand');
  return out.join(',');
}
/** A frame with every number that is not one put to rest (1 for a scale, 0 otherwise): for the first frame of a song. */
function sanitize(cf: CamFrame): CamFrame {
  const fix = <T extends object>(o: T, one: string[] = []): T => {
    const r = { ...o } as Record<string, unknown>;
    for (const [k, v] of Object.entries(r))
      if (typeof v === 'number' && !Number.isFinite(v)) r[k] = one.includes(k) ? 1 : 0;
    return r as T;
  };
  const n = (x: number, d = 0) => (Number.isFinite(x) ? x : d);
  return {
    ...cf,
    cam: fix(cf.cam, ['z']),
    cont: fix(cf.cont, ['z']),
    fx: { ...fix(cf.fx, ['z']), sk: undefined },
    rs: fix(cf.rs),
    hand: [n(cf.hand[0]), n(cf.hand[1])],
    rest: n(cf.rest),
    hold: n(cf.hold, 1),
    split: n(cf.split),
    idle: n(cf.idle),
    trans: n(cf.trans),
    ov: n(cf.ov),
    calm: n(cf.calm, 1),
  };
}
