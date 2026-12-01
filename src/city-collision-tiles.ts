import { cityTileSize } from './city-plan';
import { cityTerrainRegions, type TerrainCells } from './city-terrain';
import type { UrbanLayout } from './cqb';

export type CityCollisionTile = {
  terrain: TerrainCells;
  blocks: UrbanLayout['blocks'];
  stairs: UrbanLayout['stairs'][number][];
};

export function cityCollisionTiles(layout: UrbanLayout) {
  const terrain = layout.terrain;
  if (!terrain) return [];
  const cellsX = terrain.columns - 1, cellsZ = (terrain.rows ?? terrain.columns) - 1;
  const span = Math.max(1, Math.round(cityTileSize / terrain.step));
  const tileColumns = Math.ceil(cellsX / span), tileRows = Math.ceil(cellsZ / span);
  const tiles: CityCollisionTile[] = cityTerrainRegions(terrain, cityTileSize)
    .map(terrain => ({ terrain, blocks: [], stairs: [] }));
  const coord = (point: number, cells: number, count: number) =>
    Math.min(count - 1, Math.max(0, Math.floor((point / terrain.step + cells / 2) / span)));
  const tileAt = (x: number, z: number) => tiles[coord(z, cellsZ, tileRows) * tileColumns + coord(x, cellsX, tileColumns)];
  for (const block of layout.blocks) tileAt(block.x, block.z).blocks.push(block);
  for (const stair of layout.stairs) tileAt(stair.x, (stair.from + stair.to) / 2).stairs.push(stair);
  return tiles;
}
