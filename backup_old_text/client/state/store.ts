// Tiny global store for UI state (React reads it with useSyncExternalStore). The 3D runtime keeps
// its own per-frame state and is not stored here.

import { useSyncExternalStore } from 'react';
import type { GameEvent, RoomView, Standing } from '../../shared/protocol/messages';
import { loadSettings, saveSettings, type Settings } from './settings';

export type Screen = 'menu' | 'join' | 'lobby' | 'garage' | 'game';
export type ConnStatus = 'idle' | 'connecting' | 'open' | 'closed';

export interface Toast { id: number; text: string; tone: 'info' | 'error' | 'good' }

export interface AppState {
  screen: Screen;
  conn: ConnStatus;
  invite: string | null;
  playerId: string | null;
  slot: number | null;
  room: RoomView | null;
  standings: Standing[];
  standingsTick: number;
  preview: { ok: boolean; host?: string; players?: number; max?: number; locked?: boolean; phase?: string; reason?: string } | null;
  toasts: Toast[];
  settings: Settings;
  settingsOpen: boolean;
  menuOpen: boolean;
  lastError: string | null;
  kicked: boolean;
  ping: number;
}

let state: AppState = {
  screen: 'menu', conn: 'idle', invite: null, playerId: null, slot: null, room: null, standings: [], standingsTick: 0,
  preview: null, toasts: [], settings: loadSettings(), settingsOpen: false, menuOpen: false, lastError: null, kicked: false, ping: 0,
};

const listeners = new Set<() => void>();
export const getState = () => state;
export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  if (p.settings) saveSettings(state.settings);
  listeners.forEach((l) => l());
}
export function subscribe(l: () => void) { listeners.add(l); return () => listeners.delete(l); }
export function useStore<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state), () => sel(state));
}

let toastId = 0;
export function toast(text: string, tone: Toast['tone'] = 'info', ms = 3200) {
  const id = ++toastId;
  setState((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, tone }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}

/** Game events fan out to the runtime (effects, audio) and the HUD. */
const eventListeners = new Set<(e: GameEvent) => void>();
export const onGameEvent = (fn: (e: GameEvent) => void) => { eventListeners.add(fn); return () => eventListeners.delete(fn); };
export const emitGameEvent = (e: GameEvent) => eventListeners.forEach((l) => l(e));

export const me = (s: AppState = state) => s.room?.players.find((p) => p.id === s.playerId) ?? null;
export const isHost = (s: AppState = state) => !!s.room && s.room.hostId === s.playerId;
