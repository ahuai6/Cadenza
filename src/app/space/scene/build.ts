// What the space is built with: a mesh put in its place (casting and taking shadow), soft shades and glows laid on a
// surface, and labels. What the ink pass must leave alone is kept in a list for the frame to read.
// (The stained-glass windows, their glare and the reliefs of the first plan went with the ring plan, 10405e1; their
// builders stayed here unused until the 4.0.0 code audit.)
import * as THREE from 'three';
import type { MaterialKit } from './materials';

export function buildKit(world: THREE.Group, { flat, biasDepth }: Pick<MaterialKit, 'flat' | 'biasDepth'>) {
  // things the ink pass leaves alone (text, light)
  const noLine: THREE.Object3D[] = [];
  const mesh = <G extends THREE.BufferGeometry, M extends THREE.Material>(
    geo: G,
    mat: M,
    parent: THREE.Object3D = world,
    cast = true,
  ) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const soft = (
    parent: THREE.Object3D,
    tex: THREE.Texture,
    w: number,
    h: number,
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    opacity: number,
    additive: boolean,
  ) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      flat('#fff', {
        map: tex,
        transparent: true,
        opacity,
        depthWrite: false,
        // (what is all but clear is not drawn at all: a square of next to nothing still showed its edges on some GPUs)
        alphaTest: 0.01,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      }),
    );
    biasDepth(m.material, 8);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, 0);
    m.renderOrder = 2;
    parent.add(m);
    noLine.push(m);
    return m;
  };
  const label = (
    parent: THREE.Object3D,
    texture: THREE.Texture,
    w: number,
    h: number,
    x: number,
    y: number,
    z: number,
    ry = 0,
  ) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      flat('#fff', { map: texture, transparent: true, depthWrite: false }),
    );
    m.position.set(x, y, z);
    m.rotation.y = ry;
    parent.add(m);
    noLine.push(m);
    return m;
  };

  return { noLine, mesh, soft, label };
}
export type BuildKit = ReturnType<typeof buildKit>;
