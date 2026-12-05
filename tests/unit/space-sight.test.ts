// Which rooms the space draws from where the eye is (src/app/space/systems/sight.ts): the walls hide the rest.
import { describe, expect, it } from 'vitest';
import * as PL from '../../src/app/space/plan';
import { roomsInSight, throughAll } from '../../src/app/space/systems/sight';

describe('rooms in sight', () => {
  it('from inside a room off the ring: that room and the ring, never another room off the ring', () => {
    const seen = roomsInSight(PL.centre('settings'));
    expect(seen.has('settings')).toBe(true);
    expect(seen.has('gallery')).toBe(true);
    expect(seen.has('lists')).toBe(false);
  });
  it('from the atrium: a room off the ring only in line with its doorways', () => {
    const th = PL.ROOMS.lists.th;
    expect(roomsInSight(PL.at(th, 2)).has('lists')).toBe(true);
    expect(roomsInSight(PL.at(th, 5, 9)).has('lists')).toBe(false);
  });
  it('lines through openings: one straight line through all, or none', () => {
    const c = { x: 0, z: 0 };
    expect(throughAll(c, [])).toBe(true);
    expect(
      throughAll(c, [
        [-1, -2, 1, -2],
        [-1, -4, 1, -4],
      ]),
    ).toBe(true);
    expect(
      throughAll(c, [
        [-1, -2, 1, -2],
        [5, -4, 7, -4],
      ]),
    ).toBe(false);
  });
});
