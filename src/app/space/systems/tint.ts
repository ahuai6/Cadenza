// The scene's colour: the whole atmosphere takes the cover's colour — walls, floor, vaults, the shade, the air and its
// haze, the beams, the patches of sun they leave and the motes — kept light (a pale, airy version of the colour), so the
// building changes its mood with every song and stays readable. The furniture's accents keep their own colours. About
// two seconds to move to a new song's colour; with no song (or no colour) it returns to the house tones.
import * as THREE from 'three';
import type { BakedMaterial } from '../scene/materials';
import type { Palette } from '../scene/palette';

type Tinted = { color: THREE.Color };
type Value = { value: THREE.Color };
type Pool = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

/** What the colour reaches, handed over by the scene that owns it. */
export interface TintTargets {
  C: Palette;
  night: boolean;
  /** the walls first — the plain one (0), the floor (1), the furniture's paper tones (2–4) — then each room's own (5–) */
  surfaces: () => Tinted[];
  baked: BakedMaterial[];
  washTop: Value;
  ambient: Tinted;
  haze: Value;
  background: THREE.Color;
  beam: Value;
  /** the motes' colour, once they are made */
  motes: () => Value | null;
  /** the patches of sun on the floor (each keeps its own colour in userData.col) */
  sunPools: Pool[];
  /** the lyrics in the air: their outline and fill */
  air: { edge: Value; top: Value; pale: Value; bottom: Value };
  /** the beat rings on the floor */
  rings: { col: Value; hot: Value };
}

interface Base {
  surf: [Tinted, THREE.Color][];
  baked: [BakedMaterial, THREE.Color, THREE.Color, boolean][];
  wash: THREE.Color;
  amb: THREE.Color;
  haze: THREE.Color;
  bg: THREE.Color;
  beam: THREE.Color;
  mote: THREE.Color | null;
}

export class SceneTint {
  /** the colour now, and how much of it (0 the house tones, 1 the song's) */
  readonly now = new THREE.Color();
  amount = 0;
  private goal = new THREE.Color();
  private goalAmount = 0;
  private base: Base | null = null;
  private sig = '';
  private hsl = { h: 0, s: 0, l: 0 };
  private a = new THREE.Color();
  private b = new THREE.Color();
  constructor(private t: TintTargets) {}

  /** A tone of the colour at a lightness and a share of its saturation (so a vivid cover still gives a calm room). */
  private tone(out: THREE.Color, l: number, sMul: number, sMin = 0.18, sMax = 0.62) {
    this.now.getHSL(this.hsl);
    // (at midnight every tone is taken far darker: the song colours the night, it never lights the room up)
    return out.setHSL(
      this.hsl.h,
      Math.min(sMax, Math.max(sMin, this.hsl.s * sMul)) * Math.min(1, this.hsl.s * 4),
      this.t.night ? l * 0.3 : l,
    );
  }
  /** what everything was before any colour (taken at the first frame: the scene is built by then) */
  private taken(): Base {
    const t = this.t,
      motes = t.motes();
    return {
      surf: t.surfaces().map((m) => [m, m.color.clone()]),
      baked: t.baked.map((m) => [m, m.color.clone(), m.userData.top.value.clone(), !m.userData.sky]),
      wash: t.washTop.value.clone(),
      amb: t.ambient.color.clone(),
      haze: t.haze.value.clone(),
      bg: t.background.clone(),
      beam: t.beam.value.clone(),
      mote: motes ? motes.value.clone() : null,
    };
  }
  /** A frame: `rgb` the song's colour (null: none), `strength` the settings' colour knob (0–1). */
  tick(dt: number, rgb: readonly [number, number, number] | null, strength: number) {
    const t = this.t,
      B = (this.base ||= this.taken()),
      a = this.a,
      b = this.b;
    if (rgb) {
      this.goal.setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);
      this.goalAmount = 1;
    } else this.goalAmount = 0;
    const k = Math.max(0, Math.min(1, dt / 0.7));
    this.now.lerp(this.goal, k);
    this.amount += (this.goalAmount - this.amount) * k;
    const motes = t.motes();
    if (!B.mote && motes) {
      B.mote = motes.value.clone();
      this.sig = '';
    }
    const sig = this.now.getHexString() + this.amount.toFixed(3) + strength;
    if (sig === this.sig) return;
    this.sig = sig;
    const A = this.amount * Math.max(0, Math.min(1, strength));
    // surfaces: a pale tone of the colour, strongly (the walls carry the room's mood)
    B.surf.forEach(([m, base], i) => {
      const wall = i === 0 || i >= 5;
      this.tone(a, wall ? 0.74 : i === 1 ? 0.66 : 0.8, i === 1 ? 0.55 : 0.7);
      // (a room's own colour keeps more of itself)
      m.color.copy(base).lerp(a, A * (i === 0 ? 0.62 : i >= 5 ? 0.42 : 0.5));
    });
    B.baked.forEach(([m, lo, top, tintTop]) => {
      this.tone(a, 0.7, 0.6);
      m.color.copy(lo).lerp(a, A * 0.55);
      if (tintTop) {
        this.tone(b, 0.86, 0.55);
        m.userData.top.value.copy(top).lerp(b, A * 0.55);
      }
    });
    this.tone(a, 0.9, 0.6);
    t.washTop.value.copy(B.wash).lerp(a, A * 0.6);
    // the shade and the air
    this.tone(a, 0.5, 0.7);
    t.ambient.color.copy(B.amb).lerp(a.multiplyScalar(1.3), A * 0.45);
    this.tone(a, 0.8, 0.6);
    t.haze.value.copy(B.haze).lerp(a, A * 0.65);
    t.background.copy(B.bg).lerp(a, A * 0.65);
    // the light itself: beams, the patches of sun, the dust in the air
    this.tone(a, 0.8, 1.1, 0.3, 0.85);
    t.beam.value.copy(B.beam).lerp(a, A * 0.85);
    t.sunPools.forEach((m) => m.material.color.copy(m.userData.col).lerp(a, A * 0.4));
    if (B.mote && motes) motes.value.copy(B.mote).lerp(a, A * 0.85);
    // the accents: the lyrics' outline and the beat rings take a deep tone of the colour (clay with none)
    const { air, rings, C } = t;
    this.tone(a, 0.5, 1.2, 0.38, 0.8);
    air.edge.value.set(C.clay).lerp(a, A);
    this.tone(b, 0.44, 0.9, 0.3, 0.7);
    air.top.value.set('#6E5A49').lerp(b, A);
    // (a character still to be sung: the pale paper, leaning a little to the fill's own top so the two belong together)
    air.pale.value.set(C.ivory).lerp(air.top.value, 0.22);
    this.tone(b, 0.12, 0.7, 0.2, 0.5);
    air.bottom.value.set(C.ink).lerp(b, A * 0.8);
    rings.col.value.set(C.clay).lerp(a, A);
    this.tone(b, 0.78, 1, 0.3, 0.85);
    rings.hot.value.set(C.apricot).lerp(b, A * 0.8);
  }
}
