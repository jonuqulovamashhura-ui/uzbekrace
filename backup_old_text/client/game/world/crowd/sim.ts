// Pedestrian simulation (client only, cosmetic: nothing here reaches the server or affects
// racing, and nothing rewards or scores contact with pedestrians).
//
// Navigation: every road with pavements gets a walking lane per side, cut where it meets a
// junction. Lane ends at the same junction are linked: round the corner (same kerb) or across a
// road arm on the zebra crossing, which follows the traffic signals (walk with the parallel traffic's
// green, never start on amber) and, without signals, waits for a gap in traffic. Static obstacles
// along a lane (lamp posts, hydrants, bins, cabinets) are projected onto it once, so walkers step
// round them.
//
// People: each has a profile (pace, gait, patience, how often they stop to use a phone, talk, wait
// or look around, how nervous they are near cars) and a randomised schedule. They keep right when
// meeting someone, slow behind or overtake slower walkers, pair up to talk, turn to look at fast
// cars and horns, step away from a car that mounts the pavement, run from one that is about to hit
// them, and if a car does hit them they stumble or fall and get up again (root driven by the
// impact, the body by authored stumble, fall and get-up clips), while people nearby flinch and
// look. Then everybody resumes what they were doing.
//
// Cost: agents far from the camera think at a lower rate (every 2nd or 4th frame); animation
// clocks advance every frame. The renderer (index.ts) picks the level of detail.

import { getWorld, type World, type Collider } from '../../../../shared/maps/world';
import { BRIDGE, TUNNEL, type Road } from '../../../../shared/maps/roads';
import { mulberry32 } from '../../../../shared/math/rng';

export type Clip = 'idle' | 'talk' | 'phone' | 'wait' | 'shake' | 'nod' | 'press' | 'walk' | 'walkFormal' | 'walkCarry' | 'jog' | 'run' | 'flinch' | 'stumble' | 'fall' | 'getUp' | 'sit' | 'sitTalk';
export type State = 'walk' | 'idle' | 'waitCross' | 'cross' | 'flee' | 'stumble' | 'fall' | 'down' | 'getUp' | 'react' | 'talk';

/** Natural speed and duration of each clip, filled in from the retargeted animation. */
export interface ClipInfo { duration: number; speed: number; loop: boolean }

export interface Lane { id: number; road: Road; side: 1 | -1; s0: number; s1: number; nodes: [Node, Node]; obstacles: { s: number; lat: number; r: number }[] }
export interface Node { id: number; x: number; z: number; lane: Lane; end: 0 | 1; junction: number; links: Link[] }
export interface Link { to: Node; kind: 'corner' | 'cross'; axis: 'x' | 'z'; signal: boolean; len: number }

/** Pavement band, metres from the road's edge: kerb side and building side. */
const LAT_MIN = 0.9, LAT_MAX = 3.7, LAT_MID = 2.3;

export class NavGraph {
  readonly lanes: Lane[] = [];
  readonly nodes: Node[] = [];

  constructor(world: World) {
    const roads = world.roads.filter((r) => r.sidewalks);
    // Off the pavement: on another road's carriageway (a cross street) or inside a junction.
    const inJunction = (x: number, z: number, own: Road) => {
      const hit = world.roadIndex.nearest(x, z, (o) => o !== own);
      if (hit && hit.dist < hit.road.width / 2 + 0.4) return true;
      for (const f of world.intersections) { const h = f.size / 2 - 0.5; if (Math.abs(x - f.x) < h && Math.abs(z - f.z) < h) return true; }
      return false;
    };
    for (const r of roads) {
      for (const side of [1, -1] as const) {
        let start = -1;
        const step = 1;
        const flush = (s0: number, s1: number) => {
          if (s1 - s0 < 6) return;
          const lane: Lane = { id: this.lanes.length, road: r, side, s0, s1, nodes: null as unknown as [Node, Node], obstacles: [] };
          const mk = (s: number, end: 0 | 1): Node => { const p = lanePoint(lane, s, LAT_MID); return { id: this.nodes.length + end, x: p.x, z: p.z, lane, end, junction: -1, links: [] }; };
          lane.nodes = [mk(s0, 0), mk(s1, 1)];
          this.nodes.push(...lane.nodes);
          this.lanes.push(lane);
        };
        for (let s = 0; s <= r.length; s += step) {
          const p = lanePoint({ road: r, side } as Lane, s, LAT_MID);
          const ok = !(p.flags & (BRIDGE | TUNNEL)) && !inJunction(p.x, p.z, r);
          if (ok && start < 0) start = s;
          if ((!ok || s + step > r.length) && start >= 0) { flush(start, ok ? s : s - step); start = -1; }
        }
      }
    }
    // Junction membership and links.
    for (const n of this.nodes) {
      let best = -1, bd = Infinity;
      world.intersections.forEach((f, i) => { const d = Math.hypot(n.x - f.x, n.z - f.z); if (d < f.size / 2 + 9 && d < bd) { bd = d; best = i; } });
      n.junction = best;
    }
    const byJunction = new Map<number, Node[]>();
    for (const n of this.nodes) if (n.junction >= 0) { let l = byJunction.get(n.junction); if (!l) byJunction.set(n.junction, (l = [])); l.push(n); }
    for (const [ji, list] of byJunction) {
      const f = world.intersections[ji];
      for (const a of list) for (const b of list) {
        if (a === b) continue;
        const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
        if (d < 9) { if (a.lane !== b.lane) a.links.push({ to: b, kind: 'corner', axis: Math.abs(dx) > Math.abs(dz) ? 'x' : 'z', signal: false, len: d }); continue; }
        // A crossing over one arm of the junction: its middle is out on the arm, not in the box.
        const mx = (a.x + b.x) / 2 - f.x, mz = (a.z + b.z) / 2 - f.z;
        const along = Math.abs(dx) > Math.abs(dz) ? 'x' : 'z';
        const straight = Math.min(Math.abs(dx), Math.abs(dz)) < 3;
        if (straight && Math.hypot(mx, mz) > f.size * 0.3 && d < f.size + 16) a.links.push({ to: b, kind: 'cross', axis: along, signal: f.signals, len: d });
      }
    }
    // Static obstacles along each lane.
    const found: Collider[] = [];
    for (const lane of this.lanes) {
      const seen = new Set<Collider>();
      for (let s = lane.s0; s <= lane.s1; s += 6) {
        const p = lanePoint(lane, s, LAT_MID);
        world.colliders.query(p.x, p.z, 6, found);
        for (const c of found) {
          if (seen.has(c)) continue;
          seen.add(c);
          const r = c.type === 1 ? c.r : Math.min(Math.hypot(c.hx, c.hz), 1.2);
          if (c.type === 0 && Math.max(c.hx, c.hz) > 2) continue; // buildings: lanes stay off them already
          const pr = project(lane, c.x, c.z);
          if (pr && pr.lat > LAT_MIN - 1 && pr.lat < LAT_MAX + 1) lane.obstacles.push({ s: pr.s, lat: pr.lat, r: r + 0.3 });
        }
      }
      lane.obstacles.sort((a, b) => a.s - b.s);
    }
  }

  /** A random point on a random lane (for spawning). */
  private near: { lanes: Lane[]; total: number; x: number; z: number; r: number } | null = null;

  /**
   * A random point on the pavement within about `r` of (x, z), uniform over pavement length. The
   * lanes in range are cached and refreshed once the centre has moved a quarter of the radius.
   */
  randomPlace(rng: () => number, x: number, z: number, r: number) {
    let c = this.near;
    if (!c || c.r !== r || Math.hypot(c.x - x, c.z - z) > r / 4) {
      const lanes = this.lanes.filter((l) => segDist(x, z, l.nodes[0], l.nodes[1]) < r * 1.25);
      c = this.near = { lanes, total: lanes.reduce((a, l) => a + l.s1 - l.s0, 0), x, z, r };
    }
    if (!c.lanes.length) return null;
    let t = rng() * c.total;
    for (const lane of c.lanes) {
      const len = lane.s1 - lane.s0;
      if (t <= len) return { lane, s: lane.s0 + t };
      t -= len;
    }
    const lane = c.lanes[c.lanes.length - 1];
    return { lane, s: lane.s1 };
  }
}

/** Distance from (x, z) to the segment a–b (a lane's straight-line extent). */
function segDist(x: number, z: number, a: { x: number; z: number }, b: { x: number; z: number }) {
  const dx = b.x - a.x, dz = b.z - a.z, l = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l));
  return Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
}

/** Position on a lane at arc length s and `lat` metres outward from the road's edge. */
export function lanePoint(lane: Pick<Lane, 'road' | 'side'>, s: number, lat: number) {
  const r = lane.road;
  s = Math.max(0, Math.min(r.length, s));
  let lo = 0, hi = r.s.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (r.s[mid] <= s) lo = mid; else hi = mid; }
  const seg = r.s[hi] - r.s[lo] || 1, f = (s - r.s[lo]) / seg;
  const tx = (r.x[hi] - r.x[lo]) / seg, tz = (r.z[hi] - r.z[lo]) / seg;
  const off = (r.width / 2 + lat) * lane.side;
  return { x: r.x[lo] + (r.x[hi] - r.x[lo]) * f - tz * off, z: r.z[lo] + (r.z[hi] - r.z[lo]) * f + tx * off, tx, tz, flags: r.flags[lo] };
}

/** Arc length and outward offset of a point relative to a lane (null if beyond its ends). */
function project(lane: Lane, x: number, z: number) {
  const r = lane.road;
  let best: { s: number; lat: number } | null = null, bd = Infinity;
  for (let i = 0; i + 1 < r.x.length; i++) {
    if (r.s[i + 1] < lane.s0 - 2 || r.s[i] > lane.s1 + 2) continue;
    const ax = r.x[i], az = r.z[i], dx = r.x[i + 1] - ax, dz = r.z[i + 1] - az;
    const L2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
    const px = ax + dx * t, pz = az + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < bd) {
      bd = d;
      const L = Math.sqrt(L2);
      const side = Math.sign(-dz / L * (x - px) + dx / L * (z - pz)) || 1;
      best = { s: r.s[i] + t * L, lat: side === lane.side ? d - r.width / 2 : -99 };
    }
  }
  return best && best.s >= lane.s0 - 1 && best.s <= lane.s1 + 1 ? best : null;
}

// --------------------------------------------------------------- traffic signals

/** Signal phase 0..7 of the 28 s cycle the city's lights use (cityView.ts). */
export const signalPhase = (t: number) => Math.floor(((t % 28) / 28) * 8);
/**
 * Whether walking along `axis` may start: with the parallel traffic's green. Lights facing ±x
 * (phase offset 4) are green in phases 4-6, those facing ±z in 0-2; phase 3 and 7 are amber.
 */
export function walkSignal(axis: 'x' | 'z', t: number): 'walk' | 'clear' | 'stop' {
  const local = (signalPhase(t) + (axis === 'x' ? 4 : 0)) % 8;
  return local < 3 ? 'walk' : local === 3 ? 'clear' : 'stop';
}

// --------------------------------------------------------------- agents

export interface Profile { pace: number; gait: Clip; patience: number; phone: number; social: number; nerves: number; curiosity: number }

export interface Agent {
  id: number;
  character: number;
  scale: number;
  /** Recolour of the clothes above and below the waist (rgb, amount). */
  tint: [number, number, number, number];
  lower: [number, number, number, number];
  hair: [number, number, number, number];
  profile: Profile;
  // navigation
  lane: Lane; s: number; dir: 1 | -1; lat: number; latGoal: number;
  link: Link | null; from: Node | null; linkT: number;
  /** Where the current link (crossing, corner) started: the person's own spot, not the node's. */
  fromX: number; fromZ: number;
  // body
  x: number; y: number; z: number; heading: number; speed: number; vx: number; vz: number;
  state: State; timer: number; plan: number; partner: Agent | null;
  knockX: number; knockZ: number;
  // animation
  clip: Clip; time: number; rate: number; prev: Clip; prevTime: number; prevRate: number; fade: number;
  // attention (near characters turn their head)
  lookX: number; lookZ: number; look: number;
  // bookkeeping
  acc: number; dist: number; seed: number;
  /** Seconds left before a startled person starts to run. */
  startle: number;
}

export interface Car { x: number; z: number; vx: number; vz: number; yaw: number }
export interface Horn { x: number; z: number }

const HAIR = [[0.05, 0.04, 0.035], [0.12, 0.08, 0.05], [0.22, 0.14, 0.08], [0.35, 0.2, 0.1], [0.55, 0.42, 0.25], [0.4, 0.17, 0.08]];
const GREY = [[0.6, 0.6, 0.6], [0.78, 0.77, 0.75], [0.45, 0.44, 0.43]];
// Clothing recolours, as the colour of a mid-grey fabric (the shader keeps the fabric's shading).
// null keeps the outfit's own colour.
const TOPS: (number[] | null)[] = [null, null, [0.92, 0.92, 0.9], [0.12, 0.12, 0.13], [0.45, 0.46, 0.48], [0.13, 0.17, 0.32], [0.55, 0.13, 0.12],
  [0.2, 0.33, 0.24], [0.74, 0.66, 0.5], [0.78, 0.6, 0.18], [0.4, 0.12, 0.2], [0.13, 0.38, 0.42], [0.5, 0.62, 0.78], [0.38, 0.4, 0.2], [0.85, 0.45, 0.35]];
const BOTTOMS: (number[] | null)[] = [null, null, [0.13, 0.2, 0.34], [0.1, 0.1, 0.11], [0.22, 0.23, 0.25], [0.62, 0.55, 0.42], [0.14, 0.15, 0.25],
  [0.45, 0.46, 0.47], [0.3, 0.22, 0.16], [0.35, 0.45, 0.6]];
const recolour = (c: number[] | null): [number, number, number, number] => (c ? [c[0], c[1], c[2], 1] : [1, 1, 1, 0]);

export interface Cast { count: number; old: boolean[]; walk: Clip[] }

export class CrowdSim {
  readonly agents: Agent[] = [];
  readonly nav: NavGraph;
  readonly world: World;
  private rng = mulberry32(90210);
  private nextId = 1;
  private filled = 0;
  private camX: number | null = null;
  private camZ: number | null = null;
  private grid = new Map<number, Agent[]>();
  private found: Collider[] = [];
  /** Clip timings per character (natural speeds differ with leg length). */
  clipSets: Record<Clip, ClipInfo>[] = [];
  private fallback: Record<Clip, ClipInfo> = Object.fromEntries((['idle', 'talk', 'phone', 'wait', 'shake', 'nod', 'press', 'walk', 'walkFormal', 'walkCarry', 'jog', 'run', 'flinch', 'stumble', 'fall', 'getUp', 'sit', 'sitTalk'] as Clip[]).map((c) => [c, { duration: 1, speed: c === 'run' ? 4.5 : c === 'jog' ? 2.8 : c.startsWith('walk') ? 1.3 : 0, loop: !['nod', 'press', 'flinch', 'stumble', 'fall', 'getUp'].includes(c) }])) as Record<Clip, ClipInfo>;
  cast: Cast = { count: 1, old: [false], walk: ['walk'] };
  private ci(a: Agent) { return this.clipSets[a.character] ?? this.fallback; }
  /** Seconds on the city's clock (drives the signals); the game sets it every frame. */
  clock = 0;
  /** Incidents (knock-downs) this frame, for nearby reactions. */
  private incidents: { x: number; z: number }[] = [];
  /** Total thinks this frame (for the overlay). */
  thinks = 0;

  constructor(world = getWorld()) {
    this.world = world;
    this.nav = new NavGraph(world);
  }

  // ------------------------------------------------------------ population

  private profile(): Profile {
    const r = this.rng;
    return { pace: 1.05 + r() * 0.5, gait: 'walk', patience: 0.3 + r() * 0.7, phone: r() * r(), social: r(), nerves: 0.3 + r() * 0.7, curiosity: r() };
  }

  private spawn(camX: number, camZ: number, fx: number, fz: number, near: number, far: number, initial = false): Agent | null {
    for (let k = 0; k < 24; k++) {
      const place = this.nav.randomPlace(this.rng, camX, camZ, far);
      if (!place) break;
      const { lane, s } = place;
      const p = lanePoint(lane, s, LAT_MID);
      const dx = p.x - camX, dz = p.z - camZ, d = Math.hypot(dx, dz);
      if (d < near || d > far) continue;
      // Denser close to the camera, where people are seen, thinner towards the edge of the ring.
      if (this.rng() > Math.min(1, 55 / d)) continue;
      // Prefer places out of view (behind the camera or far), so people do not pop in.
      if (!initial && d < far * 0.6 && (dx * fx + dz * fz) / (d || 1) > 0.35) continue;
      const r = this.rng;
      const character = Math.floor(r() * this.cast.count);
      const old = this.cast.old[character];
      const hair = old ? GREY[Math.floor(r() * GREY.length)] : HAIR[Math.floor(r() * HAIR.length)];
      const top = TOPS[Math.floor(r() * TOPS.length)], bottom = BOTTOMS[Math.floor(r() * BOTTOMS.length)];
      const profile = this.profile();
      profile.gait = this.cast.walk[character] ?? 'walk';
      if (old) profile.pace *= 0.8;
      if (r() < 0.08) profile.gait = 'walkCarry';
      const lat = r() < 0.5 ? LAT_MIN + 0.4 + r() * 0.7 : LAT_MAX - 0.4 - r() * 0.6;
      const a: Agent = {
        id: this.nextId++, character, scale: 0.96 + r() * 0.08,
        tint: recolour(top), lower: recolour(bottom), hair: [hair[0], hair[1], hair[2], r() < 0.85 ? 1 : 0],
        profile, lane, s, dir: r() < 0.5 ? 1 : -1, lat, latGoal: lat, link: null, from: null, linkT: 0, fromX: 0, fromZ: 0,
        x: p.x, y: this.world.heightAt(p.x, p.z), z: p.z, heading: 0, speed: 0, vx: 0, vz: 0,
        state: 'walk', timer: 0, plan: 6 + r() * 40 * (1 - profile.phone * 0.5), partner: null, knockX: 0, knockZ: 0,
        clip: profile.gait, time: r() * 3, rate: 1, prev: profile.gait, prevTime: 0, prevRate: 1, fade: 0,
        lookX: 0, lookZ: 0, look: 0, acc: r() * 0.1, dist: d, seed: r(), startle: 0,
      };
      const t = lanePoint(lane, s + 0.5 * a.dir, lat);
      a.heading = Math.atan2(t.x - p.x, t.z - p.z);
      a.speed = a.profile.pace;
      return a;
    }
    return null;
  }

  // ------------------------------------------------------------ frame

  /**
   * Advances everyone. `fx, fz`: camera forward on the ground. `target`: how many people to keep
   * around the camera. `cars`: every car near the camera (players and traffic), `horns`: cars
   * sounding their horn this frame.
   */
  /** Removes everyone (a camera cut, a change of map or settings). */
  clear() {
    this.agents.length = 0;
    this.incidents.length = 0;
    this.filled = 0;
  }

  update(dt: number, camX: number, camZ: number, fx: number, fz: number, target: number, cars: Car[], horns: Horn[], radius = 140) {
    this.thinks = 0;
    dt = Math.min(dt, 0.1);
    // A camera cut (lobby to grid, a respawn, spectating someone else) starts the crowd afresh:
    // everyone is re-placed around the new view, which nobody saw arrive.
    if (this.camX !== null && Math.hypot(camX - this.camX, camZ - this.camZ!) > 40) this.clear();
    this.camX = camX; this.camZ = camZ;
    // Retire people far behind; top up a few per frame.
    for (let i = this.agents.length - 1; i >= 0; i--) {
      const a = this.agents[i];
      a.dist = Math.hypot(a.x - camX, a.z - camZ);
      const busy = a.state === 'fall' || a.state === 'down' || a.state === 'getUp';
      if ((a.dist > radius + 15 && !busy) || this.agents.length > target) {
        if (a.partner) { a.partner.partner = null; a.partner.timer = Math.min(a.partner.timer, 1); }
        this.agents.splice(i, 1);
      }
    }
    // The first fill may place people in view.
    const initial = this.agents.length < target * 0.5 && this.filled < target;
    for (let k = 0; k < (initial ? 40 : 6) && this.agents.length < target; k++) {
      const a = this.spawn(camX, camZ, fx, fz, initial ? 6 : 30, radius, initial);
      if (a) this.filled++;
      if (a) this.agents.push(a);
    }
    // Neighbour grid.
    this.grid.clear();
    for (const a of this.agents) {
      const k = cell(a.x, a.z);
      let l = this.grid.get(k);
      if (!l) this.grid.set(k, (l = []));
      l.push(a);
    }
    const incidents = this.incidents;
    this.incidents = [];
    for (const a of this.agents) {
      // Thinking rate by distance; animation clocks always advance.
      const every = a.dist < 45 ? 0 : a.dist < 90 ? 0.05 : 0.12;
      a.acc += dt;
      if (a.acc >= every) { this.think(a, a.acc, cars, horns, incidents); a.acc = 0; this.thinks++; }
      this.animate(a, dt);
    }
  }

  private setClip(a: Agent, clip: Clip, rate = 1, restart = false) {
    if (a.clip === clip && !restart) { a.rate = rate; return; }
    a.prev = a.clip; a.prevTime = a.time; a.prevRate = a.rate; a.fade = 1;
    a.clip = clip; a.rate = rate;
    a.time = this.ci(a)[clip].loop && !restart ? (a.prevTime / Math.max(0.01, this.ci(a)[a.prev].duration)) % 1 * this.ci(a)[clip].duration : 0;
  }

  private animate(a: Agent, dt: number) {
    const info = this.ci(a)[a.clip];
    a.time += dt * a.rate;
    if (info.loop) a.time %= info.duration; else a.time = Math.min(a.time, info.duration);
    if (a.fade > 0) {
      a.prevTime += dt * a.prevRate;
      const pi = this.ci(a)[a.prev];
      if (pi.loop) a.prevTime %= pi.duration; else a.prevTime = Math.min(a.prevTime, pi.duration);
      a.fade = Math.max(0, a.fade - dt / 0.3);
    }
    a.look = Math.max(0, a.look - dt * 0.4);
  }

  /** Locomotion clip and playback rate for a ground speed (keeps feet planted). */
  private gaitFor(a: Agent, speed: number): [Clip, number] {
    if (speed < 0.25) return ['idle', 1];
    const set = this.ci(a);
    const walk = set[a.profile.gait].speed || 1.2, jog = set.jog.speed || 3.5;
    // Callers keep speeds inside each gait's range (see hurrySpeed, fleeSpeed), so feet stay planted.
    const clip: Clip = speed <= walk * 1.6 ? a.profile.gait : speed < jog * 1.25 ? 'jog' : 'run';
    const nat = set[clip].speed || 1.2;
    return [clip, Math.max(0.6, Math.min(1.6, speed / nat))];
  }

  /** A brisk walk (late on a crossing): the top of the walk clip's range. */
  private hurrySpeed(a: Agent) { return (this.ci(a)[a.profile.gait].speed || 1.2) * 1.5; }

  /** Running away: the library's jog is a fast run, so it plays slowed. */
  private fleeSpeed(a: Agent) { return Math.max(3, Math.min(5, (this.ci(a).jog.speed || 4) * 0.68)); }

  private think(a: Agent, dt: number, cars: Car[], horns: Horn[], incidents: { x: number; z: number }[]) {
    a.timer -= dt;
    // Cars: danger, contact, and attention.
    if (a.state !== 'fall' && a.state !== 'down' && a.state !== 'getUp') {
      for (const c of cars) {
        const dx = a.x - c.x, dz = a.z - c.z;
        if (Math.abs(dx) > 25 || Math.abs(dz) > 25) continue;
        const d = Math.hypot(dx, dz);
        const sp = Math.hypot(c.vx, c.vz);
        // Contact with the car's body (a 2 x 4.6 m box around its centre).
        const fwdX = Math.sin(c.yaw), fwdZ = Math.cos(c.yaw);
        const along = dx * fwdX + dz * fwdZ, side = dx * fwdZ - dz * fwdX;
        if (Math.abs(along) < 2.6 && Math.abs(side) < 1.3 && sp > 1.5 && a.state !== 'stumble') { this.knock(a, c, sp); incidents.push({ x: a.x, z: a.z }); this.incidents.push({ x: a.x, z: a.z }); break; }
        if (d < 18 && sp > 12 && a.look < 0.6 && a.profile.curiosity > 0.3) { a.lookX = c.x; a.lookZ = c.z; a.look = 1; }
        // Time to closest approach.
        const rvx = c.vx, rvz = c.vz;
        const tca = Math.max(0, -(-dx * rvx + -dz * rvz) / Math.max(1, sp * sp)) ;
        const cx = -dx + rvx * tca, cz = -dz + rvz * tca;
        const miss = Math.hypot(cx, cz);
        if (sp > 3 && tca < 1.6 && miss < 2.2 && a.state !== 'flee' && a.state !== 'stumble') {
          // Run sideways, away from the car's path, unless it is about to hit regardless.
          const s = Math.sign(dx * rvz - dz * rvx) || 1;
          const l = Math.hypot(rvx, rvz) || 1;
          a.knockX = (rvz / l) * s; a.knockZ = (-rvx / l) * s;
          // Human reaction: a startle of 0.3–0.7 s (steadier people react faster), then a run
          // that has to build up speed. A fast car can still catch someone who saw it late.
          a.state = 'flee'; a.timer = 1.4 + this.rng() * 1.2; a.link = null;
          a.startle = 0.3 + (1 - a.profile.nerves) * 0.25 + this.rng() * 0.15; a.speed = 0;
          a.lookX = c.x; a.lookZ = c.z; a.look = 1;
          if (a.partner) { a.partner.partner = null; a.partner = null; }
        }
      }
      for (const h of horns) {
        const d = Math.hypot(a.x - h.x, a.z - h.z);
        if (d < 22) { a.lookX = h.x; a.lookZ = h.z; a.look = 1; if (d < 9 && a.state === 'cross') a.timer = -1; }
      }
      for (const inc of incidents) {
        const d = Math.hypot(a.x - inc.x, a.z - inc.z);
        if (d > 0.5 && d < 12 && (a.state === 'walk' || a.state === 'idle' || a.state === 'waitCross' || a.state === 'talk')) {
          a.state = 'react'; a.timer = 2 + this.rng() * 2.5; a.lookX = inc.x; a.lookZ = inc.z; a.look = 1;
          this.setClip(a, d < 6 ? 'flinch' : 'idle', 1, true);
          if (a.partner) { a.partner.partner = null; a.partner = null; }
        }
      }
    }

    switch (a.state) {
      case 'walk': case 'cross': this.walk(a, dt); break;
      case 'waitCross': {
        const link = a.link!;
        const sig = link.signal ? walkSignal(link.axis, this.clock) : this.gap(a, link, cars) ? 'walk' : 'stop';
        if (sig === 'walk' && a.timer < 0) { a.state = 'cross'; a.linkT = 0; }
        else if (sig === 'walk' && a.timer > 1.5) a.timer = 0.3 + this.rng() * 0.9 * (1.3 - a.profile.patience);
        this.face(a, link.to.x - a.from!.x, link.to.z - a.from!.z, dt);
        if (a.clip === 'press' && a.time >= this.ci(a).press.duration * 0.95) this.setClip(a, a.profile.phone > 0.5 ? 'phone' : a.profile.patience < 0.5 ? 'wait' : 'idle');
        break;
      }
      case 'idle': case 'talk':
        if (a.partner) this.face(a, a.partner.x - a.x, a.partner.z - a.z, dt);
        if (a.state === 'talk' && a.time >= this.ci(a)[a.clip].duration * 0.98 && this.rng() < 0.3) this.setClip(a, this.rng() < 0.6 ? 'talk' : this.rng() < 0.5 ? 'nod' : 'idle', 1, true);
        if (a.timer < 0) { if (a.partner) { a.partner.partner = null; a.partner.timer = Math.min(a.partner.timer, 0.5 + this.rng()); a.partner = null; } a.state = 'walk'; a.plan = 10 + this.rng() * 40; }
        break;
      case 'react':
        this.face(a, a.lookX - a.x, a.lookZ - a.z, dt);
        if (a.clip === 'flinch' && a.time >= this.ci(a).flinch.duration) this.setClip(a, this.rng() < 0.5 ? 'shake' : 'idle');
        if (a.timer < 0) a.state = 'walk';
        break;
      case 'flee': {
        if (a.startle > 0) {
          a.startle -= dt;
          this.face(a, a.lookX - a.x, a.lookZ - a.z, dt * 2);
          if (a.clip !== 'flinch') this.setClip(a, 'flinch', 1, true);
          break;
        }
        a.speed = Math.min(this.fleeSpeed(a), a.speed + 7 * dt);
        this.move(a, a.x + a.knockX * a.speed * dt, a.z + a.knockZ * a.speed * dt);
        this.face(a, a.knockX, a.knockZ, dt * 3);
        const [c, r] = this.gaitFor(a, a.speed);
        this.setClip(a, c, r);
        if (a.timer < 0) { a.state = 'react'; a.timer = 1.5 + this.rng() * 2; this.setClip(a, 'shake'); this.relane(a); }
        break;
      }
      case 'stumble': case 'fall': {
        const k = Math.exp(-dt * (a.state === 'fall' ? 2.2 : 3.5));
        this.move(a, a.x + a.knockX * dt, a.z + a.knockZ * dt);
        a.knockX *= k; a.knockZ *= k;
        if (a.time >= this.ci(a)[a.clip].duration - 0.02) {
          if (a.state === 'stumble') { a.state = 'react'; a.timer = 1 + this.rng() * 1.5; this.setClip(a, 'idle'); this.relane(a); }
          else { a.state = 'down'; a.timer = 1.5 + this.rng() * 2; }
        }
        break;
      }
      case 'down': if (a.timer < 0) { a.state = 'getUp'; this.setClip(a, 'getUp', 1, true); } break;
      case 'getUp':
        if (a.time >= this.ci(a).getUp.duration - 0.02) { a.state = 'react'; a.timer = 1.5 + this.rng() * 2; this.setClip(a, 'shake'); this.relane(a); }
        break;
    }
    a.y = this.world.heightAt(a.x, a.z);
  }

  /** Walking along a lane or a link (corner, crossing), with schedule, avoidance and gait. */
  private walk(a: Agent, dt: number) {
    let want = a.profile.pace;
    if (a.link) {
      // On a corner or crossing: straight line between the two lane ends.
      const L = a.link, B = L.to;
      if (a.state === 'cross' && L.signal) { const sig = walkSignal(L.axis, this.clock); if (sig !== 'walk' || a.timer < 0) want = Math.max(want, this.hurrySpeed(a)); }
      a.linkT += (want * dt) / Math.max(1, L.len);
      if (a.linkT >= 1) { this.enter(a, B); return; }
      const x = a.fromX + (B.x - a.fromX) * a.linkT, z = a.fromZ + (B.z - a.fromZ) * a.linkT;
      this.moveTo(a, x, z, want, dt);
      return;
    }
    // Schedule: stop for a while (phone, talk, wait, look around), stepping to the building side.
    a.plan -= dt;
    if (a.plan < 0 && a.s > a.lane.s0 + 4 && a.s < a.lane.s1 - 4) { this.activity(a); return; }
    // Avoidance: keep right of oncoming people, follow or pass slower ones, step round obstacles.
    let goal = a.latGoal;
    for (const b of this.near(a, 2.6)) {
      if (b === a || b.link) continue;
      const dx = b.x - a.x, dz = b.z - a.z;
      const fwd = dx * Math.sin(a.heading) + dz * Math.cos(a.heading);
      if (fwd < 0 || fwd > 2.6) continue;
      const dl = b.lat - a.lat;
      if (Math.abs(dl) > 0.75) continue;
      const oncoming = b.lane === a.lane && b.dir !== a.dir && b.state === 'walk';
      if (oncoming) goal = a.lat + (a.dir * a.lane.side > 0 ? -0.8 : 0.8);
      else if (b.state !== 'walk' || b.speed < a.speed - 0.15) {
        if (fwd < 1.2) want = Math.min(want, b.state === 'walk' ? b.speed : 0.3);
        goal = a.lat + (dl > 0 ? -0.8 : 0.8);
      }
    }
    for (const o of a.lane.obstacles) {
      const ds = (o.s - a.s) * a.dir;
      if (ds < -0.5 || ds > 3) continue;
      if (Math.abs(o.lat - a.lat) < o.r + 0.35) goal = o.lat + (o.lat > LAT_MID ? -(o.r + 0.45) : o.r + 0.45);
    }
    // Sidestep at most about half the walking speed (a slow shuffle when standing).
    const side = 0.2 + 0.45 * Math.min(1.4, Math.max(0, a.speed));
    a.lat += Math.max(-side, Math.min(side, (Math.max(LAT_MIN, Math.min(LAT_MAX, goal)) - a.lat) * 2.5)) * dt;
    // Turning round (end of a lane, a change of plan): step off only once facing the way to go,
    // so nobody walks backwards while the body turns.
    const here = lanePoint(a.lane, a.s, a.lat), ahead = lanePoint(a.lane, a.s + a.dir * 0.8, a.lat);
    const tx = ahead.x - here.x, tz = ahead.z - here.z;
    const off = Math.atan2(tx, tz) - a.heading;
    const facing = Math.cos(Math.atan2(Math.sin(off), Math.cos(off)));
    if (facing < 0.5) { this.face(a, tx, tz, dt); a.speed = Math.min(a.speed, 0.3); }
    a.s += a.dir * Math.max(0, a.speed) * dt * Math.max(0, Math.min(1, (facing - 0.2) / 0.6));
    const end = a.dir > 0 ? a.lane.s1 : a.lane.s0;
    if ((end - a.s) * a.dir <= 0) { this.atEnd(a); return; }
    const p = lanePoint(a.lane, a.s, a.lat);
    this.moveTo(a, p.x, p.z, want, dt);
  }

  private moveTo(a: Agent, x: number, z: number, want: number, dt: number) {
    const dx = x - a.x, dz = z - a.z;
    const d = Math.hypot(dx, dz);
    a.speed += Math.max(-3 * dt, Math.min(1.8 * dt, want - a.speed));
    // Face the way they are going; a sidestep or a shuffle does not turn the body.
    if (d > 0.3 * Math.max(dt, 1e-3) && a.speed > 0.35) this.face(a, dx, dz, dt);
    a.vx = dx / Math.max(dt, 1e-3); a.vz = dz / Math.max(dt, 1e-3);
    a.x = x; a.z = z;
    const [c, r] = this.gaitFor(a, Math.min(a.speed, d / Math.max(dt, 1e-3) + 0.05));
    this.setClip(a, c, r);
  }

  /** Turns towards a direction at a human rate (no snapping, never walking backwards). */
  private face(a: Agent, dx: number, dz: number, dt: number) {
    if (Math.abs(dx) + Math.abs(dz) < 1e-5) return;
    const want = Math.atan2(dx, dz);
    let d = want - a.heading;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    const max = 4 * dt;
    a.heading += Math.max(-max, Math.min(max, d));
  }

  /** Free movement (fleeing, knocked), stopped by buildings and street furniture. */
  private move(a: Agent, x: number, z: number) {
    this.world.colliders.query(x, z, 1, this.found);
    for (const c of this.found) {
      if (c.type === 1) { if (Math.hypot(x - c.x, z - c.z) < c.r + 0.3) return; }
      else {
        const lx = (x - c.x) * c.c + (z - c.z) * c.s, lz = -(x - c.x) * c.s + (z - c.z) * c.c;
        if (Math.abs(lx) < c.hx + 0.3 && Math.abs(lz) < c.hz + 0.3) return;
      }
    }
    a.x = x; a.z = z;
  }

  private knock(a: Agent, c: Car, sp: number) {
    const hard = sp > 7;
    const l = Math.max(0.1, sp);
    // Pushed along the car's motion and away from its centre line; facing the car, so the
    // stumble and fall go backwards, away from it.
    const away = Math.sign((a.x - c.x) * Math.cos(c.yaw) - (a.z - c.z) * Math.sin(c.yaw)) || 1;
    a.knockX = (c.vx / l) * Math.min(sp * 0.45, 5.5) + Math.cos(c.yaw) * away * 1.2;
    a.knockZ = (c.vz / l) * Math.min(sp * 0.45, 5.5) - Math.sin(c.yaw) * away * 1.2;
    a.heading = Math.atan2(-a.knockX, -a.knockZ);
    a.state = hard ? 'fall' : 'stumble';
    a.link = null;
    if (a.partner) { a.partner.partner = null; a.partner = null; }
    this.setClip(a, hard ? 'fall' : 'stumble', 1, true);
    a.fade = 0.4;
  }

  /** After being displaced, rejoin the nearest lane. */
  private relane(a: Agent) {
    let best: { lane: Lane; s: number; lat: number } | null = null, bd = Infinity;
    for (const b of this.near(a, 10)) {
      if (b.link) continue;
      const pr = project(b.lane, a.x, a.z);
      if (pr && pr.lat > -1 && pr.lat < 6) { const d = Math.abs(pr.lat - LAT_MID); if (d < bd) { bd = d; best = { lane: b.lane, ...pr }; } }
    }
    if (!best) { const pr = project(a.lane, a.x, a.z); if (pr) best = { lane: a.lane, ...pr }; }
    if (best) { a.lane = best.lane; a.s = Math.max(best.lane.s0, Math.min(best.lane.s1, best.s)); a.lat = Math.max(LAT_MIN, Math.min(LAT_MAX, best.lat)); a.latGoal = a.lat < LAT_MID ? LAT_MIN + 0.5 : LAT_MAX - 0.5; }
    a.link = null;
    a.dir = Math.sin(a.heading) * lanePoint(a.lane, a.s, 0).tx + Math.cos(a.heading) * lanePoint(a.lane, a.s, 0).tz >= 0 ? 1 : -1;
  }

  private atEnd(a: Agent) {
    const node = a.lane.nodes[a.dir > 0 ? 1 : 0];
    const links = node.links;
    if (!links.length) { a.dir = -a.dir as 1 | -1; a.plan = Math.min(a.plan, 2); return; }
    // Prefer going on (crossing or round the corner) over doubling back.
    const pick = links[Math.floor(this.rng() * links.length)];
    a.link = pick; a.from = node; a.linkT = 0; a.fromX = a.x; a.fromZ = a.z;
    if (pick.kind === 'cross') {
      a.state = 'waitCross';
      a.timer = 0.4 + this.rng() * 1.2 * (1.3 - a.profile.patience);
      // Press the crossing button if the light is against them (sometimes).
      const sig = pick.signal ? walkSignal(pick.axis, this.clock) : 'walk';
      this.setClip(a, sig !== 'walk' && pick.signal && this.rng() < 0.35 ? 'press' : a.profile.phone > 0.6 ? 'phone' : 'idle', 1, true);
      a.speed = 0;
    } else a.state = 'walk';
  }

  private enter(a: Agent, n: Node) {
    a.link = null; a.from = null;
    a.lane = n.lane; a.dir = n.end === 0 ? 1 : -1;
    a.s = n.end === 0 ? n.lane.s0 + 0.2 : n.lane.s1 - 0.2;
    // Carry on from where they stand (no snap to their old distance from the kerb).
    const pr = project(n.lane, a.x, a.z);
    if (pr) { a.s = Math.max(n.lane.s0, Math.min(n.lane.s1, pr.s)); a.lat = a.latGoal = Math.max(LAT_MIN, Math.min(LAT_MAX, pr.lat)); }
    a.state = 'walk';
    a.timer = 0;
  }

  /** Whether an unsignalled crossing is clear: no car within 35 m heading for it. */
  private gap(a: Agent, link: Link, cars: Car[]) {
    const mx = (a.x + link.to.x) / 2, mz = (a.z + link.to.z) / 2;
    for (const c of cars) {
      const dx = mx - c.x, dz = mz - c.z, d = Math.hypot(dx, dz);
      if (d < 8) return false;
      if (d < 40 && (dx * c.vx + dz * c.vz) / (d || 1) > 2) return false;
    }
    return true;
  }

  private activity(a: Agent) {
    const r = this.rng();
    a.plan = 12 + this.rng() * 45;
    a.latGoal = LAT_MAX - 0.4;
    // Talk with someone close by who is also walking.
    if (r < a.profile.social * 0.5) {
      for (const b of this.near(a, 5)) {
        if (b === a || b.state !== 'walk' || b.link || b.partner || b.lane !== a.lane) continue;
        const t = 6 + this.rng() * 14;
        for (const [p, q] of [[a, b], [b, a]] as const) { p.state = 'talk'; p.partner = q; p.timer = t; p.speed = 0; this.setClip(p, 'talk'); }
        return;
      }
    }
    a.state = 'idle'; a.speed = 0;
    a.timer = 4 + this.rng() * 10;
    const pick = this.rng();
    this.setClip(a, pick < a.profile.phone ? 'phone' : pick < 0.55 ? 'idle' : pick < 0.8 ? 'wait' : 'shake');
    if (a.clip === 'idle' && a.profile.curiosity > 0.5) { a.lookX = a.x + Math.sin(a.heading + 1.2) * 10; a.lookZ = a.z + Math.cos(a.heading + 1.2) * 10; a.look = 1; }
  }

  private near(a: Agent, r: number): Agent[] {
    const out: Agent[] = [];
    const c0 = Math.floor((a.x - r) / CELL), c1 = Math.floor((a.x + r) / CELL);
    const r0 = Math.floor((a.z - r) / CELL), r1 = Math.floor((a.z + r) / CELL);
    for (let cx = c0; cx <= c1; cx++) for (let cz = r0; cz <= r1; cz++) {
      const l = this.grid.get(cx * 73856093 ^ cz * 19349663);
      if (l) for (const b of l) if (Math.abs(b.x - a.x) < r && Math.abs(b.z - a.z) < r) out.push(b);
    }
    return out;
  }
}

const CELL = 4;
const cell = (x: number, z: number) => Math.floor(x / CELL) * 73856093 ^ Math.floor(z / CELL) * 19349663;
