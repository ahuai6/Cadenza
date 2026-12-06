import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../ui/icons';
import s from './PageBack.module.css';

/** A secondary page's way back (an album, a playlist, an online source's list): a glass capsule at the top of the page,
 *  "‹ the page above", held under the title bar while the page scrolls, and sinking a little as the page runs under it
 *  (by the distance scrolled, never eased on its own: eased, it ran on past its place and came back as the page returned
 *  to its top, 4.0.0 — the listener). Esc and the mouse's back button step back too (actions/boot.ts, stepBack). `children`: what stays in reach beside
 *  it at the page's top (the online page's choice of source), held there with it on the same glass. */
/** how far the capsule sinks (px) and over how much scroll (px) it gets there */
const SINK_PX = 4,
  SINK_SCROLL = 24;
export function PageBack({ label, onBack, children }: { label: string; onBack: () => void; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null),
    [under, setUnder] = useState(false);
  useEffect(() => {
    const sheet = box.current?.closest<HTMLElement>('[data-scroll]');
    if (!sheet) return;
    // (a state change only when it flips: the scroll itself renders nothing; the sink is written on the slot)
    const slot = box.current!;
    const on = () => {
      setUnder(sheet.scrollTop > 2);
      slot.style.setProperty('--sink', Math.min(sheet.scrollTop, SINK_SCROLL) * (SINK_PX / SINK_SCROLL) + 'px');
    };
    on();
    sheet.addEventListener('scroll', on, { passive: true });
    return () => sheet.removeEventListener('scroll', on);
  }, []);
  return (
    <div ref={box} className={s.slot}>
      <button type="button" className={s.back} data-under={under || undefined} data-test="page-back" onClick={onBack}>
        <Icon n="chevronLeft" size={16} />
        <span>{label}</span>
      </button>
      {children && (
        <div className={s.aside} data-under={under || undefined}>
          {children}
        </div>
      )}
    </div>
  );
}
