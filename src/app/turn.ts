// A phone turned (docs/design/phone.md, 转屏的过渡). The window itself turns under the system's crossfade (the app's
// rotationAnimation) and the page is laid out at once in the other form; then the page plays the move between the two
// itself. Upright is one page, on its side the book lies open:
//   the playing page, turned on its side: the cover's page comes from the middle of the screen to the left half while
//     the right page unfolds from the spine (the edge between the two), its words coming in with it; turned back
//     upright, the cover comes back to the middle from where the left page was, the lyrics under it coming in;
//   the library, turned on its side: the block above the row of places comes down into the screen's foot, where the bar
//     lies on a phone's short screen, as the places come in at the top; turned back upright, the bar rises to above the
//     row of places, which comes up from under the screen's edge.
// The bar along the playing page's foot and the library's own list do not move (the list keeps its first song in view:
// ui/rows-window.ts; the lyrics keep their line: ui/NpLyrics.tsx).
//
// One spring, the playing page's own (layers.ts: about 420 ms, no overshoot). Turned again half way, the other move
// starts as far along as this one had left to go, with its speed: the parts go back the way they came. Nothing is laid
// out while it moves — the ends are measured as it starts, it writes only transforms, clips and opacities, and it
// leaves no style behind. With reduced motion, the other form is simply there.
import { Drive, reduced } from './motion';
import { form } from './form';
import { refs } from './layers';
import { engine } from './playback/stage';
import { ui } from './state';

/** a part of the move: drawn at k, from 0 (as the move starts) to 1 (at rest, its own style back) */
type Part = (k: number) => void;
let parts: Part[] = [];
/** the elements written to, given back their own style when the move ends or is dropped */
let touched: HTMLElement[] = [];

/** The playing page's spring (layers.ts np): critically damped, at rest in about --t-panel. */
const drive = new Drive(1, (x) => draw(x), { stiffness: 210, damping: 29 });

/** how much of the move the words on what comes in wait before they start to show */
const WORDS_FROM = 0.3;
/** how far the block stood above the screen's foot upright: the row of places under it (CSS px; Shell.module.css
 *  --foot-h less the navigation bar's room) */
const FOOT_UPRIGHT = 64;
/** how far the places in the title bar come down as they come in (CSS px) */
const PLACES_RISE = 8;
const ease = (k: number, a: number) => {
  const u = Math.max(0, Math.min(1, (k - a) / (1 - a)));
  return u * u * (3 - 2 * u);
};

function draw(x: number) {
  if (x >= 1) {
    release();
    return;
  }
  for (const p of parts) p(x);
}

/** Every element written to gets its own style back. */
function release() {
  for (const el of touched) {
    el.style.transform = '';
    el.style.clipPath = '';
    el.style.opacity = '';
    el.style.willChange = '';
  }
  touched = [];
  parts = [];
}

const touch = (el: HTMLElement, will: string) => {
  touched.push(el);
  el.style.willChange = will;
  return el;
};

/** The playing page in the form it now has: the cover's page and the lyrics' page. */
function pageParts(open: boolean): Part[] {
  const np = refs.np;
  const left = np?.querySelector<HTMLElement>('[data-leaf="left"]');
  const right = np?.querySelector<HTMLElement>('[data-leaf="right"]');
  if (!left || !right) return [];
  const W = innerWidth;
  const l = left.getBoundingClientRect();
  if (l.width < 8) return [];
  touch(left, 'transform');
  touch(right, open ? 'clip-path, opacity' : 'opacity');
  // (open: from the middle of the screen; closed: from where the left page's middle was, a quarter of the way in)
  const dx = open ? W / 2 - (l.left + l.width / 2) : -W / 4;
  return [
    (k) => (left.style.transform = `translate3d(${(dx * (1 - k)).toFixed(2)}px, 0, 0)`),
    open
      ? (k) => {
          // (the right page unfolds from its edge at the spine: what is past the fold is not there yet)
          right.style.clipPath = `inset(0 ${((1 - k) * 100).toFixed(2)}% 0 0)`;
          right.style.opacity = ease(k, WORDS_FROM).toFixed(3);
        }
      : (k) => (right.style.opacity = ease(k, WORDS_FROM).toFixed(3)),
  ];
}

/** The library's player bar in the form it now has: on its side the bar along the screen's foot (a phone's 360 px of
 *  height takes the narrow window's arrangement), the places moved up into the title bar; upright the block above the
 *  row of places at the foot. */
function barParts(open: boolean): Part[] {
  const dock = refs.dock;
  if (!dock) return [];
  const d = dock.getBoundingClientRect();
  if (d.width < 8 || d.height < 8) return [];
  // (only the bar's place moves: what is on it is the playing page's to fade — layers.ts writes the bar's content as
  // the page opens and closes, and again on a resize, which a phone on its side has twice: turned, then its margins)
  touch(dock, 'transform');
  if (open) {
    // (the block comes down into the foot where the places were; the places come in at the top)
    const places = document.querySelector<HTMLElement>('[data-test="places"]');
    if (places) touch(places, 'opacity, transform');
    return [
      (k) => (dock.style.transform = `translate3d(0, ${(-FOOT_UPRIGHT * (1 - k)).toFixed(2)}px, 0)`),
      (k) => {
        if (!places) return;
        places.style.opacity = ease(k, WORDS_FROM).toFixed(3);
        places.style.transform = `translate3d(0, ${(-PLACES_RISE * (1 - k)).toFixed(2)}px, 0)`;
      },
    ];
  }
  // (the bar rises from the foot to above the row of places, which comes up from under the screen's edge)
  const foot = document.querySelector<HTMLElement>('[data-test="foot-places"]');
  const footH = foot?.getBoundingClientRect().height || FOOT_UPRIGHT;
  if (foot) touch(foot, 'transform');
  return [
    (k) => (dock.style.transform = `translate3d(0, ${(footH * (1 - k)).toFixed(2)}px, 0)`),
    (k) => foot && (foot.style.transform = `translate3d(0, ${(footH * (1 - k)).toFixed(2)}px, 0)`),
  ];
}

/** The page has just been laid out in the other form (`portrait`): play the move into it. */
function turned(portrait: boolean) {
  // (a move under way: the new one starts as far along as it had left to go, carrying its speed)
  const was = drive.x,
    speed = drive.v;
  release();
  if (reduced()) {
    drive.jump(1);
    return;
  }
  const open = !portrait;
  const layer = ui.get().layer;
  parts = layer === 'np' && engine.view !== 'effect' ? pageParts(open) : layer === 'none' ? barParts(open) : [];
  if (!parts.length) {
    release();
    drive.jump(1);
    return;
  }
  drive.jump(was < 1 ? 1 - was : 0);
  drive.v = was < 1 ? -speed : 0;
  void drive.to(1);
}

/** Follow the phone's turns for as long as the page lives; returns the function that stops. */
export function bindTurn(): () => void {
  let frame = 0;
  const offForm = form.subscribe((now, before) => {
    if (!now.phone || !before.phone || now.portrait === before.portrait) return;
    // (the form is told before the page takes it — the root's attribute, then React's render in a microtask: measured
    // in this frame's animation callbacks, after both and before it is painted)
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => turned(now.portrait));
  });
  // (the page opened, closed or swapped in the middle of a move: what moves is not there any more, it ends at once)
  const offUi = ui.subscribe((now, before) => {
    if (now.layer !== before.layer && parts.length) drive.jump(1);
  });
  return () => {
    cancelAnimationFrame(frame);
    offForm();
    offUi();
    drive.jump(1);
  };
}
