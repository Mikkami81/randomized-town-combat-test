type StreetJob = { distance: number; run: () => void };

export class FrameBudget {
  startedAt = 0;
  private deadline = 0;
  private restore?: StreetJob & { urgent: boolean };
  private reclaim?: StreetJob;
  private load = 0;
  street = { requested: 0, restored: 0, reclaimed: 0, ms: 0 };

  constructor(private readonly displayIntervalMs: number) {}

  begin(startedAt: number) {
    this.startedAt = startedAt;
    this.deadline = startedAt + this.displayIntervalMs - Math.min(2.5, this.displayIntervalMs * .15);
    this.restore = this.reclaim = undefined;
    this.street = { requested: 0, restored: 0, reclaimed: 0, ms: 0 };
  }

  hasTime(costMs: number) {
    return performance.now() + costMs <= this.deadline;
  }

  get scenicShadowHz() { return this.load > 5 ? 12 : 24; }

  restoreStreet(distance: number, run: () => void, urgent = false) {
    this.street.requested++;
    if (!this.restore || (urgent === this.restore.urgent ? distance < this.restore.distance : urgent)) {
      this.restore = { distance, run, urgent };
    }
  }

  reclaimStreet(distance: number, run: () => void) {
    if (!this.reclaim || distance > this.reclaim.distance) this.reclaim = { distance, run };
  }

  finish() {
    const busy = !this.hasTime(0);
    this.load = Math.min(12, Math.max(0, this.load + (busy ? 2 : -1)));
    // Nearby facades can stay solid-looking indefinitely if consecutive frames miss budget.
    if (!this.restore?.urgent && !this.hasTime(.75)) return;
    const start = performance.now();
    if (this.restore) {
      this.restore.run();
      this.street.restored++;
    } else if (this.reclaim) {
      this.reclaim.run();
      this.street.reclaimed++;
    }
    this.street.ms = performance.now() - start;
  }

  snapshot() {
    return { displayIntervalMs: this.displayIntervalMs, sunShadowHz: this.scenicShadowHz, ...this.street };
  }
}
