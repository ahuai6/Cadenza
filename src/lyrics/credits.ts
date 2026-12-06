// The credits a platform's lyrics open with — "作词：…", "作曲：…", "编曲：…", "Composer: …", the song's own title
// and singer, "未经许可，不得翻唱…" — taken off before the lyrics play: they are not sung, and they took the opening of
// the lyric list and of the effect lyrics (4.0.0, the listener). Only the run of them at the very top goes; the first
// line that is not one ends it, so nothing sung is ever touched. Read line by line on the lyrics as text, whatever the
// cut (LRC, word-timed LRC, YRC, KRC): each line's words read without its stamps.

/** what a credit line's label is (before its colon): a part of making the song, in Chinese, Japanese or English */
const CREDIT_LABEL =
  /^(?:作?词|作?詞|作?曲|词曲|詞曲|编曲|編曲|编配|編配|作編曲|编|編|制作人?|製作人?|出品人?|监制|監製|统筹|統籌|策划|策劃|企划|企劃|混音|混音师|混音師|缩混|縮混|母带|母帶|录音|錄音|录音师|錄音師|和声|和聲|合声|合聲|配唱|人声|人聲|吉他|贝斯|貝斯|鼓|键盘|鍵盤|钢琴|鋼琴|弦乐|弦樂|演奏|原唱|演唱|歌手|发行|發行|版权|版權|op|sp|isrc|lyrics?(?: by)?|lyricist|written by|words?(?: by)?|music(?: by)?|compose[rd]?(?: by)?|arrange[rd]?(?: by)?|produce[rd]?(?: by)?|producers?|mix(?:ed|ing)?(?: by| engineer)?|master(?:ed|ing)?(?: by| engineer)?|record(?:ed|ing)?(?: by| engineer)?|engineers?|vocals?(?: producer| by)?|backing vocals?|chorus|guitars?|bass|drums?|piano|keyboards?|strings|beats?(?: by| maker)?|beatmaker|instrumental(?: by)?|prod(?:\.|uced)?(?: by)?|samples?|cover art|art(?:work)? by|translat(?:ion|ed)(?: by)?|翻译|翻譯|伴奏|采样|採樣)\s*(?:[/&、,，]\s*[^:：]{1,8})?$/i;
/** a label and its colon: "作词 : x", "Composer：x" */
const LABELLED = /^\s*([^:：]{1,24}?)\s*[:：]\s*\S/;
/** the usual notices: against using the song unlicensed, and of who holds the rights to it or to its translation */
const NOTICE =
  /未经.{0,12}许可|未經.{0,12}許可|不得.{0,6}(?:翻唱|翻录|翻錄|使用)|享有.{0,16}(?:著作权|著作權|版权|版權)|版权所有|版權所有|all rights reserved/i;
/** a line of a translation or reading that stands for no words: "//", "/", "-" (a source's placeholder) */
const PLACEHOLDER = /^[\s/\\|·・\-–—_.。]*$/;
/** a line's stamps and timing marks: [00:01.20], <00:01.20>, [1200,300], (1200,300,0), <0,300,0> */
const STAMPS = /\[[^\]]*\]|<[^>]*>|\(\d+,\d+(?:,\d+)?\)/g;
/** a line of a cut's own data, not of words: [ti:…], [ar:…], [offset:…] */
const DATA = /^\s*\[[a-z#]+:[^\]]*\]\s*$/i;

const wordsOf = (line: string) => line.replace(STAMPS, '').trim();
/** YRC's JSON lines carry the credits in pieces: their words joined */
function jsonWords(line: string): string | null {
  try {
    const j = JSON.parse(line.trim()) as { c?: { tx?: string }[] };
    return Array.isArray(j.c) ? j.c.map((x) => x.tx ?? '').join('') : null;
  } catch {
    return null;
  }
}
const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/** Whether a line's words are a credit (see the file's head); `title` and `artist`: the song's, for its
 *  title-and-singer line. */
export function isCredit(words: string, title?: string, artist?: string): boolean {
  const w = words.trim();
  if (!w) return false;
  const m = LABELLED.exec(w);
  if (m && CREDIT_LABEL.test(m[1].trim())) return true;
  if (NOTICE.test(w)) return true;
  // ("歌名 - 歌手": the song's title, a dash, its singer; "歌名歌手", the two run together, or the title alone —
  // 4.0.0: a source's "れびてーしょんキタニタツヤ" stopped the cut at once, the listener)
  const t = title && norm(title),
    a = artist ? norm(artist) : '',
    n = norm(w);
  if (t && / [-–—] /.test(w) && norm(w.split(/ [-–—] /)[0]) === t) return true;
  if (t && (n === t || (a && (n === t + a || n === a + t)))) return true;
  return false;
}

/** The lyrics with the credits at their top taken off (none there: as they are). */
export function dropCredits(text: string, title?: string, artist?: string): string {
  if (!text) return text;
  const rows = text.split(/\r?\n/);
  const a = artist ? norm(artist) : '';
  /** the words of the next line after `i` that has some (not a pause, data or a placeholder) */
  const nextWords = (i: number) => {
    for (let k = i + 1; k < rows.length; k++) {
      const w = DATA.test(rows[k]) || rows[k].trim().startsWith('{') ? '' : wordsOf(rows[k]);
      if (w && !PLACEHOLDER.test(w)) return w;
    }
    return '';
  };
  let cut = -1,
    worded = false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row.trim()) continue;
    if (row.trim().startsWith('{')) {
      // (YRC's JSON lines are its credits as it gives them, whatever their words; any other such line is data)
      if (jsonWords(row) !== null) cut = i;
      continue;
    }
    if (DATA.test(row)) continue;
    const words = wordsOf(row);
    // (a stamp with no words: a pause, not the end of the credits)
    if (!words) continue;
    // (a placeholder of a translation for a credit, "//": no words, as a pause is)
    if (PLACEHOLDER.test(words)) continue;
    const first = !worded;
    worded = true;
    // (the very first line naming the singer, with credits right after it: the title line, the title perhaps
    // written otherwise than the library has it — "れびてーしょん" for "LEVITATION")
    const titleLine = first && a.length > 1 && norm(words).includes(a) && isCredit(nextWords(i), title, artist);
    if (!titleLine && !isCredit(words, title, artist)) break;
    cut = i;
  }
  if (cut < 0) return text;
  // (above the cut only a cut's own data stays — [ti:…], [offset:…] — and the stamps with no words)
  const kept = rows.filter((row, i) => i > cut || DATA.test(row) || (!row.trim().startsWith('{') && !wordsOf(row)));
  // (nothing sung left — a song that is all credits, or a rule read wrong: the lyrics as they were)
  const sung = (row: string) => !DATA.test(row) && !row.trim().startsWith('{') && !!wordsOf(row);
  return kept.some(sung) ? kept.join('\n') : text;
}

/** a line's first time stamp, in seconds ("[01:02.30]…", YRC and KRC's "[62300,800]…"; null without one) */
function stampOf(row: string): number | null {
  const m = /^\s*\[(\d+):(\d+(?:\.\d+)?)\]/.exec(row);
  if (m) return +m[1] * 60 + +m[2];
  const w = /^\s*\[(\d+),\d+\]/.exec(row);
  return w ? +w[1] / 1000 : null;
}
/** A translation or reading kept beside lyrics whose credits were taken off (`lyrics`: the original as it was,
 *  `kept`: as it plays): its lines before the first line still sung go too — they were the credits' translations
 *  ("LEVITATION -", "//", a notice of the translation's rights), whatever their words. Lines with no stamp, and
 *  companions of lyrics that lost nothing, stay. */
export function dropCompanionCredits(companion: string, lyrics: string, kept: string): string {
  if (!companion || kept === lyrics) return companion;
  const first = kept
    .split(/\r?\n/)
    .filter((row) => !DATA.test(row) && !!wordsOf(row))
    .map(stampOf)
    .find((t) => t !== null);
  if (first == null) return companion;
  return companion
    .split(/\r?\n/)
    .filter((row) => {
      const t = stampOf(row);
      return t === null || t >= first - 0.005;
    })
    .join('\n');
}
