import { Vector3 } from 'three';
import type { Arena } from './arena';
import type { BandageKit } from './bandage-kit';
import type { BattlefieldAuthorityFrame } from './battlefield-authority-frame';
import type { RangeCombat } from './combat';
import type { DefenseRound } from './defense';
import type { Grapple } from './grapple';
import type { Player } from './player';
import type { PushMortar } from './push-mortar';
import type { Fleet } from './transport';

type Replica = { arena: Arena; combat: RangeCombat; player: Player; fleet: Fleet; kit: BandageKit; grapple: Grapple;
  mortar?: PushMortar; defense?: DefenseRound };

export function applyBattlefieldAuthority(frame: BattlefieldAuthorityFrame, view: Replica, keepLocalLook: boolean) {
  const { arena, combat, player, fleet, kit, grapple, mortar, defense } = view;
  combat.time = frame.time;
  combat.environmentTime = frame.environment;
  Object.assign(arena.position, frame.position);
  if (arena.spawn.x !== frame.spawn.x || arena.spawn.y !== frame.spawn.y || arena.spawn.z !== frame.spawn.z) arena.setSpawn(frame.spawn);
  player.readAuthorityPose(frame.player, keepLocalLook);
  combat.readAuthorityWeapon(frame);
  Object.assign(combat.health, frame.health);
  combat.shotUntil = frame.shotUntil;
  combat.hitUntil = frame.hitUntil;
  combat.damageUntil = frame.damageUntil;
  combat.hit = frame.hit;
  combat.impactUntil = frame.impactUntil;
  combat.impact = frame.impact ? (combat.impact ?? new Vector3()).copy(frame.impact) : null;
  combat.readAuthorityBots(frame);
  combat.readAuthorityMark(frame.mark);
  Object.assign(combat.score.friendly, frame.score.friendly);
  Object.assign(combat.score.hostile, frame.score.hostile);
  combat.killFeed.splice(0, combat.killFeed.length, ...frame.killFeed);
  const sameCorpse = (corpse: typeof combat.corpses[number], index: number) => {
    const next = frame.corpses[index];
    return next && corpse.x === next.x && corpse.y === next.y && corpse.z === next.z
      && corpse.yaw === next.yaw && corpse.team === next.team && corpse.weapon === next.weapon
      && corpse.faceUp === next.faceUp && corpse.player === next.player;
  };
  if (combat.corpses.every(sameCorpse)) combat.corpses.push(...frame.corpses.slice(combat.corpses.length));
  else combat.corpses = frame.corpses;
  kit.readAuthority(frame.bandage, combat.time);
  grapple.readAuthorityVisuals(frame.grapple);

  if (frame.round && combat.checkpoint) Object.assign(combat.checkpoint, frame.round);
  if (frame.push && combat.pushRound) {
    const { loaded: _loaded, preparing: _preparing, secured, ...state } = frame.push;
    Object.assign(combat.pushRound, state);
    const display = combat.pushRound.secured;
    display.splice(0, display.length, ...secured);
  }
  if (frame.defense) defense?.readAuthorityVisuals(frame.defense);
  if (frame.mortar) mortar?.readFrame(frame.mortar, combat.time, () => {});
  if (mortar) while (mortar.shells.length && mortar.shells[0].lands <= combat.time) mortar.shells.shift();

  for (const [index, source] of frame.projectiles.entries()) {
    const target = combat.projectiles[index] ??= { id: source.id, stoppedAt: null, position: new Vector3(),
      previous: new Vector3(), start: new Vector3(), direction: new Vector3(), remaining: 0, traveled: 0, passedPlayer: false, enemy: false };
    target.id = source.id; target.stoppedAt = source.stoppedAt;
    target.position.copy(source.position); target.previous.copy(source.previous);
    target.start.copy(source.start); target.direction.copy(source.direction);
  }
  combat.projectiles.length = frame.projectiles.length;
  for (const [index, source] of frame.grenades.entries()) {
    const target = combat.grenades[index] ??= { position: new Vector3(), previous: new Vector3(), velocity: new Vector3(), explodeAt: 0 };
    target.position.copy(source.position); target.previous.copy(source.previous);
  }
  combat.grenades.length = frame.grenades.length;
  for (const [index, source] of frame.blasts.entries()) {
    const target = combat.blasts[index] ??= { position: new Vector3(), until: 0 };
    target.position.copy(source.position); target.until = source.until;
  }
  combat.blasts.length = frame.blasts.length;
  for (const [index, source] of frame.smoke.entries()) {
    const target = combat.rocketSmoke[index] ??= { position: new Vector3(), born: 0 };
    target.position.copy(source.position); target.born = source.born;
  }
  combat.rocketSmoke.length = frame.smoke.length;

  const old = new Map(fleet.vehicles.map(vehicle => [vehicle.authorityId, vehicle]));
  for (const { id } of frame.vehicles) old.delete(id);
  for (const vehicle of old.values()) fleet.remove(vehicle);
  const byId = new Map(fleet.vehicles.map(vehicle => [vehicle.authorityId, vehicle]));
  arena.beginSimulationStep();
  try {
    for (const state of frame.vehicles) {
      const { id, kind, manualOnly, crew, targets: _targets, escort: _escort, test: _test, defense: _defense, ...pose } = state;
      const target = byId.get(id) ?? fleet.add(kind, pose.x, pose.z, pose.yaw, manualOnly, id);
      if (target.x !== pose.x || target.z !== pose.z || target.yaw !== pose.yaw) target.collider.place(pose.x, pose.z, pose.yaw);
      if (keepLocalLook && target.occupied && pose.occupied) {
        pose.cameraYaw = target.cameraYaw;
        pose.cameraPitch = target.cameraPitch;
      }
      Object.assign(target, pose);
      for (const [index, gun] of crew.entries()) Object.assign(target.crew[index], gun);
    }
  } finally { arena.finishSimulationStep(); }
  combat.setPlayerVehicle(fleet.occupied);
}
