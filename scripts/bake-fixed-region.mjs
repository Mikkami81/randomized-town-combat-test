import { mkdir, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
try {
  const { fixedRegionSeed } = await vite.ssrLoadModule('/src/fixed-region.ts');
  const { createCityPlan } = await vite.ssrLoadModule('/src/city-plan.ts');
  const { createRegionalWorld, regionalHeight, regionalWorldEdge, regionalWorldSize } =
    await vite.ssrLoadModule('/src/regional-world.ts');
  const { createLandcover } = await vite.ssrLoadModule('/src/regional-landcover.ts');
  const { bakeRegionalNight } = await vite.ssrLoadModule('/src/regional-night.ts');
  const world = createRegionalWorld(createCityPlan(fixedRegionSeed));
  const step = 250, columns = regionalWorldSize / step + 1, heights = [];
  for (let z = -regionalWorldEdge; z <= regionalWorldEdge; z += step) {
    for (let x = -regionalWorldEdge; x <= regionalWorldEdge; x += step)
      heights.push(Math.fround(regionalHeight(world, x, z)));
  }
  world.coarseTerrain = { step, columns, heights };
  const dir = new URL('../src/map-assets/', import.meta.url);
  await mkdir(dir, { recursive: true });
  const manifest = gzipSync(JSON.stringify({ format: 1, world }));
  const atlas = gzipSync(createLandcover(world));
  const night = gzipSync(bakeRegionalNight(world));
  await Promise.all([
    writeFile(new URL('fixed-region.bin', dir), manifest),
    writeFile(new URL('fixed-landcover.bin', dir), atlas),
    writeFile(new URL('fixed-night.bin', dir), night),
  ]);
  console.log('Fixed 64 km region:', columns ** 2, 'height samples;', manifest.length + atlas.length + night.length,
    'compressed bytes including the night atlas.');
} finally {
  await vite.close();
}
