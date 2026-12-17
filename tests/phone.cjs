// The phone form of the classic interface (docs/design/phone.md), in a headless browser at a phone's size: the built
// page (dist-app) with a made-up library and a stand-in host that says it is Android. It checks the arrangement held
// upright and on its side — the places along the foot, the player bar's block above them, the playing page's cover
// and lyrics and the swipe between them, the turn to the other form — and takes screenshots in both themes to the
// folder given as the first argument. Look at them. Touch, the system's turn animation and the real WebView are the
// phone's or the emulator's to check (android/README.md).
//   npm run build:app && node tests/phone.cjs <shots>
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');

const PAGE = 'file://' + path.resolve(__dirname, '..', 'dist-app', 'index.html');
const SHOTS = require.main !== module ? '' : process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'cz-phone-'));
/** a phone held upright and on its side (CSS px: the emulator's Pixel 7 less its system bars) */
const UPRIGHT = { width: 412, height: 839 };
const SIDEWAYS = { width: 863, height: 360 };
let failed = 0;
const ok = (name, pass, detail) => {
  if (!pass) failed++;
  console.log(`${pass ? 'pass' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};

/** The stand-ins the page finds in place of the Android host: its settings and a library of 60 made-up songs. */
function standIns(theme) {
  const st = {
    ui: 'classic',
    theme,
    lang: 'zh-Hans',
    platform: 'android',
    audioOut: 'standard',
    gfx: 'default',
    // (a first start: the hint about the online sources comes)
    hints: true,
  };
  const off = () => () => {};
  const titles = ['晚风', '灯塔', 'Paper Moon', '回声', '石与光'];
  const tracks = Array.from({ length: 60 }, (_, i) => ({
    id: 't' + i,
    file: `/m/${i}.flac`,
    folder: '/m',
    title: `${titles[i % 5]} ${i + 1}`,
    artist: ['雨声', '海岸', 'Mira'][i % 3],
    album: '专辑 ' + ((i % 8) + 1),
    albumArtist: '',
    genre: [],
    year: 2012,
    track: i,
    disc: 1,
    duration: 200,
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
    platform: 'android',
    mediaBase: location.origin + '/cadenza/',
    // (no window of its own on a phone: the Android bridge leaves the window's methods out)
    onMedia: off,
  };
  const lib = {
    get: async () => ({ folders: ['/m'], tracks, favorites: ['t3'], playlists: [] }),
    unverified: async () => [],
    onChanged: off,
    onProgress: off,
    onAnalysis: off,
    onWake: off,
  };
  window.cadenzaLib = new Proxy(lib, { get: (t, k) => t[k] || (async () => null) });
  // the app's system bars: what the page asks of them, and a way to tell it their room (SystemBars.kt)
  window.__bars = [];
  window.cadenzaScreen = {
    postMessage: (d) => window.__bars.push(JSON.parse(d)),
    addEventListener: (_, f) => (window.__tellScreen = (o) => f({ data: JSON.stringify(o) })),
  };
  // one online source, not turned on
  const sources = [{ id: 'netease', on: false }];
  window.cadenzaOnline = new Proxy(
    { state: async () => ({ ok: true, value: sources }), onChanged: off, onSignIn: off, onLyrics: off },
    { get: (t, k) => t[k] || (async () => ({ ok: false })) },
  );
}

const box = (p, sel) =>
  p.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect(),
      cs = getComputedStyle(el);
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, shown: cs.display !== 'none' };
  }, sel);
const settle = (p, ms = 700) => p.waitForTimeout(ms);

async function run(browser, theme) {
  const p = await browser.newPage({ viewport: UPRIGHT, hasTouch: true });
  const errors = [];
  p.on('pageerror', (e) => errors.push((e.stack || e.message).slice(0, 300)));
  await p.addInitScript(standIns, theme);
  await p.goto(PAGE);
  await p.waitForSelector('[data-test="foot-places"]', { timeout: 15000 });
  await settle(p);
  const shot = (name) => p.screenshot({ path: path.join(SHOTS, `${theme}-${name}.png`) });

  // held upright: the places along the foot, none in the title bar
  ok(`${theme}: upright form`, (await p.evaluate(() => document.documentElement.dataset.form)) === 'portrait');
  const foot = await box(p, '[data-test="foot-places"]');
  ok(`${theme}: places at the foot`, foot && Math.abs(foot.b - UPRIGHT.height) < 1, JSON.stringify(foot));
  const barPlaces = await p.evaluate(
    () =>
      [...document.querySelectorAll('[data-test="places"] > button[data-page]')].filter(
        (b) => getComputedStyle(b).display !== 'none',
      ).length,
  );
  ok(`${theme}: no places in the title bar`, barPlaces === 0, `${barPlaces}`);
  // (4.1.0, the listener: the way into the space is in the title bar upright too — the rooms open as they are, with a
  // hint to turn the phone, as the effect lyrics do; before, upright had none, and the rooms asked to be turned)
  const upSpace = await box(p, '[data-test="enter-space"]');
  const upBar = await box(p, '[data-test="titlebar"]');
  ok(
    `${theme}: the way into the space in the title bar, upright`,
    !!upSpace?.shown && upSpace.w > 0 && upSpace.t >= upBar.t && upSpace.b <= upBar.b && upSpace.l >= 0,
    JSON.stringify({ upSpace, upBar }),
  );
  // the background work's panel, opened from its button in the title bar, whole on the screen (4.1.0, the listener: it
  // ran off the left, its right edge under a button well in from the screen's)
  await p.evaluate(() => document.querySelector('[data-test="activity"]')?.click());
  await settle(p, 300);
  const work = await p.evaluate(() => {
    const el = document.querySelector('[data-test="activity"] + [popover]');
    if (!el?.matches(':popover-open')) return null;
    const r = el.getBoundingClientRect();
    return { l: r.left, r: r.right, w: innerWidth };
  });
  ok(
    `${theme}: the background work's panel whole on the screen`,
    !!work && work.l >= 0 && work.r <= work.w,
    JSON.stringify(work),
  );
  await p.keyboard.press('Escape');
  await settle(p, 200);
  // the first start's tour of the interface (4.2: it took the place of the hint about the online sources, which pointed
  // at the settings until 2026-12-11): each step's light on its control and its card whole on the screen; its last
  // step shows the online place along the foot (no source on) and asks to connect one
  await p.waitForSelector('[data-test="tour"]', { timeout: 15000 }).catch(() => {});
  await settle(p, 600);
  const seenSteps = [];
  let cardsOn = true,
    placesLight = null;
  for (let i = 0; i < 14; i++) {
    const at = await p.evaluate(() => {
      const t = document.querySelector('[data-test="tour"]');
      const c = t?.querySelector('.glass')?.getBoundingClientRect(),
        l = t?.firstElementChild?.getBoundingClientRect();
      return t && { step: t.dataset.step, c: c && { l: c.left, t: c.top, r: c.right, b: c.bottom }, lightTop: l?.top };
    });
    if (!at) break;
    seenSteps.push(at.step);
    // (4.5.0 after: the places' step lit the title bar's space button — the title bar came first in the page)
    if (at.step === 'places') placesLight = at.lightTop;
    if (!at.c || at.c.l < 0 || at.c.t < 0 || at.c.r > UPRIGHT.width || at.c.b > UPRIGHT.height) cardsOn = false;
    if (i === 2) await shot('library-tour');
    if (at.step === 'online') break;
    await p.evaluate(() => document.querySelector('[data-test="tour-next"]')?.click());
    await settle(p, 550);
  }
  ok(`${theme}: the tour goes through to the online sources`, seenSteps.at(-1) === 'online', seenSteps.join());
  ok(`${theme}: each step's card whole on the screen`, cardsOn, seenSteps.join());
  ok(
    `${theme}: the places' step lights the places along the foot`,
    placesLight != null && placesLight > UPRIGHT.height / 2,
    String(placesLight),
  );
  const olBtn = await box(p, '[data-test="foot-places"] [data-page="online"]');
  ok(`${theme}: the online place shown at the foot for its step`, !!olBtn, JSON.stringify(olBtn));
  await shot('library-hint-ask');
  await p.evaluate(() => document.querySelector('[data-test="online-guide-connect"]')?.click());
  await settle(p, 1000);
  const opened = await p.evaluate(() =>
    [...document.querySelectorAll('section[data-group]')].map((g) => g.dataset.group),
  );
  ok(`${theme}: the hint opens the sources' own page`, opened.join() === 'online', opened.join());
  await p.tap('[data-test="foot-places"] [data-page="library"]');
  await settle(p, 900);
  await shot('library');

  // a song chosen (no sound here: the player bar shows it all the same)
  await p.evaluate(() => window.__cadenza.api.playIds(['t1'], 0).catch(() => {}));
  await settle(p, 1200);
  const dock = await box(p, '[data-test="listening-dock"]');
  ok(
    `${theme}: the player bar a block above the places`,
    // (2026-12-07: the block grew to 72 px, the progress line inside it under the song: at most 76)
    dock && dock.b <= foot.t - 4 && dock.h <= 76,
    JSON.stringify(dock),
  );
  // (4.1.0, the listener: the page runs on to the screen's foot under the block and the places — frosted glass over it,
  // as the title bar is — and is never cut round there; it was made to end above the block, its list cut round with
  // its letter rail, the desktop's way at a window's edge, which a phone's foot is not)
  const sheet = await box(p, '[data-test="sheet"]');
  ok(`${theme}: the page runs on under the block`, sheet && sheet.b >= foot.b - 1, JSON.stringify(sheet));
  const under = await p.evaluate(() => {
    const page = document.querySelector('[data-test="sheet"]');
    const dock = document.querySelector('[data-test="listening-dock"]');
    page.scrollTop = page.scrollHeight;
    const rows = [...document.querySelectorAll('[role=listitem]')];
    const last = rows[rows.length - 1]?.getBoundingClientRect();
    const st = getComputedStyle(dock);
    return {
      mask: getComputedStyle(page).maskImage,
      lastFoot: last ? Math.round(last.bottom) : null,
      dockTop: Math.round(dock.getBoundingClientRect().top),
      glass: st.backdropFilter,
      rest: dock.dataset.rest,
    };
  });
  ok(
    `${theme}: the last row scrolls clear of the block, nothing cut round, the playing page's picture its ground`,
    // (4.2: the block's ground is the playing page's own picture under it — the page's sheet at rest, clipped to the
    // block — no longer a frosted glass of its own)
    under.mask === 'none' && under.lastFoot !== null && under.lastFoot <= under.dockTop && under.rest === 'true',
    JSON.stringify(under),
  );
  await p.evaluate(() => (document.querySelector('[data-test="sheet"]').scrollTop = 0));
  await settle(p, 300);
  await shot('library-playing');

  // a tap on the block opens the playing page; the cover large, then a swipe up gives the lyrics the page
  await p.tap('[data-test="listening-dock"] [data-test="dock-cover"]');
  await settle(p, 1200);
  ok(
    `${theme}: the playing page opened`,
    (await p.evaluate(() => document.querySelector('[data-layer]')?.dataset.layer)) === 'np',
  );
  const cover = await box(p, '[data-test="np-cover"]');
  ok(`${theme}: the cover large, upright`, cover && cover.w > 200, JSON.stringify(cover));
  await shot('np');
  const swipe = async (from, to) => {
    await p.mouse.move(UPRIGHT.width / 2, from);
    await p.mouse.down();
    await p.mouse.move(UPRIGHT.width / 2, (from + to) / 2, { steps: 4 });
    await p.mouse.move(UPRIGHT.width / 2, to, { steps: 4 });
    await p.mouse.up();
    await settle(p, 900);
  };
  await swipe(cover.t + cover.h / 2, cover.t + cover.h / 2 - 120);
  const small = await box(p, '[data-test="np-cover"]');
  ok(`${theme}: swiped up, the cover small`, small && small.w < 80, JSON.stringify(small));
  await shot('np-lyrics');
  await swipe(small.t + small.h / 2, small.t + small.h / 2 + 160);
  const back = await box(p, '[data-test="np-cover"]');
  ok(`${theme}: swiped down, the cover back`, back && back.w > 200, JSON.stringify(back));

  // on its side: the classic arrangement, the places back in the title bar; the book opened as it turns (turn.ts):
  // the cover's page on its way from the middle, the right page unfolding, nothing of the move left at rest
  const leaves = () =>
    p.evaluate(() => {
      const l = document.querySelector('[data-leaf="left"]'),
        r = document.querySelector('[data-leaf="right"]');
      return { left: l?.style.transform || '', right: r?.style.clipPath || '', words: r?.style.opacity || '' };
    });
  await p.setViewportSize(SIDEWAYS);
  await settle(p, 120);
  const opening = await leaves();
  await shot('np-turning');
  ok(
    `${theme}: turned on its side, the playing page opens like a book`,
    /translate3d\(-?[1-9]/.test(opening.left) && opening.right.startsWith('inset('),
    JSON.stringify(opening),
  );
  await settle(p, 1200);
  const atRest = await leaves();
  ok(
    `${theme}: the book open, nothing of the move left`,
    !atRest.left && !atRest.right && !atRest.words,
    JSON.stringify(atRest),
  );
  ok(`${theme}: sideways form`, (await p.evaluate(() => document.documentElement.dataset.form)) === 'landscape');
  ok(`${theme}: no places at the foot, sideways`, !(await box(p, '[data-test="foot-places"]')));
  // a phone has no window: none of its buttons, on the playing page's bar either
  const winBtns = await p.evaluate(() => document.querySelectorAll('button[data-close]').length);
  ok(`${theme}: no window buttons on a phone`, winBtns === 0, `${winBtns}`);
  // the cover in the middle of the left half, the song under it (2026-12-07, the listener: not pushed to the left edge)
  const side = await p.evaluate(() => {
    const r = (q) => document.querySelector(q)?.getBoundingClientRect();
    const half = r('[data-test="np"] [data-leaf="left"]'),
      cover = r('[data-test="np-cover"]'),
      title = r('[data-test="np"] [data-leaf="left"] h1, [data-test="np"] [data-leaf="left"] [class*="title"]');
    return half && cover && title
      ? {
          off: Math.round(cover.left + cover.width / 2 - (half.left + half.width / 2)),
          below: Math.round(title.top - cover.bottom),
        }
      : null;
  });
  ok(
    `${theme}: sideways, the cover centred in its half and the song under it`,
    !!side && Math.abs(side.off) <= 2 && side.below >= 0,
    JSON.stringify(side),
  );
  await shot('np-sideways');
  await p.evaluate(() => document.querySelector('[data-test="np-collapse"]')?.click());
  await settle(p, 1200);
  ok(`${theme}: places in the title bar, sideways`, !!(await box(p, '[data-test="places"]'))?.shown);
  ok(`${theme}: the way into the space, sideways`, !!(await box(p, '[data-test="enter-space"]'))?.shown);
  // the shelf's block at the foot, no list there: no corner cut out of it (2026-12-07, the listener)
  // (5.0.3: sideways the page now runs on under the player bar to the screen's foot, so a song list can reach the foot
  // where it used to end above the bar — the listener, 2026-12-17; the rule checked is the one foot-cut.ts keeps: corners
  // only while a list crosses the foot, never over the shelf's block alone)
  const cut = await p.evaluate(() => {
    const sheet = document.querySelector('[data-test="sheet"]'),
      foot = sheet.getBoundingClientRect().bottom,
      band = sheet.getBoundingClientRect().height * 0.01;
    const crossing = [...sheet.querySelectorAll('[role="list"]')].some((l) => {
      const r = l.getBoundingClientRect();
      return r.bottom > foot - band && r.top < foot;
    });
    return { cut: 'footCut' in sheet.dataset, crossing };
  });
  ok(
    `${theme}: foot corners only where a list crosses the foot, sideways`,
    cut.cut === cut.crossing,
    JSON.stringify(cut),
  );
  await shot('library-sideways');

  // and upright again: the player bar comes back down into the block (turn.ts), and the song first in view stays first
  // (rows-window.ts useKeepOnTurn)
  const firstRow = () =>
    p.evaluate(() => {
      const sc = document.querySelector('[data-scroll]'),
        top = sc.getBoundingClientRect().top + (parseFloat(getComputedStyle(sc).scrollPaddingTop) || 0);
      const row = [...sc.querySelectorAll('[role="listitem"]')].find((r) => r.getBoundingClientRect().top >= top - 2);
      return row?.textContent.slice(0, 12) || '';
    });
  await p.evaluate(() => {
    const sc = document.querySelector('[data-scroll]'),
      top = sc.getBoundingClientRect().top + (parseFloat(getComputedStyle(sc).scrollPaddingTop) || 0);
    sc.scrollTop += sc.querySelectorAll('[role="listitem"]')[20].getBoundingClientRect().top - top;
  });
  await settle(p, 300);
  const firstSideways = await firstRow();
  await p.setViewportSize(UPRIGHT);
  await settle(p, 120);
  const block = await p.evaluate(() => document.querySelector('[data-test="listening-dock"]')?.style.transform || '');
  await shot('library-turning');
  // (the block rises from the screen's foot, where the bar was on its side, to above the row of places)
  ok(`${theme}: turned upright, the bar rises back above the places`, /^translate3d\(0px, [1-9]/.test(block), block);
  await settle(p, 1200);
  ok(`${theme}: upright again`, (await p.evaluate(() => document.documentElement.dataset.form)) === 'portrait');
  const rest = await p.evaluate(() => {
    const d = document.querySelector('[data-test="listening-dock"]')?.style,
      f = document.querySelector('[data-test="foot-places"]')?.style;
    return (d?.transform || '') + (d?.clipPath || '') + (f?.transform || '');
  });
  ok(`${theme}: the block at rest, nothing of the move left`, !rest, rest);
  const firstUpright = await firstRow();
  ok(
    `${theme}: the song first in view stays first as it turns`,
    !!firstSideways && firstSideways === firstUpright,
    JSON.stringify({ firstSideways, firstUpright }),
  );
  await shot('library-turned');

  // the settings: the parts as a menu first, each opened on a page of its own, and back (2026-12-07, the listener)
  await p.tap('[data-test="foot-places"] [data-page="settings"]');
  await settle(p, 1000);
  const parts = await p.evaluate(() =>
    [...document.querySelectorAll('[data-test^="settings-part-"]')].map((b) => b.dataset.test.slice(14)),
  );
  ok(
    `${theme}: the settings a menu of their parts, none of the desktop window's`,
    // (the desktop lyrics are there: over other apps, on a phone)
    parts.includes('audio') && parts.includes('about') && parts.includes('desk') && !parts.includes('system'),
    parts.join(','),
  );
  await shot('settings');
  await p.tap('[data-test="settings-part-audio"]');
  await settle(p, 900);
  const groups = await p.evaluate(() =>
    [...document.querySelectorAll('section[data-group]')].map((g) => g.dataset.group),
  );
  ok(`${theme}: a part opened alone`, groups.length === 1 && groups[0] === 'audio', groups.join(','));
  await shot('settings-audio');
  await p.tap('[data-test="settings-back"]');
  await settle(p, 700);
  ok(`${theme}: back to the menu`, !!(await box(p, '[data-test="settings-menu"]')));
  await p.tap('[data-test="settings-part-look"]');
  await settle(p, 900);
  await shot('settings-look');
  // the system's back, as the app asks it (window.cadenzaBack): a part back to the menu, then nowhere left — the app
  // goes to the background
  const backs = await p.evaluate(async () => {
    const wait = () => new Promise((r) => setTimeout(r, 300));
    const first = window.cadenzaBack();
    await wait();
    const menu = !!document.querySelector('[data-test="settings-menu"]');
    return { first, menu, second: window.cadenzaBack() };
  });
  ok(
    `${theme}: the system's back steps back in the page, then leaves`,
    backs.first === true && backs.menu && backs.second === false,
    JSON.stringify(backs),
  );
  // the system bars' room (CSS px), as the app tells it: the title bar under the status bar, the places above the
  // gesture bar; hidden over the playing page, their icons dark on light paper
  await p.tap('[data-test="foot-places"] [data-page="library"]');
  await settle(p, 700);
  const before = await box(p, '[data-test="foot-places"]');
  await p.evaluate(() => window.__tellScreen({ e: 'insets', t: 24, b: 16 }));
  await settle(p, 300);
  const room = await p.evaluate(() => ({
    tb: getComputedStyle(document.querySelector('[data-test="titlebar"]')).paddingTop,
    foot: document.querySelector('[data-test="foot-places"]').getBoundingClientRect().height,
  }));
  ok(`${theme}: the system bars' room given`, room.tb === '24px' && room.foot - before.h === 16, JSON.stringify(room));
  const lastBars = () => p.evaluate(() => window.__bars.filter((m) => m.op === 'bars').pop());
  const shownBars = await lastBars();
  await p.tap('[data-test="listening-dock"] [data-test="dock-cover"]');
  await settle(p, 1200);
  const npBars = await lastBars();
  ok(
    `${theme}: the bars shown over the library, hidden over the playing page`,
    shownBars?.shown === true && npBars?.shown === false && shownBars.light === (theme !== 'dark'),
    JSON.stringify({ shownBars, npBars }),
  );
  await shot('bars-room');
  // closing upright, the cover flies back into the bar's: its corner on the screen stays between the page's and the
  // bar's all the way (4.1.0: scaled with the copy, it came down to a sixth of the bar's, and the bar's own took over
  // with other corners — a blink as the move ended)
  const corners = await p.evaluate(async () => {
    const seen = [];
    document.querySelector('[data-test="np-collapse"]')?.click();
    const t0 = performance.now();
    while (performance.now() - t0 < 1500) {
      await new Promise((r) => requestAnimationFrame(r));
      const el = document.querySelector('[data-test="cover-flight"]');
      if (!el) continue;
      const k = el.getBoundingClientRect().width / parseFloat(el.style.width);
      seen.push(parseFloat(getComputedStyle(el).borderTopLeftRadius) * k);
    }
    const dock = parseFloat(getComputedStyle(document.querySelector('[data-test="dock-cover"]')).borderTopLeftRadius);
    return { n: seen.length, min: Math.min(...seen), max: Math.max(...seen), last: seen.at(-1), dock };
  });
  ok(
    `${theme}: the flown cover keeps its corner, the bar's as it lands`,
    corners.n > 3 && corners.min >= corners.dock - 1 && Math.abs(corners.last - corners.dock) <= 1,
    JSON.stringify(corners),
  );
  ok(`${theme}: no page errors`, errors.length === 0, errors.join(' | '));
  await p.close();
}

// (the stand-ins and sizes, for a script that looks at one screen at a time)
module.exports = { standIns, PAGE, UPRIGHT, SIDEWAYS };
if (require.main === module)
  (async () => {
    fs.mkdirSync(SHOTS, { recursive: true });
    const browser = await chromium.launch({
      args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
    });
    for (const theme of ['dark', 'light']) await run(browser, theme);
    await browser.close();
    console.log(`\nscreenshots: ${SHOTS}`);
    process.exit(failed ? 1 : 0);
  })();
