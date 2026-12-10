// The space interface, end to end in a headless browser (software WebGL): the built page (dist-app) with a made-up
// library and a stand-in desktop bridge, driven through the scene's test hooks (window.__cad). It checks what can be
// checked without a GPU or sound: the scene loads and draws without errors, the rooms, the lyrics in the air and their
// captions, what opens where you stand and the reach rule, the settings card, the player bar, the small window, and that
// the heap does not grow. Screenshots go to the folder given as the first argument — look at them.
//   npm run build:app && node tests/space.cjs <shots>
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');

const PAGE = 'file://' + path.resolve(__dirname, '..', 'dist-app', 'index.html');
const SHOTS = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'cz-space-'));
let failed = 0;
const ok = (name, pass, detail) => {
  if (!pass) failed++;
  console.log(`${pass ? 'pass' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};

/** The stand-ins the page finds in place of the desktop app: its settings, its window, and a library of 140 songs. */
function standIns() {
  const st = {
    ui: 'space',
    theme: 'system',
    lang: 'zh-Hant',
    scale: 'auto',
    fps: 0,
    audioOut: 'standard',
    gfx: 'default',
  };
  const off = () => () => {};
  const titles = ['晚風', '燈塔', 'Paper Moon', '回聲', '石與光', 'Ápple', 'きゃぴ', 'Glass', '123', '夜曲'];
  const artists = ['雨聲', '海岸', 'Mira', '林間'];
  const tracks = Array.from({ length: 140 }, (_, i) => ({
    id: 't' + i,
    file: `/m/${i}.flac`,
    folder: '/m',
    title: `${titles[i % 10]} ${i + 1}`,
    artist: artists[i % 4],
    album: '專輯 ' + ((i % 20) + 1),
    albumArtist: '',
    genre: [],
    year: 2010 + (i % 14),
    track: i,
    disc: 1,
    duration: 210,
    codec: 'flac',
    bitrate: 0,
    sampleRate: 44100,
    bits: 16,
    lossless: true,
    ext: 'flac',
    composer: '',
    lyricist: '',
    cover: null,
    lrc: false,
    embedded: false,
    protected: false,
    analyzed: 0,
    added: 0,
    plays: 0,
    last: 0,
    edited: false,
    coverSet: false,
    tags: {},
  }));
  window.cadenzaDesktop = {
    setEditing: async () => true,
    settings: async () => st,
    setSettings: async (x) => Object.assign(st, x),
    relaunch: async () => {},
    platform: 'win32',
    win: async () => null,
    onWin: (f) => {
      window.__winState = f;
      return () => {};
    },
    onMedia: off,
  };
  const lib = {
    get: async () => ({
      folders: ['/m'],
      tracks,
      favorites: ['t3', 't7', 't11'],
      playlists: [{ id: 'p1', name: '雨天', created: 0, tracks: ['t1', 't2', 't5', 't9', 't13'] }],
    }),
    unverified: async () => [],
    onChanged: off,
    onProgress: off,
    onAnalysis: off,
    onWake: off,
  };
  window.cadenzaLib = new Proxy(lib, { get: (t, k) => t[k] || (async () => null) });
  // two online sources turned on (4.0.0-alpha.36): one connected, with two playlists (its liked songs among them), and
  // one not connected. Made-up songs; nothing is fetched.
  const caps = { signIn: 'qr', search: true, playlists: true, lyrics: true, tiers: ['standard'] };
  const sources = [
    {
      id: 'netease',
      on: true,
      caps,
      status: 'connected',
      kept: true,
      account: { name: '測試用戶', avatar: '', member: false },
    },
    { id: 'qq', on: true, caps, status: 'signed-out', kept: true, account: null },
  ];
  const olSongs = (n, p) =>
    Array.from({ length: n }, (_, i) => ({
      id: 'o' + p + i,
      source: 'netease',
      title: '線上歌 ' + p + (i + 1),
      artist: '某位歌手',
      album: '',
      cover: '',
      duration: 200,
      state: i === 2 ? 'locked' : 'ok',
    }));
  const yes = (value) => async () => ({ ok: true, value });
  window.cadenzaOnline = {
    state: yes(sources),
    catalogue: yes([]),
    pin: yes(undefined),
    playlists: yes([
      { id: 'L1', name: '我喜歡的音樂', cover: '', count: 5, liked: true, mine: true },
      { id: 'L2', name: '通勤', cover: '', count: 3, liked: false, mine: true },
    ]),
    playlist: async (s, l) => ({ ok: true, value: { songs: olSongs(l === 'L1' ? 5 : 3, l), total: 3, next: null } }),
    search: yes({ songs: olSongs(4, 's'), more: false }),
    // (what the source puts forward on its search shelf, 4.0.0)
    discover: yes({
      hot: { id: 'C1', name: '熱歌榜', songs: olSongs(10, 'H') },
      charts: ['飆升榜', '新歌榜', '熱歌榜', '原創榜', '古典榜', '電音榜'].map((name, i) => ({
        id: 'C' + i,
        name,
        cover: '',
        note: '每天更新',
      })),
      lists: Array.from({ length: 9 }, (_, i) => ({ id: 'P' + i, name: '推薦 ' + i, cover: '', count: 20 })),
    }),
    fetch: async () => ({ ok: false, why: 'service' }),
    cancel: yes(undefined),
    signIn: yes(false),
    cancelSignIn: yes(undefined),
    onChanged: off,
    onSignIn: off,
    onProgress: off,
    onLyrics: off,
  };
}

/** A made-up song for the scene (no player, no audio): four lines, the second with a harmony, with captions. */
const SONG = `(() => {
  const L = [
    ['清晨的光落在窗邊', 'Morning light falls by the window', 'qīng chén de guāng', null],
    ['我們沿著長長的街道慢慢地走向遠方的海岸線', 'We walk slowly down the long street', '', { text: '慢慢地 走', t: 7.5 }],
    ['When the night is over we will sing again together', '當夜晚過去我們會再一起唱', '', null],
    ['明天見', 'See you tomorrow', 'míng tiān jiàn', null],
  ];
  __cad.fakeNow({ rate: 0.25, id: 'x', title: 'Test', artist: 'A', album: 'B', cover: null, coverFull: null,
    playing: true, busy: true, dur: 60,
    lines: L.map(([text, sub, rd, harm], k) => ({ t: 1 + k * 5, end: 5.6 + k * 5, sung: 5 + k * 5, text,
      subs: [sub], reads: rd ? [rd] : [], harm, kar: false, times: [] })) });
  __cad.fakeBeats(0.5);
})()`;

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  const errors = [];
  p.on('pageerror', (e) => errors.push((e.stack || e.message).slice(0, 300)));
  await p.addInitScript(standIns);
  await p.goto(PAGE);
  await p.waitForFunction(() => window.__cad && document.getElementById('loading')?.hidden, null, { timeout: 120000 });
  const shot = (n) => p.screenshot({ path: path.join(SHOTS, n + '.png') });
  const wait = (ms) => p.waitForTimeout(ms);

  // the rooms
  for (const room of ['gallery', 'atrium', 'lists', 'listening', 'settings']) {
    await p.evaluate((r) => __cad.go(r), room);
    await wait(1500);
    await shot('room-' + room);
    ok(`room: ${room} is where the scene says it is`, (await p.evaluate(() => __cad.room())) === room);
  }
  // the rigs: a flight to another room goes by its doorways and arrives; a set of shots takes the view and gives it back
  await p.evaluate(() => {
    __cad.go('gallery');
    __cad.fly('lists');
  });
  await p.waitForFunction(() => __cad.room() === 'lists', null, { timeout: 30000 }).catch(() => {});
  ok('rig: a flight through the doorways arrives', (await p.evaluate(() => __cad.room())) === 'lists');
  await wait(2500);
  const eye = () =>
    p.evaluate(() =>
      __cad
        .camera()
        .position.toArray()
        .map((v) => +v.toFixed(1)),
    );
  const walked = await eye();
  await p.evaluate(() => __cad.rig('shots', 3));
  await wait(4000);
  const framed = await eye();
  await shot('rig-shot');
  await p.evaluate(() => __cad.rig('walk'));
  await wait(300);
  ok(
    'rig: a shot takes the view elsewhere; walking has it back where it was',
    Math.hypot(framed[0] - walked[0], framed[2] - walked[2]) > 10 && (await eye()).join() === walked.join(),
    JSON.stringify([walked, framed]),
  );
  await p.waitForSelector('#hud-acts [data-test=edit-mode]');
  const windowControls = await p.evaluate(() => ({
    actions: Array.from(
      document.querySelectorAll('#win-btns [data-window-action]'),
      (button) => button.dataset.windowAction,
    ),
    editing: document.querySelector('#hud-acts [data-test=edit-mode]')?.getAttribute('aria-pressed'),
    retired: !!document.querySelector('#hud-acts [data-test=open-hall]'),
    // (close at the far end, settings before the window's buttons — 4.0.0-alpha.41)
    last: document.querySelector('.hud.top .tools')?.lastElementChild?.lastElementChild?.dataset.windowAction,
  }));
  ok(
    'window buttons: minimise, maximise, full screen, close, plus the editing entry points',
    ['min', 'max', 'full', 'close'].every((action) => windowControls.actions.includes(action)) &&
      windowControls.actions.length === 4 &&
      windowControls.last === 'close' &&
      windowControls.editing === 'false' &&
      !windowControls.retired,
    JSON.stringify(windowControls),
  );
  const glass = await p.evaluate(() => {
    const style = (selector) => getComputedStyle(document.querySelector(selector));
    return {
      top: style('.space-root .top').backgroundColor,
      player: style('.space-root .player').backgroundColor,
      mosaic: !!document.querySelector('.space-root .player[data-mosaic]'),
      sign: style('#sign').backgroundColor,
      signBorder: style('#sign').borderTopWidth,
    };
  });
  ok(
    'HUD: the navigation and player have no fill over their mosaic, the location sign unbacked',
    glass.top === glass.player &&
      glass.mosaic &&
      // (4.0.0-alpha.18: the panels hold more of their own neutral ground over the scene, 46% -> 76%; 4.2, the
      // listener: no fill at all — the mosaic is their ground, their words outlined)
      /\/\s*0\)/.test(glass.top) &&
      glass.sign === 'rgba(0, 0, 0, 0)' &&
      glass.signBorder === '0px',
    JSON.stringify(glass),
  );

  // the lyrics in the air, and their captions
  await p.evaluate(() => {
    __cad.go('atrium');
    __cad.look(0, 0.02);
  });
  await wait(1000);
  await p.evaluate(SONG);
  // (waited for, not timed: a slow machine draws the first line later)
  await p
    .waitForFunction(
      () => __cad.lyr().lines.some((l) => !l.falling) && document.querySelector('#subs .cb:not(.out) .cap'),
      null,
      { timeout: 30000 },
    )
    .catch(() => {});
  await wait(800);
  await shot('lyrics-1');
  const first = await p.evaluate(() => ({
    air: __cad.lyr().lines.filter((l) => !l.falling).length,
    caps: [...document.querySelectorAll('#subs .cb:not(.out) .cap')].map((e) => e.textContent),
  }));
  ok(
    'lyrics: one line in the air, with its captions',
    first.air === 1 && first.caps.length === 2,
    JSON.stringify(first),
  );
  await p
    .waitForFunction(
      () => {
        const lines = __cad.lyr().lines;
        return lines.some((l) => l.falling) && lines.some((l) => !l.falling && l.height / 0.85 > 1.5);
      },
      null,
      { timeout: 30000 },
    )
    .catch(() => {});
  const second = await p.evaluate(() => {
    const air = __cad.lyr().lines.filter((l) => !l.falling);
    return {
      air: air.length,
      falling: __cad.lyr().lines.filter((l) => l.falling).length,
      rows: air[0] ? +(air[0].height / 0.85).toFixed(1) : 0,
    };
  });
  ok(
    'lyrics: the line before falls as the next comes; a long line wraps',
    second.air === 1 && second.falling >= 1 && second.rows > 1.5,
    JSON.stringify(second),
  );
  await shot('lyrics-2');

  // the progress line
  const bar = await (await p.$('#p-seek')).boundingBox();
  await p.mouse.move(bar.x + 20, bar.y + bar.height / 2);
  await p.mouse.down();
  await p.mouse.move(bar.x + bar.width * 0.6, bar.y + bar.height / 2, { steps: 4 });
  await wait(150);
  const fill = await p.$eval('#p-bar', (e) => parseFloat(e.style.width));
  await p.mouse.up();
  ok('player: the progress line follows a drag', Math.abs(fill - 60) < 3, `${fill}%`);
  await p.evaluate(() => {
    __cad.fakeNow(null);
    __cad.fakeBeats(null);
  });

  // what opens where you stand, and the reach
  await p.evaluate(() => {
    __cad.go('gallery');
    __cad.albumStand(0, 6.6);
  });
  await wait(1200);
  await p.mouse.click(640, 300);
  await wait(400);
  ok('reach: an album too far away does not open', !(await p.$('[data-test="space-detail"]')));
  await p.evaluate(() => __cad.albumStand(0, 3));
  await wait(1000);
  const before = await p.evaluate(() =>
    [__cad.camera().position.x.toFixed(2), __cad.camera().position.z.toFixed(2)].join(),
  );
  await p.mouse.click(640, 300);
  await wait(1000);
  const after = await p.evaluate(() =>
    [__cad.camera().position.x.toFixed(2), __cad.camera().position.z.toFixed(2)].join(),
  );
  ok(
    'reach: within reach it opens, and the view does not move',
    !!(await p.$('[data-test="space-detail"]')) && before === after,
  );
  await shot('detail');
  // choosing several of the card's songs (4.0.0: as the classic lists do): ticks on the rows, a bar over them, done
  if (await p.$('[data-test="space-select"]')) {
    await p.click('[data-test="space-select"]');
    await wait(200);
    const rows = p.locator('[data-test="space-detail"] li > button[aria-pressed]');
    await rows.nth(0).click();
    await rows.nth(1).click({ modifiers: ['Shift'] });
    await wait(200);
    const picked = await p.$$eval('[data-test="space-detail"] li[data-picked="true"]', (x) => x.length);
    const bar = await p.$eval('[data-test="space-choose"]', (e) => e.textContent).catch(() => '');
    await shot('detail-choose');
    await p.click('[data-test="space-choose"] button:last-child');
    await wait(200);
    ok(
      'choose: a card chooses several songs and is done',
      picked === 2 && /2/.test(bar) && !(await p.$('[data-test="space-choose"]')),
      JSON.stringify({ picked, bar }),
    );
  }
  // (the card's buttons run the library's commands: adding to the queue says so)
  await p.click('[data-test="space-detail"] button:has-text("加入播放佇列")');
  await wait(200);
  // (the notice keeps its words after it fades: on a slow machine the click alone can outlast it)
  const said = await p.$eval('[role="status"][data-on]', (e) => e.textContent);
  ok('commands: a card adds its songs to the queue, and says so', /\d+ 首加入播放佇列/.test(said), said);
  await p.evaluate(() => __cad.stand(0, -40, 0, 0));
  const left = await p.waitForSelector('[data-test="space-detail"]', { state: 'detached', timeout: 10000 }).then(
    () => true,
    () => false,
  );
  ok('reach: walking away closes it after the exit animation', left);
  // the reticle's menu (immersive, right button): the library's own commands for what it is on, where it is
  await p.evaluate(() => __cad.albumStand(0, 3));
  await wait(1000);
  const menued = await p.evaluate(() => __cad.menuAt(640, 300));
  await wait(400);
  const items = await p.$$eval('[role="menu"] [role="menuitem"]', (b) => b.map((x) => x.textContent.trim()));
  await shot('reticle-menu');
  ok(
    'reticle: a menu of the album commands opens where it points',
    menued && items.some((t) => t.includes('加入播放佇列')),
    JSON.stringify(items),
  );
  await p.keyboard.press('Escape');
  await wait(400);

  // the radio: taken in the atrium, carried to the collection room, the song's source goes with it; put down, it stays
  {
    const r = await p.evaluate(async () => {
      __cad.go('atrium');
      __cad.radioTake(true);
      const a = __cad.radio();
      __cad.go('lists');
      await new Promise((ok) => setTimeout(ok, 400));
      const b = __cad.radio();
      __cad.radioTake(false);
      __cad.go('atrium');
      await new Promise((ok) => setTimeout(ok, 400));
      return [a.held, b.room, __cad.radio().held, __cad.radio().room];
    });
    ok(
      'radio: carried, it plays from the room it is in; put down, it stays there',
      r[0] && r[1] === 'lists' && !r[2] && r[3] === 'lists',
      JSON.stringify(r),
    );
  }

  // the online sources (4.0.0-alpha.36): a record stand for each before the great window, a card for each on the studio's
  // desk; either opens the source where you stand (its playlists, a playlist's songs, the library's menus; connecting
  // one not connected); the radio tunes to a connected source's station
  {
    const ids = await p.evaluate(() => __cad.sources());
    ok('online: a stand for each source turned on', JSON.stringify(ids) === '["netease","qq"]', JSON.stringify(ids));
    const closeOnline = async () => {
      await p.click('[data-test="space-online"] header button');
      await p.waitForSelector('[data-test="space-online"]', { state: 'detached', timeout: 5000 }).catch(() => {});
    };
    await p.evaluate(() => {
      __cad.go('gallery');
      __cad.sourceStand('source', 'netease');
    });
    await wait(1400);
    await shot('online-stand');
    await p.mouse.click(640, 360);
    await wait(900);
    ok(
      'online: its stand opens the source where you stand',
      !!(await p.$('[data-test="space-online"]')),
      errors.slice(-2).join(' | '),
    );
    const lists = await p
      .waitForFunction(() => document.querySelectorAll('[data-test="space-online-lists"] li').length > 1, null, {
        timeout: 8000,
      })
      .then(() => p.$$eval('[data-test="space-online-lists"] li b', (b) => b.map((x) => x.textContent)))
      .catch(() => []);
    ok("online: the account's playlists", lists.includes('通勤'), JSON.stringify(lists));
    await shot('online-panel');
    if (lists.length) {
      await p.click('[data-test="space-online-lists"] li button:has-text("通勤")');
      const n = await p
        .waitForFunction(() => document.querySelectorAll('[data-test="space-online-songs"] li').length > 0, null, {
          timeout: 8000,
        })
        .then(() => p.$$eval('[data-test="space-online-songs"] li', (l) => l.length))
        .catch(() => 0);
      ok('online: a playlist opens into its songs (one the account may not play, dimmed)', n === 3, String(n));
      await shot('online-list');
      // (each row says where it comes from, and a song this account may not play has its lock — 4.0.0-alpha.37)
      const tags = await p.$$eval('[data-test="space-online-songs"] [data-source]', (l) => l.length),
        locks = await p.$$eval('[data-test="space-online-songs"] li[data-protected]', (l) => l.length);
      ok(
        'online: each song shows its source, the one it may not play is locked',
        tags === 3 && locks === 1,
        `${tags} ${locks}`,
      );
      // (a single click chooses a song; a double click plays it)
      const queued = () => p.evaluate(() => window.__cadenza.player.get().queue.includes('oL20'));
      await p.click('[data-test="space-online-songs"] li:first-child button');
      await wait(500);
      const afterOne = await queued();
      await p.dblclick('[data-test="space-online-songs"] li:first-child button');
      const afterTwo = await p
        .waitForFunction(() => window.__cadenza.player.get().queue.includes('oL20'), null, { timeout: 5000 })
        .then(() => true)
        .catch(() => false);
      ok('online: a song plays on a double click, not a single one', !afterOne && afterTwo, `${afterOne} ${afterTwo}`);
      await p.click('[data-test="space-online-songs"] li button', { button: 'right' });
      await wait(300);
      const menu = await p.$$eval('[role="menu"] [role="menuitem"]', (b) => b.map((x) => x.textContent.trim()));
      ok(
        "online: a song has the library's menu",
        menu.some((t) => t.includes('加入播放佇列')),
        JSON.stringify(menu),
      );
      await p.mouse.click(1200, 120);
      await wait(300);
      // (4.0.0) the search, nothing typed: the hot chart's songs, then a few charts and recommended playlists
      await p.keyboard.press('Escape');
      await wait(300);
      await p.click('[data-test="space-online"] [role="tab"]:last-child');
      const shown = await p
        .waitForFunction(
          () =>
            document.querySelectorAll('[data-test="space-online-discover"] [data-test="space-online-songs"] li').length,
          null,
          { timeout: 15000 },
        )
        .then(() =>
          p.$$eval('[data-test="space-online-discover"] ol', (l) => l.map((o) => o.querySelectorAll('li').length)),
        )
        .catch(() => []);
      ok(
        'online: the search shows the hot chart, four charts and six recommended playlists',
        JSON.stringify(shown) === '[10,4,6]',
        JSON.stringify(shown),
      );
      await shot('online-discover');
    }
    if (await p.$('[data-test="space-online"]')) await closeOnline();
    await p.evaluate(() => {
      __cad.go('gallery');
      __cad.sourceStand('source', 'qq');
    });
    await wait(1000);
    await p.mouse.click(640, 360);
    await wait(900);
    ok('online: a source not connected offers to connect', !!(await p.$('[data-test="space-connect"]')));
    await shot('online-connect');
    if (await p.$('[data-test="space-online"]')) await closeOnline();
    await p.evaluate(() => {
      __cad.go('settings');
      __cad.sourceStand('card', 'netease');
    });
    await wait(1400);
    await shot('online-desk');
    await p.mouse.click(640, 360);
    await wait(900);
    const deskTitle = await p.$eval('[data-test="space-online"] header b', (b) => b.textContent).catch(() => '');
    ok('online: its card on the studio desk opens it too', deskTitle === '網易雲音樂', deskTitle);
    if (await p.$('[data-test="space-online"]')) await closeOnline();
    await p.evaluate(() => __cad.tune());
    const tuned = await p
      .waitForFunction(() => __cad.station() === 'netease', null, { timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    ok("radio: tuned to the connected source's station", tuned);
  }

  // the listening room's sound field: six sculptures, one for each part of the song
  {
    const f = await p.evaluate(() => __cad.field());
    ok(
      'listening room: a sound field of six (centre, left, right, two surrounds, the low notes)',
      f.length === 6 && ['C', 'L', 'R', 'SL', 'SR', 'LFE'].every((x) => f.includes(x)),
      JSON.stringify(f),
    );
  }

  // the settings card: a jump to a section and a few switches never scroll the card itself
  await p.click('#cfg');
  await wait(800);
  await p.evaluate(() =>
    document.querySelector('[data-section="lyrics"]').scrollIntoView({ block: 'start', behavior: 'instant' }),
  );
  for (const sw of (await p.$$('[data-test="space-settings"] [role="switch"]')).slice(0, 3)) {
    await sw.click({ timeout: 3000 }).catch(() => {});
    await wait(200);
  }
  const card = await p.evaluate(() => {
    const c = document.querySelector('[data-test="space-settings"]');
    return [c.querySelector('header').getBoundingClientRect().top - c.getBoundingClientRect().top, c.scrollTop];
  });
  ok('settings: the card stays put (its header at its top)', card[0] <= 1 && card[1] === 0, JSON.stringify(card));
  const settingsFill = await p
    .locator('[data-test="space-settings"]')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  ok(
    'settings: the floating panel uses the same glass and mosaic as the HUD',
    settingsFill === glass.top && (await p.locator('[data-test="space-settings"][data-mosaic]').count()) === 1,
    settingsFill,
  );
  const dropdownMotion = await p.evaluate(
    () =>
      new Promise((resolve) => {
        const lyrics = document.querySelector('[data-section="lyrics"]');
        lyrics.scrollIntoView({ block: 'start', behavior: 'instant' });
        lyrics.querySelector('[role=combobox]').click();
        const end = performance.now() + 3500;
        const check = () => {
          const el = document.querySelector('[role=listbox][data-mosaic]');
          const a = el?.getAnimations()[0];
          if (a?.currentTime > 0 && a.playState === 'paused') resolve(true);
          else if (performance.now() >= end) resolve(false);
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
  );
  ok('mosaic dropdown: its paused CSS animation advances on the scene clock', dropdownMotion);
  const submenu = p.locator('[role=listbox][data-mosaic]');
  await p.keyboard.press('Escape');
  await submenu.waitFor({ state: 'detached' });
  if (!(await p.locator('[data-test="space-settings"]').count())) {
    await p.click('#cfg');
    await wait(450);
  }
  await shot('settings');
  // the stored data: asked about in place, and a no leaves it as it was
  await p.evaluate(() => {
    const b = document.querySelector('[data-section="data"]');
    b.scrollIntoView({ block: 'start', behavior: 'instant' });
    b.querySelectorAll('button')[1].click();
  });
  await wait(300);
  const asked = await p.$('[data-test="ask-caches"]');
  await shot('settings-data');
  await p.evaluate(() => [...document.querySelectorAll('[data-test="ask-caches"] button')].pop().click());
  await wait(300);
  ok('settings: clearing stored data asks first, in place', !!asked && !(await p.$('[data-test="ask-caches"]')));
  await p.locator('[data-test="space-settings"] header button').click();
  const settingsClosed = await p
    .waitForSelector('[data-test="space-settings"]', { state: 'detached', timeout: 10000 })
    .then(
      () => true,
      () => false,
    );
  ok('settings: closes after its exit animation', settingsClosed);

  // the player bar's lists
  await p.click('[aria-label="播放佇列"]');
  await wait(700);
  ok('player: the queue opens', !!(await p.$('[data-test="space-queue"]')));
  await shot('queue');
  if (await p.$('[data-test="space-queue-select"]')) {
    await p.click('[data-test="space-queue-select"]');
    await wait(200);
    await p.locator('[data-test="space-queue"] li > button[aria-pressed]').nth(0).click();
    await wait(200);
    const picked = await p.$$eval('[data-test="space-queue"] li[data-picked="true"]', (x) => x.length);
    await shot('queue-choose');
    await p.click('[data-test="space-choose"] button:last-child');
    await wait(200);
    ok('choose: the queue chooses its songs and is done', picked === 1 && !(await p.$('[data-test="space-choose"]')));
  }
  await p.keyboard.press('Escape');

  // the heap over half a minute of drawing
  const cdp = await p.context().newCDPSession(p);
  const heap = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576;
  };
  await p.evaluate(() => __cad.go('atrium'));
  await wait(8000);
  const h0 = await heap();
  await wait(30000);
  const h1 = await heap();
  ok('memory: the heap does not grow while the scene draws', h1 - h0 < 1.5, `${h0.toFixed(1)} → ${h1.toFixed(1)} MB`);

  // the small window: its own view, its buttons clear of every drag region
  await p.evaluate(() => window.__winState({ max: false, full: false, mini: true }));
  await p.setViewportSize({ width: 480, height: 300 });
  await wait(1200);
  await shot('mini');
  const mini = await p.evaluate(() => {
    const drags = [...document.querySelectorAll('*')]
      .filter((e) => {
        const c = getComputedStyle(e);
        return (
          (c.getPropertyValue('app-region') || c.getPropertyValue('-webkit-app-region')) === 'drag' &&
          e.getClientRects().length
        );
      })
      .map((e) => e.getBoundingClientRect());
    return [...document.querySelectorAll('[data-test="mini"] button')].map((b) => {
      const r = b.getBoundingClientRect(),
        x = r.x + r.width / 2,
        y = r.y + r.height / 2,
        top = document.elementFromPoint(x, y);
      return (
        (top === b || b.contains(top)) && !drags.some((d) => x >= d.left && x <= d.right && y >= d.top && y <= d.bottom)
      );
    });
  });
  ok(
    'small window: both buttons can be clicked (on top, in no drag region)',
    mini.length === 2 && mini.every(Boolean),
    JSON.stringify(mini),
  );

  ok('no errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
  console.log(`${failed ? failed + ' failed' : 'all passed'}; screenshots in ${SHOTS}`);
  process.exit(failed ? 1 : 0);
})();
