// Ground surfacing shared by roads, pavements and terrain: a node material (TSL) with world-space
// procedural detail (so it never repeats or stretches) and with wetness. When it rains surfaces
// darken, turn glossy and collect near-mirror puddles in the low-frequency hollows; raindrops
// ripple the puddles, and the screen-space reflection pass (High and up) mirrors the street in them.

import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Fn, uniform, texture, vec2, vec3, vec4, float, positionWorld, fwidth, max, min, smoothstep, step, mix, floor, fract, length, clamp,
  materialNormal, cameraViewMatrix, materialColor, materialOpacity, materialRoughness, time, normalize, sin,
} from 'three/tsl';
import { h21, vnoise, fbm, ScaledEnvLighting, type N } from '../rendering/tsl';

export type GroundKind = 'asphalt' | 'paving' | 'terrain' | 'concrete';

export interface GroundUniforms { wet: { value: number } }

const BLANK = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
BLANK.needsUpdate = true;

/**
 * Optional photographic detail per surface kind (a tiling albedo plus maps derived from it).
 * Off by default; client/game/assets switches it on when a file has loaded, and every material of
 * that kind picks it up through these shared uniform nodes.
 */
const TEX: Record<GroundKind, { map: N; derived: N; on: N; scale: N; mean: N }> = {} as never;
for (const k of ['asphalt', 'paving', 'terrain', 'concrete'] as GroundKind[]) {
  TEX[k] = { map: texture(BLANK) as N, derived: texture(BLANK) as N, on: uniform(0) as N, scale: uniform(0.2) as N, mean: uniform(0.5) as N };
}

export function setGroundTexture(kind: GroundKind, map: THREE.Texture | null, derived: THREE.Texture | null, metres = 5, mean = 0.5) {
  const t = TEX[kind];
  t.map.value = map ?? BLANK;
  t.derived.value = derived ?? BLANK;
  t.scale.value = 1 / metres;
  t.mean.value = mean;
  t.on.value = map && derived ? 1 : 0;
}

/** One wetness uniform for the whole city (shared by every ground material). */
const WET = uniform(0) as N;

export type GroundParams = THREE.MeshStandardMaterialParameters;

/**
 * @param params standard material parameters (map, colour, roughness, polygon offset…)
 * @param kind which surface detail to draw
 * @param uniforms shared wetness value (one object for the whole city)
 * @param puddles how readily the surface pools water (0 none .. 1 road)
 */
export function groundMaterial(params: GroundParams, kind: GroundKind, uniforms: GroundUniforms, puddles = 1): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial(params);
  // The city's wetness object drives the shared uniform node.
  Object.defineProperty(uniforms.wet, 'value', { get: () => WET.value, set: (v: number) => { WET.value = v; }, configurable: true });
  const tx = TEX[kind];
  const w = positionWorld.xz;
  const px = max(fwidth(w.x), fwidth(w.y));
  const near = smoothstep(0.12, 0.015, px);
  const mid = smoothstep(1.6, 0.2, px);
  const terrain = kind === 'terrain';

  /** Procedural detail: returns (colour multiplier rgb, roughness offset) for each kind. */
  const detail = Fn(() => {
    const col = vec3(1).toVar();
    const rough = float(0).toVar();
    if (kind === 'asphalt') {
      // Aggregate: fine stone chips, visible close up and averaged away at distance.
      const chips = h21(floor(w.mul(55))).mul(0.6).add(h21(floor(w.mul(21))).mul(0.4));
      col.mulAssign(mix(1, chips.mul(0.42).add(0.8), near));
      // Decades of patching: large panels of slightly different tar.
      const cell = w.div(vec2(9, 14));
      const pc = floor(cell), pq = fract(cell);
      const pr = h21(pc);
      const repair = step(0.78, pr).mul(step(0.15, pq.x)).mul(step(pq.x, h21(pc.add(1)).mul(0.6).add(0.2))).mul(step(0.1, pq.y)).mul(step(pq.y, h21(pc.add(2)).mul(0.6).add(0.3)));
      col.mulAssign(mix(1, h21(pc.add(3)).mul(0.22).add(0.72), repair.mul(mid)));
      // Broad tonal drift, tyre polish and oil drips.
      col.mulAssign(fbm(w.mul(0.06)).mul(0.3).add(0.86));
      const oil = smoothstep(0.7, 0.82, vnoise(w.mul(0.9))).mul(smoothstep(0.55, 0.7, vnoise(w.mul(0.13).add(40))));
      col.mulAssign(float(1).sub(oil.mul(0.45).mul(mid)));
      rough.assign(oil.mul(mid).mul(-0.04));
      // Cast-iron manhole and inspection covers.
      const mc = floor(w.div(34));
      const mp = vec2(h21(mc.add(5)), h21(mc.add(9))).mul(0.7).add(0.15).mul(34);
      const local = fract(w.div(34)).mul(34).sub(mp);
      const md = length(local);
      const cover = float(1).sub(smoothstep(0.33, 0.35, md)).mul(step(0.4, h21(mc.add(2)))).mul(mid);
      const grid = fract(local.mul(9));
      const tread = step(0.28, grid.x).mul(step(0.28, grid.y));
      const rim = float(1).sub(smoothstep(0.27, 0.29, md).mul(float(1).sub(smoothstep(0.3, 0.31, md))).mul(0.5));
      const iron = vec3(0.1, 0.095, 0.09).mul(tread.mul(near).mul(0.5).add(0.75)).mul(rim);
      // Iron replaces the asphalt colour: expressed as a multiplier against the base.
      col.assign(mix(col, iron.div(max(materialColor.rgb, vec3(0.02))), cover));
      rough.assign(mix(rough, -0.35, cover));
    } else if (kind === 'paving') {
      col.mulAssign(fbm(w.mul(0.09)).mul(0.3).add(0.82));
      col.mulAssign(mix(1, h21(floor(w.mul(30))).mul(0.2).add(0.9), near));
      const gum = smoothstep(0.86, 0.9, vnoise(w.mul(3.1))).mul(smoothstep(0.5, 0.7, vnoise(w.mul(0.4))));
      col.mulAssign(float(1).sub(gum.mul(0.3).mul(near)));
    } else if (kind === 'concrete') {
      col.mulAssign(fbm(w.mul(0.12)).mul(0.3).add(0.84));
      col.mulAssign(mix(1, h21(floor(w.mul(24))).mul(0.16).add(0.92), near));
    } else {
      // Meadow: broad patches of longer and drier grass, then blades and clover close up.
      const broad = fbm(w.mul(0.035));
      const mid2 = fbm(w.mul(0.35).add(9));
      col.mulAssign(broad.mul(0.5).add(0.74).mul(mix(1, mid2.mul(0.36).add(0.82), mid)));
      const blades = h21(floor(w.mul(vec2(31, 17)))).mul(0.5).add(h21(floor(w.mul(vec2(19, 33)))).mul(0.5));
      col.mulAssign(mix(1, blades.mul(0.44).add(0.78), near));
      col.mulAssign(mix(vec3(1), vec3(1.12, 1.05, 0.72), smoothstep(0.55, 0.75, fbm(w.mul(0.02).add(31))).mul(0.5)));
    }
    return vec4(col, rough);
  })().toVar() as N;

  // Photographic surface: two scales, the larger one rotated, so the tile never reads as a grid.
  const uvA = w.mul(tx.scale);
  const uvB = vec2(w.x.mul(0.8).add(w.y.mul(0.6)), w.x.mul(-0.6).add(w.y.mul(0.8))).mul(tx.scale).mul(0.31);
  const ta = tx.map.sample(uvA).rgb, tb = tx.map.sample(uvB).rgb;
  const tone = mix(tb, ta, kind === 'paving' ? float(1) : near.mul(0.4).add(0.35)).div(max(tx.mean, 0.02));
  const photo = mix(vec3(1), clamp(tone, 0.45, 1.75), mid.mul(tx.on));
  const dv = tx.derived.sample(uvA).rgb;
  const texN = dv.rg.mul(2).sub(1).mul(mid).mul(tx.on);
  const texRough = dv.b.sub(0.5).mul(0.35).mul(mid).mul(tx.on);

  // Water: hollows fill first, and everything darkens as it soaks.
  const hollow = smoothstep(0.52, 0.68, fbm(w.mul(0.11).add(5))).mul(puddles);
  const puddle = WET.mul(hollow).mul(smoothstep(0.25, 0.9, WET)).toVar() as N;
  const wetK = WET.mul(hollow.mul(0.45).add(0.55)).toVar() as N;
  const envK = mix(mix(0.5, 0.3, WET), 0.85, puddle);

  mat.colorNode = Fn(() => {
    const c = materialColor.rgb.mul(detail.rgb).mul(photo);
    return vec4(c.mul(mix(1, terrain ? 0.72 : 0.36, wetK)), materialOpacity);
  })();
  mat.roughnessNode = Fn(() => {
    const r = clamp(materialRoughness.add(detail.a).add(texRough), 0.04, 1);
    const r2 = mix(r, terrain ? 0.55 : 0.2, wetK.mul(terrain ? 0.5 : 0.85));
    // Standing water is glossy but never a perfect mirror: raindrops keep breaking it up.
    return mix(r2, 0.06, puddle);
  })();
  mat.normalNode = Fn(() => {
    const n0 = materialNormal;
    const n1 = normalize(n0.add(cameraViewMatrix.mul(vec4(texN.x, 0, texN.y, 0)).xyz.mul(0.55)));
    // Rain rings on standing water: expanding ripples from drops on a jittered grid.
    const rp = w.mul(1.6);
    const cell = floor(rp);
    const f = fract(rp).sub(vec2(h21(cell), h21(cell.add(7))).mul(0.6).add(0.2));
    const t = fract(time.mul(0.9).add(h21(cell.add(3))));
    const d = length(f);
    const ring = sin(d.sub(t.mul(0.5)).mul(40)).mul(smoothstep(0.5, 0.0, d)).mul(float(1).sub(t)).mul(smoothstep(0, 0.05, t));
    const dir = f.div(max(d, 1e-3)).mul(ring).mul(0.25);
    const noise = vec2(vnoise(w.mul(3.1)).sub(0.5), vnoise(w.mul(3.1).add(21.7)).sub(0.5)).mul(0.08);
    const ripple = dir.add(noise).mul(WET);
    return normalize(mix(n1, n0, puddle.mul(0.85)).add(cameraViewMatrix.mul(vec4(ripple.x, 0, ripple.y, 0)).xyz.mul(puddle.add(wetK.mul(0.2)))));
  })();
  const k = min(envK, 1);
  (mat as unknown as { setupLightingModel: () => unknown }).setupLightingModel = () => new ScaledEnvLighting(k);
  mat.name = `ground-${kind}`;
  return mat;
}
