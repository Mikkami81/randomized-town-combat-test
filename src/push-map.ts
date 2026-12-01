import type { Block } from './arena';
import type { BuildingAsset, BuildingInstance, FurnitureInstance } from './building-assets';
import { buildingCatalogue, cityFrontageBuilding, createBuilding, fitBuilding, furnitureBlock } from './building-assets';
import type { CityCheckpoint, CitySite, Material, UrbanLayout } from './cqb';
import { citySeed } from './city-terrain';
import { seededRandom } from './terrain';
import { cityRoadWidths, nearestRoadPoint, roadDistance, roadOverlapsRect, roadPoint, type Road } from './roads';
import { urbanLotPitch, urbanRoadSetback } from './urban-spacing';
import { pushDistrictBounds, pushRules } from './push';
import { dressPushStreets } from './push-streets';
import { streetFootprint } from './street-layout';

export type PushLayout = { loaded: number[]; entries: { x: number; y: number; z: number }[];
  enemySpawns: { x: number; y: number; z: number }[][];
  previews: { index: number; cells: { x: number; z: number; w: number; d: number; height: number; material: Material }[] }[] };
const length = pushRules.columns * pushRules.chunk;
const width = pushRules.rows * pushRules.chunk;
const arterialWidth = cityRoadWidths.main;
const segment = (a: { x: number; z: number }, b: { x: number; z: number }, width: number, main = false): Road => ({
  x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, w: Math.hypot(a.x - b.x, a.z - b.z) + (main ? 9 : 2), d: width,
  angle: Math.atan2(a.z - b.z, b.x - a.x), main,
});
export function createPushCity(seed: string): UrbanLayout {
  const random = seededRandom(citySeed('push-grid-v1|' + seed));
  const roads: Road[] = [], plazas: UrbanLayout['plazas'][number][] = [], points: CityCheckpoint[] = [];
  const push: PushLayout = { loaded: [], entries: [], enemySpawns: [], previews: [] };
  const blocks: Block[] = [], solids: UrbanLayout['solids'][number][] = [];
  for (let i = 0; i < pushRules.stages; i++) {
    const b = pushDistrictBounds(i);
    const x = b.minX + 150 + (random() - .5) * 48, z = b.minZ + 150 + (random() - .5) * 60;
    points.push({ name: 'ABCDEF'[i] as CityCheckpoint['name'], x, y: 0, z, floors: 1, cells: [{ x, z, w: 30, d: 30 }] });
    plazas.push({ x, z, w: i % 3 === 1 ? 40 : 32, d: i % 3 === 1 ? 36 : 30 });
    push.enemySpawns.push([-1, 1].map(side => ({ x: x + side * (74 + random() * 18), y: 0, z: z - side * 89 })));
  }
  const connect = (a: { x: number; z: number }, b: { x: number; z: number }, main: boolean) => {
    const dx = b.x - a.x, dz = b.z - a.z;
    let previous = a;
    for (const fraction of [.23, .52, .78, 1]) {
      const curve = fraction === 1 ? 0 : (random() - .5) * (main ? .22 : .14);
      const node = { x: a.x + dx * fraction + dz * curve, z: a.z + dz * fraction - dx * curve };
      roads.push(segment(previous, node, main ? arterialWidth : cityRoadWidths.side, main));
      previous = node;
    }
  };
  const approach = { x: -length / 2 + 10, z: points[0].z };
  connect(approach, points[0], true);
  const joins = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [0, 5], [1, 4]];
  for (const [a, b] of joins) connect(points[a], points[b], true);
  for (const [a, b] of joins) for (const side of [0, 1]) connect(push.enemySpawns[a][side], push.enemySpawns[b][side], false);
  for (const [i, point] of points.entries()) {
    for (const spawn of push.enemySpawns[i]) connect(spawn, point, false);
    const previous = i ? points[i - 1] : approach;
    const bounds = pushDistrictBounds(i);
    const entry = roads.filter(r => r.main && r.x > bounds.minX + 20 && r.x < bounds.maxX - 20
      && r.z > bounds.minZ + 24 && r.z < bounds.maxZ - 24).sort((a, b) =>
        Math.hypot(a.x - previous.x, a.z - previous.z) - Math.hypot(b.x - previous.x, b.z - previous.z))[0];
    const spawn = i === 0 ? roadPoint(roads[0], 4) : entry ?? point;
    push.entries.push({ x: spawn.x, z: spawn.z, y: 0 });
  }
  for (const [i, pair] of push.enemySpawns.entries()) {
    const point = points[i];
    const bounds = pushDistrictBounds(i);
    for (const [side, spawn] of pair.entries()) {
      const dx = point.x - spawn.x, dz = point.z - spawn.z;
      const distance = Math.hypot(dx, dz);
      const nx = dx / distance, nz = dz / distance;
      screen: for (const across of [18, -18, 23, -23, 29, -29, 35, -35, 42, -42, 50, -50]) {
        const x = spawn.x + nz * across, z = spawn.z - nx * across;
        if (x < bounds.minX + 14 || x > bounds.maxX - 14 || z < bounds.minZ + 14 || z > bounds.maxZ - 14) continue;
        for (const shift of [.09, .055, .14, .19]) {
          const center = { x: x + (point.x - x) * shift, z: z + (point.z - z) * shift };
          const wall = { ...center, w: Math.abs(nz) > Math.abs(nx) ? 9 : .6, d: Math.abs(nz) > Math.abs(nx) ? .6 : 9 };
          if (roads.some(road => roadOverlapsRect(road, wall, .8))) continue;
          const solid = { ...center, y: 1.65, base: 0, width: wall.w, depth: wall.d,
            height: 3.3, kind: 'house' as const, material: 'brick' as const };
          pair[side] = { x, z, y: 0 };
          solids.push(solid);
          blocks.push(solid);
          break screen;
        }
      }
    }
  }
  for (const side of [-1, 1]) blocks.push(
    { x: side * (length / 2 + .5), z: 0, y: 24, base: -1, width: 1, depth: width + 2, height: 50, kind: 'boundary' },
    { x: 0, z: side * (width / 2 + .5), y: 24, base: -1, width: length, depth: 1, height: 50, kind: 'boundary' });
  const layout: UrbanLayout = { size: { length, width, road: arterialWidth }, seed, theme: 'desert', push,
    spawn: push.entries[0], buildings: [], architecture: [], interiors: [], solids, blocks, windows: [], stairs: [],
    wrecks: [], roads, plazas, squads: [], checkpoints: points, sites: [], streetProps: [] };
  for (let i = 0; i < pushRules.stages; i++) {
    const plans = planBuildings(layout, i);
    push.previews.push({ index: i, cells: plans.flatMap(p => p.cells.map(c => ({ ...c, w: 10, d: 10,
      height: p.asset.levels * 3 + .94, material: p.asset.theme === 'courtyard' ? 'sandstone' as const : 'concrete' as const }))) });
  }
  appendPushData(layout, generatePushChunk(layout, 0));
  appendPushData(layout, generatePushChunk(layout, 1));
  push.loaded.push(0, 1);
  return layout;
}

function planBuildings(layout: UrbanLayout, index: number) {
  const random = seededRandom(citySeed(`push-lots|${layout.seed}|${index}`));
  const plans: { asset: BuildingAsset; cells: { x: number; z: number; ix: number; iz: number }[];
    lot: { x: number; z: number; ix: number; iz: number }[]; seed: string; mainZ: number }[] = [];
  const { minX: start, maxX, minZ, maxZ } = pushDistrictBounds(index);
  const columns = Math.floor((maxX - start + .01) / urbanLotPitch.x);
  const rows = Math.floor((maxZ - minZ) / urbanLotPitch.z);
  const rowPitch = (maxZ - minZ) / rows;
  const spawns = [...layout.push!.entries, ...layout.push!.enemySpawns.flat()];
  const screens = layout.solids.filter(p => p.height === 3.3);
  const trunks = layout.roads.filter(r => r.main);
  const buildable = (cell: { x: number; z: number }) =>
    !layout.roads.some(r => roadOverlapsRect(r, { ...cell, w: 10, d: 10 }, urbanRoadSetback))
    && !layout.plazas.some(p => Math.abs(p.x - cell.x) < p.w / 2 + 5.8 && Math.abs(p.z - cell.z) < p.d / 2 + 5.8)
    && !screens.some(p => Math.abs(p.x - cell.x) < p.width / 2 + 6 && Math.abs(p.z - cell.z) < p.depth / 2 + 6)
    && !spawns.some(p => Math.abs(p.x - cell.x) < 12 && Math.abs(p.z - cell.z) < 12);
  for (let column = 0; column < columns; column++) for (let row = 0; row < rows; row++) {
    const x = start + (column + .5) * urbanLotPitch.x, z = minZ + (row + .5) * rowPitch;
    const cells: { x: number; z: number; ix: number; iz: number }[] = [];
    for (let iz = 0; iz < 2; iz++) for (let ix = 0; ix < 3; ix++) {
      const cell = { x: x + (ix - 1) * 10, z: z + (iz - .5) * 10, ix, iz };
      if (!buildable(cell)) continue;
      cells.push(cell);
    }
    const lot = cells.slice(), near = nearestRoadPoint(trunks, x, z);
    const theme = Math.abs(z - near.z) < 40 ? 'market' : (['courtyard', 'residential', 'selfbuilt'] as const)[
      (citySeed(`${layout.seed}|${index}|${Math.floor((x - start) / 90)}|${z > near.z}`) >>> 0) % 3];
    while (cells.length) {
      const anchor = cells[0];
      const special = Math.hypot(x - layout.checkpoints![index].x, z - layout.checkpoints![index].z) < 75 && random() < .2;
      const choices = buildingCatalogue.filter(a => special ? !['home', 'shop'].includes(a.use) : a.theme === theme && ['home', 'shop'].includes(a.use))
        .flatMap(asset => [false, true].flatMap(rotate => { const match = fitBuilding(cells, asset, anchor, rotate); return match ? [{ asset, cells: match }] : []; }));
      const largest = Math.max(0, ...choices.map(choice => choice.cells.length));
      const dense = choices.filter(choice => choice.cells.length === largest);
      let selected = dense[Math.floor(random() * dense.length)] ?? { asset: buildingCatalogue.find(a => a.theme === theme && a.footprint.length === 1)!, cells: [anchor] };
      const frontage = layout.roads.some(r => r.main && roadDistance(r, anchor.x, anchor.z) < 18);
      if (frontage && !special) selected = { ...selected, asset: cityFrontageBuilding(selected.asset, theme, random) };
      plans.push({ ...selected, lot, seed: `${layout.seed}|push|${index}|${x}:${z}|${anchor.ix}:${anchor.iz}`, mainZ: near.z });
      // A separate building needs an alley even where two assets fit edge-to-edge.
      for (let i = cells.length - 1; i >= 0; i--) {
        if (selected.cells.some(cell => Math.abs(cell.ix - cells[i].ix) <= 1 && Math.abs(cell.iz - cells[i].iz) <= 1)) cells.splice(i, 1);
      }
    }
  }
  // Fill broad leftover pockets between lots while leaving a pedestrian gap on each side.
  const occupied = plans.flatMap(plan => plan.cells);
  const infill = buildingCatalogue.filter(a => a.footprint.length === 1 && ['home', 'shop'].includes(a.use));
  for (let z = minZ + 9; z < maxZ - 8; z += 6) for (let x = start + 9; x < maxX - 8; x += 6) {
    const cell = { x, z, ix: 0, iz: 0 };
    if (occupied.some(other => Math.abs(other.x - x) < 13 && Math.abs(other.z - z) < 13) || !buildable(cell)) continue;
    const near = nearestRoadPoint(trunks, x, z);
    const theme = Math.hypot(x - near.x, z - near.z) < 31 ? 'market' : 'selfbuilt';
    const options = infill.filter(asset => asset.theme === theme);
    plans.push({ asset: options[Math.floor(random() * options.length)], cells: [cell], lot: [cell],
      seed: `${layout.seed}|push|${index}|infill|${x}:${z}`, mainZ: near.z });
    occupied.push(cell);
  }
  return plans;
}

export function generatePushChunk(layout: UrbanLayout, index: number): UrbanLayout {
  const architecture: BuildingInstance[] = [], interiors: FurnitureInstance[] = [];
  const patch: UrbanLayout = { size: layout.size, seed: layout.seed, theme: 'desert', push: layout.push, spawn: layout.spawn,
    solids: [], blocks: [], buildings: [], stairs: [], windows: [], sites: [], architecture, interiors,
    roads: [], plazas: [], squads: [], wrecks: [], streetProps: [] };
  for (const plan of planBuildings(layout, index)) createBuilding(plan.asset, plan.cells, 0, plan.mainZ, plan.seed,
    patch as unknown as Parameters<typeof createBuilding>[5], plan.lot);
  patch.blocks.push(...patch.solids.filter(s => !s.visualOnly));
  patch.blocks.push(...interiors.flatMap(prop => furnitureBlock(prop) ?? []));
  const { minX: start, maxX, minZ, maxZ } = pushDistrictBounds(index);
  const props: NonNullable<UrbanLayout['streetProps']>[number][] = [];
  const random = seededRandom(citySeed(`${layout.seed}|push-props|${index}`));
  for (const road of layout.roads.filter(r => r.x >= start && r.x < maxX && r.z >= minZ && r.z < maxZ)) {
    if (!road.main) continue;
    for (let t = -road.w / 2 + 16; t < road.w / 2 - 15; t += 26) {
      const p = roadPoint(road, t, road.d / 2 + 2);
      if (patch.buildings.some(b => Math.abs(b.x - p.x) < b.w / 2 + 2 && Math.abs(b.z - p.z) < b.d / 2 + 2)
        || layout.roads.some(r => r !== road && roadDistance(r, p.x, p.z) < 6)
        || layout.plazas.some(plaza => Math.abs(plaza.x - p.x) < plaza.w / 2 + 3 && Math.abs(plaza.z - p.z) < plaza.d / 2 + 3)) continue;
      props.push({ ...p, y: 0, yaw: road.angle ?? 0, kind: 'lamp', w: .55, d: .55,
        height: 5.1, variant: Math.floor(random() * 5), solid: false });
    }
  }
  props.push(...dressPushStreets(layout, patch, props, random, index));
  if (index % 3 === 1) {
    const plaza = layout.plazas[index];
    const beds = [{ x: -13, z: -12 }, { x: 13, z: -12 }, { x: -13, z: 12 }, { x: 13, z: 12 }];
    for (const [i, bed] of beds.entries()) {
      const rect = { x: plaza.x + bed.x, z: plaza.z + bed.z, w: 5.4, d: 3.1 };
      if (layout.roads.some(road => roadOverlapsRect(road, rect, 1))
        || props.some(prop => Math.abs(prop.x - rect.x) < (prop.w + rect.w) / 2 && Math.abs(prop.z - rect.z) < (prop.d + rect.d) / 2)) continue;
      props.push({ ...rect, y: 0, yaw: 0, height: .65, variant: i, kind: 'garden-bed', solid: true });
    }
  }
  patch.streetProps = props;
  for (const p of props) if (p.solid) {
    const bounds = streetFootprint(p);
    patch.blocks.push({ x: p.x, z: p.z, y: p.height / 2, base: 0, width: bounds.w,
      depth: bounds.d, height: p.height, kind: p.kind.startsWith('yard-') ? 'fence' : 'rock' });
  }
  return patch;
}
export function appendPushData(layout: UrbanLayout, patch: UrbanLayout) {
  for (const key of ['buildings', 'architecture', 'interiors', 'windows', 'stairs', 'sites', 'streetProps'] as const)
    (layout[key] as unknown[]).push(...patch[key] ?? []);
  layout.solids = [...layout.solids, ...patch.solids];
  layout.blocks.push(...patch.blocks);
}
