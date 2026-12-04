// Bodian as an online source (electron/source-bodian.cjs) against a stand-in service answered in-process: the request
// signature, QR sign-in (scanned, not yet confirmed, confirmed), the account, search, playlists (the liked one first,
// saved albums left out, each read by its kind), paging, addresses down the tiers after the platform says the account
// may play the song, previews and songs needing more refused, the mainland-only answer, a sign-in no longer taken, and
// the word-timed lyrics decoded; then Node's own request sending a GET with a body to a local server. No real service
// is reached.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { createBodian, signQuery, wordTimed, nodeRequest } = require('../electron/source-bodian.cjs');

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

function fakeBodian(over = {}) {
  const seen = [];
  const st = {
    qr: [1, 3, 3],
    confirmed: [false, true],
    right: { status: 1 },
    // br → the answer of audioUrl
    audio: { '2000kflac': null, '320kmp3': { audioHttpsUrl: 'https://bd.test/a.mp3' } },
    ...over,
  };
  const songs = (n, from = 0) =>
    Array.from({ length: n }, (_, i) => ({
      id: 5000 + from + i,
      songName: '歌' + (from + i),
      name: '歌' + (from + i),
      artists: [
        { id: 1, name: '歌手甲' },
        { id: 2, name: '歌手乙' },
      ],
      album: '专辑',
      albumPic: 'http://img1.kuwo.cn/star/albumcover/120/1/2/x.jpg',
      duration: 200,
      fsig: 'FS' + (from + i),
      ...(from + i === 1 ? { offline: true } : {}),
    }));
  const request = async (url, { method, headers, body }) => {
    const u = new URL(url);
    const q = Object.fromEntries(u.searchParams);
    seen.push({ path: u.pathname, q, method, headers, body });
    const ok = (data) => ({ code: 200, data });
    if (st.codes?.[u.pathname]) return { code: st.codes[u.pathname] };
    switch (u.pathname) {
      case '/api/ucenter/login/qrCode':
        return ok({ qrCode: 'QRK' });
      case '/api/ucenter/login/qrCodeStatus':
        return ok({ status: st.qr.shift() ?? 3 });
      case '/api/ucenter/users/login':
        if (!st.confirmed.shift()) return { code: 11027 };
        return ok({
          id: 778899,
          token: 'BDTOKEN',
          userInfo: { uid: 778899, nickname: '波点听众', headImg: 'http://img1.kuwo.cn/a.jpg' },
        });
      case '/api/search/music/list':
        return ok({ total: 75, resultList: songs(3) });
      case '/api/service/playlist/userCreate':
        return ok([{ id: 11, name: '自己的歌单', musicCount: 2, pic: 'https://img1.kuwo.cn/p.jpg' }]);
      case '/api/service/playlist/fond':
        return ok({ id: 10, name: '我喜欢', musicCount: 150 });
      case '/api/service/collect/4/list':
        return ok({
          total: 2,
          playLists: [
            { id: 21, name: '收藏的歌单', sourceType: 4, musicCount: 9 },
            { id: 22, name: '收藏的专辑', sourceType: 6 },
          ],
        });
      case '/api/service/playlist/10/musicList': {
        const pn = Number(q.pn);
        const n = Math.max(0, Math.min(100, 150 - (pn - 1) * 100));
        return ok({ total: 150, list: songs(n, (pn - 1) * 100) });
      }
      case '/api/play/music/v2/checkRight':
        return ok(st.right);
      case '/api/play/music/v2/audioUrl': {
        const a = st.audio[q.br];
        return a ? ok(a) : { code: 20018 };
      }
      case '/mobi.s': {
        // start 1000, length 500 and start 1500, length 400 within the line, hidden with the factors 1 and 1 (11,
        // written in octal: 13)
        const lrcx = '[kuwo:13]\n[00:01.000]<1500,500>你<1900,1100>好\n[00:03.00]<0,0>';
        return ok({ content: Buffer.from(lrcx).toString('base64') });
      }
    }
    throw new Error('unexpected ' + url);
  };
  return { request, seen, st };
}
const session = (src) => ({ device: src.newDevice(), cookies: { uid: '778899', token: 'BDTOKEN' } });

test('Bodian: signature, QR sign-in, the account', async () => {
  // (the query's letters and digits sorted after the salt, the body's digest, the path)
  assert.equal(
    signQuery('/p', { b: 'x1', a: '2' }, '{"m":1}'),
    md5('kuwotest' + ['a', '2', 'b', 'x', '1'].sort().join('') + md5('{"m":1}kuwotest') + '/p'),
  );
  const fake = fakeBodian();
  const src = createBodian({ request: fake.request, now: () => 1700000000000 });
  const anon = { device: src.newDevice(), cookies: {} };
  assert.match(anon.device.devid, /^[0-9a-f]{32}$/);
  const code = await src.qrStart(anon);
  assert.equal(code.key, 'QRK');
  assert.match(code.url, /^https:\/\/bodian-oia\.kuwo\.cn\/bodian\/download\.html\?pageName=login_pc&pt=3&id=QRK$/);
  const first = fake.seen[0];
  const { sign, ...rest } = first.q;
  assert.equal(sign, signQuery('/api/ucenter/login/qrCode', rest));
  assert.deepEqual([first.q.uid, first.q.token, first.q.timestamp], ['-1', '', '1700000000000']);
  assert.equal(first.headers.plat, 'win');
  assert.deepEqual(await src.qrPoll(anon, 'QRK'), { state: 'waiting' });
  assert.deepEqual(await src.qrPoll(anon, 'QRK'), { state: 'scanned' });
  const done = await src.qrPoll(anon, 'QRK');
  assert.equal(done.state, 'done');
  assert.deepEqual(done.cookies, {
    uid: '778899',
    token: 'BDTOKEN',
    nickname: '波点听众',
    avatar: 'http://img1.kuwo.cn/a.jpg',
  });
  const login = fake.seen.at(-1);
  assert.equal(login.method, 'POST');
  assert.equal(
    login.q.sign,
    signQuery(login.path, Object.fromEntries(Object.entries(login.q).filter(([k]) => k !== 'sign')), login.body),
  );
  assert.ok(src.restorable({ cookies: done.cookies }));
  assert.ok(!src.restorable({ cookies: { uid: '0', token: 'x' } }));
  assert.deepEqual(await src.account({ device: anon.device, cookies: done.cookies }), {
    id: '778899',
    name: '波点听众',
    avatar: 'https://img1.kuwo.cn/a.jpg',
    member: null,
  });
});

test('Bodian: search, playlists, paging, addresses after the right is checked, refusals, lyrics', async () => {
  const fake = fakeBodian();
  const src = createBodian({ request: fake.request });
  const s = session(src);
  const r = await src.search(s, '歌', 0);
  assert.equal(r.more, true);
  assert.deepEqual(
    r.songs.map((x) => [x.id, x.title, x.artist, x.state]),
    [
      ['5000', '歌0', '歌手甲 / 歌手乙', 'ok'],
      ['5001', '歌1', '歌手甲 / 歌手乙', 'gone'],
      ['5002', '歌2', '歌手甲 / 歌手乙', 'ok'],
    ],
  );
  assert.equal(r.songs[0].cover, 'https://img1.kuwo.cn/star/albumcover/120/1/2/x.jpg');
  assert.equal(src.thumb(r.songs[0].cover), 'https://img1.kuwo.cn/star/albumcover/240/1/2/x.jpg');
  const call = fake.seen.at(-1);
  assert.deepEqual([call.q.keyword, call.q.pn, call.q.rn, call.headers.token], ['歌', '0', '30', 'BDTOKEN']);

  const lists = await src.playlists(s, '778899');
  assert.deepEqual(
    lists.map((l) => [l.id, l.name, l.liked, l.mine]),
    [
      ['5:10', '我喜欢', true, true],
      ['5:11', '自己的歌单', false, true],
      ['4:21', '收藏的歌单', false, false],
    ],
  );
  const ids = await src.playlistIds(s, '5:10');
  assert.equal(ids.length, 150);
  assert.deepEqual(
    fake.seen.filter((x) => x.path.endsWith('/musicList')).map((x) => [x.q.source, x.q.pn]),
    [
      ['5', '1'],
      ['5', '2'],
    ],
  );
  assert.equal((await src.details(s, ids.slice(0, 1)))[0].title, '歌0');

  // (lossless asked: no flac for this account, the 320 comes; the song's own free-sign goes with both)
  const lease = await src.lease(s, '5000', 'lossless', 200);
  assert.deepEqual([lease.tier, lease.url, lease.format], ['exhigh', 'https://bd.test/a.mp3', 'mp3']);
  const right = fake.seen.find((x) => x.path === '/api/play/music/v2/checkRight');
  assert.equal(right.method, 'GET');
  assert.deepEqual(JSON.parse(right.body), { musicId: 5000, freeSign: 'FS0' });
  assert.equal(
    right.q.sign,
    signQuery(right.path, Object.fromEntries(Object.entries(right.q).filter(([k]) => k !== 'sign')), right.body),
  );
  const asks = fake.seen.filter((x) => x.path === '/api/play/music/v2/audioUrl');
  assert.deepEqual(
    asks.map((a) => JSON.parse(a.body).br),
    ['2000kflac', '320kmp3'],
  );
  assert.equal(JSON.parse(asks[0].body).devId, s.device.devid);

  for (const status of [3, 7, undefined]) {
    fake.st.right =
      status === undefined ? {} : { status, audition: { start: 0, end: 30000, url: 'https://bd.test/p.mp3' } };
    await assert.rejects(src.lease(s, '5000', 'exhigh', 200), { code: 'locked' }, 'right ' + status);
  }
  fake.st.right = { status: 1 };
  fake.st.audio = {};
  await assert.rejects(src.lease(s, '5000', 'lossless', 200), { code: 'locked' });
  fake.st.codes = { '/api/play/music/v2/checkRight': 407 };
  await assert.rejects(src.lease(s, '5000', 'lossless', 200), { code: 'region' });
  fake.st.codes = { '/api/search/music/list': 11012 };
  await assert.rejects(src.search(s, '歌', 0), { code: 'signed-out' });

  const lyr = await src.lyrics(s, '5000');
  assert.equal(lyr.lrc, '\n[00:01.000]你好\n[00:03.00]');
  assert.equal(lyr.yrc, '[1000,1900](2000,500,0)你(2500,400,0)好');
  const ly = fake.seen.at(-1);
  assert.equal(ly.path, '/mobi.s');
  assert.match(Buffer.from(ly.q.q, 'base64').toString(), /rid=5000&.*fromchannel=bodian/);
  assert.equal(wordTimed('[00:01.00]plain'), '');
});

test("Bodian: Node's own request sends a GET with a JSON body, and is withdrawn on cancel", async (t) => {
  let got = null;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      got = { method: req.method, body, devid: req.headers.devid };
      if (req.url.startsWith('/slow')) return;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ code: 200, data: { ok: 1 } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const json = await nodeRequest(`${base}/x`, { method: 'GET', headers: { devid: 'D' }, body: '{"musicId":1}' });
  assert.deepEqual(json, { code: 200, data: { ok: 1 } });
  assert.deepEqual(got, { method: 'GET', body: '{"musicId":1}', devid: 'D' });
  const controller = new AbortController();
  const slow = nodeRequest(`${base}/slow`, {}, controller.signal);
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(slow, { code: 'canceled' });
});
