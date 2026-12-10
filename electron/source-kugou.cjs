// KuGou Music as a source: QR sign-in with the listener's own account (scanned with the KuGou app), search, their
// playlists and liked songs, the address of a song at the best tier their account may play (never a way around a
// membership: the full song is asked for, a preview part never), and the platform's word-timed lyrics. The requests and
// their signatures are the ones KuGou's own clients make (from the open-source KuGouMusicApi v1.6.0 by MakcRe, MIT,
// which Folia's KuGou module uses). Like Folia it speaks as KuGou's concept client (酷狗概念版), whose membership is the
// one the account earns itself; the day of listening membership that client hands out for today is taken for the
// account when it has none (as Folia does, 4.0.0-alpha.31). As Folia does (4.0.0-alpha.33), the device is registered
// with KuGou's risk service before anything is asked (the client's own registration, with the library's default
// description of a phone), and again when KuGou answers "this request needs verification"; the sign-in's membership
// credential is renewed and used for the members' address route; a song's address is asked down the same chain
// (members' route, each tier with and without its album, the collection page's context, the old mobile route). A
// KuGou that still asks to verify is answered by the listener: KuGou's own verification (Tencent's slider or a text
// message) in a window, with KuGou's own script recording what the listener does there (verifyInfo, verifySubmit).
// Not followed: making up a person's behaviour for that verification (upstream util/generate_simulate.js), and the
// rewards that are earned by watching an advertisement, since no advertisement is watched here. These are unofficial
// interfaces: the platform may change or refuse them at any time, and the interface says so.
//
// The adapter knows nothing of the library, the cache or the window: it turns a session (the token the sign-in gave)
// and a question into plain records, and every failure into a SourceError the interface can name.
const crypto = require('node:crypto');
const { SourceError, send, jsonOf, safeImageOn, pick } = require('./source-common.cjs');
const { isKrc, decodeKrc } = require('./krc.cjs');
const { krcLanes } = require('./lyric-service.cjs');

const HOSTS = {
  gateway: 'https://gateway.kugou.com',
  risk: 'https://userservice.kugou.com',
  tracker: 'http://tracker.kugou.com',
  token: 'http://login.user.kugou.com',
  /** the phone sign-in's (upstream login_cellphone.js) */
  loginRetry: 'https://loginserviceretry.kugou.com',
  verify: 'https://verifyservice.kugou.com',
  mobile: 'https://m.kugou.com',
  login: 'https://login-user.kugou.com',
  vip: 'https://kugouvip.kugou.com',
  lyrics: 'https://lyrics.kugou.com',
};
// the concept client (upstream util/config.json liteAppid and liteClientver, util/request.js; the salts and the key
// are its own: util/helper.js and util/crypto.js where the platform is 'lite')
const APPID = 3116;
const CLIENTVER = 11440;
const SRCAPPID = 2919;
const UA = 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi';
const ANDROID_SALT = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA';
const WEB_SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';
const KEY_SALT = '185672dd44712f60bb1736df5a377e82';
// the key a user's details are asked with (upstream util/crypto.js publicLiteRasKey: raw RSA, the JSON zero-filled on
// the right)
const PUBLIC_KEY = crypto.createPublicKey(
  '-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDECi0Np2UR87scwrvTr72L6oO01rBbbBPriSDFPxr3Z5syug0O24QyQO8bg27+0+4kBzTBTBOZ/WWU0WryL1JSXRTXLgFVxtzIY41Pe7lPOgsfTCn5kZcvKhYKJesKnnJDNr5/abvTGf+rHG3YRwsCHcQ08/q6ifSioBszvb3QiwIDAQAB\n-----END PUBLIC KEY-----',
);
const QR_PAGE = (key) => `https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=${encodeURIComponent(key)}`;
/** the tiers, lowest first, and the quality each is asked for by (upstream module/song_url.js) */
const TIERS = ['standard', 'exhigh', 'lossless', 'hires'];
const QUALITY = { standard: '128', exhigh: '320', lossless: 'flac', hires: 'high' };
/** the hash each tier's file has in a search hit (the song's own hash otherwise) */
const HASH_FIELD = { standard: 'FileHash', exhigh: 'HQFileHash', lossless: 'SQFileHash', hires: 'ResFileHash' };
/** the renewal of a sign-in (upstream module/login_token.js, the concept client's keys) */
const RENEW = {
  key: 'c24f74ca2820225badc01946dba4fdf7',
  iv: 'adc01946dba4fdf7',
  t1Key: '5e4ef500e9597fe004bd09a46d8add98',
  t1Iv: '04bd09a46d8add98',
  t2Key: 'fd14b35e3f81af3817a20ae7adae7020',
  t2Iv: '17a20ae7adae7020',
  t2Salt: '0f607264fc6318a92b9e13c65db7cd3c',
};
/** the members' address route answers every quality at once, in this order (upstream module/song_url_new.js) */
const PRIV_QUALITIES = [
  '128',
  '320',
  'flac',
  'high',
  'multitrack',
  'viper_atmos',
  'viper_tape',
  'viper_clear',
  'super',
];
/** the collection page's context, which gives some saved songs a whole track the default refuses (Folia) */
const COLLECTION_PAGE = '356753938';
/** KuGou's own encrypted containers: never played */
const ENCRYPTED = /\.(kgm|kgma|vpr|mflac|mgg)(?:$|[?#])/i;
/** a whole track is never this small (Folia's KUGOU_PREVIEW_MAX_BYTES) */
const PREVIEW_MAX_BYTES = 200 * 1024;
/** KuGou's mark of a song only a membership plays (the list and search records' `privilege`) */
const MEMBERS_ONLY = 10;
/** KuGou's answer that a request needs verification (Folia's isDeviceVerificationRequired) */
const NEEDS_VERIFY = 20028;
/** what the device registration says the device is: the library's defaults (upstream module/register_dev.js) */
const DEVICE_DESCRIPTION = {
  availableRamSize: 4983533568,
  availableRomSize: 48114719,
  availableSDSize: 48114717,
  basebandVer: '',
  batteryLevel: 100,
  batteryStatus: 3,
  brand: 'Redmi',
  buildSerial: 'unknown',
  device: 'marble',
  imsi: '',
  manufacturer: 'Xiaomi',
  accelerometer: false,
  accelerometerValue: '',
  gravity: false,
  gravityValue: '',
  gyroscope: false,
  gyroscopeValue: '',
  light: false,
  lightValue: '',
  magnetic: false,
  magneticValue: '',
  orientation: false,
  orientationValue: '',
  pressure: false,
  pressureValue: '',
  step_counter: false,
  step_counterValue: '',
  temperature: false,
  temperatureValue: '',
};
/** the daily listening membership (upstream module/youth_day_vip.js) */
const DAY_SOURCE = 90139;
const COOLDOWN_MS = 60000;
const SEARCH_PAGE = 30;
const LIST_PAGE = 100;
const LIST_MAX = 10000;
/** a chart's id as a playlist's: read by the chart routes, not the playlist's */
const CHART = 'top:';
/** a chart's songs read at most, and per page */
const CHART_MAX = 100;
const CHART_PAGE = 50;
/** recommended playlists asked for on the search shelf */
const DISCOVER_LISTS = 18;
/** the light client's key salt for routes signed with a time key (upstream util/helper.js signParamsKey, lite) */
const PARAMS_SALT = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA';
const KNOWN_MAX = 5000;
const IMAGE_HOSTS = /(^|\.)(kgimg\.com|kugou\.com)$/;

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
/** the Android client's signature: the params sorted by name, `k=v` joined, the body after them, the salt round both */
function signAndroid(params, body = '') {
  const s = Object.keys(params)
    .sort()
    .map((k) => `${k}=${typeof params[k] === 'object' ? JSON.stringify(params[k]) : params[k]}`)
    .join('');
  return md5(ANDROID_SALT + s + body + ANDROID_SALT);
}
/** the web client's: `k=v` strings sorted, joined, the salt round them */
function signWeb(params) {
  const s = Object.keys(params)
    .map((k) => `${k}=${params[k]}`)
    .sort()
    .join('');
  return md5(WEB_SALT + s + WEB_SALT);
}
/** raw RSA of the JSON, zero-filled on the right to the key's length, as hex (upstream cryptoRSAEncrypt) */
function rsaRaw(value, key = PUBLIC_KEY) {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8');
  const block = Buffer.alloc(128);
  bytes.copy(block);
  return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, block).toString('hex');
}
/** the registration's body cipher: AES-128-CBC, key and IV the two halves of md5(a six-letter key) as text (upstream
 *  util/crypto.js playlistAesEncrypt) */
function aesOf(key) {
  const h = md5(key);
  return { key: Buffer.from(h.slice(0, 16), 'latin1'), iv: Buffer.from(h.slice(16, 32), 'latin1') };
}
function registrationSeal(value, key) {
  const { key: k, iv } = aesOf(key);
  const c = crypto.createCipheriv('aes-128-cbc', k, iv);
  return Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]).toString('base64');
}
function registrationOpen(bytes, key) {
  const { key: k, iv } = aesOf(key);
  const d = crypto.createDecipheriv('aes-128-cbc', k, iv);
  return JSON.parse(Buffer.concat([d.update(bytes), d.final()]).toString('utf8'));
}
/** AES-256-CBC as the library's cryptoAesEncrypt with a given key and IV (text, used as bytes), as hex */
function aesHex(value, key, iv) {
  const c = crypto.createCipheriv('aes-256-cbc', Buffer.from(key, 'latin1'), Buffer.from(iv, 'latin1'));
  return Buffer.concat([
    c.update(typeof value === 'string' ? value : JSON.stringify(value), 'utf8'),
    c.final(),
  ]).toString('hex');
}
/** the library's cryptoAesEncrypt with a fresh key: md5 of a 16-letter key, its last 16 letters the IV */
function aesFresh(value) {
  const temp = randomString(16).toLowerCase();
  const key = md5(temp);
  return { key: temp, str: aesHex(value, key, key.slice(16)) };
}
/** the library's cryptoAesDecrypt with such a key: JSON where it is, else the text */
function aesOpen(hex, temp) {
  const key = md5(temp);
  const d = crypto.createDecipheriv('aes-256-cbc', Buffer.from(key, 'latin1'), Buffer.from(key.slice(16), 'latin1'));
  const text = Buffer.concat([d.update(Buffer.from(hex, 'hex')), d.final()]).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
const randomString = (n) => {
  const chars = '1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < n; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
};

/** how long after a refused song made the membership be read again another refusal may (ms) */
const REREAD_MS = 10 * 60_000;
/** today as KuGou's calendar has it (China time), YYYY-MM-DD */
function kugouDay(ms) {
  const d = new Date(ms + 8 * 3600_000);
  return d.toISOString().slice(0, 10);
}
/** whether KuGou's membership answer says the account has a membership now: its own flag, or one of its products'
 *  (an entry whose end has passed does not count) */
function memberIn(v, ms) {
  if (Number(pick(v, 'is_vip', 'vip_type') || 0) > 0) return true;
  const live = (b) => {
    if (Number(pick(b, 'is_vip', 'vip_type') || 0) <= 0) return false;
    const end = Date.parse(String(pick(b, 'vip_end_time', 'end_time') || '').replace(' ', 'T') + '+08:00');
    return !Number.isFinite(end) || end > ms;
  };
  return Array.isArray(v?.busi_vip) && v.busi_vip.some(live);
}
/** a title without a leading "artist - " the record names apart already (Folia's normalizeSongTitleForLyricSearch) */
const sameName = (a) =>
  a
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, '');
function bareTitle(title, artist) {
  const both = /^(.+?)\s+-\s+(.+)$/u.exec(title.trim());
  return both && artist && sameName(both[1]) === sameName(artist) ? both[2].trim() : title.trim();
}

function createKugou({ fetch, hosts: given = {}, now = Date.now, publicKey = PUBLIC_KEY } = {}) {
  const hosts = { ...HOSTS, ...given };
  const seal = (value) => rsaRaw(value, publicKey);
  let coolUntil = 0;
  const known = new Map();
  /** what each account's membership is known to be (true, false; absent: not known) */
  const members = new Map();
  /** the days a listening membership was asked for, per account (once a day at most) */
  const asked = new Set();
  /** the KuGou day each account's membership was last read on (read again once that day is over) */
  const readOn = new Map();
  /** when a refused song last made an account's membership be read again (at most once in REREAD_MS) */
  const reread = new Map();
  /** the devices being registered (one registration at a time each), and the renewals asked this run */
  const registering = new WeakMap();
  const renewed = new Set();
  const remember = (s) => {
    known.delete(s.id);
    known.set(s.id, s);
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value);
    return s;
  };

  /** One request, signed the way its route is, with the device's ids and the account's token. */
  async function call(
    session,
    { host = hosts.gateway, path, method = 'GET', params = {}, body, router, sign = 'android', type, headers = {} },
    signal,
    registered = false,
  ) {
    if (now() < coolUntil) throw new SourceError('cooldown');
    const d = session.device,
      c = session.cookies || {};
    // (a device KuGou has not registered is registered before it asks anything, as Folia's bridge does: a device id
    // KuGou never gave is what its risk service asks to verify)
    if (!d.registered && !registered) await ensureRegistered(session, signal);
    const clienttime = Math.floor(now() / 1000);
    const all = {
      dfid: d.dfid,
      mid: d.mid,
      uuid: '-',
      appid: APPID,
      clientver: CLIENTVER,
      clienttime,
      ...(c.token ? { token: c.token } : {}),
      ...(c.userid ? { userid: c.userid } : {}),
      ...params,
    };
    const text = body === undefined ? '' : JSON.stringify(body);
    all.signature = sign === 'web' ? signWeb(all) : signAndroid(all, text);
    const url = new URL(path, host);
    for (const [k, v] of Object.entries(all)) url.searchParams.set(k, String(v));
    const response = await send(
      fetch,
      url.href,
      {
        method,
        headers: {
          'User-Agent': UA,
          dfid: d.dfid,
          mid: d.mid,
          clienttime: String(clienttime),
          'kg-rc': '1',
          'kg-thash': '5d816a0',
          'kg-rec': '1',
          'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
          ...(router ? { 'x-router': router } : {}),
          ...headers,
          ...(body === undefined ? (type ? { 'Content-Type': type } : {}) : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: text }),
      },
      signal,
    );
    if (response.status === 429) {
      coolUntil = now() + COOLDOWN_MS;
      throw new SourceError('cooldown');
    }
    const ssa = response.headers.get('ssa-code');
    const json = ssa ? await response.json().catch(() => ({})) : await jsonOf(response, signal);
    // (KuGou asking to verify: the device is registered and the request asked once more; asked still, it is said to
    // the listener, never answered with a made-up person — the path in the log says which request it was)
    if (
      ssa ||
      Number(json?.error_code ?? json?.errcode) === NEEDS_VERIFY ||
      /本次请求需要验证/.test(json?.error_msg ?? json?.msg ?? '')
    ) {
      console.warn('[kugou] verification asked', path, ssa ? 'ssa' : json?.error_code || json?.errcode);
      if (!registered && (await registerDevice(session, signal)))
        return call(session, { host, path, method, params, body, router, sign, type, headers }, signal, true);
      // (the event KuGou's verification is asked about: the listener answers it, see verifyInfo)
      throw Object.assign(new SourceError('verify'), {
        eventid: ssa || String(json?.data?.eventid || json?.eventid || ''),
      });
    }
    // (KuGou's codes are not documented by the library: a refusal that speaks of the sign-in is taken for one that
    // has run out, any other is the service failing)
    const code = Number(json?.error_code ?? json?.errcode ?? 0);
    const said = String(json?.error_msg ?? json?.errmsg ?? json?.msg ?? '');
    if (code && /token|登录|登陆|login/i.test(said)) throw new SourceError('signed-out');
    return json;
  }
  function ensureRegistered(session, signal) {
    const d = session.device;
    if (!registering.has(d))
      registering.set(
        d,
        registerDevice(session, signal).finally(() => {
          // (a registration that failed is tried again by the next request, after this one)
          if (!d.registered) registering.delete(d);
        }),
      );
    return registering.get(d);
  }
  /**
   * Register this device with KuGou's risk service (upstream module/register_dev.js): the description sealed with a
   * fresh key, the key sent with the account under the client's public key, the device id it answers (`dfid`) taken
   * into the session (saved with it). Whether it gave one.
   */
  async function registerDevice(session, signal) {
    const d = session.device,
      c = session.cookies || {};
    const key = randomString(6).toLowerCase();
    const body = registrationSeal({ ...DEVICE_DESCRIPTION, imei: d.guid, uuid: d.guid }, key);
    const p = crypto
      .publicEncrypt(
        { key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(JSON.stringify({ aes: key, uid: Number(c.userid) || 0, token: c.token || '' })),
      )
      .toString('hex');
    const clienttime = Math.floor(now() / 1000);
    const all = {
      dfid: '-',
      mid: d.mid,
      uuid: '-',
      appid: APPID,
      clientver: CLIENTVER,
      clienttime,
      ...(c.token ? { token: c.token } : {}),
      ...(c.userid ? { userid: c.userid } : {}),
      part: 1,
      platid: 1,
      p,
    };
    all.signature = signAndroid(all, body);
    const url = new URL('/risk/v2/r_register_dev', hosts.risk);
    for (const [k, v] of Object.entries(all)) url.searchParams.set(k, String(v));
    try {
      const response = await send(
        fetch,
        url.href,
        {
          method: 'POST',
          headers: { 'User-Agent': UA, dfid: '-', mid: d.mid, clienttime: String(clienttime) },
          body,
        },
        signal,
      );
      const answer = registrationOpen(Buffer.from(await response.arrayBuffer()), key);
      const dfid = String(answer?.data?.dfid || '');
      if (Number(answer?.status) !== 1 || !dfid) return false;
      d.dfid = dfid;
      d.registered = true;
      return true;
    } catch (error) {
      if (error?.code === 'canceled') throw error;
      console.warn('[kugou] device registration', error?.code || error?.message);
      return false;
    }
  }
  const ok = (json) => {
    if (Number(json?.status) !== 1 && Number(json?.error_code ?? 0) !== 0)
      throw new SourceError('service', 'status ' + json?.status + ' ' + (json?.error_code ?? ''));
    return json?.data ?? json;
  };

  /** A chart's song ids (upstream module/rank_audio.js), its first CHART_MAX. */
  async function chartIds(session, rank, signal) {
    if (!/^\d+$/.test(rank)) throw new SourceError('gone');
    const ids = [];
    for (let page = 1; (page - 1) * CHART_PAGE < CHART_MAX; page++) {
      const data = ok(
        await call(
          session,
          {
            path: '/openapi/kmr/v2/rank/audio',
            method: 'POST',
            headers: { 'kg-tid': '369' },
            body: {
              show_portrait_mv: 1,
              show_type_total: 1,
              filter_original_remarks: 1,
              area_code: 1,
              pagesize: CHART_PAGE,
              rank_cid: 0,
              type: 1,
              page,
              rank_id: Number(rank),
            },
          },
          signal,
        ),
      );
      const found = data.songlist || data.list || data.info || [];
      for (const x of found) {
        const r = song(x);
        if (r.id) ids.push(r.id);
      }
      if (found.length < CHART_PAGE) break;
    }
    if (!ids.length) throw new SourceError('gone');
    return ids;
  }
  /** a song record from a search hit or a playlist's song */
  function song(s) {
    const audio = s.audio_info || {};
    const albumInfo = s.album_info || {};
    const hash = String(pick(s, 'FileHash', 'hash', 'Hash') ?? pick(audio, 'hash', 'hash_128') ?? '').toUpperCase();
    const singers = Array.isArray(s.Singers) ? s.Singers : Array.isArray(s.singerinfo) ? s.singerinfo : null;
    let title = String(
      pick(s, 'SongName', 'songname', 'OriSongName', 'name', 'audio_name') ?? pick(audio, 'audio_name') ?? '',
    );
    let artist = singers
      ? singers
          .map((a) => String(a?.name || a?.author_name || ''))
          .filter(Boolean)
          .join(' / ')
      : String(pick(s, 'SingerName', 'singername', 'author_name') || '');
    // (a playlist's song carries "artist - title" as its name: the artist dropped where the record names it apart,
    // taken from it where it does not — 4.0.0-alpha.31)
    const both = !artist && /^(.+?)\s+-\s+(.+)$/u.exec(title);
    if (both) [artist, title] = [both[1].trim(), both[2].trim()];
    else title = bareTitle(title, artist);
    const length = Number(
      pick(s, 'Duration', 'duration', 'timelen', 'timelength') ?? pick(audio, 'duration', 'timelength') ?? 0,
    );
    const hashes = {};
    for (const [tier, k] of Object.entries(HASH_FIELD)) hashes[tier] = String(s[k] || '').toUpperCase();
    hashes.standard ||= hash;
    const cover = String(
      pick(albumInfo, 'sizable_cover', 'cover') ?? pick(s, 'Image', 'sizable_cover', 'cover', 'img') ?? '',
    ).replace('{size}', '800');
    return remember({
      id: hash,
      title,
      artist,
      album: String(pick(s, 'AlbumName', 'album_name', 'albumname') ?? pick(albumInfo, 'album_name', 'name') ?? ''),
      cover: safeImageOn(cover, IMAGE_HOSTS),
      // (seconds in a search hit, milliseconds in a list)
      duration: length > 10000 ? length / 1000 : length,
      state: 'ok',
      // (whether only a membership plays it: the list says so before the account is asked)
      members: Number(pick(s, 'Privilege', 'privilege') ?? pick(audio, 'privilege') ?? 0) === MEMBERS_ONLY,
      albumId: String(pick(s, 'AlbumID', 'album_id') ?? pick(albumInfo, 'album_id') ?? ''),
      albumAudioId: String(pick(s, 'MixSongID', 'album_audio_id', 'mixsongid') ?? ''),
      hashes,
    });
  }

  /** a record as this account sees it: a members-only song dimmed for an account known to have no membership */
  const shown = (session, r) =>
    r.state === 'ok' && r.members && members.get(String(session.cookies?.userid)) === false
      ? { ...r, state: 'locked' }
      : r;
  /** the account's membership now (null: KuGou did not say) */
  async function membership(session, signal) {
    try {
      const v = ok(
        await call(
          session,
          {
            host: hosts.vip,
            path: '/v1/get_union_vip',
            params: { busi_type: 'concept', opt_product_types: 'dvip,qvip', product_type: 'svip' },
          },
          signal,
        ),
      );
      return memberIn(v, now());
    } catch (error) {
      if (error?.code === 'signed-out' || error?.code === 'canceled') throw error;
      return null;
    }
  }
  /** Ask for today's listening membership (once a day per account); whether KuGou granted it. */
  async function takeDay(session, signal) {
    const day = kugouDay(now());
    const key = session.cookies.userid + ' ' + day;
    if (asked.has(key)) return false;
    asked.add(key);
    try {
      const json = await call(
        session,
        {
          path: '/youth/v1/recharge/receive_vip_listen_song',
          method: 'POST',
          params: { source_id: DAY_SOURCE, receive_day: day },
          type: 'application/x-www-form-urlencoded',
        },
        signal,
      );
      const granted = Number(json?.status) === 1 || Number(json?.error_code ?? json?.errcode ?? -1) === 0;
      if (!granted) console.warn('[kugou] day membership', json?.status, json?.error_code ?? json?.errcode);
      return granted;
    } catch (error) {
      if (error?.code === 'signed-out' || error?.code === 'canceled') throw error;
      console.warn('[kugou] day membership', error?.code);
      return false;
    }
  }

  /**
   * The account's membership read now, today's listening membership asked for where it has none, and the sign-in
   * renewed for a fresh membership credential once one is granted. KuGou's day membership ends with KuGou's day: an
   * app left open past midnight kept yesterday's, and its songs came back as previews until it was started again.
   * Returns whether anything a song's address depends on changed (a membership granted, the credential renewed, the
   * membership read otherwise than it was known).
   */
  async function readDay(session, signal) {
    const c = session.cookies,
      uid = String(c.userid);
    readOn.set(uid, kugouDay(now()));
    let member = await membership(session, signal);
    const took = member === false && (await takeDay(session, signal));
    if (took) member = (await membership(session, signal)) ?? false;
    const was = members.get(uid);
    if (member !== null) members.set(uid, member);
    let fresh = false;
    if (took) {
      const before = c.vip_token;
      await renewSignIn(session, signal).catch((error) => {
        if (error?.code === 'canceled') throw error;
        console.warn('[kugou] sign-in renewal', error?.code || error?.message);
      });
      fresh = c.vip_token !== before;
    }
    return took || fresh || (member !== null && member !== was);
  }
  /** the membership read again once the KuGou day it was read on is over */
  async function dayChecked(session, signal) {
    const uid = String(session.cookies.userid);
    if (readOn.get(uid) === kugouDay(now())) return;
    await readDay(session, signal).catch((error) => {
      if (error?.code === 'signed-out' || error?.code === 'canceled') throw error;
    });
  }

  /** the tracker's address answer for one tier (upstream module/song_url.js, the concept client's page ids) */
  function trackerUrl(session, s, { t, hash, album, page }, signal) {
    const c = session.cookies;
    return call(
      session,
      {
        path: '/v5/url',
        params: {
          album_id: album ? Number(s.albumId || 0) : 0,
          area_code: 1,
          hash,
          ssa_flag: 'is_fromtrack',
          version: 11430,
          page_id: 967177915,
          quality: QUALITY[t],
          album_audio_id: album ? Number(s.albumAudioId || 0) : 0,
          behavior: 'play',
          pid: 411,
          cmd: 26,
          pidversion: 3001,
          IsFreePart: 0,
          ppage_id: page || '356753938,823673182,967485191',
          cdnBackup: 1,
          module: '',
          clientver: 11430,
          key: md5(hash + KEY_SALT + APPID + session.device.mid + (c.userid || 0)),
        },
        router: 'trackercdn.kugou.com',
      },
      signal,
    );
  }
  /**
   * The members' route (upstream module/song_url_new.js, KuGou's /v6/priv_url): every quality's address at once, in
   * PRIV_QUALITIES' order. Null when KuGou did not take the credential (`priv_status` not above 0) or answers a preview
   * (any `fail_process`, as Folia reads it).
   */
  async function membersRoute(session, s, signal) {
    const c = session.cookies;
    const hash = (s.hashes?.standard || s.id).toLowerCase();
    const json = await call(
      session,
      {
        host: hosts.tracker,
        path: '/v6/priv_url',
        method: 'POST',
        body: {
          area_code: '1',
          behavior: 'play',
          qualities: PRIV_QUALITIES,
          resource: {
            album_audio_id: s.albumAudioId,
            collect_list_id: '3',
            collect_time: now(),
            hash,
            id: 0,
            page_id: 1,
            type: 'audio',
          },
          token: c.token,
          tracker_param: {
            all_m: 1,
            auth: '',
            is_free_part: 0,
            key: md5(hash + KEY_SALT + APPID + session.device.mid + (c.userid || 0)),
            module_id: 0,
            need_climax: 1,
            need_xcdn: 1,
            open_time: '',
            pid: '411',
            pidversion: '3001',
            priv_vip_type: '6',
            viptoken: c.vip_token,
          },
          userid: String(c.userid || 0),
          vip: Number(c.vip_type || 0),
        },
      },
      signal,
    );
    const data = json?.data;
    const payload = Array.isArray(data) ? data[0] : data;
    if (!payload || Number(payload.priv_status) <= 0) return null;
    const fail = payload.fail_process;
    if (Array.isArray(fail) ? fail.length : fail) return null;
    const raw = payload.url ?? payload.play_url;
    const urls = (Array.isArray(raw) ? raw : [raw]).map((u) =>
      typeof u === 'string' ? u.split(/,\s*(?=https?:\/\/)/i)[0].trim() : '',
    );
    return urls.some(Boolean) ? { urls } : null;
  }
  /**
   * Renew the sign-in (upstream module/login_token.js, the concept client's form): the token sealed with the client's
   * key, the device described in `t2`, the answer's secured part opened with a fresh key. It brings a new token, `t1`
   * and the membership credential (`vip_token`, `vip_type`), which go into the session (saved with it).
   */
  async function renewSignIn(session, signal) {
    const c = session.cookies,
      d = session.device;
    if (!c.token || !c.userid) return;
    const at = now();
    const fresh = aesFresh({});
    const json = await call(
      session,
      {
        host: hosts.token,
        path: '/v5/login_by_token',
        method: 'POST',
        body: {
          dfid: d.dfid || '-',
          p3: aesHex({ clienttime: Math.floor(at / 1000), token: c.token }, RENEW.key, RENEW.iv),
          plat: 1,
          t1: aesHex(c.t1 ? `${c.t1}|${at}` : `|${at}`, RENEW.t1Key, RENEW.t1Iv),
          t2: aesHex(
            `${d.guid}|${RENEW.t2Salt}|${d.mac || '02:00:00:00:00:00'}|${d.dev || ''}|${at}`,
            RENEW.t2Key,
            RENEW.t2Iv,
          ),
          t3: 'MCwwLDAsMCwwLDAsMCwwLDA=',
          pk: seal({ clienttime_ms: at, key: fresh.key }),
          params: fresh.str,
          userid: c.userid,
          clienttime_ms: at,
          dev: d.dev || '',
        },
      },
      signal,
    );
    if (Number(json?.status) !== 1 || !json?.data) return;
    let data = json.data;
    if (data.secu_params) {
      const opened = aesOpen(String(data.secu_params), fresh.key);
      data = typeof opened === 'object' && opened ? { ...data, ...opened } : { ...data, token: opened };
    }
    if (data.userid && String(data.userid) !== String(c.userid)) return;
    const present = (v) => (v != null && !['', 'undefined', 'null'].includes(String(v)) ? String(v) : '');
    if (present(data.token)) c.token = present(data.token);
    if (present(data.t1)) c.t1 = present(data.t1);
    if (present(data.vip_token)) c.vip_token = present(data.vip_token);
    else delete c.vip_token;
    const vipType = present(data.vip_type);
    if (vipType && vipType !== '0') c.vip_type = vipType;
    else delete c.vip_type;
    renewed.add(c.token);
  }

  /**
   * The address of one song at the best tier up to `tier` the account may play: the full song only (its preview part
   * is never asked for). A song no tier gives an address for is one this account may not play.
   */
  async function leaseOnce(session, id, tier, expected, signal, meta) {
    const s = known.get(id) || meta || { id, hashes: { standard: id }, albumId: '', albumAudioId: '' };
    const c = session.cookies;
    const top = Math.max(0, TIERS.indexOf(TIERS.includes(tier) ? tier : 'exhigh'));
    const wanted = TIERS.slice(0, top + 1).reverse();
    const hashOf = (t) => (s.hashes?.[t] || (t === 'standard' ? s.id : '')).toLowerCase();
    /** an answer's length in seconds, and whether it is a part of the song where the whole was asked for */
    const partOf = (seconds) => expected > 0 && seconds > 0 && seconds < Math.min(expected * 0.9, expected - 5);
    let preview = false,
      answered = false;

    // 1. the members' route, with the sign-in's membership credential (Folia: song_url_new first)
    if (c.vip_token) {
      const got = await membersRoute(session, s, signal).catch((error) => {
        if (error?.code === 'signed-out' || error?.code === 'canceled' || error?.code === 'verify') throw error;
        console.warn('[kugou] members route', error?.code || error?.message);
        return null;
      });
      if (got) {
        const at = Math.min(TIERS.indexOf(wanted[0]), got.urls.length - 1);
        for (let i = got.urls.length > 1 ? at : 0; i >= 0; i--) {
          const url = got.urls[i];
          if (!url || ENCRYPTED.test(url)) continue;
          const t = got.urls.length > 1 ? TIERS[i] : wanted[wanted.length - 1];
          return {
            url,
            tier: t,
            format: /\.flac(?:$|[?#])/i.test(url) ? 'flac' : 'mp3',
            size: 0,
            md5: '',
            length: expected || 0,
          };
        }
      }
    }
    // 2. each tier, best first; with the song's album, then by its hash alone (a search's album can be another
    // recording's); 3. the collection page's context for the standard tier
    const asks = [];
    for (const t of wanted) {
      const hash = hashOf(t);
      if (!hash) continue;
      asks.push({ t, hash, album: true });
      if (s.albumId || s.albumAudioId) asks.push({ t, hash, album: false });
    }
    if (hashOf('standard')) asks.push({ t: 'standard', hash: hashOf('standard'), album: true, page: COLLECTION_PAGE });
    for (const ask of asks) {
      const json = await trackerUrl(session, s, ask, signal);
      answered = true;
      const urls = [
        ...(Array.isArray(json?.url) ? json.url : [json?.url]),
        ...(Array.isArray(json?.backupUrl) ? json.backupUrl : []),
      ];
      const url = urls.find((u) => typeof u === 'string' && /^https?:\/\//.test(u) && !ENCRYPTED.test(u));
      if (Number(json?.status) !== 1 || !url) continue;
      const length = Number(json.timeLength || 0);
      const seconds = length > 10000 ? length / 1000 : length;
      const size = Number(json.fileSize || 0);
      // (a part of the song where the whole was asked for, or a file too small for a song: a preview, not played;
      // a lower tier may still be the whole song)
      if (partOf(seconds) || (size > 0 && size < PREVIEW_MAX_BYTES) || json.fail_process === 'buy') {
        preview = true;
        continue;
      }
      return {
        url,
        tier: ask.t,
        format: String(json.extName || (QUALITY[ask.t] === 'flac' || ask.t === 'hires' ? 'flac' : 'mp3')).toLowerCase(),
        size,
        md5: '',
        length: seconds || expected || 0,
      };
    }
    // 4. the old mobile route, the last (Folia: it still gives some hashes the current route marks unavailable); its
    // answer is checked for a preview by its length too
    if (hashOf('standard')) {
      const legacy = await send(
        fetch,
        `${hosts.mobile}/app/i/getSongInfo.php?${new URLSearchParams({ cmd: 'playInfo', hash: hashOf('standard') })}`,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36',
          },
        },
        signal,
      )
        .then((r) => r.json())
        .catch((error) => {
          if (error?.code === 'canceled') throw error;
          return null;
        });
      const url = [legacy?.url, legacy?.backup_url, legacy?.data?.url]
        .flat()
        .find((u) => typeof u === 'string' && /^https?:\/\//.test(u) && !ENCRYPTED.test(u));
      const seconds = Number(legacy?.timeLength || 0);
      if (url && !partOf(seconds))
        return {
          url,
          tier: 'standard',
          format: 'mp3',
          size: Number(legacy?.fileSize || 0),
          md5: '',
          length: seconds || expected || 0,
        };
      if (url) preview = true;
    }
    // (no whole song at any tier: one only a membership or a purchase plays, or one KuGou no longer offers)
    throw new SourceError(preview ? 'preview' : answered ? 'locked' : 'gone');
  }

  return {
    id: 'kugou',
    caps: { signIn: 'qr', phone: true, search: true, playlists: true, lyrics: true, tiers: TIERS },
    /** a fresh device as Folia's bridge makes one (createDeviceCookies): an id made up once (mid: md5 of it read as
     *  a number), a hardware code and a MAC address; its `dfid` is the one KuGou's registration gives (none yet: '-') */
    newDevice: () => {
      const guid = crypto.randomUUID().replace(/-/g, '').toUpperCase();
      return {
        guid,
        mid: BigInt('0x' + md5(guid)).toString(),
        dfid: '-',
        dev: crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5),
        mac: Array.from(crypto.randomBytes(6), (b) => b.toString(16).padStart(2, '0'))
          .join(':')
          .toUpperCase(),
        registered: false,
      };
    },
    restorable: (session) => !!session?.cookies?.token && /^\d+$/.test(String(session.cookies.userid || '')),
    thumb: (url) => (url ? url.replace(/\/stdmusic\/\d+\//, '/stdmusic/240/') : ''),
    cover: (url) => url || '',

    /** Start a QR sign-in: the key, and the page address the code shows (the KuGou app opens it). */
    async qrStart(session, signal) {
      const json = await call(
        session,
        {
          host: hosts.login,
          path: '/v2/qrcode',
          params: {
            appid: 1001,
            type: 1,
            plat: 4,
            // (the concept client's appid: upstream's util exports it as `appid` where the platform is 'lite' — the
            // standard client's was used before 4.0.0-alpha.33, a sign-in of another client than the requests after it)
            qrcode_txt: `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=${APPID}&`,
            srcappid: SRCAPPID,
          },
          sign: 'web',
        },
        signal,
      );
      const key = String(pick(ok(json), 'qrcode', 'qrkey', 'key') || '');
      if (!key) throw new SourceError('service', 'no key');
      return { key, url: QR_PAGE(key) };
    },
    async qrPoll(session, key, signal) {
      const json = await call(
        session,
        {
          host: hosts.login,
          path: '/v2/get_userinfo_qrcode',
          params: { plat: 4, appid: APPID, srcappid: SRCAPPID, qrcode: key },
          sign: 'web',
        },
        signal,
      );
      const d = json?.data || {};
      const status = Number(d.status);
      if (status === 0) return { state: 'expired' };
      if (status === 1) return { state: 'waiting' };
      if (status === 2 || status === 3) return { state: 'scanned' };
      if (status === 4 && d.token && d.userid)
        return {
          state: 'done',
          cookies: {
            token: String(d.token),
            userid: String(d.userid),
            // (the sign-in's own word on who it is: a fallback should the profile not answer)
            nickname: String(d.nickname || ''),
            pic: String(d.pic || ''),
            // (the membership credential, where the sign-in carries one: the members' address route asks with it)
            ...(d.vip_token ? { vip_token: String(d.vip_token), vip_type: String(d.vip_type ?? '') } : {}),
          },
        };
      throw new SourceError('service', 'qr ' + status);
    },
    /**
     * A phone sign-in (2026-12-08): KuGou texts a code to the account's number, and the code signs in as the concept
     * client would (upstream module/captcha_sent.js and login_cellphone.js, its light-client branch: the number and the
     * code sealed with a fresh key, the key under the client's public key, the device's t1/t2 as a renewal sends them).
     */
    async phoneSend(session, phone, signal) {
      const json = await call(
        session,
        {
          host: hosts.token,
          path: '/v7/send_mobile_code',
          method: 'POST',
          body: { businessid: 5, mobile: phone, plat: 3 },
        },
        signal,
      );
      if (Number(json?.status) !== 1)
        throw new SourceError('sms-send', 'status ' + json?.status + ' ' + json?.error_code);
    },
    async phoneSignIn(session, phone, code, signal) {
      const d = session.device,
        at = now();
      const fresh = aesFresh({ mobile: phone, code });
      const json = await call(
        session,
        {
          host: hosts.loginRetry,
          path: '/v7/login_by_verifycode',
          method: 'POST',
          headers: { 'support-calm': '1', 'User-Agent': 'Android16-1070-11440-130-0-LOGIN-wifi' },
          body: {
            plat: 1,
            support_multi: 1,
            t1: aesHex(`|${at}`, RENEW.t1Key, RENEW.t1Iv),
            t2: aesHex(
              `${d.guid}|${RENEW.t2Salt}|${d.mac || '02:00:00:00:00:00'}|${d.dev || ''}|${at}`,
              RENEW.t2Key,
              RENEW.t2Iv,
            ),
            clienttime_ms: at,
            // (the number masked as the client masks it: the whole of it is in `params`)
            mobile: `${phone.slice(0, 2)}*****${phone.slice(10, 11)}`,
            key: md5(String(APPID) + PARAMS_SALT + String(CLIENTVER) + at),
            pk: seal({ clienttime_ms: at, key: fresh.key }).toUpperCase(),
            params: fresh.str,
            dfid: d.dfid && d.dfid !== '-' ? d.dfid : randomString(24),
            dev: d.dev || '',
            gitversion: '5f0b7c4',
          },
        },
        signal,
      );
      if (Number(json?.status) !== 1 || !json?.data)
        throw new SourceError('sms-refused', 'status ' + json?.status + ' ' + json?.error_code);
      let data = json.data;
      if (data.secu_params) {
        const opened = aesOpen(String(data.secu_params), fresh.key);
        data = typeof opened === 'object' && opened ? { ...data, ...opened } : { ...data, token: opened };
      }
      if (!data.token || !data.userid) throw new SourceError('service', 'no token');
      return {
        token: String(data.token),
        userid: String(data.userid),
        ...(data.t1 ? { t1: String(data.t1) } : {}),
        nickname: String(data.nickname || ''),
        pic: String(data.pic || ''),
        ...(data.vip_token ? { vip_token: String(data.vip_token), vip_type: String(data.vip_type ?? '') } : {}),
      };
    },
    async account(session, signal) {
      const c = session.cookies;
      // (the sign-in renewed once a run, as Folia's bridge does before the members' route: it brings the membership
      // credential; a renewal KuGou refuses leaves the sign-in as it was)
      if (!renewed.has(c.token)) {
        renewed.add(c.token);
        await renewSignIn(session, signal).catch((error) => {
          if (error?.code === 'canceled') throw error;
          console.warn('[kugou] sign-in renewal', error?.code || error?.message);
        });
      }
      const t = Math.floor(now() / 1000);
      let profile = {};
      try {
        profile = ok(
          await call(
            session,
            {
              path: '/v3/get_my_info',
              method: 'POST',
              params: { plat: 1 },
              body: {
                visit_time: t,
                usertype: 1,
                p: seal({ token: c.token, clienttime: t }).toUpperCase(),
                userid: Number(c.userid),
              },
              router: 'usercenter.kugou.com',
            },
            signal,
          ),
        );
      } catch (error) {
        if (error?.code === 'signed-out' || error?.code === 'canceled') throw error;
      }
      // (the concept client's membership, now that the songs are asked for as the concept client too — 4.0.0-alpha.31:
      // before, its membership was read while the songs were asked for as the standard client, which does not honour
      // it; none: today's listening membership is asked for, and read again)
      readOn.set(String(c.userid), kugouDay(now()));
      let member = await membership(session, signal);
      if (member === false && (await takeDay(session, signal))) member = (await membership(session, signal)) ?? false;
      if (member !== null) members.set(String(c.userid), member);
      return {
        id: String(c.userid),
        name: String(pick(profile, 'nickname', 'nick_name', 'username') || c.nickname || c.userid),
        avatar: safeImageOn(String(pick(profile, 'pic', 'avatar') || c.pic || ''), IMAGE_HOSTS),
        member,
      };
    },
    async signOut() {},

    async search(session, q, page, signal) {
      const data = ok(
        await call(
          session,
          {
            path: '/v3/search/song',
            params: {
              albumhide: 0,
              iscorrection: 1,
              keyword: q,
              nocollect: 0,
              page: page + 1,
              pagesize: SEARCH_PAGE,
              platform: 'AndroidFilter',
            },
            router: 'complexsearch.kugou.com',
          },
          signal,
        ),
      );
      const found = (data.lists || data.info || []).filter((s) => pick(s, 'FileHash', 'hash'));
      const total = Number(data.total || 0);
      return {
        songs: found.map((s) => shown(session, song(s))),
        more: found.length > 0 && (page + 1) * SEARCH_PAGE < total,
      };
    },
    /** The account's playlists (its liked songs first: KuGou keeps them as the list named 我喜欢). */
    async playlists(session, uid, signal) {
      const c = session.cookies;
      const lists = [];
      for (let page = 1, more = true; more && page <= 20; page++) {
        const data = ok(
          await call(
            session,
            {
              path: '/v7/get_all_list',
              method: 'POST',
              params: { plat: 1, userid: Number(c.userid), token: c.token },
              body: { userid: c.userid, token: c.token, total_ver: 979, type: 2, page, pagesize: 30 },
              router: 'cloudlist.service.kugou.com',
            },
            signal,
          ),
        );
        const items = data.info || data.list || [];
        for (const p of items) {
          // (an album the account saved is kept here too: not a playlist)
          if (Number(p.source) === 2 || p.musiclib_id !== undefined) continue;
          const id = String(pick(p, 'global_collection_id', 'gid') || '');
          if (!id) continue;
          const name = String(pick(p, 'name', 'listname') || '');
          lists.push({
            id,
            name,
            cover: safeImageOn(String(pick(p, 'pic', 'img') || '').replace('{size}', '240'), IMAGE_HOSTS),
            count: Number(pick(p, 'count', 'song_count') || 0),
            mine: p.type === undefined || Number(p.type) === 0,
            liked: name === '我喜欢' || name === '我喜欢的音乐' || Number(p.listid) === 2,
          });
        }
        more = items.length >= 30;
      }
      return lists.sort((a, b) => Number(b.liked) - Number(a.liked));
    },
    async playlistIds(session, id, signal) {
      if (String(id).startsWith(CHART)) return chartIds(session, String(id).slice(CHART.length), signal);
      const ids = [];
      for (let begin = 0; begin < LIST_MAX; begin += LIST_PAGE) {
        const data = ok(
          await call(
            session,
            {
              path: '/pubsongs/v2/get_other_list_file_nofilt',
              params: {
                area_code: 1,
                begin_idx: begin,
                plat: 1,
                type: 1,
                mode: 1,
                personal_switch: 1,
                extend_fields: 'abtags,hot_cmt,popularization',
                pagesize: LIST_PAGE,
                global_collection_id: id,
              },
            },
            signal,
          ),
        );
        const page = data.songs || data.info || [];
        for (const s of page) {
          const r = song(s);
          if (r.id) ids.push(r.id);
        }
        const total = Number(data.count || data.total || 0);
        if (page.length < LIST_PAGE || (total && ids.length >= total)) break;
      }
      return ids;
    },
    /**
     * What the platform puts forward: its charts (upstream module/rank_list.js) and the playlists it recommends
     * (module/top_playlist.js, category 0). Either may fail alone.
     */
    async discover(session, signal) {
      const c = session.cookies || {};
      const time = String(Math.floor(now() / 1000));
      const [top, rec] = await Promise.all([
        call(session, { path: '/ocean/v6/rank/list', params: { plat: 2, withsong: 1, parentid: 0 } }, signal).then(
          ok,
          () => null,
        ),
        call(
          session,
          {
            path: '/v2/special_recommend',
            method: 'POST',
            router: 'specialrec.service.kugou.com',
            body: {
              appid: APPID,
              mid: session.device.mid,
              clientver: CLIENTVER,
              platform: 'android',
              clienttime: Number(time),
              userid: Number(c.userid) || 0,
              module_id: 1,
              page: 1,
              pagesize: DISCOVER_LISTS,
              key: md5(String(APPID) + PARAMS_SALT + String(CLIENTVER) + time),
              req_multi: 1,
              retrun_min: 5,
              return_special_falg: 1,
              special_recommend: {
                withtag: 1,
                withsong: 1,
                sort: 1,
                ugc: 1,
                is_selected: 0,
                withrecommend: 1,
                area_code: 1,
                categoryid: 0,
              },
            },
          },
          signal,
        ).then(ok, () => null),
      ]);
      if (!top && !rec) throw new SourceError('service', 'discover');
      const picture = (p, ...keys) => safeImageOn(String(pick(p, ...keys) || '').replace('{size}', '240'), IMAGE_HOSTS);
      const charts = (top?.info || top?.list || [])
        .filter((r) => r?.rankid)
        .map((r) => ({
          id: CHART + r.rankid,
          name: String(pick(r, 'rankname', 'name') || ''),
          cover: picture(r, 'imgurl', 'img_cover', 'banner_9', 'banner7url', 'bannerurl'),
          note: String(pick(r, 'update_frequency', 'intro') || ''),
        }));
      const lists = (rec?.special_list || rec?.list || rec?.info || [])
        .slice(0, DISCOVER_LISTS)
        .map((p) => ({ p, id: String(pick(p, 'global_collection_id', 'gid') || '') }))
        .filter((x) => x.id)
        .map(({ p, id }) => ({
          id,
          name: String(pick(p, 'specialname', 'name', 'title') || ''),
          cover: picture(p, 'flexible_cover', 'imgurl', 'pic', 'img'),
          // (the recommendation does not say how many songs: 0, and the card shows none)
          count: Number(pick(p, 'song_count', 'songcount', 'count') || 0),
        }));
      return { charts, lists };
    },
    // (the records were remembered from the list or search they came in; one not seen since the app started is
    // left out — the catalogue keeps what the lists hold)
    async details(session, ids) {
      return ids
        .map((id) => known.get(id))
        .filter(Boolean)
        .map((r) => shown(session, r));
    },

    /** What a song's playability depends on besides the song: the KuGou day (its listening membership is a day's) —
     *  refusals remembered under another day are asked again (online.cjs). */
    epoch() {
      return kugouDay(now());
    },
    /** The address of one song (leaseOnce), the membership read again first once KuGou's day is over; a song refused
     *  as a preview or locked has the membership read again (today's asked for), and is asked once more if that
     *  changed anything. */
    async lease(session, id, tier, expected, signal, meta) {
      await dayChecked(session, signal);
      try {
        return await leaseOnce(session, id, tier, expected, signal, meta);
      } catch (error) {
        if (error?.code !== 'preview' && error?.code !== 'locked') throw error;
        const uid = String(session.cookies.userid);
        if (now() - (reread.get(uid) || 0) < REREAD_MS) throw error;
        reread.set(uid, now());
        if (!(await readDay(session, signal))) throw error;
        return leaseOnce(session, id, tier, expected, signal, meta);
      }
    },
    /** What KuGou's verification asks for an event (upstream module/get_verify_info.js): `{ vtype, txappid, url }`. */
    async verifyInfo(session, eventid, signal) {
      const json = await call(
        session,
        {
          path: '/verifyservice/v3/get_verify_info',
          method: 'POST',
          body: {
            eventid,
            userid: Number(session.cookies.userid || 0),
            platid: 2,
            rtype: 1,
            wasm: 1,
            i: '',
            sid: '',
            edt: '',
          },
        },
        signal,
        true,
      );
      const d = json?.data || {};
      return { vtype: Number(d.v_type) || 0, txappid: String(d.txappid || ''), url: String(d.url || '') };
    },
    /** The ids KuGou's own verification script reads (its cookies `KuGoo`, `kg_mid`, `kg_dfid`). */
    verifyIds: (session) => ({
      userid: String(session.cookies?.userid || '0'),
      mid: String(session.device?.mid || '0'),
      dfid: String(session.device?.dfid || '-'),
    }),
    /**
     * Hand KuGou what the listener did in its verification (upstream module/verify_user_info.js): the slider's ticket
     * or the text message's code, and what KuGou's own script recorded of the listener there (`sid`, `edt`). Whether
     * KuGou took it.
     */
    async verifySubmit(session, eventid, { vtype, verifycode, sid, edt }, signal) {
      let body = {
        eventid,
        userid: Number(session.cookies.userid || 0),
        platid: 2,
        v_type: vtype,
        wasm: 1,
        i: '',
        sid: sid || '',
        edt: edt || '',
      };
      if (vtype === 23) {
        const sealed = aesFresh({});
        body = { ...body, verifycode, pk: seal({ key: sealed.key }), params: sealed.str };
      } else {
        const sealed = aesFresh({ code: verifycode });
        body = { ...body, code: verifycode, pk: seal({ key: sealed.key }), params: sealed.str };
      }
      const json = await call(
        session,
        { host: hosts.verify, path: '/v4/verify_user_info', method: 'POST', params: { clientver: 11510 }, body },
        signal,
        true,
      );
      const ok = Number(json?.status) === 1 || Number(json?.error_code ?? -1) === 0;
      if (!ok) console.warn('[kugou] verification refused', json?.status, json?.error_code);
      return ok;
    },
    /** The platform's word-timed lyrics of a song (KRC), found by its hash. */
    async lyrics(session, id, signal) {
      const s = known.get(id);
      const found = await send(
        fetch,
        `${hosts.lyrics}/search?` +
          new URLSearchParams({
            ver: '1',
            man: 'yes',
            client: 'pc',
            hash: id,
            ...(s?.duration ? { duration: String(Math.round(s.duration * 1000)) } : {}),
          }),
        {},
        signal,
      );
      const list = (await jsonOf(found, signal))?.candidates || [];
      const best = list.find((x) => x?.id && typeof x.accesskey === 'string');
      if (!best) return { lrc: '', yrc: '', krc: '', translation: '', transliteration: '' };
      const got = await send(
        fetch,
        `${hosts.lyrics}/download?` +
          new URLSearchParams({
            ver: '1',
            client: 'pc',
            id: String(best.id),
            accesskey: best.accesskey,
            fmt: 'krc',
            charset: 'utf8',
          }),
        {},
        signal,
      );
      const json = await jsonOf(got, signal);
      const bytes = typeof json?.content === 'string' ? Buffer.from(json.content, 'base64') : Buffer.alloc(0);
      if (!isKrc(bytes)) return { lrc: '', yrc: '', krc: '', translation: '', transliteration: '' };
      const krc = decodeKrc(bytes, 2_000_000).replace(/^﻿/, '');
      // (the translation and the reading ride inside the KRC, as its language tag)
      const lanes = krcLanes(krc);
      return {
        lrc: '',
        yrc: '',
        krc,
        translation: lanes.translation || '',
        transliteration: lanes.transliteration || '',
      };
    },
  };
}

module.exports = {
  createKugou,
  TIERS,
  signAndroid,
  signWeb,
  rsaRaw,
  registrationSeal,
  registrationOpen,
  aesHex,
  aesOpen,
};
