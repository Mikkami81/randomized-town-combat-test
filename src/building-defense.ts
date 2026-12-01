import type { Arena, Block } from './arena';
import { markCoverSlots } from './building-navigation';
import { insideCheckpoint } from './checkpoint';
import type { CitySite } from './cqb';
import type { NavPoint } from './cqb-navigation';
import { Vector3 } from 'three';
import { exposedCoverThreat } from './cover-safety';
import { tacticalCoverHeight } from './cover';

export const buildingPostRank = (kind: Block['holdCover']) =>
  kind === 'roof' ? 0 : kind === 'window' ? 1 : kind === 'door' ? 2 : 3;
export const buildingWatchTime = 30;

export type BuildingPost = { point: NavPoint; block: Block; rank: number; distance: number; seesEnemy: boolean };

export function buildingDefensePosts(arena: Arena, position: NavPoint, building: CitySite,
  threat: NavPoint | undefined, previous: NavPoint | undefined, occupied: (point: NavPoint) => boolean,
  threats: readonly NavPoint[] = threat ? [threat] : []) {
  const sites: BuildingPost[] = [];
  const span = (a: NavPoint, b: NavPoint) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const ray = new Vector3();
  for (const block of arena.nearbyCover(position.x, position.z, 28)) {
    if (!block.holdCover && !block.furnitureCover && block.kind !== 'fence') continue;
    const base = block.walkLevel ?? block.base ?? building.y;
    for (const { nx, nz, offset } of block.coverSlots ?? markCoverSlots(block)) {
      const depth = (nx ? block.width : block.depth) / 2 + .65;
      const along = (nx ? block.depth : block.width) / 2;
      const offsets = block.holdCover === 'door' ? [-along - .2, along + .2] : [offset];
      for (const side of offsets) {
        const x = block.x + nx * depth - nz * side, z = block.z + nz * depth + nx * side;
        const y = arena.surfaceHeight(x, z, base + .4);
        const point = { x, y, z };
        const distance = span(position, point);
        if (!insideCheckpoint(building, point) || Math.abs(y - base) > .27 || distance > 28
          || previous && span(previous, point) < 1.5 || occupied(point) || !arena.canOccupy(x, y + .06, z)) continue;
        const height = block.y + block.height / 2 - y;
        if (exposedCoverThreat(arena, point, tacticalCoverHeight(height), threats)) continue;
        const eye = { x, y: y + 1.4, z };
        let seesEnemy = false;
        if (threat) {
          const reach = ray.subVectors(threat, eye).length();
          seesEnemy = reach > .05 && arena.shotDistance(eye, ray.multiplyScalar(1 / reach), reach - .025) === null;
        }
        if (!seesEnemy && block.holdCover === 'door'
          && arena.shotDistance(eye, ray.set(-nx, 0, -nz), 2.5) !== null) continue;
        if (!sites.some(site => span(site.point, point) < .6))
          sites.push({ point, block, distance, rank: buildingPostRank(block.holdCover), seesEnemy });
      }
    }
  }
  return sites.sort((a, b) => Number(b.seesEnemy) - Number(a.seesEnemy) || a.rank - b.rank || a.distance - b.distance);
}
