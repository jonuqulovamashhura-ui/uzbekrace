// Image-based lighting from real HDR photographs of city streets (Poly Haven, CC0; see
// manifests/environment.json). They replace a synthetic sky-and-boxes environment, which lit the
// city with a saturated blue dome and gave reflections no real content.
//
// Each map is prepared once on load:
//  - its sun is found (the brightest patch) and clamped away: the directional light is the sun,
//    with shadows; a second, unshadowed sun in the map would flatten everything,
//  - it is normalised to a mean radiance of 1, so time-of-day looks set its strength, not the
//    photographer's exposure,
//  - the sun's azimuth is kept so the map can be turned to put its bright side where the game's
//    sun is.

import * as THREE from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';

export type EnvKey = 'day' | 'morning' | 'overcast' | 'sunset' | 'night' | 'garage';

export interface Environment {
  texture: THREE.DataTexture;
  /** Azimuth of the map's sun (radians, atan2(z, x) of the direction), or null when it has none. */
  sunAzimuth: number | null;
}

let manifest: Promise<Record<string, { url: string }>> | null = null;
const cache = new Map<EnvKey, Promise<Environment | null>>();
const ready = new Map<EnvKey, Environment | null>();

/** Already loaded (null: failed or not available; undefined: not loaded yet). */
export function environmentNow(key: EnvKey) { return ready.get(key); }

export function loadEnvironment(key: EnvKey): Promise<Environment | null> {
  let p = cache.get(key);
  if (p) return p;
  manifest ??= fetch('/manifests/environment.json').then((r) => (r.ok ? r.json() : { environments: {} })).then((j) => j.environments ?? {}).catch(() => ({}));
  p = manifest.then(async (m) => {
    const e = m[key];
    if (!e) return null;
    const tex = await new HDRLoader().setDataType(THREE.FloatType).loadAsync(e.url);
    return prepare(tex as THREE.DataTexture);
  }).catch((err) => { console.warn(`environment ${key} did not load`, err); return null; })
    .then((env) => { ready.set(key, env); return env; });
  cache.set(key, p);
  return p;
}

function prepare(tex: THREE.DataTexture): Environment {
  const { width: W, height: H, data } = tex.image as { width: number; height: number; data: Float32Array };
  const ch = data.length / (W * H);
  const lum = (i: number) => 0.2126 * data[i * ch] + 0.7152 * data[i * ch + 1] + 0.0722 * data[i * ch + 2];
  // Weighted mean and the brightest pixel of the upper hemisphere.
  let sum = 0, wsum = 0, best = 0, bx = 0;
  const all: number[] = [];
  for (let y = 0; y < H; y++) {
    const w = Math.cos(((y + 0.5) / H - 0.5) * Math.PI);
    for (let x = 0; x < W; x++) {
      const l = lum(y * W + x);
      sum += l * w; wsum += w;
      if (y < H / 2 && l > best) { best = l; bx = x; }
      if ((x + y) % 7 === 0) all.push(l);
    }
  }
  all.sort((a, b) => a - b);
  const p99 = all[Math.floor(all.length * 0.99)] || 1;
  const hasSun = best > p99 * 6;
  // Clamp the sun (and any other pinpoint) to a little above the bright sky, then normalise.
  const cap = p99 * 1.5;
  let csum = 0;
  for (let y = 0; y < H; y++) {
    const w = Math.cos(((y + 0.5) / H - 0.5) * Math.PI);
    for (let x = 0; x < W; x++) {
      const i = y * W + x, l = lum(i);
      if (l > cap) { const k = cap / l; data[i * ch] *= k; data[i * ch + 1] *= k; data[i * ch + 2] *= k; }
      csum += Math.min(l, cap) * w;
    }
  }
  const scale = wsum / Math.max(1e-6, csum);
  // White balance, as a camera would: a clear sky lights everything in shade blue, which read as
  // a blue cast over the whole city. Most of the average tint is taken out (grey world), keeping
  // a little so shade stays slightly cooler than sunlight.
  let r = 0, g = 0, b = 0;
  // Weighted as a horizontal surface sees the sky (the road in shade): upper half, cosine to the zenith.
  for (let y = 0; y < H / 2; y++) {
    const el = (0.5 - (y + 0.5) / H) * Math.PI;
    const w = Math.cos(el) * Math.sin(el);
    for (let x = 0; x < W; x++) { const i = y * W + x; r += data[i * ch] * w; g += data[i * ch + 1] * w; b += data[i * ch + 2] * w; }
  }
  const grey = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const wb = [r, g, b].map((c) => (grey / Math.max(1e-6, c)) ** 0.55 * scale);
  for (let i = 0; i < W * H; i++) { data[i * ch] *= wb[0]; data[i * ch + 1] *= wb[1]; data[i * ch + 2] *= wb[2]; }
  void sum;
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.needsUpdate = true;
  // Equirect column -> direction azimuth, as three samples it: u = atan(z, x) / 2π + 0.5.
  const sunAzimuth = hasSun ? ((bx + 0.5) / W - 0.5) * Math.PI * 2 : null;
  return { texture: tex, sunAzimuth };
}
