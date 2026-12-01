import { EncounterRound } from './checkpoint';
import type { BattlefieldAuthority } from './battlefield-authority';

export const authorityBotStride = 34;
type Point = { x: number; y: number; z: number };
const point = ({ x, y, z }: Point) => ({ x, y, z });

export function packBattlefieldFrame(world: BattlefieldAuthority, buffer: ArrayBuffer, lastInput: number, backlog: number, cpuMs: number) {
  const { arena, combat, fleet, player, kit, tick, chunk, respawnTick, simulation } = world;
  const round = combat.checkpoint, push = combat.pushRound;
  const rifle = combat.rifle;
  const actors = combat.targets.filter(bot => !bot.cqb.retreatExited);
  const needed = actors.length * authorityBotStride * Float64Array.BYTES_PER_ELEMENT;
  if (buffer.byteLength < needed) buffer = new ArrayBuffer(Math.max(needed, buffer.byteLength * 2));
  const poses = new Float64Array(buffer);
  const bots = actors.map((bot, index) => {
    const { cqb, previous: a, next: b } = bot;
    poses.set([bot.x, bot.y, bot.z, bot.yaw, bot.gait, bot.poseAt, bot.poseInterval,
      a.x, a.y, a.z, a.yaw, a.gait, a.stride, b.x, b.y, b.z, b.yaw, b.gait, b.stride,
      cqb.aimPose, cqb.crouch, cqb.sprint, cqb.divePose, cqb.slidePose, cqb.seated,
      bot.health.hp, bot.shotUntil, bot.flashUntil, bot.spottedUntil, bot.rifle.recoil, bot.rifle.recoilYaw,
      cqb.backPose, cqb.coverRestYaw, cqb.coverRestHeight], index * authorityBotStride);
    const cover = cqb.state !== 'cover' ? cqb.cover : undefined;
    const shelter = cover && { height: cover.height, backYaw: cover.backYaw, leanRoom: cover.leanRoom };
    return { id: bot.botId, team: cqb.team, squad: cqb.squadId, role: cqb.role, leader: cqb.isLeader, guard: cqb.pushGuard,
      weapon: bot.rifle.id, moving: bot.moving, mortar: bot.mortarServing, reload: bot.rifle.reloadAnimation(), shelter };
  });
  const sprite = (effect: { position: Point; previous: Point }) => ({ position: point(effect.position), previous: point(effect.previous) });
  return {
    tick, lastInput, backlog, cpuMs, buffer, bots, chunk, respawnTick, newTime: performance.timeOrigin + performance.now(),
    groundBotHz: simulation.groundBotHz, groundBotSteps: simulation.botSteps,
    time: combat.time, environment: combat.environmentTime, position: point(arena.position), spawn: point(arena.spawn),
    player: player.authorityPose(),
    flight: world.flight?.snapshot(),
    flightExit: world.flightExit,
    airPatrol: world.flight ? undefined : world.airPatrol?.snapshot(),
    flightAmmo: world.flightAmmo,
    airCooldown: world.airPatrol?.remaining(combat.time) ?? 0,
    health: { hp: combat.health.hp, shield: combat.health.shield },
    weapon: { slot: combat.activeSlot, id: rifle.id, ammo: rifle.ammo, reload: rifle.reloadAnimation(), spread: rifle.spread,
      recoil: rifle.recoil, recoilYaw: rifle.recoilYaw, automatic: rifle.automatic, emptyClick: rifle.emptyClick },
    shotUntil: combat.shotUntil, hitUntil: combat.hitUntil, damageUntil: combat.damageUntil, hit: combat.hit,
    impactUntil: combat.impactUntil, impact: combat.impact && point(combat.impact), ...combat.authorityWeaponState(),
    bandage: { count: kit.count, use: kit.use, recharge: kit.rechargeIn(combat.time) }, grapple: world.grapple.authorityVisuals(),
    round: round && { index: round.index, phase: round.phase, failed: round.failed, progress: round.progress, timeLeft: round.timeLeft,
      ...(round instanceof EncounterRound ? { friendly: round.friendly, hostile: round.hostile, outcome: round.outcome } : {}) },
    push: push && { won: push.won, absent: push.absent, stageSecured: push.stageSecured, supply: push.supply,
      secured: push.secured, loaded: arena.layout.push!.loaded, preparing: world.preparingDistrict },
    campaignWon: world.campaign?.won,
    network: world.match?.outgoing(),
    score: combat.score, killFeed: combat.killFeed, corpses: combat.corpses, mark: combat.authorityMark(),
    mortar: world.mortar?.frame(combat.time),
    projectiles: combat.projectiles.map(value => ({ ...sprite(value), id: value.id, stoppedAt: value.stoppedAt,
      start: point(value.start), direction: point(value.direction) })),
    grenades: combat.grenades.map(sprite),
    blasts: combat.blasts.map(value => ({ position: point(value.position), until: value.until })),
    smoke: combat.rocketSmoke.map(value => ({ position: point(value.position), born: value.born })),
    vehicles: fleet.vehicles.map(vehicle => ({ id: vehicle.authorityId, kind: vehicle.kind, manualOnly: vehicle.manualOnly,
      escort: simulation.escort?.vehicle === vehicle, test: world.testCrew?.vehicle === vehicle,
      targets: world.crewTargets(vehicle),
      x: vehicle.x, z: vehicle.z, yaw: vehicle.yaw, previous: vehicle.previous, occupied: vehicle.occupied,
      hp: vehicle.hp, speed: vehicle.speed, gear: vehicle.gear, cameraYaw: vehicle.cameraYaw, cameraPitch: vehicle.cameraPitch,
      gunnery: vehicle.gunnery, selectedGun: vehicle.selectedGun, scopePower: vehicle.scopePower, exitBlocked: vehicle.exitBlocked,
      turretMotion: vehicle.turretMotion, crew: vehicle.crew })),
  };
}

export type BattlefieldAuthorityFrame = ReturnType<typeof packBattlefieldFrame>;
