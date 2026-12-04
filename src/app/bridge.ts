import type { SettingValues } from './settings/schema';
import type { AudioContentId, LyricsRevision, MetadataRevision, TrackId } from '../core/media-identity';
// What the page may ask the desktop for (electron/preload.cjs), typed. In the web build there is no desktop: files are
// handed over as downloads and nothing else exists.

export interface Track {
  id: TrackId;
  file: string;
  folder: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  genre: string[];
  year: number | null;
  date?: string;
  copyright?: string;
  isrc?: string[];
  upc?: string;
  track: number | null;
  disc: number | null;
  duration: number;
  codec: string;
  bitrate: number;
  /** the sound: sample rate (Hz), bit depth, lossless, the file's extension */ sampleRate: number;
  bits: number;
  channels?: number;
  mediaRevision?: string;
  audioContentId?: AudioContentId | null;
  identityState?: 'verified' | 'pending' | 'unverified' | 'protected';
  metadataRevision?: MetadataRevision;
  lyricsRevision?: LyricsRevision;
  lossless: boolean;
  ext: string;
  composer: string;
  lyricist: string;
  cover: string | null;
  lrc: boolean;
  embedded: boolean;
  /** TTML lyrics (a .ttml beside it, or a TTML tag) */ ttml?: boolean;
  protected: boolean;
  /** a song of an online source: which, and (once fetched and kept) the tier it came at. Not kept yet, `remote` says
   *  whether this account may play it */
  /** (`replaced`: fetched again, it is another recording than the one its own lyrics and offsets were timed on) */
  /** (`arriving`: playing while it arrives; `gone`: let go from the cache, fetched again when it plays; `offline`: kept
   *  out of the cache's clearing) */
  origin?: { source: string; tier: string; replaced?: boolean; arriving?: boolean; gone?: boolean; offline?: boolean };
  remote?: 'ok' | 'locked' | 'gone';
  analyzed: number;
  added: number;
  plays: number;
  last: number;
  edited: boolean;
  coverSet: boolean;
  /** the fields shown from what was looked up for the song by itself (electron/auto-tags.cjs), and where */
  filled?: ('album' | 'albumArtist' | 'year' | 'genre' | 'track' | 'disc' | 'coverKey')[];
  filledFrom?: string;
  /** marked as an instrumental: its own line instead of lyrics, the record theme by default */ instrumental?: boolean;
  /** how loud it is (BS.1770), once measured: the volume balance's input */ loudness?: {
    lufs: number;
    peak: number;
  } | null;
  tags: {
    title: string;
    artist: string;
    album: string;
    albumArtist: string;
    year: number | null;
    genre: string[];
    track: number | null;
    disc: number | null;
  };
}
export interface Playlist {
  id: string;
  name: string;
  created: number;
  tracks: string[];
  /** a cover the user chose for it (a cover key); without one it shows its songs' covers */
  cover?: string;
  /** followed from an online source's playlist (electron/playlist-sync.cjs): which, and when it was last synced (ms) */
  link?: { source: string; list: string; at: number };
}
/** a song of the library and the same recording on an online source (its twin), and which of them plays */
export interface Twin {
  online: TrackId;
  version?: 'online';
}
export interface LibView {
  folders: string[];
  tracks: Track[];
  /** songs kept from online sources: not the library's, listed apart for the online page */
  online?: Track[];
  favorites: string[];
  playlists: Playlist[];
  /** online songs the listener added to the library: listed with its own songs (state.ts libraryTracks) */
  added?: TrackId[];
  /** library songs with a twin on an online source, by the library song */
  twins?: Record<TrackId, Twin>;
  identityConflicts?: { id: TrackId; file: string; reason: 'missing' | 'changed' }[];
}
/** What changed in the library since the last update: songs whose view changed (new ones join at the end), songs that
 *  left it, and any list that changed. */
export interface LibPatch extends Partial<Omit<LibView, 'tracks'>> {
  tracks: Track[];
  removed: TrackId[];
}

export interface AnalysisToken {
  id: TrackId;
  content: AudioContentId;
  source: string;
  epoch: number;
  revision: number;
  settings: string;
}
/** What is bound to one song: its lyric style, lyric timing, the lock, its MV. */
export interface SongData {
  /** the listener's word spacing, line by line (lyrics/spacing.ts) */ spacing?: Record<string, string>;
  style?: unknown;
  lshift?: number;
  locked?: boolean;
  mv?: { name: string; offset: number } | null;
  mvOn?: boolean;
  v?: number;
  unbind?: boolean;
}
export interface LyricsFound {
  id: string;
  source: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  synced?: string;
  plain?: string;
  translation?: string;
  transliteration?: string;
  format: string;
  precision: 'plain' | 'line' | 'word';
  warnings: string[];
  delta: number | null;
}
export type Settings = SettingValues & { platform?: string; version?: string };
type Off = () => void;
export interface DesktopApi {
  setEditing(on: boolean): Promise<boolean>;
  saveDialog(o: { defaultPath: string; filters: { name: string; extensions: string[] }[] }): Promise<string | null>;
  openWrite(path: string): Promise<number>;
  write(id: number, data: Uint8Array, pos: number): Promise<void>;
  close(id: number): Promise<number>;
  abort(id: number): Promise<void>;
  saveText(path: string, text: string): Promise<void>;
  showItem(path: string): Promise<void>;
  platform: string;
  win(op: 'min' | 'max' | 'close' | 'full' | 'mini'): Promise<{ max: boolean; full: boolean; mini?: boolean } | null>;
  onWin(f: (s: { max: boolean; full: boolean; mini?: boolean; min?: boolean }) => void): Off;
  /** whether a song is playing (the taskbar's play / pause button shows it) */ playing?(on: boolean): Promise<void>;
  onMedia(f: (op: 'toggle' | 'next' | 'prev') => void): Off;
  settings(): Promise<Settings>;
  setSettings(p: Partial<Settings>): Promise<Settings>;
  /** the settings as the main process has them, when they change from elsewhere (the desktop lyrics' own buttons) */
  onSettings?(f: (s: Settings) => void): Off;
  /** the lyrics on the desktop (electron/desk.cjs): fed by the main window, read by their own */
  deskFeed?(d: DeskFeed): void;
  onDeskFeed?(f: (d: DeskFeed) => void): Off;
  onDeskState?(f: (s: DeskState) => void): Off;
  deskState?(): Promise<DeskState>;
  deskOp?(op: 'lock' | 'bigger' | 'smaller' | 'close'): Promise<boolean>;
}
/** What the desktop lyrics show: three lines from the one being sung (or it and its translation) (each its words and, timed word by word, each
 *  character's time), the song's time and whether it plays (they run on from it between feeds). */
export interface DeskFeed {
  id: string | null;
  t: number;
  playing: boolean;
  advanceMs?: number;
  revision?: number;
  /** a line and its translation (two rows) instead of three lines */
  paired?: boolean;
  /** `sub`: a row that is the line above's translation */
  lines: { t: number; text: string; units: { c: string; t: number | null; sp: boolean }[]; sub?: boolean }[];
  /** the index in `lines` of the line being sung (-1: none yet) */ cur: number;
}
export interface DeskState {
  locked: boolean;
  size: number;
  hovered: boolean;
}
export interface LibApi {
  get(): Promise<LibView>;
  openWorkshopAudio(): Promise<{ id: string; name: string } | null>;
  closeWorkshopAudio(id: string): Promise<void>;
  addFolder(): Promise<LibView>;
  removeFolder(d: string): Promise<LibView>;
  rescan(): Promise<boolean>;
  /** the background tasks' failed items (identities, rhythm, loudness), tried again */
  retryFailed(): Promise<boolean>;
  favorite(id: string, on: boolean): Promise<boolean>;
  /** an online song added to the library, or taken out of it */
  addToLibrary(id: string, on: boolean): Promise<boolean>;
  playlist(op: string, a?: unknown, b?: unknown): Promise<unknown>;
  /** a library song and its twin: which plays (`version`: 'online' or 'local'), or they are told apart (`unpair`) */
  twin(id: TrackId, op: 'version' | 'unpair', value?: 'online' | 'local'): Promise<boolean>;
  played(id: string): Promise<void>;
  analysis(id: string, version?: number): Promise<unknown>;
  analysisToken(id: string): Promise<AnalysisToken | null>;
  saveAnalysis(id: string, a: unknown, token: AnalysisToken): Promise<boolean>;
  saveLoudness(id: string, l: { lufs: number; peak: number } | null, token: AnalysisToken): Promise<boolean>;
  analysisFailed(id: string, why: string, token: AnalysisToken): Promise<boolean>;
  /** analyse these songs again (their cached analysis dropped), first in the queue */ reanalyze(
    ids: string[] | 'all',
  ): Promise<boolean>;
  /** a cached analysis found sound: not checked again until a new version */ verified(
    id: string,
    version: number,
    token: AnalysisToken,
  ): Promise<void>;
  /** unchecked caches, plus unclassified older caches when a better analysis is available */ unverified(
    version: number,
    inspectQuality?: boolean,
  ): Promise<string[]>;
  /** the caches (rhythm, loudness, thumbnails) cleared; every song is analysed again */ clearCaches(): Promise<boolean>;
  /** everything Cadenza keeps — library, songs' data, caches, settings — removed, and the app restarted */ resetAll(): Promise<void>;
  taskDetails(): Promise<BackgroundTasks>;
  nextAnalysis(
    version: number,
    omit?: string[],
    capability?: string,
  ): Promise<{ id: string; only?: 'loudness'; upgrade?: true } | null>;
  prioritize(ids: string[]): Promise<void>;
  song(id: string): Promise<SongData | null>;
  setSong(id: string, d: SongData): Promise<boolean>;
  /** the lyrics that play, and the translation and reading kept beside them in files of their own (playback/lyric-text.ts
   *  lays them in) */
  lyrics(id: string): Promise<{
    source: 'lrc' | 'embedded' | 'ttml';
    text: string;
    translation?: string;
    transliteration?: string;
    /** word-timed lyrics: the line-timed LRC beside them that the translation and reading were timed on */
    timing?: string;
  } | null>;
  lyricSources(id: string): Promise<LyricSources | null>;
  selectLyrics(id: string, source: string): Promise<boolean>;
  mutateLyrics(
    id: string,
    request: LyricMutation,
  ): Promise<{ ok: boolean; target?: 'tag' | 'lrc' | 'ttml'; why?: string }>;
  /** a copy saved where the listener picks ('bound': an online song's, made its own lyrics as well) */
  exportLyrics(id: string, text: string): Promise<boolean | 'bound'>;
  /** let go what was looked up for these songs (their tags and covers), or for every song with the lyrics found too */
  clearFilled(ids?: TrackId[]): Promise<boolean>;
  writeLyrics(
    id: string,
    t: string,
    target?: 'tag' | 'lrc' | 'ttml',
  ): Promise<{ ok: boolean; target?: 'tag' | 'lrc' | 'ttml'; why?: string }>;
  importLyricsFile(): Promise<string | null>;
  cancelLyricSearch(): Promise<void>;
  searchLyrics(q: object): Promise<LyricsFound[]>;
  clearMeta(id: string, part: 'tags' | 'cover' | 'all'): Promise<boolean>;
  instrumental(id: string, on: boolean): Promise<boolean>;
  editMeta(id: string, f: object): Promise<boolean>;
  setCover(id: string, how: { file?: boolean; reset?: boolean }): Promise<boolean>;
  bindMv(id: string): Promise<{ name: string; offset: number } | null>;
  onChanged(f: (v: LibView) => void): Off;
  onPatch(f: (p: LibPatch) => void): Off;
  onProgress(f: (p: ScanProgress) => void): Off;
  onAnalysis(f: (p: { done: number; total: number }) => void): Off;
  onWake(f: () => void): Off;
  onAnalysisInvalidated(f: (contents: string[] | null) => void): Off;
  /** lyrics found for a song by themselves (electron/auto-lyrics.cjs) */
  onLyricsFound(f: (p: { id: TrackId }) => void): Off;
}
export interface ScanProgress {
  phase: string;
  done: number;
  total: number;
  unavailable: number;
  hashing: number;
  queued: number;
}
export interface BackgroundTasks {
  progress: ScanProgress;
  cached: number;
  pending: number;
  skipped: number;
  failed: number;
  unresolved: number;
  recent: { file: string; reason: string }[];
  counters: { directories: number; tags: number; fingerprints: number; analyses: number; cacheHits: number };
}
export interface LyricTarget {
  id: string;
  label: string;
  format: 'ttml' | 'lrc' | 'yrc' | 'krc' | 'either';
}
export interface LyricField extends LyricTarget {
  text: string;
  writable: boolean;
  revision: string;
}
export interface LyricMutation {
  source: string;
  revision?: string;
  text: string | null;
}
export interface LyricSources {
  fields: LyricField[];
  targets: LyricTarget[];
  primary?: string;
  errors: string[];
}
export interface AudioApi {
  state(): Promise<any>;
  cmd(o: Record<string, unknown>): Promise<boolean>;
  /** the performance counter now, in 100 ns units (the time base of the native core's position reports) */
  qpc(): Promise<number>;
  onEvent(f: (e: any) => void): Off;
}
/** The rhythm engine's networks run natively (electron/infer.cjs): their state, the models' download, one pass. */
export interface InferApi {
  status(): Promise<{
    runtime: boolean;
    models: boolean;
    beats: boolean;
    stems: boolean;
    ep: string | null;
    errors?: { beat: string | null; separate: string | null };
    downloading: boolean;
    /** why the last download failed, if it did */
    failed?: string | null;
    size: number;
  }>;
  download(repair?: boolean): Promise<{ ok: boolean; why?: string }>;
  cancelDownload(): Promise<void>;
  /** a download's share done (0..1); null when it has ended, done or failed */
  onProgress(f: (k: number | null) => void): Off;
  run(op: 'beat', a: { spect: Float32Array }): Promise<{ beat: Float32Array; downbeat: Float32Array }>;
  run(
    op: 'separate',
    a: { left: Float32Array; right: Float32Array },
  ): Promise<{ left: Float32Array; right: Float32Array }[]>;
}

export type AiProvider = 'openai' | 'deepseek' | 'compatible';
export interface AiEntry {
  id: string;
  name: string;
  provider: AiProvider;
  base: string;
  protocol: 'responses' | 'chat';
  model: string;
  timeout: number;
  language: string;
}
type AiResult<T> = { ok: true; value: T } | { ok: false; why: string };
export interface AiTranslationRow {
  id: string;
  translation: string;
}
export interface AiTranslationPreferences {
  model: string;
  language: string;
  instructions: string;
  timeout: number;
}
interface LyricAiApi {
  state(): Promise<
    AiResult<{
      entries: AiEntry[];
      chatgpt: { connected: boolean; inference: boolean };
      preferences: { service: string; byService: Record<string, AiTranslationPreferences> };
    }>
  >;
  signIn(): Promise<AiResult<void>>;
  cancelSignIn(): Promise<AiResult<void>>;
  signOut(): Promise<AiResult<void>>;
  save(entry: Omit<AiEntry, 'id'> & { id?: string; key: string }): Promise<AiResult<AiEntry>>;
  remove(id: string): Promise<AiResult<void>>;
  models(id: string): Promise<AiResult<string[]>>;
  preferences(input: AiTranslationPreferences & { service: string }): Promise<AiResult<void>>;
  translate(input: {
    service: string;
    model: string;
    language: string;
    context: string;
    instructions: string;
    timeout?: number;
    rows: Array<{ id: string; text: string }>;
  }): Promise<AiResult<AiTranslationRow[]>>;
  cancel(): Promise<AiResult<void>>;
}

/** What the listener makes and chooses, kept with the library (electron/kept.cjs). */
export type KeptKey = 'themes' | 'motions' | 'project' | 'choices' | 'queue';
export interface KeptApi {
  /** the items read at start, and whether an earlier build's copies in the page were taken over already */
  start(): Promise<{ values: Partial<Record<KeptKey, unknown>>; moved: boolean } | null>;
  get(key: KeptKey): Promise<unknown>;
  set(key: KeptKey, value: unknown): Promise<boolean>;
  move(values: Partial<Record<KeptKey, unknown>>): Promise<boolean>;
}

const W = (typeof window !== 'undefined' ? window : {}) as any;
export const D: DesktopApi | null = W.cadenzaDesktop ?? null;
export const LyricAI: LyricAiApi | null = W.cadenzaLyricAI ?? null;
export const Lib: LibApi | null = W.cadenzaLib ?? null;
export const Online: OnlineApi | null = W.cadenzaOnline ?? null;
export const Kept: KeptApi | null = W.cadenzaKept ?? null;
export const AudioOut: AudioApi | null = W.cadenzaAudio ?? null;
export const Infer: InferApi | null = W.cadenzaInfer ?? null;
export const desktop = !!D;

export const coverUrl = (key: string | null | undefined, full = false) =>
  // (an online song not kept yet shows its source's own picture)
  key ? (key.startsWith('https://') ? key : `cadenza://${full ? 'cover' : 'thumb'}/${key}`) : '';
export const mediaUrl = (id: string, revision?: string) =>
  `cadenza://media/${id}${revision ? `?rev=${encodeURIComponent(revision)}` : ''}`;
/** A song decoded by the native core for the standard output, at its own rate, from `at` seconds. */
export const pcmUrl = (id: string, revision: string, at: number) =>
  `cadenza://pcm/${id}?rev=${encodeURIComponent(revision)}&at=${at}`;

/* ---------- online sources (electron/online.cjs) ---------- */
/** why a request to a source failed */
export type OnlineWhy =
  | 'verify'
  | 'region'
  | 'signed-out'
  | 'cooldown'
  | 'locked'
  | 'preview'
  | 'gone'
  | 'network'
  | 'service'
  | 'canceled'
  | 'off';
export type OnlineResult<T> = { ok: true; value: T } | { ok: false; why: OnlineWhy };
export interface OnlineSource {
  id: string;
  on: boolean;
  caps: { signIn: 'qr'; search: boolean; playlists: boolean; lyrics: boolean; tiers: string[] };
  status: 'signed-out' | 'connected' | 'expired';
  /** whether the sign-in is kept for the next start (no secure storage: only until the app closes) */
  kept: boolean;
  /** `member`: whether the account has the source's membership (null: the source did not say) */
  account: { name: string; avatar: string; member: boolean | null } | null;
}
/** a song of a source as listed: `id` is the one it plays (and is kept) under */
export interface OnlineSong {
  id: TrackId;
  source: string;
  title: string;
  artist: string;
  album: string;
  cover: string;
  duration: number;
  state: 'ok' | 'locked' | 'gone';
}
export interface OnlineList {
  id: string;
  name: string;
  cover: string;
  count: number;
  liked: boolean;
  mine: boolean;
}
export interface OnlineSignIn {
  source: string;
  phase: 'code' | 'waiting' | 'scanned' | 'expired' | 'done' | 'failed';
  url?: string;
  /** the code as a picture, where the source's sign-in service draws it itself (QQ) */
  image?: string;
  why?: OnlineWhy;
}
export interface OnlineCache {
  bytes: number;
  songs: number;
  /** of them kept offline */
  offline: number;
  /** the size the settings allow (bytes) */
  limit: number;
}
export interface OnlineApi {
  state(): Promise<OnlineResult<OnlineSource[]>>;
  /** the online songs the listener's lists hold that were never fetched (they show, and fetch, after a restart) */
  catalogue(): Promise<OnlineResult<OnlineSong[]>>;
  /** keep these listed songs in the catalogue (a list now holds them) */
  pin(ids: string[]): Promise<OnlineResult<void>>;
  signIn(source: string): Promise<OnlineResult<boolean>>;
  cancelSignIn(source: string): Promise<OnlineResult<void>>;
  signOut(source: string): Promise<OnlineResult<boolean>>;
  search(source: string, q: string, page: number): Promise<OnlineResult<{ songs: OnlineSong[]; more: boolean }>>;
  playlists(source: string): Promise<OnlineResult<OnlineList[]>>;
  playlist(
    source: string,
    list: string,
    offset: number,
  ): Promise<OnlineResult<{ songs: OnlineSong[]; total: number; next: number | null }>>;
  /** keep a source's playlist in the library: followed (`follow`) or copied once; the new playlist's id */
  take(source: string, list: string, name: string, follow: boolean): Promise<OnlineResult<string>>;
  /** what syncing a followed playlist would change, and the token that writes it */
  syncPreview(id: string): Promise<OnlineResult<{ token: string; added: OnlineSong[]; removed: OnlineSong[] }>>;
  /** write a sync the listener saw */
  syncApply(id: string, token: string): Promise<OnlineResult<boolean>>;
  /** make a listed song playable (fetched and kept): the kept song */
  fetch(id: TrackId, token: string): Promise<OnlineResult<Track>>;
  cancel(token: string): Promise<OnlineResult<void>>;
  /** what the online songs take on this computer */
  cacheUsage(): Promise<OnlineResult<OnlineCache>>;
  /** empty the cache, but for the songs kept offline and `keep` (playing now) */
  clearCache(keep: TrackId[]): Promise<OnlineResult<OnlineCache>>;
  /** keep a song offline (fetched whole now when it is not here), or let it be cleared again */
  keepOffline(id: TrackId, on: boolean): Promise<OnlineResult<boolean>>;
  onChanged(f: (s: OnlineSource[]) => void): Off;
  onSignIn(f: (s: OnlineSignIn) => void): Off;
  onProgress(f: (p: { id: TrackId; done: number; total: number }) => void): Off;
  /** a kept song's platform lyrics were fetched again (its source's lyrics got better since it was kept) */
  onLyrics(f: (p: { id: TrackId }) => void): Off;
}

/* ---------- files ---------- */
/** In a browser a finished file is offered as a download. */
export async function offerFile(filename: string, blob: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 4000);
}
/** Desktop: ask for a path first, then stream every write to it (positional, so the muxer can patch box sizes). */
export function pickSavePath(name: string, kind: 'mp4' | 'json') {
  if (!D) return Promise.resolve(null);
  return D.saveDialog({
    defaultPath: name,
    filters:
      kind === 'mp4' ? [{ name: 'MP4', extensions: ['mp4'] }] : [{ name: 'Cadenza project', extensions: ['json'] }],
  });
}
export function fileSink(path: string) {
  let id: number | null = null;
  const d = D!;
  return {
    async write(data: Uint8Array, pos: number) {
      if (id == null) id = await d.openWrite(path);
      await d.write(id, data, pos);
    },
    async close() {
      if (id == null) id = await d.openWrite(path);
      const size = await d.close(id);
      return { path, size };
    },
    async abort() {
      if (id != null) await d.abort(id);
    },
  };
}
export const slug = (s: string) =>
  (s || 'cadenza')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'cadenza';
