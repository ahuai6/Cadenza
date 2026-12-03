// An online song fetched while it plays. The file is made at its full length at once and filled in piece by piece,
// with a map of the pieces that have arrived beside it (`<file>.ranges`). The native decoders read the file through
// that map (native/cadenza-audio/src/source.rs): a read of a piece not there yet waits for it and leaves word of where
// it waits (`<file>.want-<pid>`), and the piece a reader waits for is fetched next, so playback starts with the opening
// and a jump fetches only what is near it. Whatever no one waits for is filled in in order, until the file is whole;
// then the map goes, and the file is an ordinary one.
//
// The map: `CDR1 <length> <state> <count> <start> <end>… <count>` (state o: arriving, d: whole, e: failed), written over
// in place; the repeated count tells a reader a map caught mid-write.
//
// A server that does not answer ranges is read from the start to the end, in order: the song still plays while it
// arrives, only a jump ahead waits for the bytes before it. An address that expires is renewed (`renew`) and the fetch
// goes on from where it was.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

/** pieces are written down in the map at most this often (ms) */
const MAP_MS = 60;
/** how often the readers' waits are looked at (ms) */
const WANT_MS = 80;
/** a reader waiting this close ahead of what is being fetched is served by the fetch as it goes (bytes); one further
 *  (a decoder reading a file's end as it opens it) is fetched for at once */
const NEAR = 128 * 1024;
/** what is fetched past the newest wait before older waits are served (bytes) */
const SERVE = 2 * 1024 * 1024;
/** a jump starts on a boundary of this (bytes) */
const ALIGN = 64 * 1024;
/** a fetch that receives nothing for this long has stalled (ms) */
const STALL_MS = 20000;
/** tries of one piece before giving up (the address renewed where the server refuses it) */
const TRIES = 5;

class StreamError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

const mapPath = (file) => file + '.ranges';

/** the pieces still missing in [0, total), in order */
function gaps(ranges, total) {
  const out = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s > at) out.push([at, s]);
    at = Math.max(at, e);
  }
  if (at < total) out.push([at, total]);
  return out;
}
/** add [s, e) to sorted, merged ranges */
function addRange(ranges, s, e) {
  if (e <= s) return ranges;
  const out = [];
  let placed = false;
  for (const [a, b] of ranges) {
    if (b < s) out.push([a, b]);
    else if (a > e) {
      if (!placed) out.push([s, e]);
      placed = true;
      out.push([a, b]);
    } else {
      s = Math.min(s, a);
      e = Math.max(e, b);
    }
  }
  if (!placed) out.push([s, e]);
  return out;
}
const covered = (ranges, at) => ranges.some(([s, e]) => s <= at && at < e);
const writeMap = (total, state, ranges) =>
  `CDR1 ${total} ${state} ${ranges.length} ${ranges.map(([s, e]) => `${s} ${e}`).join(' ')}${ranges.length ? ' ' : ''}${ranges.length}\n`;

/**
 * Start fetching `url` into `file` (any earlier file and map there are replaced). Answers once the length is known and
 * the file made: { total, ranged, ready(bytes), done, abort(), arrived() }. `ready(n)` settles once the first n bytes
 * are there; `done` once the file is whole and its map gone (or fails, the map then saying so).
 */
async function openStream({ file, url, size = 0, fetch, renew, signal, onProgress = () => {} }) {
  const controller = new AbortController();
  const stop = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]);
  let address = url;
  const map = mapPath(file);
  const dir = path.dirname(file),
    base = path.basename(file);
  // (what an earlier fetch left)
  await fsp.rm(map, { force: true });
  await clearWants();

  let first = await request(0, null);
  const ranged = first.status === 206;
  const total = ranged
    ? Number(/\/(\d+)\s*$/.exec(first.headers.get('content-range') || '')?.[1])
    : Number(first.headers.get('content-length')) || size;
  if (!(total > 0)) {
    await first.body?.cancel().catch(() => {});
    throw new StreamError('service', 'length');
  }
  if (size > 0 && total !== size) {
    await first.body?.cancel().catch(() => {});
    throw new StreamError('service', 'length differs');
  }
  // the map first, so no reader takes the file for a whole one
  await fsp.writeFile(map, writeMap(total, 'o', []));
  const fh = await fsp.open(file, 'w+');
  await fh.truncate(total);

  let ranges = [];
  let state = 'o';
  let mapTimer = null;
  let mapWriting = Promise.resolve();
  const flushMap = () => {
    clearTimeout(mapTimer);
    mapTimer = null;
    const text = writeMap(total, state, ranges);
    mapWriting = mapWriting.then(() => fsp.writeFile(map, text).catch(() => {}));
    return mapWriting;
  };
  const scheduleMap = () => {
    if (!mapTimer) mapTimer = setTimeout(flushMap, MAP_MS);
  };
  const waiters = new Set();
  const settleWaiters = () => {
    for (const w of waiters)
      if (state === 'd' || (ranges.length && ranges[0][0] === 0 && ranges[0][1] >= w.bytes)) {
        waiters.delete(w);
        w.resolve();
      }
  };
  let lastTold = 0;
  const arrived = () => ranges.reduce((n, [s, e]) => n + e - s, 0);

  /** the readers waiting now: where, and since when (newest first) */
  async function wants() {
    const out = [];
    for (const name of await fsp.readdir(dir).catch(() => [])) {
      if (!name.startsWith(base + '.want-')) continue;
      const p = path.join(dir, name);
      const [text, st] = await Promise.all([fsp.readFile(p, 'utf8').catch(() => ''), fsp.stat(p).catch(() => null)]);
      const at = Number(text.trim());
      if (st && Number.isSafeInteger(at) && at >= 0 && at < total && !covered(ranges, at))
        out.push({ at, since: st.mtimeMs });
    }
    return out.sort((a, b) => b.since - a.since);
  }
  async function clearWants() {
    for (const name of await fsp.readdir(dir).catch(() => []))
      if (name.startsWith(base + '.want-')) await fsp.rm(path.join(dir, name), { force: true }).catch(() => {});
  }
  /** where a fetch of the piece at `at` starts: on a boundary, not before what is already there */
  function startFor(at) {
    let s = at - (at % ALIGN);
    for (const [a, b] of ranges) if (a <= s && s < b) s = b;
    return Math.min(s, at);
  }

  async function request(start, end) {
    const headers = { Range: `bytes=${start}-${end == null ? '' : end - 1}` };
    let res;
    try {
      res = await fetch(address, { headers, signal: stop });
    } catch {
      if (stop.aborted) throw new StreamError('canceled');
      throw new StreamError('network');
    }
    if (res.status === 403 || res.status === 404 || res.status === 410) {
      await res.body?.cancel().catch(() => {});
      throw new StreamError('expired', 'status ' + res.status);
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new StreamError('network', 'status ' + res.status);
    }
    return res;
  }

  /** Write one answer's body from `start`; stop early (false) when a reader waits elsewhere. */
  async function pump(res, start, origin) {
    const reader = res.body.getReader();
    let pos = start;
    let stalled = false;
    const watch = () =>
      setTimeout(() => {
        stalled = true;
        reader.cancel().catch(() => {});
      }, STALL_MS);
    let stall = watch();
    let checked = Date.now();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (stalled) throw new StreamError('stall');
        if (done) return true;
        clearTimeout(stall);
        stall = watch();
        let chunk = value;
        if (pos + chunk.length > total) chunk = chunk.subarray(0, total - pos);
        if (chunk.length) {
          await fh.write(chunk, 0, chunk.length, pos);
          ranges = addRange(ranges, pos, pos + chunk.length);
          pos += chunk.length;
          scheduleMap();
          settleWaiters();
          if (Date.now() - lastTold > 250) {
            lastTold = Date.now();
            onProgress(arrived(), total);
          }
        }
        if (pos >= total) return true;
        // the piece fetched here is there already (an earlier fetch of it): on to what is missing
        if (covered(ranges, pos) && ranged) {
          const next = ranges.find(([s, e]) => s <= pos && pos < e)[1];
          if (next > pos) return false;
        }
        if (ranged && Date.now() - checked > WANT_MS) {
          checked = Date.now();
          const waiting = await wants();
          // (a reader waiting just ahead is served by going on; one elsewhere, newer than this fetch or once this one
          // has run well past where it was asked for, is served next)
          const elsewhere = waiting.find((w) => w.at < pos || w.at > pos + NEAR);
          if (elsewhere && (elsewhere.since > origin.since || pos > origin.at + SERVE)) return false;
        }
      }
    } finally {
      clearTimeout(stall);
      await reader.cancel().catch(() => {});
    }
  }

  async function run() {
    let res = first;
    let start = 0;
    // (the opening: fetched for whoever reads it first, so a reader waiting elsewhere is served at once)
    let origin = { at: 0, since: 0 };
    let tries = 0;
    first = null;
    while (!stop.aborted) {
      try {
        if (!res) {
          const missing = gaps(ranges, total);
          if (!missing.length) break;
          const waiting = ranged ? await wants() : [];
          let piece;
          if (waiting.length) {
            const w = waiting[0];
            start = startFor(w.at);
            piece = missing.find(([s, e]) => s <= start && start < e) || missing[0];
            origin = { at: w.at, since: w.since };
          } else {
            // in order from where the last fetch stopped, then from the start (a fetch no reader asked for: any reader
            // that comes to wait elsewhere is served before it goes on)
            piece = missing.find(([s]) => s >= start) || missing[0];
            start = Math.max(start, piece[0]);
            if (start >= piece[1]) start = piece[0];
            origin = { at: start, since: 0 };
          }
          // (a server that answers no ranges is read whole again from the start, past what is there)
          res = await request(ranged ? start : 0, ranged ? piece[1] : null);
          if (ranged && res.status !== 206) throw new StreamError('service', 'range refused');
          if (!ranged) start = 0;
        }
        const whole = await pump(res, start, origin);
        res = null;
        tries = 0;
        if (whole && !ranged && gaps(ranges, total).length) throw new StreamError('network', 'short');
        // (where this fetch stopped: the next in-order fetch carries on from there)
        start = ranges.find(([s, e]) => s <= start && start < e)?.[1] ?? start;
      } catch (error) {
        res = null;
        if (stop.aborted) throw new StreamError('canceled');
        const code = error instanceof StreamError ? error.code : 'network';
        if (++tries > TRIES) throw error instanceof StreamError ? error : new StreamError('network');
        if (code === 'expired' && renew) {
          address = await renew(total);
          continue;
        }
        if (code !== 'network' && code !== 'stall') throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** tries));
      }
    }
    if (stop.aborted) throw new StreamError('canceled');
  }

  const done = (async () => {
    try {
      await run();
      await fh.sync().catch(() => {});
      await fh.close();
      state = 'd';
      await flushMap();
      settleWaiters();
      onProgress(total, total);
      // (whole: an ordinary file from here on)
      await fsp.rm(map, { force: true });
      await clearWants();
    } catch (error) {
      await fh.close().catch(() => {});
      state = 'e';
      await flushMap();
      for (const w of waiters) w.reject(error);
      waiters.clear();
      await clearWants();
      throw error;
    }
  })();
  done.catch(() => {});

  return {
    total,
    ranged,
    done,
    arrived,
    /** settles once the first `bytes` bytes are there */
    ready(bytes) {
      return new Promise((resolve, reject) => {
        const w = { bytes: Math.min(bytes, total), resolve, reject };
        waiters.add(w);
        settleWaiters();
        if (state === 'e') reject(new StreamError('network'));
      });
    },
    /** the first `n` bytes, read from the file (once they are there) */
    async head(n) {
      const buf = Buffer.alloc(Math.min(n, total));
      const h = await fsp.open(file, 'r');
      try {
        await h.read(buf, 0, buf.length, 0);
      } finally {
        await h.close();
      }
      return buf;
    },
    abort() {
      controller.abort();
    },
  };
}

/** the start read first, to tell how much more a file's tags take */
const HEAD = 64 * 1024;
/**
 * How much of a file's start its tags take (what the library reads before the song is taken in): an ID3v2 tag and the
 * first frames after it; a FLAC file's metadata blocks (its pictures can be megabytes) and its first frames. `head`:
 * the bytes there. An answer longer than `head` asks for more: read that much and ask again.
 */
function headerLength(head) {
  const frames = 16 * 1024;
  if (head.length >= 4 && head.toString('latin1', 0, 4) === 'fLaC') {
    for (let at = 4; ; ) {
      if (head.length < at + 4) return at + 4;
      const last = head[at] & 0x80;
      at += 4 + head.readUIntBE(at + 1, 3);
      if (last) return at + frames;
    }
  }
  if (head.length >= 10 && head.toString('latin1', 0, 3) === 'ID3')
    return (
      10 + (((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f)) + HEAD
    );
  return HEAD;
}

/** Wait for a file's tags to be there (headerLength), at most `max` bytes of its start. */
async function headerReady(stream, max = 32 * 1024 * 1024) {
  let n = Math.min(HEAD, stream.total);
  for (;;) {
    await stream.ready(n);
    const need = Math.min(headerLength(await stream.head(n)), max, stream.total);
    if (need <= n) return n;
    n = need;
  }
}

module.exports = { openStream, headerReady, headerLength, StreamError, gaps, addRange, mapPath };
