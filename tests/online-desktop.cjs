// The online page end to end in the Electron app, against the stand-in NetEase (tests/fixtures/netease-fake.cjs) on a
// local server: the source turned on in the settings, connecting it by QR code (the stand-in confirms on its third
// poll), the online page in the title bar, a search, a song played (fetched, kept, playing with the platform's lyrics),
// a song the account may not play, the playlists and a playlist's pages, the account in the settings, disconnecting.
// Screenshots in both themes go to the folder given (default tests/.cache/online-shots). Nothing reaches a real
// service: the songs have no covers, and the app is pointed at the stand-in only because it runs unpackaged.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright');
const { identifyBuild, initializeProfile } = require('../electron/profile.cjs');
const { fakeNetease, testKeys, serve } = require('./fixtures/netease-fake.cjs');

const root = path.join(__dirname, '..');
const shots = path.resolve(process.argv[2] || path.join(root, 'tests', '.cache', 'online-shots'));
fs.mkdirSync(shots, { recursive: true });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cadenza-online-desktop-'));
const SECONDS = 24;
const song = path.join(scratch, 'tone.mp3');
execFileSync('ffmpeg', [
  '-hide_banner',
  '-loglevel',
  'error',
  '-f',
  'lavfi',
  '-i',
  `sine=frequency=330:duration=${SECONDS}`,
  '-c:a',
  'libmp3lame',
  '-b:a',
  '160k',
  song,
]);
const audio = fs.readFileSync(song);

async function main() {
  const keys = testKeys();
  const keyFile = path.join(scratch, 'key.pem');
  fs.writeFileSync(keyFile, keys.publicKey);
  // (the stand-in learns its own address once the server listens)
  let fake = null;
  const server = await serve({ fetch: (url, init) => fake.fetch(url, init) });
  const base = `http://127.0.0.1:${server.address().port}`;
  fake = fakeNetease({
    host: base,
    cdn: base + '/cdn',
    privateKey: keys.privateKey,
    seconds: SECONDS,
    audio: () => audio,
    covers: false,
  });

  const profile = path.join(scratch, 'profile');
  fs.mkdirSync(profile);
  initializeProfile(profile, identifyBuild(require('../package.json').version));
  fs.mkdirSync(path.join(profile, 'library'), { recursive: true });
  fs.writeFileSync(
    path.join(profile, 'settings.json'),
    JSON.stringify({ lang: 'zh-Hans', ui: 'classic', rhythmEngine: 'dsp', closeToTray: false, theme: 'light' }),
  );
  const launch = async () => {
    const app = await _electron.launch({
      executablePath: require('electron'),
      args: [root],
      env: {
        ...process.env,
        CADENZA_USER_DATA: profile,
        CADENZA_TEST_NETEASE: base,
        CADENZA_TEST_NETEASE_KEY: keyFile,
      },
    });
    const page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1280, height: 820 }).catch(() => {});
    await page.waitForFunction(() => window.__cadenza?.lib.get().loaded);
    return { app, page };
  };
  const errors = [];
  let { app, page } = await launch();
  try {
    const get = (fn, v) => page.evaluate(fn, v);
    const shot = async (name) => {
      for (const theme of ['light', 'dark']) {
        await get((t) => window.__cadenza.setSettings({ theme: t }), theme);
        await page.waitForTimeout(450);
        await page.screenshot({ path: path.join(shots, `${name}-${theme}.png`) });
      }
    };

    // off by default: no online page
    assert.equal(await page.locator('[data-test=places] [data-page=online]').count(), 0);
    await page.locator('[data-page=settings]').click();
    let source = page.locator('[data-test=source-netease]');
    await source.waitFor();
    await source.locator('[role=switch]').first().check({ force: true });
    await page.locator('[data-test=source-connect]').waitFor();
    await shot('settings-off');
    await page.locator('[data-test=places] [data-page=online]').click();
    await page.locator('[data-test=online-connect]').waitFor();
    await shot('connect');

    // connecting: the code, then (third poll) connected
    await page.locator('[data-test=online-connect]').click();
    const dialog = page.locator('[data-test=online-signin]');
    await dialog.locator('svg').waitFor();
    await shot('qr');
    await page.waitForFunction(() => window.__cadenza.online.get().sources[0]?.status === 'connected', null, {
      timeout: 20000,
    });
    await dialog.waitFor({ state: 'detached' });
    assert.equal(
      await get(() => JSON.stringify(window.__cadenza.online.get()).includes('session-u')),
      false,
      'the page never holds the session',
    );

    // search
    await page.locator('[data-test=online-search]').fill('ids:1,2,3,601,701');
    await page.locator('[data-test=online] [role=listitem]').nth(4).waitFor();
    assert.equal(await page.locator('[data-test=online] [role=listitem][data-protected=true]').count(), 2);
    await shot('search');

    // a song this account may not play says so and does not play
    await page.locator('[data-test=online] [role=listitem]').nth(3).dblclick();
    await page.waitForFunction(() => window.__cadenza.ui.get().toast?.text.includes('不能播放'));
    assert.equal(await get(() => window.__cadenza.player.get().id), null);

    // play: fetched, kept, playing, with the platform's lyrics and their translation laid in
    await page.locator('[data-test=online] [role=listitem]').first().dblclick();
    await page.waitForFunction(() => window.__cadenza.player.get().playing, null, { timeout: 30000 });
    const kept = await get(() => {
      const c = window.__cadenza;
      const id = c.player.get().id;
      const t = c.lib.get().online.find((x) => x.id === id);
      return t && { origin: t.origin, title: t.title, local: c.lib.get().tracks.length };
    });
    assert.deepEqual(kept, { origin: { source: 'netease', tier: 'exhigh' }, title: 'Song 1', local: 0 });
    await page.waitForFunction(() => window.__cadenza.player.get().hasLyrics, null, { timeout: 15000 });
    const lyricText = () => get(() => window.__cadenza.player.get().lyrics?.text || '');
    assert.match(await lyricText(), /一行[\s\S]*A line/, 'the platform translation plays with the lyrics');
    // (an online song is the listener's as much as a library one: its favourite, on its row and in the dock)
    assert.ok((await page.locator('[data-fav]').count()) > 0);
    await page.waitForTimeout(1200);
    await shot('playing');
    const [id1, id2, id3] = await get(() => window.__cadenza.player.get().queue);

    // the listener's own lyrics live with the library: the cache emptied and the song fetched again, they still play
    // (saved the way the app saves lyrics, into the song as the settings say: for an online song, its own lyric file)
    await page.locator('[data-test=titlebar] [data-test=edit-mode]').click();
    await page.waitForFunction(
      () => document.querySelector('[data-test=edit-mode]')?.getAttribute('aria-pressed') === 'true',
    );
    const own = await get(() => window.__cadenza.api.useLyrics('[00:01.00]我的一行\n'));
    assert.equal(own, true);
    assert.ok(fs.existsSync(path.join(profile, 'library', 'online-lyrics', id1, 'Song 1.lrc')));
    await page.waitForFunction(() => /我的一行/.test(window.__cadenza.player.get().lyrics?.text || ''));
    await get(() => window.__cadenza.api.playQueueAt(1));
    await page.waitForFunction(
      (id) => window.__cadenza.player.get().id === id && window.__cadenza.player.get().playing,
      id2,
      {
        timeout: 30000,
      },
    );
    await page.waitForTimeout(1500);
    const cached = path.join(profile, 'online-cache', 'netease', id1 + '.mp3');
    fs.rmSync(cached, { force: true, maxRetries: 20, retryDelay: 250 });
    const hits = fake.state.cdnHits;
    await get(() => window.__cadenza.api.playQueueAt(0));
    await page.waitForFunction(
      (id) => window.__cadenza.player.get().id === id && window.__cadenza.player.get().playing,
      id1,
      {
        timeout: 30000,
      },
    );
    assert.equal(fake.state.cdnHits - hits, 1, 'fetched again');
    await page.waitForFunction(() => /我的一行/.test(window.__cadenza.player.get().lyrics?.text || ''), null, {
      timeout: 15000,
    });

    // a song never fetched, favourited: kept in the favourites (and in the queue) through a restart
    await get((id) => window.cadenzaLib.favorite(id, true), id3);
    await page.waitForFunction((id) => window.__cadenza.lib.get().favorites.includes(id), id3);
    assert.equal(await get((id) => window.__cadenza.lib.get().online.some((t) => t.id === id), id3), false);

    // playlists, a playlist's pages
    await get(() => window.__cadenza.ui.set({ page: 'online' }));
    await page.locator('[data-test=shelves] [data-section=lists]').click();
    await page.locator('[data-test=online-lists] button').first().waitFor();
    assert.equal(await page.locator('[data-test=online-lists] button').count(), 60);
    await shot('lists');
    await page.locator('[data-test=online-lists] button').first().click();
    await page.locator('[data-test=online-more]').waitFor();
    await page.locator('[data-test=online-more]').click();
    await page.waitForFunction(() => !document.querySelector('[data-test=online-more]'));
    await page.evaluate(() => document.querySelector('[data-scroll]')?.scrollTo(0, 0));
    await shot('playlist');

    // a restart: still connected; the favourite and the queue read their online songs again
    await app.close();
    ({ app, page } = await launch());
    await page.waitForFunction(() => window.__cadenza.online.get().sources[0]?.status === 'connected', null, {
      timeout: 15000,
    });
    await page.waitForFunction((id) => window.__cadenza.player.get().queue.includes(id), id3, { timeout: 15000 });
    await get(() => window.__cadenza.ui.set({ page: 'library', section: 'favorites', detail: null }));
    await page.locator('[role=listitem]', { hasText: 'Song 3' }).waitFor();
    await shot('favorites');

    // the account in the settings, then disconnecting
    await page.locator('[data-page=settings]').click();
    source = page.locator('[data-test=source-netease]');
    await source.getByText('测试用户').waitFor();
    await source.scrollIntoViewIfNeeded();
    await shot('settings-connected');
    await source.getByRole('button', { name: '断开连接' }).click();
    await page.waitForFunction(() => window.__cadenza.online.get().sources[0]?.status === 'signed-out');
    assert.deepEqual(errors, []);
    console.log('online desktop: ok, shots in', shots);
  } finally {
    await app.close().catch(() => {});
    server.close();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
main().catch((error) => {
  console.error(error);
  process.exit(1);
});
