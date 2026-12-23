// Sky dome with volumetric-looking clouds, sun/moon key light, ambient fill, fog and image-based
// reflections for four times of day and four weather types.
//
// Light balance: the sun is the key light and the only shadow caster. The environment map is
// rendered WITHOUT the sun disc (a disc in the map acts as a second, unshadowed sun and flattens
// everything), so shadows keep roughly a 4:1 contrast against sunlit ground on a clear noon.

import * as THREE from 'three';
import { SkyMesh } from 'three/examples/jsm/objects/SkyMesh.js';
import { PMREMGenerator, PointsNodeMaterial, type WebGPURenderer, type RenderTarget } from 'three/webgpu';
import { instancedBufferAttribute, uv, smoothstep, length, float, hash, instanceIndex, time, sin, vec3, uniform, positionWorld, cameraPosition, normalize, dot, saturate, pow, exp, max, abs, select, mix, fog as fogNodeFn } from 'three/tsl';
import { CSMShadowNode } from 'three/examples/jsm/csm/CSMShadowNode.js';
import { SHADOW_LAYER } from '../rendering/materials';

/** The sky's parameters are uniform nodes on the mesh itself. */
type SkyU = Record<'turbidity' | 'rayleigh' | 'mieCoefficient' | 'mieDirectionalG' | 'sunPosition' | 'cloudScale' | 'cloudSpeed' | 'cloudCoverage' | 'cloudDensity' | 'cloudElevation' | 'showSunDisc', { value: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
const skyU = (s: SkyMesh) => s as unknown as SkyU;
import type { TimeOfDay, Weather } from '../../../shared/configuration/game';
import { environmentNow, loadEnvironment, type EnvKey } from './environment';

interface Look {
  elevation: number; azimuth: number; turbidity: number; rayleigh: number; mie: number; mieG: number;
  sun: number; sunColor: number; hemiSky: number; hemiGround: number; hemi: number; env: number;
  fog: number; fogDensity: number; exposure: number; night: number; clouds: number;
  /** Strength of the photographed environment (normalised to a mean radiance of 1). */
  hdr: number;
}

const LOOKS: Record<TimeOfDay, Look> = {
  morning: { elevation: 24, azimuth: 96, turbidity: 2.0, rayleigh: 1.35, mie: 0.0016, mieG: 0.78, sun: 8.2, sunColor: 0xffd9ae, hemiSky: 0xd6cfc6, hemiGround: 0x5a4f44, hemi: 0.4, env: 0.55, fog: 0xc7cfd6, fogDensity: 0.0008, exposure: 0.46, night: 0, clouds: 0.34, hdr: 0.9 },
  day: { elevation: 54, azimuth: 150, turbidity: 2.6, rayleigh: 1.05, mie: 0.004, mieG: 0.82, sun: 9.0, sunColor: 0xfff0dc, hemiSky: 0xd9d6cf, hemiGround: 0x6a5f52, hemi: 0.44, env: 0.5, fog: 0xb1c2d4, fogDensity: 0.00055, exposure: 0.5, night: 0, clouds: 0.3, hdr: 1.0 },
  sunset: { elevation: 5.5, azimuth: 248, turbidity: 7.5, rayleigh: 2.6, mie: 0.011, mieG: 0.9, sun: 6.2, sunColor: 0xff9a55, hemiSky: 0xd9a48f, hemiGround: 0x33262a, hemi: 0.34, env: 0.8, fog: 0xc08a72, fogDensity: 0.0009, exposure: 0.52, night: 0.35, clouds: 0.42, hdr: 0.9 },
  night: { elevation: -14, azimuth: 205, turbidity: 2, rayleigh: 0.35, mie: 0.002, mieG: 0.8, sun: 1.1, sunColor: 0xb8c4e6, hemiSky: 0x4a5368, hemiGround: 0x1b1a22, hemi: 1.8, env: 1.5, fog: 0x0c1424, fogDensity: 0.0011, exposure: 1.9, night: 1, clouds: 0.3, hdr: 0.07 },
};

interface WeatherLook { clouds: number | null; density: number; sun: number; hemi: number; fog: number; turbidity: number; desat: number; wet: number; rain: number; exposure: number }

const WEATHER: Record<Weather, WeatherLook> = {
  clear: { clouds: null, density: 0.45, sun: 1, hemi: 1, fog: 1, turbidity: 0, desat: 0, wet: 0, rain: 0, exposure: 1 },
  cloudy: { clouds: 0.8, density: 0.9, sun: 0.3, hemi: 1.9, fog: 1.6, turbidity: 6, desat: 0.45, wet: 0, rain: 0, exposure: 1.12 },
  rain: { clouds: 1, density: 1.0, sun: 0.1, hemi: 1.45, fog: 3.2, turbidity: 12, desat: 0.7, wet: 1, rain: 1, exposure: 0.95 },
  fog: { clouds: 0.62, density: 0.7, sun: 0.35, hemi: 1.8, fog: 9, turbidity: 9, desat: 0.6, wet: 0.25, rain: 0, exposure: 1.1 },
};

export interface SkyState {
  night: number; // 0 day .. 1 night
  wet: number; // 0 dry .. 1 soaked
  rain: number; // rain intensity
  sunStrength: number; // 0..1 how much direct light there is (drives shadow-dependent effects)
  ambient: number; // 0..1 brightness for unlit particles
  saturation: number; // colour-grade saturation
}

const grey = new THREE.Color();
function desaturate(c: THREE.Color, k: number) {
  const l = c.r * 0.3 + c.g * 0.55 + c.b * 0.15;
  grey.setRGB(l, l, l);
  return c.lerp(grey, k);
}

export class SkySystem {
  readonly sky = new SkyMesh();
  readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  readonly hemi = new THREE.HemisphereLight(0xbfd8ff, 0x5b5146, 0.7);
  readonly stars: THREE.Sprite;
  private starMat: PointsNodeMaterial;
  readonly state: SkyState = { night: 0, wet: 0, rain: 0, sunStrength: 1, ambient: 1, saturation: 1.06 };
  /** Prefiltered environment for materials that want their own reflection strength (car paint, glass). */
  env: THREE.Texture | null = null;
  readonly sunDir = new THREE.Vector3(0, 1, 0);
  private envRT: RenderTarget | null = null;
  private csm: CSMShadowNode | null = null;
  private cascades = 1;
  private flash = 0;
  private nextFlash = 8;
  private baseHemi = 0.3;
  private lightning = new THREE.Color(0xdfe8ff);
  /** Height fog with sun in-scattering (High and up): denser in the street canyons than up at the
   *  rooftops, and glowing towards the sun. Evaluated analytically per pixel, not ray-marched. */
  private fogU = { color: uniform(new THREE.Color()), sun: uniform(new THREE.Color()), dir: uniform(new THREE.Vector3(0, 1, 0)), density: uniform(0.0008), falloff: uniform(0.011), scatter: uniform(0.6) };
  private heightFog = (() => {
    const u = this.fogU;
    const ray = positionWorld.sub(cameraPosition);
    const dist = length(ray);
    const dir = ray.div(max(dist, 1e-3));
    // Mean of exp(-k·h) along the ray from the camera's height (closed form; linear near dy = 0).
    const k = u.falloff, h0 = max(cameraPosition.y, 0), kd = k.mul(dir.y).mul(dist);
    const mean = exp(k.mul(h0).negate()).mul(select(abs(kd).lessThan(1e-3), float(1).sub(kd.mul(0.5)), float(1).sub(exp(kd.negate())).div(kd)));
    const od = u.density.mul(dist);
    const factor = float(1).sub(exp(od.mul(od).mul(mean).mul(1.6).negate()));
    const toward = pow(saturate(dot(normalize(dir), u.dir)), 6);
    const col = mix(u.color, u.sun, toward.mul(u.scatter));
    return fogNodeFn(col, factor);
  })();
  private volumetric = false;

  /** Volumetric-style height fog on or off (the graphics preset's `volumetric`). */
  setVolumetric(on: boolean) {
    this.volumetric = on;
    (this.scene as THREE.Scene & { fogNode: unknown }).fogNode = on ? this.heightFog : null;
  }

  constructor(private scene: THREE.Scene) {
    this.sky.scale.setScalar(20000);
    this.sky.frustumCulled = false;
    scene.add(this.sky, this.sun, this.sun.target, this.hemi);
    this.sun.castShadow = true;
    // Shadow-only stand-ins (SHADOW_LAYER) cast here; the cascades copy this camera's layers.
    this.sun.shadow.camera.layers.enable(SHADOW_LAYER);
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.05;
    this.sun.shadow.radius = 2.2;
    // Stars for clear nights.
    const n = 2200;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      pos.set([Math.cos(a) * r * 9000, Math.abs(u) * 9000 + 500, Math.sin(a) * r * 9000], i * 3);
    }
    // WebGPU only draws 1-pixel point primitives, so stars are instanced camera-facing sprites.
    const m = new PointsNodeMaterial({ transparent: true, opacity: 0, depthWrite: false, fog: false, sizeAttenuation: true });
    m.positionNode = instancedBufferAttribute(new THREE.InstancedBufferAttribute(pos, 3));
    const seed = hash(instanceIndex);
    m.sizeNode = float(9).add(seed.mul(9));
    const twinkle = sin(time.mul(seed.mul(3).add(1.5)).add(seed.mul(40))).mul(0.25).add(0.75);
    const disc = smoothstep(0.5, 0.15, length(uv().sub(0.5)));
    m.colorNode = vec3(0.87, 0.91, 1).mul(twinkle);
    m.opacityNode = disc;
    this.starMat = m;
    this.stars = new THREE.Sprite(m as unknown as THREE.SpriteMaterial);
    this.stars.count = n;
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -1;
    scene.add(this.stars);
  }

  apply(tod: TimeOfDay, weather: Weather, renderer: WebGPURenderer, shadowMap: number, shadowRange: number, fogScale: number, cascades = 1, camera?: THREE.PerspectiveCamera) {
    const L = LOOKS[tod] ?? LOOKS.day;
    const W = WEATHER[weather] ?? WEATHER.clear;
    const u = skyU(this.sky);
    u.turbidity.value = L.turbidity + W.turbidity;
    u.rayleigh.value = L.rayleigh * (1 - W.desat * 0.6);
    u.mieCoefficient.value = L.mie * (1 + W.turbidity * 0.25);
    u.mieDirectionalG.value = L.mieG;
    const coverage = W.clouds ?? L.clouds;
    u.cloudCoverage.value = coverage;
    u.cloudDensity.value = W.density;
    u.cloudScale.value = 0.00022;
    u.cloudSpeed.value = 0.00004 + W.rain * 0.00006;
    u.cloudElevation.value = 0.5 + W.rain * 0.2;
    u.showSunDisc.value = W.sun > 0.5 ? 1 : 0;
    const phi = THREE.MathUtils.degToRad(90 - L.elevation);
    const theta = THREE.MathUtils.degToRad(L.azimuth);
    const skySun = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
    u.sunPosition.value.copy(skySun);
    // At night the key light is the moon, from high up.
    const lightDir = L.night >= 1 ? new THREE.Vector3(-0.35, 0.78, 0.5).normalize() : skySun.clone();
    if (lightDir.y < 0.1) lightDir.y = 0.1;
    this.sunDir.copy(lightDir.normalize());
    this.sun.color.set(L.sunColor);
    desaturate(this.sun.color, W.desat * 0.7);
    this.sun.intensity = L.sun * W.sun;
    this.hemi.color.set(L.hemiSky);
    desaturate(this.hemi.color, W.desat);
    this.hemi.groundColor.set(L.hemiGround);
    this.baseHemi = L.hemi * (L.night >= 1 ? 1 + (W.hemi - 1) * 0.25 : W.hemi);
    this.hemi.intensity = this.baseHemi;
    const fog = new THREE.Color(L.fog);
    desaturate(fog, W.desat);
    if (W.sun < 0.5 && L.night < 1) fog.multiplyScalar(0.8);
    this.scene.fog = new THREE.FogExp2(fog, L.fogDensity * W.fog * fogScale);
    this.fogU.color.value.copy(fog);
    this.fogU.density.value = L.fogDensity * W.fog * fogScale;
    this.fogU.sun.value.set(L.sunColor).multiplyScalar(L.night >= 1 ? 0.15 : 1.6 * W.sun + 0.3).lerp(fog, W.desat * 0.6);
    this.fogU.dir.value.copy(skySun);
    this.fogU.scatter.value = L.night >= 1 ? 0.2 : 0.75;
    // Rain and fog hang lower and thicker; a clear day thins out quickly with height.
    this.fogU.falloff.value = W.fog > 2 ? 0.006 : 0.012;
    renderer.toneMappingExposure = L.exposure * (L.night >= 1 ? 1 + (W.exposure - 1) * 0.4 : W.exposure);
    this.starMat.opacity = L.night >= 1 ? Math.max(0, 0.9 - coverage * 1.1) : 0;
    this.sun.shadow.mapSize.set(shadowMap, shadowMap);
    this.sun.castShadow = this.sun.intensity > 0.25;
    this.setCascades(cascades, shadowRange, camera);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -shadowRange;
    cam.right = cam.top = shadowRange;
    cam.near = 1;
    cam.far = 700;
    cam.updateProjectionMatrix();
    this.state.night = L.night;
    this.state.wet = W.wet;
    this.state.saturation = 1.08 - W.desat * 0.42;
    this.state.rain = W.rain;
    this.state.sunStrength = Math.min(1, (L.sun * W.sun) / 9) * (L.night >= 1 ? 0.3 : 1);
    this.state.ambient = L.night >= 1 ? 0.3 : (tod === 'sunset' ? 0.72 : 1) * (1 - W.desat * 0.3);
    this.flash = 0;
    const key: EnvKey = L.night >= 1 ? 'night' : W.sun < 0.5 ? 'overcast' : tod === 'sunset' ? 'sunset' : tod === 'morning' ? 'morning' : 'day';
    this.envKey = key;
    this.buildEnvironment(renderer, L, W, coverage, key);
  }

  private envKey: EnvKey = 'day';

  /**
   * Cascaded shadow maps on High and up: sharp shadows near the car and shadows out to the far
   * end of the street, from the same map size. One cascade is a single map that follows the car.
   */
  private setCascades(n: number, range: number, camera?: THREE.Camera) {
    if (n === this.cascades && (n <= 1 || this.csm)) return;
    this.cascades = n;
    this.csm?.dispose();
    this.csm = null;
    const sh = this.sun.shadow as THREE.DirectionalLightShadow & { shadowNode?: unknown };
    if (n > 1 && camera) { // a camera is required: CSM splits the main view's frustum
      const csm = new CSMShadowNode(this.sun, { cascades: n, maxFar: range * 4.5, mode: 'practical', lightMargin: 120 });
      csm.fade = true;
      // The node adopts the first camera that renders it (the main view) when it is first built.
      this.csm = csm;
      sh.shadowNode = csm;
    } else {
      sh.shadowNode = undefined;
    }
  }

  /** CSM keeps its frustums in step with the camera's projection (the chase camera's fov changes with speed). */
  updateCascades() { if (this.csm?.camera) this.csm.updateFrustums(); }

  /** Turn the photographed environment so its bright (sun) side is where the game's sun is. */
  envRotation(sunAzimuth: number | null) {
    if (sunAzimuth === null) return 0;
    return sunAzimuth - Math.atan2(this.sunDir.z, this.sunDir.x);
  }

  /** Reflections and ambient fill: the same sky (no sun disc), a ground band and, at night, city glow. */
  private buildEnvironment(renderer: WebGPURenderer, L: Look, W: WeatherLook, coverage: number, key: EnvKey) {
    // PMREM needs a running device: build once the renderer has started (asynchronous on WebGPU).
    if (!renderer.hasInitialized()) {
      void renderer.init().then(() => { if (this.envKey === key) this.buildEnvironment(renderer, L, W, coverage, key); });
      return;
    }
    // A photographed city environment when it is loaded; the synthetic one below until then.
    const hdr = environmentNow(key);
    if (hdr === undefined) void loadEnvironment(key).then((e) => { if (e && this.envKey === key) this.buildEnvironment(renderer, L, W, coverage, key); });
    if (hdr) {
      const pm = new PMREMGenerator(renderer);
      this.envRT?.dispose();
      this.envRT = pm.fromEquirectangular(hdr.texture);
      pm.dispose();
      this.env = this.envRT.texture;
      this.scene.environment = this.env;
      this.scene.environmentRotation.set(0, this.envRotation(hdr.sunAzimuth), 0);
      this.scene.environmentIntensity = L.hdr * (L.night >= 1 ? 1 : 1 + W.desat * 0.25);
      return;
    }
    this.scene.environmentRotation.set(0, 0, 0);
    const u = skyU(this.sky);
    const pmrem = new PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    const skyCopy = new SkyMesh();
    skyCopy.scale.setScalar(1000);
    const cu = skyU(skyCopy);
    for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'cloudScale', 'cloudElevation'] as const) cu[k].value = u[k].value;
    // Light the world with a paler sky than the one on screen: a saturated blue dome turns every
    // shadow navy, where the eye (and a camera's white balance) reads open shade as nearly neutral.
    if (L.night < 1) cu.rayleigh.value = u.rayleigh.value * THREE.MathUtils.lerp(1, 0.42, THREE.MathUtils.clamp((L.elevation - 8) / 30, 0, 1));
    cu.cloudCoverage.value = coverage;
    cu.cloudDensity.value = W.density;
    cu.showSunDisc.value = 0;
    cu.sunPosition.value.copy(u.sunPosition.value);
    envScene.add(skyCopy);
    // The lower hemisphere: streets and buildings as seen in reflections, lit roughly like the ground.
    const groundCol = new THREE.Color(L.night >= 1 ? 0x05070a : 0x3b3a38).multiplyScalar(L.night >= 1 ? 1 : 0.35 + 0.65 * Math.min(1, (L.sun * W.sun) / 9 + 0.25));
    const ground = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), new THREE.MeshBasicMaterial({ color: groundCol, side: THREE.BackSide }));
    envScene.add(ground);
    // A ring of buildings around the horizon. Car paint and glass reflect it, which is what gives
    // bodywork its contrast: bright sky on top surfaces, darker architecture along the flanks.
    const sunK = Math.min(1, (L.sun * W.sun) / 9);
    const sunH = new THREE.Vector2(this.sunDir.x, this.sunDir.z);
    if (sunH.lengthSq() > 1e-6) sunH.normalize();
    const lit = new THREE.Color(L.sunColor), shade = new THREE.Color(L.hemiSky);
    const unit = new THREE.BoxGeometry(1, 1, 1);
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2 + rnd() * 0.08;
      const r = 300 + rnd() * 120;
      const h = 35 + Math.pow(rnd(), 2.2) * 230;
      const w = 34 + rnd() * 40;
      const facing = Math.max(0, -(Math.cos(a) * sunH.x + Math.sin(a) * sunH.y));
      const tone = 0.16 + rnd() * 0.14;
      const col = L.night >= 1
        ? new THREE.Color(0x0b0f18)
        : shade.clone().multiplyScalar(tone * 0.55).add(lit.clone().multiplyScalar(tone * 1.9 * facing * sunK));
      const m = new THREE.Mesh(unit, new THREE.MeshBasicMaterial({ color: col }));
      m.position.set(Math.cos(a) * r, h / 2 - 6, Math.sin(a) * r);
      m.scale.set(w, h, w);
      m.rotation.y = -a;
      envScene.add(m);
    }
    if (L.night >= 1) {
      // City lights: warm and cool windows and lamps around the horizon.
      const geo = new THREE.SphereGeometry(5, 6, 6);
      for (let i = 0; i < 90; i++) {
        const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(i % 4 === 0 ? 0x9fd3ff : i % 7 === 0 ? 0xff5a8a : 0xffc27a).multiplyScalar(2.5 + Math.random() * 4) }));
        const a = Math.random() * Math.PI * 2;
        m.position.set(Math.cos(a) * 440, 4 + Math.random() * 60, Math.sin(a) * 440);
        m.scale.setScalar(0.5 + Math.random() * 1.3);
        envScene.add(m);
      }
    }
    this.envRT?.dispose();
    this.envRT = pmrem.fromScene(envScene, 0.015);
    this.env = this.envRT.texture;
    this.scene.environment = this.env;
    this.scene.environmentIntensity = L.env * (L.night >= 1 ? 1 : 1 + W.desat * 0.3);
    pmrem.dispose();
    (skyCopy.material as THREE.Material).dispose();
    envScene.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== skyCopy) { (m.material as THREE.Material).dispose(); } });
    unit.dispose();
    ground.geometry.dispose();
  }

  /** Per frame: drift the clouds, keep the dome on the camera and flash lightning in storms. */
  update(dt: number, time: number, camPos: THREE.Vector3): number {
    this.sky.position.copy(camPos);
    this.stars.position.set(camPos.x, 0, camPos.z);
    let thunder = 0;
    if (this.state.rain > 0.5) {
      this.nextFlash -= dt;
      if (this.nextFlash <= 0) { this.nextFlash = 9 + Math.random() * 22; this.flash = 1; thunder = 1; }
    }
    if (this.flash > 0) {
      this.flash = Math.max(0, this.flash - dt * 3.2);
      const f = this.flash * this.flash * (0.5 + 0.5 * Math.sin(time * 70));
      this.hemi.intensity = this.baseHemi + f * 3.5;
      if (this.flash === 0) this.hemi.intensity = this.baseHemi;
      void this.lightning;
    }
    return thunder;
  }

  /** Keep the shadow frustum centred on the action. */
  follow(target: THREE.Vector3) {
    const snap = 4;
    const tx = Math.round(target.x / snap) * snap, tz = Math.round(target.z / snap) * snap;
    this.sun.target.position.set(tx, target.y, tz);
    this.sun.position.set(tx + this.sunDir.x * 320, target.y + this.sunDir.y * 320, tz + this.sunDir.z * 320);
    this.sun.target.updateMatrixWorld();
  }
}
