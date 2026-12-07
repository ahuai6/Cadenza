// The Android host's Node side: the same library, settings, online sources and translation as the desktop
// (electron/host-core.cjs), run by nodejs-mobile inside the app. The app (android/app, Kotlin) starts it with where the
// profile lives and how to reach the app back:
//
//   node main.js --port <app's loopback port> --token <the app's secret> --data <profile folder> --music <shared Music>
//                --videos <shared Movies> --version <app version> --locale <system language>
//
// and the system's credential key in CADENZA_VAULT_KEY (base64, AES-256; the app keeps it under the Android Keystore).
// Everything the page asks goes through the app to here (channel.cjs); what only the app can do — pick a folder,
// decode a picture, show the lyrics over other apps — this asks of the app.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const electron = require('electron');
const { connect } = require('./channel.cjs');
const { serveMedia } = require('./media-server.cjs');

const arg = (name) => {
  const at = process.argv.indexOf('--' + name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const dataDir = arg('data');
// the app's cache folder for the host (made by the app: NodeHost), beside its files folder (the profile is files/profile)
const cacheDir = path.join(dataDir, '..', '..', 'cache', 'host');
const token = arg('token');

let core = null;
const channel = connect({ port: Number(arg('port')), token, onFrame: (frame) => void onPageFrame(frame) });
electron.configure({
  paths: {
    userData: dataDir,
    appData: path.dirname(dataDir),
    temp: cacheDir,
    music: arg('music'),
    videos: arg('videos'),
    home: arg('music') ? path.dirname(arg('music')) : dataDir,
  },
  version: arg('version') || '0.0.0',
  locale: arg('locale') || 'en',
  request: (op, ...a) => channel.request(op, ...a),
  send: (ch, d) => channel.write({ t: 'e', ch, d }),
});

/** The page's frames: a request answered by its handler, a message passed to its listeners, the page (re)started. */
async function onPageFrame(frame) {
  if (frame.t === 'h') {
    core?.stopEditing();
    return;
  }
  if (frame.t === 's') {
    for (const f of electron.listeners.get(frame.ch) || []) f(electron.pageEvent(), ...(frame.a || []));
    return;
  }
  if (frame.t !== 'i') return;
  const f = electron.handlers.get(frame.ch);
  try {
    if (!f) throw new Error(`No handler registered for '${frame.ch}'`);
    const v = await f(electron.pageEvent(), ...(frame.a || []));
    channel.write({ t: 'r', id: frame.id, ok: true, v: v === undefined ? null : v });
  } catch (error) {
    channel.write({ t: 'r', id: frame.id, ok: false, e: `${error?.name || 'Error'}: ${error?.message || error}` });
  }
}

/** The credential store over the key the app keeps in the Android Keystore: AES-256-GCM, iv | tag | text. */
function keystoreVault() {
  const key = process.env.CADENZA_VAULT_KEY ? Buffer.from(process.env.CADENZA_VAULT_KEY, 'base64') : null;
  return {
    isEncryptionAvailable: () => key?.length === 32,
    getSelectedStorageBackend: () => 'android_keystore',
    encryptString(text) {
      const iv = crypto.randomBytes(12),
        cipher = crypto.createCipheriv('aes-256-gcm', key, iv),
        body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    decryptString(data) {
      const b = Buffer.from(data),
        decipher = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      decipher.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([decipher.update(b.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

// The capabilities this host does not give yet answer as a device without them does (the contract's rule: a method
// is always there, its state says what it can do). The native rhythm networks come in a later stage of the port
// (docs/records/ANDROID-PLAN.md); Hi-Fi, the lyrics over other apps and exports are registered here beside them.
function registerNotYet(ipcMain, core) {
  // Hi-Fi: the app's own player sent to a USB audio device (UsbOutput.kt), driven by the page as the standard output is
  // (native-out.ts): its state comes from the app; there is no core of its own to command. Nothing holds the device
  // apart from the player, so asked to let it go, or whether it has, the answer is yes; anything else is refused.
  ipcMain.handle('audio:state', () => channel.request('hifi:state', core.settings.audioDevice || ''));
  ipcMain.handle('audio:cmd', (_e, o) => o?.cmd === 'release' || o?.cmd === 'wait-released');
  ipcMain.handle('audio:clock', () => Number(process.hrtime.bigint() / 100n));
  ipcMain.handle('infer:status', () => ({
    runtime: false,
    models: false,
    beats: false,
    stems: false,
    ep: null,
    downloading: false,
    failed: null,
    size: 0,
  }));
  ipcMain.handle('infer:download', () => ({ ok: false, why: 'unsupported' }));
  ipcMain.handle('infer:cancel-download', () => {});
  ipcMain.handle('infer:run', () => {
    throw new Error('no native runtime');
  });
  desk(ipcMain);
  exports(ipcMain);
}

/* The lyrics over other apps (the desktop lyrics' setting; the app's DeskOverlay shows them while the app is out of
   sight): the page's lines and time passed on to the app, which hands them to the overlay's own page; the overlay's
   buttons come back as desk:op, asked by the app, and change the settings as the desktop window's do (electron/desk.cjs). */
function deskState() {
  const locked = !!core.settings.deskLock;
  // (a finger has no hover: unlocked, the overlay's buttons stay shown)
  return { locked, size: core.settings.deskSize || 34, hovered: !locked };
}
function deskSync() {
  void channel.request('desk:sync', { on: !!core.settings.deskLyrics, ...deskState() }).catch(() => {});
}
function desk(ipcMain) {
  ipcMain.on('desk:feed', (_e, d) => void channel.request('desk:feed', d).catch(() => {}));
  ipcMain.handle('desk:state', () => deskState());
  const op = (o) => {
    const s = core.settings;
    if (o === 'lock') core.saveSettings({ deskLock: true });
    else if (o === 'bigger') core.saveSettings({ deskSize: Math.min(72, (s.deskSize || 34) + 2) });
    else if (o === 'smaller') core.saveSettings({ deskSize: Math.max(18, (s.deskSize || 34) - 2) });
    else if (o === 'close') core.saveSettings({ deskLyrics: false });
    deskSync();
    return true;
  };
  // (from the main page, or from the overlay through the app: DeskOverlay asks it in the page's place)
  ipcMain.handle('desk:op', (_e, o) => op(o));
}

/* Exports on a phone: no place to choose — a video goes where the phone's videos are (Movies/Cadenza), a workshop project
   where its documents are (Documents/Cadenza), under the name the page proposes, made unique. As on the desktop, the
   page writes only to a path given it here, and the file is put in place only when whole (electron/export-file.cjs),
   written first in the app's cache: shared storage takes only files of each folder's own kind. */
function exports(ipcMain) {
  const { openExport, stamp } = require('../../electron/export-file.cjs');
  const chosen = new Map(),
    texts = new Set(),
    open = new Map();
  let nextId = 1;
  ipcMain.handle('save-dialog', async (_e, opts = {}) => {
    const video = (opts.filters || []).some((f) => (f.extensions || []).includes('mp4'));
    const shared = video ? arg('videos') : arg('music') && path.join(path.dirname(arg('music')), 'Documents');
    if (!shared) return null;
    const dir = path.join(shared, 'Cadenza');
    await fs.promises.mkdir(dir, { recursive: true });
    const proposed = path.basename(String(opts.defaultPath || 'cadenza')).replace(/[\\/:*?"<>|]+/g, '-') || 'cadenza';
    const ext = path.extname(proposed),
      base = proposed.slice(0, proposed.length - ext.length);
    let file = path.join(dir, proposed);
    for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base} (${n})${ext}`);
    if (video) chosen.set(file, await stamp(file));
    else texts.add(file);
    return file;
  });
  ipcMain.handle('open-write', async (_e, p) => {
    if (!chosen.has(p)) throw new Error('not a chosen export path');
    const task = await openExport(p, chosen.get(p), { tmpDir: cacheDir });
    chosen.delete(p);
    const id = nextId++;
    open.set(id, { task, file: p });
    return id;
  });
  const task = (id) => {
    const t = open.get(id);
    if (!t) throw new Error('closed export');
    return t.task;
  };
  ipcMain.handle('write', (_e, id, data, pos) => task(id).write(data, pos));
  ipcMain.handle('close', async (_e, id) => {
    try {
      const size = await task(id).close();
      // (a file written by itself is not in the phone's media index: the gallery would not show the video)
      await channel.request('media-scan', open.get(id).file).catch(() => {});
      return size;
    } finally {
      open.delete(id);
    }
  });
  ipcMain.handle('abort', async (_e, id) => {
    try {
      await task(id).abort();
    } finally {
      open.delete(id);
    }
  });
  ipcMain.handle('save-text', async (_e, p, text) => {
    if (!texts.has(p)) throw new Error('not a chosen path');
    await fs.promises.writeFile(p, text, 'utf8');
  });
}

async function start() {
  const { createHostCore } = require('../../electron/host-core.cjs');
  const { ipcMain, mainWindow } = electron;
  core = createHostCore({
    ipcMain,
    userData: dataDir,
    isolated: false,
    facts: () => ({ platform: 'android', version: electron.app.getVersion(), hints: true }),
    send: (ch, d) => channel.write({ t: 'e', ch, d }),
    fromMain: (event) => event?.sender === mainWindow.webContents,
    safeStorage: keystoreVault(),
    openExternal: (url) => channel.request('open-url', url),
    fetch: (...a) => fetch(...a),
    onlineTest: null,
    // (KuGou's verification needs a page of the app's own: a later stage; until then the source says it needs one)
    verifier: null,
    // (backup and sync: the phone's name, its networks and the multicast lock asked of the app — Android keeps an app
    // from the system call behind os.networkInterfaces, and drops broadcasts to an app that does not hold the lock)
    deviceName: () => arg('device') || 'Android',
    lanAddresses: () => channel.request('net:addresses'),
    listening: (on) => channel.request('net:listening', !!on),
    onSet: (patch) => {
      if ('theme' in patch) void channel.request('theme', core.settings.theme).catch(() => {});
      if (['deskLyrics', 'deskLock', 'deskSize'].some((k) => k in patch)) deskSync();
    },
  });
  // (pictures decoded and made smaller by the system: Android's BitmapFactory, in the app)
  core.library.usePictures({
    readable: (data) => channel.request('picture:readable', Buffer.from(data)),
    shrink: async (data, w) => {
      const out = await channel.request('picture:shrink', Buffer.from(data), w);
      return out ? Buffer.from(out) : null;
    },
  });
  ipcMain.handle('win:playing', (_e, on) => channel.request('playing', !!on).catch(() => {}));
  ipcMain.handle('lib:resetAll', () => channel.request('reset'));
  registerNotYet(ipcMain, core);
  await core.start(() => mainWindow);
  const media = await serveMedia({ token, handler: electron.schemes.get('cadenza') });
  channel.write({ t: 'ready', media });
  // (the overlay's setting as it was left: the app shows it again when it goes out of sight)
  deskSync();
}

// (Node runs inside the app's process: an exception nothing caught must not end the app, and the music with it — the
// desktop's main process shows it and goes on likewise)
process.on('unhandledRejection', (error) => console.error('[host] unhandled', error));
process.on('uncaughtException', (error) => console.error('[host] uncaught', error));
start().catch((error) => {
  console.error('[host] start failed', error);
  channel.write({ t: 'failed', e: String(error?.stack || error) });
});
