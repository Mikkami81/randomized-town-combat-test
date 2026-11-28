import type { PerceptionRequest, PerceptionResult } from './bot-perception';

self.onmessage = ({ data }: MessageEvent<PerceptionRequest>) => {
  const start = performance.now();
  const { actors, observers, radiusSquared } = data;
  const packed: number[] = [];
  for (const offset of observers) {
    const candidates: { id: number; distance: number }[] = [];
    for (let other = 0; other < actors.length; other += 5) {
      if (actors[other + 4] === actors[offset + 4]) continue;
      const distance = (actors[other + 1] - actors[offset + 1]) ** 2
        + (actors[other + 2] - actors[offset + 2]) ** 2 + (actors[other + 3] - actors[offset + 3]) ** 2;
      // Nearby fights use the current simulation's candidate ordering.
      if (distance <= 45 ** 2) {
        candidates.length = 0;
        break;
      }
      if (distance <= radiusSquared) candidates.push({ id: actors[other], distance });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    packed.push(actors[offset], candidates.length);
    for (const candidate of candidates) packed.push(candidate.id);
  }
  const result: PerceptionResult = { candidates: Uint32Array.from(packed), computeMs: performance.now() - start,
    startedAt: performance.timeOrigin + start };
  self.postMessage(result, { transfer: [result.candidates.buffer] });
};
