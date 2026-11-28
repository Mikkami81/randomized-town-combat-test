import {
  Box3, BoxGeometry, BufferGeometry, Float32BufferAttribute, Frustum, Group, Matrix4, Mesh,
  MeshLambertMaterial, PlaneGeometry, PointLight, type CanvasTexture, type OrthographicCamera, type PerspectiveCamera,
} from 'three';
import { batchOpaqueMeshes } from './opaque-batch';
import { room } from './config';
import { cqbColors, type UrbanLayout } from './cqb';
import { cityGround, cityPavement, cityTerrainMesh } from './city-terrain';
import type { CheckpointRound } from './checkpoint';
import { surfaceUV, texturedBatch, type Surface, type UrbanMaterials } from './urban-materials';
import { StreetPlants } from './urban-nature';
import { StreetVisuals } from './street-visuals';
import { InteriorVisuals } from './interior-visuals';
import { roadPoint } from './roads';
import { pushMapWindow, pushRules } from './push';
import { defenseGroundHeight, defenseSize } from './defense-map';
import { pushRoadTriangles } from './push-road-surface';
import type { FrameBudget } from './frame-budget';
import { StaticGeometryGroup } from './static-geometry-group';
import { buildStreetGeometry, streetCell, streetCellSize, unpackStreetGeometry, type PackedStreet } from './street-geometry';

const cell = 500;
const blue = 0x88c5ef;
export const skyColor = blue;
const unitBox = new BoxGeometry(1, 1, 1);
const bounds = new Box3();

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
  const triangles = pushRoadTriangles(layout);
  for (const [part, surface] of [['asphalt', 'streetAsphalt'], ['dust', 'streetDust'], ['line', undefined]] as const) {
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
    const mesh = new Mesh(geometry, paint);
    mesh.position.y = .012;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

function box(x: number, y: number, z: number, w: number, h: number, d: number, material: MeshLambertMaterial) {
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

function defenseOutskirts(ground: (x: number, z: number) => number, material: ReturnType<UrbanMaterials['get']>) {
  const group = new Group(), inner = defenseSize / 2 - 17, outer = 4000;
  for (const [x0, z0, x1, z1] of [
    [-outer, -outer, outer, -inner], [-outer, inner, outer, outer],
    [-outer, -inner, -inner, inner], [inner, -inner, outer, inner],
  ]) {
    const geom = new PlaneGeometry(x1 - x0, z1 - z0, Math.ceil((x1 - x0) / 31), Math.ceil((z1 - z0) / 31));
    geom.rotateX(-Math.PI / 2);
    geom.translate((x1 + x0) / 2, 0, (z1 + z0) / 2);
    const positions = geom.getAttribute('position');
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), z = positions.getZ(i);
      const distance = Math.max(Math.abs(x), Math.abs(z)) - defenseSize / 2;
      const y = distance < 0 ? ground(x, z) - .24 : defenseGroundHeight(x, z) - .24
        + 17 * Math.min(1, distance / 1700) ** 2 * Math.sin(x / 337 + z / 420) ** 2;
      positions.setY(i, y);
    }
    geom.computeVertexNormals();
    surfaceUV(geom, 'sand', { x: 0, z: 0 });
    group.add(new Mesh(geom, material));
  }
  return group;
}

export class DesertVisuals {
  readonly root = new StaticGeometryGroup();
  private readonly outskirts: Mesh[] = [];
  private readonly frustum = new Frustum();
  private readonly projection = new Matrix4();
  readonly counts = { coarse: 0, detail: 0, proxy: 0, released: 0 };
  private readonly surfaceChunks: { x: number; z: number; detailed: Group; shadowBounds: Box3; low: Group; proxy?: Mesh; proxyBounds?: Box3;
    released: boolean; lastNear: number }[] = [];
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
    const { size } = layout;
    const terrain = layout.terrain;
    const groundY = terrain ? (x: number, z: number) => cityGround(terrain, x, z) : () => 0;
    if (!sceneryOnly) {
      const sand = new MeshLambertMaterial({ color: 0xffdfad, map: texture });
      const horizon = new MeshLambertMaterial({ color: layout.push ? 0xb4a18a : 0xcda779, flatShading: true });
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
      let groundMaterial = layout.push ? surfaces.get('streetDust') : terrain ? surfaces.get('sand') : sand;
      if (layout.seed === '灯塔防线') {
        const position = geometry.getAttribute('position');
        const colors = new Float32Array(position.count * 3);
        for (let i = 0; i < position.count; i++) {
          const y = position.getY(i);
          const stone = Math.min(1, Math.max(0, (y - 4) / 45)) * Math.min(1, Math.max(0, (100 - y) / 8));
          const seams = .9 + .10 * Math.sin(y * .74 + position.getZ(i) * .06);
          colors.set([1 - .09 * stone, 1 - .29 * stone * seams, 1 - .43 * stone * seams], i * 3);
        }
        geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
        groundMaterial = groundMaterial.clone();
        groundMaterial.vertexColors = true;
      }
      const ground = new Mesh(geometry, groundMaterial);
      ground.receiveShadow = true;
      this.root.add(ground);
      if (layout.seed === '灯塔防线') this.root.add(defenseOutskirts(groundY, surfaces.get('sand')));
      const height = (x: number, z: number) => {
        const blend = Math.min(1, Math.max(0, (Math.max(Math.abs(x), Math.abs(z)) - 250) / 500));
        return (groundY(x, z) - .08) * (1 - blend) + blend * (14 + 24 * Math.sin(x * .004 + z * .002) ** 2
          + 21 * Math.sin(z * .005 - x * .002) ** 2);
      };
      for (let x = -4000; x <= 4000; x += cell) for (let z = -4000; z <= 4000; z += cell) {
        if (layout.seed === '灯塔防线' || layout.push && Math.abs(x) < size.length / 2 + cell / 2 && Math.abs(z) < size.width / 2 + cell / 2) continue;
        // A low-resolution tile here interpolates over the playable hills and buildings.
        if (terrain && x === 0 && z === 0) continue;
        const tile = terrainPatch(x, z, cell, 8, horizon, height);
        this.outskirts.push(tile);
        this.root.add(tile);
      }
    }
    if (layout.push) {
      if (!sceneryOnly) {
        this.pushPavement = pushRoadMeshes(layout, surfaces, this.origin);
        this.root.add(this.pushPavement);
      }
    } else {
      const asphalt = new MeshLambertMaterial({ color: 0x655c55 });
      const shoulder = new MeshLambertMaterial({ color: 0xab977f });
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
        const orient = (mesh: Mesh) => { if (!terrain) mesh.rotation.y = road.angle ?? 0; return mesh; };
        street.add(orient(pavement(road.x, road.z, road.w, road.d, terrain ? road.main ? .12 : .08 : .015, road.main ? asphalt : shoulder)));
        if (!road.main) continue;
        for (const side of [-1, 1]) {
          const p = roadPoint(road, 0, side * (road.d / 2 + .4));
          street.add(orient(pavement(p.x, p.z, road.w, .8, terrain ? .10 : -.005, shoulder)));
        }
        for (let offset = -road.w / 2 + 6; offset < road.w / 2 - 4; offset += 12) {
          const p = roadPoint(road, offset);
          street.add(orient(pavement(p.x, p.z, 4, .13, terrain ? .15 : .045, line)));
        }
      }
      for (const plaza of layout.plazas) street.add(pavement(plaza.x, plaza.z, plaza.w, plaza.d, terrain ? .09 : -.004, shoulder));
      for (const [paint, surface] of [[asphalt, 'asphalt'], [shoulder, 'dust']] as const) {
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
        this.root.add(proxy);
      }
      this.surfaceChunks.push({ x: (cx + .5) * streetCellSize, z: (cz + .5) * streetCellSize,
        detailed, shadowBounds: new Box3().setFromObject(detailed), low, proxy, proxyBounds: proxy?.geometry.boundingBox ?? undefined,
        released: Boolean(sceneryOnly && proxy), lastNear: performance.now() });
      this.root.add(low, detailed);
    }
    this.plants = new StreetPlants(layout, groundY);
    this.furniture = new StreetVisuals(layout.streetProps ?? [], surfaces, this.origin);
    this.interiors = new InteriorVisuals(layout.interiors ?? [], surfaces, this.origin, layout.architecture);
    this.root.addDynamic(this.plants.root, this.furniture.root, this.interiors.root);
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
    frameBudget?: FrameBudget, occupiedTiles?: ReadonlySet<string>) {
    this.counts.coarse = this.counts.detail = this.counts.proxy = this.counts.released = 0;
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    for (const tile of this.outskirts) {
      const { x, z } = tile.position;
      tile.visible = Math.hypot(camera.position.x - x, camera.position.z - z) < 4450
        && this.inView(x, 15, z, 250, 60);
      this.counts.coarse += Number(tile.visible);
    }
    const zoom = Math.tan(Math.PI * 64 / 360) / Math.tan(camera.fov * Math.PI / 360) * camera.zoom;
    for (const chunk of this.surfaceChunks) {
      const distance = Math.hypot(camera.position.x - chunk.x, camera.position.z - chunk.z);
      const projectedDistance = distance / Math.max(1, zoom);
      const now = frameBudget?.startedAt ?? 0;
      if (projectedDistance < 330 || occupiedTiles?.has(streetCell(chunk.x, chunk.z))) chunk.lastNear = now;
      const far = Boolean(chunk.proxy && (chunk.released || projectedDistance > (chunk.proxy.visible ? 205 : 233)));
      const detail = !far && distance < (chunk.detailed.visible ? 108 : 100);
      chunk.detailed.visible = detail;
      chunk.low.visible = !detail && !far;
      if (chunk.proxy) chunk.proxy.visible = far;
      const close = distance <= streetCellSize;
      if (chunk.released && projectedDistance <= 205 && (close || chunk.proxyBounds && this.frustum.intersectsBox(chunk.proxyBounds))) {
        if (frameBudget) frameBudget.restoreStreet(distance, () => { chunk.released = false; }, distance <= 100);
        else chunk.released = false;
      } else if (far && !chunk.released && projectedDistance > 330 && now - chunk.lastNear > 5000) {
        frameBudget?.reclaimStreet(distance, () => {
          for (const group of [chunk.detailed, chunk.low]) {
            for (const object of group.children) (object as Mesh).geometry.dispose();
          }
          chunk.released = true;
        });
      }
      this.counts.detail += Number(detail);
      this.counts.proxy += Number(far);
      this.counts.released += Number(chunk.released);
    }
    const nearby = !this.sceneryOnly || this.sectionBounds.isEmpty()
      || this.sectionBounds.distanceToPoint(camera.position) < Math.max(150, lightingDistance + 20);
    this.plants.root.visible = this.furniture.root.visible = this.interiors.root.visible = nearby;
    if (nearby) {
      this.plants.update(camera);
      this.furniture.update(camera, daylight, lightingDistance, dt);
      this.interiors.update(camera, daylight, dt);
    }
  }

  dispose() {
    this.plants.dispose(); this.furniture.dispose(); this.interiors.dispose();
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

export function createCqbMap(canvas: HTMLCanvasElement, layout: UrbanLayout, round?: () => CheckpointRound | undefined) {
  const paint = canvas.getContext('2d')!;
  const { size } = layout;
  return (x: number, z: number, yaw: number) => {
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
    if (mission) for (const [index, point] of mission.points.entries()) {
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
