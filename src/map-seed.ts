import { fixedRegionSeed, plannedCityPrefix, townBattlePrefix, type MapId } from './config';

export function resolveMapSeed(map: MapId, input: string, multiplayer = false) {
  if (map === 'cqb') return '';
  const entered = input.trim();
  if (entered) return (!multiplayer && map === 'random' || map === 'encounter') && !entered.startsWith(townBattlePrefix)
    ? townBattlePrefix + entered : entered;
  if (map === 'cityplan' || map === 'push' || map === 'elimination') return fixedRegionSeed;
  const random = Array.from(crypto.getRandomValues(new Uint32Array(2)),
    part => part.toString(16).padStart(8, '0')).join('');
  return (multiplayer && map === 'random' ? plannedCityPrefix : townBattlePrefix) + random;
}

export const citySeedPlaceholder = '留空生成新城镇 · 输入种子复现地图';
