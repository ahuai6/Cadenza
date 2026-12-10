// Online sources, in the main process: the table of sources and what each can do, the listener's sign-in with each
// (kept in the credential vault, never sent to the page), the lists the online page shows, and fetching a song to play.
//
// A song plays while it arrives in the online cache (online-stream.cjs, 4.0.0-alpha.28): taken into the library as a
// kept online song as soon as its tags are there (library.adoptOnline), the rest fetched behind it, what a reader waits
// for first; once whole, its identity is worked out (library.onlineArrived). From there it is played, analysed and shown
// like a local file, under the id this module gave it. The cache keeps to the size the settings give.
//
// The page sees each source's state, its account summary (name, picture, membership) and plain song records; the
// session cookies, the song addresses and the cache's paths stay here.
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createNetease } = require('./source-netease.cjs');
const { createQq } = require('./source-qq.cjs');
const { createKugou } = require('./source-kugou.cjs');
const { createBodian } = require('./source-bodian.cjs');
const { SourceError } = require('./source-common.cjs');
const versions = require('./versions.cjs');
const { replace } = require('./library-storage.cjs');
const { openStream, headerReady, mapPath } = require('./online-stream.cjs');

/** how often a QR sign-in asks whether the code was scanned */
const QR_POLL_MS = 2000;
/** a QR code no one scans in this long is given up */
const QR_GIVE_UP_MS = 5 * 60 * 1000;
/** a playlist's song ids are asked for again after this long */
const IDS_TTL_MS = 10 * 60 * 1000;
/** songs of a playlist sent to the page at a time */
const LIST_PAGE = 200;
/** what a source puts forward (its charts, the playlists it recommends) is asked for again after this long */
const DISCOVER_TTL_MS = 20 * 60 * 1000;
/** the songs of the hot chart shown on the search shelf */
const HOT_SONGS = 10;
/** recommended playlists shown at most (two rows of cards on a wide window) */
const DISCOVER_LISTS = 18;
/** a chart named so is the one whose songs the search shelf shows (else the source's first) */
const HOT_NAME = /热歌|熱歌|top\s*500|hot/i;
/** the song records remembered for fetching (by id), the oldest let go first */
const KNOWN_MAX = 20000;
/** a mainland mobile number, as the phone sign-in takes it */
const PHONE = /^1\d{10}$/;
/** how long a code texted for a phone sign-in is good for here (ms; the source's own limit may be shorter) */
const PHONE_CODE_MS = 10 * 60_000;
/** how long a phone sign-in's request may take (ms) */
const PHONE_ASK_MS = 20_000;
/** the most of one source's liked songs the home page reads (the newest first, as the source lists them) */
const HOME_LIKED_MAX = 1000;
/** a download that receives nothing for this long has stalled */
const STALL_MS = 20000;
/** the largest song file taken (a 24-bit FLAC of a long piece stays well under it) */
const MAX_BYTES = 800 * 1024 * 1024;
/** the largest cover picture taken */
const MAX_COVER = 6 * 1024 * 1024;
const PROGRESS_MS = 250;
/**
 * Sources taken away; a kept sign-in and cached files of theirs are removed at start, and a listing of their songs is
 * let go (the catalogue drops sources it does not know). Qishui (alpha.32-33) went in 4.0.0-alpha.34: the platform
 * stopped giving its car interface any playing information, and the library it followed (qishui-music-api) was
 * withdrawn by its author with a rights notice.
 */
const RETIRED = ['qishui'];
/** beside a song's platform lyrics: which source and which way of getting them they came from */
const PLATFORM_LYRICS = '.platform-lyrics.json';
const FORMATS = { mp3: '.mp3', flac: '.flac', m4a: '.m4a', aac: '.aac', ogg: '.ogg' };
/** the formats played while they arrive (the native decoder reads them; it waits for missing pieces) */
const STREAMED = new Set(['.mp3', '.flac']);
/** fewer bytes a second of the song than this (48 kbit/s, under every tier the sources give) is a preview */
const MIN_BYTES_PER_SECOND = 6000;
/** songs arriving at once: the one playing and one more; a newer one lets the oldest go */
const STREAMS = 2;
/** the source's translation and reading beside a song's file */
const LYRIC_SUFFIXES = ['.translation.lrc', '.transliteration.lrc'];

/** setting key that turns each source on */
const SWITCH = {
  netease: 'srcNetease',
  qq: 'srcQq',
  kugou: 'srcKugou',
  bodian: 'srcBodian',
};

/** The id a song of a source has in the app (the library's id shape: 32 hex digits), the same every time. */
const songKey = (source, song) =>
  crypto.createHash('sha256').update(`online\0${source}\0${song}`).digest('hex').slice(0, 32);

/** A song's names as another device listed them (a backup): only what a list shows, as plain values. */
function plainMeta(m) {
  const str = (v) => (typeof v === 'string' ? v.slice(0, 500) : '');
  return {
    title: str(m?.title),
    artist: str(m?.artist),
    album: str(m?.album),
    cover: str(m?.cover),
    duration: Number.isFinite(m?.duration) ? m.duration : 0,
  };
}

/** how long a song arriving waits, once it can start, for its lyrics and its cover asked for beside it (ms): what comes
 *  later is laid in when it comes (play) */
const EXTRAS_GRACE_MS = 350;
/** a promise's value if it settles within ms ({ done: false } otherwise; a rejection counts as settled with null) */
const within = (promise, ms) =>
  Promise.race([
    promise.then(
      (value) => ({ done: true, value }),
      () => ({ done: true, value: null }),
    ),
    new Promise((resolve) => setTimeout(() => resolve({ done: false, value: null }), ms)),
  ]);

/** how long the catalogue waits for more changes before it is written */
const CATALOGUE_SAVE_MS = 400;

function onlineHost({
  vault,
  library,
  cacheRoot,
  catalogueFile,
  queueFile,
  settings,
  send,
  fetch,
  test,
  qrPollMs = QR_POLL_MS,
  verifier = null,
}) {
  const sources = {
    netease: createNetease({
      fetch,
      ...(test?.netease
        ? {
            hosts: { web: test.netease, eapi: test.netease, api: test.netease, xeapi: test.netease },
            publicKey: test.neteaseKey,
          }
        : {}),
    }),
    qq: createQq({
      fetch,
      ...(test?.qq ? { hosts: { ptlogin: test.qq, graph: test.qq, musicu: test.qq, lyric: test.qq } } : {}),
    }),
    kugou: createKugou({
      fetch,
      ...(test?.kugou
        ? {
            hosts: Object.fromEntries(
              ['gateway', 'login', 'loginRetry', 'vip', 'lyrics', 'risk', 'tracker', 'token', 'verify', 'mobile'].map(
                (k) => [k, test.kugou],
              ),
            ),
            ...(test.kugouKey ? { publicKey: test.kugouKey } : {}),
          }
        : {}),
    }),
    bodian: createBodian(test?.bodian ? { hosts: { api: test.bodian, lyric: test.bodian } } : {}),
  };
  /** per source: { session, account, status, kept (whether the sign-in is saved for the next start) } */
  const states = new Map();
  let loaded = null;
  const signIns = new Map();
  const known = new Map();
  /**
   * The catalogue: online songs the listener's lists hold (favourites, playlists, the queue) before they are fetched —
   * what each is and where it comes from, kept on disk (library/online-songs.json; the retired online-*.json names are
   * not used) so the lists show them and can fetch them after a restart. Songs no list holds any more are let go at
   * start.
   */
  const catalogue = new Map();
  let catalogueRead = null,
    catalogueTimer = 0;
  const lists = new Map();
  /** songs a fetch found this account may not play (or the platform no longer has), by id: their state, their source,
   *  the source's epoch then (what else their playing depended on — sweepRefusals) and their state before */
  const refusals = new Map();
  const jobs = new Map();
  const tokens = new Map();
  /** songs arriving while they play, by id: { stream, fetch } (oldest first) */
  const streams = new Map();

  const scope = (id) => ({ domain: 'source', provider: id, account: 'default' });
  const on = (id) => !!sources[id] && settings()[SWITCH[id]] === true;
  function load() {
    if (!loaded)
      for (const id of RETIRED) {
        void vault.remove(scope(id)).catch(() => {});
        void fsp.rm(path.join(cacheRoot, id), { recursive: true, force: true }).catch(() => {});
      }
    loaded ||= Promise.all(
      Object.keys(sources).map(async (id) => {
        const st = { session: null, account: null, status: 'signed-out', kept: true };
        states.set(id, st);
        try {
          const saved = await vault.read(scope(id));
          if (saved?.session && sources[id].restorable(saved.session) && saved.account?.id) {
            st.session = saved.session;
            st.account = saved.account;
            st.status = 'connected';
          }
        } catch (error) {
          // (no secure storage on this computer: a sign-in lasts until the app closes)
          if (error?.code === 'storage-unavailable') st.kept = false;
        }
      }),
    );
    return loaded;
  }
  /** what the page may know of each source */
  async function summary() {
    await load();
    return Object.entries(sources).map(([id, src]) => {
      const st = states.get(id);
      return {
        id,
        on: on(id),
        caps: src.caps,
        status: st.status,
        kept: st.kept,
        account: st.account && { name: st.account.name, avatar: st.account.avatar, member: st.account.member },
      };
    });
  }
  const pushState = () => void summary().then((s) => send('online:changed', s));

  /** a source that is on and signed in, or the reason it cannot be used now */
  async function ready(id) {
    await load();
    if (!sources[id]) throw new SourceError('service', 'unknown source');
    if (!on(id)) throw new SourceError('off');
    const st = states.get(id);
    if (st.status !== 'connected') throw new SourceError('signed-out');
    return { src: sources[id], st };
  }
  /** a request with the signed-in session; a sign-in the platform no longer honours is marked for signing in again */
  async function withSession(id, work) {
    const { src, st } = await ready(id);
    // (what the session's device was: a source may register it anew on the way, which is kept for the next start)
    const device = JSON.stringify(st.session?.device ?? null);
    try {
      await refreshAccount(id, src, st);
      try {
        return await work(src, st);
      } catch (error) {
        // (a source asking the listener to verify: they answer it in a window, and what was asked is asked again)
        if (error?.code !== 'verify' || !error.eventid || !src.verifyInfo || !verifier) throw error;
        await verified(id, src, st, error);
        return await work(src, st);
      }
    } catch (error) {
      if (error?.code === 'signed-out' && st.status === 'connected') {
        st.status = 'expired';
        pushState();
      }
      throw error;
    } finally {
      if (st.session && st.account && JSON.stringify(st.session.device) !== device)
        await vault.save(scope(id), { session: st.session, account: st.account }).catch(() => {});
    }
  }

  /**
   * The listener answers a source's verification (4.0.0-alpha.33, KuGou): what the source asks for, shown in a window
   * (`verifier`, electron/kugou-verify.cjs), handed back to the source. One at a time per source: requests that hit it
   * meanwhile wait for the same one. A verification not done throws the original refusal.
   */
  const verifying = new Map();
  function verified(id, src, st, error) {
    if (!verifying.has(id))
      verifying.set(
        id,
        (async () => {
          const info = await src.verifyInfo(st.session, error.eventid);
          const answer = await verifier({ source: id, info, ids: src.verifyIds?.(st.session) ?? {} });
          if (!answer) throw error;
          if (answer.official) return;
          if (!(await src.verifySubmit(st.session, error.eventid, { vtype: info.vtype, ...answer }))) throw error;
        })().finally(() => verifying.delete(id)),
      );
    return verifying.get(id);
  }

  /**
   * A sign-in kept from an earlier run: its account asked again once per run, before the first thing asked of the
   * source — its membership decides which songs show dimmed (and KuGou's day of listening membership is taken here).
   * The source not answering leaves the kept account as it was.
   */
  const refreshed = new Map();
  function refreshAccount(id, src, st) {
    if (!refreshed.has(id))
      refreshed.set(
        id,
        (async () => {
          const session = st.session;
          try {
            const account = await src.account(session, AbortSignal.timeout(20000));
            if (st.session !== session) return;
            st.account = account;
            await vault.save(scope(id), { session, account }).catch(() => {});
            pushState();
          } catch (error) {
            refreshed.delete(id);
            if (error?.code === 'signed-out') throw error;
          }
        })(),
      );
    return refreshed.get(id);
  }

  /* ---------- signing in ---------- */
  async function signIn(id) {
    await load();
    if (!sources[id] || !on(id)) throw new SourceError('off');
    cancelSignIn(id);
    const src = sources[id];
    const controller = new AbortController();
    const signal = controller.signal;
    signIns.set(id, controller);
    const session = { device: src.newDevice(), cookies: {} };
    const tell = (phase, extra) => {
      if (signIns.get(id) === controller) send('online:signIn', { source: id, phase, ...extra });
    };
    const code = await src.qrStart(session, signal);
    tell('code', { url: code.url, image: code.image });
    void (async () => {
      const until = Date.now() + QR_GIVE_UP_MS;
      let last = '';
      try {
        while (!signal.aborted) {
          await delay(qrPollMs, signal);
          if (Date.now() > until) {
            tell('expired');
            return;
          }
          const r = await src.qrPoll(session, code.key, signal);
          if (r.state === 'expired') {
            tell('expired');
            return;
          }
          if (r.state === 'done') {
            session.cookies = r.cookies;
            await signedIn(id, session, signal);
            tell('done');
            return;
          }
          if (r.state !== last) tell((last = r.state));
        }
      } catch (error) {
        // (which step failed, for the log: the error names the step, never the session)
        if (!signal.aborted) console.warn('[online] sign-in failed', id, error?.message || error);
        if (!signal.aborted) tell('failed', { why: reason(error) });
      } finally {
        if (signIns.get(id) === controller) signIns.delete(id);
      }
    })();
    return true;
  }
  /** A sign-in done (by its code, or a phone's): the account read, the session kept, the source connected. */
  async function signedIn(id, session, signal) {
    const account = await sources[id].account(session, signal);
    const st = states.get(id);
    st.session = session;
    st.account = account;
    st.status = 'connected';
    refusals.clear();
    refreshed.set(id, Promise.resolve());
    try {
      await vault.save(scope(id), { session, account });
      st.kept = true;
    } catch {
      st.kept = false;
    }
    lists.clear();
    pushState();
  }
  function cancelSignIn(id) {
    signIns.get(id)?.abort();
    signIns.delete(id);
  }

  /*
   * Signing in with a phone number (2026-12-08, the listener; the sources whose own clients do it: caps.phone). The
   * source texts a code to the number; the listener types it, and the sign-in is done with the same device the code was
   * asked from. Mainland numbers only (both sources take country code 86 here). A source that asks to verify first is
   * answered in its window, as any request is; a refusal of the sign-in is said as one, never as a sign-in run out.
   */
  const phoneSignIns = new Map();
  async function phoneSource(id) {
    await load();
    if (!sources[id] || !on(id)) throw new SourceError('off');
    if (!sources[id].caps.phone) throw new SourceError('service', 'no phone sign-in');
    return sources[id];
  }
  const phoneNumber = (phone) => {
    const n = String(phone || '').replace(/[\s-]/g, '');
    if (!PHONE.test(n)) throw new SourceError('sms-number');
    return n;
  };
  async function asListener(id, src, session, work) {
    try {
      try {
        return await work();
      } catch (error) {
        if (error?.code !== 'verify' || !error.eventid || !src.verifyInfo || !verifier) throw error;
        await verified(id, src, { session }, error);
        return await work();
      }
    } catch (error) {
      if (error?.code === 'signed-out') throw new SourceError('sms-refused', error.message);
      throw error;
    }
  }
  /** Ask the source to text a sign-in code to this number (a QR sign-in under way is given up). */
  async function phoneCode(id, phone) {
    const src = await phoneSource(id);
    const number = phoneNumber(phone);
    cancelSignIn(id);
    const session = { device: src.newDevice(), cookies: {} };
    phoneSignIns.set(id, { session, number, at: Date.now() });
    await asListener(id, src, session, () => src.phoneSend(session, number, AbortSignal.timeout(PHONE_ASK_MS)));
    return true;
  }
  /** Sign in with the code the source texted to this number. */
  async function phoneSignIn(id, phone, code) {
    const src = await phoneSource(id);
    const number = phoneNumber(phone);
    const entry = phoneSignIns.get(id);
    const typed = String(code || '').replace(/\s/g, '');
    if (!entry || entry.number !== number || Date.now() - entry.at > PHONE_CODE_MS) throw new SourceError('sms-again');
    if (!/^\d{4,8}$/.test(typed)) throw new SourceError('sms-refused', 'not a code');
    const signal = AbortSignal.timeout(PHONE_ASK_MS);
    entry.session.cookies = await asListener(id, src, entry.session, () =>
      src.phoneSignIn(entry.session, number, typed, signal),
    );
    phoneSignIns.delete(id);
    await signedIn(id, entry.session, signal);
    return true;
  }
  async function signOut(id) {
    await load();
    const st = states.get(id);
    if (!st) return false;
    cancelSignIn(id);
    for (const job of jobs.values()) if (job.source === id) job.controller.abort();
    const session = st.session;
    st.session = null;
    st.account = null;
    st.status = 'signed-out';
    lists.clear();
    refusals.clear();
    await vault.remove(scope(id)).catch(() => {});
    pushState();
    if (session) await sources[id].signOut(session).catch(() => {});
    return true;
  }

  /* ---------- the catalogue ---------- */
  function readCatalogue() {
    catalogueRead ||= (async () => {
      let saved = null;
      try {
        saved = JSON.parse(await fsp.readFile(catalogueFile, 'utf8'));
      } catch {
        /* none yet */
      }
      const queue = await fsp
        .readFile(queueFile, 'utf8')
        .then((t) => JSON.parse(t)?.q || [])
        .catch(() => []);
      const held = new Set([...library.listedIds(), ...queue]);
      let dropped = false;
      for (const [id, entry] of Object.entries(saved?.songs || {})) {
        if (!held.has(id) || !sources[entry?.source] || typeof entry.song !== 'string') dropped = true;
        else catalogue.set(id, { source: entry.source, song: entry.song, meta: entry.meta || {} });
      }
      if (dropped) saveCatalogue();
    })();
    return catalogueRead;
  }
  function saveCatalogue() {
    clearTimeout(catalogueTimer);
    catalogueTimer = setTimeout(() => {
      const songs = Object.fromEntries(catalogue);
      void replace(catalogueFile, JSON.stringify({ version: 1, songs })).catch((e) =>
        console.warn('[online] catalogue', e?.message),
      );
    }, CATALOGUE_SAVE_MS);
  }
  /** whether an id is an online song this module knows (listed, catalogued, or kept) */
  const has = (id) => known.has(id) || catalogue.has(id) || !!library.onlineOrigin(id);
  /** Keep the listed songs among these ids in the catalogue (a list now holds them). */
  function pin(ids) {
    let added = false;
    for (const id of ids) {
      const entry = known.get(id);
      if (entry && !catalogue.has(id)) {
        catalogue.set(id, entry);
        added = true;
      }
    }
    if (added) saveCatalogue();
  }
  /** what fetching a song needs: listed now, catalogued, or what its kept copy recorded */
  function entryOf(id) {
    sweepRefusals();
    const found = known.get(id) || catalogue.get(id);
    if (found) return found;
    const was = library.onlineOrigin(id);
    return was && sources[was.source]
      ? {
          source: was.source,
          song: was.song,
          meta: { title: was.title, artist: was.artist, album: was.album, duration: was.duration, cover: '' },
        }
      : null;
  }
  /** the catalogue's songs as the page lists them (at start: the lists' online songs, before any is fetched) */
  async function catalogued() {
    sweepRefusals();
    await readCatalogue();
    return [...catalogue].map(([id, e]) => pageRecord(id, e.source, e.meta));
  }

  /* ---------- lists ---------- */
  const pageRecord = (id, source, s) => ({
    id,
    source,
    title: s.title || '',
    artist: s.artist || '',
    album: s.album || '',
    cover: s.cover ? sources[source].thumb(s.cover) : '',
    duration: s.duration || 0,
    state: s.state || 'ok',
  });
  /** a song record for the page, remembered so it can be fetched by its id */
  function record(source, given) {
    const id = songKey(source, given.id);
    // (what playing it found, where the list could not tell)
    sweepRefusals();
    const s = given.state === 'ok' && refusals.has(id) ? { ...given, state: refusals.get(id).state } : given;
    known.delete(id);
    known.set(id, { source, song: s.id, meta: s });
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value);
    // (what the platform says of a catalogued song now: its names, whether it still plays)
    if (catalogue.has(id)) {
      catalogue.set(id, { source, song: s.id, meta: s });
      saveCatalogue();
    }
    void repairCover(id, source, s.cover);
    return pageRecord(id, source, s);
  }
  /** A kept song whose own cover does not show (a tag's picture can be a link, as some bought songs' are; or the
   *  source's picture was too large, 4.0.0-alpha.27) takes the source's picture, once per run, when the song is listed
   *  or played. */
  const coverAsked = new Set();
  async function repairCover(id, source, url) {
    if (!url || coverAsked.has(id) || !library.needsCover || !sources[source]) return;
    coverAsked.add(id);
    try {
      if (!(await library.needsCover(id))) return;
      const data = await picture(sources[source].cover(url), AbortSignal.timeout(15000));
      if (data) await library.onlineCover(id, data);
    } catch {
      /* tried again next run */
    }
  }
  const search = (id, q, page) =>
    withSession(id, async (src, st) => {
      const query = String(q || '').trim();
      if (!query) return { songs: [], more: false };
      const r = await src.search(st.session, query.slice(0, 200), Math.max(0, Math.floor(page) || 0));
      return { songs: r.songs.map((s) => record(id, s)), more: r.more };
    });
  const playlists = (id) =>
    withSession(id, async (src, st) => {
      const all = await src.playlists(st.session, st.account.id);
      return all.map((p) => ({
        id: p.id,
        name: p.name,
        cover: src.thumb(p.cover),
        count: p.count,
        liked: p.liked,
        mine: p.mine,
      }));
    });
  /** One page of a playlist's songs, from `offset` (its ids are asked for again when it is opened from the top). */
  const playlist = (id, list, offset) =>
    withSession(id, async (src, st) => {
      const at = Math.max(0, Math.floor(offset) || 0);
      const k = id + '\0' + list;
      let entry = lists.get(k);
      if (!entry || Date.now() - entry.at > IDS_TTL_MS || at === 0) {
        entry = { ids: await src.playlistIds(st.session, String(list)), at: Date.now() };
        lists.set(k, entry);
      }
      const songs = await src.details(st.session, entry.ids.slice(at, at + LIST_PAGE));
      return {
        songs: songs.map((s) => record(id, s)),
        total: entry.ids.length,
        next: at + LIST_PAGE < entry.ids.length ? at + LIST_PAGE : null,
      };
    });

  /**
   * What a source puts forward while nothing is searched: its charts and the playlists it recommends (each opened as a
   * playlist is), and the first songs of its hot chart. Kept a while per source; asked again once it is old.
   */
  const discovered = new Map();
  const discover = (id) =>
    withSession(id, async (src, st) => {
      if (!src.discover) return { charts: [], lists: [], hot: null };
      const k = id + '\0' + (st.account?.id || '');
      const was = discovered.get(k);
      if (was && Date.now() - was.at < DISCOVER_TTL_MS) return was.value;
      const r = await src.discover(st.session);
      const charts = r.charts.slice(0, 40).map((c) => ({ ...c, cover: src.thumb(c.cover) }));
      const recommended = r.lists.slice(0, DISCOVER_LISTS).map((p) => ({ ...p, cover: src.thumb(p.cover) }));
      const chart = charts.find((c) => HOT_NAME.test(c.name)) ?? charts[0];
      let hot = null;
      if (chart)
        try {
          const ids = await src.playlistIds(st.session, chart.id);
          lists.set(id + '\0' + chart.id, { ids, at: Date.now() });
          const songs = await src.details(st.session, ids.slice(0, HOT_SONGS));
          hot = { id: chart.id, name: chart.name, songs: songs.map((x) => record(id, x)) };
        } catch (error) {
          if (error?.code === 'signed-out') throw error;
        }
      const value = { charts, lists: recommended, hot };
      discovered.set(k, { value, at: Date.now() });
      return value;
    });
  /**
   * A playlist's songs, all of them up to `max`, as the page lists them (playlist-sync.cjs keeps it in the library):
   * its ids asked for afresh, and the songs pinned to the catalogue, since a list of the library now holds them.
   */
  const playlistSongs = (id, list, max) =>
    withSession(id, async (src, st) => {
      const ids = (await src.playlistIds(st.session, String(list))).slice(0, max);
      lists.set(id + '\0' + list, { ids, at: Date.now() });
      const out = [];
      for (let at = 0; at < ids.length; at += LIST_PAGE)
        out.push(...(await src.details(st.session, ids.slice(at, at + LIST_PAGE))).map((s) => record(id, s)));
      pin(out.map((s) => s.id));
      return out;
    });
  /**
   * The home page (2026-12-08, the listener): every source on and signed in, with its playlists, and the songs each
   * account liked as one list — the same song liked on two sources is one song there (versions.cjs groupUp, over the
   * groups the library keeps). Those groups are not kept: a version chosen on the page keeps one (library.cjs). A
   * source that cannot answer now says why, and the rest still show.
   */
  async function home() {
    await load();
    const ids = Object.keys(sources).filter((id) => on(id) && states.get(id).status === 'connected');
    const per = await Promise.all(
      ids.map(async (id) => {
        try {
          const all = await playlists(id);
          const liked = all.find((p) => p.liked);
          const songs = liked ? await likedSongs(id, liked.id) : [];
          return { source: id, lists: all, songs, why: null };
        } catch (error) {
          return { source: id, lists: [], songs: [], why: reason(error) };
        }
      }),
    );
    const songs = per.flatMap((p) => p.songs);
    const groups = versions.groupUp(
      songs.map((s) => ({ id: s.id, place: s.source, title: s.title, artist: s.artist, duration: s.duration })),
      library.versionTwins?.() ?? {},
    );
    return { sources: per.map(({ songs: _, ...p }) => p), songs, groups };
  }
  /** a source's liked songs, the newest first (not pinned: the page lists them, no list of the library holds them) */
  const likedSongs = (id, list) =>
    withSession(id, async (src, st) => {
      const ids = (await src.playlistIds(st.session, String(list))).slice(0, HOME_LIKED_MAX);
      lists.set(id + '\0' + list, { ids, at: Date.now() });
      const out = [];
      for (let at = 0; at < ids.length; at += LIST_PAGE)
        out.push(...(await src.details(st.session, ids.slice(at, at + LIST_PAGE))).map((s) => record(id, s)));
      return out;
    });
  /** which source a request of the page was for, for a warning: its first argument names it, or a song of it */
  function sourceOf(operation, first) {
    if (typeof first !== 'string') return '';
    if (Object.hasOwn(sources, first)) return first;
    return operation === 'fetch' || operation === 'keepOffline' ? entryOf(first)?.source || '' : '';
  }
  /** an online song as the page lists it, from what is known of it (null: nothing is) */
  function describe(key) {
    const e = entryOf(key);
    return e ? pageRecord(key, e.source, e.meta) : null;
  }

  /* ---------- fetching a song to play ---------- */
  /**
   * Make the song with this id playable and answer it as the page sees it: at once when it is kept, otherwise fetched
   * whole into the cache, checked and taken into the library. `token` names this request so it can be withdrawn; several requests for one song share
   * one download, which stops when every request for it is withdrawn.
   */
  async function fetchSong(key, token) {
    const kept = await library.onlineView(key);
    if (kept) {
      const listed = known.get(key) || catalogue.get(key);
      if (listed) void repairCover(key, listed.source, listed.meta.cover);
      void renewLyrics(key, kept);
      return kept;
    }
    await readCatalogue();
    const entry = entryOf(key);
    if (!entry) throw new SourceError('gone');
    let job = jobs.get(key);
    if (!job) {
      const controller = new AbortController();
      job = { source: entry.source, controller, waiters: new Set(), promise: null };
      job.promise = download(key, entry, controller.signal)
        .catch((error) => {
          refused(key, error, entry.source);
          throw error;
        })
        .finally(() => {
          if (jobs.get(key) === job) jobs.delete(key);
        });
      jobs.set(key, job);
    }
    job.waiters.add(token);
    tokens.set(token, key);
    try {
      await job.promise;
      const view = await library.onlineView(key);
      if (!view) throw new SourceError('service', 'not kept');
      void repairCover(key, entry.source, entry.meta.cover);
      return view;
    } finally {
      job.waiters.delete(token);
      tokens.delete(token);
    }
  }
  /** A song the platform would not give this account (or no longer has): listed so from now on — the lists cannot
   *  always tell beforehand (4.0.0-alpha.31) — until the account signs in again or the song is given after all. */
  function refused(key, error, source) {
    const state =
      error?.code === 'gone' ? 'gone' : error?.code === 'locked' || error?.code === 'preview' ? 'locked' : '';
    if (!state) return;
    const prev = refusals.get(key)?.prev ?? (known.get(key) || catalogue.get(key))?.meta?.state ?? 'ok';
    refusals.delete(key);
    refusals.set(key, { state, source, epoch: epochOf(source), prev });
    if (refusals.size > KNOWN_MAX) refusals.delete(refusals.keys().next().value);
    for (const map of [known, catalogue]) {
      const e = map.get(key);
      if (e) map.set(key, { ...e, meta: { ...e.meta, state } });
    }
    if (catalogue.has(key)) saveCatalogue();
  }
  /** what a source's songs' playing depends on besides the songs (KuGou: its day, whose listening membership is a
   *  day's); a source without one: '' */
  const epochOf = (source) => String(sources[source]?.epoch?.() ?? '');
  /** Refusals made under another epoch of their source are forgotten, their songs listed as they were: a song KuGou
   *  gave only as a preview once the day's membership had ended plays again the next day, without a restart. */
  function sweepRefusals() {
    let changed = false;
    for (const [key, r] of refusals) {
      if (r.epoch === epochOf(r.source)) continue;
      refusals.delete(key);
      for (const map of [known, catalogue]) {
        const e = map.get(key);
        if (e && e.meta.state === r.state) map.set(key, { ...e, meta: { ...e.meta, state: r.prev } });
      }
      changed ||= catalogue.has(key);
    }
    if (changed) saveCatalogue();
  }
  function cancel(token) {
    const key = tokens.get(token);
    tokens.delete(token);
    const job = key && jobs.get(key);
    if (!job) return;
    job.waiters.delete(token);
    if (!job.waiters.size) job.controller.abort();
  }
  /** a song's address now: a song kept before at the tier it had (so the same recording comes back and what was timed
   *  on it still fits), a new one at the tier chosen in the settings */
  const leaseOf = (key, entry, signal) =>
    withSession(entry.source, (src, st) =>
      src.lease(
        st.session,
        entry.song,
        library.onlineOrigin(key)?.tier || settings().onlineTier,
        entry.meta.duration,
        signal,
        entry.meta,
      ),
    );
  /** Let go of what the cache holds of a song: its file (and the map of one arriving); `all`: its source's lyrics too. */
  async function dropFiles(file, all = false) {
    const base = file.slice(0, -path.extname(file).length);
    const names = [
      file,
      mapPath(file),
      ...(all
        ? [base + '.lrc', base + '.yrc', base + '.krc', file + PLATFORM_LYRICS, ...LYRIC_SUFFIXES.map((s) => file + s)]
        : []),
    ];
    for (const name of names) await fsp.rm(name, { force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
  /** a song arriving: stopped, its part let go (the library forgets it is there) */
  function stopStream(key) {
    const s = streams.get(key);
    if (!s) return;
    streams.delete(key);
    s.stream.abort();
  }
  async function download(key, entry, signal) {
    const { meta } = entry;
    const lease = await leaseOf(key, entry, signal);
    const ext = FORMATS[lease.format] || FORMATS[path.extname(new URL(lease.url).pathname).slice(1).toLowerCase()];
    if (!ext) throw new SourceError('service', 'format ' + lease.format);
    // (a preview handed out as the song, its address silent about it: far too few bytes for the song's length — told
    // before it plays, now that it plays while it arrives; the length is checked again once it is whole)
    if (lease.size > 0 && meta.duration > 0 && lease.size / meta.duration < MIN_BYTES_PER_SECOND)
      throw new SourceError('preview');
    const dir = path.join(cacheRoot, entry.source);
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, key + ext);
    const fetchId = crypto.randomBytes(12).toString('hex');
    // (what the cache held of this song: another format's file, an earlier fetch, one still arriving)
    stopStream(key);
    for (const other of Object.values(FORMATS)) if (other !== ext) await dropFiles(path.join(dir, key + other));
    const origin = { source: entry.source, song: entry.song, tier: lease.tier };
    const cover = meta.cover
      ? picture(sources[entry.source].cover(meta.cover), signal).catch(() => null)
      : Promise.resolve(null);
    const lyrics = writeLyrics(entry, file, signal).catch(() => {});
    if (STREAMED.has(ext)) return play(key, entry, lease, file, fetchId, origin, cover, lyrics, signal);
    // (other formats are fetched whole first, as before streaming: the browser decodes some of them, and it cannot
    // wait for pieces)
    const part = file + '.part';
    try {
      await save(lease.url, part, lease.size, signal, (done, total) =>
        send('online:progress', { id: key, done, total }),
      );
      // (a preview handed out as the song is refused even when the address did not say so)
      const length = await durationOf(part);
      if (meta.duration > 0 && length > 0 && length < Math.min(meta.duration * 0.9, meta.duration - 5))
        throw new SourceError('preview');
      signal.throwIfAborted();
      await fsp.rename(part, file);
    } catch (error) {
      await fsp.rm(part, { force: true }).catch(() => {});
      await lyrics;
      await dropFiles(file, true);
      throw signal.aborted ? new SourceError('canceled') : error;
    }
    await lyrics;
    const picture_ = await cover;
    signal.throwIfAborted();
    refusals.delete(key);
    await library.adoptOnline({ id: key, file, origin, meta, cover: picture_, fetch: fetchId });
    void keepCache();
  }
  /**
   * Fetch a song while it plays (online-stream.cjs): taken into the library as soon as its tags are there, so it starts
   * with its opening; the rest arrives behind it, what a reader waits for first. Once whole, the library works out its
   * identity and keeps the rhythm read meanwhile (library.onlineArrived). A fetch withdrawn before the song could play
   * stops; after that it goes on (the song is playing), unless newer ones crowd it out (STREAMS).
   */
  async function play(key, entry, lease, file, fetchId, origin, cover, lyrics, signal) {
    const controller = new AbortController();
    const stopIt = () => controller.abort();
    signal.addEventListener('abort', stopIt, { once: true });
    let stream;
    try {
      stream = await openStream({
        file,
        url: lease.url,
        size: lease.size,
        fetch,
        signal: controller.signal,
        // (the platform's addresses last minutes: a song still arriving when its address expires asks for another)
        renew: async (total) => {
          const again = await leaseOf(key, entry, controller.signal);
          if (again.size && again.size !== total) throw new SourceError('service', 'length differs');
          return again.url;
        },
        onProgress: (done, total) => send('online:progress', { id: key, done, total }),
      });
      // (room for this one: the oldest still arriving let go)
      while (streams.size >= STREAMS) stopStream(streams.keys().next().value);
      streams.set(key, { stream, fetch: fetchId, source: entry.source });
      await headerReady(stream);
      // (the song starts with its opening: its lyrics and its cover, asked for beside it, are waited for a moment only —
      // both were waited for whole, and a slow lyrics request or cover held the song back seconds, 4.0.0. What comes
      // later is laid in when it comes: the lyrics told to the page, the cover given to the song)
      const [lyricsIn, coverIn] = await Promise.all([within(lyrics, EXTRAS_GRACE_MS), within(cover, EXTRAS_GRACE_MS)]);
      signal.throwIfAborted();
      refusals.delete(key);
      await library.adoptOnline({
        id: key,
        file,
        origin,
        meta: entry.meta,
        cover: coverIn.value,
        fetch: fetchId,
        arriving: true,
      });
      if (!lyricsIn.done) void lyrics.then(() => send('online:lyrics', { id: key }));
      if (!coverIn.done) void cover.then((data) => data && library.onlineCover(key, data)).catch(() => {});
    } catch (error) {
      if (stream && streams.get(key)?.stream === stream) streams.delete(key);
      controller.abort();
      await stream?.done.catch(() => {});
      // (the source's lyrics written meanwhile go with it: nothing of a song that never played is left)
      await lyrics;
      await dropFiles(file, true);
      throw signal.aborted ? new SourceError('canceled') : error instanceof SourceError ? error : streamError(error);
    } finally {
      signal.removeEventListener('abort', stopIt);
    }
    void stream.done.then(
      async () => {
        if (streams.get(key)?.stream === stream) streams.delete(key);
        // (a preview handed out as the song is let go, as one fetched whole is refused)
        const length = await durationOf(file).catch(() => 0);
        const want = entry.meta.duration;
        if (want > 0 && length > 0 && length < Math.min(want * 0.9, want - 5)) {
          await library.onlineGone(key, fetchId);
          await dropFiles(file);
          return;
        }
        await library.onlineArrived(key, fetchId, { duration: length });
        void keepCache();
      },
      async () => {
        if (streams.get(key)?.stream === stream) streams.delete(key);
        await library.onlineGone(key, fetchId);
        await dropFiles(file);
      },
    );
  }
  /** a stream's failure, as the page hears of it */
  const streamError = (error) =>
    new SourceError(error?.code === 'canceled' ? 'canceled' : error?.code === 'service' ? 'service' : 'network');

  /* ---------- the cache ---------- */
  /** what the online songs take on this computer: bytes, songs, of them kept offline */
  function cacheUsage() {
    const files = library.onlineFiles();
    return {
      bytes: files.reduce((n, f) => n + f.size, 0),
      songs: files.length,
      offline: files.filter((f) => f.offline).length,
      limit: cacheLimit(),
    };
  }
  const cacheLimit = () => (Number(settings().onlineCache) || 5) * 1024 ** 3;
  /** Let a song's file go: the library keeps what the song is (fetched again when it plays). */
  async function evict(f) {
    stopStream(f.id);
    await library.onlineGone(f.id);
    await dropFiles(f.path, true);
  }
  /** Keep the cache within its limit: the least recently played go first; never one kept offline, nor one arriving. */
  let keeping = null;
  function keepCache() {
    if (keeping) return keeping;
    // (set before it runs: a run that finishes without waiting must not leave itself behind as the one running)
    let done;
    keeping = new Promise((resolve) => (done = resolve));
    void (async () => {
      try {
        const files = library.onlineFiles();
        let total = files.reduce((n, f) => n + f.size, 0);
        const limit = cacheLimit();
        const spare = (x) => !x.offline && !x.arriving && !streams.has(x.id);
        for (const f of files.filter(spare).sort((a, b) => a.last - b.last)) {
          if (total <= limit) break;
          await evict(f);
          total -= f.size;
        }
      } catch (error) {
        console.warn('[online cache]', error?.message);
      } finally {
        keeping = null;
        done();
      }
    })();
    return keeping;
  }
  /**
   * Keep a song offline (out of the cache's clearing), or let it be cleared again. One not on this computer is fetched
   * now, whole, in the background. Answers whether it was done.
   */
  async function keepOffline(key, on) {
    await readCatalogue();
    if (!library.onlineOrigin(key) && !entryOf(key)) return false;
    if (!on) return library.keepOffline(key, false);
    if (!(await library.onlineKept(key))) {
      const token = 'offline:' + key;
      try {
        await fetchSong(key, token);
      } catch {
        return false;
      }
    }
    return library.keepOffline(key, true);
  }
  /** Empty the cache, but for the songs kept offline and those given (playing now). */
  async function clearCache(keep = []) {
    await keeping;
    const spare = new Set(Array.isArray(keep) ? keep : []);
    for (const f of library.onlineFiles())
      if (!f.offline && !f.arriving && !streams.has(f.id) && !spare.has(f.id)) await evict(f);
    return cacheUsage();
  }
  /** the platform's lyrics, as the files beside the song the library reads */
  /**
   * A kept song's platform lyrics fetched again when its source gets them a better way than when it was kept (the
   * adapter's `lyricsVersion`; QQ's clients' route, 4.0.0-alpha.33): once a run, while it plays; the page reads them
   * again. What the listener chose or wrote is not touched (their own lyrics are kept elsewhere).
   */
  const lyricsRenewed = new Set();
  async function renewLyrics(key, kept) {
    const file = library.onlinePath?.(key);
    if (lyricsRenewed.has(key) || !file || kept.origin?.gone || kept.origin?.arriving) return;
    const entry = entryOf(key);
    const want = Number(sources[entry?.source]?.lyricsVersion || 1);
    if (!entry || want <= 1 || !on(entry.source)) return;
    lyricsRenewed.add(key);
    const had = await fsp
      .readFile(file + PLATFORM_LYRICS, 'utf8')
      .then((t) => Number(JSON.parse(t).version) || 1)
      .catch(() => 1);
    if (had >= want) return;
    try {
      await writeLyrics(entry, file, AbortSignal.timeout(30000));
      send('online:lyrics', { id: key });
    } catch {
      lyricsRenewed.delete(key);
    }
  }
  async function writeLyrics(entry, file, signal) {
    const lyr = await withSession(entry.source, (src, st) =>
      src.caps.lyrics ? src.lyrics(st.session, entry.song, signal) : null,
    );
    if (!lyr) return;
    const base = file.slice(0, -path.extname(file).length);
    const put = (name, text) => (text ? fsp.writeFile(name, '﻿' + text) : fsp.rm(name, { force: true }));
    await Promise.all([
      put(base + '.lrc', lyr.lrc),
      put(base + '.yrc', lyr.yrc),
      put(base + '.krc', lyr.krc),
      put(file + '.translation.lrc', lyr.translation),
      put(file + '.transliteration.lrc', lyr.transliteration),
      // (which way they were got by, so a better one later fetches them again: renewLyrics)
      fsp.writeFile(
        file + PLATFORM_LYRICS,
        JSON.stringify({ source: entry.source, version: Number(sources[entry.source]?.lyricsVersion || 1) }),
      ),
    ]);
  }
  async function save(url, file, size, signal, progress) {
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), STALL_MS);
    const both = AbortSignal.any([signal, stall.signal]);
    try {
      let response;
      try {
        response = await fetch(url, { signal: both });
      } catch {
        throw signal.aborted ? new SourceError('canceled') : new SourceError('network');
      }
      if (!response.ok || !response.body) throw new SourceError('network', 'status ' + response.status);
      const total = Number(response.headers.get('content-length')) || size || 0;
      if (total > MAX_BYTES) throw new SourceError('service', 'size');
      let done = 0,
        told = 0;
      const counted = async function* (body) {
        for await (const chunk of body) {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(), STALL_MS);
          done += chunk.length;
          if (done > MAX_BYTES) throw new SourceError('service', 'size');
          if (Date.now() - told > PROGRESS_MS) {
            told = Date.now();
            progress(done, total);
          }
          yield chunk;
        }
      };
      try {
        await pipeline(Readable.fromWeb(response.body), counted, fs.createWriteStream(file), { signal: both });
      } catch (error) {
        if (error instanceof SourceError) throw error;
        throw signal.aborted ? new SourceError('canceled') : new SourceError('network', 'body');
      }
      if ((size > 0 && done !== size) || (total > 0 && done !== total)) throw new SourceError('network', 'short');
      progress(done, total || done);
    } finally {
      clearTimeout(timer);
    }
  }
  async function picture(url, signal) {
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    if (!response.ok) return null;
    const data = Buffer.from(await response.arrayBuffer());
    return data.length && data.length <= MAX_COVER ? data : null;
  }

  return {
    summary,
    catalogued,
    has,
    pin,
    signIn,
    cancelSignIn,
    phoneCode,
    phoneSignIn,
    signOut,
    search,
    playlists,
    playlist,
    playlistSongs,
    home,
    discover,
    describe,
    sourceOf,
    fetchSong,
    cancel,
    cacheUsage,
    clearCache,
    keepOffline,
    /** the catalogue read from disk (what entriesOf answers is whole once this settles) */
    whenRead: () => readCatalogue(),
    /** What these online songs are, for a backup (prefs-share): { [id]: { source, song, meta } } of the ones known. */
    entriesOf(ids) {
      const out = {};
      for (const id of ids) {
        const e = entryOf(id);
        if (e) out[id] = { source: e.source, song: e.song, meta: e.meta || {} };
      }
      return out;
    },
    /** A backup's online songs taken into the catalogue (its lists will hold them). Answers the ids taken. */
    async adopt(entries) {
      await readCatalogue();
      const taken = [];
      for (const [id, e] of Object.entries(entries || {})) {
        if (!e || !sources[e.source] || typeof e.song !== 'string' || songKey(e.source, e.song) !== id) continue;
        if (!catalogue.has(id)) catalogue.set(id, { source: e.source, song: e.song, meta: plainMeta(e.meta) });
        taken.push(id);
      }
      if (taken.length) saveCatalogue();
      return taken;
    },
    /** The sources signed in, with what restores each sign-in: only for another device of the listener's, sent
     *  encrypted (prefs-share.cjs). */
    async signInsOut() {
      await load();
      const out = [];
      for (const [id, st] of states)
        if (st.status === 'connected' && st.session && st.account?.id)
          out.push({ source: id, session: st.session, account: st.account });
      return out;
    },
    /** Sign-ins brought from another device: restored where this device has the source and none of its own (or over
     *  its own, `replace`: the devices synced keep one sign-in), kept as a sign-in here is. Answers the sources signed
     *  in. */
    async signInsIn(list, { replace = false } = {}) {
      await load();
      const done = [];
      for (const x of Array.isArray(list) ? list : []) {
        const st = states.get(x?.source);
        if (!st || (st.status === 'connected' && !replace)) continue;
        if (!sources[x.source].restorable(x.session) || !x.account?.id) continue;
        st.session = x.session;
        st.account = x.account;
        st.status = 'connected';
        if (st.kept) await vault.save(scope(x.source), { session: x.session, account: x.account }).catch(() => {});
        done.push(x.source);
      }
      if (done.length) pushState();
      return done;
    },
    /** settings changed: a source turned off stops what it was doing; a smaller cache is kept to its size */
    settingsChanged() {
      for (const id of Object.keys(sources))
        if (!on(id)) {
          cancelSignIn(id);
          for (const job of jobs.values()) if (job.source === id) job.controller.abort();
          for (const [key, s] of streams) if (s.source === id) stopStream(key);
        }
      void keepCache();
      pushState();
    },
    close() {
      for (const c of signIns.values()) c.abort();
      for (const job of jobs.values()) job.controller.abort();
      for (const key of [...streams.keys()]) stopStream(key);
    },
  };
}

let mm = null;
async function durationOf(file) {
  mm ||= await import('music-metadata');
  try {
    return (await mm.parseFile(file, { duration: true, skipCovers: true })).format.duration || 0;
  } catch {
    throw new SourceError('service', 'unreadable');
  }
}
const delay = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new SourceError('canceled'));
      },
      { once: true },
    );
  });
/** a failure as one of the reasons the page can name */
const REASONS = new Set([
  'verify',
  'sms-number',
  'sms-send',
  'sms-refused',
  'sms-again',
  'region',
  'signed-out',
  'cooldown',
  'locked',
  'preview',
  'gone',
  'network',
  'service',
  'canceled',
  'off',
]);
const reason = (error) =>
  REASONS.has(error?.code) ? error.code : error?.name === 'AbortError' ? 'canceled' : 'service';

module.exports = { onlineHost, songKey, reason };
