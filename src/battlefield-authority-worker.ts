import { BattlefieldAuthority, type AuthorityCommand } from './battlefield-authority';
import { authorityBotStride, packBattlefieldFrame } from './battlefield-authority-frame';
import { battlefieldAuthorityVersion, type AuthorityEvent, type AuthorityRequest, type AuthorityResponse } from './battlefield-authority-protocol';
import { controls } from './config';

const stepMs = controls.fixedStep * 1000;
const maxCatchupMs = 100;
const batchBudgetMs = 12;
const buffers = Array.from({ length: 3 }, () => new ArrayBuffer(128 * authorityBotStride * Float64Array.BYTES_PER_ELEMENT));
const commands: { sequence: number; command: AuthorityCommand }[] = [];
const events: AuthorityEvent[] = [];
let world: BattlefieldAuthority | undefined;
let initializing = false;
let travelling = false;
let awaitingCityView = false;
let cityClockOffset = 0;
let running = false;
let pausedAt: number | undefined;
let failed = false;
let received = 0, applied = 0, effectSequence = 0;
let next = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let debugRequest: number | undefined;
let nextDebugAt = 0;

function send(message: AuthorityResponse, transfer: Transferable[] = []) {
  try { self.postMessage(message, { transfer }); }
  catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`发送 ${message.kind} 消息失败 · ${detail}`, { cause: error });
  }
}

function fatal(error: unknown) {
  if (failed) return;
  failed = true;
  clearTimeout(timer);
  console.error('Battlefield authority stopped', error);
  try { world?.dispose(); } finally {
    send({ version: battlefieldAuthorityVersion, kind: 'error', message: error instanceof Error ? error.message : String(error) });
    self.close();
  }
}

function publish(backlog: number, cpuMs: number) {
  const buffer = buffers.pop();
  if (!buffer || !world) return;
  const frame = packBattlefieldFrame(world, buffer, applied, backlog, cpuMs);
  send({ version: battlefieldAuthorityVersion, kind: 'frame', frame }, [frame.buffer]);
}

function flushEvents() {
  if (events.length) send({ version: battlefieldAuthorityVersion, kind: 'events', events: events.splice(0) });
}

function publishDebug(now: number) {
  if (!world || debugRequest === undefined || now < nextDebugAt || travelling || awaitingCityView) return;
  nextDebugAt = now + 75;
  try {
    send({ version: battlefieldAuthorityVersion, kind: 'botDebug', request: debugRequest,
      sample: { chunk: world.chunk, routes: world.combat.botDebugRoutes(), vehicles: world.vehicleDebugRoutes(), player: world.playerDebugRoute() } });
  } catch (error) {
    debugRequest = undefined;
    console.warn('BOT 调试路径发送失败，本次订阅已停止', error);
  }
}

function consumeCommands() {
  if (!world) return;
  for (const { sequence, command } of commands) {
    world.command(command);
    applied = sequence;
  }
  commands.length = 0;
}

function schedule() {
  clearTimeout(timer);
  if (running && !travelling && !awaitingCityView && !failed) timer = setTimeout(step, Math.max(0, next - performance.now()));
}

function step() {
  if (!world || !running || travelling || awaitingCityView || failed) return;
  try {
    const began = performance.now();
    let steps = 0;
    if (began >= next) world.beginBatch();
    while (performance.now() >= next && steps < 3 && (!steps || performance.now() - began < batchBudgetMs)) {
      consumeCommands();
      world.advance();
      next += stepMs;
      steps++;
      const chunk = world.nextCity();
      if (chunk) {
        travelling = true;
        cityClockOffset = next - performance.now();
        void world.travel(chunk).then(() => {
          travelling = false;
          awaitingCityView = true;
          publish(0, 0);
        }).catch(fatal);
        break;
      }
    }
    flushEvents();
    if (steps && !travelling) {
      const now = performance.now();
      // A pause or an overloaded tick must not pin the worker in an unbounded catch-up loop.
      next = Math.max(next, now - maxCatchupMs);
      const backlog = Math.max(0, Math.floor((now - next) / stepMs) + 1);
      publish(backlog, now - began);
      publishDebug(now);
      if (backlog === 0) world.workDistrict();
    }
    schedule();
  } catch (error) { fatal(error); }
}

self.onmessage = ({ data }: MessageEvent<AuthorityRequest>) => {
  try {
    if (data.version !== battlefieldAuthorityVersion) throw Error('Battlefield authority protocol version mismatch');
    switch (data.kind) {
      case 'init':
        if (initializing) throw Error('Battlefield authority initialized twice');
        initializing = true;
        void BattlefieldAuthority.create(data.map, data.seed, data.settings, data.environmentTime,
          effect => events.push({ sequence: ++effectSequence, tick: world?.tick ?? 0, effect }),
          message => send({ version: battlefieldAuthorityVersion, kind: 'progress', message }), data.match).then(initial => {
          if (failed) { initial.dispose(); return; }
          world = initial;
          publish(0, 0);
          send({ version: battlefieldAuthorityVersion, kind: 'ready' });
        }).catch(fatal);
        return;
      case 'command':
        if (!world || !Number.isSafeInteger(data.sequence) || data.sequence !== received + 1) {
          throw Error('Unexpected battlefield input sequence');
        }
        received = data.sequence;
        commands.push({ sequence: data.sequence, command: data.command });
        if (!running && !travelling) {
          consumeCommands();
          flushEvents();
        }
        return;
      case 'run':
        if (!world || running === data.running) return;
        running = data.running;
        if (running) {
          const now = performance.now();
          if (pausedAt !== undefined) world.creditPausedRespawn(now - pausedAt);
          pausedAt = undefined;
          next = now + stepMs;
        } else {
          pausedAt = performance.now();
          consumeCommands();
          world.command({ kind: 'clearInput' });
        }
        schedule();
        return;
      case 'cityReady':
        if (awaitingCityView && world && data.x === world.chunk.x && data.z === world.chunk.z) {
          awaitingCityView = false;
          next = performance.now() + cityClockOffset;
          schedule();
        }
        return;
      case 'botDebug':
        debugRequest = data.enabled ? data.request : undefined;
        nextDebugAt = 0;
        publishDebug(performance.now());
        return;
      case 'squadStatus':
        send({ version: battlefieldAuthorityVersion, kind: 'squadStatus', request: data.request,
          squads: world?.combat.squadFirst.status() ?? [] });
        return;
      case 'recycle':
        if (data.buffer.byteLength && buffers.length < 3) {
          const publishCity = awaitingCityView && buffers.length === 0;
          buffers.push(data.buffer);
          if (publishCity) publish(0, 0);
        }
        return;
    }
  } catch (error) { fatal(error); }
};
