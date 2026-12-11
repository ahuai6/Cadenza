// The canvas behind the classic interface: the ground, the library's covers and the frosted glass (home.ts). It
// follows the library, the window's size, the theme, the song's colour and whether it is seen at all.
import { bootShown } from '../boot-mask';
import { useEffect, useRef } from 'react';
import { lib, ui, useStore, libraryTracks, libraryIndex, trackOf } from '../state';
import { player } from '../playback/player';
import { form } from '../form';
import { engine } from '../playback/stage';
import { HomeBackdrop as Backdrop, type CoverItem } from './home';
import { refreshSpread } from '../layers';

/** the part of the most played a cover has to be among to take two cells by two (the poster wall's rule) */
const MOST_PLAYED = 0.15;
const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The backdrop drawing now, for the poster wall that works it (one at a time: the classic interface's). */
let active: Backdrop | null = null;
const waiting = new Set<(b: Backdrop | null) => void>();
export function onBackdrop(f: (b: Backdrop | null) => void) {
  waiting.add(f);
  f(active);
  return () => void waiting.delete(f);
}
function setActive(b: Backdrop | null) {
  active = b;
  for (const f of waiting) f(b);
}

/** The covers of a list (the poster wall's source: all, the favourites, a playlist; the library elsewhere), in its own
 *  order, each once (a cover is an album's), the favourites' and the most played taking more room. */
function coverItems(from = 'all'): CoverItem[] {
  const L = lib.get(),
    fav = new Set(L.favorites),
    all = libraryTracks(L),
    idx = libraryIndex(all, L.favorites),
    listed =
      from === 'all'
        ? all
        : (from === 'fav' ? L.favorites : (L.playlists.find((p) => p.id === from)?.tracks ?? []))
            .map((id) => idx.byId.get(id) ?? trackOf(id))
            .filter((t): t is NonNullable<typeof t> => !!t),
    tracks = listed.filter((t) => t.cover && !t.protected);
  // (each cover's album, for the wall: the library's own key for it, as its album page has it)
  const albumOf = new Map<string, { key: string; name: string; artist: string }>();
  for (const g of idx.albums)
    for (const t of g.tracks)
      if (!albumOf.has(t.id)) albumOf.set(t.id, { key: g.key, name: g.name, artist: g.artist || '' });
  const plays = tracks.map((t) => t.plays || 0).sort((a, b) => b - a),
    top = plays[Math.floor(plays.length * MOST_PLAYED)] || Infinity;
  const out = new Map<string, CoverItem>();
  for (const t of tracks) {
    const big = fav.has(t.id) || (t.plays || 0) >= top,
      had = out.get(t.cover!);
    if (had) had.big ||= big;
    else out.set(t.cover!, { key: t.cover!, big, album: albumOf.get(t.id) });
  }
  return [...out.values()];
}

export function HomeBackdrop({ className }: { className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ambient = useStore(player, (x) => x.session?.ambient ?? (x.face?.id === x.id ? x.face.ambient : null));
  const songColor = ambient ? ambient.cols[0] || ambient.base : null;
  const hasSong = useStore(player, (x) => !!x.id),
    playing = useStore(player, (x) => x.playing),
    phase = useStore(player, (x) => x.phase);
  const palette = useRef<readonly (readonly number[])[]>([]);
  const layer = useStore(ui, (x) => x.layer);
  const ref = useRef<Backdrop | null>(null);
  const kept = useRef<readonly number[] | null>(null);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const b = new Backdrop(el);
    ref.current = b;
    setActive(b);
    // (for the tests: what the backdrop shows)
    if (window.__cadenza) window.__cadenza.backdrop = () => b.debug();
    const shell = el.closest<HTMLElement>('[data-layer]') ?? document.documentElement;
    const view = () => {
      // (the same centre under the poster wall as beside it: the covers stay where they were as the glass goes)
      const end = dockWidth(shell),
        mark = document.querySelector<HTMLElement>('[data-mark]')?.getBoundingClientRect(),
        f = form.get();
      b.setView({
        w: innerWidth,
        h: innerHeight,
        end,
        portraitPhone: f.phone && f.portrait,
        mark: mark && mark.width ? { x: mark.left + mark.width / 2, y: mark.top + mark.height / 2 } : null,
      });
    };
    const covers = () => b.setCovers(coverItems(ui.get().page === 'wall' ? ui.get().wallSource : 'all'));
    view();
    covers();
    // the startup mask clears once the first screen of covers is drawn — at once with none to draw (an empty library,
    // once it is read, or no WebGL to draw them with)
    const offSettled = b.onSettled(() => {
      document.documentElement.dataset.bootBy = 'covers';
      bootShown();
    });
    // (asked again only as the library is first read or its songs change: not at each of its other changes)
    const bare = () => {
      if (!b.debug().ok || (lib.get().loaded && !coverItems('all').length)) bootShown();
    };
    bare();
    const offBare = lib.subscribe((x, y) => {
      if (x.loaded !== y.loaded || x.tracks !== y.tracks) bare();
    });
    const ro = new ResizeObserver(view);
    ro.observe(document.body);
    const offLib = lib.subscribe((x, y) => {
      if (x.tracks !== y.tracks || x.favorites !== y.favorites || x.added !== y.added) covers();
    });
    const offForm = form.subscribe(view);
    // the poster wall: its own list of covers, the whole window, the glass gone
    const offUi = ui.subscribe((x, y) => {
      if (x.page !== y.page || x.wallSource !== y.wallSource) covers();
      if (x.page !== y.page || x.wallLayout !== y.wallLayout) {
        view();
        b.setWall(x.page === 'wall', wallMode(x.wallLayout));
        // (the player bar's picture is not drawn under the wall: it is the interface, and the wall has none)
        refreshSpread();
      }
    });
    b.setWall(ui.get().page === 'wall', wallMode(ui.get().wallLayout));
    // the song's beat and level, as the engine ticks (its pulse and level, its beats so far — half a second a beat
    // until a rhythm map is there)
    const offTick = engine.on('tick', (p) => {
      if (p.playing) b.setRhythm(p.rs ? p.rs.bt : p.t * 2, p.rs?.pulse ?? 0, p.rs?.level ?? 0);
    });
    // the pointer, for the lean (a desktop's mouse only: a touch is not a gaze)
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') b.setPointer(e.clientX, e.clientY);
    };
    addEventListener('pointermove', onMove, { passive: true });
    // (the player bar comes with the first song chosen, and goes into the small window)
    const mo = new MutationObserver(view);
    mo.observe(shell, { attributes: true, attributeFilter: ['data-card', 'data-mini'] });
    return () => {
      offSettled();
      offBare();
      ro.disconnect();
      mo.disconnect();
      offLib();
      offForm();
      offUi();
      offTick();
      setActive(null);
      removeEventListener('pointermove', onMove);
      b.dispose();
      if (window.__cadenza) delete window.__cadenza.backdrop;
      ref.current = null;
    };
  }, []);

  useEffect(() => {
    const b = ref.current;
    if (!b) return;
    const root = document.documentElement;
    // (between two songs there is no colour for a moment: the last one is kept until there is no song at all)
    if (songColor) kept.current = songColor;
    else if (!hasSong) kept.current = null;
    if (ambient) palette.current = ambient.cols.length ? ambient.cols : [ambient.base];
    else if (!hasSong) palette.current = [];
    const apply = () =>
      b.setState({
        theme: root.dataset.theme === 'dark' ? 'dark' : 'light',
        songColor: kept.current,
        moving: root.dataset.gfx !== 'lite' && !reducedMotion(),
        // (the playing page covers the whole window: nothing under it is drawn while it is up)
        shown: document.visibilityState === 'visible' && layer === 'none',
        song: hasSong,
        playing,
        between: phase === 'preparing' || phase === 'buffering' || phase === 'ended',
        palette: palette.current,
        parallax: !form.get().phone && root.dataset.gfx !== 'lite' && !reducedMotion(),
      });
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-gfx'] });
    document.addEventListener('visibilitychange', apply);
    return () => {
      mo.disconnect();
      document.removeEventListener('visibilitychange', apply);
    };
  }, [ambient, songColor, hasSong, playing, phase, layer]);

  return <canvas ref={canvas} className={className} aria-hidden="true" />;
}

/** the wall's way of laying the covers, from the one kept (the old wall's grid and gallery are the collage now) */
const wallMode = (k: string) => (k === 'drift' ? 'drift' : k === 'collage' ? 'collage' : 'auto');

/** the player bar's width and its distance from the window's edge, as the shell's style gives them (CSS px:
 *  --float-end is a calc() of other properties, read through a box sized by it) */
function dockWidth(shell: HTMLElement): number {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;width:var(--float-end, 0px)';
  shell.append(probe);
  const w = probe.getBoundingClientRect().width;
  probe.remove();
  return w;
}
