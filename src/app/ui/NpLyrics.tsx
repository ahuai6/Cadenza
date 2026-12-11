// The lyric list as the now-playing page shows it (Apple Music's way: the sung line sharp, every word lifting as it is
// sung), shared by both appearances: the classic now-playing page and effect lyrics, and the space's lyric list.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { ui, useStore } from '../state';
import { engine } from '../playback/stage';
import { duration } from '../motion';
import { fontStack, subLines, type LyricLine as Line } from '../../engine';
import s from './NpLyrics.module.css';

/* ---------- lyrics ----------
   Every line is a small mass on a spring toward its place (the line itself moves, so what is under the pointer is what
   is seen). When the sung line changes, the lines above move at once and each line below starts a moment after the one
   above it, so the column flows upward like a wave. Inside the sung line each word lifts on its own as it is sung, and
   fills from the left exactly as far as it is sung — nothing lights up ahead of the voice. A wheel or a finger looks around and
   settles back after a moment; clicking a line plays from it. */
const K = 140,
  C = 2 * 0.82 * Math.sqrt(K);
/** How far a word has lifted (0..1), as Apple Music lifts it — in stages: a quick first rise as it is struck (a third of
 *  the way in about a tenth of a second), then on with the voice for as long as it is sung (a slow-in, slow-out curve),
 *  and there it stays: never past the top and back down (that read as the word dropping once it had risen, 3.2.4).
 *  dt: since the word began; dur: how long it is sung. */
const LIFT = 5;
function liftAt(dt: number, dur: number) {
  if (dt <= 0) return 0;
  const d = Math.max(0.2, dur);
  // (the strike and the voice's rise added together: one curve from rest to the top, rising all the way, no step anywhere)
  const strike = 0.32 * (1 - (1 - Math.min(1, dt / 0.11)) ** 3),
    u = Math.min(1, dt / d);
  return strike + 0.68 * (u * u * (3 - 2 * u));
}
/** A word lit character by character: any word of several characters that is not Latin (it can wrap onto two rows). */
const byUnit = (w: Line['words'][number]) => !w.latin && w.units.length > 1;
/** What the lines draw, as one string: their text, each word's characters as drawn, the spaces, harmonies, readings
 *  and translations — everything the list's elements are made of, nothing of when they are sung. */
function shapeOf(lines: Line[], reads: boolean) {
  // (the parts of a line and the lines kept apart by characters no lyric has)
  const [UNIT, WORD, SUB, PART] = [1, 2, 3, 4].map((c) => String.fromCharCode(c));
  return lines
    .map((L) =>
      [
        L.kar ? 1 : 0,
        L.text,
        L.words
          .map(
            (w) =>
              (byUnit(w) ? w.units.map((u) => u.c).join(UNIT) : (w.disp ?? w.text)) +
              (w.gap ? '_' : '') +
              (w.latin ? 'L' : '') +
              (w.harm?.text ?? ''),
          )
          .join(WORD),
        subLines(L, reads)
          .map((x) => x.kind + x.s)
          .join(SUB),
      ].join(PART),
    )
    .join(String.fromCharCode(10));
}
interface LS {
  el: HTMLElement;
  y: number;
  v: number;
  ty: number;
  at: number;
  next: number;
  /** the place last written to it (px, as written), and whether it is drawn (false: out of view) */
  drawn?: string;
  shown?: boolean;
}
/** how far past the lyrics' own height, above and below (in heights), a line is still moved and drawn: a line enters
 *  from beyond it on its spring, and the wheel looks further than one height */
const OFF_VIEW = 0.6;
/** A style written only when it changes: the sung line is painted every frame, but most of its words are sung already or
 *  not yet — writing their same values again made the browser restyle them all each frame for nothing. */
const wrote = new WeakMap<HTMLElement, Record<string, string>>();
/** a wait worth marking: a gap of at least this long (seconds) between the last line's singing and the next line, in the
 *  intro or anywhere in the song; the dots begin this long after the singing is over */
const WAIT_MIN = 5,
  WAIT_AFTER = 0.8,
  /** how long the dots wait for their room (seconds): the lines below start making way one wave step (52 ms) a line
   *  after the wait begins and their spring (K, C) has covered about three quarters of the way by this time — the dots
   *  grew in on top of the waited-for line's words while it was still moving off them (4.0.0-alpha.18) */
  DOTS_ROOM = 0.24,
  /** how long the dots take to grow in, once they have their room (seconds) */
  DOTS_IN = 0.45;
function put(el: HTMLElement, k: string, v: string) {
  let m = wrote.get(el);
  if (!m) wrote.set(el, (m = {}));
  if (m[k] === v) return;
  m[k] = v;
  if (k === 'translate') el.style.translate = v;
  else el.style.setProperty(k, v);
}
let gens = 0;
/** the showing each place last showed lines of: a new song's lines rise in (the same song played again too), a replan
 *  of the one showing do not */
const shownSong = new Map<string, string>();
// (the dots' curves: soft, no overshoot — Apple Music's)
const easeOut = (x: number) => 1 - (1 - x) ** 3;
const easeIn = (x: number) => x ** 3;
/** how far a finger moves over the lines before it looks around them rather than taps one (CSS px) */
const DRAG_AFTER_PX = 8;
/** a finger let go moving carries the lines on as far as it would go in this long at its speed (ms) */
const FLING_MS = 220;
/** a finger held still this long before it lets go has stopped: no fling (ms) */
const FLING_FRESH_MS = 90;
/** how long the lines stay where the wheel left them once it rests, before they come back to the line sung (ms) */
const LOOK_HOLD_MS = 3000;
/** where the page's sung line stands, a share of the lyrics' height: the first whole line at the top, the line before
 *  it a little into the fade over it (tokens.css --reading-fade, a tenth of the height) */
const PAGE_ANCHOR = 0.12;
export function NpLyrics({
  lines,
  live,
  compact = false,
  layout,
  song,
  away = false,
}: {
  lines: Line[];
  live: boolean;
  compact?: boolean;
  layout?: 'dock';
  /** the showing of the song the lines are of (Session.showing): when it changes, its lines come in with a short rise
   *  instead of all at once */
  song?: string;
  /** the page holding the list is away (closing, or under another layer): its lines are out of the keyboard's reach.
   *  (The page can't make the list inert: inert set or taken away styles every element under it again.) */
  away?: boolean;
}) {
  const dock = layout === 'dock';
  const box = useRef<HTMLDivElement>(null),
    dotsEl = useRef<HTMLElement>(null),
    lineEls = useRef<(HTMLElement | null)[]>([]),
    view = useStore(ui, (x) => x.npLyr),
    // (each set of lines gets lines of its own: a line of the song before never lends its place — and what was written
    // on it, its words lifted and lit — to a line of this one. The same lines timed again — a newer rhythm reading of
    // the song, which builds its lyric timing anew — keep theirs: made anew, a word-timed song's three thousand and more
    // elements were made and laid out again several times in its first minute, 100–285 ms each, 4.0.0 — the listener)
    shape = useMemo(() => shapeOf(lines, view.reads !== false), [lines, view.reads]),
    gen = useMemo(() => ++gens, [shape]);
  // the lyric face chosen for this page (or the interface's own)
  const faceStyle = useMemo(() => {
    if (!view.font || view.font === 'ui') return { fontFamily: 'var(--font-book)' };
    const f = fontStack(
      view.font,
      lines
        .map((L) => L.text)
        .join('')
        .slice(0, 200),
    );
    return { fontFamily: f.stack, fontWeight: f.w };
  }, [view.font, lines]);
  const st = useRef({
    tops: [] as number[],
    /** the lyrics' own height (px), measured with the lines (read in every frame of a move: never asked of the page
     *  there — asked after the lines were written to, it laid the page out again for each line, 4.0.0) */
    h: 600,
    /** where the sung line stands, a share of the lyrics' height, when the page's layout says (--lyr-anchor); NaN: this
     *  component's own place. `anchorPx` moves it further (px, --lyr-anchor-offset) */
    anchorK: NaN,
    anchorPx: 0,
    /** where the first line stands before it is sung (--lyr-anchor-first, a share of the height); NaN: as any line */
    anchorFirst: NaN,
    ls: [] as (LS | null)[],
    cur: -2,
    manual: 0,
    raf: 0,
    last: 0,
    mTm: 0,
    wait: -1,
    /** the room the dots take while a line is waited for (px): the lines from it on make way for them */
    gap: 0,
    /** the wait the lines have made that room for (-1: none). It follows the wait only while the listener is not
     *  looking around the lines: the room opening or closing moved the lines under a reader who had scrolled them
     *  (the listener, 2026-12-11) — a wait that begins meanwhile gets its room once the look is over */
    roomFor: -1,
    /** where the dots were put as they came in (they stay there): for which wait, and the list's scroll then */
    dotsAt: null as null | { wait: number; y: number; manual: number },
    /** the scroll as the dots follow it: on the same spring as the lines, so a wheel carries them along softly with the
     *  lines instead of at once (4.0.0-alpha.29) */
    dm: 0,
    dv: 0,
    /** the music's level as the glow reads it: eased, so the glow swells and fades with the music, never flickers */
    lvl: 0.5,
    lvlAt: 0,
  });
  // when each line becomes the current one: as it starts — or, as Apple Music does, half a beat early when the line
  // before is sung well before it (a breath of a beat or more): the page is already there when the voice comes in
  const starts = useMemo(() => {
    const map = engine.session?.map;
    return lines.map((L, i) => {
      const P = lines[i - 1],
        bl = map ? map.beatLen(L.t) : 0.5;
      // (a line that starts while the one before is still sounding, by the lyrics' own end, becomes current once that ends)
      const lastW = P?.words.at(-1),
        held = lastW && lastW.endGiven && lastW.end > L.t ? lastW.end : -Infinity;
      return Math.max(held, P && L.t - Math.min(P.sung, P.end) >= bl ? L.t - bl / 2 : L.t - 0.15);
    });
  }, [lines]);
  const findLine = (t: number) => {
    let lo = 0,
      hi = lines.length - 1,
      r = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (starts[m] <= t) {
        r = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    return r;
  };
  /** The line waited for at time t with line i current: a gap of WAIT_MIN or more between the singing and the next line
   *  (the intro, a break), from a moment after the singing is over until the next line comes in; -1: none. */
  const waitAt = (t: number, i: number) => {
    const N = lines[i + 1],
      // (from when the singing is over — not when the line stops being current, a few bars later)
      sungEnd = i < 0 ? 0 : lines[i].sung,
      from = i < 0 ? 0 : sungEnd + WAIT_AFTER,
      to = N ? starts[i + 1] : 0;
    return N && to - sungEnd >= WAIT_MIN && to - from >= 2 && t >= from && t < to ? i + 1 : -1;
  };
  /** The dots' size and light at time t, the wait's (S.wait) — all from the dots' own middle, never toward a side, and
   *  only in size and light: they open out of nothing as the wait begins (and the lines make room for them), light one
   *  by one through it, each breathing with the beat as the effect lyrics' dots do, and over the last half beat before
   *  the voice shrink and fade away. */
  const paintDots = (t: number, pulse: number) => {
    const S = st.current,
      el = dotsEl.current,
      w = S.wait;
    if (!el || w < 0) return;
    const sungEnd = w - 1 < 0 ? 0 : lines[w - 1].sung,
      from = w - 1 < 0 ? 0 : sungEnd + WAIT_AFTER,
      to = starts[w],
      bl = Math.max(0.25, engine.session?.map?.beatLen(to) ?? 0.5),
      outAt = to - bl * 0.5,
      span = Math.max(0.5, outAt - from),
      inK = easeOut(Math.min(1, Math.max(0, (t - from - DOTS_ROOM) / Math.min(DOTS_IN, span * 0.4)))),
      e = easeIn(Math.min(1, Math.max(0, (t - outAt) / (bl * 0.5))));
    put(el, '--wait', Math.min(1, (t - from) / span).toFixed(3));
    put(el, '--pulse', pulse.toFixed(3));
    put(el, '--s', ((0.6 + 0.4 * inK) * (1 - 0.4 * e)).toFixed(4));
    put(el, '--a', (inK * (1 - e)).toFixed(3));
  };
  // the wait's dots: one row of their own, in the room the waited-for line and those after it make. Their place is
  // fixed when they come in — where that line will rest once it has made way — and kept until they are gone: riding the
  // line as it moved, they went down with it as it made way and then quickly up with the list as the line came round.
  // (Only the user scrolling the list carries them along with it.)
  const placeDots = () => {
    const S = st.current,
      el = dotsEl.current;
    if (!el) return;
    const w = S.wait >= 0 && S.roomFor === S.wait ? S.ls[S.wait] : null;
    if (!w) {
      // (the wait over: the dots stay where they are and shrink away there)
      if (el.dataset.on === 'true') {
        el.dataset.on = 'leaving';
        setTimeout(() => {
          if (el.dataset.on === 'leaving') el.dataset.on = 'false';
        }, 420);
      }
      S.dotsAt = null;
      return;
    }
    // (the scroll kept with the place is the one that place was aimed with, S.manual — the eased S.dm it is drawn with
    // lags it while the wheel turns, and the dots that came in then stayed off by the difference, 4.0.0 — the listener)
    if (!S.dotsAt || S.dotsAt.wait !== S.wait)
      S.dotsAt = { wait: S.wait, y: S.tops[S.wait] + w.next - 3 - S.gap * 0.5, manual: S.manual };
    el.dataset.on = 'true';
    // (placed by `translate`, not `transform`: the dots grow and shrink by `scale`, which applies outside `transform` —
    // a place in `transform` was scaled with them, and the dots slid down as they came in and up as they went,
    // 4.0.0-alpha.18; `translate` applies outside `scale`, so they grow and shrink where they are)
    el.style.translate = `0 ${(S.dotsAt.y + S.dm - S.dotsAt.manual).toFixed(2)}px`;
  };
  /** whether line i, moved by y, is out of view by more than OFF_VIEW */
  const farOff = (i: number, y: number) => {
    const H = st.current.h,
      top = (st.current.tops[i] ?? 0) + y;
    return top < -H * OFF_VIEW || top > H * (1 + OFF_VIEW);
  };
  /** a line put where its spring is (written only when that moved) */
  const place = (w: LS) => {
    const y = w.y.toFixed(2);
    if (w.drawn === y) return;
    w.drawn = y;
    w.el.style.transform = `translate3d(0,${y}px,0)`;
  };
  /** a line drawn or not (out of view: not), and put in its place as it is drawn again */
  const show = (w: LS, on: boolean) => {
    if (w.shown === on) return;
    w.shown = on;
    if (on) delete w.el.dataset.off;
    else w.el.dataset.off = '';
    place(w);
  };
  const step = (now: number) => {
    const S = st.current,
      dt = Math.min(0.05, Math.max(0.001, (now - S.last) / 1000));
    S.last = now;
    let moving = false;
    // (only the lines in view, or coming into it or leaving it, ride their springs: one out of view where it is and
    // where it goes takes its place at once and is not drawn — a long song's ninety lines were all moved, and all
    // drawn, in every frame of every change, 4.0.0)
    for (let i = 0; i < S.ls.length; i++) {
      const w = S.ls[i];
      if (!w) continue;
      if (farOff(i, w.y) && farOff(i, w.next)) {
        w.y = w.ty = w.next;
        w.v = 0;
        show(w, false);
        continue;
      }
      show(w, true);
      if (now >= w.at && w.ty !== w.next) w.ty = w.next;
      if (w.ty !== w.next) moving = true;
      for (let k = 0; k < 2; k++) {
        const h = dt / 2;
        w.v += (K * (w.ty - w.y) - C * w.v) * h;
        w.y += w.v * h;
      }
      if (Math.abs(w.ty - w.y) > 0.12 || Math.abs(w.v) > 0.3) moving = true;
      else {
        w.y = w.ty;
        w.v = 0;
      }
      place(w);
    }
    for (let k = 0; k < 2; k++) {
      const h = dt / 2;
      S.dv += (K * (S.manual - S.dm) - C * S.dv) * h;
      S.dm += S.dv * h;
    }
    if (Math.abs(S.manual - S.dm) > 0.12 || Math.abs(S.dv) > 0.3) moving = true;
    else {
      S.dm = S.manual;
      S.dv = 0;
    }
    placeDots();
    S.raf = moving ? requestAnimationFrame(step) : 0;
  };
  const kick = () => {
    const S = st.current;
    if (!S.raf) {
      S.last = performance.now();
      S.raf = requestAnimationFrame(step);
    }
  };
  // new places around line idx: a wave when the music moves on, together when the user scrolls, at once when jumping
  const aim = (idx: number, wave: boolean, jump: boolean) => {
    const S = st.current,
      H = S.h,
      // (on the bar the sung line stays near the top of the lines, however tall they are: the lines to come below it)
      // (the page's lists: the sung line is the first whole line at the top, the one before it showing a little in the
      // fade above it — the listener, 2026-12-11; before the first line there is none to show, and the page's layout
      // may set the first line's own place, --lyr-anchor-first)
      first = idx <= 0 && Number.isFinite(S.anchorFirst),
      anchor = dock
        ? Math.min(H * 0.23, 52)
        : first
          ? H * S.anchorFirst + S.anchorPx
          : H * (Number.isFinite(S.anchorK) ? S.anchorK : compact ? 0.38 : PAGE_ANCHOR) + S.anchorPx,
      a = S.tops[Math.max(0, idx)] || 0,
      now = performance.now();
    if (!S.manual) S.roomFor = S.wait;
    S.ls.forEach((w, i) => {
      if (!w) return;
      // (while a line is waited for, its dots come in as a line of their own: that line and the ones after it make way)
      const d = i - idx,
        ty = anchor - a + S.manual + (S.roomFor >= 0 && i >= S.roomFor ? S.gap : 0);
      w.next = ty;
      w.at = now + (wave ? Math.max(0, Math.min(d + 1, 9)) * 52 : 0);
      if (jump) {
        w.y = w.ty = ty;
        w.v = 0;
        w.at = now;
        show(w, !farOff(i, ty));
        place(w);
      }
    });
    if (!jump) kick();
    else {
      S.dm = S.manual;
      S.dv = 0;
      placeDots();
    }
  };
  // (one state of light per line: a line timed only as a whole has a single fill and glow on the line itself, which its
  // words, their characters and its harmonies all inherit — none carries one of its own, so no row or character can
  // light at another moment than the rest; a line timed word by word has one on each of its drawn words or characters)
  const leaves = (el: HTMLElement) => el.querySelectorAll<HTMLElement>('[data-w]:not([data-u-w]), [data-u], [data-h]');
  const mark = (idx: number) =>
    lineEls.current.forEach((el, i) => {
      if (!el) return;
      const d = i - idx,
        whole = !lines[i]?.kar;
      // a line left before its last word had lifted all the way: its words go the rest of the way up (softly, by the
      // transition) and stay there, never held half-way — and it stays lit, as sung
      if (d !== 0 && el.dataset.on === 'true') {
        leaves(el).forEach((w) => {
          if (w.style.translate && !whole) put(w, 'translate', `0 ${w.dataset.h != null ? -LIFT * 0.6 : -LIFT}px`);
          if (!whole) put(w, '--p', '1');
        });
        if (whole) put(el, '--p', '1');
      }
      // a line still to come holds nothing from an earlier pass (a seek back, or the line of another song that had this
      // place): its words wait at rest, unlit — never lifted, to drop the moment its voice comes in
      if (d > 0 && el.dataset.sung === 'true') {
        leaves(el).forEach((w) => {
          put(w, 'translate', '');
          put(w, '--p', '0');
          put(w, '--gl', '0');
        });
        put(el, '--p', '0');
        put(el, '--gl', '0');
        delete el.dataset.sung;
      }
      if (d <= 0) el.dataset.sung = 'true';
      // (becoming current, a line timed as a whole starts from dark on the line itself, its parts holding nothing of their own)
      if (d === 0 && whole) {
        leaves(el).forEach((w) => {
          w.style.removeProperty('--p');
          w.style.removeProperty('--gl');
          const m = wrote.get(w);
          if (m) {
            delete m['--p'];
            delete m['--gl'];
          }
        });
        put(el, '--p', '0');
        put(el, '--gl', '0');
      }
      // (written only when it changes: every write styles the line and all its words and characters again)
      put(el, '--d', String(Math.min(5, Math.abs(d))));
      // (how a line comes on: the first of the song, or the first after a long wait, softly enough to be seen; any
      // other in a few tens of ms — the singing is already on it)
      if (d === 0) {
        const P = lines[i - 1];
        const soft = String(!P || starts[i] - P.sung >= WAIT_MIN);
        if (el.dataset.soft !== soft) el.dataset.soft = soft;
      }
      if (el.dataset.on !== String(d === 0)) el.dataset.on = String(d === 0);
    });
  const measure = () => {
    const S = st.current;
    lineEls.current.forEach((el) => {
      if (el) el.style.transform = '';
    });
    S.tops = lineEls.current.map((el) => (el ? el.offsetTop : 0));
    S.h = box.current ? box.current.clientHeight : 600;
    const own = box.current ? getComputedStyle(box.current) : null;
    S.anchorK = own ? parseFloat(own.getPropertyValue('--lyr-anchor')) : NaN;
    S.anchorPx = (own && parseFloat(own.getPropertyValue('--lyr-anchor-offset'))) || 0;
    S.anchorFirst = own ? parseFloat(own.getPropertyValue('--lyr-anchor-first')) : NaN;
    const fs = lineEls.current.find(Boolean);
    S.gap = fs ? Math.round(parseFloat(getComputedStyle(fs).fontSize) * 0.9) : 0;
    if (box.current) box.current.style.setProperty('--gap', S.gap + 'px');
    S.ls = lineEls.current.map((el) => (el ? { el, y: 0, v: 0, ty: 0, at: 0, next: 0 } : null));
    // (the lines measured again — the page opening, a face loaded, a new size —: the dots' place is found again from them;
    // kept, the dots stood where the line used to be, over the lines before it, 4.0.0)
    S.dotsAt = null;
  };
  useLayoutEffect(() => {
    // (before the first line: none is current — the first is not lit before it is sung)
    const S = st.current;
    // (the dots of a wait belong to this set of lines: a wait of the song before is not carried over — kept, the new
    // song's first line never got its dots when it was waited for at the same place)
    S.wait = -1;
    const before = S.ls;
    measure();
    // (the same elements — the same lines timed again, a new size —: each goes on from where its spring is, not put
    // there at once)
    const same = before.length === S.ls.length && S.ls.every((w, k) => (w?.el ?? null) === (before[k]?.el ?? null));
    if (same)
      S.ls.forEach((w, k) => {
        const o = before[k];
        if (w && o) {
          w.y = o.y;
          w.v = o.v;
          w.shown = o.shown;
          // (back where it was before this frame is painted: measuring took its place off)
          place(w);
        }
      });
    const i = findLine(engine.time);
    S.cur = i;
    // (a wait already on as the lines are laid out — the page opening in one — has its room from the first frame: found
    // only on the next tick, the lines after it made way then, all of them moving once as the page opened — the
    // listener, 2026-12-11)
    S.wait = waitAt(engine.time, i);
    mark(i);
    aim(i, false, !same);
    paintDots(engine.time, 0);
    let wide = box.current?.clientWidth ?? 0;
    const ro = new ResizeObserver(() => {
      const keep = S.ls,
        was = wide;
      measure();
      wide = box.current?.clientWidth ?? 0;
      S.ls.forEach((w, i) => {
        const o = keep[i];
        if (w && o) {
          w.y = o.y;
          w.v = o.v;
          w.shown = o.shown;
          place(w);
        }
      });
      // (only the height changed — a phone's lyrics opening under the cover, the page's top bar —: the lines keep their
      // rows, and go to their new places on their springs, from where they are; put there at once, the whole list
      // jumped as the room opened — the listener, 2026-12-11. Wrapped anew they are put there at once.)
      aim(S.cur, false, wide !== was);
    });
    if (box.current) ro.observe(box.current);
    return () => {
      cancelAnimationFrame(S.raf);
      S.raf = 0;
      ro.disconnect();
    };
  }, [lines, view.size, view.subs, view.reads]); // (a new size or the translations shown or not: the lines are measured again)
  useEffect(() => {
    if (!live) return;
    const S = st.current,
      i0 = findLine(engine.time);
    // catch up after being away: at once, the lines' light too — eased, every line of the list changed its light
    // together, and a word-timed song's list (three thousand and more elements, each line's light inherited by all its
    // words and characters) was styled again whole in every frame of the page opening or closing, 4.0.0 — the listener.
    // The light eases again from the next line on.
    const w0 = waitAt(engine.time, i0);
    if (i0 !== S.cur || w0 !== S.wait) {
      if (box.current) box.current.dataset.now = '';
      S.cur = i0;
      S.wait = w0;
      mark(i0);
      aim(i0, false, true);
      paintDots(engine.time, 0);
    }
    return engine.on('tick', (p) => {
      const i = findLine(p.t);
      if (i !== S.cur) {
        if (box.current?.dataset.now != null) delete box.current.dataset.now;
        // (while the listener looks around the lines, they stay where they were looked at: the look is kept from the
        // line sung, and moved on with it — 4.0.0: each new line moved the whole list by a line under the reader)
        if (S.manual) S.manual += (S.tops[Math.max(0, i)] || 0) - (S.tops[Math.max(0, S.cur)] || 0);
        S.cur = i;
        mark(i);
        aim(i, !S.manual, false);
      }
      // a long wait (the intro, a break): three dots come in above the line to come as a line of their own (it keeps its own
      // light, the list stays on the line sung last), lighting one by one with the wait itself — then, a beat before the voice, one swell in time with
      // the music, and they go as it comes in: the line only lights, it does not arrive. All of it read off the song's
      // time, so a paused song holds the dots still.
      {
        const w = waitAt(p.t, i);
        // (the list stays on the current line: the dots make their room below it, they are not a line come round)
        if (w !== S.wait) {
          S.wait = w;
          aim(S.cur, !S.manual, false);
        }
        paintDots(p.t, p.rs ? p.rs.pulse : 0);
      }
      {
        const now = performance.now(),
          k = Math.min(1, Math.max(0, (now - S.lvlAt) / 1000) * 4);
        S.lvlAt = now;
        S.lvl += ((p.rs ? p.rs.level : 0.5) - S.lvl) * k;
      }
      // (the current line — and a line already begun under it, still waiting to be current: its words are sung meanwhile)
      paint(i);
      if (lines[i + 1] && p.t >= lines[i + 1].t) paint(i + 1);
      function paint(i: number) {
        const L = lines[i],
          el = lineEls.current[i];
        if (!L || !el) return;
        const ws = el.querySelectorAll<HTMLElement>('[data-w]'),
          lvl = S.lvl;
        // a line timed only as a whole lights as a whole, at once, from the moment it is the current line (or its own time,
        // if that is sooner), as Apple Music does: one fill on the line — never dark while current, never faded in
        const t0w = Math.min(starts[i] ?? L.t, L.t);
        if (!L.kar) {
          const on = p.t >= t0w ? 1 : 0;
          put(el, '--p', String(on));
          put(el, '--gl', (0.6 * lvl * on).toFixed(3));
        }
        // each word: its fill (how far it is sung), its glow (only once it is all but sung) and its own lift as it is sung
        L.words.forEach((w, k) => {
          const e = ws[k];
          if (!e) return;
          // (a word is all sung by the time the next one starts: with no gap, or a tiny one, it does not trail on under it)
          const nx = L.words[k + 1],
            end = nx && nx.t > w.t ? Math.min(w.end, nx.t) : w.end;
          const fill = (el: HTMLElement, t0: number, t1: number) => {
            const q = Math.min(1, Math.max(0, (p.t - t0) / Math.max(0.08, t1 - t0))),
              gl = Math.min(1, Math.max(0, (q - 0.6) / 0.4));
            put(el, '--p', q.toFixed(3));
            put(el, '--gl', (gl * gl * lvl).toFixed(3));
            put(el, 'translate', `0 ${(-LIFT * liftAt(p.t - t0, t1 - t0)).toFixed(2)}px`);
          };
          // a word drawn character by character (one that may wrap onto the next row): each character fills in its own
          // time, so a second row lights up only once it is sung
          if (byUnit(w) && L.kar) {
            const us = e.querySelectorAll<HTMLElement>('[data-u]'),
              n = w.units.length,
              span = Math.max(0.08, w.end - w.t);
            const at = (i: number) => w.units[i]?.t ?? w.t + (span * 0.85 * i) / n;
            us.forEach((u, i) => fill(u, at(i), i + 1 < n ? at(i + 1) : end));
          }
          // (a line timed only as a whole: lit on the line itself, above — its words do not lift one by one: that is a
          // word being sung, which a line timed as a whole has none of)
          else if (!L.kar) put(e, 'translate', '');
          else fill(e, w.t, end);
        });
        // the harmonies: each from its own first sound to its last (at least as long as the word it goes with)
        const hs = el.querySelectorAll<HTMLElement>('[data-h]');
        L.words
          .filter((w) => w.harm)
          .forEach((w, k) => {
            const e = hs[k],
              H = w.harm!;
            if (!e) return;
            // (a line timed only as a whole: its harmonies light with it, at once, as its words do)
            if (!L.kar) {
              put(e, 'translate', '');
              return;
            }
            const t0 = isFinite(H.t) ? H.t : w.t,
              last = H.units[H.units.length - 1]?.t ?? t0;
            const t1 = Math.max(t0 + 0.3, last + 0.25, w.end),
              q = Math.min(1, Math.max(0, (p.t - t0) / Math.max(0.08, t1 - t0)));
            put(e, '--p', q.toFixed(3));
            put(e, 'translate', `0 ${(-LIFT * 0.6 * liftAt(p.t - t0, t1 - t0)).toFixed(2)}px`);
          });
      }
    });
  }, [lines, live]);
  /** Looks `dy` CSS px further down the lines (up for a negative one), then back to the line sung once left alone:
   *  on the lines' springs, or with them at once (a finger on the lines: they stay under it). */
  const look = (dy: number, atOnce = false) => {
    const S = st.current;
    // (never past the first line coming down to where the sung one is, nor the last going up to it)
    const a = S.tops[Math.max(0, S.cur)] || 0,
      last = S.tops[S.tops.length - 1] || 0;
    S.manual = Math.max(-(last - a), Math.min(a, S.manual - dy));
    clearTimeout(S.mTm);
    aim(S.cur, false, atOnce);
    if (box.current) box.current.dataset.manual = 'true';
    S.mTm = window.setTimeout(() => {
      S.manual = 0;
      aim(S.cur, false, false);
      if (box.current) box.current.dataset.manual = 'false';
    }, LOOK_HOLD_MS);
  };
  // (on the bar, at a little over half the page's pace — its lines are smaller)
  const wheel = (e: { deltaY: number }) => look(e.deltaY * (dock ? 0.6 : 1));
  // A finger (or a pen) drawn over the lines looks around them as the wheel does, the lines kept under it, and goes on
  // a little past where it let go when it was let go moving; a tap on a line still plays from it. A mouse has its wheel.
  // A page that keeps the list folded (a phone's playing page with the cover large) marks it on an ancestor
  // (data-lyrics-up="false"): there a finger is the page's, which opens the lyrics first.
  const drag = useRef<{ id: number; from: number; y: number; t: number; v: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const touch = {
    onPointerDown: (e: React.PointerEvent) => {
      dragged.current = false;
      if (e.pointerType === 'mouse' || box.current?.closest('[data-lyrics-up="false"]')) return;
      drag.current = { id: e.pointerId, from: e.clientY, y: e.clientY, t: e.timeStamp, v: 0, moved: false };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = drag.current;
      if (d?.id !== e.pointerId || (!d.moved && Math.abs(e.clientY - d.from) < DRAG_AFTER_PX)) return;
      if (!d.moved) {
        d.moved = dragged.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      const dy = e.clientY - d.y;
      d.v = dy / Math.max(1, e.timeStamp - d.t);
      d.y = e.clientY;
      d.t = e.timeStamp;
      look(-dy, true);
    },
    onPointerUp: (e: React.PointerEvent) => {
      const d = drag.current;
      drag.current = null;
      // (let go still moving: on along the springs at the speed it left with)
      if (d?.id === e.pointerId && d.moved && e.timeStamp - d.t < FLING_FRESH_MS) look(-d.v * FLING_MS);
    },
    onPointerCancel: () => (drag.current = null),
    // (the end of a drag is no tap on the line under it)
    onClickCapture: (e: React.MouseEvent) => {
      if (!dragged.current) return;
      dragged.current = false;
      e.stopPropagation();
      e.preventDefault();
    },
  };
  // (the wheel looks around the lines; on the player bar it is taken from the bar's own scrolling while the pointer is
  // over the lines — a listener that may stop the default, which React's wheel handler cannot — 4.0.0-alpha.23)
  const wheelNow = useRef(wheel);
  wheelNow.current = wheel;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const on = (e: WheelEvent) => {
      if (dock) e.preventDefault();
      wheelNow.current(e);
    };
    el.addEventListener('wheel', on, { passive: !dock });
    return () => el.removeEventListener('wheel', on);
  }, [dock]);
  // (a line holding the focus as the page goes away lets it go, as inert would have made it)
  useEffect(() => {
    if (away && box.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }, [away]);
  // (4.0.0-alpha.6: lines arrive once the song's scene is ready; they used to appear in a single frame)
  useLayoutEffect(() => {
    const el = box.current,
      place = dock ? 'dock' : compact ? 'compact' : 'page';
    if (!el || !song || !lines.length || shownSong.get(place) === song) return;
    shownSong.set(place, song);
    const ms = duration('--t-lyrics-in');
    if (!ms) return;
    const ease = getComputedStyle(document.documentElement).getPropertyValue('--ease-rise').trim() || 'ease-out';
    const rise = el.animate(
      [
        { opacity: 0, translate: '0 14px' },
        { opacity: 1, translate: '0 0' },
      ],
      {
        duration: ms,
        easing: ease,
      },
    );
    return () => rise.cancel();
  }, [song, lines, dock, compact]);
  return (
    <div
      data-np-lyr
      className={s.lyr + (dock ? ' ' + s.dock : compact ? ' ' + s.compact : '')}
      ref={box}
      {...touch}
      data-blur={view.blur}
      data-subs={view.subs}
      style={{ ['--np-fs' as string]: view.size, ...faceStyle } as React.CSSProperties}
    >
      <i className={s.dots} ref={dotsEl} data-on="false" aria-hidden>
        <i />
        <i />
        <i />
      </i>
      {lines.map((L, i) => (
        <button
          key={gen + ':' + i}
          type="button"
          tabIndex={away ? -1 : undefined}
          data-test="line"
          className={s.line}
          data-whole={!L.kar || undefined}
          ref={(el) => {
            lineEls.current[i] = el;
          }}
          onClick={() => {
            st.current.manual = 0;
            engine.seek(Math.max(0, L.t - 0.05));
            if (!engine.isPlaying) engine.play();
          }}
        >
          {L.words.length ? (
            L.words.map((w, k) => (
              <Fragment key={k}>
                {byUnit(w) ? (
                  <span data-w data-u-w className={s.wu}>
                    {w.units.map((u, i) => (
                      <span key={i} data-u className={s.w}>
                        {u.c}
                        {
                          /* (the lyrics' own space after the word rides on its last character) */ i ===
                            w.units.length - 1 &&
                          k < L.words.length - 1 &&
                          w.gap
                            ? ' '
                            : ''
                        }
                      </span>
                    ))}
                  </span>
                ) : (
                  <span data-w className={s.w}>
                    {w.disp ?? w.text}
                    {k < L.words.length - 1 && (w.gap ?? (w.latin && L.words[k + 1].latin)) ? ' ' : ''}
                  </span>
                )}
              </Fragment>
            ))
          ) : (
            <span data-w className={s.w}>
              {L.text}
            </span>
          )}
          {/* the harmonies, as Apple Music shows backing vocals: their own smaller line under the words, each lit as it is sung */}
          {L.words.some((w) => w.harm) && (
            <span className={s.harmRow}>
              {L.words
                .filter((w) => w.harm)
                .map((w, k, a) => (
                  <span key={k} data-h className={s.w}>
                    {w.harm!.text}
                    {k < a.length - 1 ? ' ' : ''}
                  </span>
                ))}
            </span>
          )}
          {/* readings (softer than translations; one that only repeats the line left out), translations, and a translation's
              bracketed part on a line of its own, as a harmony is */}
          {subLines(L, view.reads !== false).map((x, k) => (
            <small key={k} data-kind={x.kind}>
              {x.s}
            </small>
          ))}
        </button>
      ))}
    </div>
  );
}
