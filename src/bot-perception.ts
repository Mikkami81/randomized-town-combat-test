import type { Enemy } from './combat';

export type PerceptionRequest = { actors: Float64Array<ArrayBuffer>; observers: Uint32Array<ArrayBuffer>; radiusSquared: number };
export type PerceptionResult = { candidates: Uint32Array<ArrayBuffer>; computeMs: number; startedAt: number };

type Batch = { round: number; observerIds: number[]; idleSincePreviousMs: number | null };
type Slot = { worker: Worker; id: number; finishedAt?: number;
  job?: { time: number; roster: number; sent: number; batch?: Batch } };
type Candidates = { time: number; roster: number; ids: Uint32Array };
type Dispatch = { round: number; eligible: number; available: number; busy: number; sent: number; atMs: number };
type Completion = { round: number; worker: number; observers: number; startedAtMs: number; finishedAtMs: number;
  receivedAtMs: number; computeMs: number; startDelayMs: number; replyDelayMs: number; idleSincePreviousMs: number | null };

const emptyDiagnostics = () => ({
  dispatches: [] as Dispatch[],
  completed: [] as Completion[],
  fallbacks: { pending: 0, noResult: 0, stale: 0, rosterChanged: 0, nearbyOrEmpty: 0 },
});

/** Only snapshot-based candidate selection runs here. Visibility and combat use live state. */
export class BotPerception {
  private readonly slots: Slot[] = [];
  private readonly results = new Map<number, Candidates>();
  private readonly actors = new Map<number, Enemy>();
  private nextBatch = 0;
  private limit = 2;
  private maxWorkers = 2;
  private lastAdjust = 0;
  private roundTrip = 0;
  private disabled = false;
  private recording = false;
  private nextRound = 0;
  private diagnostics = emptyDiagnostics();
  private stats = { batches: 0, completed: 0, hits: 0, fallbacks: 0, dispatchMs: 0, computeMs: 0 };

  setRecording(recording: boolean) {
    if (recording === this.recording) return;
    this.recording = recording;
    this.diagnostics = emptyDiagnostics();
    for (const slot of this.slots) {
      slot.finishedAt = undefined;
      if (slot.job) slot.job.batch = undefined;
    }
  }

  private makeSlot() {
    try {
      const worker = new Worker(new URL('./bot-perception-worker.ts', import.meta.url), { type: 'module' });
      const slot: Slot = { worker, id: this.slots.length };
      worker.onmessage = ({ data }: MessageEvent<PerceptionResult>) => {
        if (!slot.job) return;
        const { time, roster, sent, batch } = slot.job;
        slot.job = undefined;
        const receivedAtMs = performance.now();
        const delay = receivedAtMs - sent;
        this.roundTrip = this.stats.completed ? .85 * this.roundTrip + .15 * delay : delay;
        this.stats.completed++;
        this.stats.computeMs += data.computeMs;
        if (batch && this.recording) {
          const startedAtMs = data.startedAt - performance.timeOrigin;
          const finishedAtMs = startedAtMs + data.computeMs;
          slot.finishedAt = finishedAtMs;
          this.diagnostics.completed.push({ round: batch.round, worker: slot.id, observers: batch.observerIds.length,
            startedAtMs, finishedAtMs, receivedAtMs, computeMs: data.computeMs,
            startDelayMs: Math.max(0, startedAtMs - sent), replyDelayMs: Math.max(0, receivedAtMs - finishedAtMs),
            idleSincePreviousMs: batch.idleSincePreviousMs });
        }
        const packed = data.candidates;
        for (let i = 0; i < packed.length;) {
          const id = packed[i++], count = packed[i++];
          const current = this.results.get(id);
          if (!current || time >= current.time)
            this.results.set(id, { time, roster, ids: packed.subarray(i, i + count) });
          i += count;
        }
      };
      worker.onerror = worker.onmessageerror = () => this.disable();
      this.slots.push(slot);
    } catch {
      this.disable();
    }
  }

  private disable() {
    this.dispose();
    this.disabled = true;
  }

  schedule(living: readonly Enemy[], time: number, roster: number, range: number, hasFrameHeadroom: boolean) {
    if (this.disabled || typeof Worker !== 'function' || time < this.nextBatch) return;
    this.nextBatch = time + .08;
    const start = performance.now();
    const observers: number[] = [];
    this.actors.clear();
    for (const [index, bot] of living.entries()) {
      this.actors.set(bot.botId, bot);
      if (bot.cqb.backgroundSense && !bot.cqb.retreatExited
        && Math.max(bot.cqb.nextSense, bot.cqb.nextTargetSearch) <= time + .2) observers.push(index * 5);
    }
    for (const [id, result] of this.results)
      if (result.roster !== roster || time - result.time > .2 || !this.actors.has(id)) this.results.delete(id);
    if (!observers.length) return;
    this.maxWorkers = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 2));
    if (time - this.lastAdjust >= 1 && this.stats.completed) {
      this.lastAdjust = time;
      if (this.roundTrip > 40) this.limit = Math.max(1, this.limit - 1);
      else if (hasFrameHeadroom && this.roundTrip < 18 && observers.length >= this.limit * 8)
        this.limit = Math.min(this.maxWorkers, this.limit + 1);
    }
    const width = Math.min(this.limit, this.maxWorkers, Math.ceil(observers.length / 4));
    while (!this.disabled && this.slots.length < width) this.makeSlot();
    const free = this.slots.slice(0, width).filter(slot => !slot.job);
    const dispatch = this.recording ? { round: ++this.nextRound, eligible: observers.length,
      available: free.length, busy: this.slots.slice(0, width).filter(slot => slot.job).length, sent: 0, atMs: performance.now() } : undefined;
    if (dispatch) this.diagnostics.dispatches.push(dispatch);
    if (!free.length) return;
    const actors = new Float64Array(living.length * 5);
    living.forEach((bot, i) => {
      const at = i * 5;
      actors[at] = bot.botId;
      actors[at + 1] = bot.x;
      actors[at + 2] = bot.y;
      actors[at + 3] = bot.z;
      actors[at + 4] = Number(bot.cqb.team === 'hostile');
    });
    const partition = Math.ceil(observers.length / free.length);
    for (const [index, slot] of free.entries()) {
      const batch = observers.slice(index * partition, (index + 1) * partition);
      if (!batch.length) break;
      const data: PerceptionRequest = { actors: actors.slice(), observers: Uint32Array.from(batch), radiusSquared: (range + 12) ** 2 };
      const sent = performance.now();
      slot.job = { time, roster, sent, batch: dispatch && {
        round: dispatch.round,
        observerIds: batch.map(offset => actors[offset]),
        idleSincePreviousMs: slot.finishedAt === undefined ? null : Math.max(0, sent - slot.finishedAt),
      } };
      try {
        slot.worker.postMessage(data, [data.actors.buffer, data.observers.buffer]);
        this.stats.batches++;
        if (dispatch) dispatch.sent++;
      } catch {
        this.disable();
        break;
      }
    }
    this.stats.dispatchMs += performance.now() - start;
  }

  candidates(actor: Enemy, time: number, roster: number) {
    const result = this.results.get(actor.botId);
    if (!result?.ids.length || result.roster !== roster || time - result.time > .2) {
      this.stats.fallbacks++;
      if (this.recording) {
        const fallbacks = this.diagnostics.fallbacks;
        if (!result) {
          const pending = this.slots.some(slot => slot.job?.batch?.observerIds.includes(actor.botId));
          if (pending) fallbacks.pending++;
          else fallbacks.noResult++;
        } else if (result.roster !== roster) fallbacks.rosterChanged++;
        else if (time - result.time > .2) fallbacks.stale++;
        else fallbacks.nearbyOrEmpty++;
      }
      return;
    }
    this.stats.hits++;
    return this.resolveCandidates(result.ids);
  }

  private *resolveCandidates(ids: Uint32Array) {
    for (const id of ids) {
      const actor = this.actors.get(id);
      if (actor && actor.health.hp > 0 && !actor.cqb.retreatExited) yield actor;
    }
  }

  snapshot() {
    return { ...this.stats, workers: this.slots.length, parallelLimit: Math.min(this.limit, this.maxWorkers),
      busy: this.slots.filter(slot => slot.job).length, roundTripMs: this.roundTrip };
  }

  takeDiagnostics() {
    const snapshot = this.diagnostics;
    this.diagnostics = emptyDiagnostics();
    return snapshot;
  }

  dispose() {
    for (const slot of this.slots) slot.worker.terminate();
    this.slots.length = 0;
    this.results.clear();
    this.actors.clear();
    this.nextBatch = this.lastAdjust = this.roundTrip = 0;
    this.nextRound = 0;
    this.diagnostics = emptyDiagnostics();
    this.limit = 2;
    this.stats = { batches: 0, completed: 0, hits: 0, fallbacks: 0, dispatchMs: 0, computeMs: 0 };
  }
}
