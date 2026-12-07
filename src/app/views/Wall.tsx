// The poster wall: every song of a chosen list as a poster, laid out three ways (a fourth kept aside).
//   grid    — even rows, the calm way to browse
//   mosaic  — a dense collage; favourites and the most played take larger tiles
//   gallery — one poster at a time on a curved 3D shelf (wheel, drag or arrow keys); hidden for now, see HIDDEN
//   drift   — columns gliding slowly at different speeds, an ambient display for a second screen
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { tx } from '../../i18n';
import { coverUrl, type Track } from '../bridge';
import { ui, lib, useStore, useIndex, keep, songOf, libraryTracks } from '../state';
import { player, playIds } from '../playback/player';
import { Icon } from '../ui/icons';
import { Button, Seg, Empty, Dropdown } from '../ui/kit';
import { LiveEq } from '../ui/LiveEq';
import { hashStr } from '../../core/rng';
import s from './Wall.module.css';

const LAYOUTS: [string, string, string][] = [
  ['grid', 's.wall.grid', 'grid'],
  ['mosaic', 's.wall.mosaic', 'wall'],
  ['flow', 's.wall.flow', 'flow'],
  ['drift', 's.wall.drift', 'drift'],
];
// The gallery is kept but not offered (4.1.0): its 3D shelf is too heavy to scroll smoothly on a large library, and it
// comes back once it draws for less. A wall left on it opens as the default.
const HIDDEN = new Set(['flow']);
const SHOWN = LAYOUTS.filter(([k]) => !HIDDEN.has(k));
const DEFAULT_LAYOUT = 'mosaic';
const h01 = (x: string) => (hashStr(x) >>> 0) / 4294967295;
/** the posters that rise in one after another as the wall opens (about a screen's worth); the rest stand at once */
const RISERS = 48;
/** posters drawn at first, and added each time the wall's end comes near (a few screens' worth) */
const POSTER_PAGE = 240;
/** how far before the drawn end the next posters are added (px) */
const POSTER_AHEAD = 1600;

export function PosterWall() {
  const tracks = useStore(lib, libraryTracks),
    favorites = useStore(lib, (x) => x.favorites),
    playlists = useStore(lib, (x) => x.playlists);
  const idx = useIndex(),
    stored = useStore(ui, (x) => x.wallLayout),
    layout = SHOWN.some(([k]) => k === stored) ? stored : DEFAULT_LAYOUT,
    source = useStore(ui, (x) => x.wallSource);
  const songsOf = useCallback(
    (from: string) => {
      const ids =
        from === 'all'
          ? tracks.map((t) => t.id)
          : from === 'fav'
            ? favorites
            : (playlists.find((p) => p.id === from) || { tracks: [] }).tracks;
      return ids.map((id) => songOf(idx, id)).filter((t): t is Track => !!t && !t.protected);
    },
    [tracks, favorites, playlists, idx],
  );
  const list = useMemo(() => songsOf(source), [songsOf, source]);
  // A wall opened on a list with nothing to show (all songs on a phone whose songs are all online, an emptied list)
  // shows the first list that has songs instead — all, the favourites, then the lists in order — rather than an empty
  // page. Only for the wall as it opens: a list chosen here stays chosen, empty or not. The choice kept for next time is
  // left as it was, so the wall goes back to it once it has songs.
  const picked = useRef(false);
  useEffect(() => {
    if (picked.current || list.length) return;
    const other = ['all', 'fav', ...playlists.map((p) => p.id)].find((k) => k !== source && songsOf(k).length);
    if (other) ui.set({ wallSource: other });
  }, [list, source, playlists, songsOf]);
  const play = useCallback(
    (t: Track) => {
      const ids = list.map((x) => x.id);
      playIds(ids, ids.indexOf(t.id));
    },
    [list],
  );
  // (the song playing, asked once here and handed to its poster: each poster asking the player itself was two
  // listeners a poster — thousands on a large library, every one run on each change of the player — 4.0.0-alpha.41)
  const now = useStore(player, (x) => (x.playing ? x.id : null));
  const plays = useMemo(() => {
    const v = list.map((t) => t.plays).sort((a, b) => b - a);
    return v[Math.floor(v.length * 0.15)] || Infinity;
  }, [list]);
  return (
    <div className={s.wall}>
      <header className={s.head}>
        <div className={s.title} title={tx('s.wall.help')}>
          <h1 className="display">{tx('s.wall')}</h1>
          <p className={s.facts}>
            {[
              source === 'all'
                ? tx('s.wall.all')
                : source === 'fav'
                  ? tx('s.favorites')
                  : playlists.find((p) => p.id === source)?.name || '',
              tx('s.tracks', { n: list.length }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <label className={s.sel}>
          <span className="kicker">{tx('s.wall.source')}</span>
          <Dropdown
            label={tx('s.wall.source')}
            value={source}
            onChange={(v) => {
              picked.current = true;
              ui.set({ wallSource: v });
              keep('wallSource', v);
            }}
            options={[
              ['all', tx('s.wall.all')],
              ['fav', tx('s.favorites')],
              ...playlists.map((p) => [p.id, p.name] as [string, string]),
            ]}
          />
        </label>
        <Seg
          role="tablist"
          fit
          size="sm"
          value={layout}
          label={tx('s.wall.layout')}
          onChange={(v) => {
            ui.set({ wallLayout: v });
            keep('wallLayout', v);
          }}
          options={SHOWN.map(([k, l, ic]) => [k, tx(l), ic])}
        />
        <span className={s.help}>{tx('s.wall.help')}</span>
      </header>
      {!list.length ? (
        <Empty title={tx('s.empty.results')} icon="wall" />
      ) : layout === 'flow' ? (
        <Gallery list={list} play={play} />
      ) : layout === 'drift' ? (
        <Drift list={list} play={play} />
      ) : (
        <Posters
          key={layout + ':' + source}
          list={list}
          mosaic={layout === 'mosaic'}
          favorites={favorites}
          plays={plays}
          play={play}
          now={now}
        />
      )}
    </div>
  );
}
/** The wall as a grid or a mosaic: the first posters drawn at once, more each time its end comes near. A wall of
 *  thousands drawn whole was laid out whole — the mosaic's dense placement grows faster than the posters do, more than
 *  a second's frame on opening (4.0.0-alpha.41) — where a few screens of it are all anyone sees at a time. */
function Posters({
  list,
  mosaic,
  favorites,
  plays,
  play,
  now,
}: {
  list: Track[];
  mosaic: boolean;
  favorites: string[];
  plays: number;
  play: (t: Track) => void;
  now: string | null;
}) {
  const [count, setCount] = useState(POSTER_PAGE),
    end = useRef<HTMLDivElement>(null);
  const fav = useMemo(() => new Set(favorites), [favorites]);
  const more = count < list.length;
  useEffect(() => {
    const el = end.current;
    if (!el || !more) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) setCount((c) => c + POSTER_PAGE);
      },
      // (the page's own scroller as the root: against the window, the margin ahead is cut off by the scroller's edge)
      { root: el.closest('[data-scroll]'), rootMargin: `0px 0px ${POSTER_AHEAD}px 0px` },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [more, count]);
  return (
    <>
      <div className={mosaic ? s.mosaic : s.grid}>
        {list.slice(0, count).map((t, i) => {
          const big = mosaic && (fav.has(t.id) || t.plays >= plays || h01(t.id) > 0.86) ? 2 : 1;
          return (
            <Poster key={t.id} t={t} play={play} span={big} rise={i < RISERS ? i * 14 : null} now={t.id === now} />
          );
        })}
      </div>
      {more && <div ref={end} aria-hidden="true" />}
    </>
  );
}
// (`rise`: its delay in the opening wave, or null for one beyond the first screen, which stands at once: all of them
// rising, a large library ran thousands of animations at the same moment — 4.0.0-alpha.41)
const Poster = memo(function Poster({
  t,
  play,
  span = 1,
  rise,
  now,
}: {
  t: Track;
  play: (t: Track) => void;
  span?: number;
  rise: number | null;
  now: boolean;
}) {
  return (
    <button
      type="button"
      className={s.poster}
      data-span={span}
      data-rise={rise != null || undefined}
      style={rise ? { animationDelay: `${rise}ms` } : undefined}
      onClick={() => play(t)}
      title={`${t.title} — ${t.artist}`}
    >
      {t.cover ? (
        <img src={coverUrl(t.cover, span > 1)} alt="" loading="lazy" decoding="async" draggable={false} />
      ) : (
        <span className={s.ph}>
          <Icon n="note" size={28} />
        </span>
      )}
      {now && (
        <span className={s.now}>
          <LiveEq />
        </span>
      )}
      <span className={s.cap}>
        <b>{t.title}</b>
        <small>{t.artist}</small>
      </span>
    </button>
  );
});
/** the posters drawn either side of where the gallery is (beyond them they have faded out of sight) */
const GALLERY_REACH = 9;
// the gallery: a position that eases toward the chosen poster; every poster is placed from its distance to it. Only the
// posters within reach of the position are drawn and placed — a gallery of thousands of songs drew and restyled every
// one of them each frame (4.0.0-alpha.23)
function Gallery({ list, play }: { list: Track[]; play: (t: Track) => void }) {
  const [i, setI] = useState(() =>
    Math.max(
      0,
      list.findIndex((t) => t.id === player.get().id),
    ),
  );
  const pos = useRef(i),
    raf = useRef(0),
    box = useRef<HTMLDivElement>(null),
    els = useRef(new Map<number, HTMLButtonElement>()),
    // (the poster the moving position is nearest: the drawn range follows it as well as the chosen one)
    [near, setNear] = useState(i),
    drag = useRef<{ x: number; s: number; on: boolean } | null>(null),
    dragged = useRef(0);
  const n = list.length,
    target = useRef(i);
  // (one ref callback per poster, kept: made anew on each render, every drawn poster was let go and taken again — and
  // placed again, the whole shelf each time — on every render, which the moving position asks for as it passes a poster)
  const refs = useRef(new Map<number, (el: HTMLButtonElement | null) => void>());
  const refOf = (k: number) => {
    let f = refs.current.get(k);
    if (!f) {
      f = (el) => {
        if (el) {
          els.current.set(k, el);
          // (placed as it is drawn: a poster coming into reach never shows a frame at the middle)
          placeNow.current();
        } else els.current.delete(k);
      };
      refs.current.set(k, f);
    }
    return f;
  };
  const wake = useRef(() => {});
  const placeNow = useRef(() => {});
  const go = (k: number) => {
    target.current = Math.max(0, Math.min(n - 1, k));
    setI(Math.round(target.current));
    wake.current();
  };
  useEffect(() => {
    // (eased by time, not by frames — the same pace at 60, 144 or 240 Hz — and resting once there: no frame is spent on
    // a gallery that is not moving; a choice, a drag or a new size wakes it)
    let last = 0;
    let w = box.current ? box.current.clientWidth : 1200;
    const place = () => {
      els.current.forEach((el, k) => {
        const d = k - pos.current,
          ad = Math.abs(d);
        const x = Math.sign(d) * (Math.min(ad, 1) * w * 0.2 + Math.max(0, ad - 1) * w * 0.085),
          z = -Math.min(ad, 1) * 220 - Math.max(0, ad - 1) * 90,
          ry = -Math.sign(d) * Math.min(ad, 1) * 52;
        el.style.transform = `translate3d(${x.toFixed(1)}px,0,${z.toFixed(1)}px) rotateY(${ry.toFixed(2)}deg)`;
        // (the stacking and the fade change in steps: written only when they do)
        const zi = String(100 - Math.round(ad * 10)),
          op = Math.max(0, 1 - Math.max(0, ad - 5) * 0.25).toFixed(2);
        if (el.style.zIndex !== zi) el.style.zIndex = zi;
        if (el.style.opacity !== op) el.style.opacity = op;
      });
      const k = Math.round(pos.current);
      setNear((v) => (v === k ? v : k));
    };
    const step = (now: number) => {
      const dt = Math.min(0.1, last ? (now - last) / 1000 : 1 / 60);
      last = now;
      pos.current += (target.current - pos.current) * (1 - Math.pow(1 - 0.14, dt * 60)); // (14 % a 60 Hz frame, as before)
      const rest = Math.abs(target.current - pos.current) < 0.001;
      if (rest) pos.current = target.current;
      place();
      raf.current = rest && !drag.current?.on ? 0 : requestAnimationFrame(step);
    };
    wake.current = () => {
      if (!raf.current) {
        last = 0;
        raf.current = requestAnimationFrame(step);
      }
    };
    placeNow.current = place;
    place();
    wake.current();
    const ro = new ResizeObserver(() => {
      w = box.current ? box.current.clientWidth : w;
      wake.current();
    });
    if (box.current) ro.observe(box.current);
    return () => {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      ro.disconnect();
      wake.current = () => {};
      placeNow.current = () => {};
    };
  }, [n]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,select,textarea') || ui.get().layer !== 'none') return;
      if (e.key === 'ArrowRight') go(target.current + 1);
      else if (e.key === 'ArrowLeft') go(target.current - 1);
      else if (e.key === 'Enter') play(list[Math.round(target.current)]);
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  });
  const t = list[i],
    lo = Math.max(0, Math.min(i, near) - GALLERY_REACH),
    hi = Math.min(n - 1, Math.max(i, near) + GALLERY_REACH);
  return (
    <div
      className={s.gallery}
      ref={box}
      onWheel={(e) => go(target.current + Math.sign(e.deltaY || e.deltaX) * (Math.abs(e.deltaY) > 60 ? 1 : 0.5))}
      // a press only becomes a drag once it moves: until then the pointer is not captured, so a click reaches the poster
      // (or the play button) under it; after a drag, the click that ends it is swallowed
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        drag.current = { x: e.clientX, s: target.current, on: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        if (!d.on && Math.abs(e.clientX - d.x) > 6) {
          d.on = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        if (d.on) {
          target.current = Math.max(0, Math.min(n - 1, d.s - (e.clientX - d.x) / 160));
          wake.current();
        }
      }}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        if (d?.on) {
          go(Math.round(target.current));
          dragged.current = performance.now();
        }
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onClickCapture={(e) => {
        if (performance.now() - dragged.current < 250) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
    >
      <div className={s.shelf}>
        {/* (only the posters within reach are gone through, not the whole list, on each render) */}
        {list.slice(lo, hi + 1).map((x, j) => {
          const k = lo + j;
          if (Math.abs(k - i) > GALLERY_REACH && Math.abs(k - near) > GALLERY_REACH) return null;
          return (
            <button
              key={x.id}
              type="button"
              className={s.gpost}
              ref={refOf(k)}
              onClick={() => (k === i ? play(x) : go(k))}
            >
              {x.cover ? (
                <>
                  {/* (every poster its small picture, which never changes as the shelf moves; the chosen one's full
                      picture laid over it once the shelf rests there — each step along the shelf used to swap the
                      posters near the middle to their full pictures, often thousands of pixels a side, decoded while
                      the shelf moved: the stutter) */}
                  <img src={coverUrl(x.cover)} alt="" draggable={false} decoding="async" />
                  {k === i && <FullPicture k={x.cover} />}
                </>
              ) : (
                <span className={s.ph}>
                  <Icon n="note" size={40} />
                </span>
              )}
            </button>
          );
        })}
      </div>
      {t && (
        <div className={s.gcap}>
          <b>{t.title}</b>
          <small>{[t.artist, t.album].filter(Boolean).join(' — ')}</small>
          <Button kind="primary" size="sm" icon="play" onClick={() => play(t)}>
            {tx('s.play')}
          </Button>
        </div>
      )}
    </div>
  );
}
/** how long the gallery rests on a poster before its full picture is asked for (ms): passing over posters asks none */
const FULL_AFTER_MS = 260;
/** The chosen poster's full picture, over its small one: asked for once the shelf rests on it, decoded off the page's
 *  thread, faded in when it is ready. */
function FullPicture({ k }: { k: string }) {
  const [asked, setAsked] = useState(false),
    [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(true), FULL_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!asked) return null;
  return (
    <img
      className={s.full}
      data-ready={ready || undefined}
      src={coverUrl(k, true)}
      alt=""
      draggable={false}
      decoding="async"
      onLoad={() => setReady(true)}
    />
  );
}
// drift: five columns, each a loop of posters moving at its own pace; hovering pauses the column under the pointer
function Drift({ list, play }: { list: Track[]; play: (t: Track) => void }) {
  const cols = 5,
    perCol = Math.max(6, Math.ceil(list.length / cols)),
    now = useStore(player, (x) => (x.playing ? x.id : null));
  const columns = useMemo(
    () =>
      Array.from({ length: cols }, (_, c) => {
        const a: Track[] = [];
        for (let k = 0; k < perCol; k++) a.push(list[(c * 7 + k * cols + c) % list.length]);
        return a;
      }),
    [list, perCol],
  );
  return (
    <div className={s.drift}>
      {columns.map((col, c) => (
        <div
          key={c}
          className={s.dcol}
          style={{
            ['--dur' as string]: `${(60 + c * 17) * Math.max(1, perCol / 10)}s`,
            ['--dir' as string]: c % 2 ? 'reverse' : 'normal',
          }}
        >
          <div className={s.dtrack}>
            {[...col, ...col].map((t, k) => (
              <Poster key={k} t={t} play={play} rise={null} now={t.id === now} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
