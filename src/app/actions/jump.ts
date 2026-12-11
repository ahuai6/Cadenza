// Where a song's menu jumped from (commands/library.ts, track.goAlbum / goArtist): the page it was on, its shelf, the
// page opened on it, the layer over it and how far it was scrolled. The jump's way back (the page's back capsule, Esc,
// the mouse's back button) returns there — it went to the shelf of the page jumped to, the listener's wish, 4.0.0 —
// as long as the page jumped to is still the one shown; once the listener has moved on from it, back is back as usual.
import { tx } from '../../i18n';
import { lib, libraryIndex, libraryTracks, ui, type Page } from '../state';
import { online } from '../online';
import type { Where } from '../commands/registry';
import { turnAtOnce } from '../page-turn';

type View = ReturnType<typeof online.get>['view'];
interface Spot {
  page: Page;
  section: string;
  detail: ReturnType<typeof ui.get>['detail'];
  layer: ReturnType<typeof ui.get>['layer'];
  view: View;
  scroll: number;
  /** the place jumped to (placeOf) */
  target: string;
}
let spot: Spot | null = null;

/** how long a way back keeps trying to scroll the page back to where it was, while the page is still being laid out */
const SCROLL_TRY_MS = 600;

const sheet = () => document.querySelector<HTMLElement>('[data-scroll]');
/** the place shown now, as a jump's target is written */
function placeOf(): string {
  const u = ui.get();
  if (u.layer !== 'none') return 'layer:' + u.layer;
  if (u.page === 'library' && u.detail) return 'lib:' + u.detail.kind + ':' + u.detail.key;
  if (u.page === 'online') return 'online:' + (online.get().view.list?.id ?? '');
  return 'page:' + u.page;
}
const targetOf = (w: Where) => ('key' in w ? 'lib:' + w.kind + ':' + w.key : 'online:');

/** Keeps where the listener is, before a jump to `w`. */
export function rememberSpot(w: Where) {
  const u = ui.get();
  spot = {
    page: u.page,
    section: u.section,
    detail: u.detail,
    layer: u.layer,
    view: online.get().view,
    scroll: sheet()?.scrollTop ?? 0,
    target: targetOf(w),
  };
}

/** the jump this page was reached by, while it is still the page shown */
const live = () => (spot && spot.target === placeOf() ? spot : null);

/** The name of where back returns to, after a jump (null when this page was not reached by one). */
export function jumpBackLabel(): string | null {
  const s = live();
  if (!s) return null;
  if (s.layer === 'np') return tx('s.nowPlaying');
  if (s.layer === 'fx') return tx('s.fxLyrics');
  if (s.page === 'library' && s.detail) {
    if (s.detail.kind === 'playlist')
      return lib.get().playlists.find((p) => p.id === s.detail!.key)?.name || tx('s.playlists');
    const L = lib.get(),
      idx = libraryIndex(libraryTracks(L), L.favorites),
      groups = s.detail.kind === 'album' ? idx.albums : s.detail.kind === 'artist' ? idx.artists : idx.genres;
    return groups.find((g) => g.key === s.detail!.key)?.name || tx('s.library');
  }
  if (s.page === 'library') return tx('s.' + s.section);
  if (s.page === 'online') return s.view.list?.name || tx('s.online');
  return tx('s.' + s.page);
}

/** Back to where a jump was made from, if this page was reached by one; false when it was not. */
export function jumpBack(): boolean {
  const s = live();
  spot = null;
  if (!s) return false;
  online.set({ view: s.view });
  // (back to the poster wall: the library under it is put back as it was at once, the wall coming over it)
  if (s.page === 'wall') turnAtOnce();
  ui.set({ page: s.page, section: s.section, detail: s.detail, layer: s.layer, queue: false });
  // (the page laid out again first — its rows come in as it is drawn: tried until it is long enough or the time is up)
  const until = performance.now() + SCROLL_TRY_MS;
  const put = () => {
    const el = sheet();
    if (!el) return;
    el.scrollTop = s.scroll;
    if (Math.abs(el.scrollTop - s.scroll) > 1 && performance.now() < until) requestAnimationFrame(put);
  };
  requestAnimationFrame(put);
  return true;
}
