import { CylinderGeometry, DodecahedronGeometry, type BufferGeometry } from 'three';
import type { StreetProp } from './street-layout';

const drum = new CylinderGeometry(.92, 1, 1, 10);
const pot = new CylinderGeometry(1, .69, 1, 8);
const rounded = new DodecahedronGeometry(.5);
const metal = 0x626360, rubber = 0x2c2d29, wood = 0x806246;
const canvas = [0x627e8b, 0x706f57, 0xac9b7e, 0x876c61, 0x667272];
const plastic = [0x527276, 0x58694a, 0xaf9a76, 0x825f49, 0x737a73];

type Part = (x: number, y: number, z: number, width: number, height: number, depth: number,
  color: number, geometry?: BufferGeometry, roll?: number, turn?: number) => unknown;

export function addStreetDetail(prop: StreetProp, add: Part) {
  const v = prop.variant;
  const shade = plastic[v];
  switch (prop.kind) {
    case 'water-drums':
      for (const [i, x] of [-.32, .34].entries()) {
        const h = i ? .49 : .72;
        add(x, h / 2, 0, .29, h, .28, plastic[(v + i) % 5], drum);
        for (const y of [.18, .8]) add(x, h * y, 0, .302, .038, .291, shade, drum);
        add(x, h + .015, 0, .24, .035, .24, metal, drum);
        add(x + .09, h + .04, .04, .044, .018, .044, rubber, drum);
      }
      break;
    case 'potted-plants':
      for (const [i, x] of [-.29, .27].entries()) {
        const h = i ? .22 : .32;
        add(x, h / 2, 0, .22, h, .21, i ? shade : 0x9a6448, pot);
        add(x, h + .004, 0, .185, .018, .17, 0x554538, drum);
        for (let leaf = -1; leaf <= 1; leaf++)
          add(x + leaf * .08, h + .14, leaf * .04, .11, .29, .17,
            leaf ? 0x687954 : 0x8a8c55, rounded, -.53 * leaf);
      }
      break;
    case 'packing-boxes':
      for (const [i, x] of [-.3, .34, -.23].entries()) {
        const foam = (v + i) % 3 === 0;
        const y = i === 2 ? .51 : .16;
        add(x, y, 0, .48, .31, .57, foam ? 0xb8b5a6 : 0xac8b60, undefined, 0, .08 * (i - 1));
        add(x, y + .162, 0, foam ? .5 : .065, .019, .58, foam ? 0xd2cbb8 : 0x8a6447);
        add(x + .09, y + .026, .287, .13, .082, .012, 0xc9c1aa);
      }
      break;
    case 'low-crate-stack':
    case 'tall-crate-stack': {
      const tall = prop.kind === 'tall-crate-stack';
      const layers = tall ? 5 : 3;
      const layerHeight = (prop.height - .075) / layers;
      add(0, .036, 0, 1.32, .072, .59, wood);
      for (let row = 0; row < layers; row++) {
        const y = .072 + (row + .5) * layerHeight;
        const seam = .13 * Math.sin(row * 2.2 + v);
        const left = -.66 + row * .032, right = .66 - row * .04;
        for (const [i, [from, to]] of [[left, seam - .012], [seam + .012, right]].entries()) {
          const x = (from + to) / 2, w = to - from, z = .025 * Math.sin(row * 3 + i + v);
          const foam = (v + row + i) % 4 === 0;
          add(x, y, z, w, layerHeight - .013, .55, foam ? 0xbdb9ab : 0xad8c61);
          add(x, y + .039, z + .277, Math.min(w * .52, .18), .078, .006,
            foam ? 0x98624a : 0xcac1a9);
          add(x, y + layerHeight * .32, z + .278, w * .86, .017, .007,
            foam ? plastic[v] : 0x95734f);
        }
      }
      break;
    }
    case 'wheelie-bin':
      add(0, .46, 0, .59, .78, .55, shade, undefined, .025);
      add(0, .88, 0, .65, .105, .63, shade);
      add(0, .94, -.29, .47, .045, .065, metal);
      for (const x of [-.27, .27]) add(x, .11, -.2, .104, .1, .104, rubber, rounded);
      add(0, .54, .278, .21, .17, .02, 0x999281);
      break;
    case 'bagged-rubbish':
      for (const [i, x] of [-.37, .025, .36].entries()) {
        const y = .16 + (i % 2) * .07;
        add(x, y, i * .085 - .08, .47, y * 2.2, .46,
          (v + i) % 5 === 2 ? 0x727365 : 0x383936, rounded, i * .4, i);
        add(x + .03, y * 1.94, i * .085 - .08, .082, .064, .08, rubber, rounded);
      }
      break;
    case 'old-chairs':
      for (const [i, x] of [-.33, .3].entries()) {
        const color = i ? wood : shade;
        for (const dx of [-.17, .17]) for (const z of [-.18, .18])
          add(x + dx, .2, z, .045, .4, .045, color, undefined, .08 * Math.sign(dx));
        add(x, .42, 0, .41, .07, .43, color);
        for (const dx of [-.17, .17]) add(x + dx, .64, -.19, .044, .43, .052, color);
        add(x, .78, -.19, .38, .14, .055, color);
      }
      break;
    case 'covered-storage':
      add(0, .31, 0, 1.45, .58, .74, wood);
      add(-.26, .71, -.04, 1.05, .56, .92, canvas[v], rounded, -.12);
      add(.43, .49, .065, .67, .69, .77, canvas[v], rounded, .27);
      for (const x of [-.57, -.14, .36])
        add(x, .4, .37, .036, .54, .026, 0x8d7a61, undefined, .14 * x);
      break;
    case 'bulky-storage':
      add(-.12, .21, -.06, 1.75, .38, 1.09, wood);
      add(-.4, .69, .04, .98, .56, 1.06, 0xad8c61);
      add(-.45, 1.09, -.12, .75, .29, .64, 0xb9b3a0);
      add(.46, .63, -.06, .93, 1.29, 1.16, canvas[v], rounded, .12);
      add(.43, .72, .47, .055, .84, .029, metal, undefined, .12);
      for (const x of [-.62, -.24]) add(x, .77, .577, .095, .13, .015, 0xc2b393);
      break;
    case 'pallet-stack':
      for (let tier = 0; tier < 3; tier++) {
        const y = tier * .168;
        for (const x of [-.51, 0, .51]) add(x, y + .061, 0, .11, .11, .73, wood);
        for (let board = -2; board <= 2; board++)
          add(tier * .05 - .05, y + .126, board * .143, 1.2, .045, .106,
            (board + v) % 2 ? 0x9f8060 : wood, undefined, 0, tier * .034);
      }
      break;
    case 'ac-unit':
      add(0, .28, 0, .78, .49, .29, v % 2 ? 0x9a9887 : 0xb0b2a7);
      add(-.12, .28, .151, .35, .35, .022, metal);
      for (let slot = -3; slot <= 3; slot++) add(-.12, .28 + slot * .04, .167, .3, .017, .014, rubber);
      for (const x of [-.26, .26]) add(x, .032, -.024, .05, .055, .24, metal);
      break;
    case 'meter-pipes':
      add(-.18, .85, 0, .28, .32, .18, shade);
      add(-.18, .89, .094, .11, .082, .018, rubber);
      for (const x of [-.24, -.13, .28]) add(x, .45, -.04, .029, .89, .029, metal);
      add(.28, 1, -.04, .043, .21, .045, metal);
      add(.145, 1.085, -.04, .29, .04, .04, metal);
      break;
    case 'wall-laundry':
      add(0, .879, -.095, prop.w, .015, .012, metal);
      for (const x of [-.96, .96]) add(x, .88, -.13, .028, .027, .22, metal);
      for (const [i, x] of [-.64, 0, .65].entries()) {
        const h = .39 + ((i + v) % 3) * .16;
        add(x, .872 - h / 2, -.081, .44 + .05 * i, h, .021, canvas[(v + i) % 5], undefined, (i - 1) * .067);
        for (const dx of [-.12, .12]) add(x + dx, .872, -.065, .025, .053, .025, wood);
      }
      break;
    case 'scattered-litter':
      for (let i = 0; i < 6; i++) add(Math.sin(i * 9.6 + v) * .56, .025, Math.cos(i * 3.8 + v) * .19,
        .14 + i % 3 * .04, .012 + i % 2 * .013, .085, [0xb0a28c, 0x857463, 0x6b796e][i % 3],
        undefined, i * .024, i * 1.8);
      break;
  }
}
