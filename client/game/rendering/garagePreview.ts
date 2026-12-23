// The garage: a working tuning shop built around the car. Polished concrete that mirrors the car
// and the lights, painted block walls, roller doors, a two-post lift, tool chests, a workbench,
// tyre racks and overhead LED battens. The car's paint reflects the room itself (the environment
// map is captured from this scene), so finishes read the way they will on the street.
// Drag to orbit 360 degrees, scroll or pinch to zoom, or jump to a preset view; every customisation
// rebuilds the model live.

import * as THREE from 'three';
import { overlayDetail } from '../assets/assets';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { WebGPURenderer, PMREMGenerator, MeshStandardNodeMaterial } from 'three/webgpu';
import { reflector, texture, uv, vec2 } from 'three/tsl';
import { gpuCaps, pickBackend } from './gpu';
import { SHADOW_LAYER } from './materials';
import { buildCarModel, type CarModel } from '../vehicles/carModel';
import { loadVehicleAssets, vehicleAssetEvents } from '../vehicles/vehicleAssets';
import type { GarageConfig } from '../../../shared/upgrade-catalog/garage';
import { VEHICLE_BY_ID } from '../../../shared/vehicle-catalog/vehicles';
import { computeSpec } from '../../../shared/physics/spec';
import { mulberry32 } from '../../../shared/math/rng';
import { loadEnvironment } from '../world/environment';
import { loadPropModels } from '../assets/props';

export type GarageView = 'hero' | 'front' | 'side' | 'rear' | 'wheel' | 'top';

const VIEWS: Record<GarageView, { yaw: number; pitch: number; dist: number; y: number }> = {
  hero: { yaw: 0.68, pitch: 0.2, dist: 8.6, y: 0.62 },
  front: { yaw: 0, pitch: 0.1, dist: 7.6, y: 0.6 },
  side: { yaw: Math.PI / 2, pitch: 0.08, dist: 8.2, y: 0.6 },
  rear: { yaw: Math.PI - 0.5, pitch: 0.16, dist: 8.0, y: 0.62 },
  wheel: { yaw: 1.15, pitch: 0.1, dist: 4.4, y: 0.4 },
  top: { yaw: 0.5, pitch: 1.05, dist: 9.5, y: 0.5 },
};

const HALF = 15, HEIGHT = 6.4;

function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void, repeat?: [number, number]) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  return t;
}

function blotches(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number, n: number, rMin: number, rMax: number, dark: number, alpha: number) {
  const r = mulberry32(seed);
  for (let i = 0; i < n; i++) {
    const x = r() * w, y = r() * h, rad = rMin + r() * (rMax - rMin);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    const v = r() < dark ? 0 : 255;
    g.addColorStop(0, `rgba(${v},${v},${v},${alpha * (0.4 + r() * 0.6)})`);
    g.addColorStop(1, `rgba(${v},${v},${v},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
}

export class GaragePreview {
  private renderer: WebGPURenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(34, 1, 0.1, 120);
  private controls: OrbitControls;
  private model: CarModel | null = null;
  private key = '';
  private ro: ResizeObserver;
  private spin = 0.68;
  private interacted = false;
  private mirror: THREE.Object3D | null = null;
  private goal: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private disposables: { dispose(): void }[] = [];
  private fitDist = 8.6;
  private disposed = false;

  constructor(private canvas: HTMLCanvasElement) {
    // Same backend choice as the street (WebGPU where a real adapter exists, WebGL 2 otherwise):
    // the car's paint and glass are node materials that only the WebGPU renderer can draw.
    const settingsPref = (() => { try { return JSON.parse(localStorage.getItem('UzbekRace:settings:v1') ?? '{}').backend; } catch { return undefined; } })();
    this.renderer = new WebGPURenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance', forceWebGL: pickBackend(settingsPref ?? 'auto', gpuCaps()) === 'webgl2' });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.84;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.scene.background = new THREE.Color(0x07080a);
    this.scene.fog = new THREE.Fog(0x07080a, 22, 46);
    this.buildRoom();
    this.buildFloorMirror();
    void this.renderer.init().then(() => {
      if (this.disposed) return;
      // Reflections come from the room itself (captured before the car and mirror are added).
      const pmrem = new PMREMGenerator(this.renderer);
      const mirror = this.mirror;
      if (mirror) mirror.visible = false;
      const env = pmrem.fromScene(this.scene, 0.03, 0.1, 80, { position: new THREE.Vector3(0, 1.3, 0) });
      if (mirror) mirror.visible = true;
      if (!this.scene.environment) {
        this.scene.environment = env.texture;
        this.scene.environmentIntensity = 0.85;
      }
      this.disposables.push(env);
      pmrem.dispose();
      // A photographed workshop for the reflections in the paint once it has loaded (Poly Haven, CC0).
      void loadEnvironment('garage').then((e) => {
        if (!e || this.disposed) return;
        const pm = new PMREMGenerator(this.renderer);
        const rt = pm.fromEquirectangular(e.texture);
        pm.dispose();
        this.scene.environment = rt.texture;
        this.scene.environmentIntensity = 0.36;
        this.disposables.push(rt);
      });
    });
    void this.placeEquipment();

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 3.2;
    this.controls.maxDistance = 12.5;
    this.controls.minPolarAngle = 0.35;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.035;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = 0.7;
    this.controls.zoomSpeed = 0.8;
    this.controls.addEventListener('start', () => { this.interacted = true; this.goal = null; });
    this.place('hero', true);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();
    let last = performance.now();
    const loop = () => {
      const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (this.goal) {
        const k = 1 - Math.exp(-dt * 5);
        this.camera.position.lerp(this.goal.pos, k);
        this.controls.target.lerp(this.goal.target, k);
        if (this.camera.position.distanceTo(this.goal.pos) < 0.02) this.goal = null;
      } else if (!this.interacted) {
        // Slow showroom orbit until the player takes over.
        this.spin += dt * 0.12;
        const v = VIEWS.hero, d = this.fitDist;
        this.camera.position.set(Math.sin(this.spin) * Math.cos(v.pitch) * d, v.y + Math.sin(v.pitch) * d, -Math.cos(this.spin) * Math.cos(v.pitch) * d);
      }
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    // The renderer's own loop waits for the (asynchronous) backend start-up.
    void this.renderer.setAnimationLoop(loop);
  }

  // ------------------------------------------------------------------ room

  private buildRoom() {
    const add = <T extends THREE.Object3D>(o: T) => { this.scene.add(o); return o; };
    const own = <T extends { dispose(): void }>(d: T) => { this.disposables.push(d); return d; };
    const std = (p: THREE.MeshStandardMaterialParameters) => own(new THREE.MeshStandardMaterial(p));
    const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, shadow = true) => {
      const m = new THREE.Mesh(own(new THREE.BoxGeometry(w, h, d)), mat);
      m.position.set(x, y, z);
      m.castShadow = shadow;
      m.receiveShadow = true;
      return add(m);
    };

    // ---- walls: painted blockwork with a dark dado and a red coach line
    const wallTex = own(canvasTexture(512, 512, (ctx) => {
      ctx.fillStyle = '#8b8d90';
      ctx.fillRect(0, 0, 512, 512);
      const r = mulberry32(3);
      for (let y = 0; y < 512; y += 32) for (let x = -64; x < 512; x += 64) {
        const v = 132 + Math.floor(r() * 14);
        ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
        ctx.fillRect(x + ((y / 32) % 2) * 32 + 1, y + 1, 62, 30);
      }
      ctx.fillStyle = '#26282c';
      ctx.fillRect(0, 512 - 112, 512, 112);
      ctx.fillStyle = '#b3241f';
      ctx.fillRect(0, 512 - 124, 512, 10);
      blotches(ctx, 512, 512, 9, 60, 20, 90, 0.8, 0.12);
      overlayDetail(ctx, 'garage-wall', 256, 0.7);
    }, [6, 1]));
    const wallMat = std({ map: wallTex, roughness: 0.82 });
    for (const [x, z, ry] of [[0, -HALF, 0], [0, HALF, Math.PI], [-HALF, 0, Math.PI / 2], [HALF, 0, -Math.PI / 2]] as const) {
      const w = new THREE.Mesh(own(new THREE.PlaneGeometry(HALF * 2, HEIGHT)), wallMat);
      w.position.set(x, HEIGHT / 2, z);
      w.rotation.y = ry;
      w.receiveShadow = true;
      add(w);
    }
    const ceil = new THREE.Mesh(own(new THREE.PlaneGeometry(HALF * 2, HALF * 2)), std({ color: 0x1b1c1f, roughness: 0.9 }));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = HEIGHT;
    add(ceil);
    // Roof trusses.
    const steel = std({ color: 0x2c2f34, roughness: 0.55, metalness: 0.6 });
    for (let z = -12; z <= 12; z += 6) {
      box(HALF * 2, 0.22, 0.16, steel, 0, HEIGHT - 0.3, z, false);
      box(HALF * 2, 0.1, 0.12, steel, 0, HEIGHT - 0.95, z, false);
      for (let x = -13; x <= 13; x += 2.6) {
        const web = box(0.07, 0.95, 0.07, steel, x, HEIGHT - 0.62, z, false);
        web.rotation.z = (Math.round(x / 2.6) % 2 ? 1 : -1) * 0.75;
      }
    }

    // ---- overhead LED battens: the light sources, and the highlights that run along the bodywork
    const tube = own(new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.97, 0.92).multiplyScalar(7) }));
    const housing = std({ color: 0x15161a, roughness: 0.6, metalness: 0.5 });
    for (const x of [-3.2, 0, 3.2]) for (const z of [-4.6, 0.6, 5.8]) {
      box(0.28, 0.06, 3.6, housing, x, HEIGHT - 1.24, z, false);
      box(0.2, 0.03, 3.4, tube, x, HEIGHT - 1.285, z, false);
    }
    for (const x of [-10, 10]) for (const z of [-8, 0, 8]) {
      box(0.24, 0.06, 2.8, housing, x, HEIGHT - 1.24, z, false);
      box(0.16, 0.03, 2.6, tube, x, HEIGHT - 1.285, z, false);
    }
    const key = new THREE.SpotLight(0xfff4e6, 260, 30, 0.72, 0.75, 1.6);
    key.position.set(2.6, HEIGHT - 1.4, 3.2);
    key.castShadow = true;
    key.shadow.camera.layers.enable(SHADOW_LAYER); // the car's shadow stand-in
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.00025;
    key.shadow.radius = 6;
    add(key);
    add(key.target);
    const fill = new THREE.SpotLight(0xe6f0ff, 140, 30, 0.8, 0.9, 1.6);
    fill.position.set(-3.4, HEIGHT - 1.4, -3.8);
    add(fill);
    add(fill.target);
    for (const [x, z, i] of [[-10, 0, 26], [10, 0, 26], [0, -11, 18]] as const) {
      const p = new THREE.PointLight(0xfff0dc, i, 16, 1.8);
      p.position.set(x, HEIGHT - 1.6, z);
      add(p);
    }
    add(new THREE.HemisphereLight(0xb9c2d0, 0x1a1714, 0.28));

    // ---- back wall: two roller doors and the shop sign
    const doorTex = own(canvasTexture(256, 256, (ctx) => {
      for (let y = 0; y < 256; y += 16) {
        const g = ctx.createLinearGradient(0, y, 0, y + 16);
        g.addColorStop(0, '#6c7076'); g.addColorStop(0.55, '#4d5157'); g.addColorStop(1, '#2d3035');
        ctx.fillStyle = g;
        ctx.fillRect(0, y, 256, 16);
      }
      blotches(ctx, 256, 256, 5, 30, 10, 50, 0.9, 0.1);
    }));
    const doorMat = std({ map: doorTex, roughness: 0.45, metalness: 0.6 });
    for (const x of [-6.4, 6.4]) {
      box(5.2, 4.3, 0.12, doorMat, x, 2.15, -HALF + 0.08, false);
      box(5.6, 0.35, 0.3, steel, x, 4.45, -HALF + 0.16, false);
      for (const sx of [-1, 1]) box(0.16, 4.4, 0.2, std({ color: 0xc9a318, roughness: 0.6 }), x + sx * 2.7, 2.2, -HALF + 0.14, false);
    }
    const signTex = own(canvasTexture(1024, 256, (ctx) => {
      ctx.fillStyle = '#0c0d10';
      ctx.fillRect(0, 0, 1024, 256);
      ctx.fillStyle = '#ff3b30';
      ctx.beginPath();
      ctx.moveTo(70, 190); ctx.lineTo(150, 66); ctx.lineTo(196, 66); ctx.lineTo(116, 190); ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f4f5f7';
      ctx.font = 'italic 800 132px "Inter", "Helvetica Neue", Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText('UzbekRace', 220, 122);
      ctx.fillStyle = '#8f96a3';
      ctx.font = '600 30px "Inter", Arial, sans-serif';
      ctx.fillText('T U N I N G   W O R K S', 226, 212);
    }));
    const sign = new THREE.Mesh(own(new THREE.PlaneGeometry(6.4, 1.6)), own(new THREE.MeshStandardMaterial({ map: signTex, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 1.5, roughness: 0.4 })));
    sign.position.set(0, 4.35, -HALF + 0.12);
    add(sign);
    box(6.7, 1.9, 0.1, std({ color: 0x101114, roughness: 0.5, metalness: 0.5 }), 0, 4.35, -HALF + 0.05, false);

    // ---- two-post lift beside the bay
    const liftBlue = std({ color: 0x1f4f9c, roughness: 0.45, metalness: 0.4 });
    for (const z of [-1.5, 1.5]) {
      box(0.34, 3.9, 0.5, liftBlue, -7.4, 1.95, z - 6);
      box(0.9, 0.04, 1.0, steel, -7.4, 0.02, z - 6, false);
      const arm = box(1.5, 0.09, 0.14, steel, -6.6, 0.32, z - 6 + (z > 0 ? -0.5 : 0.5));
      arm.rotation.y = z > 0 ? 0.5 : -0.5;
      box(0.2, 0.05, 0.2, std({ color: 0x0c0c0d, roughness: 0.9 }), -5.95, 0.39, z - 6 + (z > 0 ? -0.86 : 0.86), false);
    }
    box(0.3, 0.2, 3.5, liftBlue, -7.4, 3.95, -6);

    // ---- right wall: workbench, pegboard, tool chest
    const wood = std({ color: 0x6b4a2c, roughness: 0.7 });
    box(1.0, 0.08, 5.2, wood, HALF - 0.7, 0.95, -4);
    for (const z of [-6.4, -4, -1.6]) box(0.9, 0.9, 0.08, steel, HALF - 0.7, 0.46, z, false);
    box(0.8, 0.04, 5.0, steel, HALF - 0.7, 0.3, -4, false);
    const pegTex = own(canvasTexture(1024, 512, (ctx) => {
      ctx.fillStyle = '#3a3c40';
      ctx.fillRect(0, 0, 1024, 512);
      ctx.fillStyle = '#26272a';
      for (let y = 12; y < 512; y += 24) for (let x = 12; x < 1024; x += 24) { ctx.beginPath(); ctx.arc(x, y, 2.4, 0, 7); ctx.fill(); }
      // Tool outlines: spanners, screwdrivers, hammers, a saw. Simple shop silhouettes.
      const r = mulberry32(21);
      ctx.lineCap = 'round';
      for (let i = 0; i < 13; i++) {
        const x = 50 + i * 54, len = 120 + r() * 150;
        ctx.strokeStyle = '#b9bdc4';
        ctx.lineWidth = 9 + r() * 5;
        ctx.beginPath(); ctx.moveTo(x, 60); ctx.lineTo(x, 60 + len); ctx.stroke();
        ctx.lineWidth = 20 + r() * 8;
        ctx.beginPath(); ctx.moveTo(x, 60); ctx.lineTo(x, 66); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, 54 + len); ctx.lineTo(x, 60 + len); ctx.stroke();
      }
      for (let i = 0; i < 7; i++) {
        const x = 770 + i * 34;
        ctx.strokeStyle = ['#c43c30', '#d9a21b', '#2a6fb5'][i % 3];
        ctx.lineWidth = 14;
        ctx.beginPath(); ctx.moveTo(x, 70); ctx.lineTo(x, 140); ctx.stroke();
        ctx.strokeStyle = '#b9bdc4';
        ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(x, 140); ctx.lineTo(x, 250 + r() * 60); ctx.stroke();
      }
      ctx.fillStyle = '#b9bdc4';
      ctx.fillRect(60, 380, 300, 26);
      ctx.fillStyle = '#6b4a2c';
      ctx.fillRect(360, 366, 90, 54);
      ctx.strokeStyle = '#d9a21b'; ctx.lineWidth = 12;
      for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(560 + i * 90, 400, 30, 0, 7); ctx.stroke(); }
    }));
    const peg = new THREE.Mesh(own(new THREE.PlaneGeometry(5.0, 2.2)), std({ map: pegTex, roughness: 0.7 }));
    peg.position.set(HALF - 0.06, 2.6, -4);
    peg.rotation.y = -Math.PI / 2;
    add(peg);
    const red = std({ color: 0xa31e1a, roughness: 0.35, metalness: 0.5 });
    const chest = (x: number, z: number, ry: number) => {
      const g = new THREE.Group();
      const base = new THREE.Mesh(own(new THREE.BoxGeometry(1.5, 0.95, 0.62)), red);
      base.position.y = 0.6;
      const top = new THREE.Mesh(own(new THREE.BoxGeometry(1.4, 0.5, 0.55)), red);
      top.position.y = 1.35;
      g.add(base, top);
      for (let i = 0; i < 6; i++) {
        const pull = new THREE.Mesh(own(new THREE.BoxGeometry(1.2, 0.025, 0.03)), steel);
        pull.position.set(0, i < 4 ? 0.28 + i * 0.22 : 1.2 + (i - 4) * 0.2, 0.32);
        g.add(pull);
      }
      for (const sx of [-0.6, 0.6]) for (const sz of [-0.22, 0.22]) {
        const wheel = new THREE.Mesh(own(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 10)), std({ color: 0x0c0c0d, roughness: 0.9 }));
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(sx, 0.06, sz);
        g.add(wheel);
      }
      g.position.set(x, 0, z);
      g.rotation.y = ry;
      g.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
      add(g);
    };
    chest(HALF - 1.0, 2.4, -Math.PI / 2);
    chest(7.6, -HALF + 1.0, 0);

    // ---- front wall: a steel bench for the toolboxes, lit by a wall washer
    box(3.0, 0.06, 0.8, steel, 5.6, 0.9, 14.25);
    for (const x of [4.25, 6.95]) box(0.06, 0.88, 0.7, steel, x, 0.44, 14.25, false);
    box(2.9, 0.03, 0.7, steel, 5.6, 0.25, 14.25, false);
    const wash = new THREE.SpotLight(0xfff2e0, 70, 20, 0.62, 0.7, 1.6);
    wash.position.set(0, HEIGHT - 0.6, 9.5);
    wash.target.position.set(0, 1.4, HALF);
    add(wash);
    add(wash.target);

    // ---- left wall: tyre racks, oil drums, shelving
    const rubber = std({ color: 0x0e0e10, roughness: 0.92 });
    const tyre = own(new THREE.TorusGeometry(0.24, 0.115, 10, 22));
    const stack = (x: number, z: number, n: number) => {
      for (let i = 0; i < n; i++) {
        const t = new THREE.Mesh(tyre, rubber);
        t.rotation.x = Math.PI / 2;
        t.position.set(x + (i % 2) * 0.02, 0.115 + i * 0.235, z);
        t.castShadow = true;
        add(t);
      }
    };
    stack(-HALF + 0.9, 4.6, 5); stack(-HALF + 0.9, 5.5, 4); stack(-HALF + 1.7, 5.1, 3); stack(9.6, 9.5, 4);
    const rack = std({ color: 0x3a3d43, roughness: 0.5, metalness: 0.6 });
    for (const y of [1.1, 2.1, 3.1]) {
      box(0.6, 0.05, 4.2, rack, -HALF + 0.4, y, -2.5, false);
      for (let k = 0; k < 6; k++) {
        const t = new THREE.Mesh(tyre, rubber);
        t.position.set(-HALF + 0.45, y + 0.38, -4.3 + k * 0.72);
        t.rotation.y = Math.PI / 2;
        add(t);
      }
    }
    for (const z of [-4.6, -0.4]) box(0.06, 3.5, 0.06, rack, -HALF + 0.65, 1.75, z, false);
    const drum = own(new THREE.CylinderGeometry(0.29, 0.29, 0.88, 18));
    for (const [x, z, col] of [[-HALF + 0.8, 8.6, 0x1c4f8a], [-HALF + 1.5, 9.0, 0x1c4f8a], [-HALF + 0.9, 9.5, 0x2a7a4a], [11.5, -HALF + 0.9, 0x8a8d92]] as const) {
      const d = new THREE.Mesh(drum, std({ color: col, roughness: 0.45, metalness: 0.5 }));
      d.position.set(x, 0.44, z);
      d.castShadow = true;
      add(d);
    }
    // Cones, a trolley jack and a creeper near the bay.
    const coneMat = std({ color: 0xe2571a, roughness: 0.6 });
    const cone = own(new THREE.ConeGeometry(0.16, 0.5, 14));
    for (const [x, z] of [[4.6, -5.2], [5.1, -4.5], [-4.9, 5.0]] as const) {
      const c = new THREE.Mesh(cone, coneMat);
      c.position.set(x, 0.27, z);
      c.castShadow = true;
      add(c);
      box(0.36, 0.03, 0.36, coneMat, x, 0.015, z, false);
    }
    box(0.34, 0.16, 0.95, red, 5.4, 0.1, 4.6);
    const handle = box(0.03, 0.03, 1.0, steel, 5.4, 0.42, 5.3, false);
    handle.rotation.x = -0.7;
  }

  /** Workshop equipment (photographed models) along the walls the default views look at. */
  private async placeEquipment() {
    const models = await loadPropModels('garage');
    if (this.disposed) return;
    const put = (kind: string, x: number, y: number, z: number, ry = 0, s = 1) => {
      for (const { geo, mat } of models.get(kind) ?? []) {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, y, z);
        m.rotation.y = ry;
        m.scale.setScalar(s);
        m.castShadow = true;
        m.receiveShadow = true;
        this.scene.add(m);
        this.disposables.push(geo, mat);
      }
    };
    // Front wall (behind the car in the default view): bench with boxes, welding cart, generator, stock.
    put('welder', -3.6, 0, 12.9, 2.6);
    put('generator', 2.2, 0, 12.6, 0.4);
    put('toolbox', 5.1, 0.92, 14.25, Math.PI);
    put('toolbox', 6.0, 0.92, 14.2, Math.PI + 0.2);
    put('crate', 7.6, 0, 14.1, 0.1);
    put('crate', 7.6, 0.265, 14.1, -0.05);
    put('crate', 8.15, 0, 14.0, 1.5);
    put('box', 9.4, 0, 13.9, 0.3);
    put('box', 9.45, 0.34, 13.95, 0.1);
    put('box', 10.2, 0, 13.7, 1.2);
    put('barrel', -6.6, 0, 13.6);
    put('barrel', -7.4, 0, 13.9, 1);
    put('barrel', -12.6, 0, 7.6, 2);
    // Back wall, either side of the doors.
    put('generator', 10.6, 0, -13.2, -0.3);
    put('crate', -10.6, 0, -13.9, 0.2);
    put('crate', -10.0, 0, -13.9, -0.1);
    put('box', -11.4, 0, -13.7, 0.5);
  }

  /** Polished concrete: a true mirror under a mostly opaque slab, so reflections are soft but real. */
  private buildFloorMirror() {
    // A planar reflection at half resolution, blended under a mostly opaque slab, so reflections are soft but real.
    const mirror = reflector({ resolutionScale: 0.5 });
    mirror.target.rotateX(-Math.PI / 2);
    this.scene.add(mirror.target);
    this.mirror = mirror.target;
    const tex = canvasTexture(1024, 1024, (ctx) => {
      ctx.fillStyle = '#4e5054';
      ctx.fillRect(0, 0, 1024, 1024);
      blotches(ctx, 1024, 1024, 4, 260, 30, 190, 0.55, 0.07);
      blotches(ctx, 1024, 1024, 8, 40, 8, 40, 1, 0.28);
      overlayDetail(ctx, 'garage-floor', 205, 0.85);
      // Saw-cut joints.
      ctx.strokeStyle = 'rgba(20,20,22,0.75)';
      ctx.lineWidth = 2;
      for (let i = 1; i < 5; i++) { ctx.beginPath(); ctx.moveTo(i * 204.8, 0); ctx.lineTo(i * 204.8, 1024); ctx.moveTo(0, i * 204.8); ctx.lineTo(1024, i * 204.8); ctx.stroke(); }
      // The bay: hazard-striped border and a turntable ring.
      const cx = 512, cy = 512, s = 1024 / (HALF * 2);
      ctx.save();
      ctx.translate(cx, cy);
      const bw = 5.4 * s, bl = 8.6 * s;
      ctx.strokeStyle = '#d9a21b';
      ctx.lineWidth = 0.16 * s;
      ctx.setLineDash([0.5 * s, 0.32 * s]);
      ctx.strokeRect(-bw / 2, -bl / 2, bw, bl);
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(235,236,240,0.5)';
      ctx.lineWidth = 0.06 * s;
      ctx.beginPath(); ctx.arc(0, 0, 3.45 * s, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = 'rgba(235,236,240,0.5)';
      ctx.font = `800 ${Math.round(0.9 * s)}px Inter, Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('01', 0, bl / 2 + 1.25 * s);
      ctx.restore();
      // Tyre scuffs leading in from the doors.
      ctx.strokeStyle = 'rgba(10,10,10,0.22)';
      ctx.lineWidth = 0.2 * s;
      for (const dx of [-0.78, 0.78]) { ctx.beginPath(); ctx.moveTo(cx + dx * s, 0); ctx.bezierCurveTo(cx + dx * s, 300, cx + dx * s * 1.1, 380, cx + dx * s, 430); ctx.stroke(); }
    });
    const slabMat = new MeshStandardNodeMaterial({ map: tex, roughness: 0.38, metalness: 0.05 });
    // Polished concrete: a little of the mirror, slightly smeared by the surface's own grain.
    const grain = texture(tex, uv().mul(7)).r.sub(0.3).mul(0.012);
    mirror.uvNode = mirror.uvNode!.add(vec2(grain, grain.mul(0.7)));
    slabMat.emissiveNode = mirror.rgb.mul(0.085);
    const slab = new THREE.Mesh(new THREE.PlaneGeometry(HALF * 2, HALF * 2), slabMat);
    slab.rotation.x = -Math.PI / 2;
    slab.position.y = 0.004;
    slab.receiveShadow = true;
    this.scene.add(slab);
    this.disposables.push(tex, slab.geometry, slabMat, { dispose: () => mirror.dispose() });
  }

  // ------------------------------------------------------------------ camera

  private place(view: GarageView, snap = false) {
    const v = VIEWS[view];
    const d = view === 'wheel' ? v.dist : Math.max(v.dist, this.fitDist * (v.dist / VIEWS.hero.dist));
    const target = new THREE.Vector3(view === 'wheel' ? 0.85 : 0, v.y, view === 'wheel' ? -1.25 : 0);
    const pos = new THREE.Vector3(Math.sin(v.yaw) * Math.cos(v.pitch) * d, v.y + Math.sin(v.pitch) * d, -Math.cos(v.yaw) * Math.cos(v.pitch) * d).add(new THREE.Vector3(target.x, 0, target.z));
    if (snap) { this.camera.position.copy(pos); this.controls.target.copy(target); this.goal = null; } else this.goal = { pos, target };
  }

  /** Glide to a preset viewpoint (front, side, rear, wheel close-up, top). */
  focus(view: GarageView) {
    this.interacted = true;
    this.place(view);
  }

  private resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // Keep the whole car in frame on narrow stages.
    const fit = 3.1 / (Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * Math.min(1.7, this.camera.aspect));
    this.fitDist = THREE.MathUtils.clamp(fit, 7.6, 12);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    if (!this.interacted) this.camera.position.copy(this.controls.target).addScaledVector(dir, this.fitDist);
  }

  private last: { cfg: GarageConfig; plate?: string } | null = null;
  private listening = false;
  private onAssets = () => { if (this.last) { this.key = ''; this.set(this.last.cfg, this.last.plate); } };

  set(cfg: GarageConfig, plate?: string) {
    this.last = { cfg, plate };
    if (!this.listening) { this.listening = true; vehicleAssetEvents.addEventListener('change', this.onAssets); void loadVehicleAssets(); }
    const key = JSON.stringify(cfg) + (plate ?? '');
    if (key === this.key) return;
    this.key = key;
    const def = VEHICLE_BY_ID.get(cfg.vehicleId);
    if (!def) return;
    const spec = computeSpec(def, cfg.upgrades);
    const old = this.model;
    const m = buildCarModel(def, cfg.cosmetics, cfg.upgrades, { interior: true, plateText: plate ?? cfg.cosmetics.plate, number: 7 });
    // Rest the car on the floor: the group's origin is the centre of gravity. Front faces the camera's hero side.
    m.group.position.y = spec.cgHeight + spec.wheelRadius + 0.004;
    m.group.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh && mesh !== m.shadow && mesh !== m.underglow) mesh.receiveShadow = true; });
    m.shadow.visible = false; // the spotlight casts the real thing here
    m.mats.head.emissiveIntensity = 2.4;
    m.mats.tail.emissiveIntensity = 1.3;
    if (m.underglow) (m.underglow.material as THREE.MeshBasicMaterial).opacity = 0.9;
    this.scene.add(m.group);
    if (old) { old.group.removeFromParent(); old.dispose(); }
    this.model = m;
  }

  dispose() {
    this.disposed = true;
    vehicleAssetEvents.removeEventListener('change', this.onAssets);
    void this.renderer.setAnimationLoop(null);
    this.ro.disconnect();
    this.controls.dispose();
    this.model?.dispose();
    for (const d of this.disposables) d.dispose();
    this.mirror = null;
    this.renderer.dispose();
  }
}


