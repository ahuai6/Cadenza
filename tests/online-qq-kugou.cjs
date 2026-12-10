// QQ Music and KuGou as online sources (electron/source-qq.cjs, source-kugou.cjs) against stand-in services answered
// in-process: QQ's QR sign-in through to QQ Music's credential, the account and its membership, search (a refused
// signed-in search asked again as the light client), playlists with the liked songs, addresses within the account's
// tiers, previews and songs it may not play refused, a credential the platform no longer takes, being asked to wait,
// and the lyrics; KuGou's request signatures, QR sign-in, the account, search, playlists (saved albums left out),
// addresses down the tiers with their key, previews by length, a verification asked for, and the word-timed lyrics with
// their translation. No real service is reached.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { mkdtemp, rm } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createQq, hash33, ptuiArgs } = require('../electron/source-qq.cjs');
const {
  createKugou,
  signAndroid,
  signWeb,
  registrationSeal,
  registrationOpen,
  aesHex,
  aesOpen,
} = require('../electron/source-kugou.cjs');
const { encodeKrc } = require('../electron/krc.cjs');
const { qrcEncrypt } = require('../electron/qq-lyrics.cjs');
const { onlineHost } = require('../electron/online.cjs');

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(60, 7)]);
const json = (body, init = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
const withCookies = (status, cookies, headers = {}, body = null) =>
  new Response(body, { status, headers: [...Object.entries(headers), ...cookies.map((c) => ['set-cookie', c])] });

/* ---------------------------------------------------------------- QQ Music ---------------------------------------------- */

const QQ = 'http://qq.test';
/** A stand-in QQ: the ptlogin QR, QQ Connect, and QQ Music's musicu routes. */
function fakeQq(over = {}) {
  const seen = { musicu: [], polls: 0, authorize: null, qqlogin: null };
  const st = {
    pollCodes: ['66', '67', '0'],
    member: true,
    files: { size_128mp3: 3e6, size_320mp3: 8e6, size_flac: 30e6 },
    vkey: (names) => names.map((n) => ({ filename: n, purl: n.startsWith('F000') ? '' : n + '?vkey=ok' })),
    codes: {},
    ...over,
  };
  const songs = (n, from = 0) =>
    Array.from({ length: n }, (_, i) => ({
      mid: 'MID' + (from + i),
      id: 1000 + from + i,
      title: '歌' + (from + i),
      name: '歌' + (from + i),
      singer: [
        { mid: 'S1', name: '歌手甲' },
        { mid: 'S2', name: '歌手乙' },
      ],
      album: { mid: 'ALB' + (from + i), name: '专辑' },
      interval: 200,
      file: { media_mid: 'MEDIA' + (from + i), ...st.files },
      // (every other song paid for, the 900th taken down — 4.0.0-alpha.31)
      pay: { pay_play: (from + i) % 2 },
      action: { switch: from + i === 2 ? 0x8000000 | 17 : 17 },
    }));
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === '/ssl/ptqrshow')
      return withCookies(
        200,
        ['qrsig=SIGabc123; Domain=ptlogin2.qq.com; Path=/'],
        { 'content-type': 'image/png' },
        PNG,
      );
    if (u.pathname === '/ssl/ptqrlogin') {
      seen.polls++;
      seen.ptqrtoken = u.searchParams.get('ptqrtoken');
      seen.pollCookie = init.headers?.Cookie;
      const code = st.pollCodes.shift() ?? '0';
      // (as QQ writes it: the address's `&` escaped — 4.0.0-alpha.30.1)
      const sig = 'https://ssl.ptlogin2.graph.qq.com/check_sig?pttype=1\\x26uin=1\\x26service=ptqrlogin';
      return new Response(`ptuiCB('${code}','0','${code === '0' ? sig : ''}','0','登录成功', '用户')`);
    }
    if (u.hostname === 'ssl.ptlogin2.graph.qq.com') {
      seen.checkSig = u.search;
      // (the same names set for other domains and cleared there, as QQ does: only graph.qq.com's are the ones)
      return withCookies(
        302,
        [
          'p_uin=o001; Domain=graph.qq.com',
          'p_skey=SKEYxyz; Domain=graph.qq.com',
          'p_skey=; Domain=qq.com; Max-Age=0',
          'p_skey=OTHER; Domain=ptlogin2.qq.com',
          'pt_oauth_token=TOK; Domain=graph.qq.com',
          'pt_oauth_token=; Domain=graph.qq.com; Max-Age=0',
        ],
        { location: 'https://graph.qq.com/oauth2.0/login_jump' },
      );
    }
    if (u.hostname === 'graph.qq.com' && u.pathname === '/oauth2.0/login_jump') return new Response('ok');
    if (u.pathname === '/oauth2.0/authorize') {
      const form = new URLSearchParams(init.body);
      seen.authorize = { form, cookie: init.headers.Cookie };
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://y.qq.com/portal/wx_redirect.html?code=${'AB12'.repeat(8)}&state=${form.get('state')}`,
        },
      });
    }
    if (u.pathname === '/cgi-bin/musicu.fcg') {
      const body = JSON.parse(init.body);
      if (body.request?.method === 'GetPlayLyricInfo') {
        seen.playLyric = body;
        seen.playLyricCount = (seen.playLyricCount || 0) + 1;
        if (!st.playLyric) return json({ code: 0, request: { code: 1000 } });
        return json({ code: 0, request: { code: 0, data: st.playLyric } });
      }
      if (body.req) {
        seen.qqlogin = body;
        return json({
          code: 0,
          req: {
            code: 0,
            data: {
              loginType: 2,
              musicid: 123456,
              musickey: 'Q_H_L_KEY',
              encryptUin: 'ENC',
              musickeyCreateTime: 1,
              keyExpiresIn: 2,
            },
          },
        });
      }
      const { module, method, param } = body.req_0;
      seen.musicu.push({ module, method, param, comm: body.comm, headers: init.headers });
      const forced = st.codes[method];
      if (forced !== undefined) return json({ code: 0, req_0: { code: forced } });
      const ok = (data) => json({ code: 0, req_0: { code: 0, data } });
      if (method === 'GetLoginUserInfo') return ok({ info: { nick: '听众', logo: 'https://thirdqq.qlogo.cn/a.jpg' } });
      if (method === 'SRFVipQuery_V2')
        return ok({
          infoMap: { 123456: st.member === null ? {} : { HugeVip: 0, iVipFlag: st.member ? 1 : 0 } },
        });
      if (method === 'DoSearchForQQMusicLite') {
        if (param.search_type === 0 && st.refuseSignedSearch) return json({ code: 0, req_0: { code: 2001 } });
        return ok({ body: { item_song: songs(3) }, meta: { nextpage: param.page_num < 2 ? 2 : -1 } });
      }
      if (method === 'GetPlaylistByUin')
        return ok({
          v_playlist: [
            { tid: 0, dirId: 201, dirName: '我喜欢', songNum: 150 },
            { tid: 777, dirId: 3, dirName: '自己的歌单', songNum: 2, bigpicUrl: 'https://qpic.y.qq.com/a.jpg' },
          ],
        });
      if (method === 'CgiGetPlaylistFavInfo')
        return ok({ v_list: [{ tid: 888, dirName: '收藏的歌单', songNum: 9 }], hasmore: 0 });
      if (method === 'CgiGetDiss') {
        const total = param.dirid === 201 ? 150 : 2;
        const n = Math.max(0, Math.min(param.song_num, total - param.song_begin));
        return ok({
          songlist: songs(n, param.song_begin),
          total_song_num: total,
          hasmore: param.song_begin + n < total ? 1 : 0,
        });
      }
      if (method === 'get_song_detail_yqq') return ok({ track_info: songs(1, 900)[0] });
      if (method === 'UrlGetVkey') return ok({ sip: ['https://stream.test/'], midurlinfo: st.vkey(param.filename) });
      throw new Error('unexpected musicu ' + method);
    }
    if (u.pathname === '/lyric/fcgi-bin/fcg_query_lyric_new.fcg')
      return json({
        code: 0,
        lyric: Buffer.from('[00:01.00]第一句').toString('base64'),
        trans: '[00:01.00]the first line',
      });
    throw new Error('unexpected ' + url);
  };
  return { fetch, seen, st };
}
const qqHosts = { ptlogin: QQ, graph: QQ, musicu: QQ, lyric: QQ };
const qqSession = (src) => ({
  device: src.newDevice(),
  cookies: { musicid: '123456', str_musicid: '123456', musickey: 'Q_H_L_KEY', loginType: 2, encryptUin: 'ENC' },
});

test('QQ: the QR sign-in through QQ Connect to QQ Music, the account and its membership', async () => {
  const fake = fakeQq();
  const src = createQq({ fetch: fake.fetch, hosts: qqHosts });
  const session = { device: src.newDevice(), cookies: {} };
  const code = await src.qrStart(session);
  assert.equal(code.key, 'SIGabc123');
  assert.match(code.image, /^data:image\/png;base64,/);
  assert.deepEqual(await src.qrPoll(session, code.key), { state: 'waiting' });
  assert.equal(fake.seen.ptqrtoken, String(hash33('SIGabc123', 0)));
  assert.equal(fake.seen.pollCookie, 'qrsig=SIGabc123');
  assert.deepEqual(await src.qrPoll(session, code.key), { state: 'scanned' });
  const done = await src.qrPoll(session, code.key);
  assert.equal(done.state, 'done');
  assert.equal(done.cookies.musicid, '123456');
  assert.equal(done.cookies.musickey, 'Q_H_L_KEY');
  assert.equal(done.cookies.encryptUin, 'ENC');
  // (QQ Connect: the graph cookies and the g_tk of p_skey; QQ Music's login with the code that came back)
  assert.equal(fake.seen.checkSig, '?pttype=1&uin=1&service=ptqrlogin');
  assert.equal(fake.seen.authorize.cookie, 'p_uin=o001; p_skey=SKEYxyz; pt_oauth_token=TOK');
  assert.equal(fake.seen.authorize.form.get('g_tk'), String(hash33('SKEYxyz', 5381)));
  assert.equal(fake.seen.authorize.form.get('client_id'), '100497308');
  assert.equal(fake.seen.qqlogin.req.param.code, 'AB12'.repeat(8));
  assert.ok(src.restorable({ cookies: done.cookies }));
  assert.ok(!src.restorable({ cookies: {} }));

  session.cookies = done.cookies;
  const account = await src.account(session);
  assert.deepEqual(account, { id: '123456', name: '听众', avatar: 'https://thirdqq.qlogo.cn/a.jpg', member: true });
  const call = fake.seen.musicu.at(-1);
  assert.equal(call.comm.qq, '123456');
  assert.equal(call.comm.authst, 'Q_H_L_KEY');
  assert.equal(call.comm.tmeLoginType, 2);
  assert.match(call.headers.Cookie, /qqmusic_key=Q_H_L_KEY/);
  assert.deepEqual(ptuiArgs("ptuiCB('65','0','','0','二维码已失效', '')").slice(0, 1), ['65']);
});

test('QQ: search, a refused signed-in search asked anonymously, playlists with the liked songs, paging', async () => {
  const fake = fakeQq({ refuseSignedSearch: true });
  const src = createQq({ fetch: fake.fetch, hosts: qqHosts });
  const session = qqSession(src);
  const r = await src.search(session, '晴天', 0);
  assert.equal(r.songs.length, 3);
  assert.equal(r.more, true);
  assert.deepEqual(
    { ...r.songs[0], sizes: undefined },
    {
      id: 'MID0',
      songId: '1000',
      title: '歌0',
      artist: '歌手甲 / 歌手乙',
      album: '专辑',
      cover: 'https://y.gtimg.cn/music/photo_new/T002R800x800M000ALB0.jpg',
      duration: 200,
      state: 'ok',
      members: false,
      media: 'MEDIA0',
      sizes: undefined,
    },
  );
  const tries = fake.seen.musicu.filter((m) => m.method === 'DoSearchForQQMusicLite');
  assert.deepEqual(
    tries.map((m) => [m.param.search_type, m.comm.tmeAppID]),
    [
      [0, 'qqmusic'],
      [7, 'qqmusiclight'],
    ],
  );
  assert.equal(src.thumb(r.songs[0].cover), 'https://y.gtimg.cn/music/photo_new/T002R300x300M000ALB0.jpg');

  const lists = await src.playlists(session, '123456');
  assert.deepEqual(
    lists.map((l) => [l.id, l.name, l.count, l.mine, l.liked]),
    [
      ['liked', '我喜欢', 150, true, true],
      ['777', '自己的歌单', 2, true, false],
      ['888', '收藏的歌单', 9, false, false],
    ],
  );
  const ids = await src.playlistIds(session, 'liked');
  assert.equal(ids.length, 150);
  const diss = fake.seen.musicu.filter((m) => m.method === 'CgiGetDiss');
  assert.deepEqual(
    diss.map((m) => [m.param.disstid, m.param.dirid, m.param.song_begin, m.param.enc_host_uin]),
    [
      [0, 201, 0, 'ENC'],
      [0, 201, 100, 'ENC'],
    ],
  );
  const details = await src.details(session, ids.slice(0, 2));
  assert.deepEqual(
    details.map((s) => s.title),
    ['歌0', '歌1'],
  );
  // (a song not seen in a list is asked for)
  const [other] = await src.details(session, ['MID900']);
  assert.equal(other.title, '歌900');
});

test('QQ: songs only a membership plays are dimmed for an account without one, taken-down songs gone', async () => {
  for (const [member, shown] of [
    [false, ['ok', 'locked', 'gone']],
    [true, ['ok', 'ok', 'gone']],
    // (a membership QQ did not tell: nothing dimmed on a guess)
    [null, ['ok', 'ok', 'gone']],
  ]) {
    const fake = fakeQq({ member });
    const src = createQq({ fetch: fake.fetch, hosts: qqHosts });
    const session = qqSession(src);
    assert.equal((await src.account(session)).member, member);
    const r = await src.search(session, '歌', 0);
    assert.deepEqual(
      r.songs.map((s) => s.state),
      shown,
      'member ' + member,
    );
    const ids = await src.playlistIds(session, '777');
    assert.deepEqual(
      (await src.details(session, ids)).map((s) => s.state),
      shown.slice(0, 2),
    );
  }
});

test('QQ: addresses within the account, previews and songs it may not play refused, credential and waiting', async () => {
  const fake = fakeQq();
  const src = createQq({ fetch: fake.fetch, hosts: qqHosts });
  const session = qqSession(src);
  await src.search(session, 'x', 0);
  // (lossless asked: no flac address for this account, the 320 file comes; the files asked are named as the client does)
  const lease = await src.lease(session, 'MID0', 'lossless', 200);
  assert.deepEqual(lease, {
    url: 'https://stream.test/M800MID0MEDIA0.mp3?vkey=ok',
    tier: 'exhigh',
    format: 'mp3',
    size: 8e6,
    md5: '',
    length: 200,
  });
  const vkey = fake.seen.musicu.find((m) => m.method === 'UrlGetVkey');
  assert.deepEqual(vkey.param.filename, ['F000MID0MEDIA0.flac', 'M800MID0MEDIA0.mp3', 'M500MID0MEDIA0.mp3']);
  assert.equal(vkey.param.uin, '123456');
  assert.ok(!vkey.param.filename.some((n) => n.startsWith('RS02')));
  // (standard asked: only the 128 file)
  assert.equal((await src.lease(session, 'MID0', 'standard', 200)).tier, 'standard');

  fake.st.vkey = (names) => names.map((n) => ({ filename: n, purl: '' }));
  await assert.rejects(src.lease(session, 'MID1', 'lossless', 200), { code: 'locked' });
  fake.st.vkey = (names) => names.map((n) => ({ filename: n, purl: 'RS02MEDIA1.mp3?vkey=try' }));
  await assert.rejects(src.lease(session, 'MID1', 'lossless', 200), { code: 'preview' });

  fake.st.codes.UrlGetVkey = 1000;
  await assert.rejects(src.lease(session, 'MID1', 'lossless', 200), { code: 'signed-out' });
  fake.st.codes.UrlGetVkey = 104604;
  await assert.rejects(src.lease(session, 'MID1', 'lossless', 200), { code: 'cooldown' });
  // (and nothing is asked while it waits)
  const before = fake.seen.musicu.length;
  await assert.rejects(src.search(session, 'x', 0), { code: 'cooldown' });
  assert.equal(fake.seen.musicu.length, before);

  // (QQ's clients' lyrics route not answering: the web route's lines)
  const lyr = await createQq({ fetch: fake.fetch, hosts: qqHosts }).lyrics(session, 'MID0');
  assert.deepEqual(lyr, {
    lrc: '[00:01.00]第一句',
    yrc: '',
    translation: '[00:01.00]the first line',
    transliteration: '',
  });
  assert.equal(fake.seen.playLyric.request.param.songID, 1900);
  assert.equal(fake.seen.playLyric.request.param.qrc, 1);

  // (answering: the word-timed QRC as YRC, the translation, and the reading flattened to lines — 4.0.0-alpha.32)
  const xml = (content) =>
    `<?xml version="1.0" encoding="utf-8"?><QrcInfos><QrcHeadInfo SaveTime="1" Version="100"/><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="${content}"/></LyricInfo></QrcInfos>`;
  fake.st.playLyric = {
    lyric: qrcEncrypt(xml('[ti:歌]\n[1000,2000]你(1000,500)好(1500,500) &quot;world&quot;(2000,1000)\n')),
    trans: qrcEncrypt('[00:01.00]hello "world"\n'),
    roma: qrcEncrypt(xml('[1000,2000]ni(1000,500) hao(1500,500)\n')),
  };
  assert.deepEqual(await createQq({ fetch: fake.fetch, hosts: qqHosts }).lyrics(session, 'MID0'), {
    lrc: '[00:01.00]你好 "world"',
    yrc: '[1000,2000](1000,500,0)你(1500,500,0)好(2000,1000,0) "world"',
    translation: '[00:01.00]hello "world"\n',
    transliteration: '[00:01.00]ni hao',
  });
});

test('QQ: the online host shows its code as a picture and keeps the sign-in for the next start', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cz-qq-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = fakeQq({ pollCodes: ['0'] });
  const data = new Map();
  const vault = {
    save: async (s, v) => data.set(s.provider, structuredClone(v)),
    read: async (s) => structuredClone(data.get(s.provider)),
    remove: async (s) => data.delete(s.provider),
  };
  const sent = [];
  const make = () =>
    onlineHost({
      vault,
      library: {
        onlineFiles: () => [],
        onlineKept: async () => false,
        onlineOrigin: () => null,
        onlineView: async () => null,
        listedIds: () => [],
      },
      cacheRoot: path.join(dir, 'cache'),
      catalogueFile: path.join(dir, 'catalogue.json'),
      queueFile: path.join(dir, 'queue.json'),
      settings: () => ({ srcQq: true, onlineTier: 'lossless', onlineCache: '5' }),
      send: (channel, value) => sent.push([channel, value]),
      fetch: fake.fetch,
      test: { qq: QQ },
      qrPollMs: 5,
    });
  const host = make();
  await host.signIn('qq');
  const code = sent.find(([c, v]) => c === 'online:signIn' && v.phase === 'code')[1];
  assert.match(code.image, /^data:image\/png/);
  for (let i = 0; i < 200 && !sent.some(([c, v]) => c === 'online:signIn' && v.phase === 'done'); i++)
    await new Promise((r) => setTimeout(r, 10));
  const state = (await make().summary()).find((s) => s.id === 'qq');
  assert.equal(state.status, 'connected');
  assert.equal(state.account.name, '听众');

  // (a song the list showed lit that the platform then gives this account no address for: listed dimmed from then on,
  // until the account signs in again — 4.0.0-alpha.31)
  const listed = await host.search('qq', '歌', 0);
  const song = listed.songs.find((s) => s.state === 'ok');
  fake.st.vkey = (names) => names.map((n) => ({ filename: n, purl: '' }));
  await assert.rejects(host.fetchSong(song.id, 't1'), { code: 'locked' });
  const again = await host.search('qq', '歌', 0);
  assert.equal(again.songs.find((s) => s.id === song.id).state, 'locked');
  await host.signOut('qq');
  fake.st.pollCodes = ['0'];
  sent.length = 0;
  await host.signIn('qq');
  for (let i = 0; i < 200 && !sent.some(([c, v]) => c === 'online:signIn' && v.phase === 'done'); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal((await host.search('qq', '歌', 0)).songs.find((s) => s.id === song.id).state, 'ok');

  // (the next start: the kept sign-in's account is asked again before the first search, so a membership that has
  // ended shows — and the paid songs dim — without signing in again)
  fake.st.member = false;
  const restarted = make();
  const dimmed = await restarted.search('qq', '歌', 0);
  assert.deepEqual(
    dimmed.songs.map((s) => s.state),
    ['ok', 'locked', 'gone'],
  );
  assert.equal((await restarted.summary()).find((s) => s.id === 'qq').account.member, false);
  assert.equal((await make().summary()).find((s) => s.id === 'qq').account.member, false);
});

test("QQ: a song kept with the web route's lyrics has them fetched again from the clients' route when played", async (t) => {
  const fsp = require('node:fs/promises');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cz-qqly-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = fakeQq();
  fake.st.playLyric = { lyric: qrcEncrypt('[1000,500]新(1000,500)'), trans: qrcEncrypt('[00:01.00]new'), roma: '' };
  const file = path.join(dir, 'kept.mp3');
  await fsp.writeFile(file, 'audio');
  // (as alpha.32 and earlier kept it: the web route's lines, no note of the way)
  await fsp.writeFile(path.join(dir, 'kept.lrc'), '[00:01.00]旧');
  const data = new Map();
  const vault = {
    save: async (s, v) => data.set(s.provider, structuredClone(v)),
    read: async (s) => structuredClone(data.get(s.provider)),
    remove: async (s) => data.delete(s.provider),
  };
  const src = createQq({ fetch: fake.fetch, hosts: qqHosts });
  await vault.save(
    { provider: 'qq' },
    { session: qqSession(src), account: { id: '123456', name: '听众', avatar: '', member: true } },
  );
  const sent = [];
  const kept = { id: 'K', origin: { source: 'qq', song: 'MID0' } };
  const host = onlineHost({
    vault,
    library: {
      onlineFiles: () => [],
      onlineKept: async () => true,
      onlineView: async () => kept,
      onlinePath: () => file,
      onlineOrigin: () => ({ source: 'qq', song: 'MID0', title: '歌0', artist: '', album: '', duration: 200 }),
      listedIds: () => [],
    },
    cacheRoot: path.join(dir, 'cache'),
    catalogueFile: path.join(dir, 'catalogue.json'),
    queueFile: path.join(dir, 'queue.json'),
    settings: () => ({ srcQq: true, onlineTier: 'lossless', onlineCache: '5' }),
    send: (channel, value) => sent.push([channel, value]),
    fetch: fake.fetch,
    test: { qq: QQ },
  });
  const id = 'a'.repeat(32);
  assert.equal(await host.fetchSong(id, 't'), kept);
  for (let i = 0; i < 100 && !sent.some(([c]) => c === 'online:lyrics'); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(sent.find(([c]) => c === 'online:lyrics')[1], { id });
  assert.equal(await fsp.readFile(path.join(dir, 'kept.yrc'), 'utf8'), '\ufeff[1000,500](1000,500,0)新');
  assert.deepEqual(JSON.parse(await fsp.readFile(file + '.platform-lyrics.json', 'utf8')), {
    source: 'qq',
    version: 2,
  });
  // (once noted, not fetched again)
  const asked = fake.seen.playLyricCount;
  sent.length = 0;
  await host.fetchSong(id, 't2');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(
    sent.some(([c]) => c === 'online:lyrics'),
    false,
  );
  assert.equal(fake.seen.playLyricCount, asked);
});

/* ---------------------------------------------------------------- KuGou ------------------------------------------------- */

const KG = 'http://kugou.test';
// (the stand-in KuGou holds the private half of the key the client seals with)
const KG_KEYS = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
/** what the client sealed with raw RSA (the JSON zero-filled on the right) */
const openRaw = (hex) =>
  JSON.parse(
    crypto
      .privateDecrypt({ key: KG_KEYS.privateKey, padding: crypto.constants.RSA_NO_PADDING }, Buffer.from(hex, 'hex'))
      .toString('utf8')
      .replace(/\0+$/, ''),
  );
function fakeKugou(over = {}) {
  const seen = [];
  const st = {
    keys: KG_KEYS,
    registrations: 0,
    renew: { token: 'TOKEN2', t1: 'T1', vip_token: 'VT', vip_type: 6 },
    qr: [1, 2, 4],
    vip: () => ({ is_vip: 0, busi_vip: [{ is_vip: 1 }] }),
    claims: [],
    grant: true,
    // tier → the answer of /v5/url
    url: {
      flac: { status: 2 },
      320: { status: 1, url: ['https://kg.test/a.mp3'], fileSize: 8e6, timeLength: 269, extName: 'mp3' },
    },
    ...over,
  };
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const q = Object.fromEntries(u.searchParams);
    seen.push({ path: u.pathname, q, init });
    if (st.verify && u.pathname === '/v5/url') return json({ status: 0 }, { headers: { 'ssa-code': '30001' } });
    if (u.pathname === '/risk/v2/r_register_dev') {
      // (the key comes under the client's public key: the stand-in holds the private one)
      const { aes, uid, token } = JSON.parse(
        crypto.privateDecrypt(
          { key: st.keys.privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
          Buffer.from(q.p, 'hex'),
        ),
      );
      st.registered = { device: registrationOpen(Buffer.from(init.body, 'base64'), aes), uid, token, q };
      st.registrations++;
      return new Response(
        Buffer.from(registrationSeal({ status: 1, data: { dfid: 'DFID' + st.registrations } }, aes), 'base64'),
      );
    }
    // (KuGou asks to verify the first registered device once: a new registration answers it)
    if (st.askVerify && u.pathname === '/v5/url' && q.dfid === 'DFID1')
      return json({ status: 0, error_code: 20028, error_msg: '本次请求需要验证' });
    if (u.pathname === '/v5/login_by_token') {
      const body = JSON.parse(init.body);
      st.renewal = body;
      const { key } = openRaw(body.pk);
      const k = md5(key);
      return json({ status: 1, data: { userid: 4242, secu_params: aesHex(st.renew, k, k.slice(16)) } });
    }
    if (u.pathname === '/v6/priv_url') {
      st.privAsked = JSON.parse(init.body);
      return json(st.priv || { status: 1, data: [{ priv_status: 0 }] });
    }
    if (u.pathname === '/app/i/getSongInfo.php') return json(st.legacy || {});
    if (u.pathname === '/verifyservice/v3/get_verify_info') {
      st.verifyAsked = JSON.parse(init.body);
      return json({ status: 1, data: { v_type: 23, txappid: 'TXAPP', sessionid: 'S' } });
    }
    if (u.pathname === '/v4/verify_user_info') {
      st.verifySent = { q, body: JSON.parse(init.body) };
      return json({ status: 1, error_code: 0 });
    }
    // a phone sign-in (2026-12-08): the code texted is 1234
    if (u.pathname === '/v7/send_mobile_code') {
      st.texted = JSON.parse(init.body);
      return json({ status: 1, error_code: 0 });
    }
    if (u.pathname === '/v7/login_by_verifycode') {
      const body = JSON.parse(init.body);
      const { key } = openRaw(body.pk.toLowerCase());
      const sealed = aesOpen(body.params, key);
      st.phoneSignIn = { q, init, body, key, sealed };
      if (sealed.code !== '1234') return json({ status: 0, error_code: 34175 });
      const k = md5(key);
      return json({
        status: 1,
        data: {
          userid: 4242,
          secu_params: aesHex({ token: 'PTOKEN', t1: 'PT1', vip_token: 'PVT', vip_type: 6 }, k, k.slice(16)),
        },
      });
    }
    if (u.pathname === '/v2/qrcode') return json({ status: 1, data: { qrcode: 'QRKEY' } });
    if (u.pathname === '/v2/get_userinfo_qrcode') {
      const s = st.qr.shift() ?? 4;
      return json({
        status: 1,
        data: { status: s, ...(s === 4 ? { token: 'TOKEN', userid: 4242, nickname: '酷狗听众' } : {}) },
      });
    }
    if (u.pathname === '/v3/get_my_info')
      return json({ status: 1, data: { nickname: '酷狗听众', pic: 'https://imge.kugou.com/a.jpg' } });
    if (u.pathname === '/v1/get_union_vip') return json({ status: 1, data: st.vip() });
    if (u.pathname === '/youth/v1/recharge/receive_vip_listen_song') {
      st.claims.push({ q, type: init.headers['Content-Type'], body: init.body });
      if (st.grant) st.vip = () => ({ is_vip: 0, busi_vip: [{ is_vip: 1, vip_end_time: '2999-01-01 00:00:00' }] });
      return json(st.grant ? { status: 1, error_code: 0 } : { status: 0, error_code: 30002 });
    }
    if (u.pathname === '/v3/search/song')
      return json({
        status: 1,
        data: {
          total: 45,
          lists: [
            {
              SongName: '晴天',
              SingerName: '周杰伦',
              AlbumName: '叶惠美',
              AlbumID: 960399,
              MixSongID: 32218352,
              FileHash: 'aaaa',
              HQFileHash: 'bbbb',
              SQFileHash: 'cccc',
              ResFileHash: '',
              Duration: 269,
              Image: 'http://imge.kugou.com/stdmusic/{size}/20200101/x.jpg',
              Privilege: 8,
            },
            {
              SongName: '周杰伦 - 稻香',
              SingerName: '周杰伦',
              FileHash: 'dddd',
              Duration: 223,
              Privilege: 10,
            },
          ],
        },
      });
    if (u.pathname === '/v7/get_all_list')
      return json({
        status: 1,
        data: {
          info: [
            { listid: 1, name: '默认收藏', global_collection_id: 'collection_3_4242_1_0', count: 3, type: 0, pic: '' },
            { listid: 2, name: '我喜欢', global_collection_id: 'collection_3_4242_2_0', count: 120, type: 0 },
            { listid: 9, name: '一张专辑', source: 2, musiclib_id: 5, global_collection_id: 'album_x' },
            { listid: 7, name: '别人的歌单', global_collection_id: 'collection_3_99_7_0', count: 4, type: 1 },
          ],
        },
      });
    if (u.pathname === '/pubsongs/v2/get_other_list_file_nofilt') {
      const begin = Number(q.begin_idx);
      const n = Math.max(0, Math.min(Number(q.pagesize), 120 - begin));
      return json({
        status: 1,
        data: {
          count: 120,
          songs: Array.from({ length: n }, (_, i) => ({
            hash: 'H' + (begin + i),
            // (the list's name is "artist - title"; some songs name their singers apart too — 4.0.0-alpha.31)
            name: '某人 - 歌' + (begin + i),
            ...(i % 2 ? { singerinfo: [{ name: '某人' }] } : {}),
            timelen: 180000,
          })),
        },
      });
    }
    if (u.pathname === '/v5/url') return json(st.url[q.quality] || { status: 2 });
    if (u.pathname === '/search') return json({ status: 200, candidates: [{ id: '77', accesskey: 'AK' }] });
    if (u.pathname === '/download') {
      const lang = Buffer.from(JSON.stringify({ content: [{ type: 1, lyricContent: [['你好世界']] }] })).toString(
        'base64',
      );
      const krc = `[language:${lang}]\n[1000,2000]<0,1000,0>Hello<1000,1000,0> world`;
      return json({ status: 200, content: encodeKrc(krc).toString('base64') });
    }
    throw new Error('unexpected ' + url);
  };
  return { fetch, seen, st };
}
const kgHosts = {
  gateway: KG,
  login: KG,
  vip: KG,
  lyrics: KG,
  risk: KG,
  tracker: KG,
  token: KG,
  loginRetry: KG,
  verify: KG,
  mobile: KG,
};
const kugouOf = (fake, extra = {}) =>
  createKugou({ fetch: fake.fetch, hosts: kgHosts, publicKey: KG_KEYS.publicKey, ...extra });

test('KuGou: signatures, QR sign-in and the account', async () => {
  // (the Android client's: params by name, then the body, salted; the web client's: `k=v` strings sorted)
  assert.equal(
    signAndroid({ b: 2, a: 1 }, '{"x":1}'),
    // (the concept client's salt — 4.0.0-alpha.31)
    md5('LnT6xpN3khm36zse0QzvmgTZ3waWdRSA' + 'a=1b=2' + '{"x":1}' + 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA'),
  );
  assert.equal(
    signWeb({ b: 2, a: 1 }),
    md5('NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt' + 'a=1b=2' + 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt'),
  );
  const fake = fakeKugou();
  const src = kugouOf(fake);
  const device = src.newDevice();
  // (as Folia's bridge makes one: an upper-case id, its md5 as the mid, a hardware code and a MAC, no dfid yet)
  assert.match(device.guid, /^[0-9A-F]{32}$/);
  assert.equal(device.mid, BigInt('0x' + md5(device.guid)).toString());
  assert.deepEqual([device.dfid, device.registered], ['-', false]);
  assert.match(device.dev, /^[0-9A-F]{5}$/);
  assert.match(device.mac, /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/);
  const session = { device, cookies: {} };
  const code = await src.qrStart(session);
  assert.deepEqual(code, { key: 'QRKEY', url: 'https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=QRKEY' });
  // (the device registered before anything is asked — 4.0.0-alpha.33, as Folia's bridge does)
  assert.equal(fake.seen[0].path, '/risk/v2/r_register_dev');
  assert.deepEqual([device.dfid, device.registered], ['DFID1', true]);
  const first = fake.seen[1];
  const { signature, ...rest } = first.q;
  assert.equal(signature, signWeb(rest));
  assert.equal(first.q.appid, '1001');
  assert.equal(first.q.dfid, 'DFID1');
  // (the concept client's appid in the code and in the poll — 4.0.0-alpha.33)
  assert.match(first.q.qrcode_txt, /appid=3116&/);
  assert.deepEqual(await src.qrPoll(session, 'QRKEY'), { state: 'waiting' });
  assert.deepEqual(await src.qrPoll(session, 'QRKEY'), { state: 'scanned' });
  const done = await src.qrPoll(session, 'QRKEY');
  assert.equal(done.state, 'done');
  assert.equal(done.cookies.token, 'TOKEN');
  assert.equal(done.cookies.userid, '4242');
  assert.equal(fake.seen.find((x) => x.path === '/v2/get_userinfo_qrcode').q.appid, '3116');
  session.cookies = done.cookies;
  assert.deepEqual(await src.account(session), {
    id: '4242',
    name: '酷狗听众',
    avatar: 'https://imge.kugou.com/a.jpg',
    member: true,
  });
  const info = fake.seen.find((s) => s.path === '/v3/get_my_info');
  const body = JSON.parse(info.init.body);
  assert.match(body.p, /^[0-9A-F]{256}$/);
  assert.equal(info.init.headers['x-router'], 'usercenter.kugou.com');
  assert.equal(
    info.q.signature,
    signAndroid(Object.fromEntries(Object.entries(info.q).filter(([k]) => k !== 'signature')), info.init.body),
  );
  // (the sign-in renewed first: a new token, t1 and the membership credential, opened with the fresh key)
  assert.deepEqual(
    [session.cookies.token, session.cookies.t1, session.cookies.vip_token, session.cookies.vip_type],
    ['TOKEN2', 'T1', 'VT', '6'],
  );
  const renewal = fake.st.renewal;
  assert.equal(renewal.dev, device.dev);
  assert.equal(renewal.dfid, 'DFID1');
  assert.equal(
    renewal.p3,
    aesHex(
      { clienttime: Math.floor(renewal.clienttime_ms / 1000), token: 'TOKEN' },
      'c24f74ca2820225badc01946dba4fdf7',
      'adc01946dba4fdf7',
    ),
  );
  assert.equal(info.q.token, 'TOKEN2');
  assert.equal(info.q.appid, '3116');
  // (a member already: no day asked for)
  assert.equal(fake.st.claims.length, 0);
});

test('KuGou: the phone sign-in, as the concept client sends it (2026-12-08)', async () => {
  const fake = fakeKugou();
  const src = kugouOf(fake);
  assert.equal(src.caps.phone, true);
  const device = src.newDevice();
  const session = { device, cookies: {} };
  await src.phoneSend(session, '13800138000');
  assert.deepEqual(fake.st.texted, { businessid: 5, mobile: '13800138000', plat: 3 });
  // a wrong code is a refusal of the sign-in
  await assert.rejects(src.phoneSignIn(session, '13800138000', '0000'), { code: 'sms-refused' });
  const cookies = await src.phoneSignIn(session, '13800138000', '1234');
  assert.deepEqual(
    [cookies.token, cookies.userid, cookies.t1, cookies.vip_token, cookies.vip_type],
    ['PTOKEN', '4242', 'PT1', 'PVT', '6'],
  );
  const { body, init, sealed, key } = fake.st.phoneSignIn;
  // (the number and the code only under the fresh key; the number in the open masked as the client masks it)
  assert.deepEqual(sealed, { mobile: '13800138000', code: '1234' });
  assert.equal(body.mobile, '13*****0');
  assert.match(body.pk, /^[0-9A-F]{256}$/);
  assert.match(key, /^[0-9a-z]{16}$/);
  assert.equal(body.key, md5('3116' + 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA' + '11440' + body.clienttime_ms));
  assert.equal(body.t1, aesHex(`|${body.clienttime_ms}`, '5e4ef500e9597fe004bd09a46d8add98', '04bd09a46d8add98'));
  assert.equal(
    body.t2,
    aesHex(
      `${device.guid}|0f607264fc6318a92b9e13c65db7cd3c|${device.mac}|${device.dev}|${body.clienttime_ms}`,
      'fd14b35e3f81af3817a20ae7adae7020',
      '17a20ae7adae7020',
    ),
  );
  assert.deepEqual(
    [body.plat, body.support_multi, body.gitversion, body.dfid, body.dev],
    [1, 1, '5f0b7c4', 'DFID1', device.dev],
  );
  assert.equal(init.headers['User-Agent'], 'Android16-1070-11440-130-0-LOGIN-wifi');
  assert.equal(init.headers['support-calm'], '1');
});

test('KuGou: a request needing verification registers the device and is asked once more', async () => {
  const fake = fakeKugou({ askVerify: true });
  const src = kugouOf(fake);
  const session = { device: src.newDevice(), cookies: { token: 'TOKEN', userid: '4242' } };
  await src.search(session, '晴天', 0);
  const lease = await src.lease(session, 'AAAA', 'exhigh', 269);
  assert.equal(lease.url, 'https://kg.test/a.mp3');
  // (registered once, as the client does: the guid as its id, the account with the key; the session keeps the dfid)
  const reg = fake.st.registered;
  assert.equal(reg.device.imei, session.device.guid);
  assert.equal(reg.device.brand, 'Redmi');
  assert.deepEqual([reg.uid, reg.token, reg.q.part, reg.q.platid, reg.q.dfid], [4242, 'TOKEN', '1', '1', '-']);
  assert.equal(session.device.dfid, 'DFID2');
  const asks = fake.seen.filter((x) => x.path === '/v5/url');
  assert.deepEqual(
    asks.map((a) => a.q.dfid),
    ['DFID1', 'DFID2'],
  );
  // (asked still after a registration: the listener answers KuGou's own verification, by the event it named)
  fake.st.verify = true;
  const refused = await src.lease(session, 'AAAA', 'exhigh', 269).catch((e) => e);
  assert.deepEqual([refused.code, refused.eventid], ['verify', '30001']);
  assert.deepEqual(await src.verifyInfo(session, '30001'), { vtype: 23, txappid: 'TXAPP', url: '' });
  assert.deepEqual(fake.st.verifyAsked, {
    eventid: '30001',
    userid: 4242,
    platid: 2,
    rtype: 1,
    wasm: 1,
    i: '',
    sid: '',
    edt: '',
  });
  assert.deepEqual(src.verifyIds(session), { userid: '4242', mid: session.device.mid, dfid: 'DFID3' });
  const verifycode = 'KGCodeTX|' + JSON.stringify({ ticket: 'TK', randstr: 'RS', txappid: 'TXAPP' });
  assert.equal(await src.verifySubmit(session, '30001', { vtype: 23, verifycode, sid: 'SID', edt: 'EDT' }), true);
  const sent = fake.st.verifySent;
  assert.equal(sent.q.clientver, '11510');
  assert.deepEqual(
    [sent.body.eventid, sent.body.v_type, sent.body.verifycode, sent.body.sid, sent.body.edt],
    ['30001', 23, verifycode, 'SID', 'EDT'],
  );
  assert.equal(typeof openRaw(sent.body.pk).key, 'string');
  assert.match(sent.body.params, /^[0-9a-f]+$/);
});

test('KuGou: the online host has the listener answer a verification and asks again', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cz-kg-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = fakeKugou();
  // (search asked to verify until the listener's answer is in)
  const inner = fake.fetch;
  let answered = false;
  fake.fetch = async (url, init) => {
    if (!answered && new URL(url).pathname === '/v3/search/song')
      return json({ status: 0 }, { headers: { 'ssa-code': 'EVT1' } });
    const r = await inner(url, init);
    if (new URL(url).pathname === '/v4/verify_user_info') answered = true;
    return r;
  };
  const data = new Map();
  const vault = {
    save: async (s, v) => data.set(s.provider, structuredClone(v)),
    read: async (s) => structuredClone(data.get(s.provider)),
    remove: async (s) => data.delete(s.provider),
  };
  const shown = [];
  const host = onlineHost({
    vault,
    library: { onlineFiles: () => [], onlineKept: async () => false, onlineOrigin: () => null, listedIds: () => [] },
    cacheRoot: path.join(dir, 'cache'),
    catalogueFile: path.join(dir, 'catalogue.json'),
    queueFile: path.join(dir, 'queue.json'),
    settings: () => ({ srcKugou: true, onlineTier: 'lossless', onlineCache: '5' }),
    send: () => {},
    fetch: fake.fetch,
    test: { kugou: KG, kugouKey: KG_KEYS.publicKey },
    verifier: async (v) => {
      shown.push(v);
      return { verifycode: 'KGCodeTX|{"ticket":"TK"}', sid: 'SID', edt: 'EDT' };
    },
  });
  const src = createKugou({ fetch: fake.fetch, hosts: kgHosts, publicKey: KG_KEYS.publicKey });
  const device = src.newDevice();
  await vault.save(
    { provider: 'kugou' },
    {
      session: { device: { ...device, dfid: 'DFIDX', registered: true }, cookies: { token: 'TOKEN', userid: '4242' } },
      account: { id: '4242', name: '酷狗听众', avatar: '', member: true },
    },
  );
  const r = await host.search('kugou', '晴天', 0);
  assert.equal(r.songs.length, 2);
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0].info, { vtype: 23, txappid: 'TXAPP', url: '' });
  assert.equal(shown[0].ids.userid, '4242');
  assert.equal(fake.st.verifySent.body.eventid, 'EVT1');
  assert.equal(fake.st.verifySent.body.sid, 'SID');
});

test("KuGou: the verification window serves KuGou's own script and takes only its own page's answer", async () => {
  const { verifyByListener } = require('../electron/kugou-verify.cjs');
  // (a stand-in window: it loads the page as a browser would, then answers as the page does once the listener is done)
  let page = null;
  class Window {
    constructor() {
      this.handlers = {};
      this.webContents = { setWindowOpenHandler() {}, on() {} };
    }
    setMenu() {}
    on(name, fn) {
      this.handlers[name] = fn;
    }
    isDestroyed() {
      return false;
    }
    close() {}
    async loadURL(url) {
      page = { url, html: await (await fetch(url)).text() };
      const wasm = await fetch(new URL('/verifycode_bg.wasm', url));
      page.wasm = [wasm.headers.get('content-type'), (await wasm.arrayBuffer()).byteLength];
      const key = /"key":"([0-9a-f]{32})"/.exec(page.html)[1];
      // (an answer without the page's key is not taken)
      await fetch(new URL('/done?k=wrong', url), { method: 'POST', body: '{"verifycode":"X"}' });
      await fetch(new URL('/done?k=' + key, url), {
        method: 'POST',
        body: JSON.stringify({ verifycode: 'KGCodeTX|{}', sid: 'S', edt: 'E' }),
      });
    }
  }
  const answer = await verifyByListener({
    BrowserWindow: Window,
    info: { vtype: 23, txappid: 'TX' },
    ids: { userid: '4242', mid: '1', dfid: 'D' },
    lang: 'en',
  });
  assert.deepEqual(answer, { verifycode: 'KGCodeTX|{}', sid: 'S', edt: 'E' });
  assert.match(page.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.deepEqual(page.wasm[0], 'application/wasm');
  assert.ok(page.wasm[1] > 100000);
  assert.match(page.html, /KuGou Music asks you to verify/);
  assert.match(page.html, /KugooID=/);
});

test('KuGou: the day of listening membership asked for again once the day is over, without a restart', async () => {
  // (the membership granted on the 5th ends with that day in China; the app stays open past midnight)
  const fake = fakeKugou({
    vip: () => ({ is_vip: 0, busi_vip: [{ is_vip: 1, vip_end_time: '2026-12-05 23:59:59' }] }),
    url: {},
  });
  let clock = Date.UTC(2026, 11, 5, 15, 0); // 23:00 on the 5th in China
  const src = kugouOf(fake, { now: () => clock });
  const session = { device: src.newDevice(), cookies: { token: 'TOKEN', userid: '4242' } };
  assert.equal((await src.account(session)).member, true);
  assert.equal(fake.st.claims.length, 0);
  assert.equal(src.epoch(), '2026-12-05');
  await src.search(session, '晴天', 0);
  // (past midnight: yesterday's membership has ended; the next song asks for today's before its address)
  clock += 2 * 3600_000;
  assert.equal(src.epoch(), '2026-12-06');
  fake.st.grant = true;
  await assert.rejects(src.lease(session, 'AAAA', 'lossless', 269), { code: 'locked' });
  assert.deepEqual(
    fake.st.claims.map((c) => c.q.receive_day),
    ['2026-12-06'],
  );
  // (asked once that day: another song does not ask again)
  await assert.rejects(src.lease(session, 'AAAA', 'lossless', 269), { code: 'locked' });
  assert.equal(fake.st.claims.length, 1);
});

test('KuGou: the members route with the membership credential, the collection page, the old mobile route', async () => {
  const fake = fakeKugou({
    url: {},
    priv: {
      status: 1,
      data: [
        {
          priv_status: 1,
          url: ['https://kg.test/128.mp3', 'https://kg.test/320.mp3', 'https://kg.test/sq.kgm', ''],
        },
      ],
    },
  });
  const src = kugouOf(fake);
  const session = {
    device: src.newDevice(),
    cookies: { token: 'TOKEN', userid: '4242', vip_token: 'VT', vip_type: '6' },
  };
  await src.search(session, '晴天', 0);
  // (lossless asked: KuGou's own encrypted file passed over, the 320 taken)
  const lease = await src.lease(session, 'AAAA', 'lossless', 269);
  assert.deepEqual([lease.url, lease.tier], ['https://kg.test/320.mp3', 'exhigh']);
  const priv = fake.st.privAsked;
  assert.deepEqual([priv.tracker_param.viptoken, priv.resource.hash, priv.userid], ['VT', 'aaaa', '4242']);
  assert.equal(
    priv.tracker_param.key,
    md5('aaaa' + '185672dd44712f60bb1736df5a377e82' + 3116 + session.device.mid + '4242'),
  );
  // (the credential not taken: the tracker down the tiers, then the collection page's context, then the old route)
  fake.st.priv = { status: 1, data: [{ priv_status: 0, url: ['https://kg.test/p.mp3'] }] };
  fake.st.legacy = { url: 'https://kg.test/legacy.mp3', timeLength: 269 };
  const old = await src.lease(session, 'AAAA', 'lossless', 269);
  assert.deepEqual([old.url, old.tier], ['https://kg.test/legacy.mp3', 'standard']);
  const pages = fake.seen.filter((x) => x.path === '/v5/url').map((x) => x.q.ppage_id);
  assert.equal(pages.at(-1), '356753938');
  fake.st.legacy = { url: 'https://kg.test/part.mp3', timeLength: 60 };
  await assert.rejects(src.lease(session, 'AAAA', 'lossless', 269), { code: 'preview' });
});

test('KuGou: an account without a membership takes the day of listening membership, once a day', async () => {
  const expired = () => ({ is_vip: 0, busi_vip: [{ is_vip: 1, vip_end_time: '2020-01-01 00:00:00' }] });
  const fake = fakeKugou({ vip: expired });
  let clock = Date.UTC(2026, 11, 4, 17, 0); // 01:00 on the 5th in China
  const src = kugouOf(fake, { now: () => clock });
  const session = { device: src.newDevice(), cookies: { token: 'TOKEN', userid: '4242' } };
  assert.equal((await src.account(session)).member, true);
  assert.equal(fake.st.claims.length, 1);
  const claim = fake.st.claims[0];
  assert.deepEqual([claim.q.source_id, claim.q.receive_day], ['90139', '2026-12-05']);
  assert.equal(claim.type, 'application/x-www-form-urlencoded');
  assert.equal(claim.body, undefined);
  assert.equal(
    claim.q.signature,
    signAndroid(Object.fromEntries(Object.entries(claim.q).filter(([k]) => k !== 'signature'))),
  );

  // (refused: the account stays without one, its members-only songs dimmed; asked again only the next day)
  fake.st.vip = expired;
  fake.st.grant = false;
  const other = { device: src.newDevice(), cookies: { token: 'T2', userid: '5555' } };
  assert.equal((await src.account(other)).member, false);
  assert.equal((await src.account(other)).member, false);
  assert.equal(fake.st.claims.length, 2);
  const r = await src.search(other, '晴天', 0);
  assert.deepEqual(
    r.songs.map((s) => [s.title, s.artist, s.state]),
    [
      ['晴天', '周杰伦', 'ok'],
      ['稻香', '周杰伦', 'locked'],
    ],
  );
  clock += 24 * 3600_000;
  await src.account(other);
  assert.equal(fake.st.claims.length, 3);
  // (the member account sees the same song lit)
  assert.equal((await src.search(session, '晴天', 0)).songs[1].state, 'ok');
});

test('KuGou: search, playlists, paging, addresses down the tiers, previews, verification, lyrics', async () => {
  const fake = fakeKugou();
  const src = kugouOf(fake);
  const session = { device: src.newDevice(), cookies: { token: 'TOKEN', userid: '4242' } };
  const r = await src.search(session, '晴天', 0);
  assert.equal(r.more, true);
  const s = r.songs[0];
  assert.deepEqual(
    [s.id, s.title, s.artist, s.album, s.duration, s.cover, s.albumId, s.albumAudioId],
    [
      'AAAA',
      '晴天',
      '周杰伦',
      '叶惠美',
      269,
      'https://imge.kugou.com/stdmusic/800/20200101/x.jpg',
      '960399',
      '32218352',
    ],
  );
  assert.deepEqual(s.hashes, { standard: 'AAAA', exhigh: 'BBBB', lossless: 'CCCC', hires: '' });

  const lists = await src.playlists(session, '4242');
  assert.deepEqual(
    lists.map((l) => [l.id, l.name, l.liked, l.mine]),
    [
      ['collection_3_4242_2_0', '我喜欢', true, true],
      ['collection_3_4242_1_0', '默认收藏', false, true],
      ['collection_3_99_7_0', '别人的歌单', false, false],
    ],
  );
  const ids = await src.playlistIds(session, 'collection_3_4242_2_0');
  assert.equal(ids.length, 120);
  const [first, second] = await src.details(session, ids.slice(0, 2));
  assert.deepEqual([first.title, first.artist, first.duration], ['歌0', '某人', 180]);
  assert.deepEqual([second.title, second.artist], ['歌1', '某人']);

  // (lossless asked: the flac is refused for this account, with its album and by its hash alone; the 320 comes; the
  // key is the client's)
  const lease = await src.lease(session, 'AAAA', 'lossless', 269);
  assert.equal(lease.tier, 'exhigh');
  assert.equal(lease.url, 'https://kg.test/a.mp3');
  const asks = fake.seen.filter((x) => x.path === '/v5/url');
  assert.deepEqual(
    asks.map((a) => [a.q.quality, a.q.hash, a.q.album_id]),
    [
      ['flac', 'cccc', '960399'],
      ['flac', 'cccc', '0'],
      ['320', 'bbbb', '960399'],
    ],
  );
  assert.equal(asks[2].q.key, md5('bbbb' + '185672dd44712f60bb1736df5a377e82' + 3116 + session.device.mid + '4242'));
  assert.deepEqual([asks[2].q.page_id, asks[2].q.pid], ['967177915', '411']);
  assert.equal(asks[2].q.IsFreePart, '0');
  assert.equal(asks[2].init.headers['x-router'], 'trackercdn.kugou.com');

  fake.st.url[320] = { status: 1, url: ['https://kg.test/part.mp3'], timeLength: 60 };
  await assert.rejects(src.lease(session, 'AAAA', 'exhigh', 269), { code: 'preview' });
  fake.st.url = {};
  await assert.rejects(src.lease(session, 'AAAA', 'lossless', 269), { code: 'locked' });
  fake.st.verify = true;
  await assert.rejects(src.lease(session, 'AAAA', 'lossless', 269), { code: 'verify' });
  fake.st.verify = false;

  const lyr = await src.lyrics(session, 'AAAA');
  assert.match(lyr.krc, /^\[language:/);
  assert.match(lyr.krc, /<0,1000,0>Hello/);
  assert.match(lyr.translation, /你好世界/);
  const search = fake.seen.find((x) => x.path === '/search');
  assert.equal(search.q.hash, 'AAAA');
  assert.equal(search.q.duration, '269000');
});
