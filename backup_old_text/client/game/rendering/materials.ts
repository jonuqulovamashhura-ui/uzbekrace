// Converting classic Three.js materials (as GLTFLoader and older code create them) into node
// materials, so TSL nodes can be attached. WebGPURenderer converts plain materials on its own;
// these helpers are only needed where the game adds shader logic to a loaded material.

import * as THREE from 'three';
import { MeshStandardNodeMaterial, MeshPhysicalNodeMaterial } from 'three/webgpu';

/** A MeshStandardNodeMaterial with every property of `src` (maps, colours, flags). */
/**
 * Layer of shadow-only stand-ins (a car's low-detail shell): the sun's shadow cameras draw it,
 * the main view, mirror and reflection captures (layer 0 only) do not.
 */
export const SHADOW_LAYER = 1;

export function toNodeStandard(src: THREE.MeshStandardMaterial): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  THREE.MeshStandardMaterial.prototype.copy.call(m as unknown as THREE.MeshStandardMaterial, src);
  return m;
}

/** A MeshPhysicalNodeMaterial with every property of `src`. */
export function toNodePhysical(src: THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial();
  if ((src as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) THREE.MeshPhysicalMaterial.prototype.copy.call(m as unknown as THREE.MeshPhysicalMaterial, src as THREE.MeshPhysicalMaterial);
  else THREE.MeshStandardMaterial.prototype.copy.call(m as unknown as THREE.MeshStandardMaterial, src);
  return m;
}
