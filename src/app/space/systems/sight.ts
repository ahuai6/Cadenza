// Which rooms can be seen from where the eye is (plan.ts), and the culling that hides the rest. Every small thing built
// into the world is filed under the room it stands in. Each frame, before the picture is drawn, the rooms that cannot be
// seen are hidden, and shown again straight after: the walls hide them anyway, but the GPU would still draw them (and
// the ink pass draw them twice). From a room off the ring only that room and the ring can be seen (the atrium too when
// standing in line with the doors); from the atrium, a room off the ring only in line with its doorways; from the ring,
// the rooms whose doors are round its curve within sight. Big things (walls, the sky, the hills) and things that move
// between rooms are always drawn.
import * as THREE from 'three';
import * as PL from '../plan';
import type { P2, RoomId, SideRoom } from '../plan';

const SIDE: SideRoom[] = ['lists', 'listening', 'settings'];
// A room off the ring is reached through four openings in a row along its own line: the atrium's door, the far side of
// that door's tube, the ring's outer door, the end of the passage. A room can be seen when one straight line from the
// eye passes through every opening between the eye and the room; each opening is a range of directions from the eye,
// so the room is in sight when those ranges overlap. (Doors are taken a little wider than they are.)
const OPEN = [PL.ATRIUM.r, PL.RING.r0, PL.RING.r1, PL.ROOM_IN];
/** an opening: its two edges on the floor plan (ax, az, bx, bz) */
type Gap = [number, number, number, number];

/** Whether one straight line from `c` passes through every opening in turn. */
export function throughAll(c: P2, gaps: Gap[]) {
  if (!gaps.length) return true;
  // (directions measured as angles from the line to the middle of the first opening, so they never wrap round)
  const m0 = gaps[0],
    rx = (m0[0] + m0[2]) / 2 - c.x,
    rz = (m0[1] + m0[3]) / 2 - c.z,
    rl = Math.hypot(rx, rz) || 1,
    ux = rx / rl,
    uz = rz / rl;
  let lo = -Infinity,
    hi = Infinity;
  const ang = (x: number, z: number) => Math.atan2((x - c.x) * uz - (z - c.z) * ux, (x - c.x) * ux + (z - c.z) * uz);
  for (const [ax, az, bx, bz] of gaps) {
    const p = ang(ax, az),
      q = ang(bx, bz);
    lo = Math.max(lo, Math.min(p, q));
    hi = Math.min(hi, Math.max(p, q));
    if (lo > hi) return false;
  }
  return true;
}
/** The openings on room `id`'s line between `c` and the room (`toward`), or between `c` and the atrium. */
export function gapsOf(id: SideRoom, c: P2, toward: boolean): Gap[] {
  const th = PL.ROOMS[id].th,
    along = (c.x - PL.A.x) * Math.sin(th) - (c.z - PL.A.z) * Math.cos(th),
    h = PL.DOOR_HALF + 0.35,
    out: Gap[] = [];
  for (const r of OPEN) {
    if (toward ? r <= along : r >= along) continue;
    const p = PL.at(th, r, -h),
      q = PL.at(th, r, h);
    out.push([p.x, p.z, q.x, q.z]);
  }
  return toward ? out : out.reverse();
}
/** The rooms that can be seen from `c`. */
export function roomsInSight(c: P2): Set<RoomId> {
  const th = Math.atan2(c.x - PL.A.x, -(c.z - PL.A.z)),
    seen = new Set<RoomId>(['gallery', 'atrium']);
  // (the eye pressed into a wall or a doorway's edge belongs to no room: nothing is hidden then)
  const reg = PL.regionAt(c);
  if (!reg) return new Set<RoomId>(['gallery', 'atrium', ...SIDE]);
  const here = reg.room;
  if ((SIDE as RoomId[]).includes(here)) {
    seen.add(here);
    const out = gapsOf(here as SideRoom, c, false);
    if (!throughAll(c, out)) seen.delete('atrium');
    for (const id of SIDE) if (id !== here && throughAll(c, [...out, ...gapsOf(id, c, true)])) seen.add(id);
    return seen;
  }
  for (const id of SIDE) {
    // (from the ring a room's door can also be seen round the ring's curve, the atrium's openings aside)
    const round = here === 'gallery' && Math.abs(PL.turn(th, PL.ROOMS[id].th)) < (95 * Math.PI) / 180;
    const all = gapsOf(id, c, true);
    if (throughAll(c, all) || (round && throughAll(c, all.slice(-2)))) seen.add(id);
  }
  return seen;
}

/** The world's small things filed by room, hidden for a frame where their room is out of sight. */
export class RoomCull {
  readonly filed: { o: THREE.Object3D; r: RoomId }[] = [];
  private culled: THREE.Object3D[] = [];
  /** File `world`'s children (skipping what `keep` says is always drawn: the building itself, what moves). */
  file(world: THREE.Object3D, keep: (o: THREE.Object3D) => boolean) {
    const bb = new THREE.Box3(),
      sp = new THREE.Sphere();
    world.updateMatrixWorld(true);
    for (const o of world.children) {
      if (keep(o)) continue;
      bb.setFromObject(o);
      if (bb.isEmpty()) continue;
      bb.getBoundingSphere(sp);
      if (sp.radius > 7) continue;
      // (filed by where it was put — a chair and the soft shade under it go together — or, built in place, by its middle)
      const r = PL.regionAt(o.position.lengthSq() > 1e-4 ? o.position : sp.center)?.room;
      if (r) this.filed.push({ o, r });
    }
  }
  clear() {
    this.filed.length = 0;
  }
  /** Before drawing: hide what cannot be seen from `eye` (not on a frame that redraws the shadows: they come from all). */
  hide(eye: P2, shadowsRedrawn: boolean) {
    this.culled.length = 0;
    if (shadowsRedrawn || !this.filed.length) return;
    const seen = roomsInSight(eye);
    for (const f of this.filed)
      if (!seen.has(f.r) && f.o.visible) {
        f.o.visible = false;
        this.culled.push(f.o);
      }
  }
  /** After drawing: show it again. */
  show() {
    for (const o of this.culled) o.visible = true;
    this.culled.length = 0;
  }
}
