// The online page: the sources turned on, each with its shelves — a search, and the account's playlists (the liked
// songs among them) — in the library's own rows, pills and cards. A song played from here is fetched and kept first
// (online.ts), then plays like any other. A source not connected shows the way to connect it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { tx } from '../../i18n';
import type { OnlineList, OnlineSong, OnlineWhy } from '../bridge';
import { lib, openMenu, useStore } from '../state';
import { menuFor } from '../commands';
import {
  online,
  sourcesOn,
  sourceName,
  whyText,
  asTrack,
  playlists,
  playlist,
  searchOnline as runSearch,
  OnlineError,
} from '../online';
import { Icon } from '../ui/icons';
import { Button, Cover, Empty, Turn } from '../ui/kit';
import { connectSource } from '../ui/OnlineSignIn';
import { Pills, ShelfBase, ShelfPills, ShelfHead, PlayButtons, TrackList } from './Library';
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
  return (
    <div className={L.libWrap} data-test="online">
      {/* (more than one source on: one at a time, chosen here — each with its own search, lists and sign-in;
          4.0.0-alpha.30.1, the page showed the first source only. Over a playlist opened they stand beside its way
          back, at the page's top as an album's way back does — ListSongs) */}
      {!view.list && sources.length > 1 && (
        <div className={s.sources}>
          <SourcePills current={src.id} />
        </div>
      )}
      <Turn k={src.id}>
        <SourcePage src={src} />
      </Turn>
    </div>
  );
}

/** The sources turned on, as the library's shelves are chosen (a choice of page too); choosing one closes a playlist. */
function SourcePills({ current }: { current: string }) {
  const sources = sourcesOn(useStore(online, (x) => x.sources));
  if (sources.length < 2) return null;
  return (
    <Pills
      label={tx('s.ol.sources')}
      items={sources.map((x) => [x.id, sourceName(x.id)] as const)}
      current={current}
      choose={(id) => setView({ source: id, list: null })}
      test="online-sources"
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
    <>
      <Turn k={view.list ? 'list:' + view.list.id : 'shelves'}>
        {view.list ? (
          <ListSongs source={src.id} list={view.list} kicker={kicker} />
        ) : (
          <ShelfBase>
            <ShelfPills
              label={tx('s.online')}
              items={SHELVES}
              current={view.shelf}
              choose={(k) => setView({ shelf: k as 'search' | 'lists' })}
            >
              {view.shelf === 'search' && <SearchBox source={src.id} />}
            </ShelfPills>
            <Turn k={view.shelf}>
              {view.shelf === 'search' ? (
                <Found source={src.id} kicker={kicker} />
              ) : (
                <Lists source={src.id} kicker={kicker} />
              )}
            </Turn>
          </ShelfBase>
        )}
      </Turn>
    </>
  );
}

/* ---------- search ---------- */
/** how long typing rests before the search is sent */
const TYPE_REST_MS = 450;
function SearchBox({ source }: { source: string }) {
  const found = useStore(online, (x) => x.found);
  const [q, setQ] = useState(found.source === source ? found.q : '');
  const timer = useRef(0);
  // (a search asked from a song's menu while the box is here: its words in the box)
  const asked = useStore(online, (x) => x.asked);
  useEffect(() => {
    if (asked) setQ(online.get().found.q);
  }, [asked]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <label className={L.search}>
      <Icon n="search" size={16} />
      <input
        type="search"
        data-test="online-search"
        placeholder={tx('s.ol.search.ph', { name: sourceName(source) })}
        value={q}
        onChange={(e) => {
          const v = e.target.value;
          setQ(v);
          clearTimeout(timer.current);
          timer.current = window.setTimeout(() => void runSearch(source, v, 0), TYPE_REST_MS);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          clearTimeout(timer.current);
          void runSearch(source, q, 0);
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
      <ShelfHead kicker={kicker} title={tx('s.ol.search')} actions={<PlayButtons ids={playable(tracks)} />} />
      {!mine || !found.q.trim() ? (
        <p className={s.note}>{tx('s.ol.search.d')}</p>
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
        <div className={L.cards + ' stagger'} data-kind="playlist" data-test="online-lists">
          {lists.map((p, i) => (
            <div key={p.id} className={L.cardWrap} style={{ '--i': i } as React.CSSProperties}>
              <button
                type="button"
                className={L.card}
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
function ListSongs({ source, list, kicker }: { source: string; list: { id: string; name: string }; kicker: string }) {
  const [page, setPage] = useState<{ songs: OnlineSong[]; total: number; next: number | null } | null>(null);
  const [state, setState] = useState<{ busy: boolean; why: OnlineWhy | null }>({ busy: true, why: null });
  const at = useRef(0),
    several = sourcesOn(useStore(online, (x) => x.sources)).length > 1;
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
  return (
    <>
      <PageBack label={tx('s.ol.lists')} onBack={() => setView({ list: null })}>
        {several && <SourcePills current={source} />}
      </PageBack>
      <ShelfHead kicker={facts.join(' · ')} title={list.name} actions={<PlayButtons ids={playable(tracks)} />} alone />
      {tracks.length > 0 && <TrackList tracks={tracks} primary />}
      <More
        busy={state.busy}
        why={state.why}
        more={page?.next != null}
        none={false}
        noneText=""
        load={() => load(page?.next ?? 0)}
      />
    </>
  );
}

/* ---------- shared ---------- */
/** the songs as rows: kept ones as kept (their quality shows), the rest as listed */
function useTracks(songs: OnlineSong[]) {
  // (made again when a song of them is fetched and kept)
  const kept = useStore(lib, (x) => x.online);
  return useMemo(() => songs.map(asTrack), [songs, kept]);
}
const playable = (tracks: { id: string; protected: boolean }[]) => tracks.filter((t) => !t.protected).map((t) => t.id);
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
