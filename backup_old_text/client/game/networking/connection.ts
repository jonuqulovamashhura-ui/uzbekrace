// The single WebSocket to the game server: automatic reconnection with backoff, session resume,
// clock sync (server tick estimate), JSON request/ack and binary input/snapshot traffic.

import type { Action, ClientMessage, ServerMessage } from '../../../shared/protocol/messages';
import { decodeSnapshot, MSG_SNAPSHOT, type Snapshot } from '../../../shared/protocol/binary';
import { NET } from '../../../shared/configuration/game';

const ACK_TIMEOUT_MS = 8000;

export interface ConnectionHandlers {
  onMessage(m: ServerMessage): void;
  onSnapshot(s: Snapshot, arrivedAt: number): void;
  onStatus(s: 'connecting' | 'open' | 'closed'): void;
  onOpen(): void;
}

export function randomKey(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export class Connection {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private wantOpen = true;
  private hello: ClientMessage | null = null;
  private pending = new Map<string, { resolve: (r: { ok: boolean; code?: string; error?: string }) => void; timer: ReturnType<typeof setTimeout> }>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private bestRtt = Infinity;
  /** estimated server tick = performance.now() / tickMs + tickOffset */
  private tickOffset: number | null = null;
  rtt = 0;
  bytesIn = 0;
  snapshotsIn = 0;
  readonly tickMs = 1000 / NET.SIM_HZ;

  constructor(private h: ConnectionHandlers) {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.wake(); });
    addEventListener('online', () => this.wake());
    addEventListener('pageshow', (e) => { if ((e as PageTransitionEvent).persisted) this.wake(); });
    this.open();
  }

  private url() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/ws`;
  }

  private open() {
    this.h.onStatus('connecting');
    const ws = new WebSocket(this.url());
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.h.onStatus('open');
      if (this.hello) this.raw(this.hello);
      this.ping();
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.ping(), NET.PING_MS);
      this.h.onOpen();
    };
    ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) {
        this.bytesIn += e.data.byteLength;
        const view = new Uint8Array(e.data);
        if (view[0] === MSG_SNAPSHOT) {
          try {
            const snap = decodeSnapshot(e.data);
            this.snapshotsIn++;
            this.h.onSnapshot(snap, performance.now());
          } catch { /* ignore malformed */ }
        }
        return;
      }
      this.bytesIn += (e.data as string).length;
      let m: ServerMessage;
      try { m = JSON.parse(e.data as string); } catch { return; }
      if (m.type === 'ack') {
        const p = this.pending.get(m.id);
        if (p) { clearTimeout(p.timer); this.pending.delete(m.id); p.resolve(m); }
        return;
      }
      if (m.type === 'pong') {
        if (this.pongTimer) clearTimeout(this.pongTimer);
        const now = performance.now();
        const rtt = now - m.t;
        this.rtt = this.rtt ? this.rtt * 0.8 + rtt * 0.2 : rtt;
        // Prefer samples with low RTT: they bound the clock offset most tightly.
        if (rtt <= this.bestRtt * 1.3 + 5 || this.tickOffset === null) {
          this.bestRtt = Math.min(this.bestRtt * 1.02, rtt);
          const offset = m.tick + rtt / 2 / this.tickMs - now / this.tickMs;
          this.tickOffset = this.tickOffset === null || Math.abs(offset - this.tickOffset) > 30 ? offset : this.tickOffset * 0.85 + offset * 0.15;
        }
        return;
      }
      this.h.onMessage(m);
    };
    ws.onclose = () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.h.onStatus('closed');
      for (const [id, p] of this.pending) { clearTimeout(p.timer); p.resolve({ ok: false, code: 'offline', error: 'Connection lost — try again.' }); this.pending.delete(id); }
      if (!this.wantOpen) return;
      this.attempt++;
      const wait = Math.min(6000, 250 * 2 ** Math.min(this.attempt, 5)) * (0.7 + Math.random() * 0.6);
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.open(), wait);
    };
  }

  /** Reconnect immediately when the page or network comes back; probe a socket that looks open. */
  wake() {
    if (!this.wantOpen) return;
    const ws = this.ws;
    if (!ws || ws.readyState >= 2) {
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.attempt = 0;
      this.open();
      return;
    }
    if (ws.readyState === 1) {
      this.ping();
      if (this.pongTimer) clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => { try { ws.close(); } catch { /* closing */ } }, 4000);
    }
  }

  private raw(m: ClientMessage) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  private ping() { this.raw({ type: 'ping', t: performance.now(), rtt: Math.round(this.rtt) }); }

  get isOpen() { return this.ws?.readyState === 1; }

  /** Message sent now and again after every reconnect (create/join/resume). */
  setHello(m: ClientMessage | null, sendNow = true) { this.hello = m; if (m && sendNow) this.raw(m); }
  send(m: ClientMessage) { this.raw(m); }

  sendBinary(buf: ArrayBuffer) {
    if (this.ws && this.ws.readyState === 1 && this.ws.bufferedAmount < 64 * 1024) this.ws.send(buf);
  }

  act(action: Action): Promise<{ ok: boolean; code?: string; error?: string }> {
    const id = randomKey(8);
    return new Promise((resolve) => {
      if (!this.ws || this.ws.readyState !== 1) { resolve({ ok: false, code: 'offline', error: 'Reconnecting… try again in a moment.' }); return; }
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ ok: false, code: 'timeout', error: 'No answer from the server.' }); }, ACK_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });
      this.ws.send(JSON.stringify({ type: 'act', id, action } satisfies ClientMessage));
    });
  }

  /** Estimated current server tick (fractional), or null before the first pong. */
  serverTick(): number | null {
    return this.tickOffset === null ? null : performance.now() / this.tickMs + this.tickOffset;
  }

  close() { this.wantOpen = false; this.ws?.close(); }
  reopen() { this.wantOpen = true; if (!this.ws || this.ws.readyState > 1) this.open(); }
}
