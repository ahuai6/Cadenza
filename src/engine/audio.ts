/* Shared Web Audio graph and the workshop clock. Desktop playback supplies its own file time via the coordinator.
   Song time t maps to file time as file = audioStart + t. */

import { clamp } from '../core/math';

export interface LiveMusic {
  level: number;
  spectrum?: number[];
}

/** Decoded workshop audio, or duration plus explicit on-demand PCM access for offline use. */
export interface AudioLike {
  duration: number;
  getChannelData?(i: number): Float32Array;
  load?(signal?: AbortSignal): Promise<AudioBuffer>;
}
/** An outside player (Hi-Fi): told where in the file to start and where to stop; reports its own clock (file time). */
export interface ExternalOut {
  play(fileTime: number, end: number): void;
  stop(): void;
  clock(): number;
  gain(g: number): void;
}
export type AudioClockEvent = 'running' | 'buffering' | 'ended' | { error: string };
/** a heard-clock reading this far from the steady clock is a jump, taken at once (seconds) */
const HEARD_JUMP_S = 0.2;
/** how quickly the steady heard clock eases out a reading's wobble (ms: the time constant) */
const HEARD_EASE_MS = 200;

export class AudioClock {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private readonly fft = new Float32Array(1024);
  private readonly pcm = new Float32Array(2048);
  private src: AudioBufferSourceNode | null = null;
  private t0 = 0;
  private ctx0 = 0;
  private wall0 = 0;
  private ext: ExternalOut | null = null;
  private extOn = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** the smoothed clock: its last reading (song time, and when), so it never steps back and never stands still */
  private last = -Infinity;
  private lastAt = 0;
  playing = false;
  constructor(private getCtx: () => AudioContext) {}
  /** where the song goes after its gain (volume, balance, fades): the output, or a host's own graph (the space's rooms) */
  private out: AudioNode | null = null;
  private ac() {
    if (!this.ctx) {
      this.ctx = this.getCtx();
      this.gainNode = this.ctx.createGain();
      this.gainNode.connect(this.out || this.ctx.destination);
    }
    return this.ctx;
  }
  /** Send the song (after its gain) into `node` instead of the output; null sends it straight out again. The Hi-Fi
   *  output is not affected: its sound never passes through the page. */
  route(node: AudioNode | null) {
    this.out = node;
    if (!this.gainNode || !this.ctx) return;
    this.gainNode.disconnect();
    this.gainNode.connect(node || this.ctx.destination);
    if (this.analyser) this.gainNode.connect(this.analyser);
  }
  /** Observe the existing output branch without inserting any processing in the audible path. */
  liveMusic(): LiveMusic | null {
    const c = this.ctx;
    if (this.parked || c?.state !== 'running' || !this.gainNode) return null;
    if (!this.analyser) {
      this.analyser = c.createAnalyser();
      this.analyser.fftSize = this.pcm.length;
      this.analyser.smoothingTimeConstant = 0.25;
      this.gainNode.connect(this.analyser);
    }
    this.analyser.getFloatTimeDomainData(this.pcm);
    let energy = 0;
    for (const sample of this.pcm) energy += sample * sample;
    const level = clamp((10 * Math.log10(1e-12 + energy / this.pcm.length) + 64) / 46);
    this.analyser.getFloatFrequencyData(this.fft);
    const spectrum = new Array<number>(6);
    const hz = c.sampleRate / this.pcm.length;
    for (let b = 0; b < spectrum.length; b++) {
      const lo = Math.max(1, Math.floor((30 * (10000 / 30) ** (b / spectrum.length)) / hz));
      const hi = Math.min(this.fft.length, Math.ceil((30 * (10000 / 30) ** ((b + 1) / spectrum.length)) / hz));
      let peak = -Infinity;
      for (let k = lo; k < hi; k++) peak = Math.max(peak, this.fft[k]);
      spectrum[b] = clamp((peak + 72) / 52);
    }
    return { level, spectrum };
  }
  setExternal(o: ExternalOut | null) {
    this.ext = o;
  }
  /** Make the audio context now (at launch, in idle time): the first play does not wait for it. */
  warm() {
    this.ac();
  }
  /** Where the standard output's PCM player connects: the same gain and routing as the buffer source. */
  pcmInput() {
    const context = this.ac();
    return { context, input: this.gainNode! };
  }
  /** The audio context's time of what is being heard now (seconds; see heard()). */
  heardTime() {
    const c = this.ctx;
    return c ? this.heard(c) : 0;
  }
  /** Give up Chromium's physical output while the native backend owns it, keeping graph nodes reusable. */
  outputDevice(native: boolean) {
    const ctx = this.ac() as AudioContext & {
      setSinkId?: (sink: string | { type: 'none' }) => Promise<void>;
    };
    const next = this.deviceChange
      .catch(() => {})
      .then(async () => {
        if (native === this.parked) return;
        if (typeof ctx.setSinkId === 'function') await ctx.setSinkId(native ? { type: 'none' } : '');
        else if (native) await ctx.suspend();
        // The media backend resumes the context only after connecting a valid source.
        this.parked = native;
      });
    this.deviceChange = next;
    return next;
  }
  private deviceChange = Promise.resolve();
  private parked = false;
  get external() {
    return this.ext;
  }
  /** Start at song time t. */
  start(
    t: number,
    buf: AudioLike | null,
    audioStart: number,
    end: number,
    notify?: (event: AudioClockEvent) => void,
    tick?: () => void,
  ) {
    this.stopOutput();
    this.t0 = t;
    this.wall0 = performance.now();
    this.playing = true;
    this.last = -Infinity;
    if (!buf) return;
    if (this.ext) {
      this.ext.play(audioStart + t, end);
      this.extOn = true;
      return;
    }
    if (!(buf as AudioBuffer).getChannelData || (buf as AudioLike).load) return; // a stand-in without an outside player: silent
    const c = this.ac();
    const off = audioStart + t,
      when = c.currentTime + 0.04;
    const s = c.createBufferSource();
    s.buffer = buf as AudioBuffer;
    s.connect(this.gainNode!);
    if (off < 0) s.start(when - off, 0, end);
    else if (off < end) s.start(when, off, end - off);
    this.src = s;
    this.ctx0 = when;
    c.resume().catch((error) => {
      if (this.src === s && notify) notify({ error: String(error) });
    });
    if (notify) {
      let running = false;
      const poll = () => {
        if (this.src !== s) return;
        const heard = this.heard(c);
        if (c.state === 'running' && heard >= when + Math.max(0, end - off)) {
          this.stop();
          notify('ended');
          return;
        }
        const nowRunning = c.state === 'running' && heard >= when;
        if (nowRunning !== running) {
          running = nowRunning;
          notify(running ? 'running' : 'buffering');
        }
        if (nowRunning) tick?.();
        if (this.src === s) this.timer = setTimeout(poll, 15);
      };
      this.timer = setTimeout(poll, 15);
    }
  }
  stop() {
    this.stopOutput();
    this.playing = false;
  }
  private stopOutput() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.extOn) {
      this.extOn = false;
      try {
        this.ext?.stop();
      } catch {
        /* ignore */
      }
    }
    if (this.src) {
      try {
        this.src.onended = null;
        this.src.stop();
      } catch {
        /* ignore */
      }
      this.src.disconnect();
      this.src = null;
    }
  }
  /** Song time now. */
  now(audioStart: number): number {
    if (!this.playing) return this.t0;
    if (this.extOn && this.ext) return this.ext.clock() - audioStart;
    if (this.src && this.ctx) {
      if (this.ctx.state !== 'running') return Number.isFinite(this.last) ? this.last : this.t0;
      return this.smooth(Math.max(this.t0, this.t0 + (this.heard(this.ctx) - this.ctx0)));
    }
    return this.t0 + (performance.now() - this.wall0) / 1000;
  }
  /** The audio context's time of what is being heard now. Its currentTime moves in steps of one render buffer (23 ms
   *  of 1024 samples here, 10 ms on many devices) and runs ahead of the speaker by the output's latency: read as it is,
   *  the picture stood still for a frame or two and then jumped — fluid frames that looked like far fewer. The output
   *  timestamp says which context time leaves the speaker at which moment, and the time since that moment is added. */
  private heard(c: AudioContext): number {
    const now = performance.now(),
      ts = c.getOutputTimestamp?.();
    let raw = c.currentTime;
    // The timestamp says context time `contextTime` leaves the speaker at `performanceTime`: a moment already past on a
    // desktop, but often still ahead on Android, whose output reports when it will present a frame (by 0-140 ms in
    // the emulator, renewed every 80-100 ms). Counted only forward from it, the heard time stood still until the next
    // renewal and then jumped — the picture twitched while the music played on (2026-12-07, on the phone, worst after
    // a seek). Either way the frame heard now is contextTime plus the time since its moment, negative or not.
    if (ts && ts.contextTime != null && ts.performanceTime != null && ts.performanceTime > 0)
      raw = ts.contextTime + (now - ts.performanceTime) / 1000;
    raw = Math.min(c.currentTime, raw);
    const h = this.heardState;
    if (h.ctx !== c || c.state !== 'running') {
      Object.assign(h, { ctx: c, t: raw, at: now });
      return raw;
    }
    // (one steady clock out of the readings: a renewal's few milliseconds of wobble eased out over HEARD_EASE_MS, a jump
    // — the device changed, the output stalled — taken at once; never back otherwise)
    const pred = h.t + (now - h.at) / 1000,
      err = raw - pred;
    const t =
      Math.abs(err) > HEARD_JUMP_S ? raw : Math.max(h.t, pred + err * (1 - Math.exp(-(now - h.at) / HEARD_EASE_MS)));
    h.t = Math.min(c.currentTime, t);
    h.at = now;
    return h.t;
  }
  /** the heard clock's last reading: its context, the context time judged heard (s), and when (performance.now, ms) */
  private heardState: { ctx: AudioContext | null; t: number; at: number } = { ctx: null, t: 0, at: 0 };
  /** Successive readings as one steady clock: it follows the source closely (a small difference eased out over a few
   *  frames, a large one taken at once), and never steps back. */
  private smooth(t: number): number {
    const n = performance.now();
    if (!isFinite(this.last)) {
      this.last = t;
      this.lastAt = n;
      return t;
    }
    const pred = this.last + (n - this.lastAt) / 1000,
      d = t - pred;
    const v = Math.abs(d) > 0.05 ? t : pred + d * 0.2;
    this.last = Math.max(this.last, v);
    this.lastAt = n;
    return this.last;
  }
  /** Hold the clock at t (paused). */
  hold(t: number) {
    this.t0 = t;
    this.last = -Infinity;
  }
  gain(g: number) {
    if (this.extOn && this.ext) {
      this.ext.gain(g);
      return;
    }
    if (this.gainNode) this.gainNode.gain.value = g;
  }
}
