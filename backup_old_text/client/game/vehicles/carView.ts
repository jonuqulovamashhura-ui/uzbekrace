// Runtime presentation of one car: places the model from a physics-like state, animates
// suspension, steering and wheel spin, drives lights and indicators, and swaps to a cheap LOD
// when far away. Pure presentation: it never feeds back into the simulation.

import * as THREE from 'three';
import type { VehicleDef } from '../../../shared/vehicle-catalog/vehicles';
import type { Cosmetics } from '../../../shared/upgrade-catalog/garage';
import type { UpgradeId } from '../../../shared/upgrade-catalog/upgrades';
import { computeSpec, type PhysicsSpec } from '../../../shared/physics/spec';
import { wheelLocal } from '../../../shared/physics/vehicle';
import { getWorld } from '../../../shared/maps/world';
import { buildCarModel, lowDetailCarGeometry, type CarModel } from './carModel';

export interface CarVisualState {
  p: THREE.Vector3;
  q: THREE.Quaternion;
  v: THREE.Vector3;
  steer: number; // -1..1
  rpm: number;
  gear: number;
  throttle: number;
  braking: boolean;
  reversing: boolean;
  lights: boolean;
  nitro: boolean;
  ghost: boolean;
  damage: number;
  comp?: number[]; // suspension compression if known (local car)
}

const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

export class CarView {
  readonly root = new THREE.Group();
  readonly model: CarModel;
  readonly spec: PhysicsSpec;
  private lod: THREE.Mesh;
  private wheelSpin = [0, 0, 0, 0];
  private comp = [0, 0, 0, 0];
  private blinkT = 0;
  private ghostApplied = false;
  private ghostMats = new Map<THREE.Material, THREE.Material>();
  private prevV = new THREE.Vector3();
  private lean = new THREE.Vector2(); // x roll, y pitch
  private hasPrev = false;
  readonly nameTag: THREE.Sprite;
  private headSpots: THREE.SpotLight[] = [];
  /** Each headlight spot's position and aim in the car's frame (the spots themselves stay put in the scene graph). */
  private spotLocal: { pos: THREE.Vector3; aim: THREE.Vector3 }[] = [];
  readonly wheelWorld = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  readonly exhaustWorld: THREE.Vector3[] = [];

  constructor(readonly def: VehicleDef, readonly cosmetics: Cosmetics, readonly upgrades: UpgradeId[], readonly name: string, readonly color: string, number: number, opts: { spotLights?: number; isLocal?: boolean } = {}) {
    this.spec = computeSpec(def, upgrades);
    this.model = buildCarModel(def, cosmetics, upgrades, { number, interior: true });
    this.root.add(this.model.group);
    const lodGeo = lowDetailCarGeometry(def.length, def.width, def.height, def.body, def.wheelRadius, def.wheelbase);
    this.lod = new THREE.Mesh(lodGeo, new THREE.MeshStandardMaterial({ vertexColors: true, color: cosmetics.primary, roughness: 0.3, metalness: 0.4 }));
    this.lod.position.y = -(this.spec.cgHeight + this.spec.wheelRadius);
    this.lod.visible = false;
    this.root.add(this.lod);
    this.nameTag = makeNameTag(name, color);
    this.nameTag.position.set(0, def.height + 0.6, 0);
    this.nameTag.visible = !opts.isLocal;
    this.root.add(this.nameTag);
    // Headlight beams come from the shared set (see headlightPool), placed like the model's lamps.
    this.model.group.updateMatrix();
    for (let i = 0; i < (opts.spotLights ?? 0) && i < this.model.headlightPos.length; i++) {
      const pos = this.model.headlightPos[i].clone().applyMatrix4(this.model.group.matrix);
      const aim = this.model.headlightPos[i].clone().add(new THREE.Vector3(0, -1.1, -20)).applyMatrix4(this.model.group.matrix);
      this.headSpots.push(borrowSpot());
      this.spotLocal.push({ pos, aim });
    }
    for (let i = 0; i < this.model.exhausts.length; i++) this.exhaustWorld.push(new THREE.Vector3());
  }

  /** Apply a state. dt in seconds; camDist for LOD. */
  update(s: CarVisualState, dt: number, camDist: number, night: number) {
    this.root.position.copy(s.p);
    this.root.quaternion.copy(s.q);
    // The headlight spots follow the car without being parented to it (see headlightPool).
    for (let i = 0; i < this.headSpots.length; i++) {
      const spot = this.headSpots[i], l = this.spotLocal[i];
      spot.position.copy(l.pos).applyQuaternion(s.q).add(s.p);
      spot.target.position.copy(l.aim).applyQuaternion(s.q).add(s.p);
    }
    const far = camDist > 160;
    this.model.group.visible = !far;
    this.lod.visible = far;
    this.nameTag.visible = this.nameTag.visible && camDist < 400;
    // The tag has a fixed size in the world (3.2 m wide), so on a car right beside the camera it
    // would cover a third of the screen: it fades out from 16 m to 9 m. Opacity, not visibility,
    // which the game sets each frame from the camera mode.
    const tag = this.nameTag.material as THREE.SpriteMaterial;
    tag.opacity = Math.min(1, Math.max(0, (camDist - TAG_HIDE) / (TAG_FADE - TAG_HIDE)));
    if (s.ghost !== this.ghostApplied) this.setGhost(s.ghost);
    if (far) return;
    const world = getWorld();
    const fwdSpeed = tmpV.set(0, 0, -1).applyQuaternion(s.q).dot(s.v);
    // Suspension: use the simulation's compression when available, otherwise raycast the ground.
    for (let i = 0; i < 4; i++) {
      const wl = wheelLocal(this.spec, i);
      let comp: number;
      if (s.comp) comp = s.comp[i];
      else {
        tmpV.set(wl[0], wl[1], wl[2]).applyQuaternion(s.q).add(s.p);
        const up = UP.clone().applyQuaternion(s.q);
        const gh = world.heightAt(tmpV.x, tmpV.z);
        const dist = (tmpV.y - gh) / Math.max(0.3, up.y);
        comp = Math.max(0, Math.min(this.spec.restLength + 0.05, this.spec.restLength - (dist - this.spec.wheelRadius)));
      }
      this.comp[i] += (comp - this.comp[i]) * Math.min(1, dt * 25);
      const w = this.model.wheels[i];
      w.root.position.y = wl[1] - this.spec.restLength + this.comp[i];
      if (w.front) w.steer.rotation.y = -s.steer * this.spec.maxSteer;
      this.wheelSpin[i] -= (fwdSpeed / this.spec.wheelRadius) * dt;
      w.spin.rotation.x = this.wheelSpin[i];
      w.root.getWorldPosition(this.wheelWorld[i]);
    }
    for (let i = 0; i < this.model.exhausts.length; i++) this.exhaustWorld[i].copy(this.model.exhausts[i]).applyQuaternion(s.q).add(s.p);
    if (this.model.steeringWheel) this.model.steeringWheel.rotation.z = -s.steer * 2.2;
    // Lights.
    const m = this.model.mats;
    const head = s.lights || night > 0.5;
    m.head.emissiveIntensity = head ? 3.2 : 0.25;
    m.tail.emissiveIntensity = s.braking ? 4.5 : head ? 1.4 : 0.35;
    m.reverse.emissiveIntensity = s.reversing ? 2.5 : 0;
    for (const spot of this.headSpots) spot.intensity = head ? 210 : 0;
    // Indicators: hazards when wrecked or stopped sideways; signal on sharp low-speed turns.
    this.blinkT += dt;
    const blinkOn = Math.floor(this.blinkT * 2.6) % 2 === 0;
    const signal = (Math.abs(s.steer) > 0.6 && Math.abs(fwdSpeed) < 9) || s.damage > 0.85;
    m.indicator.emissiveIntensity = signal && blinkOn ? 3 : 0;
    if (this.model.underglow) (this.model.underglow.material as THREE.MeshBasicMaterial).opacity = 0.55 + night * 0.4;
    // Damage: paint dulls and the body sags a touch.
    m.paint.roughness = Math.min(0.92, (m.paint.userData.baseRoughness ?? 0.5) + s.damage * 0.3);
    m.paint.clearcoatRoughness = this.cosmetics.finish === 'matte' ? 0 : 0.035 + s.damage * 0.4;
    // Body lean on the springs: roll into corners, squat under power, dive under braking. The wheels
    // stay planted; only the sprung body moves.
    if (dt > 0) {
      tmpQ.copy(s.q).invert();
      const acc = tmpV.copy(s.v).sub(this.prevV).divideScalar(Math.max(dt, 1 / 240)).applyQuaternion(tmpQ);
      if (!this.hasPrev || acc.lengthSq() > 60 * 60) acc.set(0, 0, 0); // teleports and resets
      this.hasPrev = true;
      this.prevV.copy(s.v);
      // A fast car's body takes a moment to take its set in a corner: the springs feel loaded.
      const k = Math.min(1, (dt * 7) / (1 + s.v.length() / 30));
      this.lean.x += (THREE.MathUtils.clamp(acc.x * 0.0038, -0.055, 0.055) - this.lean.x) * k;
      this.lean.y += (THREE.MathUtils.clamp(-acc.z * 0.003, -0.035, 0.04) - this.lean.y) * k;
    }
    this.model.body.rotation.z = this.lean.x + (s.damage > 0.6 ? (s.damage - 0.6) * 0.05 : 0);
    this.model.body.rotation.x = this.lean.y;
  }

  /** Ghosted cars (no-collision grace) go translucent. Uses private material copies: most trim materials are shared between cars. */
  private setGhost(on: boolean) {
    this.ghostApplied = on;
    this.model.shadow.visible = !on;
    this.model.group.traverse((o) => {
      const mesh = o as THREE.Mesh & { userData: { solid?: THREE.Material | THREE.Material[]; cast?: boolean } };
      if (!mesh.isMesh || mesh === this.model.shadow) return;
      if (on) {
        if (mesh.userData.solid) return;
        mesh.userData.solid = mesh.material;
        mesh.userData.cast = mesh.castShadow;
        const ghost = (m: THREE.Material) => {
          let g = this.ghostMats.get(m);
          if (!g) { g = m.clone(); g.transparent = true; g.opacity = Math.min(0.35, m.opacity); g.depthWrite = false; this.ghostMats.set(m, g); }
          return g;
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(ghost) : ghost(mesh.material);
        mesh.castShadow = false;
      } else if (mesh.userData.solid) {
        mesh.material = mesh.userData.solid;
        mesh.castShadow = !!mesh.userData.cast;
        mesh.userData.solid = undefined;
      }
    });
  }

  dispose() {
    for (const spot of this.headSpots) returnSpot(spot);
    this.headSpots = [];
    this.spotLocal = [];
    this.model.dispose();
    for (const g of this.ghostMats.values()) g.dispose();
    (this.lod.material as THREE.Material).dispose();
    (this.nameTag.material as THREE.SpriteMaterial).map?.dispose();
    (this.nameTag.material as THREE.Material).dispose();
  }
}

// ------------------------------------------------------------------ headlight pool
// three.js's node renderer builds every lit material's shader for the exact set of lights in the
// scene (each light's id is part of the shader's key). A headlight spot made with the car and
// removed with it therefore rebuilt every lit shader in the city whenever your car was made: at
// the start of each race, and when the car changed or its detailed body arrived (a freeze of about
// half a second, 50+ pipelines). The spots are made once instead, kept in the scene while no car
// uses them (dark), and lent to your car while it exists. They are never moved in the scene graph,
// only placed: the key hashes the lights in scene order, so re-parenting one to the car rebuilt
// the shader nodes of everything lit (~0.3 s at the start of each race).
const spare: THREE.SpotLight[] = [];
let home: THREE.Object3D | null = null;

function makeSpot() {
  const s = new THREE.SpotLight(0xfff1dc, 0, 110, 0.5, 0.8, 1.0);
  return s;
}

/** Makes `count` headlight spots and parks them in `scene` (call once, before the first car). */
export function headlightPool(scene: THREE.Object3D, count: number) {
  home = scene;
  while (spare.length < count) { const s = makeSpot(); spare.push(s); scene.add(s, s.target); }
}

function borrowSpot() {
  const s = spare.pop();
  if (s) return s;
  // More spots than the pool was made for: a new light (and a rebuild of the lit shaders).
  const extra = makeSpot();
  home?.add(extra, extra.target);
  return extra;
}

function returnSpot(s: THREE.SpotLight) {
  s.intensity = 0;
  if (!home || s.parent !== home) { s.removeFromParent(); s.target.removeFromParent(); return; }
  spare.push(s);
}

/** Camera distances (m) below which another car's name tag is hidden, and above which it is fully shown. */
const TAG_HIDE = 9, TAG_FADE = 16;

export function makeNameTag(name: string, color: string) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.font = '600 54px Inter, system-ui, sans-serif';
  const w = Math.min(500, ctx.measureText(name).width + 70);
  ctx.fillStyle = 'rgba(8,10,14,0.72)';
  const x0 = 256 - w / 2;
  ctx.beginPath();
  ctx.roundRect(x0, 22, w, 80, 40);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x0 + 38, 62, 14, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, x0 + 62, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: true, depthWrite: false, transparent: true, sizeAttenuation: true, fog: false }));
  sp.scale.set(3.2, 0.8, 1);
  sp.renderOrder = 10;
  return sp;
}

export const PLAYER_COLORS = ['#ff4d4d', '#4da3ff', '#ffd24d', '#4dff88', '#c44dff', '#ff8a3d', '#3dfff0', '#ff4dc4', '#a3ff3d', '#ffffff', '#ff9e9e', '#9ec7ff', '#ffe89e', '#9effc0', '#e19eff', '#ffc29e', '#9efff7', '#ff9ee0', '#cfff9e', '#b0b0b0'];
