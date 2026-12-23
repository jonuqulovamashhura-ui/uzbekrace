// Race routes through the city. A route is a polyline that follows roads, plus checkpoint gates
// and a starting grid derived from it. Routes are "maps" in the lobby.

import type { RaceMode } from '../configuration/game';
import { RACE } from '../configuration/game';
import type { Road } from './roads';
import { getWorld } from './world';

export interface Gate {
  x: number; z: number; y: number;
  /** Unit direction of travel through the gate. */
  dx: number; dz: number;
  halfWidth: number;
  /** Distance along the route. */
  s: number;
}

export interface GridSlot { x: number; z: number; yaw: number }

/**
 * A circuit's pit box: a marked bay in the kerb lane on the first straight after the start line.
 * Stop in it during a race with tyre wear and fuel on, and the crew refuels the car and fits new
 * tyres. (x, z) is its centre; (dx, dz) the direction of travel.
 */
export interface PitBox {
  x: number; z: number; y: number;
  dx: number; dz: number;
  halfLen: number; halfWidth: number;
  /** Distance along the route. */
  s: number;
}

/** Whether a point is inside the pit box, grown by `margin` metres on every side. */
export function inPitBox(pit: PitBox, x: number, z: number, margin = 0) {
  const rx = x - pit.x, rz = z - pit.z;
  const along = rx * pit.dx + rz * pit.dz;
  const across = -rx * pit.dz + rz * pit.dx;
  return Math.abs(along) <= pit.halfLen + margin && Math.abs(across) <= pit.halfWidth + margin;
}

export interface RouteDef {
  id: string;
  name: string;
  description: string;
  loop: boolean;
  modes: RaceMode[];
  defaultLaps: number;
  /**
   * Limp-mode limit (km/h) for a car that runs dry here, when not the default 45: long fast
   * routes get a little more so running dry does not cost a whole race.
   */
  limpKmh?: number;
}

export interface Route extends RouteDef {
  x: number[];
  z: number[];
  y: number[];
  s: number[];
  length: number;
  width: number[];
  gates: Gate[]; // circuits: gate 0 is the start/finish line. Sprints: last gate is the finish.
  grid: GridSlot[];
  startYaw: number;
  /** Circuits only. */
  pit: PitBox | null;
}

export const ROUTE_DEFS: RouteDef[] = [
  { id: 'downtown', name: 'Downtown Circuit', description: 'Tight 90° corners between the towers of UzbekRace. 1.9 km.', loop: true, modes: ['circuit', 'timetrial'], defaultLaps: 3 },
  { id: 'grandloop', name: 'Grand Loop', description: 'The ring highway: bridges, coastline and long sweepers. 6 km.', loop: true, modes: ['circuit', 'timetrial'], defaultLaps: 1, limpKmh: 60 },
  { id: 'harbor', name: 'Harbor Circuit', description: 'Docks, Market Street bridge and the industrial quays. 2.7 km.', loop: true, modes: ['circuit', 'timetrial'], defaultLaps: 2 },
  { id: 'pass', name: 'Serpent Pass', description: 'From downtown up the mountain switchbacks, through the summit tunnel and down to the docks. Sprint.', loop: false, modes: ['sprint', 'timetrial'], defaultLaps: 1 },
  { id: 'coast', name: 'Coastline Run', description: 'East to west along the beach road and over the river mouth. Sprint.', loop: false, modes: ['sprint', 'timetrial'], defaultLaps: 1 },
  { id: 'drag', name: 'Highway Drag', description: '800 m flat out on the northern highway.', loop: false, modes: ['drag'], defaultLaps: 1 },
];

type P = [number, number];

function roadSlice(road: Road, from: P, to: P, forwardOnLoop = true): P[] {
  const nearestIdx = (p: P) => {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < road.x.length; i++) {
      const d = Math.hypot(road.x[i] - p[0], road.z[i] - p[1]);
      if (d < bd) { bd = d; bi = i; }
    }
    return bi;
  };
  const a = nearestIdx(from), b = nearestIdx(to);
  const out: P[] = [];
  const n = road.x.length;
  if (road.closed) {
    const step = forwardOnLoop ? 1 : -1;
    for (let i = a; ; i = (i + step + n) % n) { out.push([road.x[i], road.z[i]]); if (i === b) break; }
  } else {
    const step = b >= a ? 1 : -1;
    for (let i = a; i !== b + step; i += step) out.push([road.x[i], road.z[i]]);
  }
  return out;
}

function routePoints(id: string): P[] {
  const w = getWorld();
  const road = (rid: string) => w.roads.find((r) => r.id === rid)!;
  const ring = road('ring');
  switch (id) {
    case 'downtown':
      return [[-40, 260], [-40, -280], [200, -280], [200, -40], [320, -40], [320, 320], [-40, 320]];
    case 'harbor':
      return [[-40, 20], [-40, -40], [600, -40], [720, -40], [720, 200], [850, 200], [850, 440], [600, 440], [600, 320], [320, 320], [320, 80], [-40, 80]];
    case 'grandloop': {
      const pts = roadSlice(ring, [-500, -500], [-520, -500], true);
      return pts;
    }
    case 'pass': {
      const pass = roadSlice(road('pass'), [-220, -500], [300, -500]);
      return [[-40, -160], [-40, -500], ...roadSlice(ring, [-46, -500], [-214, -500], false), ...pass, ...roadSlice(ring, [306, -500], [700, -500], true), [720, -500], [720, -380]];
    }
    case 'coast':
      return roadSlice(ring, [880, 560], [-860, 560], true);
    case 'drag':
      return [[-650, -500], [150, -500]];
    default:
      throw new Error(`unknown route ${id}`);
  }
}

function densify(pts: P[], loop: boolean, step = 4): P[] {
  const out: P[] = [];
  const n = pts.length;
  const segs = loop ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const k = Math.max(1, Math.ceil(L / step));
    for (let j = 0; j < k; j++) out.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]);
  }
  if (!loop) out.push(pts[n - 1]);
  // Drop near-duplicates.
  return out.filter((p, i) => i === 0 || Math.hypot(p[0] - out[i - 1][0], p[1] - out[i - 1][1]) > 0.5);
}

const cache = new Map<string, Route>();

export function getRoute(id: string): Route {
  const hit = cache.get(id);
  if (hit) return hit;
  const def = ROUTE_DEFS.find((d) => d.id === id);
  if (!def) throw new Error(`unknown route ${id}`);
  const w = getWorld();
  const pts = densify(routePoints(id), def.loop);
  const x = pts.map((p) => p[0]);
  const z = pts.map((p) => p[1]);
  const y = pts.map((p) => w.heightAt(p[0], p[1]));
  const width = pts.map((p) => w.roadIndex.nearest(p[0], p[1])?.road.width ?? 12);
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]));
  const length = s[s.length - 1] + (def.loop ? Math.hypot(x[0] - x[x.length - 1], z[0] - z[z.length - 1]) : 0);

  const dirAt = (i: number) => {
    const n = pts.length;
    const a = def.loop ? (i - 2 + n) % n : Math.max(0, i - 2);
    const b = def.loop ? (i + 2) % n : Math.min(n - 1, i + 2);
    const dx = x[b] - x[a], dz = z[b] - z[a];
    const L = Math.hypot(dx, dz) || 1;
    return [dx / L, dz / L] as const;
  };

  // Gates: regular spacing, plus every sharp change in direction.
  const gates: Gate[] = [];
  const spacing = def.id === 'drag' ? 200 : def.id === 'grandloop' ? 150 : 90;
  const startIdx = 0;
  let lastS = -Infinity;
  for (let i = startIdx; i < pts.length; i++) {
    const [dx, dz] = dirAt(i);
    const [pdx, pdz] = dirAt(Math.max(0, i - 3));
    const turn = 1 - (dx * pdx + dz * pdz);
    const sharp = turn > 0.25 && s[i] - lastS > 25;
    if (i === 0 || s[i] - lastS >= spacing || sharp) {
      if (!def.loop && i === 0) { lastS = 0; continue; } // sprints start behind their first gate
      gates.push({ x: x[i], z: z[i], y: y[i], dx, dz, halfWidth: width[i] / 2 + 7, s: s[i] });
      lastS = s[i];
    }
  }
  if (def.loop) {
    // Make sure the last gate isn't on top of the start line.
    while (gates.length > 2 && length - gates[gates.length - 1].s < 30) gates.pop();
  } else {
    // Finish gate at the very end.
    const i = pts.length - 1;
    const [dx, dz] = dirAt(i);
    while (gates.length && s[i] - gates[gates.length - 1].s < 40) gates.pop();
    gates.push({ x: x[i], z: z[i], y: y[i], dx, dz, halfWidth: width[i] / 2 + 7, s: s[i] });
  }

  // Grid: behind the start along the reversed route direction.
  const [sdx, sdz] = dirAt(0);
  const startYaw = Math.atan2(-sdx, -sdz);
  const cols = width[0] >= 16 ? 3 : 2;
  const grid: GridSlot[] = [];
  const back = (dist: number): [number, number, number, number] => {
    // Walk backwards along the route (loops wrap; sprints extend straight back).
    if (def.loop) {
      let target = length - dist;
      if (target < 0) target += length;
      let i = s.findIndex((v) => v >= target);
      if (i < 0) i = pts.length - 1;
      const [dx, dz] = dirAt(i);
      return [x[i], z[i], dx, dz];
    }
    return [x[0] - sdx * dist, z[0] - sdz * dist, sdx, sdz];
  };
  for (let k = 0; k < 20; k++) {
    const row = Math.floor(k / cols), col = k % cols;
    const [bx, bz, dx, dz] = back((def.loop ? 10 : 6) + row * RACE.GRID_ROW_SPACING + (col % 2) * 2);
    const lateral = (col - (cols - 1) / 2) * RACE.GRID_COLUMN_SPACING;
    grid.push({ x: bx + -dz * lateral, z: bz + dx * lateral, yaw: Math.atan2(-dx, -dz) });
  }
  // Pit box: the first straight stretch 45–300 m past the start line, in the right-hand (kerb)
  // lane, so a car can pull in, stop, and rejoin before the first corner.
  let pit: PitBox | null = null;
  if (def.loop) {
    const straightAt = (i: number) => {
      const [dx, dz] = dirAt(i);
      for (let j = 0; j < pts.length; j++) {
        const k = (i + j) % pts.length;
        const d = Math.abs(s[k] - s[i]);
        if (j > 0 && d > 30) break;
        const [ex, ez] = dirAt(k);
        if (dx * ex + dz * ez < 0.996) return false;
      }
      for (let j = 1; j < pts.length; j++) {
        const k = (i - j + pts.length) % pts.length;
        if (Math.abs(s[i] - s[k]) > 20) break;
        const [ex, ez] = dirAt(k);
        if (dx * ex + dz * ez < 0.996) return false;
      }
      return true;
    };
    let at = pts.findIndex((_, i) => s[i] >= 45 && s[i] <= 300 && straightAt(i));
    if (at < 0) at = s.findIndex((v) => v >= 60);
    const [dx, dz] = dirAt(at);
    const halfWidth = 1.8;
    const lateral = Math.max(2.2, width[at] / 2 - halfWidth - 0.6);
    pit = { x: x[at] - dz * lateral, z: z[at] + dx * lateral, y: y[at], dx, dz, halfLen: 4.5, halfWidth, s: s[at] };
  }
  const route: Route = { ...def, x, z, y, s, length, width, gates, grid, startYaw, pit };
  cache.set(id, route);
  return route;
}

export const routesForMode = (mode: RaceMode) => ROUTE_DEFS.filter((d) => d.modes.includes(mode));


