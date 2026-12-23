// Connects the WebSocket to the UI store and the 3D runtime: create/join/resume, routing of
// server messages, screen transitions, and the per-tab session token used to reconnect.

import { Connection, randomKey } from '../game/networking/connection';
import { game } from '../game/Game';
import { audio } from '../game/audio/audio';
import type { Action, ServerMessage } from '../../shared/protocol/messages';
import { getState, setState, toast, emitGameEvent } from './store';

const TOKEN_KEY = (invite: string) => `UzbekRace:seat:${invite}`;
const NAME_KEY = 'UzbekRace:name';

export function savedName() { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } }
function saveName(n: string) { try { localStorage.setItem(NAME_KEY, n); } catch { /* private mode */ } }

let conn: Connection | null = null;

/** Invite id from the URL path /r/<invite>, if any. */
export function inviteFromUrl(): string | null {
  const m = location.pathname.match(/^\/r\/([\w-]{16,32})\/?$/);
  return m ? m[1] : null;
}

function ensureConn() {
  if (conn) return conn;
  conn = new Connection({
    onStatus: (s) => setState({ conn: s }),
    onOpen: () => {
      const st = getState();
      if (st.screen === 'join' && st.invite) conn!.send({ type: 'peek', invite: st.invite });
    },
    onSnapshot: (s) => game.onSnapshot(s),
    onMessage: (m) => handle(m),
  });
  game.setConnection(conn);
  setInterval(() => setState({ ping: Math.round(conn!.rtt) }), 1000);
  return conn;
}

export function connection() { return ensureConn(); }

function handle(m: ServerMessage) {
  switch (m.type) {
    case 'session': {
      try { sessionStorage.setItem(TOKEN_KEY(m.invite), JSON.stringify({ token: m.token, playerId: m.playerId })); } catch { /* private mode */ }
      // Remember how to get back in after a reconnect (do not send now: we are already bound).
      conn!.setHello({ type: 'resume', invite: m.invite, token: m.token }, false);
      if (location.pathname !== `/r/${m.invite}`) history.replaceState(null, '', `/r/${m.invite}`);
      game.onSession();
      setState({ invite: m.invite, playerId: m.playerId, slot: m.slot, lastError: null, kicked: false });
      return;
    }
    case 'room': {
      const prev = getState().room;
      const st = getState();
      let screen = st.screen;
      if (m.phase === 'lobby') {
        if (screen === 'menu' || screen === 'join') screen = 'lobby';
        if (screen === 'game' && prev && prev.phase !== 'lobby') screen = 'lobby';
        const me = m.players.find((p) => p.id === m.you);
        if (screen === 'game' && me && !me.inWorld) screen = 'lobby';
      } else {
        screen = 'game';
      }
      if (prev && prev.phase !== m.phase) {
        if (m.phase === 'countdown') toast('Race starting — get ready!', 'good');
        if (m.phase === 'lobby' && prev.phase !== 'lobby') setState({ standings: [] });
      }
      setState({ room: m, screen, menuOpen: screen === 'game' ? st.menuOpen : false });
      return;
    }
    case 'race':
      setState({ standings: m.standings, standingsTick: m.tick });
      return;
    case 'event':
      if (m.event.kind === 'kicked' && m.event.playerId === getState().playerId) { kicked(); return; }
      emitGameEvent(m.event);
      return;
    case 'preview':
      setState({ preview: { ok: m.ok, host: m.host, players: m.players, max: m.max, locked: m.locked, phase: m.phase, reason: m.reason } });
      return;
    case 'error':
      if (m.code === 'bad-session') {
        const inv = getState().invite;
        if (inv) try { sessionStorage.removeItem(TOKEN_KEY(inv)); } catch { /* ignore */ }
        conn!.setHello(null);
        setState({ screen: 'join', room: null, playerId: null, slot: null, lastError: m.error });
        if (inv) conn!.send({ type: 'peek', invite: inv });
        return;
      }
      if (m.code === 'replaced') {
        conn!.setHello(null);
        setState({ lastError: m.error, screen: 'menu', room: null });
        toast(m.error, 'error', 6000);
        return;
      }
      setState({ lastError: m.error });
      toast(m.error, 'error');
      audio.error();
      return;
    default:
      return;
  }
}

function kicked() {
  const inv = getState().invite;
  if (inv) try { sessionStorage.removeItem(TOKEN_KEY(inv)); } catch { /* ignore */ }
  conn?.setHello(null);
  setState({ kicked: true, room: null, playerId: null, slot: null, screen: 'menu', invite: null });
  history.replaceState(null, '', '/');
  toast('The host removed you from the room.', 'error', 6000);
}

export function createRoom(name: string) {
  saveName(name);
  setState({ lastError: null });
  ensureConn().setHello({ type: 'create', name, key: randomKey(16) });
}

export function joinRoom(invite: string, name: string) {
  saveName(name);
  setState({ lastError: null });
  ensureConn().setHello({ type: 'join', invite, name, key: randomKey(16) });
}

/** On page load: resume a seat held by this tab, or show the join screen for an invite link. */
export function boot() {
  const invite = inviteFromUrl();
  if (!invite) return;
  let saved: { token: string } | null = null;
  try { saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY(invite)) ?? 'null'); } catch { saved = null; }
  setState({ invite, screen: 'join' });
  const c = ensureConn();
  if (saved?.token) c.setHello({ type: 'resume', invite, token: saved.token });
  else c.send({ type: 'peek', invite });
}

export async function act(action: Action, quiet = false) {
  const r = await ensureConn().act(action);
  if (!r.ok && !quiet) { toast(r.error ?? 'Something went wrong.', 'error'); audio.error(); }
  return r;
}

export function leaveRoom() {
  const inv = getState().invite;
  conn?.send({ type: 'leave' });
  conn?.setHello(null);
  if (inv) try { sessionStorage.removeItem(TOKEN_KEY(inv)); } catch { /* ignore */ }
  setState({ room: null, playerId: null, slot: null, invite: null, screen: 'menu', standings: [], menuOpen: false });
  history.replaceState(null, '', '/');
}

// Debug handle for the browser console in development builds only.
if (import.meta.env.DEV) Object.assign(window as unknown as Record<string, unknown>, { revlineSession: { createRoom, joinRoom, act, leaveRoom } });


