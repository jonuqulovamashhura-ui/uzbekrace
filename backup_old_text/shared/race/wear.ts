// Race wear: how far a car is fuelled and shod for. Shared so the server sets it up and tools and
// tests measure it the same way. The physics itself is in shared/physics/vehicle.ts (raceLen,
// fuel, wear on VehicleState).

import { inPitBox, type PitBox, type Route } from '../maps/routes';
import { PIT, type RaceMode, type WearMode } from '../configuration/game';
import type { VehicleState } from '../physics/vehicle';

/** The distance of a race on this route: laps of a circuit, or the route once for a sprint. */
export function raceDistance(route: Route, laps: number) {
  return route.loop ? route.length * Math.max(1, laps) : route.length;
}

const ONE_STOP_ALLOWANCE = 1.1;

/** Whether a one-stop race is possible: a circuit with a pit box and at least two laps. */
export const oneStopPossible = (route: Route | null, laps: number) => !!route?.pit && laps >= 2;

/**
 * The distance a tank of fuel and a set of tyres are sized for (a stint), or 0 for no wear and
 * fuel use: free roam, drag races (800 m, nothing to manage) and rooms that switch it off.
 */
export function wearDistance(mode: RaceMode, route: Route | null, laps: number, wear: WearMode) {
  if (wear === 'off' || !route || mode === 'freeroam' || mode === 'drag') return 0;
  // One stop: a tank and a set of tyres last half the laps, rounded up, plus 10% for the run from
  // the grid and into the box. The box only comes round once a lap, so this is the longest stint
  // a one-stop race can need (stop at half distance, or on the lap either side for an odd count),
  // while the whole race is clearly out of reach.
  return wear === 'one-stop' && oneStopPossible(route, laps) ? route.length * Math.ceil(laps / 2) * ONE_STOP_ALLOWANCE : raceDistance(route, laps);
}

/** Whether a race (or the lobby's chosen settings) has tyre wear and fuel, and so pit stops. */
export const pitsOn = (s?: { mode: RaceMode; wear?: WearMode } | null) =>
  !!s && (s.wear ?? 'on') !== 'off' && s.mode !== 'freeroam' && s.mode !== 'drag';

/**
 * The server's rule for a car at the pit box, checked every tick of a race (the server owns it;
 * shared so tools can simulate races with stops). `outside`: not in the box, which re-arms it;
 * `start`: begin a stop now (set `s.pit`); `none`: in the box, but no stop.
 * A stop starts for a racing car with wear on that is stopped in the box, has used anything and
 * has left the box since its last stop (`armed`).
 */
export function pitEntry(pit: PitBox | null, s: VehicleState, armed: boolean): 'outside' | 'start' | 'none' {
  if (!pit || s.raceLen <= 0 || s.pit > 0) return 'none';
  if (!inPitBox(pit, s.p[0], s.p[2], 1.2)) return 'outside';
  const speed = Math.hypot(s.v[0], s.v[1], s.v[2]);
  if (!armed || speed > PIT.ENTRY_SPEED || (s.fuel > 0.995 && s.wear < 0.005)) return 'none';
  return 'start';
}

/** The limp-mode limit (m/s) for cars that run dry on this route (VehicleState.limp). */
export const limpSpeed = (route: Route | null) => (route?.limpKmh ?? 45) / 3.6;
