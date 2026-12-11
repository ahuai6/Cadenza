// The test page: an engine on a full-window canvas, driven by the render tests through window.H.
import {
  Engine,
  Session,
  exportVideo,
  openFrameSource,
  FONTS,
  fontStack,
  ensureFont,
  type SessionSpec,
} from '../engine';
import { DEMO_LYRICS, DEMO_SONG } from '../theme/demo';
import { presetStyle, normalizeStyle, pairingStyle, PAIRINGS, type Style } from '../theme/style';
import * as director from '../director';
import * as lyrics from '../render/lyrics';
import { drawFrame, PROFILE } from '../render/renderer';
import { effects } from '../render/effects/registry';
import { STATS as glyphStats } from '../render/glyphs';
import * as rhythm from '../rhythm';
import { neuralRhythm } from '../rhythm/neural';
import { setGfx, gfx, setGpuLyrics } from '../render/gfx';
import { SonnetEngine } from '../folia/engines/sonnet';
import { TemperaEngine } from '../folia/engines/tempera';
import { HanabiEngine } from '../folia/engines/hanabi';
import { LumiereEngine } from '../folia/engines/lumiere';
import { FumeEngine } from '../folia/engines/fume';
import { NebbiaEngine } from '../folia/engines/nebbia';
import { ClassicEngine } from '../folia/engines/classic';
import { PartitaEngine } from '../folia/engines/partita';
import { StillEngine } from '../folia/engines/still';
import { TiltEngine } from '../folia/engines/tilt';
import { CladdaghEngine } from '../folia/engines/claddagh';
import { CadenzeEngine } from '../folia/engines/cadenze';
import { CappellaEngine } from '../folia/engines/cappella';
import { PendoloEngine } from '../folia/engines/pendolo';
import { MetaphorEngine } from '../folia/engines/metaphor';
import { MachiEngine } from '../folia/engines/machi';
import { DioramaEngine } from '../folia/engines/diorama';
import { foliaLines, foliaTheme } from '../folia/adapt';
import * as backgrounds from '../folia/backgrounds';
import * as beat from '../folia/vendor/services/beatFx/beatFxLive';
import { engineFor } from '../render/engines';
import { setLiquidGpu } from '../render/liquidGl';
import * as pixi from 'pixi.js';
import { Compositor } from '../core/compositor';
import { BLEND_MODES, composite } from '../core/blend';
import { HostHandle } from '../folia/host';

const canvas = document.createElement('canvas');
const engine = new Engine(canvas, { audioContext: () => new AudioContext() });
engine.mount(document.getElementById('host')!);
const env = {
  lang: 'zh-Hant',
  labels: { composer: '作曲', lyricist: '作詞', artist: '演唱' },
  viewAspect: () => engine.viewAspect(),
};
async function open(spec: Partial<SessionSpec> & { theme?: string; cut?: string; bg?: string } = {}) {
  // (the harness is handed a stored style as the tests wrote it)
  let style = spec.style as Partial<Style> | undefined;
  if (!style && spec.theme) {
    style = presetStyle(spec.theme);
    if (spec.cut || spec.bg) {
      style = normalizeStyle({
        ...style,
        preset: 'custom',
        ...(spec.cut ? { cut: spec.cut } : {}),
        ...(spec.bg ? { bgStyle: spec.bg } : {}),
      });
    }
  }
  if (style) style = { ...style, aspect: 'fill' };
  const s = await Session.open(
    {
      key: 'h',
      lyrics: spec.lyrics ?? DEMO_LYRICS,
      song: spec.song ?? DEMO_SONG,
      bpm: spec.bpm ?? 120,
      style,
      coverUrl: spec.coverUrl,
      audio: spec.audio,
      analysis: spec.analysis,
    },
    env,
  );
  engine.show(s, { play: false });
  await engine.setView('effect');
  engine.handoff.jump(1);
  return s;
}
(window as Window & { H?: unknown }).H = {
  PROFILE,
  GPU_STATS: lyrics.GPU_STATS,
  setGpuLyrics,
  fonts: { FONTS, fontStack, ensureFont },
  exportVideo,
  openFrameSource,
  engine,
  open,
  director,
  lyrics,
  drawFrame,
  effects,
  Session,
  setCulling: lyrics.setCulling,
  glyphStats,
  rhythm,
  neuralRhythm,
  setGfx,
  gfx,
  setLiquidGpu,
  // (the frame compositor and its reference: tests/render.cjs compose)
  compositor: { Compositor, BLEND_MODES, composite },
  // (the themes as the panel offers them, for a session opened with one: the Android probe's frame times)
  pairings: { list: PAIRINGS.map((p) => p.id), style: (id: string) => pairingStyle(id) },
  // (the Folia styles' runtimes on their own: tests/folia-compare.cjs measures them against Folia's)
  folia: {
    SonnetEngine,
    TemperaEngine,
    HanabiEngine,
    LumiereEngine,
    FumeEngine,
    NebbiaEngine,
    ClassicEngine,
    PartitaEngine,
    StillEngine,
    TiltEngine,
    CladdaghEngine,
    CadenzeEngine,
    CappellaEngine,
    PendoloEngine,
    MetaphorEngine,
    MachiEngine,
    DioramaEngine,
    foliaLines,
    foliaTheme,
    backgrounds,
    beat,
    engineFor,
    HostHandle,
    pixi,
  },
};
// (the neural engine is off unless a test points it at its models: the other render tests stay on the built-in analysis)
rhythm.setRhythmEngine('dsp');
