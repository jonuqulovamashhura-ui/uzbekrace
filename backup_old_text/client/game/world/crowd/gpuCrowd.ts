// GPU crowd: every pedestrian beyond the near ring is drawn by one instanced draw per character
// and level of detail, skinned in the vertex shader from the character's bone-matrix texture
// (retarget.ts). Per instance the CPU writes only a pose (position, heading, scale), two
// animation rows with a blend weight, and clothing and hair tints: no per-bone work on the CPU.
//
// The previous frame's pose and rows are kept too, so the velocity buffer (TAA, motion blur)
// sees walking people move instead of smearing them.

import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Fn, attribute, textureLoad, ivec2, int, vec3, vec4, cos, sin, positionGeometry, normalGeometry,
  positionPrevious, normalLocal, texture, uv, mix, vertexColor, varying, step,
} from 'three/tsl';
import type { N } from '../../rendering/tsl';

export interface CharacterLook {
  albedo: THREE.Texture;
  normal: THREE.Texture | null;
  bones: THREE.DataTexture;
}

/**
 * Shared surface for every crowd and near character: albedo atlas, tangent-space normal atlas,
 * vertex masks (r roughness, g skin, b cloth: 1 top, 0.5 bottom, a hair) and per-instance tints.
 */
export function characterMaterial(look: CharacterLook, tint: N, lower: N, hair: N): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ alphaTest: 0.5, side: THREE.DoubleSide, roughness: 1, metalness: 0 });
  const mask = vertexColor() as N;
  const tex = texture(look.albedo, uv()) as N;
  // Cloth is recoloured by luminance (folds, seams and prints survive): tops (mask b = 1) and
  // bottoms (b = 0.5) each take their own colour. Hair keeps its strands but takes the hair colour.
  const lum = tex.rgb.dot(vec3(0.299, 0.587, 0.114));
  const want = mix(lower, tint, step(0.75, mask.b)) as N;
  const cloth = mix(tex.rgb, want.rgb.mul(lum.mul(2.6).min(1.7)), step(0.25, mask.b).mul(want.a));
  const hairCol = mix(cloth, lum.mul(hair.rgb).mul(2.2), mask.a.mul(hair.a));
  m.colorNode = vec4(hairCol, tex.a);
  m.roughnessNode = mask.r;
  if (look.normal) { m.normalMap = look.normal; m.normalScale = new THREE.Vector2(1, -1); }
  return m;
}

/** One instanced draw: a character at one level of detail. */
export class CrowdBatch {
  readonly mesh: THREE.Mesh;
  readonly capacity: number;
  readonly bones: number;
  count = 0;
  /** Per instance, 28 floats: pose, anim, previous pose, previous anim, top, bottom and hair tints. */
  private readonly data: Float32Array;
  private readonly buffer: THREE.InstancedInterleavedBuffer;

  constructor(source: THREE.BufferGeometry, look: CharacterLook, bones: number, capacity: number, shadows: boolean) {
    this.capacity = capacity;
    const g = new THREE.InstancedBufferGeometry();
    for (const k of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight', 'color']) {
      const a = source.getAttribute(k);
      if (a) g.setAttribute(k, a);
    }
    g.setIndex(source.getIndex());
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    // One interleaved instance buffer: WebGPU allows only 8 vertex buffers, and the mesh uses 6.
    this.data = new Float32Array(capacity * 28);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, 28);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    ['iPose', 'iAnim', 'iPosePrev', 'iAnimPrev', 'iTint', 'iLower', 'iHair'].forEach((k, i) => g.setAttribute(k, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    g.instanceCount = 0;

    const tint = varying(attribute('iTint', 'vec4')) as N;
    const lower = varying(attribute('iLower', 'vec4')) as N;
    const hair = varying(attribute('iHair', 'vec4')) as N;
    const mat = characterMaterial(look, tint, lower, hair);
    const tex = look.bones;
    const skinIndex = attribute('skinIndex', 'uvec4') as N;
    const skinWeight = attribute('skinWeight', 'vec4') as N;

    /** Rows 0..2 of the skinning matrix of `bone` at texture row `row`. */
    const boneRows = (bone: N, row: N) => {
      const x = int(bone).mul(3);
      return [0, 1, 2].map((k) => textureLoad(tex, ivec2(x.add(k), row)) as N);
    };
    /** Blended 3x4 skinning matrix (three rows) for the vertex's four bones and two rows. */
    const skinRows = (rowA: N, rowB: N, blend: N) => {
      const acc = [vec4(0), vec4(0), vec4(0)] as N[];
      for (let k = 0; k < 4; k++) {
        const b = skinIndex.element(k), w = skinWeight.element(k);
        const a = boneRows(b, rowA), c = boneRows(b, rowB);
        for (let r = 0; r < 3; r++) acc[r] = acc[r].add(mix(a[r], c[r], blend).mul(w));
      }
      return acc;
    };
    const place = (p: N, pose: N, scale: N) => {
      const c = cos(pose.w), s = sin(pose.w);
      // Heading about +y: the characters face +z at heading 0.
      return vec3(p.x.mul(c).add(p.z.mul(s)), p.y, p.z.mul(c).sub(p.x.mul(s))).mul(scale).add(pose.xyz);
    };

    const skinFn = (builder: { needsPreviousData(): boolean }) => {
      const pose = attribute('iPose', 'vec4') as N, anim = attribute('iAnim', 'vec4') as N;
      const rows = skinRows(int(anim.x), int(anim.y), anim.z);
      const p = vec4(positionGeometry, 1) as N;
      const skinned = vec3(rows[0].dot(p), rows[1].dot(p), rows[2].dot(p));
      const n = normalGeometry as N;
      const sn = vec3(rows[0].xyz.dot(n), rows[1].xyz.dot(n), rows[2].xyz.dot(n)) as N;
      const c = cos(pose.w), s = sin(pose.w);
      normalLocal.assign(vec3(sn.x.mul(c).add(sn.z.mul(s)), sn.y, sn.z.mul(c).sub(sn.x.mul(s))));
      if (builder.needsPreviousData()) {
        const pp = attribute('iPosePrev', 'vec4') as N, pa = attribute('iAnimPrev', 'vec4') as N;
        const pr = skinRows(int(pa.x), int(pa.y), pa.z);
        (positionPrevious as N).assign(place(vec3(pr[0].dot(p), pr[1].dot(p), pr[2].dot(p)), pp, pa.w));
      }
      return place(skinned, pose, anim.w);
    };
    mat.positionNode = (Fn as N)(skinFn)();
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = shadows;
    this.mesh.receiveShadow = true;
    this.mesh.name = 'crowd';
    this.bones = bones;
  }

  /** Writes instance `i`. Rows are absolute texture rows; `blend` mixes row A (0) into row B (1). */
  set(i: number, x: number, y: number, z: number, heading: number, rowA: number, rowB: number, blend: number, scale: number, tint: ArrayLike<number>, lower: ArrayLike<number>, hair: ArrayLike<number>, prev: { x: number; y: number; z: number; heading: number; rowA: number; rowB: number; blend: number }) {
    const D = this.data, o = i * 28;
    D[o] = x; D[o + 1] = y; D[o + 2] = z; D[o + 3] = heading;
    D[o + 4] = rowA; D[o + 5] = rowB; D[o + 6] = blend; D[o + 7] = scale;
    D[o + 8] = prev.x; D[o + 9] = prev.y; D[o + 10] = prev.z; D[o + 11] = prev.heading;
    D[o + 12] = prev.rowA; D[o + 13] = prev.rowB; D[o + 14] = prev.blend; D[o + 15] = scale;
    D[o + 16] = tint[0]; D[o + 17] = tint[1]; D[o + 18] = tint[2]; D[o + 19] = tint[3];
    D[o + 20] = lower[0]; D[o + 21] = lower[1]; D[o + 22] = lower[2]; D[o + 23] = lower[3];
    D[o + 24] = hair[0]; D[o + 25] = hair[1]; D[o + 26] = hair[2]; D[o + 27] = hair[3];
  }

  commit(count: number) {
    this.count = count;
    const g = this.mesh.geometry as THREE.InstancedBufferGeometry;
    g.instanceCount = count;
    this.mesh.visible = count > 0;
    if (!count) return;
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, count * 28);
    this.buffer.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
