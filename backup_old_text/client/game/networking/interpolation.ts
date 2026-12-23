// Snapshot buffer for remote cars: renders slightly in the past (INTERP_DELAY_MS) and
// interpolates between the two snapshots around that time; extrapolates briefly on packet loss.

import type { CarSnap } from '../../../shared/protocol/binary';
import { NET } from '../../../shared/configuration/game';
import { qslerp, type Q4 } from '../../../shared/math/vec';

interface Entry { tick: number; snap: CarSnap }

export interface Sampled {
  p: [number, number, number];
  q: Q4;
  v: [number, number, number];
  steer: number; rpm: number; gear: number; throttle: number; flags: number; nitro: number; damage: number; boost: number;
  stale: boolean;
}

export class SnapshotBuffer {
  private entries: Entry[] = [];
  lastTick = 0;
  push(tick: number, snap: CarSnap) {
    if (this.entries.length && tick <= this.entries[this.entries.length - 1].tick) return;
    this.entries.push({ tick, snap });
    this.lastTick = tick;
    if (this.entries.length > 40) this.entries.shift();
  }
  clear() { this.entries = []; }

  /** Sample at a (fractional) server tick. */
  sample(renderTick: number, out: Sampled): boolean {
    const e = this.entries;
    if (!e.length) return false;
    let a = e[0], b = e[0];
    if (renderTick <= e[0].tick) { a = b = e[0]; }
    else {
      let found = false;
      for (let i = e.length - 1; i > 0; i--) {
        if (e[i - 1].tick <= renderTick && renderTick <= e[i].tick) { a = e[i - 1]; b = e[i]; found = true; break; }
      }
      if (!found) { a = b = e[e.length - 1]; }
    }
    const sa = a.snap, sb = b.snap;
    if (a === b) {
      // Extrapolate from the newest snapshot, up to 250 ms.
      const dt = Math.max(0, Math.min(0.25, (renderTick - a.tick) / NET.SIM_HZ));
      out.p = [sa.p[0] + sa.v[0] * dt, sa.p[1] + sa.v[1] * dt, sa.p[2] + sa.v[2] * dt];
      out.q = [...sa.q];
      out.v = [...sa.v];
      out.stale = renderTick - a.tick > NET.SIM_HZ * 1.5;
    } else {
      const t = (renderTick - a.tick) / (b.tick - a.tick);
      // Hermite on position using velocities gives smooth curves through turns.
      const h = (b.tick - a.tick) / NET.SIM_HZ;
      const t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      out.p = [0, 1, 2].map((k) => h00 * sa.p[k] + h10 * h * sa.v[k] + h01 * sb.p[k] + h11 * h * sb.v[k]) as [number, number, number];
      out.q = qslerp(sa.q, sb.q, t);
      out.v = [0, 1, 2].map((k) => sa.v[k] + (sb.v[k] - sa.v[k]) * t) as [number, number, number];
      out.stale = false;
    }
    const n = t01(a, b, renderTick) > 0.5 ? sb : sa;
    out.steer = sa.steer + (sb.steer - sa.steer) * t01(a, b, renderTick);
    out.rpm = sa.rpm + (sb.rpm - sa.rpm) * t01(a, b, renderTick);
    out.gear = n.gear; out.throttle = n.throttle; out.flags = n.flags; out.nitro = n.nitro; out.damage = n.damage; out.boost = n.boost;
    return true;
  }
}

function t01(a: Entry, b: Entry, rt: number) {
  return a === b ? 0 : Math.max(0, Math.min(1, (rt - a.tick) / (b.tick - a.tick)));
}

export function emptySample(): Sampled {
  return { p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], steer: 0, rpm: 0, gear: 1, throttle: 0, flags: 0, nitro: 0, damage: 0, boost: 0, stale: false };
}
