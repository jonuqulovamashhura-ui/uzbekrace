// Optional generated assets. The game is complete without any of them: every surface and sound
// has a procedural version in code. Files made at development time by scripts/assets/generate.mjs
// are listed in /manifests/runtime.json; whatever is listed is loaded here after start-up and
// layered over the procedural version. Nothing in this file talks to a generation service.

import * as THREE from 'three';
import { audio } from '../audio/audio';
import { setGroundTexture, type GroundKind } from '../world/groundShader';
import { loadVehicleAssets } from '../vehicles/vehicleAssets';

interface RuntimeManifest {
  textures?: Record<string, { url: string; metres: number }>;
  audio?: Record<string, string[]>;
  loops?: string[];
}

export interface AssetTexture {
  /** Albedo, sRGB, tiling. */
  map: THREE.Texture;
  /** Derived from the albedo: rg = surface slope (normal xy), b = roughness. */
  derived: THREE.Texture;
  /** Albedo re-centred on mid grey, for compositing over a procedural canvas with 'overlay'. */
  detail: HTMLCanvasElement;
  metres: number;
  mean: number;
}

const textures = new Map<string, AssetTexture>();
let started = false;

export function assetTexture(id: string): AssetTexture | null { return textures.get(id) ?? null; }

const GROUND: Record<string, GroundKind> = { asphalt: 'asphalt', paving: 'paving', grass: 'terrain', concrete: 'concrete' };

/**
 * Derives the PBR companions of an albedo image on the CPU, once: luminance is read as height,
 * its slope becomes a normal map and its inverse a roughness variation. Wraps at the edges so a
 * tiling albedo gives tiling maps.
 */
function derive(img: HTMLImageElement, size: number) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, size, size);
  const src = g.getImageData(0, 0, size, size);
  const h = new Float32Array(size * size);
  let sum = 0;
  for (let i = 0; i < h.length; i++) { h[i] = (src.data[i * 4] * 0.299 + src.data[i * 4 + 1] * 0.587 + src.data[i * 4 + 2] * 0.114) / 255; sum += h[i]; }
  const mean = sum / h.length;
  // The shader samples the albedo in linear space, so the tone it divides by must be linear too.
  let lin = 0;
  for (let i = 0; i < h.length; i++) lin += h[i] <= 0.04045 ? h[i] / 12.92 : ((h[i] + 0.055) / 1.055) ** 2.4;
  const linearMean = lin / h.length;
  const at = (x: number, y: number) => h[((y + size) % size) * size + ((x + size) % size)];
  const out = new ImageData(size, size), det = new ImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = (at(x + 1, y) - at(x - 1, y)) * 2.2, dy = (at(x, y + 1) - at(x, y - 1)) * 2.2;
      out.data[i] = Math.max(0, Math.min(255, 127.5 - dx * 127.5));
      out.data[i + 1] = Math.max(0, Math.min(255, 127.5 - dy * 127.5));
      out.data[i + 2] = Math.max(0, Math.min(255, (0.5 + (mean - h[y * size + x]) * 1.4) * 255));
      out.data[i + 3] = 255;
      for (let k = 0; k < 3; k++) det.data[i + k] = Math.max(0, Math.min(255, (src.data[i + k] / 255 / Math.max(mean, 0.04)) * 127.5));
      det.data[i + 3] = 255;
    }
  }
  const dc = document.createElement('canvas');
  dc.width = dc.height = size;
  dc.getContext('2d')!.putImageData(out, 0, 0);
  const detail = document.createElement('canvas');
  detail.width = detail.height = size;
  detail.getContext('2d')!.putImageData(det, 0, 0);
  return { derived: dc, detail, mean: linearMean };
}

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error(url));
    img.src = url;
  });
}

interface SurfaceManifest { surfaces: Record<string, { albedo: string; detail: string; metres: number; mean: number }> }

/**
 * Photographed ground surfaces (Poly Haven, CC0; packed by scripts/assets/surfaces.mjs): albedo
 * plus a detail map holding the real normal (red, green) and roughness offset (blue). They take
 * priority over the generated ground textures. Returns the ground kinds it set.
 */
async function loadSurfaces(anisotropy: number): Promise<Set<GroundKind>> {
  const done = new Set<GroundKind>();
  let m: SurfaceManifest;
  try {
    const res = await fetch('/manifests/surfaces.json', { cache: 'no-cache' });
    if (!res.ok) return done;
    m = await res.json();
  } catch { return done; }
  await Promise.all(Object.entries(m.surfaces ?? {}).map(async ([kind, e]) => {
    try {
      const [a, d] = await Promise.all([loadImage(e.albedo), loadImage(e.detail)]);
      const map = new THREE.Texture(a), detail = new THREE.Texture(d);
      map.colorSpace = THREE.SRGBColorSpace;
      for (const tex of [map, detail]) { tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = anisotropy; tex.needsUpdate = true; }
      setGroundTexture(kind as GroundKind, map, detail, e.metres, e.mean);
      done.add(kind as GroundKind);
    } catch { /* keep whatever else is available */ }
  }));
  return done;
}

/** Loads whatever the manifest lists. Safe to call more than once; failures leave the procedural asset in place. */
export async function loadAssets(anisotropy = 8, maxSize = 1024) {
  if (started) return;
  started = true;
  void loadVehicleAssets(anisotropy);
  let manifest: RuntimeManifest;
  try {
    const res = await fetch('/manifests/runtime.json', { cache: 'no-cache' });
    if (!res.ok) return;
    manifest = await res.json();
  } catch { return; }
  if (manifest.audio && Object.keys(manifest.audio).length) audio.registerSamples(manifest.audio);
  const photo = await loadSurfaces(anisotropy);
  for (const [id, t] of Object.entries(manifest.textures ?? {})) {
    try {
      const img = await loadImage(t.url);
      const size = Math.min(maxSize, 2 ** Math.round(Math.log2(Math.max(img.width, img.height))));
      const d = derive(img, size);
      const map = new THREE.Texture(img);
      map.colorSpace = THREE.SRGBColorSpace;
      const derived = new THREE.CanvasTexture(d.derived);
      for (const tex of [map, derived]) { tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = anisotropy; tex.needsUpdate = true; }
      const entry: AssetTexture = { map, derived, detail: d.detail, metres: t.metres, mean: d.mean };
      textures.set(id, entry);
      if (GROUND[id] && !photo.has(GROUND[id])) setGroundTexture(GROUND[id], entry.map, entry.derived, entry.metres, entry.mean);
    } catch { /* missing or undecodable: keep the procedural surface */ }
  }
}

/** Composites a loaded texture's detail over a procedural canvas (keeps the canvas colours). */
export function overlayDetail(ctx: CanvasRenderingContext2D, id: string, tilePx: number, alpha = 0.8): boolean {
  const t = textures.get(id);
  if (!t) return false;
  const tile = document.createElement('canvas');
  tile.width = tile.height = tilePx;
  tile.getContext('2d')!.drawImage(t.detail, 0, 0, tilePx, tilePx);
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = alpha;
  ctx.fillStyle = ctx.createPattern(tile, 'repeat')!;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
  return true;
}
