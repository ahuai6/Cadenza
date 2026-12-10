// What you click in the space opens here, where you stand (the view never moves for it): an album or a playlist opened
// out into its songs, or one song; with everything the classic library offers for them — play from any song, add to
// the queue, favourites, playlists made, renamed, deleted, songs added and taken out.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useOutsideClose } from '../ui/outside';
import { tx } from '../../i18n';
import { Lib, type Track } from '../bridge';
import { lib, useStore, useIndex, songOf, openMenu } from '../state';
import { Icon } from '../ui/icons';
import { Cover } from '../ui/kit';
import { player, playIds } from '../playback/player';
import { addToPlaylist, applies, label as commandLabel, menuFor, renamePlaylist, run, type Target } from '../commands';
import { chooseRange, endSelect, selection, startSelect, toggleChosen } from '../selection';
import { ChooseBar } from './SpaceChoose';
import { SongRow } from './SpaceOnline';
import { ts } from './i18n';
import s from './SpacePanels.module.css';

/** `from`: for a song, the list it was picked from (the atrium's wall: every song, in its order) — playing it plays on
 *  through that list, as a song picked in the classic library's list does */
/** `source`: an online source (its stand at the great window, its card on the studio's desk): SpaceOnline.tsx */
export type Detail = { kind: 'album' | 'playlist' | 'song' | 'source'; key: string; from?: string[] } | null;

/** the card's own name as a list that chooses (selection.ts) */
const CHOOSER = 'space-detail';
export function SpaceDetail({ detail, closing, onClose }: { detail: Detail; closing: boolean; onClose: () => void }) {
  const idx = useIndex(),
    playlists = useStore(lib, (x) => x.playlists),
    favs = useStore(lib, (x) => x.favorites),
    curId = useStore(player, (x) => x.id);
  const [rename, setRename] = useState<string | null>(null),
    [adding, setAdding] = useState<string[] | null>(null);
  // choosing several of the card's songs (selection.ts): its own list while it is open; none carried to another card
  const chosen = useStore(selection, (x) => (x.owner === CHOOSER ? x.ids : null)),
    anchor = useRef(-1);
  useEffect(() => {
    setRename(null);
    setAdding(null);
    anchor.current = -1;
    if (selection.get().owner === CHOOSER) endSelect();
  }, [detail?.kind, detail?.key]);
  useEffect(() => () => void (selection.get().owner === CHOOSER && endSelect()), []);
  useEffect(() => {
    if (!detail) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (adding) setAdding(null);
        else if (selection.get().owner === CHOOSER) endSelect();
        else onClose();
      }
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [detail, onClose, adding]);
  // (a press anywhere else closes it: the scene, the top bar)
  useOutsideClose(!!detail, onClose, '[data-test="space-detail"]');
  const view = useMemo(() => {
    if (!detail || detail.kind === 'source') return null;
    if (detail.kind === 'album') {
      const a = idx.albums.find((g) => g.key === detail.key);
      if (!a) return null;
      return {
        eye: ts('kind.album'),
        title: a.name,
        meta: [a.artist, a.year].filter(Boolean).join(' · '),
        cover: a.cover,
        tracks: a.tracks,
        list: null as null | { id: string; fav: boolean },
      };
    }
    if (detail.kind === 'playlist') {
      const fav = detail.key === 'favorites',
        p = fav ? null : playlists.find((x) => x.id === detail.key);
      if (!fav && !p) return null;
      const ids = fav ? favs : p!.tracks,
        tracks = ids.map((id) => songOf(idx, id)).filter(Boolean) as NonNullable<ReturnType<typeof idx.byId.get>>[];
      return {
        eye: ts('kind.list'),
        title: fav ? tx('s.favorites') : p!.name,
        meta: tx('s.tracks', { n: tracks.length }),
        cover: tracks[0]?.cover ?? null,
        tracks,
        list: { id: detail.key, fav },
      };
    }
    const t = songOf(idx, detail.key);
    if (!t) return null;
    return {
      eye: ts('kind.song'),
      title: t.title,
      meta: [t.artist, t.album && `《${t.album}》`].filter(Boolean).join(' · '),
      cover: t.cover,
      tracks: [t],
      list: null,
    };
  }, [detail, idx, playlists, favs]);
  if (!detail || !view) return null;
  const ids = view.tracks.map((t) => t.id),
    one = detail.kind === 'song';
  const fav = (id: string) => idx.fav.has(id),
    setFav = (id: string, on: boolean) => Lib?.favorite(id, on);
  // (a song of this card, as the commands take it)
  const song = (t: Track): Target => ({ kind: 'track', track: t, list: view.tracks, playlist: view.list?.id });
  const picked = chosen && new Set(chosen),
    chosenTarget: Target = { kind: 'tracks', ids: chosen ?? [], playlist: view.list?.id, chosen: true };
  // (a click chooses a song or lets it go; with Shift, every song from the last one clicked to this one)
  const pick = (i: number, e: React.MouseEvent) => {
    if (e.shiftKey && anchor.current >= 0) chooseRange(ids, anchor.current, i);
    else toggleChosen(ids[i]);
    anchor.current = i;
  };
  const play = (i: number) => {
    const from = one ? detail.from : undefined,
      at = from ? from.indexOf(ids[i]) : -1;
    (at >= 0 ? playIds(from!, at) : playIds(ids, i)).catch(() => {});
  };
  return (
    <section
      className={`hud card ${s.panel} ${s.detail}`}
      data-mosaic="dense"
      aria-label={view.title}
      data-test="space-detail"
      data-ledger=""
      data-presence=""
      data-closing={closing || undefined}
      inert={closing}
    >
      <header className={s.dhead}>
        <span className={s.dcover}>
          <Cover k={view.cover} />
        </span>
        <div>
          <small className={s.eye}>{view.eye}</small>
          {rename != null ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (view.list) renamePlaylist(view.list.id, rename);
                setRename(null);
              }}
            >
              <input
                className={s.input}
                autoFocus
                value={rename}
                onChange={(e) => setRename(e.target.value)}
                aria-label={tx('s.plName')}
                onBlur={() => setRename(null)}
              />
            </form>
          ) : (
            <b className={s.dtitle}>{view.title}</b>
          )}
          <small>{view.meta}</small>
        </div>
        <button type="button" className={s.x} onClick={onClose} aria-label={tx('s.close')}>
          ✕
        </button>
      </header>
      {chosen ? (
        <ChooseBar
          chosen={chosen}
          all={ids}
          target={chosenTarget}
          omit={['tracks.delete']}
          remove={{
            label: commandLabel('tracks.delete', chosenTarget),
            can: applies('tracks.delete', chosenTarget),
            run: async () => {
              if ((await run('tracks.delete', chosenTarget)) !== false) endSelect();
            },
          }}
        />
      ) : (
        <div className={s.actions}>
          <button type="button" className={s.solid} disabled={!ids.length} onClick={() => play(0)}>
            <Icon n="play" size={15} />
            {one ? tx('s.play') : tx('s.playAll')}
          </button>
          <button
            type="button"
            className={s.ghost}
            disabled={!ids.length}
            onClick={() => run('tracks.enqueue', { kind: 'tracks', ids })}
          >
            <Icon n="queue" size={15} />
            {tx('s.queue.add')}
          </button>
          <button
            type="button"
            className={s.ghost}
            disabled={!ids.length}
            onClick={() => run('tracks.playNext', { kind: 'tracks', ids })}
          >
            <Icon n="next" size={15} />
            {tx('s.queue.next')}
          </button>
          {one && (
            <button
              type="button"
              className={s.ghost}
              aria-pressed={fav(ids[0])}
              onClick={() => setFav(ids[0], !fav(ids[0]))}
            >
              <Icon n="heart" size={15} />
              {tx(fav(ids[0]) ? 's.unfav' : 's.fav')}
            </button>
          )}
          {one && (
            <button type="button" className={s.ghost} onClick={() => setAdding(ids)}>
              <Icon n="plus" size={15} />
              {tx('s.addToPl')}
            </button>
          )}
          {!one && (
            <button type="button" className={s.ghost} disabled={!ids.length} onClick={() => setAdding(ids)}>
              <Icon n="plus" size={15} />
              {tx('s.addToPl')}
            </button>
          )}
          {view.list && !view.list.fav && (
            <>
              <button type="button" className={s.ghost} onClick={() => setRename(view.title)}>
                {tx('s.rename')}
              </button>
              <button
                type="button"
                className={s.ghost + ' ' + s.danger}
                onClick={() => {
                  run('playlist.delete', { kind: 'playlist', id: view.list!.id, name: view.title, ids });
                  onClose();
                }}
              >
                <Icon n="trash" size={15} />
                {tx('s.delete')}
              </button>
            </>
          )}
          {!one && ids.length > 1 && (
            <button type="button" className={s.ghost} data-test="space-select" onClick={() => startSelect(CHOOSER)}>
              {tx('s.select')}
            </button>
          )}
        </div>
      )}
      {adding && <AddTo ids={adding} onDone={() => setAdding(null)} />}
      {!one && (
        <ol className={s.list}>
          {view.tracks.map((t, i) => (
            <li
              key={t.id + ':' + i}
              data-cur={t.id === curId}
              data-protected={t.protected || undefined}
              data-picked={picked ? picked.has(t.id) : undefined}
            >
              <SongRow
                t={t}
                n={i + 1}
                cur={t.id === curId}
                play={() => (t.protected ? undefined : play(ids.indexOf(t.id)))}
                menu={(e) => openMenu(e, picked?.has(t.id) ? menuFor(chosenTarget) : menuFor(song(t)))}
                pick={picked ? { on: picked.has(t.id), toggle: (e) => pick(i, e) } : undefined}
              />
              {!picked && (
                <>
                  <button
                    type="button"
                    className={s.rm}
                    aria-pressed={fav(t.id)}
                    data-on={fav(t.id)}
                    onClick={() => setFav(t.id, !fav(t.id))}
                    aria-label={tx(fav(t.id) ? 's.unfav' : 's.fav')}
                    title={tx(fav(t.id) ? 's.unfav' : 's.fav')}
                  >
                    <Icon n="heart" size={14} />
                  </button>
                  <button
                    type="button"
                    className={s.rm}
                    onClick={() => setAdding([t.id])}
                    aria-label={tx('s.addToPl')}
                    title={tx('s.addToPl')}
                  >
                    <Icon n="plus" size={14} />
                  </button>
                  {view.list && (
                    <button
                      type="button"
                      className={s.rm}
                      onClick={() => run('track.removeFromPlaylist', song(t))}
                      aria-label={tx('s.removeFromPl')}
                      title={tx('s.removeFromPl')}
                    >
                      ✕
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Into which playlist: the ones there are, or a new one named here. */
function AddTo({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const playlists = useStore(lib, (x) => x.playlists),
    [name, setName] = useState('');
  const add = async (id: string, nm: string) => {
    await addToPlaylist(ids, { id, name: nm });
    onDone();
  };
  const create = async () => {
    await addToPlaylist(ids, { create: name });
    onDone();
  };
  return (
    <div className={s.addTo} role="dialog" aria-label={tx('s.addToPl')}>
      <form
        className={s.newRow}
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <input
          className={s.input}
          autoFocus
          placeholder={tx('s.newPlaylist')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label={tx('s.plName')}
        />
        <button type="submit" className={s.solid}>
          <Icon n="plus" size={14} />
          {tx('s.newPlaylist')}
        </button>
        <button type="button" className={s.x} onClick={onDone} aria-label={tx('s.close')}>
          ✕
        </button>
      </form>
      <ul>
        {playlists.map((p) => (
          <li key={p.id}>
            <button type="button" className={s.row} onClick={() => add(p.id, p.name)}>
              <Icon n="lyrics" size={14} />
              <span className={s.text}>
                <b>{p.name}</b>
                <small>{tx('s.tracks', { n: p.tracks.length })}</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
