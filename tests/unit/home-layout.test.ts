import { describe, expect, it } from 'vitest';
import {
  CELL_MAX,
  CELL_MIN,
  PER_SCREEN,
  PlaneCovers,
  collage,
  driftVelocity,
  gridFor,
  planeCells,
  readyArea,
  seenArea,
  windowCells,
  type Span,
} from '../../src/render/home/layout';

describe('the covers behind the glass: grid', () => {
  it('about the same number of covers on a screen, phone or desktop', () => {
    const desk = gridFor(1100, 900),
      phone = gridFor(412, 780);
    expect(desk.cell).toBeGreaterThan(phone.cell);
    const perScreen = (w: number, h: number, g: { cell: number }) => (w * h) / (g.cell * g.cell);
    expect(perScreen(1100, 900, desk)).toBeCloseTo(PER_SCREEN, 0);
    expect(perScreen(412, 780, phone)).toBeCloseTo(PER_SCREEN, 0);
  });
  it('the cell is held between its bounds', () => {
    expect(gridFor(100, 100).cell).toBe(CELL_MIN);
    expect(gridFor(6000, 4000).cell).toBe(CELL_MAX);
  });
});

describe('the covers behind the glass: collage', () => {
  const g = gridFor(1100, 900),
    anchor = { x: 550, y: 450 },
    need = windowCells(1100, 900, anchor, g);
  it('the window in cells reaches every edge', () => {
    const half = g.cell / 2;
    expect(anchor.x + need.x0 * g.pitch - half).toBeLessThan(0);
    expect(anchor.x + need.x0 * g.pitch + half).toBeGreaterThan(0);
    expect(anchor.x + need.x1 * g.pitch + half).toBeGreaterThan(1100);
    expect(anchor.y + need.y1 * g.pitch + half).toBeGreaterThan(900);
  });
  it('a few covers: a small cluster at the anchor, not full', () => {
    const { placed, full } = collage(Array<Span>(5).fill(1), 1100 / 900, need);
    expect(full).toBe(false);
    expect(placed).toHaveLength(5);
    expect(placed[0]).toMatchObject({ c: 0, r: 0 });
    for (const p of placed) expect(Math.hypot(p.c, p.r)).toBeLessThanOrEqual(1.5);
  });
  it('no two covers share a cell; a 2×2 takes four', () => {
    const spans: Span[] = Array.from({ length: 60 }, (_, i) => (i % 7 === 3 ? 2 : 1));
    const { placed } = collage(spans, 1100 / 900, need);
    const seen = new Set<string>();
    for (const p of placed)
      for (let dc = 0; dc < p.span; dc++)
        for (let dr = 0; dr < p.span; dr++) {
          const k = p.c + dc + ',' + (p.r + dr);
          expect(seen.has(k)).toBe(false);
          seen.add(k);
        }
    expect(placed.some((p) => p.span === 2)).toBe(true);
  });
  it('enough covers fill the window, and the rest are left out', () => {
    const { placed, full } = collage(Array<Span>(400).fill(1), 1100 / 900, need);
    expect(full).toBe(true);
    expect(placed.length).toBeLessThan(400);
    const at = new Set(placed.map((p) => p.c + ',' + p.r));
    for (let r = need.y0; r <= need.y1; r++)
      for (let c = need.x0; c <= need.x1; c++) expect(at.has(c + ',' + r)).toBe(true);
  });
});

describe('the covers behind the glass: the drifting plane', () => {
  const g = gridFor(1100, 900);
  it('the view travels up and a little to the right', () => {
    const v = driftVelocity();
    expect(v.y).toBeLessThan(0);
    expect(v.x).toBeGreaterThan(0);
    expect(Math.abs(v.x)).toBeLessThan(Math.abs(v.y));
  });
  it('the cells cover the seen area without gaps at the edges; neighbouring columns are staggered', () => {
    const area = seenArea({ x: 0, y: 0 }, 1100, 900, g),
      cells = planeCells(area, g);
    const byCol = new Map<number, number[]>();
    for (const c of cells) byCol.set(c.c, [...(byCol.get(c.c) ?? []), c.y]);
    const ys = [...byCol.entries()].sort((a, b) => a[0] - b[0]);
    expect(ys.length).toBeGreaterThan(4);
    const mod = (y: number) => ((y % g.pitch) + g.pitch) % g.pitch;
    expect(mod(ys[0][1][0])).not.toBe(mod(ys[1][1][0]));
    for (const [, col] of ys) {
      expect(Math.min(...col)).toBeLessThanOrEqual(area.y0);
      expect(Math.max(...col) + g.cell).toBeGreaterThanOrEqual(area.y1);
    }
  });
  it('the ready area reaches ahead of the view, in the way it travels', () => {
    const seen = seenArea({ x: 0, y: 0 }, 1100, 900, g),
      ready = readyArea({ x: 0, y: 0 }, 1100, 900, g);
    expect(ready.y0).toBeLessThan(seen.y0);
    expect(ready.x1).toBeGreaterThan(seen.x1);
    expect(ready.y1).toBe(seen.y1);
  });
});

describe('the covers behind the glass: which cover each cell shows', () => {
  const g = gridFor(1100, 900);
  const area = readyArea({ x: 0, y: 0 }, 1100, 900, g),
    cells = planeCells(area, g);
  it('decoded covers first; never the same as a neighbour', () => {
    const n = 40,
      deal = Array.from({ length: n }, (_, i) => i),
      decoded = new Set([1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25]);
    const covers = new PlaneCovers(n, deal);
    covers.prepare(cells, (i) => decoded.has(i));
    for (const { c, r } of cells) {
      const i = covers.get(c, r)!;
      for (const [dc, dr] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ]) {
        const j = covers.get(c + dc, r + dr);
        if (j !== undefined) expect(j).not.toBe(i);
      }
    }
    const shown = cells.map(({ c, r }) => covers.get(c, r)!);
    expect(shown.filter((i) => decoded.has(i)).length).toBeGreaterThan(shown.length / 2);
  });
  it('a seen cell whose cover is not decoded takes one that is', () => {
    const n = 30,
      deal = Array.from({ length: n }, (_, i) => i),
      decoded = new Set<number>();
    const covers = new PlaneCovers(n, deal);
    covers.prepare(cells, (i) => decoded.has(i));
    for (let i = 0; i < n; i += 2) decoded.add(i);
    covers.settle(cells, (i) => decoded.has(i));
    for (const { c, r } of cells) expect(decoded.has(covers.get(c, r)!)).toBe(true);
  });
  it('cells left behind are forgotten; the ones kept keep their cover', () => {
    const n = 50,
      covers = new PlaneCovers(
        n,
        Array.from({ length: n }, (_, i) => i),
      ),
      all = () => true;
    covers.prepare(cells, all);
    const keep = cells.slice(0, 10),
      before = keep.map(({ c, r }) => covers.get(c, r));
    covers.prepare(keep, all);
    expect(keep.map(({ c, r }) => covers.get(c, r))).toEqual(before);
    const gone = cells[cells.length - 1];
    expect(covers.get(gone.c, gone.r)).toBeUndefined();
  });
});
