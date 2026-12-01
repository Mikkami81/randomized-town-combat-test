import { citySeed, naturalCityHeight } from './city-terrain';
import { buildingCatalogue, buildingGrid, type BuildingAsset } from './building-assets';
import { cityRoadWidths, nearestRoadPoint, roadDistance, roadOverlapsRect, type Road } from './roads';
import { seededRandom } from './terrain';
import { urbanRoadSetback } from './urban-spacing';
import { fixedRegionSeed } from './config';

export const cityPlanVersion = 1;
export const cityTileSize = 500;
export type WorldPoint = { x: number; z: number };
export type WorldBounds = { minX: number; minZ: number; maxX: number; maxZ: number };
export const inWorldBounds = (bounds: WorldBounds, point: WorldPoint) =>
  point.x >= bounds.minX && point.x < bounds.maxX && point.z >= bounds.minZ && point.z < bounds.maxZ;
export type TileCoordinate = { x: number; z: number };
export type DistrictTheme = 'old-town' | 'residential' | 'commercial' | 'industrial' | 'suburban' | 'agriculture' | 'riverbank';
export type RoadClass = 'highway' | 'arterial' | 'street' | 'alley' | 'rural';
export type PlannedRoad = { id: string; a: WorldPoint; b: WorldPoint; kind: RoadClass; width: number; bridgeId?: string };
export const plannedBuildingWidth = 10.6;
export type PlannedCell = WorldPoint & { ix: number; iz: number };
export type PlannedLot = { id: string; outline: WorldPoint[]; frontage: WorldPoint; site: WorldPoint;
  floors: number; asset: string; cells: PlannedCell[] };
export type PlannedBlock = { id: string; outline: WorldPoint[]; theme: DistrictTheme; lots: PlannedLot[] };
export type PlannedBridge = { id: string; roadId: string; a: WorldPoint; b: WorldPoint; deckY: number };
export type PlannedRiver = { centerline: WorldPoint[]; outline: WorldPoint[]; waterY: number };
export type CityPlan = {
  seed: string;
  version: number;
  terrainSeed: number;
  coverage: TileCoordinate[];
  bounds: WorldBounds;
  river: PlannedRiver;
  roads: PlannedRoad[];
  bridges: PlannedBridge[];
  blocks: PlannedBlock[];
};

function insideDistrict(x: number, z: number) {
  // An irregular river city bounded by the northern distributor, eastern bypass and southern outskirts.
  const outline = [[-2460, -2380], [320, -2800], [3710, -2360], [4000, 360], [3060, 2440], [610, 2840], [-2050, 2030]];
  return outline.every(([ax, az], i) => {
    const [bx, bz] = outline[(i + 1) % outline.length];
    return (bx - ax) * (z - az) - (bz - az) * (x - ax) >= 0;
  });
}

const widths: Record<RoadClass, number> = {
  highway: 20, arterial: 10.5, street: cityRoadWidths.side, alley: cityRoadWidths.alley, rural: 6,
};
const pick = (seed: string, key: string) => seededRandom(citySeed(seed + '|' + key));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const interpolate = (a: WorldPoint, b: WorldPoint, t: number): WorldPoint => ({
  x: mix(a.x, b.x, t), z: mix(a.z, b.z, t),
});
const plannedThemes = { 'old-town': 'courtyard', residential: 'residential', commercial: 'market',
  industrial: 'selfbuilt', suburban: 'selfbuilt' } as const;
type UrbanTheme = keyof typeof plannedThemes;
const lotAssets = Object.fromEntries(Object.values(plannedThemes).map(theme => [theme, buildingCatalogue.filter(asset =>
  asset.theme === theme && (asset.use === 'home' || asset.use === 'shop') && asset.footprint.length <= 4)]));

function fitsStreetBlock(outline: WorldPoint[], x: number, z: number, roads: Road[]) {
  const half = plannedBuildingWidth / 2;
  const tile = tileBounds(worldTile({ x, z }));
  // Checkpoint campaign transitions use the outer five metres as a walkable approach.
  if (Math.min(x - tile.minX, tile.maxX - x, z - tile.minZ, tile.maxZ - z) < 10.8) return false;
  // The minimum signed distance over all four corners of the axis-aligned building.
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length], dx = b.x - a.x, dz = b.z - a.z;
    if (dx * (z - a.z) - dz * (x - a.x) < half * (Math.abs(dx) + Math.abs(dz))) return false;
  }
  return !roads.some(road => roadOverlapsRect(road, { x, z, w: plannedBuildingWidth, d: plannedBuildingWidth }, urbanRoadSetback));
}

const civicUses = ['mosque', 'police', 'government', 'mall'] as const;
const civicAssets = civicUses.map(use => buildingCatalogue.filter(asset => asset.use === use));

function blockLots(id: string, outline: WorldPoint[], roads: Road[], theme: UrbanTheme, random: () => number,
  landmark?: (typeof civicUses)[number]): PlannedLot[] {
  const pitch = 13, key = (ix: number, iz: number) => ix + ':' + iz;
  const minX = Math.floor(Math.min(...outline.map(p => p.x)) * 4) / 4, maxX = Math.max(...outline.map(p => p.x));
  const minZ = Math.floor(Math.min(...outline.map(p => p.z)) * 4) / 4, maxZ = Math.max(...outline.map(p => p.z));
  const curbDistance = (x: number, z: number) => Math.min(...roads.map(road => roadDistance(road, x, z)));
  let grid: PlannedCell[] = [], bestScore = -Infinity;
  for (const offsetZ of [0, 3.25, 6.5, 9.75]) for (const offsetX of [0, 3.25, 6.5, 9.75]) {
    const candidates: PlannedCell[] = [];
    let score = 0;
    for (let iz = 0, z = minZ + offsetZ; z < maxZ; iz++, z += pitch) {
      for (let ix = 0, x = minX + offsetX; x < maxX; ix++, x += pitch) {
        if (!fitsStreetBlock(outline, x, z, roads)) continue;
        candidates.push({ ix, iz, x, z });
        score += 1 + Math.max(0, 8 - curbDistance(x, z)) * .12;
      }
    }
    if (score > bestScore) { grid = candidates; bestScore = score; }
  }
  const free = new Map(grid.map(cell => [key(cell.ix, cell.iz), cell]));
  const lots: PlannedLot[] = [];
  const catalogue = lotAssets[plannedThemes[theme]];
  let publicAssets = landmark === undefined ? [] : civicAssets[civicUses.indexOf(landmark)];
  const pack = (asset: BuildingAsset, anchor: PlannedCell) => {
    const width = 1 + Math.max(...asset.footprint.map(([ix]) => ix));
    const depth = 1 + Math.max(...asset.footprint.map(([, iz]) => iz));
    const reserved: string[] = [];
    for (let iz = 0; iz < depth; iz++) for (let ix = 0; ix < width; ix++) {
      const slot = key(anchor.ix + ix, anchor.iz + iz);
      if (!free.has(slot)) return undefined;
      reserved.push(slot);
    }
    const cells = asset.footprint.map(([ix, iz]) => ({ ix, iz,
      x: anchor.x + (width - 1) * (pitch - buildingGrid) / 2 + ix * buildingGrid,
      z: anchor.z + (depth - 1) * (pitch - buildingGrid) / 2 + iz * buildingGrid }));
    const site = { x: (cells[0].x + Math.max(...cells.map(cell => cell.x))) / 2,
      z: (cells[0].z + Math.max(...cells.map(cell => cell.z))) / 2 };
    const tile = worldTile(site);
    if (cells.some(cell => {
      const location = worldTile(cell);
      return location.x !== tile.x || location.z !== tile.z || !fitsStreetBlock(outline, cell.x, cell.z, roads);
    })) return undefined;
    return { cells, site, reserved };
  };
  for (const anchor of grid) {
    if (!free.has(key(anchor.ix, anchor.iz))) continue;
    const roll = random(), desired = roll < .28 ? 4 : roll < .57 ? 3 : roll < .88 ? 2 : 1;
    const local = catalogue.filter(asset => asset.footprint.length <= desired)
      .map(asset => ({ asset, priority: asset.footprint.length + random() }))
      .sort((a, b) => b.priority - a.priority);
    const candidates = [...publicAssets.map(asset => ({ asset })), ...local];
    for (const { asset } of candidates) {
      const shape = pack(asset, anchor);
      if (!shape) continue;
      const { cells, site, reserved } = shape;
      for (const slot of reserved) free.delete(slot);
      const bounds = { l: Math.min(...cells.map(cell => cell.x)) - 5, r: Math.max(...cells.map(cell => cell.x)) + 5,
        n: Math.min(...cells.map(cell => cell.z)) - 5, s: Math.max(...cells.map(cell => cell.z)) + 5 };
      const publicBuilding = publicAssets.includes(asset);
      const midrise = !publicBuilding && theme === 'commercial' && random() < .14;
      if (publicBuilding) publicAssets = [];
      lots.push({ id: id + ':' + anchor.iz + ':' + anchor.ix, cells, site, frontage: nearestRoadPoint(roads, site.x, site.z), asset: asset.id,
        floors: midrise ? 4 + Math.floor(random() * 3) : asset.levels,
        outline: [{ x: bounds.l, z: bounds.n }, { x: bounds.r, z: bounds.n },
          { x: bounds.r, z: bounds.s }, { x: bounds.l, z: bounds.s }] });
      break;
    }
  }
  return lots;
}

export function worldTile(point: WorldPoint): TileCoordinate {
  return { x: Math.floor(point.x / cityTileSize), z: Math.floor(point.z / cityTileSize) };
}

export function tileBounds(tile: TileCoordinate): WorldBounds {
  return { minX: tile.x * cityTileSize, minZ: tile.z * cityTileSize,
    maxX: (tile.x + 1) * cityTileSize, maxZ: (tile.z + 1) * cityTileSize };
}

export function samplePlannedHeight(plan: Pick<CityPlan, 'terrainSeed' | 'river'>, point: WorldPoint) {
  const samples = plan.river.centerline;
  const index = Math.max(0, Math.min(samples.length - 2, Math.floor((point.z - samples[0].z) / 25)));
  const t = Math.max(0, Math.min(1, (point.z - samples[index].z) / 25));
  const left = mix(plan.river.outline[index].x, plan.river.outline[index + 1].x, t);
  const right = mix(plan.river.outline[2 * samples.length - 1 - index].x,
    plan.river.outline[2 * samples.length - 2 - index].x, t);
  const distance = Math.max(left - point.x, point.x - right);
  const bank = Math.max(0, Math.min(1, (distance + 15) / 42));
  const natural = naturalCityHeight(plan.terrainSeed, point.x, point.z);
  return mix(plan.river.waterY - 4, natural + 1, bank * bank * (3 - 2 * bank));
}

export function createCityPlan(seed: string): CityPlan {
  const fixed = seed === fixedRegionSeed;
  const key = 'city-plan-' + cityPlanVersion + '|' + seed;
  const terrainSeed = citySeed(key);
  const shape = pick(key, 'shape');
  const bendZ = -280 + shape() * 580, bendDepth = 420 + shape() * 250;
  const bankX = -1700 + shape() * 165, riverWidth = 185 + shape() * 45;
  const center = (z: number) => fixed
    ? -1570 + 620 * Math.exp(-(((z + 520) / 510) ** 2)) - 1010 * Math.exp(-(((z + 1790) / 810) ** 2))
      + 125 * Math.sin(z / 570) - .16 * Math.max(0, -z - 1400)
    : bankX + bendDepth * Math.exp(-(((z - bendZ) / 610) ** 2))
    + 110 * Math.sin(z / 790 + 0.85);
  const halfWidth = (z: number) => fixed ? 103 + 29 * Math.sin(z / 520) + 11 * Math.cos(z / 280)
    : riverWidth / 2 + 24 * Math.sin(z / 460);
  const leftBank = (z: number) => center(z) - halfWidth(z);
  const rightBank = (z: number) => center(z) + halfWidth(z);
  const riverLimit = fixed ? 3500 : 2500;
  const riverZ = Array.from({ length: riverLimit * 2 / 25 + 1 }, (_, i) => -riverLimit + i * 25);
  const river: PlannedRiver = {
    centerline: riverZ.map(z => ({ x: center(z), z })),
    outline: [...riverZ.map(z => ({ x: leftBank(z), z })), ...[...riverZ].reverse().map(z => ({ x: rightBank(z), z }))],
    waterY: 0,
  };
  const coverage: TileCoordinate[] = [];
  for (let z = -7; z < 7; z++) for (let x = -7; x < 9; x++) {
    if (fixed ? insideDistrict((x + .5) * cityTileSize, (z + .5) * cityTileSize)
      : z >= -5 && z < 5 && x >= -5 && x < 7 && ((x - 0.4) / 6.2) ** 2 + ((z + 0.5) / 5.0) ** 2 < 1) coverage.push({ x, z });
  }
  const bounds = fixed ? { minX: -3500, minZ: -3500, maxX: 4500, maxZ: 3500 }
    : { minX: -2500, minZ: -2500, maxX: 3500, maxZ: 2500 };
  const roads: PlannedRoad[] = [], blocks: PlannedBlock[] = [], bridges: PlannedBridge[] = [];
  const addRoad = (id: string, a: WorldPoint, b: WorldPoint, kind: RoadClass, bridgeId?: string) => {
    roads.push({ id, a, b, kind, width: widths[kind], bridgeId });
  };
  const columns = fixed ? 43 : 36, rows = fixed ? 43 : 36;
  const node = (i: number, j: number): WorldPoint => {
    const u = i / columns, v = j / rows;
    const random = pick(key, 'junction|' + i + '|' + j);
    const z = mix(fixed ? -2680 : -1970, fixed ? 2720 : 2070, v) + 118 * Math.sin(u * 5.8 + v * 4)
      + (fixed ? 215 * (1 - u) * Math.sin(v * 7.2 + u * 3.4) + 155 * u * Math.sin(v * Math.PI) : 0)
      + (random() - 0.5) * (28 - 17 * u);
    const riverOffset = rightBank(z) + 100 - (-1470);
    const edge = (fixed ? 4020 : 3020) - (fixed ? 780 : 450) * (Math.abs(v - 0.48) * 2) ** 1.7;
    const x = (mix(-1470, edge, u) + riverOffset * (1 - u) ** 3) + (random() - 0.5) * 14;
    return { x, z };
  };
  const nodes = Array.from({ length: rows + 1 }, (_, j) => Array.from({ length: columns + 1 }, (_, i) => node(i, j)));
  // Build roads and lots against the same junctions. Retain the irregular edge of the built-up area.
  const urban = (i: number, j: number) => {
    if (i < 0 || i >= columns || j < 0 || j >= rows) return false;
    if (fixed) return insideDistrict((nodes[j][i].x + nodes[j + 1][i + 1].x) / 2,
      (nodes[j][i].z + nodes[j + 1][i + 1].z) / 2);
    const u = i / columns, v = j / rows;
    return i >= 0 && i < columns && j >= 0 && j < rows
      && v >= (u > .78 ? .09 : 0) && v <= (u < .17 ? .82 : .98)
      && u <= .94 + .08 * Math.sin(v * 8);
  };
  const eastWest = (j: number): RoadClass => j === 17 ? 'highway' : j % 8 === 1 ? 'arterial' : j % 2 ? 'street' : 'alley';
  const northSouth = (i: number): RoadClass => i % 9 === 0 ? 'arterial' : i % 2 ? 'street' : 'alley';
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= columns; i++) {
    if (urban(i, j) || urban(i, j - 1)) addRoad('e:' + i + ':' + j, nodes[j][i], nodes[j][i + 1], eastWest(j));
    if (urban(i, j) || urban(i - 1, j)) addRoad('n:' + i + ':' + j, nodes[j][i], nodes[j + 1][i], northSouth(i));
    if (!urban(i, j)) continue;
    const random = pick(key, 'block|' + i + '|' + j);
    const u = i / columns, v = j / rows;
    const theme: DistrictTheme = u < .22 && v > .2 && v < .72 ? 'old-town'
      : u > .7 && v > .62 ? 'industrial'
      : u > .81 || v < .13 || v > .85 ? 'suburban'
      : Math.abs(j - 17) < 3 ? 'commercial' : 'residential';
    const a = nodes[j][i], b = nodes[j][i + 1], c = nodes[j + 1][i + 1], d = nodes[j + 1][i];
    const outline = [a, b, c, d];
    const id = 'block:' + i + ':' + j;
    const boundary = (from: WorldPoint, to: WorldPoint, kind: RoadClass): Road =>
      ({ x: (from.x + to.x) / 2, z: (from.z + to.z) / 2, w: Math.hypot(to.x - from.x, to.z - from.z),
        d: widths[kind], angle: Math.atan2(from.z - to.z, to.x - from.x) });
    const landmark = fixed && i > 2 && j > 2 && i < columns - 3 && j < rows - 3
      && (i + j * 3) % 11 === 0 && (j + i * 2) % 7 < 2 ? civicUses[(i + j) % civicUses.length] : undefined;
    const lots = blockLots(id, outline, [boundary(a, b, eastWest(j)), boundary(d, c, eastWest(j + 1)),
      boundary(a, d, northSouth(i)), boundary(b, c, northSouth(i + 1))], theme, random, landmark);
    blocks.push({ id, outline, theme, lots });
  }

  const crossingRows = fixed ? [9, 17, 29] : shape() > .62 ? [9, 17, 25] : [9, 17];
  for (const j of crossingRows) {
    const b = nodes[j][0];
    const a = { x: leftBank(b.z) - 50, z: b.z };
    const id = 'bridge:' + j, roadId = id + ':deck';
    const deckY = 2.5 + Math.max(samplePlannedHeight({ terrainSeed, river }, a),
      samplePlannedHeight({ terrainSeed, river }, b));
    bridges.push({ id, roadId, a, b, deckY });
    addRoad(roadId, a, b, j === 17 ? 'highway' : 'arterial', id);
    addRoad(id + ':west', { x: bounds.minX, z: b.z + 140 }, a, j === 17 ? 'highway' : 'rural');
  }
  let exitColumn = columns;
  while (!urban(exitColumn - 1, 17) && !urban(exitColumn - 1, 16)) exitColumn--;
  const eastExit = nodes[17][exitColumn];
  addRoad('exit:east', eastExit, { x: bounds.maxX, z: eastExit.z + 100 }, 'highway');
  if (fixed) {
    const bypassColumn = (j: number) => {
      let i = columns;
      while (!urban(i - 1, j) && !urban(i - 1, j - 1)) i--;
      return i;
    };
    const bypass = [5, 11, 17, 24, 32, 37].map(j => ({ x: bounds.maxX - 150 + 270 * Math.sin(j / 25), z: nodes[j][0].z }));
    for (const [index, j] of [5, 11, 17, 24, 32, 37].entries()) {
      const end = j === 17 ? { x: bounds.maxX, z: eastExit.z + 100 } : nodes[j][bypassColumn(j)];
      addRoad('bypass:link:' + j, end, bypass[index], 'arterial');
      if (index) addRoad('bypass:' + j, bypass[index - 1], bypass[index], 'highway');
    }
  }
  const farm = (i: number, j: number): WorldPoint => {
    const z = -2320 + j * 290 + i * 37;
    return { x: mix(bounds.minX, leftBank(z) - 65, i / 5), z };
  };
  for (let j = 0; j < 15; j++) for (let i = 0; i < 5; i++) {
    const a = farm(i, j), b = farm(i + 1, j), c = farm(i + 1, j + 1), d = farm(i, j + 1);
    blocks.push({ id: 'field:' + i + ':' + j, outline: [
      interpolate(a, c, .025), interpolate(b, d, .025), interpolate(c, a, .025), interpolate(d, b, .025),
    ], theme: i === 4 ? 'riverbank' : 'agriculture', lots: [] });
  }
  return { seed, version: cityPlanVersion, terrainSeed, bounds, coverage, river, roads, bridges, blocks };
}

export function clipPlannedRoad(road: PlannedRoad, bounds: WorldBounds): PlannedRoad | undefined {
  let start = 0, end = 1;
  for (const [axis, min, max] of [['x', bounds.minX, bounds.maxX], ['z', bounds.minZ, bounds.maxZ]] as const) {
    const origin = road.a[axis], delta = road.b[axis] - origin;
    if (delta === 0) {
      if (origin < min || origin >= max) return;
      continue;
    }
    const lo = (min - origin) / delta, hi = (max - origin) / delta;
    start = Math.max(start, Math.min(lo, hi));
    end = Math.min(end, Math.max(lo, hi));
  }
  if (end - start > 1e-12) return { ...road, a: interpolate(road.a, road.b, start), b: interpolate(road.a, road.b, end) };
}

function clipOutline(outline: WorldPoint[], bounds: WorldBounds) {
  const edges = [
    ['x', bounds.minX, 1], ['x', bounds.maxX, -1],
    ['z', bounds.minZ, 1], ['z', bounds.maxZ, -1],
  ] as const;
  for (const [axis, edge, side] of edges) {
    const clipped: WorldPoint[] = [];
    let previous = outline[outline.length - 1];
    for (const point of outline) {
      const inside = (point[axis] - edge) * side >= 0;
      const previousInside = (previous[axis] - edge) * side >= 0;
      if (inside !== previousInside) {
        const intersection = interpolate(previous, point, (edge - previous[axis]) / (point[axis] - previous[axis]));
        intersection[axis] = edge;
        clipped.push(intersection);
      }
      if (inside) clipped.push(point);
      previous = point;
    }
    outline = clipped;
  }
  return outline.length >= 3 ? outline : [];
}

export function cityPlanTile(plan: CityPlan, coordinate: TileCoordinate) {
  const bounds = tileBounds(coordinate);
  const roads = plan.roads.flatMap(road => {
    const clipped = clipPlannedRoad(road, bounds);
    return clipped ? [clipped] : [];
  });
  // Bounds intersection keeps cross-border blocks visible to both callers; IDs and world coordinates are shared.
  const blocks = plan.blocks.filter(({ outline }) => Math.min(...outline.map(p => p.x)) < bounds.maxX
    && Math.max(...outline.map(p => p.x)) > bounds.minX && Math.min(...outline.map(p => p.z)) < bounds.maxZ
    && Math.max(...outline.map(p => p.z)) > bounds.minZ);
  return {
    coordinate, bounds, roads, blocks,
    waterOutline: clipOutline(plan.river.outline, bounds),
    waterY: plan.river.waterY,
    bridges: plan.bridges.filter(bridge => roads.some(road => road.id === bridge.roadId)),
  };
}
