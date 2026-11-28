import type { MapId } from './config';
import type { CityChunk } from './cqb';
import { citySeed } from './city-terrain';
import type { VehicleKind } from './vehicle-spec';

export const cityVehicleYaw = -Math.PI / 2;

const startingVehicles: Partial<Record<MapId, VehicleKind>> = { cqb: 'humvee', push: 'xm30' };

export function startingVehicle(map: MapId, seed: string | undefined, chunk: CityChunk): VehicleKind | undefined {
  if (map !== 'random') return startingVehicles[map];
  // Keep the original deterministic vehicle roll for existing seeds and entry routes.
  const hash = citySeed(`city-v3-assets|${seed ?? ''}`);
  const roll = citySeed(`${hash}|${chunk.x}|${chunk.z}|${chunk.entry ?? 'west'}|spawn-vehicle`);
  const draw = (Math.imul(roll, 1664525) + 1013904223) >>> 0;
  return draw < 0x100000000 / 10 ? 'aav7' : undefined;
}

export const escortVehicle = 'xm30';
export const checkpointEscortDelay = 10;

export const defenseEquipment = {
  playerVehicle: { kind: 'xm30', x: -657, z: 10, yaw: cityVehicleYaw, manualOnly: true },
  guardVehicle: { kind: 'xm30', x: -638, z: 0, yaw: cityVehicleYaw, manualOnly: false },
  mortars: [{ x: -635, z: 11 }, { x: -643, z: -14 }],
} as const;
