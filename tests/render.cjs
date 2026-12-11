// Render tests: the engine in Chromium on the harness page (npm run build:harness first, or this builds it).
//   node tests/render.cjs [check…]     checks: themes, cull, perf, digits, handoff, song
const { chromium } = require('playwright');
const path = require('path'),
  fs = require('fs'),
  { execSync } = require('child_process');
const serve = require('./serve.cjs');
const ROOT = path.resolve(__dirname, '..'),
  DIST = path.join(ROOT, 'dist-harness');
let failed = 0;
const ok = (name, pass, detail) => {
  if (!pass) failed++;
  console.log(`${pass ? 'pass' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};
const THEMES = [
  'liquid',
  'gothic',
  'cover',
  'video',
  'c:punch:stage',
  'c:glide:minimal',
  'c:waltz:geo',
  'c:punch:bokeh',
  'c:glide:f-common',
  'c:waltz:f-latent',
  'c:punch:f-sora',
  'c:glide:f-monet',
  'c:waltz:f-nomand',
];
const spec = (th) =>
  th.startsWith('c:') ? { theme: 'liquid', cut: th.split(':')[1], bg: th.split(':')[2] } : { theme: th };
const CHECKS = {
  async themes(p) {
    for (const th of THEMES) {
      const r = await p.evaluate(async (s) => {
        const ses = await H.open({ ...s, coverUrl: 'cover.jpg' });
        const cv = H.engine.canvas,
          g = cv.getContext('2d', { willReadFrequently: true }),
          out = [];
        for (const t of [0.6, 3.1, 8.4, 16.6, 21.2, ses.musicEnd + 1.5]) {
          H.engine.seek(t);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const d = g.getImageData(0, 0, cv.width, cv.height).data;
          let m = 0,
            v = 0,
            n = 0;
          for (let i = 0; i < d.length; i += 4 * 97) {
            const y = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
            m += y;
            v += y * y;
            n++;
          }
          m /= n;
          out.push(Math.sqrt(v / n - m * m));
        }
        return out;
      }, spec(th));
      ok(
        `themes: ${th} draws a picture at every moment`,
        r.every((x) => x > 2),
        r.map((x) => x.toFixed(1)).join(' '),
      );
    }
  },
  async coverDrawn(p) {
    // the cover theme draws its sleeve: the frame with the cover differs from the one without it over a good part of the picture
    const r = await p.evaluate(async () => {
      const ses = await H.open({ theme: 'cover', coverUrl: 'cover.jpg' });
      const cv = document.createElement('canvas');
      cv.width = 640;
      cv.height = 360;
      const g = cv.getContext('2d', { willReadFrequently: true });
      const draw = (owner) => {
        const f = H.engine.frameAt(2, { px: 0.5 });
        f.coverOwner = owner;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, 640, 360);
        H.drawFrame(g, f, { sig: ses.sig });
        return g.getImageData(0, 0, 640, 360).data;
      };
      const a = draw('backdrop'),
        b = draw('page');
      let d = 0;
      for (let i = 0; i < a.length; i += 4)
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) d++;
      return d / (a.length / 4);
    });
    ok('cover: the cover theme draws its sleeve', r > 0.04, r.toFixed(3));
  },
  async cull(p) {
    // the culling never removes anything that would be visible: frames with and without it are identical
    const r = await p.evaluate(async () => {
      const out = [];
      for (const th of ['liquid', 'cover']) {
        const ses = await H.open({ theme: th });
        const cv = document.createElement('canvas');
        cv.width = 640;
        cv.height = 360;
        const g = cv.getContext('2d', { willReadFrequently: true });
        let worst = 0;
        for (let t = 0.5; t < ses.musicEnd; t += 0.41) {
          const f = H.engine.frameAt(t, { px: 0.5 });
          const draw = (on) => {
            H.setCulling(on);
            g.setTransform(1, 0, 0, 1, 0, 0);
            g.clearRect(0, 0, 640, 360);
            f.vis = undefined;
            H.drawFrame(g, { ...f }, { sig: ses.sig });
            return g.getImageData(0, 0, 640, 360).data;
          };
          const a = draw(true),
            b = draw(false);
          let d = 0;
          for (let i = 0; i < a.length; i += 4)
            if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) d++;
          worst = Math.max(worst, d);
        }
        H.setCulling(true);
        out.push(worst);
      }
      return out;
    });
    ok(
      'cull: never removes a visible word (pixels identical with it off)',
      r.every((x) => x === 0),
      JSON.stringify(r),
    );
  },
  // the lyric layer on the GPU (render/gpu.ts) draws what the 2D canvas does: the same frames with it on and off, compared
  // pixel by pixel — the sharp glyphs come from bitmaps there (a hair softer at a size between two of their steps), so
  // a few edge pixels may differ a little, nothing more
  async gpu(p) {
    // (DUMP=<folder>: each look's worst frame written there, canvas | GPU | where they differ, to look at)
    const r = await p.evaluate(async (dump) => {
      const out = [];
      const png = (data) => {
        const c = document.createElement('canvas');
        c.width = 1280;
        c.height = 720;
        c.getContext('2d').putImageData(new ImageData(data, 1280, 720), 0, 0);
        return c.toDataURL('image/png');
      };
      for (const th of ['liquid', 'gothic', 'cover', 'c:punch:stage', 'c:waltz:geo']) {
        const s = th.startsWith('c:')
            ? { theme: 'liquid', cut: th.split(':')[1], bg: th.split(':')[2] }
            : { theme: th },
          ses = await H.open({ ...s, coverUrl: 'cover.jpg' });
        // (the first look opened may plan before its face has loaded — in the app the late face replans it at the next
        // frame, forgetting the stand-in face's glyphs: done here before comparing, as nothing here ticks the session)
        await document.fonts.ready;
        await ses.flush();
        const cv = document.createElement('canvas');
        cv.width = 1280;
        cv.height = 720;
        const g = cv.getContext('2d', { willReadFrequently: true });
        let worst = 0,
          mean = 0,
          n = 0,
          on = false,
          quads = 0,
          msOn = 0,
          msOff = 0;
        for (const t of [1.2, 3.1, 6.4, 9.8, 14.2, 18.5, 22.7]) {
          const f = H.engine.frameAt(t, { px: 1 });
          const draw = (gpu) => {
            H.setGpuLyrics(gpu);
            g.setTransform(1, 0, 0, 1, 0, 0);
            g.clearRect(0, 0, 1280, 720);
            const a = performance.now();
            H.drawFrame(g, { ...f, vis: undefined }, { sig: ses.sig });
            const d = g.getImageData(0, 0, 1280, 720).data;
            return [d, performance.now() - a];
          };
          draw(true);
          draw(false); // (each path's bitmaps made once)
          const [a, ta] = draw(false),
            [b, tb] = draw(true);
          on = on || H.lyrics.GPU_STATS.on;
          quads = Math.max(quads, H.lyrics.GPU_STATS.quads);
          msOff += ta;
          msOn += tb;
          let big = 0,
            sum = 0;
          for (let i = 0; i < a.length; i += 4) {
            const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
            sum += d;
            if (d > 60) big++;
          }
          if (dump && big / (a.length / 4) >= worst) {
            const diff = new Uint8ClampedArray(a.length);
            for (let i = 0; i < a.length; i += 4) {
              const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
              diff[i] = d > 60 ? 255 : d * 3;
              diff[i + 3] = 255;
            }
            out.dumps = {
              ...out.dumps,
              [th]: { t, canvas: png(new Uint8ClampedArray(a)), gpu: png(new Uint8ClampedArray(b)), diff: png(diff) },
            };
          }
          worst = Math.max(worst, big / (a.length / 4));
          mean += sum / (a.length / 4) / 3;
          n++;
        }
        H.setGpuLyrics(true);
        out.push({
          th,
          on,
          quads,
          worst: +(worst * 100).toFixed(3),
          mean: +(mean / n).toFixed(3),
          msOn: Math.round(msOn / n),
          msOff: Math.round(msOff / n),
        });
      }
      return dump ? { out, dumps: out.dumps } : out;
    }, !!process.env.DUMP);
    if (process.env.DUMP) {
      for (const [th, d] of Object.entries(r.dumps || {}))
        for (const k of ['canvas', 'gpu', 'diff'])
          fs.writeFileSync(
            path.join(process.env.DUMP, `gpu-${th.replace(/:/g, '-')}-${d.t}-${k}.png`),
            Buffer.from(d[k].split(',')[1], 'base64'),
          );
    }
    // (since 2.22 the GPU layer draws its sharp glyphs from distance fields: their edges are worked out per pixel, the
    // canvas's are rasterised — the thin outline of an unsung character differs by a fraction of a pixel along its whole
    // length, about 1 % of the picture's pixels at most. A glyph drawn wrong — an outline drawn as a fill, a glyph from
    // the wrong place in the atlas — is 3 % and more, and raises the mean past 1)
    for (const x of process.env.DUMP ? r.out : r)
      ok(
        `gpu: the lyric layer on the GPU draws what the canvas does (${x.th})`,
        x.on && x.quads > 0 && x.worst < 2 && x.mean < 1,
        JSON.stringify(x),
      );
  },
  // (2.22) on the GPU lyric layer the sharp glyphs come from distance fields, one per character: a camera moving through
  // the lyrics for a few seconds makes no sharp bitmaps under SDF_MAX (each was made per size step and paint, in the
  // frame that first needed it — the stutter), and each character's field at most once per tier
  async sdf(p) {
    const r = await p.evaluate(async () => {
      const ses = await H.open({ theme: 'liquid', cut: 'punch', coverUrl: 'cover.jpg' });
      H.setGpuLyrics(true);
      H.glyphStats.keys = [];
      const cv = document.createElement('canvas');
      cv.width = 1920;
      cv.height = 1080;
      const g = cv.getContext('2d');
      for (let i = 0; i < 180; i++) {
        const f = H.engine.frameAt(2 + i / 60, { px: 1.5 });
        H.drawFrame(g, { ...f, vis: undefined }, { sig: ses.sig });
      }
      const k = H.glyphStats.keys;
      H.glyphStats.keys = undefined;
      const sdf = k.filter((x) => x.startsWith('sdf|'));
      return {
        on: H.lyrics.GPU_STATS.on,
        sharp: k.filter((x) => x.startsWith('sharp|')).length,
        sdf: sdf.length,
        dup: sdf.length - new Set(sdf).size,
      };
    });
    ok(
      'sdf: the GPU layer draws its sharp glyphs from distance fields (no sharp bitmaps made, each field once)',
      r.on && r.sharp === 0 && r.sdf > 0 && r.dup === 0,
      JSON.stringify(r),
    );
  },
  async perf(p) {
    const measure = () =>
      p.evaluate(async () => {
        const out = {};
        // the machine's own speed: a fixed canvas workload with no Cadenza code in it (a gradient, blurred text, the picture
        // copied back scaled, one pixel read) — the frames are judged against it, so a slower machine raises both alike.
        // (4.0.0-alpha.43: run once just before each frame, and each frame judged against its own run — measured first and
        // apart, on a hybrid processor the two phases could land on different kinds of core: the same code read 10.9 and
        // 19.5 times the reference in two runs, and the check failed with no code changed since it last passed)
        const rc = document.createElement('canvas');
        rc.width = 1280;
        rc.height = 720;
        const rg = rc.getContext('2d');
        const reference = (i) => {
          const a = performance.now();
          const gr = rg.createLinearGradient(0, 0, 1280, 720);
          gr.addColorStop(0, '#203040');
          gr.addColorStop(1, '#a08060');
          rg.fillStyle = gr;
          rg.fillRect(0, 0, 1280, 720);
          rg.font = '600 48px sans-serif';
          rg.shadowColor = 'rgba(0,0,0,.5)';
          rg.shadowBlur = 12;
          rg.fillStyle = '#fff';
          for (let j = 0; j < 60; j++)
            rg.fillText('Cadenza ' + ((i * 61 + j) % 97), (j * 211) % 1100, 40 + ((j * 37) % 680));
          rg.shadowBlur = 0;
          rg.globalAlpha = 0.5;
          rg.drawImage(rc, 0, 0, 1280, 720, 40, 20, 1200, 680);
          rg.globalAlpha = 1;
          rg.getImageData(0, 0, 1, 1);
          return performance.now() - a;
        };
        for (let i = 0; i < 10; i++) reference(i);
        const refs = [];
        for (const th of ['liquid', 'gothic', 'cover']) {
          const ses = await H.open({ theme: th, coverUrl: 'cover.jpg' });
          const f0 = H.engine.frameAt(1);
          const cv = document.createElement('canvas');
          cv.width = 1280;
          cv.height = 720;
          const g = cv.getContext('2d');
          const ts = [],
            xs = [];
          // (each frame finished — one pixel read back — so the raster is paid for in every theme alike: without it only the
          // recording is timed, except in frames where an effect copies the canvas (the glass shards), which then pay for all)
          for (let i = 0; i < 90; i++) {
            const t = 2 + i / 30,
              f = H.engine.frameAt(t, { px: 1 });
            const ref = reference(i);
            const a = performance.now();
            H.drawFrame(g, f, { sig: ses.sig });
            g.getImageData(0, 0, 1, 1);
            const d = performance.now() - a;
            ts.push(d);
            xs.push(d / ref);
            refs.push(ref);
            await new Promise((r) => setTimeout(r, 0));
          }
          ts.sort((a, b) => a - b);
          xs.sort((a, b) => a - b);
          out[th] = { med: +ts[45].toFixed(1), p95: +ts[85].toFixed(1), x: +xs[45].toFixed(2) };
        }
        refs.sort((a, b) => a - b);
        out.ref = +refs[refs.length >> 1].toFixed(1);
        return out;
      });
    // (headless Chromium rasterises in software, several times slower than a GPU canvas, and how much slower depends on
    // the machine: a bound in milliseconds failed on a slow machine at the very code it was set on. So a frame is judged
    // as a multiple of the machine's own reference workload above. BASE is each theme's multiple as measured at 3.5.0
    // (three runs, within 5% of each other); a regression of more than a quarter past it fails)
    const BASE = { liquid: 9.4, gothic: 12.5, cover: 11 };
    // (4.0.0-alpha.43: up to three rounds, each theme judged by its best. Even paired, the same code read gothic 7.9–12.9
    // and cover 8.6–15.4 times the reference from round to round on this machine; a real slowdown is in every round, the
    // scheduler's in some)
    const rounds = [];
    let best = null;
    for (let k = 0; k < 3; k++) {
      const r = await measure();
      rounds.push(r);
      best = best
        ? Object.fromEntries(Object.keys(BASE).map((th) => [th, best[th].x <= r[th].x ? best[th] : r[th]]))
        : r;
      if (Object.entries(BASE).every(([th, b]) => best[th].x < b * 1.25)) break;
    }
    ok(
      'perf: a finished frame costs no more than it did at 3.5.0 (software canvas, 1280×720, against a reference workload on the same machine)',
      rounds.every((r) => r.ref > 0) && Object.entries(BASE).every(([th, b]) => best[th].x < b * 1.25),
      JSON.stringify({
        best: Object.fromEntries(Object.keys(BASE).map((th) => [th, best[th].x])),
        rounds: rounds.length,
      }),
    );
  },
  async glass(p) {
    // the shatter's own cost: the same moments drawn with the glass and, as a separate run, without it (gothic theme,
    // 1280×720, each frame finished — read back — so what is drawn is really paid for, not just recorded)
    const r = await p.evaluate(async () => {
      const ses = await H.open({ theme: 'gothic', coverUrl: 'cover.jpg' });
      const ev = H.engine.frameAt(1).plan.cues.glass[0];
      if (!ev) return { n: 0 };
      const cv = document.createElement('canvas');
      cv.width = 1280;
      cv.height = 720;
      const g = cv.getContext('2d');
      const gl = H.effects().filter((e) => e.id.startsWith('glass')),
        keep = gl.map((e) => e.draw);
      const run = async (on) => {
        gl.forEach((e, k) => {
          e.draw = on ? keep[k] : () => {};
        });
        const d = [];
        for (let i = 0; i < 30; i++) {
          const f = H.engine.frameAt(ev.t + 0.02 + i * 0.05, { px: 1 }),
            a = performance.now();
          H.drawFrame(g, f, { sig: ses.sig });
          g.getImageData(0, 0, 1, 1);
          d.push(performance.now() - a);
          await new Promise((r) => setTimeout(r, 0));
        }
        d.sort((x, y) => x - y);
        return +d[15].toFixed(1);
      };
      await run(true);
      const off = await run(false),
        on = await run(true);
      gl.forEach((e, k) => {
        e.draw = keep[k];
      });
      return { n: 1, off, on };
    });
    ok('glass: the shatter adds little to a frame', r.n > 0 && r.on < r.off * 1.25 + 4, JSON.stringify(r));
  },
  async gfx(p) {
    // the three picture modes: each draws the song (a real picture, also through a transition's blur), and the cheaper
    // two draw a transition frame at less cost than the default (software canvas, 1280×720, each frame finished)
    const r = await p.evaluate(async () => {
      const ses = await H.open({ theme: 'gothic', coverUrl: 'cover.jpg' });
      const plan = H.engine.frameAt(1).plan,
        q = plan.passages[0];
      const cv = document.createElement('canvas');
      cv.width = 1280;
      cv.height = 720;
      const g = cv.getContext('2d', { willReadFrequently: true }),
        out = {};
      const sd = () => {
        const d = g.getImageData(0, 0, 1280, 720).data;
        let m = 0,
          v = 0,
          n = 0;
        for (let i = 0; i < d.length; i += 4 * 97) {
          const y = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
          m += y;
          v += y * y;
          n++;
        }
        m /= n;
        return Math.sqrt(v / n - m * m);
      };
      for (const mode of ['default', 'optimized', 'lite']) {
        H.setGfx(mode);
        const ts = [];
        for (let i = 0; i < 12; i++) {
          const f = H.engine.frameAt(q.t - 0.05 + i * 0.01, { px: 1 }),
            a = performance.now();
          H.drawFrame(g, f, { sig: ses.sig });
          g.getImageData(0, 0, 1, 1);
          ts.push(performance.now() - a);
        }
        ts.sort((x, y) => x - y);
        const tr = sd();
        H.drawFrame(g, H.engine.frameAt(8.4, { px: 1 }), { sig: ses.sig });
        out[mode] = { ms: +ts[6].toFixed(1), sdTrans: +tr.toFixed(1), sd: +sd().toFixed(1) };
      }
      H.setGfx('default');
      return { q: !!q, ...out };
    });
    ok(
      'gfx: every mode draws the picture, through a transition too; the optimised and lite transitions cost less',
      r.q &&
        ['default', 'optimized', 'lite'].every((m) => r[m].sd > 2 && r[m].sdTrans > 1) &&
        r.optimized.ms < r.default.ms &&
        r.lite.ms < r.default.ms,
      JSON.stringify(r),
    );
  },
  async export(p) {
    // a short song with audio (a synthetic click track), exported at 360p: the MP4 has the right size, length and a soundtrack
    const r = await p.evaluate(async () => {
      const sr = 48000,
        dur = 6,
        ac = new OfflineAudioContext(2, sr * dur, sr),
        buf = ac.createBuffer(2, sr * dur, sr);
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (let b = 0; b < dur * 2; b++) {
          const i0 = Math.round((0.25 + b * 0.5) * sr);
          for (let i = 0; i < 2000 && i0 + i < d.length; i++)
            d[i0 + i] += Math.sin(i * 0.05) * Math.exp(-i / 400) * 0.8;
        }
      }
      const ses = await H.open({
        theme: 'liquid',
        lyrics: '[00:00.50]第一句 歌詞\n[00:03.00]第二句 歌詞',
        audio: buf,
        song: { on: true, title: '測試', artist: '' },
      });
      const res = await H.exportVideo(H.engine, ses, { res: 360, fps: 24, quality: 'q1', codec: 'avc' });
      // the MP4 read back through the clip reader a video background exports with (mp4box + WebCodecs): frames at the times asked
      let back = null;
      if (res.ok && res.result && res.result.blob) {
        const fs = await H.openFrameSource(res.result.blob);
        if (fs) {
          back = [];
          for (const x of [0.2, 2.5, 1.0, 5.0]) {
            const f = await fs.frameAt(x);
            back.push([f.cv.width, f.cv.height]);
          }
          fs.close();
        } else back = 'none';
      }
      return {
        ok: res.ok,
        w: res.w,
        h: res.h,
        size: res.size,
        audio: res.audio,
        reason: res.reason,
        e: res.e,
        dur: ses.dur,
        back,
      };
    });
    ok(
      'export: an MP4 at the asked size with its soundtrack',
      r.ok && r.w === 576 && r.h === 360 && r.size > 20000 && r.audio !== 'x.silent',
      JSON.stringify(r),
    );
    ok(
      'export: the MP4 reads back through the clip reader, frame by frame at any time',
      Array.isArray(r.back) && r.back.length === 4 && r.back.every(([w, h]) => w === r.w && h === r.h),
      JSON.stringify(r.back),
    );
  },
  async exportMatch(p) {
    // the same project at the same moments in the live preview and in its MP4 (4.0.0 phase 7, G8): the picture and the
    // captions alike, the soundtrack where the song's time puts it. A 16:10 page, so the preview's plan is the export's
    // (a filled view exports at 16:10). DUMP=<folder> writes each moment, the preview over the export.
    await p.setViewportSize({ width: 1280, height: 800 });
    const r = await p.evaluate(async (dump) => {
      const sr = 48000,
        dur = 7,
        ac = new OfflineAudioContext(2, sr * dur, sr),
        buf = ac.createBuffer(2, sr * dur, sr),
        clicks = [];
      for (let b = 0; b < 13; b++) clicks.push(0.3 + b * 0.5);
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (const t of clicks) {
          const i0 = Math.round(t * sr);
          for (let i = 0; i < 2400 && i0 + i < d.length; i++)
            d[i0 + i] += Math.sin(i * 0.3 + 0.6) * Math.exp(-i / 500) * 0.8;
        }
      }
      const ses = await H.open({
        theme: 'liquid',
        coverUrl: 'cover.jpg',
        lyrics: '[00:00.50]第一句 歌詞\n[00:00.50]the first line\n[00:03.00]第二句 歌詞\n[00:03.00]the second line',
        audio: buf,
        song: { on: true, title: '測試', artist: '' },
      });
      const res = await H.exportVideo(H.engine, ses, { res: 360, fps: 24, quality: 'q3', codec: 'avc' });
      if (!res.ok) return { error: res.reason || String(res.e) };
      // (both at the export's size: the preview's larger canvas drawn down to it)
      const W = res.w,
        Hh = res.h,
        pixels = (src) => {
          const c = document.createElement('canvas');
          c.width = W;
          c.height = Hh;
          const g = c.getContext('2d', { willReadFrequently: true });
          g.drawImage(src, 0, 0, W, Hh);
          return g.getImageData(0, 0, W, Hh).data;
        };
      // (the mean difference over a band of rows, 0–255 a channel)
      const diff = (a, b, y0, y1) => {
        let s = 0,
          n = 0;
        for (let y = Math.floor(y0 * Hh); y < Math.floor(y1 * Hh); y++)
          for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
            n += 3;
          }
        return +(s / n).toFixed(2);
      };
      // (how far the export's captions sit below the preview's, in pixels: the shift of its band that matches best)
      const shift = (a, b) => {
        let best = 0,
          low = Infinity;
        for (let dy = -8; dy <= 8; dy++) {
          let s = 0;
          for (let y = Math.floor(0.8 * Hh); y < Math.floor(0.97 * Hh); y++)
            for (let x = Math.floor(W * 0.3); x < W * 0.7; x++) {
              const i = (y * W + x) * 4,
                j = ((y + dy) * W + x) * 4;
              s += Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2]);
            }
          if (s < low) {
            low = s;
            best = dy;
          }
        }
        return best;
      };
      const src = await H.openFrameSource(res.result.blob),
        frames = [],
        shots = [];
      // (on the export's own frames, 24 a second: between two the file shows the earlier one)
      for (const t of [30 / 24, 54 / 24, 87 / 24, 123 / 24]) {
        const out = await src.frameAt(t);
        H.engine.seek(t);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await new Promise((r) => setTimeout(r, 120));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const live = pixels(H.engine.canvas),
          file = pixels(out.cv);
        frames.push({
          t,
          top: diff(live, file, 0, 0.75),
          captions: diff(live, file, 0.75, 1),
          capShift: shift(live, file),
        });
        if (dump) {
          const c = document.createElement('canvas');
          c.width = W;
          c.height = Hh * 2;
          const g = c.getContext('2d');
          g.drawImage(H.engine.canvas, 0, 0, W, Hh);
          g.drawImage(out.cv, 0, Hh, W, Hh);
          shots.push(c.toDataURL('image/png'));
        }
      }
      src.close();
      // the soundtrack: each click where it was in the song (the encoder's lead-in left out by the file's edit list)
      const back = await new AudioContext().decodeAudioData(await res.result.blob.arrayBuffer()),
        pcm = back.getChannelData(0),
        ar = back.sampleRate,
        offs = [];
      for (const t of clicks) {
        if (t > ses.musicEnd - 0.2) break;
        const a = Math.max(0, Math.round((t - 0.1) * ar)),
          b = Math.min(pcm.length, Math.round((t + 0.1) * ar));
        let at = -1;
        for (let i = a; i < b; i++)
          if (Math.abs(pcm[i]) > 0.2) {
            at = i;
            break;
          }
        offs.push(at < 0 ? null : +((at / ar - t) * 1000).toFixed(1));
      }
      return { w: W, h: Hh, frames, offs, shots };
    }, !!process.env.DUMP);
    for (const [i, u] of (r.shots || []).entries())
      fs.writeFileSync(path.join(process.env.DUMP, `match-${i}.png`), Buffer.from(u.split(',')[1], 'base64'));
    delete r.shots;
    // (thresholds: the same picture through a 360p H.264 and drawn at another size measured 1.3–1.5 a channel; a
    // caption line 1.5% of the height lower — 4.0.0-alpha.37's export — measured 2.0 in its band and 5 px of shift)
    ok(
      'export matches the preview: the picture at the same moments',
      !r.error && r.frames.every((f) => f.top < 4),
      JSON.stringify(r),
    );
    ok(
      'export matches the preview: the captions on the same line',
      !r.error && r.frames.every((f) => f.captions < 6 && f.capShift === 0),
      JSON.stringify(r.frames),
    );
    ok(
      'export matches the preview: the soundtrack where the song puts it (within 1 ms)',
      !r.error && r.offs.length > 8 && r.offs.every((x) => x != null && Math.abs(x) <= 1),
      JSON.stringify(r.offs),
    );
  },
  // (4.0.0 phase 7) a Folia world exported and let go leaves Pixi nothing to complain of: its renderer used to go with
  // the last filter's input still bound, and Pixi warned of a texture "destroyed while still bound to a shader"
  async foliaRelease(p) {
    const r = await p.evaluate(async () => {
      const warned = [],
        was = console.warn,
        out = {};
      console.warn = (...a) => {
        warned.push(a.join(' '));
        was(...a);
      };
      try {
        for (const m of ['sonnet', 'tempera']) {
          const ses = await H.open({ theme: 'cover', cut: 'glide', coverUrl: 'cover.jpg' });
          ses.applyMotion(m);
          await ses.flush();
          const res = await H.exportVideo(H.engine, ses, {
            res: 144,
            fps: 12,
            quality: 'q1',
            codec: 'avc',
            audio: false,
          });
          await H.open({ theme: 'cover', coverUrl: 'cover.jpg' });
          await new Promise((r) => setTimeout(r, 300));
          out[m] = res.ok;
        }
      } finally {
        console.warn = was;
      }
      return { out, bound: warned.filter((w) => w.includes('still bound')) };
    });
    ok(
      'Folia worlds exported and let go, with no texture left bound',
      r.out.sonnet && r.out.tempera && !r.bound.length,
      JSON.stringify(r),
    );
  },
  async exportCancel(p) {
    const result = await p.evaluate(async () => {
      const job = new AbortController();
      let received,
        loading,
        aborted = 0,
        writes = 0;
      const started = new Promise((resolve) => (loading = resolve));
      const ses = await H.open({
        theme: 'liquid',
        audio: {
          duration: 3,
          load(signal) {
            received = signal === job.signal;
            loading();
            return new Promise((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
            );
          },
        },
      });
      const running = H.exportVideo(H.engine, ses, {
        res: 360,
        fps: 24,
        codec: 'avc',
        signal: job.signal,
        sink: {
          write() {
            writes++;
          },
          close() {
            throw Error('cancelled export attempted to commit');
          },
          abort() {
            aborted++;
          },
        },
      });
      const preparation = await Promise.race([started.then(() => true), running.then(() => false)]);
      job.abort();
      const result = await running;
      return { preparation, received, aborted, writes, reason: result.reason, same: H.engine.session === ses };
    });
    ok(
      'export: cancel reaches the pending PCM read and preserves the preview',
      result.preparation &&
        result.received &&
        result.aborted === 1 &&
        !result.writes &&
        result.reason === 'x.cancelled' &&
        result.same,
      JSON.stringify(result),
    );
  },
  async exportMode(p) {
    // the live picture's mode is not the export's: an export draws every frame in full quality, the live picture keeps
    // its own mode meanwhile, and the setting changed in the middle of an export holds after it (nothing restores an
    // older value over it)
    const r = await p.evaluate(async () => {
      const ses = await H.open({
        theme: 'gothic',
        coverUrl: 'cover.jpg',
        lyrics: '[00:00.50]第一句 歌詞\n[00:03.00]第二句 歌詞',
      });
      H.setGfx('lite');
      const seen = new Set(),
        draw = H.drawFrame;
      let liveDuring = null;
      // (watch the mode each export frame is drawn in, and draw a live frame in the middle of the export)
      const orig = H.effects().find((e) => e.id === 'feathers-fg'),
        keep = orig.draw;
      orig.draw = (g, f, a) => {
        if (g.canvas.height < 400) seen.add(H.gfx());
        return keep(g, f, a);
      }; // (the export's canvas, 144 px: not the live preview's)
      const run = H.exportVideo(H.engine, ses, { res: 144, fps: 12, quality: 'q1', codec: 'avc', audio: false });
      await new Promise((r) => setTimeout(r, 300));
      liveDuring = H.gfx();
      H.setGfx('optimized');
      const res = await run;
      orig.draw = keep;
      const after = H.gfx();
      H.setGfx('default');
      return { ok: res.ok, seen: [...seen], liveDuring, after };
    });
    ok(
      'export: frames in full quality, the live mode kept meanwhile, a change during the export holds',
      r.ok && r.seen.length === 1 && r.seen[0] === 'default' && r.liveDuring === 'lite' && r.after === 'optimized',
      JSON.stringify(r),
    );
  },
  // the world layers (docs/records/WORLD-LAYERS.md): what Pixi's renderers keep between frames, and the liquid field's shader
  // the frame compositor (core/compositor.ts): every CSS blend mode, an isolated group and a transform, drawn on the
  // GPU and read back, against the W3C formulas computed on the CPU (core/blend.ts)
  async compose(p) {
    const r = await p.evaluate(() => {
      const { Compositor, BLEND_MODES, composite } = H.compositor;
      const W = 64,
        Hh = 32;
      const make = (f) => {
        const cv = document.createElement('canvas');
        cv.width = W;
        cv.height = Hh;
        const g = cv.getContext('2d', { willReadFrequently: true });
        const im = g.createImageData(W, Hh);
        for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) im.data.set(f(x, y), (y * W + x) * 4);
        g.putImageData(im, 0, 0);
        // (what the canvas keeps, premultiplied, 0..1: the reference starts from the same rounded values)
        const back = g.getImageData(0, 0, W, Hh).data;
        const px = (x, y) => {
          const i = (y * W + x) * 4,
            a = back[i + 3] / 255;
          return [(back[i] / 255) * a, (back[i + 1] / 255) * a, (back[i + 2] / 255) * a, a];
        };
        return { cv, px };
      };
      const bd = make((x, y) => [x * 4, 128, 255 - x * 4, 64 + y * 6]);
      // (the source opaque, its channels clear of 0 and 1: color-dodge is b / (1 − s) and color-burn
      // 1 − (1 − b) / s, and the canvas's own rounding of a source's colour — premultiplied on the GPU, not in the
      // reference — grew into tens of levels near them; the alpha is the layer's opacity, the backdrop's and sr2's)
      const sr = make((x, y) => [200, 60 + y * 5, 60 + x * 2, 255]);
      const sr2 = make((x, y) => [30 + x * 3, 220 - y * 5, 90, 180]);
      const c = Compositor.create();
      if (!c) return { none: true };
      const read = (surface) => {
        const out = document.createElement('canvas');
        out.width = W;
        out.height = Hh;
        const g = out.getContext('2d', { willReadFrequently: true });
        g.drawImage(c.present(surface), 0, 0, W, Hh, 0, 0, W, Hh);
        const d = g.getImageData(0, 0, W, Hh).data;
        return (x, y) => {
          const i = (y * W + x) * 4,
            a = d[i + 3] / 255;
          return [d[i] * a, d[i + 1] * a, d[i + 2] * a, d[i + 3]];
        };
      };
      const diff = (got, want) => {
        let worst = 0,
          sum = 0;
        for (let y = 0; y < Hh; y++)
          for (let x = 0; x < W; x++) {
            const a = got(x, y),
              b = want(x, y).map((v) => v * 255);
            for (let k = 0; k < 4; k++) {
              const e = Math.abs(a[k] - b[k]);
              worst = Math.max(worst, e);
              sum += e;
            }
          }
        return { worst: Math.round(worst * 10) / 10, mean: Math.round((sum / (W * Hh * 4)) * 100) / 100 };
      };
      const over = (x, y) => composite('normal', [0, 0, 0, 0], bd.px(x, y));
      const modes = {};
      for (const mode of BLEND_MODES) {
        const out = c.compose(W, Hh, [{ source: bd.cv }, { source: sr.cv, blend: mode, opacity: 0.8 }]);
        modes[mode] = {
          ...diff(read(out), (x, y) => composite(mode, over(x, y), sr.px(x, y), 0.8)),
          copies: c.stats.copies,
        };
      }
      // an isolated group at half: sr2 multiplied into sr apart from the backdrop, then the two over it as one
      const group = diff(
        read(
          c.compose(W, Hh, [
            { source: bd.cv },
            { layers: [{ source: sr.cv }, { source: sr2.cv, blend: 'multiply' }], opacity: 0.5 },
          ]),
        ),
        (x, y) => {
          const inside = composite('multiply', composite('normal', [0, 0, 0, 0], sr.px(x, y)), sr2.px(x, y));
          return composite('normal', over(x, y), inside, 0.5);
        },
      );
      const groups = c.stats.groups;
      // a transform: a 4 × 4 white square drawn at twice its size at (10, 6)
      const sq = document.createElement('canvas');
      sq.width = sq.height = 4;
      const sg = sq.getContext('2d');
      sg.fillStyle = '#fff';
      sg.fillRect(0, 0, 4, 4);
      const moved = read(c.compose(W, Hh, [{ source: sq, transform: [2, 0, 0, 2, 10, 6] }]));
      const placed = [moved(10, 6)[3], moved(17, 13)[3], moved(9, 6)[3], moved(18, 13)[3], moved(10, 14)[3]];
      // a surface of the device as a layer, read the right way up: the group above, drawn once more at the origin
      const first = c.compose(W, Hh, [{ source: sr.cv }]);
      const kept = c.surface(W, Hh);
      const again = diff(read(c.compose(W, Hh, [{ source: first }])), (x, y) =>
        composite('normal', [0, 0, 0, 0], sr.px(x, y)),
      );
      c.release(kept);
      // a colour layer and a filtered image (4.5.0 after: what Folia's backgrounds use), against the 2D canvas drawing
      // the same — fillRect at an alpha, drawImage under ctx.filter — read back the same way
      const canvasRef = (draw) => {
        const out = document.createElement('canvas');
        out.width = W;
        out.height = Hh;
        const g = out.getContext('2d', { willReadFrequently: true });
        g.drawImage(bd.cv, 0, 0);
        draw(g);
        const d = g.getImageData(0, 0, W, Hh).data;
        return (x, y) => {
          const i = (y * W + x) * 4,
            a = d[i + 3] / 255;
          return [(d[i] / 255) * a, (d[i + 1] / 255) * a, (d[i + 2] / 255) * a, a];
        };
      };
      const colour = diff(
        read(c.compose(W, Hh, [{ source: bd.cv }, { color: [0.2, 0.6, 0.4, 1], opacity: 0.35 }])),
        canvasRef((g) => {
          g.globalAlpha = 0.35;
          g.fillStyle = 'rgb(51, 153, 102)';
          g.fillRect(0, 0, W, Hh);
        }),
      );
      const filtered = diff(
        read(
          c.compose(W, Hh, [{ source: bd.cv }, { source: sr2.cv, filter: [{ saturate: 1.3 }, { brightness: 0.9 }] }]),
        ),
        canvasRef((g) => {
          g.filter = 'saturate(1.3) brightness(0.9)';
          g.drawImage(sr2.cv, 0, 0);
        }),
      );
      // the blur (GPU compositor, step 3): a sharp picture blurred by σ = 2 and σ = 12 (the second halved twice first),
      // its result scaled up onto a canvas as the frame does it, against the canvas filter blur() of the same picture
      const blurOf = (sigma, edge) => {
        const BW = 256,
          BH = 128,
          src = document.createElement('canvas');
        src.width = BW;
        src.height = BH;
        const sg = src.getContext('2d');
        sg.fillStyle = '#e05030';
        sg.fillRect(40, 30, 90, 60);
        sg.fillStyle = 'rgba(40, 90, 220, 0.8)';
        sg.beginPath();
        sg.arc(170, 64, 36, 0, Math.PI * 2);
        sg.fill();
        const px = (cv) => cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, BW, BH).data;
        const ref = document.createElement('canvas');
        ref.width = BW;
        ref.height = BH;
        const rg = ref.getContext('2d', { willReadFrequently: true });
        rg.filter = `blur(${sigma}px)`;
        rg.drawImage(src, 0, 0);
        const { surface, scale } = c.blur(src, BW, BH, sigma, edge);
        const shown = c.present(surface, true),
          out = document.createElement('canvas');
        out.width = BW;
        out.height = BH;
        const og = out.getContext('2d', { willReadFrequently: true });
        og.imageSmoothingEnabled = true;
        og.imageSmoothingQuality = 'medium';
        og.drawImage(shown, 0, 0, surface.w, surface.h, 0, 0, BW, BH);
        const A = px(ref),
          B = px(out);
        let worst = 0,
          sum = 0,
          at = null;
        // (premultiplied, as the frame adds them; the outer 3σ is left out: the canvas filter's own edge treatment)
        const m = Math.ceil(sigma * 3);
        let n = 0;
        for (let y = 0; y < BH; y++)
          for (let x = 0; x < BW; x++) {
            if (edge === 'extend' && (x < m || y < m || x >= BW - m || y >= BH - m)) continue;
            const i = (y * BW + x) * 4;
            for (let j = 0; j < 4; j++) {
              const d = Math.abs(
                j < 3 ? (A[i + j] * A[i + 3]) / 255 - (B[i + j] * B[i + 3]) / 255 : A[i + 3] - B[i + 3],
              );
              if (d > worst) at = [x, y, j, A[i + 3], B[i + 3]];
              worst = Math.max(worst, d);
              sum += d;
              n++;
            }
          }
        return { worst: +worst.toFixed(1), mean: +(sum / n).toFixed(2), scale, at };
      };
      const blur = { small: blurOf(2, 'clear'), large: blurOf(12, 'clear') };
      c.dispose();
      return { modes, group, groups, placed, again, colour, filtered, blur };
    });
    if (r.none) return ok('compose: a WebGL2 device', false);
    for (const [mode, d] of Object.entries(r.modes))
      ok(
        `compose: ${mode} as the W3C formula`,
        d.worst <= 4 && d.mean < 1 && d.copies === (mode === 'normal' ? 0 : 1),
        JSON.stringify(d),
      );
    ok('compose: an isolated group at half, as one', r.group.worst <= 4 && r.groups === 1, JSON.stringify(r));
    ok(
      'compose: a transformed layer where its matrix puts it',
      r.placed[0] === 255 && r.placed[1] === 255 && r.placed[2] === 0 && r.placed[3] === 0 && r.placed[4] === 0,
      JSON.stringify(r.placed),
    );
    ok('compose: a surface of the device drawn the right way up', r.again.worst <= 2, JSON.stringify(r.again));
    ok('compose: a colour layer as the canvas fills one', r.colour.worst <= 2, JSON.stringify(r.colour));
    ok('compose: saturate() and brightness() as the canvas filters', r.filtered.worst <= 3, JSON.stringify(r.filtered));
    ok(
      'compose: blur() on the GPU as the canvas filter blurs, halved first for a wide one',
      r.blur.small.mean < 1 &&
        r.blur.large.mean < 1.5 &&
        r.blur.small.worst <= 12 &&
        r.blur.large.worst <= 16 &&
        r.blur.large.scale === 4,
      JSON.stringify(r.blur),
    );
  },
  async layers(p) {
    const r = await p.evaluate(async () => {
      const { HostHandle, pixi } = H.folia;
      const read = (src) => {
        const c = document.createElement('canvas');
        c.width = src.width;
        c.height = src.height;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(src, 0, 0);
        return (x, y) => g.getImageData(x, y, 1, 1).data[3];
      };
      // (1) a renderer with a back buffer (Tempera's) draws a frame with nothing of the one before it
      const host = new HostHandle('screen', { backBuffer: true, antialias: false });
      await host.ready();
      const stage = new pixi.Container(),
        box = new pixi.Graphics().rect(0, 0, 40, 40).fill({ color: 0xffffff, alpha: 0.6 });
      stage.addChild(box);
      box.position.set(20, 20);
      host.render(stage, 320, 180, 1);
      box.position.set(200, 100);
      const at = read(host.render(stage, 320, 180, 1).source);
      const trail = { before: at(40, 40), now: at(220, 120) };
      // (2) a filtered picture after the window's size has changed (Pixi's texture pool, shared by every renderer, lets
      // go of the textures of a size no renderer has any more: the window resized, an export done)
      // (filters inside filters, over the whole picture, as Tempera's are: Pixi reads a resolution back only for an inner
      // one, and only textures of a size no screen has are let go — a small one is rounded to a size always kept)
      const outer = new pixi.Container(),
        inner = new pixi.Container();
      outer.addChild(inner);
      inner.addChild(new pixi.Graphics().rect(0, 0, 320, 180).fill({ color: 0, alpha: 0.01 }), box);
      outer.filters = [new pixi.AlphaFilter({ alpha: 1 })];
      inner.filters = [new pixi.AlphaFilter({ alpha: 1 })];
      host.render(outer, 320, 180, 1);
      let filtered = 'drawn';
      try {
        host.render(outer, 400, 220, 1);
        const layer = host.render(outer, 400, 220, 1);
        if (!layer || !read(layer.source)(220, 120)) filtered = 'empty';
      } catch (e) {
        filtered = String(e.message || e);
      }
      host.release();
      // (3) the liquid field on the graphics card against the same field computed on the page
      const ses = await H.open({ theme: 'liquid' }),
        W = 640,
        Hh = 360,
        mk = () => Object.assign(document.createElement('canvas'), { width: W, height: Hh });
      const a = mk(),
        b = mk(),
        draw = (c, t) => {
          const g = c.getContext('2d', { willReadFrequently: true });
          g.setTransform(1, 0, 0, 1, 0, 0);
          H.drawFrame(g, H.engine.frameAt(t, { px: Hh / ses.plan.H }), { sig: ses.sig });
          return g.getImageData(0, 0, W, Hh).data;
        };
      let worst = 0,
        sum = 0,
        n = 0;
      for (const t of [2.2, 9.7]) {
        // (another moment first: the field is kept while it has not moved)
        H.setLiquidGpu(false);
        draw(a, t + 1);
        const da = draw(a, t);
        H.setLiquidGpu(true);
        draw(b, t + 1);
        const db = draw(b, t);
        for (let i = 0; i < da.length; i += 4)
          for (let c = 0; c < 3; c++) {
            const d = Math.abs(da[i + c] - db[i + c]);
            worst = Math.max(worst, d);
            sum += d;
            n++;
          }
      }
      return { trail, filtered, liquid: { worst, mean: +(sum / n).toFixed(4) } };
    });
    ok(
      'layers: a back-buffered Pixi frame keeps nothing of the one before',
      r.trail.before === 0 && r.trail.now > 100,
      JSON.stringify(r.trail),
    );
    ok('layers: filters draw after the size has changed', r.filtered === 'drawn', r.filtered);
    ok(
      'layers: the liquid field on the graphics card matches the page',
      r.liquid.worst <= 16 && r.liquid.mean < 0.5,
      JSON.stringify(r.liquid),
    );
  },
};
(async () => {
  if (!fs.existsSync(path.join(DIST, 'harness.html')) || process.env.BUILD !== '0')
    execSync('npx vite build --mode harness', { cwd: ROOT, stdio: 'ignore' });
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'cover.jpg'), path.join(DIST, 'cover.jpg'));
  const { server, url } = await serve(DIST);
  const browser = await chromium.launch();
  const want = process.argv.slice(2),
    list = want.length ? want : Object.keys(CHECKS);
  for (const k of list) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } }),
      p = await ctx.newPage(),
      errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(url + '/harness.html');
    await p.waitForFunction(() => window.H);
    try {
      await CHECKS[k](p);
    } catch (e) {
      ok(k, false, String(e.message || e).slice(0, 300));
    }
    if (errs.length) ok(`${k}: no page errors`, false, errs.slice(0, 3).join(' | '));
    await ctx.close();
  }
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
