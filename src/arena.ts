import RAPIER from '@dimforge/rapier3d-compat';
import { controls, plannedCityPrefix, townBattlePrefix, view, type MapId, type Stance } from './config';
import { testCity, type CityChunk } from './cqb';
import { cityGround, cityTerrainMesh } from './city-terrain';
import { vehicleSpecs, type VehicleKind } from './vehicle-spec';
import { roadLookupFor } from './road-index';
import { coverCellSize, coverNeighborhoods } from './cover-neighborhood';
import type { UrbanLayout } from './cqb';
import { DoorwayIndex, markCoverSlots, type CoverSlot, type Doorway } from './building-navigation';
import { bridgeHeight, bridgeMesh, plannedBridgeSpans } from './city-bridge';
import { clipPlannedRoad, inWorldBounds, samplePlannedHeight } from './city-plan';
import { cityCollisionTiles } from './city-collision-tiles';
import { fixedRegionSeed, loadFixedRegion } from './fixed-region';
import { RegionalSurface } from './regional-surface';
import { regionalBuildings, regionalFineSize, regionalWorldEdge, type RegionalBuilding } from './regional-world';
import { fixedStreetLights } from './regional-night';
import { cityStreetLamps, streetAssetSizes } from './street-layout';

export interface Block {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  depth: number;
  base?: number;
  walkLevel?: number;
  furnitureCover?: boolean;
  holdCover?: 'roof' | 'window' | 'door';
  coverSlots?: readonly CoverSlot[];
  kind: 'boundary' | 'house' | 'fence' | 'rock' | 'structure';
}

const collisionTileSize = 24;
const proneProbeRadius = .24;
const boxFaceIndices = [
  0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5,
  0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3,
  0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6,
];

export async function createArena(map: MapId = 'cqb', seed = '', chunk: CityChunk = { x: 0, z: 0 },
  progress?: (message: string) => void) {
  const useFixed = (map === 'cityplan' || map === 'elimination' || map === 'push')
    && (seed === fixedRegionSeed || seed === plannedCityPrefix + fixedRegionSeed);
  const fixed = useFixed ? await loadFixedRegion(typeof document !== 'undefined') : undefined;
  if (fixed) progress?.('布置固定城区任务');
  const layout = map === 'push' ? (seed.startsWith(plannedCityPrefix) || fixed)
    ? (await import('./planned-push')).createPlannedPush(fixed ? fixedRegionSeed : seed.slice(plannedCityPrefix.length), fixed?.world.city)
      : (await import('./push-map')).createPushCity(seed)
    : map === 'cityplan' ? (await import('./planned-ground')).createPlannedGround(fixed ? fixedRegionSeed : seed, fixed?.world.city)
    : map === 'elimination' ? (await import('./elimination')).createEliminationLayout(fixed ? fixedRegionSeed : seed, fixed?.world.city)
    : map === 'encounter' || map === 'random' && seed.startsWith(townBattlePrefix)
      ? (await import('./random-city')).randomCity(seed, 0, 0, map === 'encounter' ? 'encounter' : 'checkpoint')
    : map === 'random' ? await (async () => {
      if (seed.startsWith(plannedCityPrefix)) {
        const { createPlannedCheckpoint } = await import('./planned-checkpoint');
        const layout = createPlannedCheckpoint(seed.slice(plannedCityPrefix.length), chunk);
        layout.seed = seed;
        return layout;
      }
      return (await import('./random-city')).randomCity(seed, chunk.x, chunk.z);
    })() : testCity;
  if (layout.plannedGround && fixed) {
    layout.plannedGround.fixedRegion = fixed;
    const origin = layout.worldOrigin!;
    const bounds = { minX: origin.x - layout.size.length / 2, minZ: origin.z - layout.size.width / 2,
      maxX: origin.x + layout.size.length / 2, maxZ: origin.z + layout.size.width / 2 };
    const existing = layout.streetProps ?? [];
    const [w, d, height] = streetAssetSizes.lamp;
    const lamps = [...fixedStreetLights(fixed.world.roads, bounds)].flatMap(lamp => {
      if (lamp.x < bounds.minX + 1 || lamp.x > bounds.maxX - 1 || lamp.z < bounds.minZ + 1 || lamp.z > bounds.maxZ - 1) return [];
      const x = lamp.x - origin.x, z = lamp.z - origin.z;
      const y = bridgeHeight(layout.plannedGround!.bridges, x, z) ?? cityGround(layout.terrain!, x, z);
      if (y < .2 || layout.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + .35 && Math.abs(z - b.z) < b.d / 2 + .35)) return [];
      return [{ kind: 'lamp' as const, x, z, y, w, d, height, yaw: lamp.yaw, solid: false, variant: 0 }];
    });
    const additions = cityStreetLamps(layout, [...existing.filter(prop => prop.kind !== 'lamp'), ...lamps]);
    layout.streetProps = [...existing.filter(prop => prop.kind !== 'lamp'), ...lamps, ...additions];
  }
  const origin = layout.worldOrigin;
  if (fixed) progress?.('准备区域地形和空间索引');
  const regional = fixed && origin && layout.terrain
    ? new RegionalSurface(fixed.world, origin, layout.terrain) : undefined;
  const playBounds = regional && origin ? {
    minX: -regionalWorldEdge - origin.x, maxX: regionalWorldEdge - origin.x,
    minZ: -regionalWorldEdge - origin.z, maxZ: regionalWorldEdge - origin.z,
  } : {
    minX: -layout.size.length / 2, maxX: layout.size.length / 2,
    minZ: -layout.size.width / 2, maxZ: layout.size.width / 2,
  };
  const withinBounds = (x: number, z: number, margin = 0) => x >= playBounds.minX + margin
    && x <= playBounds.maxX - margin && z >= playBounds.minZ + margin && z <= playBounds.maxZ - margin;
  if (regional) layout.blocks = layout.blocks.filter(block => block.kind !== 'boundary');
  const regionalRoads = regional && origin ? regional.world.roads.map(road => ({
    x: (road.a.x + road.b.x) / 2 - origin.x, z: (road.a.z + road.b.z) / 2 - origin.z,
    w: Math.hypot(road.b.x - road.a.x, road.b.z - road.a.z), d: road.width,
    angle: Math.atan2(road.a.z - road.b.z, road.b.x - road.a.x),
    main: road.kind === 'highway' || road.kind === 'arterial',
  })) : undefined;
  let regionalRoadLookup: ReturnType<typeof roadLookupFor> | undefined;
  const getSpawn = () => ({ ...layout.spawn });
  let indexedRoads = layout.roads;
  let roadLookup = roadLookupFor(indexedRoads);
  function isRoadAt(x: number, z: number, inset = 0, mainOnly = false) {
    if (regionalRoads && (Math.abs(x) > layout.size.length / 2 || Math.abs(z) > layout.size.width / 2)) {
      regionalRoadLookup ??= roadLookupFor(regionalRoads, 512);
      return regionalRoadLookup(x, z, inset, mainOnly);
    }
    if (indexedRoads !== layout.roads) {
      indexedRoads = layout.roads;
      roadLookup = roadLookupFor(indexedRoads);
    }
    return roadLookup(x, z, inset, mainOnly);
  }
  const mapBlocks = layout.blocks;
  let doorwayIndex = new DoorwayIndex();
  for (const door of layout.doorways ?? []) doorwayIndex.add(door);
  for (const building of layout.architecture ?? []) for (const door of building.doorways) doorwayIndex.add(door);
  let coverGrid = new Map<string, Block[]>();
  const neighborhoods = coverNeighborhoods();
  const lowCoverHandles = new Set<number>();
  const isLowCover = (block: Block) => block.kind !== 'boundary' && block.kind !== 'structure' && block.height < 1.25;
  function indexCover(block: Block, grid = coverGrid) {
    if (block.kind === 'boundary' || block.kind === 'structure' && !block.furnitureCover) return;
    if (block.height >= .65) block.coverSlots ??= markCoverSlots(block);
    for (let x = Math.floor((block.x - block.width / 2) / coverCellSize); x <= Math.floor((block.x + block.width / 2) / coverCellSize); x++) {
      for (let z = Math.floor((block.z - block.depth / 2) / coverCellSize); z <= Math.floor((block.z + block.depth / 2) / coverCellSize); z++) {
        const key = `${x}:${z}`;
        const entries = grid.get(key) ?? [];
        if (!entries.length) grid.set(key, entries);
        entries.push(block);
      }
    }
  }
  for (const block of mapBlocks) indexCover(block);
  const graded = layout.terrain;
  const groundPlan = layout.plannedGround;
  const detail = groundPlan?.detailBounds;
  const bridges = [...(groundPlan?.bridges ?? [])];
  if (regional && origin) {
    const city = regional.world.city;
    const inner = layout.size.length / 2;
    const x0 = origin.x - inner, x1 = origin.x + inner, z0 = origin.z - inner, z1 = origin.z + inner;
    const outside = [
      { minX: -regionalWorldEdge, maxX: x0, minZ: -regionalWorldEdge, maxZ: regionalWorldEdge },
      { minX: x1, maxX: regionalWorldEdge, minZ: -regionalWorldEdge, maxZ: regionalWorldEdge },
      { minX: x0, maxX: x1, minZ: -regionalWorldEdge, maxZ: z0 },
      { minX: x0, maxX: x1, minZ: z1, maxZ: regionalWorldEdge },
    ];
    for (const bridge of city.bridges) {
      const road = city.roads.find(road => road.id === bridge.roadId);
      if (!road) continue;
      for (const area of outside) {
        const clipped = clipPlannedRoad(road, area);
        if (clipped) bridges.push(...plannedBridgeSpans(bridge, clipped, origin, point => samplePlannedHeight(city, point)));
      }
    }
  }
  const ground = groundPlan && graded ? (x: number, z: number) => Math.max(regional && origin
    ? regional.flightHeight(x + origin.x, z + origin.z) : cityGround(graded, x, z),
    bridgeHeight(bridges, x, z) ?? -Infinity)
    : graded ? (x: number, z: number) => cityGround(graded, x, z) : () => 0;
  const inWater = (x: number, z: number) => groundPlan !== undefined && ground(x, z) < groundPlan.waterY;
  let spawn = getSpawn();
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  world.timestep = controls.fixedStep;
  let physicsProfile: { steps: number; ms: number; sources: Record<string, number> } | undefined;
  const movingVehicles = new Map<RAPIER.Collider, { x: number; z: number }>();
  let disposed = false;
  function stepPhysics(source = 'map') {
    movingVehicles.clear();
    const profile = physicsProfile;
    if (!profile) {
      world.step();
      return;
    }
    const start = performance.now();
    world.step();
    profile.steps++;
    profile.ms += performance.now() - start;
    profile.sources[source] = (profile.sources[source] ?? 0) + 1;
  }

  const groundHandles = new Set<number>();
  const registerGround = (mesh: { vertices: Float32Array; indices: Uint32Array }) => {
    const body = world.createCollider(RAPIER.ColliderDesc.trimesh(mesh.vertices, mesh.indices));
    groundHandles.add(body.handle);
    return body;
  };
  const terrainTiles = new Map<string, RAPIER.Collider[]>();
  let lastGroundTile = '';
  const regionalHouses = new Map<string, RegionalBuilding[]>();
  const tileKey = (x: number, z: number) => x + ':' + z;
  if (regional && origin) {
    const vertices = new Float32Array(regional.apron);
    registerGround({ vertices, indices: Uint32Array.from({ length: vertices.length / 3 }, (_, i) => i) });
    for (const house of regionalBuildings(regional.world)) {
      const site = detail ? house.site ?? house : house;
      if (detail ? inWorldBounds(detail, { x: site.x - origin.x, z: site.z - origin.z })
        : Math.abs(house.x - origin.x) < layout.size.length / 2 && Math.abs(house.z - origin.z) < layout.size.width / 2) continue;
      const key = tileKey(Math.floor(house.x / regionalFineSize), Math.floor(house.z / regionalFineSize));
      const list = regionalHouses.get(key);
      if (list) list.push(house);
      else regionalHouses.set(key, [house]);
    }
  }
  function prepareRegionalGround(x: number, z: number) {
    if (!regional || !origin || !withinBounds(x, z)) return;
    const size = regionalFineSize;
    const ix = Math.floor((x + origin.x) / size), iz = Math.floor((z + origin.z) / size);
    const focus = tileKey(ix, iz);
    if (lastGroundTile === focus) return;
    lastGroundTile = focus;
    let changed = false;
    for (let row = iz - 1; row <= iz + 1; row++) for (let column = ix - 1; column <= ix + 1; column++) {
      const tx = column * size, tz = row * size;
      if (tx < -regionalWorldEdge || tz < -regionalWorldEdge || tx >= regionalWorldEdge || tz >= regionalWorldEdge) continue;
      const key = tileKey(column, row), active = terrainTiles.get(key);
      if (active) {
        terrainTiles.delete(key);
        terrainTiles.set(key, active);
        continue;
      }
      const bodies: RAPIER.Collider[] = [];
      const tile = regional.build({ x: tx, z: tz, size });
      if (tile.indices.length) bodies.push(registerGround({ vertices: tile.position, indices: new Uint32Array(tile.indices) }));
      for (const house of regionalHouses.get(key) ?? []) {
        const floor = regional.flightHeight(house.x, house.z), foundation = house.foundation ?? floor;
        const bottom = Math.min(foundation, floor) - .4, top = foundation + house.height - .4;
        bodies.push(world.createCollider(RAPIER.ColliderDesc.cuboid(house.width / 2, (top - bottom) / 2, house.depth / 2)
          .setTranslation(house.x - origin.x, (top + bottom) / 2, house.z - origin.z)));
      }
      terrainTiles.set(key, bodies);
      changed ||= bodies.length > 0;
    }
    while (terrainTiles.size > 64) {
      const oldest = terrainTiles.keys().next().value!;
      for (const body of terrainTiles.get(oldest)!) {
        groundHandles.delete(body.handle);
        world.removeCollider(body, false);
        changed = true;
      }
      terrainTiles.delete(oldest);
    }
    if (changed) stepPhysics('regionalGround');
  }
  const boundaryHandles = new Set<number>();
  for (const span of bridges) {
    registerGround(bridgeMesh(span));
  }
  function addBlocks(blocks: readonly Block[], staged?: RAPIER.Collider[]) {
    const create = (description: RAPIER.ColliderDesc) => {
      const body = world.createCollider(staged ? description.setEnabled(false) : description);
      staged?.push(body);
      return body;
    };
    const tiles = new Map<string, { vertices: number[]; indices: number[]; low: boolean }>();
    for (const block of blocks) {
      const { x, y, z, width, height, depth } = block;
      const low = isLowCover(block);
      // Keep solids that can wholly contain an occupancy probe.
      const canEncloseCharacter = Math.min(width, height, depth) >= proneProbeRadius * 2;
      if (block.kind === 'boundary' || canEncloseCharacter) {
        const body = create(RAPIER.ColliderDesc.cuboid(width / 2, height / 2, depth / 2).setTranslation(x, y, z));
        if (block.kind === 'boundary') boundaryHandles.add(body.handle);
        if (low) lowCoverHandles.add(body.handle);
        continue;
      }
      // The physics world indexes each tile once, and the tile indexes its own triangles.
      // Low cover needs its own tiles so vehicles can still ignore it without ignoring walls.
      const key = `${Math.floor(x / collisionTileSize)}:${Math.floor(z / collisionTileSize)}:${low}`;
      let tile = tiles.get(key);
      if (!tile) { tile = { vertices: [], indices: [], low }; tiles.set(key, tile); }
      const base = tile.vertices.length / 3;
      for (let i = 0; i < 8; i++) tile.vertices.push(
        x + (i & 1 ? .5 : -.5) * width, y + (i & 2 ? .5 : -.5) * height, z + (i & 4 ? .5 : -.5) * depth);
      for (const index of boxFaceIndices) tile.indices.push(base + index);
    }
    for (const tile of tiles.values()) {
      const body = create(RAPIER.ColliderDesc.trimesh(
        new Float32Array(tile.vertices), new Uint32Array(tile.indices), RAPIER.TriMeshFlags.ORIENTED | RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES));
      if (tile.low) lowCoverHandles.add(body.handle);
    }
  }
  function addStairs(stairs: UrbanLayout['stairs'], staged?: RAPIER.Collider[]) {
    for (const { x, from, to, width, height, base = 0, slab } of stairs) {
      const vertices = [-1, 1].flatMap(side => {
        const edge = x + side * width / 2;
        // Thin flights leave standing headroom below the next storey's stairs.
        return slab ? [edge, base, from, edge, base - slab, from,
          edge, base + height, to, edge, base + height - slab, to]
          : [edge, base, from, edge, base, to, edge, base + height, to];
      });
      const ramp = RAPIER.ColliderDesc.convexHull(new Float32Array(vertices));
      if (!ramp) throw new Error('Invalid CQB staircase geometry');
      const body = world.createCollider(staged ? ramp.setEnabled(false) : ramp);
      staged?.push(body);
    }
  }
  try {
    if (fixed || layout.townBattle) progress?.('建立城区碰撞图块');
    if ((fixed || map === 'cityplan' || map === 'elimination' || layout.townBattle) && graded) {
      const tiles = cityCollisionTiles(layout);
      for (const [index, tile] of tiles.entries()) {
        registerGround(cityTerrainMesh(graded, tile.terrain));
        addBlocks(tile.blocks);
        addStairs(tile.stairs);
        if (fixed || layout.townBattle && (index === tiles.length - 1 || index % 10 === 0))
          progress?.(`城区碰撞 ${index + 1}/${tiles.length}`);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    } else {
      if (graded) registerGround(cityTerrainMesh(graded));
      else groundHandles.add(world.createCollider(RAPIER.ColliderDesc.cuboid(layout.size.length / 2, .5,
        layout.size.width / 2).setTranslation(0, -.5, 0)).handle);
      addBlocks(mapBlocks);
      addStairs(layout.stairs);
    }
  } catch (error) {
    world.free();
    throw error;
  }
  let sceneryRevision = 0;
  const center = controls.capsuleHalfHeight + controls.radius + 0.02;
  let capsuleCenter = center;
  let stance: Stance = 'standing';
  let heading = 0;
  const collider = world.createCollider(
    RAPIER.ColliderDesc.capsule(controls.capsuleHalfHeight, controls.radius)
      .setTranslation(spawn.x, spawn.y + center, spawn.z),
  );
  const character = world.createCharacterController(0.01);
  character.enableAutostep(0.29, 0.20, false);
  character.enableSnapToGround(0.35);
  const cameraShape = new RAPIER.Ball(view.collisionRadius);
  const standing = new RAPIER.Capsule(controls.capsuleHalfHeight, controls.radius);
  const kneeling = new RAPIER.Capsule(0.27, controls.radius);
  const seated = new RAPIER.Capsule(0.16, controls.radius);
  const crawl = new RAPIER.Ball(proneProbeRadius);
  const proneHit = new RAPIER.Capsule(0.58, 0.21);
  const playerHeadHit = new RAPIER.Ball(.17);
  let playerHeadOffset: RAPIER.Vector | undefined;
  const vehicleProbe = new RAPIER.Cuboid(1.5, 0.62, 1.5);
  const botShape = new RAPIER.Capsule(.50, .27);
  const upright = { x: 0, y: 0, z: 0, w: 1 };
  const position: RAPIER.Vector = { ...spawn };
  if (fixed) progress?.('初始化碰撞查询');
  world.step();
  if (fixed) progress?.('城区碰撞就绪');

  function syncCollider() {
    const y = position.y + capsuleCenter;
    const previous = collider.translation();
    if (previous.x !== Math.fround(position.x) || previous.y !== Math.fround(y) || previous.z !== Math.fround(position.z))
      collider.setTranslation({ x: position.x, y, z: position.z });
    // All world queries exclude the player. The controller and hit test use its live pose.
  }
  type CollisionFilter = (hit: RAPIER.Collider) => boolean;
  const anyCollider: CollisionFilter = () => true;
  function candidate(point: { x: number; z: number }, origin: RAPIER.Vector, travel: RAPIER.Vector, time: number, padding: number) {
    const x = travel.x * time, z = travel.z * time;
    return point.x >= origin.x + Math.min(0, x) - padding && point.x <= origin.x + Math.max(0, x) + padding
      && point.z >= origin.z + Math.min(0, z) - padding && point.z <= origin.z + Math.max(0, z) + padding;
  }
  function shapeTime(origin: RAPIER.Vector, rotation: RAPIER.Rotation, travel: RAPIER.Vector,
    shape: RAPIER.Shape, margin: number, accept = anyCollider, stopAtPenetration = true) {
    const filter = movingVehicles.size ? (hit: RAPIER.Collider) => !movingVehicles.has(hit) && accept(hit) : accept;
    let time = world.castShape(origin, rotation, travel, shape, margin, 1, stopAtPenetration,
      undefined, undefined, collider, undefined, filter === anyCollider ? undefined : filter)?.time_of_impact;
    for (const [body, point] of movingVehicles) {
      if (!accept(body) || !candidate(point, origin, travel, time ?? 1, 10)) continue;
      const hit = body.castShape({ x: 0, y: 0, z: 0 }, shape, origin, rotation, travel, margin, time ?? 1, stopAtPenetration);
      if (hit) time = hit.time_of_impact;
    }
    return time;
  }
  function overlaps(origin: RAPIER.Vector, rotation: RAPIER.Rotation, shape: RAPIER.Shape, accept = anyCollider) {
    const filter = movingVehicles.size ? (hit: RAPIER.Collider) => !movingVehicles.has(hit) && accept(hit) : accept;
    if (world.intersectionWithShape(origin, rotation, shape, undefined, undefined, collider, undefined,
      filter === anyCollider ? undefined : filter) !== null) return true;
    for (const [body, point] of movingVehicles) {
      if (Math.abs(point.x - origin.x) <= 10 && Math.abs(point.z - origin.z) <= 10
        && accept(body) && body.intersectsShape(shape, origin, rotation)) return true;
    }
    return false;
  }
  function surfaceHeight(x: number, z: number, from: number) {
    const distance = rayTime(new RAPIER.Ray({ x, y: from, z }, { x: 0, y: -1, z: 0 }), 180);
    return distance === undefined ? ground(x, z) : from - distance;
  }
  function rayTime(ray: RAPIER.Ray, range: number, ignore?: number, ignoreBoundary = false) {
    let time = world.castRay(ray, range, true, undefined, undefined, collider, undefined,
      hit => hit.handle !== ignore && !movingVehicles.has(hit)
        && (!ignoreBoundary || !boundaryHandles.has(hit.handle)))?.timeOfImpact;
    for (const [body, point] of movingVehicles) {
      if (body.handle === ignore || !candidate(point, ray.origin, ray.dir, time ?? range, 5)) continue;
      const distance = body.castRay(ray, time ?? range, true);
      if (distance >= 0) time = distance;
    }
    return time;
  }

  return {
    map,
    cityChunk: { ...chunk },
    layout,
    playBounds,
    withinBounds,
    ground,
    position,
    startPhysicsProfile(enabled: boolean) {
      physicsProfile = enabled ? { steps: 0, ms: 0, sources: {} } : undefined;
    },
    physicsSnapshot() { return { ...physicsProfile }; },
    isDisposed() { return disposed; },
    dispose() { disposed = true; world.free(); },
    blocks: mapBlocks,
    nearbyCover(x: number, z: number, reach: number) {
      return neighborhoods.candidates(coverGrid, x, z, reach);
    },
    get spawn() { return spawn; },
    randomizeSpawn() { spawn = getSpawn(); },
    setSpawn(point: { x: number; y: number; z: number }) { spawn = { ...point }; layout.spawn = { ...point }; },
    prepareScenery(patch: UrbanLayout) {
      const tiles = new Map<string, Block[]>();
      for (const block of patch.blocks) {
        const key = `${Math.floor(block.x / collisionTileSize)}:${Math.floor(block.z / collisionTileSize)}`;
        const tile = tiles.get(key);
        if (tile) tile.push(block);
        else tiles.set(key, [block]);
      }
      const staged: RAPIER.Collider[] = [];
      const stagedCover = new Map<string, Block[]>();
      let enabled = 0;
      function* activateBatches() {
        while (enabled < staged.length) {
          const end = Math.min(enabled + 64, staged.length);
          while (enabled < end) staged[enabled++].setEnabled(true);
          yield;
        }
      }
      return {
        *prepare() {
          for (const tile of tiles.values()) {
            addBlocks(tile, staged);
            for (const block of tile) indexCover(block, stagedCover);
            yield;
          }
          for (let i = 0; i < patch.stairs.length; i += 16) {
            addStairs(patch.stairs.slice(i, i + 16), staged);
            yield;
          }
        },
        activateBatches,
        activate() { for (const _ of activateBatches()) { /* Complete during loading or commit. */ } },
        mergeCover() {
          neighborhoods.invalidate(coverGrid);
          for (const [key, entries] of stagedCover) {
            const existing = coverGrid.get(key);
            if (existing) existing.push(...entries);
            else coverGrid.set(key, entries);
          }
          stagedCover.clear();
        },
        deactivate() {
          while (enabled) staged[--enabled].setEnabled(false);
        },
        discard() {
          for (const body of staged) {
            lowCoverHandles.delete(body.handle);
            world.removeCollider(body, false);
          }
        },
      };
    },
    withPreparedPushNavigation(blocks: readonly Block[], doorways: readonly Doorway[], build: () => void) {
      const activeCover = coverGrid;
      const activeDoorways = doorwayIndex;
      coverGrid = new Map();
      doorwayIndex = new DoorwayIndex();
      try {
        for (const block of blocks) indexCover(block);
        for (const door of doorways) doorwayIndex.add(door);
        stepPhysics();
        build();
      } finally {
        coverGrid = activeCover;
        doorwayIndex = activeDoorways;
      }
    },
    syncPreparedScenery() { stepPhysics(); },
    navigationFrontier() { return Infinity; },
    navigationBarriers(): number[] { return []; },
    navigationRevision() { return sceneryRevision; },
    appendScenery(patch: UrbanLayout, prepared?: { activate(): void; mergeCover?(): void }) {
      for (const key of ['buildings', 'architecture', 'interiors', 'windows', 'stairs', 'sites', 'streetProps'] as const)
        (layout[key] as unknown[]).push(...(patch[key] ?? []));
      layout.solids = [...layout.solids, ...patch.solids];
      for (const building of patch.architecture ?? []) for (const door of building.doorways) doorwayIndex.add(door);
      mapBlocks.push(...patch.blocks);
      if (prepared?.mergeCover) prepared.mergeCover();
      else {
        neighborhoods.invalidate(coverGrid);
        for (const block of patch.blocks) indexCover(block);
      }
      if (prepared) prepared.activate();
      else { addBlocks(patch.blocks); addStairs(patch.stairs); }
      stepPhysics('chunkCommit');
      sceneryRevision++;
    },
    surfaceHeight,
    botGround: ground,
    isRoadAt,
    buildingAt(point: RAPIER.Vector) {
      const site = layout.sites?.find(site => point.y >= site.y - .2 && point.y <= site.y + site.floors * 3 + .26
        && site.cells.some(cell => Math.abs(point.x - cell.x) <= cell.w / 2 && Math.abs(point.z - cell.z) <= cell.d / 2));
      if (site || map !== 'cqb' || point.y < -.2 || point.y > 6.26) return site;
      const cell = layout.buildings.find(cell => Math.abs(point.x - cell.x) <= cell.w / 2 && Math.abs(point.z - cell.z) <= cell.d / 2);
      return cell && { x: cell.x, y: 0, z: cell.z, floors: 2, cells: [cell] };
    },
    isIndoor(point: RAPIER.Vector) {
      // A solid ceiling differentiates an interior from the same wall's outdoor cover.
      return rayTime(new RAPIER.Ray({ x: point.x, y: point.y + 1, z: point.z }, { x: 0, y: 1, z: 0 }), 3.2) !== undefined;
    },
    isRoad(point: { x: number; y: number; z: number }) {
      return Math.abs(point.y - ground(point.x, point.z)) < .4
        && isRoadAt(point.x, point.z);
    },
    botSegment(from: RAPIER.Vector, to: RAPIER.Vector, ignorePushGates = false, allowDeparture = false) {
      if (!withinBounds(to.x, to.z, .01)) return false;
      if (!doorwayIndex.allows(from, to)) return false;
      const onGround = graded && Math.abs(from.y - ground(from.x, from.z)) < .18
        && Math.abs(to.y - ground(to.x, to.z)) < .18;
      if (onGround) {
        const span = Math.hypot(to.x - from.x, to.z - from.z);
        const count = Math.max(1, Math.ceil(span / 3));
        // Graded ground can slide a walking capsule sideways between route nodes.
        const clearance = fixed ? .085 : .015;
        let previous = from;
        for (let i = 1; i <= count; i += 1) {
          const x = from.x + (to.x - from.x) * i / count;
          const z = from.z + (to.z - from.z) * i / count;
          const y = ground(x, z);
          const step = { x: x - previous.x, y: y - previous.y, z: z - previous.z };
          if (inWater(x, z) || Math.abs(step.y) > .20 + Math.hypot(step.x, step.z) * .78
            || shapeTime({ x: previous.x, y: previous.y + .98, z: previous.z }, upright, step,
              botShape, clearance, hit => !groundHandles.has(hit.handle), !allowDeparture) !== undefined) return false;
          previous = { x, y, z };
        }
        return true;
      }
      const start = { x: from.x, y: from.y + .98, z: from.z };
      return shapeTime(start, upright, { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z },
        botShape, .015, anyCollider, !allowDeparture) === undefined;
    },
    canOccupy(x: number, y: number, z: number, tucked = false, ignorePushGates = false) {
      return !overlaps({ x, y: y + (tucked ? .56 : center), z }, upright, tucked ? kneeling : standing,
        anyCollider);
    },
    place(x: number, y: number, z: number) {
      prepareRegionalGround(x, z);
      Object.assign(position, { x, y: map === 'push' ? Math.max(0, y) : y, z });
      syncCollider();
    },
    canPlaceVehicle(x: number, z: number, yaw: number, kind: VehicleKind, ignore?: number, ignoreLowCover = false) {
      const { width, height, length } = vehicleSpecs[kind];
      const reach = Math.hypot(width, length) / 2;
      if (!withinBounds(x, z, reach)) return false;
      prepareRegionalGround(x, z);
      if (inWater(x, z) || Math.hypot(ground(x + 2, z) - ground(x - 2, z), ground(x, z + 2) - ground(x, z - 2)) > 1.1) return false;
      return !overlaps({ x, y: ground(x, z) + height / 2, z },
        { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) },
        new RAPIER.Cuboid(width / 2 + .18, height / 2, length / 2 + .18),
        hit => !groundHandles.has(hit.handle) && hit.handle !== ignore
          && (!ignoreLowCover || !lowCoverHandles.has(hit.handle)));
    },
    addVehicle(x: number, z: number, yaw: number, kind: VehicleKind = 'aav7') {
      const { width, height, length, wheelbase } = vehicleSpecs[kind];
      const body = world.createCollider(RAPIER.ColliderDesc.cuboid(width / 2, height / 2, length / 2));
      const probe = kind === 'aav7' ? vehicleProbe : new RAPIER.Cuboid(width * .47, height * .28, Math.min(1.5, length / 4));
      const place = (x: number, z: number, yaw: number) => {
        body.setTranslation({ x, y: ground(x, z) + height / 2, z });
        body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
      };
      place(x, z, yaw);
      stepPhysics('vehicleAdded');
      return {
        place(x: number, z: number, yaw: number) {
          place(x, z, yaw);
          // Shape/ray queries already check moved vehicles at their current transform.
          // Keep that small set until a query really needs the full broad phase.
          movingVehicles.set(body, { x, z });
        },
        handle: body.handle,
        hitDistance(origin: RAPIER.Vector, direction: RAPIER.Vector, range: number) {
          const distance = body.castRay(new RAPIER.Ray(origin, direction), range, true);
          return distance < 0 ? null : distance;
        },
        remove() { world.removeCollider(body, false); stepPhysics('vehicleRemoved'); },
        exitClear(from: RAPIER.Vector, to: RAPIER.Vector) {
          return shapeTime(from, upright, { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z },
            cameraShape, 0.02, hit => !groundHandles.has(hit.handle) && hit.handle !== body.handle) === undefined;
        },
        clear(x: number, z: number, yaw: number, dx: number, dz: number) {
          if (regional && !withinBounds(x + dx, z + dz, Math.hypot(width, length) / 2)) return false;
          prepareRegionalGround(x + dx, z + dz);
          return [-wheelbase * .946, 0, wheelbase * .946].every(offset => {
            const tx = x - offset * Math.sin(yaw), tz = z - offset * Math.cos(yaw);
            const y = ground(tx, tz);
            const rotation = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
            return !inWater(tx + dx, tz + dz) && shapeTime({ x: tx, y: y + height * .34, z: tz }, rotation,
              { x: dx, y: ground(tx + dx, tz + dz) - y, z: dz },
              probe, 0.015, hit => !groundHandles.has(hit.handle) && hit.handle !== body.handle
                && !lowCoverHandles.has(hit.handle), false) === undefined;
          });
        },
      };
    },
    setStance(next: Stance, yaw: number) {
      heading = yaw;
      if (stance === next) return;
      stance = next;
      capsuleCenter = next === 'prone' ? 0.26 : next === 'kneeling' ? 0.56 : next === 'seated' ? 0.45 : center;
      collider.setShape(next === 'prone' ? crawl : next === 'kneeling' ? kneeling : next === 'seated' ? seated : standing);
      syncCollider();
    },
    reset(at = spawn) {
      prepareRegionalGround(at.x, at.z);
      Object.assign(position, at);
      if (map === 'push') position.y = Math.max(0, position.y);
      capsuleCenter = center;
      stance = 'standing';
      heading = 0;
      playerHeadOffset = undefined;
      collider.setShape(standing);
      syncCollider();
    },
    groundHeight() {
      return surfaceHeight(position.x, position.z, position.y + 0.10);
    },
    move(x: number, z: number, y = 0, airborne = false) {
      if (x === 0 && z === 0 && y === 0) return;
      if (regional) {
        x = Math.max(playBounds.minX + .3, Math.min(playBounds.maxX - .3, position.x + x)) - position.x;
        z = Math.max(playBounds.minZ + .3, Math.min(playBounds.maxZ - .3, position.z + z)) - position.z;
        prepareRegionalGround(position.x + x, position.z + z);
      }
      const travel = { x, y: airborne ? y : -0.025, z };
      // Rapier's character controller cannot query the current poses separately.
      // Refresh only when a moved hull could be in the swept volume.
      for (const point of movingVehicles.values()) {
        if (!candidate(point, position, travel, 1, 7)) continue;
        stepPhysics('characterNearVehicle');
        break;
      }
      character.computeColliderMovement(collider, travel, undefined, undefined,
        movingVehicles.size ? hit => !movingVehicles.has(hit) : undefined);
      const delta = character.computedMovement();
      position.x += delta.x;
      position.z += delta.z;
      position.y += delta.y;
      if (map === 'push') position.y = Math.max(0, position.y);
      syncCollider();
    },
    settle() {
      if (position.y > this.groundHeight() + 0.055) this.move(0, 0, -0.22, true);
    },
    cameraFraction(origin: RAPIER.Vector, travel: RAPIER.Vector, ignoredVehicle?: number) {
      if (regional && (Math.abs(origin.x) > layout.size.length / 2 || Math.abs(origin.z) > layout.size.width / 2))
        prepareRegionalGround(origin.x, origin.z);
      return shapeTime(origin, upright, travel, cameraShape, 0.02, hit => hit.handle !== ignoredVehicle) ?? 1;
    },
    roamingCameraFraction(origin: RAPIER.Vector, travel: RAPIER.Vector) {
      prepareRegionalGround(origin.x + travel.x, origin.z + travel.z);
      const impact = shapeTime(origin, upright, travel, cameraShape, .012, anyCollider, false);
      if (impact === undefined) return 1;
      return Math.max(0, impact - .004 / Math.hypot(travel.x, travel.y, travel.z));
    },
    shotDistance(origin: RAPIER.Vector, direction: RAPIER.Vector, range: number, ignore?: number, ignoreBoundary = false) {
      return rayTime(new RAPIER.Ray(origin, direction), range, ignore, ignoreBoundary) ?? null;
    },
    throwableImpact(origin: RAPIER.Vector, direction: RAPIER.Vector, range: number) {
      const ray = new RAPIER.Ray(origin, direction);
      let hit: RAPIER.RayIntersection | null = world.castRayAndGetNormal(ray, range, true,
        undefined, undefined, collider, undefined, body => !movingVehicles.has(body));
      for (const [body, point] of movingVehicles) {
        if (candidate(point, origin, direction, hit?.timeOfImpact ?? range, 5))
          hit = body.castRayAndGetNormal(ray, hit?.timeOfImpact ?? range, true) ?? hit;
      }
      return hit;
    },
    setPlayerHead(head?: RAPIER.Vector) {
      playerHeadOffset = head && { x: head.x - position.x, y: head.y - position.y, z: head.z - position.z };
    },
    playerHead() {
      const offset = playerHeadOffset;
      return offset && { x: position.x + offset.x, y: position.y + offset.y, z: position.z + offset.z };
    },
    playerHitDistance(origin: RAPIER.Vector, direction: RAPIER.Vector, range: number) {
      const ray = new RAPIER.Ray(origin, direction);
      const q = Math.SQRT1_2;
      const s = Math.sin(heading / 2) * q;
      const c = Math.cos(heading / 2) * q;
      const distance = stance === 'prone'
        ? proneHit.castRay(ray, {
          x: position.x + Math.sin(heading) * 0.17,
          y: position.y + 0.24,
          z: position.z + Math.cos(heading) * 0.17,
        }, { x: c, y: s, z: -s, w: c }, range, true)
        : collider.castRay(ray, range, true);
      const head = this.playerHead();
      const headDistance = head ? playerHeadHit.castRay(ray, head, upright, range, true) : -1;
      if (headDistance >= 0 && (distance < 0 || headDistance < distance)) return headDistance;
      return distance >= 0 ? distance : null;
    },
  };
}

export type Arena = Awaited<ReturnType<typeof createArena>>;
