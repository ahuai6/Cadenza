// The desktop player: the playback coordinator wired to the outputs, the queue and the play mode, the volume and its
// balance, media keys, and the file edits that must release a song's output first. The scene is built beside it
// (visual.ts), what is bound to the song is kept by song-data.ts and mv.ts, and the interface reads it all through
// `player` (projection.ts).
import { tx } from '../../i18n';
import { Lib } from '../bridge';
import { createStore } from '../../core/emitter';
import { lib, ui, settings, toast, trackOf, keep, NP_BACKDROP } from '../state';
import { kept, setKept } from '../kept';
import { queueWindow } from './queue-window';
import { insertNext, followList } from './queue';
import { engine } from './stage';
import {
  hifiOn,
  refresh as hifiRefresh,
  release as hifiRelease,
  closeFile,
  waitReleased,
  onTrouble,
  hwGain,
  nativeMusic,
  hifi,
} from './hifi';
import { PlaybackCoordinator, weightedPick, type Mode, type PlaybackRequest } from './coordinator';
import {
  prepareOutput,
  preload,
  keepPreload,
  revokePreload,
  clearPreload,
  playInPage,
  type PreparedOutput,
} from './outputs';
import { NativeOutput, nativeOn, nativeStdMusic, onNativeCommand } from './native-out';
import { MODES, NO_MV, player, projection } from './projection';
import {
  AHEAD_SECONDS,
  MAKE_AHEAD,
  cancelVisual,
  dropAhead,
  makeAhead,
  outputReady,
  scheduleVisual,
  selectVisual,
  visualTrace,
} from './visual';
import { tracePhase } from './trace';
import { balanceFor } from './balance';
import { ensurePlayable, fallbacksOf, mediaOf, pinOnline, playable, whyText } from '../online';
export { MODES, MODE_ICON, player, type Mode, type MvState } from './projection';

export function forgetPrepared(id: string) {
  clearPreload(id);
}

let prepared: PreparedOutput | null = null;
let preloadTimer: ReturnType<typeof setTimeout> | undefined;
let audioConfig: Promise<unknown> | null = null;
let warnedFormat = false;
const tagEdits = new Map<string, ReturnType<NonNullable<typeof Lib>['writeLyrics']>>();

const transport = new PlaybackCoordinator<PreparedOutput>(
  {
    duration: (id) => trackOf(id)?.duration || 0,
    route: () => (hifiOn() ? 'hifi' : 'std'),
    plays: (id) => trackOf(id)?.plays || 0,
    selected(request) {
      prepared = null;
      selectVisual(request);
      clearTimeout(preloadTimer);
      const id = request.entry.id;
      if (request.handoff && projection.get().shownId === id && projection.get().session) return;
      engine.clear(transport.get().album && request.automatic ? 'album' : 'song');
      engine.mv.setOn(false);
      engine.mv.close();
      const s = transport.get();
      // Background priority can change independently of the renderer and the output.
      void Lib?.prioritize([id, ...s.queue.slice(s.index + 1, s.index + 3).map((e) => e.id)]).catch(() => {});
    },
    async prepare(request) {
      const tr = visualTrace();
      while (audioConfig) {
        const configuration = audioConfig;
        await configuration;
        request.signal.throwIfAborted();
        if (audioConfig === configuration) break;
      }
      for (let edit; (edit = tagEdits.get(request.entry.id)); ) {
        request.signal.throwIfAborted();
        await edit.catch(() => {});
      }
      request.signal.throwIfAborted();
      // (the song plays itself, or the version of it the listener chose; when that one will not play, the next of its
      // versions that does — online.ts mediaOf, fallbacksOf)
      const own = mediaOf(request.entry.id);
      let output: PreparedOutput | null = null;
      let failure: unknown = null;
      for (const id of [own, ...fallbacksOf(request.entry.id, own)]) {
        try {
          output = await openOutput(request, id);
          break;
        } catch (error) {
          failure ??= error;
          if (request.signal.aborted) throw error;
        }
      }
      if (!output) throw failure;
      if (tr) tracePhase(tr, 'audioPrepared', performance.now() - tr.t0);
      return output;
    },
    ready(request, output) {
      prepared = output;
      applyBalance();
      outputReady(request, output);
      if (!request.handoff || !projection.get().session) scheduleVisual();
      schedulePreload();
    },
  },
  player.get().mode,
);
export const playback = { get: transport.get, subscribe: transport.subscribe, time: () => transport.time };
export const seekFile = (at: number, scrubbing = false) => transport.seek(at, scrubbing);
export function stopPlayback() {
  transport.stop();
  prepared = null;
  cancelVisual();
  dropAhead();
  clearTimeout(preloadTimer);
  clearPreload();
}
/* The queue is kept as soon as it changes (a song added, moved, taken out; another song chosen), not when a song's
   output is ready: a change made while nothing plays, or just before closing, is there at the next start (audit D06).
   Writes are gathered over a moment and the last one is written as the page goes away. */
const QUEUE_SAVE_MS = 400;
let queueSave: ReturnType<typeof setTimeout> | undefined;
let queueDue = false;
function saveQueue() {
  clearTimeout(queueSave);
  if (!queueDue) return;
  queueDue = false;
  const { queue, index } = transport.get();
  // (an empty queue — at start, before the kept one is read — is never written over the kept one)
  if (!queue.length) return;
  const kept = queueWindow(
    queue.map((e) => e.id),
    index,
  );
  setKept('queue', kept);
  // (the queue's online songs not fetched are kept in the catalogue, so the queue reads them again at start)
  pinOnline(kept.q);
}
transport.subscribe((s, previous) => {
  if (s.queue === previous.queue && s.index === previous.index) return;
  queueDue = true;
  clearTimeout(queueSave);
  queueSave = setTimeout(saveQueue, QUEUE_SAVE_MS);
});
addEventListener('pagehide', saveQueue);
engine.followTransport({
  time: () => transport.time,
  playing: () => transport.get().phase === 'playing',
  ended: () => transport.get().phase === 'ended',
  liveAnalysis: () => {
    const { output, phase, route } = transport.get();
    if (phase !== 'playing' || output?.id !== engine.session?.spec.key) return null;
    if (route === 'std' && output && nativeOn() && prepared instanceof NativeOutput) {
      const level = nativeStdMusic();
      return level == null ? null : { level };
    }
    if (route === 'std') return engine.clock.liveMusic();
    const level = nativeMusic();
    return level == null ? null : { level };
  },
  play: () => transport.play(),
  pause: () => transport.pause(),
  toggle,
  seek: seekFile,
  gain: () => prepared?.syncGain(),
});
transport.subscribe((s, previous) => {
  const changedQueue = s.queue !== previous.queue;
  const requested = s.generation !== previous.generation;
  projection.set({
    ...(requested && !(s.handoff && projection.get().session)
      ? {
          id: s.target?.id ?? null,
          shownId: s.target?.id ?? null,
          session: null,
          face: null,
          song: null,
          lyrics: null,
          hasLyrics: false,
          visualError: null,
          dir: s.direction,
          mv: NO_MV,
        }
      : {}),
    ...(changedQueue ? { queue: s.queue.map((e) => e.id), queueKeys: s.queue.map((e) => e.key) } : {}),
    index: s.index,
    route: s.route,
    mode: s.mode,
    intent: s.intent,
    duration: s.duration,
    phase: s.phase,
    loading: s.phase === 'preparing' || s.phase === 'buffering',
    playing: s.phase === 'playing',
    going: s.phase === 'playing' || (s.intent && (s.phase === 'buffering' || s.phase === 'paused')),
    error: s.error,
  });
  if (
    s.generation === previous.generation &&
    (s.candidate !== previous.candidate || (s.route === 'std' && s.phase !== previous.phase)) &&
    prepared
  )
    schedulePreload();
  if (s.phase === 'playing' && s.target && lastPlayedGeneration !== s.generation) {
    lastPlayedGeneration = s.generation;
    if (!s.handoff || s.target.key !== lastPlayedEntry) {
      lastPlayedEntry = s.target.key;
      void Lib?.played(s.target.id).catch(() => {});
    }
  }
  if (s.phase === 'error' && previous.phase !== 'error') {
    console.warn('audio playback', s.error);
    // (an online song that could not be fetched says why; a fetch withdrawn says nothing)
    if (s.error?.startsWith('online:')) {
      if (s.error !== 'online:canceled') toast(whyText(s.error.slice(7)), 4200);
    } else if (s.error?.startsWith('direct:'))
      // (the phone's own USB driver would not play it bit for bit: why, and the standard output suggested — 5.0.3,
      // audit D02)
      toast(
        tx(
          s.error === 'direct:volume'
            ? 's.hifi.directVolume'
            : s.error === 'direct:inexact'
              ? 's.hifi.directInexact'
              : 's.hifi.directNo',
        ),
        6000,
      );
    else toast(tx(s.error === 'hifi-down' ? 's.hifi.down' : 'aud.bad'));
  }
  engine.transportChanged();
});
/* The next song's scene is made in the last moments of the one playing, while a view that shows it is open (visual.ts
   makeAhead); it follows the same next song the audio is read ahead for, and is let go when that changes. Not listened
   for while it is off (visual.ts MAKE_AHEAD): nothing is made ahead, and a song's scene is made as it comes. */
if (MAKE_AHEAD)
  engine.on('tick', () => {
    // (not wanted at all: let go; between songs, paused or with nothing next: kept, and nothing new made)
    if (engine.view === 'hidden' || settings.get().gfx === 'lite') return dropAhead();
    const s = transport.get();
    const next = s.candidate;
    if (s.phase !== 'playing' || !next || !s.target || next.id === s.target.id) return;
    if (s.duration > 0 && s.duration - transport.time <= AHEAD_SECONDS) makeAhead(next.id);
  });
/** The output for a request, playing the audio of `media` (the entry's own song, or its twin). */
async function openOutput(request: PlaybackRequest, media: string): Promise<PreparedOutput> {
  // (an online song is fetched and kept first: from then on it plays like a file of the library)
  await ensurePlayable(media, request.signal);
  request.signal.throwIfAborted();
  // Settings can change while requests wait for the device transaction.
  const route = hifiOn() ? 'hifi' : 'std';
  try {
    if (route === 'std') await waitReleased();
    request.signal.throwIfAborted();
    await engine.clock.outputDevice(route === 'hifi');
    request.signal.throwIfAborted();
    applyBalance();
    return await prepareOutput({ ...request, route }, trackOf(media), transport.get().album, transport.get().position);
  } catch (error) {
    if (route === 'std' || request.signal.aborted) throw error;
    await hifiRelease();
    request.signal.throwIfAborted();
    await engine.clock.outputDevice(false);
    request.signal.throwIfAborted();
    if (!warnedFormat) {
      warnedFormat = true;
      toast(tx('s.hifi.notThis'));
    }
    return await prepareOutput(
      { ...request, route: 'std' },
      trackOf(media),
      transport.get().album,
      transport.get().position,
    );
  }
}
let lastPlayedEntry = 0;
let lastPlayedGeneration = 0;
function schedulePreload() {
  clearTimeout(preloadTimer);
  const { candidate, target, route, generation, phase, album } = transport.get();
  if (!target || phase === 'error') {
    revokePreload(null, route);
    return clearPreload();
  }
  let track = candidate ? trackOf(mediaOf(candidate.id)) : null;
  // (an online song not on this computer — not fetched yet, or let go from the cache — has nothing to read ahead; one
  // still arriving is read as it arrives)
  if (track?.remote || track?.origin?.gone) track = null;
  keepPreload(track, album);
  // (letting the old next song go is immediate; only preparing the new one waits, so a change of song does not decode
  // two at once — 25c26b9)
  revokePreload(track, route);
  if (route === 'std' && phase !== 'playing') return;
  preloadTimer = setTimeout(() => {
    const s = transport.get();
    if (generation === s.generation && s.candidate === candidate && (route === 'hifi' || s.phase === 'playing')) {
      preload(track, route, prepared, album);
    }
  }, 1500);
}

export async function playIds(ids: string[], index = 0, opts: { play?: boolean; album?: boolean } = {}) {
  if (!Lib) return;
  const valid = playable;
  const at = Math.min(Math.max(0, index), ids.length - 1);
  const q = ids.filter(valid);
  if (!q.length) return;
  const i = valid(ids[at]) ? ids.slice(0, at).filter(valid).length : 0;
  projection.set({ album: opts.album ? { look: null } : null });
  await transport.replace(q, i, opts.play !== false, !!opts.album);
}
const loadAt = (index: number, play: boolean) => transport.select(index, play);
/** Restore the exact occurrence last selected, paused. */
export async function resumeLast() {
  if (player.get().id) return;
  const last = kept<{ q: string[]; i: number } | null>('queue', null);
  if (
    last?.q.some((id) => {
      const track = trackOf(id);
      return track && !track.protected;
    })
  )
    return playIds(last.q, last.i, { play: false });
  await playIds(
    lib
      .get()
      .tracks.filter((t) => !t.protected)
      .map((t) => t.id),
    0,
    { play: false },
  );
}

/** Serialize device configuration and let the latest playback request wait on its completion. */
export async function switchOutput<T>(apply: () => Promise<T>): Promise<T> {
  const prior = audioConfig;
  const transaction = Promise.resolve(prior)
    .catch(() => {})
    .then(async () => {
      const result = await apply();
      if (!hifiOn()) await waitReleased();
      await hifiRefresh();
      return result;
    });
  audioConfig = transaction;
  const handoff = transport.handoff();
  try {
    const result = await transaction;
    await handoff;
    return result;
  } finally {
    if (audioConfig === transaction) audioConfig = null;
  }
}
onTrouble((kind) => {
  if (transport.get().route !== 'hifi' || !hifiOn()) return;
  toast(tx(kind === 'fallback' ? 's.hifi.fallback' : kind === 'back' ? 's.hifi.backOn' : 's.hifi.toDefault'));
});
/* The song in the page (Android): the app's own player plays it outside the page, where the page's Web Audio cannot
   take it anywhere; the space's rooms, heard with the headphones off, need it in there. While one asks, the song moves
   to the page's output at the place it is (the same move as a change of output: transport.handoff) and back when it no
   longer does. It stays in the page while the app is out of sight: a move back then would need the audio focus again,
   which Android (12 on) denies an app in the background — the app's player would be paused at once. */
let inPageNow = false;
/** Whether the song is in the page's own output for the space (Android, headphones off): what cannot follow it there
 *  (the desktop lyrics, actions/room-sound.ts) waits it out. */
export const songInPageNow = createStore({ on: false });
/** Ask for the song in the page's own output (true) or let it go back (false); on the desktop it is always there. */
export function songInPage(on: boolean) {
  if (!nativeOn() || on === inPageNow) return;
  inPageNow = on;
  songInPageNow.set({ on });
  playInPage(on);
  clearPreload();
  if (transport.get().target) void transport.handoff();
}
export function warmAudio() {
  engine.clock.warm();
}
export async function yieldAudio() {
  transport.pause();
  if (hifiOn()) await hifiRelease().catch((error) => console.warn('hifi release', error));
}

/* ---------- the library changes under the queue ---------- */
// a song added to the list the queue was taken from (a playlist, the favourites, the library) joins the queue too
lib.subscribe((L, prev) => {
  const p = player.get();
  if (p.album || !p.queue.length) return;
  const lists: [string[], string[]][] = [];
  if (L.favorites !== prev.favorites) lists.push([prev.favorites, L.favorites]);
  if (L.playlists !== prev.playlists)
    for (const pl of L.playlists) {
      const was = prev.playlists.find((x) => x.id === pl.id);
      if (was && was.tracks !== pl.tracks) lists.push([was.tracks, pl.tracks]);
    }
  if (L.tracks !== prev.tracks && L.tracks.length > prev.tracks.length)
    lists.push([prev.tracks.map((t) => t.id), L.tracks.map((t) => t.id)]);
  for (const [before, now] of lists) {
    const q = followList(
      p.queue,
      before,
      now.filter((id) => {
        const t = trackOf(id);
        return t && !t.protected;
      }),
    );
    if (q) {
      transport.reconcile(q);
      return;
    }
  }
});
// (the shown song's loudness measured just now: taken at once only near the start — later, a jump in the middle of the
// song would be heard; it applies from the song's next play)
lib.subscribe((L, prev) => {
  if (L.tracks === prev.tracks || transport.time >= 2) return;
  const id = player.get().shownId;
  const t = id ? trackOf(id) : null,
    was = id ? prev.tracks.find((x) => x.id === id) : null;
  if (t && was && t !== was && was.loudness?.lufs !== t.loudness?.lufs) applyBalance();
});

/* ---------- volume ---------- */
/** The volume balance for the song now playing (balance.ts). Through the standard output it is a plain gain on the
 *  samples. Hi-Fi sends the samples untouched: the balance goes to the device's own hardware volume, and a device without
 *  one gets none (4.5.0, the listener: bit-perfect comes before an even level — before, such a device had the balance
 *  on its samples, against what the settings said). */
export function applyBalance() {
  const p = player.get(),
    db = balanceFor(p.shownId ? trackOf(p.shownId) : null);
  if (p.route !== 'hifi') {
    engine.setBalance(10 ** (db / 20));
    return;
  }
  engine.setBalance(1);
  hwGain(hifi.get().hw?.supported === false ? 0 : db);
}
// (the device answers whether it has a hardware volume: the balance goes where it can)
hifi.subscribe((h, prev) => {
  if (h.hw?.supported !== prev.hw?.supported && player.get().route === 'hifi') applyBalance();
});
export function setVolume(v: number) {
  projection.set({ volume: v });
  keep('vol', v);
  engine.setVolume(v);
}
engine.setVolume(player.get().volume);
engine.setPageBackdrop(ui.get().npLyr.bg || NP_BACKDROP);
ui.subscribe((x, y) => {
  if (x.npLyr.bg !== y.npLyr.bg) engine.setPageBackdrop(x.npLyr.bg || NP_BACKDROP);
});

/* ---------- transport and queue ---------- */
export function toggle() {
  const s = transport.get();
  if (!s.target) {
    const ids = lib
      .get()
      .tracks.filter((t) => !t.protected)
      .map((t) => t.id);
    if (ids.length) void playIds(ids);
  } else if (s.intent) transport.pause();
  else transport.play();
}
export const seekBy = (d: number) => transport.seek(transport.time + d);
// the system's media controls on Android (notification, lock screen, headphones): the player's own commands
onNativeCommand((op, at) => {
  if (op === 'play') transport.play();
  else if (op === 'pause') transport.pause();
  else if (op === 'next') void transport.next();
  else if (op === 'prev') void transport.previous();
  else if (op === 'seek' && at != null) transport.seek(at);
});

/** Initial shuffle selection for the library button. The running queue shuffles occurrences. */
export function shufflePick(queue: string[], current: number, rng = Math.random) {
  const indices = queue.map((_, i) => i).filter((i) => i !== current);
  return weightedPick(indices, (i) => trackOf(queue[i])?.plays || 0, rng) ?? (queue.length ? 0 : -1);
}
export function setMode(mode: Mode) {
  if (!MODES.includes(mode)) return;
  transport.setMode(mode);
  keep('mode', mode);
}
export const next = () => transport.next();
export const prev = () => transport.previous();

/** Add songs at the end of the queue; with nothing selected, start the first of them. */
export async function enqueue(ids: string[]) {
  const p = player.get();
  const add = ids.filter((id) => {
    const t = trackOf(id);
    return t && !t.protected && !p.queue.slice(p.index + 1).includes(id) && id !== p.id;
  });
  if (!add.length) {
    toast(tx('s.queue.already'));
    return;
  }
  const q = p.queue.concat(add);
  transport.reconcile(q);
  const t = trackOf(add[0]);
  toast(add.length > 1 ? tx('s.queue.addedN', { n: add.length }) : tx('s.queue.added', { title: t ? t.title : '' }));
  if (!p.id) await loadAt(q.length - add.length, true);
}
/** Songs to play next, right after the one playing. */
export async function playNext(ids: string[]) {
  const p = player.get();
  const add = ids.filter((id) => {
    const t = trackOf(id);
    return t && !t.protected && id !== p.id;
  });
  if (!add.length) return;
  if (!p.id || p.index < 0) {
    await playIds(add);
    return;
  }
  transport.reconcile(insertNext(p.queue, p.index, add));
  const t = trackOf(add[0]);
  toast(add.length > 1 ? tx('s.queue.nextN', { n: add.length }) : tx('s.queue.nextOne', { title: t ? t.title : '' }));
}
export const playQueueAt = (i: number) => transport.playAt(i);
/** The queue's song at `i` played from its start, the one playing too (a phone's tap: form.ts tapStarts). */
export async function replayQueueAt(i: number) {
  if (i !== transport.get().index) return transport.playAt(i);
  await transport.seek(0);
  await transport.playAt(i);
}
/** A song out of the queue — the playing one too (the queue goes on with the next); the last one empties the queue, and
 *  what was made for it is let go, as before anything was played. */
export async function removeFromQueue(i: number) {
  await transport.remove(i);
  if (transport.get().target) return;
  prepared = null;
  cancelVisual();
  dropAhead();
  clearTimeout(preloadTimer);
  clearPreload();
  setKept('queue', { q: [], i: -1 });
}
export const reorderQueue = (keys: number[]) => transport.reorder(keys);
export const clearQueue = () => transport.clearQueue();
engine.on('change', () => {
  const p = player.get();
  if (p.session) projection.set({ rev: p.rev + 1, hasLyrics: p.session.hasLyrics });
});

/** A failed lyrics write's reason, in words: the main process answers with a code (library.cjs, applyLyricMutation),
 *  which was shown as it was — "format", "changed" — in the toast and under the editor. */
export const lyricWhy = (why?: string) => {
  const k = 'ly.why.' + (why || '');
  const v = tx(k);
  return v === k ? tx('ly.why.other') : v;
};
/* ---------- edits written into a song's file ---------- */
/** Serialize writes and keep any new prepare for this file behind the edit. Playback controls retain their latest intent. */
export async function writeIntoFile(id: string, write: () => ReturnType<NonNullable<typeof Lib>['writeLyrics']>) {
  const { target, route, phase } = transport.get();
  const current = target?.id === id;
  const seq = current ? prepared?.nativeSeq : undefined;
  const previous = tagEdits.get(id);
  const edit = (async () => {
    // Publish the lane and release this song's output before asking the main process to replace the file.
    await previous?.catch(() => {});
    if (seq !== undefined) {
      try {
        await closeFile(seq);
      } catch {
        toast(tx('s.lyr.tagBusy'));
        return { ok: false as const, target: undefined };
      }
    }
    const r = await write().catch((e) => ({ ok: false, target: undefined, why: String(e) }));
    if (!r.ok) toast(tx(r.why === 'busy' ? 's.lyr.tagBusy' : 's.lyr.tagFail', { why: lyricWhy(r.why) }), 4200);
    else {
      const fresh = await Lib!.get().catch(() => null);
      if (fresh) lib.set(fresh);
      toast(tx(r.target === 'tag' ? 's.lyr.tagSaved' : 's.lyr.saved'));
    }
    return r;
  })().finally(() => {
    if (tagEdits.get(id) === edit) tagEdits.delete(id);
  });
  tagEdits.set(id, edit);
  clearPreload(id);
  const resume =
    seq !== undefined || (current && (phase === 'preparing' || (route === 'std' && prepared)))
      ? transport.restart()
      : null;
  const result = await edit;
  await resume;
  return result;
}
