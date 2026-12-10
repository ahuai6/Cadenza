// The interface's state: a few small stores, read in components with useStore. Everything per frame (playback time,
// progress bars, the lyric highlight) goes to the DOM through refs on the engine's tick, never through these.
import { useMemo, useSyncExternalStore } from 'react';
import { createStore, type Store } from '../core/emitter';
import type { LibPatch, LibView, Settings, Track } from './bridge';
import { DEFAULTS } from './settings/schema';

export function useStore<T extends object, R = T>(s: Pick<Store<T>, 'get' | 'subscribe'>, sel?: (v: T) => R): R {
  return useSyncExternalStore(s.subscribe, () => (sel ? sel(s.get()) : (s.get() as unknown as R)));
}
export const remember = <T>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem('cz-' + k);
    return v == null ? d : JSON.parse(v);
  } catch {
    return d;
  }
};
/** what the play page is drawn over until the listener chooses another: Folia's 隐现 (user 2026-12-06; once the song's
 *  own ambient field) */
export const NP_BACKDROP = 'f-latent';
export const keep = (k: string, v: unknown) => {
  try {
    localStorage.setItem('cz-' + k, JSON.stringify(v));
  } catch {
    /* private mode */
  }
};

export type Page = 'library' | 'wall' | 'online' | 'workshop' | 'settings';
export type Detail = { kind: 'album' | 'artist' | 'genre' | 'playlist'; key: string } | null;
/** A menu's entry: an action (run), or a submenu (sub) that opens beside it. */
export interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  disabled?: boolean;
  /** a switch: shown ticked while on (menuitemcheckbox) */
  checked?: boolean;
  run?: () => void;
  sub?: (MenuItem | '-')[];
}
/** Where the user is. `layer` is what they asked to see on top of the page; the stage animates toward it. */
export const ui = createStore({
  page: 'library' as Page,
  section: 'songs',
  detail: null as Detail,
  search: '',
  layer: 'none' as 'none' | 'np' | 'fx',
  queue: false,
  win: { max: false, full: false, mini: false } as { max: boolean; full: boolean; mini?: boolean; min?: boolean },
  /** full screen over the stage, the pointer still a while: the controls rest out of sight (Shell keeps it; the title
   *  bar, the play page and the player bar all read this one value) */
  idle: false,
  modal: null as null | { kind: string; [k: string]: unknown },
  menu: null as null | { x: number; y: number; items: (MenuItem | '-')[] },
  toast: null as null | { text: string; id: number },
  wallLayout: remember('wallLayout', 'mosaic'),
  wallSource: remember('wallSource', 'all'),
  /** the play page's lyrics: their size, the soft focus on the lines around the sung one, translations shown */
  npLyr: { font: 'ui', reads: true, bg: NP_BACKDROP, ...remember('npLyr', { size: 1, blur: true, subs: true }) } as {
    /** what the page is drawn over: 'ambient' (the song's own colours) or one of Folia's backdrops (NP_BACKDROP) */
    bg: string;
    size: number;
    blur: boolean;
    subs: boolean;
    reads: boolean;
    font: string;
  },
});
export const lib = createStore({
  ...({ folders: [], tracks: [], online: [], favorites: [], playlists: [] } as LibView),
  loaded: false,
  progress: { phase: 'idle', done: 0, total: 0, hashing: 0, queued: 0, unavailable: 0 },
  analysisTask: { phase: 'idle', id: null } as {
    phase: 'idle' | 'rhythm' | 'loudness' | 'validate' | 'paused' | 'upgrade';
    id: string | null;
    stage?: import('../engine').RhythmTaskStage;
  },
  analysis: null as null | { done: number; total: number },
  /** how far the song being analysed now is (0..1), null between songs */ analysisNow: null as null | number,
  /** which song that is */ analysisFor: null as null | string,
});
export const settings = createStore<Settings>({ ...DEFAULTS, version: '' });

let toastTm = 0;
export function toast(text: string, ms = 2600) {
  ui.set({ toast: { text, id: Date.now() } });
  clearTimeout(toastTm);
  toastTm = window.setTimeout(() => ui.set({ toast: null }), ms);
}
export function openMenu(
  e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void },
  items: (MenuItem | '-' | false | null | undefined)[],
) {
  e.preventDefault();
  e.stopPropagation();
  const list = items.filter(Boolean) as (MenuItem | '-')[];
  ui.set({
    menu: {
      x: e.clientX,
      y: e.clientY,
      items: list.filter((x, i) => x !== '-' || (i > 0 && i < list.length - 1 && list[i - 1] !== '-')),
    },
  });
}

/* ---------- indexes over the library, rebuilt only when the track list changes ---------- */
export interface Group {
  key: string;
  name: string;
  tracks: Track[];
  cover: string | null;
  artist?: string;
  year?: number | null;
}
const keyOf = (s: string) => s.trim().toLowerCase();
// (made once: localeCompare given options builds a collator on every call — the index of a few thousand songs spent
// two hundred milliseconds in it, again on every change of the library, a play counted — 4.0.0-alpha.41)
/** names in a natural order (2 before 10), case and accents aside */
export const byNameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const byTitle = new Intl.Collator().compare;
/** The artists a credit names, as the library files them (its first three: "A, B & C", "A feat. B"). */
export const artistNames = (credit: string) =>
  (credit || '')
    .split(/\s*(?:,|;|、|&|\/| feat\.? | ft\.? )\s*/i)
    .filter(Boolean)
    .slice(0, 3);
export function indexOf(tracks: Track[], favorites: string[]) {
  const byId = new Map(tracks.map((t) => [t.id, t])),
    fav = new Set(favorites);
  const group = (keyF: (t: Track) => string | string[]) => {
    const m = new Map<string, Group>();
    for (const t of tracks)
      for (const raw of ([] as string[]).concat(keyF(t))) {
        const name = (raw || '').trim(),
          k = keyOf(name);
        let g = m.get(k);
        if (!g) {
          g = { key: k, name, tracks: [], cover: null };
          m.set(k, g);
        }
        g.tracks.push(t);
        if (!g.cover && t.cover) g.cover = t.cover;
      }
    return [...m.values()].sort((a, b) => +!a.key - +!b.key || byNameOrder(a.name, b.name));
  };
  const albums = group((t) => t.album).map((g) => {
    g.artist = g.tracks.map((t) => t.albumArtist || t.artist).find(Boolean) || '';
    g.year = g.tracks.map((t) => t.year).find(Boolean) || null;
    g.tracks.sort(
      (a, b) => (a.disc || 0) - (b.disc || 0) || (a.track || 0) - (b.track || 0) || byTitle(a.title, b.title),
    );
    return g;
  });
  const artists = group((t) => {
    const a = artistNames(t.albumArtist || t.artist);
    return a.length ? a : [''];
  });
  const genres = group((t) => (t.genre && t.genre.length ? t.genre : ['']));
  return { byId, fav, albums, artists, genres };
}
// (one index for every view showing the library, made again only when its songs or favorites change)
let shared: { tracks: Track[]; favorites: string[]; index: ReturnType<typeof indexOf> } | null = null;
export function libraryIndex(tracks: Track[], favorites: string[]) {
  if (shared?.tracks !== tracks || shared.favorites !== favorites)
    shared = { tracks, favorites, index: indexOf(tracks, favorites) };
  return shared.index;
}
export function useIndex() {
  const tracks = useStore(lib, libraryTracks),
    favorites = useStore(lib, (s) => s.favorites);
  return useMemo(() => libraryIndex(tracks, favorites), [tracks, favorites]);
}
/**
 * The library's songs as its shelves list them: its own, and the online songs added to it (kept or not, each still
 * showing its source). The same array while none of these change, so the views and indexes built on it stay.
 */
let libraryShown: { tracks: Track[]; added?: string[]; online?: Track[]; listed: number; out: Track[] } | null = null;
export function libraryTracks(L: Pick<LibView, 'tracks' | 'added' | 'online'>): Track[] {
  if (!L.added?.length) return L.tracks;
  const s = libraryShown;
  if (s && s.tracks === L.tracks && s.added === L.added && s.online === L.online && s.listed === listedOnline.size)
    return s.out;
  const own = positionsOf(L.tracks);
  const extra = L.added.map((id) => (own.has(id) ? null : trackOf(id))).filter((t): t is Track => !!t);
  const out = extra.length ? [...L.tracks, ...extra] : L.tracks;
  libraryShown = { tracks: L.tracks, added: L.added, online: L.online, listed: listedOnline.size, out };
  return out;
}
/** whether an online song is in the library (added to it) */
export const inLibrary = (id: string) => !!lib.get().added?.includes(id);
const positions = new WeakMap<Track[], Map<string, number>>();
/** where each song stands in a track list (made once per list) */
function positionsOf(tracks: Track[]) {
  let at = positions.get(tracks);
  if (!at) {
    at = new Map(tracks.map((t, i) => [t.id, i]));
    positions.set(tracks, at);
  }
  return at;
}
/** songs of online sources as listed, not kept yet (online.ts registers them as the online page lists them) */
export const listedOnline = new Map<string, Track>();
/** whether a listed (not kept) online song is marked as an instrumental (electron/library.cjs instrumentalsView) */
export const markedInstrumental = (id: string) => !!lib.get().instrumentals?.includes(id);
/** A listed (not kept) online song with the listener's own tags laid over what its source said (`t.tags` keeps the
 *  source's: what "back to what it says" returns to). electron/library.cjs onlineTagsView. */
export function withOnlineTags(t: Track): Track {
  const own = lib.get().onlineTags?.[t.id];
  const base = { ...t, ...t.tags, edited: false };
  if (!own || !Object.keys(own).length) return base;
  return { ...base, ...own, genre: own.genre ?? base.genre, edited: true } as Track;
}
// (a mark or a tag set or taken away: the listed songs it is about are listed again with it, as new objects for the
// views)
let marksSeen: string[] | undefined, tagsSeen: LibView['onlineTags'];
lib.subscribe(() => {
  const { instrumentals: marks, onlineTags: tags } = lib.get();
  if (marks === marksSeen && tags === tagsSeen) return;
  const tagsMoved = tags !== tagsSeen;
  marksSeen = marks;
  tagsSeen = tags;
  for (const [id, t] of listedOnline) {
    const on = !!marks?.includes(id);
    if (!!t.instrumental !== on || (tagsMoved && (tags?.[id] || t.edited)))
      listedOnline.set(id, withOnlineTags({ ...t, instrumental: on }));
  }
  libraryShown = null;
});
export const trackOf = (id: string | null | undefined) => {
  if (!id) return null;
  const { tracks, online } = lib.get();
  const i = positionsOf(tracks).get(id);
  if (i !== undefined) return tracks[i];
  // (an online song: kept, or only listed so far)
  const k = online?.length ? positionsOf(online).get(id) : undefined;
  return k !== undefined ? online![k] : (listedOnline.get(id) ?? null);
};
/** A song by id, kept current: the view redraws when that song changes — a library song's, or an online one's kept
 *  apart from the library (lib.online: its cover, laid in after it started, left the playing bar on the stand-in when
 *  only the library's songs were watched — 4.1.0). */
export const useTrack = (id: string | null | undefined) => useStore(lib, () => trackOf(id));
/** A song a list holds, by id: the library's (through its index), or an online song (kept, or listed). Every list that
 *  can hold both reads its songs through this. */
export const songOf = (idx: { byId: Map<string, Track> }, id: string) => idx.byId.get(id) ?? trackOf(id) ?? undefined;
/** The library after a patch: changed songs replaced where they stand, new ones at the end, removed ones left out;
 *  every song not in the patch keeps its object, so views of it need not be made again. */
export function patchLibrary(view: LibView, patch: LibPatch): Partial<LibView> {
  const next: Partial<LibView> = {};
  const gone = new Set(patch.removed);
  const merge = (list: Track[], changed: Track[]) => {
    const at = positionsOf(list);
    const out = list.slice();
    for (const t of changed) {
      const i = at.get(t.id);
      if (i === undefined) out.push(t);
      else out[i] = t;
    }
    return gone.size ? out.filter((t) => !gone.has(t.id)) : out;
  };
  if (patch.tracks.length || gone.size) next.tracks = merge(view.tracks, patch.tracks);
  if (patch.online?.length || (gone.size && view.online?.some((t) => gone.has(t.id))))
    next.online = merge(view.online || [], patch.online || []);
  for (const k of [
    'folders',
    'favorites',
    'playlists',
    'added',
    'twins',
    'identityConflicts',
    'instrumentals',
    'onlineTags',
  ] as const)
    if (patch[k] !== undefined) (next as Record<string, unknown>)[k] = patch[k];
  return next;
}
export const fmtTime = (s: number) => {
  s = Math.max(0, s || 0);
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};
export const match = (q: string, ...xs: unknown[]) =>
  !q || xs.some((x) => x != null && String(x).toLowerCase().includes(q));
