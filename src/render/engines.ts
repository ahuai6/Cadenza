/* Lyric engines: who lays out, moves and draws the words. The director (the default) is drawn by the layers in
   renderer.ts; a Folia style (style.engine) is a runtime of its own over the same backdrop, fed the same lyric model,
   look and rhythm (its capabilities: render/worlds.ts). One runtime for what it draws — the song's lyrics as the style
   reads them — shared by every plan of that song that draws the same (a newer reading of the rhythm makes a new plan,
   not new lyrics); made on first use, rebuilt in place only when what it was built from changes (the look's colours or
   font, the engine's settings), dropped with the last plan that drew it. */
import type { RenderFrame } from './frame';
import type { ScenePlan } from '../director/types';
import { SonnetEngine, SONNET_PARAMS } from '../folia/engines/sonnet';
import { TemperaEngine, TEMPERA_PARAMS } from '../folia/engines/tempera';
import { HanabiEngine, HANABI_PARAMS } from '../folia/engines/hanabi';
import { LumiereEngine, LUMIERE_PARAMS } from '../folia/engines/lumiere';
import { FumeEngine, FUME_PARAMS } from '../folia/engines/fume';
import { NebbiaEngine, NEBBIA_PARAMS } from '../folia/engines/nebbia';
import { ClassicEngine, CLASSIC_PARAMS } from '../folia/engines/classic';
import { PartitaEngine, PARTITA_PARAMS } from '../folia/engines/partita';
import { StillEngine } from '../folia/engines/still';
import { TiltEngine, TILT_PARAMS } from '../folia/engines/tilt';
import { CladdaghEngine, CLADDAGH_PARAMS } from '../folia/engines/claddagh';
import { CadenzeEngine } from '../folia/engines/cadenze';
import { CappellaEngine, CAPPELLA_PARAMS } from '../folia/engines/cappella';
import { PendoloEngine, PENDOLO_PARAMS } from '../folia/engines/pendolo';
import { MetaphorEngine, METAPHOR_PARAMS } from '../folia/engines/metaphor';
import { MachiEngine, MACHI_PARAMS } from '../folia/engines/machi';
import { DioramaEngine, DIORAMA_PARAMS } from '../folia/engines/diorama';
import type { EngineParam, FoliaEngine } from '../folia/engines/types';
import { foliaLines, foliaTheme, rgbHex } from '../folia/adapt';
import { FoliaFrameMusic, sonnetLineLift } from '../folia/live';
import { fontStack } from '../text/fonts';
import type { LayerPurpose, WorldLayer } from '../core/layer';

interface Held {
  key: string;
  palette: RenderFrame['pal'];
  ambient: RenderFrame['ambient'];
  /** the style object it was last checked against (styles are replaced, never changed in place) */
  style: RenderFrame['style'];
  engine: FoliaEngine;
  /** its first preparation is done (live frames draw it only then; prepareWorld) */
  prepared: boolean;
  /** that preparation, while it runs */
  preparing: Promise<void> | null;
  /** ends the preparation when the runtime goes */
  abort: AbortController;
  /** the plans drawing with it (it goes with the last) */
  plans: Set<ScenePlan>;
}
/** The runtimes, by what they draw and what for (contentOf, purposeOf); and the one each plan draws with, for each
 *  purpose: the screen's and an export's are separate runtimes, so one never changes the other's size. */
const runtimes = new Map<string, Held>();
const heldBy: Record<LayerPurpose, WeakMap<ScenePlan, Held>> = { screen: new WeakMap(), offline: new WeakMap() };
const PURPOSES: LayerPurpose[] = ['screen', 'offline'];
const purposeOf = (f: Pick<RenderFrame, 'offline'>): LayerPurpose => (f.offline ? 'offline' : 'screen');
const runtimeKey = (purpose: LayerPurpose, content: string) => purpose + '|' + content;
const contents = new WeakMap<ScenePlan, { id: string; content: string }>();
/** What a style's runtime draws for a plan: its engine, the song (seed, length) and its lyrics as the style reads them. */
function contentOf(plan: ScenePlan, id: EngineId) {
  const hit = contents.get(plan);
  if (hit && hit.id === id) return hit.content;
  const content = JSON.stringify([
    id,
    seedOf(plan),
    plan.dur,
    plan.doc.meta.album || plan.doc.meta.al || '',
    foliaLines(plan.doc),
  ]);
  contents.set(plan, { id, content });
  return content;
}

/** The engines a style can name (the director is none of them). */
type WorldInput = ConstructorParameters<typeof SonnetEngine>[0] & { coverColors: string[] };
interface World {
  create: (input: WorldInput) => FoliaEngine;
  params: EngineParam[];
  usesCover: boolean;
  beatEffects?: (tuning: Record<string, unknown>) => Record<string, number>;
  /** whether it reads the song's drum hits as tuned (the drum stem is then read for the song: app/playback/drums.ts) */
  drums?: (tuning: Record<string, unknown>) => boolean;
  /** the settings its runtime is built from (its shaders compiled for them): a change of these makes it again, the
   *  rest is applied in place */
  builtFrom?: (tuning: Record<string, unknown>) => unknown;
}
const worlds = {
  sonnet: { create: (input) => new SonnetEngine(input), params: SONNET_PARAMS, usesCover: false },
  tempera: {
    create: (input) => new TemperaEngine(input),
    params: TEMPERA_PARAMS,
    usesCover: true,
    beatEffects: (tuning) => ({ 'tempera.inkFlash': Number(tuning.inkFlash ?? 1) }),
    // (the ink flash: struck on the drum hits)
    drums: (tuning) => Number(tuning.inkFlash ?? 1) > 0,
  },
  hanabi: {
    create: (input) => new HanabiEngine(input),
    params: HANABI_PARAMS,
    usesCover: false,
    beatEffects: (tuning) => ({
      'hanabi.beatBursts': Number(tuning.beatBursts ?? 1),
      'hanabi.beatPulse': Number(tuning.beatPulse ?? 1),
    }),
  },
  lumiere: { create: (input) => new LumiereEngine(input), params: LUMIERE_PARAMS, usesCover: false },
  classic: { create: (input) => new ClassicEngine(input), params: CLASSIC_PARAMS, usesCover: false },
  partita: { create: (input) => new PartitaEngine(input), params: PARTITA_PARAMS, usesCover: false },
  still: { create: (input) => new StillEngine(input), params: [], usesCover: false },
  tilt: { create: (input) => new TiltEngine(input), params: TILT_PARAMS, usesCover: false },
  claddagh: { create: (input) => new CladdaghEngine(input), params: CLADDAGH_PARAMS, usesCover: false },
  cadenze: { create: (input) => new CadenzeEngine(input), params: [], usesCover: false },
  cappella: { create: (input) => new CappellaEngine(input), params: CAPPELLA_PARAMS, usesCover: false },
  pendolo: {
    create: (input) => new PendoloEngine(input),
    params: PENDOLO_PARAMS,
    // (the cover on the watch face, when it is asked for)
    usesCover: true,
    beatEffects: (tuning) => ({ 'pendolo.drumhead': Number(tuning.drumhead ?? 1) }),
    // (仿真鼓面: struck on the drum hits)
    drums: (tuning) => Number(tuning.drumhead ?? 1) > 0,
  },
  fume: { create: (input) => new FumeEngine(input), params: FUME_PARAMS, usesCover: false },
  diorama: { create: (input) => new DioramaEngine(input), params: DIORAMA_PARAMS, usesCover: false },
  machi: {
    create: (input) => new MachiEngine(input),
    params: MACHI_PARAMS,
    usesCover: false,
    beatEffects: (tuning) => ({
      'machi.neonPulse': Number(tuning.neonPulse ?? 1),
      'machi.drumRipple': Number(tuning.drumRipple ?? 1),
      'machi.screenFlash': Number(tuning.screenFlash ?? 1),
    }),
    // (the ripples on wet ground and the screen's flash: struck on the drum hits)
    drums: (tuning) => Number(tuning.drumRipple ?? 1) > 0 || Number(tuning.screenFlash ?? 1) > 0,
  },
  metaphor: {
    create: (input) => new MetaphorEngine(input),
    params: METAPHOR_PARAMS,
    usesCover: false,
    beatEffects: (tuning) => ({ 'metaphor.annihilation': Number(tuning.annihilation ?? 1) }),
  },
  nebbia: {
    create: (input) => new NebbiaEngine(input),
    params: NEBBIA_PARAMS,
    usesCover: false,
    // (each effect with its parts at its own strength: upstream's parts untouched are at 1; one turned off is not
    // playing at all, so the rain falls back to the vocal band as upstream's does)
    beatEffects: (tuning) => {
      const out: Record<string, number> = {};
      const ride = Number(tuning.drizzleRide ?? 1),
        aqua = Number(tuning.aquaBeat ?? 1);
      if (ride > 0) for (const k of ['', ':bump', ':rain']) out['nebbia.drizzleRide' + k] = ride;
      if (aqua > 0) for (const k of ['', ':jelly', ':weed', ':bubble', ':spot']) out['nebbia.aquaBeat' + k] = aqua;
      return out;
    },
    // (the kick jolts the bus: 疏雨轻车 reads the drum hits)
    drums: (tuning) => Number(tuning.drizzleRide ?? 1) > 0,
    builtFrom: (tuning) => [tuning.behind ?? 'night', tuning.glass ?? 'rain'],
  },
} satisfies Record<string, World>;
export type EngineId = keyof typeof worlds;
export const ENGINES = Object.keys(worlds) as EngineId[];
export const isFoliaEngine = (id: string | undefined): id is EngineId => !!id && Object.hasOwn(worlds, id);

/** Each engine's own settings (the style pages draw their controls from these). */
export const ENGINE_PARAMS = Object.fromEntries(ENGINES.map((id) => [id, worlds[id].params])) as Record<
  EngineId,
  EngineParam[]
>;
/** A style's settings for an engine as drawn: each one's default (as its control shows it) where none is kept. */
function tuningOf(st: RenderFrame['style'], id: EngineId): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of ENGINE_PARAMS[id]) out[p.key] = p.def;
  return { ...out, ...(st.engp?.[id] ?? {}) };
}
export type { EngineParam };
/** Whether a style's picture reads the song's drum hits (a Folia theme's drum effect, turned up). */
export function styleReadsDrums(st: RenderFrame['style']) {
  const id = st.engine;
  if (!isFoliaEngine(id)) return false;
  const w: World = worlds[id];
  return !!w.drums?.(tuningOf(st, id));
}

/** Whether the frame's lyrics are an engine's (the director's word layers, transitions and dots are then left out). */
export const engineOf = (f: RenderFrame) => (isFoliaEngine(f.style.engine) ? f.style.engine : null);

function seedOf(plan: ScenePlan) {
  const d = plan.doc;
  return `${plan.titles.title}|${plan.titles.artist}|${d.lines.length}|${d.words[0]?.t ?? 0}|${d.lines.at(-1)?.text ?? ''}`;
}

/** What an engine for this frame is built from, and the key that says when that changed. */
function specOf(f: RenderFrame, id: EngineId) {
  const plan = f.plan,
    st = f.style,
    pal = f.pal;
  const sample = plan.doc.lines
    .slice(0, 8)
    .map((L) => L.text)
    .join('');
  const font = fontStack(st.font, sample);
  const theme = foliaTheme({
    name: st.name || '',
    bg: rgbHex(pal.bg),
    text: rgbHex(pal.text),
    accent: rgbHex(pal.accent),
    secondary: rgbHex(pal.flash),
    font: font.stack,
    weight: font.w,
    motion: Math.min(1, Math.max(0, (st.k.energy ?? 1) * 0.5)),
  });
  const tuning = tuningOf(st, id);
  // (the tuning is applied to a live engine in place: only what it was built from rebuilds it)
  const key = JSON.stringify([
    id,
    theme,
    st.k.size ?? 1,
    f.motion < 1,
    tuning.beatFx,
    tuning.credits,
    worlds[id].usesCover ? f.ambient.cols : null,
    (worlds[id] as World).builtFrom?.(tuning) ?? null,
  ]);
  return { key, theme, tuning };
}

function build(f: RenderFrame, id: EngineId, theme: ReturnType<typeof foliaTheme>, tuning: Record<string, unknown>) {
  const plan = f.plan,
    st = f.style;
  const common = {
    seed: seedOf(plan),
    lines: foliaLines(plan.doc),
    theme,
    duration: plan.dur,
    instrumental: plan.doc.words.length === 0,
    title: plan.titles.title,
    artist: plan.titles.artist,
    album: plan.doc.meta.album || plan.doc.meta.al || '',
    fontScale: st.k.size ?? 1,
    still: f.motion < 1,
    transparent: true,
    beatFx: tuning.beatFx !== false,
    credits: tuning.credits !== false,
    tuning,
    purpose: purposeOf(f),
  };
  const pal = f.pal;
  const coverColors = worlds[id].usesCover
    ? (f.ambient.cols.length ? f.ambient.cols : [pal.accent, pal.bg2, pal.text, pal.flash, pal.bg]).map(rgbHex)
    : [];
  return worlds[id].create({ ...common, coverColors });
}

/** The frame's engine runtime (made or rebuilt as needed), or null for the director. */
export function engineFor(f: RenderFrame): FoliaEngine | null {
  const id = engineOf(f),
    purpose = purposeOf(f),
    held = heldBy[purpose];
  if (!id) {
    releaseWorld(f.plan, purpose);
    return null;
  }
  // (the plan's own runtime, as long as it draws the same; the key is built once per style change, not per frame)
  let h = held.get(f.plan);
  if (h && h.engine.id !== id) {
    releaseWorld(f.plan, purpose);
    h = undefined;
  }
  if (h && h.style === f.style && h.palette === f.pal && h.ambient === f.ambient) return h.engine;
  if (!h) {
    h = runtimes.get(runtimeKey(purpose, contentOf(f.plan, id)));
    if (h) {
      h.plans.add(f.plan);
      held.set(f.plan, h);
    }
  }
  const { key, theme, tuning } = specOf(f, id);
  if (h && h.key === key) {
    h.style = f.style;
    h.palette = f.pal;
    h.ambient = f.ambient;
    h.engine.setTuning(tuning);
    return h.engine;
  }
  if (h) {
    // (built from something else — another look, other settings: rebuilt in place, for every plan drawing with it; the
    // picture it replaces is up, so the new one is made in the frame rather than covered while it is prepared)
    h.engine.destroy();
    Object.assign(h, { key, style: f.style, palette: f.pal, ambient: f.ambient, engine: build(f, id, theme, tuning) });
    return h.engine;
  }
  const content = contentOf(f.plan, id);
  const next: Held = {
    key,
    style: f.style,
    palette: f.pal,
    ambient: f.ambient,
    engine: build(f, id, theme, tuning),
    prepared: false,
    preparing: null,
    abort: new AbortController(),
    plans: new Set([f.plan]),
  };
  runtimes.set(runtimeKey(purpose, content), next);
  held.set(f.plan, next);
  return next.engine;
}

/** The plan draws no more (for one purpose, or at all): its runtime goes with the last plan drawing with it. An export
 *  lets its own go when it ends (engine/export.ts). */
export function releaseWorld(plan: ScenePlan, purpose?: LayerPurpose) {
  for (const p of purpose ? [purpose] : PURPOSES) {
    const h = heldBy[p].get(plan);
    if (!h) continue;
    heldBy[p].delete(plan);
    h.plans.delete(plan);
    if (h.plans.size) continue;
    h.abort.abort();
    h.engine.destroy();
    for (const [key, value] of runtimes) if (value === h) runtimes.delete(key);
  }
}

/** Whether a newer plan of the song draws with the runtime the one before drew with (a newer reading of the rhythm that
 *  leaves the lyrics as they were): it is handed over, and the picture does not change. */
export function retainWorld(previous: ScenePlan, next: ScenePlan, style: RenderFrame['style']) {
  const h = heldBy.screen.get(previous),
    id = style.engine;
  if (!h || !isFoliaEngine(id) || h.engine.id !== id) return false;
  if (runtimes.get(runtimeKey('screen', contentOf(next, id))) !== h) return false;
  h.plans.add(next);
  heldBy.screen.set(next, h);
  return true;
}
/** Whether two plans of a song would draw the same with the style (no runtime needed: a staged reading asks before it
 *  is put in place — render/worlds.ts, engine.ts trySwap). */
export function drawsSame(previous: ScenePlan, next: ScenePlan, style: RenderFrame['style']) {
  const id = style.engine;
  return isFoliaEngine(id) && contentOf(previous, id) === contentOf(next, id);
}

/** Prepares the frame's runtime (made now if it is not yet): its assets, its stage and the scene at the frame's time,
 *  made between frames. A runtime made for the screen is drawn only once this is done — the first build never lands in
 *  a frame the listener sees (the waiting cover shows meanwhile; offline frames, an export's, still build as they draw).
 *  One preparation per runtime, whoever asks; it ends with the runtime. `signal` only stops this wait for it. */
export async function prepareWorld(f: RenderFrame, signal?: AbortSignal) {
  if (!engineFor(f)) return;
  const h = heldBy[purposeOf(f)].get(f.plan);
  if (!h || h.prepared) return;
  if (!h.preparing) {
    const held = h;
    held.preparing = held.engine
      .prepare(
        { t: f.t, W: f.W, H: f.H, px: f.px, alpha: 1, playing: f.playing !== false, purpose: purposeOf(f) },
        held.abort.signal,
      )
      .then(() => {
        held.prepared = true;
      })
      .catch((e) => {
        if (!held.abort.signal.aborted) {
          // (it could not be prepared: drawn as it is, built in the frame as before)
          console.warn('[world] preparation', e);
          held.prepared = true;
        }
      })
      .finally(() => {
        held.preparing = null;
      });
  }
  const preparing = h.preparing;
  if (!signal) return preparing;
  await new Promise<void>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    void preparing?.finally(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    });
  });
}

/** Whether the runtime a plan draws with on the screen has all it loads in (its models, textures, type): null where the
 *  plan draws with none (the director's), or none is made for it yet. */
export function worldLoaded(plan: ScenePlan): boolean | null {
  const h = heldBy.screen.get(plan);
  return h ? h.prepared && h.engine.ready : null;
}

/** An engine still loading its assets (the engine keeps drawing frames until it is in, even paused). */
export const ENGINE_WAIT = { on: false };
const musicByEngine = new WeakMap<FoliaEngine, FoliaFrameMusic>();

/** The engine's layer for the frame (docs/records/WORLD-LAYERS.md), or null when it has none to show yet. */
export function engineLayer(f: RenderFrame, engine: FoliaEngine): WorldLayer | null {
  // (the beat effects a style asks for by id, at the strength its settings give)
  const tuning = isFoliaEngine(engine.id) ? tuningOf(f.style, engine.id) : {};
  const world: World | undefined = isFoliaEngine(engine.id) ? worlds[engine.id] : undefined;
  let music = musicByEngine.get(engine);
  if (!music) musicByEngine.set(engine, (music = new FoliaFrameMusic()));
  const playing = f.playing !== false;
  const lineLift =
    engine.id === 'sonnet' && !f.spectrum && f.plan.map.hasAudio ? sonnetLineLift(f.plan.map, f.t, playing) : undefined;
  // (a runtime made for the screen and not prepared yet: its preparation runs between frames, and the frame waits)
  const h = heldBy[purposeOf(f)].get(f.plan);
  if (!f.offline && h?.engine === engine && !h.prepared) {
    if (!h.preparing) void prepareWorld(f);
    ENGINE_WAIT.on = true;
    return null;
  }
  ENGINE_WAIT.on = !engine.ready;
  let layer: WorldLayer | null = null;
  music.frame(seedOf(f.plan), f.plan.map, world?.beatEffects?.(tuning) ?? {}, f.t, playing, f.spectrum, () => {
    layer = engine.render({
      t: f.t,
      W: f.W,
      H: f.H,
      px: f.px,
      alpha: f.view.effect,
      playing,
      lineLift,
      purpose: purposeOf(f),
      cover: f.media.cover,
    });
  });
  return layer;
}
