import { cityTileSize, createCityPlan, worldTile, type TileCoordinate } from './city-plan';
import { cityGround } from './city-terrain';
import { bridgeHeight } from './city-bridge';
import { createPlannedGround } from './planned-ground';
import type { CityCheckpoint, CityChunk, UrbanLayout } from './cqb';
import { roadPoint } from './roads';

export function createPlannedCheckpoint(seed: string, chunk: CityChunk): UrbanLayout {
  const plan = createCityPlan(seed);
  const mainBridge = plan.bridges.find(bridge => bridge.id === 'bridge:17')!;
  const origin = worldTile({ x: mainBridge.b.x + 400, z: mainBridge.b.z });
  const core = { x: origin.x + chunk.x, z: origin.z + chunk.z };
  const districts = plan.coverage.map(({ x, z }) => ({ x: x - origin.x, z: z - origin.z }));
  const goal = districts.filter(tile => tile.z === 0 && tile.x > 0
    && origin.x + tile.x <= 4).sort((a, b) => b.x - a.x)[0] ?? { x: 0, z: 0 };
  return createPlannedGround(seed, plan, {
    core, radius: 0,
    prepare(layout) {
      layout.plannedCampaign = { districts, goal };
      placeMission(layout, chunk);
    },
  });
}

function placeMission(layout: UrbanLayout, chunk: CityChunk) {
  const waterY = layout.plannedGround!.waterY;
  const ground = (x: number, z: number) => Math.max(cityGround(layout.terrain!, x, z),
    bridgeHeight(layout.plannedGround!.bridges, x, z) ?? -Infinity);
  const onMissionLand = layout.plannedGround!.water.length ? connectedDryLand(ground, waterY) : () => true;
  const roadPositions = layout.roads.flatMap(road => {
    const count = Math.max(1, Math.ceil(road.w / 16));
    return Array.from({ length: count + 1 }, (_, index) => roadPoint(road, road.w * (index / count - .5)));
  });
  const isClear = (x: number, z: number) => Math.abs(x) <= 235 && Math.abs(z) <= 235
    && ground(x, z) > waterY && onMissionLand(x, z)
    && !layout.buildings.some(building => Math.abs(x - building.x) < building.w / 2 + 3
      && Math.abs(z - building.z) < building.d / 2 + 3);
  let clearGround: { x: number; z: number }[] | undefined;
  const outdoorGround = () => {
    if (clearGround) return clearGround;
    clearGround = [];
    for (let x = -232; x <= 232; x += 16) for (let z = -232; z <= 232; z += 16) {
      if (isClear(x, z)) clearGround.push({ x, z });
    }
    return clearGround;
  };
  const candidates = roadPositions.filter(p => isClear(p.x, p.z));
  if (candidates.length < 10) candidates.push(...outdoorGround());
  const entry = chunk.entry ?? 'west', along = chunk.entryAlong ?? 0;
  const entryPoint = entry === 'west' ? { x: -229, z: along } : entry === 'east' ? { x: 229, z: along }
    : entry === 'north' ? { x: along, z: -229 } : { x: along, z: 229 };
  const nearest = <T extends { x: number; z: number }>(points: readonly T[], goal: { x: number; z: number }) =>
    points.reduce<T | undefined>((best, p) => !best || Math.hypot(p.x - goal.x, p.z - goal.z)
      < Math.hypot(best.x - goal.x, best.z - goal.z) ? p : best, undefined);
  const pose = ({ x, z }: { x: number; z: number }) => ({ x, z, y: ground(x, z) });
  const ingress = nearest(candidates, entryPoint) ?? { x: 0, z: 0 };
  const enemy = nearest(candidates.filter(p => Math.hypot(p.x - ingress.x, p.z - ingress.z) >= 175),
    { x: -entryPoint.x, z: -entryPoint.z }) ?? { x: -ingress.x, z: -ingress.z };
  layout.spawn = pose(ingress);
  layout.squads = [{ ...ingress, team: 'friendly' }, { ...enemy, team: 'hostile' }];
  const sites = (layout.sites ?? []).filter(site => site.y > waterY
    && Math.abs(site.x) <= 235 && Math.abs(site.z) <= 235 && onMissionLand(site.x, site.z));
  const outdoorSite = (p: { x: number; z: number }) => ({ ...pose(p), floors: 1, cells: [{ ...p, w: 14, d: 14 }] });
  const interior = (p: { x: number; z: number }) => Math.abs(p.x) < 190 && Math.abs(p.z) < 190;
  const fallback = candidates.filter(interior).map(outdoorSite);
  const selected: CityCheckpoint[] = [];
  for (const [index, name] of (['A', 'B', 'C'] as const).entries()) {
    // Objectives remain fixed when a completed tile is revisited from another edge.
    const anchor = { x: 0, z: (index - 1) * 125 };
    const separated = (p: { x: number; z: number }) => selected.every(site => Math.hypot(p.x - site.x, p.z - site.z) >= 60);
    const point = nearest(sites.filter(separated), anchor) ?? nearest(fallback.filter(separated), anchor)
      // A river tile may carry many road samples on a single short approach.
      ?? nearest(outdoorGround().filter(p => separated(p)
        && [-7, 7].every(dx => [-7, 7].every(dz => isClear(p.x + dx, p.z + dz)))).map(outdoorSite), anchor);
    if (!point) throw new Error('City tile has no safe checkpoint at stage ' + name);
    selected.push({ ...point, name });
  }
  layout.checkpoints = selected;
  const campaign = layout.plannedCampaign!;
  if (chunk.x === campaign.goal.x && chunk.z === campaign.goal.z)
    campaign.arrival = pose(nearest(candidates, { x: 0, z: 0 }) ?? selected[1]);
}

function connectedDryLand(ground: (x: number, z: number) => number, waterY: number) {
  // Choose one connected land area for the mission so all entry directions share the same objectives.
  const step = 8, columns = Math.ceil(cityTileSize / step);
  const min = -(columns - 1) * step / 2;
  const dry = (x: number, z: number) => ground(x, z) > waterY;
  const labels = new Int32Array(columns * columns);
  const coordinate = (index: number) => ({ x: min + index % columns * step, z: min + Math.floor(index / columns) * step });
  const directions = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;
  let id = 0, largest = 0, main = 0;
  for (let start = 0; start < labels.length; start++) {
    const { x, z } = coordinate(start);
    if (labels[start] || !dry(x, z)) continue;
    labels[start] = ++id;
    const queue = [start];
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const current = queue[cursor], from = coordinate(current);
      for (const [dx, dz] of directions) {
        const column = current % columns + dx, row = Math.floor(current / columns) + dz;
        if (column < 0 || column >= columns || row < 0 || row >= columns) continue;
        const next = row * columns + column;
        if (labels[next] || !dry(from.x + dx * step, from.z + dz * step)
          || !dry(from.x + dx * step / 2, from.z + dz * step / 2)) continue;
        labels[next] = id;
        queue.push(next);
      }
    }
    if (queue.length > largest) { largest = queue.length; main = id; }
  }
  return (x: number, z: number) => {
    if (!main || !dry(x, z)) return false;
    const cx = Math.floor((x - min) / step), cz = Math.floor((z - min) / step);
    for (let row = Math.max(0, cz); row <= Math.min(columns - 1, cz + 1); row++)
      for (let col = Math.max(0, cx); col <= Math.min(columns - 1, cx + 1); col++) {
        if (labels[row * columns + col] !== main) continue;
        const next = coordinate(row * columns + col);
        if (dry((x + next.x) / 2, (z + next.z) / 2)) return true;
      }
    return false;
  };
}

export type PlannedCampaign = { districts: TileCoordinate[]; goal: TileCoordinate; arrival?: { x: number; y: number; z: number } };
