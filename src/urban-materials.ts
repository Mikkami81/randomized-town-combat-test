import {
  CanvasTexture, Float32BufferAttribute, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace,
  Color, Mesh, DataArrayTexture, DataTexture, LinearMipmapLinearFilter, LinearFilter, RGBAFormat, UnsignedByteType, type BufferGeometry,
  type MeshLambertMaterial,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cqbColors, type Material } from './cqb';
import { NightLighting } from './night-lighting';
import type { FixedRegion } from './fixed-region';
import type { WorldPoint } from './city-plan';

export type Surface = Material | 'sand' | 'asphalt' | 'dust' | 'floor' | 'metal' | 'streetDust' | 'streetAsphalt' | 'alleyPaving' | 'cleanSand';
const definitions: Record<Surface, [number, number, number, number]> = {
  sandstone: [cqbColors.sandstone, 3.4, .72, 0], plaster: [cqbColors.plaster, 3.8, .93, 0],
  adobe: [cqbColors.adobe, 3.4, .94, 0], mortar: [cqbColors.mortar, 3, .91, 0],
  timber: [cqbColors.timber, 2.4, .78, 0], sandWall: [cqbColors.sandWall, .8, .91, 0],
  rubber: [cqbColors.rubber, 1.5, .95, 0], sand: [0xd8ad73, 5, .97, 0],
  asphalt: [0x74685c, 5, .94, 0], dust: [0xb79970, 5, .94, 0],
  floor: [0xa28e7d, 3.5, .85, 0], metal: [0x848580, 2.3, .64, .48],
  brick: [cqbColors.brick, 2.2, .92, 0], concrete: [cqbColors.concrete, 3.2, .94, 0],
  tile: [cqbColors.tile, 2, .43, 0], bluePaint: [cqbColors.bluePaint, 3, .82, 0],
  greenPaint: [cqbColors.greenPaint, 3, .85, 0], fabric: [cqbColors.fabric, 1.6, .98, 0],
  ceramic: [cqbColors.ceramic, 1, .29, 0], darkMetal: [cqbColors.darkMetal, 2, .62, .45],
  glass: [cqbColors.glass, 2, .22, .18],
  light: [cqbColors.light, 1, .6, 0],
  streetDust: [0xa69b8a, 4.8, .96, 0],
  streetAsphalt: [0x66635d, 5, .94, 0],
  alleyPaving: [0x938678, 3.1, .98, 0],
  cleanSand: [0xdfc59a, 5.6, .96, 0],
};

export function tileNoise(x: number, y: number, cells: number, seed: number) {
  const ix = Math.floor(x * cells), iy = Math.floor(y * cells);
  const sx = x * cells - ix, sy = y * cells - iy;
  const u = sx * sx * (3 - 2 * sx), v = sy * sy * (3 - 2 * sy);
  const grid = (a: number, b: number) => {
    const i = ((a % cells) + cells) % cells, j = ((b % cells) + cells) % cells;
    let n = Math.imul(i + seed, 0x1b873593) ^ Math.imul(j + 1013, 0x85ebca6b);
    n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const a = grid(ix, iy) * (1 - u) + grid(ix + 1, iy) * u;
  const b = grid(ix, iy + 1) * (1 - u) + grid(ix + 1, iy + 1) * u;
  return a * (1 - v) + b * v;
}

function textureCanvas(size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  return canvas.getContext('2d')!;
}

function maps(surface: Surface, seed: number, size = 256) {
  const color = textureCanvas(size), normal = textureCanvas(size);
  const diffuse = color.createImageData(size, size), relief = normal.createImageData(size, size);
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const grain = tileNoise(u, v, 84, seed), mineral = tileNoise(u, v, 13, seed + 2), weather = tileNoise(u, v, 5, seed + 5);
    let structure = 0;
    if (['sandstone', 'adobe', 'floor', 'brick', 'tile'].includes(surface)) {
      const tiled = surface === 'floor' || surface === 'tile';
      const courses = tiled ? 5 : 10;
      const row = Math.floor(v * courses);
      const column = u * (surface === 'sandstone' ? 5 : tiled ? 5 : 7) + (tiled ? 0 : (row % 2) * .5);
      const tx = column % 1, ty = (v * courses) % 1;
      const seam = Math.min(tx, 1 - tx, ty, 1 - ty);
      structure = Math.min(1, Math.max(0, (seam + (mineral - .55) * .08) * 19)) - .88;
    } else if (surface === 'timber' || surface === 'metal') {
      structure = .19 * Math.sin(2 * Math.PI * (u * (surface === 'timber' ? 36 : 56) + mineral * .45));
    } else if (surface === 'fabric') {
      structure = .10 * Math.sin(u * Math.PI * 112) * Math.sin(v * Math.PI * 112);
    } else if (surface === 'alleyPaving') {
      const fault = Math.abs(mineral - .47 + (weather - .5) * .18);
      structure = -.55 * Math.max(0, 1 - fault / .045) - .23 * Number(weather > .67);
    } else if (['asphalt', 'streetAsphalt', 'plaster', 'mortar', 'concrete', 'bluePaint', 'greenPaint'].includes(surface)) {
      structure = -Math.max(0, .085 - Math.abs(mineral - .48)) * (weather > .61 ? 4 : .5);
    }
    const relief = surface === 'ceramic' || surface === 'glass' ? .08
      : surface === 'cleanSand' ? .3 : surface === 'fabric' ? .5 : 1;
    const value = .91 + ((grain - .5) * .28 + (mineral - .5) * .21 + (weather - .5) * .22) * relief + structure * .36;
    const index = y * size + x, offset = index * 4;
    diffuse.data[offset] = 255 * value;
    diffuse.data[offset + 1] = 255 * value;
    diffuse.data[offset + 2] = 255 * (value - (weather - .5) * .035);
    diffuse.data[offset + 3] = 255;
    height[index] = (structure * .44 + grain * .28 + mineral * .17) * relief;
  }
  const h = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = h(x - 1, y) - h(x + 1, y), dy = h(x, y + 1) - h(x, y - 1);
    const len = Math.hypot(dx, dy, .32), offset = (y * size + x) * 4;
    relief.data.set([128 + 127 * dx / len, 128 + 127 * dy / len, 128 + 127 * .32 / len, 255], offset);
  }
  color.putImageData(diffuse, 0, 0);
  normal.putImageData(relief, 0, 0);
  const albedo = new CanvasTexture(color.canvas), normalMap = new CanvasTexture(normal.canvas);
  albedo.colorSpace = SRGBColorSpace;
  for (const map of [albedo, normalMap]) map.wrapS = map.wrapT = RepeatWrapping;
  return { albedo, normalMap };
}

type SurfaceMaterial = MeshStandardMaterial | import('three/webgpu').MeshStandardNodeMaterial;

export class UrbanMaterials {
  private readonly surfaces = new Map<Surface, SurfaceMaterial>();
  private readonly distant = new Map<Surface, SurfaceMaterial>();
  private distantMaterial?: SurfaceMaterial;
  private layers?: DataArrayTexture;
  private night?: NightLighting;
  constructor(private anisotropy = 1, private readonly modern?: typeof import('./modern-rendering')) {}

  streetLampLens(glow: { value: number }) { return this.modern?.streetLampLens(glow); }

  configureFixedNight(region: FixedRegion, origin: WorldPoint) {
    if (!region.night) return;
    this.night ??= new NightLighting(region.night, region.world.city.bounds, origin);
    this.night.origin.value.set(origin.x, origin.z);
  }

  updateNight(daylight: number) {
    if (this.night) this.night.weight.value = Math.max(0, 1 - daylight * 2.6);
  }

  prepareNight(renderer: { initTexture(texture: DataTexture): unknown }) {
    if (!this.night) return;
    renderer.initTexture(this.night.world);
    renderer.initTexture(this.night.city);
  }

  applyNight<T extends SurfaceMaterial | MeshLambertMaterial>(material: T): T {
    if (!this.night) return material;
    if (this.modern) return this.modern.nightMaterial(material, this.night) as T;
    this.night.applyLegacy(material as MeshStandardMaterial | MeshLambertMaterial);
    return material;
  }

  get(surface: Surface, lowResolution = false) {
    const collection = lowResolution ? this.distant : this.surfaces;
    const existing = collection.get(surface);
    if (existing) return existing;
    const [color, , roughness, metalness] = definitions[surface];
    const { albedo, normalMap } = maps(surface, Object.keys(definitions).indexOf(surface) * 41 + 619, lowResolution ? 64 : 256);
    albedo.anisotropy = normalMap.anisotropy = this.anisotropy;
    const material = new MeshStandardMaterial({ color, roughness, metalness, map: albedo, normalMap: lowResolution ? null : normalMap });
    if (surface === 'light') { material.emissive.setHex(0xffce83); material.emissiveIntensity = .8; }
    if (lowResolution) normalMap.dispose();
    material.normalScale.setScalar(surface === 'cleanSand' ? .14 : surface === 'sandstone' || surface === 'adobe' ? .52 : .32);
    if (surface === 'sand' || surface === 'dust' || surface === 'asphalt' || surface === 'streetDust' || surface === 'streetAsphalt' || surface === 'alleyPaving') {
      const pushSurface = surface === 'streetDust' || surface === 'streetAsphalt';
      if (this.modern) {
        const ground = this.applyNight(this.modern.groundMaterial(material, pushSurface));
        collection.set(surface, ground);
        return ground;
      }
      material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
          ${pushSurface ? '#define PUSH_GROUND_VARIATION' : ''}
          float groundHash(vec2 p) {
            vec3 h=fract(vec3(p.xyx)*.1031);
            h+=dot(h,h.yzx+33.33);
            return fract((h.x+h.y)*h.z);
          }
          float groundNoise(vec2 p) {
            vec2 i=floor(p), f=smoothstep(vec2(0.0),vec2(1.0),fract(p));
            return mix(mix(groundHash(i),groundHash(i+vec2(1,0)),f.x),
                       mix(groundHash(i+vec2(0,1)),groundHash(i+vec2(1,1)),f.x),f.y);
          }
          vec4 groundSample(sampler2D tex,vec2 uv,bool normals){
            vec2 p=uv*.35;
          #ifdef PUSH_GROUND_VARIATION
            // Warp only the blend grid so diagonal rows do not persist across the street.
            p+=vec2(groundNoise(p*.64),groundNoise(p*.64+vec2(21.7,41.2)))*.85;
          #endif
            vec2 cell=floor(p), f=fract(p);
            vec2 dx=dFdx(uv), dy=dFdy(uv);
            vec4 sum=vec4(0.0);float total=0.0;
            for(int i=0;i<4;i++){
              vec2 corner=vec2(float(i%2),float(i/2));
              vec2 id=cell+corner;
              float h=fract(sin(dot(id,vec2(127.1,311.7)))*43758.5453);
              float angle=floor(h*4.0)*1.57079632679;
              float scale=1.0;
            #ifdef PUSH_GROUND_VARIATION
              h=groundHash(id);
              angle=groundHash(id+vec2(19.7,6.3))*6.28318530718;
              scale=mix(.83,1.2,groundHash(id+vec2(8.3,29.7)));
            #endif
              mat2 turn=mat2(cos(angle),-sin(angle),sin(angle),cos(angle));
              vec2 delta=f-corner;
              vec2 weight=1.0-smoothstep(vec2(0.0),vec2(1.0),abs(delta));
              float w=weight.x*weight.y;
              vec2 sampleUv=(turn*uv)*scale+vec2(h,fract(h*37.0))*41.0;
              vec4 sampleColor=textureGrad(tex,sampleUv,(turn*dx)*scale,(turn*dy)*scale);
              if(normals) sampleColor.xy=transpose(turn)*(sampleColor.xy*2.0-1.0)*.5+.5;
              sum+=sampleColor*w;
              total+=w;
            }
            vec4 result=sum/max(total,.001);
          #ifdef PUSH_GROUND_VARIATION
            if(!normals) {
              float wear=.65*groundNoise(uv*.57)+.35*groundNoise(uv*1.27+vec2(7,11));
              result.rgb*=mix(.84,1.12,wear);
            }
          #endif
            return result;
          }`);
        shader.fragmentShader = shader.fragmentShader.replace('texture2D( map, vMapUv )', 'groundSample( map, vMapUv, false )');
        shader.fragmentShader = shader.fragmentShader.replace('texture2D( normalMap, vNormalMapUv )', 'groundSample( normalMap, vNormalMapUv, true )');
      };
      material.customProgramCacheKey = () => pushSurface ? 'stochastic-push-ground-v2' : 'stochastic-ground-v1';
    }
    const lit = this.applyNight(material);
    collection.set(surface, lit);
    return lit;
  }

  filtering(anisotropy: number) {
    this.anisotropy = anisotropy;
    if (this.layers && this.layers.anisotropy !== anisotropy) {
      this.layers.anisotropy = anisotropy;
      this.layers.needsUpdate = true;
    }
    for (const material of [...this.surfaces.values(), ...this.distant.values()]) for (const texture of [material.map, material.normalMap]) {
      if (!texture) continue;
      if (texture.anisotropy === anisotropy) continue;
      texture.anisotropy = anisotropy;
      texture.needsUpdate = true;
    }
  }

  distantMesh(geometry: BufferGeometry) {
    const tags = Object.keys(definitions) as Surface[];
    if (!this.distantMaterial) {
      const pixels = new Uint8Array(64 * 64 * 4 * tags.length);
      for (const [i, tag] of tags.entries()) {
        const image = this.get(tag, true).map!.image as HTMLCanvasElement;
        pixels.set(image.getContext('2d')!.getImageData(0, 0, 64, 64).data, i * 64 * 64 * 4);
      }
      this.layers = new DataArrayTexture(pixels, 64, 64, tags.length);
      this.layers.colorSpace = SRGBColorSpace;
      this.layers.generateMipmaps = true;
      this.layers.minFilter = LinearMipmapLinearFilter;
      this.layers.magFilter = LinearFilter;
      this.layers.needsUpdate = true;
      const dummy = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat, UnsignedByteType);
      dummy.needsUpdate = true;
      this.distantMaterial = new MeshStandardMaterial({ map: dummy, vertexColors: true, roughness: .92 });
      this.distantMaterial.onBeforeCompile = shader => {
        shader.uniforms.urbanLayers = { value: this.layers };
        shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float surfaceLayer; varying float urbanLayer;');
        shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nurbanLayer=surfaceLayer;');
        shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform highp sampler2DArray urbanLayers; varying float urbanLayer;');
        shader.fragmentShader = shader.fragmentShader.replace('texture2D( map, vMapUv )', 'textureGrad(urbanLayers,vec3(fract(vMapUv),floor(urbanLayer+.5)),dFdx(vMapUv),dFdy(vMapUv))');
      };
      this.distantMaterial.customProgramCacheKey = () => 'urban-low-array-v1';
      if (this.modern) this.distantMaterial = this.modern.distantMaterial(this.distantMaterial, this.layers);
      this.distantMaterial = this.applyNight(this.distantMaterial);
    }
    const result = new Mesh(geometry, this.distantMaterial);
    result.castShadow = result.receiveShadow = true;
    return result;
  }

  distantBatch(pieces: readonly { mesh: Mesh; surface: Surface }[]) {
    return this.distantMesh(distantGeometry(pieces.map(({ mesh, surface }) => ({ geometry: mesh.geometry, surface }))));
  }

  dispose() {
    for (const material of [...this.surfaces.values(), ...this.distant.values()]) {
      material.map!.dispose(); material.normalMap?.dispose(); material.dispose();
    }
    this.surfaces.clear();
    this.distant.clear();
    this.layers?.dispose();
    this.distantMaterial?.map?.dispose();
    this.distantMaterial?.dispose();
    this.night?.dispose();
  }
}

export function surfaceUV(geometry: BufferGeometry, surface: Surface, origin: { x: number; z: number }) {
  const pos = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
  const uv = new Float32Array(pos.count * 2), repeat = definitions[surface][1];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + origin.x, y = pos.getY(i), z = pos.getZ(i) + origin.z;
    const nx = Math.abs(normal.getX(i)), ny = Math.abs(normal.getY(i)), nz = Math.abs(normal.getZ(i));
    uv[i * 2] = (nx > ny && nx > nz ? z : x) / repeat;
    uv[i * 2 + 1] = (ny >= nx && ny >= nz ? -z : y) / repeat;
  }
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
}

export function distantGeometry(pieces: readonly { geometry: BufferGeometry; surface: Surface }[]) {
  const tags = Object.keys(definitions) as Surface[];
  const parts = pieces.map(({ geometry: source, surface }) => {
    const geometry = source.clone();
    const n = geometry.attributes.position.count;
    const colors = new Float32Array(n * 3), layer = new Float32Array(n);
    const color = new Color(definitions[surface][0]);
    for (let i = 0; i < n; i++) {
      colors.set([color.r, color.g, color.b], i * 3);
      layer[i] = tags.indexOf(surface);
    }
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    geometry.setAttribute('surfaceLayer', new Float32BufferAttribute(layer, 1));
    return geometry;
  });
  const result = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return result;
}

export function texturedGeometry(parts: readonly Mesh[], surface: Surface, origin: { x: number; z: number }) {
  const geometries = parts.map(mesh => {
    mesh.updateMatrix();
    const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrix);
    if (!geometry.index) geometry.setIndex(Array.from({ length: geometry.attributes.position.count }, (_, i) => i));
    return geometry;
  });
  for (const geometry of geometries) surfaceUV(geometry, surface, origin);
  const result = mergeGeometries(geometries);
  for (const geometry of geometries) geometry.dispose();
  return result;
}

export function texturedBatch(parts: readonly Mesh[], surface: Surface, materials: UrbanMaterials,
  origin: { x: number; z: number }, castShadow: boolean) {
  const mesh = new Mesh(texturedGeometry(parts, surface, origin), materials.get(surface));
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  return mesh;
}
