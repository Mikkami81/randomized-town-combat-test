import { Vector2 } from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

export class SharpenPass extends ShaderPass {
  constructor() {
    super({
      name: 'GentleSharpen',
      uniforms: { tDiffuse: { value: null }, texel: { value: new Vector2() } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform vec2 texel;
        varying vec2 vUv;
        void main() {
          vec4 center = texture2D(tDiffuse, vUv);
          vec3 left = texture2D(tDiffuse, vUv - vec2(texel.x, 0.0)).rgb;
          vec3 right = texture2D(tDiffuse, vUv + vec2(texel.x, 0.0)).rgb;
          vec3 up = texture2D(tDiffuse, vUv + vec2(0.0, texel.y)).rgb;
          vec3 down = texture2D(tDiffuse, vUv - vec2(0.0, texel.y)).rgb;
          vec3 low = min(center.rgb, min(min(left, right), min(up, down)));
          vec3 high = max(center.rgb, max(max(left, right), max(up, down)));
          vec3 contrast = high - low;
          vec3 weight = 0.24 * smoothstep(vec3(0.015), vec3(0.08), contrast)
            * (1.0 - 0.8 * smoothstep(vec3(0.18), vec3(0.5), contrast));
          vec3 avg = (left + right + up + down) * 0.25;
          gl_FragColor = vec4(clamp(center.rgb + weight * (center.rgb - avg), low, high), center.a);
        }
      `,
    });
  }

  override setSize(width: number, height: number) {
    this.uniforms.texel.value.set(1 / width, 1 / height);
  }
}
