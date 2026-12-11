// A guide over the interface, one control at a time: the window dimmed round a light on the control, a card beside it
// saying what it is for, the light moving from one to the next. The classic pages' tour (views/Tour.tsx) and the
// space's on a phone (space/SpaceGuide.tsx) both draw theirs with it; which steps there are, and what they say, are
// theirs.
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import s from './Guide.module.css';

export { s as guideStyles };

/** the light's margin round the control it shows (CSS px) */
const PAD = 6;
/** the card's distance from the light, and from the window's edges (CSS px) */
const GAP = 12,
  EDGE = 12;

/** The control seen on the screen for a list of places (selectors, in the order written: the first seen wins — not
 *  the page's order), if any. */
export function guideTarget(at: string | undefined): HTMLElement | null {
  if (!at) return null;
  for (const el of at.split(',').flatMap((sel) => [...document.querySelectorAll<HTMLElement>(sel.trim())])) {
    const b = el.getBoundingClientRect();
    // (seen: laid out and not hidden — a fixed control, as the player bar, has no offset parent)
    if (
      b.width > 1 &&
      b.height > 1 &&
      b.bottom > 0 &&
      b.top < innerHeight &&
      el.checkVisibility({ visibilityProperty: true })
    )
      return el;
  }
  return null;
}

type Light = { x: number; y: number; w: number; h: number; r: number } | null;

/** One step of a guide: the light on `at` (none: the card alone, in the window's middle), and the card. The light and
 *  the card follow the control as long as the step is up (it may move: a resize, a bar settling). `focus` is the
 *  card's button that takes the focus as the step comes. */
export function GuideStep({
  at,
  stepKey,
  label,
  count,
  title,
  text,
  note,
  focus,
  children,
  testId,
}: {
  at?: string;
  /** the step's own name: the light and the card are placed again when it changes */
  stepKey: string;
  label: string;
  count?: string;
  title: ReactNode;
  text: ReactNode;
  note?: ReactNode;
  focus?: RefObject<HTMLElement | null>;
  /** the card's buttons */
  children: ReactNode;
  testId?: string;
}) {
  const [light, setLight] = useState<Light>(null),
    [card, setCard] = useState<{ left: number; top: number } | null>(null),
    cardEl = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let raf = 0;
    const place = () => {
      const el = guideTarget(at);
      let l: Light = null;
      if (el) {
        const b = el.getBoundingClientRect(),
          r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
        // (its corner round the control's, a margin out: one centre for both)
        l = { x: b.left - PAD, y: b.top - PAD, w: b.width + 2 * PAD, h: b.height + 2 * PAD, r: Math.min(r + PAD, 999) };
      }
      setLight((o) => (same(o, l) ? o : l));
      const c = cardEl.current;
      if (c) {
        const cw = c.offsetWidth,
          ch = c.offsetHeight;
        let left: number, top: number;
        if (!l) {
          left = (innerWidth - cw) / 2;
          top = (innerHeight - ch) / 2;
        } else {
          // below the light if it fits, else above, else beside it; along it, as near its middle as the window lets
          const below = l.y + l.h + GAP,
            above = l.y - GAP - ch;
          if (below + ch <= innerHeight - EDGE) top = below;
          else if (above >= EDGE) top = above;
          else top = Math.max(EDGE, Math.min(innerHeight - EDGE - ch, l.y + l.h / 2 - ch / 2));
          left = l.x + l.w / 2 - cw / 2;
          if (top !== below && top !== above) left = l.x - GAP - cw >= EDGE ? l.x - GAP - cw : l.x + l.w + GAP;
        }
        left = Math.max(EDGE, Math.min(innerWidth - EDGE - cw, left));
        setCard((o) => (o && Math.abs(o.left - left) < 0.5 && Math.abs(o.top - top) < 0.5 ? o : { left, top }));
      }
      raf = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(raf);
  }, [at, stepKey]);
  useLayoutEffect(() => {
    focus?.current?.focus({ preventScroll: true });
  }, [stepKey, focus]);
  return (
    <div className={s.tour} data-test={testId} data-step={stepKey} role="dialog" aria-modal="true" aria-label={label}>
      {/* (the window dimmed round the light: its shadow; with no control, the whole window) */}
      <i
        className={s.light}
        data-none={!light || undefined}
        style={
          light
            ? { left: light.x, top: light.y, width: light.w, height: light.h, borderRadius: light.r }
            : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 }
        }
        aria-hidden="true"
      />
      <div
        ref={cardEl}
        className={s.card + ' glass'}
        data-placed={!!card || undefined}
        style={card ? { left: card.left, top: card.top } : undefined}
      >
        {count && <small className={s.count}>{count}</small>}
        <b className={s.title}>{title}</b>
        <p className={s.text}>{text}</p>
        {note && <small className={s.note}>{note}</small>}
        <div className={s.acts}>{children}</div>
      </div>
    </div>
  );
}

function same(a: Light, b: Light) {
  if (!a || !b) return a === b;
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.w - b.w) < 0.5 &&
    Math.abs(a.h - b.h) < 0.5 &&
    a.r === b.r
  );
}
