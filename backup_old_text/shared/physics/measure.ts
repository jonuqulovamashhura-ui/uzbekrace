// Measures real performance figures by running the shared simulation on a flat test pad.
// Used for the garage's stats and before/after comparisons, and by the balance tests.

import { rotate } from '../math/vec';
import { createState, makeStepOut, stepVehicle, type PhysicsWorld, type VehicleInput } from './vehicle';
import { type PhysicsSpec, peakPowerKw } from './spec';
import { Surface } from '../maps/terrain';

const flat: PhysicsWorld = {
  heightAt: () => 0,
  normalAt: () => [0, 1, 0],
  surfaceAt: () => Surface.Road,
};

export interface Performance {
  powerKw: number;
  powerHp: number;
  torque: number;
  mass: number;
  zeroTo100: number; // s
  topSpeed: number; // km/h
  braking100: number; // m from 100 km/h
  lateralG: number;
  handling: number; // 0..10 rating
  launch: number; // 0..10
}

export function measure(spec: PhysicsSpec): Performance {
  const dt = 1 / 60;
  const out = makeStepOut();
  // Acceleration and top speed.
  let s = createState(0, 0.7, 0, 0);
  const go: VehicleInput = { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false };
  for (let i = 0; i < 60; i++) stepVehicle(spec, s, { ...go, throttle: 0 }, flat, dt, out);
  let t100 = 99;
  let vmax = 0;
  let t = 0;
  let last = 0;
  let flatFor = 0;
  for (let i = 0; i < 60 * 90; i++) {
    stepVehicle(spec, s, go, flat, dt, out);
    t += dt;
    const kmh = out.forwardSpeed * 3.6;
    if (t100 === 99 && kmh >= 100) t100 = t;
    vmax = Math.max(vmax, kmh);
    if (i % 60 === 0) {
      flatFor = kmh - last < 0.15 ? flatFor + 1 : 0;
      last = kmh;
      if (flatFor > 3) break;
    }
  }
  // Braking from 100 km/h.
  s = createState(0, 0.7, 0, 0);
  for (let i = 0; i < 60; i++) stepVehicle(spec, s, { ...go, throttle: 0 }, flat, dt, out);
  s.v = [0, 0, -100 / 3.6];
  s.gear = 3;
  let dist = 0;
  for (let i = 0; i < 60 * 15; i++) {
    const z0 = s.p[2];
    stepVehicle(spec, s, { throttle: 0, brake: 1, steer: 0, handbrake: false, nitro: false }, flat, dt, out);
    dist += Math.abs(s.p[2] - z0);
    if (out.forwardSpeed < 0.3) break;
  }
  // Steady-state cornering at 80 km/h: the best sustained lateral acceleration over a sweep of
  // steering inputs (full lock alone would measure a sliding car, past the tyres' peak).
  let latG = 0;
  for (const steer of [0.18, 0.24, 0.3, 0.37, 0.45, 0.55, 0.7, 0.85, 1]) {
    s = createState(0, 0.7, 0, 0);
    for (let i = 0; i < 30; i++) stepVehicle(spec, s, { ...go, throttle: 0 }, flat, dt, out);
    s.v = [0, 0, -80 / 3.6];
    s.gear = 3;
    let sum = 0, n = 0, valid = true;
    let heading = Math.atan2(s.v[0], s.v[2]);
    for (let i = 0; i < 135; i++) {
      const v = out.forwardSpeed;
      stepVehicle(spec, s, { throttle: v < 80 / 3.6 ? 0.6 : 0.2, brake: 0, steer, handbrake: false, nitro: false }, flat, dt, out);
      // Centripetal acceleration = speed × rate at which the velocity vector turns.
      const h = Math.atan2(s.v[0], s.v[2]);
      let dh = h - heading;
      if (dh > Math.PI) dh -= Math.PI * 2; else if (dh < -Math.PI) dh += Math.PI * 2;
      heading = h;
      if (i < 75) continue;
      const sp = Math.hypot(s.v[0], s.v[2]);
      const fwd = rotate(s.q, [0, 0, -1]);
      const slip = Math.acos(Math.max(-1, Math.min(1, (fwd[0] * s.v[0] + fwd[2] * s.v[2]) / (sp || 1))));
      if (slip > 0.2 || sp < 55 / 3.6) { valid = false; break; } // sliding or spinning: not grip
      sum += (sp * Math.abs(dh / dt)) / 9.81; n++;
    }
    if (valid && n) latG = Math.max(latG, sum / n);
  }
  const powerKw = peakPowerKw(spec);
  return {
    powerKw,
    powerHp: powerKw * 1.341,
    torque: spec.peakTorque * (1 + spec.turboGain),
    mass: spec.mass,
    zeroTo100: t100,
    topSpeed: vmax,
    braking100: dist,
    lateralG: latG,
    handling: Math.max(0, Math.min(10, (latG - 0.6) * 18)),
    launch: Math.max(0, Math.min(10, (9 - t100) * 1.6)),
  };
}

/**
 * Single performance index (~100 for an average starter car). Combines acceleration, top speed,
 * cornering and braking with weights that roughly match the share of lap time each decides on
 * the city routes. Used to balance the starter cars and to show upgrade value.
 */
export function performanceIndex(p: Performance) {
  return (
    100 *
    Math.pow(5.8 / p.zeroTo100, 0.3) *
    Math.pow(p.topSpeed / 215, 0.35) *
    Math.pow(p.lateralG / 0.9, 0.6) *
    Math.pow(41 / p.braking100, 0.2)
  );
}
