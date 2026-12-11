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
const audio = require('./audio.cjs');
const mediaControls = require('./media-controls.cjs');
const inferHost = require('./inferHost.cjs');
const { createHostCore } = require('./host-core.cjs');
const desk = require('./desk.cjs');
const { cleanRetiredMusic } = require('./cleanup-retired-music.cjs');
const fromMain = (event) =>
  !!win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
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
// What the page reads beside the settings. `hints`: the one-time hints (the online sources' place) — off in an isolated
// profile, a test's or a diagnosis's, where one would stand over what the test clicks; CADENZA_HINTS=1 turns them on.
const hostFacts = () => ({
  platform: process.platform,
  version: app.getVersion(),
  hints: !isolatedProfile || process.env.CADENZA_HINTS === '1',
});
const core = createHostCore({
  ipcMain,
  userData: app.getPath('userData'),
  isolated: isolatedProfile,
  facts: hostFacts,
  send: (channel, data) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  },
  fromMain,
  safeStorage,
  openExternal: (url) => shell.openExternal(url),
  fetch: (...args) => fetch(...args),
  onlineTest,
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
  applied: () => {
    applySettings();
    desk.sync();
  },
  onSet: (patch) => {
    if (win) win.setBackgroundColor(bgColor());
    if (hifi && ['audioOut', 'audioDevice', 'dsdDop'].some((k) => k in patch)) hifi.apply();
  },
});
const { library, settings, saveSettings } = core;
protocol.registerSchemesAsPrivileged([library.scheme]);

let win = null,
  tray = null,
  quitting = false,
  hifi = null,
  /** the system's media controls (media-controls.cjs), while the app keeps them */
  systemMedia = null,
  infer = null;
const allowed = new Set(); // paths the user chose in a save dialog during this session: the only ones we write
const chosenExports = new Map();
const open = new Map();
let nextId = 1;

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
// (the page's ground, --bg and the backdrop's: the window before its first frame and the startup mask's are one colour)
const bgColor = () => (nativeTheme.shouldUseDarkColors ? '#0e0e0e' : '#ffffff');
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
      // (every row has its icon: rows without one set their words off from the others', 2026-12-11)
      { label: w.show, icon: thumbIcon('window', ink), click: showWin },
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
        icon: thumbIcon('quit', ink),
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

// The window keeps one shape, 16 : 10, and is made larger or smaller as a whole: a side dragged alone moves the other
// with it (the listener, 2026-12-08). The small window (setMini) has the same shape; maximised and full screen fill the
// screen as they are.
const WIN_ASPECT = 16 / 10,
  WIN_MIN = { width: 1024, height: 640 };
function createWindow() {
  core.stopEditing();
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: WIN_MIN.width,
    minHeight: WIN_MIN.height,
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
  win.setAspectRatio(WIN_ASPECT);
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
  win.webContents.on('did-start-loading', () => core.stopEditing());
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
    core.pageGone(contents);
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
    // (a window: its outline 2.5 units thick and a filled title band)
    if (kind === 'window') return inRect(x, y, 5, 7, 27, 25) && !inRect(x, y, 7.5, 12, 24.5, 22.5);
    // (power: a ring open at the top, its bar through the gap)
    if (kind === 'quit') {
      const d = Math.hypot(x - 16, y - 17.5);
      const ring = d >= 7 && d < 9.5 && !(y < 14 && Math.abs(x - 16) < 5);
      return ring || inRect(x, y, 14.75, 5.5, 17.25, 16.5);
    }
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
    win.setMinimumSize(WIN_MIN.width, WIN_MIN.height);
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
    await core.start(() => win);
    hifi = audio.start(ipcMain, () => win, settings, library);
    infer = inferHost.start(ipcMain, () => win, { fetch: !isolatedProfile });
    createWindow();
    // (the system's media flyout and lock screen; a test's own profile leaves the machine's alone unless it asks)
    if (!isolatedProfile || process.env.CADENZA_MEDIA_CONTROLS === '1')
      systemMedia = mediaControls.start(ipcMain, () => win, library);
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
  systemMedia?.close();
  void Promise.all([core.close(), cancelOwnedExports()])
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
