// Text that never ends in an ellipsis: when it fits it simply stands; when it is longer than its place it slides slowly
// to its end and back (a pause at each end), the edges fading, so the whole of it can be read.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import s from './Marquee.module.css';

export function Marquee({ children, className }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLSpanElement>(null),
    inner = useRef<HTMLSpanElement>(null),
    [d, setD] = useState(0);
  useLayoutEffect(() => {
    const b = box.current,
      i = inner.current;
    if (!b || !i) return;
    // (not laid out — a page not shown, display: none — measures nothing: what was measured stands. Measured then as
    // all overflow, the text was set scrolling and set back the moment the page showed, a flash every time it opened)
    // (measured against the box's content, its padding left out: running, the box takes 14 px or more each side for the faded
    // edges, and a text a little longer than its place — half a character — measured as fitting once it ran, stopped,
    // and was never set running at all, 4.0.0-alpha.30. Layout widths, which a sheet's scale while it slides leaves be)
    const f = () => {
      if (!b.getClientRects().length) return;
      const st = getComputedStyle(b),
        room = b.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight);
      setD(Math.max(0, Math.ceil(i.offsetWidth - room)));
    };
    f();
    const ro = new ResizeObserver(f);
    ro.observe(b);
    ro.observe(i);
    return () => ro.disconnect();
  }, [children]);
  const run = d > 0;
  // (the time: the distance at about 28 px a second, and the pauses)
  return (
    <span
      ref={box}
      className={s.mq + (className ? ' ' + className : '')}
      data-run={run || undefined}
      // (longer than its place: the tooltips show the whole of it, as they do a text cut with an ellipsis — tips.ts)
      data-cut={run || undefined}
      style={run ? ({ '--mq-d': `${d}px`, '--mq-t': `${(4 + d / 28).toFixed(1)}s` } as React.CSSProperties) : undefined}
    >
      <span ref={inner} className={s.in}>
        {children}
      </span>
    </span>
  );
}
