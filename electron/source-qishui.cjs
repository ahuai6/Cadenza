// Qishui (汽水音乐) as a source, through the car interface Qishui's in-car client uses: QR sign-in with the listener's
// own Douyin account (the code Douyin's authorisation shows, scanned with Douyin), search, their playlists and liked
// songs, the plain (unencrypted) audio of a song, and its word-timed lyrics. The requests, the ticket-guard and the
// rules for which audio may be played are the ones of the open-source qishui-music-api 0.2.2 (GSQZ, MIT), which
// Folia's Qishui module uses, written again for this adapter.
//
// What the listener decided (2026-12-04, docs/records/ONLINE.md section 10): this interface speaks as a car maker's
// in-car client (its Douyin client key and app signature), a step further from the platform's terms than the other
// sources, and the risk is theirs to take. What stays: only audio the platform hands out unencrypted is played (the car
// interface gives the standard tier so; the better tiers come encrypted and are never decrypted here), a preview is
// never played as the song, and the ticket-guard key is made fresh for each sign-in, never taken from a client.
//
// The adapter knows nothing of the library, the cache or the window: it turns a session (the account's ticket and its
// guard key) and a question into plain records, and every failure into a SourceError the interface can name.
const crypto = require('node:crypto');
const { SourceError, send } = require('./source-common.cjs');

const HOSTS = {
  douyin: 'https://open.douyin.com',
  client: 'https://open-client.douyin.com',
  qishui: 'https://open.qishui.com',
};
const PREFIX = '/api/luna/v1/platform';
const UA = 'LunaOpenSDK/1.0.10';
const CLIENT_KEY = 'aw4bbxfujo741d09';
// what the car client says it is (upstream src/protocol.cjs QISHUI_COMMON)
const COMMON = {
  aid: '765213',
  app_id: '765213',
  app_name: 'byte_autoservice_lite',
  version_code: '100010',
  version_name: '1.0.10',
  channel: 'bydSong',
  sdk_aid: '753999',
  caller_name: 'luna_open_sdk',
  sdk_version_code: '100000100',
  sdk_version_name: '0.0.1',
  sdk_channel: 'Test',
  vehicle_type: 'BYD',
  device_brand: 'BYD',
  device_type: 'BYD',
  device_platform: 'android',
  resolution: '1920x1080',
  os_version: '13',
  ac: 'wifi',
};
// the authorisation the code asks the account for (upstream src/auth.cjs qrParams)
const QR_PARAMS = {
  aid: '1128',
  client_key: CLIENT_KEY,
  scope:
    'user_info,luna.openapi.platform.interaction,luna.openapi.platform.me_tab,luna.commerce.openapi_platform.vip_info',
  state: '',
  next: '',
  jump_type: 'native',
  optional_scope_check: '',
  optional_scope_uncheck: '',
  customize_params: '{"source":"pc_auth","not_skip_confirm":"true"}',
  source_from: 'native',
  device_platform: 'android',
  app_identity: crypto.createHash('md5').update('com.luna.music.car').digest('hex'),
  signature: 'cf9024ea72d9c71813238b13ea107a3d',
};
/** the platform's answers that the account's credential is no longer taken; the public token's own expiry */
const SIGNED_OUT = new Set([28001003, 28001007, 28001008, 10007]);
const TOKEN_EXPIRED = 28001008;
/** the hosts audio may come from (upstream src/client.cjs) */
const MEDIA_HOSTS = [
  '365yg.com',
  'douyinvod.com',
  'douyinscdn.com',
  'bytefcdn.com',
  'bytecdn.cn',
  'byteicdn.com',
  'ibytedtos.com',
  'pstatp.com',
  'snssdk.com',
  'bytedance.com',
  'bytetos.com',
  'volcvideo.com',
  'volccdn.com',
  'volces.com',
  'volcengineapi.com',
  'douyin.com',
  'qishui.com',
  'zijieapi.com',
  'zjcdn.com',
];
const SEARCH_PAGE = 30;
const LIST_PAGE = 100;
const LIST_MAX = 10000;
const KNOWN_MAX = 5000;
/** a ticket this close to its end is renewed first */
const RENEW_MS = 3600000;

/**
 * JSON whose long numbers stay as written (4.0.0-alpha.33): Qishui's ids are 64-bit, which a JavaScript number cannot
 * hold — read as numbers, every id came out rounded, and every song was asked for by an id it does not have. A number
 * of 16 digits or more is taken as its text.
 */
function parseExact(text) {
  return JSON.parse(text.replace(/([:,[]\s*)(-?\d{16,})(?=\s*[,\]}])/g, '$1"$2"'));
}
/** a device id the car client makes up once (19 digits) */
const newDeviceId = () =>
  ((crypto.randomBytes(8).readBigUInt64BE() % 9000000000000000000n) + 1000000000000000000n).toString();

function der(tag, ...values) {
  const value = Buffer.concat(values);
  const length =
    value.length < 128
      ? Buffer.from([value.length])
      : value.length < 256
        ? Buffer.from([0x81, value.length])
        : Buffer.from([0x82, value.length >> 8, value.length & 255]);
  return Buffer.concat([Buffer.from([tag]), length, value]);
}
/** A fresh P-256 key and a certificate request for it, made for this sign-in (upstream createQishuiGuard). */
function newGuard() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const subject = der(
    0x30,
    ...[
      [3, 'bd-ticket-guard'],
      [11, ''],
      [10, ''],
    ].map(([id, value]) =>
      der(0x31, der(0x30, der(6, Buffer.from([0x55, 4, Number(id)])), der(12, Buffer.from(String(value))))),
    ),
  );
  const info = der(
    0x30,
    der(2, Buffer.from([0])),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa0),
  );
  const algorithm = der(0x30, der(6, Buffer.from('2a8648ce3d040302', 'hex')));
  const request = der(0x30, info, algorithm, der(3, Buffer.from([0]), crypto.sign('sha256', info, privateKey)));
  const pem = `-----BEGIN CERTIFICATE REQUEST-----\n${request
    .toString('base64')
    .match(/.{1,64}/g)
    .join('\n')}\n-----END CERTIFICATE REQUEST-----\n`;
  return {
    guardKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    csr: Buffer.from(pem).toString('base64'),
  };
}
/** the headers an account request carries: the ticket, the guard's certificate, and this request signed with its key */
function guardHeaders(c, path, now) {
  const timestamp = Math.floor(now() / 1000);
  const content = `ticket=${c.ticket}&path=${PREFIX}${path}&timestamp=${timestamp}`;
  return {
    'access-token': c.ticket,
    'bd-ticket-guard-version': '1',
    'bd-ticket-guard-client-cert': c.guardCert,
    'bd-ticket-guard-client-data': Buffer.from(
      JSON.stringify({
        ts_sign: c.guardTsSign,
        req_content: 'ticket,path,timestamp',
        req_sign: crypto.sign('sha256', Buffer.from(content), crypto.createPrivateKey(c.guardKey)).toString('base64'),
        timestamp,
      }),
    ).toString('base64'),
  };
}
/** when a credential ends: an absolute time in seconds or milliseconds, or a length in seconds (six hours if none) */
function expiryOf(raw, now) {
  const v = Number(raw || 0);
  return v > 1e12 ? v : v > 1e9 ? v * 1000 : v > 0 ? now() + v * 1000 : now() + 6 * RENEW_MS;
}
/** a picture's address (upstream's image rule, Folia's qishuiImage) */
function image(raw) {
  if (typeof raw === 'string') return raw.startsWith('https://') ? raw : '';
  const urls = Array.isArray(raw?.urls) ? raw.urls : [];
  const url = urls.find((u) => typeof u === 'string' && u.startsWith('https://')) || '';
  if (!url) return '';
  return raw.uri && url.endsWith('/')
    ? `${url}${raw.uri}${raw.template_prefix ? `~${raw.template_prefix}-image.image` : ''}`
    : url;
}
/** an audio address from one of the platform's media hosts, https only */
function mediaUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return '';
    return MEDIA_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h)) ? url.href : '';
  } catch {
    return '';
  }
}
/** an audio item the platform sent encrypted (never played: upstream src/playback.cjs `encrypted`) */
const encrypted = (item) =>
  Boolean(item.encrypt_info?.encrypt || item.encrypt_info?.spade_a || item.PlayAuth || Number(item.Encrypt || 0));
/** KRC lines (`[start,length]<offset,length,0>word`) as LRC lines: for a translation that comes word-timed */
function krcToLrc(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(raw.trim());
    if (!m) {
      if (/^\[\d{1,3}:\d{1,2}/.test(raw.trim())) out.push(raw.trim());
      continue;
    }
    const at = Number(m[1]);
    const line = m[3].replace(/<\d+,\d+(?:,\d+)?>/g, '');
    const min = Math.floor(at / 60000);
    if (line.trim())
      out.push(`[${String(min).padStart(2, '0')}:${((at % 60000) / 1000).toFixed(2).padStart(5, '0')}]${line}`);
  }
  return out.join('\n');
}

function createQishui({ fetch, hosts: given = {}, now = Date.now } = {}) {
  const hosts = { ...HOSTS, ...given };
  const known = new Map();
  const remember = (s) => {
    known.delete(s.id);
    known.set(s.id, s);
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value);
    return s;
  };
  /** the codes waiting to be confirmed, by key: Douyin's token for asking about it */
  const pending = new Map();
  /** the public client token (for reads that need no account), shared while it lasts */
  let token = null;

  const query = (path, extras, deviceId) => {
    const values = new URLSearchParams({
      ...COMMON,
      device_id: deviceId,
      did: deviceId,
      iid: deviceId,
      vehicle_id: `qishui-${deviceId}`,
      _timestamp: String(Math.floor(now() / 1000)),
      _nonce: String(crypto.randomInt(65536)),
    });
    for (const [k, v] of Object.entries(extras || {})) values.set(k, String(v));
    return `${path}?${values}`;
  };
  /** One request; the answer's JSON, or the platform's refusal as a SourceError (with its code as `qishui`). */
  async function http(url, { body, headers = {}, form = false } = {}, signal) {
    const response = await send(
      fetch,
      url,
      {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'user-agent': UA,
          ...(body === undefined
            ? {}
            : { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: form ? new URLSearchParams(body).toString() : JSON.stringify(body) }),
      },
      signal,
    );
    if (response.status === 429) throw new SourceError('cooldown');
    if (response.status === 401 || response.status === 403) throw new SourceError('service', 'http ' + response.status);
    if (!response.ok) throw new SourceError('network', 'http ' + response.status);
    let data;
    try {
      data = parseExact(await response.text());
    } catch {
      throw new SourceError(signal?.aborted ? 'canceled' : 'service', 'body ' + response.status);
    }
    const code = Number(data?.err_no ?? data?.data?.error_code ?? 0);
    if (code)
      throw Object.assign(new SourceError(SIGNED_OUT.has(code) ? 'signed-out' : 'service', 'code ' + code), {
        qishui: code,
      });
    return { data, headers: response.headers };
  }
  async function clientToken(deviceId, signal) {
    token ||= http(
      query(`${hosts.qishui}${PREFIX}/client/token/get/`, { trigger_type: 'cold_start' }, deviceId),
      {},
      signal,
    ).then(({ data }) => {
      if (typeof data.client_token !== 'string' || !data.client_token) throw new SourceError('service', 'no token');
      return data.client_token;
    });
    try {
      return await token;
    } catch (error) {
      token = null;
      throw error;
    }
  }
  /**
   * One request of the car interface. `account`: asked as the account (the guard signs it), else with the public client
   * token, which is fetched again once should it have expired.
   */
  async function platform(session, path, body, signal, account = false) {
    const c = session.cookies || {};
    const ask = (headers) =>
      http(
        query(`${hosts.douyin}${PREFIX}${path}`, {}, session.device.id),
        { body: { ...body, common_params: c.userId ? { user_id: c.userId } : {} }, headers },
        signal,
      ).then(({ data }) => {
        if (!data.data || typeof data.data !== 'object') throw new SourceError('service', 'no data');
        return data.data;
      });
    if (account) {
      if (!c.ticket) throw new SourceError('signed-out');
      return ask(guardHeaders(c, path, now));
    }
    try {
      return await ask({ 'access-token': await clientToken(session.device.id, signal) });
    } catch (error) {
      // (the public token's own expiry is not the account's: a new token, asked once more)
      if (error?.qishui !== TOKEN_EXPIRED) throw error;
      token = null;
      return ask({ 'access-token': await clientToken(session.device.id, signal) });
    }
  }
  /** a ticket for an access code: the guard's certificate request sent with it, its answer read from a header */
  async function ticket(access, guard, signal) {
    if (!access?.access_code) throw new SourceError('service', 'no access code');
    const openId = String(access.open_id || access.open_uid || '');
    const { headers } = await http(
      `${hosts.client}/passport/open/get_access_ticket/?${new URLSearchParams({ aid: '1128', client_key: CLIENT_KEY, device_platform: 'android' })}`,
      {
        body: { access_code: access.access_code, open_id: openId },
        form: true,
        headers: {
          'bd-ticket-guard-version': '1',
          ...(guard.csr
            ? { 'bd-ticket-guard-client-csr': guard.csr }
            : { 'bd-ticket-guard-client-cert': guard.guardCert }),
        },
      },
      signal,
    );
    let answer;
    try {
      answer = JSON.parse(Buffer.from(headers.get('bd-ticket-guard-server-data') || '', 'base64').toString('utf8'));
    } catch {
      throw new SourceError('service', 'guard answer');
    }
    for (const k of ['ticket', 'ts_sign', 'client_cert'])
      if (typeof answer?.[k] !== 'string' || !answer[k]) throw new SourceError('service', 'guard answer');
    return {
      ticket: answer.ticket,
      guardKey: guard.guardKey,
      guardTsSign: answer.ts_sign,
      guardCert: answer.client_cert.includes('-----BEGIN')
        ? Buffer.from(answer.client_cert).toString('base64')
        : answer.client_cert,
      accessCode: access.access_code,
      openId,
      expiresAt: expiryOf(access.expires_time, now),
    };
  }
  async function me(session, credential, signal) {
    const data = await platform({ ...session, cookies: credential }, '/me/info/', {}, signal, true);
    const user = data.my_info;
    if (!user?.id) throw new SourceError('service', 'no account');
    return user;
  }

  /** a song record from a track the platform gave (search, a playlist, a look-up) */
  function song(raw) {
    const t = raw?.track_entity || raw?.entity?.media?.track_entity || raw?.entity?.track || raw?.track || raw || {};
    const base = t.base_info || {};
    const id = String(base.id || t.id || '');
    if (!/^\d+$/.test(id)) return null;
    const related = t.related_info || {};
    const artists = Array.isArray(related.artist_links)
      ? related.artist_links
      : Array.isArray(base.song_maker_team?.composers)
        ? base.song_maker_team.composers
        : [];
    return remember({
      id,
      title: String(base.name || ''),
      artist: artists
        .map((a) => String(a?.name || ''))
        .filter(Boolean)
        .join(' / '),
      album: String(related.album_link?.name || ''),
      cover: image(t.display_info?.cover_url),
      duration: Math.max(0, Number(base.duration_ms) || 0) / 1000,
      // (whether this account may play it is the audio's answer: the platform's fee marks do not tell it)
      state: 'ok',
    });
  }
  async function track(session, id, signal) {
    const data = await platform(
      session,
      '/media/mget/',
      { media_list: [{ id, type: 'track' }], card_context: {} },
      signal,
    );
    const list = Array.isArray(data.media_list) ? data.media_list : [];
    // (by either id the item carries; one item for the one asked is that one)
    const media =
      list.find((m) => String(m.media_id ?? '') === id || String(m.track_entity?.base_info?.id ?? '') === id) ||
      (list.length === 1 ? list[0] : null);
    if (!media?.track_entity) {
      console.warn('[qishui] track not given', { items: list.length, keys: Object.keys(data || {}).slice(0, 12) });
      throw new SourceError('gone');
    }
    return media.track_entity;
  }

  return {
    id: 'qishui',
    caps: { signIn: 'qr', search: true, playlists: true, lyrics: true, tiers: ['standard'] },
    newDevice: () => ({ id: newDeviceId() }),
    restorable: (session) =>
      /^\d{19}$/.test(String(session?.device?.id || '')) &&
      ['ticket', 'guardKey', 'guardCert', 'guardTsSign', 'userId'].every((k) => !!session?.cookies?.[k]),
    thumb: (url) => url || '',
    cover: (url) => url || '',

    /** Start a QR sign-in: Douyin's code as a picture, and a key of ours to ask about it by. */
    async qrStart(session, signal) {
      const { data } = await http(`${hosts.douyin}/oauth/get_qrcode/?${new URLSearchParams(QR_PARAMS)}`, {}, signal);
      const d = data?.data;
      if (!d?.token || !d.qrcode) throw new SourceError('service', 'no code');
      const key = crypto.randomBytes(16).toString('hex');
      pending.set(key, d.token);
      while (pending.size > 5) pending.delete(pending.keys().next().value);
      return { key, image: `data:image/png;base64,${d.qrcode}` };
    },
    async qrPoll(session, key, signal) {
      const qrToken = pending.get(key);
      if (!qrToken) return { state: 'expired' };
      const { data } = await http(
        `${hosts.douyin}/oauth/check_qrcode/?${new URLSearchParams({ ...QR_PARAMS, token: qrToken, timestamp: String(now()) })}`,
        {},
        signal,
      );
      const status = data?.data?.status;
      if (status === 'new') return { state: 'waiting' };
      if (status === 'scanned') return { state: 'scanned' };
      if (status === 'expired' || status === 'refused') {
        pending.delete(key);
        return { state: 'expired' };
      }
      if (status !== 'confirmed') throw new SourceError('service', 'qr ' + status);
      pending.delete(key);
      const code = data.data.code || data.data.auth_code;
      if (!code) throw new SourceError('service', 'no code');
      const access = await http(
        query(`${hosts.qishui}${PREFIX}/access/code/get/`, { auth_code: code }, session.device.id),
        {},
        signal,
      );
      const credential = await ticket(access.data.data || access.data, newGuard(), signal);
      const user = await me(session, credential, signal);
      return {
        state: 'done',
        cookies: {
          ...credential,
          userId: String(user.id),
          nickname: String(user.nickname || ''),
          avatar: image(user.medium_avatar_url || user.avatar_url || user.thumb_avatar_url),
          vip: user.is_vip === true,
        },
      };
    },
    /** Who is signed in and whether they have a membership; a ticket near its end is renewed first (the session
     *  keeps the new one). */
    async account(session, signal) {
      const c = session.cookies;
      if (Number(c.expiresAt) < now() + RENEW_MS) {
        const refreshed = await http(
          query(`${hosts.qishui}${PREFIX}/access/code/refresh/`, { access_code: c.accessCode }, session.device.id),
          {},
          signal,
        );
        const access = refreshed.data.data || refreshed.data;
        const renewed = await ticket(
          { ...access, open_id: access.open_id || access.open_uid || c.openId },
          { guardKey: c.guardKey, guardCert: c.guardCert },
          signal,
        );
        Object.assign(c, renewed);
      }
      const user = await me(session, c, signal);
      // (a different account behind the same credential: not this sign-in any more)
      if (String(user.id) !== String(c.userId)) throw new SourceError('signed-out');
      return {
        id: String(user.id),
        name: String(user.nickname || c.nickname || user.id),
        avatar: image(user.medium_avatar_url || user.avatar_url || user.thumb_avatar_url) || c.avatar || '',
        member: typeof user.is_vip === 'boolean' ? user.is_vip : null,
      };
    },
    async signOut() {},

    async search(session, q, page, signal) {
      const searchId = crypto.randomUUID();
      const data = await platform(
        session,
        '/search/',
        {
          q,
          cursor: String(page * SEARCH_PAGE),
          search_id: searchId,
          from_search_id: searchId,
          search_method: 'input',
          search_type: 'track',
          search_scene: 'normal',
          scene_name: 'search',
          ab_param: '',
          last_viewed_media: {},
        },
        signal,
      );
      const groups = Array.isArray(data.result_groups) ? data.result_groups : [];
      const group = groups.find((g) => g.id === 'tracks') || groups[0];
      const found = (Array.isArray(group?.data) ? group.data : []).map((v) => v.entity?.track).filter(Boolean);
      const songs = found.map(song).filter(Boolean);
      return { songs, more: songs.length > 0 && group?.has_more === true };
    },
    /** The account's playlists: its liked songs first (a playlist of type 1), the ones it made, the ones it saved. */
    async playlists(session, uid, signal) {
      const lists = [];
      for (const [path, field, mine] of [
        ['/me/playlist/', 'playlists', true],
        ['/me/collection/mixed/', 'mixed_collections', false],
      ]) {
        let cursor = '';
        const seen = new Set();
        for (let page = 0; page < 50; page++) {
          seen.add(cursor);
          const data = await platform(
            session,
            path,
            { count: LIST_PAGE, cursor, item_types: ['playlist'] },
            signal,
            true,
          );
          const rows = data[field] ?? (mine ? data.playlist_list : undefined);
          for (const row of Array.isArray(rows) ? rows : []) {
            const p = row.playlist || row;
            const base = p.base_info || {};
            if (!base.id) continue;
            const liked = mine && Number(base.type) === 1;
            lists.push({
              // (a list is read with its owner: both go in its id)
              id: `${base.id}:${base.owner_id || p.relation_info?.owner?.id || ''}`,
              name: String(base.title || base.name || (liked ? '我喜欢' : '')),
              cover: image(p.display_info?.url_cover),
              count: Number(p.resource_cnt?.track_cnt) || 0,
              mine,
              liked,
            });
          }
          const next = String(data.next_cursor ?? '');
          if (!data.has_more || !next || seen.has(next)) break;
          cursor = next;
        }
      }
      const unique = [...new Map(lists.map((l) => [l.id, l])).values()];
      return unique.sort((a, b) => Number(b.liked) - Number(a.liked));
    },
    /** A playlist's song ids, in its order (its pages are walked by the platform's cursor, not by row numbers). */
    async playlistIds(session, id, signal) {
      const [list, owner = ''] = String(id).split(':');
      if (!/^\d+$/.test(list)) throw new SourceError('gone');
      const ids = [];
      let cursor = '0';
      const seen = new Set();
      while (ids.length < LIST_MAX) {
        seen.add(cursor);
        const data = await platform(
          session,
          '/playlist/detail/',
          { playlist_id: list, owner_id: owner, count: LIST_PAGE, cursor, type: null },
          signal,
        );
        for (const m of Array.isArray(data.media_entities) ? data.media_entities : []) {
          const s = song(m);
          if (s) ids.push(s.id);
        }
        const next = String(data.next_cursor ?? '');
        if (data.has_more !== true || !next || seen.has(next)) break;
        cursor = next;
      }
      return ids;
    },
    async details(session, ids) {
      return ids.map((id) => known.get(id)).filter(Boolean);
    },

    /**
     * The address of a song's whole, unencrypted audio. The car interface gives the standard tier unencrypted and the
     * better ones encrypted, which are not played; a song it gives only a preview of (or only encrypted) is one this
     * account may not play here.
     */
    async lease(session, id, tier, expected, signal) {
      if (!/^\d{1,30}$/.test(String(id))) throw new SourceError('gone');
      const t = await track(session, String(id), signal);
      const info = t.player_info?.full?.video_model_info;
      if (!info) {
        // (what the track came with, for the log: its parts' names only, never an address)
        console.warn('[qishui] no whole audio', {
          parts: Object.keys(t || {}).slice(0, 12),
          player: Object.keys(t.player_info || {}),
        });
        throw new SourceError(t.player_info?.preview ? 'locked' : 'gone');
      }
      const candidates = [];
      if (info.video_model) {
        let model;
        try {
          model = typeof info.video_model === 'string' ? JSON.parse(info.video_model) : info.video_model;
        } catch {
          throw new SourceError('service', 'player model');
        }
        for (const item of model.video_list || []) {
          const url = !encrypted(item) && item.main_url ? mediaUrl(item.main_url) : '';
          if (url)
            candidates.push({ url, bitrate: Number(item.video_meta?.bitrate || 0), ext: item.video_meta?.vtype });
        }
      }
      if (!candidates.length && info.url_player_info) {
        const playInfo = mediaUrl(info.url_player_info);
        if (playInfo) {
          const { data } = await http(playInfo, {}, signal);
          const list = data.Result?.Data?.PlayInfoList || data.data?.PlayInfoList || data.PlayInfoList || [];
          for (const item of list) {
            const url = !encrypted(item) && item.MainPlayUrl ? mediaUrl(item.MainPlayUrl) : '';
            if (url) candidates.push({ url, bitrate: Number(item.Bitrate || 0), ext: item.FileType || item.Format });
          }
        }
      }
      // (the whole song only encrypted: not played here)
      if (!candidates.length) throw new SourceError('locked');
      const best = candidates.sort((a, b) => b.bitrate - a.bitrate)[0];
      const path = new URL(best.url).pathname.toLowerCase();
      const format = /\.mp3$/.test(path) || /mp3/i.test(String(best.ext || '')) ? 'mp3' : 'm4a';
      return { url: best.url, tier: 'standard', format, size: 0, md5: '', length: expected || 0 };
    },
    /** The platform's lyrics of a song: word-timed KRC or LRC, and its translation. */
    async lyrics(session, id, signal) {
      const t = await track(session, String(id), signal);
      const info = t.display_info?.lyric_info || {};
      const entity = info.lyric_entity || {};
      const content = typeof entity.content === 'string' ? entity.content.replace(/\u0000/g, '') : '';
      const langs = info.lang_translations || {};
      const tr = langs['zh-CN'] || langs['ZH-HANS-CN'] || Object.values(langs)[0] || {};
      const translation = typeof tr.content === 'string' ? (tr.type === 'krc' ? krcToLrc(tr.content) : tr.content) : '';
      const krc = entity.type === 'krc' ? content : '';
      return {
        lrc: krc ? '' : content,
        yrc: '',
        krc,
        translation,
        transliteration: '',
      };
    },
  };
}

module.exports = { createQishui, newGuard, guardHeaders, krcToLrc };
