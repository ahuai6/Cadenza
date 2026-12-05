// The space's furniture and its living things (docs/SPACE.md): sofas and single chairs (each a seat to sit in), the
// ring sofa, tables, slender vases with branches in them (that sway, very slightly, by themselves), round and square
// rugs, and ornaments for their own sake. Rounded geometry, the same flat colours and ink as the walls.
import * as THREE from 'three';
import { rnd } from './hash';
import { archPts, rbox, cyl, extrude } from './geometry';
import type { MaterialKit } from './materials';
import type { BuildKit } from './build';
import type { CanvasKit } from './canvases';
import type { Palette } from './palette';

const V2 = THREE.Vector2,
  V3 = THREE.Vector3;
/** A place to sit: where the eye goes and which way it faces; a ring sofa is sat on anywhere round it. */
export interface Seat {
  g: THREE.Group;
  seat: THREE.Vector3;
  yaw: number;
  ring?: { x: number; z: number; r: number };
}

export function furnitureKit(
  world: THREE.Group,
  C: Palette,
  { MAT, toon, decal }: Pick<MaterialKit, 'MAT' | 'toon' | 'decal'>,
  { mesh, soft }: Pick<BuildKit, 'mesh' | 'soft'>,
  { BLOB }: Pick<CanvasKit, 'BLOB'>,
) {
  /* ---------- branches: ink stems, flat leaves and berries (now in vases, and two hanging in the sanctuary) ---------- */
  const leafShape = (() => {
    const s = new THREE.Shape();
    s.moveTo(0, 0);
    s.quadraticCurveTo(0.2, 0.15, 0.42, 0);
    s.quadraticCurveTo(0.2, -0.15, 0, 0);
    return s;
  })();
  const leafGeo = new THREE.ShapeGeometry(leafShape, 8),
    berryGeo = new THREE.CircleGeometry(0.07, 16);
  const leafMats = [
    toon(C.olive, { side: THREE.DoubleSide }),
    toon(C.kraft, { side: THREE.DoubleSide }),
    toon(C.clay, { side: THREE.DoubleSide }),
    toon('#AEB98E', { side: THREE.DoubleSide }),
  ];
  const branches: { g: THREE.Group; seed: number }[] = [];
  function branch(seed: number, len: number, density = 2.2) {
    const g = new THREE.Group(),
      pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      // (the wave starts from nothing at the stem's foot: a foot off the axis came out through a vase's neck)
      pts.push(new V3(-len / 2 + t * len, ((Math.sin(t * 3.2 + seed) - Math.sin(seed)) * 0.25 * len) / 4, 0));
    }
    const stem = new THREE.CatmullRomCurve3(pts);
    mesh(new THREE.TubeGeometry(stem, 48, 0.026, 6), MAT.ink, g);
    const n = Math.round(len * density);
    for (let k = 0; k < n; k++) {
      const t = 0.1 + (0.88 * k) / n,
        p = stem.getPointAt(t),
        up = k % 2 ? 1 : -1,
        ang = up * (0.5 + rnd(seed * 9 + k) * 0.7);
      if (rnd(seed + k * 3.3) < 0.25) {
        const tip = p.clone().add(new V3(Math.cos(ang) * 0.4, Math.sin(ang) * 0.4, 0));
        mesh(new THREE.TubeGeometry(new THREE.LineCurve3(p.clone(), tip), 2, 0.015, 5), MAT.ink, g);
        for (let b = 0; b < 3; b++) {
          const be = mesh(berryGeo, MAT.clay, g);
          be.position.copy(tip).add(new V3((b - 1) * 0.1, (b % 2) * 0.1, 0.01));
        }
      } else {
        const lf = mesh(leafGeo, leafMats[Math.floor(rnd(seed * 4 + k) * leafMats.length)], g);
        lf.position.copy(p);
        lf.rotation.z = ang;
        lf.scale.setScalar(0.75 + rnd(seed + k) * 0.6);
      }
    }
    // (twigs and leaves are not somewhere to land)
    g.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.userData.thin = true;
    });
    branches.push({ g, seed });
    return g;
  }

  /* ---------- furniture and ornaments: rounded geometry, the same flat colour and ink ---------- */
  const sofas: Seat[] = [];
  // two layers: a wide soft shade and a tighter contact
  const blob = (x: number, z: number, w: number, d: number) => {
    soft(world, BLOB, w, d, x, 0.012, z, -Math.PI / 2, 0, 0.3, false);
    soft(world, BLOB, w * 0.55, d * 0.55, x, 0.012, z, -Math.PI / 2, 0, 0.35, false);
  };
  const furniture: THREE.Group[] = [];
  const put = (g: THREE.Group, x: number, z: number, ry = 0) => {
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    world.add(g);
    furniture.push(g);
    return g;
  };
  // a sofa faces +z in its own frame; `look` is the yaw a seated visitor should face
  function sofa(len: number, mat: THREE.Material, x: number, z: number, ry: number) {
    const g = new THREE.Group();
    mesh(rbox(len, 0.44, 0.95, 0.14), mat, g).position.set(0, 0.22, 0);
    mesh(rbox(len, 0.5, 0.26, 0.12), mat, g).position.set(0, 0.62, -0.36);
    for (const s of [-1, 1]) mesh(rbox(0.24, 0.58, 0.95, 0.1), mat, g).position.set(s * (len / 2 - 0.12), 0.3, 0);
    for (let k = 0; k < Math.round(len / 0.8); k++) {
      const c = mesh(rbox(len / Math.round(len / 0.8) - 0.06, 0.12, 0.7, 0.05), MAT.ivory, g);
      c.position.set(-len / 2 + ((k + 0.5) * len) / Math.round(len / 0.8), 0.5, 0.08);
    }
    put(g, x, z, ry);
    blob(x, z, len + 1, 1.8);
    g.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.userData = { kind: 'sofa', i: sofas.length };
    });
    sofas.push({
      g,
      seat: new V3(x, 1.15, z).add(new V3(Math.sin(ry), 0, Math.cos(ry)).multiplyScalar(0.1)),
      yaw: ry + Math.PI,
    });
    return g;
  }
  // a single chair (docs/SPACE.md, 單人沙發): a low rounded shell — seat and arms in one — a loose seat cushion on it,
  // a soft capsule leaning against its back. Faces +z in its own frame.
  function armchair(mat: THREE.Material, x: number, z: number, ry: number) {
    const g = new THREE.Group();
    // (the shell: a base, and arms and back rising from it, all with soft round edges)
    mesh(rbox(1.08, 0.36, 0.96, 0.16), mat, g).position.y = 0.18;
    for (const s of [-1, 1]) mesh(rbox(0.2, 0.6, 0.96, 0.1), mat, g).position.set(s * 0.44, 0.3, 0);
    mesh(rbox(1.08, 0.72, 0.2, 0.1), mat, g).position.set(0, 0.36, -0.38);
    // (the seat cushion: loose, a little dished)
    const seat = mesh(rbox(0.68, 0.14, 0.74, 0.07), MAT.ivory, g);
    seat.position.set(0, 0.43, 0.06);
    seat.scale.set(1, 0.9, 1);
    // (the back cushion: a capsule lying across, leaning back)
    const back = mesh(new THREE.CapsuleGeometry(0.15, 0.5, 8, 16), MAT.ivory, g);
    back.rotation.set(-0.35, 0, Math.PI / 2);
    back.position.set(0, 0.68, -0.22);
    put(g, x, z, ry);
    blob(x, z, 1.6, 1.5);
    g.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.userData = { kind: 'sofa', i: sofas.length };
    });
    sofas.push({ g, seat: new V3(x, 1.05, z), yaw: ry + Math.PI });
    return g;
  }
  function ringSofa(x: number, z: number, r: number) {
    const g = new THREE.Group();
    const t = mesh(new THREE.TorusGeometry(r, 0.5, 16, 72), MAT.olive, g);
    t.rotation.x = Math.PI / 2;
    t.scale.set(1, 1, 0.55);
    t.position.y = 0.3;
    const c = mesh(new THREE.TorusGeometry(r, 0.34, 12, 72), MAT.ivory, g);
    c.rotation.x = Math.PI / 2;
    c.scale.set(1, 1, 0.4);
    c.position.y = 0.52;
    put(g, x, z);
    g.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.userData = { kind: 'sofa', i: sofas.length, ring: true };
    });
    sofas.push({ g, ring: { x, z, r }, seat: new V3(x, 1.15, z + r), yaw: 0 });
    return g;
  }
  function table(x: number, z: number) {
    const g = new THREE.Group();
    mesh(cyl(0.42, 0.42, 0.05), MAT.ivory, g).position.y = 0.58;
    mesh(cyl(0.025, 0.025, 0.56, 8), MAT.ink, g).position.y = 0.29;
    mesh(cyl(0.2, 0.22, 0.03), MAT.ink, g).position.y = 0.015;
    put(g, x, z);
    blob(x, z, 1.2, 1.2);
    return g;
  }
  // three slender vases (docs/SPACE.md, 枝葉花瓶): a tall one, a bottle, a low round one
  const VASES: [number, number][][] = [
    [
      [0, 0],
      [0.13, 0.02],
      [0.17, 0.22],
      [0.15, 0.62],
      [0.07, 0.92],
      [0.065, 1.08],
      [0.085, 1.14],
    ],
    [
      [0, 0],
      [0.15, 0.02],
      [0.25, 0.18],
      [0.25, 0.38],
      [0.1, 0.58],
      [0.065, 0.84],
      [0.085, 0.9],
    ],
    [
      [0, 0],
      [0.22, 0.02],
      [0.4, 0.16],
      [0.46, 0.3],
      [0.44, 0.34],
    ],
  ];
  // (the branches move, very slightly, by themselves: never with the beat, never enough to catch the eye)
  const swaying: { o: THREE.Group; x0: number; ph: number }[] = [];
  function vase(kind: number, mat: THREE.Material, x: number, z: number, y = 0, stems = 3, s = 1) {
    const g = new THREE.Group(),
      prof = VASES[kind];
    // (its own copy of the material, seen from inside too)
    const own = mat.clone();
    own.side = THREE.DoubleSide;
    mesh(
      new THREE.LatheGeometry(
        prof.map(([a, b]) => new V2(a * s, b * s)),
        40,
      ),
      own,
      g,
    );
    const lip = prof[prof.length - 1],
      top = lip[1] * s,
      // (an open bowl — wider at its mouth than at its waist — is filled with earth, the stems standing in it; a narrow
      // neck hides its stems' feet)
      open = lip[0] > 0.3;
    let foot = top - 0.12 * s;
    if (open) {
      const h = top * 0.72,
        r = prof.reduce((m, [a, b], i) => (i && b <= h / s ? a : m), prof[0][0]) * s;
      const soil = mesh(new THREE.CylinderGeometry(r * 0.97, r * 0.9, 0.04, 40), MAT.soil, g);
      soil.position.y = h;
      foot = h - 0.02;
    }
    for (let k = 0; k < stems; k++) {
      const len = 1.4 + rnd(x + k) * 1.1,
        b = branch(x * 3 + z + k * 7, len, 2.6),
        hold = new THREE.Group();
      b.position.x = len / 2;
      hold.add(b); // the stem starts inside the neck
      hold.rotation.set(0, k * 1.9, Math.PI / 2 - (k - (stems - 1) / 2) * 0.22);
      hold.position.y = foot;
      hold.scale.setScalar(0.9);
      g.add(hold);
      swaying.push({ o: hold, x0: hold.rotation.x, ph: rnd(x * 7 + z * 3 + k) * 6.28 });
    }
    g.position.y = y;
    put(g, x, z);
    if (!y) blob(x, z, 0.9 * s + 0.3, 0.9 * s + 0.3);
    g.position.y = y;
    return g;
  }
  // (a rug's layers each a little above the one under it, as well as biased toward the eye: by the bias alone, layers in
  // one plane fought along the edges of a circle's fan of triangles at some distances and angles — wedges of the ring
  // under it showing through; seen 4.0.0 phase 7. RUG_LIFT is in metres, far below what the eye can tell)
  const RUG_LIFT = 0.002;
  function rugRound(x: number, z: number, rings: [number, THREE.Material][]) {
    const g = new THREE.Group();
    rings.forEach(([r, m], k) => {
      const d = mesh(new THREE.CircleGeometry(r, 64), decal(m, k + 1), g, false);
      d.rotation.x = -Math.PI / 2;
      d.position.y = 0.003 + k * RUG_LIFT;
    });
    put(g, x, z);
    return g;
  }
  function rugRect(x: number, z: number, w: number, d: number, base: THREE.Material, edge: THREE.Material, ry = 0) {
    const g = new THREE.Group();
    const rr = (W: number, D: number) => {
      const s = new THREE.Shape(),
        r = Math.min(0.5, W / 4, D / 4);
      s.moveTo(-W / 2 + r, -D / 2);
      s.lineTo(W / 2 - r, -D / 2);
      s.quadraticCurveTo(W / 2, -D / 2, W / 2, -D / 2 + r);
      s.lineTo(W / 2, D / 2 - r);
      s.quadraticCurveTo(W / 2, D / 2, W / 2 - r, D / 2);
      s.lineTo(-W / 2 + r, D / 2);
      s.quadraticCurveTo(-W / 2, D / 2, -W / 2, D / 2 - r);
      s.lineTo(-W / 2, -D / 2 + r);
      s.quadraticCurveTo(-W / 2, -D / 2, -W / 2 + r, -D / 2);
      return new THREE.ShapeGeometry(s, 6);
    };
    const a = mesh(rr(w, d), decal(edge, 1), g, false);
    a.rotation.x = -Math.PI / 2;
    a.position.y = 0.003;
    const b = mesh(rr(w - 0.5, d - 0.5), decal(base, 2), g, false);
    b.rotation.x = -Math.PI / 2;
    b.position.y = 0.003 + RUG_LIFT;
    put(g, x, z, ry);
    return g;
  }
  // ornaments for their own sake
  type M = THREE.Material;
  const ORN = {
    sphereCube: (m1: M, m2: M) => {
      const g = new THREE.Group();
      mesh(rbox(0.8, 0.8, 0.8, 0.04), m1, g).position.y = 0.4;
      mesh(new THREE.SphereGeometry(0.42, 32, 16), m2, g).position.y = 1.22;
      return g;
    },
    halfArch: (m1: M) => {
      const g = new THREE.Group();
      const a = mesh(extrude(new THREE.Shape(archPts(1.3, 2.1)), 0.24), m1, g);
      a.position.z = -0.12;
      return g;
    },
    discs: (m1: M, m2: M) => {
      const g = new THREE.Group();
      (
        [
          [0.6, m1],
          [0.45, m2],
          [0.3, m1],
        ] as [number, M][]
      ).forEach(([r, m], k) => (mesh(cyl(r, r, 0.22), m, g).position.y = 0.11 + k * 0.24));
      return g;
    },
    cone: (m1: M) => {
      const g = new THREE.Group();
      mesh(cyl(0, 0.55, 1.6), m1, g).position.y = 0.8;
      return g;
    },
    ring: (m1: M) => {
      const g = new THREE.Group();
      mesh(new THREE.TorusGeometry(0.62, 0.12, 16, 48), m1, g).position.y = 0.8;
      mesh(rbox(0.5, 0.18, 0.3, 0.04), MAT.ink, g).position.y = 0.09;
      return g;
    },
    quarter: (m1: M) => {
      const g = new THREE.Group();
      const q = mesh(new THREE.CylinderGeometry(1, 1, 0.3, 32, 1, false, 0, Math.PI / 2), m1, g);
      q.rotation.x = Math.PI / 2;
      q.position.set(-0.5, 0, 0);
      return g;
    },
  };
  const ornament = (kind: keyof typeof ORN, x: number, z: number, ry: number, m1: M, m2: M = m1) => {
    const g = ORN[kind](m1, m2);
    put(g, x, z, ry);
    blob(x, z, 1.6, 1.6);
    return g;
  };

  return {
    leafGeo,
    leafMats,
    branches,
    branch,
    sofas,
    blob,
    furniture,
    put,
    sofa,
    armchair,
    ringSofa,
    table,
    VASES,
    swaying,
    vase,
    rugRound,
    rugRect,
    ornament,
  };
}
