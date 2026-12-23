// Pooled visual effects, simulated and drawn on the GPU.
//
//  - Skid marks: a ring-buffer mesh (CPU writes only the new quad).
//  - Tyre smoke, dust, wet-road spray, collision sparks and nitrous flames: GPU particles. The
//    CPU only queues spawn records (a few hundred bytes a frame); one compute pass per pool
//    spawns, integrates, ages and kills every particle. Each invocation writes only its own
//    particle, so the same kernel runs on WebGPU compute and on the WebGL 2 fallback (where
//    three.js emulates compute with transform feedback).
//  - Rain: streaks whose length and slant follow the drops' velocity RELATIVE TO THE CAMERA, so at
//    speed the rain rakes towards the windscreen the way it does from a moving car. Positions are
//    procedural in the vertex stage (no buffers to update), as are the splashes on the road.
//
// All of it is cosmetic and client-side: nothing here feeds back into the simulation.

import * as THREE from 'three';
import { MeshBasicNodeMaterial, SpriteNodeMaterial, type WebGPURenderer } from 'three/webgpu';
import {
  Fn, If, instancedArray, uniformArray, uniform, instanceIndex, float, vec2, vec3, vec4, uint,
  texture, uv, attribute, hash, mix, smoothstep, clamp, max as tmax, min, sin, cos, fract, floor, length, normalize, cross,
  positionGeometry, cameraPosition, cameraViewMatrix, select, mod, saturate, exp, dot, viewportDepthTexture,
  perspectiveDepthToViewZ, cameraNear, cameraFar, positionView, screenUV,
} from 'three/tsl';
import { softParticle } from './textures';
import { Surface } from '../../../shared/maps/terrain';
import { keepSceneTargets, type N } from './tsl';

const MAX_MARKS = 6000;

export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private alpha: Float32Array;
  private next = 0;
  private last: (THREE.Vector3 | null)[] = [];
  constructor(scene: THREE.Scene) {
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(MAX_MARKS * 4 * 3);
    this.alpha = new Float32Array(MAX_MARKS * 4);
    const idx = new Uint32Array(MAX_MARKS * 6);
    for (let i = 0; i < MAX_MARKS; i++) idx.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 1, i * 4 + 2, i * 4 + 3], i * 6);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 });
    mat.colorNode = vec3(0.01, 0.01, 0.01);
    mat.opacityNode = attribute('alpha', 'float');
    keepSceneTargets(mat);
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }
  /** key identifies one tyre track; pass intensity 0 to break the track. */
  add(key: number, p: THREE.Vector3, side: THREE.Vector3, intensity: number, surface: Surface, wet = 0) {
    const prev = this.last[key];
    if (intensity < 0.25 || surface === Surface.Water) { this.last[key] = null; return; }
    if (!prev) { this.last[key] = p.clone(); return; }
    if (prev.distanceToSquared(p) < 0.25) return;
    const i = this.next;
    this.next = (this.next + 1) % MAX_MARKS;
    const hw = 0.13;
    // Rubber barely marks a wet road: the water film keeps the tyre cool.
    const a = Math.min(0.55, intensity * 0.6) * (surface === Surface.Road || surface === Surface.Concrete ? 1 : 0.6) * (1 - wet * 0.65);
    this.pos.set([prev.x - side.x * hw, prev.y + 0.03, prev.z - side.z * hw, prev.x + side.x * hw, prev.y + 0.03, prev.z + side.z * hw, p.x - side.x * hw, p.y + 0.03, p.z - side.z * hw, p.x + side.x * hw, p.y + 0.03, p.z + side.z * hw], i * 12);
    this.alpha.set([a, a, a, a], i * 4);
    const g = this.mesh.geometry;
    const pa = g.attributes.position as THREE.BufferAttribute, aa = g.attributes.alpha as THREE.BufferAttribute;
    pa.clearUpdateRanges(); pa.addUpdateRange(i * 12, 12); pa.needsUpdate = true;
    aa.clearUpdateRanges(); aa.addUpdateRange(i * 4, 4); aa.needsUpdate = true;
    prev.copy(p);
  }
  clear() {
    this.pos.fill(0); this.alpha.fill(0); this.last = [];
    const aa = this.mesh.geometry.attributes.alpha as THREE.BufferAttribute;
    aa.clearUpdateRanges();
    aa.needsUpdate = true;
  }
}

/** Spawn records a pool accepts per frame; extra spawns wait for the next frame. */
const SPAWN_MAX = 64;

export interface PoolStyle {
  /** Additive (sparks, flames) or alpha-blended (smoke, dust, spray). */
  additive: boolean;
  gravity: number;
  drag: number;
  /** Lit by the sun and sky (smoke) or self-lit (sparks, flames). */
  lit: boolean;
  /** Stretch along the velocity (sparks). */
  stretch: number;
  /** Fade against the depth buffer so puffs never show a hard line where they cut the road. */
  soft: boolean;
  /** Curl-like turbulence for smoke. */
  turbulence: number;
}

/**
 * A pool of GPU particles. emit() queues a spawn record; update() uploads the queue and runs one
 * compute pass that spawns into the ring-buffer slots, integrates and ages every particle.
 */
export class GpuParticles {
  readonly sprite: THREE.Sprite;
  private posLife: N;
  private velMax: N;
  private color: N;
  private shape: N;
  private spawn: N;
  private spawnData: THREE.Vector4[];
  private queued = 0;
  private start = 0;
  private next = 0;
  private u = { dt: uniform(0), start: uniform(0, 'uint'), count: uniform(0, 'uint'), time: uniform(0), light: uniform(1), sun: uniform(new THREE.Vector3(0, 1, 0)), sunK: uniform(1), scale: uniform(1) };
  private computeNode: N;
  /** Particles alive (estimated on the CPU from spawn times; GPU state is never read back). */
  private deaths: Float32Array;
  private clock = 0;
  constructor(scene: THREE.Scene, readonly max: number, readonly style: PoolStyle) {
    this.posLife = instancedArray(max, 'vec4');
    this.velMax = instancedArray(max, 'vec4');
    this.color = instancedArray(max, 'vec4');
    this.shape = instancedArray(max, 'vec4');
    this.deaths = new Float32Array(max);
    this.spawnData = Array.from({ length: SPAWN_MAX * 4 }, () => new THREE.Vector4());
    this.spawn = uniformArray(this.spawnData, 'vec4');
    const { dt, start, count, time } = this.u;
    const { gravity, drag, turbulence } = style;
    const maxU = uint(max);
    this.computeNode = Fn(() => {
      const i = instanceIndex;
      const pl = this.posLife.element(i), vm = this.velMax.element(i);
      const off = i.add(maxU).sub(start).mod(maxU);
      If(off.lessThan(count), () => {
        const b = off.mul(4);
        const r0 = this.spawn.element(b), r1 = this.spawn.element(b.add(1)), r2 = this.spawn.element(b.add(2)), r3 = this.spawn.element(b.add(3));
        pl.assign(r0);
        vm.assign(r1);
        this.color.element(i).assign(r2);
        // size, grow, spin, floor height
        this.shape.element(i).assign(r3);
      }).ElseIf(pl.w.greaterThan(0), () => {
        const v = vm.xyz.toVar();
        v.y.subAssign(float(gravity).mul(dt));
        v.mulAssign(tmax(0, float(1).sub(float(drag).mul(dt))));
        if (turbulence > 0) {
          // Cheap divergence-free-looking swirl: rotate the horizontal velocity by a noise angle.
          const p = pl.xyz.mul(0.35).add(vec3(0, time.mul(0.6), 0));
          const a = sin(p.x.add(sin(p.z.mul(1.3).add(p.y)))).mul(cos(p.z.sub(p.y.mul(0.7))));
          v.x.addAssign(a.mul(turbulence).mul(dt));
          v.z.addAssign(sin(p.x.mul(1.7).sub(p.y)).mul(turbulence).mul(dt));
        }
        const p = pl.xyz.add(v.mul(dt)).toVar();
        // Sparks skip off the road at the height they were struck.
        if (gravity > 5) {
          If(p.y.lessThan(this.shape.element(i).w), () => { v.y.assign(v.y.abs().mul(0.35)); v.x.mulAssign(0.6); v.z.mulAssign(0.6); p.y.assign(this.shape.element(i).w); });
        }
        vm.xyz.assign(v);
        pl.assign(vec4(p, pl.w.sub(dt)));
      });
    })().compute(max);

    const mat = new SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: style.additive ? THREE.AdditiveBlending : THREE.NormalBlending, fog: !style.additive });
    const plA = this.posLife.toAttribute(), vmA = this.velMax.toAttribute(), colA = this.color.toAttribute(), shA = this.shape.toAttribute();
    const life = plA.w, maxLife = tmax(vmA.w, 0.001);
    const t = clamp(float(1).sub(life.div(maxLife)), 0, 1);
    const alive = select(life.greaterThan(0), float(1), float(0));
    const size = shA.x.add(shA.y.mul(t)).mul(alive).mul(this.u.scale);
    mat.positionNode = plA.xyz;
    if (style.stretch > 0) {
      const sp = length(vmA.xyz);
      mat.scaleNode = vec2(size, size.mul(tmax(1, sp.mul(style.stretch))));
      // Align the long axis with the velocity as seen on screen.
      const vv = cameraViewMatrix.mul(vec4(vmA.xyz, 0)).xy;
      mat.rotationNode = vv.y.atan(vv.x).sub(Math.PI / 2);
    } else {
      mat.scaleNode = vec2(size, size);
      mat.rotationNode = hash(instanceIndex).mul(6.283).add(shA.z.mul(t).mul(maxLife));
    }
    const tex = texture(softParticle(), uv());
    let a: N = colA.w.mul(float(1).sub(t)).mul(min(1, t.mul(6))).mul(tex.a);
    let rgb: N = colA.rgb;
    if (style.lit) {
      // Smoke: brighter where it faces the sun, with forward scattering when looking towards it.
      const toCam = normalize(cameraPosition.sub(plA.xyz));
      const fwd = saturate(dot(toCam, this.u.sun).negate());
      const shade = mix(0.72, 1.12, tex.a).add(fwd.mul(fwd).mul(0.45).mul(this.u.sunK));
      rgb = rgb.mul(this.u.light).mul(shade);
      // Puffs thin out as they grow (constant mass, larger volume).
      a = a.mul(mix(1, 0.55, t));
    }
    if (style.soft) {
      const sceneZ = perspectiveDepthToViewZ(viewportDepthTexture(screenUV).r, cameraNear, cameraFar);
      a = a.mul(saturate(positionView.z.sub(sceneZ).negate().mul(1.4)));
    }
    mat.colorNode = vec4(rgb, a);
    keepSceneTargets(mat);
    this.sprite = new THREE.Sprite(mat as unknown as THREE.SpriteMaterial);
    // Soft particles read the scene depth: the mirror's background compile cannot build that for
    // its multisampled target (three.js r187), so there they compile when first drawn.
    if (style.soft) this.sprite.userData.readsDepth = true;
    this.sprite.count = max;
    this.sprite.frustumCulled = false;
    this.sprite.renderOrder = style.additive ? 5 : 3;
    scene.add(this.sprite);
  }

  setLight(light: number, sun: THREE.Vector3, sunK: number) {
    this.u.light.value = light;
    this.u.sun.value.copy(sun);
    this.u.sunK.value = sunK;
  }

  emit(p: THREE.Vector3, v: THREE.Vector3, life: number, size: number, grow: number, r: number, g: number, b: number, a: number, spin = 0) {
    if (this.queued >= SPAWN_MAX) return;
    const k = this.queued++ * 4, d = this.spawnData;
    d[k].set(p.x, p.y, p.z, life);
    d[k + 1].set(v.x, v.y, v.z, life);
    d[k + 2].set(r, g, b, a);
    // size, grow, spin, floor height (sparks bounce here)
    d[k + 3].set(size, grow, spin, p.y - 0.05);
    this.deaths[(this.next + this.queued - 1) % this.max] = this.clock + life;
  }

  /** Particles that should still be alive (CPU estimate, for the perf overlay). */
  alive() {
    let n = 0;
    for (let i = 0; i < this.max; i++) if (this.deaths[i] > this.clock) n++;
    return n;
  }

  update(renderer: WebGPURenderer, dt: number, time: number) {
    this.clock += dt;
    this.u.dt.value = dt;
    this.u.time.value = time;
    this.u.start.value = this.next;
    this.u.count.value = this.queued;
    this.next = (this.next + this.queued) % this.max;
    this.queued = 0;
    if (renderer.hasInitialized()) renderer.compute(this.computeNode);
  }

  clear() {
    // Spawn nothing and age everything out: queue a pass with a huge dt.
    this.queued = 0;
    this.u.count.value = 0;
    this.u.dt.value = 1e4;
    this.deaths.fill(0);
  }
}

/** Rain streaks in a box that follows the camera, drawn as camera-facing quads stretched along the drops' relative velocity. */
export class Rain {
  readonly mesh: THREE.Mesh;
  readonly splashes: THREE.Mesh;
  private u = {
    time: uniform(0), cam: uniform(new THREE.Vector3()), camVel: uniform(new THREE.Vector3()), opacity: uniform(0),
    color: uniform(new THREE.Color(0xb8c6d6)), wind: uniform(new THREE.Vector3(2.2, 0, 0.6)), ground: uniform(0), splash: uniform(0),
  };
  private geo: THREE.InstancedBufferGeometry;
  private splashGeo: THREE.InstancedBufferGeometry;
  constructor(scene: THREE.Scene, readonly count: number) {
    const u = this.u;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.attributes.position);
    this.geo.setAttribute('uv', quad.attributes.uv);
    this.geo.instanceCount = 0;
    const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: true });
    const BOX = vec3(46, 28, 46);
    const s0 = hash(instanceIndex), s1 = hash(instanceIndex.add(7919)), s2 = hash(instanceIndex.add(15485));
    const speed = s0.mul(4).add(9); // terminal velocity of 2-5 mm drops, m/s
    const fall = vec3(u.wind.x, speed.negate(), u.wind.z);
    // Wrap each drop into the box around the camera.
    const p0 = vec3(s0, s1, s2).mul(BOX).add(fall.mul(u.time));
    const local = mod(p0.sub(u.cam), BOX).sub(BOX.mul(0.5));
    const centre = u.cam.add(local);
    // Velocity relative to the camera; the streak is what a 1/50 s exposure would record.
    const rel = fall.sub(u.camVel);
    const len = clamp(length(rel).mul(0.02), 0.25, 2.4).mul(s2.mul(0.4).add(0.8));
    const axis = normalize(rel);
    const toCam = normalize(cameraPosition.sub(centre));
    const side = normalize(cross(axis, toCam));
    const width = float(0.012).add(length(local).mul(0.0009));
    const world = centre.add(axis.mul(positionGeometry.y.mul(len))).add(side.mul(positionGeometry.x.mul(width)));
    mat.positionNode = world;
    const dist = length(local.xz);
    const across = float(1).sub(uv().x.sub(0.5).abs().mul(2));
    const along = smoothstep(0, 0.35, uv().y).mul(smoothstep(1, 0.6, uv().y));
    const near = smoothstep(0.5, 2.2, length(local));
    mat.colorNode = vec4(u.color, u.opacity.mul(across).mul(along).mul(near).mul(smoothstep(23, 12, dist)));
    keepSceneTargets(mat);
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;
    scene.add(this.mesh);

    // Splashes: each one lives for a short cycle at a random spot near the camera, then moves on.
    this.splashGeo = new THREE.InstancedBufferGeometry();
    const ring = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.splashGeo.index = ring.index;
    this.splashGeo.setAttribute('position', ring.attributes.position);
    this.splashGeo.setAttribute('uv', ring.attributes.uv);
    this.splashGeo.instanceCount = 0;
    const sm = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: true, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const period = s1.mul(0.25).add(0.35);
    const cyc = u.time.div(period).add(s0.mul(17));
    const n = floor(cyc), ph = fract(cyc);
    const rx = hash(n.mul(13.1).add(s0.mul(977))), rz = hash(n.mul(7.7).add(s2.mul(641)));
    const R = float(16);
    const pos = vec3(u.cam.x.add(rx.sub(0.5).mul(R.mul(2))), u.ground.add(0.035), u.cam.z.add(rz.sub(0.5).mul(R.mul(2))));
    const radius = ph.mul(0.22).add(0.02);
    sm.positionNode = pos.add(positionGeometry.mul(radius.mul(2)));
    const d = length(uv().sub(0.5)).mul(2);
    const ringA = smoothstep(0.65, 0.85, d).mul(smoothstep(1, 0.88, d));
    const fade = float(1).sub(ph).mul(smoothstep(R, R.mul(0.4), length(pos.xz.sub(u.cam.xz))));
    sm.colorNode = vec4(u.color.mul(1.15), ringA.mul(fade).mul(u.splash));
    keepSceneTargets(sm);
    this.splashes = new THREE.Mesh(this.splashGeo, sm);
    this.splashes.frustumCulled = false;
    this.splashes.renderOrder = 2;
    this.splashes.visible = false;
    scene.add(this.splashes);
  }
  set(intensity: number, light: number, density = 1) {
    this.mesh.visible = intensity > 0.01;
    this.splashes.visible = intensity > 0.01;
    this.geo.instanceCount = Math.round(this.count * Math.min(1, intensity) * density);
    this.splashGeo.instanceCount = Math.round(this.count * 0.12 * Math.min(1, intensity) * density);
    this.u.opacity.value = 0.42 * intensity;
    this.u.splash.value = 0.5 * intensity;
    this.u.color.value.setRGB(0.72, 0.78, 0.84).multiplyScalar(0.3 + light * 0.7);
  }
  update(dt: number, cam: THREE.Vector3, camVel: THREE.Vector3, ground: number) {
    if (!this.mesh.visible) return;
    this.u.time.value += dt;
    this.u.cam.value.copy(cam);
    this.u.camVel.value.lerp(camVel, Math.min(1, dt * 8));
    this.u.ground.value = ground;
  }
}

export class Effects {
  readonly skids: SkidMarks;
  readonly smoke: GpuParticles;
  readonly sparks: GpuParticles;
  readonly flames: GpuParticles;
  readonly rain: Rain;
  /** Suppresses rain under cover (tunnels). */
  covered = false;
  private rainLevel = 0;
  private rainLight = 1;
  private tmp = new THREE.Vector3();
  private tmpV = new THREE.Vector3();
  private lastCam = new THREE.Vector3();
  private camVel = new THREE.Vector3();
  private time = 0;
  /** Ambient light level for unlit smoke/dust (1 by day, lower at sunset and night). */
  light = 1;
  /** Ground height under the camera's target (for rain splashes). */
  ground = 0;
  /** Rain particle density from the graphics settings (0..1). */
  density = 1;
  constructor(scene: THREE.Scene, budget: number, private renderer: WebGPURenderer, soft = true) {
    this.skids = new SkidMarks(scene);
    // The GPU does the work, so pools can be several times the old CPU budgets.
    this.smoke = new GpuParticles(scene, Math.max(256, budget * 3), { additive: false, gravity: -0.4, drag: 0.8, lit: true, stretch: 0, soft, turbulence: 1.4 });
    this.sparks = new GpuParticles(scene, 768, { additive: true, gravity: 9.8, drag: 0.4, lit: false, stretch: 0.06, soft: false, turbulence: 0 });
    this.flames = new GpuParticles(scene, 384, { additive: true, gravity: 0, drag: 2, lit: false, stretch: 0, soft: false, turbulence: 0 });
    this.rain = new Rain(scene, Math.round(Math.max(2000, budget * 14)));
  }
  setRain(intensity: number, light: number) { this.rainLevel = intensity; this.rainLight = light; this.rain.set(intensity, light, this.density); }
  setSun(dir: THREE.Vector3, strength: number) { this.smoke.setLight(this.light, dir, strength); }
  /** Mist and droplets thrown up by tyres on a wet road: a dense rooster tail behind fast cars. */
  spray(p: THREE.Vector3, carVel: THREE.Vector3, speed: number, rate: number) {
    const k = this.light;
    const n = Math.random() < rate * Math.min(1, speed / 25) ? (speed > 30 ? 2 : 1) : 0;
    for (let i = 0; i < n; i++) {
      const v = this.tmpV.set(carVel.x * 0.35 + (Math.random() - 0.5) * 1.6, 0.6 + Math.random() * 1.6, carVel.z * 0.35 + (Math.random() - 0.5) * 1.6);
      this.smoke.emit(this.tmp.copy(p).setY(p.y + 0.12), v, 0.6 + Math.random() * 0.5, 0.45, 2.9, 0.8 * k, 0.84 * k, 0.88 * k, 0.09 + Math.min(0.14, speed / 380), (Math.random() - 0.5) * 2);
    }
  }
  tyre(p: THREE.Vector3, carVel: THREE.Vector3, slip: number, surface: Surface, rate: number) {
    if (slip < 0.35 || Math.random() > rate) return;
    const dusty = surface === Surface.Grass || surface === Surface.Dirt || surface === Surface.Sand;
    const v = this.tmpV.set(carVel.x * 0.15 + (Math.random() - 0.5) * 1.5, 0.6 + Math.random() * 0.8, carVel.z * 0.15 + (Math.random() - 0.5) * 1.5);
    const c = dusty ? [0.55, 0.45, 0.32] : [0.86, 0.86, 0.88];
    this.smoke.emit(this.tmp.copy(p).setY(p.y + 0.25), v, 1.4 + Math.random() * 1.2, 0.8, dusty ? 3.6 : 3.6, c[0], c[1], c[2], dusty ? 0.35 : 0.22 * slip, (Math.random() - 0.5) * 1.2);
  }
  spark(p: THREE.Vector3, speed: number) {
    const n = Math.min(48, Math.floor(speed * 1.6));
    for (let i = 0; i < n; i++) {
      this.sparks.emit(p, this.tmpV.set((Math.random() - 0.5) * 14, Math.random() * 6, (Math.random() - 0.5) * 14), 0.3 + Math.random() * 0.45, 0.05, -0.02, 4, 2.4, 0.8, 1);
    }
    for (let i = 0; i < 6; i++) this.smoke.emit(p, this.tmpV.set((Math.random() - 0.5) * 2, 1, (Math.random() - 0.5) * 2), 1.2, 1, 4, 0.5, 0.5, 0.52, 0.4);
  }
  flame(p: THREE.Vector3, back: THREE.Vector3, strength: number) {
    this.flames.emit(p, this.tmpV.copy(back).multiplyScalar(6 + Math.random() * 4), 0.12 + Math.random() * 0.08, 0.35 * strength, 0.3, 0.7, 1.1, 2, 0.9);
    this.flames.emit(p, this.tmpV.copy(back).multiplyScalar(3), 0.08, 0.22 * strength, 0.1, 2, 1.1, 0.4, 0.9);
  }
  update(dt: number, cam?: THREE.Vector3) {
    this.time += dt;
    if (cam) {
      if (dt > 0) this.camVel.copy(cam).sub(this.lastCam).divideScalar(dt);
      if (this.camVel.lengthSq() > 120 * 120) this.camVel.set(0, 0, 0); // a camera cut, not motion
      this.lastCam.copy(cam);
      const show = this.rainLevel > 0.01 && !this.covered;
      this.rain.mesh.visible = show;
      this.rain.splashes.visible = show;
      this.rain.update(dt, cam, this.camVel, this.ground);
    }
    this.smoke.update(this.renderer, dt, this.time);
    this.sparks.update(this.renderer, dt, this.time);
    this.flames.update(this.renderer, dt, this.time);
  }
  /** Particles alive across the pools (estimated; GPU state is not read back). */
  activeParticles() { return this.smoke.alive() + this.sparks.alive() + this.flames.alive(); }
  setViewport(_h: number, _fov: number) { /* sprites are sized in metres; nothing to rescale */ }
  setDensity(k: number) { this.density = k; this.rain.set(this.rainLevel, this.rainLight, k); }
  clear() { this.skids.clear(); this.smoke.clear(); this.sparks.clear(); this.flames.clear(); }
}
