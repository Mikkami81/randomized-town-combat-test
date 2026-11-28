import type { NavPoint } from './cqb-navigation';

export function* shortenRoute(from: NavPoint, route: readonly NavPoint[],
  canShortcut: (start: NavPoint, end: NavPoint, replaced: readonly NavPoint[]) => boolean,
  lookAhead = 8): Generator<void, NavPoint[]> {
  const result: NavPoint[] = [];
  for (let first = 0; first < route.length;) {
    let next = Math.min(first + lookAhead, route.length - 1);
    for (; next > first; next--) {
      yield;
      if (canShortcut(from, route[next], route.slice(first, next + 1))) break;
    }
    from = route[next];
    result.push(from);
    first = next + 1;
  }
  return result;
}
