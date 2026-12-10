// The canvas behind the classic interface: the ground, the library's covers and the frosted glass (home.ts). It
// follows the library, the window's size, the theme, the song's colour and whether it is seen at all.
import { useEffect, useRef } from 'react';
import { lib, ui, useStore, libraryTracks } from '../state';
import { player } from '../playback/player';
import { form } from '../form';
import { HomeBackdrop as Backdrop, type CoverItem } from './home';

/** the part of the most played a cover has to be among to take two cells by two (the poster wall's rule) */
const MOST_PLAYED = 0.15;
const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The library's covers in its own order, each once (a cover is an album's), the favourites' and the most played
 *  taking more room. */
function coverItems(): CoverItem[] {
  const L = lib.get(),
    fav = new Set(L.favorites),
    tracks = libraryTracks(L).filter((t) => t.cover && !t.protected);
  const plays = tracks.map((t) => t.plays || 0).sort((a, b) => b - a),
    top = plays[Math.floor(plays.length * MOST_PLAYED)] || Infinity;
  const out = new Map<string, CoverItem>();
  for (const t of tracks) {
    const big = fav.has(t.id) || (t.plays || 0) >= top,
      had = out.get(t.cover!);
    if (had) had.big ||= big;
    else out.set(t.cover!, { key: t.cover!, big });
  }
  return [...out.values()];
}

export function HomeBackdrop({ className }: { className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const songColor = useStore(player, (x) => {
    const a = x.session?.ambient ?? (x.face?.id === x.id ? x.face.ambient : null);
    return a ? a.cols[0] || a.base : null;
  });
  const hasSong = useStore(player, (x) => !!x.id);
  const layer = useStore(ui, (x) => x.layer);
  const ref = useRef<Backdrop | null>(null);
  const kept = useRef<readonly number[] | null>(null);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const b = new Backdrop(el);
    ref.current = b;
    // (for the tests: what the backdrop shows)
    if (window.__cadenza) window.__cadenza.backdrop = () => b.debug();
    const shell = el.closest<HTMLElement>('[data-layer]') ?? document.documentElement;
    const view = () => {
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
    const covers = () => b.setCovers(coverItems());
    view();
    covers();
    const ro = new ResizeObserver(view);
    ro.observe(document.body);
    const offLib = lib.subscribe((x, y) => {
      if (x.tracks !== y.tracks || x.favorites !== y.favorites || x.added !== y.added) covers();
    });
    const offForm = form.subscribe(view);
    // (the player bar comes with the first song chosen, and goes into the small window)
    const mo = new MutationObserver(view);
    mo.observe(shell, { attributes: true, attributeFilter: ['data-card', 'data-mini'] });
    return () => {
      ro.disconnect();
      mo.disconnect();
      offLib();
      offForm();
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
    const apply = () =>
      b.setState({
        theme: root.dataset.theme === 'dark' ? 'dark' : 'light',
        songColor: kept.current,
        moving: root.dataset.gfx !== 'lite' && !reducedMotion(),
        // (the playing page covers the whole window: nothing under it is drawn while it is up)
        shown: document.visibilityState === 'visible' && layer === 'none',
      });
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-gfx'] });
    document.addEventListener('visibilitychange', apply);
    return () => {
      mo.disconnect();
      document.removeEventListener('visibilitychange', apply);
    };
  }, [songColor, hasSong, layer]);

  return <canvas ref={canvas} className={className} aria-hidden="true" />;
}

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
