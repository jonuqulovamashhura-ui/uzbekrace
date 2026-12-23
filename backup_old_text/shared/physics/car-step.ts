// The per-tick car update used by both server and client prediction, including the "frozen on
// the grid" rule, so both sides apply identical logic to identical inputs.

import { stepVehicle, type PhysicsWorld, type StepOut, type VehicleInput, type VehicleState } from './vehicle';
import type { PhysicsSpec } from './spec';
import { NET, PIT } from '../configuration/game';

export const DT = 1 / NET.SIM_HZ;

export function stepCar(spec: PhysicsSpec, s: VehicleState, input: VehicleInput, world: PhysicsWorld, frozen: boolean, out?: StepOut) {
  if (s.pit > 0 && !frozen) return pitStep(spec, s, input, world, out);
  if (!frozen) return stepVehicle(spec, s, input, world, DT, out);
  // On the grid: brakes on, wheels straight-ish, engine revs with the throttle.
  const r = stepVehicle(spec, s, { throttle: 0, brake: 1, steer: input.steer, handbrake: true, nitro: false }, world, DT, out);
  s.v[0] *= 0.5; s.v[2] *= 0.5;
  s.gear = 1;
  s.rpm = spec.idleRpm + input.throttle * (spec.redline * 0.85 - spec.idleRpm);
  s.nitro = 1;
  return r;
}

/**
 * A pit stop. The server starts one (sets `s.pit`) when a car stops in its circuit's pit box; from
 * then on it runs here, the same on the server and in the driver's prediction. The car is held on
 * the jacks while the crew fills the tank and changes the tyres at the same time. It is released
 * when both are done, or early, once the jacks are down (PIT.MIN_TIME), if the driver floors the
 * throttle: whatever fuel and tyre life it had by then is what it leaves with.
 */
function pitStep(spec: PhysicsSpec, s: VehicleState, input: VehicleInput, world: PhysicsWorld, out?: StepOut) {
  const r = stepVehicle(spec, s, { throttle: 0, brake: 1, steer: 0, handbrake: true, nitro: false }, world, DT, out);
  s.v[0] *= 0.5; s.v[2] *= 0.5;
  s.w[1] *= 0.5;
  s.gear = 1;
  s.rpm = spec.idleRpm;
  s.fuel = Math.min(1, s.fuel + DT / PIT.FUEL_TIME);
  s.wear = Math.max(0, s.wear - DT / PIT.TYRE_TIME);
  s.pit += DT;
  if (s.pit >= PIT.MIN_TIME && ((s.fuel >= 1 && s.wear <= 0) || input.throttle > 0.6)) s.pit = 0;
  return r;
}

/** Input applied to a car that has finished its race: it rolls to a stop, driver input ignored. */
export const COAST_INPUT: VehicleInput = Object.freeze({ throttle: 0, brake: 0.35, steer: 0, handbrake: false, nitro: false });
