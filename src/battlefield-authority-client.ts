import type { AuthorityCommand } from './battlefield-authority';
import type { AuthorityMatchSetup } from './battlefield-authority-match';
import { authorityBotStride, type BattlefieldAuthorityFrame } from './battlefield-authority-frame';
import { battlefieldAuthorityVersion, type AuthorityBotDebug, type AuthorityEvent, type AuthorityRequest, type AuthorityResponse } from './battlefield-authority-protocol';
import type { MapId } from './config';
import type { Settings } from './settings';
import type { SquadStatus } from './squad-first';

type Request = AuthorityRequest extends infer T ? T extends AuthorityRequest ? Omit<T, 'version'> : never : never;

export async function startBattlefieldAuthority(map: MapId, seed: string, settings: Settings, environmentTime: number,
  cleanup: (() => void)[], onProgress: (message: string) => void, onFailure: (error: Error) => void, match?: AuthorityMatchSetup) {
  const worker = new Worker(new URL('./battlefield-authority-worker.ts', import.meta.url), { type: 'module' });
  let closed = false;
  let ready = false;
  let sequence = 0;
  let eventSequence = 0;
  let receivedTick = -1;
  let receivedInput = 0;
  let debugRequest = 0;
  let debugSample: AuthorityBotDebug | undefined;
  let squadRequest = 0;
  let squadStatus: SquadStatus[] | undefined;
  let pending: BattlefieldAuthorityFrame | undefined;
  let failure: Error | undefined;
  let latest: Pick<BattlefieldAuthorityFrame, 'tick' | 'lastInput' | 'newTime' | 'backlog' | 'cpuMs' | 'groundBotHz' | 'groundBotSteps'> | undefined;
  const events: AuthorityEvent[] = [];
  const failedEffects = new Set<AuthorityEvent['effect']['kind']>();
  let rejectInit: ((error: Error) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    worker.terminate();
    pending = undefined;
    events.length = 0;
    rejectInit?.(new Error('战场模拟已关闭'));
    rejectInit = undefined;
  };
  cleanup.push(stop);
  function send(request: Request, transfer: Transferable[] = []) {
    if (closed) return;
    try { worker.postMessage({ version: battlefieldAuthorityVersion, ...request }, transfer); }
    catch (error) { fail('战场消息发送失败', error); }
  }
  function recycle(buffer: ArrayBuffer) { send({ kind: 'recycle', buffer }, [buffer]); }
  function fail(stage: string, reason: unknown) {
    if (closed) return;
    const detail = reason instanceof Error ? reason.message : String(reason);
    const tick = receivedTick < 0 ? '' : `（第 ${receivedTick} 个模拟步）`;
    failure = new Error(`${stage}${tick} · ${detail}`, { cause: reason });
    rejectInit?.(failure);
    rejectInit = undefined;
    stop();
    if (ready) onFailure(failure);
  }
  await new Promise<void>((resolve, reject) => {
    rejectInit = reject;
    const expectProgress = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail('战场加载失败', '模拟线程初始化超时'), 45000);
    };
    expectProgress();
    worker.onerror = event => { event.preventDefault(); fail('战场运行中断', event.message || '浏览器没有提供线程错误详情'); };
    worker.onmessageerror = () => fail('战场消息接收失败', '无法读取模拟线程消息');
    worker.onmessage = ({ data }: MessageEvent<AuthorityResponse>) => {
      if (data.version !== battlefieldAuthorityVersion) { fail('战场消息接收失败', '战场模拟协议版本不一致'); return; }
      switch (data.kind) {
        case 'progress':
          if (!ready) { expectProgress(); onProgress(data.message); }
          return;
        case 'error': fail('战场运行中断', data.message); return;
        case 'botDebug':
          if (data.request === debugRequest) debugSample = data.sample;
          return;
        case 'squadStatus':
          if (data.request === squadRequest) squadStatus = data.squads;
          return;
        case 'ready':
          if (ready || receivedTick !== 0 || !pending) { fail('战场加载失败', '没有收到有效的初始状态'); return; }
          ready = true;
          rejectInit = undefined;
          clearTimeout(timer);
          resolve();
          return;
        case 'events':
          for (const event of data.events) {
            if (event.sequence !== eventSequence + 1) {
              fail('战场消息接收失败', `事件序号应为 ${eventSequence + 1}，实际为 ${event.sequence}`);
              return;
            }
            eventSequence = event.sequence;
            events.push(event);
          }
          return;
        case 'frame': {
          const frame = data.frame;
          if (!Number.isSafeInteger(frame.tick) || frame.tick < receivedTick || !Number.isSafeInteger(frame.lastInput)
            || frame.lastInput < receivedInput || frame.lastInput > sequence
            || frame.bots.length * authorityBotStride * Float64Array.BYTES_PER_ELEMENT > frame.buffer.byteLength) {
            fail('战场消息接收失败', `快照无效（模拟步 ${frame.tick}，输入确认 ${frame.lastInput}）`);
            return;
          }
          receivedTick = frame.tick;
          receivedInput = frame.lastInput;
          if (pending) recycle(pending.buffer);
          pending = frame;
          return;
        }
      }
    };
    send({ kind: 'init', map, seed, settings, environmentTime, match });
  });
  return {
    get pending() { return pending; },
    get latest() { return latest; },
    get failure() { return failure; },
    get debugSample() { return debugSample; },
    get squadStatus() { return squadStatus; },
    requestSquadStatus() { send({ kind: 'squadStatus', request: ++squadRequest }); },
    setBotDebug(enabled: boolean) {
      debugSample = undefined;
      send({ kind: 'botDebug', request: ++debugRequest, enabled });
    },
    command(command: AuthorityCommand) { send({ kind: 'command', sequence: ++sequence, command }); return sequence; },
    run(running: boolean) { send({ kind: 'run', running }); },
    cityReady(x: number, z: number) { send({ kind: 'cityReady', x, z }); },
    consume(apply: (frame: BattlefieldAuthorityFrame) => void, onEvent: (event: AuthorityEvent) => void) {
      if (!pending) return;
      const frame = pending;
      pending = undefined;
      try {
        apply(frame);
        const { tick, lastInput, newTime, backlog, cpuMs, groundBotHz, groundBotSteps } = frame;
        latest = { tick, lastInput, newTime, backlog, cpuMs, groundBotHz, groundBotSteps };
      } catch (error) {
        fail(`画面同步失败（快照 ${frame.tick}）`, error);
        return;
      } finally { recycle(frame.buffer); }
      const index = events.findIndex(event => event.tick > frame.tick);
      for (const event of events.splice(0, index < 0 ? events.length : index)) {
        try { onEvent(event); }
        catch (error) {
          const kind = event.effect.kind;
          if (failedEffects.has(kind)) continue;
          failedEffects.add(kind);
          console.warn(`战场表现事件失败（${kind}，模拟步 ${event.tick}）`, error);
        }
      }
    },
    stop,
  };
}
