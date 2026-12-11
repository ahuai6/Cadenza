// The interface's tour: on the first start (and from the foot of the settings), one control at a time is lit on a
// dimmed window with a card beside it saying what it is for, the light moving from one to the next. It ends with the
// online sources: their button is shown for it, and with no source on it asks whether to connect one now — the guide
// the first start had on its own until 4.2 (the listener, 2026-12-10/11). Skipped at any step; never started again
// by itself. Steps whose control is not on the screen (no song chosen yet: no player bar) are passed over.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { tx } from '../../i18n';
import { settings, useStore, remember, keep } from '../state';
import { online } from '../online';
import { form } from '../form';
import { Button } from '../ui/kit';
import { openSettingsAt } from './Settings';
import { tour, startTour } from './tour-state';
import s from './Tour.module.css';

export { tour, startTour };

/** how long after the start the tour comes on its own: the library is drawn first, and the tour does not arrive with it */
const DUE_MS = 1600;
const SEEN = 'tour.v1';
/** the light's margin round the control it shows (CSS px) */
const PAD = 6;
/** the card's distance from the light, and from the window's edges (CSS px) */
const GAP = 12,
  EDGE = 12;

interface Step {
  id: string;
  /** where the control is: the first of these seen on the screen (none: the card alone, in the window's middle) */
  at?: string;
  /** its words differ on a touch screen */
  touch?: boolean;
}
const STEPS: Step[] = [
  { id: 'welcome' },
  { id: 'places', at: '[data-test="foot-places"], [data-test="places"]' },
  { id: 'shelves', at: '[data-tour="shelves"]' },
  { id: 'songs', at: '[data-tour="songs"]', touch: true },
  { id: 'rail', at: '[data-tour="rail"]' },
  { id: 'dock', at: '[data-test="listening-dock"]', touch: true },
  { id: 'edit', at: '[data-test="edit-mode"]' },
  { id: 'space', at: '[data-test="enter-space"]' },
  { id: 'settings', at: '[data-page="settings"]' },
  { id: 'online', at: '[data-page="online"]' },
];

/** the control seen on the screen for a step, if any */
function targetOf(step: Step): HTMLElement | null {
  if (!step.at) return null;
  for (const el of document.querySelectorAll<HTMLElement>(step.at)) {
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
/** whether a step is there to be shown: no control, its control on the screen, or the online sources (their button is
 *  shown for the step) */
const there = (x: Step) => !x.at || x.id === 'online' || !!targetOf(x);
/** the step from `i` on, going `dir`, that is there */
function seek(i: number, dir: 1 | -1): number {
  for (let k = i; k >= 0 && k < STEPS.length; k += dir) if (there(STEPS[k])) return k;
  return -1;
}

type Light = { x: number; y: number; w: number; h: number; r: number } | null;

export function Tour() {
  const { step } = useStore(tour),
    hints = useStore(settings, (x) => x.hints === true),
    known = useStore(online, (x) => x.sources.length > 0),
    anyOn = useStore(online, (x) => x.sources.some((src) => src.on)),
    touch = useStore(form, (f) => f.phone),
    [light, setLight] = useState<Light>(null),
    [card, setCard] = useState<{ left: number; top: number } | null>(null),
    cardEl = useRef<HTMLDivElement>(null),
    next = useRef<HTMLButtonElement>(null);
  const on = step >= 0;
  const end = () => {
    keep(SEEN, true);
    tour.set({ step: -1, showOnline: false });
  };
  const goTo = (i: number, dir: 1 | -1) => {
    const k = seek(i, dir);
    if (k < 0) return dir > 0 ? end() : undefined;
    // (the online button is drawn for its step: the light finds it a frame later, and follows it)
    tour.set({ step: k, showOnline: STEPS[k].id === 'online' });
  };
  // the first start: once, a moment after the library is drawn, when the sources are known
  useEffect(() => {
    if (!hints || !known || remember(SEEN, false) || tour.get().step >= 0) return;
    const t = setTimeout(() => {
      if (!remember(SEEN, false) && tour.get().step < 0) startTour();
    }, DUE_MS);
    return () => clearTimeout(t);
  }, [hints, known]);
  // the light and the card follow the control as long as the step is up (it may move: a resize, the bar settling)
  useLayoutEffect(() => {
    if (!on) return;
    let raf = 0;
    const place = () => {
      const st = STEPS[step],
        el = st ? targetOf(st) : null;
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
  }, [on, step]);
  useEffect(() => {
    if (on) next.current?.focus({ preventScroll: true });
  }, [on, step]);
  // the keys: on and back with the arrows (or Enter), Escape skips — unless a menu or panel is open over the page:
  // then Escape is that one's to close (4.5.0 after: the tour comes on its own a moment after the first start, and an
  // Escape meant for a panel opened just before skipped it for good)
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && document.querySelector(':popover-open')) return;
      if (e.key === 'Escape') end();
      else if (e.key === 'ArrowRight') goTo(step + 1, 1);
      else if (e.key === 'ArrowLeft' && step > 0) goTo(step - 1, -1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, [on, step]);
  if (!on) return null;
  const st = STEPS[step],
    asking = st.id === 'online' && !anyOn,
    last = seek(step + 1, 1) < 0,
    shown = STEPS.slice(0, step + 1).filter(there).length,
    total = STEPS.filter(there).length;
  const words = (k: string) => tx(`tour.${st.id}.${k}`);
  return (
    <div className={s.tour} data-test="tour" data-step={st.id} role="dialog" aria-modal="true" aria-label={words('t')}>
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
        <small className={s.count}>
          {Math.min(shown, total)} / {total}
        </small>
        <b className={s.title}>{asking ? tx('s.ol.guide.ask') : words('t')}</b>
        <p className={s.text}>
          {asking ? tx('s.ol.guide.ask.d') : tx(`tour.${st.id}.d${st.touch && touch ? '.touch' : ''}`)}
        </p>
        {asking && <small className={s.note}>{tx('s.ol.guide.where')}</small>}
        <div className={s.acts}>
          {!asking && !last && (
            <Button size="sm" kind="ghost" className={s.skip} onClick={end} data-test="tour-skip">
              {tx('tour.skip')}
            </Button>
          )}
          {step > 0 && !asking && (
            <Button size="sm" onClick={() => goTo(step - 1, -1)}>
              {tx('tour.back')}
            </Button>
          )}
          {asking ? (
            <>
              <Button size="sm" onClick={end} data-test="tour-later">
                {tx('s.ol.guide.later')}
              </Button>
              <Button
                ref={next}
                kind="primary"
                size="sm"
                data-test="online-guide-connect"
                onClick={() => {
                  end();
                  openSettingsAt('online');
                }}
              >
                {tx('s.ol.guide.now')}
              </Button>
            </>
          ) : (
            <Button
              ref={next}
              kind="primary"
              size="sm"
              data-test="tour-next"
              onClick={() => (last ? end() : goTo(step + 1, 1))}
            >
              {tx(last ? 'tour.done' : 'tour.next')}
            </Button>
          )}
        </div>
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
