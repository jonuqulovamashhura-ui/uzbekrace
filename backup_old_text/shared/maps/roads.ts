// Road network: polylines with width, kind and a height profile. Roads are the backbone of the
// world: terrain is carved to them, buildings avoid them and race routes follow them.

import { baseTerrain, coastZ, WATER_Y } from './terrain';

export type RoadKind = 'street' | 'avenue' | 'highway' | 'mountain' | 'coastal' | 'residential';

export interface Road {
  id: string;
  name: string;
  kind: RoadKind;
  width: number;
  closed: boolean;
  x: Float64Array;
  z: Float64Array;
  y: Float64Array;
  /** Per-point flags: 1 = bridge, 2 = tunnel. A segment uses its start point's flag. */
  flags: Uint8Array;
  /** Cumulative length at each point. */
  s: Float64Array;
  length: number;
  sidewalks: boolean;
}

export const BRIDGE = 1;
export const TUNNEL = 2;

export const ROAD_WIDTH: Record<RoadKind, number> = {
  street: 12, avenue: 17, highway: 20, mountain: 11, coastal: 14, residential: 10,
};

export const DT_COLS = [-400, -280, -160, -40, 80, 200, 320];
export const DT_ROWS = [-400, -280, -160, -40, 80, 200, 320, 440];
export const RES_COLS = [-880, -770, -660, -560];
export const RES_ROWS = [-380, -280, -180, -80, 20, 120, 220, 320];
export const IND_COLS = [600, 720, 850];
export const IND_ROWS = [-380, -260, -140, -40, 80, 200, 320, 440];
export const HIGHWAY_Z = -500;
export const coastRoadZ = (x: number) => coastZ(x) - 64;

type P = [number, number];

function resample(pts: P[], step: number, closed: boolean): P[] {
  const out: P[] = [];
  const n = pts.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const k = Math.max(1, Math.round(L / step));
    for (let j = 0; j < k; j++) out.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]);
  }
  if (!closed) out.push(pts[n - 1]);
  return out;
}

function chaikin(pts: P[], iterations: number, closed: boolean): P[] {
  let p = pts;
  for (let it = 0; it < iterations; it++) {
    const out: P[] = [];
    const n = p.length;
    if (!closed) out.push(p[0]);
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = p[i];
      const b = p[(i + 1) % n];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    if (!closed) out.push(p[n - 1]);
    p = out;
  }
  return p;
}

interface ProfileOpts {
  smooth: number; // moving-average window in metres
  maxGrade: number;
  minClear?: number; // keep at least this far above water
}

/** Height profile: terrain-following, smoothed, grade-limited, bridged over water. */
function profile(pts: P[], closed: boolean, o: ProfileOpts): { y: number[]; flags: Uint8Array; s: Float64Array } {
  if (closed) {
    // Profile a wrapped copy so smoothing and grade limits are continuous across the seam.
    const pad = Math.min(pts.length, 80);
    const ext = [...pts.slice(-pad), ...pts, ...pts.slice(0, pad)];
    const r = profile(ext, false, o);
    const n0 = pts.length;
    const s = new Float64Array(n0);
    for (let i = 1; i < n0; i++) s[i] = s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return { y: r.y.slice(pad, pad + n0), flags: r.flags.slice(pad, pad + n0), s };
  }
  const n = pts.length;
  const s = new Float64Array(n);
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let y = pts.map(([x, z]) => baseTerrain(x, z));
  const flags = new Uint8Array(n);
  // Bridge spans: anywhere the ground dips towards the water.
  const low = y.map((h) => h < WATER_Y + 2.2);
  let i = 0;
  while (i < n) {
    if (!low[i]) { i++; continue; }
    let j = i;
    while (j + 1 < n && low[j + 1]) j++;
    const a = Math.max(0, i - 3);
    const b = Math.min(n - 1, j + 3);
    const ya = Math.max(y[a], WATER_Y + 3.5);
    const yb = Math.max(y[b], WATER_Y + 3.5);
    for (let k = a; k <= b; k++) {
      const t = (s[k] - s[a]) / Math.max(1, s[b] - s[a]);
      y[k] = ya + (yb - ya) * t + 3.2 * Math.sin(Math.PI * t);
      if (k > a && k < b) flags[k] = 1;
    }
    i = j + 1;
  }
  // Moving-average smoothing (by distance).
  if (o.smooth > 0) {
    const src = y.slice();
    const half = o.smooth / 2;
    let lo = 0;
    let hi = 0;
    let sum = 0;
    for (let k = 0; k < n; k++) {
      while (hi < n && s[hi] <= s[k] + half) sum += src[hi++];
      while (s[lo] < s[k] - half) sum -= src[lo++];
      y[k] = sum / (hi - lo);
    }
  }
  // Grade limit both ways.
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 1; k < n; k++) {
      const d = (s[k] - s[k - 1]) * o.maxGrade;
      y[k] = Math.min(Math.max(y[k], y[k - 1] - d), y[k - 1] + d);
    }
    for (let k = n - 2; k >= 0; k--) {
      const d = (s[k + 1] - s[k]) * o.maxGrade;
      y[k] = Math.min(Math.max(y[k], y[k + 1] - d), y[k + 1] + d);
    }
  }
  if (o.minClear !== undefined) y = y.map((v) => Math.max(v, WATER_Y + o.minClear!));
  return { y, flags, s };
}

function makeRoad(id: string, name: string, kind: RoadKind, pts: P[], closed: boolean, o: ProfileOpts, sidewalks: boolean): Road {
  const { y, flags, s } = profile(pts, closed, o);
  const n = pts.length;
  const road: Road = {
    id, name, kind, width: ROAD_WIDTH[kind], closed,
    x: Float64Array.from(pts, (p) => p[0]), z: Float64Array.from(pts, (p) => p[1]),
    y: Float64Array.from(y), flags, s, length: s[n - 1] + (closed ? Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]) : 0),
    sidewalks,
  };
  // Tunnels: where the natural ground is far above the road.
  for (let k = 0; k < n; k++) {
    if (baseTerrain(road.x[k], road.z[k]) - road.y[k] > 7.5) road.flags[k] |= TUNNEL;
  }
  // Fill single-point gaps in tunnel runs so tunnels are continuous.
  for (let k = 1; k < n - 1; k++) {
    if (!(road.flags[k] & TUNNEL) && road.flags[k - 1] & TUNNEL && road.flags[k + 1] & TUNNEL) road.flags[k] |= TUNNEL;
  }
  // Short tunnel runs become deep cuttings instead.
  for (let k = 0; k < n; ) {
    if (!(road.flags[k] & TUNNEL)) { k++; continue; }
    let e = k;
    while (e + 1 < n && road.flags[e + 1] & TUNNEL) e++;
    if (e - k + 1 < 12) for (let q = k; q <= e; q++) road.flags[q] &= ~TUNNEL;
    k = e + 1;
  }
  return road;
}

const flatCity: ProfileOpts = { smooth: 0, maxGrade: 0.2 };

export function buildRoads(): Road[] {
  const roads: Road[] = [];
  const st = (id: string, name: string, kind: RoadKind, pts: P[], o = flatCity, sidewalks = true) =>
    roads.push(makeRoad(id, name, kind, resample(pts, 6, false), false, o, sidewalks));

  // --- The Grand Loop: north highway, east highway, coastal road, west highway.
  const coast: P[] = [];
  for (let x = 900; x >= -920; x -= 20) coast.push([x, coastRoadZ(x)]);
  const ringCorners: P[] = [[-980, HIGHWAY_Z], [960, HIGHWAY_Z], [960, coastRoadZ(960) - 10], ...coast, [-980, coastRoadZ(-980) - 10]];
  const ring = chaikin(resample(ringCorners, 110, true), 4, true);
  roads.push(makeRoad('ring', 'Revel Ring Highway', 'highway', resample(ring, 6, true), true, { smooth: 70, maxGrade: 0.06, minClear: 3.2 }, false));

  // --- Downtown grid.
  const avenueCols = new Set([-40]);
  const avenueRows = new Set([-40]);
  for (const x of DT_COLS) {
    const kind: RoadKind = avenueCols.has(x) ? 'avenue' : 'street';
    const z0 = x === -40 || x === 200 || x === -280 || x === 80 ? HIGHWAY_Z : DT_ROWS[0];
    const z1 = x === -40 || x === 200 || x === -400 ? coastRoadZ(x) : DT_ROWS[DT_ROWS.length - 1];
    st(`dt-col-${x}`, x === -40 ? 'Central Avenue' : `${Math.abs(x) / 40}th Street`, kind, [[x, z0], [x, z1]]);
  }
  for (const z of DT_ROWS) {
    const kind: RoadKind = avenueRows.has(z) ? 'avenue' : 'street';
    const x0 = z === -280 || z === 120 ? RES_COLS[RES_COLS.length - 1] : DT_COLS[0];
    const x1 = z === -40 ? IND_COLS[0] : DT_COLS[DT_COLS.length - 1];
    st(`dt-row-${z}`, z === -40 ? 'Market Street' : `Row ${z}`, kind, [[x0, z], [x1, z]]);
  }
  // Downtown row z=120 does not exist in DT_ROWS; connectors to the residential district:
  st('conn-120', 'Harbor Way', 'street', [[RES_COLS[RES_COLS.length - 1], 120], [DT_COLS[0], 120]]);
  st('conn-ind-320', 'Dock Road', 'street', [[DT_COLS[DT_COLS.length - 1], 320], [IND_COLS[0], 320]]);

  // --- Residential grid (west hills).
  for (const x of RES_COLS) st(`res-col-${x}`, `Elm ${x}`, 'residential', [[x, RES_ROWS[0]], [x, RES_ROWS[RES_ROWS.length - 1]]], { smooth: 30, maxGrade: 0.12 });
  for (const z of RES_ROWS) {
    const toRing = z > -260 && z < 300;
    st(`res-row-${z}`, `Oak ${z}`, 'residential', [[toRing ? -980 : RES_COLS[0], z], [RES_COLS[RES_COLS.length - 1], z]], { smooth: 30, maxGrade: 0.12 });
  }

  // --- Industrial grid (east of the river).
  for (const x of IND_COLS) st(`ind-col-${x}`, `Dock ${x}`, 'street', [[x, HIGHWAY_Z], [x, coastRoadZ(x)]], flatCity, false);
  for (const z of IND_ROWS) {
    if (z === -40 || z === 320) {
      st(`ind-row-${z}`, z === -40 ? 'Market Street East' : 'Dock Road East', z === -40 ? 'avenue' : 'street', [[IND_COLS[0], z], [960, z]], flatCity, false);
    } else st(`ind-row-${z}`, `Quay ${z}`, 'street', [[IND_COLS[0], z], [960, z]], flatCity, false);
  }

  // --- Mountain pass: switchbacks up to a tunnel through the ridge and back down.
  const pass: P[] = [
    [-220, HIGHWAY_Z], [-226, -560], [-270, -630], [-360, -690], [-400, -760], [-340, -820], [-230, -800],
    [-150, -830], [-110, -900], [-60, -950], [40, -962], [140, -950], [230, -905], [300, -840],
    [350, -770], [320, -700], [250, -650], [270, -585], [300, HIGHWAY_Z],
  ];
  roads.push(makeRoad('pass', 'Serpent Pass', 'mountain', resample(chaikin(resample(pass, 30, false), 3, false), 5, false), false, { smooth: 90, maxGrade: 0.1 }, false));
  joinJunctions(roads);
  return roads;
}

const PRIORITY: Record<RoadKind, number> = { highway: 0, coastal: 1, avenue: 2, street: 3, residential: 4, mountain: 5 };

/** Height of road `r` at its closest point to (x, z), if within `reach` of its centreline. */
function roadYNear(r: Road, x: number, z: number, reach: number): number | null {
  const n = r.x.length;
  const segs = r.closed ? n : n - 1;
  let best = reach * reach, y: number | null = null;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    const ax = r.x[i], az = r.z[i], dx = r.x[j] - ax, dz = r.z[j] - az;
    if (Math.abs(ax - x) > 60 + reach && Math.abs(r.x[j] - x) > 60 + reach) continue;
    const L2 = dx * dx + dz * dz || 1;
    let t = ((x - ax) * dx + (z - az) * dz) / L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d2 = (x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2;
    if (d2 < best) { best = d2; y = r.y[i] + (r.y[j] - r.y[i]) * t; }
  }
  return y;
}

/**
 * Make junctions meet at the same height: every point of a road that lies on a road of higher
 * priority takes that road's height (bridges and tunnels excepted), and the grade limit then
 * ramps the rest of the road into it. Without this, roads profiled separately can meet with a step.
 */
function joinJunctions(roads: Road[]) {
  const order = roads.map((r, i) => ({ r, i })).sort((a, b) => PRIORITY[a.r.kind] - PRIORITY[b.r.kind] || a.i - b.i);
  for (let oi = 1; oi < order.length; oi++) {
    const b = order[oi].r;
    const n = b.x.length;
    const pinned = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      if (b.flags[k] & (BRIDGE | TUNNEL)) continue;
      for (let oa = 0; oa < oi; oa++) {
        const a = order[oa].r;
        const y = roadYNear(a, b.x[k], b.z[k], a.width / 2 + 1);
        if (y === null) continue;
        const end = k === 0 || k === n - 1;
        // Interior crossings far apart in height are grade-separated on purpose; endpoints always join.
        if (!end && Math.abs(y - b.y[k]) > 4) continue;
        b.y[k] = y;
        pinned[k] = 1;
        break;
      }
    }
    if (!pinned.some((v) => v)) continue;
    const g = b.kind === 'mountain' ? 0.1 : b.kind === 'residential' ? 0.12 : 0.2;
    for (let pass = 0; pass < 3; pass++) {
      for (let k = 1; k < n; k++) if (!pinned[k]) {
        const d = (b.s[k] - b.s[k - 1]) * g;
        b.y[k] = Math.min(Math.max(b.y[k], b.y[k - 1] - d), b.y[k - 1] + d);
      }
      for (let k = n - 2; k >= 0; k--) if (!pinned[k]) {
        const d = (b.s[k + 1] - b.s[k]) * g;
        b.y[k] = Math.min(Math.max(b.y[k], b.y[k + 1] - d), b.y[k + 1] + d);
      }
    }
  }
}

// ---------------------------------------------------------------- queries

export interface RoadHit {
  road: Road;
  seg: number;
  t: number;
  dist: number;
  y: number;
  /** Signed lateral offset (+ = right of travel direction). */
  side: number;
}

export class RoadIndex {
  private cells = new Map<number, number[]>(); // packed (road<<20 | seg)
  constructor(public roads: Road[], private cell = 32) {
    roads.forEach((r, ri) => {
      const n = r.x.length;
      const segs = r.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % n;
        const pad = r.width / 2 + 24;
        const x0 = Math.floor((Math.min(r.x[i], r.x[j]) - pad) / cell);
        const x1 = Math.floor((Math.max(r.x[i], r.x[j]) + pad) / cell);
        const z0 = Math.floor((Math.min(r.z[i], r.z[j]) - pad) / cell);
        const z1 = Math.floor((Math.max(r.z[i], r.z[j]) + pad) / cell);
        for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
          const k = cx * 100003 + cz;
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          list.push((ri << 20) | i);
        }
      }
    });
  }

  /** Nearest road segment to (x, z) within ~24 m beyond the road edge, or null. */
  nearest(x: number, z: number, filter?: (r: Road) => boolean): RoadHit | null {
    const list = this.cells.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell));
    if (!list) return null;
    let best: RoadHit | null = null;
    for (const packed of list) {
      const r = this.roads[packed >> 20];
      if (filter && !filter(r)) continue;
      const i = packed & 0xfffff;
      const j = (i + 1) % r.x.length;
      const ax = r.x[i], az = r.z[i];
      const dx = r.x[j] - ax, dz = r.z[j] - az;
      const L2 = dx * dx + dz * dz || 1;
      let t = ((x - ax) * dx + (z - az) * dz) / L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = ax + dx * t, pz = az + dz * t;
      const dist = Math.hypot(x - px, z - pz);
      if (!best || dist < best.dist) {
        const L = Math.sqrt(L2);
        const side = ((x - ax) * -dz + (z - az) * dx) / L; // right of travel = (-dz, dx)
        best = { road: r, seg: i, t, dist, y: r.y[i] + (r.y[j] - r.y[i]) * t, side };
      }
    }
    return best;
  }
}
