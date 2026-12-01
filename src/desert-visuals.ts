import {
  Box3, BoxGeometry, BufferAttribute, BufferGeometry, Float32BufferAttribute, Frustum, Group, Matrix4, Mesh,
  MeshLambertMaterial, PlaneGeometry, PointLight, ShapeUtils, Vector2, type CanvasTexture, type Material, type OrthographicCamera, type PerspectiveCamera,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { batchOpaqueMeshes } from './opaque-batch';
import { room } from './config';
import { cqbColors, type UrbanLayout } from './cqb';
import { cityGround, cityPavement, cityTerrainMesh, cityTerrainRegions } from './city-terrain';
import type { CheckpointRound } from './checkpoint';
import { surfaceUV, texturedBatch, type Surface, type UrbanMaterials } from './urban-materials';
import { StreetPlants } from './urban-nature';
import { StreetVisuals } from './street-visuals';
import { InteriorVisuals } from './interior-visuals';
import { roadPoint } from './roads';
import { pushMapWindow, pushRules } from './push';
import { pushRoadTriangles } from './push-road-surface';
import { alleyPaving } from './alley-paving';
import type { FrameBudget } from './frame-budget';
import { StaticGeometryGroup } from './static-geometry-group';
import { buildStreetGeometry, streetCell, streetCellSize, unpackStreetGeometry, type PackedStreet } from './street-geometry';
import { bridgeMesh } from './city-bridge';
import { RegionalScenery } from './regional-scenery';
import { regionalRiver, regionalWorldEdge, regionalWorldSize } from './regional-world';

const cell = 500;
const blue = 0x88c5ef;
export const skyColor = blue;
const unitBox = new BoxGeometry(1, 1, 1);
const bounds = new Box3();
const distantStreetCellSize = streetCellSize * 4;
type StreetChunk = { x: number; z: number; detailed: Group; shadowBounds: Box3; low: Group;
  proxy?: Mesh; proxyBounds?: Box3; released: boolean; lastNear: number };

function streetProxies(buildings: NonNullable<UrbanLayout['architecture']>) {
  const cells = new Map<string, Map<Surface, number[]>>();
  for (const building of buildings) {
    const footprint = new Set(building.cells.map(({ x, z }) => `${x}:${z}`));
    const bottom = building.y, top = bottom + building.levels * 3 + .18;
    for (const { x, z, w, d } of building.cells) {
      const key = streetCell(x, z);
      let surfaces = cells.get(key);
      if (!surfaces) { surfaces = new Map(); cells.set(key, surfaces); }
      const face = (surface: Surface, a: number[], b: number[], c: number[], d: number[]) => {
        let vertices = surfaces.get(surface);
        if (!vertices) { vertices = []; surfaces.set(surface, vertices); }
        vertices.push(...a, ...b, ...c, ...a, ...c, ...d);
      };
      const l = x - w / 2, r = x + w / 2, n = z - d / 2, s = z + d / 2;
      const wall = building.materialSlots.exterior;
      face(building.materialSlots.roof, [l, top, n], [l, top, s], [r, top, s], [r, top, n]);
      if (!footprint.has(`${x - w}:${z}`)) face(wall, [l, bottom, n], [l, bottom, s], [l, top, s], [l, top, n]);
      if (!footprint.has(`${x + w}:${z}`)) face(wall, [r, bottom, s], [r, bottom, n], [r, top, n], [r, top, s]);
      if (!footprint.has(`${x}:${z - d}`)) face(wall, [r, bottom, n], [l, bottom, n], [l, top, n], [r, top, n]);
      if (!footprint.has(`${x}:${z + d}`)) face(wall, [l, bottom, s], [r, bottom, s], [r, top, s], [l, top, s]);
    }
  }
  return cells;
}

function pushRoadMeshes(layout: UrbanLayout, surfaces: UrbanMaterials, origin: { x: number; z: number }) {
  const group = new Group();
  const streets = alleyPaving(layout.push!.previews.flatMap(district => district.cells));
  const triangles = pushRoadTriangles(layout, streets);
  for (const [part, surface] of [['asphalt', 'streetAsphalt'], ['dust', 'dust'], ['alley', 'alleyPaving'], ['line', undefined]] as const) {
    if (!triangles[part].length) continue;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(triangles[part], 3));
    geometry.computeVertexNormals();
    if (surface) surfaceUV(geometry, surface, origin);
    const base = surface && surfaces.get(surface);
    const paint = base ? base.clone() : new MeshLambertMaterial({ color: 0xd4c4a2 });
    if (base) {
      paint.onBeforeCompile = base.onBeforeCompile;
      paint.customProgramCacheKey = base.customProgramCacheKey;
    }
    paint.polygonOffset = true;
    paint.polygonOffsetFactor = -1;
    paint.polygonOffsetUnits = -2;
    const mesh = new Mesh(geometry, paint);
    mesh.position.y = .075;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

function plannedGroundMeshes(layout: UrbanLayout, surfaces: UrbanMaterials, origin: { x: number; z: number },
  ground: (x: number, z: number) => number) {
  const plan = layout.plannedGround!;
  const group = new Group();
  const add = (vertices: number[] | Float32Array, material: Material,
    surface?: Surface, indices?: Uint32Array) => {
    if (!vertices.length) return;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    if (indices) geometry.setIndex(Array.from(indices));
    geometry.computeVertexNormals();
    if (surface) surfaceUV(geometry, surface, origin);
    const mesh = new Mesh(geometry, material);
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  const alleys = [...plan.roadSurface.filter(road => !road.main && road.d <= 3), ...alleyPaving(layout.buildings)];
  const roads = plan.roadSurface.filter(road => road.main || road.d > 3);
  const paint = pushRoadTriangles({ roads, plazas: layout.plazas }, alleys);
  const line = new MeshLambertMaterial({ color: 0xd4c4a2 });
  for (const [part, surface] of [['asphalt', 'streetAsphalt'], ['dust', 'dust'], ['alley', 'alleyPaving'], ['line', undefined]] as const) {
    const source = paint[part], triangles: number[] = [];
    type Point = [number, number];
    const split = (a: Point, b: Point, c: Point) => {
      const ab = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
      const bc = (b[0] - c[0]) ** 2 + (b[1] - c[1]) ** 2;
      const ca = (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2;
      if (Math.max(ab, bc, ca) <= 9) {
        for (const [x, z] of [a, b, c]) triangles.push(x, ground(x, z) + .16, z);
        return;
      }
      if (bc > ab && bc >= ca) [a, b, c] = [b, c, a];
      else if (ca > ab && ca > bc) [a, b, c] = [c, a, b];
      const mid: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      split(a, mid, c);
      split(mid, b, c);
    };
    for (let i = 0; i < source.length; i += 9)
      split([source[i], source[i + 2]], [source[i + 3], source[i + 5]], [source[i + 6], source[i + 8]]);
    add(triangles, surface ? surfaces.get(surface) : line, surface);
  }
  const water: number[] = [];
  for (const outline of plan.water) {
    const points = outline.map(({ x, z }) => new Vector2(x, z));
    for (const triangle of ShapeUtils.triangulateShape(points, [])) {
      for (const i of [...triangle].reverse()) water.push(points[i].x, plan.waterY, points[i].y);
    }
  }
  add(water, new MeshLambertMaterial({ color: 0x438183 }));
  for (const span of plan.bridges) {
    const { vertices, indices } = bridgeMesh(span);
    add(vertices, surfaces.get('streetAsphalt'), 'streetAsphalt', indices);
    const side: number[] = [];
    for (const [a, b] of [[0, 2], [3, 1]]) {
      const top = (i: number) => [vertices[i * 3], vertices[i * 3 + 1], vertices[i * 3 + 2]];
      const bottom = (i: number) => [vertices[i * 3], vertices[i * 3 + 1] - .65, vertices[i * 3 + 2]];
      side.push(...top(a), ...bottom(a), ...top(b), ...top(b), ...bottom(a), ...bottom(b));
    }
    add(side, surfaces.get('concrete'), 'concrete');
    if (span.bankRamp) continue;
    for (let distance = -span.road.w / 2 + 20; distance < span.road.w / 2 - 15; distance += 35) {
      const p = roadPoint(span.road, distance);
      const y = ground(p.x, p.z), top = span.heights[0] - .62;
      if (top > y) group.add(box(p.x, (top + y) / 2, p.z, 3, top - y, 3, surfaces.get('concrete')));
    }
  }
  return group;
}

function box(x: number, y: number, z: number, w: number, h: number, d: number, material: Material) {
  const mesh = new Mesh(unitBox, material);
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  return mesh;
}

function terrainPatch(x: number, z: number, size: number, segments: number, material: MeshLambertMaterial,
  height: (x: number, z: number) => number) {
  const geometry = new PlaneGeometry(size, size, segments, segments);
  geometry.rotateX(-Math.PI / 2);
  const position = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  for (let i = 0; i < position.count; i += 1) {
    const wx = x + position.getX(i), wz = z + position.getZ(i);
    position.setY(i, height(wx, wz));
    uv.setXY(i, wx / room.length, wz / room.width);
  }
  const row = segments + 1;
  const edges = [
    Array.from({ length: row }, (_, i) => i),
    Array.from({ length: row }, (_, i) => i * row + segments),
    Array.from({ length: row }, (_, i) => segments * row + segments - i),
    Array.from({ length: row }, (_, i) => (segments - i) * row),
  ];
  const vertices = Array.from(position.array), texcoords = Array.from(uv.array);
  const indices = Array.from(geometry.index!.array);
  for (const edge of edges) {
    const start = vertices.length / 3;
    edge.forEach((index, offset) => {
      const x = position.getX(index), y = position.getY(index), z = position.getZ(index);
      vertices.push(x, y, z, x, y - 100, z);
      texcoords.push(uv.getX(index), uv.getY(index), uv.getX(index), uv.getY(index));
      if (offset) {
        const top = start + offset * 2;
        indices.push(top - 2, top, top - 1, top, top + 1, top - 1);
      }
    });
  }
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(texcoords, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  const mesh = new Mesh(geometry, material);
  mesh.position.set(x, 0, z);
  mesh.receiveShadow = true;
  return mesh;
}

export class DesertVisuals {
  readonly root = new StaticGeometryGroup();
  readonly regional?: RegionalScenery;
  private readonly outskirts: Mesh[] = [];
  private readonly frustum = new Frustum();
  private readonly projection = new Matrix4();
  readonly counts = { coarse: 0, detail: 0, proxy: 0, released: 0, pinned: 0 };
  private readonly surfaceChunks: StreetChunk[] = [];
  private readonly distantStreets: { mesh: Mesh; near: Group; bounds: Box3; chunks: StreetChunk[]; batched: boolean }[] = [];
  private readonly coveredStreetChunks = new Set<StreetChunk>();
  private readonly sectionBounds = new Box3();
  private sceneryOnly = false;
  private readonly plants: StreetPlants;
  private readonly furniture: StreetVisuals;
  private readonly interiors: InteriorVisuals;
  private readonly pushPavement?: Group;
  readonly origin: { x: number; z: number };

  constructor(texture: CanvasTexture, layout: UrbanLayout, surfaces: UrbanMaterials, sceneryOnly = false,
    proxyBuildings = layout.architecture ?? [], prepared?: PackedStreet) {
    this.sceneryOnly = sceneryOnly;
    this.origin = layout.worldOrigin ?? { x: 0, z: 0 };
    const fixed = layout.plannedGround?.fixedRegion;
    if (fixed) surfaces.configureFixedNight(fixed, this.origin);
    const { size } = layout;
    const terrain = layout.terrain;
    const groundY = terrain ? (x: number, z: number) => cityGround(terrain, x, z) : () => 0;
    if (!sceneryOnly) {
      const sand = new MeshLambertMaterial({ color: 0xffdfad, map: texture });
      const horizon = new MeshLambertMaterial({ color: layout.push ? 0xb4a18a : 0xcda779, flatShading: true });
      if ((layout.plannedGround || layout.townBattle) && terrain) {
        const surface = fixed ? 'cleanSand' : 'streetDust';
        const material = surfaces.get(surface);
        for (const region of cityTerrainRegions(terrain, layout.townBattle ? 500 : 250)) {
          const { vertices, indices } = cityTerrainMesh(terrain, region);
          const geometry = new BufferGeometry();
          geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
          geometry.setIndex(new BufferAttribute(new Uint16Array(indices), 1));
          geometry.computeVertexNormals();
          geometry.computeBoundingSphere();
          surfaceUV(geometry, surface, this.origin);
          const ground = new Mesh(geometry, material);
          ground.name = 'terrain:ground';
          ground.receiveShadow = true;
          this.root.add(ground);
        }
      } else {
        let geometry: BufferGeometry;
        if (terrain) {
          const { vertices, indices } = cityTerrainMesh(terrain);
          const uv = new Float32Array(vertices.length / 3 * 2);
          for (let i = 0; i < vertices.length / 3; i += 1) {
            uv[i * 2] = vertices[i * 3] / room.length;
            uv[i * 2 + 1] = vertices[i * 3 + 2] / room.width;
          }
          geometry = new BufferGeometry();
          geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
          geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
          geometry.setIndex(Array.from(indices));
          geometry.computeVertexNormals();
        } else {
          geometry = new PlaneGeometry(size.length + (layout.push ? 1000 : 0), size.width + (layout.push ? 1000 : 0));
          geometry.rotateX(-Math.PI / 2);
        }
        if (terrain || layout.push) surfaceUV(geometry, layout.push ? 'streetDust' : 'sand', this.origin);
        const groundMaterial = layout.push || layout.plannedGround ? surfaces.get('streetDust') : terrain ? surfaces.get('sand') : sand;
        const ground = new Mesh(geometry, groundMaterial);
        ground.receiveShadow = true;
        this.root.add(ground);
      }
      const height = (x: number, z: number) => {
        const halfX = layout.plannedGround || layout.townBattle ? size.length / 2 : 250;
        const halfZ = layout.plannedGround || layout.townBattle ? size.width / 2 : 250;
        const blend = Math.min(1, Math.max(0, Math.max(Math.abs(x) - halfX, Math.abs(z) - halfZ) / 500));
        return (groundY(x, z) - .08) * (1 - blend) + blend * (14 + 24 * Math.sin(x * .004 + z * .002) ** 2
          + 21 * Math.sin(z * .005 - x * .002) ** 2);
      };
      const sceneryX = layout.townBattle ? (size.length - cell) / 2 + 3 * cell : 4000;
      const sceneryZ = layout.townBattle ? (size.width - cell) / 2 + 3 * cell : 4000;
      if (layout.plannedGround && terrain) {
        this.regional = new RegionalScenery(layout.plannedGround.worldSeed, this.origin, terrain, fixed,
          material => surfaces.applyNight(material), layout.plannedGround.detailBounds);
        this.root.add(this.regional.root);
      } else for (let x = -sceneryX; x <= sceneryX; x += cell) for (let z = -sceneryZ; z <= sceneryZ; z += cell) {
        if ((layout.push || layout.townBattle) && Math.abs(x) < size.length / 2 + cell / 2
          && Math.abs(z) < size.width / 2 + cell / 2) continue;
        // A low-resolution tile here interpolates over the playable hills and buildings.
        if (terrain && x === 0 && z === 0) continue;
        const tile = terrainPatch(x, z, cell, 8, horizon, height);
        this.outskirts.push(tile);
        this.root.add(tile);
      }
    }
    if (layout.plannedGround && !sceneryOnly) {
      const pavement = plannedGroundMeshes(layout, surfaces, this.origin, groundY);
      pavement.name = 'terrain:roads';
      this.root.add(pavement);
    } else if (layout.push) {
      if (!sceneryOnly) {
        this.pushPavement = pushRoadMeshes(layout, surfaces, this.origin);
        this.root.add(this.pushPavement);
      }
    } else {
      const asphalt = new MeshLambertMaterial({ color: 0x655c55 });
      const shoulder = new MeshLambertMaterial({ color: 0xab977f });
      const alley = new MeshLambertMaterial({ color: 0x938678 });
      const line = new MeshLambertMaterial({ color: 0xd4c4a2 });
      const street = new Group();
      function pavement(x: number, z: number, w: number, d: number, lift: number, material: MeshLambertMaterial) {
        if (!terrain) return box(x, lift, z, w, .034, d, material);
        const surface = new BufferGeometry();
        surface.setAttribute('position', new Float32BufferAttribute(cityPavement(terrain, x, z, w, d, lift), 3));
        surface.computeVertexNormals();
        return new Mesh(surface, material);
      }
      for (const road of layout.roads) {
        const vertical = terrain && layout.townBattle && Math.abs(road.angle ?? 0) > 1;
        const pave = (x: number, z: number, w: number, d: number, lift: number, material: MeshLambertMaterial) =>
          pavement(x, z, vertical ? d : w, vertical ? w : d, lift, material);
        const orient = (mesh: Mesh) => { if (!terrain) mesh.rotation.y = road.angle ?? 0; return mesh; };
        const material = road.main ? asphalt : terrain && Math.min(road.w, road.d) <= 3 ? alley : shoulder;
        street.add(orient(pave(road.x, road.z, road.w, road.d, terrain ? road.main ? .12 : .08 : .015, material)));
        if (!road.main) continue;
        for (const side of [-1, 1]) {
          const p = roadPoint(road, 0, side * (road.d / 2 + .4));
          street.add(orient(pave(p.x, p.z, road.w, .8, terrain ? .10 : -.005, shoulder)));
        }
        for (let offset = -road.w / 2 + 6; offset < road.w / 2 - 4; offset += 12) {
          const p = roadPoint(road, offset);
          street.add(orient(pavement(p.x, p.z, 4, .13, terrain ? .15 : .045, line)));
        }
      }
      if (terrain) for (const path of alleyPaving(layout.buildings))
        street.add(pavement(path.x, path.z, path.w, path.d, .053, alley));
      for (const plaza of layout.plazas) street.add(pavement(plaza.x, plaza.z, plaza.w, plaza.d, terrain ? .09 : -.004, shoulder));
      for (const [paint, surface] of [[asphalt, 'asphalt'], [shoulder, 'dust'], [alley, 'alleyPaving']] as const) {
        const pieces = (street.children as Mesh[]).filter(mesh => mesh.material === paint);
        if (!pieces.length) continue;
        street.remove(...pieces);
        this.root.add(texturedBatch(pieces, surface, surfaces, this.origin, false));
      }
      batchOpaqueMeshes(street, { cast: false, receive: true });
      this.root.add(street);
    }
    const proxies = streetProxies(proxyBuildings);
    for (const { x, y, z, width, height, depth } of layout.solids) {
      bounds.min.set(x - width / 2, y - height / 2, z - depth / 2);
      bounds.max.set(x + width / 2, y + height / 2, z + depth / 2);
      this.sectionBounds.union(bounds);
    }
    const batches = prepared ? unpackStreetGeometry(prepared) : buildStreetGeometry(layout.solids, this.origin, Boolean(layout.push));
    for (const { key, detailed: parts, low: lowGeometry } of batches) {
      const [cx, cz] = key.split(':').map(Number);
      const detailed = new Group();
      const low = new Group();
      detailed.name = 'terrain:buildings-detailed';
      low.name = 'terrain:buildings-low';
      for (const { surface, geometry } of parts) {
        const mesh = new Mesh(geometry, surfaces.get(surface));
        mesh.castShadow = mesh.receiveShadow = true;
        detailed.add(mesh);
      }
      low.add(surfaces.distantMesh(lowGeometry));
      detailed.visible = false;
      let proxy: Mesh | undefined;
      const facade = proxies.get(key);
      if (facade) {
        const parts = [...facade].map(([surface, vertices]) => {
          const geometry = new BufferGeometry();
          geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
          geometry.computeVertexNormals();
          geometry.setIndex(Array.from({ length: vertices.length / 3 }, (_, i) => i));
          surfaceUV(geometry, surface, this.origin);
          return { mesh: new Mesh(geometry, surfaces.get(surface)), surface };
        });
        proxy = surfaces.distantBatch(parts);
        proxy.geometry.computeBoundingBox();
        for (const { mesh } of parts) mesh.geometry.dispose();
        proxy.visible = false;
        proxy.name = 'terrain:buildings-proxy';
        this.root.add(proxy);
      }
      this.surfaceChunks.push({ x: (cx + .5) * streetCellSize, z: (cz + .5) * streetCellSize,
        detailed, shadowBounds: new Box3().setFromObject(detailed), low, proxy, proxyBounds: proxy?.geometry.boundingBox ?? undefined,
        released: Boolean(sceneryOnly && proxy), lastNear: performance.now() });
      this.root.add(low, detailed);
    }
    // Merge distant proxies by sector while retaining individual chunks for nearby detail.
    if ((layout.plannedGround || layout.townBattle) && !sceneryOnly) {
      const sectors = new Map<string, StreetChunk[]>();
      for (const chunk of this.surfaceChunks) {
        const key = `${Math.floor(chunk.x / distantStreetCellSize)}:${Math.floor(chunk.z / distantStreetCellSize)}`;
        const sector = sectors.get(key);
        if (sector) sector.push(chunk);
        else sectors.set(key, [chunk]);
      }
      for (const chunks of sectors.values()) {
        const parts = chunks.flatMap(chunk => chunk.proxy ? [chunk.proxy.geometry] : []);
        if (!parts.length) continue;
        const geometry = mergeGeometries(parts)!;
        geometry.computeBoundingBox();
        const mesh = surfaces.distantMesh(geometry);
        mesh.name = 'terrain:buildings-sector';
        mesh.castShadow = false;
        mesh.visible = false;
        const sectorBounds = geometry.boundingBox!.clone();
        const near = new Group();
        for (const chunk of chunks) {
          sectorBounds.union(chunk.shadowBounds);
          near.add(chunk.detailed, chunk.low);
          if (chunk.proxy) near.add(chunk.proxy);
        }
        this.distantStreets.push({ mesh, near, bounds: sectorBounds, chunks, batched: false });
        this.root.add(near, mesh);
      }
    }
    this.plants = new StreetPlants(layout, groundY);
    this.furniture = new StreetVisuals(layout.streetProps ?? [], surfaces, this.origin, Boolean(layout.plannedGround || layout.townBattle),
      !sceneryOnly, Boolean(fixed?.night));
    this.interiors = new InteriorVisuals(layout.interiors ?? [], surfaces, this.origin, layout.architecture, !sceneryOnly);
    this.furniture.root.name = 'terrain:street-props';
    this.interiors.root.name = 'terrain:interiors';
    this.root.addDynamic(this.plants.root, this.furniture.root, this.furniture.lightRoot, this.interiors.root, this.interiors.lightRoot);
    if (sceneryOnly) {
      const lights: PointLight[] = []; this.root.traverse(o => { if (o instanceof PointLight) lights.push(o); });
      for (const light of lights) light.removeFromParent();
    }
  }
  appendLights(layout: UrbanLayout) {
    this.furniture.addLightSources(layout.streetProps ?? []); this.interiors.addLightSources(layout.interiors ?? []);
  }

  lampGlowSample() { return this.furniture.lampGlowSample(); }

  cullSunCasters(camera: OrthographicCamera, hidden: Group[], box: Box3, transform: Matrix4) {
    for (const { detailed, shadowBounds } of this.surfaceChunks) {
      if (!detailed.visible || shadowBounds.isEmpty()) continue;
      transform.multiplyMatrices(camera.matrixWorldInverse, detailed.matrixWorld);
      box.copy(shadowBounds).applyMatrix4(transform);
      // Cull against the light's footprint, including off-screen shadow casters.
      // Leave a small guard band and let Three.js perform the final per-mesh tests.
      if (box.max.x < camera.left - 1 || box.min.x > camera.right + 1
        || box.max.y < camera.bottom - 1 || box.min.y > camera.top + 1) {
        detailed.visible = false;
        hidden.push(detailed);
      }
    }
  }

  update(camera: PerspectiveCamera, daylight = 1, lightingDistance = 100, dt = 1 / 60,
    frameBudget?: FrameBudget, occupiedTiles?: ReadonlySet<string>,
    flightVelocity?: { speedX: number; speedZ: number; x?: number; y?: number; z?: number }) {
    this.counts.coarse = this.counts.detail = this.counts.proxy = this.counts.released = this.counts.pinned = 0;
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    for (const tile of this.outskirts) {
      const { x, z } = tile.position;
      tile.visible = Math.hypot(camera.position.x - x, camera.position.z - z) < 4450
        && this.inView(x, 15, z, 250, 60);
      this.counts.coarse += Number(tile.visible);
    }
    if (this.regional) this.counts.coarse += this.regional.update(camera.position, this.frustum,
      frameBudget?.startedAt ?? performance.now(), frameBudget?.hasTime(2) ?? true, flightVelocity);
    const cameraZoom = Math.max(1, Math.tan(Math.PI * 64 / 360) / Math.tan(camera.fov * Math.PI / 360) * camera.zoom);
    // Keep most of the city on its textured proxy when the aircraft enters the 3.5× sight.
    const zoom = flightVelocity ? Math.min(cameraZoom, 1.35) : cameraZoom;
    this.coveredStreetChunks.clear();
    for (const sector of this.distantStreets) {
      sector.batched = sector.bounds.distanceToPoint(camera.position) / zoom > (sector.batched ? 170 : 195);
      sector.mesh.visible = sector.batched && this.frustum.intersectsBox(sector.bounds);
      sector.near.visible = !sector.batched;
      if (sector.mesh.visible) this.counts.proxy++;
      if (sector.batched) for (const chunk of sector.chunks) this.coveredStreetChunks.add(chunk);
    }
    for (const chunk of this.surfaceChunks) {
      const covered = this.coveredStreetChunks.has(chunk);
      const distance = this.distantStreets.length
        ? chunk.shadowBounds.distanceToPoint(camera.position)
        : Math.hypot(camera.position.x - chunk.x, camera.position.z - chunk.z);
      const projectedDistance = distance / zoom;
      const now = frameBudget?.startedAt ?? 0;
      const occupied = occupiedTiles?.has(streetCell(chunk.x, chunk.z));
      const pinned = Boolean(this.regional && occupied);
      if (pinned) this.counts.pinned++;
      if (projectedDistance < 330 || occupied) chunk.lastNear = now;
      const far = Boolean(chunk.proxy && (chunk.released || projectedDistance > (chunk.proxy.visible ? 205 : 233)));
      const detail = !covered && !far && distance < (chunk.detailed.visible ? 108 : 100);
      chunk.detailed.visible = detail;
      const onScreen = !this.distantStreets.length || this.frustum.intersectsBox(chunk.shadowBounds);
      chunk.low.visible = !covered && !detail && !far && onScreen;
      if (chunk.proxy) chunk.proxy.visible = !covered && far && onScreen;
      const close = distance <= streetCellSize;
      if (chunk.released && (pinned && projectedDistance <= 360
        || projectedDistance <= 205 && (close || chunk.proxyBounds && this.frustum.intersectsBox(chunk.proxyBounds)))) {
        if (frameBudget) frameBudget.restoreStreet(distance, () => { chunk.released = false; }, distance <= 100);
        else chunk.released = false;
      } else if (!pinned && far && !chunk.released && projectedDistance > 330 && now - chunk.lastNear > 5000) {
        frameBudget?.reclaimStreet(distance, () => {
          for (const group of [chunk.detailed, chunk.low]) {
            for (const object of group.children) (object as Mesh).geometry.dispose();
          }
          chunk.released = true;
        });
      }
      this.counts.detail += Number(detail);
      this.counts.proxy += Number(chunk.proxy?.visible ?? false);
      this.counts.released += Number(chunk.released);
    }
    const nearby = !this.sceneryOnly || this.sectionBounds.isEmpty()
      || this.sectionBounds.distanceToPoint(camera.position) < Math.max(150, lightingDistance + 20);
    const elevation = this.distantStreets.length ? Math.max(0, camera.position.y - this.sectionBounds.max.y) : 0;
    this.plants.root.visible = nearby && elevation < 82;
    this.furniture.root.visible = nearby && elevation < Math.max(185, lightingDistance);
    this.interiors.root.visible = nearby && elevation < 85;
    if (this.plants.root.visible) this.plants.update(camera);
    this.furniture.update(camera, daylight, lightingDistance, dt, this.frustum);
    this.interiors.update(camera, daylight, dt);
  }

  dispose() {
    this.regional?.dispose();
    this.plants.dispose(); this.furniture.dispose(); this.interiors.dispose();
    for (const { mesh } of this.distantStreets) mesh.geometry.dispose();
    for (const { detailed, low, proxy } of this.surfaceChunks) {
      for (const group of [detailed, low]) group.traverse(object => {
        if (object instanceof Mesh) object.geometry.dispose();
      });
      proxy?.geometry.dispose();
    }
    for (const child of this.pushPavement?.children ?? []) if (child instanceof Mesh) {
      child.geometry.dispose();
      child.material.dispose();
    }
  }

  inView(x: number, y: number, z: number, radius: number, height = radius) {
    bounds.min.set(x - radius, y - height, z - radius);
    bounds.max.set(x + radius, y + height, z + radius);
    return this.frustum.intersectsBox(bounds);
  }
}

export function createCqbMap(canvas: HTMLCanvasElement, layout: UrbanLayout, round?: () => CheckpointRound | undefined,
  wholeRegion = false) {
  const paint = canvas.getContext('2d')!;
  const { size } = layout;
  const region = wholeRegion ? layout.plannedGround?.fixedRegion?.world : undefined;
  const origin = layout.worldOrigin;
  const regionalRoads = region?.roads.filter(road => road.kind === 'highway' || road.kind === 'rural');
  return (x: number, z: number, yaw: number, overview = false) => {
    if (region && origin && (overview || Math.abs(x) > size.length / 2 || Math.abs(z) > size.width / 2)) {
      const scale = Math.min(canvas.width - 36, canvas.height - 36) / regionalWorldSize;
      paint.clearRect(0, 0, canvas.width, canvas.height);
      paint.save();
      paint.translate(canvas.width / 2, canvas.height / 2);
      paint.scale(scale, scale);
      paint.fillStyle = '#d7b580';
      paint.fillRect(-regionalWorldEdge, -regionalWorldEdge, regionalWorldSize, regionalWorldSize);
      paint.beginPath();
      for (let row = -regionalWorldEdge; row <= regionalWorldEdge; row += 500) {
        const bank = regionalRiver(region, row);
        if (row === -regionalWorldEdge) paint.moveTo(bank.x - bank.width / 2, row);
        else paint.lineTo(bank.x - bank.width / 2, row);
      }
      for (let row = regionalWorldEdge; row >= -regionalWorldEdge; row -= 500) {
        const bank = regionalRiver(region, row);
        paint.lineTo(bank.x + bank.width / 2, row);
      }
      paint.fillStyle = '#438183';
      paint.fill();
      const { minX, maxX, minZ, maxZ } = region.city.bounds;
      paint.fillStyle = '#aa865c';
      paint.fillRect(minX, minZ, maxX - minX, maxZ - minZ);
      for (const village of region.settlements)
        paint.fillRect(village.x - village.width / 2, village.z - village.depth / 2, village.width, village.depth);
      paint.beginPath();
      for (const road of regionalRoads ?? []) {
        paint.moveTo(road.a.x, road.a.z);
        paint.lineTo(road.b.x, road.b.z);
      }
      paint.lineWidth = 1.4 / scale;
      paint.strokeStyle = '#655c55';
      paint.stroke();
      paint.translate(x + origin.x, z + origin.z);
      paint.scale(1 / scale, 1 / scale);
      paint.rotate(-yaw);
      paint.beginPath();
      paint.moveTo(0, -6); paint.lineTo(4, 4); paint.lineTo(-4, 4); paint.closePath();
      paint.fillStyle = '#f2fbff';
      paint.strokeStyle = '#123c51';
      paint.lineWidth = 1;
      paint.fill(); paint.stroke(); paint.restore();
      return;
    }
    const district = layout.push && pushMapWindow(x, z);
    const minX = district ? district.min : -size.length / 2;
    const maxX = district ? district.max : size.length / 2;
    const displayLength = maxX - minX;
    const minZ = district ? district.minZ : -size.width / 2, maxZ = district ? district.maxZ : size.width / 2;
    const scale = Math.min((canvas.width - 36) / displayLength, (canvas.height - 36) / (maxZ - minZ));
    const inView = (x: number, halfWidth = 0) => !district || (x + halfWidth >= minX && x - halfWidth <= maxX);
    paint.clearRect(0, 0, canvas.width, canvas.height);
    paint.save();
    paint.translate(canvas.width / 2, canvas.height / 2);
    paint.scale(scale, scale);
    paint.translate(-(minX + maxX) / 2, -(minZ + maxZ) / 2);
    if (district) {
      paint.beginPath();
      for (const bounds of district.districts) {
        paint.rect(bounds.minX, bounds.minZ, bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
      }
      paint.clip();
    }
    paint.fillStyle = '#d7b580';
    paint.fillRect(minX, -size.width / 2, displayLength, size.width);
    if (layout.plannedGround) {
      paint.fillStyle = '#438183';
      for (const outline of layout.plannedGround.water) {
        paint.beginPath();
        paint.moveTo(outline[0].x, outline[0].z);
        for (const point of outline.slice(1)) paint.lineTo(point.x, point.z);
        paint.closePath();
        paint.fill();
      }
    }
    for (const { x, z, w, d, main, angle = 0 } of layout.roads) {
      if (!inView(x, Math.abs(w * Math.cos(angle)) / 2 + Math.abs(d * Math.sin(angle)) / 2)) continue;
      paint.fillStyle = main ? '#655c55' : '#ab977f';
      const width = Math.min(w, size.length);
      paint.save(); paint.translate(x, z); paint.rotate(-angle);
      paint.fillRect(-width / 2, -d / 2, width, d); paint.restore();
    }
    paint.fillStyle = '#b59666';
    for (const { x, z, w, d } of layout.plazas) {
      if (inView(x, w / 2)) paint.fillRect(x - w / 2, z - d / 2, w, d);
    }
    if (district && layout.push) {
      paint.fillStyle = '#9d805d';
      for (const plan of layout.push.previews) {
        if (!district.districts.some(d => d.index === plan.index)
          || layout.push.loaded.includes(plan.index)) continue;
        for (const { x, z, w, d } of plan.cells) paint.fillRect(x - w / 2, z - d / 2, w, d);
      }
    }
    for (const building of layout.buildings) {
      if (!inView(building.x, building.w / 2)) continue;
      paint.fillStyle = '#' + cqbColors[building.material].toString(16).padStart(6, '0');
      paint.fillRect(building.x - building.w / 2, building.z - building.d / 2, building.w, building.d);
    }
    paint.fillStyle = '#7d593b';
    for (const wall of layout.solids) {
      if ((wall.kind === 'fence' || wall.kind === 'rock') && wall.walkLevel === undefined && inView(wall.x, wall.width / 2)) {
        paint.fillRect(wall.x - wall.width / 2, wall.z - wall.depth / 2, wall.width, wall.depth);
      }
    }
    for (const wreck of layout.wrecks) {
      if (!inView(wreck.x, 4)) continue;
      paint.save();
      paint.translate(wreck.x, wreck.z);
      paint.rotate(-wreck.yaw);
      paint.fillRect(-1.6, -3.5, 3.2, 7);
      paint.restore();
    }
    const mission = round?.();
    if (mission && layout.townBattle !== 'encounter') for (const [index, point] of mission.points.entries()) {
      if (!inView(point.x) || district && !district.districts.some(d => d.index === index)) continue;
      paint.fillStyle = index < mission.index ? '#74e6ab' : index === mission.index ? '#ffd378' : '#e5e1d9';
      if (district) {
        const radius = index === mission.index && mission.phase === 'defend' ? pushRules.defenseRadius : pushRules.captureRadius;
        paint.save();
        paint.globalAlpha = .42;
        paint.beginPath();
        paint.arc(point.x, point.z, radius, 0, Math.PI * 2);
        paint.fill();
        paint.restore();
      } else for (const cell of point.cells) paint.fillRect(cell.x - cell.w / 2, cell.z - cell.d / 2, cell.w, cell.d);
      paint.font = `bold ${14 / scale}px sans-serif`;
      paint.textAlign = 'center';
      paint.textBaseline = 'middle';
      paint.lineWidth = 3 / scale;
      paint.strokeStyle = '#252528';
      paint.strokeText(point.name, point.x, point.z);
      paint.fillText(point.name, point.x, point.z);
    }
    if (layout.seed) for (const spawn of layout.squads) {
      if (!inView(spawn.x)) continue;
      paint.font = `bold ${14 / scale}px sans-serif`;
      paint.textAlign = 'center';
      paint.textBaseline = 'middle';
      paint.lineWidth = 3 / scale;
      paint.strokeStyle = '#252528';
      paint.fillStyle = spawn.team === 'friendly' ? '#8bd9ff' : '#ff9b83';
      paint.strokeText('S', spawn.x, spawn.z);
      paint.fillText('S', spawn.x, spawn.z);
    }
    paint.translate(x, z);
    paint.rotate(-yaw);
    paint.fillStyle = '#f2fbff';
    paint.strokeStyle = '#123c51';
    const playerSize = district ? 1 / scale : 1;
    paint.lineWidth = .65 * playerSize;
    paint.beginPath();
    paint.moveTo(0, -5 * playerSize); paint.lineTo(3 * playerSize, 3 * playerSize); paint.lineTo(-3 * playerSize, 3 * playerSize); paint.closePath();
    paint.fill(); paint.stroke();
    paint.restore();
  };
}
