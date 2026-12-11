// Folia's backgrounds before and after a change to how they are drawn: two test pages (npx vite build --mode harness),
// the one built from the commit before and the one from the working tree, each drawing the same frames — held still,
// moving (the shapes, the drift, the latent shaders breathing with set bands) — picture for picture. Where the
// background's drawing was checked against Folia's own (folia-bg-compare.cjs, which needs a Folia checkout), this keeps
// that agreement through a rewrite of the glue, such as the move onto the GPU compositor (4.5.0 after).
//   node tests/folia-bg-ab.cjs <dist-harness before> <dist-harness after> <out dir> [px]
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const serve = require('./serve.cjs');

const [before, after, OUT, pxArg] = process.argv.slice(2);
if (!before || !after || !OUT) {
  console.error('usage: node tests/folia-bg-ab.cjs <dist-harness before> <dist-harness after> <out dir> [px]');
  process.exit(2);
}
const PX = Number(pxArg) || 1;
const W = 1280,
  H = 720;
const THEMES = {
  dark: { backgroundColor: '#15131c', primaryColor: '#f2eee8', accentColor: '#e0607a', secondaryColor: '#7aa6d8' },
  light: { backgroundColor: '#f4f1ea', primaryColor: '#1d1b22', accentColor: '#c4473f', secondaryColor: '#3f6fa8' },
};
const BANDS = { bass: 180, lowMid: 120, mid: 140, vocal: 90, treble: 60, power: 150 };
// [name, draw, settings, times (s), playing, still]
const CASES = [
  ['common-cover', 'drawCommon', { cover: true, shapes: false, vignette: true }, [0], false, true],
  ['common-shapes', 'drawCommon', { cover: false, shapes: true, vignette: true }, [1, 7, 13.5, 29], true, false],
  ['common-both', 'drawCommon', { cover: true, shapes: true, vignette: false }, [3, 20], true, false],
  ['latent', 'drawLatent', { beat: false }, [0], false, true],
  ['latent-mesh', 'drawLatent', { display: 'mesh' }, [0], false, true],
  ['latent-playing', 'drawLatent', {}, [0.5, 2, 4], true, false],
  ['latent-overlay', 'drawLatent', { overlay: true, overlayOpacity: 0.3 }, [0], false, true],
  ['sora', 'drawSora', {}, [0, 3], true, false],
  ['monet', 'drawMonet', { drift: false }, [0], false, true],
  ['monet-drift', 'drawMonet', { drift: true }, [0.5, 6, 17], true, false],
  ['monet-full', 'drawMonet', { layout: 'full-overlay' }, [0, 9], true, false],
  ['nomand-dithering', 'drawNomand', { effect: 'dithering' }, [0], false, true],
  ['nomand-fluted', 'drawNomand', { effect: 'fluted-glass' }, [0], false, true],
  ['nomand-paper', 'drawNomand', { effect: 'paper-texture' }, [0], false, true],
  ['nomand-halftone', 'drawNomand', { effect: 'halftone-dots' }, [0], false, true],
  ['nomand-lens', 'drawNomand', { effect: 'lens-distortion' }, [0], false, true],
];
const GL = ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'];

async function open(br, dir) {
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'cover.jpg'), path.join(dir, 'cover.jpg'));
  const s = await serve(dir);
  const p = await br.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  p.on('pageerror', (e) => console.log('page error:', e.message));
  await p.goto(s.url + '/harness.html');
  await p.waitForFunction(() => window.H);
  await p.evaluate(
    async ({ W, HT, PX }) => {
      const c = document.createElement('canvas');
      c.id = 'cmp';
      c.width = W * PX;
      c.height = HT * PX;
      Object.assign(c.style, {
        position: 'fixed',
        left: '0',
        top: '0',
        zIndex: '99',
        width: W + 'px',
        height: HT + 'px',
      });
      document.body.appendChild(c);
      H.engine.canvas.style.display = 'none';
      const img = new Image();
      img.src = 'cover.jpg';
      await img.decode();
      window.__cover = img;
    },
    { W, HT: H, PX },
  );
  return { page: p, server: s };
}

/** A case's frames in order (the springs and the shader clocks run from the first), each frame's pixels as PNG. */
async function draw(p, c, theme) {
  const [, fn, params, times, playing, still] = c;
  return p.evaluate(
    async ({ fn, params, times, playing, still, theme, BANDS, W, HT, PX }) => {
      const cv = document.getElementById('cmp');
      const g = cv.getContext('2d');
      const shots = [];
      let last = 0;
      // (the background's own state — springs, shader clocks, the poster — starts afresh for each case: a frame at
      // time 0 first, then 60 steps a second up to each moment)
      for (const at of times) {
        const steps = Math.max(1, Math.round((at - last) * 60));
        for (let i = 1; i <= steps; i++) {
          const t = last + ((at - last) * i) / steps;
          g.setTransform(PX, 0, 0, PX, 0, 0);
          g.clearRect(0, 0, W, HT);
          H.folia.backgrounds[fn](
            g,
            {
              t,
              dt: 1 / 60,
              x: 0,
              y: 0,
              w: W,
              h: HT,
              px: PX,
              playing,
              still,
              theme,
              daylight: theme.backgroundColor === '#f4f1ea',
              cover: window.__cover,
              coverKey: 'cover.jpg',
              coverColors: ['#7a3d52', '#d6a35c', '#2e4a6b'],
              bands: playing ? BANDS : { bass: 0, lowMid: 0, mid: 0, vocal: 0, treble: 0, power: 0 },
              seed: 1,
            },
            params,
          );
        }
        last = at;
        // (Monet paints its poster off the frame: the first frames draw without it, as live)
        await new Promise((r) => setTimeout(r, fn === 'drawMonet' ? 400 : 0));
        if (fn === 'drawMonet') {
          g.setTransform(PX, 0, 0, PX, 0, 0);
          g.clearRect(0, 0, W, HT);
          H.folia.backgrounds[fn](
            g,
            {
              t: at,
              dt: 0,
              x: 0,
              y: 0,
              w: W,
              h: HT,
              px: PX,
              playing,
              still,
              theme,
              daylight: theme.backgroundColor === '#f4f1ea',
              cover: window.__cover,
              coverKey: 'cover.jpg',
              coverColors: ['#7a3d52', '#d6a35c', '#2e4a6b'],
              bands: { bass: 0, lowMid: 0, mid: 0, vocal: 0, treble: 0, power: 0 },
              seed: 1,
            },
            params,
          );
        }
        shots.push(cv.toDataURL('image/png').slice(22));
      }
      return shots;
    },
    { fn, params, times, playing, still, theme, BANDS, W, HT: H, PX },
  );
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const br = await chromium.launch({ args: GL });
  const A = await open(br, before),
    B = await open(br, after);
  const report = [];
  for (const [tn, theme] of Object.entries(THEMES))
    for (const c of CASES) {
      // (each side in a fresh page state for the case: reload, so springs and clocks start equal)
      for (const s of [A, B]) {
        await s.page.reload();
        await s.page.waitForFunction(() => window.H);
        await s.page.evaluate(
          async ({ W, HT, PX }) => {
            const cv = document.createElement('canvas');
            cv.id = 'cmp';
            cv.width = W * PX;
            cv.height = HT * PX;
            document.body.appendChild(cv);
            H.engine.canvas.style.display = 'none';
            const img = new Image();
            img.src = 'cover.jpg';
            await img.decode();
            window.__cover = img;
          },
          { W, HT: H, PX },
        );
      }
      const [sa, sb] = [await draw(A.page, c, theme), await draw(B.page, c, theme)];
      for (let i = 0; i < sa.length; i++) {
        const d = await B.page.evaluate(
          async ({ a, b }) => {
            const load = (s) =>
              new Promise((r) => {
                const im = new Image();
                im.onload = () => r(im);
                im.src = 'data:image/png;base64,' + s;
              });
            const [ia, ib] = await Promise.all([load(a), load(b)]);
            const px = (im) => {
              const c = new OffscreenCanvas(im.width, im.height),
                g = c.getContext('2d');
              g.drawImage(im, 0, 0);
              return g.getImageData(0, 0, im.width, im.height).data;
            };
            const da = px(ia),
              db = px(ib);
            let s = 0,
              worst = 0,
              over = 0;
            for (let i = 0; i < da.length; i += 4) {
              const e =
                (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2])) / 3;
              s += e;
              worst = Math.max(worst, e);
              if (e > 8) over++;
            }
            const n = da.length / 4;
            return { mean: (s / n / 255) * 100, worst: Math.round(worst), over: (over / n) * 100 };
          },
          { a: sa[i], b: sb[i] },
        );
        const name = `${tn}-${c[0]}-${c[3][i]}`;
        fs.writeFileSync(path.join(OUT, name + '-before.png'), Buffer.from(sa[i], 'base64'));
        fs.writeFileSync(path.join(OUT, name + '-after.png'), Buffer.from(sb[i], 'base64'));
        report.push({ name, ...d });
        console.log(
          `${name.padEnd(34)} mean ${d.mean.toFixed(3)}%  worst ${String(d.worst).padStart(3)}  >8 levels ${d.over.toFixed(2)}%`,
        );
      }
    }
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  await br.close();
  A.server.close?.();
  B.server.close?.();
  process.exit(0);
})();
