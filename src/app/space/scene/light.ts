// Light in the air: the shafts of light through the windows and skylights (each an axis with two radii, a strength and
// its own colour, as the shaft pass reads them: render/passes.ts ShaftsPass), and the motes — always there, barely
// visible, lit up when they drift through a shaft, kicked by accents.
import * as THREE from 'three';
import { rnd } from './hash';

/** A shaft: from `a` (radius `ra`) to `b` (radius `rb`), strength `k`, a spare value, and its colour as a multiple of
 *  the beams' own. */
export type Shaft = [THREE.Vector3, THREE.Vector3, number, number, number, number, readonly number[]];
/** how many shafts the passes read at most (their loops) */
export const MAX_SHAFTS = 64;

/** The building's shafts of light, and the data texture the passes read them from (made once all are in). */
export class Shafts {
  readonly list: Shaft[] = [];
  private texture: THREE.DataTexture | null = null;
  get length() {
    return this.list.length;
  }
  push(s: Shaft) {
    this.list.push(s);
  }
  tex() {
    if (this.texture) return this.texture;
    const data = new Float32Array(MAX_SHAFTS * 4 * 4);
    this.list.slice(0, MAX_SHAFTS).forEach((s, k) => {
      data.set([s[0].x, s[0].y, s[0].z, s[2]], k * 4);
      data.set([s[1].x, s[1].y, s[1].z, s[3]], (MAX_SHAFTS + k) * 4);
      data.set([s[4], s[5] || 0, 0, 0], (2 * MAX_SHAFTS + k) * 4);
      // (each shaft's own colour, as a multiple of the beams')
      const col = s[6] || [1, 1, 1];
      data.set([col[0], col[1], col[2], 1], (3 * MAX_SHAFTS + k) * 4);
    });
    const t = new THREE.DataTexture(data, MAX_SHAFTS, 4, THREE.RGBAFormat, THREE.FloatType);
    t.needsUpdate = true;
    this.texture = t;
    return t;
  }
}

/** The motes, in boxes of air (centre x, z, half-widths, floor, top), a fifth of them seeded inside the shafts. */
export function makeMotes(volumes: number[][], shafts: Shafts, beamColour: string) {
  const segs = shafts.list;
  const per = [1500, 1800, 900, 900, 1100],
    N = per.reduce((a, b) => a + b),
    pos = new Float32Array(N * 3),
    seed = new Float32Array(N),
    dir = new Float32Array(N * 3),
    yr = new Float32Array(N * 2);
  let i = 0;
  volumes.forEach((v, vi) => {
    for (let k = 0; k < per[vi]; k++, i++) {
      const r = rnd(i * 1.37);
      // a fifth of the motes are seeded inside beams so beams carry some dust without crowding the light
      let x = v[0] + (rnd(i * 1.1) * 2 - 1) * v[2],
        y = 0.3 + rnd(i * 2.7) * (v[5] - 0.3),
        z = v[1] + (rnd(i * 3.9) * 2 - 1) * v[3];
      if (r < 0.2 && segs.length) {
        const s = segs[Math.floor(rnd(i * 5.1) * segs.length)],
          t = rnd(i * 6.7),
          p = s[0].clone().lerp(s[1], t),
          rr = (s[2] + (s[3] - s[2]) * t) * 0.7;
        x = p.x + (rnd(i * 7.3) - 0.5) * rr * 2;
        y = Math.max(0.3, p.y + (rnd(i * 8.1) - 0.5) * rr);
        z = p.z + (rnd(i * 9.7) - 0.5) * rr * 2;
      }
      pos.set([x, y, z], i * 3);
      seed[i] = rnd(i * 5.3);
      const a = rnd(i * 4.4) * Math.PI * 2,
        b = rnd(i * 2.2) * 2 - 1;
      dir.set([Math.cos(a) * Math.sqrt(1 - b * b), b, Math.sin(a) * Math.sqrt(1 - b * b)], i * 3);
      yr.set([0.2, v[5]], i * 2);
    }
  });
  const st = shafts.tex();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  geo.setAttribute('dir', new THREE.BufferAttribute(dir, 3));
  geo.setAttribute('yr', new THREE.BufferAttribute(yr, 2));
  const motes = new THREE.Points(
    geo,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        segs: { value: st },
        nSeg: { value: Math.min(64, segs.length) },
        time: { value: 0 },
        px: { value: 1 },
        accent: { value: 0 },
        still: { value: 0 },
        col: { value: new THREE.Color(beamColour) },
        keep: { value: 1 },
      },
      vertexShader: `#include <common>
#include <logdepthbuf_pars_vertex>
uniform sampler2D segs; uniform int nSeg; uniform float time, px, accent, still, keep; attribute float seed; attribute vec3 dir; attribute vec2 yr; varying float vB;
      void main(){ vec3 p = position; float T = time*(1.-still);
        p += vec3(sin(T*.11+seed*40.)*.55 + sin(T*.031+seed*9.)*.3, 0., cos(T*.09+seed*23.)*.55 + cos(T*.027+seed*5.)*.3);
        p.y = yr.x + mod(position.y - yr.x + T*.03*(.4+seed) + sin(T*.07+seed*13.)*.25, yr.y - yr.x);
        float inb = 0.;
        for (int i = 0; i < 64; i++) { if (i >= nSeg) break; vec4 a = texelFetch(segs, ivec2(i, 0), 0), b = texelFetch(segs, ivec2(i, 1), 0); vec3 ab = b.xyz-a.xyz; float t = clamp(dot(p-a.xyz, ab)/dot(ab, ab), 0., 1.);
          float r = mix(a.w, b.w, t); inb = max(inb, 1.-smoothstep(r*.3, r, length(p-(a.xyz+ab*t)))); }
        vec4 mv = modelViewMatrix*vec4(p, 1.); float dz = -mv.z;
        vB = (.08 + inb*.72)*(1.+accent*.25)*smoothstep(.6, 2., dz)*(1.-smoothstep(26., 48., dz));
        gl_PointSize = fract(seed*7.31) > keep ? 0. : px*(1.1+seed*1.3)*(1.+inb*1.1)*5./max(.5, dz); gl_Position = projectionMatrix*mv;
#include <logdepthbuf_vertex>
}`,
      fragmentShader: `#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 col; varying float vB; void main(){
#include <logdepthbuf_fragment>
 float d = length(gl_PointCoord-.5); if (vB < .004 || d > .5) discard; gl_FragColor = vec4(col*vB*smoothstep(.5, .05, d)*1.6, 1.); }`,
    }),
  );
  motes.frustumCulled = false;
  motes.renderOrder = 5;
  return motes;
}
