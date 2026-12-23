// Procedurally generated textures (canvas): asphalt with lane markings, pavers, noise and normal
// maps, signs, number plates and soft particles. No downloaded or proprietary assets.

import * as THREE from 'three';
import { mulberry32 } from '../../../shared/math/rng';

const cache = new Map<string, THREE.Texture>();

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!] as const;
}

function finish(c: HTMLCanvasElement, opts: { repeat?: boolean; srgb?: boolean; aniso?: number } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (opts.repeat !== false) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  t.anisotropy = opts.aniso ?? 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

function speckle(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number, n: number, lo: number, hi: number, alpha = 0.25, size = 1.5) {
  const r = mulberry32(seed);
  for (let i = 0; i < n; i++) {
    const v = Math.floor(lo + (hi - lo) * r());
    ctx.fillStyle = `rgba(${v},${v},${v},${alpha * (0.4 + r() * 0.6)})`;
    const s = size * (0.5 + r());
    ctx.fillRect(r() * w, r() * h, s, s);
  }
}

/** Asphalt with markings. u = across the road (0..1), v = 32 m of road per repeat. */
export function roadTexture(kind: string, lanes: number, width: number): THREE.Texture {
  const key = `road:${kind}:${lanes}:${width}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const W = 512, H = 1024;
  const [c, ctx] = canvas(W, H);
  ctx.fillStyle = '#4a4b4d';
  ctx.fillRect(0, 0, W, H);
  speckle(ctx, W, H, 7, 26000, 20, 120, 0.35, 1.6);
  speckle(ctx, W, H, 9, 4000, 120, 190, 0.18, 1.2);
  // Worn wheel tracks.
  const lw = W / lanes;
  for (let l = 0; l < lanes; l++) {
    for (const f of [0.28, 0.72]) {
      const g = ctx.createLinearGradient(l * lw + f * lw - 18, 0, l * lw + f * lw + 18, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.5, 'rgba(0,0,0,0.16)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(l * lw + f * lw - 18, 0, 36, H);
    }
  }
  // Cracks and patches.
  const r = mulberry32(lanes * 31 + width);
  ctx.strokeStyle = 'rgba(10,10,12,0.5)';
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 14; i++) {
    ctx.beginPath();
    let x = r() * W, y = r() * H;
    ctx.moveTo(x, y);
    for (let k = 0; k < 8; k++) { x += (r() - 0.5) * 30; y += r() * 26; ctx.lineTo(x, y); }
    ctx.stroke();
  }
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = `rgba(${r() < 0.5 ? '20,20,22' : '58,58,62'},0.35)`;
    ctx.fillRect(r() * W * 0.8, r() * H, 40 + r() * 80, 60 + r() * 140);
  }
  const px = (m: number) => (m / width) * W;
  const white = 'rgba(235,235,228,0.92)';
  const yellow = 'rgba(240,190,40,0.92)';
  const edge = px(0.35);
  // Edge lines.
  ctx.fillStyle = white;
  if (kind !== 'residential') { ctx.fillRect(edge, 0, px(0.15), H); ctx.fillRect(W - edge - px(0.15), 0, px(0.15), H); }
  // Lane separators.
  for (let l = 1; l < lanes; l++) {
    const x = (l / lanes) * W;
    const centre = l === lanes / 2;
    if (centre && (kind === 'mountain' || kind === 'coastal' || kind === 'street' || kind === 'avenue')) {
      ctx.fillStyle = kind === 'street' || kind === 'avenue' ? yellow : yellow;
      if (kind === 'mountain' || kind === 'avenue') { ctx.fillRect(x - px(0.22), 0, px(0.12), H); ctx.fillRect(x + px(0.1), 0, px(0.12), H); }
      else for (let y = 0; y < H; y += H / 4) ctx.fillRect(x - px(0.07), y, px(0.14), H / 8);
    } else if (centre && kind === 'highway') {
      ctx.fillStyle = yellow;
      ctx.fillRect(x - px(0.3), 0, px(0.12), H);
      ctx.fillRect(x + px(0.18), 0, px(0.12), H);
    } else {
      ctx.fillStyle = white;
      for (let y = 0; y < H; y += H / 4) ctx.fillRect(x - px(0.07), y, px(0.14), H / 10);
    }
  }
  // Kerb-side drain grates, one per side every 32 m (staggered so they do not pair up).
  if (kind !== 'highway' && kind !== 'mountain') {
    for (const [x0, y0] of [[px(0.08), H * 0.3], [W - px(0.08) - px(0.5), H * 0.78]] as const) {
      const gw = px(0.5), gh = H * (0.9 / 32);
      ctx.fillStyle = '#1b1b1c';
      ctx.fillRect(x0 - 2, y0 - 2, gw + 4, gh + 4);
      ctx.fillStyle = '#3a3936';
      ctx.fillRect(x0, y0, gw, gh);
      ctx.fillStyle = '#0c0c0d';
      for (let k = 1; k < 7; k++) ctx.fillRect(x0 + 2, y0 + (gh * k) / 7 - 1, gw - 4, 2.2);
    }
  }
  const t = finish(c, { aniso: 16 });
  cache.set(key, t);
  return t;
}

export function plainAsphalt(): THREE.Texture {
  const hit = cache.get('asphalt');
  if (hit) return hit;
  const [c, ctx] = canvas(512, 512);
  ctx.fillStyle = '#4a4b4d';
  ctx.fillRect(0, 0, 512, 512);
  speckle(ctx, 512, 512, 3, 14000, 20, 120, 0.35, 1.6);
  speckle(ctx, 512, 512, 5, 2000, 120, 190, 0.18, 1.2);
  const t = finish(c, { aniso: 16 });
  cache.set('asphalt', t);
  return t;
}

/** Intersection patch with crosswalks on all four sides (unit square, rotated per junction). */
export function junctionTexture(): THREE.Texture {
  const hit = cache.get('junction');
  if (hit) return hit;
  const W = 512;
  const [c, ctx] = canvas(W, W);
  ctx.drawImage(plainAsphalt().image as HTMLCanvasElement, 0, 0);
  ctx.fillStyle = 'rgba(235,235,228,0.9)';
  const band = W * 0.11;
  for (let i = 0; i < 9; i++) {
    const o = W * 0.14 + i * W * 0.08;
    ctx.fillRect(o, 4, W * 0.045, band);
    ctx.fillRect(o, W - band - 4, W * 0.045, band);
    ctx.fillRect(4, o, band, W * 0.045);
    ctx.fillRect(W - band - 4, o, band, W * 0.045);
  }
  const t = finish(c, { repeat: false, aniso: 16 });
  cache.set('junction', t);
  return t;
}

export function paversTexture(): THREE.Texture {
  const hit = cache.get('pavers');
  if (hit) return hit;
  const [c, ctx] = canvas(256, 256);
  ctx.fillStyle = '#6f6d69';
  ctx.fillRect(0, 0, 256, 256);
  const r = mulberry32(11);
  // Concrete flags laid in courses, half-bonded, with narrow joints.
  for (let row = 0; row < 8; row++) for (let col = -1; col < 4; col++) {
    const v = 132 + Math.floor(r() * 16);
    ctx.fillStyle = `rgb(${v},${v - 2},${v - 6})`;
    ctx.fillRect(col * 64 + (row % 2) * 32 + 1, row * 32 + 1, 62, 30);
  }
  speckle(ctx, 256, 256, 13, 3000, 90, 170, 0.2);
  const t = finish(c);
  cache.set('pavers', t);
  return t;
}

/** Leaf clumps with see-through gaps: gives tree crowns ragged edges and depth instead of solid blobs. */
export function leafTexture(): THREE.Texture {
  const hit = cache.get('leaves');
  if (hit) return hit;
  const [c, ctx] = canvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  const r = mulberry32(57);
  for (let i = 0; i < 1500; i++) {
    const x = r() * 256, y = r() * 256, a = r() * Math.PI, len = 7 + r() * 8;
    const l = 150 + Math.floor(r() * 105);
    ctx.fillStyle = `rgb(${l - 25 + Math.floor(r() * 20)},${l},${Math.floor(l * (0.62 + r() * 0.2))})`;
    for (const [ox, oy] of [[0, 0], [256, 0], [-256, 0], [0, 256], [0, -256]]) {
      ctx.beginPath();
      ctx.ellipse(x + ox, y + oy, len, len * 0.42, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Texel (0,0) stays opaque: trunks merged into the same mesh sample it.
  ctx.fillStyle = '#ffffff';
  for (const [x, y] of [[0, 0], [250, 0], [0, 250], [250, 250]]) ctx.fillRect(x, y, 6, 6);
  const t = finish(c);
  t.repeat.set(3, 2);
  cache.set('leaves', t);
  return t;
}

/** Tileable grayscale detail noise (for terrain and concrete). */
export function noiseTexture(seed = 1, scale = 1): THREE.Texture {
  const key = `noise:${seed}:${scale}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const S = 256;
  const [c, ctx] = canvas(S, S);
  const img = ctx.createImageData(S, S);
  const r = mulberry32(seed);
  const grid = Array.from({ length: 17 * 17 }, () => r());
  const val = (x: number, y: number, f: number) => {
    const gx = (x / S) * f, gy = (y / S) * f;
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const tx = gx - x0, ty = gy - y0;
    const g = (i: number, j: number) => grid[((i % f) + f) % f + (((j % f) + f) % f) * 17];
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    return (g(x0, y0) * (1 - sx) + g(x0 + 1, y0) * sx) * (1 - sy) + (g(x0, y0 + 1) * (1 - sx) + g(x0 + 1, y0 + 1) * sx) * sy;
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const v = (val(x, y, 4) * 0.45 + val(x, y, 8) * 0.3 + val(x, y, 16) * 0.25) * scale + r() * 0.12;
    const b = Math.max(0, Math.min(255, Math.floor(110 + v * 145)));
    const i = (x + y * S) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = b;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = finish(c);
  cache.set(key, t);
  return t;
}

/** Normal map from a height function, tileable. */
export function normalTexture(seed = 2, strength = 2, freq = 8): THREE.Texture {
  const key = `normal:${seed}:${strength}:${freq}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const S = 256;
  const [c, ctx] = canvas(S, S);
  const r = mulberry32(seed);
  const F = freq;
  const grid = Array.from({ length: F * F }, () => r());
  const h = (x: number, y: number) => {
    const gx = ((x / S) * F + F) % F, gy = ((y / S) * F + F) % F;
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const tx = gx - x0, ty = gy - y0;
    const g = (i: number, j: number) => grid[(i % F) + (j % F) * F];
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    return (g(x0, y0) * (1 - sx) + g(x0 + 1, y0) * sx) * (1 - sy) + (g(x0, y0 + 1) * (1 - sx) + g(x0 + 1, y0 + 1) * sx) * sy;
  };
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = (h(x + 1, y) - h(x - 1, y)) * strength;
    const dy = (h(x, y + 1) - h(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1);
    const i = (x + y * S) * 4;
    img.data[i] = Math.floor((-dx / l * 0.5 + 0.5) * 255);
    img.data[i + 1] = Math.floor((-dy / l * 0.5 + 0.5) * 255);
    img.data[i + 2] = Math.floor((1 / l * 0.5 + 0.5) * 255);
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = finish(c, { srgb: false });
  cache.set(key, t);
  return t;
}

export function plateTexture(text: string): THREE.Texture {
  const [c, ctx] = canvas(256, 64);
  ctx.fillStyle = '#f3f1e7';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#1f3d8a';
  ctx.fillRect(0, 0, 26, 64);
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 252, 60);
  ctx.fillStyle = '#111';
  ctx.font = 'bold 40px "Arial Narrow", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 141, 34);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 12px Arial';
  ctx.fillText('RV', 13, 50);
  return finish(c, { repeat: false });
}

export function decalTexture(kind: string, number: number, color: string): THREE.Texture {
  const [c, ctx] = canvas(512, 256);
  ctx.clearRect(0, 0, 512, 256);
  if (kind === 'number' || kind === 'livery') {
    ctx.fillStyle = '#f5f5f5';
    ctx.beginPath();
    ctx.arc(256, 128, 100, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#111';
    ctx.font = 'bold 130px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(number), 256, 136);
  }
  if (kind === 'livery') {
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.moveTo(0, 256); ctx.lineTo(140, 40); ctx.lineTo(200, 40); ctx.lineTo(60, 256); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(512, 256); ctx.lineTo(372, 40); ctx.lineTo(312, 40); ctx.lineTo(452, 256); ctx.fill();
  }
  return finish(c, { repeat: false });
}

/** Road sign faces in one atlas row: 0 street name, 1 curve, 2 warning, 3-5 highway. */
export function signTexture(v: number): THREE.Texture {
  const key = `sign:${v}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const [c, ctx] = canvas(256, 128);
  const draw: Record<number, () => void> = {
    0: () => { ctx.fillStyle = '#1d6b3a'; ctx.fillRect(0, 0, 256, 128); ctx.fillStyle = '#fff'; ctx.font = 'bold 42px Arial'; ctx.textAlign = 'center'; ctx.fillText('MARKET ST', 128, 78); },
    1: () => { ctx.fillStyle = '#f2c230'; ctx.fillRect(0, 0, 256, 128); ctx.strokeStyle = '#111'; ctx.lineWidth = 14; ctx.beginPath(); ctx.moveTo(90, 110); ctx.quadraticCurveTo(90, 40, 170, 40); ctx.stroke(); ctx.fillStyle = '#111'; ctx.beginPath(); ctx.moveTo(165, 15); ctx.lineTo(205, 40); ctx.lineTo(165, 65); ctx.fill(); },
    2: () => { ctx.fillStyle = '#f2c230'; ctx.fillRect(0, 0, 256, 128); ctx.fillStyle = '#111'; ctx.font = 'bold 36px Arial'; ctx.textAlign = 'center'; ctx.fillText('SERPENT', 128, 55); ctx.fillText('PASS', 128, 100); },
    3: () => { ctx.fillStyle = '#18508f'; ctx.fillRect(0, 0, 256, 128); ctx.fillStyle = '#fff'; ctx.font = 'bold 34px Arial'; ctx.textAlign = 'left'; ctx.fillText('DOWNTOWN', 20, 55); ctx.fillText('PORT 3 ↑', 20, 100); },
    4: () => { ctx.fillStyle = '#18508f'; ctx.fillRect(0, 0, 256, 128); ctx.fillStyle = '#fff'; ctx.font = 'bold 34px Arial'; ctx.fillText('COAST RD', 20, 55); ctx.fillText('RING  ↗', 20, 100); },
    5: () => { ctx.fillStyle = '#fafafa'; ctx.fillRect(0, 0, 256, 128); ctx.strokeStyle = '#c21d1d'; ctx.lineWidth = 12; ctx.beginPath(); ctx.arc(128, 64, 52, 0, Math.PI * 2); ctx.stroke(); ctx.fillStyle = '#111'; ctx.font = 'bold 54px Arial'; ctx.textAlign = 'center'; ctx.fillText('90', 128, 84); },
  };
  (draw[v] ?? draw[0])();
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 5;
  ctx.strokeRect(4, 4, 248, 120);
  const t = finish(c, { repeat: false });
  cache.set(key, t);
  return t;
}

export function billboardTexture(v: number): THREE.Texture {
  const key = `bb:${v}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const [c, ctx] = canvas(512, 256);
  const g = ctx.createLinearGradient(0, 0, 512, 256);
  const pal = [['#ff3b3b', '#2a0b3d'], ['#ffb02e', '#0b2a3d'], ['#22e3ff', '#25093a']][v % 3];
  g.addColorStop(0, pal[0]);
  g.addColorStop(1, pal[1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 256);
  ctx.fillStyle = '#fff';
  ctx.font = 'italic bold 78px Arial';
  ctx.fillText(['UzbekRace', 'NITRO FUEL', 'UzbekRace'][v % 3], 30, 140);
  ctx.font = '28px Arial';
  ctx.fillText(['Street racing, done right.', 'Open 24/7 on the Ring', 'Welcome to the coast'][v % 3], 34, 200);
  const t = finish(c, { repeat: false });
  cache.set(key, t);
  return t;
}

export function softParticle(): THREE.Texture {
  const hit = cache.get('soft');
  if (hit) return hit;
  const [c, ctx] = canvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = finish(c, { repeat: false });
  cache.set('soft', t);
  return t;
}

export function corrugatedTexture(): THREE.Texture {
  const hit = cache.get('corr');
  if (hit) return hit;
  const [c, ctx] = canvas(256, 256);
  for (let x = 0; x < 256; x++) {
    const v = 150 + Math.sin((x / 256) * Math.PI * 2 * 16) * 50;
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, 0, 1, 256);
  }
  speckle(ctx, 256, 256, 21, 2500, 40, 120, 0.2);
  const t = finish(c);
  cache.set('corr', t);
  return t;
}

export function parkingTexture(): THREE.Texture {
  const hit = cache.get('parking');
  if (hit) return hit;
  const [c, ctx] = canvas(256, 512);
  ctx.drawImage(plainAsphalt().image as HTMLCanvasElement, 0, 0, 256, 512);
  ctx.fillStyle = 'rgba(235,235,228,0.85)';
  for (let x = 0; x < 256; x += 32) { ctx.fillRect(x, 0, 3, 200); ctx.fillRect(x, 312, 3, 200); }
  const t = finish(c);
  cache.set('parking', t);
  return t;
}


