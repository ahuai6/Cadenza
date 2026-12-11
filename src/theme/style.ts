/* Themes. Four presets, each tuned as a whole (backdrop, colours, typeface, camera, motion) and locked; anything else is
   a custom theme, which starts from a preset's tuning and can be changed, saved and deleted. Every theme stores its
   tuned motion values in m0; the interface shows a dozen knobs (k), each a multiplier with 1.0 meaning exactly the
   theme's tuning; one knob drives a family of related values. m is derived, never stored. Plain data only. */
import { clamp } from '../core/math';
import { hex2rgb, hexOf, paleOf } from '../core/color';

export const DEFAULT_LYRIC_ASPECT = '16:10';

/** a camera program's id (director/cameras.ts: punch, glide, waltz, close, hover, center, or any registered) */
export type CameraStyleId = string;
export interface Motion {
  shake: number;
  sway: number;
  punch: number;
  flash: number;
  flashk: number;
  impact: number;
  impk: number;
  speed: number;
  pulse: number;
  /** the beat-and-melody motion's strength (from the groove knob; 1 = the theme's) */ groove?: number;
  tilt: number;
  turn: number;
  tang: number;
  split: number;
  glow: number;
  shadow: number;
  enter: number;
  lead: number;
  depth: number;
  float: number;
  jitter: number;
  tsize: number;
  glyphf: number;
  glassf: number;
}
export interface Style {
  preset: string;
  from: string;
  id?: string | null;
  name?: string;
  /** the motion style (風格, MOTIONS) the motion was taken from, kept as its name (what was tuned on top is the knobs'
   *  and the advanced settings') */
  motion?: string;
  /** a saved custom motion style (我的風格) this style's motion was taken from: its id and name */
  motionId?: string | null;
  motionName?: string;
  /** a custom theme changed since it was taken from a preset or a saved theme (only then is it an unsaved theme of its own) */
  edited?: boolean;
  bg: string;
  bg2: string;
  text: string;
  accent: string;
  flash: string;
  font: string;
  tin: string;
  tout: string;
  cut: CameraStyleId;
  bgStyle: string;
  flashMode: 'color' | 'invert';
  future: 'dim' | 'hide';
  trans?: 'auto' | 'off';
  /** how a transition looks (render/transitions.ts); the frosted blur by default */
  transFx?: string;
  /** the lyric type (director/lyrictypes.ts): how the lyrics are presented and come in; 'flow' by default */ ltype?: string;
  /** the lyric engine: unset for Cadenza's director, else a Folia style ('sonnet', 'tempera', 'hanabi', 'lumiere', 'fume', 'nebbia', 'metaphor', 'machi', 'diorama', 'classic', 'partita', 'still', 'tilt', 'claddagh', 'cadenze', 'cappella', 'pendolo') that lays out, moves and
   *  draws the lyrics itself over Cadenza's backdrop (render/engines.ts) */
  engine?: string;
  /** each lyric engine's own settings, by engine id (missing values take the engine's defaults) */
  engp?: Record<string, Record<string, number | string | boolean>>;
  /** the built-in theme (PAIRINGS) a style is, as it comes — locked like a look's preset: set only on one that is not
   *  custom (a custom theme made from one no longer is it) */
  pairing?: string;
  coverEdge?: 'album' | 'float' | 'blend';
  coverBlur?: number;
  coverSize?: number;
  vidDark?: number;
  /** the solid backdrop: how much darker than the background colour it is drawn (0..0.9) */ solidDark?: number;
  vidBlur?: number;
  vidDesat?: number;
  /** the video backdrop never turns, so it is barely cropped */ vidFit?: boolean;
  m0: Motion;
  k: Record<string, number>;
  m: Motion;
  fx: Record<string, boolean>;
  /** per-effect parameters (see the effect's own schema); missing values take the effect's defaults */
  fxp?: Record<string, Record<string, number | string | boolean>>;
  aspect: string;
  aa: string;
}

const FX_OFF = {
  afterimage: false,
  wordring: false,
  motes: false,
  feathers: false,
  grid: false,
  eq: false,
  rings: false,
  scan: false,
  vignette: false,
  grain: false,
  glass: false,
  glyph: false,
  frame: false,
  stars: false,
  wires: false,
  shards: false,
  doors: false,
  lines: false,
  invgeo: false,
  chroma: false,
  glitch: false,
};
/** (the presets' flash: the backdrop elements' colour, paler — see paleOf) */
const paleHex = (accent: string) => hexOf(paleOf(hex2rgb(accent)));
export const PRESETS: Record<string, Omit<Style, 'preset' | 'from' | 'k' | 'm' | 'aspect' | 'aa'>> = {
  liquid: {
    tin: 'rise',
    tout: 'none',
    font: 'maru',
    bg: '#0b0820',
    bg2: '#2a1f66',
    text: '#ffffff',
    accent: '#ff5fc1',
    flash: paleHex('#ff5fc1'),
    cut: 'waltz',
    bgStyle: 'liquid',
    flashMode: 'color',
    future: 'dim',
    m0: {
      shake: 0.2,
      sway: 0.8,
      punch: 0.5,
      flash: 1,
      flashk: 0.35,
      impact: 1,
      impk: 0.6,
      speed: 0.75,
      pulse: 0.8,
      tilt: 1,
      turn: 0.45,
      tang: 45,
      split: 0.4,
      glow: 0.35,
      shadow: 0,
      enter: 0.21,
      lead: 0.15,
      depth: 1.2,
      float: 0.8,
      jitter: 0,
      tsize: 1,
      glyphf: 1,
      glassf: 1,
    },
    fx: { ...FX_OFF, motes: true, vignette: true, stars: true, afterimage: true },
  },
  gothic: {
    tin: 'drift',
    tout: 'none',
    font: 'tiempos',
    bg: '#24060c',
    bg2: '#701221',
    text: '#f2e6de',
    accent: '#b3172f',
    flash: paleHex('#b3172f'),
    cut: 'waltz',
    bgStyle: 'gothic',
    flashMode: 'color',
    future: 'dim',
    m0: {
      shake: 0.75,
      sway: 1,
      punch: 0.8,
      flash: 1,
      flashk: 0.4,
      impact: 1,
      impk: 0.8,
      speed: 0.95,
      pulse: 0.7,
      tilt: 1.1,
      turn: 0.45,
      tang: 35,
      split: 0.25,
      glow: 0.35,
      shadow: 0,
      enter: 0.22,
      lead: 0.12,
      depth: 1.3,
      float: 0.6,
      jitter: 0.15,
      tsize: 1,
      glyphf: 1,
      glassf: 1,
    },
    fx: { ...FX_OFF, motes: true, vignette: true, grain: true, glass: true, glyph: true, afterimage: true },
    fxp: { afterimage: { amount: 0.625 } },
  },
  cover: {
    tin: 'drift',
    tout: 'none',
    font: 'notosans',
    bg: '#141118',
    bg2: '#2c2536',
    text: '#f5f2f7',
    accent: '#c7a8ff',
    flash: paleHex('#c7a8ff'),
    cut: 'glide',
    bgStyle: 'cover',
    flashMode: 'color',
    future: 'dim',
    coverEdge: 'album',
    coverBlur: 0,
    coverSize: 0.6,
    m0: {
      shake: 0.1,
      sway: 0.4,
      punch: 0.3,
      flash: 1,
      flashk: 0.25,
      impact: 1,
      impk: 0.4,
      speed: 0.7,
      pulse: 0.4,
      tilt: 0.6,
      turn: 0.25,
      tang: 30,
      split: 0,
      glow: 0.55,
      shadow: 0,
      enter: 0.24,
      lead: 0.15,
      depth: 1,
      float: 0.45,
      jitter: 0,
      tsize: 1,
      glyphf: 1,
      glassf: 1,
    },
    fx: { ...FX_OFF, motes: true, vignette: true, frame: true },
  },
  video: {
    tin: 'blur',
    tout: 'none',
    font: 'notosans',
    bg: '#0b0b0e',
    bg2: '#3b4250',
    text: '#f7f2ea',
    accent: '#e8c8a0',
    flash: paleHex('#e8c8a0'),
    cut: 'glide',
    bgStyle: 'video',
    flashMode: 'color',
    future: 'dim',
    vidDark: 0.6,
    vidBlur: 0.35,
    vidDesat: 0.35,
    m0: {
      shake: 0.1,
      sway: 0.35,
      punch: 0.3,
      flash: 0,
      flashk: 0,
      impact: 1,
      impk: 0.4,
      speed: 0.7,
      pulse: 0.35,
      tilt: 0.6,
      turn: 0.25,
      tang: 25,
      split: 0,
      glow: 0.22,
      shadow: 1,
      enter: 0.28,
      lead: 0.15,
      depth: 1.4,
      float: 0.5,
      jitter: 0,
      tsize: 1,
      glyphf: 1,
      glassf: 1,
    },
    fx: { ...FX_OFF, motes: true, vignette: true, grain: true, frame: true },
  },
  // the record: the camera holds the middle, where the whole disc turns; lines come and go above and below it; door
  // frames on a horizon, plain lines, wireframe solids and line fragments around it. Its colours come from the cover:
  // the ground the cover's own, the rest its opposite hue (palette.ts). Instrumentals take it by default.
  vinyl: {
    tin: 'rise',
    tout: 'none',
    font: 'notosans',
    bg: '#120e16',
    bg2: '#25304a',
    text: '#f4f6fb',
    accent: '#7fd4ff',
    flash: '#d8f1ff',
    cut: 'center',
    bgStyle: 'vinyl',
    flashMode: 'color',
    future: 'dim',
    m0: {
      shake: 0.1,
      sway: 0,
      punch: 0.35,
      flash: 0.7,
      flashk: 0.2,
      impact: 1,
      impk: 0.35,
      speed: 0.7,
      pulse: 0.6,
      tilt: 0,
      turn: 0,
      tang: 0,
      split: 0,
      glow: 0.45,
      shadow: 0,
      enter: 0.28,
      lead: 0.15,
      depth: 0,
      float: 0.3,
      jitter: 0,
      tsize: 1,
      glyphf: 1,
      glassf: 1,
    },
    fx: { ...FX_OFF, doors: true, lines: true, wires: true, shards: true },
  },
};
export const DEFAULT_THEME = 'liquid';

/* ---- the three layers: the look (外觀: a preset's backdrop, colours, typeface, effects), the motion style (風格: how
   the lyrics move — camera, lyric type, entrance, exit, the motion's tuning) and the knobs on top. A look and a style
   are chosen apart: any look with any style. ---- */
export type MotionKey = 'cut' | 'ltype' | 'tin' | 'tout';
export interface MotionRecipe {
  cut: CameraStyleId;
  ltype: string;
  tin: string;
  tout: string;
  m0: Motion;
  /** a lyric engine of its own (a Folia style); unset: the director */
  engine?: string;
}
/** What makes a motion style (the rest of a style is its look and its project's). */
export const MOTION_KEYS: MotionKey[] = ['cut', 'ltype', 'tin', 'tout'];
const mo = (
  base: string,
  cut: CameraStyleId,
  ltype: string,
  tin: string,
  tout: string,
  over: Partial<Motion> = {},
): MotionRecipe => ({ cut, ltype, tin, tout, m0: { ...PRESETS[base].m0, ...over } });
/** The motion styles, in the order they are offered (and recommended, when two fit as well). Each takes its tuning from
 *  the preset whose motion it was. */
export const MOTIONS: Record<string, MotionRecipe> = {
  /** 敘事: glides from word to word — mid-tempo pop, ballads (the cover theme's own motion: new songs) */
  story: mo('cover', 'glide', 'flow', 'drift', 'none'),
  /** 圓舞: steady, on curves, floating — slow songs, 3/4, gentle ones */
  waltz: mo('liquid', 'waltz', 'flow', 'rise', 'drift', {
    shake: 0.1,
    sway: 0.62,
    punch: 0.36,
    impk: 0.42,
    speed: 0.68,
    tilt: 0.82,
    turn: 0.36,
  }), // (softer than the liquid look's own: a waltz sways, it does not hit)
  /** 律動: quick and hard on the beat — fast songs, electronic, rock */
  groove: mo('gothic', 'punch', 'flow', 'pop', 'none'),
  /** 特寫: close on every character — rap, spoken words, dense lyrics (a quick entrance: a word this large, this close,
   *  must be read the moment it is there) */
  close: mo('cover', 'close', 'flow', 'track', 'none', { enter: 0.12 }),
  /** 漂浮: hovering, round a centre, deep — ambient, dreamy, post-rock */
  float: mo('liquid', 'hover', 'orbit', 'blur', 'spread', { depth: 1.5, float: 1 }),
  /** 舞台: held in the middle, whole lines — instrumentals, karaoke, subtitles */
  stage: mo('vinyl', 'center', 'line', 'rise', 'none'),
  /** 商籟 (Folia's Sonnet): print-design shots — editorial columns, type impact, collage, ribbons, poster blocks —
   *  each paragraph a scene of its own with guides and line drawings, cut with blur, glitch or a camera pull */
  sonnet: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'sonnet' },
  /** 凝彩 (Folia's Tempera): flat colour blocks with cut-outs and hatching, the type inverting against them; paragraphs
   *  changed by block wipes, ink flashes on the drums */
  tempera: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'tempera' },
  /** 花火 (Folia's Hanabi): a lyric PV — the words popping in on bright blocks, fireworks and stickers blooming along
   *  them, the camera rising and turning shot after shot under a night sky */
  hanabi: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'hanabi' },
  /** 绘光 (Folia's Lumière): a stage-light PV — volumetric beams through smoke and motes, the words lit one by one like
   *  carved letters, line drawings traced and wiped as the lights swing to a new angle */
  lumiere: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'lumiere' },
  /** 浮名 (Folia's Fume): the whole song set as one printed page, the camera gliding from line to line as each is
   *  printed glyph by glyph, sung lines dimming behind, the page seen whole at the end */
  fume: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'fume' },
  /** 雾笺 (Folia's Nebbia): the lyrics written with a fingertip on a fogged window, a rainy night street seen through
   *  the strokes, drops running down the glass, the bus jolting on the kick */
  nebbia: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'nebbia' },
  /** 隐喻 (Folia's Metaphor): a page of ink — molten blobs, halftone dots and line drawings around the line, the camera
   *  cutting hard on the beats */
  metaphor: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'metaphor' },
  /** 町景 (Folia's Machi): a little town at night — a corner shop, a station forecourt or a walled-city bar — its signs and
   *  screen showing the lyrics, rain or snow on wet asphalt, neon on the beats */
  machi: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'machi' },
  /** 镜台 (Folia's Diorama): a flythrough — the lines staged along a winding path, the camera travelling it with a shot
   *  per line, point clouds and dust around them */
  diorama: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'diorama' },
  /** 流光 (Folia's Classic): the line playing spread loosely across the frame, each word lighting, growing and glowing
   *  as it is sung, a ripple on chorus lines, sung words turning slowly away */
  classic: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'classic' },
  /** 云阶 (Folia's Partita): the line split into staggered rows stacked in a column, the row sung sliding in from its
   *  side over a guide line, its words lighting one by one */
  partita: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'partita' },
  /** 静止 (Folia's Still): the line playing and its neighbours as plain centred text with their translations under a
   *  vignette; nothing moves */
  still: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'still' },
  /** 倾诉 (Folia's Tilt): the line broken into rows shown one by one, now and then a row in large light italics with its
   *  glyphs staggered, each glyph swelling as it is sung */
  tilt: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'tilt' },
  /** 回环 (Folia's Claddagh): each line along a tilted ring, the sung glyph brought round to the front, half a turn a
   *  line */
  claddagh: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'claddagh' },
  /** 心象 (Folia's Cadenza, renamed): each word placed, sized and tilted on its own, swelling and glowing as it is sung,
   *  drifting off once sung */
  cadenze: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'cadenze' },
  /** 群唱 (Folia's Cappella): the song as a group chat, each line a bubble typed out as it is sung */
  cappella: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'cappella' },
  /** 擒纵 (Folia's Pendolo): a gear train at the left, the lyrics along its dial's arc, the wheel ticking one line on */
  pendolo: { ...mo('cover', 'glide', 'flow', 'drift', 'none'), engine: 'pendolo' },
};
export const DEFAULT_MOTION = 'story';
/* ---- themes (主題, 4.0.0 phase 6): a look and a style chosen together, as each was made to go — the director's styles
   with the look whose motion each one's tuning was taken from (MOTIONS: 敘事 and 特寫 with the cover, 圓舞 and 漂浮 with the
   liquid, 律動 with the gothic, 舞台 with the record), and Folia's with Folia's own default background (latent, upstream's
   DEFAULT_VISUALIZER_BACKGROUND_MODE) under the cover's colours, without Cadenza's screen effects. The look and the
   style tabs then adjust it: any look with any style, as before. ---- */
export interface Pairing {
  id: string;
  motion: string;
  look: string;
  /** a backdrop of its own in place of the look's */
  bg?: string;
}
export const PAIRINGS: Pairing[] = [
  { id: 'story', motion: 'story', look: 'cover' },
  { id: 'close', motion: 'close', look: 'cover' },
  { id: 'waltz', motion: 'waltz', look: 'liquid' },
  { id: 'float', motion: 'float', look: 'liquid' },
  { id: 'groove', motion: 'groove', look: 'gothic' },
  { id: 'stage', motion: 'stage', look: 'vinyl' },
  { id: 'sonnet', motion: 'sonnet', look: 'cover', bg: 'f-latent' },
  { id: 'tempera', motion: 'tempera', look: 'cover', bg: 'f-latent' },
  { id: 'hanabi', motion: 'hanabi', look: 'cover', bg: 'f-latent' },
  { id: 'lumiere', motion: 'lumiere', look: 'cover', bg: 'f-latent' },
  { id: 'fume', motion: 'fume', look: 'cover', bg: 'f-latent' },
  { id: 'nebbia', motion: 'nebbia', look: 'cover', bg: 'f-latent' },
  { id: 'metaphor', motion: 'metaphor', look: 'cover', bg: 'f-latent' },
  { id: 'machi', motion: 'machi', look: 'cover', bg: 'f-latent' },
  { id: 'diorama', motion: 'diorama', look: 'cover', bg: 'f-latent' },
  { id: 'classic', motion: 'classic', look: 'cover', bg: 'f-latent' },
  { id: 'partita', motion: 'partita', look: 'cover', bg: 'f-latent' },
  // (Folia's Still draws no background of its own: the plain ground)
  { id: 'still', motion: 'still', look: 'cover', bg: 'solid' },
  { id: 'tilt', motion: 'tilt', look: 'cover', bg: 'f-latent' },
  { id: 'claddagh', motion: 'claddagh', look: 'cover', bg: 'f-latent' },
  { id: 'cadenze', motion: 'cadenze', look: 'cover', bg: 'f-latent' },
  { id: 'cappella', motion: 'cappella', look: 'cover', bg: 'f-latent' },
  { id: 'pendolo', motion: 'pendolo', look: 'cover', bg: 'f-latent' },
];
/** Whether a style is the theme `p` as it comes: one chosen as that theme, or a look's own preset with that style (a
 *  new song's — the cover with 敘事 is the first theme). A custom theme is never a built-in one, whatever it holds. */
export const isPairing = (st: Pick<Style, 'preset' | 'motion' | 'cut' | 'bgStyle' | 'pairing'>, p: Pairing) =>
  st.preset !== 'custom' &&
  (st.pairing
    ? st.pairing === p.id
    : st.preset === p.look &&
      motionOf(st) === p.motion &&
      (p.bg ? st.bgStyle === p.bg : st.bgStyle === PRESETS[p.look].bgStyle));
/** Whether a style draws with a world of its own (a Folia style): its lyrics' motion goes with its theme, and is not
 *  chosen apart (no 風格 of its own, none of one's own put on it). */
export const pairedMotion = (st: Pick<Style, 'engine'>) => !!st.engine;
/** A built-in theme as it comes (locked, as a look's preset is): its look's preset — the project's own settings kept
 *  from `keep` — with its style, and a backdrop of its own where it has one (Folia's, without Cadenza's effects). */
/** The theme a new song takes (4.0.0: 商籁 for every song, the listener's choice — the song's rhythm no longer picks a
 *  style for it), and an instrumental's: the record and its stage. */
export const DEFAULT_PAIRING = 'sonnet',
  INSTRUMENTAL_PAIRING = 'stage';
export function pairingStyle(id: string, keep?: Partial<Style>): Style {
  const p = PAIRINGS.find((x) => x.id === id) ?? PAIRINGS[0],
    out = withMotion(presetStyle(p.look, keep), p.motion);
  if (p.bg) {
    out.bgStyle = p.bg;
    out.fx = {};
  }
  out.pairing = p.id;
  out.edited = false;
  return out;
}
/** The motion style a style's camera reads as (styles from before the styles had names). */
const MOTION_OF_CUT: Record<string, string> = {
  glide: 'story',
  waltz: 'waltz',
  punch: 'groove',
  close: 'close',
  hover: 'float',
  center: 'stage',
};
export const motionOf = (s: Pick<Style, 'motion' | 'cut'>) =>
  s.motion && MOTIONS[s.motion] ? s.motion : MOTION_OF_CUT[s.cut] || DEFAULT_MOTION;
/** A style with a motion style taken in: its camera, lyric type, entrance, exit and tuning; its look, its knobs and its
 *  project's settings as they were. */
export function withMotion(st: Style, id: string): Style {
  const r = MOTIONS[id] || MOTIONS[DEFAULT_MOTION],
    out: Style = {
      ...st,
      cut: r.cut,
      ltype: r.ltype,
      tin: r.tin,
      tout: r.tout,
      engine: r.engine,
      m0: clone(r.m0),
      motion: MOTIONS[id] ? id : DEFAULT_MOTION,
      motionId: null,
      motionName: '',
    };
  out.m = knobbed(out.m0, out.k);
  return out;
}
/* ---- custom motion styles (我的風格): what of a style is its motion — the camera, the lyric type, the entrance and
   exit, transitions and how unsung words show, the motion's tuning (m0) and every knob but the text size — saved under
   a name, and put back on any style, its look kept. ---- */
export interface SavedMotion {
  base: string;
  engine?: string;
  engp?: Record<string, Record<string, number | string | boolean>>;
  cut: CameraStyleId;
  ltype: string;
  tin: string;
  tout: string;
  trans: 'auto' | 'off';
  transFx?: string;
  future: 'dim' | 'hide';
  m0: Motion;
  k: Record<string, number>;
}
export function motionPart(st: Style): SavedMotion {
  const k = { ...st.k };
  delete k.size;
  return {
    base: motionOf(st),
    engine: st.engine,
    engp: st.engp ? clone(st.engp) : undefined,
    cut: st.cut,
    ltype: st.ltype || 'flow',
    tin: st.tin,
    tout: st.tout,
    trans: st.trans || 'auto',
    transFx: st.transFx,
    future: st.future,
    m0: clone(st.m0),
    k,
  };
}
export function withSavedMotion(st: Style, m: SavedMotion, id: string, name: string): Style {
  const out: Style = {
    ...st,
    engine: m.engine,
    engp: m.engp ? clone(m.engp) : st.engp,
    cut: m.cut,
    ltype: m.ltype,
    tin: m.tin,
    tout: m.tout,
    trans: m.trans,
    transFx: m.transFx,
    future: m.future,
    m0: { ...st.m0, ...clone(m.m0) },
    k: { ...st.k, ...m.k, size: st.k.size ?? 1 },
    motion: m.base,
    motionId: id,
    motionName: name,
  };
  out.m = knobbed(out.m0, out.k);
  return out;
}
/** What a look (a preset) sets: its backdrop, colours, typeface, how the cover sits, and its effects. */
const LOOK_FIELDS = [
  'bg',
  'bg2',
  'text',
  'accent',
  'flash',
  'font',
  'bgStyle',
  'flashMode',
  'coverEdge',
  'coverBlur',
  'coverSize',
  'vidDark',
  'vidBlur',
  'vidDesat',
  'solidDark',
] as const;
/** A style with a look taken in (a preset's), its motion style, knobs and project's settings as they were. */
export function withLook(st: Style, id: string): Style {
  const p = PRESETS[id] ? id : DEFAULT_THEME,
    L = PRESETS[p],
    out: Style = { ...st, from: p, fx: { ...L.fx }, fxp: { ...(st.fxp || {}), ...clone(L.fxp || {}) } };
  // (field by field, through one loose view of both: each takes the preset's value of its own key)
  const from = L as Record<(typeof LOOK_FIELDS)[number], unknown>,
    to = out as unknown as Record<string, unknown>;
  for (const k of LOOK_FIELDS) {
    if (from[k] !== undefined) to[k] = clone(from[k]);
    else if (k !== 'flashMode') delete to[k];
  }
  return out;
}
/** The five knobs offered first (微調): each turns a few of the detailed ones together (KNOBS, in 進階) — a detailed
 *  knob's value is its own times its macro's, kept within its own range. [key, min, max, step, the detailed ones]. */
export const MACROS: [string, number, number, number, string[]][] = [
  ['speed', 0.4, 1.6, 0.05, ['pace']],
  ['force', 0, 2, 0.05, ['energy', 'trigger']],
  ['rhythm', 0, 2, 0.05, ['groove', 'jitter']],
  ['space', 0, 2, 0.05, ['depth', 'float', 'turns']],
  ['feel', 0.25, 2, 0.05, ['enter', 'glow']],
];
const MACRO_OF: Record<string, string> = Object.fromEntries(MACROS.flatMap(([m, , , , ks]) => ks.map((k) => [k, m])));
/** The detailed knobs (進階): [key, group, min, max, step]. 1 = the theme's tuning. */
export const KNOBS: [string, string, number, number, number][] = [
  ['pace', 'grp.camera', 0.4, 1.6, 0.05],
  ['energy', 'grp.camera', 0, 2, 0.05],
  ['groove', 'grp.camera', 0, 4, 0.05],
  ['float', 'grp.camera', 0, 2, 0.05],
  ['turns', 'grp.camera', 0, 2, 0.05],
  ['depth', 'grp.camera', 0, 2, 0.05],
  ['size', 'grp.text', 0.6, 2, 0.05],
  ['enter', 'grp.text', 0.15, 1.6, 0.05],
  ['glow', 'grp.text', 0, 2, 0.05],
  ['jitter', 'grp.text', 0, 2, 0.05],
  ['trigger', 'grp.triggers', 0, 2, 0.05],
  // (the afterimage's strength and the glyph panes' frequency are their effects' own settings now: 文字殘影, 字形紋樣)
];
export const AA_MODES = ['off', 'ssaa', 'ssaa3'];
/** Style fields that belong to the project (frame, smoothing, the imported media), changeable even on a locked preset. */
/** What makes a theme's look (colours, typeface, backdrop and how the cover or video sits in it) — not its motion,
 *  effects or camera: what album play carries from the first song to the rest. */
export const LOOK_KEYS = [
  'bg',
  'bg2',
  'text',
  'accent',
  'flash',
  'font',
  'bgStyle',
  'coverEdge',
  'coverBlur',
  'coverSize',
  'vidDark',
  'vidBlur',
  'vidDesat',
  'vidFit',
  'solidDark',
] as const;
export const PROJECT_KEYS = [
  'aspect',
  'aa',
  'vidDark',
  'vidBlur',
  'vidDesat',
  'vidFit',
  'coverEdge',
  'coverBlur',
  'coverSize',
];
/** What a change asks of the plan: REPLAN the whole of it (the layout and the camera are planned together), RECUE the
 *  effect cues only. */
export const REPLAN = 1,
  RECUE = 4;
/** What each knob rebuilds (0: nothing — it is read as the picture is drawn). As the plan reads them: the layout the
 *  pace, turns, depth, size and entrance (how early a word shows); the camera the float (its handheld drift and sway)
 *  and the energy (its punch and shake); the cues the triggers and the glyph panes' frequency. */
export const KNOB_REBUILD: Record<string, number> = {
  jitter: 0,
  pace: REPLAN,
  turns: REPLAN,
  depth: REPLAN,
  size: REPLAN,
  enter: REPLAN,
  float: REPLAN,
  energy: REPLAN,
  glyph: RECUE,
  trigger: RECUE,
  groove: 0,
  glow: 0,
  split: 0,
};
// (a macro rebuilds what any of its knobs does)
for (const [mk, , , , ks] of MACROS) KNOB_REBUILD[mk] = ks.reduce((r, k) => r | (KNOB_REBUILD[k] ?? 0), 0);

const knobDefaults = () => Object.fromEntries([...KNOBS.map(([k]) => k), ...MACROS.map(([k]) => k)].map((k) => [k, 1]));
const up = (b: number, k: number, ref: number) => (k <= 1 ? b * k : b + (k - 1) * Math.max(b, ref));
export function knobbed(m0: Motion, k: Record<string, number>): Motion {
  const lim = Object.fromEntries(KNOBS.map(([key, , mn, mx]) => [key, [mn, mx]]));
  // (a detailed knob as it acts: its own value times its macro's, within its own range)
  const K = (key: string) => {
      const v = (k[key] ?? 1) * (MACRO_OF[key] ? (k[MACRO_OF[key]] ?? 1) : 1),
        r = lim[key];
      return r ? clamp(v, r[0], r[1]) : v;
    },
    m = { ...m0 };
  m.speed = m0.speed * K('pace');
  // force: the hits on strong beats and accents (kicks, arrival nudges, impacts); groove: the small motion with every beat
  // and the melody (the backdrop's pulse and flicker, the frame's breathing pump) — its range reaches far higher
  const e = K('energy');
  for (const [x, r] of [
    ['shake', 0.5],
    ['punch', 0.6],
    ['impk', 0.5],
  ] as const)
    m[x] = up(m0[x], e, r);
  const gv = K('groove');
  m.pulse = up(m0.pulse, gv, 0.9);
  m.groove = gv <= 1 ? gv : 1 + (gv - 1) * 1.6;
  m.jitter = up(m0.jitter, K('jitter'), 0.4);
  const f = K('float');
  m.float = up(m0.float, f, 0.4);
  m.sway = up(m0.sway, f, 0.5);
  const tu = K('turns');
  m.turn = clamp(up(m0.turn, tu, 0.3), 0, 1);
  m.tang = clamp(up(m0.tang, tu, 30), 0, 135);
  m.tilt = up(m0.tilt, tu, 0.6);
  m.depth = up(m0.depth, K('depth'), 0.8);
  m.tsize = m0.tsize * K('size');
  m.enter = m0.enter * K('enter');
  const g = K('glow');
  m.glow = up(m0.glow, g, 0.4);
  m.shadow = up(m0.shadow, g, 0.5);
  m.split = up(m0.split, K('split'), 0.6);
  const tr = K('trigger');
  for (const x of ['flash', 'impact', 'glassf'] as const) m[x] = clamp(m0[x] * tr, 0, 2);
  if (!(m0.flash > 0) && tr > 1) {
    m.flash = tr - 1;
    m.flashk = m0.flashk || 0.3;
  }
  m.glyphf = m0.glyphf * K('glyph');
  return m;
}
const clone = <T>(o: T): T => JSON.parse(JSON.stringify(o));
export function presetStyle(key: string, keep?: Partial<Style>): Style {
  const id = PRESETS[key] ? key : DEFAULT_THEME,
    p = clone(PRESETS[id]);
  const s: Style = {
    ...p,
    preset: id,
    from: id,
    k: knobDefaults(),
    m: p.m0,
    aspect: keep?.aspect || DEFAULT_LYRIC_ASPECT,
    aa: AA_MODES.includes(keep?.aa as string) ? keep!.aa! : 'off',
  } as Style;
  if (keep?.k && keep.k.size != null) s.k.size = keep.k.size; // lyric size is the project's, not the theme's
  s.m = knobbed(s.m0, s.k);
  return s;
}
/** Whatever a stored style lacks is filled in (themes saved by older versions, partial data). */
export function normalizeStyle(s: Partial<Style>): Style {
  const from = PRESETS[s.from as string] ? s.from! : PRESETS[s.preset as string] ? s.preset! : DEFAULT_THEME,
    base = PRESETS[from];
  const out = {
    ...clone(base),
    ...s,
    from,
    fx: { ...base.fx, ...(s.fx || {}) },
    k: { ...knobDefaults(), ...(s.k || {}) },
    m0: { ...base.m0, ...(s.m0 || {}) },
  } as Style;
  if (!AA_MODES.includes(out.aa)) out.aa = 'off';
  if (!out.aspect) out.aspect = DEFAULT_LYRIC_ASPECT;
  delete (out as { quality?: unknown }).quality; // (a field older saves carry, no longer read)
  out.m = knobbed(out.m0, out.k);
  return out;
}
export const isCustom = (s: Style) => s.preset === 'custom';
/** A theme's colours (a look's preset sets them; the cover's are put over them for a song) */
const PALETTE_KEYS = ['bg', 'bg2', 'text', 'accent', 'flash'] as const;
/** A style saved by this app or by Lyric Motion 1.x/2.x: presets are rebuilt from their tuning (keeping the project's
 *  own settings); older custom styles become custom themes with their values kept. */
export function styleFromStored(stored: unknown): Style {
  if (!stored || typeof stored !== 'object') return presetStyle(DEFAULT_THEME);
  // (what an older version kept: a style's fields, the motion's under `m` with names since renamed, a size knob there)
  let st = stored as Partial<Style> & { m?: Record<string, number> };
  if (st.coverBlur === 0.55) st = { ...st, coverBlur: 0 };
  // (the close-up's entrance as it was before 2.17, untouched: its new, quicker one)
  if (st.motion === 'close' && st.m0 && st.m0.enter === 0.24) st = { ...st, m0: { ...st.m0, enter: 0.12 } };
  const own: Record<string, unknown> = {};
  for (const k of PROJECT_KEYS)
    if ((st as Record<string, unknown>)[k] != null) own[k] = (st as Record<string, unknown>)[k];
  // (none named: presetStyle takes the default theme for a name it does not know)
  const preset = st.preset ?? '';
  // (a theme as it comes keeps the colours it was given — the song's cover's — over its preset's own)
  const colours: Partial<Style> = {};
  for (const k of PALETTE_KEYS) if (typeof st[k] === 'string') colours[k] = st[k];
  // (a built-in theme chosen in 4.0.0 was kept as an unsaved custom copy, unchanged: it is that theme again, locked)
  const was =
    st.m0 && preset === 'custom' && !st.id && !st.edited && !st.pairing
      ? PAIRINGS.find((p) => isPairing({ ...(st as Style), preset: st.from || '' }, p))
      : undefined;
  if (was) return { ...pairingStyle(was.id, st), ...colours, ...own };
  if (st.m0 && preset !== 'custom' && st.pairing && PAIRINGS.some((p) => p.id === st.pairing))
    return { ...pairingStyle(st.pairing, st), ...colours, ...own };
  if (st.m0)
    return preset === 'custom' ? normalizeStyle({ ...st }) : { ...presetStyle(preset, st), ...colours, ...own };
  if (PRESETS[preset])
    return { ...presetStyle(preset, { ...st, k: { size: st.m && st.m.tsize != null ? st.m.tsize : 1 } }), ...own };
  const m = { ...(st.m || {}) };
  if (m.flashk == null && m.flash != null) {
    m.flashk = m.flash;
    m.flash = m.flash > 0.01 ? 1 : 0;
    if (m.impact != null) {
      m.impk = m.impact;
      m.impact = m.impact > 0.01 ? 1 : 0;
    }
  }
  const size = m.tsize ?? 1.3;
  m.tsize = 1;
  return normalizeStyle({
    ...st,
    preset: 'custom',
    from: DEFAULT_THEME,
    m0: { ...PRESETS[DEFAULT_THEME].m0, ...m },
    k: { size },
    name: st.name || '',
  });
}
/** Only what is stored: the derived motion is rebuilt on load. */
export const storedStyle = (s: Style) => {
  const { m, ...rest } = s;
  return clone(rest);
};

export type VisualPreset = { version: 1; style: ReturnType<typeof storedStyle> };

/** Capture a complete world. Derived motion values are rebuilt by normalizeStyle. */
export function visualPreset(s: Style): VisualPreset {
  return { version: 1, style: storedStyle(s) };
}

export function readVisualPreset(value: unknown): Partial<Style> | null {
  if (!value || typeof value !== 'object') return null;
  if ('version' in value) {
    if (value.version !== 1 || !('style' in value) || !value.style || typeof value.style !== 'object') return null;
    return clone(value.style as Partial<Style>);
  }
  return clone(value as Partial<Style>); // profiles saved before complete presets were versioned
}
