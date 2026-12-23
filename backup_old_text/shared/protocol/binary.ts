// Binary codecs for the hot path: driving inputs (client -> server) and world snapshots
// (server -> client). Lobby and race messages stay JSON. See docs/MULTIPLAYER.md.

import type { VehicleInput, VehicleState } from '../physics/vehicle';
import { STATE_FLOATS, writeState, readState } from '../physics/vehicle';

export const MSG_INPUT = 1;
export const MSG_SNAPSHOT = 2;

export const IN_HANDBRAKE = 1;
export const IN_NITRO = 2;
export const IN_HORN = 4;
export const IN_LIGHTS = 8;
/** Manual gearbox; the top three bits then carry the requested gear (0 = reverse, 1..7). */
export const IN_MANUAL = 16;
const GEAR_SHIFT = 5;

const gearBits = (f: VehicleInput) => (f.manual ? IN_MANUAL | ((f.gear != null && f.gear < 0 ? 0 : Math.max(1, Math.min(7, Math.round(f.gear ?? 1)))) << GEAR_SHIFT) : 0);
const gearOf = (fl: number) => (fl & IN_MANUAL ? { manual: true, gear: (fl >> GEAR_SHIFT) & 7 || -1 } : {});

export interface InputFrame extends VehicleInput {
  horn: boolean;
  lights: boolean;
}

/**
 * [u8 type][u32 firstSeq][u8 count] then per input [u8 throttle][u8 brake][i8 steer][u8 flags].
 * Flags: handbrake, nitro, horn, lights, manual; with manual, bits 5-7 are the requested gear.
 */
export function encodeInputs(firstSeq: number, frames: InputFrame[]): ArrayBuffer {
  const buf = new ArrayBuffer(6 + frames.length * 4);
  const dv = new DataView(buf);
  dv.setUint8(0, MSG_INPUT);
  dv.setUint32(1, firstSeq >>> 0);
  dv.setUint8(5, frames.length);
  let o = 6;
  for (const f of frames) {
    dv.setUint8(o++, Math.round(Math.min(1, Math.max(0, f.throttle)) * 255));
    dv.setUint8(o++, Math.round(Math.min(1, Math.max(0, f.brake)) * 255));
    dv.setInt8(o++, Math.round(Math.min(1, Math.max(-1, f.steer)) * 127));
    dv.setUint8(o++, (f.handbrake ? IN_HANDBRAKE : 0) | (f.nitro ? IN_NITRO : 0) | (f.horn ? IN_HORN : 0) | (f.lights ? IN_LIGHTS : 0) | gearBits(f));
  }
  return buf;
}

/** Quantise an input exactly as the wire does, so prediction uses identical values. */
export function quantizeInput(f: InputFrame): InputFrame {
  return {
    throttle: Math.round(Math.min(1, Math.max(0, f.throttle)) * 255) / 255,
    brake: Math.round(Math.min(1, Math.max(0, f.brake)) * 255) / 255,
    steer: Math.round(Math.min(1, Math.max(-1, f.steer)) * 127) / 127,
    handbrake: f.handbrake, nitro: f.nitro, horn: f.horn, lights: f.lights, ...gearOf(gearBits(f)),
  };
}

export class DecodeError extends Error {}

export function decodeInputs(data: ArrayBuffer | Uint8Array, maxFrames: number): { firstSeq: number; frames: InputFrame[] } {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (u8.byteLength < 6) throw new DecodeError('short');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint8(0) !== MSG_INPUT) throw new DecodeError('type');
  const firstSeq = dv.getUint32(1);
  const count = dv.getUint8(5);
  if (count < 1 || count > maxFrames || u8.byteLength !== 6 + count * 4) throw new DecodeError('length');
  const frames: InputFrame[] = [];
  let o = 6;
  for (let i = 0; i < count; i++) {
    const throttle = dv.getUint8(o++) / 255;
    const brake = dv.getUint8(o++) / 255;
    const steer = Math.max(-127, dv.getInt8(o++)) / 127;
    const fl = dv.getUint8(o++);
    frames.push({ throttle, brake, steer, handbrake: !!(fl & IN_HANDBRAKE), nitro: !!(fl & IN_NITRO), horn: !!(fl & IN_HORN), lights: !!(fl & IN_LIGHTS), ...gearOf(fl) });
  }
  return { firstSeq, frames };
}

// ---------------------------------------------------------------- snapshots

export const CAR_BRAKE = 1;
export const CAR_LIGHTS = 2;
export const CAR_HORN = 4;
export const CAR_NITRO = 8;
export const CAR_HANDBRAKE = 16;
export const CAR_GHOST = 32;
export const CAR_FROZEN = 64;
export const CAR_REVERSE = 128;

export interface CarSnap {
  slot: number;
  flags: number;
  p: [number, number, number];
  q: [number, number, number, number];
  v: [number, number, number];
  w: [number, number, number];
  steer: number; // -1..1 of max
  throttle: number;
  rpm: number;
  gear: number;
  nitro: number;
  damage: number;
  boost: number;
}

export interface Snapshot {
  tick: number;
  ack: number; // last input seq processed for the receiving player
  cars: CarSnap[];
  own: VehicleState | null; // full state of the receiver's own car
}

const CAR_BYTES = 1 + 1 + 12 + 8 + 6 + 6 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 1;

const q16 = (x: number) => Math.round(Math.max(-1, Math.min(1, x)) * 32767);
const i16 = (x: number, s: number) => Math.round(Math.max(-32767, Math.min(32767, x * s)));

/** [u8 type][u32 tick][u32 ack][u8 count][u8 hasOwn] cars... [own state f32 * STATE_FLOATS] */
export function encodeSnapshot(tick: number, ack: number, cars: CarSnap[], own: VehicleState | null): ArrayBuffer {
  const size = 11 + cars.length * CAR_BYTES + (own ? STATE_FLOATS * 4 : 0);
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  dv.setUint8(0, MSG_SNAPSHOT);
  dv.setUint32(1, tick >>> 0);
  dv.setUint32(5, ack >>> 0);
  dv.setUint8(9, cars.length);
  dv.setUint8(10, own ? 1 : 0);
  let o = 11;
  for (const c of cars) {
    dv.setUint8(o++, c.slot);
    dv.setUint8(o++, c.flags);
    dv.setFloat32(o, c.p[0]); dv.setFloat32(o + 4, c.p[1]); dv.setFloat32(o + 8, c.p[2]); o += 12;
    dv.setInt16(o, q16(c.q[0])); dv.setInt16(o + 2, q16(c.q[1])); dv.setInt16(o + 4, q16(c.q[2])); dv.setInt16(o + 6, q16(c.q[3])); o += 8;
    dv.setInt16(o, i16(c.v[0], 50)); dv.setInt16(o + 2, i16(c.v[1], 50)); dv.setInt16(o + 4, i16(c.v[2], 50)); o += 6;
    dv.setInt16(o, i16(c.w[0], 1000)); dv.setInt16(o + 2, i16(c.w[1], 1000)); dv.setInt16(o + 4, i16(c.w[2], 1000)); o += 6;
    dv.setInt8(o++, Math.round(Math.max(-1, Math.min(1, c.steer)) * 127));
    dv.setUint8(o++, Math.round(Math.max(0, Math.min(1, c.throttle)) * 255));
    dv.setUint8(o++, Math.min(255, Math.round(c.rpm / 40)));
    dv.setInt8(o++, c.gear);
    dv.setUint8(o++, Math.round(Math.max(0, Math.min(1, c.nitro)) * 255));
    dv.setUint8(o++, Math.round(Math.max(0, Math.min(1, c.damage)) * 255));
    dv.setUint8(o++, Math.round(Math.max(0, Math.min(1, c.boost)) * 255));
    o++; // reserved
  }
  if (own) {
    const f = new Array<number>(STATE_FLOATS);
    writeState(own, f);
    for (let i = 0; i < STATE_FLOATS; i++) { dv.setFloat32(o, f[i]); o += 4; }
  }
  return buf;
}

export function decodeSnapshot(data: ArrayBuffer): Snapshot {
  const dv = new DataView(data);
  if (dv.getUint8(0) !== MSG_SNAPSHOT) throw new DecodeError('type');
  const tick = dv.getUint32(1);
  const ack = dv.getUint32(5);
  const n = dv.getUint8(9);
  const hasOwn = dv.getUint8(10) === 1;
  const cars: CarSnap[] = [];
  let o = 11;
  for (let i = 0; i < n; i++) {
    const slot = dv.getUint8(o++);
    const flags = dv.getUint8(o++);
    const p: [number, number, number] = [dv.getFloat32(o), dv.getFloat32(o + 4), dv.getFloat32(o + 8)]; o += 12;
    const q: [number, number, number, number] = [dv.getInt16(o) / 32767, dv.getInt16(o + 2) / 32767, dv.getInt16(o + 4) / 32767, dv.getInt16(o + 6) / 32767]; o += 8;
    const ql = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    q[0] /= ql; q[1] /= ql; q[2] /= ql; q[3] /= ql;
    const v: [number, number, number] = [dv.getInt16(o) / 50, dv.getInt16(o + 2) / 50, dv.getInt16(o + 4) / 50]; o += 6;
    const w: [number, number, number] = [dv.getInt16(o) / 1000, dv.getInt16(o + 2) / 1000, dv.getInt16(o + 4) / 1000]; o += 6;
    const steer = dv.getInt8(o++) / 127;
    const throttle = dv.getUint8(o++) / 255;
    const rpm = dv.getUint8(o++) * 40;
    const gear = dv.getInt8(o++);
    const nitro = dv.getUint8(o++) / 255;
    const damage = dv.getUint8(o++) / 255;
    const boost = dv.getUint8(o++) / 255;
    o++;
    cars.push({ slot, flags, p, q, v, w, steer, throttle, rpm, gear, nitro, damage, boost });
  }
  let own: VehicleState | null = null;
  if (hasOwn) {
    const f: number[] = [];
    for (let i = 0; i < STATE_FLOATS; i++) { f.push(dv.getFloat32(o)); o += 4; }
    own = readState(f);
  }
  return { tick, ack, cars, own };
}
