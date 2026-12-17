// What of the queue is kept for the next start: the whole of it, or for a long one the stretch around the song playing,
// with that song's place in the stretch (audit D12: the first 3000 kept, so a song further on came back as another).

/** The most songs kept: enough for any list a listener plays through, small enough to write on every change. */
export const KEEP_QUEUE = 3000;

/** The ids kept and the index of the playing occurrence among them (duplicates stay apart: it is a position). */
export function queueWindow(ids: readonly string[], index: number, limit = KEEP_QUEUE): { q: string[]; i: number } {
  const at = Math.max(0, Math.min(index, ids.length - 1));
  if (ids.length <= limit) return { q: ids.slice(), i: at };
  // (a little behind the song, most of it ahead: what comes next matters more than what was played)
  const start = Math.max(0, Math.min(at - Math.floor(limit / 4), ids.length - limit));
  return { q: ids.slice(start, start + limit), i: at - start };
}
