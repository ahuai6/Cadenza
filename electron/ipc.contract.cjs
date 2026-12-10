// What the page may ask the desktop for, in one place: each global the preload script puts on the page, each of its
// methods and the channel it goes over. electron/preload.cjs is written from this file (`npm run gen:ipc`: the preload
// runs sandboxed and cannot require it), and a unit test (tests/unit/ipc-contract.test.ts) holds the other two ends to
// it: every channel has its handler in the main process, every handler is here, and each global's methods are the ones
// its type in src/app/bridge.ts declares.
//
// A method is one of:
//   invoke(channel, ...args)  a request answered by ipcMain.handle (args are the names the page passes on)
//   send(channel, ...args)    a message with no answer, to ipcMain.on
//   on(channel)               a subscription to what the main process sends; returns the function that ends it
//   value(expression)         a constant read in the preload itself
// `pass` replaces what is sent for the args (a guard on the page's side, such as a flag forced to a boolean).
//
// Each global and method has a scope: what every platform's host gives (the default), or what only the desktop does
// (`desktop`: the window's own buttons and a file shown in its folder). This is the line a port draws
// (docs/ARCHITECTURE.md, 平台边界): another host gives every method of the default scope, and the page works without
// the desktop's, which bridge.ts declares optional and the unit test holds so. A capability every host gives may still
// be out of reach on one device (no bit-perfect path to this DAC, the overlay permission not granted, no models yet):
// the host says so in its state (AudioApi.state, InferApi.status), never by leaving the method out.
// The lyrics feed (deskFeed) is the host's to show: on the desktop a window of its own, on a phone a floating window
// over other apps.

const invoke = (channel, ...args) => ({ kind: 'invoke', channel, args });
const send = (channel, ...args) => ({ kind: 'send', channel, args });
const on = (channel) => ({ kind: 'on', channel });
const value = (expression) => ({ kind: 'value', expression });
/** only the desktop gives it */
const desktop = (method) => ({ ...method, scope: 'desktop' });

const globals = {
  cadenzaDesktop: {
    type: 'DesktopApi',
    note: "save paths and streamed writes (exports), the window's buttons, the app's settings, the lyrics on the desktop",
    api: {
      saveDialog: invoke('save-dialog', 'opts'),
      openWrite: invoke('open-write', 'path'),
      write: invoke('write', 'id', 'data', 'pos'),
      close: invoke('close', 'id'),
      abort: invoke('abort', 'id'),
      saveText: invoke('save-text', 'path', 'text'),
      showItem: desktop(invoke('show-item', 'path')),
      platform: value('process.platform'),
      // (where the library's covers, audio and models are fetched from: the desktop's own scheme)
      mediaBase: value("'cadenza://'"),
      win: desktop(invoke('win:op', 'op')),
      onWin: desktop(on('win:state')),
      onMedia: on('media'),
      settings: invoke('settings:get'),
      setSettings: invoke('settings:set', 'patch'),
      setEditing: invoke('editing:set', 'on'),
      playing: invoke('win:playing', 'on'),
      // (the system's media controls: what is playing, for Windows' media flyout and lock screen)
      nowPlaying: desktop(send('win:now', 'd')),
      onSettings: on('settings:pushed'),
      // (the lyrics on the desktop, electron/desk.cjs: fed by the main window, read by their own)
      deskFeed: send('desk:feed', 'd'),
      onDeskFeed: on('desk:feed'),
      onDeskState: on('desk:state'),
      deskState: invoke('desk:state'),
      deskOp: invoke('desk:op', 'op'),
    },
  },
  cadenzaLib: {
    type: 'LibApi',
    note: 'the music library (electron/library.cjs), by id, never by path',
    api: {
      get: invoke('lib:get'),
      openWorkshopAudio: invoke('lib:openWorkshopAudio'),
      closeWorkshopAudio: invoke('lib:closeWorkshopAudio', 'id'),
      addFolder: invoke('lib:addFolder'),
      removeFolder: invoke('lib:removeFolder', 'd'),
      rescan: invoke('lib:rescan'),
      retryFailed: invoke('lib:retryFailed'),
      favorite: invoke('lib:favorite', 'id', 'on'),
      addToLibrary: invoke('lib:addToLibrary', 'id', 'on'),
      trash: invoke('lib:trash', 'ids'),
      playlist: invoke('lib:playlist', 'op', 'a', 'b'),
      twin: invoke('lib:twin', 'id', 'op', 'value'),
      played: invoke('lib:played', 'id'),
      analysis: invoke('lib:analysis', 'id', 'version'),
      analysisToken: invoke('lib:analysisToken', 'id'),
      saveAnalysis: invoke('lib:saveAnalysis', 'id', 'a', 'token'),
      saveLoudness: invoke('lib:saveLoudness', 'id', 'l', 'token'),
      analysisFailed: invoke('lib:analysisFailed', 'id', 'why', 'token'),
      reanalyze: invoke('lib:reanalyze', 'ids'),
      verified: invoke('lib:verified', 'id', 'v', 'token'),
      unverified: invoke('lib:unverified', 'v', 'quality'),
      clearCaches: invoke('lib:clearCaches'),
      resetAll: invoke('lib:resetAll'),
      taskDetails: invoke('lib:taskDetails'),
      nextAnalysis: invoke('lib:nextAnalysis', 'version', 'omit', 'capability'),
      prioritize: invoke('lib:prioritize', 'ids'),
      drumsFor: invoke('lib:drumsFor', 'id'),
      song: invoke('lib:song', 'id'),
      setSong: invoke('lib:setSong', 'id', 'd'),
      lyrics: invoke('lib:lyrics', 'id'),
      lyricSources: invoke('lib:lyricSources', 'id'),
      selectLyrics: invoke('lib:selectLyrics', 'id', 'source'),
      setLyricTracks: invoke('lib:lyricTracks', 'id', 'source', 'tracks'),
      useFoundLyrics: invoke('lib:useFoundLyrics', 'id', 'item'),
      mutateLyrics: invoke('lib:mutateLyrics', 'id', 'request'),
      exportLyrics: invoke('lib:exportLyrics', 'id', 'text'),
      clearFilled: invoke('lib:clearFilled', 'ids'),
      writeLyrics: invoke('lib:writeLyrics', 'id', 't', 'target'),
      importLyricsFile: invoke('lib:importLyricsFile'),
      cancelLyricSearch: invoke('lib:cancelLyricSearch'),
      searchLyrics: invoke('lib:searchLyrics', 'q'),
      clearMeta: invoke('lib:clearMeta', 'id', 'part'),
      instrumental: invoke('lib:instrumental', 'id', 'on'),
      editMeta: invoke('lib:editMeta', 'id', 'f'),
      setCover: invoke('lib:setCover', 'id', 'how'),
      bindMv: invoke('lib:bindMv', 'id'),
      onChanged: on('lib:changed'),
      onPatch: on('lib:patch'),
      onProgress: on('lib:progress'),
      onAnalysis: on('lib:analysis'),
      onWake: on('lib:wake'),
      onAnalysisInvalidated: on('lib:analysisInvalidated'),
      onLyricsFound: on('lib:lyricsFound'),
    },
  },
  cadenzaKept: {
    type: 'KeptApi',
    note: 'what the listener makes and chooses, kept with the library (electron/kept.cjs)',
    api: {
      start: invoke('kept:start'),
      get: invoke('kept:get', 'key'),
      set: invoke('kept:set', 'key', 'value'),
      move: invoke('kept:move', 'values'),
    },
  },
  cadenzaBackup: {
    type: 'BackupApi',
    note: "the listener's settings and lists as a backup file (electron/prefs-share.cjs, src/app/backup.ts)",
    api: {
      open: invoke('prefs:open'),
      library: invoke('prefs:library'),
      adopt: invoke('prefs:adopt', 'o'),
    },
  },
  cadenzaSync: {
    type: 'SyncApi',
    note: "the listener's devices kept in step on the local network (electron/device-sync.cjs)",
    api: {
      state: invoke('sync:state'),
      invite: { ...invoke('sync:invite', 'on'), pass: ['on === true'] },
      nearby: invoke('sync:nearby'),
      join: invoke('sync:join', 'addr', 'code'),
      now: invoke('sync:now'),
      remove: invoke('sync:remove', 'id'),
      onState: on('sync:state'),
      onApplied: on('sync:applied'),
    },
  },
  cadenzaInfer: {
    type: 'InferApi',
    note: "the rhythm engine's networks run natively by the host (electron/infer.cjs): their state, the models' download, one pass",
    api: {
      status: invoke('infer:status'),
      download: { ...invoke('infer:download', 'repair'), pass: ['repair === true'] },
      cancelDownload: invoke('infer:cancel-download'),
      onProgress: on('infer:progress'),
      run: invoke('infer:run', 'op', 'args'),
    },
  },
  cadenzaAudio: {
    type: 'AudioApi',
    note: 'the Hi-Fi output, straight to the device (electron/audio.cjs and native/cadenza-audio)',
    api: {
      state: invoke('audio:state'),
      cmd: invoke('audio:cmd', 'o'),
      clock: invoke('audio:clock'),
      onEvent: on('audio:ev'),
    },
  },
  cadenzaOnline: {
    type: 'OnlineApi',
    note: 'online sources (electron/online.cjs): sign-ins, lists and fetching songs; the page never sees a session or an address',
    api: {
      state: invoke('online:state'),
      catalogue: invoke('online:catalogue'),
      pin: invoke('online:pin', 'ids'),
      signIn: invoke('online:signIn', 'source'),
      cancelSignIn: invoke('online:cancelSignIn', 'source'),
      signOut: invoke('online:signOut', 'source'),
      search: invoke('online:search', 'source', 'q', 'page'),
      playlists: invoke('online:playlists', 'source'),
      playlist: invoke('online:playlist', 'source', 'list', 'offset'),
      discover: invoke('online:discover', 'source'),
      home: invoke('online:home'),
      phoneCode: invoke('online:phoneCode', 'source', 'phone'),
      phoneSignIn: invoke('online:phoneSignIn', 'source', 'phone', 'code'),
      take: invoke('online:take', 'source', 'list', 'name', 'follow'),
      syncPreview: invoke('online:syncPreview', 'id'),
      syncApply: invoke('online:syncApply', 'id', 'token'),
      fetch: invoke('online:fetch', 'id', 'token'),
      cancel: invoke('online:cancel', 'token'),
      cacheUsage: invoke('online:cacheUsage'),
      clearCache: invoke('online:clearCache', 'keep'),
      keepOffline: invoke('online:keepOffline', 'id', 'on'),
      onChanged: on('online:changed'),
      onSignIn: on('online:signIn'),
      onProgress: on('online:progress'),
      onLyrics: on('online:lyrics'),
    },
  },
  cadenzaLyricAI: {
    type: 'LyricAiApi',
    note: 'AI translation of lyrics (electron/lyrics-ai): its credentials stay in the main process',
    api: {
      state: invoke('lyrics-ai:state'),
      signIn: invoke('lyrics-ai:signIn'),
      cancelSignIn: invoke('lyrics-ai:cancelSignIn'),
      signOut: invoke('lyrics-ai:signOut'),
      save: invoke('lyrics-ai:save', 'input'),
      remove: invoke('lyrics-ai:remove', 'id'),
      models: invoke('lyrics-ai:models', 'id'),
      preferences: invoke('lyrics-ai:preferences', 'input'),
      translate: invoke('lyrics-ai:translate', 'input'),
      cancel: invoke('lyrics-ai:cancel'),
    },
  },
};

/** The preload script, as written from the contract. */
function preloadSource() {
  const out = [
    '// Generated from electron/ipc.contract.cjs by `npm run gen:ipc`: edit the contract, not this file.',
    "const { contextBridge, ipcRenderer } = require('electron');",
    'const on = (ch) => (f) => {',
    '  const h = (_e, d) => f(d);',
    '  ipcRenderer.on(ch, h);',
    '  return () => ipcRenderer.removeListener(ch, h);',
    '};',
    'const L = (...a) => ipcRenderer.invoke(...a);',
  ];
  for (const [name, g] of Object.entries(globals)) {
    out.push(`// ${g.note}`, `contextBridge.exposeInMainWorld('${name}', {`);
    for (const [key, m] of Object.entries(g.api)) {
      const params = `(${(m.args || []).join(', ')})`,
        sent = (m.pass || m.args || []).map((a) => ', ' + a).join('');
      if (m.kind === 'invoke') out.push(`  ${key}: ${params} => L('${m.channel}'${sent}),`);
      else if (m.kind === 'send') out.push(`  ${key}: ${params} => ipcRenderer.send('${m.channel}'${sent}),`);
      else if (m.kind === 'on') out.push(`  ${key}: on('${m.channel}'),`);
      else out.push(`  ${key}: ${m.expression},`);
    }
    out.push('});');
  }
  return out.join('\n') + '\n';
}

/** What another platform's host says where the desktop reads a constant in its preload (`value` methods). */
const hostValues = {
  android: { platform: "'android'", mediaBase: "location.origin + '/cadenza/'" },
};

/** The page's side of a host that is not Electron: the same globals the preload gives, each request and message sent
 *  over the host's transport (`window.cadenzaTransport`: invoke, send, on), which the host puts on the page before this.
 *  The desktop's own methods are left out; `values` gives what the host says in place of the preload's constants. */
function pageBridgeSource(host) {
  const values = hostValues[host];
  const out = [
    '// Generated from electron/ipc.contract.cjs by `npm run gen:ipc`: edit the contract, not this file.',
    `// The page's side of the ${host} host: the desktop preload's globals over window.cadenzaTransport.`,
    '(() => {',
    '  const T = window.cadenzaTransport;',
    '  const L = (...a) => T.invoke(...a);',
    '  const on = (ch) => (f) => T.on(ch, f);',
  ];
  for (const [name, g] of Object.entries(globals)) {
    if (g.scope === 'desktop') continue;
    out.push(`  // ${g.note}`, `  window.${name} = Object.freeze({`);
    for (const [key, m] of Object.entries(g.api)) {
      if (m.scope === 'desktop') continue;
      const params = `(${(m.args || []).join(', ')})`,
        sent = (m.pass || m.args || []).map((a) => ', ' + a).join('');
      if (m.kind === 'invoke') out.push(`    ${key}: ${params} => L('${m.channel}'${sent}),`);
      else if (m.kind === 'send') out.push(`    ${key}: ${params} => T.send('${m.channel}'${sent}),`);
      else if (m.kind === 'on') out.push(`    ${key}: on('${m.channel}'),`);
      else {
        if (!(key in values)) throw new Error(`the ${host} host gives no value for ${name}.${key}`);
        out.push(`    ${key}: ${values[key]},`);
      }
    }
    out.push('  });');
  }
  out.push('})();');
  return out.join('\n') + '\n';
}

module.exports = { globals, preloadSource, hostValues, pageBridgeSource };
