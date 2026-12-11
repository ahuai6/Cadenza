// The slice of framer-motion's MotionValue Folia's visualizers read: a value with get/set and
// change listeners. Cadenza drives these from its own clock and rhythm (src/folia/engines).
export interface MotionValue<T = number> {
  get(): T;
  set(value: T): void;
  on(event: 'change', listener: (value: T) => void): () => void;
}

export function motionValue<T>(initial: T): MotionValue<T> {
  let value = initial;
  const listeners = new Set<(value: T) => void>();
  return {
    get: () => value,
    set(v: T) {
      if (Object.is(v, value)) return;
      value = v;
      for (const l of listeners) l(v);
    },
    on(_event, listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// The variant tables Folia's DOM styles hand framer-motion: a label to a target, or to a function of the element's
// `custom` value (typed by each variant itself, so any function of one value fits). Cadenza samples them with
// src/folia/motion.ts.
export type Variants = Record<string, Record<string, unknown> | ((custom: never) => Record<string, unknown>)>;
