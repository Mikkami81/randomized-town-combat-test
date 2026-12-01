import { onRoad, type Road } from './roads';

type RoadLookup = (x: number, z: number, inset?: number, mainOnly?: boolean) => boolean;
const indexes = new WeakMap<readonly Road[], RoadLookup>();
const indexRoads = import.meta.env.VITE_CPU_ROAD_INDEX !== 'off';

// Generated road lists are immutable snapshots. A replaced layout list gets a
// new index, while callers that share an unchanged list also share its index.
export function roadLookupFor(roads: readonly Road[], cellSize = 32): RoadLookup {
  const existing = cellSize === 32 ? indexes.get(roads) : undefined;
  if (existing) return existing;
  const columns = new Map<number, Map<number, Road[]>>();
  for (const road of indexRoads ? roads : []) {
    const c = Math.abs(Math.cos(road.angle ?? 0)), s = Math.abs(Math.sin(road.angle ?? 0));
    const halfX = (road.w * c + road.d * s) / 2;
    const halfZ = (road.w * s + road.d * c) / 2;
    // Conservative envelope at floating-point and cell boundaries.
    const pad = Number.EPSILON * 16 * (1 + Math.abs(road.x) + Math.abs(road.z) + halfX + halfZ);
    const maxX = Math.floor((road.x + halfX + pad) / cellSize);
    const maxZ = Math.floor((road.z + halfZ + pad) / cellSize);
    for (let x = Math.floor((road.x - halfX - pad) / cellSize); x <= maxX; x++) {
      let column = columns.get(x);
      if (!column) { column = new Map(); columns.set(x, column); }
      for (let z = Math.floor((road.z - halfZ - pad) / cellSize); z <= maxZ; z++) {
        const bucket = column.get(z);
        if (bucket) bucket.push(road);
        else column.set(z, [road]);
      }
    }
  }
  const lookup: RoadLookup = (x, z, inset = 0, mainOnly = false) => {
    // Negative inset expands a road beyond its indexed envelope.
    const bucket = !indexRoads || inset < 0 ? roads : columns.get(Math.floor(x / cellSize))?.get(Math.floor(z / cellSize));
    if (!bucket) return false;
    for (const road of bucket) {
      if ((!mainOnly || road.main) && onRoad(road, x, z, inset)) return true;
    }
    return false;
  };
  if (cellSize === 32) indexes.set(roads, lookup);
  return lookup;
}
