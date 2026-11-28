import type { UrbanLayout, UrbanRect } from './cqb';
import { roadDistance, roadPoint, roadOverlapsRect, type Road } from './roads';
import { overlaps, streetFootprint, type StreetProp } from './street-layout';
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
    start: number; end: number; point: Pick<UrbanRect, 'x' | 'z'>; plaza: UrbanRect;
    minZ?: number; maxZ?: number;
    spawns: readonly Pick<UrbanRect, 'x' | 'z'>[]; ground?: (x: number, z: number) => number;
  }) {
  const props: StreetProp[] = [];
  const occupied = existing.map(streetFootprint);
  const roads = layout.roads.filter(road => road.x >= start && road.x < end && road.z >= minZ && road.z < maxZ);
  const crossings = junctions(layout.roads).filter(p => p.x > start - 16 && p.x < end + 16);
  const nearJunction = (x: number, z: number, margin = 0) =>
    crossings.some(p => Math.hypot(p.x - x, p.z - z) < p.radius + margin);
  const approach = roads.filter(r => r.main).sort((a, b) => roadDistance(a, point.x, point.z) - roadDistance(b, point.x, point.z))[0];
  const marketSide = random() < .5 ? -1 : 1;
  const entrances = (patch.architecture ?? []).filter(b => b.access !== 'closed').map(({ entrance: e }) => ({
    x: e.x + e.dx * 1.8, z: e.z + e.dz * 1.8, w: e.dx ? 5 : 3.6, d: e.dz ? 5 : 3.6,
  }));
  const keepClear = [...patch.buildings, ...entrances];
  const protectedSpawns = layout.push ? spawns.slice(1) : spawns;
  const wallBounds = (wall: UrbanLayout['solids'][number]) =>
    ({ x: wall.x, z: wall.z, w: wall.width, d: wall.depth });
  const checkpointWalls = layout.push ? [] : layout.solids.filter(s => s.kind === 'fence' && s.height > 2).map(wallBounds);
  const groundWalls = layout.solids.filter(s => s.base === 0 && s.height > 2).map(wallBounds);
  const add = (kind: StreetProp['kind'], point: { x: number; z: number }, yaw: number,
    w: number, d: number, height: number, solid = false, y = 0) => {
    props.push({ ...point, kind, yaw, w, d, height, solid, y: ground(point.x, point.z) + y, variant: Math.floor(random() * 5) });
  };
  const place = (kind: StreetProp['kind'], p: { x: number; z: number }, yaw: number,
    w: number, d: number, height: number, solid = false, plazaEdge = false, adjoining?: { x: number; z: number }) => {
    const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
    const footprint = { ...p, w: w * c + d * s, d: w * s + d * c };
    if (nearJunction(p.x, p.z, Math.hypot(w, d) / 2)
      || keepClear.some(rect => overlaps(rect, footprint, .36))
      || occupied.some(rect => (!adjoining || rect.x !== adjoining.x || rect.z !== adjoining.z) && overlaps(rect, footprint, .35))
      || !plazaEdge && layout.plazas.some(rect => overlaps(rect, footprint, .65))
      || layout.roads.some(road => roadOverlapsRect(road, footprint, road.main ? .2 : .1))
      || checkpointWalls.some(wall => overlaps(wall, footprint, .36))
      || protectedSpawns.some(spawn => Math.hypot(spawn.x - p.x, spawn.z - p.z) < 13)) return false;
    add(kind, p, yaw, w, d, height, solid);
    occupied.push(footprint);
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
    const choices = road.main ? [wreck, low[0], low[1]] : low;
    let side = random() < .5 ? -1 : 1;
    for (let along = -road.w / 2 + 12 + random() * 5; along < road.w / 2 - 11; along += 12 + random() * 9) {
      const asset = choices[Math.floor(random() * choices.length)];
      placement: for (const option of asset === wreck ? [asset, low[0]] : [asset])
        for (const flank of [side, -side]) {
        for (const inset of [.55, .36, .23, .12]) {
          const p = roadPoint(road, along, flank * (road.d / 2 + option.d / 2 - inset));
          const prop: StreetProp = { ...p, ...option, y: ground(p.x, p.z), yaw: (road.angle ?? 0) + (random() - .5) * .13,
            solid: true, variant: Math.floor(random() * 5), roadCover: true };
          const bounds = streetFootprint(prop);
          if (nearJunction(p.x, p.z, Math.hypot(bounds.w, bounds.d) / 2 + 2)
            || Math.abs(p.x - end) < 13 || Math.abs(p.x - start) < 13
            || spawns.some(s => Math.hypot(s.x - p.x, s.z - p.z) < 12)
            || checkpointWalls.some(wall => overlaps(wall, bounds, 1))
            || layout.plazas.some(plaza => overlaps(plaza, bounds, 1.3))
            || groundWalls.some(wall => overlaps(wall, bounds, 1))
            || keepClear.some(rect => overlaps(rect, bounds, .8))
            || occupied.some(rect => overlaps(rect, bounds, .75))
            || !roadOverlapsRect(road, bounds)
            || layout.roads.some(r => roadOverlapsRect(r === road ? pushRoadPassage(r) : r, bounds, .22))) continue;
          props.push(prop);
          occupied.push(bounds);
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
    if (!road.main && road.d < 3) {
      let station = 0;
      for (let along = -road.w / 2 + 9; along < road.w / 2 - 8; along += 1.18, station++) {
        for (const side of [-1, 1]) {
          if ((station + (side > 0 ? 4 : 0)) % 12 >= 10) continue;
          const edge = roadPoint(road, along, side * (road.d / 2 + .7));
          place('yard-wall', edge, yaw, 1.12, .34, 2.25, true);
        }
      }
    }
    const spacing = road.main ? 8 : 6;
    for (let along = -road.w / 2 + 12; along < road.w / 2 - 10; along += spacing) {
      const station = Math.round((along + road.w / 2 - 12) / spacing);
      const center = roadPoint(road, along);
      if (Math.hypot(center.x - point.x, center.z - point.z) < 26) continue;
      const edge = road.d / 2;
      for (const side of [-1, 1]) {
        const shoulder = roadPoint(road, along, side * (edge + .72));
        if (nearJunction(shoulder.x, shoulder.z, 3.5)
          || roads.some(other => other !== road && roadDistance(other, shoulder.x, shoulder.z) < 3)) continue;
        if (road.main) add('curb', shoulder, yaw, 7, .22, .15);
        const frontage = edge + (road.main ? 1.8 : .95);
        if ((station + (side > 0 ? 1 : 0)) % 3 !== 2) {
          const wall = roadPoint(road, along, side * frontage);
          const wallWidth = road.main ? 5.2 : 3.3;
          if (place('yard-wall', wall, yaw, wallWidth, .42, 1.85, true) && station % 3 !== 2)
            place('yard-gate', roadPoint(road, along + wallWidth / 2 + 1.27, side * frontage), yaw, 2.6, .35, 1.85, true, false, wall);
        }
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
  type ClusterProp = readonly [StreetProp['kind'], number, number, number, boolean?];
  const clusters: readonly (readonly ClusterProp[])[] = [
    [['jars', 1.6, .85, .9], ['bicycle', 1.8, .55, .95], ['weeds', .65, .4, .35]],
    [['trash-pile', 3.4, 1.1, .75], ['discarded-furniture', 2.25, .9, .8], ['weeds', .65, .4, .35]],
    [['repair-pile', 2.25, .9, .75], ['bicycle', 1.8, .55, .95], ['produce-crates', 2.25, .9, .66]],
    [['rubble-pile', 2.25, 1.2, .72, true], ['debris', 1.55, 1.35, .42], ['weeds', .65, .4, .35]],
    [['planter', 2.25, .9, .82, true], ['produce-crates', 2.25, .9, .66]],
  ];
  const usedAnchors: { x: number; z: number }[] = [];
  for (const building of patch.buildings) {
    if (random() > .78) continue;
    const faces = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    const start = Math.floor(random() * faces.length);
    for (let face = 0; face < faces.length; face++) {
      const [nx, nz] = faces[(start + face) % faces.length];
      const across = (nx ? building.w : building.d) / 2 + 1.35;
      const along = (random() - .5) * 6.5;
      const anchor = { x: building.x + nx * across - nz * along, z: building.z + nz * across + nx * along };
      if (usedAnchors.some(p => Math.hypot(p.x - anchor.x, p.z - anchor.z) < 5.8)
        || !roads.some(road => roadDistance(road, anchor.x, anchor.z) < 10.5)) continue;
      const group = clusters[Math.floor(random() * clusters.length)];
      const yaw = Math.atan2(nx, nz);
      const [kind, w, d, h, solid] = group[0];
      if (!place(kind, anchor, yaw + (random() - .5) * .3, w, d, h, solid)) continue;
      usedAnchors.push(anchor);
      const side = random() < .5 ? -1 : 1;
      for (const [i, [detail, width, depth, height, collides]] of group.slice(1).entries()) {
        const offset = side * ((w + width) / 2 + .48 + random() * .55 + i * 1.7);
        const p = { x: anchor.x - nz * offset + nx * .17, z: anchor.z + nx * offset + nz * .17 };
        place(detail, p, yaw + (random() - .5) * .65, width, depth, height, collides);
      }
      break;
    }
  }
  for (const side of [-1, 1]) for (const end of [-1, 1]) {
    const corner = { x: plaza.x + end * (plaza.w / 2 - 2), z: plaza.z + side * (plaza.d / 2 - 2.5) };
    if (place('yard-wall', corner, 0, 4.8, .42, .94, true, true)) {
      place('stall', { x: corner.x, z: corner.z + side * 1.65 }, side > 0 ? Math.PI : 0, 2.9, 1.85, 2.3, false, true);
    }
  }
  return props;
}
