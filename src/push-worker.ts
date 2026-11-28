import { generatePushChunk } from './push-map';
import type { UrbanLayout } from './cqb';
import { buildStreetGeometry, packStreetGeometry, pushTileKey } from './street-geometry';
self.onmessage = (event: MessageEvent<{ layout: UrbanLayout; index: number }>) => {
  try {
    const patch = generatePushChunk(event.data.layout, event.data.index);
    const tiles = new Map<string, UrbanLayout['solids'][number][]>();
    for (const solid of patch.solids) {
      const key = pushTileKey(solid);
      const tile = tiles.get(key);
      if (tile) tile.push(solid);
      else tiles.set(key, [solid]);
    }
    const transfer: ArrayBuffer[] = [];
    const origin = patch.worldOrigin ?? { x: 0, z: 0 };
    const geometry = new Map([...tiles].map(([key, solids]) =>
      [key, packStreetGeometry(buildStreetGeometry(solids, origin, true), transfer)]));
    self.postMessage({ patch, geometry }, { transfer });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
