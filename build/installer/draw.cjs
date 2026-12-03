// Draws Cadenza's own installer: three full-window pictures (welcome, installing, done) and the buttons cut from them,
// at each display scale Windows uses, as PNGs next to this file; and layout.nsh, the places of the live controls laid
// over them (the install folder, links, progress), so the pictures and build/installer.nsh agree to the pixel.
// The PNGs are turned into the BMPs NSIS reads at build time (bmp.cjs). Words: docs/COPY.md, 安装程序.
// (4.0.0: black and white — the mark's letter, drawn very large in a pale grey, runs across the whole window behind it.)
//   node build/installer/draw.cjs
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { GLYPH } = require('../icon.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const W = 720,
  H = 450,
  SCALES = [1, 1.25, 1.5, 2];
// (logical pixels at 100 %; NSIS multiplies by the display scale)
const L = {
  close: [680, 14, 26, 26],
  path: [56, 312, 236, 22],
  change: [300, 312, 52, 22],
  install: [56, 360, 152, 46],
  version: [56, 420, 220, 18],
  bar: [56, 386, 250, 4],
  open: [56, 360, 176, 46],
  done: [248, 372, 64, 22],
};
/** The letter behind every page: the mark's own outline, so large it runs off every edge of the window, its counter
 *  (the inside of the bowl) holding the page's words. (In the glyph's 1000-unit box; `scale` in px a unit.) */
const BIG = { scale: 1.2, x: -150, y: -360, fill: '#efefef' };
const INK = '#111111';
const font = (p) => `file://${path.join(ROOT, 'node_modules', p)}`;

function letterArt(big = BIG, w = W, h = H) {
  return `<svg class="art" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <path transform="translate(${big.x} ${big.y}) scale(${big.scale})" d="${GLYPH}" fill="${big.fill}"/>
  </svg>`;
}

const button = ([x, y, w, h], text) =>
  `<div class="btn" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:${h / 2}px">${text}</div>`;
const mark = (S) => {
  const { svg } = require('../icon.cjs');
  return svg(S, 'ins');
};
const VERSION = require('../../package.json').version;

function page(kind) {
  const left = {
    welcome: `
      <div class="mark">${mark(40)}</div>
      <div class="word">Cadenza</div>
      <div class="tag">本地音乐库与播放器，<br>歌词随音乐同步呈现。</div>
      <div class="small" style="top:${L.path[1] - 22}px">安装位置</div>
      ${button(L.install, '安装')}`,
    progress: `
      <div class="mark">${mark(40)}</div>
      <div class="title">正在安装</div>
      <div class="sub">正在将 Cadenza 安装到这台电脑，<br>通常需要一分钟左右。</div>
      <div class="track" style="left:${L.bar[0]}px;top:${L.bar[1]}px;width:${L.bar[2]}px;height:${L.bar[3]}px"></div>`,
    finish: `
      <div class="mark">${mark(40)}</div>
      <div class="title">安装完成</div>
      <div class="sub">打开 Cadenza 后，添加存放音乐的文件夹<br>即可开始播放。音乐库、歌单与设置<br>都保存在这台电脑上。</div>
      ${button(L.open, '打开 Cadenza')}`,
  }[kind];
  return `<!doctype html><html><head><meta charset="utf-8">
  <link rel="stylesheet" href="${font('@fontsource-variable/fraunces/index.css')}">
  <link rel="stylesheet" href="${font('@fontsource-variable/noto-serif-sc/index.css')}">
  <link rel="stylesheet" href="${font('@fontsource-variable/noto-sans-sc/index.css')}">
  <style>
    html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden}
    .stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;background:#ffffff}
    .art{position:absolute;left:0;top:0}
    .mark{position:absolute;left:56px;top:40px;width:40px;height:40px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.12))}
    .word{position:absolute;left:54px;top:96px;font-family:'Fraunces Variable',serif;font-size:58px;font-weight:460;
      font-style:italic;font-variation-settings:'opsz' 96,'SOFT' 30;letter-spacing:-.01em;color:${INK};line-height:1}
    .tag{position:absolute;left:56px;top:178px;font-family:'Noto Serif SC Variable',serif;font-size:16px;font-weight:500;
      line-height:1.75;color:#444444;letter-spacing:.02em}
    .title{position:absolute;left:56px;top:110px;font-family:'Noto Serif SC Variable',serif;font-size:32px;font-weight:600;
      color:${INK};letter-spacing:.04em;line-height:1.2}
    .sub{position:absolute;left:56px;top:166px;font-family:'Noto Serif SC Variable',serif;font-size:15px;font-weight:500;
      line-height:1.8;color:#444444;letter-spacing:.02em}
    .small{position:absolute;left:56px;font-family:'Noto Sans SC Variable',sans-serif;font-size:12px;font-weight:600;
      letter-spacing:.18em;color:#8a8a8a}
    .btn{position:absolute;display:flex;align-items:center;justify-content:center;background:${INK};
      box-shadow:0 8px 20px -10px rgba(0,0,0,.45);
      font-family:'Noto Sans SC Variable',sans-serif;font-size:16px;font-weight:650;letter-spacing:.12em;color:#ffffff}
    .track{position:absolute;border-radius:2px;background:#e3e3e3}
  </style></head><body><div class="stage">${letterArt()}${left}</div></body></html>`;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cz-installer-'));
  const b = await chromium.launch();
  for (const s of SCALES) {
    const p = await b.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: s });
    for (const kind of ['welcome', 'progress', 'finish']) {
      const f = path.join(tmp, kind + '.html');
      fs.writeFileSync(f, page(kind));
      await p.goto('file://' + f);
      await p.evaluate(() => document.fonts.ready);
      await p.waitForTimeout(150);
      const tag = String(Math.round(s * 100));
      await p.screenshot({ path: path.join(__dirname, `${kind}-${tag}.png`) });
      // (the buttons, cut from the same picture, so they sit on it without a seam)
      for (const [name, r] of Object.entries({ welcome: { install: L.install }, finish: { open: L.open } }[kind] || {}))
        await p.screenshot({ path: path.join(__dirname, `${name}-${tag}.png`), clip: { x: r[0], y: r[1], width: r[2], height: r[3] } });
    }
    await p.close();
  }
  // the uninstaller's side picture (164 × 314 at 100 %, drawn at twice that; Windows fits it to its place)
  {
    const p = await b.newPage({ viewport: { width: 164, height: 314 }, deviceScaleFactor: 2 });
    const f = path.join(tmp, 'side.html');
    fs.writeFileSync(
      f,
      page('welcome')
        .replace(
          /<body>[\s\S]*<\/body>/,
          `<body><div class="stage side">${letterArt({ scale: 0.42, x: -96, y: -40, fill: '#efefef' }, 164, 314)}<div class="mark" style="left:62px;top:150px">${mark(40)}</div><div class="word" style="left:0;right:0;top:206px;text-align:center;font-size:30px">Cadenza</div></div></body>`,
        )
        .replace('</style>', '.side{width:164px;height:314px}</style>'),
    );
    await p.goto('file://' + f);
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(150);
    await p.screenshot({ path: path.join(__dirname, 'side-100.png') });
    await p.close();
  }
  await b.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  // the same places for NSIS
  const lines = [
    '; Written by build/installer/draw.cjs: where the live controls sit on the pictures, in pixels at 100 %.',
    `!define CZ_W ${W}`,
    `!define CZ_H ${H}`,
    ...Object.entries(L).flatMap(([k, [x, y, w, h]]) => [`!define CZ_${k}_X ${x}`, `!define CZ_${k}_Y ${y}`, `!define CZ_${k}_W ${w}`, `!define CZ_${k}_H ${h}`]),
  ];
  fs.writeFileSync(path.join(__dirname, 'layout.nsh'), lines.join('\n') + '\n');
  console.log('installer pictures:', SCALES.join(' '), '×', 3, '+ buttons');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
