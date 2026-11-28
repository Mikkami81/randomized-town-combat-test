import { BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshLambertMaterial } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Keep the original material and every vertex; only combine rigid siblings. */
export function batchRigidMeshes(group: Group) {
  const batches = new Map<string, Mesh[]>();
  for (const child of group.children) {
    if (!(child instanceof Mesh) || Array.isArray(child.material) || child.material.transparent || child.children.length) continue;
    const key = `${child.material.id}:${Number(child.castShadow)}:${Number(child.receiveShadow)}`;
    const parts = batches.get(key) ?? [];
    parts.push(child); batches.set(key, parts);
  }
  for (const meshes of batches.values()) {
    if (meshes.length < 2) continue;
    const geometries = meshes.map(mesh => { mesh.updateMatrix(); return mesh.geometry.clone().applyMatrix4(mesh.matrix); });
    const merged = new Mesh(mergeGeometries(geometries), meshes[0].material);
    merged.castShadow = meshes[0].castShadow; merged.receiveShadow = meshes[0].receiveShadow;
    for (const mesh of meshes) mesh.removeFromParent();
    for (const geometry of geometries) geometry.dispose();
    group.add(merged);
  }
}

/** Merge direct rigid meshes with the same shadow flags, keeping each part's diffuse color. */
export function batchOpaqueMeshes(group: Group, shadows?: { cast: boolean; receive: boolean }) {
  const batches = new Map<number, BufferGeometry[]>();
  for (const child of [...group.children]) {
    if (!(child instanceof Mesh) || !(child.material instanceof MeshLambertMaterial)
      || child.material.map || child.material.transparent || child.children.length) continue;
    const { geometry, material } = child;
    const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
    if (!positions || !normals) continue;
    child.updateMatrix();
    const part = new BufferGeometry();
    part.setAttribute('position', positions.clone());
    part.setAttribute('normal', normals.clone());
    if (geometry.index) part.setIndex(geometry.index.clone());
    else part.setIndex(Array.from({ length: positions.count }, (_, i) => i));
    const colors = new Float32Array(positions.count * 3);
    for (let i = 0; i < colors.length; i += 3) {
      colors[i] = material.color.r;
      colors[i + 1] = material.color.g;
      colors[i + 2] = material.color.b;
    }
    part.setAttribute('color', new Float32BufferAttribute(colors, 3));
    part.applyMatrix4(child.matrix);
    const flags = Number(shadows?.cast ?? child.castShadow) | (Number(shadows?.receive ?? child.receiveShadow) << 1);
    const parts = batches.get(flags);
    if (parts) parts.push(part);
    else batches.set(flags, [part]);
    child.removeFromParent();
  }
  for (const [flags, parts] of batches) {
    const mesh = new Mesh(mergeGeometries(parts), new MeshLambertMaterial({ vertexColors: true }));
    mesh.castShadow = Boolean(flags & 1);
    mesh.receiveShadow = Boolean(flags & 2);
    group.add(mesh);
    for (const part of parts) part.dispose();
  }
}
