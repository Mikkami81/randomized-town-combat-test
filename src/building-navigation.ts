import type { Block } from './arena';

export type Doorway = {
  x: number; y: number; z: number; dx: number; dz: number; width: number;
};
export type InteriorWaypoint = Pick<Doorway, 'x' | 'y' | 'z'>;
export type CoverSlot = { nx: number; nz: number; offset: number };

export const doorwayApproach = .85;
export function passedDoorway(position: InteriorWaypoint, guide: InteriorWaypoint, onward: InteriorWaypoint | undefined,
  clear: (from: InteriorWaypoint, to: InteriorWaypoint) => boolean) {
  const gap = Math.hypot(position.x - guide.x, position.y - guide.y, position.z - guide.z);
  return gap <= .08 || gap <= .22 && onward !== undefined && clear(position, onward);
}

export function doorwayEnds(door: Doorway) {
  return [-1, 1].map(side => ({
    x: door.x + door.dx * side * doorwayApproach, y: door.y,
    z: door.z + door.dz * side * doorwayApproach, doorway: true as const,
  }));
}

export class DoorwayIndex {
  private readonly cells = new Map<string, Doorway[]>();
  private readonly size = 12;

  add(door: Doorway) {
    const w = Math.abs(door.dz) * door.width / 2 + .2;
    const d = Math.abs(door.dx) * door.width / 2 + .2;
    for (let x = Math.floor((door.x - w) / this.size); x <= Math.floor((door.x + w) / this.size); x++) {
      for (let z = Math.floor((door.z - d) / this.size); z <= Math.floor((door.z + d) / this.size); z++) {
        const key = x + ':' + z;
        const cell = this.cells.get(key);
        if (cell) cell.push(door);
        else this.cells.set(key, [door]);
      }
    }
  }

  allows(from: InteriorWaypoint, to: InteriorWaypoint) {
    const dx = to.x - from.x, dz = to.z - from.z;
    for (let x = Math.floor(Math.min(from.x, to.x) / this.size); x <= Math.floor(Math.max(from.x, to.x) / this.size); x++) {
      for (let z = Math.floor(Math.min(from.z, to.z) / this.size); z <= Math.floor(Math.max(from.z, to.z) / this.size); z++) {
        const cell = this.cells.get(x + ':' + z);
        if (!cell) continue;
        for (const door of cell) {
          const axial = dx * door.dx + dz * door.dz;
          if (Math.abs(axial) < 1e-6) continue;
          const t = ((door.x - from.x) * door.dx + (door.z - from.z) * door.dz) / axial;
          if (t < 0 || t > 1 || Math.abs(from.y + (to.y - from.y) * t - door.y) > .48) continue;
          const offset = (from.x + dx * t - door.x) * door.dz - (from.z + dz * t - door.z) * door.dx;
          if (Math.abs(offset) > door.width / 2 + .15) continue;
          // Allow small movement and trail-sampling errors while keeping the passage straight.
          if (Math.abs(offset) > .24 || Math.abs(dx * door.dz - dz * door.dx) > Math.abs(axial) * .28) return false;
        }
      }
    }
    return true;
  }
}

export function markCoverSlots(block: Block): CoverSlot[] {
  const slots: CoverSlot[] = [];
  for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const usable = Math.max(0, (nx ? block.depth : block.width) - .7);
    const count = 1 + Math.floor((usable + 1e-6) / .8);
    for (let i = 0; i < count; i++) {
      slots.push({ nx, nz, offset: count > 1 ? usable * (i / (count - 1) - .5) : 0 });
    }
  }
  return slots;
}
