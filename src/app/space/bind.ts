// The one door between Cadenza and the cathedral (docs/SPACE.md): the scene reads the library, the song playing and its
// lyrics here, and plays through here; it never reaches the stores or the player itself. Reads are cheap and made once
// a frame by the scene (no per-frame subscriptions); a change of library is announced, gathered over a moment, so a scan
// that adds songs one by one rebuilds the rooms once.
import { lib, trackOf, settings, libraryTracks, toast } from '../state';
import { coverUrl, winOp, type Settings } from '../bridge';
import { player, playback, seekFile, playIds, songInPage } from '../playback/player';
import { PLAYER, run } from '../commands';
import { setSettings } from '../actions/settings';
import { engine, audioContext } from '../playback/stage';
import { accentClock, fontStack, ensureFont, subLines } from '../../engine';
import { ts } from './i18n';
import { tx } from '../../i18n';
import { online, sourceName, sourcesOn, stationSongs, stations } from '../online';
import { fromLibrary, rhythmAt, beatsIn, type SpaceLibrary, type SpaceRhythm, type SpaceBeat } from './data';

export interface NowLine {
  t: number;
  end: number;
  sung: number;
  text: string;
  /** translations, readings (romanisation, kana) */ subs: string[];
  reads: string[];
  /** the harmony sung with the line (its words' harmonies together), from when it is sung */ harm: {
    text: string;
    t: number;
  } | null;
  /** timed word by word: its sung units' times in order (else the line is shown whole) */
  kar: boolean;
  times: number[];
}
export interface SpaceNow {
  id: string | null;
  title: string;
  artist: string;
  album: string;
  cover: string | null;
  coverFull: string | null;
  playing: boolean;
  intent?: boolean;
  generation?: number;
  /** a song is on its way (asked for, still loading): what plays for it steps aside already */ busy: boolean;
  t: number;
  fileTime?: number;
  dur: number;
  lines: NowLine[];
}
export interface SpaceBind {
  library(): SpaceLibrary;
  /** called (gathered, at most every 1.5 s) when the library's rooms would change */
  onLibrary(f: (l: SpaceLibrary) => void): () => void;
  /** Let go of the library: its listener and its gathering timer (the shell that made the binding calls it as its world
   *  goes; audit D07 — the world's own listener went, this one stayed and rebuilt the rooms for nobody) */
  dispose(): void;
  now(): SpaceNow;
  play(ids: string[], index?: number): void;
  toggle(): void;
  next(): void;
  prev(): void;
  /** to a moment of the song (seconds) */ seek(t: number): void;
  /** the window to the taskbar: nothing is drawn until it is back (energy saving) */ rest(): void;
  /** the small window on top of every other (the app kept in the foreground), and back */
  mini(): void;
  /** a cover's address: the small one (walls, collages) or the full one (the nave's frames, the sanctuary) */
  cover(key: string | null, full?: boolean): string | null;
  /** the page's audio (Cadenza's one context); where the song goes; whether the Hi-Fi output plays it (outside the page) */
  audio(): {
    ctx: AudioContext;
    route(node: AudioNode | null): void;
    /** the song played in the page itself, where the app plays it outside (a phone's player): asked while the rooms
     *  hear it, so it reaches them */
    inPage(on: boolean): void;
    hifi: boolean;
    useStandard(): Promise<void>;
  };
  /** the song's rhythm at song time t (null: no song, or not read yet): the accent clock (the drifting things' time),
   *  how far an accent has slowed it (0..1, the beams' swell), the quick pulse on every event (the scene's breath) */
  rhythm(t: number): SpaceRhythm | null;
  /** the rhythm's events between t0 and t1, weighted as the effect lyrics' beat rings weigh them; and the beat's length at t */
  beats(t0: number, t1: number): SpaceBeat[];
  beatLen(t: number): number;
  /** the scene lyrics' face (Cadenza's lyric fonts), for a sample of the text it will draw, and its loading */
  face(sample: string): { stack: string; w: number };
  loadFace(sample: string): Promise<void>;
  /** a line's captions as the effect lyrics show them (translations, their bracketed parts, readings, as the settings
   *  allow), top to bottom; and the captions' face */
  captions(L: NowLine): { s: string; kind: 'sub' | 'read' | 'harm' }[];
  capFace(sample: string): string;
  /** the scene's colour: from the playing song's cover (its ambient palette), or the fixed colour the settings name;
   *  null while neither (the wheat house colours) */
  tint(): [number, number, number] | null;
  /** the online sources turned on (their stands at the great window, their cards on the studio's desk): id, name,
   *  whether connected */
  sources(): SpaceSource[];
  /** called when the sources turned on, or their accounts, change */
  onSources(f: (s: SpaceSource[]) => void): () => void;
  /** the radio's next station after `from` (null: back to the queue as it was; the first station from null), playing
   *  it; answers the station's name, or null when none could be tuned */
  tune(from: string | null): Promise<{ source: string; name: string } | 'off' | null>;
  /** a word for the listener, for a moment (the interface's own notice) */
  say(text: string, ms?: number): void;
  /** the space's own settings */
  prefs(): SpacePrefs;
  onPrefs(f: (p: SpacePrefs) => void): () => void;
}
/** An online source, as the scene shows it. */
export interface SpaceSource {
  id: string;
  name: string;
  connected: boolean;
  /** the account's name, when connected */
  who: string;
}
/** what played before the radio was first tuned to a station: back when it is tuned off again (bind.tune) */
let beforeRadio: { ids: string[]; index: number; at: number; playing: boolean } | null = null;
const sourcesNow = (): SpaceSource[] =>
  sourcesOn(online.get().sources).map((x) => ({
    id: x.id,
    name: sourceName(x.id),
    connected: x.status === 'connected',
    who: x.status === 'connected' ? x.account?.name || '' : '',
  }));
/** The space's settings in the scene's terms. */
export interface SpacePrefs {
  capSubs: boolean;
  capReads: boolean;
  beams: boolean;
  beatBeams: boolean;
  pulse: boolean;
  dream: boolean;
  line: 'thin' | 'mid' | 'bold';
  shadow: 'high' | 'mid' | 'low';
  res: number;
  walk: number;
  look: number;
  lyric: 's' | 'm' | 'l';
  font: string;
  fxBeat: number;
  fxPulse: number;
  fxTint: number;
  fxBeams: number;
  follow: boolean;
  music: boolean;
  musicVol: number;
  immersive: boolean;
  motion: 'full' | 'reduced';
  gfx: 'default' | 'optimized' | 'lite';
  /** the interface is dark (by the setting, or the system's when it follows the system): the space is at midnight */
  night: boolean;
}

const SYS_REDUCED = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
function prefsOf(st: Settings): SpacePrefs {
  return {
    capSubs: st.fxCapSubs !== false,
    capReads: st.fxCapReads !== false,
    beams: st.spaceBeams !== false,
    beatBeams: st.spaceBeatBeams !== false,
    pulse: st.spacePulse !== false,
    dream: st.spaceDream !== false,
    line: st.spaceLine || 'mid',
    shadow: st.spaceShadow || 'high',
    res: st.spaceScale || 1,
    walk: st.spaceWalk || 1,
    look: st.spaceLook || 1,
    lyric: st.spaceLyric || 'm',
    font: st.spaceFont || 'sansmed',
    fxBeat: st.spaceFxBeat ?? 1,
    fxPulse: st.spaceFxPulse ?? 1,
    fxTint: st.spaceFxTint ?? 1,
    fxBeams: st.spaceFxBeams ?? 1,
    follow: !!st.spaceFollow,
    music: st.spaceAmbient !== false,
    musicVol: st.spaceAmbientVol ?? 0.6,
    immersive: !!st.spaceImmersive,
    motion: st.spaceReduced || SYS_REDUCED ? 'reduced' : 'full',
    gfx: st.gfx === 'optimized' || st.gfx === 'lite' ? st.gfx : 'default',
    night: isNight(st),
  };
}
/** Whether the space is at midnight: the interface's theme, or the system's when it follows the system. */
export const isNight = (st: Settings) =>
  st.theme === 'dark' ||
  (st.theme !== 'light' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches);
export function createBind(): SpaceBind {
  let cur = build(),
    timer = 0;
  const subs = new Set<(l: SpaceLibrary) => void>();
  function build() {
    const s = lib.get();
    // (the library's songs: its own and the online songs added to it)
    return fromLibrary(
      libraryTracks(s),
      s.favorites,
      s.playlists,
      {
        favorites: ts('favorites'),
        songs: (n) => tx('s.tracks', { n }),
        from: (source, n) => ts('fromSource', { name: sourceName(source), n }),
      },
      (id) => !!trackOf(id),
    );
  }
  // (the library store also carries scan and analysis progress: only a change of tracks, favourites or playlists counts)
  let seen = [libraryTracks(lib.get()), lib.get().favorites, lib.get().playlists];
  const offLib = lib.subscribe(() => {
    const v = lib.get(),
      now = [libraryTracks(v), v.favorites, v.playlists];
    if (now.every((x, i) => x === seen[i])) return;
    seen = now;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const n = build();
      if (n.sig === cur.sig) return;
      cur = n;
      subs.forEach((f) => f(cur));
    }, 1500);
  });
  let linesFor: unknown = null,
    lines: NowLine[] = [];
  let lastId: string | null | undefined,
    lastTracks: unknown = null,
    lastTrack: ReturnType<typeof trackOf> = null;
  return {
    library: () => cur,
    onLibrary(f) {
      subs.add(f);
      return () => subs.delete(f);
    },
    dispose() {
      offLib();
      clearTimeout(timer);
      subs.clear();
    },
    now() {
      const p = player.get(),
        id = p.shownId || p.id,
        s = p.session;
      if (id !== lastId || lib.get().tracks !== lastTracks) {
        lastId = id;
        lastTracks = lib.get().tracks;
        lastTrack = trackOf(id);
      } // (looked up once per song, not every frame)
      const t = lastTrack;
      if (s?.doc !== linesFor) {
        linesFor = s?.doc ?? null;
        lines = (s?.doc?.lines || [])
          .filter((L) => L.text.trim())
          .map((L) => {
            const hw = L.words.filter((w) => w.harm?.text.trim());
            return {
              t: L.t,
              end: L.end,
              sung: L.sung,
              text: L.text,
              subs: L.subs || [],
              reads: L.reads || [],
              harm: hw.length
                ? {
                    text: hw.map((w) => w.harm!.text.trim()).join(' '),
                    t: Math.min(...hw.map((w) => (isFinite(w.harm!.t) ? w.harm!.t : L.t))),
                  }
                : null,
              kar: !!L.kar,
              times: L.kar ? L.words.flatMap((w) => w.units.map((u) => u.t ?? w.t)) : [],
            };
          });
      }
      return {
        id: id ?? null,
        title: t?.title || '',
        artist: t?.albumArtist || t?.artist || '',
        album: t?.album || '',
        cover: coverUrl(t?.cover) || null,
        coverFull: coverUrl(t?.cover, true) || null,
        playing: p.playing,
        intent: p.intent,
        generation: playback.get().generation,
        busy: p.playing || p.loading,
        t: engine.time,
        fileTime: playback.time(),
        dur: p.duration,
        lines,
      };
    },
    play(ids, index = 0) {
      if (ids.length) playIds(ids, index).catch(() => {});
    },
    mini: () => {
      winOp?.('mini');
    },
    rest: () => {
      winOp?.('min');
    },
    seek: seekFile,
    toggle: () => void run('player.toggle', PLAYER),
    next: () => {
      Promise.resolve(run('player.next', PLAYER)).catch(() => {});
    },
    prev: () => {
      Promise.resolve(run('player.prev', PLAYER)).catch(() => {});
    },
    cover: (key, full = false) => coverUrl(key, full) || null,
    rhythm: (t) => rhythmAt(accentClock, player.get().session, t),
    beats: (t0, t1) => beatsIn(player.get().session?.map, t0, t1),
    beatLen: (t) => player.get().session?.map?.beatLen(t) ?? 0.5,
    face: (sample) => fontStack(prefsOf(settings.get()).font, sample),
    loadFace: (sample) => ensureFont(prefsOf(settings.get()).font, sample).catch(() => {}),
    captions: (L) => {
      const p = prefsOf(settings.get());
      return subLines(p.capSubs ? L : { ...L, subs: [] }, p.capReads);
    },
    capFace: (sample) => fontStack('sansmed', sample).stack,
    tint() {
      const st = settings.get();
      if (st.spaceTint === 'fixed') {
        const m = /^#?([0-9a-f]{6})$/i.exec(st.spaceTintColor || '');
        if (m) {
          const n = parseInt(m[1], 16);
          return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
        }
      }
      const a = player.get().session?.ambient;
      return a ? ((a.cols[0] || a.base) as [number, number, number]) : null;
    },
    sources: sourcesNow,
    onSources(f) {
      let last = JSON.stringify(sourcesNow());
      return online.subscribe(() => {
        const now = sourcesNow(),
          k = JSON.stringify(now);
        if (k !== last) {
          last = k;
          f(now);
        }
      });
    },
    async tune(from) {
      // (the stations in turn: each source connected, its liked songs; past the last, off again — the radio a speaker
      // carried about, playing what played before it was tuned, as it was first — 4.0.0, the listener)
      const list = stations();
      if (!list.length) {
        toast(ts('radio.none'), 4200);
        return null;
      }
      const at = from ? list.findIndex((x) => x.id === from) : -1;
      if (from && (at < 0 || at === list.length - 1)) {
        const was = beforeRadio;
        beforeRadio = null;
        if (was?.ids.length) {
          await playIds(was.ids, was.index, { play: was.playing }).catch(() => {});
          if (was.at > 1) seekFile(was.at);
        }
        toast(ts('radio.off'), 3200);
        return 'off';
      }
      const next = list[at + 1];
      const ids = await stationSongs(next.id);
      if (!ids) return null;
      // (what plays before the first station, kept to come back to)
      if (!from) {
        const p = player.get();
        beforeRadio = { ids: p.queue.slice(), index: p.index, at: playback.time(), playing: p.playing };
      }
      await playIds(ids, 0).catch(() => {});
      return { source: next.id, name: sourceName(next.id) };
    },
    say: (text, ms = 3200) => toast(text, ms),
    prefs: () => prefsOf(settings.get()),
    onPrefs(f) {
      let last = JSON.stringify(prefsOf(settings.get()));
      return settings.subscribe(() => {
        const p = prefsOf(settings.get()),
          k = JSON.stringify(p);
        if (k !== last) {
          last = k;
          f(p);
        }
      });
    },
    audio: () => ({
      ctx: audioContext(),
      route: (n) => engine.audioRoute(n),
      inPage: (on) => songInPage(on),
      hifi: player.get().route === 'hifi',
      useStandard: () => setSettings({ audioOut: 'standard' }),
    }),
  };
}
