import type { Block } from './arena';

export const coverCellSize = 16;
type CoverGrid = ReadonlyMap<string, readonly Block[]>;
const maxNeighborhoods = 256;
const cacheNeighborhoods = import.meta.env.VITE_CPU_COVER_CACHE !== 'off';

// Reuse only the ordered list of static candidates. Scores, sight lines and
// reservations still depend on the current actor and are evaluated by callers.
export function coverNeighborhoods() {
  const grids = new WeakMap<CoverGrid, Map<string, readonly Block[]>>();
  return {
    candidates(grid: CoverGrid, x: number, z: number, reach: number) {
      const minX = Math.floor((x - reach) / coverCellSize), maxX = Math.floor((x + reach) / coverCellSize);
      const minZ = Math.floor((z - reach) / coverCellSize), maxZ = Math.floor((z + reach) / coverCellSize);
      const key = `${minX}:${minZ}:${maxX}:${maxZ}`;
      let cache = cacheNeighborhoods ? grids.get(grid) : undefined;
      if (cacheNeighborhoods && !cache) { cache = new Map(); grids.set(grid, cache); }
      const existing = cache?.get(key);
      if (existing) return existing;
      const found = new Set<Block>();
      for (let ix = minX; ix <= maxX; ix++) {
        for (let iz = minZ; iz <= maxZ; iz++) {
          const cell = grid.get(`${ix}:${iz}`);
          if (cell) for (const block of cell) found.add(block);
        }
      }
      if (!cache) return [...found];
      const candidates = Object.freeze([...found]);
      if (cache.size >= maxNeighborhoods) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
      cache.set(key, candidates);
      return candidates;
    },
    invalidate(grid: CoverGrid) { grids.delete(grid); },
  };
}
