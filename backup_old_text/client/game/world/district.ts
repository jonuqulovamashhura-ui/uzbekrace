// The reference district: the blocks around the downtown start rebuilt from a modular facade kit
// (real geometry: recessed window reveals, joinery, sills, floor bands, a plinth, corner piers and
// a parapet) instead of the painted facade shader. Footprints are unchanged, so collisions, routes
// and checkpoints are untouched: each building's box stays (slightly inset) as the roof, the walls
// that face away from the street and the distant level of detail, and the kit draws only near the
// camera. Everything is instanced: one draw per kit part and material, per quarter of the district.

import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { texture, vec4, vec3, uniform, luminance, hash as tslHash, instanceIndex, step, mix, fract } from 'three/tsl';
import { toNodeStandard } from '../rendering/materials';
import type { N } from '../rendering/tsl';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { Building, World } from '../../../shared/maps/world';
import { Surface } from '../../../shared/maps/terrain';
import { bake } from '../vehicles/vehicleAssets';
import type { Chunk } from './instancing';

/** Centre and radius of the reference district (the downtown circuit's start). */
export const DISTRICT = { x: -44.6, z: 250, r: 135 };
/** The kit draws within this distance of the camera; beyond it the boxes' shader facades take over. */
const KIT_RANGE = 260;
/** How far district boxes are pulled in behind the kit's wall plane (window reveals are 0.24 m deep). */
export const DISTRICT_INSET = 0.32;

const PLASTER = [0xe8dfcf, 0xd9c6a5, 0xc9cdcf, 0xe2c9b3, 0xcfd3c4, 0xb9b3a8, 0xefe9dd, 0xd7b99a];

export function districtBuildings(w: World): Set<Building> {
  return new Set(w.buildings.filter((b) => (b.kind === 'shop' || b.kind === 'office' || b.kind === 'house') && b.h <= 40 && !b.tiers?.length && Math.hypot(b.x - DISTRICT.x, b.z - DISTRICT.z) < DISTRICT.r));
}

interface Part { geo: THREE.BufferGeometry; mat: string }

/** A face of the footprint in the building's frame: centre, outward normal and length. */
function faces(b: Building) {
  return [
    { cx: 0, cz: b.d / 2, nx: 0, nz: 1, len: b.w }, { cx: b.w / 2, cz: 0, nx: 1, nz: 0, len: b.d },
    { cx: 0, cz: -b.d / 2, nx: 0, nz: -1, len: b.w }, { cx: -b.w / 2, cz: 0, nx: -1, nz: 0, len: b.d },
  ];
}

const hash = (a: number, b: number) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };

export async function loadDistrict(w: World, root: THREE.Group, chunks: Chunk[], night: { value: number }[], anisotropy: number, list: Set<Building>, propDistance: number) {
  if (!list.size) return;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  let gltf;
  try { gltf = await loader.loadAsync('/kits/urban-facade.glb'); } catch (err) { console.warn('district kit did not load; keeping shader facades', err); return; }
  gltf.scene.updateMatrixWorld(true);

  // ---- parts and materials
  const parts = new Map<string, Part[]>();
  const srcMats = new Map<string, THREE.MeshStandardMaterial>();
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    let node: THREE.Object3D = m;
    while (node.parent && node.parent !== gltf.scene) node = node.parent;
    // kit.mjs moved every part to the origin, so the node transform left is the dequantisation.
    const mat = m.material as THREE.MeshStandardMaterial;
    const name = mat.name.replace('modular_urban_apartments_facade_', '');
    srcMats.set(name, mat);
    const list = parts.get(node.name) ?? [];
    list.push({ geo: bake(m.geometry, m.matrixWorld), mat: name });
    parts.set(node.name, list);
  });
  for (const m of srcMats.values()) for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap]) if (t) t.anisotropy = anisotropy;

  // Plaster takes a per-building tint through the instance colour; glass is dark, reflective and
  // lights up per window at night; joinery keeps the kit's own PBR set.
  const uNight = uniform(0) as N;
  const mats: Record<string, THREE.Material> = {};
  // The kit's plaster and stone trim are terracotta: keep their texture (grain, stains, ageing)
  // but not their hue, so each building can take its own colour.
  const neutral = (src: THREE.MeshStandardMaterial, albedo: number, tint?: number) => {
    const m = toNodeStandard(src);
    m.color.set(tint ?? 0xffffff);
    m.metalness = 0;
    const tex = texture(src.map!);
    m.colorNode = vec4(uniform(m.color).mul(luminance(tex.rgb).div(0.17).mul(albedo)), 1);
    return m;
  };
  const plaster = neutral(srcMats.get('plaster')!, 0.82);
  mats.trim_01 = neutral(srcMats.get('trim_01')!, 0.7, 0xc9c0b0);
  const joinery = srcMats.get('objects')!;
  joinery.metalness = 0;
  const glass = new MeshStandardNodeMaterial({ color: 0x20272c, roughness: 0.06, metalness: 0.1, envMapIntensity: 1.25 });
  {
    // Some windows are lit, more of them at night; each pane keeps its own lamp colour.
    const lit = tslHash(instanceIndex).toVarying() as N;
    const on = step(lit, uNight.mul(0.34).add(0.08));
    const warm = mix(vec3(1, 0.72, 0.42), vec3(0.85, 0.9, 1), step(0.8, fract(lit.mul(7))));
    glass.emissiveNode = warm.mul(on).mul(fract(lit.mul(13)).mul(0.75).add(0.25)).mul(uNight.mul(0.85).add(0.15)).mul(0.9);
  }
  night.push({ set value(n: number) { uNight.value = n; }, get value() { return uNight.value; } });
  mats.plaster = plaster;
  mats.glass = glass;
  const material = (n: string) => mats[n] ?? srcMats.get(n)!;

  // ---- placement
  type Item = { part: string; m: THREE.Matrix4; color?: number; q: number };
  const items: Item[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const qb = new THREE.Quaternion(), qf = new THREE.Quaternion(), qq = new THREE.Quaternion();
  const pos = new THREE.Vector3(), scl = new THREE.Vector3();
  const quarter = (b: Building) => (b.x > DISTRICT.x ? 1 : 0) + (b.z > DISTRICT.z ? 2 : 0);
  const facing = (b: Building, f: ReturnType<typeof faces>[number]) => {
    const c = Math.cos(-b.rot), s = Math.sin(-b.rot);
    // Building-frame to world: rotate by -rot about Y (as the box instances are).
    const wx = (x: number, z: number) => b.x + x * c + z * s, wz = (x: number, z: number) => b.z - x * s + z * c;
    for (const d of [7, 13]) {
      const px = f.cx + f.nx * d, pz = f.cz + f.nz * d;
      if (w.surfaceAt(wx(px, pz), wz(px, pz)) === Surface.Road) return true;
    }
    return false;
  };
  for (const b of list) {
    const q = quarter(b);
    const seed = hash(b.x, b.z);
    const tint = PLASTER[Math.floor(seed * 997) % PLASTER.length];
    qb.setFromAxisAngle(up, -b.rot);
    const body = b.h - 0.35;
    const F = Math.max(1, Math.round(body / 3.15));
    const sy = body / (3 * F);
    const upper = ['centered_small_02', 'centered_large_02', 'centered_double_02', 'centered_small_03', 'centered_large_03', 'centered_double_03'][Math.floor(seed * 6.999)];
    const ground = b.kind === 'shop' ? 'centered_large_01' : b.kind === 'office' ? 'centered_double_01' : 'centered_small_02';
    const door = b.kind === 'house' ? 'centered_small_01' : 'centered_large_01';
    const put = (part: string, f: ReturnType<typeof faces>[number], along: number, y: number, sx: number, syy: number, color?: number) => {
      if (!parts.has(part)) return;
      const tx = -f.nz, tz = f.nx; // up × n
      qf.setFromAxisAngle(up, Math.atan2(f.nx, f.nz));
      qq.copy(qb).multiply(qf);
      pos.set(f.cx + tx * along, 0, f.cz + tz * along).applyQuaternion(qb);
      pos.x += b.x; pos.z += b.z; pos.y = b.y + y;
      items.push({ part, m: new THREE.Matrix4().compose(pos, qq, scl.set(sx, syy, 1)), color, q });
    };
    for (const f of faces(b)) {
      if (!facing(b, f)) continue;
      const n = Math.max(1, Math.round(f.len / 3));
      const sx = f.len / (3 * n);
      for (let i = 0; i < n; i++) {
        const along = -f.len / 2 + (i + 1) * f.len / n;
        const isDoor = n >= 3 ? i === Math.floor(n / 2) || (b.kind === 'shop' && i % 4 === 1) : i === 0;
        // Ground floor: shop windows and doors over a stone plinth.
        put(isDoor ? `wall_door_${door}` : `wall_window_${ground}`, f, along, 0, sx, sy, tint);
        put(isDoor ? `door_${door}` : `window_${ground}`, f, along, 0, sx, sy);
        put('base_standard_01', f, along, 0, sx, 1);
        for (let fl = 1; fl < F; fl++) {
          const style = hash(b.x + i, b.z + fl) < 0.08 ? 'centered_small_02' : upper;
          put(`wall_window_${style}`, f, along, fl * 3 * sy, sx, sy, tint);
          put(`window_${style}`, f, along, fl * 3 * sy, sx, sy);
          put('cornice_standard_standard_01', f, along, fl * 3 * sy - 0.1, sx, 1);
        }
        put('crown_standard_standard_01', f, along, F * 3 * sy, sx, 1);
      }
      // Corner piers at this face's right-hand end, and the parapet's corner.
      for (let fl = 0; fl < F; fl++) put('wall_pier_corner_01', f, f.len / 2, fl * 3 * sy, 1, sy, tint);
      put('crown_pier_corner_01', f, f.len / 2, F * 3 * sy, 1, 1);
    }
  }

  // ---- instanced meshes: per quarter, per part, per material
  const group = new THREE.Group();
  group.name = 'district';
  let tris = 0;
  const color = new THREE.Color();
  for (let q = 0; q < 4; q++) {
    const byPart = new Map<string, Item[]>();
    for (const it of items) if (it.q === q) (byPart.get(it.part) ?? byPart.set(it.part, []).get(it.part)!).push(it);
    for (const [part, list] of byPart) {
      for (const p of parts.get(part)!) {
        const mesh = new THREE.InstancedMesh(p.geo, material(p.mat), list.length);
        list.forEach((it, i) => {
          mesh.setMatrixAt(i, it.m);
          if (p.mat === 'plaster') mesh.setColorAt(i, color.set(it.color ?? 0xffffff));
        });
        mesh.castShadow = p.mat === 'plaster' || p.mat.startsWith('trim');
        mesh.receiveShadow = true;
        mesh.computeBoundingSphere();
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
        const s = mesh.boundingSphere!;
        chunks.push({ mesh, x: s.center.x, z: s.center.z, r: s.radius, range: KIT_RANGE / propDistance });
        tris += (p.geo.index ? p.geo.index.count / 3 : p.geo.attributes.position.count / 3) * list.length;
      }
    }
  }
  group.matrixAutoUpdate = false;
  root.add(group);
  group.updateMatrixWorld(true);
  console.info(`district: ${list.size} buildings, ${items.length} kit pieces, ${(tris / 1e6).toFixed(2)} M triangles, ${group.children.length} draws`);
}
