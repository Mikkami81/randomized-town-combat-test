import type { Arena } from './arena';
import type { UrbanLayout } from './cqb';
import type { RangeCombat } from './combat';
import { pushDistrictDistance, pushRules } from './push';
import type { Fleet } from './transport';

type District = { patch: UrbanLayout; collision: ReturnType<Arena['prepareScenery']> };

export function preparePushDistrictNavigation(arena: Arena, combat: RangeCombat, districts: readonly District[]) {
  if (districts.length === 0) {
    // Fixed maps already have the required collision and cover indexed.
    combat.prepareNavigation(arena, true, Boolean(arena.layout.plannedGround?.fixedRegion));
    return;
  }
  const { layout } = arena;
  const architecture = [...(layout.architecture ?? []), ...districts.flatMap(({ patch }) => patch.architecture ?? [])];
  const navigationLayout: UrbanLayout = { ...layout,
    stairs: [...layout.stairs, ...districts.flatMap(({ patch }) => patch.stairs)],
    buildings: [...layout.buildings, ...districts.flatMap(({ patch }) => patch.buildings)],
    architecture,
  };
  const blocks = [...layout.blocks, ...districts.flatMap(({ patch }) => patch.blocks)];
  try {
    for (const { collision } of districts) collision.activate();
    arena.withPreparedPushNavigation(blocks, architecture.flatMap(building => building.doorways),
      () => combat.prepareNavigation({ ...arena, layout: navigationLayout }, true));
  } finally {
    for (const { collision } of districts) collision.deactivate();
    arena.syncPreparedScenery();
  }
}

export function nextPushDistrictToLoad(arena: Arena, combat: RangeCombat, fleet: Fleet, observer?: { x: number; z: number }) {
  const round = combat.pushRound, data = arena.layout.push;
  if (!round || !data) return;
  const positions = [arena.position, ...combat.remotePlayers, ...fleet.vehicles.filter(vehicle => !vehicle.destroyed),
    ...combat.targets.filter(bot => bot.health.hp > 0 && bot.moving)];
  if (observer) positions.push({ ...observer, y: 0 });
  const candidates = data.entries.map((_, index) => ({ index, distance: Math.min(...positions.map(p => pushDistrictDistance(index, p))) }))
    .filter(({ index }) => !data.loaded.includes(index))
    .sort((a, b) => a.distance - b.distance);
  return (candidates.find(({ index }) => index === round.index)
    ?? candidates.find(({ distance }) => distance <= pushRules.preload)
    ?? candidates.find(({ index }) => round.stageSecured && index === round.index + 1))?.index;
}

export function advancePushDistrict(arena: Arena, combat: RangeCombat, alive: boolean) {
  const round = combat.pushRound, data = arena.layout.push;
  if (!round || !data || !((alive && round.advance(arena.position, arena.layout))
    || combat.remotePlayers.some(peer => round.advance(peer, arena.layout)))) return;
  arena.setSpawn(data.entries[round.index]);
  combat.supplyPush(arena, alive && combat.health.hp > 0);
  combat.seedPushStage(arena);
  combat.refreshNavigation(arena);
  return round.index;
}
