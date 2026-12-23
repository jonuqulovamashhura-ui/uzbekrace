// Builds the physics spec the simulation runs on from a base vehicle plus installed upgrades.
// This is the only place upgrades turn into numbers, so the server, the client's prediction
// and the garage comparison always agree.

import type { VehicleDef, Drivetrain } from '../vehicle-catalog/vehicles';
import type { UpgradeId } from '../upgrade-catalog/upgrades';


/** Nitrous bottle refill, share per second (about 55 s from empty to full). */
export const NITRO_REGEN = 0.018;
export interface PhysicsSpec {
  mass: number;
  inertia: [number, number, number]; // body-frame principal moments
  cgHeight: number;
  frontAxle: number; // distance CG -> front axle (m)
  rearAxle: number;
  halfTrack: number;
  wheelRadius: number;
  peakTorque: number;
  torquePeakFrac: number;
  idleRpm: number;
  redline: number;
  gears: number[];
  reverseRatio: number;
  finalDrive: number;
  shiftTime: number;
  drivetrain: Drivetrain;
  frontDriveShare: number; // 0 RWD, 1 FWD
  diffLock: number;
  turboGain: number; // extra torque fraction at full boost
  turboLag: number; // spool time constant (s)
  nitroGain: number;
  nitroCapacity: number; // seconds of full boost
  nitroRegen: number; // fraction per second
  grip: number;
  frontGripScale: number;
  peakSlip: number;
  slideGrip: number;
  rollingResistance: number;
  /** Engine braking strength (1 = normal). */
  engineBraking: number;
  /** Fraction of tyre grip lost at 250 km/h (none below 80 km/h). */
  speedGripLoss: number;
  brakeForce: number;
  brakeBias: number;
  springK: number; // per wheel N/m
  damperC: number;
  antiRoll: number;
  restLength: number;
  travel: number;
  dragArea: number;
  downforceArea: number;
  maxSteer: number;
  /** Strength of the stability aid (1 = full; drift cars less). */
  stability: number;
  damageScale: number; // multiplier on impact damage taken
  bumpSensitivity: number; // landing harshness multiplier
  halfLength: number;
  halfWidth: number;
  height: number;
}

export function computeSpec(v: VehicleDef, upgrades: readonly UpgradeId[] = []): PhysicsSpec {
  const has = (id: UpgradeId) => upgrades.includes(id);
  let mass = v.mass;
  let torque = v.peakTorque;
  let torquePeakFrac = v.torquePeakFrac;
  let redline = v.redline;
  let weightFront = v.weightFront;
  let gears = [...v.gears];
  let finalDrive = v.finalDrive;
  let shiftTime = v.shiftTime;
  let diffLock = v.diffLock;
  let grip = v.grip;
  let frontGripScale = 1;
  let peakSlip = v.peakSlip;
  let slideGrip = v.slideGrip;
  let rollingResistance = 0.012;
  let speedGripLoss = 0.12;
  let brakeForce = v.brakeForce;
  let springHz = v.springHz;
  let damping = v.damping;
  let antiRoll = v.antiRoll;
  let cgHeight = v.cgHeight;
  let dragArea = v.dragArea;
  let downforceArea = v.downforceArea;
  let damageScale = 1 / v.durability;
  let bumpSensitivity = 1;
  let turboGain = 0;
  let turboLag = 0;
  let nitroGain = 0;
  let nitroCapacity = 0;

  if (has('ecu')) { torque *= 1.08; redline += 300; damageScale *= 1.08; }
  if (has('intake')) { torque *= 1.04; torquePeakFrac = Math.min(0.75, torquePeakFrac + 0.05); }
  if (has('exhaust')) { torque *= 1.06; torquePeakFrac = Math.min(0.78, torquePeakFrac + 0.04); mass += 6; }
  if (has('turbo')) { turboGain = 0.24; turboLag = has('intake') ? 0.55 : 0.8; mass += 35; weightFront += 0.005; }
  if (has('engine')) { torque *= 1.18; redline += 500; mass += 45; weightFront += 0.015; }
  if (has('transmission')) {
    shiftTime *= 0.45;
    // Closer ratios: pull the gears towards the middle; top gear slightly shorter.
    const mid = gears[Math.floor(gears.length / 2)];
    gears = gears.map((g) => mid + (g - mid) * 0.88);
    gears[gears.length - 1] *= 1.03;
    finalDrive *= 1.0;
  }
  if (has('sport-tires')) { grip *= 1.07; rollingResistance *= 1.12; }
  if (has('racing-tires')) { speedGripLoss *= 0.75; grip *= 1.15; peakSlip *= 0.88; slideGrip *= 0.93; rollingResistance *= 1.25; frontGripScale *= 1.02; }
  if (has('brakes')) { brakeForce *= 1.3; mass += 8; }
  if (has('suspension')) { springHz *= 1.25; damping *= 1.15; antiRoll *= 1.45; cgHeight -= 0.03; bumpSensitivity *= 1.6; }
  if (has('weight')) { mass *= 0.92; damageScale *= 1.2; }
  if (has('lsd')) { diffLock = Math.max(diffLock, 0.75); frontGripScale *= 0.97; }
  if (has('aero')) { downforceArea += 0.55; dragArea *= 1.12; }
  if (has('nitrous')) { nitroGain = 0.4; nitroCapacity = 6; mass += 18; }

  const frontAxle = v.wheelbase * (1 - weightFront);
  const rearAxle = v.wheelbase * weightFront;
  const corner = mass / 4;
  const omega = 2 * Math.PI * springHz;
  const springK = corner * omega * omega;
  const damperC = 2 * damping * Math.sqrt(springK * corner);
  const l = v.length;
  const w = v.width;
  const h = v.height * 0.7;
  const inertia: [number, number, number] = [
    (mass / 12) * (h * h + l * l) * 0.9, // pitch (about X)
    (mass / 12) * (w * w + l * l) * 0.95, // yaw (about Y)
    (mass / 12) * (w * w + h * h) * 1.1, // roll (about Z)
  ];

  return {
    mass,
    inertia,
    cgHeight,
    frontAxle,
    rearAxle,
    halfTrack: v.track / 2,
    wheelRadius: v.wheelRadius,
    peakTorque: torque,
    torquePeakFrac,
    idleRpm: v.idleRpm,
    redline,
    gears,
    reverseRatio: gears[0] * 1.05,
    finalDrive,
    shiftTime,
    drivetrain: v.drivetrain,
    frontDriveShare: v.drivetrain === 'FWD' ? 1 : v.drivetrain === 'RWD' ? 0 : v.awdFrontShare ?? 0.4,
    diffLock,
    turboGain,
    turboLag,
    nitroGain,
    nitroCapacity,
    nitroRegen: NITRO_REGEN,
    grip,
    frontGripScale,
    peakSlip,
    slideGrip,
    rollingResistance,
    engineBraking: 1,
    speedGripLoss,
    brakeForce,
    brakeBias: v.brakeBias,
    springK,
    damperC,
    antiRoll,
    restLength: v.restLength,
    travel: v.travel,
    dragArea,
    downforceArea,
    maxSteer: v.maxSteer,
    stability: v.stability ?? 1,
    damageScale,
    bumpSensitivity,
    halfLength: v.length / 2,
    halfWidth: v.width / 2,
    height: v.height,
  };
}

/** Torque curve: rises from idle, peaks at torquePeakFrac, falls towards redline. Returns 0..1. */
export function torqueCurve(spec: PhysicsSpec, rpm: number) {
  const x = rpm / spec.redline;
  const p = spec.torquePeakFrac;
  if (x <= p) {
    const t = Math.max(0, x / p);
    return 0.55 + 0.45 * Math.sin((t * Math.PI) / 2);
  }
  const t = (x - p) / (1 - p);
  return 1 - 0.32 * t * t;
}

/** Peak power in kW, found by sampling the curve. */
export function peakPowerKw(spec: PhysicsSpec) {
  let best = 0;
  for (let rpm = spec.idleRpm; rpm <= spec.redline; rpm += 50) {
    const t = spec.peakTorque * torqueCurve(spec, rpm) * (1 + spec.turboGain);
    best = Math.max(best, (t * rpm * 2 * Math.PI) / 60 / 1000);
  }
  return best;
}
