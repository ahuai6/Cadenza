// Puts the neural engine's weights in models/ (gitignored): each file is kept when its SHA-256 matches
// src/rhythm/neural/models.json, else fetched from the mirrors there in order (first match wins). Then the native
// networks (electron/native-models.json) in models/native, the same way from their pinned revisions. Run before
// packaging (electron-builder ships models/ as resources/models) and before the neural render test.
//   node scripts/models.mjs [dir]
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const M = JSON.parse(readFileSync(join(ROOT, 'src/rhythm/neural/models.json'), 'utf8'));
const dir = resolve(process.argv[2] || join(ROOT, 'models'));
mkdirSync(dir, { recursive: true });
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
let failed = 0;
for (const [name, m] of Object.entries(M.models)) {
  const p = join(dir, m.file);
  if (existsSync(p) && sha(readFileSync(p)) === m.sha256) {
    console.log(`${name}: ${m.file} present`);
    continue;
  }
  let ok = false;
  for (const mirror of M.mirrors) {
    const url = mirror.replace('{file}', m.file);
    try {
      const res = await fetch(url);
      if (!res.ok) {
        console.log(`${name}: ${url} ${res.status}`);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer()),
        h = sha(buf);
      if (buf.length !== m.bytes || h !== m.sha256) {
        console.log(`${name}: ${url} is not the file (${buf.length} bytes, ${h.slice(0, 12)}…)`);
        continue;
      }
      writeFileSync(p + '.part', buf);
      renameSync(p + '.part', p);
      console.log(`${name}: ${m.file} from ${url}`);
      ok = true;
      break;
    } catch (e) {
      console.log(`${name}: ${url} ${e.message}`);
    }
  }
  if (!ok) {
    console.error(`${name}: no mirror had ${m.file}`);
    failed++;
  }
}

// the native networks: large (190 and 166 MB), so streamed to disk and hashed on the way
const NATIVE = JSON.parse(readFileSync(join(ROOT, 'electron/native-models.json'), 'utf8')).models;
const nativeDir = join(dir, 'native');
mkdirSync(nativeDir, { recursive: true });
const fileSha = (p) =>
  new Promise((ok, no) => {
    const h = createHash('sha256');
    createReadStream(p)
      .on('data', (b) => h.update(b))
      .on('end', () => ok(h.digest('hex')))
      .on('error', no);
  });
for (const m of NATIVE) {
  const p = join(nativeDir, m.name + '.onnx');
  if (existsSync(p) && (await fileSha(p)) === m.sha256) {
    console.log(`${m.name}: ${m.name}.onnx present`);
    continue;
  }
  try {
    const res = await fetch(m.url);
    if (!res.ok) throw new Error(`${res.status}`);
    const h = createHash('sha256');
    let got = 0;
    await pipeline(
      Readable.fromWeb(res.body),
      new Transform({
        transform(b, _e, done) {
          got += b.length;
          h.update(b);
          done(null, b);
        },
      }),
      createWriteStream(p + '.part'),
    );
    if (got !== m.size || h.digest('hex') !== m.sha256) throw new Error(`not the file (${got} bytes)`);
    renameSync(p + '.part', p);
    console.log(`${m.name}: ${m.name}.onnx from ${m.url}`);
  } catch (e) {
    rmSync(p + '.part', { force: true });
    console.error(`${m.name}: ${m.url} ${e.message}`);
    failed++;
  }
}
process.exit(failed ? 1 : 0);
