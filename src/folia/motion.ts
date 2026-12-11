// Folia's DOM styles animate with framer-motion: each value of an element tweens or springs to the target its variant
// gives, from wherever it is and at the speed it has. Drawn on a canvas, those values are computed here by the same
// generators framer-motion runs (motion-dom's spring and keyframes, its default transitions, its colour and filter
// mixing), but sampled at a clock the engine gives — the screen's, or song time for an export — rather than on
// framer-motion's own frame loop, so the same frame always comes out the same.
import { getDefaultTransition, keyframes, spring } from 'motion-dom';

type Value = number | string;
type Generator = { next(t: number): { value: Value; done: boolean }; calculatedDuration?: number | null };

/** A variant's target: the values, with an optional transition and values set once it is done. */
export interface Target {
  [key: string]: unknown;
  transition?: Transition;
  transitionEnd?: Record<string, Value>;
}
export type Transition = Record<string, unknown>;
export type Variant = Target | ((custom: unknown) => Target);
export type Variants = Record<string, Variant>;

const ORCHESTRATION = new Set(['when', 'delay', 'delayChildren', 'staggerChildren', 'staggerDirection', 'repeat']);

/** framer-motion's getValueTransition: a value's own transition, or the default, or the whole one. */
function valueTransition(transition: Transition | undefined, key: string): Transition {
  if (!transition) return {};
  const own = (transition[key] ?? transition.default) as Transition | undefined;
  return own ? { ...own, delay: own.delay ?? transition.delay } : transition;
}

function isDefined(transition: Transition) {
  for (const key in transition) if (!ORCHESTRATION.has(key)) return true;
  return false;
}

/** One animated value: where it was sent from, with what generator, since when (s on the engine's clock). */
export class MotionProp {
  private generator: Generator | null = null;
  private start = 0;
  private delay = 0;
  private settled: Value;
  /** the value it left from, held through a delay (framer-motion starts nothing until the delay is over) */
  private from: Value;
  private end: Value | undefined;

  constructor(
    readonly key: string,
    initial: Value,
  ) {
    this.settled = initial;
    this.from = initial;
  }

  /** Its value at `now` (s). */
  get(now: number): Value {
    if (!this.generator) return this.settled;
    const elapsed = (now - this.start - this.delay) * 1000;
    if (elapsed < 0) return this.from;
    const state = this.generator.next(elapsed);
    if (state.done) {
      this.settled = this.end ?? state.value;
      this.generator = null;
      return this.settled;
    }
    return state.value;
  }

  /** Its speed at `now`, units per second (what a spring retargeted mid-flight starts with). */
  private velocity(now: number) {
    const a = this.get(now - 0.005),
      b = this.get(now);
    return typeof a === 'number' && typeof b === 'number' ? (b - a) / 0.005 : 0;
  }

  /** Sent to `target` (or through a list of keyframes, a null first one meaning where it is) at `now`, as
   *  framer-motion's animateMotionValue sends it. */
  to(target: Value | (Value | null)[], transition: Transition | undefined, now: number, end?: Value) {
    const from = this.get(now);
    const frames: Value[] = Array.isArray(target)
      ? target.map((v, i) => (v === null ? (i === 0 ? from : (target[i - 1] as Value)) : v))
      : [from, target];
    // (framer-motion animates 'none' as the other value with its numbers at zero: 'blur(0px)')
    for (let i = 0; i < frames.length; i++) {
      if (frames[i] !== 'none') continue;
      const other = frames.find((v) => typeof v === 'string' && v !== 'none');
      if (typeof other === 'string') frames[i] = zeroed(other);
    }
    const own = valueTransition(transition, this.key);
    const options: Transition = isDefined(own)
      ? own
      : { ...getDefaultTransition(this.key, { keyframes: frames } as never), delay: own.delay };
    const velocity = this.velocity(now);
    this.from = from;
    this.end = end;
    const last = frames[frames.length - 1]!;
    if (frames.every((v) => v === last) && end === undefined) {
      this.generator = null;
      this.settled = last;
      return;
    }
    const duration = options.duration === undefined ? undefined : Number(options.duration) * 1000;
    const springy = options.type === 'spring' && frames.length === 2 && frames.every((v) => typeof v === 'number');
    this.generator = (
      springy
        ? spring({ ...options, keyframes: frames, velocity, duration } as never)
        : keyframes({ ...options, keyframes: frames, duration: duration ?? 300 } as never)
    ) as Generator;
    this.start = now;
    this.delay = Number(options.delay ?? 0);
  }

  /** Jumps to a value (initial states, a value with no transition). */
  set(value: Value) {
    this.generator = null;
    this.settled = value;
  }

  /** Still moving at `now`. */
  moving(now: number) {
    this.get(now);
    return this.generator !== null;
  }
}

/** An element's animated values and the variant it is in (framer-motion's `animate={label}` with `variants`). */
export class MotionNode {
  private readonly props = new Map<string, MotionProp>();
  private label: string | null = null;

  constructor(
    private readonly variants: Variants,
    private readonly custom: unknown,
    initial: string | Target | null,
    private readonly defaults: Record<string, Value> = {},
  ) {
    if (initial !== null) {
      const target = typeof initial === 'string' ? this.resolve(initial) : initial;
      for (const [key, value] of Object.entries(target))
        if (key !== 'transition' && key !== 'transitionEnd') this.prop(key).set(value as Value);
      if (typeof initial === 'string') this.label = initial;
    }
  }

  private resolve(label: string): Target {
    const variant = this.variants[label];
    if (!variant) return {};
    return typeof variant === 'function' ? variant(this.custom) : variant;
  }

  private prop(key: string) {
    let prop = this.props.get(key);
    if (!prop) {
      prop = new MotionProp(key, this.defaults[key] ?? 0);
      this.props.set(key, prop);
    }
    return prop;
  }

  /** Into the variant `label` at `now` (nothing when it is in it already). */
  animate(label: string, now: number) {
    if (label === this.label) return;
    this.label = label;
    this.to(this.resolve(label), now);
  }

  /** To a target at `now` (framer-motion's `animate={{…}}`). */
  to(target: Target, now: number) {
    const end = target.transitionEnd ?? {};
    for (const [key, value] of Object.entries(target)) {
      if (key === 'transition' || key === 'transitionEnd') continue;
      this.prop(key).to(value as Value | Value[], target.transition, now, end[key]);
    }
  }

  /** A value at `now`, or its fallback when it was never animated. */
  get<T extends Value>(key: string, now: number, fallback: T): T {
    const prop = this.props.get(key);
    return (prop ? prop.get(now) : (this.defaults[key] ?? fallback)) as T;
  }

  /** Still moving at `now`. */
  moving(now: number) {
    for (const prop of this.props.values()) if (prop.moving(now)) return true;
    return false;
  }
}

/** A repeating keyframes animation (framer-motion's `repeat: Infinity` with one ease per segment, easeInOut unless
 *  given) at `now` (s): its period is `duration` (s), its phase counted from the clock's zero. */
export function loopKeyframes(frames: number[], duration: number, now: number, ease: string = 'easeInOut'): number {
  const key = `${frames.join(',')}|${duration}|${ease}`;
  let generator = loops.get(key);
  if (!generator) {
    generator = keyframes({ keyframes: frames, duration: duration * 1000, ease } as never) as Generator;
    loops.set(key, generator);
    if (loops.size > 64) loops.delete(loops.keys().next().value!);
  }
  const ms = duration * 1000;
  const t = (((now * 1000) % ms) + ms) % ms;
  return Number(generator.next(t).value);
}

const loops = new Map<string, Generator>();

/** A CSS value with its numbers at zero (framer-motion's animatable 'none'). */
function zeroed(value: string) {
  return value.replace(/-?[\d.]+/g, '0');
}

/** The px of a CSS `blur(Npx)` filter value ('none' is 0). */
export function blurOf(filter: Value) {
  if (typeof filter !== 'string') return 0;
  const match = /blur\(([\d.]+)px\)/.exec(filter);
  return match ? Number(match[1]) : 0;
}
