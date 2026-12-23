// Shared TSL (Three.js Shading Language) helpers: hashes, value noise and fbm used by the ground,
// facades, weather and crowd shaders, plus a lighting model whose environment reflections can be
// scaled per pixel. TSL compiles to WGSL on WebGPU and to GLSL on the WebGL 2 fallback.

import { PhysicalLightingModel, MRTNode, type NodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import { Fn, float, vec2, vec4, fract, sin, dot, floor, mix, output } from 'three/tsl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type N = any;

/** Hash of a 2D cell to [0, 1). */
export const h21 = Fn(([p]: [N]) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453))) as unknown as (p: unknown) => N;

/** Value noise in [0, 1). */
export const vnoise = Fn(([p]: [N]) => {
  const i: N = floor(p), f: N = fract(p);
  const u: N = f.mul(f).mul(float(3).sub(f.mul(2)));
  const a = h21(i), b = h21(i.add(vec2(1, 0))), c = h21(i.add(vec2(0, 1))), d = h21(i.add(vec2(1, 1)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}) as unknown as (p: unknown) => N;

/** Four octaves of value noise. */
export const fbm = Fn(([p0]: [N]) => {
  const p = vec2(p0).toVar();
  const s = float(0).toVar();
  let a = 0.5;
  for (let i = 0; i < 4; i++) {
    s.addAssign(vnoise(p).mul(a));
    p.assign(p.mul(2.03).add(17.1));
    a *= 0.5;
  }
  return s;
}) as unknown as (p: unknown) => N;

/**
 * Physical lighting with the environment's specular reflection scaled by a node (0..1+). Used by
 * surfaces that should reflect the sky less than a perfect PBR surface would (dry asphalt,
 * pavements), while wet patches and puddles take the full reflection.
 */
export class ScaledEnvLighting extends PhysicalLightingModel {
  constructor(private k: N, clearcoat = false) { super(clearcoat); }
  override indirectSpecular(builder: unknown) {
    const ctx = (builder as { context: { radiance: N } }).context;
    ctx.radiance.mulAssign(this.k);
    super.indirectSpecular(builder as never);
  }
}

/**
 * Transparent overlays (particles, rain, glass) must not overwrite the scene pass's extra render
 * targets (normal, velocity, metal/rough), or a smoke sprite would stamp its own velocity over the
 * whole quad and motion blur and TAA would smear blocks of the road behind it. The renderer blends
 * those targets with the material's blending (opaque materials simply overwrite them); these
 * materials write alpha 0 there, so the blend keeps what the opaque pass left.
 */
class KeepTargetsNode extends MRTNode {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override setup(builder: any) {
    // A shader built for a target without the scene's named outputs (the mirror, an environment
    // capture, or a precompile that three.js builds while another target is bound) would get an
    // empty output struct, which WGSL rejects. There the colour goes to the target's first texture.
    const textures: { name: string }[] = builder.renderer.getRenderTarget()?.textures ?? [];
    if (textures.length && !textures.some((t) => t.name in this.outputNodes)) {
      const all = this.outputNodes;
      this.outputNodes = { [textures[0].name]: all.output ?? output };
      try { return super.setup(builder); } finally { this.outputNodes = all; }
    }
    return super.setup(builder);
  }

  // three.js merges the renderer's MRT with a material's own (keepSceneTargets) into a plain
  // MRTNode, which would drop the guard above: keep it on the merged node.
  override merge(other: MRTNode): MRTNode {
    const merged = super.merge(other);
    const kept = new KeepTargetsNode(merged.outputNodes as never);
    kept.blendModes = merged.blendModes;
    kept.clearColors = merged.clearColors;
    return kept;
  }
}

/** The scene pass's MRT (colour plus normal, velocity, metal/rough), guarded like keepSceneTargets. */
export function sceneMRT(targets: Record<string, unknown>): MRTNode {
  return new KeepTargetsNode(targets as never);
}

export function keepSceneTargets<T extends NodeMaterial>(m: T): T {
  m.mrtNode = new KeepTargetsNode({ output, normal: vec4(0), velocity: vec4(0), metalrough: vec4(0) } as never);
  return m;
}
