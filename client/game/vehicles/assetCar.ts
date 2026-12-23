// A car built around a production body (see vehicleAssets.ts) instead of the procedural shell.
// The body carries its own detail (panels, lamps, grille, glass); this file adds what makes it a
// UzbekRace car: the player's paint and finish, working lamps, the game's steerable wheels and
// brakes at the body's own arches, an interior seen through the glass, plates, decals and every
// visual customisation. It returns the same CarModel as the procedural builder, so the rest of
// the game (CarView, the garage, cameras) does not need to know which kind it got.

import * as THREE from 'three';
import { materialColor, vec4, vec3, mix, smoothstep, dot } from 'three/tsl';
import { bodyMaterial, bodyUniforms, glassMaterial, type BodyUniforms } from './paint';
import { toNodeStandard, SHADOW_LAYER } from '../rendering/materials';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import type { VehicleDef } from '../../../shared/vehicle-catalog/vehicles';
import type { Cosmetics } from '../../../shared/upgrade-catalog/garage';
import type { UpgradeId } from '../../../shared/upgrade-catalog/upgrades';
import { UNDERGLOW_COLORS } from '../../../shared/upgrade-catalog/upgrades';
import { computeSpec } from '../../../shared/physics/spec';
import { plateTexture, decalTexture } from '../rendering/textures';
import { contactShadowTexture } from './carTextures';
import { box, rbox, shared, TINT, wheelGeometry, isWheelGeo, fittedRim, fittedWall, offroadTyre, mirroredTyre, rimPaint, type CarMaterials, type CarModel, type WheelRig } from './carModel';
import { vehicleAsset, type VehicleAsset, type SourceWheel, type WheelFit } from './vehicleAssets';

const NO_MASK = new THREE.DataTexture(new Uint8Array(4), 1, 1);
NO_MASK.needsUpdate = true;

/** Geometry that belongs to a loaded body (shared by every car of that model, never disposed per car). */
function assetGeometry(asset: VehicleAsset) {
  const set = new Set<THREE.BufferGeometry>();
  for (const l of asset.lods) { set.add(l.body); if (l.glass) set.add(l.glass); }
  const w = asset.scene?.wheels;
  const wheelParts = w ? [w.front, w.rear].flatMap((x) => [x.tyre, x.face, x.hub, x.barrel, x.rest, x.far, x.bareFar, x.rimFar, x.fixed].filter((g): g is THREE.Group => !!g)) : [];
  for (const lvl of [...(asset.scene?.lods ?? []), ...(asset.scene?.steering ? [asset.scene.steering] : []), ...wheelParts]) for (const m of lvl.children as THREE.Mesh[]) set.add(m.geometry);
  return set;
}

/**
 * Bought rims are other cars' own rims: each option is lent by a car whose stock rim has that
 * pattern, and by a second when the buyer is that car (its option would be its own rim). No two
 * options share a car, so every option looks different on every car.
 */
const RIM_DONORS: Record<string, [string, string]> = {
  'five-spoke': ['brava-stallion', 'vanta-pulse'],
  'deep-dish': ['ironclad-brute', 'taiga-ranger'],
  mesh: ['orion-sabre', 'rosso-classico'],
  turbine: ['meridian-72', 'strada-veloce'],
  split: ['hakuto-ryu', 'vanta-pulse'],
};
function rimDonor(style: string, self: string): { asset: VehicleAsset; wheel: SourceWheel; fit: WheelFit; side: number } | null {
  for (const id of RIM_DONORS[style] ?? []) {
    if (id === self) continue;
    const a = vehicleAsset(id), wheel = a?.scene?.wheels?.front, fit = a?.meta.sourceWheels?.front;
    if (a && wheel?.face && fit) return { asset: a, wheel, fit, side: a.meta.sourceWheels!.side };
  }
  return null;
}

export function buildAssetCarModel(asset: VehicleAsset, v: VehicleDef, c: Cosmetics, upgrades: readonly UpgradeId[] = [], opts: { interior?: boolean; plateText?: string; number?: number } = {}): CarModel {
  const S = shared();
  const M = asset.meta;
  const spec = computeSpec(v, upgrades);
  const wide = c.bodyKit === 'widebody';
  const L = M.dims.length, H = M.dims.height, W = M.dims.width;
  const tint = TINT[c.tint] ?? TINT.none;
  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T) => { owned.push(x); return x; };

  const decalMode = ({ none: 0, stripes: 1, 'side-stripe': 2, number: 0, livery: 3 } as Record<string, number>)[c.decal] ?? 0;
  const uniforms: BodyUniforms = bodyUniforms(asset.mask ?? NO_MASK, decalMode, c.secondary, new THREE.Vector4(W / 2 * 0.92, H, M.dims.front, M.dims.rear),
    M.lampBox ? new THREE.Vector4(M.lampBox[0], M.lampBox[1], M.lampBox[2], M.lampBox[3]) : new THREE.Vector4(), new THREE.Vector2(M.lampBox?.[4] ?? 0, M.lampBox?.[5] ?? 0));
  const sceneBody = asset.scene;
  const paint = own(bodyMaterial(asset.base ?? null, c.finish, c.primary, uniforms, sceneBody ? 'solid' : 'texture'));
  const paintLow = own(bodyMaterial(null, c.finish, c.primary, uniforms, 'vertex'));
  const glass = own(glassMaterial(tint.color, tint.opacity));
  // Lamp "materials" are switches: CarView and the garage set their emissiveIntensity, the body shader reads them.
  const lamp = (color: number, lens: number) => own(new THREE.MeshStandardMaterial({ color: sceneBody ? lens : color, emissive: color, emissiveIntensity: 0, roughness: 0.15, metalness: 0.2 }));
  const mats: CarMaterials = {
    paint, glass,
    accent: own(new THREE.MeshPhysicalMaterial({ color: c.secondary, clearcoat: 0.9, clearcoatRoughness: 0.08, roughness: 0.45, metalness: 0.2 })),
    trim: S.trim, chrome: S.chrome, tire: S.tire, interior: S.interior,
    rim: own(rimPaint(c) ? new THREE.MeshStandardMaterial({ color: rimPaint(c)!, roughness: 0.3, metalness: 0.55 }) : new THREE.MeshStandardMaterial({ color: c.rims === 'deep-dish' ? 0xc9cacd : c.rims === 'mesh' ? 0xa9abb0 : c.rims === 'turbine' ? 0x2a2b2f : c.rims === 'split' ? 0x3b3d42 : c.rims === 'five-spoke' ? 0xb4b6ba : 0x8d9096, roughness: c.rims === 'turbine' ? 0.4 : 0.22, metalness: 0.95 })),
    head: lamp(0xfff2dc, 0x9aa0a8), tail: lamp(0xff2015, 0x3a0605), indicator: lamp(0xff9a10, 0x4a2400), reverse: lamp(0xffffff, 0x777777),
    caliper: own(new THREE.MeshStandardMaterial({ color: upgrades.includes('brakes') ? 0xd8a61c : c.finish === 'chrome' ? 0xe0c040 : 0xb81d1d, roughness: 0.42, metalness: 0.25 })),
    glow: own(new THREE.MeshBasicMaterial({ color: UNDERGLOW_COLORS[c.underglow] ?? '#ffffff', transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, map: contactShadowTexture(), fog: false })),
  };
  const syncLamps = () => uniforms.uLamps.value.set(mats.head.emissiveIntensity, mats.tail.emissiveIntensity, mats.indicator.emissiveIntensity, mats.reverse.emissiveIntensity);

  const group = new THREE.Group();
  group.name = `car:${v.id}`;
  const body = new THREE.Group();
  const rideOffset = ({ stock: 0, low: -0.03, slammed: -0.06, lifted: 0.08 } as Record<string, number>)[c.rideHeight] ?? 0;
  const groundY = -(spec.cgHeight + spec.wheelRadius);
  const midZ = (spec.rearAxle - spec.frontAxle) / 2;
  body.position.set(0, groundY + rideOffset + (upgrades.includes('suspension') ? -0.015 : 0), midZ);
  // Body space has the tyres' contact patch at y = 0. Visual wheels use the body's own wheel
  // radius (the physics keeps the catalogue radius), so the hubs sit higher by the difference.
  const wheelR = M.wheel.radius, hubLift = wheelR - spec.wheelRadius;
  if (wide) body.scale.set(1.045, 1, 1);
  group.add(body);

  // ---- body levels of detail
  const lod = new THREE.LOD();
  const levelDist = [0, 28, 75];
  const plateTex = own(plateTexture(opts.plateText ?? c.plate));
  if (sceneBody) {
    // A hand-built body keeps its own lamp materials (lens colour, chrome reflector, LED face):
    // each car gets a copy whose glow follows the lamp switch, so the lamp looks like itself by
    // day and lights up at night or under braking.
    const switches: Record<string, THREE.MeshStandardMaterial> = { head: mats.head, tail: mats.tail, indicator: mats.indicator };
    const plateMat = own(new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.4, metalness: 0.05 }));
    const lampCopies = new Map<THREE.Material, THREE.MeshStandardMaterial>();
    const role = (m: THREE.Material): THREE.Material => {
      if (m.name === 'paint') return paint;
      if (m.name === 'glass') return glass;
      if (m.name === 'plate') return plateMat;
      const sw = switches[m.name];
      if (!sw || !(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) return sw ?? m;
      let copy = lampCopies.get(m);
      if (!copy) {
        copy = own((m as THREE.MeshStandardMaterial).clone());
        copy.emissive.copy(sw.emissive);
        copy.emissiveMap = null;
        copy.emissiveIntensity = 0;
        lampCopies.set(m, copy);
      }
      return copy;
    };
    sceneBody.lods.forEach((tpl, k) => {
      const level = new THREE.Group();
      for (const src of tpl.children as THREE.Mesh[]) {
        const m = new THREE.Mesh(src.geometry, role(src.material as THREE.Material));
        m.name = (src.material as THREE.Material).name;
        const sw = switches[m.name], copy = m.material as THREE.MeshStandardMaterial;
        if (sw && copy !== sw) m.onBeforeRender = () => { copy.emissiveIntensity = sw.emissiveIntensity; };
        m.castShadow = m.material !== glass;
        m.receiveShadow = true;
        level.add(m);
      }
      lod.addLevel(level, [0, 32][k] ?? 32 * k);
    });
  }
  asset.lods.forEach((l, k) => {
    const level = new THREE.Group();
    const place = (m: THREE.Mesh) => { m.matrixAutoUpdate = false; m.matrix.copy(l.matrix); return m; };
    const shell = place(new THREE.Mesh(l.body, l.vertexColors ? paintLow : paint));
    shell.castShadow = true;
    shell.receiveShadow = true;
    shell.onBeforeRender = syncLamps;
    level.add(shell);
    if (l.glass) level.add(place(new THREE.Mesh(l.glass, glass)));
    lod.addLevel(level, levelDist[k] ?? 75 * k);
  });
  body.add(lod);
  const level0 = lod.levels[0].object as THREE.Group;
  const shell0 = (sceneBody ? level0.children.find((m) => m.name === 'paint') ?? level0.children[0] : level0.children[0]) as THREE.Mesh;

  const parts = { trim: [] as THREE.BufferGeometry[], gloss: [] as THREE.BufferGeometry[], accent: [] as THREE.BufferGeometry[], chrome: [] as THREE.BufferGeometry[], carbon: [] as THREE.BufferGeometry[], paintParts: [] as THREE.BufferGeometry[], leather: [] as THREE.BufferGeometry[], interior: [] as THREE.BufferGeometry[] };
  const addAll = (list: THREE.BufferGeometry[], mat: THREE.Material, shadow = true, parent: THREE.Object3D = body) => {
    for (const g of list) { own(g); const m = new THREE.Mesh(g, mat); m.castShadow = shadow; parent.add(m); }
  };

  // ---- plates and door roundels, projected onto the body surface
  shell0.updateMatrixWorld(true);
  const decal = (map: THREE.Texture, p: THREE.Vector3, yaw: number, size: THREE.Vector3, transparent = false) => {
    const g = own(new DecalGeometry(shell0, p, new THREE.Euler(0, yaw, 0), size));
    const m = own(new THREE.MeshStandardMaterial({ map, transparent, roughness: 0.4, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, depthWrite: !transparent }));
    level0.add(new THREE.Mesh(g, m));
  };
  if (!M.plates) {
    decal(plateTex, new THREE.Vector3(0, M.nose[1], M.nose[2]), Math.PI, new THREE.Vector3(0.52, 0.115, 0.5));
    decal(plateTex, new THREE.Vector3(0, M.plateRear[1], M.plateRear[2]), 0, new THREE.Vector3(0.52, 0.115, 0.5));
  }
  if (c.decal === 'number' || c.decal === 'livery') {
    const tex = own(decalTexture(c.decal, opts.number ?? 7, c.secondary));
    const dz = (M.wheel.front.z + M.wheel.rear.z) / 2 - 0.05, dy = M.belt * 0.66;
    decal(tex, new THREE.Vector3(W / 2, dy, dz), Math.PI / 2, new THREE.Vector3(0.42, 0.42, 0.5), true);
    decal(tex, new THREE.Vector3(-W / 2, dy, dz), -Math.PI / 2, new THREE.Vector3(0.42, 0.42, 0.5), true);
  }

  // ---- interior: seats, dash, console and wheel, seen through the glass and from the cockpit camera
  const halfCab = W / 2 * 0.78;
  const roofZ = THREE.MathUtils.clamp(M.roof[2], M.dims.front * 0.3, M.dims.rear * 0.35), roofY = M.roof[1];
  const floorY = Math.max(0.24, M.wheel.radius * 0.8);
  const seatZ = roofZ + 0.18, dashZ = roofZ - 0.82;
  const driverX = M.steering ? M.steering.hub[0] : -halfCab * 0.47;
  const beltY = Math.min(M.belt, roofY - 0.38);
  let steeringWheel: THREE.Object3D | null = null;
  if (sceneBody?.steering && M.steering) {
    // The modelled wheel turns about its column: pivot at the hub, local +Z along the column.
    const pivot = new THREE.Group(), spinner = new THREE.Group(), content = new THREE.Group();
    pivot.position.fromArray(M.steering.hub);
    pivot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3().fromArray(M.steering.axis));
    content.quaternion.copy(pivot.quaternion).invert();
    content.position.copy(pivot.position).negate().applyQuaternion(content.quaternion);
    for (const src of sceneBody.steering.children as THREE.Mesh[]) content.add(new THREE.Mesh(src.geometry, src.material));
    spinner.add(content);
    pivot.add(spinner);
    level0.add(pivot);
    steeringWheel = spinner;
  } else if (opts.interior !== false && !M.interior) {
    parts.interior.push(box(halfCab * 2, 0.04, 2.0, 0, floorY, roofZ - 0.2)); // floor
    parts.interior.push(rbox(halfCab * 1.96, 0.22, 0.42, 0, beltY - 0.12, dashZ, 2)); // dash
    parts.interior.push(rbox(0.32, 0.1, 0.18, driverX, beltY + 0.0, dashZ + 0.08, 2)); // binnacle
    parts.interior.push(rbox(0.22, 0.16, 0.9, 0, floorY + 0.12, seatZ - 0.2, 2)); // console
    for (const sx of [-1, 1]) parts.interior.push(box(0.05, beltY - floorY, 1.3, sx * halfCab * 0.97, (beltY + floorY) / 2, roofZ - 0.05)); // door cards
    const backH = Math.min(0.62, roofY - floorY - 0.42);
    const seat = (x: number, z: number, w: number) => {
      parts.leather.push(rbox(w, 0.12, 0.5, x, floorY + 0.16, z, 3));
      const back = rbox(w, backH, 0.12, 0, backH / 2, 0, 3);
      back.rotateX(0.24);
      back.translate(x, floorY + 0.18, z + 0.25);
      parts.leather.push(back);
      parts.leather.push(rbox(w * 0.5, 0.14, 0.08, x, floorY + 0.2 + backH + 0.05, z + 0.25 + Math.sin(0.24) * backH + 0.02, 3));
    };
    seat(driverX, seatZ, 0.46);
    seat(-driverX, seatZ, 0.46);
    if (M.dims.rear - seatZ > 1.35 && v.body !== 'sports' && v.body !== 'coupe') {
      const rz = seatZ + 0.85;
      parts.leather.push(rbox(halfCab * 1.7, 0.12, 0.46, 0, floorY + 0.18, rz, 3));
      const back = rbox(halfCab * 1.7, backH * 0.9, 0.12, 0, backH * 0.45, 0, 3);
      back.rotateX(0.28);
      back.translate(0, floorY + 0.2, rz + 0.26);
      parts.leather.push(back);
    }
    const sw = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.017, 8, 28), S.gloss);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 14), S.trim);
    hub.rotation.x = Math.PI / 2;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.33, 0.035, 0.015), S.trim);
    for (const m of [ring, hub, bar]) own(m.geometry);
    sw.add(ring, hub, bar);
    sw.position.set(driverX, beltY - 0.02, dashZ + 0.36);
    sw.rotation.x = -0.38;
    level0.add(sw);
    steeringWheel = sw;
  }
  addAll(parts.interior, S.interior, false, level0);
  addAll(parts.leather, S.leather, false, level0);

  // ---- aero and body kit
  const fb = c.frontBumper, rb = c.rearBumper, kit = c.bodyKit !== 'stock';
  const front = M.dims.front, rear = M.dims.rear;
  const lipList = c.bodyKit === 'street' ? parts.accent : upgrades.includes('aero') || fb === 'race' ? parts.carbon : parts.gloss;
  if (fb === 'race' || upgrades.includes('aero') || kit) {
    lipList.push(rbox(W * 0.86, 0.03, 0.32, 0, 0.1, front + 0.2, 2));
    if (fb === 'race') for (const sx of [-1, 1]) lipList.push(box(0.012, 0.09, 0.2, sx * W * 0.41, 0.15, front + 0.16));
  }
  if (fb === 'sport') for (const sx of [-1, 1]) parts.gloss.push(rbox(0.3, 0.05, 0.1, sx * W * 0.33, 0.16, front + 0.12, 2));
  if (rb === 'sport') parts.gloss.push(rbox(W * 0.82, 0.05, 0.08, 0, 0.22, rear - 0.06, 2));
  if (rb === 'diffuser' || upgrades.includes('aero')) {
    const list = upgrades.includes('aero') ? parts.carbon : parts.gloss;
    list.push(box(W * 0.62, 0.025, 0.42, 0, 0.13, rear - 0.24));
    for (let k = -2; k <= 2; k++) list.push(box(0.018, 0.1, 0.4, k * W * 0.12, 0.18, rear - 0.24));
  }
  if (c.skirts === 'sport' || kit) {
    const z0 = M.wheel.front.z + M.wheel.front.arch + 0.02, z1 = M.wheel.rear.z - M.wheel.rear.arch - 0.02;
    for (const sx of [-1, 1]) (c.bodyKit === 'street' ? parts.accent : parts.gloss).push(rbox(0.08, 0.07, z1 - z0, sx * (W / 2 * 0.9), 0.17, (z0 + z1) / 2, 2));
  }

  // ---- spoilers on the rear deck
  const deckY = M.deck[1], deckZ = M.deck[2], deckW = W * 0.78;
  const wing = upgrades.includes('aero') ? parts.carbon : parts.accent;
  switch (c.spoiler) {
    case 'lip': wing.push(rbox(deckW * 0.9, 0.035, 0.11, 0, deckY + 0.01, deckZ + 0.04, 2)); break;
    case 'ducktail': { const g = rbox(deckW * 0.9, 0.05, 0.24, 0, 0, 0, 2); g.rotateX(0.32); g.translate(0, deckY + 0.04, deckZ); parts.paintParts.push(g); break; }
    case 'gt-wing': {
      const g = rbox(W * 0.92, 0.028, 0.27, 0, 0, 0, 2); g.rotateX(0.14); g.translate(0, deckY + 0.34, deckZ); wing.push(g);
      for (const sx of [-1, 1]) { parts.gloss.push(box(0.03, 0.34, 0.12, sx * deckW * 0.3, deckY + 0.17, deckZ - 0.02)); wing.push(box(0.015, 0.15, 0.32, sx * W * 0.46, deckY + 0.36, deckZ)); }
      break;
    }
    case 'swan': {
      const g = rbox(W * 0.96, 0.028, 0.32, 0, 0, 0, 2); g.rotateX(0.16); g.translate(0, deckY + 0.42, deckZ + 0.06); wing.push(g);
      for (const sx of [-1, 1]) {
        const strut = box(0.025, 0.44, 0.07, 0, 0, 0); strut.rotateX(0.25); strut.translate(sx * deckW * 0.27, deckY + 0.21, deckZ - 0.06);
        parts.gloss.push(strut, box(0.025, 0.04, 0.2, sx * deckW * 0.27, deckY + 0.44, deckZ + 0.03));
        wing.push(box(0.015, 0.17, 0.38, sx * W * 0.48, deckY + 0.45, deckZ + 0.06));
      }
      break;
    }
    default: break;
  }

  // ---- exhaust tips under the rear bumper
  const exhausts: THREE.Vector3[] = [];
  const tips = c.exhaustTips;
  const tipR = tips === 'cannon' ? 0.062 : 0.04;
  const tipX = tips === 'quad' ? [-0.4, -0.3, 0.3, 0.4] : tips === 'dual' ? [-0.36, 0.36] : tips === 'cannon' ? [0.34] : v.cylinders >= 8 ? [-0.36, 0.36] : [0.36];
  const tipY = Math.max(0.2, M.wheel.radius * 0.7);
  for (const x of tipX) {
    const t = new THREE.CylinderGeometry(tipR, tipR * 0.9, 0.22, 16, 1, true);
    t.rotateX(Math.PI / 2);
    t.translate(x * W * 0.95, tipY, rear - 0.07);
    parts.chrome.push(t);
    const inner = new THREE.CircleGeometry(tipR * 0.9, 12);
    inner.translate(x * W * 0.95, tipY, rear - 0.12);
    parts.trim.push(inner);
    exhausts.push(new THREE.Vector3(x * W * 0.95, tipY, rear + 0.05));
  }
  // Underbody, so the gap under the sills is dark rather than see-through.
  if (!sceneBody) parts.trim.push(box(W * 0.8, 0.12, (M.wheel.rear.z - M.wheel.front.z) + 0.6, 0, Math.max(0.14, M.wheel.radius * 0.55), (M.wheel.front.z + M.wheel.rear.z) / 2));

  addAll(parts.trim, S.trim, false);
  addAll(parts.gloss, S.gloss);
  addAll(parts.accent, mats.accent);
  addAll(parts.chrome, S.chrome, false);
  addAll(parts.carbon, S.carbon);
  addAll(parts.paintParts, own(new THREE.MeshPhysicalMaterial({ color: c.primary, clearcoat: 1, clearcoatRoughness: 0.04, roughness: 0.42 })));

  // ---- underglow and contact shadow (a soft blob with no edge)
  let underglow: THREE.Mesh | null = null;
  if (c.underglow !== 'none') {
    underglow = new THREE.Mesh(own(new THREE.PlaneGeometry(W * 1.8, L * 1.25)), mats.glow);
    underglow.rotation.x = -Math.PI / 2;
    underglow.position.set(0, 0.035, 0);
    underglow.renderOrder = 2;
    body.add(underglow);
  }
  const shadow = new THREE.Mesh(own(new THREE.PlaneGeometry(W * 1.35, L * 1.14)), S.shadow);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, groundY + 0.03, midZ);
  shadow.renderOrder = 1;
  group.add(shadow);

  // ---- wheels at the body's own arches. A model with its own wheels keeps its tyres, barrel,
  // bolts and brakes; a bought rim replaces only the spoke face, built to that wheel's measured
  // fit, and a tyre look is laid onto the model's own tyre.
  const wheels: WheelRig[] = [];
  const modelWheels = sceneBody?.wheels && M.sourceWheels ? sceneBody.wheels : null;
  const sizeK = c.wheelSize === 'plus2' ? 1.02 : c.wheelSize === 'plus1' ? 1.01 : 1;
  /** Cars whose rims this car wears: their geometry is theirs, never disposed with this car. */
  const lent = new Set<VehicleAsset>();
  // A bought rim wears the model's own rim finish (its alloy or chrome, clear coat included) in
  // the option's colour, so it matches the car's barrel, bolts and lip.
  let rimMatCache: THREE.Material | null = null;
  const boughtRimMat = (face: THREE.Group | null) => {
    if (rimMatCache) return rimMatCache;
    const src = (face?.children[0] as THREE.Mesh | undefined)?.material as THREE.MeshStandardMaterial | undefined;
    if (!src?.isMeshStandardMaterial) return (rimMatCache = mats.rim);
    const m = own(src.clone());
    m.color.copy(mats.rim.color);
    m.roughness = Math.max(m.roughness, mats.rim.roughness * 0.8);
    m.metalness = Math.max(m.metalness, 0.9);
    // The game's spokes have no matching texture coordinates: plain finish, no maps.
    for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'bumpMap', 'alphaMap', 'lightMap'] as const) (m as unknown as Record<string, unknown>)[k] = null;
    const phys = m as THREE.MeshPhysicalMaterial;
    if (phys.isMeshPhysicalMaterial) for (const k of ['clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap', 'specularIntensityMap', 'specularColorMap', 'iridescenceMap', 'anisotropyMap', 'transmissionMap', 'thicknessMap'] as const) (phys as unknown as Record<string, unknown>)[k] = null;
    m.side = THREE.DoubleSide;
    return (rimMatCache = m);
  };
  // Painted bought rims: the lent rim's own materials (their normal and roughness maps kept) with
  // the paint as base colour; the bolts and cap keep their finish. Far away, the merged rim takes the paint whole.
  const paintHex = rimPaint(c);
  const painted = new Map<THREE.Material, THREE.Material>();
  const paintRim = (src: THREE.Material) => {
    const s = src as THREE.MeshStandardMaterial;
    if (!paintHex || !s.isMeshStandardMaterial) return src;
    let m = painted.get(src) as THREE.MeshStandardMaterial | undefined;
    if (!m) {
      m = own(s.clone());
      m.color.set(paintHex);
      m.map = null;
      m.vertexColors = false;
      m.metalness = Math.min(s.metalness, 0.6);
      m.roughness = Math.min(Math.max(s.roughness, 0.22), 0.5);
      painted.set(src, m);
    }
    return m;
  };
  // White lettering: the model's sidewall texture has its lettering moulded a shade lighter than
  // the rubber; that shade is lifted to white.
  const SIDEWALL = /^(Sidewall|Tireside)/;
  const letterCopies = new Map<THREE.Material, THREE.Material>();
  const letteredWall = (src: THREE.Material) => {
    if (!SIDEWALL.test(src.name) || !(src as THREE.MeshStandardMaterial).map) return src;
    let m = letterCopies.get(src);
    if (!m) {
      const c2 = own(toNodeStandard(src as THREE.MeshStandardMaterial));
      // The moulded lettering is a shade lighter than the rubber: lift that shade to white.
      const lit = materialColor.rgb;
      c2.colorNode = vec4(mix(lit, vec3(0.8), smoothstep(0.012, 0.0165, dot(lit, vec3(0.333)))), 1);
      letterCopies.set(src, (m = c2));
    }
    return m;
  };
  const tyreW = wheelR * 0.74 + (wide ? 0.04 : 0);
  const wGeo = wheelGeometry(wheelR * (c.wheelSize === 'plus2' ? 1.02 : c.wheelSize === 'plus1' ? 1.01 : 1), tyreW, c.rims, c.wheelSize, c.tires);
  for (let i = 0; i < 4; i++) {
    const axle = i < 2 ? M.wheel.front : M.wheel.rear;
    const side = i % 2 === 0 ? -1 : 1;
    const root = new THREE.Group(), steer = new THREE.Group(), spin = new THREE.Group();
    root.position.set(side * (axle.x * (wide ? 1.045 : 1) + (wide ? 0.02 : 0)), -spec.cgHeight + hubLift, axle.z + midZ);
    root.add(steer);
    steer.add(spin);
    if (modelWheels && M.sourceWheels) {
      const tpl = i < 2 ? modelWheels.front : modelWheels.rear;
      const fit = i < 2 ? M.sourceWheels.front : M.sourceWheels.rear;
      // The templates are one side's wheels: mirror them for the other side.
      const sx = (side === M.sourceWheels.side ? 1 : -1) * sizeK;
      const bought = c.rims !== 'stock' && !!fit;
      const look = fit && c.tires !== 'stock' ? c.tires : 'stock';
      const copy = (g: THREE.Group | null, into: THREE.Group, geo?: (src: THREE.BufferGeometry) => THREE.BufferGeometry, mat?: (src: THREE.Material) => THREE.Material) => {
        for (const src of (g?.children ?? []) as THREE.Mesh[]) {
          const m = new THREE.Mesh(geo ? geo(src.geometry) : src.geometry, mat ? mat(src.material as THREE.Material) : src.material);
          m.castShadow = true; m.receiveShadow = true;
          into.add(m);
        }
      };
      // Game-built parts are made for an outward +x; the templates face M.sourceWheels.side.
      const outward = (geo: THREE.BufferGeometry, mat: THREE.Material, into: THREE.Group) => {
        const m = new THREE.Mesh(geo, mat);
        m.scale.x = M.sourceWheels!.side;
        m.castShadow = true;
        into.add(m);
      };
      const near = new THREE.Group(), far = new THREE.Group();
      const lettered = look === 'lettered' && (tpl.tyre?.children ?? []).some((m) => { const mat = (m as THREE.Mesh).material as THREE.MeshStandardMaterial; return SIDEWALL.test(mat.name) && !!mat.map; });
      const flip = sx < 0;
      copy(tpl.tyre, near, (g) => { const t = flip ? mirroredTyre(g) : g; return look === 'offroad' && fit ? offroadTyre(t, fit.tyreR) : t; }, lettered ? letteredWall : undefined);
      copy(tpl.rest, near);
      const donor = bought && fit ? rimDonor(c.rims, asset.vehicleId) : null;
      if (donor && fit) {
        // The donor's face, hub and barrel, scaled so its
        // lip meets this rim's radius and placed so its outer face is where this one's was.
        lent.add(donor.asset);
        const k = fit.rimR / donor.fit.rimR, st = M.sourceWheels.side;
        const lend = (g: THREE.Group | null, into: THREE.Group, mat?: (src: THREE.Material) => THREE.Material) => {
          if (!g) return;
          const grp = new THREE.Group();
          copy(g, grp, undefined, mat);
          grp.scale.set(st * donor.side * k, k, k);
          grp.position.x = st * (fit.faceX - donor.fit.faceX * k);
          into.add(grp);
        };
        lend(donor.wheel.face, near, paintRim);
        lend(donor.wheel.hub, near);
        // The lender's barrel too: each model's barrel has its face's inner band cut from it, so
        // only the lender's barrel meets the lent face without gaps.
        lend(donor.wheel.barrel, near, paintRim);
        copy(tpl.bareFar, far);
        lend(donor.wheel.rimFar, far, paintRim);
      } else if (bought && fit) {
        copy(tpl.hub, near);
        copy(tpl.barrel, near);
        const rimGeo = fittedRim(c.rims, fit);
        const rimMat = boughtRimMat(tpl.face);
        outward(rimGeo, rimMat, near);
        copy(tpl.bareFar, far);
        outward(rimGeo, rimMat, far);
      } else {
        copy(tpl.face, near);
        copy(tpl.hub, near);
        copy(tpl.barrel, near);
        copy(tpl.far, far);
      }
      if (fit && (look === 'whitewall' || (look === 'lettered' && !lettered))) {
        const ring = fittedWall(look, fit);
        outward(ring, S.whitewall, near);
        outward(ring, S.whitewall, far);
      }
      const lodW = new THREE.LOD();
      lodW.addLevel(near, 0);
      if (far.children.length) lodW.addLevel(far, 30);
      lodW.scale.set(sx, sizeK, sizeK);
      spin.add(lodW);
      if (tpl.fixed) {
        const fixed = new THREE.Group();
        for (const src of tpl.fixed.children as THREE.Mesh[]) fixed.add(new THREE.Mesh(src.geometry, upgrades.includes('brakes') && /^(Caliper|Brake)/.test((src.material as THREE.Material).name) ? mats.caliper : src.material));
        fixed.scale.set(sx, sizeK, sizeK);
        // Calipers and arms sit behind the rim: not drawn past 30 m, like the far wheel's detail.
        const lodF = new THREE.LOD();
        lodF.addLevel(fixed, 0);
        lodF.addLevel(new THREE.Group(), 30);
        steer.add(lodF);
      }
      group.add(root);
      wheels.push({ root, steer, spin, baseY: -spec.cgHeight + hubLift, front: i < 2 });
      continue;
    }
    const tire = new THREE.Mesh(wGeo.tire, mats.tire);
    tire.castShadow = true;
    const rim = new THREE.Mesh(wGeo.rim, mats.rim);
    rim.castShadow = true;
    spin.add(tire, rim);
    if (wGeo.wall) spin.add(new THREE.Mesh(wGeo.wall, S.whitewall));
    spin.add(new THREE.Mesh(wGeo.disc, S.disc));
    const cal = new THREE.Mesh(wGeo.caliper, mats.caliper);
    steer.add(cal);
    if (side < 0) { spin.scale.x = -1; cal.scale.x = -1; }
    group.add(root);
    wheels.push({ root, steer, spin, baseY: -spec.cgHeight + hubLift, front: i < 2 });
  }

  // Shadows come from one low-detail stand-in, not the model: the detailed body is split by
  // material into ~50 meshes, and with the wheels each car cast ~80 shadow draws per cascade (a
  // quarter of a frame's draws for the player's car alone, all CPU time). The stand-in is the far
  // body shell on the shadow-only layer, which the main view and reflections never draw.
  // A hand-built car's stand-in is the paint and glass of its lowest level of detail (a car with
  // no body meshes of its own keeps casting from its model).
  const casters: THREE.Mesh[] = [];
  const far = asset.lods[asset.lods.length - 1];
  if (sceneBody) {
    const tpl = sceneBody.lods[sceneBody.lods.length - 1];
    for (const src of tpl.children as THREE.Mesh[]) {
      const name = (src.material as THREE.Material).name;
      if (name === 'paint' || name === 'glass') casters.push(new THREE.Mesh(src.geometry, paintLow));
    }
  } else if (far) {
    const m = new THREE.Mesh(far.body, paintLow);
    m.matrixAutoUpdate = false;
    m.matrix.copy(far.matrix);
    casters.push(m);
  }
  if (casters.length) {
    group.traverse((o) => { o.castShadow = false; o.userData.noShadow = true; });
    for (const m of casters) { m.castShadow = true; m.layers.set(SHADOW_LAYER); body.add(m); }
  }

  const bodyLocal = (x: number, y: number, z: number) => new THREE.Vector3(x * body.scale.x, y + body.position.y, z + body.position.z);
  return {
    group, body, wheels, mats, steeringWheel, underglow, shadow,
    exhausts: exhausts.map((e) => bodyLocal(e.x, e.y, e.z)),
    headlightPos: M.head.map((h) => bodyLocal(h[0], h[1], h[2])),
    // With a modelled steering wheel the eye sits behind it, back along the column and a little
    // up; otherwise it is placed from the roof line.
    driverEye: M.steering
      ? bodyLocal(M.steering.hub[0], Math.min(roofY - 0.12, M.steering.hub[1] + M.steering.axis[1] * 0.55 + 0.14), M.steering.hub[2] + M.steering.axis[2] * 0.55)
      : bodyLocal(driverX, Math.min(roofY - 0.14, beltY + 0.36), seatZ + 0.08),
    hoodEye: bodyLocal(0, beltY + 0.1, dashZ - 0.55),
    dims: { length: L, width: W, height: H },
    dispose() {
      const keepGeo = assetGeometry(asset);
      for (const a of lent) for (const g of assetGeometry(a)) keepGeo.add(g);
      for (const o of owned) o.dispose();
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.geometry && !isWheelGeo(m.geometry) && !keepGeo.has(m.geometry)) m.geometry.dispose();
      });
    },
  };
}


