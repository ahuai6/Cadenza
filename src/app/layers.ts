// The playing page is one sheet over the whole window (docs/DESIGN.md, 布局与组件): one reversible spring slides it
// over the library from the right. Only its transform and the scrim's opacity change in a frame — nothing is measured,
// clipped or re-laid out while it moves (the earlier spread grew a clip path every frame, a repaint of the whole page).
import { Drive, duration } from './motion';
import { engine } from './playback/stage';
import { ui, settings } from './state';
import { ASPECTS } from '../engine';
import { fxAspect } from './playback/visual';
import { DEFAULT_LYRIC_ASPECT } from '../theme/style';

export const refs = {
  titlebar: null as HTMLElement | null,
  stage: null as HTMLElement | null,
  np: null as HTMLElement | null,
  spread: null as HTMLElement | null,
  npCover: null as HTMLElement | null,
  dock: null as HTMLElement | null,
  dockCover: null as HTMLElement | null,
  card: null as HTMLElement | null,
  fxUi: null as HTMLElement | null,
  panel: null as HTMLElement | null,
  scrim: null as HTMLElement | null,
};

/** How much the library under the sheet is dimmed when the sheet is all the way in. */
const SCRIM = 0.32;
/** An attribute set only when it changes: a write, even of the same value, can make the page restyle. */
function mark(el: HTMLElement | null, key: string, value: boolean) {
  if (el && el.dataset[key] !== String(value)) el.dataset[key] = String(value);
}
/* A frame of the slide writes two things: the sheet's transform and the scrim's opacity (neither restyles anything);
   the rest changes only when the sheet starts or finishes moving. (Inherited custom properties written every frame
   used to restyle the whole page in each frame of the slide: 2-10 ms a frame.) */
function applyNp(value: number) {
  const p = Math.max(0, Math.min(1, value));
  const { panel, scrim, stage, np, spread, dock } = refs;
  const fx = engine.view === 'effect';
  const on = p > 0 || fx;
  if (panel) {
    mark(panel, 'vis', on);
    mark(panel, 'moving', p > 0 && p < 1 && !fx);
    // (whole pixels while it moves: a sheet at a fraction of a pixel blurs its text for the length of the slide)
    panel.style.transform = `translate3d(${fx ? 0 : Math.round((1 - p) * innerWidth)}px, 0, 0)`;
  }
  if (scrim) {
    mark(scrim, 'vis', p > 0 && !fx);
    scrim.style.opacity = (p * SCRIM).toFixed(3);
  }
  mark(spread, 'vis', on && !fx);
  mark(stage, 'vis', on);
  mark(np, 'vis', on && !fx);
  mark(dock, 'expanding', p > 0);
}
// (critically damped: it comes to rest at the edge without passing it, in about --t-panel)
const np = new Drive(0, applyNp, { stiffness: 210, damping: 29 });
export const npProgress = () => np.x;
export const npDrive = np;
export function refreshSpread() {
  applyNp(np.x);
}
addEventListener('resize', refreshSpread);

/* The engine prewarms the ambient frame during idle time. It remains behind the closed dock. */
let warmed: unknown = null;
let warming = false;
engine.on('frame', () => {
  if (!refs.stage || warming || np.x || ui.get().layer !== 'none' || !engine.session || warmed === engine.session)
    return;
  warming = true;
  const run = () => {
    warming = false;
    if (!np.x && ui.get().layer === 'none' && engine.warmPicture()) warmed = engine.session;
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 800 });
  else setTimeout(run, 200);
});

/* ---------- np ⇄ fx: a full-screen blur ---------- */
/** The song's own deepest tone (its cover's base colour, sunk most of the way to black): the effect view's letterbox
 *  and the blur's veil take it, so they sit with the play page instead of a fixed near-black. */
function deepTone(): [number, number, number] {
  const A = engine.session?.ambient;
  const b = A ? A.base : [10, 8, 16];
  return [0, 1, 2].map((i) => Math.round(b[i] * 0.22 + 4)) as [number, number, number];
}
const hex = (c: number[]) => '#' + c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
const veil = document.createElement('div');
Object.assign(veil.style, { position: 'fixed', inset: '0', zIndex: '87', pointerEvents: 'none', display: 'none' });
veil.dataset.test = 'veil';
document.body.appendChild(veil);
let veilK = 0;
const setVeil = (k: number) => {
  veilK = k;
  veil.style.display = k > 0.002 ? '' : 'none';
  const b = (k * 26).toFixed(1);
  // (lite: no backdrop blur — the veil dims a little more instead)
  const lite = document.documentElement.dataset.gfx === 'lite';
  veil.style.backdropFilter = lite ? 'none' : `blur(${b}px) saturate(${(1 + 0.15 * k).toFixed(3)})`;
  veil.style.background = `rgba(${deepTone().join(',')}, ${((lite ? 0.62 : 0.18) * k).toFixed(3)})`;
};
const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
// (one tween drives the veil at a time: a newer one, of this request or a later one, takes it over from where it is)
let veilTok = 0;
async function tween(to: number, ms: number, ease: (u: number) => number, my: number) {
  if (!ms) {
    setVeil(to);
    return my === tok;
  }
  const from = veilK,
    t0 = performance.now(),
    mine = ++veilTok;
  for (;;) {
    const u = Math.min(1, (performance.now() - t0) / ms);
    setVeil(from + (to - from) * ease(u));
    if (u >= 1) return true;
    await frame();
    if (my !== tok || mine !== veilTok) return false;
  }
}
const easeIn = (u: number) => u * u * (3 - 2 * u) * 0.4 + u * u * 0.6,
  easeOut = (u: number) => 1 - (1 - u) ** 3;
/** Soften everything, change what is underneath, give it two frames to draw, and bring it back into focus. */
async function blurSwap(swap: () => void, my: number) {
  if (!duration('--t-enter')) {
    swap();
    document.documentElement.dataset.fxbar = document.documentElement.dataset.fxmode;
    setVeil(0);
    return true;
  }
  if (!(await tween(1, duration('--t-med'), easeIn, my))) return false;
  swap();
  await frame();
  await frame();
  // the title bar follows the clearing, not the swap: it shows again only once the blur starts to lift (two slow first
  // frames of the new view would otherwise let it fade in over a picture still fully blurred)
  document.documentElement.dataset.fxbar = document.documentElement.dataset.fxmode;
  if (my !== tok) return false;
  return tween(0, duration('--t-panel'), easeOut, my);
}
/** The effect lyrics' frame shape (Settings: 16:9, 16:10, 9:16, 1:1), as a ratio. */
const fxRatio = () => ASPECTS[fxAspect()] || ASPECTS[DEFAULT_LYRIC_ASPECT];
const toFx = () => {
  document.documentElement.dataset.fxmode = 'true';
  engine.setAspectBox(fxRatio(), hex(deepTone()));
  engine.setView('effect', {}, { instant: true });
  syncFx();
  applyNp(np.x);
};
const toNp = () => {
  document.documentElement.dataset.fxmode = 'false';
  engine.setAspectBox({ cover: fxRatio() });
  engine.setView('ambient', {}, { instant: true });
  syncFx();
  applyNp(np.x);
};
// the page and the effect controls follow the view (the page hides under the effect lyrics; their controls show)
function syncFx() {
  const h = engine.view === 'effect' ? 1 : 0,
    el = refs.np,
    s = String(h);
  if (el) {
    el.style.setProperty('--h', s);
    el.dataset.flying = 'false';
    el.dataset.fx = String(h > 0);
  }
  if (refs.fxUi) refs.fxUi.style.setProperty('--h', s);
}
engine.setAspectBox({ cover: fxRatio() });
// (the shape changed while the effect lyrics are up: the picture's box takes it at once)
settings.subscribe((x, y) => {
  if (x.fxAspect !== y.fxAspect)
    engine.setAspectBox(engine.view === 'effect' ? fxRatio() : { cover: fxRatio() }, hex(deepTone()));
});
engine.on('frame', () => {
  const el = refs.np;
  if (el && el.dataset.fx !== String(engine.view === 'effect')) syncFx();
});

/* ---------- the requests ---------- */
let tok = 0;
async function go(target: 'none' | 'np' | 'fx') {
  const my = ++tok;
  // a request that interrupts a blur leaves the veil wherever it was: when this one does not go straight into a blur of
  // its own (which starts from the veil as it is), the veil clears now instead of staying over everything
  const swapsNow = engine.view === 'effect' ? target !== 'fx' : target === 'fx' && np.x >= 0.999 && np.target === 1;
  if (!swapsNow && veilK > 0) {
    document.documentElement.dataset.fxbar = document.documentElement.dataset.fxmode;
    void tween(0, duration('--t-enter'), easeOut, my);
  }
  if (target === 'none') {
    if (engine.view === 'effect') {
      if (!(await blurSwap(toNp, my))) return;
    }
    const done = await np.to(0);
    if (!done || my !== tok) return;
    engine.setView('hidden');
    applyNp(0);
    return;
  }
  if (engine.view === 'hidden') engine.setView('ambient');
  if (np.x < 0.999 || np.target !== 1) {
    if (engine.view === 'effect') {
      if (!(await blurSwap(toNp, my))) return;
    }
    if (np.x < 0.0005 && !refs.npCover) {
      await frame();
      await frame();
      if (my !== tok) return;
    }
    if (np.x < 0.0005 && !(await warmSheet(my))) return;
    const done = np.to(1);
    if (target === 'np') {
      await done;
      return;
    }
    if (!(await done) || my !== tok) return;
  }
  if (target === 'np') {
    if (engine.view === 'effect') await blurSwap(toNp, my);
    return;
  }
  if (engine.view !== 'effect') await blurSwap(toFx, my);
}
/* The sheet's first picture is drawn before it moves. Shown for the first time, the whole page — the large lyric type,
   the cover, the shadows, the faded edges of the lyric column — is rasterised by the graphics card in the first frames,
   40-60 ms each, and the slide stuttered at its start. Here it is drawn in place at an opacity nothing can see for two
   frames or so, then put off the edge and slid in: the stall comes before the motion, as a moment's delay, not in it. */
async function warmSheet(my: number) {
  const panel = refs.panel;
  if (!panel || matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
  panel.dataset.vis = 'true';
  panel.style.transform = 'translate3d(0, 0, 0)';
  panel.style.opacity = '0.001';
  panel.style.pointerEvents = 'none';
  // (until the frames run at their pace again — two in a row under 20 ms — or a third of a second at most)
  let last = await frame(),
    calm = 0;
  for (let i = 0; i < 20 && calm < 2; i++) {
    const now = await frame();
    calm = now - last < 20 ? calm + 1 : 0;
    last = now;
    if (my !== tok) break;
  }
  panel.style.opacity = '';
  panel.style.pointerEvents = '';
  if (my !== tok) {
    applyNp(np.x);
    return false;
  }
  applyNp(np.x);
  return true;
}
/* The first time a song is up and the page has not been opened, the sheet is drawn once in idle time the same way: the
   graphics card's one-time work for it (its shaders, the lyric type) is done before anyone asks for the page — the
   later openings were smooth from the first frame, the first one alone had paid it. */
let sheetWarm = false;
engine.on('frame', () => {
  if (sheetWarm || !refs.panel || !refs.np || np.x || np.target || ui.get().layer !== 'none' || !engine.session) return;
  sheetWarm = true;
  const run = async () => {
    if (np.x || np.target || ui.get().layer !== 'none') {
      sheetWarm = false;
      return;
    }
    await warmSheet(tok);
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => void run(), { timeout: 2000 });
  else setTimeout(() => void run(), 600);
});
// (which layer is up, for the stylesheet: with none, the picture never takes the pointer — the page under it does)
document.documentElement.dataset.layer = ui.get().layer;
// back in a window that was hidden (closed to the tray, minimised): a close the hidden window never finished drawing is
// finished now, so nothing half-shown is left over the page
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || ui.get().layer !== 'none') return;
  if (np.target === 0) {
    if (np.x > 0) np.jump?.(0);
    if (engine.view !== 'effect') {
      engine.setView('hidden');
      applyNp(0);
    }
    if (refs.stage) refs.stage.style.opacity = '';
  }
});
ui.subscribe((s, prev) => {
  if (s.layer !== prev.layer) {
    document.documentElement.dataset.layer = s.layer;
    go(s.layer);
  }
  if (s.win.max !== prev.win.max) document.documentElement.dataset.winmax = String(s.win.max);
  if (s.win.full !== prev.win.full) {
    document.documentElement.dataset.winfull = String(s.win.full);
    applyNp(np.x);
  }
});
document.documentElement.dataset.winfull = String(ui.get().win.full);
document.documentElement.dataset.winmax = String(ui.get().win.max);
export const openNp = () => ui.set({ layer: 'np', queue: false });
export const openFx = () => ui.set({ layer: 'fx', queue: false });
/** One step back: effect lyrics → now playing → the page. */
export const back = () => {
  const l = ui.get().layer;
  ui.set({ layer: l === 'fx' ? 'np' : 'none' });
};
