import type { Arena } from './arena';
import type { RangeCombat } from './combat';
import { controls } from './config';
import type { CityChunk } from './cqb';
import { daylightAt } from './environment';
import { FrameBudget } from './frame-budget';
import type { PerformanceHud } from './performance-hud';
import type { RenderLog } from './render-log';
import type { Rendering } from './rendering';

const maxSimulationSteps = 3;

export function sampleDisplayInterval() {
  return new Promise<number>(resolve => {
    const intervals: number[] = [];
    let previous: number | undefined;
    let request = 0;
    const finish = () => {
      clearTimeout(timeout);
      cancelAnimationFrame(request);
      intervals.sort((a, b) => a - b);
      resolve(intervals[Math.floor(intervals.length / 3)] ?? 1000 / 60);
    };
    const sample = (now: number) => {
      if (previous !== undefined && now - previous >= 2 && now - previous <= 40) intervals.push(now - previous);
      previous = now;
      if (intervals.length >= 8) finish();
      else request = requestAnimationFrame(sample);
    };
    const timeout = setTimeout(finish, 400);
    request = requestAnimationFrame(sample);
  });
}

export class BattlefieldFrame {
  readonly budget: FrameBudget;
  private last = 0;
  private startedAt = 0;
  private interval = 0;
  private elapsed = 0;
  private stepsThisFrame = 0;
  private sampleMs = 0;
  private sampleFrames = 0;
  private average = 0;
  private refreshAt = 0;
  private fpsRefreshAt = 0;
  private simulationMs = 0;
  private simulationSamples = 0;

  constructor(displayIntervalMs: number) { this.budget = new FrameBudget(displayIntervalMs); }

  resetClock() { this.last = performance.now(); }
  resetSimulation() { this.elapsed = 0; }

  begin(now: number) {
    this.startedAt = performance.now();
    this.interval = now - this.last;
    this.last = now;
    this.stepsThisFrame = 0;
    this.budget.begin(this.startedAt);
    return Math.min(.1, Math.max(0, this.interval / 1000));
  }

  sampleInterval() {
    if (this.interval <= 0 || this.interval >= 250) return;
    this.sampleMs += this.interval;
    this.sampleFrames++;
    if (this.sampleMs < 500) return;
    this.average = this.sampleFrames * 1000 / this.sampleMs;
    this.sampleMs = this.sampleFrames = 0;
  }

  queueSimulation(dt: number) {
    this.elapsed += dt;
  }

  get stepReady() { return this.stepsThisFrame < maxSimulationSteps && this.elapsed >= controls.fixedStep; }
  finishStep() {
    this.elapsed -= controls.fixedStep;
    this.stepsThisFrame++;
  }
  get interpolation() { return Math.min(1, this.elapsed / controls.fixedStep); }

  render(options: {
    rendering: Rendering; combat: RangeCombat; arena: Arena; log: RenderLog;
    now: number; dt: number; active: boolean; chunk: CityChunk; skyRate: number;
    simulationFrameMs: number; simulationSteps: number; botStepMs: number; projectileMs: number;
    interpolationOverride?: number; simulationProbe?: object;
    flight?: { speed: number; clearance: number; focused: boolean; firing: boolean; ammo: number };
    stats: HTMLElement; fpsHud: HTMLElement; performanceHud: PerformanceHud;
    benchmark?: { id: number; cameraAndAnimationMs: number; playerPosition: number[]; aliveBots: number };
    beforeDraw: () => Parameters<Rendering['draw']>[4]; afterDraw: () => void; afterBudget: () => void;
  }) {
    const { rendering, combat, arena, log, now, dt, active, chunk, skyRate, simulationFrameMs, simulationSteps,
      botStepMs, projectileMs, stats, fpsHud, performanceHud, beforeDraw, afterDraw, afterBudget, benchmark } = options;
    if (!stats.hidden) {
      this.simulationMs += simulationFrameMs;
      this.simulationSamples++;
    }
    const renderStart = performance.now();
    const crew = beforeDraw();
    rendering.draw(combat, options.interpolationOverride ?? this.interpolation, dt, arena, crew, !stats.hidden || log.recording,
      log.recording, !stats.hidden || log.recording || !fpsHud.hidden, this.budget);
    const renderEnd = performance.now();
    const capture = log.recording ? {
      frameIntervalMs: this.interval, simulationMs: simulationFrameMs, simulationSteps, physics: arena.physicsSnapshot(),
      simulationBacklogMs: Math.max(0, this.elapsed - this.elapsed % controls.fixedStep) * 1000,
      renderMs: renderEnd - renderStart, preRenderMs: renderStart - this.startedAt - simulationFrameMs,
      cpuUntilRenderEndMs: renderEnd - this.startedAt,
      active, documentHidden: document.hidden, chunk: { ...chunk },
      simulationTime: combat.time, environmentTime: combat.environmentTime,
      daylight: daylightAt(combat.environmentTime).daylight, nightVision: rendering.nightVision,
      navigationMs: simulationSteps ? combat.navigationMs : 0, population: combat.targets.length, corpses: combat.corpses.length,
      ...rendering.diagnosticSnapshot(),
    } : undefined;

    afterDraw();
    const instant = this.interval > 0 ? 1000 / this.interval : 0;
    if (!fpsHud.hidden && now >= this.fpsRefreshAt) {
      const fps = this.interval < 250 && this.average ? this.average : instant;
      const backend = options.simulationProbe ? `${rendering.backendLabel} · Worker` : rendering.backendLabel;
      fpsHud.textContent = performanceHud.read(now, fps, performance.now() - this.startedAt, rendering.hudGpuMs, backend);
      this.fpsRefreshAt = now + 250;
    }
    if (!stats.hidden && now >= this.refreshAt) {
      stats.textContent = rendering.stats(instant, this.average, this.interval)
        + `\n${log.status}`
        + `\n模拟平均 ${(this.simulationMs / Math.max(1, this.simulationSamples)).toFixed(2)} ms · BOT 路径搜索 ${combat.navigationMs.toFixed(2)} ms`
        + `\n昼夜 ${daylightAt(combat.environmentTime).night ? '夜间' : '白天'} · ${skyRate}× · [ / ] 后退/前进60秒 · F7切换1/10/60×\nEnter 重置（游戏中） · F2 街道路网、BOT 路径与目标`;
      this.simulationMs = this.simulationSamples = 0;
      this.refreshAt = now + 200;
    }
    this.budget.finish();
    afterBudget();
    if (capture) {
      const simulationDetail = { botStepMs, projectileMs, perception: combat.perceptionSnapshot(),
        simulationProbe: options.simulationProbe,
        navigation: simulationSteps ? combat.navigationSnapshot() : undefined };
      const callbackEnd = performance.now();
      const callbackMs = callbackEnd - this.startedAt;
      log.add({ ...capture, scheduling: this.budget.snapshot(), simulationDetail,
        flight: options.flight, effects: { projectiles: combat.projectiles.length, blasts: combat.blasts.length },
        rafAtMs: now, callbackStartMs: this.startedAt, callbackEndMs: callbackEnd, callbackMs,
        ...(benchmark && { frameId: benchmark.id,
          cameraAndAnimationMs: benchmark.cameraAndAnimationMs, playerPosition: benchmark.playerPosition,
          aliveBots: benchmark.aliveBots, tailMs: callbackEnd - renderEnd,
          unattributedMs: Math.max(0, callbackMs - simulationFrameMs - capture.renderMs - benchmark.cameraAndAnimationMs) }),
      });
      if (benchmark) performance.mark(`perf:frame:${benchmark.id}:end`);
    }
  }
}
