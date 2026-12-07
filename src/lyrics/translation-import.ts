// Taking a translation (or a reading) from other lyrics into the lyrics being edited: from another source of the song,
// a lookup's hit, or text the listener pastes. The other lyrics may be timed (LRC, TTML, a platform's word-timed
// lyrics) or plain, bilingual (each line followed by its translation) or the translation alone.
//
// Each line being edited is paired with one line of the other lyrics, in passes from the surest to the least sure:
//   text   the same original words (after the two are brought to one time by the median shift of the lines that
//          match once on each side), nearest in time, in order
//   time   the same time after that shift, each the other's nearest
//   order  what is left between two pairs, where both sides have as many lines there
// A pair from the last pass is only a guess; the editor shows how each was made so the listener can check it.
import { parseLyrics } from './parse';
import { isTtml, ttmlTime } from './ttml';
import { addTranslations, readableTtml } from './document';
import { lrcRowText, lrcSeconds, parseLrcRows, READING_MARK, writeLrcRow } from './lrc-rows';
import { PENDING_SUB } from './words';

export type ImportLane = 'translation' | 'transliteration';
/** A line of the lyrics being edited: its time (s), its words, and its translation or reading now ('' for none). */
export interface ImportTarget {
  at: number | null;
  text: string;
  current: string;
}
/** A line of the other lyrics: its time (s) where it has one, its original words ('' where it gives only the
 *  translation) and the translation or reading it brings. */
export interface ImportSource {
  at: number | null;
  text: string;
  value: string;
}
export type ImportEvidence = 'text' | 'time' | 'order';
/** Which line of the other lyrics a line takes (null: none), and how that was decided. */
export interface ImportMatch {
  source: number | null;
  evidence?: ImportEvidence;
}

/** how far apart two lines' times may be (s) to be the same time: a lookup's own LRC and its translation */
const SAME_TIME = 0.12;
/** …or, each the other's nearest, timed on another cut of the same lyrics (s) */
const NEAR_TIME = 1;
/** how far (s) a line may be from the other lyrics' line with the same words (after the shift) to be that line */
const TEXT_WINDOW = 6;
/** share of the other lyrics' lines whose words are the lyrics' own, above which they are the lyrics again (with no
 *  translation of their own) and not a translation */
const SAME_LYRICS = 0.5;

/** Words compared as one: width, case, punctuation and spaces aside. */
export const lyricKey = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\p{Z}\s]/gu, '');

const usable = (value: string) => {
  const text = value.trim();
  return text && !PENDING_SUB.test(text) ? text : '';
};

/** The lines of the lyrics being edited (LRC or TTML), with their translation or reading now. */
export function importTargets(text: string, lane: ImportLane): ImportTarget[] {
  if (isTtml(text)) {
    const rows = readableTtml(text);
    if (!rows) return [];
    const join = (slots: { value: string }[]) => slots.map((slot) => slot.value).join('');
    const mains = rows.filter((row) => row.kind === 'main');
    return mains.map((row, k) => ({
      at: ttmlTime(row.begin ?? undefined),
      text: join(row.slots).trim(),
      current: rows
        .filter((other) => other.kind === lane && other.line === k)
        .map((other) => join(other.slots).trim())
        .filter(Boolean)
        .join('\n'),
    }));
  }
  const { rows } = parseLrcRows(text);
  const out: ImportTarget[] = [];
  rows.forEach((row, i) => {
    if (row.raw !== undefined || row.sub) return;
    const words = lrcRowText(row).trim();
    if (!words) return;
    const subs: string[] = [];
    for (let j = i + 1; rows[j]?.sub; j++) {
      if ((rows[j].mark === READING_MARK) === (lane === 'transliteration')) subs.push(lrcRowText(rows[j]).trim());
    }
    const at = lrcSeconds(row.times[0]);
    out.push({ at: Number.isFinite(at) ? at : null, text: words, current: subs.filter(Boolean).join('\n') });
  });
  return out;
}

/** The lines of the other lyrics, each with the translation or reading it brings. Lyrics that are only these lyrics
 *  again, with nothing to bring, give none. */
export function importSources(other: string, lane: ImportLane, targets: ImportTarget[]): ImportSource[] {
  const own = new Set(targets.map((t) => lyricKey(t.text)).filter(Boolean));
  const mostlyOwn = (lines: string[]) =>
    lines.length > 0 && lines.filter((line) => own.has(lyricKey(line))).length / lines.length > SAME_LYRICS;
  const timed = isTtml(other) || /^\s*\[\d+[:,]\d+/m.test(other);
  if (timed) {
    const lines = parseLyrics(other).lines;
    const brought = lines.map((line) => ({
      at: line.t,
      text: line.text,
      value: usable(((lane === 'translation' ? line.subs : line.reads) ?? []).join('\n')),
    }));
    if (brought.some((line) => line.value)) return brought.filter((line) => line.value);
    // (a track of the translation alone, timed: a lookup's translation LRC)
    if (mostlyOwn(lines.map((line) => line.text))) return [];
    return lines.flatMap((line) => (usable(line.text) ? [{ at: line.t, text: '', value: usable(line.text) }] : []));
  }
  const lines = other
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  // (bilingual text: a line of the lyrics' own words followed by one that is not is that line and its translation)
  const out: ImportSource[] = [];
  let paired = 0;
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1];
    if (own.has(lyricKey(lines[i])) && next !== undefined && !own.has(lyricKey(next))) {
      if (usable(next)) out.push({ at: null, text: lines[i], value: usable(next) });
      paired++;
      i++;
    } else if (!own.has(lyricKey(lines[i])) && usable(lines[i]))
      out.push({ at: null, text: '', value: usable(lines[i]) });
  }
  if (!paired && mostlyOwn(lines)) return [];
  return out;
}

/** Pair each line being edited with a line of the other lyrics (see the head of this file). */
export function alignImport(targets: ImportTarget[], sources: ImportSource[]): ImportMatch[] {
  const matches: ImportMatch[] = targets.map(() => ({ source: null }));
  const blank = (k: number) => !targets[k].text.trim();
  const taken = new Set<number>();
  const put = (k: number, j: number, evidence: ImportEvidence) => {
    matches[k] = { source: j, evidence };
    taken.add(j);
  };
  const tKeys = targets.map((t) => lyricKey(t.text));
  const sKeys = sources.map((s) => lyricKey(s.text));
  const count = (keys: string[]) =>
    keys.reduce((m, key) => m.set(key, (m.get(key) ?? 0) + 1), new Map<string, number>());
  const tCount = count(tKeys),
    sCount = count(sKeys);
  // the shift between the two: the median of the lines whose words occur once on each side
  const shifts = tKeys
    .flatMap((key, k) => {
      if (!key || tCount.get(key) !== 1 || sCount.get(key) !== 1) return [];
      const j = sKeys.indexOf(key);
      const a = targets[k].at,
        b = sources[j].at;
      return a === null || b === null ? [] : [a - b];
    })
    .sort((a, b) => a - b);
  const shift = shifts[Math.floor(shifts.length / 2)] ?? 0;
  const gap = (k: number, j: number) => {
    const a = targets[k].at,
      b = sources[j].at;
    return a === null || b === null ? null : Math.abs(a - b - shift);
  };
  // the other lyrics' lines a line may still take: after the line the one before it took, before the one after's
  const bounds = (k: number) => {
    let low = -1,
      high = sources.length;
    for (let p = k - 1; p >= 0; p--)
      if (matches[p].source !== null) {
        low = matches[p].source!;
        break;
      }
    for (let n = k + 1; n < targets.length; n++)
      if (matches[n].source !== null) {
        high = matches[n].source!;
        break;
      }
    return [low, high] as const;
  };

  // text: in order, the nearest line with the same words
  let previous = -1;
  tKeys.forEach((key, k) => {
    if (!key) return;
    let best = -1,
      bestGap = Infinity;
    for (let j = previous + 1; j < sources.length; j++) {
      if (taken.has(j) || sKeys[j] !== key) continue;
      const d = gap(k, j);
      // (untimed: the first in order)
      if (d === null) {
        if (best < 0) best = j;
        if (targets[k].at === null || sources[j].at === null) break;
        continue;
      }
      if (d <= TEXT_WINDOW && d < bestGap) {
        best = j;
        bestGap = d;
      }
    }
    if (best >= 0) {
      put(k, best, 'text');
      previous = best;
    }
  });

  // time: the same time, then each the other's nearest within a second, between the pairs around it
  const byTime = (tolerance: number, mutual: boolean) =>
    targets.forEach((_, k) => {
      if (matches[k].source !== null || blank(k)) return;
      const [low, high] = bounds(k);
      let best = -1,
        bestGap = Infinity;
      for (let j = low + 1; j < high; j++) {
        if (taken.has(j)) continue;
        const d = gap(k, j);
        if (d !== null && d <= tolerance && d < bestGap) {
          best = j;
          bestGap = d;
        }
      }
      if (best < 0) return;
      if (
        mutual &&
        targets.some(
          (_, o) => o !== k && matches[o].source === null && !blank(o) && (gap(o, best) ?? Infinity) < bestGap,
        )
      )
        return;
      put(k, best, 'time');
    });
  byTime(SAME_TIME, true);
  byTime(NEAR_TIME, true);

  // order: between two pairs, as many lines on each side (a line with no words, an instrumental gap, takes none)
  let k = 0;
  while (k < targets.length) {
    if (matches[k].source !== null || blank(k)) {
      k++;
      continue;
    }
    let end = k;
    while (end < targets.length && matches[end].source === null) end++;
    const open: number[] = [];
    for (let n = k; n < end; n++) if (!blank(n)) open.push(n);
    const [low, high] = bounds(k);
    const free: number[] = [];
    for (let j = low + 1; j < high; j++) if (!taken.has(j)) free.push(j);
    if (free.length === open.length) free.forEach((j, n) => put(open[n], j, 'order'));
    k = end;
  }
  return matches;
}

/** Write translations or readings into the lyrics being edited: `picks[k]` is line k's new one, null to leave it as it
 *  is. A TTML takes them in `language` (replacing that language's where they are plain text); an LRC as lines with the
 *  line's own time right after it, in place of the ones it had. */
export function applyImport(
  text: string,
  lane: ImportLane,
  language: string,
  picks: (string | null)[],
): { text: string; changed: number } | null {
  if (isTtml(text)) {
    const result = addTranslations(
      text,
      language,
      picks.flatMap((value, row) => (value ? [{ row, translation: value }] : [])),
      lane,
      true,
    );
    return result && { text: result.text, changed: result.added };
  }
  const { rows, eol } = parseLrcRows(text);
  const out: string[] = [];
  let k = -1,
    changed = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    out.push(writeLrcRow(row));
    if (row.raw !== undefined || row.sub || !lrcRowText(row).trim()) continue;
    k++;
    const value = picks[k];
    let j = i + 1;
    const kept: string[] = [];
    let before = '';
    for (; rows[j]?.sub; j++) {
      const mine = (rows[j].mark === READING_MARK) === (lane === 'transliteration');
      if (mine && value) before += lrcRowText(rows[j]).trim() + '\n';
      else kept.push(writeLrcRow(rows[j]));
    }
    if (value) {
      const stamp = row.times.map((t) => '[' + t + ']').join('') + (lane === 'transliteration' ? READING_MARK : '');
      // (a translation before a reading, as the line shows them)
      const lines = value.split('\n').map((line) => stamp + line.trim());
      if (lane === 'translation') out.push(...lines, ...kept);
      else out.push(...kept, ...lines);
      if (before.trim() !== value.trim()) changed++;
    } else out.push(...kept);
    i = j - 1;
  }
  return { text: out.join(eol), changed };
}
