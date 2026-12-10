// The system's media controls on Windows (electron/media-controls.cjs, cadenza-audio --media-controls): the song the
// app plays shows in the system's media sessions with its words, status and place, and the system's buttons and seek
// bar move the player. Read and pressed through Windows' own session manager (tests/gsmtc.ps1), as the media flyout
// does. Needs the audio program built (npm run build:native) and a Windows desktop session.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { identifyBuild, initializeProfile } = require('../electron/profile.cjs');

const ROOT = path.resolve(__dirname, '..');
if (process.platform !== 'win32') {
  console.log('skip media controls: Windows only');
  process.exit(0);
}
// (a build run from the source has no app identity of its own: the system names its session after the program)
const SESSION = 'cadenza-audio.exe';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cadenza-media-controls-'));
const music = path.join(scratch, 'music');
const prof = path.join(scratch, 'profile');
const rate = 48000;
const SECONDS = 20;
fs.mkdirSync(music);
for (let i = 0; i < 3; i++) {
  const size = SECONDS * rate * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF');
  wav.writeUInt32LE(size + 36, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  for (let n = 0; n < size / 2; n++)
    wav.writeInt16LE(Math.round(2000 * Math.sin((2 * Math.PI * (440 + 110 * i) * n) / rate)), 44 + n * 2);
  fs.writeFileSync(path.join(music, `Song ${i}.wav`), wav);
}
fs.mkdirSync(prof);
initializeProfile(prof, identifyBuild(require('../package.json').version));
fs.mkdirSync(path.join(prof, 'library'), { recursive: true });
fs.writeFileSync(
  path.join(prof, 'library', 'db.json'),
  JSON.stringify({ version: 1, folders: [music], tracks: {}, favorites: [], playlists: [], overrides: {} }),
);
fs.writeFileSync(
  path.join(prof, 'settings.json'),
  JSON.stringify({ lang: 'en', rhythmEngine: 'dsp', audioOut: 'standard', closeToTray: false }),
);

const gsmtc = (...args) =>
  execFileSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'gsmtc.ps1'), SESSION, ...args],
    { encoding: 'utf8' },
  ).trim();
const sessions = () => JSON.parse(gsmtc('read') || '[]');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** waits for the system's view of the session to satisfy `ok` */
async function seen(ok, what) {
  let last;
  for (let i = 0; i < 40; i++) {
    last = sessions();
    if (ok(last)) return last;
    await sleep(250);
  }
  throw new Error(`${what}: the system shows ${JSON.stringify(last)}`);
}

(async () => {
  const app = await _electron.launch({
    executablePath: require(path.join(ROOT, 'node_modules', 'electron')),
    args: [ROOT, '--no-sandbox'],
    env: { ...process.env, CADENZA_USER_DATA: prof, CADENZA_MEDIA_CONTROLS: '1' },
  });
  try {
    const win = await app.firstWindow();
    const errors = [];
    win.on('pageerror', (e) => errors.push(e.message));
    const wait = (fn, a) => win.waitForFunction(fn, a, { timeout: 15000 });
    const run = (fn, a) => win.evaluate(fn, a);
    await wait(() => !!window.__cadenza?.pauseAnalysis);
    await run(() => window.__cadenza.pauseAnalysis(true, 'media controls fixture'));
    await wait(() => window.__cadenza.lib.get().tracks.length === 3);

    // at start: the song the dock shows, paused, or no session when it shows none
    const first = await run(() => window.__cadenza.api.player.get().id);
    if (first) await seen((x) => x[0]?.status === 'Paused', 'the dock showing a song at start');
    else await seen((x) => x.length === 0, 'nothing selected at start');
    console.log(`pass at start: ${first ? 'the selected song shown paused' : 'no session'}`);

    await run(() => {
      const { api, lib } = window.__cadenza;
      const ids = [...lib.get().tracks].sort((a, b) => a.file.localeCompare(b.file)).map((t) => t.id);
      return api.playIds(ids, 0);
    });
    await wait(() => window.__cadenza.api.playback.get().phase === 'playing');
    let s = await seen((x) => x[0]?.status === 'Playing' && x[0].title === 'Song 0', 'playing the first song');
    assert.ok(Math.abs(s[0].end - SECONDS) < 0.5, `the song's length: ${s[0].end}`);
    assert.equal(s[0].next, true);
    assert.equal(s[0].prev, true);
    console.log('pass playing: title, status, length and buttons shown');

    // the system's pause and play: the player follows; a second pause changes nothing
    gsmtc('pause');
    await wait(() => !window.__cadenza.api.player.get().intent);
    await seen((x) => x[0]?.status === 'Paused', 'after the system paused');
    gsmtc('pause');
    await sleep(600);
    assert.equal(await run(() => window.__cadenza.api.player.get().intent), false, 'pause twice stays paused');
    gsmtc('play');
    await wait(() => window.__cadenza.api.player.get().intent);
    await seen((x) => x[0]?.status === 'Playing', 'after the system played');
    console.log('pass pause and play from the system');

    // the system's seek bar
    gsmtc('seek', '12');
    await wait(() => Math.abs(window.__cadenza.api.playback.time() - 12) < 1.5);
    await seen((x) => x[0] && Math.abs(x[0].position - 12) < 1.5, 'after the system sought');
    console.log('pass seek from the system');

    // the next song: the system shows it
    gsmtc('next');
    await wait(() => window.__cadenza.api.playback.get().index === 1);
    await seen((x) => x[0]?.title === 'Song 1', 'after the system skipped');
    console.log('pass next from the system: the new song shown');

    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }
  // the app gone: its session goes with it
  await seen((s) => s.length === 0, 'after the app closed');
  console.log('pass closed: the session left with the app');
  fs.rmSync(scratch, { recursive: true, force: true });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
