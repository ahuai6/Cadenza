// Lyrics found for a song by themselves (4.0.0 phase 7; the listener's choices of 2026-12-05): a library song with no
// lyrics at all, or an online song whose lyrics the listener has neither chosen nor written, is matched against the
// lyric services (lyric-service.cjs) once, and the best sure match is kept in the profile — never beside the music nor
// in its tags. The listener's own lyrics, or their choice, always come first (library.cjs lyricSources). The setting
// `autoFill` turns it off, and then lyrics are looked up only when the listener asks.
//
// A match is sure only when its title and artist are the song's, its length is within 3 s of the song's, and it is
// the same version (no live, remix or instrumental for a studio take); anything less is left for the listener to look
// up. Of the sure ones: one with a translation first; then by source — AMLL, QQ Music, NetEase, KuGou, any other; then
// word-timed before line-timed.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

/** a song nothing sure was found for is asked about again after this long (ms) */
const RETRY_MS = 7 * 24 * 3600 * 1000;
/** the longest a match's length may differ from the song's (s) */
const MAX_DELTA = 3;
/** the sources, best first (their names as lyric-service.cjs gives them) */
const SOURCE_RANK = ['AMLL', 'QQ 音乐', '网易云音乐', '酷狗音乐'];
const EXT = { ttml: 'ttml', lrc: 'lrc', yrc: 'yrc', krc: 'krc' };
/** the longest lyrics (chars) a song's chosen ones may be, as lyric-service.cjs reads a service's */
const MAX_CHOSEN = 500_000;

/** Whether a candidate carries a translation: given beside it, or in its own TTML. */
const translated = (item) =>
  !!item.translation?.trim() || (item.format === 'ttml' && /x-translation/.test(item.synced));
/** The best sure match among a search's candidates (null: none sure enough). */
function bestMatch(items) {
  const sure = items.filter(
    (item) =>
      item.synced &&
      EXT[item.format] &&
      !item.warnings?.length &&
      item.score > 0 &&
      item.delta !== null &&
      item.delta !== undefined &&
      item.delta <= MAX_DELTA,
  );
  const rank = (item) => {
    const i = SOURCE_RANK.indexOf(item.source);
    return i < 0 ? SOURCE_RANK.length : i;
  };
  sure.sort(
    (a, b) =>
      Number(translated(b)) - Number(translated(a)) ||
      rank(a) - rank(b) ||
      Number(b.precision === 'word') - Number(a.precision === 'word'),
  );
  return sure[0] || null;
}

/**
 * The store: `dir(id)` is a song's folder of its own (lyrics.<format>, translation.lrc, transliteration.lrc and
 * match.json, which says where they came from, or when nothing was found).
 */
function autoLyrics({ root, search, enabled, onFound }) {
  const dir = (id) => path.join(root(), id);
  const running = new Map();
  /** what was kept for a song: [{ role, format, file }] with the source's name, or null */
  function kept(id) {
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir(id), 'match.json'), 'utf8'));
    } catch {
      return null;
    }
    if (!meta?.found || !EXT[meta.format]) return null;
    return {
      source: String(meta.source || ''),
      // (chosen by the listener from a search: theirs, kept when found lyrics are let go)
      chosen: !!meta.chosen,
      files: [
        { role: 'lyrics', format: meta.format, file: path.join(dir(id), 'lyrics.' + EXT[meta.format]) },
        { role: 'translation', format: 'lrc', file: path.join(dir(id), 'translation.lrc') },
        { role: 'transliteration', format: 'lrc', file: path.join(dir(id), 'transliteration.lrc') },
      ].filter((entry) => fs.existsSync(entry.file)),
    };
  }
  /** whether a song was asked about lately (found or not) */
  function asked(id) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir(id), 'match.json'), 'utf8'));
      return meta.found || meta.cleared || Date.now() - (meta.at || 0) < RETRY_MS;
    } catch {
      return false;
    }
  }
  /** Ask for a song's lyrics, unless asked lately or still asking; `onFound(id)` once some are kept. */
  function request(track) {
    if (!enabled() || !track?.id || running.has(track.id) || asked(track.id)) return;
    if (!track.title || !track.artist) return;
    const job = (async () => {
      let items = [];
      try {
        items = await search({
          title: track.title,
          artist: track.artist,
          album: track.album || '',
          duration: track.duration || 0,
          isrc: track.isrc || '',
        });
      } catch {
        // (a service down, or the network: asked again another day, as when nothing is found)
      }
      const best = bestMatch(items);
      const home = dir(track.id);
      await fsp.mkdir(home, { recursive: true });
      if (best) {
        await fsp.writeFile(path.join(home, 'lyrics.' + EXT[best.format]), best.synced);
        for (const role of ['translation', 'transliteration'])
          if (best[role]?.trim()) await fsp.writeFile(path.join(home, role + '.lrc'), best[role]);
      }
      await fsp.writeFile(
        path.join(home, 'match.json'),
        JSON.stringify(
          best
            ? { found: true, at: Date.now(), source: best.source, format: best.format, id: best.id }
            : { found: false, at: Date.now() },
        ),
      );
      if (best && enabled()) onFound(track.id);
    })()
      .catch((error) => console.warn('[auto lyrics]', error?.message || error))
      .finally(() => running.delete(track.id));
    running.set(track.id, job);
  }
  /** Let a song's go (it left the library). */
  const drop = (id) => fsp.rm(dir(id), { recursive: true, force: true }).catch(() => {});
  /** Let every song's found lyrics go, as the listener asked: noted as let go, so none are looked for again. Gives the
   *  songs whose lyrics went. */
  async function clearAll() {
    await Promise.all(running.values());
    const ids = await fsp.readdir(root()).catch(() => []);
    const cleared = [];
    for (const id of ids) {
      const found = kept(id);
      if (!found || found.chosen) continue;
      const home = dir(id);
      for (const name of await fsp.readdir(home).catch(() => []))
        if (name !== 'match.json') await fsp.rm(path.join(home, name), { force: true });
      await fsp.writeFile(
        path.join(home, 'match.json'),
        JSON.stringify({ found: false, cleared: true, at: Date.now() }),
      );
      cleared.push(id);
    }
    return cleared;
  }
  /** Keep lyrics the listener chose from a search as the song's found ones (in the profile, as these are: never in the
   *  music file or beside it — writing them there is the edit mode's). Replaces what was found by itself. Gives the
   *  format kept, or null for a candidate that is not lyrics as a service gives them. */
  async function keep(id, item) {
    const text = (v) => (typeof v === 'string' && v.length <= MAX_CHOSEN ? v : '');
    const synced = text(item?.synced),
      plain = text(item?.plain),
      format = synced ? item.format : 'lrc',
      body = synced || plain;
    if (!body.trim() || !EXT[format]) return null;
    await running.get(id);
    const home = dir(id);
    await fsp.rm(home, { recursive: true, force: true });
    await fsp.mkdir(home, { recursive: true });
    await fsp.writeFile(path.join(home, 'lyrics.' + EXT[format]), body);
    for (const role of ['translation', 'transliteration'])
      if (text(item[role]).trim()) await fsp.writeFile(path.join(home, role + '.lrc'), text(item[role]));
    await fsp.writeFile(
      path.join(home, 'match.json'),
      JSON.stringify({
        found: true,
        chosen: true,
        at: Date.now(),
        source: String(item.source || '').slice(0, 64),
        format,
        id: String(item.id || '').slice(0, 128),
      }),
    );
    return format;
  }
  return { kept, request, keep, drop, clearAll, idle: () => Promise.all(running.values()) };
}

module.exports = { autoLyrics, bestMatch };
