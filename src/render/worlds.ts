/* Visual worlds: who lays out, moves and draws a song's words in the effect lyrics — Cadenza's director, or a Folia
   style with a runtime of its own (render/engines.ts). Each is registered once with what it can do, and everything
   that depends on it reads those capabilities, never the style's id: the planning (the director's whole plan, or a
   plan of what every world shares: director/plan.ts stagePlan), the camera, which effects compose over it, and where a
   newer reading of the rhythm may take its place (docs/VISUAL-WORLDS.md). */
import type { Style } from '../theme/style';
import { ENGINES, ENGINE_PARAMS, isFoliaEngine, type EngineParam } from './engines';

export interface WorldCaps {
  /** who lays out and moves the words: the director (its layout, camera, passages and transitions), or the world */
  layout: 'director' | 'own';
  /** where a newer reading of the rhythm replaces the one shown: at the peak of the director's blur transition, or, for
   *  a world whose picture it changes, as the next lyric line begins (one whose picture it does not change takes it
   *  at once: engine.ts trySwap) */
  swap: 'passage' | 'line';
}
export interface VisualWorld {
  id: string;
  caps: WorldCaps;
  /** its own settings, as the style pages show them */
  params: EngineParam[];
}

const DIRECTOR: VisualWorld = { id: 'director', caps: { layout: 'director', swap: 'passage' }, params: [] };
const FOLIA = Object.fromEntries(
  ENGINES.map((id) => [id, { id, caps: { layout: 'own', swap: 'line' }, params: ENGINE_PARAMS[id] } as VisualWorld]),
);
export const WORLDS: readonly VisualWorld[] = [DIRECTOR, ...Object.values(FOLIA)];

/** The world a style's lyrics are in. */
export const worldOf = (style: Pick<Style, 'engine'>): VisualWorld =>
  isFoliaEngine(style.engine) ? FOLIA[style.engine] : DIRECTOR;
/** Who lays out and moves its words (worldOf(style).caps.layout). */
export const layoutOf = (style: Pick<Style, 'engine'>) => worldOf(style).caps.layout;
