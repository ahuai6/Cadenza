// An LRC file as rows the lyric editor can show and change one at a time — its line times, its words and their own
// times — and write back exactly as it was everywhere it was not changed. A line that is not a timed lyric (a tag such
// as [ar:…], a blank line, anything else) is kept as it is and shown as such.

/** A time as LRC writes it: minutes, seconds, and an optional fraction (`01:02.50`, `1:02`, `01:02:50`). */
const TIME = /^\d+:\d{1,2}(?:[.:]\d+)?$/;
const LEAD = /^((?:\[\d+:\d{1,2}(?:[.:]\d+)?\])+)/;

export interface LrcWord {
  /** the word's own time (an inline <mm:ss.xx> anchor before it), or null for text with none */
  at: string | null;
  text: string;
}
export interface LrcRow {
  /** the line's times, as written ([mm:ss.xx] — a line may carry several) */
  times: string[];
  words: LrcWord[];
  /** a line that is not a timed lyric, kept verbatim */
  raw?: string;
  /** a line with the same time as the lyric line before it: a translation or a reading of that line */
  sub?: boolean;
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
    // (split on the word anchors: text, time, text, time, text…)
    const parts = line.slice(m[1].length).split(/<(\d+:\d{1,2}(?:[.:]\d+)?)>/),
      words: LrcWord[] = [];
    if (parts[0] !== '' || parts.length === 1) words.push({ at: null, text: parts[0] });
    for (let i = 1; i < parts.length; i += 2) words.push({ at: parts[i], text: parts[i + 1] });
    const sub = last !== null && times.join() === last;
    last = times.join();
    return { times, words, sub };
  });
  return { rows, eol };
}

export function writeLrcRow(row: LrcRow): string {
  if (row.raw !== undefined) return row.raw;
  return (
    row.times.map((t) => '[' + t + ']').join('') +
    row.words.map((w) => (w.at ? '<' + w.at + '>' : '') + w.text).join('')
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
    const w = row.words[e.word];
    if (!w || !isLrcTime(e.at)) return text;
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

/** Lay an LRC translation or reading (a separate LRC of the same song, as an online lookup gives it) into a lyric LRC:
 *  each of its lines goes right after the lyric line it belongs to, written with that line's own time stamps — a line
 *  with the same time as the one before it is that line's translation or reading (parse.ts). A line belongs to the
 *  lyric line with the same time, or the nearest within a twentieth of a second; a line with none is left out, and a
 *  lyric line takes at most one. The lyric's own text is written back as it was. */
export function withLrcLines(main: string, extra: string): { text: string; added: number } {
  const { rows, eol } = parseLrcRows(main);
  const lines = parseLrcRows(extra)
    .rows.filter((row) => row.raw === undefined && !row.sub && lrcRowText(row).trim())
    .map((row) => ({ at: lrcSeconds(row.times[0]), text: lrcRowText(row) }))
    .filter((line) => Number.isFinite(line.at));
  const taken = new Set<number>();
  const out: string[] = [];
  let added = 0;
  rows.forEach((row, i) => {
    out.push(writeLrcRow(row));
    if (row.raw !== undefined) return;
    // (after this line's own translations and readings, if it has some: placed once, at the last of them)
    if (rows[i + 1]?.sub) return;
    let k = i;
    while (k > 0 && rows[k].sub) k--;
    const lead = rows[k],
      at = lrcSeconds(lead.times[0]);
    let best = -1;
    for (let j = 0; j < lines.length; j++) {
      if (taken.has(j)) continue;
      const d = Math.abs(lines[j].at - at);
      if (d <= 0.05 && (best < 0 || d < Math.abs(lines[best].at - at))) best = j;
    }
    if (best < 0) return;
    taken.add(best);
    added++;
    out.push(lead.times.map((t) => '[' + t + ']').join('') + lines[best].text);
  });
  return { text: out.join(eol), added };
}
