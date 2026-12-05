// What hangs on the space's walls (docs/SPACE.md), so no wall is bare: sconces that glow (and swell with the beat),
// framed prints, shelves with books and a small pot; and where on a wall a thing goes.
import * as THREE from 'three';
import * as PL from '../plan';
import type { P2 } from '../plan';
import { rnd } from './hash';
import { box, rbox } from './geometry';
import { SC_MAX, type MaterialKit } from './materials';
import type { BuildKit } from './build';
import type { CanvasKit } from './canvases';

/** A place on a wall: where (just off its face) and the turn that faces into the room. */
export interface WallSpot {
  x: number;
  y: number;
  z: number;
  ry: number;
}
// a point on the inside of a round wall about c (at compass way th, a height, just off its face), facing in
export const onArc = (c: P2, r: number, th: number, y: number, off = 0.05): WallSpot => ({
  x: c.x + Math.sin(th) * (r - off),
  y,
  z: c.z - Math.cos(th) * (r - off),
  ry: -th,
});
// a point on one of a room's flat walls ('far', 'left', 'right' as you come in), `along` it from its middle
export const onFlat = (
  id: 'lists' | 'settings',
  wall: 'far' | 'left' | 'right',
  along: number,
  y: number,
  off = 0.05,
): WallSpot => {
  const R = PL.ROOMS[id],
    th = R.th,
    f = (x: number, z: number) => Math.atan2(x, z);
  if (wall === 'far') {
    const p = PL.at(th, PL.ROOM_IN + R.d - off, along);
    return { ...p, y, ry: f(-Math.sin(th), Math.cos(th)) };
  }
  const s = wall === 'right' ? 1 : -1,
    p = PL.at(th, PL.ROOM_IN + R.d / 2 + along, s * (R.w / 2 - off));
  return { ...p, y, ry: f(-s * Math.cos(th), -s * Math.sin(th)) };
};

export function wallKit(
  world: THREE.Group,
  { MAT, flat, SC, SC_N }: Pick<MaterialKit, 'MAT' | 'flat' | 'SC' | 'SC_N'>,
  { mesh, noLine }: Pick<BuildKit, 'mesh' | 'noLine'>,
  { textTex }: Pick<CanvasKit, 'textTex'>,
  vaseProfile: [number, number][],
) {
  const V2 = THREE.Vector2,
    V3 = THREE.Vector3;
  const hang = (g: THREE.Group, w: WallSpot) => {
    g.position.set(w.x, w.y, w.z);
    g.rotation.y = w.ry;
    world.add(g);
    return g;
  };
  const sconces: { bulb: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; i: number; ph: number }[] = [];
  const BULB = new THREE.Color(1.7, 1.38, 0.98);
  // a sconce (docs/SPACE.md, 壁燈): a half disc standing out from the wall like a shallow dish, its light thrown up the
  // wall in a soft fan; the lamp itself only a warm line along the dish's rim, never looked into
  function sconce(w: WallSpot) {
    const g = hang(new THREE.Group(), w);
    // (the dish: a half disc, flat side to the wall, a little thicker at its rim than a plate)
    const dish = mesh(new THREE.CylinderGeometry(0.3, 0.26, 0.09, 32, 1, false, -Math.PI / 2, Math.PI), MAT.ivory, g);
    dish.position.set(0, 0, 0.005);
    const bulb = new THREE.Mesh(
      new THREE.CylinderGeometry(0.255, 0.255, 0.012, 32, 1, false, -Math.PI / 2, Math.PI),
      flat(BULB.clone()),
    );
    bulb.position.set(0, 0.05, 0.01);
    g.add(bulb);
    noLine.push(bulb);
    // (its light on the wall: a point a little above the dish, a hand's breadth off the wall's face)
    const i = SC_N.value;
    if (i < SC_MAX) {
      const off = new V3(Math.sin(w.ry), 0, Math.cos(w.ry)).multiplyScalar(0.05);
      SC.value[i].set(w.x + off.x, w.y + 0.12, w.z + off.z, 1);
      SC_N.value = i + 1;
    }
    sconces.push({ bulb, i, ph: rnd(w.x * 3.1 + w.z) * 6.28 });
    return g;
  }
  // the sconces breathe a little on their own (a flame's slow unevenness), and brighten with each beat
  function sconceTick(now: number, push: number, sw: number) {
    const t = now / 1000;
    for (const s of sconces) {
      const f = 1 + 0.05 * Math.sin(t * 1.7 + s.ph) * Math.sin(t * 2.9 + s.ph * 2) + 0.55 * push + 0.25 * sw;
      if (s.i < SC_MAX) SC.value[s.i].w = f;
      s.bulb.material.color.copy(BULB).multiplyScalar(f);
    }
  }
  // a framed print: an ink frame, an ivory mount, a small composition of flat shapes
  function print(w: WallSpot, pw: number, ph: number, cols: string[], seed: number) {
    const g = hang(new THREE.Group(), w);
    mesh(box(pw + 0.12, ph + 0.12, 0.05), MAT.ink, g).position.z = 0.025;
    mesh(box(pw + 0.02, ph + 0.02, 0.055), MAT.ivory, g).position.z = 0.03;
    const art = textTex(256, Math.round((256 * ph) / pw), (q, W, H) => {
      q.fillStyle = '#EFE6D6';
      q.fillRect(0, 0, W, H);
      const pick = (k: number) => cols[Math.floor(rnd(seed * 7 + k) * cols.length)];
      for (let k = 0; k < 4; k++) {
        const kind = Math.floor(rnd(seed * 3 + k * 11) * 3),
          x = W * (0.2 + 0.6 * rnd(seed + k * 5.1)),
          y = H * (0.2 + 0.6 * rnd(seed * 2 + k * 3.7)),
          r = W * (0.12 + 0.16 * rnd(seed + k));
        q.fillStyle = pick(k);
        q.beginPath();
        if (kind === 0) q.arc(x, y, r, 0, 7);
        else if (kind === 1) {
          q.arc(x, y, r, Math.PI, 0);
          q.closePath();
        } else q.rect(x - r / 2, y - r, r, r * 2);
        q.fill();
      }
    });
    const a = mesh(new THREE.PlaneGeometry(pw - 0.16, ph - 0.16), flat('#fff', { map: art }), g, false);
    a.position.z = 0.06;
    return g;
  }
  // a shelf with books and a small pot
  function shelf(w: WallSpot, len: number, seed: number) {
    const g = hang(new THREE.Group(), w);
    mesh(rbox(len, 0.06, 0.3, 0.02), MAT.oat, g).position.z = 0.15;
    for (const sx of [-1, 1]) {
      const b = mesh(box(0.04, 0.16, 0.2), MAT.ink, g);
      b.position.set(sx * (len / 2 - 0.2), -0.1, 0.1);
    }
    let x = -len / 2 + 0.12;
    const BK = [MAT.clay, MAT.olive, MAT.mist, MAT.kraft, MAT.ivory, MAT.taupe];
    while (x < len * 0.15) {
      const bw = 0.05 + rnd(seed + x * 9) * 0.05,
        bh = 0.2 + rnd(seed * 2 + x * 7) * 0.14,
        b = mesh(box(bw, bh, 0.2), BK[Math.floor(rnd(seed + x * 13) * BK.length)], g);
      b.position.set(x + bw / 2, 0.03 + bh / 2, 0.14);
      if (rnd(seed + x) < 0.2) b.rotation.z = 0.12;
      x += bw + 0.008;
    }
    const pot = mesh(
      new THREE.LatheGeometry(
        vaseProfile.map(([a, b]) => new V2(a * 0.32, b * 0.32)),
        24,
      ),
      MAT.clay,
      g,
    );
    pot.position.set(len * 0.3, 0.03, 0.15);
    return g;
  }
  return { sconces, sconce, sconceTick, print, shelf };
}
