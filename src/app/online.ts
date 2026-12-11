// Online sources, for the interface (either one): each source's state and the sign-in under way (from
// electron/online.cjs), the songs its lists show, and making one of them playable before it plays. A listed song is a
// Track of its own here until it is fetched; then the kept song (lib.online) stands in for it, under the same id.
import { currentLang, tx } from '../i18n';
import {
  Lib,
  Online,
  type LibView,
  type OnlineHome,
  type OnlineDiscover,
  type OnlineList,
  type OnlineResult,
  type OnlineSignIn,
  type OnlineSong,
  type OnlineSource,
  type OnlineWhy,
  type Track,
} from './bridge';
import { createStore } from '../core/emitter';
import { lib, listedOnline, markedInstrumental, patchLibrary, toast, trackOf, withOnlineTags } from './state';

export const online = createStore({
  sources: [] as OnlineSource[],
  /** the sign-in under way, if any */
  signIn: null as OnlineSignIn | null,
  /** how far each song being fetched is (0..1) */
  progress: {} as Record<string, number>,
  /** where the online page is: the source (HOME: every source at once), the shelf, the playlist open and whether it was
   *  opened from the home page (kept while the page is away) */
  view: { source: '', shelf: 'search', list: null } as {
    source: string;
    shelf: 'search' | 'lists';
    list: { id: string; name: string; home?: boolean } | null;
  },
  /** the last search, and what it found so far */
  found: { source: '', q: '', songs: [] as OnlineSong[], more: false, busy: false, why: null as OnlineWhy | null },
  /** counts the searches asked from elsewhere (a song's menu: its album or artist on its source) — the search box takes
   *  their words when it changes */
  asked: 0,
});

/** the online page's home: every source signed in at once (chosen as a source is; 2026-12-08) */
export const HOME = 'home';
/** the sources turned on (the online page and its title-bar entry show only when there is one) */
export const sourcesOn = (s: OnlineSource[]) => s.filter((x) => x.on);
/** a source's own name */
export const sourceName = (id: string) => tx('s.ol.' + id);
/** why something failed, in a sentence */
export const whyText = (why: OnlineWhy | string) => tx('s.ol.why.' + why);

/** A listed song as a row of a list: the kept song when there is one, else a Track of what the source said. */
export function asTrack(s: OnlineSong): Track {
  const kept = lib.get().online?.find((t) => t.id === s.id);
  if (kept) return kept;
  const t: Track = {
    id: s.id,
    file: '',
    folder: '',
    title: s.title,
    artist: s.artist,
    album: s.album,
    albumArtist: '',
    genre: [],
    year: null,
    track: null,
    disc: null,
    duration: s.duration,
    codec: '',
    bitrate: 0,
    sampleRate: 0,
    bits: 0,
    lossless: false,
    ext: '',
    composer: '',
    lyricist: '',
    cover: s.cover || null,
    lrc: false,
    embedded: false,
    // (a song this account may not play is listed, dimmed, and does not play)
    protected: s.state !== 'ok',
    instrumental: markedInstrumental(s.id),
    origin: { source: s.source, tier: '' },
    remote: s.state,
    analyzed: 0,
    added: 0,
    plays: 0,
    last: 0,
    edited: false,
    coverSet: false,
    tags: {
      title: s.title,
      artist: s.artist,
      album: s.album,
      albumArtist: '',
      year: null,
      genre: [],
      track: null,
      disc: null,
    },
  };
  // (with the listener's own tags over what the source said)
  const shown = withOnlineTags(t);
  listedOnline.set(t.id, shown);
  // (only so many listed songs are remembered: the oldest go first)
  if (listedOnline.size > 20000) listedOnline.delete(listedOnline.keys().next().value!);
  return shown;
}

/** A source's answer: its value, or a thrown OnlineError naming why. */
export class OnlineError extends Error {
  constructor(readonly why: OnlineWhy) {
    super('online:' + why);
  }
}
async function answer<T>(r: Promise<OnlineResult<T>> | undefined): Promise<T> {
  if (!r) throw new OnlineError('service');
  const v = await r;
  if (!v.ok) throw new OnlineError(v.why);
  return v.value;
}
export const search = (source: string, q: string, page: number) => answer(Online?.search(source, q, page));
export const playlists = (source: string): Promise<OnlineList[]> => answer(Online?.playlists(source));
export const playlist = (source: string, list: string, offset: number) =>
  answer(Online?.playlist(source, list, offset));
export const discover = (source: string): Promise<OnlineDiscover> => answer(Online?.discover(source));

/* ---------- what a source puts forward (its charts, its recommended playlists), fetched ahead ---------- */
/** how long after the app starts the charts are fetched (ms): the library and the first song first */
const PREFETCH_AFTER_MS = 4000;
/** how old the charts may be before the page asks again, in the background, showing what it has meanwhile (ms) */
const DISCOVER_FRESH_MS = 10 * 60_000;
const discovered = new Map<string, { value: OnlineDiscover; at: number }>();
const discovering = new Map<string, Promise<OnlineDiscover>>();
/** A source's charts and recommended playlists as last fetched (null: not yet). */
export const discoveredNow = (source: string) => discovered.get(source)?.value ?? null;
/** A source's charts and recommended playlists, fetched (one request at a time per source) and kept. */
export function discoverKept(source: string): Promise<OnlineDiscover> {
  let run = discovering.get(source);
  if (!run) {
    run = discover(source).then(
      (value) => {
        discovered.set(source, { value, at: Date.now() });
        discovering.delete(source);
        return value;
      },
      (e) => {
        discovering.delete(source);
        throw e;
      },
    );
    discovering.set(source, run);
  }
  return run;
}
/** Whether the charts kept are old enough to ask again. */
export const discoverStale = (source: string) => Date.now() - (discovered.get(source)?.at ?? 0) > DISCOVER_FRESH_MS;
let prefetchTimer = 0;
/** Fetch the charts of every source turned on, a while after the start and when one is turned on: the online page then
 *  shows them as it opens. */
function prefetchDiscover() {
  clearTimeout(prefetchTimer);
  prefetchTimer = window.setTimeout(() => {
    for (const src of sourcesOn(online.get().sources))
      if (discoverStale(src.id)) void discoverKept(src.id).catch(() => {});
  }, PREFETCH_AFTER_MS);
}

/* ---------- searching as the listener types ---------- */
/** how long typing rests before the search is sent (ms) */
const TYPE_REST_MS = 700;
/** the fewest letters a search in Latin letters is sent with (one Chinese or Japanese character is a word) */
const MIN_LATIN = 2;
/** how long a search's songs are reused for the same words (ms), and how many searches are kept */
const FOUND_FRESH_MS = 5 * 60_000;
const FOUND_KEPT = 30;
const foundKept = new Map<string, { songs: OnlineSong[]; more: boolean; at: number }>();
let typeTimer = 0;
/** Words worth a request: not empty, and more than one Latin letter. */
const worthSearching = (q: string) => {
  const t = q.trim();
  return !!t && (t.length >= MIN_LATIN || /[^\x00-\x7f]/.test(t));
};
/**
 * The search box changed: searched once typing rests — not while an input method is still composing a word (each
 * letter of its spelling is not a search), not for a single Latin letter. `now`: Enter pressed, sent at once.
 */
export function searchTyped(source: string, q: string, { composing = false, now = false } = {}) {
  clearTimeout(typeTimer);
  if (composing) return;
  if (now) return void searchOnline(source, q, 0);
  if (!q.trim()) return void searchOnline(source, q, 0);
  if (!worthSearching(q)) return;
  typeTimer = window.setTimeout(() => void searchOnline(source, q, 0), TYPE_REST_MS);
}
let searchRun = 0;
/**
 * Search a source, as either interface asks: the found songs go into the store (`online.found`), a later search wins
 * over one still under way, and `page` past 0 adds the next page to what was found.
 */
/** A search of a source asked from elsewhere than its search box (a song's menu): the online page at that source's
 *  search, with these words in its box. */
export function findOnline(source: string, q: string) {
  online.set({ view: { ...online.get().view, source, shelf: 'search', list: null }, asked: online.get().asked + 1 });
  void searchOnline(source, q, 0);
}
export async function searchOnline(source: string, q: string, page: number) {
  const run = ++searchRun;
  const f = online.get().found;
  const query = q.trim();
  if (!query) {
    online.set({ found: { source, q, songs: [], more: false, busy: false, why: null } });
    return;
  }
  const key = source + '\0' + query;
  // (the same words searched again a moment later — typed back, or the page reopened: what was found is still good)
  const kept = page ? null : foundKept.get(key);
  if (kept && Date.now() - kept.at < FOUND_FRESH_MS) {
    online.set({ found: { source, q, songs: kept.songs, more: kept.more, busy: false, why: null } });
    return;
  }
  if (!page && f.source === source && f.q.trim() === query && f.busy) return;
  online.set({ found: { ...f, source, q, busy: true, why: null, ...(page ? {} : { songs: [], more: false }) } });
  try {
    const r = await search(source, query, page);
    if (run !== searchRun) return;
    const before = page ? online.get().found.songs : [];
    const songs = [...before, ...r.songs];
    online.set({ found: { source, q, songs, more: r.more, busy: false, why: null } });
    foundKept.delete(key);
    foundKept.set(key, { songs, more: r.more, at: Date.now() });
    if (foundKept.size > FOUND_KEPT) foundKept.delete(foundKept.keys().next().value!);
  } catch (e) {
    if (run === searchRun)
      online.set({ found: { ...online.get().found, busy: false, why: e instanceof OnlineError ? e.why : 'service' } });
  }
}

/* ---------- the radio's stations (the space, docs/records/ONLINE.md section 7) ---------- */
/** the songs a station plays at a time (the first page of its list) */
const STATION_SONGS = 200;
/** The stations the radio can be tuned to: each source connected, playing the account's liked songs. */
export const stations = () => sourcesOn(online.get().sources).filter((s) => s.status === 'connected');
/**
 * A source's station: its liked songs, in a shuffled order, for the radio to play in place of the queue (the player is
 * the caller's: space/bind.ts). Null when there is nothing to play (said in a toast).
 */
export async function stationSongs(source: string): Promise<string[] | null> {
  const name = sourceName(source);
  try {
    const liked = (await playlists(source)).find((p) => p.liked);
    if (!liked) throw new OnlineError('service');
    const songs = (await playlist(source, String(liked.id), 0)).songs.slice(0, STATION_SONGS);
    const ids = songs
      .map(asTrack)
      .filter((t) => !t.protected)
      .map((t) => t.id);
    if (!ids.length) {
      toast(tx('sp.radio.empty', { name }), 4200);
      return null;
    }
    // (a station plays its songs in no set order: shuffled once as it is tuned)
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    return ids;
  } catch (e) {
    toast(whyText(e instanceof OnlineError ? e.why : 'service'), 4200);
    return null;
  }
}

export const signIn = (source: string) => {
  online.set({ signIn: { source, phase: 'code' } });
  return answer(Online?.signIn(source)).catch((e: OnlineError) => {
    online.set({ signIn: { source, phase: 'failed', why: e.why } });
  });
};
export const cancelSignIn = (source: string) => {
  online.set({ signIn: null });
  void Online?.cancelSignIn(source);
};
export const signOut = (source: string) => answer(Online?.signOut(source));
/** a phone sign-in's two steps: the code texted to the number, then the sign-in with it (an OnlineError says why not) */
export const phoneCode = (source: string, phone: string) => answer(Online?.phoneCode(source, phone));
export const phoneSignIn = (source: string, phone: string, code: string) =>
  answer(Online?.phoneSignIn(source, phone, code));

/** Keep a source's playlist in the library, as the listener asked: followed (synced again when asked) or copied. */
export async function followList(source: string, list: string, name: string, follow: boolean) {
  try {
    await answer(Online?.take(source, list, name, follow));
    toast(tx(follow ? 's.ol.follow.done' : 's.ol.copy.done', { name }));
  } catch (e) {
    toast(whyText(e instanceof OnlineError ? e.why : 'service'), 4200);
  }
}
/** Whether a source's playlist is followed by one of the library's already. */
export const isFollowed = (source: string, list: string) =>
  lib.get().playlists.some((p) => p.link?.source === source && p.link.list === list);
/** Follow several of a source's playlists at once (after connecting it: ui/OnlineSyncAsk.tsx), one after another, those
 *  followed already left as they are; one notice for all of them, or the first failure's. */
export async function followLists(source: string, lists: { id: string; name: string }[]) {
  let n = 0;
  for (const x of lists) {
    if (isFollowed(source, x.id)) continue;
    try {
      await answer(Online?.take(source, x.id, x.name, true));
      n++;
    } catch (e) {
      toast(whyText(e instanceof OnlineError ? e.why : 'service'), 4200);
      return n;
    }
  }
  if (n) toast(tx('s.ol.syncAsk.done', { n }));
  return n;
}
/** the first few titles of songs, as a list in a sentence */
function titles(songs: OnlineSong[]) {
  const SHOWN = 5;
  const list = new Intl.ListFormat(currentLang(), { type: 'conjunction' }).format(
    songs.slice(0, SHOWN).map((s) => s.title),
  );
  return songs.length > SHOWN ? list + '…' : list;
}
/**
 * Sync a playlist followed from a source: what changed there is shown, and written on the listener's yes (merged with
 * what they did to it in the library, electron/playlist-sync.cjs).
 */
export async function syncPlaylist(
  p: { id: string; name: string; link?: { source: string } },
  confirm: (title: string, text: string, yes: string) => Promise<boolean | null | undefined>,
) {
  const source = sourceName(p.link?.source ?? '');
  try {
    const r = await answer(Online?.syncPreview(p.id));
    if (r.added.length || r.removed.length) {
      const text = [
        r.added.length ? tx('s.pl.sync.added', { source, n: r.added.length, titles: titles(r.added) }) : '',
        r.removed.length ? tx('s.pl.sync.removed', { source, n: r.removed.length, titles: titles(r.removed) }) : '',
        tx('s.pl.sync.keep'),
      ];
      if (
        !(await confirm(tx('s.pl.sync.title', { name: p.name }), text.filter(Boolean).join(' '), tx('s.pl.sync.yes')))
      )
        return;
    }
    const done = await answer(Online?.syncApply(p.id, r.token));
    if (done) toast(tx(r.added.length || r.removed.length ? 's.pl.sync.done' : 's.pl.sync.none', { name: p.name }));
  } catch (e) {
    toast(whyText(e instanceof OnlineError ? e.why : 'service'), 4200);
  }
}

/** One song in several places (electron/versions.cjs): its lead, its versions (the lead first), the one chosen, and
 *  whether the library keeps it (not: found together on the home page only, kept once a version is chosen there). */
export interface Versions {
  lead: string;
  members: string[];
  chosen: string | null;
  kept: boolean;
}
/** the songs the home page found to be one, not kept (each song to its group) */
let foundTogether = new Map<string, Versions>();
let groupsOf: { twins: LibView['twins']; by: Map<string, Versions> } | null = null;
/** the versions of the song this one is (null: it is in no group) */
export function versionsOf(id: string): Versions | null {
  const twins = lib.get().twins;
  let known = groupsOf;
  if (!known || known.twins !== twins) {
    const by = new Map<string, Versions>();
    for (const [lead, t] of Object.entries(twins || {})) {
      const members = [lead, ...(t.online ? [t.online] : []), ...(t.others || [])];
      const chosen = t.version === 'online' ? (t.online ?? null) : (t.version ?? null);
      const group = { lead, members, chosen, kept: true };
      for (const m of members) by.set(m, group);
    }
    known = groupsOf = { twins, by };
  }
  return known.by.get(id) ?? foundTogether.get(id) ?? null;
}
/** Make the versions of a song the listener's: a group found on the home page kept by the library (false: it could
 *  not be). */
export async function keepVersions(v: Versions) {
  if (!v.kept && !(await Lib?.twin(v.members, 'merge'))) return false;
  return true;
}

/* ---------- the home page ---------- */
let home: OnlineHome | null = null;
/** what the home page showed last (shown at once when it opens again, then asked anew) */
export const homeNow = () => home;
/** the home page being asked for, shared by whoever asks meanwhile */
let homeAsked: Promise<OnlineHome> | null = null;
/** The home page asked anew: each source's playlists, the songs liked on them, the groups among those (not kept). */
export function loadHome(): Promise<OnlineHome> {
  homeAsked ??= askHome().finally(() => (homeAsked = null));
  return homeAsked;
}
async function askHome(): Promise<OnlineHome> {
  const r = await answer(Online!.home());
  home = r;
  const next = new Map<string, Versions>();
  for (const members of r.groups) {
    const group = { lead: members[0], members, chosen: null, kept: false };
    for (const m of members) next.set(m, group);
  }
  foundTogether = next;
  return r;
}
/** The home page's songs, one for each song however many sources it is liked on (the first source's version stands for
 *  it; which plays is the listener's choice, versionsOf). */
export function homeSongs(r: OnlineHome): OnlineSong[] {
  const seen = new Set<string>();
  const out: OnlineSong[] = [];
  for (const s of r.songs) {
    const key = versionsOf(s.id)?.lead ?? s.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}
/** The song whose audio plays for this one: the version the listener chose for its song, else itself. */
export function mediaOf(id: string): string {
  const chosen = versionsOf(id)?.chosen;
  return chosen && trackOf(chosen) ? chosen : id;
}
/** the other versions that may play when this one (`own`) will not: the library's first, those that play */
export const fallbacksOf = (id: string, own = mediaOf(id)) =>
  (versionsOf(id)?.members ?? []).filter((m) => m !== own && trackOf(m) && !trackOf(m)!.protected);
/** whether a song plays: itself, or a version of it (one the platform will not give has one that plays) */
export const playable = (id: string) => {
  const t = trackOf(id);
  return !!t && (!t.protected || fallbacksOf(id, id).length > 0);
};

let tokens = 0;
/**
 * Before an online song plays: make it playable (fetch it whole and keep it, unless it is kept). The player waits for
 * this; when the request is given up (another song chosen) the fetch is withdrawn. Nothing to do for a library song.
 */
export async function ensurePlayable(id: string, signal: AbortSignal) {
  // (every online song is asked for: one kept answers at once while its file is there, and is fetched again — at the
  // tier it had — when the cache no longer holds it)
  const t = trackOf(id);
  if (!t?.origin || !Online) return;
  if (t.remote && t.protected) throw new OnlineError(t.remote === 'gone' ? 'gone' : 'locked');
  const token = 'f' + ++tokens;
  const withdraw = () => void Online!.cancel(token);
  signal.addEventListener('abort', withdraw, { once: true });
  try {
    const kept = await answer(Online.fetch(id, token)).catch((e: unknown) => {
      // (a song the platform would not give this account is listed dimmed from now on, as its source now lists it)
      if (e instanceof OnlineError && (e.why === 'locked' || e.why === 'preview' || e.why === 'gone')) {
        const listed = listedOnline.get(id);
        if (listed) Object.assign(listed, { protected: true, remote: e.why === 'gone' ? 'gone' : 'locked' });
      }
      throw e;
    });
    signal.throwIfAborted();
    // (taken in at once: the library's own update of the page comes a moment later)
    lib.set(patchLibrary(lib.get(), { tracks: [], removed: [], online: [kept] }));
  } finally {
    signal.removeEventListener('abort', withdraw);
    const { [id]: _, ...rest } = online.get().progress;
    online.set({ progress: rest });
  }
}

/** The online songs the listener's lists hold that were never fetched: registered as rows before the queue and the
 *  lists are read at start (actions/boot.ts waits for it). */
export async function loadCatalogue() {
  const r = await Online?.catalogue().catch(() => null);
  if (r?.ok) for (const s of r.value) asTrack(s);
}
/** A list now holds these songs (the queue, as it is kept): the online ones not fetched go into the catalogue. */
export function pinOnline(ids: string[]) {
  const listed = ids.filter((id) => listedOnline.get(id) && !lib.get().online?.some((k) => k.id === id));
  if (listed.length) void Online?.pin(listed).catch(() => {});
}
/**
 * An online song as a song of the library, for what works on its audio (its information, its cover, reading its
 * rhythm again, the workshop, a video): fetched and kept first when it is not, then the same as any song. Null when it
 * cannot be (why said in a toast).
 */
export async function asKept(t: Track, audio = true): Promise<Track | null> {
  // (`audio`: what works on the whole of its audio; else a song the library holds, its file here or not, will do)
  if (!t.remote && (!audio || (!t.origin?.gone && !t.origin?.arriving))) return t;
  toast(tx('s.ol.fetching', { title: t.title }));
  const controller = new AbortController();
  try {
    if (t.remote || t.origin?.gone) await ensurePlayable(t.id, controller.signal);
    // (what works on the whole of its audio waits for the rest of it to arrive)
    return await whole(t.id);
  } catch (e) {
    toast(whyText(e instanceof OnlineError ? e.why : 'service'), 4200);
    return null;
  }
}
/** the kept song once all of it is here (null when its fetch failed meanwhile, or it takes past `ms`) */
function whole(id: string, ms = 10 * 60 * 1000): Promise<Track | null> {
  const now = () => lib.get().online?.find((k) => k.id === id) ?? null;
  return new Promise((resolve) => {
    const check = () => {
      const t = now();
      if (t && !t.origin?.arriving && !t.origin?.gone) return done(t), true;
      if (!t || t.origin?.gone) return done(null), true;
      return false;
    };
    const timer = setTimeout(() => done(null), ms);
    const off = lib.subscribe(() => void check());
    function done(t: Track | null) {
      clearTimeout(timer);
      off();
      resolve(t);
    }
    check();
  });
}

/** Listen to the main process: the sources' state, the sign-in, the fetches' progress. Returns the cleanup. */
export function bindOnline(): () => void {
  if (!Online) return () => {};
  void Online.state().then((r) => {
    if (!r.ok) return;
    online.set({ sources: r.value });
    prefetchDiscover();
  });
  const offs = [
    () => clearTimeout(prefetchTimer),
    Online.onChanged((sources) => {
      const before = new Set(sourcesOn(online.get().sources).map((x) => x.id + x.status));
      online.set({ sources });
      // (a source turned on or signed in: its charts fetched ahead; the found songs of before are of another account)
      if (sourcesOn(sources).some((x) => !before.has(x.id + x.status))) {
        foundKept.clear();
        for (const x of sources) discovered.delete(x.id);
        prefetchDiscover();
      }
    }),
    Online.onSignIn((s) => {
      const now = online.get().signIn;
      // (a sign-in closed in the meantime stays closed)
      // (the code's address or picture comes once, with the code: what follows keeps showing it)
      if (now && now.source === s.source)
        online.set({ signIn: { ...s, url: s.url ?? now.url, image: s.image ?? now.image } });
    }),
    Online.onProgress((p) => {
      if (!(p.total > 0)) return;
      // (a song arriving while it plays reports until it is whole; then it is forgotten here)
      const { [p.id]: _, ...rest } = online.get().progress;
      online.set({ progress: p.done >= p.total ? rest : { ...rest, [p.id]: p.done / p.total } });
    }),
  ];
  return () => offs.forEach((f) => f());
}

/** how long after the sources are known the home page is asked for ahead of its opening (ms): after the app's start has
 *  had its turn */
const HOME_AHEAD_MS = 2500;
// The online home asked for ahead, as soon as a source is signed in and again when the set of them changes, so the page
// opens with its playlists already there (the listener, 2026-12-11) rather than waiting for them then.
{
  let signedIn = '',
    timer = 0;
  online.subscribe((a) => {
    const now = sourcesOn(a.sources)
      .filter((x) => x.status === 'connected')
      .map((x) => x.id)
      .join(',');
    if (now === signedIn) return;
    signedIn = now;
    clearTimeout(timer);
    if (!now || !Online) return;
    timer = window.setTimeout(() => void loadHome().catch(() => {}), HOME_AHEAD_MS);
  });
}
