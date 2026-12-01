import type { CityTerrain } from './city-terrain';
import { cityGround } from './city-terrain';
import type { WorldBounds, WorldPoint } from './city-plan';
import { regionalBuildings, regionalFineSize, regionalRootSize, regionalSegments, regionalVertexHeight,
  type RegionalBuilding, type RegionalTile, type RegionalWorld } from './regional-world';

type Vertex = { x: number; y: number; z: number };
type Surface = { heights: Float32Array; position: Float32Array; indices: number[] };
const step = regionalRootSize / regionalSegments;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export class RegionalSurface {
  readonly outer: WorldBounds;
  readonly apron: number[] = [];
  private readonly inner: number;
  private readonly radius: number;
  private readonly roofs = new Map<string, (RegionalBuilding & { roof: number })[]>();

  constructor(readonly world: RegionalWorld, private readonly origin: WorldPoint, private readonly terrain: CityTerrain) {
    this.inner = (terrain.columns - 1) * terrain.step / 2;
    this.radius = this.inner + step;
    this.outer = { minX: origin.x - this.radius, maxX: origin.x + this.radius,
      minZ: origin.z - this.radius, maxZ: origin.z + this.radius };
    for (const side of [0, 1, 2, 3]) for (let left = -this.radius; left < this.radius; left += step) {
      const { a, b, innerStart, innerEnd } = this.apronSpan(side, left);
      let previous = this.innerVertex(side, innerStart);
      for (let i = Math.floor((innerStart + this.inner) / terrain.step) + 1; ; i++) {
        const at = i * terrain.step - this.inner;
        const next = this.innerVertex(side, Math.min(innerEnd, at));
        this.pushTriangle(a, previous, next);
        previous = next;
        if (at >= innerEnd) break;
      }
      this.pushTriangle(a, previous, b);
    }
  }

  covers(x: number, z: number) {
    return Math.abs(x - this.origin.x) < this.radius && Math.abs(z - this.origin.z) < this.radius;
  }

  prepareRoofs() {
    for (const house of regionalBuildings(this.world)) {
      const roof = (house.foundation ?? this.flightHeight(house.x, house.z)) + house.height - .4;
      const item = { ...house, roof };
      for (let z = Math.floor((house.z - house.depth / 2) / 32); z <= Math.floor((house.z + house.depth / 2) / 32); z++)
        for (let x = Math.floor((house.x - house.width / 2) / 32); x <= Math.floor((house.x + house.width / 2) / 32); x++) {
          const key = x + ':' + z;
          const entries = this.roofs.get(key);
          if (entries) entries.push(item);
          else this.roofs.set(key, [item]);
        }
    }
  }

  impactHeight(x: number, z: number) {
    let height = Math.max(this.world.city.river.waterY, this.flightHeight(x, z));
    for (const house of this.roofs.get(Math.floor(x / 32) + ':' + Math.floor(z / 32)) ?? []) {
      if (Math.abs(x - house.x) <= house.width / 2 && Math.abs(z - house.z) <= house.depth / 2) height = Math.max(height, house.roof);
    }
    return height;
  }

  private point(side: number, edge: number, along: number) {
    return side < 2 ? { x: (side === 0 ? -edge : edge) + this.origin.x, z: along + this.origin.z }
      : { x: along + this.origin.x, z: (side === 2 ? -edge : edge) + this.origin.z };
  }

  private innerVertex(side: number, along: number): Vertex {
    const p = this.point(side, this.inner, along);
    return { ...p, y: cityGround(this.terrain, p.x - this.origin.x, p.z - this.origin.z) };
  }

  private outerVertex(side: number, along: number): Vertex {
    const p = this.point(side, this.radius, along);
    return { ...p, y: regionalVertexHeight(this.world, p.x, p.z) };
  }

  private apronSpan(side: number, left: number) {
    return { a: this.outerVertex(side, left), b: this.outerVertex(side, left + step),
      innerStart: left * this.inner / this.radius, innerEnd: (left + step) * this.inner / this.radius };
  }

  private pushTriangle(a: Vertex, b: Vertex, c: Vertex) {
    if ((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x) > 0) [b, c] = [c, b];
    for (const p of [a, b, c]) this.apron.push(p.x - this.origin.x, p.y, p.z - this.origin.z);
  }

  apronHeight(x: number, z: number) {
    const dx = x - this.origin.x, dz = z - this.origin.z;
    const radius = Math.max(Math.abs(dx), Math.abs(dz));
    if (radius <= this.inner) return cityGround(this.terrain, dx, dz);
    const side = Math.abs(dx) >= Math.abs(dz) ? dx < 0 ? 0 : 1 : dz < 0 ? 2 : 3;
    const along = side < 2 ? dz : dx;
    const fraction = Math.min(1, (radius - this.inner) / step);
    const outerAlong = along * this.radius / radius;
    const left = Math.min(this.radius - step, Math.floor((outerAlong + this.radius) / step) * step - this.radius);
    const { a, b, innerEnd } = this.apronSpan(side, left);
    if (fraction >= 1) return lerp(a.y, b.y, (along - left) / step);
    const projected = (along - fraction * left) / (1 - fraction);
    if (projected <= innerEnd) return lerp(this.innerVertex(side, projected).y, a.y, fraction);
    const virtual = (along - (1 - fraction) * innerEnd) / fraction;
    return lerp(this.innerVertex(side, innerEnd).y, lerp(a.y, b.y, (virtual - left) / step), fraction);
  }

  vertex(x: number, z: number) {
    const radius = Math.max(Math.abs(x - this.origin.x), Math.abs(z - this.origin.z));
    return radius === this.radius ? this.apronHeight(x, z) : regionalVertexHeight(this.world, x, z);
  }

  flightHeight(x: number, z: number) {
    if (this.covers(x, z)) return this.apronHeight(x, z);
    // Use the finest terrain mesh for simulation, independent of which visual tiles have loaded.
    const spacing = regionalFineSize / regionalSegments;
    const left = Math.floor(x / spacing) * spacing, top = Math.floor(z / spacing) * spacing;
    return cellHeight(Math.fround(this.vertex(left, top)), Math.fround(this.vertex(left + spacing, top)),
      Math.fround(this.vertex(left, top + spacing)), Math.fround(this.vertex(left + spacing, top + spacing)),
      (x - left) / spacing, (z - top) / spacing);
  }

  build(tile: RegionalTile): Surface {
    const n = regionalSegments + 1, spacing = tile.size / regionalSegments;
    const heights = new Float32Array(n * n), position = new Float32Array(n * n * 3);
    const indices: number[] = [];
    for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) {
      const index = row * n + col, x = tile.x + col * spacing, z = tile.z + row * spacing;
      heights[index] = this.vertex(x, z);
      position.set([x - this.origin.x, heights[index], z - this.origin.z], index * 3);
      if (row < n - 1 && col < n - 1 && !this.covers(x + spacing / 2, z + spacing / 2)) {
        indices.push(index, index + n, index + 1, index + 1, index + n, index + n + 1);
      }
    }
    return { heights, position, indices };
  }
}

function cellHeight(a: number, b: number, c: number, d: number, u: number, v: number) {
  return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

export function sampleRegionalTile(tile: RegionalTile, heights: Float32Array, x: number, z: number) {
  const n = regionalSegments + 1, spacing = tile.size / regionalSegments;
  const column = Math.max(0, Math.min(regionalSegments, (x - tile.x) / spacing));
  const row = Math.max(0, Math.min(regionalSegments, (z - tile.z) / spacing));
  const cx = Math.min(regionalSegments - 1, Math.floor(column)), cz = Math.min(regionalSegments - 1, Math.floor(row));
  const u = column - cx, v = row - cz, i = cz * n + cx;
  return cellHeight(heights[i], heights[i + 1], heights[i + n], heights[i + n + 1], u, v);
}
