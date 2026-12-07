// What lies under a still pointer while a list scrolls under it, marked as it moves. Chromium works out `:hover` again
// only once a wheel's smooth scroll has come to rest (measured 4.1.0 with a real wheel: 70 frames of scrolling, two to
// six changes of the hovered row), so the row under the pointer lagged behind it. While the page scrolls and the pointer
// rests, the element under the pointer and its ancestors carry `data-hot` (hit-tested once a frame), and the root
// carries `data-wheel`: the lists' styles read `[data-hot]` then instead of `:hover`. The pointer's next move hands it
// back to `:hover`.

/** how long after the last scroll the marks are kept (ms): by then the browser has worked out :hover itself */
const REST_MS = 260;

let x = -1,
  y = -1,
  mouse = false,
  frame = 0,
  rest = 0;
const hot = new Set<Element>();

function clear() {
  for (const el of hot) el.removeAttribute('data-hot');
  hot.clear();
  document.documentElement.removeAttribute('data-wheel');
}
function mark() {
  frame = 0;
  const under = document.elementFromPoint(x, y);
  const now = new Set<Element>();
  for (let el: Element | null = under; el && el !== document.body; el = el.parentElement) now.add(el);
  for (const el of hot) if (!now.has(el)) el.removeAttribute('data-hot');
  for (const el of now) if (!hot.has(el)) el.setAttribute('data-hot', '');
  hot.clear();
  for (const el of now) hot.add(el);
}
function scrolled() {
  if (!mouse || x < 0) return;
  document.documentElement.setAttribute('data-wheel', '');
  if (!frame) frame = requestAnimationFrame(mark);
  clearTimeout(rest);
  rest = window.setTimeout(() => {
    cancelAnimationFrame(frame);
    frame = 0;
    clear();
  }, REST_MS);
}
function moved(e: PointerEvent) {
  x = e.clientX;
  y = e.clientY;
  mouse = e.pointerType === 'mouse';
  if (hot.size || frame) {
    cancelAnimationFrame(frame);
    frame = 0;
    clearTimeout(rest);
    clear();
  }
}

let installed = false;
/** Follow the pointer through scrolls (once, for this window). */
export function installScrollHover() {
  if (installed) return;
  installed = true;
  addEventListener('pointermove', moved, { capture: true, passive: true });
  addEventListener('pointerleave', () => ((x = -1), clear()), { passive: true });
  addEventListener('scroll', scrolled, { capture: true, passive: true });
}
