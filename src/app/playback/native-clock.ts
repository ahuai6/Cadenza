// The clock of the Android standard output (native-out.ts) between the player's reports. The player reports its position
// every 50 ms, but Media3 renews that position only now and then — every 250 ms in the emulator, as its playback loop
// wakes for audio alone — so most reports repeat the last one. Counted from each report as it came, the time ran on,
// stood at the next repeat and jumped at the next renewal: three frames in four stood still (2026-12-07). Only a
// report whose position changed is a new reading, from the moment it came; one steady clock follows the readings,
// eases out their few milliseconds of wobble, takes a large difference (a seek, a stall) at once, and never steps back.

/** a reading this far from the steady clock is a jump, taken at once (s) */
const JUMP_S = 0.2;
/** how quickly the steady clock eases out a reading's wobble (ms: the time constant) */
const EASE_MS = 300;
/** how far past its latest renewal a position is carried on (s): further, the player has stopped without a word */
const CARRY_S = 0.6;

export interface NativeReading {
  epoch: number;
  t: number;
  run: boolean;
  limit: number;
}

export class NativeClock {
  private epoch = -1;
  private run = false;
  private limit = Infinity;
  /** the latest renewal of the position, and when it came (performance.now, ms) */
  private renewed = 0;
  private renewedAt = 0;
  /** the steady clock's last reading */
  private last = 0;
  private lastAt = 0;

  /** Stand at t (a song opened or a seek asked for) until a reading of a new epoch. */
  reset(t: number, now: number) {
    this.epoch = -1;
    this.run = false;
    this.limit = Infinity;
    this.last = this.renewed = t;
    this.lastAt = this.renewedAt = now;
  }

  observe({ epoch, t, run, limit }: NativeReading, now: number) {
    if (!Number.isFinite(t) || t < 0 || !(limit >= t) || epoch < this.epoch) return false;
    if (epoch !== this.epoch || !run || !this.run) {
      // (a new run, or a stopped one: where it is, at once)
      this.epoch = epoch;
      this.last = this.renewed = t;
      this.lastAt = this.renewedAt = now;
    } else if (t !== this.renewed) {
      this.renewed = t;
      this.renewedAt = now;
    }
    this.run = run;
    this.limit = limit;
    return true;
  }

  time(now: number) {
    if (!this.run) return this.last;
    const raw = this.renewed + Math.min(CARRY_S, (now - this.renewedAt) / 1000);
    const pred = this.last + (now - this.lastAt) / 1000,
      err = raw - pred;
    // (ahead of the readings by more than a jump: it waits for them, never going back)
    const t =
      err > JUMP_S
        ? raw
        : err < -JUMP_S
          ? this.last
          : Math.max(this.last, pred + err * (1 - Math.exp(-(now - this.lastAt) / EASE_MS)));
    this.last = Math.min(this.limit, t);
    this.lastAt = now;
    return this.last;
  }
}
