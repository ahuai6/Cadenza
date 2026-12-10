// The system's media controls on Windows (SMTC: the media flyout, the lock screen, the buttons a headset or another
// device sends). The app's output never goes through a media element Chromium would report to the system, so the
// audio program keeps them in a mode of its own (`cadenza-audio --media-controls`,
// native/cadenza-audio/src/media_controls.rs). This side tells it what the page says is playing, hands it the song's
// cover as a file, and passes its buttons back to the page the way the media keys come.
const { app } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { binPath } = require('./audio.cjs');

/** The installed app's identity (package.json build.appId): its Start menu shortcut carries it, and the system takes
 *  the name and icon it shows from there. A build run from the source has no shortcut and goes without. */
const APP_ID = 'app.cadenza.desktop';
/** how many times the program is brought back after it ends unexpectedly, and how long after */
const RESTARTS = 3;
const RESTART_MS = 2000;

/** A song's words and place as the page tells them (DesktopApi.nowPlaying); null when nothing is selected. */
function start(ipcMain, getWin, library) {
  const none = { close() {} };
  if (process.platform !== 'win32' || !fs.existsSync(binPath())) return none;
  let proc = null,
    closing = false,
    restarts = 0;
  /** the last song and state sent: sent again to a program brought back */
  let song = null,
    state = null,
    /** what the song sent was made from, so the same one is not read and sent again */
    shown = '',
    /** the newest song asked for: an older one whose cover comes later is dropped */
    asked = 0;
  // (two cover files in turn: the program may still be reading the last one when the next song's is written)
  const coverFile = (n) => path.join(app.getPath('temp'), `cadenza-media-cover-${process.pid}-${n % 2}`);
  const write = (o) => {
    if (proc?.stdin.writable) proc.stdin.write(JSON.stringify(o) + '\n');
  };
  const press = (m) => {
    const w = getWin();
    if (w && !w.isDestroyed()) w.webContents.send('media', m);
  };
  function run() {
    const child = spawn(binPath(), ['--media-controls', ...(app.isPackaged ? [APP_ID] : [])], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    proc = child;
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (['play', 'pause', 'next', 'prev'].includes(m.button)) press(m.button);
      else if (Number.isFinite(m.seek)) press({ seek: Math.max(0, m.seek) });
      else if (m.error) console.warn('[media controls]', m.error);
    });
    // (a write to a program that went away: its close handler brings it back)
    child.stdin.on('error', () => {});
    child.on('error', (e) => console.warn('[media controls]', e.message));
    child.once('close', () => {
      if (proc === child) proc = null;
      if (closing || restarts >= RESTARTS) return;
      restarts++;
      setTimeout(() => {
        if (closing || proc) return;
        run();
        if (song) write(song);
        if (state) write(state);
      }, RESTART_MS);
    });
  }
  async function showSong(d) {
    const n = ++asked;
    const pic = await library.pictureFor(d.cover).catch(() => null);
    let cover = pic?.file ?? null;
    if (pic?.data) {
      cover = coverFile(n);
      await fs.promises.writeFile(cover, pic.data).catch(() => (cover = null));
    }
    if (n !== asked || closing) return;
    song = { op: 'song', title: d.title || '', artist: d.artist || '', album: d.album || '', cover };
    write(song);
  }
  ipcMain.on('win:now', (_e, d) => {
    if (!d || typeof d !== 'object' || !d.id) {
      shown = '';
      asked++;
      song = null;
      state = { op: 'state', status: 'closed' };
      write(state);
      return;
    }
    const made = JSON.stringify([d.id, d.title, d.artist, d.album, d.cover]);
    if (made !== shown) {
      shown = made;
      void showSong(d);
    }
    const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
    state = {
      op: 'state',
      status: ['playing', 'paused', 'stopped'].includes(d.status) ? d.status : 'paused',
      position: num(d.position),
      duration: num(d.duration),
      prev: !!d.prev,
      next: !!d.next,
    };
    write(state);
  });
  run();
  return {
    close() {
      closing = true;
      proc?.stdin.end();
      for (const n of [0, 1]) fs.rm(coverFile(n), { force: true }, () => {});
    },
  };
}

module.exports = { start };
