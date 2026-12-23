// A player's garage configuration and its server-side validation/pricing.
// The client only sends requests; the server recomputes cost from these tables every time.

import { ECONOMY, LIMITS } from '../configuration/game';
import { VEHICLE_BY_ID, DEFAULT_VEHICLE_ID } from '../vehicle-catalog/vehicles';
import { COSMETIC_SLOTS, COSMETIC_SLOT_BY_ID, PAINT_PRICES, UPGRADE_BY_ID, type CosmeticSlot, type UpgradeId } from './upgrades';

/** `rimColor` paints bought rims: 'stock' keeps the rim's own finish, otherwise #rrggbb. */
export type Cosmetics = { primary: string; secondary: string; plate: string; rimColor: string } & Record<CosmeticSlot, string>;

export interface GarageConfig {
  vehicleId: string;
  upgrades: UpgradeId[];
  cosmetics: Cosmetics;
}

export class GarageError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export const HEX = /^#[0-9a-f]{6}$/;
export const PLATE_RE = /^[A-Z0-9 -]{1,8}$/;

export function defaultPlate(seed: string) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  return `${L[h % 23]}${L[(h >>> 5) % 23]} ${String(h % 1000).padStart(3, '0')}`;
}

export function defaultCosmetics(vehicleId: string, plate = 'RVL 001'): Cosmetics {
  const v = VEHICLE_BY_ID.get(vehicleId) ?? VEHICLE_BY_ID.get(DEFAULT_VEHICLE_ID)!;
  const c = { primary: v.defaultColor, secondary: v.defaultSecondary, plate, rimColor: 'stock' } as Cosmetics;
  for (const s of COSMETIC_SLOTS) c[s.slot] = s.options[0].id;
  return c;
}

export function defaultConfig(vehicleId = DEFAULT_VEHICLE_ID, plate = 'RVL 001'): GarageConfig {
  return { vehicleId, upgrades: [], cosmetics: defaultCosmetics(vehicleId, plate) };
}

export interface CostBreakdown {
  performance: number;
  cosmetic: number;
  total: number;
  remaining: number;
}

/** Price of a configuration. Paint is charged when it differs from the car's factory colour. */
export function configCost(cfg: GarageConfig, defaultPlateText: string): CostBreakdown {
  const v = VEHICLE_BY_ID.get(cfg.vehicleId);
  if (!v) throw new GarageError('bad-vehicle', 'Unknown vehicle.');
  let performance = 0;
  for (const id of cfg.upgrades) performance += UPGRADE_BY_ID.get(id)?.price ?? 0;
  let cosmetic = 0;
  for (const s of COSMETIC_SLOTS) cosmetic += s.options.find((o) => o.id === cfg.cosmetics[s.slot])?.price ?? 0;
  if (cfg.cosmetics.primary !== v.defaultColor) cosmetic += PAINT_PRICES.primary;
  if (cfg.cosmetics.secondary !== v.defaultSecondary) cosmetic += PAINT_PRICES.secondary;
  if (cfg.cosmetics.plate !== defaultPlateText) cosmetic += PAINT_PRICES.plate;
  if (cfg.cosmetics.rims !== 'stock' && (cfg.cosmetics.rimColor ?? 'stock') !== 'stock') cosmetic += PAINT_PRICES.rim;
  const total = performance + cosmetic;
  return { performance, cosmetic, total, remaining: ECONOMY.START_BUDGET - total };
}

export type GarageAction =
  | { kind: 'vehicle'; vehicleId: string }
  | { kind: 'buy'; upgrade: string }
  | { kind: 'sell'; upgrade: string }
  | { kind: 'cosmetic'; slot: string; value: string }
  | { kind: 'reset' };

/**
 * Apply one garage request and return the new configuration. Throws GarageError on any invalid
 * request, including going over budget. Never mutates `cfg`.
 */
export function applyGarageAction(cfg: GarageConfig, action: GarageAction, defaultPlateText: string): GarageConfig {
  const next: GarageConfig = { vehicleId: cfg.vehicleId, upgrades: [...cfg.upgrades], cosmetics: { ...cfg.cosmetics } };
  switch (action?.kind) {
    case 'vehicle': {
      const v = typeof action.vehicleId === 'string' ? VEHICLE_BY_ID.get(action.vehicleId) : undefined;
      if (!v) throw new GarageError('bad-vehicle', 'Unknown vehicle.');
      const old = VEHICLE_BY_ID.get(cfg.vehicleId)!;
      next.vehicleId = v.id;
      // Factory paint follows the car; custom paint is kept.
      if (cfg.cosmetics.primary === old.defaultColor) next.cosmetics.primary = v.defaultColor;
      if (cfg.cosmetics.secondary === old.defaultSecondary) next.cosmetics.secondary = v.defaultSecondary;
      break;
    }
    case 'buy': {
      const u = typeof action.upgrade === 'string' ? UPGRADE_BY_ID.get(action.upgrade as UpgradeId) : undefined;
      if (!u) throw new GarageError('bad-upgrade', 'Unknown upgrade.');
      if (next.upgrades.includes(u.id)) throw new GarageError('owned', `${u.name} is already installed.`);
      if (u.slot) {
        const clash = next.upgrades.map((id) => UPGRADE_BY_ID.get(id)!).find((o) => o.slot === u.slot);
        if (clash) throw new GarageError('incompatible', `${u.name} replaces ${clash.name}. Remove it first.`);
      }
      next.upgrades.push(u.id);
      break;
    }
    case 'sell': {
      const i = next.upgrades.indexOf(action.upgrade as UpgradeId);
      if (i < 0) throw new GarageError('not-owned', 'That upgrade is not installed.');
      next.upgrades.splice(i, 1);
      break;
    }
    case 'cosmetic': {
      const { slot, value } = action;
      if (typeof slot !== 'string' || typeof value !== 'string') throw new GarageError('bad-cosmetic', 'Bad cosmetic request.');
      if (slot === 'primary' || slot === 'secondary') {
        const hex = value.toLowerCase();
        if (!HEX.test(hex)) throw new GarageError('bad-color', 'Colours must look like #rrggbb.');
        next.cosmetics[slot] = hex;
      } else if (slot === 'rimColor') {
        // Paint for bought rims: only with a set fitted; 'stock' is the rim's own finish.
        const hex = value.toLowerCase();
        if (hex !== 'stock' && !HEX.test(hex)) throw new GarageError('bad-color', 'Colours must look like #rrggbb.');
        if (hex !== 'stock' && next.cosmetics.rims === 'stock') throw new GarageError('no-rims', 'Fit a set of bought rims first.');
        next.cosmetics.rimColor = hex;
      } else if (slot === 'plate') {
        const plate = value.toUpperCase().replace(/\s+/g, ' ').trim();
        if (!PLATE_RE.test(plate) || plate.length > LIMITS.PLATE_MAX) throw new GarageError('bad-plate', 'Plates use up to 8 letters, digits, spaces or dashes.');
        next.cosmetics.plate = plate;
      } else {
        const def = COSMETIC_SLOT_BY_ID.get(slot as CosmeticSlot);
        if (!def) throw new GarageError('bad-cosmetic', 'Unknown customisation.');
        if (!def.options.some((o) => o.id === value)) throw new GarageError('bad-cosmetic', 'Unknown option.');
        next.cosmetics[slot as CosmeticSlot] = value;
        // Back on stock rims, the rim paint goes too (and is refunded).
        if (slot === 'rims' && value === 'stock') next.cosmetics.rimColor = 'stock';
      }
      break;
    }
    case 'reset':
      return defaultConfig(cfg.vehicleId, defaultPlateText);
    default:
      throw new GarageError('bad-action', 'Unknown garage request.');
  }
  const cost = configCost(next, defaultPlateText);
  if (cost.remaining < 0) throw new GarageError('budget', `Not enough budget: that needs ${ECONOMY.CURRENCY}${-cost.remaining} more.`);
  return next;
}
