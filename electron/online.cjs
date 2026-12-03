// Online sources, in the main process: the table of sources and what each can do, the listener's sign-in with each
// (kept in the credential vault, never sent to the page), the lists the online page shows, and fetching a song to play.
//
// A song is fetched whole into the online cache before it plays (batch 2a; reading while it downloads comes with 2b).
// Once fetched and checked it is taken into the library as a kept online song (library.adoptOnline): from there it is
// played, analysed and shown like a local file, under the id this module gave it.
//
// The page sees each source's state, its account summary (name, picture, membership) and plain song records; the
// session cookies, the song addresses and the cache's paths stay here.
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createNetease, SourceError } = require('./source-netease.cjs');

/** how often a QR sign-in asks whether the code was scanned */
const QR_POLL_MS = 2000;
/** a QR code no one scans in this long is given up */
const QR_GIVE_UP_MS = 5 * 60 * 1000;
/** a playlist's song ids are asked for again after this long */
const IDS_TTL_MS = 10 * 60 * 1000;
/** songs of a playlist sent to the page at a time */
const LIST_PAGE = 200;
/** the song records remembered for fetching (by id), the oldest let go first */
const KNOWN_MAX = 20000;
/** a download that receives nothing for this long has stalled */
const STALL_MS = 20000;
/** the largest song file taken (a 24-bit FLAC of a long piece stays well under it) */
const MAX_BYTES = 800 * 1024 * 1024;
/** the largest cover picture taken */
const MAX_COVER = 6 * 1024 * 1024;
const PROGRESS_MS = 250;
const FORMATS = { mp3: '.mp3', flac: '.flac', m4a: '.m4a', aac: '.aac', ogg: '.ogg' };

/** setting key that turns each source on */
const SWITCH = { netease: 'srcNetease' };

/** The id a song of a source has in the app (the library's id shape: 32 hex digits), the same every time. */
const songKey = (source, song) =>
  crypto.createHash('sha256').update(`online\0${source}\0${song}`).digest('hex').slice(0, 32);

function onlineHost({ vault, library, cacheRoot, settings, send, fetch, test, qrPollMs = QR_POLL_MS }) {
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
  };
  /** per source: { session, account, status, kept (whether the sign-in is saved for the next start) } */
  const states = new Map();
  let loaded = null;
  const signIns = new Map();
  const known = new Map();
  const lists = new Map();
  const jobs = new Map();
  const tokens = new Map();

  const scope = (id) => ({ domain: 'source', provider: id, account: 'default' });
  const on = (id) => !!sources[id] && settings()[SWITCH[id]] === true;
  function load() {
    loaded ||= Promise.all(
      Object.keys(sources).map(async (id) => {
        const st = { session: null, account: null, status: 'signed-out', kept: true };
        states.set(id, st);
        try {
          const saved = await vault.read(scope(id));
          if (saved?.session?.cookies?.MUSIC_U && saved.account?.id) {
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
    try {
      return await work(src, st);
    } catch (error) {
      if (error?.code === 'signed-out' && st.status === 'connected') {
        st.status = 'expired';
        pushState();
      }
      throw error;
    }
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
    tell('code', { url: code.url });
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
            const account = await src.account(session, signal);
            const st = states.get(id);
            st.session = session;
            st.account = account;
            st.status = 'connected';
            try {
              await vault.save(scope(id), { session, account });
              st.kept = true;
            } catch {
              st.kept = false;
            }
            lists.clear();
            pushState();
            tell('done');
            return;
          }
          if (r.state !== last) tell((last = r.state));
        }
      } catch (error) {
        if (!signal.aborted) tell('failed', { why: reason(error) });
      } finally {
        if (signIns.get(id) === controller) signIns.delete(id);
      }
    })();
    return true;
  }
  function cancelSignIn(id) {
    signIns.get(id)?.abort();
    signIns.delete(id);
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
    await vault.remove(scope(id)).catch(() => {});
    pushState();
    if (session) await sources[id].signOut(session).catch(() => {});
    return true;
  }

  /* ---------- lists ---------- */
  /** a song record for the page, remembered so it can be fetched by its id */
  function record(source, s) {
    const id = songKey(source, s.id);
    known.delete(id);
    known.set(id, { source, song: s.id, meta: s });
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value);
    return {
      id,
      source,
      title: s.title,
      artist: s.artist,
      album: s.album,
      cover: sources[source].thumb(s.cover),
      duration: s.duration,
      state: s.state,
    };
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

  /* ---------- fetching a song to play ---------- */
  /**
   * Make the song with this id playable and answer it as the page sees it: at once when it is kept, otherwise fetched
   * whole into the cache, checked and taken into the library. `token` names this request so it can be withdrawn; several requests for one song share
   * one download, which stops when every request for it is withdrawn.
   */
  async function fetchSong(key, token) {
    const kept = await library.onlineView(key);
    if (kept) return kept;
    const entry = known.get(key);
    if (!entry) throw new SourceError('gone');
    let job = jobs.get(key);
    if (!job) {
      const controller = new AbortController();
      job = { source: entry.source, controller, waiters: new Set(), promise: null };
      job.promise = download(key, entry, controller.signal).finally(() => {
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
      return view;
    } finally {
      job.waiters.delete(token);
      tokens.delete(token);
    }
  }
  function cancel(token) {
    const key = tokens.get(token);
    tokens.delete(token);
    const job = key && jobs.get(key);
    if (!job) return;
    job.waiters.delete(token);
    if (!job.waiters.size) job.controller.abort();
  }
  async function download(key, entry, signal) {
    const { meta } = entry;
    const lease = await withSession(entry.source, (src, st) =>
      src.lease(st.session, entry.song, settings().onlineTier, meta.duration, signal),
    );
    const ext = FORMATS[lease.format] || FORMATS[path.extname(new URL(lease.url).pathname).slice(1).toLowerCase()];
    if (!ext) throw new SourceError('service', 'format ' + lease.format);
    const dir = path.join(cacheRoot, entry.source);
    await fsp.mkdir(dir, { recursive: true });
    const part = path.join(dir, key + ext + '.part');
    const file = path.join(dir, key + ext);
    try {
      await save(lease.url, part, lease.size, signal, (done, total) =>
        send('online:progress', { id: key, done, total }),
      );
      // (a preview handed out as the song is refused even when the address did not say so)
      const length = await durationOf(part);
      if (meta.duration > 0 && length > 0 && length < Math.min(meta.duration * 0.9, meta.duration - 5))
        throw new SourceError('preview');
      signal.throwIfAborted();
      for (const other of Object.values(FORMATS))
        if (other !== ext) await fsp.rm(path.join(dir, key + other), { force: true });
      await fsp.rename(part, file);
    } catch (error) {
      await fsp.rm(part, { force: true }).catch(() => {});
      throw signal.aborted ? new SourceError('canceled') : error;
    }
    await writeLyrics(entry, file, signal).catch(() => {});
    const cover = meta.cover ? await picture(meta.cover, signal).catch(() => null) : null;
    signal.throwIfAborted();
    await library.adoptOnline({
      id: key,
      file,
      origin: { source: entry.source, song: entry.song, tier: lease.tier },
      meta,
      cover,
    });
  }
  /** the platform's lyrics, as the files beside the song the library reads */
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
      put(file + '.translation.lrc', lyr.translation),
      put(file + '.transliteration.lrc', lyr.transliteration),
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
    signIn,
    cancelSignIn,
    signOut,
    search,
    playlists,
    playlist,
    fetchSong,
    cancel,
    /** settings changed: a source turned off stops what it was doing */
    settingsChanged() {
      for (const id of Object.keys(sources))
        if (!on(id)) {
          cancelSignIn(id);
          for (const job of jobs.values()) if (job.source === id) job.controller.abort();
        }
      pushState();
    },
    close() {
      for (const c of signIns.values()) c.abort();
      for (const job of jobs.values()) job.controller.abort();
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
