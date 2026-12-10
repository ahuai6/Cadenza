// The system's media controls, where the host keeps them (the desktop: Windows' media flyout, its lock screen, a
// headset's buttons): told the song selected, whether it plays and where it is, in either interface. Their buttons come
// back as the media keys do (boot.ts, DesktopApi.onMedia).
import type { DesktopApi, MediaOp, NowPlaying } from '../bridge';
import { lib, trackOf } from '../state';
import { playback, player, seekFile } from '../playback/player';
import { PLAYER, run } from '../commands';

/** The controls' view of the player: what they would show now; null when no song is selected. */
export function nowPlaying(): NowPlaying | null {
  const p = player.get();
  const t = trackOf(p.id);
  if (!p.id || !t) return null;
  return {
    id: p.id,
    title: t.title,
    artist: t.artist,
    album: t.album,
    cover: t.cover,
    status: p.intent ? 'playing' : 'paused',
    position: playback.time(),
    duration: p.duration,
    prev: true,
    next: p.queue.length > 1,
  };
}

/** Keeps the controls in step; returns the function that stops it. The time moving on as it plays is the system's to
 *  draw: the controls are told again only when something else changes (a song, a pause, a seek, a song's words). */
export function bindSystemMedia(d: DesktopApi): () => void {
  if (!d.nowPlaying) return () => {};
  const tell = d.nowPlaying.bind(d);
  let told = '';
  const check = () => {
    const now = nowPlaying();
    const s = playback.get();
    // (the place a seek or a pause left: the transport's own position, which changes only then)
    const key = now ? JSON.stringify({ ...now, position: s.position, generation: s.generation, phase: s.phase }) : '';
    if (key === told) return;
    told = key;
    tell(now);
  };
  const offs = [player.subscribe(check), playback.subscribe(check), lib.subscribe(check)];
  check();
  return () => offs.forEach((f) => f());
}

/** A press of the system's, run as the player's command. */
export function runMediaOp(op: MediaOp) {
  if (typeof op === 'object') {
    if (Number.isFinite(op.seek) && player.get().id) seekFile(Math.max(0, op.seek));
    return;
  }
  // (the system's own play and pause say which they want: one already so changes nothing)
  if (op === 'play' || op === 'pause') {
    if ((op === 'play') !== player.get().intent) void run('player.toggle', PLAYER);
    return;
  }
  void run('player.' + op, PLAYER);
}
