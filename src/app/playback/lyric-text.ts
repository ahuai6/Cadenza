// The lyrics a song plays, with the translation and reading kept beside them laid in: a song's own .translation.lrc
// and .transliteration.lrc, or an online source's (electron/library.cjs readLyrics says which go with the lyrics that
// play). They are laid in the way lyrics found online are (LyricSources: a word-timed YRC or KRC read as timed LRC
// first, each line after the lyric line of its time), so a library song and an online one read the same. Lyrics that
// carry a translation (or reading) of their own keep it and take no second one.
import { Lib } from '../bridge';
import {
  asTimedLrc,
  dropCompanionCredits,
  dropCredits,
  parseLyrics,
  retimeLrc,
  ttmlWithTracks,
  withLrcLines,
} from '../../engine';
import { lib } from '../state';

export type SongLyrics = Awaited<ReturnType<NonNullable<typeof Lib>['lyrics']>>;

const changes = new Map<string, number>();
/** How often a song's lyrics changed apart from the page this run (found by themselves, fetched again from its
 *  source). A song whose picture is opening read its lyrics before: it reads them again when this moved meanwhile. */
export const lyricChanges = (id: string) => changes.get(id) ?? 0;
export function noteLyricsChanged(id: string) {
  changes.set(id, lyricChanges(id) + 1);
}

/** A song's lyrics as they play (null when it has none). */
export async function songLyrics(id: string): Promise<SongLyrics> {
  const got = await Lib!.lyrics(id);
  const lyr = got?.platform ? withoutCredits(id, got) : got;
  return lyr && { ...lyr, text: withCompanions(withTracks(lyr)) };
}
/** The lyrics with only the translation and reading chosen to show (library.cjs setLyricTracks): a TTML's languages
 *  kept or taken out; a translation or reading kept beside them, laid in or not. */
function withTracks(lyr: NonNullable<SongLyrics>): NonNullable<SongLyrics> {
  const t = lyr.tracks;
  if (!t) return lyr;
  if (lyr.source === 'ttml') return { ...lyr, text: ttmlWithTracks(lyr.text, t) };
  return {
    ...lyr,
    translation: t.translation === null ? undefined : lyr.translation,
    transliteration: t.transliteration === null ? undefined : lyr.transliteration,
  };
}
/** A platform's lyrics, and what goes with them, without the credits at their top (src/lyrics/credits.ts): the
 *  listener's own lyrics are never changed. */
function withoutCredits(id: string, lyr: NonNullable<SongLyrics>): NonNullable<SongLyrics> {
  const L = lib.get(),
    t = L.tracks.find((x) => x.id === id) ?? L.online?.find((x) => x.id === id);
  const drop = (text: string | undefined) => (text ? dropCredits(text, t?.title, t?.artist) : text);
  // (a translation or reading also loses its lines before the first sung one: the credits' translations)
  const text = drop(lyr.text)!,
    timing = drop(lyr.timing),
    base = lyr.timing ?? lyr.text,
    kept = timing ?? text,
    beside = (extra: string | undefined) => {
      const own = drop(extra);
      return own && dropCompanionCredits(own, base, kept);
    };
  return {
    ...lyr,
    text,
    translation: beside(lyr.translation),
    transliteration: beside(lyr.transliteration),
    timing,
  };
}
export function withCompanions(lyr: NonNullable<SongLyrics>): string {
  const { text, translation, transliteration } = lyr;
  // (`timing`: the line-timed cut the companions were timed on, beside word-timed lyrics — library.cjs readLyrics)
  if (lyr.source === 'ttml' || (!translation && !transliteration)) return text;
  const own = parseLyrics(text).lines;
  // (a reading laid in marked as one, so it shows as the line's reading and not as a second translation)
  const extras = [
    !own.some((l) => l.subs.length) && translation && { text: translation, reading: false },
    !own.some((l) => l.reads?.length) && transliteration && { text: transliteration, reading: true },
  ].filter((x): x is { text: string; reading: boolean } => !!x);
  if (!extras.length) return text;
  const main = asTimedLrc(text);
  // (word-timed lyrics whose translation was timed on their line-timed cut: moved onto these lyrics' own lines first)
  // (a companion can come word-timed itself — the original under a translation that plays: read as its timed LRC)
  const timed = (extra: string) => (lyr.timing ? retimeLrc(extra, lyr.timing, main) : asTimedLrc(extra));
  return extras.reduce((lrc, extra) => withLrcLines(lrc, timed(extra.text), { reading: extra.reading }).text, main);
}
