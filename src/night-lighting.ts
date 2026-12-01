import { DataTexture, LinearFilter, RedFormat, Vector2, Vector4, type MeshStandardMaterial, type MeshLambertMaterial } from 'three';
import type { WorldBounds, WorldPoint } from './city-plan';
import { nightCitySize, nightWorldSize } from './regional-night';

export class NightLighting {
  readonly world: DataTexture;
  readonly city: DataTexture;
  readonly origin = { value: new Vector2() };
  readonly bounds: { value: Vector4 };
  readonly weight = { value: 0 };

  constructor(bytes: Uint8Array<ArrayBuffer>, bounds: WorldBounds, origin: WorldPoint) {
    const texture = (data: Uint8Array<ArrayBuffer>, size: number) => {
      const tex = new DataTexture(data, size, size, RedFormat);
      tex.magFilter = tex.minFilter = LinearFilter;
      tex.needsUpdate = true;
      return tex;
    };
    this.world = texture(bytes.subarray(0, nightWorldSize ** 2), nightWorldSize);
    this.city = texture(bytes.subarray(nightWorldSize ** 2), nightCitySize);
    this.bounds = { value: new Vector4(bounds.minX, bounds.minZ, 1 / (bounds.maxX - bounds.minX), 1 / (bounds.maxZ - bounds.minZ)) };
    this.origin.value.set(origin.x, origin.z);
  }

  applyLegacy(material: MeshStandardMaterial | MeshLambertMaterial) {
    const previous = material.onBeforeCompile.bind(material), cacheKey = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, renderer) => {
      previous(shader, renderer);
      shader.uniforms.bakedNightWorld = { value: this.world };
      shader.uniforms.bakedNightCity = { value: this.city };
      shader.uniforms.bakedNightOrigin = this.origin;
      shader.uniforms.bakedNightBounds = this.bounds;
      shader.uniforms.bakedNightWeight = this.weight;
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 bakedNightPosition;');
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        vec4 nightWorldPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          nightWorldPosition = instanceMatrix * nightWorldPosition;
        #endif
        bakedNightPosition = (modelMatrix * nightWorldPosition).xz;
      `);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `
        #include <common>
        varying vec2 bakedNightPosition;
        uniform sampler2D bakedNightWorld, bakedNightCity;
        uniform vec2 bakedNightOrigin;
        uniform vec4 bakedNightBounds;
        uniform float bakedNightWeight;
      `);
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
        #include <emissivemap_fragment>
        vec2 nightPoint = bakedNightPosition + bakedNightOrigin;
        vec2 nightCoarse = (nightPoint + 32000.0) / 64000.0;
        vec2 nightFine = (nightPoint - bakedNightBounds.xy) * bakedNightBounds.zw;
        vec2 nightEdge = abs(nightFine - .5);
        float nightBlend = smoothstep(0.0,.025,.5 - max(nightEdge.x,nightEdge.y));
        float nightRadiance = mix(texture2D(bakedNightWorld,nightCoarse).r,texture2D(bakedNightCity,nightFine).r,nightBlend);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(.24,.169,.11) * nightRadiance * bakedNightWeight;
      `);
    };
    material.customProgramCacheKey = () => cacheKey + '|baked-night';
  }

  dispose() {
    this.world.dispose();
    this.city.dispose();
  }
}
