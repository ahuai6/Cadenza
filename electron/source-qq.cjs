// QQ Music as a source: sign-in with the listener's own QQ account (the QR code QQ's own web sign-in shows, scanned with
// the phone's QQ), search, their playlists and liked songs, the address of a song at the best tier their account may
// play (never a way around a membership: an account the platform gives no address is told so, and a preview file is
// never asked for), and the platform's lyrics. The requests are the ones QQ Music's own clients make (routes, fields
// and constants from the open-source library Folia's QQ module uses: @yakult-green-tea/qq-music-api 3.3.9, MIT). Its
// fallback that asks again as the web player once the Android client is refused is not followed. These are
// unofficial interfaces: the platform may change or refuse them at any time, and the interface says so.
//
// The adapter knows nothing of the library, the cache or the window: it turns a session (the credential the sign-in
// gave) and a question into plain records, and every failure into a SourceError the interface can name.
const crypto = require('node:crypto');
const { SourceError, send, jsonOf, safeImageOn, pick } = require('./source-common.cjs');
const { playLyrics } = require('./qq-lyrics.cjs');

const HOSTS = {
  ptlogin: 'https://xui.ptlogin2.qq.com',
  graph: 'https://graph.qq.com',
  musicu: 'https://u.y.qq.com',
  lyric: 'https://c.y.qq.com',
};
// QQ's web sign-in as QQ Music's site starts it (ptlogin2), then QQ Connect's authorisation for QQ Music; the address
// QQ Connect sends its code back to, as the site's own form writes it (already encoded once)
const PTLOGIN_APP_ID = '716027609';
const CONNECT_CLIENT_ID = '100497308';
const LOGIN_JUMP = 'https://graph.qq.com/oauth2.0/login_jump';
const REDIRECT = 'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https%3A%2F%2Fy.qq.com%2F';
// what the Android client says it is (upstream protocol/clientProfiles.js, services/auth/androidDevice.js)
const ANDROID = { ct: 11, version: 14090008, chid: '10003505', appId: 'qqmusic', osRelease: '10' };
const ANDROID_UA = `QQMusic ${ANDROID.version}(android ${ANDROID.osRelease})`;
// the anonymous light client, for a search the signed-in route refuses (upstream services/search/search.js)
const LITE_COMM = {
  ct: 11,
  cv: '1003006',
  v: '1003006',
  tmeAppID: 'qqmusiclight',
  nettype: 'NETWORK_WIFI',
  udid: '0',
  uid: '0',
};
/** the tiers this source offers, lowest first, and the file each one is: its name's prefix and extension
 *  (upstream protocol/playbackFiles.js; the hi-res file is not among those the library knows, so it is not offered) */
const TIERS = ['standard', 'exhigh', 'lossless'];
const FILES = {
  standard: { prefix: 'M500', ext: '.mp3', size: 'size_128mp3', format: 'mp3' },
  exhigh: { prefix: 'M800', ext: '.mp3', size: 'size_320mp3', format: 'mp3' },
  lossless: { prefix: 'F000', ext: '.flac', size: 'size_flac', format: 'flac' },
};
/** the platform's answers: the credential is no longer taken; asked too often */
const SIGNED_OUT = new Set([1000, 104400, 104401]);
const TOO_OFTEN = new Set([104604]);
/** the platform's search answer for a request it will not take signed in (upstream businessCodes: search 2001) */
const SEARCH_REFUSED = 2001;
/** a song QQ no longer offers on any of its clients (`action.switch` bit 27, Folia's qqAvailability takenDown) */
const TAKEN_DOWN = 0x8000000;
const COOLDOWN_MS = 60000;
const SEARCH_PAGE = 20;
const LIST_PAGE = 100;
/** a chart's id as a playlist's: read by the chart routes, not the playlist's */
const CHART = 'top:';
/** a chart's songs read at most (the platform answers up to this many at once) */
const CHART_MAX = 100;
/** recommended playlists asked for on the search shelf */
const DISCOVER_LISTS = 18;
/** a playlist read stops here (the platform's own clients page no further) */
const LIST_MAX = 10000;
/** song records remembered from lists and searches, for details asked by id */
const KNOWN_MAX = 5000;
const COVER = (mid, size) => (mid ? `https://y.gtimg.cn/music/photo_new/T002R${size}x${size}M000${mid}.jpg` : '');
const IMAGE_HOSTS = /(^|\.)(gtimg\.cn|qpic\.cn|qlogo\.cn|qq\.com)$/;

/** QQ's string hash (ptqrtoken from qrsig, g_tk from p_skey) */
const hash33 = (value, initial) => {
  let result = initial;
  for (const ch of value) result += (result << 5) + ch.charCodeAt(0);
  return result & 0x7fffffff;
};

function createQq({ fetch, hosts: given = {}, now = Date.now } = {}) {
  const hosts = { ...HOSTS, ...given };
  let coolUntil = 0;
  const known = new Map();
  /** what each account's membership is known to be (true, false; absent: not known) */
  const members = new Map();
  /** a record as this account sees it: a song only a membership plays, dimmed for an account known to have none */
  const shown = (session, r) =>
    r.state === 'ok' && r.members && members.get(String(session.cookies?.musicid)) === false
      ? { ...r, state: 'locked' }
      : r;
  const remember = (s) => {
    known.delete(s.id);
    known.set(s.id, s);
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value);
    return s;
  };

  /** One musicu request as the Android client makes it: the account's credential in the comm and the cookies. */
  async function musicu(session, module, method, param, signal, { anonymous = false } = {}) {
    if (now() < coolUntil) throw new SourceError('cooldown');
    const c = session?.cookies || {};
    const uin = String(c.str_musicid || c.musicid || '');
    const comm = anonymous
      ? LITE_COMM
      : {
          ct: ANDROID.ct,
          cv: ANDROID.version,
          v: ANDROID.version,
          chid: ANDROID.chid,
          tmeAppID: ANDROID.appId,
          QIMEI: '',
          QIMEI36: '',
          OpenUDID: session.device.udid,
          udid: session.device.udid,
          OpenUDID2: session.device.udid,
          aid: session.device.aid,
          os_ver: ANDROID.osRelease,
          ...(c.musickey ? { qq: uin, authst: c.musickey, tmeLoginType: Number(c.loginType) || 2 } : {}),
        };
    const headers = anonymous
      ? { 'User-Agent': 'okhttp/3.14.9', Cookie: 'tmeLoginType=-1' }
      : {
          'User-Agent': ANDROID_UA,
          ...(c.musickey
            ? { Cookie: `uin=${uin}; qqmusic_uin=${uin}; qm_keyst=${c.musickey}; qqmusic_key=${c.musickey}` }
            : {}),
        };
    const response = await send(
      fetch,
      `${hosts.musicu}/cgi-bin/musicu.fcg`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ comm, req_0: { module, method, param } }),
      },
      signal,
    );
    if (response.status === 429) {
      coolUntil = now() + COOLDOWN_MS;
      throw new SourceError('cooldown');
    }
    const json = await jsonOf(response, signal);
    const item = json?.req_0 || {};
    const code = Number(item.code ?? json?.code ?? -1);
    if (SIGNED_OUT.has(code)) throw new SourceError('signed-out');
    if (TOO_OFTEN.has(code)) {
      coolUntil = now() + COOLDOWN_MS;
      throw new SourceError('cooldown');
    }
    if (Number(json?.code ?? 0) !== 0 || code !== 0)
      throw Object.assign(new SourceError('service', 'code ' + code), { qq: code });
    return item.data || {};
  }

  /** a song record from what any route gave (a search hit, a playlist's song, a song's detail) */
  function song(s) {
    const singers = Array.isArray(s.singer) ? s.singer : [];
    const album = s.album || {};
    const file = s.file || {};
    const sizes = {};
    for (const [tier, f] of Object.entries(FILES)) sizes[tier] = Number(file[f.size] || 0);
    const mid = String(pick(s, 'mid', 'songmid') || '');
    const down = (Number(s.action?.switch) & TAKEN_DOWN) !== 0;
    return remember({
      id: mid,
      // (the numeric id: QQ's lyrics route asks by it)
      songId: /^\d+$/.test(String(s.id ?? s.songid ?? '')) ? String(s.id ?? s.songid) : '',
      title: String(pick(s, 'title', 'name', 'songname') || ''),
      artist: singers
        .map((a) => String(a?.name || a?.title || ''))
        .filter(Boolean)
        .join(' / '),
      album: String(pick(album, 'name', 'title') || ''),
      cover: COVER(String(pick(album, 'mid', 'pmid') || ''), 800),
      duration: Number(s.interval || 0),
      // (a song the platform has no file of at all is listed dimmed; whether this account may play it is the address's
      // answer)
      state: !down && (Object.values(sizes).some((n) => n > 0) || !file.media_mid) ? 'ok' : 'gone',
      // (QQ's mark of a song whose playing is paid for: a green or super membership plays it — 4.0.0-alpha.31)
      members: Number(s.pay?.pay_play ?? s.pay?.payplay) === 1,
      media: String(file.media_mid || ''),
      sizes,
    });
  }
  /** each chart's latest issue, as the chart list named it (GetDetail is asked for that issue) */
  const periods = new Map();
  /** A chart's song ids, its latest issue (upstream services/recommend/catalog.js toplistSongsResult: the key is
   *  `topid`, lowercase — the camel-case one some clients send is ignored; both are sent). */
  async function chartIds(session, top, signal) {
    const n = Number(top);
    if (!Number.isInteger(n) || n <= 0) throw new SourceError('gone');
    const data = await musicu(
      session,
      'musicToplist.ToplistInfoServer',
      'GetDetail',
      { topid: n, topId: n, offset: 0, num: CHART_MAX, period: periods.get(n) || '' },
      signal,
    );
    const songs = Array.isArray(data.songInfoList) ? data.songInfoList : [];
    if (!songs.length) throw new SourceError('gone');
    return songs.map((s) => song(s).id).filter(Boolean);
  }
  /** a song's record by its id: remembered from a list or a search, else asked for */
  async function detail(session, id, signal) {
    if (known.has(id)) return known.get(id);
    const data = await musicu(
      session,
      'music.pf_song_detail_svr',
      'get_song_detail_yqq',
      { song_type: 0, song_mid: id },
      signal,
    );
    if (!data.track_info?.mid) throw new SourceError('gone');
    return song(data.track_info);
  }

  return {
    id: 'qq',
    caps: { signIn: 'qr', search: true, playlists: true, lyrics: true, tiers: TIERS },
    /** which way of getting lyrics a song kept earlier had them from: 2 since QQ's clients' route (4.0.0-alpha.32) */
    lyricsVersion: 2,
    /** a fresh device for a new sign-in: the ids the Android client makes up once and keeps */
    newDevice: () => ({
      udid: crypto.randomBytes(16).toString('hex'),
      aid: crypto.randomBytes(8).toString('hex'),
      guid: crypto.randomBytes(16).toString('hex'),
    }),
    /** whether a saved session can be used again */
    restorable: (session) => !!session?.cookies?.musickey && /^\d+$/.test(String(session.cookies.musicid || '')),
    thumb: (url) => (url ? url.replace(/R800x800/, 'R300x300') : ''),
    cover: (url) => url || '',

    /** Start a QR sign-in: QQ's code as a picture (its sign-in service draws it) and the key to ask about. */
    async qrStart(session, signal) {
      const url = new URL(`${hosts.ptlogin}/ssl/ptqrshow`);
      url.search = new URLSearchParams({
        appid: PTLOGIN_APP_ID,
        e: '2',
        l: 'M',
        s: '3',
        d: '72',
        v: '4',
        t: String(Math.random()),
        daid: '383',
        pt_3rd_aid: CONNECT_CLIENT_ID,
        u1: LOGIN_JUMP,
      }).toString();
      const response = await send(fetch, url.href, { method: 'GET', redirect: 'manual' }, signal);
      const qrsig = cookie(response, 'qrsig');
      const bytes = Buffer.from(await response.arrayBuffer());
      if (response.status !== 200 || !qrsig || !isPng(bytes)) throw new SourceError('service', 'qr');
      return { key: qrsig, image: 'data:image/png;base64,' + bytes.toString('base64') };
    },
    /** Where the sign-in stands; once confirmed on the phone, QQ's sign-in is exchanged for QQ Music's credential. */
    async qrPoll(session, qrsig, signal) {
      const url = new URL(`${hosts.ptlogin}/ssl/ptqrlogin`);
      url.search = new URLSearchParams({
        u1: LOGIN_JUMP,
        from_ui: '1',
        aid: PTLOGIN_APP_ID,
        daid: '383',
        pt_3rd_aid: CONNECT_CLIENT_ID,
        ptqrtoken: String(hash33(qrsig, 0)),
      }).toString();
      const response = await send(
        fetch,
        url.href,
        { headers: { Cookie: `qrsig=${qrsig}` }, redirect: 'manual' },
        signal,
      );
      const args = ptuiArgs(await response.text());
      const code = Number(args[0]);
      if (code === 66) return { state: 'waiting' };
      if (code === 67) return { state: 'scanned' };
      if (code === 65) return { state: 'expired' };
      if (code !== 0) throw new SourceError('service', 'qr ' + code);
      return { state: 'done', cookies: await exchange(args[2], signal) };
    },
    async account(session, signal) {
      const c = session.cookies;
      const uin = String(c.str_musicid || c.musicid);
      // (who it is from the credential, under whatever the profile answers: a profile that does not answer leaves the
      // account named by its number, as the upstream library does, instead of failing the sign-in — 4.0.0-alpha.30.1)
      let info = {};
      try {
        const data = await musicu(session, 'music.UserInfo.userInfoServer', 'GetLoginUserInfo', {}, signal);
        info = data.info || data;
      } catch (error) {
        if (error?.code === 'signed-out' || error?.code === 'canceled') throw error;
        console.warn('[qq] profile', error?.message);
      }
      let member = null;
      try {
        const vip = await musicu(session, 'userInfo.VipQueryServer', 'SRFVipQuery_V2', { uin_list: [uin] }, signal);
        const v = vip.infoMap?.[uin] || {};
        // (upstream services/user/vip.js vipLevelOf: HugeVip 1 is the super membership; HugeVip 0 with iVipFlag 1 the
        // green one, with iVipFlag 0 none; anything else is not known, and not taken for none)
        const huge = Number(v.HugeVip),
          green = Number(v.iVipFlag);
        member = huge === 1 ? true : huge === 0 && (green === 0 || green === 1) ? green === 1 : null;
      } catch (error) {
        if (error?.code === 'signed-out' || error?.code === 'canceled') throw error;
      }
      if (member !== null) members.set(String(c.musicid), member);
      return {
        id: uin,
        name: String(pick(info, 'nick', 'nickname', 'name') || uin),
        avatar: safeImageOn(String(pick(info, 'logo', 'avatarUrl', 'headpic') || ''), IMAGE_HOSTS),
        member,
      };
    },
    // (nothing to tell the platform: the credential is let go here)
    async signOut() {},

    async search(session, q, page, signal) {
      const param = (type) => ({
        search_id: String(crypto.randomInt(1e8, 1e9)) + String(crypto.randomInt(1e8, 1e9)),
        remoteplace: 'search.android.keyboard',
        query: q,
        search_type: type,
        num_per_page: SEARCH_PAGE,
        page_num: page + 1,
        highlight: 0,
        nqc_flag: 0,
        page_id: 1,
        grp: 1,
      });
      let data;
      try {
        data = await musicu(session, 'music.search.SearchCgiService', 'DoSearchForQQMusicLite', param(0), signal);
      } catch (error) {
        // (a song search the signed-in route refuses is asked as the light client does, anonymously)
        if (error?.qq !== SEARCH_REFUSED) throw error;
        data = await musicu(session, 'music.search.SearchCgiService', 'DoSearchForQQMusicLite', param(7), signal, {
          anonymous: true,
        });
      }
      const found = data.body?.item_song || [];
      return {
        songs: found.map((s) => shown(session, song(s))),
        more: Number(data.meta?.nextpage) > 0 && found.length > 0,
      };
    },
    /** The account's playlists, its liked songs first, then the ones it made, then the ones it saved. */
    async playlists(session, uid, signal) {
      const lists = [{ id: 'liked', name: '我喜欢', cover: '', count: 0, mine: true, liked: true }];
      const made = await musicu(
        session,
        'music.musicasset.PlaylistBaseRead',
        'GetPlaylistByUin',
        { uin: String(uid) },
        signal,
      );
      for (const p of made.v_playlist || []) {
        const id = String(pick(p, 'tid', 'dissid', 'id') || '');
        // (the liked songs are a list of the account's too: dirid 201, read by that number)
        if (Number(pick(p, 'dirId', 'dirid')) === 201) {
          lists[0].count = Number(pick(p, 'songNum', 'songnum', 'song_cnt', 'total') || 0);
          continue;
        }
        if (id && id !== '0') lists.push(playlist(p, id, true));
      }
      const encryptUin = String(session.cookies.encryptUin || '');
      if (encryptUin)
        for (let offset = 0, more = true; more && offset < 1000; offset += 100) {
          const saved = await musicu(
            session,
            'music.musicasset.PlaylistFavRead',
            'CgiGetPlaylistFavInfo',
            { uin: encryptUin, offset, size: 100 },
            signal,
          ).catch((error) => {
            if (error?.code === 'signed-out') throw error;
            return {};
          });
          for (const p of saved.v_list || []) {
            const id = String(pick(p, 'tid', 'dissid', 'id') || '');
            if (id && id !== '0') lists.push(playlist(p, id, false));
          }
          more = (saved.hasmore === true || saved.hasmore === 1) && (saved.v_list || []).length > 0;
        }
      return lists;
    },
    /** A playlist's song ids, in its order (the songs themselves remembered for the details asked next). */
    async playlistIds(session, id, signal) {
      if (String(id).startsWith(CHART)) return chartIds(session, String(id).slice(CHART.length), signal);
      const liked = id === 'liked';
      const ids = [];
      for (let begin = 0; begin < LIST_MAX; begin += LIST_PAGE) {
        const data = await musicu(
          session,
          'music.srfDissInfo.DissInfo',
          'CgiGetDiss',
          {
            disstid: liked ? 0 : Number(id) || 0,
            dirid: liked ? 201 : 0,
            tag: true,
            song_begin: begin,
            song_num: LIST_PAGE,
            userinfo: true,
            orderlist: true,
            enc_host_uin: String(session.cookies.encryptUin || ''),
          },
          signal,
        );
        const page = data.songlist || [];
        for (const s of page) ids.push(song(s).id);
        const total = Number(data.total_song_num || 0);
        if (!page.length || (total && ids.length >= total) || !(data.hasmore === 1 || data.hasmore === true || total))
          break;
      }
      return ids.filter(Boolean);
    },
    /**
     * What the platform puts forward: its charts, by group (upstream catalog.js toplistsResult, GetAll), and the
     * playlists its square recommends (recommendPlaylists.js, GetRecommendFeed). Either may fail alone.
     */
    async discover(session, signal) {
      const [top, rec] = await Promise.all([
        musicu(session, 'musicToplist.ToplistInfoServer', 'GetAll', {}, signal).catch(() => null),
        musicu(
          session,
          'music.playlist.PlaylistSquare',
          'GetRecommendFeed',
          { From: 0, Size: DISCOVER_LISTS },
          signal,
        ).catch(() => null),
      ]);
      if (!top && !rec) throw new SourceError('service', 'discover');
      const charts = [];
      for (const g of top?.group || [])
        for (const t of g?.toplist || []) {
          const n = Number(t?.topId);
          if (!n) continue;
          if (t.period) periods.set(n, String(t.period));
          charts.push({
            id: CHART + n,
            name: String(t.title || ''),
            cover: safeImageOn(String(pick(t, 'headPicUrl', 'frontPicUrl', 'musichallPicUrl') || ''), IMAGE_HOSTS),
            // (the chart's own words are mostly empty: its first song says what it is now)
            note: String(
              t.intro ||
                (t.song?.[0]?.title ? [t.song[0].title, t.song[0].singerName].filter(Boolean).join(' - ') : ''),
            ),
          });
        }
      const lists = [];
      for (const item of rec?.List || []) {
        const b = item?.Playlist?.basic;
        const id = String(b?.tid || '');
        if (!id || id === '0') continue;
        const c = b.cover || {};
        lists.push({
          id,
          name: String(b.title || ''),
          cover: safeImageOn(String(pick(c, 'medium_url', 'default_url', 'big_url', 'small_url') || ''), IMAGE_HOSTS),
          count: Number(b.song_cnt || 0),
        });
      }
      return { charts, lists };
    },
    async details(session, ids, signal) {
      const out = [];
      for (const id of ids) {
        try {
          out.push(shown(session, await detail(session, id, signal)));
        } catch (error) {
          if (error?.code !== 'gone' && error?.code !== 'service') throw error;
        }
      }
      return out;
    },

    /**
     * The address of one song at the best tier up to `tier` the account may play. Only full files are asked for; one
     * the platform gives no address for is a song this account may not play, and nothing else is tried.
     */
    async lease(session, id, tier, expected, signal) {
      const s = await detail(session, id, signal);
      const top = Math.max(0, TIERS.indexOf(TIERS.includes(tier) ? tier : 'exhigh'));
      // (the tiers this song has a file of, best first; sizes unknown: all of them)
      const sized = Object.values(s.sizes).some((n) => n > 0);
      const tiers = TIERS.slice(0, top + 1)
        .reverse()
        .filter((t) => !sized || s.sizes[t] > 0);
      if (!tiers.length) throw new SourceError('gone');
      const names = tiers.map((t) => FILES[t].prefix + s.id + (s.media || s.id) + FILES[t].ext);
      const c = session.cookies;
      const data = await musicu(
        session,
        'music.vkey.GetVkey',
        'UrlGetVkey',
        {
          filename: names,
          guid: session.device.guid,
          songmid: names.map(() => s.id),
          songtype: names.map(() => 0),
          uin: String(c.str_musicid || c.musicid),
          ctx: 0,
        },
        signal,
      );
      const hosts = (data.sip || []).filter((h) => /^https?:\/\//.test(h));
      const host = hosts[0] || 'https://isure.stream.qqmusic.qq.com/';
      const answers = data.midurlinfo || [];
      for (let i = 0; i < tiers.length; i++) {
        const a = answers.find((x) => x.filename === names[i]) || answers[i];
        const purl = String(a?.purl || a?.wifiurl || '');
        if (!purl) continue;
        // (a preview's file, never asked for, is refused should it come)
        if (/^RS02/.test(purl)) throw new SourceError('preview');
        return {
          url: new URL(purl, host).href,
          tier: tiers[i],
          format: FILES[tiers[i]].format,
          size: s.sizes[tiers[i]] || 0,
          md5: '',
          length: s.duration || expected || 0,
        };
      }
      throw new SourceError('locked');
    },
    /** The platform's lyrics of a song: the line-timed text, a translation and a reading. */
    async lyrics(session, id, signal) {
      // (QQ's own clients' route first: word-timed QRC with the translation and the reading — 4.0.0-alpha.32; the web
      // route below answers only lines, often without a translation)
      const s = known.get(id) || (await detail(session, id, signal).catch(() => null));
      if (s?.songId) {
        const play = await playLyrics((u, init, sig) => send(fetch, u, init, sig), hosts.musicu, s, signal).catch(
          (error) => {
            if (error?.code === 'canceled') throw error;
            return null;
          },
        );
        if (play && (play.yrc || play.lrc)) return play;
      }
      const url = new URL(`${hosts.lyric}/lyric/fcgi-bin/fcg_query_lyric_new.fcg`);
      url.search = new URLSearchParams({ songmid: id, format: 'json', nobase64: '1', g_tk: '5381' }).toString();
      const response = await send(fetch, url.href, { headers: { Referer: 'https://y.qq.com/' } }, signal);
      const json = await jsonOf(response, signal);
      if (Number(json?.code ?? json?.retcode ?? -1) !== 0)
        return { lrc: '', yrc: '', translation: '', transliteration: '' };
      return {
        lrc: lyricText(json.lyric),
        yrc: '',
        translation: lyricText(json.trans),
        transliteration: lyricText(json.roma),
      };
    },
  };

  /** QQ's sign-in, confirmed on the phone, exchanged for QQ Music's credential (upstream services/auth/ptlogin.js) */
  async function exchange(checkSig, signal) {
    const sig = trusted(checkSig, 'ssl.ptlogin2.graph.qq.com', '/check_sig');
    const checked = await send(fetch, sig, { redirect: 'manual' }, signal);
    if (checked.status !== 302) throw new SourceError('service', 'check_sig');
    const jump = trusted(checked.headers.get('location') || '', 'graph.qq.com', '/oauth2.0/login_jump');
    const names = ['p_uin', 'p_skey', 'pt_oauth_token'];
    const values = names.map((n) => cookie(checked, n, 'graph.qq.com'));
    if (values.some((v) => !v)) throw new SourceError('service', 'graph cookies');
    const jar = names.map((n, i) => `${n}=${values[i]}`).join('; ');
    const jumped = await send(fetch, jump, { redirect: 'manual' }, signal);
    await jumped.arrayBuffer().catch(() => {});
    const state = crypto.randomBytes(16).toString('hex');
    const authorized = await send(
      fetch,
      `${hosts.graph}/oauth2.0/authorize`,
      {
        method: 'POST',
        redirect: 'manual',
        headers: { Cookie: jar, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          response_type: 'code',
          client_id: CONNECT_CLIENT_ID,
          redirect_uri: REDIRECT,
          scope: 'get_user_info,get_app_friends',
          state,
          switch: '',
          from_ptlogin: '1',
          src: '1',
          update_auth: '1',
          openapi: '1010_1030',
          g_tk: String(hash33(values[1], 5381)),
          auth_time: String(now()),
          ui: crypto.randomUUID(),
        }).toString(),
      },
      signal,
    );
    if (authorized.status !== 302) throw new SourceError('service', 'authorize');
    const back = new URL(trusted(authorized.headers.get('location') || '', 'y.qq.com', '/portal/wx_redirect.html'));
    const code = back.searchParams.get('code') || '';
    if (!/^[A-F0-9]{32}$/.test(code) || back.searchParams.get('state') !== state)
      throw new SourceError('service', 'authorize code');
    const response = await send(
      fetch,
      `${hosts.musicu}/cgi-bin/musicu.fcg`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: JSON.stringify({
          comm: { g_tk: 5381, platform: 'yqq', ct: 24, cv: 0 },
          req: { module: 'QQConnectLogin.LoginServer', method: 'QQLogin', param: { code } },
        }),
      },
      signal,
    );
    const json = await jsonOf(response, signal);
    const d = json?.req?.data;
    if (Number(json?.code) !== 0 || Number(json?.req?.code) !== 0 || !d?.musickey || !/^\d+$/.test(String(d.musicid)))
      throw new SourceError('service', 'login ' + (json?.req?.code ?? json?.code));
    // (what later requests need of the credential, nothing more)
    return {
      musicid: String(d.musicid),
      str_musicid: String(d.str_musicid || d.musicid),
      musickey: String(d.musickey),
      loginType: Number(d.loginType) || 2,
      encryptUin: String(d.encryptUin || ''),
      refresh_key: String(d.refresh_key || ''),
      refresh_token: String(d.refresh_token || ''),
      expiresAt:
        Number(d.musickeyCreateTime) > 0 && Number(d.keyExpiresIn) > 0
          ? (Number(d.musickeyCreateTime) + Number(d.keyExpiresIn)) * 1000
          : 0,
    };
  }
  /** an address QQ redirected to, taken only on the host and path expected */
  function trusted(raw, host, pathname) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      throw new SourceError('service', 'redirect');
    }
    if (url.protocol !== 'https:' || url.hostname !== host || url.pathname !== pathname || url.username || url.hash)
      throw new SourceError('service', 'redirect');
    return url.href;
  }
}

function playlist(p, id, mine) {
  return {
    id,
    name: String(pick(p, 'dirName', 'title', 'name', 'dissname') || ''),
    cover: safeImageOn(
      String(pick(p, 'bigpicUrl', 'picUrl', 'picurl', 'coverUrl', 'logo', 'albumPicUrl') || ''),
      IMAGE_HOSTS,
    ),
    count: Number(pick(p, 'songNum', 'songnum', 'song_cnt', 'total', 'songCount') || 0),
    mine,
    liked: false,
  };
}
/** the arguments of QQ's `ptuiCB('code','',url,...)` answer */
function ptuiArgs(body) {
  const m = /ptuiCB\((.*)\)/s.exec(body || '');
  if (!m) throw new SourceError('service', 'qr answer');
  // (each argument's escapes read: the address comes with `\x26` and the like in place of its characters, and taken as
  // written it was a wrong address — 4.0.0-alpha.30.1)
  return [...m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((x) =>
    x[1].replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)/g, (_, e) =>
      e.length > 1 ? String.fromCharCode(parseInt(e.slice(1), 16)) : ({ n: '\n', r: '\r', t: '\t' }[e] ?? e),
    ),
  );
}
/** a cookie an answer set: on `domain` when one is given (an answer sets the same name for several domains, clearing
 *  the others), and never one it clears (empty, or Max-Age=0) — 4.0.0-alpha.30.1: the last of the name was taken */
function cookie(response, name, domain) {
  let found = '';
  for (const line of response.headers.getSetCookie?.() ?? []) {
    const parts = line.split(';').map((p) => p.trim());
    const at = parts[0].indexOf('=');
    if (at <= 0 || parts[0].slice(0, at).trim() !== name) continue;
    const declared = (parts.find((p) => /^domain=/i.test(p)) || '').slice(7).toLowerCase().replace(/^\./, '');
    if (domain && declared !== domain) continue;
    const value = parts[0].slice(at + 1).trim();
    if (!value || parts.some((p) => /^max-age=0$/i.test(p))) continue;
    found = value;
  }
  return found;
}
const isPng = (b) =>
  b.length > 32 && b.length < 65536 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
/** a lyric field: plain text, or the same in base64 */
function lyricText(value) {
  const raw = typeof value === 'string' ? value : '';
  if (/^\s*\[/.test(raw)) return raw;
  const decoded = /^[\w+/]+={0,2}$/.test(raw.trim()) ? Buffer.from(raw.trim(), 'base64').toString('utf8') : '';
  return /^\s*\[/.test(decoded) ? decoded : '';
}

module.exports = { createQq, TIERS, hash33, ptuiArgs, lyricText };
