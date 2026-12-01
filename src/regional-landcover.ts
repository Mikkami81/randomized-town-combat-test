import { citySeed } from './city-terrain';
import { regionalRiver, regionalWorldEdge, regionalWorldSize, type RegionalWorld } from './regional-world';
import { seededRandom } from './terrain';
import { fixedRegionSeed } from './config';

export const landcoverSize = 2048;
const margin = 2;
const groundRows = landcoverSize - 128;
const metersX = regionalWorldSize / (landcoverSize - margin * 2 - 1);
const metersZ = regionalWorldSize / (groundRows - margin * 2 - 1);
const smooth = (v: number) => {
  const t = Math.max(0, Math.min(1, v));
  return t * t * (3 - 2 * t);
};

export function landcoverUv(world: number, axis: 'x' | 'z' = 'x') {
  const span = (axis === 'x' ? landcoverSize : groundRows) - margin * 2;
  return (margin + .5 + (span - 1) * Math.max(0, Math.min(1, (world + regionalWorldEdge) / regionalWorldSize))) / landcoverSize;
}

export function createLandcover(world: RegionalWorld) {
  const fixed = world.city.seed === fixedRegionSeed;
  const seed = citySeed('landcover|' + world.city.seed);
  const random = seededRandom(seed);
  const pixels = new Uint8Array(landcoverSize * landcoverSize * 4);
  const phase = random() * Math.PI * 2;
  const channels = Array.from({ length: 6 }, (_, i) => ({
    x: (i - 2.5) * 8800 + (random() - .5) * 2400,
    z: (random() - .5) * 5000, width: 28 + random() * 65, sway: 900 + random() * 1700,
    drift: (random() - .5) * .7, length: 4400 + random() * 6500,
  }));
  // Broad sediment patches blend into the river's irrigated margins; small grain stays in the atlas.
  for (let iz = 0; iz < groundRows; iz++) {
    const z = (iz - margin) * metersZ - regionalWorldEdge;
    const river = regionalRiver(world, z);
    const beds = channels.filter(bed => Math.abs(z - bed.z) < bed.length).map(bed => ({
      x: bed.x + Math.sin((z - bed.z) / 1900 + phase) * bed.sway + (z - bed.z) * bed.drift,
      width: bed.width * (.65 + .35 * Math.cos((z - bed.z) / bed.length * Math.PI / 2)),
    }));
    for (let ix = 0; ix < landcoverSize; ix++) {
      const x = (ix - margin) * metersX - regionalWorldEdge, index = (iz * landcoverSize + ix) * 4;
      const hash = Math.imul(ix + seed, 1597334677) ^ Math.imul(iz - seed, 3812015801);
      const grain = (Math.imul(hash ^ (hash >>> 16), 2246822519) >>> 24) / 255 - .5;
      const broad = Math.sin(x / 3100 + z / 5400 + phase) + .55 * Math.cos(z / 1900 - x / 3800);
      const dune = smooth((broad + .46) / 1.3);
      const gravel = 1 - dune;
      const ridge = Math.sin(x / 178 + z / 125 + 2.3 * Math.sin(z / 820 - x / 1540))
        * (.55 + .45 * Math.cos(x / 740 + z / 1080)) + .28 * Math.sin(z / 81 - x / 229);
      const bank = Math.abs(x - river.x) - river.width / 2;
      const floodplain = (1 - smooth((bank - 50) / 560))
        * (.49 + .33 * Math.sin(z / 1100 + phase) + .15 * Math.sin(x / 390 + z / 260));
      let wash = 0;
      for (const bed of beds) wash = Math.max(wash, 1 - smooth((Math.abs(x - bed.x) - bed.width * .38) / bed.width));
      const shade = fixed ? grain * 7 + ridge * dune * 8 - wash * 7
        : grain * (gravel * 13 + 5) + ridge * dune * 13 - wash * 11;
      pixels[index] = (fixed ? 192 + dune * 33 : 150 + dune * 58) + shade - floodplain * 53 + wash * 24;
      pixels[index + 1] = (fixed ? 168 + dune * 32 : 132 + dune * 54) + shade - floodplain * 27 + wash * 22;
      pixels[index + 2] = (fixed ? 131 + dune * 34 : 114 + dune * 49) + shade - floodplain * 50 + wash * 16;
      pixels[index + 3] = 255;
    }
  }
  const paint = (x: number, z: number, radius: number, tone: readonly number[],
    coverage: (dx: number, dz: number) => number) => {
    const start = (v: number, meters: number) => Math.max(margin, Math.floor((v - radius + regionalWorldEdge) / meters) + margin);
    const end = (v: number, meters: number, limit: number) =>
      Math.min(limit - margin, Math.ceil((v + radius + regionalWorldEdge) / meters) + margin);
    for (let iz = start(z, metersZ); iz < end(z, metersZ, groundRows); iz++)
      for (let ix = start(x, metersX); ix < end(x, metersX, landcoverSize); ix++) {
      const dx = (ix - margin) * metersX - regionalWorldEdge - x, dz = (iz - margin) * metersZ - regionalWorldEdge - z;
      const weight = coverage(dx, dz);
      if (weight <= 0) continue;
      const index = (iz * landcoverSize + ix) * 4;
      for (let band = 0; band < 3; band++) pixels[index + band] += (tone[band] - pixels[index + band]) * weight;
    }
  };
  const crops = [[86, 111, 69], [113, 126, 71], [133, 147, 91], [153, 133, 91], [126, 108, 83], [91, 122, 91]];
  for (let segment = -24400; segment <= 24400; segment += 1260 + random() * 325) for (const side of [-1, 1]) {
    const z = segment + (random() - .5) * 480;
    const river = regionalRiver(world, z);
    if (side > 0 && z > world.city.bounds.minZ - 620 && z < world.city.bounds.maxZ + 620) continue;
    const waterEdge = river.x + side * river.width / 2;
    const bankX = waterEdge + side * 310;
    const reach = 1000 + random() * 850, angle = (random() - .5) * .45;
    const c = Math.cos(angle), s = Math.sin(angle);
    for (let i = 0; i < 12; i++) {
      const row = Math.floor(i / 4), column = i % 4;
      const dx = side * (column * 308 + (random() - .5) * 34), dz = (row - 1) * 225 + (random() - .5) * 27;
      const x = bankX + dx * c - dz * s, north = z + dx * s + dz * c;
      const localRiver = regionalRiver(world, north);
      if (Math.abs(x - localRiver.x) < localRiver.width / 2 + 145 || random() < .12) continue;
      const w = 112 + random() * 36, d = 70 + random() * 30;
      const tone = crops[Math.floor(random() * crops.length)];
      paint(x, north, 180, tone, (u, v) => {
        const a = u * c + v * s, b = -u * s + v * c;
        const edge = Math.min(w - Math.abs(a), d - Math.abs(b));
        return smooth((edge + 9) / 26) * (.82 + .14 * Math.cos(a / 19));
      });
    }
    // Connected, straight feeder canals with an earthen bank at this atlas scale.
    const canal = (x: number, north: number, along: number, halfWidth: number, across: boolean) =>
      paint(x, north, along + 60, [63, 112, 108], (u, v) => {
        const [a, b] = across ? [u, v] : [v, u];
        return .94 * smooth((along - Math.abs(a) + 12) / 27) * smooth((halfWidth - Math.abs(b) + 12) / 22);
      });
    canal(waterEdge + side * reach / 2, z, reach / 2, 28, true);
    canal(waterEdge + side * reach, z, 345 + random() * 185, 23, false);
    if (Math.abs(z) > 3200 && random() < .65) {
      const count = 2 + Math.floor(random() * 4);
      for (let i = 0; i < count; i++) {
        const radius = 148 + random() * 110;
        const x = waterEdge + side * (reach + 420 + (i % 2) * 575 + (random() - .5) * 98);
        const north = z + 200 + Math.floor(i / 2) * 550 + (random() - .5) * 112;
        const tone = crops[Math.floor(random() * crops.length)];
        paint(x, north, radius + 18, tone, (u, v) => {
          const r = Math.hypot(u, v);
          return smooth((radius - r + 12) / 29) * (.85 + .15 * Math.cos(r / 37 + i));
        });
      }
    }
    const grove = bankX + side * 140;
    if (random() < .46) paint(grove, z - 475, 220, [66, 100, 73], (u, v) =>
      .9 * smooth((1 - Math.hypot(u / 203, v / 126) + .12 * Math.sin(u / 41 + v / 35)) * 2.6));
  }
  for (const oasis of world.oases) paint(oasis.x, oasis.z, oasis.radius * 1.6, oasis.reservoir ? [127, 142, 92] : [66, 102, 70], (u, v) =>
    .9 * smooth(((oasis.reservoir ? 1.2 : 1.54) - Math.hypot(u, v / (oasis.reservoir ? .74 : 1)) / oasis.radius
      + .13 * Math.sin(u / 40 + v / 47)) * 1.32));
  for (let z = groundRows; z < landcoverSize; z++) for (let x = 0; x < landcoverSize; x++) {
    const roof = x >= landcoverSize / 2;
    const grain = random() * 16;
    const seams = roof ? (x % 16 === 0 || z % 16 === 0 ? 18 : 0) : (z % 19 < 2 ? 12 : 0);
    const shade = 231 + grain + 6 * Math.sin(x / 4 + z / 10) - seams;
    const offset = (z * landcoverSize + x) * 4;
    pixels.fill(shade, offset, offset + 3);
    pixels[offset + 3] = 255;
  }
  // Non-terrain faces share the same draw and sample a white texel.
  pixels.fill(255, 0, 4);
  return pixels;
}

export function regionalBuildingUv(roof: boolean, u: number, v: number) {
  return [(roof ? 1408 : 384) / landcoverSize + u * 64 / landcoverSize,
    (groundRows + 32 + v * 64) / landcoverSize] as const;
}
