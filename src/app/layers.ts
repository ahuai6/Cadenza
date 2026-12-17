// The playing page is one sheet over the whole window (docs/DESIGN.md, 布局与组件), and it opens in one continuous move
// out of the player bar's own block: that block grows to the left until it fills the window, carrying the cover and the
// player bar with its leading edge, its grey turning into the page's dark as it goes. One reversible spring drives it.
// Nothing is measured or laid out while it moves: the two ends are measured as a move starts.
import { Drive, duration } from './motion';
import { engine } from './playback/stage';
import { ui, settings } from './state';
import { ASPECTS } from '../engine';
import { fxAspect } from './playback/visual';
import { DEFAULT_LYRIC_ASPECT } from '../theme/style';
import { form } from './form';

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
  shade: null as HTMLElement | null,
  /** the sheet's two grounds: the player bar's grey it grows out of, and the page's dark it turns into */
  groundBar: null as HTMLElement | null,
  groundPage: null as HTMLElement | null,
  /** the sheet's sealed left edge (a sheen and a soft inner shade), riding on the edge as it moves */
  seal: null as HTMLElement | null,
};

/** How much the library under the sheet is dimmed when the sheet is all the way in. */
const SCRIM = 0.32;
/** The sheet's shadow is at full strength once this much of it is in; it fades out over the last of the way out. */
const SHADE_FULL = 0.2;
/** An attribute set only when it changes: a write, even of the same value, can make the page restyle. */
function mark(el: HTMLElement | null, key: string, value: boolean) {
  if (el && el.dataset[key] !== String(value)) el.dataset[key] = String(value);
}
/* The growth, measured as a move starts: the player bar's block (its edges' distances from the window's, its corner)
   and where the sheet's content starts — shifted so that the page's cover lies exactly on the bar's cover, when the two
   are the same size at the same height (the content then moves with the growing edge, the cover with it: one picture
   that travels, not one covered by another). Where they are not (a narrow window, the bar at the foot), the content
   starts at the block's edge and the cover is flown on its own (takeOff). */
type Grow = {
  l: number;
  t: number;
  r: number;
  b: number;
  rad: number;
  /** the block's right corners (none where it meets the window's edge) */
  radR: number;
  x0: number;
  /** upright on a phone: how far below its rest the sheet's content starts — the bar's cover's height above the page's
   *  cover — so the content rides up with the flown cover and the sheet's edge (0 elsewhere) */
  y0: number;
  bound: boolean;
  /** what is written on the sheet, each with the strength it has at rest (the picture is faint on the page) */
  fade: [HTMLElement, number][];
};
let grow: Grow | null = null;
/** The sheet's place now (its content's left edge): what a measurement of what is on it is relative to. */
let lastX = 0;
/** how far the sheet is moved down as last written (px): upright on a phone it lies under the player bar at rest moved
 *  by the growth's y0 — what is measured on it is measured without it */
let lastY = 0;
const ramp = (p: number, a: number, b: number) => Math.max(0, Math.min(1, (p - a) / (b - a)));
/** Opening, the block grows in two strokes: first, quickly, to the window's full height (its top and foot out to the
 *  window's edges), then, alone, across to the left — never up, down and left at once (4.0.0-alpha.23). The first
 *  stroke is this much of the move, the second the rest.
 *  Closing goes back across over the whole of the move, as it did before the strokes, its top and foot tucked in over
 *  the last of it: the spring is quick at its start and slow at its end, so a close in the same two strokes swept the
 *  whole width back in its first 170 ms and spent the rest of it on 8 px — the page seemed to snap back, its edge's
 *  shadow left behind fading where the bar was (4.0.0-alpha.25).
 *  Which of the two is chosen as a move starts from rest, where they agree; a move turned back half way keeps its own,
 *  so the sheet never jumps between them. */
const TALL = 0.2;
let strokes: 'open' | 'close' = 'open';
const smooth = (k: number) => k * k * (3 - 2 * k);
function measureGrow() {
  const { dock, dockCover, npCover, panel } = refs;
  grow = null;
  if (!dock || !panel || engine.view === 'effect' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const d = dock.getBoundingClientRect();
  if (d.width < 8 || d.height < 8) return;
  const W = innerWidth,
    H = innerHeight;
  let x0 = Math.round(d.left),
    y0 = 0,
    bound = false;
  if (dockCover && npCover) {
    const dc = dockCover.getBoundingClientRect(),
      // (the page's cover where it rests on the sheet: without the sheet's own move — at rest under the bar the sheet is
      // moved down by the last y0, and a y0 measured with it in was nothing: the next opening flew the cover to the
      // bar's height, where it stayed until it landed and jumped up — the listener, 2026-12-11)
      ncr = npCover.getBoundingClientRect(),
      nc = { left: ncr.left, top: ncr.top - lastY, width: ncr.width },
      restLeft = nc.left - lastX;
    if (form.get().phone) y0 = Math.max(0, Math.round(dc.top - nc.top));
    if (dc.width > 8 && Math.abs(dc.width - nc.width) <= 2 && Math.abs(dc.top - nc.top) <= 2) {
      x0 = Math.round(dc.left - restLeft);
      bound = true;
    }
  }
  // (what is written on the sheet is read at rest with its own transitions off — [data-growing] turns them off: a fade
  // of its own still running was read as its rest, the picture's 0.82 as the 0.999 the warm-up had left it at, and the
  // whole page's picture stepped down as the sheet landed and up as it left, 4.0.0-alpha.18)
  const was = panel.dataset.growing;
  panel.dataset.growing = 'true';
  // (not the picture: it is the player bar's ground already, and stays whole all the way — 4.2)
  const fade = [...panel.querySelectorAll<HTMLElement>('[data-sheet-fade]:not([data-stage])')].map((el) => {
    el.style.opacity = '';
    return [el, +getComputedStyle(el).opacity || 1] as [HTMLElement, number];
  });
  if (was === undefined) delete panel.dataset.growing;
  else panel.dataset.growing = was;
  grow = {
    l: d.left,
    t: d.top,
    r: W - d.right,
    b: H - d.bottom,
    rad: parseFloat(getComputedStyle(dock).borderTopLeftRadius) || 0,
    radR: parseFloat(getComputedStyle(dock).borderTopRightRadius) || 0,
    x0,
    y0,
    bound,
    fade,
  };
}
/** The window's own corner (none when it fills the screen). */
const winCorner = () => {
  const r = document.documentElement.dataset;
  return r.winmax === 'true' || r.winfull === 'true' ? 0 : 8;
};
/* At rest with the player bar shown, the sheet is the bar (the listener, 2026-12-10: the bar and the playing page are
   one, above the glass, with the page's picture for a ground): it stays up, clipped to the bar's block, its picture
   drawn there — smaller and slower than on the page (engine.setDocked) — and the bar's content over it. Opening, the
   same sheet grows from there; nothing of its ground changes on the way. */
// (not under the poster wall: the bar is the interface, and the wall shows none)
const docked = () =>
  !!refs.dock?.isConnected &&
  ui.get().layer === 'none' &&
  ui.get().page !== 'wall' &&
  document.visibilityState === 'visible';
/** the bar's block at rest, for the sheet's clip where there is no growth measured (reduced motion) */
function restClip(): string | null {
  const d = refs.dock?.getBoundingClientRect();
  if (!d || d.width < 8) return null;
  const rad = parseFloat(getComputedStyle(refs.dock!).borderTopLeftRadius) || 0,
    radR = parseFloat(getComputedStyle(refs.dock!).borderTopRightRadius) || 0;
  return `inset(${d.top}px ${innerWidth - d.right}px ${innerHeight - d.bottom}px ${d.left}px round ${rad}px ${radR}px ${radR}px ${rad}px)`;
}
/* A frame of the move writes transforms, opacities and the sheet's clip — nothing that restyles the page: the sheet's
   place and clip (the bar's block growing to the window), its two grounds' strengths (the bar's grey, then the page's
   dark), the strength of what is written on it, its shadow's place and strength, and the scrim's. (Inherited custom
   properties written every frame used to restyle the whole page in each frame: 2-10 ms a frame.) The shadow is a layer
   of its own at the sheet's edge, so it fades out with the move instead of going at once when the sheet is hidden. */
function applyNp(value: number) {
  const p = Math.max(0, Math.min(1, value));
  const { panel, scrim, shade, stage, np, spread, dock } = refs;
  const fx = engine.view === 'effect';
  const on = p > 0 || fx;
  const rest = p === 0 && !fx && docked();
  // (asked to open but not moved yet — the spring's first frames: the sheet stays as it lay under the bar; hidden for
  // them, the bar showed its own light grey for two frames, a white blink as the page opened, 4.2 — the listener)
  const held = rest || (p === 0 && !fx && opening() && !!refs.dock?.isConnected);
  const W = innerWidth;
  const g = !fx && ((p > 0 && p < 1) || held) ? grow : null;
  engine.setDocked(rest);
  // (the strokes: opening, tall then wide; closing, wide all the way and tall at the end — see TALL. On a phone held
  // upright the block is the screen's width already: all its edges go out together, each as the flown cover goes —
  // the same spring, the same share of the way —, so the sheet spreads from the bar with the cover as if the two were
  // one thing (the listener, 2026-12-07: the ground filled the screen in the first fifth of the move, long before the
  // cover had come up))
  // (5.0.3: on its side as well — the bar there is a block at the foot too, and the desktop's strokes, tall then wide,
  // were made for its card at the window's side; the listener: what was smoothed upright should hold on its side)
  const upright = form.get().phone,
    tall = upright ? p : smooth(ramp(p, 0, TALL)),
    wide = upright ? p : strokes === 'open' ? ramp(p, TALL, 1) : p;
  // (whole pixels while it moves: a sheet at a fraction of a pixel blurs its text for the length of the move)
  const x = fx || (held && !g) ? 0 : g ? Math.round(g.x0 * (1 - wide)) : Math.round((1 - p) * W),
    // (upright: the content as far below its rest as the flown cover is below its own — the two go up as one)
    y = g ? Math.round(g.y0 * (1 - tall)) : 0;
  // the visible sheet's edges in the window: the bar's block at 0, the whole window at 1
  const left = g ? g.l * (1 - wide) : x;
  lastX = x;
  lastY = y;
  if (panel) {
    mark(panel, 'vis', on || held);
    mark(panel, 'rest', held);
    mark(panel, 'moving', p > 0 && p < 1 && !fx);
    mark(panel, 'growing', !!g);
    panel.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    if (g) {
      const kt = 1 - tall,
        kw = 1 - wide,
        rad = g.rad * (1 - p) + winCorner() * p,
        radR = g.radR * (1 - p) + winCorner() * p;
      // (in the sheet's own coordinates: it stands x to the right and y down)
      panel.style.clipPath = `inset(${(g.t * kt - y).toFixed(1)}px ${(x + g.r * kw).toFixed(1)}px ${(g.b * kt + y).toFixed(1)}px ${(left - x).toFixed(1)}px round ${rad.toFixed(1)}px ${radR.toFixed(1)}px ${radR.toFixed(1)}px ${rad.toFixed(1)}px)`;
    } else if (held) panel.style.clipPath = restClip() ?? 'inset(100%)';
    else if (panel.style.clipPath) panel.style.clipPath = '';
    // the grounds and what is written on them, both ways the same: the bar's own content (lifted over the sheet while
    // it grows — the sheet's grey stands in for the bar's own ground, the same block) fades out as the block starts to
    // grow, the grey turns into the page's dark, and the page's content fades in; closing, all of it backwards, so the
    // bar is back as it was with nothing to change at the end (the cover, bound to the move, is there throughout)
    // (4.2: no grey any more — the bar's ground is the page's own dark and picture, whole from the start)
    const grey = 0,
      dark = 1,
      text = g ? ramp(p, 0.3, 0.75) : held ? 0 : 1;
    if (refs.groundBar) refs.groundBar.style.opacity = grey.toFixed(3);
    if (refs.groundPage) refs.groundPage.style.opacity = dark.toFixed(3);
    for (const [el, rest] of grow?.fade ?? []) el.style.opacity = g ? (text * rest).toFixed(3) : '';
    // the sealed edge rides on the sheet's visible left edge (in the sheet's own coordinates), on the tall bar only —
    // the bar at the foot and a phone's block grow from all their sides; it fades over the last quarter of the way
    // across, where the edge comes to the window's own (both ways the same: nothing jumps)
    if (refs.seal) {
      const on = g && g.radR === 0 && !upright ? 1 - ramp(wide, 0.75, 1) : 0;
      refs.seal.style.opacity = on.toFixed(3);
      refs.seal.style.transform = `translate3d(${(left - x).toFixed(1)}px, 0, 0)`;
    }
    const barContent = dock?.firstElementChild as HTMLElement | null | undefined;
    if (barContent) barContent.style.opacity = g ? (1 - ramp(p, 0.02, 0.28)).toFixed(3) : '';
  }
  mark(dock, 'riding', !!g || held);
  mark(dock, 'rest', rest);
  if (shade) {
    mark(shade, 'vis', p > 0 && p < 1 && !fx);
    // (the box under the sheet's visible part: its top and foot come in from the bar's block's as the sheet grows)
    const H = innerHeight,
      top = g ? g.t * (1 - tall) : 0,
      foot = g ? g.b * (1 - tall) : 0;
    // (upright, the box casts no shadow of its own and only carries the edge's, above the sheet's top: moved, never
    // scaled, so that shadow keeps its depth — Shell.module.css)
    shade.style.transform = upright
      ? `translate3d(${Math.round(left)}px, ${top.toFixed(1)}px, 0)`
      : `translate3d(${Math.round(left)}px, ${top.toFixed(1)}px, 0) scaleY(${((H - top - foot) / H).toFixed(4)})`;
    const edge = shade.firstElementChild as HTMLElement | null;
    // (the deeper shadow along the edge goes with the edge's sweep across: none while the block only grows tall)
    if (edge) edge.style.opacity = Math.min(1, (g ? wide : p) / SHADE_FULL).toFixed(3);
  }
  if (scrim) {
    mark(scrim, 'vis', p > 0 && !fx);
    scrim.style.opacity = (p * SCRIM).toFixed(3);
  }
  // (the bar's cover under the page's while the two are one: never two edges)
  if (refs.dockCover && !flight) refs.dockCover.style.visibility = g?.bound && p > 0 ? 'hidden' : '';
  mark(spread, 'vis', on && !fx);
  mark(stage, 'vis', on || held);
  mark(np, 'vis', on && !fx);
  mark(dock, 'expanding', p > 0);
  // (the bar wholly under the sheet: its lyrics are not styled or laid out — Player.module.css)
  mark(dock, 'covered', p >= 1);
  if (flight) fly(p);
}

/* ---------- the cover's flight between the dock and the sheet ---------- */
/* While the sheet slides in, the song's cover travels on its own from where it is in the dock to where it rests on the
   sheet (and back as the sheet goes): one picture that moves, not one covered over by another. A copy of the sheet's
   cover is flown above both, on the same spring as the sheet; the two real covers are hidden for as long as it flies.
   Its two ends are measured once, as the move starts. */
type Box = { left: number; top: number; width: number; height: number };
/** a flight: the copy, its two ends, the corner each end draws (px on the screen) and where it is going (0 or 1) */
let flight: { el: HTMLElement; from: Box; to: Box; rFrom: number; rTo: number; target: number } | null = null;
const boxOf = (el: Element, dx = 0, dy = 0): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left - dx, top: r.top - dy, width: r.width, height: r.height };
};
function takeOff(target: number) {
  const { npCover, dockCover, panel } = refs;
  if (flight) {
    flight.target = target;
    return;
  }
  if (
    !npCover ||
    !dockCover ||
    !panel ||
    grow?.bound ||
    engine.view === 'effect' ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return;
  const from = boxOf(dockCover),
    // (where it rests on the sheet: the sheet's own move taken out, both ways — see lastY)
    to = boxOf(npCover, lastX, lastY);
  if (from.width < 8 || to.width < 8) return;
  const el = npCover.cloneNode(true) as HTMLElement;
  el.dataset.test = 'cover-flight';
  Object.assign(el.style, {
    position: 'fixed',
    left: to.left + 'px',
    top: to.top + 'px',
    width: to.width + 'px',
    height: to.height + 'px',
    margin: '0',
    zIndex: 'calc(var(--z-np) + 1)',
    transformOrigin: '0 0',
    pointerEvents: 'none',
    opacity: '1',
    willChange: 'transform',
  });
  document.body.appendChild(el);
  const corner = (node: HTMLElement) => parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0;
  const rFrom = corner(dockCover),
    rTo = corner(npCover);
  npCover.style.visibility = 'hidden';
  dockCover.style.visibility = 'hidden';
  flight = { el, from, to, rFrom, rTo, target };
  fly(np.x);
}
function fly(p: number) {
  const f = flight!;
  if ((f.target === 1 && p >= 0.9995) || (f.target === 0 && p <= 0.0005)) return land();
  const k = f.from.width / f.to.width + (1 - f.from.width / f.to.width) * p,
    dx = (f.from.left - f.to.left) * (1 - p),
    dy = (f.from.top - f.to.top) * (1 - p);
  f.el.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${k.toFixed(4)})`;
  // (its corner as each end draws its own, on the screen: scaled with the copy, the page's corner came down to a sixth
  // of the bar's, and the bar's own cover took over with other corners — a blink as the move ended, 4.1.0)
  f.el.style.borderRadius = ((f.rFrom * (1 - p) + f.rTo * p) / k).toFixed(2) + 'px';
}
function land() {
  if (!flight) return;
  flight.el.remove();
  flight = null;
  if (refs.npCover) refs.npCover.style.visibility = '';
  if (refs.dockCover) refs.dockCover.style.visibility = '';
}
// (critically damped: it comes to rest at the edge without passing it, in about --t-panel)
const np = new Drive(0, applyNp, { stiffness: 210, damping: 29 });
/** the playing page asked to open, whether or not its spring has set out yet (it waits for the warm-up and the
 *  measuring first) */
function opening() {
  return np.target > 0 || ui.get().layer !== 'none';
}
export const npProgress = () => np.x;
export const npDrive = np;
export function refreshSpread() {
  // (at rest the bar's block is the sheet's clip and the start of its growth: measured again as the window changes)
  if (np.x === 0 && np.target === 0) {
    measureGrow();
    // (the bar's picture comes with the bar, and goes with it)
    if (engine.view !== 'effect') {
      const want = docked() ? 'ambient' : 'hidden';
      if (engine.view !== want) engine.setView(want);
    }
  }
  applyNp(np.x);
}
// (and once more a frame later: a turn of the screen moves the player bar only after the interface has laid itself out
// for the new shape — measured at the resize itself, the sheet kept the bar's old block at rest)
addEventListener('resize', () => {
  refreshSpread();
  followBar();
});
/** After the window or the screen changes shape, the bar slides to its new place (its own transition): the sheet at rest
 *  under it follows it frame by frame until it has stood still a few frames (or a second has passed). Measured once, at
 *  the resize or a frame later, it kept a place the bar was only passing through. */
let following = 0;
function followBar() {
  cancelAnimationFrame(following);
  const t0 = performance.now();
  let last = '',
    still = 0;
  const step = () => {
    const d = refs.dock?.getBoundingClientRect(),
      at = d ? `${d.left},${d.top},${d.width},${d.height}` : '';
    if (at !== last) {
      last = at;
      still = 0;
      refreshSpread();
    } else still++;
    following = still < 3 && performance.now() - t0 < 1000 ? requestAnimationFrame(step) : 0;
  };
  following = requestAnimationFrame(step);
}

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

/* ---------- np ⇄ fx: only the middle changes ---------- */
/* The playing page and the effect lyrics share their top bar and their player bar (docs/DESIGN.md, 动效): going from
   one to the other, the bars stay where they are and only what is between them changes — the page's cover and lyrics
   and its picture fade out, the view underneath is swapped, and the new picture fades in (the effect view's waiting
   picture, the cover over a blur of itself, covers the middle until its first frame is drawn). */
/** The song's own deepest tone (its cover's base colour, sunk most of the way to black): the effect view's letterbox
 *  takes it, so it sits with the play page instead of a fixed near-black. */
function deepTone(): [number, number, number] {
  const A = engine.session?.ambient;
  const b = A ? A.base : [10, 8, 16];
  return [0, 1, 2].map((i) => Math.round(b[i] * 0.22 + 4)) as [number, number, number];
}
const hex = (c: number[]) => '#' + c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
const after = async (ms: number, my: number) => {
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    await frame();
    if (my !== tok) return false;
  }
  return true;
};
/* A still of the picture, laid over it while what is drawn changes underneath (the playing page's backdrop ↔ the
   effect lyrics): the old picture crosses into the new one instead of both going through the page's dark ground
   (4.0.0-alpha.29: the whole middle, the picture included, faded out and back in — almost a black screen between). */
const still = document.createElement('canvas');
still.setAttribute('aria-hidden', 'true');
still.dataset.test = 'stage-still';
Object.assign(still.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none' });
/** Take the still: the stage as it shows now, the letterbox around the picture included. */
function holdStill() {
  const host = refs.stage,
    src = engine.canvas;
  if (!host || !src.width || !src.height || !src.offsetWidth) return false;
  const k = src.width / src.offsetWidth,
    w = Math.round(host.clientWidth * k),
    h = Math.round(host.clientHeight * k),
    g = (still.width !== w || still.height !== h ? ((still.width = w), (still.height = h)) : 0, still.getContext('2d'));
  if (!g) return false;
  g.fillStyle = getComputedStyle(host).backgroundColor;
  g.clearRect(0, 0, w, h);
  g.fillRect(0, 0, w, h);
  g.drawImage(src, src.offsetLeft * k, src.offsetTop * k, src.offsetWidth * k, src.offsetHeight * k);
  still.style.transition = 'none';
  still.style.opacity = '1';
  host.append(still);
  return true;
}
/** Let the still go: it fades off the new picture, then leaves the stage (its pixels freed). */
function dropStill(ms: number) {
  if (!still.isConnected) return;
  still.style.transition = `opacity ${ms}ms var(--ease)`;
  still.style.opacity = '0';
  const gone = () => {
    if (still.style.opacity !== '0') return;
    still.remove();
    still.width = still.height = 0;
  };
  if (ms) setTimeout(gone, ms + 48);
  else gone();
}
/** Fade the page's words and controls out, hold a still of the picture, change what is underneath, give it two frames
 *  to draw, then cross the still into the new picture as the words and controls come back. */
async function midSwap(swap: () => void, my: number) {
  const panel = refs.panel;
  if (!panel || !duration('--t-enter')) {
    swap();
    document.documentElement.dataset.fxbar = document.documentElement.dataset.fxmode;
    return true;
  }
  panel.dataset.mid = 'out';
  if (!(await after(duration('--t-menu'), my))) return false;
  holdStill();
  swap();
  await frame();
  await frame();
  document.documentElement.dataset.fxbar = document.documentElement.dataset.fxmode;
  if (my !== tok) {
    dropStill(0);
    return false;
  }
  panel.dataset.mid = 'in';
  dropStill(duration('--t-swap'));
  const done = await after(duration('--t-swap'), my);
  if (done) delete panel.dataset.mid;
  return done;
}
/* Between the playing page and the effect lyrics, where the picture draws the cover too (its cover backdrop), the cover
   is carried across rather than faded out and in (4.0.0 phase 7): a copy of the page's cover flies on a spring between
   its place on the page and the place the picture gives it — its size, its turn and its corners — while a still holds
   the picture it leaves, so the two covers never show at once. In: the copy flies out over a still of the page's
   picture, lands on the picture's own cover, and fades as the still crosses into the effect lyrics. Out: the copy
   appears on the picture's cover, the still of the effect lyrics crosses into the page's picture under it, and it flies
   home as the page comes back. Elsewhere (no cover in the picture, reduced motion) the middle swaps as before. */
type CarriedBox = Box & { rot: number; radius: number };
let carried: HTMLElement | null = null;
function dropCarried() {
  // (only what this hid is shown again: every request drops a copy first, and one that turned the sheet back half way
  // showed the page's cover beside its flown copy — the flight's own hiding undone — 2026-12-07)
  if (!carried) return;
  carried.remove();
  carried = null;
  if (refs.npCover && !flight) refs.npCover.style.visibility = '';
}
function pageCover(): CarriedBox | null {
  const el = refs.npCover;
  if (!el) return null;
  const b = boxOf(el);
  return b.width < 8 ? null : { ...b, rot: 0, radius: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 };
}
function pictureCover(): CarriedBox | null {
  const r = engine.coverWindowRect();
  return r && r.width >= 8 ? r : null;
}
/** The copy at progress p from the page's cover `a` (0) to the picture's `b` (1): laid out at `a`, moved by transform. */
function placeCarried(a: CarriedBox, b: CarriedBox, p: number) {
  if (!carried) return;
  const mix = (x: number, y: number) => x + (y - x) * p,
    k = mix(a.width, b.width) / a.width,
    dx = mix(a.left + a.width / 2, b.left + b.width / 2) - (a.left + a.width / 2),
    dy = mix(a.top + a.height / 2, b.top + b.height / 2) - (a.top + a.height / 2);
  carried.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) rotate(${mix(a.rot, b.rot).toFixed(3)}deg) scale(${k.toFixed(4)})`;
  // (the corners in the copy's own px: it is scaled as a whole)
  carried.style.borderRadius = (mix(a.radius, b.radius) / k).toFixed(2) + 'px';
}
/** The copy's pictures as canvases drawn from the page's own, already on the screen: a cloned <img> is a picture of
 *  its own, and even decoded first, the graphics card left it out of the copy's first frame — the cover's empty grey
 *  ground showed for a frame as the copy set off, every time (4.0.0, the listener). A canvas has its pixels at once. */
function paintedCopy(cover: HTMLElement, box: Box) {
  const el = cover.cloneNode(true) as HTMLElement,
    from = cover.querySelectorAll('img'),
    to = el.querySelectorAll('img'),
    // (at most the box's own device pixels, the picture's shape kept: object-fit crops it as the <img> was)
    most = Math.max(box.width, box.height) * Math.min(2, devicePixelRatio || 1);
  to.forEach((img, i) => {
    const src = from[i];
    if (!src?.complete || !src.naturalWidth) return;
    const k = Math.min(1, most / Math.max(src.naturalWidth, src.naturalHeight)),
      cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(src.naturalWidth * k));
    cv.height = Math.max(1, Math.round(src.naturalHeight * k));
    const g = cv.getContext('2d');
    if (!g) return;
    g.drawImage(src, 0, 0, cv.width, cv.height);
    for (const a of img.getAttributeNames())
      if (a !== 'src' && a !== 'srcset' && a !== 'alt') cv.setAttribute(a, img.getAttribute(a)!);
    cv.setAttribute('aria-hidden', 'true');
    // (laid where the <img> was and as strong: a picture still crossing from the one before — Cover's under — included)
    const cs = getComputedStyle(src);
    Object.assign(cv.style, {
      width: '100%',
      height: '100%',
      objectFit: 'cover',
      display: 'block',
      position: cs.position,
      inset: cs.position === 'absolute' ? '0' : '',
      opacity: cs.opacity,
    });
    img.replaceWith(cv);
  });
  return el;
}
function carry(home: CarriedBox) {
  dropCarried();
  const cover = refs.npCover!,
    el = paintedCopy(cover, home);
  el.dataset.test = 'cover-carried';
  Object.assign(el.style, {
    position: 'fixed',
    left: home.left + 'px',
    top: home.top + 'px',
    width: home.width + 'px',
    height: home.height + 'px',
    margin: '0',
    zIndex: 'calc(var(--z-np) + 1)',
    transformOrigin: '50% 50%',
    pointerEvents: 'none',
    opacity: '1',
    willChange: 'transform, opacity',
  });
  document.body.appendChild(el);
  carried = el;
  return el;
}
/** The page's own cover hidden under the copy once the copy's picture is decoded: the copy is a picture of its own, and
 *  a large cover not yet decoded for it drew nothing for a frame or two — the cover blinked as it set off, the first
 *  times only (4.0.0). Until then both show, one exactly over the other. */
async function handOver(el: HTMLElement) {
  const img = el.querySelector('img');
  if (img) await Promise.race([img.decode().catch(() => {}), new Promise((r) => setTimeout(r, 150))]);
  if (carried === el && refs.npCover) refs.npCover.style.visibility = 'hidden';
}
/** The flight of the copy on the sheet's spring (it lands without passing its mark), toward 1 (the picture) or 0
 *  (home): `near` once it is all but there (what follows it starts then — the spring's last few per cent are a slow
 *  tail), `done` when it has landed (false when sent elsewhere first). */
const NEAR = 0.97;
function flyCarried(home: CarriedBox, there: () => CarriedBox, to: 0 | 1) {
  let near: (ok: boolean) => void = () => {};
  const nearly = new Promise<boolean>((r) => (near = r)),
    d = new Drive(
      1 - to,
      (p) => {
        placeCarried(home, there(), p);
        if (Math.abs(p - (1 - to)) >= NEAR) near(true);
      },
      { stiffness: 210, damping: 29 },
    ),
    done = d.to(to);
  void done.then((ok) => near(ok));
  return { near: nearly, done };
}
async function coverSwap(into: boolean, my: number) {
  const swap = into ? toFx : toNp,
    panel = refs.panel,
    home = pageCover(),
    leaving = into ? null : pictureCover();
  if (!panel || !home || !duration('--t-enter') || (!into && !leaving)) return midSwap(swap, my);
  const el = carry(home),
    tSwap = duration('--t-swap'),
    stop = () => {
      dropStill(0);
      dropCarried();
      return false;
    };
  if (leaving) placeCarried(home, leaving, 1);
  await handOver(el);
  if (my !== tok) return stop();
  // (going in to a picture with no cover of its own, the cover has nowhere to fly: it goes with the page's words, a
  // touch ahead of them — 4.0.0: it faded over the longer swap, two frames after them, and stayed behind them)
  // (known by the theme, not measured: the picture is not up yet — measured now, the canvas's place was read and kept
  // from the playing page's layout)
  const flies = !into || engine.session?.style.bgStyle === 'cover';
  if (!flies) {
    // (styled as it stands first: a copy put in and faded in the same frame has no strength to fade from — it went at once)
    void el.offsetWidth;
    el.style.transition = `opacity ${duration('--t-fast')}ms var(--ease)`;
    el.style.opacity = '0';
  }
  panel.dataset.mid = 'out';
  // (out: the effect lyrics' controls are gone before the page is shown again under them — shown at once, it showed
  // through for the length of its own fade)
  if (!into && !(await after(duration('--t-menu'), my))) return stop();
  holdStill();
  swap();
  await frame();
  await frame();
  document.documentElement.dataset.fxbar = document.documentElement.dataset.fxmode;
  if (my !== tok) return stop();
  if (into) {
    const there = pictureCover();
    if (there) {
      // (measured each frame: the picture's camera moves its cover a little while the copy flies)
      const flight = flyCarried(home, () => pictureCover() ?? there, 1);
      if (!(await flight.near) || my !== tok) return stop();
    }
    // (the still crosses into the effect lyrics, their cover under the copy, which fades as it lands)
    panel.dataset.mid = 'in';
    dropStill(tSwap);
    if (there) {
      el.style.transition = `opacity ${tSwap}ms var(--ease)`;
      el.style.opacity = '0';
    }
    const done = await after(tSwap, my);
    dropCarried();
    if (done) delete panel.dataset.mid;
    return done;
  }
  // (the still of the effect lyrics crosses into the page's picture under the copy; the copy leaves once the still's
  // own cover is mostly gone, and the page comes back as it flies — its own cover hidden until the copy is on it)
  dropStill(tSwap);
  if (!(await after(tSwap * 0.6, my))) return stop();
  panel.dataset.mid = 'in';
  const flight = flyCarried(home, () => leaving!, 0);
  if (!(await flight.done) || my !== tok) return stop();
  dropCarried();
  delete panel.dataset.mid;
  return true;
}
/** The effect lyrics' frame shape (Settings: 16:9, 16:10, 9:16, 1:1), as a ratio. */
const fxRatio = () => ASPECTS[fxAspect()] || ASPECTS[DEFAULT_LYRIC_ASPECT];
/** The effect lyrics' box: the shape inside the window (bars around it where the window's shape differs), or, on a
 *  phone, over the whole screen, cropped — phones' proportions vary too much for bars (docs/design/phone.md). */
const fxBox = () => (form.get().phone ? { cover: fxRatio() } : fxRatio());
const toFx = () => {
  document.documentElement.dataset.fxmode = 'true';
  engine.setAspectBox(fxBox(), hex(deepTone()));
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
const reshape = () => engine.setAspectBox(engine.view === 'effect' ? fxBox() : { cover: fxRatio() }, hex(deepTone()));
settings.subscribe((x, y) => {
  if (x.fxAspect !== y.fxAspect) reshape();
});
/** the sheet drawn once ahead in idle time, as it is laid out now (below: the first opening's one-time work) */
let sheetWarm = false;
// (a phone turned: the shape of the other way round)
form.subscribe((x, y) => {
  if (x.phone !== y.phone || x.portrait !== y.portrait) {
    reshape();
    // (the bar's block at rest is followed to its new place)
    followBar();
    // (the sheet laid out the other way round is new to the graphics card: drawn again before it is first asked for —
    // the first opening after a turn flashed, the listener, 5.0.3)
    sheetWarm = false;
  }
});
engine.on('frame', () => {
  const el = refs.np;
  if (el && el.dataset.fx !== String(engine.view === 'effect')) syncFx();
});

/* ---------- the requests ---------- */
let tok = 0;
async function go(target: 'none' | 'np' | 'fx') {
  const my = ++tok;
  // (a request that interrupts a swap of the middle brings the middle back at once: nothing stays faded out)
  if (refs.panel?.dataset.mid) delete refs.panel.dataset.mid;
  dropStill(0);
  dropCarried();
  if (target === 'none') {
    if (engine.view === 'effect') {
      if (!(await midSwap(toNp, my))) return;
    }
    // (measured from rest only: a close that reverses an opening goes on from where it is)
    if (np.x >= 0.999 || !grow) measureGrow();
    if (np.x >= 0.999) strokes = 'close';
    takeOff(0);
    const done = await np.to(0);
    if (!done || my !== tok) return;
    land();
    engine.setView(docked() ? 'ambient' : 'hidden');
    applyNp(0);
    return;
  }
  if (engine.view === 'hidden') engine.setView('ambient');
  if (np.x < 0.999 || np.target !== 1) {
    if (engine.view === 'effect') {
      if (!(await midSwap(toNp, my))) return;
    }
    if (np.x < 0.0005 && !refs.npCover) {
      await frame();
      await frame();
      if (my !== tok) return;
    }
    if (np.x < 0.0005 && !(await warmSheet(my))) return;
    if (np.x < 0.0005 || !grow) measureGrow();
    if (np.x < 0.0005) strokes = 'open';
    takeOff(1);
    const done = np.to(1);
    if (target === 'np') {
      await done;
      return;
    }
    if (!(await done) || my !== tok) return;
  }
  if (target === 'np') {
    if (engine.view === 'effect') await coverSwap(false, my);
    return;
  }
  if (engine.view !== 'effect') {
    // (the effect lyrics' first picture made before anything moves — engine.readyEffect: a moment's delay the first time,
    // not a stall in the opening)
    await engine.readyEffect();
    if (my !== tok) return;
    await coverSwap(true, my);
  }
}
/* The sheet's first picture is drawn before it moves. Shown for the first time, the whole page — the large lyric type,
   the cover, the shadows, the faded edges of the lyric column — is rasterised by the graphics card in the first frames,
   40-60 ms each, and the slide stuttered at its start. Here it is drawn in place at an opacity nothing can see for two
   frames or so, then put off the edge and slid in: the stall comes before the motion, as a moment's delay, not in it. */
async function warmSheet(my: number) {
  const panel = refs.panel;
  if (!panel || matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
  // (lying under the player bar as its ground already — 4.2 —, the sheet is seen and stays as it is, clipped to the bar:
  // hidden for the warm-up, the bar showed its own light grey for those frames, a white blink as the page opened)
  const atRest = panel.dataset.rest === 'true';
  panel.dataset.vis = 'true';
  if (!atRest) {
    panel.style.transform = 'translate3d(0, 0, 0)';
    panel.style.opacity = '0.001';
  }
  panel.style.pointerEvents = 'none';
  // (drawn as it is while it grows, too: its clip, and what fades in on it as layers of their own — the first growth
  // made them, 70-80 ms frames at its start, when the sheet had been warmed only as it is at rest)
  panel.dataset.growing = 'true';
  if (!atRest) panel.style.clipPath = 'inset(0 0 0 0 round 8px)';
  // (not the picture: at rest it is the bar's ground, as it is, all the way)
  const fading = [...panel.querySelectorAll<HTMLElement>('[data-sheet-fade]:not([data-stage])')];
  for (const el of fading) el.style.opacity = '0.999';
  // (and the player bar riding over it, its content a layer of its own, as while the sheet grows out of it)
  const bar = refs.dock,
    barContent = bar?.firstElementChild as HTMLElement | null | undefined;
  if (bar && !atRest) bar.dataset.riding = 'warm';
  if (barContent) barContent.style.opacity = '0.999';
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
  if (!atRest) panel.style.clipPath = '';
  // (their strengths back while their transitions are still off, and the style taken, before the transitions are back:
  // the other way round, each ran a fade of its own from 0.999 back to its rest)
  for (const el of fading) el.style.opacity = '';
  void panel.offsetWidth;
  delete panel.dataset.growing;
  if (bar && !atRest) bar.dataset.riding = 'false';
  if (barContent) barContent.style.opacity = '';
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
      engine.setView(docked() ? 'ambient' : 'hidden');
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
