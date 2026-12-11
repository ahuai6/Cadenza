// A page's turn (ui/kit.tsx Turn) made at once, with no fade, for a move made under something that hides it — the
// poster wall's own leaving and coming back over the library (Wall.tsx, actions/jump.ts). Faded under it, the library
// was seen to change its shelf and turn to the album as the wall went (the listener, 2026-12-11).

/** how long after turnAtOnce a turn still takes it: the turn begins on the render that follows (ms) */
const AT_ONCE_MS = 250;
let atOnceAt = -Infinity;

/** The next turn of a page is made at once. */
export function turnAtOnce() {
  atOnceAt = performance.now();
}

/** Whether a turn beginning now is to be made at once. */
export const turnsAtOnce = () => performance.now() - atOnceAt < AT_ONCE_MS;
