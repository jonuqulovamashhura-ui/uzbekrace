// Buildings. Every building is one instanced box whose facade is drawn by a procedural shader:
// the window grid is fitted to each wall's real size, and the wall is built up from layers the
// way a real elevation is — plinth, shop fronts with fascia signs, piers, floors of windows with
// frames, sills, lintels and blinds, spandrels, string courses and a parapet — in one of several
// constructions (brick, stucco, precast concrete, stone piers, glass curtain wall, timber siding,
// corrugated steel, stacked containers). Weathering (streaks under sills, grime at the base, patchy
// fading) keeps large walls from looking flat. Fine detail fades out with distance, which is the
// facade's level of detail. On top of that sits real geometry that breaks the box silhouette and
// casts its own shadows: cornices, street canopies, shop awnings, balconies, blade signs, chimneys
// and rooftop plant.

import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  attribute, varying, positionGeometry, normalGeometry, normalView, abs, select, vec2, vec3, vec4, float, normalize, uniform, materialColor, materialEmissive,
  max, Fn, smoothstep, fwidth, fract, mod, floor, sin, dot, step, mix, instanceColor as instanceColorNode,
} from 'three/tsl';
import { facade } from './facade.tsl';
import type { N } from '../rendering/tsl';
import type { Building, World } from '../../../shared/maps/world';
import { mulberry32 } from '../../../shared/math/rng';
import { chunked, track, type Chunk } from './instancing';
import { DISTRICT_INSET } from './district';

const WALL_COLORS: Record<string, number[]> = {
  tower: [0x8d939b, 0x6e7680, 0xa7a49c, 0x59616b, 0xb9b4a8, 0x66717b],
  office: [0xb3a48f, 0x9c8f80, 0x8b8f93, 0xc2b8a3, 0x8a7a6c, 0xa0a8ae],
  shop: [0xc9b79c, 0xb08a76, 0xd2c9ba, 0x96a399, 0xb59573, 0x9c9fa6],
  house: [0xe0d6c5, 0xd3c2a3, 0xbcc6c9, 0xdcc3af, 0xc5cfbc, 0xa9b6c4, 0xe9e0d0, 0xc7a98e],
  warehouse: [0x8c949b, 0x9b8c78, 0x7a8a8a, 0xa7a29a, 0x6f7f8f],
  containers: [0xa5372e, 0x2f5d9c, 0x35804a, 0xc27520, 0x7d7f82, 0xcfcfc8],
  garage: [0x8f8b84], station: [0xe4e2dc], kiosk: [0xd0c6b0],
};

const KIND_ID: Record<string, number> = { tower: 0, office: 1, shop: 1, station: 1, kiosk: 1, house: 2, warehouse: 3, garage: 3, containers: 4 };

/** Ground-floor bay width and count, shared by the shader and the awning geometry so they line up. */
const BAY = 5.5;
const GROUND_H = 4.4;

/**
 * The facade material. The shader itself is written in GLSL (scripts/shaders/facade.glsl) and
 * transpiled to TSL (facade.tsl.ts), so it runs on WebGPU and WebGL 2 alike. Per instance it reads
 * the building's kind, style and seed (aInfo), its wall colour (aWall) and its size (aScale).
 */
export function facadeMaterial() {
  const mat = new MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0 });
  const uNight = uniform(0);
  const sc = attribute('aScale', 'vec3') as N;
  // Geometry-space position and normal: in an instanced node material positionLocal and
  // normalLocal already carry the instance transform.
  const lp = positionGeometry.mul(sc);
  const n = normalGeometry;
  const side = abs(n.x).greaterThan(0.5);
  const wdt = select(side, sc.z, sc.x);
  const along = select(side, lp.z, lp.x);
  const flat = abs(n.y).greaterThan(0.5);
  const fac = varying(select(flat, vec3(lp.x, lp.z, 0), vec3(along.add(wdt.mul(0.5)), lp.y.sub(0.4), wdt)));
  const dim = varying(vec2(sc.y.sub(0.4), n.x.mul(0.37).add(n.z.mul(0.71))));
  const objN = varying(n);
  const info = varying(attribute('aInfo', 'vec4'));
  const wall = varying(attribute('aWall', 'vec3'));
  const r = (facade as (...a: unknown[]) => N)(info, fac, objN, dim, wall, uNight).toVar() as N;
  mat.colorNode = vec4(r.get('col'), 1);
  mat.roughnessNode = r.get('rough');
  mat.metalnessNode = r.get('metal');
  mat.emissiveNode = r.get('emis');
  mat.normalNode = normalize(normalView.add(r.get('tilt')));
  mat.name = 'facade';
  return { mat, uniforms: { uNight } };
}

interface NightValue { value: number }

/** Builds every building plus its architectural trim. Returns the values to drive with the night factor. */
export function buildBuildings(w: World, root: THREE.Group, chunks: Chunk[], detail: 'low' | 'full' = 'full', district: Set<Building> = new Set()): NightValue[] {
  const night: NightValue[] = [];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const based = unit.clone();
  based.translate(0, 0.5, 0);

  // ---- the boxes
  const parts: { b: Building; y: number; w: number; h: number; d: number; color: number; tier: number }[] = [];
  for (const b of w.buildings) {
    // District buildings get kit facades (district.ts); their boxes sit just behind the kit's wall plane.
    const inset = district.has(b) ? DISTRICT_INSET * 2 : 0;
    parts.push({ b, y: b.y, w: b.w - inset, h: b.h, d: b.d - inset, color: b.color, tier: 0 });
    let y = b.y + b.h;
    for (const t of b.tiers ?? []) { parts.push({ b, y, w: t.w, h: t.h, d: t.d, color: b.color + 1, tier: 1 }); y += t.h; }
  }
  const { mat, uniforms } = facadeMaterial();
  night.push(uniforms.uNight);
  const info = new Float32Array(parts.length * 4);
  const wallCol = new Float32Array(parts.length * 3);
  const scale = new Float32Array(parts.length * 3);
  const im = new THREE.InstancedMesh(based.clone(), mat, parts.length);
  parts.forEach((t, i) => {
    q.setFromAxisAngle(up, -t.b.rot);
    m4.compose(p.set(t.b.x, t.y - 0.4, t.b.z), q, s.set(t.w, t.h + 0.4, t.d));
    im.setMatrixAt(i, m4);
    const pal = WALL_COLORS[t.b.kind] ?? WALL_COLORS.office;
    c.set(pal[t.color % pal.length]).toArray(wallCol, i * 3);
    scale.set([t.w, t.h + 0.4, t.d], i * 3);
    info.set([KIND_ID[t.b.kind] ?? 1, t.b.style, Math.abs((t.b.x * 0.013 + t.b.z * 0.007) % 1) + t.tier * 0.013, t.tier], i * 4);
  });
  im.geometry.setAttribute('aInfo', new THREE.InstancedBufferAttribute(info, 4));
  im.geometry.setAttribute('aWall', new THREE.InstancedBufferAttribute(wallCol, 3));
  im.geometry.setAttribute('aScale', new THREE.InstancedBufferAttribute(scale, 3));
  im.castShadow = true;
  im.receiveShadow = true;
  im.computeBoundingSphere();
  root.add(im);

  // ---- instanced trim. Everything is placed in the building's own frame (x along width, z along depth).
  type Item = { b: Building; x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw?: number; tilt?: number; color?: number };
  const layer = (all: Item[], geo: THREE.BufferGeometry, material: THREE.Material, shadow: boolean, range = 1.5) => {
    if (!all.length) return null;
    const e = new THREE.Euler(), lq = new THREE.Quaternion(), off = new THREE.Vector3();
    for (const items of chunked(all, (it) => it.b)) {
      const mesh = new THREE.InstancedMesh(geo, material, items.length);
      items.forEach((it, i) => {
        q.setFromAxisAngle(up, -it.b.rot);
        off.set(it.x, 0, it.z).applyQuaternion(q);
        lq.setFromEuler(e.set(it.tilt ?? 0, it.yaw ?? 0, 0, 'YXZ'));
        m4.compose(p.set(it.b.x + off.x, it.y, it.b.z + off.z), q.clone().multiply(lq), s.set(it.sx, it.sy, it.sz));
        mesh.setMatrixAt(i, m4);
        if (it.color !== undefined) mesh.setColorAt(i, c.set(it.color));
      });
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      root.add(mesh);
      track(chunks, mesh, range);
    }
    return true;
  };
  /** The four faces of a footprint: centre offset, outward yaw and the face's length. */
  const faces = (bw: number, bd: number) => [
    { x: 0, z: bd / 2, yaw: 0, len: bw }, { x: 0, z: -bd / 2, yaw: Math.PI, len: bw },
    { x: bw / 2, z: 0, yaw: Math.PI / 2, len: bd }, { x: -bw / 2, z: 0, yaw: -Math.PI / 2, len: bd },
  ];
  const hash = (a: number, b: number) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };

  const stone: Item[] = [], dark: Item[] = [], awnings: Item[] = [], balconies: Item[] = [], rails: Item[] = [], signs: Item[] = [], plant: Item[] = [], chimneys: Item[] = [], masts: Item[] = [], beacons: Item[] = [];
  const AWNING = [0x7a1f1c, 0x1d4a3a, 0x1c2f55, 0xb8ad94, 0x2a2b2e, 0x8a5a1e];
  const SIGN = [0xff4a5e, 0x3fd0ff, 0xffc247, 0x6dff9a, 0xff7ad1, 0xf2f2f2];
  const rng = mulberry32(99);
  for (const b of w.buildings) {
    const kind = KIND_ID[b.kind] ?? 1;
    const tiersH = b.tiers?.reduce((a, t) => a + t.h, 0) ?? 0;
    const top = b.y + b.h;
    const seed = Math.abs((b.x * 0.013 + b.z * 0.007) % 1);
    if (kind <= 1 && !district.has(b)) {
      // Cornice at the roof line, and a canopy over the pavement on the taller blocks.
      stone.push({ b, x: 0, y: top - 0.12, z: 0, sx: b.w + 0.5, sy: 0.3, sz: b.d + 0.5 });
      let y = top;
      for (const t of b.tiers ?? []) { y += t.h; stone.push({ b, x: 0, y: y - 0.12, z: 0, sx: t.w + 0.4, sy: 0.28, sz: t.d + 0.4 }); }
      if (detail === 'full' && kind === 0 && b.h > 14) dark.push({ b, x: 0, y: b.y + GROUND_H + 0.05, z: 0, sx: b.w + 1.5, sy: 0.22, sz: b.d + 1.5 });
      const groundH = Math.min(GROUND_H, b.h - 1.2);
      if (detail === 'full' && kind === 1 && groundH > 3.2) {
        faces(b.w, b.d).forEach((f, fi) => {
          const nB = Math.max(1, Math.floor(f.len / BAY + 0.5)), bw = f.len / nB;
          for (let k = 0; k < nB; k++) {
            const r = hash(b.x + k * 3.1 + fi * 17.3, b.z + fi);
            const along = -f.len / 2 + (k + 0.5) * bw;
            const ox = Math.cos(f.yaw) * along, oz = -Math.sin(f.yaw) * along;
            if (r < 0.42 && b.kind !== 'station') {
              awnings.push({ b, x: f.x + ox + Math.sin(f.yaw) * 0.62, y: b.y + groundH - 1.28, z: f.z + oz + Math.cos(f.yaw) * 0.62, sx: bw - 0.7, sy: 0.07, sz: 1.35, yaw: f.yaw, tilt: 0.34, color: AWNING[Math.floor(r * 97) % AWNING.length] });
            } else if (r > 0.86 && b.h > 7) {
              signs.push({ b, x: f.x + ox + Math.sin(f.yaw) * 0.55, y: b.y + groundH + 1.9, z: f.z + oz + Math.cos(f.yaw) * 0.55, sx: 0.16, sy: 2.8, sz: 0.85, yaw: f.yaw, color: SIGN[Math.floor(r * 131) % SIGN.length] });
            }
          }
        });
      }
      // Balconies on the stucco apartment blocks.
      if (detail === 'full' && kind === 1 && b.style === 2 && b.h > 9 && b.h < 45) {
        const bodyH = b.h - groundH - 0.95;
        const nF = Math.max(1, Math.floor(bodyH / 3.3 + 0.5)), fh = bodyH / nF;
        faces(b.w, b.d).slice(0, 2).forEach((f) => {
          const nC = Math.max(1, Math.floor(f.len / 2.7 + 0.5)), cw = f.len / nC;
          for (let fl = 0; fl < nF; fl++) for (let k = 0; k < nC; k += 2) {
            if (hash(b.x + k, b.z + fl * 5.3) < 0.2) continue;
            const along = -f.len / 2 + (k + 0.5) * cw;
            const ox = Math.cos(f.yaw) * along, oz = -Math.sin(f.yaw) * along;
            const by = b.y + groundH + fl * fh + 0.78;
            balconies.push({ b, x: f.x + ox + Math.sin(f.yaw) * 0.55, y: by, z: f.z + oz + Math.cos(f.yaw) * 0.55, sx: cw * 0.86, sy: 0.14, sz: 1.1, yaw: f.yaw });
            rails.push({ b, x: f.x + ox + Math.sin(f.yaw) * 1.06, y: by + 0.55, z: f.z + oz + Math.cos(f.yaw) * 1.06, sx: cw * 0.86, sy: 0.95, sz: 0.05, yaw: f.yaw });
          }
        });
      }
    }
    if (b.roof === 'flat' && b.kind !== 'containers') {
      const tw = b.tiers?.length ? b.tiers[b.tiers.length - 1].w : b.w;
      const td = b.tiers?.length ? b.tiers[b.tiers.length - 1].d : b.d;
      const roofY = top + tiersH;
      const n = 1 + Math.floor(rng() * 3);
      for (let k = 0; k < n; k++) {
        const sx = 2 + rng() * 4, sy = 1.6 + rng() * 2, sz = 2 + rng() * 4;
        plant.push({ b, x: (rng() - 0.5) * tw * 0.6, y: roofY + sy / 2, z: (rng() - 0.5) * td * 0.6, sx, sy, sz, color: rng() < 0.5 ? 0x8e9196 : 0x6f7378 });
      }
      if (kind === 0 && b.h + tiersH > 70 && seed > 0.35) {
        const mh = 10 + seed * 16;
        masts.push({ b, x: 0, y: roofY + mh / 2, z: 0, sx: 0.35, sy: mh, sz: 0.35 });
        beacons.push({ b, x: 0, y: roofY + mh + 0.3, z: 0, sx: 0.7, sy: 0.7, sz: 0.7 });
      }
    }
    if (kind === 2 && !district.has(b)) chimneys.push({ b, x: b.w * (seed > 0.5 ? 0.24 : -0.24), y: top + 1.5, z: b.d * 0.12, sx: 0.75, sy: 3.2, sz: 0.75, color: seed > 0.4 ? 0x7a4a3a : 0x8a8680 });
  }
  layer(stone, unit, new THREE.MeshStandardMaterial({ color: 0xa5a29a, roughness: 0.85 }), true, 4);
  layer(dark, unit, new THREE.MeshStandardMaterial({ color: 0x24262a, roughness: 0.5, metalness: 0.5 }), true);
  layer(awnings, unit, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, side: THREE.DoubleSide }), true);
  layer(balconies, unit, new THREE.MeshStandardMaterial({ color: 0xb4b1a8, roughness: 0.85 }), true);
  layer(rails, unit, new THREE.MeshStandardMaterial({ color: 0x1c2228, roughness: 0.15, metalness: 0.3, transparent: true, opacity: 0.55 }), false);
  layer(plant, unit, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.4 }), true, 4);
  layer(chimneys, unit, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }), true, 2.5);
  layer(masts, unit, new THREE.MeshStandardMaterial({ color: 0x9a9da2, roughness: 0.5, metalness: 0.7 }), false, 6);
  const signMat = new MeshStandardNodeMaterial({ color: 0x1a1a1c, emissive: 0xffffff, emissiveIntensity: 0.12, roughness: 0.4 });
  // Instance colour tints the glow, not the (dark) housing: the housing colour is divided back out.
  signMat.colorNode = vec4(materialColor.rgb.div(max(instanceColorNode, vec3(0.02))), 1);
  signMat.emissiveNode = materialEmissive.mul(instanceColorNode);
  const signMesh = layer(signs, unit, signMat, false);
  if (signMesh) {
    night.push({ set value(n: number) { signMat.emissiveIntensity = 0.12 + n * 1.8; }, get value() { return 0; } });
  }
  const beaconMat = new THREE.MeshStandardMaterial({ color: 0x3a0806, emissive: 0xff2a1a, emissiveIntensity: 0.2 });
  if (layer(beacons, new THREE.SphereGeometry(0.5, 8, 6), beaconMat, false, 8)) night.push({ set value(n: number) { beaconMat.emissiveIntensity = 0.2 + n * 6; }, get value() { return 0; } });

  // ---- gable roofs for houses, with a real overhang
  const houses = w.buildings.filter((b) => b.kind === 'house');
  if (houses.length) {
    const prism = new THREE.BufferGeometry();
    const v = [-0.5, 0, -0.5, 0.5, 0, -0.5, 0, 1, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5, 0, 1, 0.5];
    prism.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    prism.setIndex([0, 2, 1, 3, 4, 5, 0, 3, 5, 0, 5, 2, 1, 2, 5, 1, 5, 4, 0, 1, 4, 0, 4, 3]);
    const flat = prism.toNonIndexed();
    flat.computeVertexNormals();
    const roofMat = new MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.82 });
    // Courses of tiles running along the slope (in metres: the instance scale is passed per instance).
    const rs = attribute('aScale', 'vec3') as N;
    const vRoof = varying(positionGeometry.mul(rs));
    roofMat.colorNode = Fn(() => {
      const fade = smoothstep(0.12, 0.02, fwidth(vRoof.y));
      const course = fract(vRoof.y.div(0.24));
      const tile = fract(vRoof.z.div(0.3).add(mod(floor(vRoof.y.div(0.24)), 2).mul(0.5)));
      const hsh = fract(sin(dot(floor(vec2(vRoof.z.div(0.3), vRoof.y.div(0.24))), vec2(127.1, 311.7))).mul(43758.5453));
      const k = hsh.mul(0.3).add(0.82).mul(float(1).sub(smoothstep(0.8, 1, course).mul(0.3))).mul(float(1).sub(step(0.94, tile).mul(0.15)));
      return vec4(materialColor.rgb.mul(mix(1, k, fade)), 1);
    })();
    const roofs = new THREE.InstancedMesh(flat, roofMat, houses.length);
    const roofScale = new Float32Array(houses.length * 3);
    const roofCols = [0x74382c, 0x44474c, 0x574033, 0x7c5136, 0x3b4755];
    houses.forEach((b, i) => {
      q.setFromAxisAngle(up, -b.rot);
      m4.compose(p.set(b.x, b.y + b.h - 0.05, b.z), q, s.set(b.w + 1.0, 2.7, b.d + 0.9));
      roofs.setMatrixAt(i, m4);
      roofs.setColorAt(i, c.set(roofCols[(b.color + b.style) % roofCols.length]));
      roofScale.set([b.w + 1.0, 2.7, b.d + 0.9], i * 3);
    });
    flat.setAttribute('aScale', new THREE.InstancedBufferAttribute(roofScale, 3));
    roofs.castShadow = true;
    roofs.receiveShadow = true;
    roofs.computeBoundingSphere();
    root.add(roofs);
  }
  return night;
}
