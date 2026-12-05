// The wall of all songs in the atrium (docs/SPACE.md): covers ride one fixed rail round the bowl, forty to a tier, the
// tier at eye height in full and its neighbours sinking and fading away. A cover's size never changes, only its
// opacity; the wheel moves the rail on a critically damped spring and settles on a whole tier. The covers come from the
// shared atlas (instanced, one mesh per atlas page); the tiers in view lay their full-resolution covers and labels over
// them from two pools that cross-fade as the rail moves.
import * as THREE from 'three';
import { CoverAtlas, CoverCache } from '../covers';
import { letterSpan, type SpaceSong } from '../data';
import { ts } from '../i18n';
import { smooth } from '../rigs/rig';
import type { SpaceBind } from '../bind';
import type { Palette } from './palette';

/** songs to a tier: four arcs of ten between the doorways */
export const PER = 40;
/** the rail's radius at eye height, metres (the bowl's face is at 14 m) */
const BOWL_R = 12.5;
/** the angle left clear at each doorway, radians */
const GAP = 0.74;
const ARC = Math.PI / 2 - GAP;
/** one tier above the next, metres */
const TIER_H = 1.42;
/** a cover's side, metres */
const COVER = 1.02;
/** labels drawn and kept at most (each is a canvas texture) */
const LABELS_KEPT = 320;

type Fading = THREE.MeshBasicMaterial;
type Shader = THREE.WebGLProgramParametersWithUniforms;
interface Pool {
  tier: number;
  arts: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[];
  labels: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[];
  sign: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
}
/** one atlas page's covers; userData: { kind: 'bowl', ids } (the songs, in instance order: what the pointer picks) */
type Bowl = THREE.InstancedMesh<THREE.BoxGeometry, THREE.Material[]>;

export interface SongWallDeps {
  world: THREE.Object3D;
  camera: THREE.Camera;
  bind: SpaceBind;
  C: Palette;
  atlas: CoverAtlas;
  /** the bowl's centre (the atrium's) and the eye height, metres */
  centre: { x: number; z: number };
  eye: number;
  /** what the ink pass leaves alone; what the pointer can pick */
  noLine: THREE.Object3D[];
  pickables: THREE.Object3D[];
  unpick: (objs: THREE.Object3D[]) => void;
  flat: (c: THREE.ColorRepresentation, o?: THREE.MeshBasicMaterialParameters) => THREE.MeshBasicMaterial;
  textTex: (w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) => THREE.Texture;
  reducedMotion: () => boolean;
}

// per-instance opacity for instanced, unlit materials (below a third it dithers out, so no sorting is needed)
function fading<M extends THREE.Material>(m: M): M {
  m.onBeforeCompile = (sh: Shader) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float iAlpha; varying float vA;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvA = iAlpha;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vA;')
      .replace(
        '#include <opaque_fragment>',
        'diffuseColor.rgb = mix(vec3(.86,.80,.71), diffuseColor.rgb, smoothstep(.35, 1., vA));\nif (vA < .35 && vA / .35 < fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(.06711056,.00583715))))) discard;\n#include <opaque_fragment>',
      );
  };
  m.customProgramCacheKey = () => 'fading';
  return m;
}
// the same, for covers drawn from an atlas: each instance carries its cell's offset
function fadingAtlas<M extends THREE.Material>(m: M): M {
  const base = fading(m),
    inner = base.onBeforeCompile;
  base.onBeforeCompile = (sh: Shader, r: THREE.WebGLRenderer) => {
    inner.call(base, sh, r);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 iCell;')
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = vMapUv / ${CoverAtlas.GRID.toFixed(1)} + iCell;\n#endif`,
      );
  };
  base.customProgramCacheKey = () => 'fadingAtlas';
  return base;
}
function withAlpha<G extends THREE.BufferGeometry>(geo: G, n: number): G {
  const g = geo.clone() as G;
  g.setAttribute('iAlpha', new THREE.InstancedBufferAttribute(new Float32Array(n).fill(1), 1));
  return g;
}
const railAlpha = (rel: number, y: number) => (1 - smooth(2.3, 3.3, Math.abs(rel))) * smooth(-0.15, 0.35, y);

export class SongWall {
  /** how many tiers the library fills */
  tiers = 1;
  /** where the rail is (in tiers, 0 at the bottom), and where it is going */
  at = 2;
  goal = 2;
  /** the song pointed at, and the one chosen (its card open), or -1 */
  hover = -1;
  chosen = -1;
  /** set when anything the layout reads has changed outside the wall */
  dirty = true;

  private songs: SpaceSong[] = [];
  private vel = 0;
  private wheelRest = 0;
  private lastKey = '';
  private bowl: Bowl[] = [];
  private ledges: THREE.InstancedMesh<THREE.BoxGeometry, Fading> | null = null;
  private readonly bowlGeo = new THREE.BoxGeometry(COVER, COVER, 0.04);
  // covers on the rail carry their own ink border (the ink pass cannot see opacity, so the rail stays out of it)
  private readonly sideMat: Fading;
  private readonly labelCache = new Map<number, THREE.Texture>();
  private readonly signCache = new Map<number, THREE.Texture>();
  private readonly hiCovers = new CoverCache(320, 120);
  private readonly pools: [Pool, Pool];
  private readonly lifts = new Map<number, number>();
  private readonly dummy = new THREE.Object3D();
  private readonly eyeAt: THREE.Vector3;
  private readonly tmp = new THREE.Vector3();
  private readonly lift = new THREE.Vector3();
  private readonly artZ = new THREE.Matrix4().makeTranslation(0, 0, 0.03);
  private warm = 0;

  constructor(private readonly d: SongWallDeps) {
    this.sideMat = fading(d.flat(d.C.ink));
    this.eyeAt = new THREE.Vector3(d.centre.x, d.eye, d.centre.z);
    // two sets of labels: the tier leaving and the tier arriving cross-fade, each riding with its own covers
    this.pools = [this.mkPool(), this.mkPool()];
    d.noLine.push(this.pools[0].sign, ...this.pools.flatMap((p) => p.labels), this.pools[1].sign);
  }

  private mkPool(): Pool {
    const plane = (w: number, h: number, order: number) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }),
      );
      m.renderOrder = order;
      this.d.world.add(m);
      return m;
    };
    return {
      tier: -1,
      arts: Array.from({ length: PER }, () => {
        const m = plane(COVER * 0.945, COVER * 0.945, 2);
        m.matrixAutoUpdate = false;
        m.visible = false;
        this.d.noLine.push(m);
        return m;
      }),
      labels: Array.from({ length: PER }, () => plane(1.2, 0.22, 3)),
      sign: plane(1.1, 0.6, 3),
    };
  }

  /** The wall built again, whole, for these songs: one instanced mesh per atlas of covers, one for the ledges. */
  build(songs: SpaceSong[]) {
    const { world, noLine, pickables, unpick, atlas, bind, flat, C } = this.d;
    this.songs = songs;
    for (const im of [...this.bowl, this.ledges]) {
      if (!im) continue;
      world.remove(im);
      unpick([im]);
      const k = noLine.indexOf(im);
      if (k >= 0) noLine.splice(k, 1);
      im.geometry.dispose();
      (Array.isArray(im.material) ? im.material : [im.material]).forEach((m) => m !== this.sideMat && m.dispose());
    }
    this.tiers = Math.max(1, Math.ceil(songs.length / PER));
    const at = songs.map((sg) => atlas.cell(bind.cover(sg.cover), sg.albumKey || sg.id)),
      byPage: number[][] = atlas.pages.map(() => []);
    at.forEach((c, i) => byPage[c.page].push(i));
    this.bowl = byPage.map((ids, pg) => {
      const geo = withAlpha(this.bowlGeo, ids.length),
        cells = new Float32Array(ids.length * 2);
      ids.forEach((i, j) => cells.set(CoverAtlas.uv(at[i].cell), j * 2));
      geo.setAttribute('iCell', new THREE.InstancedBufferAttribute(cells, 2));
      // (the cover on its face only: its edges and back are ink, never the picture stretched over them)
      const front = fadingAtlas(flat('#fff', { map: atlas.pages[pg].tex })),
        edge = this.sideMat;
      const im = new THREE.InstancedMesh(geo, [edge, edge, edge, edge, front, edge], ids.length);
      im.userData = { kind: 'bowl', ids };
      im.castShadow = false;
      im.frustumCulled = false;
      im.renderOrder = 1;
      world.add(im);
      pickables.push(im);
      noLine.push(im);
      return im;
    });
    const ledges = new THREE.InstancedMesh(
      withAlpha(new THREE.BoxGeometry(COVER + 0.1, 0.035, 0.08), songs.length),
      fading(flat(C.ink)),
      songs.length,
    );
    ledges.frustumCulled = false;
    ledges.renderOrder = 1;
    world.add(ledges);
    noLine.push(ledges);
    this.ledges = ledges;
    this.labelCache.forEach((t) => t.dispose());
    this.labelCache.clear();
    this.signCache.forEach((t) => t.dispose());
    this.signCache.clear();
    this.pools.forEach((p) => (p.tier = -1));
    this.hover = this.chosen = -1;
    this.dirty = true;
    this.goal = Math.min(this.goal, this.tiers - 1);
    this.at = Math.min(this.at, this.tiers - 1);
  }

  /** The wheel turned by `px` pixels: the rail follows a little past either end, and settles once the wheel rests. */
  wheel(px: number) {
    this.goal = Math.max(-0.35, Math.min(this.tiers - 0.65, this.goal + px / 110));
    this.wheelRest = performance.now();
  }
  /** a whole tier up (1) or down (-1) */
  page(dir: number) {
    this.goal = Math.max(0, Math.min(this.tiers - 1, Math.round(this.goal) + dir));
  }
  /** The song chosen: the rail goes to its tier; `out` is where its cover will stand. */
  choose(i: number, out: THREE.Vector3) {
    this.chosen = i;
    this.goal = Math.floor(i / PER);
    this.pose(i, this.goal, out);
  }
  /** the rail put straight at `v` (tests) */
  set(v: number) {
    this.at = this.goal = v;
    this.vel = 0;
    this.wheelRest = 0;
  }

  /** One frame: the rail moves, the covers pointed at lift, and the wall is laid out again if anything moved.
   *  `refresh`: lay it out anyway (covers arriving while it is in view). */
  tick(dt: number, now: number, refresh: boolean) {
    this.step(dt, now);
    const key = this.hover + ':' + this.chosen;
    if (this.liftTick(dt) || refresh) this.dirty = true;
    if (Math.abs(this.goal - this.at) > 0.001 || Math.abs(this.vel) > 0.001 || key !== this.lastKey || this.dirty) {
      this.lastKey = key;
      this.dirty = false;
      this.layout();
    }
  }

  private songLabel(i: number) {
    let t = this.labelCache.get(i);
    if (!t) {
      if (this.labelCache.size > LABELS_KEPT) {
        const [k, old] = this.labelCache.entries().next().value!;
        old.dispose();
        this.labelCache.delete(k);
      }
      const s = this.songs[i],
        C = this.d.C;
      t = this.d.textTex(480, 88, (g, w) => {
        g.fillStyle = C.text;
        g.font = '500 34px "Noto Serif TC", serif';
        g.textAlign = 'center';
        g.fillText(s.title, w / 2, 38);
        g.fillStyle = C.sub;
        g.font = 'italic 400 24px "Source Serif 4", serif';
        g.fillText(s.artist, w / 2, 74);
      });
      this.labelCache.set(i, t);
    }
    return t;
  }
  // a tier's plaque, beside its first cover: its number and the letters of the index it covers (A – C, #)
  private tierLabel(t: number) {
    let tex = this.signCache.get(t);
    if (!tex) {
      const C = this.d.C;
      tex = this.d.textTex(400, 220, (g, w) => {
        g.textAlign = 'center';
        g.fillStyle = C.sub;
        g.font = '500 40px "Noto Sans TC", sans-serif';
        g.fillText(ts('tier', { n: t + 1 }), w / 2, 62);
        g.fillStyle = '#C4603F';
        g.font = '600 96px "Noto Sans TC", sans-serif';
        g.fillText(letterSpan(this.songs.slice(t * PER, (t + 1) * PER)), w / 2, 168);
      });
      this.signCache.set(t, tex);
    }
    return tex;
  }
  private fillPool(p: Pool, t: number) {
    if (p.tier === t) return;
    p.tier = t;
    const shown = t >= 0 && t < this.tiers;
    p.labels.forEach((m, k) => {
      const i = t * PER + k;
      m.visible = !!this.songs[i] && shown;
      if (m.visible) {
        m.material.map = this.songLabel(i);
        m.material.needsUpdate = true;
      }
    });
    // the tiers in view also show their covers at full resolution over the wall's small ones (each as soon as it is in)
    p.arts.forEach((m, k) => {
      const sg = this.songs[t * PER + k];
      const tex = sg && shown ? this.hiCovers.get(this.d.bind.cover(sg.cover), sg.albumKey || sg.id) : null;
      m.userData.tex = tex;
      if (m.material.map !== tex) {
        m.material.map = tex;
        m.material.needsUpdate = true;
      }
      m.visible = false;
    });
    p.sign.visible = shown;
    if (shown) {
      p.sign.material.map = this.tierLabel(t);
      p.sign.material.needsUpdate = true;
    }
  }
  private static angle(i: number) {
    const t = Math.floor(i / PER),
      k = i % PER,
      arc = Math.floor(k / 10),
      j = k % 10;
    return (arc * Math.PI) / 2 + GAP / 2 + ((j + 0.5) / 10) * ARC + (t % 2 ? 0.02 : -0.02);
  }
  // one continuous rail: height, radius and tilt are all smooth functions of rel, so nothing ever jumps
  private pose(i: number, s: number, out: THREE.Vector3) {
    const t = Math.floor(i / PER),
      rel = t - s,
      a = SongWall.angle(i),
      ar = Math.abs(rel),
      rho = BOWL_R - (0.7 * ar * ar) / (1 + 0.5 * ar),
      y = this.d.eye + rel * TIER_H,
      c = this.d.centre;
    out.set(c.x - Math.sin(a) * rho, y, c.z - Math.cos(a) * rho);
    return rel;
  }
  // a cover's place on the rail, lifted toward you when it is pointed at or chosen (eased in and out, never a jump; it
  // grows as it comes, so its outline on screen only ever widens and the pointer at its edge never slips off it and back)
  private liftTick(dt: number) {
    let moving = false;
    for (const i of [this.hover, this.chosen]) if (i >= 0 && !this.lifts.has(i)) this.lifts.set(i, 0);
    this.lifts.forEach((p, i) => {
      const want = i === this.hover || i === this.chosen,
        q = want ? Math.min(1, p + dt / 0.22) : Math.max(0, p - dt / 0.3);
      if (q !== p) moving = true;
      if (!want && q <= 0) this.lifts.delete(i);
      else this.lifts.set(i, q);
    });
    return moving;
  }
  /** the cover's matrix into `dummy`; its opacity returned */
  private coverAt(i: number) {
    const { dummy, tmp } = this;
    const rel = this.pose(i, this.at, tmp),
      a = railAlpha(rel, tmp.y),
      l = smooth(0, 1, this.lifts.get(i) || 0);
    dummy.position.copy(tmp);
    dummy.lookAt(this.eyeAt);
    if (l) dummy.position.addScaledVector(this.lift.subVectors(this.d.camera.position, tmp).normalize(), 0.24 * l);
    dummy.scale.setScalar(a > 0.003 ? 1 + 0.08 * l : 0);
    dummy.updateMatrix();
    return a;
  }
  /** Every cover, ledge, label and plaque put where the rail has them now. */
  layout() {
    const { dummy, tmp, eyeAt, pools, songs, ledges } = this;
    if (!ledges) return;
    const c = this.d.centre;
    let n = 0;
    const la = ledges.geometry.attributes.iAlpha as THREE.BufferAttribute;
    this.bowl.forEach((im) => {
      const al = im.geometry.attributes.iAlpha as THREE.BufferAttribute;
      (im.userData.ids as number[]).forEach((i, j) => {
        const a = this.coverAt(i);
        im.setMatrixAt(j, dummy.matrix);
        al.setX(j, a);
        dummy.position.copy(tmp);
        dummy.position.y -= COVER / 2 + 0.05;
        dummy.lookAt(eyeAt.x, dummy.position.y, eyeAt.z);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        ledges.setMatrixAt(n, dummy.matrix);
        la.setX(n++, a);
      });
      im.instanceMatrix.needsUpdate = true;
      al.needsUpdate = true;
    });
    ledges.instanceMatrix.needsUpdate = true;
    la.needsUpdate = true;
    const lo = Math.max(0, Math.min(this.tiers - 1, Math.floor(this.at))),
      hi = Math.min(this.tiers - 1, lo + 1);
    // keep each pool on its tier: the pool already showing lo or hi keeps it
    if (pools[1].tier === lo || pools[0].tier === hi) {
      this.fillPool(pools[1], lo);
      this.fillPool(pools[0], hi);
    } else {
      this.fillPool(pools[0], lo);
      this.fillPool(pools[1], hi);
    }
    pools.forEach((p) => {
      if (p.tier < 0) return;
      const fade = Math.max(0, 1 - Math.abs(p.tier - this.at) * 1.6);
      p.arts.forEach((m, k) => {
        const i = p.tier * PER + k,
          tx = m.userData.tex as THREE.Texture | null;
        if (!songs[i] || !tx) {
          m.visible = false;
          return;
        }
        const a = this.coverAt(i);
        m.matrix.copy(dummy.matrix).multiply(this.artZ);
        m.matrixWorldNeedsUpdate = true;
        m.material.opacity = Math.min(1, a * 1.4);
        m.visible = !!tx.userData.loaded && a > 0.02;
      });
      p.labels.forEach((m, k) => {
        const i = p.tier * PER + k;
        if (!songs[i]) return;
        const rel = this.pose(i, this.at, tmp);
        m.position.copy(tmp);
        m.position.y -= 0.72;
        m.lookAt(c.x, m.position.y, c.z);
        m.material.opacity = fade * railAlpha(rel, tmp.y + 0.72);
      });
      const d = p.tier - this.at,
        ad = Math.abs(d),
        a = GAP / 2 - 0.1,
        rho = BOWL_R - (0.7 * ad * ad) / (1 + 0.5 * ad);
      p.sign.position.set(c.x - Math.sin(a) * rho, this.d.eye + d * TIER_H, c.z - Math.cos(a) * rho);
      p.sign.lookAt(eyeAt.x, p.sign.position.y, eyeAt.z);
      p.sign.material.opacity = fade;
    });
  }
  // the rail: `at` follows `goal` on a critically damped spring; the goal snaps to a whole tier once the wheel rests
  private step(dt: number, now: number) {
    if (this.wheelRest && now - this.wheelRest > 180) {
      this.goal = Math.max(0, Math.min(this.tiers - 1, Math.round(this.goal)));
      this.wheelRest = 0;
    }
    if (this.d.reducedMotion()) {
      this.at += (this.goal - this.at) * Math.min(1, dt * 14);
      this.vel = 0;
      return;
    }
    const w = 15,
      h = dt / 4;
    for (let k = 0; k < 4; k++) {
      this.vel += (-w * w * (this.at - this.goal) - 2 * w * this.vel) * h;
      this.at += this.vel * h;
    }
    // draw the neighbouring tiers' labels ahead of time, a few per frame
    for (let q = 0, t0 = Math.round(this.goal); q < 4; q++) {
      const t = t0 + [-1, 1, -2, 2][this.warm % 4],
        i = t * PER + (Math.floor(this.warm / 4) % PER);
      this.warm++;
      if (t >= 0 && t < this.tiers && this.songs[i]) this.songLabel(i);
    }
  }

  dispose() {
    this.hiCovers.dispose();
    this.labelCache.forEach((t) => t.dispose());
    this.signCache.forEach((t) => t.dispose());
  }
}
