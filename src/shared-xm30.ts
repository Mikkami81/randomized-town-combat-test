export type Xm30Motion = {
  x: number; z: number; yaw: number; speed: number; gear: number; hp: number;
  turrets: [number, number, number, number];
};
export type Xm30Seat = { player: string; request: string };
export type SharedXm30 = { id: string; area: string; motion: Xm30Motion; seat?: Xm30Seat };
export type Xm30Request = { id: string; request: string; motion?: Xm30Motion };

const token = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const fields = ['x', 'z', 'yaw', 'speed', 'gear', 'hp'] as const;
function validMotion(value: Xm30Motion | undefined): value is Xm30Motion {
  return Boolean(value && fields.every(key => Number.isFinite(value[key])) && Array.isArray(value.turrets)
    && value.turrets.length === 4 && value.turrets.every(Number.isFinite)
    && Math.abs(value.speed) <= 25 && Number.isInteger(value.gear) && value.gear >= 0 && value.gear <= 2
    && value.hp >= 0 && value.hp <= 1000);
}
export function validXm30Request(value: Xm30Request | undefined): value is Xm30Request {
  return Boolean(value && token(value.id) && token(value.request) && (value.motion === undefined || validMotion(value.motion)));
}
export function validSharedXm30(value: SharedXm30 | undefined): value is SharedXm30 {
  return Boolean(value && token(value.id) && typeof value.area === 'string' && value.area.length <= 32 && /^(-?\d+:-?\d+)?$/.test(value.area)
    && validMotion(value.motion) && (value.seat === undefined || (value.seat && token(value.seat.player) && token(value.seat.request))));
}

type Rider = { id: string; pose?: { x: number; y: number; z: number; hp: number; area?: string; ride?: Xm30Request } };
export function chooseXm30Driver(car: SharedXm30, riders: readonly Rider[], ground: number) {
  let candidate: Rider | undefined;
  for (const rider of riders) {
    const { id, pose } = rider;
    const request = pose?.ride;
    if (!pose || pose.hp <= 0 || (pose.area ?? '') !== car.area || !validXm30Request(request) || request.id !== car.id) continue;
    if (id === car.seat?.player && request.request === car.seat.request) return rider;
    if (!candidate && !request.motion && Math.abs(pose.y - ground) < 2
      && Math.hypot(pose.x - car.motion.x, pose.z - car.motion.z) < 5.5) candidate = rider;
  }
  return candidate;
}
