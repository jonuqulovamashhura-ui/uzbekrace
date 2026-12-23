import { useEffect, useRef } from 'react';
import { game } from '../game/Game';
import { getWorld } from '../../shared/maps/world';
import { HALF, N, Surface } from '../../shared/maps/terrain';
import { getRoute } from '../../shared/maps/routes';
import { pitsOn } from '../../shared/race/wear';
import { getState } from '../state/store';

let base: HTMLCanvasElement | null = null;
const SCALE = 0.5; // px per metre on the base map

/** Pre-rendered city map: land, water, parks, buildings and roads. */
export function baseMap() {
  if (base) return base;
  const w = getWorld();
  const size = Math.round(HALF * 2 * SCALE);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const ix = Math.min(N - 1, Math.round((x / size) * (N - 1))), iz = Math.min(N - 1, Math.round((y / size) * (N - 1)));
    const s = w.surface[ix + iz * N];
    const h = w.visual[ix + iz * N];
    let r = 28, gg = 34, b = 30;
    if (s === Surface.Water) { r = 14; gg = 38; b = 62; }
    else if (s === Surface.Sand) { r = 70; gg = 64; b = 48; }
    else if (s === Surface.Rock || h > 60) { r = 44; gg = 44; b = 46; }
    else if (s === Surface.Grass) { r = 26; gg = 40; b = 28; }
    const o = (x + y * size) * 4;
    img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const tx = (x: number) => (x + HALF) * SCALE;
  g.fillStyle = 'rgba(70,76,90,0.75)';
  for (const bd of w.buildings) {
    g.save();
    g.translate(tx(bd.x), tx(bd.z));
    g.rotate(bd.rot);
    g.fillRect((-bd.w / 2) * SCALE, (-bd.d / 2) * SCALE, bd.w * SCALE, bd.d * SCALE);
    g.restore();
  }
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const pass of [0, 1]) {
    for (const r of w.roads) {
      g.strokeStyle = pass === 0 ? '#0b0d12' : r.kind === 'highway' ? '#c9ccd6' : r.kind === 'avenue' ? '#a3a8b5' : '#7d8290';
      g.lineWidth = (r.width + (pass === 0 ? 4 : 0)) * SCALE;
      g.beginPath();
      for (let i = 0; i < r.x.length; i++) { const X = tx(r.x[i]), Z = tx(r.z[i]); if (i) g.lineTo(X, Z); else g.moveTo(X, Z); }
      if (r.closed) g.closePath();
      g.stroke();
    }
  }
  base = c;
  return c;
}

export function drawRoute(g: CanvasRenderingContext2D, tx: (v: number) => number, width: number) {
  const room = getState().room;
  const id = room?.race?.settings.routeId ?? (room?.settings.mode !== 'freeroam' ? room?.settings.routeId : undefined);
  if (!id || (room?.race && room.race.settings.mode === 'freeroam')) return null;
  const r = getRoute(id);
  g.strokeStyle = '#39d0ff';
  g.lineWidth = width;
  g.beginPath();
  for (let i = 0; i < r.x.length; i++) { const X = tx(r.x[i]), Z = tx(r.z[i]); if (i) g.lineTo(X, Z); else g.moveTo(X, Z); }
  if (r.loop) g.closePath();
  g.stroke();
  // The pit box, when this race has pit stops: a yellow square beside the line.
  if (r.pit && pitsOn(room?.race?.settings ?? room?.settings)) {
    const X = tx(r.pit.x), Z = tx(r.pit.z), sz = width * 1.6;
    g.fillStyle = '#ffd23c';
    g.strokeStyle = '#0d1016';
    g.lineWidth = width * 0.35;
    g.fillRect(X - sz / 2, Z - sz / 2, sz, sz);
    g.strokeRect(X - sz / 2, Z - sz / 2, sz, sz);
  }
  return r;
}

export function Minimap() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const g = c.getContext('2d')!;
    const bm = baseMap();
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const h = game.hud;
      const D = c.width;
      const metres = 340 + Math.min(1, h.speed / 200) * 160;
      const k = D / metres; // px per metre
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, D, D);
      g.save();
      g.beginPath();
      g.arc(D / 2, D / 2, D / 2, 0, Math.PI * 2);
      g.clip();
      g.fillStyle = '#0d1016';
      g.fillRect(0, 0, D, D);
      g.translate(D / 2, D / 2 + D * 0.12);
      g.rotate(h.yaw);
      g.scale(k / SCALE, k / SCALE);
      g.translate(-(h.x + HALF) * SCALE, -(h.z + HALF) * SCALE);
      g.globalAlpha = 0.95;
      g.drawImage(bm, 0, 0);
      g.globalAlpha = 0.9;
      const route = drawRoute(g, (v) => (v + HALF) * SCALE, (2.5 * SCALE) / (k / SCALE) * 2);
      const st = getState().standings.find((s) => s.slot === getState().slot);
      if (route && st && !st.finished) {
        const gt = route.gates[st.gate];
        if (gt) { g.fillStyle = '#ffe15a'; g.beginPath(); g.arc((gt.x + HALF) * SCALE, (gt.z + HALF) * SCALE, 6 / (k / SCALE) * 0.5, 0, Math.PI * 2); g.fill(); }
      }
      for (const o of h.others) {
        if (o.slot === getState().slot) continue;
        g.fillStyle = o.color;
        g.beginPath();
        g.arc((o.x + HALF) * SCALE, (o.z + HALF) * SCALE, 5 / (k / SCALE) * 0.5, 0, Math.PI * 2);
        g.fill();
      }
      g.restore();
      // Player arrow, always pointing up.
      g.setTransform(1, 0, 0, 1, D / 2, D / 2 + D * 0.12);
      g.fillStyle = '#ffffff';
      g.strokeStyle = '#000';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, -9); g.lineTo(7, 7); g.lineTo(0, 3); g.lineTo(-7, 7); g.closePath();
      g.stroke(); g.fill();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.strokeStyle = 'rgba(255,255,255,0.15)';
      g.lineWidth = 2;
      g.beginPath(); g.arc(D / 2, D / 2, D / 2 - 1, 0, Math.PI * 2); g.stroke();
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} width={220} height={220} className="minimap" data-testid="minimap" />;
}

export function FullMap({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const g = c.getContext('2d')!;
    const bm = baseMap();
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const D = c.width;
      const k = D / bm.width;
      g.setTransform(k, 0, 0, k, 0, 0);
      g.drawImage(bm, 0, 0);
      drawRoute(g, (v) => (v + HALF) * SCALE, 5);
      const room = getState().room;
      for (const o of game.hud.others) {
        const X = (o.x + HALF) * SCALE, Z = (o.z + HALF) * SCALE;
        g.fillStyle = o.color;
        g.beginPath(); g.arc(X, Z, 9, 0, Math.PI * 2); g.fill();
        g.font = '600 26px Inter, system-ui, sans-serif';
        g.fillStyle = '#fff';
        g.fillText(o.name, X + 14, Z + 8);
      }
      void room;
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="fullmap" onClick={onClose}>
      <div className="fullmap-inner panel" onClick={(e) => e.stopPropagation()}>
        <div className="fullmap-head"><h2>UzbekRace</h2><span className="muted small">M or click outside to close</span></div>
        <canvas ref={ref} width={900} height={900} />
        <div className="legend small muted">Downtown centre · Residential west · Industrial & docks east · Mountains north · Beach south · River west of downtown</div>
      </div>
    </div>
  );
}


