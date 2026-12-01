import type { Block } from './arena';
import type { CityTerrain } from './city-terrain';
import type { VehicleKind } from './vehicle-spec';
import { dressAuthoredAlleys, type StreetProp } from './street-layout';
import { furnitureBlock, furnitureSizes, type FurnitureInstance } from './building-assets';
import type { Doorway, InteriorWaypoint } from './building-navigation';

export const cqbSize = { length: 300, width: 100, road: 9 };
export const cqbSpawn = { x: -128, y: 0, z: 22 };
export const cqbWrecks = [
  { x: -65, z: -6, yaw: Math.PI / 2 },
  { x: 12, z: 5, yaw: -Math.PI / 2 },
  { x: 86, z: -8, yaw: Math.PI },
];
export const cqbColors = {
  sandstone: 0xc3905d, plaster: 0xf0d7ac, adobe: 0xb46d4d,
  mortar: 0x9e8977, timber: 0x674838, sandWall: 0xc9a373,
  rubber: 0x292723,
  brick: 0xb59777, concrete: 0xaba69b, tile: 0xd3c8ad,
  bluePaint: 0x749d9e, greenPaint: 0x879174, fabric: 0x94705b,
  ceramic: 0xe2dccb, darkMetal: 0x414748, glass: 0x42656d,
  light: 0xffdda3,
};
export type Material = keyof typeof cqbColors;
export type Solid = Block & { material: Material; visualOnly?: boolean;
  shape?: 'tire-stack' | 'sandbag-wall' | 'cylinder' | 'dome' | 'arch'; yaw?: number };
export type UrbanRect = { x: number; z: number; w: number; d: number };
export type CitySite = { x: number; y: number; z: number; floors: number; cells: readonly UrbanRect[] };
export type CityCheckpoint = CitySite & { name: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' };
export type CityChunk = { x: number; z: number; entry?: 'west' | 'east' | 'north' | 'south'; entryAlong?: number };
export type CityWindow = Pick<Block, 'x' | 'z'> & {
  normal: 'x' | 'z'; width: number; thickness: number; sill: number;
};
export type UrbanLayout = {
  townBattle?: 'checkpoint' | 'encounter';
  size: { length: number; width: number; road: number };
  seed?: string;
  worldOrigin?: { x: number; z: number };
  theme?: 'desert' | 'temperate';
  push?: import('./push-map').PushLayout;
  streetProps?: readonly StreetProp[];
  architecture?: readonly import('./building-assets').BuildingInstance[];
  doorways?: readonly Doorway[];
  interiorWaypoints?: readonly InteriorWaypoint[];
  interiors?: readonly import('./building-assets').FurnitureInstance[];
  checkpoints?: readonly CityCheckpoint[];
  sites?: readonly CitySite[];
  spawn: { x: number; y: number; z: number };
  terrain?: CityTerrain;
  plannedGround?: import('./planned-ground').PlannedGround;
  plannedCampaign?: import('./planned-checkpoint').PlannedCampaign;
  elimination?: import('./elimination').EliminationLayout;
  packing?: { available: number; occupied: number };
  buildings: readonly (UrbanRect & { material: Material; floors?: readonly number[] })[];
  solids: readonly Solid[];
  blocks: Block[];
  windows: readonly CityWindow[];
  stairs: readonly { x: number; from: number; to: number; width: number; height: number; base?: number; slab?: number }[];
  wrecks: readonly { x: number; z: number; yaw: number; kind?: VehicleKind }[];
  roads: readonly (UrbanRect & { main?: boolean; angle?: number })[];
  plazas: readonly UrbanRect[];
  squads: readonly { team: 'friendly' | 'hostile'; x: number; z: number }[];
};
export const cqbSolids: Solid[] = [];
const cqbWindows: CityWindow[] = [];
const cqbDoorways: Doorway[] = [];
const cqbInteriorWaypoints: InteriorWaypoint[] = [];
export const cqbStairs: { x: number; from: number; to: number; width: number; height: number; base?: number }[] = [];

function solid(x: number, z: number, width: number, depth: number, base: number, height: number,
  material: Material, kind: Block['kind'] = 'house', visualOnly = false, holdCover?: Block['holdCover']) {
  cqbSolids.push({ x, z, width, depth, base, height, y: base + height / 2, material, kind, visualOnly, holdCover });
}

export const cqbBuildings = [
  { x: -112, z: -23, w: 18, d: 14, material: 'sandstone' },
  { x: -76, z: -32, w: 19, d: 16, material: 'plaster' },
  { x: -29, z: -20, w: 18, d: 14, material: 'adobe' },
  { x: 18, z: -31, w: 22, d: 17, material: 'sandstone' },
  { x: 59, z: -21, w: 18, d: 14, material: 'plaster' },
  { x: 108, z: -32, w: 20, d: 16, material: 'adobe' },
  { x: -106, z: 32, w: 20, d: 15, material: 'adobe' },
  { x: -54, z: 23, w: 18, d: 14, material: 'sandstone' },
  { x: -12, z: 33, w: 20, d: 15, material: 'plaster' },
  { x: 35, z: 22, w: 18, d: 14, material: 'adobe' },
  { x: 75, z: 34, w: 19, d: 14, material: 'sandstone' },
  { x: 122, z: 22, w: 18, d: 14, material: 'plaster' },
] as const;

const floor = 3;
const thickness = .36;
for (const { x, z, w, d, material } of cqbBuildings) {
  // Local z is mirrored so the main entrances always face the street.
  const side = Math.sign(z);
  solid(x, z, w, d, -.18, .195, 'tile', 'structure');
  const put = (lx: number, lz: number, width: number, depth: number, base: number, height: number,
    color: Material = material, kind: Block['kind'] = 'house', holdCover?: Block['holdCover']) =>
    solid(x + lx, z + side * lz, width, depth, base, height, color, kind, false, holdCover);
  for (const level of [0, floor]) {
    const height = level === 0 ? floor - .22 : floor;
    for (const face of [-d / 2, d / 2]) {
      const openings = [
        { x: -w * .29, w: 1.6, bottom: .92, top: 2.16 },
        ...(level === 0 ? [{ x: 0, w: 1.65, bottom: 0, top: 2.26 }] : []),
        { x: w * .27, w: 1.6, bottom: .92, top: 2.16 },
      ];
      let start = -w / 2;
      for (const opening of openings) {
        const left = opening.x - opening.w / 2;
        put((start + left) / 2, face, left - start, thickness, level, height, material, 'house', opening.bottom === 0 || start > -1 ? 'door' : undefined);
        if (opening.bottom) {
          put(opening.x, face, opening.w, thickness, level, opening.bottom, material, 'house', 'window');
          cqbWindows.push({ x: x + opening.x, z: z + side * face, normal: 'z', width: opening.w,
            thickness, sill: level + opening.bottom });
        } else cqbDoorways.push({ x: x + opening.x, y: level, z: z + side * face, dx: 0, dz: side, width: opening.w });
        put(opening.x, face, opening.w, thickness, level + opening.top, height - opening.top, 'timber');
        start = left + opening.w;
      }
      put((start + w / 2) / 2, face, w / 2 - start, thickness, level, height);
    }
    for (const edge of [-w / 2, w / 2]) put(edge, 0, thickness, d, level, height);
    // An open doorway connects the front and rear rooms on both floors.
    cqbDoorways.push({ x, y: level, z, dx: 0, dz: side, width: 1.9 });
    for (const offset of [-d / 4, d / 4]) cqbInteriorWaypoints.push({ x, y: level, z: z + offset });
    const partitionEnd = w / 2 - 2.15;
    put((-w / 2 - .95) / 2, 0, w / 2 - .95, .24, level, height);
    put((.95 + partitionEnd) / 2, 0, partitionEnd - .95, .24, level, height);
    put(0, 0, 1.9, .24, level + 2.24, height - 2.24, 'timber');
  }

  // Floor around an open stairwell, with the upper landing at its rear.
  const stairX = w / 2 - 1.18, stairStart = -3.35, stairEnd = 2.65;
  const floorEdge = w / 2 - 2.18;
  put((-w / 2 + floorEdge) / 2, 0, w - 2.18, d, floor - .22, .22, 'mortar', 'structure');
  for (const [from, to] of [[-d / 2, stairStart], [stairEnd, d / 2]]) {
    put((floorEdge + w / 2) / 2, (from + to) / 2, 2.18, to - from, floor - .22, .22, 'mortar', 'structure');
  }
  const steps = 15, tread = (stairEnd - stairStart) / steps;
  cqbStairs.push({ x: x + stairX, from: z + side * stairStart, to: z + side * stairEnd, width: 1.72, height: floor });
  for (let i = 0; i < steps; i += 1) {
    solid(x + stairX, z + side * (stairStart + (i + .5) * tread), 1.72, tread,
      0, (i + .5) * floor / steps, 'mortar', 'structure', true);
  }
  put(floorEdge, (stairStart + stairEnd) / 2, .16, stairEnd - stairStart, floor, .92, 'timber', 'fence');
  put(0, 0, w + .55, d + .55, 2 * floor, .24, 'mortar', 'structure');
}

for (const [x, z, w, d, height] of [
  [-120, -12, 13, .55, .88], [-88, -17, .55, 9, 1.4], [-49, -12, 10, .55, 1.92],
  [-8, -16, .55, 14, 1.1], [44, -10, 11, .55, 1.28], [80, -16, .55, 13, 2.05],
  [124, -15, 14, .55, .98], [-116, 14, 12, .55, 1.42], [-72, 17, .55, 11, .94],
  [-34, 13, 15, .55, 1.85], [9, 17, .55, 10, .92], [54, 13, 11, .55, 1.62],
  [96, 10, .55, 7, .93], [128, 13, 10, .55, .86],
]) solid(x, z, w, d, 0, height, 'sandWall', 'fence');

export const cqbBlocks: Block[] = [
  ...cqbSolids.filter(solid => !solid.visualOnly),
  ...cqbWrecks.map(({ x, z, yaw }): Block => {
    const crosswise = Math.abs(Math.sin(yaw)) > .5;
    return { x, z, y: 1.03, height: 2.06, width: crosswise ? 6.95 : 3.25,
      depth: crosswise ? 3.25 : 6.95, base: 0, kind: 'rock' };
  }),
];
const testInteriors: FurnitureInstance[] = [];
for (const [index, building] of cqbBuildings.entries()) {
  const buildingId = `cqb-${index}`;
  for (const y of [0, 3, 6.24]) for (const side of [-1, 1]) {
    const roomId = `${buildingId}|${y}|${side}`;
    const choices = y > 6
      ? [['patioSet', -2.5, 2.75], ['pottedPlant', -5.8, 4.95]] as const
      : [['sofa', -5.3, 3.7], ['coffeeTable', -3.2, 3.9], ['cardboardBoxes', -5.9, 5.4],
        ['pottedPlant', -2.4, 5.15], ['bookshelf', -7.15, 3.1], ['armchair', 3.9, 4.7]] as const;
    for (const [kind, dx, dz] of choices) {
      const [w, d] = furnitureSizes[kind];
      const item: FurnitureInstance = { id: `${roomId}|${kind}`, buildingId, roomId, kind, w, d,
        x: building.x + dx, z: building.z + side * dz, y: y + .015, yaw: side < 0 ? 0 : Math.PI, variant: (index + y + side + 1) % 4 | 0 };
      testInteriors.push(item);
      const block = furnitureBlock(item);
      if (block) cqbBlocks.push(block);
    }
  }
}
for (const side of [-1, 1]) {
  cqbBlocks.push(
    { x: side * 150.5, z: 0, y: 24, width: 1, depth: 102, height: 50, kind: 'boundary' },
    { x: 0, z: side * 50.5, y: 24, width: 300, depth: 1, height: 50, kind: 'boundary' },
  );
}

export const testCity: UrbanLayout = dressAuthoredAlleys({
  size: cqbSize, spawn: cqbSpawn, buildings: cqbBuildings, solids: cqbSolids, blocks: cqbBlocks, windows: cqbWindows,
  doorways: cqbDoorways, interiorWaypoints: cqbInteriorWaypoints, interiors: testInteriors,
  stairs: cqbStairs, wrecks: cqbWrecks, roads: [{ x: 0, z: 0, w: 620, d: cqbSize.road, main: true }], plazas: [], squads: [],
  checkpoints: [{ name: 'A', x: -12, y: 0, z: 30, floors: 2, cells: [{ x: -12, z: 33, w: 19.6, d: 14.6 }] }],
});
