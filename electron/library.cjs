// The personal music library, in the main process. It owns everything on disk: the folders the user chose, what is in
// them (tags, covers, sidecar lyrics), the user's favourites and playlists, each song's own lyric style, the rhythm
// analysis cache, and the bridge for explicitly requested lyric searches. The page only ever sees ids and
// cadenza:// URLs, never paths it could ask to read or write on its own; the one file it may write is a song's own .lrc
// beside the audio.
//
// Rhythm analysis runs in the page (the rhythm SDK's worker). This side keeps the queue of songs still to analyse and the
// cache: each analysis is the SDK's own RhythmAnalysis JSON (gzip), tagged with the SDK version that made it; a newer SDK
// asks for the songs again.
const { app, nativeImage, dialog, protocol, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { serveFile } = require('./file-response.cjs');
const { isKrc, decodeKrc, encodeKrc } = require('./krc.cjs');
const { analysisPcm, closeAnalysis } = require('./analysis-pcm.cjs');
const { playbackPcm, closePlayback } = require('./playback-pcm.cjs');
const { MODELS: onnxModels } = require('./inferHost.cjs');
const { models: webModels } = require('../src/rhythm/neural/models.json');
const { serveAlac } = require('./alac.cjs');
const { binPath } = require('./audio.cjs');
const identity = require('./audio-identity.cjs');
const { replace, assertDirectory } = require('./library-storage.cjs');
const { createLibraryStore } = require('./library-store.cjs');
const { pairUp } = require('./playlist-sync.cjs');
const versions = require('./versions.cjs');
const { manifest: mp4Manifest } = require('./mp4-integrity.cjs');
const { isDeepStrictEqual } = require('node:util');
const { promisify } = require('node:util');
const gzip = promisify(zlib.gzip),
  gunzip = promisify(zlib.gunzip);

// (AIFF and DSD — DSF, DSDIFF — are read by the native player; the page's own decoders take none of them)
const PLAYABLE = new Set([
  '.mp3',
  '.m4a',
  '.aac',
  '.mp4',
  '.flac',
  '.ogg',
  '.oga',
  '.opus',
  '.wav',
  '.webm',
  '.aif',
  '.aiff',
  '.aifc',
  '.dsf',
  '.dff',
]);
// files a streaming service delivered encrypted for its own player: listed so the user knows why they do not play, and
// never decrypted (the app respects the platforms' licences and DRM)
const PROTECTED = new Set([
  '.ncm',
  '.mflac',
  '.mgg',
  '.mgg1',
  '.kgm',
  '.kgma',
  '.vpr',
  '.kwm',
  '.qmc0',
  '.qmc2',
  '.qmc3',
  '.qmcflac',
  '.qmcogg',
  '.tkm',
  '.bkcmp3',
  '.m4p',
  '.xm',
]);

const root = () => path.join(app.getPath('userData'), 'library');
const P = {
  db: () => path.join(root(), 'db.json'),
  covers: () => path.join(root(), 'covers'),
  thumbs: () => path.join(root(), 'thumbs'),
  analysis: () => path.join(root(), 'rhythm-v2'),
  songs: () => path.join(root(), 'songs'),
  // the listener's own lyrics of online songs (their audio and the platform's lyrics are the online cache's, which may
  // be emptied: what the listener made is kept with the library)
  onlineLyrics: () => path.join(root(), 'online-lyrics'),
  // lyrics found for songs by themselves (electron/auto-lyrics.cjs): the profile's, never beside the music
  autoLyrics: () => path.join(root(), 'auto-lyrics'),
  // lyrics the listener edited and kept in Cadenza for a library song (no music file or file beside it changed, so no
  // edit mode asked): user data, kept with the library like an online song's own lyrics
  keptLyrics: () => path.join(root(), 'kept-lyrics'),
};
/** the formats a library song's lyrics kept in Cadenza can take, one file each under kept-lyrics/<id>/ */
const KEPT_FORMATS = ['ttml', 'lrc', 'yrc', 'krc'];
const keptLyricFile = (t, format) => path.join(P.keptLyrics(), t.id, 'lyrics.' + format);
/** Whether writing to a lyric source changes nothing of the listener's music: lyrics kept in Cadenza (a library song's
 *  kept:…, an online song's own lyric files, which are the profile's). Those are written without edit mode, which
 *  guards the music files and the files beside them. */
function keptSource(track, source) {
  if (typeof source !== 'string') return false;
  if (source.startsWith('kept:')) return !track.origin && KEPT_FORMATS.includes(source.slice('kept:'.length));
  return !!track.origin && source.startsWith('sidecar:') && !source.startsWith('sidecar:download-');
}
/**
 * Where a song's own lyric files are looked for and written, as if beside it: the audio file itself for a library
 * song; for an online song a name of its own under online-lyrics/<id>/, fixed when it was first kept (so a new fetch,
 * at another tier or format, finds the same files). One logic for both: the names beside it are made from this path.
 */
const lyricHome = (t) => (t.origin ? path.join(P.onlineLyrics(), t.id, t.origin.home) : t.path);
/** an online song's lyrics as its source gave them, beside its audio in the cache (electron/online.cjs writes them) */
function platformLyricFiles(t) {
  const base = t.path.slice(0, -path.extname(t.path).length);
  return [
    ['yrc', base + '.yrc'],
    ['krc', base + '.krc'],
    ['lrc', base + '.lrc'],
    ['translation', t.path + '.translation.lrc'],
    ['transliteration', t.path + '.transliteration.lrc'],
  ];
}

let db = null,
  store = null,
  mm = null,
  send = () => {};
let want = 0; // the rhythm SDK version the page asks for (it tells us with each request)
let preferences = {};
/** lyrics found for songs by themselves (electron/auto-lyrics.cjs), made once the page's requests are taken */
let autoFound = null;
/** what library songs miss, looked up by themselves (electron/auto-tags.cjs), likewise */
let autoFill = null;
const activeTrack = (id) => (Object.hasOwn(db.tracks, id) && !db.tracks[id].detached ? db.tracks[id] : null);

async function load() {
  for (const d of [root(), P.covers(), P.thumbs(), P.analysis(), P.songs()]) {
    await fsp.mkdir(d, { recursive: true });
    await assertDirectory(d);
  }
  store = createLibraryStore(P.db(), { check: process.env.CADENZA_STORE_CHECK === '1' });
  db = await store.open();
  db.derived ??= {};
  // (the online songs added to the library, listed with its own: 4.0.0-alpha.28)
  if (!Array.isArray(db.added)) db.added = [];
  if (!db.twins || typeof db.twins !== 'object' || Array.isArray(db.twins)) db.twins = {};
  // (what songs missed, looked up by themselves: 4.0.0 phase 7; a song's let go with it)
  if (!db.filled || typeof db.filled !== 'object' || Array.isArray(db.filled)) db.filled = {};
  for (const id of Object.keys(db.filled))
    if (!Object.hasOwn(db.tracks, id)) {
      delete db.filled[id];
      store.mark('filled', id);
    }
  // (online songs kept before their lyrics had a home of their own, 4.0.0-alpha.26: named now, as a new fetch would)
  let named = false;
  for (const t of Object.values(db.tracks)) {
    if (t.origin && !t.origin.home) {
      t.origin.home = homeName(t.title, path.extname(t.path));
      store.mark('tracks', t.id);
      named = true;
    }
    // (one still arriving when the app closed: its part is let go, and it is fetched again when it plays)
    if (t.origin && t.arriving) {
      delete t.arriving;
      t.origin.gone = true;
      await fsp.rm(t.path, { force: true }).catch(() => {});
      await fsp.rm(t.path + '.ranges', { force: true }).catch(() => {});
      store.mark('tracks', t.id);
      named = true;
    }
  }
  if (named) save();
}

// Every change to the index is marked where it is made: the song, the user's edits of it, a recording's content
// record, or a list. The marks decide what the next save writes (library-store.cjs) and what the page is sent.
const toPage = { tracks: new Set(), contents: new Set(), lists: new Set(), whole: false };
/** a song's own record */
function touch(id) {
  store.mark('tracks', id);
  toPage.tracks.add(id);
}
/** the user's edits of a song (and where each came from) */
function touchEdits(id) {
  store.mark('overrides', id);
  store.mark('fieldOrigins', id);
  toPage.tracks.add(id);
}
/** what is known of a recording's content (rhythm, loudness): every song with that content shows it */
function touchContent(key) {
  if (!key) return;
  store.mark('derived', key);
  toPage.contents.add(key);
}
/** folders, favorites or playlists */
function touchList(name) {
  store.markList(name);
  toPage.lists.add(name);
}
/** most of the index at once */
function touchWhole() {
  store.markWhole();
  toPage.whole = true;
}
/** Mark a song only if the work in between changed its record (a scan revisits every song). */
function touchIfChanged(t, before) {
  if (JSON.stringify(t) !== before) touch(t.id);
}

let saveTm = 0;
let saving = Promise.resolve();
function flush() {
  clearTimeout(saveTm);
  saveTm = 0;
  saving = store.flush();
  return saving;
}
function save() {
  if (saveTm) return;
  saveTm = setTimeout(() => void flush().catch((error) => console.error('[library save]', error)), 400);
}
let changeTm = 0;
let wakeAfterView = false;
/** how soon the page hears of a change (ms): at once, near enough, as the listener acts; less often while a scan adds
 *  songs by the hundred, so the page is not kept busy taking in each few */
const PAGE_DELAY = 120;
const PAGE_DELAY_SCANNING = 1000;
function changed(wake = false) {
  wakeAfterView ||= wake;
  save();
  if (toPage.lists.size) for (const f of listsHeard) f();
  groupSoon();
  if (!changeTm)
    changeTm = setTimeout(
      () => {
        changeTm = 0;
        if (toPage.whole) {
          // (the whole view: nothing is left over for a patch)
          toPage.whole = false;
          toPage.tracks.clear();
          toPage.contents.clear();
          toPage.lists.clear();
          send('lib:changed', view());
        } else send('lib:patch', patchView());
        if (wakeAfterView) {
          wakeAfterView = false;
          send('lib:wake');
        }
      },
      scanning ? PAGE_DELAY_SCANNING : PAGE_DELAY,
    );
}

const hasValue = (value) => (Array.isArray(value) ? value.length > 0 : !!value);
/** A song's own value of a field: the listener's edit, else the file's tag. */
const ownValue = (t, o, name) => (Object.hasOwn(o, name) ? o[name] : t[name]);
/** What a song shows from what was looked up for it (auto-tags.cjs): only fields neither the listener nor the file
 *  fills, and its cover only where it has none of its own. */
function filledView(t, o) {
  const record = db.filled?.[t.id];
  if (!record?.found) return { values: {}, names: [] };
  const values = {};
  for (const [name, value] of Object.entries(record.values || {}))
    if (!hasValue(ownValue(t, o, name)) && hasValue(value)) values[name] = value;
  if (record.coverKey && !o.coverKey && !t.coverKey) values.coverKey = record.coverKey;
  return { values, names: Object.keys(values), source: record.source || '' };
}

// what the page sees: tracks with the user's edits applied, no paths beyond the file name
function trackView(t) {
  const o = db.overrides[t.id] || {};
  const filled = filledView(t, o),
    f = filled.values;
  return {
    id: t.id,
    file: path.basename(t.path),
    folder: path.basename(path.dirname(t.path)),
    title: o.title || t.title || path.parse(t.path).name,
    artist: o.artist || t.artist || '',
    album: o.album || t.album || f.album || '',
    albumArtist: o.albumArtist || t.albumArtist || f.albumArtist || '',
    genre: o.genre || (t.genre?.length ? t.genre : f.genre) || [],
    year: o.year || t.year || f.year || null,
    date: t.date || '',
    copyright: t.copyright || '',
    isrc: t.isrc || [],
    upc: t.upc || '',
    track: o.track || t.track || f.track || null,
    disc: o.disc || t.disc || f.disc || null,
    duration: t.duration || 0,
    codec: t.codec || '',
    bitrate: t.bitrate || 0,
    sampleRate: t.sampleRate || 0,
    channels: t.channels || 0,
    mediaRevision: mediaRevision(t),
    audioContentId: identity.validId(t.audioContentId) ? t.audioContentId : null,
    identityState: t.protected
      ? 'protected'
      : identity.validId(t.audioContentId)
        ? 'verified'
        : t.identityError
          ? 'unverified'
          : 'pending',
    metadataRevision: t.metadataRevision || 0,
    lyricsRevision: t.lyricsRevision || 0,
    bits: t.bits || 0,
    lossless: !!t.lossless,
    ext: path.extname(t.path).slice(1).toLowerCase(),
    composer: t.composer || '',
    lyricist: t.lyricist || '',
    cover: o.coverKey || t.coverKey || f.coverKey || t.picture || null,
    lrc: !!t.lrc,
    embedded: !!t.embedded,
    ttml: !!(t.ttml || t.ttmlFile),
    protected: !!t.protected,
    analyzed: rhythmSummary(t)?.version || 0,
    // a song kept from an online source: which one, and the tier it was fetched at
    // (`arriving`: playing while it arrives; `gone`: its file let go from the cache, fetched again when it plays;
    // `offline`: kept out of the cache's clearing)
    ...(t.origin
      ? {
          origin: {
            source: t.origin.source,
            tier: t.origin.tier,
            ...(t.origin.replaced ? { replaced: true } : {}),
            ...(t.arriving ? { arriving: true } : {}),
            ...(t.origin.gone ? { gone: true } : {}),
            ...(t.origin.offline ? { offline: true } : {}),
          },
        }
      : {}),
    added: t.added,
    plays: t.plays || 0,
    last: t.last || 0,
    edited: Object.keys(o).some((k) => k !== 'coverKey' && k !== 'instrumental'),
    coverSet: !!o.coverKey,
    // (the fields shown from what was looked up for it, and where it was found: 4.0.0 phase 7)
    ...(filled.names.length ? { filled: filled.names, filledFrom: filled.source } : {}),
    instrumental: !!o.instrumental,
    loudness: loudnessOf(t),
    // what the file itself says, for the edit form's placeholders and per-field reset
    tags: {
      title: t.title || path.parse(t.path).name,
      artist: t.artist || '',
      album: t.album || '',
      albumArtist: t.albumArtist || '',
      year: t.year || null,
      genre: t.genre || [],
      track: t.track || null,
      disc: t.disc || null,
    },
  };
}
function view() {
  const shown = Object.values(db.tracks).filter((t) => !t.detached);
  return {
    folders: db.folders.slice(),
    // (songs kept from online sources are not the listener's library: they are listed apart, for the online page)
    tracks: shown.filter((t) => !t.origin).map(trackView),
    online: shown.filter((t) => t.origin).map(trackView),
    identityConflicts: identityConflicts(),
    favorites: db.favorites.slice(),
    playlists: db.playlists.map(playlistView),
    added: db.added.slice(),
    twins: twinsView(),
    instrumentals: instrumentalsView(),
    onlineTags: onlineTagsView(),
  };
}
/** the online songs marked as instrumentals that the library holds no record of (only listed, or let go from the
 *  cache): the page marks its listed songs from it. A kept song carries its mark itself. */
const instrumentalsView = () =>
  Object.keys(db.overrides).filter((id) => db.overrides[id]?.instrumental && !db.tracks[id]);
/** the listener's own tags for online songs the library holds no record of (only listed, or let go from the cache),
 *  by the song's identity — the same on every device (online.cjs songKey): the page lays them over what the source
 *  said. A kept song carries them itself (trackView). 2026-12-08. */
function onlineTagsView() {
  const out = {};
  for (const [id, o] of Object.entries(db.overrides)) {
    if (db.tracks[id] || !o) continue;
    const tags = {};
    for (const k of EDITABLE) if (Object.hasOwn(o, k)) tags[k] = o[k];
    if (Object.keys(tags).length) out[id] = tags;
  }
  return out;
}
const identityConflicts = () =>
  Object.values(db.tracks)
    .filter((t) => t.detached && !t.origin)
    .map((t) => ({ id: t.id, file: path.basename(t.path), reason: t.detached }));
/** What changed since the last update of the page: the songs whose view changed (or that left the library) and any
 *  list that changed. Built from the marks, so it costs what changed, not the size of the library. */
function patchView() {
  const ids = new Set(toPage.tracks);
  if (toPage.contents.size)
    for (const t of Object.values(db.tracks)) if (toPage.contents.has(t.audioContentId)) ids.add(t.id);
  const patch = { tracks: [], online: [], removed: [] };
  for (const id of ids) {
    const t = db.tracks[id];
    if (t && !t.detached) (t.origin ? patch.online : patch.tracks).push(trackView(t));
    else patch.removed.push(id);
  }
  if (ids.size) patch.identityConflicts = identityConflicts();
  // (a song kept or let go takes its mark with it, or leaves it to the list)
  if (ids.size || toPage.lists.has('instrumentals')) patch.instrumentals = instrumentalsView();
  if (ids.size || toPage.lists.has('onlineTags')) patch.onlineTags = onlineTagsView();
  if (toPage.lists.has('folders')) patch.folders = db.folders.slice();
  if (toPage.lists.has('favorites')) patch.favorites = db.favorites.slice();
  if (toPage.lists.has('added')) patch.added = db.added.slice();
  if (toPage.lists.has('playlists')) patch.playlists = db.playlists.map(playlistView);
  if (toPage.lists.has('twins')) patch.twins = twinsView();
  toPage.tracks.clear();
  toPage.contents.clear();
  toPage.lists.clear();
  return patch;
}

// a song's own lyric files beside it, by the spellings looked for (the first that exists is the one)
const ttmlNames = (p) => ['.ttml', '.TTML'].map((e) => p.slice(0, -path.extname(p).length) + e);
const lrcNames = (p) => ['.lrc', '.LRC', '.Lrc'].map((e) => p.slice(0, -path.extname(p).length) + e);
const wordSidecarFormats = ['yrc', 'krc'];
const wordNames = (p, format) =>
  [format, format.toUpperCase()].map((e) => p.slice(0, -path.extname(p).length) + '.' + e);
const ttmlSidecar = (p) => ttmlNames(p).find((file) => fs.existsSync(file)) ?? null;
const sidecar = (p) => lrcNames(p).find((file) => fs.existsSync(file)) ?? null;
const wordSidecar = (p, format) => wordNames(p, format).find((file) => fs.existsSync(file));
/** The first of these files that exists, looked for without holding up the main process (a scan asks it of every song). */
async function firstPresent(files) {
  const present = await Promise.all(
    files.map((file) =>
      fsp.access(file).then(
        () => true,
        () => false,
      ),
    ),
  );
  return files[present.indexOf(true)] ?? null;
}

/* ---------- covers: kept once per image, with a small copy for grids ---------- */
/** whether bytes are a picture (JPEG, PNG, GIF, WebP, BMP) by their signature: a tag's picture may be a link, or
 *  something else, which shows as no cover (an online song then takes its source's) */
function isPicture(data) {
  const b = Buffer.from(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength ?? data.length);
  return (
    (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ||
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    b.subarray(0, 4).toString('latin1') === 'GIF8' ||
    (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') ||
    b.subarray(0, 2).toString('latin1') === 'BM'
  );
}
/** A cover's thumbnail (px wide, the cards' and the playing page's) and its row size (a list row's 54 px box at up to three
 *  device pixels a pixel): a row drawn as a list scrolls decodes the row size — the thumbnail's seven times the pixels,
 *  decoded for every row a quick scroll brought in, held the list's frames up (4.0.0, the listener) */
const THUMB_W = 420,
  ROW_THUMB_W = 168;
const rowThumbPath = (key) => path.join(P.thumbs(), key + '.row.jpg');
/** How pictures are read and made smaller: Electron's own image code on the desktop; another platform's host gives its
 *  own (usePictures) — the Android host has the system decode them. Either may answer later. */
let pictures = {
  /** whether `data` is a picture this can read */
  readable: (data) => !nativeImage.createFromBuffer(Buffer.from(data)).isEmpty(),
  /** the picture in `data` as a JPEG at most `w` wide (null: not a picture this can read) */
  shrink(data, w) {
    const img = nativeImage.createFromBuffer(Buffer.from(data));
    if (img.isEmpty()) return null;
    const s = img.getSize(),
      ww = Math.min(w, s.width);
    return img.resize({ width: ww, height: Math.round((s.height * ww) / s.width), quality: 'best' }).toJPEG(86);
  },
};
const usePictures = (p) => (pictures = p);
const shrinkPicture = async (data, w) => pictures.shrink(data, w);
/** An online song's picture as the effect lyrics draw it (cadenza://remote/?u=…): fetched here and served with CORS. The
 *  picture must be read with CORS to be drawn into the GPU's textures and read for its colours; a source's server that
 *  does not answer with CORS, or answers slowly, left the effect lyrics without the cover the page showed — the
 *  hand-over flew a blank square in its place (4.0.0, the listener: the cover flashed white, online songs). Kept in
 *  memory, the last REMOTE_KEEP of them. */
const REMOTE_KEEP = 24,
  REMOTE_MAX = 8 * 1024 * 1024,
  REMOTE_MS = 15000;
const remotePictures = new Map();
function remotePicture(url) {
  let parsed;
  try {
    parsed = new URL(url || '');
  } catch {
    return Promise.resolve(null);
  }
  if (parsed.protocol !== 'https:') return Promise.resolve(null);
  let job = remotePictures.get(parsed.href);
  if (job) {
    // (used again: last to be let go)
    remotePictures.delete(parsed.href);
    remotePictures.set(parsed.href, job);
    return job;
  }
  job = (async () => {
    try {
      const r = await fetch(parsed.href, { signal: AbortSignal.timeout(REMOTE_MS) });
      const type = r.headers.get('content-type') || 'image/jpeg';
      if (!r.ok || !/^image\//.test(type)) return null;
      const data = Buffer.from(await r.arrayBuffer());
      return data.length && data.length <= REMOTE_MAX ? { data, type } : null;
    } catch {
      return null;
    }
  })();
  remotePictures.set(parsed.href, job);
  // (a failed fetch is not kept: tried again the next time it is asked for)
  void job.then((got) => !got && remotePictures.get(parsed.href) === job && remotePictures.delete(parsed.href));
  while (remotePictures.size > REMOTE_KEEP) remotePictures.delete(remotePictures.keys().next().value);
  return job;
}
/** A cover as a picture of its own, for what shows it outside the app (the system's media controls): the file of a
 *  kept cover's thumbnail (the cover itself when it has none), or the bytes of an online song's own picture. Null when
 *  there is none to give. */
async function pictureFor(key) {
  if (!key) return null;
  if (key.startsWith('https://')) {
    const got = await remotePicture(key);
    return got ? { data: got.data } : null;
  }
  const k = key.replace(/[^a-f0-9]/g, '');
  if (!k) return null;
  for (const p of [path.join(P.thumbs(), k + '.jpg'), path.join(P.covers(), k + '.img')])
    if (fs.existsSync(p)) return { file: p };
  return null;
}
/** the row sizes being made now, by key (two rows asking at once make it once) */
const rowThumbsMaking = new Map();
/** A cover's row size on disk, made from its thumbnail (or the cover) the first time it is asked for — the covers stored
 *  before row sizes were kept; null when it cannot be made (the thumbnail then serves). */
function rowThumb(key) {
  const p = rowThumbPath(key);
  if (fs.existsSync(p)) return Promise.resolve(p);
  let job = rowThumbsMaking.get(key);
  if (!job) {
    job = (async () => {
      const th = path.join(P.thumbs(), key + '.jpg'),
        src = fs.existsSync(th) ? th : path.join(P.covers(), key + '.img');
      try {
        const out = await shrinkPicture(await fsp.readFile(src), ROW_THUMB_W);
        if (!out) return null;
        await fsp.writeFile(p, out);
        return p;
      } catch {
        return null;
      }
    })().finally(() => rowThumbsMaking.delete(key));
    rowThumbsMaking.set(key, job);
  }
  return job;
}
async function storeCover(data) {
  if (!data || !data.length || !isPicture(data)) return null;
  const key = crypto.createHash('sha1').update(data).digest('hex').slice(0, 20),
    full = path.join(P.covers(), key + '.img'),
    th = path.join(P.thumbs(), key + '.jpg');
  if (!fs.existsSync(full)) await fsp.writeFile(full, data);
  if (!fs.existsSync(th) || !fs.existsSync(rowThumbPath(key))) {
    try {
      const big = fs.existsSync(th) ? null : await shrinkPicture(data, THUMB_W);
      if (big) await fsp.writeFile(th, big);
      const row = await shrinkPicture(big || data, ROW_THUMB_W);
      if (row) await fsp.writeFile(rowThumbPath(key), row);
    } catch (e) {
      /* the full image still serves */
    }
  }
  return key;
}

/* ---------- scanning ---------- */
const containsPath = (dir, file) => {
  const relative = path.relative(dir, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
// A set of directories asked about for many paths at once (a scan of thousands of songs in hundreds of folders): each
// path walks up its own few parents instead of being compared with every directory. Keys are compared as Windows
// compares paths (case aside), as path.relative does in containsPath.
const pathKey = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
function directorySet(dirs) {
  const keys = new Set([...dirs].map(pathKey));
  /** whether `file` is one of the directories or inside one (from `file` itself, or from its parent) */
  const holds = (file, fromParent = false) => {
    let p = pathKey(file);
    if (fromParent) p = path.dirname(p);
    for (;;) {
      if (keys.has(p)) return true;
      const up = path.dirname(p);
      if (up === p) return false;
      p = up;
    }
  };
  return { holds, size: keys.size };
}
const identityIssues = new Set();
const scanCounters = {
  directories: 0,
  tags: 0,
  fingerprints: 0,
  analyses: 0,
  cacheHits: 0,
  decodeStreams: 0,
  decodeCompleted: 0,
  decodedBytes: 0,
};
async function walk(dir, out, unavailable, depth = 0) {
  if (depth > 24) {
    unavailable.add(dir);
    return;
  }
  scanCounters.directories++;
  let ents = [];
  try {
    ents = await fsp.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT' || db.folders.includes(dir)) unavailable.add(dir);
    return;
  }
  for (const e of ents) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out, unavailable, depth + 1);
    else {
      const x = path.extname(e.name).toLowerCase();
      if (PLAYABLE.has(x) || PROTECTED.has(x)) out.push(p);
    }
  }
}
const TAGS_V = 5; // re-read metadata in place without changing song IDs or the profile generation
const alac = (codec) => /^alac$/i.test(codec || '');
const mp4Audio = (p) => /\.(m4a|mp4)$/i.test(p);
const isTtmlText = (text) =>
  typeof text === 'string' && /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<tt[\s>]/i.test(text);
function embeddedText(value) {
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (value && typeof value === 'object')
    return value.text ?? value.value ?? (Array.isArray(value) ? value.join('') : '');
  return value;
}
function mp4LyricOf(native) {
  const value = embeddedText(native?.iTunes?.find((tag) => tag.id === '©lyr')?.value);
  return typeof value === 'string' ? value : null;
}
function ttmlOf(native) {
  const lyric = mp4LyricOf(native);
  if (isTtmlText(lyric)) return lyric;
  for (const tag of Object.values(native || {}).flat()) {
    if (!/(^|[:\s])TTML$/i.test(tag.id || '')) continue;
    const text = embeddedText(tag.value);
    if (isTtmlText(text)) return text;
  }
  return null;
}
async function readTags(p) {
  scanCounters.tags++;
  mm ||= await import('music-metadata');
  const r = await mm.parseFile(p, { duration: false, skipCovers: false });
  const c = r.common,
    f = r.format,
    pic = c.picture && c.picture[0];
  return {
    title: c.title || '',
    artist: c.artist || (c.artists || []).join(', '),
    album: c.album || '',
    albumArtist: c.albumartist || '',
    genre: c.genre || [],
    year: c.year || null,
    date: c.date || '',
    copyright: c.copyright || '',
    isrc: c.isrc || [],
    upc: String(
      Object.values(r.native)
        .flat()
        .find((tag) => /(^|:)UPC$/i.test(tag.id))?.value ?? '',
    ),
    track: (c.track && c.track.no) || null,
    disc: (c.disk && c.disk.no) || null,
    duration: f.duration || 0,
    codec: f.codec || f.container || '',
    bitrate: f.bitrate || 0,
    cover: pic ? pic.data : null,
    tagLyric: digest(JSON.stringify([mp4LyricOf(r.native), ttmlOf(r.native), c.lyrics || []])),
    embedded: mp4LyricOf(r.native) !== null || !!c.lyrics?.length,
    ttml: !!ttmlOf(r.native),
    // the sound itself (for the quality label) and the credits (for the ending card)
    sampleRate: f.sampleRate || 0,
    channels: f.numberOfChannels || 0,
    bits: f.bitsPerSample || 0,
    lossless: !!f.lossless,
    composer: (c.composer || []).join(', '),
    lyricist: (c.lyricist || []).join(', '),
    tv: TAGS_V,
  };
}
// Pending discoveries need only one stat snapshot. Full verification runs separately from the scan and the player.
const pending = new Map();
const identityRetryDelays = [250, 1250];
let activeIdentity = null,
  identityTimer = null,
  indexing = false,
  stopping = false;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function queueIdentity(track, previous) {
  if (stopping || track.protected) return;
  const stamp = track.sourceStamp;
  identityIssues.delete(track.path);
  const queued = pending.get(track.path);
  if (queued?.stamp === stamp) return;
  if (activeIdentity?.track.path === track.path && activeIdentity.stamp === stamp) return;
  if (activeIdentity?.track.path === track.path) activeIdentity.controller.abort();
  pending.set(track.path, { track, previous, stamp, attempts: 0, readyAt: 0 });
}
async function indexAudio() {
  if (indexing) return;
  clearTimeout(identityTimer);
  identityTimer = null;
  indexing = true;
  try {
    while (!stopping && pending.size) {
      const first = pending.entries().next().value;
      const now = Date.now();
      let next = first;
      if (first[1].readyAt > now) {
        for (const candidate of pending) {
          if (candidate[1].readyAt < next[1].readyAt) next = candidate;
          if (next[1].readyAt <= now) break;
        }
      }
      const [file, entry] = next;
      if (entry.readyAt > now) {
        identityTimer = setTimeout(runIdentityIndex, entry.readyAt - now);
        break;
      }
      pending.delete(file);
      const { track, previous, stamp } = entry;
      const controller = new AbortController();
      activeIdentity = { track, controller, stamp };
      scanCounters.fingerprints++;
      sendProgress();
      let content;
      // (an online song's file has a stamp of its own: sameSource)
      const fileStamp = fileStampOf(track);
      try {
        if (track.arriving) throw new Error('still arriving');
        content = await identity.fingerprint(binPath(), file, fileStamp, controller.signal);
      } catch {
        // A corrupt or unsupported file can still use the ordinary output. It has no reusable analysis identity.
      }
      const current = await fsp.stat(file).catch(() => null);
      activeIdentity = null;
      if (
        stopping ||
        controller.signal.aborted ||
        pending.has(file) ||
        track.sourceStamp !== stamp ||
        (current && identity.revision(current) !== fileStampOf(track))
      )
        continue;
      if ((!current || !content) && entry.attempts < identityRetryDelays.length) {
        entry.readyAt = Date.now() + identityRetryDelays[entry.attempts++];
        pending.set(file, entry);
        continue;
      }
      if (!current) {
        if (db.tracks[track.id] === track) {
          track.identityError = true;
          touch(track.id);
        } else identityIssues.add(file);
        changed(true);
        continue;
      }
      if (previous) {
        if (
          db.tracks[previous.id] === previous &&
          previous.detached &&
          content &&
          content === previous.audioContentId
        ) {
          track.id = previous.id;
          track.added = previous.added;
          track.last = previous.last;
          track.plays = previous.plays;
          track.metadataRevision = (previous.metadataRevision || 0) + Number(!sameMetadata(track, previous));
          track.lyricsRevision =
            (previous.lyricsRevision || 0) +
            Number(track.sidecarStamp !== previous.sidecarStamp || track.tagLyric !== previous.tagLyric);
        }
      } else if (db.tracks[track.id] !== track || track.detached) continue;
      track.audioContentId = content;
      track.identityError = !content;
      // An online song fetched again keeps its id (a library file replaced gets a new one): when the recording is not
      // the one it had, what was timed on that one (its own lyrics, the lyric and MV offsets) is marked to be checked,
      // as a library song's would be kept apart until its bytes matched.
      if (track.origin && content) {
        if (track.origin.content && track.origin.content !== content) track.origin.replaced = track.origin.content;
        track.origin.content = content;
      }
      db.tracks[track.id] = track;
      touch(track.id);
      changed(true);
      if (track.origin?.fetch && content) await keepWaitingReading(track);
      await pause(40);
    }
  } finally {
    indexing = false;
    sendProgress();
  }
}

function runIdentityIndex() {
  void indexAudio().catch((error) => console.error('[audio identity]', error));
}

const metadataFields = [
  'title',
  'artist',
  'album',
  'albumArtist',
  'genre',
  'year',
  'date',
  'copyright',
  'isrc',
  'upc',
  'track',
  'disc',
  'composer',
  'lyricist',
  'coverKey',
];
const sameMetadata = (a, b) => metadataFields.every((k) => isDeepStrictEqual(a[k], b[k]));

const auxiliaryLyricRoles = ['translation', 'transliteration'];
/** a lyric field's role when it holds a translation or a reading only (a file, a source's or a tag of its own) */
const auxiliaryRoleOf = (fieldId) =>
  auxiliaryLyricRoles.find(
    (role) =>
      fieldId === 'sidecar:' + role ||
      fieldId === 'platform:' + role ||
      fieldId === 'auto:' + role ||
      fieldId.startsWith('flac:LYRICS_' + role.toUpperCase() + ':'),
  ) || null;
const auxiliaryLyricFile = (file, role) => file + '.' + role + '.lrc';
const appendedLyricFile = (file, format) => file + '.' + format;
async function sidecars(track) {
  const home = lyricHome(track);
  const [ttml, lrc, ...words] = await Promise.all([
    firstPresent(ttmlNames(home)),
    firstPresent(lrcNames(home)),
    ...wordSidecarFormats.map((format) => firstPresent(wordNames(home, format))),
  ]);
  const files = [ttml, lrc];
  const companions = [
    ...auxiliaryLyricRoles.map((role) => auxiliaryLyricFile(home, role)),
    ...['ttml', 'lrc', 'yrc'].map((format) => appendedLyricFile(home, format)),
    ...words,
    // (an online song's platform lyrics count as its own files do: a new fetch's lyrics are a new revision)
    ...(track.origin ? platformLyricFiles(track).map(([, file]) => file) : []),
  ];
  const stamps = await Promise.all(
    [...files, ...companions].map(async (file) => {
      const info = file && (await fsp.stat(file).catch(() => null));
      return info ? identity.revision(info) : '';
    }),
  );
  const stampCount = stamps.slice(7).some(Boolean) ? stamps.length : stamps.slice(2, 7).some(Boolean) ? 7 : 2;
  const current = stamps.slice(0, stampCount).join('|');
  if (track.sidecarStamp !== current) track.lyricsRevision = (track.lyricsRevision || 0) + 1;
  track.sidecarStamp = current;
  [track.ttmlFile, track.lrc] = files.map(Boolean);
  track.ttmlFile ||= !!stamps[4];
  track.lrc ||= stamps.slice(5).some(Boolean);
}

let scanning = false,
  rescan = false,
  retryIdentity = false,
  fullScan = false;
const scanScopes = new Set();
let scanStatus = { phase: 'idle', done: 0, total: 0, unavailable: 0 };
function sendProgress() {
  send('lib:progress', { ...scanStatus, hashing: Number(!!activeIdentity), queued: pending.size });
}
async function scan(retryFailed = false, scopes) {
  if (stopping) return;
  retryIdentity ||= retryFailed;
  if (scopes) for (const scope of scopes) scanScopes.add(scope);
  else fullScan = true;
  if (scanning) {
    rescan = true;
    return;
  }
  scanning = true;
  try {
    do {
      rescan = false;
      const retry = retryIdentity;
      retryIdentity = false;
      const files = [];
      watchAll();
      const whole = fullScan;
      const folders = directorySet(db.folders);
      const roots = whole ? db.folders : [...new Set(scanScopes)].filter((dir) => folders.holds(dir));
      fullScan = false;
      scanScopes.clear();
      // (a scope inside another is read with it)
      const asked = directorySet(roots);
      const unique = [...new Map(roots.map((dir) => [pathKey(dir), dir])).values()].filter(
        (dir) => !asked.holds(dir, true),
      );
      const scopes = directorySet(unique);
      const unavailable = new Set();
      scanStatus = { phase: 'scan', done: 0, total: 0, unavailable: 0 };
      sendProgress();
      for (const folder of unique) await walk(folder, files, unavailable);
      const unreadable = directorySet(unavailable);
      const missing = (file) => (whole || scopes.holds(file)) && !(unreadable.size && unreadable.holds(file));
      const seen = new Set(files);
      const rows = Object.values(db.tracks);
      const byPath = new Map();
      const orphansByKey = new Map();
      for (const t of rows) {
        // (a song kept from an online source lives in the online cache, outside every folder)
        if (t.origin) continue;
        const prior = byPath.get(t.path);
        if (!prior || (prior.detached && !t.detached)) byPath.set(t.path, t);
        if (!seen.has(t.path) && missing(t.path) && !t.detached) {
          t.detached = 'missing';
          touch(t.id);
        }
        if (t.detached === 'missing') {
          if (t.fileKey) {
            const matches = orphansByKey.get(t.fileKey) || [];
            matches.push(t);
            orphansByKey.set(t.fileKey, matches);
          }
        }
      }
      // (online songs' files are in the online cache, outside every folder: a scan leaves their identities be)
      for (const [file, entry] of pending)
        if (!entry.track.origin && !seen.has(file) && missing(file)) pending.delete(file);
      for (const file of identityIssues) if (!seen.has(file) && missing(file)) identityIssues.delete(file);
      if (
        activeIdentity &&
        !activeIdentity.track.origin &&
        !seen.has(activeIdentity.track.path) &&
        missing(activeIdentity.track.path)
      )
        activeIdentity.controller.abort();
      let done = 0;
      scanStatus = { phase: 'scan', done, total: seen.size, unavailable: unavailable.size };
      sendProgress();
      for (const file of seen) {
        if (stopping) return;
        try {
          const st = await fsp.stat(file);
          if (!st.isFile()) continue;
          const stamp = identity.revision(st),
            key = identity.fileKey(st);
          const matches = orphansByKey.get(key);
          const old = byPath.get(file) || (matches?.length === 1 ? matches[0] : null);
          const legacyUnchanged =
            old && !old.sourceStamp && old.path === file && old.size === st.size && old.mtime === st.mtimeMs;
          const unchanged = old && (old.sourceStamp === stamp || legacyUnchanged);
          if (unchanged) {
            const before = JSON.stringify(old);
            Object.assign(old, { path: file, fileKey: key, sourceStamp: stamp, size: st.size, mtime: st.mtimeMs });
            delete old.detached;
            await sidecars(old);
            if (!old.protected && old.tv !== TAGS_V) {
              const tags = await readTags(file).catch(() => null);
              if (tags) {
                delete tags.cover;
                Object.assign(old, tags);
              }
            }
            touchIfChanged(old, before);
            if (!identity.validId(old.audioContentId) && (retry || !old.identityError)) queueIdentity(old);
          } else {
            // Keep an old entry and all its user data quarantined until bytes confirm a safe association.
            if (old) {
              old.detached = old.path === file ? 'changed' : 'missing';
              touch(old.id);
            }
            if (
              pending.get(file)?.stamp === stamp ||
              (activeIdentity?.track.path === file && activeIdentity.stamp === stamp)
            )
              continue;
            const track = {
              id: crypto.randomBytes(16).toString('hex'),
              path: file,
              size: st.size,
              mtime: st.mtimeMs,
              fileKey: key,
              sourceStamp: stamp,
              added: Date.now(),
              plays: 0,
              last: 0,
              metadataRevision: (old?.metadataRevision || 0) + 1,
              lyricsRevision: (old?.lyricsRevision || 0) + 1,
              protected: PROTECTED.has(path.extname(file).toLowerCase()),
            };
            await sidecars(track);
            if (track.protected) {
              track.title = path.parse(file).name;
            } else {
              const tags = await readTags(file).catch(() => ({}));
              track.coverKey = await storeCover(tags.cover).catch(() => null);
              delete tags.cover;
              Object.assign(track, tags);
            }
            const previous = !track.protected && old && identity.validId(old.audioContentId) ? old : null;
            if (!previous) {
              db.tracks[track.id] = track;
              touch(track.id);
            }
            queueIdentity(track, previous);
          }
        } catch {
          // An unreadable path can be reconsidered on the next scan.
        } finally {
          done++;
          scanStatus.done = done;
          if (done % 8 === 0) sendProgress();
          if (done % 32 === 0 && seen.size > 32) changed();
        }
      }
      changed(true);
      scanStatus.phase = 'idle';
      sendProgress();
      runIdentityIndex();
      fillLibrary();
    } while (rescan);
  } finally {
    scanning = false;
  }
}

async function indexExisting() {
  for (const t of Object.values(db.tracks)) {
    if (t.protected || t.detached) continue;
    const before = JSON.stringify(t);
    const st = await fsp.stat(t.path).catch(() => null);
    // (an online song fetched since streaming came is checked by its own stamp: one whose file is not as it was is
    // let go from the cache — fetched again when it plays — never set apart as a changed library file)
    if (t.origin?.fetch) {
      if (!t.origin.gone && !sameSource(t, st)) {
        t.origin.gone = true;
        touch(t.id);
      } else if (!t.origin.gone && !identity.validId(t.audioContentId)) queueIdentity(t);
      continue;
    }
    if (
      !st?.isFile() ||
      st.size !== t.size ||
      st.mtimeMs !== t.mtime ||
      (t.sourceStamp && t.sourceStamp !== identity.revision(st))
    ) {
      if (st?.isFile()) t.detached = 'changed';
      touchIfChanged(t, before);
      continue;
    }
    t.fileKey = identity.fileKey(st);
    t.sourceStamp = identity.revision(st);
    touchIfChanged(t, before);
    if (!identity.validId(t.audioContentId)) queueIdentity(t);
  }
  changed();
  await indexAudio();
}

/* ---------- watching: a folder that changes is rescanned a moment later ---------- */
const watchers = new Map();
let watchTm = 0;
const watchCandidates = new Set();
function watchChange(root, filename) {
  if (
    filename &&
    String(filename)
      .split(/[\\/]/)
      .some((part) => part.startsWith('.') || part.includes('.cadenza-backup-'))
  )
    return;
  const candidate = filename ? path.resolve(root, filename) : root;
  if (!containsPath(root, candidate)) return;
  watchCandidates.add(candidate);
  clearTimeout(watchTm);
  watchTm = setTimeout(() => {
    const candidates = [...watchCandidates];
    watchCandidates.clear();
    void scanWatched(candidates).catch((error) => console.error('[library watcher]', error));
  }, 1500);
}
async function scanWatched(candidates) {
  const scopes = new Set();
  let known = null;
  for (const file of candidates) {
    const roots = db.folders;
    if (roots.includes(file)) {
      scopes.add(file);
      continue;
    }
    const extension = path.extname(file).toLowerCase();
    if (PLAYABLE.has(extension) || PROTECTED.has(extension)) {
      // Windows reports a file being read as a change too (its access time): reading the songs' tags, working out their
      // identities or playing them would start a scan of their folders each time. A song whose file is as the library
      // knows it is passed over.
      known ??= new Map(
        Object.values(db.tracks)
          .filter((t) => !t.detached)
          .map((t) => [pathKey(t.path), t]),
      );
      const t = known.get(pathKey(file));
      const st = t && (await fsp.stat(file).catch(() => null));
      if (st?.isFile() && identity.revision(st) === t.sourceStamp) continue;
      scopes.add(path.dirname(file));
      continue;
    }
    if (extension === '.lrc' || extension === '.ttml') {
      scopes.add(path.dirname(file));
      continue;
    }
    const item = await fsp.lstat(file).catch(() => null);
    scopes.add(item?.isDirectory() ? file : path.dirname(file));
  }
  if (scopes.size) await scan(false, scopes);
}
function watchAll() {
  for (const [d, w] of watchers)
    if (!db.folders.includes(d)) {
      w.close();
      watchers.delete(d);
    }
  for (const d of db.folders)
    if (!watchers.has(d)) {
      try {
        const watcher = fs.watch(d, { recursive: true }, (_event, filename) => watchChange(d, filename));
        watcher.on('error', () => {
          watcher.close();
          if (watchers.get(d) === watcher) watchers.delete(d);
          watchChange(d);
        });
        watchers.set(d, watcher);
      } catch (e) {
        /* not watchable */
      }
    }
}

/* ---------- derived audio data, addressed by verified content and algorithm ---------- */
const loudnessVersion = 2;
// (the readings' kind: once one of several the listener chose among — engine, drum stem, runtime, device — and now always
// the best, 4.0.0 phase 7, its name the one the best always had, so the readings made with it stay; the built-in
// reading alone only where a test pins it)
const flavor = () => (preferences.rhythmEngine === 'dsp' ? 'dsp-nodrums-auto-auto' : 'auto-drums-auto-auto');
const summary = (t) => (identity.validId(t?.audioContentId) ? db.derived[t.audioContentId] : null);
function rhythmSummary(t) {
  const settings = flavor();
  const row = summary(t)?.rhythm?.[settings];
  return row && (row.version < 4 || row.compatibility === compatibility(settings, t)) ? row : null;
}
const loudnessOf = (t) => {
  const record = summary(t);
  const l = record?.loudness;
  return record?.loudnessVersion === loudnessVersion && Number.isFinite(l?.lufs) && Number.isFinite(l?.peak) ? l : null;
};
const contentRecord = (key) => (db.derived[key] ??= { rhythm: {} });
const analysisVersion = (n) => Number.isSafeInteger(n) && n > 0;
const analysisFlavor = (value) => /^(auto|dsp|neural)-(drums|nodrums)-(auto|webgpu)-(auto|cpu)$/.test(value);
const anFile = (key, settings, version) => {
  if (!identity.validId(key) || !analysisFlavor(settings) || !analysisVersion(version))
    throw new Error('invalid rhythm key');
  return path.join(P.analysis(), `${key.slice(-64)}-${settings}-${version}.json.gz`);
};
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');
const compatibilityByFlavor = new Map();
// 4.0.0-alpha.6: MP4 audio is decoded in media time (the encoder's priming and padding left out, as the edit list says),
// so earlier readings of MP4 files are about 23 ms late; only those are made again.
const mp4 = (t) => /\.(m4a|m4b|mp4|mov)$/i.test(t?.path || '');
function compatibility(settings, t) {
  const base = flavorCompatibility(settings);
  return mp4(t) ? digest(base + ':mp4-edit-list-v1') : base;
}
function flavorCompatibility(settings) {
  if (!compatibilityByFlavor.has(settings)) {
    const [engine, drums, runtime] = settings.split('-');
    const include = (name) => name === 'beat_this' || drums === 'drums';
    const models =
      engine === 'dsp'
        ? []
        : Object.entries(webModels)
            .filter(([name]) => include(name))
            .map(([, m]) => m.sha256);
    if (engine !== 'dsp' && runtime !== 'webgpu')
      models.push(...onnxModels.filter((m) => include(m.name)).map((m) => m.sha256));
    compatibilityByFlavor.set(settings, digest(JSON.stringify(['media-seconds-v1', 'stream-analysis-v1', ...models])));
  }
  return compatibilityByFlavor.get(settings);
}

// Raised when a failure the page reported may no longer hold (alpha.6: sound readings of songs with pauses were refused
// as "tempo disagrees with the beats"): failures recorded under an earlier generation are tried again.
const FAILURE_GENERATION = 2;
// A failure of the moment — the neural engine not answering in time, its worker or device lost, the GPU out of memory —
// is tried again after a while; one in the song itself (no audio, too long, a reading that does not hold) stays until
// the song, the settings or the analysis change.
const TRANSIENT_RETRY_MS = 30 * 60 * 1000;
const transientFailure = (why) =>
  /neural|no answer|dropped|device|preempted|out of memory|timed? ?out|worker|busy/i.test(why || '');
const analysisFailedForVersion = (track) =>
  track.failed === flavor() &&
  track.analysisFailureVersion === want &&
  (track.analysisFailureGeneration ?? 1) === FAILURE_GENERATION &&
  !(track.failTransient && Date.now() - (track.failedAt || 0) >= TRANSIENT_RETRY_MS);
let retryWake = 0;
/** Wake the analysis when the earliest failure of the moment may be tried again. */
function wakeForRetry() {
  clearTimeout(retryWake);
  let due = Infinity;
  for (const t of Object.values(db.tracks))
    if (t.failTransient && analysisFailedForVersion(t)) due = Math.min(due, (t.failedAt || 0) + TRANSIENT_RETRY_MS);
  if (!Number.isFinite(due)) return;
  retryWake = setTimeout(
    () => {
      if (db && !stopping) send('lib:wake');
    },
    Math.min(2_147_483_647, Math.max(1000, due - Date.now())),
  );
  retryWake.unref?.();
}
const rhythmQuality = (analysis) =>
  analysis.engine === 'neural' ? (['drums', 'drumless'].includes(analysis.stems) ? 2 : 1) : 0;
const upgradeDelay = 24 * 60 * 60 * 1000;

let cacheEpoch = 0,
  writes = Promise.resolve();
const trackEpoch = new Map();
function serialize(write) {
  const operation = writes.catch(() => {}).then(write);
  writes = operation;
  return operation;
}
/**
 * An online song is read for its rhythm while it arrives, before its identity can be worked out (that takes the whole
 * file): under a provisional key of its fetch. The reading made is held here (by fetch) until the identity is known,
 * then kept under it like any other (keepWaitingReading); the song playing has it at once meanwhile.
 */
const provisional = (t) =>
  t?.origin?.fetch && !t.origin.gone && !identity.validId(t.audioContentId) && !t.identityError
    ? 'arriving:' + t.origin.fetch
    : null;
const readingsWaiting = new Map();
/** the key a song's rhythm is read under: its identity, or while it arrives its provisional key */
const readingKey = (t) => (identity.validId(t?.audioContentId) ? t.audioContentId : provisional(t));
async function keepWaitingReading(t) {
  const held = readingsWaiting.get(t.origin.fetch);
  readingsWaiting.delete(t.origin.fetch);
  if (!held || held.settings !== flavor()) return;
  const token = await analysisToken(t.id);
  if (!token || !identity.validId(token.content)) return;
  if (held.analysis && rhythmSummary(t)?.version !== held.analysis.version)
    await saveAnalysis(t.id, held.analysis, token).catch(() => false);
  if (held.loudness && !loudnessOf(t)) await saveLoudness(t.id, held.loudness, token).catch(() => false);
}
function matchesToken(id, token) {
  const t = activeTrack(id);
  return (
    t &&
    token &&
    token.id === id &&
    !!readingKey(t) &&
    token.content === readingKey(t) &&
    token.source === t.sourceStamp &&
    token.epoch === cacheEpoch &&
    token.revision === (trackEpoch.get(readingKey(t)) || 0) &&
    token.settings === flavor()
  );
}
/** Whether a file is still the one a song was taken in from. An online song's is checked by its own stamp, taken once
 *  it was whole (its media keep the fetch's stamp throughout); while it arrives, by its length (it is written into). */
function sameSource(t, st) {
  if (!st?.isFile()) return false;
  if (t.origin?.fetch)
    return !t.origin.gone && st.size === t.size && (!!t.arriving || identity.revision(st) === t.fileStamp);
  return identity.revision(st) === t.sourceStamp;
}
/** the stamp a song's file is checked by (identity.fingerprint) */
const fileStampOf = (t) => (t.origin?.fetch ? t.fileStamp : t.sourceStamp);
async function currentSource(t) {
  if (!t || !t.sourceStamp) return false;
  return sameSource(t, await fsp.stat(t.path).catch(() => null));
}
async function analysisToken(id) {
  const t = activeTrack(id);
  const key = readingKey(t);
  if (!t || !key || !(await currentSource(t)) || activeTrack(id) !== t || readingKey(t) !== key) return null;
  return {
    id,
    content: key,
    source: t.sourceStamp,
    epoch: cacheEpoch,
    revision: trackEpoch.get(key) || 0,
    settings: flavor(),
  };
}
async function reanalyze(ids) {
  const contents = new Set();
  for (const id of ids) {
    const t = activeTrack(id);
    if (t && identity.validId(t.audioContentId)) contents.add(t.audioContentId);
  }
  for (const key of contents) trackEpoch.set(key, (trackEpoch.get(key) || 0) + 1);
  if (contents.size) send('lib:analysisInvalidated', [...contents]);
  return serialize(async () => {
    for (const key of contents) {
      const record = db.derived[key];
      for (const [settings, row] of Object.entries(record?.rhythm || {}))
        if (analysisFlavor(settings) && analysisVersion(row?.version))
          await fsp.rm(anFile(key, settings, row.version), { force: true });
      if (record) record.rhythm = {};
      touchContent(key);
    }
    for (const t of Object.values(db.tracks)) {
      if (!contents.has(t.audioContentId)) continue;
      touch(t.id);
      delete t.failWhy;
      delete t.failed;
      delete t.analysisFailureVersion;
      delete t.analysisFailureGeneration;
    }
    priority = [...ids.filter(activeTrack), ...priority.filter((id) => !ids.includes(id))];
    changed();
    analysisProgress();
    send('lib:wake');
    return true;
  });
}
async function clearDir(d) {
  try {
    await assertDirectory(d);
    for (const f of await fsp.readdir(d)) await fsp.rm(path.join(d, f), { force: true, recursive: true });
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}
async function saveAnalysis(id, a, token) {
  if (
    !matchesToken(id, token) ||
    !analysisVersion(a?.version) ||
    !Array.isArray(a.beats) ||
    a.partial ||
    a.source === 'unavailable'
  )
    return false;
  // (read while it arrived: held until its identity is known)
  if (!identity.validId(token.content)) {
    const t = activeTrack(id);
    if (!(await currentSource(t)) || !matchesToken(id, token)) return false;
    readingsWaiting.set(t.origin.fetch, {
      ...readingsWaiting.get(t.origin.fetch),
      analysis: a,
      settings: token.settings,
    });
    if (a.duration && !t.duration) t.duration = a.duration;
    return true;
  }
  const body = JSON.stringify(a);
  const signature = compatibility(token.settings, activeTrack(id));
  const header = JSON.stringify({
    key: token.content,
    settings: token.settings,
    version: a.version,
    ...(a.version >= 4 ? { compatibility: signature } : {}),
    sum: digest(body),
  });
  const envelope = a.version >= 4 ? header + '\n' + body : JSON.stringify({ ...JSON.parse(header), body });
  if (Buffer.byteLength(envelope) > 32 * 1024 * 1024) {
    await analysisFailed(id, 'rhythm cache size budget', token);
    return false;
  }
  const encoded = await gzip(Buffer.from(envelope), { level: 6 });
  return serialize(async () => {
    const valid = () => matchesToken(id, token);
    const t = activeTrack(id);
    if (!valid() || !(await currentSource(t)) || !valid()) return false;
    const previous = rhythmSummary(t);
    const quality = rhythmQuality(a);
    if (previous?.version === a.version) {
      const priorQuality = previous.quality ?? rhythmQuality((await getAnalysis(id, a.version)) || {});
      if (priorQuality > quality || !valid()) return false;
    }
    const file = anFile(token.content, token.settings, a.version);
    if (!(await replace(file, encoded, valid)) || !valid()) return false;
    const record = contentRecord(token.content);
    const prev = record.rhythm[token.settings];
    record.rhythm[token.settings] = {
      version: a.version,
      checked: false,
      ...(a.version >= 4 ? { compatibility: signature, quality, upgrade: prev?.upgrade } : {}),
    };
    if (analysisVersion(prev?.version) && prev.version !== a.version)
      await fsp.rm(anFile(token.content, token.settings, prev.version), { force: true });
    if (!want) want = a.version;
    if (a.duration && !t.duration) t.duration = a.duration;
    if (a.loudness) setLoud(record, a.loudness);
    delete t.failed;
    delete t.analysisFailureVersion;
    delete t.analysisFailureGeneration;
    delete t.failWhy;
    touch(t.id);
    touchContent(token.content);
    changed();
    analysisProgress();
    return true;
  });
}
async function getAnalysis(id, version) {
  const token = await analysisToken(id);
  if (!token) return null;
  const t = activeTrack(id),
    row = rhythmSummary(t);
  if (!row || (version != null && row.version !== version)) return null;
  try {
    const file = anFile(token.content, token.settings, row.version);
    const MAX = 32 * 1024 * 1024;
    if ((await fsp.stat(file)).size > MAX) throw new Error('oversized rhythm cache');
    const decoded = (await gunzip(await fsp.readFile(file), { maxOutputLength: MAX })).toString();
    const line = decoded.indexOf('\n');
    if (row.version >= 4 && line < 0) throw new Error('missing rhythm cache header');
    const data =
      row.version >= 4 ? { ...JSON.parse(decoded.slice(0, line)), body: decoded.slice(line + 1) } : JSON.parse(decoded);
    if (
      data.key !== token.content ||
      data.settings !== token.settings ||
      data.version !== row.version ||
      (row.version >= 4 && data.compatibility !== row.compatibility) ||
      data.sum !== digest(data.body)
    )
      throw new Error('invalid rhythm cache');
    const result = JSON.parse(data.body);
    if (!Array.isArray(result.beats) || result.version !== row.version) throw new Error('invalid rhythm data');
    if (!matchesToken(id, token) || !(await currentSource(t)) || !matchesToken(id, token)) return null;
    if (row.version >= 4 && row.quality == null) {
      row.quality = rhythmQuality(result);
      touchContent(t.audioContentId);
      save();
    }
    scanCounters.cacheHits++;
    return result;
  } catch {
    if (matchesToken(id, token) && rhythmSummary(t) === row) {
      delete summary(t).rhythm[token.settings];
      touchContent(t.audioContentId);
    }
    changed();
    send('lib:wake');
    return null;
  }
}
let apTm = 0;
function analysisProgress() {
  clearTimeout(apTm);
  apTm = setTimeout(() => {
    const all = Object.values(db.tracks).filter(
      (t) => !t.detached && !t.protected && !t.identityError && !analysisFailedForVersion(t),
    );
    const done = all.filter((t) => rhythmSummary(t)?.version === want).length;
    send('lib:analysis', { done, total: all.length });
  }, 150);
}
const setLoud = (record, l) => {
  if (Number.isFinite(l?.lufs) && Number.isFinite(l?.peak)) {
    record.loudness = { lufs: +l.lufs.toFixed(2), peak: +l.peak.toFixed(4) };
    record.loudnessVersion = loudnessVersion;
  }
};
function saveLoudness(id, l, token) {
  return serialize(async () => {
    const t = activeTrack(id);
    if (!matchesToken(id, token) || !(await currentSource(t)) || !matchesToken(id, token)) return false;
    if (!identity.validId(token.content)) {
      if (l)
        readingsWaiting.set(t.origin.fetch, {
          ...readingsWaiting.get(t.origin.fetch),
          loudness: l,
          settings: token.settings,
        });
      return true;
    }
    if (l) {
      setLoud(contentRecord(token.content), l);
      touchContent(token.content);
    } else {
      t.loudFailed = true;
      touch(t.id);
    }
    changed();
    return true;
  });
}
async function analysisFailed(id, why, token) {
  const t = activeTrack(id);
  if (!matchesToken(id, token) || !(await currentSource(t)) || !matchesToken(id, token)) return false;
  // (a reading of a song still arriving that fails — the fetch stalled, say — is not held against the song: it is read
  // again, whole, once its identity is known)
  if (!identity.validId(token.content)) return false;
  if (rhythmSummary(t)?.version === want) return false; // a failed upgrade does not disqualify an existing result
  t.failed = flavor();
  t.analysisFailureVersion = want;
  t.analysisFailureGeneration = FAILURE_GENERATION;
  t.failWhy = typeof why === 'string' ? why.slice(0, 200) : undefined;
  t.failTransient = transientFailure(t.failWhy);
  t.failedAt = Date.now();
  touch(t.id);
  if (t.failTransient) wakeForRetry();
  save();
  analysisProgress();
  return true;
}
let priority = [];
function taskDetails() {
  const details = {
    cached: 0,
    pending: 0,
    skipped: 0,
    failed: identityIssues.size,
    unresolved: 0,
    recent: [...identityIssues].slice(0, 20).map((file) => ({ file: path.basename(file), reason: 'unavailable' })),
  };
  for (const t of Object.values(db.tracks)) {
    if (t.detached) continue;
    let reason;
    if (t.protected) {
      details.skipped++;
      reason = 'protected';
    } else if (t.identityError) {
      details.failed++;
      reason = 'fingerprint';
    } else if (!identity.validId(t.audioContentId)) details.unresolved++;
    else if (analysisFailedForVersion(t)) {
      if (/budget|duration unavailable/.test(t.failWhy || '')) details.skipped++;
      else details.failed++;
      reason = t.failWhy || 'analysis';
    } else if (rhythmSummary(t)?.version === want) details.cached++;
    else details.pending++;
    if (reason && details.recent.length < 20) details.recent.push({ file: path.basename(t.path), reason });
  }
  return {
    ...details,
    progress: { ...scanStatus, hashing: Number(!!activeIdentity), queued: pending.size },
    counters: { ...scanCounters },
  };
}
let upgradeWake;
/** The song whose drum hits a picture on the screen reads (a Folia theme's drum effect: render/engines.ts needsDrums),
 *  or null: only it is read with its drum stem. Every other song is read for its beats alone — separating the drums of
 *  the whole library cost a separation of every song, 4-30 s each, for a picture few of them would show (4.0.0, the
 *  listener: as Folia does, which separates only the track an effect on the screen reads). */
let drumsFor = null;
/** whether the reading for it was given out since it was asked for (a reading that failed is not tried again at once) */
let drumsTried = false;
function nextJob(version, omit, capability) {
  const excluded = new Set(Array.isArray(omit) ? omit.filter((id) => typeof id === 'string') : []);
  if (version) want = version;
  const mode = flavor();
  const canUpgrade = !mode.startsWith('dsp-') && /^(web|native):[12]$/.test(capability);
  const most = canUpgrade ? Math.min(mode.includes('-nodrums-') ? 1 : 2, Number(capability.at(-1))) : 0,
    target = Math.min(1, most);
  const now = Date.now();
  let nextDue = Infinity;
  const ready = (t) => t && !t.detached && !t.protected && identity.validId(t.audioContentId);
  const pick = (t) => {
    if (!ready(t) || excluded.has(t.id)) return null;
    const row = rhythmSummary(t);
    if (row?.version !== want) return analysisFailedForVersion(t) ? null : { id: t.id };
    if (!loudnessOf(t) && !t.loudFailed) return { id: t.id, only: 'loudness' };
    const wanted = t.id === drumsFor ? most : target;
    if (row.quality != null && row.quality < wanted) {
      // (the song a picture waits on is read at once, whenever it was last tried)
      const due = t.id === drumsFor && !drumsTried ? 0 : (row.upgrade?.[capability] ?? 0);
      if (due <= now) return { id: t.id, upgrade: true };
      nextDue = Math.min(nextDue, due);
    }
    return null;
  };
  const issue = (job) => {
    scanCounters.analyses++;
    if (job.upgrade) {
      const t = activeTrack(job.id);
      const row = rhythmSummary(t);
      row.upgrade = { ...row.upgrade, [capability]: now + upgradeDelay };
      touchContent(t.audioContentId);
      save();
    }
    return job;
  };
  while (priority.length) {
    const t = activeTrack(priority.shift());
    // (a song arriving, asked for first because it plays: read as it arrives, once — provisional)
    if (provisional(t)) {
      if (!excluded.has(t.id) && !readingsWaiting.get(t.origin.fetch)?.analysis && !analysisFailedForVersion(t))
        return issue({ id: t.id });
      continue;
    }
    const item = pick(t);
    if (item && !item.upgrade) {
      return issue(item);
    }
  }
  // (then the drums the picture on the screen reads, before any song of the library)
  if (drumsFor && !excluded.has(drumsFor)) {
    const item = pick(activeTrack(drumsFor));
    if (item?.upgrade) {
      drumsTried = true;
      return issue(item);
    }
  }
  let candidate = null;
  let job = null;
  let rank = Infinity;
  for (const track of Object.values(db.tracks)) {
    const next = pick(track);
    if (!next) continue;
    const order = next.upgrade ? 2 : next.only ? 1 : 0;
    if (order > rank) continue;
    if (
      order === rank &&
      candidate &&
      (track.last < candidate.last || (track.last === candidate.last && track.added <= candidate.added))
    )
      continue;
    rank = order;
    candidate = track;
    job = next;
  }
  if (canUpgrade) {
    clearTimeout(upgradeWake);
    if (Number.isFinite(nextDue)) {
      upgradeWake = setTimeout(
        () => {
          if (db && !stopping) send('lib:wake');
        },
        Math.min(2_147_483_647, Math.max(1, nextDue - Date.now())),
      );
      upgradeWake.unref();
    }
  }
  return job ? issue(job) : null;
}

/* ---------- per-song data: the lyric style bound to this song, lock, MV, timing ---------- */
const songFile = (id) => path.join(P.songs(), id.replace(/[^a-f0-9]/g, '') + '.json');
async function getSong(id) {
  try {
    return JSON.parse(await fsp.readFile(songFile(id), 'utf8'));
  } catch (e) {
    return null;
  }
}
// the page may change everything here except which video file is bound as the MV: that only comes from the open dialog
async function setSong(id, data, fromDialog) {
  if (!activeTrack(id) || !data || typeof data !== 'object') return false;
  if (!fromDialog) {
    const old = await getSong(id);
    data = {
      ...data,
      mv: !data.unbind && old && old.mv ? { ...old.mv, offset: +(data.mv && data.mv.offset) || 0 } : null,
    };
    delete data.unbind;
  }
  await replace(songFile(id), JSON.stringify(data));
  settled(id);
  return true;
}
/** An online song's timing set again by the listener (lyrics, offsets) after a new recording came: the note goes. */
function settled(id) {
  const t = activeTrack(id);
  if (!t?.origin?.replaced) return;
  delete t.origin.replaced;
  touch(id);
  changed();
}

/* ---------- lyrics: the .lrc beside the audio file, or the lyrics embedded in it ---------- */
const flacLyrics = require('./flac-lyrics.cjs');
const nativeLyrics = require('./tag-lyrics.cjs');
const lyricEdits = new Map();
const lyricRevision = (text, stamp = '') =>
  crypto.createHash('sha256').update(stamp).update('\0').update(text).digest('hex');
const lyricFormat = (text) => (isTtmlText(text) ? 'ttml' : 'lrc');
function documentFormat(text) {
  text = text.replace(/^\uFEFF/, '');
  if (isTtmlText(text)) return 'ttml';
  if (/^\[\d+,\d+\]\(\d+,\d+,\d+\)/m.test(text)) return 'yrc';
  if (/^\[\d+,\d+\]<\d+,\d+,\d+>/m.test(text)) return 'krc';
  return 'lrc';
}
/** Whether lyrics have a line to show: some words left once the timings, tags and markup are taken away (an empty file,
 *  or one of only `[ti:…]` tags, is no lyrics to play or to choose — 4.0.0: it played as "no lyric lines"). */
function hasLyricLines(text) {
  text = text.replace(/^﻿/, '');
  if (isTtmlText(text)) {
    const body = text.split(/<body[\s>]/i)[1] ?? '';
    return /\S/.test(body.replace(/<[^>]*>/g, ''));
  }
  return text.split(/\r?\n/).some(
    (line) =>
      !/^\s*\{/.test(line) &&
      /\S/.test(
        line
          .replace(/\[[^\]]*\]/g, '')
          .replace(/<[^>]*>/g, '')
          .replace(/\(\d+,\d+(?:,\d+)?\)/g, ''),
      ),
  );
}
/** The names lyric-service.cjs gives the online sources' lyrics, by the source's id (online.cjs). */
const SERVICE_SOURCE = { 网易云音乐: 'netease', 'QQ 音乐': 'qq', 酷狗音乐: 'kugou' };

async function lyricSources(id) {
  const track = activeTrack(id);
  if (!track || (track.sourceStamp && !(await currentSource(track)))) return null;
  const fields = [];
  const targets = [];
  const errors = [];
  const add = (id, label, text, writable, stamp) =>
    fields.push({ id, label, text, format: documentFormat(text), writable, revision: lyricRevision(text, stamp) });
  const home = lyricHome(track);
  const base = home.slice(0, -path.extname(home).length);
  for (const [format, file] of [
    ['ttml', ttmlSidecar(home)],
    ['lrc', sidecar(home)],
    ...wordSidecarFormats.map((format) => [format, wordSidecar(home, format)]),
  ]) {
    const id = 'sidecar:' + format;
    try {
      if (file) add(id, path.basename(file), decodeLyricFile(await fsp.readFile(file)), true);
      else targets.push({ id, label: path.basename(base) + '.' + format, format });
    } catch {
      errors.push(id);
    }
  }
  for (const role of auxiliaryLyricRoles) {
    const file = auxiliaryLyricFile(home, role);
    const source = 'sidecar:' + role;
    try {
      const stat = await fsp.lstat(file);
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) errors.push(source);
      else add(source, path.basename(file), decodeText(await fsp.readFile(file)), true);
    } catch (error) {
      if (error.code === 'ENOENT') targets.push({ id: source, label: path.basename(file), format: 'lrc' });
      else errors.push(source);
    }
  }
  for (const format of ['ttml', 'lrc', 'yrc']) {
    const file = appendedLyricFile(home, format);
    const source = 'sidecar:download-' + format;
    try {
      const stat = await fsp.lstat(file);
      if (stat.isFile() && stat.size <= 8 * 1024 * 1024)
        add(source, path.basename(file), decodeText(await fsp.readFile(file)), false);
      else errors.push(source);
    } catch (error) {
      if (error.code !== 'ENOENT') errors.push(source);
    }
  }
  // a library song's lyrics kept in Cadenza (keptSource): one per format, made when first written
  if (!track.origin)
    for (const format of KEPT_FORMATS) {
      const file = keptLyricFile(track, format);
      const source = 'kept:' + format;
      try {
        const stat = await fsp.lstat(file);
        if (stat.isFile() && stat.size <= 8 * 1024 * 1024)
          add(source, 'Cadenza', decodeLyricFile(await fsp.readFile(file)), true);
        else errors.push(source);
      } catch (error) {
        if (error.code === 'ENOENT') targets.push({ id: source, label: 'Cadenza', format });
        else errors.push(source);
      }
    }
  // an online song: its source's own lyrics, as they came (read-only; the listener's edits go to its own files above).
  // Its audio file is the cache's, not the listener's: no lyrics are read from or written into its tags.
  if (track.origin)
    for (const [role, file] of platformLyricFiles(track)) {
      const source = 'platform:' + role;
      try {
        const stat = await fsp.lstat(file);
        if (stat.isFile() && stat.size <= 8 * 1024 * 1024)
          add(source, track.origin.source + ' · ' + role, decodeLyricFile(await fsp.readFile(file)), false);
        else errors.push(source);
      } catch (error) {
        if (error.code !== 'ENOENT') errors.push(source);
      }
    }
  // lyrics found by themselves (read-only; electron/auto-lyrics.cjs), labelled with the source they are from (an online
  // source's id where it is one, for its name in the listener's language). Those an online song's own source gave
  // are its own lyrics again: left out — "NetEase" and "matched · NetEase" were listed both (4.0.0).
  const found = autoFound?.kept(track.id);
  const foundAt = found && (SERVICE_SOURCE[found.source] || found.source);
  const twin =
    !!track.origin &&
    !found?.chosen &&
    foundAt === track.origin.source &&
    fields.some((f) => f.id.startsWith('platform:'));
  for (const entry of twin ? [] : found?.files || []) {
    const source = 'auto:' + (entry.role === 'lyrics' ? entry.format : entry.role);
    try {
      add(source, foundAt, decodeLyricFile(await fsp.readFile(entry.file)), false);
    } catch {
      errors.push(source);
    }
  }
  const ext = track.origin ? '' : path.extname(track.path).toLowerCase();
  try {
    if (track.origin) {
      // (nothing in the cached file's tags)
    } else if (ext === '.flac') {
      const comments = await flacLyrics.fields(track.path);
      for (const field of comments) add(field.id, field.key, field.text, true, track.sourceStamp);
      for (const [format, key] of [
        ['ttml', 'TTML'],
        ['lrc', 'LYRICS'],
        ['yrc', 'YRC'],
        ['krc', 'KRC'],
        ['translation', 'LYRICS_TRANSLATION'],
        ['transliteration', 'LYRICS_TRANSLITERATION'],
      ]) {
        if (!comments.some((field) => field.key.toUpperCase() === key))
          targets.push({
            id: 'new:' + format,
            label: key,
            format: auxiliaryLyricRoles.includes(format) ? 'lrc' : format,
          });
      }
    } else if (mp4Audio(track.path) || nativeLyrics.family(track.path) || track.embedded || track.ttml) {
      mm ||= await import('music-metadata');
      const parsed = await mm.parseFile(track.path, { skipCovers: true });
      const family = nativeLyrics.family(track.path);
      let exact = false;
      if (family) {
        try {
          const entries = nativeLyrics.read(track.path, family);
          exact = true;
          for (const entry of entries) add(entry.id, entry.label, entry.text, true, track.sourceStamp);
          if (family === 'id3' && !entries.some((item) => item.label.endsWith(' · Cadenza')))
            targets.push({ id: 'id3:new', label: 'USLT · und · Cadenza', format: 'either' });
          if (family === 'ogg')
            for (const [format, label] of [
              ['ttml', 'TTML'],
              ['lrc', 'LYRICS'],
            ])
              if (!entries.some((entry) => entry.label === label))
                targets.push({ id: 'ogg:new:' + format, label, format });
        } catch {
          errors.push(family);
        }
      }
      if (mp4Audio(track.path)) {
        const entries = (parsed.native.iTunes || []).filter((item) => item.id === '©lyr');
        entries.forEach((item, i) => {
          const raw = embeddedText(item.value);
          if (typeof raw === 'string') add('mp4:' + i, '©lyr', raw, entries.length === 1, track.sourceStamp);
        });
        if (!entries.length) targets.push({ id: 'mp4:0', label: '©lyr', format: 'either' });
      }
      for (const [family, entries] of Object.entries(parsed.native)) {
        entries.forEach((item, i) => {
          if (
            (family === 'iTunes' && item.id === '©lyr') ||
            (exact && (nativeLyrics.family(track.path) === 'ogg' || /^USLT(?::|$)/.test(item.id))) ||
            !/(?:^|:)(TTML|LYRICS?|UNSYNCEDLYRICS|USLT|SYLT)(?::.*)?$/i.test(item.id)
          )
            return;
          const raw = embeddedText(item.value) || item.value?.text;
          if (typeof raw === 'string') add('tag:' + family + ':' + i, item.id, raw, false, track.sourceStamp);
        });
      }
      if (!fields.some((field) => !field.id.startsWith('sidecar:'))) {
        for (const [i, entry] of (parsed.common.lyrics || []).entries()) {
          const text = entry.syncText?.length
            ? entry.syncText.map((line) => `[${lrcTime((line.timestamp || 0) / 1000)}]${line.text}`).join('\n')
            : entry.text;
          if (text) add('tag:common:' + i, 'Lyrics', text, false, track.sourceStamp);
        }
      }
    }
  } catch {
    errors.push('embedded');
  }
  if (activeTrack(id) !== track || (track.sourceStamp && !(await currentSource(track)))) return null;
  const preference = db.overrides[id] || {};
  if (preference.pendingLegacyLrc && !preference.lyricsSource) {
    const preferred =
      fields.find((field) => field.id === 'sidecar:lrc' && field.format === 'lrc') ||
      (!errors.includes('sidecar:lrc') &&
        fields.find(
          (field) =>
            field.format === 'lrc' &&
            field.text &&
            !field.id.startsWith('sidecar:') &&
            !/translation|transliteration/i.test(field.label),
        ));
    if (preferred) {
      preference.lyricsSource = preferred.id;
      delete preference.pendingLegacyLrc;
      touchEdits(id);
      changed();
    }
  }
  // (lyrics found by themselves play where the listener has none of their own: nothing chosen, nothing written — an
  // online song's source's lyrics are not the listener's)
  // (lyrics with no line to show are none: never the ones that play)
  const sung = fields.filter((field) => hasLyricLines(field.text));
  const own = sung.some((field) => !auxiliaryRoleOf(field.id) && !/^(auto|platform):/.test(field.id));
  const primary =
    sung.find((field) => field.id === preference.lyricsSource) ||
    (!own && sung.find((field) => field.id.startsWith('auto:') && !auxiliaryRoleOf(field.id))) ||
    sung.find((field) => field.format === 'ttml') ||
    sung.find((field) => !auxiliaryRoleOf(field.id));
  return {
    // (`kept`: written without edit mode — keptSource)
    fields: fields.map((field) => ({
      ...field,
      writable: field.writable && !track.protected,
      kept: keptSource(track, field.id),
    })),
    targets: track.protected ? [] : targets.map((target) => ({ ...target, kept: keptSource(track, target.id) })),
    primary: primary?.id,
    // (the translation and reading chosen to show, and for which lyrics: setLyricTracks)
    tracks: db.overrides[id]?.lyricTracks,
    errors,
  };
}
async function readLyrics(id) {
  const sources = await lyricSources(id);
  // (a song played with no lyrics of the listener's own, nor any chosen: some are looked for, and the page told when
  // they are here — 4.0.0 phase 7)
  const track = activeTrack(id);
  if (sources && track && !db.overrides[id]?.lyricsSource && !db.overrides[id]?.instrumental) {
    const own = sources.fields.some(
      (item) => !auxiliaryRoleOf(item.id) && !/^(auto|platform):/.test(item.id) && hasLyricLines(item.text),
    );
    if (!own && !sources.fields.some((item) => item.id.startsWith('auto:'))) autoFound?.request(trackView(track));
  }
  const field = sources?.fields.find((item) => item.id === sources.primary);
  if (!field) return null;
  // a translation chosen to play (a source lists its own apart, "NetEase · translation"): it is the main line, the
  // original under it as the line's translation is (4.0.0 phase 7: it played alone). The original is the line-timed
  // lyrics beside it where there are, its own word-timed else, or else the song's own; laid in by the page.
  const role = auxiliaryRoleOf(field.id);
  if (role) {
    const kin = field.id.split(':')[0],
      lyricsOf = sources.fields.filter(
        (item) => !auxiliaryRoleOf(item.id) && item.format !== 'ttml' && item.text.trim(),
      ),
      original =
        lyricsOf.find((item) => item.id === kin + ':lrc') ||
        lyricsOf.find((item) => item.id.startsWith(kin + ':')) ||
        lyricsOf.find((item) => item.format === 'lrc') ||
        lyricsOf[0];
    return {
      source: 'lrc',
      text: field.text,
      translation: original?.text,
      platform: /^(platform|auto):/.test(field.id),
    };
  }
  // the translation and reading kept beside the lyrics that play, in files of their own (a song's own .translation.lrc,
  // an online source's): laid into them where they play (src/app/playback/lyric-text.ts), the same for every song
  const family = field.format === 'ttml' ? null : field.id.match(/^(sidecar|kept|platform|auto):/)?.[1];
  const companion = (role) =>
    (family && sources.fields.find((item) => item.id === family + ':' + role)?.text.trim()) || undefined;
  const translation = companion('translation'),
    transliteration = companion('transliteration');
  // (word-timed lyrics with a line-timed LRC beside them: the cut their translation and reading were timed on, as a
  // source gives them, so they can be moved onto the word-timed lines)
  const wordTimed = family && wordSidecarFormats.some((format) => field.id === family + ':' + format);
  // (the translation and reading the listener chose to show for these lyrics, if any: setLyricTracks)
  const chosen = db.overrides[id]?.lyricTracks;
  const tracks =
    chosen?.source === field.id
      ? { translation: chosen.translation, transliteration: chosen.transliteration }
      : undefined;
  return {
    source: field.format === 'ttml' ? 'ttml' : /^(sidecar|kept|platform|auto):/.test(field.id) ? 'lrc' : 'embedded',
    tracks,
    text: field.text,
    translation,
    transliteration,
    timing: (wordTimed && (translation || transliteration) && companion('lrc')) || undefined,
    // (a platform's: the credits at its top are taken off where it plays, src/app/playback/lyric-text.ts)
    platform:
      family === 'platform' || family === 'auto' || (field.format === 'ttml' && /^(platform|auto):/.test(field.id)),
  };
}
/** Lyrics chosen from a search, to play: kept in the profile as the song's found ones (auto-lyrics.cjs keep), and
 *  chosen (4.0.0: this alone needs no edit mode — it changes no file, as lyrics found by themselves do not). */
async function useFoundLyrics(id, item) {
  const track = activeTrack(id);
  if (!track || !autoFound || !item || typeof item !== 'object') return false;
  const format = await autoFound.keep(track.id, item);
  if (!format || activeTrack(id) !== track) return false;
  track.lyricsRevision = (track.lyricsRevision || 0) + 1;
  touch(id);
  const chosen = await selectLyrics(id, 'auto:' + format);
  changed();
  return chosen;
}
/** Which translation and reading of the lyrics `source` show as the song plays (TtmlTracks, src/lyrics/document.ts:
 *  a language, none, or every one): the listener's choice for those lyrics, kept with the song as the lyrics chosen
 *  are, no file changed (4.0.0: a TTML with several languages showed them all, and choosing one only changed the
 *  panel's preview — the listener). Lyrics chosen again later keep theirs; other lyrics show every track. */
async function setLyricTracks(id, source, tracks) {
  const sources = await lyricSources(id);
  if (!sources?.fields.some((field) => field.id === source)) return false;
  const pick = (v) => (v === null ? null : typeof v === 'string' && v.length <= 40 ? v : undefined);
  const chosen = { source, translation: pick(tracks?.translation), transliteration: pick(tracks?.transliteration) };
  const preference = (db.overrides[id] ||= {});
  if (chosen.translation === undefined && chosen.transliteration === undefined) delete preference.lyricTracks;
  else preference.lyricTracks = chosen;
  touchEdits(id);
  changed();
  return true;
}
async function selectLyrics(id, source) {
  const sources = await lyricSources(id);
  if (!sources?.fields.some((field) => field.id === source)) return false;
  const preference = (db.overrides[id] ||= {});
  preference.lyricsSource = source;
  delete preference.pendingLegacyLrc;
  touchEdits(id);
  changed();
  return true;
}
function mutateLyrics(id, request) {
  const previous = lyricEdits.get(id);
  const operation = Promise.resolve(previous)
    .catch(() => {})
    .then(() => applyLyricMutation(id, request))
    .catch((error) => ({ ok: false, why: error.code || String(error.message || error).slice(0, 160) }))
    .finally(() => {
      if (lyricEdits.get(id) === operation) lyricEdits.delete(id);
    });
  lyricEdits.set(id, operation);
  return operation;
}
async function applyLyricMutation(id, { source, revision, text } = {}) {
  const track = activeTrack(id);
  if (stopping) return { ok: false, why: 'closing' };
  if (!track || track.protected) return { ok: false, why: 'protected' };
  if (
    typeof source !== 'string' ||
    (text !== null && typeof text !== 'string') ||
    (typeof text === 'string' && Buffer.byteLength(text) > 8 * 1024 * 1024)
  )
    return { ok: false, why: 'invalid' };
  if (text !== null && /^\s*<(?:\?xml|tt[\s>])/i.test(text) && !isTtmlText(text)) return { ok: false, why: 'invalid' };
  const sources = await lyricSources(id);
  if (!sources) return { ok: false, why: 'changed' };
  const field = sources.fields.find((item) => item.id === source);
  const target = sources.targets.find((item) => item.id === source);
  if ((field && field.revision !== revision) || (!field && revision)) return { ok: false, why: 'changed' };
  if ((!field?.writable && !target) || (text === null && !field)) return { ok: false, why: 'unsupported' };
  const format = field?.format || target.format;
  if (text !== null && format !== 'either' && !/^(mp4:0|id3:)/.test(source) && documentFormat(text) !== format)
    return { ok: false, why: 'format' };
  if (source.startsWith('kept:')) {
    if (!keptSource(track, source)) return { ok: false, why: 'unsupported' };
    const file = keptLyricFile(track, source.slice('kept:'.length));
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await assertDirectory(path.dirname(file));
    const stamp = await fsp.lstat(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stamp && !stamp.isFile()) return { ok: false, why: 'unsupported' };
    const verified = stamp && lyricRevision(decodeLyricFile(await fsp.readFile(file)));
    if (verified !== (revision || undefined) || activeTrack(id) !== track) return { ok: false, why: 'changed' };
    if (text === null) await fsp.rename(file, file + '.cadenza-backup-' + crypto.randomBytes(6).toString('hex'));
    else
      await writeLyricSidecar(file, format === 'krc' ? encodeKrc(text) : format === 'lrc' ? '﻿' + text : text, stamp);
    track.lyricsRevision = (track.lyricsRevision || 0) + 1;
  } else if (source.startsWith('sidecar:')) {
    const home = lyricHome(track);
    const base = home.slice(0, -path.extname(home).length);
    const role = source.slice('sidecar:'.length);
    const file = auxiliaryLyricRoles.includes(role)
      ? auxiliaryLyricFile(home, role)
      : (format === 'ttml'
          ? ttmlSidecar(home)
          : wordSidecarFormats.includes(role)
            ? wordSidecar(home, role)
            : role === 'lrc'
              ? sidecar(home)
              : null) || base + '.' + role;
    if (track.origin) {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await assertDirectory(path.dirname(file));
    }
    const stamp = await fsp.lstat(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stamp && !stamp.isFile()) return { ok: false, why: 'unsupported' };
    const verified = stamp && lyricRevision(decodeLyricFile(await fsp.readFile(file)));
    if (verified !== (revision || undefined) || activeTrack(id) !== track || !(await currentSource(track)))
      return { ok: false, why: 'changed' };
    if (text === null) {
      // Rename instead of deleting outright so the exact original can be recovered.
      await fsp.rename(file, file + '.cadenza-backup-' + crypto.randomBytes(6).toString('hex'));
    } else {
      await writeLyricSidecar(
        file,
        format === 'krc' ? encodeKrc(text) : format === 'lrc' ? '\ufeff' + text : text,
        stamp,
      );
    }
    await sidecars(track);
    settled(id);
  } else {
    const why = await writeTagLyrics(track, text, source);
    if (why) return { ok: false, why };
    track.lyricsRevision = (track.lyricsRevision || 0) + 1;
    const tags = await readTags(track.path).catch(() => null);
    if (tags) {
      track.embedded = tags.embedded;
      track.ttml = tags.ttml;
      track.tagLyric = tags.tagLyric;
    }
    if (!track.audioContentId) {
      delete track.identityError;
      queueIdentity(track);
      runIdentityIndex();
    }
  }
  // (lyrics written are the ones the song plays from then on — 4.0.0 phase 7 — a translation or reading of their own
  // apart; a tag field made new has an id only once it is read, and is found as the song's lyrics by its format)
  if (text !== null && !auxiliaryRoleOf(source) && (field || /^(sidecar|kept):/.test(source))) {
    const preference = (db.overrides[id] ||= {});
    if (preference.lyricsSource !== source) {
      preference.lyricsSource = source;
      delete preference.pendingLegacyLrc;
      touchEdits(id);
    }
  }
  touch(id);
  changed();
  return { ok: true, target: /^(sidecar|kept):/.test(source) ? format : 'tag' };
}
/** Compatibility entry for integrations that address the conventional field by format. */
async function writeLyrics(id, text, target = 'lrc') {
  if (typeof text !== 'string') return { ok: false, why: 'invalid' };
  const sources = await lyricSources(id);
  if (!sources) return { ok: false, why: 'changed' };
  const format = lyricFormat(text);
  // (an online song's audio is the cache's: "into the song" is its own lyric file, the one its editor writes)
  if (target === 'tag' && activeTrack(id)?.origin) target = format;
  const field =
    target === 'tag'
      ? sources.fields.find(
          (item) =>
            item.id === 'mp4:0' ||
            (item.id.startsWith('id3:') && item.format === format) ||
            ((item.id.startsWith('flac:') || item.id.startsWith('ogg:')) &&
              item.label.toUpperCase() === (format === 'ttml' ? 'TTML' : 'LYRICS')),
        )
      : sources.fields.find((item) => item.id === 'sidecar:' + target);
  const destination =
    field?.id ||
    (target === 'tag'
      ? sources.targets.find(
          (item) =>
            item.id === 'mp4:0' ||
            item.id === 'id3:new' ||
            item.id === 'ogg:new:' + format ||
            item.id === 'new:' + format,
        )?.id
      : 'sidecar:' + target);
  return destination
    ? mutateLyrics(id, { source: destination, revision: field?.revision, text })
    : { ok: false, why: 'unsupported' };
}
async function writeLyricSidecar(file, text, expected) {
  const tmp = path.join(path.dirname(file), '.cadenza-' + crypto.randomBytes(12).toString('hex'));
  try {
    await fsp.writeFile(tmp, text, { encoding: 'utf8', flag: 'wx' });
    if (expected) {
      if (identity.revision(await fsp.lstat(file)) !== identity.revision(expected)) throw new Error('changed');
      await fsp.copyFile(
        file,
        file + '.cadenza-backup-' + crypto.randomBytes(6).toString('hex'),
        fs.constants.COPYFILE_EXCL,
      );
      if (identity.revision(await fsp.lstat(file)) !== identity.revision(expected)) throw new Error('changed');
      await fsp.rename(tmp, file);
    } else {
      await fsp.link(tmp, file);
    }
  } finally {
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}
/** The lyrics written into the file's tags (node-taglib-sharp, LGPL — NOTICE.md). The edit is made on a copy beside the
 *  file and the copy then takes its place, so a failure never leaves a half-written song; a file still held by another
 *  program is tried again for a few seconds. Returns null, or why not. */
async function tagManifest(file, family, source) {
  mm ||= await import('music-metadata');
  const metadata = await mm.parseFile(file);
  const xiph =
    source.split(':').at(-2) === 'new' ? (source.endsWith(':ttml') ? 'TTML' : 'LYRICS') : source.split(':')[1];
  return Object.entries(metadata.native)
    .flatMap(([group, tags]) =>
      tags
        .filter((tag) => (family === 'id3' ? !/^USLT(?::|$)/.test(tag.id) : tag.id.toUpperCase() !== xiph))
        .map((tag) => [group, tag.id, JSON.stringify(tag.value)]),
    )
    .sort();
}
let taglib = null;
async function writeTagLyrics(track, text, source) {
  const p = track.path;
  const ext = path.extname(p);
  for (let k = 0; k < 8; k++) {
    const tmp = path.join(path.dirname(p), '.cadenza-' + crypto.randomBytes(12).toString('hex') + ext);
    try {
      const before = await fsp.stat(p);
      if (
        before.size !== track.size ||
        before.mtimeMs !== track.mtime ||
        (track.sourceStamp && identity.revision(before) !== track.sourceStamp)
      )
        return 'changed';
      const beforeMp4 = mp4Audio(p) ? await mp4Manifest(p) : null;
      const family = nativeLyrics.family(p);
      const nativeField = family && source.startsWith(family + ':');
      const beforeMetadata = nativeField ? await tagManifest(p, family, source) : null;
      if (source.startsWith('flac:') || source.startsWith('new:')) {
        await flacLyrics.write(p, source, tmp, text);
      } else {
        await fsp.copyFile(p, tmp, fs.constants.COPYFILE_EXCL);
        if (nativeField) {
          const expected = nativeLyrics.write(tmp, family, source, text);
          if (
            !isDeepStrictEqual(expected, nativeLyrics.read(tmp, family)) ||
            !isDeepStrictEqual(beforeMetadata, await tagManifest(tmp, family, source))
          )
            return 'verification';
        } else {
          taglib ||= require('node-taglib-sharp');
          const file = taglib.File.createFromPath(tmp);
          try {
            const apple = file.getTag(taglib.TagTypes.Apple, text !== null);
            if (!apple) return 'unsupported';
            apple.lyrics = text;
            file.save();
          } finally {
            file.dispose();
          }
        }
      }
      if (beforeMp4) {
        mm ||= await import('music-metadata');
        const checked = await mm.parseFile(tmp, { skipCovers: true });
        const readBack = checked.native.iTunes?.find((tag) => tag.id === '©lyr')?.value;
        if (
          (text === null && readBack != null) ||
          (text && embeddedText(readBack) !== text) ||
          !isDeepStrictEqual(beforeMp4, await mp4Manifest(tmp))
        )
          return 'verification';
      }
      if (beforeMp4 || nativeField) {
        const original = identity.validId(track.audioContentId)
          ? track.audioContentId
          : await identity.fingerprint(binPath(), p, identity.revision(before));
        const proof = await identity.fingerprint(binPath(), tmp, identity.revision(await fsp.stat(tmp)));
        if (!original || proof !== original) return 'verification';
      }
      const now = await fsp.stat(p);
      if (
        now.size !== before.size ||
        now.mtimeMs !== before.mtimeMs ||
        now.ctimeMs !== before.ctimeMs ||
        now.ino !== before.ino
      )
        return 'changed';
      if (activeTrack(track.id) !== track) return 'changed';
      const backup = p + '.cadenza-backup-' + crypto.randomBytes(6).toString('hex');
      try {
        if (text === null) await fsp.copyFile(p, backup, fs.constants.COPYFILE_EXCL);
        if (identity.revision(await fsp.stat(p)) !== identity.revision(before)) return 'changed';
        await fsp.rename(tmp, p);
      } catch (error) {
        if (text === null) await fsp.rm(backup, { force: true }).catch(() => {});
        throw error;
      }
      const stat = await fsp.stat(p);
      Object.assign(track, {
        size: stat.size,
        mtime: stat.mtimeMs,
        fileKey: identity.fileKey(stat),
        sourceStamp: identity.revision(stat),
      });
      return null;
    } catch (e) {
      const busy = ['EBUSY', 'EPERM', 'EACCES'].includes(e && e.code);
      if (!busy)
        return /unsupported|not supported|unknown file/i.test(String(e && e.message))
          ? 'unsupported'
          : String((e && e.message) || e).slice(0, 160);
      await new Promise((r) => setTimeout(r, 400 + k * 300));
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => {});
    }
  }
  return 'busy';
}
// .lrc files come in UTF-8 (with or without a BOM), UTF-16, or GBK/Big5 from older tools
const decodeLyricFile = (bytes) => (isKrc(bytes) ? decodeKrc(bytes) : decodeText(bytes));
function decodeText(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  const u = new TextDecoder('utf-8', { fatal: false }).decode(b);
  if (!u.includes('\ufffd')) return u.replace(/^\ufeff/, '');
  for (const enc of ['gb18030', 'big5']) {
    try {
      const s = new TextDecoder(enc).decode(b);
      if (!s.includes('\ufffd')) return s;
    } catch (e) {
      /* not supported */
    }
  }
  return u;
}
const lrcTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;

// the user's own edits: a field left empty goes back to what the file says
const EDITABLE = ['title', 'artist', 'album', 'albumArtist', 'year', 'genre', 'track', 'disc'];
function recordFieldOrigins(id, fields, keys, source) {
  const origins = (db.fieldOrigins[id] ??= {});
  for (const key of keys) {
    if (Object.hasOwn(fields, key)) origins[key] = { source };
    else delete origins[key];
  }
}
function editMeta(id, f) {
  const t = activeTrack(id);
  // (an online song not kept takes the listener's tags as well, kept by its identity and laid over what its source
  // says — onlineTagsView; it is not fetched for them)
  const listed = !t && !db.tracks[id] && online.has(id);
  if ((!t && !listed) || !f) return false;
  const o = { ...(db.overrides[id] || {}) };
  for (const k of EDITABLE) {
    if (!(k in f)) continue;
    let v = f[k];
    if (k === 'genre')
      v = []
        .concat(typeof v === 'string' ? v.split(/\s*[,;，、]\s*/) : v || [])
        .map((x) => String(x).trim())
        .filter(Boolean)
        .slice(0, 6);
    else if (k === 'year' || k === 'track' || k === 'disc') {
      v = parseInt(v, 10);
      v = isFinite(v) && v > 0 ? v : null;
    } else
      v = String(v ?? '')
        .trim()
        .slice(0, 300);
    const none = v == null || v === '' || (Array.isArray(v) && !v.length);
    if (none) delete o[k];
    else o[k] = v;
  }
  if (listed) {
    if (Object.keys(o).length) db.overrides[id] = o;
    else delete db.overrides[id];
    store.mark('overrides', id);
    toPage.lists.add('onlineTags');
    changed();
    return true;
  }
  if (activeTrack(id) !== t) return false;
  db.overrides[id] = o;
  recordFieldOrigins(
    id,
    o,
    EDITABLE.filter((key) => Object.hasOwn(f, key)),
    'manual',
  );
  t.metadataRevision = (t.metadataRevision || 0) + 1;
  touch(id);
  touchEdits(id);
  changed();
  return true;
}
// Apply a locally selected cover or restore the embedded image.
async function setCover(id, how, getWin, canEdit) {
  const t = activeTrack(id);
  if (!t) return false;
  const rev = t.metadataRevision || 0;
  const o = { ...(db.overrides[id] || {}) };
  if (how && how.reset) delete o.coverKey;
  else if (how && how.file) {
    const r = await dialog.showOpenDialog(getWin(), {
      properties: ['openFile'],
      filters: [{ name: 'Image', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'] }],
    });
    if (r.canceled || !r.filePaths[0]) return false;
    o.coverKey = await storeCover(await fsp.readFile(r.filePaths[0]));
  } else return false;
  if (!o.coverKey) delete o.coverKey;
  if (!canEdit() || activeTrack(id) !== t || (t.metadataRevision || 0) !== rev) return false;
  db.overrides[id] = o;
  recordFieldOrigins(id, o, ['coverKey'], 'manual');
  t.metadataRevision = (t.metadataRevision || 0) + 1;
  touch(id);
  touchEdits(id);
  changed();
  return true;
}
/** the largest picture taken as a playlist's cover (bytes): a photo, not a poster for print */
const PLAYLIST_COVER_MAX = 24 * 1024 * 1024;
/** A playlist's own cover: a picture the user picks (kept with the songs' covers), or none again (`pick` false) — its
 *  songs' covers then. 'bad' when the picture cannot be read as one. */
async function playlistCover(id, pick, getWin) {
  if (!db.playlists.some((x) => x.id === id)) return false;
  let key = null;
  if (pick) {
    const r = await dialog.showOpenDialog(getWin(), {
      properties: ['openFile'],
      filters: [{ name: 'Image', extensions: ['jpg', 'jpeg', 'png'] }],
    });
    if (r.canceled || !r.filePaths[0]) return false;
    const st = await fsp.stat(r.filePaths[0]).catch(() => null);
    if (!st?.isFile() || st.size > PLAYLIST_COVER_MAX) return 'bad';
    const data = await fsp.readFile(r.filePaths[0]);
    if (!(await pictures.readable(data))) return 'bad';
    key = await storeCover(data);
    if (!key) return 'bad';
  }
  // (found again after the dialog: the playlist may have gone meanwhile)
  const p = db.playlists.find((x) => x.id === id);
  if (!p) return false;
  if (key) p.cover = key;
  else delete p.cover;
  touchList('playlists');
  changed();
  return true;
}
// an instrumental: shown with its own line instead of lyrics, in the record theme unless the song has its own look
// (an online song is marked by its id whether it is kept or only listed: the mark is the listener's, not the cache's,
// and needs none of its audio — 4.0.0, the listener)
function setInstrumental(id, on) {
  const held = !!db.tracks[id];
  if (!held && !online.has(id)) return false;
  const o = { ...(db.overrides[id] || {}) };
  if (on) o.instrumental = true;
  else delete o.instrumental;
  if (Object.keys(o).length) db.overrides[id] = o;
  else delete db.overrides[id];
  if (held) touchEdits(id);
  else {
    store.mark('overrides', id);
    toPage.lists.add('instrumentals');
  }
  changed();
  return true;
}
// back to what the file says: its tags, its cover, or both
function resetMeta(id, part) {
  const t = activeTrack(id);
  // (an online song not kept: its own tags given up, what its source says shown again)
  if (!t && !db.tracks[id] && db.overrides[id] && part === 'tags') {
    const o = { ...db.overrides[id] };
    for (const k of EDITABLE) delete o[k];
    if (Object.keys(o).length) db.overrides[id] = o;
    else delete db.overrides[id];
    store.mark('overrides', id);
    toPage.lists.add('onlineTags');
    changed();
    return true;
  }
  if (!t) return false;
  const o = { ...(db.overrides[id] || {}) };
  // Music metadata changes preserve the independent lyrics selection and instrumental flag.
  if (part === 'cover') delete o.coverKey;
  else {
    const retained = new Set([
      'lyricsSource',
      'lyricTracks',
      'pendingLegacyLrc',
      'instrumental',
      ...(part === 'tags' ? ['coverKey'] : []),
    ]);
    for (const key of Object.keys(o)) if (!retained.has(key)) delete o[key];
  }
  if (Object.keys(o).length) db.overrides[id] = o;
  else delete db.overrides[id];
  recordFieldOrigins(
    id,
    o,
    Object.keys(db.fieldOrigins[id] || {}).filter((key) => !Object.hasOwn(o, key)),
    'manual',
  );
  t.metadataRevision = (t.metadataRevision || 0) + 1;
  touch(id);
  touchEdits(id);
  changed();
  return true;
}

/* ---------- cadenza:// — covers, thumbnails, audio and a song's MV ---------- */
const mediaRevision = (t) =>
  t.sourceStamp || (Number.isFinite(t.mtime) && Number.isFinite(t.size) ? `${t.size}:${t.mtime}` : '');
const MIME = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.aif': 'audio/aiff',
  '.aiff': 'audio/aiff',
  '.aifc': 'audio/aiff',
  '.dsf': 'audio/x-dsf',
  '.dff': 'audio/x-dff',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
};
const MODEL_FILES = new Set(['beat_this-wgsl.bin', 'htdemucs-wgsl.bin']);
const workshopFiles = new Map();
const modelDir = () =>
  app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(__dirname, '..', 'models');
function registerProtocol() {
  protocol.handle('cadenza', async (req) => {
    try {
      const u = new URL(req.url),
        [kind, raw] = [u.hostname, decodeURIComponent(u.pathname.slice(1))],
        key = raw.replace(/[^a-f0-9]/g, '');
      if (kind === 'remote') {
        const got = await remotePicture(u.searchParams.get('u'));
        return got
          ? new Response(got.data, { headers: { 'Content-Type': got.type, 'Access-Control-Allow-Origin': '*' } })
          : new Response(null, { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
      }
      if (kind === 'row') {
        const p = await rowThumb(key);
        if (p) return serveFile(p, req, 'image/jpeg');
      }
      if (kind === 'thumb' || kind === 'cover' || kind === 'row') {
        const p = kind === 'cover' ? path.join(P.covers(), key + '.img') : path.join(P.thumbs(), key + '.jpg');
        if (kind !== 'cover' && !fs.existsSync(p))
          return serveFile(path.join(P.covers(), key + '.img'), req, 'image/jpeg');
        return serveFile(p, req, kind === 'cover' ? 'image/*' : 'image/jpeg');
      }
      if (kind === 'analysis-pcm') {
        const t = raw === key && activeTrack(key);
        if (
          !t ||
          t.protected ||
          !readingKey(t) ||
          u.searchParams.get('rev') !== t.sourceStamp ||
          !(await currentSource(t)) ||
          activeTrack(key) !== t
        )
          return new Response(null, { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
        return analysisPcm(t.path, req, scanCounters);
      }
      if (kind === 'pcm') {
        const t = key && raw === key && activeTrack(key);
        const denied = new Response(null, { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
        if (!t || t.protected || u.searchParams.get('rev') !== mediaRevision(t)) return denied;
        // the same snapshot checks as a media response: the decoder must read the file the page asked for
        const st = await fsp.stat(t.path).catch(() => null);
        const same = t.origin?.fetch
          ? sameSource(t, st)
          : st?.isFile() &&
            st.size === t.size &&
            st.mtimeMs === t.mtime &&
            !(t.sourceStamp && identity.revision(st) !== t.sourceStamp);
        if (!same || activeTrack(key) !== t)
          return new Response(null, { status: 409, headers: { 'Access-Control-Allow-Origin': '*' } });
        return playbackPcm(t.path, req, Number(u.searchParams.get('at') || 0));
      }
      if (kind === 'media') {
        const t = key && raw === key && activeTrack(key);
        if (!t || t.protected) return new Response(null, { status: 404 });
        const revision = u.searchParams.get('rev');
        if (revision && revision !== mediaRevision(t)) {
          return new Response(null, { status: 409, headers: { 'Access-Control-Allow-Origin': '*' } });
        }
        let expected = { size: t.size, mtime: t.mtime, sourceStamp: t.sourceStamp };
        // (an online song's file is checked by its own stamp; one still arriving is not served whole — its missing
        // pieces are zeros — and plays through the native decoder, which waits for them)
        if (t.origin?.fetch) {
          if (t.arriving || !(await currentSource(t)))
            return new Response(null, { status: 409, headers: { 'Access-Control-Allow-Origin': '*' } });
          expected = { size: t.size, mtime: t.mtime, sourceStamp: t.fileStamp };
        }
        if (alac(t.codec)) return await serveAlac(t.path, req, expected);
        return await serveFile(
          t.path,
          req,
          MIME[path.extname(t.path).toLowerCase()] || 'application/octet-stream',
          expected,
        );
      }
      if (kind === 'workshop-audio') {
        const input = key && raw === key && workshopFiles.get(key);
        if (!input || input.expires < Date.now()) {
          workshopFiles.delete(key);
          return new Response(null, { status: 404 });
        }
        return input.alac
          ? await serveAlac(input.path, req, input)
          : await serveFile(input.path, req, input.type, input);
      }
      // the neural rhythm engine's weights (shipped as resources/models; in a checkout, models/ from scripts/models.mjs):
      // only the files the engine names, nothing else on disk
      if (kind === 'model') {
        const f = path.basename(raw);
        if (!MODEL_FILES.has(f)) return new Response('', { status: 404 });
        const p = path.join(modelDir(), f);
        if (!fs.existsSync(p)) return new Response('', { status: 404 });
        return serveFile(p, req, 'application/octet-stream');
      }
      if (kind === 'mv') {
        const s = await getSong(key);
        if (!s || !s.mv || !s.mv.path || !fs.existsSync(s.mv.path)) return new Response('', { status: 404 });
        return serveFile(s.mv.path, req, MIME[path.extname(s.mv.path).toLowerCase()] || 'video/mp4');
      }
    } catch (e) {
      /* fall through */
    }
    return new Response('', { status: 404 });
  });
}

/* ---------- the page's requests ---------- */
function register(ipcMain, getWin, canEdit, fromMain) {
  send = (ch, data) => {
    const w = getWin();
    if (w && !w.isDestroyed()) w.webContents.send(ch, data);
  };
  ipcMain.handle('lib:get', () => view());
  ipcMain.handle('lib:openWorkshopAudio', async (event) => {
    const win = getWin();
    if (!win || win.webContents !== event.sender) return null;
    const extensions = [...PLAYABLE].map((ext) => ext.slice(1));
    const answer = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions }],
    });
    const file = answer.filePaths[0];
    if (answer.canceled || !file) return null;
    const ext = path.extname(file).toLowerCase();
    if (!PLAYABLE.has(ext)) return null;
    const st = await fsp.stat(file);
    if (!st.isFile()) return null;
    const info = mp4Audio(file) ? await readTags(file).catch(() => null) : null;
    const id = crypto.randomBytes(16).toString('hex');
    workshopFiles.clear();
    workshopFiles.set(id, {
      path: file,
      size: st.size,
      mtime: st.mtimeMs,
      expires: Date.now() + 300000,
      alac: alac(info?.codec),
      type: MIME[ext] || 'application/octet-stream',
    });
    return { id, name: path.basename(file) };
  });
  ipcMain.handle('lib:closeWorkshopAudio', (event, id) => {
    if (getWin()?.webContents === event.sender) workshopFiles.delete(id);
  });
  ipcMain.handle('lib:addFolder', async () => {
    const r = await dialog.showOpenDialog(getWin(), { properties: ['openDirectory', 'multiSelections'] });
    if (r.canceled) return view();
    for (const d of r.filePaths) if (!db.folders.includes(d)) db.folders.push(d);
    touchList('folders');
    changed();
    watchAll();
    scan();
    return view();
  });
  ipcMain.handle('lib:removeFolder', async (_e, d) => {
    db.folders = db.folders.filter((x) => x !== d);
    touchList('folders');
    watchAll();
    await scan();
    return view();
  });
  ipcMain.handle('lib:rescan', () => {
    scan(true);
    return true;
  });
  // the background tasks' failed items, tried again: songs whose identity could not be worked out (a scan that retries
  // them) and songs whose rhythm or loudness could not be read (their failure forgotten, the analysis woken)
  ipcMain.handle('lib:retryFailed', () => {
    for (const t of Object.values(db.tracks)) {
      if (!t.failed && !t.loudFailed) continue;
      for (const key of [
        'failed',
        'failWhy',
        'failTransient',
        'failedAt',
        'analysisFailureVersion',
        'analysisFailureGeneration',
        'loudFailed',
      ])
        delete t[key];
      touch(t.id);
    }
    changed(true);
    analysisProgress();
    void scan(true);
    return true;
  });
  ipcMain.handle('lib:favorite', (_e, id, on) => {
    db.favorites = db.favorites.filter((x) => x !== id);
    if (on && isSong(id)) {
      db.favorites.unshift(id);
      online.pin([id]);
    }
    touchList('favorites');
    changed();
    return true;
  });
  // songs of the library's folders deleted, as the listener asked (a selection's 删除, confirmed in the page): their
  // files moved to the Recycle Bin — undone from there — and their folders scanned again, which lets them go. Online
  // songs are not files of the listener's: never here. How many went (one in use stays, and is not counted).
  ipcMain.handle('lib:trash', async (_e, ids) => {
    if (!Array.isArray(ids)) return 0;
    const scopes = new Set();
    let n = 0;
    for (const id of ids) {
      const t = typeof id === 'string' ? db.tracks[id] : null;
      if (!t || t.origin || t.detached || !t.path) continue;
      try {
        await shell.trashItem(t.path);
        scopes.add(path.dirname(t.path));
        n++;
      } catch (error) {
        console.warn('[library trash]', error?.message || error);
      }
    }
    if (scopes.size) await scan(false, scopes);
    return n;
  });
  // an online song added to the library (listed with its own songs, its source still shown), or taken out of it again
  ipcMain.handle('lib:addToLibrary', (_e, id, on) => {
    const t = db.tracks[id];
    if (typeof id !== 'string' || (t && !t.origin) || (!t && !online.has(id))) return false;
    db.added = db.added.filter((x) => x !== id);
    if (on) {
      db.added.push(id);
      online.pin([id]);
    }
    touchList('added');
    changed();
    return true;
  });
  ipcMain.handle('lib:playlist', async (_e, op, a, b) => {
    if (op === 'create') return addPlaylist(a, b || []);
    if (op === 'cover') return playlistCover(a, b === 'pick', getWin);
    const p = db.playlists.find((x) => x.id === a);
    if (!p) return false;
    if (op === 'rename') p.name = String(b || '').slice(0, 80) || p.name;
    else if (op === 'delete') db.playlists = db.playlists.filter((x) => x !== p);
    // (a followed playlist let go: it stays, as a playlist of the library's own)
    else if (op === 'unlink') delete p.link;
    else if (op === 'add') {
      for (const id of [].concat(b)) if (isSong(id) && !p.tracks.includes(storedEntry(p, id))) p.tracks.push(id);
      online.pin([].concat(b));
    } else if (op === 'remove') {
      const gone = new Set([].concat(b).map((id) => storedEntry(p, id)));
      p.tracks = p.tracks.filter((id) => !gone.has(id));
    } else if (op === 'order') {
      const current = new Set(p.tracks);
      const ordered = [...new Set([].concat(b).map((id) => storedEntry(p, id)))].filter((id) => current.has(id));
      const moved = new Set(ordered);
      p.tracks = [...ordered, ...p.tracks.filter((id) => !moved.has(id))];
    }
    touchList('playlists');
    changed();
    return true;
  });
  // the versions of one song (versions.cjs): which one plays (`version`), one told apart from the rest (`unpair`), or
  // songs the listener says are one (`merge`, `id` the songs)
  ipcMain.handle('lib:twin', (_e, id, op, value) => {
    if (op === 'merge') return Array.isArray(id) && mergeSongs(id.filter((x) => typeof x === 'string'));
    if (typeof id !== 'string') return false;
    const lead = versions.leadsOf(db.twins).get(id);
    if (!lead) return false;
    const twin = db.twins[lead];
    if (op === 'version') {
      const members = versions.membersOf(lead, twin);
      // ('online': the version paired with a library song, as 4.0.0-alpha.34 named it)
      const chosen = value === 'online' ? twin.online : value;
      if (!chosen || chosen === lead || !members.includes(chosen)) delete twin.version;
      else twin.version = chosen === twin.online ? 'online' : chosen;
      touchTwin(lead);
    } else if (op === 'unpair') unpair(id);
    else return false;
    changed();
    return true;
  });
  ipcMain.handle('lib:played', (_e, id) => {
    const t = activeTrack(id);
    if (t) {
      t.plays = (t.plays || 0) + 1;
      t.last = Date.now();
      touch(id);
      changed();
      autoFill?.first(id);
    }
  });
  // (what was looked up for songs, let go: these songs, or every one with the lyrics found too — kept as let go, so
  // nothing is filled again until a song's own tags change)
  ipcMain.handle('lib:clearFilled', async (event, ids) => {
    if (event.sender !== getWin()?.webContents) return false;
    const all = !Array.isArray(ids);
    for (const id of all ? Object.keys(db.filled) : ids.filter((id) => typeof id === 'string')) {
      const record = db.filled[id];
      if (!record?.found) continue;
      db.filled[id] = { key: record.key, at: Date.now(), found: false, cleared: true };
      store.mark('filled', id);
      toPage.tracks.add(id);
    }
    if (all)
      for (const id of await autoFound.clearAll()) {
        const track = activeTrack(id);
        if (!track) continue;
        track.lyricsRevision = (track.lyricsRevision || 0) + 1;
        touch(id);
        send('lib:lyricsFound', { id });
      }
    changed();
    return true;
  });
  ipcMain.handle('lib:analysis', (_e, id, version) => getAnalysis(id, version));
  ipcMain.handle('lib:analysisToken', (_e, id) => analysisToken(id));
  ipcMain.handle('lib:saveAnalysis', (_e, id, a, token) => saveAnalysis(id, a, token));
  ipcMain.handle('lib:saveLoudness', (_e, id, l, token) => saveLoudness(id, l, token));
  ipcMain.handle('lib:analysisFailed', (_e, id, why, token) => analysisFailed(id, why, token));
  ipcMain.handle('lib:reanalyze', (_e, ids) =>
    reanalyze(ids === 'all' ? Object.keys(db.tracks) : Array.isArray(ids) ? ids : []),
  );
  ipcMain.handle('lib:verified', async (_e, id, version, token) => {
    const t = activeTrack(id);
    if (!matchesToken(id, token) || !(await currentSource(t)) || !matchesToken(id, token)) return;
    const row = rhythmSummary(t);
    if (row?.version === version) {
      row.checked = true;
      touchContent(t.audioContentId);
      save();
    }
  });
  ipcMain.handle('lib:unverified', (_e, version, inspectQuality) =>
    Object.values(db.tracks)
      .filter((t) => {
        const row = !t.detached && rhythmSummary(t);
        return (
          row &&
          row.version === version &&
          (!row.checked || (inspectQuality === true && version >= 4 && row.quality == null))
        );
      })
      .map((t) => t.id),
  );
  ipcMain.handle('lib:clearCaches', () => {
    cacheEpoch++;
    send('lib:analysisInvalidated', null);
    closeAnalysis();
    trackEpoch.clear();
    return serialize(async () => {
      await clearDir(P.analysis());
      await clearDir(path.join(root(), 'rhythm'));
      await clearDir(P.thumbs());
      db.derived = {};
      for (const t of Object.values(db.tracks)) {
        delete t.failed;
        delete t.analysisFailureVersion;
        delete t.analysisFailureGeneration;
        delete t.failWhy;
        delete t.loudFailed;
      }
      touchWhole();
      changed();
      analysisProgress();
      send('lib:wake');
      return true;
    });
  });
  ipcMain.handle('lib:taskDetails', () => taskDetails());
  ipcMain.handle('lib:nextAnalysis', (_e, version, omit, capability) => nextJob(version, omit, capability));
  ipcMain.handle('lib:prioritize', (_e, ids) => {
    priority = [].concat(ids, priority).slice(0, 50);
    send('lib:wake');
  });
  ipcMain.handle('lib:drumsFor', (_e, id) => {
    const next = typeof id === 'string' && activeTrack(id) ? id : null;
    if (next === drumsFor) return;
    drumsFor = next;
    drumsTried = false;
    if (next) send('lib:wake');
  });
  ipcMain.handle('lib:song', async (_e, id) => {
    const s = activeTrack(id) && (await getSong(id));
    if (s && s.mv) s.mv = { name: s.mv.name, offset: s.mv.offset || 0 };
    return s;
  });
  ipcMain.handle('lib:setSong', (event, id, d) => canEdit(event) && setSong(id, d));
  ipcMain.handle('lib:lyrics', (_e, id) => readLyrics(id));
  ipcMain.handle('lib:lyricSources', (_e, id) => lyricSources(id));
  ipcMain.handle('lib:selectLyrics', (_e, id, source) => selectLyrics(id, source));
  ipcMain.handle('lib:lyricTracks', (_e, id, source, tracks) => setLyricTracks(id, source, tracks));
  ipcMain.handle('lib:useFoundLyrics', (_e, id, item) => useFoundLyrics(id, item));
  // (lyrics kept in Cadenza change no music file: written from the window without edit mode — keptSource)
  ipcMain.handle('lib:mutateLyrics', (event, id, request) => {
    const track = activeTrack(id);
    return canEdit(event) || (fromMain(event) && track && keptSource(track, request?.source))
      ? mutateLyrics(id, request)
      : { ok: false, why: 'editing-disabled' };
  });
  ipcMain.handle('lib:exportLyrics', async (event, id, text) => {
    if (!canEdit(event) || typeof text !== 'string' || Buffer.byteLength(text) > 8 * 1024 * 1024) return false;
    const native = documentFormat(text);
    const format = native === 'lrc' && !/\[\d+:\d+/.test(text) ? 'txt' : native;
    const track = activeTrack(id);
    if (!track) return false;
    // (named for the song, not "lyrics": 4.0.0 phase 7)
    const result = await dialog.showSaveDialog(getWin(), {
      defaultPath: homeName([track.artist, track.title].filter(Boolean).join(' - '), '.' + format),
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (
      result.canceled ||
      !result.filePath ||
      !canEdit(event) ||
      path.extname(result.filePath).toLowerCase() !== '.' + format
    )
      return false;
    if (activeTrack(id) !== track) return false;
    const file = result.filePath;
    const sidecarPath = track.path.slice(0, -path.extname(track.path).length) + '.' + format;
    if (!path.relative(sidecarPath, file)) return false;
    const expected = await fsp.lstat(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (expected && !expected.isFile()) return false;
    await writeLyricSidecar(file, format === 'krc' ? encodeKrc(text) : text, expected);
    // an online song's lyrics have no place in its file: the copy kept is made its own lyrics too, and the ones it
    // plays (4.0.0 phase 7: a copy saved was of no use to the song)
    if (track.origin && format !== 'txt') {
      const source = 'sidecar:' + format,
        field = (await lyricSources(id))?.fields.find((item) => item.id === source);
      if (field?.text !== text && !(await mutateLyrics(id, { source, revision: field?.revision, text })).ok)
        return true;
      return (await selectLyrics(id, source)) ? 'bound' : true;
    }
    return true;
  });
  ipcMain.handle('lib:writeLyrics', (event, id, text, target) =>
    canEdit(event)
      ? writeLyrics(id, text, target === 'tag' || target === 'ttml' ? target : 'lrc')
      : { ok: false, why: 'editing-disabled' },
  );
  const lyricSearch = require('./lyric-service.cjs').lyricService((...args) => fetch(...args));
  // (an isolated profile — the tests' — asks no service by itself, unless a test hands it the answers to give:
  // CADENZA_TEST_AUTO_LYRICS, a JSON file of candidates as lyric-service.cjs returns them, by title)
  const testAnswers = process.env.CADENZA_TEST_AUTO_LYRICS,
    isolated = !!process.env.CADENZA_USER_DATA;
  autoFound = require('./auto-lyrics.cjs').autoLyrics({
    root: P.autoLyrics,
    search: testAnswers
      ? async (q) => JSON.parse(await fsp.readFile(testAnswers, 'utf8'))[q.title] || []
      : (q) => lyricSearch(q),
    enabled: () => preferences.autoFill !== false && (!isolated || !!testAnswers),
    onFound: (id) => {
      // (a new revision: a lyrics panel open on the song reads its sources again, as after any other change)
      const track = activeTrack(id);
      if (track) {
        track.lyricsRevision = (track.lyricsRevision || 0) + 1;
        touch(id);
        changed();
      }
      send('lib:lyricsFound', { id });
    },
  });
  // (what library songs miss, looked up the same way: an isolated profile asks no service unless a test hands it the
  // answers, CADENZA_TEST_AUTO_TAGS — a JSON file of fills by title, a `picture` as base64)
  const testTags = process.env.CADENZA_TEST_AUTO_TAGS;
  const tagLookup = testTags
    ? async (q) => {
        const found = JSON.parse(await fsp.readFile(testTags, 'utf8'))[q.title];
        return found ? { ...found, picture: found.picture ? Buffer.from(found.picture, 'base64') : null } : null;
      }
    : require('./tag-service.cjs').tagService((...args) => fetch(...args));
  autoFill = require('./auto-tags.cjs').autoTags({
    lookup: tagLookup,
    enabled: () => preferences.autoFill !== false && (!isolated || !!testTags),
    song: fillQuery,
    record: (id) => db.filled[id] || null,
    keep: keepFill,
  });
  let lyricRequest;
  ipcMain.handle('lib:cancelLyricSearch', (event) => {
    if (event.sender === getWin()?.webContents && event.senderFrame === event.sender.mainFrame) lyricRequest?.abort();
  });
  ipcMain.handle('lib:searchLyrics', async (event, q) => {
    if (event.sender !== getWin()?.webContents || event.senderFrame !== event.sender.mainFrame) return [];
    lyricRequest?.abort();
    const request = new AbortController();
    lyricRequest = request;
    try {
      return await lyricSearch(q, request.signal);
    } finally {
      if (lyricRequest === request) lyricRequest = undefined;
    }
  });
  ipcMain.handle('lib:clearMeta', (event, id, part) => canEdit(event) && resetMeta(id, part));
  ipcMain.handle('lib:instrumental', (event, id, on) => canEdit(event) && setInstrumental(id, !!on));
  ipcMain.handle('lib:editMeta', (event, id, f) => canEdit(event) && editMeta(id, f));
  ipcMain.handle('lib:setCover', (event, id, how) => canEdit(event) && setCover(id, how, getWin, () => canEdit(event)));
  ipcMain.handle('lib:bindMv', async (event, id) => {
    if (!canEdit(event) || !activeTrack(id)) return null;
    const r = await dialog.showOpenDialog(getWin(), {
      properties: ['openFile'],
      filters: [{ name: 'Video', extensions: ['mp4', 'm4v', 'webm', 'mov', 'mkv'] }],
    });
    if (r.canceled || !r.filePaths[0] || !canEdit(event)) return null;
    const s = (await getSong(id)) || {};
    s.mv = { path: r.filePaths[0], name: path.basename(r.filePaths[0]), offset: s.mv?.offset || 0 };
    await setSong(id, s, true);
    return { name: s.mv.name, offset: s.mv.offset };
  });
  // (reading a file the listener picks into a draft changes nothing: from the window, edit mode or not — a draft kept in
  // Cadenza is edited without it)
  ipcMain.handle('lib:importLyricsFile', async (event) => {
    if (!canEdit(event) && !fromMain(event)) return null;
    const r = await dialog.showOpenDialog(getWin(), {
      properties: ['openFile'],
      filters: [{ name: 'Lyrics', extensions: ['lrc', 'ttml', 'yrc', 'krc', 'txt'] }],
    });
    if (r.canceled || !r.filePaths[0] || !canEdit(event) || (await fsp.stat(r.filePaths[0])).size > 8 * 1024 * 1024)
      return null;
    return decodeLyricFile(await fsp.readFile(r.filePaths[0]));
  });
}

/** What a library song is asked by when it misses something (auto-tags.cjs), or null: not one to ask about. */
function fillQuery(id) {
  const t = activeTrack(id);
  if (!t || t.origin || t.protected) return null;
  const o = db.overrides[id] || {};
  const title = ownValue(t, o, 'title'),
    artist = ownValue(t, o, 'artist');
  if (!title || !artist || !t.duration) return null;
  const want = { cover: !o.coverKey && !t.coverKey };
  for (const name of require('./auto-tags.cjs').FIELDS) want[name] = !hasValue(ownValue(t, o, name));
  if (!Object.values(want).some(Boolean)) return null;
  return { title, artist, album: ownValue(t, o, 'album') || '', duration: t.duration, want };
}
/** Keep what was looked up for a song (its picture stored as covers are). */
async function keepFill(id, record, picture) {
  const coverKey = picture ? await storeCover(picture).catch(() => null) : null;
  if (!activeTrack(id)) return;
  db.filled[id] = coverKey ? { ...record, coverKey } : record;
  store.mark('filled', id);
  toPage.tracks.add(id);
  changed();
}
/** Every library song, to have what it misses looked up in the background. */
const fillLibrary = () =>
  autoFill?.queue(
    Object.values(db.tracks)
      .filter((t) => !t.origin && !t.detached && !t.protected)
      .map((t) => t.id),
  );

async function start(ipcMain, getWin, settings, canEdit, fromMain) {
  preferences = settings;
  await load();
  wakeForRetry();
  registerProtocol();
  register(ipcMain, getWin, canEdit, fromMain);
  watchAll();
  // (the songs held grouped once at start, the online catalogue read by then: then after each change)
  groupSoon();
  setTimeout(() => {
    const work = settings.scanOnLaunch !== false && db.folders.length ? scan() : indexExisting();
    void work.then(fillLibrary).catch((error) => console.error('[library index]', error));
  }, 600);
}
// the file behind a playable track (for the Hi-Fi output, which reads files itself); never a protected one
const pathOf = async (id) => {
  const t = activeTrack(id);
  if (!t || t.protected) return null;
  if (t.sourceStamp && (!(await currentSource(t)) || activeTrack(id) !== t)) return null;
  return t.path;
};
/* ---------- songs kept from online sources (electron/online.cjs fetches them into its cache) ---------- */
/** Whether the song with this id is kept and its file is still the one taken in: it plays without asking again. */
async function onlineKept(id) {
  const t = activeTrack(id);
  return !!t?.origin && !!(await currentSource(t)) && activeTrack(id) === t;
}
/** the online sources' catalogue of songs (electron/online.cjs): songs listed, favourited or in a playlist before they
 *  are fetched belong to it; main.cjs hands it over */
let online = { has: () => false, pin: () => {}, entriesOf: () => ({}) };
const useOnline = (catalogue) => (online = catalogue);
/** a song the listener's lists may hold: one of the library's, or an online song (kept, or known to its catalogue) */
const isSong = (id) => typeof id === 'string' && (!!db.tracks[id] || online.has(id));
/** the songs the listener's lists hold (the online catalogue keeps what these need), and the twins of library songs */
const listedIds = () =>
  new Set([
    ...db.favorites,
    ...db.added,
    ...db.playlists.flatMap((p) => p.tracks),
    ...Object.values(db.twins).flatMap((t) => [...(t.online ? [t.online] : []), ...(t.others || [])]),
  ]);

/* ---------- a song of the library and the same recording on a source (its twin), and followed playlists ---------- */
// A source's song matched to a song of the library stands for it: a followed playlist holds the library's song, which
// plays its own file unless the listener chose the source's (`version`), or its file is gone (player.ts). Its lyrics,
// lyric style, favourite and rhythm stay the library song's. The listener may tell them apart; they are not matched
// again (`apart`). db.twins: { [library song]: { online?, version?: 'online', apart?: [source songs] } }
/** Which songs of the library these songs of a source are (online id to library id): playlist-sync.cjs pairUp. */
function matchLocal(songs) {
  const own = [];
  for (const t of Object.values(db.tracks)) {
    if (t.origin || t.detached) continue;
    const v = trackView(t);
    own.push({ id: t.id, title: v.title, artist: v.artist, duration: v.duration });
  }
  return pairUp(songs, own, db.twins, (id) => !!activeTrack(id));
}
/** pairs from matchLocal, kept (their source songs pinned to the catalogue: one may play in place of its twin) */
function pairTwins(pairs) {
  const made = [];
  for (const [song, local] of pairs) {
    const twin = db.twins[local] || {};
    if (twin.online) continue;
    db.twins[local] = { ...twin, online: song };
    touchTwin(local);
    made.push(song);
  }
  if (made.length) online.pin(made);
}
/**
 * A song told apart from the rest of its group (versions.cjs): it leaves the group, and is not taken for any of them
 * again (`apart`, kept on it and on the group's lead). A library song's twin from a followed playlist leaving it: the
 * playlists that held the library song for it hold the twin again.
 */
function unpair(id) {
  const lead = versions.leadsOf(db.twins).get(id);
  if (!lead) return;
  const twin = db.twins[lead];
  const members = versions.membersOf(lead, twin);
  if (twin.online && (id === lead || id === twin.online))
    for (const p of db.playlists)
      if (p.link?.base.includes(twin.online) && p.tracks.includes(lead)) {
        p.tracks = p.tracks.map((x) => (x === lead ? twin.online : x));
        online.pin([twin.online]);
        touchList('playlists');
      }
  const rest = members.filter((m) => m !== id);
  const apartOf = (key, more) => [
    ...new Set([...((Object.hasOwn(db.twins, key) && db.twins[key].apart) || []), ...more]),
  ];
  // (the rest stay one song: led by the library's song, else the first of them)
  const next = rest.find(isLibrarySong) ?? rest[0];
  const version = twin.version === 'online' ? twin.online : twin.version;
  const leadApart = apartOf(lead, id === lead ? [] : [id]);
  const ownApart = apartOf(id, rest);
  delete db.twins[lead];
  touchTwin(lead);
  db.twins[id] = { apart: ownApart };
  touchTwin(id);
  if (rest.length > 1) setGroup(next, rest, rest.includes(version) ? version : undefined, id === lead ? [] : leadApart);
  else if (next !== id && id !== lead) {
    db.twins[next] = { apart: leadApart };
    touchTwin(next);
  }
}
/** whether a song is one of the library's own files (not one kept from a source) */
const isLibrarySong = (id) => !!db.tracks[id] && !db.tracks[id].origin;
/** where a song is: the library ('local'), or the source an online song is from (null: not known here) */
function placeOf(id) {
  const t = db.tracks[id];
  if (t) return t.origin ? t.origin.source : 'local';
  return online.entriesOf([id])[id]?.source ?? null;
}
/**
 * Make `members` one song led by `lead` (the library's song pairs with the first online one as `online`, as a followed
 * playlist would; every further one is in `others`). `version`: the one chosen to play; `apart` the lead's.
 */
function setGroup(lead, members, version, apart = []) {
  const rest = members.filter((m) => m !== lead);
  const was = Object.hasOwn(db.twins, lead) ? db.twins[lead] : {};
  const local = isLibrarySong(lead);
  const paired = local ? (rest.includes(was.online) ? was.online : rest[0]) : undefined;
  const others = rest.filter((m) => m !== paired);
  const told = [...new Set([...(was.apart || []), ...apart])].filter((m) => !members.includes(m));
  const entry = {};
  if (paired) entry.online = paired;
  if (others.length) entry.others = others;
  if (version && version !== lead && members.includes(version)) entry.version = version === paired ? 'online' : version;
  if (told.length) entry.apart = told;
  db.twins[lead] = entry;
  touchTwin(lead);
  online.pin(rest);
}
/**
 * Groups from versions.cjs groupUp kept: each led by its library song, else by a lead it had, else its first. Groups
 * that became one give way to it (what they were told apart from, and the version chosen first, stay).
 */
function applyGroups(groups) {
  const leads = versions.leadsOf(db.twins);
  for (const members of groups) {
    const had = [...new Set(members.map((m) => leads.get(m)).filter(Boolean))];
    const lead = members.find(isLibrarySong) ?? had[0] ?? members[0];
    let version;
    const apart = [];
    for (const old of had) {
      const was = db.twins[old];
      version ??= was.version === 'online' ? was.online : was.version;
      apart.push(...(was.apart || []));
      if (old !== lead) {
        delete db.twins[old];
        touchTwin(old);
      }
    }
    setGroup(lead, members, version, apart);
  }
}
/** Songs the listener says are one: each from a different place; groups they are in become one. False when not. */
function mergeSongs(ids) {
  const leads = versions.leadsOf(db.twins);
  const members = new Set();
  for (const id of ids) {
    const lead = leads.get(id);
    for (const m of lead ? versions.membersOf(lead, db.twins[lead]) : [id]) members.add(m);
  }
  const all = [...members];
  const places = all.map(placeOf);
  if (all.length < 2 || places.includes(null) || new Set(places).size !== places.length) return false;
  // (what they were told apart from among themselves is forgotten: the listener says otherwise now)
  for (const id of all)
    if (Object.hasOwn(db.twins, id) && db.twins[id].apart) {
      const apart = db.twins[id].apart.filter((m) => !members.has(m));
      if (apart.length) db.twins[id].apart = apart;
      else delete db.twins[id].apart;
      if (!Object.keys(db.twins[id]).length) delete db.twins[id];
      touchTwin(id);
    }
  applyGroups([all]);
  changed();
  return true;
}

/** how long the songs held wait to be grouped after the library or a list changed (ms) */
const GROUP_DELAY = 4000;
let groupTm = 0;
let groupedAs = '';
/** The songs held grouped again a moment after a change (none while a scan runs: once it ends). */
function groupSoon() {
  if (groupTm) return;
  groupTm = setTimeout(() => {
    groupTm = 0;
    if (scanning) return groupSoon();
    void Promise.resolve(online.whenRead?.())
      .then(groupHeld)
      .catch((error) => console.error('[library versions]', error));
  }, GROUP_DELAY);
}
/**
 * The same song in several places, among the songs the listener holds (versions.cjs groupUp): the library's songs and
 * the online songs its lists hold, kept or not. Songs found by a search are never grouped. Run again only when what is
 * held changed in number (an edit of a name waits for the next change).
 */
function groupHeld() {
  const entries = online.entriesOf([...listedIds()].filter((id) => !db.tracks[id]));
  const held = () => `${Object.keys(db.tracks).length}:${Object.keys(entries).length}:${Object.keys(db.twins).length}`;
  if (held() === groupedAs) return;
  const songs = [];
  for (const t of Object.values(db.tracks)) {
    if (t.detached) continue;
    songs.push({ id: t.id, place: t.origin ? t.origin.source : 'local', ...nameOf(trackView(t)) });
  }
  for (const [id, e] of Object.entries(entries)) {
    const own = Object.hasOwn(db.overrides, id) ? db.overrides[id] : {};
    songs.push({ id, place: e.source, ...nameOf({ ...e.meta, ...own }) });
  }
  const groups = versions.groupUp(songs, db.twins);
  if (groups.length) {
    applyGroups(groups);
    changed();
  }
  groupedAs = held();
}
const nameOf = (v) => ({ title: v.title, artist: v.artist, duration: Number(v.duration) || 0 });
function touchTwin(id) {
  store.mark('twins', id);
  toPage.lists.add('twins');
}
/** the versions as the page sees them: { [lead]: { online?, others?, version? } }, only the groups */
function twinsView() {
  const out = {};
  for (const [id, t] of Object.entries(db.twins)) {
    if (!versions.isGroup(t)) continue;
    const v = {};
    if (t.online) v.online = t.online;
    if (t.others?.length) v.others = t.others;
    if (t.version) v.version = t.version;
    out[id] = v;
  }
  return out;
}
/** the source's song an entry of a playlist stands for (itself, unless it is a library song with a twin) */
const keyOf = (id) => (Object.hasOwn(db.twins, id) && db.twins[id].online) || id;
/** an entry as the page sees it: a library song no longer here shows as its twin, when it has one */
function shownEntry(id) {
  const t = db.tracks[id];
  const twin = Object.hasOwn(db.twins, id) ? db.twins[id].online : null;
  return twin && (!t || t.detached) ? twin : id;
}
/** the entry the page means by `id` in this playlist (it may name a twin shown in place of its library song) */
const storedEntry = (p, id) => (p.tracks.includes(id) ? id : (p.tracks.find((x) => shownEntry(x) === id) ?? id));
/** a playlist as the page sees it: a followed one says from where and when it was last synced, not what it listed */
function playlistView({ link, ...p }) {
  return {
    ...p,
    tracks: p.tracks.map(shownEntry),
    ...(link ? { link: { source: link.source, list: link.list, at: link.at } } : {}),
  };
}
/* ---------- the listener's lists on their other devices (a backup, the devices synced: device-sync.cjs) ---------- */
// A library song's id is this device's own (made when its file was first found), so a list names it by what another
// device can find it by: its audio's content id, and its names and length when the content was not read there. An
// online song's id is the same on every device (online.cjs songKey); what it is comes along for the catalogue.
const nameKey = (title, artist) =>
  `${String(title || '')
    .trim()
    .toLowerCase()}\0${String(artist || '')
    .trim()
    .toLowerCase()}`;
/** a list's entry as another device can find it (an online song with what it is, for that device's catalogue) */
function portableRef(id) {
  const t = db.tracks[id];
  if (!t || t.origin) {
    const e = online.entriesOf?.([id])?.[id];
    return e ? { o: id, e } : { o: id };
  }
  const v = trackView(t);
  return { c: t.audioContentId || null, t: v.title || '', a: v.artist || '', d: v.duration || 0 };
}
/** The same song by the same key on every device: its online id, its content, or its names. */
function refKey(ref) {
  if (typeof ref?.o === 'string') return 'o:' + ref.o;
  if (ref?.c) return 'c:' + ref.c;
  return 'n:' + nameKey(ref?.t, ref?.a);
}
/** Which song of this device a ref names (null: none here). Online songs are taken into the catalogue as they come. */
function refResolver() {
  const byContent = new Map(),
    byName = new Map();
  for (const t of Object.values(db.tracks)) {
    if (t.origin || t.detached) continue;
    if (t.audioContentId) byContent.set(t.audioContentId, t.id);
    const v = trackView(t);
    const k = nameKey(v.title, v.artist);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push({ id: t.id, d: v.duration || 0 });
  }
  return (ref) => {
    if (!ref || typeof ref !== 'object') return null;
    if (typeof ref.o === 'string') return isSong(ref.o) ? ref.o : null;
    const id = (ref.c && byContent.get(ref.c)) || null;
    if (id) return id;
    // (the same names, and a length within two seconds: another encoding of the same recording)
    const near = (byName.get(nameKey(ref.t, ref.a)) || []).find((x) => !ref.d || !x.d || Math.abs(x.d - ref.d) <= 2);
    return near?.id || null;
  };
}
/** the online songs among refs taken into the catalogue, so a list here may hold them */
async function adoptRefs(refs) {
  const entries = {};
  for (const r of refs) if (typeof r?.o === 'string' && r.e) entries[r.o] = r.e;
  if (Object.keys(entries).length) await online.adopt?.(entries);
}
const cleanLink = (link) =>
  link && typeof link.source === 'string' && typeof link.list === 'string' && Array.isArray(link.base)
    ? {
        source: link.source,
        list: link.list,
        at: Number(link.at) || 0,
        base: link.base.filter((x) => typeof x === 'string'),
      }
    : null;
/** The favourites, the online songs added to the library and the playlists (followed ones with their link), as another
 *  device takes them. */
function portable() {
  return {
    favorites: db.favorites.map(portableRef),
    added: db.added.map(portableRef),
    playlists: db.playlists.map((p) => ({
      name: p.name,
      created: p.created,
      tracks: p.tracks.map(portableRef),
      ...(p.link ? { link: { ...p.link, base: p.link.base.slice() } } : {}),
    })),
  };
}
/** A backup's lists taken in, merged with this one's: songs found here by their content or, failing that, by their
 *  names and length; online songs as they are. Nothing of this device's is removed. Answers what was taken. */
async function adoptPortable(data) {
  if (!data || typeof data !== 'object') return { lists: 0, songs: 0, missing: 0 };
  const lists_ = Array.isArray(data.playlists) ? data.playlists : [];
  const arr = (v) => (Array.isArray(v) ? v : []);
  await adoptRefs([...arr(data.favorites), ...arr(data.added), ...lists_.flatMap((p) => arr(p?.tracks))]);
  const resolve = refResolver();
  let songs = 0,
    missing = 0;
  const resolveAll = (list) =>
    arr(list)
      .map((ref) => {
        const id = resolve(ref);
        if (id) songs++;
        else missing++;
        return id;
      })
      .filter(Boolean);
  const fresh = (have, ids) => ids.filter((id, i) => !have.includes(id) && ids.indexOf(id) === i);
  const newFavorites = fresh(db.favorites, resolveAll(data.favorites));
  if (newFavorites.length) {
    db.favorites.push(...newFavorites);
    touchList('favorites');
  }
  const newAdded = fresh(
    db.added,
    resolveAll(data.added).filter((id) => !db.tracks[id] || db.tracks[id].origin),
  );
  if (newAdded.length) {
    db.added.push(...newAdded);
    touchList('added');
  }
  online.pin([...newFavorites, ...newAdded]);
  let lists = 0;
  for (const p of lists_) {
    if (!p || typeof p.name !== 'string') continue;
    const tracks = resolveAll(p.tracks);
    const link = cleanLink(p.link);
    // (the same list here already — followed from the same source list, or made at the same moment under the same
    // name, an earlier backup's copy: its songs joined, nothing doubled)
    const same = db.playlists.find((x) =>
      link
        ? x.link?.source === link.source && x.link?.list === link.list
        : !x.link && x.name === p.name && x.created === p.created,
    );
    if (same) {
      const more = fresh(same.tracks, tracks);
      if (more.length) {
        same.tracks.push(...more);
        online.pin(more);
        touchList('playlists');
      }
      continue;
    }
    const id = addPlaylist(p.name, tracks, link);
    const made = db.playlists.find((x) => x.id === id);
    if (made && Number.isFinite(p.created)) made.created = p.created;
    lists++;
  }
  changed();
  return { lists, songs, missing };
}

// The lists as the devices synced see them (device-sync.cjs): each favourite and added song by its ref, each playlist
// by an id of its own that every device knows it by (`gid`, given here the first time it is synced).
/** The lists now: { favorites: [{ id, ref }], added: [{ id, ref }], playlists: [{ gid, name, created, link, ids }] }. */
function syncView() {
  let gave = false;
  for (const p of db.playlists)
    if (!p.gid) {
      p.gid = crypto.randomBytes(9).toString('base64url');
      gave = true;
    }
  if (gave) {
    touchList('playlists');
    save();
  }
  return {
    favorites: db.favorites.map((id) => ({ id, ref: portableRef(id) })),
    added: db.added.map((id) => ({ id, ref: portableRef(id) })),
    playlists: db.playlists.map((p) => ({
      gid: p.gid,
      name: p.name,
      created: p.created,
      link: p.link ? { ...p.link, base: p.link.base.slice() } : null,
      ids: p.tracks.slice(),
    })),
  };
}
/** Changes another device made, applied here: songs in or out of the favourites or the added, playlists put (by gid:
 *  made, renamed, their songs as given) or dropped. `refs` first: the online songs among them are catalogued. */
async function syncApply({ favorites = [], added = [], playlists = [] }, refs = []) {
  await adoptRefs(refs);
  let touched = false;
  for (const [id, on] of favorites) {
    const has = db.favorites.includes(id);
    if (on && !has && isSong(id)) {
      db.favorites.unshift(id);
      online.pin([id]);
    } else if (!on && has) db.favorites = db.favorites.filter((x) => x !== id);
    else continue;
    touchList('favorites');
    touched = true;
  }
  for (const [id, on] of added) {
    const has = db.added.includes(id);
    if (on && !has && isSong(id) && (!db.tracks[id] || db.tracks[id].origin)) {
      db.added.push(id);
      online.pin([id]);
    } else if (!on && has) db.added = db.added.filter((x) => x !== id);
    else continue;
    touchList('added');
    touched = true;
  }
  for (const [gid, v] of playlists) {
    const p = db.playlists.find((x) => x.gid === gid);
    if (!v) {
      if (!p) continue;
      db.playlists = db.playlists.filter((x) => x !== p);
    } else {
      const ids = v.ids.filter((id, i) => isSong(id) && v.ids.indexOf(id) === i);
      const link = cleanLink(v.link);
      if (p) {
        p.name = String(v.name || '').slice(0, 80) || p.name;
        p.tracks = ids;
        if (link) p.link = link;
        else delete p.link;
      } else {
        const id = addPlaylist(v.name, ids, link);
        const made = db.playlists.find((x) => x.id === id);
        made.gid = gid;
        if (Number.isFinite(v.created)) made.created = v.created;
      }
      online.pin(ids);
    }
    touchList('playlists');
    touched = true;
  }
  if (touched) changed();
}
/** who hears that the listener's lists changed (device-sync.cjs) */
const listsHeard = new Set();
const onListsChanged = (f) => (listsHeard.add(f), () => listsHeard.delete(f));

/** A source's playlist taken into the library (playlist-sync.cjs): followed (`link`) or copied. Answers its id. */
function keepPlaylist({ name, tracks, twins, link }) {
  pairTwins(twins);
  return addPlaylist(name, tracks, link);
}
/** A new playlist of the library's own (or followed, with `link`). Answers its id. */
function addPlaylist(name, tracks, link) {
  // the id is its creation time, moved on past any taken one: two made in the same millisecond (a batch, a follow of
  // several lists) were one id, so deleting either took the other's place on the page
  let at = Date.now();
  while (db.playlists.some((x) => x.id === 'p' + at.toString(36))) at++;
  const p = {
    id: 'p' + at.toString(36),
    name: String(name || '').slice(0, 80) || 'Playlist',
    created: Date.now(),
    tracks: tracks.filter(isSong),
    ...(link ? { link } : {}),
  };
  online.pin(p.tracks);
  db.playlists.push(p);
  touchList('playlists');
  changed();
  return p.id;
}
/** a followed playlist's entries and link (copies), or null */
function linkedPlaylist(id) {
  const p = db.playlists.find((x) => x.id === id);
  return p?.link ? { tracks: p.tracks.slice(), link: { ...p.link, base: p.link.base.slice() } } : null;
}
/** A followed playlist synced: its entries after the merge, and what its source listed now. */
function syncedPlaylist(id, { tracks, base, twins, at }) {
  const p = db.playlists.find((x) => x.id === id);
  if (!p?.link) return false;
  pairTwins(twins);
  p.tracks = tracks.filter(isSong);
  p.link = { ...p.link, base, at };
  online.pin(p.tracks);
  touchList('playlists');
  changed();
  return true;
}
/** what a once-kept online song was (its source, its id there, the tier it came at, its names), even with its file gone */
function onlineOrigin(id) {
  const t = db.tracks[id];
  return t?.origin ? { ...t.origin, title: t.title, artist: t.artist, album: t.album, duration: t.duration } : null;
}
/** where a kept online song's file is (its platform lyrics are beside it); null for any other song */
function onlinePath(id) {
  const t = db.tracks[id];
  return t?.origin ? t.path : null;
}
/** whether a kept online song lacks a cover that shows (none, or what was stored is not a picture) */
async function needsCover(id) {
  const t = activeTrack(id);
  if (!t?.origin) return false;
  if (!t.coverKey) return true;
  const head = await fsp
    .open(path.join(P.covers(), t.coverKey + '.img'), 'r')
    .then(async (f) => {
      try {
        const b = Buffer.alloc(16);
        await f.read(b, 0, 16, 0);
        return b;
      } finally {
        await f.close();
      }
    })
    .catch(() => null);
  return !head || !isPicture(head);
}
/** A kept online song takes its source's picture as its cover, when its own does not show (online.cjs asks). */
async function onlineCover(id, data) {
  if (!(await needsCover(id))) return false;
  const key = await storeCover(data).catch(() => null);
  const t = activeTrack(id);
  if (!key || !t) return false;
  t.coverKey = key;
  delete t.picture;
  touch(id);
  changed();
  return true;
}
/** A kept online song as the page sees it (null when it is not kept, or its file changed). */
async function onlineView(id) {
  return (await onlineKept(id)) ? trackView(activeTrack(id)) : null;
}
/**
 * Take a fully fetched online song in, under the id its source gave it: from here on it is a song like any other (the
 * media and PCM responses, its identity and rhythm analysis, the Hi-Fi output, its lyrics from the files beside it),
 * listed apart from the library. The source's own title, artists and album stand over the file's tags (they are often
 * missing); `cover` is the picture's bytes when the file has none. Answers the song as the page sees it.
 */
async function adoptOnline({ id, file, origin, meta, cover, fetch, arriving = false }) {
  if (stopping || !/^[a-f0-9]{32}$/.test(id) || !origin?.source || !origin.song || !/^[a-f0-9]{16,64}$/.test(fetch))
    throw new Error('invalid');
  const st = await fsp.stat(file);
  if (!st.isFile()) throw new Error('invalid');
  // (a file still arriving has its tags there — online.cjs waits for them — and zeros where the rest will be)
  const tags = await readTags(file);
  const before = db.tracks[id];
  const track = {
    id,
    path: file,
    size: st.size,
    mtime: st.mtimeMs,
    fileKey: identity.fileKey(st),
    // (an online song's media are this fetch's, the same while it arrives and after: its file is checked by its own
    // stamp, taken once it is whole — sameSource)
    sourceStamp: 'fetch:' + fetch,
    ...(arriving ? { arriving: true } : { fileStamp: identity.revision(st) }),
    added: before?.added || Date.now(),
    plays: before?.plays || 0,
    last: before?.last || 0,
    metadataRevision: (before?.metadataRevision || 0) + 1,
    lyricsRevision: (before?.lyricsRevision || 0) + 1,
    protected: false,
    origin: {
      source: String(origin.source),
      song: String(origin.song),
      tier: String(origin.tier || ''),
      fetch,
      // (where its own lyrics live: named once, from its title, and kept through every new fetch)
      home: before?.origin?.home || homeName(meta?.title, path.extname(file)),
      // (the recording the listener's timing was made on, and whether a new fetch brought another one)
      ...(before?.origin?.content ? { content: before.origin.content } : {}),
      ...(before?.origin?.replaced ? { replaced: before.origin.replaced } : {}),
      // (kept out of the cache's clearing, as the listener asked)
      ...(before?.origin?.offline ? { offline: true } : {}),
    },
  };
  // (the source's picture first, as its names stand over the tags: the cover shown before the song was kept stays the
  // one shown after; the file's own picture only where the source has none)
  track.coverKey = (await storeCover(cover).catch(() => null)) || (await storeCover(tags.cover).catch(() => null));
  // (no picture yet — the source's is still on its way, online.cjs lays it in when it comes: its address meanwhile, the
  // picture the song was listed with, instead of no cover between the two — 4.1.0, the listener)
  if (!track.coverKey && /^https:\/\//.test(meta?.cover || '')) track.picture = String(meta.cover);
  else delete track.picture;
  delete tags.cover;
  Object.assign(track, tags);
  for (const k of ['title', 'artist', 'album']) if (meta?.[k]) track[k] = String(meta[k]);
  // (the length the source gives, while the file cannot tell its own yet)
  if (!(track.duration > 0) && meta?.duration > 0) track.duration = Number(meta.duration);
  await sidecars(track);
  if (activeIdentity?.track.id === id) activeIdentity.controller.abort();
  pending.delete(file);
  db.tracks[id] = track;
  touch(id);
  // (its identity is worked out once it is whole: onlineArrived)
  if (!arriving) {
    queueIdentity(track);
    runIdentityIndex();
  }
  changed(true);
  return trackView(track);
}
/**
 * An online song taken in while it arrived is whole now (online.cjs): its file stamped, its real length, its identity
 * worked out. A rhythm reading made while it arrived is kept under that identity (pendingReadings).
 */
async function onlineArrived(id, fetch, { duration = 0 } = {}) {
  const t = activeTrack(id);
  if (!t?.origin || t.origin.fetch !== fetch || !t.arriving) return false;
  const st = await fsp.stat(t.path).catch(() => null);
  if (!st?.isFile() || st.size !== t.size || activeTrack(id) !== t) return false;
  delete t.arriving;
  t.mtime = st.mtimeMs;
  t.fileStamp = identity.revision(st);
  if (duration > 0) t.duration = duration;
  touch(id);
  queueIdentity(t);
  runIdentityIndex();
  changed(true);
  return true;
}
/** The online songs whose files are in the cache, for its keeping (online.cjs): the least recently played let go first,
 *  never one kept offline or still arriving. */
function onlineFiles() {
  return Object.values(db.tracks)
    .filter((t) => t.origin && !t.origin.gone)
    .map((t) => ({
      id: t.id,
      path: t.path,
      size: t.size || 0,
      last: t.last || t.added || 0,
      offline: !!t.origin.offline,
      arriving: !!t.arriving,
      fetch: t.origin.fetch || null,
    }));
}
/** Keep an online song out of the cache's clearing (or let it be cleared again). */
function keepOffline(id, on) {
  const t = db.tracks[id];
  if (!t?.origin) return false;
  if (on) t.origin.offline = true;
  else delete t.origin.offline;
  touch(id);
  changed();
  return true;
}
/** An online song's fetch failed or was let go (online.cjs): what it was stays, its file is gone (fetched again when
 *  played). */
async function onlineGone(id, fetch) {
  const t = db.tracks[id];
  if (!t?.origin || (fetch && t.origin.fetch !== fetch)) return false;
  pending.delete(t.path);
  if (activeIdentity?.track.id === id) activeIdentity.controller.abort();
  t.origin.gone = true;
  delete t.arriving;
  readingsWaiting.delete(t.origin.fetch);
  touch(id);
  changed();
  return true;
}
/** a file name for an online song's own lyrics: its title made safe for every file system, or a plain name */
function homeName(title, ext) {
  const safe = String(title || '')
    .replace(/[<>:"/\|?*\x00-\x1f]/g, ' ')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 80);
  return (safe || 'lyrics') + (ext || '.audio');
}

/** Let a kept online song go (its files are the cache's to remove). */
function dropOnline(id) {
  const t = db.tracks[id];
  if (!t?.origin) return;
  pending.delete(t.path);
  if (activeIdentity?.track.id === id) activeIdentity.controller.abort();
  delete db.tracks[id];
  touch(id);
  changed(true);
}
async function close() {
  closeAnalysis();
  closePlayback();
  stopping = true;
  autoFill?.stop();
  clearTimeout(identityTimer);
  clearTimeout(watchTm);
  clearTimeout(changeTm);
  pending.clear();
  activeIdentity?.controller.abort();
  for (const watcher of watchers.values()) watcher.close();
  if (db) {
    await Promise.allSettled([...lyricEdits.values(), writes]);
    await flush();
    // (a clean close leaves the whole index in db.json, as earlier builds read it)
    await store.compactNow();
  }
}
module.exports = {
  start,
  close,
  pictureFor,
  pathOf,
  onlineKept,
  onlineView,
  onlineOrigin,
  onlinePath,
  needsCover,
  onlineCover,
  useOnline,
  usePictures,
  listedIds,
  /** the versions of songs, as kept (versions.cjs: read only) */
  versionTwins: () => db.twins,
  matchLocal,
  keyOf,
  keepPlaylist,
  linkedPlaylist,
  syncedPlaylist,
  adoptOnline,
  onlineArrived,
  onlineGone,
  onlineFiles,
  keepOffline,
  dropOnline,
  portable,
  adoptPortable,
  refKey,
  refResolver,
  portableRef,
  syncView,
  syncApply,
  onListsChanged,
  analysisSettingsChanged: () => {
    if (db && !stopping) send('lib:wake');
  },
  scheme: {
    scheme: 'cadenza',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
};
