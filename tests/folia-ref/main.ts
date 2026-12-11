// Folia's own visualizer runtimes with real Pixi, driven frame by frame with injected inputs: the reference Cadenza's
// port is measured against. Nothing here is Cadenza's code.
import { motionValue } from 'framer-motion';
import * as PIXI from 'pixi.js';
import { SonnetPixiRuntime } from '../src/components/visualizer/sonnet/createSonnetPixiRuntime';
import { TemperaPixiRuntime } from '../src/components/visualizer/tempera/createTemperaPixiRuntime';
import { compileSonnetProgram } from '../src/components/visualizer/sonnet/sonnetProgram';
import { compileTemperaProgram } from '../src/components/visualizer/tempera/temperaProgram';
import { HanabiPixiRuntime } from '../src/components/visualizer/hanabi/createHanabiPixiRuntime';
import { compileHanabiProgram } from '../src/components/visualizer/hanabi/hanabiProgram';
import { DEFAULT_HANABI_TUNING } from '../src/components/visualizer/hanabi/types';
import { LumierePixiRuntime } from '../src/components/visualizer/lumiere/createLumierePixiRuntime';
import { compileLumiereProgram } from '../src/components/visualizer/lumiere/lumiereProgram';
import { DEFAULT_LUMIERE_TUNING } from '../src/types';
import { DEFAULT_SONNET_TUNING, DEFAULT_TEMPERA_TUNING } from '../src/types';
import * as beatFxLive from '../src/services/beatFx/beatFxLive';
import { createElement, useMemo, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useFumeCanvasStage } from '../src/components/visualizer/fume/useFumeCanvasStage';
import { buildArticleLayout, runLayoutInSlices } from '../src/components/visualizer/fume/fumeArticleLayout';
import { buildFumeBackgroundScene } from '../src/components/visualizer/fume/FumeBackground';
import { resolveArticleOverviewCamera } from '../src/components/visualizer/fume/fumeCamera';
import { createFumeCameraState } from '../src/components/visualizer/fume/fumeCameraStep';
import { resolveFumePassedFadeDuration } from '../src/components/visualizer/fume/fumeTextStyle';
// (utils/appPlaybackHelpers.ts findLatestActiveLineIndex, copied: that module brings in the app's i18n)
const findLatestActiveLineIndex = (lines: any[], t: number) => {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line || t < line.startTime) continue;
    if (t <= (line.renderHints?.renderEndTime ?? line.endTime)) return index;
  }
  return -1;
};
import { getLineRenderEndTime } from '../src/utils/lyrics/renderHints';
import { DEFAULT_FUME_TUNING } from '../src/types';

// Fume's stage runs on its own animation frames and the wall clock (its camera is a spring): here both are the page's
// own, stepped by REF.frame — performance.now() is song time, and the frames queued run when a frame is asked for — so
// a frame is the same frame each time, as Cadenza's export draws it (song time as its clock).
let virtualNow = 0;
let queued: FrameRequestCallback[] = [];
let fumeMode = false;
const realNow = performance.now.bind(performance);
performance.now = () => (fumeMode ? virtualNow : realNow());
const realRaf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (cb) => {
  if (!fumeMode) return realRaf(cb);
  queued.push(cb);
  return queued.length;
};
window.cancelAnimationFrame = () => {};
let fumeRoot: Root | null = null;
let lastFumeT = 0;

/** VisualizerFume's stage as its component runs it: the article laid out, the background scene, the overview shot, the
 *  stage hook drawing it (upstream's own code; its subtitle overlay and loading card are left out on both sides). */
function FumeStage(o: any) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewport = { width: 1280, height: 720 };
  const cameraState = useRef(createFumeCameraState());
  const tuning = DEFAULT_FUME_TUNING;
  const scene = useMemo(() => {
    const article = o.article;
    let last: any = null;
    for (let i = o.lines.length - 1; i >= 0 && !last; i--) if (o.lines[i]?.fullText.trim().length) last = o.lines[i];
    return {
      article,
      lines: o.lines,
      theme: o.theme,
      viewport,
      backgroundScene: buildFumeBackgroundScene({
        viewport,
        world: { width: article.width, height: article.height },
        paperBounds: article.paperBounds,
        seed: `${o.seed ?? 'fume'}:${o.theme.name}`,
      }),
      overviewCamera: resolveArticleOverviewCamera(article, viewport),
      overviewStartTime: last
        ? last.startTime + Math.max(getLineRenderEndTime(last) - last.startTime, 0) * 0.5
        : Number.POSITIVE_INFINITY,
      passedFadeDuration: resolveFumePassedFadeDuration(o.lines, tuning.textHoldRatio),
      cameraSpeed: tuning.cameraSpeed,
      cameraTrackingMode: tuning.cameraTrackingMode,
      glowIntensity: tuning.glowIntensity,
      backgroundObjectOpacity: tuning.backgroundObjectOpacity,
      showPrintStamp: !tuning.hidePrintSymbols,
      textHoldRatio: tuning.textHoldRatio,
      showText: true,
      staticMode: false,
    };
  }, [o.article]);
  const zero = motionValue(0);
  const driver = useMemo(
    () => ({
      currentTime: time,
      audioPower: zero,
      audioBands: { bass: zero, lowMid: zero, mid: zero, vocal: zero, treble: zero },
      cameraState: cameraState.current,
      getLineIndex: () => findLatestActiveLineIndex(o.lines, time.get()),
      onPrintedContent: () => {},
    }),
    [],
  );
  useFumeCanvasStage(canvasRef, scene as any, driver as any, false, 1);
  // (the stage's ease-in as the first line prints, as VisualizerFume's motion.div: here as Cadenza draws it, by song
  // time, so the two sides differ only in their drawing)
  return createElement(
    'div',
    { style: { position: 'absolute', inset: '0' } },
    createElement('canvas', { ref: canvasRef, style: { position: 'absolute', inset: '0' } }),
  );
}

// Folia's beat clock, for the beat comparison (tests/folia-compare.cjs: the same beats stepped on both sides)
(window as any).BEAT = beatFxLive;

const host = document.getElementById('host') as HTMLDivElement;
let rt: { renderOnce(): void; destroy(): void } | null = null;
const time = motionValue(0);

(window as any).PIXI = PIXI;
(window as any).REF = {
  /** One scene built by `build(PIXI)` (the same source on both sides), drawn by real Pixi at 1280×720 on `bg`. */
  async scene(src: string, bg: string) {
    rt?.destroy();
    rt = null;
    (window as any).__app?.destroy(true, { children: true });
    host.innerHTML = '';
    const app = new PIXI.Application();
    await app.init({ width: 1280, height: 720, background: bg, antialias: true, resolution: 1, preference: 'webgl' });
    host.appendChild(app.canvas);
    // eslint-disable-next-line no-new-func
    const root = new Function('PIXI', 'return (' + src + ')(PIXI)')(PIXI);
    app.stage.addChild(root);
    app.render();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    app.render();
    (window as any).__app = app;
    return true;
  },
  async open(o: any) {
    rt?.destroy();
    host.innerHTML = '';
    host.style.background = o.bg;
    time.set(0);
    const common = {
      host,
      songSeed: o.seed,
      theme: o.theme,
      renderScale: 1,
      antialias: true,
      currentTime: time,
      lyricsFontScale: 1,
      staticMode: false,
      paused: !o.beat,
      songTitle: o.title,
      songArtist: o.artist,
      songAlbum: o.album,
    };
    if (o.mode === 'fume') {
      fumeMode = true;
      virtualNow = 0;
      lastFumeT = 0;
      queued = [];
      const article = await new Promise((done) =>
        runLayoutInSlices(
          buildArticleLayout(o.lines, { width: 1280, height: 720 }, o.theme, 1, { ...DEFAULT_FUME_TUNING }),
          done,
        ),
      );
      fumeRoot?.unmount();
      const el = document.createElement('div');
      Object.assign(el.style, { position: 'absolute', inset: '0' });
      host.appendChild(el);
      fumeRoot = createRoot(el);
      (window as any).__fumeFirst = (article as any)?.firstRenderableStartTime;
      fumeRoot.render(createElement(FumeStage, { ...o, article }));
      await new Promise((r) => setTimeout(r, 50));
      rt = {
        renderOnce() {
          const run = queued;
          queued = [];
          for (const cb of run) cb(virtualNow);
        },
        destroy() {
          fumeRoot?.unmount();
          fumeRoot = null;
          fumeMode = false;
        },
      };
    } else if (o.mode === 'lumiere') {
      const tuning = { ...DEFAULT_LUMIERE_TUNING, ...(o.tuning || {}) };
      const program = compileLumiereProgram(
        o.lines,
        o.seed,
        {},
        { duration: o.dur, seamless: tuning.seamlessTransitions },
      );
      const zero = motionValue(0);
      rt = await LumierePixiRuntime.create({
        host,
        song: { seed: o.seed, program, theme: o.theme },
        tuning,
        currentTime: time,
        audioPower: zero,
        audioBands: { bass: zero, lowMid: zero, mid: zero, vocal: zero, treble: zero },
        staticMode: false,
        showText: true,
        paused: !o.beat,
        metadata: { title: o.title, artist: o.artist, album: o.album },
        renderScale: 1,
        antialias: false,
      } as any);
    } else if (o.mode === 'hanabi') {
      rt = await HanabiPixiRuntime.create({
        host,
        song: { seed: o.seed, program: compileHanabiProgram(o.lines, o.seed), theme: o.theme },
        tuning: { ...DEFAULT_HANABI_TUNING, ...(o.tuning || {}) },
        currentTime: time,
        staticMode: false,
        showText: true,
        paused: !o.beat,
        metadata: { title: o.title, artist: o.artist, album: o.album },
        renderScale: 1,
        antialias: true,
      } as any);
    } else if (o.mode === 'tempera') {
      const tuning = { ...DEFAULT_TEMPERA_TUNING, textureResolution: 1, ...(o.tuning || {}) };
      const program = compileTemperaProgram(o.lines, o.seed, { wholeLineLyrics: tuning.wholeLineLyrics });
      rt = await TemperaPixiRuntime.create({ ...common, program, tuning, coverColors: o.coverColors || [] } as any);
    } else {
      const tuning = { ...DEFAULT_SONNET_TUNING, textureResolution: 1, ...(o.tuning || {}) };
      const program = compileSonnetProgram(o.lines, o.seed);
      rt = await SonnetPixiRuntime.create({
        ...common,
        program,
        tuning,
        antialiasMode: 'auto',
        smartBeatEnabled: !!o.beat,
        transparentBackground: !!o.transparent,
      } as any);
    }
    (window as any).__rt = rt;
    return true;
  },
  async frame(t: number) {
    if (fumeMode) {
      // (its camera, a spring, stepped there at 30 frames a second from the frame before)
      for (let u = lastFumeT + 1 / 30; u < t - 1e-6; u += 1 / 30) {
        time.set(u);
        virtualNow = u * 1000;
        rt!.renderOnce();
      }
      lastFumeT = t;
    }
    time.set(t);
    virtualNow = t * 1000;
    if (fumeMode) {
      // (VisualizerFume's ease-in as the first line prints, by song time as Cadenza draws it)
      const first = (window as any).__fumeFirst ?? Infinity;
      const p = (t - first) / 0.45;
      const s = p <= 0 ? 0.985 : 1 - 0.015 * Math.pow(1 - Math.min(1, p), 3);
      const c = host.querySelector('canvas');
      if (c) c.style.transform = `scale(${s})`;
    }
    // a few renders, so pre-rolled neighbour scenes are built as they would be by then
    for (let i = 0; i < 3; i += 1) rt!.renderOnce();
    // (the page's own frame, not the queue fume's stage is stepped by)
    await new Promise((r) => realRaf(() => r(null)));
    return true;
  },
};
