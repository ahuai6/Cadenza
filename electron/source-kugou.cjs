// KuGou Music as a source: QR sign-in with the listener's own account (scanned with the KuGou app), search, their
// playlists and liked songs, the address of a song at the best tier their account may play (never a way around a
// membership: the full song is asked for, a preview part never), and the platform's word-timed lyrics. The requests and
// their signatures are the ones KuGou's own clients make (from the open-source KuGouMusicApi v1.6.0 by MakcRe, MIT,
// which Folia's KuGou module uses). Two of its steps are not followed: it registers a made-up phone with KuGou's risk
// service to get a device id, and it makes up a person's behaviour to pass KuGou's verification. A KuGou that asks to
// verify is told to the listener instead. These are unofficial interfaces: the platform may change or refuse them at
// any time, and the interface says so.
//
// The adapter knows nothing of the library, the cache or the window: it turns a session (the token the sign-in gave)
// and a question into plain records, and every failure into a SourceError the interface can name.
const crypto = require('node:crypto');
const { SourceError, send, jsonOf, safeImageOn, pick } = require('./source-common.cjs');
const { isKrc, decodeKrc } = require('./krc.cjs');
const { krcLanes } = require('./lyric-service.cjs');

const HOSTS = {
  gateway: 'https://gateway.kugou.com',
  login: 'https://login-user.kugou.com',
  vip: 'https://kugouvip.kugou.com',
  lyrics: 'https://lyrics.kugou.com',
};
// the Android client (upstream util/config.json, util/request.js)
const APPID = 1005;
const CLIENTVER = 20489;
const SRCAPPID = 2919;
const UA = 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi';
const ANDROID_SALT = 'OIlwieks28dk2k092lksi2UIkp';
const WEB_SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';
const KEY_SALT = '57ae12eb6890223e355ccfcb74edf70d';
// the key a user's details are asked with (upstream util/crypto.js publicRasKey: raw RSA, the JSON zero-filled on the right)
const PUBLIC_KEY = crypto.createPublicKey(
  '-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDIAG7QOELSYoIJvTFJhMpe1s/gbjDJX51HBNnEl5HXqTW6lQ7LC8jr9fWZTwusknp+sVGzwd40MwP6U5yDE27M/X1+UR4tvOGOqp94TJtQ1EPnWGWXngpeIW5GxoQGao1rmYWAu6oi1z9XkChrsUdC6DJE5E221wf/4WLFxwAtRQIDAQAB\n-----END PUBLIC KEY-----',
);
const QR_PAGE = (key) => `https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=${encodeURIComponent(key)}`;
/** the tiers, lowest first, and the quality each is asked for by (upstream module/song_url.js) */
const TIERS = ['standard', 'exhigh', 'lossless', 'hires'];
const QUALITY = { standard: '128', exhigh: '320', lossless: 'flac', hires: 'high' };
/** the hash each tier's file has in a search hit (the song's own hash otherwise) */
const HASH_FIELD = { standard: 'FileHash', exhigh: 'HQFileHash', lossless: 'SQFileHash', hires: 'ResFileHash' };
const COOLDOWN_MS = 60000;
const SEARCH_PAGE = 30;
const LIST_PAGE = 100;
const LIST_MAX = 10000;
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
function rsaRaw(value) {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8');
  const block = Buffer.alloc(128);
  bytes.copy(block);
  return crypto.publicEncrypt({ key: PUBLIC_KEY, padding: crypto.constants.RSA_NO_PADDING }, block).toString('hex');
}
const randomString = (n) => {
  const chars = '1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < n; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
};

function createKugou({ fetch, hosts: given = {}, now = Date.now } = {}) {
  const hosts = { ...HOSTS, ...given };
  let coolUntil = 0;
  const known = new Map();
  const remember = (s) => {
    known.delete(s.id);
    known.set(s.id, s);
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value);
    return s;
  };

  /** One request, signed the way its route is, with the device's ids and the account's token. */
  async function call(
    session,
    { host = hosts.gateway, path, method = 'GET', params = {}, body, router, sign = 'android' },
    signal,
  ) {
    if (now() < coolUntil) throw new SourceError('cooldown');
    const d = session.device,
      c = session.cookies || {};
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
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: text }),
      },
      signal,
    );
    // (KuGou asking to verify the person: said to the listener, never answered with a made-up one)
    if (response.headers.get('ssa-code')) throw new SourceError('verify');
    if (response.status === 429) {
      coolUntil = now() + COOLDOWN_MS;
      throw new SourceError('cooldown');
    }
    const json = await jsonOf(response, signal);
    // (KuGou's codes are not documented by the library: a refusal that speaks of the sign-in is taken for one that
    // has run out, any other is the service failing)
    const code = Number(json?.error_code ?? json?.errcode ?? 0);
    const said = String(json?.error_msg ?? json?.errmsg ?? json?.msg ?? '');
    if (code && /token|登录|登陆|login/i.test(said)) throw new SourceError('signed-out');
    return json;
  }
  const ok = (json) => {
    if (Number(json?.status) !== 1 && Number(json?.error_code ?? 0) !== 0)
      throw new SourceError('service', 'status ' + json?.status + ' ' + (json?.error_code ?? ''));
    return json?.data ?? json;
  };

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
    // (a playlist's song may carry only "artist - title")
    const both = !artist && /^(.+?)\s+-\s+(.+)$/u.exec(title);
    if (both) [artist, title] = [both[1].trim(), both[2].trim()];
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
      albumId: String(pick(s, 'AlbumID', 'album_id') ?? pick(albumInfo, 'album_id') ?? ''),
      albumAudioId: String(pick(s, 'MixSongID', 'album_audio_id', 'mixsongid') ?? ''),
      hashes,
    });
  }

  return {
    id: 'kugou',
    caps: { signIn: 'qr', search: true, playlists: true, lyrics: true, tiers: TIERS },
    /** a fresh device: an id KuGou's clients make up once (mid: md5 of it read as a number) and a device fingerprint
     *  of the shape the client's own fallback makes (no registration with the risk service) */
    newDevice: () => {
      const guid = md5(crypto.randomUUID());
      return { guid, mid: BigInt('0x' + md5(guid)).toString(), dfid: randomString(24) };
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
          },
        };
      throw new SourceError('service', 'qr ' + status);
    },
    async account(session, signal) {
      const c = session.cookies;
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
                p: rsaRaw({ token: c.token, clienttime: t }).toUpperCase(),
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
      let member = false;
      try {
        const v = ok(
          await call(session, { host: hosts.vip, path: '/v1/get_union_vip', params: { busi_type: 'concept' } }, signal),
        );
        member =
          Number(pick(v, 'is_vip', 'vip_type') || 0) > 0 ||
          (Array.isArray(v?.busi_vip) && v.busi_vip.some((b) => Number(pick(b, 'is_vip', 'vip_type') || 0) > 0));
      } catch (error) {
        if (error?.code === 'signed-out') throw error;
      }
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
      return { songs: found.map(song), more: found.length > 0 && (page + 1) * SEARCH_PAGE < total };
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
    // (the records were remembered from the list or search they came in; one not seen since the app started is
    // left out — the catalogue keeps what the lists hold)
    async details(session, ids) {
      return ids.map((id) => known.get(id)).filter(Boolean);
    },

    /**
     * The address of one song at the best tier up to `tier` the account may play: the full song only (its preview part
     * is never asked for). A song no tier gives an address for is one this account may not play.
     */
    async lease(session, id, tier, expected, signal, meta) {
      const s = known.get(id) || meta || { id, hashes: { standard: id }, albumId: '', albumAudioId: '' };
      const c = session.cookies;
      const top = Math.max(0, TIERS.indexOf(TIERS.includes(tier) ? tier : 'exhigh'));
      let last = null;
      for (const t of TIERS.slice(0, top + 1).reverse()) {
        const hash = (s.hashes?.[t] || (t === 'standard' ? s.id : '')).toLowerCase();
        if (!hash) continue;
        const json = await call(
          session,
          {
            path: '/v5/url',
            params: {
              album_id: Number(s.albumId || 0),
              area_code: 1,
              hash,
              ssa_flag: 'is_fromtrack',
              version: 11430,
              page_id: 151369488,
              quality: QUALITY[t],
              album_audio_id: Number(s.albumAudioId || 0),
              behavior: 'play',
              pid: 2,
              cmd: 26,
              pidversion: 3001,
              IsFreePart: 0,
              ppage_id: '463467626,350369493,788954147',
              cdnBackup: 1,
              module: '',
              clientver: 11430,
              key: md5(hash + KEY_SALT + APPID + session.device.mid + (c.userid || 0)),
            },
            router: 'trackercdn.kugou.com',
          },
          signal,
        );
        last = json;
        const urls = [
          ...(Array.isArray(json?.url) ? json.url : [json?.url]),
          ...(Array.isArray(json?.backupUrl) ? json.backupUrl : []),
        ];
        const url = urls.find((u) => typeof u === 'string' && /^https?:\/\//.test(u));
        if (Number(json?.status) !== 1 || !url) continue;
        // (a part of the song where the whole was asked for: a preview)
        const length = Number(json.timeLength || 0);
        const seconds = length > 10000 ? length / 1000 : length;
        if (expected > 0 && seconds > 0 && seconds < Math.min(expected * 0.9, expected - 5))
          throw new SourceError('preview');
        return {
          url,
          tier: t,
          format: String(json.extName || (QUALITY[t] === 'flac' || t === 'hires' ? 'flac' : 'mp3')).toLowerCase(),
          size: Number(json.fileSize || 0),
          md5: '',
          length: seconds || expected || 0,
        };
      }
      // (no address at any tier: a song that needs a membership or a purchase this account lacks, or one KuGou no
      // longer offers)
      throw new SourceError(
        Number(last?.status) === 2 || Number(last?.status) === 3 ? 'locked' : last ? 'locked' : 'gone',
      );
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

module.exports = { createKugou, TIERS, signAndroid, signWeb, rsaRaw };
