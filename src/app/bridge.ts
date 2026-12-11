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
/** The versions of one song, keyed by its lead (the library's song, else the first version; electron/versions.cjs):
 *  `online` the source's version paired with a library song, `others` every further one, `version` the one that plays
 *  for any of them ('online': `online`; none: each plays itself). */
export interface Twin {
  online?: TrackId;
  others?: TrackId[];
  version?: 'online' | TrackId;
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
  /** online songs marked as instrumentals that are not kept (listed only, or let go from the cache) */
  instrumentals?: TrackId[];
  /** the listener's own tags for online songs that are not kept, by song (electron/library.cjs onlineTagsView) */
  onlineTags?: Record<TrackId, Partial<Track['tags']>>;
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
/** The settings, and what the host says beside them: its platform, the app's version, and whether the one-time hints
 *  are shown (`hints`: not in a test's isolated profile, electron/main.cjs). */
export type Settings = SettingValues & { platform?: string; version?: string; hints?: boolean };
type Off = () => void;
export type WinOp = 'min' | 'max' | 'close' | 'full' | 'mini';
/** What the host gives the page (electron/ipc.contract.cjs). Members marked optional are the desktop's own — the window's
 *  buttons, a file shown in its folder — and another platform's host may leave them out; the rest every host gives
 *  (docs/ARCHITECTURE.md, 平台边界). */
/** A press of the system's: play or pause as the key toggles, play or pause as the system's own buttons ask, the song
 *  before or after, or a place in the song (seconds) the system's seek bar chose. */
export type MediaOp = 'toggle' | 'play' | 'pause' | 'next' | 'prev' | { seek: number };
/** The song the system's media controls show, and where it is. */
export interface NowPlaying {
  id: string;
  title: string;
  artist: string;
  album: string;
  /** its cover key (a picture the library keeps, or an online song's own address) */
  cover: string | null;
  status: 'playing' | 'paused';
  /** seconds */
  position: number;
  duration: number;
  prev: boolean;
  next: boolean;
}
export interface DesktopApi {
  setEditing(on: boolean): Promise<boolean>;
  saveDialog(o: { defaultPath: string; filters: { name: string; extensions: string[] }[] }): Promise<string | null>;
  openWrite(path: string): Promise<number>;
  write(id: number, data: Uint8Array, pos: number): Promise<void>;
  close(id: number): Promise<number>;
  abort(id: number): Promise<void>;
  saveText(path: string, text: string): Promise<void>;
  showItem?(path: string): Promise<void>;
  platform: string;
  /** where the host serves the library's covers, audio and models from (hostUrl) */
  mediaBase: string;
  win?(op: WinOp): Promise<{ max: boolean; full: boolean; mini?: boolean } | null>;
  onWin?(f: (s: { max: boolean; full: boolean; mini?: boolean; min?: boolean }) => void): Off;
  /** whether a song is playing (the taskbar's play / pause button shows it) */ playing(on: boolean): Promise<void>;
  /** what the system's media controls show (Windows' media flyout and lock screen); null when nothing is selected */
  nowPlaying?(d: NowPlaying | null): void;
  /** the media keys, the taskbar's buttons and the system's media controls: a player command, or a place to go to */
  onMedia(f: (op: MediaOp) => void): Off;
  settings(): Promise<Settings>;
  setSettings(p: Partial<Settings>): Promise<Settings>;
  /** the settings as the main process has them, when they change from elsewhere (the desktop lyrics' own buttons) */
  onSettings(f: (s: Settings) => void): Off;
  /** the lyrics outside the main window, fed by it: on the desktop their own window reads the feed back
   *  (electron/desk.cjs); another host shows it its own way (on a phone, a floating window over other apps) */
  deskFeed(d: DeskFeed): void;
  onDeskFeed(f: (d: DeskFeed) => void): Off;
  onDeskState(f: (s: DeskState) => void): Off;
  deskState(): Promise<DeskState>;
  deskOp(op: 'lock' | 'bigger' | 'smaller' | 'close'): Promise<boolean>;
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
  /** these songs' files moved to the Recycle Bin and let go from the library (online songs never); how many went */
  trash(ids: string[]): Promise<number>;
  playlist(op: string, a?: unknown, b?: unknown): Promise<unknown>;
  /** a library song and its twin: which plays (`version`: 'online' or 'local'), or they are told apart (`unpair`) */
  /** `version`: the version that plays (a member's id, null for each its own); `unpair`: this one told apart from the
   *  rest; `merge`: these songs (`id` a list) are one */
  twin(id: TrackId | TrackId[], op: 'version' | 'unpair' | 'merge', value?: TrackId | null): Promise<boolean>;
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
  /** the one song to read with its drum stem (a picture on the screen reads its drum hits), or null */
  drumsFor(id: string | null): Promise<void>;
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
    /** a platform's lyrics (an online source's, or found by themselves): the credits at their top are taken off */
    platform?: boolean;
    /** the translation and reading chosen to show (setLyricTracks): a language, none (null), or every one (left out) */
    tracks?: LyricTracks;
  } | null>;
  lyricSources(id: string): Promise<LyricSources | null>;
  selectLyrics(id: string, source: string): Promise<boolean>;
  /** which translation and reading of the lyrics `source` show as the song plays; no file changed, no edit mode */
  setLyricTracks(id: string, source: string, tracks: LyricTracks): Promise<boolean>;
  /** lyrics chosen from a search, kept in the profile (never in the music file) and played */
  useFoundLyrics(id: string, item: LyricsFound): Promise<boolean>;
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
  /** kept in Cadenza (a library song's kept:…, an online song's own files): written without edit mode, no music file
   *  changed (electron/library.cjs keptSource) */
  kept?: boolean;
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
  /** the translation and reading chosen to show, for the lyrics `source` (setLyricTracks) */
  tracks?: LyricTracks & { source: string };
  errors: string[];
}
/* ---------- the Hi-Fi output's protocol (native/cadenza-audio/src/player.rs, relayed by electron/audio.cjs) ---------- */
/** What the device can do: its exclusive rates (none: shared only, and why), the shared mix's rate. */
export interface HifiCaps {
  name: string;
  exclusive: boolean;
  why: string | null;
  rates: number[];
  mix: number | null;
}
/** A stream's format: as the device was opened, or as a song will be sent. */
export interface HifiFormat {
  rate: number;
  bits: number;
  containerBits: number;
  fmt: string;
  ch: number;
  exclusive: boolean;
  /** a DSD song sent as DoP (only on a song's own format, not on the device's) */
  dop?: boolean;
}
export interface HifiSource {
  rate: number;
  bits: number;
  ch: number;
  codec: string;
  lossy: boolean;
  /** a DSD song: its bit rate per channel (`rate` is the PCM it is read as) */
  dsd?: number | null;
}
export interface HifiDevice extends HifiFormat {
  open: true;
  epoch: number;
  endpoint: string | null;
  name: string;
  requestedExclusive: boolean;
  latencyMs: number;
}
/** Which load and which run of it a report is about (a seek or a resume on the same load is a new run). */
interface HifiRun {
  seq: number;
  runId: number;
  epoch: number;
}
/** Each message the native core sends, with the relay's count of the core's processes (a restarted core's messages
 *  supersede a gone one's). */
export type HifiEvent = { processEpoch: number } & (
  | { ev: 'hello'; version: string; clockProtocol: number }
  | ({ ev: 'pos'; id: string | null; t: number; run: boolean; limit: number; exact: boolean } & HifiRun & {
        source: string;
        qpc100ns: number | null;
        streamFrame: number;
        submittedFrame: number;
        at100ns?: number;
        pcmDb?: number | null;
      })
  | ({ ev: 'ended'; id: string | null; t: number } & HifiRun)
  | ({ ev: 'joined' } & HifiRun)
  // (lost and device errors: seq is null when no song was loaded)
  | {
      ev: 'lost';
      kind: string;
      msg: string;
      resume: boolean;
      t: number;
      seq: number | null;
      runId: number;
      epoch: number;
    }
  | { ev: 'barrier' | 'configured'; ticket: number; ok?: boolean }
  | { ev: 'hwvol'; supported: boolean; db?: number; level?: number }
  | { ev: 'devices'; list: { id: string; name: string }[] }
  | ({ ev: 'caps' } & HifiCaps)
  | HifiDeviceEvent
  | ({ ev: 'ready' | 'preloaded'; id: string; seq: number; dur: number | null; src: HifiSource; out: HifiFormat } & {
      resample?: boolean;
    })
  | { ev: 'loading'; id: string; seq: number }
  | { ev: 'fallback'; code: 'default' | 'back' | 'shared'; msg?: string | null }
  | {
      ev: 'error';
      code: 'command' | 'decode' | 'device';
      msg: string;
      seq?: number | null;
      runId?: number;
      epoch?: number;
    }
  | { ev: 'underrun' | 'reset' | 'stopped' }
  | { ev: 'down'; reason: string | null }
  | { ev: 'clock-source' | 'endpoint-clock'; epoch: number }
);
type HifiDeviceEvent = ({ ev: 'device' } & HifiDevice) | { ev: 'device'; open: false; epoch: number };
/** The relay's own view: whether the core runs here, and what it last said of the device. */
export interface HifiHostState {
  supported: boolean;
  processEpoch: number;
  running: boolean;
  devices: { id: string; name: string }[];
  caps: HifiCaps | null;
  device: HifiDevice | null;
  error: string | null;
}
export interface AudioApi {
  state(): Promise<HifiHostState>;
  cmd(o: Record<string, unknown>): Promise<boolean>;
  /** the host clock the native core stamps its position reports with, now, in 100 ns units (on Windows the performance counter) */
  clock(): Promise<number>;
  onEvent(f: (e: HifiEvent) => void): Off;
}
/** The rhythm engine's networks run natively by the host (electron/infer.cjs): their state, the models' download, one pass. Until the models are there (or where the host cannot run them) the page's WebGPU kernels do. */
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

/** A backup file (src/app/backup.ts makes and applies it; electron/prefs-share.cjs reads it). `library` is the host's
 *  (its lists, with the songs named so another device finds them). */
export interface BackupFile {
  cadenza: 'backup';
  format: number;
  version: string;
  at: number;
  from: string;
  settings: Record<string, unknown>;
  themes?: unknown[];
  motions?: unknown[];
  library?: unknown;
}
export type BackupWhy = 'format' | 'code' | 'network' | 'address';
export interface BackupApi {
  /** a backup file the listener picks: null when none was picked */
  open(): Promise<{ ok: true; value: BackupFile } | { ok: false; why: BackupWhy } | null>;
  /** the host's lists as a backup carries them, and this device's name */
  library(): Promise<{ library: unknown; from: string } | null>;
  /** a backup applied: its lists merged, and the saved looks and motion styles as the page merged them */
  adopt(o: {
    lists?: unknown;
    kept?: { themes?: unknown[]; motions?: unknown[] };
  }): Promise<{ lists: number; songs: number; missing: number } | null>;
}

/** The listener's devices kept in step (electron/device-sync.cjs): this device among them, the others, the code shown. */
export interface SyncState {
  on: boolean;
  me: string;
  name: string;
  devices: { id: string; name: string; near: boolean; synced: number; error: string | null }[];
  invite: { code: string; until: number } | null;
}
export interface SyncApi {
  state(): Promise<SyncState>;
  /** show a code another device joins with (false: stop showing it) */
  invite(on: boolean): Promise<{ code: string; until: number; addrs: string[] } | null>;
  /** the devices showing a code on this device's networks */
  nearby(): Promise<{ name: string; addr: string }[]>;
  /** join the devices of the one at `addr` showing `code` */
  join(addr: string, code: string): Promise<{ ok: true } | { ok: false; why: BackupWhy }>;
  /** exchange with every device on the network now */
  now(): Promise<SyncState>;
  /** take a device out (this device's own id: leave) */
  remove(id: string): Promise<SyncState>;
  onState(f: (s: SyncState) => void): () => void;
  /** settings and saved looks or motion styles another device changed, now applied here */
  onApplied(f: (d: { settings: string[]; kept: { themes?: unknown[]; motions?: unknown[] } }) => void): () => void;
}

/** The globals the host's preload script puts on the page; the desktop's own (Hi-Fi, native networks) may be absent. */
interface HostGlobals {
  cadenzaDesktop?: DesktopApi;
  cadenzaLyricAI?: LyricAiApi;
  cadenzaLib?: LibApi;
  cadenzaOnline?: OnlineApi;
  cadenzaKept?: KeptApi;
  cadenzaBackup?: BackupApi;
  cadenzaSync?: SyncApi;
  cadenzaAudio?: AudioApi;
  cadenzaInfer?: InferApi;
  cadenzaPlayer?: PlayerLine;
  cadenzaScreen?: ScreenLine;
}
/** The Android host's standard output (android: NativePlayer.kt): the songs play in the app's own player, the page
 *  sends it commands and hears what it reports, as JSON strings (playback/native-out.ts has both kinds). */
export interface PlayerLine {
  postMessage(data: string): void;
  addEventListener(type: 'message', f: (e: { data: unknown }) => void): void;
  removeEventListener(type: 'message', f: (e: { data: unknown }) => void): void;
}
const W: HostGlobals = typeof window !== 'undefined' ? (window as Window & HostGlobals) : {};
export const D: DesktopApi | null = W.cadenzaDesktop ?? null;
export const LyricAI: LyricAiApi | null = W.cadenzaLyricAI ?? null;
export const Lib: LibApi | null = W.cadenzaLib ?? null;
export const Online: OnlineApi | null = W.cadenzaOnline ?? null;
export const Kept: KeptApi | null = W.cadenzaKept ?? null;
export const Backup: BackupApi | null = W.cadenzaBackup ?? null;
export const Sync: SyncApi | null = W.cadenzaSync ?? null;
export const AudioOut: AudioApi | null = W.cadenzaAudio ?? null;
export const NativePlayerLine: PlayerLine | null = W.cadenzaPlayer ?? null;
/** The Android app's system bars (android: SystemBars.kt; system-bars.ts): their room for the page, hidden or shown as
 *  it asks — the same kind of line as the player's. */
export type ScreenLine = PlayerLine;
export const ScreenLine: ScreenLine | null = W.cadenzaScreen ?? null;
/** An address the host serves: a cover, a song's audio, the rhythm models… (`kind`, then what names it). The desktop's
 *  are cadenza://<kind>/…; another platform's host says where its are (DesktopApi.mediaBase). */
export const hostUrl = (kind: string, rest = '') => `${W.cadenzaDesktop?.mediaBase ?? 'cadenza://'}${kind}/${rest}`;
export const Infer: InferApi | null = W.cadenzaInfer ?? null;
export const desktop = !!D;
/** The window's own buttons, where the host has a window to work them (the desktop); null elsewhere, and what shows
 *  them is left out. */
export const winOp: ((op: WinOp) => void) | null = D?.win ? (op) => void D.win!(op) : null;
/** Full screen: the desktop window's own, or the page's where the host has no window buttons. */
export function toggleFullscreen() {
  if (winOp) winOp('full');
  else if (document.fullscreenElement) void document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

/** A cover's address: the picture itself (`full`), its thumbnail, or its list row's size ('row': a list's rows decode
 *  it as a quick scroll draws them). */
/** A lyric's translation and reading as they show: a language (its tag; '' for one written without), none (null), or
 *  every one (left out) — the engine's TtmlTracks. */
export interface LyricTracks {
  translation?: string | null;
  transliteration?: string | null;
}
export const coverUrl = (key: string | null | undefined, full: boolean | 'row' = false) =>
  // (an online song not kept yet shows its source's own picture)
  key ? (key.startsWith('https://') ? key : hostUrl(full === 'row' ? 'row' : full ? 'cover' : 'thumb', key)) : '';
/** A cover as the effect lyrics draw it: the picture itself; an online song's, fetched by the desktop and served with
 *  CORS (the GPU's textures and the colours read from it need a picture read with CORS, which a source's own server
 *  may not allow). */
export const pictureUrl = (key: string | null | undefined) =>
  key?.startsWith('https://') ? hostUrl('remote', `?u=${encodeURIComponent(key)}`) : coverUrl(key, true);
export const mediaUrl = (id: string, revision?: string) =>
  hostUrl('media', `${id}${revision ? `?rev=${encodeURIComponent(revision)}` : ''}`);
/** A song decoded by the native core for the standard output, at its own rate, from `at` seconds. */
export const pcmUrl = (id: string, revision: string, at: number) =>
  hostUrl('pcm', `${id}?rev=${encodeURIComponent(revision)}&at=${at}`);

/* ---------- online sources (electron/online.cjs) ---------- */
/** why a request to a source failed */
export type OnlineWhy =
  | 'verify'
  | 'sms-number'
  | 'sms-send'
  | 'sms-refused'
  | 'sms-again'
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
  /** `phone`: it also signs in with a code texted to a phone number */
  caps: { signIn: 'qr'; phone?: boolean; search: boolean; playlists: boolean; lyrics: boolean; tiers: string[] };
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
/** The online home page (electron/online.cjs home): each source signed in with its playlists (or why it could not
 *  answer), the songs liked on them, and which of those are one song on several sources (`groups`, not kept). */
export interface OnlineHome {
  sources: { source: string; lists: OnlineList[]; why: OnlineWhy | null }[];
  songs: OnlineSong[];
  groups: TrackId[][];
}
/** what a source puts forward on its search shelf: its charts and the playlists it recommends (each opened as a
 *  playlist), and the first songs of its hot chart (null: it has none, or they did not come) */
export interface OnlineDiscover {
  charts: { id: string; name: string; cover: string; note: string }[];
  lists: { id: string; name: string; cover: string; count: number }[];
  hot: { id: string; name: string; songs: OnlineSong[] } | null;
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
  /** a phone sign-in: the source texts a code to the number (a QR sign-in under way is given up) */
  phoneCode(source: string, phone: string): Promise<OnlineResult<boolean>>;
  /** the phone sign-in done with the code texted */
  phoneSignIn(source: string, phone: string, code: string): Promise<OnlineResult<boolean>>;
  signOut(source: string): Promise<OnlineResult<boolean>>;
  search(source: string, q: string, page: number): Promise<OnlineResult<{ songs: OnlineSong[]; more: boolean }>>;
  playlists(source: string): Promise<OnlineResult<OnlineList[]>>;
  playlist(
    source: string,
    list: string,
    offset: number,
  ): Promise<OnlineResult<{ songs: OnlineSong[]; total: number; next: number | null }>>;
  /** what the source puts forward while nothing is searched */
  discover(source: string): Promise<OnlineResult<OnlineDiscover>>;
  /** the home page: each source signed in, its playlists, and the songs liked on all of them as one list */
  home(): Promise<OnlineResult<OnlineHome>>;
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
