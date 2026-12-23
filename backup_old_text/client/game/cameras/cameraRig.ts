// Camera modes: chase (default), close chase, hood, cockpit, cinematic. Chase cameras lag
// smoothly behind the car's heading, pull in when a building or hill is in the way, stay under
// tunnel ceilings, widen FOV with speed and shake slightly at high speed or on impacts.

import * as THREE from 'three';
import type { CameraMode } from '../../state/settings';
import { getWorld, TUNNEL_HEIGHT, type Collider } from '../../../shared/maps/world';
import { CELL, HALF, N } from '../../../shared/maps/terrain';

export const CAMERA_ORDER: CameraMode[] = ['chase', 'close', 'hood', 'cockpit', 'cinematic'];
export const CAMERA_LABEL: Record<CameraMode, string> = { chase: 'Chase', close: 'Close chase', hood: 'Hood', cockpit: 'Cockpit', cinematic: 'Cinematic' };

export interface CamTarget {
  p: THREE.Vector3;
  q: THREE.Quaternion;
  v: THREE.Vector3;
  driverEye: THREE.Vector3;
  hoodEye: THREE.Vector3;
  length: number;
  height: number;
  nitro: boolean;
}

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const fwd = new THREE.Vector3();
const scratch: Collider[] = [];

function tunnelCeiling(x: number, z: number): number | null {
  const w = getWorld();
  const ix = Math.round((x + HALF) / CELL), iz = Math.round((z + HALF) / CELL);
  if (ix < 0 || iz < 0 || ix >= N || iz >= N) return null;
  const y = w.tunnelY[ix + iz * N];
  return Number.isNaN(y) ? null : y + TUNNEL_HEIGHT - 1.2;
}

function blocked(x: number, y: number, z: number): boolean {
  const w = getWorld();
  if (y < w.heightAt(x, z) + 0.6 && tunnelCeiling(x, z) === null) {
    // Visual terrain may sit above the road surface at cut edges.
    return true;
  }
  const ix = Math.round((x + HALF) / CELL), iz = Math.round((z + HALF) / CELL);
  if (ix >= 0 && iz >= 0 && ix < N && iz < N && y < w.visual[ix + iz * N] + 0.4 && tunnelCeiling(x, z) === null) return true;
  for (const c of w.colliders.query(x, z, 0.6, scratch)) {
    if (y < c.y0 || y > c.y1 + 0.3) continue;
    if (c.y1 - c.y0 < 2.2) continue; // ignore low props (bollards, rails)
    if (c.type === 1) { if ((x - c.x) ** 2 + (z - c.z) ** 2 < (c.r + 0.4) ** 2) return true; continue; }
    const dx = x - c.x, dz = z - c.z;
    const lx = dx * c.c + dz * c.s, lz = -dx * c.s + dz * c.c;
    if (Math.abs(lx) < c.hx + 0.4 && Math.abs(lz) < c.hz + 0.4) return true;
  }
  return false;
}

export class CameraRig {
  mode: CameraMode = 'chase';
  private yaw = 0;
  private pitchLag = 0;
  private dist = 7;
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private init = false;
  private shake = 0;
  private cine = { pos: new THREE.Vector3(), until: 0, fov: 40 };
  speedFactor = 0;
  /** Player preferences (settings → camera). */
  feel = { distance: 1, follow: 1, shake: 1, fov: 1 };
  private side = 0;

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  setMode(m: CameraMode) { this.mode = m; this.init = false; this.cine.until = 0; }
  cycle() { this.setMode(CAMERA_ORDER[(CAMERA_ORDER.indexOf(this.mode) + 1) % CAMERA_ORDER.length]); return this.mode; }
  bump(strength: number) { this.shake = Math.min(1, this.shake + strength); }
  snap() { this.init = false; }

  update(t: CamTarget, dt: number, lookBack: boolean, time: number) {
    const cam = this.camera;
    fwd.set(0, 0, -1).applyQuaternion(t.q);
    const carYaw = Math.atan2(-fwd.x, -fwd.z);
    const speed = t.v.length();
    const fwdSpeed = fwd.dot(t.v);
    this.speedFactor = Math.min(1, speed / 70);
    // Follow the velocity direction a little when drifting, otherwise the car heading.
    let headYaw = carYaw;
    if (speed > 6 && fwdSpeed > 0) {
      const velYaw = Math.atan2(-t.v.x, -t.v.z);
      headYaw = carYaw + wrap(velYaw - carYaw) * 0.35;
    }
    if (fwdSpeed < -3) headYaw = carYaw; // reversing: keep looking forward
    if (!this.init) { this.yaw = headYaw; this.pos.copy(t.p); this.look.copy(t.p); this.dist = 7; }
    // At speed the camera swings round behind the car more lazily, which carries the car's weight.
    const swing = (this.mode === 'close' ? 6 : 4.2) * (1 - 0.35 * this.speedFactor);
    this.yaw += wrap(headYaw - this.yaw) * Math.min(1, dt * swing * this.feel.follow);
    const yaw = lookBack ? this.yaw + Math.PI : this.yaw;
    let fovTarget = 62;
    if (this.mode === 'chase' || this.mode === 'close') {
      const close = this.mode === 'close';
      const baseDist = ((close ? 4.2 : 6.2) + t.length * 0.45 + this.speedFactor * (close ? 0.8 : 1.6)) * this.feel.distance;
      const height = ((close ? 1.45 : 2.1) + t.height * 0.35) * (0.55 + 0.45 * this.feel.distance);
      const pivot = tmp.copy(t.p).add(tmp2.set(0, t.height * 0.55 + 0.4, 0));
      // Pull in if something is between the car and the camera.
      let d = baseDist;
      const steps = 14;
      for (let i = 1; i <= steps; i++) {
        const f = (i / steps) * baseDist;
        const x = pivot.x + Math.sin(yaw) * f, z = pivot.z + Math.cos(yaw) * f;
        const y = pivot.y + (height - t.height * 0.55 - 0.4) * (f / baseDist);
        if (blocked(x, y, z)) { d = Math.max(1.6, f - 0.8); break; }
      }
      this.dist += (d - this.dist) * Math.min(1, dt * (d < this.dist ? 14 : 2.5));
      const want = new THREE.Vector3(t.p.x + Math.sin(yaw) * this.dist, 0, t.p.z + Math.cos(yaw) * this.dist);
      want.y = t.p.y + height * (0.6 + 0.4 * (this.dist / baseDist));
      const ground = Math.max(getWorld().heightAt(want.x, want.z), visualAt(want.x, want.z)) + 0.8;
      const ceil = tunnelCeiling(want.x, want.z) ?? tunnelCeiling(t.p.x, t.p.z);
      if (ceil === null && want.y < ground) want.y = ground;
      if (ceil !== null) want.y = Math.min(want.y, ceil);
      if (!this.init) this.pos.copy(want);
      // Vertical lag gives a sense of suspension and jumps.
      this.pos.x = want.x;
      this.pos.z = want.z;
      this.pos.y += (want.y - this.pos.y) * Math.min(1, dt * 8);
      this.pitchLag += ((t.v.y * 0.04) - this.pitchLag) * Math.min(1, dt * 3);
      // Lead the look target into the corner so the apex stays in frame.
      this.side += (THREE.MathUtils.clamp(wrap(carYaw - this.yaw) * 2.2, -1.4, 1.4) * (lookBack ? 0 : 1) - this.side) * Math.min(1, dt * 3);
      this.look.set(t.p.x - Math.sin(yaw) * 4 - Math.cos(yaw) * this.side, t.p.y + t.height * 0.45 + 0.6 - this.pitchLag, t.p.z - Math.cos(yaw) * 4 + Math.sin(yaw) * this.side);
      cam.position.copy(this.pos);
      cam.up.set(0, 1, 0);
      cam.lookAt(this.look);
      fovTarget = 62 + (this.speedFactor * 16 + (t.nitro ? 6 : 0)) * this.feel.fov;
    } else if (this.mode === 'hood' || this.mode === 'cockpit') {
      const eye = (this.mode === 'hood' ? t.hoodEye : t.driverEye).clone().applyQuaternion(t.q).add(t.p);
      cam.position.copy(eye);
      const look = new THREE.Vector3(0, this.mode === 'hood' ? -0.6 : -0.9, lookBack ? 20 : -20).applyQuaternion(t.q).add(eye);
      cam.up.set(0, 1, 0).applyQuaternion(t.q).lerp(new THREE.Vector3(0, 1, 0), 0.6).normalize();
      cam.lookAt(look);
      fovTarget = (this.mode === 'cockpit' ? 70 : 66) + (this.speedFactor * 12 + (t.nitro ? 5 : 0)) * this.feel.fov;
    } else {
      // Cinematic: roadside shots ahead of the car, changing every few seconds.
      const c = this.cine;
      const dist = c.pos.distanceTo(t.p);
      if (time > c.until || dist > 70 || !this.init) {
        const ahead = Math.min(45, 10 + speed * 1.3);
        const side = (Math.random() < 0.5 ? -1 : 1) * (6 + Math.random() * 6);
        const right = new THREE.Vector3(-fwd.z, 0, fwd.x).normalize();
        c.pos.copy(t.p).addScaledVector(fwd, ahead).addScaledVector(right, side);
        c.pos.y = Math.max(getWorld().heightAt(c.pos.x, c.pos.z), visualAt(c.pos.x, c.pos.z)) + 0.8 + Math.random() * 3;
        const ceil = tunnelCeiling(c.pos.x, c.pos.z);
        if (ceil !== null) c.pos.y = Math.min(c.pos.y, ceil);
        if (blocked(c.pos.x, c.pos.y, c.pos.z)) c.pos.copy(t.p).addScaledVector(fwd, -10).setY(t.p.y + 3);
        c.until = time + 4 + Math.random() * 2;
        c.fov = 30 + Math.random() * 20;
      }
      cam.position.copy(c.pos);
      cam.up.set(0, 1, 0);
      cam.lookAt(tmp.copy(t.p).setY(t.p.y + 0.5));
      fovTarget = THREE.MathUtils.clamp(c.fov * (30 / Math.max(12, dist)) * 1.6, 18, 60);
    }
    // Shake: a low road rumble at speed (smooth, a few hertz, like a heavy car on its springs) plus
    // decaying impact shake.
    this.shake = Math.max(0, this.shake - dt * 2.2);
    if (this.mode !== 'cinematic') {
      const rumble = this.speedFactor * this.speedFactor * 0.016 * this.feel.shake;
      cam.position.y += rumble * (Math.sin(time * 17.3) * 0.6 + Math.sin(time * 9.1 + 1.3) * 0.4);
      cam.position.x += rumble * 0.5 * Math.sin(time * 6.7 + 0.4);
      const hit = this.shake * 0.12 * this.feel.shake;
      if (hit > 0.001) {
        cam.position.x += (Math.random() - 0.5) * hit;
        cam.position.y += (Math.random() - 0.5) * hit;
      }
    }
    cam.fov += (fovTarget - cam.fov) * Math.min(1, dt * 3);
    cam.updateProjectionMatrix();
    this.init = true;
  }

  /** Free orbit used on the results screen and while spectating nothing. */
  orbit(center: THREE.Vector3, time: number, radius = 18, height = 6) {
    this.camera.position.set(center.x + Math.sin(time * 0.15) * radius, center.y + height, center.z + Math.cos(time * 0.15) * radius);
    this.camera.lookAt(center);
    this.camera.fov = 55;
    this.camera.updateProjectionMatrix();
    this.init = false;
  }
}

function visualAt(x: number, z: number) {
  const w = getWorld();
  const ix = Math.round((x + HALF) / CELL), iz = Math.round((z + HALF) / CELL);
  if (ix < 0 || iz < 0 || ix >= N || iz >= N) return 0;
  return w.visual[ix + iz * N];
}

function wrap(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
