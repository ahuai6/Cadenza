export interface NativeObservation {
  epoch: number;
  t: number;
  run: boolean;
  limit: number;
}

/** How far past its last report a running stream's time goes on at the playing rate (s). The device's buffer holds
 *  about 60 ms; the reports come every 20 ms, but each is relayed through the main process to the page, and on an idle
 *  computer (power management, no input) one often came 50-150 ms late — bounded by the frames submitted as of the
 *  last report, the picture stopped and then jumped, until the mouse was moved (4.0.0-alpha.21). A stream that runs
 *  plays on: its time goes on through a late report. A stream that has really stopped is reported as such (paused,
 *  buffering, the device lost) and sets the time back where it is; one that stalls without a word is caught by the
 *  native player within a second. */
const LATE_GRACE = 0.16;
/** Interpolate between native observations: a running stream on at the playing rate, up to LATE_GRACE past its last
 *  report; a stopped one where it is. */
export class HifiClock {
  private epoch = 0;
  private anchor = 0;
  private received = 0;
  private upper = 0;
  private last = 0;

  reset(position: number) {
    this.epoch = 0;
    this.last = this.anchor = this.upper = position;
  }

  accepts(epoch: number) {
    return Number.isSafeInteger(epoch) && epoch >= this.epoch;
  }

  observe({ epoch, t, run, limit }: NativeObservation, received: number) {
    if (!this.accepts(epoch) || !Number.isFinite(t) || t < 0 || !Number.isFinite(limit) || limit < t) return false;
    if (epoch !== this.epoch || !run) this.last = t;
    this.epoch = epoch;
    this.anchor = t;
    this.received = received;
    this.upper = run ? t + LATE_GRACE : t;
    return true;
  }

  time(now: number) {
    const elapsed = Math.max(0, now - this.received) / 1000;
    return (this.last = Math.max(this.last, Math.min(this.upper, this.anchor + elapsed)));
  }

  remainingMs(now: number) {
    return Math.max(0, (this.upper - this.time(now)) * 1000);
  }
}
