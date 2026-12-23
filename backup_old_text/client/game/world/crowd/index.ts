// The city's pedestrians: realistic MakeHuman characters (CC0) animated with Quaternius' motion
// library (CC0), simulated by sim.ts and drawn in four tiers by distance:
//
//   near      fully skinned meshes (three.js skinning) with head tracking and foot IK
//   lod0-2    the GPU crowd (gpuCrowd.ts): instanced, skinned from bone textures, full / ~35 % /
//             ~10 % of the triangles, without eyelashes and then eyes at the coarser levels
//   beyond    not drawn and simulated at a low rate
//
// Everything loads in the background after the city is up; until a character is ready nobody
// uses it, and if the files are missing there are simply no pedestrians (no stand-in shapes).

import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { uniform } from 'three/tsl';
import { getWorld } from '../../../../shared/maps/world';
import { CrowdSim, type Agent, type Car, type Clip, type ClipInfo, type Horn } from './sim';
import { retarget, boneTexture, FPS, type BakedClip, type TargetJoint } from './retarget';
import { CrowdBatch, characterMaterial } from './gpuCrowd';
import type { N } from '../../rendering/tsl';

interface CharacterEntry { url: string; albedo: string; normal: string; gender: string; age: number; height: number; walk: string; tris: number[] }
interface Manifest { characters: Record<string, CharacterEntry> }

interface Character {
  id: string;
  index: number;
  joints: TargetJoint[];
  clips: Map<string, BakedClip>;
  batches: CrowdBatch[]; // per level of detail
  template: THREE.Object3D; // for near characters
  material: THREE.Material;
  /** Frames left to draw this character out of sight, so its GPU pipelines exist before it is seen (3: not compiled yet). */
  warm: number;
}

interface Near { agent: Agent | null; root: THREE.Object3D; mesh: THREE.SkinnedMesh; bones: THREE.Bone[]; character: Character; tint: THREE.Vector4; lower: THREE.Vector4; hair: THREE.Vector4 }

/** Distances (m) where each level of detail ends, by character quality. */
const LOD: Record<'low' | 'medium' | 'high', { near: number; lod: [number, number, number] }> = {
  low: { near: 0, lod: [0, 32, 85] },
  medium: { near: 14, lod: [18, 50, 110] },
  high: { near: 22, lod: [28, 65, 145] },
};

export interface CrowdStats { agents: number; visible: number; near: number; thinks: number; characters: number; loading: boolean }

/**
 * Where to draw someone. Distant people move at their thinking rate (8–20 Hz); between thinks
 * they are drawn carried on at their last velocity, so walking stays smooth.
 */
function shown(a: Agent): [number, number] {
  if (a.acc <= 0 || (a.state !== 'walk' && a.state !== 'cross')) return [a.x, a.z];
  return [a.x + a.vx * a.acc, a.z + a.vz * a.acc];
}

export class Crowd {
  readonly group = new THREE.Group();
  readonly sim: CrowdSim;
  enabled = true;
  /** Compiles an object's render pipelines in the background (the renderer's prepare). */
  compile: ((o: THREE.Object3D) => Promise<void>) | null = null;
  private compiling = false;
  private characters: Character[] = [];
  private near: Near[] = [];
  private quality: 'low' | 'medium' | 'high';
  private target: number;
  private nearMax: number;
  private loading = true;
  private disposed = false;
  private frustum = new THREE.Frustum();
  private m = new THREE.Matrix4();
  private sphere = new THREE.Sphere();
  private prev = new Map<number, { x: number; y: number; z: number; heading: number; rowA: number; rowB: number; blend: number }>();
  stats: CrowdStats = { agents: 0, visible: 0, near: 0, thinks: 0, characters: 0, loading: true };

  constructor(count: number, nearMax: number, quality: 'low' | 'medium' | 'high', private shadows: boolean) {
    this.group.name = 'crowd';
    this.sim = new CrowdSim();
    this.target = count;
    this.nearMax = quality === 'low' ? 0 : nearMax;
    this.quality = quality;
    if (count <= 0) this.enabled = false;
    void this.load();
  }

  setCount(count: number) { this.target = count; }

  private async load() {
    try {
      const res = await fetch('/manifests/characters.json');
      if (!res.ok) throw new Error(`characters manifest: ${res.status}`);
      const manifest = (await res.json()) as Manifest;
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      const anims = await loader.loadAsync('/characters/anims.glb');
      const ids = Object.keys(manifest.characters);
      // A varied first handful, then the rest.
      const order = ids.slice().sort((a, b) => (ids.indexOf(a) % 3) - (ids.indexOf(b) % 3));
      for (const id of order) {
        if (this.disposed) return;
        try { await this.addCharacter(id, manifest.characters[id], loader, anims); }
        catch (e) { console.warn('[crowd] character failed', id, e); }
        // Yield so loading never takes a long frame.
        await new Promise((r) => setTimeout(r, 30));
      }
    } catch (e) {
      console.warn('[crowd] pedestrians unavailable:', e);
    } finally {
      this.loading = false;
      this.stats.loading = false;
    }
  }

  private async addCharacter(id: string, entry: CharacterEntry, loader: GLTFLoader, anims: GLTF) {
    const tex = new THREE.TextureLoader();
    const [gltf, albedo, normal] = await Promise.all([loader.loadAsync(entry.url), tex.loadAsync(entry.albedo), tex.loadAsync(entry.normal)]);
    albedo.colorSpace = THREE.SRGBColorSpace; albedo.flipY = false; albedo.anisotropy = 4;
    normal.flipY = false;
    let skinned: THREE.SkinnedMesh | null = null;
    const lods: THREE.BufferGeometry[] = [];
    gltf.scene.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) {
        const sm = o as THREE.SkinnedMesh;
        const lod = Number(/lod(\d)/.exec(sm.name)?.[1] ?? /lod(\d)/.exec(sm.parent?.name ?? '')?.[1] ?? lods.length);
        lods[lod] = sm.geometry;
        if (lod === 0) skinned = sm;
      }
    });
    if (!skinned || lods.length < 3) throw new Error('unexpected character file');
    const bones = (skinned as THREE.SkinnedMesh).skeleton.bones;
    const index = new Map(bones.map((b, i) => [b, i]));
    const joints: TargetJoint[] = bones.map((b) => ({
      name: b.name,
      parent: b.parent && index.has(b.parent as THREE.Bone) ? index.get(b.parent as THREE.Bone)! : -1,
      head: new THREE.Vector3().fromArray(b.userData.head as number[]),
      tail: new THREE.Vector3().fromArray(b.userData.tail as number[]),
    }));
    const baked = retarget(anims.scene, anims.animations, joints);
    const bonesTex = boneTexture(baked, joints);
    const look = { albedo, normal, bones: bonesTex };
    const ci = this.characters.length;
    const cap = Math.max(8, this.target);
    const batches = lods.slice(0, 3).map((g, lod) => new CrowdBatch(g, look, joints.length, cap, this.shadows && lod < 2));
    for (const b of batches) this.group.add(b.mesh);
    // Near characters: one material, tinted per object.
    const none = new THREE.Vector4(1, 1, 1, 0);
    const perObject = (k: 'tint' | 'lower' | 'hair') => uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => (object?.userData[k] as THREE.Vector4) ?? none) as N;
    const material = characterMaterial(look, perObject('tint'), perObject('lower'), perObject('hair'));
    // Keep only the full-detail mesh for near use.
    gltf.scene.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh && o !== skinned) o.visible = false; });
    (skinned as THREE.SkinnedMesh).material = material;
    const c: Character = { id, index: ci, joints, clips: new Map(baked.map((b) => [b.name, b])), batches, template: gltf.scene, material, warm: 3 };
    this.characters.push(c);
    const set = {} as Record<Clip, ClipInfo>;
    for (const b of baked) set[b.name as Clip] = { duration: b.duration, speed: b.speed, loop: b.loop };
    this.sim.clipSets[ci] = set;
    this.ages.set(id, entry.age); this.walks.set(id, entry.walk);
    this.sim.cast = { count: this.characters.length, old: this.characters.map((x) => this.ageOf(x) > 55), walk: this.characters.map((x) => this.walkOf(x)) };
    this.stats.characters = this.characters.length;
  }

  private ages = new Map<string, number>();
  private walks = new Map<string, string>();
  private ageOf(c: Character) { return this.ages.get(c.id) ?? 30; }
  private walkOf(c: Character): Clip { const w = this.walks.get(c.id); return w === 'Walk_Formal_Loop' ? 'walkFormal' : 'walk'; }

  /** Texture row for a clip at a time (frames sampled at 30 fps). */
  private row(c: Character, clip: string, time: number) {
    const b = c.clips.get(clip) ?? c.clips.get('idle')!;
    const f = Math.min(b.frames - 1, Math.max(0, Math.round(time * FPS)));
    return b.row + f;
  }

  update(dt: number, camera: THREE.Camera, cars: Car[], horns: Horn[], clock: number) {
    // A newly loaded character is drawn for two frames far below the camera (all levels of detail,
    // and a skinned near copy): every render pipeline it needs (scene, shadows) is created now,
    // not when the first person walks into view during a race.
    if (this.characters.some((c) => c.warm > 0)) {
      if (this.compiling) { this.group.visible = false; return; }
      if (this.compile && this.characters.some((c) => c.warm > 2)) {
        // First the render pipelines of the scene pass (and mirror), built in the background: the
        // renderer shows the hidden group for the compile when its turn comes. Then two frames of
        // drawing for the shadow passes. Drawing all of them straight away made Metal compile a
        // cast of ten in one frame: a freeze of 4 to 15 seconds at the start of the first race on
        // a new browser profile.
        this.warmUp(camera.position, false);
        this.group.visible = false;
        this.compiling = true;
        const fresh = this.characters.filter((c) => c.warm > 2);
        const done = () => { this.compiling = false; for (const c of fresh) c.warm = 2; };
        this.compile(this.group).then(done, done);
        return;
      }
      this.warmUp(camera.position, true); this.group.visible = true; return;
    }
    // People appear once the cast has loaded, so the first ones placed are not all the same few.
    if (!this.enabled || !this.characters.length || this.loading) { this.stats.agents = 0; this.group.visible = false; return; }
    this.group.visible = true;
    const cam = camera.position;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const fl = Math.hypot(fwd.x, fwd.z) || 1;
    const lodCfg = LOD[this.quality];
    this.sim.clock = clock;
    this.sim.update(dt, cam.x, cam.z, fwd.x / fl, fwd.z / fl, this.target, cars, horns, lodCfg.lod[2] + 10);
    this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m);

    // Near slots go to the closest visible people.
    const agents = this.sim.agents;
    const visible: Agent[] = [];
    for (const a of agents) {
      this.sphere.center.set(a.x, a.y + 0.9, a.z); this.sphere.radius = 1.2;
      if (a.dist < lodCfg.lod[2] && this.frustum.intersectsSphere(this.sphere)) visible.push(a);
    }
    visible.sort((a, b) => a.dist - b.dist);
    const nearSet = new Set<Agent>();
    for (const a of visible) { if (nearSet.size >= this.nearMax || a.dist > lodCfg.near) break; nearSet.add(a); }
    this.updateNear(nearSet, dt);

    const counts = this.characters.map(() => [0, 0, 0]);
    for (const a of visible) {
      if (nearSet.has(a)) continue;
      const c = this.characters[a.character];
      if (!c) continue;
      const lod = a.dist < lodCfg.lod[0] ? 0 : a.dist < lodCfg.lod[1] ? 1 : 2;
      const batch = c.batches[lod];
      const i = counts[a.character][lod]++;
      if (i >= batch.capacity) continue;
      const rowA = this.row(c, a.clip, a.time);
      const rowB = a.fade > 0 ? this.row(c, a.prev, a.prevTime) : rowA;
      const [x, z] = shown(a);
      const cur = { x, y: a.y, z, heading: a.heading, rowA, rowB, blend: a.fade };
      const prev = this.prev.get(a.id) ?? cur;
      batch.set(i, x, a.y, z, a.heading, rowA, rowB, a.fade, a.scale, a.tint, a.lower, a.hair, prev);
    }
    // Remember this frame's pose for next frame's motion vectors.
    this.prev.clear();
    for (const a of agents) {
      const c = this.characters[a.character];
      if (!c) continue;
      const rowA = this.row(c, a.clip, a.time);
      const [x, z] = shown(a);
      this.prev.set(a.id, { x, y: a.y, z, heading: a.heading, rowA, rowB: a.fade > 0 ? this.row(c, a.prev, a.prevTime) : rowA, blend: a.fade });
    }
    this.characters.forEach((c, ci) => c.batches.forEach((b, lod) => b.commit(Math.min(b.capacity, counts[ci][lod]))));
    this.stats.agents = agents.length;
    this.stats.visible = visible.length;
    this.stats.near = nearSet.size;
    this.stats.thinks = this.sim.thinks;
  }

  // ------------------------------------------------------------ near characters

  private updateNear(want: Set<Agent>, dt: number) {
    // Free slots whose person left the near ring.
    for (const n of this.near) if (n.agent && !want.has(n.agent)) n.agent = null;
    const have = new Set(this.near.map((n) => n.agent).filter(Boolean));
    // At most one new skinned copy a frame: each is a new object whose shader nodes are built on
    // first draw (~5-10 ms), and when the camera jumps (the start of a race) a dozen people enter
    // the ring at once. The others stay in the GPU crowd's full-detail level until then.
    let made = 0;
    for (const a of want) {
      if (have.has(a)) continue;
      const c = this.characters[a.character];
      let slot = this.near.find((n) => !n.agent && n.character === c);
      if (!slot && made < 1 && this.near.length < this.nearMax * 1.5) { slot = this.makeNear(c); made++; }
      if (!slot) { slot = this.near.find((n) => !n.agent && n.character === c); }
      if (!slot) { want.delete(a); continue; }
      slot.agent = a;
    }
    for (const n of this.near) {
      n.root.visible = !!n.agent;
      if (!n.agent) continue;
      this.poseNear(n, n.agent, dt);
    }
  }

  private warmUp(cam: THREE.Vector3, step: boolean) {
    const none = [1, 1, 1, 0];
    for (const c of this.characters) {
      if (c.warm <= 0) continue;
      if (step) c.warm = Math.min(c.warm, 2) - 1;
      const row = c.clips.get('idle')?.row ?? 0;
      // Just under the ground below the camera: hidden by the terrain, but inside the shadow
      // cascades, so the shadow passes draw it too and build their pipelines now (500 m down, as
      // before, it was outside them and those were built at the start of the first race instead).
      const y = getWorld().heightAt(cam.x, cam.z) - 4;
      const prev = { x: cam.x, y, z: cam.z, heading: 0, rowA: row, rowB: row, blend: 0 };
      for (const b of c.batches) { b.set(0, cam.x, y, cam.z, 0, row, row, 0, 1, none, none, none, prev); b.commit(c.warm > 0 ? 1 : 0); }
      if (this.nearMax > 0) {
        const n = this.near.find((m) => m.character === c && !m.agent) ?? this.makeNear(c);
        n.root.position.set(cam.x, y, cam.z);
        n.root.visible = c.warm > 0;
      }
    }
  }

  private makeNear(c: Character): Near {
    const root = cloneSkinned(c.template);
    let mesh: THREE.SkinnedMesh | null = null;
    root.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh && o.visible) mesh = o as THREE.SkinnedMesh; });
    const sm = mesh as unknown as THREE.SkinnedMesh;
    sm.castShadow = this.shadows; sm.receiveShadow = true;
    sm.frustumCulled = false;
    const tint = new THREE.Vector4(), lower = new THREE.Vector4(), hair = new THREE.Vector4();
    sm.userData.tint = tint; sm.userData.lower = lower; sm.userData.hair = hair;
    this.group.add(root);
    const n: Near = { agent: null, root, mesh: sm, bones: sm.skeleton.bones, character: c, tint, lower, hair };
    this.near.push(n);
    return n;
  }

  private q = new THREE.Quaternion(); private q2 = new THREE.Quaternion(); private q3 = new THREE.Quaternion();
  private v = new THREE.Vector3(); private v2 = new THREE.Vector3();

  /** Sets a near character's bones from the baked clips (same data as the GPU crowd). */
  private poseNear(n: Near, a: Agent, dt: number) {
    const c = n.character;
    n.root.position.set(a.x, a.y, a.z);
    n.root.rotation.set(0, a.heading, 0);
    n.root.scale.setScalar(a.scale);
    n.tint.fromArray(a.tint); n.lower.fromArray(a.lower); n.hair.fromArray(a.hair);
    const A = c.clips.get(a.clip) ?? c.clips.get('idle')!;
    const B = a.fade > 0 ? c.clips.get(a.prev) ?? A : null;
    const nb = c.joints.length;
    const sample = (clip: BakedClip, time: number, i: number, out: THREE.Quaternion) => {
      const t = Math.max(0, time * FPS);
      const f0 = Math.min(clip.frames - 1, Math.floor(t)), f1 = Math.min(clip.frames - 1, f0 + 1);
      out.fromArray(clip.rot, (f0 * nb + i) * 4);
      this.q3.fromArray(clip.rot, (f1 * nb + i) * 4);
      return out.slerp(this.q3, t - Math.floor(t));
    };
    const pelvis = c.joints.findIndex((j) => j.name === 'pelvis');
    for (let i = 0; i < nb; i++) {
      sample(A, a.time, i, this.q);
      if (B) this.q.slerp(sample(B, a.prevTime, i, this.q2), a.fade);
      n.bones[i].quaternion.copy(this.q);
    }
    const hipAt = (clip: BakedClip, time: number, out: THREE.Vector3) => out.fromArray(clip.hip, Math.min(clip.frames - 1, Math.round(time * FPS)) * 3);
    hipAt(A, a.time, this.v);
    if (B) this.v.lerp(hipAt(B, a.prevTime, this.v2), a.fade);
    const pj = c.joints[pelvis];
    n.bones[pelvis].position.copy(pj.head).sub(c.joints[pj.parent].head).add(this.v);
    this.lookAt(n, a, dt);
    n.root.updateMatrixWorld(true);
    this.footIk(n, a);
  }

  /** Head and neck turn towards whatever the person is looking at, within human limits. */
  private lookAt(n: Near, a: Agent, dt: number) {
    const w = (n.root.userData.look as number | undefined) ?? 0;
    const goal = a.look > 0.05 && a.state !== 'fall' && a.state !== 'down' && a.state !== 'getUp' ? Math.min(1, a.look * 1.5) : 0;
    const look = w + (goal - w) * Math.min(1, dt * 4);
    n.root.userData.look = look;
    if (look < 0.01) return;
    let yaw = Math.atan2(a.lookX - a.x, a.lookZ - a.z) - a.heading;
    yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    yaw = Math.max(-1.2, Math.min(1.2, yaw)) * look;
    const neck = n.bones.find((b) => b.name === 'neck_01'), head = n.bones.find((b) => b.name === 'head');
    // Character space yaw about +y, split between neck and head (rotations are in world-aligned
    // bone frames: rest rotations are identity, so a parent-space rotation about y is a turn).
    if (neck) neck.quaternion.premultiply(this.q.setFromAxisAngle(this.v.set(0, 1, 0), yaw * 0.4));
    if (head) head.quaternion.premultiply(this.q.setFromAxisAngle(this.v.set(0, 1, 0), yaw * 0.6));
  }

  /** Two-bone leg IK: plants each foot on the ground under it (slopes, kerbs). */
  private footIk(n: Near, a: Agent) {
    if (a.state === 'fall' || a.state === 'down' || a.state === 'getUp') return;
    const world = this.sim.world;
    for (const side of ['l', 'r']) {
      const thigh = n.bones.find((b) => b.name === `thigh_${side}`), calf = n.bones.find((b) => b.name === `calf_${side}`), foot = n.bones.find((b) => b.name === `foot_${side}`);
      if (!thigh || !calf || !foot) continue;
      const fp = foot.getWorldPosition(this.v);
      const ground = world.heightAt(fp.x, fp.z);
      const delta = ground - a.y;
      if (Math.abs(delta) < 0.01 || Math.abs(delta) > 0.35) continue;
      // Shorten or extend the leg by moving the foot target vertically; solve the knee angle.
      const hip = thigh.getWorldPosition(this.v2.clone());
      const knee = calf.getWorldPosition(new THREE.Vector3());
      const l1 = hip.distanceTo(knee), l2 = knee.distanceTo(fp);
      const target = fp.clone(); target.y += delta;
      const d = Math.min(l1 + l2 - 1e-3, hip.distanceTo(target));
      const cur = hip.distanceTo(fp);
      const ang = (len: number) => Math.acos(Math.max(-1, Math.min(1, (l1 * l1 + l2 * l2 - len * len) / (2 * l1 * l2))));
      const bend = ang(d) - ang(cur);
      // Knee hinge about the thigh's local x axis.
      calf.quaternion.multiply(this.q.setFromAxisAngle(this.v.set(1, 0, 0), -bend));
      calf.updateMatrixWorld(true);
    }
  }

  dispose() {
    this.disposed = true;
    for (const c of this.characters) { c.batches.forEach((b) => b.dispose()); c.material.dispose(); }
    this.group.clear();
  }
}
