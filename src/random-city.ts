import type { Block } from './arena';
import { townApproachLanes, townBattleSize } from './config';
import type { CityCheckpoint, Material, Solid, UrbanLayout, UrbanRect } from './cqb';
import { cityGround, citySeed, makeCityTerrain, naturalCityHeight } from './city-terrain';
import { streetFootprint, streetProps } from './street-layout';
import { dressCityStreets } from './push-streets';
import { buildingCatalogue, cityFrontageBuilding, createBuilding, districtTheme, fitBuilding, furnitureBlock, type BuildingInstance, type FurnitureInstance } from './building-assets';
import { cityRoadWidths } from './roads';
import { urbanLotPitch, urbanRoadSetback } from './urban-spacing';

const legacySize = { length: 500, width: 500, road: cityRoadWidths.main };
const cell = 10;


function generator(seed: string) {
  let value = citySeed(seed);
  return (limit: number) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return Math.floor(value * limit / 0x100000000);
  };
}

const overlaps = (a: UrbanRect, b: UrbanRect, margin = 0) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 + margin && Math.abs(a.z - b.z) < (a.d + b.d) / 2 + margin;

export function randomCity(seed: string, chunkX = 0, chunkZ = 0, townBattle?: UrbanLayout['townBattle']): UrbanLayout {
  const townHalf = townBattleSize.city / 2;
  const size = townBattle ? { ...legacySize, length: townBattleSize.map, width: townBattleSize.map } : legacySize;
  const halfX = size.length / 2, halfZ = size.width / 2;
  const hash = citySeed(`city-v3-assets|${seed}`);
  const roll = generator(`${hash}|${chunkX}|${chunkZ}`);
  const frontageRoll = generator(`${hash}|${chunkX}|${chunkZ}|frontage`);
  const frontageRandom = () => frontageRoll(0x100000000) / 0x100000000;
  const streetOffset = (roll(5) - 2) * 8;
  const mainZ = townBattle ? 0 : chunkX === 0 && chunkZ === 0 ? streetOffset : (generator(`${hash}|0|${chunkZ}`)(5) - 2) * 8;
  const roads: UrbanLayout['roads'][number][] = [{ x: 0, z: mainZ, w: townHalf * 2, d: size.road, main: true }];
  const plazas: UrbanRect[] = [];
  const buildings: UrbanLayout['buildings'][number][] = [];
  const windows: UrbanLayout['windows'][number][] = [];
  const solids: Solid[] = [];
  const stairs: UrbanLayout['stairs'][number][] = [];
  const wrecks: UrbanLayout['wrecks'][number][] = [];
  const squads: UrbanLayout['squads'][number][] = [];
  const sites: Omit<CityCheckpoint, 'name'>[] = [];
  const architecture: BuildingInstance[] = [];
  const interiors: FurnitureInstance[] = [];
  const specialCounts = new Map<string, number>();
  const solid = (x: number, z: number, width: number, depth: number, base: number, height: number,
    material: Material, kind: Block['kind'], visualOnly = false, walkLevel?: number) => {
    solids.push({ x, z, width, depth, base, height, y: base + height / 2, material, kind, visualOnly, walkLevel });
  };
  const road = (x1: number, z1: number, x2: number, z2: number, width = cityRoadWidths.side) => {
    if (x1 === x2 && z1 === z2) return;
    roads.push({
      x: (x1 + x2) / 2, z: (z1 + z2) / 2, w: Math.abs(x1 - x2) + width, d: Math.abs(z1 - z2) + width,
    });
  };
  const junctions = [-181, -94, -7, 82, 171].map(x => x + roll(9) - 4);
  for (const side of [-1, 1]) {
    const outerZ = side * (townHalf - 61 + roll(9));
    const outer = junctions.map(x => {
      const bend = mainZ + side * (59 + roll(34));
      const endX = x + roll(35) - 17;
      road(x, mainZ, x, bend);
      road(x, bend, endX, bend);
      road(endX, bend, endX, outerZ, cityRoadWidths.alley);
      return endX;
    });
    road(29 - townHalf, outerZ, townHalf - 29, outerZ);
    for (const sign of [-1, 1]) {
      const plaza = { x: sign * (townHalf - 29), z: side * (townHalf - 28), w: 10 + 10 * roll(2), d: 10 + 10 * roll(2) };
      plazas.push(plaza);
      road(plaza.x, outerZ, plaza.x, plaza.z);
    }
    const link = side * (121 + roll(16));
    road(outer[0], link, outer.at(-1)!, link, cityRoadWidths.alley);
  }
  road(0, -townHalf, 0, townHalf, cityRoadWidths.main);
  if (townBattle) for (const z of townApproachLanes) {
    if (z !== mainZ) road(-townHalf, z, townHalf, z);
  }
  const spawnX = townBattle === 'encounter' ? -townHalf - 40 : townBattle ? -townHalf - 130 : -232;
  if (townBattle) for (const side of [-1, 1]) {
    const lanes = townBattle === 'encounter' ? townApproachLanes : [0];
    const edge = -spawnX + 30;
    const entrance = side * (townHalf - 5);
    for (const z of lanes) road(entrance, z, side * edge, z, cityRoadWidths.side);
    if (townBattle === 'encounter') road(entrance, townApproachLanes[0], entrance, townApproachLanes.at(-1)!);
  }
  const spawnZ = townBattle ? mainZ : mainZ + 3;
  // Reserve two side escapes around each solid screen before packing buildings.
  if (!townBattle) for (const side of [-1, 1]) {
    const inner = side * 206, outer = side * 237;
    plazas.push({ x: side * 231, z: spawnZ, w: 26, d: 35 });
    for (const exit of [-1, 1]) {
      const z = spawnZ + exit * 23;
      road(outer, mainZ, outer, z, cityRoadWidths.main);
      road(outer, z, inner, z, cityRoadWidths.main);
      road(inner, z, inner, mainZ, cityRoadWidths.main);
    }
  }

  const pads: { x: number; z: number; w: number; d: number; y: number }[] = [];
  let available = 0, occupied = 0;
  const vacancy = roll(8);
  for (let z = 32 - townHalf; z <= townHalf - 32; z += urbanLotPitch.z) for (let x = 34 - townHalf; x <= townHalf - 34; x += urbanLotPitch.x) {
    const pieces: { x: number; z: number; ix: number; iz: number }[] = [];
    for (let iz = 0; iz < 2; iz += 1) for (let ix = 0; ix < 3; ix += 1) {
      const tile = { x: x + (ix - 1) * cell, z: z + (iz - .5) * cell, w: cell, d: cell };
      if (roads.some(entry => overlaps(tile, entry, urbanRoadSetback)) || plazas.some(entry => overlaps(tile, entry, 1.2))) continue;
      available += 1;
      if (available % 8 === vacancy) continue;
      pieces.push({ x: tile.x, z: tile.z, ix, iz });
      occupied += 1;
    }
    if (!pieces.length) continue;
    // Dense blocks need shallower terraces so the graded lane can meet door sills on both sides.
    const natural = naturalCityHeight(hash, x + chunkX * 500, z + chunkZ * 500);
    const y = townBattle ? 5 : Math.round((5 + (natural - 5) * .15) * 32) / 32;
    const minX = Math.min(...pieces.map(piece => piece.x)), maxX = Math.max(...pieces.map(piece => piece.x));
    const minZ = Math.min(...pieces.map(piece => piece.z)), maxZ = Math.max(...pieces.map(piece => piece.z));
    pads.push({ x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, w: maxX - minX + cell + 4,
      d: maxZ - minZ + cell + 4, y });
    const theme = districtTheme(seed, x, z, mainZ, junctions);
    const lot = pieces.slice();
    while (pieces.length) {
      const anchor = pieces[0];
      const streetSide = Math.min(...pieces.map(p => Math.abs(p.z - mainZ))) < 46;
      const special = streetSide && roll(100) < 28;
      const candidates = buildingCatalogue.filter(asset => special
        ? !['home', 'shop'].includes(asset.use) && (specialCounts.get(asset.use) ?? 0) < 3
        : asset.theme === theme && ['home', 'shop'].includes(asset.use));
      const options = candidates.flatMap(asset => [false, true].flatMap(rotate => {
        const match = fitBuilding(pieces, asset, anchor, rotate);
        return match ? [{ asset, cells: match }] : [];
      }));
      const choice = options[roll(Math.max(1, options.length))] ?? {
        asset: buildingCatalogue.find(a => a.theme === theme && a.footprint.length === 1)!, cells: [anchor],
      };
      const frontage = Math.abs(anchor.z - mainZ) - cell / 2 < size.road / 2 + 18;
      const asset = frontage && !special ? cityFrontageBuilding(choice.asset, theme, frontageRandom) : choice.asset;
      createBuilding(asset, choice.cells, y, mainZ, seed+'|'+chunkX+'|'+chunkZ+'|'+x+'|'+z+'|'+anchor.ix+':'+anchor.iz,
        { solids, buildings, windows, stairs, sites, architecture, interiors }, lot);
      if (!['home', 'shop'].includes(choice.asset.use)) specialCounts.set(choice.asset.use, (specialCounts.get(choice.asset.use) ?? 0) + 1);
      for (const piece of choice.cells) pieces.splice(pieces.indexOf(piece), 1);
    }
  }
  const terrain = townBattle ? (() => {
    const step = 20, columns = size.length / step + 1, rows = size.width / step + 1;
    const heights = new Array<number>(columns * rows);
    for (let iz = 0; iz < rows; iz++) for (let ix = 0; ix < columns; ix++) {
      const x = ix * step - halfX, z = iz * step - halfZ;
      const outside = Math.max(Math.abs(x), Math.abs(z)) - townHalf - 10;
      const blend = Math.max(0, Math.min(1, outside / 170));
      heights[iz * columns + ix] = 5 + (naturalCityHeight(hash, x, z) - 5) * blend;
    }
    return { step, columns, rows, heights };
  })() : makeCityTerrain(hash, chunkX, chunkZ, pads);
  const ground = (x: number, z: number) => cityGround(terrain, x, z);
  if (!townBattle) for (const side of [-1, 1]) {
    const x = side * 220;
    for (let offset = -15; offset <= 15; offset += 6) {
      const z = spawnZ + offset;
      const base = Math.min(ground(x, z - 3), ground(x, z), ground(x, z + 3)) - .2;
      solid(x, z, 1.25, 6.05, base, 3.25, 'sandWall', 'fence');
      solids.at(-1)!.shape = 'sandbag-wall';
    }
  }
  const spawn = { x: spawnX, y: ground(spawnX, spawnZ), z: spawnZ };
  for (const z of townBattle === 'encounter' ? townApproachLanes : [spawnZ]) {
    squads.push({ team: 'friendly', x: spawnX, z });
    squads.push({ team: 'hostile', x: -spawnX, z });
  }
  const blocks: Block[] = [
    ...solids.filter(entry => !entry.visualOnly),
    ...interiors.flatMap(prop => furnitureBlock(prop) ?? []),
  ];
  for (const side of [-1, 1]) {
    blocks.push(
      { x: side * (halfX + .5), z: 0, y: 60, width: 1, depth: size.width + 2, height: 130, kind: 'boundary' },
      { x: 0, z: side * (halfZ + .5), y: 60, width: size.length, depth: 1, height: 130, kind: 'boundary' },
    );
  }
  const checkpoints = (['A', 'B', 'C'] as const).map((name, index) => {
    const z = mainZ + [-126, 0, 126][index];
    const site = sites.reduce((best, candidate) => Math.hypot(candidate.x, candidate.z - z)
      < Math.hypot(best.x, best.z - z) ? candidate : best);
    return { ...site, name };
  });
  const townRoads = townBattle ? roads.map(r => r.w >= r.d ? r : { ...r, w: r.d, d: r.w, angle: Math.PI / 2 }) : roads;
  const layout: UrbanLayout = { size, seed, terrain, townBattle, worldOrigin: { x: chunkX * size.length, z: chunkZ * size.width },
    theme: 'desert', architecture, interiors, packing: { available, occupied }, spawn, buildings, solids, blocks, windows, stairs, wrecks, roads: townRoads, plazas, squads, checkpoints: townBattle === 'encounter' ? [{ name: 'A', x: 0, y: ground(0, 0), z: 0, cells: [], floors: 1 }] : checkpoints, sites };
  const localLayout = townBattle ? { ...layout, size: { ...size, length: townHalf * 2, width: townHalf * 2 },
    roads: townRoads.filter(r => Math.abs(r.x) < townHalf && Math.abs(r.z) < townHalf) } : layout;
  const lamps = streetProps(localLayout, true);
  const orientedRoads = localLayout.roads.map(r => r.w >= r.d ? r : { ...r, w: r.d, d: r.w, angle: Math.PI / 2 });
  layout.streetProps = [...lamps, ...dressCityStreets({ ...layout, roads: orientedRoads }, layout, lamps,
    frontageRandom, { start: -townHalf, end: townHalf, point: checkpoints[1], plaza: plazas[0], spawns: squads, ground })];
  for (const prop of layout.streetProps) if (prop.solid) {
    const bounds = streetFootprint(prop);
    blocks.push({ x: prop.x, z: prop.z, y: prop.y + prop.height / 2, width: bounds.w, depth: bounds.d,
      height: prop.height, base: prop.y, kind: prop.kind.startsWith('yard-') ? 'fence' : 'rock' });
  }
  return layout;
}
