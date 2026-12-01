type Pad = { x: number; z: number; w: number; d: number; y: number };
export type CityTerrain = { columns: number; rows?: number; step: number; heights: number[] };
const width = 500;
const step = 2;
const columns = width / step + 1;
const stride = 125;
const smooth = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function citySeed(seed: string) {
  let hash = 0x811c9dc5;
  for (const unit of seed) hash = Math.imul(hash ^ unit.codePointAt(0)!, 0x01000193);
  return hash;
}

export function naturalCityHeight(hash: number, x: number, z: number) {
  const i = Math.floor(x / stride), j = Math.floor(z / stride);
  const u = smooth(x / stride - i), v = smooth(z / stride - j);
  const corner = (x: number, z: number) => {
    let key = hash ^ Math.imul(x, 0x27d4eb2d) ^ Math.imul(z, 0x165667b1);
    key = Math.imul(key ^ (key >>> 16), 0x7feb352d);
    key = Math.imul(key ^ (key >>> 15), 0x846ca68b);
    return (key ^ (key >>> 16)) >>> 0;
  };
  return Math.min(10, Math.max(0,
    lerp(lerp(corner(i, j), corner(i + 1, j), u), lerp(corner(i, j + 1), corner(i + 1, j + 1), u), v)
    * 10 / 0xffffffff));
}

export function makeCityTerrain(hash: number, chunkX: number, chunkZ: number, pads: readonly Pad[]): CityTerrain {
  const heights: number[] = [];
  for (let row = 0; row < columns; row += 1) for (let col = 0; col < columns; col += 1) {
    const x = col * step - width / 2, z = row * step - width / 2;
    const natural = naturalCityHeight(hash, x + chunkX * width, z + chunkZ * width);
    let y = natural, influence = 0, blended = 0, weight = 0;
    // Keep pad grading away from the shared edge samples.
    const edge = Math.min(width / 2 - Math.abs(x), width / 2 - Math.abs(z));
    if (edge > 8) for (const pad of pads) {
      const d = Math.max(Math.abs(x - pad.x) - pad.w / 2, Math.abs(z - pad.z) - pad.d / 2);
      if (d <= 0) { y = pad.y; weight = 0; break; }
      if (d >= 10) continue;
      const amount = smooth(1 - d / 10);
      influence = Math.max(influence, amount);
      weight += amount;
      blended += pad.y * amount;
    }
    if (weight) y = lerp(natural, blended / weight, influence * smooth(Math.min(1, (edge - 8) / 10)));
    heights.push(Math.fround(y));
  }
  return { columns, step, heights };
}

// Match the triangle split used by cityTerrainMesh so movement and collision share the rendered height.
export function cityGround(terrain: CityTerrain, x: number, z: number) {
  const { columns, rows = columns, step, heights } = terrain;
  const halfX = (columns - 1) * step / 2, halfZ = (rows - 1) * step / 2;
  const col = Math.max(0, Math.min(columns - 1, (x + halfX) / step));
  const row = Math.max(0, Math.min(rows - 1, (z + halfZ) / step));
  const ix = Math.min(columns - 2, Math.floor(col)), iz = Math.min(rows - 2, Math.floor(row));
  const u = col - ix, v = row - iz, i = iz * columns + ix;
  const a = heights[i], b = heights[i + 1], c = heights[i + columns], d = heights[i + columns + 1];
  return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

export type TerrainCells = { column: number; row: number; width: number; depth: number };

export function cityTerrainRegions(terrain: CityTerrain, meters: number) {
  const cellsX = terrain.columns - 1, cellsZ = (terrain.rows ?? terrain.columns) - 1;
  const span = Math.max(1, Math.round(meters / terrain.step));
  const regions: TerrainCells[] = [];
  for (let row = 0; row < cellsZ; row += span) for (let column = 0; column < cellsX; column += span) {
    regions.push({ column, row, width: Math.min(span, cellsX - column), depth: Math.min(span, cellsZ - row) });
  }
  return regions;
}

export function cityTerrainMesh({ columns, rows = columns, step, heights }: CityTerrain,
  { column, row, width, depth }: TerrainCells = { column: 0, row: 0, width: columns - 1, depth: rows - 1 }) {
  const stride = width + 1;
  const vertices = new Float32Array(stride * (depth + 1) * 3);
  const indices = new Uint32Array(width * depth * 6);
  const halfX = (columns - 1) * step / 2, halfZ = (rows - 1) * step / 2;
  let face = 0;
  for (let iz = 0; iz <= depth; iz++) for (let ix = 0; ix <= width; ix++) {
    const i = iz * stride + ix;
    vertices.set([(column + ix) * step - halfX, heights[(row + iz) * columns + column + ix],
      (row + iz) * step - halfZ], i * 3);
    if (ix < width && iz < depth) {
      indices.set([i, i + stride, i + 1, i + 1, i + stride, i + stride + 1], face);
      face += 6;
    }
  }
  return { vertices, indices };
}

export function cityPavement(terrain: CityTerrain, x: number, z: number, w: number, d: number, lift: number) {
  const { columns, rows = columns, step } = terrain;
  const halfX = (columns - 1) * step / 2, halfZ = (rows - 1) * step / 2;
  const left = Math.max(-halfX, x - w / 2), right = Math.min(halfX, x + w / 2);
  const front = Math.max(-halfZ, z - d / 2), back = Math.min(halfZ, z + d / 2);
  const vertices: number[] = [];
  for (let cellZ = Math.floor((front + halfZ) / step) * step - halfZ; cellZ < back; cellZ += step) {
    for (let cellX = Math.floor((left + halfX) / step) * step - halfX; cellX < right; cellX += step) {
      const x0 = Math.max(left, cellX), x1 = Math.min(right, cellX + step);
      const z0 = Math.max(front, cellZ), z1 = Math.min(back, cellZ + step);
      const diagonal = cellX + cellZ + step;
      const corners = [[x0, z0], [x0, z1], [x1, z1], [x1, z0]];
      // Clip the rectangle to both sides of the same diagonal used by the terrain.
      for (const side of [-1, 1]) {
        const polygon: number[][] = [];
        for (let i = 0; i < corners.length; i += 1) {
          const a = corners[i], b = corners[(i + 1) % corners.length];
          const from = side * (a[0] + a[1] - diagonal), to = side * (b[0] + b[1] - diagonal);
          if (from <= 0) polygon.push(a);
          if (from * to < 0) {
            const t = from / (from - to);
            polygon.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t)]);
          }
        }
        for (let i = 1; i + 1 < polygon.length; i += 1) {
          for (const [px, pz] of [polygon[0], polygon[i], polygon[i + 1]]) {
            vertices.push(px, cityGround(terrain, px, pz) + lift, pz);
          }
        }
      }
    }
  }
  return vertices;
}
