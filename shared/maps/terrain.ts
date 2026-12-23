// Natural terrain of the fictional coastal city "UzbekRace": sea to the south, a river through
// the middle, hills to the west, mountains to the north. Pure functions of (x, z), deterministic.

import { fbm } from '../math/rng';
import { smoothstep, lerp } from '../math/vec';

export const WORLD_SIZE = 2048;
export const HALF = WORLD_SIZE / 2;
export const CELL = 2;
export const N = WORLD_SIZE / CELL + 1;
export const WATER_Y = 0;

export const coastZ = (x: number) => 610 + 26 * Math.sin(x / 170) + 12 * Math.sin(x / 63 + 1.3);
export const riverX = (z: number) => 440 + 20 * Math.sin(z / 160 + 0.4) + 8 * Math.sin(z / 57);
export const RIVER_HALF = 34;

/** Mountain mask: 0 in the city, 1 deep in the northern range. */
export const mountainMask = (z: number) => smoothstep(-520, -900, z);

export function baseTerrain(x: number, z: number) {
  // Gentle city plain.
  let h = 4.5 + (fbm(x / 650, z / 650, 3, 11) - 0.5) * 4;
  // Rolling residential hills in the west.
  h += smoothstep(-520, -760, x) * fbm(x / 240, z / 240, 3, 7) * 16;
  // Boundary hills east and west.
  h += smoothstep(990, 1024, x) * 40 + smoothstep(-1000, -1024, x) * 40;
  // Northern mountains with a sharp ridge the pass road tunnels through.
  const m = mountainMask(z);
  if (m > 0) {
    // A broad valley carries the pass road; the ridge across it forces the summit tunnel.
    const valley = smoothstep(470, 280, Math.abs(x + 25));
    const peaks = (22 + 64 * fbm(x / 280, z / 280, 5, 3)) * (1 - 0.55 * valley);
    const ridge = 46 * Math.exp(-(((z + 942) / 42) ** 2)) * smoothstep(-200, -100, x) * smoothstep(320, 220, x);
    h += m * peaks + ridge;
  }
  // Coastline: beach then sea floor.
  const dc = z - coastZ(x);
  if (dc > -70) {
    h = lerp(h, 0.9, smoothstep(-70, -5, dc));
    h = lerp(h, -9, smoothstep(-5, 70, dc));
  }
  // River channel cuts from the mountains to the sea.
  const dr = Math.abs(x - riverX(z));
  if (dr < RIVER_HALF + 26) {
    const bank = 1 - smoothstep(RIVER_HALF - 6, RIVER_HALF + 26, dr);
    h = lerp(h, -4.5, bank);
  }
  return h;
}

export type Zone = 'downtown' | 'commercial' | 'residential' | 'industrial' | 'mountain' | 'coast' | 'wild';

export function zoneAt(x: number, z: number): Zone {
  if (z > coastZ(x) - 80) return 'coast';
  if (mountainMask(z) > 0.15) return 'mountain';
  if (x > riverX(z) + RIVER_HALF) return x < 990 ? 'industrial' : 'wild';
  if (x < -480) return x > -1000 ? 'residential' : 'wild';
  const d = Math.max(Math.abs(x + 40) / 1.0, Math.abs(z + 40));
  return d < 260 ? 'downtown' : 'commercial';
}

export const enum Surface {
  Grass = 0,
  Road = 1,
  Concrete = 2,
  Dirt = 3,
  Sand = 4,
  Water = 5,
  Rock = 6,
}

/** Grip multiplier and extra rolling drag (fraction of weight) per surface. */
export const SURFACE_GRIP = [0.66, 1, 0.95, 0.74, 0.55, 0.3, 0.85];
export const SURFACE_DRAG = [0.05, 0, 0.004, 0.03, 0.1, 0.25, 0.01];
export const SURFACE_NAMES = ['grass', 'road', 'concrete', 'dirt', 'sand', 'water', 'rock'];


