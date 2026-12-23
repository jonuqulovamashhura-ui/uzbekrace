// Canvas-drawn detail textures for cars: headlight and tail-light lenses, grilles, tyre
// sidewalls and carbon fibre. Each lens texture carries its shape in the alpha channel, so one
// conforming patch on the body can be any lamp outline. Original artwork, generated at runtime.

import * as THREE from 'three';

const cache = new Map<string, THREE.Texture>();

function make(key: string, w: number, h: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, opts: { repeat?: boolean; srgb?: boolean } = {}) {
  const hit = cache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  draw(ctx, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (opts.repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  cache.set(key, t);
  return t;
}

function poly(ctx: CanvasRenderingContext2D, pts: [number, number][], r = 0) {
  ctx.beginPath();
  if (r <= 0) { pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); return; }
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = pts[(i + n - 1) % n], [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % n];
    if (i === 0) ctx.moveTo((x0 + x1) / 2, (y0 + y1) / 2);
    ctx.arcTo(x1, y1, x2, y2, r);
  }
  ctx.closePath();
}

function projector(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, hot = true) {
  ctx.fillStyle = '#0c0d10';
  ctx.beginPath(); ctx.arc(x, y, r * 1.18, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#c9ccd2';
  ctx.lineWidth = r * 0.14;
  ctx.beginPath(); ctx.arc(x, y, r * 1.02, 0, Math.PI * 2); ctx.stroke();
  const g = ctx.createRadialGradient(x - r * 0.2, y - r * 0.2, r * 0.05, x, y, r);
  g.addColorStop(0, hot ? '#ffffff' : '#e8ecf5');
  g.addColorStop(0.45, hot ? '#dfe8ff' : '#aeb7c6');
  g.addColorStop(1, '#3a4150');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, r * 0.9, 0, Math.PI * 2); ctx.fill();
}

export type HeadStyle = 'modern' | 'sleek' | 'round' | 'quad';
export type TailStyle = 'block' | 'bar' | 'triple' | 'round';
export type GrilleStyle = 'slats' | 'mesh' | 'split' | 'bars';

/** Right-hand headlight (outer edge at u = 1). `emissive` draws only the parts that glow. */
export function headlightTexture(style: HeadStyle, emissive = false): THREE.Texture {
  return make(`head:${style}:${emissive}`, 256, 128, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const housing = (pts: [number, number][], r: number) => {
      poly(ctx, pts, r);
      if (emissive) { ctx.fillStyle = '#000'; ctx.fill(); return; }
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#2a2d33'); g.addColorStop(1, '#0b0c0e');
      ctx.fillStyle = g; ctx.fill();
      ctx.strokeStyle = 'rgba(210,214,222,0.85)'; ctx.lineWidth = 3; ctx.stroke();
    };
    if (style === 'modern') {
      housing([[10, 34], [250, 10], [252, 96], [36, 116]], 16);
      if (emissive) {
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(92, 66, 22, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(160, 58, 20, 0, Math.PI * 2); ctx.fill();
      } else { projector(ctx, 92, 66, 26); projector(ctx, 160, 58, 23); }
      // Daytime running strip along the lower edge.
      ctx.strokeStyle = emissive ? '#ffffff' : '#f4f7ff'; ctx.lineWidth = 7; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(48, 104); ctx.lineTo(238, 88); ctx.stroke();
      if (!emissive) { ctx.fillStyle = '#c9772a'; poly(ctx, [[200, 30], [240, 26], [240, 50], [204, 54]], 5); ctx.fill(); }
    } else if (style === 'sleek') {
      housing([[6, 62], [246, 22], [252, 70], [60, 102]], 12);
      ctx.strokeStyle = emissive ? '#ffffff' : '#f4f7ff'; ctx.lineWidth = 8; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(34, 68); ctx.lineTo(232, 36); ctx.stroke();
      for (let i = 0; i < 3; i++) {
        const x = 96 + i * 46, y = 72 - i * 7;
        if (emissive) { ctx.fillStyle = '#fff'; ctx.fillRect(x - 13, y - 8, 26, 16); } else { ctx.fillStyle = '#0c0d10'; ctx.fillRect(x - 17, y - 11, 34, 22); const g = ctx.createLinearGradient(x, y - 8, x, y + 8); g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#8e98ab'); ctx.fillStyle = g; ctx.fillRect(x - 13, y - 8, 26, 16); }
      }
    } else if (style === 'round') {
      ctx.fillStyle = emissive ? '#000' : '#d9dbe0';
      ctx.beginPath(); ctx.arc(128, 64, 60, 0, Math.PI * 2); ctx.fill();
      if (emissive) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(128, 64, 46, 0, Math.PI * 2); ctx.fill(); } else {
        projector(ctx, 128, 64, 48);
        ctx.strokeStyle = 'rgba(40,44,52,0.5)'; ctx.lineWidth = 1.5;
        for (let i = -4; i <= 4; i++) { ctx.beginPath(); ctx.moveTo(128 + i * 10, 22); ctx.lineTo(128 + i * 10, 106); ctx.stroke(); }
      }
    } else {
      housing([[6, 14], [250, 14], [250, 114], [6, 114]], 14);
      for (const x of [72, 184]) {
        if (emissive) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, 64, 34, 0, Math.PI * 2); ctx.fill(); } else {
          ctx.fillStyle = '#c9ccd2'; ctx.beginPath(); ctx.arc(x, 64, 44, 0, Math.PI * 2); ctx.fill();
          projector(ctx, x, 64, 36);
        }
      }
    }
  });
}

/** Right-hand tail-light (outer edge at u = 1). */
export function taillightTexture(style: TailStyle, emissive = false): THREE.Texture {
  return make(`tail:${style}:${emissive}`, 256, 128, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const lens = (pts: [number, number][], r: number) => {
      poly(ctx, pts, r);
      if (emissive) { ctx.fillStyle = '#300'; ctx.fill(); return; }
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#8e0c10'); g.addColorStop(1, '#3c0507');
      ctx.fillStyle = g; ctx.fill();
      ctx.strokeStyle = 'rgba(20,20,22,0.9)'; ctx.lineWidth = 3; ctx.stroke();
    };
    const glow = emissive ? '#ff2a20' : '#e81c1c';
    if (style === 'block') {
      lens([[8, 18], [248, 8], [250, 104], [70, 120], [8, 84]], 14);
      ctx.strokeStyle = glow; ctx.lineWidth = 12; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(34, 40); ctx.lineTo(226, 30); ctx.lineTo(228, 86); ctx.lineTo(88, 98); ctx.stroke();
      if (!emissive) { ctx.fillStyle = 'rgba(255,255,255,0.14)'; ctx.fillRect(60, 50, 150, 28); }
    } else if (style === 'bar') {
      lens([[0, 40], [250, 30], [254, 92], [0, 84]], 10);
      ctx.strokeStyle = glow; ctx.lineWidth = 13; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(8, 62); ctx.lineTo(236, 58); ctx.stroke();
      ctx.lineWidth = 9;
      ctx.beginPath(); ctx.moveTo(196, 44); ctx.lineTo(240, 42); ctx.lineTo(240, 80); ctx.lineTo(196, 80); ctx.stroke();
    } else if (style === 'triple') {
      for (let i = 0; i < 3; i++) {
        const x = 26 + i * 80;
        lens([[x, 14], [x + 56, 14], [x + 56, 114], [x, 114]], 9);
        ctx.fillStyle = glow;
        poly(ctx, [[x + 12, 28], [x + 44, 28], [x + 44, 100], [x + 12, 100]], 6); ctx.fill();
        if (!emissive) { ctx.fillStyle = 'rgba(0,0,0,0.25)'; for (let k = 0; k < 6; k++) ctx.fillRect(x + 12, 34 + k * 12, 32, 3); }
      }
    } else {
      for (const x of [70, 186]) {
        ctx.fillStyle = emissive ? '#300' : '#c9ccd2';
        ctx.beginPath(); ctx.arc(x, 64, 52, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = emissive ? '#300' : '#5a0709';
        ctx.beginPath(); ctx.arc(x, 64, 45, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = glow; ctx.lineWidth = 12;
        ctx.beginPath(); ctx.arc(x, 64, 30, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(x, 64, 9, 0, Math.PI * 2); ctx.fill();
      }
    }
  });
}

/** Grille insert spanning the nose; shape in alpha. */
export function grilleTexture(style: GrilleStyle): THREE.Texture {
  return make(`grille:${style}`, 512, 128, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const shape: [number, number][] = style === 'split' ? [[20, 14], [492, 14], [470, 110], [42, 110]] : style === 'bars' ? [[8, 10], [504, 10], [504, 118], [8, 118]] : [[14, 10], [498, 10], [452, 118], [60, 118]];
    ctx.save();
    poly(ctx, shape, 16);
    ctx.clip();
    ctx.fillStyle = '#050506';
    ctx.fillRect(0, 0, w, h);
    if (style === 'mesh' || style === 'split') {
      ctx.strokeStyle = '#2b2d31'; ctx.lineWidth = 3;
      const s = 18;
      for (let y = -s; y < h + s; y += s * 0.86) for (let x = -s; x < w + s; x += s * 1.5) {
        for (const ox of [0, s * 0.75]) {
          const cx = x + ox, cy = y + (ox ? s * 0.43 : 0);
          ctx.beginPath();
          for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; const px = cx + Math.cos(a) * s * 0.5, py = cy + Math.sin(a) * s * 0.5; if (k) ctx.lineTo(px, py); else ctx.moveTo(px, py); }
          ctx.closePath(); ctx.stroke();
        }
      }
    } else if (style === 'slats') {
      for (let y = 8; y < h; y += 20) {
        const g = ctx.createLinearGradient(0, y, 0, y + 12);
        g.addColorStop(0, '#3a3d43'); g.addColorStop(1, '#101114');
        ctx.fillStyle = g; ctx.fillRect(0, y, w, 12);
      }
    } else {
      for (let x = 14; x < w; x += 26) {
        const g = ctx.createLinearGradient(x, 0, x + 12, 0);
        g.addColorStop(0, '#f0f1f4'); g.addColorStop(0.5, '#9a9da4'); g.addColorStop(1, '#3d3f44');
        ctx.fillStyle = g; ctx.fillRect(x, 0, 12, h);
      }
    }
    if (style === 'split') { ctx.fillStyle = '#17181b'; ctx.fillRect(w / 2 - 22, 0, 44, h); }
    ctx.restore();
    poly(ctx, shape, 16);
    ctx.strokeStyle = style === 'bars' || style === 'slats' ? '#cfd2d8' : '#1d1e21';
    ctx.lineWidth = style === 'bars' ? 8 : 5;
    ctx.stroke();
  });
}

/** Tyre sidewall and tread: v = across the tyre section, u = around. Height map for bump. */
export function tyreBumpTexture(): THREE.Texture {
  return make('tyre-bump', 256, 64, (ctx, w, h) => {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, w, h);
    // Tread blocks across the middle band (v 0.3..0.7).
    ctx.fillStyle = '#202020';
    for (let x = 0; x < w; x += 16) {
      ctx.fillRect(x, h * 0.3, 3, h * 0.4);
      ctx.save(); ctx.translate(x + 8, h * 0.5); ctx.rotate(0.5); ctx.fillRect(-1.5, -h * 0.18, 3, h * 0.36); ctx.restore();
    }
    for (const v of [0.38, 0.5, 0.62]) ctx.fillRect(0, h * v - 1.5, w, 3);
    // Raised sidewall lettering bands.
    ctx.fillStyle = '#b8b8b8';
    for (const v of [0.12, 0.88]) for (let x = 6; x < w; x += 64) ctx.fillRect(x, h * v - 2, 36, 4);
  }, { repeat: true, srgb: false });
}

export function carbonTexture(): THREE.Texture {
  return make('carbon', 64, 64, (ctx) => {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const a = (x + y) % 2 === 0;
      const g = ctx.createLinearGradient(x * 8, y * 8, x * 8 + (a ? 8 : 0), y * 8 + (a ? 0 : 8));
      g.addColorStop(0, '#2a2c30'); g.addColorStop(1, '#0c0d0f');
      ctx.fillStyle = g;
      ctx.fillRect(x * 8, y * 8, 8, 8);
    }
  }, { repeat: true });
}

/** Soft dark blob drawn under each car: cheap contact shadow that also works with shadows off. */
export function contactShadowTexture(): THREE.Texture {
  // A soft blob with no straight edges (the old product of two 1-D falloffs read as a dark rectangle
  // around every car): a superellipse distance, dense under the body and fading to nothing well
  // inside the quad. Computed per pixel; no canvas filters, which Safari lacks.
  return make('contact2', 64, 128, (ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = Math.abs(((x + 0.5) / w) * 2 - 1), v = Math.abs(((y + 0.5) / h) * 2 - 1);
      const r = (u ** 2.6 + v ** 2.6) ** (1 / 2.6);
      const k = Math.max(0, Math.min(1, (0.97 - r) / 0.62));
      const a = (k * k * (3 - 2 * k)) ** 1.6;
      const i = (y * w + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(255 * a);
    }
    ctx.putImageData(img, 0, 0);
  });
}
