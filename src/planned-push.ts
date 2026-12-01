import { cityGround } from './city-terrain';
import { createCityPlan, worldTile } from './city-plan';
import type { CityCheckpoint, UrbanLayout } from './cqb';
import { createPlannedGround } from './planned-ground';
import { pushDistrictBounds, pushRules } from './push';
import { roadPoint } from './roads';
import { fixedRegionSeed } from './config';

export function createPlannedPush(seed: string, plan = createCityPlan(seed)): UrbanLayout {
  const bridge = plan.bridges.find(bridge => bridge.id === 'bridge:17')!;
  const core = worldTile({ x: bridge.b.x + 950, z: bridge.b.z });
  const margin = 65;
  const halfX = pushRules.columns * pushRules.chunk / 2 + margin;
  const halfZ = pushRules.rows * pushRules.chunk / 2 + margin;
  const detailBounds = plan.seed === fixedRegionSeed ? { minX: -halfX, maxX: halfX, minZ: -halfZ, maxZ: halfZ } : undefined;
  return createPlannedGround(seed, plan, { core, radius: 1, detailBounds, prepare: placeMission });
}

function placeMission(layout: UrbanLayout) {
  const points: CityCheckpoint[] = [];
  const push: NonNullable<UrbanLayout['push']> = { loaded: [], entries: [], enemySpawns: [], previews: [] };
  const candidates = layout.roads.flatMap(road => {
    const samples = Math.ceil(road.w / 12);
    return Array.from({ length: samples + 1 }, (_, index) => ({
      ...roadPoint(road, road.w * (index / samples - .5)), major: !!road.main, width: road.d,
    }));
  }).filter(candidate => !layout.buildings.some(building =>
    Math.abs(candidate.x - building.x) < building.w / 2 + 1.5 && Math.abs(candidate.z - building.z) < building.d / 2 + 1.5));
  const pose = ({ x, z }: { x: number; z: number }) => ({ x, z, y: cityGround(layout.terrain!, x, z) });
  for (let index = 0; index < pushRules.stages; index++) {
    const { minX, maxX, minZ, maxZ } = pushDistrictBounds(index);
    const local = candidates.filter(p => p.x > minX + 14 && p.x < maxX - 14 && p.z > minZ + 14 && p.z < maxZ - 14);
    const choose = (x: number, z: number, extra: (candidate: (typeof local)[number]) => number) =>
      local.reduce<(typeof local)[number] | undefined>((best, candidate) => {
        const score = (p: (typeof local)[number]) => Math.hypot(p.x - x, p.z - z) + extra(p);
        return !best || score(candidate) < score(best) ? candidate : best;
      }, undefined);
    const x = (minX + maxX) / 2, z = (minZ + maxZ) / 2;
    const site = choose(x, z, p => p.major ? 0 : 100);
    if (!site) throw new Error('Shared city has no road in PUSH district ' + index);
    const point = pose(site);
    points.push({ ...point, name: 'ABCDEF'[index] as CityCheckpoint['name'], floors: 1,
      cells: [{ x: point.x, z: point.z, w: 30, d: 30 }] });
    const previous = points[index - 1];
    const approachX = previous && previous.x > maxX ? maxX - 32 : minX + 32;
    const approachZ = previous && previous.z < minZ ? minZ + 32 : z;
    const entry = choose(approachX, approachZ, p => (p.width >= 7 ? 0 : 120)
      + (Math.hypot(p.x - point.x, p.z - point.z) < 65 ? 100 : 0)) ?? site;
    push.entries.push(pose(entry));
    push.enemySpawns.push([-1, 1].map(side => pose(choose(x + 75, z + side * 105, p =>
      (p.major ? 70 : 0) + (Math.hypot(p.x - point.x, p.z - point.z) < 75 ? 100 : 0)
      + (Math.hypot(p.x - entry.x, p.z - entry.z) < 95 ? 130 : 0)) ?? site)));
    push.loaded.push(index);
  }
  layout.push = push;
  layout.spawn = push.entries[0];
  layout.checkpoints = points;
}
