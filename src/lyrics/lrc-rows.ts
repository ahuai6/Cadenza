// An LRC file as rows the lyric editor can show and change one at a time — its line times, its words and their own
// times — and write back exactly as it was everywhere it was not changed. A line that is not a timed lyric (a tag such
// as [ar:…], a blank line, anything else) is kept as it is and shown as such.

/** A time as LRC writes it: minutes, seconds, and an optional fraction (`01:02.50`, `1:02`, `01:02:50`). */
const TIME = /^\d+:\d{1,2}(?:[.:]\d+)?$/;
const LEAD = /^((?:\[\d+:\d{1,2}(?:[.:]\d+)?\])+)/;
/** a word's time inside a line: <mm:ss.xx>, or [mm:ss.xx] in a line that has none of those */
const ANGLE = /<(\d+:\d{1,2}(?:[.:]\d+)?)>/,
  SQUARE = /\[(\d+:\d{1,2}(?:[.:]\d+)?)\]/;
/** marks before a line's words ({read}: parse.ts reads every {word} as a mark, not as text) */
const MARKS = /^(?:\{\w+\})+/;

export interface LrcWord {
  /** the word's own time (an inline <mm:ss.xx> anchor before it), or null for text with none */
  at: string | null;
  text: string;
  /** where it ends, where that is written: an anchor right after it with no text of its own (the word-timed lyrics a
   *  platform gives, read as LRC, end every word so) */
  end?: string;
}
export interface LrcRow {
  /** the line's times, as written ([mm:ss.xx] — a line may carry several) */
  times: string[];
  words: LrcWord[];
  /** a line that is not a timed lyric, kept verbatim */
  raw?: string;
  /** a line with the same time as the lyric line before it: a translation or a reading of that line */
  sub?: boolean;
  /** marks written before its words, kept as they are: READING_MARK says the line is a reading */
  mark?: string;
  /** its word times written in square brackets ([mm:ss.xx] inside the line, as some players write them) */
  square?: boolean;
}
export interface LrcRows {
  rows: LrcRow[];
  /** the file's line ending, written back as it was */
  eol: string;
}

export function parseLrcRows(text: string): LrcRows {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let last: string | null = null;
  const rows = text.split(/\r?\n/).map((line): LrcRow => {
    const m = LEAD.exec(line);
    if (!m) return { times: [], words: [], raw: line };
    const times = [...m[1].matchAll(/\[([^\]]+)\]/g)].map((x) => x[1]);
    let body = line.slice(m[1].length);
    const mark = MARKS.exec(body)?.[0];
    if (mark) body = body.slice(mark.length);
    // (split on the word anchors: text, time, text, time, text… — in angle brackets, or failing those in square ones)
    const square = !ANGLE.test(body) && SQUARE.test(body);
    const parts = body.split(square ? SQUARE : ANGLE),
      words: LrcWord[] = [];
    if (parts[0] !== '' || parts.length === 1) words.push({ at: null, text: parts[0] });
    for (let i = 1; i < parts.length; i += 2) {
      const before = words[words.length - 1];
      // (an anchor with no text before the next anchor or the line's end: where the word before it ends)
      if (parts[i + 1] === '' && before?.text && !before.end) before.end = parts[i];
      else words.push({ at: parts[i], text: parts[i + 1] });
    }
    const sub = last !== null && times.join() === last;
    last = times.join();
    return { times, words, sub, ...(mark ? { mark } : {}), ...(square ? { square } : {}) };
  });
  return { rows, eol };
}

export function writeLrcRow(row: LrcRow): string {
  if (row.raw !== undefined) return row.raw;
  const [open, close] = row.square ? ['[', ']'] : ['<', '>'];
  return (
    row.times.map((t) => '[' + t + ']').join('') +
    (row.mark ?? '') +
    row.words.map((w) => (w.at ? open + w.at + close : '') + w.text + (w.end ? open + w.end + close : '')).join('')
  );
}
export const writeLrcRows = (r: LrcRows) => r.rows.map(writeLrcRow).join(r.eol);

/** Whether a time is one LRC can write. */
export const isLrcTime = (value: string) => TIME.test(value.trim());
/** A row's whole text, its words' times left out. */
export const lrcRowText = (row: LrcRow) => (row.raw !== undefined ? row.raw : row.words.map((w) => w.text).join(''));
/** Seconds from an LRC time (NaN where it is not one). */
export function lrcSeconds(value: string) {
  const m = /^(\d+):(\d{1,2})(?:[.:](\d+))?$/.exec(value.trim());
  return m ? +m[1] * 60 + +m[2] + (m[3] ? +('0.' + m[3]) : 0) : NaN;
}

/** The changes the editor makes: each returns the text anew, or the same text where the change cannot be made. */
export type LrcEdit =
  | { row: number; time: number; value: string }
  | { row: number; word: number; at: string }
  | { row: number; word: number; text: string }
  | { row: number; text: string };
export function editLrc(text: string, e: LrcEdit): string {
  const r = parseLrcRows(text),
    row = r.rows[e.row];
  if (!row || row.raw !== undefined) return text;
  if ('time' in e) {
    if (!isLrcTime(e.value) || e.time >= row.times.length) return text;
    row.times[e.time] = e.value.trim();
  } else if ('at' in e) {
    const w = row.words[e.word],
      before = row.words[e.word - 1];
    if (!w || !isLrcTime(e.at)) return text;
    if (before?.end && w.at && lrcSeconds(before.end) === lrcSeconds(w.at)) before.end = e.at.trim();
    w.at = e.at.trim();
  } else if ('word' in e) {
    const w = row.words[e.word];
    if (!w) return text;
    w.text = e.text;
  } else {
    // (the whole line's text: a line timed word by word keeps its first word's time, the rest of its anchors go)
    const at = row.words.find((w) => w.at)?.at ?? null;
    row.words = [{ at: row.words.length > 1 ? at : (row.words[0]?.at ?? null), text: e.text }];
  }
  return writeLrcRows(r);
}
/** A new line after `after` (-1: at the top), at `time`. */
export function addLrcRow(text: string, after: number, time: string): string {
  if (!isLrcTime(time)) return text;
  const r = parseLrcRows(text);
  r.rows.splice(after + 1, 0, { times: [time.trim()], words: [{ at: null, text: '' }] });
  return writeLrcRows(r);
}
export function removeLrcRow(text: string, row: number): string {
  const r = parseLrcRows(text);
  if (!r.rows[row]) return text;
  r.rows.splice(row, 1);
  return writeLrcRows(r);
}

/** a lyric line's text as compared across two cuts of the same lyrics: case, spacing and punctuation left out */
const sameText = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
/**
 * A translation or reading timed on one cut of a song's lyrics (`timing`: a source's line-timed LRC) moved onto another
 * (`main`: its word-timed lyrics as timed LRC), whose times can differ by much more than a translation's laying-in
 * allows (a source's two cuts can drift seconds apart). The two cuts' lines are paired by their text, in order (the
 * longest common run); each line of `extra` at a `timing` line's time takes the time of the `main` line paired with it.
 * Lines with no pair keep their own time.
 */
export function retimeLrc(extra: string, timing: string, main: string): string {
  const lyricLines = (text: string) =>
    parseLrcRows(text)
      .rows.filter((row) => row.raw === undefined && !row.sub && lrcRowText(row).trim())
      .map((row) => ({ at: lrcSeconds(row.times[0]), time: row.times[0], key: sameText(lrcRowText(row)) }))
      .filter((line) => Number.isFinite(line.at) && line.key);
  const from = lyricLines(timing),
    to = lyricLines(main);
  if (!from.length || !to.length) return extra;
  // the longest common run of lines, by text
  const n = from.length,
    m = to.length,
    run = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      run[i][j] = from[i].key === to[j].key ? run[i + 1][j + 1] + 1 : Math.max(run[i + 1][j], run[i][j + 1]);
  const moved: { at: number; time: string }[] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (from[i].key === to[j].key) moved.push({ at: from[i++].at, time: to[j++].time });
    else if (run[i + 1][j] >= run[i][j + 1]) i++;
    else j++;
  }
  const { rows, eol } = parseLrcRows(extra);
  for (const row of rows) {
    if (row.raw !== undefined || !row.times.length) continue;
    const at = lrcSeconds(row.times[0]);
    const pair = moved.find((p) => Math.abs(p.at - at) <= SAME_TIME);
    if (pair) row.times = [pair.time];
  }
  return writeLrcRows({ rows, eol });
}

/** A same-time line written with this mark in front is the line's reading (romanisation, kana), not its translation
 *  (parse.ts): how a reading kept in a file of its own is told apart once laid into the lyrics. */
export const READING_MARK = '{read}';
/** how far apart a translation's time and its lyric line's may be (s): the same time, as a lookup's LRC gives it */
const SAME_TIME = 0.05;
/** …or, failing that, timed on another cut of the same lyrics (s): a source's translation is timed on its line-timed
 *  LRC, a few tenths of a second off its word-timed lyrics. Only a line and a lyric line nearest each other pair up. */
const NEAR_TIME = 1;

/** Lay an LRC translation or reading (a separate LRC of the same song, as an online lookup gives it) into a lyric LRC:
 *  each of its lines goes right after the lyric line it belongs to, written with that line's own time stamps — a line
 *  with the same time as the one before it is that line's translation or reading (parse.ts; `reading`: marked as a
 *  reading). A line belongs to the lyric line with the same time, or the nearest within a twentieth of a second; what
 *  is left pairs up where a line and a lyric line are each other's nearest within a second. A line with none is left
 *  out, and a lyric line takes at most one. The lyric's own text is written back as it was. */
export function withLrcLines(
  main: string,
  extra: string,
  opts: { reading?: boolean } = {},
): { text: string; added: number } {
  const { rows, eol } = parseLrcRows(main);
  const lines = parseLrcRows(extra)
    .rows.filter((row) => row.raw === undefined && !row.sub && lrcRowText(row).trim())
    .map((row) => ({ at: lrcSeconds(row.times[0]), text: lrcRowText(row) }))
    .filter((line) => Number.isFinite(line.at));
  // the lyric lines: each one's first row (its time) and its last (after its own translations and readings)
  const leads: { at: number; row: number; last: number }[] = [];
  rows.forEach((row, i) => {
    if (row.raw !== undefined || row.sub) return;
    let last = i;
    while (rows[last + 1]?.sub) last++;
    const at = lrcSeconds(row.times[0]);
    if (Number.isFinite(at)) leads.push({ at, row: i, last });
  });
  const pairOf = new Map<number, number>(),
    taken = new Set<number>();
  const pair = (tolerance: number, mutual: boolean) =>
    leads.forEach((lead, k) => {
      if (pairOf.has(k)) return;
      let best = -1;
      for (let j = 0; j < lines.length; j++) {
        if (taken.has(j)) continue;
        const d = Math.abs(lines[j].at - lead.at);
        if (d <= tolerance && (best < 0 || d < Math.abs(lines[best].at - lead.at))) best = j;
      }
      if (best < 0) return;
      const d = Math.abs(lines[best].at - lead.at);
      if (mutual && leads.some((other, o) => o !== k && !pairOf.has(o) && Math.abs(lines[best].at - other.at) < d))
        return;
      pairOf.set(k, best);
      taken.add(best);
    });
  pair(SAME_TIME, false);
  pair(NEAR_TIME, true);
  const after = new Map(leads.map((lead, k) => [lead.last, k]));
  const out: string[] = [];
  rows.forEach((row, i) => {
    out.push(writeLrcRow(row));
    const k = after.get(i);
    const j = k === undefined ? undefined : pairOf.get(k);
    if (j === undefined) return;
    out.push(
      rows[leads[k!].row].times.map((t) => '[' + t + ']').join('') + (opts.reading ? READING_MARK : '') + lines[j].text,
    );
  });
  return { text: out.join(eol), added: pairOf.size };
}

/** The platforms' word-timed formats, which the editor edits as the timed LRC they play as (parse.ts asTimedLrc):
 *  NetEase's YRC (QQ's QRC arrives as YRC) and KuGou's KRC. */
export type WordFormat = 'yrc' | 'krc';
export function wordFormat(text: string): WordFormat | null {
  const t = text.replace(/^﻿/, '');
  if (/^\[\d+,\d+\]\(\d+,\d+,\d+\)/m.test(t)) return 'yrc';
  if (/^\[\d+,\d+\]<\d+,\d+,\d+>/m.test(t)) return 'krc';
  return null;
}
/**
 * Timed LRC, as the editor changed a YRC or KRC read as one (`asLrc`), written back in that format. Each line is read
 * into exactly one LRC line, so a line that comes back as it was read is written as it was (its own length and
 * fields kept); one that was changed or added is written from its times: its words' starts, each word lasting to its
 * end, or to the next word's start, and the line to its last word's end, or as far as it ran before.
 */
export function backToWordFormat(lrc: string, original: string, asLrc: (text: string) => string): string {
  const format = wordFormat(original);
  if (!format) return lrc;
  const eol = original.includes('\r\n') ? '\r\n' : '\n',
    was = new Map<string, string[]>();
  for (const line of original.split(/\r?\n/)) {
    const read = asLrc(line);
    was.set(read, [...(was.get(read) ?? []), line]);
  }
  const { rows } = parseLrcRows(lrc);
  const ms = (t: string | null | undefined) => (t ? Math.round(lrcSeconds(t) * 1000) : NaN);
  // (where the lines are the ones read, one for one, a changed line still lasts as long as it did: its length can run
  // past its last word)
  const lines = original.split(/\r?\n/),
    oldEnd = (i: number) => {
      const m = rows.length === lines.length ? /^\[(\d+),(\d+)\]/.exec(lines[i]) : null;
      return m ? +m[1] + +m[2] : 0;
    };
  const startOf = (i: number) => (rows[i] && rows[i].raw === undefined ? ms(rows[i].times[0]) : NaN);
  return rows
    .map((row, i) => {
      const line = writeLrcRow(row),
        kept = was.get(line);
      if (kept?.length) return kept.length > 1 ? kept.shift()! : kept[0];
      if (row.raw !== undefined || !row.times.length) return line;
      const start = ms(row.times[0]);
      let next = NaN;
      for (let j = i + 1; j < rows.length && !(next > start); j++) next = startOf(j);
      const words = row.words.filter((w) => w.text);
      const starts = words.map((w, k) => (k === 0 && !w.at ? start : ms(w.at)));
      const ends = words.map((w, k) => {
        const end = ms(w.end) || starts[k + 1] || (next > starts[k] ? next : starts[k] + 1000);
        return Math.max(starts[k], end);
      });
      if (!words.length || starts.some((t) => !Number.isFinite(t))) return line;
      const lineEnd = Math.max(oldEnd(i), ...ends);
      const body = words
        .map((w, k) =>
          format === 'yrc'
            ? `(${starts[k]},${ends[k] - starts[k]},0)${w.text}`
            : `<${starts[k] - start},${ends[k] - starts[k]},0>${w.text}`,
        )
        .join('');
      return `[${start},${lineEnd - start}]${body}`;
    })
    .join(eol);
}
