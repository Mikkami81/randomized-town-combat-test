import { BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial } from 'three';
import type { StreetSegment } from './street-navigation';

export class StreetDebugOverlay {
  readonly root = new Group();
  private segments?: readonly StreetSegment[];
  private readonly material = new MeshBasicMaterial({
    name: 'street-debug', color: 0xffffff, side: DoubleSide, transparent: true,
    depthTest: true, depthWrite: false, fog: false, toneMapped: false,
  });

  constructor() { this.root.visible = false; }

  update(segments: readonly StreetSegment[] | undefined, ground: (x: number, z: number) => number) {
    if (segments === this.segments) return;
    this.segments = segments;
    for (const child of this.root.children as Mesh[]) child.geometry.dispose();
    this.root.clear();
    if (!segments) return;

    const tiles = new Map<string, number[]>();
    for (const { from, to, kind } of segments) {
      const length = Math.hypot(to.x - from.x, to.z - from.z);
      if (length < .02) continue;
      const halfWidth = kind === 'main' ? .21 : .075;
      const nx = (to.z - from.z) * halfWidth / length;
      const nz = (from.x - to.x) * halfWidth / length;
      const key = `${Math.floor((from.x + to.x) / 2 / 48)}:${Math.floor((from.z + to.z) / 2 / 48)}`;
      let vertices = tiles.get(key);
      if (!vertices) { vertices = []; tiles.set(key, vertices); }
      const groundRoute = Math.abs(from.y - ground(from.x, from.z)) < .2 && Math.abs(to.y - ground(to.x, to.z)) < .2;
      const steps = groundRoute ? Math.ceil(length / 1.5) : 1;
      const crossSection = (i: number) => {
        const t = i / steps;
        const x = from.x + (to.x - from.x) * t, z = from.z + (to.z - from.z) * t;
        const y = (groundRoute ? ground(x, z) : from.y + (to.y - from.y) * t) + .17;
        return [[x + nx, y, z + nz], [x - nx, y, z - nz]];
      };
      let [left, right] = crossSection(0);
      for (let i = 1; i <= steps; i++) {
        const [nextLeft, nextRight] = crossSection(i);
        vertices.push(...left, ...right, ...nextLeft, ...right, ...nextRight, ...nextLeft);
        left = nextLeft;
        right = nextRight;
      }
    }
    for (const vertices of tiles.values()) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
      geometry.computeBoundingSphere();
      const mesh = new Mesh(geometry, this.material);
      mesh.renderOrder = -10;
      this.root.add(mesh);
    }
  }

  dispose() {
    this.update(undefined, () => 0);
    this.material.dispose();
    this.root.removeFromParent();
  }
}
