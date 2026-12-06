// What the shared main-process code (electron/*.cjs) asks of `require('electron')`, given by the Android host. The
// bundle (android/host/build.mjs) points `electron` here. Only what that code uses on every platform is given; the
// desktop's own pieces (windows, the tray, utility processes) throw if reached, so a missing port shows at once rather
// than doing nothing.
//
// The host fills it in at start (`configure`): the profile's folders, the app's version and language, and the line to
// the app for what only the app can do.
const config = {
  paths: {},
  version: '0.0.0',
  locale: 'en',
  /** a request to the app (channel.cjs request) */
  request: () => Promise.reject(new Error('the host is not connected')),
  /** something told to the page */
  send: () => {},
};
const configure = (o) => Object.assign(config, o);

const notHere = (what) => () => {
  throw new Error(`${what} is not available on Android`);
};

/** The page's requests, answered as Electron's ipcMain answers them. */
const handlers = new Map();
const listeners = new Map();
const ipcMain = {
  handle(channel, f) {
    if (handlers.has(channel)) throw new Error(`a second handler for '${channel}'`);
    handlers.set(channel, f);
  },
  removeHandler: (channel) => handlers.delete(channel),
  on(channel, f) {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(f);
  },
  removeListener: (channel, f) => listeners.get(channel)?.delete(f),
};

/** The one page, as the shared code checks a request's sender against the main window. */
const mainFrame = {};
const webContents = {
  id: 1,
  mainFrame,
  send: (channel, data) => config.send(channel, data),
  isDestroyed: () => false,
};
const mainWindow = { webContents, isDestroyed: () => false };
/** a request's event, as Electron gives it to a handler */
const pageEvent = () => ({ sender: webContents, senderFrame: mainFrame });

const appListeners = new Map();
const app = {
  isPackaged: true,
  getPath(name) {
    const p = config.paths[name];
    if (!p) throw new Error(`no path '${name}' on Android`);
    return p;
  },
  getVersion: () => config.version,
  getLocale: () => config.locale,
  on(event, f) {
    if (!appListeners.has(event)) appListeners.set(event, new Set());
    appListeners.get(event).add(f);
  },
  /** (the host's own: tell the shared code the app is ending, as Electron's events do) */
  emit(event) {
    for (const f of appListeners.get(event) || []) f();
  },
  whenReady: () => Promise.resolve(),
};

/** The library's cadenza:// handler (electron/library.cjs registerProtocol): served by media-server.cjs. */
const schemes = new Map();
const protocol = {
  registerSchemesAsPrivileged() {},
  handle: (scheme, handler) => schemes.set(scheme, handler),
};

/** The system's pickers, opened by the app: a folder (its path in shared storage), a file (a copy the app made readable
 *  here), a place to save. */
const dialog = {
  async showOpenDialog(_win, opts = {}) {
    const paths = await config.request('dialog:open', {
      directory: (opts.properties || []).includes('openDirectory'),
      multiple: (opts.properties || []).includes('multiSelections'),
      filters: opts.filters || [],
    });
    return { canceled: !paths?.length, filePaths: paths || [] };
  },
  async showSaveDialog(_win, opts = {}) {
    const file = await config.request('dialog:save', {
      name: String(opts.defaultPath || '')
        .split(/[\\/]/)
        .pop(),
      filters: opts.filters || [],
    });
    return { canceled: !file, filePath: file || undefined };
  },
  showErrorBox: (title, text) => console.error('[error]', title, text),
};

const shell = {
  openExternal: (url) => config.request('open-url', String(url)),
  trashItem: (file) => config.request('trash', String(file)),
  showItemInFolder: notHere('showing a file in its folder'),
};

module.exports = {
  configure,
  handlers,
  listeners,
  mainWindow,
  pageEvent,
  schemes,
  app,
  ipcMain,
  protocol,
  dialog,
  shell,
  nativeImage: { createFromBuffer: notHere('nativeImage'), createFromBitmap: notHere('nativeImage') },
  BrowserWindow: notHere('BrowserWindow'),
  utilityProcess: { fork: notHere('utilityProcess') },
  screen: {},
};
