// The native inference process (an Electron utility process): the rhythm engine's two networks, Beat This! and
// HTDemucs, run by ONNX Runtime on the machine's own GPU — DirectML on Windows, CoreML on macOS, the CPU elsewhere —
// in place of the page's WebGPU kernels. It runs the networks only; what goes in and what is read from their answers
// (the mel spectrogram, the windows and segments, the beats, the drum hits, the voice) stay the page's (src/rhythm/neural).
// One request at a time, from the main process (inferHost.cjs): 'beat' (one 1500-frame mel window → beat and downbeat
// logits) and 'separate' (one HTDemucs segment, 44.1 kHz stereo → the drum and vocal stems). A session is made on first
// use; the first time on a machine its optimised graph is written to the profile's cache, so later it opens in a moment.
// The models: Beat This! final0 (MIT, CPJKU; ONNX export musetric/beat-this-onnx), HTDemucs (MIT, Meta; ONNX export
// StemSplitio/htdemucs-onnx). Part of Cadenza, AGPL-3.0-only (LICENSE, NOTICE.md).
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { withOutputs } = require('./onnx-outputs.cjs');
const istft = require('./htdemucs-istft.cjs');

let ort = null,
  /** each network's file (where the host found it: shipped with the app, or downloaded into the profile) */
  files = {},
  /** where what is derived from them is written: the optimised graphs, the notes on what a device cannot run */
  cacheDir = '',
  eps = [],
  epName = 'cpu';
const sessions = new Map();
// HTDemucs on DirectML runs as a graph of its own, 'htdemucs-split': the network cut before its closing inverse STFT
// (a pair of ConvTransposes over the whole segment that the provider runs out of memory on, 8007000E on an 8 GB laptop
// RTX 3070 Ti), which is done here instead (htdemucs-istft.cjs), and with the provider's graph fusion off: fused, its
// time branch comes out wrong (off by thousands, silently) on that machine. About 0.2 s a 7.8 s segment there, against
// 2–5 s on the CPU. The first segment a device separates is checked against the CPU once (a '.checked' note in the
// cache); a device that answers otherwise, or cannot run it at all, leaves the stems to the CPU.
const SPLIT = { spec: '/Pad_2_output_0', time: '/Add_4_output_0' };
/** how far the GPU's stems may be from the CPU's, against the loudest sample (about 1e-4 where both are right) */
const CHECK_TOLERANCE = 1e-3;
// A network the GPU provider cannot run here goes to the CPU, with few threads so the machine stays free for playback
// and the picture. Noted in the cache (named for the runtime's version, so a new runtime tries
// the GPU again), so a later process goes to the CPU at once.
const onCpu = new Set();
/** threads for a network moved to the CPU: a background job, never most of the machine */
const CPU_THREADS = Math.max(2, Math.min(4, Math.floor(os.cpus().length / 4)));
const note = (graph, kind) => path.join(cacheDir, `${graph}-${epName}-${ort.env.versions?.common || 'ort'}.${kind}`);
/** The graph a network runs as on the GPU provider: its own, or one derived from it. */
const graphOf = (name) => (name === 'htdemucs' && epName === 'dml' ? 'htdemucs-split' : name);
const unusable = (name) => note(graphOf(name), 'unusable');
/** The execution providers to try, best first (the CPU always last). */
function providers() {
  return process.platform === 'win32' ? ['dml', 'cpu'] : process.platform === 'darwin' ? ['coreml', 'cpu'] : ['cpu'];
}
/** The cut HTDemucs, written to the cache from the whole one (again whenever that one is newer). */
function splitFile() {
  const from = files.htdemucs,
    to = path.join(cacheDir, 'htdemucs-split.onnx');
  if (fs.existsSync(to) && fs.statSync(to).mtimeMs >= fs.statSync(from).mtimeMs) return to;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to + '.part', withOutputs(fs.readFileSync(from), [SPLIT.spec, SPLIT.time]));
  fs.renameSync(to + '.part', to);
  return to;
}
/** A session of the network `name`: on the GPU provider, or on the CPU (asked for, the chosen device, or where the GPU
 *  cannot run it). */
async function session(name, { cpu: onlyCpu = false } = {}) {
  const key = onlyCpu ? name + ':cpu' : name;
  if (sessions.has(key)) return sessions.get(key);
  if (!files[name] || !fs.existsSync(files[name])) throw new Error(`model missing: ${name}`);
  if (!onlyCpu && epName !== 'cpu' && fs.existsSync(unusable(name))) onCpu.add(name);
  const cpu = onlyCpu || epName === 'cpu' || onCpu.has(name),
    provider = cpu ? 'cpu' : epName,
    graph = cpu ? name : graphOf(name),
    file = graph === 'htdemucs-split' ? splitFile() : files[name];
  // (the graph optimised once per machine, provider and runtime: opening the raw HTDemucs graph takes half a minute;
  // the optimised cut graph is also the one without the parts nothing reads)
  const cache = path.join(cacheDir, `${graph}-${provider}-${ort.env.versions?.common || 'ort'}.onnx`);
  const base = {
    executionProviders: cpu ? ['cpu'] : eps,
    logSeverityLevel: 3,
    ...(provider === 'dml' ? { enableMemPattern: false, executionMode: 'sequential' } : {}),
    ...(graph === 'htdemucs-split' ? { extra: { ep: { dml: { disable_graph_fusion: '1' } } } } : {}),
    ...(onlyCpu || onCpu.has(name) ? { intraOpNumThreads: CPU_THREADS } : {}),
  };
  let s;
  if (fs.existsSync(cache)) {
    try {
      s = await ort.InferenceSession.create(cache, { ...base, graphOptimizationLevel: 'disabled' });
    } catch (e) {
      fs.rmSync(cache, { force: true });
    }
  }
  if (!s) {
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    s = await ort.InferenceSession.create(file, {
      ...base,
      graphOptimizationLevel: 'all',
      optimizedModelFilePath: cache,
    });
  }
  sessions.set(key, s);
  return s;
}
async function init({ models, cache }) {
  files = models;
  cacheDir = cache;
  ort ??= require('onnxruntime-node');
  for (const list of [providers(), ['cpu']]) {
    // (a provider that cannot start here — no DirectML device, an old driver — leaves the CPU)
    try {
      eps = list;
      epName = list[0];
      for (const s of sessions.values()) await s.release();
      sessions.clear();
      await session('beat_this');
      return { ep: epName };
    } catch (e) {
      if (list.length === 1) throw e;
    }
  }
}
async function beat({ spect }) {
  const s = await session('beat_this'),
    o = await s.run({ spect: new ort.Tensor('float32', spect, [1, 1500, 128]) });
  return { beat: o.beat.data, downbeat: o.downbeat.data };
}
/** One segment (SEGMENT samples a channel) → the drum and vocal stems, each [left, right]. */
const SEGMENT = 343980,
  N = SEGMENT;
/** the sources handed back, of the network's four (drums, bass, other, vocals) */
const DRUMS_VOCALS = [0, 3];
/** The stems of one segment by a session: the whole network's, or the cut one's, finished here. */
async function stemsBy(s, mix) {
  const result = await s.run({ mix: new ort.Tensor('float32', mix, [1, 2, N]) });
  if (result.stems) {
    const out = result.stems.data; // [1, 4, 2, N]
    return DRUMS_VOCALS.map((k) => ({
      left: out.slice(k * 2 * N, (k * 2 + 1) * N),
      right: out.slice((k * 2 + 1) * N, (k * 2 + 2) * N),
    }));
  }
  const spec = result[SPLIT.spec],
    time = result[SPLIT.time];
  return istft.stems(spec.data, spec.dims, time.data, time.dims, DRUMS_VOCALS);
}
/** The largest difference between two sets of stems, and the loudest sample of the second. */
function apart(a, b) {
  let d = 0,
    peak = 0;
  for (let k = 0; k < a.length; k++)
    for (const side of ['left', 'right'])
      for (let i = 0; i < N; i++) {
        d = Math.max(d, Math.abs(a[k][side][i] - b[k][side][i]));
        peak = Math.max(peak, Math.abs(b[k][side][i]));
      }
  return { d, peak };
}
/** The stems leave the GPU provider for the CPU: this process, and later ones until the device is chosen again. */
async function toCpu(why) {
  console.warn('[infer] htdemucs on', epName, 'unusable, on the CPU instead:', why.slice(-160));
  try {
    fs.mkdirSync(path.dirname(unusable('htdemucs')), { recursive: true });
    fs.writeFileSync(unusable('htdemucs'), why);
  } catch {
    /* noted for this process only */
  }
  onCpu.add('htdemucs');
  await sessions.get('htdemucs')?.release();
  sessions.delete('htdemucs');
}
/** A device's first segment, its stems against the CPU's (a provider can be silently wrong): what to hand back. */
async function check(gpu, mix) {
  const checked = note(graphOf('htdemucs'), 'checked');
  if (fs.existsSync(checked)) return gpu;
  let reference;
  try {
    reference = await stemsBy(await session('htdemucs', { cpu: true }), mix);
  } catch {
    return gpu; // (no reference this time: checked by a later segment)
  } finally {
    await sessions.get('htdemucs:cpu')?.release();
    sessions.delete('htdemucs:cpu');
  }
  const { d, peak } = apart(gpu, reference);
  if (d > CHECK_TOLERANCE * Math.max(peak, 1e-3)) {
    await toCpu(`stems ${d.toExponential(2)} off the CPU's (peak ${peak.toFixed(3)})`);
    return reference;
  }
  try {
    fs.writeFileSync(checked, `stems within ${d.toExponential(2)} of the CPU's (peak ${peak.toFixed(3)})`);
  } catch {
    /* checked again by the next process */
  }
  return gpu;
}
async function separate({ left, right }) {
  const mix = new Float32Array(2 * N);
  mix.set(left.subarray(0, N), 0);
  mix.set(right.subarray(0, N), N);
  if (epName === 'cpu' || onCpu.has('htdemucs')) return stemsBy(await session('htdemucs'), mix);
  let gpu;
  try {
    gpu = await stemsBy(await session('htdemucs'), mix);
  } catch (e) {
    if (onCpu.has('htdemucs')) throw e;
    // (the GPU provider cannot run it here: on the CPU from now on, this segment first)
    await toCpu(String(e?.message || e));
    return stemsBy(await session('htdemucs'), mix);
  }
  return check(gpu, mix);
}
const ops = {
  init,
  beat,
  separate,
  async release() {
    for (const s of sessions.values()) await s.release();
    sessions.clear();
    return true;
  },
  /** which networks run where (for the status and the tests) */
  async where() {
    return { ep: epName, cpu: [...onCpu] };
  },
};
process.parentPort?.on('message', async ({ data: m }) => {
  try {
    const result = await ops[m.op](m.args || {});
    process.parentPort.postMessage({ id: m.id, result });
  } catch (e) {
    process.parentPort.postMessage({ id: m.id, error: String((e && e.message) || e) });
  }
});

// (the same operations, for the tests: tests/neural.cjs with NATIVE runs them in Node, in place of the utility process)
module.exports = ops;
