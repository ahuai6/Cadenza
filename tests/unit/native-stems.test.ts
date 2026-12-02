// The native HTDemucs' two pieces of its own (4.0.0 phase 4): the graph cut short (electron/onnx-outputs.cjs) and the
// inverse STFT done in place of the network's (electron/htdemucs-istft.cjs). The real network, on a real GPU, is run by
// tests/neural.cjs (NATIVE=… NATIVE_PREFER=auto).
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { withOutputs } = require('../../electron/onnx-outputs.cjs');
const istft = require('../../electron/htdemucs-istft.cjs');
const ort = require('onnxruntime-node');

// a protobuf writer just big enough for a toy model
const varint = (v: number) => {
  const out: number[] = [];
  while (v >= 0x80) {
    out.push(v % 0x80 | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
  return Buffer.from(out);
};
const msg = (field: number, body: Buffer | string) => {
  const b = typeof body === 'string' ? Buffer.from(body) : body;
  return Buffer.concat([varint(field * 8 + 2), varint(b.length), b]);
};
const num = (field: number, v: number) => Buffer.concat([varint(field * 8), varint(v)]);
const tensorType = (n: number) => msg(2, msg(1, Buffer.concat([num(1, 1), msg(2, msg(1, num(1, n)))]))); // TypeProto { tensor_type { FLOAT, [n] } }
const valueInfo = (field: number, name: string, n: number) => msg(field, Buffer.concat([msg(1, name), tensorType(n)]));
const node = (op: string, inputs: string[], output: string) =>
  msg(1, Buffer.concat([...inputs.map((i) => msg(1, i)), msg(2, output), msg(3, output + '_node'), msg(4, op)]));
const initializer = (name: string, values: number[]) =>
  msg(
    5,
    Buffer.concat([
      num(1, values.length),
      num(2, 1),
      msg(8, name),
      msg(9, Buffer.from(new Float32Array(values).buffer)),
    ]),
  );
/** x → a = Relu(x) → b = Neg(a) (the output); c = Abs(x) + w, which nothing reads */
function toyModel() {
  const graph = Buffer.concat([
    node('Relu', ['x'], 'a'),
    node('Neg', ['a'], 'b'),
    node('Abs', ['x'], 'c0'),
    node('Add', ['c0', 'w'], 'c'),
    msg(2, 'toy'),
    initializer('w', [1, 2, 3, 4]),
    valueInfo(11, 'x', 4),
    valueInfo(12, 'b', 4),
  ]);
  return Buffer.concat([num(1, 8), msg(8, num(2, 17)), msg(7, graph)]);
}
async function run(model: Buffer, x: number[]) {
  const s = await ort.InferenceSession.create(model, { executionProviders: ['cpu'], logSeverityLevel: 3 });
  const out = await s.run({ x: new ort.Tensor('float32', Float32Array.from(x), [4]) });
  await s.release();
  return Object.fromEntries(
    Object.entries(out).map(([k, t]: [string, any]) => [k, Array.from(t.data as Float32Array, (v) => v + 0)]),
  );
}

describe('a model cut short', () => {
  it('answers with an inner tensor in place of its own output', async () => {
    const x = [-2, -1, 0.5, 3];
    expect(await run(toyModel(), x)).toEqual({ b: [0, 0, -0.5, -3] });
    expect(await run(withOutputs(toyModel(), ['a']), x)).toEqual({ a: [0, 0, 0.5, 3] });
    const both = await run(withOutputs(toyModel(), ['b', 'a']), x);
    expect(Object.keys(both)).toEqual(['b', 'a']);
  });
  it('keeps only the nodes and weights its outputs need', () => {
    const cut = withOutputs(toyModel(), ['a']);
    expect(cut.includes(Buffer.from('Relu'))).toBe(true);
    for (const gone of ['Neg', 'Abs', 'Add', 'c0_node']) expect(cut.includes(Buffer.from(gone))).toBe(false);
    expect(cut.length).toBeLessThan(toyModel().length - 16); // (the weights w with them)
    expect(withOutputs(toyModel(), ['c']).includes(Buffer.from('Abs'))).toBe(true);
  });
  it('refuses a tensor no node makes', () => {
    expect(() => withOutputs(toyModel(), ['nowhere'])).toThrow(/nowhere/);
    expect(() => withOutputs(toyModel(), [])).toThrow();
  });
});

describe("HTDemucs' inverse STFT", () => {
  const N_FFT = 4096,
    HOP = 1024,
    LEAD = 3584,
    BINS = 2049;
  /** The spectrum HTDemucs' spectral branch would hand back for `signals` (one per channel of one source), as torch's
   *  normalized, centred STFT does — a plain DFT here, slow but plainly right. */
  function spectrum(signals: Float64Array[], frames: number) {
    const spec = new Float32Array(2 * 2 * BINS * frames);
    const hann = (n: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT);
    const cos = new Float64Array(N_FFT),
      sin = new Float64Array(N_FFT);
    for (let i = 0; i < N_FFT; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / N_FFT);
      sin[i] = Math.sin((2 * Math.PI * i) / N_FFT);
    }
    signals.forEach((y, c) => {
      const frame = new Float64Array(N_FFT);
      for (let t = 0; t < frames; t++) {
        for (let n = 0; n < N_FFT; n++) frame[n] = (y[t * HOP - LEAD + n] ?? 0) * hann(n);
        for (let k = 0; k < BINS; k++) {
          let re = 0,
            im = 0;
          for (let n = 0; n < N_FFT; n++) {
            const j = (k * n) % N_FFT;
            re += frame[n] * cos[j];
            im -= frame[n] * sin[j];
          }
          spec[((c * 2 + 0) * BINS + k) * frames + t] = re / 64;
          spec[((c * 2 + 1) * BINS + k) * frames + t] = im / 64;
        }
      }
    });
    return spec;
  }
  it('gives back the signal, plus the time branch, for each source asked for', () => {
    const length = 6000,
      frames = Math.ceil((LEAD + length - N_FFT) / HOP) + 1;
    // two channels unlike each other: a tone, a chirp with a DC offset, and a click
    const left = new Float64Array(length),
      right = new Float64Array(length);
    for (let i = 0; i < length; i++) {
      left[i] = 0.5 * Math.sin(i * 0.031) + (i === 3000 ? 0.8 : 0);
      right[i] = 0.2 + 0.3 * Math.sin(i * i * 1e-5);
    }
    const one = spectrum([left, right], frames);
    // two sources: the first silent, the second this one (with a time branch of its own)
    const spec = new Float32Array(2 * one.length);
    spec.set(one, one.length);
    const time = new Float32Array(2 * 2 * length);
    for (let i = 0; i < length; i++) time[(1 * 2 + 0) * length + i] = 0.01 * Math.cos(i * 0.2);
    const [silent, stem] = istft.stems(spec, [1, 2, 2, 2, BINS, frames], time, [1, 2, 2, length], [0, 1]);
    let worst = 0,
      quiet = 0;
    for (let i = 0; i < length; i++) {
      worst = Math.max(
        worst,
        Math.abs(stem.left[i] - (left[i] + 0.01 * Math.cos(i * 0.2))),
        Math.abs(stem.right[i] - right[i]),
      );
      quiet = Math.max(quiet, Math.abs(silent.left[i]), Math.abs(silent.right[i]));
    }
    expect(worst).toBeLessThan(1e-5);
    expect(quiet).toBe(0);
  });
  it('refuses shapes not its own', () => {
    expect(() =>
      istft.stems(new Float32Array(8), [1, 1, 2, 2, 2048, 1], new Float32Array(4), [1, 1, 2, 2], [0]),
    ).toThrow();
    expect(() =>
      istft.stems(
        new Float32Array(2 * 2 * BINS * 2),
        [1, 1, 2, 2, BINS, 2],
        new Float32Array(2 * 9000),
        [1, 1, 2, 9000],
        [0],
      ),
    ).toThrow(/shorter/);
  });
});
