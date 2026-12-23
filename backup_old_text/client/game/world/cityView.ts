// Builds every static mesh of the city from the shared world description: terrain, water, roads,
// sidewalks, junctions, bridges, tunnels, rails, buildings (instanced, procedural facades), lots
// and props (instanced). Heavy geometry is instanced or merged to keep draw calls low.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getWorld, TUNNEL_HEIGHT, type World, type Building, type Prop } from '../../../shared/maps/world';
import { CELL, HALF, N, Surface, WATER_Y, zoneAt, baseTerrain } from '../../../shared/maps/terrain';
import { BRIDGE, TUNNEL, type Road } from '../../../shared/maps/roads';
import { mulberry32, fbm } from '../../../shared/math/rng';
import { roadTexture, junctionTexture, paversTexture, noiseTexture, normalTexture, signTexture, billboardTexture, softParticle, corrugatedTexture, parkingTexture } from '../rendering/textures';
import { lowDetailCarGeometry } from '../vehicles/carModel';
import { loadPropModels } from '../assets/props';
import { buildBuildings } from './buildings';
import { districtBuildings, loadDistrict } from './district';
import { leafTexture } from '../rendering/textures';
import { chunked, cull, track, type Chunk } from './instancing';
import { groundMaterial, type GroundUniforms } from './groundShader';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { Fn, positionLocal, hash, instanceIndex, max, sin, cos, vec3, uniform } from 'three/tsl';

/** Wind for vegetation: time, strength (calm 1, storm ~2.5) and gustiness, shared by every tree. */
export const WIND = { time: uniform(0), strength: uniform(1), gust: uniform(0.2) };

/** Wetness shared by every ground material in the city. */
const GROUND: GroundUniforms = { wet: { value: 0 } };
import type { PresetConfig } from '../rendering/renderer';

export interface CityView {
  root: THREE.Group;
  setNight(n: number): void;
  setWet(w: number): void;
  update(t: number, camPos: THREE.Vector3): void;
  stats: { meshes: number; instances: number };
}

const LANES: Record<string, number> = { street: 2, avenue: 4, highway: 4, mountain: 2, coastal: 2, residential: 2 };

// ------------------------------------------------------------------ terrain

function buildTerrain(w: World, step: number, root: THREE.Group) {
  const chunkCells = 64; // 128 m chunks
  const mat = groundMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, normalMap: normalTexture(4, 3, 16) }, 'terrain', GROUND, 0.35);
  mat.normalScale.set(0.35, 0.35);
  // World-space detail UVs.
  const grass = new THREE.Color(0x4d6a2c), grass2 = new THREE.Color(0x6a7a36), rock = new THREE.Color(0x6e6a63), sand = new THREE.Color(0xc9b58a);
  const dirt = new THREE.Color(0x6b5236), concrete = new THREE.Color(0x77777a), wet = new THREE.Color(0x3c4a3a), snow = new THREE.Color(0xe8edf2);
  const tmp = new THREE.Color();
  for (let cz = 0; cz < N - 1; cz += chunkCells) for (let cx = 0; cx < N - 1; cx += chunkCells) {
    const nx = Math.min(chunkCells, N - 1 - cx) / step + 1;
    const nz = Math.min(chunkCells, N - 1 - cz) / step + 1;
    const pos = new Float32Array(nx * nz * 3);
    const col = new Float32Array(nx * nz * 3);
    const uv = new Float32Array(nx * nz * 2);
    const hole = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const gx = cx + i * step, gz = cz + j * step;
      const k = gx + gz * N;
      const x = -HALF + gx * CELL, z = -HALF + gz * CELL;
      const y = w.visual[k];
      const v = i + j * nx;
      pos.set([x, y, z], v * 3);
      uv.set([x / 9, z / 9], v * 2);
      const ty = w.tunnelY[k];
      if (!Number.isNaN(ty) && y < ty + TUNNEL_HEIGHT + 3) hole[v] = 1;
      const surf = w.surface[k] as Surface;
      const n = fbm(x / 60, z / 60, 3, 2);
      switch (surf) {
        case Surface.Rock: tmp.copy(rock).lerp(dirt, n * 0.4); break;
        case Surface.Sand: tmp.copy(sand).lerp(wet, Math.max(0, 1.4 - y) * 0.3); break;
        case Surface.Dirt: tmp.copy(dirt).lerp(grass, n * 0.5); break;
        case Surface.Concrete: tmp.copy(concrete).multiplyScalar(0.85 + n * 0.25); break;
        case Surface.Water: tmp.copy(wet); break;
        case Surface.Road: tmp.copy(concrete).multiplyScalar(0.6); break;
        default: tmp.copy(grass).lerp(grass2, n);
      }
      if (y > 95) tmp.lerp(snow, Math.min(1, (y - 95) / 25));
      col.set([tmp.r, tmp.g, tmp.b], v * 3);
    }
    const idx: number[] = [];
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = i + j * nx, b = a + 1, c = a + nx, d = c + 1;
      if (hole[a] || hole[b] || hole[c] || hole[d]) continue;
      idx.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    m.name = 'terrain';
    root.add(m);
  }
  // Distant hills beyond the playable area (north, east and west) and open sea to the south.
  const ring = new THREE.RingGeometry(1150, 5200, 96, 6);
  ring.rotateX(-Math.PI / 2);
  const p = ring.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    const r = Math.hypot(x, z);
    const north = Math.max(0, -z / r);
    const side = Math.abs(x / r);
    const southSea = z > 700 ? 0 : 1;
    const h = (40 + 340 * fbm(x / 900, z / 900, 4, 31)) * Math.min(1, (r - 1150) / 500) * Math.max(north * 1.2, side * 0.8) * southSea;
    p.setY(i, h - (southSea ? 0 : 30));
  }
  ring.computeVertexNormals();
  const far = new THREE.Mesh(ring, new THREE.MeshStandardMaterial({ color: 0x3c4c36, roughness: 1 }));
  root.add(far);
}

function buildWater(root: THREE.Group) {
  const n = normalTexture(77, 4, 16);
  n.repeat.set(220, 220);
  const mat = new THREE.MeshStandardMaterial({ color: 0x0b3442, roughness: 0.06, metalness: 0.15, normalMap: n, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.3 });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(12000, 12000), mat);
  water.rotation.x = -Math.PI / 2;
  water.position.y = WATER_Y - 0.05;
  water.receiveShadow = true;
  root.add(water);
  return n;
}

// ------------------------------------------------------------------ roads

function ribbon(r: Road, from: number, to: number, off0: number, off1: number, yOff: number, vScale: number, closedWrap: boolean, yFn?: (x: number, z: number, i: number) => number) {
  const n = r.x.length;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  let count = 0;
  for (let k = from; k <= to; k++) {
    const i = closedWrap ? k % n : k;
    const ip = closedWrap ? (i - 1 + n) % n : Math.max(0, i - 1);
    const inx = closedWrap ? (i + 1) % n : Math.min(n - 1, i + 1);
    let dx = r.x[inx] - r.x[ip], dz = r.z[inx] - r.z[ip];
    const L = Math.hypot(dx, dz) || 1;
    dx /= L; dz /= L;
    const rx = -dz, rz = dx;
    const s = closedWrap && k >= n ? r.s[i] + r.length : r.s[i];
    for (const off of [off0, off1]) {
      const x = r.x[i] + rx * off, z = r.z[i] + rz * off;
      const y = (yFn ? yFn(x, z, i) : r.y[i]) + yOff;
      pos.push(x, y, z);
      uv.push(off === off0 ? 0 : 1, s / vScale);
    }
    if (count > 0) {
      const a = (count - 1) * 2, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, b, c, b, d, c); // counter-clockwise seen from above
    }
    count++;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Runs of consecutive segment indices where pred(i) holds. */
function runs(n: number, pred: (i: number) => boolean): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i < n; i++) {
    if (pred(i)) { if (start < 0) start = i; } else if (start >= 0) { out.push([start, i]); start = -1; }
  }
  if (start >= 0) out.push([start, n - 1]);
  return out;
}

function buildRoads(w: World, root: THREE.Group) {
  const byKind = new Map<string, THREE.BufferGeometry[]>();
  const walks: THREE.BufferGeometry[] = [];
  const curbs: THREE.BufferGeometry[] = [];
  const decks: THREE.BufferGeometry[] = [];
  const nearJunction = (x: number, z: number, pad: number) => w.intersections.some((f) => Math.abs(f.x - x) < f.size / 2 + pad && Math.abs(f.z - z) < f.size / 2 + pad);
  for (const r of w.roads) {
    const n = r.x.length;
    const key = `${r.kind}`;
    const list = byKind.get(key) ?? [];
    byKind.set(key, list);
    const last = r.closed ? n : n - 1;
    list.push(ribbon(r, 0, last, -r.width / 2, r.width / 2, 0.06, 32, r.closed));
    // Sidewalks and kerbs, broken at junctions.
    if (r.sidewalks) {
      for (const side of [-1, 1]) {
        const inside = (i: number) => {
          const ii = i % n;
          const dx = (r.x[Math.min(n - 1, ii + 1)] - r.x[Math.max(0, ii - 1)]), dz = (r.z[Math.min(n - 1, ii + 1)] - r.z[Math.max(0, ii - 1)]);
          const L = Math.hypot(dx, dz) || 1;
          const off = side * (r.width / 2 + 2);
          const x = r.x[ii] + (-dz / L) * off, z = r.z[ii] + (dx / L) * off;
          return !nearJunction(x, z, 1.5) && !(r.flags[ii] & BRIDGE);
        };
        for (const [a, b] of runs(last + 1, inside)) {
          if (b - a < 1) continue;
          const o0 = side < 0 ? -r.width / 2 - 4.2 : r.width / 2 + 0.25;
          const o1 = side < 0 ? -r.width / 2 - 0.25 : r.width / 2 + 4.2;
          walks.push(ribbon(r, a, b, o0, o1, 0.11, 4, r.closed));
          const c0 = side < 0 ? -r.width / 2 - 0.25 : r.width / 2;
          const c1 = side < 0 ? -r.width / 2 : r.width / 2 + 0.25;
          curbs.push(ribbon(r, a, b, c0, c1, 0.13, 1, r.closed));
        }
      }
    }
    // Bridge decks (underside slab).
    for (const [a, b] of runs(n, (i) => (r.flags[i] & BRIDGE) !== 0)) {
      const top = ribbon(r, Math.max(0, a - 1), Math.min(n - 1, b + 1), -r.width / 2 - 1.1, r.width / 2 + 1.1, -0.05, 8, false);
      const under = ribbon(r, Math.max(0, a - 1), Math.min(n - 1, b + 1), r.width / 2 + 1.1, -r.width / 2 - 1.1, -1.5, 8, false);
      const side1 = ribbon(r, Math.max(0, a - 1), Math.min(n - 1, b + 1), r.width / 2 + 1.1, r.width / 2 + 1.1, 0, 8, false);
      void side1;
      decks.push(top, under);
    }
  }
  for (const [kind, list] of byKind) {
    const geo = mergeGeometries(list);
    const tex = roadTexture(kind, LANES[kind] ?? 2, w.roads.find((r) => r.kind === kind)!.width);
    const mat = groundMaterial({ map: tex, roughness: 0.88, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }, 'asphalt', GROUND);
    const m = new THREE.Mesh(geo, mat);
    m.receiveShadow = true;
    m.name = `road:${kind}`;
    root.add(m);
  }
  if (walks.length) {
    const pav = paversTexture();
    const m = new THREE.Mesh(mergeGeometries(walks), groundMaterial({ map: pav, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }, 'paving', GROUND, 0.6));
    m.receiveShadow = true;
    root.add(m);
    const k = new THREE.Mesh(mergeGeometries(curbs), groundMaterial({ color: 0x9b9994, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }, 'concrete', GROUND, 0));
    k.receiveShadow = true;
    root.add(k);
  }
  if (decks.length) {
    const d = new THREE.Mesh(mergeGeometries(decks), new THREE.MeshStandardMaterial({ color: 0x8c8a85, roughness: 0.85, side: THREE.DoubleSide, map: noiseTexture(9, 0.6) }));
    d.castShadow = true;
    d.receiveShadow = true;
    root.add(d);
  }
  // Junction patches cover crossing lane markings.
  const jGeo: THREE.BufferGeometry[] = [];
  for (const f of w.intersections) {
    const s = f.size + 0.5;
    const g = new THREE.PlaneGeometry(s, s);
    g.rotateX(-Math.PI / 2);
    const r = w.roads.find((x) => x.id === f.roads[0])!;
    const hit = w.roadIndex.nearest(f.x, f.z, (x) => x === r);
    let yaw = 0;
    if (hit) {
      const j = (hit.seg + 1) % r.x.length;
      yaw = Math.atan2(r.x[j] - r.x[hit.seg], r.z[j] - r.z[hit.seg]);
    }
    g.rotateY(yaw);
    g.translate(f.x, w.heightAt(f.x, f.z) + 0.09, f.z);
    jGeo.push(g);
  }
  if (jGeo.length) {
    const m = new THREE.Mesh(mergeGeometries(jGeo), groundMaterial({ map: junctionTexture(), roughness: 0.88, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }, 'asphalt', GROUND));
    m.receiveShadow = true;
    root.add(m);
  }
}

// ------------------------------------------------------------------ bridges, tunnels, rails

function buildStructures(w: World, root: THREE.Group, rng: () => number) {
  const concrete = new THREE.MeshStandardMaterial({ color: 0x9a9893, roughness: 0.85, map: noiseTexture(5, 0.7) });
  const pillars: THREE.BufferGeometry[] = [];
  const towers: THREE.BufferGeometry[] = [];
  const cables: THREE.BufferGeometry[] = [];
  for (const r of w.roads) {
    const n = r.x.length;
    for (const [a, b] of runs(n, (i) => (r.flags[i] & BRIDGE) !== 0)) {
      const spanLen = r.s[Math.min(n - 1, b)] - r.s[a];
      for (let i = a; i <= b; i += 5) {
        const ground = baseTerrain(r.x[i], r.z[i]);
        const h = r.y[i] - 1.5 - ground + 2;
        if (h < 1) continue;
        const dx = r.x[Math.min(n - 1, i + 1)] - r.x[i], dz = r.z[Math.min(n - 1, i + 1)] - r.z[i];
        const yaw = Math.atan2(dx, dz);
        const g = new THREE.BoxGeometry(r.width * 0.8, h, 2.2);
        g.translate(0, ground - 2 + h / 2, 0);
        g.rotateY(yaw);
        g.translate(r.x[i], 0, r.z[i]);
        pillars.push(g);
      }
      if (spanLen > 250) {
        // Cable-stayed landmark: two towers with fanned stays.
        for (const f of [0.3, 0.7]) {
          const i = Math.round(a + (b - a) * f);
          const dx = r.x[i + 1] - r.x[i], dz = r.z[i + 1] - r.z[i];
          const L = Math.hypot(dx, dz) || 1;
          const rx = -dz / L, rz = dx / L;
          const top = r.y[i] + 48;
          for (const sd of [-1, 1]) {
            const g = new THREE.BoxGeometry(1.6, top - r.y[i] + 10, 1.6);
            g.translate(r.x[i] + rx * sd * (r.width / 2 + 2), r.y[i] - 10 + (top - r.y[i] + 10) / 2, r.z[i] + rz * sd * (r.width / 2 + 2));
            towers.push(g);
            for (let k = 1; k <= 7; k++) for (const dir of [-1, 1]) {
              const j = Math.max(a, Math.min(b, i + dir * k * 4));
              const p0 = new THREE.Vector3(r.x[i] + rx * sd * (r.width / 2 + 2), top - 2 - k * 1.2, r.z[i] + rz * sd * (r.width / 2 + 2));
              const p1 = new THREE.Vector3(r.x[j] + rx * sd * (r.width / 2 + 0.9), r.y[j] + 0.6, r.z[j] + rz * sd * (r.width / 2 + 0.9));
              const tube = new THREE.TubeGeometry(new THREE.LineCurve3(p0, p1), 1, 0.09, 4);
              cables.push(tube);
            }
          }
          const beam = new THREE.BoxGeometry(r.width + 6, 2, 2);
          beam.rotateY(Math.atan2(dx, dz));
          beam.translate(r.x[i], top - 1, r.z[i]);
          towers.push(beam);
        }
      }
    }
  }
  const add = (list: THREE.BufferGeometry[], mat: THREE.Material, shadow = true) => {
    if (!list.length) return;
    const m = new THREE.Mesh(mergeGeometries(list.map((g) => (g.index ? g.toNonIndexed() : g))), mat);
    m.castShadow = shadow;
    m.receiveShadow = true;
    root.add(m);
  };
  add(pillars, concrete);
  add(towers, new THREE.MeshStandardMaterial({ color: 0xd8d6d0, roughness: 0.6 }));
  add(cables, new THREE.MeshStandardMaterial({ color: 0xf0f0f0, roughness: 0.3, metalness: 0.6 }), false);

  // Tunnels: arched concrete tube + portals + ceiling lamps.
  const tubes: THREE.BufferGeometry[] = [];
  const portals: THREE.BufferGeometry[] = [];
  const lamps: THREE.Matrix4[] = [];
  for (const r of w.roads) {
    const n = r.x.length;
    for (const [a, b] of runs(n, (i) => (r.flags[i] & TUNNEL) !== 0)) {
      const half = r.width / 2 + 1;
      const prof: [number, number][] = [[-half, -0.2], [-half, 4.2]];
      for (let k = 1; k < 8; k++) { const t = (k / 8) * Math.PI; prof.push([-Math.cos(t) * half, 4.2 + Math.sin(t) * (TUNNEL_HEIGHT - 4.2)]); }
      prof.push([half, 4.2], [half, -0.2]);
      const i0 = Math.max(0, a - 1), i1 = Math.min(n - 1, b + 1);
      const pos: number[] = [], idx: number[] = [];
      for (let i = i0; i <= i1; i++) {
        const dx = r.x[Math.min(n - 1, i + 1)] - r.x[Math.max(0, i - 1)], dz = r.z[Math.min(n - 1, i + 1)] - r.z[Math.max(0, i - 1)];
        const L = Math.hypot(dx, dz) || 1;
        const rx = -dz / L, rz = dx / L;
        for (const [o, h] of prof) pos.push(r.x[i] + rx * o, r.y[i] + h, r.z[i] + rz * o);
        if ((i - i0) % 2 === 0) {
          const m = new THREE.Matrix4().makeRotationY(Math.atan2(dx, dz));
          m.setPosition(r.x[i], r.y[i] + TUNNEL_HEIGHT - 0.15, r.z[i]);
          lamps.push(m);
        }
      }
      const P = prof.length;
      for (let i = 0; i < i1 - i0; i++) for (let k = 0; k < P - 1; k++) {
        const A = i * P + k, B = A + 1, C = A + P, D = C + 1;
        idx.push(A, B, C, B, D, C);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      tubes.push(g.index ? g.toNonIndexed() : g);
      // Portals at both ends.
      for (const end of [i0, i1]) {
        const nb = end === i0 ? Math.min(n - 1, end + 1) : Math.max(0, end - 1);
        const dx = r.x[nb] - r.x[end], dz = r.z[nb] - r.z[end];
        const yaw = Math.atan2(dx, dz);
        const shape = new THREE.Shape();
        shape.moveTo(-18, -3); shape.lineTo(18, -3); shape.lineTo(18, 16); shape.lineTo(-18, 16); shape.lineTo(-18, -3);
        const holeP = new THREE.Path();
        holeP.moveTo(prof[0][0], prof[0][1]);
        for (const [o, h] of prof) holeP.lineTo(o, h);
        shape.holes.push(holeP);
        const pg = new THREE.ExtrudeGeometry(shape, { depth: 2.5, bevelEnabled: false });
        pg.translate(0, 0, -1.25);
        pg.rotateY(yaw);
        pg.translate(r.x[end], r.y[end], r.z[end]);
        portals.push(pg.index ? pg.toNonIndexed() : pg);
      }
    }
  }
  if (tubes.length) {
    const tm = new THREE.Mesh(mergeGeometries(tubes), new THREE.MeshStandardMaterial({ color: 0x8b8a86, roughness: 0.9, side: THREE.DoubleSide }));
    tm.receiveShadow = true;
    tm.castShadow = true;
    root.add(tm);
    add(portals, concrete);
    const lampMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.1, 3), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffd9a0, emissiveIntensity: 2.2 }), lamps.length);
    lamps.forEach((m, i) => lampMesh.setMatrixAt(i, m));
    root.add(lampMesh);
  }

  // Guard rails (metal) and bridge parapets (concrete).
  const metal: THREE.Matrix4[] = [], walls: THREE.Matrix4[] = [], posts: THREE.Matrix4[] = [];
  for (const rl of w.rails) {
    if (rl.tunnel) continue;
    const dx = rl.x1 - rl.x0, dz = rl.z1 - rl.z0;
    const L = Math.hypot(dx, dz);
    const yaw = Math.atan2(dx, dz);
    const y = (rl.y0 + rl.y1) / 2;
    const pitch = Math.atan2(rl.y1 - rl.y0, L);
    const m = new THREE.Matrix4().compose(new THREE.Vector3((rl.x0 + rl.x1) / 2, y + (rl.bridge ? 0.5 : 0.62), (rl.z0 + rl.z1) / 2), new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, yaw, 0, 'YXZ')), new THREE.Vector3(1, 1, L + 0.05));
    (rl.bridge ? walls : metal).push(m);
    if (!rl.bridge) posts.push(new THREE.Matrix4().makeTranslation(rl.x0, rl.y0 + 0.35, rl.z0));
  }
  const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[], shadow = false) => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((m, i) => im.setMatrixAt(i, m));
    im.castShadow = shadow;
    im.receiveShadow = true;
    root.add(im);
  };
  inst(new THREE.BoxGeometry(0.12, 0.32, 1), new THREE.MeshStandardMaterial({ color: 0xc4c7cc, roughness: 0.35, metalness: 0.85 }), metal);
  inst(new THREE.BoxGeometry(0.1, 0.75, 0.1), new THREE.MeshStandardMaterial({ color: 0x6d6f73, roughness: 0.6, metalness: 0.6 }), posts);
  inst(new THREE.BoxGeometry(0.45, 1.0, 1), concrete, walls, true);
  void rng;
}

// ------------------------------------------------------------------ buildings

// ------------------------------------------------------------------ lots

function buildLots(w: World, root: THREE.Group) {
  for (const lot of w.lots) {
    let mat: THREE.Material;
    if (lot.kind === 'parking') {
      const t = parkingTexture().clone();
      t.needsUpdate = true;
      t.repeat.set(lot.w / 24, lot.d / 18);
      mat = groundMaterial({ map: t, roughness: 0.9 }, 'asphalt', GROUND);
    } else if (lot.kind === 'park') mat = groundMaterial({ color: 0x4d6a2c, roughness: 1 }, 'terrain', GROUND, 0.3);
    else mat = groundMaterial({ map: paversTexture(), roughness: 0.85 }, 'paving', GROUND, 0.6);
    (mat as THREE.MeshStandardMaterial).polygonOffset = true;
    (mat as THREE.MeshStandardMaterial).polygonOffsetFactor = -1;
    const g = new THREE.PlaneGeometry(lot.w, lot.d);
    g.rotateX(-Math.PI / 2);
    if (lot.kind !== 'parking') {
      const uv = g.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * lot.w / 6, uv.getY(i) * lot.d / 6);
    }
    const m = new THREE.Mesh(g, mat);
    m.position.set(lot.x, lot.y + 0.1, lot.z);
    m.receiveShadow = true;
    root.add(m);
    if (lot.kind === 'park') {
      // Paths and a fountain.
      const pathMat = new THREE.MeshStandardMaterial({ map: paversTexture(), roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2 });
      for (const rot of [0, Math.PI / 2]) {
        const pg = new THREE.PlaneGeometry(4, Math.max(lot.w, lot.d));
        pg.rotateX(-Math.PI / 2);
        pg.rotateY(rot);
        const pm = new THREE.Mesh(pg, pathMat);
        pm.position.set(lot.x, lot.y + 0.12, lot.z);
        root.add(pm);
      }
      const basin = new THREE.Mesh(new THREE.CylinderGeometry(7, 7.4, 0.8, 32), new THREE.MeshStandardMaterial({ color: 0xb8b4aa, roughness: 0.7 }));
      basin.position.set(lot.x, lot.y + 0.4, lot.z);
      const water = new THREE.Mesh(new THREE.CircleGeometry(6.6, 32), new THREE.MeshStandardMaterial({ color: 0x1d5a70, roughness: 0.05, metalness: 0.2 }));
      water.rotation.x = -Math.PI / 2;
      water.position.set(lot.x, lot.y + 0.75, lot.z);
      const spout = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.8, 3, 12), basin.material);
      spout.position.set(lot.x, lot.y + 1.5, lot.z);
      root.add(basin, water, spout);
    }
  }
}

// ------------------------------------------------------------------ props

function mergedProp(parts: [THREE.BufferGeometry, number][]): THREE.BufferGeometry {
  const list = parts.map(([g, color]) => {
    const n = g.index ? g.toNonIndexed() : g;
    const c = new THREE.Color(color);
    const cols = new Float32Array(n.attributes.position.count * 3);
    for (let i = 0; i < cols.length; i += 3) { cols[i] = c.r; cols[i + 1] = c.g; cols[i + 2] = c.b; }
    n.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    if (!n.attributes.uv) n.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n.attributes.position.count * 2), 2));
    return n;
  });
  return mergeGeometries(list);
}

const tg = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { g.translate(x, y, z); return g; };

/**
 * A tree crown: a cluster of lumpy blobs shaded as one soft volume. Normals point away from the
 * crown's centre rather than from each facet, so the crown catches light like a mass of leaves
 * instead of a pile of polyhedra, and vertex colours darken the underside and interior.
 */
function foliage(seed: number, r: number, y: number, n: number, color = 0xffffff) {
  const rng = mulberry32(seed);
  const parts: THREE.BufferGeometry[] = [];
  const base = new THREE.Color(color);
  const centre = new THREE.Vector3(0, y, 0), v = new THREE.Vector3(), nv = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const br = r * (0.5 + rng() * 0.38);
    const g = new THREE.IcosahedronGeometry(br, 1);
    const a = rng() * Math.PI * 2, d = i === 0 ? 0 : r * (0.35 + rng() * 0.5);
    const off = new THREE.Vector3(Math.cos(a) * d, y + (rng() - 0.35) * r * 0.9, Math.sin(a) * d);
    const p = g.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(p.count * 3), nors = new Float32Array(p.count * 3);
    const tone = 0.82 + rng() * 0.36;
    for (let k = 0; k < p.count; k++) {
      v.fromBufferAttribute(p, k);
      // Lumps keyed on direction so coincident vertices move together and the surface stays closed.
      const lump = 1 + 0.22 * Math.sin(v.x * 5.1 / br + seed) * Math.cos(v.y * 4.3 / br + i) + 0.12 * Math.sin(v.z * 7.7 / br + i * 2.1);
      v.multiplyScalar(lump);
      v.y *= 0.82;
      v.add(off);
      p.setXYZ(k, v.x, v.y, v.z);
      nv.copy(v).sub(centre).normalize().lerp(v.clone().sub(off).normalize(), 0.35).normalize();
      nors.set([nv.x, nv.y, nv.z], k * 3);
      const height = THREE.MathUtils.clamp((v.y - (y - r)) / (2 * r), 0, 1);
      const shade = (0.5 + 0.62 * height) * tone;
      cols.set([base.r * shade, base.g * shade * (0.96 + 0.08 * height), base.b * shade * 0.9], k * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nors, 3));
    parts.push(g);
  }
  return mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)));
}

/** Attach colours to a geometry, darkening towards the given height so the base of a prop sits in shade. */
function tinted(g: THREE.BufferGeometry, color: number, y0 = 0, y1 = 0, dark = 1) {
  const n = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(color);
  const p = n.attributes.position as THREE.BufferAttribute;
  const cols = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const k = y1 > y0 ? dark + (1 - dark) * THREE.MathUtils.clamp((p.getY(i) - y0) / (y1 - y0), 0, 1) : 1;
    cols.set([c.r * k, c.g * k, c.b * k], i * 3);
  }
  n.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  if (!n.attributes.uv) n.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.count * 2), 2));
  return n;
}

function buildProps(w: World, root: THREE.Group, chunks: Chunk[]) {
  const byKind = new Map<string, Prop[]>();
  for (const p of w.props) {
    const key = p.kind === 'sign' ? `sign:${p.v}` : p.kind === 'tree' || p.kind === 'rock' || p.kind === 'billboard' ? `${p.kind}:${p.v % 3}` : p.kind;
    const l = byKind.get(key) ?? [];
    l.push(p);
    byKind.set(key, l);
  }
  const vc = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.1 });
  const vcMetal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.7 });
  const wind = { value: 0 };
  const leaves = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9, map: leafTexture(), alphaTest: 0.5, side: THREE.DoubleSide });
  // Wind: crowns sway and shiver, more the higher above the trunk they are, harder in storms.
  leaves.positionNode = Fn(() => {
    const t = WIND.time, p = positionLocal;
    const ph = hash(instanceIndex).mul(40);
    const sway = max(0, p.y.sub(1.8)).mul(0.014).mul(WIND.strength);
    const gust = sin(t.mul(0.35).add(ph.mul(0.05))).mul(0.5).add(0.5).mul(WIND.gust).add(1);
    const dx = sin(t.mul(1.2).add(ph)).add(sin(t.mul(3.3).add(p.y.mul(1.9)).add(p.z.mul(2.3)).add(ph)).mul(0.35)).mul(sway).mul(gust);
    const dz = cos(t.mul(0.95).add(ph.mul(1.3))).add(sin(t.mul(2.9).add(p.x.mul(2.1)).add(ph)).mul(0.35)).mul(sway).mul(gust);
    return p.add(vec3(dx, 0, dz));
  })();
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), pv = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();
  const night: { lamp: THREE.MeshStandardMaterial; pools: THREE.InstancedMesh | null; signals: THREE.MeshStandardMaterial[]; signalMeshes: { mesh: THREE.InstancedMesh; color: number; phase: number[] }[]; wind: { value: number } } = {
    lamp: new THREE.MeshStandardMaterial({ color: 0xfff6e0, emissive: 0xffd8a0, emissiveIntensity: 0.2 }), pools: null, signals: [], signalMeshes: [], wind,
  };
  const place = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], list: Prop[], opts: { shadow?: boolean; color?: (p: Prop, i: number) => number | null; yOff?: number; scaleY?: (p: Prop) => number; single?: boolean; range?: number; receive?: boolean } = {}) => {
    const indexed = list.map((p, i) => ({ p, i }));
    const groups = opts.single ? [indexed] : chunked(indexed, (t) => t.p);
    let first: THREE.InstancedMesh | null = null;
    for (const group of groups) {
      const im = new THREE.InstancedMesh(geo, mat, group.length);
      group.forEach(({ p, i }, k) => {
        q.setFromAxisAngle(up, p.rot);
        m4.compose(pv.set(p.x, p.y + (opts.yOff ?? 0), p.z), q, s.set(p.s, p.s * (opts.scaleY?.(p) ?? 1), p.s));
        im.setMatrixAt(k, m4);
        const col = opts.color?.(p, i);
        if (col !== undefined && col !== null) im.setColorAt(k, c.set(col));
      });
      im.castShadow = opts.shadow ?? true;
      im.receiveShadow = opts.receive ?? true;
      root.add(im);
      if (opts.single) im.computeBoundingSphere(); else track(chunks, im, opts.range ?? 1);
      first ??= im;
    }
    return first!;
  };

  // Streetlights.
  const lights = byKind.get('streetlight') ?? [];
  if (lights.length) {
    const pole = mergedProp([
      [new THREE.CylinderGeometry(0.08, 0.12, 8, 8).translate(0, 4, 0), 0x55585d],
      [new THREE.BoxGeometry(0.08, 0.08, 2.4).translate(0, 7.9, -1.1), 0x55585d],
      [new THREE.CylinderGeometry(0.22, 0.25, 0.4, 8).translate(0, 0.2, 0), 0x45474b],
    ]);
    place(pole, vcMetal, lights);
    place(tg(new THREE.BoxGeometry(0.4, 0.14, 0.75), 0, 7.82, -2.2), night.lamp, lights, { shadow: false });
    // Pools of light on the road (night only).
    const poolMat = new THREE.MeshBasicMaterial({ map: softParticle(), color: 0xffc88a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6 });
    const pg = new THREE.PlaneGeometry(11, 11);
    pg.rotateX(-Math.PI / 2);
    pg.translate(0, 0.2, -2.4);
    night.pools = place(pg, poolMat, lights, { shadow: false });
  }
  // Traffic lights with three lamp layers whose colours cycle.
  const signals = byKind.get('trafficlight') ?? [];
  if (signals.length) {
    const pole = mergedProp([
      [new THREE.CylinderGeometry(0.1, 0.12, 6, 8).translate(0, 3, 0), 0x2f3236],
      [new THREE.BoxGeometry(0.1, 0.1, 4.5).translate(0, 5.9, -2.2), 0x2f3236],
      [new THREE.BoxGeometry(0.4, 1.2, 0.35).translate(0, 5.3, -4.1), 0x1a1b1d],
    ]);
    place(pole, vcMetal, signals);
    const lampColors = [0xff2a1a, 0xffb21a, 0x2aff6a];
    lampColors.forEach((col, k) => {
      const mat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: col, emissiveIntensity: 1.6 });
      const g = new THREE.SphereGeometry(0.13, 10, 8);
      g.translate(0, 5.68 - k * 0.38, -3.92);
      const im = place(g, mat, signals, { shadow: false, color: () => 0xffffff, single: true });
      night.signals.push(mat);
      night.signalMeshes.push({ mesh: im, color: k, phase: signals.map((p) => p.v) });
    });
  }
  // Trees: a tapered trunk that forks into limbs under a soft crown.
  for (let v = 0; v < 3; v++) {
    const list = byKind.get(`tree:${v}`) ?? [];
    if (!list.length) continue;
    const th = 3.4 + v * 0.5;
    const limbs: THREE.BufferGeometry[] = [tinted(new THREE.CylinderGeometry(0.13, 0.27, th, 7).translate(0, th / 2, 0), 0x4d3b2c, 0, th, 0.75)];
    for (let k = 0; k < 3; k++) {
      const limb = new THREE.CylinderGeometry(0.05, 0.11, 2.1, 5).translate(0, 1.05, 0);
      limb.rotateZ(0.55 + k * 0.08);
      limb.rotateY((k / 3) * Math.PI * 2 + v);
      limb.translate(0, th - 0.5, 0);
      limbs.push(tinted(limb, 0x4d3b2c));
    }
    place(mergeGeometries(limbs), vc, list, { range: 1.6 });
    const crown = foliage(300 + v, 2.3 + v * 0.3, th + 1.5 + v * 0.3, 7);
        const greens = [0x3f5c2a, 0x4c6830, 0x36522a, 0x586a34, 0x44603a];
    place(crown, leaves, list, { color: (_p, i) => greens[(i * 7 + v) % greens.length], receive: false, range: 1.6 });
  }
  const pines = byKind.get('pine') ?? [];
  if (pines.length) {
    const tiers: THREE.BufferGeometry[] = [tinted(new THREE.CylinderGeometry(0.12, 0.24, 3.2, 6).translate(0, 1.6, 0), 0x46362a)];
    for (let k = 0; k < 6; k++) {
      const r = 2.7 - k * 0.4, h = 2.6 - k * 0.18, y0 = 1.9 + k * 1.25;
      const cone = new THREE.ConeGeometry(r, h, 9, 2).translate(0, y0 + h / 2, 0);
      const p = cone.attributes.position as THREE.BufferAttribute;
      // Ragged skirts: alternate rim vertices droop and pull in.
      for (let i = 0; i < p.count; i++) if (p.getY(i) < y0 + 0.01) { const j = Math.round(Math.atan2(p.getZ(i), p.getX(i)) / (Math.PI * 2 / 9)); if (j % 2) { p.setY(i, y0 - 0.3); p.setX(i, p.getX(i) * 0.82); p.setZ(i, p.getZ(i) * 0.82); } }
      cone.computeVertexNormals();
      tiers.push(tinted(cone, k % 2 ? 0x2c4a2c : 0x315234, y0 - 0.3, y0 + h, 0.5));
    }
    place(mergeGeometries(tiers), leaves, pines, { color: (_p, i) => [0xffffff, 0xdcead2, 0xc2d2ba][i % 3], range: 1.8 });
  }
  const palms = byKind.get('palm') ?? [];
  if (palms.length) {
    const parts: THREE.BufferGeometry[] = [];
    const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.35, 3, 0), new THREE.Vector3(1.0, 6, 0), new THREE.Vector3(1.8, 8.6, 0)]);
    parts.push(tinted(new THREE.TubeGeometry(curve, 10, 0.2, 7), 0x7d674c, 0, 8.6, 0.8));
    // Fronds: arching, tapering blades that droop under their own weight.
    for (let k = 0; k < 11; k++) {
      const len = 3.4 + (k % 3) * 0.5, segs = 6;
      const pos: number[] = [], idx: number[] = [];
      for (let i = 0; i <= segs; i++) {
        const t = i / segs, wdt = 0.55 * Math.sin(Math.PI * Math.min(1, t * 0.9 + 0.1));
        const z = len * t, yy = 0.9 * Math.sin(t * 1.5) - 1.9 * t * t - (k % 2) * 0.25 * t;
        pos.push(-wdt, yy - 0.22 * (wdt / 0.55), z, 0, yy, z, wdt, yy - 0.22 * (wdt / 0.55), z);
        if (i) { const a = (i - 1) * 3; idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5); }
      }
      const f = new THREE.BufferGeometry();
      f.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      f.setIndex(idx);
      f.rotateY((k / 11) * Math.PI * 2 + (k % 2) * 0.2);
      f.translate(1.8, 8.6, 0);
      const flat = f.toNonIndexed();
      flat.computeVertexNormals();
      parts.push(tinted(flat, k % 2 ? 0x4a7a2c : 0x5a8632, 6.5, 9.6, 0.6));
    }
    const fronds = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
    place(mergeGeometries(parts), fronds, palms, { range: 1.8 });
  }
  const bushes = byKind.get('bush') ?? [];
  if (bushes.length) {
    const bush = foliage(77, 1.1, 0.75, 4, 0x47702e);
    place(bush, leaves, bushes, { shadow: false });
  }
  for (let v = 0; v < 3; v++) {
    const list = byKind.get(`rock:${v}`) ?? [];
    if (!list.length) continue;
    const g = new THREE.DodecahedronGeometry(1.2, 1);
    const p = g.attributes.position as THREE.BufferAttribute;
    const rng = mulberry32(500 + v);
    for (let k = 0; k < p.count; k++) p.setXYZ(k, p.getX(k) * (0.8 + rng() * 0.4), p.getY(k) * (0.6 + rng() * 0.3), p.getZ(k) * (0.8 + rng() * 0.4));
    g.computeVertexNormals();
    place(mergedProp([[g, 0x7c7770]]), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, map: noiseTexture(51, 1) }), list, { yOff: 0.2 });
  }
  // Signs.
  for (const [key, list] of byKind) {
    if (!key.startsWith('sign:')) continue;
    const v = Number(key.split(':')[1]);
    place(mergedProp([[new THREE.CylinderGeometry(0.05, 0.05, 3.2, 6).translate(0, 1.6, 0), 0x8a8d91]]), vcMetal, list, { shadow: false });
    const plate = new THREE.PlaneGeometry(1.6, 0.8);
    plate.translate(0, 3.0, 0.06);
    place(plate, new THREE.MeshStandardMaterial({ map: signTexture(v), roughness: 0.5, side: THREE.DoubleSide }), list, { shadow: false });
  }
  const fallback = new Map<string, THREE.InstancedMesh>();
  const small = (kind: string, geo: THREE.BufferGeometry) => { const l = byKind.get(kind) ?? []; if (l.length) fallback.set(kind, place(geo, vc, l, { shadow: false })); };
  // Photographed street furniture (scripts/assets/props.mjs) replaces the primitive stand-ins once loaded.
  void loadPropModels('street').then((models) => {
    for (const [kind, parts] of models) {
      const list = byKind.get(kind) ?? [];
      if (!list.length) continue;
      const old = fallback.get(kind);
      if (old) { for (const o of root.children.filter((c) => c instanceof THREE.InstancedMesh && c.geometry === old.geometry)) root.remove(o); old.geometry.dispose(); }
      for (const { geo, mat } of parts) place(geo, mat, list, { shadow: kind === 'utility', range: 0.6 });
    }
  });
  small('hydrant', mergedProp([[new THREE.CylinderGeometry(0.16, 0.2, 0.8, 8).translate(0, 0.4, 0), 0xc0262b], [new THREE.SphereGeometry(0.17, 8, 6).translate(0, 0.82, 0), 0xc0262b]]));
  small('bollard', mergedProp([[new THREE.CylinderGeometry(0.12, 0.12, 0.9, 8).translate(0, 0.45, 0), 0x3a3c40]]));
  small('bench', mergedProp([[new THREE.BoxGeometry(1.8, 0.08, 0.5).translate(0, 0.45, 0), 0x7a5232], [new THREE.BoxGeometry(1.8, 0.5, 0.06).translate(0, 0.75, 0.24), 0x7a5232], [new THREE.BoxGeometry(0.08, 0.45, 0.45).translate(-0.8, 0.22, 0), 0x333333], [new THREE.BoxGeometry(0.08, 0.45, 0.45).translate(0.8, 0.22, 0), 0x333333]]));
  small('pump', mergedProp([[new THREE.BoxGeometry(1.1, 1.8, 0.7).translate(0, 0.9, 0), 0xe6e6e6], [new THREE.BoxGeometry(1.12, 0.35, 0.72).translate(0, 1.6, 0), 0xd32f2f], [new THREE.BoxGeometry(0.5, 0.3, 0.05).translate(0, 1.2, 0.37), 0x111111]]));
  // Parked cars.
  const parked = byKind.get('parkedcar') ?? [];
  if (parked.length) {
    const cols = [0xd8d8d8, 0x1d1f24, 0x8a1c1c, 0x23457a, 0x6b7280, 0xe2c044, 0x2f6b4a, 0xb0b5bb];
    place(lowDetailCarGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.4, envMapIntensity: 1.1 }), parked, { color: (p) => cols[p.v % cols.length] });
  }
  // One-off structures.
  for (const p of byKind.get('canopy') ?? []) {
    const g = new THREE.Group();
    const roof = new THREE.Mesh(new THREE.BoxGeometry(22, 0.9, 13), new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.5 }));
    roof.position.y = 5.6;
    const band = new THREE.Mesh(new THREE.BoxGeometry(22.1, 0.35, 13.1), new THREE.MeshStandardMaterial({ color: 0xd32f2f, emissive: 0x500000, roughness: 0.5 }));
    band.position.y = 5.55;
    const under = new THREE.Mesh(new THREE.PlaneGeometry(21, 12), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2dc, emissiveIntensity: 0.8 }));
    under.rotation.x = Math.PI / 2;
    under.position.y = 5.14;
    g.add(roof, band, under);
    for (const [ox, oz] of [[-9, -5], [9, -5], [-9, 5], [9, 5]]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 5.2, 10), new THREE.MeshStandardMaterial({ color: 0xcfcfcf, roughness: 0.4, metalness: 0.5 }));
      col.position.set(ox, 2.6, oz);
      g.add(col);
    }
    g.position.set(p.x, p.y, p.z);
    g.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
    root.add(g);
  }
  for (const p of byKind.get('crane') ?? []) {
    const g = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: 0xd9a21b, roughness: 0.5, metalness: 0.4 });
    for (const [ox, oz] of [[-5, -5], [5, -5], [-5, 5], [5, 5]]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.8, 30, 0.8), steel); leg.position.set(ox, 15, oz); g.add(leg); }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 52), steel);
    beam.position.set(0, 31, -14);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(12, 3, 12), steel);
    cab.position.set(0, 29, 0);
    g.add(beam, cab);
    g.position.set(p.x, p.y, p.z);
    g.rotation.y = p.rot;
    g.traverse((o) => { o.castShadow = true; });
    root.add(g);
  }
  for (const [key, list] of byKind) {
    if (!key.startsWith('billboard:')) continue;
    for (const p of list) {
      const g = new THREE.Group();
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.4, 9, 10), new THREE.MeshStandardMaterial({ color: 0x55585d, metalness: 0.6, roughness: 0.4 }));
      post.position.y = 4.5;
      const board = new THREE.Mesh(new THREE.BoxGeometry(10, 5, 0.4), [vc, vc, vc, vc, new THREE.MeshStandardMaterial({ map: billboardTexture(p.v), emissive: 0xffffff, emissiveMap: billboardTexture(p.v), emissiveIntensity: 0.25 }), vc]);
      board.position.y = 10.5;
      g.add(post, board);
      g.position.set(p.x, p.y, p.z);
      g.rotation.y = p.rot;
      g.scale.setScalar(p.s);
      g.traverse((o) => { o.castShadow = true; });
      root.add(g);
    }
  }
  return night;
}

// ------------------------------------------------------------------ assemble

export function buildCity(preset: PresetConfig): CityView {
  const w = getWorld();
  const root = new THREE.Group();
  root.name = 'city';
  const rng = mulberry32(4242);
  buildTerrain(w, preset.terrainStep, root);
  const waterNormal = buildWater(root);
  buildRoads(w, root);
  buildStructures(w, root, rng);
  const chunks: Chunk[] = [];
  // The reference district's kit facades need the detailed preset; lower presets keep shader facades.
  const district = preset.shadows ? districtBuildings(w) : new Set<never>();
  const facadeNight = buildBuildings(w, root, chunks, preset.shadows ? 'full' : 'low', district);
  buildLots(w, root);
  const night = buildProps(w, root, chunks);
  root.traverse((o) => { o.matrixAutoUpdate = false; o.updateMatrix(); });
  root.updateMatrixWorld(true);
  void loadDistrict(w, root, chunks, facadeNight, 8, district, preset.propDistance);
  let nightLevel = 0;
  let instances = 0, meshes = 0;
  root.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) instances += (o as THREE.InstancedMesh).count; else if ((o as THREE.Mesh).isMesh) meshes++; });
  let lastPhase = -1;
  return {
    root,
    stats: { meshes, instances },
    setNight(n: number) {
      nightLevel = n;
      for (const u of facadeNight) u.value = n;
      night.lamp.emissiveIntensity = 0.2 + n * 4.5;
      if (night.pools) (night.pools.material as THREE.MeshBasicMaterial).opacity = n * 0.2;
    },
    setWet(w: number) { GROUND.wet.value = w; },
    update(t: number, camPos: THREE.Vector3) {
      waterNormal.offset.set((t * 0.004) % 1, (t * 0.0025) % 1);
      night.wind.value = t;
      WIND.time.value = t;
      cull(chunks, camPos, preset.propDistance);
      // Traffic signals: 14 s cycle, two phases for crossing directions.
      const cycle = (t % 28) / 28;
      const phase = Math.floor(cycle * 8);
      if (phase !== lastPhase) {
        lastPhase = phase;
        const c = new THREE.Color();
        for (const sm of night.signalMeshes) {
          sm.phase.forEach((pv, i) => {
            const local = (phase + (pv ? 4 : 0)) % 8; // 0-2 green, 3 amber, 4-7 red
            const want = local < 3 ? 2 : local === 3 ? 1 : 0;
            sm.mesh.setColorAt(i, c.setScalar(want === sm.color ? 1 : 0.04));
          });
          sm.mesh.instanceColor!.needsUpdate = true;
        }
      }
      void nightLevel;
    },
  };
}

export { zoneAt };
