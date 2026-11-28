import { MathUtils } from 'three';

export const daySeconds = 20 * 60;

export function initialEnvironmentTime(sharedSeed?: string) {
  if (sharedSeed === undefined) return Math.random() * daySeconds;
  // Match members derive the same starting phase from their shared world seed.
  let hash = 2166136261;
  for (const character of sharedSeed) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return (hash >>> 0) / 4294967296 * daySeconds;
}

export function daylightAt(time: number) {
  const phase = ((time + 76) % daySeconds + daySeconds) % daySeconds;
  const arc = phase / daySeconds * Math.PI * 2;
  const elevation = Math.sin(arc);
  return { arc, elevation, daylight: MathUtils.smoothstep(elevation, -.12, .12), night: phase >= daySeconds / 2 };
}
