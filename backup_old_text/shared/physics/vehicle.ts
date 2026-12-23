// Shared vehicle simulation. The server runs it authoritatively; each client runs the same code to
// predict its own car and replays unacknowledged inputs after every server snapshot.
//
// Model: a rigid body (6 DOF) on four spring-damper suspensions raycast against the heightfield,
// with a slip-angle tyre model, friction circle, load sensitivity, engine torque curve, turbo,
// nitrous, automatic or manual gearbox, differential, aero drag/downforce, a stability aid and
// body/ground contact.

import { type V3, type Q4, rotate, rotateInv, qIntegrate, cross, dot, clamp, qFromYaw, smoothstep } from '../math/vec';
import { type PhysicsSpec, torqueCurve } from './spec';
import { SURFACE_GRIP, SURFACE_DRAG, Surface, WATER_Y } from '../maps/terrain';
import type { Collider } from '../maps/world';

export const GRAVITY = 9.81;
const AIR = 1.225;
const SUBSTEPS = 2;
const REVERSE_MAX = 9.7; // m/s
/** Stability aid gains: yaw-rate error (1/s) and slide angle beyond 0.1 rad (1/s²). */
const STAB_YAW = 10;
const STAB_SLIDE = 8;
/** Engine braking torque as a fraction of peak torque: a base plus a part growing with (rpm/redline)². */
const ENGINE_DRAG_BASE = 0.06;
const ENGINE_DRAG_RPM = 0.24;
/** Mass of a full race fuel load (kg). */
const FUEL_MASS = 45;
/** Fuel loaded, per metre of race at full effort, as a share of a flat-out run with no nitrous. */
const FUEL_MARGIN = 0.95;
/**
 * Limp mode once the tank is dry: the engine keeps this share of its torque at walking pace,
 * enough to crawl up the steepest road in the city, fading to none at the limp speed: the
 * route's (`VehicleState.limp`, see shared/race/wear.ts) or LIMP_SPEED (m/s).
 */
const OUT_OF_FUEL_POWER = 0.22;
export const LIMP_SPEED = 45 / 3.6;
/** Grip lost on bald tyres (wear 1). */
const WEAR_GRIP = 0.14;
/** Tyre work (metres slid, weighted by grip in use) per metre of race distance that wears a tyre out. */
const TYRE_LIFE = 0.16;
/** Extra yaw gain at motorway speeds, as a multiple of STAB_YAW. */
const STAB_FAST = 1.5;
/** Speed past 12 m/s (m/s) at which the stability aid's yaw target has halved: steady understeer. */
const UNDERSTEER_SPEED = 14;

export interface PhysicsWorld {
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number): [number, number, number];
  surfaceAt(x: number, z: number): Surface;
  colliders?: { query(x: number, z: number, r: number, out: Collider[]): Collider[] };
}

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (left) .. 1 (right)
  handbrake: boolean;
  nitro: boolean;
  /** Manual gearbox: the driver picks the gear (`gear`: -1 reverse, 1..n); otherwise automatic. */
  manual?: boolean;
  gear?: number;
}

export const NEUTRAL_INPUT: VehicleInput = Object.freeze({ throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false });

export interface VehicleState {
  p: V3;
  v: V3;
  q: Q4;
  w: V3;
  steer: number;
  rpm: number;
  gear: number; // -1 reverse, 1..n forward
  shift: number;
  boost: number;
  nitro: number; // 0..1 remaining
  nitroOn: number; // 0 | 1
  damage: number;
  comp: [number, number, number, number];
  revHold: number; // time the driver has held brake at standstill
  /**
   * Race wear. `raceLen` is the race distance in metres the car was fuelled and shod for (0: no
   * wear or fuel use, as in free roam and the lobby). `fuel` is the share of that fuel left (1..0)
   * and `wear` how far the tyres are worn (0 new .. 1 bald).
   */
  raceLen: number;
  fuel: number;
  wear: number;
  /** Seconds into a pit stop (0: not in the pits). See shared/physics/car-step.ts. */
  pit: number;
  /** Limp-mode speed limit (m/s) once the tank is dry, set per route; 0: the default. */
  limp: number;
}

export interface WheelOut {
  contact: boolean;
  comp: number;
  slip: number; // 0..1 skid intensity (for smoke, marks, squeal)
  surface: Surface;
  x: number; y: number; z: number; // contact point
  vLong: number;
}

export interface StepOut {
  wheels: WheelOut[];
  impact: number; // strongest collision speed this tick (m/s)
  impactPoint: V3 | null;
  inWater: boolean;
  grounded: number;
  speed: number;
  forwardSpeed: number;
}

export const STATE_FLOATS = 31;

export function createState(x: number, y: number, z: number, yaw: number): VehicleState {
  return {
    p: [x, y, z], v: [0, 0, 0], q: qFromYaw(yaw), w: [0, 0, 0], steer: 0, rpm: 900, gear: 1, shift: 0, boost: 0,
    nitro: 1, nitroOn: 0, damage: 0, comp: [0, 0, 0, 0], revHold: 0, raceLen: 0, fuel: 1, wear: 0, pit: 0, limp: 0,
  };
}

export function cloneState(s: VehicleState): VehicleState {
  return { ...s, p: [...s.p], v: [...s.v], q: [...s.q], w: [...s.w], comp: [...s.comp] };
}

export function writeState(s: VehicleState, out: Float32Array | number[], o = 0) {
  out[o++] = s.p[0]; out[o++] = s.p[1]; out[o++] = s.p[2];
  out[o++] = s.v[0]; out[o++] = s.v[1]; out[o++] = s.v[2];
  out[o++] = s.q[0]; out[o++] = s.q[1]; out[o++] = s.q[2]; out[o++] = s.q[3];
  out[o++] = s.w[0]; out[o++] = s.w[1]; out[o++] = s.w[2];
  out[o++] = s.steer; out[o++] = s.rpm; out[o++] = s.gear; out[o++] = s.shift; out[o++] = s.boost;
  out[o++] = s.nitro; out[o++] = s.nitroOn; out[o++] = s.damage;
  out[o++] = s.comp[0]; out[o++] = s.comp[1]; out[o++] = s.comp[2]; out[o++] = s.comp[3];
  out[o++] = s.revHold;
  out[o++] = s.raceLen; out[o++] = s.fuel; out[o++] = s.wear; out[o++] = s.pit; out[o++] = s.limp;
  return o;
}

export function readState(a: ArrayLike<number>, o = 0): VehicleState {
  return {
    p: [a[o], a[o + 1], a[o + 2]], v: [a[o + 3], a[o + 4], a[o + 5]], q: [a[o + 6], a[o + 7], a[o + 8], a[o + 9]],
    w: [a[o + 10], a[o + 11], a[o + 12]], steer: a[o + 13], rpm: a[o + 14], gear: Math.round(a[o + 15]), shift: a[o + 16],
    boost: a[o + 17], nitro: a[o + 18], nitroOn: a[o + 19], damage: a[o + 20],
    comp: [a[o + 21], a[o + 22], a[o + 23], a[o + 24]], revHold: a[o + 25],
    raceLen: a[o + 26], fuel: a[o + 27], wear: a[o + 28], pit: a[o + 29], limp: a[o + 30],
  };
}

const FORWARD: V3 = [0, 0, -1];
const RIGHT: V3 = [1, 0, 0];
const UP: V3 = [0, 1, 0];

/** World-space inverse inertia applied to a torque/angular impulse. */
function applyInvInertia(spec: PhysicsSpec, q: Q4, t: V3): V3 {
  const b = rotateInv(q, t);
  return rotate(q, [b[0] / spec.inertia[0], b[1] / spec.inertia[1], b[2] / spec.inertia[2]]);
}

export function wheelLocal(spec: PhysicsSpec, i: number): V3 {
  const x = i % 2 === 0 ? -spec.halfTrack : spec.halfTrack;
  const z = i < 2 ? -spec.frontAxle : spec.rearAxle;
  const sag = (spec.mass * GRAVITY) / 4 / spec.springK;
  return [x, -spec.cgHeight + spec.restLength - sag, z];
}

export function gearRatio(spec: PhysicsSpec, gear: number) {
  if (gear < 0) return -spec.reverseRatio * spec.finalDrive;
  return (spec.gears[gear - 1] ?? spec.gears[0]) * spec.finalDrive;
}

const scratchColliders: Collider[] = [];

/**
 * Manual gearbox: moves to the driver's requested gear when that is safe. Reverse goes in only
 * near a standstill (and forward gears out of reverse likewise); a downshift that would send the
 * engine past its redline is refused, as a real gearbox's protection would. One shift at a time.
 */
function shiftManual(spec: PhysicsSpec, s: VehicleState, req: number, vFwd: number) {
  const n = spec.gears.length;
  const want = req < 0 ? -1 : clamp(Math.round(req), 1, n);
  if (want === s.gear || s.shift > 0) return;
  if (want === -1 || s.gear === -1) {
    if (Math.abs(vFwd) > 1.5) return;
    s.gear = want;
    s.shift = spec.shiftTime;
    return;
  }
  if (want < s.gear) {
    const wheelRpm = (Math.abs(vFwd) / spec.wheelRadius) * (60 / (2 * Math.PI));
    if (wheelRpm * gearRatio(spec, want) > spec.redline * 1.03) return;
  }
  s.shift = spec.shiftTime * (want > s.gear ? 1 : 0.8);
  s.gear = want;
}

export function makeStepOut(): StepOut {
  return {
    wheels: [0, 1, 2, 3].map(() => ({ contact: false, comp: 0, slip: 0, surface: Surface.Road, x: 0, y: 0, z: 0, vLong: 0 })),
    impact: 0, impactPoint: null, inWater: false, grounded: 0, speed: 0, forwardSpeed: 0,
  };
}

/**
 * Advance one fixed tick (dt = 1/SIM_HZ) in SUBSTEPS sub-steps.
 * Deterministic for identical inputs, spec, world and state.
 */
export function stepVehicle(spec: PhysicsSpec, s: VehicleState, input: VehicleInput, world: PhysicsWorld, dt: number, out: StepOut = makeStepOut()) {
  out.impact = 0;
  out.impactPoint = null;
  const h = dt / SUBSTEPS;
  for (let k = 0; k < SUBSTEPS; k++) substep(spec, s, input, world, h, out);
  collideStatic(spec, s, world, out);
  const spd = Math.hypot(s.v[0], s.v[1], s.v[2]);
  out.speed = spd;
  out.forwardSpeed = dot(s.v, rotate(s.q, FORWARD));
  return out;
}

function substep(spec: PhysicsSpec, s: VehicleState, input: VehicleInput, world: PhysicsWorld, dt: number, out: StepOut) {
  // A race fuel load weighs up to FUEL_MASS and burns off, so cars get lighter as a race goes on.
  const racing = s.raceLen > 0;
  const m = spec.mass + (racing ? FUEL_MASS * Math.max(0, s.fuel) : 0);
  const fwd = rotate(s.q, FORWARD);
  const right = rotate(s.q, RIGHT);
  const up = rotate(s.q, UP);
  const F: V3 = [0, -GRAVITY * m, 0];
  const T: V3 = [0, 0, 0];
  const addForceAt = (f: V3, at: V3) => {
    F[0] += f[0]; F[1] += f[1]; F[2] += f[2];
    const r: V3 = [at[0] - s.p[0], at[1] - s.p[1], at[2] - s.p[2]];
    const t = cross(r, f);
    T[0] += t[0]; T[1] += t[1]; T[2] += t[2];
  };

  const vFwd = dot(s.v, fwd);
  const speed = Math.hypot(s.v[0], s.v[1], s.v[2]);

  // ---------------------------------------------------------- driver controls
  // Automatic: hold brake while (nearly) stopped to engage reverse; throttle returns to drive.
  // Manual: the driver's gear is taken when it is safe (see shiftManual); the pedals never swap.
  let throttle = clamp(input.throttle, 0, 1);
  let brake = clamp(input.brake, 0, 1);
  if (input.manual) {
    s.revHold = 0;
    shiftManual(spec, s, input.gear ?? s.gear, vFwd);
    if (s.gear < 0) throttle *= clamp((REVERSE_MAX + vFwd) / 2, 0, 1);
  } else if (s.gear > 0) {
    if (vFwd < 0.8 && brake > 0.3 && throttle < 0.1) s.revHold += dt; else s.revHold = 0;
    if (s.revHold > 0.25) { s.gear = -1; s.revHold = 0; }
  } else {
    if (vFwd > -0.8 && throttle > 0.3 && brake < 0.1) s.gear = 1;
    // In reverse the pedals swap roles.
    const t = throttle; throttle = brake; brake = t;
    // Reverse is limited to about 35 km/h.
    throttle *= clamp((REVERSE_MAX + vFwd) / 2, 0, 1);
  }

  // Steering: slower and smaller at speed; gentle counter-steer assist when the rear slides. The
  // assist starts past the few degrees of body slip every corner has, so it never takes steering
  // away from a car that is simply turning.
  const vLat = dot(s.v, right);
  const slideAngle = Math.abs(vFwd) > 3 ? Math.atan2(vLat, Math.abs(vFwd)) : 0;
  const slideX = Math.sign(slideAngle) * Math.max(0, Math.abs(slideAngle) - 0.1);
  // At speed, full lock is capped near the angle where the front tyres grip best (their peak slip
  // plus the angle the turn itself needs at the tyres' limit), so a full keypress corners on the
  // limit instead of scrubbing the front past it and washing wide.
  const vAbs = Math.max(Math.abs(vFwd), 1);
  const gripSteer = spec.peakSlip * 0.6 + ((spec.frontAxle + spec.rearAxle) * spec.grip * GRAVITY) / (vAbs * vAbs);
  const maxSteer = Math.min(spec.maxSteer / (1 + Math.max(0, Math.abs(vFwd) - 4) / 13), gripSteer);
  const assist = clamp(slideX * 0.7, -0.35, 0.35) * (vFwd > 0 ? 1 : 0);
  const target = clamp(input.steer, -1, 1) * maxSteer + assist;
  // Weight at speed: the wheel's travel is set as a time to full lock rather than a fixed rate, and
  // that time grows with speed (and a little with mass), so a fast car leans into a turn instead of
  // darting. In town it is unchanged (0.2 s in, 0.13 s back to centre).
  const heavy = smoothstep(12, 50, Math.abs(vFwd)) * clamp(Math.sqrt(spec.mass / 1400), 0.85, 1.2);
  const lockTime = Math.abs(target) < Math.abs(s.steer) ? 0.13 + 0.17 * heavy : 0.2 + 0.32 * heavy;
  const rate = Math.max(maxSteer + Math.abs(assist), 0.05) / lockTime * dt;
  s.steer += clamp(target - s.steer, -rate, rate);

  // ---------------------------------------------------------- engine & gearbox
  const nGears = spec.gears.length;
  const wheelRpm = (Math.abs(vFwd) / spec.wheelRadius) * (60 / (2 * Math.PI));
  if (s.shift > 0) s.shift = Math.max(0, s.shift - dt);
  if (s.gear > 0 && s.shift <= 0 && !input.manual) {
    const rpmNow = wheelRpm * gearRatio(spec, s.gear);
    if (s.gear < nGears && rpmNow > spec.redline * 0.93) { s.gear++; s.shift = spec.shiftTime; }
    else if (s.gear > 1) {
      const rpmLower = wheelRpm * gearRatio(spec, s.gear - 1);
      const down = throttle > 0.85 ? 0.62 : 0.4;
      // How high the lower gear may rev: on the throttle, almost to the limit; under braking, a
      // little engine braking; coasting, a calm drop that keeps engine braking mild.
      const roof = throttle > 0.1 ? 0.86 : brake > 0.3 ? 0.72 : 0.55;
      if (rpmNow < spec.redline * down && rpmLower < spec.redline * roof) { s.gear--; s.shift = spec.shiftTime * 0.7; }
    }
  }
  const ratio = gearRatio(spec, s.gear);
  let rpmTarget = wheelRpm * Math.abs(ratio);
  // Clutch slip at launch keeps the engine in its power band.
  if (Math.abs(s.gear) === 1) rpmTarget = Math.max(rpmTarget, spec.idleRpm + throttle * (spec.redline * 0.55 - spec.idleRpm));
  if (s.shift > 0) rpmTarget = Math.max(spec.idleRpm, rpmTarget * 0.92);
  rpmTarget = clamp(rpmTarget, spec.idleRpm, spec.redline * 1.02);

  // Turbo spools with throttle and revs.
  if (spec.turboGain > 0) {
    const want = throttle * smoothstep(0.25, 0.55, s.rpm / spec.redline);
    const tau = want > s.boost ? spec.turboLag : 0.15;
    s.boost += (want - s.boost) * Math.min(1, dt / tau);
  } else s.boost = 0;

  // Nitrous.
  s.nitroOn = 0;
  if (spec.nitroCapacity > 0) {
    if (input.nitro && s.nitro > 0 && throttle > 0.2 && s.gear > 0) {
      s.nitroOn = 1;
      s.nitro = Math.max(0, s.nitro - dt / spec.nitroCapacity);
    } else s.nitro = Math.min(1, s.nitro + spec.nitroRegen * dt);
  }

  let engineTorque = spec.peakTorque * torqueCurve(spec, s.rpm) * (1 + s.boost * spec.turboGain) * (1 + s.nitroOn * spec.nitroGain);
  engineTorque *= 1 - 0.35 * s.damage;
  // Run dry and the engine only sputters along on what is left in the lines: enough to crawl home
  // and up hills, never fast.
  if (racing && s.fuel <= 0) {
    const limp = s.limp > 0 ? s.limp : LIMP_SPEED;
    engineTorque *= OUT_OF_FUEL_POWER * (1 - smoothstep(limp * 0.5, limp, Math.abs(vFwd)));
  }
  const limiter = s.rpm >= spec.redline ? 0 : 1;
  // Engine braking: off the throttle with the clutch in, the engine's friction and pumping losses
  // drag it, and the gearbox multiplies that at the driven wheels, so a lower gear slows the car
  // harder (and a lift mid-corner settles weight onto the front, or unsettles a rear-drive car's
  // tail a little). It fades out near idle, where the clutch would slip, and only resists the
  // direction the gear drives; it is off during a shift.
  const engRpm = wheelRpm * Math.abs(ratio);
  const coupled = smoothstep(spec.idleRpm * 1.15, spec.idleRpm * 1.8, engRpm) * (vFwd * ratio > 0 ? 1 : 0);
  const engineBrake = spec.peakTorque * spec.engineBraking * (ENGINE_DRAG_BASE + ENGINE_DRAG_RPM * (engRpm / spec.redline) ** 2) * (1 - throttle) * coupled;
  const driveTotal = s.shift > 0 ? 0 : ((engineTorque * throttle * limiter - engineBrake) * ratio * 0.88) / spec.wheelRadius;

  // ---------------------------------------------------------- wheels
  let anySpin = 0;
  let grounded = 0;
  let tyreWork = 0;
  const loads = [0, 0, 0, 0];
  const caps = [0, 0, 0, 0];
  const contacts: (null | { c: V3; n: V3; surf: Surface; x: number; mount: V3 })[] = [null, null, null, null];
  const staticLoad = (m * GRAVITY) / 4;

  // Suspension pass.
  for (let i = 0; i < 4; i++) {
    const lp = wheelLocal(spec, i);
    const mount: V3 = rotate(s.q, lp);
    mount[0] += s.p[0]; mount[1] += s.p[1]; mount[2] += s.p[2];
    const wo = out.wheels[i];
    wo.contact = false;
    if (up[1] < 0.25) { s.comp[i] = 0; continue; }
    const gh = world.heightAt(mount[0], mount[2]);
    const dist = (mount[1] - gh) / up[1];
    const L = dist - spec.wheelRadius;
    if (L > spec.restLength) { s.comp[i] = 0; wo.comp = 0; continue; }
    const x = Math.min(spec.restLength - L, spec.restLength + 0.05);
    const xdot = (x - s.comp[i]) / dt;
    s.comp[i] = x;
    const n = world.normalAt(mount[0], mount[2]);
    const c: V3 = [mount[0] - up[0] * dist, mount[1] - up[1] * dist, mount[2] - up[2] * dist];
    contacts[i] = { c, n, surf: world.surfaceAt(c[0], c[2]), x, mount };
    let fs = spec.springK * x + clamp(spec.damperC * xdot, -staticLoad * 3, staticLoad * 3);
    if (x > spec.travel) fs += spec.springK * 12 * (x - spec.travel) * spec.bumpSensitivity + spec.damperC * 2 * Math.max(0, xdot);
    loads[i] = Math.max(0, fs);
    wo.contact = true;
    wo.comp = x;
    grounded++;
  }
  // Anti-roll bars.
  for (const [a, b] of [[0, 1], [2, 3]] as const) {
    if (!contacts[a] || !contacts[b]) continue;
    const f = spec.antiRoll * (s.comp[a] - s.comp[b]);
    loads[a] = Math.max(0, loads[a] + f);
    loads[b] = Math.max(0, loads[b] - f);
  }

  // Downforce pushes the body into its springs, which raises tyre load.
  const down = 0.5 * AIR * spec.downforceArea * vFwd * vFwd;
  // Tyres lose grip at high speed (heat, and less time for the rubber to key into the road): none
  // up to 80 km/h, then a curve to the full loss at 250 km/h. Downforce wins some of it back.
  const speedFade = clamp((Math.hypot(s.v[0], s.v[1], s.v[2]) - 22) / 48, 0, 1);
  const speedGrip = 1 - spec.speedGripLoss * speedFade * Math.sqrt(speedFade);
  // Worn tyres hold less.
  const tyreGrip = 1 - WEAR_GRIP * s.wear;
  // Tyre capacity per wheel (load-sensitive friction).
  for (let i = 0; i < 4; i++) {
    const ct = contacts[i];
    if (!ct) continue;
    const N = loads[i];
    const loadFactor = clamp(1 - 0.1 * (N / staticLoad - 1), 0.75, 1.1);
    const front = i < 2 ? spec.frontGripScale : 1;
    caps[i] = spec.grip * SURFACE_GRIP[ct.surf] * loadFactor * front * speedGrip * tyreGrip * N;
    loads[i] = N;
  }

  // Drive split between axles and across each axle's differential.
  const frontShare = spec.frontDriveShare;
  const axleDrive = [driveTotal * frontShare, driveTotal * (1 - frontShare)];
  const wheelDrive = [0, 0, 0, 0];
  const spinning = [false, false, false, false];
  for (let a = 0; a < 2; a++) {
    const L = a * 2, R = a * 2 + 1;
    let Fa = axleDrive[a];
    if (a === 1 && input.handbrake) Fa = 0;
    if (Fa === 0) continue;
    const sign = Math.sign(Fa);
    const mag = Math.abs(Fa);
    const cl = caps[L] * 0.95, cr = caps[R] * 0.95;
    const half = mag / 2;
    const weak = Math.min(cl, cr);
    if (half <= weak) { wheelDrive[L] = sign * half; wheelDrive[R] = sign * half; continue; }
    const strongCap = Math.max(cl, cr);
    const lockedStrong = Math.min(strongCap, mag - weak);
    const strong = weak + spec.diffLock * Math.max(0, lockedStrong - weak);
    const weakIdx = cl <= cr ? L : R;
    const strongIdx = weakIdx === L ? R : L;
    wheelDrive[weakIdx] = sign * weak;
    wheelDrive[strongIdx] = sign * strong;
    spinning[weakIdx] = half > weak * 1.02;
    spinning[strongIdx] = mag - weak > strongCap * 1.02 && spec.diffLock > 0.5;
  }

  for (let i = 0; i < 4; i++) {
    const ct = contacts[i];
    const wo = out.wheels[i];
    wo.slip = 0;
    if (!ct) continue;
    const n = ct.n;
    // Suspension force along the body's up axis.
    const fs = loads[i];
    addForceAt([up[0] * fs, up[1] * fs, up[2] * fs], ct.mount);

    // Contact frame.
    let fw = fwd;
    if (i < 2) {
      const cs = Math.cos(s.steer), sn = Math.sin(s.steer);
      fw = [fwd[0] * cs + right[0] * sn, fwd[1] * cs + right[1] * sn, fwd[2] * cs + right[2] * sn];
    }
    const fn = dot(fw, n);
    let fx = fw[0] - n[0] * fn, fy = fw[1] - n[1] * fn, fz = fw[2] - n[2] * fn;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    const fg: V3 = [fx, fy, fz];
    const sg = cross(fg, n);
    const r: V3 = [ct.c[0] - s.p[0], ct.c[1] - s.p[1], ct.c[2] - s.p[2]];
    const wr = cross(s.w, r);
    const vc: V3 = [s.v[0] + wr[0], s.v[1] + wr[1], s.v[2] + wr[2]];
    const vl = dot(vc, fg);
    const vs = dot(vc, sg);
    const N = loads[i];
    const cap = caps[i];
    const share = m / 4;
    const cancelL = (Math.abs(vl) * share) / dt;
    const cancelS = (Math.abs(vs) * share * 0.5) / dt;

    // Longitudinal: drive, brakes (with ABS), rolling and surface drag, handbrake.
    let Fx = wheelDrive[i];
    let locked = false;
    const bias = i < 2 ? spec.brakeBias : 1 - spec.brakeBias;
    const brakeF = Math.min(spec.brakeForce * brake * bias * 0.5, cap * 0.97);
    let resist = brakeF + (spec.rollingResistance + SURFACE_DRAG[ct.surf]) * N;
    if (i >= 2 && input.handbrake) { resist += cap * spec.slideGrip * 0.95; locked = true; }
    if (throttle < 0.05 && brake < 0.05 && Math.abs(vl) < 0.4 && !input.handbrake) resist += cap; // creep stop
    Fx -= Math.sign(vl) * Math.min(resist, cancelL);
    let spin = spinning[i];
    if (Math.abs(Fx) > cap) { Fx = Math.sign(Fx) * cap * spec.slideGrip; spin = true; }

    // Lateral: slip-angle curve, limited by what is left of the friction circle.
    const alpha = Math.atan2(Math.abs(vs), Math.max(Math.abs(vl), 1.5));
    const pk = spec.peakSlip;
    const curve = alpha < pk ? Math.sin((alpha / pk) * (Math.PI / 2)) : 1 - (1 - spec.slideGrip) * smoothstep(pk, pk * 2.6, alpha);
    let latCap = Math.sqrt(Math.max(0, cap * cap - Fx * Fx));
    if (spin) latCap *= 0.45;
    if (locked) latCap *= 0.32;
    const Fy = -Math.sign(vs) * Math.min(cap * curve, latCap, cancelS);
    if (spin) anySpin = Math.max(anySpin, 1);

    const f: V3 = [fg[0] * Fx + sg[0] * Fy, fg[1] * Fx + sg[1] * Fy, fg[2] * Fx + sg[2] * Fy];
    addForceAt(f, ct.c);

    wo.surface = ct.surf;
    wo.x = ct.c[0]; wo.y = ct.c[1]; wo.z = ct.c[2];
    wo.vLong = vl;
    const lateralSkid = smoothstep(pk * 1.1, pk * 2.4, alpha) * smoothstep(3, 8, Math.abs(vs) + Math.abs(vl) * 0.1);
    wo.slip = Math.max(lateralSkid, spin ? clamp(Math.abs(vl) < 25 ? 1 : 0.6, 0, 1) : 0, locked && Math.abs(vl) > 2 ? 0.9 : 0);
    if (racing) {
      // Tyre work, roughly the energy that scrubs rubber off: how hard the tyre is working (its
      // share of the grip in use) times how fast it slides over the road (sideways, plus a few
      // m/s of wheelspin or the whole speed of a locked wheel), plus a little for rolling. A
      // clean corner slides at a few m/s; a drift or a burnout at ten or more.
      const use = Math.min(1.5, Math.hypot(Fx, Fy) / Math.max(cap, 1));
      const slideV = Math.abs(vs) + (spin ? 2 : 0) + (locked ? Math.abs(vl) : 0);
      // Hot, fast-sliding rubber goes faster still, so a drift costs far more than a clean line.
      tyreWork += (use * slideV * (1 + slideV / 8) + 0.02 * Math.abs(vl)) * dt;
    }
  }
  out.grounded = grounded;
  if (racing) {
    // Fuel and tyres are both sized for the race distance (the team fuels for the distance and
    // picks the compound to last it), so a clean drive finishes with fuel to spare and tyres part
    // worn whatever the race length; flat out on nitrous, sliding everywhere, runs short.
    const travelled = Math.abs(vFwd) * dt;
    const effort = (0.55 + 0.45 * throttle) * (1 + 0.8 * s.nitroOn);
    s.fuel = Math.max(0, s.fuel - (travelled * effort) / (s.raceLen * FUEL_MARGIN));
    s.wear = Math.min(1, s.wear + tyreWork / (4 * s.raceLen * TYRE_LIFE));
  }

  // ---------------------------------------------------------- stability aid
  // A yaw controller, like a road car's stability control: it steers the car's rotation towards
  // what the steering asks for, capped at what the tyres can hold, and damps slides past a small
  // angle. It eases off while the handbrake is held (handbrake turns still swing round) and is
  // lighter on cars built to drift; after a slide it brings the car back straight.
  if (grounded >= 3 && vFwd > 4 && s.gear > 0) {
    let capSum = 0, loadSum = 0;
    for (let i = 0; i < 4; i++) { capSum += caps[i]; loadSum += loads[i]; }
    const mu = loadSum > 0 ? capSum / loadSum : spec.grip;
    const L = spec.frontAxle + spec.rearAxle;
    const r = dot(s.w, up);
    const rMax = (mu * GRAVITY) / vFwd;
    // The yaw the steering asks for, with a road car's understeer at speed (characteristic speed
    // about 80 km/h past town pace), capped at what the tyres can hold.
    const us = 1 + (Math.max(0, vFwd - 12) / UNDERSTEER_SPEED) ** 2;
    const rDes = clamp((-vFwd * Math.tan(s.steer)) / (L * us), -rMax * 1.05, rMax * 1.05);
    const gain = input.handbrake ? 0 : spec.stability * smoothstep(4, 14, vFwd);
    // Over-rotation (or rotation against the steering) is damped fully; under-rotation is helped
    // at half strength, which stops the slow yaw swing the tyres alone leave after turn-in.
    let excess = r - rDes;
    if (Math.sign(r) === Math.sign(rDes) && Math.abs(r) < Math.abs(rDes)) excess *= 0.5;
    // At speed the car's own yaw is barely damped (it rotates, then the slide catches up a second
    // later), so the aid holds the target more firmly there: the car settles into a fast corner in
    // one smooth movement instead of darting in and sagging out.
    const fast = smoothstep(20, 45, vFwd);
    excess = Math.sign(excess) * Math.max(0, Math.abs(excess) - 0.03 + 0.02 * fast);
    const beta = Math.atan2(vLat, vFwd);
    const betaX = Math.sign(beta) * Math.max(0, Math.abs(beta) - 0.1);
    const Ty = -gain * spec.inertia[1] * (STAB_YAW * (1 + STAB_FAST * fast) * excess + STAB_SLIDE * betaX);
    T[0] += up[0] * Ty; T[1] += up[1] * Ty; T[2] += up[2] * Ty;
  }

  // Engine speed follows the wheels, or flares when they spin.
  if (anySpin && throttle > 0.3) rpmTarget = Math.min(spec.redline * 1.01, rpmTarget + throttle * spec.redline * 0.35);
  s.rpm += (rpmTarget - s.rpm) * Math.min(1, dt / 0.06);

  // ---------------------------------------------------------- aero & body
  const vmag = speed;
  const drag = 0.5 * AIR * spec.dragArea * vmag;
  F[0] -= drag * s.v[0]; F[1] -= drag * s.v[1]; F[2] -= drag * s.v[2];
  F[0] -= up[0] * down; F[1] -= up[1] * down; F[2] -= up[2] * down;

  // Water: heavy drag, buoyancy-ish.
  out.inWater = s.p[1] < WATER_Y + 0.2 && world.surfaceAt(s.p[0], s.p[2]) === Surface.Water;
  if (out.inWater) {
    F[0] -= s.v[0] * m * 1.5; F[1] -= s.v[1] * m * 1.5; F[2] -= s.v[2] * m * 1.5;
    F[1] += m * GRAVITY * 0.6;
  }

  // Body corners against the ground (roll-overs, landing on the floor, steep banks).
  const yb = -spec.cgHeight - spec.wheelRadius + 0.16;
  const yt = spec.height - spec.cgHeight - spec.wheelRadius;
  for (let c = 0; c < 8; c++) {
    const lp: V3 = [(c & 1 ? 1 : -1) * spec.halfWidth * 0.95, c & 4 ? yt : yb, (c & 2 ? 1 : -1) * spec.halfLength * 0.92];
    const wp = rotate(s.q, lp);
    wp[0] += s.p[0]; wp[1] += s.p[1]; wp[2] += s.p[2];
    const gh = world.heightAt(wp[0], wp[2]);
    const pen = gh - wp[1];
    if (pen <= 0) continue;
    const n = world.normalAt(wp[0], wp[2]);
    const r: V3 = [wp[0] - s.p[0], wp[1] - s.p[1], wp[2] - s.p[2]];
    const wr = cross(s.w, r);
    const vc: V3 = [s.v[0] + wr[0], s.v[1] + wr[1], s.v[2] + wr[2]];
    const vn = dot(vc, n);
    const fn = Math.max(0, m * 140 * pen - m * 14 * vn);
    const vt: V3 = [vc[0] - n[0] * vn, vc[1] - n[1] * vn, vc[2] - n[2] * vn];
    const vtl = Math.hypot(vt[0], vt[1], vt[2]) || 1;
    const ff = Math.min(fn * 0.55, (vtl * m) / 8 / dt);
    addForceAt([n[0] * fn - (vt[0] / vtl) * ff, n[1] * fn - (vt[1] / vtl) * ff, n[2] * fn - (vt[2] / vtl) * ff], wp);
    if (vn < -4) out.impact = Math.max(out.impact, -vn * 0.6);
  }

  // ---------------------------------------------------------- integrate
  s.v[0] += (F[0] / m) * dt; s.v[1] += (F[1] / m) * dt; s.v[2] += (F[2] / m) * dt;
  const dw = applyInvInertia(spec, s.q, T);
  s.w[0] += dw[0] * dt; s.w[1] += dw[1] * dt; s.w[2] += dw[2] * dt;
  // Light angular damping, stronger in the air for controllable jumps.
  const ad = grounded ? 0.5 : 1.2;
  s.w[0] *= 1 - ad * dt; s.w[1] *= 1 - ad * dt * 0.6; s.w[2] *= 1 - ad * dt;
  s.p[0] += s.v[0] * dt; s.p[1] += s.v[1] * dt; s.p[2] += s.v[2] * dt;
  s.q = qIntegrate(s.q, s.w, dt);
}

// ------------------------------------------------------------------ collisions

/** Car footprint: three circles along the body. Returns local z offsets and radius. */
export function footprint(spec: PhysicsSpec) {
  const r = spec.halfWidth * 0.98;
  const e = Math.max(0, spec.halfLength - r);
  return { r, offs: [-e, 0, e] };
}

function collideStatic(spec: PhysicsSpec, s: VehicleState, world: PhysicsWorld, out: StepOut) {
  // World bounds.
  const B = 1012;
  for (const ax of [0, 2] as const) {
    if (s.p[ax] > B) { s.p[ax] = B; if (s.v[ax] > 0) { out.impact = Math.max(out.impact, s.v[ax]); s.v[ax] *= -0.2; } }
    if (s.p[ax] < -B) { s.p[ax] = -B; if (s.v[ax] < 0) { out.impact = Math.max(out.impact, -s.v[ax]); s.v[ax] *= -0.2; } }
  }
  if (!world.colliders) return;
  const { r, offs } = footprint(spec);
  const fwd = rotate(s.q, FORWARD);
  const list = world.colliders.query(s.p[0], s.p[2], spec.halfLength + 2, scratchColliders);
  if (!list.length) return;
  const yLo = s.p[1] - 1, yHi = s.p[1] + 1.2;
  for (let iter = 0; iter < 2; iter++) {
    for (const off of offs) {
      const cx = s.p[0] - fwd[0] * off, cz = s.p[2] - fwd[2] * off;
      for (const c of list) {
        if (c.y1 < yLo || c.y0 > yHi) continue;
        let nx = 0, nz = 0, pen = 0;
        if (c.type === 1) {
          const dx = cx - c.x, dz = cz - c.z;
          const d = Math.hypot(dx, dz);
          pen = r + c.r - d;
          if (pen <= 0) continue;
          nx = d > 1e-6 ? dx / d : 1; nz = d > 1e-6 ? dz / d : 0;
        } else {
          const dx = cx - c.x, dz = cz - c.z;
          const lx = dx * c.c + dz * c.s, lz = -dx * c.s + dz * c.c;
          const qx = clamp(lx, -c.hx, c.hx), qz = clamp(lz, -c.hz, c.hz);
          let ex = lx - qx, ez = lz - qz;
          let d = Math.hypot(ex, ez);
          if (d > 1e-6) {
            pen = r - d;
            if (pen <= 0) continue;
            ex /= d; ez /= d;
          } else {
            // Centre inside the box: push out along the shallowest axis.
            const px = c.hx - Math.abs(lx), pz = c.hz - Math.abs(lz);
            if (px < pz) { ex = Math.sign(lx) || 1; ez = 0; d = px; } else { ex = 0; ez = Math.sign(lz) || 1; d = pz; }
            pen = r + d;
          }
          nx = ex * c.c - ez * c.s; nz = ex * c.s + ez * c.c;
        }
        resolveContact(spec, s, [nx, 0, nz], pen, [cx - nx * r, s.p[1], cz - nz * r], out);
      }
    }
  }
}

function resolveContact(spec: PhysicsSpec, s: VehicleState, n: V3, pen: number, at: V3, out: StepOut) {
  s.p[0] += n[0] * pen;
  s.p[2] += n[2] * pen;
  const r: V3 = [at[0] - s.p[0], at[1] - s.p[1], at[2] - s.p[2]];
  const vc = [s.v[0] + (s.w[1] * r[2] - s.w[2] * r[1]), 0, s.v[2] + (s.w[0] * r[1] - s.w[1] * r[0])] as V3;
  const vn = vc[0] * n[0] + vc[2] * n[2];
  if (vn >= 0) return;
  const e = 0.12;
  const rn = cross(r, n);
  const k = 1 / spec.mass + dot(cross(applyInvInertia(spec, s.q, rn), r), n);
  const j = (-(1 + e) * vn) / k;
  applyImpulse(spec, s, [n[0] * j, 0, n[2] * j], r);
  // Friction along the wall.
  const t: V3 = [vc[0] - n[0] * vn, 0, vc[2] - n[2] * vn];
  const tl = Math.hypot(t[0], t[2]);
  if (tl > 1e-4) {
    const jt = Math.min(j * 0.25, (tl * spec.mass) / 3);
    applyImpulse(spec, s, [(-t[0] / tl) * jt, 0, (-t[2] / tl) * jt], r);
  }
  const impact = -vn;
  if (impact > out.impact) { out.impact = impact; out.impactPoint = at; }
  if (impact > 5) s.damage = Math.min(1, s.damage + (impact - 5) * 0.006 * spec.damageScale);
}

function applyImpulse(spec: PhysicsSpec, s: VehicleState, j: V3, r: V3) {
  s.v[0] += j[0] / spec.mass; s.v[1] += j[1] / spec.mass; s.v[2] += j[2] / spec.mass;
  const dw = applyInvInertia(spec, s.q, cross(r, j));
  s.w[0] += dw[0]; s.w[1] += dw[1]; s.w[2] += dw[2];
}

/** Resolve a collision between two cars (server side). Returns impact speed or 0. */
export function collideCars(sa: PhysicsSpec, a: VehicleState, sb: PhysicsSpec, b: VehicleState): number {
  const dx0 = b.p[0] - a.p[0], dz0 = b.p[2] - a.p[2];
  if (dx0 * dx0 + dz0 * dz0 > (sa.halfLength + sb.halfLength + 0.5) ** 2) return 0;
  if (Math.abs(b.p[1] - a.p[1]) > 2) return 0;
  const fa = footprint(sa), fb = footprint(sb);
  const fwa = rotate(a.q, FORWARD), fwb = rotate(b.q, FORWARD);
  let best = 0;
  for (const oa of fa.offs) for (const ob of fb.offs) {
    const ax = a.p[0] - fwa[0] * oa, az = a.p[2] - fwa[2] * oa;
    const bx = b.p[0] - fwb[0] * ob, bz = b.p[2] - fwb[2] * ob;
    const dx = bx - ax, dz = bz - az;
    const d = Math.hypot(dx, dz);
    const pen = fa.r + fb.r - d;
    if (pen <= 0) continue;
    const n: V3 = d > 1e-6 ? [dx / d, 0, dz / d] : [1, 0, 0];
    const ima = 1 / sa.mass, imb = 1 / sb.mass;
    const corr = pen / (ima + imb);
    a.p[0] -= n[0] * corr * ima; a.p[2] -= n[2] * corr * ima;
    b.p[0] += n[0] * corr * imb; b.p[2] += n[2] * corr * imb;
    const at: V3 = [(ax + bx) / 2, (a.p[1] + b.p[1]) / 2, (az + bz) / 2];
    const ra: V3 = [at[0] - a.p[0], at[1] - a.p[1], at[2] - a.p[2]];
    const rb: V3 = [at[0] - b.p[0], at[1] - b.p[1], at[2] - b.p[2]];
    const va = cross(a.w, ra), vb = cross(b.w, rb);
    const rel: V3 = [b.v[0] + vb[0] - a.v[0] - va[0], 0, b.v[2] + vb[2] - a.v[2] - va[2]];
    const vn = dot(rel, n);
    if (vn >= 0) continue;
    const e = 0.2;
    const ka = dot(cross(applyInvInertia(sa, a.q, cross(ra, n)), ra), n);
    const kb = dot(cross(applyInvInertia(sb, b.q, cross(rb, n)), rb), n);
    const j = (-(1 + e) * vn) / (ima + imb + ka + kb);
    applyImpulse(sa, a, [-n[0] * j, 0, -n[2] * j], ra);
    applyImpulse(sb, b, [n[0] * j, 0, n[2] * j], rb);
    // Side-swipe friction.
    const t: V3 = [rel[0] - n[0] * vn, 0, rel[2] - n[2] * vn];
    const tl = Math.hypot(t[0], t[2]);
    if (tl > 1e-3) {
      const jt = Math.min(j * 0.2, tl / (ima + imb) * 0.5);
      applyImpulse(sa, a, [(t[0] / tl) * jt, 0, (t[2] / tl) * jt], ra);
      applyImpulse(sb, b, [(-t[0] / tl) * jt, 0, (-t[2] / tl) * jt], rb);
    }
    const impact = -vn;
    if (impact > 6) {
      a.damage = Math.min(1, a.damage + (impact - 6) * 0.004 * sa.damageScale);
      b.damage = Math.min(1, b.damage + (impact - 6) * 0.004 * sb.damageScale);
    }
    best = Math.max(best, impact);
  }
  return best;
}

/** True when the car is resting on its roof or side. */
export const isFlipped = (s: VehicleState) => rotate(s.q, UP)[1] < 0.3;
