// The engine's public face: sessions, the engine, media, handoff, export.
export { Engine, type View, type Tick, type RenderSettings } from './engine';
export { Session, loadImage, type SessionSpec, type SessionEnv } from './session';
export { AudioClock, type AudioLike, type ExternalOut } from './audio';
export { PcmPlayer, PcmTrack, type PcmSourceSpec, type PcmEvent, type PcmMeta } from './stream/pcm-player';
export { VideoSource, MvSource } from './media';
export { Handoff, type HandoffSpec, type HandoffLine, type HandoffCover, type WinRect } from './handoff';
export { configure, type EngineConfig } from './config';
export { PLAN_STATS } from './planner';
export { DEBUG } from './debug';
export { GPU_STATS } from '../render/lyrics';
export type { PerfStats } from './engine';
export {
  exportVideo,
  openFrameSource,
  estimate,
  exportSize,
  blobSink,
  type ExportOptions,
  type ExportResult,
  type Sink,
} from './export';

/* ---- what the interface may use from the layers under the engine ----
   The app imports only from here (and from core, theme and i18n): a rebuilt interface needs nothing else, and
   tests/unit/arch.test.ts keeps it so. */
export { accentClock } from '../rhythm';
export {
  analyzeInBackground,
  analyzePcm,
  analyzeHead,
  extendHead,
  loudnessInBackground,
  RHYTHM_VERSION,
  isCurrent,
  checkAnalysis,
  balanceDb,
  rhythmEngine,
  neuralDrums,
  neuralStatus,
  neuralRecheck,
  RhythmPreview,
  type RhythmAnalysis,
  type RhythmPreviewUpdate,
  type RhythmTaskStage,
  type RhythmEngine,
  type NativeRuntime,
} from '../rhythm';
export { parseLyrics, asTimedLrc, CUE_SYMBOLS } from '../lyrics/parse';
export { dropCompanionCredits, dropCredits } from '../lyrics/credits';
export { isTtml, ttmlTracks, ttmlTime, ttmlToLrc, lrcToTtml } from '../lyrics/ttml';
export {
  addTranslations,
  appendTtmlLine,
  applyTimedTtmlText,
  emptyTtml,
  keepTtmlLanguage,
  ttmlWithTracks,
  type TtmlTracks,
  mergeAuxiliaryLyrics,
  openTtml,
  readableTtml,
  removeTtmlLanguage,
  replaceTtmlTrack,
  timedTtmlText,
  updateTtml,
} from '../lyrics/document';
export { subLines, splitBrackets } from '../lyrics/subs';
export {
  alignImport,
  applyImport,
  importSources,
  importTargets,
  type ImportMatch,
  type ImportSource,
  type ImportTarget,
} from '../lyrics/translation-import';
export {
  parseLrcRows,
  editLrc,
  addLrcRow,
  removeLrcRow,
  lrcRowText,
  lrcSeconds,
  isLrcTime,
  withLrcLines,
  retimeLrc,
  wordFormat,
  backToWordFormat,
  READING_MARK,
  type LrcRow,
} from '../lyrics/lrc-rows';
export { autoSpacing, spacingKey, type Spacing } from '../lyrics/spacing';
export { loadSegmenter } from '../text/segment';
export type { Line as LyricLine } from '../lyrics/model';
export type { SongInfo } from '../director/titles';
export { LYRIC_TYPES } from '../director/lyrictypes';
export { ASPECTS, cameraPrograms } from '../director';
export { transitions } from '../render/transitions';
export { FONTS, FONT_KINDS, fontStack, ensureFont, type Face, type FontKind } from '../text/fonts';
export { effects, effect, effectSupported, type Param as EffectParam } from '../render/effects/registry';
export { ENGINES, ENGINE_PARAMS, isFoliaEngine, styleReadsDrums, type EngineParam } from '../render/engines';
export { WORLDS, worldOf, layoutOf, type VisualWorld, type WorldCaps } from '../render/worlds';
export type { GfxMode } from '../render/gfx';
// the window's ground, the library's covers under the glass and the glass itself (docs/design/new-ui.md)
export {
  HomeRenderer,
  MAX_BLOBS,
  MAX_BLOCKS,
  COVER_TEX,
  COVER_LAYERS,
  type HomeFrame,
  type HomeTile,
  type Rgb,
} from '../render/home/renderer';
export {
  gridFor,
  collage,
  windowCells,
  planeCells,
  seenArea,
  readyArea,
  driftVelocity,
  PlaneCovers,
  type Grid,
  type Span,
  type Placed,
  type PlaneCell,
} from '../render/home/layout';
