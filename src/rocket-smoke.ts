import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, DynamicDrawUsage, Points, ShaderMaterial } from 'three';
import { RangeCombat } from './combat';

export class RocketSmoke {
  private readonly geometry = new BufferGeometry();
  private readonly positions: BufferAttribute;
  private readonly births: BufferAttribute;
  private readonly material = new ShaderMaterial({
    name: 'rocket-smoke',
    transparent: true,
    depthWrite: false,
    uniforms: { viewportHeight: { value: 1 }, time: { value: 0 }, lifetime: { value: RangeCombat.smokeLifetime } },
    vertexShader: `
      uniform float viewportHeight;
      uniform float time;
      uniform float lifetime;
      attribute float born;
      varying float opacity;
      varying float seed;
      void main() {
        float age = (time - born) / lifetime;
        if (age < 0. || age >= 1.) {
          gl_Position = vec4(2., 2., 2., 1.);
          gl_PointSize = 1.;
          opacity = seed = 0.;
          return;
        }
        seed = fract(sin(dot(position, vec3(.319, .623, .851))) * 17913.43);
        vec3 drift = vec3(seed - .5, .46 + .32 * seed, .35 - seed);
        vec4 eye = modelViewMatrix * vec4(position + drift * age, 1.);
        float width = .18 + age * (.29 + .11 * seed);
        gl_PointSize = clamp(width * viewportHeight * projectionMatrix[1][1] / max(.3, -eye.z), 1., 110.);
        gl_Position = projectionMatrix * eye;
        opacity = (.40 + seed * .14) * (1. - smoothstep(.18, 1., age));
      }`,
    fragmentShader: `
      varying float opacity;
      varying float seed;
      void main() {
        vec2 p = (gl_PointCoord - .5) * 2.;
        float edge = length(p) + .08 * sin(p.x * 10. + seed * 8.) * cos(p.y * 9. - seed * 5.);
        float fade = 1. - smoothstep(.05, 1., edge);
        gl_FragColor = vec4(mix(vec3(.31, .29, .25), vec3(.64, .61, .55), seed), opacity * fade);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  readonly points = new Points(this.geometry, this.material);
  private last?: RangeCombat['rocketSmoke'][number];
  private cursor = 0;
  private count = 0;

  private readonly modern?: ReturnType<typeof import('./modern-rendering').smokeSprite>;
  get visual() { return this.modern?.sprite ?? this.points; }

  constructor(module?: typeof import('./modern-rendering')) {
    const Attribute = module ? InstancedBufferAttribute : BufferAttribute;
    this.positions = new Attribute(new Float32Array(RangeCombat.smokeLimit * 3), 3).setUsage(DynamicDrawUsage);
    this.births = new Attribute(new Float32Array(RangeCombat.smokeLimit), 1).setUsage(DynamicDrawUsage);
    this.modern = module?.smokeSprite(this.positions, this.births, RangeCombat.smokeLifetime);
    this.geometry.setAttribute('position', this.positions);
    this.geometry.setAttribute('born', this.births);
    this.points.frustumCulled = false;
    this.points.visible = false;
  }

  update(combat: RangeCombat, viewportHeight: number) {
    const smoke = combat.rocketSmoke;
    this.visual.visible = smoke.length > 0;
    if (!smoke.length) {
      this.last = undefined;
      this.cursor = this.count = 0;
      return;
    }
    const newest = smoke[smoke.length - 1];
    if (newest !== this.last) {
      let start = smoke.length;
      while (start > 0 && smoke[start - 1] !== this.last) start--;
      if (start === 0) this.cursor = this.count = 0;
      for (let i = start; i < smoke.length; i++) {
        const { position, born } = smoke[i];
        this.positions.setXYZ(this.cursor, position.x, position.y, position.z);
        this.births.setX(this.cursor, born);
        this.positions.addUpdateRange(this.cursor * 3, 3);
        this.births.addUpdateRange(this.cursor, 1);
        this.cursor = (this.cursor + 1) % RangeCombat.smokeLimit;
      }
      this.count = Math.min(RangeCombat.smokeLimit, this.count + smoke.length - start);
      this.positions.needsUpdate = this.births.needsUpdate = true;
      this.geometry.setDrawRange(0, this.count);
      this.last = newest;
    }
    if (this.modern) { this.modern.sprite.count = this.count; this.modern.time.value = combat.time; }
    this.material.uniforms.time.value = combat.time;
    this.material.uniforms.viewportHeight.value = viewportHeight;
  }

  dispose() {
    this.geometry.dispose();
    this.modern?.sprite.material.dispose();
    this.material.dispose();
  }
}
