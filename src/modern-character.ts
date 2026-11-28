import { MeshLambertNodeMaterial, type MeshLambertMaterial, type DataTexture, type Matrix4, type Vector3, Vector4, type Quaternion, type Color, type Node } from 'three/webgpu';
import { attribute, textureLoad, uniformArray, uniform, vec3, vec4, ivec2, int, float, mix, smoothstep, Fn, If, Loop, normalLocal, positionGeometry, positionPrevious, varying, materialReference } from 'three/tsl';
import type { LimbPose } from './limb';

export function surfaceMaterial(base: MeshLambertMaterial, topology: DataTexture, matrices: Matrix4[], kinds: number[], limbs: LimbPose[],
  hip: Vector3, hipRotation: Quaternion, neckTop: Vector3, headRotation: Quaternion, neckColor: Color) {
  const mat = new MeshLambertNodeMaterial({ map: base.map, alphaTest: base.alphaTest });
  const part = int(attribute<'float'>('surfacePart', 'float').add(.5)), vertex = int(attribute<'float'>('surfaceVertex','float').add(.5));
  const kind = uniformArray<'float'>(kinds,'float').element(part);
  const transform = uniformArray<'mat4'>(matrices,'mat4').element(part);
  const limb = int(kind.sub(1).clamp(0,3));
  const a = uniformArray<'vec3'>(limbs.map(l => l.start),'vec3').element(limb);
  const h = uniformArray<'vec3'>(limbs.map(l => l.hinge),'vec3').element(limb);
  const b = uniformArray<'vec3'>(limbs.map(l => l.end),'vec3').element(limb);
  const shape = uniformArray<'vec4'>(limbs.map(l => l.shape),'vec4').element(limb);
  const q1 = uniformArray<'vec4'>(limbs.map(l => l.first),'vec4').element(limb);
  const q2 = uniformArray<'vec4'>(limbs.map(l => l.second),'vec4').element(limb);
  const rotate = (q: Node<'vec4'>, v: Node<'vec3'>) => v.add(q.xyz.cross(q.xyz.cross(v).add(v.mul(q.w))).mul(2));
  const quaternion = (q: Quaternion) => {
    const value = new Vector4();
    return uniform(value).onObjectUpdate(() => value.set(q.x,q.y,q.z,q.w));
  };
  const hipQ = quaternion(hipRotation), headQ = quaternion(headRotation);
  const deform = (p: Node<'vec3'>) => Fn(() => {
    const v = p.toVar();
    If(kind.greaterThanEqual(1).and(kind.lessThanEqual(4)), () => {
      const t = p.x, span = shape.w.mul(.34), u = t.sub(.5).add(span).div(span.mul(2).max(.000001)), k = u.oneMinus();
      const center = t.lessThan(.5).select(mix(a,h,t.mul(2)),mix(h,b,t.mul(2).sub(1))).toVar();
      If(t.sub(.5).abs().lessThan(span), () => { center.assign(mix(h,a,span.mul(2)).mul(k.mul(k)).add(h.mul(u.mul(k).mul(2))).add(mix(h,b,span.mul(2)).mul(u.mul(u)))); });
      const width = mix(shape.x,shape.y,t).mul(.5);
      const depth = width.mul(mix(mix(shape.z,.87,shape.w),1,t.sub(.5).abs().mul(5).min(1)));
      const cross = vec3(p.y.lessThan(.5).or(p.y.greaterThan(2.5)).select(width.negate(),width),0,p.y.lessThan(1.5).select(depth.negate(),depth));
      const cosine = q1.dot(q2), end = cosine.lessThan(0).select(q2.negate(),q2);
      const angle = cosine.abs().min(1).acos(), weight = smoothstep(.28,.72,t);
      const rotation = angle.lessThan(.00032).select(mix(q1,end,weight).normalize(),
        q1.mul(weight.oneMinus().mul(angle).sin()).add(end.mul(weight.mul(angle).sin())).div(angle.sin().max(.000001)));
      v.assign(rotate(rotation,cross).add(center));
    }).ElseIf(kind.equal(5), () => {
      const deformed = rotate(hipQ,vec3(p.x.mul(.95),p.y.add(.325),p.z)).add(uniform(hip));
      v.assign(mix(p,deformed,smoothstep(-.325,.08,p.y).oneMinus()));
    }).ElseIf(kind.equal(6), () => {
      const end = rotate(headQ,vec3(p.x,0,p.z)).add(uniform(neckTop));
      v.assign(mix(vec3(p.x,.42,p.z),end,p.y.add(.075).div(.15)));
    });
    return v;
  })();
  const position = deform(positionGeometry);
  const normal = Fn(() => {
    const n = attribute<'vec3'>('normal','vec3').toVar();
    If(kind.notEqual(0), () => {
      const sum = vec3(0).toVar(), count = int(textureLoad(topology,ivec2(int(0),vertex)).w.add(.5));
      Loop({ start: int(0), end: count }, ({ i }) => {
        const pair = textureLoad(topology,ivec2(int(1).add(i.div(2)),vertex));
        const ids = i.mod(2).equal(0).select(pair.xy,pair.zw);
        const neighbor = (id: Node<'float'>) => deform(textureLoad(topology,ivec2(int(0),int(id.add(.5)))).xyz);
        sum.addAssign(neighbor(ids.x).sub(position).cross(neighbor(ids.y).sub(position)));
      });
      n.assign(sum.div(sum.length().max(.000001)));
    });
    return transform.mul(vec4(n,0)).xyz;
  })();
  const deformedPosition = transform.mul(vec4(position,1)).xyz;
  mat.positionNode = Fn(builder => {
    normalLocal.assign(normal);
    // Preserve camera and root motion without reprojecting the unposed bind geometry.
    if (builder.renderer.getMRT()?.has('velocity')) positionPrevious.assign(deformedPosition);
    return deformedPosition;
  })();
  mat.castShadowPositionNode = transform.mul(vec4(position,1)).xyz;
  const map = materialReference('map','texture',mat) as unknown as Node<'vec4'>;
  mat.colorNode = varying(float(kind.equal(6))).greaterThan(.5).select(vec4(uniform(neckColor),1),map);
  return mat;
}
