// JSON messages for rooms, garage and race state. Every client message is validated on the
// server; nothing in these types is trusted when it arrives from a browser.

import type { GarageAction, GarageConfig, CostBreakdown } from '../upgrade-catalog/garage';
import type { GridOrder, RaceMode, TimeOfDay, WearMode, Weather } from '../configuration/game';

export type RoomPhase = 'lobby' | 'countdown' | 'racing' | 'finished' | 'results';

/** Lifecycle labels shown to players (spec: waiting → selection → ready → countdown → racing → completed → results → lobby). */
export const PHASE_LABEL: Record<RoomPhase, string> = {
  lobby: 'Waiting for players',
  countdown: 'Race countdown',
  racing: 'Racing',
  finished: 'Race completed',
  results: 'Results',
};

export interface RaceSettings {
  mode: RaceMode;
  routeId: string;
  laps: number;
  timeOfDay: TimeOfDay;
  weather: Weather;
  gridOrder: GridOrder;
  collisions: boolean;
  /** Ambient traffic simulated by the server (solid: players can hit it). */
  traffic: TrafficLevel;
  /** Tyre wear and fuel use (circuits, sprints and time trials), and pit stops on circuits. */
  wear: WearMode;
}

export type TrafficLevel = 'off' | 'light' | 'normal';

export type PlayerStatus = 'selecting' | 'customizing' | 'ready';

export interface PlayerView {
  id: string;
  slot: number;
  name: string;
  isHost: boolean;
  connected: boolean;
  ready: boolean;
  status: PlayerStatus;
  config: GarageConfig;
  cost: CostBreakdown;
  inWorld: boolean;
  ping: number;
  plateDefault: string;
}

export interface Standing {
  slot: number;
  position: number;
  lap: number;
  gate: number; // next gate index
  progress: number; // 0..1 of whole race
  finished: boolean;
  dnf: boolean;
  time: number | null; // total ms when finished
  bestLap: number | null;
  lastLap: number | null;
  gapMs: number | null;
}

export interface ResultRow {
  slot: number;
  name: string;
  vehicleId: string;
  position: number;
  time: number | null;
  bestLap: number | null;
  dnf: boolean;
  reason?: string;
}

export interface RaceInfo {
  raceId: number;
  settings: RaceSettings;
  /** Server tick at which GO happens. */
  startTick: number;
  /** Server tick when the countdown begins (cars on grid). */
  gridTick: number;
  endTick: number | null;
  dnfDeadlineTick: number | null;
  participants: number[]; // slots
}

export interface RoomView {
  type: 'room';
  version: number;
  invite: string;
  inviteUrl: string;
  phase: RoomPhase;
  locked: boolean;
  hostId: string;
  you: string;
  players: PlayerView[];
  settings: RaceSettings;
  race: RaceInfo | null;
  results: ResultRow[] | null;
  serverTick: number;
  simHz: number;
}

// ---------------------------------------------------------------- client -> server

export type ClientMessage =
  | { type: 'create'; name: string; key?: string }
  | { type: 'join'; invite: string; name: string; key?: string }
  | { type: 'resume'; invite: string; token: string }
  | { type: 'peek'; invite: string }
  | { type: 'ping'; t: number; rtt?: number }
  | { type: 'leave' }
  | { type: 'act'; id: string; action: Action };

export type Action =
  | { kind: 'garage'; garage: GarageAction }
  | { kind: 'ready'; ready: boolean }
  | { kind: 'status'; status: PlayerStatus }
  | { kind: 'settings'; settings: Partial<RaceSettings> }
  | { kind: 'kick'; playerId: string }
  | { kind: 'start' }
  | { kind: 'restart' }
  | { kind: 'lobby' }
  | { kind: 'testdrive'; on: boolean }
  | { kind: 'reset' }
  | { kind: 'rename'; name: string };

// ---------------------------------------------------------------- server -> client

export type ServerMessage =
  | { type: 'session'; invite: string; token: string; playerId: string; slot: number }
  | RoomView
  | { type: 'race'; tick: number; standings: Standing[] }
  | { type: 'event'; event: GameEvent }
  | { type: 'ack'; id: string; ok: boolean; code?: string; error?: string }
  | { type: 'pong'; t: number; tick: number; serverTime: number }
  | { type: 'preview'; invite: string; ok: boolean; phase?: RoomPhase; players?: number; max?: number; host?: string; locked?: boolean; reason?: string }
  | { type: 'error'; code: string; error: string };

export type GameEvent =
  | { kind: 'checkpoint'; slot: number; gate: number; lap: number; split: number }
  | { kind: 'lap'; slot: number; lap: number; time: number; best: boolean }
  | { kind: 'finish'; slot: number; position: number; time: number }
  | { kind: 'dnf'; slot: number; reason: string }
  | { kind: 'collision'; a: number; b: number; speed: number; x: number; y: number; z: number }
  | { kind: 'reset'; slot: number }
  | { kind: 'pit-in'; slot: number }
  | { kind: 'pit-out'; slot: number; time: number; fuel: number; wear: number }
  | { kind: 'kicked'; playerId: string }
  | { kind: 'chat'; text: string };
