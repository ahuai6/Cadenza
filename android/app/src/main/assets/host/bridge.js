// Generated from electron/ipc.contract.cjs by `npm run gen:ipc`: edit the contract, not this file.
// The page's side of the android host: the desktop preload's globals over window.cadenzaTransport.
(() => {
  const T = window.cadenzaTransport;
  const L = (...a) => T.invoke(...a);
  const on = (ch) => (f) => T.on(ch, f);
  // save paths and streamed writes (exports), the window's buttons, the app's settings, the lyrics on the desktop
  window.cadenzaDesktop = Object.freeze({
    saveDialog: (opts) => L('save-dialog', opts),
    openWrite: (path) => L('open-write', path),
    write: (id, data, pos) => L('write', id, data, pos),
    close: (id) => L('close', id),
    abort: (id) => L('abort', id),
    saveText: (path, text) => L('save-text', path, text),
    platform: 'android',
    mediaBase: location.origin + '/cadenza/',
    onMedia: on('media'),
    settings: () => L('settings:get'),
    setSettings: (patch) => L('settings:set', patch),
    setEditing: (on) => L('editing:set', on),
    playing: (on) => L('win:playing', on),
    onSettings: on('settings:pushed'),
    deskFeed: (d) => T.send('desk:feed', d),
    onDeskFeed: on('desk:feed'),
    onDeskState: on('desk:state'),
    deskState: () => L('desk:state'),
    deskOp: (op) => L('desk:op', op),
  });
  // the music library (electron/library.cjs), by id, never by path
  window.cadenzaLib = Object.freeze({
    get: () => L('lib:get'),
    openWorkshopAudio: () => L('lib:openWorkshopAudio'),
    closeWorkshopAudio: (id) => L('lib:closeWorkshopAudio', id),
    addFolder: () => L('lib:addFolder'),
    removeFolder: (d) => L('lib:removeFolder', d),
    rescan: () => L('lib:rescan'),
    retryFailed: () => L('lib:retryFailed'),
    favorite: (id, on) => L('lib:favorite', id, on),
    addToLibrary: (id, on) => L('lib:addToLibrary', id, on),
    trash: (ids) => L('lib:trash', ids),
    playlist: (op, a, b) => L('lib:playlist', op, a, b),
    twin: (id, op, value) => L('lib:twin', id, op, value),
    played: (id) => L('lib:played', id),
    analysis: (id, version) => L('lib:analysis', id, version),
    analysisToken: (id) => L('lib:analysisToken', id),
    saveAnalysis: (id, a, token) => L('lib:saveAnalysis', id, a, token),
    saveLoudness: (id, l, token) => L('lib:saveLoudness', id, l, token),
    analysisFailed: (id, why, token) => L('lib:analysisFailed', id, why, token),
    reanalyze: (ids) => L('lib:reanalyze', ids),
    verified: (id, v, token) => L('lib:verified', id, v, token),
    unverified: (v, quality) => L('lib:unverified', v, quality),
    clearCaches: () => L('lib:clearCaches'),
    resetAll: () => L('lib:resetAll'),
    taskDetails: () => L('lib:taskDetails'),
    nextAnalysis: (version, omit, capability) => L('lib:nextAnalysis', version, omit, capability),
    prioritize: (ids) => L('lib:prioritize', ids),
    drumsFor: (id) => L('lib:drumsFor', id),
    song: (id) => L('lib:song', id),
    setSong: (id, d) => L('lib:setSong', id, d),
    lyrics: (id) => L('lib:lyrics', id),
    lyricSources: (id) => L('lib:lyricSources', id),
    selectLyrics: (id, source) => L('lib:selectLyrics', id, source),
    setLyricTracks: (id, source, tracks) => L('lib:lyricTracks', id, source, tracks),
    useFoundLyrics: (id, item) => L('lib:useFoundLyrics', id, item),
    mutateLyrics: (id, request) => L('lib:mutateLyrics', id, request),
    exportLyrics: (id, text) => L('lib:exportLyrics', id, text),
    clearFilled: (ids) => L('lib:clearFilled', ids),
    writeLyrics: (id, t, target) => L('lib:writeLyrics', id, t, target),
    importLyricsFile: () => L('lib:importLyricsFile'),
    cancelLyricSearch: () => L('lib:cancelLyricSearch'),
    searchLyrics: (q) => L('lib:searchLyrics', q),
    clearMeta: (id, part) => L('lib:clearMeta', id, part),
    instrumental: (id, on) => L('lib:instrumental', id, on),
    editMeta: (id, f) => L('lib:editMeta', id, f),
    setCover: (id, how) => L('lib:setCover', id, how),
    bindMv: (id) => L('lib:bindMv', id),
    onChanged: on('lib:changed'),
    onPatch: on('lib:patch'),
    onProgress: on('lib:progress'),
    onAnalysis: on('lib:analysis'),
    onWake: on('lib:wake'),
    onAnalysisInvalidated: on('lib:analysisInvalidated'),
    onLyricsFound: on('lib:lyricsFound'),
  });
  // what the listener makes and chooses, kept with the library (electron/kept.cjs)
  window.cadenzaKept = Object.freeze({
    start: () => L('kept:start'),
    get: (key) => L('kept:get', key),
    set: (key, value) => L('kept:set', key, value),
    move: (values) => L('kept:move', values),
  });
  // the listener's settings and lists as a backup file (electron/prefs-share.cjs, src/app/backup.ts)
  window.cadenzaBackup = Object.freeze({
    open: () => L('prefs:open'),
    library: () => L('prefs:library'),
    adopt: (o) => L('prefs:adopt', o),
  });
  // the listener's devices kept in step on the local network (electron/device-sync.cjs)
  window.cadenzaSync = Object.freeze({
    state: () => L('sync:state'),
    invite: (on) => L('sync:invite', on === true),
    nearby: () => L('sync:nearby'),
    join: (addr, code) => L('sync:join', addr, code),
    now: () => L('sync:now'),
    remove: (id) => L('sync:remove', id),
    onState: on('sync:state'),
    onApplied: on('sync:applied'),
  });
  // the rhythm engine's networks run natively by the host (electron/infer.cjs): their state, the models' download, one pass
  window.cadenzaInfer = Object.freeze({
    status: () => L('infer:status'),
    download: (repair) => L('infer:download', repair === true),
    cancelDownload: () => L('infer:cancel-download'),
    onProgress: on('infer:progress'),
    run: (op, args) => L('infer:run', op, args),
  });
  // the Hi-Fi output, straight to the device (electron/audio.cjs and native/cadenza-audio)
  window.cadenzaAudio = Object.freeze({
    state: () => L('audio:state'),
    cmd: (o) => L('audio:cmd', o),
    clock: () => L('audio:clock'),
    onEvent: on('audio:ev'),
  });
  // online sources (electron/online.cjs): sign-ins, lists and fetching songs; the page never sees a session or an address
  window.cadenzaOnline = Object.freeze({
    state: () => L('online:state'),
    catalogue: () => L('online:catalogue'),
    pin: (ids) => L('online:pin', ids),
    signIn: (source) => L('online:signIn', source),
    cancelSignIn: (source) => L('online:cancelSignIn', source),
    signOut: (source) => L('online:signOut', source),
    search: (source, q, page) => L('online:search', source, q, page),
    playlists: (source) => L('online:playlists', source),
    playlist: (source, list, offset) => L('online:playlist', source, list, offset),
    discover: (source) => L('online:discover', source),
    home: () => L('online:home'),
    phoneCode: (source, phone) => L('online:phoneCode', source, phone),
    phoneSignIn: (source, phone, code) => L('online:phoneSignIn', source, phone, code),
    take: (source, list, name, follow) => L('online:take', source, list, name, follow),
    syncPreview: (id) => L('online:syncPreview', id),
    syncApply: (id, token) => L('online:syncApply', id, token),
    fetch: (id, token) => L('online:fetch', id, token),
    cancel: (token) => L('online:cancel', token),
    cacheUsage: () => L('online:cacheUsage'),
    clearCache: (keep) => L('online:clearCache', keep),
    keepOffline: (id, on) => L('online:keepOffline', id, on),
    onChanged: on('online:changed'),
    onSignIn: on('online:signIn'),
    onProgress: on('online:progress'),
    onLyrics: on('online:lyrics'),
  });
  // AI translation of lyrics (electron/lyrics-ai): its credentials stay in the main process
  window.cadenzaLyricAI = Object.freeze({
    state: () => L('lyrics-ai:state'),
    signIn: () => L('lyrics-ai:signIn'),
    cancelSignIn: () => L('lyrics-ai:cancelSignIn'),
    signOut: () => L('lyrics-ai:signOut'),
    save: (input) => L('lyrics-ai:save', input),
    remove: (id) => L('lyrics-ai:remove', id),
    models: (id) => L('lyrics-ai:models', id),
    preferences: (input) => L('lyrics-ai:preferences', input),
    translate: (input) => L('lyrics-ai:translate', input),
    cancel: () => L('lyrics-ai:cancel'),
  });
})();
