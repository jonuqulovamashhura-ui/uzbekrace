// Spatially chunked instancing. One InstancedMesh draws all of its instances or none, so a single
// mesh holding every tree in the city would be drawn in full every frame, in every render pass.
// Splitting each kind of prop into grid cells gives the renderer something to frustum-cull, and
// lets small detail be dropped entirely beyond the preset's prop distance.

import * as THREE from 'three';

export interface Chunk { mesh: THREE.Object3D; x: number; z: number; r: number; range: number }

export const CHUNK = 360;

export function chunked<T>(items: T[], at: (t: T) => { x: number; z: number }, cell = CHUNK): T[][] {
  const map = new Map<string, T[]>();
  for (const it of items) {
    const p = at(it);
    const key = `${Math.floor(p.x / cell)}:${Math.floor(p.z / cell)}`;
    let list = map.get(key);
    if (!list) map.set(key, (list = []));
    list.push(it);
  }
  return [...map.values()];
}

/** Register a mesh for distance culling. `range` scales the preset's prop distance (1 = small props). */
export function track(chunks: Chunk[], mesh: THREE.InstancedMesh, range = 1) {
  mesh.computeBoundingSphere();
  const s = mesh.boundingSphere!;
  chunks.push({ mesh, x: s.center.x, z: s.center.z, r: s.radius, range });
}

export function cull(chunks: Chunk[], cam: THREE.Vector3, propDistance: number) {
  for (const c of chunks) {
    const d = Math.hypot(c.x - cam.x, c.z - cam.z) - c.r;
    c.mesh.visible = d < propDistance * c.range;
  }
}
