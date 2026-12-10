// The online page end to end in the Electron app, against the stand-in NetEase (tests/fixtures/netease-fake.cjs) on a
// local server: the source turned on in the settings, connecting it by QR code (the stand-in confirms on its third
// poll), the online page in the title bar, a search, a song played (fetched, kept, playing with the platform's lyrics),
// a song the account may not play, the playlists and a playlist's pages, a song played while it arrives (its rhythm read
// as it arrives, a jump past what has arrived), a playlist synced to the library and synced again (a song of the library
// standing for its twin, which version plays, telling them apart), the account in the settings, disconnecting.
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
const { songKey } = require('../electron/online.cjs');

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
  // a song of the library that is the stand-in's Song 3 (its title, an artist, its length): its twin there
  const own = path.join(scratch, 'own');
  fs.mkdirSync(own);
  execFileSync('ffmpeg', [
    ...['-hide_banner', '-loglevel', 'error', '-i', song, '-c', 'copy'],
    ...['-metadata', 'title=Song 3', '-metadata', 'artist=Artist A', path.join(own, 'song3.mp3')],
  ]);
  fs.writeFileSync(
    path.join(profile, 'library', 'db.json'),
    JSON.stringify({
      version: 2,
      folders: [own],
      tracks: {},
      favorites: [],
      playlists: [],
      overrides: {},
      fieldOrigins: {},
      derived: {},
    }),
  );
  fs.writeFileSync(
    path.join(profile, 'settings.json'),
    JSON.stringify({ lang: 'zh-Hans', ui: 'classic', rhythmEngine: 'dsp', closeToTray: false, theme: 'light' }),
  );
  // the answers the lyric services give in this test (made up, by title): Song 2's are found by themselves and play
  // over its source's own (4.0.0 phase 7, the listener's choice); nothing is found for the others
  const answers = path.join(scratch, 'auto-answers.json');
  fs.writeFileSync(
    answers,
    JSON.stringify({
      'Song 2': [
        {
          id: 'qq:2',
          source: 'QQ 音乐',
          title: 'Song 2',
          artist: 'Artist A',
          synced: '[00:01.00]自动的一行',
          translation: '[00:01.00]An auto line',
          format: 'lrc',
          precision: 'line',
          score: 90,
          warnings: [],
          delta: 0.5,
        },
      ],
    }),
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
        CADENZA_TEST_AUTO_LYRICS: answers,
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
    await page.locator('button[data-page=settings]').click();
    let source = page.locator('[data-test=source-netease]');
    await source.waitFor();
    await source.locator('[role=switch]').first().check({ force: true });
    await page.locator('[data-test=source-connect]').waitFor();
    await shot('settings-off');
    await page.locator('[data-test=places] [data-page=online]').click();
    await page.locator('[data-test=online-connect]').waitFor();
    await shot('connect');

    // connecting: the code (kept waiting here), then by phone instead (2026-12-08): a number that is not one is said so,
    // the code texted, a wrong code refused as a refusal (not a sign-in run out), the right one connects
    fake.state.qrHold = true;
    await page.locator('[data-test=online-connect]').click();
    const dialog = page.locator('[data-test=online-signin]');
    await dialog.locator('svg').waitFor();
    await shot('qr');
    await page.locator('[data-test=online-signin-phone]').click();
    const byPhone = page.locator('[data-test=online-signin-by-phone]');
    await byPhone.getByRole('textbox', { name: '手机号' }).fill('123');
    await page.locator('[data-test=online-phone-send]').click();
    await byPhone.getByText('请输入 11 位中国大陆手机号。').waitFor();
    await byPhone.getByRole('textbox', { name: '手机号' }).fill('138 0013 8000');
    await page.locator('[data-test=online-phone-send]').click();
    await byPhone.getByText('验证码已发送，请查看短信。').waitFor();
    assert.match(await page.locator('[data-test=online-phone-send]').textContent(), /秒后可重新发送/);
    assert.deepEqual(fake.state.texted, { 13800138000: '1234' });
    await byPhone.getByRole('textbox', { name: '验证码' }).fill('0000');
    await page.locator('[data-test=online-phone-sign-in]').click();
    await byPhone.getByText('登录没有成功，请检查验证码，或用二维码登录。').waitFor();
    await shot('phone');
    await byPhone.getByRole('textbox', { name: '验证码' }).fill('1234');
    await page.locator('[data-test=online-phone-sign-in]').click();
    await page.waitForFunction(() => window.__cadenza.online.get().sources[0]?.status === 'connected', null, {
      timeout: 20000,
    });
    await byPhone.waitFor({ state: 'detached' });
    fake.state.qrHold = false;
    // (4.0.0) then whether to sync the account's playlists: choosing which, none chosen for the listener; given up here
    // (the playlists are followed one by one further down)
    const syncAsk = page.getByRole('dialog');
    await syncAsk.getByRole('button', { name: '选择歌单' }).click();
    await syncAsk.locator('[data-test=sync-ask-lists] label').first().waitFor();
    assert.ok(
      (await syncAsk.locator('[data-test=sync-ask-lists] label').count()) > 0,
      'the account’s playlists are listed',
    );
    assert.equal(
      await syncAsk.locator('[data-test=sync-ask-go]').isDisabled(),
      true,
      'nothing is chosen for the listener',
    );
    await syncAsk.locator('[data-test=sync-ask-lists] label').first().click();
    assert.equal(await syncAsk.locator('[data-test=sync-ask-go]').isDisabled(), false);
    await shot('sync-pick');
    await syncAsk.getByRole('button', { name: '取消' }).click();
    await syncAsk.waitFor({ state: 'detached' });
    assert.equal(
      await get(() => window.__cadenza.lib.get().playlists.filter((p) => p.link).length),
      0,
      'given up: nothing synced',
    );
    assert.equal(
      await get(() => JSON.stringify(window.__cadenza.online.get()).includes('session-u')),
      false,
      'the page never holds the session',
    );

    // (4.0.0) nothing searched yet: what the source puts forward — its hot chart's first ten songs, one row of its
    // charts, two rows of its recommended playlists, each group opening to all of it; a chart opens as a playlist,
    // its way back named for the search it came from
    const hot = page.locator('[data-test=online-hot] li');
    await hot.nth(9).waitFor();
    assert.equal(await hot.count(), 10);
    assert.equal(await page.locator('[data-test=online-discover] h2').first().textContent(), 'Hot songs');
    const charts = page.locator('[data-test=online-charts] > div');
    const cols = await charts.count();
    assert.ok(cols > 0 && cols < 9, 'one row of the nine charts: ' + cols);
    const picks = page.locator('[data-test=online-picks] > div');
    assert.equal(await picks.count(), Math.min(18, cols * 2), 'two rows of the recommended playlists');
    await shot('discover');
    await page.locator('[data-test=online-discover] section').nth(1).getByRole('button', { name: '查看全部' }).click();
    assert.equal(await charts.count(), 9, 'all the charts');
    await page.locator('[data-test=online-discover] section').nth(1).getByRole('button', { name: '收起' }).click();
    assert.equal(await charts.count(), cols);
    await charts.first().locator('button').click();
    await page.locator('[data-test=online] [role=listitem]').nth(9).waitFor();
    await page.getByRole('button', { name: '搜索' }).first().click();
    await hot.first().waitFor();

    // search
    await page.locator('[data-test=online-search]').fill('ids:1,2,3,601,701');
    await page.locator('[data-test=online] [role=listitem]').nth(4).waitFor();
    assert.equal(await page.locator('[data-test=online] [role=listitem][data-protected=true]').count(), 2);
    await shot('search');

    // (4.0.0-alpha.30.1) a second source on: the page chooses between them, each with its own sign-in; the first
    // keeps its search
    await get(() => window.__cadenza.setSettings({ srcQq: true }));
    // (4.0.0: the sources are the shelves' pills, buttons in a nav, no longer a tab list)
    const tabs = page.locator('[data-test=online-sources]');
    await tabs.waitFor();
    await tabs.getByRole('button', { name: 'QQ 音乐' }).click();
    await page.locator('[data-test=online-connect]').waitFor();
    await shot('sources-qq');
    await tabs.getByRole('button', { name: '网易云音乐' }).click();
    await page.locator('[data-test=online] [role=listitem]').nth(4).waitFor();
    assert.equal(await page.locator('[data-test=online-search]').inputValue(), 'ids:1,2,3,601,701');
    // (2026-12-08) the home page, first among the sources: each signed-in source's playlists under its name, then the
    // songs liked on any of them as one list (QQ Music is not signed in here: only NetEase's)
    await tabs.getByRole('button', { name: '主页' }).click();
    await page.locator('[data-test=online-home-netease] > div').first().waitFor({ timeout: 15000 });
    assert.match(await page.locator('[data-test=online-home]').textContent(), /来自网易云音乐/);
    await page.locator('[data-test=online-home-songs] [role=listitem]').first().waitFor({ timeout: 15000 });
    await shot('home');
    await tabs.getByRole('button', { name: '网易云音乐' }).click();
    await page.locator('[data-test=online] [role=listitem]').nth(4).waitFor();
    await get(() => window.__cadenza.setSettings({ srcQq: false }));
    await tabs.waitFor({ state: 'detached' });

    // a song this account may not play says so and does not play (what was there stays: the library's own song,
    // restored paused at start, 4.0.0-alpha.34)
    const shownBefore = await get(() => window.__cadenza.player.get().id);
    await page.locator('[data-test=online] [role=listitem]').nth(3).dblclick();
    await page.waitForFunction(() => window.__cadenza.ui.get().toast?.text.includes('不能播放'));
    assert.equal(await get(() => window.__cadenza.player.get().id), shownBefore);
    assert.equal(await get(() => window.__cadenza.player.get().playing), false);

    // (2026-12-08) an online song not kept — this one may not even be played — takes the listener's own tags, kept in
    // Cadenza by its identity and shown over what the source says; given up, the source's are shown again
    const listedId = await get(() => window.__cadenza.online.get().found.songs[3]?.id ?? null);
    assert.ok(listedId, 'a listed online song to edit');
    // (edit mode on: the listener's changes are taken only in it)
    await page.keyboard.press('Control+Shift+E');
    const edited = await get(async (id) => {
      const ok = await window.cadenzaLib.editMeta(id, { title: 'My own name', artist: '' });
      const t0 = Date.now();
      while (!window.__cadenza.lib.get().onlineTags?.[id] && Date.now() - t0 < 5000)
        await new Promise((r) => setTimeout(r, 50));
      return { ok, tags: window.__cadenza.lib.get().onlineTags?.[id] ?? null };
    }, listedId);
    assert.ok(edited.ok && edited.tags?.title === 'My own name', 'online tags kept: ' + JSON.stringify(edited));
    await page.locator('[data-test=online]').getByText('My own name').first().waitFor();
    const restored = await get(async (id) => {
      const ok = await window.cadenzaLib.clearMeta(id, 'tags');
      const t0 = Date.now();
      while (window.__cadenza.lib.get().onlineTags?.[id] && Date.now() - t0 < 5000)
        await new Promise((r) => setTimeout(r, 50));
      return { ok, left: window.__cadenza.lib.get().onlineTags?.[id] ?? null };
    }, listedId);
    assert.ok(restored.ok && !restored.left, 'online tags given up: ' + JSON.stringify(restored));
    await page.keyboard.press('Control+Shift+E');

    // play: fetched, kept, playing, with the platform's lyrics and their translation laid in
    await page.locator('[data-test=online] [role=listitem]').first().dblclick();
    await page.waitForFunction(() => window.__cadenza.player.get().playing, null, { timeout: 30000 });
    // (it may begin while it arrives, 4.0.0-alpha.28: what is kept is read once all of it is here)
    await page.waitForFunction(
      () => {
        const c = window.__cadenza;
        const t = c.lib.get().online.find((x) => x.id === c.player.get().id);
        return t && !t.origin.arriving;
      },
      null,
      { timeout: 30000 },
    );
    const kept = await get(() => {
      const c = window.__cadenza;
      const id = c.player.get().id;
      const t = c.lib.get().online.find((x) => x.id === id);
      return t && { origin: t.origin, title: t.title, local: c.lib.get().tracks.length };
    });
    // (the library's songs are its own one, Song 3's twin: a kept online song is not one of them)
    assert.deepEqual(kept, { origin: { source: 'netease', tier: 'exhigh' }, title: 'Song 1', local: 1 });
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
    // a copy of its lyrics saved as a file: named for the song, and made the lyrics it plays (4.0.0 phase 7: it was
    // "lyrics.lrc", of no use to the song)
    {
      const copy = path.join(profile, 'exported.lrc');
      await app.evaluate(({ dialog }, file) => {
        dialog.showSaveDialog = async (_win, o) => {
          globalThis.__savedAs = o.defaultPath;
          return { canceled: false, filePath: file };
        };
      }, copy);
      const kept = '[00:01.00]存下的一行\n';
      const done = await get(([id, text]) => window.cadenzaLib.exportLyrics(id, text), [id1, kept]);
      assert.equal(done, 'bound');
      assert.match(await app.evaluate(() => globalThis.__savedAs), /^(?:.+ - )?Song 1\.lrc$/);
      assert.equal(fs.readFileSync(copy, 'utf8').replace(/^﻿/, ''), kept);
      const own = fs.readFileSync(path.join(profile, 'library', 'online-lyrics', id1, 'Song 1.lrc'), 'utf8');
      assert.equal(own.replace(/^﻿/, ''), kept);
      const sources = await get((id) => window.cadenzaLib.lyricSources(id), id1);
      assert.equal(sources.primary, 'sidecar:lrc');
      // its source's translation, listed apart, chosen: the translation the main line, the original under it
      // (4.0.0 phase 7: it played alone)
      assert.equal(await get((id) => window.__cadenza.api.switchLyricSource(id, 'platform:translation'), id1), true);
      const played = await get(() => window.__cadenza.player.get().lyrics?.text || '');
      assert.match(played, /^\[00:01\.00\]A line\r?\n\[00:01\.00\]一行/m, played);
    }
    await get(() => window.__cadenza.api.useLyrics('[00:01.00]我的一行\n'));
    await page.waitForFunction(() => /我的一行/.test(window.__cadenza.player.get().lyrics?.text || ''));
    await get(() => window.__cadenza.api.playQueueAt(1));
    await page.waitForFunction(
      (id) => window.__cadenza.player.get().id === id && window.__cadenza.player.get().playing,
      id2,
      {
        timeout: 30000,
      },
    );
    // its lyrics found by themselves: kept in the profile, a new revision for a panel open on it, and played over the
    // source's own, with their translation
    await page.waitForFunction(
      () => /自动的一行[\s\S]*An auto line/.test(window.__cadenza.player.get().lyrics?.text || ''),
      null,
      {
        timeout: 15000,
      },
    );
    assert.equal((await get((id) => window.cadenzaLib.lyricSources(id), id2)).primary, 'auto:lrc');
    assert.ok(fs.existsSync(path.join(profile, 'library', 'auto-lyrics', id2, 'lyrics.lrc')));
    assert.ok(
      (await get((id) => window.__cadenza.lib.get().online.find((t) => t.id === id)?.lyricsRevision, id2)) > 1,
      'a new lyrics revision',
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
    // (fetched again: by one request or more — 4.0.0-alpha.28 fetches by ranges, as readers wait)
    assert.ok(fake.state.cdnHits - hits >= 1, 'fetched again');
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

    // a playlist synced to the library as the listener asks (4.0.0-alpha.34): its own menu on the online page. Song 3
    // is a song of the library: the playlist holds that one, and the source's Song 3 is its twin.
    const key = (n) => songKey('netease', String(n));
    fake.state.trackIds = [1, 2, 3, 4, 5];
    await get(() => window.__cadenza.online.set({ view: { ...window.__cadenza.online.get().view, list: null } }));
    await page.waitForFunction(() => window.__cadenza.lib.get().tracks.some((t) => t.title === 'Song 3'), null, {
      timeout: 30000,
    });
    const card = page.locator('[data-test=online-lists] button').first();
    await card.waitFor();
    const listName = (await card.locator('b').textContent()).trim();
    await card.click({ button: 'right' });
    await shot('list-menu');
    await page.getByRole('menuitem', { name: '同步到音乐库' }).click();
    const followed = () => page.evaluate(() => window.__cadenza.lib.get().playlists.find((p) => p.link));
    await page.waitForFunction(() => window.__cadenza.lib.get().playlists.some((p) => p.link), null, {
      timeout: 15000,
    });
    const local3 = await get(() => window.__cadenza.lib.get().tracks.find((t) => t.title === 'Song 3')?.id);
    assert.ok(local3, 'the library has its own Song 3');
    let p = await followed();
    assert.equal(p.name, listName);
    assert.deepEqual(p.tracks, [key(1), key(2), local3, key(4), key(5)]);
    assert.deepEqual(await get((id) => window.__cadenza.lib.get().twins[id], local3), { online: key(3) });
    // the library's playlists: the followed one under its source's name
    await get(() => window.__cadenza.ui.set({ page: 'library', section: 'playlists', detail: null }));
    await page.locator('[data-test=playlists-followed]').waitFor();
    assert.match(await page.locator('[data-test=playlists-followed] h2').textContent(), /来自网易云音乐/);
    await shot('followed');

    // the listener removes Song 2 in the library; the source drops Song 5 and lists Song 9 after Song 3
    await get(([id, k]) => window.cadenzaLib.playlist('remove', id, [k]), [p.id, key(2)]);
    fake.state.trackIds = [1, 2, 3, 9, 4];
    await page.locator('[data-test=playlists-followed] button', { hasText: listName }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '立即同步' }).click();
    const ask = page.getByRole('dialog');
    await ask.waitFor();
    const said = await ask.textContent();
    assert.match(said, /新增了 1 首：Song 9/);
    assert.match(said, /移除了 1 首：Song 5/);
    await shot('sync-ask');
    await ask.getByRole('button', { name: '同步' }).click();
    await page.waitForFunction(
      (k) =>
        window.__cadenza.lib
          .get()
          .playlists.find((p) => p.link)
          ?.tracks.includes(k),
      key(9),
      { timeout: 15000 },
    );
    p = await followed();
    // Song 2 stays removed (the listener's), Song 9 comes in after Song 3 (the library's), Song 5 goes
    assert.deepEqual(p.tracks, [key(1), local3, key(9), key(4)]);

    // which version plays: the library's file by default, the source's when chosen (the entry stays the library song)
    await page.locator('[data-test=playlists-followed] button', { hasText: listName }).click();
    const row3 = page.locator('[role=listitem]', { hasText: 'Song 3' }).first();
    await row3.waitFor();
    await row3.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '播放版本' }).hover();
    await shot('version-menu');
    // (4.1.0: switching the theme for the two screenshots can make the browser hit-test the still pointer again and
    // send a pointerout, which closes the submenu as a pointer leaving it would; the listener's hand is back on the item)
    await page.getByRole('menuitem', { name: '播放版本' }).hover();
    await page.getByRole('menuitem', { name: '网易云音乐' }).click();
    await page.waitForFunction((id) => window.__cadenza.lib.get().twins[id]?.version === 'online', local3);
    const hits3 = fake.state.cdnHits;
    await get((id) => window.__cadenza.api.playIds([id], 0), local3);
    await page.waitForFunction(
      (id) => window.__cadenza.player.get().id === id && window.__cadenza.player.get().playing,
      local3,
      { timeout: 30000 },
    );
    assert.ok(fake.state.cdnHits > hits3, "the source's Song 3 was fetched to play in the library song's place");
    await get(() => window.__cadenza.player.get().playing && window.__cadenza.api.toggle());

    // told apart: the followed playlist holds the source's Song 3 again, and they are not paired on the next sync
    await row3.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '不是同一首' }).click();
    await page.waitForFunction((id) => !window.__cadenza.lib.get().twins[id], local3);
    p = await followed();
    assert.deepEqual(p.tracks, [key(1), key(3), key(9), key(4)]);
    await get(() => window.__cadenza.ui.set({ page: 'library', section: 'playlists', detail: null }));
    await page.locator('[data-test=playlists-followed] button', { hasText: listName }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '立即同步' }).click();
    await page.waitForTimeout(1500);
    p = await followed();
    assert.deepEqual(p.tracks, [key(1), key(3), key(9), key(4)]);
    // (2026-12-08) the listener says they are one after all: the library's song leads, the source's is its version, what
    // they were told apart by is forgotten; two songs from one place are never one
    const merged = await get(
      async ([a, b]) => {
        const ok = await window.cadenzaLib.twin([a, b], 'merge');
        const t0 = Date.now();
        while (!window.__cadenza.lib.get().twins[a] && Date.now() - t0 < 5000)
          await new Promise((r) => setTimeout(r, 50));
        return { ok, twin: window.__cadenza.lib.get().twins[a] ?? null };
      },
      [local3, key(3)],
    );
    assert.deepEqual(merged, { ok: true, twin: { online: key(3) } });
    assert.equal(await get(([a, b]) => window.cadenzaLib.twin([a, b], 'merge'), [key(1), key(3)]), false);
    await get((id) => window.cadenzaLib.twin(id, 'unpair'), key(3));
    await page.waitForFunction((id) => !window.__cadenza.lib.get().twins[id], local3);
    fake.state.trackIds = null;
    // (the queue as the restart below expects it: the favourited online song, paused)
    await get((id) => window.__cadenza.api.playIds([id], 0, { play: false }), id3);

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

    // a song plays while it arrives (4.0.0-alpha.28): the CDN slowed so the whole song takes several seconds. It plays
    // from its opening; its rhythm is read as it arrives; a jump past what has arrived plays on from there; once whole
    // it is an ordinary kept song, its reading kept under its identity.
    fake.state.rate = 60 * 1024;
    await get(() => window.__cadenza.ui.set({ page: 'online' }));
    await page.locator('[data-test=shelves] [data-section=search]').click();
    await page.locator('[data-test=online-search]').fill('ids:22');
    const row22 = page.locator('[data-test=online] [role=listitem]', { hasText: 'Song 22' });
    await row22.waitFor();
    const before = fake.state.cdnRanges.length;
    await row22.dblclick();
    await page.waitForFunction(
      () => {
        const c = window.__cadenza;
        const t = c.lib.get().online.find((x) => x.title === 'Song 22');
        return t && c.player.get().id === t.id && c.player.get().playing;
      },
      null,
      { timeout: 30000 },
    );
    const streamed = await get(() => {
      const c = window.__cadenza;
      const t = c.lib.get().online.find((x) => x.id === c.player.get().id);
      return { id: t.id, arriving: !!t.origin.arriving };
    });
    assert.equal(streamed.arriving, true, 'playing before the whole song has arrived');
    const streamFile = path.join(profile, 'online-cache', 'netease', streamed.id + '.mp3');
    assert.ok(fs.existsSync(streamFile + '.ranges'));
    await page.waitForFunction(
      (id) => {
        const c = window.__cadenza;
        return c.lib.get().analysisFor === id && c.lib.get().online.find((x) => x.id === id)?.origin.arriving;
      },
      streamed.id,
      { timeout: 15000 },
    );
    // (its end asked for by range as the decoder opens it: the pieces a reader waits for come first)
    assert.ok(
      fake.state.cdnRanges.slice(before).some(([s]) => s > 200 * 1024),
      'a range asked for ahead: ' + JSON.stringify(fake.state.cdnRanges.slice(before)),
    );
    await shot('streaming');
    // a jump past what has arrived plays on from there (an MP3 is read up to it, frame by frame)
    await get(() => window.__cadenza.api.seekFile(19));
    await page.waitForFunction(() => window.__cadenza.api.playback.time() > 19.5, null, { timeout: 20000 });
    fake.state.rate = 0;
    await page.waitForFunction(
      (id) => {
        const t = window.__cadenza.lib.get().online.find((x) => x.id === id);
        return t && !t.origin.arriving && t.audioContentId && t.analyzed > 0;
      },
      streamed.id,
      { timeout: 60000 },
    );
    assert.ok(!fs.existsSync(streamFile + '.ranges'));

    // added to the library from its menu (4.0.0-alpha.28): listed among the library's songs, its source still shown
    await row22.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '加入音乐库' }).click();
    await page.waitForFunction((id) => window.__cadenza.lib.get().added?.includes(id), streamed.id);
    await get(() => window.__cadenza.ui.set({ page: 'library', section: 'songs', detail: null, search: '' }));
    const inLib = page.locator('[role=listitem]', { hasText: 'Song 22' });
    await inLib.waitFor();
    assert.equal(await inLib.locator('[data-source]').count(), 1, 'its source shown in the library');
    await shot('library-online');

    // (4.0.0) the songs kept offline, listed in the settings under the space they take: chosen all at once and let go
    // there, the list goes (the songs stay where they were: the library's one in the library)
    const keptIds = await get(() =>
      window.__cadenza.lib
        .get()
        .online.filter((t) => !t.origin.arriving)
        .slice(0, 2)
        .map((t) => t.id),
    );
    assert.equal(keptIds.length, 2, 'two kept online songs to keep offline');
    for (const id of keptIds) assert.ok((await get((i) => window.cadenzaOnline.keepOffline(i, true), id)).ok);
    await page.waitForFunction(
      (ids) => ids.every((id) => window.__cadenza.lib.get().online.find((t) => t.id === id)?.origin.offline),
      keptIds,
    );
    await page.locator('button[data-page=settings]').click();
    const offlineHead = page.getByRole('button', { name: /离线保留的歌曲/ });
    await offlineHead.click();
    const offlineRows = page
      .locator('[aria-multiselectable], [role=list]')
      .filter({ has: page.locator('[role=listitem]') });
    await page.locator('[data-test=offline-select]').waitFor();
    assert.equal(await offlineRows.last().locator('[role=listitem]').count(), 2, 'the two kept offline listed');
    await page.locator('[data-test=offline-select]').scrollIntoViewIfNeeded();
    await shot('offline-list');
    await page.locator('[data-test=offline-select]').click();
    const bar = page.locator('[data-test=select-bar]');
    await bar.getByRole('button', { name: '全选' }).click();
    const letGo = bar.locator('[data-test=select-delete]');
    assert.equal((await letGo.innerText()).trim(), '取消离线保留');
    await shot('offline-chosen');
    await letGo.click();
    await page.waitForFunction(
      (ids) => ids.every((id) => !window.__cadenza.lib.get().online.find((t) => t.id === id)?.origin.offline),
      keptIds,
    );
    await offlineHead.waitFor({ state: 'detached' });

    // the account in the settings, then disconnecting
    // (the settings are open already, from the list above)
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
