// What every platform's host does the same way, whatever draws its window: the app's settings on disk, the music
// library and what the listener keeps, the online sources and AI translation, and edit mode. The desktop's main.cjs and
// the Android host (android/host) each make one with what only they can give — how the page is told something, the
// browser for a sign-in, the system's credential store — and add their own platform's pieces around it
// (docs/ARCHITECTURE.md, 平台边界).
const path = require('node:path');
const fs = require('node:fs');
const { replace: replaceFile } = require('./library-storage.cjs');
const { credentialVault } = require('./credential-vault.cjs');
const { chatgptAuth } = require('./chatgpt-auth.cjs');
const { aiLyrics } = require('./ai-lyrics.cjs');
const { onlineHost, reason: onlineReason } = require('./online.cjs');
const library = require('./library.cjs');
const keptStore = require('./kept.cjs');
const { parseBackup, osAddresses, MAX_BYTES: PREFS_MAX_BYTES } = require('./prefs-share.cjs');
const { createDeviceSync } = require('./device-sync.cjs');
// (the settings carried to the listener's other devices, with what each may be: generated with the defaults)
const PORTABLE = require('./settings.portable.json');
// (every setting is declared in src/app/settings/schema.ts; this file is generated from it: npm run gen:settings)
const DEFAULTS = require('./settings.defaults.json');
// (settings kept in the file only once the listener has chosen them, so a new default reaches everyone else: the
// interface theme and tone, and the frame-rate cap)
const CHOSEN_ONLY = ['theme', 'tone', 'fps'];
// the AI translation's failures the page has words for; anything else reads as the network's
const AI_ERRORS = new Set([
  'address',
  'authorization',
  'canceled',
  'configuration',
  'credential',
  'identity',
  'incomplete',
  'input',
  'invalid-result',
  'model',
  'model-list',
  'new-key',
  'not-found',
  'permission',
  'plan-access',
  'quota',
  'rate-limit',
  'request',
  'result-size',
  'revocation-failed',
  'service',
  'sign-in-required',
  'storage',
  'storage-unavailable',
  'stream-format',
  'timeout',
]);

/** The settings as stored in `file` over the defaults (a missing or unreadable file: the defaults alone). `isolated`:
 *  a test's or a diagnosis's profile, where a pinned rhythm reading is kept. */
function readSettings(file, isolated) {
  let explicitLook = {};
  try {
    explicitLook = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {
    /* first run */
  }
  // (4.0.0-alpha.16: the cap's default went from none to 120 frames. Files before then kept every setting, so a stored
  // "none" cannot tell a choice from the old default; it is read as the default. A cap of 30, 60 or 120 was chosen.)
  if (explicitLook.fps === 0) delete explicitLook.fps;
  // (settings taken away — how the rhythm is read, the Hi-Fi mode, pre-rendering… 4.0.0 phase 7 — are dropped as read,
  // so they are neither used nor written back)
  for (const key of Object.keys(explicitLook)) if (!(key in DEFAULTS)) delete explicitLook[key];
  // (the rhythm's pin is the tests' alone: a listener's old choice of a reading is let go)
  if (!isolated) delete explicitLook.rhythmEngine;
  return { settings: { ...DEFAULTS, ...explicitLook }, explicitLook };
}

/**
 * The host's shared part. `o`:
 *   ipcMain       where the page's requests are answered (Electron's, or the Android host's stand-in)
 *   userData      the profile's folder
 *   isolated      a test's or a diagnosis's profile
 *   facts()       what the page reads beside the settings (platform, version, hints)
 *   send(ch, d)   tell the page something
 *   fromMain(e)   whether a request came from the app's own page
 *   safeStorage   the system's credential store (Electron's safeStorage, or the same shape)
 *   openExternal  open an address in the listener's browser (a sign-in)
 *   fetch         the network
 *   onlineTest    a test's stand-in services for the online sources (null in the app)
 *   verifier      KuGou's verification answered by the listener ({ info, ids } → its answer)
 *   applied()     the platform's own reaction to settings having changed (the tray, the window's colour…)
 *   onSet(patch)  the platform's own reaction to the page setting something (the Hi-Fi device…)
 *   cancelOwned(sender)  what the platform cancels when the page in edit mode leaves it
 *   deviceName()  this device's name, shown to another when settings are sent over the network
 *   lanAddresses()  its IPv4 networks ({ address, prefix }[]; prefs-share.cjs osAddresses by default)
 *   listening(on)  the platform's own step around listening for broadcasts (a phone's multicast lock)
 */
function createHostCore(o) {
  const { ipcMain, userData, isolated, send, fromMain } = o;
  const settingsFile = path.join(userData, 'settings.json');
  const read = readSettings(settingsFile, isolated);
  // (one object for the whole run, changed in place: the library keeps a reference to it)
  const settings = read.settings;
  const explicitLook = read.explicitLook;
  let editing = false;
  let kept = null;

  // (the online sources' warnings kept in a file too, to be read after a failure: <userData>/logs/online.log)
  require('./online-log.cjs').keepOnlineNotes(path.join(userData, 'logs'));
  const aiRoot = path.join(userData, 'library');
  const vault = credentialVault(path.join(aiRoot, 'credentials'), o.safeStorage);
  const chatgpt = chatgptAuth(vault, o.openExternal);
  const translation = aiLyrics(aiRoot, vault, chatgpt, o.fetch);
  const online = onlineHost({
    vault,
    library,
    cacheRoot: path.join(userData, 'online-cache'),
    catalogueFile: path.join(userData, 'library', 'online-songs.json'),
    queueFile: path.join(userData, 'library', 'kept', 'queue.json'),
    settings: () => settings,
    // (a source signed in or out: the devices kept in step hear of it)
    send: (ch, d) => {
      send(ch, d);
      if (ch === 'online:changed') sync?.poke();
    },
    fetch: o.fetch,
    test: o.onlineTest,
    verifier: o.verifier,
  });
  // (the library's lists may hold online songs not fetched yet: it asks the catalogue)
  library.useOnline(online);
  // (a source's playlist kept in the library when the listener asks: followed, or copied once)
  const playlistSync = require('./playlist-sync.cjs').createPlaylistSync({ online, library });
  const onlineOperations = {
    state: () => online.summary(),
    catalogue: () => online.catalogued(),
    pin: (ids) => online.pin(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string').slice(0, 5000) : []),
    signIn: (source) => online.signIn(source),
    cancelSignIn: (source) => online.cancelSignIn(source),
    signOut: (source) => online.signOut(source),
    search: (source, q, page) => online.search(source, q, page),
    playlists: (source) => online.playlists(source),
    playlist: (source, list, offset) => online.playlist(source, list, offset),
    discover: (source) => online.discover(source),
    phoneCode: (source, phone) => online.phoneCode(source, phone),
    phoneSignIn: (source, phone, code) => online.phoneSignIn(source, phone, code),
    home: () => online.home(),
    take: (source, list, name, follow) => playlistSync.take(source, String(list), String(name || ''), !!follow),
    syncPreview: (id) => playlistSync.preview(String(id)),
    syncApply: (id, token) => playlistSync.apply(String(id), String(token)),
    fetch: (id, token) => online.fetchSong(id, token),
    cancel: (token) => online.cancel(token),
    cacheUsage: () => online.cacheUsage(),
    clearCache: (keep) => online.clearCache(Array.isArray(keep) ? keep.filter((id) => typeof id === 'string') : []),
    keepOffline: (id, on) => (typeof id === 'string' ? online.keepOffline(id, !!on) : false),
  };
  for (const [name, operation] of Object.entries(onlineOperations)) {
    ipcMain.handle('online:' + name, async (event, ...args) => {
      if (!fromMain(event)) return { ok: false, why: 'service' };
      try {
        return { ok: true, value: await operation(...args) };
      } catch (error) {
        const why = onlineReason(error);
        if (why === 'service') console.warn('[online]', name, online.sourceOf(name, args[0]), error?.message);
        return { ok: false, why };
      }
    });
  }
  const aiOperations = {
    state: () => translation.state(),
    signIn: () => chatgpt.signIn(),
    cancelSignIn: () => chatgpt.cancel(),
    signOut: () => chatgpt.signOut(),
    save: (_sender, input) => translation.save(input),
    remove: (_sender, id) => translation.remove(id),
    models: (_sender, id) => translation.models(id),
    preferences: (_sender, input) => translation.preferences(input),
    translate: (sender, input) => translation.translate(sender, input),
    cancel: (sender) => translation.cancel(sender),
  };
  for (const [name, operation] of Object.entries(aiOperations)) {
    ipcMain.handle('lyrics-ai:' + name, async (event, input) => {
      if (!fromMain(event) || (!editing && !['cancel', 'cancelSignIn'].includes(name)))
        return { ok: false, why: 'editing-disabled' };
      try {
        const value = await operation(event.sender, input);
        if (!editing && !['cancel', 'cancelSignIn'].includes(name)) return { ok: false, why: 'editing-disabled' };
        return { ok: true, value };
      } catch (error) {
        return {
          ok: false,
          why: AI_ERRORS.has(error?.code)
            ? error.code
            : error?.name === 'AbortError'
              ? 'canceled'
              : error?.name === 'TimeoutError'
                ? 'timeout'
                : 'network',
        };
      }
    });
  }
  ipcMain.handle('editing:set', (event, on) => {
    if (!fromMain(event) || typeof on !== 'boolean') return false;
    editing = on;
    if (!on) leaveEditing(event.sender);
    return true;
  });
  /** What edit mode had running for the page that leaves it (or goes away): its translation and sign-in. */
  function leaveEditing(sender) {
    translation.cancel(sender);
    chatgpt.cancel();
  }

  /* ---------- the app's settings ---------- */
  // The settings file is replaced whole (a temporary file synced, then renamed over it: a crash or a power cut mid-write
  // leaves the old file, never half of one, which read back as no settings at all). One write at a time; changes made
  // while it runs — a slider dragged — are taken by the next, which writes only the latest.
  let settingsNext = null,
    settingsWriting = null;
  function writeSettings(body) {
    settingsNext = body;
    settingsWriting ??= (async () => {
      while (settingsNext !== null) {
        const next = settingsNext;
        settingsNext = null;
        await replaceFile(settingsFile, next).catch(() => {
          /* read-only profile */
        });
      }
      settingsWriting = null;
    })();
  }
  function saveSettings(patch) {
    for (const key of CHOSEN_ONLY) if (Object.hasOwn(patch || {}, key)) explicitLook[key] = patch[key];
    for (const k of Object.keys(patch || {})) if (k in DEFAULTS) settings[k] = patch[k];
    const saved = { ...settings };
    for (const key of CHOSEN_ONLY) if (!Object.hasOwn(explicitLook, key)) delete saved[key];
    writeSettings(JSON.stringify(saved));
    sync?.poke();
    o.applied?.();
    if (Object.hasOwn(patch || {}, 'rhythmEngine')) library.analysisSettingsChanged();
    if (Object.keys(patch || {}).some((key) => key.startsWith('src'))) online.settingsChanged();
    // (the page hears of every change, wherever it was made: the desktop lyrics' own buttons, another window)
    send('settings:pushed', { ...settings });
  }
  ipcMain.handle('settings:get', () => ({ ...settings, ...o.facts() }));

  ipcMain.handle('settings:set', (event, patch) => {
    if (!editing || !fromMain(event)) {
      patch = { ...patch };
      for (const key of ['mvDark', 'mvBlur', 'mvDesat']) delete patch[key];
    }
    saveSettings(patch);
    o.onSet?.(patch || {});
    return { ...settings, ...o.facts() };
  });

  /* ---------- backup and the devices kept in step (settings › Backup and sync) ---------- */
  // A backup file: src/app/backup.ts makes and applies it, here it is read and its lists taken in. The devices kept in
  // step: device-sync.cjs, started with the library.
  const deviceName = () => String(o.deviceName?.() || require('node:os').hostname() || 'Cadenza').slice(0, 80);
  let sync = null;
  /** Registered once the library and what the listener keeps are there (start). */
  function registerBackup(getWin) {
    const backupOperations = {
      // a backup file the listener picks, read in; what it holds is the page's to check and apply
      open: async () => {
        const { dialog } = require('electron');
        const r = await dialog.showOpenDialog(getWin(), {
          properties: ['openFile'],
          filters: [{ name: 'Cadenza backup', extensions: ['json'] }],
        });
        const file = r.canceled ? null : r.filePaths[0];
        if (!file) return null;
        if ((await fs.promises.stat(file)).size > PREFS_MAX_BYTES) return { ok: false, why: 'format' };
        const value = parseBackup(await fs.promises.readFile(file, 'utf8'));
        return value ? { ok: true, value } : { ok: false, why: 'format' };
      },
      // the lists a backup carries: favourites, online songs added, playlists and the songs they hold
      library: () => ({ library: library.portable(), from: deviceName() }),
      // a backup applied, as the listener chose: its lists merged, and the saved looks and motion styles the page
      // merged written whole as kept:set writes them (asked for by the listener, so outside edit mode too)
      adopt: async ({ lists, kept: items } = {}) => {
        for (const key of ['themes', 'motions']) {
          const value = items?.[key];
          if (Array.isArray(value) && Buffer.byteLength(JSON.stringify(value)) > keptStore.ITEMS[key].max) return null;
        }
        for (const key of ['themes', 'motions']) if (Array.isArray(items?.[key])) await kept.write(key, items[key]);
        return lists ? await library.adoptPortable(lists) : { lists: 0, songs: 0, missing: 0 };
      },
    };
    for (const [name, operation] of Object.entries(backupOperations)) {
      ipcMain.handle('prefs:' + name, (event, ...args) => (fromMain(event) ? operation(...args) : null));
    }
    const syncOperations = {
      state: () => sync.state(),
      invite: (on) => sync.invite(!!on),
      nearby: () => sync.nearby(),
      join: (addr, code) => sync.join(String(addr || ''), String(code || '')),
      now: () => sync.now(),
      remove: (id) => sync.remove(String(id || '')),
    };
    for (const [name, operation] of Object.entries(syncOperations)) {
      ipcMain.handle('sync:' + name, (event, ...args) => (fromMain(event) ? operation(...args) : null));
    }
  }
  /** The devices kept in step, started once the library and what the listener keeps are there. */
  async function startSync() {
    const keptWrite = kept.write;
    // (the saved looks and motion styles changed here: the other devices hear of it)
    kept.write = async (key, value) => {
      await keptWrite(key, value);
      if (key === 'themes' || key === 'motions') sync?.poke();
    };
    sync = createDeviceSync({
      dir: path.join(userData, 'library', 'sync'),
      vault,
      name: deviceName,
      addresses: () => (o.lanAddresses ? o.lanAddresses() : osAddresses()),
      listening: o.listening,
      portable: PORTABLE,
      settings: () => settings,
      saveSettings,
      kept,
      library,
      online,
      send,
    });
    await sync.start().catch((e) => console.warn('[sync] start', e?.message || e));
  }

  return {
    settings,
    saveSettings,
    library,
    online,
    editing: () => editing,
    /** a new page is loading: it starts outside edit mode */
    stopEditing() {
      editing = false;
    },
    /** a request the page may make only in edit mode */
    canEdit: (event) => editing && fromMain(event),
    /** the page reloaded or went away: edit mode ends with it */
    pageGone(sender) {
      editing = false;
      leaveEditing(sender);
    },
    /** the library and what the listener keeps, once the platform is ready to answer the page */
    async start(getWin) {
      await library.start(ipcMain, getWin, settings, (event) => editing && fromMain(event), fromMain);
      kept = keptStore.createKept(path.join(userData, 'library', 'kept'));
      keptStore.register(ipcMain, kept, { fromMain, canEdit: (event) => editing && fromMain(event) });
      registerBackup(getWin);
      await startSync();
    },
    /** everything written out before the app ends */
    close() {
      online.close();
      void sync?.close();
      return Promise.all([library.close(), kept?.settled(), settingsWriting ?? Promise.resolve()]);
    },
  };
}

module.exports = { createHostCore, readSettings, DEFAULTS };
