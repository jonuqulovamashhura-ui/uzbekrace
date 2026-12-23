// A simple route-following driver. Used by load-test bots and integration tests (never by the
// server on behalf of players): it looks ahead along the route polyline, steers toward that point
// and lifts or brakes before sharp corners. In races with fuel and tyre wear it also makes pit
// stops: on each lap it decides, before the pit box, whether to stop, then pulls into the box and
// waits for the crew.

import type { Route } from '../maps/routes';
import type { VehicleInput, VehicleState } from '../physics/vehicle';
import { rotate } from '../math/vec';
import { PIT } from '../configuration/game';
import { NITRO_REGEN } from '../physics/spec';

/**
 * Pit plan: `none` (racing), `in` (heading for the box this lap), `service` (stopped, the crew at
 * work), `done` (stopped once already: bots make at most one stop).
 */
export type PitPlan = 'none' | 'in' | 'service' | 'done';

export interface Autopilot {
  hint: number; stuck: number; reverse: number; aggression: number; wheelbase: number; maxSteer: number;
  pit: PitPlan;
  /** The pit decision for this lap has been made (cleared once the box is behind the car). */
  pitDecided: boolean;
  /** Seconds stopped in the box waiting for a stop to start. */
  pitWait: number;
  /** Nitrous is firing (kept on until the straight ends or the bottle is empty). */
  nos: boolean;
  /**
   * This race so far, not counting nitrous: fuel burnt (share of a tank) and metres driven, for
   * the bot's own cruising fuel rate.
   */
  burnt: number; driven: number; lastFuel: number;
  /** This race so far: seconds and metres driven, for the bot's average speed. */
  raceTime: number; raceDist: number;
  /**
   * Whether this bot defends its position on the last lap. Off by default: measured, it did not
   * keep bots ahead any more often and it added contacts (docs/VEHICLE_PHYSICS.md).
   */
  defend: boolean;
  /** Metres right (+) or left (-) of the route centreline the bot is driving, and aiming for. */
  lane: number; laneWant: number;
  /** What the bot is doing about other racers this step, for benches and debugging. */
  craft: 'none' | 'defend' | 'avoid' | 'follow';
  /** The side (-1 left, +1 right) a bot has committed to for getting past the car ahead, or 0. */
  passSide: number;
  /** Seconds left of defending, and where the threat last was across the road (m). */
  threat: number; threatLat: number;
  /** Steering nudge (-1..1, + = right) away from a car alongside that is too close. */
  shove: number;
  /** Seconds this bot has spent close behind another car in its lane. */
  stuckBehind: number;
  /**
   * The car has got going at least once. Until then it is not stuck, only waiting (on the grid
   * through the countdown, when the car is held).
   */
  moved: boolean;
}

export const newAutopilot = (aggression = 1, car: { wheelbase?: number; maxSteer?: number } = {}): Autopilot =>
  ({ hint: 0, stuck: 0, reverse: 0, aggression, wheelbase: car.wheelbase ?? 2.6, maxSteer: car.maxSteer ?? 0.6, pit: 'none', pitDecided: false, pitWait: 0, nos: false, burnt: 0, driven: 0, lastFuel: -1, raceTime: 0, raceDist: 0, defend: false, lane: 0, laneWant: 0, craft: 'none', passSide: 0, stuckBehind: 0, moved: false, shove: 0, threat: 0, threatLat: 0 });

/** Another racer, as a bot sees it: position and velocity on the ground plane. */
export interface Rival { x: number; z: number; vx: number; vz: number }

/**
 * What a bot knows about the race besides its car: the distance it still has to drive (m), and
 * the other racers (not traffic).
 */
export interface RaceInfo { remaining: number; rivals?: Rival[] }

/** Share of a stint's fuel load a bot plans to burn per stint length (a clean drive uses ~85%). */
const BOT_FUEL_USE = 0.92;
/** Fuel (share of a tank) a bot takes on at a stop beyond what finishing needs, for nitrous. */
const PIT_NOS_FUEL = 0.06;
/** Braking (m/s²) for the stop in the box: gentle, so it lands in the bay. */
const PIT_DECEL = 3;

/**
 * Whether to stop on this pass of the box. A bot stops on the last lap it can: when its fuel will
 * not take it round to the box again but it has further than that to go to the finish, or when
 * its tyres are nearly gone with half a lap or more left.
 */
export function wantsPit(route: Route, s: VehicleState, race: RaceInfo) {
  if (!route.pit || s.raceLen <= 0) return false;
  const range = (Math.max(0, s.fuel) * s.raceLen) / BOT_FUEL_USE;
  const toBoxAgain = route.length * 1.04;
  if (range < toBoxAgain && race.remaining > range) return true;
  return s.wear > 0.85 && race.remaining > route.length * 0.5;
}

function nearestIndex(route: Route, x: number, z: number, hint: number) {
  const n = route.x.length;
  let best = hint, bestD = Infinity;
  // Search a window around the last known index, then fall back to a full scan when lost.
  for (let k = -20; k <= 60; k++) {
    let i = hint + k;
    if (route.loop) i = (i + n) % n; else if (i < 0 || i >= n) continue;
    const d = (route.x[i] - x) ** 2 + (route.z[i] - z) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  if (bestD > 40 * 40) {
    for (let i = 0; i < n; i++) {
      const d = (route.x[i] - x) ** 2 + (route.z[i] - z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
  }
  return best;
}

function pointAhead(route: Route, i: number, dist: number): [number, number] {
  const n = route.x.length;
  let j = i, acc = 0;
  while (acc < dist) {
    const k = route.loop ? (j + 1) % n : Math.min(n - 1, j + 1);
    if (k === j) {
      // Past the end of a sprint: keep going straight.
      const a = Math.max(0, n - 2);
      const dx = route.x[n - 1] - route.x[a], dz = route.z[n - 1] - route.z[a];
      const L = Math.hypot(dx, dz) || 1;
      return [route.x[n - 1] + (dx / L) * (dist - acc), route.z[n - 1] + (dz / L) * (dist - acc)];
    }
    acc += Math.hypot(route.x[k] - route.x[j], route.z[k] - route.z[j]);
    j = k;
  }
  return [route.x[j], route.z[j]];
}

/**
 * The tightest curvature (1/m) along the route within `dist` metres ahead, measured over 20 m
 * chords so the polyline's small kinks do not count. A gentle sweeper is "straight enough" for
 * flat-out speed when curvature × speed² (the sideways g it asks for) stays small.
 */
function curvatureAhead(route: Route, i: number, dist: number) {
  const step = 20;
  let worst = 0;
  let [px, pz] = pointAhead(route, i, 0);
  let [cx, cz] = pointAhead(route, i, step);
  for (let d = step; d <= dist; d += step / 2) {
    const [nx, nz] = pointAhead(route, i, d + step);
    let turn = Math.abs(Math.atan2(nz - cz, nx - cx) - Math.atan2(cz - pz, cx - px));
    if (turn > Math.PI) turn = Math.PI * 2 - turn;
    worst = Math.max(worst, turn / step);
    [px, pz] = pointAhead(route, i, d - step / 2);
    [cx, cz] = pointAhead(route, i, d + step / 2);
  }
  return worst;
}

/**
 * Sideways g (m/s²) a bot is willing to pull while boosting, to start and to keep a burst. A bot
 * plans its corner speeds for 0.7 g, so this leaves grip to spare for the extra speed.
 */
const NOS_LAT = 0.5 * 9.81, NOS_LAT_KEEP = 0.58 * 9.81;
/** Sideways g (m/s²) the road ahead may ask for at 52 m/s for a bot to run faster than 40 m/s. */
const FAST_LAT = 0.7 * 9.81;

/**
 * Nitrous on straights and fast sweepers: fire it when the car has grip to spare (it is not
 * cornering hard now, and the road for the next couple of seconds asks for little sideways g even
 * at a higher speed), it is below its target speed with the next real corner far enough off to
 * brake for, and keep it on until that stops being true or the bottle is empty, so the boost
 * comes in long bursts where it pays rather than stabs out of corners. In races with fuel it is
 * saved when the fuel left would not reach the finish with it.
 */
function wantsNitro(ap: Autopilot, route: Route, s: VehicleState, vFwd: number, target: number, angle: number, race?: RaceInfo) {
  if (ap.pit === 'in' || ap.reverse > 0) return false;
  if (s.nitro <= 0 || (!ap.nos && s.nitro < NOS_START)) return false;
  // Once a burst is on, it holds through a little more.
  const lat = ap.nos ? NOS_LAT_KEEP : NOS_LAT;
  if (vFwd < 18 || vFwd > target - 2 || Math.abs(angle) > (ap.nos ? 0.2 : 0.12)) return false;
  if (Math.abs(vFwd * s.w[1]) > lat) return false; // cornering hard right now
  const vNext = vFwd + 6;
  if (curvatureAhead(route, ap.hint, Math.max(60, vFwd * 2.5)) * vNext * vNext > lat) return false;
  if (plannedSpeed(route, ap.hint, 0.7 * ap.aggression) < vFwd + 6) return false;
  // A burst starts only with a little more than that, so it does not flicker at the limit.
  // Before a circuit's last lap, the fuel for a full last-lap bottle is kept back too.
  const lastLapFuel = route.loop && race && race.remaining > route.length ? bottleFuel(ap, s) : 0;
  if (race && s.raceLen > 0 && s.fuel < fuelToFinish(ap, s, race.remaining) + lastLapFuel + (ap.nos ? 0 : 0.015)) return false;
  if (race && !lastLapNitro(ap, route, s, race)) return false;
  return true;
}

/** Seconds of boost in a full bottle (the nitrous upgrade's capacity). */
const BOTTLE_S = 6;

/**
 * The extra fuel (share of a tank) a full bottle burns: nitrous adds 80% to the burn at full
 * throttle, over about 40 m/s × BOTTLE_S of road, at this bot's cruising rate.
 */
function bottleFuel(ap: Autopilot, s: VehicleState) {
  return cruiseRate(ap, s) * 0.9 * 40 * BOTTLE_S;
}

// ---- Racecraft -------------------------------------------------------------------------------

/** Car length and width (m) bots allow for when judging gaps. */
const CAR_LEN = 4.6, CAR_W = 2.0;
/** How far back (m) a defender watches for a chaser closing on it. */
const DEFEND_RANGE = 20;
/** How close behind (m) a car is a threat whether or not it is closing. */
const DEFEND_CLOSE = 10;
/** Seconds a defender keeps defending after the threat last showed, so it does not flicker. */
const DEFEND_HOLD = 1.5;
/** Braking (m/s²) a bot keeps in hand when closing on the car ahead. */
const FOLLOW_DECEL = 4;
/** Centre-to-centre distance (m) across the road a bot leaves when going past a car. */
const PASS_GAP = CAR_W + 1.4;
/** How close (m) a chaser can be before a defender stops moving and holds its line. */
const DEFEND_LATE = 10;
/** A defender moves across only while the chaser is at least this many seconds from reaching it. */
const DEFEND_REACH = 1.5;
/** Sideways speed (m/s) at which a defender moves across: one steady move, not a weave. */
const DEFEND_MOVE = 2.5;
/** Sideways speed (m/s) at which a bot moves out to get round a car ahead. */
const AVOID_MOVE = 4;
/** Sideways speed (m/s) at which a bot drifts back to the racing line. */
const RETURN_MOVE = 1.5;
/** A turn of the road (rad) within the next few seconds that a defender covers the inside of. */
const CORNER_TURN = 0.35;

/** The road at route point i: a point on it, its direction and its right-hand side. */
function roadFrame(route: Route, i: number) {
  const n = route.x.length;
  const j = route.loop ? (i + 1) % n : Math.min(n - 1, i + 1);
  const a = j === i ? Math.max(0, i - 1) : i;
  const dx = route.x[j] - route.x[a], dz = route.z[j] - route.z[a];
  const L = Math.hypot(dx, dz) || 1;
  return { x: route.x[a], z: route.z[a], tx: dx / L, tz: dz / L, nx: -dz / L, nz: dx / L };
}

/** Signed turn (rad, + = right) of the road between here and `dist` metres ahead. */
function turnAhead(route: Route, i: number, dist: number) {
  const f = roadFrame(route, i);
  const [ax, az] = pointAhead(route, i, dist);
  const [bx, bz] = pointAhead(route, i, dist + 20);
  const dx = bx - ax, dz = bz - az;
  return Math.atan2(f.tx * dz - f.tz * dx, f.tx * dx + f.tz * dz);
}

/** The widest a bot sets its lane off the centreline, leaving its own half-width and a margin. */
function maxLane(route: Route, i: number) {
  return Math.max(0, (route.width[i] ?? 12) / 2 - CAR_W / 2 - 0.8);
}

/**
 * Racecraft, run each step before steering: sets the bot's lane across the road and returns a
 * speed cap (m/s, Infinity for none).
 * - Every bot keeps off the car ahead: if it is closing on one in its lane, it moves out to
 *   whichever side has room (nearest its own line), and if neither has, it follows rather than
 *   hitting it.
 * - On the last lap (in a sprint, the whole race) a bot with `defend` on covers the nearest car
 *   behind within DEFEND_RANGE that is not dropping back: it takes the inside before a corner and
 *   mirrors the chaser's line on a straight, so the chaser has to go round the outside or out-brake
 *   it. It never moves across onto a car that is already alongside.
 */
function racecraft(ap: Autopilot, route: Route, s: VehicleState, x: number, z: number, vFwd: number, dt: number, race?: RaceInfo) {
  ap.craft = 'none';
  const f = roadFrame(route, ap.hint);
  const half = maxLane(route, ap.hint);
  const myLat = (x - f.x) * f.nx + (z - f.z) * f.nz;
  const myS = route.s[ap.hint] + (x - f.x) * f.tx + (z - f.z) * f.tz;
  let want = 0, move = RETURN_MOVE, cap = Infinity;
  /** The nearest threat behind: where it is, and seconds until it reaches this car. */
  let behind: { along: number; lat: number; reach: number } | null = null;
  let ahead: { along: number; lat: number; v: number } | null = null;
  let tailing = false;
  /** The nearest car ahead that overlaps this one across the road. */
  let front: { along: number; v: number } | null = null;
  /** Cars level with this one (within a car's length or so), to keep clear of sideways. */
  const beside: { lat: number; along: number }[] = [];
  ap.shove = 0;
  for (const r of race?.rivals ?? []) {
    if (Math.abs(r.x - x) > 60 || Math.abs(r.z - z) > 60) continue;
    // Place it on the route at its own nearest point, so a bend between the two cars does not
    // skew where it is: how far ahead along the road, and how far across it.
    const ri = nearestIndex(route, r.x, r.z, ap.hint);
    const g = roadFrame(route, ri);
    let along = route.s[ri] + (r.x - g.x) * g.tx + (r.z - g.z) * g.tz - myS;
    if (route.loop) along -= Math.round(along / route.length) * route.length;
    const lat = (r.x - g.x) * g.nx + (r.z - g.z) * g.nz;
    const vAlong = r.vx * g.tx + r.vz * g.tz;
    const closing = vFwd - vAlong; // > 0: this bot is catching it, or it is catching this bot from behind if negative
    const inLane = Math.abs(lat - myLat) < CAR_W + 0.6;
    if (along > 0 && along < 14 && inLane) tailing = true;
    if (along > 0 && along < 20 && Math.abs(lat - myLat) < CAR_W + 0.5 && (!front || along < front.along)) front = { along, v: vAlong };
    if (Math.abs(along) < CAR_LEN + 2) beside.push({ lat, along });
    // The car to get past: ahead in this bot's lane and closing on it, or stuck behind it for a
    // while. Once the bot has pulled out to pass, the pass holds until it is clear of that car
    // (a car's length ahead), has dropped well back, or is well wide of it.
    const reach = ap.stuckBehind > 1.5 ? 14 : CAR_LEN + 2;
    const target = ap.passSide
      ? along > -CAR_LEN - 1 && along < 20 && Math.abs(lat - myLat) < PASS_GAP + 1.5
      : along > 0 && along < reach + Math.max(0, closing) * 2.5 && inLane;
    if (target && (!ahead || along < ahead.along)) ahead = { along, lat, v: vAlong };
    // A real threat: close behind, or coming up fast.
    if (along < 0 && along > -DEFEND_RANGE && (closing < -0.5 || along > -DEFEND_CLOSE) && (!behind || along > behind.along))
      behind = { along, lat, reach: -along / Math.max(0.1, -closing) };
  }
  ap.stuckBehind = tailing ? ap.stuckBehind + dt : 0;
  const lastLap = race && (!route.loop || race.remaining <= route.length);
  ap.threat = behind ? DEFEND_HOLD : Math.max(0, ap.threat - dt);
  if (behind) ap.threatLat = behind.lat;
  if (ap.defend && lastLap && ap.threat > 0) {
    behind ??= { along: -DEFEND_RANGE, lat: ap.threatLat, reach: Infinity };
    ap.craft = 'defend';
    move = DEFEND_MOVE;
    // Cover the inside of a corner coming up: just far enough across that no car fits between
    // this one and the inside edge. Otherwise keep to the racing line. The move is made early
    // (the chaser still more than DEFEND_LATE back); closer than that the bot holds its line.
    const turn = turnAhead(route, ap.hint, Math.max(40, vFwd * 3));
    const cover = Math.abs(turn) > CORNER_TURN ? Math.sign(turn) * Math.max(0, half - PASS_GAP + 0.5) : 0;
    const early = behind.along < -DEFEND_LATE && behind.reach > DEFEND_REACH;
    want = early ? cover : Math.abs(ap.lane) < 0.3 ? 0 : ap.lane;
  }
  if (ahead) {
    // Room either side of the car ahead, keeping a car's width and a margin from it. A bot
    // commits to a side: the inside of the next corner if it fits (where it can out-brake the
    // car), else the side nearer its own line, and keeps it until it is past.
    const gap = PASS_GAP;
    const fits = (side: number) => Math.abs(ahead!.lat + side * gap) <= half;
    if (!ap.passSide || !fits(ap.passSide)) {
      // Already off to one side of it: pass on that side. Squarely behind: the inside of a
      // corner coming up, else the side nearer the bot's line.
      const turn = turnAhead(route, ap.hint, Math.max(40, vFwd * 3));
      const inside = Math.abs(turn) > CORNER_TURN && Math.abs(myLat - ahead.lat) < 1 ? Math.sign(turn) : 0;
      const nearer = myLat >= ahead.lat ? 1 : -1;
      ap.passSide = [inside, nearer, -nearer].find((d) => d !== 0 && fits(d)) ?? 0;
    }
    if (ap.passSide) {
      want = ahead.lat + ap.passSide * gap;
      move = AVOID_MOVE;
      ap.craft = 'avoid';
    }
    if (!ap.passSide && front) ap.craft = 'follow';
  } else ap.passSide = 0;
  // Any car ahead still overlapping this one across the road: never close on it faster than
  // this bot could stop in the gap left (braking at FOLLOW_DECEL), so it cannot hit its back.
  if (front) {
    const room = front.along - CAR_LEN - 1;
    cap = Math.max(0, front.v + Math.sign(room) * Math.sqrt(2 * FOLLOW_DECEL * Math.abs(room)));
  }
  // Side by side: never move across toward the other car. The car in front holds its line (no
  // closer than a car's width and a margin, or than its lane already is if that is closer); the
  // car behind keeps that far off it. Either steers away directly if the gap is about to close.
  for (const { lat, along } of beside) {
    const side = myLat >= lat ? 1 : -1;
    const edge = lat + side * (CAR_W + 1);
    const inFront = along < 0;
    const floor = !inFront ? edge : side > 0 ? Math.min(ap.lane, edge) : Math.max(ap.lane, edge);
    if (side > 0 ? want < floor : want > floor) want = Math.max(-half, Math.min(half, floor));
    const short = CAR_W + 0.9 - Math.abs(myLat - lat);
    if (short > 0) ap.shove += side * Math.min(1, short / 0.9);
  }
  ap.laneWant = want;
  const step = move * dt;
  ap.lane += Math.max(-step, Math.min(step, want - ap.lane));
  ap.lane = Math.max(-half, Math.min(half, ap.lane));
  return cap;
}

/**
 * Speed factor for a lane on the inside of a corner (a tighter arc than the centreline the bot
 * plans its speeds on): the corner speed scales with the square root of its radius.
 */
function insideLineFactor(ap: Autopilot, route: Route) {
  if (Math.abs(ap.lane) < 0.5) return 1;
  const k = curvatureAhead(route, ap.hint, 30);
  const inside = ap.lane * Math.sign(turnAhead(route, ap.hint, 20));
  return Math.sqrt(Math.max(0.75, 1 - k * Math.max(0, inside)));
}

/** How much over its cruising cap a bot drives while getting past a car, or defending (10%). */
const PASS_PUSH = 1.1;

/** Average speed (m/s) assumed before a bot has driven long enough to measure its own. */
const AVG_SPEED_PRIOR = 25;

/**
 * Saving nitrous for the last lap of a circuit: before it, a bot boosts only with what the
 * bottle will win back by the time the last lap starts, so it starts the last lap with a full
 * bottle (the boost refills at NITRO_REGEN, and a full bottle wastes the refill). On the last
 * lap, and in sprints and one-lap races, it boosts freely.
 */
function lastLapNitro(ap: Autopilot, route: Route, s: VehicleState, race: RaceInfo) {
  if (!route.loop) return true;
  const toLastLap = race.remaining - route.length;
  if (toLastLap <= 0) return true;
  const avg = ap.raceTime > 20 ? Math.max(10, ap.raceDist / ap.raceTime) : AVG_SPEED_PRIOR;
  const refill = NITRO_REGEN * (toLastLap / avg);
  return s.nitro + refill >= 1 + LAST_LAP_MARGIN;
}

/** Bottle share a bot allows for misjudging its pace when saving nitrous for the last lap. */
const LAST_LAP_MARGIN = 0.08;

/**
 * Fuel a bot keeps before it spends any on nitrous: what finishing at its own cruising rate
 * needs, plus FUEL_MARGIN of that for misjudging the rate, plus FUEL_RESERVE of a tank left over
 * at the flag.
 */
const FUEL_MARGIN = 0.05, FUEL_RESERVE = 0.06;

/** Metres prior used before a bot has measured its own fuel rate. */
const RATE_PRIOR_M = 400;

/**
 * Tracks the fuel this bot burns per metre when not on nitrous (the boost's extra burn is paid
 * from whatever is spare above that). Refuelling is not burning.
 */
function meterFuel(ap: Autopilot, s: VehicleState, travelled: number) {
  if (s.raceLen <= 0) return;
  if (!s.nitroOn) {
    if (ap.lastFuel >= 0 && s.fuel < ap.lastFuel) ap.burnt += ap.lastFuel - s.fuel;
    ap.driven += travelled;
  }
  ap.lastFuel = s.fuel;
}

/**
 * The share of a tank this bot burns per metre without nitrous, measured so far this race, which
 * starts from a planning guess (BOT_FUEL_USE of a tank per stint length) for the first few
 * hundred metres.
 */
function cruiseRate(ap: Autopilot, s: VehicleState) {
  const prior = (BOT_FUEL_USE / s.raceLen) * RATE_PRIOR_M;
  return (ap.burnt + prior) / (ap.driven + RATE_PRIOR_M);
}

/** Share of a tank the bot needs to finish `remaining` metres, reserve included. */
function fuelToFinish(ap: Autopilot, s: VehicleState, remaining: number) {
  return cruiseRate(ap, s) * remaining * (1 + FUEL_MARGIN) + FUEL_RESERVE;
}

/** Bottle share needed to start a burst (a burst then runs until empty or the straight ends). */
const NOS_START = 0.3;

/** Highest speed (m/s) from which the car can still slow for every bend within braking range. */
const K1 = 1.8, K2 = 1.0, K3 = 0.05;
/** Steering (share of lock) a bot adds to move away from a car alongside that is too close. */
const SHOVE_STEER = 0.25;

export function plannedSpeed(route: Route, i: number, grip: number) {
  const step = 8, decel = 6.5;
  let limit = 70;
  let [px, pz] = pointAhead(route, i, 0);
  let [cx, cz] = pointAhead(route, i, step);
  // Far enough to brake from top speed on a long straight (52 m/s) to a tight corner.
  for (let d = step; d <= 240; d += step) {
    const [nx, nz] = pointAhead(route, i, d + step);
    const a1 = Math.atan2(cz - pz, cx - px), a2 = Math.atan2(nz - cz, nx - cx);
    let turn = Math.abs(a2 - a1);
    if (turn > Math.PI) turn = Math.PI * 2 - turn;
    const k = turn / step; // curvature, 1/m
    if (k > 1e-4) {
      const vCorner = Math.sqrt((grip * 9.81) / k);
      limit = Math.min(limit, Math.sqrt(vCorner * vCorner + 2 * decel * Math.max(0, d - 6)));
    }
    px = cx; pz = cz; cx = nx; cz = nz;
  }
  return limit;
}

const HOLD: VehicleInput = Object.freeze({ throttle: 0, brake: 1, steer: 0, handbrake: false, nitro: false });
const WAIT: VehicleInput = Object.freeze({ throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false });
const LEAVE: VehicleInput = Object.freeze({ throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false });

/**
 * Compute this tick's input. `dt` is the tick length in seconds. Pass `race` in races with fuel
 * and tyre wear for the bot to make pit stops; without it, it never stops.
 */
export function drive(ap: Autopilot, route: Route, s: VehicleState, dt: number, race?: RaceInfo): VehicleInput {
  const [x, , z] = s.p;
  const fwd = rotate(s.q, [0, 0, -1]);
  const speed = Math.hypot(s.v[0], s.v[2]);
  const vFwd = s.v[0] * fwd[0] + s.v[2] * fwd[2];
  ap.hint = nearestIndex(route, x, z, ap.hint);
  meterFuel(ap, s, speed * dt);
  if (race) { ap.raceTime += dt; ap.raceDist += speed * dt; }

  // ---- pit stops
  const box = route.pit;
  let pitTarget: [number, number] | null = null;
  let pitSpeed = Infinity;
  if (ap.pit === 'service') {
    if (s.pit > 0) {
      // Leave once the tyres are on and there is fuel to finish with the reserve, and a little
      // for nitrous: no point carrying a full tank to the flag.
      const enough = race && s.pit >= PIT.MIN_TIME && s.wear < 0.02 && s.fuel >= Math.min(1, fuelToFinish(ap, s, race.remaining) + PIT_NOS_FUEL);
      return enough ? LEAVE : WAIT;
    }
    ap.pit = 'done';
    ap.stuck = 0;
  }
  if (box && race && s.raceLen > 0 && ap.pit !== 'done') {
    const toBox = (((box.s - route.s[ap.hint]) % route.length) + route.length) % route.length;
    if (toBox > route.length / 2) ap.pitDecided = false; // the box is behind: decide afresh next lap
    else if (toBox < 220 && !ap.pitDecided && ap.pit === 'none') {
      ap.pitDecided = true;
      if (wantsPit(route, s, race)) ap.pit = 'in';
    }
    if (ap.pit === 'in') {
      if (s.pit > 0) { ap.pit = 'service'; return WAIT; }
      // Route distance to the box tells how far off it is (the road may bend on the way in);
      // close by, its own axes (along the bay, across it) place the car exactly.
      const along = (x - box.x) * box.dx + (z - box.z) * box.dz;
      const across = -(x - box.x) * box.dz + (z - box.z) * box.dx;
      const close = toBox < 60 || toBox > route.length - 30;
      if ((close && along > box.halfLen + 2) || ap.pitWait > 2) {
        ap.pit = 'none'; // overshot, or the stop never started: race on, decide again next lap
        ap.pitWait = 0;
      } else {
        // Stop in the middle of the bay: brake on a gentle curve to rest at its centre.
        const left = close ? Math.max(0, -along - 0.3) : toBox;
        pitSpeed = Math.sqrt(2 * PIT_DECEL * left) + 0.6;
        if (close && along > -1.2 && Math.abs(across) < box.halfWidth + 1) {
          if (speed < 0.3) ap.pitWait += dt;
          return HOLD;
        }
        // In the last stretch, leave the racing line and aim along the bay's lane.
        if (close) {
          const ahead = Math.min(box.halfLen, along + 8 + Math.max(0, vFwd) * 0.6);
          pitTarget = [box.x + box.dx * ahead, box.z + box.dz * ahead];
        }
      }
    }
  }

  const look = 10 + Math.max(0, vFwd) * 0.75;
  // Racecraft: leave the centreline to defend or to get round a car ahead.
  const craftCap = pitTarget || ap.pit === 'in' ? Infinity : racecraft(ap, route, s, x, z, vFwd, dt, race);
  let [tx, tz] = pitTarget ?? pointAhead(route, ap.hint, look);
  if (!pitTarget && ap.lane !== 0) {
    // Shift the aim point across the road: (-tz, tx) is the road's right-hand side.
    const [ux, uz] = pointAhead(route, ap.hint, look + 4);
    const L = Math.hypot(ux - tx, uz - tz) || 1;
    const nx = -(uz - tz) / L, nz = (ux - tx) / L;
    tx += nx * ap.lane;
    tz += nz * ap.lane;
  }
  const dx = tx - x, dz = tz - z;
  // Signed angle between heading and target (positive = target to the right).
  const angle = Math.atan2(fwd[0] * dz - fwd[2] * dx, fwd[0] * dx + fwd[2] * dz);

  // Unstick: if barely moving for a while, back up with opposite lock for a moment.
  if (ap.reverse > 0) {
    ap.reverse -= dt;
    return { throttle: 0, brake: 1, steer: angle > 0 ? -1 : 1, handbrake: false, nitro: false };
  }
  if (speed > 3) ap.moved = true;
  if (speed < 1.5 && ap.pit !== 'in' && ap.moved) ap.stuck += dt; else ap.stuck = Math.max(0, ap.stuck - dt * 2);
  if (ap.stuck > 2) { ap.stuck = 0; ap.reverse = 2.2; }

  // Pure pursuit: the wheel angle that puts the car on an arc through the target point, expressed
  // as a fraction of the (speed-reduced) steering range the physics allows.
  const dist = Math.hypot(dx, dz) || 1;
  const wheel = Math.atan((2 * ap.wheelbase * Math.sin(angle)) / dist);
  const range = ap.maxSteer / (1 + Math.max(0, Math.abs(vFwd) - 4) / 13);
  // Damping: oppose the yaw rate that isn't explained by the desired arc.
  const yawRate = s.w[1];
  const wantRate = vFwd * Math.tan(wheel) / ap.wheelbase;
  // Cross-track error: signed distance from the route centreline (+ = car is right of it).
  const n = route.x.length;
  const h2 = route.loop ? (ap.hint + 1) % n : Math.min(n - 1, ap.hint + 1);
  const h1 = h2 === ap.hint ? Math.max(0, ap.hint - 1) : ap.hint;
  const sx = route.x[h2] - route.x[h1], sz = route.z[h2] - route.z[h1];
  const sl = Math.hypot(sx, sz) || 1;
  const cte = pitTarget ? 0 : (sx * (z - route.z[h1]) - sz * (x - route.x[h1])) / sl - ap.lane;
  const steer = Math.max(-1, Math.min(1, (wheel / range) * K1 + (yawRate + wantRate) * K2 - Math.max(-0.4, Math.min(0.4, cte * K3)) + ap.shove * SHOVE_STEER));
  // Cruising cap 40 m/s (144 km/h); on a straight or fast sweeper (one the bot's 0.7 g planning
  // could take at 52 m/s for the next 150 m or more), up to 52 m/s (187 km/h), where nitrous pays.
  const cap = curvatureAhead(route, ap.hint, Math.max(150, vFwd * 4)) * 52 * 52 < FAST_LAT ? 52 : 40;
  const target = Math.min(pitSpeed, craftCap, Math.max(8, Math.min(cap * ap.aggression * (ap.craft === 'avoid' || ap.craft === 'defend' ? PASS_PUSH : 1), plannedSpeed(route, ap.hint, 0.7 * ap.aggression) * insideLineFactor(ap, route))));
  const over = vFwd - target;
  const throttle = over > 0 ? 0 : Math.min(1, -over / 4 + 0.15) * (Math.abs(angle) > 0.7 ? 0.4 : 1);
  const brake = over > 1 ? Math.min(1, over / 5) : 0;
  ap.nos = throttle > 0.9 && wantsNitro(ap, route, s, vFwd, target, angle, race);
  return { throttle, brake, steer, handbrake: false, nitro: ap.nos };
}
