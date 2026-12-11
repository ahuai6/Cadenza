// The library page: favourites and playlists (kept by the app), and songs, albums, artists and genres (from the files).
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { tx } from '../../i18n';
import { Lib, type Playlist, type Track } from '../bridge';
import {
  ui,
  lib,
  useStore,
  useIndex,
  fmtTime,
  keep,
  remember,
  toast,
  openMenu,
  match,
  songOf,
  libraryTracks,
} from '../state';
import { player, playIds, enqueue, setMode, shufflePick } from '../playback/player';
import { tapStarts, usePhone } from '../form';
import { Icon } from '../ui/icons';
import { Button, IconButton, Cover, Mosaic, Empty, Dropdown, Turn, Seg } from '../ui/kit';
import { LiveEq } from '../ui/LiveEq';
import { quality, QualityTag } from '../ui/quality';
import { useReorder } from '../ui/reorder';
import { useKeepOnTurn, useRowsWindow, viewTop } from '../ui/rows-window';
import { useFootCut } from '../ui/foot-cut';
import { initialOf, railOrder } from '../ui/initials';
import { LetterRail } from '../ui/LetterRail';
import { applies, label as commandLabel, menuFor, run as runCommand, type Target } from '../commands';
import {
  chooseAll,
  chooseRange,
  endSelect,
  invertChosen,
  mainList,
  registerPrimary,
  selection,
  startSelect,
  toggleChosen,
} from '../selection';
import { askText } from './Modals';
import { AlbumLine } from './AlbumLine';
import { PlaylistCover } from '../ui/PlaylistCover';
import { Marquee } from '../ui/Marquee';
import { playable, sourceName, whyText } from '../online';
import { SourceTag } from '../ui/SourceTag';
import { PageBack } from './PageBack';
import { jumpBack, jumpBackLabel } from '../actions/jump';
import s from './Library.module.css';

export const SECTIONS: [string, string, string][] = [
  ['favorites', 's.favorites', 'heart'],
  ['playlists', 's.playlists', 'playlist'],
  ['songs', 's.songs', 'note'],
  ['albums', 's.albums', 'disc'],
  ['artists', 's.artists', 'user'],
  ['genres', 's.genres', 'tag'],
];

export function LibraryView() {
  const loaded = useStore(lib, (x) => x.loaded),
    folders = useStore(lib, (x) => x.folders),
    // (its own songs and the online songs added to it)
    tracks = useStore(lib, libraryTracks),
    favorites = useStore(lib, (x) => x.favorites),
    idx = useIndex();
  const section = useStore(ui, (x) => x.section);
  const detail = useStore(ui, (x) => x.detail),
    search = useStore(ui, (x) => x.search)
      .trim()
      .toLowerCase(),
    pls = useStore(lib, (x) => x.playlists);
  // (nothing at all: the way to add folders. Favourites or playlists — online songs among them — are shown even with no
  // folder)
  // (online songs added to the library count as its songs: `tracks` holds them)
  if (loaded && !folders.length && !tracks.length && !favorites.length && !pls.length) return <EmptyLibrary />;
  return (
    <div className={s.libWrap}>
      <Turn k={detail ? detail.kind + ':' + detail.key : 'list'}>
        {detail ? (
          <Detail detail={detail} idx={idx} search={search} />
        ) : (
          <ShelfBase>
            <Shelves section={section} />
            {/* (the songs' and the favourites' heads carry their play buttons, on the right: they draw their own) */}
            {/* (a shelf's head turns with it: the title never changes before the shelf does) */}
            <Turn k={section}>
              {section !== 'songs' && section !== 'favorites' && section !== 'albums' && (
                <ShelfHead
                  kicker={[tx('s.library'), ...shelfFacts(section, idx, tracks, favorites, pls.length)].join(' · ')}
                  title={tx(SECTIONS.find((x) => x[0] === section)?.[1] || 's.library')}
                />
              )}
              {section === 'favorites' && (
                <Favorites
                  idx={idx}
                  search={search}
                  kicker={[tx('s.library'), ...shelfFacts(section, idx, tracks, favorites, pls.length)].join(' · ')}
                />
              )}
              {section === 'playlists' && <Playlists search={search} />}
              {section === 'songs' && (
                <Songs
                  tracks={tracks}
                  search={search}
                  kicker={[tx('s.library'), ...shelfFacts(section, idx, tracks, favorites, pls.length)].join(' · ')}
                />
              )}
              {section === 'albums' && (
                <Albums
                  items={idx.albums.filter((a) => match(search, a.name, a.artist))}
                  kicker={[tx('s.library'), ...shelfFacts(section, idx, tracks, favorites, pls.length)].join(' · ')}
                />
              )}
              {section === 'artists' && (
                <CardGrid items={idx.artists.filter((a) => match(search, a.name))} kind="artist" counted />
              )}
              {section === 'genres' && (
                <CardGrid items={idx.genres.filter((a) => match(search, a.name))} kind="genre" counted />
              )}
            </Turn>
          </ShelfBase>
        )}
      </Turn>
    </div>
  );
}
/** How much of a shelf's head the grey base holds: all of it; or, where its play buttons have wrapped under its title (a
 *  narrow window, a phone), only its words — the buttons stand on the page under the base, so the base is the same size
 *  for every shelf, as it is beside a wide window's buttons, instead of growing and shrinking with each shelf's head
 *  (2026-12-07, the listener). The head is marked so its buttons keep clear of the base's edge. */
function headHeight(head: HTMLElement | null) {
  if (!head) return 0;
  const text = head.querySelector<HTMLElement>(':scope > .' + s.headText),
    acts = head.querySelector<HTMLElement>(':scope > .' + s.headActs);
  const below = !!text && !!acts && acts.offsetTop >= text.offsetTop + text.offsetHeight;
  head.toggleAttribute('data-acts-below', below);
  if (!below) return head.offsetHeight;
  // (the words' foot, and the head's own inner margin under them, as under the buttons beside them)
  return text.offsetTop + text.offsetHeight - head.offsetTop + parseFloat(getComputedStyle(head).paddingBottom);
}
/** A page's shelves and the shelf shown under them, on one grey base: the pills and the shelf's head (its title, its
 *  facts, its play buttons) on one block. The block is drawn here, not by the head, so it stays while a shelf turns —
 *  the head's words fade out and the next ones in, and the block only grows or shrinks to the new head (4.0.0-alpha.29;
 *  the head drew the block's lower half and it went with the words). */
export function ShelfBase({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null),
    [placed, setPlaced] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    let head: Element | null = null;
    // (the head shown: the arriving one once a turn has swapped them, the leaving one until then)
    // (written on the block, the one thing that reads them: on the box, every element of the shelf inherited them and
    // was restyled each time a head's height changed — the whole of an album wall on a turn, 4.0.0-alpha.41)
    const block = el.querySelector<HTMLElement>(':scope > .' + s.baseBlock)!;
    const measure = () => {
      const shelves = el.querySelector<HTMLElement>(':scope > .' + s.shelves);
      block.style.setProperty('--shelves-h', (shelves?.offsetHeight ?? 0) + 'px');
      block.style.setProperty('--head-h', headHeight(head as HTMLElement | null) + 'px');
    };
    const ro = new ResizeObserver(measure);
    // (its height eases only once it has stood at its first head's: a head that came a frame after the block — the
    // online page's, behind a turn and its source's data — had it grow down from the pills' height where the library's
    // only faded in, 4.0.0, the listener)
    let alive = true,
      armed = false;
    const arm = () => {
      armed = true;
      requestAnimationFrame(() => requestAnimationFrame(() => alive && setPlaced(true)));
    };
    const find = () => {
      const next = el.querySelector('[data-turn=in] [data-shelf-head]') ?? el.querySelector('[data-shelf-head]');
      if (next !== head) {
        if (head) ro.unobserve(head);
        head = next;
        if (head) ro.observe(head);
      }
      measure();
      if (head && !armed) arm();
    };
    // (a turn swaps the child of its box; the list's own rows changing never reach this)
    const mo = new MutationObserver(find);
    const turnBox = el.querySelector(':scope > .' + s.shelves + ' ~ *');
    if (turnBox) mo.observe(turnBox, { childList: true });
    // (the pills' row grows when it wraps at a narrow width)
    const shelves = el.querySelector(':scope > .' + s.shelves);
    if (shelves) ro.observe(shelves);
    find();
    return () => {
      alive = false;
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  return (
    <div ref={box} className={s.base}>
      <i className={s.baseBlock} data-placed={placed || undefined} data-acrylic="" aria-hidden="true" />
      {children}
    </div>
  );
}
/** The library's shelves, as a row of pills (the chosen one in reverse), and the search beside them. */
function Shelves({ section }: { section: string }) {
  const search = useStore(ui, (x) => x.search);
  return (
    <ShelfPills
      label={tx('s.library')}
      items={SECTIONS}
      current={section}
      choose={(k) => ui.set({ section: k, detail: null })}
    >
      <label className={s.search}>
        <Icon n="search" size={16} />
        <input
          type="search"
          placeholder={tx('s.search')}
          value={search}
          onChange={(e) => ui.set({ search: e.target.value })}
        />
      </label>
    </ShelfPills>
  );
}
/** A row of pills to choose one of — a page's shelves, the online page's sources —, the chosen one in reverse: one pill
 *  that slides to it, the only grey of the row: the pill under the pointer only brightens (a hover ground of the same
 *  grey read as a second pill the chosen one slid over, the listener, 4.0.0). The slide is short (--t-pill, on its own
 *  even curve --ease-pill) and ends before the shelf below turns: putting the new shelf in holds the screen still for a
 *  few frames (its layout, then its painting on the graphics card, which the compositor waits for), and a slide still
 *  under way then stopped halfway and jumped on. */
export function Pills({
  label,
  items,
  current,
  choose,
  test,
  round,
}: {
  label: string;
  /** each: its key and its name, as shown */
  items: readonly (readonly [string, string])[];
  current: string;
  choose(k: string): void;
  test?: string;
  /** set on a capsule (the way back's glass): the pills as round as it is */
  round?: boolean;
}) {
  const nav = useRef<HTMLElement>(null),
    [pick, setPick] = useState<CSSProperties | null>(null),
    // (the pill slides only once it has been placed: shown again, it is where the shelf chosen is at once — it used to
    // come from the first shelf every time the library was opened, 4.0.0-alpha.24)
    [ready, setReady] = useState(false);
  useEffect(() => {
    if (!pick || ready) return;
    const f = requestAnimationFrame(() => requestAnimationFrame(() => setReady(true)));
    return () => cancelAnimationFrame(f);
  }, [pick, ready]);
  // (every pill's box is kept from the last measure — the row's boxes do not depend on which is chosen —, so choosing a
  // shelf reads none: read then, it forced the layout of the shelf just put in, one of several such reads in a turn's
  // long task, 4.0.0-alpha.41. The row measures again, after layout, whenever its size changes)
  const boxes = useRef(new Map<string, React.CSSProperties>());
  useLayoutEffect(() => {
    const row = nav.current;
    if (!row) return;
    const measure = () => {
      for (const b of row.querySelectorAll<HTMLElement>('[data-section]'))
        boxes.current.set(b.dataset.section!, {
          width: b.offsetWidth,
          height: b.offsetHeight,
          transform: `translate(${b.offsetLeft}px, ${b.offsetTop}px)`,
        });
    };
    const place = () => {
      const k = boxes.current.get(current);
      if (k) setPick(k);
    };
    if (!boxes.current.has(current)) measure();
    place();
    const ro = new ResizeObserver(() => {
      measure();
      place();
    });
    ro.observe(row);
    return () => ro.disconnect();
  }, [current]);
  return (
    <nav className={s.pills} aria-label={label} data-test={test} data-round={round || undefined} ref={nav}>
      {/* the chosen one's reverse: one pill that slides to the one chosen */}
      <i
        className={s.pick}
        style={pick ?? undefined}
        data-placed={!!pick || undefined}
        data-ready={ready || undefined}
        aria-hidden
      />
      {items.map(([k, name]) => (
        <button
          key={k}
          type="button"
          data-section={k}
          aria-current={current === k ? 'page' : undefined}
          onClick={() => choose(k)}
        >
          {name}
        </button>
      ))}
    </nav>
  );
}
/** A page's shelves as a row of pills (Pills) and what goes beside them (a search). */
export function ShelfPills({
  label,
  items,
  current,
  choose,
  children,
}: {
  label: string;
  /** each shelf: its key and its name's dictionary key */
  items: readonly (readonly [string, string, ...unknown[]])[];
  current: string;
  choose(k: string): void;
  children?: React.ReactNode;
}) {
  return (
    <div className={s.shelves} data-tour="shelves">
      <Pills
        label={label}
        items={items.map(([k, name]) => [k, tx(name)] as const)}
        current={current}
        choose={choose}
        test="shelves"
      />
      {children}
    </div>
  );
}
/** A length as hours and minutes ("14 小時 32 分"), or minutes alone under an hour. */
export const durText = (sec: number) => {
  const m = Math.round(sec / 60);
  return m >= 60 ? tx('s.durHM', { h: Math.floor(m / 60), m: m % 60 }) : tx('s.durM', { m });
};
/** What a shelf holds, for the line over its title: how many, and for songs how long. */
function shelfFacts(
  section: string,
  idx: ReturnType<typeof useIndex>,
  tracks: Track[],
  favorites: string[],
  nPl: number,
): string[] {
  const songs = (list: Track[]) => [
    tx('s.tracks', { n: list.length }),
    durText(list.reduce((a, t) => a + (t.duration || 0), 0)),
  ];
  if (section === 'songs') return songs(tracks);
  if (section === 'favorites') return songs(favorites.map((id) => songOf(idx, id)).filter((t): t is Track => !!t));
  if (section === 'albums') return [tx('s.nAlbums', { n: idx.albums.length })];
  if (section === 'artists') return [tx('s.nArtists', { n: idx.artists.length })];
  if (section === 'genres') return [tx('s.nGenres', { n: idx.genres.length })];
  if (section === 'playlists') return [tx('s.nPlaylists', { n: nPl })];
  return [];
}
/** A shelf's head: the line over its title and the title on the left, its actions on the right (on the title's baseline).
 *  On one grey base with the shelves' pills above it (ShelfPills); `alone`: a head with no pills above, on a base of its
 *  own. */
export function ShelfHead({
  kicker,
  title,
  actions,
  alone = false,
  first = false,
}: {
  kicker: string;
  title: string;
  actions?: React.ReactNode;
  /** a head with no base under it (an online playlist): a block of its own */
  alone?: boolean;
  /** the first thing in its base, no pills above it (the online home): set in its block evenly, as an alone one */
  first?: boolean;
}) {
  return (
    <header
      className={s.head}
      data-alone={alone || undefined}
      data-first={first || undefined}
      data-acrylic={alone ? '' : undefined}
      data-shelf-head=""
    >
      <div className={s.headText}>
        <h1 className="display">{title}</h1>
        <p className={s.headFacts}>{kicker}</p>
      </div>
      {actions && <div className={s.headActs}>{actions}</div>}
    </header>
  );
}
function EmptyLibrary() {
  return (
    <Empty title={tx('s.empty.lib')} help={tx('s.empty.libHelp')} icon="note">
      <Button kind="primary" icon="folder" onClick={() => Lib!.addFolder().then((v) => lib.set(v))}>
        {tx('s.addFolder')}
      </Button>
    </Empty>
  );
}

/* ---------- songs ---------- */
const SORTS: [string, string][] = [
  ['added', 's.sort.added'],
  ['title', 's.sort.title'],
  ['artist', 's.sort.artist'],
  ['plays', 's.sort.plays'],
];
// (made once: a collator compares thousands of titles far faster than localeCompare, which builds one per call)
const byText = new Intl.Collator(undefined, { numeric: true });
const byName = new Intl.Collator();
/** a playlist's orders: its own (the one dragged into), or one of the songs' */
const PL_SORTS: [string, string][] = [['own', 's.sort.own'], ...SORTS];
/** What a sort by letter files a song under (the rail beside the list shows these letters). */
const LETTERED: Record<string, (t: Track) => string> = {
  title: (t) => initialOf(t.title),
  artist: (t) => (t.artist ? initialOf(t.artist) : '#'),
};
/** Songs in an order (`sort`, one of SORTS): by letter first where the order is by name, so each letter's songs are
 *  together — Chinese titles among the Latin ones of their pinyin's letter, as the rail files them — then as the
 *  language sorts them. Ties never reshuffle the list. */
function sortSongs(list: Track[], sort: string) {
  const lettered = LETTERED[sort];
  const letter = (a: Track, b: Track) => (lettered ? railOrder(lettered(a)) - railOrder(lettered(b)) : 0);
  const cmp = (
    {
      added: (a: Track, b: Track) => b.added - a.added,
      title: (a: Track, b: Track) => letter(a, b) || byText.compare(a.title, b.title),
      artist: (a: Track, b: Track) =>
        letter(a, b) || byName.compare(a.artist || '\uffff', b.artist || '\uffff') || byName.compare(a.album, b.album),
      plays: (a: Track, b: Track) => b.plays - a.plays || b.last - a.last,
    } as Record<string, (a: Track, b: Track) => number>
  )[sort];
  const byTitle = (a: Track, b: Track) => byText.compare(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return list.slice().sort((a, b) => cmp(a, b) || byTitle(a, b));
}
/** A list's order to choose, beside its count: a label and its menu. */
function SortPick({ value, options, choose }: { value: string; options: [string, string][]; choose(v: string): void }) {
  return (
    <label className={s.sel}>
      <span className="kicker">{tx('s.sort')}</span>
      <Dropdown label={tx('s.sort')} value={value} onChange={choose} options={options.map(([v, k]) => [v, tx(k)])} />
    </label>
  );
}
function Songs({ tracks, search, kicker }: { tracks: Track[]; search: string; kicker: string }) {
  // (by title unless another was chosen: the letter rail is beside it — 4.0.0-alpha.23)
  const [sort, setSort] = useState(() => remember('sort', 'title'));
  const lettered = LETTERED[sort];
  const list = useMemo(
    () =>
      sortSongs(
        tracks.filter((t) => match(search, t.title, t.artist, t.album, (t.genre || []).join(' '))),
        sort,
      ),
    [tracks, search, sort],
  );
  return (
    <>
      <ShelfHead kicker={kicker} title={tx('s.songs')} actions={<PlayButtons ids={list.map((t) => t.id)} />} />
      <div className={s.tools}>
        <span className={s.count}>{tx('s.tracks', { n: list.length })}</span>
        <SortPick
          value={sort}
          options={SORTS}
          choose={(v) => {
            setSort(v);
            keep('sort', v);
          }}
        />
      </div>
      {list.length ? (
        <TrackList tracks={list} lettered={lettered} primary />
      ) : (
        <Empty title={tx('s.empty.results')} icon="search" />
      )}
    </>
  );
}
export function PlayButtons({ ids, album }: { ids: string[]; album?: boolean }) {
  const cur = useStore(player, (x) => x.id),
    here = !!cur && ids.includes(cur);
  return (
    <>
      <Button kind="primary" icon="play" disabled={!ids.length} onClick={() => playIds(ids, 0)}>
        {tx('s.playAll')}
      </Button>
      {album && ids.length > 1 && (
        <Button icon="disc" title={tx('s.albumPlayHelp')} onClick={() => playIds(ids, 0, { album: true })}>
          {tx('s.albumPlay')}
        </Button>
      )}
      <Button
        icon="shuffle"
        disabled={!ids.length}
        onClick={() => {
          setMode('shuffle');
          playIds(ids, Math.max(0, shufflePick(ids, -1)));
        }}
      >
        {tx('s.shuffle')}
      </Button>
      {/* (always in its place, hidden while the song playing is not in the list: put in as a song of it began, it widened
          the buttons and a long title beside them was set again — the page jumped under the click, 4.0.0) */}
      <IconButton
        n="locate"
        label={tx('s.locate')}
        onClick={locatePlaying}
        className={here ? undefined : s.away}
        disabled={!here}
        aria-hidden={!here || undefined}
        tabIndex={here ? undefined : -1}
      />
      {/* (choosing several of the page's songs: selection.ts, the page's own list) */}
      {ids.length > 1 && (
        <IconButton n="select" label={tx('s.select')} data-test="select-start" onClick={() => startSelect()} />
      )}
    </>
  );
}
/** Bring the playing song's row into view, centred, and light it up for a moment. */
export function locatePlaying() {
  const row = document.querySelector<HTMLElement>('[role="list"] [data-cur="true"]');
  if (!row) {
    // (a long list draws only the rows near the view: it scrolls to the song first, which draws its row)
    const id = player.get().id;
    if (id && [...locators].some((l) => l.reveal(id)))
      requestAnimationFrame(() => requestAnimationFrame(() => locatePlaying()));
    return;
  }
  row.scrollIntoView({
    block: 'center',
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });
  row.focus({ preventScroll: true });
  // (lit by an animation of its own, beside the row's entrance animation: swapped in and back by an attribute, the
  // entrance began again as the light ended — the row was drawn anew, 4.0.0-alpha.25)
  const css = getComputedStyle(row),
    accent = css.getPropertyValue('--accent').trim(),
    soft = css.getPropertyValue('--accent-soft').trim();
  row.getAnimations().forEach((a) => a.id === 'found' && a.cancel());
  const found = row.animate(
    [
      { offset: 0, boxShadow: 'inset 2px 0 0 transparent' },
      { offset: 0.18, boxShadow: `inset 3px 0 0 ${accent}`, background: soft },
      { offset: 1, boxShadow: 'inset 2px 0 0 transparent' },
    ],
    { duration: 1500, easing: css.getPropertyValue('--ease').trim() || 'ease' },
  );
  found.id = 'found';
}
/** Where the playing song is in the list on the page: 'shown' (its row in view), 'away' (in the list, out of view), or
 *  null (not in a list here). For the page's button that brings it into view. */
export function playingPlace(): 'shown' | 'away' | null {
  const id = player.get().id;
  if (!id) return null;
  const row = document.querySelector<HTMLElement>('[data-test="sheet"] [role="list"] [data-cur="true"]');
  if (row) {
    const sc = row.closest<HTMLElement>('[data-scroll]'),
      r = row.getBoundingClientRect();
    if (!sc) return null;
    const bottom = sc.getBoundingClientRect().bottom;
    return r.bottom > viewTop(sc) + 8 && r.top < bottom - 8 ? 'shown' : 'away';
  }
  return [...locators].some((l) => l.has(id)) ? 'away' : null;
}
/** A song's menu (commands/library.ts says what is in it). `playlist`: the playlist it is listed in, if any. */
export function trackMenu(e: React.MouseEvent, t: Track, list: Track[], playlist?: string, owner?: string) {
  openMenu(e, menuFor({ kind: 'track', track: t, list, playlist, owner }));
}
/** What a row does, the same object for every row of a list (its handlers read the list as it is now), so a row
 *  whose song did not change is not drawn again when the list is. */
interface RowActions {
  down(e: React.PointerEvent<HTMLElement>, i: number): void;
  play(t: Track): void;
  menu(e: React.MouseEvent, t: Track): void;
  /** a click on the row itself (not on one of its buttons): chooses it while the list chooses, or starts choosing */
  click(e: React.MouseEvent, t: Track, i: number): void;
}
/** One song's row. Drawn again only when its song, its place or its state changes. */
const TrackRow = memo(function TrackRow({
  t,
  i,
  isCur,
  live,
  on,
  numbered,
  reorder,
  stagger,
  actions,
  picked,
}: {
  t: Track;
  i: number;
  isCur: boolean;
  /** the playing song, playing now */
  live: boolean;
  /** a favourite */
  on: boolean;
  numbered?: boolean;
  reorder: boolean;
  /** its place in the entrance (rows drawn later, as the list scrolls, come in without one) */
  stagger: number | null;
  actions: RowActions;
  /** whether it is chosen, while its list chooses (null: the list does not) */
  picked: boolean | null;
}) {
  const choosing = picked !== null;
  return (
    <div
      role="listitem"
      className={s.row}
      data-cur={isCur}
      data-picked={choosing ? picked : undefined}
      aria-selected={choosing ? picked : undefined}
      data-protected={t.protected}
      tabIndex={0}
      style={stagger === null ? { animation: 'none' } : ({ '--i': stagger } as React.CSSProperties)}
      onPointerDown={(e) => actions.down(e, i)}
      // (a press takes the focus without scrolling: a row partly under the title bar was scrolled into view by its
      // focus as it was clicked, and the list jumped under the pointer — 4.0.0-alpha.23)
      onMouseDown={(e) => {
        // (its buttons too — the cover's play button above all: a press on one took the focus and scrolled; they still
        // get their click)
        if (e.button !== 0 || (e.target as HTMLElement).closest('input, textarea')) return;
        e.preventDefault();
        e.currentTarget.focus({ preventScroll: true });
      }}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('button, a, input')) actions.click(e, t, i);
      }}
      onDoubleClick={() => !choosing && !tapStarts() && actions.play(t)}
      onKeyDown={(e) => {
        if (e.currentTarget !== e.target) return;
        if (e.key === 'Enter' && !choosing) actions.play(t);
        else if ((e.key === ' ' || e.key === 'Enter') && choosing) {
          e.preventDefault();
          toggleChosen(t.id);
        }
      }}
      onContextMenu={(e) => actions.menu(e, t)}
    >
      <span className={s.grip} aria-hidden="true" data-grip={(reorder && !choosing) || undefined}>
        {choosing ? (
          <span className={s.tick} data-on={picked || undefined}>
            {picked && <Icon n="check" size={13} />}
          </span>
        ) : reorder ? (
          <Icon n="grip" size={15} />
        ) : isCur ? (
          <Icon n="play" size={13} />
        ) : numbered ? (
          t.track || i + 1
        ) : (
          i + 1
        )}
      </span>
      <span className={s.lead}>
        <Cover k={t.cover} row />
        {live ? (
          <span className={s.playOver} style={{ opacity: 1 }}>
            <LiveEq />
          </span>
        ) : (
          !t.protected && (
            <button type="button" className={s.playOver} aria-label={tx('s.play')} onClick={() => actions.play(t)}>
              <Icon n="play" size={16} />
            </button>
          )
        )}
      </span>
      <span className={s.main}>
        <b>{t.title}</b>
        <small>{t.artist || tx('s.unknownArtist')}</small>
      </span>
      <span className={s.album}>{t.album}</span>
      <span className={s.badges}>
        {/* (its sound: the tier and the format — "Hi-Res FLAC" — and the details when the pointer rests on it) */}
        <SourceTag t={t} />
        {!t.protected && <QualityTag t={t} look="text" />}
        {t.protected ? (
          <span
            className={s.noWords}
            title={t.origin ? whyText(t.remote === 'gone' ? 'gone' : 'locked') : tx('s.badge.protected')}
            aria-label={t.origin ? whyText(t.remote === 'gone' ? 'gone' : 'locked') : tx('s.badge.protected')}
          >
            <Icon n="lock" size={14} />
          </span>
        ) : (
          // (a song with no words yet: a quiet mark; an online song's come with it when it is fetched)
          !(t.lrc || t.embedded || t.ttml || t.instrumental || t.origin) && (
            <span className={s.noWords} title={tx('s.badge.noLyrics')} aria-label={tx('s.badge.noLyrics')}>
              <Icon n="lyrics" size={14} />
            </span>
          )
        )}
      </span>
      {t.protected ? (
        <span className={s.qadd} />
      ) : (
        <IconButton
          n="plus"
          size="sm"
          label={tx('s.queue.add')}
          className={s.hide + ' ' + s.qadd}
          onClick={() => enqueue([t.id])}
        />
      )}
      <IconButton
        n="heart"
        size="sm"
        filled={on}
        on={on}
        data-fav=""
        className={s.hide}
        label={tx(on ? 's.unfav' : 's.fav')}
        onClick={() => Lib!.favorite(t.id, !on)}
      />
      <span className={s.time}>{fmtTime(t.duration)}</span>
      <IconButton n="more" size="sm" className={s.hide} label={tx('s.more')} onClick={(e) => actions.menu(e, t)} />
    </div>
  );
});
/** the lists that draw only part of their rows: asked whether they hold a song, and to bring it into view when it is
 *  not drawn */
const locators = new Set<{ has(id: string): boolean; reveal(id: string): boolean }>();
/** how long a list's first rows take to come in (they stagger in; rows drawn after that, as it scrolls, do not) */
const ENTRANCE_MS = 900;
/** onReorder: the rows can be dragged into a new order (playlists). */
export const TrackList = memo(function TrackList({
  tracks,
  numbered,
  playlist,
  onReorder,
  lettered,
  primary,
}: {
  tracks: Track[];
  /** the page's own list: the page's 选择 button (PlayButtons) starts choosing in it */
  primary?: boolean;
  /** the letter each song is filed under, when the list is sorted by them: a rail of the letters beside it */
  lettered?: (t: Track) => string;
  numbered?: boolean;
  /** the playlist these are the songs of, if they are */
  playlist?: string;
  onReorder?: ((ids: string[]) => void) | null;
}) {
  const cur = useStore(player, (x) => x.id),
    playing = useStore(player, (x) => x.playing),
    favs = useStore(lib, (x) => x.favorites);
  const fav = useMemo(() => new Set(favs), [favs]);
  // choosing several (selection.ts): this list's own id; the songs chosen while it chooses (null: it does not)
  const me = useId(),
    chosen = useStore(selection, (x) => (x.owner === me ? x.ids : null)),
    picked = useMemo(() => (chosen ? new Set(chosen) : null), [chosen]);
  useEffect(() => {
    if (primary) return registerPrimary(me);
    return () => {
      if (selection.get().owner === me) endSelect();
    };
  }, [me, primary]);
  // (the songs chosen are only those still listed: a search narrowing the list lets the others go)
  useEffect(() => {
    if (!chosen) return;
    const here = new Set(tracks.map((t) => t.id)),
      kept = chosen.filter((id) => here.has(id));
    if (kept.length !== chosen.length) selection.set({ ids: kept });
  }, [tracks, chosen]);
  useEffect(() => {
    if (!chosen) return;
    // (Esc ends the choosing — but first a menu or a dialog open over it, each its own Esc)
    const esc = (e: KeyboardEvent) => {
      const u = ui.get();
      if (e.key === 'Escape' && !u.menu && !u.modal) {
        e.stopPropagation();
        endSelect();
      }
    };
    addEventListener('keydown', esc, true);
    return () => removeEventListener('keydown', esc, true);
  }, [chosen === null]);
  // (Ctrl or ⌘ + A chooses every song of the page's main list, or of the list choosing — not while typing, nor under a
  // menu, a dialog or the playing page; 4.0.0, the listener)
  useEffect(() => {
    const all = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'a' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
      const u = ui.get(),
        mine = selection.get().owner === me;
      if (u.menu || u.modal || u.layer !== 'none' || (!mine && mainList() !== me)) return;
      e.preventDefault();
      // (as the bar's own "all" does: every song listed)
      const ids = now.current.shown.map((t) => t.id);
      if (mine) chooseAll(ids);
      else startSelect(me, ids);
    };
    addEventListener('keydown', all);
    return () => removeEventListener('keydown', all);
  }, [me]);
  // (a row is dragged by its grip only: pressed anywhere else it is selected, played, its text read — 4.0.0-alpha.35)
  const { shown, down, listProps } = useReorder(tracks, onReorder && ((list) => onReorder(list.map((t) => t.id))), {
    handle: '[data-grip]',
  });
  // (a list being reordered keeps every row drawn: the drag moves the rows it passes)
  const win = useRowsWindow(shown.length, !onReorder, listProps.ref);
  useKeepOnTurn(listProps.ref, win);
  useFootCut(listProps.ref);
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setEntering(false), ENTRANCE_MS);
    return () => clearTimeout(timer);
  }, []);
  const now = useRef({ shown, down, playlist, me, anchor: -1 });
  now.current = { ...now.current, shown, down, playlist, me };
  const actions = useMemo<RowActions>(
    () => ({
      down: (e, i) => {
        if (selection.get().owner !== now.current.me) now.current.down(e, i);
      },
      // (choosing: a click chooses or lets go, Shift a run of songs from the last one clicked; not choosing, Ctrl or ⌘
      // starts it with the song clicked, Shift with the run from the song last clicked — as a file list does, 4.0.0)
      click(e, t, i) {
        const n = now.current,
          ids = n.shown.map((x) => x.id);
        if (selection.get().owner === n.me) {
          if (e.shiftKey && n.anchor >= 0) chooseRange(ids, n.anchor, i);
          else toggleChosen(t.id);
        } else if (e.ctrlKey || e.metaKey) startSelect(n.me, [t.id]);
        else if (e.shiftKey && n.anchor >= 0) {
          startSelect(n.me, []);
          chooseRange(ids, n.anchor, i);
        }
        // (a plain click only marks where a run with Shift starts — and on a phone, where a tap is all there is, plays the
        // song, from its start again when it is the one playing, as a double click does: the listener, 2026-12-08)
        else {
          n.anchor = i;
          if (tapStarts()) play(t);
          return;
        }
        n.anchor = i;
      },
      play,
      menu: (e, t) => trackMenu(e, t, now.current.shown, now.current.playlist, now.current.me),
    }),
    [],
  );
  function play(t: Track) {
    if (!playable(t.id)) {
      // (an online song this account may not play says so; a file a service encrypted, why it does not play)
      toast(t.origin ? whyText(t.remote === 'gone' ? 'gone' : 'locked') : tx('s.protectedHelp'), 4200);
      return;
    }
    const ids = now.current.shown.map((x) => x.id);
    playIds(ids, ids.indexOf(t.id));
  }
  const { on: windowed, reveal } = win;
  useEffect(() => {
    if (!windowed) return;
    const locate = {
      has: (id: string) => now.current.shown.some((t) => t.id === id),
      reveal(id: string) {
        const i = now.current.shown.findIndex((t) => t.id === id);
        if (i < 0) return false;
        reveal(i);
        return true;
      },
    };
    locators.add(locate);
    return () => void locators.delete(locate);
  }, [windowed, reveal]);
  const rows = [];
  for (let i = win.from; i < win.to; i++) {
    const t = shown[i],
      isCur = t.id === cur;
    rows.push(
      <TrackRow
        key={t.id}
        t={t}
        i={i}
        isCur={isCur}
        live={isCur && playing}
        on={fav.has(t.id)}
        numbered={numbered}
        reorder={!!onReorder}
        stagger={entering || !windowed ? i - win.from : null}
        actions={actions}
        picked={picked ? picked.has(t.id) : null}
      />,
    );
  }
  // the letters of the list, each with its first song
  const letters = useMemo(() => {
    if (!lettered) return null;
    const first = new Map<string, number>();
    shown.forEach((t, i) => {
      const k = lettered(t);
      if (!first.has(k)) first.set(k, i);
    });
    return first;
  }, [shown, lettered]);
  const bar = chosen && <SelectBar ids={chosen} list={shown} playlist={playlist} />;
  const list = (
    <div
      className={s.tracks + ' stagger'}
      data-acrylic=""
      data-tour="songs"
      role="list"
      aria-multiselectable={chosen ? true : undefined}
      data-choosing={chosen ? true : undefined}
      data-reorder={!!onReorder && !chosen}
      // (the rows not drawn are space added to the list's own padding — set in its place, the first row stood flush with
      // the block's top in a long list, its grey touching the edge, 4.0.0 — the listener)
      style={
        windowed
          ? {
              paddingTop: `calc(var(--s-2) + ${win.padTop}px)`,
              paddingBottom: `calc(var(--s-2) + ${win.padBottom}px)`,
            }
          : undefined
      }
      {...listProps}
    >
      {rows}
    </div>
  );
  if (!letters || !lettered)
    return (
      <>
        {bar}
        {list}
      </>
    );
  return (
    <>
      {bar}
      <div className={s.lettered}>
        {list}
        <LetterRail
          letters={letters}
          jump={win.toTop}
          here={() => {
            const t = now.current.shown[win.topIndex()];
            return t ? lettered(t) : null;
          }}
        />
      </div>
    </>
  );
});

/** The bar over a list choosing several songs (selection.ts): how many are chosen; all, the others (inverted) and
 *  deleting them where the list can, as buttons; what else can be done with them in its ⋯ menu (the registry's, target
 *  'tracks'); done. It stays at the top of the page as the list scrolls under it. */
function SelectBar({ ids, list, playlist }: { ids: string[]; list: Track[]; playlist?: string }) {
  const all = list.map((t) => t.id),
    target: Target = { kind: 'tracks', ids, playlist, chosen: true },
    canDelete = ids.length > 0 && applies('tracks.delete', target);
  return (
    <div className={s.selectBar} role="toolbar" aria-label={tx('s.select')} data-test="select-bar">
      <span className={s.selectCount} aria-live="polite">
        {tx('s.selectedN', { n: ids.length })}
      </span>
      <Button size="sm" kind="ghost" onClick={() => chooseAll(all)} disabled={ids.length === all.length}>
        {tx('s.selectAll')}
      </Button>
      <Button size="sm" kind="ghost" onClick={() => invertChosen(all)}>
        {tx('s.invert')}
      </Button>
      {/* (deleting by its own name where the list is: from the playlist, out of the favourites, or the songs themselves) */}
      <Button
        size="sm"
        kind="ghost"
        icon="trash"
        data-test="select-delete"
        disabled={!canDelete}
        onClick={async () => {
          if ((await runCommand('tracks.delete', target)) !== false) endSelect();
        }}
      >
        {commandLabel('tracks.delete', target)}
      </Button>
      <IconButton
        n="more"
        size="sm"
        label={tx('s.more')}
        data-test="select-more"
        disabled={!ids.length}
        onClick={(e) => openMenu(e, menuFor(target, ['tracks.delete']))}
      />
      <span className={s.selectEnd}>
        <Button size="sm" kind="primary" data-test="select-done" onClick={endSelect}>
          {tx('s.done')}
        </Button>
      </span>
    </div>
  );
}
/* ---------- favourites and playlists ---------- */
type Idx = ReturnType<typeof useIndex>;
function Favorites({ idx, search, kicker }: { idx: Idx; search: string; kicker: string }) {
  const favs = useStore(lib, (x) => x.favorites);
  const list = favs
    .map((id) => songOf(idx, id))
    .filter((t): t is Track => !!t && match(search, t.title, t.artist, t.album));
  if (!favs.length)
    return (
      <>
        <ShelfHead kicker={kicker} title={tx('s.favorites')} />
        <Empty title={tx('s.empty.fav')} help={tx('s.empty.favHelp')} icon="heart" />
      </>
    );
  return (
    <>
      <ShelfHead kicker={kicker} title={tx('s.favorites')} actions={<PlayButtons ids={list.map((t) => t.id)} />} />
      <div className={s.tools}>
        <span className={s.count}>{tx('s.tracks', { n: list.length })}</span>
      </div>
      <TrackList tracks={list} primary playlist="favorites" />
    </>
  );
}
/** The playlists as a wall of posters: each its cover (the user's, or its songs' covers dealt into a poster), its name
 *  and its count under it; and a last tile that makes a new one. Those followed from an online source come after, a
 *  wall for each source under its name. */
function Playlists({ search }: { search: string }) {
  const pls = useStore(lib, (x) => x.playlists).filter((p) => match(search, p.name)),
    idx = useIndex();
  const create = async () => {
    const name = await askText(tx('s.newPlaylist'), tx('s.plName'), tx('s.untitledPl'));
    if (name != null) Lib!.playlist('create', name || tx('s.untitledPl'), []);
  };
  const own = pls.filter((p) => !p.link);
  const followed = new Map<string, Playlist[]>();
  for (const p of pls) if (p.link) followed.set(p.link.source, [...(followed.get(p.link.source) ?? []), p]);
  const card = (p: Playlist, pi: number) => {
    const target = { kind: 'playlist', id: p.id, name: p.name, ids: p.tracks } as const;
    return (
      <div key={p.id} className={s.cardWrap} style={{ '--i': pi } as React.CSSProperties}>
        <CardPlay ids={p.tracks} />
        <button
          type="button"
          className={s.card}
          onClick={() => ui.set({ detail: { kind: 'playlist', key: p.id } })}
          onContextMenu={(e) => openMenu(e, menuFor(target))}
        >
          <PlaylistCover cover={p.cover} songs={p.tracks} covers={p.tracks.map((id) => songOf(idx, id)?.cover)} />
          <b>{p.name}</b>
          <small>{tx('s.tracks', { n: p.tracks.length })}</small>
        </button>
      </div>
    );
  };
  return (
    <>
      <ShelfCount text={tx('s.nPlaylists', { n: pls.length })} />
      <TileBlock>
        <div className={s.cards + ' stagger'} data-kind="playlist" data-test="playlists">
          {own.map(card)}
          <div className={s.cardWrap} style={{ '--i': own.length } as React.CSSProperties}>
            <button type="button" className={s.card + ' ' + s.newCard} onClick={create}>
              <span aria-hidden="true">
                <Icon n="plus" size={28} />
              </span>
              <b>{tx('s.newPlaylist')}</b>
            </button>
          </div>
        </div>
      </TileBlock>
      {[...followed].map(([source, list]) => (
        <section key={source} className={s.followed} data-test="playlists-followed">
          <h2 className={s.groupTitle}>{tx('s.pl.from', { source: sourceName(source) })}</h2>
          <TileBlock>
            <div className={s.cards + ' stagger'} data-kind="playlist">
              {list.map(card)}
            </div>
          </TileBlock>
        </section>
      ))}
    </>
  );
}

/** The round play button a card shows over its cover on hover: the card's songs, from the first. */
function CardPlay({ ids }: { ids: string[] }) {
  // (nothing to play, no button: an empty playlist showed a disabled one on hover)
  if (!ids.length) return null;
  return (
    <button
      type="button"
      className={s.cardPlay}
      aria-label={tx('s.playAll')}
      title={tx('s.playAll')}
      disabled={!ids.length}
      onClick={() => playIds(ids, 0)}
    >
      <Icon n="play" size={18} />
    </button>
  );
}
/* ---------- albums, artists, genres ---------- */
function Albums({ items, kicker }: { items: Idx['albums']; kicker: string }) {
  const [view, setView] = useState<'grid' | 'line'>(() => remember('albumView', 'grid'));
  return (
    <>
      <ShelfHead
        title={tx('s.albums')}
        kicker={kicker}
        actions={
          <Seg
            label={tx('s.wall.layout')}
            value={view}
            options={[
              ['grid', tx('s.wall.grid')],
              ['line', tx('s.album.timeline')],
            ]}
            onChange={(next) => {
              setView(next);
              keep('albumView', next);
            }}
          />
        }
      />
      <ShelfCount text={tx('s.nAlbums', { n: items.length })} />
      <Turn k={view}>{view === 'line' ? <AlbumLine items={items} /> : <CardGrid items={items} kind="album" />}</Turn>
    </>
  );
}

/** A shelf's tiles on one acrylic block, a gap in from its edge — as the songs on theirs (.tracks). */
function TileBlock({ children }: { children: React.ReactNode }) {
  return (
    <div className={s.tileBlock} data-acrylic="">
      {children}
    </div>
  );
}
/** How many a shelf of tiles holds, over it — as the songs' count over their list (the listener, 2026-12-11). */
function ShelfCount({ text }: { text: string }) {
  return (
    <div className={s.tools}>
      <span className={s.count}>{text}</span>
    </div>
  );
}
function CardGrid({
  items,
  kind,
  counted,
}: {
  items: Idx['albums'];
  kind: 'album' | 'artist' | 'genre';
  /** its count over it (the albums draw their own, over both their views) */
  counted?: boolean;
}) {
  if (!items.length) return <Empty title={tx('s.empty.results')} icon="search" />;
  const n = items.length;
  return (
    <>
      {counted && <ShelfCount text={tx(kind === 'artist' ? 's.nArtists' : 's.nGenres', { n })} />}
      <TileBlock>
        <div className={s.cards + ' stagger'} data-kind={kind}>
          {items.map((g, gi) => (
            <div key={g.key || '-'} className={s.cardWrap} style={{ '--i': gi } as React.CSSProperties}>
              <CardPlay ids={g.tracks.map((t) => t.id)} />
              <button
                type="button"
                className={s.card}
                onClick={() => ui.set({ detail: { kind, key: g.key } })}
                onContextMenu={(e) => openMenu(e, menuFor({ kind: 'tracks', ids: g.tracks.map((t) => t.id) }))}
              >
                {kind === 'genre' ? (
                  <Mosaic keys={g.tracks.map((t) => t.cover)} />
                ) : (
                  <Cover k={g.cover} round={kind === 'artist'} />
                )}
                <b>
                  {g.name ||
                    tx(kind === 'album' ? 's.unknownAlbum' : kind === 'artist' ? 's.unknownArtist' : 's.unknownGenre')}
                </b>
                <small>
                  {kind === 'album'
                    ? [g.artist, g.year].filter(Boolean).join(' · ')
                    : tx('s.tracks', { n: g.tracks.length })}
                </small>
              </button>
            </div>
          ))}
        </div>
      </TileBlock>
    </>
  );
}
/** An album's facts, in the column beside its tracks: its genres, how many of its songs have lyrics, when it was added,
 *  and the formats it comes in. */
function AlbumFacts({ tracks }: { tracks: Track[] }) {
  const genres = [...new Set(tracks.flatMap((t) => t.genre || []))].join(' · '),
    withLyr = tracks.filter((t) => t.lrc || t.embedded || t.ttml).length;
  const added = Math.min(...tracks.map((t) => t.added || Infinity)),
    fmt = [
      ...new Set(
        tracks
          .map((t) => {
            const q = quality(t);
            return q ? q.fmt : '';
          })
          .filter(Boolean),
      ),
    ].join(' · ');
  const rows: [string, string][] = [
    [tx('s.fact.genre'), genres],
    [tx('s.fact.lyrics'), tx('s.fact.lyricsN', { n: withLyr, total: tracks.length })],
    [tx('s.fact.added'), isFinite(added) ? new Date(added).toLocaleDateString() : ''],
    [tx('s.fact.format'), fmt],
  ];
  return (
    <aside className={s.facts}>
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k}>
            <span className="kicker">{k}</span>
            <span>{v}</span>
          </div>
        ))}
    </aside>
  );
}
// (the detail it shows is handed to it: while it leaves, after the store has moved on, it still shows its own)
function Detail({
  detail,
  idx,
  search,
}: {
  detail: NonNullable<ReturnType<typeof ui.get>['detail']>;
  idx: Idx;
  search: string;
}) {
  const pls = useStore(lib, (x) => x.playlists),
    phone = usePhone();
  // (the way back names the shelf it was opened from, which it returns to)
  const shelf = useStore(ui, (x) => x.section);
  // (an order chosen for a playlist is kept with the page's conveniences; choosing one draws the page again)
  const [, chose] = useState(0);
  let title = '',
    sub = '',
    year = '',
    cover: string | null = null,
    round = false,
    tracks: Track[] = [],
    numbered = false,
    mosaic: (string | null)[] | null = null;
  if (detail.kind === 'playlist') {
    const p = pls.find((x) => x.id === detail.key);
    if (!p) return null;
    title = p.name;
    tracks = p.tracks.map((id) => songOf(idx, id)).filter((t): t is Track => !!t);
    mosaic = tracks.map((t) => t.cover);
  } else {
    const g = (detail.kind === 'album' ? idx.albums : detail.kind === 'artist' ? idx.artists : idx.genres).find(
      (x) => x.key === detail.key,
    );
    if (!g) return null;
    title =
      g.name ||
      tx(detail.kind === 'album' ? 's.unknownAlbum' : detail.kind === 'artist' ? 's.unknownArtist' : 's.unknownGenre');
    sub = detail.kind === 'album' ? g.artist || '' : '';
    year = detail.kind === 'album' && g.year ? String(g.year) : '';
    cover = g.cover;
    round = detail.kind === 'artist';
    tracks = g.tracks;
    numbered = detail.kind === 'album';
    if (detail.kind === 'genre') mosaic = g.tracks.map((t) => t.cover);
  }
  const pl = detail.kind === 'playlist' ? pls.find((x) => x.id === detail.key) : undefined;
  // (a playlist in its own order unless another was chosen for it; dragged into a new order only in its own)
  const plSort = pl ? remember('plSort:' + pl.id, 'own') : 'own';
  const own = !pl || plSort === 'own';
  const found = tracks.filter((t) => match(search, t.title, t.artist, t.album));
  const shown = own ? found : sortSongs(found, plSort),
    dur = tracks.reduce((a, t) => a + (t.duration || 0), 0);
  return (
    <div className={s.detail}>
      {/* (reached from a song's menu: back to where the menu was opened, by its name — actions/jump.ts) */}
      <PageBack
        label={jumpBackLabel() ?? tx(SECTIONS.find((x) => x[0] === shelf)?.[1] || 's.library')}
        onBack={() => jumpBack() || ui.set({ detail: null })}
      />
      <header className={s.detailHead}>
        {detail.kind === 'playlist' ? (
          <PlaylistCover
            cover={pl?.cover}
            songs={pl?.tracks ?? []}
            covers={(pl?.tracks ?? []).map((id) => songOf(idx, id)?.cover)}
            full
          />
        ) : mosaic ? (
          <Mosaic keys={mosaic} />
        ) : (
          <Cover k={cover} full round={round} />
        )}
        <div>
          <span className="kicker">
            {[
              tx(
                ({ album: 's.albums', artist: 's.artists', genre: 's.genres', playlist: 's.playlists' } as const)[
                  detail.kind
                ],
              ),
              year,
              tx('s.tracks', { n: tracks.length }),
              dur ? durText(dur) : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {/* (a long title on one line, sliding to its end and back as the player bar's does: set out in full, a long
              single's name filled the head with six lines — 4.0.0-alpha.24. On a phone the head stacks and the name has
              the screen's width: it wraps, at most three lines, Library.module.css) */}
          <h1 className="display" title={phone ? title : undefined}>
            {phone ? title : <Marquee>{title}</Marquee>}
          </h1>
          {sub && <p className={s.by}>{sub}</p>}
          <div className={s.ops}>
            <PlayButtons ids={tracks.map((t) => t.id)} album={detail.kind === 'album'} />
            {/* (its other actions — rename, cover, sync, delete — in its menu behind one button, as on its card: a row
                of buttons for each was busy, 4.0.0-alpha.35) */}
            {pl && (
              <IconButton
                n="more"
                label={tx('s.more')}
                data-test="playlist-more"
                onClick={(e) =>
                  openMenu(e, menuFor({ kind: 'playlist', id: pl.id, name: pl.name, ids: tracks.map((t) => t.id) }))
                }
              />
            )}
            {/* (a playlist's order at the row's far end, on the page's edge: on a row of its own under the head it
                pushed the list below the fold of a short window) */}
            {pl && tracks.length > 1 && (
              <span className={s.opsEnd}>
                <SortPick
                  value={plSort}
                  options={PL_SORTS}
                  choose={(v) => {
                    keep('plSort:' + pl.id, v);
                    chose((n) => n + 1);
                  }}
                />
              </span>
            )}
          </div>
          {detail.kind === 'playlist' && own && tracks.length > 1 && (
            <small className="muted">{tx('s.dragHint')}</small>
          )}
        </div>
      </header>
      {/* (an album: its tracks three quarters, its facts the last quarter — the grid of the page head above) */}
      <div className={detail.kind === 'album' ? s.detailBody : undefined}>
        {shown.length ? (
          <TrackList
            primary
            tracks={shown}
            numbered={numbered}
            playlist={detail.kind === 'playlist' ? detail.key : undefined}
            onReorder={pl && own && !search ? (ids) => Lib!.playlist('order', detail.key, ids) : null}
          />
        ) : (
          // (a playlist with no songs says how songs come into it; one whose songs the search left out, that nothing
          // matched — it said there were no playlists, 4.0.0-alpha.41)
          <Empty
            title={tx(pl && !tracks.length ? 's.empty.pl' : 's.empty.results')}
            help={pl && !tracks.length && !pl.link ? tx('s.empty.plHelp') : undefined}
            icon={pl && !tracks.length ? 'playlist' : 'search'}
          />
        )}
        {detail.kind === 'album' && <AlbumFacts tracks={tracks} />}
      </div>
    </div>
  );
}
