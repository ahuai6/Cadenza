/* A session: one song (or one workshop project) with everything bound to it — audio, rhythm, lyrics, style, cover,
   video — and its plan. Sessions are independent objects: the player and the workshop each keep their own, and the
   engine can render two at once (a song change crossfades them). Edits go through the session; it replans what they
   affect, in one place. */
import { parseLyrics as parse, parseRange } from '../lyrics/parse';
import { respace, type Spacing } from '../lyrics/spacing';
import { loadSegmenter, segmenterReady } from '../text/segment';
import { buildLyrics, type LyricDoc } from '../lyrics/model';
import { RhythmMap, Signals, analyzeInBackground, isCurrent, type RhythmAnalysis } from '../rhythm';
import { emptyRhythm } from '../rhythm/analyze';
import type { RhythmPreview } from '../rhythm/preview';
import { planCuesFor, recommendMotion, stagePlan, ASPECTS, type ScenePlan } from '../director';
import { planSong, type MapOrigin } from './planner';
import type { SongInfo } from '../director/titles';
import {
  styleFromStored,
  presetStyle,
  normalizeStyle,
  readVisualPreset,
  knobbed,
  isCustom,
  withLook,
  withMotion,
  withSavedMotion,
  pairingStyle,
  motionOf,
  PROJECT_KEYS,
  KNOB_REBUILD,
  REPLAN,
  RECUE,
  LOOK_KEYS,
  PAIRINGS,
  type Style,
  type SavedMotion,
} from '../theme/style';
import { canvasMeasurer, EM } from '../text/metrics';
import { fontStack, ensureFontSoon } from '../text/fonts';
import {
  paletteOf,
  paletteFromImage,
  paletteVinyl,
  paletteForPreset,
  ambientFromImage,
  ambientFromName,
  type Palette,
  type Ambient,
} from '../render/palette';
import { clearGlyphCache } from '../render/glyphs';
import { layoutOf } from '../render/worlds';
import type { AudioLike } from './audio';

export interface SessionSpec {
  preview?: RhythmPreview;
  key: string;
  lyrics: string;
  /** a stored style, or none: `preset` (the cover theme by default) in the cover's colours */
  style?: unknown;
  preset?: string;
  song: SongInfo;
  coverUrl?: string;
  audio?: AudioLike | null;
  analysis?: RhythmAnalysis | null;
  range?: string;
  lshift?: number;
  bpm?: number;
  endLen?: number;
  /** the listener's own word spacing, line by line (lyrics/spacing.ts); the segmenter's everywhere else */
  spacing?: Spacing;
  fade?: boolean;
  /** the frame's aspect, whatever the stored style says ('fill': the view's own, as the player shows it) */
  aspect?: string;
  /** another song's look in place of this one's own (album play: the first song's), for as long as the session lives */
  look?: Partial<Style>;
  /** an instrumental: no words at all in the picture (not even the title as a lyric) */
  instrumental?: boolean;
}
export interface SessionEnv {
  lang: string;
  labels: { composer: string; lyricist: string; artist: string };
  viewAspect: () => number;
  onAnalysis?: (a: RhythmAnalysis) => void;
}
type Img = CanvasImageSource & { width: number; height: number };

/** (the session's own rebuilds, beside the style's REPLAN and RECUE) */
const BUILD = 2,
  RETIME = 8;
/** effects the plan strikes on accents (their cues: director/cues.ts) */
const CUED_FX = new Set(['glass', 'glyph', 'chroma', 'glitch']);
const titleCard = (s: SongInfo) =>
  `[00:00.00]${(s.title || '♪').replace(/[[\]<>#|]/g, ' ')}` +
  (s.artist ? `\n[00:00.00]${s.artist.replace(/[[\]<>#|]/g, ' ')}` : '');
export function loadImage(url: string, signal?: AbortSignal): Promise<HTMLImageElement | null> {
  return new Promise((res) => {
    if (!url || signal?.aborted) return res(null);
    const im = new Image();
    if (!/^data:/.test(url)) im.crossOrigin = 'anonymous';
    im.decoding = 'async';
    const done = (image: HTMLImageElement | null) => {
      im.onload = im.onerror = null;
      signal?.removeEventListener('abort', abort);
      res(image);
    };
    const abort = () => {
      done(null);
      im.removeAttribute('src');
    };
    im.onload = () => done(im);
    im.onerror = () => done(null);
    signal?.addEventListener('abort', abort, { once: true });
    im.src = url;
  });
}

let sessions = 0;
export class Session {
  /** this opening of the song (a song played again is a new one; a replan or a newer rhythm reading is not) */
  readonly serial = ++sessions;
  /** what the views name this showing of the song by: its key and this opening */
  get showing() {
    return this.spec.key + '#' + this.serial;
  }
  spec: SessionSpec;
  style!: Style;
  pal!: Palette;
  ambient!: Ambient;
  cover: Img | null = null;
  coverKey = '';
  private fontsLate = false;
  map!: RhythmMap;
  sig!: Signals;
  doc!: LyricDoc;
  plan!: ScenePlan;
  hasLyrics = false;
  audioStart = 0;
  musicEnd = 0;
  dur = 0;
  endLen = 3.5;
  version = 0; // bumps on every replan (views re-read the plan)
  /** how long opening it took, phase by phase (ms): the cover, the word segmenter, the face, the plan (the latest of each) */
  timings: { cover?: number; segment?: number; font?: number; plan?: number; prepare?: number } = {};
  /** what needs rebuilding before the next frame: REPLAN, BUILD (from the lyrics down), RETIME (the timing only: the
   *  lyric shift, the ending's length — the words as they were), RECUE (the effect cues only) */
  private dirty = 0;
  /** the rebuild under way, if one is (one at a time: edits made meanwhile are taken by the next round) */
  private flushing: Promise<void> | null = null;
  constructor(
    spec: SessionSpec,
    private env: SessionEnv,
  ) {
    this.spec = { ...spec };
  }

  static async open(
    spec: SessionSpec,
    env: SessionEnv,
    {
      signal,
      analyzeAudio = true,
      choose,
      early,
    }: {
      signal?: AbortSignal;
      analyzeAudio?: boolean;
      /** the song's own choices (a look, a theme, a motion style), applied before it is planned */
      choose?: (s: Session) => void;
      /** the words and the colours are there (doc, ambient), the plan not yet: the interface shows them now — the plan
       *  takes most of a second for a long song, and the lyrics and the song's colour waited for it (4.0.0) */
      early?: (s: Session) => void;
    } = {},
  ): Promise<Session> {
    const s = new Session(spec, env);
    const tc = performance.now();
    // (the lyrics' face asked for beside the cover, not after it: the face does not depend on the cover's colours, and
    // a cover from an online source not kept yet can take a while — the build waits for the face again, at once then)
    {
      const font = (spec.style ? styleFromStored(spec.style) : presetStyle(spec.preset || 'cover')).font;
      if (font) void ensureFontSoon(font, (spec.lyrics || '').slice(0, 2000) + spec.song.title, env.lang, 1200);
    }
    s.cover = await loadImage(spec.coverUrl || '', signal);
    signal?.throwIfAborted();
    s.coverKey = spec.coverUrl || '';
    s.timings.cover = performance.now() - tc;
    {
      const id = spec.preset || 'cover';
      s.style = spec.style
        ? styleFromStored(spec.style)
        : { ...presetStyle(id), ...(s.cover ? paletteForPreset(id, s.cover) || {} : {}) };
    }
    if (spec.aspect) s.style.aspect = spec.aspect;
    if (spec.look) {
      s.ownLook = s.lookOf();
      Object.assign(s.style, spec.look);
    }
    s.colors();
    let a = spec.analysis && isCurrent(spec.analysis) ? spec.analysis : null;
    const buf = spec.audio;
    s.libraryAnalysis = !analyzeAudio;
    if (analyzeAudio && !a && buf && buf.getChannelData && !buf.load) {
      a = await analyzeInBackground(buf as AudioBuffer).catch(() => null);
      if (a) env.onAnalysis?.(a);
    }
    s.analysis = a;
    // The words and the map first, the plan once the style is all there: the motion style that fits the song and the
    // song's own choices can change who plans it (a Folia style is never planned by the director: render/worlds.ts),
    // and a plan thrown away straight after was most of the time a new song took.
    await s.build(signal, false);
    signal?.throwIfAborted();
    early?.(s);
    // a song with no style of its own takes the motion style that fits it (director/recommend.ts), not one for all
    if (!spec.style) {
      const rec = s.recommended;
      if (motionOf(s.style) !== rec) s.style = withMotion(s.style, rec);
    }
    choose?.(s);
    // (a choice that changes what the words are made from — a theme's face — reads them again; else only the plan)
    const d = s.dirty;
    s.dirty = 0;
    if (d & BUILD) await s.build(signal);
    else await s.replan(signal);
    signal?.throwIfAborted();
    return s;
  }
  /** Back to what a new song gets: its look (the record for an instrumental, else the cover) and the motion style that fits it. */
  resetStyle() {
    this.applyPreset(this.spec.instrumental ? 'vinyl' : 'cover');
    this.style = withMotion(this.style, this.recommended);
    this.dirty |= BUILD;
  }
  analysis: RhythmAnalysis | null = null;
  private libraryAnalysis = false;
  private missingRhythm: RhythmAnalysis | null = null;
  /** the song's own look while it wears another one (see spec.look): what is kept with the song */
  ownLook: Partial<Style> | null = null;
  lookOf(): Partial<Style> {
    const o: Partial<Record<(typeof LOOK_KEYS)[number], unknown>> = {};
    for (const k of LOOK_KEYS) if (this.style[k] !== undefined) o[k] = this.style[k];
    return o as Partial<Style>;
  }
  /** The style as the song keeps it (its own look, not one it wears for an album). */
  ownStyle(): Style {
    return this.ownLook ? { ...this.style, ...this.ownLook } : this.style;
  }
  get audio() {
    return this.spec.audio ?? null;
  }

  /** Freeze the project's inputs before the next await, keeping the decoded cover and immutable music reading. */
  async exportSnapshot(viewAspect: number, signal?: AbortSignal) {
    const s = new Session(
      {
        ...this.spec,
        song: structuredClone(this.spec.song),
        spacing: structuredClone(this.spec.spacing),
        style: undefined,
        look: undefined,
        preview: undefined,
        analysis: this.analysis,
      },
      { ...this.env, viewAspect: () => viewAspect, onAnalysis: undefined },
    );
    s.style = structuredClone(this.style);
    s.analysis = this.analysis;
    s.libraryAnalysis = this.libraryAnalysis;
    s.cover = this.cover;
    s.coverKey = this.coverKey;
    s.colors();
    await s.build(signal);
    return s;
  }

  /** Everything from the lyrics down: timing, rhythm map, lyric model, plan (`planned` false: all but the plan — the
   *  opening of a song, whose style is not all there yet). */
  async build(signal?: AbortSignal, planned = true) {
    const sp = this.spec,
      r = parseRange(sp.range),
      buf = sp.audio;
    const fileEnd = buf ? (r.b != null ? Math.min(r.b, buf.duration) : buf.duration) : Infinity;
    const parsedLen = isFinite(fileEnd) ? fileEnd - r.a : Infinity;
    let parsed = parse(sp.lyrics || '', r.a, parsedLen);
    this.hasLyrics = parsed.lines.length > 0;
    if (!this.hasLyrics && !sp.instrumental) parsed = parse(titleCard(sp.song), 0);
    // the words: where the segmenter (or the listener) breaks each line — its dictionary waited for a moment the first
    // time (it loads once, in the background); without it the lines break by the browser's own word breaker
    const ts = performance.now();
    if (this.hasLyrics) {
      if (!segmenterReady()) await Promise.race([loadSegmenter(), new Promise((r) => setTimeout(r, 2500))]);
      signal?.throwIfAborted();
      parsed = respace(parsed, sp.spacing);
    }
    // song time 0 is the range start; the lyric shift moves the music under the lyrics (it is in audioStart), so the
    // layout, the beats, the audio and the video stay in agreement
    const text = parsed.lines.map((L) => L.text).join('');
    this.timings.segment = performance.now() - ts;
    const tf = performance.now();
    await ensureFontSoon(this.style.font, text + sp.song.title, this.env.lang, 1200, () => {
      if (signal?.aborted) return;
      this.fontsLate = true;
      this.dirty |= REPLAN;
    });
    signal?.throwIfAborted();
    this.timings.font = performance.now() - tf;
    this.parsed = parsed;
    await this.retime(signal, planned);
  }
  /** From the timing down (the lyric shift, the ending, the rhythm map, the lyric model, the plan) — the words read from
   *  the lyrics as they were: what the timing sliders change, without reading and breaking the lyrics again. */
  private async retime(signal?: AbortSignal, planned = true) {
    const sp = this.spec,
      r = parseRange(sp.range),
      buf = sp.audio,
      parsed = this.parsed!;
    // (all of it made aside and put in place together with its plan: until the plan is ready the picture goes on with
    // the timing, map and plan it has, never a new map under an old plan)
    const audioStart = r.a - (sp.lshift || 0) / 1000,
      endLen = sp.song.album ? 0.05 : Math.min(8, Math.max(2, sp.endLen ?? 3.5));
    const fileEnd = buf ? (r.b != null ? Math.min(r.b, buf.duration) : buf.duration) : Infinity,
      last = parsed.lines[parsed.lines.length - 1];
    const musicEnd = buf ? Math.max(1, fileEnd - audioStart) : last ? (last.stop ?? last.t + 3) + 1.6 : 10,
      dur = musicEnd + endLen;
    if (this.libraryAnalysis && !this.analysis) this.missingRhythm = emptyRhythm(dur + 2, 'unavailable');
    const origin: MapOrigin = this.analysis
      ? { analysis: this.analysis, offset: audioStart }
      : this.missingRhythm
        ? { analysis: this.missingRhythm, offset: audioStart }
        : { grid: [Math.max(40, Math.min(240, sp.bpm || 120)), 0, dur + 2] };
    const map =
      'grid' in origin
        ? RhythmMap.grid(...origin.grid)
        : new RhythmMap(origin.analysis, origin.offset, this.analysis ? undefined : this.spec.preview);
    if (map.repairs.length) console.warn('[rhythm] analysis repaired as read:', map.repairs.join('; '));
    const doc = buildLyrics(parsed, map, musicEnd);
    if (!planned) {
      Object.assign(this, { audioStart, endLen, musicEnd, dur, map, sig: new Signals(map), doc, rec: null });
      return;
    }
    const tp = performance.now();
    const plan = await this.planOf(doc, map, origin, musicEnd, endLen, signal);
    this.timings.plan = performance.now() - tp;
    // (the plan says how long the picture is: the director's ends with the music)
    Object.assign(this, {
      audioStart,
      endLen,
      musicEnd,
      dur: plan.dur,
      map,
      sig: new Signals(map),
      doc,
      plan,
      rec: null,
    });
    this.version++;
  }
  /** The plan for these words and this map, in the style as it is now: the director's (planner.ts: off the page's
   *  thread), or, for a world that lays out its own words, the plan every world shares (stagePlan, made here). */
  private planOf(
    doc: LyricDoc,
    map: RhythmMap,
    origin: MapOrigin,
    musicEnd: number,
    endLen: number,
    signal?: AbortSignal,
  ): Promise<ScenePlan> {
    const fc = fontStack(
      this.style.font,
      doc.lines
        .map((L) => L.text)
        .join('')
        .slice(0, 400),
      this.env.lang,
    );
    const aspect = ASPECTS[this.style.aspect] ?? this.env.viewAspect();
    // the glyph bitmaps are keyed by face: they stay valid across a replan, unless the face itself arrived late (the ones
    // drawn before then are of a stand-in face under the same name)
    if (this.fontsLate) {
      clearGlyphCache();
      this.fontsLate = false;
    }
    // (the director's ending comes within the music — its card just after the last words — so with the song's audio the
    // picture ends with the music; a world of its own, or words without audio, keeps the ending's own length after it)
    const own = layoutOf(this.style) === 'own';
    const input = {
      doc,
      map,
      style: this.style,
      aspect,
      musicEnd,
      endLen: own || !this.spec.audio ? endLen : Math.min(endLen, 0.05),
      song: this.spec.song,
      labels: this.env.labels,
    };
    if (own) return Promise.resolve(stagePlan(input));
    return planSong({ ...input, measure: canvasMeasurer(`${fc.w} ${EM}px ${fc.stack}`) }, origin, signal);
  }
  private get origin(): MapOrigin {
    return this.analysis
      ? { analysis: this.analysis, offset: this.audioStart }
      : this.missingRhythm
        ? { analysis: this.missingRhythm, offset: this.audioStart }
        : { grid: [Math.max(40, Math.min(240, this.spec.bpm || 120)), 0, this.dur + 2] };
  }
  private parsed: ReturnType<typeof parse> | null = null;
  /** A newer reading of the song's rhythm, arriving while it plays (streaming: the song started on a quick reading of
   *  its opening): everything that follows from it — map, signals, lyric timing, plan — is made aside now, and put in
   *  place at once by takeStaged when the engine finds the moment (under a blur, or with a crossfade). */
  staged: {
    analysis: RhythmAnalysis;
    map: RhythmMap;
    sig: Signals;
    doc: LyricDoc;
    plan: ScenePlan;
    dur: number;
  } | null = null;
  async stage(a: RhythmAnalysis, signal?: AbortSignal): Promise<boolean> {
    if (!this.parsed || !isCurrent(a)) return false;
    // (built-in < neural < neural with the drum stem; a reading of the opening carried over the song below any reading
    // of the whole, ranked the same way among themselves: the opening read again with the drums takes the plain one's place)
    const quality = (result?: RhythmAnalysis | null) => {
      if (!result) return -2;
      const rank = result.engine !== 'neural' ? 0 : result.stems === 'drums' || result.stems === 'drumless' ? 2 : 1;
      return result.partial ? -1 + rank / 4 : rank;
    };
    const improves = () => quality(a) > quality(this.staged?.analysis ?? this.analysis);
    if (!improves()) return false;
    const version = this.version;
    const map = new RhythmMap(a, this.audioStart),
      doc = buildLyrics(this.parsed, map, this.musicEnd);
    if (map.repairs.length) console.warn('[rhythm] analysis repaired as read:', map.repairs.join('; '));
    const plan = await this.planOf(
      doc,
      map,
      { analysis: a, offset: this.audioStart },
      this.musicEnd,
      this.endLen,
      signal,
    );
    // (an edit or a newer reading meanwhile has taken over: this one is not wanted any more)
    if (signal?.aborted || !improves() || this.version !== version) return false;
    this.staged = { analysis: a, map, sig: new Signals(map), doc, plan, dur: plan.dur };
    return true;
  }
  /** Put the staged reading in place; returns the session as it was (for the picture to fade from), or null. */
  takeStaged(): Session | null {
    const st = this.staged;
    if (!st) return null;
    this.staged = null;
    const before = Object.assign(Object.create(Object.getPrototypeOf(this)), this) as Session;
    Object.assign(this, st);
    this.spec.preview = undefined;
    this.rec = null;
    this.version++;
    return before;
  }
  async replan(signal?: AbortSignal) {
    const doc = this.doc,
      map = this.map,
      tp = performance.now(),
      plan = await this.planOf(doc, map, this.origin, this.musicEnd, this.endLen, signal);
    this.timings.plan = performance.now() - tp;
    // (a rebuild of the words or the timing meanwhile is newer: it keeps its own)
    if (this.doc !== doc || this.map !== map) return;
    this.plan = plan;
    this.dur = plan.dur;
    this.version++;
  }
  /** The effect cues alone, the rest of the plan as it is (a trigger's sensitivity, an effect struck on accents). */
  private recue() {
    this.plan.cues = planCuesFor(this.plan);
    this.version++;
  } // (the same plan: its glyphs need no baking again)
  colors() {
    this.pal = paletteOf(this.style);
    this.updateAmbient();
  }
  private ambientSource: Img | string | undefined;
  private updateAmbient() {
    const source = this.cover ?? this.spec.song.title;
    if (source === this.ambientSource && this.ambient) return;
    this.ambientSource = source;
    this.ambient = typeof source === 'string' ? ambientFromName(source) : ambientFromImage(source);
  }
  /** Rebuild whatever edits asked for (called by the engine once per frame at most). */
  async flush(): Promise<void> {
    // (one rebuild at a time: a rebuild waits for the segmenter and the face, and every frame asks for one meanwhile —
    // they are all this one; what is edited while it runs is taken by its next round)
    if (this.flushing) return this.flushing;
    // (a round with nothing to wait for — a replan — runs to its end at once, before the promise is even kept: only one
    // still running is kept as the one under way)
    let done = false,
      run: Promise<void> | null = null;
    run = (async () => {
      try {
        while (this.dirty) {
          // (an edit while a newer rhythm waits: it is taken now, under the edit's own rebuild)
          if (this.staged) {
            this.analysis = this.staged.analysis;
            this.staged = null;
            this.dirty |= BUILD;
          }
          const d = this.dirty;
          this.dirty = 0;
          if (d & BUILD) await this.build();
          else if (d & RETIME) await this.retime();
          else if (d & REPLAN) await this.replan();
          else if (d & RECUE) this.recue();
        }
      } finally {
        done = true;
        if (this.flushing === run) this.flushing = null;
      }
    })();
    if (!done) this.flushing = run;
    return run!;
  }
  get needsFlush() {
    return this.dirty !== 0 || !!this.flushing;
  }

  /* ---- edits ---- */
  get custom() {
    return isCustom(this.style);
  }
  setStyle(k: keyof Style | string, v: unknown) {
    // (any knob by its name, as the panes and the project set them)
    const st = this.style as unknown as Record<string, unknown>;
    if (!this.custom && !PROJECT_KEYS.includes(k as string)) return false;
    if (st[k] === v) return true;
    st[k] = v;
    if (!PROJECT_KEYS.includes(k as string)) st.edited = true;
    if (['bg', 'bg2', 'text', 'accent', 'flash'].includes(k as string)) {
      this.colors();
      return true;
    }
    if (
      [
        'vidDark',
        'solidDark',
        'vidBlur',
        'vidDesat',
        'vidFit',
        'coverSize',
        'coverEdge',
        'coverBlur',
        'aa',
        'quality',
      ].includes(k as string)
    )
      return true;
    if (k === 'font') {
      this.dirty |= BUILD;
      return true;
    }
    if (k === 'bgStyle') {
      st.coverEdge ??= 'album';
      st.coverBlur ??= 0;
      st.coverSize ??= 0.6;
    }
    this.dirty |= REPLAN;
    return true;
  }
  /** A knob; `live`: only its look while it is dragged — what it changes in the plan is taken when it is let go (a
   *  second call without live), so dragging never replans at every step. */
  setKnob(k: string, v: number, live = false) {
    if (!this.custom && k !== 'size') return false;
    this.style.k[k] = +v;
    if (k !== 'size') this.style.edited = true;
    this.style.m = knobbed(this.style.m0, this.style.k);
    if (!live) {
      const r = KNOB_REBUILD[k] ?? 0;
      if (r & REPLAN) this.dirty |= REPLAN;
      else if (r & RECUE) this.dirty |= RECUE;
    }
    return true;
  }
  setEffect(id: string, on: boolean) {
    if (!this.custom) return false;
    this.style.fx[id] = !!on;
    this.style.edited = true;
    // (what the plan holds for an effect: the frames are laid out with the words; the shattered glass, the glyph panes, the
    // colour split and the glitch are cues struck on accents)
    if (id === 'frame') this.dirty |= REPLAN;
    else if (CUED_FX.has(id)) this.dirty |= RECUE;
    return true;
  }
  /** An effect's own setting; `live`: only its look while it is dragged (the glyph panes' frequency is a cue: taken
   *  when let go). */
  setEffectParam(id: string, key: string, v: number | string | boolean, live = false) {
    if (!this.custom) return false;
    (this.style.fxp ||= {})[id] = { ...(this.style.fxp?.[id] || {}), [key]: v };
    this.style.edited = true;
    if (!live && id === 'glyph' && key === 'freq') this.dirty |= RECUE;
    return true;
  }
  /** A lyric engine's own setting (render/engines.ts rebuilds the engine from the style when it changes). */
  setEngineParam(id: string, key: string, v: number | string | boolean) {
    if (!this.custom) return false;
    (this.style.engp ||= {})[id] = { ...(this.style.engp?.[id] || {}), [key]: v };
    this.style = { ...this.style };
    this.style.edited = true;
    return true;
  }
  makeCustom() {
    if (this.custom) return;
    this.style = {
      ...JSON.parse(JSON.stringify(this.style)),
      preset: 'custom',
      from: this.style.from || this.style.preset,
      // (one's own theme made from a built-in one is no longer it)
      pairing: undefined,
      id: null,
      name: '',
      edited: false,
    };
    this.style.m = knobbed(this.style.m0, this.style.k);
  }
  applyPreset(id: string) {
    const keep = this.style;
    this.style = presetStyle(id, keep);
    this.style.edited = false;
    if (this.spec.aspect) this.style.aspect = this.spec.aspect;
    if (this.cover) Object.assign(this.style, paletteForPreset(id, this.cover) || {});
    this.colors();
    this.dirty |= BUILD;
  }
  /** A look (外觀: a preset's backdrop, colours — the cover's, for the cover look — typeface and effects), the motion
   *  style and knobs kept. */
  applyLook(id: string) {
    if (!this.custom) return false;
    // (choosing a look is not making a theme of one's own: only a saved theme changed this way is marked as changed —
    // a look picked over a preset stays that look, never "an unsaved custom theme")
    const was = this.style;
    this.style = withLook(was, id);
    this.style.edited = !!was.edited || !!was.id;
    if (this.cover) Object.assign(this.style, paletteForPreset(id, this.cover) || {});
    this.colors();
    this.dirty |= BUILD;
    return true;
  }
  /** A motion style (風格), the look and knobs kept. */
  /** Take a saved custom motion style (我的風格): its motion and knobs, this style's look kept. */
  applySavedMotion(m: SavedMotion, id: string, name: string) {
    if (!this.custom) return false;
    this.style = withSavedMotion(this.style, m, id, name);
    this.style.edited = true;
    this.dirty |= REPLAN;
    return true;
  }
  applyMotion(id: string) {
    if (!this.custom) return false;
    // (a motion style chosen: as with a look, not an edit of its own)
    const was = this.style;
    this.style = withMotion(was, id);
    this.style.edited = !!was.edited || !!was.id;
    this.dirty |= REPLAN;
    return true;
  }
  /** A theme (主題: theme/style.ts PAIRINGS) as it comes: its look's preset — the cover's colours with it — its style,
   *  and a backdrop of its own where it has one (Folia's: without Cadenza's effects). Locked as a look's preset is:
   *  changing it starts one's own theme from it, under a name (4.0.0: it became an unsaved custom copy here, and every
   *  later change went into that copy unasked). */
  applyPairing(id: string) {
    const p = PAIRINGS.find((x) => x.id === id);
    if (!p) return false;
    this.style = pairingStyle(p.id, this.style);
    if (this.spec.aspect) this.style.aspect = this.spec.aspect;
    if (this.cover) Object.assign(this.style, paletteForPreset(p.look, this.cover) || {});
    this.colors();
    this.dirty |= BUILD | REPLAN;
    return true;
  }
  /** The motion style that fits this song best (director/recommend.ts), offered beside the others. */
  get recommended(): string {
    return (this.rec ??= recommendMotion({ doc: this.doc, map: this.map, analysis: this.analysis }));
  }
  private rec: string | null = null;
  applyTheme(stored: unknown, identity?: Pick<Style, 'id' | 'name'>) {
    const snapshot = readVisualPreset(stored);
    if (!snapshot) return false;
    const keep = this.style;
    this.style = normalizeStyle({
      ...snapshot,
      ...identity,
      preset: 'custom',
      aspect: this.spec.aspect || keep.aspect,
      aa: keep.aa,
      edited: false,
    });
    this.colors();
    this.dirty |= BUILD;
    return true;
  }
  coverPalette() {
    if (!this.cover) return;
    Object.assign(this.style, (this.style.bgStyle === 'vinyl' ? paletteVinyl : paletteFromImage)(this.cover));
    this.colors();
  }
  setSong(p: Partial<SongInfo>) {
    this.spec.song = { ...this.spec.song, ...p };
    this.updateAmbient();
    if (!this.hasLyrics) this.dirty |= BUILD;
    else this.dirty |= REPLAN;
  }
  setLyrics(src: string) {
    this.spec.lyrics = src;
    this.dirty |= BUILD;
  }
  /** The listener's word spacing (lyrics/spacing.ts), or none to go back to the segmenter's. */
  setSpacing(sp: Spacing | undefined) {
    this.spec.spacing = sp;
    this.dirty |= BUILD;
  }
  /** The timing: the lyric shift and the ending's length retime what is there; a new range or tempo builds anew. */
  setTiming(p: { lshift?: number; range?: string; endLen?: number; bpm?: number }) {
    Object.assign(this.spec, p);
    this.dirty |= p.range !== undefined || p.bpm !== undefined || !this.parsed ? BUILD : RETIME;
  }
  private coverRequest = 0;
  async setCover(url: string, repaint: boolean) {
    const revision = ++this.coverRequest;
    const image = await loadImage(url);
    if (revision !== this.coverRequest) return;
    this.cover = image;
    this.coverKey = url;
    this.spec.coverUrl = url;
    // (the record theme keeps its own stage, in the new cover's colours; any other becomes the cover theme)
    if (repaint && this.cover) {
      const rec = this.style.bgStyle === 'vinyl';
      if (!rec && this.style.bgStyle !== 'cover' && !this.style.pairing) {
        if (this.custom) this.style.bgStyle = 'cover';
        else this.style = presetStyle('cover', this.style);
      }
      Object.assign(this.style, (rec ? paletteVinyl : paletteFromImage)(this.cover));
    }
    this.colors();
    this.dirty |= repaint ? 1 : 0;
  }
  setAudio(buf: AudioLike | null, analysis: RhythmAnalysis | null) {
    this.spec.audio = buf;
    this.staged = null;
    this.analysis = analysis && isCurrent(analysis) ? analysis : null;
    this.dirty |= BUILD;
  }
  /** The aspect changed (a fill-the-window view resized): the camera and layout depend on it. */
  aspectChanged() {
    if (this.style.aspect === 'fill') this.dirty |= REPLAN;
  }
}
