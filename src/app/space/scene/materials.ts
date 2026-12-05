// The space's materials: two-tone toon shading on flat colour, walls that lighten toward the vault, hand-baked
// gradients, and one rule for what lies on something else (a depth bias). Programs are shared wherever only a value
// differs: every choice that once went into a shader's text is a uniform (4.0.0 phase 7, when each built a program of
// its own and the first entry waited on all of them).
import * as THREE from 'three';
import type { RoomId } from '../plan';
import type { Palette } from './palette';

type ToonOpts = THREE.MeshToonMaterialParameters;
type FlatOpts = THREE.MeshBasicMaterialParameters;
/** A shader as three.js hands it to onBeforeCompile. */
type Shader = THREE.WebGLProgramParametersWithUniforms;
/** A baked surface: its own top colour (the scene's tint moves it), and whether it is part of the sky. */
export type BakedMaterial = THREE.MeshBasicMaterial & {
  userData: { top: { value: THREE.Color }; sky?: boolean; bias?: number };
};

/** how many sconces light the walls at most (the wash shader's loop) */
export const SC_MAX = 64;

export function materialKit(C: Palette, night: boolean) {
  // two-tone ramp (shade | a narrow middle | light)
  const ramp = new THREE.DataTexture(
    new Uint8Array([
      0, 0, 0, 255, 0, 0, 0, 255, 40, 40, 40, 255, 150, 150, 150, 255, 235, 235, 235, 255, 255, 255, 255, 255,
    ]),
    6,
    1,
  );
  ramp.minFilter = ramp.magFilter = THREE.LinearFilter;
  ramp.needsUpdate = true;
  const toon = (c: THREE.ColorRepresentation, o: ToonOpts = {}) =>
    new THREE.MeshToonMaterial({ color: c, gradientMap: ramp, ...o });
  const flat = (c: THREE.ColorRepresentation, o: FlatOpts = {}) => new THREE.MeshBasicMaterial({ color: c, ...o });
  // walls brighten from wheat at the floor to ivory under the vault: light comes from above
  // (the colour the walls lighten toward under the vault, tinted by the cover)
  const WASH_TOP = { value: new THREE.Color(C.ivory) };
  // the sconces' light on the walls, worked out on the walls themselves: each sconce a point a little above its dish, its
  // glow an upright oval round it, fading to nothing (no square of texture laid on the wall, no sprite turning with the
  // view — both showed their edges). xyz: where, w: how bright now (the scene's sconceTick)
  const SC = { value: Array.from({ length: SC_MAX }, () => new THREE.Vector4(0, -100, 0, 0)) },
    SC_N = { value: 0 },
    SC_COL = { value: night ? new THREE.Color(0.62, 0.5, 0.36) : new THREE.Color(0.5, 0.38, 0.24) };
  // (where the wash starts and ends and how far it goes, as uniforms: one program for every washed wall)
  const skyWash = <M extends THREE.Material>(m: M, y0 = 1, y1 = 18, k = 0.55) => {
    const wash = { value: new THREE.Vector3(y0, y1, k) };
    m.onBeforeCompile = (sh: Shader) => {
      sh.uniforms.uWash = wash;
      sh.uniforms.uSc = SC;
      sh.uniforms.uScN = SC_N;
      sh.uniforms.uScCol = SC_COL;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying float vWY; varying vec3 vWP;')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.)).xyz; vWY = vWP.y;',
        );
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\nvarying float vWY; varying vec3 vWP; uniform vec4 uSc[${SC_MAX}]; uniform int uScN; uniform vec3 uScCol;`,
        )
        .replace(
          '#include <dithering_fragment>',
          `float scG = 0.;
          for (int i = 0; i < ${SC_MAX}; i++) { if (i >= uScN) break; vec4 q = uSc[i]; vec3 d = vWP - q.xyz;
            float h2 = d.x*d.x + d.z*d.z; if (h2 > 9.) continue;
            // (an upright oval, wider above the dish than below it: the light is thrown up the wall)
            float dy = d.y > 0. ? d.y / 1.15 : d.y / .45;
            scG += q.w * exp(-(h2 / .55 + dy*dy) * 1.6); }
          gl_FragColor.rgb += uScCol * scG;
          #include <dithering_fragment>`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, uWashTop, smoothstep(uWash.x, uWash.y, vWY) * uWash.z);`,
        )
        .replace('#include <common>', '#include <common>\nuniform vec3 uWashTop; uniform vec3 uWash;');
      sh.uniforms.uWashTop = WASH_TOP;
    };
    m.customProgramCacheKey = () => 'wash';
    return m;
  };
  // a baked surface: no lighting at all, only a vertical gradient chosen by hand
  const BAKED: BakedMaterial[] = [];
  function baked(
    lo: THREE.ColorRepresentation,
    hi: THREE.ColorRepresentation,
    y0: number,
    y1: number,
    o: FlatOpts = {},
  ): BakedMaterial {
    const m = flat(lo, o) as BakedMaterial,
      top = { value: new THREE.Color(hi) },
      span = { value: new THREE.Vector2(y0, y1) };
    m.userData.top = top;
    BAKED.push(m);
    m.onBeforeCompile = (sh: Shader) => {
      sh.uniforms.uTop = top;
      sh.uniforms.uSpan = span;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying float vWY;')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvWY = (modelMatrix * vec4(transformed, 1.)).y;',
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vWY; uniform vec3 uTop; uniform vec2 uSpan;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, uTop, smoothstep(uSpan.x, uSpan.y, vWY));`,
        );
    };
    // (its colours and heights are uniforms: one program for every baked surface)
    m.customProgramCacheKey = () => 'baked';
    return m;
  }
  /** a baked surface of the sky (the scene's tint leaves its top alone) */
  const skyBaked = (...a: Parameters<typeof baked>) => {
    const m = baked(...a);
    m.userData.sky = true;
    return m;
  };
  const MAT = {
    paper: skyWash(toon(C.wheat)),
    oat: toon(C.oat),
    ivory: toon(C.ivory),
    taupe: toon(C.taupe),
    clay: toon(C.clay),
    kraft: toon(C.kraft),
    olive: toon(C.olive),
    mist: toon(C.mist),
    ink: flat(C.ink),
    atrium: baked('#D2C2A6', '#EFE5D2', 14, 30, { side: THREE.BackSide, shadowSide: THREE.DoubleSide }),
    vault: baked('#D4C5AA', '#E2D5BC', 14, 21, {}),
    tunnel: baked('#CDBEA2', '#D9CBB0', 0, 8, {}),
    floor: toon(C.oat),
    soil: toon(night ? '#2B2420' : '#5A4637'),
  };
  const roomMat: Record<RoomId, THREE.MeshToonMaterial> = {
    gallery: MAT.clay,
    atrium: MAT.olive,
    lists: MAT.mist,
    settings: MAT.kraft,
    listening: MAT.clay,
  };
  // one rule for everything lying on something else: pull it toward the eye by a fixed fraction of its distance.
  // (with a logarithmic depth buffer, polygon offset does nothing, so the bias goes into the written depth itself)
  // (the bias a uniform, as the ink's is: one program per kind of surface however many biases there are)
  const biasDepth = <M extends THREE.Material>(m: M, k: number) => {
    const prev = m.onBeforeCompile,
      key = m.customProgramCacheKey.bind(m),
      bias = { value: k * 2e-5 };
    m.onBeforeCompile = (sh: Shader, r: THREE.WebGLRenderer) => {
      prev?.call(m, sh, r);
      sh.uniforms.uDepthBias = bias;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uDepthBias;')
        .replace('#include <logdepthbuf_fragment>', '#include <logdepthbuf_fragment>\n  gl_FragDepth -= uDepthBias;');
    };
    m.customProgramCacheKey = () => key() + '|bias';
    m.userData.bias = k;
    return m;
  };
  // (a material lying on another, biased: one copy of it per bias)
  const DEC = new Map<string, THREE.Material>();
  const decal = <M extends THREE.Material>(m: M, k: number): M => {
    const key = m.uuid + k;
    if (!DEC.has(key)) DEC.set(key, biasDepth(m.clone(), k));
    return DEC.get(key) as M;
  };
  // (a room's walls: its own colour, lightening toward the ceiling as every wall does)
  const WALL: Partial<Record<RoomId, THREE.MeshToonMaterial>> = {};
  const wallMat = (room: RoomId) => (WALL[room] ||= skyWash(toon(C.walls[room])));
  return {
    ramp,
    toon,
    flat,
    WASH_TOP,
    SC,
    SC_N,
    SC_COL,
    skyWash,
    BAKED,
    baked,
    skyBaked,
    MAT,
    roomMat,
    biasDepth,
    decal,
    WALL,
    wallMat,
  };
}
export type MaterialKit = ReturnType<typeof materialKit>;
