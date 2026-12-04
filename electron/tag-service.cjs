// What a library song is missing — its cover, album, album artist, year, genre, track and disc number — looked up by
// itself (4.0.0 phase 7; the listener's choices of 2026-12-05: only what is empty, only a sure match, kept in the library
// record and never written into the file). electron/auto-tags.cjs decides which songs are asked about and keeps the
// answers.
//
// Sources: MusicBrainz (open data, https://musicbrainz.org/doc/MusicBrainz_API — at most one request a second, a
// User-Agent naming the application) with the Cover Art Archive for covers; NetEase's public search, which the lyric
// search already asks (lyric-service.cjs), for songs MusicBrainz does not hold. (Not the iTunes Search API: its terms let
// its artwork promote the store only.)
//
// A match is sure only as a lyric match is (lyric-service.cjs `match`): the same title and artist, a length within 3 s
// of the song's, the same version. Of a sure recording, a release is taken only when it is the song's own album (by
// name) or, for a song with no album, the recording's first studio album, EP or single: never a compilation or a live
// album, whose cover and numbers are another record's.
const { match } = require('./lyric-service.cjs');

const MAX_BODY = 1_500_000;
const MAX_COVER = 8 * 1024 * 1024;
/** the longest a match's length may differ from the song's (s) */
const MAX_DELTA = 3;
/** the least time between two requests to MusicBrainz (ms; its rule is one a second) */
const MB_GAP = 1100;
const USER_AGENT = 'Cadenza/4.0 ( https://github.com/ahuai6/Cadenza )';
const MB = 'https://musicbrainz.org/ws/2/';
const CAA = 'https://coverartarchive.org/';
const RELEASE_RANK = { Album: 0, EP: 1, Single: 2 };

const field = (value) => (typeof value === 'string' ? value.trim().slice(0, 200) : '');
const normalized = (value) =>
  field(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\p{Z}]/gu, '');
const yearOf = (value) => {
  const year = Number(/^(\d{4})/.exec(String(value || ''))?.[1]);
  return year >= 1000 && year <= 9999 ? year : null;
};
const count = (value) => {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isSafeInteger(n) && n > 0 && n < 1000 ? n : null;
};
/** a genre as tags write it: "classic rock" → "Classic Rock" */
const genreName = (name) => field(name).replace(/(^|[\s-])(\p{Ll})/gu, (_, gap, letter) => gap + letter.toUpperCase());
/** Lucene's phrase: quotes and backslashes escaped */
const phrase = (value) => '"' + field(value).replace(/[\\"]/g, '\\$&') + '"';

/** Whether a candidate is the song: lyric-service.cjs's match, with nothing to warn of and the length close. */
function sure(q, item) {
  const result = match(q, item);
  return !result.warnings.length && result.delta !== null && result.delta <= MAX_DELTA ? result : null;
}

/** The names a MusicBrainz artist credit goes by: as credited, and by the artist's aliases (a sole artist only). */
function creditNames(credit) {
  if (!Array.isArray(credit) || !credit.length) return [];
  const joined = credit.map((part) => field(part?.name) + (part?.joinphrase || '')).join('');
  const names = [joined, credit.map((part) => field(part?.name)).join(' / ')];
  if (credit.length === 1) {
    names.push(field(credit[0]?.artist?.name));
    for (const alias of credit[0]?.artist?.aliases || []) names.push(field(alias?.name));
  }
  return [...new Set(names.filter(Boolean))];
}

/**
 * The fill a MusicBrainz recording search gives a song, or null: the sure recording's release (the song's album, or its
 * first studio record) with its year, track and disc number; `releaseGroup` and `release` say where its genres and cover
 * are looked up.
 */
function pickMusicBrainz(q, recordings) {
  for (const recording of Array.isArray(recordings) ? recordings : []) {
    const duration = +recording?.length / 1000 || 0;
    const artist = creditNames(recording?.['artist-credit']).find((name) => normalized(name) === normalized(q.artist));
    // (the credit checked by its names and aliases above; the rest as a lyric match is)
    if (!artist || !sure(q, { title: field(recording?.title), artist: q.artist, album: q.album, duration })) continue;
    const releases = (recording.releases || []).filter((release) => release?.id && release.status !== 'Bootleg');
    const own = q.album
      ? releases.filter((release) => normalized(release.title) === normalized(q.album))
      : releases
          .filter((release) => {
            const group = release['release-group'] || {};
            return group['primary-type'] in RELEASE_RANK && !(group['secondary-types'] || []).length;
          })
          .sort(
            (a, b) =>
              RELEASE_RANK[a['release-group']['primary-type']] - RELEASE_RANK[b['release-group']['primary-type']] ||
              String(a.date || '9999').localeCompare(String(b.date || '9999')),
          );
    const release = own[0];
    if (!release) continue;
    const group = release['release-group'] || {};
    // (the first year the record came out: the earliest of its releases here, a reissue's date aside)
    const years = releases
      .filter((other) => other['release-group']?.id && other['release-group'].id === group.id)
      .map((other) => yearOf(other.date))
      .filter(Boolean);
    const medium = release.media?.[0];
    return {
      source: 'MusicBrainz',
      album: field(release.title),
      albumArtist: creditNames(release['artist-credit'])[0] || '',
      year: years.length ? Math.min(...years) : yearOf(release.date),
      track: count(medium?.track?.[0]?.number),
      disc: count(medium?.position),
      release: release.id,
      releaseGroup: group.id || '',
    };
  }
  return null;
}

/** The fill NetEase's search gives a song, or null (no genres there; its cover by address). */
function pickNetease(q, songs) {
  for (const song of Array.isArray(songs) ? songs : []) {
    const item = {
      title: field(song?.name),
      artist: (song?.ar || []).map((a) => field(a?.name)).join(' / '),
      album: field(song?.al?.name),
      duration: +song?.dt / 1000 || 0,
    };
    if (!sure(q, item)) continue;
    if (q.album && normalized(q.album) !== normalized(item.album)) continue;
    const picture = field(song?.al?.picUrl);
    return {
      source: '网易云音乐',
      album: item.album,
      albumArtist: '',
      year:
        Number.isSafeInteger(song?.publishTime) && song.publishTime > 0
          ? new Date(song.publishTime).getUTCFullYear()
          : null,
      track: count(song?.no),
      disc: count(song?.cd),
      cover: /^https?:\/\/p\d+\.music\.126\.net\//.test(picture)
        ? picture.replace(/^http:/, 'https:') + '?param=500y500'
        : '',
    };
  }
  return null;
}

function tagService(fetcher = fetch) {
  let mbLast = 0;
  let mbQueue = Promise.resolve();
  async function body(res, limit) {
    if (!res.body) throw new Error('tag-service');
    let bytes = 0;
    const chunks = [];
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (bytes > limit) throw new Error('tag-size');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  async function getJson(address, signal, options = {}) {
    const res = await fetcher(address, { ...options, signal, redirect: 'error' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('tag-service');
    return JSON.parse((await body(res, MAX_BODY)).toString('utf8'));
  }
  /** a MusicBrainz request, one at a time and a second apart */
  function musicBrainz(route, params, signal) {
    const run = mbQueue.then(async () => {
      const wait = mbLast + MB_GAP - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      mbLast = Date.now();
      const address = new URL(MB + route);
      for (const [key, value] of Object.entries({ ...params, fmt: 'json' })) address.searchParams.set(key, value);
      return getJson(address, signal, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    });
    mbQueue = run.catch(() => {});
    return run;
  }
  /** a picture, by an address that may redirect (the Cover Art Archive hands its images to the Internet Archive) */
  async function picture(address, signal) {
    const res = await fetcher(address, { signal, headers: { 'User-Agent': USER_AGENT } });
    if (res.status === 404 || !res.ok) return null;
    return body(res, MAX_COVER);
  }
  async function fromMusicBrainz(q, signal) {
    const data = await musicBrainz(
      'recording',
      { query: 'recording:' + phrase(q.title) + ' AND artist:' + phrase(q.artist), limit: '10' },
      signal,
    );
    if (data && !Array.isArray(data.recordings)) throw new Error('tag-contract');
    const found = pickMusicBrainz(q, data?.recordings);
    if (!found) return null;
    const { release, releaseGroup, ...fill } = found;
    fill.genre = [];
    if (q.want.genre && releaseGroup) {
      const group = await musicBrainz('release-group/' + releaseGroup, { inc: 'genres' }, signal).catch(() => null);
      fill.genre = (Array.isArray(group?.genres) ? group.genres : [])
        .filter((genre) => field(genre?.name))
        .sort((a, b) => (b.count || 0) - (a.count || 0))
        .slice(0, 2)
        .map((genre) => genreName(genre.name));
    }
    if (q.want.cover)
      fill.picture =
        (await picture(CAA + 'release/' + release + '/front-500', signal).catch(() => null)) ||
        (releaseGroup
          ? await picture(CAA + 'release-group/' + releaseGroup + '/front-500', signal).catch(() => null)
          : null);
    return fill;
  }
  async function fromNetease(q, signal) {
    const data = await getJson('https://music.163.com/api/cloudsearch/pc', signal, {
      method: 'POST',
      body: new URLSearchParams({ s: q.title + ' ' + q.artist, type: '1', limit: '6', offset: '0' }),
    });
    if (!Array.isArray(data?.result?.songs) && data?.result?.songCount !== 0) throw new Error('tag-contract');
    const found = pickNetease(q, data.result.songs);
    if (!found) return null;
    const { cover, ...fill } = found;
    fill.genre = [];
    if (q.want.cover && cover) fill.picture = await picture(cover, signal).catch(() => null);
    return fill;
  }
  /**
   * Look a song up: `{ title, artist, album, duration, want }` (`want`: the fields it misses) → the fill of the first
   * source with a sure match, or null when none has one. Throws when every source failed (asked again another time).
   */
  return async function lookup(query, cancel) {
    const q = {
      title: field(query?.title),
      artist: field(query?.artist),
      album: field(query?.album),
      duration: Math.min(86400, +query?.duration || 0),
      want: { ...query?.want },
    };
    if (!q.title || !q.artist || !q.duration) return null;
    const timeout = AbortSignal.timeout(30000);
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    let failed = 0;
    for (const source of [fromMusicBrainz, fromNetease]) {
      try {
        const found = await source(q, signal);
        if (found) return found;
      } catch {
        failed++;
      }
    }
    if (failed === 2) throw new Error('tag-service');
    return null;
  };
}

module.exports = { tagService, pickMusicBrainz, pickNetease, genreName };
