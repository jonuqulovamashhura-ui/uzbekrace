// Ambient traffic, simulated by the server so it is the same solid obstacle for everybody.
//
// Cars drive kinematically along the right-hand lanes of city and country roads: they keep a
// cruising speed for the road, follow whatever is ahead in their lane (traffic or players) and
// give way at crossings by a fixed priority, so the junctions never deadlock. A car a player hits
// stops being kinematic: the ordinary vehicle physics takes over (the impulse from the collision
// moves it), it brakes to a halt and stays as a wreck until nobody is near, then it is recycled.
// Cars are spawned out of sight (well away from every player) and recycled when far from all.

import type { World } from '../../shared/maps/world';
import type { Road } from '../../shared/maps/roads';
import { TUNNEL } from '../../shared/maps/roads';
import { computeSpec, type PhysicsSpec } from '../../shared/physics/spec';
import { collideCars, createState, makeStepOut, type StepOut, type VehicleState } from '../../shared/physics/vehicle';
import { stepCar } from '../../shared/physics/car-step';
import { VEHICLE_BY_ID } from '../../shared/vehicle-catalog/vehicles';
import { mulberry32 } from '../../shared/math/rng';
import { TRAFFIC_DENSITY, TRAFFIC_SLOT_BASE, TRAFFIC_SLOT_COUNT, TRAFFIC_SPEED, trafficLook } from '../../shared/race/traffic';
import type { TrafficLevel } from '../../shared/protocol/messages';
import { CAR_BRAKE, CAR_LIGHTS, type CarSnap } from '../../shared/protocol/binary';

const DT = 1 / 60;
const LANES: Record<string, number> = { street: 2, avenue: 4, highway: 4, mountain: 2, coastal: 2, residential: 2 };
const SPAWN_MIN = 140, SPAWN_MAX = 340, RECYCLE = 460;

export interface TrafficCar {
  slot: number;
  spec: PhysicsSpec;
  state: VehicleState;
  road: Road;
  dir: 1 | -1;
  lane: number; // lateral offset of the lane centre, metres right of the travel direction
  s: number; // distance along the road
  speed: number;
  cruise: number;
  braking: boolean;
  /** Hit by a player: plain physics until it is recycled. */
  wreck: boolean;
  out: StepOut;
}

/** What traffic needs to know about a player's car. */
export interface Obstacle { slot: number; state: VehicleState; spec: PhysicsSpec; ghost: boolean }

export class TrafficSim {
  readonly cars: TrafficCar[] = [];
  private level: TrafficLevel = 'off';
  private next = 0;
  private readonly rng = mulberry32(0x7aff1c);
  private readonly roads: Road[];
  private readonly specs = new Map<string, PhysicsSpec>();
  /** Total drivable length of the traffic roads (spawn points are picked by length). */
  private readonly total: number;
  /** Headlights on (dusk and night). */
  lights = false;
  /** A player (by slot) hit a traffic car hard enough for an effect. */
  onImpact: (playerSlot: number, speed: number, at: [number, number, number]) => void = () => {};

  constructor(private readonly world: World) {
    this.roads = world.roads.filter((r) => r.kind in LANES && r.length > 60);
    this.total = this.roads.reduce((a, r) => a + r.length, 0);
  }

  setLevel(level: TrafficLevel) {
    this.level = level;
    if (TRAFFIC_DENSITY[level] === 0) this.cars.length = 0;
  }

  clear() { this.cars.length = 0; }

  private spec(vehicleId: string) {
    let s = this.specs.get(vehicleId);
    if (!s) { s = computeSpec(VEHICLE_BY_ID.get(vehicleId)!, []); this.specs.set(vehicleId, s); }
    return s;
  }

  /** Point, tangent and height on a road at distance s. */
  private sample(r: Road, s: number) {
    const L = r.length;
    if (r.closed) s = ((s % L) + L) % L;
    s = Math.max(0, Math.min(L, s));
    let lo = 0, hi = r.s.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (r.s[m] <= s) lo = m; else hi = m; }
    const seg = r.s[hi] - r.s[lo] || 1;
    const f = (s - r.s[lo]) / seg;
    const x = r.x[lo] + (r.x[hi] - r.x[lo]) * f, z = r.z[lo] + (r.z[hi] - r.z[lo]) * f, y = r.y[lo] + (r.y[hi] - r.y[lo]) * f;
    const tx = (r.x[hi] - r.x[lo]) / seg, tz = (r.z[hi] - r.z[lo]) / seg, ty = (r.y[hi] - r.y[lo]) / seg;
    return { x, y, z, tx, tz, ty, flags: r.flags[lo] };
  }

  /** Put a car's kinematic state where its road position says. */
  private place(c: TrafficCar) {
    const p = this.sample(c.road, c.s);
    const fx = p.tx * c.dir, fz = p.tz * c.dir;
    const rx = -fz, rz = fx; // right of the travel direction
    const x = p.x + rx * c.lane, z = p.z + rz * c.lane;
    const y = p.y + c.spec.cgHeight + c.spec.wheelRadius - 0.02;
    const yaw = Math.atan2(-fx, -fz);
    const pitch = Math.atan(p.ty * c.dir);
    // q = yaw about Y, then pitch about the car's X (nose up on a climb).
    const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
    const s = c.state;
    s.q[0] = cy * sp; s.q[1] = sy * cp; s.q[2] = -sy * sp; s.q[3] = cy * cp;
    s.p[0] = x; s.p[1] = y; s.p[2] = z;
    s.v[0] = fx * c.speed; s.v[1] = p.ty * c.dir * c.speed; s.v[2] = fz * c.speed;
    s.w[0] = s.w[1] = s.w[2] = 0;
  }

  private spawnNear(players: Obstacle[]): boolean {
    for (let attempt = 0; attempt < 12; attempt++) {
      // A random point on the network, weighted by length.
      let t = this.rng() * this.total, road = this.roads[0];
      for (const r of this.roads) { if (t < r.length) { road = r; break; } t -= r.length; }
      const s = t;
      const p = this.sample(road, s);
      if (p.flags & TUNNEL) continue;
      let nearest = Infinity;
      for (const o of players) nearest = Math.min(nearest, Math.hypot(o.state.p[0] - p.x, o.state.p[2] - p.z));
      if (nearest < SPAWN_MIN || nearest > SPAWN_MAX) continue;
      const lanes = LANES[road.kind];
      const perDir = Math.max(1, lanes / 2), lw = road.width / lanes;
      const dir: 1 | -1 = this.rng() < 0.5 ? 1 : -1;
      const lane = (Math.floor(this.rng() * perDir) + 0.5) * lw;
      if (!road.closed && (s < 30 || s > road.length - 30)) continue;
      // Keep a gap to traffic already in that lane.
      const crowded = this.cars.some((c) => c.road === road && c.dir === dir && Math.abs(c.lane - lane) < 0.5 && Math.abs(c.s - s) < 25);
      if (crowded) continue;
      const slot = TRAFFIC_SLOT_BASE + (this.next++ % TRAFFIC_SLOT_COUNT);
      if (this.cars.some((c) => c.slot === slot)) continue;
      const spec = this.spec(trafficLook(slot).vehicleId);
      const cruise = (TRAFFIC_SPEED[road.kind] ?? 11) * (0.85 + this.rng() * 0.25);
      const car: TrafficCar = { slot, spec, state: createState(p.x, p.y, p.z, 0), road, dir, lane, s, speed: cruise, cruise, braking: false, wreck: false, out: makeStepOut() };
      this.place(car);
      this.cars.push(car);
      return true;
    }
    return false;
  }

  /** Advance traffic one tick and resolve its collisions with players. */
  step(players: Obstacle[], collisions: boolean) {
    const want = TRAFFIC_DENSITY[this.level];
    if (want === 0) return;
    // Recycle cars far from everyone (and wrecks nobody is looking at).
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      let nearest = Infinity;
      for (const o of players) nearest = Math.min(nearest, Math.hypot(o.state.p[0] - c.state.p[0], o.state.p[2] - c.state.p[2]));
      const ended = !c.wreck && !c.road.closed && (c.s < 2 || c.s > c.road.length - 2);
      if (nearest > RECYCLE || (c.wreck && nearest > 90) || (ended && nearest > 60) || !players.length) this.cars.splice(i, 1);
    }
    if (players.length && this.cars.length < want) this.spawnNear(players);

    for (const c of this.cars) {
      if (c.wreck) {
        stepCar(c.spec, c.state, { throttle: 0, brake: 1, steer: 0, handbrake: true, nitro: false }, this.world, false, c.out);
        c.braking = true;
        continue;
      }
      const fwd = [c.state.v[0], c.state.v[2]];
      const fl = Math.hypot(fwd[0], fwd[1]);
      const p = this.sample(c.road, c.s);
      const fx = fl > 0.1 ? fwd[0] / fl : p.tx * c.dir, fz = fl > 0.1 ? fwd[1] / fl : p.tz * c.dir;
      let target = c.cruise;
      // Follow whatever is ahead in the lane; give way to crossing traffic with a lower slot number.
      const look = (o: VehicleState, other: TrafficCar | null) => {
        const dx = o.p[0] - c.state.p[0], dz = o.p[2] - c.state.p[2];
        if (Math.abs(o.p[1] - c.state.p[1]) > 3) return;
        const ahead = dx * fx + dz * fz, side = dx * -fz + dz * fx;
        if (ahead <= 0 || ahead > 30) return;
        if (Math.abs(side) < 2.3) target = Math.min(target, Math.max(0, (ahead - 7.5) * 0.8));
        else if (other && ahead < 16 && Math.abs(side) < 6) {
          const ofx = other.state.v[0], ofz = other.state.v[2], ol = Math.hypot(ofx, ofz);
          const crossing = ol > 0.5 && Math.abs((ofx * fx + ofz * fz) / ol) < 0.5;
          if (crossing && other.slot < c.slot) target = Math.min(target, Math.max(0, (ahead - 8) * 0.6));
        }
      };
      for (const o of players) look(o.state, null);
      for (const o of this.cars) if (o !== c) look(o.state, o);
      const dv = target - c.speed;
      c.speed = Math.max(0, c.speed + Math.max(-9 * DT, Math.min(2.8 * DT, dv)));
      c.braking = dv < -0.5 || c.speed < 0.3;
      c.s += c.speed * c.dir * DT;
      if (c.road.closed) c.s = ((c.s % c.road.length) + c.road.length) % c.road.length;
      this.place(c);
    }

    if (!collisions) return;
    for (const c of this.cars) {
      for (const o of players) {
        if (o.ghost) continue;
        const before = Math.hypot(c.state.v[0], c.state.v[2]);
        const impact = collideCars(o.spec, o.state, c.spec, c.state);
        if (impact <= 0) continue;
        const after = Math.hypot(c.state.v[0], c.state.v[2]);
        // A real knock turns it into a physical car; a nudge at walking pace only slows it.
        if (!c.wreck && (impact > 2.5 || Math.abs(after - before) > 2)) c.wreck = true;
        else if (!c.wreck) { c.speed = Math.min(c.speed, 2); this.place(c); }
        if (impact > 6) this.onImpact(o.slot, impact, [c.state.p[0], c.state.p[1] + 0.5, c.state.p[2]]);
      }
    }
    // Wrecks still collide with each other and with moving traffic.
    for (let i = 0; i < this.cars.length; i++) for (let j = i + 1; j < this.cars.length; j++) {
      const a = this.cars[i], b = this.cars[j];
      if (!a.wreck && !b.wreck) continue;
      if (collideCars(a.spec, a.state, b.spec, b.state) > 2) { a.wreck = true; b.wreck = true; }
    }
  }

  snap(c: TrafficCar): CarSnap {
    const s = c.state;
    return {
      slot: c.slot, flags: (c.braking ? CAR_BRAKE : 0) | (this.lights ? CAR_LIGHTS : 0), p: s.p, q: s.q, v: s.v, w: s.w, steer: 0, throttle: c.braking ? 0 : 0.3,
      rpm: 900 + c.speed * 120, gear: 1 + Math.min(4, Math.floor(c.speed / 7)), nitro: 0, damage: s.damage, boost: 0,
    };
  }
}
