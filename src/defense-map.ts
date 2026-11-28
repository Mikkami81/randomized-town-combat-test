import { buildingCatalogue, createBuilding, fitBuilding, pushMidriseCatalogue, type BuildingInstance, type FurnitureInstance } from './building-assets';
import type { CitySite, CityWindow, Solid, UrbanLayout } from './cqb';
import { cityGround } from './city-terrain';
import { seededRandom } from './terrain';

export const defenseSize = Math.sqrt(5_000_000);
export const defenseCenter = { x: -650, z: 0 };
export const defenseGate = { x: defenseCenter.x + 25, z: 0 };
export const defenseHeight = 10;
export const defenseWallHeight = defenseHeight + 1;
export const defenseSpeed = 12 / 3.6;
export const defenseDuration = 15 * 60;
export const defenseLanes = [-192, -128, -64, 0, 64, 128, 192].map((z, i) => [
  { x: 760 + (i % 2) * 45, z },
  { x: 545, z: z + Math.sin(i * 1.7) * 13 },
  { x: 346, z: z + Math.sin(i * .9) * 11 },
  { x: 105, z: z * .85 - Math.sin(i * 1.3) * 16 },
  { x: -92, z: z * .72 },
  { x: -310, z: z * .45 },
  { x: -515, z: z * .23 },
  { x: -590, z: z * .09 },
  { x: -616, z: z * .025 },
  { x: -616, z: 0 },
  { x: -630, z: 0 },
  { x: -642, z: (i - 3) * 2.1 },
]);
export const defenseQueueNode = 8;

export function defenseGroundHeight(x: number, z: number) {
  const coast = -.3 * defenseSize + 13 * Math.sin(z / 170);
  const shoreDistance = x - coast;
  const inland = 4.5 + 2.2 * Math.sin(x / 119 + z / 207 + 1.4)
    + 1.7 * Math.sin(z / 97 - x / 189 + 3.7) + 1.6 * Math.sin(x / 58 + z / 111);
  const base = shoreDistance < 0 ? -Math.min(16, -shoreDistance * .045)
    : Math.max(0, inland) * Math.min(1, shoreDistance / 185);
  const radius = Math.hypot(x - defenseCenter.x, z);
  const influence = Math.min(1, Math.max(0, 1 - (radius - 25) / 315));
  return (1 - influence) * base + influence * defenseHeight;
}

export const defenseWallCells: { x: number; z: number }[] = [];
{
  const used = new Set<string>();
  function add(x: number, z: number) {
    const key = x + ':' + z;
    if (used.has(key) || (x > 0 && Math.abs(z) <= 5)) return;
    defenseWallCells.push({ x: defenseCenter.x + x, z });
    used.add(key);
  }
  let oldX = 24, oldZ = 6;
  for (let a = .245; a <= 2 * Math.PI - .24; a += .008) {
    const x = Math.round(24.5 * Math.cos(a)), z = Math.round(24.5 * Math.sin(a));
    if (x !== oldX && z !== oldZ) add(x, oldZ);
    add(x, z);
    oldX = x;
    oldZ = z;
  }
}

export const defenseRamps = [-658, -650, -642].map(x => {
  const top = defenseWallCells.filter(cell => cell.x === x && cell.z > 0).at(-1)!;
  return { x, from: top.z - 5.6, to: top.z - .08, width: 1.65, height: 1, base: defenseHeight };
});

type RoadPoint = { x: number; z: number };
export const defenseRoads: { a: RoadPoint; b: RoadPoint; half: number; main?: boolean }[] = [];
function road(points: readonly RoadPoint[], half: number, main = false) {
  points.slice(1).forEach((b, i) => defenseRoads.push({ a: points[i], b, half, main }));
}
defenseLanes.forEach((lane, i) => road(i === 3 ? lane.slice(0, 11) : lane.slice(0, 6), i === 3 ? 4.7 : 3.8, i === 3));
for (const x of [-110, 98, 300, 528, 715]) {
  road([-705, -450, -200, 20, 220, 422, 650].map((z, i) => ({ x: x + Math.sin(x + i * 1.9) * 32, z })), 3.5);
}
for (const z of [-420, 325, 548, 720, -710]) {
  road([-530, -280, -15, 133, 358, 580, 820, 1030].map((x, i) => ({ x, z: z + Math.sin(z + i * 1.4) * 48 })), 3.8);
}

function nearRoad(x: number, z: number) {
  return defenseRoads.some(({ a, b, half }) => {
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    return (x - a.x - t * dx) ** 2 + (z - a.z - t * dz) ** 2 < (half + 8.2) ** 2;
  });
}

export function createDefenseMap(): UrbanLayout {
  const columns = 513, step = defenseSize / (columns - 1), edge = defenseSize / 2;
  const terrain = { columns, step, heights: Array.from({ length: columns ** 2 }, (_, i) =>
    defenseGroundHeight((i % columns) * step - edge, Math.floor(i / columns) * step - edge)) };
  const blocks: UrbanLayout['blocks'] = defenseWallCells.map(({ x, z }) => ({
    x, z, y: defenseHeight + .5, base: defenseHeight, width: 1, depth: 1, height: 1, kind: 'structure',
  }));
  blocks.push({ x: -666, z: -9, y: defenseHeight + 6.25, width: 6, depth: 6, height: 12.5, kind: 'structure' });
  const output = {
    solids: [] as Solid[], buildings: [] as UrbanLayout['buildings'][number][],
    windows: [] as CityWindow[], stairs: [...defenseRamps], sites: [] as CitySite[],
    architecture: [] as BuildingInstance[], interiors: [] as FurnitureInstance[],
  };
  const random = seededRandom(28361);
  const districts = [
    [-175, -263, 89, 64], [-188, 210, 85, 61], [-29, -42, 112, 105],
    [102, -322, 105, 78], [129, 252, 76, 138], [239, -115, 112, 100], [312, 143, 112, 84],
    [393, -319, 110, 100], [473, 295, 117, 110], [502, -47, 109, 127], [639, -229, 111, 125],
    [687, 133, 108, 117], [790, -16, 65, 126],
  ];
  const placed = new Set<string>();
  for (const [i, [cx, cz, rx, rz]] of districts.entries()) {
    const cells = [];
    for (let ix = 0; ix <= Math.floor(rx * 2 / 10); ix++) for (let iz = 0; iz <= Math.floor(rz * 2 / 10); iz++) {
      const x = Math.round((cx - rx) / 10) * 10 + ix * 10, z = Math.round((cz - rz) / 10) * 10 + iz * 10;
      if (((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2 > .83 + random() * .22 || nearRoad(x, z)) continue;
      cells.push({ ix, iz, x, z });
    }
    const catalogue = buildingCatalogue.filter(asset => asset.theme === ['courtyard', 'residential', 'selfbuilt', 'market'][i % 4]);
    const anchors = cells.filter(() => random() < .3).map(anchor => ({ anchor, order: random() })).sort((a, b) => a.order - b.order);
    let buildings = 0;
    for (const { anchor } of anchors) {
      if (buildings >= 24) break;
      const houses = i > 3 && random() < .19 ? pushMidriseCatalogue : catalogue;
      const asset = houses[Math.floor(random() * houses.length)];
      const footprint = fitBuilding(cells, asset, anchor, random() > .5);
      if (!footprint || footprint.some(cell => {
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          if (placed.has((cell.x + dx * 10) + ':' + (cell.z + dz * 10))) return true;
        }
        return false;
      })) continue;
      footprint.forEach(cell => placed.add(cell.x + ':' + cell.z));
      const elevation = Math.max(...footprint.map(cell => cityGround(terrain, cell.x, cell.z))) - .07;
      const start = output.solids.length;
      createBuilding(asset, footprint, elevation, 0, 'lighthouse-' + i + '-' + buildings, output);
      for (let j = start; j < output.solids.length; j++) if (!output.solids[j].visualOnly) blocks.push(output.solids[j]);
      buildings++;
    }
  }
  return {
    size: { length: defenseSize, width: defenseSize, road: 9 },
    seed: '灯塔防线', spawn: { x: -652, y: defenseHeight, z: 4 }, terrain,
    ...output, blocks, sites: [], wrecks: [], roads: [], plazas: [], squads: [],
  };
}
