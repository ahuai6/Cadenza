// Where the window's foot cuts a song list, the cut is rounded as the list's own end is (4.0.0-alpha.28). The page's
// scroller masks two corners out of its own foot, at the list's left and right edges; the list itself is not clipped.
//
// Why on the scroller: the scroller does not move, so its mask stays at the window's foot by itself while the rows pass
// under it, and the scroll the compositor runs ahead of the page's script can never outrun it. (4.0.0 clipped the list
// with a scroll-driven clip-path; a clip-path is not something Chromium is sure to animate off the page's main thread,
// so a smooth wheel scroll could move the rows ahead of the clip, the more while new rows were being drawn, and the
// list's foot crept down after the window's edge — the listener: the list grew bit by bit instead of scrolling as a whole.)
//
// Under the mask's corners there is only the list or the page's bare ground, which the page does not paint (the wash
// and paper behind it show through either way), so outside a list the corners cut nothing visible.
import { useLayoutEffect, type RefObject } from 'react';

/** the lists on each scroller now (more than one list shares the same column, so the first one gives the edges) */
const lists = new WeakMap<HTMLElement, Set<HTMLElement>>();

function place(scroller: HTMLElement) {
  const list = lists.get(scroller)?.values().next().value;
  if (!list) {
    delete scroller.dataset.footCut;
    return;
  }
  const page = scroller.getBoundingClientRect(),
    box = list.getBoundingClientRect();
  scroller.style.setProperty('--cut-l', `${box.left - page.left}px`);
  scroller.style.setProperty('--cut-r', `${page.right - box.right}px`);
  scroller.dataset.footCut = '';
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
    place(scroller);
    return () => {
      resize.disconnect();
      mine.delete(el);
      place(scroller);
    };
  }, [box]);
}
