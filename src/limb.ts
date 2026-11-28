import {
  BufferAttribute, BufferGeometry, DynamicDrawUsage, MathUtils, Mesh, Quaternion, Vector3, Vector4, type Matrix4,
  type MeshLambertMaterial,
} from 'three';

const rings = 7;
const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
const down = new Vector3(0, -1, 0);

export function bendableLimb(material: MeshLambertMaterial, atlasX: number, topWidth: number, bottomWidth: number, gpu = false) {
  const geometry = new BufferGeometry();
  const positions = new BufferAttribute(new Float32Array((rings * 8 + 8) * 3), 3)
    .setUsage(DynamicDrawUsage);
  const uv = new BufferAttribute(new Float32Array(positions.count * 2), 2);
  const indices: number[] = [];
  // The skin atlas has four side strips followed by independent end faces.
  const atlasFaces = [atlasX + 4, atlasX + 8, atlasX + 12, atlasX];
  for (let face = 0; face < 4; face += 1) {
    const offset = face * rings * 2;
    for (let row = 0; row < rings; row += 1) {
      const vertex = offset + row * 2;
      const v = 1 - MathUtils.lerp(20.02, 31.98, row / (rings - 1)) / 32;
      uv.setXY(vertex, (atlasFaces[face] + 0.02) / 64, v);
      uv.setXY(vertex + 1, (atlasFaces[face] + 3.98) / 64, v);
      if (row < rings - 1) indices.push(vertex, vertex + 1, vertex + 2, vertex + 1, vertex + 3, vertex + 2);
    }
  }
  const caps = rings * 8;
  for (let corner = 0; corner < 4; corner += 1) {
    const [x, z] = corners[corner];
    uv.setXY(caps + corner, (atlasX + 4 + (x > 0 ? 3.98 : 0.02)) / 64, 1 - (16 + (z > 0 ? 3.98 : 0.02)) / 32);
    uv.setXY(caps + 4 + corner, (atlasX + 8 + (x > 0 ? 3.98 : 0.02)) / 64, 1 - (16 + (z > 0 ? 3.98 : 0.02)) / 32);
  }
  indices.push(caps, caps + 2, caps + 1, caps, caps + 3, caps + 2,
    caps + 4, caps + 5, caps + 6, caps + 4, caps + 6, caps + 7);
  geometry.setAttribute('position', positions);
  geometry.setAttribute('uv', uv);
  geometry.setIndex(indices);
  // GPU vertices carry their longitudinal coordinate and corner, rather than animated positions.
  if (gpu) {
    for (let corner = 0; corner < 4; corner++) for (let row = 0; row < rings; row++) {
      const edge = corner * rings * 2 + row * 2;
      const previous = ((corner + 3) % 4) * rings * 2 + row * 2 + 1;
      positions.setXYZ(edge, row / (rings - 1), corner, 0);
      positions.setXYZ(previous, row / (rings - 1), corner, 0);
      if (row === 0 || row === rings - 1) positions.setXYZ(caps + (row === 0 ? 0 : 4) + corner, row / (rings - 1), corner, 0);
    }
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(positions.count * 3), 3));
  }
  const mesh = new Mesh(geometry, material);
  const a = new Vector3(), b = new Vector3(), center = new Vector3(), point = new Vector3();
  const incoming = new Vector3(), outgoing = new Vector3();
  const first = new Quaternion(), second = new Quaternion(), rotation = new Quaternion();
  const pose = { start: new Vector3(), hinge: new Vector3(), end: new Vector3(), first, second,
    shape: new Vector4(topWidth, bottomWidth, 1, 0) };

  function update(start: Vector3, hinge: Vector3, end: Vector3, frame?: Quaternion, rounding = 0, footing?: Matrix4) {
    a.subVectors(hinge, start).normalize();
    b.subVectors(end, hinge).normalize();
    if (frame) first.copy(frame);
    else first.setFromUnitVectors(down, a);
    second.setFromUnitVectors(a, b).multiply(first);
    const bend = Math.sqrt(Math.max(0.20, (1 + a.dot(b)) * 0.5));
    if (gpu) {
      pose.start.copy(start); pose.hinge.copy(hinge); pose.end.copy(end);
      pose.shape.set(topWidth, bottomWidth, bend, rounding);
      if (!footing) return Infinity;
    }
    const span = rounding * .34;
    if (span > 0) {
      incoming.copy(hinge).lerp(start, span * 2);
      outgoing.copy(hinge).lerp(end, span * 2);
    }
    let lowest = Infinity;
    for (let row = 0; row < rings; row += 1) {
      const t = row / (rings - 1);
      if (span > 0 && Math.abs(t - .5) < span) {
        const u = (t - .5 + span) / (2 * span);
        center.copy(incoming).multiplyScalar((1 - u) ** 2)
          .addScaledVector(hinge, 2 * u * (1 - u)).addScaledVector(outgoing, u ** 2);
      } else if (t < 0.5) center.copy(start).lerp(hinge, t * 2);
      else center.copy(hinge).lerp(end, t * 2 - 1);
      const blend = MathUtils.smoothstep(t, 0.28, 0.72);
      rotation.copy(first).slerp(second, blend);
      const halfWidth = MathUtils.lerp(topWidth, bottomWidth, t) / 2;
      const depth = halfWidth * MathUtils.lerp(MathUtils.lerp(bend, .87, rounding), 1, Math.min(1, Math.abs(t - 0.5) * 5));
      for (let corner = 0; corner < 4; corner += 1) {
        const [x, z] = corners[corner];
        point.set(x * halfWidth, 0, z * depth).applyQuaternion(rotation).add(center);
        if (footing) {
          const e = footing.elements;
          lowest = Math.min(lowest, e[1] * point.x + e[5] * point.y + e[9] * point.z + e[13]);
        }
        if (gpu) continue;
        const edge = corner * rings * 2 + row * 2;
        const previous = ((corner + 3) % 4) * rings * 2 + row * 2 + 1;
        positions.setXYZ(edge, point.x, point.y, point.z);
        positions.setXYZ(previous, point.x, point.y, point.z);
        if (row === 0 || row === rings - 1) {
          positions.setXYZ(caps + (row === 0 ? 0 : 4) + corner, point.x, point.y, point.z);
        }
      }
    }
    if (!gpu) {
      positions.needsUpdate = true;
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
    }
    return lowest;
  }
  return { mesh, update, pose };
}

export type LimbPose = ReturnType<typeof bendableLimb>['pose'];
