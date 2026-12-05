// Interface probe: how smoothly the classic interface moves on this machine's GPU (docs/TESTING.md, "界面探针"). A clean
// profile with a synthetic library of SONGS songs (tests/fixtures/big-library.cjs) beside the fixture songs, one of them
// playing; background analysis held. Each scene is recorded on its own: the frame intervals (from requestAnimationFrame),
// the page's long tasks, and the renderer's own counts over the scene (layouts and style recalculations with their time,
// script time, from the DevTools Performance domain). A frame counts as dropped when it took longer than 1.5 times the
// display's frame (measured at rest first). The machine's state moves times between launches: compare within a launch.
//
//   npm run build:app && node tests/ui-probe.cjs [options]
//     --size WxH     window content size in CSS px (default 1440x900)
//     --songs N      synthetic songs (default 2000)
//     --scenes a,b   which scenes (default all): rest, scroll, shelves, expand, np, settings, wall, workshop
//     --theme T      light or dark (default light)
//     --out FILE     the JSON report (default tests/.cache/ui-probe.json)
//     --cpu          sample the page's CPU per scene and list its hottest functions (build with --minify false to read
//                    their names: npx vite build --mode app --minify false && node scripts/fonts.mjs dist-app/fonts)
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { _electron } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const { identifyBuild, initializeProfile } = require(path.join(ROOT, 'electron/profile.cjs'));
const { writeBigLibrary } = require('./fixtures/big-library.cjs');

const args = process.argv.slice(2);
const opt = (name, d) => {
  const i = args.indexOf('--' + name);
  return i < 0 ? d : args[i + 1];
};
const [W, H] = opt('size', '1440x900').split('x').map(Number);
const SONGS = Number(opt('songs', '2000'));
const ALL = ['rest', 'scroll', 'shelves', 'expand', 'np', 'settings', 'wall', 'workshop'];
const SCENES = opt('scenes', ALL.join(',')).split(',');
const CPU = args.includes('--cpu');
const OUT = opt('out', path.join(ROOT, 'tests/.cache/ui-probe.json'));
const FIXTURES = path.join(ROOT, 'tests/.cache/lib');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (a, p) => (a.length ? +a[Math.min(a.length - 1, Math.floor(p * a.length))].toFixed(1) : 0);

(async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cadenza-ui-probe-'));
  const profile = path.join(scratch, 'profile'),
    music = path.join(scratch, 'music');
  fs.mkdirSync(profile);
  fs.mkdirSync(music);
  initializeProfile(profile, identifyBuild(require(path.join(ROOT, 'package.json')).version));
  if (SONGS) writeBigLibrary(music, SONGS);
  fs.mkdirSync(path.join(profile, 'library'));
  fs.writeFileSync(
    path.join(profile, 'library', 'db.json'),
    JSON.stringify({
      version: 2,
      folders: [FIXTURES, ...(SONGS ? [music] : [])],
      tracks: {},
      favorites: [],
      playlists: [],
      overrides: {},
    }),
  );
  fs.writeFileSync(
    path.join(profile, 'settings.json'),
    JSON.stringify({ closeToTray: false, rhythmEngine: 'dsp', lang: 'zh-Hans', theme: opt('theme', 'light') }),
  );
  const app = await _electron.launch({
    executablePath: require(path.join(ROOT, 'node_modules/electron')),
    args: [ROOT, '--no-sandbox', '--force-device-scale-factor=1'],
    env: { ...process.env, CADENZA_USER_DATA: profile },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.unmaximize();
      win.setContentSize(w, h);
      win.center();
    },
    [W, H],
  );
  await page.waitForFunction(() => window.__cadenza?.pauseAnalysis && window.__cadenza.lib, null, { timeout: 60000 });
  await page.evaluate(() => window.__cadenza.pauseAnalysis(true, 'probe'));
  const t0 = Date.now();
  await page.waitForFunction((n) => window.__cadenza.lib.get().tracks.length >= n, SONGS + 3, {
    timeout: 15 * 60000,
    polling: 500,
  });
  console.log(
    `library: ${await page.evaluate(() => window.__cadenza.lib.get().tracks.length)} songs, ${Date.now() - t0} ms`,
  );
  await page.evaluate(async () => {
    const { api, lib } = window.__cadenza;
    api.setVolume(0.02);
    const all = lib.get().tracks,
      t = all.find((x) => x.cover) || all[0];
    await api.playIds(
      [
        t.id,
        ...all
          .filter((x) => x !== t)
          .slice(0, 20)
          .map((x) => x.id),
      ],
      0,
    );
  });
  await wait(4000);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () =>
    Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  // the recorder, in the page: frame intervals and long tasks between start and stop
  await page.evaluate(() => {
    const r = (window.__uiProbe = { on: false, iv: [], long: [], last: 0 });
    const tick = (t) => {
      if (r.on) {
        if (r.last) r.iv.push(t - r.last);
        r.last = t;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    new PerformanceObserver((l) => {
      if (r.on) for (const e of l.getEntries()) r.long.push(+e.duration.toFixed(1));
    }).observe({ type: 'longtask', buffered: false });
  });
  const start = () =>
    page.evaluate(() => {
      const r = window.__uiProbe;
      Object.assign(r, { on: true, iv: [], long: [], last: 0 });
    });
  const stop = () =>
    page.evaluate(() => {
      const r = window.__uiProbe;
      r.on = false;
      return { iv: r.iv.slice(), long: r.long.slice() };
    });
  const set = (o) => page.evaluate((o) => window.__cadenza.ui.set(o), o);

  // the display's own frame: the median interval at rest on a still page
  await set({ page: 'settings' });
  await wait(1200);
  await start();
  await wait(1500);
  const restIv = (await stop()).iv.sort((a, b) => a - b);
  const frame = q(restIv, 0.5) || 16.7;
  console.log(`display frame ≈ ${frame} ms`);

  const report = { size: `${W}x${H}`, songs: SONGS, frame, scenes: {} };
  const scene = async (name, body) => {
    if (!SCENES.includes(name)) return;
    const m0 = await metrics();
    if (CPU) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
      await cdp.send('Profiler.start');
    }
    await start();
    await body();
    const { iv, long } = await stop();
    const m1 = await metrics();
    let cpuTop;
    if (CPU) {
      const { profile } = await cdp.send('Profiler.stop');
      // (kept beside the report, for DevTools or a caller hunt: OUT with the scene's name)
      fs.writeFileSync(OUT.replace(/\.json$/, '') + '.' + name + '.cpuprofile', JSON.stringify(profile));
      // self time per function, from the samples' deltas
      const self = new Map(),
        byId = new Map(profile.nodes.map((n) => [n.id, n]));
      profile.samples.forEach((id, k) => {
        const n = byId.get(id),
          f = n.callFrame,
          key = `${f.functionName || '(anon)'} :${f.lineNumber + 1}`;
        self.set(key, (self.get(key) || 0) + (profile.timeDeltas[k] || 0) / 1000);
      });
      cpuTop = [...self]
        .filter(([k]) => !/^\((idle|program|garbage collector)\)/.test(k))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 14)
        .map(([k, v]) => `${v.toFixed(1)} ms ${k}`);
    }
    const d = (k) => +((m1[k] - m0[k]) * (k.endsWith('Duration') ? 1000 : 1)).toFixed(k.endsWith('Duration') ? 1 : 0);
    const s = iv.slice().sort((a, b) => a - b);
    const r = {
      frames: iv.length,
      p50: q(s, 0.5),
      p95: q(s, 0.95),
      p99: q(s, 0.99),
      max: q(s, 1),
      dropped: iv.filter((x) => x > frame * 1.5).length,
      long: long.length,
      longest: long.sort((a, b) => b - a).slice(0, 3),
      layouts: d('LayoutCount'),
      layoutMs: d('LayoutDuration'),
      styles: d('RecalcStyleCount'),
      styleMs: d('RecalcStyleDuration'),
      scriptMs: d('ScriptDuration'),
      taskMs: d('TaskDuration'),
      ...(cpuTop ? { cpuTop } : {}),
    };
    report.scenes[name] = r;
    console.log(name.padEnd(9), JSON.stringify(r));
  };

  await set({ page: 'library', section: 'songs', detail: null, layer: 'none' });
  await wait(1500);
  // at rest on the songs with one playing: what the page does every frame by itself (the dock's lyrics and wash)
  await scene('rest', () => wait(5000));
  await scene('scroll', async () => {
    await page.mouse.move(W * 0.35, H * 0.6);
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, 240);
      await wait(50);
    }
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, -240);
      await wait(50);
    }
    await wait(600);
  });
  // each shelf's turn on its own: from the choice to the second frame after it (the frame that shows it)
  if (SCENES.includes('shelves')) {
    const turns = {};
    for (const round of [0, 1, 2])
      for (const section of ['albums', 'artists', 'genres', 'playlists', 'favorites', 'songs']) {
        const ms = await page.evaluate(
          (section) =>
            new Promise((done) => {
              const t0 = performance.now();
              window.__cadenza.ui.set({ section });
              requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now() - t0)));
            }),
          section,
        );
        if (round) (turns[section] ??= []).push(+ms.toFixed(1));
        await wait(500);
      }
    report.turns = turns;
    console.log('turns    ', JSON.stringify(turns));
  }
  await scene('shelves', async () => {
    for (const round of [0, 1])
      for (const section of ['albums', 'artists', 'genres', 'playlists', 'favorites', 'songs']) {
        await set({ section });
        await wait(round ? 450 : 700);
      }
  });
  await scene('expand', async () => {
    for (let i = 0; i < 3; i++) {
      await set({ layer: 'np' });
      await wait(900);
      await set({ layer: 'none' });
      await wait(900);
    }
  });
  await scene('np', async () => {
    await set({ layer: 'np' });
    await wait(1200);
    await start();
    await wait(5000);
  });
  await set({ layer: 'none' });
  await wait(900);
  await scene('settings', async () => {
    await set({ page: 'settings' });
    await wait(800);
    await page.mouse.move(W * 0.35, H * 0.6);
    for (let i = 0; i < 30; i++) {
      await page.mouse.wheel(0, 200);
      await wait(50);
    }
    await wait(500);
  });
  await scene('wall', async () => {
    await set({ page: 'wall' });
    await wait(4000);
  });
  await scene('workshop', async () => {
    await set({ page: 'workshop' });
    await wait(4000);
  });
  report.errors = errors;
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(report, null, 1));
  console.log(errors.length ? 'page errors: ' + errors.join(' | ') : 'no page errors');
  await app.close();
  fs.rmSync(scratch, { recursive: true, force: true });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
