import { createBuilding, furnitureBlock, plannedBuildingAsset,
  type BuildingInstance, type FurnitureInstance } from './building-assets';
import { cityGround, citySeed, type CityTerrain } from './city-terrain';
import { cityPlanTile, cityTileSize, clipPlannedRoad, createCityPlan, inWorldBounds, samplePlannedHeight, tileBounds, worldTile,
  plannedBuildingWidth, type CityPlan, type TileCoordinate, type WorldBounds, type WorldPoint } from './city-plan';
import type { CitySite, CityWindow, Solid, UrbanLayout } from './cqb';
import { dressCityStreets } from './push-streets';
import { onRoad, roadOverlapsRect, type Road } from './roads';
import { cityStreetLamps, streetFootprint } from './street-layout';
import { seededRandom } from './terrain';
import { plannedBridgeSpans, type BridgeSpan } from './city-bridge';
import { urbanRoadSetback } from './urban-spacing';


export type PlannedGround = {
  worldSeed: string;
  fixedRegion?: import('./fixed-region').FixedRegion;
  water: WorldPoint[][];
  waterY: number;
  bridges: BridgeSpan[];
  roadSurface: Road[];
  detailBounds?: WorldBounds;
};


const roadStrip = (a: WorldPoint, b: WorldPoint, d: number, main = true): Road => ({
  x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, w: Math.hypot(b.x - a.x, b.z - a.z),
  d, angle: Math.atan2(a.z - b.z, b.x - a.x), main,
});

export function createPlannedGround(seed: string, plan: CityPlan = createCityPlan(seed), selection?: {
  core: TileCoordinate;
  radius: number;
  perimeterReserve?: number;
  detailBounds?: WorldBounds;
  approaches?: (roads: readonly Road[]) => readonly Road[];
  prepare(layout: UrbanLayout): void;
}): UrbanLayout {
  const mainBridge = plan.bridges.find(bridge => bridge.id === 'bridge:17') ?? plan.bridges[0];
  const core = selection?.core ?? worldTile({ x: mainBridge.b.x + 100, z: mainBridge.b.z });
  const radius = selection?.radius ?? 1;
  const corner = tileBounds({ x: core.x - radius, z: core.z - radius });
  const size = cityTileSize * (2 * radius + 1), half = size / 2;
  const worldOrigin = { x: corner.minX + half, z: corner.minZ + half };
  const bounds = { minX: corner.minX, minZ: corner.minZ, maxX: corner.minX + size, maxZ: corner.minZ + size };
  const local = (p: WorldPoint) => ({ x: p.x - worldOrigin.x, z: p.z - worldOrigin.z });
  const base = (x: number, z: number) => samplePlannedHeight(plan, { x: x + worldOrigin.x, z: z + worldOrigin.z });
  const roads: Road[] = [], roadSurface: Road[] = [], bridges: BridgeSpan[] = [];
  for (const planned of plan.roads) {
    const clipped = clipPlannedRoad(planned, bounds);
    if (!clipped) continue;
    const a = local(clipped.a), b = local(clipped.b);
    const road = roadStrip(a, b, clipped.width, clipped.kind === 'highway' || clipped.kind === 'arterial');
    roads.push(road);
    if (!clipped.bridgeId) {
      // Extend the pavement to the junction so rotated strips meet across their full width.
      roadSurface.push({ ...road, w: road.w + road.d });
      continue;
    }
    const bridge = plan.bridges.find(item => item.id === clipped.bridgeId)!;
    bridges.push(...plannedBridgeSpans(bridge, clipped, worldOrigin, point => samplePlannedHeight(plan, point)));
  }
  const approaches = selection?.approaches?.(roads) ?? [];
  roads.push(...approaches);
  roadSurface.push(...approaches);

  const blocks = plan.blocks.filter(block => block.lots.length && block.outline.some(p =>
    p.x > bounds.minX - 50 && p.x < bounds.maxX + 50 && p.z > bounds.minZ - 50 && p.z < bounds.maxZ + 50));
  const buildings: UrbanLayout['buildings'][number][] = [], solids: Solid[] = [], windows: CityWindow[] = [];
  const stairs: UrbanLayout['stairs'][number][] = [], sites: CitySite[] = [];
  const architecture: BuildingInstance[] = [], interiors: FurnitureInstance[] = [];
  const pads = new Map<string, { x: number; z: number; y: number }[]>();
  const padKey = (x: number, z: number) => Math.floor(x / 20) + ':' + Math.floor(z / 20);
  const roadsByCell = new Map<string, Road[]>();
  for (const road of roads) {
    const radius = Math.hypot(road.w, road.d) / 2 + 11;
    for (let iz = Math.floor((road.z - radius) / 20); iz <= Math.floor((road.z + radius) / 20); iz++)
      for (let ix = Math.floor((road.x - radius) / 20); ix <= Math.floor((road.x + radius) / 20); ix++) {
        const key = ix + ':' + iz;
        const entries = roadsByCell.get(key) ?? [];
        if (!entries.length) roadsByCell.set(key, entries);
        entries.push(road);
      }
  }
  for (const block of blocks) for (const lot of block.lots) {
    const { x, z } = local(lot.site);
    if (selection?.detailBounds && !inWorldBounds(selection.detailBounds, { x, z })) continue;
    const lotEdge = half - (selection?.perimeterReserve ?? 0);
    if (Math.abs(x) >= lotEdge || Math.abs(z) >= lotEdge) continue;
    const cells = lot.cells.map(cell => ({ ...cell, ...local(cell) }));
    if (cells.some(cell => roadsByCell.get(padKey(cell.x, cell.z))?.some(road => roadOverlapsRect(road,
      { ...cell, w: plannedBuildingWidth, d: plannedBuildingWidth }, urbanRoadSetback)))) continue;
    const buildingSeed = seed + '|planned|' + lot.id;
    const asset = plannedBuildingAsset(lot.asset, lot.floors, buildingSeed);
    const y = base(x, z);
    const frontage = local(lot.frontage);
    createBuilding(asset, cells, y, frontage.z, buildingSeed, { solids, buildings, windows, stairs, sites, architecture, interiors }, cells, frontage);
    for (const { x, z } of cells) for (const dx of [-8, 0, 8]) for (const dz of [-8, 0, 8]) {
      const key = padKey(x + dx, z + dz);
      const entries = pads.get(key) ?? [];
      if (!entries.length) pads.set(key, entries);
      if (!entries.some(pad => pad.x === x && pad.z === z)) entries.push({ x, z, y });
    }
  }
  const step = 2.5, columns = size / step + 1, heights: number[] = [];
  for (let iz = 0; iz < columns; iz++) for (let ix = 0; ix < columns; ix++) {
    const x = ix * step - half, z = iz * step - half;
    const y = base(x, z);
    const seamX = (x + worldOrigin.x) / cityTileSize;
    const seamZ = (z + worldOrigin.z) / cityTileSize;
    const seamDistance = Math.min(Math.abs(seamX - Math.round(seamX)), Math.abs(seamZ - Math.round(seamZ))) * cityTileSize;
    const seamWeight = Math.min(1, seamDistance / 1.2);
    let weight = 0, height = y;
    for (const pad of pads.get(padKey(x, z)) ?? []) {
      const influence = seamWeight * Math.max(0, Math.min(1, (8 - Math.max(Math.abs(pad.x - x), Math.abs(pad.z - z))) / 3));
      if (influence <= weight) continue;
      weight = influence;
      height = y + (pad.y - y) * influence;
    }
    heights.push(height);
  }
  const terrain: CityTerrain = { columns, step, heights };
  const start = local(mainBridge.b);
  const spawn = { x: start.x + 14, z: start.z, y: cityGround(terrain, start.x + 14, start.z) };
  const water: WorldPoint[][] = [];
  for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) {
    const tile = cityPlanTile(plan, { x: core.x + dx, z: core.z + dz });
    if (tile.waterOutline.length) water.push(tile.waterOutline.map(local));
  }
  const layout: UrbanLayout = {
    seed, size: { length: size, width: size, road: 8 }, worldOrigin, theme: 'desert', terrain,
    plannedGround: { worldSeed: plan.seed, water, waterY: plan.river.waterY, bridges, roadSurface, detailBounds: selection?.detailBounds },
    spawn, architecture, interiors, buildings, solids, windows, stairs, sites, roads, plazas: [], squads: [], wrecks: [],
    blocks: [...solids.filter(item => !item.visualOnly), ...interiors.flatMap(prop => furnitureBlock(prop) ?? [])],
  };
  selection?.prepare(layout);
  const props = dressCityStreets({ ...layout, roads: roads.filter(road => !bridges.some(span => onRoad(span.road, road.x, road.z))) },
    layout, [], seededRandom(citySeed(seed + '|planned|streets')),
    { start: selection?.detailBounds?.minX ?? -half, end: selection?.detailBounds?.maxX ?? half,
      minZ: selection?.detailBounds?.minZ ?? -half, maxZ: selection?.detailBounds?.maxZ ?? half, point: layout.checkpoints?.[0] ?? start,
      spawns: layout.push ? [...layout.push.entries, ...layout.push.enemySpawns.flat()]
        : [layout.spawn, ...layout.squads, ...(layout.plannedCampaign?.arrival ? [layout.plannedCampaign.arrival] : [])],
      ground: (x, z) => cityGround(terrain, x, z) });
  layout.streetProps = [...props, ...cityStreetLamps(layout, props)];
  for (const prop of props) if (prop.solid) {
    const rect = streetFootprint(prop);
    layout.blocks.push({ ...prop, y: prop.y + prop.height / 2, base: prop.y, width: rect.w, depth: rect.d, kind: 'rock' });
  }
  for (const side of [-1, 1]) layout.blocks.push(
    { x: side * (half + .5), z: 0, y: 32, width: 1, depth: size + 2, height: 100, kind: 'boundary' },
    { x: 0, z: side * (half + .5), y: 32, width: size, depth: 1, height: 100, kind: 'boundary' },
  );
  return layout;
}
