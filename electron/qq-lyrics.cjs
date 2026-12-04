// QQ Music's lyrics as its own clients get them: musicu's PlayLyricInfo answers the word-timed QRC, the translation and
// the reading, each encrypted (QQ's own variant of triple DES, then zlib). The older web route (fcg_query_lyric_new)
// answers only line-timed lyrics, and often no translation, so it is kept as the fallback. The decryption follows the
// open-source one Folia's QQ module uses (sources/qq/core/qrcDecrypt.ts, AGPL-3.0, the same licence as Cadenza),
// written again for Node.
const zlib = require('node:zlib');

// prettier-ignore
const SBOX = [
  [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13],
  [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 15, 12, 0, 1, 10, 6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9],
  [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12],
  [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 10, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14],
  [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3],
  [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13],
  [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12],
  [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11],
];
const KEY = Buffer.from('!@#)(*$%123ZXC!@!@#)(NHL', 'latin1');
// the bit orders of the variant (initial and inverse permutation, the round's expansion and its output)
const IP0 = [
  57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3, 61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23,
  15, 7,
];
const IP1 = [
  56, 48, 40, 32, 24, 16, 8, 0, 58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4, 62, 54, 46, 38, 30, 22,
  14, 6,
];
const P = [
  15, 6, 19, 20, 28, 11, 27, 16, 0, 14, 22, 25, 4, 17, 30, 9, 1, 7, 23, 13, 31, 26, 2, 8, 18, 12, 29, 5, 21, 10, 3, 24,
];
const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const PERM_C = [
  56, 48, 40, 32, 24, 16, 8, 0, 57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35,
];
const PERM_D = [
  62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 60, 52, 44, 36, 28, 20, 12, 4, 27, 19, 11, 3,
];
// prettier-ignore
const COMPRESS = [13, 16, 10, 23, 0, 4, 2, 27, 14, 5, 20, 9, 22, 18, 11, 3, 25, 7, 15, 6, 26, 19, 12, 1, 40, 51, 30, 36, 46, 54, 29, 39, 50, 44, 32, 47, 43, 48, 38, 55, 33, 52, 45, 41, 49, 35, 28, 31];

/** bit `b` of the block (the variant reads each 32-bit half's bytes backwards), moved to bit `c` */
const bitnum = (a, b, c) => ((a[Math.floor(b / 32) * 4 + 3 - Math.floor((b % 32) / 8)] >> (7 - (b % 8))) & 1) << c;
const bitR = (a, b, c) => ((a >>> (31 - b)) & 1) << c;
const bitL = (a, b, c) => ((a << b) & 0x80000000) >>> c;
const sboxBit = (a) => (a & 32) | ((a & 31) >> 1) | ((a & 1) << 4);

function initial(block) {
  let s0 = 0,
    s1 = 0;
  for (let i = 0; i < 32; i++) {
    s0 |= bitnum(block, IP0[i], 31 - i);
    s1 |= bitnum(block, IP1[i], 31 - i);
  }
  return [s0 >>> 0, s1 >>> 0];
}
function inverse(s0, s1) {
  const out = Buffer.alloc(8);
  // (each output byte takes four bits of either half, from the high one down; bytes 3..0 then 7..4)
  const order = [4, 5, 6, 7, 0, 1, 2, 3];
  for (let k = 0; k < 8; k++) {
    let v = 0;
    for (let j = 0; j < 4; j++) {
      const b = k + 8 * j;
      v |= bitR(s1, b, 7 - 2 * j) | bitR(s0, b, 6 - 2 * j);
    }
    out[order[k]] = v;
  }
  return out;
}
function round(state, key) {
  const t1 =
    (bitL(state, 31, 0) |
      ((state & 0xf0000000) >>> 1) |
      bitL(state, 4, 5) |
      bitL(state, 3, 6) |
      ((state & 0x0f000000) >>> 3) |
      bitL(state, 8, 11) |
      bitL(state, 7, 12) |
      ((state & 0x00f00000) >>> 5) |
      bitL(state, 12, 17) |
      bitL(state, 11, 18) |
      ((state & 0x000f0000) >>> 7) |
      bitL(state, 16, 23)) >>>
    0;
  const t2 =
    (bitL(state, 15, 0) |
      ((state & 0x0000f000) << 15) |
      bitL(state, 20, 5) |
      bitL(state, 19, 6) |
      ((state & 0x00000f00) << 13) |
      bitL(state, 24, 11) |
      bitL(state, 23, 12) |
      ((state & 0x000000f0) << 11) |
      bitL(state, 28, 17) |
      bitL(state, 27, 18) |
      ((state & 0x0000000f) << 9) |
      bitL(state, 0, 23)) >>>
    0;
  const x = [
    (t1 >>> 24) & 0xff,
    (t1 >>> 16) & 0xff,
    (t1 >>> 8) & 0xff,
    (t2 >>> 24) & 0xff,
    (t2 >>> 16) & 0xff,
    (t2 >>> 8) & 0xff,
  ].map((v, i) => v ^ key[i]);
  const s =
    ((SBOX[0][sboxBit(x[0] >>> 2)] << 28) |
      (SBOX[1][sboxBit(((x[0] & 0x03) << 4) | (x[1] >>> 4))] << 24) |
      (SBOX[2][sboxBit(((x[1] & 0x0f) << 2) | (x[2] >>> 6))] << 20) |
      (SBOX[3][sboxBit(x[2] & 0x3f)] << 16) |
      (SBOX[4][sboxBit(x[3] >>> 2)] << 12) |
      (SBOX[5][sboxBit(((x[3] & 0x03) << 4) | (x[4] >>> 4))] << 8) |
      (SBOX[6][sboxBit(((x[4] & 0x0f) << 2) | (x[5] >>> 6))] << 4) |
      SBOX[7][sboxBit(x[5] & 0x3f)]) >>>
    0;
  let out = 0;
  for (let i = 0; i < 32; i++) out |= bitL(s, P[i], i);
  return out >>> 0;
}
function crypt(block, schedule) {
  let [s0, s1] = initial(block);
  for (let i = 0; i < 15; i++) {
    const prev = s1;
    s1 = (round(s1, schedule[i]) ^ s0) >>> 0;
    s0 = prev;
  }
  s0 = (round(s1, schedule[15]) ^ s0) >>> 0;
  return inverse(s0, s1);
}
/** a DES key's round keys; `decrypt` 0 lays them out for decryption (last round first) */
function keySchedule(key, mode) {
  const schedule = Array.from({ length: 16 }, () => [0, 0, 0, 0, 0, 0]);
  let c = 0,
    d = 0;
  for (let i = 0; i < 28; i++) {
    c |= bitnum(key, PERM_C[i], 31 - i);
    d |= bitnum(key, PERM_D[i], 31 - i);
  }
  c >>>= 0;
  d >>>= 0;
  for (let i = 0; i < 16; i++) {
    c = (((c << SHIFTS[i]) | (c >>> (28 - SHIFTS[i]))) & 0xfffffff0) >>> 0;
    d = (((d << SHIFTS[i]) | (d >>> (28 - SHIFTS[i]))) & 0xfffffff0) >>> 0;
    const at = mode === 0 ? 15 - i : i;
    for (let j = 0; j < 24; j++) schedule[at][Math.floor(j / 8)] |= bitR(c, COMPRESS[j], 7 - (j % 8));
    for (let j = 24; j < 48; j++) schedule[at][Math.floor(j / 8)] |= bitR(d, COMPRESS[j] - 27, 7 - (j % 8));
  }
  return schedule;
}
const DECRYPT = [
  keySchedule(KEY.subarray(16, 24), 0),
  keySchedule(KEY.subarray(8, 16), 1),
  keySchedule(KEY.subarray(0, 8), 0),
];
const ENCRYPT = [
  keySchedule(KEY.subarray(0, 8), 1),
  keySchedule(KEY.subarray(8, 16), 0),
  keySchedule(KEY.subarray(16, 24), 1),
];
function blocks(bytes, schedules) {
  const out = Buffer.alloc(bytes.length);
  for (let i = 0; i < bytes.length; i += 8) {
    const block = Buffer.alloc(8);
    bytes.copy(block, 0, i, Math.min(i + 8, bytes.length));
    let b = block;
    for (const s of schedules) b = crypt(b, s);
    b.copy(out, i, 0, Math.min(8, bytes.length - i));
  }
  return out;
}
/** QQ's encrypted lyric (hex) as text; '' when it is not one */
function qrcDecrypt(hex) {
  const clean = String(hex || '').trim();
  if (!clean || clean.length % 2 || !/^[0-9a-f]+$/i.test(clean)) return '';
  try {
    return zlib
      .inflateSync(blocks(Buffer.from(clean, 'hex'), DECRYPT), { maxOutputLength: 4_000_000 })
      .toString('utf8');
  } catch {
    return '';
  }
}
/** the other way, for the tests' stand-in QQ */
const qrcEncrypt = (text) => {
  const packed = zlib.deflateSync(Buffer.from(text, 'utf8'));
  const padded = Buffer.alloc(Math.ceil(packed.length / 8) * 8);
  packed.copy(padded);
  return blocks(padded, ENCRYPT).toString('hex').toUpperCase();
};

/** the lyric text of a decrypted QRC: its XML's LyricContent, or the text itself when it is plain */
function qrcContent(text) {
  const m = /LyricContent="([\s\S]*?)"\s*\/>/.exec(text);
  if (!m) return text;
  return m[1]
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}
const QRC_LINE = /^\[(\d+),(\d+)\](.*)$/;
/** whether a lyric text is word-timed QRC (`[start,length]word(start,length)…`) */
const isQrc = (text) => /^\[\d+,\d+\].*\(\d+,\d+\)/m.test(text);
/** QRC as NetEase-style YRC (`[start,length](start,length,0)word`), which the lyric reader knows */
function qrcToYrc(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const head = QRC_LINE.exec(raw.trim());
    if (!head) continue;
    const words = [];
    for (const m of head[3].matchAll(/((?:(?!\(\d+,\d+\)).)*)\((\d+),(\d+)\)/g))
      if (m[1]) words.push(`(${m[2]},${m[3]},0)${m[1]}`);
    if (words.length) out.push(`[${head[1]},${head[2]}]${words.join('')}`);
  }
  return out.join('\n');
}
const stamp = (ms) => {
  const m = Math.floor(ms / 60000);
  const s = (ms % 60000) / 1000;
  return `[${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}]`;
};
/** QRC as line-timed LRC (each line at its start, its words joined): for a reading that comes word-timed */
function qrcToLrc(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const head = QRC_LINE.exec(raw.trim());
    if (!head) continue;
    const line = head[3].replace(/\(\d+,\d+\)/g, '');
    if (line.trim()) out.push(stamp(Number(head[1])) + line);
  }
  return out.join('\n');
}
/** a lyric lane as LRC: decrypted, its XML unwrapped, word timing flattened */
function lane(hex) {
  const text = qrcContent(qrcDecrypt(hex));
  if (isQrc(text)) return qrcToLrc(text);
  return /^\s*\[\d{1,3}:\d{1,2}/m.test(text) ? text : '';
}

// the light client QQ's own apps send lyrics through (no account)
const LITE_COMM = {
  ct: 11,
  cv: '1003006',
  v: '1003006',
  tmeAppID: 'qqmusiclight',
  nettype: 'NETWORK_WIFI',
  udid: '0',
  uid: '0',
};
const b64 = (s) => Buffer.from(String(s || ''), 'utf8').toString('base64');

/**
 * A song's lyrics from PlayLyricInfo: `{ lrc, yrc, translation, transliteration }` ('' where QQ has none), or null when
 * it does not answer (the caller falls back to the web route). `song`: { songId (the numeric id), title, artist,
 * album, duration (seconds) }.
 */
async function playLyrics(send, musicu, song, signal) {
  const response = await send(
    `${musicu}/cgi-bin/musicu.fcg`,
    {
      method: 'POST',
      headers: { 'User-Agent': 'okhttp/3.14.9', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        comm: LITE_COMM,
        request: {
          module: 'music.musichallSong.PlayLyricInfo',
          method: 'GetPlayLyricInfo',
          param: {
            albumName: b64(song.album),
            crypt: 1,
            ct: 19,
            cv: 2111,
            interval: Math.floor(song.duration || 0),
            lrc_t: 0,
            qrc: 1,
            qrc_t: 0,
            roma: 1,
            roma_t: 0,
            singerName: b64(song.artist),
            songID: Number(song.songId),
            songName: b64(song.title),
            trans: 1,
            trans_t: 0,
            type: 0,
          },
        },
      }),
    },
    signal,
  );
  const json = await response.json().catch(() => null);
  const data = json?.request?.data;
  if (Number(json?.code) !== 0 || Number(json?.request?.code) !== 0 || !data) return null;
  const main = qrcContent(qrcDecrypt(data.lyric));
  if (!main) return null;
  const qrc = isQrc(main);
  if (!qrc && !/^\s*\[\d{1,3}:\d{1,2}/m.test(main)) return null;
  return {
    lrc: qrc ? qrcToLrc(main) : main,
    yrc: qrc ? qrcToYrc(main) : '',
    translation: lane(data.trans),
    transliteration: lane(data.roma),
  };
}

module.exports = { qrcDecrypt, qrcEncrypt, qrcContent, qrcToYrc, qrcToLrc, isQrc, playLyrics };
