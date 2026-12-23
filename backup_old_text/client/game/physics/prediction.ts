// Client-side prediction for the local car: inputs are applied immediately with the same shared
// physics the server runs. When a snapshot acknowledges input N, we rewind to the server state,
// replay inputs N+1.. and blend any visual error away over a few frames instead of snapping.

import { cloneState, makeStepOut, type VehicleState, type StepOut } from '../../../shared/physics/vehicle';
import { stepCar } from '../../../shared/physics/car-step';
import type { PhysicsSpec } from '../../../shared/physics/spec';
import type { InputFrame } from '../../../shared/protocol/binary';
import { getWorld } from '../../../shared/maps/world';
import { qmul, type Q4, type V3 } from '../../../shared/math/vec';

export class Predictor {
  state: VehicleState;
  prev: VehicleState;
  out: StepOut = makeStepOut();
  private history: { seq: number; input: InputFrame; frozen: boolean }[] = [];
  /** Visual correction offsets, decayed every frame. */
  posError: V3 = [0, 0, 0];
  rotError: Q4 = [0, 0, 0, 1];
  corrections = 0;
  lastCorrection = 0;
  private world = getWorld();

  constructor(public spec: PhysicsSpec, initial: VehicleState) {
    this.state = cloneState(initial);
    this.prev = cloneState(initial);
  }

  /** Simulate one local tick with this input and remember it for replay. */
  step(seq: number, input: InputFrame, frozen: boolean) {
    this.prev = cloneState(this.state);
    this.history.push({ seq, input, frozen });
    if (this.history.length > 240) this.history.shift();
    stepCar(this.spec, this.state, input, this.world, frozen, this.out);
  }

  /** Reconcile with the authoritative state for the last acknowledged input. */
  reconcile(server: VehicleState, ack: number) {
    while (this.history.length && this.history[0].seq <= ack) this.history.shift();
    const before = cloneState(this.state);
    const s = cloneState(server);
    const scratch = makeStepOut();
    for (const h of this.history) stepCar(this.spec, s, h.input, this.world, h.frozen, scratch);
    const dx = before.p[0] - s.p[0], dy = before.p[1] - s.p[1], dz = before.p[2] - s.p[2];
    const err = Math.hypot(dx, dy, dz);
    if (err > 8) {
      // Teleport (reset, respawn) — no smoothing.
      this.posError = [0, 0, 0];
      this.rotError = [0, 0, 0, 1];
    } else if (err > 0.002) {
      this.posError = [this.posError[0] + dx, this.posError[1] + dy, this.posError[2] + dz];
      // rotation error = before * inverse(after)
      const inv: Q4 = [-s.q[0], -s.q[1], -s.q[2], s.q[3]];
      this.rotError = qmul(qmul(this.rotError, before.q), inv);
      if (err > 0.05) { this.corrections++; this.lastCorrection = err; }
    }
    this.state = s;
    this.prev = cloneState(s);
  }

  /** Decay visual error (called once per rendered frame). */
  decay(dt: number) {
    const k = Math.exp(-dt * 10);
    this.posError = [this.posError[0] * k, this.posError[1] * k, this.posError[2] * k];
    const r = this.rotError;
    // slerp towards identity
    const w = r[3] < 0 ? -1 : 1;
    const t = 1 - k;
    let x = r[0] * (1 - t), y = r[1] * (1 - t), z = r[2] * (1 - t), ww = r[3] * (1 - t) + w * t;
    const l = Math.hypot(x, y, z, ww) || 1;
    x /= l; y /= l; z /= l; ww /= l;
    this.rotError = [x, y, z, ww];
  }

  reset(state: VehicleState) {
    this.state = cloneState(state);
    this.prev = cloneState(state);
    this.history = [];
    this.posError = [0, 0, 0];
    this.rotError = [0, 0, 0, 1];
  }

  setSpec(spec: PhysicsSpec) { this.spec = spec; }
  get pending() { return this.history.length; }
}
