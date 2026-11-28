import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

export class NightVisionPass extends ShaderPass {
  constructor() {
    super({
      uniforms: { tDiffuse: { value: null }, time: { value: 0 } },
      vertexShader: `varying vec2 vUv; void main(){vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader: `uniform sampler2D tDiffuse; uniform float time; varying vec2 vUv;
        void main(){
          // Operate on linear HDR light, before OutputPass converts to sRGB.
          // One luminance gain preserves hue; a smooth shoulder protects lamps.
          vec3 c=max(texture2D(tDiffuse,vUv).rgb,vec3(0.0));
          float l=dot(c,vec3(.2126,.7152,.0722));
          float amplified=l*26.0;
          float normalized=amplified/(.18+amplified);
          // Increase midtone separation while keeping a continuous toe and shoulder.
          float shadows=pow(normalized,1.30);
          float highlights=pow(1.0-normalized,1.30);
          float mapped=.82*shadows/max(shadows+highlights,.000001);
          vec3 lifted=c*(mapped/max(l,.000001));
          lifted=mix(lifted,vec3(mapped),.06);
          // Compress saturated highlights smoothly rather than clipping channels.
          float peak=max(lifted.r,max(lifted.g,lifted.b));
          lifted*=1.0/(1.0+max(peak-.80,0.0));
          float n=fract(sin(dot(gl_FragCoord.xy+floor(time*36.0),vec2(12.9898,78.233)))*43758.5453)-.5;
          float vignette=1.0-.12*dot(vUv-.5,vUv-.5);
          // Multiplicative, faint grain cannot turn the darkest samples black.
          gl_FragColor=vec4(lifted*vignette*(1.0+n*.045)*.25,1.0);
        }`,
    });
    this.material.name = 'night-vision';
    this.enabled = false;
  }
}
