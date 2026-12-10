// NetEase Cloud Music as a source: QR sign-in with the listener's own account, search, their playlists (the liked songs
// among them: the platform keeps those as a playlist),
// the address of a song at the best tier their account may play (never a way around a membership), and the platform's
// lyrics. The requests are the ones NetEase's own clients make (routes, fields and encodings from the open-source
// client Folia's NetEase module uses: NeteaseCloudMusicApiEnhanced/api-enhanced 4.41.1, MIT). These are unofficial
// interfaces: the platform may change or refuse them at any time, and the interface says so.
//
// The adapter knows nothing of the library, the cache or the window: it turns a session (the cookies sign-in gave) and
// a question into plain records, and every failure into a SourceError with a code the interface can name.
const crypto = require('node:crypto');
const { weapi, eapi, xeapi, xeapiSign, openXeapiKey, readXeapiAnswer } = require('./netease-crypto.cjs');

const { SourceError } = require('./source-common.cjs');

const HOSTS = {
  web: 'https://music.163.com',
  eapi: 'https://interfacepc.music.163.com',
  api: 'https://interface.music.163.com',
  xeapi: 'https://interface3.music.163.com',
};
// what the Android client says it is, for xeapi and its key (upstream util/request.js, module/register_xeapikey.js)
const ANDROID = { osver: '16', appver: '9.1.65' };
const ANDROID_UA =
  'NeteaseMusic/9.5.61.260802021928(9005061);Dalvik/2.1.0 (Linux; U; Android 12; HBN-AL00 Build/cd737a2.0)';
// what the desktop client says it is (upstream util/request.js osMap.pc and userAgentMap)
const PC = { os: 'pc', appver: '3.1.17.204416', osver: 'Microsoft-Windows-10-Professional-build-19045-64bit' };
const EAPI_UA = 'NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)';
const WEAPI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0';
/** a request that has not answered by then has failed */
const TIMEOUT_MS = 15000;
/** the platform's "too often" answers: wait this long before asking it again */
const COOLDOWN_MS = 60000;
/** song details are asked for this many at a time */
const DETAIL_PAGE = 200;
/** a page of search results */
const SEARCH_PAGE = 30;
/** recommended playlists asked for on the search shelf (two rows of cards at most are shown) */
const DISCOVER_LISTS = 18;
/** the tiers the listener may choose, lowest first (the platform answers with the best its account allows up to it) */
const TIERS = ['standard', 'exhigh', 'lossless', 'hires'];
const QR_LOGIN = (key) => `https://music.163.com/login?codekey=${encodeURIComponent(key)}`;

/** A fresh device for a new sign-in: the ids the platform's clients make up once and keep. */
function newDevice() {
  return {
    deviceId: crypto.randomBytes(16).toString('hex').toUpperCase(),
    nuid: crypto.randomBytes(16).toString('hex'),
    nmtid: '00O' + crypto.randomBytes(19).toString('hex'),
  };
}

function createNetease({ fetch, hosts: given = {}, publicKey, now = Date.now } = {}) {
  const hosts = { ...HOSTS, ...given };
  let coolUntil = 0;
  /** the platform's xeapi key (asked for once, again after a refusal) and the session it set on an answer */
  let xkey = null;
  const xsession = { id: '', key: '' };

  /** The server key xeapi requests are sealed to: asked for with a signed request, its answer checked and opened. */
  async function serverKey(device, signal) {
    if (xkey?.deviceId === device.deviceId) return xkey;
    let nonce = '';
    for (const b of crypto.randomBytes(16)) nonce += String(b % 10);
    const timestamp = String(now());
    const form = {
      appVersion: '9.5.61',
      currentKeyVersion: xkey?.version || '',
      deviceId: device.deviceId,
      nonce,
      os: 'android',
      requestType: 'active',
      signature: xeapiSign(timestamp, nonce),
      t1: '',
      t2: '',
      timestamp,
      uid: '',
    };
    let json;
    try {
      const response = await fetch(`${hosts.api}/api/bsr/sk/get`, {
        method: 'POST',
        headers: {
          'User-Agent': ANDROID_UA,
          Cookie: 'deviceId=' + encodeURIComponent(device.deviceId),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(form),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
      });
      json = await response.json();
    } catch {
      if (signal?.aborted) throw new SourceError('canceled');
      throw new SourceError('network', 'key');
    }
    const d = json?.data;
    if (json?.code !== 200 || !d?.encryptedData || xeapiSign(d.timestamp, nonce) !== d.signature)
      throw new SourceError('service', 'key ' + json?.code);
    const record = openXeapiKey(d.encryptedData);
    if (!record.sk && xkey?.sk) record.sk = xkey.sk;
    if (!record.publicKey || !record.sk) throw new SourceError('service', 'key fields');
    xkey = { ...record, deviceId: device.deviceId };
    xsession.id = xsession.key = '';
    return xkey;
  }

  /** One request. `session`: { device, cookies } (cookies empty before sign-in). Answers the JSON and the cookies the
   *  platform set. */
  async function call(mode, uri, data, session, signal) {
    if (now() < coolUntil) throw new SourceError('cooldown');
    const device = session.device;
    const cookies = session.cookies || {};
    const csrf = cookies.__csrf || '';
    let url, body, headers;
    if (mode === 'eapi') {
      const header = {
        osver: PC.osver,
        deviceId: device.deviceId,
        os: PC.os,
        appver: PC.appver,
        versioncode: '140',
        mobilename: '',
        buildver: String(Math.floor(now() / 1000)),
        resolution: '1920x1080',
        __csrf: csrf,
        channel: 'netease',
        requestId: `${now()}_${String(Math.floor(Math.random() * 1000)).padStart(4, '0')}`,
        ...(cookies.MUSIC_U ? { MUSIC_U: cookies.MUSIC_U } : {}),
        // (only the NMTID the platform itself issued: the client leaves it out until the server sets one, as upstream
        // does — a made-up one is part of what drew -460 at once, 4.0.0-alpha.26.1)
        ...(device.issued ? { NMTID: device.issued } : {}),
      };
      url = `${hosts.eapi}/eapi/${uri.slice(5)}`;
      body = new URLSearchParams(eapi(uri, { ...data, header, e_r: false }));
      headers = { 'User-Agent': EAPI_UA, Cookie: cookieString(header) };
    } else if (mode === 'xeapi') {
      const state = await serverKey(device, signal);
      const buildver = String(Math.floor(now() / 1000));
      const jar = {
        ...cookies,
        __remember_me: 'true',
        _ntes_nuid: device.nuid,
        ...(device.issued ? { NMTID: device.issued } : {}),
        os: 'android',
        osver: ANDROID.osver,
        appver: ANDROID.appver,
        buildver,
        deviceId: device.deviceId,
        sDeviceId: device.deviceId,
        channel: 'netease',
      };
      url = `${hosts.xeapi}/xeapi/${uri.slice(5)}`;
      body = new URLSearchParams(xeapi(data, state, xsession));
      headers = {
        'User-Agent': ANDROID_UA,
        'X-Client-Enc-State': 'ENCRYPTED',
        'x-aeapi': 'true',
        'x-deviceid': device.deviceId,
        'x-os': 'android',
        'x-osver': ANDROID.osver,
        'x-appver': ANDROID.appver,
        'x-sdeviceid': device.deviceId,
        'x-buildver': buildver,
        ...(cookies.MUSIC_U ? { 'x-music-u': cookies.MUSIC_U } : {}),
        Cookie: cookieString(jar),
      };
    } else {
      const jar = {
        ...cookies,
        __remember_me: 'true',
        _ntes_nuid: device.nuid,
        NMTID: device.nmtid,
        os: PC.os,
        osver: PC.osver,
        appver: PC.appver,
        deviceId: device.deviceId,
        channel: 'netease',
      };
      url = `${hosts.web}/weapi/${uri.slice(5)}`;
      body = new URLSearchParams(weapi({ ...data, csrf_token: csrf }, publicKey));
      headers = { 'User-Agent': WEAPI_UA, Referer: hosts.web, Cookie: cookieString(jar) };
    }
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (signal?.aborted) throw new SourceError('canceled');
      throw new SourceError('network', error?.name);
    }
    let json;
    try {
      if (mode === 'xeapi') {
        json = readXeapiAnswer(Buffer.from(await response.arrayBuffer()));
        const id = response.headers.get('x-encr-ssid'),
          key = response.headers.get('x-encr-sskey');
        if (id && key) Object.assign(xsession, { id, key });
      } else json = await response.json();
    } catch {
      if (signal?.aborted) throw new SourceError('canceled');
      throw new SourceError('service', 'body ' + response.status);
    }
    const code = Number(json?.code ?? response.status);
    const set = setCookies(response);
    if (set.NMTID) device.issued = set.NMTID;
    if (code === -460 || code === 405 || code === 509) {
      console.warn('[netease] asked to wait', mode, uri, code, String(json?.message || json?.msg || ''));
      // (an xeapi refusal asks for a fresh server key next time)
      if (mode === 'xeapi') xkey = null;
      coolUntil = now() + COOLDOWN_MS;
      throw new SourceError('cooldown');
    }
    if (code === 301 || code === 302) throw new SourceError('signed-out');
    return { json, code, set };
  }
  const ok = (r) => {
    if (r.code !== 200) throw new SourceError('service', 'code ' + r.code);
    return r.json;
  };

  /** song records, `ids` in order, those the platform no longer has left out */
  async function details(session, ids, signal) {
    const songs = [];
    for (let i = 0; i < ids.length; i += DETAIL_PAGE) {
      const part = ids.slice(i, i + DETAIL_PAGE);
      const json = ok(
        await call(
          'weapi',
          '/api/v3/song/detail',
          { c: JSON.stringify(part.map((id) => ({ id: Number(id) }))) },
          session,
          signal,
        ),
      );
      const rights = new Map((json.privileges || []).map((p) => [String(p.id), p]));
      const byId = new Map((json.songs || []).map((s) => [String(s.id), s]));
      for (const id of part) {
        const s = byId.get(String(id));
        if (s) songs.push(song(s, rights.get(String(id))));
      }
    }
    return songs;
  }

  return {
    id: 'netease',
    /** what this source can do: the interface shows only these */
    caps: { signIn: 'qr', phone: true, search: true, playlists: true, lyrics: true, tiers: TIERS },
    newDevice,
    /** whether a saved session can be used again */
    restorable: (session) => !!session?.cookies?.MUSIC_U,
    /** a picture's small copy, for lists (the platform's image service scales on request) */
    thumb: (url) => (url ? url + (url.includes('?') ? '&' : '?') + 'param=300y300' : ''),
    /** a picture as a song's cover: scaled to a size a cover is shown at (an album's original can be many megabytes,
     *  over what a cover takes; 4.0.0-alpha.27 lost such covers) */
    cover: (url) => (url ? url + (url.includes('?') ? '&' : '?') + 'param=1200y1200' : ''),

    /** Start a QR sign-in: the key to ask about and the address the code shows. */
    async qrStart(session, signal) {
      // (the QR sign-in is the web page's own flow, music.163.com/login?codekey=: asked the way the web client asks,
      // weapi — unsigned eapi requests drew -460 at once, 4.0.0-alpha.26.1)
      const json = ok(await call('weapi', '/api/login/qrcode/unikey', { type: 1 }, session, signal));
      if (!json.unikey) throw new SourceError('service', 'no key');
      return { key: json.unikey, url: QR_LOGIN(json.unikey) };
    },
    /** Where a QR sign-in stands: waiting, scanned (waiting for the phone to confirm), expired, or done with the
     *  cookies the platform set. */
    async qrPoll(session, key, signal) {
      const r = await call('weapi', '/api/login/qrcode/client/login', { key, type: 1 }, session, signal);
      if (r.code === 801) return { state: 'waiting' };
      if (r.code === 802) return { state: 'scanned' };
      if (r.code === 800) return { state: 'expired' };
      if (r.code === 803) {
        if (!r.set.MUSIC_U) throw new SourceError('service', 'no session cookie');
        return { state: 'done', cookies: r.set };
      }
      throw new SourceError('service', 'code ' + r.code);
    },
    /**
     * A phone sign-in (2026-12-08): NetEase texts a code to the account's number (mainland numbers, country code 86).
     * The routes and fields are the web client's (upstream module/captcha_sent.js, login_cellphone.js); a platform
     * that asks to wait answers 405 or -460, which call() takes for a cooldown.
     */
    async phoneSend(session, phone, signal) {
      const r = await call(
        'weapi',
        '/api/sms/captcha/sent',
        { ctcode: '86', secrete: 'music_middleuser_pclogin', cellphone: phone },
        session,
        signal,
      );
      if (r.code !== 200) throw new SourceError('sms-send', 'code ' + r.code);
    },
    /** The code the listener read from the text, for the cookies of a sign-in (as qrPoll's once it is done). */
    async phoneSignIn(session, phone, code, signal) {
      const r = await call(
        'weapi',
        '/api/w/login/cellphone',
        { type: '1', https: 'true', phone, countrycode: '86', captcha: code, remember: 'true', secureCaptcha: '' },
        session,
        signal,
      );
      if (r.code !== 200) throw new SourceError('sms-refused', 'code ' + r.code);
      if (!r.set.MUSIC_U) throw new SourceError('service', 'no session cookie');
      return r.set;
    },
    /** Who is signed in: their id, name, picture and whether they have a membership. */
    async account(session, signal) {
      const json = ok(await call('weapi', '/api/nuser/account/get', {}, session, signal));
      const p = json.profile;
      if (!p?.userId) throw new SourceError('signed-out');
      return {
        id: String(p.userId),
        name: String(p.nickname || ''),
        avatar: safeImage(p.avatarUrl),
        member: Number(p.vipType || json.account?.vipType || 0) > 0,
      };
    },
    async signOut(session, signal) {
      await call('eapi', '/api/logout', {}, session, signal).catch(() => {});
    },

    async search(session, q, page, signal) {
      const json = ok(
        await call(
          'eapi',
          '/api/cloudsearch/pc',
          { s: q, type: 1, limit: SEARCH_PAGE, offset: page * SEARCH_PAGE, total: true },
          session,
          signal,
        ),
      );
      const found = json.result?.songs || [];
      const total = Number(json.result?.songCount || 0);
      return {
        songs: found.map((s) => song(s, s.privilege)),
        more: (page + 1) * SEARCH_PAGE < total && found.length > 0,
      };
    },
    /** The account's playlists, its liked songs first (the platform keeps those as a playlist too). */
    async playlists(session, uid, signal) {
      const lists = [];
      for (let offset = 0, more = true; more && offset < 3000; offset += 50) {
        const json = ok(
          await call('weapi', '/api/user/playlist', { uid, limit: 50, offset, includeVideo: true }, session, signal),
        );
        for (const p of json.playlist || [])
          lists.push({
            id: String(p.id),
            name: String(p.name || ''),
            cover: safeImage(p.coverImgUrl),
            count: Number(p.trackCount || 0),
            mine: String(p.creator?.userId ?? p.userId) === String(uid),
            liked: p.specialType === 5,
          });
        more = !!json.more && (json.playlist || []).length > 0;
      }
      return lists;
    },
    /** A playlist's song ids, in its order. */
    async playlistIds(session, id, signal) {
      const json = ok(await call('eapi', '/api/v6/playlist/detail', { id, n: 100000, s: 8 }, session, signal));
      if (!json.playlist) throw new SourceError('gone');
      return (json.playlist.trackIds || []).map((t) => String(t.id));
    },
    /**
     * What the platform puts forward: its charts (each a playlist on NetEase, read as one) and the playlists it
     * recommends to this account (upstream module/toplist.js and module/personalized.js). Either may fail alone.
     */
    async discover(session, signal) {
      const [top, rec] = await Promise.all([
        call('weapi', '/api/toplist', {}, session, signal).then(ok, () => null),
        call(
          'weapi',
          '/api/personalized/playlist',
          { limit: DISCOVER_LISTS, total: true, n: 1000 },
          session,
          signal,
        ).then(ok, () => null),
      ]);
      if (!top && !rec) throw new SourceError('service', 'discover');
      return {
        charts: (top?.list || [])
          .filter((p) => p?.id)
          .map((p) => ({
            id: String(p.id),
            name: String(p.name || ''),
            cover: safeImage(p.coverImgUrl),
            note: String(p.updateFrequency || ''),
          })),
        lists: (rec?.result || [])
          .filter((p) => p?.id)
          .map((p) => ({
            id: String(p.id),
            name: String(p.name || ''),
            cover: safeImage(p.picUrl || p.coverImgUrl),
            count: Number(p.trackCount || 0),
          })),
      };
    },
    details,

    /**
     * The address of one song at the best tier up to `tier` the account may play. A preview the platform hands out in
     * place of the song (to an account without the membership the song needs) is refused, as is a song the account may
     * not play at all: this never looks for a way around either.
     */
    async lease(session, id, tier, expected, signal) {
      const level = TIERS.includes(tier) ? tier : 'exhigh';
      const json = ok(
        await call(
          // (the platform answers addresses only to the Android client's encoding now — eapi drew -460,
          // 4.0.0-alpha.26.2; upstream moved this one route to xeapi in 2026-05)
          'xeapi',
          '/api/song/enhance/player/url/v1',
          { ids: `[${id}]`, level, encodeType: 'flac' },
          session,
          signal,
        ),
      );
      const d = (json.data || [])[0];
      // (no address: a song that needs a membership (fee 1) or a bought album (fee 4) this account lacks, or one the
      // platform no longer offers)
      if (!d || !d.url) throw new SourceError(d?.fee === 1 || d?.fee === 4 ? 'locked' : 'gone');
      const length = Number(d.time || 0) / 1000;
      if (d.freeTrialInfo || (expected > 0 && length > 0 && length < Math.min(expected * 0.9, expected - 5)))
        throw new SourceError('preview');
      if (!/^https?:\/\//.test(d.url)) throw new SourceError('service', 'address');
      return {
        url: d.url,
        tier: String(d.level || level),
        format: String(d.type || '').toLowerCase(),
        size: Number(d.size || 0),
        md5: typeof d.md5 === 'string' ? d.md5.toLowerCase() : '',
        length,
      };
    },
    /** The platform's lyrics of a song: the line-timed text, the word-timed (YRC) one, a translation and a reading. */
    async lyrics(session, id, signal) {
      const json = ok(
        await call(
          'eapi',
          '/api/song/lyric/v1',
          { id, cp: false, tv: 0, lv: 0, rv: 0, kv: 0, yv: 0, ytv: 0, yrv: 0 },
          session,
          signal,
        ),
      );
      const text = (k) => (typeof json[k]?.lyric === 'string' && json[k].lyric.trim() ? json[k].lyric : '');
      return {
        lrc: text('lrc'),
        yrc: text('yrc'),
        translation: text('tlyric'),
        transliteration: text('romalrc'),
      };
    },
  };
}

/** A song as the rest of the app sees it, and whether this account may play it (`rights`: the platform's privilege). */
function song(s, rights) {
  const ar = (s.ar || s.artists || []).map((a) => String(a?.name || '')).filter(Boolean);
  const al = s.al || s.album || {};
  const gone = (rights && Number(rights.st) < 0) || false;
  const locked = !gone && rights && Number(rights.pl) === 0;
  return {
    id: String(s.id),
    title: String(s.name || ''),
    artist: ar.join(' / '),
    album: String(al.name || ''),
    cover: safeImage(al.picUrl),
    duration: Number(s.dt || s.duration || 0) / 1000,
    state: gone ? 'gone' : locked ? 'locked' : 'ok',
  };
}
/** a picture address the page may load: the platform's own https images only */
function safeImage(u) {
  if (typeof u !== 'string') return '';
  try {
    const url = new URL(u.replace(/^http:/, 'https:'));
    if (url.protocol !== 'https:' || !/(^|\.)126\.net$|(^|\.)163\.com$/.test(url.hostname)) return '';
    // (the platform names one picture on any of its mirrors, p1 to p4, a new one each time it is asked: one name kept,
    // so a picture listed again is the same address and is not loaded and drawn again)
    if (/^p\d+\.music\.126\.net$/.test(url.hostname)) url.hostname = 'p1.music.126.net';
    return url.href;
  } catch {
    return '';
  }
}
const cookieString = (o) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
    .join('; ');
function setCookies(response) {
  const out = {};
  const list = response.headers.getSetCookie?.() ?? [];
  for (const line of list) {
    const pair = line.split(';', 1)[0];
    const at = pair.indexOf('=');
    if (at > 0) {
      const value = pair.slice(at + 1).trim();
      if (value) out[pair.slice(0, at).trim()] = value;
    }
  }
  return out;
}

module.exports = { createNetease, SourceError, TIERS, song, safeImage };
