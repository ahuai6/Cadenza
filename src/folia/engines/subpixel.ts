// Text that moves slowly on a 2D canvas, kept moving smoothly. Chrome lays a fillText's glyphs on whole device pixels
// down the page (measured 2026-12-12: a run drawn at y 50, 50.25 lands on the same pixels, at 50.5 one pixel lower —
// with or without a translate, a scale or a tiny turn), so text drifting a few pixels a second, as the Folia styles'
// breathing float and their lines leaving do, stepped a pixel at a time and read as a low frame rate. Upstream's DOM
// moves its words by compositor transforms, which never step. Drawn instead at the whole-pixel part of its place on a
// scratch canvas and set into the frame with drawImage at the remainder — an image is filtered to the sub-pixel —
// the text moves as smoothly as upstream's.

/** A rectangle in the drawing's own units (the transform current when it is drawn). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** below this much of a device pixel from a whole one the drawing goes straight onto the frame */
const SNAP_EPSILON = 0.02;

/** The canvas state a drawing may rely on without setting it itself, carried to the scratch canvas. */
const CARRIED = [
  'font',
  'fillStyle',
  'strokeStyle',
  'lineWidth',
  'textAlign',
  'textBaseline',
  'letterSpacing',
  'filter',
] as const;

export class SubpixelText {
  private canvas: HTMLCanvasElement | null = null;
  private g: CanvasRenderingContext2D | null = null;

  /** Runs `paint` as if on `g` with its current transform, the result set in at the transform's sub-pixel place.
   *  `box` (with `pad` around it, for glows and shadows) bounds what it draws; what falls outside is lost. */
  draw(g: CanvasRenderingContext2D, box: Box, pad: number, paint: (g: CanvasRenderingContext2D) => void) {
    const m = g.getTransform();
    const fx = m.e - Math.round(m.e);
    const fy = m.f - Math.round(m.f);
    if (Math.abs(fx) < SNAP_EPSILON && Math.abs(fy) < SNAP_EPSILON) {
      paint(g);
      return;
    }
    const W = g.canvas.width;
    const H = g.canvas.height;
    // (the box's corners in device px, its bounds whole pixels around them, inside the frame)
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const [u, v] of [
      [box.x - pad, box.y - pad],
      [box.x + box.w + pad, box.y - pad],
      [box.x - pad, box.y + box.h + pad],
      [box.x + box.w + pad, box.y + box.h + pad],
    ]) {
      const dx = m.a * u + m.c * v + m.e;
      const dy = m.b * u + m.d * v + m.f;
      x0 = Math.min(x0, dx);
      y0 = Math.min(y0, dy);
      x1 = Math.max(x1, dx);
      y1 = Math.max(y1, dy);
    }
    const bx = Math.max(0, Math.floor(x0) - 1);
    const by = Math.max(0, Math.floor(y0) - 1);
    const bw = Math.min(W, Math.ceil(x1) + 2) - bx;
    const bh = Math.min(H, Math.ceil(y1) + 2) - by;
    if (bw <= 0 || bh <= 0) return;
    const h = this.scratch(W, H);
    if (!h) {
      paint(g);
      return;
    }
    h.setTransform(1, 0, 0, 1, 0, 0);
    h.globalAlpha = 1;
    h.globalCompositeOperation = 'source-over';
    h.clearRect(bx, by, bw, bh);
    for (const k of CARRIED) (h as unknown as Record<string, unknown>)[k] = g[k];
    h.globalAlpha = g.globalAlpha;
    h.setTransform(m.a, m.b, m.c, m.d, m.e - fx, m.f - fy);
    paint(h);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.filter = 'none';
    g.drawImage(this.canvas!, bx, by, bw, bh, bx + fx, by + fy, bw, bh);
    g.restore();
  }

  /** The scratch canvas, at least the frame's size (grown, never shrunk, while in use). */
  private scratch(W: number, H: number) {
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.g = this.canvas.getContext('2d');
    }
    if (this.canvas.width < W || this.canvas.height < H) {
      this.canvas.width = Math.max(this.canvas.width, W);
      this.canvas.height = Math.max(this.canvas.height, H);
    }
    return this.g;
  }

  /** Lets the scratch canvas go. */
  dispose() {
    if (this.canvas) this.canvas.width = this.canvas.height = 0;
    this.canvas = null;
    this.g = null;
  }
}
