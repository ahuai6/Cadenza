import type { AudioLike } from '../../engine';
import type { Track } from '../bridge';
import type { Output, PlaybackRequest } from './coordinator';
import * as native from './hifi';
import { clearNativeAhead, keepNativeAhead, nativeOn, openNative, preloadNative } from './native-out';
import { PcmOutput } from './pcm-output';
import { decodeFile } from './pcm';
import { engine } from './stage';
import { balanceFor } from './balance';

/** The song played in the page's own output on Android, not the app's player (player.ts songInPage): what the space
 *  hears with its headphones off must pass through the page's Web Audio, which the app's player never reaches. */
let inPage = false;
export const playInPage = (on: boolean) => void (inPage = on);
/** the app's own player plays the songs (Android), unless the page is asked to */
const appPlays = () => nativeOn() && !inPage;
/** The next song, opened ahead and chained to the one playing so it follows without a gap. */
let ahead: { key: string; output: PcmOutput; album: boolean; after: PcmOutput | null } | null = null;
let opening: object | null = null;
const keyOf = (t: Track) => t.id + '|' + t.mediaRevision;

export function clearPreload(id?: string) {
  clearNativeAhead(id);
  opening = null;
  if (!ahead || (id && ahead.output.id !== id)) return;
  ahead.after?.chain(null);
  ahead.output.stop();
  ahead = null;
}
export function keepPreload(track: Track | null, album: boolean) {
  keepNativeAhead(track, album);
  if (ahead && (!track || ahead.key !== keyOf(track) || ahead.album !== album)) clearPreload();
}
/** The next song changed: on the Hi-Fi route the one the native core holds is let go now (the new one is prepared
 *  later, when the preload is due). The other routes let theirs go in `keepPreload`. */
export function revokePreload(track: Track | null, route: PlaybackRequest['route']) {
  if (route === 'hifi' && !appPlays()) native.revokeNext(track?.id ?? null);
}
export function preload(
  track: Track | null,
  route: PlaybackRequest['route'],
  current: PreparedOutput | null,
  album: boolean,
) {
  // (on Android the app's own player, Hi-Fi or not: Media3 queues the next song itself)
  if (appPlays() && !(current instanceof PcmOutput)) return preloadNative(track, current, album);
  if (route === 'hifi') {
    clearPreload();
    const next = track && track.id !== current?.id ? track : null;
    void native.preload(
      next?.id ?? null,
      next && native.hifi.get().hw?.supported !== false ? balanceFor(next) : undefined,
    );
    return;
  }
  keepPreload(track, album);
  const after = current instanceof PcmOutput ? current : null;
  if (ahead) {
    // the same next song, now after another stream (a seek replaced it)
    if (ahead.after !== after) {
      ahead.after?.chain(null);
      after?.chain(ahead.output);
      ahead.after = after;
    }
    return;
  }
  if (!track || track.id === current?.id) return;
  const token = (opening = {});
  void PcmOutput.open(track, 0, album).then(
    (output) => {
      if (opening !== token) return output.stop();
      opening = null;
      ahead = { key: keyOf(track), output, album, after };
      after?.chain(output);
    },
    () => {
      if (opening === token) opening = null;
    },
  );
}

export interface PreparedOutput extends Output {
  readonly id: string;
  readonly audio: AudioLike;
  readonly nativeSeq?: number;
  syncGain(): void;
}
/** Open the output for a request: `track` is the song whose audio plays (the entry's own, or its twin on a source). */
export async function prepareOutput(
  request: PlaybackRequest,
  track: Track | null,
  album: boolean,
  at: number,
): Promise<PreparedOutput> {
  const { route, signal } = request;
  const id = track?.id ?? request.entry.id;
  const trackDuration = track?.duration || 0;
  const revision = track?.mediaRevision;
  // (Hi-Fi on Android: the app's player sent to the USB device, native-out.ts — no core of its own; a song it cannot
  // open there is played on the standard output, as the desktop's does)
  if (route === 'hifi' && nativeOn()) {
    if (!track) throw new Error('track unavailable');
    return await openNative(track, at, album, signal, 'hifi');
  }
  if (route === 'hifi') {
    clearPreload();
    const info = await native.load(id, signal);
    if (signal.aborted) native.stop(info.seq);
    signal.throwIfAborted();
    const duration = info.dur || trackDuration;
    const syncGain = () => native.gain(engine.muted || engine.volume <= 0 ? 0 : engine.balance);
    return {
      id,
      route,
      duration,
      nativeSeq: info.seq,
      audio: { duration, load: (signal) => decodeFile(id, signal, revision) },
      start(at, notify) {
        native.start(info.seq, at, (event) => {
          // End or failure can revoke this resource. Do all of its gain work before notifying.
          if (event === 'running') syncGain();
          notify(event);
        });
        syncGain();
      },
      pause: () => native.pause(info.seq),
      stop: () => native.stop(info.seq),
      time: native.time,
      running: () => native.joined(info.seq),
      syncGain,
    };
  }
  signal.throwIfAborted();
  if (!track) throw new Error('track unavailable');
  // (DSD: the app's player reads none of it — straight to the page's, which the native reader feeds)
  if (appPlays() && !/^(dsf|dff)$/i.test(track.ext || '')) {
    try {
      return await openNative(track, at, album, signal);
    } catch (error) {
      signal.throwIfAborted();
      // (a file the app's player cannot read is tried in the page's, which reads a few others)
      console.warn('native output failed, the page plays it', error);
    }
  }
  const candidate = ahead?.key === keyOf(track) && ahead.album === album ? ahead : null;
  if (candidate) {
    ahead = null;
    opening = null;
  } else clearPreload();
  const output = candidate?.output ?? (await PcmOutput.open(track, at, album, signal));
  if (signal.aborted) {
    output.stop();
    signal.throwIfAborted();
  }
  return output;
}
