// Launch an extracted installer payload against an isolated Windows profile: an older profile reset on the first start,
// the listener's data kept across starts, --reset-data clearing what the app keeps and nothing else. (4.0.0 phase 7: the
// portable build is no longer made; this once also opened it on the same profile. From 4.0.0 the first start shows the
// official release's notice before clearing: closed here through UI Automation.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { chromium } = require('playwright');

const payload = process.env.CADENZA_PROFILE_INSTALLER_PAYLOAD;
const scratch = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cadenza-g1-packaged-'));
const profile = path.join(scratch, 'profile');
fs.mkdirSync(profile);
const env = { ...process.env, CADENZA_USER_DATA: profile };
delete env.CADENZA_AUDIO_FAKE;
delete env.CADENZA_NATIVE_MODELS;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
console.log('G1 packaged fixture:', scratch);

async function open(exe, args = []) {
  const portFile = path.join(profile, 'DevToolsActivePort');
  if (fs.existsSync(portFile)) fs.unlinkSync(portFile);
  const child = spawn(exe, ['--remote-debugging-port=0', '--no-sandbox', ...args], {
    env,
    stdio: 'ignore',
    windowsHide: true,
  });
  let code;
  let error;
  child.once('error', (e) => {
    error = e;
  });
  child.once('exit', (exit) => {
    code = exit;
  });
  let browser;
  try {
    for (let i = 0; i < 400; i++) {
      if (error) throw error;
      if (code !== undefined) throw new Error(`The package exited before opening the renderer (${code})`);
      if (fs.existsSync(portFile)) break;
      await wait(100);
    }
    const port = +fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0];
    assert.ok(port > 0);
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
    const context = browser.contexts()[0];
    const page = context.pages()[0] || (await context.waitForEvent('page'));
    await page.waitForFunction(() => window.__cadenza?.lib?.get().loaded === true);
    return page.evaluate(() => ({
      version: window.__cadenza.settings.get().version,
      theme: window.__cadenza.settings.get().theme,
      playlists: window.__cadenza.lib.get().playlists.length,
    }));
  } finally {
    if (browser) {
      const session = await browser.newBrowserCDPSession().catch(() => null);
      await session?.send('Browser.close').catch(() => {});
      await browser.close().catch(() => {});
    }
    for (let i = 0; i < 60 && code === undefined && !error; i++) await wait(100);
    // Terminate only the process tree launched for this freshly created fixture.
    if (code === undefined && child.pid) {
      execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    }
  }
}

/** The official release's first start on an older profile (4.0.0 phase 7, electron/start.cjs): a native notice is shown
 *  first, the profile cleared once it is closed, and the app started again. The notice is closed by its one button
 *  (tests/fixtures/accept-notice.ps1), then the restarted instance is ended so the test opens its own. Only this
 *  payload's processes are touched. Returns the notice's text. */
function acceptNotice(exe) {
  const child = spawn(exe, ['--no-sandbox'], { env, stdio: 'ignore', windowsHide: false });
  const script = path.join(__dirname, 'fixtures', 'accept-notice.ps1');
  let said;
  try {
    said = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Exe', path.resolve(exe)],
      {
        encoding: 'utf8',
        windowsHide: true,
      },
    );
  } catch (e) {
    child.kill();
    throw new Error('The notice did not appear: ' + (e.stderr || e.message));
  }
  // (the notice's instance exits on its own once the profile is cleared; it must not hold this test open)
  child.unref();
  return said;
}
async function endRestarted(exe) {
  // (the restarted instance is not this test's child: found by its path, once the clearing has recorded the release in
  // the profile and the new instance has had time to take it)
  const current = path.join(profile, '.cadenza-data', 'current.json');
  const recorded = () => {
    try {
      return JSON.parse(fs.readFileSync(current, 'utf8')).identity.version === require('../package.json').version;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 300 && !recorded(); i++) await wait(100);
  assert.ok(recorded(), 'the clearing recorded the release');
  await wait(3000);
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Get-Process Cadenza -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${path.resolve(exe).replace(/'/g, "''")}' } | Stop-Process -Force`,
    ],
    { windowsHide: true },
  );
  for (let i = 0; i < 50 && fs.existsSync(path.join(profile, 'lockfile')); i++) await wait(100);
}

test(
  'the installed app resets an older profile, keeps its data, and resets on request',
  { timeout: 240_000 },
  async () => {
    assert.ok(
      payload,
      'Set CADENZA_PROFILE_INSTALLER_PAYLOAD to the extracted Cadenza.exe for the isolated package test',
    );
    const settings = path.join(profile, 'settings.json');
    const cache = path.join(profile, 'library', 'rhythm', 'abc.json.gz');
    const output = path.join(profile, 'user-export.mp4');
    fs.writeFileSync(output, 'external export');
    fs.writeFileSync(settings, JSON.stringify({ theme: 'dark', userSentinel: 'legacy' }));
    const said = acceptNotice(payload);
    assert.match(said, /Cadenza 4\.0/);
    await endRestarted(payload);
    assert.equal(fs.existsSync(settings), false);
    assert.equal((await open(payload)).version, require('../package.json').version);
    assert.equal(fs.existsSync(settings), false);
    fs.writeFileSync(settings, JSON.stringify({ theme: 'light', closeToTray: false }));
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    fs.writeFileSync(cache, 'cache sentinel');
    assert.equal((await open(payload)).theme, 'light');
    assert.equal(fs.readFileSync(cache, 'utf8'), 'cache sentinel');
    assert.equal((await open(payload, ['--reset-data'])).playlists, 0);
    assert.equal(fs.existsSync(cache), false);
    assert.equal(fs.readFileSync(output, 'utf8'), 'external export');
  },
);
