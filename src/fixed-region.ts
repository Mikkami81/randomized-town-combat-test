import { regionalWorldSize, type RegionalWorld } from './regional-world';
import { landcoverSize } from './regional-landcover';
import { fixedRegionSeed } from './config';
import { nightBakeLength } from './regional-night';

export { fixedRegionSeed };
export type FixedRegion = { world: RegionalWorld; landcover?: Uint8Array<ArrayBuffer>; night?: Uint8Array<ArrayBuffer> };
let worldRequest: Promise<RegionalWorld> | undefined;
let landcoverRequest: Promise<Uint8Array<ArrayBuffer>> | undefined;
let nightRequest: Promise<Uint8Array<ArrayBuffer>> | undefined;

async function decompress(url: URL) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error('固定地图资源读取失败');
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip')));
}

export function decodeFixedRegion(manifest: { format: number; world: RegionalWorld }) {
  if (manifest.format !== 1 || manifest.world?.city.seed !== fixedRegionSeed)
    throw new Error('固定地图资源版本不匹配');
  const terrain = manifest.world.coarseTerrain;
  if (!terrain || terrain.step !== 250 || terrain.columns !== regionalWorldSize / terrain.step + 1
    || terrain.heights.length !== terrain.columns ** 2) throw new Error('固定地图地形数据不完整');
  return manifest.world;
}

export async function loadFixedRegion(includeLandcover: boolean): Promise<FixedRegion> {
  worldRequest ??= decompress(new URL('./map-assets/fixed-region.bin', import.meta.url))
    .then(response => response.json()).then(decodeFixedRegion)
    .catch(error => { worldRequest = undefined; throw error; });
  if (includeLandcover) landcoverRequest ??= decompress(new URL('./map-assets/fixed-landcover.bin', import.meta.url))
    .then(response => response.arrayBuffer()).then(buffer => {
      if (buffer.byteLength !== landcoverSize ** 2 * 4) throw new Error('固定地图纹理数据不完整');
      return new Uint8Array(buffer);
    })
    .catch(error => { landcoverRequest = undefined; throw error; });
  if (includeLandcover) nightRequest ??= decompress(new URL('./map-assets/fixed-night.bin', import.meta.url))
    .then(response => response.arrayBuffer()).then(buffer => {
      if (buffer.byteLength !== nightBakeLength) throw new Error('固定地图夜间光照数据不完整');
      return new Uint8Array(buffer);
    })
    .catch(error => { nightRequest = undefined; throw error; });
  const [world, landcover, night] = await Promise.all([worldRequest, includeLandcover ? landcoverRequest : undefined,
    includeLandcover ? nightRequest : undefined]);
  return { world, landcover, night };
}
