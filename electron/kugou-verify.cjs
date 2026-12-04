// KuGou's verification, answered by the listener (4.0.0-alpha.33). When KuGou asks to verify a request, it names a way:
// Tencent's slider (`v_type` 23) or a text message's code (32), or its own page. A small window shows that way; the
// listener does it; what KuGou needs back is handed to the KuGou adapter (verifySubmit). What KuGou learns of the
// listener's behaviour comes from KuGou's own script (vendor/kugou-verify: verifycode.js and its WebAssembly, as the
// open-source KuGouMusicApi v1.6.0 ships them in public/verify-pkg), which records the listener's real mouse and key
// events in this window — nothing here makes any of it up.
//
// The page is served from 127.0.0.1 for the window's life (Tencent's slider expects a web page; upstream's page is
// served the same way), reads nothing but what is passed to it, and can reach only Tencent's captcha hosts.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VENDOR = path.join(__dirname, 'vendor', 'kugou-verify');
/** the hosts the window may load from besides itself: Tencent's captcha */
const ALLOWED =
  /^https:\/\/([a-z0-9-]+\.)*(captcha\.qcloud\.com|captcha\.gtimg\.com|ssl\.captcha\.qq\.com|t\.captcha\.qq\.com|qq\.com)\//i;
/** a verification not done by then is given up */
const LIMIT_MS = 5 * 60 * 1000;

// The window's words, in the interface's six languages (docs/COPY.md: 来源要求验证身份).
const WORDS = {
  'zh-Hans': {
    title: '酷狗音乐要求验证身份',
    slider: '请完成下面的滑块验证。完成后会接着播放。',
    sms: '酷狗音乐向账号绑定的手机发送了验证码，请填写后确认。',
    code: '验证码',
    confirm: '确认',
    other: '这种验证不能在这里完成，请先在酷狗音乐 App 里完成验证。',
    failed: '验证没有通过，请再试一次。',
    loading: '正在载入验证…',
  },
  'zh-Hant': {
    title: '酷狗音樂要求驗證身分',
    slider: '請完成下方的滑塊驗證。完成後會接著播放。',
    sms: '酷狗音樂向帳號綁定的手機傳送了驗證碼，請填寫後確認。',
    code: '驗證碼',
    confirm: '確認',
    other: '這種驗證不能在這裡完成，請先在酷狗音樂 App 裡完成驗證。',
    failed: '驗證沒有通過，請再試一次。',
    loading: '正在載入驗證…',
  },
  en: {
    title: 'KuGou Music asks you to verify',
    slider: 'Complete the slider below. Playback continues once it is done.',
    sms: 'KuGou Music sent a code to the phone linked to your account. Enter it and confirm.',
    code: 'Code',
    confirm: 'Confirm',
    other: 'This kind of verification cannot be done here. Complete it in the KuGou Music app first.',
    failed: 'Verification did not pass. Try again.',
    loading: 'Loading verification…',
  },
  ja: {
    title: '酷狗音楽が本人確認を求めています',
    slider: '下のスライダー認証を完了してください。完了すると再生を続けます。',
    sms: '酷狗音楽がアカウントに登録された電話番号に確認コードを送りました。入力して確定してください。',
    code: '確認コード',
    confirm: '確定',
    other: 'この認証はここでは完了できません。先に酷狗音楽アプリで完了してください。',
    failed: '認証に失敗しました。もう一度お試しください。',
    loading: '認証を読み込んでいます…',
  },
  ko: {
    title: '쿠거우 뮤직이 본인 확인을 요청합니다',
    slider: '아래 슬라이더 인증을 완료하세요. 완료되면 재생을 이어갑니다.',
    sms: '쿠거우 뮤직이 계정에 연결된 휴대폰으로 인증 코드를 보냈습니다. 입력한 뒤 확인하세요.',
    code: '인증 코드',
    confirm: '확인',
    other: '이 인증은 여기서 완료할 수 없습니다. 먼저 쿠거우 뮤직 앱에서 완료하세요.',
    failed: '인증에 실패했습니다. 다시 시도하세요.',
    loading: '인증을 불러오는 중…',
  },
  es: {
    title: 'KuGou Music pide que verifiques tu identidad',
    slider: 'Completa el control deslizante de abajo. La reproducción seguirá al terminar.',
    sms: 'KuGou Music envió un código al teléfono vinculado a tu cuenta. Escríbelo y confirma.',
    code: 'Código',
    confirm: 'Confirmar',
    other: 'Esta verificación no se puede hacer aquí. Complétala primero en la app de KuGou Music.',
    failed: 'La verificación no se superó. Inténtalo de nuevo.',
    loading: 'Cargando la verificación…',
  },
};

/** the page: KuGou's own script records the listener; Tencent's slider or the code field is the way KuGou named */
function page(options, words, dark) {
  const data = JSON.stringify({ ...options, words }).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://*.qcloud.com https://*.gtimg.com https://*.qq.com; connect-src 'self' https://*.qcloud.com https://*.qq.com; frame-src https://*.qcloud.com https://*.qq.com https://*.gtimg.com; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https:">
<title>${words.title}</title>
<style>
:root{--paper:#f6f4ef;--ink:#1d1b18;--soft:#6b665e;--line:#d9d4ca;--accent:#b5532c}
@media (prefers-color-scheme: dark){:root{--paper:#1b1a18;--ink:#ece8e1;--soft:#a19a8f;--line:#3a3732;--accent:#d9774e}}
:root[data-theme="dark"]{--paper:#1b1a18;--ink:#ece8e1;--soft:#a19a8f;--line:#3a3732;--accent:#d9774e}
html,body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.6 system-ui,"Microsoft YaHei UI",sans-serif}
main{padding:24px}
h1{font-size:18px;margin:0 0 8px}
p{margin:0 0 16px;color:var(--soft)}
#box{min-height:120px}
input{font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--ink);width:10em}
button{font:inherit;padding:8px 16px;margin-left:8px;border:0;border-radius:8px;background:var(--ink);color:var(--paper);cursor:pointer}
button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.err{color:var(--accent)}
label{display:inline-flex;align-items:center;gap:8px}
</style></head><body${dark ? ' data-theme="dark"' : ''}><main>
<h1>${words.title}</h1><p id="say">${words.loading}</p><div id="box"></div>
</main>
<script>
const o = ${data}, w = o.words;
document.documentElement.dataset.theme = o.dark ? 'dark' : 'light';
// (the ids KuGou's own script reads from its cookies: the account, the device; nothing else is given to it)
const ids = 'KuGoo=KugooID=' + o.userid + '; kg_mid=' + o.mid + '; kg_dfid=' + o.dfid;
Object.defineProperty(document, 'cookie', { get: () => ids, set: () => {} });
const say = (t, err) => { const p = document.getElementById('say'); p.textContent = t; p.className = err ? 'err' : ''; };
const done = (answer) => fetch('/done?k=' + o.key, { method: 'POST', body: JSON.stringify(answer) });
let recorder = null;
function recorded() {
  try { const e = new wasm_bindgen.EData(); return { sid: e.get_sid(), edt: e.get_edt() }; } catch { return { sid: '', edt: '' }; }
}
function load(src) { return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); }); }
(async () => {
  try { await load('/verifycode.js'); await wasm_bindgen('/verifycode_bg.wasm'); wasm_bindgen.run(); recorder = true; } catch { recorder = false; }
  if (o.vtype === 23 && o.txappid) {
    say(w.slider);
    try { await load('https://turing.captcha.qcloud.com/TCaptcha.js'); } catch { say(w.failed, true); return; }
    const show = () => new TencentCaptcha(o.txappid, (res) => {
      if (res.ret !== 0) { say(w.failed, true); setTimeout(show, 800); return; }
      const verifycode = 'KGCodeTX|' + JSON.stringify({ ticket: res.ticket, randstr: res.randstr, txappid: o.txappid });
      done({ verifycode, ...recorded() });
    }, { showHeader: false }).show();
    show();
  } else if (o.vtype === 32) {
    say(w.sms);
    const box = document.getElementById('box');
    box.innerHTML = '<label><span class="sr">' + w.code + '</span> <input id="code" inputmode="numeric" autocomplete="one-time-code"></label><button id="go">' + w.confirm + '</button>';
    const go = () => { const v = document.getElementById('code').value.trim(); if (v) done({ verifycode: v, ...recorded() }); };
    document.getElementById('go').onclick = go;
    document.getElementById('code').onkeydown = (e) => { if (e.key === 'Enter') go(); };
    document.getElementById('code').focus();
  } else say(w.other, true);
})();
</script></body></html>`;
}

/**
 * Show KuGou's verification to the listener. `info`: { vtype, txappid, url } (the adapter's verifyInfo); `ids`: the
 * account's and device's ids for KuGou's script. Resolves with { verifycode, sid, edt } once the listener has done it,
 * { official: true } once KuGou's own page has been closed, or null when the window is closed first.
 */
async function verifyByListener({ BrowserWindow, parent, info, ids, lang = 'zh-Hans', dark = false }) {
  const words = WORDS[lang] || WORDS[lang?.startsWith('zh') ? 'zh-Hans' : 'en'] || WORDS['zh-Hans'];
  const base = {
    parent: parent && !parent.isDestroyed() ? parent : undefined,
    modal: !!parent,
    width: 460,
    height: 560,
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    title: words.title,
    backgroundColor: dark ? '#1b1a18' : '#f6f4ef',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'kugou-verify' },
  };
  // (KuGou's own page for it, where it names one: shown as it is; the request is asked again when it is closed)
  if (/^https:\/\/([a-z0-9-]+\.)*kugou\.com\//i.test(info.url || '')) {
    const win = new BrowserWindow(base);
    win.setMenu(null);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await win.loadURL(info.url).catch(() => {});
    return new Promise((resolve) => win.on('closed', () => resolve({ official: true })));
  }
  const key = crypto.randomBytes(16).toString('hex');
  let settle;
  const result = new Promise((resolve) => (settle = resolve));
  const files = {
    '/verifycode.js': ['application/javascript', 'verifycode.js'],
    '/verifycode_bg.wasm': ['application/wasm', 'verifycode_bg.wasm'],
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(page({ key, vtype: info.vtype, txappid: info.txappid, dark, ...ids }, words, dark));
    }
    const file = files[url.pathname];
    if (file && req.method === 'GET') {
      res.writeHead(200, { 'content-type': file[0] });
      return fs.createReadStream(path.join(VENDOR, file[1])).pipe(res);
    }
    if (url.pathname === '/done' && req.method === 'POST' && url.searchParams.get('k') === key) {
      let body = '';
      req.on('data', (c) => {
        body += c;
        if (body.length > 65536) req.destroy();
      });
      req.on('end', () => {
        res.writeHead(204).end();
        try {
          const a = JSON.parse(body);
          if (typeof a.verifycode === 'string' && a.verifycode)
            settle({ verifycode: a.verifycode, sid: String(a.sid || ''), edt: String(a.edt || '') });
        } catch {
          /* not an answer */
        }
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const win = new BrowserWindow(base);
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, to) => {
    if (!to.startsWith(origin + '/') && !ALLOWED.test(to)) e.preventDefault();
  });
  win.on('closed', () => settle(null));
  const timer = setTimeout(() => settle(null), LIMIT_MS);
  win.loadURL(origin + '/').catch(() => settle(null));
  try {
    return await result;
  } finally {
    clearTimeout(timer);
    server.closeAllConnections?.();
    server.close();
    if (!win.isDestroyed()) win.close();
  }
}

module.exports = { verifyByListener, WORDS };
