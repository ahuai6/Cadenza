// The letters a list sorted by them is filed under, down its right side on a faint grey rail: the letter at the top of
// the view marked, a press or a drag along the rail goes to the first song of the letter under the pointer (a letter
// the list has none of goes to the next one it has). The rail stays in view as the list scrolls.
import { useEffect, useRef, useState } from 'react';
import { tx } from '../../i18n';
import { RAIL } from './initials';
import s from './LetterRail.module.css';

export function LetterRail({
  letters,
  jump,
  here,
}: {
  /** each letter the list has, with the index of its first song */
  letters: Map<string, number>;
  /** scroll the list so that this index is at the top */
  jump(i: number): void;
  /** the letter of the song at the top of the view now */
  here(): string | null;
}) {
  const rail = useRef<HTMLDivElement>(null),
    [cur, setCur] = useState<string | null>(null),
    [held, setHeld] = useState<string | null>(null);
  const read = useRef(here),
    pinned = useRef(false);
  read.current = here;
  useEffect(() => {
    const sc = rail.current?.closest<HTMLElement>('[data-scroll]');
    if (!sc) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      // (a letter just chosen on the rail stays marked until the page is scrolled by hand)
      if (!pinned.current) setCur(read.current());
    };
    const byHand = () => {
      pinned.current = false;
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    sc.addEventListener('scroll', later, { passive: true });
    for (const e of ['wheel', 'keydown', 'touchstart'] as const) sc.addEventListener(e, byHand, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      sc.removeEventListener('scroll', later);
      for (const e of ['wheel', 'keydown', 'touchstart'] as const) sc.removeEventListener(e, byHand);
    };
  }, [letters]);
  /** the letter under a pointer at clientY, and where it goes: its own first song, or the next letter's */
  const at = (y: number) => {
    const el = rail.current;
    if (!el) return null;
    const r = el.getBoundingClientRect(),
      k = Math.max(0, Math.min(RAIL.length - 1, Math.floor(((y - r.top) / r.height) * RAIL.length)));
    for (let j = k; j < RAIL.length; j++) if (letters.has(RAIL[j])) return { shown: RAIL[k], to: RAIL[j] };
    for (let j = k - 1; j >= 0; j--) if (letters.has(RAIL[j])) return { shown: RAIL[k], to: RAIL[j] };
    return null;
  };
  const go = (y: number) => {
    const hit = at(y);
    if (!hit) return;
    setHeld(hit.shown);
    pinned.current = true;
    jump(letters.get(hit.to)!);
    setCur(hit.to);
  };
  return (
    <div className={s.slot}>
      <div
        ref={rail}
        className={s.rail}
        data-acrylic=""
        data-tour="rail"
        // (its foot rounded where the page's foot cuts it, as the list's is: ui/foot-cut.ts)
        data-foot-rail=""
        role="navigation"
        aria-label={tx('s.letters')}
        data-held={held !== null || undefined}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          go(e.clientY);
        }}
        onPointerMove={(e) => {
          if (held !== null && e.currentTarget.hasPointerCapture(e.pointerId)) go(e.clientY);
        }}
        onPointerUp={() => setHeld(null)}
        onPointerCancel={() => setHeld(null)}
      >
        {RAIL.map((k) => (
          <span key={k} data-has={letters.has(k) || undefined} data-cur={k === cur || undefined}>
            {k}
          </span>
        ))}
      </div>
      {/* (while it is held, the letter under the pointer, large, beside the rail) */}
      {held !== null && (
        <b className={s.bubble} aria-hidden="true">
          {held}
        </b>
      )}
    </div>
  );
}
