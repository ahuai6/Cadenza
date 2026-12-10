// The library's commands: what can be done with a song, with several songs, with a playlist.
import { tx } from '../../i18n';
import { Lib, Online, type Track } from '../bridge';
import { asKept, sourceName } from '../online';
import { lib, toast, inLibrary, trackOf, ui, artistNames, libraryIndex, libraryTracks } from '../state';
import { startSelect } from '../selection';
import { enqueue, forgetPrepared, playIds, playNext } from '../playback/player';
import { setInstrumental } from '../playback/song-data';
import { define, type Where } from './registry';
import { editingOn } from '../editing';

const isFav = (id: string) => lib.get().favorites.includes(id);
/** what works on a song, for an online song not fetched yet: fetched and kept first (online.ts asKept); `audio`: what
 *  works on the whole of its audio waits for all of it to be here */
async function kept(t: Track, then: (t: Track) => unknown, audio = false) {
  const k = await asKept(t, audio);
  if (k) await then(k);
}

/** Add songs to a playlist, or to a new one of that name; says so. (Shared by the menu and by any form that asks.) */
export async function addToPlaylist(ids: string[], into: { id: string; name: string } | { create: string }) {
  if ('create' in into) {
    const name = into.create.trim() || tx('s.untitledPl');
    await Lib?.playlist('create', name, ids);
    toast(tx('s.addedTo', { name }));
  } else {
    await Lib?.playlist('add', into.id, ids);
    toast(tx('s.addedTo', { name: into.name }));
  }
}
/** The place the songs kept offline are listed (the settings' list): chosen songs "deleted" there are let go from it,
 *  kept as they are in the library (a target's `playlist`, as 'favorites' is the favourites'). */
export const OFFLINE_LIST = 'offline';
export const renamePlaylist = (id: string, name: string) =>
  name.trim() ? Lib?.playlist('rename', id, name.trim()) : null;

/* ---------- one song ---------- */
// (choosing several songs of its list, this one first: views/Library.tsx TrackList, 4.0.0)
define({
  id: 'track.select',
  on: 'track',
  section: 'play',
  icon: 'select',
  label: () => tx('s.select'),
  when: (t) => !!t.owner,
  run: (t) => startSelect(t.owner, [t.track.id]),
});
define({
  id: 'track.play',
  on: 'track',
  section: 'play',
  icon: 'play',
  label: () => tx('s.play'),
  when: (t) => !t.track.protected,
  // (the songs it is listed with play on after it)
  run: (t) => {
    const ids = t.list.map((x) => x.id);
    return playIds(ids, ids.indexOf(t.track.id));
  },
});
define({
  id: 'track.enqueue',
  on: 'track',
  section: 'play',
  icon: 'queue',
  label: () => tx('s.queue.add'),
  when: (t) => !t.track.protected,
  run: (t) => enqueue([t.track.id]),
});
define({
  id: 'track.playNext',
  on: 'track',
  section: 'play',
  icon: 'next',
  label: () => tx('s.queue.next'),
  when: (t) => !t.track.protected,
  run: (t) => playNext([t.track.id]),
});

define({
  id: 'track.favorite',
  on: 'track',
  section: 'collect',
  icon: 'heart',
  label: (t) => tx(isFav(t.track.id) ? 's.unfav' : 's.fav'),
  // (an online song too, fetched or not: the lists keep it as they keep a library song)
  run: (t) => Lib?.favorite(t.track.id, !isFav(t.track.id)),
});
define({
  id: 'track.addToPlaylist',
  on: 'track',
  section: 'collect',
  icon: 'plus',
  label: () => tx('s.addToPl'),
  // (a menu of the playlists there are, and a new one — which needs the interface to ask its name)
  when: (_t, h) => !!h.ask,
  sub: (t, h) => {
    const pls = lib.get().playlists;
    return [
      ...pls.map((p) => ({ label: p.name, icon: 'playlist', run: () => void addToPlaylist([t.track.id], p) })),
      ...(pls.length ? ['-' as const] : []),
      {
        label: tx('s.newPlaylist') + '…',
        icon: 'plus',
        run: async () => {
          const n = await h.ask!(tx('s.newPlaylist'), tx('s.plName'), tx('s.untitledPl'));
          if (n != null) addToPlaylist([t.track.id], { create: n });
        },
      },
    ];
  },
});
define({
  id: 'track.removeFromPlaylist',
  on: 'track',
  section: 'collect',
  icon: 'close',
  label: () => tx('s.removeFromPl'),
  // (in the list of songs kept offline, letting one go is track.keepOffline's: the same words, once)
  when: (t) => !!t.playlist && t.playlist !== OFFLINE_LIST,
  // (the favourites are a list too: taken out of it, a song is no longer a favourite)
  run: (t) =>
    t.playlist === 'favorites' ? Lib?.favorite(t.track.id, false) : Lib?.playlist('remove', t.playlist!, [t.track.id]),
});
define({
  id: 'track.toWorkshop',
  editing: true,
  on: 'track',
  section: 'make',
  icon: 'workshop',
  label: () => tx('s.toWorkshop'),
  // (the workshop is a place of the edit mode: out of it, no way there — 4.0.0-alpha.23)
  when: (t, h) => !t.track.protected && !!h.toWorkshop && editingOn(),
  run: (t, h) => kept(t.track, (k) => h.toWorkshop!(k), true),
});
define({
  id: 'track.exportVideo',
  on: 'track',
  section: 'make',
  icon: 'film',
  label: () => tx('s.exportMp4'),
  when: (t, h) => !t.track.protected && !!h.exportVideo,
  run: (t, h) => kept(t.track, (k) => h.exportVideo!(k, t.list), true),
});
define({
  id: 'track.editTags',
  editing: true,
  on: 'track',
  section: 'make',
  icon: 'tag',
  label: () => tx('s.meta.menu'),
  // (an online song's too, kept or not, and whether or not this account may play it: its tags are the listener's,
  // kept by its identity in Cadenza — electron/library.cjs editMeta; it is not fetched for them, 2026-12-08)
  when: (t, h) => !!h.editTags,
  run: (t, h) => h.editTags!(t.track),
});
define({
  id: 'track.reanalyze',
  on: 'track',
  section: 'make',
  icon: 'refresh',
  label: () => tx('s.reanalyze'),
  // (an online song not fetched has no reading to do again: it is read once it is fetched)
  when: (t) => !t.track.protected && !t.track.remote,
  run: (t) => {
    forgetPrepared(t.track.id);
    Lib?.reanalyze([t.track.id]);
    toast(tx('s.reanalyzed', { name: t.track.title }));
  },
});
// (what was looked up for a song by itself — its cover, album, year… — let go: 4.0.0 phase 7)
const filledOf = (ids: string[]) => lib.get().tracks.filter((t) => ids.includes(t.id) && t.filled?.length);
define({
  id: 'track.clearFilled',
  on: 'track',
  section: 'make',
  icon: 'close',
  label: () => tx('s.filled.clear'),
  when: (t) => !!t.track.filled?.length,
  run: async (t) => {
    if (await Lib?.clearFilled([t.track.id]).catch(() => false)) toast(tx('s.filled.cleared'));
  },
});
define({
  id: 'track.instrumental',
  editing: true,
  on: 'track',
  section: 'make',
  icon: 'note',
  label: (t) => tx(t.track.instrumental ? 's.instr.off' : 's.instr.on'),
  when: (t) => !t.track.protected,
  // (an online song is marked as it is listed: none of its audio is needed — electron/library.cjs setInstrumental)
  run: (t) => setInstrumental(t.track.id, !t.track.instrumental),
});
define({
  id: 'track.addToLibrary',
  on: 'track',
  section: 'collect',
  icon: 'plus',
  label: (t) => tx(inLibrary(t.track.id) ? 's.lib.remove' : 's.lib.add'),
  // (an online song, kept or not: listed in the library with its own songs, its source still shown)
  when: (t) => !!t.track.origin && !(t.track.remote && t.track.protected),
  run: async (t) => {
    const on = !inLibrary(t.track.id);
    if (await Lib?.addToLibrary(t.track.id, on).catch(() => false))
      toast(tx(on ? 's.lib.added' : 's.lib.removed', { title: t.track.title }));
  },
});
define({
  id: 'track.keepOffline',
  on: 'track',
  section: 'collect',
  icon: 'download',
  label: (t) => tx(t.track.origin?.offline ? 's.ol.offline.off' : 's.ol.offline.on'),
  // (an online song: kept on this computer whatever the cache's size, or let go with the rest again)
  when: (t) => !!t.track.origin && !(t.track.remote && t.track.protected),
  run: async (t) => {
    const on = !t.track.origin?.offline;
    const r = await Online?.keepOffline(t.track.id, on).catch(() => null);
    toast(tx(r?.ok && r.value ? (on ? 's.ol.offline.kept' : 's.ol.offline.let') : 's.ol.why.service'));
  },
});

/* ---------- where a song belongs: its album, its artists (4.0.0, the listener's wish) ---------- */
/** Where one of a song's names leads: its page in the library when the library files the song under it; for an online
 *  song the library does not hold, a search of its source (an album asked for with its artist). */
function whereOf(t: Track, kind: 'album' | 'artist', name: string): Where | null {
  if (!name.trim()) return null;
  const L = lib.get(),
    idx = libraryIndex(libraryTracks(L), L.favorites),
    key = name.trim().toLowerCase();
  const filed = (kind === 'album' ? idx.albums : idx.artists).find((g) => g.key === key);
  if (filed?.tracks.some((x) => x.id === t.id)) {
    // (none from the page it would lead to: an album's songs, listed on the album's page)
    const u = ui.get();
    return u.page === 'library' && u.layer === 'none' && u.detail?.kind === kind && u.detail.key === key
      ? null
      : { kind, key };
  }
  if (t.origin)
    return { source: t.origin.source, q: kind === 'album' ? [name, artistNames(t.artist)[0]].join(' ').trim() : name };
  return null;
}
/** the label of a way to a song's album or artist: its page, or its source searched for it */
const goLabel = (w: Where | null, kind: 'album' | 'artist') =>
  !w || 'key' in w
    ? tx(kind === 'album' ? 's.goAlbum' : 's.goArtist')
    : tx(kind === 'album' ? 's.findAlbumOn' : 's.findArtistOn', { name: sourceName(w.source) });
const goIcon = (w: Where | null, kind: 'album' | 'artist') =>
  w && 'source' in w ? 'search' : kind === 'album' ? 'disc' : 'user';
/** a song's artists, each with where it leads: its credited artists, and the album artist it is filed under too — a
 *  song credited under one name and filed under another (电音香水, filed as Perfume) had no way to its page, and the
 *  menu offered none (4.0.0, the listener) */
const artistWays = (t: Track) => {
  const names = [...new Set([...artistNames(t.artist), ...artistNames(t.albumArtist || '')])];
  return names
    .map((name) => ({ name, w: whereOf(t, 'artist', name) }))
    .filter((x): x is { name: string; w: Where } => !!x.w)
    .filter((x, i, all) => all.findIndex((y) => sameWhere(y.w, x.w)) === i);
};
const sameWhere = (a: Where, b: Where) =>
  'key' in a && 'key' in b ? a.kind === b.kind && a.key === b.key : JSON.stringify(a) === JSON.stringify(b);
define({
  id: 'track.goAlbum',
  on: 'track',
  section: 'go',
  icon: (t) => goIcon(whereOf(t.track, 'album', t.track.album), 'album'),
  label: (t) => goLabel(whereOf(t.track, 'album', t.track.album), 'album'),
  when: (t, h) => !!h.show && !!whereOf(t.track, 'album', t.track.album),
  run: (t, h) => {
    const w = whereOf(t.track, 'album', t.track.album);
    if (w) h.show?.(w);
  },
});
define({
  id: 'track.goArtist',
  on: 'track',
  section: 'go',
  icon: (t) => goIcon(artistWays(t.track)[0]?.w ?? null, 'artist'),
  label: (t) => goLabel(artistWays(t.track)[0]?.w ?? null, 'artist'),
  when: (t, h) => !!h.show && artistWays(t.track).length > 0,
  run: (t, h) => {
    const w = artistWays(t.track)[0]?.w;
    if (w) h.show?.(w);
  },
  // (a song of several artists: a choice of each, by name)
  sub: (t, h) => {
    const ways = artistWays(t.track);
    return ways.length > 1 ? ways.map(({ name, w }) => ({ label: name, run: () => h.show?.(w) })) : null;
  },
});

/* ---------- several songs as one: an album, an artist, a genre ---------- */
define({
  id: 'tracks.clearFilled',
  on: 'tracks',
  section: 'make',
  icon: 'close',
  label: () => tx('s.filled.clear'),
  when: (t) => filledOf(t.ids).length > 0,
  run: async (t) => {
    if (await Lib?.clearFilled(filledOf(t.ids).map((x) => x.id)).catch(() => false)) toast(tx('s.filled.cleared'));
  },
});
define({
  id: 'tracks.play',
  on: 'tracks',
  section: 'play',
  icon: 'play',
  label: () => tx('s.playAll'),
  when: (t) => t.ids.length > 0,
  run: (t) => playIds(t.ids, 0),
});
define({
  id: 'tracks.enqueue',
  on: 'tracks',
  section: 'play',
  icon: 'queue',
  label: () => tx('s.queue.add'),
  when: (t) => t.ids.length > 0,
  run: (t) => {
    enqueue(t.ids);
    toast(tx('s.queue.addedN', { n: t.ids.length }));
  },
});
define({
  id: 'tracks.playNext',
  on: 'tracks',
  section: 'play',
  icon: 'next',
  label: () => tx('s.queue.next'),
  when: (t) => t.ids.length > 0,
  run: (t) => playNext(t.ids),
});
// (a selection's, as one song's: collected, put in a playlist, an online song kept in the library — 4.0.0)
define({
  id: 'tracks.favorite',
  on: 'tracks',
  section: 'collect',
  icon: 'heart',
  label: (t) => tx(t.ids.length && t.ids.every(isFav) ? 's.unfav' : 's.fav'),
  when: (t) => t.ids.length > 0,
  run: (t) => {
    const on = !t.ids.every(isFav);
    return Promise.all(t.ids.filter((id) => isFav(id) !== on).map((id) => Lib?.favorite(id, on)));
  },
});
define({
  id: 'tracks.addToPlaylist',
  on: 'tracks',
  section: 'collect',
  icon: 'plus',
  label: () => tx('s.addToPl'),
  when: (t, h) => t.ids.length > 0 && !!h.ask,
  sub: (t, h) => {
    const pls = lib.get().playlists;
    return [
      ...pls.map((p) => ({ label: p.name, icon: 'playlist', run: () => void addToPlaylist(t.ids, p) })),
      ...(pls.length ? ['-' as const] : []),
      {
        label: tx('s.newPlaylist') + '…',
        icon: 'plus',
        run: async () => {
          const n = await h.ask!(tx('s.newPlaylist'), tx('s.plName'), tx('s.untitledPl'));
          if (n != null) addToPlaylist(t.ids, { create: n });
        },
      },
    ];
  },
});
/** the online songs of these not in the library yet (those an account may not play left out) */
const notAdded = (ids: string[]) =>
  ids.filter((id) => {
    const tr = trackOf(id);
    return !!tr?.origin && !(tr.remote && tr.protected) && !inLibrary(id);
  });
define({
  id: 'tracks.addToLibrary',
  on: 'tracks',
  section: 'collect',
  icon: 'plus',
  label: () => tx('s.lib.add'),
  when: (t) => notAdded(t.ids).length > 0,
  run: async (t) => {
    const ids = notAdded(t.ids),
      done = await Promise.all(ids.map((id) => Lib?.addToLibrary(id, true).catch(() => false)));
    toast(tx('s.lib.addedN', { n: done.filter(Boolean).length }));
  },
});

/** What deleting chosen songs does where they are listed: taken out of the playlist (the favourites are one), or — in
 *  the library — an online song taken out of it again and a song of the library's folders deleted, its file to the
 *  Recycle Bin (asked first). Online songs not in the library are not the listener's to delete. */
function deletable(t: { ids: string[]; playlist?: string }) {
  if (t.playlist) return { list: t.ids, online: [] as string[], files: [] as string[] };
  const online: string[] = [],
    files: string[] = [];
  for (const id of t.ids) {
    const tr = trackOf(id);
    if (!tr) continue;
    if (tr.origin) {
      if (inLibrary(id)) online.push(id);
    } else files.push(id);
  }
  return { list: [] as string[], online, files };
}
define({
  id: 'tracks.delete',
  on: 'tracks',
  section: 'remove',
  icon: 'trash',
  danger: true,
  label: (t) =>
    tx(
      t.playlist === 'favorites'
        ? 's.unfav'
        : t.playlist === OFFLINE_LIST
          ? 's.ol.offline.off'
          : t.playlist
            ? 's.removeFromPl'
            : 's.delete',
    ),
  // (chosen songs only: an album's or an artist's menu does not delete them all)
  when: (t, h) => {
    if (!t.chosen) return false;
    const d = deletable(t);
    return d.list.length + d.online.length + (h.confirm ? d.files.length : 0) > 0;
  },
  run: async (t, h) => {
    const d = deletable(t),
      n = t.ids.length;
    if (t.playlist === 'favorites') {
      await Promise.all(d.list.map((id) => Lib?.favorite(id, false)));
      return toast(tx('s.unfavN', { n }));
    }
    if (t.playlist === OFFLINE_LIST) {
      // (each let go on its own: one the service refuses does not keep the others)
      const done = await Promise.all(
        d.list.map((id) =>
          Online?.keepOffline(id, false).then(
            (r) => r.ok && r.value,
            () => false,
          ),
        ),
      );
      const let_ = done.filter(Boolean).length;
      return toast(let_ ? tx('s.ol.offline.letN', { n: let_ }) : tx('s.ol.why.service'));
    }
    if (t.playlist) {
      await Lib?.playlist('remove', t.playlist, d.list);
      return toast(tx('s.removedFromPlN', { n }));
    }
    if (
      d.files.length &&
      !(await h.confirm?.(tx('s.trash.title', { n: d.files.length }), tx('s.trash.d'), tx('s.trash.yes'), true))
    )
      return false;
    await Promise.all(d.online.map((id) => Lib?.addToLibrary(id, false)));
    const gone = d.files.length ? ((await Lib?.trash(d.files).catch(() => 0)) ?? 0) : 0;
    toast(tx('s.deletedN', { n: d.online.length + gone }) + (gone < d.files.length ? ' ' + tx('s.trash.some') : ''));
  },
});

/* ---------- a playlist ---------- */
define({
  id: 'playlist.play',
  on: 'playlist',
  section: 'play',
  icon: 'play',
  label: () => tx('s.playAll'),
  when: (t) => t.ids.length > 0,
  run: (t) => playIds(t.ids, 0),
});
define({
  id: 'playlist.enqueue',
  on: 'playlist',
  section: 'play',
  icon: 'queue',
  label: () => tx('s.queue.add'),
  when: (t) => t.ids.length > 0,
  run: (t) => {
    enqueue(t.ids);
    toast(tx('s.queue.addedN', { n: t.ids.length }));
  },
});
define({
  id: 'playlist.playNext',
  on: 'playlist',
  section: 'play',
  icon: 'next',
  label: () => tx('s.queue.next'),
  when: (t) => t.ids.length > 0,
  run: (t) => playNext(t.ids),
});

define({
  id: 'playlist.rename',
  on: 'playlist',
  section: 'collect',
  icon: 'type',
  label: () => tx('s.rename'),
  // (the favourites are not a playlist of the user's making: neither renamed nor deleted)
  when: (t, h) => t.id !== 'favorites' && !!h.ask,
  run: async (t, h) => {
    const n = await h.ask!(tx('s.rename'), tx('s.plName'), t.name);
    if (n) renamePlaylist(t.id, n);
  },
});
// a playlist's cover: a picture the user chose, or (without one) its songs' covers laid out as a poster
const coverOf = (id: string) => lib.get().playlists.find((p) => p.id === id)?.cover;
define({
  id: 'playlist.cover',
  on: 'playlist',
  section: 'collect',
  icon: 'image',
  label: () => tx('s.plCover'),
  when: (t) => t.id !== 'favorites' && !!Lib,
  run: async (t) => {
    const r = await Lib?.playlist('cover', t.id, 'pick');
    if (r === 'bad') toast(tx('s.plCoverBad'));
  },
});
define({
  id: 'playlist.coverReset',
  on: 'playlist',
  section: 'collect',
  icon: 'refresh',
  label: () => tx('s.plCoverReset'),
  when: (t) => t.id !== 'favorites' && !!coverOf(t.id),
  run: (t) => Lib?.playlist('cover', t.id, null),
});
define({
  id: 'playlist.delete',
  on: 'playlist',
  section: 'remove',
  icon: 'trash',
  danger: true,
  label: () => tx('s.delete'),
  when: (t) => t.id !== 'favorites',
  // (asked first, where the interface can ask: a playlist is the listener's own work and nothing brings it back —
  // deleted at one press, a slip of the menu lost it, 4.0.0-alpha.41)
  run: async (t, h) => {
    if (
      h.confirm &&
      !(await h.confirm(tx('pl.deleteAsk', { name: t.name }), tx('pl.deleteText'), tx('s.delete'), true))
    )
      return;
    // (from its own page: the page goes back to the playlists)
    if (ui.get().detail?.key === t.id) ui.set({ detail: null });
    return Lib?.playlist('delete', t.id);
  },
});
