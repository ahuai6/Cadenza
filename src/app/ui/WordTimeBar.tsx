// A line's words along its time, each word's start a handle to drag (or to step with the arrow keys): the word timing
// of the lyric editor made visible and movable (4.0.0 phase 7), beside the fields that type the times exactly. A start
// moves between its neighbours' and is written when it is let go, as a typed time is.
import { useRef, useState } from 'react';
import { tx } from '../../i18n';
import s from './WordTimeBar.module.css';

export interface BarWord {
  text: string;
  /** when the word starts (seconds), or null where it has no time of its own */
  t: number | null;
}
/** the least a word may last next to its neighbour, as a handle is dragged (seconds) */
const MIN_GAP = 0.02;
/** an arrow key's step, and with Shift (seconds) */
const STEP = 0.01,
  BIG_STEP = 0.1;

export function WordTimeBar({
  words,
  start,
  end,
  line,
  onMove,
}: {
  words: BarWord[];
  /** the line's own span on the bar (seconds) */
  start: number;
  end: number;
  /** the line's number, for the handles' names */
  line: number;
  /** a word's start moved: k, the new time (seconds) */
  onMove: (k: number, t: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ k: number; t: number } | null>(null);
  const span = Math.max(0.1, end - start);
  const at = (k: number) => (drag && drag.k === k ? drag.t : words[k].t);
  const pc = (t: number) => ((Math.min(end, Math.max(start, t)) - start) / span) * 100 + '%';
  // (a start stays after the timed word before it and before the timed word after it)
  const bounds = (k: number) => {
    let lo = start,
      hi = end;
    for (let j = k - 1; j >= 0; j--)
      if (words[j].t != null) {
        lo = words[j].t! + MIN_GAP;
        break;
      }
    for (let j = k + 1; j < words.length; j++)
      if (words[j].t != null) {
        hi = words[j].t! - MIN_GAP;
        break;
      }
    return [lo, Math.max(lo, hi)] as const;
  };
  const clampAt = (k: number, t: number) => {
    const [lo, hi] = bounds(k);
    return Math.round(Math.min(hi, Math.max(lo, t)) * 1000) / 1000;
  };
  const timeAt = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    return start + ((clientX - r.left) / Math.max(1, r.width)) * span;
  };
  const timed = words.map((w, k) => (w.t != null ? k : -1)).filter((k) => k >= 0);
  return (
    <div className={s.bar} ref={box} data-test="word-bar">
      {timed.map((k, n) => {
        const t = at(k)!,
          next = n + 1 < timed.length ? at(timed[n + 1])! : end;
        return (
          <span key={'w' + k} className={s.word} style={{ left: pc(t), width: `calc(${pc(next)} - ${pc(t)})` }}>
            {words[k].text}
          </span>
        );
      })}
      {timed.map((k) => (
        <span
          key={'h' + k}
          className={s.handle}
          role="slider"
          tabIndex={0}
          aria-label={tx('ly.wordHandle', { n: line, k: k + 1 })}
          aria-valuemin={start}
          aria-valuemax={end}
          aria-valuenow={at(k)!}
          aria-valuetext={at(k)!.toFixed(2) + ' s'}
          data-drag={drag?.k === k || undefined}
          style={{ left: pc(at(k)!) }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            setDrag({ k, t: words[k].t! });
          }}
          onPointerMove={(e) => {
            if (drag?.k === k) setDrag({ k, t: clampAt(k, timeAt(e.clientX)) });
          }}
          onPointerUp={(e) => {
            e.currentTarget.releasePointerCapture(e.pointerId);
            if (drag?.k === k && Math.abs(drag.t - words[k].t!) >= 0.005) onMove(k, drag.t);
            setDrag(null);
          }}
          onPointerCancel={() => setDrag(null)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const step = (e.shiftKey ? BIG_STEP : STEP) * (e.key === 'ArrowLeft' ? -1 : 1);
            const t = clampAt(k, words[k].t! + step);
            if (t !== words[k].t) onMove(k, t);
          }}
        />
      ))}
    </div>
  );
}
/** A time as an LRC writes it: mm:ss.xx */
export const lrcTimeText = (t: number) => {
  const cs = Math.round(Math.max(0, t) * 100);
  return (
    String(Math.floor(cs / 6000)).padStart(2, '0') +
    ':' +
    String(Math.floor(cs / 100) % 60).padStart(2, '0') +
    '.' +
    String(cs % 100).padStart(2, '0')
  );
};
/** A time as a TTML writes it, in the way the one it replaces was written: mm:ss.mmm, or seconds ("12.345s", "12.345") */
export const ttmlTimeText = (t: number, like = '') => {
  const ms = Math.round(Math.max(0, t) * 1000),
    was = like.trim();
  if (/^\d+(?:\.\d+)?s$/.test(was)) return (ms / 1000).toFixed(3) + 's';
  if (/^\d+(?:\.\d+)?$/.test(was)) return (ms / 1000).toFixed(3);
  return (
    String(Math.floor(ms / 60000)).padStart(2, '0') +
    ':' +
    String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  );
};
