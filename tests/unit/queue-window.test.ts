import { expect, test } from 'vitest';
import { queueWindow } from '../../src/app/playback/queue-window';

// (5.0.3, audit D12: the first 3000 songs were kept, so in a queue of 5000 playing the 4201st came back as the 3000th)
test('a long queue keeps the stretch around the playing song and its place in it', () => {
  const ids = Array.from({ length: 5000 }, (_, i) => `s${i % 1200}`);
  const kept = queueWindow(ids, 4200);
  expect(kept.q).toHaveLength(3000);
  expect(kept.q[kept.i]).toBe(ids[4200]);
  // (the stretch ends with the queue's end; the occurrence, not the first song of that id: duplicates stay apart)
  expect(kept.i).toBe(2200);
  expect(queueWindow(ids, 10).i).toBe(10);
  const end = queueWindow(ids, 4999);
  expect(end.q[end.i]).toBe(ids[4999]);
  expect(end.q.at(-1)).toBe(ids[4999]);
});

test('a short queue is kept whole', () => {
  expect(queueWindow(['a', 'b', 'a'], 2)).toEqual({ q: ['a', 'b', 'a'], i: 2 });
  expect(queueWindow(['a'], 5)).toEqual({ q: ['a'], i: 0 });
});
