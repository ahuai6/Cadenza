import type { NeuralRhythm } from './neural/types';
import type { RhythmEvent, RhythmPreviewBeats } from './types';

// Window ownership is half-open in media frames. Context frames are never emitted twice.
export class NeuralWindows {
  private readonly span: number;
  private readonly context: number;
  private readonly ring: Float32Array[];
  private length = 0;
  private origin = 0;
  private first = true;
  private failed = false;
  private pending: Promise<boolean> | null = null;
  private result: NeuralRhythm | null = null;
  private groups = new Map<string, number>();
  private scales = 0;
  private weights = 0;
  /** windows read and merged, and the seconds of the song they own */
  private done = 0;
  private owned = 0;

  constructor(
    private rate: number,
    channels: number,
    private infer: (
      channels: Float32Array[],
      rate: number,
      onBeats: (result: NeuralRhythm) => void,
    ) => Promise<NeuralRhythm | null>,
    private readonly preview?: (beats: RhythmPreviewBeats) => void,
    /** each window read before the last one: how many so far */
    private readonly onWindow?: (windows: number) => void,
  ) {
    this.span = rate * 30;
    this.context = rate * 2;
    this.ring = Array.from({ length: channels }, () => new Float32Array(this.span));
  }

  async push(channels: Float32Array[]) {
    if (this.failed) return;
    let offset = 0;
    while (offset < channels[0].length) {
      const size = Math.min(this.span - this.length, channels[0].length - offset);
      for (let i = 0; i < channels.length; i++)
        this.ring[i].set(channels[i].subarray(offset, offset + size), this.length);
      offset += size;
      this.length += size;
      if (this.length === this.span) {
        // One model request in flight, and one bounded window accumulating from the decoder.
        if (this.pending && !(await this.pending)) return;
        this.pending = this.flush(false);
      }
    }
  }

  private async flush(final: boolean) {
    if (!this.length) return true;
    const { first, origin, length } = this;
    const start = first ? 0 : this.context;
    const end = final ? length : length - this.context;
    const window = this.ring.map((channel) => channel.slice(0, length));
    if (!final) {
      const advance = length - 2 * this.context;
      this.origin += advance;
      this.length -= advance;
      this.first = false;
      for (const channel of this.ring) channel.copyWithin(0, advance);
    }
    let published = false;
    const publish = (result: NeuralRhythm) => {
      if (!this.preview || published) return;
      published = true;
      const down = new Set(result.downbeats);
      const events: RhythmEvent[] = [];
      for (const [i, t] of result.beats.entries()) {
        if (t * this.rate < start || t * this.rate >= end || !result.rhythmic[i] || !result.impact[i]) continue;
        if (result.group > 1 && !down.has(t)) continue;
        const low = result.low[i],
          mid = result.mid[i],
          high = result.high[i];
        events.push({
          t: origin / this.rate + t,
          s: result.impact[i] * result.trackScale,
          tier: down.has(t) ? 2 : 1,
          band: low >= mid && low >= high ? 'low' : mid >= high ? 'mid' : 'high',
          pos: 0,
          off: false,
        });
      }
      this.preview({ start: (origin + start) / this.rate, end: (origin + end) / this.rate, events });
    };
    const result = await this.infer(window, this.rate, publish);
    if (!result) {
      this.failed = true;
      return false;
    }
    publish(result);
    if (first && final) {
      this.result = result;
      return true;
    }
    const span = (end - start) / this.rate;
    const owned = (sec: number) => sec >= start / this.rate && sec < end / this.rate;
    const at = (sec: number) => origin / this.rate + sec;
    const merged = (this.result ??= {
      model: result.model,
      beats: [],
      downbeats: [],
      impact: [],
      low: [],
      mid: [],
      high: [],
      rhythmic: [],
      pulse: [],
      confidence: [],
      trackScale: 0,
      group: 1,
      usual: 4,
      drums: null,
      drumless: true,
      drumsRun: true,
      ms: { beats: 0, drums: 0 },
    });
    const shape = JSON.stringify([result.group, result.usual]);
    this.groups.set(shape, (this.groups.get(shape) || 0) + span);
    this.scales += result.trackScale * span;
    this.weights += span;
    merged.drumsRun &&= result.drumsRun;
    merged.drumless &&= result.drumless;
    const downbeats = new Set(result.downbeats);
    for (const [index, second] of result.beats.entries()) {
      if (!owned(second)) continue;
      const t = at(second);
      // Two adjacent predictions of one attack can jitter across their ownership boundary.
      if (merged.beats.length && t - merged.beats[merged.beats.length - 1] < 0.075) continue;
      merged.beats.push(t);
      if (downbeats.has(second)) merged.downbeats.push(t);
      for (const feature of ['impact', 'low', 'mid', 'high', 'rhythmic', 'pulse', 'confidence'] as const)
        merged[feature].push(result[feature][index]);
    }
    if (result.drums) {
      const drum = (merged.drums ??= { times: [], strengths: [], kinds: [], coverage: 0 });
      for (const [index, second] of result.drums.times.entries()) {
        if (!owned(second)) continue;
        drum.times.push(at(second));
        drum.strengths.push(result.drums.strengths[index]);
        drum.kinds.push(result.drums.kinds[index]);
      }
      drum.coverage += result.drums.coverage * span;
    }
    if (result.voice) {
      const voice = (merged.voice ??= { rate: result.voice.rate, v: [] });
      const firstFrame = Math.round(at(start / this.rate) * voice.rate);
      while (voice.v.length < firstFrame) voice.v.push(0);
      for (let i = Math.round((start / this.rate) * voice.rate); i < Math.round((end / this.rate) * voice.rate); i++)
        voice.v[firstFrame + i - Math.round((start / this.rate) * voice.rate)] = result.voice.v[i] || 0;
    }
    merged.ms.beats += result.ms.beats;
    merged.ms.drums += result.ms.drums;
    if (!final) {
      this.done++;
      this.owned = at(end / this.rate);
      this.onWindow?.(this.done);
    }

    return true;
  }

  /** What the windows merged so far add up to (each window weighed by the seconds it owns). */
  private settled(result: NeuralRhythm) {
    if (!this.weights) return result;
    result.trackScale = this.scales / this.weights;
    const [shape] = [...this.groups].sort((a, b) => b[1] - a[1])[0];
    [result.group, result.usual] = JSON.parse(shape);
    if (result.drums) result.drums.coverage /= this.weights;
    return result;
  }

  /** The reading of the windows read so far and the seconds of the song it covers, for an early reading of the song's
   *  head (the merging goes on untouched); null before a window is read, or once one has failed. */
  sofar(): { reading: NeuralRhythm; seconds: number } | null {
    if (this.failed || !this.result || !this.done) return null;
    return { reading: this.settled(structuredClone(this.result)), seconds: this.owned };
  }

  async finish() {
    if ((this.pending && !(await this.pending)) || this.failed || !(await this.flush(true))) return null;
    return this.result && this.settled(this.result);
  }
}
