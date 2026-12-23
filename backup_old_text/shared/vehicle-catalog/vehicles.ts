// The twelve starter vehicles. Every brand and model is fictional. All are free to pick; they are
// balanced so that no car dominates (see tests/unit/balance.test.ts). Physical values feed the shared
// simulation directly; display figures (top speed, 0-100) are measured by running that simulation.

export type Drivetrain = 'FWD' | 'RWD' | 'AWD';
export type BodyStyle = 'compact' | 'hatch' | 'sedan' | 'muscle' | 'sports' | 'suv' | 'drift' | 'classic' | 'coupe';
export type VehicleCategory = 'Compact' | 'Hatchback' | 'Sedan' | 'Muscle' | 'Sports' | 'SUV' | 'Drift' | 'Classic';

export interface VehicleDef {
  id: string;
  brand: string;
  model: string;
  category: VehicleCategory;
  blurb: string;
  // --- engine & drivetrain
  peakTorque: number; // N·m at the crank
  torquePeakFrac: number; // where torque peaks, fraction of redline
  idleRpm: number;
  redline: number;
  cylinders: number; // engine sound character
  gears: number[];
  finalDrive: number;
  shiftTime: number; // seconds without drive during a shift
  drivetrain: Drivetrain;
  awdFrontShare?: number; // torque to the front axle for AWD
  diffLock: number; // 0 open .. 1 locked
  // --- chassis
  mass: number; // kg
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  track: number;
  cgHeight: number; // above the wheel centre line
  weightFront: number; // static front weight fraction
  wheelRadius: number;
  // --- tyres, brakes, suspension, aero
  grip: number; // peak friction coefficient
  peakSlip: number; // slip angle (rad) at peak lateral grip
  slideGrip: number; // fraction of grip once sliding
  brakeForce: number; // N total at full pedal
  brakeBias: number; // front fraction
  springHz: number; // suspension natural frequency
  damping: number; // damping ratio
  antiRoll: number; // N/m equivalent
  restLength: number;
  travel: number;
  dragArea: number; // Cd·A (m²)
  downforceArea: number; // Cl·A (m²)
  maxSteer: number; // rad at standstill
  /** Stability aid strength, 0..1 (default 1). Drift cars run lighter so they hold a slide. */
  stability?: number;
  durability: number; // 0.6 .. 1.4; higher takes less damage
  // --- look
  body: BodyStyle;
  defaultColor: string;
  defaultSecondary: string;
}

export const VEHICLES: VehicleDef[] = [
  {
    id: 'kessler-mito', brand: 'Kessler', model: 'Mito', category: 'Compact',
    blurb: 'Tiny, light and eager. Lives for tight city corners.',
    peakTorque: 232, torquePeakFrac: 0.55, idleRpm: 900, redline: 7200, cylinders: 4,
    gears: [3.4, 2.1, 1.5, 1.15, 0.92, 0.78], finalDrive: 4.2, shiftTime: 0.24, drivetrain: 'FWD', diffLock: 0.1,
    mass: 1020, length: 3.85, width: 1.74, height: 1.45, wheelbase: 2.45, track: 1.5, cgHeight: 0.28, weightFront: 0.62, wheelRadius: 0.30,
    grip: 1.18, peakSlip: 0.15, slideGrip: 0.84, brakeForce: 13500, brakeBias: 0.66, springHz: 1.9, damping: 0.38, antiRoll: 14000,
    restLength: 0.32, travel: 0.18, dragArea: 0.62, downforceArea: 0.05, maxSteer: 0.62, durability: 0.9,
    body: 'compact', defaultColor: '#e2c044', defaultSecondary: '#1d1f24',
  },
  {
    id: 'vanta-pulse', brand: 'Vanta', model: 'Pulse GTi', category: 'Hatchback',
    blurb: 'The hot hatch benchmark. Front-driven, playful lift-off.',
    peakTorque: 355, torquePeakFrac: 0.42, idleRpm: 850, redline: 6800, cylinders: 4,
    gears: [3.3, 2.05, 1.45, 1.1, 0.88, 0.74], finalDrive: 3.9, shiftTime: 0.2, drivetrain: 'FWD', diffLock: 0.25,
    mass: 1290, length: 4.25, width: 1.79, height: 1.45, wheelbase: 2.62, track: 1.54, cgHeight: 0.3, weightFront: 0.61, wheelRadius: 0.32,
    grip: 1.13, peakSlip: 0.15, slideGrip: 0.82, brakeForce: 16500, brakeBias: 0.65, springHz: 1.8, damping: 0.36, antiRoll: 16000,
    restLength: 0.32, travel: 0.18, dragArea: 0.66, downforceArea: 0.08, maxSteer: 0.6, durability: 1.0,
    body: 'hatch', defaultColor: '#c3262f', defaultSecondary: '#1a1a1a',
  },
  {
    id: 'orion-sabre', brand: 'Orion', model: 'Sabre', category: 'Sedan',
    blurb: 'Executive sedan with a big straight-six and a calm chassis.',
    peakTorque: 400, torquePeakFrac: 0.4, idleRpm: 750, redline: 6600, cylinders: 6,
    gears: [3.6, 2.2, 1.55, 1.2, 1.0, 0.8, 0.67], finalDrive: 3.4, shiftTime: 0.22, drivetrain: 'RWD', diffLock: 0.25,
    mass: 1620, length: 4.85, width: 1.86, height: 1.45, wheelbase: 2.86, track: 1.6, cgHeight: 0.32, weightFront: 0.52, wheelRadius: 0.34,
    grip: 1.04, peakSlip: 0.14, slideGrip: 0.84, brakeForce: 19000, brakeBias: 0.62, springHz: 1.6, damping: 0.4, antiRoll: 18000,
    restLength: 0.34, travel: 0.2, dragArea: 0.64, downforceArea: 0.08, maxSteer: 0.58, durability: 1.15,
    body: 'sedan', defaultColor: '#2b3440', defaultSecondary: '#121417',
  },
  {
    id: 'hakuto-ryu', brand: 'Hakuto', model: 'Ryu RS', category: 'Sedan',
    blurb: 'Rally-bred turbo sedan. All-wheel drive grips anywhere.',
    peakTorque: 318, torquePeakFrac: 0.5, idleRpm: 900, redline: 7000, cylinders: 4,
    gears: [3.5, 2.15, 1.5, 1.15, 0.92, 0.76], finalDrive: 4.0, shiftTime: 0.22, drivetrain: 'AWD', awdFrontShare: 0.45, diffLock: 0.35,
    mass: 1480, length: 4.55, width: 1.8, height: 1.47, wheelbase: 2.65, track: 1.55, cgHeight: 0.31, weightFront: 0.58, wheelRadius: 0.32,
    grip: 1.0, peakSlip: 0.15, slideGrip: 0.86, brakeForce: 17500, brakeBias: 0.62, springHz: 1.7, damping: 0.38, antiRoll: 15000,
    restLength: 0.34, travel: 0.21, dragArea: 0.7, downforceArea: 0.12, maxSteer: 0.6, durability: 1.1,
    body: 'sedan', defaultColor: '#2457c5', defaultSecondary: '#d8d8d8',
  },
  {
    id: 'brava-stallion', brand: 'Brava', model: 'Stallion 68', category: 'Muscle',
    blurb: 'Old-school V8 brawler. Huge torque, nervous rear end.',
    peakTorque: 600, torquePeakFrac: 0.38, idleRpm: 700, redline: 6000, cylinders: 8,
    gears: [2.9, 1.9, 1.35, 1.0, 0.8], finalDrive: 3.2, shiftTime: 0.3, drivetrain: 'RWD', diffLock: 0.2,
    mass: 1680, length: 4.75, width: 1.9, height: 1.35, wheelbase: 2.75, track: 1.6, cgHeight: 0.34, weightFront: 0.55, wheelRadius: 0.34,
    grip: 1.03, peakSlip: 0.13, slideGrip: 0.8, brakeForce: 17000, brakeBias: 0.64, springHz: 1.45, damping: 0.32, antiRoll: 12000,
    restLength: 0.35, travel: 0.22, dragArea: 0.74, downforceArea: 0.0, maxSteer: 0.56, durability: 1.3,
    body: 'muscle', defaultColor: '#e86a1d', defaultSecondary: '#101010',
  },
  {
    id: 'ironclad-brute', brand: 'Ironclad', model: 'Brute SS', category: 'Muscle',
    blurb: 'Modern muscle. Heavy, brutal in a straight line, tough as nails.',
    peakTorque: 620, torquePeakFrac: 0.45, idleRpm: 750, redline: 6400, cylinders: 8,
    gears: [3.0, 2.0, 1.4, 1.05, 0.84, 0.68], finalDrive: 3.1, shiftTime: 0.26, drivetrain: 'RWD', diffLock: 0.3,
    mass: 1840, length: 4.95, width: 1.95, height: 1.38, wheelbase: 2.95, track: 1.65, cgHeight: 0.34, weightFront: 0.54, wheelRadius: 0.35,
    grip: 0.99, peakSlip: 0.13, slideGrip: 0.82, brakeForce: 19500, brakeBias: 0.63, springHz: 1.55, damping: 0.34, antiRoll: 15000,
    restLength: 0.34, travel: 0.2, dragArea: 0.72, downforceArea: 0.04, maxSteer: 0.55, durability: 1.4,
    body: 'muscle', defaultColor: '#151515', defaultSecondary: '#b31b1b',
  },
  {
    id: 'strada-veloce', brand: 'Strada', model: 'Veloce', category: 'Sports',
    blurb: 'Mid-engine sports car. Sharp, quick and unforgiving at the limit.',
    peakTorque: 365, torquePeakFrac: 0.6, idleRpm: 1000, redline: 8200, cylinders: 6,
    gears: [3.1, 2.1, 1.55, 1.2, 0.98, 0.82], finalDrive: 3.7, shiftTime: 0.16, drivetrain: 'RWD', diffLock: 0.3,
    mass: 1430, length: 4.4, width: 1.92, height: 1.2, wheelbase: 2.55, track: 1.62, cgHeight: 0.24, weightFront: 0.42, wheelRadius: 0.33,
    grip: 1.08, peakSlip: 0.12, slideGrip: 0.78, brakeForce: 19500, brakeBias: 0.58, springHz: 2.1, damping: 0.4, antiRoll: 20000,
    restLength: 0.28, travel: 0.15, dragArea: 0.62, downforceArea: 0.24, maxSteer: 0.56, durability: 0.8,
    body: 'sports', defaultColor: '#d01818', defaultSecondary: '#151515',
  },
  {
    id: 'nimbus-aero', brand: 'Nimbus', model: 'Aero GT', category: 'Sports',
    blurb: 'Grand tourer with clever all-wheel drive. Fast, composed, heavy.',
    peakTorque: 430, torquePeakFrac: 0.48, idleRpm: 850, redline: 7200, cylinders: 6,
    gears: [3.3, 2.1, 1.5, 1.15, 0.92, 0.76, 0.64], finalDrive: 3.5, shiftTime: 0.18, drivetrain: 'AWD', awdFrontShare: 0.35, diffLock: 0.35,
    mass: 1750, length: 4.6, width: 1.94, height: 1.3, wheelbase: 2.7, track: 1.64, cgHeight: 0.28, weightFront: 0.54, wheelRadius: 0.34,
    grip: 1.0, peakSlip: 0.14, slideGrip: 0.84, brakeForce: 20500, brakeBias: 0.6, springHz: 1.9, damping: 0.4, antiRoll: 19000,
    restLength: 0.3, travel: 0.17, dragArea: 0.66, downforceArea: 0.18, maxSteer: 0.55, durability: 1.0,
    body: 'coupe', defaultColor: '#bfc5cc', defaultSecondary: '#202020',
  },
  {
    id: 'taiga-ranger', brand: 'Taiga', model: 'Ranger', category: 'SUV',
    blurb: 'Tall, heavy and unstoppable off the tarmac. Shortcuts welcome.',
    peakTorque: 540, torquePeakFrac: 0.35, idleRpm: 700, redline: 6000, cylinders: 8,
    gears: [3.8, 2.3, 1.55, 1.15, 0.9, 0.72], finalDrive: 3.4, shiftTime: 0.26, drivetrain: 'AWD', awdFrontShare: 0.45, diffLock: 0.45,
    mass: 2020, length: 4.8, width: 1.98, height: 1.8, wheelbase: 2.85, track: 1.68, cgHeight: 0.42, weightFront: 0.53, wheelRadius: 0.38,
    grip: 1.04, peakSlip: 0.16, slideGrip: 0.88, brakeForce: 22000, brakeBias: 0.62, springHz: 1.4, damping: 0.4, antiRoll: 22000,
    restLength: 0.42, travel: 0.28, dragArea: 0.9, downforceArea: 0.0, maxSteer: 0.6, durability: 1.4,
    body: 'suv', defaultColor: '#4b5a3a', defaultSecondary: '#222222',
  },
  {
    id: 'kaido-drift', brand: 'Kaido', model: 'Drift S', category: 'Drift',
    blurb: 'Lightweight rear-drive coupe with a welded diff. Born sideways.',
    peakTorque: 330, torquePeakFrac: 0.55, idleRpm: 900, redline: 7600, cylinders: 4,
    gears: [3.3, 2.1, 1.5, 1.15, 0.94, 0.8], finalDrive: 4.1, shiftTime: 0.2, drivetrain: 'RWD', diffLock: 0.85,
    mass: 1250, length: 4.45, width: 1.76, height: 1.3, wheelbase: 2.52, track: 1.5, cgHeight: 0.27, weightFront: 0.52, wheelRadius: 0.31,
    grip: 1.0, peakSlip: 0.13, slideGrip: 0.9, brakeForce: 16000, brakeBias: 0.6, springHz: 2.0, damping: 0.4, antiRoll: 18000,
    restLength: 0.29, travel: 0.16, dragArea: 0.64, downforceArea: 0.08, maxSteer: 0.72, durability: 0.95, stability: 0.45,
    body: 'drift', defaultColor: '#f2f2f2', defaultSecondary: '#e0255c',
  },
  {
    id: 'rosso-classico', brand: 'Rosso', model: 'Classico 300', category: 'Classic',
    blurb: 'A 1960s grand tourer. Light, revvy V12 and skinny tyres.',
    peakTorque: 298, torquePeakFrac: 0.62, idleRpm: 900, redline: 7800, cylinders: 12,
    gears: [3.2, 2.15, 1.55, 1.2, 0.95], finalDrive: 3.9, shiftTime: 0.32, drivetrain: 'RWD', diffLock: 0.15,
    mass: 1180, length: 4.4, width: 1.72, height: 1.25, wheelbase: 2.4, track: 1.42, cgHeight: 0.3, weightFront: 0.5, wheelRadius: 0.33,
    grip: 1.0, peakSlip: 0.14, slideGrip: 0.86, brakeForce: 14500, brakeBias: 0.6, springHz: 1.6, damping: 0.32, antiRoll: 11000,
    restLength: 0.32, travel: 0.19, dragArea: 0.6, downforceArea: 0.0, maxSteer: 0.6, durability: 0.85,
    body: 'classic', defaultColor: '#8a1c1c', defaultSecondary: '#e8e0cc',
  },
  {
    id: 'meridian-72', brand: 'Meridian', model: "Coupe '72", category: 'Classic',
    blurb: 'Boxy 70s coupe with a lazy six. Tough, simple and surprisingly quick.',
    peakTorque: 400, torquePeakFrac: 0.4, idleRpm: 750, redline: 6200, cylinders: 6,
    gears: [3.0, 1.95, 1.4, 1.05, 0.85], finalDrive: 3.45, shiftTime: 0.3, drivetrain: 'RWD', diffLock: 0.3,
    mass: 1360, length: 4.6, width: 1.78, height: 1.35, wheelbase: 2.62, track: 1.5, cgHeight: 0.31, weightFront: 0.53, wheelRadius: 0.33,
    grip: 1.02, peakSlip: 0.14, slideGrip: 0.86, brakeForce: 15500, brakeBias: 0.62, springHz: 1.55, damping: 0.33, antiRoll: 12000,
    restLength: 0.33, travel: 0.2, dragArea: 0.66, downforceArea: 0.0, maxSteer: 0.6, durability: 1.2,
    body: 'classic', defaultColor: '#1f6f63', defaultSecondary: '#d9d2bf',
  },
];

export const VEHICLE_BY_ID = new Map(VEHICLES.map((v) => [v.id, v]));
export const DEFAULT_VEHICLE_ID = 'vanta-pulse';
export const vehicleName = (v: VehicleDef) => `${v.brand} ${v.model}`;
