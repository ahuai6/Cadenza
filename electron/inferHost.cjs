// The main process's side of the native inference (infer.cjs): where the models are (shipped with the app; where they are
// missing or broken, downloaded into the profile by themselves, each checked against its SHA-256 before it is kept), the
// utility process that runs them (started on the first request, let go after two idle minutes), and the page's requests
// passed to it one at a time. The page never sees a path.
//
// (4.0.0 phase 7: the listener no longer chooses how the rhythm is read — the native networks on the best device, falling
// back to the CPU and, without the models, to the page's WebGPU kernels; and no longer asked to download the models: the
// installer and the portable build carry them, `npm run fetch:models` puts them in a development checkout.)
const { app, utilityProcess } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const https = require('node:https');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

/** The models, each pinned to a revision of its repository and checked against its hash (shared with the packaging). */
const { models: MODELS } = require('./native-models.json');
const IDLE_MS = 120_000;
/** after the app starts, how long missing models wait before they are fetched (ms): the library and the first song first */
const FETCH_DELAY_MS = 20_000;
/** the profile's folder: models downloaded there (missing or broken shipped ones), and what is derived from them */
const profileDir = () => process.env.CADENZA_NATIVE_MODELS || path.join(app.getPath('userData'), 'models', 'native');
/** the copy shipped with the app (resources/models/native), or a development checkout's models/native */
const shippedDir = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'models', 'native')
    : path.join(__dirname, '..', 'models', 'native');
/** where a model is looked for, first found first: the profile's (downloaded, checked, so a repair is what runs), then the
 *  shipped one; a test run that names a folder looks only there */
const dirs = () => (process.env.CADENZA_NATIVE_MODELS ? [profileDir()] : [profileDir(), shippedDir()]);
/** a model's file where it is whole (of its size; its hash is checked when it is downloaded), or null */
function modelFile(m) {
  for (const d of dirs()) {
    const file = path.join(d, m.name + '.onnx');
    try {
      if (fs.statSync(file).size === m.size) return file;
    } catch {
      /* not here */
    }
  }
  return null;
}
const presentModel = (m) => !!modelFile(m);
const present = () => MODELS.every(presentModel);
/** Can the native runtime load here at all (its binding for this platform). */
function runtime() {
  try {
    const root = path.dirname(require.resolve('onnxruntime-node/package.json'));
    return fs.existsSync(path.join(root, 'bin', 'napi-v6', process.platform, process.arch, 'onnxruntime_binding.node'));
  } catch {
    return false;
  }
}

async function get(url, signal, hops = 0) {
  const res = await new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': 'Cadenza' }, signal }, resolve);
    req.setTimeout(30_000, () => req.destroy(new Error('model download stalled')));
    req.on('error', reject);
  });
  if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 8) {
    res.resume();
    return get(new URL(res.headers.location, url).href, signal, hops + 1);
  }
  return res;
}
async function download(m, progress, signal) {
  const to = path.join(profileDir(), m.name + '.onnx');
  const part = to + '.part';
  await fs.promises.mkdir(profileDir(), { recursive: true });
  try {
    const res = await get(m.url, signal);
    if (res.statusCode !== 200) {
      res.resume();
      throw new Error(`download failed (${res.statusCode})`);
    }
    const h = crypto.createHash('sha256');
    let got = 0;
    const check = new Transform({
      transform(bytes, _encoding, done) {
        got += bytes.length;
        if (got > m.size) return done(new Error('model exceeds the expected size'));
        h.update(bytes);
        progress(got / m.size);
        done(null, bytes);
      },
    });
    await pipeline(res, check, fs.createWriteStream(part), { signal });
    if (got !== m.size || h.digest('hex') !== m.sha256) throw new Error('download corrupted (hash mismatch)');
    signal.throwIfAborted();
    await fs.promises.rename(part, to);
  } finally {
    await fs.promises.rm(part, { force: true }).catch(() => {});
  }
}

/**
 * @param {{ fetch?: boolean }} [options] fetch: download missing models by themselves, a while after the start (not in a
 *   test's own profile)
 */
function start(ipcMain, getWin, { fetch = false } = {}) {
  let proc = null,
    ready = null,
    ep = null,
    idle = null,
    next = 1,
    downloading = null,
    downloadAbort = null,
    /** why the last download failed (shown with a retry in the background activity), or null */
    fetchFailed = null;
  const pending = new Map();
  const errors = { beat: null, separate: null };
  const send = (ch, d) => {
    const w = getWin();
    if (w && !w.isDestroyed()) w.webContents.send(ch, d);
  };
  const drop = (why) => {
    for (const p of pending.values()) p.rej(new Error(why));
    pending.clear();
    proc = null;
    ready = null;
  };
  function call(op, args) {
    if (!proc) {
      proc = utilityProcess.fork(path.join(__dirname, 'infer.cjs'), [], { serviceName: 'Cadenza inference' });
      proc.on('message', (m) => {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        m.error != null ? p.rej(new Error(m.error)) : p.res(m.result);
      });
      const instance = proc;
      instance.on('exit', () => {
        if (proc === instance) drop('the inference process ended');
      });
    }
    const id = next++;
    return new Promise((res, rej) => {
      pending.set(id, { res, rej });
      proc.postMessage({ id, op, args });
    });
  }
  const arm = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (!pending.size && proc) {
        proc.kill();
        drop('idle');
      }
    }, IDLE_MS);
  };
  async function run(op, args) {
    clearTimeout(idle);
    try {
      ready ??= call('init', {
        models: Object.fromEntries(MODELS.map((m) => [m.name, modelFile(m)])),
        cache: path.join(profileDir(), 'cache'),
      }).then((r) => {
        ep = r.ep;
        return r;
      });
      await ready;
      const result = await call(op, args);
      errors[op] = null;
      return result;
    } catch (e) {
      ready = null;
      errors[op] = String(e.message || e).slice(0, 240);
      throw e;
    } finally {
      arm();
    }
  }
  ipcMain.handle('infer:status', () => {
    const [beats, stems] = MODELS.map(presentModel);
    return {
      runtime: runtime(),
      models: beats && stems,
      beats,
      stems,
      ep,
      errors: { ...errors },
      downloading: !!downloading,
      failed: fetchFailed,
      size: MODELS.reduce((a, m) => a + m.size, 0),
    };
  });
  /** Download the missing models (and, repairing, the ones that failed to run) into the profile. */
  async function fetchModels(repair) {
    const replace = repair === true ? { ...errors } : {};
    if (present() && !replace.beat && !replace.separate) return { ok: true };
    if (!downloading) downloadAbort = new AbortController();
    downloading ??= (async () => {
      const { signal } = downloadAbort;
      const total = MODELS.reduce((a, m) => a + m.size, 0);
      let done = 0;
      for (const m of MODELS) {
        const op = m.name === 'beat_this' ? 'beat' : 'separate';
        if (!replace[op] && presentModel(m)) {
          done += m.size;
          continue;
        }
        await download(m, (k) => send('infer:progress', (done + k * m.size) / total), signal);
        errors[op] = null;
        done += m.size;
      }
    })().finally(() => {
      downloading = null;
      downloadAbort = null;
    });
    try {
      await downloading;
      fetchFailed = null;
      send('infer:progress', null);
      return { ok: true };
    } catch (e) {
      fetchFailed = String(e.message || e).slice(0, 240);
      send('infer:progress', null);
      return { ok: false, why: fetchFailed };
    }
  }
  ipcMain.handle('infer:download', (_event, repair) => fetchModels(repair === true));
  ipcMain.handle('infer:cancel-download', () => downloadAbort?.abort());
  // (models missing — a development checkout without them, a shipped copy removed — come by themselves, once the app has
  // started; a failure waits in the background activity for a retry)
  if (fetch && runtime() && !present()) setTimeout(() => void fetchModels(false), FETCH_DELAY_MS).unref?.();
  ipcMain.handle('infer:run', (_e, op, args) => {
    if (op !== 'beat' && op !== 'separate') throw new Error('unknown op');
    if (!presentModel(MODELS[op === 'beat' ? 0 : 1])) throw new Error('model missing');
    return run(op, args);
  });
}
module.exports = { start, MODELS };
