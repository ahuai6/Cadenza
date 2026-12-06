// Where the window's foot cuts a song list, the cut is rounded as the list's own end is (4.0.0-alpha.28). The page's
// scroller masks two corners out of its own foot, at the list's left and right edges; the list itself is not clipped.
//
// Why on the scroller: the scroller does not move, so its mask stays at the window's foot by itself while the rows pass
// under it, and the scroll the compositor runs ahead of the page's script can never outrun it. (4.0.0 clipped the list
// with a scroll-driven clip-path; a clip-path is not something Chromium is sure to animate off the page's main thread,
// so a smooth wheel scroll could move the rows ahead of the clip, the more while new rows were being drawn, and the
// list's foot crept down after the window's edge — the listener: the list grew bit by bit instead of scrolling as a whole.)
//
// The corners are cut only while a list crosses the foot: what lies there otherwise — a shelf's grey block above the
// list, the window short (a phone on its side) — would show a corner bitten out of it (2026-12-07, the listener). An
// IntersectionObserver whose root is a thin band along the scroller's foot says when a list enters and leaves it, so
// nothing is read as the page scrolls.
import { useLayoutEffect, type RefObject } from 'react';

/** the lists on each scroller now (more than one list shares the same column, so the first one gives the edges) */
const lists = new WeakMap<HTMLElement, Set<HTMLElement>>();
/** the lists crossing their scroller's foot now */
const crossing = new WeakSet<HTMLElement>();
/** the band along the scroller's foot a list must reach into: its lowest hundredth (the root's top drawn down by the
 *  rest of its height) */
const FOOT_BAND = '-99% 0px 0px 0px';

function place(scroller: HTMLElement) {
  const list = [...(lists.get(scroller) ?? [])].find((l) => crossing.has(l));
  if (!list) {
    delete scroller.dataset.footCut;
    delete scroller.dataset.footRail;
    return;
  }
  const page = scroller.getBoundingClientRect(),
    box = list.getBoundingClientRect();
  scroller.style.setProperty('--cut-l', `${box.left - page.left}px`);
  scroller.style.setProperty('--cut-r', `${page.right - box.right}px`);
  scroller.dataset.footCut = '';
  // (the letter rail beside the list, cut by the same foot: its own two corners, at its own radius — 2026-12-07, the
  // listener: cut straight, the rail's foot read as broken off under the player bar)
  const rail = list.parentElement?.querySelector<HTMLElement>('[data-foot-rail]');
  if (rail) {
    const r = rail.getBoundingClientRect();
    scroller.style.setProperty('--rail-l', `${page.right - r.left}px`);
    scroller.style.setProperty('--rail-r', `${page.right - r.right}px`);
    scroller.dataset.footRail = '';
  } else delete scroller.dataset.footRail;
}

/** Round the window's foot where it cuts the list in `box`. Its edges are read only when a size changes, never on a
 *  scroll (the list's left and right do not move as the page scrolls). */
export function useFootCut(box: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = box.current;
    const scroller = el?.closest<HTMLElement>('[data-scroll]');
    if (!el || !scroller) return;
    let mine = lists.get(scroller);
    if (!mine) lists.set(scroller, (mine = new Set()));
    mine.add(el);
    const resize = new ResizeObserver(() => place(scroller));
    resize.observe(el);
    resize.observe(scroller);
    const foot = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) crossing.add(el);
        else crossing.delete(el);
        place(scroller);
      },
      { root: scroller, rootMargin: FOOT_BAND },
    );
    foot.observe(el);
    place(scroller);
    return () => {
      resize.disconnect();
      foot.disconnect();
      crossing.delete(el);
      mine.delete(el);
      place(scroller);
    };
  }, [box]);
}
