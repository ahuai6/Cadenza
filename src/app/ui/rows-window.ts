// A long list of rows of one height draws only the rows near the scroller's view: the rows above and below are space,
// so a library of thousands of songs costs what one screen of it costs. The row height is read from a drawn row (and
// again when the window or the text size changes it).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** rows drawn beyond each edge of the view, so a quick scroll does not show blank space before they are drawn */
const OVERSCAN = 12;
/** fewer rows than this are always all drawn (cheap, and every row stays reachable by find-in-page and tabbing) */
export const WINDOW_MIN = 160;
/** the height assumed for a row before one is measured (px; the songs' rows: 72 px and 4 px padding) */
const FIRST_GUESS = 80;

/** A row's step down the list: its height and the list's gap between rows (what the space above the drawn rows is
 *  counted in — a height alone left the drawn rows a gap's worth lower for every row above them). */
function strideOf(list: HTMLElement, fallback: number) {
  const row = list.querySelector<HTMLElement>('[role="listitem"]');
  if (!row || row.offsetHeight <= 0) return fallback;
  return row.offsetHeight + (parseFloat(getComputedStyle(list).rowGap) || 0);
}
/** The top of what the page's scroller shows clear of the title bar over it (its scroll padding). */
export function viewTop(scroller: HTMLElement) {
  return scroller.getBoundingClientRect().top + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);
}

export function useRowsWindow(count: number, enabled: boolean, box: RefObject<HTMLElement | null>) {
  const on = enabled && count >= WINDOW_MIN;
  const [range, setRange] = useState({ from: 0, to: on ? Math.min(count, 2 * OVERSCAN) : count });
  const height = useRef(FIRST_GUESS);
  const update = useCallback(() => {
    const el = box.current;
    if (!el || !on) return;
    const scroller = el.closest<HTMLElement>('[data-scroll]') || document.documentElement;
    height.current = strideOf(el, height.current);
    const h = height.current;
    const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const start = Math.max(0, -top),
      end = start + scroller.clientHeight;
    const from = Math.max(0, Math.floor(start / h) - OVERSCAN),
      to = Math.min(count, Math.ceil(end / h) + OVERSCAN);
    setRange((r) => (r.from === from && r.to === to ? r : { from, to }));
  }, [box, count, on]);
  useLayoutEffect(() => {
    if (!on) setRange((r) => (r.from === 0 && r.to === count ? r : { from: 0, to: count }));
    else update();
  }, [on, count, update]);
  useEffect(() => {
    const el = box.current;
    if (!el || !on) return;
    const scroller = el.closest<HTMLElement>('[data-scroll]') || window;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    scroller.addEventListener('scroll', later, { passive: true });
    const resize = new ResizeObserver(later);
    resize.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', later);
      resize.disconnect();
    };
  }, [box, on, update]);
  const from = on ? Math.min(range.from, count) : 0,
    to = on ? Math.min(range.to, count) : count;
  /** Scroll so that row `i` is in the middle of the view (it is then drawn). */
  const reveal = useCallback(
    (i: number) => {
      const el = box.current;
      if (!el) return;
      const scroller = el.closest<HTMLElement>('[data-scroll]');
      if (!scroller) return;
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      scroller.scrollTop = top + i * height.current - scroller.clientHeight / 2 + height.current / 2;
      update();
    },
    [box, update],
  );
  /** Scroll so that row `i` is the first one clear of the title bar. */
  const toTop = useCallback(
    (i: number) => {
      const el = box.current;
      const scroller = el?.closest<HTMLElement>('[data-scroll]');
      if (!el || !scroller) return;
      const h = (height.current = strideOf(el, height.current));
      const drawn = !on || (i >= from && i < to);
      const row = drawn ? el.querySelectorAll<HTMLElement>('[role="listitem"]')[i - from] : null;
      const at = row ? row.getBoundingClientRect().top : el.getBoundingClientRect().top + i * h;
      scroller.scrollTop += at - viewTop(scroller);
      update();
    },
    [box, on, from, to, update],
  );
  /** The row at the top of the view now (for the letter it is filed under). */
  const topIndex = useCallback(() => {
    const el = box.current;
    const scroller = el?.closest<HTMLElement>('[data-scroll]');
    if (!el || !scroller) return 0;
    const h = strideOf(el, height.current),
      pad = on ? 0 : parseFloat(getComputedStyle(el).paddingTop) || 0;
    // (the line read: the top of the view at the top of the page, its foot at the end, moving down the view as the
    // page scrolls — read at the top alone, the list ended before its last letters ever came up, 4.0.0-alpha.24)
    const top = viewTop(scroller),
      bottom = scroller.getBoundingClientRect().bottom,
      room = scroller.scrollHeight - scroller.clientHeight,
      k = room > 0 ? Math.min(1, scroller.scrollTop / room) : 0;
    const line = top + 1 + (bottom - top - h) * k * k;
    return Math.max(0, Math.min(count - 1, Math.floor((line - el.getBoundingClientRect().top - pad) / h)));
  }, [box, on, count]);
  return {
    toTop,
    topIndex,
    on,
    from,
    to,
    padTop: from * height.current,
    padBottom: (count - to) * height.current,
    reveal,
  };
}
