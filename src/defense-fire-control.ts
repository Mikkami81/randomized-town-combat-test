export type FirePoint = { x: number; z: number };
type Reservation = FirePoint & { target?: number; radius: number; until: number; incoming: boolean };

export class DefenseFireControl {
  private readonly reservations = new Map<object, Reservation>();

  expire(now: number) {
    for (const [owner, value] of this.reservations) if (value.until <= now) this.reservations.delete(owner);
  }

  reserve(owner: object, target: number | undefined, point: FirePoint, until: number, radius = 0, incoming = false) {
    const previous = this.reservations.get(owner);
    const value = previous ?? { x: 0, z: 0, radius, until, incoming };
    Object.assign(value, { x: point.x, z: point.z, target, radius, until, incoming });
    if (!previous) this.reservations.set(owner, value);
  }

  release(owner: object) { this.reservations.delete(owner); }

  releaseTarget(target: number) {
    for (const [owner, value] of this.reservations) {
      if (value.target === target && !value.incoming) this.reservations.delete(owner);
    }
  }

  load(owner: object | undefined, target: number | undefined, point: FirePoint, radius = 0) {
    let weight = 0;
    for (const [source, value] of this.reservations) {
      if (source === owner) continue;
      if (target !== undefined && target === value.target || this.overlaps(point, radius, value)) weight++;
    }
    return weight;
  }

  incoming(point: FirePoint, radius: number) {
    for (const value of this.reservations.values()) {
      if (value.incoming && this.overlaps(point, radius, value)) return true;
    }
    return false;
  }

  private overlaps(point: FirePoint, radius: number, value: Reservation) {
    const reach = radius + value.radius;
    return reach > 0 && (point.x - value.x) ** 2 + (point.z - value.z) ** 2 < reach ** 2;
  }
}

export function defenseGunTarget(id: number) { return id > 0 ? id : -Math.floor(-id / 4); }
