// How much light the eye is looking straight into (what the dream pass adjusts the picture to: render/passes.ts
// DreamPass): the skylights within sight, weighted by how close the centre of view is to them and how squarely they
// face the eye. (The ring plan's windows are open holes onto the sky beyond; only the wells in the roofs count as
// lights. The stained glass of the first plan, weighed here too, went with it — 10405e1.)
import * as THREE from 'three';
import * as PL from '../plan';
import type { RoomId } from '../plan';
import { smooth } from '../rigs/rig';

interface Light {
  p: THREE.Vector3;
  n: THREE.Vector3;
  size: number;
  base: number;
  room: RoomId | null;
  /** whether nothing stands between it and the eye (looked at again a few times a second) */
  vis?: boolean | null;
}

export interface LightsInViewOptions {
  camera: THREE.Camera;
  /** the open wells in the roofs: centre, radius and the roof's height (m) */
  domes: { c: THREE.Vector3; r: number; y: number }[];
  /** everything that blocks a line of sight */
  solids: () => THREE.Object3D[];
  /** the eye's height (m) */
  eye: number;
}

const regionOf = (p: THREE.Vector3) => PL.regionAt({ x: p.x, z: p.z });

/** how far the eye's line to a light is looked along again, in frames (every eighth) */
const RECHECK = 8;

export class LightsInView {
  private all: Light[] | null = null;
  private frame = 0;
  private ray = new THREE.Raycaster();
  private v = new THREE.Vector3();
  private f = new THREE.Vector3();
  private d = new THREE.Vector3();
  constructor(private o: LightsInViewOptions) {}

  /** every light, found once the building is built */
  get lights(): Light[] {
    return (this.all ||= this.build());
  }
  private build(): Light[] {
    const { domes, eye } = this.o;
    return domes.map((d) => {
      const r = regionOf(new THREE.Vector3(d.c.x, eye, d.c.z));
      return {
        p: new THREE.Vector3(d.c.x, d.y + 1, d.c.z),
        n: new THREE.Vector3(0, 1, 0),
        size: d.r * 2.4,
        base: 1.6,
        room: r ? r.room : null,
      };
    });
  }
  /** The light looked into now (0 none; 1.6 a well seen straight up). */
  measure() {
    const { camera, solids } = this.o,
      d = this.d;
    camera.updateMatrixWorld(true);
    const cam = camera.getWorldPosition(this.v),
      fwd = camera.getWorldDirection(this.f);
    let I = 0;
    const check = this.frame++ % RECHECK === 0;
    for (const L of this.lights) {
      d.subVectors(L.p, cam);
      const dist = d.length();
      if (dist < 0.5) continue;
      d.multiplyScalar(1 / dist);
      const ang = Math.acos(Math.max(-1, Math.min(1, fwd.dot(d)))),
        half = Math.atan(L.size / 2 / dist),
        w = 1 - smooth(half * 0.5, half * 1.6 + 0.06, ang);
      if (w <= 0) {
        L.vis = null;
        continue;
      }
      if (check || L.vis == null) {
        this.ray.set(cam, d);
        this.ray.far = dist - 0.45;
        L.vis = this.ray.intersectObjects(solids(), false).length === 0;
      }
      if (!L.vis) continue;
      const f = Math.abs(d.dot(L.n));
      I = Math.max(I, w * L.base * (0.6 + 0.4 * f));
    }
    return I;
  }
}
