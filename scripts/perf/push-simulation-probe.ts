import { Vector3 } from 'three';
import type { Arena } from '../../src/arena';
import type { RangeCombat } from '../../src/combat';
import { controls, type Loadout } from '../../src/config';
import type { Settings } from '../../src/settings';
import type { Fleet } from '../../src/transport';
import type { PushMortar } from '../../src/push-mortar';
import { poseByteLength, poseStride, protocolVersion, type SimulationEvent,
  type Snapshot, type WorkerRequest, type WorkerResponse } from './push-simulation-protocol';

type Request = WorkerRequest extends infer T ? T extends WorkerRequest ? Omit<T, 'version'> : never : never;

export async function createPushSimulationProbe(settings: Settings, cleanup: (() => void)[],
  world = { seed: 'ab54f88f3fc96ee0', environmentTime: 224 }) {
  const worker = new Worker(new URL('./push-simulation-probe-worker.ts', import.meta.url), { type: 'module' });
  let closed = false;
  function stop() {
    if (closed) return;
    closed = true;
    pending = undefined;
    events.length = 0;
    worker.terminate();
  }
  cleanup.push(stop);
  const absoluteNow = () => performance.timeOrigin + performance.now();
  let pending: Snapshot | undefined;
  let receivedTick = -1;
  let eventSequence = 0;
  let sequence = 0;
  let failure: string | undefined;
  let started = false;
  let startAt: number | undefined;
  let firstTickMs: number | undefined;
  let maxAgeMs = 0;
  let maxBacklog = 0;
  const events: SimulationEvent[] = [];
  let latest: { ticks: number; sampleAt: number; userShots: number; [key: string]: unknown } | undefined;
  function send(message: Request, transfer: Transferable[] = []) {
    if (!closed) worker.postMessage({ version: protocolVersion, ...message }, transfer);
  }
  const recycle = (buffer: ArrayBuffer) => send({ kind: 'recycle', buffer }, [buffer]);
  await new Promise<void>((resolve, reject) => {
    const fail = (error: string) => {
      clearTimeout(timer);
      failure = error;
      stop();
      reject(Error(error));
    };
    const timer = setTimeout(() => fail('PUSH Worker initialization timed out'), 25000);
    worker.onerror = event => fail(event.message || 'PUSH Worker failed');
    worker.onmessageerror = () => fail('PUSH Worker message could not be decoded');
    worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      if (data.version !== protocolVersion) { fail('PUSH Worker protocol version mismatch'); return; }
      if (data.kind === 'ready') {
        if (receivedTick !== 0 || !pending) { fail('PUSH Worker sent ready before its initial snapshot'); return; }
        clearTimeout(timer);
        resolve();
      } else if (data.kind === 'error') {
        fail(data.error);
      } else if (data.kind === 'events') {
        for (const event of data.events) {
          if (event.sequence <= eventSequence) continue;
          if (event.sequence !== eventSequence + 1) { fail('PUSH Worker event sequence has a gap'); return; }
          eventSequence = event.sequence;
          events.push(event);
        }
      } else {
        if (data.buffer.byteLength !== poseByteLength || !Number.isSafeInteger(data.ticks)) {
          fail('PUSH Worker sent an invalid snapshot'); return;
        }
        if (data.ticks <= receivedTick) { recycle(data.buffer); return; }
        receivedTick = data.ticks;
        if (pending) recycle(pending.buffer);
        pending = data;
      }
    };
    send({ kind: 'init', settings, world });
  });
  return {
    start() {
      if (started) return;
      started = true;
      startAt = absoluteNow();
      send({ kind: 'start' });
    },
    pause() {
      started = false;
      send({ kind: 'pause' });
    },
    stop,
    setLoadout: (loadout: Loadout) => send({ kind: 'loadout', loadout }),
    reload: () => send({ kind: 'reload' }),
    input: (direction: string, yaw: number, pitch: number, fire: boolean, aim: boolean, keys?: string[],
      shot?: import('./push-simulation-protocol').SimulationInput['shot'], slot?: number) =>
      send({ kind: 'input', input: { sequence: ++sequence, sentAt: absoluteNow(), direction, yaw, pitch, fire, aim, keys, shot, slot } }),
    apply(arena: Arena, combat: RangeCombat, fleet: Fleet, mortar: PushMortar | undefined, onEvent: (event: SimulationEvent) => void) {
      if (failure) throw Error(failure);
      if (!pending) return;
      const since = absoluteNow();
      const { buffer, position, kind: _kind, projectiles, grenades, blasts, smoke, corpses, vehicles,
        mortar: mortarFrame, ...metrics } = pending;
      pending = undefined;
      const data = new Float64Array(buffer);
      if (combat.targets.length * poseStride !== data.length
        || combat.targets.some((bot, index) => bot.botId !== data[index * poseStride])) {
        failure = 'PUSH snapshot roster mismatch';
        stop();
        throw Error(failure);
      }
      combat.time = metrics.time;
      combat.environmentTime = world.environmentTime + metrics.time;
      Object.assign(arena.position, position);
      for (const [index, bot] of combat.targets.entries()) {
        const offset = index * poseStride;
        bot.x = data[offset + 1]; bot.y = data[offset + 2]; bot.z = data[offset + 3];
        bot.poseAt = data[offset + 4]; bot.poseInterval = data[offset + 5];
        for (const [pose, at] of [[bot.previous, offset + 6], [bot.next, offset + 12]] as const) {
          pose.x = data[at]; pose.y = data[at + 1]; pose.z = data[at + 2];
          pose.yaw = data[at + 3]; pose.gait = data[at + 4]; pose.stride = data[at + 5];
        }
        bot.cqb.aimPose = data[offset + 18]; bot.cqb.crouch = data[offset + 19];
        bot.cqb.sprint = data[offset + 20]; bot.cqb.divePose = data[offset + 21];
        bot.cqb.seated = data[offset + 22]; bot.cqb.slidePose = data[offset + 23];
        bot.shotUntil = data[offset + 24]; bot.spottedUntil = data[offset + 25];
      }
      combat.health.hp = metrics.hp;
      combat.health.shield = metrics.shield;
      combat.shotUntil = metrics.shotUntil;
      if (combat.rifle.id === metrics.weapon) {
        combat.rifle.ammo = metrics.ammo;
        combat.rifle.reloadAt = metrics.reloadAt;
      }
      for (const [index, p] of projectiles.entries()) {
        const projectile = combat.projectiles[index] ??= {
          id: p.id, stoppedAt: null, start: new Vector3(), direction: new Vector3(),
          position: new Vector3(), previous: new Vector3(), remaining: 0, enemy: false, passedPlayer: false, traveled: 0,
        };
        projectile.id = p.id;
        projectile.stoppedAt = p.stoppedAt;
        projectile.start.copy(p.start);
        projectile.position.copy(p.position);
        projectile.previous.copy(p.previous);
        projectile.direction.copy(p.direction);
      }
      combat.projectiles.length = projectiles.length;
      for (const [index, g] of grenades.entries()) {
        const grenade = combat.grenades[index] ??= {
          position: new Vector3(), previous: new Vector3(), velocity: new Vector3(), explodeAt: Infinity,
        };
        grenade.position.copy(g.position);
        grenade.previous.copy(g.previous);
      }
      combat.grenades.length = grenades.length;
      for (const [index, b] of blasts.entries()) {
        const blast = combat.blasts[index] ??= { position: new Vector3(), until: 0 };
        blast.position.copy(b.position);
        blast.until = b.until;
      }
      combat.blasts.length = blasts.length;
      for (const [index, s] of smoke.entries()) {
        const puff = combat.rocketSmoke[index] ??= { position: new Vector3(), born: 0 };
        puff.position.copy(s.position);
        puff.born = s.born;
      }
      combat.rocketSmoke.length = smoke.length;
      if (corpses.length !== combat.corpses.length) combat.corpses = corpses;
      for (const [index, v] of vehicles.entries()) {
        const vehicle = fleet.vehicles[index];
        if (vehicle?.kind !== v.kind) continue;
        const { crew, ...pose } = v;
        Object.assign(vehicle, pose);
        for (const [gun, state] of crew.entries()) if (vehicle.crew[gun]) Object.assign(vehicle.crew[gun], state);
      }
      if (mortarFrame) mortar?.readFrame(mortarFrame, combat.time, () => {});
      if (mortar) {
        while (mortar.shells.length && mortar.shells[0].lands <= combat.time) mortar.shells.shift();
      }
      const consumed = events.findIndex(event => event.tick > metrics.ticks);
      for (const event of events.splice(0, consumed < 0 ? events.length : consumed)) onEvent(event);
      recycle(buffer);
      if (metrics.ticks > 0 && startAt !== undefined) {
        firstTickMs ??= since - startAt;
        maxAgeMs = Math.max(maxAgeMs, since - metrics.sampleAt);
        maxBacklog = Math.max(maxBacklog, metrics.backlog);
      }
      latest = { ...metrics, transitMs: since - metrics.sentAt, applyMs: absoluteNow() - since,
        projectiles: projectiles.length, vehicles: vehicles.length, eventSequence, firstTickMs, maxAgeMs, maxBacklog };
    },
    get alpha() {
      return latest ? Math.max(0, Math.min(1, (absoluteNow() - latest.sampleAt) / (controls.fixedStep * 1000))) : 0;
    },
    snapshot() {
      return latest && { ...latest, ageMs: absoluteNow() - latest.sampleAt };
    },
  };
}
