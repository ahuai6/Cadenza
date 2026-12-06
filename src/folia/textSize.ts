// The type sizes Folia's styles set, snapped to a grid. They size their type continuously — a fit loop that shrinks a
// shot until it fits, a hierarchy scale per word, a zoom per shot — so nearly every line asked the browser for a face at
// a size it had never set: each such size cost a new set of font metrics, its measuring again from nothing (pretext's
// cache is keyed by the size) and its glyphs drawn anew. On a song with a line every half second that came to tens of
// milliseconds per line, in the frame (Tempera up to 121 ms, Sonnet 41 ms; 4.0.0). Sizes are snapped to steps 2% apart,
// within 1% of what was asked, and the same grid is used to measure (shim/pretext.ts) and to draw (pixi.ts), so a word
// is laid out at the size it is drawn at and a size once set serves every later line near it.

/** the ratio between two neighbouring sizes of the grid */
export const TEXT_SIZE_STEP = 1.02;
const LOG_STEP = Math.log(TEXT_SIZE_STEP);

/** A size in px on the grid (hundredths of a px, so the font strings built from it stay the same string). */
export function snapTextSize(px: number): number {
  if (!(px > 0) || !Number.isFinite(px)) return px;
  return Math.round(Math.exp(Math.round(Math.log(px) / LOG_STEP) * LOG_STEP) * 100) / 100;
}

// (a CSS font shorthand's size is its first length in px: "700 34.5px Family", "italic 20px/1.2 Family")
const SIZE_PX = /(\d*\.?\d+)px/;
/** A CSS font shorthand with its size on the grid. */
export const snapFontSpec = (font: string) => font.replace(SIZE_PX, (_, n: string) => snapTextSize(+n) + 'px');
