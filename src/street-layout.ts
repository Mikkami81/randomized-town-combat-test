import type { UrbanLayout, UrbanRect } from './cqb';
import { cityGround, citySeed } from './city-terrain';
import { seededRandom } from './terrain';

const sizes = {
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
} as const;
export type StreetAsset = keyof typeof sizes;
export type StreetProp = UrbanRect & { kind: StreetAsset; y: number; yaw: number; height: number; variant: number; solid: boolean; roadCover?: boolean };

export function streetFootprint({ x, z, w, d, yaw }: StreetProp): UrbanRect {
  const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
  return { x, z, w: w * c + d * s, d: w * s + d * c };
}

export function overlaps(a: UrbanRect, b: UrbanRect, gap = 0) {
  return Math.abs(a.x - b.x) < (a.w + b.w) * .5 + gap && Math.abs(a.z - b.z) < (a.d + b.d) * .5 + gap;
}

export function streetProps(layout: UrbanLayout, lampsOnly = false) {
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
