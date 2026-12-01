import { BackSide, MeshBasicNodeMaterial, MeshLambertNodeMaterial, MeshStandardNodeMaterial, Sprite, SpriteNodeMaterial, type MeshLambertMaterial, type MeshStandardMaterial, type DataArrayTexture, type Texture, type Vector3, type BufferAttribute, type Node } from 'three/webgpu';
import { diffuseColor, emissive, materialEmissive, materialColor, attribute, uniform, positionGeometry, positionWorld, texture, uv, vec2, vec3, vec4, float, mix, smoothstep, Fn, dFdx, dFdy, normalMap, instancedDynamicBufferAttribute, varying, cameraProjectionMatrix, modelViewMatrix, viewportSize } from 'three/tsl';
import type { NightLighting } from './night-lighting';

export function nightMaterial(base: MeshStandardMaterial | MeshStandardNodeMaterial | MeshLambertMaterial, bake: NightLighting) {
  const shared = { color: base.color, map: base.map, vertexColors: base.vertexColors,
    emissive: base.emissive, emissiveMap: base.emissiveMap, emissiveIntensity: base.emissiveIntensity,
    side: base.side, flatShading: base.flatShading };
  const mat = base instanceof MeshStandardNodeMaterial ? base : 'isMeshStandardMaterial' in base
    ? new MeshStandardNodeMaterial({ ...shared, normalMap: base.normalMap, normalScale: base.normalScale,
      roughness: base.roughness, metalness: base.metalness })
    : new MeshLambertNodeMaterial(shared);
  const origin = uniform(bake.origin.value), bounds = uniform(bake.bounds.value);
  const weight = uniform(0).onRenderUpdate(() => bake.weight.value);
  const p = positionWorld.xz.add(origin);
  const coarse = p.add(32000).div(64000);
  const fine = p.sub(bounds.xy).mul(bounds.zw);
  const center = fine.sub(.5).abs();
  const blend = smoothstep(0, .025, float(.5).sub(center.x.max(center.y)));
  const radiance = mix(texture(bake.world, coarse).r, texture(bake.city, fine).r, blend);
  mat.emissiveNode = materialEmissive.add(diffuseColor.rgb.mul(vec3(.24, .169, .11)).mul(radiance.mul(weight)));
  return mat;
}

export function cloudMaterial(map: Texture, eye: Vector3, offset: Vector3, light: { value: number }) {
  const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: BackSide, fog: false, toneMapped: false });
  const observer = uniform(eye), shift = uniform(offset), daylight = uniform(1).onRenderUpdate(() => light.value);
  const ray = positionGeometry.normalize(), delta = float(760).sub(observer.y);
  const distance = delta.div(ray.y.sign().mul(ray.y.abs().max(.001)).add(.0000001));
  const clouds = texture(map,observer.xz.add(ray.xz.mul(distance)).div(2900).add(shift.xz));
  mat.colorNode = vec4(clouds.rgb.mul(mix(vec3(.004,.007,.014),vec3(1),daylight)), clouds.a.mul(smoothstep(.055,.22,ray.y.abs()))
    .mul(smoothstep(0,36,delta.abs())).mul(float(distance.greaterThan(0))));
  return mat;
}

export function distantMaterial(base: MeshStandardMaterial, layers: DataArrayTexture) {
  const mat = new MeshStandardNodeMaterial({ map: base.map, roughness: base.roughness, vertexColors: true });
  const coords = uv();
  mat.colorNode = texture(layers,coords.fract()).depth(attribute<'float'>('surfaceLayer','float').add(.5).floor()).grad(dFdx(coords),dFdy(coords));
  return mat;
}

export function groundMaterial(base: MeshStandardMaterial, push: boolean) {
  const mat = new MeshStandardNodeMaterial({ map: base.map, normalMap: base.normalMap, color: base.color, roughness: base.roughness, metalness: base.metalness });
  mat.normalScale.copy(base.normalScale);
  const hash = (p: Node<'vec2'>) => {
    const h = p.xyx.mul(.1031).fract(), v = h.add(h.dot(h.yzx.add(33.33)));
    return v.x.add(v.y).mul(v.z).fract();
  };
  const noise = (p: Node<'vec2'>) => {
    const i = p.floor(), f = p.fract(), t = f.mul(f).mul(vec2(3).sub(f.mul(2)));
    return mix(mix(hash(i),hash(i.add(vec2(1,0))),t.x),mix(hash(i.add(vec2(0,1))),hash(i.add(1)),t.x),t.y);
  };
  const sample = (map: Texture, normal: boolean) => Fn(() => {
    const coords = uv(), grid = coords.mul(.35);
    const p = push ? grid.add(vec2(noise(grid.mul(.64)),noise(grid.mul(.64).add(vec2(21.7,41.2)))).mul(.85)) : grid;
    const cell = p.floor(), f = p.fract(), dx = dFdx(coords), dy = dFdy(coords);
    const sum = vec4(0).toVar(), total = float(0).toVar();
    for (let i = 0; i < 4; i++) {
      const corner = vec2(i % 2, Math.floor(i / 2)), id = cell.add(corner);
      const h = push ? hash(id) : id.dot(vec2(127.1,311.7)).sin().mul(43758.5453).fract();
      const angle = push ? hash(id.add(vec2(19.7,6.3))).mul(Math.PI * 2) : h.mul(4).floor().mul(Math.PI / 2);
      const scale = push ? mix(.83,1.2,hash(id.add(vec2(8.3,29.7)))) : float(1);
      const c = angle.cos(), s = angle.sin();
      const rotate = (v: Node<'vec2'>) => vec2(c.mul(v.x).add(s.mul(v.y)),c.mul(v.y).sub(s.mul(v.x))).mul(scale);
      const dist = f.sub(corner).abs(), w = smoothstep(0,1,dist.x).oneMinus().mul(smoothstep(0,1,dist.y).oneMinus());
      const texel = texture(map,rotate(coords).add(vec2(h,h.mul(37).fract()).mul(41))).grad(rotate(dx),rotate(dy));
      const n = texel.xy.mul(2).sub(1);
      const oriented = vec2(c.mul(n.x).sub(s.mul(n.y)),s.mul(n.x).add(c.mul(n.y))).mul(.5).add(.5);
      sum.addAssign((normal ? vec4(oriented,texel.zw) : texel).mul(w));
      total.addAssign(w);
    }
    const result = sum.div(total.max(.001));
    if (push && !normal) {
      const wear = noise(coords.mul(.57)).mul(.65).add(noise(coords.mul(1.27).add(vec2(7,11))).mul(.35));
      return vec4(result.rgb.mul(mix(.84,1.12,wear)),result.a);
    }
    return result;
  })();
  mat.colorNode = sample(base.map!,false).mul(uniform(mat.color));
  if (base.normalMap) mat.normalNode = normalMap(sample(base.normalMap,true),uniform(mat.normalScale));
  return mat;
}

export function smokeSprite(positions: BufferAttribute, births: BufferAttribute, lifetime: number) {
  const mat = new SpriteNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  const pos = instancedDynamicBufferAttribute<'vec3'>(positions,'vec3');
  const born = instancedDynamicBufferAttribute<'float'>(births,'float'), time = uniform(0);
  const age = time.sub(born).div(lifetime), seed = pos.dot(vec3(.319,.623,.851)).sin().mul(17913.43).fract();
  const center = pos.add(vec3(seed.sub(.5),seed.mul(.32).add(.46),float(.35).sub(seed)).mul(age));
  mat.positionNode = center;
  const width = age.mul(seed.mul(.11).add(.29)).add(.18);
  const pixel = modelViewMatrix.mul(vec4(center,1)).z.negate().max(.3).div(viewportSize.y.mul(cameraProjectionMatrix.mul(vec4(0, 1, 0, 0)).y));
  mat.scaleNode = vec2(width.div(pixel).clamp(1,110).mul(pixel).mul(2));
  const p = uv().sub(.5).mul(2), noise = p.x.mul(10).add(seed.mul(8)).sin().mul(p.y.mul(9).sub(seed.mul(5)).cos()).mul(.08);
  const alpha = smoothstep(.05,1,p.length().add(noise)).oneMinus().mul(varying(seed.mul(.14).add(.40).mul(smoothstep(.18,1,age).oneMinus()).mul(float(age.greaterThanEqual(0).and(age.lessThan(1))))));
  mat.colorNode = vec4(mix(vec3(.31,.29,.25),vec3(.64,.61,.55),varying(seed)),alpha);
  const sprite = new Sprite(mat);
  sprite.frustumCulled = false;
  sprite.visible = false;
  return { sprite, time };
}

export function streetLampLens(glow: { value: number }) {
  const lens = new MeshBasicNodeMaterial({ color: 0xbda584 });
  const intensity = uniform(0).onObjectUpdate(() => glow.value);
  lens.colorNode = Fn(builder => {
    if (builder.renderer.getMRT()?.has('emissive')) emissive.assign(materialColor.rgb.mul(intensity));
    return materialColor;
  })();
  return lens;
}
