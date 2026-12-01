import type { UrbanRect } from './cqb';

export function alleyPaving(buildings: readonly UrbanRect[]) {
  const paving: UrbanRect[] = [];
  for (const axis of ['x', 'z'] as const) {
    const across = axis === 'x' ? 'w' : 'd', along = axis === 'x' ? 'z' : 'x';
    const length = axis === 'x' ? 'd' : 'w';
    const ordered = [...buildings].sort((a, b) => a[axis] - b[axis]);
    for (const [i, a] of ordered.entries()) for (let j = i + 1; j < ordered.length; j++) {
      const b = ordered[j];
      if (b[axis] - a[axis] > 17) break;
      const near = a[axis] + a[across] / 2, far = b[axis] - b[across] / 2;
      const gap = far - near;
      if (gap < 2.4 || gap > 7) continue;
      const start = Math.max(a[along] - a[length] / 2, b[along] - b[length] / 2);
      const end = Math.min(a[along] + a[length] / 2, b[along] + b[length] / 2);
      if (end - start < 3.5) continue;
      paving.push(axis === 'x'
        ? { x: (near + far) / 2, z: (start + end) / 2, w: gap - .38, d: end - start }
        : { x: (start + end) / 2, z: (near + far) / 2, w: end - start, d: gap - .38 });
    }
  }
  return paving;
}
