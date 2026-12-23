// Assembles the whole world from a fixed seed: terrain heightfield (physics + visual), road
// carving, surfaces, buildings, props and static colliders. Built identically on the server
// and on every client; nothing here depends on rendering.

import { mulberry32, pick, range, type Rng, fbm, hash2 } from '../math/rng';
import { smoothstep, lerp } from '../math/vec';
import {
  baseTerrain, zoneAt, CELL, HALF, N, WATER_Y, Surface, coastZ, riverX, RIVER_HALF, type Zone,
} from './terrain';
import {
  buildRoads, RoadIndex, BRIDGE, TUNNEL, DT_COLS, DT_ROWS, RES_COLS, RES_ROWS, IND_COLS, IND_ROWS,
  HIGHWAY_Z, coastRoadZ, type Road,
} from './roads';

export const WORLD_SEED = 20261209;
export const TUNNEL_HEIGHT = 7.5;

export type BuildingKind = 'tower' | 'office' | 'shop' | 'house' | 'warehouse' | 'garage' | 'station' | 'containers' | 'kiosk';

/** `rot`: local +X maps to world (cos rot, sin rot) in the XZ plane (three.js rotation.y = -rot). */
export interface Building {
  x: number; z: number; w: number; d: number; h: number; rot: number; y: number;
  kind: BuildingKind; style: number; color: number; roof: 'flat' | 'gable';
  tiers?: { w: number; d: number; h: number }[]; // setbacks stacked on top (towers)
}

export type PropKind =
  | 'streetlight' | 'trafficlight' | 'tree' | 'pine' | 'palm' | 'bush' | 'rock' | 'sign' | 'hydrant' | 'bench'
  | 'parkedcar' | 'pump' | 'canopy' | 'crane' | 'bollard' | 'billboard' | 'bin' | 'utility';

/** `rot` is a three.js yaw (rotation.y). */
export interface Prop { kind: PropKind; x: number; y: number; z: number; rot: number; s: number; v: number }

export interface Rail { x0: number; z0: number; x1: number; z1: number; y0: number; y1: number; tunnel: boolean; bridge: boolean }

export interface Lot { kind: 'parking' | 'gas' | 'park' | 'plaza'; x: number; z: number; w: number; d: number; y: number; rot: number }

export interface Intersection { x: number; z: number; y: number; size: number; roads: string[]; signals: boolean }

// --------------------------------------------------------------- colliders

export interface BoxCollider { type: 0; x: number; z: number; hx: number; hz: number; c: number; s: number; y0: number; y1: number }
export interface CircleCollider { type: 1; x: number; z: number; r: number; y0: number; y1: number }
export type Collider = BoxCollider | CircleCollider;

export class ColliderGrid {
  private cells = new Map<number, number[]>();
  readonly list: Collider[] = [];
  constructor(private cell = 24) {}
  private key(cx: number, cz: number) { return cx * 100003 + cz; }
  add(c: Collider) {
    const idx = this.list.push(c) - 1;
    const r = c.type === 0 ? Math.hypot(c.hx, c.hz) : c.r;
    const x0 = Math.floor((c.x - r) / this.cell), x1 = Math.floor((c.x + r) / this.cell);
    const z0 = Math.floor((c.z - r) / this.cell), z1 = Math.floor((c.z + r) / this.cell);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const k = this.key(x, z);
      let l = this.cells.get(k);
      if (!l) this.cells.set(k, (l = []));
      l.push(idx);
    }
  }
  addBox(x: number, z: number, hx: number, hz: number, rot: number, y0: number, y1: number) {
    this.add({ type: 0, x, z, hx, hz, c: Math.cos(rot), s: Math.sin(rot), y0, y1 });
  }
  /** Calls fn for each collider whose cell overlaps the circle (x, z, r); may repeat none. */
  query(x: number, z: number, r: number, out: Collider[]) {
    out.length = 0;
    const x0 = Math.floor((x - r) / this.cell), x1 = Math.floor((x + r) / this.cell);
    const z0 = Math.floor((z - r) / this.cell), z1 = Math.floor((z + r) / this.cell);
    const seen = new Set<number>();
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const l = this.cells.get(this.key(cx, cz));
      if (!l) continue;
      for (const i of l) if (!seen.has(i)) { seen.add(i); out.push(this.list[i]); }
    }
    return out;
  }
}

// --------------------------------------------------------------- world

export interface World {
  roads: Road[];
  roadIndex: RoadIndex;
  height: Float32Array; // physics ground
  visual: Float32Array; // rendered terrain
  tunnelY: Float32Array; // road height inside tunnel corridors (NaN elsewhere)
  surface: Uint8Array;
  buildings: Building[];
  props: Prop[];
  rails: Rail[];
  lots: Lot[];
  intersections: Intersection[];
  colliders: ColliderGrid;
  spawns: { x: number; z: number; yaw: number }[];
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number): [number, number, number];
  surfaceAt(x: number, z: number): Surface;
}

const idx = (ix: number, iz: number) => ix + iz * N;

function sampleGrid(arr: Float32Array, x: number, z: number) {
  let fx = (x + HALF) / CELL;
  let fz = (z + HALF) / CELL;
  fx = fx < 0 ? 0 : fx > N - 1.001 ? N - 1.001 : fx;
  fz = fz < 0 ? 0 : fz > N - 1.001 ? N - 1.001 : fz;
  const ix = fx | 0;
  const iz = fz | 0;
  const tx = fx - ix;
  const tz = fz - iz;
  const i = ix + iz * N;
  const a = arr[i], b = arr[i + 1], c = arr[i + N], d = arr[i + N + 1];
  return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
}

function carve(roads: Road[]) {
  const height = new Float32Array(N * N);
  const visual = new Float32Array(N * N);
  const tunnelY = new Float32Array(N * N).fill(NaN);
  const surface = new Uint8Array(N * N);
  const weight = new Float32Array(N * N);
  const best = new Float32Array(N * N).fill(1e9);
  const roadY = new Float32Array(N * N);
  const mode = new Uint8Array(N * N); // 0 none, 1 road, 2 bridge, 3 tunnel
  const sidewalk = new Uint8Array(N * N);

  for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) {
    const h = baseTerrain(-HALF + ix * CELL, -HALF + iz * CELL);
    height[idx(ix, iz)] = h;
  }

  for (const r of roads) {
    const n = r.x.length;
    const segs = r.closed ? n : n - 1;
    const half = r.width / 2;
    const flat = half + (r.sidewalks ? 4.2 : 1.6);
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % n;
      const isBridge = (r.flags[i] & BRIDGE) !== 0 || (r.flags[j] & BRIDGE) !== 0;
      const isTunnel = !isBridge && ((r.flags[i] & TUNNEL) !== 0 && (r.flags[j] & TUNNEL) !== 0);
      const shoulder = isBridge ? 0 : isTunnel ? 2 : 16;
      const reach = isBridge ? half + 0.6 : flat + shoulder;
      const ax = r.x[i], az = r.z[i], dx = r.x[j] - ax, dz = r.z[j] - az;
      const L2 = dx * dx + dz * dz || 1;
      const x0 = Math.max(0, Math.floor((Math.min(ax, ax + dx) - reach + HALF) / CELL));
      const x1 = Math.min(N - 1, Math.ceil((Math.max(ax, ax + dx) + reach + HALF) / CELL));
      const z0 = Math.max(0, Math.floor((Math.min(az, az + dz) - reach + HALF) / CELL));
      const z1 = Math.min(N - 1, Math.ceil((Math.max(az, az + dz) + reach + HALF) / CELL));
      for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
        const px = -HALF + ix * CELL, pz = -HALF + iz * CELL;
        let t = ((px - ax) * dx + (pz - az) * dz) / L2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
        if (d > reach) continue;
        const k = idx(ix, iz);
        const w = isBridge ? 1 : d <= flat ? 1 : 1 - smoothstep(flat, flat + shoulder, d);
        const y = r.y[i] + (r.y[j] - r.y[i]) * t;
        // Bridge decks never override solid ground roads; ground roads win ties by distance.
        if (w > weight[k] + 1e-6 || (w >= weight[k] - 1e-6 && d < best[k])) {
          weight[k] = w;
          best[k] = d;
          roadY[k] = y;
          mode[k] = isBridge ? 2 : isTunnel ? 3 : 1;
          sidewalk[k] = r.sidewalks && d > half && d <= flat ? 1 : 0;
        }
        if (isTunnel && d <= half + 2.5) tunnelY[k] = y;
      }
    }
  }

  const baseSurface = (x: number, z: number, h: number, slope: number, zone: Zone): Surface => {
    if (h < WATER_Y - 0.25) return Surface.Water;
    if (h < 1.6 && (zone === 'coast' || Math.abs(x - riverX(z)) < RIVER_HALF + 30)) return Surface.Sand;
    if (slope > 0.75) return Surface.Rock;
    if (zone === 'downtown' || zone === 'industrial') return Surface.Concrete;
    if (zone === 'mountain') return fbm(x / 40, z / 40, 2, 5) > 0.58 ? Surface.Dirt : Surface.Grass;
    return Surface.Grass;
  };

  for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) {
    const k = idx(ix, iz);
    const h = height[k];
    const w = weight[k];
    const m = mode[k];
    const carved = w > 0 ? lerp(h, roadY[k], w) : h;
    height[k] = carved;
    visual[k] = m === 2 || (m === 3 && w > 0.99) ? h : carved;
  }
  for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) {
    const k = idx(ix, iz);
    const x = -HALF + ix * CELL, z = -HALF + iz * CELL;
    const hx = height[idx(Math.min(N - 1, ix + 1), iz)] - height[idx(Math.max(0, ix - 1), iz)];
    const hz = height[idx(ix, Math.min(N - 1, iz + 1))] - height[idx(ix, Math.max(0, iz - 1))];
    const slope = Math.hypot(hx, hz) / (2 * CELL);
    const m = mode[k];
    surface[k] = baseSurface(x, z, height[k], slope, zoneAt(x, z));
    if (m !== 0 && weight[k] >= 0.999) surface[k] = sidewalk[k] ? Surface.Concrete : Surface.Road;
  }
  // Road cells: anything inside a road's half width. The flat band includes sidewalks and
  // shoulders: shoulders get a gravel/concrete edge rather than tarmac.
  for (const r of roads) {
    const half = r.width / 2;
    const n = r.x.length;
    const segs = r.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % n;
      const ax = r.x[i], az = r.z[i], dx = r.x[j] - ax, dz = r.z[j] - az;
      const L2 = dx * dx + dz * dz || 1;
      const x0 = Math.max(0, Math.floor((Math.min(ax, ax + dx) - half + HALF) / CELL));
      const x1 = Math.min(N - 1, Math.ceil((Math.max(ax, ax + dx) + half + HALF) / CELL));
      const z0 = Math.max(0, Math.floor((Math.min(az, az + dz) - half + HALF) / CELL));
      const z1 = Math.min(N - 1, Math.ceil((Math.max(az, az + dz) + half + HALF) / CELL));
      for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
        const px = -HALF + ix * CELL, pz = -HALF + iz * CELL;
        let t = ((px - ax) * dx + (pz - az) * dz) / L2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        if (Math.hypot(px - (ax + dx * t), pz - (az + dz * t)) <= half + 0.5) surface[idx(ix, iz)] = Surface.Road;
      }
    }
  }
  return { height, visual, tunnelY, surface };
}

// --------------------------------------------------------------- intersections

function findIntersections(roads: Road[], index: RoadIndex): Intersection[] {
  const found: Intersection[] = [];
  const near = (x: number, z: number) => found.find((f) => Math.hypot(f.x - x, f.z - z) < 10);
  const addHit = (x: number, z: number, a: Road, b: Road) => {
    const f = near(x, z);
    if (f) {
      for (const id of [a.id, b.id]) if (!f.roads.includes(id)) f.roads.push(id);
      f.size = Math.max(f.size, a.width, b.width);
      return;
    }
    const hit = index.nearest(x, z);
    found.push({ x, z, y: hit?.y ?? 0, size: Math.max(a.width, b.width), roads: [a.id, b.id], signals: false });
  };
  for (let ai = 0; ai < roads.length; ai++) for (let bi = ai + 1; bi < roads.length; bi++) {
    const a = roads[ai], b = roads[bi];
    const na = a.x.length, nb = b.x.length;
    const sa = a.closed ? na : na - 1, sb = b.closed ? nb : nb - 1;
    // Coarse bounding-box rejection.
    const bb = (r: Road) => [Math.min(...r.x), Math.max(...r.x), Math.min(...r.z), Math.max(...r.z)];
    const A = bb(a), B = bb(b);
    if (A[1] < B[0] - 20 || B[1] < A[0] - 20 || A[3] < B[2] - 20 || B[3] < A[2] - 20) continue;
    for (let i = 0; i < sa; i++) {
      const i2 = (i + 1) % na;
      const p0x = a.x[i], p0z = a.z[i], p1x = a.x[i2], p1z = a.z[i2];
      for (let j = 0; j < sb; j++) {
        const j2 = (j + 1) % nb;
        const q0x = b.x[j], q0z = b.z[j], q1x = b.x[j2], q1z = b.z[j2];
        if (Math.max(p0x, p1x) < Math.min(q0x, q1x) - 1 || Math.max(q0x, q1x) < Math.min(p0x, p1x) - 1) continue;
        if (Math.max(p0z, p1z) < Math.min(q0z, q1z) - 1 || Math.max(q0z, q1z) < Math.min(p0z, p1z) - 1) continue;
        const rx = p1x - p0x, rz = p1z - p0z, sx = q1x - q0x, sz = q1z - q0z;
        const den = rx * sz - rz * sx;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((q0x - p0x) * sz - (q0z - p0z) * sx) / den;
        const u = ((q0x - p0x) * rz - (q0z - p0z) * rx) / den;
        if (t >= -0.02 && t <= 1.02 && u >= -0.02 && u <= 1.02) addHit(p0x + rx * t, p0z + rz * t, a, b);
      }
    }
  }
  // T-junctions where a road ends on another road.
  for (const a of roads) {
    if (a.closed) continue;
    for (const end of [0, a.x.length - 1]) {
      const x = a.x[end], z = a.z[end];
      const hit = index.nearest(x, z, (r) => r !== a);
      if (hit && hit.dist < hit.road.width / 2 + 2 && !near(x, z)) addHit(x, z, a, hit.road);
    }
  }
  for (const f of found) {
    const dt = f.roads.every((id) => id.startsWith('dt-') || id.startsWith('ind-') || id.startsWith('conn'));
    f.signals = dt && f.roads.length >= 2;
  }
  return found;
}

// --------------------------------------------------------------- buildings & props

interface Placement {
  buildings: Building[];
  props: Prop[];
  lots: Lot[];
}

function clearOfRoads(index: RoadIndex, cx: number, cz: number, w: number, d: number, rot: number, margin: number) {
  const c = Math.cos(rot), s = Math.sin(rot);
  const steps = 4;
  for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) {
    const lx = (i / steps - 0.5) * w, lz = (j / steps - 0.5) * d;
    const x = cx + lx * c - lz * s, z = cz + lx * s + lz * c;
    const hit = index.nearest(x, z);
    if (hit && hit.dist < hit.road.width / 2 + (hit.road.sidewalks ? 4.2 : 2) + margin) return false;
    if (baseTerrain(x, z) < WATER_Y + 1.2) return false;
  }
  return true;
}

function minGround(heightAt: (x: number, z: number) => number, x: number, z: number, w: number, d: number, rot: number) {
  const c = Math.cos(rot), s = Math.sin(rot);
  let m = Infinity;
  for (const [lx, lz] of [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2], [0, 0]]) {
    m = Math.min(m, heightAt(x + lx * c - lz * s, z + lx * s + lz * c));
  }
  return m;
}

function place(world: Pick<World, 'roadIndex' | 'heightAt' | 'roads'>, rng: Rng): Placement {
  const out: Placement = { buildings: [], props: [], lots: [] };
  const { roadIndex: index, heightAt } = world;
  const occupied: { x: number; z: number; r: number }[] = [];
  const freeAt = (x: number, z: number, r: number) => !occupied.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r);

  const addBuilding = (b: Omit<Building, 'y'>) => {
    if (!clearOfRoads(index, b.x, b.z, b.w, b.d, b.rot, 0.5)) return false;
    const y = minGround(heightAt, b.x, b.z, b.w, b.d, b.rot);
    out.buildings.push({ ...b, y });
    occupied.push({ x: b.x, z: b.z, r: Math.hypot(b.w, b.d) / 2 });
    return true;
  };

  const halfAt = (x: number, z: number) => (index.nearest(x, z)?.road.width ?? 12) / 2;

  // ---- downtown blocks
  const special = new Map<string, Lot['kind']>([
    ['2,4', 'park'], ['5,1', 'parking'], ['0,0', 'gas'], ['1,5', 'parking'], ['4,3', 'plaza'],
  ]);
  for (let i = 0; i < DT_COLS.length - 1; i++) for (let j = 0; j < DT_ROWS.length - 1; j++) {
    const xa = DT_COLS[i], xb = DT_COLS[i + 1], za = DT_ROWS[j], zb = DT_ROWS[j + 1];
    const mx = (xa + xb) / 2, mz = (za + zb) / 2;
    const inset = (x: number, z: number) => halfAt(x, z) + 5.5;
    const x0 = xa + inset(xa, mz), x1 = xb - inset(xb, mz);
    const z0 = za + inset(mx, za), z1 = zb - inset(mx, zb);
    const w = x1 - x0, d = z1 - z0;
    const kind = special.get(`${i},${j}`);
    const y = heightAt(mx, mz);
    if (kind) {
      out.lots.push({ kind, x: (x0 + x1) / 2, z: (z0 + z1) / 2, w, d, y, rot: 0 });
      if (kind === 'park') {
        for (let k = 0; k < 40; k++) {
          const tx = range(rng, x0 + 4, x1 - 4), tz = range(rng, z0 + 4, z1 - 4);
          if (Math.hypot(tx - mx, tz - mz) < 14) continue;
          out.props.push({ kind: rng() < 0.75 ? 'tree' : 'bush', x: tx, z: tz, y: heightAt(tx, tz), rot: rng() * 6.28, s: range(rng, 0.8, 1.3), v: Math.floor(rng() * 3) });
        }
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          out.props.push({ kind: 'bench', x: mx + Math.cos(a) * 18, z: mz + Math.sin(a) * 18, y, rot: -a + Math.PI / 2, s: 1, v: 0 });
        }
      } else if (kind === 'parking') {
        const rows = Math.floor(d / 18);
        for (let r = 0; r < rows; r++) for (let c = 0; c < Math.floor(w / 3); c++) {
          if (rng() < 0.45) continue;
          const px = x0 + 2 + c * 3 + 1.5, pz = z0 + 6 + r * 18 + (r % 2 ? -2.6 : 2.6);
          out.props.push({ kind: 'parkedcar', x: px, z: pz, y: heightAt(px, pz), rot: r % 2 ? Math.PI : 0, s: 1, v: Math.floor(rng() * 8) });
        }
      } else if (kind === 'gas') {
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
        out.props.push({ kind: 'canopy', x: cx - 8, z: cz, y, rot: 0, s: 1, v: 0 });
        for (let p = 0; p < 3; p++) out.props.push({ kind: 'pump', x: cx - 8 + (p - 1) * 7, z: cz, y, rot: 0, s: 1, v: 0 });
        addBuilding({ x: x1 - 12, z: z0 + 12, w: 18, d: 14, h: 5, rot: 0, kind: 'station', style: 0, color: 0, roof: 'flat' });
        out.props.push({ kind: 'billboard', x: x0 + 4, z: z1 - 4, y, rot: Math.PI / 4, s: 1, v: 1 });
      } else if (kind === 'plaza') {
        out.props.push({ kind: 'billboard', x: mx, z: mz, y, rot: 0, s: 1.6, v: 2 });
        for (let k = 0; k < 10; k++) {
          const tx = range(rng, x0 + 6, x1 - 6), tz = range(rng, z0 + 6, z1 - 6);
          out.props.push({ kind: 'tree', x: tx, z: tz, y: heightAt(tx, tz), rot: rng() * 6.28, s: 0.9, v: 1 });
        }
      }
      continue;
    }
    const core = Math.max(Math.abs(mx + 40), Math.abs(mz + 40)) < 200;
    const cols = rng() < 0.5 ? 2 : 3;
    const rows = rng() < 0.5 ? 2 : 3;
    const gap = 4;
    const lw = (w - gap * (cols - 1)) / cols, ld = (d - gap * (rows - 1)) / rows;
    for (let a = 0; a < cols; a++) for (let b = 0; b < rows; b++) {
      if (!core && rng() < 0.08) continue;
      const cx = x0 + a * (lw + gap) + lw / 2, cz = z0 + b * (ld + gap) + ld / 2;
      const bw = lw - range(rng, 0, 4), bd = ld - range(rng, 0, 4);
      const distC = Math.hypot(mx + 40, mz + 40);
      const tall = core ? range(rng, 55, 150) * (1 - distC / 450) + 30 : range(rng, 12, 38);
      const kind: BuildingKind = core ? 'tower' : rng() < 0.5 ? 'office' : 'shop';
      const tiers = core && rng() < 0.7
        ? [{ w: bw * 0.78, d: bd * 0.78, h: tall * range(rng, 0.2, 0.45) }, ...(rng() < 0.5 ? [{ w: bw * 0.5, d: bd * 0.5, h: tall * 0.18 }] : [])]
        : undefined;
      addBuilding({ x: cx, z: cz, w: bw, d: bd, h: tall, rot: 0, kind, style: Math.floor(rng() * 4), color: Math.floor(rng() * 6), roof: 'flat', tiers });
    }
  }

  // ---- strips between downtown and the coast, and the north edge: low commercial
  const fill = (x0: number, x1: number, z0: number, z1: number, spacing: number, make: (x: number, z: number) => Omit<Building, 'y' | 'x' | 'z'> | null) => {
    for (let x = x0; x < x1; x += spacing) for (let z = z0; z < z1; z += spacing) {
      const jx = x + range(rng, -3, 3), jz = z + range(rng, -3, 3);
      const spec = make(jx, jz);
      if (spec && freeAt(jx, jz, Math.hypot(spec.w, spec.d) / 2)) addBuilding({ x: jx, z: jz, ...spec });
    }
  };
  fill(-460, 360, 470, 560, 34, (x, z) => (z < coastRoadZ(x) - 18 ? { w: range(rng, 16, 26), d: range(rng, 14, 22), h: range(rng, 8, 22), rot: 0, kind: 'shop', style: Math.floor(rng() * 4), color: Math.floor(rng() * 6), roof: 'flat' } : null));
  fill(-460, 360, -485, -420, 36, () => ({ w: range(rng, 18, 28), d: range(rng, 16, 24), h: range(rng, 10, 26), rot: 0, kind: 'office', style: Math.floor(rng() * 4), color: Math.floor(rng() * 6), roof: 'flat' }));

  // ---- residential houses along every residential street
  for (const r of world.roads) {
    if (r.kind !== 'residential') continue;
    for (let i = 3; i < r.x.length - 3; i += 3) {
      const j = i + 1;
      const dx = r.x[j] - r.x[i], dz = r.z[j] - r.z[i];
      const L = Math.hypot(dx, dz) || 1;
      const nx = -dz / L, nz = dx / L;
      for (const side of [-1, 1]) {
        if (rng() < 0.25) continue;
        const w = range(rng, 10, 14), d = range(rng, 9, 12);
        const off = r.width / 2 + 9 + d / 2;
        const x = r.x[i] + nx * off * side, z = r.z[i] + nz * off * side;
        if (!freeAt(x, z, Math.hypot(w, d) / 2 + 2)) continue;
        if (addBuilding({ x, z, w, d, h: range(rng, 5.5, 8), rot: Math.atan2(dz, dx), kind: 'house', style: Math.floor(rng() * 4), color: Math.floor(rng() * 8), roof: 'gable' })) {
          // Yard trees behind the house.
          const tx = x + nx * side * (d / 2 + 5) + range(rng, -4, 4), tz = z + nz * side * (d / 2 + 5) + range(rng, -4, 4);
          if (rng() < 0.7) out.props.push({ kind: 'tree', x: tx, z: tz, y: heightAt(tx, tz), rot: rng() * 6.28, s: range(rng, 0.8, 1.25), v: Math.floor(rng() * 3) });
          if (rng() < 0.08) {
            const cx = x + nx * side * -(d / 2 + 3), cz = z + nz * side * -(d / 2 + 3);
            out.props.push({ kind: 'parkedcar', x: cx, z: cz, y: heightAt(cx, cz), rot: Math.atan2(dx, dz), s: 1, v: Math.floor(rng() * 8) });
          }
        }
      }
    }
  }
  // Workshop garages on the residential edge.
  for (const [x, z] of [[-505, -110], [-505, 190]] as const) addBuilding({ x, z, w: 26, d: 18, h: 7, rot: Math.PI / 2, kind: 'garage', style: 0, color: 2, roof: 'flat' });

  // ---- industrial: warehouses, containers, cranes along the river
  for (let i = 0; i < IND_COLS.length; i++) for (let j = 0; j < IND_ROWS.length - 1; j++) {
    const xa = IND_COLS[i], xb = i + 1 < IND_COLS.length ? IND_COLS[i + 1] : 960;
    const za = IND_ROWS[j], zb = IND_ROWS[j + 1];
    const x0 = xa + 18, x1 = xb - 18, z0 = za + 18, z1 = zb - 18;
    if (x1 - x0 < 20 || z1 - z0 < 20) continue;
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    if (i === 1 && j === 5) {
      out.lots.push({ kind: 'gas', x: mx, z: mz, w: x1 - x0, d: z1 - z0, y: heightAt(mx, mz), rot: 0 });
      out.props.push({ kind: 'canopy', x: mx - 10, z: mz, y: heightAt(mx, mz), rot: 0, s: 1, v: 0 });
      for (let p = 0; p < 3; p++) out.props.push({ kind: 'pump', x: mx - 10 + (p - 1) * 7, z: mz, y: heightAt(mx, mz), rot: 0, s: 1, v: 0 });
      addBuilding({ x: x1 - 10, z: mz, w: 14, d: 18, h: 5, rot: 0, kind: 'station', style: 0, color: 0, roof: 'flat' });
      continue;
    }
    if (rng() < 0.3) {
      out.lots.push({ kind: 'parking', x: mx, z: mz, w: x1 - x0, d: z1 - z0, y: heightAt(mx, mz), rot: 0 });
      for (let k = 0; k < 6; k++) {
        const cx = range(rng, x0 + 8, x1 - 8), cz = range(rng, z0 + 4, z1 - 4);
        addBuilding({ x: cx, z: cz, w: 12.2, d: 2.5, h: 2.6 * (1 + Math.floor(rng() * 3)), rot: 0, kind: 'containers', style: 0, color: Math.floor(rng() * 6), roof: 'flat' });
      }
      continue;
    }
    addBuilding({ x: mx, z: mz, w: x1 - x0 - range(rng, 0, 10), d: z1 - z0 - range(rng, 0, 10), h: range(rng, 10, 17), rot: 0, kind: 'warehouse', style: Math.floor(rng() * 3), color: Math.floor(rng() * 5), roof: 'flat' });
  }
  for (let z = -330; z < 480; z += 140) {
    const x = riverX(z) + RIVER_HALF + 22;
    if (index.nearest(x, z) && (index.nearest(x, z)!.dist < 20)) continue;
    out.props.push({ kind: 'crane', x, z, y: heightAt(x, z), rot: Math.PI / 2, s: 1, v: 0 });
  }

  // ---- trees: mountains (pines), residential (broadleaf), coast (palms)
  for (let gx = -1000; gx < 1000; gx += 14) for (let gz = -1010; gz < 620; gz += 14) {
    const x = gx + range(rng, -6, 6), z = gz + range(rng, -6, 6);
    const zone = zoneAt(x, z);
    let kind: PropKind | null = null;
    let density = 0;
    if (zone === 'mountain') { kind = 'pine'; density = 0.32 * smoothstep(0.55, 0.35, fbm(x / 150, z / 150, 3, 9)) + 0.04; }
    else if (zone === 'residential') { kind = rng() < 0.85 ? 'tree' : 'bush'; density = 0.09; }
    else if (zone === 'coast') { kind = 'palm'; density = Math.abs(z - coastRoadZ(x) - 13) < 4 ? 0.9 : 0; }
    else if (zone === 'commercial' && (x < -420 || z < -420)) { kind = 'tree'; density = 0.05; }
    else if (zone === 'industrial' && x > 960) { kind = 'pine'; density = 0.2; }
    if (!kind || rng() > density) continue;
    const h = baseTerrain(x, z);
    if (h < WATER_Y + 1.3) continue;
    const hit = index.nearest(x, z);
    if (hit && hit.dist < hit.road.width / 2 + (kind === 'palm' ? 5 : 7)) continue;
    if (!freeAt(x, z, 2)) continue;
    out.props.push({ kind, x, z, y: heightAt(x, z), rot: rng() * 6.28, s: range(rng, 0.75, 1.35), v: Math.floor(rng() * 3) });
  }
  // Boulders in the mountains.
  for (let k = 0; k < 260; k++) {
    const x = range(rng, -1000, 1000), z = range(rng, -1010, -620);
    const hit = index.nearest(x, z);
    if (hit && hit.dist < hit.road.width / 2 + 8) continue;
    out.props.push({ kind: 'rock', x, z, y: heightAt(x, z), rot: rng() * 6.28, s: range(rng, 0.6, 2.4), v: Math.floor(rng() * 3) });
  }
  return out;
}

function roadside(world: Pick<World, 'roads' | 'roadIndex' | 'heightAt'>, intersections: Intersection[], rng: Rng) {
  const props: Prop[] = [];
  const rails: Rail[] = [];
  const nearJunction = (x: number, z: number, pad: number) => intersections.some((f) => Math.hypot(f.x - x, f.z - z) < f.size / 2 + pad);
  for (const r of world.roads) {
    const n = r.x.length;
    const segs = r.closed ? n : n - 1;
    const half = r.width / 2;
    const spacing = r.kind === 'highway' ? 46 : r.kind === 'mountain' ? 70 : 30;
    let acc = 0;
    let side = 1;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % n;
      const dx = r.x[j] - r.x[i], dz = r.z[j] - r.z[i];
      const L = Math.hypot(dx, dz) || 1;
      const rx = -dz / L, rz = dx / L; // right of travel
      const bridge = (r.flags[i] & BRIDGE) !== 0 || (r.flags[j] & BRIDGE) !== 0;
      const tunnel = (r.flags[i] & TUNNEL) !== 0 && (r.flags[j] & TUNNEL) !== 0;
      // Guard rails: bridges, the mountain pass and tunnels.
      if (bridge || tunnel || r.kind === 'mountain') {
        for (const sd of [-1, 1]) {
          const off = half + (tunnel ? 0.9 : 0.7);
          const x0 = r.x[i] + rx * off * sd, z0 = r.z[i] + rz * off * sd, x1 = r.x[j] + rx * off * sd, z1 = r.z[j] + rz * off * sd;
          if (!tunnel && !bridge && nearJunction((x0 + x1) / 2, (z0 + z1) / 2, 8)) continue;
          rails.push({ x0, z0, x1, z1, y0: r.y[i], y1: r.y[j], tunnel, bridge });
        }
      }
      if (tunnel) continue;
      acc += L;
      if (acc < spacing) continue;
      acc = 0;
      side = -side;
      const off = half + (r.sidewalks ? 2.6 : 1.4) + (bridge ? -0.4 : 0);
      const x = r.x[i] + rx * off * side, z = r.z[i] + rz * off * side;
      if (nearJunction(x, z, 4)) continue;
      const other = world.roadIndex.nearest(x, z, (o) => o !== r);
      if (other && other.dist < other.road.width / 2 + 1.5) continue;
      const yaw = Math.atan2(-dx, -dz) + (side > 0 ? Math.PI / 2 : -Math.PI / 2);
      props.push({ kind: 'streetlight', x, z, y: world.heightAt(x, z), rot: yaw, s: r.kind === 'highway' ? 1.25 : 1, v: 0 });
      if (r.sidewalks && rng() < 0.12) {
        const hx = x + (dx / L) * 6, hz = z + (dz / L) * 6;
        props.push({ kind: rng() < 0.5 ? 'hydrant' : 'bollard', x: hx, z: hz, y: world.heightAt(hx, hz), rot: 0, s: 1, v: 0 });
      }
      if (r.sidewalks) {
        // Litter bins and roadside cabinets, a few metres behind some lamps. Chosen by an integer
        // hash of the position rather than rng(), so everything placed after them is unchanged.
        let h = Math.imul(Math.round(x * 8) ^ Math.imul(Math.round(z * 8), 0x27d4eb2d), 0x165667b1);
        h = ((h ^ (h >>> 15)) >>> 0) / 4294967296;
        const bx = x - (dx / L) * 3.2, bz = z - (dz / L) * 3.2;
        if (h < 0.24 && !nearJunction(bx, bz, 5)) {
          props.push({ kind: h < 0.16 ? 'bin' : 'utility', x: bx, z: bz, y: world.heightAt(bx, bz), rot: Math.atan2(-dz, dx) + (side > 0 ? Math.PI : 0), s: 1, v: 0 });
        }
      }
    }
    // Signs near the start of roads and on highways.
    if (r.kind === 'highway' || r.kind === 'mountain') {
      for (let i = 10; i < segs; i += r.kind === 'highway' ? 90 : 60) {
        const j = (i + 1) % n;
        const dx = r.x[j] - r.x[i], dz = r.z[j] - r.z[i];
        const L = Math.hypot(dx, dz) || 1;
        const x = r.x[i] + (-dz / L) * (half + 2.5), z = r.z[i] + (dx / L) * (half + 2.5);
        if ((r.flags[i] & (TUNNEL | BRIDGE)) || nearJunction(x, z, 6)) continue;
        props.push({ kind: 'sign', x, z, y: world.heightAt(x, z), rot: Math.atan2(-dx, -dz), s: 1, v: r.kind === 'mountain' ? 1 + (i % 2) : 3 + (i % 3) });
      }
    }
  }
  // Traffic signals at city junctions: two poles on opposite corners.
  for (const f of intersections) {
    if (!f.signals) continue;
    const o = f.size / 2 + 2.4;
    for (const [sx, sz, rot] of [[1, 1, Math.PI], [-1, -1, 0], [1, -1, -Math.PI / 2], [-1, 1, Math.PI / 2]] as const) {
      props.push({ kind: 'trafficlight', x: f.x + sx * o, z: f.z + sz * o, y: world.heightAt(f.x + sx * o, f.z + sz * o), rot, s: 1, v: rot === 0 || rot === Math.PI ? 0 : 1 });
    }
    if (rng() < 0.35) props.push({ kind: 'sign', x: f.x - o - 1, z: f.z + o + 1, y: world.heightAt(f.x - o, f.z + o), rot: 0, s: 1, v: 0 });
  }
  return { props, rails };
}

function colliders(buildings: Building[], props: Prop[], rails: Rail[], lots: Lot[]) {
  const grid = new ColliderGrid(24);
  for (const b of buildings) grid.addBox(b.x, b.z, b.w / 2, b.d / 2, b.rot, b.y - 20, b.y + b.h + (b.tiers?.reduce((a, t) => a + t.h, 0) ?? 0));
  for (const p of props) {
    switch (p.kind) {
      case 'streetlight': case 'trafficlight': case 'sign': case 'hydrant': case 'bollard':
        grid.add({ type: 1, x: p.x, z: p.z, r: 0.22, y0: p.y - 2, y1: p.y + 6 }); break;
      case 'tree': case 'palm': case 'pine':
        grid.add({ type: 1, x: p.x, z: p.z, r: 0.35 * p.s, y0: p.y - 2, y1: p.y + 8 }); break;
      case 'rock': grid.add({ type: 1, x: p.x, z: p.z, r: 1.1 * p.s, y0: p.y - 2, y1: p.y + 2 * p.s }); break;
      case 'parkedcar': grid.addBox(p.x, p.z, 0.95, 2.2, -p.rot, p.y - 2, p.y + 1.5); break;
      case 'bin': grid.add({ type: 1, x: p.x, z: p.z, r: 0.3, y0: p.y - 2, y1: p.y + 1 }); break;
      case 'utility': grid.addBox(p.x, p.z, 0.46, 0.22, -p.rot, p.y - 2, p.y + 1.2); break;
      case 'pump': grid.addBox(p.x, p.z, 0.6, 0.9, -p.rot, p.y - 2, p.y + 2); break;
      case 'canopy': for (const [ox, oz] of [[-9, -5], [9, -5], [-9, 5], [9, 5]]) grid.add({ type: 1, x: p.x + ox, z: p.z + oz, r: 0.35, y0: p.y - 2, y1: p.y + 6 }); break;
      case 'crane': for (const [ox, oz] of [[-5, -5], [5, -5], [-5, 5], [5, 5]]) grid.add({ type: 1, x: p.x + ox, z: p.z + oz, r: 0.6, y0: p.y - 2, y1: p.y + 30 }); break;
      case 'billboard': grid.add({ type: 1, x: p.x, z: p.z, r: 0.5 * p.s, y0: p.y - 2, y1: p.y + 10 }); break;
      default: break;
    }
  }
  for (const r of rails) {
    const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
    const L = Math.hypot(r.x1 - r.x0, r.z1 - r.z0);
    const rot = Math.atan2(r.z1 - r.z0, r.x1 - r.x0);
    const y = Math.min(r.y0, r.y1);
    grid.addBox(cx, cz, L / 2 + 0.3, r.tunnel ? 0.6 : 0.3, rot, y - 3, y + (r.tunnel ? TUNNEL_HEIGHT : 1.1) + Math.abs(r.y1 - r.y0));
  }
  void lots;
  return grid;
}

function spawnPoints(roads: Road[]): World['spawns'] {
  const pts: World['spawns'] = [];
  // Along Central Avenue and Market Street, both directions, spread out.
  for (const id of ['dt-col--40', 'dt-row--40', 'dt-col-200', 'dt-row-200']) {
    const r = roads.find((x) => x.id === id)!;
    for (let i = 8; i < r.x.length - 8; i += 9) {
      const dx = r.x[i + 1] - r.x[i], dz = r.z[i + 1] - r.z[i];
      const yaw = Math.atan2(-dx, -dz);
      const L = Math.hypot(dx, dz) || 1;
      pts.push({ x: r.x[i] + (-dz / L) * 2.5, z: r.z[i] + (dx / L) * 2.5, yaw });
    }
  }
  return pts.filter((p) => Math.abs(p.z) < 600);
}

let cached: World | null = null;

/** The one world. Generated lazily and cached; ~0.5 s on a laptop. */
export function getWorld(): World {
  if (cached) return cached;
  const rng = mulberry32(WORLD_SEED);
  const roads = buildRoads();
  const roadIndex = new RoadIndex(roads);
  const { height, visual, tunnelY, surface } = carve(roads);
  const heightAt = (x: number, z: number) => sampleGrid(height, x, z);
  const intersections = findIntersections(roads, roadIndex);
  const partial = { roads, roadIndex, heightAt };
  const placed = place(partial, rng);
  const side = roadside(partial, intersections, rng);
  const props = [...placed.props, ...side.props];
  const grid = colliders(placed.buildings, props, side.rails, placed.lots);
  const world: World = {
    roads, roadIndex, height, visual, tunnelY, surface,
    buildings: placed.buildings, props, rails: side.rails, lots: placed.lots, intersections,
    colliders: grid,
    spawns: spawnPoints(roads),
    heightAt,
    normalAt(x, z) {
      const e = 1.0;
      const hx = heightAt(x + e, z) - heightAt(x - e, z);
      const hz = heightAt(x, z + e) - heightAt(x, z - e);
      const nx = -hx / (2 * e), nz = -hz / (2 * e);
      const l = Math.hypot(nx, 1, nz);
      return [nx / l, 1 / l, nz / l];
    },
    surfaceAt(x, z) {
      const ix = Math.round((x + HALF) / CELL), iz = Math.round((z + HALF) / CELL);
      if (ix < 0 || iz < 0 || ix >= N || iz >= N) return Surface.Grass;
      return surface[ix + iz * N] as Surface;
    },
  };
  cached = world;
  return world;
}

export { HALF as WORLD_HALF, HIGHWAY_Z, coastZ, hash2, pick };
