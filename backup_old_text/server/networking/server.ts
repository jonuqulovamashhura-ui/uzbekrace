// Game server: static client files + one WebSocket endpoint (/ws) on a single port, so the whole
// game works through one ngrok HTTPS tunnel. All room state lives in memory.

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { LIMITS, NET } from '../../shared/configuration/game';
import { decodeInputs, DecodeError } from '../../shared/protocol/binary';
import type { ClientMessage, ServerMessage } from '../../shared/protocol/messages';
import { Room, RoomError } from '../rooms/room';
import { clientIp, isInvite, isPlainObject, isToken, originAllowed, TokenBucket } from '../security/security';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', // invitation links never leak through Referer
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss: blob: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

interface Sock extends WebSocket {
  ip: string;
  origin: string;
  playerId: string | null;
  room: Room | null;
  alive: boolean;
  jsonBucket: TokenBucket;
  inputBucket: TokenBucket;
  openedAt: number;
  recent?: string[];
  rateLogged?: boolean;
}

export interface ServerOptions {
  port?: number;
  host?: string;
  staticDir?: string | null;
  publicUrl?: string | null;
  log?: (m: string) => void;
  /** Dev: Vite's connect middleware handles HTTP that isn't ours. */
  middleware?: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void;
  tickRate?: number;
}

export function createGameServer(opts: ServerOptions = {}) {
  const { port = 8080, host = '0.0.0.0', staticDir = null, log = () => {} } = opts;
  let publicUrl = opts.publicUrl ?? null;
  const rooms = new Map<string, Room>();
  const sockets = new Map<string, Sock>(); // playerId -> live socket
  const ipConnections = new Map<string, number>();
  const ipRooms = new Map<string, number[]>();
  const attemptKeys = new Map<string, { invite: string; playerId: string; at: number }>();
  const stats = { ticks: 0, tickMs: 0, maxTickMs: 0, bytesOut: 0, msgsIn: 0 };

  const sendTo = (playerId: string, msg: ServerMessage | ArrayBuffer) => {
    const ws = sockets.get(playerId);
    if (!ws || ws.readyState !== 1) return;
    if (msg instanceof ArrayBuffer) { ws.send(Buffer.from(msg)); stats.bytesOut += msg.byteLength; }
    else { const s = JSON.stringify(msg); ws.send(s); stats.bytesOut += s.length; }
  };
  const sendSock = (ws: Sock, msg: ServerMessage) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const fail = (ws: Sock, code: string, error: string) => sendSock(ws, { type: 'error', code, error });

  // ------------------------------------------------------------------ HTTP
  async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse) {
    if (!staticDir) { res.writeHead(404, SECURITY_HEADERS).end('Not found'); return; }
    const url = new URL(req.url ?? '/', 'http://localhost');
    let path = decodeURIComponent(url.pathname);
    if (path === '/' || /^\/r\/[\w-]{8,64}$/.test(path)) path = '/index.html';
    const root = resolve(staticDir);
    const file = resolve(join(root, normalize(path)));
    if (!file.startsWith(root + sep) && file !== root) { res.writeHead(404, SECURITY_HEADERS).end('Not found'); return; }
    try {
      const st = await stat(file);
      if (!st.isFile()) throw new Error('dir');
      const body = await readFile(file);
      const immutable = path.startsWith('/assets/');
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404, SECURITY_HEADERS).end('Not found');
    }
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/healthz') { res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' }).end('ok'); return; }
    if (url.pathname === '/stats') {
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ rooms: rooms.size, sockets: wss.clients.size, ...stats }));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, SECURITY_HEADERS).end(); return; }
    if (opts.middleware) { opts.middleware(req, res, () => serveStatic(req, res)); return; }
    void serveStatic(req, res);
  });

  // ------------------------------------------------------------------ WebSocket
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.MAX_JSON_BYTES });
  const refuse = (socket: import('node:stream').Duplex, code: number, text: string) => { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };

  server.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path !== '/ws') {
      if (opts.middleware) return; // Vite HMR handles its own upgrades in dev
      socket.destroy();
      return;
    }
    if (!originAllowed(req, publicUrl)) { refuse(socket, 403, 'Forbidden'); return; }
    const ip = clientIp(req);
    if (wss.clients.size >= LIMITS.MAX_CONNECTIONS || (ipConnections.get(ip) ?? 0) >= LIMITS.MAX_CONNECTIONS_PER_IP) { refuse(socket, 503, 'Busy'); return; }
    wss.handleUpgrade(req, socket, head, (raw) => {
      const ws = raw as Sock;
      ws.ip = ip;
      ipConnections.set(ip, (ipConnections.get(ip) ?? 0) + 1);
      ws.once('close', () => {
        const n = (ipConnections.get(ip) ?? 1) - 1;
        if (n > 0) ipConnections.set(ip, n); else ipConnections.delete(ip);
      });
      const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() || 'http';
      ws.origin = `${proto}://${req.headers.host}`;
      wss.emit('connection', ws, req);
    });
  });

  function bind(ws: Sock, room: Room, playerId: string) {
    const prev = sockets.get(playerId);
    if (prev && prev !== ws) {
      fail(prev, 'replaced', 'This seat was opened in another tab or device.');
      prev.playerId = null;
      prev.close(4001, 'replaced');
    }
    ws.playerId = playerId;
    ws.room = room;
    sockets.set(playerId, ws);
    room.publicBase = publicUrl ?? ws.origin;
    const p = room.players.get(playerId)!;
    sendSock(ws, { type: 'session', invite: room.invite, token: p.token, playerId, slot: p.slot });
    room.connect(playerId);
    room.flushRoom();
  }

  const isKey = (k: unknown): k is string => typeof k === 'string' && /^[\w-]{16,64}$/.test(k);
  function retried(key: unknown) {
    if (!isKey(key)) return null;
    const hit = attemptKeys.get(key);
    if (!hit) return null;
    const room = rooms.get(hit.invite);
    return room && room.players.has(hit.playerId) ? { room, playerId: hit.playerId } : null;
  }

  function handle(ws: Sock, msg: ClientMessage) {
    switch (msg.type) {
      case 'ping': {
        const t = typeof msg.t === 'number' && Number.isFinite(msg.t) ? msg.t : 0;
        sendSock(ws, { type: 'pong', t, tick: ws.room?.tick ?? 0, serverTime: Date.now() });
        if (ws.room && ws.playerId) {
          const p = ws.room.players.get(ws.playerId);
          if (p && typeof msg.rtt === 'number' && Number.isFinite(msg.rtt)) p.ping = Math.max(0, Math.min(9999, Math.round(msg.rtt)));
        }
        return;
      }
      case 'create': {
        const again = retried(msg.key);
        if (again) { bind(ws, again.room, again.playerId); return; }
        if (ws.playerId) throw new RoomError('already', 'You are already in a room.');
        if (rooms.size >= LIMITS.MAX_ROOMS) throw new RoomError('busy', 'The server is full right now.');
        const hour = Date.now() - 3600_000;
        const recent = (ipRooms.get(ws.ip) ?? []).filter((t) => t > hour);
        if (recent.length >= LIMITS.ROOMS_PER_IP_PER_HOUR) throw new RoomError('busy', 'Too many rooms created from this address. Try again later.');
        const room = new Room(sendTo);
        room.onKick = (pid) => { const s = sockets.get(pid); if (s) { s.playerId = null; s.room = null; sockets.delete(pid); s.close(4003, 'kicked'); } };
        const p = room.join(msg.name);
        rooms.set(room.invite, room);
        recent.push(Date.now());
        ipRooms.set(ws.ip, recent);
        if (isKey(msg.key)) attemptKeys.set(msg.key, { invite: room.invite, playerId: p.id, at: Date.now() });
        log(`room ${room.invite.slice(0, 6)}… created`);
        bind(ws, room, p.id);
        return;
      }
      case 'join': {
        const again = retried(msg.key);
        if (again) { bind(ws, again.room, again.playerId); return; }
        if (ws.playerId) throw new RoomError('already', 'You are already in a room.');
        if (!isInvite(msg.invite)) throw new RoomError('bad-invite', 'That invitation link is not valid.');
        const room = rooms.get(msg.invite);
        if (!room || room.destroyed) throw new RoomError('not-found', 'This room does not exist any more. Ask the host for a new link.');
        const p = room.join(msg.name);
        if (isKey(msg.key)) attemptKeys.set(msg.key, { invite: room.invite, playerId: p.id, at: Date.now() });
        bind(ws, room, p.id);
        return;
      }
      case 'resume': {
        if (!isInvite(msg.invite) || !isToken(msg.token)) throw new RoomError('bad-session', 'Session expired.');
        const room = rooms.get(msg.invite);
        const p = room?.byToken(msg.token);
        if (!room || !p) throw new RoomError('bad-session', 'Your seat is gone. Join again with the invitation link.');
        bind(ws, room, p.id);
        return;
      }
      case 'peek': {
        if (!isInvite(msg.invite)) { sendSock(ws, { type: 'preview', invite: String(msg.invite).slice(0, 40), ok: false, reason: 'Invalid invitation link.' }); return; }
        const room = rooms.get(msg.invite);
        if (!room) { sendSock(ws, { type: 'preview', invite: msg.invite, ok: false, reason: 'This room does not exist any more.' }); return; }
        const host = room.players.get(room.hostId);
        sendSock(ws, { type: 'preview', invite: msg.invite, ok: true, phase: room.phase, players: room.players.size, max: LIMITS.MAX_PLAYERS, host: host?.name, locked: room.locked });
        return;
      }
      case 'leave': {
        if (ws.room && ws.playerId) { ws.room.leave(ws.playerId); sockets.delete(ws.playerId); }
        ws.playerId = null;
        ws.room = null;
        return;
      }
      case 'act': {
        const id = typeof msg.id === 'string' ? msg.id.slice(0, 40) : '';
        if (!ws.room || !ws.playerId) { sendSock(ws, { type: 'ack', id, ok: false, code: 'not-in-room', error: 'Join a room first.' }); return; }
        try {
          ws.room.act(ws.playerId, msg.action);
          sendSock(ws, { type: 'ack', id, ok: true });
        } catch (e) {
          if (e instanceof RoomError) sendSock(ws, { type: 'ack', id, ok: false, code: e.code, error: e.message });
          else throw e;
        }
        return;
      }
      default:
        throw new RoomError('bad-message', 'Unknown message.');
    }
  }

  wss.on('connection', (raw: WebSocket) => {
    const ws = raw as Sock;
    ws.alive = true;
    ws.playerId = null;
    ws.room = null;
    ws.openedAt = Date.now();
    ws.jsonBucket = new TokenBucket(LIMITS.JSON_RATE_PER_S, LIMITS.JSON_BURST);
    ws.inputBucket = new TokenBucket(LIMITS.INPUT_RATE_PER_S, LIMITS.INPUT_BURST);
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      stats.msgsIn++;
      if (isBinary) {
        if (data.byteLength > LIMITS.MAX_BINARY_BYTES) { ws.terminate(); return; }
        if (!ws.inputBucket.take()) return; // excess input packets are dropped silently
        if (!ws.room || !ws.playerId) return;
        try {
          const { firstSeq, frames } = decodeInputs(data, LIMITS.MAX_INPUTS_PER_PACKET);
          ws.room.input(ws.playerId, firstSeq, frames);
        } catch (e) {
          if (e instanceof DecodeError) fail(ws, 'bad-input', 'Malformed input packet.');
          else throw e;
        }
        return;
      }
      // Remember recent message types (never contents: they can carry invites and tokens).
      ws.recent = ws.recent ?? [];
      ws.recent.push(/"type"\s*:\s*"(\w{1,12})"/.exec(data.toString('utf8', 0, 32))?.[1] ?? '?');
      if (ws.recent.length > 20) ws.recent.shift();
      if (!ws.jsonBucket.take()) {
        if (!ws.rateLogged) { ws.rateLogged = true; log(`rate limit hit (recent message types: ${ws.recent.join(',')})`); }
        fail(ws, 'rate', 'Slow down a little.');
        return;
      }
      let msg: unknown;
      try { msg = JSON.parse(data.toString('utf8')); } catch { fail(ws, 'bad-json', 'Bad message.'); return; }
      if (!isPlainObject(msg) || typeof msg.type !== 'string') { fail(ws, 'bad-message', 'Bad message.'); return; }
      try {
        handle(ws, msg as ClientMessage);
      } catch (e) {
        if (e instanceof RoomError) fail(ws, e.code, e.message);
        else { log(`error: ${(e as Error).stack}`); fail(ws, 'server', 'Something went wrong.'); }
      }
    });
    ws.on('close', () => {
      if (!ws.playerId || sockets.get(ws.playerId) !== ws) return;
      sockets.delete(ws.playerId);
      ws.room?.disconnect(ws.playerId);
    });
  });

  // ------------------------------------------------------------------ simulation loop
  // Fixed-timestep loop with an accumulator; setTimeout drift is absorbed by stepping
  // as many ticks as real time requires (bounded to avoid a spiral after a stall).
  const tickMs = 1000 / (opts.tickRate ?? NET.SIM_HZ);
  let last = performance.now();
  let acc = 0;
  let loopTimer: NodeJS.Timeout | null = null;
  const loop = () => {
    const now = performance.now();
    acc += now - last;
    last = now;
    let steps = 0;
    while (acc >= tickMs && steps < 8) {
      const t0 = performance.now();
      for (const room of rooms.values()) room.step();
      const dt = performance.now() - t0;
      stats.ticks++;
      stats.tickMs = stats.tickMs * 0.98 + dt * 0.02;
      stats.maxTickMs = Math.max(stats.maxTickMs * 0.999, dt);
      acc -= tickMs;
      steps++;
    }
    if (steps === 8) acc = 0;
    loopTimer = setTimeout(loop, Math.max(1, tickMs - acc - 1));
  };

  // ------------------------------------------------------------------ housekeeping
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [invite, room] of rooms) {
      if (room.connectedCount === 0 && now - room.emptySince > LIMITS.ROOM_EMPTY_TTL_MS) {
        room.destroyed = true;
        rooms.delete(invite);
        log(`room ${invite.slice(0, 6)}… closed (empty)`);
      }
    }
    for (const [k, v] of attemptKeys) if (now - v.at > 10 * 60_000) attemptKeys.delete(k);
    for (const ws of wss.clients as Set<Sock>) {
      if (!ws.playerId && now - ws.openedAt > LIMITS.UNJOINED_IDLE_MS) ws.close(4000, 'idle');
    }
  }, 30_000);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients as Set<Sock>) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, LIMITS.HEARTBEAT_MS);

  return {
    server,
    rooms,
    stats,
    listen(): Promise<number> {
      return new Promise((res, rej) => {
        server.once('error', rej);
        server.listen(port, host, () => {
          server.off('error', rej);
          const addr = server.address();
          last = performance.now();
          loop();
          res(typeof addr === 'object' && addr ? addr.port : port);
        });
      });
    },
    setPublicUrl(url: string | null) { publicUrl = url; },
    get publicUrl() { return publicUrl; },
    close(): Promise<void> {
      clearInterval(sweep);
      clearInterval(heartbeat);
      if (loopTimer) clearTimeout(loopTimer);
      for (const ws of wss.clients) ws.terminate();
      return new Promise((r) => server.close(() => r()));
    },
  };
}

export type GameServer = ReturnType<typeof createGameServer>;
