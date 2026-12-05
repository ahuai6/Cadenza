// Midnight: small stars on the walls, each glowing and fading at its own slow pace (like luminous paint, not a window),
// on the inside of each round wall and on the rooms' flat walls — never in a doorway or a window.
import * as THREE from 'three';
import * as PL from '../plan';
import type { P2 } from '../plan';
import { rnd } from './hash';
import { onFlat } from './walls';

/** The stars, as one cloud of points (its `time` and `px` uniforms set each frame and on resize). */
export function wallStars(atrium: P2, listening: P2, ringWindows: { th: number; y: number; r: number }[]) {
  const pts: number[] = [],
    seeds: number[] = [],
    add = (x: number, y: number, z: number) => {
      pts.push(x, y, z);
      seeds.push(rnd(pts.length * 0.37));
    };
  // (on the inside of each round wall, a little off its face; never in a doorway or a window)
  const onRound = (c: P2, r: number, h: number, n: number, k0: number, inward: boolean) => {
    for (let k = 0; k < n; k++) {
      const th = rnd(k0 + k * 1.7) * Math.PI * 2,
        y = 0.9 + rnd(k0 + k * 3.1) * (h - 1.4),
        rr = r + (inward ? -0.04 : 0.04),
        p = { x: c.x + Math.sin(th) * rr, z: c.z - Math.cos(th) * rr };
      const lat = Math.min(...[...PL.ATRIUM_DOORS, ...PL.RING_DOORS].map((d) => Math.abs(PL.turn(th, d)))) * r;
      if (y < PL.DOOR_TOP + 0.3 && lat < PL.DOOR_HALF + 1.2) continue;
      if (r === PL.RING.r1 && ringWindows.some((w) => Math.hypot(Math.abs(PL.turn(th, w.th)) * r, y - w.y) < w.r + 0.4))
        continue;
      add(p.x, y, p.z);
    }
  };
  onRound(atrium, PL.ATRIUM.r, PL.ATRIUM.h, 520, 11, true);
  onRound(atrium, PL.RING.r0, PL.RING.h, 380, 29, false);
  onRound(atrium, PL.RING.r1, PL.RING.h, 520, 47, true);
  onRound(listening, PL.ROOMS.listening.r, PL.ROOMS.listening.h, 160, 71, true);
  for (const id of ['lists', 'settings'] as const)
    for (const w of ['left', 'right', 'far'] as const)
      for (let k = 0; k < 70; k++) {
        const half = w === 'far' ? PL.ROOMS[id].w / 2 : PL.ROOMS[id].d / 2,
          q = onFlat(id, w, (rnd(k * 2.3 + w.length) * 2 - 1) * (half - 0.3), 0.9 + rnd(k * 4.1 + id.length) * 6, 0.04);
        add(q.x, q.y, q.z);
      }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  geo.setAttribute('seed', new THREE.Float32BufferAttribute(seeds, 1));
  const stars = new THREE.Points(
    geo,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { time: { value: 0 }, px: { value: 1 } },
      vertexShader: `#include <common>
#include <logdepthbuf_pars_vertex>
uniform float time, px; attribute float seed; varying float vA;
void main(){ vec4 mv = modelViewMatrix*vec4(position, 1.); float dz = -mv.z;
  vA = (.35 + .65*(.5 + .5*sin(time*(.25 + seed*.6) + seed*40.)))*(1. - smoothstep(18., 40., dz));
  gl_PointSize = px*(1.2 + fract(seed*13.7)*1.6)*6./max(1., dz); gl_Position = projectionMatrix*mv;
#include <logdepthbuf_vertex>
}`,
      fragmentShader: `#include <common>
#include <logdepthbuf_pars_fragment>
varying float vA; void main(){
#include <logdepthbuf_fragment>
 float d = length(gl_PointCoord-.5); if (d > .5) discard; gl_FragColor = vec4(vec3(1., .94, .82)*vA*smoothstep(.5, .1, d), 1.); }`,
    }),
  );
  stars.frustumCulled = false;
  stars.renderOrder = 5;
  return stars;
}
