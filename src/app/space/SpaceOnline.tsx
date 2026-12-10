// An online source, opened where you stand in the space (its stand at the great window, or its card on the studio's
// desk): connecting it, its account, a search and its playlists — the same logic as the classic online page (online.ts),
// in the space's own card. Songs and playlists have the library's menus (the command registry).
import { tapStarts } from '../form';
import { useEffect, useRef, useState } from 'react';
import { tx } from '../../i18n';
import type { OnlineDiscover, OnlineList, OnlineSong, OnlineWhy, Track } from '../bridge';
import { SourceTag } from '../ui/SourceTag';
import { useStore, fmtTime, openMenu, lib, toast } from '../state';
import { Icon } from '../ui/icons';
import { player, playIds } from '../playback/player';
import { menuFor } from '../commands';
import { connectSource } from '../ui/OnlineSignIn';
import {
  online,
  sourceName,
  whyText,
  asTrack,
  playlists,
  playlist,
  discoverKept,
  discoveredNow,
  discoverStale,
  searchOnline,
  searchTyped,
  OnlineError,
  playable,
} from '../online';
import { useOutsideClose } from '../ui/outside';
import { ts } from './i18n';
import s from './SpacePanels.module.css';
import { Tick } from './SpaceChoose';

const why = (e: unknown): OnlineWhy => (e instanceof OnlineError ? e.why : 'service');

export function SpaceOnline({ source, closing, onClose }: { source: string; closing: boolean; onClose: () => void }) {
  const src = useStore(online, (x) => x.sources.find((y) => y.id === source));
  const [shelf, setShelf] = useState<'search' | 'lists'>('lists');
  const [list, setList] = useState<OnlineList | null>(null);
  useEffect(() => {
    setList(null);
  }, [source]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (list) setList(null);
      else onClose();
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [onClose, list]);
  useOutsideClose(true, onClose, '[data-test="space-online"]');
  const name = sourceName(source),
    connected = src?.status === 'connected';
  const member =
    src?.account?.member === true ? tx('s.ol.member') : src?.account?.member === false ? tx('s.ol.notMember') : '';
  return (
    <section
      className={`hud card ${s.panel} ${s.detail}`}
      data-mosaic=""
      aria-label={name}
      data-test="space-online"
      data-ledger=""
      data-presence=""
      data-closing={closing || undefined}
      inert={closing}
    >
      <header className={s.dhead}>
        <span className={s.dcover}>
          {src?.account?.avatar ? <img src={src.account.avatar} alt="" /> : <Icon n="user" size={22} />}
        </span>
        <div>
          <small className={s.eye}>{tx('s.online')}</small>
          <b className={s.dtitle}>{list ? list.name : name}</b>
          <small>
            {list
              ? // (a chart or a recommended playlist may not say how many songs it has)
                [name, list.count ? tx('s.tracks', { n: list.count }) : ''].filter(Boolean).join(' · ')
              : connected
                ? [src?.account?.name, member].filter(Boolean).join(' · ')
                : tx('s.ol.status.' + (src?.status || 'signed-out'))}
          </small>
        </div>
        <button type="button" className={s.x} onClick={onClose} aria-label={tx('s.close')}>
          ✕
        </button>
      </header>
      {!src?.on ? (
        <p className={s.note}>{ts('ol.off', { name })}</p>
      ) : !connected ? (
        <>
          <p className={s.note}>{tx('s.ol.connectFirst.d', { name })}</p>
          <div className={s.actions}>
            <button type="button" className={s.solid} onClick={() => connectSource(source)} data-test="space-connect">
              <Icon n="user" size={15} />
              {tx(src.status === 'expired' ? 's.ol.reconnect' : 's.ol.connect')}
            </button>
          </div>
        </>
      ) : list ? (
        <ListSongs source={source} list={list} back={() => setList(null)} />
      ) : (
        <>
          <div className={s.actions} role="tablist">
            {(['lists', 'search'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                className={shelf === k ? s.solid : s.ghost}
                aria-selected={shelf === k}
                onClick={() => setShelf(k)}
              >
                <Icon n={k === 'search' ? 'search' : 'lyrics'} size={15} />
                {tx(k === 'search' ? 's.ol.search' : 's.ol.lists')}
              </button>
            ))}
          </div>
          {shelf === 'search' ? <Search source={source} open={setList} /> : <Lists source={source} open={setList} />}
        </>
      )}
    </section>
  );
}

/** a search of the source: typed into, sent when typing rests; the songs found, in pages */
function Search({ source, open }: { source: string; open(l: OnlineList): void }) {
  const found = useStore(online, (x) => x.found);
  const [q, setQ] = useState(found.source === source ? found.q : '');
  useEffect(() => () => searchTyped(source, '', { composing: true }), [source]);
  const mine = found.source === source && !!found.q.trim();
  return (
    <>
      <form
        className={s.newRow}
        onSubmit={(e) => {
          e.preventDefault();
          searchTyped(source, q, { now: true });
        }}
      >
        <input
          className={s.input}
          type="search"
          autoFocus
          data-test="space-online-search"
          placeholder={tx('s.ol.search.ph', { name: sourceName(source) })}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            // (sent once typing rests, as on the classic page: online.ts searchTyped)
            searchTyped(source, e.target.value, { composing: (e.nativeEvent as InputEvent).isComposing });
          }}
          onCompositionEnd={(e) => searchTyped(source, e.currentTarget.value)}
        />
      </form>
      {!mine ? (
        <Discover source={source} open={open} />
      ) : (
        <>
          <Songs songs={found.songs} />
          <Foot
            busy={found.busy}
            why={found.why}
            more={found.more}
            none={!found.busy && !found.why && !found.songs.length ? tx('s.ol.search.none') : ''}
            load={() => void searchOnline(source, found.q, Math.ceil(found.songs.length / 30))}
          />
        </>
      )}
    </>
  );
}

/** rows of a group shown before all are asked for, in the card: the charts, the recommended playlists */
const CHART_ROWS = 4,
  PICK_ROWS = 6;
/** While nothing is searched, what the source puts forward (as on the classic page, in the card's own rows): its hot
 *  chart's first songs, then its charts and its recommended playlists, a few of each until all are asked for. */
function Discover({ source, open }: { source: string; open(l: OnlineList): void }) {
  // (fetched ahead, as on the classic page: online.ts prefetchDiscover)
  const [d, setD] = useState<OnlineDiscover | null>(() => discoveredNow(source));
  const [state, setState] = useState<{ busy: boolean; why: OnlineWhy | null }>({ busy: !d, why: null });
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
  if (!d) return <Foot busy={state.busy} why={state.why} more={false} none="" load={load} />;
  const asList = (x: { id: string; name: string; cover?: string; count?: number }): OnlineList => ({
    id: x.id,
    name: x.name,
    cover: x.cover ?? '',
    count: x.count ?? 0,
    liked: false,
    mine: false,
  });
  return (
    <div className={s.discover} data-test="space-online-discover">
      {d.hot && d.hot.songs.length > 0 && (
        <>
          <GroupHead title={d.hot.name} all={() => open(asList(d.hot!))} />
          <Songs songs={d.hot.songs} />
        </>
      )}
      {d.charts.length > 0 && (
        <Group
          source={source}
          title={tx('s.ol.charts')}
          rows={CHART_ROWS}
          items={d.charts.map((c) => ({ list: asList(c), note: c.note }))}
          open={open}
        />
      )}
      {d.lists.length > 0 && (
        <Group
          source={source}
          title={tx('s.ol.picks')}
          rows={PICK_ROWS}
          items={d.lists.map((p) => ({ list: asList(p), note: p.count ? tx('s.tracks', { n: p.count }) : '' }))}
          open={open}
        />
      )}
      {!d.hot && !d.charts.length && !d.lists.length && <p className={s.note}>{tx('s.ol.search.d')}</p>}
    </div>
  );
}
function GroupHead({ title, all, allLabel }: { title: string; all?: () => void; allLabel?: string }) {
  return (
    <div className={s.groupHead}>
      <small className={s.eye}>{title}</small>
      {all && (
        <button type="button" className={s.ghost} onClick={all}>
          {allLabel ?? tx('s.ol.seeAll')}
        </button>
      )}
    </div>
  );
}
/** a group of charts or playlists as the card's rows, `rows` of them until all are asked for */
function Group(p: {
  source: string;
  title: string;
  rows: number;
  items: { list: OnlineList; note: string }[];
  open(l: OnlineList): void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? p.items : p.items.slice(0, p.rows);
  return (
    <>
      <GroupHead
        title={p.title}
        all={p.items.length > p.rows ? () => setAll(!all) : undefined}
        allLabel={all ? tx('s.ol.seeLess') : undefined}
      />
      <ol className={s.list}>
        {shown.map(({ list, note }) => (
          <li key={list.id}>
            <button
              type="button"
              className={s.row}
              onClick={() => p.open(list)}
              onContextMenu={(e) =>
                openMenu(e, menuFor({ kind: 'remoteList', source: p.source, list: list.id, name: list.name }))
              }
            >
              <span className={s.num}>
                <Icon n="lyrics" size={13} />
              </span>
              <span className={s.text}>
                <b>{list.name}</b>
                {note && <small>{note}</small>}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </>
  );
}

/** the account's playlists: each opens into its songs; its menu keeps it in the library (followed, or copied) */
function Lists({ source, open }: { source: string; open(l: OnlineList): void }) {
  const [lists, setLists] = useState<OnlineList[] | null>(null);
  const [state, setState] = useState<{ busy: boolean; why: OnlineWhy | null }>({ busy: true, why: null });
  // (the store's own list read, the followed ones picked from it here: a new array from the selector each time would
  // never settle)
  const followed = useStore(lib, (x) => x.playlists)
    .filter((p) => p.link?.source === source)
    .map((p) => p.link!.list);
  const load = () => {
    setState({ busy: true, why: null });
    playlists(source).then(
      (v) => {
        setLists(v);
        setState({ busy: false, why: null });
      },
      (e) => setState({ busy: false, why: why(e) }),
    );
  };
  useEffect(load, [source]);
  return (
    <>
      {lists && lists.length > 0 && (
        <ol className={s.list} data-test="space-online-lists">
          {lists.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className={s.row}
                onClick={() => open(p)}
                onContextMenu={(e) =>
                  openMenu(e, menuFor({ kind: 'remoteList', source, list: String(p.id), name: p.name }))
                }
              >
                <span className={s.num}>
                  <Icon n={followed.includes(String(p.id)) ? 'refresh' : 'lyrics'} size={13} />
                </span>
                <span className={s.text}>
                  <b>{p.name}</b>
                  <small>{tx('s.tracks', { n: p.count })}</small>
                </span>
              </button>
              <button
                type="button"
                className={s.rm}
                aria-label={tx('s.more')}
                title={tx('s.more')}
                onClick={(e) => openMenu(e, menuFor({ kind: 'remoteList', source, list: String(p.id), name: p.name }))}
              >
                <Icon n="more" size={14} />
              </button>
            </li>
          ))}
        </ol>
      )}
      <Foot
        busy={state.busy && !lists}
        why={state.why}
        more={false}
        none={lists && !lists.length && !state.busy ? tx('s.ol.lists.none') : ''}
        load={load}
      />
    </>
  );
}

/** a playlist's songs, in pages */
function ListSongs({ source, list, back }: { source: string; list: OnlineList; back(): void }) {
  const [page, setPage] = useState<{ songs: OnlineSong[]; next: number | null } | null>(null);
  const [state, setState] = useState<{ busy: boolean; why: OnlineWhy | null }>({ busy: true, why: null });
  const at = useRef(0);
  const load = (offset: number) => {
    const run = ++at.current;
    setState({ busy: true, why: null });
    playlist(source, String(list.id), offset).then(
      (r) => {
        if (run !== at.current) return;
        setPage((p) => ({ songs: offset && p ? [...p.songs, ...r.songs] : r.songs, next: r.next }));
        setState({ busy: false, why: null });
      },
      (e) => run === at.current && setState({ busy: false, why: why(e) }),
    );
  };
  useEffect(() => load(0), [source, list.id]);
  return (
    <>
      <div className={s.actions}>
        <button type="button" className={s.ghost} onClick={back}>
          <Icon n="chevronLeft" size={15} />
          {tx('s.ol.lists')}
        </button>
        <button
          type="button"
          className={s.ghost}
          onClick={(e) => openMenu(e, menuFor({ kind: 'remoteList', source, list: String(list.id), name: list.name }))}
        >
          <Icon n="more" size={15} />
          {tx('s.more')}
        </button>
      </div>
      {page && <Songs songs={page.songs} />}
      <Foot busy={state.busy} why={state.why} more={page?.next != null} none="" load={() => load(page?.next ?? 0)} />
    </>
  );
}

/** songs of a source as rows: a press plays from there on through the list (one the account may not play says why) */
function Songs({ songs }: { songs: OnlineSong[] }) {
  // (made again when one of them is fetched and kept, or the listener's own tags for one change)
  useStore(lib, (x) => x.online);
  useStore(lib, (x) => x.onlineTags);
  const curId = useStore(player, (x) => x.id);
  const tracks = songs.map(asTrack);
  const ids = tracks.map((t) => t.id).filter(playable);
  return (
    <ol className={s.list} data-test="space-online-songs">
      {tracks.map((t, i) => (
        <li key={t.id + ':' + i} data-cur={t.id === curId} data-protected={t.protected || undefined}>
          <SongRow
            t={t}
            n={i + 1}
            cur={t.id === curId}
            play={() => {
              if (!playable(t.id)) return toast(whyText(t.remote === 'gone' ? 'gone' : 'locked'), 4200);
              void playIds(ids, ids.indexOf(t.id)).catch(() => {});
            }}
            menu={(e) => openMenu(e, menuFor({ kind: 'track', track: t, list: tracks }))}
          />
          <button
            type="button"
            className={s.rm}
            aria-label={tx('s.more')}
            title={tx('s.more')}
            onClick={(e) => openMenu(e, menuFor({ kind: 'track', track: t, list: tracks }))}
          >
            <Icon n="more" size={14} />
          </button>
        </li>
      ))}
    </ol>
  );
}

/**
 * A song's row in a card of the space (an online source's lists, an album or a playlist opened): its number, its title
 * and artist, where it comes from and whether this account may play it (as the classic list's row says it: the source's
 * short name, a lock with the reason), its length. A double click or Enter plays it (4.0.0-alpha.37, the listener's
 * wish: a single click only chooses it, as in the classic list).
 */
export function SongRow({
  t,
  n,
  cur,
  play,
  menu,
  pick,
}: {
  t: Track;
  n: number;
  cur: boolean;
  play(): void;
  menu?(e: React.MouseEvent): void;
  /** while its list chooses (SpaceChoose.tsx): whether it is chosen, and choosing it or letting it go */
  pick?: { on: boolean; toggle(e: React.MouseEvent): void };
}) {
  const why = t.protected
    ? t.origin
      ? whyText(t.remote === 'gone' ? 'gone' : 'locked')
      : tx('s.badge.protected')
    : '';
  return (
    <button
      type="button"
      className={s.row}
      // (a tap on a phone plays it, a double click elsewhere: form.ts tapStarts)
      onClick={pick ? pick.toggle : tapStarts() ? play : undefined}
      onDoubleClick={pick || tapStarts() ? undefined : play}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !pick) {
          e.preventDefault();
          play();
        }
      }}
      onContextMenu={menu}
      aria-label={t.title}
      aria-pressed={pick ? pick.on : undefined}
      title={why || undefined}
    >
      <span className={s.num}>{pick ? <Tick on={pick.on} /> : cur ? <Icon n="play" size={12} /> : n}</span>
      <span className={s.text}>
        <b>{t.title}</b>
        <small>{t.artist || tx('s.unknownArtist')}</small>
      </span>
      <span className={s.badges}>
        <SourceTag t={t} />
        {t.protected && (
          <span className={s.lock} aria-label={why}>
            <Icon n="lock" size={13} />
          </span>
        )}
      </span>
      <span className={s.dur}>{fmtTime(t.duration)}</span>
    </button>
  );
}

/** the foot of a list that comes in pages: loading, why it failed (and again), nothing found, or more */
function Foot(p: { busy: boolean; why: OnlineWhy | null; more: boolean; none: string; load(): void }) {
  if (p.busy) return <p className={s.note}>{tx('s.ol.loading')}</p>;
  if (p.why)
    return (
      <div className={s.actions}>
        <span className={s.note}>{whyText(p.why)}</span>
        <button type="button" className={s.ghost} onClick={p.load}>
          <Icon n="refresh" size={15} />
          {tx('s.ol.retry')}
        </button>
      </div>
    );
  if (p.none) return <p className={s.note}>{p.none}</p>;
  if (p.more)
    return (
      <div className={s.actions}>
        <button type="button" className={s.ghost} onClick={p.load}>
          {tx('s.ol.more')}
        </button>
      </div>
    );
  return null;
}
