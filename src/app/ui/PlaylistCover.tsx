// A playlist's cover: the picture the user chose for it, or — without one — its songs' covers cut into a poster: one
// to four of them, picked and placed by chance in one of a few splits (halves, a large one beside or over smaller
// ones, strips, quarters). The chance is seeded by the playlist's songs, so the poster stays as it is until the
// playlist changes, and is dealt again when it does.
import { memo, useMemo } from 'react';
import { coverUrl } from '../bridge';
import { mulberry32, hashStr } from '../../core/rng';
import { Cover, coverLook } from './kit';
import s from './PlaylistCover.module.css';

/** the splits for so many pictures (each a grid of named areas a, b, c, d: PlaylistCover.module.css) */
const SPLITS: Record<number, string[]> = {
  2: ['halves', 'rows'],
  3: ['side', 'top', 'strips'],
  4: ['quad', 'top3', 'feature', 'side3'],
};

export const PlaylistCover = memo(function PlaylistCover({
  cover,
  songs,
  covers,
  full,
}: {
  /** the cover the user chose, if any */
  cover?: string | null;
  /** the playlist's songs, in order (what the poster is dealt from) */
  songs: string[];
  /** each song's cover key */
  covers: (string | null | undefined)[];
  full?: boolean;
}) {
  const deal = useMemo(() => {
    const unique = [...new Set(covers.filter((k): k is string => !!k))];
    const rnd = mulberry32(hashStr(songs.join('|')));
    // (a seeded shuffle of the first few dozen covers: the poster is dealt from the whole list's start, not its first four)
    const pool = unique.slice(0, 48);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const n = Math.min(4, pool.length),
      splits = SPLITS[n];
    return { keys: pool.slice(0, n), split: splits ? splits[Math.floor(rnd() * splits.length)] : 'one' };
  }, [songs, covers]);
  if (cover) return <Cover k={cover} full={full} />;
  if (deal.keys.length < 2) return <Cover k={deal.keys[0]} full={full} />;
  return (
    <span className={coverLook + ' ' + s.poster} data-split={deal.split}>
      {deal.keys.map((k, i) => (
        <img
          key={k}
          src={coverUrl(k, full && i === 0)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          style={{ gridArea: 'abcd'[i] }}
        />
      ))}
    </span>
  );
});
