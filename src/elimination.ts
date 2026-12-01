import { CheckpointRound, checkpointTimes } from './checkpoint';
import { createCityPlan } from './city-plan';
import { cityGround } from './city-terrain';
import { createPlannedGround } from './planned-ground';
import type { CityCheckpoint, CitySite } from './cqb';
import type { NavPoint } from './cqb-navigation';
import { roadPoint, type Road } from './roads';

export const eliminationRules = { capture: checkpointTimes.capture, reinforcementDelay: 10, squads: 16 } as const;
export type EliminationLayout = { friendly: NavPoint[]; hostile: { spawn: NavPoint; station: CitySite }[] };

export class EliminationRound extends CheckpointRound {
  override step(dt: number, friendly: boolean, hostile: boolean) {
    if (this.phase === 'clear') return 0;
    this.progress = friendly ? this.progress + (hostile ? 0 : dt) : 0;
    if (this.progress >= eliminationRules.capture - 1e-6) {
      this.index = this.points.length;
      this.phase = 'clear';
    }
    return 0;
  }
}

const perimeter = Array.from({ length: eliminationRules.squads }, (_, index) => {
  const angle = index * Math.PI * 2 / eliminationRules.squads;
  const x = Math.cos(angle), z = Math.sin(angle);
  const radius = 711 / Math.max(Math.abs(x), Math.abs(z));
  return { x: x * radius, z: z * radius };
});

export function eliminationApproaches(roads: readonly Road[]) {
  const junctions = roads.filter(road => road.w >= 18 && road.d >= 4)
    .flatMap(road => [roadPoint(road, -road.w / 2), roadPoint(road, road.w / 2)])
    .filter(point => Math.max(Math.abs(point.x), Math.abs(point.z)) < 685);
  return perimeter.flatMap(from => {
    const distance = (point: { x: number; z: number }) => Math.hypot(point.x - from.x, point.z - from.z);
    const to = junctions.reduce<(typeof junctions)[number] | undefined>((best, point) =>
      !best || distance(point) < distance(best) ? point : best, undefined);
    if (!to) return [];
    return [{ x: (from.x + to.x) / 2, z: (from.z + to.z) / 2, w: distance(to), d: 10.5,
      angle: Math.atan2(from.z - to.z, to.x - from.x), main: true }];
  });
}

export function createEliminationLayout(seed: string, plan = createCityPlan(seed)) {
  return createPlannedGround(seed, plan, {
    core: { x: 1, z: 0 }, radius: 1, perimeterReserve: 76, approaches: eliminationApproaches,
    prepare(layout) {
      const y = (x: number, z: number) => cityGround(layout.terrain!, x, z);
      const pose = (x: number, z: number) => ({ x, z, y: y(x, z) });
      const distance = (point: NavPoint) => Math.hypot(point.x, point.z);
      const roads = layout.roads.filter(road => road.main && road.w > 20)
        .map(road => ({ ...roadPoint(road, 0), road }))
        .map(p => ({ ...p, y: y(p.x, p.z) })).filter(p => p.y > 1).sort((a, b) => distance(a) - distance(b));
      const center = roads[0];
      if (!center) throw new Error('歼灭地图缺少可用的中央道路');
      const point: CityCheckpoint = { x: center.x, y: center.y, z: center.z, name: 'A', floors: 1,
        cells: [{ x: center.x, z: center.z, w: 28, d: 28 }] };
      const friendly = perimeter.map(({ x, z }) => pose(x, z));
      const sites = (layout.sites ?? []).filter(site => site.y > 1 && Math.hypot(site.x - point.x, site.z - point.z) <= 155);
      const assigned = new Set<CitySite>();
      const hostile = Array.from({ length: eliminationRules.squads }, (_, index) => {
        const angle = index * Math.PI * 2 / eliminationRules.squads;
        const x = point.x + Math.cos(angle) * 78, z = point.z + Math.sin(angle) * 78;
        const station = sites.filter(site => !assigned.has(site)).reduce<CitySite | undefined>((best, site) =>
          !best || Math.hypot(site.x - x, site.z - z) < Math.hypot(best.x - x, best.z - z) ? site : best, undefined);
        if (station) assigned.add(station);
        return { spawn: pose(x, z), station: station ?? point };
      });
      layout.checkpoints = [point];
      layout.elimination = { friendly, hostile };
      layout.spawn = pose(friendly[0].x + 10, friendly[0].z);
      layout.squads = [...friendly.map(p => ({ ...p, team: 'friendly' as const })),
        ...hostile.map(({ spawn }) => ({ ...spawn, team: 'hostile' as const }))];
    },
  });
}
