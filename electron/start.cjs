// Where the desktop app starts: the profile is made ready before anything opens it, then the app itself (main.cjs).
// The official 4.0.0 starts from nothing (user decision, 2026-12-04): its first start clears everything earlier builds
// kept — the profile, the installer's update cache, the predecessor app's directory — but tells the listener first.
// The notice is shown alone, the clearing done once it is closed, and the app started again on the cleared profile.
const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { profileRoot, identifyBuild, initializeProfile, clearingAhead, clearOutside } = require('./profile.cjs');

// (in each of the interface's languages: the profile's own settings, which name the language, are what is cleared)
const NOTICE = {
  'zh-Hans': {
    message: 'Cadenza 4.0 从头开始',
    detail:
      '以前的版本留下的音乐库、歌单、设置和下载的内容会被清除，之后需要重新添加存放音乐的文件夹。电脑上的音乐文件不受影响。',
    go: '继续',
  },
  'zh-Hant': {
    message: 'Cadenza 4.0 從頭開始',
    detail:
      '以前的版本留下的音樂庫、歌單、設定和下載的內容會被清除，之後需要重新加入存放音樂的資料夾。電腦上的音樂檔案不受影響。',
    go: '繼續',
  },
  en: {
    message: 'Cadenza 4.0 starts fresh',
    detail:
      'The library, playlists, settings and downloads left by earlier versions will be cleared. Add your music folders again afterwards. The music files on this computer are not affected.',
    go: 'Continue',
  },
  ja: {
    message: 'Cadenza 4.0 は新しく始まります',
    detail:
      '以前のバージョンのライブラリ、プレイリスト、設定、ダウンロードした内容は消去されます。消去後、音楽のフォルダをもう一度追加してください。このパソコンの音楽ファイルには影響しません。',
    go: '続ける',
  },
  ko: {
    message: 'Cadenza 4.0을 새로 시작합니다',
    detail:
      '이전 버전의 보관함, 재생목록, 설정, 다운로드한 내용이 지워집니다. 이후 음악 폴더를 다시 추가해 주세요. 이 컴퓨터의 음악 파일은 영향을 받지 않습니다.',
    go: '계속',
  },
  es: {
    message: 'Cadenza 4.0 empieza de cero',
    detail:
      'Se borrarán la biblioteca, las listas, los ajustes y las descargas de versiones anteriores. Después, vuelve a añadir tus carpetas de música. Los archivos de música de este equipo no se ven afectados.',
    go: 'Continuar',
  },
};
function noticeWords(root) {
  let lang = '';
  try {
    lang = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).lang || '';
  } catch {
    /* no settings, or not readable: the system's language */
  }
  lang = lang || app.getLocale();
  if (NOTICE[lang]) return NOTICE[lang];
  if (/^zh-(TW|HK|MO|Hant)/i.test(lang)) return NOTICE['zh-Hant'];
  return NOTICE[lang.slice(0, 2)] || (lang.startsWith('zh') ? NOTICE['zh-Hans'] : NOTICE.en);
}

function failed(error) {
  console.error('Cadenza profile initialization:', error);
  dialog.showErrorBox(
    'Cadenza 无法初始化应用数据',
    '请关闭正在占用资料的程序，处理提示中的路径或文件，然后重新启动。\n\n' + error.message,
  );
  process.exit(1);
}

app.setName('Cadenza');
let root, next;
try {
  root = profileRoot(app);
  app.setPath('userData', root);
  app.setPath('sessionData', root);
  // Use the legacy profile root as the lock namespace too, so a running 3.6.0 also prevents a reset.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    process.exit(0);
  }
  next = identifyBuild(app.getVersion());
} catch (error) {
  failed(error);
}

// What earlier builds left outside the profile root. A test's own profile (CADENZA_USER_DATA) never reaches them.
// (%LOCALAPPDATA% is taken beside the app data folder when that was moved — a test's — so a test never clears the
// machine's own)
function outsideTraces() {
  if (process.env.CADENZA_USER_DATA) return [];
  const appData = app.getPath('appData'),
    same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(),
    local = same(appData, process.env.APPDATA) ? process.env.LOCALAPPDATA : path.join(path.dirname(appData), 'Local');
  return [local && path.join(local, 'cadenza-updater'), path.join(appData, 'Lyric Motion')].filter(Boolean);
}
const reset = process.argv.includes('--reset-data');
function prepare(boundary) {
  try {
    // (before the profile's own clearing: interrupted here, the boundary is still ahead and is done again)
    if (boundary) clearOutside(outsideTraces());
    initializeProfile(root, next, { reset, externalModels: process.env.CADENZA_NATIVE_MODELS });
    return true;
  } catch (error) {
    failed(error);
    return false;
  }
}

let ahead = { boundary: false, data: false };
try {
  ahead = clearingAhead(root, next);
} catch (error) {
  failed(error);
}
const predecessor = outsideTraces().some((dir) => path.basename(dir) === 'Lyric Motion' && fs.existsSync(dir));
if (ahead.boundary && (ahead.data || predecessor)) {
  // Once ready, Chromium holds its caches open in the session folder (GPUPersistentCache and the rest) and the profile
  // could not be moved. This instance only shows the notice, so its session lives aside, in the system's temp folder,
  // and without the GPU. (The single-instance lock was taken on the profile root above and stays there.)
  const aside = path.join(app.getPath('temp'), 'Cadenza-notice');
  app.setPath('userData', aside);
  app.setPath('sessionData', aside);
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const w = noticeWords(root);
    // (closed by its button, Esc or the window's own close: each is the listener having read it)
    await dialog.showMessageBox({
      type: 'info',
      title: 'Cadenza',
      message: w.message,
      detail: w.detail,
      buttons: [w.go],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (prepare(true)) {
      // (started again without --reset-data: the profile was just cleared; and the lock let go first, or the new
      // instance would find it still held and quit)
      app.releaseSingleInstanceLock();
      app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--reset-data') });
    }
    app.exit(0);
  });
} else if (prepare(ahead.boundary)) {
  require('./main.cjs');
}
