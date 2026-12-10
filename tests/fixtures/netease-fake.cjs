// A stand-in for NetEase Cloud Music (tests only): the routes Cadenza's NetEase source asks, read back from both
// encodings (weapi with a test key pair the source is pointed at), and a CDN for the song files. As a fetch function
// (tests/online-sources.cjs) or over HTTP (`serve`, tests/online-desktop.cjs). All data is made up.
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const { generateKeyPairSync } = require('node:crypto');
const crypto = require('node:crypto');
const {
  readEapi,
  readWeapi,
  readXeapi,
  sealXeapiAnswer,
  sealXeapiKey,
  xeapiSign,
} = require('../../electron/netease-crypto.cjs');

const testKeys = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

/** an MP3 of silent frames (MPEG-1 layer III, 128 kbit/s, 44.1 kHz): `seconds` long as its frames count */
function mp3(seconds) {
  const frames = Math.round((seconds * 44100) / 1152);
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x44]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

/** Song ids of the stand-in: 1..999 play; 500 + only a preview for this account; 600 + not for this account (VIP);
 *  700 + gone; 800 says it is whole but the file is 30 s; 900 is slow to send. */
function fakeNetease({ host, cdn, privateKey, seconds = 180, audio = mp3, covers = true }) {
  const state = {
    calls: [],
    scans: 0,
    signedIn: false,
    expired: false,
    busy: false,
    cdnHits: 0,
    slow: null,
    /** the byte ranges asked of the CDN, [start, end) */
    cdnRanges: [],
    /** a CDN that answers no ranges */
    rangeless: false,
    /** the CDN's pace, bytes a second (0: at once) */
    rate: 0,
    /** song addresses handed out so far; those before `expireBefore` have expired */
    leases: 0,
    expireBefore: 0,
    /** the QR sign-in kept waiting (the code never scanned), and the phone sign-in's code texted, by number */
    qrHold: false,
    texted: {},
  };
  // (the stand-in's own xeapi server key, handed out the way the platform does)
  const xkeys = crypto.generateKeyPairSync('x25519');
  const xpublic = Buffer.from(xkeys.publicKey.export({ format: 'der', type: 'spki' })).subarray(-32).toString('base64');
  const cookies = (h) =>
    Object.fromEntries(
      String(h.get('cookie') || '')
        .split(/;\s*/)
        .filter(Boolean)
        .map((p) => p.split('=').map(decodeURIComponent)),
    );
  const songOf = (id) => ({
    id,
    name: 'Song ' + id,
    ar: [{ name: 'Artist A' }, { name: 'Artist B' }],
    al: { name: 'Album ' + Math.floor(id / 10), picUrl: covers ? 'http://p1.music.126.net/x/' + id + '.jpg' : '' },
    dt: seconds * 1000,
  });
  const rights = (id) => ({ id, st: id >= 700 && id < 800 ? -200 : 0, pl: id >= 600 && id < 700 ? 0 : 320000 });
  const json = (body, init = {}) =>
    new Response(JSON.stringify(body), { headers: new Headers(init.headers || []), status: init.status || 200 });
  const routes = {
    '/api/login/qrcode/unikey': () => json({ code: 200, unikey: 'key-1' }),
    '/api/login/qrcode/client/login': ({ data }) => {
      if (data.key !== 'key-1') return json({ code: 800 });
      if (state.qrHold) return json({ code: 801 });
      state.scans++;
      if (state.scans === 1) return json({ code: 801 });
      if (state.scans === 2) return json({ code: 802 });
      state.signedIn = true;
      return json(
        { code: 803 },
        {
          headers: [
            ['set-cookie', 'MUSIC_U=session-u; Max-Age=1000; Path=/'],
            ['set-cookie', '__csrf=csrf-1; Path=/'],
          ],
        },
      );
    },
    // a phone sign-in (2026-12-08): the code texted is 1234; any other is refused as the platform refuses it (503)
    '/api/sms/captcha/sent': ({ data }) => {
      if (data.ctcode !== '86' || !/^1\d{10}$/.test(data.cellphone)) return json({ code: 400 });
      state.texted[data.cellphone] = '1234';
      return json({ code: 200, data: true });
    },
    '/api/w/login/cellphone': ({ data }) => {
      if (data.countrycode !== '86' || state.texted[data.phone] !== data.captcha) return json({ code: 503 });
      state.signedIn = true;
      return json(
        { code: 200, account: { id: 42 } },
        {
          headers: [
            ['set-cookie', 'MUSIC_U=session-u; Max-Age=1000; Path=/'],
            ['set-cookie', '__csrf=csrf-1; Path=/'],
          ],
        },
      );
    },
    '/api/nuser/account/get': ({ jar }) =>
      jar.MUSIC_U === 'session-u' && !state.expired
        ? json({ code: 200, account: { id: 42 }, profile: { userId: 42, nickname: '测试用户', vipType: 0 } })
        : json({ code: 200, account: null, profile: null }),
    '/api/cloudsearch/pc': ({ data }) => {
      if (data.s === 'busy') return json({ code: 405 });
      // ("ids:800,501": exactly those songs, so a test can reach any of the stand-in's kinds)
      const ids = data.s.startsWith('ids:')
        ? data.s.slice(4).split(',').map(Number)
        : Array.from({ length: 45 }, (_, i) => i + 1).slice(data.offset, data.offset + data.limit);
      return json({
        code: 200,
        result: {
          songCount: data.s.startsWith('ids:') ? ids.length : 45,
          songs: ids.map((id) => ({ ...songOf(id), privilege: rights(id) })),
        },
      });
    },
    '/api/user/playlist': ({ data }) => {
      const all = Array.from({ length: 60 }, (_, i) => ({
        id: 1000 + i,
        name: 'List ' + i,
        trackCount: 250,
        specialType: i === 0 ? 5 : 0,
        creator: { userId: i < 40 ? 42 : 7 },
        coverImgUrl: 'https://evil.example/x.jpg',
      }));
      return json({
        code: 200,
        playlist: all.slice(data.offset, data.offset + data.limit),
        more: data.offset + data.limit < 60,
      });
    },
    // what the platform puts forward: charts (each a playlist) and recommended playlists, made-up names
    '/api/toplist': () =>
      json({
        code: 200,
        list: ['Rising', 'New', 'Hot songs', 'Original', 'Classical', 'Electronic', 'Rap', 'Folk', 'Jazz'].map(
          (name, i) => ({ id: 3000 + i, name, coverImgUrl: '', updateFrequency: 'Daily' }),
        ),
      }),
    '/api/personalized/playlist': ({ data }) =>
      json({
        code: 200,
        result: Array.from({ length: Math.min(30, data.limit) }, (_, i) => ({
          id: 4000 + i,
          name: 'Pick ' + i,
          picUrl: '',
          trackCount: 20 + i,
        })),
      }),
    '/api/v6/playlist/detail': ({ data }) =>
      json({
        code: 200,
        playlist: {
          id: data.id,
          // (a test may set the songs a playlist lists: `state.trackIds`)
          trackIds: (state.trackIds ?? Array.from({ length: 250 }, (_, i) => i + 1)).map((id) => ({ id })),
        },
      }),
    '/api/v3/song/detail': ({ data }) => {
      const ids = JSON.parse(data.c).map((x) => x.id);
      return json({ code: 200, songs: ids.map(songOf), privileges: ids.map(rights) });
    },
    '/api/song/enhance/player/url/v1': ({ data, jar }) => {
      if (state.expired || jar.MUSIC_U !== 'session-u') return json({ code: 301 });
      const id = Number(data.ids.slice(1, -1));
      const level = data.level === 'standard' ? 'standard' : 'exhigh';
      if (id >= 600 && id < 700) return json({ code: 200, data: [{ id, url: null, code: 404, fee: 1 }] });
      if (id >= 700 && id < 800) return json({ code: 200, data: [{ id, url: null, code: 404, fee: 0 }] });
      const preview = id >= 500 && id < 600;
      const body = file(id);
      return json({
        code: 200,
        data: [
          {
            id,
            url: `${cdn}/${id}.mp3?lease=${++state.leases}`,
            level,
            type: 'mp3',
            size: body.length,
            time: preview ? 30000 : seconds * 1000,
            freeTrialInfo: preview ? { start: 0, end: 30 } : null,
          },
        ],
      });
    },
    '/api/song/lyric/v1': () =>
      json({ code: 200, lrc: { lyric: '[00:01.00]一行' }, tlyric: { lyric: '[00:01.00]A line' }, yrc: { lyric: '' } }),
    '/api/logout': () => json({ code: 200 }),
  };
  const files = new Map();
  const file = (id) => {
    if (!files.has(id)) files.set(id, audio(id >= 800 && id < 900 ? Math.min(30, seconds / 6) : seconds));
    return files.get(id);
  };
  async function fetch(url, init = {}) {
    const u = new URL(url);
    if (url.startsWith(cdn + '/')) {
      state.cdnHits++;
      const id = Number(path.basename(u.pathname, '.mp3'));
      // (an address handed out before `expireBefore` has expired: the platform's addresses last minutes)
      if (Number(u.searchParams.get('lease')) < state.expireBefore) return new Response(null, { status: 403 });
      const whole = file(id);
      // byte ranges, as the platform's servers answer them (unless `rangeless`, a server that does not)
      const range = /^bytes=(\d+)-(\d*)$/.exec(new Headers(init.headers).get('range') || '');
      let start = 0,
        end = whole.length;
      const headers = { 'content-length': '', 'accept-ranges': state.rangeless ? 'none' : 'bytes' };
      if (range && !state.rangeless) {
        start = Number(range[1]);
        end = range[2] ? Math.min(whole.length, Number(range[2]) + 1) : whole.length;
        if (start >= whole.length) return new Response(null, { status: 416 });
        headers['content-range'] = `bytes ${start}-${end - 1}/${whole.length}`;
      }
      state.cdnRanges.push([start, end]);
      const body = whole.subarray(start, end);
      headers['content-length'] = String(body.length);
      const status = headers['content-range'] ? 206 : 200;
      // (sent slowly — `rate` bytes a second, or the 900s always: a test withdraws or jumps on the way)
      const rate = state.rate || (id >= 900 ? 800 * 1024 : 0);
      if (rate) {
        const piece = 4096;
        return new Response(
          new ReadableStream({
            async start(c) {
              for (let i = 0; i < body.length; i += piece) {
                if (init.signal?.aborted) return c.error(init.signal.reason);
                c.enqueue(body.subarray(i, i + piece));
                await new Promise((r) => setTimeout(r, (piece / rate) * 1000));
              }
              c.close();
            },
          }),
          { status, headers },
        );
      }
      return new Response(body, { status, headers });
    }
    if (u.hostname === 'p1.music.126.net') return new Response(Buffer.from('jpeg'));
    assert.equal(u.origin, host);
    const form = new URLSearchParams(init.body);
    const jar = cookies(new Headers(init.headers));
    if (u.pathname === '/api/bsr/sk/get') {
      const timestamp = String(Date.now());
      return json({
        code: 200,
        data: {
          encryptedData: sealXeapiKey({ publicKey: xpublic, version: '7', sk: 'sk-1' }),
          timestamp,
          signature: xeapiSign(timestamp, form.get('nonce')),
        },
      });
    }
    let request;
    let sealed = false;
    if (u.pathname.startsWith('/xeapi/')) {
      const data = readXeapi({ C: form.get('C'), S: form.get('S') }, xkeys.privateKey);
      assert.equal(new Headers(init.headers).get('x-os'), 'android');
      request = { uri: '/api/' + u.pathname.slice(7), data };
      sealed = true;
    } else if (u.pathname.startsWith('/eapi/')) {
      request = readEapi(form.get('params'));
      assert.ok(request, 'eapi request reads back');
      assert.equal(request.uri, '/api/' + u.pathname.slice(6));
      assert.equal(request.data.e_r, false);
    } else {
      assert.ok(u.pathname.startsWith('/weapi/'));
      const data = readWeapi(form.get('params'), form.get('encSecKey'), privateKey);
      assert.ok(data, 'weapi request reads back');
      request = { uri: '/api/' + u.pathname.slice(7), data };
      assert.equal(data.csrf_token, jar.__csrf || '');
    }
    state.calls.push(request.uri);
    const route = routes[request.uri];
    assert.ok(route, 'route ' + request.uri);
    if (state.busy) return json({ code: -460, message: 'Cheating' });
    const answer = route({ data: request.data, jar });
    // (an xeapi answer comes back sealed)
    return sealed ? new Response(sealXeapiAnswer(await answer.json())) : answer;
  }
  return { fetch, state };
}


/** The stand-in on a local HTTP server: answers every request through `fake.fetch`. */
function serve(fake) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = 'http://' + req.headers.host + req.url;
    try {
      const r = await fake.fetch(url, {
        method: req.method,
        headers: req.headers,
        body: chunks.length ? Buffer.concat(chunks).toString() : undefined,
      });
      const cookies = r.headers.getSetCookie();
      if (cookies.length) res.setHeader('set-cookie', cookies);
      res.writeHead(r.status, Object.fromEntries([...r.headers].filter(([k]) => k !== 'set-cookie')));
      // (streamed as it is made: a slow answer arrives slowly, and stops when the client goes away)
      if (!r.body) return res.end();
      const reader = r.body.getReader();
      req.on('close', () => reader.cancel().catch(() => {}));
      res.on('close', () => reader.cancel().catch(() => {}));
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true }));
        if (done || res.destroyed) break;
        if (!res.write(value)) await new Promise((resolve) => res.once('drain', resolve));
      }
      res.end();
    } catch (error) {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(error?.message || error));
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

module.exports = { fakeNetease, testKeys, mp3, serve };
