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
const token = arg('token');

let core = null;
const channel = connect({ port: Number(arg('port')), token, onFrame: (frame) => void onPageFrame(frame) });
electron.configure({
  paths: {
    userData: dataDir,
    appData: path.dirname(dataDir),
    temp: path.join(dataDir, '..', 'cache'),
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
// is always there, its state says what it can do). Hi-Fi, the native rhythm networks and the lyrics over other apps
// come in later stages of the port (docs/records/ANDROID-PLAN.md).
function registerNotYet(ipcMain, core) {
  ipcMain.handle('audio:state', () => ({
    supported: false,
    processEpoch: 0,
    running: false,
    devices: [],
    caps: null,
    device: null,
    error: null,
  }));
  // (with no Hi-Fi output nothing holds the device: asked to let it go, or whether it has, the answer is yes — the
  // coordinator asks before every song on the standard output; anything else is refused)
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
  ipcMain.on('desk:feed', () => {});
  ipcMain.handle('desk:state', () => ({
    locked: !!core.settings.deskLock,
    size: core.settings.deskSize || 34,
    hovered: false,
  }));
  ipcMain.handle('desk:op', () => false);
  // (exports are written where the listener chooses through the system's picker: a later stage)
  ipcMain.handle('save-dialog', () => null);
  const noExport = () => {
    throw new Error('exports are not available on Android yet');
  };
  ipcMain.handle('open-write', noExport);
  ipcMain.handle('write', noExport);
  ipcMain.handle('close', noExport);
  ipcMain.handle('abort', noExport);
  ipcMain.handle('save-text', noExport);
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
    onSet: (patch) => {
      if ('theme' in patch) void channel.request('theme', core.settings.theme).catch(() => {});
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
}

// (Node runs inside the app's process: an exception nothing caught must not end the app, and the music with it — the
// desktop's main process shows it and goes on likewise)
process.on('unhandledRejection', (error) => console.error('[host] unhandled', error));
process.on('uncaughtException', (error) => console.error('[host] uncaught', error));
start().catch((error) => {
  console.error('[host] start failed', error);
  channel.write({ t: 'failed', e: String(error?.stack || error) });
});
