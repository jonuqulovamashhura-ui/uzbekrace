// Small security helpers: unguessable ids, token buckets, client addresses, origin checks,
// and input sanitising. No external services.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { LIMITS } from '../../shared/configuration/game';

/** 128-bit room code / 192-bit session token, URL-safe. */
export const secureId = (bytes = 16) => randomBytes(bytes).toString('base64url');
export const isInvite = (s: unknown): s is string => typeof s === 'string' && /^[\w-]{16,32}$/.test(s);
export const isToken = (s: unknown): s is string => typeof s === 'string' && /^[\w-]{24,64}$/.test(s);

export function sameSecret(a: string, b: string) {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(private rate: number, private burst: number, private now: () => number = Date.now) {
    this.tokens = burst;
    this.last = now();
  }
  take(n = 1) {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.rate);
    this.last = t;
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}

/** Real client address. Behind ngrok the agent connects from loopback and adds X-Forwarded-For. */
export function clientIp(req: IncomingMessage) {
  const remote = req.socket.remoteAddress ?? '';
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const xff = req.headers['x-forwarded-for'];
  if (loopback && typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return remote;
}

/**
 * Browsers always send Origin on WebSocket upgrades. Accept pages from this host or the public
 * (ngrok) URL so other websites cannot drive a visitor's browser into a room.
 */
export function originAllowed(req: IncomingMessage, publicUrl: string | null) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients (tests, bots) hold no one's session
  let o: URL;
  try { o = new URL(origin); } catch { return false; }
  if (o.host === req.headers.host) return true;
  if (publicUrl) { try { return o.host === new URL(publicUrl).host; } catch { return false; } }
  return false;
}

export class ValidationError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export function cleanName(raw: unknown) {
  if (typeof raw !== 'string') throw new ValidationError('bad-name', 'Enter a display name.');
  const name = raw.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f<>&"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.NAME_MAX);
  if (name.length < 2) throw new ValidationError('bad-name', 'Names need at least 2 characters.');
  return name;
}

export const isPlainObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
