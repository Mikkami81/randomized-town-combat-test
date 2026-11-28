import { bandage } from './config';

export class BandageKit {
  count: number = bandage.capacity;
  private restockAt = Infinity;
  use?: { target: string | number; ends: number };

  reset() {
    this.count = bandage.capacity;
    this.restockAt = Infinity;
    this.use = undefined;
  }

  start(now: number, target: string | number) {
    if (this.count > 0 && !this.use) this.use = { target, ends: now + bandage.duration };
  }

  step(now: number, valid: boolean, apply: (target: string | number) => boolean) {
    while (now >= this.restockAt && this.count < bandage.capacity) {
      this.count++;
      this.restockAt = this.count === bandage.capacity ? Infinity : this.restockAt + bandage.interval;
    }
    const use = this.use;
    if (!use) return;
    if (!valid) { this.use = undefined; return; }
    if (now < use.ends) return;
    this.use = undefined;
    if (apply(use.target) && --this.count === 0 && this.restockAt === Infinity) this.restockAt = now + bandage.interval;
  }

  rechargeIn(now: number) { return Math.max(0, this.restockAt - now); }

  readAuthority({ count, use, recharge }: { count: number; use: BandageKit['use']; recharge: number }, now: number) {
    this.count = count;
    this.use = use;
    this.restockAt = now + recharge;
  }
}
