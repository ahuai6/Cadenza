// 雾笺's stroke-order data. Upstream downloads AnimCJK's stroke medians at build time into nebbia-strokes.json (Arphic
// Public License) and reads it at run time; Cadenza does not ship that data, so every glyph is traced along the font's
// skeleton, as upstream does when the file is missing.
export type NebbiaStrokeData = Record<string, [number, number][][]>;

/** The stroke data: none in Cadenza (see the header). */
export const loadNebbiaStrokes = (): Promise<NebbiaStrokeData | null> => Promise.resolve(null);

/** A character's stroke medians: none, so the skeleton is traced. */
export const getNebbiaStrokeMedians = (_ch: string): [number, number][][] | null => null;
