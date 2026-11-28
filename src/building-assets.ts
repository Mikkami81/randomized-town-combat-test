import type { Block } from './arena';
import type { Doorway, InteriorWaypoint } from './building-navigation';
import type { CitySite, CityWindow, Material, Solid, UrbanLayout, UrbanRect } from './cqb';
import { citySeed } from './city-terrain';
import { seededRandom } from './terrain';

export const buildingGrid = 10;
export const buildingStorey = 3;
export type DistrictTheme = 'courtyard' | 'residential' | 'selfbuilt' | 'market';
export type BuildingUse = 'home' | 'shop' | 'police' | 'mosque' | 'government' | 'mall';
type Cell = { ix: number; iz: number; x: number; z: number };
type Footprint = readonly (readonly [number, number])[];
const footprints: readonly Footprint[] = [
  [[0, 0]], [[0, 0], [1, 0]], [[0, 0], [0, 1]],
  [[0, 0], [1, 0], [0, 1]], [[0, 0], [1, 0], [0, 1], [1, 1]],
  [[0, 0], [1, 0], [2, 0]], [[0, 0], [1, 0], [2, 0], [0, 1]],
  [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1]],
  [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]],
];
export type BuildingAsset = {
  id: string; theme: DistrictTheme; use: BuildingUse; footprint: Footprint;
  levels: number; access: 'open' | 'lobby' | 'closed'; variant: number;
};
const themes: DistrictTheme[] = ['courtyard', 'residential', 'selfbuilt', 'market'];
export const buildingCatalogue: readonly BuildingAsset[] = [
  ...themes.flatMap((theme, t) => footprints.map((footprint, i): BuildingAsset => ({
    id: `${theme}-${i + 1}`, theme, use: theme === 'market' ? 'shop' : 'home', footprint,
    levels: 1 + (i + t) % 3, access: i === 5 ? 'closed' : 'open', variant: i,
  }))),
  ...(['police', 'mosque', 'government', 'mall'] as const).flatMap((use, k) => [0, 1, 2].map((variant): BuildingAsset => ({
    id: `${use}-${variant + 1}`, theme: 'market', use, footprint: footprints[[5, 6, 8][variant]],
    levels: use === 'mosque' ? 1 : 1 + (variant + k) % 3,
    access: variant === 2 ? 'closed' : 'lobby', variant,
  }))),
];

export type RoomUse = 'living' | 'bedroom' | 'kitchen' | 'bathroom' | 'hall' | 'shop' | 'office' | 'prayer';
export const pushMidriseCatalogue: readonly BuildingAsset[] = [4, 5, 6, 7].flatMap(levels =>
  (['market', 'residential'] as const).map(theme => ({
    id: `push-${theme}-${levels}f`, theme, levels, use: theme === 'market' ? 'shop' : 'home',
    footprint: footprints[0], access: 'lobby', variant: levels - 4,
  })));
export function cityFrontageBuilding(asset: BuildingAsset, theme: DistrictTheme, random: () => number) {
  if (random() >= .78) return asset;
  const levels = 4 + Math.floor(random() ** 1.55 * 4);
  const style = theme === 'market' && random() < .76 ? 'market' : 'residential';
  const shell = pushMidriseCatalogue.find(a => a.theme === style && a.levels === levels)!;
  return { ...shell, footprint: asset.footprint };
}
export type FurnitureKind = 'sofa' | 'armchair' | 'coffeeTable' | 'diningSet' | 'bed' | 'wardrobe'
  | 'tvCabinet' | 'fridge' | 'kitchenCounter' | 'cooker' | 'sink' | 'toilet' | 'desk'
  | 'bookshelf' | 'shopShelf' | 'counter' | 'washer' | 'rug' | 'ceilingLamp' | 'nightstand';
export type FurnitureInstance = UrbanRect & { id: string; buildingId: string; roomId: string;
  kind: FurnitureKind; y: number; yaw: number; variant: number };
export type FurnitureSlot = { x: number; y: number; z: number; yaw: number;
  choices: readonly (readonly [FurnitureKind | 'empty', number])[]; selected?: FurnitureKind };
export type BuildingRoom = UrbanRect & { id: string; y: number; level: number; use: RoomUse;
  accessible: boolean; slots: FurnitureSlot[] };
export type BuildingInstance = { id: string; asset: string; theme: DistrictTheme; use: BuildingUse;
  access: BuildingAsset['access']; levels: number; y: number; cells: UrbanRect[];
  entrance: { x: number; z: number; dx: number; dz: number };
  doorways: Doorway[];
  interiorWaypoints: InteriorWaypoint[];
  materialSlots: { exterior: Material; interior: Material; floor: Material; roof: Material; trim: Material; metal: Material };
  rooms: BuildingRoom[] };

export const furnitureSizes: Record<FurnitureKind, readonly [number, number, number]> = {
  sofa: [2.2, .85, .91], armchair: [.86, .85, .88], coffeeTable: [1.1, .62, .43],
  diningSet: [2.1, 1.9, .93], bed: [1.55, 2.2, .8], wardrobe: [1.65, .62, 2.05],
  tvCabinet: [1.5, .45, 1.25], fridge: [.72, .72, 1.78], kitchenCounter: [2.1, .66, .91],
  cooker: [.64, .65, .9], sink: [.78, .62, .9], toilet: [.48, .76, .8], desk: [1.5, 1.2, 1.15],
  bookshelf: [1.1, .38, 1.9], shopShelf: [1.4, .58, 1.8], counter: [2, .65, 1.05],
  washer: [.65, .65, .88], rug: [2.2, 1.55, .018], ceilingLamp: [.48, .48, .13],
  nightstand: [.55, .48, .58],
};
const weights: Record<RoomUse, readonly (readonly [FurnitureKind | 'empty', number])[]> = {
  living: [['sofa', 5], ['armchair', 2], ['tvCabinet', 3], ['bookshelf', 1], ['coffeeTable', 2], ['diningSet', 2], ['empty', 4]],
  bedroom: [['bed', 6], ['wardrobe', 4], ['desk', 1], ['nightstand', 2], ['empty', 4]],
  kitchen: [['kitchenCounter', 5], ['fridge', 3], ['cooker', 3], ['washer', 1], ['empty', 3]],
  bathroom: [['toilet', 4], ['sink', 4], ['washer', 1], ['empty', 3]],
  hall: [['armchair', 1], ['bookshelf', 1], ['empty', 8]],
  shop: [['shopShelf', 5], ['counter', 3], ['fridge', 1], ['empty', 3]],
  office: [['desk', 5], ['bookshelf', 3], ['armchair', 1], ['empty', 4]],
  prayer: [['rug', 8], ['bookshelf', 1], ['empty', 4]],
};

// Theme changes happen at road divisions, not independently on each house.
export function districtTheme(seed: string, x: number, z: number, mainZ: number, junctions: readonly number[]): DistrictTheme {
  if (Math.abs(z - mainZ) < 30) return 'market';
  const strip = junctions.filter(j => j < x).length;
  const row = z < mainZ ? -1 : 1;
  return themes[(citySeed(`${seed}|district|${strip}|${row}`) >>> 0) % 3];
}

export function fitBuilding(available: readonly Cell[], asset: BuildingAsset, anchor: Cell, rotate: boolean) {
  const cells: Cell[] = [];
  for (const [u, v] of asset.footprint) {
    const ix = anchor.ix + (rotate ? v : u), iz = anchor.iz + (rotate ? u : v);
    const cell = available.find(c => c.ix === ix && c.iz === iz);
    if (!cell) return undefined;
    cells.push(cell);
  }
  return cells;
}

export function createBuilding(asset: BuildingAsset, cells: readonly Cell[], ground: number, mainZ: number,
  seed: string, output: { solids: Solid[]; buildings: UrbanLayout['buildings'][number][];
    windows: CityWindow[]; stairs: UrbanLayout['stairs'][number][]; sites: CitySite[];
    architecture: BuildingInstance[]; interiors: FurnitureInstance[] }, lot: readonly Cell[] = cells) {
  const random = seededRandom(citySeed(seed));
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
  const faces = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
  const has = (cell: Cell, dx: number, dz: number) => cells.some(c => c.ix === cell.ix + dx && c.iz === cell.iz + dz);
  const doors = cells.flatMap(cell => faces.filter(([dx, dz]) => !lot.some(other =>
    other.ix === cell.ix + dx && other.iz === cell.iz + dz)).map(([dx, dz]) => ({ cell, dx, dz })));
  doors.sort((a, b) => Math.abs(a.cell.z + a.dz * 6 - mainZ) - Math.abs(b.cell.z + b.dz * 6 - mainZ));
  const primary = doors[0];
  const exits = [primary, doors.reduce((best, door) =>
    Math.hypot(door.cell.x + door.dx * 5 - primary.cell.x - primary.dx * 5,
      door.cell.z + door.dz * 5 - primary.cell.z - primary.dz * 5) >
    Math.hypot(best.cell.x + best.dx * 5 - primary.cell.x - primary.dx * 5,
      best.cell.z + best.dz * 5 - primary.cell.z - primary.dz * 5) ? door : best)];
  const exterior: Material = asset.theme === 'courtyard' ? pick(['sandstone', 'plaster'] as const)
    : asset.theme === 'selfbuilt' ? pick(['brick', 'concrete', 'mortar'] as const)
    : asset.theme === 'market' ? pick(['plaster', 'concrete', 'sandstone'] as const)
    : pick(['plaster', 'concrete', 'bluePaint', 'greenPaint'] as const);
  const kit: BuildingInstance['materialSlots'] = { exterior, interior: pick(['plaster', 'tile'] as const),
    floor: asset.theme === 'selfbuilt' ? 'concrete' : 'tile', roof: 'concrete',
    trim: pick(['bluePaint', 'greenPaint', 'timber'] as const), metal: 'darkMetal' };
  const id = `${seed}|${asset.id}`;
  const building: BuildingInstance = { id, asset: asset.id, theme: asset.theme, use: asset.use,
    access: asset.access, levels: asset.levels, y: ground, materialSlots: kit, rooms: [], doorways: [], interiorWaypoints: [],
    cells: cells.map(c => ({ x: c.x, z: c.z, w: 10, d: 10 })),
    entrance: { x: primary.cell.x + primary.dx * 5, z: primary.cell.z + primary.dz * 5, dx: primary.dx, dz: primary.dz } };
  output.architecture.push(building);
  const put = (x: number, z: number, w: number, d: number, base: number, h: number, material: Material,
    kind: Block['kind'] = 'structure', visualOnly = false, shape?: Solid['shape'], yaw = 0, holdCover?: Block['holdCover']) => {
    if (w <= 0 || d <= 0 || h <= 0) return;
    output.solids.push({ x, z, y: base + h / 2, width: w, depth: d, height: h, base, material, kind, visualOnly, shape, yaw, holdCover,
      walkLevel: kind === 'house' || kind === 'fence' ? ground + Math.floor((base - ground + .01) / 3) * 3 : undefined });
  };
  if (asset.access !== 'closed') output.sites.push({ x: primary.cell.x + primary.dx * 3.7,
    z: primary.cell.z + primary.dz * 3.7, y: ground, floors: asset.access === 'lobby' ? 1 : asset.levels, cells: building.cells });
  const furnishing = (room: BuildingRoom, cell: Cell, stair: boolean) => {
    if (!room.accessible || random() < .18) return;
    const occupied: UrbanRect[] = [];
    const slots = room.w < 5 ? [[room.x, room.z, 0], [room.x, room.z + 1, Math.PI]]
      : [[cell.x - 3.3, cell.z - 3.3, 0], [cell.x + 3.3, cell.z - 3.3, 0],
        [cell.x - 3.3, cell.z + 3.3, Math.PI], [cell.x + 3.3, cell.z + 3.3, Math.PI]];
    const used = new Set<FurnitureKind>();
    for (const [x, z, yaw] of slots) {
      if (stair && x > cell.x + .8) continue;
      if (room.w > 5 && building.rooms.some(r => r !== room && r.level === room.level && r.w < 5
        && Math.abs(r.x - x) < r.w / 2 + .2 && Math.abs(r.z - z) < r.d / 2 + .2)) continue;
      const choices = weights[room.use];
      const slot: FurnitureSlot = { x, y: room.y, z, yaw, choices };
      room.slots.push(slot);
      let selection = random() * choices.reduce((sum, [, weight]) => sum + weight, 0);
      const kind = choices.find(([, weight]) => (selection -= weight) < 0)?.[0] ?? 'empty';
      if (kind === 'empty' || used.has(kind) && kind !== 'shopShelf' && kind !== 'rug') continue;
      const [w, d] = furnitureSizes[kind];
      if (Math.abs(x - room.x) + w / 2 > room.w / 2 - .22 || Math.abs(z - room.z) + d / 2 > room.d / 2 - .22) continue;
      if (Math.abs(x - cell.x) - w / 2 < 1.35 || Math.abs(z - cell.z) - d / 2 < 1.35) continue;
      if (occupied.some(o => Math.abs(x - o.x) < (w + o.w) / 2 + .3 && Math.abs(z - o.z) < (d + o.d) / 2 + .3)) continue;
      slot.selected = kind; used.add(kind); occupied.push({ x, z, w, d });
      output.interiors.push({ id: `${room.id}|${room.slots.length}`, buildingId: id, roomId: room.id,
        kind, x, z, w, d, y: room.y + .015, yaw, variant: Math.floor(random() * 4) });
    }
    if (room.slots.some(slot => slot.selected) && random() < .55) {
      output.interiors.push({ id: `${room.id}|light`, buildingId: id, roomId: room.id, kind: 'ceilingLamp',
        x: room.x, z: room.z, w: .48, d: .48, y: room.y + 2.7, yaw: 0, variant: 0 });
    }
  };
  for (const cell of cells) {
    const { x, z } = cell, stair = asset.access === 'open' && cell === primary.cell;
    output.buildings.push({ x, z, w: 10, d: 10, material: exterior,
      floors: asset.access === 'open' ? Array.from({ length: asset.levels }, (_, i) => ground + (i + 1) * 3) : [] });
    // A 1.5 cm finish avoids z-fighting with the graded terrain underneath.
    put(x, z, 10, 10, ground - .18, .195, kit.floor);
    put(x, z, 10.1, 10.1, ground - .5, .32, 'concrete');
    if (asset.access === 'closed') put(x, z, 9.7, 9.7, ground, asset.levels * 3, kit.interior, 'house');
    for (let level = 0; level < asset.levels; level++) {
      const base = ground + level * 3, open = asset.access === 'open' || asset.access === 'lobby' && level === 0;
      if (asset.access === 'lobby' && level > 0) put(x, z, 9.65, 9.65, base, 2.85, kit.interior, 'house');
      for (const [dx, dz] of faces) {
        const joined = has(cell, dx, dz);
        if (joined && (dx < 0 || dz < 0)) continue;
        const entry = level === 0 && exits.some(e => e.cell === cell && e.dx === dx && e.dz === dz);
        const span = entry ? 2.4 : joined ? 2.6 : 2;
        if (open && (entry || joined)) building.doorways.push({ x: x + dx * 5, y: base, z: z + dz * 5, dx, dz, width: span });
        const along = (offset: number, width: number, y: number, h: number, mat: Material = exterior, visual = false, holdCover?: Block['holdCover']) =>
          put(x + dx * 5 + dz * offset, z + dz * 5 - dx * offset, dx ? .34 : width, dz ? .34 : width,
            y, h, mat, 'house', visual, undefined, 0, holdCover);
        for (const side of [-1, 1]) along(side * (10 + span) / 4, (10 - span) / 2, base, 2.84, joined ? kit.interior : exterior, false, entry && open ? 'door' : undefined);
        if (!entry && !joined) {
          along(0, span, base, .96, exterior, false, open ? 'window' : undefined);
          if (open) output.windows.push({ x: x + dx * 5, z: z + dz * 5, normal: dx ? 'x' : 'z', width: span, thickness: .34, sill: base + .96 });
          else along(0, span, base + .96, 1.24, asset.access === 'closed' && level === 0 ? kit.trim : 'glass');
        } else if (entry && !open) along(0, span, base, 2.25, kit.trim);
        along(0, span, base + 2.25, .59, joined ? kit.interior : exterior);
        if (joined) continue;
        // Lintels, window reveals and bands distinguish facade modules.
        for (const side of [-1, 1]) {
          put(x + dx * 5.06 + dz * side * (span / 2 + .07), z + dz * 5.06 - dx * side * (span / 2 + .07),
            dx ? .11 : .12, dz ? .11 : .12, base + (entry ? 0 : .91), entry ? 2.32 : 1.39, kit.trim, 'structure', true);
        }
        put(x + dx * 5.09, z + dz * 5.09, dx ? .16 : 10.04, dz ? .16 : 10.04, base + 2.83, .12, kit.trim, 'structure', true);
        if (asset.theme === 'courtyard') {
          put(x + dx * 5.12, z + dz * 5.12, dx ? .18 : span + .25, dz ? .18 : span + .25,
            base + 1.78, .62, 'sandstone', 'structure', true, 'arch', dx ? Math.PI / 2 : 0);
        }
        if (asset.theme === 'selfbuilt' && (level + asset.variant) % 2 === 0)
          put(x + dx * 5.035 + dz * 2.6, z + dz * 5.035 - dx * 2.6, dx ? .045 : 2.1, dz ? .045 : 2.1,
            base + .35, .85, 'brick', 'structure', true);
        if (level === 0 && asset.use === 'shop') {
          put(x + dx * 5.65, z + dz * 5.65, dx ? 1.35 : 5.8, dz ? 1.35 : 5.8, base + 2.35, .13, kit.trim, 'structure', true);
        }
        if (asset.theme === 'residential' && level > 0 && dz && (level + asset.variant) % 2 === 0) {
          put(x, z + dz * 5.65, 3.2, 1.35, base - .16, .16, 'concrete');
          put(x, z + dz * 6.25, 3.2, .075, base + .8, .06, kit.metal, 'structure', true);
          for (const side of [-1, 1]) put(x + side * 1.55, z + dz * 5.65, .075, 1.3, base + .8, .06, kit.metal, 'structure', true);
          for (let post = -3; post <= 3; post++) put(x + post * .49, z + dz * 6.25, .045, .045, base, .86, kit.metal, 'structure', true);
        }
      }
      const slab = base + 2.82;
      if (!stair) put(x, z, 10, 10, slab, .18, level + 1 === asset.levels ? kit.roof : kit.floor);
      else {
        // Keep a 2.4 m-wide continuous stairwell and full-width landings.
        const sx = x + 2.55;
        put(x - 1.8, z, 6.4, 10, slab, .18, kit.floor);
        put(x + 4.4, z, 1.2, 10, slab, .18, kit.floor);
        for (const side of [-1, 1]) put(sx, z + side * 4.1, 2.4, 1.8, slab, .18, kit.floor);
        output.stairs.push({ x: sx, from: z - 3.15, to: z + 3.15, width: 2.2, height: 3, base, slab: .18 });
        for (let step = 0; step < 15; step++) put(sx, z - 3.15 + (step + .5) * 6.3 / 15,
          2.2, 6.3 / 15, base + (step + .5) * 3 / 15 - .18, .18, kit.roof, 'structure', true);
      }
      if (open) {
        const roomUse: RoomUse = asset.use === 'mosque' ? 'prayer' : asset.use === 'police' || asset.use === 'government' ? 'office'
          : asset.use === 'mall' || asset.use === 'shop' && level === 0 ? 'shop' : level > 0 ? 'living' : pick(['living', 'kitchen', 'living'] as const);
        const main: BuildingRoom = { id: `${id}|${cell.ix}:${cell.iz}|${level}|main`, x, z, w: 9.6, d: 9.6,
          y: base, level, use: roomUse, accessible: true, slots: [] };
        building.rooms.push(main);
        building.interiorWaypoints.push({ x, y: base, z });
        if (asset.use === 'home' && (asset.variant + level) % 3 !== 0) {
          const rz = z + (asset.variant % 2 ? -2.95 : 2.95), rx = x - 2.95;
          const accessible = random() > .25;
          const room: BuildingRoom = { id: `${main.id}|private`, x: rx, z: rz, w: 3.4, d: 3.4, y: base, level,
            use: level === 0 ? pick(['bedroom', 'bathroom', 'kitchen'] as const) : 'bedroom', accessible, slots: [] };
          building.rooms.push(room);
          if (!accessible) {
            put(rx, rz, 3.5, 3.5, base, 2.84, kit.interior, 'house');
            put(rx + 1.78, rz, .045, 1.05, base, 2.2, kit.trim, 'structure', true);
            put(rx + 1.83, rz + .35, .06, .14, base + .96, .04, 'darkMetal', 'structure', true);
          }
          else {
            // Door opens onto the central circulation cross, clear of stair landings.
            building.doorways.push({ x: rx + 1.75, y: base, z: rz, dx: 1, dz: 0, width: 2 });
            building.interiorWaypoints.push({ x: rx, y: base, z: rz });
            put(rx, rz + (rz > z ? -1.75 : 1.75), 3.5, .16, base, 2.84, kit.interior, 'house');
            for (const side of [-1, 1]) put(rx + 1.75, rz + side * 1.375, .16, .75, base, 2.84, kit.interior, 'house');
            put(rx + 1.75, rz, .16, 2, base + 2.24, .6, kit.interior, 'house');
            furnishing(room, cell, stair);
          }
        }
        furnishing(main, cell, stair);
      }
    }
    const top = ground + asset.levels * 3;
    for (const [dx, dz] of faces) if (!has(cell, dx, dz)) {
      put(x + dx * 5, z + dz * 5, dx ? .34 : 10, dz ? .34 : 10, top, .94, exterior, 'fence', false, undefined, 0, 'roof');
    }
    // Rooftop water tank and condenser; avoid stair landings.
    if (cell === cells.at(-1)) {
      put(x - 3.1, z - 2.8, 1.15, 1.15, top + .12, 1.2, 'darkMetal', 'structure', true, 'cylinder');
      put(x - 3.1, z - 2.8, 1.2, 1.2, top + 1.32, .09, 'darkMetal', 'structure', true, 'cylinder');
      put(x + 3.4, z + 3.7, 1.15, .65, top + .08, .65, 'ceramic', 'structure', true);
      put(x + 3.4, z + 3.35, .85, .03, top + .21, .36, 'darkMetal', 'structure', true);
    }
  }
  const p = primary.cell, dx = primary.dx, dz = primary.dz, top = ground + asset.levels * 3;
  if (!['home', 'shop'].includes(asset.use)) {
    const emblem: Material = asset.use === 'police' ? 'bluePaint' : asset.use === 'government' ? 'greenPaint' : 'tile';
    put(p.x + dx * 5.3, p.z + dz * 5.3, dx ? .22 : 5, dz ? .22 : 5, ground + 2.48, .5, emblem, 'structure', true);
    for (const side of [-1, 1]) put(p.x + dx * 5.6 + dz * side * 2, p.z + dz * 5.6 - dx * side * 2,
      .42, .42, ground, 2.5, 'sandstone', 'structure', true);
    if (asset.use === 'mosque') {
      put(p.x, p.z, 5.8, 5.8, top + .08, 2.6, asset.variant ? 'greenPaint' : 'sandstone', 'structure', true, 'dome');
      put(p.x - 3.65, p.z - 3.65, 1.15, 1.15, top, 4.4, 'sandstone', 'structure', true, 'cylinder');
      put(p.x - 3.65, p.z - 3.65, 1.55, 1.55, top + 3.1, .18, kit.trim, 'structure', true, 'cylinder');
      put(p.x - 3.65, p.z - 3.65, 1.2, 1.2, top + 4.4, .9, kit.trim, 'structure', true, 'dome');
    } else if (asset.use === 'mall') {
      for (const c of cells) put(c.x, c.z, 7.5, 4, top + .15, .35, 'glass', 'structure', true);
    } else if (asset.use === 'government') {
      put(p.x, p.z, 4.8, 2, top, .75, kit.trim, 'structure', true);
    } else {
      put(p.x - 3.8, p.z + 3.8, .08, .08, top, 3, 'darkMetal', 'structure', true);
      put(p.x - 3.25, p.z + 3.8, 1.1, .04, top + 2.2, .6, 'bluePaint', 'structure', true);
    }
  }
  return building;
}
