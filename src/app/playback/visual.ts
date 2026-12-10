// The selected song's visual scene: built beside the audio (never holding it up), shown when ready, rebuilt when the
// song's data that shapes it changes, and given the rhythm as it becomes known. At most one build runs, and one waits;
// a build for a song no longer selected is dropped before it can submit a whole new one. A scene is never needed for
// sound: the coordinator authorizes playback on its own (player.ts).
import {
  ensureFont,
  extendHead,
  loadSegmenter,
  RhythmPreview,
  Session,
  type AudioLike,
  type RhythmAnalysis,
  type SessionSpec,
} from '../../engine';
import { pictureUrl, D, Lib, type Settings } from '../bridge';
import { lib, settings, trackOf, ui } from '../state';
import { form } from '../form';
import { SCHEMA } from '../settings/schema';
import { engine, sessionEnv } from './stage';
import { onAnalysisUpgrade, readRhythm, requestAnalysis } from './analysis';
import './drums';
import { traceBegin, traceEnd, tracePhase } from './trace';
import type { PlaybackRequest } from './coordinator';
import type { PreparedOutput } from './outputs';
import { bumpScene, NO_MV, player, projection } from './projection';
import { applySongChoices, unsavedSong } from './song-data';
import { loadMv } from './mv';
import { decodeFile } from './pcm';
import { songChoices } from '../kept';
import { lyricChanges, songLyrics } from './lyric-text';

/* ---------- the rhythm the scene has ---------- */
const coming = new WeakMap<Session, Promise<RhythmAnalysis | null>>();
export function rhythmState(): 'whole' | 'partial' | 'streamed' | null {
  const s = player.get().session;
  if (!s) return null;
  if (!s.analysis) return coming.has(s) ? 'partial' : null;
  return s.analysis?.partial || s.staged ? 'partial' : coming.has(s) ? 'streamed' : 'whole';
}
export async function wholeRhythm() {
  const s = player.get().session;
  const p = s && coming.get(s);
  if (!s || !p) return;
  if ((await p) && s === player.get().session && s.staged && s.takeStaged()) engine.invalidate();
}

/* ---------- the selection the scene is for ---------- */
let current: { request: PlaybackRequest; output: PreparedOutput | null } | null = null;
let trace: ReturnType<typeof traceBegin> | null = null;
/** A new song is selected: what was being built for the one before is dropped, and its timing trace begins. */
export function selectVisual(request: PlaybackRequest) {
  current = { request, output: null };
  // (a scene made ahead for another song than the one now chosen will not be shown)
  if (ahead && ahead.id !== request.entry.id) dropAhead();
  cancelVisual();
  trace = traceBegin(trackOf(request.entry.id)?.title || request.entry.id);
}
/** The timing trace of the selection under way (for the audio's own phases). */
export const visualTrace = () => trace;
/** The selected song's output is ready: its scene can be built with its audio. */
export function outputReady(request: PlaybackRequest, output: PreparedOutput) {
  if (current?.request === request) current.output = output;
}
onAnalysisUpgrade((content, result) => {
  const { session, shownId } = player.get();
  const request = current?.request;
  if (!session || !shownId || request?.entry.id !== shownId || trackOf(shownId)?.audioContentId !== content) return;
  void session
    .stage(result, request.signal)
    .then((staged) => {
      if (staged && session === player.get().session) engine.invalidate();
    })
    .catch(() => {});
});
/** Consumers that need a real scene (such as export) can wait without holding playback. */
export async function waitForVisual(id: string) {
  const request = current?.request;
  if (!request || request.entry.id !== id || request.signal.aborted) return null;
  return new Promise<Session | null>((resolve) => {
    const finish = (session: Session | null) => {
      off();
      request.signal.removeEventListener('abort', abort);
      resolve(session);
    };
    const abort = () => finish(null);
    const check = () => {
      const p = player.get();
      if (request.signal.aborted || p.shownId !== id || p.error || p.visualError) finish(null);
      else if (p.session) finish(p.session);
    };
    const off = player.subscribe(check);
    request.signal.addEventListener('abort', abort, { once: true });
    check();
  });
}

/* ---------- building ---------- */
// At most one scene build is active and one replacement queued. Native image/font
// work already submitted may finish, but an aborted scene cannot submit a full new build.
type VisualJob = { request: PlaybackRequest; output: PreparedOutput; abort: AbortController };
let visualActive: VisualJob | null = null;
let visualNext: VisualJob | null = null;
let visualAbort: AbortController | null = null;
export function cancelVisual() {
  visualAbort?.abort();
  visualAbort = null;
  visualNext = null;
}
/** Build the scene of the selected song with its ready output (again, when its data that shapes it changed). */
export function scheduleVisual() {
  cancelVisual();
  if (!current?.output || current.request.signal.aborted) return;
  visualAbort = new AbortController();
  visualNext = { request: current.request, output: current.output, abort: visualAbort };
  runVisual();
}
function runVisual() {
  if (visualActive || !visualNext) return;
  const job = (visualActive = visualNext);
  visualNext = null;
  void openVisual(job)
    .catch((error) => {
      if (!job.abort.signal.aborted && !job.request.signal.aborted) {
        console.warn('visual preparation', error);
        projection.set({ visualError: String((error as Error)?.message || error) });
      }
    })
    .finally(() => {
      visualActive = null;
      runVisual();
    });
}
async function openVisual({ request, output, abort }: VisualJob) {
  const signal = AbortSignal.any([request.signal, abort.signal]);
  signal.throwIfAborted();
  const id = request.entry.id;
  const tr = trace;
  const t = trackOf(id);
  if (!t || !Lib) return;
  const tm = performance.now();
  void loadSegmenter().catch(() => {});
  const lyricMark = lyricChanges(id);
  const [storedSong, lyr, cached] = await Promise.all([
    Lib.song(id).catch(() => null),
    songLyrics(id).catch(() => null),
    readRhythm(id, output.duration),
  ]);
  signal.throwIfAborted();
  const song = unsavedSong(id) || storedSong;
  // (the scene made ahead for this song, when nothing it was made from changed since: shown as it is)
  const made = await takeAhead(id, aheadKey(id, song, lyr, cached), output.audio, signal);
  if (made) {
    if (tr) tr.cached = true;
    tracePhase(tr, 'visualData', performance.now() - tm);
    tracePhase(tr, 'ahead', 0);
    await present(made.session, { id, song, lyr, lyricMark, signal, tr, prepared: made.prepared });
    return;
  }
  const preview = cached ? undefined : new RhythmPreview();
  // A song not read before starts on a reading of its opening, carried over the rest of it on its own beat, so the
  // picture follows the beat from its first frame and wherever the song is taken; the whole reading takes its place
  // later, under a transition (engine.ts trySwap).
  let opening: RhythmAnalysis | null = null;
  let session: Session | null = null;
  let openingRead = () => {};
  const openingArrived = new Promise<void>((resolve) => (openingRead = resolve));
  const later =
    preview &&
    requestAnalysis(
      id,
      signal,
      (slice) => {
        if (signal.aborted) return;
        preview.add(slice);
        engine.invalidate();
      },
      (reading) => {
        if (signal.aborted) return;
        const carried = extendHead(reading, output.duration || t.duration || reading.duration);
        if (session) stageOpening(session, carried, signal);
        else opening = carried;
        openingRead();
      },
    );
  tracePhase(tr, 'visualData', performance.now() - tm);
  // (the opening is read in a moment: the scene waits for it a little rather than start without a beat)
  if (preview) await Promise.race([openingArrived, new Promise((resolve) => setTimeout(resolve, OPENING_WAIT_MS))]);
  signal.throwIfAborted();
  const analysis = cached ?? opening;
  const s = await Session.open(specOf(id, song, lyr, output.audio, analysis, preview), sessionEnv(), {
    signal,
    analyzeAudio: false,
    choose: (opened) => applySongChoices(id, opened),
    early: (opened) => showFace(id, opened, signal),
  });
  signal.throwIfAborted();
  session = s;
  // (read while the scene was being made)
  if (opening && !s.analysis) stageOpening(s, opening, signal);
  if (tr) tr.cached = !!cached;
  for (const [name, ms] of Object.entries(s.timings)) tracePhase(tr, name, ms);
  await present(s, { id, song, lyr, lyricMark, signal, tr, prepared: false });
  if (later) {
    coming.set(
      s,
      later
        .then(async (value) => {
          if (value && !signal.aborted && s === player.get().session) await s.stage(value, signal);
          return signal.aborted ? null : value;
        })
        .catch(() => null),
    );
  }
}

/** The song's words and colours to the interface, before its scene is planned (projection.face): the song playing
 *  shows its lyrics and its colour as soon as they are read, not after the plan (most of a second for a long song). */
function showFace(id: string, s: Session, signal: AbortSignal) {
  if (signal.aborted || player.get().id !== id || player.get().session) return;
  const instr = !!trackOf(id)?.instrumental;
  projection.set({
    face: { id, lines: s.doc.lines, ambient: s.ambient ?? null, showing: s.showing, hasLyrics: !instr && s.hasLyrics },
  });
}

/** What a song's session is opened from: its track, its own data (style, timing, spacing), lyrics, audio and rhythm. */
function specOf(
  id: string,
  song: Awaited<ReturnType<NonNullable<typeof Lib>['song']>> | null,
  lyr: Awaited<ReturnType<NonNullable<typeof Lib>['lyrics']>> | null,
  audio: AudioLike,
  analysis: RhythmAnalysis | null,
  preview?: RhythmPreview,
): SessionSpec {
  const t = trackOf(id)!;
  const album = player.get().album;
  const instr = !!t.instrumental;
  return {
    key: id,
    instrumental: instr,
    lyrics: instr ? '' : lyr?.text || '',
    style: song?.style,
    preset: instr ? 'vinyl' : undefined,
    song: {
      on: true,
      title: t.title,
      artist: t.artist || '',
      composer: t.composer || '',
      lyricist: t.lyricist || '',
      album: !!album,
    },
    coverUrl: pictureUrl(t.cover),
    audio,
    analysis,
    preview,
    lshift: song?.lshift || 0,
    spacing: song?.spacing,
    fade: !album,
    aspect: fxAspect(),
    look: album?.look || undefined,
  };
}

/** The scene made: its font, its first picture prepared (when the effect lyrics show and it was not already), then
 *  shown in place of the song before, with the song's data handed to the interface. */
async function present(
  s: Session,
  o: {
    id: string;
    song: Awaited<ReturnType<NonNullable<typeof Lib>['song']>> | null;
    lyr: Awaited<ReturnType<NonNullable<typeof Lib>['lyrics']>> | null;
    /** lyricChanges(id) when `lyr` was read */
    lyricMark: number;
    signal: AbortSignal;
    tr: ReturnType<typeof traceBegin> | null;
    prepared: boolean;
  },
) {
  const { id, song, signal, tr } = o;
  let { lyr } = o;
  const t = trackOf(id);
  const album = player.get().album;
  const font = ui.get().npLyr.font;
  if (font && font !== 'ui' && s.hasLyrics) {
    await Promise.race([
      ensureFont(font, s.doc.lines.map((line) => line.text).join('')),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
  }
  signal.throwIfAborted();
  if (album && !album.look) projection.set({ album: { look: s.lookOf() } });
  const fresh = trackOf(id);
  if (fresh && t && (fresh.title !== t.title || fresh.artist !== t.artist))
    s.setSong({ title: fresh.title, artist: fresh.artist || '' });
  if (fresh && t && fresh.cover !== t.cover)
    void s.setCover(pictureUrl(fresh.cover), false).then(() => {
      if (!signal.aborted) engine.invalidate();
    });
  // (a world that draws its own words makes its first picture now, out of sight; the song before stays held meanwhile)
  if (!o.prepared || engine.view !== 'effect') {
    await engine.prepare(s, signal);
    signal.throwIfAborted();
    if (s.timings.prepare !== undefined) tracePhase(tr, 'prepare', s.timings.prepare);
  }
  // (lyrics that changed while the picture opened — found by themselves for a song just played — are read again; no
  // pause between this and the song being shown, after which lyricsChanged reaches it as it plays)
  for (let mark = o.lyricMark; lyricChanges(id) !== mark; ) {
    mark = lyricChanges(id);
    lyr = await songLyrics(id).catch(() => lyr);
    signal.throwIfAborted();
    s.setLyrics(trackOf(id)?.instrumental ? '' : lyr?.text || '');
    await s.flush();
    signal.throwIfAborted();
  }
  const mv = song?.mv;
  engine.show(s);
  projection.set({
    session: s,
    song: song || {},
    lyrics: lyr,
    hasLyrics: s.hasLyrics,
    visualError: null,
    mv: { ...NO_MV, bound: !!mv, name: mv?.name || '', offset: mv?.offset || 0 },
  });
  if (mv) void loadMv(id, mv, !!song?.mvOn);
  const shown = performance.now();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (signal.aborted) return;
      tracePhase(tr, 'show', performance.now() - shown);
      traceEnd(tr);
    }),
  );
}

/* ---------- the next song's scene, made ahead ---------- */
// While the effect lyrics or the play page show (not in the lite picture), the queued next song's scene is made in the
// last AHEAD_SECONDS of the song playing: its session opened and, in the effect lyrics, its first picture prepared.
// Only a song whose rhythm is already read is made ahead (one still being read opens as before, on the reading of its
// opening). When that song comes and nothing it was made from changed, it is shown at once; anything else — another
// next song, an edit to it, the view closed, the song playing left — drops it. One at a time.
export const AHEAD_SECONDS = 25;
/** Whether the next song's scene is made ahead at all. Off since 2026-12-08 (the listener): made while the song
 *  playing still draws, it brought hitches into that song's last seconds, and the veil between two songs covers the
 *  wait as well. Kept, not removed, to be turned on again once making a scene no longer competes with the frames. */
export const MAKE_AHEAD = false;
let ahead: {
  id: string;
  key: string | null;
  abort: AbortController;
  session: Session | null;
  prepared: boolean;
  /** settles once it is made, or not made */
  done: Promise<void>;
} | null = null;
/** What a scene made ahead must still match to be shown: the song's file, tags, lyrics, own data and rhythm reading,
 *  the choices made for it, and the album and frame shape it was made for. */
function aheadKey(
  id: string,
  song: Awaited<ReturnType<NonNullable<typeof Lib>['song']>> | null,
  lyr: Awaited<ReturnType<NonNullable<typeof Lib>['lyrics']>> | null,
  rhythm: RhythmAnalysis | null,
) {
  const t = trackOf(id);
  const album = player.get().album;
  return JSON.stringify([
    t?.mediaRevision,
    t?.title,
    t?.artist,
    t?.cover,
    !!t?.instrumental,
    lyr?.text ?? '',
    song ?? null,
    songChoices(id),
    rhythm ? [rhythm.engine, rhythm.version, rhythm.stems ?? null, rhythm.duration, !!rhythm.partial] : null,
    !!album,
    album?.look ?? null,
    fxAspect(),
  ]);
}
/** Drops the scene made ahead (its world released with it). */
export function dropAhead() {
  if (!ahead) return;
  ahead.abort.abort();
  if (ahead.session) engine.discard(ahead.session);
  ahead = null;
}
/** The scene made ahead for this song, if it is made (one still being made is waited for: it is further along than a
 *  new one) and still matches; taken (no longer held here). */
async function takeAhead(id: string, key: string, audio: AudioLike, signal: AbortSignal) {
  if (ahead && ahead.id !== id) dropAhead();
  const a = ahead;
  if (!a) return null;
  await Promise.race([a.done, new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))]);
  signal.throwIfAborted();
  if (ahead !== a || !a.session) {
    if (ahead === a) dropAhead();
    return null;
  }
  // (the length the output found must be the one it was made for: the song's end and its ending depend on it)
  if (a.key !== key || Math.abs((a.session.spec.audio?.duration ?? 0) - audio.duration) > 0.05) {
    dropAhead();
    return null;
  }
  ahead = null;
  a.session.spec.audio = audio;
  return { session: a.session, prepared: a.prepared };
}
/** Makes the scene of the song coming next (null: none comes, or it is not wanted now). */
export function makeAhead(id: string | null) {
  if (!id || !Lib) return dropAhead();
  if (ahead?.id === id) return;
  // (the one made ahead is for the song just chosen, about to be taken: not let go for the song after it)
  if (ahead && ahead.id === current?.request.entry.id) return;
  dropAhead();
  const t = trackOf(id);
  if (!t || t.protected || !(t.duration > 0)) return;
  const abort = new AbortController(),
    signal = abort.signal,
    lib = Lib;
  const a: NonNullable<typeof ahead> = {
    id,
    key: null,
    abort,
    session: null,
    prepared: false,
    done: Promise.resolve(),
  };
  ahead = a;
  a.done = (async () => {
    const [storedSong, lyr, cached] = await Promise.all([
      lib.song(id).catch(() => null),
      lib.lyrics(id).catch(() => null),
      readRhythm(id, t.duration),
    ]);
    signal.throwIfAborted();
    if (!cached) return;
    const song = unsavedSong(id) || storedSong;
    a.key = aheadKey(id, song, lyr, cached);
    const audio: AudioLike = { duration: t.duration, load: (sg) => decodeFile(id, sg, t.mediaRevision) };
    const s = await Session.open(specOf(id, song, lyr, audio, cached), sessionEnv(), {
      signal,
      analyzeAudio: false,
      choose: (opened) => applySongChoices(id, opened),
    });
    signal.throwIfAborted();
    // (where the song begins: the picture it opens on)
    await engine.prepare(s, signal, 1500, 0);
    signal.throwIfAborted();
    a.prepared = engine.view === 'effect';
    a.session = s;
  })().catch(() => {
    if (ahead === a && !signal.aborted) ahead = null;
  });
}

/** how long a new song's scene waits for the reading of its opening (ms; it usually takes a few hundred) */
const OPENING_WAIT_MS = 900;
function stageOpening(s: Session, carried: RhythmAnalysis, signal: AbortSignal) {
  void s
    .stage(carried, signal)
    .then((staged) => {
      if (staged && s === player.get().session) engine.invalidate();
    })
    .catch(() => {});
}

/* ---------- edits to the shown song's tags or cover show at once, in every view ---------- */
lib.subscribe((L, prev) => {
  if (L.tracks === prev.tracks) return;
  const p = player.get(),
    s = p.session;
  if (!p.shownId) return;
  const t = trackOf(p.shownId),
    was = prev.tracks.find((x) => x.id === p.shownId);
  if (!t || !was || t === was) return;
  if (!!was.instrumental !== !!t.instrumental && current?.output) {
    scheduleVisual();
    return;
  }
  if (s && (was.title !== t.title || was.artist !== t.artist)) {
    s.setSong({ title: t.title, artist: t.artist || '' });
    engine.invalidate();
  }
  if (s && was.cover !== t.cover)
    void s.setCover(pictureUrl(t.cover), false).then(() => {
      if (s === player.get().session) engine.invalidate();
    });
  bumpScene();
});

/* ---------- the frame's shape ---------- */
/** The effect lyrics' frame shapes: the scene is planned for the shape (changed in size, never cropped), in the window,
 *  full screen and in an export alike. */
export const FX_ASPECTS: string[] = [...SCHEMA.fxAspect.options];
export const fxAspect = () => {
  // (on a phone the screen decides, not a setting: the shape nearest the screen's, drawn over the whole of it — layers.ts
  // covers the screen with the picture, so no phone shows a black bar whatever its proportions; docs/design/phone.md)
  const f = form.get();
  if (f.phone) return f.portrait ? '9:16' : '16:9';
  const a = settings.get().fxAspect;
  return a && FX_ASPECTS.includes(a) ? a : SCHEMA.fxAspect.default;
};
/** The song shown planned again for a shape (it changes size; nothing is cropped in the plan). */
function planShape(a: Settings['fxAspect']) {
  const s = player.get().session;
  if (!s) return;
  s.spec.aspect = a;
  s.setStyle('aspect', a);
  engine.invalidate();
  bumpScene();
}
// (a phone turned: the shape of the other way round)
form.subscribe((x, y) => {
  if (x.phone && (x.portrait !== y.portrait || !y.phone)) planShape(fxAspect() as Settings['fxAspect']);
});
/** Change the shape: kept for every song, and the song shown is planned again for it at once. */
export function setFxAspect(shape: string) {
  if (!FX_ASPECTS.includes(shape)) return;
  const a = shape as Settings['fxAspect'];
  settings.set({ fxAspect: a });
  D?.setSettings({ fxAspect: a });
  planShape(a);
}
