// One private multiplayer room, held entirely in server memory. The room is authoritative for
// players, host rights, garage budgets, race settings, the simulation and race results.
// Transport-agnostic: it talks to sockets through the `send` callback, so tests drive it directly.

import { ECONOMY, LIMITS, NET, RACE, RACE_MODES, TIMES_OF_DAY, WEAR_MODES, WEATHERS, type GridOrder, type WearMode } from '../../shared/configuration/game';
import { ROUTE_DEFS, getRoute, type PitBox } from '../../shared/maps/routes';
import { applyGarageAction, configCost, defaultConfig, defaultPlate, GarageError, type GarageConfig } from '../../shared/upgrade-catalog/garage';
import type { Action, GameEvent, PlayerStatus, PlayerView, RaceSettings, ResultRow, RoomPhase, RoomView, ServerMessage, TrafficLevel } from '../../shared/protocol/messages';
import { TRAFFIC_LEVELS } from '../../shared/race/traffic';
import { limpSpeed, pitEntry, wearDistance } from '../../shared/race/wear';
import { DEFAULT_VEHICLE_ID } from '../../shared/vehicle-catalog/vehicles';
import { WorldSim, type SimCar } from '../simulation/world-sim';
import { Race } from '../races/race';
import { cleanName, secureId, ValidationError, isPlainObject, sameSecret } from '../security/security';
import type { InputFrame } from '../../shared/protocol/binary';

export class RoomError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export interface Player {
  id: string;
  slot: number;
  token: string;
  name: string;
  joinOrder: number;
  connected: boolean;
  disconnectedAt: number;
  ready: boolean;
  status: PlayerStatus;
  config: GarageConfig;
  plateDefault: string;
  inWorld: boolean;
  ping: number;
  lastResetAt: number;
}

export interface Clock { now(): number }
const realClock: Clock = { now: () => Date.now() };

export type Send = (playerId: string, msg: ServerMessage | ArrayBuffer) => void;

export const DEFAULT_SETTINGS: RaceSettings = { mode: 'circuit', routeId: 'downtown', laps: 3, timeOfDay: 'day', weather: 'clear', gridOrder: 'random', collisions: true, traffic: 'light', wear: 'on' };

export class Room {
  readonly invite = secureId(16);
  readonly players = new Map<string, Player>();
  readonly sim = new WorldSim();
  hostId = '';
  phase: RoomPhase = 'lobby';
  settings: RaceSettings = { ...DEFAULT_SETTINGS };
  race: Race | null = null;
  results: ResultRow[] | null = null;
  version = 0;
  tick = 0;
  destroyed = false;
  emptySince: number;
  publicBase = '';
  private joinCounter = 0;
  private raceCounter = 0;
  private snapCount = 0;
  private phaseTick = 0;
  private dirty = true;
  private lastRoomSend = 0;

  constructor(private send: Send, private clock: Clock = realClock, private rng: () => number = Math.random) {
    this.emptySince = clock.now();
    this.sim.onCollision = (a, b, speed, at) => {
      if (speed > 9) this.broadcastEvent({ kind: 'collision', a, b, speed, x: at[0], y: at[1], z: at[2] });
    };
    this.applyTraffic();
  }

  /** Traffic follows the host's setting; headlights from dusk. */
  private applyTraffic() {
    this.sim.traffic.setLevel(this.settings.traffic);
    this.sim.traffic.lights = this.settings.timeOfDay === 'night' || this.settings.timeOfDay === 'sunset' || this.settings.weather === 'rain' || this.settings.weather === 'fog';
  }

  get locked() { return this.phase !== 'lobby'; }
  get connectedCount() { let n = 0; for (const p of this.players.values()) if (p.connected) n++; return n; }

  // ------------------------------------------------------------- membership

  private freeSlot() {
    const used = new Set([...this.players.values()].map((p) => p.slot));
    for (let i = 0; i < LIMITS.MAX_PLAYERS; i++) if (!used.has(i)) return i;
    return -1;
  }

  /** Adds a player. Throws RoomError when full, locked or the name is taken. */
  join(rawName: string): Player {
    if (this.destroyed) throw new RoomError('gone', 'This room has closed.');
    if (this.locked) throw new RoomError('locked', 'A race is under way. Ask the host to return to the lobby, then join.');
    if (this.players.size >= LIMITS.MAX_PLAYERS) throw new RoomError('full', `This room is full (${LIMITS.MAX_PLAYERS} players).`);
    let name: string;
    try { name = cleanName(rawName); } catch (e) { throw new RoomError((e as ValidationError).code, (e as Error).message); }
    const lower = name.toLowerCase();
    if ([...this.players.values()].some((p) => p.name.toLowerCase() === lower)) throw new RoomError('name-taken', 'Someone in this room already uses that name.');
    const slot = this.freeSlot();
    if (slot < 0) throw new RoomError('full', 'This room is full.');
    const id = secureId(9);
    const plate = defaultPlate(id);
    const p: Player = {
      id, slot, token: secureId(24), name, joinOrder: this.joinCounter++, connected: false, disconnectedAt: this.clock.now(),
      ready: false, status: 'selecting', config: defaultConfig(DEFAULT_VEHICLE_ID, plate), plateDefault: plate, inWorld: false, ping: 0, lastResetAt: 0,
    };
    this.players.set(id, p);
    if (!this.hostId) this.hostId = id;
    this.touch();
    return p;
  }

  /** Finds a player by session token (constant-time compare). */
  byToken(token: string): Player | null {
    for (const p of this.players.values()) if (sameSecret(p.token, token)) return p;
    return null;
  }

  connect(id: string) {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = true;
    this.sim.resetSequence(p.slot);
    const car = this.sim.cars.get(p.slot);
    if (car && this.race && this.phase !== 'lobby') car.ghost = this.race.isGhostRace() || this.isRacerDone(p.slot);
    this.touch();
  }

  disconnect(id: string) {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = false;
    p.disconnectedAt = this.clock.now();
    // A disconnected car brakes (repeat-then-neutral input) and cannot be hit.
    const car = this.sim.cars.get(p.slot);
    if (car) car.ghost = true;
    if (this.phase === 'lobby' && p.inWorld) { this.sim.remove(p.slot); p.inWorld = false; }
    if (this.connectedCount === 0) this.emptySince = this.clock.now();
    this.touch();
  }

  /** Player chose to leave for good. */
  leave(id: string) {
    const p = this.players.get(id);
    if (!p) return;
    if (this.race && this.phase !== 'lobby') {
      const e = this.race.markDnf(p.slot, 'left');
      if (e) this.broadcastEvent(e);
    }
    this.removePlayer(id);
  }

  private removePlayer(id: string) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    if (this.phase === 'lobby') this.sim.remove(p.slot);
    else { const car = this.sim.cars.get(p.slot); if (car) car.ghost = true; }
    if (this.hostId === id) this.passHost();
    if (this.players.size === 0) this.emptySince = this.clock.now();
    this.touch();
  }

  private passHost() {
    const next = [...this.players.values()].filter((p) => p.connected).sort((a, b) => a.joinOrder - b.joinOrder)[0]
      ?? [...this.players.values()].sort((a, b) => a.joinOrder - b.joinOrder)[0];
    this.hostId = next?.id ?? '';
  }

  // ------------------------------------------------------------- actions

  private requireHost(id: string) {
    if (id !== this.hostId) throw new RoomError('not-host', 'Only the host can do that.');
  }
  private requireLobby() {
    if (this.phase !== 'lobby') throw new RoomError('locked', 'Cars and settings are locked once the race starts.');
  }

  /** Handles one validated-shape action from a player. Throws RoomError on refusal. */
  act(id: string, action: Action) {
    const p = this.players.get(id);
    if (!p) throw new RoomError('not-in-room', 'You are not in this room.');
    if (!isPlainObject(action) || typeof action.kind !== 'string') throw new RoomError('bad-action', 'Bad request.');
    switch (action.kind) {
      case 'garage': {
        this.requireLobby();
        if (!isPlainObject(action.garage)) throw new RoomError('bad-action', 'Bad garage request.');
        try {
          p.config = applyGarageAction(p.config, action.garage, p.plateDefault);
        } catch (e) {
          if (e instanceof GarageError) throw new RoomError(e.code, e.message);
          throw e;
        }
        p.ready = false;
        if (p.inWorld) this.sim.respec(p.slot, p.config.vehicleId, p.config.upgrades);
        break;
      }
      case 'ready':
        this.requireLobby();
        if (typeof action.ready !== 'boolean') throw new RoomError('bad-action', 'Bad request.');
        p.ready = action.ready;
        break;
      case 'status':
        if (action.status !== 'selecting' && action.status !== 'customizing') throw new RoomError('bad-action', 'Bad status.');
        p.status = action.status;
        break;
      case 'rename': {
        this.requireLobby();
        let name: string;
        try { name = cleanName(action.name); } catch (e) { throw new RoomError((e as ValidationError).code, (e as Error).message); }
        if ([...this.players.values()].some((o) => o !== p && o.name.toLowerCase() === name.toLowerCase())) throw new RoomError('name-taken', 'Someone in this room already uses that name.');
        p.name = name;
        break;
      }
      case 'settings':
        this.requireHost(id);
        this.requireLobby();
        this.settings = this.cleanSettings(action.settings);
        this.applyTraffic();
        break;
      case 'kick': {
        this.requireHost(id);
        this.requireLobby();
        if (typeof action.playerId !== 'string' || action.playerId === id) throw new RoomError('bad-kick', 'You cannot remove yourself.');
        const target = this.players.get(action.playerId);
        if (!target) throw new RoomError('not-found', 'That player has already left.');
        this.send(target.id, { type: 'event', event: { kind: 'kicked', playerId: target.id } });
        this.removePlayer(target.id);
        this.onKick?.(target.id);
        break;
      }
      case 'start':
        this.requireHost(id);
        this.requireLobby();
        this.startRace();
        break;
      case 'restart':
        this.requireHost(id);
        if (this.phase === 'lobby') throw new RoomError('no-race', 'No race to restart.');
        this.startRace();
        break;
      case 'lobby':
        this.requireHost(id);
        this.toLobby();
        break;
      case 'testdrive': {
        this.requireLobby();
        if (typeof action.on !== 'boolean') throw new RoomError('bad-action', 'Bad request.');
        if (action.on && !p.inWorld) {
          const sp = this.freeSpawn();
          const car = this.sim.spawn(p.slot, p.config.vehicleId, p.config.upgrades, sp.x, sp.z, sp.yaw);
          car.ghost = false;
          p.inWorld = true;
        } else if (!action.on && p.inWorld) {
          this.sim.remove(p.slot);
          p.inWorld = false;
        }
        break;
      }
      case 'reset':
        this.resetCar(p);
        break;
      default:
        throw new RoomError('bad-action', 'Unknown request.');
    }
    this.touch();
  }

  onKick?: (playerId: string) => void;

  cleanSettings(raw: unknown): RaceSettings {
    if (!isPlainObject(raw)) throw new RoomError('bad-settings', 'Bad settings.');
    const s = { ...this.settings };
    if (raw.mode !== undefined) {
      if (!RACE_MODES.some((m) => m.id === raw.mode)) throw new RoomError('bad-settings', 'Unknown race mode.');
      s.mode = raw.mode as RaceSettings['mode'];
    }
    if (raw.routeId !== undefined) {
      if (typeof raw.routeId !== 'string' || !ROUTE_DEFS.some((r) => r.id === raw.routeId)) throw new RoomError('bad-settings', 'Unknown map.');
      s.routeId = raw.routeId;
    }
    if (s.mode !== 'freeroam') {
      const def = ROUTE_DEFS.find((r) => r.id === s.routeId)!;
      if (!def.modes.includes(s.mode)) {
        const fallback = ROUTE_DEFS.find((r) => r.modes.includes(s.mode))!;
        if (raw.routeId !== undefined) throw new RoomError('bad-settings', `${def.name} does not support that mode.`);
        s.routeId = fallback.id;
      }
    }
    if (raw.laps !== undefined) {
      if (typeof raw.laps !== 'number' || !Number.isInteger(raw.laps) || raw.laps < RACE.MIN_LAPS || raw.laps > RACE.MAX_LAPS) throw new RoomError('bad-settings', `Laps must be ${RACE.MIN_LAPS}–${RACE.MAX_LAPS}.`);
      s.laps = raw.laps;
    }
    if (raw.timeOfDay !== undefined) {
      if (!TIMES_OF_DAY.some((t) => t.id === raw.timeOfDay)) throw new RoomError('bad-settings', 'Unknown time of day.');
      s.timeOfDay = raw.timeOfDay as RaceSettings['timeOfDay'];
    }
    if (raw.weather !== undefined) {
      if (!WEATHERS.some((t) => t.id === raw.weather)) throw new RoomError('bad-settings', 'Unknown weather.');
      s.weather = raw.weather as RaceSettings['weather'];
    }
    if (raw.gridOrder !== undefined) {
      if (!['random', 'join', 'reverse-join'].includes(raw.gridOrder as string)) throw new RoomError('bad-settings', 'Unknown grid order.');
      s.gridOrder = raw.gridOrder as GridOrder;
    }
    if (raw.collisions !== undefined) {
      if (typeof raw.collisions !== 'boolean') throw new RoomError('bad-settings', 'Collisions must be on or off.');
      s.collisions = raw.collisions;
    }
    if (raw.wear !== undefined) {
      if (!WEAR_MODES.includes(raw.wear as WearMode)) throw new RoomError('bad-settings', 'Tyre wear and fuel must be off, on or one stop.');
      s.wear = raw.wear as WearMode;
    }
    if (raw.traffic !== undefined) {
      if (!TRAFFIC_LEVELS.includes(raw.traffic as TrafficLevel)) throw new RoomError('bad-settings', 'Traffic must be off, light or normal.');
      s.traffic = raw.traffic as TrafficLevel;
    }
    return s;
  }

  private freeSpawn() {
    const spawns = this.sim.world.spawns;
    for (let k = 0; k < spawns.length; k++) {
      const sp = spawns[Math.floor(this.rng() * spawns.length)];
      const clear = [...this.sim.cars.values()].every((c) => Math.hypot(c.state.p[0] - sp.x, c.state.p[2] - sp.z) > 12);
      if (clear) return sp;
    }
    return spawns[0];
  }

  private gridOrder(players: Player[]) {
    const arr = [...players].sort((a, b) => a.joinOrder - b.joinOrder);
    if (this.settings.gridOrder === 'reverse-join') arr.reverse();
    if (this.settings.gridOrder === 'random') {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
    }
    return arr;
  }

  private startRace() {
    const participants = this.gridOrder([...this.players.values()].filter((p) => p.connected));
    if (participants.length === 0) throw new RoomError('no-players', 'Nobody is connected.');
    this.sim.clear();
    this.results = null;
    const s = this.settings;
    this.race = new Race(++this.raceCounter, s, participants.map((p) => ({ slot: p.slot, name: p.name, vehicleId: p.config.vehicleId, joinOrder: p.joinOrder })), this.tick);
    this.sim.collisions = !this.race.isGhostRace();
    const route = this.race.route;
    const raceLen = wearDistance(s.mode, route, s.laps, s.wear ?? 'on');
    participants.forEach((p, i) => {
      const slot = route ? route.grid[i % route.grid.length] : this.freeRoamSlot(i);
      const car = this.sim.spawn(p.slot, p.config.vehicleId, p.config.upgrades, slot.x, slot.z, slot.yaw);
      // Full tank and fresh tyres for this race's distance (0: no wear or fuel use).
      car.state.raceLen = raceLen;
      car.state.limp = limpSpeed(route);
      car.frozen = true;
      car.ghost = this.race!.isGhostRace();
      p.inWorld = true;
      p.ready = false;
    });
    this.phase = s.mode === 'freeroam' ? 'racing' : 'countdown';
    this.phaseTick = this.tick;
  }

  /**
   * Pit stops: a racer who stops in the circuit's pit box gets one (when there is something to
   * do). The stop itself runs in the shared car step (fuel and tyres, then release), so the
   * driver's prediction follows it; the server only starts it and announces it.
   */
  private pitCheck(car: SimCar, pit: PitBox | null) {
    const s = car.state;
    if (s.pit > 0) { car.pitTicks++; return; }
    if (car.pitTicks > 0) {
      this.broadcastEvent({ kind: 'pit-out', slot: car.slot, time: car.pitTicks / NET.SIM_HZ, fuel: s.fuel, wear: s.wear });
      car.pitTicks = 0;
    }
    if (car.coast || car.frozen) return;
    const entry = pitEntry(pit, s, car.pitArmed);
    if (entry === 'outside') car.pitArmed = true;
    if (entry !== 'start') return;
    s.pit = 1e-4;
    car.pitArmed = false;
    this.broadcastEvent({ kind: 'pit-in', slot: car.slot });
  }

  private freeRoamSlot(i: number) {
    const r = getRoute('downtown');
    return r.grid[i % r.grid.length];
  }

  private toLobby() {
    this.phase = 'lobby';
    this.race = null;
    this.sim.clear();
    this.sim.collisions = true;
    for (const p of this.players.values()) { p.inWorld = false; p.ready = false; }
    // Drop seats of players who never came back during the race.
    for (const p of [...this.players.values()]) if (!p.connected && this.clock.now() - p.disconnectedAt > LIMITS.DISCONNECTED_SEAT_TTL_MS) this.removePlayer(p.id);
    this.phaseTick = this.tick;
  }

  private isRacerDone(slot: number) {
    const r = this.race?.racers.get(slot);
    return !!r && (r.progress.finished || r.progress.dnf);
  }

  private resetCar(p: Player) {
    const car = this.sim.cars.get(p.slot);
    if (!car) throw new RoomError('no-car', 'You are not driving.');
    const now = this.clock.now();
    if (now - p.lastResetAt < RACE.RESET_COOLDOWN_MS) throw new RoomError('cooldown', 'Wait a moment before resetting again.');
    if (car.frozen && this.phase !== 'lobby') throw new RoomError('frozen', 'Not now.');
    p.lastResetAt = now;
    this.placeAtReset(p.slot);
  }

  private placeAtReset(slot: number) {
    const car = this.sim.cars.get(slot);
    if (!car) return;
    const pt = this.race?.route ? this.race.resetPoint(slot) : this.sim.nearestRoadPoint(car.state.p[0], car.state.p[2]);
    if (!pt) return;
    this.sim.teleport(slot, pt.x, pt.z, pt.yaw);
    this.broadcastEvent({ kind: 'reset', slot });
  }

  // ------------------------------------------------------------- inputs & ticking

  input(id: string, firstSeq: number, frames: InputFrame[]) {
    const p = this.players.get(id);
    if (!p || !p.inWorld) return;
    this.sim.pushInputs(p.slot, firstSeq, frames);
  }

  /** One fixed simulation tick. */
  step() {
    this.tick++;
    const race = this.race;
    if (race) {
      const frozen = race.isFrozen(this.tick);
      for (const c of this.sim.cars.values()) { c.frozen = frozen; c.coast = this.isRacerDone(c.slot); }
      if (this.phase === 'countdown' && !frozen) { this.phase = 'racing'; this.phaseTick = this.tick; this.touch(); }
    }
    if (this.sim.cars.size) {
      const prev = this.sim.step();
      if (race && this.phase === 'racing') {
        for (const [slot, [ax, az]] of prev) {
          const car = this.sim.cars.get(slot)!;
          for (const e of race.onMove(slot, ax, az, car.state.p[0], car.state.p[2], this.tick)) {
            this.broadcastEvent(e);
            if (e.kind === 'finish') { car.ghost = true; this.touch(); }
          }
          this.pitCheck(car, race.route?.pit ?? null);
        }
      }
      for (const car of this.sim.cars.values()) if (this.sim.needsAutoReset(car)) this.placeAtReset(car.slot);
    }
    if (race && (this.phase === 'racing' || this.phase === 'finished')) {
      const { events, over } = race.update(this.tick);
      for (const e of events) this.broadcastEvent(e);
      if (over && this.phase === 'racing') { this.phase = 'finished'; this.phaseTick = this.tick; this.touch(); }
      if (this.phase === 'finished' && this.tick - this.phaseTick >= Math.round((RACE.FINISHED_TO_RESULTS_MS / 1000) * NET.SIM_HZ)) {
        this.results = race.results(this.sim.positions(), this.tick);
        this.phase = 'results';
        this.phaseTick = this.tick;
        this.touch();
      }
    }
    // Snapshots.
    const every = Math.round(NET.SIM_HZ / NET.SNAPSHOT_HZ);
    if (this.tick % every === 0 && this.sim.cars.size) {
      this.snapCount++;
      for (const p of this.players.values()) {
        if (!p.connected) continue;
        this.send(p.id, this.sim.snapshotFor(this.sim.cars.has(p.slot) ? p.slot : null, this.tick, this.snapCount));
      }
    }
    const raceEvery = Math.round((NET.RACE_BROADCAST_MS / 1000) * NET.SIM_HZ);
    if (race?.route && this.phase !== 'lobby' && this.tick % raceEvery === 0) {
      const standings = race.standings(this.sim.positions(), this.tick);
      for (const p of this.players.values()) if (p.connected) this.send(p.id, { type: 'race', tick: this.tick, standings });
    }
    // Host grace and empty seats.
    const now = this.clock.now();
    const host = this.players.get(this.hostId);
    if (host && !host.connected && now - host.disconnectedAt > LIMITS.HOST_GRACE_MS && this.connectedCount > 0) { this.passHost(); this.touch(); }
    if (this.phase === 'lobby' && this.tick % 60 === 0) {
      for (const p of [...this.players.values()]) if (!p.connected && now - p.disconnectedAt > LIMITS.DISCONNECTED_SEAT_TTL_MS) this.removePlayer(p.id);
    }
    if (this.dirty && now - this.lastRoomSend >= NET.ROOM_BROADCAST_MS) this.flushRoom();
  }

  // ------------------------------------------------------------- views

  touch() { this.dirty = true; this.version++; }

  flushRoom() {
    this.dirty = false;
    this.lastRoomSend = this.clock.now();
    for (const p of this.players.values()) if (p.connected) this.send(p.id, this.view(p.id));
  }

  playerView(p: Player): PlayerView {
    return {
      id: p.id, slot: p.slot, name: p.name, isHost: p.id === this.hostId, connected: p.connected, ready: p.ready,
      status: p.ready ? 'ready' : p.status, config: p.config, cost: configCost(p.config, p.plateDefault), inWorld: p.inWorld,
      ping: p.ping, plateDefault: p.plateDefault,
    };
  }

  view(forId: string): RoomView {
    return {
      type: 'room', version: this.version, invite: this.invite, inviteUrl: `${this.publicBase}/r/${this.invite}`,
      phase: this.phase, locked: this.locked, hostId: this.hostId, you: forId,
      players: [...this.players.values()].sort((a, b) => a.joinOrder - b.joinOrder).map((p) => this.playerView(p)),
      settings: this.settings, race: this.race?.info ?? null, results: this.results, serverTick: this.tick, simHz: NET.SIM_HZ,
    };
  }

  broadcastEvent(event: GameEvent) {
    for (const p of this.players.values()) if (p.connected) this.send(p.id, { type: 'event', event });
  }

  budget(id: string) {
    const p = this.players.get(id);
    return p ? configCost(p.config, p.plateDefault).remaining : ECONOMY.START_BUDGET;
  }
}
