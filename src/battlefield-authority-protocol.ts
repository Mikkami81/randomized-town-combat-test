import type { AuthorityCommand, AuthorityEffect } from './battlefield-authority';
import type { BattlefieldAuthorityFrame } from './battlefield-authority-frame';
import type { AuthorityMatchSetup } from './battlefield-authority-match';
import type { MapId } from './config';
import type { Settings } from './settings';
import type { RangeCombat } from './combat';
import type { CityChunk } from './cqb';
import type { SquadStatus } from './squad-first';
import type { TacticalPlayerDebug } from './tactical-player';
import type { VehicleDebugRoute } from './xm30';

export const battlefieldAuthorityVersion = 3;
type Versioned = { version: typeof battlefieldAuthorityVersion };
export type AuthorityBotDebug = { chunk: CityChunk; routes: ReturnType<RangeCombat['botDebugRoutes']>; vehicles: VehicleDebugRoute[]; player?: TacticalPlayerDebug };

export type AuthorityRequest = Versioned & (
  { kind: 'init'; map: MapId; seed: string; settings: Settings; environmentTime: number; match?: AuthorityMatchSetup }
  | { kind: 'command'; sequence: number; command: AuthorityCommand }
  | { kind: 'run'; running: boolean }
  | { kind: 'cityReady'; x: number; z: number }
  | { kind: 'botDebug'; request: number; enabled: boolean }
  | { kind: 'squadStatus'; request: number }
  | { kind: 'recycle'; buffer: ArrayBuffer }
);

export type AuthorityEvent = { sequence: number; tick: number; effect: AuthorityEffect };
export type AuthorityResponse = Versioned & (
  { kind: 'progress'; message: string }
  | { kind: 'ready' }
  | { kind: 'frame'; frame: BattlefieldAuthorityFrame }
  | { kind: 'botDebug'; request: number; sample: AuthorityBotDebug }
  | { kind: 'squadStatus'; request: number; squads: SquadStatus[] }
  | { kind: 'events'; events: AuthorityEvent[] }
  | { kind: 'error'; message: string }
);
