// Authoritative car simulation for one room: input queues, fixed-step physics, car-to-car
// collisions, and per-player snapshots with simple distance-based interest management.

import { NET, LIMITS } from '../../shared/configuration/game';
import { getWorld } from '../../shared/maps/world';
import { computeSpec, type PhysicsSpec } from '../../shared/physics/spec';
import { collideCars, createState, isFlipped, makeStepOut, NEUTRAL_INPUT, type StepOut, type VehicleState } from '../../shared/physics/vehicle';
import { stepCar, COAST_INPUT } from '../../shared/physics/car-step';
import { VEHICLE_BY_ID } from '../../shared/vehicle-catalog/vehicles';
import type { UpgradeId } from '../../shared/upgrade-catalog/upgrades';
import { CAR_BRAKE, CAR_FROZEN, CAR_GHOST, CAR_HANDBRAKE, CAR_HORN, CAR_LIGHTS, CAR_NITRO, CAR_REVERSE, encodeSnapshot, type CarSnap, type InputFrame } from '../../shared/protocol/binary';
import { Surface } from '../../shared/maps/terrain';
import { TrafficSim } from './traffic';

export interface SimCar {
  slot: number;
  spec: PhysicsSpec;
  state: VehicleState;
  queue: (InputFrame & { seq: number })[];
  lastSeq: number;
  lastInput: InputFrame;
  starve: number;
  frozen: boolean;
  /** Finished racers roll to a stop under light braking and ignore driver input. */
  coast: boolean;
  ghost: boolean;
  out: StepOut;
  waterTicks: number;
  flippedTicks: number;
  lights: boolean;
  /** Pit stops: a car must leave the box before it can start another stop; ticks in this stop. */
  pitArmed: boolean;
  pitTicks: number;
}

const NEUTRAL_FRAME: InputFrame = { ...NEUTRAL_INPUT, horn: false, lights: false };

/** Input applied to a car that has finished (shared rule with client prediction). */
const coastInput = (i: InputFrame): InputFrame => ({ ...COAST_INPUT, horn: false, lights: i.lights });

export class WorldSim {
  readonly cars = new Map<number, SimCar>();
  readonly world = getWorld();
  readonly traffic = new TrafficSim(this.world);
  collisions = true;
  /** Collision callback for effects/events. */
  onCollision: (a: number, b: number, speed: number, at: [number, number, number]) => void = () => {};

  constructor() {
    // A player hitting traffic is reported like a hit on a wall (no second player involved).
    this.traffic.onImpact = (slot, speed, at) => this.onCollision(slot, -1, speed, at);
  }

  spawn(slot: number, vehicleId: string, upgrades: UpgradeId[], x: number, z: number, yaw: number) {
    const def = VEHICLE_BY_ID.get(vehicleId)!;
    const spec = computeSpec(def, upgrades);
    const y = this.world.heightAt(x, z) + spec.cgHeight + spec.wheelRadius + 0.15;
    const prev = this.cars.get(slot);
    const car: SimCar = {
      slot, spec, state: createState(x, y, z, yaw), queue: [], lastSeq: prev?.lastSeq ?? 0, lastInput: NEUTRAL_FRAME,
      starve: 0, frozen: false, coast: false, ghost: false, out: makeStepOut(), waterTicks: 0, flippedTicks: 0, lights: prev?.lights ?? false,
      pitArmed: true, pitTicks: 0,
    };
    this.cars.set(slot, car);
    return car;
  }

  remove(slot: number) { this.cars.delete(slot); }

  /** A new connection starts its input sequence again. */
  resetSequence(slot: number) {
    const car = this.cars.get(slot);
    if (car) { car.lastSeq = 0; car.queue.length = 0; }
  }
  clear() { this.cars.clear(); this.traffic.clear(); }

  /** Update a car's physics spec in place (garage change during a lobby test drive). */
  respec(slot: number, vehicleId: string, upgrades: UpgradeId[]) {
    const car = this.cars.get(slot);
    if (!car) return;
    car.spec = computeSpec(VEHICLE_BY_ID.get(vehicleId)!, upgrades);
  }

  teleport(slot: number, x: number, z: number, yaw: number) {
    const car = this.cars.get(slot);
    if (!car) return;
    const keep = car.state;
    car.state = createState(x, this.world.heightAt(x, z) + car.spec.cgHeight + car.spec.wheelRadius + 0.2, z, yaw);
    car.state.damage = keep.damage;
    car.state.nitro = keep.nitro;
    // A reset puts the car back on the road; it does not refuel it or change its tyres.
    car.state.raceLen = keep.raceLen;
    car.state.fuel = keep.fuel;
    car.state.wear = keep.wear;
    car.state.limp = keep.limp;
    car.waterTicks = 0;
    car.flippedTicks = 0;
  }

  /** Queue inputs from a player's packet. Old or duplicate sequence numbers are ignored. */
  pushInputs(slot: number, firstSeq: number, frames: InputFrame[]) {
    const car = this.cars.get(slot);
    if (!car) return;
    const lastQueued = car.queue.length ? car.queue[car.queue.length - 1].seq : car.lastSeq;
    frames.forEach((f, i) => {
      const seq = firstSeq + i;
      if (seq <= lastQueued) return;
      car.queue.push({ ...f, seq });
    });
    // Bound latency: a burst after a stall is trimmed rather than replayed faster than real time.
    if (car.queue.length > NET.MAX_INPUT_QUEUE) car.queue.splice(0, car.queue.length - NET.MAX_INPUT_QUEUE);
  }

  /** Advance every car one tick. Returns previous XZ positions for race progress. */
  step(): Map<number, [number, number]> {
    const prev = new Map<number, [number, number]>();
    for (const car of this.cars.values()) {
      prev.set(car.slot, [car.state.p[0], car.state.p[2]]);
      // One input per tick keeps simulation time equal to real time (no speed-ups by flooding).
      // A backlog (after a network stall) is trimmed so latency stays bounded.
      if (car.queue.length > NET.MAX_INPUT_BACKLOG) {
        const drop = car.queue.splice(0, car.queue.length - 4);
        car.lastSeq = drop[drop.length - 1].seq;
      }
      let input: InputFrame;
      const next = car.queue.shift();
      if (next) {
        input = next;
        car.lastSeq = next.seq;
        car.lastInput = next;
        car.starve = 0;
      } else {
        car.starve++;
        if (car.starve <= NET.STARVE_PREDICT_TICKS) {
          // Late packet: assume the driver kept the same input and use up its sequence number, so
          // the client's prediction (which did simulate that tick) stays in step. When the real
          // input arrives it is ignored as already processed.
          input = car.lastInput;
          if (car.lastSeq > 0) car.lastSeq++;
        } else {
          // Connection stalled: roll to a stop and stop consuming sequence numbers.
          // Hold the car with the handbrake: a held foot brake at standstill would engage reverse.
          input = { ...NEUTRAL_FRAME, handbrake: true, lights: car.lastInput.lights };
        }
      }
      if (car.coast) input = coastInput(input);
      car.lights = input.lights;
      stepCar(car.spec, car.state, input, this.world, car.frozen, car.out);
      car.lastInput = input;
      car.waterTicks = car.out.inWater ? car.waterTicks + 1 : 0;
      const spd = car.out.speed;
      car.flippedTicks = isFlipped(car.state) && spd < 3 ? car.flippedTicks + 1 : 0;
      if (car.out.impact > 7 && car.out.impactPoint) this.onCollision(car.slot, -1, car.out.impact, car.out.impactPoint);
    }
    this.traffic.step([...this.cars.values()], this.collisions);
    if (this.collisions) {
      const list = [...this.cars.values()].filter((c) => !c.ghost);
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const impact = collideCars(a.spec, a.state, b.spec, b.state);
        if (impact > 6) this.onCollision(a.slot, b.slot, impact, [(a.state.p[0] + b.state.p[0]) / 2, (a.state.p[1] + b.state.p[1]) / 2 + 0.5, (a.state.p[2] + b.state.p[2]) / 2]);
      }
    }
    return prev;
  }

  carSnap(car: SimCar): CarSnap {
    const s = car.state;
    const inp = car.lastInput;
    let flags = 0;
    if (inp.brake > 0.1 && s.gear > 0) flags |= CAR_BRAKE;
    if (inp.throttle > 0.1 && s.gear < 0) flags |= CAR_BRAKE;
    if (car.lights) flags |= CAR_LIGHTS;
    if (inp.horn) flags |= CAR_HORN;
    if (s.nitroOn) flags |= CAR_NITRO;
    if (inp.handbrake) flags |= CAR_HANDBRAKE;
    if (car.ghost) flags |= CAR_GHOST;
    if (car.frozen) flags |= CAR_FROZEN;
    if (s.gear < 0) flags |= CAR_REVERSE;
    return {
      slot: car.slot, flags, p: s.p, q: s.q, v: s.v, w: s.w, steer: s.steer / (car.spec.maxSteer || 1), throttle: inp.throttle,
      rpm: s.rpm, gear: s.gear, nitro: s.nitro, damage: s.damage, boost: s.boost,
    };
  }

  /** Snapshot for one receiver. Far cars are only included every few snapshots. */
  snapshotFor(slot: number | null, tick: number, snapCount: number): ArrayBuffer {
    const own = slot !== null ? this.cars.get(slot) : undefined;
    const cars: CarSnap[] = [];
    for (const car of this.cars.values()) {
      if (own && car !== own) {
        const d = Math.hypot(car.state.p[0] - own.state.p[0], car.state.p[2] - own.state.p[2]);
        if (d > NET.FAR_DISTANCE && snapCount % NET.FAR_SNAPSHOT_DIVISOR !== car.slot % NET.FAR_SNAPSHOT_DIVISOR) continue;
      }
      cars.push(this.carSnap(car));
    }
    // Traffic near the receiver (all of it for a spectator, who has no car).
    for (const t of this.traffic.cars) {
      if (cars.length >= 250) break;
      if (own && Math.hypot(t.state.p[0] - own.state.p[0], t.state.p[2] - own.state.p[2]) > NET.TRAFFIC_DISTANCE) continue;
      cars.push(this.traffic.snap(t));
    }
    return encodeSnapshot(tick, own?.lastSeq ?? 0, cars, own?.state ?? null);
  }

  positions() {
    const m = new Map<number, { x: number; z: number }>();
    for (const c of this.cars.values()) m.set(c.slot, { x: c.state.p[0], z: c.state.p[2] });
    return m;
  }

  needsAutoReset(car: SimCar) {
    const waterTicks = Math.round((1200 / 1000) * NET.SIM_HZ);
    const flipTicks = Math.round((3000 / 1000) * NET.SIM_HZ);
    return car.waterTicks > waterTicks || car.flippedTicks > flipTicks || car.state.p[1] < -30;
  }

  /** Nearest sensible place on a road for a free-roam reset. */
  nearestRoadPoint(x: number, z: number) {
    let best = this.world.spawns[0];
    let bd = Infinity;
    for (const r of this.world.roads) {
      for (let i = 0; i < r.x.length - 1; i += 4) {
        const d = (r.x[i] - x) ** 2 + (r.z[i] - z) ** 2;
        if (d < bd && !(r.flags[i] & 1)) {
          bd = d;
          const dx = r.x[i + 1] - r.x[i], dz = r.z[i + 1] - r.z[i];
          best = { x: r.x[i], z: r.z[i], yaw: Math.atan2(-dx, -dz) };
        }
      }
    }
    return best;
  }

  surfaceUnder(slot: number) {
    const c = this.cars.get(slot);
    return c ? this.world.surfaceAt(c.state.p[0], c.state.p[2]) : Surface.Road;
  }
}

export const MAX_SLOTS = LIMITS.MAX_PLAYERS;
