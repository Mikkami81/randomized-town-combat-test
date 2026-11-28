import { Box3, Frustum, Matrix4, Ray, Vector3, type PerspectiveCamera } from 'three';
import type { Solid } from './cqb';

const columns = 96, rows = 64;
const faces = [
  [0, 2, 6, 4], [1, 5, 7, 3], [0, 4, 5, 1],
  [2, 3, 7, 6], [0, 1, 3, 2], [4, 6, 7, 5],
];
type Occluder = { wall: Solid; bounds: Box3; hx: number; hy: number; hz: number };
type Sector = { bounds: Box3; walls: Occluder[] };
type WallNode = { bounds: Box3 } & ({ walls: Occluder[] } | { left: WallNode; right: WallNode });
type WallIndex = { sectors: Sector[]; tree: WallNode };

function wallTree(walls: Occluder[]): WallNode {
  const bounds = new Box3();
  for (const wall of walls) bounds.union(wall.bounds);
  if (walls.length <= 8) return { bounds, walls };
  const axis = bounds.max.x - bounds.min.x >= bounds.max.z - bounds.min.z ? 'x' : 'z';
  walls.sort((a, b) => a.wall[axis] - b.wall[axis]);
  const mid = Math.floor(walls.length / 2);
  return { bounds, left: wallTree(walls.slice(0, mid)), right: wallTree(walls.slice(mid)) };
}

export class BotOcclusion {
  readonly metrics = { gridHidden: 0, exactTests: 0, exactHidden: 0, nearSkipped: 0, openOrPartial: 0 };
  resetMetrics() {
    for (const key of Object.keys(this.metrics) as (keyof typeof this.metrics)[]) this.metrics[key] = 0;
  }
  private readonly depth = new Float32Array(columns * rows);
  private readonly view = new Matrix4();
  private readonly projection = new Matrix4();
  private readonly frustum = new Frustum();
  private readonly clip = new Matrix4();
  private readonly points = Array.from({ length: 8 }, () => new Vector3());
  private walls?: readonly Solid[];
  private indexes: WallIndex[] = [];
  private readonly staged = new Map<number, WallIndex>();
  private preparedPush = false;
  private indexChanged = false;
  private readonly sight = new Ray();
  private readonly cornerRay = new Ray();
  private readonly hit = new Vector3();
  private readonly targetCorners = Array.from({ length: 8 }, () => new Vector3());

  update(camera: PerspectiveCamera, solids: readonly Solid[]) {
    const needIndex = !this.preparedPush && solids !== this.walls;
    if (!needIndex && !this.indexChanged && this.view.equals(camera.matrixWorldInverse)
      && this.projection.equals(camera.projectionMatrix)) return;
    if (needIndex) {
      this.indexes = [this.indexWalls(solids)];
      this.walls = solids;
    }
    this.indexChanged = false;
    this.view.copy(camera.matrixWorldInverse);
    this.projection.copy(camera.projectionMatrix);
    this.frustum.setFromProjectionMatrix(this.clip.multiplyMatrices(this.projection, this.view), camera.coordinateSystem, camera.reversedDepth);
    this.depth.fill(Infinity);
    this.sight.origin.copy(camera.position);
    this.cornerRay.origin.copy(camera.position);
    for (const { sectors } of this.indexes) for (const sector of sectors) {
      if (sector.bounds.distanceToPoint(camera.position) > 52 || !this.frustum.intersectsBox(sector.bounds)) continue;
      for (const { wall, bounds, hx, hy, hz } of sector.walls) {
        if (Math.abs(wall.x - camera.position.x) > 48 || Math.abs(wall.z - camera.position.z) > 48
          || !this.frustum.intersectsBox(bounds)) continue;
        const sideX = camera.position.x - wall.x, sideY = camera.position.y - wall.y, sideZ = camera.position.z - wall.z;
        if (Math.abs(sideX) <= hx && Math.abs(sideY) <= hy && Math.abs(sideZ) <= hz) continue;
        this.projectBox(wall.x, wall.y, wall.z, hx, hy, hz);
        if (sideX < -hx) this.addFace(faces[0]);
        if (sideX > hx) this.addFace(faces[1]);
        if (sideY < -hy) this.addFace(faces[2]);
        if (sideY > hy) this.addFace(faces[3]);
        if (sideZ < -hz) this.addFace(faces[4]);
        if (sideZ > hz) this.addFace(faces[5]);
      }
    }
  }

  preparePushIndex(district: number, solids: readonly Solid[]) {
    this.preparedPush = true;
    this.staged.set(district, this.indexWalls(solids));
  }

  activatePushIndex(district: number) {
    const index = this.staged.get(district);
    if (!index) return;
    this.staged.delete(district);
    this.indexes.push(index);
    this.indexChanged = true;
  }

  private indexWalls(solids: readonly Solid[]): WallIndex {
    const sectors = new Map<string, Sector>();
    for (const wall of solids) {
      const slab = wall.kind === 'structure' && wall.height <= .35 && wall.width > 1 && wall.depth > 1 && !wall.visualOnly;
      const upright = (wall.kind === 'house' || wall.kind === 'fence') && wall.height >= .8;
      if (wall.shape === 'tire-stack' || (!slab && !upright)) continue;
      // The opaque sandbag core is narrower than the collision box and the individual bags.
      const hx = wall.width * (wall.shape === 'sandbag-wall' ? .395 : .5) - .035;
      const hy = wall.height / 2 - .035, hz = wall.depth / 2 - .035;
      if (Math.min(hx, hy, hz) <= 0) continue;
      const key = `${Math.floor(wall.x / 32)}:${Math.floor(wall.z / 32)}`;
      const bounds = new Box3(new Vector3(wall.x - hx, wall.y - hy, wall.z - hz), new Vector3(wall.x + hx, wall.y + hy, wall.z + hz));
      let sector = sectors.get(key);
      if (!sector) sectors.set(key, sector = { bounds: new Box3(), walls: [] });
      sector.bounds.union(bounds);
      sector.walls.push({ wall, bounds, hx, hy, hz });
    }
    const entries = [...sectors.values()];
    return { sectors: entries, tree: wallTree(entries.flatMap(sector => sector.walls)) };
  }

  private projectBox(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    for (let i = 0; i < 8; i++) {
      const p = this.points[i].set(x + (i & 1 ? hx : -hx), y + (i & 2 ? hy : -hy), z + (i & 4 ? hz : -hz))
        .applyMatrix4(this.view);
      const depth = -p.z;
      if (depth > .12) {
        p.applyMatrix4(this.projection);
        p.x = (p.x + 1) * columns / 2;
        p.y = (p.y + 1) * rows / 2;
      }
      p.z = depth;
    }
  }

  private addFace(indices: readonly number[]) {
    const a = this.points[indices[0]], b = this.points[indices[1]], c = this.points[indices[2]], d = this.points[indices[3]];
    if (Math.min(a.z, b.z, c.z, d.z) <= .12) return;
    const left = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x, d.x)));
    const right = Math.min(columns, Math.ceil(Math.max(a.x, b.x, c.x, d.x)));
    const bottom = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y, d.y)));
    const top = Math.min(rows, Math.ceil(Math.max(a.y, b.y, c.y, d.y)));
    if (left >= right || bottom >= top) return;
    const far = Math.max(a.z, b.z, c.z, d.z);
    const near = Math.min(a.z, b.z, c.z, d.z);
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (Math.abs(cross) < 1e-8) return;
    const winding = Math.sign(cross);
    // Reciprocal view depth is affine over the projected plane.
    const db = 1 / b.z - 1 / a.z, dc = 1 / c.z - 1 / a.z;
    const inverseX = (db * (c.y - a.y) - dc * (b.y - a.y)) / cross;
    const inverseY = ((b.x - a.x) * dc - (c.x - a.x) * db) / cross;
    const inverseBase = 1 / a.z - inverseX * a.x - inverseY * a.y;
    const inverseCell = inverseBase + Math.min(inverseX, 0) + Math.min(inverseY, 0);
    // Test a cell's least interior corner against each edge of the projected face.
    const edge = (p: Vector3, q: Vector3) => {
      const x = (p.y - q.y) * winding, y = (q.x - p.x) * winding;
      const constant = -x * p.x - y * p.y;
      return { x, y, constant, cellOffset: constant + Math.min(0, x) + Math.min(0, y) };
    };
    const ab = edge(a, b), bc = edge(b, c), cd = edge(c, d), da = edge(d, a);
    for (let y = bottom; y < top; y++) {
      const e0 = ab.y * y + ab.cellOffset, e1 = bc.y * y + bc.cellOffset;
      const e2 = cd.y * y + cd.cellOffset, e3 = da.y * y + da.cellOffset;
      const inverseRow = inverseCell + inverseY * y;
      for (let x = left; x < right; x++) {
        const index = y * columns + x;
        if (this.depth[index] <= near) continue;
        if (ab.x * x + e0 > 0 && bc.x * x + e1 > 0 && cd.x * x + e2 > 0 && da.x * x + e3 > 0) {
          const depth = 1 / (inverseRow + inverseX * x);
          this.depth[index] = Math.min(this.depth[index], depth > 0 ? Math.min(far, depth) : far);
        }
      }
    }
  }

  hides(x: number, y: number, z: number) {
    this.projectBox(x, y + 1.02, z, 1.05, 1.18, 1.05);
    let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity, nearest = Infinity;
    for (const p of this.points) {
      left = Math.min(left, p.x); right = Math.max(right, p.x);
      bottom = Math.min(bottom, p.y); top = Math.max(top, p.y);
      nearest = Math.min(nearest, p.z);
    }
    if (nearest < 4) { this.metrics.nearSkipped++; return false; }
    left = Math.max(0, left); right = Math.min(columns, right);
    bottom = Math.max(0, bottom); top = Math.min(rows, top);
    if (left >= right || bottom >= top) return false;
    for (let row = Math.floor(bottom); row < top; row++) for (let col = Math.floor(left); col < right; col++) {
      const index = row * columns + col;
      if (this.depth[index] < nearest - .12) continue;
      this.metrics.exactTests++;
      const hidden = this.checkWalls(x, y + 1.02, z);
      if (hidden) this.metrics.exactHidden++;
      else this.metrics.openOrPartial++;
      return hidden;
    }
    this.metrics.gridHidden++;
    return true;
  }

  private checkWalls(x: number, y: number, z: number) {
    if (!this.indexes.length) return false;
    const origin = this.sight.origin;
    this.sight.direction.set(x - origin.x, y - origin.y, z - origin.z);
    const limit = this.sight.direction.lengthSq();
    for (let i = 0; i < 8; i++) {
      this.targetCorners[i].set(x + (i & 1 ? 1.05 : -1.05), y + (i & 2 ? 1.18 : -1.18), z + (i & 4 ? 1.05 : -1.05));
    }
    return this.indexes.some(index => index.sectors.length && this.coveredByWall(index.tree, limit));
  }

  private coveredByWall(node: WallNode, limit: number): boolean {
    const origin = this.sight.origin;
    if (!node.bounds.containsPoint(origin) && (!this.sight.intersectBox(node.bounds, this.hit) || this.hit.distanceToSquared(origin) >= limit)) return false;
    if ('left' in node) return this.coveredByWall(node.left, limit) || this.coveredByWall(node.right, limit);
    for (const { bounds } of node.walls) {
      if (bounds.containsPoint(origin) || !this.sight.intersectBox(bounds, this.hit) || this.hit.distanceToSquared(origin) >= limit) continue;
      // A convex solid must lie between the camera and every corner of the actor bounds.
      const covered = this.targetCorners.every(corner => {
        const direction = this.cornerRay.direction.subVectors(corner, origin);
        return this.cornerRay.intersectBox(bounds, this.hit) !== null
          && this.hit.distanceToSquared(origin) + .05 < direction.lengthSq();
      });
      if (covered) return true;
    }
    return false;
  }
}
