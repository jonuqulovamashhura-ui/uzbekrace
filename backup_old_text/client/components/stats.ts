// Measured vehicle statistics (shared simulation on a flat test pad), memoised per configuration.
import { computeSpec } from '../../shared/physics/spec';
import { measure, performanceIndex, type Performance } from '../../shared/physics/measure';
import { VEHICLE_BY_ID } from '../../shared/vehicle-catalog/vehicles';
import type { UpgradeId } from '../../shared/upgrade-catalog/upgrades';

const cache = new Map<string, Performance & { pi: number }>();

export function statsFor(vehicleId: string, upgrades: readonly UpgradeId[]) {
  const key = `${vehicleId}|${[...upgrades].sort().join(',')}`;
  let hit = cache.get(key);
  if (!hit) {
    const p = measure(computeSpec(VEHICLE_BY_ID.get(vehicleId)!, upgrades));
    hit = { ...p, pi: performanceIndex(p) };
    cache.set(key, hit);
  }
  return hit;
}
export const statsCached = (vehicleId: string) => cache.get(`${vehicleId}|`);
