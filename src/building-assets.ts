import type { Block } from './arena';
import type { Doorway, InteriorWaypoint } from './building-navigation';
import type { CitySite, CityWindow, Material, Solid, UrbanLayout, UrbanRect } from './cqb';
import { citySeed } from './city-terrain';
import { seededRandom } from './terrain';

export const buildingGrid = 10;
export const buildingStorey = 3;
export type DistrictTheme = 'courtyard' | 'residential' | 'selfbuilt' | 'market';
export function buildingExterior(theme: DistrictTheme, random: () => number): Material {
  const palette = theme === 'courtyard' ? ['sandstone', 'plaster'] as const
    : theme === 'selfbuilt' ? ['brick', 'concrete', 'mortar'] as const
    : theme === 'market' ? ['plaster', 'concrete', 'sandstone'] as const
    : ['plaster', 'concrete', 'bluePaint', 'greenPaint'] as const;
  return palette[Math.floor(random() * palette.length)];
}
export type BuildingUse = 'home' | 'shop' | 'police' | 'mosque' | 'government' | 'mall';
type Cell = { ix: number; iz: number; x: number; z: number };
type Footprint = readonly (readonly [number, number])[];
type Facade = 'screen' | 'arcade' | 'shutters' | 'workshop' | 'balcony' | 'pilasters' | 'canopy' | 'ribbon';
type Roof = 'laundry' | 'pergola' | 'service' | 'terrace' | 'clerestory' | 'stepped';
type BuildingForm = {
  facade: Facade; roof: Roof; plan: 'open' | 'rooms' | 'hall';
};
const footprints: readonly Footprint[] = [
  [[0, 0]], [[0, 0], [1, 0]], [[0, 0], [0, 1]],
  [[0, 0], [1, 0], [0, 1]], [[0, 0], [1, 0], [0, 1], [1, 1]],
  [[0, 0], [1, 0], [2, 0]], [[0, 0], [1, 0], [2, 0], [0, 1]],
  [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1]],
  [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]],
];
export type BuildingAsset = {
  id: string; theme: DistrictTheme; use: BuildingUse; footprint: Footprint;
  levels: number; access: 'open' | 'lobby' | 'closed'; variant: number; form?: BuildingForm;
};
const themes: DistrictTheme[] = ['courtyard', 'residential', 'selfbuilt', 'market'];
const forms = [
  ['screen-house',       0, 1, 'screen',    'laundry',    'rooms'],
  ['arched-house',       0, 2, 'arcade',    'pergola',    'open'],
  ['shutter-house',      0, 2, 'shutters',  'service',    'hall'],
  ['repair-shop',        0, 1, 'workshop',  'clerestory', 'open'],
  ['narrow-balcony',     0, 3, 'balcony',   'terrace',    'rooms'],
  ['corner-canopy',      0, 1, 'canopy',    'pergola',    'hall'],
  ['double-front',       1, 2, 'shutters',  'laundry',    'rooms'],
  ['deep-row-house',     2, 2, 'screen',    'stepped',    'hall'],
  ['corner-arcade',      1, 2, 'arcade',    'terrace',    'open'],
  ['attached-workshop',  2, 1, 'workshop',  'service',    'open'],
  ['pilaster-townhouse', 1, 3, 'pilasters', 'stepped',    'rooms'],
  ['garden-pair',        2, 2, 'balcony',   'pergola',    'hall'],
  ['garden-elbow',       3, 2, 'screen',    'stepped',    'rooms'],
  ['corner-galleries',  3, 3, 'balcony',   'terrace',    'hall'],
  ['covered-row',        5, 1, 'canopy',    'clerestory', 'open'],
  ['workshop-row',       5, 2, 'workshop',  'service',    'open'],
  ['arched-elbow',       3, 2, 'arcade',    'pergola',    'hall'],
  ['terraced-row',       5, 3, 'ribbon',    'stepped',    'rooms'],
  ['square-court',       4, 2, 'arcade',    'terrace',    'open'],
  ['split-wing',         6, 3, 'balcony',   'stepped',    'rooms'],
  ['workshop-court',     6, 1, 'workshop',  'clerestory', 'open'],
  ['shaded-hall',        4, 2, 'canopy',    'pergola',    'hall'],
  ['service-block',      4, 2, 'pilasters', 'service',    'hall'],
  ['residential-wing',   6, 3, 'ribbon',    'laundry',    'rooms'],
] as const satisfies readonly (readonly [string, number, number, Facade, Roof, BuildingForm['plan']])[];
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
  ...themes.flatMap(theme => forms.map(([name, shape, levels, facade, roof, plan], variant): BuildingAsset => ({
    id: `${theme}-${name}`, theme, footprint: footprints[shape], levels, variant,
    use: theme === 'market' || facade === 'workshop' || facade === 'canopy' && theme === 'selfbuilt' ? 'shop' : 'home',
    access: facade === 'workshop' || facade === 'canopy' ? 'lobby' : 'open',
    form: { facade, roof, plan },
  }))),
];

export type RoomUse = 'living' | 'bedroom' | 'kitchen' | 'bathroom' | 'hall' | 'shop' | 'office' | 'prayer';
export const pushMidriseCatalogue: readonly BuildingAsset[] = [4, 5, 6, 7].flatMap(levels =>
  (['market', 'residential'] as const).flatMap(theme => [{
    id: `push-${theme}-${levels}f`, theme, levels, use: theme === 'market' ? 'shop' : 'home',
    footprint: footprints[0], access: 'lobby', variant: levels - 4,
  }, {
    id: `push-${theme}-${levels}f-frontage`, theme, levels, use: theme === 'market' ? 'shop' : 'home',
    footprint: footprints[0], access: 'lobby', variant: levels - 4,
    form: { facade: theme === 'market' ? 'ribbon' : 'balcony', roof: levels % 2 ? 'stepped' : 'service', plan: 'hall' },
  }] satisfies BuildingAsset[]));
function midriseShell(asset: BuildingAsset, theme: DistrictTheme, levels: number, random: () => number) {
  const shells = pushMidriseCatalogue.filter(item => item.theme === theme && item.levels === levels);
  if (!shells.length) return asset;
  return { ...shells[Math.floor(random() * shells.length)], footprint: asset.footprint };
}
const assetsById = new Map(buildingCatalogue.map(asset => [asset.id, asset]));
export function plannedBuildingAsset(id: string, floors: number, seed: string) {
  const asset = assetsById.get(id)!;
  if (floors < 4) return asset;
  return midriseShell(asset, asset.theme, floors, seededRandom(citySeed(seed + '|shell')));
}
export function cityFrontageBuilding(asset: BuildingAsset, theme: DistrictTheme, random: () => number) {
  if (random() >= .78) return asset;
  const levels = 4 + Math.floor(random() ** 1.55 * 4);
  const style = theme === 'market' && random() < .76 ? 'market' : 'residential';
  return midriseShell(asset, style, levels, random);
}
export type FurnitureKind = 'sofa' | 'armchair' | 'coffeeTable' | 'diningSet' | 'bed' | 'wardrobe'
  | 'tvCabinet' | 'fridge' | 'kitchenCounter' | 'cooker' | 'sink' | 'toilet' | 'desk'
  | 'bookshelf' | 'shopShelf' | 'counter' | 'washer' | 'rug' | 'ceilingLamp' | 'nightstand'
  | 'cardboardBoxes' | 'pottedPlant' | 'patioSet';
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

type ExteriorKit = Pick<BuildingInstance['materialSlots'], 'exterior' | 'roof' | 'trim' | 'metal'>;
const exteriorKits = {
    courtyard: [['sandstone', 'timber', 'tile', 'darkMetal'], ['plaster', 'bluePaint', 'concrete', 'darkMetal'],
      ['adobe', 'sandstone', 'mortar', 'darkMetal'], ['mortar', 'greenPaint', 'tile', 'darkMetal']],
    residential: [['plaster', 'greenPaint', 'tile', 'darkMetal'], ['concrete', 'bluePaint', 'concrete', 'darkMetal'],
      ['bluePaint', 'plaster', 'mortar', 'darkMetal'], ['sandstone', 'timber', 'tile', 'darkMetal']],
    selfbuilt: [['brick', 'timber', 'mortar', 'darkMetal'], ['concrete', 'mortar', 'concrete', 'darkMetal'],
      ['mortar', 'greenPaint', 'tile', 'darkMetal'], ['adobe', 'bluePaint', 'concrete', 'darkMetal']],
    market: [['plaster', 'bluePaint', 'concrete', 'darkMetal'], ['sandstone', 'greenPaint', 'tile', 'darkMetal'],
      ['concrete', 'timber', 'mortar', 'darkMetal'], ['mortar', 'bluePaint', 'tile', 'darkMetal']],
} as const;
export function buildingAppearance(asset: BuildingAsset, random: () => number): ExteriorKit {
  if (!asset.form) return { exterior: buildingExterior(asset.theme, random), roof: 'concrete',
    trim: ['bluePaint', 'greenPaint', 'timber'][Math.floor(random() * 3)] as Material, metal: 'darkMetal' };
  const [exterior, trim, roof, metal] = exteriorKits[asset.theme][Math.floor(random() * 4)];
  return { exterior, trim, roof, metal };
}

export const furnitureSizes: Record<FurnitureKind, readonly [number, number, number]> = {
  sofa: [2.2, .85, .91], armchair: [.86, .85, .88], coffeeTable: [1.1, .62, .43],
  diningSet: [2.1, 1.9, .93], bed: [1.55, 2.2, .8], wardrobe: [1.65, .62, 2.05],
  tvCabinet: [1.5, .45, 1.25], fridge: [.72, .72, 1.78], kitchenCounter: [2.1, .66, .91],
  cooker: [.64, .65, .9], sink: [.78, .62, .9], toilet: [.48, .76, .8], desk: [1.5, 1.2, 1.15],
  bookshelf: [1.1, .38, 1.9], shopShelf: [1.4, .58, 1.8], counter: [2, .65, 1.05],
  washer: [.65, .65, .88], rug: [2.2, 1.55, .018], ceilingLamp: [.48, .48, .13],
  nightstand: [.55, .48, .58],
  cardboardBoxes: [.78, .62, .66], pottedPlant: [.54, .54, .72], patioSet: [1.8, 1.22, .86],
};

export function furnitureBlock(prop: FurnitureInstance): Block | undefined {
  if (prop.kind === 'rug' || prop.kind === 'ceilingLamp' || prop.kind === 'pottedPlant') return;
  const height = furnitureSizes[prop.kind][2];
  return { x: prop.x, z: prop.z, y: prop.y + height / 2, base: prop.y, width: prop.w, depth: prop.d, height,
    kind: 'structure', furnitureCover: height >= .65, walkLevel: prop.y - .015 };
}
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
    architecture: BuildingInstance[]; interiors: FurnitureInstance[] }, lot: readonly Cell[] = cells,
  frontage?: { x: number; z: number }) {
  const random = seededRandom(citySeed(seed));
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
  const faces = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
  const has = (cell: Cell, dx: number, dz: number) => cells.some(c => c.ix === cell.ix + dx && c.iz === cell.iz + dz);
  const doors = cells.flatMap(cell => faces.filter(([dx, dz]) => !lot.some(other =>
    other.ix === cell.ix + dx && other.iz === cell.iz + dz)).map(([dx, dz]) => ({ cell, dx, dz })));
  const doorDistance = ({ cell, dx, dz }: (typeof doors)[number]) => frontage
    ? (cell.x + dx * 5 - frontage.x) ** 2 + (cell.z + dz * 5 - frontage.z) ** 2
    : Math.abs(cell.z + dz * 6 - mainZ);
  doors.sort((a, b) => doorDistance(a) - doorDistance(b));
  const primary = doors[0];
  const exits = [primary, doors.reduce((best, door) =>
    Math.hypot(door.cell.x + door.dx * 5 - primary.cell.x - primary.dx * 5,
      door.cell.z + door.dz * 5 - primary.cell.z - primary.dz * 5) >
    Math.hypot(best.cell.x + best.dx * 5 - primary.cell.x - primary.dx * 5,
      best.cell.z + best.dz * 5 - primary.cell.z - primary.dz * 5) ? door : best)];
  const appearance = buildingAppearance(asset, random);
  const { exterior } = appearance;
  const kit: BuildingInstance['materialSlots'] = { ...appearance, interior: pick(['plaster', 'tile'] as const),
    floor: asset.theme === 'selfbuilt' ? 'concrete' : 'tile' };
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
    if (!room.accessible) return;
    output.interiors.push({ id: `${room.id}|light`, buildingId: id, roomId: room.id, kind: 'ceilingLamp',
      x: room.x, z: room.z, w: .48, d: .48, y: room.y + 2.67, yaw: 0, variant: 0 });
    if (random() < .09) return;
    const occupied: UrbanRect[] = [];
    const compact = room.w < 5;
    const reach = [3.38, 1.92];
    const slots = compact ? [[-.73, .4], [.28, -1.23], [-1.02, -1.02], [-1.02, 1.02], [-1.18, .12], [.11, -1.08], [.11, 1.08]]
      : [-1, 1].flatMap(a => [-1, 1].flatMap(b =>
        [[a * reach[0], b * reach[0]], [a * reach[0], b * reach[1]], [a * reach[1], b * reach[0]]]));
    const choices: FurnitureSlot['choices'] = [...weights[room.use],
      ['cardboardBoxes', room.use === 'shop' ? 5 : 2], ['pottedPlant', room.use === 'hall' ? 4 : 2]];
    const used = new Set<FurnitureKind>();
    for (const [index, [dx, dz]] of slots.entries()) {
      const x = room.x + dx, z = room.z + dz, yaw = dz > 0 ? Math.PI : 0;
      const slot: FurnitureSlot = { x, y: room.y, z, yaw, choices };
      room.slots.push(slot);
      let selection = random() * choices.reduce((sum, [, weight]) => sum + weight, 0);
      const selected = compact && room.use === 'bedroom' && index < 2 ? (index === 0 ? 'bed' : 'wardrobe')
        : choices.find(([, weight]) => (selection -= weight) < 0)?.[0] ?? 'empty';
      const fits = (kind: FurnitureKind) => {
        const [w, d] = furnitureSizes[kind];
        if (stair && x + w / 2 > cell.x + .85) return false;
        if (Math.abs(dx) + w / 2 > room.w / 2 - .16 || Math.abs(dz) + d / 2 > room.d / 2 - .16) return false;
        if (compact ? Math.abs(dz) - d / 2 < .56 && dx + w / 2 > .35
          : Math.abs(dx) - w / 2 < 1.35 || Math.abs(dz) - d / 2 < 1.35) return false;
        if (!compact && building.rooms.some(r => r !== room && r.level === room.level && r.w < 5
          && Math.abs(r.x - x) < (r.w + w) / 2 + .26 && Math.abs(r.z - z) < (r.d + d) / 2 + .26)) return false;
        return !occupied.some(o => Math.abs(x - o.x) < (w + o.w) / 2 + .19 && Math.abs(z - o.z) < (d + o.d) / 2 + .19);
      };
      if (selected === 'empty' && random() < .35) continue;
      const kind = selected !== 'empty' && (!used.has(selected) || selected === 'shopShelf' || selected === 'rug') && fits(selected)
        ? selected : (['pottedPlant', 'cardboardBoxes', 'nightstand'] as const).find(fits);
      if (!kind) continue;
      const [w, d] = furnitureSizes[kind];
      slot.selected = kind; used.add(kind); occupied.push({ x, z, w, d });
      output.interiors.push({ id: `${room.id}|${room.slots.length}`, buildingId: id, roomId: room.id,
        kind, x, z, w, d, y: room.y + .015, yaw, variant: Math.floor(random() * 4) });
    }
  };
  const form = asset.form;
  const facade = form?.facade;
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
        const span = entry ? facade === 'workshop' ? 3.9 : 2.4 : joined ? 2.6
          : facade === 'ribbon' ? 3.35 : facade === 'screen' ? 1.55 : 2;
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
        if (facade === 'arcade' || !form && asset.theme === 'courtyard') {
          put(x + dx * 5.12, z + dz * 5.12, dx ? .18 : span + .25, dz ? .18 : span + .25,
            base + 1.78, .62, 'sandstone', 'structure', true, 'arch', dx ? Math.PI / 2 : 0);
        }
        if ((facade === 'workshop' || !form && asset.theme === 'selfbuilt') && (level + asset.variant) % 2 === 0)
          put(x + dx * 5.035 + dz * 2.6, z + dz * 5.035 - dx * 2.6, dx ? .045 : 2.1, dz ? .045 : 2.1,
            base + .35, .85, 'brick', 'structure', true);
        if (level === 0 && (asset.use === 'shop' || facade === 'canopy')) {
          const reach = facade === 'canopy' ? .95 : .65;
          const width = facade === 'workshop' ? 4.5 : facade === 'canopy' ? 8.1 : 5.8;
          put(x + dx * (5 + reach), z + dz * (5 + reach), dx ? reach * 2 : width, dz ? reach * 2 : width,
            base + 2.38, .13, kit.trim, 'structure', true);
        }
        if (level > 0 && dz && (facade === 'balcony' || !form && asset.theme === 'residential' && (level + asset.variant) % 2 === 0)) {
          put(x, z + dz * 5.65, 3.2, 1.35, base - .16, .16, 'concrete');
          put(x, z + dz * 6.25, 3.2, .075, base + .8, .06, kit.metal, 'structure', true);
          for (const side of [-1, 1]) put(x + side * 1.55, z + dz * 5.65, .075, 1.3, base + .8, .06, kit.metal, 'structure', true);
          for (let post = -3; post <= 3; post++) put(x + post * .49, z + dz * 6.25, .045, .045, base, .86, kit.metal, 'structure', true);
        }
        if (!entry && facade === 'shutters') for (const side of [-1, 1])
          put(x + dx * 5.2 + dz * side * (span / 2 + .38), z + dz * 5.2 - dx * side * (span / 2 + .38),
            dx ? .12 : .62, dz ? .12 : .62, base + 1, 1.18, kit.trim, 'structure', true);
        if (facade === 'pilasters' || facade === 'screen') for (const offset of [-3.85, 3.85])
          put(x + dx * 5.19 + dz * offset, z + dz * 5.19 - dx * offset,
            dx ? .25 : .43, dz ? .25 : .43, base, 2.83, facade === 'pilasters' ? kit.trim : 'sandstone', 'structure', true);
        if (facade === 'ribbon') for (const height of [.82, 2.20])
          put(x + dx * 5.18, z + dz * 5.18, dx ? .36 : 8.5, dz ? .36 : 8.5,
            base + height, .12, kit.trim, 'structure', true);
      }
      const slab = base + 2.82;
      if (!stair) put(x, z, 10, 10, slab, .18, level + 1 === asset.levels ? kit.roof : kit.floor);
      else {
        // Keep a 2.4 m-wide continuous stairwell and full-width landings.
        const sx = x + 2.55;
        const slabMaterial = level + 1 === asset.levels && form ? kit.roof : kit.floor;
        put(x - 1.8, z, 6.4, 10, slab, .18, slabMaterial);
        put(x + 4.4, z, 1.2, 10, slab, .18, slabMaterial);
        for (const side of [-1, 1]) put(sx, z + side * 4.1, 2.4, 1.8, slab, .18, slabMaterial);
        output.stairs.push({ x: sx, from: z - 3.15, to: z + 3.15, width: 2.2, height: 3, base, slab: .18 });
        for (let step = 0; step < 15; step++) put(sx, z - 3.15 + (step + .5) * 6.3 / 15,
          2.2, 6.3 / 15, base + (step + .5) * 3 / 15 - .18, .18, kit.roof, 'structure', true);
      }
      if (open) {
        const roomUse: RoomUse = asset.use === 'mosque' ? 'prayer' : asset.use === 'police' || asset.use === 'government' ? 'office'
          : asset.use === 'mall' || asset.use === 'shop' && level === 0 ? 'shop'
          : form?.plan === 'hall' && level === 0 ? 'hall' : level > 0 ? 'living' : pick(['living', 'kitchen', 'living'] as const);
        const main: BuildingRoom = { id: `${id}|${cell.ix}:${cell.iz}|${level}|main`, x, z, w: 9.6, d: 9.6,
          y: base, level, use: roomUse, accessible: true, slots: [] };
        building.rooms.push(main);
        building.interiorWaypoints.push({ x, y: base, z });
        if (asset.use === 'home' && (form ? form.plan === 'rooms' || form.plan === 'hall' && level > 0
          : (asset.variant + level) % 3 !== 0)) {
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
            for (const side of [-1, 1]) put(rx + 1.75, rz + side * 1.375, .16, .75,
              base, 2.84, kit.interior, 'house', false, undefined, 0, 'door');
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
      const roof = form?.roof;
      const serviceRoof = roof === 'service' || roof === 'clerestory' || roof === 'stepped';
      if (!serviceRoof) {
        put(x - 3.1, z - 2.8, 1.15, 1.15, top + .12, 1.2, 'darkMetal', 'structure', true, 'cylinder');
        put(x - 3.1, z - 2.8, 1.2, 1.2, top + 1.32, .09, 'darkMetal', 'structure', true, 'cylinder');
      }
      put(x - 3.55, z + 3.65, 1.15, .65, top + .015, .65, 'ceramic', 'structure', true);
      for (let slat = 0; slat < 5; slat++)
        put(x - 3.55, z + 3.305, .85, .035, top + .16 + slat * .07, .029, 'darkMetal', 'structure', true);
      if (serviceRoof) {
        const height = roof === 'stepped' ? 2.05 : roof === 'clerestory' ? 1.1 : 1.55;
        const width = roof === 'stepped' ? 3.7 : 2.65;
        put(x - 2.65, z - 3.45, width, 1.65, top, height, roof === 'clerestory' ? kit.trim : exterior);
        put(x - 2.65, z - 3.45, width + .28, 1.9, top + height, .16, kit.roof);
        if (roof === 'clerestory') put(x - 2.65, z - 2.6, 2.1, .08, top + .7, .3, 'glass', 'structure', true);
      }
      if (roof === 'laundry' || roof === 'pergola') {
        for (const rx of [-4.4, -.9]) for (const rz of [-1.8, 1.8])
          put(x + rx, z + rz, .11, .11, top, 2.25, kit.trim, 'structure', true);
        for (const rz of roof === 'pergola' ? [-1.8, -.9, 0, .9, 1.8] : [-1.8, 1.8])
          put(x - 2.65, z + rz, 3.6, .075, top + 2.19, .075, kit.trim, 'structure', true);
        if (roof === 'laundry') for (const rx of [-4, -2.9, -1.5])
          put(x + rx, z - 1.8, .72, .04, top + 1.52, .64, rx === -2.9 ? kit.trim : 'fabric', 'structure', true);
      }
      if (roof === 'terrace') {
        for (const rx of [-4.3, -.95]) put(x + rx, z - 1.95, .13, .13, top, 2.3, kit.metal, 'structure', true);
        put(x - 2.65, z - 2.72, 3.65, 1.9, top + 2.26, .09, 'fabric', 'structure', true);
      }
    }
    if (asset.access === 'open' && asset.use !== 'mosque' && random() < .72) {
      const roof: BuildingRoom = { id: `${id}|${cell.ix}:${cell.iz}|roof`, x, z, w: 9.6, d: 9.6,
        y: top, level: asset.levels, use: 'living', accessible: true, slots: [] };
      building.rooms.push(roof);
      for (const [kind, dx, dz] of [['patioSet', -2.86, .65], ['pottedPlant', -4, 2.66],
        ['cardboardBoxes', -3.85, -1.43]] as const) {
        const [w, d] = furnitureSizes[kind], yaw = 0;
        roof.slots.push({ x: x + dx, z: z + dz, y: top, yaw, choices: [[kind, 1]], selected: kind });
        output.interiors.push({ id: `${roof.id}|${kind}`, roomId: roof.id, buildingId: id, kind, w, d,
          x: x + dx, z: z + dz, y: top + .015, yaw, variant: Math.floor(random() * 4) });
      }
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
