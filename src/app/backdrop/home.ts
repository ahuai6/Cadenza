/* The glue between the library and the backdrop behind the classic interface (docs/design/new-ui.md, 二 and 三): which
   covers there are, which are decoded and where each lies — the collage while they are too few to fill the window, the
   drifting plane once they are not — and the theme's ground, the song's colour and the glass. The renderer
   (render/home) draws what this hands it; it draws only while something moves, never while the window is hidden or the
   playing page covers it. */
import {
  HomeRenderer,
  MAX_BLOBS,
  MAX_BLOCKS,
  COVER_TEX,
  COVER_LAYERS,
  gridFor,
  collage,
  windowCells,
  planeCells,
  seenArea,
  readyArea,
  driftVelocity,
  PlaneCovers,
  type HomeFrame,
  type HomeTile,
  type Rgb,
  type Span,
  type Grid,
} from '../../engine';
import { hashStr, mulberry32 } from '../../core/rng';
import { coverUrl, pictureUrl } from '../bridge';
import { hsl, toHsl } from '../../core/color';

/** the covers' scale about the view's centre: a little smaller than the window, as if further away */
const DEPTH_SCALE = 0.94;
/** The poster wall's zoom (5.0.3, the listener: the wheel on a computer, two fingers on a phone): how near the covers
 *  can be brought and how far sent (1: as they are laid), and how quickly the view follows what is asked (s). Off the
 *  wall the view eases back to 1. */
const WALL_ZOOM_MIN = 0.55;
const WALL_ZOOM_MAX = 2.4;
const ZOOM_TAU_S = 0.12;
/** a cover's fade as it first appears in the collage (ms) */
const TILE_FADE_MS = 600;
/** the cross-fade when the collage gives way to the drifting plane, or back (ms) */
const MODE_FADE_MS = 1200;
/** the song's colour fading in or to another song's (ms) */
const HALO_FADE_MS = 1200;
/* A song playing (docs/design/new-ui.md, 三): the covers blur deeper and melt into one (MELT_S), then part into lights
   of the cover's colours (PART_S) that turn slowly round the centre with the beat, swell a little on each and brighten
   with the music. Paused, stopped or loading, the lights stay, dimmed and a little smaller, and hold still. No song at
   all, it all goes back the way it came. */
const MELT_S = 1.2;
const PART_S = 1.4;
/* The poster wall over the lights (the listener, 2026-12-11): the lights are the covers melted, so opening it plays the
   melt backwards — the lights gather back into one, the one clears into the covers — and only then does the glass go
   and the view tilt; closing it, the glass comes back and the view lies flat, and from halfway the covers melt and part
   into the lights again, as when a song starts. Backwards it goes this much faster than forwards. */
const WALL_GATHER_RATE = 2;
/** how far the glass has come back (1 - wall progress) before the covers melt again, closing the poster wall */
const WALL_MELT_AT = 0.5;
/** the lights while the song does not play: their strength, and their size */
const REST_DIM = 0.65;
const REST_SCALE = 0.9;
/** the music's level as the lights take it: seconds to most of a change */
const LEVEL_EASE_S = 0.35;
/** the beat's pulse on the lights: how quickly it comes (s) and goes */
const BEAT_RISE_S = 0.03;
const BEAT_FALL_S = 0.16;
/** how quickly the lights dim or come back (seconds to most of the way, an exponential ease) */
const DIM_TAU_S = 0.2;
/** Between two songs (the next one loading, or the last one just ended) the lights hold as they are — a change of song
 *  is not a pause, and they shrank and grew again with each (the listener, 2026-12-11) —; still between after this
 *  long, they rest as for a pause (ms). */
const BETWEEN_HOLD_MS = 1500;
/** one turn of the lights round the centre, in beats (the player bar's colours turned as slowly, 4.0.0) */
const TURN_BEATS = 32;
/** the most of a turn taken between two ticks: two beats (more is a jump in the song, not music played) */
const MAX_TURN_STEP = 2 / TURN_BEATS;
/** the pointer's parallax (desktop): how far the covers and the lights move at most (CSS px), and how quickly */
const PARALLAX_COVERS = 14;
const PARALLAX_LIGHTS = 22;
const PARALLAX_TAU_S = 0.35;
/** the glass and the lights going, or coming back, as the poster wall opens or closes (ms) */
const WALL_FADE_MS = 600;
/** The poster wall's view: tilted onto the covers as it opens, its top going away and its right a little — the covers
 *  read as a wall in a room (the listener, 2026-12-11). Radians; the eye's distance a share of the window's larger side.
 *  The tilt follows the glass going (the same eased progress), so nothing changes at once either way. */
const TILT_PITCH = 0.36,
  TILT_YAW = 0.16,
  TILT_DIST = 1.25;
/** The tilt's own motion: a critically damped spring after the wall's state (rad/s), so it starts slowly, settles
 *  softly and turns back from wherever it is if the wall is left halfway — the glass's even progress made it read as
 *  linear (the listener, 2026-12-11). About 0.9 s to settle. */
const TILT_OMEGA = 6.2;
/** the wall's stars over the ground (the listener, 2026-12-11): how far they move with the view, as a far layer */
const STAR_PARALLAX = 0.12;
/** how much more than the window the tilted view sees of the covers, each side, at the full tilt (a share of it) */
const TILT_REACH = 0.45;
/** how long after a scroll, a transition or an animation in the page the backdrop follows its blocks every frame (ms):
 *  their frost is drawn here and has to keep to them as they move or fade */
const FOLLOW_MS = 450;
/** how long the blocks found on the page are kept while nothing in it moves (ms): each finding reads every block's box
 *  and its own and its parents' opacity, and the lights redraw thirty times a second while a song plays */
const BLOCKS_KEEP_MS = 500;
/** at most this many frames a second (the covers move slowly, and are blurred) */
const FPS = 30;
/** covers decoded at once */
const DECODING = 4;
/** the drifting plane is shown once this many covers are decoded (or all there are), so it opens varied */
const PLANE_FIRST = 16;
/** … or after this long, with what there is (ms) */
const PLANE_WAIT_MS = 2500;
/** covers kept decoded for the plane: its deal is decoded ahead up to this many, so a cell coming into view always has
 *  a variety to take from */
const PLANE_POOL = COVER_LAYERS - 32;
/** a frame's step is never counted longer than this (ms): back from a stall, the plane does not jump */
const STEP_MAX_MS = 100;

/** how far the glass frosts the covers (0..1): lightly — the covers are seen through it, the material still felt (the
 *  listener, 2026-12-10) */
const GLASS_BLUR = 0.35;
/** The theme's ground and glass. A clear glass leaves the brightness free over a wide range: the interface's text reads
 *  on its acrylic blocks (tokens.css), which carry the contrast; the bounds keep only the glass itself from going to a
 *  cover's extremes — on light, never darker than 0.4 relative luminance; on dark, never brighter than 0.09. */
const THEMES: Record<'light' | 'dark', Pick<HomeFrame, 'ground' | 'tint' | 'tintAmount' | 'luminance' | 'grain'>> = {
  light: { ground: [1, 1, 1], tint: [1, 1, 1], tintAmount: 0.2, luminance: [0.4, 1], grain: 0.026 },
  dark: {
    ground: [14 / 255, 14 / 255, 14 / 255],
    tint: [14 / 255, 14 / 255, 14 / 255],
    tintAmount: 0.3,
    luminance: [0, 0.09],
    grain: 0.02,
  },
};

export interface CoverItem {
  key: string;
  /** a favourite or one of the most played: two cells by two in the collage */
  big: boolean;
  /** the album it is the cover of (the library's key, its name and artist), for the poster wall */
  album?: { key: string; name: string; artist: string };
}
/** the poster wall's way of laying the covers: as the window chooses (the collage until they fill it), or either */
export type WallMode = 'auto' | 'collage' | 'drift';
/** a cover where it is drawn (window CSS px), for the poster wall's own pictures over it */
/** the view's tilt (HomeFrame.tilt): the wall's pictures take it as a CSS transform */
export type Tilt = { pitch: number; yaw: number; dist: number };
/** the poster wall as drawn now: its view's tilt, and how far the covers' own pictures are shown over them (0..1: from
 *  halfway through the glass going, so they come over covers already clear) */
export type WallView = { tilt: Tilt; sharp: number };
export interface WallTile {
  /** the place it is drawn in, the same from frame to frame (a cover may be drawn in more than one) */
  id: string;
  item: CoverItem;
  x: number;
  y: number;
  side: number;
  alpha: number;
}
export interface HomeView {
  /** the window (CSS px) */
  w: number;
  h: number;
  /** the part on the right the player bar takes (CSS px): the covers' centre is the middle of what is left */
  end: number;
  /** a phone held upright: the centre is above the bars at the foot */
  portraitPhone: boolean;
  /** the brand's mark, where the song's colour spreads from (CSS px), if it is shown */
  mark: { x: number; y: number } | null;
}
export interface HomeState {
  theme: 'light' | 'dark';
  /** the song's colour (0..255 RGB), or none */
  songColor: readonly number[] | null;
  /** whether things may move: off with the lite picture or reduced motion */
  moving: boolean;
  /** whether it is seen at all (the window shown, the playing page not over it) */
  shown: boolean;
  /** a song is chosen; it is playing (not paused, stopped or loading) */
  song: boolean;
  playing: boolean;
  /** between two songs: the next one loading, or the last one just ended (the lights hold) */
  between: boolean;
  /** the song's cover's colours (0..255 RGB), the lights' */
  palette: readonly (readonly number[])[];
  /** the pointer follows: the covers and the lights lean with it (a desktop's mouse) */
  parallax: boolean;
}

interface Slot {
  layer: number;
  /** the frame it was last drawn in */
  used: number;
  ready: boolean;
  /** when it was decoded (ms), for its fade in the collage */
  at: number;
}

export class HomeBackdrop {
  private r: HomeRenderer;
  private covers: CoverItem[] = [];
  private slots = new Map<string, Slot>();
  private freeLayers: number[] = Array.from({ length: COVER_LAYERS }, (_, i) => COVER_LAYERS - 1 - i);
  private failed = new Set<string>();
  private wanted: string[] = [];
  private decoding = 0;
  private view: HomeView = { w: 1, h: 1, end: 0, portraitPhone: false, mark: null };
  private state: HomeState = {
    theme: 'light',
    songColor: null,
    moving: true,
    shown: true,
    song: false,
    playing: false,
    between: false,
    palette: [],
    parallax: false,
  };
  /** how far along the melt and the parting it is (s, 0..MELT_S + PART_S): forward once a song has played, back with
   *  none chosen */
  private melt = 0;
  /** a song has played since one was chosen: the covers melt from then on, and stay melted through its pauses */
  private engaged = false;
  /** the lights' strength and size now (eased to the song playing or not), their turn, the beat's pulse, the music's
   *  level */
  private dim = REST_DIM;
  /** since when the song has been between two (ms; 0: it is not) */
  private betweenSince = 0;
  /** the tilt's spring: where it is (0..1 of the full tilt) and how fast it moves */
  private tiltK = 0;
  /** the lights' inner flow's own clock (s): quicker with the music while it plays, slow while it rests, still with no
   *  motion allowed */
  private flowT = 0;
  private tiltV = 0;
  private turn = 0;
  private lastBeats: number | null = null;
  private pulse = 0;
  private level = 0;
  /** the level and the beat as the lights show them: eased, and held between two songs (the engine's readings drop to
   *  nothing while the next loads, and the lights dimmed and shrank a moment at each change of song) */
  private levelNow = 0;
  private beatNow = 0;
  private lights: { from: Rgb[]; to: Rgb[]; t0: number } = { from: [], to: [], t0: 0 };
  /** the pointer (-1..1 from the window's middle), and the lean that follows it */
  private aim = { x: 0, y: 0 };
  private lean = { x: 0, y: 0 };
  private grid: Grid = gridFor(1, 1);
  private mode: 'collage' | 'drift' = 'collage';
  private placed: ReturnType<typeof collage>['placed'] = [];
  private plane: PlaneCovers | null = null;
  private deal: number[] = [];
  /** when the plane was first shown, or 0 while it waits for its first covers */
  private planeShown = 0;
  private planeAsked = 0;
  /** what the plane was dealt from (the covers and the cell), to keep it while they are the same */
  private planeSig = '';
  private cam = { x: 0, y: 0 };
  /** the poster wall: shown or not, its way of laying, how far the glass has gone (0..1), where the collage was moved,
   *  and who is told where the covers are drawn */
  private wall = { on: false, mode: 'auto' as WallMode, k: 0, held: false };
  private pan = { x: 0, y: 0 };
  /** the poster wall's zoom now and as asked, and the point (window CSS px) that stays put as it changes */
  private zoom = 1;
  private zoomAim = 1;
  private zoomAt = { x: 0, y: 0 };
  private tileItems: CoverItem[] = [];
  private tileIds: string[] = [];
  private tileListeners = new Set<(tiles: WallTile[], view: WallView) => void>();
  /** told once, the first time a frame has every cover it shows decoded (the startup mask clears then) */
  private settledListeners = new Set<() => void>();
  /** the covers in view this frame whose pictures were not ready */
  private missed = 0;
  private fadeFrom: { tiles: HomeTile[]; t0: number } | null = null;
  private halo: { from: Rgb; to: Rgb; t0: number; alpha0: number; alpha1: number } | null = null;
  private frameNo = 0;
  private raf = 0;
  private lastStep = 0;
  private lastDraw = 0;
  private dirty = true;
  private gone = false;
  /** until when the page's blocks are followed every frame (something in the page moves or fades) */
  private followUntil = 0;
  /** the blocks last found, when, and for which glass */
  private blocksKept: { at: number; open: number; list: HomeFrame['blocks'] } = { at: -Infinity, open: -1, list: [] };
  private readonly follow = () => {
    this.followUntil = performance.now() + FOLLOW_MS;
    this.wake();
  };
  private static readonly FOLLOWED = ['scroll', 'transitionrun', 'transitionend', 'animationstart', 'animationend'];

  constructor(canvas: HTMLCanvasElement) {
    for (const e of HomeBackdrop.FOLLOWED) document.addEventListener(e, this.follow, { capture: true, passive: true });
    this.r = new HomeRenderer(canvas, () => {
      // (the GPU came back from a loss: every cover is sent again)
      for (const s of this.slots.values()) s.ready = false;
      this.slots.clear();
      this.freeLayers = Array.from({ length: COVER_LAYERS }, (_, i) => COVER_LAYERS - 1 - i);
      this.relayout();
    });
  }

  /** the library's covers, in the order they are laid */
  setCovers(items: CoverItem[]) {
    const same =
      items.length === this.covers.length &&
      items.every((c, i) => c.key === this.covers[i].key && c.big === this.covers[i].big);
    if (same) return;
    this.covers = items;
    this.relayout();
  }
  setView(v: HomeView) {
    const sized =
      v.w !== this.view.w ||
      v.h !== this.view.h ||
      v.end !== this.view.end ||
      v.portraitPhone !== this.view.portraitPhone;
    this.view = v;
    this.r.resize(v.w, v.h, Math.min(1.5, window.devicePixelRatio || 1));
    if (sized) {
      this.relayout();
      // (the page's blocks moved with the window)
      this.followUntil = performance.now() + FOLLOW_MS;
    }
    this.wake();
  }
  setState(s: HomeState) {
    const prev = this.state;
    this.state = s;
    if (s.songColor !== prev.songColor || s.theme !== prev.theme) this.haloTo(s.songColor, s.theme !== prev.theme);
    if (!s.song) this.engaged = false;
    else if (s.playing) this.engaged = true;
    if (!s.between) this.betweenSince = 0;
    else if (!prev.between) this.betweenSince = performance.now();
    if (s.palette !== prev.palette && s.palette.length) {
      const now = performance.now();
      // (both as many as the lights, each light's colour going from its own before to its own after: with palettes of
      // different lengths, the light past the shorter one's end took another's colour the moment the change began — a
      // flash at each change of song; the listener, 2026-12-11)
      this.lights = {
        from: spread(this.lightsNow(now), MAX_BLOBS),
        to: spread(
          s.palette.map((c) => lightColor(c)),
          MAX_BLOBS,
        ),
        t0: now,
      };
    }
    if (!s.parallax) this.aim = { x: 0, y: 0 };
    // (seen again — the playing page going back, the window shown: already leaning where the pointer is, not turning
    // there only then)
    if (s.shown && !prev.shown) {
      this.lean = { ...this.aim };
      this.settle();
    }
    this.wake();
  }
  /** Seen again after being unseen: what moves towards a state over time is already there. Nothing is drawn while it is
   *  unseen, so the melt stood where the playing page covered it — often before it began, the song chosen and the page
   *  opened at once — and played out after the page went back: the covers sharp for a moment, then melting (the
   *  listener saw a cover flash in the background as the page closed, 2026-12-11). */
  private settle() {
    this.melt = this.meltTarget();
    if (!this.state.between) this.dim = this.state.playing ? 1 : REST_DIM;
    this.lastStep = 0;
  }
  /** where the melt goes: forward once a song has played, back with none and for the poster wall (until its glass is
   *  half back) */
  private meltTarget() {
    return this.engaged && !this.wall.on && this.wall.k <= WALL_MELT_AT ? MELT_S + PART_S : 0;
  }
  /** The song's beat and level, as the engine ticks while it plays (the beats played so far; the pulse on each event,
   *  0..1; the music's level, 0..1). */
  setRhythm(beats: number, pulse: number, level: number) {
    const turn = beats / TURN_BEATS,
      step = this.lastBeats === null ? 0 : turn - this.lastBeats / TURN_BEATS;
    this.lastBeats = beats;
    if (step > 0 && step < MAX_TURN_STEP) this.turn += step;
    this.pulse = pulse;
    this.level = level;
  }
  /** The poster wall over the covers: the glass and the song's lights go, and the covers are laid its way. */
  setWall(on: boolean, mode: WallMode) {
    const was = this.wall;
    this.wall = { ...was, on, mode };
    // (the view stays where it was, both ways: the wall is the same covers seen without the glass — the listener,
    // 2026-12-11: it was set back to the centre, and the drifting plane dealt again, a jump each way)
    if (mode !== was.mode || on !== was.on) this.relayout();
    this.wake();
  }
  /** Held by a hand on the poster wall (a drag): the drifting view waits for it. */
  hold(on: boolean) {
    this.wall.held = on;
    this.wake();
  }
  /** Moved by a hand on the poster wall (window CSS px, the way the covers move: they keep under the hand at any
   *  zoom). */
  panBy(dx: number, dy: number) {
    const k = DEPTH_SCALE * this.zoom;
    this.shiftPlane(dx / k, dy / k);
  }
  /** Brought nearer (k above 1) or sent further (below 1) on the poster wall, about (x, y) in window CSS px. */
  zoomBy(k: number, x: number, y: number) {
    if (!Number.isFinite(k) || k <= 0) return;
    this.zoomAim = Math.max(WALL_ZOOM_MIN, Math.min(WALL_ZOOM_MAX, this.zoomAim * k));
    this.zoomAt = { x, y };
    this.wake();
  }
  /** The covers' plane moved by (dx, dy) in its own units. */
  private shiftPlane(dx: number, dy: number) {
    if (this.mode === 'drift') {
      this.cam.x -= dx;
      this.cam.y -= dy;
    } else {
      // (the collage stays in reach: never further than its own extent from the centre)
      const g = this.grid,
        far = Math.ceil(Math.sqrt(this.placed.length + 1)) * g.pitch;
      this.pan.x = Math.max(-far, Math.min(far, this.pan.x + dx));
      this.pan.y = Math.max(-far, Math.min(far, this.pan.y + dy));
    }
    this.dirty = true;
    this.wake();
  }
  /** Where the covers are drawn, each frame drawn while anyone listens (the poster wall). */
  /** Told once, the first frame drawn with every cover in view on it (none told if it never is). */
  onSettled(f: () => void) {
    this.settledListeners.add(f);
    return () => void this.settledListeners.delete(f);
  }
  onTiles(f: (tiles: WallTile[], view: WallView) => void) {
    this.tileListeners.add(f);
    this.dirty = true;
    this.wake();
    return () => void this.tileListeners.delete(f);
  }
  /** The pointer, in the window (CSS px): the covers and the lights lean towards it a little. */
  setPointer(x: number, y: number) {
    if (!this.state.parallax) return;
    this.aim = { x: (x / Math.max(1, this.view.w)) * 2 - 1, y: (y / Math.max(1, this.view.h)) * 2 - 1 };
    // (unseen — under the playing page —: the lean keeps to the pointer at once, nothing drawn, so the covers lie where
    // the pointer is as the page goes back over them; the listener, 2026-12-11)
    if (!this.state.shown) this.lean = { ...this.aim };
    this.wake();
  }

  /* ---------- where the covers lie ---------- */

  private usable(): CoverItem[] {
    return this.failed.size ? this.covers.filter((c) => !this.failed.has(c.key)) : this.covers;
  }
  /** the part of the window the covers are centred in (CSS px), and that centre */
  private area() {
    const { w, h, end, portraitPhone } = this.view,
      aw = Math.max(1, w - end),
      // (upright on a phone the bars along the foot take about a tenth: the centre is the middle of what is above)
      ah = portraitPhone ? h * 0.88 : h;
    return { aw, ah, anchor: { x: aw / 2, y: ah / 2 } };
  }
  private relayout() {
    const { aw, ah, anchor } = this.area(),
      list = this.usable();
    this.grid = gridFor(aw, ah);
    // (the poster wall's collage lays every cover, round the centre, as far as they reach: it is moved by hand)
    const wallCollage = this.wall.on && this.wall.mode === 'collage';
    const need = wallCollage ? allCells(list, aw / ah) : windowCells(this.view.w, this.view.h, anchor, this.grid);
    const spans: Span[] = list.map((c) => (c.big ? 2 : 1));
    const laid = collage(spans, aw / ah, need);
    const forced = this.wall.on && this.wall.mode !== 'auto' ? this.wall.mode : null,
      mode = forced ?? (laid.full ? 'drift' : 'collage');
    if (mode !== this.mode && this.frameNo > 0)
      this.fadeFrom = { tiles: this.tilesNow(performance.now()), t0: performance.now() };
    this.mode = mode;
    this.placed = laid.placed;
    // (the same covers drifting on the same grid keep their plane: the cells as they were, nothing dealt again or faded
    // in anew — entering or leaving the poster wall, a resize that keeps the cell)
    const sig = list.map((c) => c.key).join('|') + '#' + this.grid.cell;
    if (mode === 'drift' && this.plane && this.planeSig === sig) {
      this.dirty = true;
      this.wake();
      return;
    }
    this.planeSig = mode === 'drift' ? sig : '';
    if (mode === 'drift') {
      const rand = mulberry32(hashStr(list.map((c) => c.key).join('|')) ^ list.length);
      const deal = list.map((_, i) => i);
      for (let i = deal.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [deal[i], deal[j]] = [deal[j], deal[i]];
      }
      this.plane = new PlaneCovers(list.length, deal);
      this.deal = deal;
      this.planeShown = 0;
      this.planeAsked = performance.now();
    } else this.plane = null;
    this.dirty = true;
    this.wake();
  }

  /** Where each cover is now (window CSS px), as tiles to draw; asks for the ones not decoded yet. */
  private tilesNow(now: number): HomeTile[] {
    const list = this.usable(),
      g = this.grid,
      { w, h } = this.view,
      out: HomeTile[] = [],
      want: string[] = [],
      items: CoverItem[] = [],
      ids: string[] = [];
    // (all of it a little smaller about the window's centre: further away)
    const cx = w / 2,
      cy = h / 2,
      // (the tilted view sees further than the window: the far side's covers drawn too)
      reach = TILT_REACH * Math.max(0, Math.min(1, this.tiltK)),
      // (sent further on the poster wall, the view takes in more of the plane: its edges drawn too)
      depth = DEPTH_SCALE * this.zoom,
      mw = w * reach + Math.max(0, (w / depth - w) / 2),
      mh = h * reach + Math.max(0, (h / depth - h) / 2),
      lx = -this.lean.x * PARALLAX_COVERS,
      ly = -this.lean.y * PARALLAX_COVERS,
      place = (x: number, y: number, side: number, c: CoverItem, alpha: number, id: string) => {
        const key = c.key;
        const sx = cx + (x - cx) * depth + lx,
          sy = cy + (y - cy) * depth + ly,
          ss = side * depth;
        if (sx + ss < -mw || sy + ss < -mh || sx > w + mw || sy > h + mh) return;
        const slot = this.slots.get(key);
        if (!slot?.ready) {
          want.push(key);
          this.missed++;
          return;
        }
        slot.used = this.frameNo;
        out.push({ x: sx, y: sy, side: ss, layer: slot.layer, alpha });
        items.push(c);
        ids.push(id);
      };
    if (this.mode === 'collage') {
      const { anchor } = this.area();
      for (const p of this.placed) {
        const c = list[p.item];
        if (!c) continue;
        const side = p.span * g.cell + (p.span - 1) * (g.pitch - g.cell),
          slot = this.slots.get(c.key),
          a = slot?.ready ? Math.min(1, (now - slot.at) / TILE_FADE_MS) : 0;
        place(
          anchor.x + p.c * g.pitch - g.cell / 2 + this.pan.x,
          anchor.y + p.r * g.pitch - g.cell / 2 + this.pan.y,
          side,
          c,
          a,
          'p' + p.item,
        );
      }
    } else if (this.plane) {
      const ready = (i: number) => !!list[i] && !!this.slots.get(list[i].key)?.ready;
      // the deal decoded ahead, a few at a time, up to the pool: the cells take the ones decoded first, and without this
      // the first few decoded would be the only ones ever taken
      let have = 0;
      for (const s of this.slots.values()) if (s.ready) have++;
      if (have + this.wanted.length + this.decoding < Math.min(list.length, PLANE_POOL))
        for (let k = 0, n = 0; k < this.deal.length && n < DECODING * 2; k++) {
          const c = list[this.deal[k]];
          if (c && !this.slots.get(c.key)?.ready && !this.failed.has(c.key) && !this.wanted.includes(c.key)) {
            want.push(c.key);
            n++;
          }
        }
      // (shown once it has enough to be varied: before that, the ground and the glass alone)
      if (!this.planeShown) {
        if (have < Math.min(list.length, PLANE_FIRST) && now - this.planeAsked < PLANE_WAIT_MS) {
          this.ask(want);
          this.tileItems = items;
          this.tileIds = ids;
          return out;
        }
        this.planeShown = now;
      }
      const shownFor = Math.min(1, (now - this.planeShown) / TILE_FADE_MS);
      const far = { x: this.cam.x - mw, y: this.cam.y - mh },
        ahead = planeCells(readyArea(far, w + 2 * mw, h + 2 * mh, g), g);
      this.plane.prepare(ahead, ready);
      const seen = planeCells(seenArea(far, w + 2 * mw, h + 2 * mh, g), g);
      this.plane.settle(seen, ready);
      // (the ones coming are decoded before they are seen)
      for (const { c, r } of ahead) {
        const i = this.plane.get(c, r);
        if (i !== undefined && list[i] && !this.slots.get(list[i].key)?.ready) want.push(list[i].key);
      }
      for (const cell of seen) {
        const i = this.plane.get(cell.c, cell.r);
        if (i === undefined || !list[i]) continue;
        place(cell.x - this.cam.x, cell.y - this.cam.y, g.cell, list[i], shownFor, cell.c + ',' + cell.r);
      }
    }
    this.ask(want);
    this.tileItems = items;
    this.tileIds = ids;
    return out;
  }

  /* ---------- decoding the covers ---------- */

  private ask(keys: string[]) {
    if (!keys.length) return;
    const seen = new Set(this.wanted);
    for (const k of keys) if (!seen.has(k) && !this.failed.has(k)) this.wanted.push(k), seen.add(k);
    this.pump();
  }
  private pump() {
    while (this.decoding < DECODING && this.wanted.length && !this.gone) {
      const key = this.wanted.shift()!;
      if (this.slots.get(key)?.ready) continue;
      this.decoding++;
      void decode(key)
        .then((bmp) => {
          if (this.gone) return bmp.close();
          const slot = this.slotFor(key);
          if (!slot) return bmp.close();
          this.r.upload(slot.layer, bmp);
          bmp.close();
          slot.ready = true;
          slot.at = performance.now();
          this.dirty = true;
          this.wake();
        })
        .catch(() => {
          this.failed.add(key);
          // (a cover that cannot be read leaves the collage, rather than leaving a hole in it)
          if (this.mode === 'collage') this.relayout();
        })
        .finally(() => {
          this.decoding--;
          this.pump();
        });
    }
  }
  /** a texture layer for a cover: a free one, or the one drawn longest ago (not in this frame) */
  private slotFor(key: string): Slot | null {
    const had = this.slots.get(key);
    if (had) return had;
    let layer = this.freeLayers.pop();
    if (layer === undefined) {
      let oldest: [string, Slot] | null = null;
      for (const e of this.slots)
        if (e[1].used < this.frameNo - 1 && (!oldest || e[1].used < oldest[1].used)) oldest = e;
      if (!oldest) return null;
      this.slots.delete(oldest[0]);
      layer = oldest[1].layer;
    }
    const slot: Slot = { layer, used: this.frameNo, ready: false, at: 0 };
    this.slots.set(key, slot);
    return slot;
  }

  /* ---------- the song's colour ---------- */

  private haloTo(c: readonly number[] | null, instant: boolean) {
    const now = performance.now(),
      cur = this.haloNow(now),
      dark = this.state.theme === 'dark';
    const to: Rgb | null = c ? haloColor(c, dark) : null;
    const alpha = to ? (dark ? 0.15 : 0.3) : 0;
    this.halo = {
      from: cur?.color ?? to ?? [0, 0, 0],
      to: to ?? cur?.color ?? [0, 0, 0],
      t0: instant ? now - HALO_FADE_MS : now,
      alpha0: instant ? alpha : (cur?.alpha ?? 0),
      alpha1: alpha,
    };
  }
  private haloNow(now: number): { color: Rgb; alpha: number } | null {
    const h = this.halo;
    if (!h) return null;
    const k = ease(Math.min(1, (now - h.t0) / HALO_FADE_MS));
    return {
      color: [mix(h.from[0], h.to[0], k), mix(h.from[1], h.to[1], k), mix(h.from[2], h.to[2], k)],
      alpha: mix(h.alpha0, h.alpha1, k),
    };
  }

  /* ---------- frames ---------- */

  /** Draw again soon (something changed). */
  wake() {
    if (this.gone || this.raf || !this.state.shown) return;
    this.raf = requestAnimationFrame(this.tick);
  }
  private readonly tick = (now: number) => {
    this.raf = 0;
    if (this.gone || !this.state.shown) return;
    const step = Math.min(STEP_MAX_MS, this.lastStep ? now - this.lastStep : 0);
    this.lastStep = now;
    // the view travels over the drifting plane
    const dt = step / 1000;
    if (!this.state.between) {
      const on = this.state.playing;
      this.levelNow += ((on ? this.level : 0) - this.levelNow) * (1 - Math.exp(-dt / LEVEL_EASE_S));
      const to = on ? this.pulse : 0;
      this.beatNow += (to - this.beatNow) * (1 - Math.exp(-dt / (to > this.beatNow ? BEAT_RISE_S : BEAT_FALL_S)));
    }
    // the melt goes forward once a song has played, back with none — and back, faster, for the poster wall, which shows
    // the covers themselves; it goes forward again only once the wall's glass is half back. The lights dim while the
    // song does not play.
    const meltTo = this.meltTarget(),
      melting = this.melt !== meltTo;
    if (melting)
      this.melt =
        meltTo > this.melt
          ? Math.min(meltTo, this.melt + (dt || 1 / 60))
          : Math.max(meltTo, this.melt - (dt || 1 / 60) * (this.wall.on ? WALL_GATHER_RATE : 1));
    const holding = this.state.between && this.betweenSince && now - this.betweenSince < BETWEEN_HOLD_MS,
      dimTo = this.state.playing ? 1 : holding ? this.dim : REST_DIM,
      dimming = Math.abs(this.dim - dimTo) > 0.002 || !!holding;
    this.dim = dimming ? dimTo + (this.dim - dimTo) * Math.exp(-dt / DIM_TAU_S) : dimTo;
    const leaning = Math.abs(this.lean.x - this.aim.x) + Math.abs(this.lean.y - this.aim.y) > 0.002;
    if (leaning) {
      const k = 1 - Math.exp(-dt / PARALLAX_TAU_S);
      this.lean.x += (this.aim.x - this.lean.x) * k;
      this.lean.y += (this.aim.y - this.lean.y) * k;
    }
    // the poster wall's zoom, eased to what was asked (to 1 off the wall), the point asked about held where it is
    const zoomTo = this.wall.on ? this.zoomAim : 1,
      zooming = this.zoom !== zoomTo;
    if (zooming) {
      const z0 = this.zoom,
        z1 = zoomTo + (z0 - zoomTo) * Math.exp(-(dt || 1 / 60) / ZOOM_TAU_S);
      this.zoom = Math.abs(z1 - zoomTo) < 0.0005 ? zoomTo : z1;
      const { w, h } = this.view,
        ax = this.wall.on ? this.zoomAt.x - w / 2 : 0,
        ay = this.wall.on ? this.zoomAt.y - h / 2 : 0;
      this.shiftPlane(
        ax / (DEPTH_SCALE * this.zoom) - ax / (DEPTH_SCALE * z0),
        ay / (DEPTH_SCALE * this.zoom) - ay / (DEPTH_SCALE * z0),
      );
    }
    // (opening, the glass waits for the lights to have gathered back into the covers)
    const wallTo = this.wall.on && this.melt <= 0 ? 1 : this.wall.on ? this.wall.k : 0,
      walling = this.wall.k !== wallTo;
    if (walling) {
      const d = (dt || 1 / 60) / (WALL_FADE_MS / 1000);
      this.wall.k = wallTo > this.wall.k ? Math.min(1, this.wall.k + d) : Math.max(0, this.wall.k - d);
    }
    // (the tilt: towards full once the glass has begun to go, back as soon as the wall is left)
    const tiltTo = this.wall.on && this.wall.k > 0 ? 1 : 0,
      tilting = Math.abs(this.tiltK - tiltTo) > 0.0005 || Math.abs(this.tiltV) > 0.0005;
    if (tilting) {
      const h = dt || 1 / 60,
        a = -TILT_OMEGA * TILT_OMEGA * (this.tiltK - tiltTo) - 2 * TILT_OMEGA * this.tiltV;
      this.tiltV += a * h;
      this.tiltK = Math.max(-0.05, Math.min(1.05, this.tiltK + this.tiltV * h));
    } else {
      this.tiltK = tiltTo;
      this.tiltV = 0;
    }
    // (the wall's stars twinkle while it is seen)
    const twinkling = this.wall.k > 0 && this.state.moving;
    // (the lights move with the music while it plays; once they have the covers' place the covers need not travel —
    // on the poster wall they always do, unless a hand holds them)
    if (this.state.moving && this.melt > MELT_S)
      this.flowT += dt * (this.state.playing ? 0.7 + 1.2 * this.levelNow + 2.2 * this.beatNow : 0.25);
    const lit = this.melt >= MELT_S + PART_S && !this.wall.on,
      alive = this.melt > MELT_S && this.state.playing && this.state.moving && !this.wall.on;
    const travelling = this.mode === 'drift' && this.state.moving && !lit && !this.wall.held;
    if (travelling) {
      const v = driftVelocity();
      this.cam.x += (v.x * step) / 1000;
      this.cam.y += (v.y * step) / 1000;
    }
    // (the page's blocks moving or fading: drawn every frame, the frost under them keeping to them)
    const following = now < this.followUntil;
    const moving =
      travelling ||
      melting ||
      dimming ||
      leaning ||
      alive ||
      walling ||
      tilting ||
      zooming ||
      twinkling ||
      following ||
      this.fading(now);
    if ((moving && (following || now - this.lastDraw >= 1000 / FPS - 2)) || this.dirty) {
      this.dirty = false;
      this.lastDraw = now;
      this.frameNo++;
      this.r.draw(this.frame(now));
    }
    if (moving || this.dirty) this.raf = requestAnimationFrame(this.tick);
    else this.lastStep = 0;
  };
  /** whether anything is still easing (a cover's fade, the change of layout, the song's colour) */
  private fading(now: number) {
    if (this.fadeFrom && now - this.fadeFrom.t0 < MODE_FADE_MS) return true;
    if (this.halo && now - this.halo.t0 < HALO_FADE_MS) return true;
    if (this.mode === 'collage')
      for (const s of this.slots.values()) if (s.ready && now - s.at < TILE_FADE_MS) return true;
    if (this.mode === 'drift' && (!this.planeShown || now - this.planeShown < TILE_FADE_MS)) return true;
    return false;
  }
  private frame(now: number): HomeFrame {
    this.missed = 0;
    let tiles = this.tilesNow(now);
    if (this.settledListeners.size && tiles.length && !this.missed && (this.mode !== 'drift' || this.planeShown)) {
      // (the first screen comes out of the startup mask whole: its covers are not faded in again one by one after it,
      // which made them come later than the rest of the interface — the listener, 2026-12-11)
      for (const s of this.slots.values()) if (s.ready) s.at = now - TILE_FADE_MS;
      if (this.planeShown) this.planeShown = now - TILE_FADE_MS;
      tiles = this.tilesNow(now);
      const told = [...this.settledListeners];
      this.settledListeners.clear();
      for (const f of told) f();
    }
    if (this.tileListeners.size) {
      const items = this.tileItems,
        ids = this.tileIds,
        shown = tiles.map((t, i) => ({ id: ids[i], item: items[i], x: t.x, y: t.y, side: t.side, alpha: t.alpha })),
        view = { tilt: this.tilt(), sharp: smooth(Math.max(0, Math.min(1, this.wall.k * 2 - 1))) };
      for (const f of this.tileListeners) f(shown, view);
    }
    if (this.fadeFrom) {
      const k = Math.min(1, (now - this.fadeFrom.t0) / MODE_FADE_MS);
      if (k >= 1) this.fadeFrom = null;
      else
        tiles = [
          ...this.fadeFrom.tiles.map((t) => ({ ...t, alpha: t.alpha * (1 - k) })),
          ...tiles.map((t) => ({ ...t, alpha: t.alpha * k })),
        ];
    }
    const theme = THEMES[this.state.theme],
      h = this.haloNow(now),
      { aw } = this.area(),
      mark = this.view.mark;
    // the poster wall: the glass, its tint and grain, the lights and the melt all go — the covers as they are
    const open = 1 - smooth(this.wall.k);
    // (the melt is run back before the wall opens and forward after it closes: not weighed by the glass here)
    const melt = smooth(Math.min(1, this.melt / MELT_S)),
      part = smooth(Math.max(0, Math.min(1, (this.melt - MELT_S) / PART_S)));
    return {
      ...theme,
      tintAmount: theme.tintAmount * open,
      luminance: [theme.luminance[0] * open, 1 - (1 - theme.luminance[1]) * open],
      grain: theme.grain * open,
      tiles,
      tilt: this.tilt(),
      blocks: open > 0 ? this.blocks(now, open) : [],
      blur: GLASS_BLUR * open,
      deep: melt,
      blobs: part > 0 ? this.blobsNow(now, part) : [],
      blobMix: part,
      vignette: 0.35 * open,
      time: (now / 1000) % 3600,
      stars: smooth(this.wall.k),
      starShift: {
        x: this.cam.x * STAR_PARALLAX - this.pan.x * STAR_PARALLAX,
        y: this.cam.y * STAR_PARALLAX - this.pan.y * STAR_PARALLAX,
      },
      flowTime: this.flowT,
      beat: this.beatNow * part,
      halo:
        h && h.alpha > 0.001 && mark && open > 0
          ? { color: h.color, alpha: h.alpha * open, x: mark.x, y: mark.y, rx: aw * 1.25, ry: this.view.h * 1.35 }
          : null,
    };
  }

  /** The page's blocks: found again while something in the page moves, as the glass changes, or once they are a little
   *  old (a list drawn again without a transition); otherwise the ones found last. */
  private blocks(now: number, open: number): HomeFrame['blocks'] {
    const k = this.blocksKept;
    if (now < this.followUntil || open !== k.open || now - k.at > BLOCKS_KEEP_MS)
      this.blocksKept = { at: now, open, list: blocksNow(open) };
    return this.blocksKept.list;
  }
  /** the view's tilt now: as far as the poster wall has opened */
  private tilt(): Tilt {
    const k = this.tiltK;
    return { pitch: TILT_PITCH * k, yaw: TILT_YAW * k, dist: Math.max(this.view.w, this.view.h) * TILT_DIST };
  }
  /** The lights: each colour a soft, uneven shape of its own, set out from the covers' centre as the melted covers part
   *  (`part` 0..1) to a place of its own spread over the whole area — not round the middle — and wandering there with
   *  the beats, its shape turning and its rim changing slowly; swelling on each beat, brighter as the music is louder;
   *  dimmer and smaller while the song does not play. */
  private blobsNow(now: number, part: number) {
    const cols = this.lightsNow(now);
    if (!cols.length) return [];
    const { aw, ah, anchor } = this.area(),
      // (always as many: a song of fewer colours repeats them — the lights do not come and go with the palette)
      n = MAX_BLOBS,
      size = Math.min(aw, ah),
      lx = -this.lean.x * PARALLAX_LIGHTS,
      ly = -this.lean.y * PARALLAX_LIGHTS,
      scale = (REST_SCALE + (1 - REST_SCALE) * ((this.dim - REST_DIM) / (1 - REST_DIM))) * (1 + 0.05 * this.beatNow),
      strength = this.dim * (0.82 + 0.3 * this.levelNow) * part,
      turn = this.turn * Math.PI * 2;
    const out = [];
    for (let i = 0; i < n; i++) {
      // (each one's own place: an even spread over the area by the golden ratio, the lower part weighed a little more
      // — the lights read as lying in the window, not hanging from its top)
      const hx = (0.17 + i * 0.618034) % 1,
        hy = (0.41 + i * 0.381966) % 1,
        home = { x: aw * (0.1 + 0.8 * hx), y: ah * (0.2 + 0.72 * hy) },
        // (a slow wander round it, each at its own pace)
        wx = Math.cos(turn * (0.7 + 0.23 * i) + i * 1.9) * aw * 0.09,
        wy = Math.sin(turn * (0.55 + 0.19 * i) + i * 2.6) * ah * 0.08,
        x = anchor.x + (home.x + wx - anchor.x) * part,
        y = anchor.y + (home.y + wy - anchor.y) * part;
      out.push({
        x: x + lx,
        y: y + ly,
        r: size * (0.3 + 0.06 * ((i * 7) % 3)) * scale,
        color: cols[i % cols.length],
        alpha: Math.min(1, strength),
        angle: i * 1.3 + turn * 0.15 * (i % 2 ? 1 : -1),
        stretch: 1.35 + 0.35 * ((i * 5) % 3) * 0.5,
        phase: i * 2.1 + turn * 0.4,
      });
    }
    return out;
  }
  private lightsNow(now: number): Rgb[] {
    const { from, to, t0 } = this.lights;
    if (!from.length) return to;
    const k = ease(Math.min(1, (now - t0) / HALO_FADE_MS));
    if (k >= 1) return to;
    return to.map((c, i) => {
      const f = from[i % from.length];
      return [mix(f[0], c[0], k), mix(f[1], c[1], k), mix(f[2], c[2], k)] as Rgb;
    });
  }

  /** how the covers are laid now */
  get layout(): 'collage' | 'drift' {
    return this.mode;
  }
  /** what it shows, for the tests */
  debug() {
    let ready = 0;
    for (const s of this.slots.values()) if (s.ready) ready++;
    return {
      mode: this.mode,
      cell: this.grid.cell,
      covers: this.usable().length,
      placed: this.placed.length,
      ready,
      failed: this.failed.size,
      waiting: this.wanted.length,
      decoding: this.decoding,
      cam: { ...this.cam },
      melt: this.melt,
      wall: this.wall.k,
      dim: this.dim,
      frames: this.frameNo,
      ok: this.r.ok,
      shown: this.state.shown,
    };
  }

  dispose() {
    this.gone = true;
    for (const e of HomeBackdrop.FOLLOWED) document.removeEventListener(e, this.follow, { capture: true });
    cancelAnimationFrame(this.raf);
    this.r.dispose();
  }
}

/** the cells round the centre that hold every cover (each 2×2 one four), a little more than enough: as wide as the
 *  view against its height */
function allCells(list: CoverItem[], aspect: number) {
  const area = list.reduce((n, c) => n + (c.big ? 4 : 1), 0) * 1.1,
    kx = Math.max(1, Math.ceil((Math.sqrt(area * aspect) - 1) / 2)),
    ky = Math.max(1, Math.ceil((Math.sqrt(area / aspect) - 1) / 2));
  return { x0: -kx, x1: kx, y0: -ky, y1: ky };
}

/** The interface's acrylic blocks on the glass ([data-acrylic]), where the window shows them: each one's box, its
 *  corner and how far it is seen — its own opacity and every one over it, so its frost fades as its veil does. */
function blocksNow(open: number): HomeFrame['blocks'] {
  const out: { x: number; y: number; w: number; h: number; r: number; alpha: number }[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('[data-acrylic]')) {
    if (out.length >= MAX_BLOCKS) break;
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2 || b.bottom < 0 || b.top > innerHeight || b.right < 0 || b.left > innerWidth)
      continue;
    const cs = getComputedStyle(el);
    if (cs.visibility !== 'visible') continue;
    let alpha = +cs.opacity;
    for (let p = el.parentElement; p && alpha > 0.002; p = p.parentElement) alpha *= +getComputedStyle(p).opacity;
    if (alpha <= 0.002) continue;
    out.push({
      x: b.left,
      y: b.top,
      w: b.width,
      h: b.height,
      r: (parseFloat(cs.borderTopLeftRadius) || 0) * (b.width / Math.max(1, el.offsetWidth)),
      alpha: alpha * open,
    });
  }
  return out;
}

/** The song's colour as the glass shows it: the cover's hue with little of its saturation, light (the title bar's wash
 *  of 4.0.0: oklch 0.9 / 0.8 lightness, 45% of the chroma). */
function haloColor(c: readonly number[], dark: boolean): Rgb {
  const [h, s] = toHsl([c[0], c[1], c[2]]),
    sat = (s < 0.08 ? s : Math.max(0.3, Math.min(0.56, s * 0.75))) * 0.45,
    [r, g, b] = hsl(h, sat, dark ? 0.62 : 0.84);
  return [r / 255, g / 255, b / 255];
}
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const smooth = (k: number) => k * k * (3 - 2 * k);
/** A cover colour as a light behind the glass: its own hue, its saturation kept up (a grey cover's lights stay grey),
 *  a middle lightness — the glass's bounds take it to the theme's. */
function lightColor(c: readonly number[]): Rgb {
  const [h, s, l] = toHsl([c[0], c[1], c[2]]),
    [r, g, b] = hsl(h, s < 0.08 ? s : Math.min(0.85, Math.max(0.35, s)), Math.min(0.7, Math.max(0.35, l)));
  return [r / 255, g / 255, b / 255];
}
const ease = (k: number) => 1 - Math.pow(1 - k, 3);
/** a list of colours repeated to `n` (the lights take theirs in turn) */
function spread(cols: readonly Rgb[], n: number): Rgb[] {
  return cols.length ? Array.from({ length: n }, (_, i) => cols[i % cols.length]) : [];
}

/** A cover read and cut to the texture's square (its middle), decoded off the page's thread. */
async function decode(key: string): Promise<ImageBitmap> {
  // (an online cover through the desktop, which serves it with CORS: a texture needs a picture read with it)
  const url = key.startsWith('https://') ? pictureUrl(key) : coverUrl(key, 'row');
  const res = await fetch(url);
  if (!res.ok) throw new Error('cover ' + res.status);
  const whole = await createImageBitmap(await res.blob());
  try {
    const side = Math.min(whole.width, whole.height);
    return await createImageBitmap(whole, (whole.width - side) / 2, (whole.height - side) / 2, side, side, {
      resizeWidth: COVER_TEX,
      resizeHeight: COVER_TEX,
      resizeQuality: 'medium',
    });
  } finally {
    whole.close();
  }
}
