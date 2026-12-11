// The line read-head Folia's players hand their styles (upstream's findLatestActiveLineIndex).
import type { Line } from '../vendor/types';

/** The line playing at `time`: the latest one started whose render end has not passed; -1 in a gap or before. */
export function lineIndexAt(lines: Line[], time: number) {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line || time < line.startTime) continue;
    if (time <= (line.renderHints?.renderEndTime ?? line.endTime)) return index;
  }
  return -1;
}
