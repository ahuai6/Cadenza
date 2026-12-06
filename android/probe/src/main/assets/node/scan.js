// Run by the probe's Node (NodeRunner.kt): node scan.js <out.json> <folder>...
// Walks the folders as plain files, as electron/library.cjs does on Windows, and reads the head of each song file, as
// reading its tags would. What it measures: whether shared storage can be read this way at all, how long a walk and
// the reads take, and what Node costs in memory. Also notes the Node features the desktop's main process relies on.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const [out, ...roots] = process.argv.slice(2);
const AUDIO = new Set([
  '.flac',
  '.mp3',
  '.m4a',
  '.mp4',
  '.aac',
  '.ogg',
  '.opus',
  '.wav',
  '.ape',
  '.wv',
  '.aiff',
  '.alac',
]);
// (the head of a file a tag reader looks at: ID3v2, FLAC's metadata blocks and MP4's moov at the start are mostly in it)
const HEAD = 256 * 1024;
const READ_MOST = 2000;

const t0 = process.hrtime.bigint();
const ms = (from) => Number(process.hrtime.bigint() - from) / 1e6;
const result = {
  node: process.versions.node,
  v8: process.versions.v8,
  arch: process.arch,
  platform: process.platform,
  features: {
    fetch: typeof fetch === 'function',
    sha256: crypto.createHash('sha256').update('cadenza').digest('hex').slice(0, 8),
    zlib: zlib.gunzipSync(zlib.gzipSync('cadenza')).toString() === 'cadenza',
    workerThreads: (() => {
      try {
        return typeof require('node:worker_threads').Worker === 'function';
      } catch {
        return false;
      }
    })(),
  },
  roots: [],
  memoryStart: process.memoryUsage(),
};

const songs = [];
for (const root of roots) {
  const r = { root, readable: false, dirs: 0, files: 0, songs: 0, bytes: 0, errors: [], walkMs: 0 };
  const tw = process.hrtime.bigint();
  try {
    fs.accessSync(root, fs.constants.R_OK);
    r.readable = true;
  } catch (e) {
    r.errors.push(String(e.code || e.message));
  }
  const stack = r.readable ? [root] : [];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      if (r.errors.length < 10) r.errors.push(dir + ': ' + (e.code || e.message));
      continue;
    }
    r.dirs++;
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith('.')) stack.push(p);
      } else if (e.isFile()) {
        r.files++;
        if (AUDIO.has(path.extname(e.name).toLowerCase())) {
          r.songs++;
          songs.push(p);
        }
      }
    }
  }
  r.walkMs = ms(tw);
  result.roots.push(r);
}

// the heads, as a tag reader would read them
const tr = process.hrtime.bigint();
const buf = Buffer.alloc(HEAD);
let read = 0,
  bytes = 0,
  failed = 0,
  firstError = null;
for (const p of songs.slice(0, READ_MOST)) {
  try {
    const fd = fs.openSync(p, 'r');
    try {
      bytes += fs.readSync(fd, buf, 0, HEAD, 0);
    } finally {
      fs.closeSync(fd);
    }
    read++;
  } catch (e) {
    failed++;
    firstError ??= p + ': ' + (e.code || e.message);
  }
}
result.heads = { read, failed, firstError, bytes, ms: ms(tr), perSongMs: read ? ms(tr) / read : null };
result.sample = songs.slice(0, 5);
result.memoryEnd = process.memoryUsage();
result.totalMs = ms(t0);
fs.writeFileSync(out, JSON.stringify(result, null, 2));
console.log('scan done', JSON.stringify({ songs: songs.length, totalMs: result.totalMs }));
