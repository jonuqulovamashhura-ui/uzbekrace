// Race furniture for the selected route: a glowing guide ribbon along the route, checkpoint
// arches (the next one highlighted), a start/finish gantry with chequered line, grid boxes and,
// on circuits with tyre wear and fuel on, the pit box.

import * as THREE from 'three';
import type { Route } from '../../../shared/maps/routes';

function chevronTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 64, 128);
  g.strokeStyle = 'rgba(255,255,255,0.95)';
  g.lineWidth = 12;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(10, 84); g.lineTo(32, 44); g.lineTo(54, 84);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function checkerTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 32;
  const g = c.getContext('2d')!;
  for (let x = 0; x < 16; x++) for (let y = 0; y < 4; y++) { g.fillStyle = (x + y) % 2 ? '#111' : '#f4f4f4'; g.fillRect(x * 8, y * 8, 8, 8); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.NearestFilter;
  return t;
}

/** The painted pit bay: yellow outline, hatched ends and "PIT" reading towards the driver. */
function pitBayTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 320;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 128, 320);
  g.fillStyle = 'rgba(255, 210, 60, 0.14)';
  g.fillRect(0, 0, 128, 320);
  g.strokeStyle = '#ffd23c';
  g.lineWidth = 10;
  g.strokeRect(5, 5, 118, 310);
  g.save();
  g.beginPath(); g.rect(5, 5, 118, 40); g.rect(5, 275, 118, 40); g.clip();
  g.lineWidth = 8;
  for (let x = -60; x < 190; x += 22) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 50, 320); g.stroke(); }
  g.restore();
  g.fillStyle = '#ffd23c';
  g.font = '900 54px Inter, system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('PIT', 64, 160);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function bannerTexture(text: string, color: string) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 1024, 0);
  grad.addColorStop(0, '#0b0e14'); grad.addColorStop(0.5, '#151a24'); grad.addColorStop(1, '#0b0e14');
  g.fillStyle = grad; g.fillRect(0, 0, 1024, 128);
  g.fillStyle = color; g.fillRect(0, 0, 1024, 8); g.fillRect(0, 120, 1024, 8);
  g.font = '800 76px Inter, system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#ffffff';
  g.fillText(text, 512, 68);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class RaceView {
  readonly root = new THREE.Group();
  private arches: { group: THREE.Group; mat: THREE.MeshStandardMaterial }[] = [];
  private ribbonTex: THREE.Texture;
  private disposables: { dispose(): void }[] = [];
  private activeGate = -1;

  constructor(readonly route: Route, pits = false) {
    this.root.name = 'race';
    this.ribbonTex = chevronTexture();
    this.disposables.push(this.ribbonTex);
    this.buildRibbon();
    this.buildGates();
    this.buildGrid();
    if (pits && route.pit) this.buildPit();
  }

  /** The pit box: a painted bay in the kerb lane, a sign facing arriving cars, and a fuel pump. */
  private buildPit() {
    const p = this.route.pit!;
    const group = new THREE.Group();
    group.name = 'pit';
    group.position.set(p.x, p.y, p.z);
    // Local -z is the direction of travel, +x the kerb side (as for the gates).
    group.rotation.y = Math.atan2(p.dx, p.dz) + Math.PI;
    const tex = pitBayTexture();
    const bayMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, fog: true });
    const bay = new THREE.Mesh(new THREE.PlaneGeometry(p.halfWidth * 2, p.halfLen * 2), bayMat);
    bay.rotation.x = -Math.PI / 2;
    bay.position.y = 0.07;
    bay.renderOrder = 2;
    group.add(bay);
    // Sign on a post at the kerb, at the entry end, facing the arriving car.
    const postMat = new THREE.MeshStandardMaterial({ color: 0x30343c, roughness: 0.6, metalness: 0.4 });
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 3.4, 8), postMat);
    post.position.set(p.halfWidth + 1.4, 1.7, p.halfLen);
    const signTex = bannerTexture('PIT · FUEL · TYRES', '#ffd23c');
    const signMat = new THREE.MeshBasicMaterial({ map: signTex });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 0.55), signMat);
    sign.position.set(p.halfWidth + 1.4, 3.2, p.halfLen + 0.12);
    const signBack = new THREE.Mesh(sign.geometry, signMat);
    signBack.rotation.y = Math.PI;
    signBack.position.set(p.halfWidth + 1.4, 3.2, p.halfLen - 0.12);
    // Fuel pump beside the middle of the bay, with a lit top.
    const pumpMat = new THREE.MeshStandardMaterial({ color: 0xd8dde4, roughness: 0.5 });
    const pump = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.5, 0.45), pumpMat);
    pump.position.set(p.halfWidth + 1.1, 0.75, 0);
    const lampMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffd23c, emissiveIntensity: 1.2 });
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.18, 0.47), lampMat);
    lamp.position.set(p.halfWidth + 1.1, 1.55, 0);
    group.add(post, sign, signBack, pump, lamp);
    this.root.add(group);
    this.disposables.push(tex, bayMat, bay.geometry, postMat, post.geometry, signTex, signMat, sign.geometry, pumpMat, pump.geometry, lampMat, lamp.geometry);
  }

  private buildRibbon() {
    const r = this.route;
    const n = r.x.length;
    const segs = r.loop ? n : n - 1;
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    const hw = 1.1;
    for (let i = 0; i <= segs; i++) {
      const k = i % n;
      const a = (k - 1 + n) % n, b = (k + 1) % n;
      const ia = r.loop ? a : Math.max(0, k - 1), ib = r.loop ? b : Math.min(n - 1, k + 1);
      let dx = r.x[ib] - r.x[ia], dz = r.z[ib] - r.z[ia];
      const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
      const s = i === segs && r.loop ? r.length : r.s[k];
      const y = r.y[k] + 0.07;
      pos.push(r.x[k] - dz * hw, y, r.z[k] + dx * hw, r.x[k] + dz * hw, y, r.z[k] - dx * hw);
      uv.push(0, s / 2.2, 1, s / 2.2);
      if (i < segs) { const o = i * 2; idx.push(o, o + 2, o + 1, o + 1, o + 2, o + 3); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    const m = new THREE.MeshBasicMaterial({ map: this.ribbonTex, color: 0x39d0ff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, fog: true });
    const mesh = new THREE.Mesh(g, m);
    mesh.renderOrder = 2;
    this.root.add(mesh);
    this.disposables.push(g, m);
  }

  private buildGates() {
    const r = this.route;
    const postGeo = new THREE.CylinderGeometry(0.22, 0.28, 6.5, 10);
    const beamGeo = new THREE.BoxGeometry(1, 0.5, 0.35);
    this.disposables.push(postGeo, beamGeo);
    const finishIdx = r.loop ? 0 : r.gates.length - 1;
    r.gates.forEach((g, i) => {
      const group = new THREE.Group();
      group.position.set(g.x, g.y, g.z);
      group.rotation.y = Math.atan2(g.dx, g.dz) + Math.PI;
      const w = g.halfWidth * 2 - 6;
      const isFinish = i === finishIdx;
      const mat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: isFinish ? 0xe9edf2 : 0x39d0ff, emissiveIntensity: 0.5, transparent: true, opacity: 0.85, roughness: 1 });
      this.disposables.push(mat);
      for (const side of [-1, 1]) {
        const p = new THREE.Mesh(postGeo, mat);
        p.position.set((side * w) / 2, 3.25, 0);
        group.add(p);
      }
      const beam = new THREE.Mesh(beamGeo, mat);
      beam.scale.x = w;
      beam.position.y = 6.4;
      group.add(beam);
      if (isFinish) {
        const tex = bannerTexture(r.loop ? 'START · FINISH' : 'FINISH', '#39d0ff');
        // Two single-sided panels back to back: a double-sided plane shows the text mirrored from behind.
        const bm = new THREE.MeshBasicMaterial({ map: tex });
        const bh = 1.2;
        const banner = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(w, bh * 8), bh), bm);
        banner.position.y = 6.4 + bh / 2 + 0.25;
        const back = new THREE.Mesh(banner.geometry, bm);
        back.rotation.y = Math.PI;
        back.position.copy(banner.position);
        group.add(banner, back);
        const ct = checkerTexture();
        ct.wrapS = THREE.RepeatWrapping;
        ct.repeat.set(w / 16, 1);
        const cm = new THREE.MeshStandardMaterial({ map: ct, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
        const line = new THREE.Mesh(new THREE.PlaneGeometry(w, 2), cm);
        line.rotation.x = -Math.PI / 2;
        line.position.y = 0.06;
        group.add(line);
        this.disposables.push(tex, bm, ct, cm, banner.geometry, line.geometry);
      }
      group.visible = true;
      this.root.add(group);
      this.arches.push({ group, mat });
    });
  }

  private buildGrid() {
    const r = this.route;
    const geo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(2.4, 5));
    const mat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false });
    this.disposables.push(geo, mat);
    for (const s of r.grid) {
      const l = new THREE.LineSegments(geo, mat);
      l.rotation.set(-Math.PI / 2, 0, s.yaw);
      const yy = r.y[0];
      l.position.set(s.x, yy + 0.06, s.z);
      this.root.add(l);
    }
  }

  /** Highlight the next gate; hide passed ones a little. */
  setNextGate(next: number, time: number) {
    if (next !== this.activeGate) {
      this.activeGate = next;
      const n = this.arches.length;
      this.arches.forEach((a, i) => {
        const ahead = (i - next + n) % n;
        a.group.visible = this.route.loop ? ahead < 6 : i >= next && i < next + 6;
        a.mat.opacity = ahead === 0 ? 0.95 : 0.35;
      });
    }
    const a = this.arches[next];
    if (a) a.mat.emissiveIntensity = 0.95 + Math.sin(time * 6) * 0.3;
    this.ribbonTex.offset.y = -(time * 0.8) % 1;
  }

  showAll() { for (const a of this.arches) { a.group.visible = true; a.mat.opacity = 0.5; } this.activeGate = -1; }

  dispose() {
    this.root.removeFromParent();
    for (const d of this.disposables) d.dispose();
  }
}
