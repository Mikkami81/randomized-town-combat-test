import { Vector3 } from 'three';
import { createArena } from '../../src/arena';
import { RangeCombat } from '../../src/combat';
import { controls, stanceMotion, type Loadout } from '../../src/config';
import { Player } from '../../src/player';
import { firePlayerShot, resolveMuzzleClearance } from '../../src/player-shot';
import { PushRound } from '../../src/push';
import { PushMortar } from '../../src/push-mortar';
import { Fleet } from '../../src/transport';
import { Xm30Crew } from '../../src/xm30';
import type { Settings } from '../../src/settings';
import type { WeaponId } from '../../src/config';
import { poseByteLength, poseStride, protocolVersion, rosterSize, type Point, type SimulationEvent,
  type SimulationInput, type Snapshot, type WorkerRequest, type WorkerResponse } from './push-simulation-protocol';

const step = controls.fixedStep;
const stepMs = step * 1000;
const absoluteNow = () => performance.timeOrigin + performance.now();
const buffers = Array.from({ length: 3 }, () => new ArrayBuffer(poseByteLength));
const noop = () => {};
const point = ({ x, y, z }: Point): Point => ({ x, y, z });
const respond = (message: WorkerResponse, transfer: Transferable[] = []) => self.postMessage(message, { transfer });
let simulation: (() => void) | undefined;
let initialized = false;
let running = false;
let timer: ReturnType<typeof setTimeout>;
let input: SimulationInput = { sequence: 0, sentAt: 0, direction: 'right', yaw: -Math.PI / 2, pitch: 0, fire: false, aim: false };
let firePressed = false;
let pendingLoadout: Loadout | undefined;
let reloadRequested = false;

async function initialize(settings: Settings, world: { seed: string; environmentTime: number }) {
  let state = 12345;
  Math.random = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296);
  const arena = await createArena('push', world.seed);
  const combat = new RangeCombat();
  combat.environmentTime = world.environmentTime;
  combat.checkpoint = new PushRound(arena.layout.checkpoints!, arena.spawn);
  combat.setLoadout(settings.loadout);
  combat.seedCitySquads(arena);
  combat.addSquads(arena, 'friendly', 2);
  combat.addSquads(arena, 'hostile', 3);
  combat.health.damage = noop;
  for (const bot of combat.targets) bot.health.damage = noop;
  if (combat.targets.length !== rosterSize) throw Error('Expected exactly 80 benchmark BOTs');
  const fleet = new Fleet(arena);
  combat.setVehicleRoster(fleet.vehicles);
  const crew = fleet.vehicles[0] && new Xm30Crew(fleet.vehicles[0], arena);
  const mortar = new PushMortar(arena);
  const player = new Player(arena, settings);
  const origin = new Vector3(), aim = new Vector3(), muzzle = new Vector3();
  const anchor = new Vector3(), travel = new Vector3();
  let next = 0, ticks = 0, shots = 0, userShots = 0, lastInput = 0, inputMs = 0, skippedSnapshots = 0;
  let sequence = 0;
  const events: SimulationEvent[] = [];
  const at = (where: Vector3) => ({ sequence: ++sequence, tick: ticks + 1, point: point(where) });
  const botShot = (where: Vector3, weapon: WeaponId) => {
    shots++;
    events.push({ kind: 'shot', weapon, ...at(where) });
  };
  const bullet = (cue: 'pass' | 'impact' | 'blast', where: Vector3) => events.push({ kind: 'bullet', cue, ...at(where) });
  function publish(steps: number, computeMs: number) {
    const buffer = buffers.pop();
    if (!buffer) { skippedSnapshots++; return; }
    if (combat.targets.length !== rosterSize) throw Error('Simulation changed the fixed benchmark roster');
    const packing = performance.now();
    const data = new Float64Array(buffer);
    for (const [index, bot] of combat.targets.entries()) {
      const a = bot.previous, b = bot.next, pose = bot.cqb;
      data.set([bot.botId, bot.x, bot.y, bot.z, bot.poseAt, bot.poseInterval,
        a.x, a.y, a.z, a.yaw, a.gait, a.stride, b.x, b.y, b.z, b.yaw, b.gait, b.stride,
        pose.aimPose, pose.crouch, pose.sprint, pose.divePose, pose.seated, pose.slidePose,
        bot.shotUntil, bot.spottedUntil], index * poseStride);
    }
    const snapshot: Snapshot = {
      version: protocolVersion, kind: 'snapshot', buffer, time: combat.time, position: point(arena.position),
      steps, ticks, shots, userShots, lastInput, inputMs, computeMs, packMs: 0, skippedSnapshots, randomState: state,
      fireHeld: input.fire, weapon: combat.rifle.id, ammo: combat.rifle.ammo, armed: combat.armed,
      reloadAt: combat.rifle.reloadAt, shotUntil: combat.shotUntil, hp: combat.health.hp, shield: combat.health.shield,
      projectiles: combat.projectiles.map(p => ({ id: p.id, stoppedAt: p.stoppedAt, start: point(p.start),
        position: point(p.position), previous: point(p.previous), direction: point(p.direction) })),
      grenades: combat.grenades.map(p => ({ position: point(p.position), previous: point(p.previous) })),
      blasts: combat.blasts.map(p => ({ position: point(p.position), until: p.until })),
      smoke: combat.rocketSmoke.map(p => ({ position: point(p.position), born: p.born })),
      corpses: combat.corpses.slice(),
      vehicles: fleet.vehicles.map(v => ({ kind: v.kind, x: v.x, z: v.z, yaw: v.yaw, speed: v.speed, hp: v.hp,
        previous: v.previous, crew: v.crew.map(({ yaw, pitch, recoil, recoilYaw }) => ({ yaw, pitch, recoil, recoilYaw })) })),
      mortar: mortar.frame(combat.time),
      sentAt: absoluteNow(), sampleAt: ticks ? performance.timeOrigin + next - stepMs : absoluteNow(),
      backlog: ticks ? Math.max(0, Math.floor((performance.now() - next) / stepMs) + 1) : 0,
    };
    snapshot.packMs = performance.now() - packing;
    respond(snapshot, [buffer]);
  }
  const advance = () => {
    arena.beginSimulationStep();
    if (pendingLoadout) {
      combat.setLoadout(pendingLoadout);
      pendingLoadout = undefined;
    }
    if (input.slot !== undefined && input.slot !== combat.activeSlot) combat.selectSlot(input.slot);
    if (reloadRequested) {
      combat.rifle.reload(combat.time);
      reloadRequested = false;
    }
    player.keys.clear();
    for (const key of input.keys ?? [input.direction]) player.keys.add(key);
    player.yaw = input.yaw;
    player.pitch = input.pitch;
    player.setAiming(input.aim);
    player.step(step);
    for (const vehicle of fleet.vehicles) vehicle.step(player, step);
    combat.time += step;
    combat.environmentTime += step;
    combat.health.step(combat.time, step);
    if (crew && !crew.vehicle.destroyed) {
      combat.pushEscort = crew.vehicle;
      crew.stepDriver(combat, step);
      crew.stepGuns(combat, step, false, noop);
    }
    combat.beginBotNavigationFrame(false);
    combat.stepBots(arena, step, stanceMotion[player.stance].aimHeight, botShot);
    mortar.step(arena, combat, where => events.push({ kind: 'launch', ...at(where) }), where => bullet('blast', where));
    combat.stepProjectiles(arena, step, bullet);
    if (combat.stepPlayerWeapon(step, player.canFire && input.fire, player.canFire && firePressed)) {
      origin.set(arena.position.x, arena.position.y + stanceMotion[player.stance].aimHeight, arena.position.z);
      aim.set(-Math.sin(player.yaw) * Math.cos(player.pitch), Math.sin(player.pitch), -Math.cos(player.yaw) * Math.cos(player.pitch));
      muzzle.copy(origin);
      if (input.shot) {
        origin.copy(input.shot.origin);
        aim.copy(input.shot.direction).normalize();
        muzzle.copy(input.shot.muzzle);
        anchor.copy(input.shot.anchor);
        resolveMuzzleClearance(arena, anchor, muzzle, origin, aim, travel);
        firePlayerShot(arena, combat, player, settings.attachments, origin, aim, muzzle);
      } else {
        combat.shoot(arena, origin, aim, muzzle, player.stance, player.sprintFiring);
      }
      events.push({ kind: 'shot', weapon: combat.rifle.id, ...at(origin) });
      userShots++;
    }
    firePressed = false;
    arena.finishSimulationStep();
    if (input.sequence !== lastInput) {
      lastInput = input.sequence;
      inputMs = absoluteNow() - input.sentAt;
    }
    ticks++;
  };
  const tick = () => {
    const started = performance.now();
    let steps = 0;
    while (performance.now() >= next && steps < 3) {
      steps++;
      advance();
      next += stepMs;
    }
    const computeMs = performance.now() - started;
    if (events.length) respond({ version: protocolVersion, kind: 'events', events: events.splice(0) });
    if (steps) publish(steps, computeMs);
    timer = setTimeout(safeTick, Math.max(0, next - performance.now()));
  };
  const safeTick = () => {
    try { tick(); } catch (error) { fail(error); }
  };
  simulation = () => { next = performance.now() + stepMs; safeTick(); };
  publish(0, 0);
  respond({ version: protocolVersion, kind: 'ready' });
}

function fail(error: unknown) {
  respond({ version: protocolVersion, kind: 'error', error: String(error) });
  self.close();
}

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  if (data.version !== protocolVersion) { fail(Error('Simulation protocol version mismatch')); return; }
  if (data.kind === 'recycle') {
    if (data.buffer.byteLength === poseByteLength && buffers.length < 3) buffers.push(data.buffer);
  }
  else if (data.kind === 'input') {
    if (!Number.isSafeInteger(data.input.sequence) || data.input.sequence <= input.sequence
      || !Number.isFinite(data.input.yaw) || !Number.isFinite(data.input.pitch)) return;
    firePressed ||= data.input.fire && !input.fire;
    input = data.input;
  } else if (data.kind === 'start') {
    if (!running && simulation) { running = true; simulation(); }
  } else if (data.kind === 'pause') {
    running = false;
    clearTimeout(timer);
    firePressed = false;
    input = { ...input, fire: false, aim: false, keys: [] };
  } else if (data.kind === 'loadout') {
    pendingLoadout = data.loadout;
  } else if (data.kind === 'reload') {
    reloadRequested = true;
  } else if (!initialized) {
    initialized = true;
    void initialize(data.settings, data.world).catch(fail);
  }
};
