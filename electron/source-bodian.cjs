// Bodian (波点音乐) as a source: QR sign-in with the listener's own account (scanned with the Bodian app), search, their
// playlists and liked songs, the address of a song at the best tier their account may play (never a way around a
// membership: a song the platform will give this account only a preview of is not played), and the platform's
// word-timed lyrics. The requests and their signature are the ones Bodian's Windows client makes, as the open-source
// bodian-music-api 0.1.2 (Mintcolour, AGPL-3.0, which Folia's Bodian module uses) documents them. These are unofficial
// interfaces: the platform may change or refuse them at any time, and the interface says so. Bodian plays only from
// mainland China's networks; elsewhere the platform says so, and the listener is told.
//
// The adapter knows nothing of the library, the cache or the window: it turns a session (the token the sign-in gave)
// and a question into plain records, and every failure into a SourceError the interface can name.
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { SourceError, TIMEOUT_MS, safeImageOn, pick } = require('./source-common.cjs');

const HOSTS = { api: 'https://bd-api.kuwo.cn', lyric: 'https://mlyric.kuwo.cn' };
// what the Windows client says it is (upstream src/http.cjs desktopHeaders)
const CLIENT = { ua: 'Dart/3.3 (dart:io)', plat: 'win', channel: 'W1', ver: '1.1.7', svrver: '13' };
const SIGN_SALT = 'kuwotest';
const QR_PAGE = (key) =>
  `https://bodian-oia.kuwo.cn/bodian/download.html?${new URLSearchParams({ pageName: 'login_pc', pt: '3', id: key })}`;
/** the tiers, lowest first, and the file each is asked for by (upstream src/playback.cjs; its hi-res is plain FLAC) */
const TIERS = ['standard', 'exhigh', 'lossless'];
const FILES = {
  standard: { format: 'mp3', br: '128kmp3' },
  exhigh: { format: 'mp3', br: '320kmp3' },
  lossless: { format: 'flac', br: '2000kflac' },
};
/** the platform's answers: the sign-in no longer taken; no address for this song; only mainland China's networks;
 *  the QR code scanned but the sign-in not confirmed yet */
const SIGNED_OUT = 11012;
const NOT_PLAYABLE = 20018;
const REGION = 407;
const NOT_CONFIRMED = 11027;
/** checkRight's answers: a preview only; something more is needed (a purchase, a membership) */
const RIGHT_PREVIEW = 3;
const RIGHT_MORE = 7;
const SEARCH_PAGE = 30;
const LIST_PAGE = 100;
const LIST_MAX = 10000;
const KNOWN_MAX = 5000;
const MAX_BYTES = 8 * 1024 * 1024;
const IMAGE_HOSTS = /(^|\.)kuwo\.cn$/;

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
/** The Windows client's signature: the query's letters and digits sorted, the body's digest, the path (upstream
 *  src/http.cjs signQuery). */
function signQuery(path, params, body = '') {
  const query = new URLSearchParams(params).toString();
  let seed =
    SIGN_SALT +
    Array.from(query)
      .filter((ch) => /[a-z0-9]/i.test(ch))
      .sort()
      .join('');
  if (body) seed += md5(body + SIGN_SALT);
  return md5(seed + path);
}
/**
 * Bodian's word timing as a NetEase-style word-timed text (`[start,length](start,length,0)word`, milliseconds). The
 * platform hides each line's word times as pairs whose sum and difference, divided by factors its `[kuwo:]` tag gives in
 * octal, are the word's start within the line and its length (upstream src/lyrics.cjs). Empty when it has none.
 */
function wordTimed(content) {
  if (!/<-?\d+,-?\d+>/.test(content)) return '';
  const tag = /\[kuwo:([0-7]+)/.exec(content);
  const factors = tag ? parseInt(tag[1], 8) : 11;
  const startFactor = Math.trunc(factors / 10);
  const lengthFactor = factors % 10;
  if (!startFactor || !lengthFactor) return '';
  const out = [];
  for (const raw of content.split(/\r?\n/)) {
    const head = /^\[(\d+):(\d+)(?:\.(\d{1,3}))?\](.*)$/.exec(raw.trim());
    if (!head) continue;
    const at = (Number(head[1]) * 60 + Number(head[2])) * 1000 + Number((head[3] || '0').padEnd(3, '0'));
    const words = [];
    let cursor = 0;
    for (const m of head[4].matchAll(/<(-?\d+),(-?\d+)>([^<]*)/g)) {
      const a = Number(m[1]),
        b = Number(m[2]);
      // (a word never starts before the one ahead of it ends)
      const start = Math.max(Math.trunc(Math.abs((a + b) / (2 * startFactor))), cursor);
      const length = Math.max(1, Math.trunc(Math.abs((a - b) / (2 * lengthFactor))));
      cursor = start + length;
      if (m[3]) words.push(`(${at + start},${length},0)${m[3]}`);
    }
    if (words.length) out.push(`[${at},${cursor}]${words.join('')}`);
  }
  return out.join('\n');
}

/**
 * One request as the Windows client sends it: a GET may carry a JSON body (its playback routes sign one), which the
 * web's fetch refuses, so Node's own request is used. Answers the JSON; the listener's cancel and the time limit
 * stop it.
 */
function nodeRequest(url, { method = 'GET', headers = {}, body = '' }, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new SourceError('canceled'));
    const target = new URL(url);
    const lib = target.protocol === 'http:' ? http : https;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(value);
    };
    const req = lib.request(target, { method, headers }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          finish(new SourceError('service', 'too large'));
          req.destroy();
        } else chunks.push(chunk);
      });
      res.on('error', () => finish(new SourceError('network', 'interrupted')));
      res.on('end', () => {
        if (res.statusCode === 401) return finish(new SourceError('signed-out'));
        if (res.statusCode === 429) return finish(new SourceError('cooldown'));
        if (res.statusCode < 200 || res.statusCode >= 300)
          return finish(new SourceError('service', 'http ' + res.statusCode));
        try {
          let bytes = Buffer.concat(chunks);
          if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = zlib.gunzipSync(bytes, { maxOutputLength: MAX_BYTES });
          finish(null, JSON.parse(bytes.toString('utf8')));
        } catch {
          finish(new SourceError('service', 'body'));
        }
      });
    });
    const onAbort = () => {
      finish(new SourceError('canceled'));
      req.destroy();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      finish(new SourceError('network', 'timeout'));
      req.destroy();
    }, TIMEOUT_MS);
    req.on('error', () => finish(new SourceError('network', 'request')));
    if (body) req.setHeader('Content-Length', String(Buffer.byteLength(body)));
    req.end(body || undefined);
  });
}

function createBodian({ request = nodeRequest, hosts: given = {}, now = Date.now } = {}) {
  const hosts = { ...HOSTS, ...given };
  const known = new Map();
  const remember = (s) => {
    known.delete(s.id);
    known.set(s.id, s);
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value);
    return s;
  };

  /** One request, with the account's id and token (none: anonymous) and, where the route wants it, the signature. */
  async function call(
    session,
    path,
    { params = {}, body, method = 'GET', signed = false, lyric = false } = {},
    signal,
  ) {
    const c = (session && session.cookies) || {};
    const query = { ...params, uid: String(c.uid || '-1'), token: c.token || '' };
    const text = body === undefined ? '' : JSON.stringify(body);
    if (signed) {
      query.timestamp = String(now());
      query.sign = signQuery(path, query, text);
    }
    const url = new URL(path, lyric ? hosts.lyric : hosts.api);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const devid = session?.device?.devid || '';
    const headers = {
      'User-Agent': CLIENT.ua,
      plat: CLIENT.plat,
      channel: CLIENT.channel,
      ver: CLIENT.ver,
      svrver: CLIENT.svrver,
      'api-ver': 'application/json',
      brand: 'Windows',
      net: 'wifi',
      devid,
      qimei36: devid,
      'Content-Type': 'application/json',
      'Accept-Encoding': 'gzip',
      ...(c.token ? { uid: String(c.uid), token: c.token } : {}),
    };
    const json = await request(url.href, { method, headers, body: text }, signal);
    const code = Number(json?.code);
    if (code === 200) return json;
    if (code === SIGNED_OUT) throw new SourceError('signed-out');
    if (code === REGION) throw new SourceError('region');
    throw Object.assign(new SourceError('service', 'code ' + (json?.code ?? 'none')), { bodian: code });
  }

  /** a song record from a search hit or a playlist's song */
  function song(s) {
    const artists = Array.isArray(s.artists) ? s.artists : [{ name: s.artist }];
    return remember({
      id: String(s.id),
      // (`songName` is the shown title, with its version; `name` the bare one)
      title: String(s.songName || s.name || ''),
      artist: artists
        .map((a) => String(a?.name || ''))
        .filter(Boolean)
        .join(' / '),
      album: String(s.album || ''),
      cover: safeImageOn(String(s.albumPic || ''), IMAGE_HOSTS),
      duration: Math.max(0, Number(s.duration) || 0),
      // (a song taken off the platform is listed dimmed; whether this account may play another is the address's
      // answer, as the record's own fee marks do not tell it)
      state: s.offline === true || s.online === 0 ? 'gone' : 'ok',
      freeSign: String(s.freeSign || s.fsig || ''),
    });
  }
  /** the items of a list answer: `{}` or `[]` when empty, else the named field */
  const items = (data, field) => (Array.isArray(data) ? data : Array.isArray(data?.[field]) ? data[field] : []);
  const playlist = (p, source, mine, liked = false) => ({
    // (a list is read by its id and the kind it is, Bodian's `source`)
    id: `${source}:${p.id}`,
    name: String(p.name || ''),
    cover: safeImageOn(String(p.pic || ''), IMAGE_HOSTS),
    count: Number(p.musicCount ?? p.musicCnt) || 0,
    mine,
    liked,
  });

  return {
    id: 'bodian',
    caps: { signIn: 'qr', search: true, playlists: true, lyrics: true, tiers: TIERS },
    /** a fresh device: the id the Windows client makes up once and keeps (32 lowercase hex digits) */
    newDevice: () => ({ devid: crypto.randomBytes(16).toString('hex') }),
    restorable: (session) => /^[1-9]\d{0,19}$/.test(String(session?.cookies?.uid || '')) && !!session?.cookies?.token,
    thumb: (url) => (url ? url.replace(/(\/star\/(?:albumcover|starheads)\/)\d+(\/)/, '$1240$2') : ''),
    cover: (url) => (url ? url.replace(/(\/star\/(?:albumcover|starheads)\/)\d+(\/)/, '$1800$2') : ''),

    /** Start a QR sign-in: the key, and the page address the code shows (the Bodian app opens it). */
    async qrStart(session, signal) {
      const json = await call(null, '/api/ucenter/login/qrCode', { signed: true }, signal);
      const key = String(json?.data?.qrCode || '');
      if (!key) throw new SourceError('service', 'no key');
      return { key, url: QR_PAGE(key) };
    },
    async qrPoll(session, key, signal) {
      const json = await call(
        null,
        '/api/ucenter/login/qrCodeStatus',
        { params: { qrCode: key }, signed: true },
        signal,
      );
      const status = Number(json?.data?.status);
      if (status === 1) return { state: 'waiting' };
      if (status === 2) return { state: 'expired' };
      if (status !== 3) throw new SourceError('service', 'qr ' + status);
      let login;
      try {
        login = (
          await call(
            null,
            '/api/ucenter/users/login',
            { method: 'POST', body: { authType: 10, qrCode: key }, signed: true },
            signal,
          )
        ).data;
      } catch (error) {
        if (error?.bodian === NOT_CONFIRMED) return { state: 'scanned' };
        throw error;
      }
      // (one account named throughout the answer, or none taken: upstream src/auth.cjs loginIdentity)
      const user = login?.userInfo || login?.user || {};
      const ids = [login?.id, login?.uid, user.id, user.uid].filter((v) => v != null).map(String);
      if (!ids.length || !/^[1-9]\d{0,19}$/.test(ids[0]) || ids.some((v) => v !== ids[0]))
        throw new SourceError('service', 'identity');
      if (typeof login?.token !== 'string' || !login.token.trim()) throw new SourceError('service', 'no token');
      return {
        state: 'done',
        cookies: {
          uid: ids[0],
          token: login.token,
          nickname: String(user.nickname || ''),
          avatar: String(user.headImg || user.avatarUrl || ''),
        },
      };
    },
    /** Who is signed in, as the sign-in said (Bodian has no profile route the client reads; whether the account has a
     *  membership is not told). */
    async account(session) {
      const c = session.cookies;
      return {
        id: String(c.uid),
        name: String(c.nickname || c.uid),
        avatar: safeImageOn(String(c.avatar || ''), IMAGE_HOSTS),
        member: null,
      };
    },
    async signOut() {},

    async search(session, q, page, signal) {
      const json = await call(
        session,
        '/api/search/music/list',
        { params: { keyword: q, correct: 1, pn: page, rn: SEARCH_PAGE } },
        signal,
      );
      const found = items(json.data, 'resultList').filter((s) => s?.id);
      const total = Number(json.data?.total);
      return {
        songs: found.map(song),
        more:
          found.length > 0 && (Number.isFinite(total) ? (page + 1) * SEARCH_PAGE < total : found.length >= SEARCH_PAGE),
      };
    },
    /** The account's playlists: its liked songs first, then the ones it made, then the ones it saved (no albums). */
    async playlists(session, uid, signal) {
      const user = { userId: String(uid), fromUid: String(uid) };
      const lists = [];
      const [made, liked] = await Promise.all([
        call(session, '/api/service/playlist/userCreate', { params: user }, signal),
        call(session, '/api/service/playlist/fond', { params: user }, signal),
      ]);
      // (the account's own lists, the liked one among them, are read as kind 5; saved ones by their own kind)
      if (liked.data?.id) lists.push({ ...playlist(liked.data, 5, true, true), name: liked.data.name || '我喜欢' });
      for (const p of items(made.data, 'playLists')) if (p?.id) lists.push(playlist(p, 5, true));
      for (let pn = 1, more = true; more && pn <= 20; pn++) {
        const saved = await call(
          session,
          '/api/service/collect/4/list',
          { params: { ...user, pn, rn: LIST_PAGE } },
          signal,
        );
        const page = items(saved.data, 'playLists');
        // (saved albums share this list: kind 6)
        for (const p of page)
          if (p?.id && Number(p.sourceType) !== 6) lists.push(playlist(p, Number(p.sourceType) || 4, false));
        const total = Number(saved.data?.total);
        more = page.length > 0 && (Number.isFinite(total) ? pn * LIST_PAGE < total : page.length >= LIST_PAGE);
      }
      return lists;
    },
    /**
     * What the platform puts forward: the playlists its Discover page recommends (bodian-music-api 0.1.2
     * `recommendations`, service/finds/playlist). Bodian has no charts of its own to read.
     */
    async discover(session, signal) {
      const json = await call(session, '/api/service/finds/playlist', {}, signal);
      // (its playlists come in groups: data.lists[].playLists[])
      const found = items(json.data, 'lists').flatMap((g) => items(g, 'playLists'));
      return {
        charts: [],
        lists: found
          .filter((p) => p?.id)
          .map((p) => {
            const r = playlist(p, Number(p.source ?? p.sourceType) || 4, false);
            return { id: r.id, name: r.name, cover: r.cover, count: r.count };
          }),
      };
    },
    /** A playlist's song ids, in its order (the songs themselves remembered for the details asked next). */
    async playlistIds(session, id, signal) {
      const [source, list] = String(id).split(':');
      if (!/^\d+$/.test(list || '')) throw new SourceError('gone');
      const ids = [];
      // (the server leaves out songs it no longer offers: pages are counted by what was asked, not what came)
      for (let pn = 1; (pn - 1) * LIST_PAGE < LIST_MAX; pn++) {
        const json = await call(
          session,
          `/api/service/playlist/${list}/musicList`,
          { params: { source: Number(source) || 4, pn, rn: LIST_PAGE } },
          signal,
        );
        const page = items(json.data, 'list');
        for (const s of page) if (s?.id) ids.push(song(s).id);
        const total = Number(json.data?.total);
        if (!page.length || (Number.isFinite(total) ? pn * LIST_PAGE >= total : page.length < LIST_PAGE)) break;
      }
      return ids;
    },
    // (the records were remembered from the list or search they came in; one not seen since the app started is
    // left out — the catalogue keeps what the lists hold)
    async details(session, ids) {
      return ids.map((id) => known.get(id)).filter(Boolean);
    },

    /**
     * The address of one song at the best tier up to `tier` the account may play. Bodian is asked first whether the
     * account may play the song: one it would give only a preview of, or that needs more than the account has, is not
     * asked for.
     */
    async lease(session, id, tier, expected, signal, meta) {
      if (!/^\d{1,20}$/.test(String(id))) throw new SourceError('gone');
      const freeSign = String((known.get(id) || meta || {}).freeSign || '');
      const right = (
        await call(
          session,
          '/api/play/music/v2/checkRight',
          { params: { musicId: id, freeSign }, body: { musicId: Number(id), freeSign }, signed: true },
          signal,
        )
      ).data;
      const status = Number(right?.status);
      if (status === RIGHT_PREVIEW || status === RIGHT_MORE || right?.status === undefined)
        throw new SourceError('locked');
      const top = Math.max(0, TIERS.indexOf(TIERS.includes(tier) ? tier : 'exhigh'));
      for (const t of TIERS.slice(0, top + 1).reverse()) {
        const body = { devId: session.device.devid, musicId: Number(id), ...FILES[t], freeSign };
        let audio;
        try {
          audio = (
            await call(
              session,
              '/api/play/music/v2/audioUrl',
              { params: { ...body, musicId: id }, body, signed: true },
              signal,
            )
          ).data;
        } catch (error) {
          if (error?.bodian === NOT_PLAYABLE) continue;
          throw error;
        }
        const url = String(audio?.audioHttpsUrl || audio?.audioUrl || '');
        if (!/^https?:\/\//.test(url)) continue;
        return { url, tier: t, format: FILES[t].format, size: 0, md5: '', length: expected || 0 };
      }
      throw new SourceError('locked');
    },
    /** The platform's lyrics of a song: the lines, and their words' times where Bodian has them. */
    async lyrics(session, id, signal) {
      const query = `type=lyric&req=2&lrcx=1&rid=${id}&songname=&artist=&corp=kuwo&fromchannel=bodian`;
      const json = await call(
        session,
        '/mobi.s',
        { params: { f: 'bodian', q: Buffer.from(query).toString('base64') }, lyric: true },
        signal,
      );
      const content =
        typeof json?.data?.content === 'string' ? Buffer.from(json.data.content, 'base64').toString('utf8') : '';
      return {
        lrc: content.replace(/<-?\d+,-?\d+>/g, '').replace(/\[kuwo:[^\]]*\]/g, ''),
        yrc: wordTimed(content),
        translation: '',
        transliteration: '',
      };
    },
  };
}

module.exports = { createBodian, TIERS, signQuery, wordTimed, nodeRequest };
