// A long list of rows of one height draws only the rows near the scroller's view: the rows above and below are space,
// so a library of thousands of songs costs what one screen of it costs. The row height is read from a drawn row (and
// again when the window or the text size changes it).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { form } from '../form';
import { useStore } from '../state';

/** The rows drawn run ahead of the view, the way it scrolls: the browser scrolls the page on its own before the page's
 *  script hears of it (a quick wheel moves the page most of a screen in one frame), so what lies ahead must already be
 *  drawn. The drawn rows are kept while at least AHEAD_VIEWS screens of them lie ahead of the view; once fewer do, they
 *  are drawn again, LEAD_VIEWS screens ahead and BEHIND_VIEWS behind. (4.0.0: kept until the view came within four rows
 *  of their edge, a quick scroll ran past them into blank space before they were drawn again — the listener: the list
 *  did not keep up with the scroll.) A scroll redraws the rows about once a screen, never at every row. */
const AHEAD_VIEWS = 1,
  LEAD_VIEWS = 2,
  BEHIND_VIEWS = 0.75;
/** rows drawn beyond each edge of the view before the way it scrolls is known (on opening, a resize) */
const OVERSCAN = 16;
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
  /** where the scroller was at the last update, and the way it went (1 down, -1 up, 0 not yet known) */
  const motion = useRef({ at: 0, way: 0 });
  /** where the view is now, and the rows drawn changed only when it nears their edge (MARGIN); `measure`: the row's
   *  height read again (a layout read: only when a size changed, never on a scroll) */
  const update = useCallback(
    (measure = false) => {
      const el = box.current;
      if (!el || !on) return;
      const scroller = el.closest<HTMLElement>('[data-scroll]') || document.documentElement;
      if (measure) height.current = strideOf(el, height.current);
      const h = height.current;
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const start = Math.max(0, -top),
        end = start + scroller.clientHeight;
      const first = Math.floor(start / h),
        last = Math.min(count, Math.ceil(end / h)),
        view = Math.max(1, last - first);
      const m = motion.current;
      if (scroller.scrollTop !== m.at) m.way = scroller.scrollTop > m.at ? 1 : -1;
      m.at = scroller.scrollTop;
      const ahead = Math.ceil(view * AHEAD_VIEWS),
        lead = Math.ceil(view * LEAD_VIEWS),
        behind = Math.ceil(view * BEHIND_VIEWS);
      setRange((r) => {
        const inside = r.to <= count && first >= r.from && last <= r.to;
        const room =
          m.way > 0
            ? r.to === count || r.to - last >= ahead
            : m.way < 0
              ? r.from === 0 || first - r.from >= ahead
              : true;
        if (inside && room && !measure) return r;
        if (m.way > 0) return { from: Math.max(0, first - behind), to: Math.min(count, last + lead) };
        if (m.way < 0) return { from: Math.max(0, first - lead), to: Math.min(count, last + behind) };
        return { from: Math.max(0, first - OVERSCAN), to: Math.min(count, last + OVERSCAN) };
      });
    },
    [box, count, on],
  );
  useLayoutEffect(() => {
    if (!on) setRange((r) => (r.from === 0 && r.to === count ? r : { from: 0, to: count }));
    else update(true);
  }, [on, count, update]);
  useEffect(() => {
    const el = box.current;
    if (!el || !on) return;
    const scroller = el.closest<HTMLElement>('[data-scroll]') || window;
    // (on the scroll itself, drawn before the frame is painted: the rows the view moves to are there in the same frame —
    // only when they change, which MARGIN keeps to every dozen rows or so)
    const onScroll = () => flushSync(() => update());
    let frame = 0;
    const resized = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => update(true));
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const resize = new ResizeObserver(resized);
    resize.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', onScroll);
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
  /** The row under a line `along` of the way down the view as it reads it (0: the top, clear of the title bar; 1: its
   *  foot, less a row) — none (-1) without a scroller. */
  const indexAt = useCallback(
    (along: (k: number) => number) => {
      const el = box.current;
      const scroller = el?.closest<HTMLElement>('[data-scroll]');
      if (!el || !scroller) return -1;
      // (the list's own padding above its first row: in a long list its padding is that plus the rows not drawn)
      const h = strideOf(el, height.current),
        pad = (parseFloat(getComputedStyle(el).paddingTop) || 0) - (on ? from * height.current : 0);
      const top = viewTop(scroller),
        bottom = scroller.getBoundingClientRect().bottom,
        room = scroller.scrollHeight - scroller.clientHeight,
        k = room > 0 ? Math.min(1, scroller.scrollTop / room) : 0;
      const line = top + 1 + (bottom - top - h) * along(k);
      return Math.max(0, Math.min(count - 1, Math.floor((line - el.getBoundingClientRect().top - pad) / h)));
    },
    [box, on, count, from],
  );
  /** The row at the top of the view now (for the letter it is filed under). */
  // (the line read: the top of the view at the top of the page, its foot at the end, moving down the view as the page
  // scrolls — read at the top alone, the list ended before its last letters ever came up, 4.0.0-alpha.24)
  const topIndex = useCallback(
    () =>
      Math.max(
        0,
        indexAt((k) => k * k),
      ),
    [indexAt],
  );
  /** The first row clear of the title bar (-1: none to read). */
  const firstIndex = useCallback(() => indexAt(() => 0), [indexAt]);
  return {
    toTop,
    topIndex,
    firstIndex,
    on,
    from,
    to,
    padTop: from * height.current,
    padBottom: (count - to) * height.current,
    reveal,
  };
}

/** On a phone, the song first in view stays first in view when the phone turns (docs/design/phone.md, 转屏的过渡): the
 *  rows' height and what lies above the list differ between the two forms, so the place is read as the list scrolls —
 *  never once the screen has turned and the page not yet taken the other form — and the list put back on it as soon as
 *  the other form is laid out, before it is painted. One list a page: the page's own. */
export function useKeepOnTurn(
  box: RefObject<HTMLElement | null>,
  win: { firstIndex: () => number; toTop: (i: number) => void },
) {
  const portrait = useStore(form, (f) => (f.phone ? f.portrait : null));
  const seen = useRef(-1);
  const { firstIndex, toTop } = win;
  useEffect(() => {
    const scroller = portrait === null ? null : box.current?.closest<HTMLElement>('[data-scroll]');
    if (!scroller) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      // (the screen turned, the page not yet in its other form: what is read now is neither)
      if (innerHeight > innerWidth !== form.get().portrait) return;
      seen.current = firstIndex();
    };
    const later = () => (frame ||= requestAnimationFrame(read));
    read();
    scroller.addEventListener('scroll', later, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', later);
    };
  }, [portrait, box, firstIndex]);
  const was = useRef(portrait);
  useLayoutEffect(() => {
    if (was.current === portrait) return;
    const turned = was.current !== null && portrait !== null;
    was.current = portrait;
    if (turned && seen.current > 0) toTop(seen.current);
  }, [portrait, toTop]);
}
