// Cadenza end to end, on a clean profile and a small generated library (tests/fixtures/gen/library.sh): scan →
// background rhythm analysis → library → play → the card opening into now playing (and reversed half-way) → the hand-over
// into the effect lyrics → the cursor and the bar → song changes in every view → the song's panel (with an input method)
// → MV → queue → export → workshop → hit areas → poster wall and settings. Screenshots go to the folder given as the
// first argument. Run under xvfb-run on Linux:  xvfb-run -a node tests/desktop.cjs <shots> [dark|light]
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const { identifyBuild, initializeProfile } = require('../electron/profile.cjs');
const ROOT = path.resolve(__dirname, '..'),
  CACHE = process.env.CADENZA_E2E_FIXTURES || path.join(__dirname, '.cache'),
  SHOTS = process.argv[2] || os.tmpdir();
let failed = 0;
// a page of the song panel's side rail (4.0.0-alpha.18: 主題 / 畫面 / 動態 / 特效 / 歌詞 / 匯出 — one page a tab; the
// old names of the look & style page's tabs are kept as what each test asks for: 外觀 → 畫面, 風格 and 進階 → 動態)
const RAIL = { 主題: 'theme', 外觀: 'look', 畫面: 'look', 風格: 'motion', 進階: 'motion', 動態: 'motion', 特效: 'fx' };
async function openStyle(sp, page = '外觀') {
  await openSongPanel(sp);
  await sp.locator('[data-k=' + RAIL[page] + ']').click();
  await new Promise((r) => setTimeout(r, 300));
}
async function openSongPanel(sp) {
  // The effect panel can retract while a screenshot or style transition is in progress.
  const win = sp.page(),
    { width, height } = win.viewportSize();
  if ((await sp.getAttribute('data-open')) !== 'true') {
    await win.mouse.move(width / 2, height / 2);
    await win.locator('[data-test=fx-settings]').click();
  }
  // (into the panel, through the points between, as a hand moves: 4.0.0-alpha.18 — the edge no longer reopens a panel
  // that closed under a pointer jumped onto it)
  await win.mouse.move(width - 170, height / 2, { steps: 4 });
  await win.waitForFunction(
    () => {
      const el = document.querySelector('[data-test=song-panel]');
      return el?.dataset.open === 'true' && getComputedStyle(el).transform === 'none';
    },
    null,
    { timeout: 2500 },
  );
  await win.mouse.move(width - 170, height / 2);
}
const ok = (name, pass, detail) => {
  if (!pass) failed++;
  console.log(`${pass ? 'pass' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};
(async () => {
  if (!fs.existsSync(path.join(CACHE, 'lib')))
    execFileSync('sh', [path.join(__dirname, 'fixtures', 'gen', 'library.sh'), CACHE], { stdio: 'inherit' });
  fs.mkdirSync(SHOTS, { recursive: true });
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cz-'));
  initializeProfile(prof, identifyBuild(require('../package.json').version));
  fs.mkdirSync(path.join(prof, 'library'), { recursive: true });
  fs.writeFileSync(
    path.join(prof, 'library', 'db.json'),
    JSON.stringify({
      version: 1,
      folders: [path.join(CACHE, 'lib')],
      tracks: {},
      favorites: [],
      playlists: [],
      overrides: {},
    }),
  );
  fs.writeFileSync(
    path.join(prof, 'settings.json'),
    JSON.stringify({ theme: process.argv[3] || 'dark', lang: 'zh-Hant', rhythmEngine: 'dsp' }),
  );
  const app = await electron.launch({
    executablePath: process.env.CADENZA_TEST_EXE || require(path.join(ROOT, 'node_modules', 'electron')),
    args: process.env.CADENZA_TEST_EXE ? [] : [ROOT, '--no-sandbox'],
    env: { ...process.env, CADENZA_USER_DATA: prof },
  });
  const out = path.join(prof, 'export.mp4');
  await app.evaluate(
    ({ dialog }, [mv, o]) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [mv] });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: o });
    },
    [path.join(CACHE, 'mv.mp4'), out],
  );
  const win = await app.firstWindow();
  const errs = [];
  let probing = false; // (probing: the 404 the model route's own check asks for)
  win.on('pageerror', (e) => errs.push(e.message));
  win.on('console', (m) => {
    if (m.type() === 'error' && !/Autofill/.test(m.text()) && !(probing && /404/.test(m.text())))
      errs.push(m.text() + (m.location().url ? ' ' + m.location().url : ''));
  });
  await win.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  const shot = (n) => win.screenshot({ path: path.join(SHOTS, `cz-${n}.png`) });
  const W = (ms) => win.waitForTimeout(ms);
  const expand = () => win.locator('[data-test=dock-cover]').locator('..').click();
  const C = (f, a) => win.evaluate(f, a);
  await win.locator('[data-test=titlebar] [data-test=edit-mode]').click();
  await win.locator('[data-test=titlebar] [data-test=edit-mode][aria-pressed=true]').waitFor();
  const layerIs = (l, ms = 8000) =>
    win
      .waitForFunction(
        (l) => {
          const c = window.__cadenza,
            e = c.engine,
            p = c.layers.npProgress();
          if (c.ui.get().layer !== l) return false;
          return l === 'fx'
            ? e.handoff.p > 0.999
            : l === 'np'
              ? p > 0.999 && e.handoff.p < 0.001
              : // (4.2: at rest beside the player bar the picture stays up, drawn quietly as the bar's ground)
                p < 0.001 &&
                (e.view === 'hidden' ||
                  (e.view === 'ambient' &&
                    document.querySelector('[data-test=listening-dock]')?.dataset.rest === 'true'));
        },
        l,
        { timeout: ms },
      )
      .then(
        () => true,
        () => false,
      );

  // drag regions (Windows applies them under whatever is painted on top): Chromium's rule rebuilt here, drag and no-drag
  // rectangles in document order, then every control the pointer can reach is sampled at five points
  const dragHits = () =>
    C(() => {
      const regs = [];
      let sane = false;
      for (const el of document.querySelectorAll('*')) {
        const cs = getComputedStyle(el),
          v = cs.getPropertyValue('app-region') || cs.getPropertyValue('-webkit-app-region');
        if (!v || v === 'none' || v === 'auto' || cs.display === 'none' || cs.visibility !== 'visible') continue;
        if (el.dataset.test === 'titlebar' && v === 'drag') sane = true;
        for (const r of el.getClientRects()) regs.push({ drag: v === 'drag', r });
      }
      const inDrag = (x, y) => {
        let d = false;
        for (const g of regs) if (x >= g.r.left && x <= g.r.right && y >= g.r.top && y <= g.r.bottom) d = g.drag;
        return d;
      };
      const bad = new Set();
      for (const el of document.querySelectorAll(
        'button, [role=slider], input, select, textarea, label, [role=listitem]',
      )) {
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        for (const [fx, fy] of [
          [0.5, 0.5],
          [0.12, 0.5],
          [0.88, 0.5],
          [0.5, 0.15],
          [0.5, 0.85],
        ]) {
          const x = r.left + r.width * fx,
            y = r.top + r.height * fy,
            top = document.elementFromPoint(x, y);
          if (!top || !(el === top || el.contains(top))) continue;
          if (inDrag(x, y)) bad.add(el.getAttribute('aria-label') || el.textContent.slice(0, 20) || el.tagName);
        }
      }
      return { sane, bad: [...bad] };
    });

  /* ---------- scan and background analysis ---------- */
  await win.waitForFunction(() => document.querySelectorAll('[role=listitem], [role=tab]').length > 0, null, {
    timeout: 30000,
  });
  const t0 = Date.now();
  let st = null;
  for (;;) {
    st = await C(() =>
      window.cadenzaLib.get().then((v) => ({
        n: v.tracks.length,
        prot: v.tracks.filter((t) => t.protected).length,
        an: v.tracks.filter((t) => t.analyzed > 0).length,
        covers: v.tracks.filter((t) => t.cover).length,
        lrc: v.tracks.filter((t) => t.lrc).length,
      })),
    );
    if (st.an >= 3 || Date.now() - t0 > 90000) break;
    await W(500);
  }
  ok(
    'scan: 4 files, 1 protected (listed, never decoded), covers and lyrics found',
    st.n === 4 && st.prot === 1 && st.covers === 2 && st.lrc === 2,
    JSON.stringify(st),
  );
  ok(
    'rhythm analysis: every playable song analysed in the background and cached',
    st.an === 3,
    `${st.an}/3 in ${((Date.now() - t0) / 1000).toFixed(1)} s`,
  );
  const ids = await C(() =>
    window.cadenzaLib.get().then((v) => Object.fromEntries(v.tracks.map((t) => [t.title, t.id]))),
  );
  const cached = await C(
    (id) =>
      window.cadenzaLib.analysis(id, 4).then(
        (a) =>
          a && {
            v: a.version,
            engine: a.engine,
            beats: a.beats.length,
            events: a.events.length,
            bpm: Math.round(a.tempo.bpm),
            spec: (a.spec || []).length,
          },
      ),
    ids['晨光'],
  );
  ok(
    "rhythm cache: the SDK's own analysis, versioned, saying which engine found the beats",
    cached &&
      cached.v === 4 &&
      (cached.engine === 'neural' || cached.engine === 'dsp') &&
      cached.beats > 20 &&
      cached.events > 20 &&
      cached.spec === 6,
    JSON.stringify(cached),
  );
  await win.waitForFunction(() => !!window.__cadenza.player.get().shownId);
  ok(
    'startup: restores a paused track in the dock with the library in front',
    (await layerIs('none')) &&
      (await C(() => !window.__cadenza.player.get().playing)) &&
      (await win.locator('[data-test=dock-cover]').isVisible()),
    JSON.stringify(
      await C(() => ({
        layer: window.__cadenza.ui.get().layer,
        playing: window.__cadenza.player.get().playing,
        cover: (() => {
          const el = document.querySelector('[data-test=dock-cover]');
          if (!el) return null;
          const r = el.getBoundingClientRect(),
            st = getComputedStyle(el);
          return { w: r.width, h: r.height, vis: st.visibility, op: st.opacity };
        })(),
      })),
    ),
  );
  ok(
    'startup: Songs is selected by default',
    (await win.locator('[data-test=shelves] [aria-current="page"]').getAttribute('data-section')) === 'songs',
  );
  await win.emulateMedia({ reducedMotion: 'reduce' });
  const dockQueue = win.locator('[data-test=listening-dock] [data-queue-button]');
  await dockQueue.click();
  const reducedQueue = await C(() => {
    const el = document.querySelector('[data-test=queue]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      opacity: getComputedStyle(el).opacity,
      onScreen: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
    };
  });
  ok('queue: opens visibly from the dock with reduced motion', reducedQueue?.opacity === '1' && reducedQueue.onScreen);
  await dockQueue.click();
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  await win.locator('[data-test=shelves]').getByRole('button', { name: '歌曲', exact: true }).click();
  await W(500);
  await shot('songs');
  ok(
    "shelves: the library's sections as chapters, the chosen one marked",
    (await win
      .locator('[data-test=shelves]')
      .getByRole('button', { name: '歌曲', exact: true })
      .getAttribute('aria-current')) === 'page' && (await win.locator('h1', { hasText: '歌曲' }).count()) > 0,
  );
  // the song rows line up: every column starts at the same x in every row
  const cols = await C(() =>
    [...document.querySelectorAll('[role=list] [role=listitem]')].map((r) =>
      [...r.children].map((c) => Math.round(c.getBoundingClientRect().left)),
    ),
  );
  ok(
    "library: every row's columns line up",
    cols.length === 4 && cols.every((r) => r.join() === cols[0].join()),
    JSON.stringify(cols.map((r) => r.slice(1, 6))),
  );
  await win.locator('[data-test=shelves]').getByRole('button', { name: '專輯', exact: true }).click();
  await W(400);
  await shot('albums');
  const pages = await C(() => {
    const tab = (label) =>
      [...document.querySelectorAll('[data-test=shelves] button')].find((b) => b.textContent.trim() === label);
    return new Promise((resolve) => {
      const frames = [];
      tab('歌曲').click();
      setTimeout(() => tab('演出者').click(), 45);
      setTimeout(() => tab('類型').click(), 80);
      const start = performance.now();
      const check = () => {
        frames.push([...document.querySelectorAll('[data-test=sheet] h1')].map((e) => e.textContent.trim()));
        if (performance.now() - start < 420) requestAnimationFrame(check);
        else resolve(frames);
      };
      requestAnimationFrame(check);
    });
  });
  ok(
    'shelves: headings never stack and rapid switching lands on the latest tab',
    pages.every((frame) => frame.length <= 1) && pages.at(-1)?.[0] === '類型',
    JSON.stringify([...new Set(pages.flat())]),
  );
  await win.locator('[data-test=shelves]').getByRole('button', { name: '歌曲', exact: true }).click();
  await W(300);

  /* ---------- play ---------- */
  await win.locator('[role=listitem]', { hasText: '晨光' }).dblclick();
  await win.waitForFunction(() => window.__cadenza.engine.isPlaying && window.__cadenza.engine.time > 0.5, null, {
    timeout: 20000,
  });
  const p1 = await C(() => {
    const s = window.__cadenza.player.get().session;
    return {
      title: s.spec.song.title,
      lines: s.doc.lines.length,
      beats: s.map.beats.length,
      audio: s.map.hasAudio,
      intro: s.plan.titles.intro && s.plan.titles.intro.kind,
    };
  });
  ok(
    'play: the song plays with its lyrics, its analysed beats and an intro title',
    p1.title === '晨光' && p1.lines >= 6 && p1.beats > 20 && p1.audio && !!p1.intro,
    JSON.stringify(p1),
  );
  await shot('playing');
  // (4.5.0 after: the player bar lies over the title bar's corner at rest, and the window's buttons under it took no
  // clicks — each must be the topmost thing at its own centre, and a real click at that point must work)
  {
    const hits = await C(() =>
      [...document.querySelectorAll('button[aria-label]')]
        .filter((b) => b.closest('[class*=winbtns]') && !b.closest('[inert]'))
        .map((b) => {
          const q = b.getBoundingClientRect(),
            x = q.x + q.width / 2,
            y = q.y + q.height / 2;
          const top = document.elementFromPoint(x, y);
          return {
            label: b.getAttribute('aria-label'),
            x,
            y,
            on: q.width > 0 && x < innerWidth,
            mine: !!top && b.contains(top),
          };
        })
        .filter((h) => h.on),
    );
    const max = hits.find((h) => h.label === '最大化');
    let maxed = false;
    if (max) {
      await win.mouse.click(max.x, max.y);
      await W(600);
      maxed = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized());
      if (maxed) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].unmaximize());
      await W(600);
    }
    ok(
      "play: the window's buttons take clicks with the player bar over the title bar's corner",
      hits.length === 5 && hits.every((h) => h.mine) && maxed,
      JSON.stringify({ hits: hits.map((h) => [h.label, h.mine]), maxed }),
    );
  }
  // the dock uses the same timed words and line layout as the full reading page, aligned with its song information
  {
    await win
      .waitForFunction(
        () => {
          const s = window.__cadenza.player.get().session;
          return s.doc.lines[0] && window.__cadenza.engine.time > s.doc.lines[0].t + 0.3;
        },
        null,
        { timeout: 20000 },
      )
      .catch(() => {});
    const r = await C(() => {
      const s = window.__cadenza.player.get().session,
        t = window.__cadenza.engine.time,
        L = [...s.doc.lines].reverse().find((l) => l.t - 0.15 <= t),
        box = document.querySelector('[data-test=bar-lyric]'),
        line = box?.querySelector('[data-test=line][data-on="true"]'),
        tx = line?.textContent.trim();
      const b = box && box.getBoundingClientRect(),
        inner = line?.querySelector('[data-w]'),
        ir = inner && inner.getBoundingClientRect();
      return {
        shown: tx,
        want: L && L.text,
        rows: box?.querySelectorAll('[data-test=line]').length,
        inside: ir && b ? ir.left >= b.left - 1 && ir.left < b.right : false,
      };
    });
    ok(
      'listening dock: timed lyrics with multiple lines stay in their column',
      !!r.shown &&
        !!r.want &&
        r.shown.replace(/\s/g, '').startsWith(r.want.replace(/\s/g, '')) &&
        r.inside &&
        r.rows > 1,
      JSON.stringify(r),
    );
  }
  // the desktop lyrics: a window of their own with the line being sung and the two after it; locked from their own
  // button, they say so to the main window's settings; switched off, the window goes
  {
    await C(() => window.cadenzaDesktop.setSettings({ deskLyrics: true, deskLock: false }));
    let desk = null;
    for (let i = 0; i < 40 && !desk; i++) {
      await W(250);
      desk = app.windows().find((w) => w.url().endsWith('#desk')) || null;
    }
    let lines = [],
      locked = false,
      tools = false,
      shadow = false,
      gone = false,
      // (4.5.0 after: the startup mask stood over the lines for its whole 6 s fallback — the window has none)
      mask = true;
    if (desk) {
      await desk.waitForSelector('p', { timeout: 8000 }).catch(() => {});
      mask = await desk.evaluate(() => {
        const b = document.getElementById('boot');
        return !!b && getComputedStyle(b).display !== 'none';
      });
      lines = await desk.$$eval('p', (ps) => ps.map((p) => p.textContent));
      await app.evaluate(({ BrowserWindow, screen }) => {
        const overlay = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#desk'));
        const b = overlay.getBounds();
        const original = screen.getCursorScreenPoint;
        screen.getCursorScreenPoint = () => ({ x: b.x + 30, y: b.y + Math.round(b.height / 2) });
        setTimeout(() => {
          screen.getCursorScreenPoint = original;
        }, 2200);
      });
      tools = await desk
        .waitForFunction(() => getComputedStyle(document.querySelector('nav')).opacity === '1')
        .then(
          () => true,
          () => false,
        );
      shadow = await desk
        .locator('p')
        .first()
        .evaluate((p) => {
          // (4.0.0-alpha.24: the readable edge is a text shadow and a halo, no longer a drop-shadow filter — the filter
          // blurred the type; what must hold is that the line itself does not clip and its text's clip leaves room
          // for the whole halo, half the line's size each way)
          const s = getComputedStyle(p),
            ink = getComputedStyle(p.firstElementChild);
          return (
            s.overflow === 'visible' &&
            s.textShadow !== 'none' &&
            parseFloat(ink.paddingTop) >= parseFloat(s.fontSize) * 0.5 &&
            parseFloat(ink.paddingLeft) >= parseFloat(s.fontSize) * 0.5
          );
        });
      await desk.screenshot({ path: path.join(SHOTS, 'cz-desktop-lyrics.png') });
      await desk.evaluate(() => window.cadenzaDesktop.deskOp('lock'));
      await W(500);
      locked = await C(() => window.__cadenza.settings.get().deskLock === true);
      await C(() => window.cadenzaDesktop.setSettings({ deskLyrics: false, deskLock: false }));
      for (let i = 0; i < 20 && !gone; i++) {
        await W(200);
        gone = !app.windows().some((w) => w.url().endsWith('#desk'));
      }
    }
    ok(
      'desktop lyrics: show unclipped shadows and controls from the drag area, lock, and close',
      !!desk &&
        lines.length >= 1 &&
        lines.length <= 3 &&
        lines[0].length > 0 &&
        tools &&
        shadow &&
        locked &&
        gone &&
        !mask,
      JSON.stringify({ desk: !!desk, lines, tools, shadow, locked, gone, mask }),
    );
  }
  // a song change while the bar shows a late line of the last song, into one with fewer lines (here none): the bar must
  // not read a line the new song does not have (it once took the whole window white)
  {
    await C(() => {
      const s = window.__cadenza.player.get().session,
        L = s.doc.lines;
      window.__cadenza.engine.seek(L[L.length - 1].t + 0.2);
    });
    await win
      .waitForFunction(
        () => (document.querySelector('[data-test=bar-lyric]')?.textContent || '').trim().length > 0,
        null,
        { timeout: 5000 },
      )
      .catch(() => {});
    const before = errs.length;
    await C((id) => window.__cadenza.api.playIds([id], 0), ids['Night Drive']);
    await W(1500);
    const r = await C(() => ({
      card: !!document.querySelector('[data-test=card]'),
      shell: document.body.innerText.length > 50,
    }));
    ok(
      'song change with a late line shown: the bar and the window stay (no render error)',
      r.card && r.shell && errs.length === before,
      JSON.stringify({ ...r, errs: errs.slice(before) }),
    );
    await C((id) => window.__cadenza.api.playIds([id], 0), ids['晨光']);
    await win.waitForFunction(() => window.__cadenza.engine.isPlaying && window.__cadenza.engine.time > 0.5, null, {
      timeout: 20000,
    });
  }
  const fonts = await C(async () => {
    await new Promise((r) => setTimeout(r, 1500));
    await document.fonts.ready;
    const sheets = [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => l.href),
      res = performance
        .getEntriesByType('resource')
        .filter((e) => /\.woff2|fonts\.g/.test(e.name) && !e.name.startsWith('file:'));
    return {
      local: sheets.filter((h) => h.startsWith('file:') && /\/fonts\//.test(h)).length,
      remote: res.length + sheets.filter((h) => !h.startsWith('file:')).length,
      loaded: [
        ...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, ''))),
      ],
    };
  });
  ok(
    'fonts: all bundled with the app, nothing downloaded',
    fonts.local >= 1 && !fonts.remote && fonts.loaded.includes('Noto Sans TC'),
    JSON.stringify({ ...fonts, loaded: fonts.loaded.slice(0, 6) }),
  );
  // the progress bar: at the start nothing of the fill shows (no specks), the fill is a rounded clip of the track
  await C(() => {
    window.__cadenza.engine.pause();
    window.__cadenza.engine.seek(0);
  });
  await W(300);
  const pb = await win.locator('[data-test=listening-dock] [data-test=progress]').boundingBox();
  const speck = await win.screenshot({ clip: { x: pb.x, y: pb.y + pb.height / 2 - 4, width: 12, height: 8 } });
  const bright = await C(async (b64) => {
    const im = new Image();
    im.src = 'data:image/png;base64,' + b64;
    await im.decode();
    const c = document.createElement('canvas');
    c.width = im.width;
    c.height = im.height;
    const g = c.getContext('2d');
    g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let m = 0;
    for (let i = 0; i < d.length; i += 4) m = Math.max(m, (d[i] + d[i + 1] + d[i + 2]) / 3);
    return m;
  }, speck.toString('base64'));
  ok(
    'progress: the unfilled ink track has no bright artefacts',
    bright < (process.argv[3] === 'light' ? 253 : 150),
    `brightest ${bright.toFixed(0)}`,
  );
  await C(() => window.__cadenza.engine.play());

  /* ---------- the card opens into now playing: one progress, reversible at any moment ---------- */
  await expand();
  await win.waitForFunction(() => {
    const progress = window.__cadenza.layers.npProgress();
    return progress > 0.16 && progress < 0.9;
  });
  // (4.0.0-alpha.18: the playing page opens in one move out of the player bar's own block — the block grows to the left
  // to fill the window, carrying the page's cover, laid exactly on the bar's, and the player bar with its leading edge —
  // with a scrim over the library it leaves; alpha.17 slid a separate sheet in from the window's edge instead)
  const mid = await C(() => {
    const c = window.__cadenza,
      find = (name) => document.querySelector('[data-test="' + name + '"]'),
      panel = find('np-panel'),
      x = new DOMMatrix(getComputedStyle(panel).transform).m41,
      cover = find('np-cover').getBoundingClientRect(),
      dockCover = find('dock-cover').getBoundingClientRect(),
      card = find('card').getBoundingClientRect(),
      sheet = find('sheet').getBoundingClientRect();
    return {
      p: c.layers.npProgress(),
      x: Math.round(x),
      clip: !!panel.style.clipPath,
      coverTop: Math.round(cover.top),
      dockCoverTop: Math.round(dockCover.top),
      coverLeft: Math.round(cover.left),
      dockCoverLeft: Math.round(dockCover.left),
      coverOn: Math.round(cover.left - x),
      cardOn: Math.round(card.left - x),
      flying: !!find('cover-flight'),
      scrim: +find('np-scrim').style.opacity,
      sheet: sheet.left,
      paperStill: getComputedStyle(find('sheet')).transform === 'none',
      showing: panel.dataset.vis,
    };
  });
  await win.keyboard.press('Escape');
  await W(140);
  const rev = await C(() => window.__cadenza.layers.npProgress());
  ok(
    'opening: the player bar’s block grows over the window, its cover and the player bar moving with it',
    mid.p > 0 &&
      mid.p < 1 &&
      mid.clip &&
      mid.x > 0 &&
      Math.abs(mid.coverTop - mid.dockCoverTop) <= 2 &&
      mid.coverLeft <= mid.dockCoverLeft + 1 &&
      !mid.flying &&
      mid.scrim > 0 &&
      Math.abs(mid.scrim - mid.p * 0.32) < 0.02 &&
      mid.paperStill &&
      mid.sheet === 0 &&
      mid.showing === 'true',
    JSON.stringify(mid),
  );
  const closed = await layerIs('none');
  const after = await C(() => ({
    np: document.querySelector('[data-test=np]').dataset.vis,
    stage: document.querySelector('[data-test=stage]').dataset.vis,
    view: window.__cadenza.engine.view,
    rest: document.querySelector('[data-test=listening-dock]').dataset.rest,
    source: getComputedStyle(document.querySelector('[data-test=dock-cover]')).opacity,
    shown: getComputedStyle(document.querySelector('[data-test=dock-cover]')).visibility,
  }));
  ok(
    'reversed half-way: the spread contracts and hands the artwork back to the dock',
    // (4.2: back at rest the sheet stays as the player bar's ground — clipped to the bar, its picture drawn there
    // quietly, the page's words hidden — so the stage shows and the view is 'ambient'; until then it all went)
    rev < 0.99 &&
      closed &&
      after.np === 'false' &&
      after.stage === 'true' &&
      after.view === 'ambient' &&
      after.rest === 'true' &&
      after.source === '1' &&
      after.shown === 'visible',
    JSON.stringify({ mid: mid.p, rev, ...after }),
  );
  await expand();
  ok('now playing: open', await layerIs('np'));
  await win.waitForSelector('[data-test=np] [data-test=line][data-on="true"]', { timeout: 12000 });
  await shot('nowplaying');
  const np = await C(() => ({
    lines: document.querySelectorAll('[data-test=np] [data-test=line]').length,
    cur: !!document.querySelector('[data-test=np] [data-test=line][data-on="true"]'),
    queue: !!document.querySelector('[data-test=card] [aria-label="播放佇列"]'),
    ambient: window.__cadenza.engine.view,
    same: window.__cadenza.engine.session === window.__cadenza.player.get().session,
  }));
  ok(
    "now playing: lyrics laid out word by word, a queue button, the backdrop is the engine's own picture of this song",
    np.lines >= 6 && np.cur && np.queue && np.ambient === 'ambient' && np.same,
    JSON.stringify(np),
  );
  // the play page over one of Folia's backgrounds (its settings: 顯示 → 背景), and back to the song's ambient field
  {
    const px = () =>
      C(() => {
        const cv = window.__cadenza.engine.canvas,
          c = document.createElement('canvas');
        c.width = 32;
        c.height = 18;
        const g = c.getContext('2d');
        g.drawImage(cv, 0, 0, 32, 18);
        const d = g.getImageData(0, 0, 32, 18).data;
        let s = 0;
        for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
        return Math.round(s / (d.length / 4) / 3);
      });
    const amb = await px();
    await C(() => window.__cadenza.ui.set({ npLyr: { ...window.__cadenza.ui.get().npLyr, bg: 'f-sora' } }));
    await W(900);
    const r = { set: await C(() => window.__cadenza.engine.pageBackdrop), lum: await px() };
    await shot('nowplaying-sora');
    await C(() => window.__cadenza.ui.set({ npLyr: { ...window.__cadenza.ui.get().npLyr, bg: 'ambient' } }));
    await W(600);
    const back = await C(() => window.__cadenza.engine.pageBackdrop);
    ok(
      "now playing: a Folia background under the page (Sora's dark sky), and the song's ambient field back",
      r.set === 'f-sora' && r.lum < amb && back === 'ambient',
      JSON.stringify({ amb, ...r, back }),
    );
  }
  // the queue from the now-playing page: modes on one line, rows lined up with the header
  await win.locator('[data-test=card] [aria-label="播放佇列"]').click();
  await W(600);
  await shot('np-queue');
  const qp = await C(() => {
    const q = document.querySelector('[data-test=queue]');
    if (!q) return null;
    const seg = q.querySelector('[role=radiogroup]'),
      rows = [...q.querySelectorAll('[role=listitem]')],
      head = q.querySelector('header b');
    return {
      segH: Math.round(seg.getBoundingClientRect().height),
      modes: seg.querySelectorAll('button').length,
      rows: rows.length,
      coverX: rows.map((r) => Math.round(r.children[1].getBoundingClientRect().left)),
      headX: Math.round(head.getBoundingClientRect().left),
      segX: Math.round(seg.getBoundingClientRect().left),
      wraps: [...seg.querySelectorAll('button')].some((b) => b.scrollHeight > b.clientHeight + 1),
    };
  });
  ok(
    'queue: the four modes on one line, rows lined up with the header',
    qp &&
      qp.modes === 4 &&
      qp.segH <= 36 &&
      !qp.wraps &&
      qp.rows >= 1 &&
      qp.coverX.every((x) => x === qp.coverX[0]) &&
      Math.abs(qp.headX - qp.segX) <= 2,
    JSON.stringify(qp),
  );
  await win.keyboard.press('Escape');
  await W(400);

  /* ---------- into the effect lyrics: the bars stay, only the middle changes (4.0.0-alpha.18; was a full blur) ---------- */
  // (these checks follow the cover theme — the cover flown into the picture's own cover, the record under the sleeve. A
  // new song's theme is 商籁 since 4.0.0, which has no cover of its own to fly to: the song is given the cover theme here)
  await C(async () => {
    const s = window.__cadenza.engine.session;
    s.applyPairing('story');
    if (s.needsFlush) await s.flush();
  });
  await W(600);
  await win.getByRole('button', { name: '特效歌詞' }).click();
  // sample the middle and the bars while it runs: the middle fades out, the view changes, the middle fades back in; the
  // player bar and the top bar never move or fade
  const ho = await C(
    () =>
      new Promise((res) => {
        const seen = [];
        const t0 = performance.now();
        const card = document.querySelector('[data-test=card]'),
          bar = document.querySelector('[data-test=np-bar]'),
          stage = document.querySelector('[data-test=stage]');
        const tick = () => {
          seen.push({
            mid: document.querySelector('[data-test=np-panel]').dataset.mid || '',
            stage: +getComputedStyle(stage).opacity,
            still: !!document.querySelector('[data-test=stage-still]'),
            carried: !!document.querySelector('[data-test=cover-carried]'),
            card: +getComputedStyle(card).opacity,
            cardY: Math.round(card.getBoundingClientRect().top),
            bar: +getComputedStyle(bar).opacity,
            view: window.__cadenza.engine.view,
          });
          // (4.0.0: 2 s, was 1.3 — the cover theme is chosen just before, so its first picture is made as it opens rather
          // than warmed in the library beforehand: about 1.35 s here from the click to the end of the swap)
          if (performance.now() - t0 < 2000) requestAnimationFrame(tick);
          else
            res({
              out: seen.some((x) => x.mid === 'out'),
              low: Math.min(...seen.map((x) => x.stage)),
              still: seen.some((x) => x.still),
              carried: seen.some((x) => x.carried),
              cardMin: Math.min(...seen.map((x) => x.card)),
              cardMoved: new Set(seen.map((x) => x.cardY)).size,
              barMin: Math.min(...seen.map((x) => x.bar)),
              last: seen[seen.length - 1],
            });
        };
        tick();
      }),
  );
  await shot('fx-opening');
  // (4.0.0-alpha.29: the picture no longer fades with the words — that went through the page's dark ground, almost a
  // black screen; a still of it is laid over the change and crosses into the new picture: the stage stays at its
  // strength, a still is seen, and none is left at the end; 4.0.0 phase 7: the cover is carried across, a copy flown from
  // the page to the picture's own cover, and none is left at the end either)
  ok(
    'into the effect lyrics: only the words and controls fade out and back, the picture crossing through a still and the cover carried across; the player bar and the top bar stay',
    ho.out &&
      ho.low > 0.75 &&
      ho.still &&
      !ho.last.still &&
      ho.carried &&
      !ho.last.carried &&
      ho.cardMin > 0.99 &&
      ho.cardMoved === 1 &&
      ho.barMin > 0.99 &&
      ho.last.view === 'effect' &&
      !ho.last.mid,
    JSON.stringify(ho),
  );
  ok('effect lyrics: open', await layerIs('fx'));
  await W(300);
  await shot('fx');
  // nothing draws an edge of its own over the picture: the page's edge is the main area's, under the full-window picture
  const edge = await C(() => {
    const np = document.querySelector('[data-test=np]'),
      st = document.querySelector('[data-test=stage]').getBoundingClientRect();
    return {
      after: getComputedStyle(np, '::after').content,
      stage: [st.left, st.top, st.width, st.height].map(Math.round),
      win: [innerWidth, innerHeight],
    };
  });
  ok(
    'effect lyrics: no page edge over the picture (the picture covers the window)',
    edge.after === 'none' &&
      edge.stage[0] === 0 &&
      edge.stage[1] === 0 &&
      edge.stage[2] === edge.win[0] &&
      edge.stage[3] === edge.win[1],
    JSON.stringify(edge),
  );
  const fx = await C(() => {
    const e = window.__cadenza.engine,
      f = e.frameAt(e.time);
    return {
      view: e.view,
      mix: f.view.effect,
      owner: f.coverOwner,
      vinyl: f.vinylOut,
      aspect: e.session.style.aspect,
      theme: e.session.style.bgStyle,
    };
  });
  ok(
    'effect lyrics: full picture at 16:10, the cover theme, the record out from under the sleeve',
    fx.view === 'effect' &&
      fx.mix > 0.99 &&
      fx.owner === 'backdrop' &&
      fx.vinyl > 0.99 &&
      fx.theme === 'cover' &&
      fx.aspect === '16:10',
    JSON.stringify(fx),
  );
  // the bar and the pointer: both hide after a still moment, both come back on any movement
  await win.mouse.move(700, 400);
  await W(3200);
  const idle = await C(() => {
    const f = document.querySelector('[data-test=fx]'),
      c = document.querySelector('[data-test=card]');
    return { bar: String(!c.hasAttribute('data-idle')), cursor: f.dataset.cursor, css: getComputedStyle(f).cursor };
  });
  await win.mouse.move(760, 430);
  await W(150);
  const woke = await C(() => {
    const f = document.querySelector('[data-test=fx]'),
      c = document.querySelector('[data-test=card]');
    return { bar: String(!c.hasAttribute('data-idle')), cursor: f.dataset.cursor, css: getComputedStyle(f).cursor };
  });
  ok(
    'effect view: pointer and bar hide when still and return on any movement',
    idle.bar === 'false' && idle.css === 'none' && woke.bar === 'true' && woke.css !== 'none',
    JSON.stringify({ idle, woke }),
  );
  await W(400);
  await shot('fx-bar');
  // the player bar is the play page's own: one row of controls under its progress line, the effect lyrics' tools in it
  const barRow = await C(() => {
    const b = document.querySelector('[data-test=card]'),
      row = b.children[1],
      kids = [...row.querySelectorAll(':scope > div')].map((k) => k.getBoundingClientRect()),
      prog = b.querySelector('[role=slider]')?.getBoundingClientRect();
    return {
      rows: new Set(kids.map((k) => Math.round(k.top + k.height / 2))).size,
      prog: prog ? Math.round(prog.width) : 0,
      list: !!b.querySelector('button[aria-label="歌詞列表"]'),
    };
  });
  ok(
    'effect view: the player bar is the play page’s, one row with a progress line and the effect lyrics’ tools',
    barRow.rows === 1 && barRow.prog > 120 && barRow.list,
    JSON.stringify(barRow),
  );

  /* ---------- song changes, in the effect view, however fast ---------- */
  const order0 = await C(() => window.__cadenza.player.get().queue.length);
  await C(
    async ([a, b, c]) => {
      const A = window.__cadenza.api;
      await A.playIds([a, b, c], 0);
    },
    [ids['晨光'], ids['Night Drive'], ids['無詞的歌']],
  );
  await W(1200);
  await C(() => {
    const A = window.__cadenza.api;
    A.next();
    A.next();
    A.next();
  });
  await W(200);
  await shot('fx-skipping');
  await win
    .waitForFunction(
      () =>
        !window.__cadenza.player.get().loading &&
        window.__cadenza.player.get().shownId === window.__cadenza.player.get().id,
      null,
      { timeout: 20000 },
    )
    .catch(() => {});
  await W(1200);
  const sk = await C(() => {
    const P = window.__cadenza.player.get(),
      e = window.__cadenza.engine,
      s = e.session;
    return {
      want: P.id,
      shown: P.shownId,
      same: s === P.session,
      key: s.spec.key,
      view: e.view,
      playing: e.isPlaying,
      intro: !!s.plan.titles.intro,
    };
  });
  ok(
    'rapid skips: the last song asked for is the one shown, in every part of the picture, still in the effect view',
    sk.want === sk.shown && sk.same && sk.key === sk.want && sk.view === 'effect' && sk.playing,
    JSON.stringify(sk),
  );
  await shot('fx-after-skips');

  /* ---------- the song's own panel ---------- */
  await C(async (id) => window.__cadenza.api.playIds([id], 0), ids['晨光']);
  await W(1500);
  await win.mouse.move(1436, 450, { steps: 6 });
  await W(800);
  await win.mouse.move(1250, 300, { steps: 8 });
  await W(200);
  ok(
    'song panel: slides in from the right edge',
    await C(() => document.querySelector('[data-test=song-panel]').dataset.open === 'true'),
  );
  await openStyle(win.locator('[data-test=song-panel]'));
  await C(() => window.__cadenza.api.editSong((s) => s.makeCustom()));
  await shot('fx-panel-bg');
  {
    const sp = win.locator('[data-test=song-panel]'),
      heads = await sp.locator('h2, h3, header').allInnerTexts();
    ok(
      'song panel: the style page Advanced holds the MV settings (no empty section)',
      (await sp.getByText('MV 畫面').count()) > 0 && (await sp.getByRole('slider').count()) >= 3,
      JSON.stringify(heads),
    );
  }
  // the colour picker of our own: its square, hue and hex; the eyedropper lays the song's cover over the square
  {
    const sp = win.locator('[data-test=song-panel]'),
      fieldBtn = sp.locator('button[aria-haspopup="dialog"]').first();
    const bg0 = await C(() => window.__cadenza.player.get().session.style.bg);
    await fieldBtn.scrollIntoViewIfNeeded();
    await fieldBtn.click();
    await W(300);
    const pop = win.locator('[data-colorpop]'),
      opened = await pop.count();
    const hex = pop.locator('input[aria-label="HEX"]');
    await hex.fill('#3366cc');
    await hex.press('Enter');
    await W(400);
    const bg = await C(() => window.__cadenza.player.get().session.style.bg);
    // Keep the colour-picking session open while asserting its cover. Native EyeDropper can cancel when an OS window
    // takes focus, even after a successful click; the assertion here is about Cadenza's overlay during the session.
    await C(() => {
      const original = window.EyeDropper;
      window.EyeDropper = class {
        open() {
          return new Promise((_, reject) => {
            window.finishEyeDropperCheck = () => {
              window.EyeDropper = original;
              delete window.finishEyeDropperCheck;
              reject(new DOMException('Test picker closed', 'AbortError'));
            };
          });
        }
      };
    });
    await pop.getByRole('button', { name: /螢幕吸色/ }).click();
    await W(400);
    await shot('fx-colorpick');
    const coverUp = await pop.locator('img').count();
    await C(() => window.finishEyeDropperCheck?.());
    await fieldBtn.click();
    await W(300); // (closed from its own swatch: the panel stays)
    const closed = (await pop.count()) === 0;
    await C((v) => window.__cadenza.api.editSong((s) => s.setStyle('bg', v)), bg0); // (the song's colour as it was, for what follows)
    ok(
      'colour picker: opens over the panel, takes a hex, and the eyedropper lays the cover over the square',
      opened === 1 && bg === '#3366cc' && coverUp === 1 && closed,
      JSON.stringify({ opened, bg, coverUp, closed }),
    );
  }
  // a Folia theme (4.0.0: chosen as a theme, no longer as a motion style): 商籟 takes over the words, locked as it comes;
  // its motion is not chosen apart, its own settings show on the motion page and its own finishing — on — alone on the
  // effects page (Cadenza's effects are not mixed into it); back to 敘事 the director has the words again
  {
    const sp = win.locator('[data-test=song-panel]');
    await openStyle(sp, '主題');
    await sp.locator('[data-test=pairing-sonnet]').click();
    await W(1500);
    const st = await C(() => {
      const x = window.__cadenza.player.get().session.style;
      return { engine: x.engine, pairing: x.pairing, custom: x.preset === 'custom' };
    });
    await openStyle(sp, '動態');
    const paired = await sp.getByText('這個主題的歌詞動態與畫面是配套的').count(),
      picker = await sp.getByRole('combobox', { name: '動態風格', exact: true }).count();
    await shot('fx-sonnet-panel');
    await W(2500);
    await shot('fx-sonnet');
    // (one's own theme from it, named first: the create button waits for a name)
    // (the panel back first: it retracts during the screenshots and the wait above, as openSongPanel says; then the
    // button on the page shown — the theme page keeps its own, hidden. 4.0.0: clicked with the panel gone, it timed out)
    await openSongPanel(sp);
    await sp.locator('[data-test=theme-from]:visible').first().click();
    const create = sp.locator('[data-test=theme-create]').first(),
      waited = await create.isDisabled();
    await sp.getByLabel('主題名稱').first().fill('我的商籟');
    await create.click();
    await W(800);
    const mine = await C(() => {
      const x = window.__cadenza.player.get().session.style;
      return { custom: x.preset === 'custom', name: x.name, engine: x.engine };
    });
    await openStyle(sp, '動態');
    const own = await sp.getByText('商籟的設定').count();
    await openStyle(sp, '特效');
    const effects = {
      frame: await sp.getByRole('checkbox', { name: '歌詞框線', exact: true }).count(),
      motes: await sp.getByRole('checkbox', { name: '光點', exact: true }).count(),
      finish: await sp.getByRole('checkbox', { name: '畫面處理', exact: true }).isChecked(),
    };
    await shot('fx-sonnet-effects');
    ok(
      'Folia theme: locked as chosen, its motion paired; one’s own named first; only its own finishing, on',
      st.engine === 'sonnet' &&
        st.pairing === 'sonnet' &&
        !st.custom &&
        paired > 0 &&
        picker === 0 &&
        waited &&
        mine.custom &&
        mine.name === '我的商籟' &&
        mine.engine === 'sonnet' &&
        own > 0 &&
        effects.frame === 0 &&
        effects.motes === 0 &&
        effects.finish,
      JSON.stringify({ st, paired, picker, waited, mine, own, effects }),
    );
    await openStyle(sp, '主題');
    await sp.locator('[data-test=pairing-tempera]').click();
    await W(1500);
    const eng2 = await C(() => window.__cadenza.player.get().session.style.engine);
    await shot('fx-tempera');
    await sp.locator('[data-test=pairing-hanabi]').click();
    await W(1500);
    const eng3 = await C(() => window.__cadenza.player.get().session.style.engine);
    await shot('fx-hanabi');
    // (4.5.0 after: 绘光 joins Folia's themes)
    await sp.locator('[data-test=pairing-lumiere]').click();
    await W(1500);
    const eng4 = await C(() => window.__cadenza.player.get().session.style.engine);
    await shot('fx-lumiere');
    await sp.locator('[data-test=pairing-story]').click();
    await W(600);
    const back = await C(() => window.__cadenza.player.get().session.style.engine ?? null);
    ok(
      'themes: 凝彩, 花火 and 绘光 take the words; 敘事 gives them back',
      eng2 === 'tempera' && eng3 === 'hanabi' && eng4 === 'lumiere' && back === null,
      JSON.stringify({ eng2, eng3, eng4, back }),
    );
    // (one's own theme again for what follows: its knobs are set below)
    await C(() => window.__cadenza.api.editSong((s) => s.makeCustom()));
    await W(300);
  }
  // the font picker: its names are baked pictures — opening it loads no face (it used to load thirty, and stall)
  {
    const sp = win.locator('[data-test=song-panel]'),
      links = () => C(() => document.querySelectorAll('link[rel=stylesheet][href*="fonts/"]').length);
    await openStyle(sp, '外觀');
    const before = await links(),
      t0 = Date.now();
    await sp.getByRole('combobox', { name: '字體' }).click();
    await W(500);
    const open = await C(() => document.querySelectorAll('[role=option]').length),
      took = Date.now() - t0;
    const baked = await C(
      () =>
        [...document.querySelectorAll('[role=option] span')].filter(
          (e) => /^url\(/.test(getComputedStyle(e).webkitMaskImage) && getComputedStyle(e).fontSize === '0px',
        ).length,
    );
    await shot('fx-fontpicker');
    const after = await links();
    await sp.getByRole('combobox', { name: '字體' }).click();
    await W(300);
    ok(
      'font picker: opens with every name a baked picture, loading no face',
      open > 30 && baked > 30 && after === before,
      JSON.stringify({ open, baked, before, after, took }),
    );
  }
  // a knob the plan reads: dragging it does not replan at every step — only once it is let go
  {
    const sp = win.locator('[data-test=song-panel]');
    await openStyle(sp, '進階');
    const r = await C(async () => {
      const s = window.__cadenza.player.get().session,
        inp = [...document.querySelectorAll('[data-test=song-panel] input[type=range]')].find(
          (i) => i.labels?.[0]?.textContent === '速度',
        );
      if (!inp) return { found: false };
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set,
        v0 = s.version,
        k0 = s.style.k.speed ?? 1,
        wait = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 1; i <= 10; i++) {
        set.call(inp, String(k0 + i * 0.02));
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(40);
      }
      await wait(300);
      const during = s.version - v0,
        live = s.style.k.speed;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(1500);
      const after = s.version - v0;
      // (and back as it was, for what follows)
      set.call(inp, String(k0));
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(1200);
      return { found: true, during, after, live: +live.toFixed(2), want: +(k0 + 0.2).toFixed(2) };
    });
    ok(
      'knobs: dragging one the plan reads replans only once it is let go (its value follows the drag)',
      r.found && r.during === 0 && r.after >= 1 && r.live === r.want,
      JSON.stringify(r),
    );
  }
  // a rebuild waits for the segmenter and the face; asked for again meanwhile (every frame does), it is still the one
  {
    const r = await C(async () => {
      const s = window.__cadenza.player.get().session,
        v0 = s.version;
      // (each rebuild ends in one replan: twenty asks while one waits make one rebuild, one replan)
      s.setSpacing(s.spec.spacing);
      await Promise.all(Array.from({ length: 20 }, () => s.flush()));
      const builds = s.version - v0;
      // the colour split, struck on accents: switched on, its cues are made at once (a replan of the cues alone)
      const was = !!s.style.fx.chroma,
        v1 = s.version,
        cues0 = s.plan.cues;
      s.setEffect('chroma', !was);
      await s.flush();
      const recued = s.version - v1,
        sameplan = s.plan.cues !== cues0;
      s.setEffect('chroma', was);
      await s.flush();
      return { builds, recued, sameplan };
    });
    ok(
      'rebuilds: one at a time however often asked for; switching the colour split remakes its cues at once',
      r.builds === 1 && r.recued === 1 && r.sameplan,
      JSON.stringify(r),
    );
  }
  // a replan is made off the page's thread (engine/plan.worker.ts): the frames go on while it runs, and the plan is laid
  // out from the widths the page measured (every one of them there)
  {
    const r = await C(async () => {
      const c = window.__cadenza,
        s = c.player.get().session,
        st0 = { ...c.planStats },
        v0 = s.version,
        was = s.style.motion || 'story';
      let gap = 0,
        last = performance.now(),
        on = true;
      const tick = () => {
        const n = performance.now();
        gap = Math.max(gap, n - last);
        last = n;
        if (on) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      await new Promise((r) => setTimeout(r, 300));
      // (the longest wait between frames with nothing being planned, then while a replan runs: a frame here is slow —
      // a software canvas — so the replan is judged against the frames' own pace, not a fixed figure)
      gap = 0;
      await new Promise((r) => setTimeout(r, 700));
      const baseGap = gap;
      gap = 0;
      const t0 = performance.now();
      c.api.editSong((x) => x.applyMotion(was === 'waltz' ? 'groove' : 'waltz'));
      await s.flush();
      const ms = performance.now() - t0;
      const replanGap = gap;
      c.api.editSong((x) => x.applyMotion(was));
      await s.flush();
      on = false;
      return {
        worker: c.planStats.worker - st0.worker,
        here: c.planStats.here - st0.here,
        miss: c.planStats.miss,
        workerMs: Math.round(c.planStats.ms),
        totalMs: Math.round(ms),
        baseGap: Math.round(baseGap),
        replanGap: Math.round(replanGap),
        replans: s.version - v0,
      };
    });
    // the performance overlay (settings) over the effect lyrics: frame rate, the time per layer, the GPU lyric layer
    {
      await C(() => window.__cadenza.setSettings({ perfHud: true }));
      await W(1500);
      const r = await C(() => {
        const c = window.__cadenza,
          P = c.engine.perf,
          el = document.querySelector('[data-test=perf-hud]');
        return {
          shown: !!el,
          text: el ? el.textContent.slice(0, 60) : '',
          fps: Math.round(P.fps),
          layers: Object.keys(P.layers).length,
          gpu: c.gpuStats.on,
          quads: c.gpuStats.quads,
          webgl2: !!document.createElement('canvas').getContext('webgl2'),
        };
      });
      await shot('fx-perf');
      await C(() => window.__cadenza.setSettings({ perfHud: false }));
      await W(300);
      const gone = await C(() => !document.querySelector('[data-test=perf-hud]'));
      // (no WebGL2 here — Electron without a graphics card — the lyric layer is drawn as before, and says so)
      ok(
        "performance overlay: shows the frame rate and each layer's time; the lyric layer on the GPU where WebGL2 is (else as before)",
        r.shown && r.fps > 0 && r.layers === 5 && (r.webgl2 ? r.gpu && r.quads > 0 : !r.gpu) && gone,
        JSON.stringify(r),
      );
    }
    ok(
      'planning: a replan runs in the planning worker, from the measured widths, and the frames go on meanwhile',
      r.worker >= 1 && r.here === 0 && r.miss === 0 && r.replans >= 2 && r.replanGap <= r.baseGap * 1.3 + 120,
      JSON.stringify(r),
    );
  }
  await openSongPanel(win.locator('[data-test=song-panel]'));
  await win.locator('[data-test=song-panel]').getByRole('tab', { name: '歌詞' }).click();
  await W(300);
  await shot('fx-panel-lyrics');
  // the captions' switches where the captions are, the lyrics page of the song panel (4.0.0 phase 7: off the settings
  // page); turning one off reaches the setting
  {
    const caps = win.locator('[data-test=song-panel] [data-test=fx-captions]');
    const names = await caps.getByRole('switch').allInnerTexts();
    // (the switch's own box sits under its drawn track: a listener clicks the row, its label)
    const orig = caps.getByText('顯示原詞', { exact: true });
    await orig.click();
    await W(200);
    const off = await C(() => window.__cadenza.settings.get().fxCapOrig);
    await orig.click();
    await W(200);
    const on = await C(() => window.__cadenza.settings.get().fxCapOrig);
    ok(
      'song panel: the captions switches on its lyrics page, and they set the captions',
      (await caps.getByRole('switch').count()) === 3 && off === false && on === true,
      JSON.stringify({ names, off, on }),
    );
  }
  // (4.0.0 phase 7: the draft on the lyrics' editing page, beside the lyrics to choose from)
  await win.locator('[data-test=song-panel]').getByRole('radio', { name: '編輯', exact: true }).click();
  await W(300);
  // (the draft opens line by line since 4.0.0-alpha.18; the text, with its cue toolbar, is the second way)
  await win.locator('[data-test=song-panel]').getByRole('radio', { name: '文字', exact: true }).click();
  await W(200);
  const ime = {};
  await win.locator('[data-test=song-panel] textarea').first().click();
  await C(() =>
    document
      .querySelector('[data-test=song-panel] textarea')
      .dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'ㄋ' })),
  );
  await win.mouse.move(300, 450);
  await W(1000);
  ime.composing = await C(() => document.querySelector('[data-test=song-panel]').dataset.open);
  await C(() =>
    document
      .querySelector('[data-test=song-panel] textarea')
      .dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' })),
  );
  await W(1000);
  ime.typing = await C(() => document.querySelector('[data-test=song-panel]').dataset.open);
  await C(() => document.activeElement.blur());
  await win.mouse.move(320, 460);
  await W(1000);
  ime.left = await C(() =>
    document.querySelector('[data-test=song-panel]')
      ? document.querySelector('[data-test=song-panel]').dataset.open
      : 'gone',
  );
  ok(
    'song panel: typing with an input method keeps it open; it closes once focus and pointer leave',
    ime.composing === 'true' && ime.typing === 'true' && ime.left !== 'true',
    JSON.stringify(ime),
  );
  await win.mouse.move(1436, 450, { steps: 6 });
  await W(800);
  await win.mouse.move(1250, 300, { steps: 8 });
  await W(200);
  console.log('      panel', await C(() => document.querySelector('[data-test=song-panel]')?.dataset.open));
  // the cue symbols: Alt + a number types its symbol at the cursor, and its key above the text does the same
  {
    const ta = win.locator('[data-test=song-panel] textarea').first();
    await ta.click();
    await win.keyboard.press('Control+End');
    await win.keyboard.press('Alt+1');
    await win.locator('[data-test=song-panel]').getByRole('toolbar').getByRole('button', { name: /#3/ }).click();
    await W(200);
    const v = await ta.inputValue(),
      keys = await win.locator('[data-test=song-panel]').getByRole('toolbar').getByRole('button').count();
    ok(
      'lyrics editor: cue symbols typed at the cursor, by Alt + their key or their button',
      v.endsWith('#1#3') && keys === 5,
      JSON.stringify({ tail: v.slice(-12), keys }),
    );
    await win.keyboard.press('Backspace');
    await win.keyboard.press('Backspace');
    await win.keyboard.press('Backspace');
    await win.keyboard.press('Backspace');
    await C(() => document.activeElement.blur());
  }
  await openStyle(win.locator('[data-test=song-panel]'), '風格');
  await C(() =>
    window.__cadenza.api.editSong((s) => {
      if (!s.custom) s.makeCustom();
      s.setKnob('energy', 1.6);
    }),
  );
  await W(1000);
  const saved = await C(
    (id) =>
      window.cadenzaLib
        .song(id)
        .then((s) => ({ k: s && s.style && s.style.k && s.style.k.energy, custom: s && s.style && s.style.preset })),
    ids['晨光'],
  );
  ok(
    'song panel: editing makes a custom theme bound to the song and saves it',
    saved.k === 1.6 && saved.custom === 'custom',
    JSON.stringify(saved),
  );
  {
    const r = await C(async () => {
      const s = window.__cadenza.player.get().session,
        look = { bg: s.style.bg, font: s.style.font, bgStyle: s.style.bgStyle },
        was = s.style.motion || 'story';
      const opts = [...document.querySelectorAll('[data-test=song-panel] [role=radio]')].map((b) => b.textContent);
      window.__cadenza.api.editSong((x) => x.applyMotion('float'));
      await s.flush();
      const after = {
        cut: s.style.cut,
        ltype: s.style.ltype,
        bg: s.style.bg,
        font: s.style.font,
        bgStyle: s.style.bgStyle,
      };
      window.__cadenza.api.editSong((x) => x.applyMotion(was));
      await s.flush();
      return {
        opts: opts.slice(0, 2),
        same: after.bg === look.bg && after.font === look.font && after.bgStyle === look.bgStyle,
        after,
      };
    });
    ok(
      'style pane: a motion style is chosen apart from the look (the look stays)',
      r.same && r.after.cut === 'hover' && r.after.ltype === 'orbit',
      JSON.stringify(r),
    );
  }
  // 我的風格: named and saved from the pane, shown as the chosen style, and taken in again after another one
  {
    const P = win.locator('[data-test=song-panel]'),
      f = P.getByLabel('風格名稱');
    await f.fill('我的測試');
    await f.press('Enter');
    await P.getByRole('button', { name: '存成我的風格' }).click();
    const shown = await win
      .locator('[data-test=song-panel] [role=combobox]', { hasText: '我的測試' })
      .first()
      .textContent({ timeout: 3000 })
      .catch(() => '');
    const r = await C(async (shown) => {
      const s = window.__cadenza.player.get().session,
        // (kept with the library since 4.0.0 phase 2, no longer in the page's localStorage)
        list = (await window.cadenzaKept.get('motions')) || [],
        e = list[0];
      window.__cadenza.api.editSong((x) => {
        x.applyMotion('float');
        x.setKnob('energy', 1);
      });
      await s.flush();
      const away = [s.style.cut, s.style.k.energy, s.style.motionId];
      window.__cadenza.api.editSong((x) => x.applySavedMotion(e.motion, e.id, e.name));
      await s.flush();
      return {
        n: list.length,
        name: e && e.name,
        shown,
        away,
        back: [s.style.cut, s.style.k.energy, s.style.motionName],
      };
    }, shown);
    ok(
      'my styles: a motion saved under a name, shown as the chosen style, and taken in again (camera and knobs)',
      r.n === 1 &&
        r.name === '我的測試' &&
        r.shown.startsWith('我的測試') &&
        r.away[2] === null &&
        r.back[1] === 1.6 &&
        r.back[2] === '我的測試',
      JSON.stringify(r),
    );
  }
  await shot('fx-panel-motion');
  await win.mouse.move(700, 450);
  await W(1200);

  /* ---------- MV ---------- */
  // Keep this track from naturally ending during the binding and fade checks on slower runs.
  await C(() => window.__cadenza.api.seekFile(5));
  await win.waitForFunction(() => {
    const t = window.__cadenza.engine.t;
    return t >= 4 && t < 12;
  });
  await win.mouse.move(700, 860);
  await W(300);
  await win.locator('[data-test=card]').getByRole('button', { name: 'MV' }).click();
  await W(400);
  await shot('fx-mvbind');
  await win.locator('[data-test=modal]').getByRole('button', { name: /選擇/ }).click();
  // (the clip loads, then fades in: waited for up to six seconds rather than for a fixed time)
  const mvNow = () =>
    C(() => {
      const e = window.__cadenza.engine;
      return { on: e.mv.on, k: e.mv.k, bg: e.session.style.bgStyle, ready: window.__cadenza.player.get().mv.ready };
    });
  let mv = await mvNow();
  for (let i = 0; i < 30 && !(mv.on && mv.ready && mv.k > 0.99); i++) {
    await W(200);
    mv = await mvNow();
  }
  ok(
    "MV mode: bound, fading in over the song's own backdrop",
    mv.on && mv.ready && mv.k > 0.99 && mv.bg === 'cover',
    JSON.stringify(mv),
  );
  // an MV shorter than the song: once it has run out, the song is as it is without one — whatever its theme is now
  {
    const r = await C(() => {
      const e = window.__cadenza.engine,
        s = e.session,
        d = e.mv.el.duration,
        keep = s.style.bgStyle,
        offset = e.mv.offset;
      s.style.bgStyle = 'gothic';
      // (the fixture's MV is as long as the song: started 4 s in, it runs out before the song does. 4.0.0 phase 7: the
      // director's picture ends with the song now — it used to run on 3.5 s, past the MV's end, which this check read)
      e.mv.offset = offset + 4;
      const tin = 5,
        tout = d - s.audioStart - e.mv.offset + 1.5,
        a = e.frameAt(tin),
        b = e.frameAt(tout);
      e.mv.offset = offset;
      s.style.bgStyle = keep;
      return {
        dur: s.dur,
        tout,
        during: !!(a && a.media.mv && a.media.mv.k > 0.9),
        after: b ? b.media.mv : 'none',
        stale: b ? 'mvDone' in b.media : true,
      };
    });
    ok(
      'MV shorter than the song: after it the song is as without one (no MV layer, no stand-in theme)',
      r.tout < r.dur && r.during && r.after === null && !r.stale,
      JSON.stringify(r),
    );
  }
  await shot('fx-mv');
  await C(() => window.__cadenza.api.setMvOn(false));
  await W(1200);
  // back to the page: the title bar's brand and search (above the blur) stay away — the play page covers the window, so
  // they never come back over it
  const tbBack = C(
    () =>
      new Promise((res) => {
        const seen = [];
        const t0 = performance.now();
        const tb = document.querySelector('[data-test=titlebar]'),
          brand = tb.children[0],
          mid = tb.children[1];
        const tick = () => {
          seen.push({
            b: document.querySelector('[data-test=np-panel]').dataset.mid === 'out' ? 20 : 0,
            view: window.__cadenza.engine.view,
            o: Math.max(
              +getComputedStyle(brand).opacity * (getComputedStyle(brand).visibility === 'visible'),
              +getComputedStyle(mid).opacity * (getComputedStyle(mid).visibility === 'visible'),
            ),
          });
          if (performance.now() - t0 < 1100) requestAnimationFrame(tick);
          else res(seen);
        };
        tick();
      }),
  );
  await win.keyboard.press('Escape');
  {
    const seen = await tbBack,
      early = seen.filter((x) => x.view === 'effect' && x.o > 0.02),
      lateIn = seen.filter((x) => x.view !== 'effect' && x.b > 18 && x.o > 0.6);
    const shown = seen.filter((x) => x.o > 0.02);
    ok(
      // (3.1: the title bar's places belong to the stage too — they are away only over the effect lyrics)
      'back to now playing: the brand and the places stay away over the effect lyrics, and are back on the stage',
      !early.length && shown.length > 0,
      JSON.stringify({ early: early.length, shown: shown.length, last: seen[seen.length - 1] }),
    );
  }
  ok('effect lyrics: Esc hands back to now playing', await layerIs('np'));
  await W(300);
  await shot('np-back');
  // interrupted swaps: effect lyrics and back again faster than a swap takes, then settled — the middle must be back
  // (an interrupted blur once left the whole window blurred for good; the middle swap must not leave it faded out)
  for (const [l, ms] of [
    ['fx', 120],
    ['np', 90],
    ['fx', 200],
    ['np', 60],
    ['fx', 40],
    ['np', 150],
  ]) {
    await C((l) => window.__cadenza.ui.set({ layer: l }), l);
    await W(ms);
  }
  await layerIs('np');
  await W(1200);
  const veilLeft = await C(() => {
    const p = document.querySelector('[data-test=np-panel]');
    return { mid: p.dataset.mid || '', np: +getComputedStyle(document.querySelector('[data-test=np]')).opacity };
  });
  ok(
    'transitions: swaps interrupted again and again leave the middle back once settled',
    !veilLeft.mid && veilLeft.np > 0.99,
    JSON.stringify(veilLeft),
  );
  const npEdge = await C(() => {
    const r = document.querySelector('[data-test=stage]').getBoundingClientRect(),
      n = document.querySelector('[data-test=np]').getBoundingClientRect(),
      // (the page's own bar holds the window's buttons since 4.0.0 phase 6: it covers the title bar)
      b = document.querySelector('[data-test=np-bar] [data-close]'),
      br = b && b.getBoundingClientRect(),
      hit = br && document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
    return {
      lines: (() => {
        const W = innerWidth,
          ln = document.querySelector('[data-test=np] [data-test=line]').getBoundingClientRect(),
          card = document.querySelector('[data-test=card]'),
          mid = card.querySelector('[data-test=transport]').getBoundingClientRect();
        return { W, lyricsX: Math.round(ln.left + 14), barMid: Math.round(mid.left + mid.width / 2) };
      })(),
      coverCx: Math.round(
        ((r) => r.left + r.width / 2)(document.querySelector('[data-test=np-cover]').getBoundingClientRect()),
      ),
      ellipsis: [...document.querySelectorAll('[data-test=np] *')].filter(
        (e) => getComputedStyle(e).textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth,
      ).length,
      stage: [r.left, r.top, r.width, r.height].map(Math.round),
      np: [n.left, n.top, n.width, n.height].map(Math.round),
      win: [innerWidth, innerHeight],
      close: !!(hit && b.contains(hit)),
    };
  });
  {
    const L = npEdge.lines;
    ok(
      'spread layout: the artwork is left of the reading column and transport is centred',
      npEdge.coverCx < L.W * 0.45 && L.lyricsX > L.W * 0.46 && Math.abs(L.barMid - L.W / 2) <= 10,
      JSON.stringify({ ...L, coverCx: npEdge.coverCx }),
    );
  }
  ok(
    'now playing: nothing on the page cut off with an ellipsis (long text scrolls)',
    npEdge.ellipsis === 0,
    JSON.stringify({ ellipsis: npEdge.ellipsis }),
  );
  ok(
    'now playing: the page covers the whole window, the window buttons above it',
    npEdge.stage.join() === `0,0,${npEdge.win.join()}` && npEdge.np.join() === npEdge.stage.join() && npEdge.close,
    JSON.stringify(npEdge),
  );
  ok(
    'now playing: no "now playing" label at the top (the page itself says it)',
    !(await C(() =>
      [...document.querySelectorAll('.kicker')].some((k) => k.textContent === '正在播放' && k.getClientRects().length),
    )),
  );
  await win.keyboard.press('Escape');
  ok('now playing: Esc closes into the card', await layerIs('none'));
  await W(300);

  /* ---------- lyrics typed for a song are written to its .lrc; the next song follows at the end ---------- */
  // (the .lrc target: the setting's other choice — the default, into the tags, is tested below)
  await C(() => window.__cadenza.setSettings({ lyricsTarget: 'lrc' }));
  await C(async (id) => window.__cadenza.api.playIds([id], 0), ids['無詞的歌']);
  await W(1500);
  await C(() => window.__cadenza.api.useLyrics('[00:01.00]新的第一行\n[00:05.00]第二行'));
  await W(500);
  await C(() => window.__cadenza.setSettings({ lyricsTarget: 'tag' }));
  const lrcPath = path.join(CACHE, 'lib', 'A', '02 無詞的歌.lrc'),
    lrc = fs.existsSync(lrcPath) ? fs.readFileSync(lrcPath, 'utf8') : '';
  ok(
    'lyrics: saved to the .lrc beside the audio file and shown at once',
    lrc.includes('新的第一行') && (await C(() => window.__cadenza.player.get().session.doc.lines.length === 2)),
    lrc.slice(0, 30).replace(/\s+/g, ' '),
  );
  try {
    fs.rmSync(lrcPath);
  } catch (e) {
    /* gone */
  }
  await C(async ([a, b]) => window.__cadenza.api.playIds([a, b], 0), [ids['無詞的歌'], ids['晨光']]);
  await W(1500);
  await C(() => {
    const e = window.__cadenza.engine;
    e.seek(e.session.musicEnd - 0.6);
    e.play();
  });
  await W(4000);
  ok(
    'player: the next song starts when one ends',
    await C((t) => window.__cadenza.player.get().shownId === t && window.__cadenza.engine.isPlaying, ids['晨光']),
  );

  /* ---------- queue modes and shuffle ---------- */
  {
    const modes = await C(
      async ([a, b, c]) => {
        const A = window.__cadenza.api,
          P = window.__cadenza.player,
          out = {};
        const finish = () =>
          new Promise((resolve, reject) => {
            const before = A.playback.get().generation;
            const off = A.playback.subscribe((state) => {
              if (state.generation !== before || state.phase === 'ended') {
                clearTimeout(timer);
                off();
                resolve();
              }
            });
            const timer = setTimeout(() => {
              off();
              reject(new Error('the audio did not end'));
            }, 6000);
            A.seekFile(A.playback.get().duration - 0.12);
          });
        const running = async (i) => {
          await A.playQueueAt(i);
          await new Promise((r) => setTimeout(r, 250));
        };
        await A.playIds([a, b, c], 0);
        A.setMode('one');
        await finish();
        out.one = P.get().index;
        A.setMode('loop');
        await finish();
        out.loop1 = P.get().index;
        await running(1);
        await finish();
        await running(2);
        await finish();
        out.loopWrap = P.get().index;
        A.setMode('stop');
        await running(2);
        await finish();
        out.stopIdx = P.get().index;
        out.stopPlaying = window.__cadenza.engine.isPlaying;
        A.setMode('loop');
        return out;
      },
      [ids['晨光'], ids['Night Drive'], ids['無詞的歌']],
    );
    ok(
      'queue modes: repeat one, repeat all (wraps round), stop at the end',
      modes.one === 0 && modes.loop1 === 1 && modes.loopWrap === 0 && modes.stopIdx === 2 && !modes.stopPlaying,
      JSON.stringify(modes),
    );
    const sh = await C(async () => {
      const A = window.__cadenza.api,
        q = window.__cadenza.player.get().queue.slice();
      let good = true,
        cur = 0;
      await A.playIds(q, cur);
      A.setMode('shuffle');
      for (let r = 0; r < 3; r++) {
        const seen = new Set([q[cur]]);
        for (let k = 0; k < q.length - 1; k++) {
          await A.next();
          cur = A.playback.get().index;
          if (seen.has(q[cur])) good = false;
          seen.add(q[cur]);
        }
        if (r < 2) {
          await A.next();
          cur = A.playback.get().index;
        }
      }
      A.setMode('loop');
      return good;
    });
    ok('shuffle: no repeats within a round', sh);
  }

  /* ---------- export from the library ---------- */
  await C(() => window.__cadenza.ui.set({ page: 'library', section: 'songs', detail: null }));
  await W(500);
  await win.locator('[role=listitem]', { hasText: '晨光' }).click({ button: 'right' });
  await W(300);
  // (4.0.0-alpha.42: the menu item is 匯出影片…, was 匯出 MP4…)
  await win.getByRole('menuitem', { name: /匯出影片/ }).click();
  await W(2000);
  await shot('export-dialog');
  const exOpen = await C(() => window.__cadenza.ui.get().modal && window.__cadenza.ui.get().modal.kind);
  await win.locator('[data-test=modal]').getByRole('combobox', { name: '解析度' }).click();
  await W(300);
  await win.getByRole('option', { name: /720/ }).first().click();
  await W(200);
  await win.locator('[data-test=modal]').getByRole('button', { name: '開始匯出' }).click();
  await win
    .waitForFunction(
      () => /完成/.test(document.querySelector('[data-test=modal] [role=status]')?.textContent || ''),
      null,
      { timeout: 180000 },
    )
    .catch(() => {});
  const exMsg = await C(() => document.querySelector('[data-test=modal] [role=status]')?.textContent || '');
  ok(
    'export: an MP4 of a library song, written straight to the chosen file',
    exOpen === 'export' && fs.existsSync(out) && fs.statSync(out).size > 100000,
    `${fs.existsSync(out) ? (fs.statSync(out).size / 1048576).toFixed(1) + ' MB' : 'no file'} · ${exMsg.slice(0, 80)}`,
  );
  await shot('export-done');
  await win.keyboard.press('Escape');
  await W(300);

  /* ---------- the volume balance: every song measured; one steady gain towards a like loudness ---------- */
  {
    const v = await C(() => {
      const L = window.__cadenza.lib.get().tracks.filter((t) => !t.protected),
        cur = window.__cadenza.lib.get().tracks.find((t) => t.id === window.__cadenza.player.get().shownId);
      const db =
        cur && cur.loudness
          ? Math.max(-12, Math.min(12, -14 - cur.loudness.lufs, Math.max(0, -20 * Math.log10(cur.loudness.peak) - 1)))
          : null;
      return {
        measured: L.filter((t) => t.loudness && isFinite(t.loudness.lufs)).length,
        all: L.length,
        lufs: cur && cur.loudness,
        want: db == null ? null : 10 ** (db / 20),
        got: window.__cadenza.engine.balance,
      };
    });
    ok(
      'volume balance: every playable song measured (BS.1770), the playing one at its own steady gain',
      v.measured === v.all && v.want != null && Math.abs(v.got - v.want) < 1e-6,
      JSON.stringify(v),
    );
    await C(() => window.__cadenza.setSettings({ volBalance: false }));
    await W(200);
    const off = await C(() => window.__cadenza.engine.balance);
    await C(() => window.__cadenza.setSettings({ volBalance: true }));
    await W(200);
    const back = await C(() => window.__cadenza.engine.balance);
    ok(
      'volume balance: off in the settings, the song plays at its own level; on again, the same gain',
      off === 1 && Math.abs(back - v.want) < 1e-6,
      JSON.stringify({ off, back }),
    );
  }

  /* ---------- an instrumental: marked from the song's menu — no words in the picture, the play page says it is an
     instrumental, the record theme by default ---------- */
  await win.locator('[role=listitem]', { hasText: '晨光' }).click({ button: 'right' });
  await W(300);
  await win.getByRole('menuitem', { name: '標記為純音樂' }).click();
  await W(600);
  await C((id) => window.__cadenza.api.playIds([id], 0), ids['晨光']);
  await W(2500);
  const ins = await C(() => {
    const s = window.__cadenza.engine.session;
    return {
      marked: window.__cadenza.lib.get().tracks.find((t) => t.title === '晨光').instrumental,
      lines: s.doc.lines.length,
      np:
        [...document.querySelectorAll('[data-test=np] b')]
          .map((e) => e.textContent)
          .find((t) => t.includes('純音樂')) || '',
      bg: s.style.bgStyle,
      cut: s.style.cut,
    };
  });
  ok(
    'instrumental: marked from the menu, no words in the picture, the play page says 純音樂 請欣賞, the record theme by default',
    ins.marked === true && ins.lines === 0 && ins.np === '純音樂 請欣賞' && ins.bg === 'vinyl' && ins.cut === 'center',
    JSON.stringify(ins),
  );
  await C(() => window.__cadenza.layers.openFx());
  await W(2200);
  await shot('fx-instrumental');
  await C(() => window.__cadenza.ui.set({ layer: 'none' }));
  await W(1500);
  await win.locator('[role=listitem]', { hasText: '晨光' }).click({ button: 'right' });
  await W(300);
  await win.getByRole('menuitem', { name: '取消純音樂標記' }).click();
  await W(2500);
  const ins2 = await C(() => {
    const s = window.__cadenza.engine.session;
    return {
      marked: !!window.__cadenza.lib.get().tracks.find((t) => t.title === '晨光').instrumental,
      bg: s.style.bgStyle,
      lines: s.doc.lines.length,
    };
  });
  ok(
    'instrumental: unmarked, the song is itself again (its lyrics, the default theme)',
    // (4.0.0: the default theme is 商籁, a Folia background — it was the cover theme)
    !ins2.marked && ins2.bg === 'f-latent' && ins2.lines > 1,
    JSON.stringify(ins2),
  );

  /* ---------- workshop ---------- */
  const before = await C(() => window.__cadenza.player.get().shownId);
  await C(() => window.__cadenza.engine.play());
  await W(500);
  await win.getByRole('button', { name: '歌詞工坊' }).click();
  await W(2500);
  await shot('workshop');
  const ws = await C(() => {
    const w = window.__cadenza.workshop.get().session,
      e = window.__cadenza.wsEngine;
    return {
      ws: w && w.spec.key,
      lines: w && w.doc.lines.length,
      own: e !== window.__cadenza.engine && e.session === w,
      playerPaused: !window.__cadenza.engine.isPlaying,
      canvas: !!document.querySelector('main canvas'),
    };
  });
  ok(
    'workshop: its own project and engine; the player pauses',
    ws.ws === 'workshop' && ws.lines > 3 && ws.own && ws.playerPaused && ws.canvas,
    JSON.stringify(ws),
  );
  await C(() => window.__cadenza.wsEngine.play());
  await W(1500);
  ok('workshop: plays on its own clock', await C(() => window.__cadenza.wsEngine.time > 0.5));
  await shot('workshop-playing');
  await win.getByRole('button', { name: '音樂庫' }).click();
  await W(800);
  ok(
    "workshop: leaving it stops it, the player's song is still there",
    await C((b) => !window.__cadenza.wsEngine.isPlaying && window.__cadenza.player.get().shownId === b, before),
  );

  /* ---------- hit areas in every layer ---------- */
  {
    const sts = [];
    sts.push(['library', await dragHits()]);
    await expand();
    await layerIs('np');
    sts.push(['now playing', await dragHits()]);
    await win.getByRole('button', { name: '特效歌詞' }).click();
    await layerIs('fx');
    await win.mouse.move(1436, 300);
    await W(800);
    sts.push(['effect view + panel', await dragHits()]);
    await win.keyboard.press('Escape');
    await W(300);
    await win.keyboard.press('Escape');
    await layerIs('np');
    await win.keyboard.press('Escape');
    await layerIs('none');
    await win.locator('[role=listitem]').first().click({ button: 'right' });
    await W(300);
    sts.push(['menu', await dragHits()]);
    await win.keyboard.press('Escape');
    await W(200);
    const bad = sts.filter(([, r]) => r.bad.length);
    ok(
      'hit areas: no control under a window-drag region (library, now playing, effect view, menu)',
      sts[0][1].sane && !bad.length,
      bad.map(([n, r]) => `${n}: ${r.bad.join(', ')}`).join(' | '),
    );
  }

  /* ---------- playlists made together are apart (4.0.0-alpha.41: ids were the millisecond) ---------- */
  {
    const r = await C(async () => {
      const L = window.cadenzaLib;
      const [a, b] = await Promise.all([L.playlist('create', 'Twin A', []), L.playlist('create', 'Twin B', [])]);
      await L.playlist('delete', a);
      const left = (await L.get()).playlists.filter((p) => p.name.startsWith('Twin '));
      await L.playlist('delete', b);
      return { apart: a !== b, left: left.map((p) => p.name) };
    });
    ok(
      'playlists: two made at once have their own ids; deleting one keeps the other',
      r.apart && r.left.join() === 'Twin B',
      JSON.stringify(r),
    );
  }

  /* ---------- a playlist reordered by dragging ---------- */
  {
    const pid = await C(
      (ids) => window.cadenzaLib.playlist('create', 'Drag', [ids['晨光'], ids['Night Drive'], ids['無詞的歌']]),
      ids,
    );
    await W(400);
    await C((pid) => window.__cadenza.ui.set({ page: 'library', detail: { kind: 'playlist', key: pid } }), pid);
    await W(800);
    const rows = await win.$$('[role=list] [role=listitem]');
    const a = await rows[0].boundingBox(),
      c = await rows[2].boundingBox();
    const order = () =>
      C((pid) => window.cadenzaLib.get().then((v) => v.playlists.find((p) => p.id === pid).tracks), pid);
    const names = (o) => JSON.stringify(o.map((x) => Object.keys(ids).find((k) => ids[k] === x)));
    // a press at `x` on the first row, moved down to the third
    const dragFrom = async (x, name) => {
      await win.mouse.move(a.x + x, a.y + a.height / 2);
      await win.mouse.down();
      for (let k = 1; k <= 12; k++) {
        await win.mouse.move(a.x + x, a.y + a.height / 2 + ((c.y - a.y) * k) / 12);
        await W(30);
      }
      await W(150);
      if (name) await shot(name);
      await win.mouse.up();
      await W(700);
    };
    // (dragged by its grip only, 4.0.0-alpha.35: pressed in the middle of the row, it stays where it is)
    const before = await order();
    await dragFrom(400);
    const still = await order();
    ok('playlist: a row pressed away from its grip is not dragged', names(still) === names(before), names(still));
    await dragFrom(12, 'drag');
    const moved = await order();
    ok(
      'playlist: a row dragged by its grip lands in its new place',
      moved[2] === ids['晨光'] && moved[0] === ids['Night Drive'],
      names(moved),
    );
    // another order chosen (by title: by letter first, 晨 under C): shown in it, kept as it was, and not dragged (4.0.0-alpha.35)
    await win.getByRole('combobox', { name: '排序' }).click();
    await W(300);
    await win.getByRole('option', { name: '標題' }).click();
    await W(600);
    const titles = await win.$$eval('[role=list] [role=listitem] b', (bs) => bs.map((b) => b.textContent));
    const reorderable = await win.locator('[role=list][data-reorder=true]').count();
    ok(
      'playlist: sorted by title, in that order, not to be dragged, its own order kept',
      JSON.stringify(titles) === JSON.stringify(['晨光', 'Night Drive', '無詞的歌']) &&
        reorderable === 0 &&
        names(await order()) === names(moved),
      JSON.stringify({ titles, reorderable }),
    );
    await shot('playlist-sorted');
    await win.getByRole('combobox', { name: '排序' }).click();
    await W(300);
    await win.getByRole('option', { name: '歌單順序' }).click();
    await W(400);
    // its other actions in one menu (4.0.0-alpha.35)
    await win.locator('[data-test=playlist-more]').click();
    await W(300);
    const items = await win.$$eval('[role=menuitem]', (m) => m.map((x) => x.textContent.trim()));
    ok(
      'playlist: rename, cover and delete in its "more" menu',
      ['重新命名', '刪除'].every((k) => items.some((x) => x.includes(k))) && items.some((x) => /封面/.test(x)),
      JSON.stringify(items),
    );
    await shot('playlist-more');
    // deleting asks first, and cancelling keeps it (4.0.0-alpha.41: one press deleted it)
    await win.getByRole('menuitem', { name: '刪除' }).click();
    await W(400);
    const ask = await C(() => document.querySelector('[data-test=modal]')?.textContent || '');
    await win.locator('[data-test=modal]').getByRole('button', { name: '取消' }).click();
    await W(400);
    const kept = await C((pid) => window.cadenzaLib.get().then((v) => v.playlists.some((p) => p.id === pid)), pid);
    ok(
      'playlist: deleting asks first; cancelling keeps it',
      /刪除歌單/.test(ask) && kept,
      JSON.stringify({ ask, kept }),
    );
    await C((pid) => window.cadenzaLib.playlist('delete', pid), pid);
    await C(() => window.__cadenza.ui.set({ detail: null }));
    await W(300);
  }

  /* ---------- a song analysed again from its menu: its analysis dropped, then made anew (and checked) ---------- */
  {
    await win.locator('[role=listitem]', { hasText: '晨光' }).click({ button: 'right' });
    await W(300);
    await win.getByRole('menuitem', { name: '重新讀取節奏' }).click();
    await W(400);
    const an = () => C(() => window.cadenzaLib.get().then((v) => v.tracks.find((t) => t.title === '晨光').analyzed));
    const dropped = await an();
    let back = 0;
    for (let i = 0; i < 60 && !(back > 0); i++) {
      await W(1000);
      back = await an();
    }
    ok(
      'rescan: a song analysed again from its menu (dropped, then analysed anew)',
      back > 0,
      JSON.stringify({ dropped, back }),
    );
  }
  /* ---------- a song plays while the analysis queue is held, then takes the result when the hold is released ---------- */
  {
    await C(() => window.__cadenza.pauseAnalysis(true));
    await C((id) => {
      window.__cadenza.api.forgetPrepared(id);
      return window.cadenzaLib.reanalyze([id]);
    }, ids['Night Drive']);
    const t0 = Date.now();
    await C((id) => window.__cadenza.api.playIds([id], 0), ids['Night Drive']);
    await win.waitForFunction((id) => {
      const { id: target, session, phase } = window.__cadenza.player.get();
      return target === id && session?.spec.key === id && phase === 'playing';
    }, ids['Night Drive']);
    const unanalysed = await C((id) => window.cadenzaLib.analysis(id, 4), ids['Night Drive']);
    const wait = Date.now() - t0;
    await C(() => window.__cadenza.pauseAnalysis(false));
    let st = null;
    for (let i = 0; i < 60 && st !== 'streamed'; i++) {
      await W(500);
      st = await C(() => window.__cadenza.api.rhythmState());
    }
    const r = await C(
      (id) =>
        Promise.all([window.cadenzaLib.analysis(id, 4), window.__cadenza.player.get()]).then(([a, p]) => ({
          saved: !!a && !a.partial,
          partial: !p.session?.analysis || !!p.session.analysis.partial,
          playing: p.playing,
        })),
      ids['Night Drive'],
    );
    ok(
      'streaming: an unanalysed song plays at once, the whole reading put in place while it plays (and only that one kept)',
      !unanalysed && st === 'streamed' && r.saved && !r.partial && r.playing,
      JSON.stringify({ st, wait, ...r }),
    );
  }
  /* ---------- edited lyrics written into the song's own tags (the file let go of and taken up again) ---------- */
  {
    await C((id) => window.__cadenza.api.playIds([id], 0), ids['無詞的歌']);
    await W(2500);
    const before = await C(
      (id) => window.cadenzaLib.get().then((v) => v.tracks.find((t) => t.id === id).analyzed),
      ids['無詞的歌'],
    );
    await C(() => window.__cadenza.api.useLyrics('[00:01.00]寫入標籤測試\n[00:05.00]第二行'));
    await W(1500);
    const r = await C(
      (id) =>
        Promise.all([
          window.cadenzaLib.lyrics(id),
          window.cadenzaLib.get().then((v) => v.tracks.find((t) => t.id === id)),
        ]).then(([l, t]) => ({
          src: l && l.source,
          has: !!(l && l.text.includes('寫入標籤測試')),
          analyzed: t.analyzed,
          embedded: t.embedded,
          playing: window.__cadenza.player.get().playing,
          shown: window.__cadenza.player.get().shownId === id,
        })),
      ids['無詞的歌'],
    );
    ok(
      'lyrics into the tags: written into the file, read back from it, the song playing on, its analysis kept',
      r.src === 'embedded' && r.has && r.embedded && r.shown && r.analyzed === before && before > 0,
      JSON.stringify({ ...r, before }),
    );
  }
  /* ---------- poster wall, settings, light theme ---------- */
  await win.getByRole('button', { name: '海報牆' }).click();
  // (4.2: with the song's lights up, opening the wall first plays the melt backwards — up to 1.3 s — before the glass
  // goes in 0.6 s)
  await W(2500);
  await shot('wall');
  // (4.2: the wall is the cover layer itself — the interface and the glass gone, the covers' own pictures over it, a
  // small strip of tools; Esc goes back to the library)
  const wall = await C(() => ({
    tools: !!document.querySelector('[data-test=wall-tools]'),
    covers: document.querySelectorAll('[data-test=wall] [data-key]').length,
    glass: window.__cadenza.backdrop?.().wall,
    melt: window.__cadenza.backdrop?.().melt,
    sharp: getComputedStyle(document.querySelector('[data-test=wall] [role=group]')).opacity,
    places: getComputedStyle(document.querySelector('[data-test=places]')).visibility,
    // (4.2: the hint in the tools whole in a wide window — it was cut to half the window's width by how the strip was
    // centred)
    help: (() => {
      const h = document.querySelector('[data-test=wall-tools] > span:last-child');
      return h && innerWidth >= 1200 ? h.scrollWidth <= h.clientWidth + 1 : true;
    })(),
  }));
  await win.keyboard.press('Escape');
  await W(700);
  const back = await C(() => ({
    page: window.__cadenza.ui.get().page,
    wall: !!document.querySelector('[data-test=wall]'),
  }));
  ok(
    'poster wall: the covers alone, the interface hidden, Esc back to the library',
    wall.tools &&
      wall.covers > 0 &&
      wall.glass === 1 &&
      wall.melt === 0 &&
      wall.sharp === '1' &&
      wall.places === 'hidden' &&
      wall.help &&
      back.page === 'library' &&
      !back.wall,
    JSON.stringify({ wall, back }),
  );
  await win.getByRole('button', { name: '設定' }).click();
  // (3.1.1: the rhythm, the picture and the stored data are behind "advanced")
  await win.locator('[data-test=advanced]').click();
  await W(600);
  await shot('settings');
  // the index: the last parts (which can never reach the top) are marked when picked, and at the very bottom
  {
    const ix = win.locator('nav[aria-label="設定"] button'),
      n = await ix.count();
    await ix.nth(n - 1).click();
    await W(1200);
    const r = await C(() => {
      const bs = [...document.querySelectorAll('nav[aria-label="設定"] button')];
      return { n: bs.length, cur: bs.findIndex((b) => b.hasAttribute('aria-current')) };
    });
    ok(
      'settings index: the last part, picked, is the one marked (the page cannot scroll it to the top)',
      r.n >= 5 && r.cur === r.n - 1,
      JSON.stringify(r),
    );
    await ix.nth(0).click();
    await W(1000);
  }
  // how the rhythm is read is no longer a setting (4.0.0 phase 7): nothing of it on the page; the native runtime's models
  // are shipped (a development checkout has them after `npm run fetch:models`, or names them in CADENZA_NATIVE_MODELS),
  // and where they are one Beat This! window really runs through the utility process
  {
    // Keep the fixture's beat grid stable during playback, then let the reading be the app's own.
    await C(() => window.__cadenza.setSettings({ rhythmEngine: 'auto' }));
    await W(800);
    const st = await C(() => window.cadenzaInfer.status());
    let run = null;
    if (st.models)
      run = await C(async () => {
        const t = performance.now(),
          r = await window.cadenzaInfer.run('beat', { spect: new Float32Array(1500 * 128) }),
          s = await window.cadenzaInfer.status();
        return {
          n: r.beat.length,
          m: r.downbeat.length,
          finite: [...r.beat].every(Number.isFinite),
          ep: s.ep,
          ms: Math.round(performance.now() - t),
        };
      });
    const page = await C(() => {
      const txt = document.body.innerText;
      return {
        rhythm: txt.includes('讀取節奏') || txt.includes('本機加速') || txt.includes('精確'),
        prerender: txt.includes('先準備接下來的畫面'),
        groups: [...document.querySelectorAll('[data-group] h2')].map((h) => h.textContent),
      };
    });
    ok(
      'settings: no rhythm reading or pre-rendering to choose; the picture third, out of the fold; captions and MV gone',
      st.runtime &&
        !page.rhythm &&
        !page.prerender &&
        page.groups.indexOf('畫面與流暢度') === 2 &&
        !page.groups.includes('特效歌詞字幕') &&
        !page.groups.includes('MV 畫面') &&
        page.groups.includes('診斷'),
      JSON.stringify({ st, page }),
    );
    if (st.models)
      ok(
        'native: a Beat This! window runs in the utility process',
        run && run.n === 1500 && run.m === 1500 && run.finite && (run.ep === 'cpu' || run.ep === 'dml'),
        JSON.stringify(run),
      );
  }
  // the models served to the page as cadenza://model/ (only the engine's files)
  {
    probing = true;
    const r = await C(async () => {
      const head = async (f) =>
        (await fetch('cadenza://model/' + f, { method: 'HEAD' }).catch(() => ({ status: 0 }))).status;
      return {
        beat: await head('beat_this-wgsl.bin'),
        demucs: await head('htdemucs-wgsl.bin'),
        other: await head('..%2Fpackage.json'),
      };
    });
    await W(300);
    probing = false;
    const has = require('fs').existsSync(path.join(ROOT, 'models', 'beat_this-wgsl.bin'));
    ok(
      'rhythm engine: the models served (and nothing else)',
      (!has || (r.beat === 200 && r.demucs === 200)) && r.other === 404,
      JSON.stringify({ ...r, has }),
    );
  }
  // the data group: each action asks first (cancelled here: nothing is cleared); the photosensitivity warning is shown
  {
    await C(() => window.__cadenza.setSettings({ rhythmEngine: 'dsp' }));
    const cached = () =>
      C(async () => {
        const { tracks } = await window.cadenzaLib.get();
        return tracks.filter((t) => t.analyzed > 0).map(({ id, analyzed }) => [id, analyzed]);
      });
    await win.waitForFunction(async () => (await window.cadenzaLib.get()).tracks.some((t) => t.analyzed > 0));
    const before = await cached();
    await win.getByRole('button', { name: '清除暫存資料' }).click();
    await W(400);
    await shot('settings-confirm');
    const dlg = await C(() => {
      const m = document.querySelector('[data-test=modal][data-kind=confirm]');
      return m ? m.innerText : null;
    });
    await win.locator('[data-test=modal]').getByRole('button', { name: '取消' }).click();
    await W(400);
    const modal = await C(() => !!document.querySelector('[data-test=modal]'));
    const after = await cached();
    const warn = await C(() => document.body.innerText.includes('光敏性癲癇提醒'));
    ok(
      'settings: clearing the caches asks first, and cancelling keeps them; the photosensitivity warning is shown',
      !!dlg &&
        dlg.includes('清除') &&
        !modal &&
        before.length > 0 &&
        JSON.stringify(after) === JSON.stringify(before) &&
        warn,
      JSON.stringify({ dlg: dlg && dlg.slice(0, 40), modal, before, after, warn }),
    );
  }
  await win.getByRole('radio', { name: '淺色' }).click();
  await W(600);
  await shot('settings-light');
  {
    // (4.2: the paper tone is gone and with it the choice of tone — 4.0.0 phase 6 offered neutral or paper; the window is
    // one sheet of glass, the backdrop's canvas, with acrylic blocks on it — the listener's wish, 2026-12-10)
    const look = await C(() => {
      const css = getComputedStyle(document.documentElement);
      return {
        tone: document.documentElement.dataset.tone ?? null,
        choices: [...document.querySelectorAll('[role=radio]')].map((r) => r.textContent.trim()),
        block: css.getPropertyValue('--block').trim(),
        backdrop: !!document.querySelector('canvas[aria-hidden]') && !!window.__cadenza.backdrop?.().ok,
      };
    });
    await shot('settings-white');
    ok(
      'settings: no tone to choose; the window a sheet of glass with acrylic blocks',
      look.tone === null &&
        !look.choices.includes('紙色') &&
        !look.choices.includes('中性') &&
        // (the build may write the colour as hex. 0.66 until 2026-12-11, then 0.5 — the listener: clearer blocks —, and
        // 0.66 again the same day with a gloss over it — the listener: on light, denser, whiter and more solid)
        /(0\.66\)|a8)$/.test(look.block) &&
        look.backdrop,
      JSON.stringify(look),
    );
  }
  await win.getByRole('button', { name: '音樂庫' }).click();
  await W(600);
  await shot('library-light');
  await expand();
  await layerIs('np');
  await W(300);
  await shot('np-light');
  await win.keyboard.press('Escape');
  await layerIs('none');
  const fsIcon = () =>
    C(() => document.querySelector('[data-test=titlebar] [aria-label$="全螢幕"]')?.getAttribute('aria-label'));
  const f0 = await fsIcon();
  await C(() => window.cadenzaDesktop.win('full'));
  await W(1500);
  const f1 = await fsIcon();
  await C(() => window.cadenzaDesktop.win('full'));
  await W(1500);
  const f2 = await fsIcon();
  ok(
    'full screen: the button shows enter in a window and leave in full screen',
    f0 === '全螢幕' && f1 === '結束全螢幕' && f2 === '全螢幕',
    JSON.stringify([f0, f1, f2]),
  );

  {
    // 4.0.0-alpha.29: the space is entered from the title bar and left again without a restart. The song plays on
    // through each move, the space's scene is gone once it is left (its canvas, its hooks), the heap after the later
    // round trips stays where the warm-up ones left it, and the app remembers the interface last used.
    // (2026-12-08: measured from the second trip, three trips after it, under the same 6 MB. From the first, the code
    // V8 compiles on the way and Blink's font and shaping caches filling the first time — the space's own type, ~1.4
    // and ~1 MB in a heap snapshot comparison, the app's own objects +67 KB — had it read 6.05–6.12 MB at 24f323b as
    // after it, so it failed or passed by how much of the app was used before.)
    await C((id) => window.__cadenza.api.playIds([id], 0), ids['晨光']);
    await W(1500);
    const cdp = await win.context().newCDPSession(win);
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      await W(400);
      await cdp.send('HeapProfiler.collectGarbage');
      // (the exact figure: performance.memory is rounded into coarse buckets without a launch flag)
      return (await cdp.send('Runtime.getHeapUsage')).usedSize;
    };
    const now = () => ({
      playing: window.__cadenza.player.get().playing,
      t: window.__cadenza.engine.time,
      classic: !!document.querySelector('[data-test=titlebar]'),
      space: !!document.querySelector('[data-test=space]'),
      scene: !!window.__cad || !!document.getElementById('world'),
    });
    const t0 = await C(() => window.__cadenza.engine.time);
    const trips = [];
    let heap0 = 0;
    for (let i = 0; i < 5; i++) {
      await win.locator('[data-test=enter-space]').click();
      // (asked first since 4.0.0: the rooms take the graphics card and a moment to build)
      await win.locator('[data-test=confirm-yes]').click();
      await win.waitForFunction(() => !!window.__cad && !document.querySelector('[data-shell-leaving]'), null, {
        timeout: 20000,
      });
      await W(1200);
      const inSpace = await C(now);
      if (i === 0) await shot('space-entered');
      await win.locator('#leave').click();
      await win.waitForFunction(
        () => !!document.querySelector('[data-test=titlebar]') && !document.querySelector('[data-shell-leaving]'),
        null,
        { timeout: 10000 },
      );
      await W(600);
      const back = await C(now);
      trips.push({ inSpace, back });
      if (i === 1) heap0 = await heap();
    }
    const heap1 = await heap();
    await W(800);
    const saved = JSON.parse(fs.readFileSync(path.join(prof, 'settings.json'), 'utf8')).ui;
    let last = t0;
    const flowing = trips.every(({ inSpace, back }) => {
      const on = inSpace.playing && back.playing && inSpace.t > last && back.t > inSpace.t;
      last = back.t;
      return on;
    });
    ok(
      'space: entered from the title bar and left again, the song playing on, the scene freed each time',
      flowing &&
        trips.every(
          ({ inSpace, back }) => inSpace.space && !inSpace.classic && back.classic && !back.space && !back.scene,
        ) &&
        heap1 - heap0 < 6e6 &&
        saved === 'classic',
      JSON.stringify({ trips: trips.slice(0, 2), heapGrowthMB: +((heap1 - heap0) / 1e6).toFixed(2), saved }),
    );
  }

  ok('no page errors', !errs.length, errs.slice(0, 5).join(' | '));
  await app.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
