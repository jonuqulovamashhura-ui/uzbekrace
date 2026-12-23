// Production vehicle bodies (GLB), prepared offline by scripts/assets/import.ts and listed in
// /manifests/vehicles.json. Optional: a car without an entry, or whose file fails to load, keeps
// its procedural body. Bodies are loaded once and shared by every car of that model; each car
// gets its own materials (paint, finish, lamps) in assetCar.ts.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

export interface VehicleMeta {
  id: string;
  dims: { length: number; width: number; height: number; front: number; rear: number };
  wheel: { radius: number; width: number; front: { z: number; x: number; arch: number }; rear: { z: number; x: number; arch: number } };
  head: [number, number, number][];
  /** Lamps the game draws itself (the source's were too soft): |x| in, out, y bottom, top, z front, back. */
  lampBox?: [number, number, number, number, number, number];
  /** Number of the body's own plate quads (scene bodies): the game's plate text is shown on them. */
  plates?: number;
  tail: [number, number, number][];
  plateRear: [number, number, number];
  nose: [number, number, number];
  deck: [number, number, number];
  roof: [number, number, number];
  belt: number;
  /** 'scene': a hand-modelled multi-material body with its own interior (see scene-vehicle.mjs). */
  kind?: 'scene';
  interior?: boolean;
  steering?: { hub: [number, number, number]; axis: [number, number, number] } | null;
  /** The model's own wheels are in the file (scene bodies); `side` is the x sign of the templates. */
  sourceWheels?: { side: number; tris?: number[]; front?: WheelFit; rear?: WheelFit };
}

/**
 * Where a bought rim sits on a source wheel (hub frame, metres, x outward; see measureWheel in
 * scene-vehicle.mjs): spoke face radius and outer/inner x, whether the barrel stays, the bolt
 * circle's reach and seat, the tyre radius, and the sidewall's outer x from rimR to tyreR.
 */
export interface WheelFit { rimR: number; faceX: number; faceIn: number; barrel: boolean; hubR: number; hubX: number; tyreR: number; wall: number[] }

/**
 * One source wheel. Spinning parts: `tyre`, `face` (spokes and lip), `hub` (bolts, cap), `barrel`
 * and `rest` (disc); far versions of the whole wheel, of the wheel without its rim (`bareFar`), and
 * of the rim alone (`rimFar`, lent to other cars as a bought rim). `fixed` only steers (a caliper).
 */
export interface SourceWheel { tyre: THREE.Group | null; face: THREE.Group | null; hub: THREE.Group | null; barrel: THREE.Group | null; rest: THREE.Group | null; far: THREE.Group | null; bareFar: THREE.Group | null; rimFar: THREE.Group | null; fixed: THREE.Group | null }

export interface VehicleLod {
  body: THREE.BufferGeometry;
  glass: THREE.BufferGeometry | null;
  /** True when colour and masks are per vertex (lower levels) rather than textured. */
  vertexColors: boolean;
  /** Placement of the mesh in body space; identity once positions are dequantised on load. */
  matrix: THREE.Matrix4;
}

export interface VehicleAsset {
  vehicleId: string;
  meta: VehicleMeta;
  lods: VehicleLod[];
  base: THREE.Texture | null;
  mask: THREE.Texture | null;
  /** Multi-material bodies: one template group per level of detail, meshes in body space. */
  scene?: { lods: THREE.Group[]; steering: THREE.Group | null; wheels?: { front: SourceWheel; rear: SourceWheel } | null };
}

interface ManifestEntry { url: string; meta: VehicleMeta; source?: unknown }

const assets = new Map<string, VehicleAsset>();
/** Fires 'change' when bodies finish loading, so open views can rebuild their cars. */
export const vehicleAssetEvents = new EventTarget();

export function vehicleAsset(vehicleId: string): VehicleAsset | null { return assets.get(vehicleId) ?? null; }
export function loadedVehicleAssets(): string[] { return [...assets.keys()]; }

let started: Promise<void> | null = null;

/** A float copy of a (possibly quantised) mesh, with its node transform baked in. */
export function bake(src: THREE.BufferGeometry, matrix: THREE.Matrix4) {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(src.attributes)) {
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
    g.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize));
  }
  if (src.index) g.setIndex(src.index);
  g.applyMatrix4(matrix);
  if (g.attributes.normal) g.normalizeNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/**
 * Compressed bodies store positions as normalised integers with a scale on the node. Decals,
 * the paint shader and LOD switching all want plain metres, so positions are expanded to floats
 * once on load (body and glass share one attribute) and the node scale is dropped.
 */
function dequantise(lod: VehicleLod) {
  const done = new Map<THREE.BufferAttribute | THREE.InterleavedBufferAttribute, THREE.BufferAttribute>();
  const v = new THREE.Vector3();
  for (const g of [lod.body, lod.glass]) {
    if (!g) continue;
    const src = g.attributes.position;
    let out = done.get(src);
    if (!out) {
      const arr = new Float32Array(src.count * 3);
      for (let i = 0; i < src.count; i++) { v.fromBufferAttribute(src, i).applyMatrix4(lod.matrix); arr[i * 3] = v.x; arr[i * 3 + 1] = v.y; arr[i * 3 + 2] = v.z; }
      out = new THREE.BufferAttribute(arr, 3);
      done.set(src, out);
    }
    g.setAttribute('position', out);
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
  lod.matrix.identity();
}

export function loadVehicleAssets(anisotropy = 8): Promise<void> {
  started ??= (async () => {
    let list: Record<string, ManifestEntry>;
    try {
      const res = await fetch('/manifests/vehicles.json', { cache: 'no-cache' });
      if (!res.ok) return;
      list = (await res.json()).vehicles ?? {};
    } catch { return; }
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    await Promise.all(Object.entries(list).map(async ([vehicleId, e]) => {
      try {
        const gltf = await loader.loadAsync(e.url);
        gltf.scene.updateMatrixWorld(true);
        if (e.meta.kind === 'scene') {
          const tpl: THREE.Group[] = [];
          let steering: THREE.Group | null = null;
          for (let k = 0; ; k++) {
            const node = gltf.scene.getObjectByName(`lod${k}`);
            if (!node) break;
            const level = new THREE.Group(), steer = new THREE.Group();
            node.traverse((o) => {
              const m = o as THREE.Mesh;
              if (!m.isMesh) return;
              const g = bake(m.geometry, m.matrixWorld);
              const mat = m.material as THREE.MeshStandardMaterial;
              for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.aoMap, mat.emissiveMap]) if (t) t.anisotropy = anisotropy;
              const copy = new THREE.Mesh(g, mat);
              let inSteer = false;
              for (let p: THREE.Object3D | null = m.parent; p; p = p.parent) if (p.name === 'steering') inSteer = true;
              (inSteer ? steer : level).add(copy);
            });
            tpl.push(level);
            if (k === 0 && steer.children.length) steering = steer;
          }
          if (!tpl.length) return;
          // Source wheels: templates centred on the hub, axle along X.
          const part = (name: string) => {
            const node = gltf.scene.getObjectByName(name);
            if (!node) return null;
            const g = new THREE.Group();
            node.traverse((o) => {
              const m = o as THREE.Mesh;
              if (!m.isMesh) return;
              const mat = m.material as THREE.MeshStandardMaterial;
              for (const t of [mat.map, mat.normalMap, mat.roughnessMap]) if (t) t.anisotropy = anisotropy;
              g.add(new THREE.Mesh(bake(m.geometry, m.matrixWorld), mat));
            });
            return g.children.length ? g : null;
          };
          const wheel = (key: string): SourceWheel | null => {
            const tyre = part(`wheel_${key}_tyre`);
            if (!tyre) return null;
            return { tyre, face: part(`wheel_${key}_face`), hub: part(`wheel_${key}_hub`), barrel: part(`wheel_${key}_barrel`), rest: part(`wheel_${key}_rest`), far: part(`wheel_${key}_lod1`), bareFar: part(`wheel_${key}_bare_lod1`), rimFar: part(`wheel_${key}_rim_lod1`), fixed: part(`wheel_${key}_fixed`) };
          };
          const front = e.meta.sourceWheels ? wheel('front') : null, rear = e.meta.sourceWheels ? wheel('rear') : null;
          assets.set(vehicleId, { vehicleId, meta: e.meta, lods: [], base: null, mask: null, scene: { lods: tpl, steering, wheels: front && rear ? { front, rear } : null } });
          return;
        }
        const lods: VehicleLod[] = [];
        let base: THREE.Texture | null = null, mask: THREE.Texture | null = null;
        for (let k = 0; ; k++) {
          const node = gltf.scene.getObjectByName(`lod${k}`);
          if (!node) break;
          const lod: VehicleLod = { body: null as unknown as THREE.BufferGeometry, glass: null, vertexColors: false, matrix: new THREE.Matrix4() };
          node.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            const mat = m.material as THREE.MeshStandardMaterial;
            lod.matrix.copy(m.matrixWorld);
            if (mat.name === 'glass') lod.glass = m.geometry;
            else {
              lod.body = m.geometry;
              lod.vertexColors = !!m.geometry.attributes.color;
              if (mat.map) { base = mat.map; mask = mat.emissiveMap; }
            }
          });
          if (lod.body) { dequantise(lod); lods.push(lod); }
        }
        if (!lods.length || !base || !mask) return;
        for (const t of [base, mask] as THREE.Texture[]) { t.anisotropy = anisotropy; t.needsUpdate = true; }
        (mask as THREE.Texture).colorSpace = THREE.NoColorSpace;
        assets.set(vehicleId, { vehicleId, meta: e.meta, lods, base, mask });
      } catch (err) {
        console.warn(`vehicle body ${vehicleId} did not load; keeping the procedural body`, err);
      }
    }));
    if (assets.size) vehicleAssetEvents.dispatchEvent(new Event('change'));
  })();
  return started;
}
