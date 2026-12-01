import { Box3, BufferGeometry, Color, DataTexture, Float32BufferAttribute, Frustum, Group, LinearFilter,
  LinearMipmapLinearFilter, Mesh, MeshLambertMaterial, SRGBColorSpace, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clipPlannedRoad, createCityPlan, inWorldBounds, type PlannedRoad, type WorldBounds, type WorldPoint } from './city-plan';
import type { CityTerrain } from './city-terrain';
import type { FixedRegion } from './fixed-region';
import { RegionalSurface, sampleRegionalTile } from './regional-surface';
import { createLandcover, landcoverSize, landcoverUv, regionalBuildingUv } from './regional-landcover';
import { cqbColors } from './cqb';
import { createRegionalWorld, regionalBuildings, regionalChildren, regionalRiver, regionalTileKey, RegionalTileSelection, regionalWorldEdge,
  type RegionalBuilding, type RegionalObserver, type RegionalTile } from './regional-world';

type Patch = { mesh: Mesh; last: number };
type Height = (x: number, z: number) => number;
type ApronFacet = { bounds: WorldBounds; points: WorldPoint[] };
const asphalt = new Color('#655e54'), track = new Color('#988574'), water = new Color('#487e80'), roofs = new Color('#a49b89');
const windows = new Color('#4b4942');
const wallTints = Object.fromEntries(Object.entries(cqbColors).map(([name, color]) => [name, new Color(color)]));
const flatUv = [.5 / landcoverSize, .5 / landcoverSize] as const;
const buildingUv = [false, true].map(roof => [[0, 0], [1, 0], [0, 1], [1, 1]]
  .map(([u, v]) => regionalBuildingUv(roof, u, v)));
const apronWidth = 250;
const featureCell = 1000;

function* cells(bounds: WorldBounds) {
  for (let z = Math.floor(bounds.minZ / featureCell); z <= Math.floor(bounds.maxZ / featureCell); z++)
    for (let x = Math.floor(bounds.minX / featureCell); x <= Math.floor(bounds.maxX / featureCell); x++) yield x + ':' + z;
}

function addFeature<T>(index: Map<string, T[]>, feature: T, bounds: WorldBounds) {
  for (const cell of cells(bounds)) {
    const entries = index.get(cell);
    if (entries) entries.push(feature);
    else index.set(cell, [feature]);
  }
}

function nearbyFeatures<T>(index: Map<string, T[]>, bounds: WorldBounds) {
  const result = new Set<T>();
  for (const cell of cells(bounds)) for (const feature of index.get(cell) ?? []) result.add(feature);
  return result;
}

function crop(outline: WorldPoint[], bounds: WorldBounds) {
  for (const [axis, edge, sign] of [['x', bounds.minX, 1], ['x', bounds.maxX, -1],
    ['z', bounds.minZ, 1], ['z', bounds.maxZ, -1]] as const) {
    const clipped: WorldPoint[] = [];
    let from = outline.at(-1);
    for (const to of outline) {
      const a = (from![axis] - edge) * sign, b = (to[axis] - edge) * sign;
      if ((a >= 0) !== (b >= 0)) {
        const t = a / (a - b);
        clipped.push({ x: from!.x + t * (to.x - from!.x), z: from!.z + t * (to.z - from!.z), [axis]: edge });
      }
      if (b >= 0) clipped.push(to);
      from = to;
    }
    outline = clipped;
  }
  return outline;
}

function clipPlane(points: WorldPoint[], distance: (point: WorldPoint) => number) {
  const result: WorldPoint[] = [];
  let from = points[points.length - 1];
  for (const to of points) {
    const a = distance(from), b = distance(to);
    if ((a >= 0) !== (b >= 0)) {
      const t = a / (a - b);
      result.push({ x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t });
    }
    if (b >= 0) result.push(to);
    from = to;
  }
  return result;
}

const area = (a: WorldPoint, b: WorldPoint, c: WorldPoint) =>
  (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
const polygonBounds = (points: WorldPoint[]): WorldBounds => ({
  minX: Math.min(...points.map(v => v.x)), maxX: Math.max(...points.map(v => v.x)),
  minZ: Math.min(...points.map(v => v.z)), maxZ: Math.max(...points.map(v => v.z)),
});

export class RegionalScenery {
  readonly root = new Group();
  readonly surface: RegionalSurface;
  private readonly selection = new RegionalTileSelection();
  private readonly patches = new Map<string, Patch>();
  private readonly coarseBatches: { keys: string[]; mesh: Mesh; parts: Mesh[] }[] = [];
  private readonly material: MeshLambertMaterial;
  private readonly landcover: DataTexture;
  private readonly check = new Box3();
  private readonly buildings = new Map<string, (RegionalBuilding & { foundation: number })[]>();
  private readonly roads = new Map<string, PlannedRoad[]>();
  private serial = 0;
  private selectionAt = -Infinity;
  private buildAt = -Infinity;
  private point?: RegionalObserver;
  private visible: RegionalTile[] = [];
  private wanted: RegionalTile[] = [];
  private pinned = new Set<string>();
  private count = 0;
  private builds = 0;
  private evictions = 0;
  private readonly patchLimit = 640;

  constructor(seed: string, private readonly origin: WorldPoint, terrain: CityTerrain, fixed?: FixedRegion,
    applyNight = (material: MeshLambertMaterial) => material, private readonly detailBounds?: WorldBounds) {
    this.surface = new RegionalSurface(fixed?.world ?? createRegionalWorld(createCityPlan(seed)), origin, terrain);
    this.landcover = new DataTexture(fixed?.landcover ?? createLandcover(this.surface.world), landcoverSize, landcoverSize);
    this.landcover.colorSpace = SRGBColorSpace;
    this.landcover.generateMipmaps = true;
    this.landcover.minFilter = LinearMipmapLinearFilter;
    this.landcover.magFilter = LinearFilter;
    this.landcover.anisotropy = 4;
    this.landcover.needsUpdate = true;
    this.material = applyNight(new MeshLambertMaterial({ vertexColors: true, map: this.landcover }));
    for (const house of regionalBuildings(this.surface.world)) addFeature(this.buildings,
      { ...house, foundation: house.foundation ?? this.surface.flightHeight(house.x, house.z) },
      { minX: house.x, maxX: house.x, minZ: house.z, maxZ: house.z });
    for (const road of this.surface.world.roads) {
      const half = road.width / 2;
      addFeature(this.roads, road, { minX: Math.min(road.a.x, road.b.x) - half, maxX: Math.max(road.a.x, road.b.x) + half,
        minZ: Math.min(road.a.z, road.b.z) - half, maxZ: Math.max(road.a.z, road.b.z) + half });
    }
    const { outer, apron } = this.surface;
    const inside = { minX: outer.minX + apronWidth, maxX: outer.maxX - apronWidth,
      minZ: outer.minZ + apronWidth, maxZ: outer.maxZ - apronWidth };
    const sections = [
      { ...outer, maxX: inside.minX }, { ...outer, minX: inside.maxX },
      { ...inside, minZ: outer.minZ, maxZ: inside.minZ }, { ...inside, minZ: inside.maxZ, maxZ: outer.maxZ },
    ];
    const positions = [...apron], colors: number[] = [], indices = Array.from({ length: apron.length / 3 }, (_, i) => i);
    const overlays: number[] = [];
    this.addGroundColors(positions, colors);
    const facets: ApronFacet[] = [];
    for (let i = 0; i < apron.length; i += 9) {
      const points = [i, i + 3, i + 6].map(j => ({ x: apron[j] + origin.x, z: apron[j + 2] + origin.z }));
      facets.push({ bounds: polygonBounds(points), points });
    }
    for (const region of sections)
      this.layers(region, 25, (x, z) => this.surface.apronHeight(x, z), positions, colors, indices, overlays, facets);
    this.root.add(this.mesh(positions, colors, indices, apron.length / 3, overlays));
    if (detailBounds) {
      const shells: number[] = [], colors: number[] = [], faces: number[] = [], uv: number[] = [];
      this.layers(inside, 25, (x, z) => this.surface.apronHeight(x, z), shells, colors, faces, uv, undefined, true);
      this.root.add(this.mesh(shells, colors, faces, 0, uv));
    }
    // A coarse band of distant ridges meets the simulated edge at its exact elevation.
    const rim: number[] = [], faces: number[] = [], samples = 128;
    for (const [ring, extent] of [regionalWorldEdge, 38000, 49000, 67000, 96000].entries()) {
      for (let i = 0; i < samples; i++) {
        const side = Math.floor(i / 32), u = (i % 32) / 16 - 1;
        const x = [-1, u, 1, -u][side] * extent, z = [u, 1, -u, -1][side] * extent;
        const rise = fixed && ring > 0 && ring < 4
          ? Math.max(0, Math.sin(i * .31 + ring) * .55 + Math.cos(i * .16 - ring) * .45) * (ring === 1 ? 70 : 235)
          : 0;
        rim.push(x - origin.x, 11 + rise, z - origin.z);
        if (ring) {
          const before = (ring - 1) * samples, now = ring * samples, next = (i + 1) % samples;
          faces.push(now + i, now + next, before + next, now + i, before + next, before + i);
        }
      }
    }
    this.root.add(this.mesh(rim, this.addGroundColors(rim, []), faces, rim.length / 3));
    const coarse = new Map<string, RegionalTile[]>();
    for (const tile of this.selection.roots) {
      this.build(tile);
      const key = Math.floor(tile.x / 8000) + ':' + Math.floor(tile.z / 8000);
      const group = coarse.get(key);
      if (group) group.push(tile);
      else coarse.set(key, [tile]);
    }
    for (const tiles of coarse.values()) {
      if (tiles.length < 2) continue;
      const keys = tiles.map(regionalTileKey);
      const parts = keys.map(key => this.patches.get(key)!.mesh);
      const vertices = parts.reduce((sum, part) => sum + part.geometry.getAttribute('position').count, 0);
      if (vertices > 12_000) continue;
      const geometry = mergeGeometries(parts.map(part => part.geometry));
      if (!geometry) continue;
      geometry.computeBoundingSphere();
      const mesh = new Mesh(geometry, this.material);
      mesh.visible = false;
      this.root.add(mesh);
      this.coarseBatches.push({ keys, mesh, parts });
    }
    // The baked world starts with complete coarse coverage. Stream its finer tiles after entry.
    if (fixed) return;
    const distance = (tile: RegionalTile) => Math.hypot(tile.x + tile.size / 2 - origin.x, tile.z + tile.size / 2 - origin.z);
    const entryRoots = [...this.selection.roots].sort((a, b) => distance(a) - distance(b)).slice(0, 2);
    const entryTiles = entryRoots.flatMap(regionalChildren);
    for (const tile of entryTiles) this.build(tile);
    for (const tile of entryTiles.sort((a, b) => distance(a) - distance(b)).slice(0, 2))
      for (const child of regionalChildren(tile)) this.build(child);
  }

  private mesh(positions: number[] | Float32Array, colors: number[], indices: number[], groundCount: number, overlays: number[] = []) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    const uv = new Float32Array(positions.length / 3 * 2);
    for (let i = 0; i < groundCount; i++) {
      uv[i * 2] = landcoverUv(positions[i * 3] + this.origin.x);
      uv[i * 2 + 1] = landcoverUv(positions[i * 3 + 2] + this.origin.z, 'z');
    }
    uv.set(overlays, groundCount * 2);
    geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const mesh = new Mesh(geometry, this.material);
    return mesh;
  }

  private addGroundColors(positions: ArrayLike<number>, colors: number[]) {
    for (let i = 0; i < positions.length; i += 3) {
      const shade = 1 - Math.max(0, Math.min(.28, (positions[i + 1] - 45) / 800));
      colors.push(shade, shade, shade);
    }
    return colors;
  }

  private layers(bounds: WorldBounds, spacing: number, height: Height, position: number[], colors: number[], indices: number[], overlays: number[],
    apron?: ApronFacet[], buildingsOnly = false) {
    const { world } = this.surface;
    const outer = this.surface.outer;
    const center = { minX: Math.max(bounds.minX, outer.minX), maxX: Math.min(bounds.maxX, outer.maxX),
      minZ: bounds.minZ, maxZ: bounds.maxZ };
    const paintBounds = (apron || buildingsOnly ? [bounds] : [
      { ...bounds, maxX: Math.min(bounds.maxX, outer.minX) },
      { ...bounds, minX: Math.max(bounds.minX, outer.maxX) },
      { ...center, maxZ: Math.min(bounds.maxZ, outer.minZ) },
      { ...center, minZ: Math.max(bounds.minZ, outer.maxZ) },
    ]).filter(b => b.minX < b.maxX && b.minZ < b.maxZ);
    if (!paintBounds.length) return;
    const vertex = (x: number, y: number, z: number, color: Color, uv = flatUv) => {
      position.push(x - this.origin.x, y, z - this.origin.z);
      colors.push(color.r, color.g, color.b);
      overlays.push(uv[0], uv[1]);
    };
    const polygon = (outline: WorldPoint[], color: Color, lift: number, floor = -Infinity, followTerrain = false) => {
      const emit = (p: WorldPoint[]) => {
        if (p.length < 3) return;
        const index = position.length / 3;
        for (const v of p) {
          const edge = Math.min(v.x - outer.minX, outer.maxX - v.x, v.z - outer.minZ, outer.maxZ - v.z);
          // Blend up from the local pavement offset to the regional one.
          const offset = apron && followTerrain ? lift - .29 * Math.max(0, Math.min(1, edge / apronWidth)) : lift;
          vertex(v.x, Math.max(floor, height(v.x, v.z) + offset), v.z, color);
        }
        for (let i = 1; i < p.length - 1; i++) {
          const sign = area(p[0], p[i], p[i + 1]);
          if (Math.abs(sign) > 1e-7) indices.push(index, index + (sign > 0 ? i + 1 : i), index + (sign > 0 ? i : i + 1));
        }
      };
      for (const section of paintBounds) {
        const p = crop(outline, section);
        if (p.length < 3) continue;
        if (!followTerrain) { emit(p); continue; }
        const { minX, maxX, minZ, maxZ } = polygonBounds(p);
        if (apron) {
          for (const { bounds, points: [a, b, c] } of apron) {
            if (maxX < bounds.minX || minX > bounds.maxX || maxZ < bounds.minZ || minZ > bounds.maxZ) continue;
            const first = clipPlane(p, v => -area(a, b, v));
            const second = clipPlane(first, v => -area(b, c, v));
            emit(clipPlane(second, v => -area(c, a, v)));
          }
          continue;
        }
        for (let z = Math.floor(minZ / spacing) * spacing; z < maxZ; z += spacing) {
          for (let x = Math.floor(minX / spacing) * spacing; x < maxX; x += spacing) {
            const cell = crop(p, { minX: x, minZ: z, maxX: x + spacing, maxZ: z + spacing });
            if (cell.length < 3) continue;
            // The road uses the same two height planes as the terrain cell.
            const diagonal = x + z + spacing;
            emit(clipPlane(cell, v => diagonal - v.x - v.z));
            emit(clipPlane(cell, v => v.x + v.z - diagonal));
          }
        }
      }
    };
    if (!buildingsOnly) for (const road of nearbyFeatures(this.roads, bounds)) {
      if (spacing >= 200 && road.kind !== 'highway' && road.kind !== 'arterial' && road.kind !== 'rural') continue;
      const padding = road.width / 2;
      const segment = clipPlannedRoad(road, { minX: bounds.minX - padding, minZ: bounds.minZ - padding,
        maxX: bounds.maxX + padding, maxZ: bounds.maxZ + padding });
      if (!segment) continue;
      const { a, b } = segment, dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
      const wx = -dz * padding / length, wz = dx * padding / length;
      const offset = (p: WorldPoint, side: number) => ({ x: p.x + wx * side, z: p.z + wz * side });
      polygon([offset(a, -1), offset(a, 1), offset(b, 1), offset(b, -1)],
        road.kind === 'highway' || road.kind === 'arterial' ? asphalt : track, .45,
        road.bridgeId ? world.city.bridges.find(bridge => bridge.id === road.bridgeId)!.deckY : -Infinity, true);
    }
    const riverStep = 25;
    if (!buildingsOnly) for (let z = Math.floor(bounds.minZ / riverStep) * riverStep; z < bounds.maxZ; z += riverStep) {
      const end = Math.min(z + riverStep, bounds.maxZ);
      const a = regionalRiver(world, z), b = regionalRiver(world, end);
      const left = Math.min(a.x - a.width / 2, b.x - b.width / 2), right = Math.max(a.x + a.width / 2, b.x + b.width / 2);
      if (left > bounds.maxX || right < bounds.minX) continue;
      polygon([{ x: a.x - a.width / 2, z }, { x: a.x + a.width / 2, z },
        { x: b.x + b.width / 2, z: end }, { x: b.x - b.width / 2, z: end }], water, .17, world.city.river.waterY);
    }
    if (!buildingsOnly) for (const oasis of world.oases) {
      if (oasis.x + oasis.radius < bounds.minX || oasis.x - oasis.radius > bounds.maxX
        || oasis.z + oasis.radius < bounds.minZ || oasis.z - oasis.radius > bounds.maxZ) continue;
      const size = oasis.reservoir ? 64 : 20;
      polygon(Array.from({ length: size }, (_, i) => ({
        x: oasis.x + Math.cos(i * Math.PI * 2 / size) * oasis.radius * (oasis.reservoir ? .98 : .56),
        z: oasis.z + Math.sin(i * Math.PI * 2 / size) * oasis.radius * (oasis.reservoir ? .73 : .49),
      })), water, .25, oasis.reservoir ? 0 : 1.1);
    }

    const color = new Color();
    for (const house of nearbyFeatures(this.buildings, bounds)) {
      if (house.x < bounds.minX || house.x >= bounds.maxX || house.z < bounds.minZ || house.z >= bounds.maxZ
        || !apron && !buildingsOnly && this.surface.covers(house.x, house.z)) continue;
      if (buildingsOnly && this.detailBounds) {
        const site = house.site ?? house, x = site.x - this.origin.x, z = site.z - this.origin.z;
        if (inWorldBounds(this.detailBounds, { x, z })) continue;
      }
      const left = house.x - house.width / 2, right = house.x + house.width / 2;
      const front = house.z - house.depth / 2, back = house.z + house.depth / 2;
      const { foundation } = house;
      const bottom = Math.min(foundation, height(house.x, house.z)) - .4, top = foundation + house.height - .4;
      const shade = 1 + Math.sin(house.x * .19 + house.z * .11) * .08;
      const face = (a: [number, number, number], b: [number, number, number],
        c: [number, number, number], d: [number, number, number], roof = false) => {
        const offset = position.length / 3;
        const uv = buildingUv[Number(roof)];
        vertex(...a, color, uv[0]); vertex(...b, color, uv[1]); vertex(...c, color, uv[2]); vertex(...d, color, uv[3]);
        indices.push(offset, offset + 2, offset + 1, offset + 1, offset + 2, offset + 3);
      };
      color.copy(house.roofMaterial ? wallTints[house.roofMaterial] : roofs).multiplyScalar(shade);
      face([left, top, front], [right, top, front], [left, top, back], [right, top, back], true);
      color.copy(wallTints[house.exterior]).multiplyScalar(shade);
      face([left, bottom, front], [right, bottom, front], [left, top, front], [right, top, front]);
      face([right, bottom, back], [left, bottom, back], [right, top, back], [left, top, back]);
      face([left, bottom, back], [left, bottom, front], [left, top, back], [left, top, front]);
      face([right, bottom, front], [right, bottom, back], [right, top, front], [right, top, back]);
      if (spacing <= 16) {
        // Nearby air tiles retain the same roof and footprint while revealing facade openings.
        for (let y = foundation + 1.25; y + .9 < top; y += 3) for (const side of [-1, 1]) {
          const start = position.length / 3, z = side < 0 ? front - .035 : back + .035;
          const a = house.x - house.width * .31, b = house.x + house.width * .31;
          vertex(a, y, z, windows); vertex(b, y, z, windows);
          vertex(a, y + .85, z, windows); vertex(b, y + .85, z, windows);
          if (side < 0) indices.push(start, start + 2, start + 1, start + 1, start + 2, start + 3);
          else indices.push(start, start + 1, start + 2, start + 1, start + 3, start + 2);
        }
      }
    }
  }

  private build(tile: RegionalTile) {
    const { position, indices, heights } = this.surface.build(tile);
    const points = Array.from(position);
    const colors = this.addGroundColors(points, []);
    const overlays: number[] = [];
    this.layers({ minX: tile.x, maxX: tile.x + tile.size, minZ: tile.z, maxZ: tile.z + tile.size },
      tile.size / 16, (x, z) => sampleRegionalTile(tile, heights, x, z), points, colors, indices, overlays);
    const mesh = this.mesh(points, colors, indices, position.length / 3, overlays);
    mesh.visible = false;
    this.patches.set(regionalTileKey(tile), { mesh, last: this.serial });
    this.root.add(mesh);
    this.builds++;
  }

  resetObserver() {
    this.point = undefined;
    this.selectionAt = -Infinity;
    this.wanted = [];
  }

  get diagnostics() {
    return { cached: this.patches.size, pending: this.wanted.length, builds: this.builds, evictions: this.evictions,
      coarse: this.visible.filter(tile => tile.size === 4000).length,
      intermediate: this.visible.filter(tile => tile.size === 1000).length,
      fine: this.visible.filter(tile => tile.size === 250).length };
  }

  private reservePatch() {
    if (this.patches.size < this.patchLimit) return true;
    let victim: [string, Patch] | undefined;
    for (const entry of this.patches) {
      const [key, patch] = entry;
      if (key.startsWith('4000:') || this.pinned.has(key) || patch.mesh.visible) continue;
      if (!victim || patch.last < victim[1].last) victim = entry;
    }
    if (!victim) return false;
    const [key, patch] = victim;
    this.root.remove(patch.mesh);
    patch.mesh.geometry.dispose();
    this.patches.delete(key);
    this.evictions++;
    return true;
  }

  update(local: Vector3, frustum: Frustum, now: number, canBuild: boolean,
    velocity?: { speedX: number; speedZ: number; x?: number; y?: number; z?: number }) {
    const x = velocity?.x ?? local.x + this.origin.x, z = velocity?.z ?? local.z + this.origin.z;
    const height = velocity ? (velocity.y ?? local.y) - this.surface.flightHeight(x, z) : local.y;
    if (!this.point || now - this.selectionAt >= 140 || Math.hypot(x - this.point.x, z - this.point.z) > 140
      || Math.abs(height - this.point.y) > 100) {
      const seconds = Math.max(.016, (now - this.selectionAt) / 1000);
      const previous = this.point;
      const observer: RegionalObserver = { x, y: height, z };
      this.point = observer;
      this.selectionAt = now;
      if (velocity) { observer.speedX = velocity.speedX; observer.speedZ = velocity.speedZ; }
      else if (previous) {
        observer.speedX = Math.max(-420, Math.min(420, (x - previous.x) / seconds));
        observer.speedZ = Math.max(-420, Math.min(420, (z - previous.z) / seconds));
      }
      const selected = this.selection.select(observer, key => this.patches.has(key), tile => {
        this.check.min.set(tile.x - this.origin.x - 30, -12, tile.z - this.origin.z - 30);
        this.check.max.set(tile.x - this.origin.x + tile.size + 30, 340, tile.z - this.origin.z + tile.size + 30);
        return frustum.intersectsBox(this.check);
      });
      this.serial++;
      this.pinned = new Set(selected.wanted.map(regionalTileKey));
      this.wanted = selected.wanted.filter(tile => !this.patches.has(regionalTileKey(tile)));
      for (const tile of this.visible) this.patches.get(regionalTileKey(tile))!.mesh.visible = false;
      this.visible = selected.visible;
      this.count = this.visible.length;
      for (const tile of selected.wanted) {
        const patch = this.patches.get(regionalTileKey(tile));
        if (patch) patch.last = this.serial;
      }
      for (const tile of this.visible) {
        const patch = this.patches.get(regionalTileKey(tile))!;
        patch.mesh.visible = true;
        patch.last = this.serial;
      }
      const visibleKeys = new Set(this.visible.map(regionalTileKey));
      for (const { keys, mesh, parts } of this.coarseBatches) {
        mesh.visible = keys.every(key => visibleKeys.has(key));
        if (mesh.visible) for (const part of parts) part.visible = false;
      }
    }
    if ((canBuild || velocity?.x !== undefined && now - this.buildAt >= 120) && this.wanted.length && this.reservePatch()) {
      this.build(this.wanted.shift()!);
      this.buildAt = now;
    }
    return this.count;
  }

  dispose() {
    for (const child of this.root.children) if (child instanceof Mesh) child.geometry.dispose();
    this.landcover.dispose();
    this.material.dispose();
    this.patches.clear();
    this.root.clear();
  }
}
