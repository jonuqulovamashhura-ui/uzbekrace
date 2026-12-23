// Checkpoint gates, lap counting and ranking. Pure functions over positions so they can be unit
// tested and run identically on the server (authoritative) and client (HUD hints only).

import type { Gate, Route } from '../maps/routes';

export interface Progress {
  nextGate: number;
  lap: number; // completed laps
  finished: boolean;
  finishTick: number | null;
  lapStartTick: number;
  bestLap: number | null; // ticks
  lastLap: number | null;
  lastGateTick: number;
  dnf: boolean;
  /** Circuits: the car has crossed the start line once (lap 1 under way). */
  lapStarted: boolean;
}

export function newProgress(startTick: number): Progress {
  return { nextGate: 0, lap: 0, finished: false, finishTick: null, lapStartTick: startTick, bestLap: null, lastLap: null, lastGateTick: startTick, dnf: false, lapStarted: false };
}

/**
 * Did the segment a -> b (XZ) pass through the gate in its direction of travel?
 * The gate is a line segment centred on (x, z), perpendicular to (dx, dz).
 */
export function crossesGate(g: Gate, ax: number, az: number, bx: number, bz: number) {
  const da = (ax - g.x) * g.dx + (az - g.z) * g.dz;
  const db = (bx - g.x) * g.dx + (bz - g.z) * g.dz;
  if (!(da < 0 && db >= 0)) return false;
  const t = da / (da - db);
  const px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
  const lateral = (px - g.x) * -g.dz + (pz - g.z) * g.dx;
  return Math.abs(lateral) <= g.halfWidth;
}

export type GateEvent = { kind: 'gate'; gate: number } | { kind: 'lap'; lapTicks: number } | { kind: 'finish' };

/**
 * Advance progress for a car moving from a to b during tick `tick`. Only the next gate in order
 * counts, which makes skipping checkpoints (shortcuts, teleports) useless.
 */
export function advance(p: Progress, route: Route, laps: number, ax: number, az: number, bx: number, bz: number, tick: number): GateEvent[] {
  const events: GateEvent[] = [];
  if (p.finished || p.dnf) return events;
  const gates = route.gates;
  // At most one gate per tick: gates are far apart compared to one tick of travel.
  const g = gates[p.nextGate];
  if (!crossesGate(g, ax, az, bx, bz)) return events;
  p.lastGateTick = tick;
  if (route.loop) {
    const gi = p.nextGate;
    p.nextGate = (p.nextGate + 1) % gates.length;
    if (gi === 0) {
      if (!p.lapStarted) {
        p.lapStarted = true; // first crossing of the line from the grid: lap 1 begins (its time runs from GO)
        events.push({ kind: 'gate', gate: 0 });
        return events;
      }
      const lapTicks = tick - p.lapStartTick;
      p.lap++;
      p.lastLap = lapTicks;
      if (p.bestLap === null || lapTicks < p.bestLap) p.bestLap = lapTicks;
      p.lapStartTick = tick;
      events.push({ kind: 'lap', lapTicks });
      if (p.lap >= laps) {
        p.finished = true;
        p.finishTick = tick;
        events.push({ kind: 'finish' });
      }
    } else events.push({ kind: 'gate', gate: gi });
  } else {
    const gi = p.nextGate;
    p.nextGate++;
    if (gi === gates.length - 1) {
      const t = tick - p.lapStartTick;
      p.lap = 1;
      p.lastLap = t;
      p.bestLap = t;
      p.finished = true;
      p.finishTick = tick;
      events.push({ kind: 'finish' });
    } else events.push({ kind: 'gate', gate: gi });
  }
  return events;
}

/** Distance (m) covered along the race, used to rank cars between gates. */
export function raceDistance(p: Progress, route: Route, x: number, z: number) {
  const gates = route.gates;
  const L = route.length;
  if (route.loop) {
    const laps = p.lap + (p.lapStarted ? 0 : -1);
    const prevIdx = (p.nextGate - 1 + gates.length) % gates.length;
    const prev = gates[prevIdx];
    const next = gates[p.nextGate];
    let segLen = next.s - prev.s;
    if (segLen <= 0) segLen += L;
    const dNext = Math.hypot(next.x - x, next.z - z);
    const along = Math.max(0, Math.min(segLen, segLen - dNext));
    const base = p.nextGate === 0 ? (p.lapStarted ? prev.s : 0) : prev.s;
    return laps * L + base + (p.nextGate === 0 && !p.lapStarted ? -Math.min(dNext, 200) : along);
  }
  const next = gates[Math.min(p.nextGate, gates.length - 1)];
  const prevS = p.nextGate > 0 ? gates[p.nextGate - 1].s : 0;
  const segLen = next.s - prevS;
  const dNext = Math.hypot(next.x - x, next.z - z);
  return prevS + Math.max(-50, segLen - dNext);
}

export interface RankEntry { slot: number; p: Progress; distance: number; joinOrder: number }

/** Finished cars by finish tick; then everyone else by distance covered; DNF last. */
export function rank(entries: RankEntry[], bestLapRanking = false): RankEntry[] {
  return [...entries].sort((a, b) => {
    if (a.p.dnf !== b.p.dnf) return a.p.dnf ? 1 : -1;
    if (bestLapRanking) {
      const la = a.p.bestLap ?? Infinity, lb = b.p.bestLap ?? Infinity;
      if (la !== lb) return la - lb;
    }
    if (a.p.finished !== b.p.finished) return a.p.finished ? -1 : 1;
    if (a.p.finished && b.p.finished) return (a.p.finishTick! - b.p.finishTick!) || a.joinOrder - b.joinOrder;
    return b.distance - a.distance || a.joinOrder - b.joinOrder;
  });
}

/** Is the car heading against the route? Uses the nearest route point's direction. */
export function wrongWay(route: Route, x: number, z: number, vx: number, vz: number) {
  const sp = Math.hypot(vx, vz);
  if (sp < 4) return false;
  let bi = 0, bd = Infinity;
  for (let i = 0; i < route.x.length; i += 2) {
    const d = (route.x[i] - x) ** 2 + (route.z[i] - z) ** 2;
    if (d < bd) { bd = d; bi = i; }
  }
  const j = Math.min(route.x.length - 1, bi + 2);
  const i = j === bi ? bi - 2 : bi;
  const dx = route.x[j] - route.x[i], dz = route.z[j] - route.z[i];
  const L = Math.hypot(dx, dz) || 1;
  return (dx * vx + dz * vz) / (L * sp) < -0.5 && bd < 30 * 30;
}
