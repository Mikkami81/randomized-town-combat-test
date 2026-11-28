import {
  BufferGeometry, Color, DataTexture, Float32BufferAttribute, FloatType,
  Matrix4, Mesh, MeshDepthMaterial, MeshDistanceMaterial, NearestFilter, Quaternion,
  RGBAFormat, RGBADepthPacking, Sphere, Vector3, type Group, type MeshLambertMaterial,
} from 'three';
import type { LimbPose } from './limb';

type Part = { mesh: Mesh; kind: number };

// All parts remain separate transform controls, but their visible surfaces share one draw.
// Adjacency is static; the GPU reconstructs the same area-weighted normals as BufferGeometry.
export function characterSurface(root: Group, material: MeshLambertMaterial, neckColor: Color,
  parts: Part[], limbs: LimbPose[], modern?: typeof import('./modern-rendering')) {
  const positions: number[] = [], normals: number[] = [], uv: number[] = [], indices: number[] = [];
  const partIds: number[] = [], vertexIds: number[] = [];
  for (const [partId, { mesh }] of parts.entries()) {
    const geometry = mesh.geometry, p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
    const tex = geometry.getAttribute('uv'), base = positions.length / 3;
    for (let i = 0; i < p.count; i++) {
      positions.push(p.getX(i), p.getY(i), p.getZ(i));
      normals.push(n.getX(i), n.getY(i), n.getZ(i));
      uv.push(tex.getX(i), tex.getY(i)); partIds.push(partId); vertexIds.push(base + i);
    }
    const source = geometry.index;
    for (let i = 0; i < (source?.count ?? p.count); i++) indices.push(base + (source ? source.getX(i) : i));
  }
  const count = positions.length / 3;
  const adjacent: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3);
    adjacent[a].push(b, c); adjacent[b].push(c, a); adjacent[c].push(a, b);
  }
  if (adjacent.some(entry => entry.length > 12)) throw new Error('Character surface exceeds six adjacent triangles');
  const data = new Float32Array(count * 16).fill(-1);
  for (let i = 0; i < count; i++) {
    data.set([...positions.slice(i * 3, i * 3 + 3), adjacent[i].length / 2], i * 16);
    data.set(adjacent[i], i * 16 + 4);
  }
  const topology = new DataTexture(data, 4, count, RGBAFormat, FloatType);
  topology.minFilter = topology.magFilter = NearestFilter;
  topology.generateMipmaps = false; topology.needsUpdate = true;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.setAttribute('surfacePart', new Float32BufferAttribute(partIds, 1));
  geometry.setAttribute('surfaceVertex', new Float32BufferAttribute(vertexIds, 1));
  geometry.setIndex(indices);
  // Covers the full existing action envelope, including prone, diving and extended arms.
  geometry.boundingSphere = new Sphere(new Vector3(0, 1, 0), 4);
  const matrices = parts.map(() => new Matrix4());
  const transformNodes: { node: import('three').Object3D; local: Matrix4; parent: Matrix4 }[] = [];
  const transforms = new Map<import('three').Object3D, Matrix4>([[root, new Matrix4()]]);
  const collect = (node: import('three').Object3D): Matrix4 => {
    const previous = transforms.get(node);
    if (previous) return previous;
    const parent = collect(node.parent!), local = new Matrix4();
    transforms.set(node, local); transformNodes.push({ node, local, parent });
    return local;
  };
  const partTransforms = parts.map(part => collect(part.mesh));
  const hip = new Vector3(), hipRotation = new Quaternion(), neckTop = new Vector3(), headRotation = new Quaternion();
  const surfaceMaterial = modern?.surfaceMaterial(material, topology, matrices, parts.map(p => p.kind), limbs, hip, hipRotation, neckTop, headRotation, neckColor) ?? material;
  const mesh = new Mesh(geometry, surfaceMaterial);
  if (!modern) {
    const uniforms = {
      surfaceTopology: { value: topology }, surfaceMatrices: { value: matrices },
      surfaceKinds: { value: parts.map(part => part.kind) }, surfaceNeckColor: { value: neckColor },
      surfaceStart: { value: limbs.map(limb => limb.start) }, surfaceHinge: { value: limbs.map(limb => limb.hinge) },
      surfaceEnd: { value: limbs.map(limb => limb.end) }, surfaceFirst: { value: limbs.map(limb => limb.first) },
      surfaceSecond: { value: limbs.map(limb => limb.second) }, surfaceShape: { value: limbs.map(limb => limb.shape) },
      surfaceHip: { value: hip }, surfaceHipRotation: { value: hipRotation },
      surfaceNeckTop: { value: neckTop }, surfaceHeadRotation: { value: headRotation },
    };
    const declarations = /* glsl */`
attribute float surfacePart;
attribute float surfaceVertex;
uniform sampler2D surfaceTopology;
uniform mat4 surfaceMatrices[${parts.length}];
uniform float surfaceKinds[${parts.length}];
uniform vec3 surfaceStart[4], surfaceHinge[4], surfaceEnd[4];
uniform vec4 surfaceFirst[4], surfaceSecond[4], surfaceShape[4];
uniform vec3 surfaceHip, surfaceNeckTop;
uniform vec4 surfaceHipRotation, surfaceHeadRotation;
varying float surfaceSolid;
vec3 surfaceRotate(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec4 surfaceSlerp(vec4 a, vec4 b, float t) {
    float cosine = dot(a, b);
    if (cosine < 0.0) { b = -b; cosine = -cosine; }
    float sine2 = max(0.0, 1.0 - cosine * cosine);
    if (sine2 < 0.0000001) return normalize(mix(a, b, t));
    float sine = sqrt(sine2), angle = atan(sine, cosine);
    return (sin((1.0-t)*angle)*a + sin(t*angle)*b) / sine;
}
vec3 surfaceLocal(vec3 p, int kind) {
    if (kind >= 1 && kind <= 4) {
      int limb = kind - 1;
      vec3 a = surfaceStart[limb], h = surfaceHinge[limb], b = surfaceEnd[limb];
      vec4 shape = surfaceShape[limb];
      float t = p.x, span = shape.w * 0.34;
      vec3 center;
      if (span > 0.0 && abs(t-0.5) < span) {
        float u = (t-0.5+span) / (2.0*span);
        center = mix(h, a, span*2.0)*(1.0-u)*(1.0-u) + h*(2.0*u*(1.0-u)) + mix(h,b,span*2.0)*u*u;
      } else center = t < 0.5 ? mix(a,h,t*2.0) : mix(h,b,t*2.0-1.0);
      float width = mix(shape.x, shape.y, t)*0.5;
      float depth = width * mix(mix(shape.z,0.87,shape.w),1.0,min(1.0,abs(t-0.5)*5.0));
      int corner = int(p.y + 0.5);
      vec3 crossSection = vec3((corner == 0 || corner == 3) ? -width : width, 0.0, corner < 2 ? -depth : depth);
      return surfaceRotate(surfaceSlerp(surfaceFirst[limb],surfaceSecond[limb],smoothstep(0.28,0.72,t)), crossSection) + center;
    }
    if (kind == 5) {
      vec3 deformed = surfaceRotate(surfaceHipRotation,vec3(p.x*0.95,p.y+0.325,p.z)) + surfaceHip;
      return mix(p,deformed,1.0-smoothstep(-0.325,0.08,p.y));
    }
    if (kind == 6) {
      float t = (p.y+0.075)/0.15;
      vec3 bottom = vec3(p.x,${(0.17 + 0.65 / 2 - 0.075).toFixed(6)},p.z);
      return mix(bottom,surfaceRotate(surfaceHeadRotation,vec3(p.x,0.0,p.z))+surfaceNeckTop,t);
    }
    return p;
}
vec3 surfaceNormalAt(int vertex, int kind, vec3 p) {
    vec3 sum = vec3(0.0);
    int triangles = int(texelFetch(surfaceTopology,ivec2(0,vertex),0).w+0.5);
    for (int i=0; i<6; i++) {
      if (i >= triangles) break;
      vec4 pair = texelFetch(surfaceTopology,ivec2(1+i/2,vertex),0);
      vec2 neighbors = (i%2 == 0) ? pair.xy : pair.zw;
      vec3 b = surfaceLocal(texelFetch(surfaceTopology,ivec2(0,int(neighbors.x+0.5)),0).xyz,kind);
      vec3 c = surfaceLocal(texelFetch(surfaceTopology,ivec2(0,int(neighbors.y+0.5)),0).xyz,kind);
      sum += cross(b-p,c-p);
    }
    float length2 = dot(sum,sum);
    return length2 > 0.0 ? sum*inversesqrt(length2) : vec3(0.0);
}
`;
    const patch: MeshLambertMaterial['onBeforeCompile'] = shader => {
      Object.assign(shader.uniforms, uniforms);
      const needsNormal = shader.vertexShader.includes('#include <beginnormal_vertex>');
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\n' + declarations)
        .replace('void main() {', `void main() {
          int part = int(surfacePart+0.5), kind = int(surfaceKinds[part]+0.5);
          surfaceSolid = kind == 6 ? 1.0 : 0.0;
          vec3 surfacePoint = surfaceLocal(position,kind);
          ${needsNormal ? 'vec3 surfaceNormal = kind == 0 ? normal : surfaceNormalAt(int(surfaceVertex+0.5),kind,surfacePoint);' : ''}`)
        .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = mat3(surfaceMatrices[part]) * surfaceNormal;')
        .replace('#include <begin_vertex>', 'vec3 transformed = (surfaceMatrices[part]*vec4(surfacePoint,1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float surfaceSolid; uniform vec3 surfaceNeckColor;')
        .replace('#include <map_fragment>', 'if (surfaceSolid > 0.5) { diffuseColor.rgb *= surfaceNeckColor; } else {\n#include <map_fragment>\n}');
    };
    material.onBeforeCompile = patch;
    material.customProgramCacheKey = () => `character-surface-v1-${parts.length}`;
    mesh.customDepthMaterial = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, map: material.map, alphaTest: material.alphaTest });
    mesh.customDistanceMaterial = new MeshDistanceMaterial({ map: material.map, alphaTest: material.alphaTest });
    for (const shadow of [mesh.customDepthMaterial, mesh.customDistanceMaterial]) {
      shadow.onBeforeCompile = patch;
      shadow.customProgramCacheKey = material.customProgramCacheKey;
    }
  }
  mesh.castShadow = parts.some(part => part.mesh.castShadow);
  mesh.receiveShadow = parts.some(part => part.mesh.receiveShadow);
  for (const part of parts) part.mesh.visible = false;
  root.add(mesh);
  geometry.addEventListener('dispose', () => {
    topology.dispose(); mesh.customDepthMaterial?.dispose(); mesh.customDistanceMaterial?.dispose();
  });
  return {
    mesh, geometry, topology, parts, matrices,
    setTorso(position: Vector3, rotation: Quaternion) { hip.copy(position); hipRotation.copy(rotation); },
    setNeck(top: Vector3, rotation: Quaternion) { neckTop.copy(top); headRotation.copy(rotation); },
    update() {
      for (const { node, local, parent } of transformNodes) {
        if (node.matrixAutoUpdate) node.updateMatrix();
        local.multiplyMatrices(parent, node.matrix);
      }
      for (let i = 0; i < matrices.length; i++) matrices[i].copy(partTransforms[i]);
    },
  };
}
