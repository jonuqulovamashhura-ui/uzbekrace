// Automotive paint and glass as node materials (TSL).
//
// The body material is layered the way real paint is: a base coat (solid colour, or metallic or
// pearl pigment with flakes that glint individually close up), a clear coat on top with its own
// smooth normal (the reflections stay sharp while the flakes sparkle underneath), stripes and
// livery painted in body space, and the weather on top: road grime that builds up low on the body
// and behind the wheels, and in the rain water beading on the clear coat. The importer's lamp
// masks drive the lamp glow (head, tail, indicator, reverse) from the lamp uniforms.

import * as THREE from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  Fn, uniform, texture, attribute, varying, positionLocal, normalView, normalLocal, modelNormalMatrix, vec2, vec3, vec4, float, mix, smoothstep, step,
  abs, max, min, fract, floor, length, fwidth, dot, normalize, luminance, uv, select, sin, time, positionView, materialColor, clamp,
  materialRoughness, materialMetalness, materialClearcoat, materialClearcoatRoughness,
} from 'three/tsl';
import { keepSceneTargets, h21, vnoise, type N } from '../rendering/tsl';

export const FINISH: Record<string, { roughness: number; metalness: number; clearcoat: number; ccr: number; iridescence?: number; flake: number }> = {
  gloss: { roughness: 0.42, metalness: 0.0, clearcoat: 1, ccr: 0.03, flake: 0 },
  metallic: { roughness: 0.32, metalness: 0.55, clearcoat: 1, ccr: 0.04, flake: 1 },
  matte: { roughness: 0.72, metalness: 0.05, clearcoat: 0, ccr: 0.5, flake: 0 },
  pearl: { roughness: 0.3, metalness: 0.3, clearcoat: 1, ccr: 0.04, iridescence: 0.7, flake: 0.6 },
  chrome: { roughness: 0.06, metalness: 1, clearcoat: 0.3, ccr: 0.05, flake: 0 },
};

/** Weather on every car body: wetness (0..1) and how dirty the roads make cars (0..1). */
export const CAR_WEATHER = { wet: uniform(0), grime: uniform(0.25) };

/** Uniforms one car's body levels share (uniform nodes: `.value` is live). */
export interface BodyUniforms {
  uMask: N; // texture node
  uLamps: N; // vec4: head, tail, indicator, reverse
  uSec: N; // color
  uMode: N; // float: 0 none, 1 stripes, 2 side stripe, 3 livery
  uDims: N; // vec4: half width, height, front z, rear z
  uLampBox: N; // vec4: drawn lamps |x| in, out, y bottom, top (all 0: none)
  uLampZ: N; // vec2
  uDamage: N; // float 0..1
}

export function bodyUniforms(mask: THREE.Texture, decalMode: number, sec: string, dims: THREE.Vector4, lampBox: THREE.Vector4, lampZ: THREE.Vector2): BodyUniforms {
  return {
    uMask: texture(mask) as N, uLamps: uniform(new THREE.Vector4(0, 0.35, 0, 0)) as N, uSec: uniform(new THREE.Color(sec)) as N, uMode: uniform(decalMode) as N,
    uDims: uniform(dims) as N, uLampBox: uniform(lampBox) as N, uLampZ: uniform(lampZ) as N, uDamage: uniform(0) as N,
  };
}

/**
 * The body material: base texture alpha (or vertex alpha on the low level) says where the paint is.
 * Paint takes the player's colour and finish; everything else (trim, grilles, lamps, chrome) keeps
 * the source colour with its own roughness.
 */
export function bodyMaterial(base: THREE.Texture | null, finish: string, primary: string, u: BodyUniforms, mode: 'texture' | 'vertex' | 'solid') {
  const f = FINISH[finish] ?? FINISH.gloss;
  const m = new MeshPhysicalNodeMaterial({
    color: primary, roughness: f.roughness, metalness: f.metalness, clearcoat: f.clearcoat, clearcoatRoughness: f.ccr,
    side: THREE.DoubleSide, map: mode === 'texture' ? base : null,
  });
  if (f.iridescence) { m.iridescence = f.iridescence; m.iridescenceIOR = 1.7; m.iridescenceThicknessRange = [180, 520]; }
  m.userData.baseRoughness = m.roughness;
  const obj = varying(positionLocal) as N;
  const frontN = varying(normalize(modelNormalMatrix.mul(vec3(0, 0, -1)))) as N;
  const baseT0: N = mode === 'solid' ? vec4(0.86, 0.86, 0.86, 1) : mode === 'vertex' ? (attribute('color', 'vec4') as N) : (texture(base!, uv()) as N);
  const mask0: N = mode === 'solid' ? vec3(0) : mode === 'vertex' ? (varying(attribute('_mask', 'vec4')) as N).rgb : (u.uMask.sample(uv()) as N).rgb;

  // ---- drawn lamps (generated bodies): a reflector behind horizontal lens flutes, an amber
  // indicator outboard, drawn in body space so the edges stay sharp at any distance.
  const ax = abs(obj.x);
  const lo = u.uLampBox.xz, hi = u.uLampBox.yw;
  const c = lo.add(hi).mul(0.5), hb = hi.sub(lo).mul(0.5).add(0.005);
  const q = abs(vec2(ax, obj.y).sub(c)).sub(hb).add(0.01);
  const sd = length(max(q, 0)).add(min(max(q.x, q.y), 0)).sub(0.01);
  const aaw = max(fwidth(sd), 1e-4);
  const ay = max(fwidth(obj.y), 1e-4), axw = max(fwidth(ax), 1e-4);
  const drawnK = float(1).sub(smoothstep(aaw.negate(), aaw, sd)).mul(step(u.uLampZ.x.sub(0.03), obj.z)).mul(step(obj.z, u.uLampZ.y.add(0.4))).mul(step(0.0001, u.uLampBox.y)).toVar() as N;
  const flF = abs(fract(obj.y.sub(lo.y).div(0.012)).sub(0.5)).mul(0.012);
  const flute = float(1).sub(smoothstep(ay.negate().add(0.0012), ay.add(0.0012), flF));
  const dx = ax.sub(mix(lo.x, hi.x, 0.72));
  const amber = smoothstep(axw.negate(), axw, dx.sub(0.0025));
  const divider = float(1).sub(smoothstep(axw.negate().add(0.0025), axw.add(0.0025), abs(dx)));
  const bezel = float(1).sub(smoothstep(aaw.negate().sub(0.006), aaw.sub(0.006), sd));
  const lens0 = mix(vec3(0.7, 0.7, 0.68), vec3(0.24), flute.mul(float(1).sub(amber)));
  const lens1 = mix(lens0, vec3(0.86, 0.27, 0.015), amber);
  const lens = mix(vec3(0.015), lens1, bezel.mul(float(1).sub(divider)));
  const baseT = vec4(mix(baseT0.rgb, lens, drawnK), baseT0.a.mul(float(1).sub(drawnK))).toVar() as N;
  const maskK = vec3(mask0.r, max(mask0.g, drawnK), mask0.b).toVar() as N;

  const paintK = smoothstep(0.2, 0.6, baseT.a).toVar() as N;
  const lum = luminance(baseT.rgb);
  const sat = max(baseT.r, max(baseT.g, baseT.b)).sub(min(baseT.r, min(baseT.g, baseT.b)));
  // Chrome only where the importer is sure there is no paint.
  const chromeK = float(1).sub(smoothstep(0.03, 0.15, baseT.a)).mul(smoothstep(0.32, 0.55, lum)).mul(float(1).sub(smoothstep(0.06, 0.16, sat))).mul(float(1).sub(maskK.g));
  const tEnd = obj.z.sub(u.uDims.z).div(u.uDims.w.sub(u.uDims.z));
  const frontEnd = float(1).sub(smoothstep(0.14, 0.22, tEnd)), rearEnd = smoothstep(0.78, 0.86, tEnd);
  const lampK = max(maskK.g.mul(frontEnd), maskK.r.mul(rearEnd)).mul(float(1).sub(paintK)).toVar() as N;
  const reflK = lampK.mul(smoothstep(0.08, 0.35, lum));

  // ---- stripes and livery in body space
  const yy = obj.y.div(u.uDims.y);
  const stripes = step(0.1, ax).mul(step(ax, 0.27)).mul(step(u.uDims.y.mul(0.5), obj.y));
  const side = step(u.uDims.x.mul(0.8), ax).mul(step(0.36, yy)).mul(step(yy, 0.42));
  const tt = obj.z.sub(u.uDims.z).div(u.uDims.w.sub(u.uDims.z));
  const fr = fract(tt.mul(2).add(obj.y.mul(0.9)));
  const livery = max(side, step(0.2, fr).mul(step(fr, 0.38)).mul(step(u.uDims.x.mul(0.78), ax)).mul(step(obj.y, u.uDims.y.mul(0.6))));
  const dk = select(u.uMode.equal(1), stripes, select(u.uMode.equal(2), side, select(u.uMode.equal(3), livery, float(0))));

  // ---- grime: road film low on the body and in the wake of each wheel, a little more on the sills.
  const grimeMask = Fn(() => {
    const low = smoothstep(u.uDims.y.mul(0.42), u.uDims.y.mul(0.05), obj.y);
    const n = vnoise(obj.xz.mul(vec2(9, 3))).mul(0.6).add(vnoise(obj.yz.mul(23)).mul(0.4));
    return low.mul(smoothstep(0.25, 0.75, n.add(CAR_WEATHER.grime.mul(0.5)))).mul(CAR_WEATHER.grime);
  })().toVar() as N;

  // ---- metallic flake: tiny facets on a ~0.4 mm grid tilted at random, faded out with distance.
  const flakeCell: N = floor(obj.mul(2600));
  const flakeN = vec3(h21(flakeCell.xy).sub(0.5), h21(flakeCell.yz.add(3.1)).sub(0.5), h21(flakeCell.xz.add(7.7)).sub(0.5));
  const flakeFade = smoothstep(0.004, 0.0004, max(fwidth(obj.x), fwidth(obj.y))).mul(f.flake).mul(paintK);

  // ---- rain on the clear coat: beads on top surfaces, streaks running down the sides.
  const beads = Fn(() => {
    const top = smoothstep(0.3, 0.8, normalLocal.y);
    const p = obj.xz.mul(38);
    const cell = floor(p);
    const o = vec2(h21(cell), h21(cell.add(5.3))).mul(0.7).add(0.15);
    const d = length(fract(p).sub(o));
    const r = h21(cell.add(9.1)).mul(0.22).add(0.08);
    const bead = smoothstep(r, r.mul(0.4), d).mul(step(0.35, h21(cell.add(2.2))));
    const s = vec2(obj.x.add(obj.z).mul(60), obj.y.mul(4).add(time.mul(0.7)));
    const sc = floor(s);
    const streak = smoothstep(0.42, 0.5, abs(fract(s.x).sub(0.5)).oneMinus()).mul(step(0.7, h21(vec2(sc.x, 1)))).mul(smoothstep(0.2, 0.8, vnoise(vec2(sc.x, s.y))));
    return max(bead.mul(top), streak.mul(float(1).sub(top)).mul(0.6)).mul(CAR_WEATHER.wet).mul(paintK);
  })().toVar() as N;

  m.colorNode = Fn(() => {
    const paint0 = materialColor.rgb.mul(baseT.rgb).div(0.86);
    const paint = mix(paint0, u.uSec.mul(baseT.rgb).div(0.86), dk);
    const col = mix(baseT.rgb, paint, paintK);
    const grime = mix(col, vec3(0.16, 0.14, 0.12), grimeMask.mul(0.55));
    // Water darkens the grime and the paint very slightly.
    return vec4(mix(grime, grime.mul(0.9), CAR_WEATHER.wet.mul(0.3)), 1);
  })();
  const rough = mix(mix(mix(mix(0.5, 0.16, chromeK), materialRoughness, paintK), 0.05, lampK), 0.2, drawnK);
  // materialRoughness is live: CarView dulls the paint with damage by raising material.roughness.
  m.roughnessNode = clamp(rough.add(grimeMask.mul(0.35)), 0.03, 1);
  m.metalnessNode = mix(mix(mix(0.08, 0.92, chromeK), materialMetalness, paintK), 0, lampK).add(reflK.mul(mix(0.95, 0.45, drawnK))).mul(float(1).sub(grimeMask.mul(0.6)));
  // Base normal: flakes, and the flat lens of a drawn lamp.
  m.normalNode = normalize(mix(normalView.add(flakeN.mul(flakeFade).mul(0.9)), frontN, drawnK));
  // Clear coat: smooth over the flakes, dulled by grime and damage, rippled by water beads.
  m.clearcoatNode = materialClearcoat.mul(paintK).mul(float(1).sub(grimeMask.mul(0.7)));
  m.clearcoatRoughnessNode = clamp(materialClearcoatRoughness.add(grimeMask.mul(0.3)).add(beads.mul(0.06)), 0.02, 1);
  m.clearcoatNormalNode = normalize(normalView.add(vec3(sin(obj.x.mul(420)), sin(obj.z.mul(390)), 0).mul(beads).mul(0.35)));
  if (f.iridescence) m.iridescenceNode = float(f.iridescence).mul(paintK);

  // ---- lamps glow only at their own end of the car
  const lensTint = smoothstep(0.3, 0.55, sat.div(max(max(baseT.r, max(baseT.g, baseT.b)), 0.02))).mul(smoothstep(0.02, 0.06, lum));
  m.emissiveNode = Fn(() => {
    const head = maskK.g.mul(frontEnd).mul(u.uLamps.x).mul(mix(smoothstep(0.08, 0.35, lum).mul(0.45).add(0.12).mul(vec3(1, 0.94, 0.84)), baseT.rgb.mul(0.2), lensTint));
    const tail = maskK.r.mul(rearEnd).mul(u.uLamps.y.add(u.uLamps.w.mul(0.6))).mul(smoothstep(0.01, 0.1, lum).mul(0.85).add(0.15)).mul(vec3(1, 0.05, 0.025));
    const ind = maskK.g.mul(max(frontEnd, rearEnd)).mul(u.uLamps.z).mul(vec3(1, 0.45, 0.02)).mul(0.4);
    return head.add(tail).add(ind);
  })();
  void positionView; void dot;
  m.name = 'paint';
  return m;
}

/** Simple painted body (procedural cars): physical paint with stripes and livery in object space. */
export function decalPaint(m: MeshPhysicalNodeMaterial, mode: number, secondary: string, dims: THREE.Vector4) {
  const obj = varying(positionLocal) as N;
  const sec = uniform(new THREE.Color(secondary));
  const d = uniform(dims) as N;
  const ax = abs(obj.x);
  const yy = obj.y.div(d.y);
  let k: N = float(0);
  if (mode === 1) k = step(0.1, ax).mul(step(ax, 0.27)).mul(step(d.y.mul(0.42), obj.y));
  if (mode === 2 || mode === 3) k = step(d.x.mul(0.8), ax).mul(step(0.3, yy)).mul(step(yy, 0.36));
  if (mode === 3) {
    const t = obj.z.sub(d.z).div(d.w.sub(d.z));
    const fr = fract(t.mul(2).add(obj.y.mul(0.9)));
    k = max(k, step(0.2, fr).mul(step(fr, 0.38)).mul(step(d.x.mul(0.78), ax)).mul(step(obj.y, d.y.mul(0.58))));
  }
  m.colorNode = vec4(mix(materialColor.rgb, sec, k), 1);
  return m;
}

/**
 * Car glass. A smooth windscreen mirrors the moon as one tiny, very bright point, which the night
 * bloom would spread into a lamp-sized blob: what the glass can add is capped. In the rain, drops
 * bead on the glass and run back with speed.
 */
export function glassMaterial(color: number, opacity: number) {
  const g = keepSceneTargets(new MeshPhysicalNodeMaterial({ color, roughness: 0.03, metalness: 0, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, specularIntensity: 1, envMapIntensity: 1.3 }));
  const obj = varying(positionLocal) as N;
  const drops = Fn(() => {
    const p = vec2(obj.x.add(obj.y.mul(0.3)), obj.z.add(obj.y)).mul(55);
    const cell = floor(p);
    const o = vec2(h21(cell), h21(cell.add(3.7))).mul(0.6).add(0.2);
    const dd = length(fract(p).sub(o));
    return smoothstep(0.32, 0.12, dd).mul(step(0.45, h21(cell.add(1.3)))).mul(CAR_WEATHER.wet);
  })().toVar() as N;
  g.roughnessNode = float(0.03).add(drops.mul(0.12));
  g.normalNode = normalize(normalView.add(vec3(sin(obj.x.mul(500)), sin(obj.z.mul(470)), 0).mul(drops).mul(0.4)));
  const setupOutput = g.setupOutput.bind(g);
  g.setupOutput = (builder: never, out: N) => setupOutput(builder, vec4(min(out.rgb, 1.6), out.a) as never);
  g.name = 'glass';
  return g;
}
