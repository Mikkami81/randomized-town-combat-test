import { citySeed } from './city-terrain';
import { buildingAppearance, buildingGrid, plannedBuildingAsset } from './building-assets';
import type { Material } from './cqb';
import { createCityPlan, samplePlannedHeight, type CityPlan, type PlannedRoad, type WorldBounds, type WorldPoint } from './city-plan';
import { seededRandom } from './terrain';
import { fixedRegionSeed } from './config';

export const regionalWorldSize = 64000;
export const regionalWorldEdge = regionalWorldSize / 2;
export const regionalRootSize = 4000;
export const regionalFineSize = regionalRootSize / 16;
export const regionalSegments = 16;
export type RegionalTile = { x: number; z: number; size: number };
export type Settlement = { id: string; x: number; z: number; width: number; depth: number };
export type Oasis = { x: number; z: number; radius: number; reservoir?: true };
export type RegionalBuilding = WorldPoint & { width: number; depth: number; height: number; foundation?: number; exterior: Material; roofMaterial?: Material; site?: WorldPoint };
type Hill = { x: number; z: number; width: number; depth: number; height: number };
export type RegionalWorld = {
  city: CityPlan;
  roads: PlannedRoad[];
  settlements: Settlement[];
  oases: Oasis[];
  hills: Hill[];
  riverNorth: number;
  riverSouth: number;
  coarseTerrain?: { step: number; columns: number; heights: number[] };
};
const blend = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (v: number) => {
  const t = Math.max(0, Math.min(1, v));
  return t * t * (3 - 2 * t);
};
const outside = (p: WorldPoint, box: WorldBounds) =>
  Math.max(0, box.minX - p.x, p.x - box.maxX, box.minZ - p.z, p.z - box.maxZ);

export function createRegionalWorld(city: CityPlan): RegionalWorld {
  const fixed = city.seed === fixedRegionSeed;
  const random = seededRandom(citySeed('region-v1|' + city.seed));
  const roads = [...city.roads], settlements: Settlement[] = [], hills: Hill[] = [], oases: Oasis[] = [];
  const east = city.roads.find(road => road.id === 'exit:east')!;
  const west = city.roads.find(road => road.id === 'bridge:17:west')!;
  for (const [side, start] of [[1, east.b], [-1, west.a]] as const) {
    let from = start;
    for (const [i, distance] of [6800, 12000, 17600, 24300, regionalWorldEdge].entries()) {
      const course = side === 1 ? [1100, 2100, 5550, 7950, 10300] : [-2000, -4300, -6900, -8250, -9600];
      const to = { x: distance * side, z: fixed ? course[i] : blend(from.z, (random() - .5) * 13000, .65) };
      roads.push({ id: 'regional:' + side + ':' + i, a: from, b: to, width: 20, kind: 'highway' });
      if (i === 1 || i === 3) {
        const depth = 420 + random() * 470;
        const village = { id: 'village:' + side + ':' + i, x: to.x + side * 135, z: to.z + depth / 2 + 95,
          width: 570 + random() * 650, depth };
        settlements.push(village);
        roads.push({ id: village.id + ':approach', a: to, b: village, width: 9, kind: 'rural' });
      }
      from = to;
    }
  }
  if (fixed) {
    for (const [branch, junction, side] of [
      ['north', city.roads.find(road => road.id === 'bypass:link:5')!.b, -1],
      ['south', city.roads.find(road => road.id === 'bypass:link:37')!.b, 1],
    ] as const) {
      let from = junction;
      for (const [i, distance] of [6700, 11500, 18700, 26000, regionalWorldEdge].entries()) {
        const to = { x: junction.x + distance * (side < 0 ? .49 : .31), z: distance * side };
        roads.push({ id: branch + ':' + i, a: from, b: to, width: i < 3 ? 12 : 9, kind: 'arterial' });
        if (i < 4 && i !== 2) {
          const village = { id: 'village:' + branch + ':' + i, x: to.x + 470, z: to.z + side * 190,
            width: 460 + random() * 290, depth: 300 + random() * 260 };
          settlements.push(village);
          roads.push({ id: village.id + ':approach', a: to, b: village, width: 8, kind: 'rural' });
        }
        from = to;
      }
    }
    for (const { x, z, width, depth, id } of settlements) {
      for (const row of [-1, 0, 1]) roads.push({ id: id + ':street-x:' + row, kind: 'rural', width: 6,
        a: { x: x - width * .5, z: z + row * depth / 3 }, b: { x: x + width * .5, z: z + row * depth / 3 } });
      for (const col of [-1, 0, 1]) roads.push({ id: id + ':street-z:' + col, kind: 'rural', width: 5,
        a: { x: x + col * width / 3, z: z - depth * .5 }, b: { x: x + col * width / 3, z: z + depth * .5 } });
    }
  }
  for (let z = -28000; z <= 28000; z += 7000) for (let x = -28000; x <= 28000; x += 7000) {
    if (Math.abs(x) < 7000 && Math.abs(z) < 7000) continue;
    if (fixed && !(x < -7000 && z > 3000 || x >= 14000 && z < -3000 || Math.abs(z) >= 21000 && Math.abs(x) > 7000)) continue;
    hills.push({ x: x + (random() - .5) * 3600, z: z + (random() - .5) * 3600,
      width: 1100 + random() * 2100, depth: 1100 + random() * 2250, height: 100 + random() * (fixed ? 153 : 200) });
  }
  for (const [x, z] of [[7000, -10000], [16000, 9000], [-9000, 11700], [-18000, -14000]]) {
    oases.push({ x: x + (random() - .5) * 2800, z: z + (random() - .5) * 2300, radius: 130 + random() * 230 });
  }
  if (fixed) oases.push({ x: -13900, z: 7400, radius: 3650, reservoir: true });
  return { city, roads, hills, settlements, oases,
    riverNorth: 1700 + 1500 * random(), riverSouth: 1800 + 1600 * random() };
}

export function regionalRiver(world: RegionalWorld, z: number) {
  const { centerline, outline } = world.city.river;
  const first = centerline[0], last = centerline.at(-1)!;
  const stop = z < first.z ? 0 : centerline.length - 1;
  if (z >= first.z && z <= last.z) {
    const i = Math.min(centerline.length - 2, Math.floor((z - first.z) / 25));
    const t = (z - centerline[i].z) / 25;
    const left = blend(outline[i].x, outline[i + 1].x, t);
    const right = blend(outline[outline.length - 1 - i].x, outline[outline.length - 2 - i].x, t);
    return { x: (left + right) / 2, width: right - left };
  }
  const end = centerline[stop], outsideCity = (z - end.z);
  const f = smooth(Math.abs(outsideCity) / 4200);
  const regionalCourse = world.city.seed === fixedRegionSeed
    ? outsideCity * (stop ? .29 : .69) + 1020 * Math.sin(outsideCity / 4700) : 0;
  const meander = regionalCourse + Math.sin(outsideCity / 2900) * (stop ? world.riverSouth : world.riverNorth)
    + 430 * Math.sin(outsideCity / 1180);
  const width = outline[outline.length - 1 - stop].x - outline[stop].x;
  return { x: end.x + f * meander, width: width + f * (150 + 65 * Math.sin(outsideCity / 1900)) };
}

function segmentDistance({ a, b }: PlannedRoad, p: WorldPoint) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t);
}

export function regionalHeight(world: RegionalWorld, x: number, z: number) {
  const baked = world.coarseTerrain;
  if (baked && Math.max(Math.abs(x), Math.abs(z)) <= regionalWorldEdge
    && x % baked.step === 0 && z % baked.step === 0) {
    const column = (x + regionalWorldEdge) / baked.step, row = (z + regionalWorldEdge) / baked.step;
    return baked.heights[row * baked.columns + column];
  }
  const margin = outside({ x, z }, world.city.bounds);
  if (margin === 0) return samplePlannedHeight(world.city, { x, z });
  const { city } = world;
  const edge = Math.max(Math.abs(x), Math.abs(z));
  if (edge >= regionalWorldEdge) return 11;
  const local = samplePlannedHeight(city, { x, z });
  let y = 23 + 12 * Math.sin(x / 1680 + z / 2110) + 9 * Math.cos(z / 1130 - x / 3850);
  let hill = 0;
  for (const h of world.hills) {
    const dx = (x - h.x) / h.width;
    if (Math.abs(dx) >= 1) continue;
    const dz = (z - h.z) / h.depth, r = dx * dx + dz * dz;
    if (r < 1) hill = Math.max(hill, h.height * (1 - r) ** 2 * (.94 + .06 * Math.cos(x / 53 + z / 61)));
  }
  if (hill) {
    let roadDistance = Infinity;
    for (let i = city.roads.length; i < world.roads.length; i++) roadDistance = Math.min(roadDistance,
      segmentDistance(world.roads[i], { x, z }));
    y += hill * smooth(roadDistance / 530);
  }
  const river = regionalRiver(world, z);
  const bank = Math.abs(x - river.x) - river.width / 2;
  y = blend(-4, y, smooth((bank + 15) / 160));
  for (const oasis of world.oases) {
    const r = Math.hypot(x - oasis.x, (z - oasis.z) / (oasis.reservoir ? .74 : 1));
    if (oasis.reservoir) {
      if (r < oasis.radius * 1.22) y = blend(-6, y, smooth((r - oasis.radius * .87) / (oasis.radius * .35)));
    } else if (r < oasis.radius * 1.4) y = blend(1, y, smooth((r - oasis.radius * .57) / (oasis.radius * .83)));
  }
  return blend(11, blend(local, Math.min(299, y), smooth(margin / 1350)), smooth((regionalWorldEdge - edge) / 1700));
}

export const regionalTileKey = ({ x, z, size }: RegionalTile) => size + ':' + x + ':' + z;
export function* regionalBuildings(world: RegionalWorld): Generator<RegionalBuilding> {
  for (const block of world.city.blocks) for (const lot of block.lots) {
    const foundation = samplePlannedHeight(world.city, lot.site);
    const seed = world.city.seed + '|planned|' + lot.id;
    const asset = plannedBuildingAsset(lot.asset, lot.floors, seed);
    const { exterior, roof } = buildingAppearance(asset, seededRandom(citySeed(seed)));
    const rows = new Map<number, number[]>();
    for (const cell of lot.cells) {
      const row = rows.get(cell.z);
      if (row) row.push(cell.x);
      else rows.set(cell.z, [cell.x]);
    }
    const runs = [...rows].map(([z, row]) => {
      const a = Math.min(...row), b = Math.max(...row);
      return { z, x: (a + b) / 2, width: b - a + buildingGrid };
    });
    if (runs.length > 1 && runs.every(row => row.x === runs[0].x && row.width === runs[0].width)) {
      yield { x: runs[0].x, z: lot.site.z, width: runs[0].width, depth: runs.length * buildingGrid,
        height: asset.levels * 3, foundation, exterior, roofMaterial: roof, site: lot.site };
    } else for (const row of runs)
      yield { ...row, depth: buildingGrid, height: asset.levels * 3, foundation, exterior, roofMaterial: roof, site: lot.site };
  }
  for (const village of world.settlements) for (let j = 0; j < 7; j++) for (let i = 0; i < 11; i++) {
    if ((j * 13 + i * 7) % 11 < 2) continue;
    const x = village.x + ((i + (world.city.seed === fixedRegionSeed ? .49 : 0)) / 10 - .5) * village.width;
    const z = village.z + ((j + (world.city.seed === fixedRegionSeed ? .47 : 0)) / 6 - .5) * village.depth;
    if (world.city.seed === fixedRegionSeed && world.roads.some(road =>
      road.id.startsWith(village.id + ':') && segmentDistance(road, { x, z }) < 21)) continue;
    yield { x, z,
      width: 20 + (i % 3) * 4, depth: 23, height: 5 + (i % 4) * 2,
      exterior: (['sandstone', 'plaster', 'brick', 'concrete', 'bluePaint'] as const)[(i * 3 + j * 2) % 5] };
  }
}
export function regionalChildren(tile: RegionalTile) {
  const size = tile.size / 4;
  return Array.from({ length: 16 }, (_, i) => ({ size, x: tile.x + (i % 4) * size, z: tile.z + Math.floor(i / 4) * size }));
}

export function regionalVertexHeight(world: RegionalWorld, x: number, z: number) {
  // A finer tile samples the piecewise-linear boundary of every ancestor it can meet.
  for (const edge of [regionalRootSize, regionalRootSize / 4]) {
    const step = edge / regionalSegments;
    if (x % edge === 0) {
      const start = Math.floor(z / step) * step;
      return blend(regionalHeight(world, x, start), regionalHeight(world, x, start + step), (z - start) / step);
    }
    if (z % edge === 0) {
      const start = Math.floor(x / step) * step;
      return blend(regionalHeight(world, start, z), regionalHeight(world, start + step, z), (x - start) / step);
    }
  }
  return regionalHeight(world, x, z);
}

export type RegionalObserver = { x: number; y: number; z: number; speedX?: number; speedZ?: number };
const distance = (p: WorldPoint, tile: RegionalTile) => Math.hypot(
  Math.max(0, tile.x - p.x, p.x - tile.x - tile.size), Math.max(0, tile.z - p.z, p.z - tile.z - tile.size));

export class RegionalTileSelection {
  readonly roots: RegionalTile[] = [];
  private readonly refined = new Set<string>();
  constructor() {
    for (let z = -regionalWorldEdge; z < regionalWorldEdge; z += regionalRootSize)
      for (let x = -regionalWorldEdge; x < regionalWorldEdge; x += regionalRootSize)
        this.roots.push({ x, z, size: regionalRootSize });
  }

  select(observer: RegionalObserver, available: (key: string) => boolean, intersects = (_tile: RegionalTile) => true) {
    const altitude = Math.max(0, observer.y);
    const lookAhead = { x: observer.x + (observer.speedX ?? 0) * 3, z: observer.z + (observer.speedZ ?? 0) * 3 };
    const visible: RegionalTile[] = [], wanted = new Map<string, { tile: RegionalTile; priority: number }>();
    const visited = new Set<string>();
    const visit = (tile: RegionalTile, onScreen: boolean) => {
      const key = regionalTileKey(tile);
      const range = Math.min(distance(observer, tile), distance(lookAhead, tile) + 120);
      const threshold = (tile.size === 4000 ? 4400 : 1150) / (1 + altitude / 800);
      const canRefine = tile.size === regionalRootSize || tile.size === 1000 && altitude < 1800;
      if (canRefine && (onScreen || distance(lookAhead, tile) < 1000)
        && range < threshold * (this.refined.has(key) ? 1.2 : 1)) {
        visited.add(key);
        const children = regionalChildren(tile);
        let ready = true;
        for (const child of children) {
          const childKey = regionalTileKey(child);
          const priority = child.size + distance(lookAhead, child) * .35 + distance(observer, child) * .65;
          wanted.set(childKey, { tile: child, priority });
          ready &&= available(childKey);
        }
        if (ready) {
          for (const child of children) visit(child, onScreen && intersects(child));
          return;
        }
      }
      visible.push(tile);
    };
    for (const tile of this.roots) visit(tile, intersects(tile));
    this.refined.clear();
    for (const key of visited) this.refined.add(key);
    return { visible, wanted: [...wanted.values()].sort((a, b) => a.priority - b.priority).map(({ tile }) => tile) };
  }
}
