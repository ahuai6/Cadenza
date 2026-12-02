// Frame-time probe: where a frame's time goes in the effect lyrics, in the desktop app on this machine's GPU
// (docs/TESTING.md, "帧时探针"). A clean profile with one synthetic song (tests/.cache/hold128.wav, made by
// tests/fixtures/gen/synth3.py) plays from AT seconds in each style; after it settles, each mode is recorded for SECONDS:
// the frame intervals, the page's draw time per frame and its layers, and with --trace each process's main thread busy
// share from a Chrome trace (the GPU process's is where Canvas2D raster and WebGL land), with --cpu the page's hottest
// functions. The machine's state moves GPU time by up to 2x between launches: compare within one launch (--modes).
//
//   npm run build:app && node tests/frame-probe.cjs [options]
//     --size WxH        window content size in CSS px (default 1280x800; 2444x1528 is the largest window on a
//                       2560x1600 screen)
//     --dsf N           device scale factor (default 1)
//     --styles a,b      'none' (the song's own director style), sonnet, tempera, or any motion id (default none)
//     --seconds N       recorded per mode (default 6)
//     --at N            song time each mode starts from (default 40)
//     --fps N           frame-rate cap for the run (default 0: none, so the frame rate shows the cost)
//     --gfx MODE        picture mode setting (default, optimized, lite)
//     --modes a,b,...   recorded in turn within one launch; each sets window.__probeMode first, which a temporary
//                       switch in the code being measured can read (never commit one). 'bare' empties the backdrop
//                       and screen effects. Default: one mode, 'on'
//     --trace           record a Chrome trace per mode and summarise it
//     --cpu             sample the page's CPU per mode and list the hottest functions
//     --exe PATH        a packaged Cadenza.exe instead of this checkout (release/win-unpacked/Cadenza.exe)
//     --out DIR         where traces and the JSON report go (default tests/.cache/probe)
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const { identifyBuild, initializeProfile } = require(path.join(ROOT, 'electron/profile.cjs'));

const args = process.argv.slice(2);
const opt = (name, d) => {
  const i = args.indexOf('--' + name);
  return i < 0 ? d : args[i + 1];
};
const flag = (name) => args.includes('--' + name);
const [CW, CH] = opt('size', '1280x800').split('x').map(Number);
const DSF = opt('dsf', '1'),
  STYLES = opt('styles', 'none').split(','),
  SECONDS = +opt('seconds', 6),
  AT = +opt('at', 40),
  FPS = +opt('fps', 0),
  GFX = opt('gfx', ''),
  MODES = opt('modes', 'on').split(','),
  TRACE = flag('trace'),
  CPU = flag('cpu'),
  EXE = opt('exe', ''),
  OUT = path.resolve(opt('out', path.join(ROOT, 'tests/.cache/probe')));
const WAV = path.join(ROOT, 'tests/.cache/hold128.wav');

/** A Chrome trace summarised: each main thread's busy share (outermost top-level tasks) and long tasks, the frames the
 *  GPU process presented, and its busiest inner events. */
function summariseTrace(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ev = Array.isArray(raw) ? raw : raw.traceEvents;
  const pname = new Map(),
    tname = new Map();
  for (const e of ev) {
    if (e.ph !== 'M') continue;
    if (e.name === 'process_name') pname.set(e.pid, e.args.name);
    if (e.name === 'thread_name') tname.set(e.pid + ':' + e.tid, e.args.name);
  }
  const MAIN = { CrGpuMain: 'gpu', CrRendererMain: 'page', CrBrowserMain: 'browser', VizCompositorThread: 'viz' };
  const tasks = new Map(),
    inner = new Map();
  let t0 = Infinity,
    t1 = 0;
  for (const e of ev) {
    if (e.ph !== 'X' || !e.dur) continue;
    const key = e.pid + ':' + e.tid,
      role = MAIN[tname.get(key)];
    if (!role || !/GPU|Renderer|Browser/.test(pname.get(e.pid) || '')) continue;
    if (/RunTask|ProcessTask/.test(e.name) && (e.cat || '').includes('toplevel')) {
      if (!tasks.has(key)) tasks.set(key, { role, list: [] });
      tasks.get(key).list.push([e.ts, e.dur]);
      t0 = Math.min(t0, e.ts);
      t1 = Math.max(t1, e.ts + e.dur);
    } else if (role === 'gpu') {
      const n = inner.get(e.name) || [0, 0];
      n[0] += e.dur;
      n[1]++;
      inner.set(e.name, n);
    }
  }
  const span = (t1 - t0) / 1000,
    threads = {};
  for (const { role, list } of tasks.values()) {
    list.sort((a, b) => a[0] - b[0]);
    let busy = 0,
      end = -1;
    const long = [];
    for (const [ts, d] of list)
      if (ts >= end) {
        busy += d;
        end = ts + d;
        if (d > 16000) long.push(+(d / 1000).toFixed(1));
      }
    // (the busiest thread of a role, where a role has more than one: a second renderer, a utility page)
    const share = +((busy / 1000 / span) * 100).toFixed(1);
    if (!threads[role] || threads[role].busy < share)
      threads[role] = { busy: share, long: long.length, longest: long.sort((a, b) => b - a).slice(0, 4) };
  }
  const swaps = inner.get('SkiaOutputSurfaceImplOnGpu::SwapBuffers')?.[1] || 0;
  const perFrame = (n) => +((inner.get(n)?.[0] || 0) / 1000 / Math.max(1, swaps)).toFixed(2);
  return {
    spanMs: Math.round(span),
    presented: swaps,
    threads,
    gpuPerFrameMs: {
      raster: perFrame('RasterDecoderImpl::DoRasterCHROMIUM'),
      rasterFlush: perFrame('RasterDecoderImpl::DoEndRasterCHROMIUM'),
      webgl: perFrame('WebGL'),
      swap: perFrame('SkiaOutputSurfaceImplOnGpu::SwapBuffers'),
    },
    gpuTop: [...inner]
      .sort((a, b) => b[1][0] - a[1][0])
      .slice(0, 8)
      .map(([n, [d, c]]) => `${(d / 1000).toFixed(0)} ms ${c}x ${n}`),
  };
}

(async () => {
  if (!fs.existsSync(WAV)) throw new Error(`${WAV} is missing: make the test fixtures first (docs/TESTING.md)`);
  fs.mkdirSync(OUT, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cadenza-probe-'));
  const profile = path.join(scratch, 'profile'),
    music = path.join(scratch, 'music');
  fs.mkdirSync(profile);
  fs.mkdirSync(music);
  initializeProfile(profile, identifyBuild(require(path.join(ROOT, 'package.json')).version));
  execFileSync('ffmpeg', ['-v', 'error', '-stream_loop', '3', '-i', WAV, path.join(music, 'Probe.flac')]);
  // (made-up lyrics, one line every 3.5 s)
  const stamp = (t) => `[${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}]`;
  fs.writeFileSync(
    path.join(music, 'Probe.lrc'),
    Array.from({ length: 40 }, (_, k) => `${stamp(1 + k * 3.5)}第 ${k + 1} 行 夜色里慢慢亮起的一句歌 light ${k}`).join(
      '\n',
    ),
  );
  fs.mkdirSync(path.join(profile, 'library'));
  fs.writeFileSync(
    path.join(profile, 'library', 'db.json'),
    JSON.stringify({ version: 2, folders: [music], tracks: {}, favorites: [], playlists: [], overrides: {} }),
  );
  fs.writeFileSync(
    path.join(profile, 'settings.json'),
    JSON.stringify({ closeToTray: false, rhythmEngine: 'dsp', lang: 'en', scale: 1, ...(GFX ? { gfx: GFX } : {}) }),
  );
  const app = await _electron.launch({
    executablePath: EXE || require(path.join(ROOT, 'node_modules/electron')),
    args: [...(EXE ? [] : [ROOT]), '--no-sandbox', '--force-device-scale-factor=' + DSF],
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
    [CW, CH],
  );
  await page.waitForFunction(
    () => window.__cadenza?.lib.get().tracks.length === 1 && window.__cadenza.lib.get().tracks[0].audioContentId,
    null,
    { timeout: 120000 },
  );
  const id = await page.evaluate(() => window.__cadenza.lib.get().tracks[0].id);
  const cdp = TRACE || CPU ? await page.context().newCDPSession(page) : null;
  const results = [];
  for (const STYLE of STYLES) {
    await page.evaluate(
      async ({ id, STYLE, FPS, AT }) => {
        const { api, player, layers, engine } = window.__cadenza;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        api.setVolume(0.03);
        const before = player.get().session;
        if (!player.get().session || player.get().shownId !== id) {
          await api.playIds([id], 0);
          for (let k = 0; k < 400 && (!player.get().session || player.get().session === before); k++) await sleep(25);
        }
        const s = player.get().session;
        const kept = window.__probeKept;
        if (kept && s) {
          s.style.fx = kept.fx;
          s.style.bgStyle = kept.bg;
          window.__probeKept = null;
        }
        if (STYLE !== 'none' && (s.style.engine || s.style.motion) !== STYLE) {
          api.chooseSongPreset({ kind: 'motion', id: STYLE });
          await s.flush();
          for (let k = 0; k < 200 && player.get().session === s && !s.plan; k++) await sleep(25);
        }
        for (let k = 0; k < 160 && (!player.get().session?.analysis || player.get().session.analysis.partial); k++)
          await sleep(250);
        layers.openFx();
        engine.setRender({ scale: 1, stats: true, fps: FPS });
        api.seekFile(AT);
        for (let k = 0; k < 200 && !player.get().playing; k++) {
          if (k % 40 === 0) api.toggle();
          await sleep(25);
        }
        await sleep(3000);
      },
      { id, STYLE, FPS, AT },
    );
    for (const [mi, MODE] of MODES.entries()) {
      await page.evaluate(
        ({ MODE, AT }) => {
          window.__probeMode = MODE;
          const { api, player, engine } = window.__cadenza;
          // (bare: the backdrop a plain colour and no screen effects, the world and lyrics left)
          const s = player.get().session;
          // (put back for the next mode or style: the session's own style object is changed)
          const kept = window.__probeKept;
          if (kept && s) {
            s.style.fx = kept.fx;
            s.style.bgStyle = kept.bg;
            window.__probeKept = null;
          }
          if (MODE === 'bare' && s) {
            window.__probeKept = { fx: s.style.fx, bg: s.style.bgStyle };
            s.style.fx = {};
            s.style.bgStyle = 'solid';
          }
          engine.invalidate?.();
          api.seekFile(AT);
        },
        { MODE, AT },
      );
      await page.waitForTimeout(1500);
      if (TRACE)
        await cdp.send('Tracing.start', {
          categories: 'toplevel,viz,gpu,cc,blink,disabled-by-default-devtools.timeline',
          transferMode: 'ReturnAsStream',
        });
      if (CPU) {
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
        await cdp.send('Profiler.start');
      }
      const out = await page.evaluate(
        async ({ SECONDS }) => {
          const { player, engine } = window.__cadenza;
          const draws = [],
            lay = [],
            iv = [];
          const orig = engine.draw;
          engine.draw = function (ss) {
            const old = { ...this.perf.layers };
            const t = performance.now();
            const r = orig.call(this, ss);
            draws.push(performance.now() - t);
            // (the engine keeps each layer's time as a running average; the frame's own is taken back out of it)
            const raw = {};
            for (const [k, v] of Object.entries(this.perf.layers)) raw[k] = k in old ? old[k] + (v - old[k]) / 0.1 : v;
            lay.push(raw);
            return r;
          };
          const t0 = performance.now();
          let last = t0;
          while (performance.now() - t0 < SECONDS * 1000) {
            await new Promise((r) => requestAnimationFrame(r));
            const n = performance.now();
            iv.push(n - last);
            last = n;
          }
          delete engine.draw;
          const q = (a, p) => {
            if (!a.length) return null;
            const b = a.slice().sort((x, y) => x - y);
            return +b[Math.min(b.length - 1, Math.floor(b.length * p))].toFixed(1);
          };
          const mean = (a) => +(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)).toFixed(2);
          const layers = {};
          for (const k of ['backdrop', 'world', 'lyrics', 'post', 'screen'])
            layers[k] = {
              mean: mean(lay.map((l) => l[k] ?? 0)),
              p95: q(
                lay.map((l) => l[k] ?? 0),
                0.95,
              ),
            };
          const ses = player.get().session;
          return {
            engine: ses?.style.engine ?? 'director',
            bg: ses?.style.bgStyle,
            canvas: [engine.canvas.width, engine.canvas.height],
            fps: +(iv.length / SECONDS).toFixed(1),
            interval: { p50: q(iv, 0.5), p95: q(iv, 0.95), p99: q(iv, 0.99), max: q(iv, 1) },
            over33: iv.filter((x) => x > 33).length,
            draw: { n: draws.length, mean: mean(draws), p95: q(draws, 0.95), max: q(draws, 1) },
            layers,
          };
        },
        { SECONDS },
      );
      if (CPU) {
        const { profile: prof } = await cdp.send('Profiler.stop');
        const self = new Map(),
          byId = new Map(prof.nodes.map((n) => [n.id, n]));
        prof.samples.forEach((sid, i) => {
          const f = byId.get(sid).callFrame;
          const k = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber}`;
          self.set(k, (self.get(k) || 0) + (prof.timeDeltas[i] || 0));
        });
        out.cpuTop = [...self]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 15)
          .map(([k, v]) => `${(v / 1000).toFixed(0)} ms ${k}`);
      }
      if (TRACE) {
        const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
        await cdp.send('Tracing.end');
        const { stream } = await done;
        const file = path.join(OUT, `trace-${STYLE}-${CW}x${CH}-${mi}-${MODE}.json`);
        fs.writeFileSync(file, '');
        for (;;) {
          const c = await cdp.send('IO.read', { handle: stream });
          fs.appendFileSync(file, c.data);
          if (c.eof) break;
        }
        out.trace = { file, ...summariseTrace(file) };
      }
      Object.assign(out, { style: STYLE, mode: MODE });
      results.push(out);
      const t = out.trace?.threads;
      console.log(
        `${STYLE.padEnd(8)} ${MODE.padEnd(6)} ${String(out.fps).padStart(6)} fps  p95 ${out.interval.p95} ms  ` +
          `draw ${out.draw.mean} ms (backdrop ${out.layers.backdrop.mean}, world ${out.layers.world.mean}, ` +
          `lyrics ${out.layers.lyrics.mean})` +
          (t ? `  busy: page ${t.page?.busy}% gpu ${t.gpu?.busy}%` : ''),
      );
    }
  }
  await app.close();
  const report = path.join(OUT, `report-${Date.now()}.json`);
  fs.writeFileSync(
    report,
    JSON.stringify({ size: [CW, CH], dsf: DSF, fps: FPS, gfx: GFX || 'default', results, errors }, null, 2),
  );
  console.log(`report: ${report}`);
  if (errors.length) console.log('page errors:', errors.slice(0, 5).join(' | '));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
