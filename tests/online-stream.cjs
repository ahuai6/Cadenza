// The online stream (electron/online-stream.cjs) against a stand-in CDN, without the app: the file made at its length and
// filled in, the map beside it as the native reader reads it, a reader's wait served first, a server without ranges
// read in order, an expired address renewed, a withdrawn fetch leaving a failed map. Made-up bytes only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openStream, headerReady, headerLength, gaps, addRange, mapPath } = require('../electron/online-stream.cjs');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cadenza-online-stream-'));
const SIZE = 3 * 1024 * 1024 + 123;
const bytes = Buffer.alloc(SIZE);
for (let i = 0; i < SIZE; i++) bytes[i] = (i * 31 + (i >> 9)) & 0xff;

function cdn({ rate = 0, rangeless = false, expireFirst = false } = {}) {
  const log = [];
  let served = 0;
  async function fetch(url, init = {}) {
    const u = new URL(url);
    if (expireFirst && u.searchParams.get('lease') === '1' && served++ > 0) return new Response(null, { status: 403 });
    const m = /^bytes=(\d+)-(\d*)$/.exec(init.headers?.Range || '');
    let start = 0,
      end = SIZE;
    const headers = { 'content-length': '' };
    if (m && !rangeless) {
      start = Number(m[1]);
      end = m[2] ? Number(m[2]) + 1 : SIZE;
      headers['content-range'] = `bytes ${start}-${end - 1}/${SIZE}`;
    }
    log.push([start, end]);
    const body = bytes.subarray(start, end);
    headers['content-length'] = String(body.length);
    const status = headers['content-range'] ? 206 : 200;
    if (!rate) return new Response(body, { status, headers });
    return new Response(
      new ReadableStream({
        async pull(c) {
          if (!this.at) this.at = 0;
          if (init.signal?.aborted) return c.error(init.signal.reason);
          if (this.at >= body.length) return c.close();
          c.enqueue(body.subarray(this.at, this.at + 8192));
          this.at += 8192;
          await new Promise((r) => setTimeout(r, (8192 / rate) * 1000));
        },
      }),
      { status, headers },
    );
  }
  return { fetch, log };
}
const readMap = (file) => fs.readFileSync(mapPath(file), 'utf8');

async function main() {
  // ranges: merged, and what is missing
  assert.deepEqual(addRange(addRange([[0, 10]], 20, 30), 10, 20), [[0, 30]]);
  assert.deepEqual(
    gaps(
      [
        [0, 10],
        [20, 30],
      ],
      40,
    ),
    [
      [10, 20],
      [30, 40],
    ],
  );
  // how much of the start a file's tags take: a FLAC file's metadata blocks (a large picture among them)
  const flac = Buffer.alloc(200);
  flac.write('fLaC', 0, 'latin1');
  flac[4] = 0x00;
  flac.writeUIntBE(34, 5, 3);
  flac[4 + 4 + 34] = 0x86;
  flac.writeUIntBE(500000, 4 + 4 + 34 + 1, 3);
  assert.equal(headerLength(flac.subarray(0, 20)), 4 + 4 + 34 + 4);
  assert.equal(headerLength(flac), 4 + 4 + 34 + 4 + 500000 + 16 * 1024);

  // 1. a ranged server, slow: the opening first, a reader's wait far ahead served before the fill reaches it
  {
    const file = path.join(scratch, 'a.mp3');
    const { fetch, log } = cdn({ rate: 1.5 * 1024 * 1024 });
    const s = await openStream({ file, url: 'https://cdn/a.mp3', size: SIZE, fetch });
    assert.equal(s.total, SIZE);
    assert.equal(s.ranged, true);
    assert.equal(fs.statSync(file).size, SIZE, 'made at its full length');
    assert.match(readMap(file), /^CDR1 \d+ o /);
    await s.ready(64 * 1024);
    const want = 2.5 * 1024 * 1024;
    fs.writeFileSync(file + '.want-1', want + '\n');
    const t0 = Date.now();
    await new Promise((resolve, reject) => {
      const tick = setInterval(() => {
        const m = /^CDR1 \d+ \w (\d+) ([\d ]+) \1\n$/.exec(readMap(file));
        const r = m ? m[2].split(' ').map(Number) : [];
        for (let i = 0; i < r.length; i += 2)
          if (r[i] <= want && want < r[i + 1]) {
            clearInterval(tick);
            return resolve();
          }
        if (Date.now() - t0 > 4000) {
          clearInterval(tick);
          reject(new Error('the wait was not served'));
        }
      }, 20);
    });
    assert.ok(
      log.some(([start]) => start > 2 * 1024 * 1024),
      'a fetch from near the wait: ' + JSON.stringify(log),
    );
    fs.rmSync(file + '.want-1');
    await s.done;
    assert.ok(!fs.existsSync(mapPath(file)), 'the map goes once the file is whole');
    assert.ok(fs.readFileSync(file).equals(bytes), 'every byte in its place');
  }

  // 2. a server without ranges: read in order, whole
  {
    const file = path.join(scratch, 'b.mp3');
    const { fetch } = cdn({ rangeless: true });
    const s = await openStream({ file, url: 'https://cdn/b.mp3', fetch });
    assert.equal(s.ranged, false);
    await s.done;
    assert.ok(fs.readFileSync(file).equals(bytes));
  }

  // 3. the address expires on the way: renewed, the fetch goes on from where it was
  {
    const file = path.join(scratch, 'c.mp3');
    const { fetch, log } = cdn({ rate: 4 * 1024 * 1024, expireFirst: true });
    let renewed = 0;
    const s = await openStream({
      file,
      url: 'https://cdn/c.mp3?lease=1',
      size: SIZE,
      fetch,
      renew: async () => (renewed++, 'https://cdn/c.mp3?lease=2'),
    });
    // a jump forces a second request, which the expired address is refused
    await s.ready(128 * 1024);
    fs.writeFileSync(file + '.want-1', 3 * 1024 * 1024 + '\n');
    await s.done;
    assert.equal(renewed, 1);
    assert.ok(log.length >= 2);
    assert.ok(fs.readFileSync(file).equals(bytes));
  }

  // 4. withdrawn on the way: the map says failed, so a reader stops waiting
  {
    const file = path.join(scratch, 'd.mp3');
    const { fetch } = cdn({ rate: 256 * 1024 });
    const s = await openStream({ file, url: 'https://cdn/d.mp3', fetch });
    await s.ready(16 * 1024);
    s.abort();
    await assert.rejects(s.done);
    assert.match(readMap(file), /^CDR1 \d+ e /);
  }

  // 5. the tags' share of the start, waited for
  {
    const file = path.join(scratch, 'e.mp3');
    const { fetch } = cdn();
    const s = await openStream({ file, url: 'https://cdn/e.mp3', fetch });
    assert.ok((await headerReady(s)) >= 64 * 1024);
    await s.done;
  }
  console.log('online stream: ok');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
