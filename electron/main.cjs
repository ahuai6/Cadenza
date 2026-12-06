// Cadenza desktop shell, started by start.cjs once the profile is ready. The window is frameless (the page draws its
// own title bar and window buttons); this process adds what a page cannot do itself: the music library on disk
// (library.cjs), save dialogs and streamed writes for exports of any size, the app's own settings (start at login, the
// tray), media keys, and the Hi-Fi output (audio.cjs).
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  globalShortcut,
  protocol,
  screen,
  safeStorage,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { openExport, stamp: exportStamp } = require('./export-file.cjs');
const { replace: replaceFile } = require('./library-storage.cjs');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCEncoderSupport'); // H.265 export where the GPU can encode it
// no HTTP/3: the lookup services sit behind a CDN that offers it after the first answer, and on networks that block or
// slow UDP every request after the first then fails or hangs
app.commandLine.appendSwitch('disable-quic');
// (Windows: the window is not taken for hidden when something lies over it. A screen recorder's overlay covered it, the
// page stopped drawing frames and the picture froze while the sound went on. A minimised window is still hidden)
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// (and, should it be taken for covered or behind anyway, its drawing and timers are never put on the back burner:
// the picture of a window being recorded went on standing still with the occlusion check alone)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
const isolatedProfile = !!process.env.CADENZA_USER_DATA;
const library = require('./library.cjs');
const keptStore = require('./kept.cjs');
let kept = null;
const audio = require('./audio.cjs');
const inferHost = require('./inferHost.cjs');
protocol.registerSchemesAsPrivileged([library.scheme]);

const desk = require('./desk.cjs');
const { cleanRetiredMusic } = require('./cleanup-retired-music.cjs');
const fromMain = (event) =>
  !!win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
let editing = false;
const { credentialVault } = require('./credential-vault.cjs');
const { chatgptAuth } = require('./chatgpt-auth.cjs');
const { aiLyrics } = require('./ai-lyrics.cjs');
const aiRoot = path.join(app.getPath('userData'), 'library');
const vault = credentialVault(path.join(aiRoot, 'credentials'), safeStorage);
const chatgpt = chatgptAuth(vault, (url) => shell.openExternal(url));
const translation = aiLyrics(aiRoot, vault, chatgpt, (...args) => fetch(...args));
const { onlineHost, reason: onlineReason } = require('./online.cjs');
// (the online sources' warnings kept in a file too, to be read after a failure: <userData>/logs/online.log)
require('./online-log.cjs').keepOnlineNotes(path.join(app.getPath('userData'), 'logs'));
// (a test points the sources at its own stand-in services; an installed app never reads these)
const onlineTest =
  !app.isPackaged &&
  (process.env.CADENZA_TEST_NETEASE ||
    process.env.CADENZA_TEST_QQ ||
    process.env.CADENZA_TEST_KUGOU ||
    process.env.CADENZA_TEST_BODIAN)
    ? {
        ...(process.env.CADENZA_TEST_NETEASE
          ? {
              netease: process.env.CADENZA_TEST_NETEASE,
              neteaseKey: fs.readFileSync(process.env.CADENZA_TEST_NETEASE_KEY),
            }
          : {}),
        qq: process.env.CADENZA_TEST_QQ,
        kugou: process.env.CADENZA_TEST_KUGOU,
        bodian: process.env.CADENZA_TEST_BODIAN,
      }
    : null;
const online = onlineHost({
  vault,
  library,
  cacheRoot: path.join(app.getPath('userData'), 'online-cache'),
  catalogueFile: path.join(app.getPath('userData'), 'library', 'online-songs.json'),
  queueFile: path.join(app.getPath('userData'), 'library', 'kept', 'queue.json'),
  settings: () => settings,
  send: (channel, data) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  },
  fetch: (...args) => fetch(...args),
  test: onlineTest,
  // (KuGou's verification, answered by the listener in a window over the main one)
  verifier: ({ info, ids }) =>
    require('./kugou-verify.cjs').verifyByListener({
      BrowserWindow,
      parent: win,
      info,
      ids,
      lang: settings.lang || app.getLocale(),
      dark: nativeTheme.shouldUseDarkColors,
    }),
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
const aiErrors = new Set([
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
        why: aiErrors.has(error?.code)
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
  if (!on) {
    translation.cancel(event.sender);
    chatgpt.cancel();
  }
  return true;
});
let win = null,
  tray = null,
  quitting = false,
  hifi = null,
  infer = null;
const allowed = new Set(); // paths the user chose in a save dialog during this session: the only ones we write
const chosenExports = new Map();
const open = new Map();
let nextId = 1;

/* ---------- the app's own settings ---------- */
const SETTINGS = () => path.join(app.getPath('userData'), 'settings.json');
// (every setting is declared in src/app/settings/schema.ts; this file is generated from it: npm run gen:settings)
const DEFAULTS = require('./settings.defaults.json');
let settings = { ...DEFAULTS };
// (settings kept in the file only once the listener has chosen them, so a new default reaches everyone else: the
// interface theme and tone, and the frame-rate cap)
const CHOSEN_ONLY = ['theme', 'tone', 'fps'];
let explicitLook = {};
try {
  explicitLook = JSON.parse(fs.readFileSync(SETTINGS(), 'utf8')) || {};
  // (4.0.0-alpha.16: the cap's default went from none to 120 frames. Files before then kept every setting, so a stored
  // "none" cannot tell a choice from the old default; it is read as the default. A cap of 30, 60 or 120 was chosen.)
  if (explicitLook.fps === 0) delete explicitLook.fps;
  // (settings taken away — how the rhythm is read, the Hi-Fi mode, pre-rendering… 4.0.0 phase 7 — are dropped as read,
  // so they are neither used nor written back)
  for (const key of Object.keys(explicitLook)) if (!(key in DEFAULTS)) delete explicitLook[key];
  // (the rhythm's pin is the tests' alone: a listener's old choice of a reading is let go)
  if (!isolatedProfile) delete explicitLook.rhythmEngine;
  settings = { ...DEFAULTS, ...explicitLook };
} catch (e) {
  /* first run */
}
function applySettings() {
  nativeTheme.themeSource = settings.theme === 'light' || settings.theme === 'dark' ? settings.theme : 'system';
  if (!isolatedProfile && process.platform !== 'linux')
    app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin, args: ['--hidden'] });
  if (settings.closeToTray && !tray) makeTray();
  else if (!settings.closeToTray && tray) {
    tray.destroy();
    tray = null;
  }
  // (the menu's words follow the language chosen)
  setTrayMenu();
}
const bgColor = () => (nativeTheme.shouldUseDarkColors ? '#101014' : '#f5f4f7');
const asset = (f) => path.join(__dirname, 'assets', f);

function makeTray() {
  // Windows: an .ico with every size drawn for itself (a 16 px image stretched to 24 or 32 px is blurry); elsewhere a
  // 32 px image marked as 2x
  tray = new Tray(
    process.platform === 'win32'
      ? asset('icon.ico')
      : nativeImage.createFromBuffer(fs.readFileSync(asset('tray.png')), { scaleFactor: 2 }),
  );
  tray.setToolTip('Cadenza');
  setTrayMenu();
  tray.on('click', showWin);
}
/** the tray menu's words, in the app's language (the page's dictionary is not shipped with the main process) */
const TRAY_WORDS = {
  'zh-Hant': {
    show: '打開 Cadenza',
    play: '播放',
    pause: '暫停',
    prev: '上一首',
    next: '下一首',
    quit: '結束 Cadenza',
  },
  'zh-Hans': {
    show: '打开 Cadenza',
    play: '播放',
    pause: '暂停',
    prev: '上一首',
    next: '下一首',
    quit: '退出 Cadenza',
  },
  en: { show: 'Open Cadenza', play: 'Play', pause: 'Pause', prev: 'Previous', next: 'Next', quit: 'Quit Cadenza' },
  ja: {
    show: 'Cadenza を開く',
    play: '再生',
    pause: '一時停止',
    prev: '前の曲',
    next: '次の曲',
    quit: 'Cadenza を終了',
  },
  ko: { show: 'Cadenza 열기', play: '재생', pause: '일시정지', prev: '이전 곡', next: '다음 곡', quit: 'Cadenza 종료' },
  es: {
    show: 'Abrir Cadenza',
    play: 'Reproducir',
    pause: 'Pausa',
    prev: 'Anterior',
    next: 'Siguiente',
    quit: 'Salir de Cadenza',
  },
};
function trayWords() {
  const lang = settings.lang || app.getLocale();
  if (TRAY_WORDS[lang]) return TRAY_WORDS[lang];
  if (/^zh-(TW|HK|MO|Hant)/i.test(lang)) return TRAY_WORDS['zh-Hant'];
  return TRAY_WORDS[lang.slice(0, 2)] || (lang.startsWith('zh') ? TRAY_WORDS['zh-Hans'] : TRAY_WORDS.en);
}
/** The tray's menu: the window, play or pause (as the song is), previous, next, quit — each its word and a drawn icon in
 *  the menu's own ink (no emoji or text glyphs, 4.0.0-alpha.35). Made again when playing, the theme or the language
 *  changes. */
function setTrayMenu() {
  if (!tray) return;
  const w = trayWords();
  const send = (op) => () => win && win.webContents.send('media', op);
  const ink = nativeTheme.shouldUseDarkColors ? 'light' : 'dark';
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: w.show, click: showWin },
      { type: 'separator' },
      {
        label: thumbPlaying ? w.pause : w.play,
        icon: thumbIcon(thumbPlaying ? 'pause' : 'play', ink),
        click: send('toggle'),
      },
      { label: w.prev, icon: thumbIcon('prev', ink), click: send('prev') },
      { label: w.next, icon: thumbIcon('next', ink), click: send('next') },
      { type: 'separator' },
      {
        label: w.quit,
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}
function showWin() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  editing = false;
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: bgColor(),
    title: 'Cadenza',
    frame: false,
    icon: asset(process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    show: false,
    // (backgroundThrottling off: covered or behind other windows, the page's timers and audio scheduling keep full speed)
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  const hidden = process.argv.includes('--hidden') && settings.closeToTray; // started at login into the tray
  win.once('ready-to-show', () => {
    if (!hidden) win.show();
    setThumbar();
  });
  win.on('show', setThumbar);
  win.on('restore', setThumbar); // (Windows forgets them when the window has been hidden)
  setTimeout(() => {
    if (win && !win.isDestroyed() && !win.isVisible() && !hidden) win.show();
  }, 3000); // some GPUs never report ready
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('did-start-loading', () => {
    editing = false;
  });
  // on Windows isFullScreen() can still report the old state while its own event fires: each event says what it means,
  // and the state is read again once the window has settled
  const send = (o = {}) =>
    win &&
    !win.isDestroyed() &&
    win.webContents.send('win:state', {
      max: win.isMaximized() && !win.isFullScreen(),
      full: win.isFullScreen(),
      mini: !!miniFrom,
      min: win.isMinimized(),
      ...o,
    });
  let settle = 0;
  const state = (o) => {
    send(o);
    clearTimeout(settle);
    settle = setTimeout(() => send(), 250);
  };
  win.on('maximize', () => state({ max: true }));
  win.on('unmaximize', () => state({ max: false }));
  // (minimised: the page is told, and draws nothing until the window is back — the space's energy saving is this)
  win.on('minimize', () => send({ min: true }));
  win.on('restore', () => send({ min: false }));
  win.on('enter-full-screen', () => state({ full: true }));
  win.on('leave-full-screen', () => state({ full: false }));
  win.on('resize', () => state());
  win.on('close', (e) => {
    if (settings.closeToTray && !quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  const contents = win.webContents;
  const owner = contents.id;
  contents.once('destroyed', () => {
    translation.cancel(contents);
    chatgpt.cancel();
    void cancelOwnedExports(owner);
  });
  win.on('closed', () => {
    win = null;
    // (the desktop lyrics go with the main window — the app is closing, not hiding in the tray — and leave their setting
    // as it is for the next start; they used to stay on the screen, keeping the app running, 4.0.0-alpha.23)
    desk.close();
  });
  win.loadFile(path.join(__dirname, '..', 'dist-app', 'index.html'));
  // the lyrics on the desktop, if they were left open (electron/desk.cjs)
  desk.init({ settings: () => settings, save: (p) => saveSettings(p), main: () => win });
}

Menu.setApplicationMenu(
  Menu.buildFromTemplate([
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
  ]),
);

/* ---------- window buttons and settings ---------- */
// the taskbar preview's buttons (Windows): previous, play / pause, next. Their pictures are drawn here, in the colour the
// taskbar's own icons take — dark on a light taskbar, white on a dark one (white alone vanished on the light preview) —
// with smooth edges (each pixel's cover worked out from 4 × 4 samples). `ink`: 'dark' or 'light' for another place (the
// tray's menu, in the app's theme); without it, the taskbar's.
function thumbIcon(kind, ink) {
  const N = 32,
    S = 4,
    dark = ink ? ink === 'dark' : !nativeTheme.shouldUseDarkColorsForSystemIntegratedUI,
    rgb = dark ? [0x22, 0x1d, 0x33] : [0xff, 0xff, 0xff];
  // (the shapes, in 32-pixel units)
  const inRect = (x, y, x0, y0, x1, y1) => x >= x0 && x < x1 && y >= y0 && y < y1;
  const inTri = (x, y, x0, x1, dir) => {
    if (y < 7 || y >= 25) return false;
    const w = (x1 - x0) * (1 - Math.abs(y - 16) / 9);
    return dir > 0 ? x >= x0 && x < x0 + w : x <= x1 && x > x1 - w;
  };
  const inside = (x, y) => {
    if (kind === 'play') return inTri(x, y, 10, 25, 1);
    if (kind === 'pause') return inRect(x, y, 9, 7, 14, 25) || inRect(x, y, 18, 7, 23, 25);
    if (kind === 'next') return inTri(x, y, 7, 21, 1) || inRect(x, y, 22, 7, 25, 25);
    return inTri(x, y, 11, 25, -1) || inRect(x, y, 7, 7, 10, 25);
  };
  const buf = Buffer.alloc(N * N * 4);
  for (let py = 0; py < N; py++)
    for (let px = 0; px < N; px++) {
      let c = 0;
      for (let j = 0; j < S; j++)
        for (let i = 0; i < S; i++) c += inside(px + (i + 0.5) / S, py + (j + 0.5) / S) ? 1 : 0;
      const a = c / (S * S),
        o = (py * N + px) * 4;
      // (premultiplied BGRA)
      buf[o] = Math.round(rgb[2] * a);
      buf[o + 1] = Math.round(rgb[1] * a);
      buf[o + 2] = Math.round(rgb[0] * a);
      buf[o + 3] = Math.round(255 * a);
    }
  return nativeImage.createFromBitmap(buf, { width: N, height: N, scaleFactor: 2 });
}
let thumbPlaying = false;
function setThumbar() {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
  const send = (op) => () => win && win.webContents.send('media', op);
  try {
    win.setThumbarButtons([
      { tooltip: 'Previous', icon: thumbIcon('prev'), click: send('prev') },
      {
        tooltip: thumbPlaying ? 'Pause' : 'Play',
        icon: thumbIcon(thumbPlaying ? 'pause' : 'play'),
        click: send('toggle'),
      },
      { tooltip: 'Next', icon: thumbIcon('next'), click: send('next') },
    ]);
  } catch (e) {
    /* no taskbar */
  }
}
// (the taskbar turning light or dark: its buttons drawn again in the colour that reads on it)
nativeTheme.on('updated', () => {
  setThumbar();
  setTrayMenu();
});
ipcMain.handle('win:playing', (_e, on) => {
  if (!!on !== thumbPlaying) {
    thumbPlaying = !!on;
    setThumbar();
    setTrayMenu();
  }
});
// the small window: kept on top of every other window in a corner of the screen, so the app stays in the foreground
// (Windows throttles a background app's audio over Bluetooth); the window's size and place before it come back after
let miniFrom = null;
function setMini(on) {
  if (!win || on === !!miniFrom) return;
  if (on) {
    miniFrom = { bounds: win.getNormalBounds(), max: win.isMaximized() };
    const go = () => {
      if (!win || !miniFrom) return;
      if (win.isMaximized()) win.unmaximize();
      win.setMinimumSize(320, 200);
      const wa = screen.getDisplayMatching(win.getBounds()).workArea,
        w = 480,
        h = 300;
      win.setBounds({ x: wa.x + wa.width - w - 20, y: wa.y + wa.height - h - 20, width: w, height: h });
      win.setAlwaysOnTop(true, 'floating');
      win.webContents.send('win:state', { max: false, full: false, mini: true });
    };
    if (win.isFullScreen()) {
      win.once('leave-full-screen', () => setTimeout(go, 50));
      win.setFullScreen(false);
    } else go();
  } else {
    const was = miniFrom;
    miniFrom = null;
    win.setAlwaysOnTop(false);
    win.setMinimumSize(980, 640);
    win.setBounds(was.bounds);
    if (was.max) win.maximize();
    win.webContents.send('win:state', { max: win.isMaximized(), full: false, mini: false });
  }
}
ipcMain.handle('win:op', (_e, op) => {
  if (!win) return null;
  if (op === 'mini') {
    setMini(!miniFrom);
    return { max: win.isMaximized(), full: win.isFullScreen(), mini: !!miniFrom };
  }
  if ((op === 'max' || op === 'full') && miniFrom) setMini(false);
  if (op === 'min') win.minimize();
  else if (op === 'max') win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (op === 'close') win.close();
  else if (op === 'full') win.setFullScreen(!win.isFullScreen());
  return { max: win.isMaximized(), full: win.isFullScreen(), mini: !!miniFrom };
});
ipcMain.handle('lib:resetAll', () => {
  app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--reset-data'), '--reset-data'] });
  app.quit();
});
// What the page reads beside the settings. `hints`: the one-time hints (the online sources' place) — off in an isolated
// profile, a test's or a diagnosis's, where one would stand over what the test clicks; CADENZA_HINTS=1 turns them on.
const hostFacts = () => ({
  platform: process.platform,
  version: app.getVersion(),
  hints: !isolatedProfile || process.env.CADENZA_HINTS === '1',
});
ipcMain.handle('settings:get', () => ({ ...settings, ...hostFacts() }));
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
      await replaceFile(SETTINGS(), next).catch(() => {
        /* read-only profile */
      });
    }
    settingsWriting = null;
  })();
}
const settingsSettled = () => settingsWriting ?? Promise.resolve();
function saveSettings(patch) {
  for (const key of CHOSEN_ONLY) if (Object.hasOwn(patch || {}, key)) explicitLook[key] = patch[key];
  for (const k of Object.keys(patch || {})) if (k in DEFAULTS) settings[k] = patch[k];
  const saved = { ...settings };
  for (const key of CHOSEN_ONLY) if (!Object.hasOwn(explicitLook, key)) delete saved[key];
  writeSettings(JSON.stringify(saved));
  applySettings();
  if (Object.hasOwn(patch || {}, 'rhythmEngine')) library.analysisSettingsChanged();
  if (Object.keys(patch || {}).some((key) => key.startsWith('src'))) online.settingsChanged();
  desk.sync();
  // (the page hears of every change, wherever it was made: the desktop lyrics' own buttons, another window)
  if (win && !win.isDestroyed()) win.webContents.send('settings:pushed', { ...settings });
}
ipcMain.handle('settings:set', (_e, patch) => {
  if (!editing || !fromMain(_e)) {
    patch = { ...patch };
    for (const key of ['mvDark', 'mvBlur', 'mvDesat']) delete patch[key];
  }
  saveSettings(patch);
  if (win) win.setBackgroundColor(bgColor());
  if (hifi && ['audioOut', 'audioDevice'].some((k) => k in (patch || {}))) hifi.apply();
  return { ...settings, ...hostFacts() };
});

/* ---------- exports: the user picks a path, then the page streams positional writes to it ---------- */
ipcMain.handle('save-dialog', async (_e, opts) => {
  if (!fromMain(_e)) return null;
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('videos'), String(opts.defaultPath || 'cadenza')),
    filters: opts.filters,
  });
  if (r.canceled || !r.filePath || !fromMain(_e)) return null;
  if (opts.filters?.some((filter) => filter.extensions?.includes('mp4')))
    chosenExports.set(r.filePath, { owner: _e.sender.id, stamp: await exportStamp(r.filePath) });
  allowed.add(r.filePath);
  return r.filePath;
});
ipcMain.handle('open-write', async (event, p) => {
  const chosen = chosenExports.get(p);
  if (quitting || !fromMain(event) || !chosen || chosen.owner !== event.sender.id)
    throw new Error('not a chosen export path');
  chosenExports.delete(p);
  const task = await openExport(p, chosen.stamp);
  if (quitting || !fromMain(event)) {
    await task.abort();
    throw new Error('export window closed');
  }
  const id = nextId++;
  open.set(id, { task, owner: chosen.owner });
  return id;
});
const exportTask = (event, id) => {
  const f = open.get(id);
  if (!fromMain(event) || !f || f.owner !== event.sender.id) throw new Error('closed export');
  return f;
};
async function cancelOwnedExports(owner) {
  for (const [file, grant] of chosenExports) if (owner == null || grant.owner === owner) chosenExports.delete(file);
  await Promise.allSettled(
    [...open]
      .filter(([, f]) => owner == null || f.owner === owner)
      .map(async ([id, f]) => {
        try {
          f.finalizing ??= f.task.abort();
          await f.finalizing;
        } finally {
          open.delete(id);
        }
      }),
  );
}
ipcMain.handle('write', (event, id, data, pos) => exportTask(event, id).task.write(data, pos));
ipcMain.handle('close', async (event, id) => {
  const f = exportTask(event, id);
  try {
    return await (f.finalizing = f.task.close());
  } finally {
    open.delete(id);
  }
});
ipcMain.handle('abort', async (event, id) => {
  const f = exportTask(event, id);
  try {
    if (f.finalizing) await f.finalizing;
    else await f.task.abort();
  } finally {
    open.delete(id);
  }
});
ipcMain.handle('save-text', async (_e, p, text) => {
  if (!allowed.has(p)) throw new Error('not a chosen path');
  await fs.promises.writeFile(p, text, 'utf8');
});
ipcMain.handle('show-item', (_e, p) => {
  if (allowed.has(p)) shell.showItemInFolder(p);
});

app.on('second-instance', showWin);
app
  .whenReady()
  .then(async () => {
    applySettings();
    if ((await cleanRetiredMusic(app.getPath('userData'))).length)
      console.warn('[profile] retired local data cleanup will be retried');
    await library.start(
      ipcMain,
      () => win,
      settings,
      (event) => editing && fromMain(event),
      fromMain,
    );
    kept = keptStore.createKept(path.join(app.getPath('userData'), 'library', 'kept'));
    keptStore.register(ipcMain, kept, { fromMain, canEdit: (event) => editing && fromMain(event) });
    hifi = audio.start(ipcMain, () => win, settings, library);
    infer = inferHost.start(ipcMain, () => win, { fetch: !isolatedProfile });
    createWindow();
    if (isolatedProfile) return;
    for (const [key, op] of [
      ['MediaPlayPause', 'toggle'],
      ['MediaNextTrack', 'next'],
      ['MediaPreviousTrack', 'prev'],
    ]) {
      try {
        globalShortcut.register(key, () => win && win.webContents.send('media', op));
      } catch (e) {
        /* taken by another app */
      }
    }
  })
  .catch((error) => {
    console.error('[library startup]', error);
    dialog.showErrorBox('Cadenza 无法启动曲库', error.message);
    app.quit();
  });
let libraryClosing = false,
  libraryClosed = false;
app.on('before-quit', (event) => {
  if (libraryClosed) return;
  event.preventDefault();
  if (libraryClosing) return;
  libraryClosing = true;
  quitting = true;
  online.close();
  void Promise.all([library.close(), kept?.settled(), cancelOwnedExports(), settingsSettled()])
    .catch((error) => console.error('[library close]', error))
    .finally(() => {
      libraryClosed = true;
      app.quit();
    });
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => {
  if (!settings.closeToTray) app.quit();
});
app.on('activate', showWin);
