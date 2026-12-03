// The lyrics a song plays, with the translation and reading kept beside them laid in: a song's own .translation.lrc
// and .transliteration.lrc, or an online source's (electron/library.cjs readLyrics says which go with the lyrics that
// play). They are laid in the way lyrics found online are (LyricSources: a word-timed YRC or KRC read as timed LRC
// first, each line after the lyric line of its time), so a library song and an online one read the same. Lyrics that
// carry a translation (or reading) of their own keep it and take no second one.
import { Lib } from '../bridge';
import { asTimedLrc, parseLyrics, withLrcLines } from '../../engine';

export type SongLyrics = Awaited<ReturnType<NonNullable<typeof Lib>['lyrics']>>;

/** A song's lyrics as they play (null when it has none). */
export async function songLyrics(id: string): Promise<SongLyrics> {
  const lyr = await Lib!.lyrics(id);
  return lyr && { ...lyr, text: withCompanions(lyr) };
}
export function withCompanions(lyr: NonNullable<SongLyrics>): string {
  const { text, translation, transliteration } = lyr;
  if (lyr.source === 'ttml' || (!translation && !transliteration)) return text;
  const own = parseLyrics(text).lines;
  const extras = [
    !own.some((l) => l.subs.length) && translation,
    !own.some((l) => l.reads?.length) && transliteration,
  ].filter((x): x is string => !!x);
  if (!extras.length) return text;
  return extras.reduce((lrc, extra) => withLrcLines(lrc, extra).text, asTimedLrc(text));
}
