import type {
  CardinalDirection,
  MonsterAiState,
  MonsterSkillKind,
  MonsterSpeciesId,
  MonsterTierId,
  PlayerGender,
  QuestHudState,
  SeasonWorldId,
  WorldId,
} from '../game/types';

export interface RoomPlayerSummary {
  id: string;
  name: string;
  gender: PlayerGender;
  worldId: WorldId;
  x: number;
  y: number;
  facing: CardinalDirection;
  isMoving: boolean;
  walkPhase: number;
  hp: number;
  maxHp: number;
  shieldHp: number;
  level: number;
  powerPoints: number;
  kills: number;
  pvpKills: number;
  evolutionLabel: string;
  attackDamage: number;
  defensePct: number;
  invulnTimer: number;
  hitFlashTimer: number;
  dead: boolean;
}

export interface AllianceRequest {
  fromId: string;
  fromName: string;
  toId: string;
  createdAt: number;
}

export interface SyncedMonsterState {
  id: string;
  species: MonsterSpeciesId;
  tier: MonsterTierId;
  worldId: WorldId;
  x: number;
  y: number;
  homeX: number;
  homeY: number;
  facing: CardinalDirection;
  hp: number;
  maxHp: number;
  aiState: MonsterAiState;
  stateTimer: number;
  activeSkillKind: MonsterSkillKind;
  teleportTargetX: number;
  teleportTargetY: number;
  chargeDirX: number;
  chargeDirY: number;
  isSprinting: boolean;
  walkPhase: number;
  hitFlashTimer: number;
  slowTimer: number;
  stunTimer: number;
  dead: boolean;
  koTimer: number;
}

export type ClientToServerMessage =
  | {
      type: 'room:create';
      playerName: string;
      gender: PlayerGender;
      worldId: SeasonWorldId;
      roomCode?: string;
    }
  | {
      type: 'room:join';
      roomCode: string;
      playerName: string;
      gender: PlayerGender;
    }
  | {
      type: 'room:leave';
    }
  | {
      type: 'player:sync';
      worldId: WorldId;
      x: number;
      y: number;
      facing: CardinalDirection;
      isMoving: boolean;
      walkPhase: number;
      gender: PlayerGender;
      level: number;
      maxHp: number;
      shieldHp: number;
      powerPoints: number;
      kills: number;
      evolutionLabel: string;
      attackDamage: number;
      defensePct: number;
    }
  | {
      type: 'player:heal';
      amount: number;
      shieldHp?: number;
    }
  | {
      type: 'player:respawn';
      worldId: WorldId;
      x: number;
      y: number;
    }
  | {
      type: 'player:action';
      worldId: WorldId;
      action: 'slash' | 'skill';
      x: number;
      y: number;
      aimAngle: number;
      skillId?: string;
      skillLevel?: number;
    }
  | {
      type: 'combat:hit_monster';
      worldId: WorldId;
      monsterId: string;
      damage: number;
      pushX: number;
      pushY: number;
      knockback: number;
      slowPct?: number;
      slowDuration?: number;
      stunDuration?: number;
      textColor?: string;
      particleColor?: string;
    }
  | {
      type: 'combat:hit_player';
      worldId: WorldId;
      targetId: string;
      damage: number;
      pushX: number;
      pushY: number;
      knockback: number;
      textColor?: string;
      particleColor?: string;
    }
  | {
      type: 'alliance:request';
      targetId: string;
    }
  | {
      type: 'alliance:respond';
      fromId: string;
      accept: boolean;
    }
  | {
      type: 'alliance:break';
      targetId: string;
    }
  | {
      type: 'party:teleport';
      worldId: WorldId;
      targetIds: string[];
      toX: number;
      toY: number;
    }
  | {
      type: 'quest:join_teammates';
    };

export type ServerToClientMessage =
  | {
      type: 'room:joined';
      roomCode: string;
      playerId: string;
      hostId: string;
      seed: number;
      gateSalt: number;
      worldId: WorldId;
      players: RoomPlayerSummary[];
      alliances: [string, string][];
      pendingRequests: AllianceRequest[];
      monsters: SyncedMonsterState[];
      quest?: QuestHudState | null;
    }
  | {
      type: 'room:error';
      message: string;
    }
  | {
      type: 'room:state';
      hostId: string;
      players: RoomPlayerSummary[];
      alliances: [string, string][];
      pendingRequests: AllianceRequest[];
    }
  | {
      type: 'world:snapshot';
      worldId: WorldId;
      players: RoomPlayerSummary[];
      monsters: SyncedMonsterState[];
      quest?: QuestHudState | null;
    }
  | {
      type: 'player:action';
      playerId: string;
      worldId: WorldId;
      action: 'slash' | 'skill';
      x: number;
      y: number;
      aimAngle: number;
      skillId?: string;
      skillLevel?: number;
    }
  | {
      type: 'monster:damaged';
      worldId: WorldId;
      monsterId: string;
      hp: number;
      maxHp: number;
      x: number;
      y: number;
      damage: number;
      attackerId: string;
      textColor?: string;
      particleColor?: string;
    }
  | {
      type: 'monster:killed';
      worldId: WorldId;
      monsterId: string;
      killerId: string;
      killerName: string;
      rewards: Record<string, number>;
    }
  | {
      type: 'monster:fx';
      worldId: WorldId;
      kind: 'projectile' | 'heal' | 'teleport' | 'skill';
      monsterId: string;
      x: number;
      y: number;
      vx?: number;
      vy?: number;
      damage?: number;
      color?: string;
      radius?: number;
      amount?: number;
      phase?: 'out' | 'in';
      skill?: MonsterSkillKind;
    }
  | {
      type: 'player:damaged';
      worldId: WorldId;
      targetId: string;
      attackerId: string | null;
      attackerName: string | null;
      damage: number;
      hp: number;
      maxHp: number;
      shieldHp: number;
      sourceX: number;
      sourceY: number;
      textColor?: string;
      particleColor?: string;
      died: boolean;
      isPvp: boolean;
    }
  | {
      type: 'alliance:notice';
      text: string;
      kind: 'info' | 'ally' | 'break';
    }
  | {
      type: 'party:teleport';
      worldId: WorldId;
      toX: number;
      toY: number;
      fromName: string;
    }
  | {
      type: 'quest:completed';
      questId: string;
      title: string;
      rewardPowerPoints: number;
      rewardsByPlayer: Record<string, number>;
    };

export function makeAllianceKey(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export function arePlayersAllied(
  alliances: readonly [string, string][],
  a: string,
  b: string
): boolean {
  if (a === b) return true;
  for (let i = 0; i < alliances.length; i++) {
    const [p1, p2] = alliances[i];
    if ((p1 === a && p2 === b) || (p1 === b && p2 === a)) {
      return true;
    }
  }
  return false;
}
