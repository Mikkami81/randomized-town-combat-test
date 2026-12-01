import type { UrbanLayout, UrbanRect } from './cqb';
import { roadDistance, roadPoint, roadOverlapsRect, type Road } from './roads';
import { alleyVehicles, overlaps, rectIndex, streetAssetSizes, streetFootprint, type StreetAsset, type StreetProp } from './street-layout';
import { pushDistrictBounds } from './push';

export const pushRoadPassage = (road: Road): Road => ({ ...road, d: road.main ? 5.6 : road.d >= 4 ? 2.35 : 1.7 });

function junctions(roads: UrbanLayout['roads']) {
  const crossings: { x: number; z: number; radius: number }[] = [];
  for (const [i, a] of roads.entries()) for (const b of roads.slice(i + 1)) {
    const ax = Math.cos(a.angle ?? 0), az = -Math.sin(a.angle ?? 0);
    const bx = Math.cos(b.angle ?? 0), bz = -Math.sin(b.angle ?? 0);
    const determinant = ax * bz - az * bx;
    if (Math.abs(determinant) < .06) continue;
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = (dx * bz - dz * bx) / determinant;
    const u = (dx * az - dz * ax) / determinant;
    if (Math.abs(t) > a.w / 2 || Math.abs(u) > b.w / 2) continue;
    crossings.push({ x: a.x + t * ax, z: a.z + t * az, radius: a.main || b.main ? 8 : 5 });
  }
  return crossings;
}

export function dressPushStreets(layout: UrbanLayout, patch: UrbanLayout, existing: readonly StreetProp[], random: () => number, index: number) {
  const { minX, maxX, minZ, maxZ } = pushDistrictBounds(index);
  return dressCityStreets(layout, patch, existing, random, {
    start: minX, end: maxX, minZ, maxZ, point: layout.checkpoints![index], plaza: layout.plazas[index],
    spawns: [layout.push!.entries[index], ...layout.push!.enemySpawns[index]],
  });
}

export function dressCityStreets(layout: UrbanLayout, patch: UrbanLayout, existing: readonly StreetProp[], random: () => number,
  { start, end, minZ = -Infinity, maxZ = Infinity, point, plaza, spawns, ground = () => 0 }: {
    start: number; end: number; point: Pick<UrbanRect, 'x' | 'z'>; plaza?: UrbanRect;
    minZ?: number; maxZ?: number;
    spawns: readonly Pick<UrbanRect, 'x' | 'z'>[]; ground?: (x: number, z: number) => number;
  }) {
  const props: StreetProp[] = [];
  const occupied = existing.map(streetFootprint);
  const clearLanes: UrbanRect[] = [];
  const roads = layout.roads.filter(road => road.x >= start && road.x < end && road.z >= minZ && road.z < maxZ);
  const crossings = junctions(layout.roads).filter(p => p.x > start - 16 && p.x < end + 16);
  const nearJunction = (x: number, z: number, margin = 0) =>
    crossings.some(p => Math.hypot(p.x - x, p.z - z) < p.radius + margin);
  const approach = roads.filter(r => r.main).sort((a, b) => roadDistance(a, point.x, point.z) - roadDistance(b, point.x, point.z))[0];
  const marketSide = random() < .5 ? -1 : 1;
  const entrances = (patch.architecture ?? []).flatMap(b => b.doorways.filter(d => Math.abs(d.y - b.y) < .1)).map(e => ({
    x: e.x + e.dx * 1.8, z: e.z + e.dz * 1.8, w: e.dx ? 5 : 3.6, d: e.dz ? 5 : 3.6,
  }));
  const keepClear = [...patch.buildings, ...entrances];
  const buildingsIndex = rectIndex(patch.buildings);
  const entrancesIndex = rectIndex(entrances);
  const occupiedIndex = rectIndex(occupied);
  const roadIndex = rectIndex(layout.roads.map(road => {
    const radius = Math.hypot(road.w, road.d);
    return { x: road.x, z: road.z, w: radius, d: radius, road };
  }));
  const occupies = (rect: UrbanRect) => { occupied.push(rect); occupiedIndex.add(rect); };
  const protectedSpawns = layout.push ? spawns.slice(1) : spawns;
  const wallBounds = (wall: UrbanLayout['solids'][number]) =>
    ({ x: wall.x, z: wall.z, w: wall.width, d: wall.depth });
  const wallsIndex = rectIndex(patch.solids.filter(solid => !solid.visualOnly)
    .map(solid => ({ ...wallBounds(solid), solid })));
  const checkpointWalls = layout.push ? [] : layout.solids.filter(s => s.kind === 'fence' && s.height > 2).map(wallBounds);
  const groundWalls = rectIndex(layout.solids.filter(s => s.base === 0 && s.height > 2).map(wallBounds));
  const keepClearIndex = rectIndex(keepClear);
  const add = (kind: StreetProp['kind'], point: { x: number; z: number }, yaw: number,
    w: number, d: number, height: number, solid = false, y = 0) => {
    props.push({ ...point, kind, yaw, w, d, height, solid, y: ground(point.x, point.z) + y, variant: Math.floor(random() * 5) });
  };
  const place = (kind: StreetProp['kind'], p: { x: number; z: number }, yaw: number,
    w: number, d: number, height: number, solid = false, plazaEdge = false, wallSide = false) => {
    const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
    const footprint = { ...p, w: w * c + d * s, d: w * s + d * c };
    if (layout.plannedCampaign && solid && Math.min(p.x - start - footprint.w / 2, end - p.x - footprint.w / 2,
      p.z - minZ - footprint.d / 2, maxZ - p.z - footprint.d / 2) < 5.5) return false;
    if (((!wallSide || Boolean(layout.plannedGround && solid)) && nearJunction(p.x, p.z, Math.hypot(w, d) / 2))
      || buildingsIndex.some(footprint, wallSide ? .06 : .36)
      || entrancesIndex.some(footprint, .36)
      || occupiedIndex.some(footprint, .35)
      || clearLanes.some(lane => overlaps(lane, footprint, .08))
      || !plazaEdge && layout.plazas.some(rect => overlaps(rect, footprint, .65))
      || roadIndex.some(footprint, .2, ({ road }) => roadOverlapsRect(road, footprint, road.main ? .2 : .1))
      || checkpointWalls.some(wall => overlaps(wall, footprint, .36))
      || protectedSpawns.some(spawn => Math.hypot(spawn.x - p.x, spawn.z - p.z) < 13)) return false;
    add(kind, p, yaw, w, d, height, solid);
    occupies(footprint);
    return true;
  };
  const cable = (a: { x: number; z: number }, b: { x: number; z: number }) => {
    const span = Math.hypot(b.x - a.x, b.z - a.z);
    if (span < 3 || span > 55) return;
    add('cable', { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }, Math.atan2(a.z - b.z, b.x - a.x), span, .32, Math.min(1.25, span * .045), false, 6.05);
  };
  // These cover pieces may occupy only the edge of their own road.
  // Their bounds match the axis-aligned colliders used by the arena.
  const addRoadCover = (road: Road) => {
    const low = [
      { kind: 'masonry-stack', w: 2.05, d: .85, height: .89 },
      { kind: 'tire-barricade', w: 1.72, d: .72, height: .87 },
    ] as const;
    const wreck = { kind: 'wreck-shell', w: 4.15, d: 1.65, height: 1.3 } as const;
    const parked = (['car', 'hatchback', 'pickup', 'van', 'delivery-truck', 'bus'] as const).map(kind => {
      const [w, d, height] = streetAssetSizes[kind];
      return { kind, w, d, height };
    });
    const choices = road.main ? [wreck, ...parked, low[0], low[1]] : low;
    let side = random() < .5 ? -1 : 1;
    for (let along = -road.w / 2 + 12 + random() * 5; along < road.w / 2 - 11; along += 12 + random() * 9) {
      const asset = choices[Math.floor(random() * choices.length)];
      if (layout.plannedGround) {
        for (const flank of [side, -side]) {
          const p = roadPoint(road, along, flank * (road.d / 2 + asset.d / 2 + .8));
          if (place(asset.kind, p, road.angle ?? 0, asset.w, asset.d, asset.height, true)) { side = -flank; break; }
        }
        continue;
      }
      placement: for (const option of asset.d > 1.3 ? [asset, low[0]] : [asset])
        for (const flank of [side, -side]) {
        for (const inset of [.55, .36, .23, .12]) {
          const p = roadPoint(road, along, flank * (road.d / 2 + option.d / 2 - inset));
          const prop: StreetProp = { ...p, ...option, y: ground(p.x, p.z), yaw: (road.angle ?? 0) + (random() - .5) * .18,
            solid: true, variant: Math.floor(random() * 5), roadCover: true };
          const bounds = streetFootprint(prop);
          if (nearJunction(p.x, p.z, Math.hypot(bounds.w, bounds.d) / 2 + 2)
            || Math.abs(p.x - end) < 13 || Math.abs(p.x - start) < 13
            || spawns.some(s => Math.hypot(s.x - p.x, s.z - p.z) < 12)
            || checkpointWalls.some(wall => overlaps(wall, bounds, 1))
            || layout.plazas.some(plaza => overlaps(plaza, bounds, 1.3))
            || groundWalls.some(bounds, 1)
            || keepClearIndex.some(bounds, .8)
            || occupiedIndex.some(bounds, .75)
            || !roadOverlapsRect(road, bounds)
            || roadIndex.some(bounds, .22, ({ road: r }) => roadOverlapsRect(r === road ? pushRoadPassage(r) : r, bounds, .22))) continue;
          props.push(prop);
          occupies(bounds);
          side = -flank;
          break placement;
        }
      }
    }
  };
  const marketEnd = (approach?.w ?? 0) / 2 - 20;
  const marketStart = Math.max(-(approach?.w ?? 0) / 2 + 8, marketEnd - 48);
  for (let along = marketStart; approach && along < marketEnd; along += 3.2 + random() * 2.7) {
    for (const offset of [1.75, 2.4, 3.2]) {
      const p = roadPoint(approach, along, marketSide * (approach.d / 2 + offset + random() * .4));
      if (place('market-stand', p, (approach.angle ?? 0) + (random() - .5) * .16, 2.45, 1.25, 2.2, false, true)) break;
    }
  }
  for (const road of roads) addRoadCover(road);
  for (const road of roads) {
    const yaw = road.angle ?? 0;
    let previousPole: { x: number; z: number } | undefined;
    const spacing = road.main ? 8 : 6;
    for (let along = -road.w / 2 + 12; along < road.w / 2 - 10; along += spacing) {
      const station = Math.round((along + road.w / 2 - 12) / spacing);
      const center = roadPoint(road, along);
      if (Math.hypot(center.x - point.x, center.z - point.z) < 26) continue;
      const edge = road.d / 2;
      for (const side of [-1, 1]) {
        const shoulder = roadPoint(road, along, side * (edge + .72));
        if (nearJunction(shoulder.x, shoulder.z, 3.5)
          || roadIndex.some({ ...shoulder, w: 0, d: 0 }, 3, ({ road: other }) =>
            other !== road && roadDistance(other, shoulder.x, shoulder.z) < 3)) continue;
        if (road.main && !buildingsIndex.some(streetFootprint({ ...shoulder, yaw, w: 7, d: .22 }), .24))
          add('curb', shoulder, yaw, 7, .22, .15);
      }
      if (station % 4 !== 0) continue;
      const pole = roadPoint(road, along, edge + 1.9);
      if (!place('utility-pole', pole, yaw, .28, .28, 6.4)) continue;
      if (previousPole) cable(previousPole, pole);
      previousPole = pole;
      if (station % 8 === 0) {
        const opposite = roadPoint(road, along + 2.2, -edge - 1.9);
        if (place('utility-pole', opposite, yaw, .28, .28, 6.4)) cable(pole, opposite);
      }
    }
  }
  props.push(...alleyVehicles({ ...layout, buildings: patch.buildings },
    [...keepClear, ...occupied, ...checkpointWalls, ...protectedSpawns.map(p => ({ ...p, w: 18, d: 18 }))],
    random, ground, (car, lane) => { occupies(car); clearLanes.push(lane); }));
  const clusters: readonly (readonly StreetAsset[])[] = [
    ['water-drums', 'bicycle', 'jars', 'potted-plants'],
    ['wheelie-bin', 'bagged-rubbish', 'scattered-litter'],
    ['repair-pile', 'scooter', 'pallet-stack'],
    ['covered-storage', 'packing-boxes', 'cart'],
    ['old-chairs', 'potted-plants', 'jars'],
    ['rubble-pile', 'masonry-stack', 'pallet-stack', 'scattered-litter'],
    ['planter', 'produce-crates', 'packing-boxes'],
    ['discarded-furniture', 'bagged-rubbish', 'weeds'],
  ];
  for (const building of patch.buildings) {
    const faces = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    for (const [nx, nz] of faces) {
      const across = (nx ? building.w : building.d) / 2;
      const faceLength = nx ? building.d : building.w;
      const anchor = { x: building.x + nx * across, z: building.z + nz * across };
      const at = (along: number, depth = 0) => ({
        x: anchor.x - nz * along + nx * depth, z: anchor.z + nx * along + nz * depth,
      });
      const wallCheck = { ...at(.01, .31), w: .15, d: .15 };
      if (buildingsIndex.some(wallCheck, 0, other => other !== building && overlaps(other, wallCheck))) continue;
      const acrossAlley = { ...at(0, 2.8), w: nx ? 5 : faceLength - .5, d: nz ? 5 : faceLength - .5 };
      const alley = buildingsIndex.some(acrossAlley, 0, other => other !== building && overlaps(other, acrossAlley));
      const group = clusters[Math.floor(random() * clusters.length)];
      const yaw = Math.atan2(nx, nz);
      const sign = random() < .5 ? -1 : 1;
      const slots = [sign * .32, -sign * .29, sign * .125, -sign * .13, -sign * .39, sign * .4];
      const stack = random() < .42 ? 'tall-crate-stack' : 'low-crate-stack';
      const target = layout.plannedGround ? 1 + Number(alley || random() < .42) : 2 + Number(random() < (alley ? .45 : .23));
      const candidates: StreetAsset[] = random() < .48
        ? [stack, ...group, 'water-drums', 'packing-boxes']
        : [...group, 'water-drums', 'packing-boxes', stack];
      if (!alley && layout.plannedGround && random() < .12) candidates.unshift('yard-wall');
      if (alley && random() < .24) candidates.unshift('bulky-storage');
      let placed = 0;
      for (const kind of candidates) {
        if (placed >= target) break;
        const [w, d, height] = streetAssetSizes[kind];
        if (alley && d > .75 && kind !== 'bulky-storage') continue;
        const turn = (random() - .5) * (alley ? .10 : kind === 'bicycle' || kind === 'scooter' ? .18 : .38);
        const width = w * Math.cos(turn) + d * Math.abs(Math.sin(turn));
        const depth = d * Math.cos(turn) + w * Math.abs(Math.sin(turn));
        const solid = kind === 'rubble-pile' || kind === 'masonry-stack' || kind === 'planter' || kind === 'yard-wall';
        for (const slot of slots) {
          const along = faceLength * slot + (random() - .5) * .35;
          if (Math.abs(along) + width / 2 > faceLength / 2 - .26) continue;
          const p = at(along, depth / 2 + .23);
          const lane = kind === 'bulky-storage'
            ? { ...at(along, depth + 1.08), w: nx ? 1.65 : width, d: nz ? 1.65 : width } : undefined;
          if (lane && (buildingsIndex.some(lane, .19) || occupiedIndex.some(lane, .08))) continue;
          if (place(kind, p, yaw + turn, w, d, height, solid, false, true)) {
            if (lane) clearLanes.push(lane);
            placed++;
            break;
          }
        }
      }
      if (!placed) continue;
      if (random() < .42) {
        const kind = (['ac-unit', 'meter-pipes', 'wall-laundry'] as const)[Math.floor(random() * 3)];
        const [w, d, h] = streetAssetSizes[kind];
        const level = kind === 'meter-pipes' ? .16 : kind === 'ac-unit' ? 1.95 : 2.38;
        const y = ground(anchor.x, anchor.z) + level;
        const touchesWall = wallsIndex.some({ ...anchor, w, d: w }, .5, ({ solid }) => {
          if (solid.visualOnly || solid.base === undefined || solid.base > y || solid.base + solid.height < y + h) return false;
          return [-1, 1].every(end =>
            Math.abs(solid.x - (anchor.x - nx * .14 - nz * w * end / 2)) <= solid.width / 2 + .02
            && Math.abs(solid.z - (anchor.z - nz * .14 + nx * w * end / 2)) <= solid.depth / 2 + .02);
        });
        if (touchesWall) add(kind, { x: anchor.x + nx * d / 2, z: anchor.z + nz * d / 2 }, yaw, w, d, h, false, level);
      }
    }
  }
  if (plaza) for (const side of [-1, 1]) for (const end of [-1, 1]) {
    const corner = { x: plaza.x + end * (plaza.w / 2 - 2), z: plaza.z + side * (plaza.d / 2 - 2.5) };
    if (place('yard-wall', corner, 0, 4.8, .42, .94, true, true)) {
      place('stall', { x: corner.x, z: corner.z + side * 1.65 }, side > 0 ? Math.PI : 0, 2.9, 1.85, 2.3, false, true);
    }
  }
  return props;
}
