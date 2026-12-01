import type { WorldBounds, WorldPoint } from './city-plan';
import { regionalBuildings, regionalWorldEdge, type RegionalWorld } from './regional-world';

export const nightWorldSize = 1024;
export const nightCitySize = 2048;
export const nightBakeLength = nightWorldSize ** 2 + nightCitySize ** 2;
export const nightWorldBounds = { minX: -regionalWorldEdge, minZ: -regionalWorldEdge,
  maxX: regionalWorldEdge, maxZ: regionalWorldEdge };

export function* fixedStreetLights(roads: RegionalWorld['roads'], bounds?: WorldBounds) {
  for (const { a, b, width, kind, id } of roads) {
    const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
    if (length < 6 || id.startsWith('regional:') || id.startsWith('north:') || id.startsWith('south:')) continue;
    if (bounds && (Math.max(a.x, b.x) + width < bounds.minX || Math.min(a.x, b.x) - width > bounds.maxX
      || Math.max(a.z, b.z) + width < bounds.minZ || Math.min(a.z, b.z) - width > bounds.maxZ)) continue;
    const step = kind === 'highway' ? 28 : kind === 'alley' ? 18 : 23;
    const count = Math.max(1, Math.round(length / step));
    for (let i = 0; i < count; i++) {
      const along = (i + .5) / count, side = i % 2 ? -1 : 1;
      const curb = width / 2 + .55;
      const nx = -dz / length * side, nz = dx / length * side;
      const x = a.x + dx * along, z = a.z + dz * along;
      yield { x: x + nx * curb, z: z + nz * curb, yaw: Math.atan2(nx, nz),
        beamX: x + nx * (curb - 2.5), beamZ: z + nz * (curb - 2.5), major: kind === 'highway' || kind === 'arterial' };
    }
  }
}

export function bakeRegionalNight(world: RegionalWorld) {
  const result = new Uint8Array(nightBakeLength);
  const houses = [...regionalBuildings(world)];
  const city = world.city.bounds;
  const columns = nightCitySize;
  const occupied = new Uint8Array(columns ** 2);
  const dx = (city.maxX - city.minX) / columns, dz = (city.maxZ - city.minZ) / columns;
  for (const house of houses) {
    const west = Math.max(0, Math.ceil((house.x - house.width / 2 - city.minX) / dx - .5));
    const east = Math.min(columns - 1, Math.floor((house.x + house.width / 2 - city.minX) / dx - .5));
    const north = Math.max(0, Math.ceil((house.z - house.depth / 2 - city.minZ) / dz - .5));
    const south = Math.min(columns - 1, Math.floor((house.z + house.depth / 2 - city.minZ) / dz - .5));
    if (west > east || north > south) continue;
    for (let row = north; row <= south; row++) occupied.fill(1, row * columns + west, row * columns + east + 1);
  }
  const atlas = (pixels: Uint8Array, size: number, bounds: WorldBounds) => {
    const dx = (bounds.maxX - bounds.minX) / size, dz = (bounds.maxZ - bounds.minZ) / size;
    const stamp = ({ x, z }: WorldPoint, radius: number, energy: number, cap: number, shadow = false) => {
      const ix = (x - bounds.minX) / dx - .5, iz = (z - bounds.minZ) / dz - .5;
      for (let row = Math.max(0, Math.ceil(iz - radius / dz)); row <= Math.min(size - 1, Math.floor(iz + radius / dz)); row++)
        for (let col = Math.max(0, Math.ceil(ix - radius / dx)); col <= Math.min(size - 1, Math.floor(ix + radius / dx)); col++) {
          const squared = ((col - ix) * dx) ** 2 + ((row - iz) * dz) ** 2;
          if (squared >= radius * radius) continue;
          if (shadow) {
            const stride = Math.max(Math.abs(col - ix), Math.abs(row - iz));
            let blocked = false;
            // Leave the receiving wall in the light, and cut the spill behind it.
            for (let step = .9; step < stride - .65; step += .8) {
              const u = Math.round(ix + (col - ix) * step / stride);
              const v = Math.round(iz + (row - iz) * step / stride);
              if (u >= 0 && u < columns && v >= 0 && v < columns && occupied[v * columns + u]) { blocked = true; break; }
            }
            if (blocked) continue;
          }
          const power = energy * (1 - squared / radius ** 2) ** 2;
          const index = row * size + col;
          pixels[index] = Math.min(cap, pixels[index] + power);
        }
    };
    return stamp;
  };
  const worldLight = atlas(result.subarray(0, nightWorldSize ** 2), nightWorldSize, nightWorldBounds);
  const cityLight = atlas(result.subarray(nightWorldSize ** 2), nightCitySize, world.city.bounds);
  for (const lamp of fixedStreetLights(world.roads)) {
    const position = { x: lamp.beamX, z: lamp.beamZ };
    worldLight(position, 107, lamp.major ? 11 : 5, 105);
    cityLight(position, lamp.major ? 13 : 11, lamp.major ? 152 : 116, 205, true);
  }
  for (const house of houses) {
    worldLight(house, 90, 3.8, 100);
    // Represent static interior spill with one footprint stamp per occupied room cell.
    for (let dx = -house.width / 2 + 5; dx < house.width / 2; dx += 10)
      for (let dz = -house.depth / 2 + 5; dz < house.depth / 2; dz += 10)
        cityLight({ x: house.x + dx, z: house.z + dz }, 5.8, 95, 235);
  }
  return result;
}
