import { describe, expect, it } from 'vitest';
import { blurOf, MotionNode, MotionProp } from '../../src/folia/motion';

describe('folia motion (framer-motion generators sampled on a given clock)', () => {
  it('tweens with an explicit duration (easeInOut by default) and lands on the target', () => {
    const p = new MotionProp('opacity', 0);
    p.to(1, { duration: 0.4 }, 10);
    expect(p.get(10)).toBe(0);
    expect(p.get(10.2) as number).toBeCloseTo(0.5, 2);
    expect(p.get(10.4)).toBe(1);
    expect(p.moving(11)).toBe(false);
  });

  it('springs transform values by default and settles', () => {
    const p = new MotionProp('x', 0);
    p.to(100, undefined, 0);
    const mid = p.get(0.05) as number;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(100);
    expect(p.get(3)).toBe(100);
  });

  it('mixes colours and animates a none filter as blur(0px)', () => {
    const c = new MotionProp('color', '#000000');
    c.to('#ffffff', { duration: 1, ease: 'linear' }, 0);
    expect(String(c.get(0.5))).toMatch(/rgba?\(/);
    const f = new MotionProp('filter', 'none');
    f.to('blur(10px)', { duration: 1, ease: 'linear' }, 0);
    expect(blurOf(f.get(0.5))).toBeCloseTo(5, 0);
  });

  it('takes a value its own transition, and the end values once done', () => {
    const n = new MotionNode(
      {
        on: {
          opacity: 1,
          x: 10,
          filter: 'blur(4px)',
          transition: { type: 'spring', stiffness: 200, damping: 20, opacity: { duration: 0.1 } },
          transitionEnd: { filter: 'none' },
        },
      },
      null,
      { opacity: 0, x: 0, filter: 'none' },
    );
    n.animate('on', 0);
    expect(n.get('opacity', 0.1, 0)).toBe(1);
    expect(n.get('filter', 5, '')).toBe('none');
    expect(n.get('x', 5, 0)).toBe(10);
  });
});
