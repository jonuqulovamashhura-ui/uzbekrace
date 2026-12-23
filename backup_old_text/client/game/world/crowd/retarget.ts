// Retargets the animation library (one skeleton, Unreal-style names) onto a character's MakeHuman
// skeleton at load time, and bakes the result twice: as three.js AnimationClips for the near,
// fully skinned characters, and as a bone-matrix texture for the GPU crowd.
//
// Each target bone gets the source bone's world rotation relative to its rest pose. For limbs that
// rotation is applied after the minimal rotation that turns the target's rest direction into the
// source's rest direction, so an A-pose character follows a T-pose library's arm angles exactly;
// differences in proportions only change bone lengths.
// The pelvis follows the source pelvis, scaled by the ratio of hip heights.
//
// Natural speed: the library's clips walk in place, so each locomotion clip's speed is measured
// from the planted foot on the retargeted skeleton (how fast the lowest foot slides backwards).
// The crowd then plays the clip at movement speed / natural speed, which keeps feet from sliding.

import * as THREE from 'three';

export const FPS = 30;

export interface TargetJoint { name: string; parent: number; head: THREE.Vector3; tail: THREE.Vector3 }

export interface BakedClip {
  name: string;
  frames: number;
  duration: number;
  loop: boolean;
  /** Local rotation per frame per bone (xyzw). */
  rot: Float32Array;
  /** Pelvis local offset from its rest position, per frame. */
  hip: Float32Array;
  /** Metres per second the clip covers at rate 1 (0 for clips in place). */
  speed: number;
  /** Row of its first frame in the bone texture. */
  row: number;
}

/** Source bone for a target bone (the library's names, case aside). */
const ALIAS: Record<string, string> = { Root: 'root', head: 'Head' };
const sourceName = (n: string) => ALIAS[n] ?? n;

const LOOPS = new Set(['idle', 'talk', 'phone', 'wait', 'shake', 'walk', 'walkFormal', 'walkCarry', 'jog', 'run', 'sit', 'sitTalk']);
/** Standing clips: the library stands in a wide, staggered ready stance; these get a relaxed one. */
const STANDING = new Set(['idle', 'talk', 'phone', 'wait', 'shake', 'nod', 'press']);
const MOVES = new Set(['walk', 'walkFormal', 'walkCarry', 'jog', 'run']);

const q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), v = new THREE.Vector3(), v2 = new THREE.Vector3();
const Y = new THREE.Vector3(0, 1, 0);
/** Bones whose direction is matched (arms, hands, fingers, legs, feet). */
const LIMB = /^(clavicle|upperarm|lowerarm|hand|thumb|index|middle|ring|pinky|thigh|calf|foot|ball)/;

export function retarget(source: THREE.Object3D, clips: THREE.AnimationClip[], joints: TargetJoint[]): BakedClip[] {
  const nodes = new Map<string, THREE.Object3D>();
  source.traverse((o) => nodes.set(o.name, o));
  const src = joints.map((j) => nodes.get(sourceName(j.name)) ?? null);
  const n = joints.length;

  // Rest pose of the source (its node transforms as loaded).
  const rest = new Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }>();
  source.traverse((o) => rest.set(o, { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() }));
  const restore = () => { for (const [o, r] of rest) { o.position.copy(r.p); o.quaternion.copy(r.q); o.scale.copy(r.s); } source.updateMatrixWorld(true); };
  restore();
  const srcRestQ = src.map((o) => (o ? o.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion()));
  const pelvisIdx = joints.findIndex((j) => j.name === 'pelvis');
  const srcPelvis = src[pelvisIdx]!;
  const srcHip0 = srcPelvis.getWorldPosition(new THREE.Vector3());
  const hipScale = joints[pelvisIdx].head.y / Math.max(0.1, srcHip0.y);

  // Alignment per bone: target rest direction → source rest direction (both world space).
  const align = joints.map((j, i) => {
    const o = src[i];
    // Torso, neck and head: both skeletons stand upright, but their rigs put bone tails in
    // different places (MakeHuman's pelvis points back, the library's at the spine), so matching
    // directions would tilt them. They take the plain rotation from rest instead.
    if (!o || !LIMB.test(j.name)) return new THREE.Quaternion();
    const dt = v.copy(j.tail).sub(j.head);
    if (dt.lengthSq() < 1e-10) return new THREE.Quaternion();
    dt.normalize();
    const ds = v2.copy(Y).applyQuaternion(srcRestQ[i]).normalize();
    return new THREE.Quaternion().setFromUnitVectors(dt, ds);
  });
  // Pre-multiplied: srcRest⁻¹ · align, so world(t) = srcWorld(t) · pre.
  const pre = align.map((a, i) => srcRestQ[i].clone().invert().multiply(a));

  const at = (name: string) => joints.findIndex((j) => j.name === name);
  const finger = joints.map((j) => /^(index|middle|ring|pinky)/.test(j.name));
  const legs = (['l', 'r'] as const).map((k) => ({ thigh: at(`thigh_${k}`), calf: at(`calf_${k}`), foot: at(`foot_${k}`), ball: at(`ball_${k}`) }));
  const mixer = new THREE.AnimationMixer(source);
  const out: BakedClip[] = [];
  const world = Array.from({ length: n }, () => new THREE.Quaternion());
  const pos = Array.from({ length: n }, () => new THREE.Vector3());
  let row = 0;
  for (const clip of clips) {
    const frames = Math.max(2, Math.round(clip.duration * FPS) + 1);
    const rot = new Float32Array(frames * n * 4);
    const hip = new Float32Array(frames * 3);
    const action = mixer.clipAction(clip);
    action.play();
    const feet: { l: number; r: number; lz: number; rz: number }[] = [];
    for (let f = 0; f < frames; f++) {
      restore();
      mixer.setTime(Math.min(clip.duration, f / FPS));
      source.updateMatrixWorld(true);
      for (let i = 0; i < n; i++) {
        const o = src[i];
        if (o) world[i].copy(o.getWorldQuaternion(q)).multiply(pre[i]);
        else world[i].copy(joints[i].parent >= 0 ? world[joints[i].parent] : q.identity());
      }
      srcPelvis.getWorldPosition(v).sub(srcHip0).multiplyScalar(hipScale);
      // Forward kinematics on the target (stance correction, foot measurement).
      fk(joints, world, pos, v);
      if (STANDING.has(clip.name)) {
        // Feet brought in under the hips would bend the knees deeper (a crouch): the hips rise
        // instead, so each leg keeps the length, and the knee bend, the clip gave it.
        // Targets on the ground where the clip's feet are, taken before the hips (and feet) rise.
        legs.forEach((l, k) => stanceTarget(joints, legs, pos, l.foot, targets[k]));
        v.y += stanceRise(legs, pos, targets);
        fk(joints, world, pos, v);
        narrowStance(legs, world, pos, targets);
        fk(joints, world, pos, v);
      }
      v.toArray(hip, f * 3);
      for (let i = 0; i < n; i++) {
        const p = joints[i].parent;
        const local = p >= 0 ? q2.copy(world[p]).invert().multiply(world[i]) : q2.copy(world[i]);
        // The library's hands are tight fists at rest; the characters' rest hands are open.
        // Halfway between reads as relaxed.
        if (finger[i]) local.slerp(q.identity(), 0.45);
        local.toArray(rot, (f * n + i) * 4);
      }
      const l = joints.findIndex((j) => j.name === 'ball_l'), r = joints.findIndex((j) => j.name === 'ball_r');
      feet.push({ l: pos[l].y, r: pos[r].y, lz: pos[l].z, rz: pos[r].z });
    }
    action.stop();
    mixer.uncacheAction(clip);
    out.push({ name: clip.name, frames, duration: clip.duration, loop: LOOPS.has(clip.name), rot, hip, speed: MOVES.has(clip.name) ? plantedSpeed(feet) : 0, row });
    row += frames;
  }
  restore();
  return out;
}

/** World positions of the target's joints for world rotations `world` and pelvis offset. */
export function fk(joints: TargetJoint[], world: THREE.Quaternion[], pos: THREE.Vector3[], hip: THREE.Vector3) {
  for (let i = 0; i < joints.length; i++) {
    const j = joints[i], p = j.parent;
    if (p < 0) { pos[i].copy(j.head); continue; }
    pos[i].copy(j.head).sub(joints[p].head).applyQuaternion(world[p]).add(pos[p]);
    if (j.name === 'pelvis') pos[i].add(hip);
  }
}

type Leg = { thigh: number; calf: number; foot: number; ball: number };
const K2 = new THREE.Vector3(), dir = new THREE.Vector3(), pole = new THREE.Vector3(), from = new THREE.Vector3(), to = new THREE.Vector3();
const swing = new THREE.Quaternion(), fix = new THREE.Quaternion();
const targets = [new THREE.Vector3(), new THREE.Vector3()];

/**
 * Brings the feet in under the hips (about 12 cm either side, under half the stagger) with
 * two-bone IK that bends each knee towards its toes and keeps each foot's world orientation.
 */
/** Where narrowStance puts a foot: about 12 cm out from the pelvis, under half the stagger. */
function stanceTarget(joints: TargetJoint[], legs: Leg[], pos: THREE.Vector3[], foot: number, out: THREE.Vector3) {
  const pelvis = pos[joints.findIndex((j) => j.name === 'pelvis')];
  const mid = (pos[legs[0].foot].z + pos[legs[1].foot].z) / 2;
  const F = pos[foot];
  const side = Math.sign(F.x - pelvis.x) || 1;
  const lateral = Math.abs(F.x - pelvis.x);
  return out.set(pelvis.x + side * (0.12 + Math.max(0, lateral - 0.12) * 0.25), F.y, mid + (F.z - mid) * 0.45);
}

/**
 * How far the hips rise so that, with the feet at their stance targets, neither leg is shorter
 * than the clip had it, nor bent more than about 8° at the knee (the library's idle stands with
 * soft knees, which reads as a crouch once the feet are together).
 */
function stanceRise(legs: Leg[], pos: THREE.Vector3[], targets: THREE.Vector3[]) {
  let rise = Infinity;
  const cos8 = Math.cos(THREE.MathUtils.degToRad(8));
  legs.forEach(({ thigh, calf, foot }, k) => {
    const H = pos[thigh], K = pos[calf], F = pos[foot], T = targets[k];
    const a = H.distanceTo(K), b = K.distanceTo(F);
    const len = Math.max(H.distanceTo(F), Math.sqrt(a * a + b * b + 2 * a * b * cos8));
    const across = Math.hypot(T.x - H.x, T.z - H.z);
    rise = Math.min(rise, Math.sqrt(Math.max(0, len * len - across * across)) - (H.y - T.y));
  });
  return THREE.MathUtils.clamp(rise, 0, 0.06);
}

function narrowStance(legs: Leg[], world: THREE.Quaternion[], pos: THREE.Vector3[], targets: THREE.Vector3[]) {
  for (const [k, { thigh, calf, foot, ball }] of legs.entries()) {
    const H = pos[thigh], K = pos[calf], F = pos[foot], T = targets[k];
    const a = K.distanceTo(H), b = F.distanceTo(K);
    const d = Math.min(a + b - 1e-4, Math.max(Math.abs(a - b) + 1e-4, T.distanceTo(H)));
    dir.copy(T).sub(H).normalize();
    // Knees bend towards the toes.
    pole.copy(pos[ball]).sub(F).setY(0);
    pole.addScaledVector(dir, -pole.dot(dir));
    if (pole.lengthSq() < 1e-8) pole.set(0, 0, 1).addScaledVector(dir, -dir.z);
    pole.normalize();
    const cosA = THREE.MathUtils.clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
    K2.copy(H).addScaledVector(dir, a * cosA).addScaledVector(pole, a * Math.sqrt(1 - cosA * cosA));
    // Swing the thigh onto the new knee; the shin takes the same swing, then turns onto the foot.
    swing.setFromUnitVectors(from.copy(K).sub(H).normalize(), to.copy(K2).sub(H).normalize());
    world[thigh].premultiply(swing);
    from.copy(F).sub(K).normalize().applyQuaternion(swing);
    to.copy(T).sub(K2).normalize();
    fix.setFromUnitVectors(from, to).multiply(swing);
    world[calf].premultiply(fix);
    // world[foot] is untouched: the foot keeps its orientation.
  }
}

/**
 * Speed of the planted foot sliding backwards: over each stretch where a foot stays on the ground
 * (within 2 cm of the lowest point), its backward travel over the stretch's time; the median of
 * the stretches. Single-frame touches (a running foot skimming past) are ignored.
 */
function plantedSpeed(feet: { l: number; r: number; lz: number; rz: number }[]): number {
  const lowest = Math.min(...feet.map((f) => Math.min(f.l, f.r)));
  const v: number[] = [];
  for (const k of ['l', 'r'] as const) {
    const z = k === 'l' ? 'lz' : 'rz';
    let start = -1;
    for (let f = 0; f <= feet.length; f++) {
      const down = f < feet.length && feet[f][k] < lowest + 0.02;
      if (down && start < 0) start = f;
      if (!down && start >= 0) {
        const end = f - 1;
        if (end - start >= 2) v.push((feet[start][z] - feet[end][z]) / ((end - start) / FPS));
        start = -1;
      }
    }
  }
  if (!v.length) return 0;
  v.sort((x, y) => x - y);
  return Math.max(0, v[v.length >> 1]);
}

/** three.js clips for the near characters (bones named as the target joints). */
export function toAnimationClips(baked: BakedClip[], joints: TargetJoint[]): THREE.AnimationClip[] {
  const n = joints.length;
  const pelvis = joints.findIndex((j) => j.name === 'pelvis');
  const pelvisRest = joints[pelvis].head.clone().sub(joints[joints[pelvis].parent].head);
  return baked.map((b) => {
    const times = Float32Array.from({ length: b.frames }, (_, f) => Math.min(b.duration, f / FPS));
    const tracks: THREE.KeyframeTrack[] = [];
    for (let i = 0; i < n; i++) {
      const vals = new Float32Array(b.frames * 4);
      for (let f = 0; f < b.frames; f++) vals.set(b.rot.subarray((f * n + i) * 4, (f * n + i) * 4 + 4), f * 4);
      tracks.push(new THREE.QuaternionKeyframeTrack(`${joints[i].name}.quaternion`, times, vals));
    }
    const hp = new Float32Array(b.frames * 3);
    for (let f = 0; f < b.frames; f++) { hp[f * 3] = pelvisRest.x + b.hip[f * 3]; hp[f * 3 + 1] = pelvisRest.y + b.hip[f * 3 + 1]; hp[f * 3 + 2] = pelvisRest.z + b.hip[f * 3 + 2]; }
    tracks.push(new THREE.VectorKeyframeTrack(`${joints[pelvis].name}.position`, times, hp));
    return new THREE.AnimationClip(b.name, b.duration, tracks);
  });
}

/**
 * Bone-matrix texture for the GPU crowd: one row per frame (all clips one after another), three
 * RGBA texels per bone holding the rows of the 3x4 skinning matrix (bone world · inverse bind).
 * Half floats: millimetre precision over a character's size.
 */
export function boneTexture(baked: BakedClip[], joints: TargetJoint[]): THREE.DataTexture {
  const n = joints.length;
  const rows = baked.reduce((a, b) => a + b.frames, 0);
  const data = new Uint16Array(rows * n * 3 * 4);
  const world = Array.from({ length: n }, () => new THREE.Quaternion());
  const pos = Array.from({ length: n }, () => new THREE.Vector3());
  const m = new THREE.Matrix4();
  const hip = new THREE.Vector3();
  const toHalf = THREE.DataUtils.toHalfFloat;
  for (const b of baked) {
    for (let f = 0; f < b.frames; f++) {
      for (let i = 0; i < n; i++) {
        q.fromArray(b.rot, (f * n + i) * 4);
        const p = joints[i].parent;
        world[i].copy(p >= 0 ? world[p] : q2.identity()).multiply(q);
      }
      hip.fromArray(b.hip, f * 3);
      fk(joints, world, pos, hip);
      const base = (b.row + f) * n * 12;
      for (let i = 0; i < n; i++) {
        m.makeRotationFromQuaternion(world[i]);
        const e = m.elements; // column-major
        const h = joints[i].head;
        // translation = pos - R·head
        const tx = pos[i].x - (e[0] * h.x + e[4] * h.y + e[8] * h.z);
        const ty = pos[i].y - (e[1] * h.x + e[5] * h.y + e[9] * h.z);
        const tz = pos[i].z - (e[2] * h.x + e[6] * h.y + e[10] * h.z);
        const o = base + i * 12;
        data[o] = toHalf(e[0]); data[o + 1] = toHalf(e[4]); data[o + 2] = toHalf(e[8]); data[o + 3] = toHalf(tx);
        data[o + 4] = toHalf(e[1]); data[o + 5] = toHalf(e[5]); data[o + 6] = toHalf(e[9]); data[o + 7] = toHalf(ty);
        data[o + 8] = toHalf(e[2]); data[o + 9] = toHalf(e[6]); data[o + 10] = toHalf(e[10]); data[o + 11] = toHalf(tz);
      }
    }
  }
  const tex = new THREE.DataTexture(data, n * 3, rows, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
