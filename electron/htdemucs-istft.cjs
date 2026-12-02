// HTDemucs' closing step, done outside the network: the inverse STFT of its spectral branch, added to its time branch.
// The native graph is cut just before it (infer.cjs): there it is a pair of ConvTransposes over the whole segment (2049
// channels × 4096 taps) that the DirectML provider runs out of memory on, on some machines. Here it is one inverse FFT a
// frame. Matches the graph's own: a periodic Hann window, 4096-point frames 1024 apart, the spectrum scaled as torch's
// normalized STFT (÷64), overlap-added and divided by the window's summed square, the first 3584 samples dropped (the
// centring pad and the model's own). Within 5e-5 of the whole network's stems (about −88 dB of a full-scale stem): the
// network's own transform is a DFT basis stored in fp16, this one is exact.
// Part of Cadenza, AGPL-3.0-only (LICENSE, NOTICE.md).

const N_FFT = 4096;
const HOP = 1024;
const BINS = N_FFT / 2 + 1;
/** where the segment starts in the overlap-added signal: the STFT's centring (2048) and HTDemucs' padding (1536) */
const LEAD = 3584;

const hann = new Float64Array(N_FFT);
for (let n = 0; n < N_FFT; n++) hann[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT);
const cos = new Float64Array(N_FFT / 2),
  sin = new Float64Array(N_FFT / 2);
for (let k = 0; k < N_FFT / 2; k++) {
  cos[k] = Math.cos((2 * Math.PI * k) / N_FFT);
  sin[k] = Math.sin((2 * Math.PI * k) / N_FFT);
}
const reversed = new Uint16Array(N_FFT);
for (let i = 0, bits = Math.log2(N_FFT); i < N_FFT; i++) {
  let r = 0;
  for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
  reversed[i] = r;
}
/** In place, unscaled: x[n] = Σ X[k] e^{+2πikn/N}. */
function inverseFft(re, im) {
  for (let i = 0; i < N_FFT; i++) {
    const j = reversed[i];
    if (j > i) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let size = 2; size <= N_FFT; size *= 2) {
    const half = size / 2,
      step = N_FFT / size;
    for (let start = 0; start < N_FFT; start += size)
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step],
          wi = sin[k * step],
          a = start + k,
          b = a + half;
        const tr = re[b] * wr - im[b] * wi,
          ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
  }
}

const envelopes = new Map();
/** The window's summed square over `frames` frames, from LEAD on, `length` long. */
function envelope(frames, length) {
  const key = frames + ':' + length;
  let e = envelopes.get(key);
  if (e) return e;
  const all = new Float64Array((frames - 1) * HOP + N_FFT);
  for (let t = 0; t < frames; t++) for (let n = 0; n < N_FFT; n++) all[t * HOP + n] += hann[n] * hann[n];
  e = new Float64Array(length);
  for (let i = 0; i < length; i++) e[i] = Math.max(all[LEAD + i] ?? 0, 1e-11);
  envelopes.set(key, e);
  return e;
}

/**
 * The stems `sources` (indices into the network's four: drums, bass, other, vocals) as [left, right] waveforms.
 * `spec`: the spectral branch, [1, sources, 2 channels, 2 (real, imaginary), 2049 bins, frames];
 * `time`: the time branch, [1, sources, 2 channels, length].
 */
function stems(spec, specDims, time, timeDims, sources) {
  const [, S, C, parts, bins, frames] = specDims,
    length = timeDims[3];
  if (C !== 2 || parts !== 2 || bins !== BINS || timeDims[1] !== S || timeDims[2] !== 2)
    throw new Error(`htdemucs: unexpected shapes ${specDims} / ${timeDims}`);
  if (LEAD + length > (frames - 1) * HOP + N_FFT) throw new Error('htdemucs: spectrum shorter than the segment');
  const env = envelope(frames, length),
    re = new Float64Array(N_FFT),
    im = new Float64Array(N_FFT),
    plane = bins * frames,
    at = (s, c, part) => ((s * 2 + c) * 2 + part) * plane;
  return sources.map((s) => {
    // (both channels in one transform: left as the real part, right as the imaginary — each signal is real)
    const sumL = new Float64Array(length),
      sumR = new Float64Array(length);
    const lRe = at(s, 0, 0),
      lIm = at(s, 0, 1),
      rRe = at(s, 1, 0),
      rIm = at(s, 1, 1);
    for (let t = 0; t < frames; t++) {
      for (let k = 0; k < bins; k++) {
        const i = k * frames + t,
          // (the imaginary part of the DC and Nyquist bins is no part of a real signal: dropped, as irfft does)
          edge = k === 0 || k === bins - 1,
          aRe = spec[lRe + i],
          aIm = edge ? 0 : spec[lIm + i],
          bRe = spec[rRe + i],
          bIm = edge ? 0 : spec[rIm + i];
        // Z[k] = L[k] + i·R[k], Z[N−k] = conj(L[k]) + i·conj(R[k])
        re[k] = aRe - bIm;
        im[k] = aIm + bRe;
        if (!edge) {
          re[N_FFT - k] = aRe + bIm;
          im[N_FFT - k] = bRe - aIm;
        }
      }
      inverseFft(re, im);
      // (the frame: the inverse transform ÷N, times the window, times 64 — the normalized STFT's scale undone)
      const from = t * HOP - LEAD,
        scale = 64 / N_FFT;
      for (let n = Math.max(0, -from); n < N_FFT && from + n < length; n++) {
        const w = hann[n] * scale;
        sumL[from + n] += re[n] * w;
        sumR[from + n] += im[n] * w;
      }
    }
    const left = new Float32Array(length),
      right = new Float32Array(length),
      tl = ((s * 2 + 0) * length) | 0,
      tr = ((s * 2 + 1) * length) | 0;
    for (let i = 0; i < length; i++) {
      left[i] = sumL[i] / env[i] + time[tl + i];
      right[i] = sumR[i] / env[i] + time[tr + i];
    }
    return { left, right };
  });
}

module.exports = { stems, N_FFT, HOP };
