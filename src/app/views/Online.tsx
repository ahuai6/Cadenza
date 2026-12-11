// The online page: the sources turned on, each with its shelves — a search, and the account's playlists (the liked
// songs among them) — in the library's own rows, pills and cards. A song played from here is fetched and kept first
// (online.ts), then plays like any other. A source not connected shows the way to connect it.
import { tapStarts } from '../form';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { tx } from '../../i18n';
import type { OnlineDiscover, OnlineHome, OnlineList, OnlineSong, OnlineWhy, Track } from '../bridge';
import { fmtTime, lib, openMenu, toast, useStore } from '../state';
import { player, playIds } from '../playback/player';
import { menuFor } from '../commands';
import {
  online,
  sourcesOn,
  sourceName,
  whyText,
  asTrack,
  playlists,
  playlist,
  discoverKept,
  discoveredNow,
  discoverStale,
  searchOnline as runSearch,
  searchTyped,
  OnlineError,
  playable,
  HOME,
  homeNow,
  homeSongs,
  loadHome,
} from '../online';
import { Icon } from '../ui/icons';
import { LiveEq } from '../ui/LiveEq';
import { Button, Cover, Empty, Turn } from '../ui/kit';
import { connectSource } from '../ui/OnlineSignIn';
import { Pills, ShelfBase, ShelfPills, ShelfHead, PlayButtons, TrackList, trackMenu } from './Library';
import { PageBack } from './PageBack';
import L from './Library.module.css';
import s from './Online.module.css';

const SHELVES = [
  ['search', 's.ol.search'],
  ['lists', 's.ol.lists'],
] as const;
const setView = (v: Partial<ReturnType<typeof online.get>['view']>) =>
  online.set({ view: { ...online.get().view, ...v } });
const why = (e: unknown): OnlineWhy => (e instanceof OnlineError ? e.why : 'service');

export function OnlineView() {
  const sources = sourcesOn(useStore(online, (x) => x.sources)),
    view = useStore(online, (x) => x.view);
  const src = sources.find((x) => x.id === view.source) ?? sources[0];
  if (!src) return null;
  // (more than one source on: the home page stands first among them, and is where the page opens)
  const atHome = sources.length > 1 && (view.source === HOME || !sources.some((x) => x.id === view.source));
  // (turned as the library's page is: a playlist opened, or the shelves, the outer turn; within the shelves the source,
  // then the shelf. Everything that changes with a turn is inside it — the source pills, a shelf's search box — so the
  // page never takes its next layout before the old one has gone: 4.0.0, the pills left and the box came at once and
  // the old page jumped as it faded, the listener)
  return (
    <div className={L.libWrap} data-test="online">
      <Turn k={view.list ? 'list:' + src.id + ':' + view.list.id : 'shelves'}>
        {view.list ? (
          src.status === 'connected' ? (
            <ListSongs
              source={src.id}
              list={view.list}
              kicker={[tx('s.online'), sourceName(src.id), src.account?.name].filter(Boolean).join(' · ')}
            />
          ) : (
            <SourcePage src={src} />
          )
        ) : (
          <>
            {/* (more than one source on: one at a time, chosen here — each with its own search, lists and sign-in;
                4.0.0-alpha.30.1, the page showed the first source only. Over a playlist opened they stand beside its
                way back, at the page's top as an album's way back does — ListSongs) */}
            {sources.length > 1 && (
              <div className={s.sources}>
                <SourcePills current={atHome ? HOME : src.id} />
              </div>
            )}
            <Turn k={atHome ? HOME : src.id}>{atHome ? <Home /> : <SourcePage src={src} />}</Turn>
          </>
        )}
      </Turn>
    </div>
  );
}

/** The sources turned on, as the library's shelves are chosen (a choice of page too); choosing one closes a playlist. */
function SourcePills({ current, round }: { current: string; round?: boolean }) {
  const sources = sourcesOn(useStore(online, (x) => x.sources));
  if (sources.length < 2) return null;
  return (
    <Pills
      label={tx('s.ol.sources')}
      items={[[HOME, tx('s.ol.home')] as const, ...sources.map((x) => [x.id, sourceName(x.id)] as const)]}
      current={current}
      choose={(id) => setView({ source: id, list: null })}
      test="online-sources"
      round={round}
    />
  );
}

/** One source's page: the way to connect it, or its shelves (a search, its playlists) and a playlist opened. */
function SourcePage({ src }: { src: ReturnType<typeof sourcesOn>[number] }) {
  const view = useStore(online, (x) => x.view);
  const name = sourceName(src.id);
  if (src.status !== 'connected')
    return (
      <Empty title={name} help={tx('s.ol.connectFirst.d', { name })} icon="user">
        <Button kind="primary" icon="user" onClick={() => connectSource(src.id)} data-test="online-connect">
          {tx(src.status === 'expired' ? 's.ol.reconnect' : 's.ol.connect')}
        </Button>
      </Empty>
    );
  const kicker = [tx('s.online'), name, src.account?.name].filter(Boolean).join(' · ');
  return (
    <ShelfBase>
      <ShelfPills
        label={tx('s.online')}
        items={SHELVES}
        current={view.shelf}
        choose={(k) => setView({ shelf: k as 'search' | 'lists' })}
      >
        {/* (the search box turns with its shelf: in at once, it moved the old shelf down as it faded) */}
        <Turn k={view.shelf}>{view.shelf === 'search' && <SearchBox source={src.id} />}</Turn>
      </ShelfPills>
      <Turn k={view.shelf}>
        {view.shelf === 'search' ? (
          <Found source={src.id} kicker={kicker} />
        ) : (
          <Lists source={src.id} kicker={kicker} />
        )}
      </Turn>
    </ShelfBase>
  );
}

/* ---------- search ---------- */
function SearchBox({ source }: { source: string }) {
  const found = useStore(online, (x) => x.found);
  const [q, setQ] = useState(found.source === source ? found.q : '');
  // (a search asked from a song's menu while the box is here: its words in the box)
  const asked = useStore(online, (x) => x.asked);
  useEffect(() => {
    if (asked) setQ(online.get().found.q);
  }, [asked]);
  useEffect(() => () => searchTyped(source, '', { composing: true }), [source]);
  return (
    <label className={L.search}>
      <Icon n="search" size={16} />
      <input
        type="search"
        data-test="online-search"
        placeholder={tx('s.ol.search.ph', { name: sourceName(source) })}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          searchTyped(source, e.target.value, { composing: (e.nativeEvent as InputEvent).isComposing });
        }}
        // (a word an input method finished composing: searched as typed words are)
        onCompositionEnd={(e) => searchTyped(source, e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          searchTyped(source, q, { now: true });
        }}
      />
    </label>
  );
}
function Found({ source, kicker }: { source: string; kicker: string }) {
  const found = useStore(online, (x) => x.found);
  const mine = found.source === source;
  const songs = mine ? found.songs : [];
  const tracks = useTracks(songs);
  return (
    <>
      <ShelfHead kicker={kicker} title={tx('s.ol.search')} actions={<PlayButtons ids={playableIds(tracks)} />} />
      {!mine || !found.q.trim() ? (
        <Discover source={source} />
      ) : (
        <>
          {tracks.length > 0 && <TrackList tracks={tracks} primary />}
          <More
            busy={found.busy}
            why={found.why}
            more={found.more}
            none={!found.busy && !found.why && !tracks.length}
            noneText={tx('s.ol.search.none')}
            load={() => void runSearch(source, found.q, Math.ceil(found.songs.length / 30))}
          />
        </>
      )}
    </>
  );
}

/* ---------- what the source puts forward ---------- */
/** the least width of a card on the search shelf, and the gap between cards (as Library.module.css .cards) */
const CARD_MIN = 154,
  CARD_GAP = 26;
/** rows of cards shown before all are asked for: the charts, the recommended playlists */
const CHART_ROWS = 1,
  PICK_ROWS = 2;
/**
 * While nothing is searched: the source's hot chart (its first ten songs, in two columns), a row of its charts and two
 * rows of the playlists it recommends — each card opens as a playlist does, each group opens to all of it. Enough to
 * begin with on an empty page, never a wall: the rest is one click away.
 */
function Discover({ source }: { source: string }) {
  // (fetched ahead after the start, online.ts prefetchDiscover: shown at once, asked again in the background when old)
  const [d, setD] = useState<OnlineDiscover | null>(() => discoveredNow(source));
  const [state, setState] = useState<{ busy: boolean; why: OnlineWhy | null }>({ busy: false, why: null });
  const load = () => {
    const now = discoveredNow(source);
    setD(now);
    if (now && !discoverStale(source)) return;
    if (!now) setState({ busy: true, why: null });
    discoverKept(source).then(
      (v) => {
        setD(v);
        setState({ busy: false, why: null });
      },
      (e) => setState({ busy: false, why: why(e) }),
    );
  };
  useEffect(load, [source]);
  const wrap = useRef<HTMLDivElement>(null);
  const cols = useColumns(wrap, !!d);
  if (!d) return <More busy={state.busy} why={state.why} more={false} none={false} noneText="" load={load} />;
  const open = (id: string, name: string) => setView({ list: { id, name } });
  return (
    <div ref={wrap} className={s.discover} data-test="online-discover">
      {d.hot && d.hot.songs.length > 0 && <Hot hot={d.hot} open={open} />}
      {d.charts.length > 0 && (
        <CardRows
          title={tx('s.ol.charts')}
          rows={CHART_ROWS}
          cols={cols}
          test="online-charts"
          source={source}
          items={d.charts}
          open={open}
        />
      )}
      {d.lists.length > 0 && (
        <CardRows
          title={tx('s.ol.picks')}
          rows={PICK_ROWS}
          cols={cols}
          test="online-picks"
          source={source}
          items={d.lists.map((p) => ({ ...p, note: p.count ? tx('s.tracks', { n: p.count }) : '' }))}
          open={open}
        />
      )}
      {!d.hot && !d.charts.length && !d.lists.length && <p className={s.note}>{tx('s.ol.search.d')}</p>}
    </div>
  );
}
/** how many cards fit across the shelf, as the library's card grid fills it */
function useColumns(ref: React.RefObject<HTMLElement | null>, shown: boolean) {
  const [cols, setCols] = useState(6);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setCols(Math.max(1, Math.floor((el.clientWidth + CARD_GAP) / (CARD_MIN + CARD_GAP))));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, shown]);
  return cols;
}
/** The hot chart's first songs, ranked, in two columns: a click plays them from that song; the chart opens whole. */
function Hot({ hot, open }: { hot: NonNullable<OnlineDiscover['hot']>; open(id: string, name: string): void }) {
  const tracks = useTracks(hot.songs);
  const cur = useStore(player, (x) => x.id),
    playing = useStore(player, (x) => x.playing);
  const play = (t: Track) => {
    if (!playable(t.id)) {
      toast(whyText(t.remote === 'gone' ? 'gone' : 'locked'), 4200);
      return;
    }
    const ids = playableIds(tracks);
    playIds(ids, ids.indexOf(t.id));
  };
  return (
    <section className={s.block}>
      <GroupHead title={hot.name} all={() => open(hot.id, hot.name)} />
      <ol className={s.ranks} data-test="online-hot" data-acrylic="">
        {tracks.map((t, i) => (
          // (as a song's row in a list: a double click plays it — a tap on a phone, form.ts tapStarts —, as does its
          // cover's button, the keyboard's way)
          <li
            key={t.id}
            className={s.rank}
            data-cur={t.id === cur || undefined}
            data-protected={t.protected || undefined}
            onClick={(e) => {
              if (tapStarts() && !(e.target as HTMLElement).closest('button, a')) play(t);
            }}
            onDoubleClick={() => !tapStarts() && play(t)}
            onContextMenu={(e) => trackMenu(e, t, tracks)}
          >
            <span className={s.no} data-top={i < 3 || undefined}>
              {i + 1}
            </span>
            <span className={s.lead}>
              <Cover k={t.cover || null} />
              {/* (the playing song's meter over its cover, as a list's row has: Library.tsx) */}
              {t.id === cur && playing ? (
                <span className={s.playOver} data-live-over="">
                  <LiveEq />
                </span>
              ) : (
                <button type="button" className={s.playOver} aria-label={tx('s.play')} onClick={() => play(t)}>
                  <Icon n="play" size={16} />
                </button>
              )}
            </span>
            <span className={s.names}>
              <b title={t.title}>{t.title}</b>
              <small>{t.artist}</small>
            </span>
            <span className={s.len}>{t.duration ? fmtTime(t.duration) : ''}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
/** a group's name over its cards or songs, and the way to all of them beside it */
function GroupHead({ title, all, allLabel }: { title: string; all?: () => void; allLabel?: string }) {
  return (
    <div className={s.groupHead}>
      <h2 className={L.groupTitle}>{title}</h2>
      {all && (
        <Button size="sm" kind="ghost" onClick={all}>
          {allLabel ?? tx('s.ol.seeAll')}
        </Button>
      )}
    </div>
  );
}
/** Cards, `rows` rows of them until all are asked for (and folded again). */
function CardRows(p: {
  title: string;
  rows: number;
  cols: number;
  test: string;
  source: string;
  items: { id: string; name: string; cover: string; note: string }[];
  open(id: string, name: string): void;
}) {
  const [all, setAll] = useState(false);
  const first = p.rows * p.cols;
  const shown = all ? p.items : p.items.slice(0, first);
  return (
    <section className={s.block}>
      <GroupHead
        title={p.title}
        all={p.items.length > first ? () => setAll(!all) : undefined}
        allLabel={all ? tx('s.ol.seeLess') : undefined}
      />
      <div className={L.cards} data-kind="playlist" data-tiles="" data-test={p.test}>
        {shown.map((c) => (
          <div key={c.id} className={L.cardWrap}>
            <button
              type="button"
              className={L.card}
              data-acrylic=""
              onClick={() => p.open(c.id, c.name)}
              onContextMenu={(e) =>
                openMenu(e, menuFor({ kind: 'remoteList', source: p.source, list: c.id, name: c.name }))
              }
            >
              <Cover k={c.cover || null} />
              <b title={c.name}>{c.name}</b>
              {/* (a line kept where there is nothing to say, so the cards of a row stand alike) */}
              <small>{c.note || ' '}</small>
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------- the home page ---------- */
/**
 * Every source signed in at once (2026-12-08, the listener): a row of each one's playlists, under its name as the
 * library's followed playlists stand, then the songs liked on any of them as one list — a song liked on two sources is
 * one row, and which of them plays is chosen from its menu (播放版本), as for any song with versions.
 */
function Home() {
  const on = sourcesOn(useStore(online, (x) => x.sources));
  const sources = on.filter((x) => x.status === 'connected');
  const signedIn = sources.map((x) => x.id).join(',');
  const [h, setH] = useState<OnlineHome | null>(homeNow);
  const [state, setState] = useState<{ busy: boolean; why: OnlineWhy | null }>({ busy: false, why: null });
  const load = () => {
    if (!homeNow()) setState({ busy: true, why: null });
    loadHome().then(
      (v) => {
        setH(v);
        setState({ busy: false, why: null });
      },
      (e) => setState({ busy: false, why: why(e) }),
    );
  };
  // (asked anew each time it opens, or a source is signed in or out; what was there stays shown meanwhile)
  useEffect(load, [signedIn]);
  const twins = useStore(lib, (x) => x.twins);
  const songs = useMemo(() => (h ? homeSongs(h) : []), [h, twins]);
  const tracks = useTracks(songs);
  const wrap = useRef<HTMLDivElement>(null);
  const cols = useColumns(wrap, !!h);
  // (no source signed in yet: the way to sign in to each, here where the listener landed — 2026-12-08, the page said
  // only that one should, with nothing to do it with)
  if (!sources.length)
    return (
      <Empty title={tx('s.ol.home')} help={tx('s.ol.home.signIn')} icon="user">
        <div className={s.connects}>
          {on.map((x, i) => (
            <Button
              key={x.id}
              kind={i === 0 ? 'primary' : undefined}
              icon="user"
              onClick={() => connectSource(x.id)}
              data-test="online-connect"
            >
              {tx('s.ol.qr.title', { name: sourceName(x.id) })}
            </Button>
          ))}
        </div>
      </Empty>
    );
  return (
    <ShelfBase>
      <ShelfHead
        first
        kicker={tx('s.online')}
        title={tx('s.ol.home')}
        actions={tracks.length > 0 ? <PlayButtons ids={playableIds(tracks)} /> : undefined}
      />
      {!h ? (
        <More busy={state.busy} why={state.why} more={false} none={false} noneText="" load={load} />
      ) : (
        <div ref={wrap} className={s.discover} data-test="online-home">
          {h.sources.map((p) =>
            p.lists.length > 0 ? (
              <CardRows
                key={p.source}
                title={tx('s.pl.from', { source: sourceName(p.source) })}
                rows={1}
                cols={cols}
                test={'online-home-' + p.source}
                source={p.source}
                items={p.lists.map((l) => ({ ...l, note: tx('s.tracks', { n: l.count }) }))}
                open={(id, name) => setView({ source: p.source, list: { id, name, home: true } })}
              />
            ) : p.why ? (
              <section key={p.source} className={s.block}>
                <GroupHead title={tx('s.pl.from', { source: sourceName(p.source) })} />
                <p className={s.note}>{whyText(p.why)}</p>
              </section>
            ) : null,
          )}
          <section className={s.block} data-test="online-home-songs">
            <GroupHead title={tx('s.ol.home.songs')} />
            {tracks.length > 0 ? (
              <TrackList tracks={tracks} primary />
            ) : (
              <p className={s.note}>{tx('s.ol.home.none')}</p>
            )}
          </section>
        </div>
      )}
    </ShelfBase>
  );
}

/* ---------- playlists ---------- */
const listsCache = new Map<string, OnlineList[]>();
function Lists({ source, kicker }: { source: string; kicker: string }) {
  const [lists, setLists] = useState<OnlineList[] | null>(() => listsCache.get(source) ?? null);
  const [state, setState] = useState<{ busy: boolean; why: OnlineWhy | null }>({ busy: false, why: null });
  const load = () => {
    setState({ busy: true, why: null });
    playlists(source).then(
      (v) => {
        listsCache.set(source, v);
        setLists(v);
        setState({ busy: false, why: null });
      },
      (e) => setState({ busy: false, why: why(e) }),
    );
  };
  // (asked again each time the shelf opens; what was there stays shown meanwhile)
  useEffect(load, [source]);
  return (
    <>
      <ShelfHead kicker={kicker} title={tx('s.ol.lists')} />
      {lists && lists.length > 0 && (
        <div className={L.cards + ' stagger'} data-kind="playlist" data-tiles="" data-test="online-lists">
          {lists.map((p, i) => (
            <div key={p.id} className={L.cardWrap} style={{ '--i': i } as React.CSSProperties}>
              <button
                type="button"
                className={L.card}
                data-acrylic=""
                onClick={() => setView({ list: { id: p.id, name: p.name } })}
                onContextMenu={(e) =>
                  openMenu(e, menuFor({ kind: 'remoteList', source, list: String(p.id), name: p.name }))
                }
              >
                <Cover k={p.cover || null} />
                <b>{p.name}</b>
                <small>{tx('s.tracks', { n: p.count })}</small>
              </button>
            </div>
          ))}
        </div>
      )}
      <More
        busy={state.busy && !lists}
        why={state.why}
        more={false}
        none={!!lists && !lists.length && !state.busy}
        noneText={tx('s.ol.lists.none')}
        load={load}
      />
    </>
  );
}
function ListSongs(p: { source: string; list: { id: string; name: string; home?: boolean }; kicker: string }) {
  const { source, list, kicker } = p;
  const [page, setPage] = useState<{ songs: OnlineSong[]; total: number; next: number | null } | null>(null);
  const [state, setState] = useState<{ busy: boolean; why: OnlineWhy | null }>({ busy: true, why: null });
  const at = useRef(0),
    several = sourcesOn(useStore(online, (x) => x.sources)).length > 1,
    shelf = useStore(online, (x) => x.view.shelf);
  const load = (offset: number) => {
    const run = ++at.current;
    setState({ busy: true, why: null });
    playlist(source, list.id, offset).then(
      (r) => {
        if (run !== at.current) return;
        setPage((p) => ({ songs: offset && p ? [...p.songs, ...r.songs] : r.songs, total: r.total, next: r.next }));
        setState({ busy: false, why: null });
      },
      (e) => run === at.current && setState({ busy: false, why: why(e) }),
    );
  };
  useEffect(() => load(0), [source, list.id]);
  const tracks = useTracks(page?.songs ?? []);
  // (no total length: the songs come in pages, and only those loaded would be counted)
  const facts = page ? [kicker, tx('s.tracks', { n: page.total })] : [kicker];
  // (spaced as the library's own secondary pages are, its way back, head and rows apart: L.detail — they stood flush,
  // the head under the way back, 4.0.0)
  return (
    <div className={L.detail}>
      {/* (back to the shelf it was opened from: a chart or a recommended playlist from the search, the account's own
          from its playlists) */}
      <PageBack
        label={tx(list.home ? 's.ol.home' : shelf === 'search' ? 's.ol.search' : 's.ol.lists')}
        onBack={() => setView({ list: null, ...(list.home ? { source: HOME } : {}) })}
      >
        {several && <SourcePills current={source} round />}
      </PageBack>
      <ShelfHead
        kicker={facts.join(' · ')}
        title={list.name}
        actions={<PlayButtons ids={playableIds(tracks)} />}
        alone
      />
      {tracks.length > 0 && <TrackList tracks={tracks} primary />}
      <More
        busy={state.busy}
        why={state.why}
        more={page?.next != null}
        none={false}
        noneText=""
        load={() => load(page?.next ?? 0)}
      />
    </div>
  );
}

/* ---------- shared ---------- */
/** the songs as rows: kept ones as kept (their quality shows), the rest as listed */
function useTracks(songs: OnlineSong[]) {
  // (made again when a song of them is fetched and kept, and when the listener's own tags for one change)
  const kept = useStore(lib, (x) => x.online),
    own = useStore(lib, (x) => x.onlineTags);
  return useMemo(() => songs.map(asTrack), [songs, kept, own]);
}
/** the songs of a list that play (themselves, or a version of them: online.ts playable) */
const playableIds = (tracks: { id: string }[]) => tracks.map((t) => t.id).filter(playable);
/** the foot of a list that comes in pages: loading, why it failed (and again), more, or that there is nothing */
function More(p: {
  busy: boolean;
  why: OnlineWhy | null;
  more: boolean;
  none: boolean;
  noneText: string;
  load(): void;
}) {
  if (p.busy) return <p className={s.note}>{tx('s.ol.loading')}</p>;
  if (p.why)
    return (
      <div className={s.foot}>
        <p className={s.note}>{whyText(p.why)}</p>
        <Button size="sm" icon="refresh" onClick={p.load}>
          {tx('s.ol.retry')}
        </Button>
      </div>
    );
  if (p.none) return <p className={s.note}>{p.noneText}</p>;
  if (p.more)
    return (
      <div className={s.foot}>
        <Button size="sm" onClick={p.load} data-test="online-more">
          {tx('s.ol.more')}
        </Button>
      </div>
    );
  return null;
}
