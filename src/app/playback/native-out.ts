// The outputs on Android: the songs play in the app's own player (android: NativePlayer.kt, Media3), not in the page,
// so they play on through the lock screen and with the page out of sight, under the system's media controls. The page
// keeps the queue and decides; the player reports where the song is (a few times a second, with its level) and what
// happened. The clock between reports is native-clock.ts: one steady clock out of the player's renewals, never back,
// and a report from before the latest play or seek (its epoch) is not taken.
//
// Hi-Fi is the same player sent to a USB audio device, the system's mixer set for each song (UsbOutput.kt): a song
// opened on the 'hifi' route carries the setting's device, its samples untouched by this side (no balance, no fade at
// its end — the desktop's Hi-Fi output does the same), and what its stream got is told back for the Hi-Fi state.
//
// page → player  {op:'hello'} · {op:'load', seq, url, at, balance, fade, meta, hifi, direct} · {op:'queue', seq, after, url, …}
//                {op:'play', seq, epoch, at?} · {op:'pause', seq} · {op:'stop', seq} · {op:'gain', seq, g, balance}
// player → page  {e:'pos', seq, epoch, t, run, limit, db} · {e:'ready', seq, dur} · {e:'joined', seq, dur}
//                {e:'ended', seq, epoch} · {e:'error', seq, epoch?, msg} · {e:'cmd', op, at?} (the system's controls)
//                {e:'format', seq, name, out?, exact?} (Hi-Fi: the stream's mixer) · {e:'devices'} (a USB output came or went)
import { clamp } from '../../core/math';
import type { AudioLike } from '../../engine';
import { mediaUrl, NativePlayerLine as L, pictureUrl, type HifiFormat, type Track } from '../bridge';
import { settings } from '../state';
import type { OutputEvent, Route } from './coordinator';
import { hifi, refresh as hifiRefresh } from './hifi';
import { NativeClock } from './native-clock';
import { decodeFile } from './pcm';
import { balanceOf, END_FADE_SECONDS } from './pcm-output';
import { engine } from './stage';

/** a start this close to where the song stands resumes it without a seek (s) */
const RESUME_SLACK_S = 0.05;
/** how long after a play the player's reports may still carry the run before it (ms): later, the two are out of step */
const EPOCH_GRACE_MS = 1000;
/** a level older than this is not the music's any more (ms) */
const METER_STALE_MS = 150;

type Report =
  | { e: 'pos'; seq: number; epoch: number; t: number; run: boolean; limit: number; db: number }
  | { e: 'ready' | 'joined'; seq: number; dur: number }
  | { e: 'ended'; seq: number; epoch?: number }
  | { e: 'error'; seq: number; msg: string; epoch?: number }
  | { e: 'cmd'; op: NativeCommand; at?: number }
  | { e: 'format'; seq: number; name: string; out?: HifiFormat; exact?: boolean }
  | { e: 'devices' };
export type NativeCommand = 'play' | 'pause' | 'next' | 'prev' | 'seek';

/** The app plays the standard output itself (the Android host). */
export const nativeOn = () => !!L;

let seq = 0,
  epoch = 0;
const clock = new NativeClock();
let meter: { level: number; at: number } | null = null;
/** the song the player holds now, and who hears its events (null until the coordinator starts it) */
let active: { seq: number; output: NativeOutput; notify: ((event: OutputEvent) => void) | null } | null = null;
const waiting = new Map<number, { res: (dur: number) => void; rej: (error: Error) => void }>();
/** the next song, queued after the one the player holds: Media3 plays it on without a gap */
let ahead: { key: string; album: boolean; after: number; output: NativeOutput } | null = null;
let commands: ((op: NativeCommand, at?: number) => void) | null = null;
/** when the page last asked the player to play, and last asked it again to take the page's run */
let playedAt = 0,
  resentAt = 0,
  warnedEpoch = false;

const keyOf = (t: Track) => t.id + '|' + t.mediaRevision;
const send = (o: Record<string, unknown>) => L?.postMessage(JSON.stringify(o));
/** What the system's controls show of a song, where the player reads it, and on which output (Hi-Fi: the setting's
 *  device, the samples left as they are). */
const songOf = (t: Track, album: boolean, route: Route) => ({
  url: mediaUrl(t.id, t.mediaRevision),
  balance: route === 'hifi' ? 1 : balanceOf(t),
  fade: album || route === 'hifi' ? 0 : END_FADE_SECONDS,
  meta: { title: t.title, artist: t.artist, album: t.album, cover: t.cover ? pictureUrl(t.cover) : '' },
  hifi: route === 'hifi' ? settings.get().audioDevice || '' : null,
  // (Hi-Fi on the app's own USB driver, where the listener chose it)
  direct: route === 'hifi' && settings.get().usbDirect === true,
});

/** What each Hi-Fi song's stream got (by its number), told as its stream opened — for a queued song, ahead of it. */
const formats = new Map<number, { name: string; out: HifiFormat | null; exact: boolean }>();
/** The Hi-Fi state for the song the player holds now: its source, and the mixer its stream got (none: the system's own,
 *  at the system's rate). */
function showFormat(output: NativeOutput | null) {
  const f = output?.route === 'hifi' ? formats.get(output.seq) : undefined;
  if (!output || !f) {
    if (hifi.get().track || hifi.get().device) hifi.set({ track: null, device: null, exact: false });
    return;
  }
  const t = output.track;
  const src = { rate: t.sampleRate, bits: t.bits, ch: t.channels || 2, codec: t.codec, lossy: !t.lossless };
  hifi.set({
    track: f.out ? { src, out: f.out } : null,
    device: f.out
      ? { ...f.out, open: true, epoch: 0, endpoint: null, name: f.name, requestedExclusive: true, latencyMs: 0 }
      : null,
    exact: f.exact,
  });
}

/** The page's side of the system's media controls: what to do when they are used. */
export function onNativeCommand(f: (op: NativeCommand, at?: number) => void) {
  commands = f;
}
/** The level of what plays, for the picture (null when there is none just now). */
export function nativeStdMusic() {
  return active && meter && performance.now() - meter.at < METER_STALE_MS ? meter.level : null;
}

export class NativeOutput {
  readonly audio: AudioLike;
  /** the player began it right after the song before (a queued song): its start takes it over as it plays */
  joined = false;
  private closed = false;
  /** where it stands while it is not the player's song (s) */
  private standing: number;
  /** the page means it to play (started, not paused or stopped since) */
  wanted = false;

  constructor(
    readonly seq: number,
    private readonly t: Track,
    public duration: number,
    at: number,
    readonly route: Route = 'std',
  ) {
    this.standing = at;
    // export and the workshop read the whole song explicitly; playback never holds it
    this.audio = { duration, load: (signal) => decodeFile(t.id, signal, t.mediaRevision) };
  }
  get id() {
    return this.t.id;
  }
  get track() {
    return this.t;
  }
  private get mine() {
    return active?.seq === this.seq;
  }

  start(at: number, notify: (event: OutputEvent) => void) {
    if (this.closed) return notify({ error: 'output closed' });
    if (this.joined) {
      // (already playing: only who hears it changes)
      this.joined = false;
      this.wanted = true;
      active = { seq: this.seq, output: this, notify };
      showFormat(this);
      this.syncGain();
      return;
    }
    const here = this.time();
    active = { seq: this.seq, output: this, notify };
    showFormat(this);
    const e = ++epoch;
    this.wanted = true;
    playedAt = performance.now();
    if (Math.abs(at - here) < RESUME_SLACK_S) send({ op: 'play', seq: this.seq, epoch: e });
    else {
      clock.reset(at, performance.now());
      send({ op: 'play', seq: this.seq, epoch: e, at });
    }
    this.syncGain();
  }
  pause() {
    this.wanted = false;
    this.standing = this.time();
    send({ op: 'pause', seq: this.seq });
  }
  stop() {
    if (this.closed) return;
    this.closed = true;
    this.wanted = false;
    this.standing = this.time();
    if (this.mine) {
      active = null;
      showFormat(null);
    }
    formats.delete(this.seq);
    send({ op: 'stop', seq: this.seq });
  }
  running = () => this.joined && !this.closed;
  time = () => (this.mine ? clock.time(performance.now()) : this.standing);
  syncGain = () => {
    const balance = this.route === 'hifi' ? 1 : balanceOf(this.t);
    send({ op: 'gain', seq: this.seq, g: engine.muted ? 0 : engine.volume, balance });
  };
}

/** Open a song in the player at `at` seconds, paused, on `route`; resolves once it can play. A queued song that has
 *  begun is taken over as it plays. */
export async function openNative(
  t: Track,
  at: number,
  album: boolean,
  signal: AbortSignal,
  route: Route = 'std',
): Promise<NativeOutput> {
  signal.throwIfAborted();
  if (ahead && ahead.output.joined && ahead.key === keyOf(t) && ahead.album === album && ahead.output.route === route) {
    const output = ahead.output;
    ahead = null;
    active = { seq: output.seq, output, notify: null };
    clock.reset(0, performance.now());
    return output;
  }
  clearNativeAhead();
  const s = ++seq;
  const output = new NativeOutput(s, t, t.duration || 0, at, route);
  active = { seq: s, output, notify: null };
  meter = null;
  clock.reset(at, performance.now());
  send({ op: 'load', seq: s, at, ...songOf(t, album, route) });
  output.syncGain();
  const dur = await new Promise<number>((res, rej) => {
    const abort = () => {
      waiting.delete(s);
      output.stop();
      rej(signal.reason ?? new DOMException('aborted', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    waiting.set(s, {
      res: (d) => {
        signal.removeEventListener('abort', abort);
        res(d);
      },
      rej: (error) => {
        signal.removeEventListener('abort', abort);
        output.stop();
        rej(error);
      },
    });
  });
  if (dur > 0) output.duration = dur;
  return output;
}

/** Queue `track` after `current` (null: nothing queued). */
export function preloadNative(track: Track | null, current: unknown, album: boolean) {
  const after = current instanceof NativeOutput ? current : null;
  if (ahead && (!track || ahead.key !== keyOf(track) || ahead.album !== album || ahead.after !== after?.seq || !after))
    clearNativeAhead();
  if (ahead || !track || !after || track.id === after.id) return;
  const s = ++seq;
  // (the next song on the output of the one it follows: the player's queue is one stream of songs)
  const output = new NativeOutput(s, track, track.duration || 0, 0, after.route);
  ahead = { key: keyOf(track), album, after: after.seq, output };
  send({ op: 'queue', seq: s, after: after.seq, ...songOf(track, album, after.route) });
}
export function keepNativeAhead(track: Track | null, album: boolean) {
  if (ahead && (!track || ahead.key !== keyOf(track) || ahead.album !== album)) clearNativeAhead();
}
export function clearNativeAhead(id?: string) {
  if (!ahead || (id && ahead.output.id !== id)) return;
  const output = ahead.output;
  ahead = null;
  output.stop();
}

/** Whether an end or an error belongs to the run the page has now (a host before 5.0.3 sends no run: taken as it is). */
const ofRun = (r: { epoch?: number }) => r.epoch === undefined || r.epoch === epoch;
/** the output the player holds now (the one loaded, or the queued one that took over) */
const activeOutput = () => active?.output ?? null;

function heard(r: Report) {
  const now = performance.now();
  switch (r.e) {
    case 'pos': {
      if (!active || r.seq !== active.seq) return;
      if (r.epoch !== epoch) {
        // (the player plays the page's song on a run the page has left behind — a play it did not take: every report
        // would be dropped and the page's clock stand still while the song played on, until the next pause and play.
        // The page's run is sent again, once a second at most, only while the page means it to play)
        if (r.run && active.output.wanted && now - playedAt > EPOCH_GRACE_MS && now - resentAt > EPOCH_GRACE_MS) {
          resentAt = now;
          if (!warnedEpoch) console.warn('native player out of step: run', r.epoch, 'page', epoch);
          warnedEpoch = true;
          send({ op: 'play', seq: active.seq, epoch });
        }
        return;
      }
      if (!clock.observe({ epoch: r.epoch, t: r.t, run: r.run, limit: r.limit }, now)) return;
      meter = r.run && Number.isFinite(r.db) ? { level: clamp((r.db + 64) / 46), at: now } : null;
      active.notify?.(r.run ? 'running' : 'buffering');
      return;
    }
    case 'ready':
      waiting.get(r.seq)?.res(r.dur);
      waiting.delete(r.seq);
      return;
    case 'joined':
      if (ahead?.output.seq !== r.seq) return;
      ahead.output.joined = true;
      if (r.dur > 0) ahead.output.duration = r.dur;
      return;
    case 'ended':
      // (from the run it came from: one the page has replaced since — a seek, a play again — ended nothing of its own)
      if (active?.seq === r.seq && ofRun(r)) active.notify?.('ended');
      return;
    case 'error': {
      const w = waiting.get(r.seq);
      if (w) {
        waiting.delete(r.seq);
        w.rej(new Error(r.msg));
      } else if (active?.seq === r.seq) {
        if (ofRun(r)) active.notify?.({ error: r.msg });
      } else if (ahead?.output.seq === r.seq) clearNativeAhead();
      return;
    }
    case 'cmd':
      commands?.(r.op, r.at);
      return;
    case 'format':
      formats.set(r.seq, { name: r.name, out: r.out ?? null, exact: !!r.exact });
      if (active?.seq === r.seq) showFormat(activeOutput());
      return;
    case 'devices':
      void hifiRefresh().catch(() => {});
  }
}

if (L) {
  L.addEventListener('message', (m) => {
    try {
      heard(JSON.parse(String(m.data)) as Report);
    } catch (error) {
      console.warn('native player report', error);
    }
  });
  // (a page just started knows of nothing playing: the player lets go of whatever it held)
  send({ op: 'hello' });
  // (the setting "drive the USB device directly" turned while a song is on Hi-Fi: the player changes over now, not from
  // the next song — 5.0.3, the listener's decision on audit D02)
  let direct = settings.get().usbDirect === true;
  settings.subscribe((s) => {
    const on = s.usbDirect === true;
    if (on === direct) return;
    direct = on;
    if (active?.output.route === 'hifi') send({ op: 'direct', on });
  });
}
