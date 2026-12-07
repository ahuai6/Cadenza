// Walking the rooms by touch (docs/design/phone.md, 空间): a finger put down on the left half of the screen is a stick —
// it shows where the finger landed and walks the way the finger is drawn from there, further for faster; a finger on
// the right half turns the view as it is drawn. A finger that barely moves and lifts soon is a tap: what the mouse's
// left button does at that point (use what is there). One held still is a long press: what the right button does
// (that thing's menu). Two fingers drawn up or down together are the mouse's wheel: the rooms' pages turn (a swipe
// up is the wheel turned down, the next page) — while two are down nothing walks or turns. Only touch: a mouse and a pen keep their own ways (world.ts).
//
// It knows nothing of the rooms: it is given the canvas to listen on, the element to show the stick in, and what to do
// with a look, a tap and a long press; the walk it asks for is read each frame (`move`).

export interface TouchOptions {
  /** where the fingers are heard */
  canvas: HTMLElement;
  /** where the stick is shown (over the canvas) */
  host: HTMLElement;
  /** turn the view by a finger's move (CSS px, as a mouse's movement) */
  look(dx: number, dy: number): void;
  /** a tap at a point on the screen */
  tap(x: number, y: number): void;
  /** a long press at a point on the screen; true when something answered (the finger then does nothing more) */
  hold(x: number, y: number): boolean;
  /** two fingers drawn together: the wheel's turn (CSS px, down positive, as WheelEvent.deltaY) */
  scroll(d: number): void;
  /** everything let go with it */
  signal: AbortSignal;
}

export interface TouchWalk {
  /** the walk asked for now: each -1 … 1 (forward along the view, right across it) */
  readonly move: { forward: number; right: number };
}

/** how far the finger is drawn from where it landed for a full walk (CSS px): the stick's reach */
const STICK_REACH = 56;
/** the part of the reach near the middle that asks for nothing (a resting thumb's wobble) */
const DEAD = 0.14;
/** a tap: moved less than this (CSS px) and lifted within TAP_MS */
const TAP_PX = 10,
  TAP_MS = 320;
/** a long press: held this long (ms) moving less than TAP_PX */
const HOLD_MS = 520;
/** a finger's move turns the view more than a mouse's of the same length: the screen is small and the thumb's reach
 *  short — about a third of a turn across the half of a phone's screen */
const LOOK_GAIN = 1.7;
/** two fingers' draw to the wheel's: a short swipe (about 40 px) is a notch's worth, a page */
const SCROLL_GAIN = 1.6;

type Finger = {
  x0: number;
  y0: number;
  x: number;
  y: number;
  t0: number;
  moved: boolean;
  walk: boolean;
  held: boolean;
  /** one of two fingers down together: it only scrolls, and is nothing more until it lifts */
  pair: boolean;
};

export function bindTouch(o: TouchOptions): TouchWalk {
  const move = { forward: 0, right: 0 };
  const fingers = new Map<number, Finger>();
  let walker: number | null = null;
  let holdTimer = 0;

  const stick = document.createElement('div');
  stick.className = 'stick';
  stick.hidden = true;
  stick.setAttribute('aria-hidden', 'true');
  const knob = document.createElement('i');
  stick.append(knob);
  o.host.append(stick);
  o.signal.addEventListener('abort', () => {
    clearTimeout(holdTimer);
    stick.remove();
  });

  const opts = { signal: o.signal };
  const placeKnob = (dx: number, dy: number) => (knob.style.transform = `translate(${dx}px, ${dy}px)`);
  const stopWalk = () => {
    walker = null;
    move.forward = move.right = 0;
    stick.hidden = true;
    placeKnob(0, 0);
  };

  o.canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch') return;
      e.preventDefault();
      o.canvas.setPointerCapture(e.pointerId);
      const walk = walker === null && e.clientX < innerWidth / 2;
      const f: Finger = {
        x0: e.clientX,
        y0: e.clientY,
        x: e.clientX,
        y: e.clientY,
        t0: performance.now(),
        moved: false,
        walk,
        held: false,
        pair: false,
      };
      fingers.set(e.pointerId, f);
      // (a second finger: the two scroll — the walk and the turn stop, and neither finger taps or holds any more)
      if (fingers.size >= 2) {
        clearTimeout(holdTimer);
        if (walker !== null) stopWalk();
        for (const g of fingers.values()) g.pair = true;
        return;
      }
      if (walk) {
        walker = e.pointerId;
        stick.style.left = `${e.clientX}px`;
        stick.style.top = `${e.clientY}px`;
        stick.hidden = false;
        placeKnob(0, 0);
      }
      // (the long press: one finger alone, held still)
      clearTimeout(holdTimer);
      if (fingers.size === 1)
        holdTimer = window.setTimeout(() => {
          if (f.moved || !fingers.has(e.pointerId)) return;
          if (o.hold(f.x, f.y)) {
            f.held = true;
            if (f.walk) stopWalk();
          }
        }, HOLD_MS);
    },
    opts,
  );

  o.canvas.addEventListener(
    'pointermove',
    (e) => {
      const f = fingers.get(e.pointerId);
      if (!f || f.held) return;
      if (f.pair) {
        // (each finger's share: two drawn together move the wheel by the length of one)
        const dy = e.clientY - f.y;
        f.x = e.clientX;
        f.y = e.clientY;
        if (fingers.size >= 2 && dy) o.scroll((-dy * SCROLL_GAIN) / fingers.size);
        return;
      }
      const dx = e.clientX - f.x,
        dy = e.clientY - f.y;
      f.x = e.clientX;
      f.y = e.clientY;
      if (!f.moved && Math.hypot(f.x - f.x0, f.y - f.y0) > TAP_PX) {
        f.moved = true;
        clearTimeout(holdTimer);
      }
      if (e.pointerId === walker) {
        // (the stick: drawn from where the finger landed, kept within its reach; the walk grows past the dead middle)
        let sx = f.x - f.x0,
          sy = f.y - f.y0;
        const d = Math.hypot(sx, sy);
        if (d > STICK_REACH) {
          sx *= STICK_REACH / d;
          sy *= STICK_REACH / d;
        }
        placeKnob(sx, sy);
        const k = Math.min(1, d / STICK_REACH),
          live = k < DEAD ? 0 : (k - DEAD) / (1 - DEAD);
        move.right = d ? (sx / Math.min(d, STICK_REACH)) * live : 0;
        move.forward = d ? (-sy / Math.min(d, STICK_REACH)) * live : 0;
        return;
      }
      if (f.moved) o.look(dx * LOOK_GAIN, dy * LOOK_GAIN);
    },
    opts,
  );

  const lift = (e: PointerEvent, cancelled: boolean) => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    fingers.delete(e.pointerId);
    clearTimeout(holdTimer);
    if (e.pointerId === walker) stopWalk();
    if (!cancelled && !f.held && !f.pair && !f.moved && performance.now() - f.t0 < TAP_MS) o.tap(f.x0, f.y0);
  };
  o.canvas.addEventListener('pointerup', (e) => lift(e, false), opts);
  o.canvas.addEventListener('pointercancel', (e) => lift(e, true), opts);

  return { move };
}
