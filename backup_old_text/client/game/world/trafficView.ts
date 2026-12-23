// Draws the server's traffic cars. They arrive in the snapshot stream under their own slot range;
// each is interpolated like a remote player's car and drawn with the same car model (and level of
// detail) in a plain factory colour, without a name tag. Kept apart from the players' cars so the
// leaderboard, spectating, voices and the minimap never see them.

import * as THREE from 'three';
import type { CarSnap } from '../../../shared/protocol/binary';
import { CAR_BRAKE, CAR_LIGHTS } from '../../../shared/protocol/binary';
import { TRAFFIC_MODELS, trafficLook } from '../../../shared/race/traffic';
import { defaultCosmetics } from '../../../shared/upgrade-catalog/garage';
import { VEHICLE_BY_ID } from '../../../shared/vehicle-catalog/vehicles';
import { CarView, type CarVisualState } from '../vehicles/carView';
import { SnapshotBuffer, emptySample, type Sampled } from '../networking/interpolation';

interface Entry { view: CarView; paint: string; buf: SnapshotBuffer; sample: Sampled; vis: CarVisualState; lastSeen: number }

/** Parked views per model. Building a car takes ~40 ms, and traffic cars come and go all the time. */
const POOL_PER_MODEL = 10;
/** How often each model is drawn, for building views ahead of need. */
const SHARE: Record<string, number> = {};
for (const id of TRAFFIC_MODELS) SHARE[id] = (SHARE[id] ?? 0) + 1 / TRAFFIC_MODELS.length;

const FWD = new THREE.Vector3();

export class TrafficView {
  private readonly cars = new Map<number, Entry>();
  private readonly pool = new Map<string, { view: CarView; paint: string }[]>();
  /** Compiles a new view's GPU pipelines in the background (the renderer's prepare). */
  compile: ((o: THREE.Object3D) => Promise<void>) | null = null;
  /** Views whose pipelines are compiled. A car is shown only once its view is in here. */
  private readonly ready = new WeakSet<CarView>();
  /** Shadows only near the camera; set from the graphics preset. */
  constructor(private readonly scene: THREE.Scene, private readonly shadows: boolean) {}

  get count() { return this.cars.size; }
  /** Where the traffic cars are drawn (for pedestrians stepping out of the way). */
  positions(out: THREE.Vector3[]) { for (const e of this.cars.values()) out.push(e.vis.p); return out; }
  /** Traffic cars for the pedestrian simulation: position, velocity and heading. */
  crowdCars(out: { x: number; z: number; vx: number; vz: number; yaw: number }[]) {
    for (const e of this.cars.values()) {
      const f = FWD.set(0, 0, -1).applyQuaternion(e.vis.q);
      out.push({ x: e.vis.p.x, z: e.vis.p.z, vx: e.vis.v.x, vz: e.vis.v.z, yaw: Math.atan2(f.x, f.z) });
    }
    return out;
  }

  push(tick: number, c: CarSnap) {
    let e = this.cars.get(c.slot);
    if (!e) e = this.add(c.slot);
    e.buf.push(tick, c);
    e.lastSeen = performance.now();
  }

  private makeView(id: string, paint: string) {
    const def = VEHICLE_BY_ID.get(id)!;
    const cos = { ...defaultCosmetics(def.id, ''), primary: paint };
    const view = new CarView(def, cos, [], '', '#ffffff', 0, { spotLights: 0, isLocal: false });
    view.nameTag.visible = false;
    view.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.castShadow = this.shadows && !m.userData.noShadow; });
    this.scene.add(view.root);
    // A new view stays hidden until its pipelines are compiled in the background: drawn before
    // that, they compile in the middle of a frame and the game freezes for up to a second. Cars
    // appear about 300 m away, so the wait (a few frames) is not seen.
    // If the compile queue is slow (a throttled tab), it is shown after 1.5 s anyway: traffic is
    // solid, and an invisible car on the road would be worse than a hitch.
    view.root.visible = false;
    const shown = () => {
      if (this.ready.has(view)) return;
      this.ready.add(view);
      for (const e of this.cars.values()) if (e.view === view) view.root.visible = true;
    };
    if (this.compile) { this.compile(view.root).then(shown, shown); setTimeout(shown, 1500); } else shown();
    return view;
  }

  /**
   * Build at most one parked view a frame until each model has enough views (live and parked) for
   * the room's traffic density, so cars appearing mid-race never stall a frame on a ~40 ms build.
   * This runs from the first traffic car on, i.e. during the countdown.
   */
  private warm(density: number) {
    for (const [id, share] of Object.entries(SHARE)) {
      const want = Math.min(POOL_PER_MODEL, Math.ceil(density * share * 1.25) + 1);
      const have = (this.pool.get(id)?.length ?? 0) + [...this.cars.values()].filter((e) => e.view.def.id === id).length;
      if (have >= want) continue;
      const paint = '#6b6e74', view = this.makeView(id, paint);
      const list = this.pool.get(id) ?? [];
      list.push({ view, paint });
      this.pool.set(id, list);
      return;
    }
  }

  private add(slot: number): Entry {
    const look = trafficLook(slot);
    const def = VEHICLE_BY_ID.get(look.vehicleId)!;
    let view: CarView;
    const parked = this.pool.get(def.id)?.pop();
    if (parked) {
      view = parked.view;
      repaint(view, parked.paint, look.paint);
      view.root.visible = this.ready.has(view);
    } else view = this.makeView(def.id, look.paint);
    const e: Entry = {
      view, paint: look.paint, buf: new SnapshotBuffer(), sample: emptySample(), lastSeen: performance.now(),
      vis: { p: new THREE.Vector3(), q: new THREE.Quaternion(), v: new THREE.Vector3(), steer: 0, rpm: 0, gear: 1, throttle: 0, braking: false, reversing: false, lights: false, nitro: false, ghost: false, damage: 0 },
    };
    this.cars.set(slot, e);
    return e;
  }

  /** Stop drawing a car; its view is parked for the next car of the same model unless `drop`. */
  private remove(slot: number, drop = false) {
    const e = this.cars.get(slot);
    if (!e) return;
    this.cars.delete(slot);
    const list = this.pool.get(e.view.def.id) ?? [];
    if (!drop && list.length < POOL_PER_MODEL) {
      e.view.root.visible = false;
      list.push({ view: e.view, paint: e.paint });
      this.pool.set(e.view.def.id, list);
      return;
    }
    e.view.root.removeFromParent();
    e.view.dispose();
  }

  private drain() {
    for (const list of this.pool.values()) for (const { view } of list) { view.root.removeFromParent(); view.dispose(); }
    this.pool.clear();
  }

  /** Rebuild every car's model (production bodies finished loading). */
  rebuild() { for (const slot of [...this.cars.keys()]) this.remove(slot, true); this.drain(); }

  update(dt: number, renderTick: number, camPos: THREE.Vector3, night: number, density: number) {
    const now = performance.now();
    if (this.cars.size && density) this.warm(density);
    for (const [slot, e] of [...this.cars]) {
      // Out of range or recycled by the server: it simply stops arriving.
      if (now - e.lastSeen > 1500) { this.remove(slot); continue; }
      if (!e.buf.sample(renderTick, e.sample)) continue;
      const s = e.sample, v = e.vis;
      v.p.set(s.p[0], s.p[1], s.p[2]);
      v.q.set(s.q[0], s.q[1], s.q[2], s.q[3]);
      v.v.set(s.v[0], s.v[1], s.v[2]);
      v.steer = s.steer; v.rpm = s.rpm; v.gear = s.gear; v.throttle = s.throttle;
      v.braking = !!(s.flags & CAR_BRAKE);
      v.lights = !!(s.flags & CAR_LIGHTS);
      v.damage = s.damage;
      e.view.update(v, dt, v.p.distanceTo(camPos), night);
    }
  }

  clear() { for (const slot of [...this.cars.keys()]) this.remove(slot, true); this.drain(); }
}

/** Swap a parked view's paint: every material still carrying the old colour takes the new one. */
function repaint(view: CarView, from: string, to: string) {
  if (from === to) return;
  const old = new THREE.Color(from).getHex(), next = new THREE.Color(to);
  view.root.traverse((o) => {
    const mats = (o as THREE.Mesh).material;
    if (!mats) return;
    for (const m of Array.isArray(mats) ? mats : [mats]) {
      const c = (m as THREE.MeshStandardMaterial).color;
      if (c && c.getHex() === old) c.copy(next);
    }
  });
}
