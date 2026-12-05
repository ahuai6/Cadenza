// The space's shapes: round arches (docs/SPACE.md: a semicircle on straight sides, no pointed arches) and the rounded
// solids the furniture is made of.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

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
export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
/** a box with rounded edges (the radius kept inside the box) */
export const rbox = (w: number, h: number, d: number, r = 0.1) =>
  new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2 - 0.01, h / 2 - 0.01, d / 2 - 0.01));
export const cyl = (r0: number, r1: number, h: number, n = 32) => new THREE.CylinderGeometry(r0, r1, h, n);
export const extrude = (shape: THREE.Shape, depth: number) =>
  new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 20 });
