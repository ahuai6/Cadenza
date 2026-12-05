// The space's shapes: round arches (docs/SPACE.md: a semicircle on straight sides, no pointed arches), arch bands, wall
// panels with their doorways and windows cut out, and the rounded solids the furniture is made of.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** An arch-topped opening in a wall panel: its width, height and where it stands along the panel (and up it). */
export interface ArchHole {
  w: number;
  h: number;
  x?: number;
  y?: number;
}
/** A round window in a wall panel. */
export interface RoundHole {
  x: number;
  y: number;
  r: number;
}

/** A round arch's outline from (-w/2, 0) up over the top to (w/2, 0): straight sides, then a circular arc. */
export function archPts(w: number, h: number, n = 14) {
  const W = w / 2,
    r = Math.min(h, W),
    s = h - r,
    c = (r * r - W * W) / (2 * W),
    R = c + W,
    pts = [new THREE.Vector2(-W, 0)];
  if (s > 0.001) pts.push(new THREE.Vector2(-W, s));
  const a1 = Math.atan2(r, -c);
  for (let i = 1; i <= n; i++) {
    const t = Math.PI + ((a1 - Math.PI) * i) / n;
    pts.push(new THREE.Vector2(c + R * Math.cos(t), s + R * Math.sin(t)));
  }
  for (let i = pts.length - 2; i >= 0; i--) pts.push(new THREE.Vector2(-pts[i].x, pts[i].y));
  return pts;
}
/** A solid arch band (for ribs, tunnels, niche frames): the outer arch, then the inner arch walked back. */
export function bandShape(w: number, h: number, t: number) {
  const o = archPts(w + 2 * t, h + t),
    i = archPts(w, h).reverse();
  return new THREE.Shape(o.concat(i));
}
/** A wall panel in its own plane: x along, y up, thickness centred on z; its inner face is -z. */
export function panelGeo(
  W: number,
  H: number,
  t: number,
  door?: ArchHole | null,
  wins: (ArchHole & { y: number; x: number })[] = [],
  circles: RoundHole[] = [],
) {
  const sh = new THREE.Shape();
  sh.moveTo(-W / 2, 0);
  if (door) for (const q of archPts(door.w, door.h)) sh.lineTo(q.x + (door.x || 0), q.y);
  sh.lineTo(W / 2, 0);
  sh.lineTo(W / 2, H);
  sh.lineTo(-W / 2, H);
  for (const w of wins)
    sh.holes.push(new THREE.Path(archPts(w.w, w.h).map((q) => new THREE.Vector2(q.x + w.x, q.y + w.y))));
  for (const c of circles) {
    const p = new THREE.Path();
    p.absarc(c.x, c.y, c.r, 0, Math.PI * 2, true);
    sh.holes.push(p);
  }
  const g = new THREE.ExtrudeGeometry(sh, { depth: t, bevelEnabled: false, curveSegments: 20 });
  g.translate(0, 0, -t / 2);
  return g;
}
export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
/** a box with rounded edges (the radius kept inside the box) */
export const rbox = (w: number, h: number, d: number, r = 0.1) =>
  new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2 - 0.01, h / 2 - 0.01, d / 2 - 0.01));
export const cyl = (r0: number, r1: number, h: number, n = 32) => new THREE.CylinderGeometry(r0, r1, h, n);
export const extrude = (shape: THREE.Shape, depth: number) =>
  new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 20 });
