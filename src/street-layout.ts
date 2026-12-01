import type { UrbanLayout, UrbanRect } from './cqb';
import { cityGround, citySeed } from './city-terrain';
import { seededRandom } from './terrain';
import { alleyPaving } from './alley-paving';
import { roadOverlapsRect, roadPoint, type Road } from './roads';
import { bridgeHeight } from './city-bridge';
import type { Block } from './arena';

export const streetAssetSizes = {
  'wreck-shell': [4.15, 1.65, 1.23], 'masonry-stack': [2.05, .85, .89], 'tire-barricade': [1.72, .72, .87],
  lamp: [.55, .55, 5.1], stall: [2.9, 1.85, 2.3], car: [4.35, 1.88, 1.48], van: [4.7, 2.04, 2.1],
  motorcycle: [2.05, .75, 1.12], bus: [8.6, 2.65, 2.85], cart: [2.05, 1.14, 1.3],
  barricade: [2.55, .95, .98], bags: [2.35, 1.14, .85], debris: [1.55, 1.35, .42], emplacement: [2.35, 1.65, 1.14],
  'yard-wall': [5, .36, 1.8], 'yard-gate': [2.8, .24, 1.8], 'utility-pole': [.24, .24, 6.4],
  cable: [12, .05, 1], jars: [1.6, .85, .95], bicycle: [1.8, .55, 1.05],
  'trash-pile': [2.3, 1.1, .75], 'rubble-pile': [2.3, 1.2, .85],
  curb: [8, .22, .16], 'paving-patch': [3, 1.1, .04], weeds: [.65, .4, .35],
  'market-stand': [2.45, 1.25, 2.2], 'produce-crates': [2.25, .9, .66], planter: [2.25, .9, .82],
  'repair-pile': [2.25, .9, .75], 'discarded-furniture': [2.25, .9, .8], 'garden-bed': [5.4, 3.1, .65],
  hatchback: [3.75, 1.72, 1.44], pickup: [4.65, 1.93, 1.66], 'delivery-truck': [5.6, 2.18, 2.69],
  scooter: [1.9, .66, 1.14], 'water-drums': [1.28, .62, .79], 'potted-plants': [1.05, .52, .7],
  'packing-boxes': [1.24, .69, .72], 'wheelie-bin': [.72, .72, 1.05], 'bagged-rubbish': [1.27, .69, .48],
  'old-chairs': [1.35, .67, .9], 'covered-storage': [1.62, .92, 1.03], 'pallet-stack': [1.38, .82, .62],
  'ac-unit': [.82, .34, .57], 'meter-pipes': [.82, .2, 1.22], 'wall-laundry': [2.2, .34, .92],
  'scattered-litter': [1.45, .68, .06],
  'low-crate-stack': [1.42, .61, .91], 'tall-crate-stack': [1.52, .64, 1.69],
  'bulky-storage': [2.05, 1.32, 1.28],
} as const;
export type StreetAsset = keyof typeof streetAssetSizes;
export type StreetProp = UrbanRect & { kind: StreetAsset; y: number; yaw: number; height: number; variant: number; solid: boolean; roadCover?: boolean };

export function streetFootprint({ x, z, w, d, yaw }: UrbanRect & { yaw: number }): UrbanRect {
  const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
  return { x, z, w: w * c + d * s, d: w * s + d * c };
}

export function overlaps(a: UrbanRect, b: UrbanRect, gap = 0) {
  return Math.abs(a.x - b.x) < (a.w + b.w) * .5 + gap && Math.abs(a.z - b.z) < (a.d + b.d) * .5 + gap;
}

export function rectIndex<T extends UrbanRect>(items: readonly T[]) {
  const cells = new Map<string, T[]>();
  function* keys(rect: UrbanRect, margin = 0) {
    for (let z = Math.floor((rect.z - rect.d / 2 - margin) / 24); z <= Math.floor((rect.z + rect.d / 2 + margin) / 24); z++)
      for (let x = Math.floor((rect.x - rect.w / 2 - margin) / 24); x <= Math.floor((rect.x + rect.w / 2 + margin) / 24); x++)
        yield x + ':' + z;
  }
  const add = (rect: T) => {
    for (const key of keys(rect)) {
      const cell = cells.get(key);
      if (cell) cell.push(rect);
      else cells.set(key, [rect]);
    }
  };
  items.forEach(add);
  return { add, some(rect: UrbanRect, margin: number, test: (item: T) => boolean = item => overlaps(item, rect, margin)) {
    for (const key of keys(rect, margin)) if (cells.get(key)?.some(test)) return true;
    return false;
  } };
}

export function cityStreetLamps(layout: UrbanLayout, existing: readonly StreetProp[] = []) {
  const lamps: StreetProp[] = [];
  const lampIndex = rectIndex(existing.filter(prop => prop.kind === 'lamp'));
  const [w, d, height] = streetAssetSizes.lamp;
  const plan = layout.plannedGround;
  const roads: Road[] = layout.roads.map(road => road.angle === undefined && road.d > road.w
    ? { ...road, w: road.d, d: road.w, angle: Math.PI / 2 } : road);
  const obstacles = rectIndex([...layout.buildings, ...layout.plazas, ...existing.map(streetFootprint),
    ...layout.blocks.filter(block => block.kind !== 'boundary' && block.kind !== 'structure')
      .map(block => ({ x: block.x, z: block.z, w: block.width, d: block.depth }))]);
  const doors = rectIndex((layout.architecture ?? []).flatMap(building => building.doorways)
    .map(door => ({ ...door, w: 0, d: 0 })));
  const roadBounds = rectIndex(roads.map(road => ({ ...streetFootprint({ ...road, yaw: road.angle ?? 0 }), road })));
  const addRoute = (road: Road, alley: boolean) => {
    const spacing = alley ? 17 : road.main ? 26 : 22;
    if (road.w < (alley ? 3.5 : 5)) return;
    const count = Math.max(1, Math.ceil((road.w - 3) / spacing));
    for (let index = 0; index < count; index++) {
      const along = road.w * ((index + .5) / count - .5);
      const side = index % 2 === 0 ? 1 : -1;
      placement: for (const shift of [0, -2, 2]) for (const flank of [side, -side]) {
        if (Math.abs(along + shift) > road.w / 2 - 1.4) continue;
        for (const offset of alley ? [-.18] : [.72, .36, -.32]) {
          const p = roadPoint(road, along + shift, flank * (road.d / 2 + offset));
          const area = { ...p, w, d };
          const deck = plan && bridgeHeight(plan.bridges, p.x, p.z);
          const y = deck ?? (layout.terrain ? cityGround(layout.terrain, p.x, p.z) : 0);
          if (Math.abs(p.x) > layout.size.length / 2 - .7 || Math.abs(p.z) > layout.size.width / 2 - .7
            || plan && y <= plan.waterY
            || roadBounds.some(area, .16, ({ road: other }) => other !== road && roadOverlapsRect(other, area, .16))
            || obstacles.some(area, alley ? -.05 : .12)
            || doors.some(area, 1.25, door => Math.hypot(door.x - p.x, door.z - p.z) < 1.25)
            || lampIndex.some(area, 10, lamp => Math.hypot(lamp.x - p.x, lamp.z - p.z) < 10)) continue;
          // Reserve the carriageway. Only a bridge deck may use its inside edge.
          if (!alley && offset < 0 && deck === undefined) continue;
          const lamp: StreetProp = { ...area, y, height, kind: 'lamp', solid: false, variant: 0,
            yaw: (road.angle ?? 0) + (flank === 1 ? 0 : Math.PI) };
          lamps.push(lamp);
          lampIndex.add(lamp);
          break placement;
        }
      }
    }
  };
  for (const road of roads) addRoute(road, false);
  for (const alley of alleyPaving(layout.buildings)) addRoute(alley.w >= alley.d ? alley
    : { ...alley, w: alley.d, d: alley.w, angle: Math.PI / 2 }, true);
  return lamps;
}

export function alleyVehicles(layout: UrbanLayout, obstacles: readonly UrbanRect[], random: () => number,
  ground: (x: number, z: number) => number = () => 0, reserve?: (car: UrbanRect, lane: UrbanRect) => void) {
  const cars: StreetProp[] = [];
  const [w, d, height] = streetAssetSizes.hatchback;
  const chance = layout.push ? .045 : .09;
  const limit = layout.push ? 6 : 9;
  for (const alley of alleyPaving(layout.buildings)) {
    if (cars.length >= limit) break;
    const east = alley.w >= alley.d;
    const span = east ? alley.w : alley.d, width = east ? alley.d : alley.w;
    if (span < w + 1.8 || width < d + 1.85 || width > 6 || random() >= chance) continue;
    if (cars.some(car => Math.hypot(car.x - alley.x, car.z - alley.z) < 38)) continue;
    const offset = (width - d) * .5 - .08;
    const yaw = east ? 0 : Math.PI / 2;
    const along = Math.min(1.6, (span - w - 1.65) / 2);
    parking: for (const shift of [0, along, -along]) for (const side of random() < .5 ? [-1, 1] : [1, -1]) {
      const x = alley.x + (east ? shift : side * offset), z = alley.z + (east ? side * offset : shift);
      const prop: StreetProp = { x, z, w, d, yaw, y: ground(x, z), height, kind: 'hatchback',
        solid: true, variant: Math.floor(random() * 5) };
      const bounds = streetFootprint(prop);
      const lane = east
        ? { x, z: alley.z - side * (width - 1.7) / 2, w: w + 1.6, d: 1.7 }
        : { x: alley.x - side * (width - 1.7) / 2, z, w: 1.7, d: w + 1.6 };
      if (obstacles.some(rect => overlaps(rect, bounds, .18) || overlaps(rect, lane, .12))
        || layout.roads.some(road => roadOverlapsRect(road, bounds, .15))
        || layout.plazas.some(plaza => overlaps(plaza, bounds, .6))
        || Math.abs(ground(x + (east ? 1.65 : 0), z + (east ? 0 : 1.65)) -
          ground(x - (east ? 1.65 : 0), z - (east ? 0 : 1.65))) > .45) continue;
      cars.push(prop);
      reserve?.(bounds, lane);
      break parking;
    }
  }
  return cars;
}

export function alleyVehicleBlock(prop: StreetProp): Block {
  const { w, d } = streetFootprint(prop);
  return { x: prop.x, z: prop.z, y: prop.y + prop.height / 2, base: prop.y,
    height: prop.height, width: w, depth: d, kind: 'rock' };
}

export function dressAuthoredAlleys(layout: UrbanLayout) {
  const random = seededRandom(citySeed(layout.seed ?? 'cqb-alley-cars'));
  const ground = layout.terrain ? (x: number, z: number) => cityGround(layout.terrain!, x, z) : () => 0;
  const cars = alleyVehicles(layout, [...layout.buildings, ...layout.blocks.map(b =>
    ({ x: b.x, z: b.z, w: b.width, d: b.depth }))], random, ground);
  layout.streetProps = [...(layout.streetProps ?? []), ...cars];
  layout.blocks.push(...cars.map(alleyVehicleBlock));
  return layout;
}

export function streetProps(layout: UrbanLayout, lampsOnly = false) {
  if (lampsOnly) return cityStreetLamps(layout, layout.streetProps);
  const sizes = streetAssetSizes;
  const origin = layout.worldOrigin ?? { x: 0, z: 0 };
  const random = seededRandom(citySeed(`${layout.seed ?? 'CQB'}|${origin.x}|${origin.z}|street-furniture`));
  const props: StreetProp[] = [];
  const ground = layout.terrain ? (x: number, z: number) => cityGround(layout.terrain!, x, z) : () => 0;
  const roadAssets: StreetAsset[] = ['car', 'van', 'motorcycle', 'bus', 'stall', 'cart', 'bags', 'debris', 'barricade', 'emplacement'];
  const alleyAssets: StreetAsset[] = ['motorcycle', 'stall', 'cart', 'bags', 'debris', 'barricade'];
  const common: UrbanRect[] = [
    ...layout.buildings, ...layout.plazas, ...layout.wrecks.map(w => ({ ...w, w: 9, d: 4 })),
    ...layout.squads.map(p => ({ ...p, w: 20, d: 20 })),
    ...layout.blocks.filter(b => b.kind !== 'boundary').map(b => ({ x: b.x, z: b.z, w: b.width, d: b.depth })),
  ];
  const place = (kind: StreetAsset, x: number, z: number, east: boolean, side: number) => {
    const [long, wide, height] = sizes[kind];
    const w = east ? long : wide, d = east ? wide : long;
    const area = { x, z, w, d };
    if (Math.abs(x) + w / 2 > layout.size.length / 2 - 2 || Math.abs(z) + d / 2 > layout.size.width / 2 - 2) return;
    if (layout.roads.some(r => overlaps(area, r, kind === 'lamp' ? .12 : .48))
      || common.some(rect => overlaps(area, rect, kind === 'lamp' ? .28 : 1.15))
      || props.some(prop => overlaps(area, prop, kind === 'lamp' ? .6 : 1.35))
      || layout.sites?.some(p => Math.hypot(p.x - x, p.z - z) < 4.5)) return;
    const y = ground(x, z);
    const corners = [-1, 1].flatMap(dx => [-1, 1].map(dz => ground(x + dx * w * .5, z + dz * d * .5)));
    if (Math.max(...corners) - Math.min(...corners) > (kind === 'lamp' ? .55 : .7)) return;
    const yaw = east ? side > 0 ? 0 : Math.PI : side > 0 ? Math.PI / 2 : -Math.PI / 2;
    const solid = kind === 'car' || kind === 'van' || kind === 'bus' || kind === 'barricade' || kind === 'bags' || kind === 'emplacement';
    props.push({ ...area, kind, y, yaw, height, solid, variant: Math.floor(random() * 5) });
  };
  for (const road of layout.roads) {
    const east = road.w > road.d;
    const length = east ? road.w : road.d, width = east ? road.d : road.w;
    if (length < 18 || length < width * 1.4) continue;
    for (const side of [-1, 1]) {
      const start = -length / 2 + 5;
      const at = (kind: StreetAsset, along: number, offset: number) => {
        const shoulder = (width / 2 + sizes[kind][1] / 2 + offset) * side;
        place(kind, road.x + (east ? along : shoulder), road.z + (east ? shoulder : along), east, side);
      };
      if (road.main || width >= 9) for (let along = start + 4; along < length / 2 - 5; along += road.main ? 25 : 31) {
        at('lamp', along, .72);
      }
      if (lampsOnly) continue;
      const choices = road.main || width >= 9 ? roadAssets : alleyAssets;
      for (let along = start; along < length / 2 - 5; along += (road.main ? 11 : 18) + random() * 9) {
        if (!road.main && random() < .48) continue;
        const kind = choices[Math.floor(random() * choices.length)];
        at(kind, along + random() * 4, .75 + random() * .75);
      }
    }
  }
  return props;
}
