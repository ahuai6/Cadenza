// Folia's lyric parser core (src/utils/lyrics/parserCore.ts) as the styles use it: only how an interlude line is told.
// Cadenza parses lyrics itself (src/lyrics); its interlude lines carry the same full text (folia/lines.ts).
import type { Line } from '../vendor/types';

export const INTERLUDE_FULL_TEXT = '......';

export const isInterludeLine = (line: Pick<Line, 'fullText'>): boolean => line.fullText === INTERLUDE_FULL_TEXT;
