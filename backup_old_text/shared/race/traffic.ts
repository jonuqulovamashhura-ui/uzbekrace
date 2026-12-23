// Ambient traffic shared by server and client. The server simulates it (server/simulation/traffic.ts)
// and sends each car in the ordinary snapshot stream under a slot number from TRAFFIC_SLOT_BASE up;
// the client derives the car's model and paint from that number, so nothing else goes over the wire.

import type { TrafficLevel } from '../protocol/messages';

/** Snapshot slots at and above this belong to traffic cars (players use 0..MAX_PLAYERS-1). */
export const TRAFFIC_SLOT_BASE = 64;
/** Slot numbers cycle through this many ids (u8 on the wire). */
export const TRAFFIC_SLOT_COUNT = 190;

/** How many traffic cars the room keeps around its players. */
export const TRAFFIC_DENSITY: Record<TrafficLevel, number> = { off: 0, light: 14, normal: 28 };
export const TRAFFIC_LEVELS: TrafficLevel[] = ['off', 'light', 'normal'];

/** Everyday bodies from the catalogue (no race cars in traffic). */
export const TRAFFIC_MODELS = ['kessler-mito', 'vanta-pulse', 'orion-sabre', 'taiga-ranger', 'kessler-mito', 'orion-sabre'];
/** Muted factory colours: traffic should not compete with the players' cars. */
const PAINT = ['#d9d9d6', '#1c1d21', '#6b6e74', '#a8acb2', '#2a3550', '#5a1f22', '#e8e4da', '#3b4a3c', '#8a8f94', '#161718', '#c9c2b0', '#24324a'];

export function isTrafficSlot(slot: number) { return slot >= TRAFFIC_SLOT_BASE; }

/** Model and paint for a traffic slot (same answer on server and client). */
export function trafficLook(slot: number): { vehicleId: string; paint: string } {
  let h = Math.imul(slot ^ 0x5bd1e995, 0x27d4eb2d);
  h = (h ^ (h >>> 13)) >>> 0;
  return { vehicleId: TRAFFIC_MODELS[h % TRAFFIC_MODELS.length], paint: PAINT[(h >>> 8) % PAINT.length] };
}

/** Cruising speed in m/s by road kind. */
export const TRAFFIC_SPEED: Record<string, number> = { street: 11, avenue: 13, residential: 8.5, highway: 23, coastal: 15, mountain: 12 };
