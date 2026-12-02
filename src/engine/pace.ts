/* When the next frame is drawn under a frame-rate cap (settings: fps). The cap is kept as a whole number of the display's
   frames, the one nearest to it — every second frame at 240 Hz for 120 — so the frames stay evenly spaced: a cap between
   two (120 at 165 Hz) would draw by turns one and two display frames apart, or, timed against the cap alone, settle on
   every second frame (82 at 165 Hz), below the cap and below drawing every frame. Before the display's frame time is
   known, the cap's own interval is used. */

/** Whether a frame is due at `now` (ms), the last drawn at `last`, under a cap of `fps` (0: none), on a display whose
 *  frames come every `refresh` ms (Infinity: not known yet). */
export function frameDue(now: number, last: number, fps: number, refresh: number): boolean {
  if (!(fps > 0)) return true;
  const cap = 1000 / fps;
  if (!isFinite(refresh) || refresh <= 0) return now - last >= cap - 1.5;
  const every = Math.max(1, Math.round(cap / refresh));
  // (half a display frame early still counts: frame callbacks come a little early or late)
  return now - last >= (every - 0.5) * refresh;
}
