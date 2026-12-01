import {
  BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, Group, Mesh, MeshLambertMaterial, SphereGeometry, TorusGeometry,
} from 'three';
import { cqbColors, type UrbanLayout } from './cqb';
import { distantGeometry, texturedGeometry, type Surface } from './urban-materials';

const unitBox = new BoxGeometry(1, 1, 1);
const tire = new TorusGeometry(.395, .105, 8, 14).rotateX(-Math.PI / 2);
const tank = new CylinderGeometry(.5, .5, 1, 12);
const dome = new SphereGeometry(.5, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, -.25, 0);
const arch = new TorusGeometry(.5, .075, 6, 14, Math.PI).translate(0, -.25, 0);
const distantCurves = new Map<BufferGeometry, BufferGeometry>([
  [tire, new TorusGeometry(.395, .105, 4, 8).rotateX(-Math.PI / 2)],
  [tank, new CylinderGeometry(.5, .5, 1, 8)],
  [dome, new SphereGeometry(.5, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, -.25, 0)],
  [arch, new TorusGeometry(.5, .075, 4, 6, Math.PI).translate(0, -.25, 0)],
]);
export const streetCellSize = 36;
export const streetCell = (x: number, z: number) => `${Math.floor(x / streetCellSize)}:${Math.floor(z / streetCellSize)}`;

function box(x: number, y: number, z: number, w: number, h: number, d: number, material: MeshLambertMaterial) {
  const mesh = new Mesh(unitBox, material);
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  return mesh;
}

export function buildStreetGeometry(solids: UrbanLayout['solids'], origin: { x: number; z: number }, push: boolean) {
  const materials = new Map(Object.entries(cqbColors).map(([name, color]) =>
    [name, new MeshLambertMaterial({ color })]));
  const materialTags = new Map([...materials].map(([key, value]) => [value, key as Surface]));
  const chunks = new Map<string, UrbanLayout['solids'][number][]>();
  for (const solid of solids) {
    const key = streetCell(solid.x, solid.z);
    const chunk = chunks.get(key);
    if (chunk) chunk.push(solid);
    else chunks.set(key, [solid]);
  }
  return [...chunks].map(([key, entries]) => {
    const chunk = new Group();
    for (const { x, y, z, width, height, depth, material, shape, yaw = 0 } of entries) {
      if (shape === 'tire-stack') {
        const layers = Math.round(height / .25);
        for (let i = 0; i < layers; i++) {
          const mesh = new Mesh(tire, materials.get(material)!);
          mesh.position.set(x, y - height / 2 + height * (i + .5) / layers, z);
          mesh.scale.set(width, height / layers / .21, depth);
          chunk.add(mesh);
        }
      } else if (shape === 'sandbag-wall') {
        chunk.add(box(x, y, z, width * .79, height, depth, materials.get(material)!));
        for (let row = 0; row < 9; row++) {
          const rowHeight = height / 9;
          for (let bag = 0; bag < 8; bag++) {
            const offset = (bag + .5 + (row % 2 ? .23 : -.23)) * depth / 8 - depth / 2;
            const tone = (row + bag * 3) % 5 === 0 ? 'sandstone' : 'sandWall';
            const piece = box(x, y - height / 2 + (row + .5) * rowHeight, z + offset,
              width * (row > 6 ? .90 : 1), rowHeight * .87, depth / 8 * .95, materials.get(tone)!);
            piece.rotation.y = ((row + bag) % 3 - 1) * .045;
            chunk.add(piece);
          }
        }
      } else if (shape === 'cylinder' || shape === 'dome' || shape === 'arch') {
        const mesh = new Mesh(shape === 'cylinder' ? tank : shape === 'dome' ? dome : arch, materials.get(material)!);
        mesh.position.set(x, y, z); mesh.rotation.y = yaw;
        if (shape === 'arch') mesh.scale.set((yaw ? depth : width) / 1.15, height / .65, (yaw ? width : depth) / .15);
        else mesh.scale.set(width, shape === 'dome' ? height * 2 : height, depth);
        chunk.add(mesh);
      } else chunk.add(box(x, y, z, width, height, depth, materials.get(material)!));
    }
    const parts = new Map<Surface, Mesh[]>();
    for (const child of chunk.children as Mesh[]) {
      let surface = materialTags.get(child.material as MeshLambertMaterial)!;
      if (surface === 'mortar' && child.scale.y < .28 && child.scale.x > 1 && child.scale.z > 1) surface = 'floor';
      const batch = parts.get(surface);
      if (batch) batch.push(child);
      else parts.set(surface, [child]);
    }
    const detailed = [...parts].map(([surface, pieces]) => ({ surface, geometry: texturedGeometry(pieces, surface, origin) }));
    const distant = detailed.map(item => {
      const pieces = parts.get(item.surface)!;
      if (!push || !pieces.some(piece => distantCurves.has(piece.geometry))) return item;
      const reduced = pieces.map(piece => {
        const geometry = distantCurves.get(piece.geometry);
        if (!geometry) return piece;
        const mesh = piece.clone();
        mesh.geometry = geometry;
        return mesh;
      });
      return { surface: item.surface, geometry: texturedGeometry(reduced, item.surface, origin) };
    });
    return { key, detailed, low: distantGeometry(distant) };
  });
}

type PackedAttribute = { array: BufferAttribute['array']; itemSize: number };
type PackedGeometry = { index: PackedAttribute; attributes: Record<string, PackedAttribute> };

function packGeometry(geometry: BufferGeometry, transfer: ArrayBuffer[]) {
  const attribute = ({ array, itemSize }: PackedAttribute) => {
    transfer.push(array.buffer as ArrayBuffer);
    return { array, itemSize };
  };
  const attributes = Object.fromEntries(Object.entries(geometry.attributes)
    .map(([key, value]) => [key, attribute(value as BufferAttribute)]));
  return { index: attribute(geometry.index!), attributes };
}

export function packStreetGeometry(batches: ReturnType<typeof buildStreetGeometry>, transfer: ArrayBuffer[]) {
  return batches.map(({ key, detailed, low }) => ({ key,
    detailed: detailed.map(({ geometry, surface }) => ({ surface, geometry: packGeometry(geometry, transfer) })),
    low: packGeometry(low, transfer),
  }));
}

export type PackedStreet = ReturnType<typeof packStreetGeometry>;

export function unpackStreetGeometry(batches: PackedStreet) {
  const unpack = ({ index, attributes }: PackedGeometry) => {
    const geometry = new BufferGeometry();
    geometry.setIndex(new BufferAttribute(index.array, index.itemSize));
    for (const [key, value] of Object.entries(attributes))
      geometry.setAttribute(key, new BufferAttribute(value.array, value.itemSize));
    return geometry;
  };
  return batches.map(({ key, detailed, low }) => ({ key,
    detailed: detailed.map(({ surface, geometry }) => ({ surface, geometry: unpack(geometry) })),
    low: unpack(low),
  }));
}

export function pushTileKey({ x, z }: { x: number; z: number }) {
  return Math.floor(x / 36) + ':' + Math.floor(z / 72);
}
