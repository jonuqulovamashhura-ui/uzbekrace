// Car body surfacing. A body is a smooth lofted shell: dozens of cross-sections along the car,
// each a ring running from the sill, up the door, over the shoulder, up the side glass and across
// the roof. Plan-view corner rounding, wheel-arch cut-outs, fender flares, a raked nose and tail,
// tumblehome and glass areas all come from one set of proportions per body style, so every car
// in the catalogue gets a distinct, realistically proportioned silhouette from its real
// dimensions. Details (lamps, grilles, shut lines, handles) are projected onto the finished
// shell by ray casting, so they follow its curvature exactly.

import * as THREE from 'three';
import type { BodyStyle } from '../../../shared/vehicle-catalog/vehicles';
import type { GrilleStyle, HeadStyle, TailStyle } from './carTextures';

export interface Profile {
  cowl: number; roofF: number; roofR: number; deck: number; // along the length (0 nose .. 1 tail)
  belt: number; nose: number; deckH: number; tail: number; // heights as a fraction of overall height
  greenW: number; roofW: number; // cabin width at the belt / body width; roof width / cabin width
  cornerF: number; cornerR: number; square: number; // plan-view corner depth (m) and squareness
  rakeF: number; rakeR: number; // how far the nose and tail lean back above the bumper (m)
  fender: number; pillarR: number; doors: 2 | 4;
  head: HeadStyle; tailStyle: TailStyle; grille: GrilleStyle;
}

export const PROFILES: Record<BodyStyle, Profile> = {
  compact: { cowl: 0.27, roofF: 0.41, roofR: 0.82, deck: 0.955, belt: 0.6, nose: 0.5, deckH: 0.63, tail: 0.62, greenW: 0.87, roofW: 0.8, cornerF: 0.42, cornerR: 0.3, square: 3.2, rakeF: 0.1, rakeR: 0.05, fender: 0.022, pillarR: 0.3, doors: 2, head: 'modern', tailStyle: 'block', grille: 'mesh' },
  hatch: { cowl: 0.29, roofF: 0.43, roofR: 0.8, deck: 0.945, belt: 0.59, nose: 0.47, deckH: 0.63, tail: 0.62, greenW: 0.86, roofW: 0.8, cornerF: 0.46, cornerR: 0.3, square: 3.1, rakeF: 0.12, rakeR: 0.05, fender: 0.03, pillarR: 0.32, doors: 4, head: 'modern', tailStyle: 'block', grille: 'mesh' },
  sedan: { cowl: 0.32, roofF: 0.45, roofR: 0.7, deck: 0.845, belt: 0.6, nose: 0.47, deckH: 0.66, tail: 0.64, greenW: 0.85, roofW: 0.8, cornerF: 0.48, cornerR: 0.38, square: 3.0, rakeF: 0.12, rakeR: 0.08, fender: 0.022, pillarR: 0.55, doors: 4, head: 'modern', tailStyle: 'block', grille: 'slats' },
  coupe: { cowl: 0.36, roofF: 0.5, roofR: 0.66, deck: 0.885, belt: 0.62, nose: 0.47, deckH: 0.66, tail: 0.64, greenW: 0.81, roofW: 0.78, cornerF: 0.55, cornerR: 0.4, square: 2.8, rakeF: 0.16, rakeR: 0.08, fender: 0.04, pillarR: 0.5, doors: 2, head: 'sleek', tailStyle: 'bar', grille: 'mesh' },
  sports: { cowl: 0.34, roofF: 0.47, roofR: 0.6, deck: 0.9, belt: 0.64, nose: 0.45, deckH: 0.72, tail: 0.68, greenW: 0.77, roofW: 0.76, cornerF: 0.66, cornerR: 0.42, square: 2.6, rakeF: 0.2, rakeR: 0.1, fender: 0.06, pillarR: 0.55, doors: 2, head: 'sleek', tailStyle: 'bar', grille: 'split' },
  muscle: { cowl: 0.42, roofF: 0.54, roofR: 0.7, deck: 0.835, belt: 0.63, nose: 0.54, deckH: 0.7, tail: 0.68, greenW: 0.83, roofW: 0.82, cornerF: 0.3, cornerR: 0.28, square: 4.2, rakeF: 0.05, rakeR: 0.04, fender: 0.035, pillarR: 0.6, doors: 2, head: 'quad', tailStyle: 'triple', grille: 'bars' },
  suv: { cowl: 0.26, roofF: 0.36, roofR: 0.9, deck: 0.972, belt: 0.6, nose: 0.58, deckH: 0.64, tail: 0.66, greenW: 0.89, roofW: 0.86, cornerF: 0.36, cornerR: 0.26, square: 4.0, rakeF: 0.08, rakeR: 0.03, fender: 0.03, pillarR: 0.25, doors: 4, head: 'modern', tailStyle: 'block', grille: 'slats' },
  drift: { cowl: 0.35, roofF: 0.48, roofR: 0.68, deck: 0.875, belt: 0.6, nose: 0.44, deckH: 0.66, tail: 0.64, greenW: 0.83, roofW: 0.79, cornerF: 0.5, cornerR: 0.36, square: 3.0, rakeF: 0.14, rakeR: 0.07, fender: 0.045, pillarR: 0.5, doors: 2, head: 'sleek', tailStyle: 'round', grille: 'mesh' },
  classic: { cowl: 0.4, roofF: 0.52, roofR: 0.69, deck: 0.845, belt: 0.6, nose: 0.52, deckH: 0.6, tail: 0.58, greenW: 0.84, roofW: 0.8, cornerF: 0.46, cornerR: 0.44, square: 2.3, rakeF: 0.06, rakeR: 0.12, fender: 0.05, pillarR: 0.5, doors: 2, head: 'round', tailStyle: 'round', grille: 'bars' },
};

export interface BodyDims { L: number; W: number; H: number; wb: number; wr: number; track: number; body: BodyStyle; wide?: boolean }

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const sq = (x: number) => x * x;

export const RING = 25; // points per half ring (sill .. roof centre)
const LOW_RING = [0, 3, 6, 9, 11, 15, 16, 19, 24]; // the ring points a low-detail shell keeps
// Cell ranges along the half ring: side A 0-5, shoulder B 6-8, shelf C 9-10, side glass D 11-15, roof corner E 16-18, roof F 19-23.
const CELL_D0 = 11, CELL_D1 = 14, CELL_F0 = 19;

export interface Section { hw: number; yb: number; ys: number; yc: number; yr: number; hwb: number; hwt: number }

export interface Hit { p: THREE.Vector3; n: THREE.Vector3 }
export type Caster = (a: number, b: number) => Hit | null;

export interface Shell {
  geometry: THREE.BufferGeometry; // groups: 0 paint, 1 glass, 2 pillar trim
  backGeometry: THREE.BufferGeometry; // the same surface without glass, for the cabin lining
  pr: Profile;
  zf: number; zr: number; fAxle: number; rAxle: number;
  zc: number; zrf: number; zrr: number; zd: number; zB: number; sideF: number; sideR: number;
  beltY: number; sill: number; archR: number;
  section(z: number): Section;
  front: Caster; rear: Caster; right: Caster; top: Caster;
}

export function buildShell(d: BodyDims, detail: 'full' | 'low' = 'full'): Shell {
  const pr = PROFILES[d.body];
  const { L, W, H, wb, wr } = d;
  const fo = (L - wb) * 0.52;
  const zf = -wb / 2 - fo, zr = zf + L;
  const fAxle = -wb / 2, rAxle = wb / 2;
  const zAt = (t: number) => zf + L * t;
  const zc = zAt(pr.cowl), zrf = zAt(pr.roofF), zrr = zAt(pr.roofR), zd = zAt(pr.deck);
  const beltY = H * pr.belt, noseY = H * pr.nose, deckY = H * pr.deckH, tailY = H * pr.tail;
  const sill = Math.max(0.15, wr * 0.52);
  const R = wr + 0.07 + (d.wide ? 0.02 : 0);
  const tip = 0.2;
  const round = (u: number) => tip + (1 - tip) * Math.pow(1 - Math.pow(1 - u, pr.square), 1 / pr.square);
  const bump = (dz: number, s: number) => Math.exp(-(dz * dz) / (s * s));
  const fl = pr.fender + (d.wide ? 0.035 : 0);
  const roofTop = H - 0.03;

  const section = (z: number): Section => {
    const uf = clamp01((z - zf) / pr.cornerF), ur = clamp01((zr - z) / pr.cornerR);
    const flare = Math.max(bump(z - fAxle, 0.5), bump(z - rAxle, 0.5));
    const hw = ((W / 2) / (1 + fl)) * round(uf) * round(ur) * (1 + fl * flare);
    let ys: number;
    if (z < zc) { const k = clamp01((z - zf) / (zc - zf)); ys = noseY + (beltY - noseY) * (1 - Math.pow(1 - k, 1.9)); }
    else if (z <= zd) ys = beltY + (deckY - beltY) * ((z - zc) / (zd - zc));
    else { const k = clamp01((z - zd) / (zr - zd)); ys = deckY + (tailY - deckY) * Math.pow(k, 1.6); }
    ys -= 0.05 * sq(1 - uf) + 0.04 * sq(1 - ur);
    let yb = sill + 0.03 * sq(1 - uf) + 0.07 * sq(1 - ur);
    let arch = 0;
    for (const az of [fAxle, rAxle]) { const dz = z - az; if (Math.abs(dz) < R) arch = Math.max(arch, wr + Math.sqrt(R * R - dz * dz)); }
    yb = Math.max(yb, arch);
    // Low cars get raised fenders so there is always metal over the tyre.
    ys = Math.max(ys, (wr + R + 0.08) * Math.max(bump(z - fAxle, 0.62), bump(z - rAxle, 0.62)));
    const yc = ys + 0.035;
    let yr = -1;
    if (z > zc && z < zd) {
      if (z < zrf) yr = beltY + (roofTop - beltY) * Math.pow((z - zc) / (zrf - zc), 0.85);
      else if (z <= zrr) yr = roofTop - 0.02 * sq((z - zrf) / Math.max(0.01, zrr - zrf));
      else yr = roofTop - 0.02 + (deckY - roofTop + 0.02) * Math.pow((z - zrr) / (zd - zrr), 1.25);
    }
    const hwb = Math.min(hw * pr.greenW, hw - 0.09);
    return { hw, yb, ys, yc, yr, hwb, hwt: hwb * pr.roofW };
  };

  const ringOf = (s: Section, out: Float32Array, o: number) => {
    const rs = Math.min(0.075, (s.ys - s.yb) * 0.3);
    const cx = s.hw * 0.98 - rs, cy = s.ys - rs;
    const top = (x: number) => s.ys + (s.yc - s.ys) * (1 - sq(Math.min(1, x / Math.max(0.01, cx))));
    let k = 0;
    const put = (x: number, y: number) => { out[o + k * 2] = x; out[o + k * 2 + 1] = y; k++; };
    for (let i = 0; i <= 6; i++) {
      const v = i / 6;
      const side = v < 0.45 ? 1 - 0.07 * sq((0.45 - v) / 0.45) : 1 - 0.02 * sq((v - 0.45) / 0.55);
      put(s.hw * side, s.yb + (cy - s.yb) * v);
    }
    for (let i = 1; i <= 3; i++) { const a = (i / 3) * Math.PI / 2; put(cx + rs * Math.cos(a), cy + rs * Math.sin(a)); }
    const hwb = Math.min(s.hwb, cx - 0.02);
    for (let i = 1; i <= 2; i++) { const x = cx + (hwb - cx) * (i / 2); put(x, top(x)); }
    const base = top(hwb);
    const rr = Math.min(0.085, Math.max(0, s.yr - base) * 0.35);
    const hwt = Math.min(s.hwt, hwb - 0.01);
    for (let i = 1; i <= 5; i++) { const j = i / 5; const x = hwb + (hwt - hwb) * Math.pow(j, 1.15); put(x, Math.max(base + (s.yr - rr - base) * j, top(x))); }
    const cxr = hwt - rr, cyr = s.yr - rr;
    for (let i = 1; i <= 3; i++) { const a = (i / 3) * Math.PI / 2; const x = cxr + rr * Math.cos(a); put(x, Math.max(cyr + rr * Math.sin(a), top(x))); }
    for (let i = 1; i <= 5; i++) { const x = cxr * (1 - i / 5); put(x, Math.max(s.yr + 0.028 * (1 - sq(x / Math.max(0.01, cxr))), top(x))); }
  };

  // ---- stations
  const zB = pr.doors === 4 ? zrf + (zrr - zrf) * 0.52 : zrf + (zrr + (zd - zrr) * (1 - pr.pillarR) - zrf) * 0.66;
  const sideF = zc + 0.07, sideR = zrr + (zd - zrr) * (1 - pr.pillarR);
  const keys: number[] = [], fill: number[] = [];
  const ends = detail === 'full' ? [0, 0.006, 0.02, 0.045, 0.08, 0.13, 0.2, 0.3, 0.42, 0.56, 0.72, 0.88, 1] : [0, 0.1, 0.45, 1];
  for (const u of ends) { keys.push(zf + pr.cornerF * u, zr - pr.cornerR * u); }
  const archSteps = detail === 'full' ? 14 : 2;
  for (const az of [fAxle, rAxle]) for (let i = 0; i <= archSteps; i++) keys.push(az + R * Math.cos((i / archSteps) * Math.PI));
  if (detail === 'full') { for (const az of [fAxle, rAxle]) keys.push(az - R - 0.035, az + R + 0.035); }
  keys.push(zc, zrf, zrr, zd);
  if (detail === 'full') {
    keys.push(zc + 0.04, sideF, zrf - 0.03, zrr + 0.03, sideR, zd - 0.05, zB - 0.035, zB + 0.035);
    for (let z = zf; z < zr; z += 0.11) fill.push(z);
  } else for (let z = zf; z < zr; z += 0.8) fill.push(z);
  keys.sort((a, b) => a - b);
  const stations: number[] = [];
  const minGap = detail === 'full' ? 0.006 : 0.05;
  for (const z of keys) if (z >= zf - 1e-6 && z <= zr + 1e-6 && (!stations.length || z - stations[stations.length - 1] > minGap)) stations.push(z);
  for (const z of fill) if (!stations.some((s) => Math.abs(s - z) < (detail === 'full' ? 0.035 : 0.3))) stations.push(z);
  stations.sort((a, b) => a - b);
  const NS = stations.length;

  // ---- vertices
  const sel = detail === 'full' ? Array.from({ length: RING }, (_, i) => i) : LOW_RING;
  const RN = sel.length, FULL = RN * 2 - 1;
  const half = new Float32Array(RING * 2);
  const pos = new Float32Array((NS * FULL + 2 * FULL) * 3);
  const rakeLenF = Math.max(0.5, pr.cornerF * 1.25), rakeLenR = Math.max(0.4, pr.cornerR * 1.2);
  const rake = (y: number, z: number) => {
    const wf = 1 - smooth(0, rakeLenF, z - zf), wrr = 1 - smooth(0, rakeLenR, zr - z);
    return z + pr.rakeF * wf * smooth(sill + 0.2, noseY, y) - pr.rakeR * wrr * smooth(sill + 0.28, tailY, y);
  };
  for (let i = 0; i < NS; i++) {
    ringOf(section(stations[i]), half, 0);
    for (let j = 0; j < FULL; j++) {
      const k = sel[j < RN ? j : FULL - 1 - j];
      const x = half[k * 2] * (j < RN ? 1 : -1), y = half[k * 2 + 1];
      pos.set([x, y, rake(y, stations[i])], (i * FULL + j) * 3);
    }
  }
  // End caps (own vertices so the faces stay crisp).
  for (const [e, src] of [[0, 0], [1, NS - 1]] as const) for (let j = 0; j < FULL; j++) {
    const b = (NS * FULL + e * FULL + j) * 3, s = (src * FULL + j) * 3;
    pos[b] = pos[s]; pos[b + 1] = pos[s + 1]; pos[b + 2] = pos[s + 2];
  }

  // ---- faces
  type Quad = { tri: number[]; mat: 0 | 1 | 2; z: number; cell: number; side: number };
  const quads: Quad[] = [];
  const baseOf = (s: Section) => s.ys + (s.yc - s.ys) * (1 - sq(Math.min(1, s.hwb / Math.max(0.01, s.hw * 0.98 - 0.07))));
  const secs = stations.map(section);
  for (let i = 0; i < NS - 1; i++) {
    const zm = (stations[i] + stations[i + 1]) / 2;
    const tall = Math.min(secs[i].yr - baseOf(secs[i]), secs[i + 1].yr - baseOf(secs[i + 1]));
    for (let j = 0; j < FULL - 1; j++) {
      const cj = j < RN - 1 ? j : FULL - 2 - j;
      const cell = sel[cj], cellEnd = sel[cj + 1] - 1;
      const a = i * FULL + j, b = a + 1, c = a + FULL, e = c + 1;
      let mat: 0 | 1 | 2 = 0;
      if (cell >= CELL_D0 && cellEnd <= CELL_D1 && zm > sideF && zm < sideR && tall > 0.1) mat = Math.abs(zm - zB) < 0.035 ? 2 : 1;
      else if (cell >= CELL_F0 && ((zm > zc + 0.04 && zm < zrf - 0.03) || (zm > zrr + 0.03 && zm < zd - 0.05)) && tall > 0.02) mat = 1;
      quads.push({ tri: [a, c, b, b, c, e], mat, z: zm, cell, side: j < RN - 1 ? 1 : -1 });
    }
  }
  // The shell must face outwards: a right-hand door panel has a +x normal.
  const triNormal = (t: number[], k: number, out: THREE.Vector3) => {
    const a = t[k] * 3, b = t[k + 1] * 3, c = t[k + 2] * 3;
    E1.set(pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
    E2.set(pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]);
    return out.crossVectors(E1, E2);
  };
  const probe = quads.find((q) => q.side === 1 && q.cell === 3 && Math.abs(q.z) < 0.4) ?? quads[0];
  if (triNormal(probe.tri, 0, TV).x < 0) for (const q of quads) { q.tri = [q.tri[0], q.tri[2], q.tri[1], q.tri[3], q.tri[5], q.tri[4]]; }
  for (const e of [0, 1]) {
    const o = NS * FULL + e * FULL;
    for (let j = 0; j < RN - 1; j++) {
      const a = o + j, b = o + j + 1, c = o + FULL - 1 - j, f = o + FULL - 2 - j;
      let tri = [a, b, c, b, f, c];
      const nz = triNormal(tri, 0, TV).z + triNormal(tri, 3, QV).z;
      if ((e === 0 && nz > 0) || (e === 1 && nz < 0)) tri = [a, c, b, b, c, f];
      quads.push({ tri, mat: 0, z: e === 0 ? zf : zr, cell: 0, side: 0 });
    }
  }
  quads.sort((p, q) => p.mat - q.mat);
  const index: number[] = [];
  for (const q of quads) index.push(...q.tri);
  const counts = [0, 0, 0];
  for (const q of quads) counts[q.mat] += 6;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setIndex(index);
  geometry.addGroup(0, counts[0], 0);
  geometry.addGroup(counts[0], counts[1], 1);
  geometry.addGroup(counts[0] + counts[1], counts[2], 2);
  geometry.computeVertexNormals();
  const backGeometry = new THREE.BufferGeometry();
  backGeometry.setAttribute('position', geometry.attributes.position);
  backGeometry.setAttribute('normal', geometry.attributes.normal);
  backGeometry.setIndex([...index.slice(0, counts[0]), ...index.slice(counts[0] + counts[1])]);

  // ---- ray casting against subsets of the shell
  const nor = geometry.attributes.normal.array as Float32Array;
  const subset = (pred: (z: number, cell: number, side: number) => boolean) => {
    const out: number[] = [];
    for (const q of quads) if (pred(q.z, q.cell, q.side)) out.push(...q.tri);
    return out;
  };
  const caster = (tris: number[], origin: (a: number, b: number) => [number, number, number], dir: [number, number, number]): Caster => (a, b) => castRay(pos, nor, tris, origin(a, b), dir);
  const frontTris = subset((z) => z < zf + pr.cornerF + 0.45);
  const rearTris = subset((z) => z > zr - pr.cornerR - 0.45);
  const rightTris = subset((_z, cell, side) => side >= 0 && cell <= 12);
  const topTris = subset((_z, cell) => cell >= 6);

  return {
    geometry, backGeometry, pr, zf, zr, fAxle, rAxle, zc, zrf, zrr, zd, zB, sideF, sideR, beltY, sill, archR: R, section,
    front: caster(frontTris, (x, y) => [x, y, zf - 3], [0, 0, 1]),
    rear: caster(rearTris, (x, y) => [x, y, zr + 3], [0, 0, -1]),
    right: caster(rightTris, (z, y) => [W + 2, y, z], [-1, 0, 0]),
    top: caster(topTris, (x, z) => [x, H + 3, z], [0, -1, 0]),
  };
}

const E1 = new THREE.Vector3(), E2 = new THREE.Vector3(), PV = new THREE.Vector3(), TV = new THREE.Vector3(), QV = new THREE.Vector3();

function castRay(pos: Float32Array, nor: Float32Array, tris: number[], o: [number, number, number], d: [number, number, number]): Hit | null {
  let best = Infinity, bu = 0, bv = 0, bi = -1;
  const dx = d[0], dy = d[1], dz = d[2];
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
    E1.set(pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
    E2.set(pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]);
    PV.set(dy * E2.z - dz * E2.y, dz * E2.x - dx * E2.z, dx * E2.y - dy * E2.x);
    const det = E1.dot(PV);
    if (det > -1e-9 && det < 1e-9) continue;
    const inv = 1 / det;
    TV.set(o[0] - pos[a], o[1] - pos[a + 1], o[2] - pos[a + 2]);
    const u = TV.dot(PV) * inv;
    if (u < -1e-5 || u > 1 + 1e-5) continue;
    QV.crossVectors(TV, E1);
    const v = (dx * QV.x + dy * QV.y + dz * QV.z) * inv;
    if (v < -1e-5 || u + v > 1 + 1e-5) continue;
    const dist = E2.dot(QV) * inv;
    if (dist > 1e-4 && dist < best) { best = dist; bu = u; bv = v; bi = t; }
  }
  if (bi < 0) return null;
  const a = tris[bi] * 3, b = tris[bi + 1] * 3, c = tris[bi + 2] * 3, w = 1 - bu - bv;
  const n = new THREE.Vector3(nor[a] * w + nor[b] * bu + nor[c] * bv, nor[a + 1] * w + nor[b + 1] * bu + nor[c + 1] * bv, nor[a + 2] * w + nor[b + 2] * bu + nor[c + 2] * bv).normalize();
  if (n.x * dx + n.y * dy + n.z * dz > 0) n.negate();
  return { p: new THREE.Vector3(o[0] + dx * best, o[1] + dy * best, o[2] + dz * best), n };
}

/** A grid patch that hugs the shell. `map` turns (u, v) in 0..1 into the caster's two coordinates. */
export function patch(cast: Caster, map: (u: number, v: number) => [number, number], nu: number, nv: number, offset: number): THREE.BufferGeometry | null {
  const P: (Hit | null)[] = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { const [a, b] = map(i / nu, j / nv); P.push(cast(a, b)); }
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const id = new Int32Array(P.length).fill(-1);
  let n = 0;
  P.forEach((h, k) => {
    if (!h) return;
    id[k] = n++;
    pos.push(h.p.x + h.n.x * offset, h.p.y + h.n.y * offset, h.p.z + h.n.z * offset);
    nor.push(h.n.x, h.n.y, h.n.z);
    uv.push((k % (nu + 1)) / nu, 1 - Math.floor(k / (nu + 1)) / nv);
  });
  let flip: boolean | null = null;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = id[i + j * (nu + 1)], b = id[i + 1 + j * (nu + 1)], c = id[i + (j + 1) * (nu + 1)], e = id[i + 1 + (j + 1) * (nu + 1)];
    if (a < 0 || b < 0 || c < 0 || e < 0) continue;
    if (flip === null) {
      E1.set(pos[b * 3] - pos[a * 3], pos[b * 3 + 1] - pos[a * 3 + 1], pos[b * 3 + 2] - pos[a * 3 + 2]);
      E2.set(pos[c * 3] - pos[a * 3], pos[c * 3 + 1] - pos[a * 3 + 1], pos[c * 3 + 2] - pos[a * 3 + 2]);
      flip = E1.cross(E2).dot(TV.set(nor[a * 3], nor[a * 3 + 1], nor[a * 3 + 2])) < 0;
    }
    if (flip) idx.push(a, c, b, b, c, e); else idx.push(a, b, c, b, e, c);
  }
  if (!idx.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** A thin strip along a path on the shell (shut lines, trim strips). Points are caster coordinates. */
export function ribbon(cast: Caster, pts: [number, number][], width: number, offset: number): THREE.BufferGeometry | null {
  const hits = pts.map(([a, b]) => cast(a, b)).filter((h): h is Hit => !!h);
  if (hits.length < 2) return null;
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  const dir = new THREE.Vector3(), side = new THREE.Vector3();
  hits.forEach((h, i) => {
    const prev = hits[Math.max(0, i - 1)].p, next = hits[Math.min(hits.length - 1, i + 1)].p;
    dir.subVectors(next, prev).normalize();
    side.crossVectors(dir, h.n).normalize().multiplyScalar(width / 2);
    for (const s of [-1, 1]) {
      pos.push(h.p.x + h.n.x * offset + side.x * s, h.p.y + h.n.y * offset + side.y * s, h.p.z + h.n.z * offset + side.z * s);
      nor.push(h.n.x, h.n.y, h.n.z);
    }
    if (i > 0) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  return g;
}

/** Mirror a geometry across the car's centre plane. */
export function mirrorX(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const m = g.clone();
  const p = m.attributes.position as THREE.BufferAttribute, n = m.attributes.normal as THREE.BufferAttribute | undefined;
  for (let i = 0; i < p.count; i++) { p.setX(i, -p.getX(i)); if (n) n.setX(i, -n.getX(i)); }
  const idx = m.index;
  if (idx) for (let i = 0; i < idx.count; i += 3) { const a = idx.getX(i + 1); idx.setX(i + 1, idx.getX(i + 2)); idx.setX(i + 2, a); }
  else {
    for (const attr of Object.values(m.attributes) as THREE.BufferAttribute[]) {
      const s = attr.itemSize, arr = attr.array as Float32Array;
      for (let i = 0; i < attr.count; i += 3) for (let k = 0; k < s; k++) { const t = arr[(i + 1) * s + k]; arr[(i + 1) * s + k] = arr[(i + 2) * s + k]; arr[(i + 2) * s + k] = t; }
    }
  }
  return m;
}
