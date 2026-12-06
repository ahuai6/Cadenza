// The interface's own tooltips, in place of the system's: a small card of the floating paper that shows, after a short
// rest of the pointer, either what a control's title says or the whole of a text cut short with an ellipsis (a long
// title, an album, a name). One card for the whole window; nothing of it is drawn until it is needed.
//
// A title attribute is taken over as the pointer first comes to its element (moved to data-tip, so the system's own
// tooltip never shows), and kept as the element's accessible description when it had no name of its own.
import s from './tips.module.css';

/** how long the pointer rests before the card shows, and how soon the next one does while moving from one to another */
const REST_MS = 480,
  NEXT_MS = 90;
/** how far up a cut text may be from the element under the pointer (a row's title inside its cell, inside the row) */
const UP = 4;

let card: HTMLDivElement | null = null,
  owner: HTMLElement | null = null,
  timer = 0,
  shownAt = 0;

function takeTitle(el: HTMLElement) {
  const t = el.getAttribute('title');
  if (t === null) return;
  el.removeAttribute('title');
  if (t.trim()) el.dataset.tip = t;
  else delete el.dataset.tip;
  if (t.trim() && !el.hasAttribute('aria-label') && !el.hasAttribute('aria-description'))
    el.setAttribute('aria-description', t);
}
/** An element whose text is cut short where it is drawn: an ellipsis at its end, lines clamped, or sliding. */
function cut(el: HTMLElement) {
  // (a text that slides because it does not fit says so: Marquee.tsx)
  if (el.hasAttribute('data-cut')) return true;
  if (el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1) return false;
  const st = getComputedStyle(el);
  return (
    (st.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) ||
    (st.webkitLineClamp !== 'none' && st.webkitLineClamp !== '' && el.scrollHeight > el.clientHeight + 1)
  );
}
/** What the card would say for the element under the pointer, and the element it belongs to. */
function tipFor(target: Element | null): { el: HTMLElement; text: string } | null {
  if (!(target instanceof HTMLElement) || target.closest('input, textarea, [contenteditable="true"], [data-no-tip]'))
    return null;
  const titled = target.closest<HTMLElement>('[title], [data-tip]');
  if (titled) {
    takeTitle(titled);
    const text = titled.dataset.tip;
    if (text) return { el: titled, text };
  }
  let el: HTMLElement | null = target;
  for (let i = 0; el && i <= UP; i++, el = el.parentElement) {
    if (el === document.body) break;
    if (cut(el)) {
      const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      return text ? { el, text } : null;
    }
  }
  return null;
}
function place(el: HTMLElement) {
  if (!card) return;
  const r = el.getBoundingClientRect(),
    c = card.getBoundingClientRect(),
    gap = 8,
    edge = 8;
  const below = r.bottom + gap + c.height <= innerHeight - edge;
  const top = below ? r.bottom + gap : Math.max(edge, r.top - gap - c.height);
  const left = Math.max(edge, Math.min(innerWidth - edge - c.width, r.left + r.width / 2 - c.width / 2));
  card.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  card.dataset.side = below ? 'below' : 'above';
}
function show(el: HTMLElement, text: string) {
  card ??= Object.assign(document.createElement('div'), { className: s.tip, role: 'tooltip' });
  if (!card.isConnected) document.body.appendChild(card);
  card.textContent = text;
  card.dataset.on = 'false';
  place(el);
  // (in on the next frame, from its place: never from where the last one was)
  requestAnimationFrame(() => {
    if (card && owner === el) card.dataset.on = 'true';
  });
  shownAt = performance.now();
}
function hide() {
  clearTimeout(timer);
  timer = 0;
  owner = null;
  if (card) card.dataset.on = 'false';
}
/* Rows slide under a resting pointer as a list scrolls, each passed over in turn: asking each whether its text is cut
   reads its layout, a forced layout in every scrolled frame (86 ms of a long list's scroll at 240 Hz, 4.0.0). While the
   list scrolls the pointer's element is only noted, and looked at once the scroll rests. */
const SCROLL_REST_MS = 160;
let scrolledAt = 0,
  noted: Element | null = null,
  rest = 0;
function scrolled() {
  scrolledAt = performance.now();
  hide();
}
function over(e: PointerEvent) {
  if (e.pointerType === 'touch') return;
  if (performance.now() - scrolledAt < SCROLL_REST_MS) {
    noted = e.target as Element;
    clearTimeout(rest);
    rest = window.setTimeout(() => {
      const el = noted;
      noted = null;
      if (el?.isConnected && el.matches(':hover')) consider(el);
    }, SCROLL_REST_MS);
    return;
  }
  consider(e.target as Element);
}
function consider(target: Element) {
  const hit = tipFor(target);
  if (hit?.el === owner) return;
  const wasShowing = card?.dataset.on === 'true' || performance.now() - shownAt < 300;
  hide();
  if (!hit) return;
  owner = hit.el;
  timer = window.setTimeout(
    () => {
      // (still there, still in the page, and nothing pressed meanwhile)
      if (owner === hit.el && hit.el.isConnected) show(hit.el, hit.text);
    },
    wasShowing ? NEXT_MS : REST_MS,
  );
}
function out(e: PointerEvent) {
  if (!owner) return;
  const to = e.relatedTarget as Node | null;
  if (!to || !owner.contains(to)) hide();
}

let installed = false;
/** The tooltips for this window (once). */
export function installTips() {
  if (installed) return;
  installed = true;
  addEventListener('pointerover', over, true);
  addEventListener('pointerout', out, true);
  for (const ev of ['pointerdown', 'keydown', 'blur'] as const) addEventListener(ev, hide, true);
  addEventListener('wheel', scrolled, { capture: true, passive: true });
  addEventListener('scroll', scrolled, { capture: true, passive: true });
}
