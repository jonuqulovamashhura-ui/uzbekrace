// Prop models from scripts/assets/props.mjs (Poly Haven, CC0): street furniture for the city and
// equipment for the garage. Each model comes back as baked geometry (float positions, node
// transforms applied) plus its material, ready for instancing.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { bake } from '../vehicles/vehicleAssets';

export interface PropPart { geo: THREE.BufferGeometry; mat: THREE.Material }
interface PropManifest { props: Record<string, { url: string; group?: string; size: [number, number, number] }> }

/** Models of one group ('street' or 'garage') by prop kind. Missing files are simply left out. */
export async function loadPropModels(group: 'street' | 'garage'): Promise<Map<string, PropPart[]>> {
  const out = new Map<string, PropPart[]>();
  let manifest: PropManifest;
  try {
    const res = await fetch('/manifests/props.json', { cache: 'no-cache' });
    if (!res.ok) return out;
    manifest = await res.json();
  } catch { return out; }
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  await Promise.all(Object.entries(manifest.props).filter(([, e]) => (e.group ?? 'street') === group).map(async ([kind, e]) => {
    try {
      const gltf = await loader.loadAsync(e.url);
      gltf.scene.updateMatrixWorld(true);
      const parts: PropPart[] = [];
      gltf.scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const mat = o.material as THREE.MeshStandardMaterial;
        if (mat.map) mat.map.anisotropy = 4;
        parts.push({ geo: bake(o.geometry, o.matrixWorld), mat });
      });
      out.set(kind, parts);
    } catch { /* keep the stand-in */ }
  }));
  return out;
}
