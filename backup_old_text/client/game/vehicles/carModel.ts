// Vehicle models built from each car's real dimensions and body style: a smooth lofted body shell
// (carBody.ts) with glazing, plus every detail a street car needs — lamp clusters, grille and
// intakes, shut lines, mirrors, handles, a full interior, modelled wheels with brake discs and
// calipers, exhausts, plates — and every visual customisation (paint finish, rims, wheel size,
// tyres, spoilers, bumpers, skirts, body kit, tint, decals, underglow, exhaust tips, ride height).
// Original geometry generated at runtime; no external or licensed assets.

import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { VehicleDef, BodyStyle } from '../../../shared/vehicle-catalog/vehicles';
import type { Cosmetics } from '../../../shared/upgrade-catalog/garage';
import type { UpgradeId } from '../../../shared/upgrade-catalog/upgrades';
import { UNDERGLOW_COLORS } from '../../../shared/upgrade-catalog/upgrades';
import { computeSpec } from '../../../shared/physics/spec';
import { wheelLocal } from '../../../shared/physics/vehicle';
import { plateTexture, decalTexture } from '../rendering/textures';
import { buildShell, mirrorX, patch, ribbon, type Caster, type Shell } from './carBody';
import { vehicleAsset } from './vehicleAssets';
import { buildAssetCarModel } from './assetCar';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import { keepSceneTargets } from '../rendering/tsl';
import { decalPaint } from './paint';
import { carbonTexture, contactShadowTexture, grilleTexture, headlightTexture, taillightTexture, tyreBumpTexture } from './carTextures';

// ---------------------------------------------------------------- materials

export interface CarMaterials {
  paint: MeshPhysicalNodeMaterial;
  accent: THREE.MeshPhysicalMaterial;
  glass: THREE.MeshPhysicalMaterial | MeshPhysicalNodeMaterial;
  trim: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  tire: THREE.MeshStandardMaterial;
  rim: THREE.MeshStandardMaterial;
  head: THREE.MeshStandardMaterial;
  tail: THREE.MeshStandardMaterial;
  indicator: THREE.MeshStandardMaterial;
  reverse: THREE.MeshStandardMaterial;
  interior: THREE.MeshStandardMaterial;
  caliper: THREE.MeshStandardMaterial;
  glow: THREE.MeshBasicMaterial;
}

let sharedMats: { trim: THREE.MeshStandardMaterial; gloss: THREE.MeshStandardMaterial; chrome: THREE.MeshStandardMaterial; tire: THREE.MeshStandardMaterial; interior: THREE.MeshStandardMaterial; lining: THREE.MeshStandardMaterial; leather: THREE.MeshStandardMaterial; disc: THREE.MeshStandardMaterial; whitewall: THREE.MeshStandardMaterial; carbon: THREE.MeshPhysicalMaterial; line: THREE.MeshStandardMaterial; shadow: THREE.MeshBasicMaterial; mirror: THREE.MeshStandardMaterial } | null = null;

export function shared() {
  if (sharedMats) return sharedMats;
  const bump = tyreBumpTexture();
  bump.repeat.set(10, 1);
  const carbon = carbonTexture();
  carbon.repeat.set(14, 14);
  sharedMats = {
    trim: new THREE.MeshStandardMaterial({ color: 0x101113, roughness: 0.62, metalness: 0.1 }),
    gloss: new THREE.MeshStandardMaterial({ color: 0x08090a, roughness: 0.18, metalness: 0.3 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xb9bdc4, roughness: 0.14, metalness: 1 }),
    tire: new THREE.MeshStandardMaterial({ color: 0x151517, roughness: 0.9, metalness: 0, bumpMap: bump, bumpScale: 1.4 }),
    interior: new THREE.MeshStandardMaterial({ color: 0x121315, roughness: 0.85 }),
    lining: new THREE.MeshStandardMaterial({ color: 0x0c0d0f, roughness: 0.95, side: THREE.BackSide }),
    leather: new THREE.MeshStandardMaterial({ color: 0x1d1714, roughness: 0.6 }),
    disc: new THREE.MeshStandardMaterial({ color: 0x8d9096, roughness: 0.32, metalness: 0.95 }),
    whitewall: new THREE.MeshStandardMaterial({ color: 0xeeeeea, roughness: 0.7 }),
    carbon: new THREE.MeshPhysicalMaterial({ map: carbon, color: 0x8a8d92, roughness: 0.35, metalness: 0.4, clearcoat: 1, clearcoatRoughness: 0.08 }),
    line: new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    shadow: new THREE.MeshBasicMaterial({ map: contactShadowTexture(), color: 0x000000, transparent: true, opacity: 0.62, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, fog: false }),
    mirror: new THREE.MeshStandardMaterial({ color: 0xc8d2dc, roughness: 0.03, metalness: 1 }),
  };
  return sharedMats;
}

export const TINT: Record<string, { color: number; opacity: number }> = {
  none: { color: 0x10171c, opacity: 0.62 }, light: { color: 0x0c1216, opacity: 0.76 }, dark: { color: 0x070a0d, opacity: 0.9 }, limo: { color: 0x020303, opacity: 0.975 },
};

interface PaintDims { W: number; H: number; zf: number; zr: number }

function paintMaterial(color: string, finish: string, decal: string, secondary: string, dm: PaintDims) {
  // The base coat is fairly rough; the mirror-like gloss comes from the clear coat on top, which is
  // what gives real paint its depth: soft colour underneath, sharp reflections above.
  const m = new MeshPhysicalNodeMaterial({ color, clearcoat: 1, clearcoatRoughness: 0.035, roughness: 0.5, metalness: 0.0 });
  switch (finish) {
    case 'metallic': m.metalness = 0.6; m.roughness = 0.38; m.clearcoatRoughness = 0.05; break;
    case 'matte': m.clearcoat = 0; m.roughness = 0.78; m.metalness = 0.05; break;
    case 'pearl': m.metalness = 0.3; m.roughness = 0.34; m.iridescence = 0.85; m.iridescenceIOR = 1.7; m.iridescenceThicknessRange = [180, 520]; m.sheen = 0.5; m.sheenColor = new THREE.Color(0xffffff); break;
    case 'chrome': m.metalness = 1; m.roughness = 0.04; m.clearcoat = 0.3; break;
    default: break;
  }
  m.userData.baseRoughness = m.roughness;
  // Decals painted procedurally in object space.
  const mode = { none: 0, stripes: 1, 'side-stripe': 2, number: 0, livery: 3 }[decal] ?? 0;
  if (mode) decalPaint(m, mode, secondary, new THREE.Vector4(dm.W / 2, dm.H, dm.zf, dm.zr));
  return m;
}

function lensMaterial(map: THREE.Texture, emissiveMap: THREE.Texture, emissive: number) {
  return new THREE.MeshStandardMaterial({ map, emissiveMap, emissive, emissiveIntensity: 0.3, roughness: 0.12, metalness: 0.35, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
}

// ---------------------------------------------------------------- wheels

/** The paint on bought rims (#rrggbb), or null for the rim's own finish. */
export function rimPaint(c: { rims: string; rimColor?: string }): string | null {
  return c.rims !== 'stock' && /^#[0-9a-f]{6}$/i.test(c.rimColor ?? '') ? c.rimColor! : null;
}

export interface WheelGeo { tire: THREE.BufferGeometry; rim: THREE.BufferGeometry; disc: THREE.BufferGeometry; caliper: THREE.BufferGeometry; wall?: THREE.BufferGeometry }
const wheelCache = new Map<string, WheelGeo>();

function flat(g: THREE.BufferGeometry) { const n = g.index ? g.toNonIndexed() : g; if (!n.attributes.uv) n.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n.attributes.position.count * 2), 2)); return n; }
function mergeInto(list: THREE.BufferGeometry[]) { return mergeGeometries(list.map(flat)); }

/** One spoke: a tapered blade from the hub to the rim, extruded for thickness. Built in the wheel plane (y up, z across), x = axle. */
function spoke(r0: number, r1: number, w0: number, w1: number, depth: number, angle: number, sweep = 0, dish = 0) {
  const s = new THREE.Shape();
  const n = 6;
  const pt = (t: number, side: number): [number, number] => {
    const r = r0 + (r1 - r0) * t, w = w0 + (w1 - w0) * t, a = sweep * t * t;
    return [Math.sin(a) * r + Math.cos(a) * w * side, Math.cos(a) * r - Math.sin(a) * w * side];
  };
  for (let i = 0; i <= n; i++) { const [x, y] = pt(i / n, -1); if (i) s.lineTo(x, y); else s.moveTo(x, y); }
  for (let i = n; i >= 0; i--) { const [x, y] = pt(i / n, 1); s.lineTo(x, y); }
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: depth * 0.3, bevelSize: Math.min(w0, w1) * 0.3, bevelSegments: 2, curveSegments: 2, steps: 1 });
  // Shape plane (x, y) -> wheel plane (z, y); extrusion z -> axle x. Lean the spoke inwards towards the hub for a concave face.
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const sx = p.getX(i), sy = p.getY(i), sz = p.getZ(i);
    const r = Math.hypot(sx, sy);
    p.setXYZ(i, sz - dish * (1 - (r - r0) / Math.max(0.01, r1 - r0)), sy, sx);
  }
  g.rotateX(angle);
  g.computeVertexNormals();
  return g;
}

export function wheelGeometry(radius: number, width: number, style: string, size: string, tires: string): WheelGeo {
  const key = [radius.toFixed(3), width.toFixed(3), style, size, tires].join('|');
  const hit = wheelCache.get(key);
  if (hit) return hit;
  const rimR = radius * (size === 'plus2' ? 0.8 : size === 'plus1' ? 0.74 : 0.67);
  const hw = width / 2;
  // Tyre cross-section lathed around the axle: square shoulders, bulged sidewall, bead tucked into the rim.
  const bulge = tires === 'offroad' ? 0.022 : 0.008;
  const pts: [number, number][] = [
    [rimR - 0.004, -hw * 0.9], [rimR + 0.012, -hw * 0.98], [rimR + (radius - rimR) * 0.45, -hw - bulge], [radius - 0.03, -hw * 0.97], [radius - 0.008, -hw * 0.82], [radius, -hw * 0.6],
    [radius + (tires === 'offroad' ? 0.012 : 0.003), 0], [radius, hw * 0.6], [radius - 0.008, hw * 0.82], [radius - 0.03, hw * 0.97], [rimR + (radius - rimR) * 0.45, hw + bulge], [rimR + 0.012, hw * 0.98], [rimR - 0.004, hw * 0.9],
  ];
  const tire = new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), 44);
  tire.rotateZ(Math.PI / 2);
  if (tires === 'offroad') {
    const p = tire.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i), z = p.getZ(i);
      if (Math.hypot(y, z) > radius - 0.012) { const s = 1 + 0.03 * Math.sign(Math.sin(Math.atan2(z, y) * 22)); p.setY(i, y * s); p.setZ(i, z * s); }
    }
    tire.computeVertexNormals();
  }
  // Rim: barrel, outer lip, hub, lug nuts and spokes.
  const parts: THREE.BufferGeometry[] = [];
  const barrel = new THREE.CylinderGeometry(rimR, rimR * 0.985, width * 0.9, 36, 1, true);
  barrel.rotateZ(Math.PI / 2);
  parts.push(barrel);
  const face = hw * 0.86; // x of the outer face
  for (const [x, r] of [[face, rimR - 0.006], [-face, rimR - 0.006]] as const) {
    const lip = new THREE.TorusGeometry(r, 0.011, 8, 40);
    lip.rotateY(Math.PI / 2);
    lip.translate(x, 0, 0);
    parts.push(lip);
  }
  const deep = style === 'deep-dish';
  const dish = deep ? width * 0.3 : width * 0.07;
  const hubR = rimR * 0.24;
  const sx = face - dish - 0.02; // spoke face position at the hub
  const hub = new THREE.CylinderGeometry(hubR, hubR * 1.15, 0.05, 20);
  hub.rotateZ(Math.PI / 2);
  hub.translate(sx + 0.012, 0, 0);
  parts.push(hub);
  const cap = new THREE.CylinderGeometry(hubR * 0.52, hubR * 0.6, 0.018, 16);
  cap.rotateZ(Math.PI / 2);
  cap.translate(sx + 0.045, 0, 0);
  parts.push(cap);
  for (let k = 0; k < 5; k++) {
    const nut = new THREE.CylinderGeometry(0.011, 0.011, 0.018, 6);
    nut.rotateZ(Math.PI / 2);
    const a = (k / 5) * Math.PI * 2 + 0.3;
    nut.translate(sx + 0.042, Math.cos(a) * hubR * 0.78, Math.sin(a) * hubR * 0.78);
    parts.push(nut);
  }
  const r0 = hubR * 0.85, r1 = rimR * 0.985;
  const lean = deep ? 0 : Math.min(0.03, dish * 0.8); // outer end of the spoke sits further out than the hub end
  const addSpokes = (n: number, w0: number, w1: number, depth: number, sweep = 0, offset = 0) => {
    for (let k = 0; k < n; k++) {
      const g = spoke(r0, r1, w0, w1, depth, (k / n) * Math.PI * 2 + offset, sweep, -lean);
      g.translate(sx - depth * 0.5, 0, 0);
      parts.push(g);
    }
  };
  switch (style) {
    case 'five-spoke': addSpokes(5, rimR * 0.2, rimR * 0.13, 0.03); break;
    case 'deep-dish': addSpokes(5, rimR * 0.17, rimR * 0.2, 0.028); break;
    case 'mesh': addSpokes(10, rimR * 0.045, rimR * 0.035, 0.022, 0.45); addSpokes(10, rimR * 0.045, rimR * 0.035, 0.022, -0.45, Math.PI / 10); break;
    case 'turbine': addSpokes(14, rimR * 0.07, rimR * 0.05, 0.03, 0.55); break;
    case 'split': addSpokes(5, rimR * 0.07, rimR * 0.05, 0.026, 0, -0.16); addSpokes(5, rimR * 0.07, rimR * 0.05, 0.026, 0, 0.16); break;
    default: addSpokes(5, rimR * 0.085, rimR * 0.06, 0.024, 0, -0.2); addSpokes(5, rimR * 0.085, rimR * 0.06, 0.024, 0, 0.2); // factory twin five-spoke alloy
  }
  const rim = mergeInto(parts);
  // Brake disc with a hat, and a caliper that grips its front edge.
  const discParts: THREE.BufferGeometry[] = [];
  const rotor = new THREE.CylinderGeometry(rimR * 0.86, rimR * 0.86, 0.024, 36);
  rotor.rotateZ(Math.PI / 2);
  rotor.translate(hw * 0.2, 0, 0);
  const hat = new THREE.CylinderGeometry(rimR * 0.36, rimR * 0.4, 0.06, 20);
  hat.rotateZ(Math.PI / 2);
  hat.translate(hw * 0.2 + 0.03, 0, 0);
  discParts.push(rotor, hat);
  const disc = mergeInto(discParts);
  const calShape = new THREE.Shape();
  const ca0 = -0.62, ca1 = 0.62, cr0 = rimR * 0.52, cr1 = rimR * 0.93;
  for (let i = 0; i <= 8; i++) { const a = ca0 + (ca1 - ca0) * (i / 8); const x = Math.sin(a) * cr1, y = Math.cos(a) * cr1; if (i) calShape.lineTo(x, y); else calShape.moveTo(x, y); }
  for (let i = 8; i >= 0; i--) { const a = ca0 + (ca1 - ca0) * (i / 8); calShape.lineTo(Math.sin(a) * cr0, Math.cos(a) * cr0); }
  const caliper = new THREE.ExtrudeGeometry(calShape, { depth: 0.075, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 1, curveSegments: 2 });
  {
    const p = caliper.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getZ(i) + hw * 0.2 - 0.03, p.getY(i), p.getX(i));
    caliper.rotateX(-0.9);
    caliper.computeVertexNormals();
  }
  let wall: THREE.BufferGeometry | undefined;
  if (tires === 'whitewall' || tires === 'lettered') {
    wall = new THREE.RingGeometry(rimR + (tires === 'lettered' ? 0.05 : 0.028), radius - (tires === 'lettered' ? 0.04 : 0.065), 44);
    wall.rotateY(Math.PI / 2);
    wall.translate(hw + bulge * 0.6 + 0.002, 0, 0);
  }
  const g = { tire, rim, disc, caliper, wall };
  wheelCache.set(key, g);
  return g;
}

/** Fit of a model's own wheel, as measured by the importer (see WheelFit in vehicleAssets.ts). */
interface RimFit { rimR: number; faceX: number; faceIn: number; barrel: boolean; hubR: number; hubX: number; tyreR: number; wall: number[] }

const fitCache = new Map<string, THREE.BufferGeometry>();
const fitKey = (kind: string, f: RimFit) => [kind, f.rimR, f.faceX, f.faceIn, f.barrel, f.hubR, f.hubX, f.tyreR, f.wall.join(',')].join('|');

function spokePattern(style: string, rimR: number, r0: number, r1: number, sx: number, lean: number, depth: number, parts: THREE.BufferGeometry[], slim = 1) {
  const add = (n: number, w0: number, w1: number, d: number, sweep = 0, offset = 0) => {
    for (let k = 0; k < n; k++) {
      const g = spoke(r0, r1, w0 * slim, w1 * slim, d, (k / n) * Math.PI * 2 + offset, sweep, -lean);
      g.translate(sx - d * 0.5, 0, 0);
      parts.push(g);
    }
  };
  const k = depth / 0.03;
  switch (style) {
    case 'five-spoke': add(5, rimR * 0.2, rimR * 0.13, 0.03 * k); break;
    case 'deep-dish': add(5, rimR * 0.17, rimR * 0.2, 0.028 * k); break;
    case 'mesh': add(10, rimR * 0.045, rimR * 0.035, 0.022 * k, 0.45); add(10, rimR * 0.045, rimR * 0.035, 0.022 * k, -0.45, Math.PI / 10); break;
    case 'turbine': add(14, rimR * 0.07, rimR * 0.05, 0.03 * k, 0.55); break;
    case 'split': add(5, rimR * 0.07, rimR * 0.05, 0.026 * k, 0, -0.16); add(5, rimR * 0.07, rimR * 0.05, 0.026 * k, 0, 0.16); break;
    default: add(5, rimR * 0.085, rimR * 0.06, 0.024 * k, 0, -0.2); add(5, rimR * 0.085, rimR * 0.06, 0.024 * k, 0, 0.2);
  }
}

/**
 * A bought rim made to sit on a model's own wheel (outward = +x). Where the model's barrel stays,
 * this is the spoke face alone: a hub plate seated under the model's own bolts and cap, and
 * spokes that reach into the barrel's lip and lean out to the old face (deep dish keeps them flat
 * and recessed at the hub, so the barrel shows as a deep lip). Otherwise it is the game's whole
 * rim, sized to the old one.
 */
export function fittedRim(style: string, f: RimFit): THREE.BufferGeometry {
  const key = fitKey(`rim:${style}`, f);
  const hit = fitCache.get(key);
  if (hit) return hit;
  let g: THREE.BufferGeometry;
  if (!f.barrel) {
    // Whole rim: barrel, a lip at each face, hub, cap, nuts and slim spokes, sized to the old rim.
    const parts: THREE.BufferGeometry[] = [];
    const rimR = f.rimR * 0.97, inner = f.faceIn + 0.01, outer = f.faceX - 0.01;
    const barrel = new THREE.CylinderGeometry(rimR, rimR * 0.985, outer - inner, 56, 1, true);
    barrel.rotateZ(Math.PI / 2);
    barrel.translate((outer + inner) / 2, 0, 0);
    parts.push(barrel);
    for (const x of [outer, inner]) {
      const lip = new THREE.TorusGeometry(rimR - 0.004, 0.013, 10, 56);
      lip.rotateY(Math.PI / 2);
      lip.translate(x, 0, 0);
      parts.push(lip);
    }
    const hubR = Math.max(f.hubR, rimR * 0.24), deep = style === 'deep-dish';
    const seat = deep ? outer - (outer - inner) * 0.35 : outer - 0.035;
    const hub = new THREE.CylinderGeometry(hubR, hubR * 1.12, 0.05, 28);
    hub.rotateZ(Math.PI / 2);
    hub.translate(seat - 0.02, 0, 0);
    const cap = new THREE.CylinderGeometry(hubR * 0.5, hubR * 0.58, 0.02, 20);
    cap.rotateZ(Math.PI / 2);
    cap.translate(seat + 0.012, 0, 0);
    parts.push(hub, cap);
    for (let k = 0; k < 5; k++) {
      const nut = new THREE.CylinderGeometry(0.012, 0.012, 0.02, 6);
      nut.rotateZ(Math.PI / 2);
      const a = (k / 5) * Math.PI * 2 + 0.3;
      nut.translate(seat + 0.008, Math.cos(a) * hubR * 0.74, Math.sin(a) * hubR * 0.74);
      parts.push(nut);
    }
    const depth = 0.032, lean = deep ? 0 : Math.min(0.05, outer - 0.006 - seat);
    spokePattern(style, rimR, hubR * 0.85, rimR * 0.985, (deep ? seat : outer - 0.006) - depth * 0.5, lean, depth, parts, style === 'five-spoke' || style === 'deep-dish' ? 0.62 : 0.85);
    g = toCreasedNormals(mergeInto(parts), 0.5);
  } else {
    const parts: THREE.BufferGeometry[] = [];
    const hubR = Math.max(f.hubR, f.rimR * 0.22);
    const plate = new THREE.CylinderGeometry(hubR, hubR * 1.08, 0.03, 28);
    plate.rotateZ(Math.PI / 2);
    plate.translate(f.hubX - 0.015, 0, 0);
    parts.push(plate);
    // The model's lip belongs to its old face: a new lip and the outer end of the barrel.
    const lip = new THREE.TorusGeometry(f.rimR - 0.01, 0.012, 10, 56);
    lip.rotateY(Math.PI / 2);
    lip.translate(f.faceX - 0.012, 0, 0);
    const band = new THREE.CylinderGeometry(f.rimR - 0.012, f.rimR - 0.018, Math.max(0.02, (f.faceX - f.faceIn) * 0.6), 56, 1, true);
    band.rotateZ(Math.PI / 2);
    band.translate(f.faceX - 0.012 - Math.max(0.02, (f.faceX - f.faceIn) * 0.6) / 2, 0, 0);
    parts.push(lip, band);
    const deep = style === 'deep-dish';
    const outer = f.faceX - 0.008, seat = f.hubX - 0.004;
    const lean = deep ? 0 : Math.max(0, Math.min(0.06, outer - seat));
    const depth = Math.max(0.022, Math.min(0.04, (f.faceX - f.faceIn) * 0.45));
    // spoke() puts the outer face at sx + depth / 2 at the rim and `lean` further in at the hub.
    const sx = (deep ? seat : outer) - depth * 0.5;
    // Slimmer than the game's own: the models' alloys are finely cast.
    spokePattern(style, f.rimR, hubR * 0.85, f.rimR * 0.97, sx, lean, depth, parts, style === 'five-spoke' || style === 'deep-dish' ? 0.62 : 0.85);
    // Smooth across gentle bends, keep the spokes' edges: they read as cast metal, not facets.
    g = toCreasedNormals(mergeInto(parts), 0.5);
  }
  fitCache.set(key, g);
  return g;
}

/** A whitewall or lettered band laid onto a model's own sidewall, following its bulge (outward = +x). */
export function fittedWall(look: string, f: RimFit): THREE.BufferGeometry {
  const key = fitKey(`wall:${look}`, f);
  const hit = fitCache.get(key);
  if (hit) return hit;
  const side = f.tyreR - f.rimR;
  const r0 = f.rimR + side * (look === 'lettered' ? 0.42 : 0.2), r1 = f.tyreR - side * (look === 'lettered' ? 0.3 : 0.52);
  const g = new THREE.RingGeometry(r0, Math.max(r0 + 0.01, r1), 64, 4);
  g.rotateY(Math.PI / 2);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const r = Math.hypot(p.getY(i), p.getZ(i));
    const t = Math.min(10, Math.max(0, ((r - f.rimR) / side) * 10)), k = Math.floor(Math.min(9, t));
    p.setX(i, f.wall[k] + (f.wall[k + 1] - f.wall[k]) * (t - k) + 0.003);
  }
  g.computeVertexNormals();
  fitCache.set(key, g);
  return g;
}

const knobCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
const knobbed = new WeakSet<THREE.BufferGeometry>();
const flipCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
/**
 * A model's tyre for the other side of the car: the wheel is mirrored, so its texture coordinates
 * run the other way round, or the sidewall lettering would read backwards.
 */
export function mirroredTyre(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const hit = flipCache.get(src);
  if (hit) return hit;
  const g = src.clone();
  for (const name of ['uv', 'uv1']) {
    const a = g.attributes[name] as THREE.BufferAttribute | undefined;
    if (!a) continue;
    for (let i = 0; i < a.count; i++) a.setX(i, 1 - a.getX(i));
  }
  flipCache.set(src, g);
  knobbed.add(g);
  return g;
}
/** A model's own tyre with chunky tread blocks pushed out of the tread band. */
export function offroadTyre(src: THREE.BufferGeometry, tyreR: number): THREE.BufferGeometry {
  const hit = knobCache.get(src);
  if (hit) return hit;
  const g = src.clone();
  const p = g.attributes.position as THREE.BufferAttribute;
  // 22 blocks on a finely divided tyre; a coarse one (N vertices round the tread) gets N / 2 blocks,
  // every other vertex out, so the blocks show at all.
  const angles = new Set<number>();
  for (let i = 0; i < p.count; i++) if (Math.hypot(p.getY(i), p.getZ(i)) > tyreR - 0.014) angles.add(Math.round(Math.atan2(p.getZ(i), p.getY(i)) * 100));
  const fine = angles.size >= 88, lugs = fine ? 22 : Math.max(8, Math.round(angles.size / 2));
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i), z = p.getZ(i), a = Math.atan2(z, y) * lugs;
    if (Math.hypot(y, z) > tyreR - 0.014) { const s = 1 + 0.03 * Math.sign(fine ? Math.sin(a) : Math.cos(a) || 1); p.setY(i, y * s); p.setZ(i, z * s); }
  }
  g.computeVertexNormals();
  knobCache.set(src, g);
  knobbed.add(g);
  return g;
}

export interface WheelRig { root: THREE.Group; steer: THREE.Group; spin: THREE.Group; baseY: number; front: boolean }

// ---------------------------------------------------------------- model

export interface CarModel {
  group: THREE.Group; // positioned at the car's centre of gravity
  body: THREE.Group;
  wheels: WheelRig[];
  mats: CarMaterials;
  steeringWheel: THREE.Object3D | null;
  underglow: THREE.Mesh | null;
  shadow: THREE.Mesh;
  exhausts: THREE.Vector3[]; // local positions (for flames)
  headlightPos: THREE.Vector3[];
  driverEye: THREE.Vector3;
  hoodEye: THREE.Vector3;
  dims: { length: number; width: number; height: number };
  dispose(): void;
}

export function box(w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

/** A box with softened edges (a squashed, subdivided sphere would be rounder; this keeps flat faces). */
export function rbox(w: number, h: number, d: number, x: number, y: number, z: number, seg = 3) {
  const g = new THREE.BoxGeometry(w, h, d, seg, seg, seg);
  const p = g.attributes.position as THREE.BufferAttribute;
  const r = Math.min(w, h, d) * 0.35;
  const v = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    c.set(Math.max(-w / 2 + r, Math.min(w / 2 - r, v.x)), Math.max(-h / 2 + r, Math.min(h / 2 - r, v.y)), Math.max(-d / 2 + r, Math.min(d / 2 - r, v.z)));
    v.sub(c).normalize().multiplyScalar(r).add(c);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  g.translate(x, y, z);
  return g;
}

export function buildCarModel(v: VehicleDef, c: Cosmetics, upgrades: readonly UpgradeId[] = [], opts: { interior?: boolean; plateText?: string; number?: number } = {}): CarModel {
  // A production body for this car, when one has loaded (client/game/vehicles/vehicleAssets.ts).
  const asset = vehicleAsset(v.id);
  if (asset) return buildAssetCarModel(asset, v, c, upgrades, opts);
  const S = shared();
  const spec = computeSpec(v, upgrades);
  const wide = c.bodyKit === 'widebody';
  const W = v.width + (wide ? 0.1 : 0), H = v.height, L = v.length;
  const sh: Shell = buildShell({ L, W, H, wb: v.wheelbase, wr: v.wheelRadius, track: v.track, body: v.body, wide });
  const pr = sh.pr;
  const tint = TINT[c.tint] ?? TINT.none;
  const mats: CarMaterials = {
    paint: paintMaterial(c.primary, c.finish, c.decal, c.secondary, { W, H, zf: sh.zf, zr: sh.zr }),
    accent: new THREE.MeshPhysicalMaterial({ color: c.secondary, clearcoat: 0.9, clearcoatRoughness: 0.08, roughness: 0.45, metalness: 0.2 }),
    glass: keepSceneTargets(new MeshPhysicalNodeMaterial({ color: tint.color, roughness: 0.02, metalness: 0, transparent: true, opacity: tint.opacity, side: THREE.DoubleSide, depthWrite: false, specularIntensity: 1 })),
    trim: S.trim,
    chrome: S.chrome,
    tire: S.tire,
    rim: rimPaint(c) ? new THREE.MeshStandardMaterial({ color: rimPaint(c)!, roughness: 0.3, metalness: 0.55, side: THREE.DoubleSide }) : new THREE.MeshStandardMaterial({ color: c.rims === 'deep-dish' ? 0xc9cacd : c.rims === 'mesh' ? 0xa9abb0 : c.rims === 'turbine' ? 0x2a2b2f : c.rims === 'split' ? 0x3b3d42 : c.rims === 'five-spoke' ? 0xb4b6ba : 0x8d9096, roughness: c.rims === 'turbine' || c.rims === 'split' ? 0.34 : 0.26, metalness: 0.85, side: THREE.DoubleSide }),
    head: lensMaterial(headlightTexture(pr.head), headlightTexture(pr.head, true), 0xfff2dc),
    tail: lensMaterial(taillightTexture(pr.tailStyle), taillightTexture(pr.tailStyle, true), 0xff2015),
    indicator: new THREE.MeshStandardMaterial({ color: 0x7a3c06, emissive: 0xff9a10, emissiveIntensity: 0, roughness: 0.25, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    reverse: new THREE.MeshStandardMaterial({ color: 0x8e9398, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.2, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    interior: S.interior,
    caliper: new THREE.MeshStandardMaterial({ color: upgrades.includes('brakes') ? 0xd8a61c : c.finish === 'chrome' ? 0xe0c040 : 0xb81d1d, roughness: 0.42, metalness: 0.25 }),
    glow: new THREE.MeshBasicMaterial({ color: UNDERGLOW_COLORS[c.underglow] ?? '#ffffff', transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, map: contactShadowTexture(), fog: false }),
  };
  const group = new THREE.Group();
  group.name = `car:${v.id}`;
  const body = new THREE.Group();
  // Model space: ground at y=0, mid-wheelbase at z=0. Group space: centre of gravity.
  const rideOffset = { stock: 0, low: -0.03, slammed: -0.06, lifted: 0.08 }[c.rideHeight] ?? 0;
  const groundY = -(spec.cgHeight + spec.wheelRadius);
  const midZ = (spec.rearAxle - spec.frontAxle) / 2;
  body.position.set(0, groundY + rideOffset + (upgrades.includes('suspension') ? -0.015 : 0), midZ);
  group.add(body);

  // ---- shell: paint, glazing, pillar trim, and the dark cabin lining seen through the glass
  const shell = new THREE.Mesh(sh.geometry, [mats.paint, mats.glass, S.gloss]);
  shell.castShadow = true;
  shell.receiveShadow = true;
  body.add(shell);
  const lining = new THREE.Mesh(sh.backGeometry, S.lining);
  body.add(lining);

  const trim: THREE.BufferGeometry[] = [], gloss: THREE.BufferGeometry[] = [], accent: THREE.BufferGeometry[] = [], paintParts: THREE.BufferGeometry[] = [];
  const chrome: THREE.BufferGeometry[] = [], lines: THREE.BufferGeometry[] = [], carbon: THREE.BufferGeometry[] = [];
  const both = (g: THREE.BufferGeometry | null, list: THREE.BufferGeometry[]) => { if (g) list.push(g, mirrorX(g)); };
  const hwMax = W / 2;
  const sMid = sh.section(0);
  const sNose = sh.section(sh.zf + pr.cornerF * 0.45);
  const sTail = sh.section(sh.zr - pr.cornerR * 0.45);
  const sFront = sh.section(sh.zf + 0.02);
  const classicChrome = v.body === 'classic' || v.body === 'muscle';

  // The part of the nose and tail that faces outwards (a wedge nose leans back into the hood).
  const faceTop = (cast: Caster, y0: number, y1: number, dirZ: number) => {
    let top = y0 + 0.1;
    for (let i = 0; i <= 24; i++) { const y = y0 + (y1 - y0) * (i / 24); const h = cast(0, y); if (h && h.n.z * dirZ > 0.62) top = y; }
    return top;
  };
  const noseTop = faceTop(sh.front, sFront.yb, sNose.ys, -1);
  const tailTop = faceTop(sh.rear, sh.section(sh.zr - 0.02).yb, sTail.ys, 1);

  // ---- lamps
  const heads: THREE.BufferGeometry[] = [], tails: THREE.BufferGeometry[] = [], inds: THREE.BufferGeometry[] = [], revs: THREE.BufferGeometry[] = [];
  const headY = Math.min(sNose.ys * (pr.head === 'sleek' ? 0.86 : 0.81), noseTop + (pr.head === 'sleek' ? 0.05 : 0));
  const hs = { modern: { x0: 0.4, x1: 0.97, h: 0.17 }, sleek: { x0: 0.4, x1: 0.97, h: 0.11 }, round: { x0: 0.5, x1: 0.94, h: 0 }, quad: { x0: 0.44, x1: 0.96, h: 0 } }[pr.head];
  const hx0 = hwMax * hs.x0, hx1 = hwMax * hs.x1;
  const hh = hs.h || (hx1 - hx0) / 2;
  both(patch(sh.front, (u, w) => [hx0 + (hx1 - hx0) * u, headY + hh / 2 - hh * w], 10, 5, 0.004), heads);
  const headlightPos = [-1, 1].map((sx) => new THREE.Vector3(sx * (hx0 + hx1) / 2, headY, sh.zf + 0.1));
  const tailY = sTail.ys - 0.115;
  const ts = { block: { x0: 0.4, x1: 0.975, h: 0.17 }, bar: { x0: 0.0, x1: 0.975, h: 0.12 }, triple: { x0: 0.42, x1: 0.95, h: 0 }, round: { x0: 0.42, x1: 0.95, h: 0 } }[pr.tailStyle];
  const tx0 = hwMax * ts.x0, tx1 = hwMax * ts.x1;
  const th = ts.h || (tx1 - tx0) / 2;
  both(patch(sh.rear, (u, w) => [tx0 + (tx1 - tx0) * u, tailY + th / 2 - th * w], 10, 4, 0.004), tails);
  // Turn signals and reversing lamps.
  const bumperY = sFront.yb + 0.15;
  both(patch(sh.front, (u, w) => [hwMax * (0.66 + 0.17 * u), bumperY + 0.016 - 0.032 * w], 4, 2, 0.005), inds);
  both(patch(sh.rear, (u, w) => [hwMax * (0.74 + 0.17 * u), tailY - th / 2 - 0.022 - 0.028 * w], 4, 2, 0.005), inds);
  both(patch(sh.rear, (u, w) => [hwMax * (0.54 + 0.17 * u), tailY - th / 2 - 0.022 - 0.028 * w], 4, 2, 0.005), revs);

  // ---- grille, lower intake, rear valance
  const add = (g: THREE.BufferGeometry | null, mat: THREE.Material, shadow = false) => { if (!g) return null; const m = new THREE.Mesh(g, mat); m.castShadow = shadow; body.add(m); return m; };
  const lowH = Math.max(0.08, Math.min(0.2, noseTop - sFront.yb - 0.1));
  const gs = pr.grille === 'split' ? { w: 0.7, y: sFront.yb + 0.05 + lowH / 2, h: lowH } : pr.grille === 'bars' ? { w: 0.4, y: headY, h: hh * 0.92 } : { w: 0.34, y: Math.min(headY - 0.01, noseTop - 0.05), h: 0.11 };
  const grilleMat = new THREE.MeshStandardMaterial({ map: grilleTexture(pr.grille), alphaTest: 0.5, roughness: 0.4, metalness: pr.grille === 'bars' ? 0.9 : 0.5, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  add(patch(sh.front, (u, w) => [hwMax * gs.w * (u * 2 - 1), gs.y + gs.h / 2 - gs.h * w], 14, 4, 0.004), grilleMat);
  const intakeMat = pr.grille === 'split' ? null : new THREE.MeshStandardMaterial({ map: grilleTexture('mesh'), alphaTest: 0.5, roughness: 0.5, metalness: 0.4, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  if (intakeMat) add(patch(sh.front, (u, w) => [hwMax * 0.56 * (u * 2 - 1), bumperY + 0.055 - 0.11 * w], 12, 3, 0.004), intakeMat);
  const valY = sh.section(sh.zr - 0.02).yb;
  const valance = patch(sh.rear, (u, w) => [hwMax * 0.78 * (u * 2 - 1), valY + 0.17 - 0.15 * w], 12, 3, 0.004);
  if (valance) trim.push(valance);
  if (classicChrome) {
    // Chrome bumpers.
    const fb = patch(sh.front, (u, w) => [hwMax * 0.96 * (u * 2 - 1), bumperY + 0.1 - 0.065 * w], 16, 2, 0.03);
    const rb = patch(sh.rear, (u, w) => [hwMax * 0.96 * (u * 2 - 1), valY + 0.26 - 0.065 * w], 16, 2, 0.03);
    if (fb) chrome.push(fb);
    if (rb) chrome.push(rb);
  }

  // ---- shut lines: doors, hood, boot
  const doorF = sh.fAxle + sh.archR + 0.1;
  const doorR = pr.doors === 4 ? sh.rAxle - sh.archR - 0.05 : Math.min(sh.zB + 0.06, sh.rAxle - sh.archR - 0.05);
  const vline = (z: number, lean = 0) => { const s = sh.section(z); const y0 = s.yb + 0.05, y1 = s.ys - 0.02; return Array.from({ length: 22 }, (_, i) => [z + lean * (i / 21), y0 + (y1 - y0) * (i / 21)] as [number, number]); };
  const doorLines = [vline(doorF), vline(doorR)];
  if (pr.doors === 4) doorLines.push(vline(sh.zB));
  for (const pts of doorLines) both(ribbon(sh.right, pts, 0.011, 0.0025), lines);
  both(ribbon(sh.right, Array.from({ length: 12 }, (_, i) => [doorF + (doorR - doorF) * (i / 11), sh.sill + 0.06] as [number, number]), 0.011, 0.0015), lines);
  const hoodX = sNose.hw * 0.8, hoodZ0 = sh.zf + pr.cornerF * 0.5 + pr.rakeF, hoodZ1 = sh.zc - 0.035;
  const hood: [number, number][] = [];
  for (let i = 0; i <= 28; i++) hood.push([hoodX, hoodZ1 + (hoodZ0 - hoodZ1) * (i / 28)]);
  for (let i = 1; i <= 20; i++) hood.push([hoodX - 2 * hoodX * (i / 20), hoodZ0]);
  for (let i = 1; i <= 28; i++) hood.push([-hoodX, hoodZ0 + (hoodZ1 - hoodZ0) * (i / 28)]);
  { const g = ribbon(sh.top, hood, 0.011, 0.003); if (g) lines.push(g); }
  if (sh.zr - sh.zd > 0.45) {
    const bx = sTail.hw * 0.78, bz0 = sh.zd + 0.05, bz1 = sh.zr - pr.cornerR * 0.4 - pr.rakeR;
    const boot: [number, number][] = [];
    for (let i = 0; i <= 16; i++) boot.push([bx, bz0 + (bz1 - bz0) * (i / 16)]);
    for (let i = 1; i <= 16; i++) boot.push([bx - 2 * bx * (i / 16), bz1]);
    for (let i = 1; i <= 16; i++) boot.push([-bx, bz1 + (bz0 - bz1) * (i / 16)]);
    const g = ribbon(sh.top, boot, 0.011, 0.003);
    if (g) lines.push(g);
  }
  // Window surround: a dark gasket along the bottom of the side glass.
  both(ribbon(sh.right, Array.from({ length: 16 }, (_, i) => { const z = sh.sideF + (sh.sideR - sh.sideF) * (i / 15); return [z, sh.section(z).ys - 0.012] as [number, number]; }), 0.022, 0.003), classicChrome ? chrome : gloss);

  // ---- handles, mirrors, cowl, antenna
  const handleZs = pr.doors === 4 ? [sh.zB - 0.16, doorR - 0.16] : [doorR - 0.18];
  for (const hz of handleZs) {
    const s = sh.section(hz);
    const hit = sh.right(hz, s.ys - 0.1);
    if (hit) both(rbox(0.03, 0.03, 0.17, hit.p.x + 0.008, hit.p.y, hit.p.z, 2), classicChrome ? chrome : paintParts);
  }
  {
    const mz = sh.sideF + 0.14;
    const s = sh.section(mz);
    const my = s.ys + 0.07;
    const mx = s.hw + 0.06;
    const housing = rbox(0.17, 0.1, 0.085, mx - 0.01, my, mz, 4);
    both(housing, c.decal !== 'none' || c.bodyKit !== 'stock' ? accent : paintParts);
    both(box(0.12, 0.022, 0.05, s.hw - 0.02, my - 0.045, mz + 0.005), gloss);
    const glassG = new THREE.PlaneGeometry(0.135, 0.072);
    glassG.translate(mx - 0.01, my, mz + 0.044);
    const mg = new THREE.Mesh(mergeInto([glassG, mirrorX(glassG)]), S.mirror);
    body.add(mg);
  }
  const cowl = sh.section(sh.zc);
  trim.push(box(cowl.hwb * 1.85, 0.02, 0.09, 0, cowl.yc + 0.004, sh.zc - 0.03));
  for (const sx of [-1, 1]) { const w = box(0.5, 0.012, 0.018, sx * 0.22, cowl.yc + 0.03, sh.zc + 0.055); w.rotateY(0); trim.push(w); }
  if (pr.head === 'modern' || pr.head === 'sleek') {
    const fin = new THREE.ConeGeometry(0.035, 0.16, 8);
    fin.rotateX(Math.PI / 2 - 0.5);
    fin.scale(0.5, 1, 1);
    fin.translate(0, H - 0.005, sh.zrr - 0.12);
    gloss.push(fin);
  }

  // ---- bumpers, splitter, skirts, diffuser, flares
  const fb = c.frontBumper, rb = c.rearBumper;
  const kit = c.bodyKit !== 'stock';
  const lipList = c.bodyKit === 'street' ? accent : upgrades.includes('aero') || fb === 'race' ? carbon : gloss;
  if (fb === 'sport' || fb === 'race' || kit) {
    for (const sx of [-1, 1]) {
      const cnd = patch(sh.front, (u, w) => [sx * hwMax * (0.66 + 0.26 * u), bumperY + 0.07 - 0.14 * w], 4, 3, 0.012);
      if (cnd) gloss.push(cnd);
    }
  }
  if (fb === 'race' || upgrades.includes('aero') || kit) {
    const lip = rbox(W * 0.9, 0.03, 0.34, 0, sFront.yb - 0.01, sh.zf + 0.15, 2);
    lipList.push(lip);
    if (fb === 'race') for (const sx of [-1, 1]) { const cn = box(0.012, 0.09, 0.2, sx * W * 0.43, sFront.yb + 0.05, sh.zf + 0.12); cn.rotateZ(0); lipList.push(cn); }
  }
  if (rb === 'sport') { const g = patch(sh.rear, (u, w) => [hwMax * 0.9 * (u * 2 - 1), valY + 0.24 - 0.07 * w], 14, 2, 0.02); if (g) gloss.push(g); }
  if (rb === 'diffuser' || upgrades.includes('aero')) {
    const list = upgrades.includes('aero') ? carbon : gloss;
    list.push(box(W * 0.66, 0.025, 0.42, 0, valY + 0.0, sh.zr - 0.22));
    for (let k = -2; k <= 2; k++) list.push(box(0.018, 0.11, 0.4, k * W * 0.13, valY + 0.055, sh.zr - 0.22));
  }
  if (c.skirts === 'sport' || kit) {
    const len = sh.rAxle - sh.fAxle - sh.archR * 2 - 0.04;
    for (const sx of [-1, 1]) (c.bodyKit === 'street' ? accent : gloss).push(rbox(0.09, 0.075, len, sx * (sMid.hw * 0.955), sh.sill + 0.005, 0, 2));
  }

  // ---- spoilers
  const deckZ = sh.zr - Math.max(0.2, pr.cornerR * 0.5) - pr.rakeR;
  const sDeck = sh.section(deckZ + pr.rakeR);
  const deckY = sDeck.yc, deckW = sDeck.hw * 2;
  const wingMat = upgrades.includes('aero') ? carbon : accent;
  switch (c.spoiler) {
    case 'lip': wingMat.push(rbox(deckW * 0.86, 0.035, 0.11, 0, deckY + 0.012, deckZ, 2)); break;
    case 'ducktail': {
      const g = rbox(deckW * 0.9, 0.05, 0.24, 0, 0, 0, 2);
      g.rotateX(0.32);
      g.translate(0, deckY + 0.045, deckZ);
      paintParts.push(g);
      break;
    }
    case 'gt-wing': {
      const wing = rbox(W * 0.94, 0.028, 0.27, 0, 0, 0, 2);
      wing.rotateX(0.14);
      wing.translate(0, deckY + 0.36, deckZ);
      wingMat.push(wing);
      for (const sx of [-1, 1]) { gloss.push(box(0.03, 0.35, 0.12, sx * deckW * 0.28, deckY + 0.18, deckZ - 0.02)); wingMat.push(box(0.015, 0.15, 0.32, sx * W * 0.47, deckY + 0.38, deckZ)); }
      break;
    }
    case 'swan': {
      const wing = rbox(W * 0.98, 0.028, 0.32, 0, 0, 0, 2);
      wing.rotateX(0.16);
      wing.translate(0, deckY + 0.44, deckZ + 0.06);
      wingMat.push(wing);
      for (const sx of [-1, 1]) {
        const strut = box(0.025, 0.46, 0.07, 0, 0, 0);
        strut.rotateX(0.25);
        strut.translate(sx * deckW * 0.25, deckY + 0.22, deckZ - 0.06);
        gloss.push(strut, box(0.025, 0.04, 0.2, sx * deckW * 0.25, deckY + 0.455, deckZ + 0.03));
        wingMat.push(box(0.015, 0.17, 0.38, sx * W * 0.49, deckY + 0.47, deckZ + 0.06));
      }
      break;
    }
    default:
      if (v.body === 'sports' || v.body === 'drift') wingMat.push(rbox(deckW * 0.8, 0.03, 0.09, 0, deckY + 0.01, deckZ + 0.02, 2));
  }

  // ---- exhausts
  const exhausts: THREE.Vector3[] = [];
  const tips = c.exhaustTips;
  const tipR = tips === 'cannon' ? 0.062 : 0.04;
  const tipX = tips === 'quad' ? [-0.4, -0.3, 0.3, 0.4] : tips === 'dual' ? [-0.36, 0.36] : tips === 'cannon' ? [0.34] : v.cylinders >= 8 ? [-0.36, 0.36] : [0.36];
  for (const x of tipX) {
    const t = new THREE.CylinderGeometry(tipR, tipR * 0.9, 0.2, 16, 1, true);
    t.rotateX(Math.PI / 2);
    t.translate(x * W * 0.95, valY + 0.06, sh.zr - 0.075);
    chrome.push(t);
    const inner = new THREE.CircleGeometry(tipR * 0.9, 12);
    inner.translate(x * W * 0.95, valY + 0.06, sh.zr - 0.12);
    trim.push(inner);
    exhausts.push(new THREE.Vector3(x * W * 0.95, valY + 0.06, sh.zr + 0.05));
  }

  // ---- underbody and wheel-arch liners
  const tyreW = v.wheelRadius * 0.74 + (wide ? 0.04 : 0);
  const innerX = v.track / 2 + (wide ? 0.06 : 0) - tyreW / 2 - 0.03;
  trim.push(box(innerX * 2, 0.2, L - 0.5, 0, sh.sill + 0.07, (sh.zf + sh.zr) / 2));
  for (const az of [sh.fAxle, sh.rAxle]) for (const sx of [-1, 1]) {
    const x0 = sx * innerX, x1 = sx * (sh.section(az).hw * 0.925 - 0.02), r = sh.archR - 0.004, n = 12;
    const pp: number[] = [], ii: number[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI;
      pp.push(x0, v.wheelRadius + Math.sin(a) * r, az + Math.cos(a) * r, x1, v.wheelRadius + Math.sin(a) * r, az + Math.cos(a) * r);
      if (i) { const k = (i - 1) * 2; ii.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    // Inner wall closing the arch towards the cabin.
    const c0 = pp.length / 3;
    pp.push(x0, v.wheelRadius, az);
    for (let i = 0; i <= n; i++) { const a = (i / n) * Math.PI; pp.push(x0, v.wheelRadius + Math.sin(a) * r, az + Math.cos(a) * r); if (i) ii.push(c0, c0 + i, c0 + i + 1); }
    const liner = new THREE.BufferGeometry();
    liner.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3));
    liner.setIndex(ii);
    liner.computeVertexNormals();
    trim.push(liner);
  }

  const addMerged = (parts: THREE.BufferGeometry[], mat: THREE.Material, shadow = true) => {
    if (!parts.length) return;
    const m = new THREE.Mesh(mergeInto(parts), mat);
    m.castShadow = shadow;
    body.add(m);
  };
  const dsTrim = S.trim.clone();
  dsTrim.side = THREE.DoubleSide;
  addMerged(trim, dsTrim);
  addMerged(gloss, S.gloss);
  addMerged(accent, mats.accent);
  addMerged(paintParts, mats.paint);
  addMerged(chrome, mats.chrome, false);
  addMerged(carbon, S.carbon);
  addMerged(lines, S.line, false);
  addMerged(heads, mats.head, false);
  addMerged(tails, mats.tail, false);
  addMerged(inds, mats.indicator, false);
  addMerged(revs, mats.reverse, false);

  // ---- number plates
  const plateTex = plateTexture(opts.plateText ?? c.plate);
  const plateMat = new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.45, metalness: 0.1 });
  const placePlate = (cast: Caster, y: number) => {
    const hit = cast(0, y);
    if (!hit) return;
    const p = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.115), plateMat);
    p.position.copy(hit.p).addScaledVector(hit.n, 0.012);
    p.lookAt(hit.p.clone().addScaledVector(hit.n, 1));
    body.add(p);
    const frame = new THREE.Mesh(new THREE.PlaneGeometry(0.53, 0.145), S.gloss);
    frame.position.copy(hit.p).addScaledVector(hit.n, 0.009);
    frame.quaternion.copy(p.quaternion);
    body.add(frame);
  };
  placePlate(sh.front, Math.min(noseTop - 0.07, pr.grille === 'split' ? sFront.yb + 0.3 : bumperY + (classicChrome ? 0.0 : 0.135)));
  placePlate(sh.rear, Math.min(tailTop - 0.07, pr.tailStyle === 'bar' ? valY + 0.3 : tailY - th / 2 - (pr.tailStyle === 'block' ? 0.03 : 0.11)));

  // ---- race number / livery roundel on the doors
  if (c.decal === 'number' || c.decal === 'livery') {
    const tex = decalTexture(c.decal, opts.number ?? 7, c.secondary);
    const dm = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.45, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const dz = (doorF + doorR) / 2, sd = sh.section(dz), dy = (sd.yb + sd.ys) / 2 + 0.02, dh = Math.min(0.36, (sd.ys - sd.yb) * 0.62);
    const g = patch(sh.right, (u, w) => [dz + dh * (0.5 - u) * 2, dy + dh / 2 - dh * w], 6, 4, 0.003);
    if (g) { body.add(new THREE.Mesh(g, dm)); body.add(new THREE.Mesh(mirrorX(g), dm)); }
  }

  // ---- interior (seen through the glass and from the cockpit camera)
  let steeringWheel: THREE.Object3D | null = null;
  const cabin = sh.section((sh.zrf + sh.zrr) / 2);
  const driverX = -cabin.hwb * 0.47;
  const seatZ = sh.zrf + (sh.zB - sh.zrf) * 0.55;
  const floorY = sh.sill + 0.12;
  if (opts.interior !== false) {
    const dashZ = sh.zc + 0.3;
    const inter: THREE.BufferGeometry[] = [], seats: THREE.BufferGeometry[] = [];
    inter.push(box(cabin.hwb * 1.9, 0.04, sh.zd - sh.zc, 0, floorY, (sh.zc + sh.zd) / 2)); // floor
    inter.push(rbox(cabin.hwb * 1.86, 0.2, 0.36, 0, cowl.ys - 0.1, dashZ, 2)); // dash
    inter.push(rbox(0.34, 0.12, 0.2, driverX, cowl.ys + 0.02, dashZ + 0.04, 2)); // instrument binnacle
    inter.push(rbox(0.24, 0.16, 0.9, 0, floorY + 0.12, seatZ - 0.05, 2)); // centre console
    inter.push(box(cabin.hwb * 1.9, 0.5, 0.05, 0, floorY + 0.3, sh.zd - 0.02)); // rear bulkhead
    const headroom = H - 0.1 - floorY; // floor to headliner
    const backH = Math.min(0.6, headroom - 0.34);
    const seat = (x: number, z: number, wdt: number) => {
      seats.push(rbox(wdt, 0.12, 0.5, x, floorY + 0.14, z, 3));
      const back = rbox(wdt, backH, 0.12, 0, backH / 2, 0, 3);
      back.rotateX(0.24);
      back.translate(x, floorY + 0.16, z + 0.24);
      seats.push(back);
      seats.push(rbox(wdt * 0.5, 0.14, 0.08, x, floorY + 0.16 + backH + 0.07, z + 0.24 + Math.sin(0.24) * backH + 0.02, 3));
    };
    seat(driverX, seatZ, 0.46);
    seat(-driverX, seatZ, 0.46);
    if (sh.sideR - sh.zB > 0.55) { // rear bench
      const rz = Math.min(sh.zd - 0.42, sh.zB + 0.6);
      seats.push(rbox(cabin.hwb * 1.7, 0.12, 0.48, 0, floorY + 0.16, rz, 3));
      const back = rbox(cabin.hwb * 1.7, backH * 0.9, 0.12, 0, backH * 0.45, 0, 3);
      back.rotateX(0.28);
      back.translate(0, floorY + 0.18, rz + 0.25);
      seats.push(back);
    }
    addMerged(inter, mats.interior, false);
    addMerged(seats, S.leather, false);
    const sw = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.017, 8, 28), S.gloss);
    const hubM = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 14), S.trim);
    hubM.rotation.x = Math.PI / 2;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.33, 0.035, 0.015), S.trim);
    sw.add(ring, hubM, bar);
    sw.position.set(driverX, cowl.ys + 0.02, dashZ + 0.26);
    sw.rotation.x = -0.38;
    body.add(sw);
    steeringWheel = sw;
  }

  // ---- underglow and contact shadow
  let underglow: THREE.Mesh | null = null;
  if (c.underglow !== 'none') {
    underglow = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.9, L * 1.3), mats.glow);
    underglow.rotation.x = -Math.PI / 2;
    underglow.position.set(0, 0.035, 0);
    underglow.renderOrder = 2;
    body.add(underglow);
  }
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.5, L * 1.22), S.shadow);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, groundY + 0.03, midZ);
  shadow.renderOrder = 1;
  group.add(shadow);

  // ---- wheels
  const wheels: WheelRig[] = [];
  const wGeo = wheelGeometry(v.wheelRadius * (c.wheelSize === 'plus2' ? 1.02 : c.wheelSize === 'plus1' ? 1.01 : 1), tyreW, c.rims, c.wheelSize, c.tires);
  for (let i = 0; i < 4; i++) {
    const wl = wheelLocal(spec, i);
    const root = new THREE.Group();
    const steer = new THREE.Group();
    const spin = new THREE.Group();
    const side = i % 2 === 0 ? -1 : 1;
    root.position.set(wl[0] + side * (wide ? 0.06 : 0.0), -spec.cgHeight, wl[2]);
    root.add(steer);
    steer.add(spin);
    const tire = new THREE.Mesh(wGeo.tire, mats.tire);
    tire.castShadow = true;
    const rim = new THREE.Mesh(wGeo.rim, mats.rim);
    rim.castShadow = true;
    spin.add(tire, rim);
    if (wGeo.wall) spin.add(new THREE.Mesh(wGeo.wall, S.whitewall));
    const disc = new THREE.Mesh(wGeo.disc, S.disc);
    spin.add(disc);
    const cal = new THREE.Mesh(wGeo.caliper, mats.caliper);
    steer.add(cal); // calipers don't spin
    if (side < 0) { spin.scale.x = -1; cal.scale.x = -1; }
    group.add(root);
    wheels.push({ root, steer, spin, baseY: -spec.cgHeight, front: i < 2 });
  }

  const bodyLocal = (x: number, y: number, z: number) => new THREE.Vector3(x, y + body.position.y, z + body.position.z);
  const model: CarModel = {
    group, body, wheels, mats, steeringWheel, underglow, shadow,
    exhausts: exhausts.map((e) => bodyLocal(e.x, e.y, e.z)),
    headlightPos: headlightPos.map((h) => bodyLocal(h.x, h.y, h.z)),
    driverEye: bodyLocal(driverX, Math.min(floorY + 0.9, H - 0.2), seatZ + 0.1),
    hoodEye: bodyLocal(0, cowl.yc + 0.16, sh.zc - 0.1),
    dims: { length: L, width: W, height: H },
    dispose() {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry && !isWheelGeo(m.geometry)) m.geometry.dispose();
      });
      for (const k of ['paint', 'accent', 'glass', 'rim', 'head', 'tail', 'indicator', 'reverse', 'caliper', 'glow'] as const) mats[k].dispose();
      plateMat.dispose();
      plateTex.dispose();
      grilleMat.dispose();
      intakeMat?.dispose();
      dsTrim.dispose();
    },
  };
  return model;
}

export const isWheelGeo = (g: THREE.BufferGeometry) => {
  for (const w of wheelCache.values()) if (g === w.tire || g === w.rim || g === w.disc || g === w.caliper || g === w.wall) return true;
  for (const f of fitCache.values()) if (g === f) return true;
  return knobbed.has(g);
};

const lodCache = new Map<string, THREE.BufferGeometry>();

/**
 * A cheap single-mesh car for parked traffic and distant LODs: the same body surfacing at low
 * resolution with vertex colours (paint = white for instance tinting, glass, tyres, lamps).
 */
export function lowDetailCarGeometry(L = 4.5, W = 1.8, H = 1.42, bodyStyle: BodyStyle = 'sedan', wr = 0.32, wb = L * 0.6): THREE.BufferGeometry {
  const key = [L, W, H, bodyStyle, wr, wb].join('|');
  const hit = lodCache.get(key);
  if (hit) return hit;
  const sh = buildShell({ L, W, H, wb, wr, track: W - 0.24, body: bodyStyle }, 'low');
  const parts: THREE.BufferGeometry[] = [];
  const colored = (g: THREE.BufferGeometry, col: (group: number) => [number, number, number]) => {
    const src = g.index ? g.toNonIndexed() : g.clone();
    const n = src.attributes.position.count;
    const cols = new Float32Array(n * 3);
    const groups = g.groups.length ? g.groups : [{ start: 0, count: n, materialIndex: 0 }];
    for (const gr of groups) { const cc = col(gr.materialIndex ?? 0); for (let i = gr.start; i < gr.start + gr.count && i < n; i++) cols.set(cc, i * 3); }
    src.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    src.deleteAttribute('uv');
    src.clearGroups();
    parts.push(src);
  };
  colored(sh.geometry, (m) => (m === 0 ? [1, 1, 1] : [0.045, 0.055, 0.07]));
  const sx0 = W / 2 - 0.1;
  for (const az of [sh.fAxle, sh.rAxle]) for (const sx of [-1, 1]) {
    const w = new THREE.CylinderGeometry(wr, wr, 0.22, 10);
    w.rotateZ(Math.PI / 2);
    w.translate(sx * sx0, wr, az);
    colored(w, () => [0.035, 0.035, 0.04]);
    const hub = new THREE.CylinderGeometry(wr * 0.6, wr * 0.6, 0.23, 8);
    hub.rotateZ(Math.PI / 2);
    hub.translate(sx * (sx0 + 0.005), wr, az);
    colored(hub, () => [0.45, 0.46, 0.48]);
  }
  colored(box(W - 0.5, 0.2, L - 0.6, 0, sh.sill + 0.06, (sh.zf + sh.zr) / 2), () => [0.02, 0.02, 0.02]);
  const nose = sh.section(sh.zf + 0.2), tail = sh.section(sh.zr - 0.2);
  for (const sx of [-1, 1]) {
    colored(box(W * 0.24, 0.1, 0.06, sx * W * 0.3, nose.ys * 0.82, sh.zf + 0.035), () => [1.5, 1.45, 1.3]);
    colored(box(W * 0.24, 0.09, 0.06, sx * W * 0.32, tail.ys - 0.1, sh.zr - 0.03), () => [0.75, 0.03, 0.03]);
  }
  const geo = mergeGeometries(parts);
  lodCache.set(key, geo);
  return geo;
}
