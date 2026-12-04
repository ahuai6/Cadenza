// Qishui as an online source (electron/source-qishui.cjs) against a stand-in service answered in-process: Douyin's QR
// authorisation through the access code to a ticket (the guard's certificate request sent, its answer read from the
// header), account requests signed with the guard's key, the public client token (asked again once when it expires),
// search, playlists (the liked one first, read with their owner), paging by cursor, only unencrypted audio from the
// platform's own hosts (encrypted, foreign and preview-only answers refused), a ticket renewed near its end, and the
// word-timed lyrics with their translation. No real service is reached.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createQishui, krcToLrc } = require('../electron/source-qishui.cjs');

const QS = 'http://qishui.test';
const hosts = { douyin: QS, client: QS, qishui: QS };
const json = (body, headers = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } });

function fakeQishui(over = {}) {
  const seen = [];
  const st = {
    qr: ['new', 'scanned', 'confirmed'],
    tokens: 0,
    expireToken: false,
    tickets: 0,
    model: {
      video_list: [
        {
          main_url: 'https://v3-dy-o.zjcdn.com/enc.mp4',
          encrypt_info: { encrypt: true },
          video_meta: { bitrate: 320000 },
        },
        { main_url: 'https://evil.example.com/a.m4a', video_meta: { bitrate: 200000 } },
        { main_url: 'https://v3-dy-o.zjcdn.com/plain.m4a', video_meta: { bitrate: 128000 } },
      ],
    },
    ...over,
  };
  const track = (i) => ({
    base_info: { id: String(7000000000000000000n + BigInt(i)), name: '歌' + i, duration_ms: 200000 },
    related_info: { artist_links: [{ id: '1', name: '歌手甲' }], album_link: { id: '9', name: '专辑' } },
    display_info: { cover_url: { urls: ['https://p3-luna.douyinpic.com/img/'], uri: 'cover' + i } },
  });
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body =
      init.body && !String(init.headers?.['content-type']).includes('form') ? JSON.parse(init.body) : init.body;
    seen.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), headers: init.headers || {}, body });
    // (as the platform may write them: 64-bit ids as bare numbers — 4.0.0-alpha.33)
    const ok = (data) =>
      st.numericIds
        ? new Response(JSON.stringify({ data }).replace(/"(\d{19})"/g, '$1'), {
            headers: { 'content-type': 'application/json' },
          })
        : json({ data });
    switch (u.pathname) {
      case '/oauth/get_qrcode/':
        return json({ data: { token: 'QRT', qrcode: Buffer.from('png').toString('base64') } });
      case '/oauth/check_qrcode/': {
        const status = st.qr.shift() ?? 'confirmed';
        return json({ data: { status, ...(status === 'confirmed' ? { code: 'AUTHCODE' } : {}) } });
      }
      case '/api/luna/v1/platform/access/code/get/':
      case '/api/luna/v1/platform/access/code/refresh/':
        return json({ data: { access_code: 'AC' + ++st.tickets, open_id: 'OPEN', expires_time: st.expires ?? 86400 } });
      case '/passport/open/get_access_ticket/': {
        st.csr = init.headers['bd-ticket-guard-client-csr'];
        const server = {
          ticket: 'TICKET' + st.tickets,
          ts_sign: 'TS',
          client_cert: '-----BEGIN CERTIFICATE-----\nX\n',
        };
        return json({}, { 'bd-ticket-guard-server-data': Buffer.from(JSON.stringify(server)).toString('base64') });
      }
      case '/api/luna/v1/platform/client/token/get/':
        st.tokens++;
        return json({ client_token: 'CT' + st.tokens });
      case '/api/luna/v1/platform/me/info/':
        return ok({
          my_info: { id: 'U1', nickname: '汽水听众', is_vip: false, avatar_url: 'https://p3.douyinpic.com/a.jpg' },
        });
    }
    // (a public read with an expired client token: the platform's own code for it)
    if (st.expireToken && init.headers['access-token'] === 'CT1') return json({ err_no: 28001008 });
    switch (u.pathname) {
      case '/api/luna/v1/platform/search/':
        return ok({
          result_groups: [{ id: 'tracks', has_more: true, data: [0, 1].map((i) => ({ entity: { track: track(i) } })) }],
        });
      case '/api/luna/v1/platform/me/playlist/':
        return ok({
          playlists: [
            {
              playlist: {
                base_info: { id: '11', title: '自建', type: 0, owner_id: 'U1' },
                resource_cnt: { track_cnt: 3 },
              },
            },
            { playlist: { base_info: { id: '10', title: '我喜欢的音乐', type: 1, owner_id: 'U1' } } },
          ],
          has_more: false,
        });
      case '/api/luna/v1/platform/me/collection/mixed/':
        return ok({
          mixed_collections: [{ playlist: { base_info: { id: '21', title: '收藏', owner_id: 'U9' } } }],
          has_more: false,
        });
      case '/api/luna/v1/platform/playlist/detail/': {
        const page = Number(body.cursor === '0' ? 0 : body.cursor.slice(1));
        const n = page === 0 ? 100 : 50;
        return ok({
          media_entities: Array.from({ length: n }, (_, i) => ({ track_entity: track(page * 100 + i) })),
          has_more: page === 0,
          next_cursor: 'c1',
        });
      }
      case '/api/luna/v1/platform/media/mget/': {
        const id = body.media_list[0].id;
        const t = { ...track(0), base_info: { ...track(0).base_info, id } };
        if (st.previewOnly) t.player_info = { preview: { video_model_info: { video_model: '{}' } } };
        else t.player_info = { full: { video_model_info: { video_model: JSON.stringify(st.model) } } };
        t.display_info.lyric_info = {
          lyric_entity: { type: 'krc', content: '[1000,800]<0,400,0>你<400,400,0>好\u0000' },
          lang_translations: { 'zh-CN': { type: 'krc', content: '[1000,800]<0,800,0>hello' } },
        };
        return ok({ media_list: [{ media_id: id, track_entity: t }] });
      }
    }
    throw new Error('unexpected ' + url);
  };
  return { fetch, seen, st };
}

test('Qishui: QR authorisation to a ticket, the guard signing account requests, the account', async () => {
  const fake = fakeQishui();
  const src = createQishui({ fetch: fake.fetch, hosts });
  const session = { device: src.newDevice(), cookies: {} };
  assert.match(session.device.id, /^\d{19}$/);
  const code = await src.qrStart(session);
  assert.match(code.key, /^[0-9a-f]{32}$/);
  assert.match(code.image, /^data:image\/png;base64,/);
  assert.deepEqual(await src.qrPoll(session, code.key), { state: 'waiting' });
  assert.deepEqual(await src.qrPoll(session, code.key), { state: 'scanned' });
  const done = await src.qrPoll(session, code.key);
  assert.equal(done.state, 'done');
  const c = done.cookies;
  assert.deepEqual([c.ticket, c.userId, c.nickname, c.vip, c.openId], ['TICKET1', 'U1', '汽水听众', false, 'OPEN']);
  // (a certificate request for a key made for this sign-in; the certificate kept as base64)
  assert.match(Buffer.from(fake.st.csr, 'base64').toString(), /BEGIN CERTIFICATE REQUEST/);
  assert.equal(Buffer.from(c.guardCert, 'base64').toString().startsWith('-----BEGIN CERTIFICATE'), true);
  assert.equal(crypto.createPrivateKey(c.guardKey).asymmetricKeyDetails.namedCurve, 'prime256v1');
  // (the account request: the ticket, and this path and time signed with the guard's key)
  const info = fake.seen.find((x) => x.path.endsWith('/me/info/'));
  assert.equal(info.headers['access-token'], 'TICKET1');
  const guard = JSON.parse(Buffer.from(info.headers['bd-ticket-guard-client-data'], 'base64').toString());
  const signed = `ticket=TICKET1&path=/api/luna/v1/platform/me/info/&timestamp=${guard.timestamp}`;
  assert.ok(
    crypto.verify(
      'sha256',
      Buffer.from(signed),
      crypto.createPublicKey(c.guardKey),
      Buffer.from(guard.req_sign, 'base64'),
    ),
  );
  assert.equal(info.q.channel, 'bydSong');
  assert.equal(info.q.device_id, session.device.id);
  session.cookies = c;
  assert.ok(src.restorable(session));
  assert.deepEqual(await src.account(session), {
    id: 'U1',
    name: '汽水听众',
    avatar: 'https://p3.douyinpic.com/a.jpg',
    member: false,
  });
  // (a ticket near its end is renewed through the access code first)
  session.cookies.expiresAt = Date.now() + 60000;
  await src.account(session);
  assert.equal(session.cookies.ticket, 'TICKET2');
  assert.ok(fake.seen.some((x) => x.path.endsWith('/access/code/refresh/') && x.q.access_code === 'AC1'));
});

test('Qishui: search, playlists, paging, unencrypted audio only, lyrics, the client token renewed', async () => {
  const fake = fakeQishui({ expireToken: true });
  const src = createQishui({ fetch: fake.fetch, hosts });
  const session = {
    device: src.newDevice(),
    cookies: {
      ticket: 'T',
      guardKey: crypto
        .generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
        .privateKey.export({ type: 'pkcs8', format: 'pem' }),
      guardCert: 'C',
      guardTsSign: 'S',
      userId: 'U1',
    },
  };
  const r = await src.search(session, '歌', 0);
  assert.equal(r.more, true);
  assert.deepEqual(
    r.songs.map((s) => [s.id, s.title, s.artist, s.album, s.duration]),
    [
      ['7000000000000000000', '歌0', '歌手甲', '专辑', 200],
      ['7000000000000000001', '歌1', '歌手甲', '专辑', 200],
    ],
  );
  assert.equal(r.songs[0].cover, 'https://p3-luna.douyinpic.com/img/cover0');
  // (the first client token had expired: a new one, the search asked once more)
  assert.equal(fake.st.tokens, 2);

  const lists = await src.playlists(session, 'U1');
  assert.deepEqual(
    lists.map((l) => [l.id, l.name, l.liked, l.mine]),
    [
      ['10:U1', '我喜欢的音乐', true, true],
      ['11:U1', '自建', false, true],
      ['21:U9', '收藏', false, false],
    ],
  );
  const ids = await src.playlistIds(session, '21:U9');
  assert.equal(ids.length, 150);
  const reads = fake.seen.filter((x) => x.path.endsWith('/playlist/detail/'));
  assert.deepEqual(
    reads.map((x) => [x.body.playlist_id, x.body.owner_id, x.body.cursor]),
    [
      ['21', 'U9', '0'],
      ['21', 'U9', 'c1'],
    ],
  );

  // (the encrypted file and the one on a foreign host are passed over; the plain one on the platform's host is given)
  const lease = await src.lease(session, ids[0], 'lossless', 200);
  assert.deepEqual([lease.url, lease.tier, lease.format], ['https://v3-dy-o.zjcdn.com/plain.m4a', 'standard', 'm4a']);
  fake.st.model = { video_list: [{ main_url: 'https://v3-dy-o.zjcdn.com/enc.mp4', encrypt_info: { encrypt: true } }] };
  await assert.rejects(src.lease(session, ids[0], 'standard', 200), { code: 'locked' });
  fake.st.previewOnly = true;
  await assert.rejects(src.lease(session, ids[0], 'standard', 200), { code: 'locked' });

  const lyr = await src.lyrics(session, ids[0]);
  assert.deepEqual(lyr, {
    lrc: '',
    yrc: '',
    krc: '[1000,800]<0,400,0>你<400,400,0>好',
    translation: '[00:01.00]hello',
    transliteration: '',
  });
  assert.equal(krcToLrc('[61000,500]<0,500,0>x'), '[01:01.00]x');
});

test('Qishui: 64-bit ids written as bare numbers are kept exact, and their songs play', async () => {
  const fake = fakeQishui({ numericIds: true });
  const src = createQishui({ fetch: fake.fetch, hosts });
  const session = {
    device: src.newDevice(),
    cookies: { ticket: 'T', guardKey: 'K', guardCert: 'C', guardTsSign: 'S', userId: 'U1' },
  };
  const r = await src.search(session, '歌', 0);
  assert.deepEqual(
    r.songs.map((s) => s.id),
    ['7000000000000000000', '7000000000000000001'],
  );
  const lease = await src.lease(session, r.songs[1].id, 'standard', 200);
  assert.equal(lease.url, 'https://v3-dy-o.zjcdn.com/plain.m4a');
  const asked = fake.seen.filter((x) => x.path.endsWith('/media/mget/')).at(-1);
  assert.equal(asked.body.media_list[0].id, '7000000000000000001');
});
