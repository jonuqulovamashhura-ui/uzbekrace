// One race: grid, countdown, checkpoint progress, finishing, DNF and results. Owned by a Room.
// All timing is in server ticks; nothing here trusts the client.

import { NET, RACE } from '../../shared/configuration/game';
import { getRoute, type Route } from '../../shared/maps/routes';
import { advance, newProgress, raceDistance, rank, type Progress } from '../../shared/race/progress';
import type { RaceInfo, RaceSettings, ResultRow, Standing } from '../../shared/protocol/messages';
import type { GameEvent } from '../../shared/protocol/messages';

const msToTicks = (ms: number) => Math.round((ms / 1000) * NET.SIM_HZ);
const ticksToMs = (t: number) => Math.round((t * 1000) / NET.SIM_HZ);

export interface Racer {
  slot: number;
  name: string;
  vehicleId: string;
  joinOrder: number;
  progress: Progress;
  lastResetTick: number;
  reason?: string;
}

export class Race {
  readonly route: Route | null;
  readonly racers = new Map<number, Racer>();
  readonly info: RaceInfo;
  firstFinishTick: number | null = null;
  completedTick: number | null = null;

  constructor(raceId: number, readonly settings: RaceSettings, participants: { slot: number; name: string; vehicleId: string; joinOrder: number }[], tick: number, intro = true) {
    this.route = settings.mode === 'freeroam' ? null : getRoute(settings.routeId);
    const freeroam = settings.mode === 'freeroam';
    const startTick = tick + (freeroam ? msToTicks(500) : msToTicks((intro ? RACE.INTRO_MS : 0) + RACE.COUNTDOWN_MS));
    for (const p of participants) this.racers.set(p.slot, { ...p, progress: newProgress(startTick), lastResetTick: -1e9 });
    this.info = {
      raceId, settings, gridTick: tick, startTick, endTick: null, dnfDeadlineTick: null,
      participants: participants.map((p) => p.slot),
    };
  }

  get laps() { return this.route?.loop ? this.settings.laps : 1; }
  get bestLapRanking() { return this.settings.mode === 'timetrial' && !!this.route?.loop; }
  isFrozen(tick: number) { return tick < this.info.startTick; }
  isGhostRace() { return this.settings.mode === 'timetrial' || !this.settings.collisions; }

  /** Feed a car's movement for this tick. Returns events to broadcast. */
  onMove(slot: number, ax: number, az: number, bx: number, bz: number, tick: number): GameEvent[] {
    const r = this.racers.get(slot);
    if (!r || !this.route || tick < this.info.startTick) return [];
    const evs = advance(r.progress, this.route, this.laps, ax, az, bx, bz, tick);
    const out: GameEvent[] = [];
    for (const e of evs) {
      if (e.kind === 'gate') out.push({ kind: 'checkpoint', slot, gate: e.gate, lap: r.progress.lap, split: ticksToMs(tick - this.info.startTick) });
      else if (e.kind === 'lap') out.push({ kind: 'lap', slot, lap: r.progress.lap, time: ticksToMs(e.lapTicks), best: r.progress.bestLap === e.lapTicks });
      else if (e.kind === 'finish') {
        if (this.firstFinishTick === null) {
          this.firstFinishTick = tick;
          this.info.dnfDeadlineTick = tick + msToTicks(RACE.DNF_AFTER_FIRST_FINISH_MS);
        }
        const position = this.standings(new Map(), tick).find((s) => s.slot === slot)?.position ?? 0;
        out.push({ kind: 'finish', slot, position, time: ticksToMs(tick - this.info.startTick) });
      }
    }
    return out;
  }

  markDnf(slot: number, reason: string): GameEvent | null {
    const r = this.racers.get(slot);
    if (!r || r.progress.finished || r.progress.dnf) return null;
    r.progress.dnf = true;
    r.reason = reason;
    return { kind: 'dnf', slot, reason };
  }

  /** Called every tick; returns DNF events and whether the race is over. */
  update(tick: number): { events: GameEvent[]; over: boolean } {
    const events: GameEvent[] = [];
    if (!this.route) return { events, over: false }; // free roam ends when the host says so
    if (this.info.dnfDeadlineTick !== null && tick >= this.info.dnfDeadlineTick) {
      for (const r of this.racers.values()) { const e = this.markDnf(r.slot, 'time limit'); if (e) events.push(e); }
    }
    if (tick - this.info.startTick > msToTicks(RACE.MAX_RACE_MS)) {
      for (const r of this.racers.values()) { const e = this.markDnf(r.slot, 'race time limit'); if (e) events.push(e); }
    }
    const over = [...this.racers.values()].every((r) => r.progress.finished || r.progress.dnf);
    if (over && this.completedTick === null) { this.completedTick = tick; this.info.endTick = tick; }
    return { events, over };
  }

  standings(positions: Map<number, { x: number; z: number }>, _tick?: number): Standing[] {
    if (!this.route) return [];
    const route = this.route;
    const entries = [...this.racers.values()].map((r) => {
      const pos = positions.get(r.slot);
      return { slot: r.slot, p: r.progress, joinOrder: r.joinOrder, distance: pos ? raceDistance(r.progress, route, pos.x, pos.z) : -1e9 };
    });
    const ranked = rank(entries, this.bestLapRanking);
    const total = route.length * this.laps;
    const leader = ranked[0];
    return ranked.map((e, i) => ({
      slot: e.slot,
      position: i + 1,
      lap: Math.min(this.laps, e.p.lap + (e.p.finished ? 0 : 1)),
      gate: e.p.nextGate,
      progress: e.p.finished ? 1 : Math.max(0, Math.min(1, e.distance / total)),
      finished: e.p.finished,
      dnf: e.p.dnf,
      time: e.p.finishTick !== null ? ticksToMs(e.p.finishTick - this.info.startTick) : null,
      bestLap: e.p.bestLap !== null ? ticksToMs(e.p.bestLap) : null,
      lastLap: e.p.lastLap !== null ? ticksToMs(e.p.lastLap) : null,
      gapMs: i === 0 || !leader || e.p.finished || e.p.dnf ? null : Math.round(((leader.distance - e.distance) / 40) * 1000),
    }));
  }

  results(positions: Map<number, { x: number; z: number }>, tick: number): ResultRow[] {
    return this.standings(positions, tick).map((s) => {
      const r = this.racers.get(s.slot)!;
      return {
        slot: s.slot, name: r.name, vehicleId: r.vehicleId, position: s.position, time: s.time, bestLap: s.bestLap,
        dnf: s.dnf, reason: r.reason,
      };
    });
  }

  /** Where to put a car that asked for a reset: its last passed gate, facing the next one. */
  resetPoint(slot: number) {
    const r = this.racers.get(slot);
    if (!r || !this.route) return null;
    const g = this.route.gates;
    const idx = this.route.loop ? (r.progress.nextGate - 1 + g.length) % g.length : r.progress.nextGate - 1;
    if (idx < 0 || (this.route.loop && !r.progress.lapStarted)) {
      const slotIdx = this.info.participants.indexOf(slot);
      const gs = this.route.grid[Math.max(0, slotIdx) % this.route.grid.length];
      return { x: gs.x, z: gs.z, yaw: gs.yaw };
    }
    const gate = g[idx];
    return { x: gate.x, z: gate.z, yaw: Math.atan2(-gate.dx, -gate.dz) };
  }
}
