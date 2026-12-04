// Which library songs have what they miss looked up (electron/tag-service.cjs), and when: one song at a time, in the
// background, a song played going first. A song is asked about once; one nothing sure was found for is asked again
// after RETRY_MS, and one whose own tags changed since (another title, artist, album or length) is asked anew. The
// answers are kept by library.cjs in the library record (`filled`), never in the file; the listener's clearing of them
// is kept too, so they are not filled again until the song's tags change.
//
// The record of a song: { key, at, found, source?, values?, coverKey?, cleared? } — `key` the tags it was asked by.

/** a song nothing sure was found for is asked about again after this long (ms) */
const RETRY_MS = 30 * 24 * 3600 * 1000;
/** a service that failed is not asked again for this long (ms): the network or the service is down */
const PAUSE_MS = 10 * 60 * 1000;
/** the pause between two songs in the background (ms), so a whole library is a slow trickle */
const SONG_GAP = 1500;

/** The fields a fill can give. */
const FIELDS = ['album', 'albumArtist', 'year', 'genre', 'track', 'disc'];

/** The tags a song is asked by: its record's `key`. */
const keyOf = (q) =>
  [q.title, q.artist, q.album, Math.round(q.duration || 0)].map((part) => String(part || '').toLowerCase()).join('\n');

/** Whether a song is due a look-up, by its record (or none). */
function due(record, key, now = Date.now()) {
  if (!record || record.key !== key) return true;
  if (record.found || record.cleared) return false;
  return now - (record.at || 0) >= RETRY_MS;
}

/**
 * The driver. `song(id)` gives what a song is asked by — `{ title, artist, album, duration, want }`, `want` the fields
 * it misses (and `cover`) — or null when it is not to be asked (gone, an online song, nothing missing); `record(id)` its
 * record; `keep(id, record, picture)` stores an answer.
 */
function autoTags({ lookup, enabled, song, record, keep, gap = SONG_GAP }) {
  const waiting = new Set();
  let running = null;
  let pausedUntil = 0;
  let timer = null;
  let stopped = false;
  function take() {
    for (const id of waiting) {
      waiting.delete(id);
      const q = song(id);
      if (q && due(record(id), keyOf(q))) return { id, q };
    }
    return null;
  }
  function next(delay = 0) {
    if (running || timer || stopped || !waiting.size) return;
    timer = setTimeout(
      () => {
        timer = null;
        void step();
      },
      Math.max(delay, pausedUntil - Date.now(), 0),
    );
  }
  async function step() {
    if (running || stopped || !enabled()) return;
    const job = take();
    if (!job) return;
    running = (async () => {
      const key = keyOf(job.q);
      try {
        const found = await lookup(job.q);
        if (stopped) return;
        if (found) {
          const { picture, source, ...rest } = found;
          const values = {};
          for (const name of FIELDS)
            if (job.q.want[name] && (Array.isArray(rest[name]) ? rest[name].length : rest[name]))
              values[name] = rest[name];
          await keep(job.id, { key, at: Date.now(), found: true, source, values }, job.q.want.cover ? picture : null);
        } else await keep(job.id, { key, at: Date.now(), found: false }, null);
      } catch (error) {
        // (every source failed: the song waits, and nothing is asked for a while)
        console.warn('[auto tags]', error?.message || error);
        waiting.add(job.id);
        pausedUntil = Date.now() + PAUSE_MS;
      }
    })().finally(() => {
      running = null;
      next(gap);
    });
  }
  return {
    /** Songs to ask about in the background, after those already waiting. */
    queue(ids) {
      if (!enabled()) return;
      for (const id of ids) waiting.add(id);
      next(gap);
    },
    /** A song to ask about before the rest (one played). */
    first(id) {
      if (!enabled()) return;
      const rest = [...waiting].filter((other) => other !== id);
      waiting.clear();
      waiting.add(id);
      for (const other of rest) waiting.add(other);
      next(0);
    },
    /** settles once nothing is being asked and nothing waits (or the service is paused) */
    async idle() {
      for (;;) {
        if (running) await running;
        else if (timer && pausedUntil <= Date.now()) await new Promise((resolve) => setTimeout(resolve, 20));
        else return;
      }
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      waiting.clear();
    },
  };
}

module.exports = { autoTags, due, keyOf, FIELDS };
