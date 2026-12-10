/* Where the library's covers lie behind the interface's glass (docs/design/new-ui.md, 三): a collage growing from a
   centre while there are too few to fill the window, and once there are enough, an endless plane of staggered columns
   the view travels slowly over. Pure arithmetic in CSS pixels; the renderer draws what this places, the app's glue
   decides which cover goes where. */

/** covers seen on one screen, about (a 2×2 cover counts four): the same density on a phone and on a desktop */
export const PER_SCREEN = 11;
/** the cell's side is held between these (CSS px) */
export const CELL_MIN = 140;
export const CELL_MAX = 340;
/** the gap between cells, as a part of the cell's side */
export const GAP_K = 0.04;
/** the view's travel over the drifting plane: CSS px a second, and its direction (radians from straight up, clockwise) */
export const DRIFT_SPEED = 12;
export const DRIFT_ANGLE = (25 * Math.PI) / 180;
/** how far ahead of the view a cell is given its cover and has it decoded (seconds of travel) */
export const READY_AHEAD_S = 4;

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface Grid {
  /** a cell's side (CSS px) */
  cell: number;
  /** from one cell to the next: the side and the gap */
  pitch: number;
}

/** The grid for a view of w × h CSS px (the part of the window the covers are seen in). */
export function gridFor(w: number, h: number): Grid {
  const cell = Math.round(
    Math.min(CELL_MAX, Math.max(CELL_MIN, Math.sqrt((Math.max(1, w) * Math.max(1, h)) / PER_SCREEN))),
  );
  return { cell, pitch: Math.round(cell * (1 + GAP_K)) };
}

export type Span = 1 | 2;
export interface Placed {
  /** the cover's place in the list given */
  item: number;
  /** its top-left cell, counted from the cell whose centre is the anchor */
  c: number;
  r: number;
  span: Span;
}

/** Cells from the anchor outwards, nearest first: an ellipse the view's shape, so the collage grows as the window is. */
function cellsOutward(radius: number, aspect: number): [number, number][] {
  const out: [number, number, number, number][] = [];
  for (let r = -radius; r <= radius; r++)
    for (let c = -radius; c <= radius; c++) out.push([c, r, Math.hypot(c / aspect, r), Math.atan2(r, c)]);
  // (the angle breaks the ties, the same way every time)
  out.sort((a, b) => a[2] - b[2] || a[3] - b[3]);
  return out.map(([c, r]) => [c, r]);
}

/** how far down the list of cells a 2×2 cover looks for room before it is laid as a 1×1 */
const BIG_LOOK = 48;

/** The collage: each cover in turn at the free place nearest the anchor (a 2×2 one where four free cells meet). `need`
 *  is the window in cells around the anchor (inclusive); once every one of them holds a cover the collage is `full` and
 *  the rest are left out (the plane drifts then). `aspect` is the view's width over its height. */
export function collage(spans: readonly Span[], aspect: number, need: Rect): { placed: Placed[]; full: boolean } {
  const reach = Math.max(Math.abs(need.x0), Math.abs(need.x1), Math.abs(need.y0), Math.abs(need.y1)) + 2;
  const radius = Math.max(2, Math.ceil(reach * Math.max(1, aspect, 1 / aspect)));
  const order = cellsOutward(radius, Math.max(0.2, aspect));
  const taken = new Set<string>(),
    key = (c: number, r: number) => c + ',' + r;
  const inNeed = (c: number, r: number) => c >= need.x0 && c <= need.x1 && r >= need.y0 && r <= need.y1;
  let left = 0;
  for (let r = need.y0; r <= need.y1; r++) for (let c = need.x0; c <= need.x1; c++) left++;
  const placed: Placed[] = [];
  let first = 0;
  const take = (c: number, r: number) => {
    taken.add(key(c, r));
    if (inNeed(c, r)) left--;
  };
  for (let item = 0; item < spans.length && left > 0; item++) {
    while (first < order.length && taken.has(key(order[first][0], order[first][1]))) first++;
    if (first >= order.length) break;
    let span = spans[item];
    let at = first;
    if (span === 2) {
      let found = -1;
      for (let i = first, n = 0; i < order.length && n < BIG_LOOK; i++) {
        const [c, r] = order[i];
        if (taken.has(key(c, r))) continue;
        n++;
        if (!taken.has(key(c + 1, r)) && !taken.has(key(c, r + 1)) && !taken.has(key(c + 1, r + 1))) {
          found = i;
          break;
        }
      }
      if (found < 0) span = 1;
      else at = found;
    }
    const [c, r] = order[at];
    take(c, r);
    if (span === 2) {
      take(c + 1, r);
      take(c, r + 1);
      take(c + 1, r + 1);
    }
    placed.push({ item, c, r, span });
  }
  return { placed, full: left <= 0 };
}

/** The window in cells around the anchor: every cell any part of the window falls in. `anchor` is where the centre of
 *  cell (0, 0) lies in the window (CSS px). */
export function windowCells(w: number, h: number, anchor: { x: number; y: number }, g: Grid): Rect {
  // (cell c spans anchor.x + c·pitch ± cell/2: it is in the window while that span overlaps 0..w)
  const half = g.cell / 2;
  return {
    x0: Math.floor((-anchor.x - half) / g.pitch) + 1,
    x1: Math.ceil((w - anchor.x + half) / g.pitch) - 1,
    y0: Math.floor((-anchor.y - half) / g.pitch) + 1,
    y1: Math.ceil((h - anchor.y + half) / g.pitch) - 1,
  };
}

/* ---------- the drifting plane ---------- */

/** The view's velocity over the plane (CSS px a second): up and a little to the right. */
export function driftVelocity(): { x: number; y: number } {
  return { x: Math.sin(DRIFT_ANGLE) * DRIFT_SPEED, y: -Math.cos(DRIFT_ANGLE) * DRIFT_SPEED };
}
/** a column's own offset downwards (px): each next column half a cell from its neighbour, staggered as the wall's drift */
export const columnShift = (c: number, g: Grid) => (c & 1 ? g.pitch / 2 : 0);

export interface PlaneCell {
  c: number;
  r: number;
  /** its top left on the plane (CSS px) */
  x: number;
  y: number;
}
/** The plane's cells any part of which falls in `area` (plane coordinates, CSS px). */
export function planeCells(area: Rect, g: Grid): PlaneCell[] {
  const out: PlaneCell[] = [];
  const c0 = Math.floor(area.x0 / g.pitch) - 1,
    c1 = Math.ceil(area.x1 / g.pitch);
  for (let c = c0; c <= c1; c++) {
    const x = c * g.pitch;
    if (x + g.cell <= area.x0 || x >= area.x1) continue;
    const shift = columnShift(c, g),
      r0 = Math.floor((area.y0 - shift) / g.pitch) - 1,
      r1 = Math.ceil((area.y1 - shift) / g.pitch);
    for (let r = r0; r <= r1; r++) {
      const y = r * g.pitch + shift;
      if (y + g.cell <= area.y0 || y >= area.y1) continue;
      out.push({ c, r, x, y });
    }
  }
  return out;
}
/** What is seen from a view at `cam` (its top left on the plane) of w × h: the area, a cell's margin around it. */
export function seenArea(cam: { x: number; y: number }, w: number, h: number, g: Grid): Rect {
  return { x0: cam.x - g.pitch, y0: cam.y - g.pitch, x1: cam.x + w + g.pitch, y1: cam.y + h + g.pitch };
}
/** What is made ready: the seen area and where it will be `READY_AHEAD_S` from now, and everything between. */
export function readyArea(cam: { x: number; y: number }, w: number, h: number, g: Grid): Rect {
  const v = driftVelocity(),
    a = seenArea(cam, w, h, g),
    dx = v.x * READY_AHEAD_S,
    dy = v.y * READY_AHEAD_S;
  return {
    x0: Math.min(a.x0, a.x0 + dx),
    y0: Math.min(a.y0, a.y0 + dy),
    x1: Math.max(a.x1, a.x1 + dx),
    y1: Math.max(a.y1, a.y1 + dy),
  };
}

/** Which cover each cell of the drifting plane shows. A cell is given one as it comes into the ready area — one already
 *  decoded where there is one, never the same as a neighbour's — and keeps it while it is seen; a cell seen with a cover
 *  not decoded yet is given another that is. Cells left behind are forgotten (the view never comes back to them). */
export class PlaneCovers {
  private at = new Map<string, number>();
  private next = 0;
  constructor(
    /** how many covers there are */
    private readonly n: number,
    /** the order they are dealt in (a permutation of 0..n-1) */
    private readonly deal: readonly number[],
  ) {}
  private static key(c: number, r: number) {
    return c + ',' + r;
  }
  /** the cover at a cell, if it has been given one */
  get(c: number, r: number): number | undefined {
    return this.at.get(PlaneCovers.key(c, r));
  }
  private neighbours(c: number, r: number): Set<number> {
    const out = new Set<number>();
    for (const [dc, dr] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
      [-1, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
    ]) {
      const v = this.at.get(PlaneCovers.key(c + dc, r + dr));
      if (v !== undefined) out.add(v);
    }
    return out;
  }
  /** The next cover in the deal that `ok` takes and no neighbour shows; the next one no neighbour shows if `ok` takes
   *  none; the next one at all if every one is a neighbour's (a library of a few covers). */
  private pick(c: number, r: number, ok: (i: number) => boolean): number {
    const near = this.neighbours(c, r);
    let fallback = -1,
      any = -1;
    for (let k = 0; k < this.n; k++) {
      const i = this.deal[(this.next + k) % this.n];
      if (any < 0) any = i;
      if (near.has(i)) continue;
      if (ok(i)) {
        this.next = (this.next + k + 1) % this.n;
        return i;
      }
      if (fallback < 0) fallback = i;
    }
    const i = fallback >= 0 ? fallback : any;
    this.next = (this.next + 1) % this.n;
    return i;
  }
  /** Give each cell of the ready area a cover (the ones it has keep theirs); forget the cells outside it. */
  prepare(cells: readonly PlaneCell[], ready: (i: number) => boolean) {
    if (!this.n) return;
    const keep = new Set<string>();
    for (const { c, r } of cells) {
      const k = PlaneCovers.key(c, r);
      keep.add(k);
      if (!this.at.has(k)) this.at.set(k, this.pick(c, r, ready));
    }
    for (const k of [...this.at.keys()]) if (!keep.has(k)) this.at.delete(k);
  }
  /** A seen cell whose cover is not decoded is given one that is (if any is): nothing is ever seen loading. */
  settle(cells: readonly PlaneCell[], ready: (i: number) => boolean) {
    if (!this.n) return;
    for (const { c, r } of cells) {
      const k = PlaneCovers.key(c, r),
        i = this.at.get(k);
      if (i !== undefined && ready(i)) continue;
      this.at.delete(k);
      const j = this.pick(c, r, ready);
      if (ready(j)) this.at.set(k, j);
    }
  }
}
