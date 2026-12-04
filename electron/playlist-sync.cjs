// A source's playlist kept in the library, as the listener asked for it (a playlist's own menu on the online page):
// followed (it stays linked, and is synced again when the listener asks) or copied once (a playlist of the library's
// like any other). Nothing is taken from an account unasked, and nothing is written back to a platform.
//
// A followed playlist may be edited in the library. It keeps what its source listed when it was last synced (`base`),
// so a sync is a three-way merge of that, the source now and the playlist now: what the listener did stays (songs
// added, removed, the order), songs the source added since come in beside their neighbours there, and songs the source
// removed that the listener left alone go. The changes are shown before they are written.
//
// A song of the source may stand for a song of the library (the same recording, matched when it comes in, library.cjs
// matchLocal): the playlist then holds the library's song, and its source's song is its twin. `keyOf` gives the
// source's song an entry stands for, so the merge sees through that.

/** the most songs a followed playlist takes from its source */
const SYNC_MAX = 5000;

/** a name as compared: its letters and digits, in lower case */
const nameKey = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
/** the artists named in a credit, each as compared */
const artistKeys = (s) =>
  String(s || '')
    .split(/\s*(?:[/,;&\u3001\uff0c\uff0f\uff06]|\bfeat\.?|\bft\.)\s*/i)
    .map(nameKey)
    .filter(Boolean);
/** two recordings further apart in length than this are not the same one (seconds) */
const TWIN_SECONDS = 3;
/**
 * Which songs of the library (`own`: { id, title, artist, duration }) these songs of a source are, online id to library
 * id: the same title, an artist in common, and lengths within TWIN_SECONDS; only where exactly one library song fits,
 * and one library song for one song of the source. `twins` (library.cjs db.twins): a pair already made is kept while
 * its library song is here (`present`); a library song with a twin, or told apart from this song, is not paired again.
 */
function pairUp(songs, own, twins, present = () => true) {
  const byTitle = new Map();
  for (const t of own) {
    const k = nameKey(t.title);
    if (!k) continue;
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push({ id: t.id, artists: artistKeys(t.artist), duration: t.duration });
  }
  const taken = new Map();
  for (const [local, twin] of Object.entries(twins)) if (twin.online) taken.set(twin.online, local);
  const used = new Set(taken.values());
  const out = new Map();
  for (const s of songs) {
    if (taken.has(s.id)) {
      if (present(taken.get(s.id))) out.set(s.id, taken.get(s.id));
      continue;
    }
    const artists = artistKeys(s.artist);
    const fits = (byTitle.get(nameKey(s.title)) || []).filter(
      (c) =>
        c.artists.some((a) => artists.includes(a)) &&
        (!c.duration || !s.duration || Math.abs(c.duration - s.duration) <= TWIN_SECONDS) &&
        !twins[c.id]?.apart?.includes(s.id) &&
        !used.has(c.id),
    );
    if (fits.length !== 1) continue;
    out.set(s.id, fits[0].id);
    used.add(fits[0].id);
  }
  return out;
}

/**
 * The three-way merge. `base`: the source's song ids as last synced; `remote`: as they are now; `local`: the
 * playlist's entries now; `keyOf(entry)`: the source's song an entry stands for (itself, when it is not a twin);
 * `entryOf(id)`: the entry a source's song comes in as. Answers the playlist's entries after the sync and what changed
 * (source ids).
 */
function merge({ base, remote, local, keyOf = (id) => id, entryOf = (id) => id }) {
  const was = new Set(base);
  const now = new Set(remote);
  const added = remote.filter((id) => !was.has(id));
  const removed = new Set(base.filter((id) => !now.has(id)));
  // (a song the source removed goes only where it came from the source: one the listener added stays)
  const out = local.filter((entry) => !removed.has(keyOf(entry)));
  const at = new Map(out.map((entry, i) => [keyOf(entry), i]));
  const brought = [];
  for (const id of added) {
    // (already here: the listener added it too)
    if (at.has(id)) continue;
    const i = remote.indexOf(id);
    // (beside its neighbour in the source: after the nearest one before it that is here, else before the nearest one
    // after it, else at the end)
    let place = -1;
    for (let j = i - 1; j >= 0 && place < 0; j--) if (at.has(remote[j])) place = at.get(remote[j]) + 1;
    for (let j = i + 1; j < remote.length && place < 0; j++) if (at.has(remote[j])) place = at.get(remote[j]);
    if (place < 0) place = out.length;
    out.splice(place, 0, entryOf(id));
    for (const [k, p] of at) if (p >= place) at.set(k, p + 1);
    at.set(id, place);
    brought.push(id);
  }
  const gone = local.filter((entry) => removed.has(keyOf(entry))).map(keyOf);
  return { tracks: out, added: brought, removed: gone };
}

/**
 * Following and syncing, between the online host (online.cjs: a playlist's songs) and the library (library.cjs: its
 * playlists, and which of its songs a source's song is). A sync waits for the listener's yes: `preview` reads the
 * source and answers what would change; `apply` writes that reading, merged with the playlist as it is then.
 */
function createPlaylistSync({ online, library, now = Date.now }) {
  /** readings shown and not yet written, by playlist (one each: a newer preview replaces it) */
  const pending = new Map();
  let tokens = 0;

  /** a source's playlist, read whole: its songs as the page lists them, and the entry each comes in as */
  async function read(source, list) {
    const songs = (await online.playlistSongs(source, list, SYNC_MAX)).slice(0, SYNC_MAX);
    const twins = library.matchLocal(songs);
    return { songs, ids: songs.map((s) => s.id), twins, entryOf: (id) => twins.get(id) || id };
  }

  /** Keep a source's playlist in the library: followed (`follow` true) or copied once. Answers the new playlist's id. */
  async function take(source, list, name, follow) {
    const r = await read(source, list);
    const tracks = [...new Set(r.ids.map(r.entryOf))];
    return library.keepPlaylist({
      name,
      tracks,
      twins: r.twins,
      link: follow ? { source, list: String(list), base: r.ids, at: now() } : null,
    });
  }

  /** What syncing a followed playlist would change (song records, for the page to name), and a token to write it. */
  async function preview(id) {
    const p = library.linkedPlaylist(id);
    if (!p) throw Object.assign(new Error('not followed'), { code: 'gone' });
    const r = await read(p.link.source, p.link.list);
    const m = merge({ base: p.link.base, remote: r.ids, local: p.tracks, keyOf: library.keyOf, entryOf: r.entryOf });
    const token = 's' + ++tokens;
    pending.set(id, { token, link: p.link, remote: r.ids, twins: r.twins, entryOf: r.entryOf });
    const named = (ids) => ids.map((k) => r.songs.find((s) => s.id === k) || online.describe(k)).filter(Boolean);
    return {
      token,
      added: named(m.added),
      removed: named(m.removed),
    };
  }

  /** Write a sync the listener saw (`token` from its preview), merged with the playlist as it is now. */
  function apply(id, token) {
    const r = pending.get(id);
    const p = library.linkedPlaylist(id);
    if (!r || r.token !== token || !p || p.link.source !== r.link.source || p.link.list !== r.link.list) return false;
    pending.delete(id);
    const m = merge({ base: p.link.base, remote: r.remote, local: p.tracks, keyOf: library.keyOf, entryOf: r.entryOf });
    return library.syncedPlaylist(id, { tracks: m.tracks, base: r.remote, twins: r.twins, at: now() });
  }

  return { take, preview, apply };
}

module.exports = { merge, pairUp, createPlaylistSync, SYNC_MAX, TWIN_SECONDS };
