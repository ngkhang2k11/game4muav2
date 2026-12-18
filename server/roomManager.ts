import { ChunkManager } from '../src/game/chunkManager.ts';
import { hasCollisionAt } from '../src/game/collision.ts';
import {
  ALL_WORLD_IDS,
  DEFAULT_WORLD_SEED,
  PLAYER_BASE_DAMAGE,
  PLAYER_HITBOX_WIDTH,
  PLAYER_INVULN_DURATION,
  PLAYER_MAX_HP,
  WORLD_ORDER,
} from '../src/game/constants.ts';
import { normalizeVector } from '../src/game/math.ts';
import { updateMonsters } from '../src/game/monsters/ai.ts';
import { createPlayer } from '../src/game/player.ts';
import { computeMonsterPowerReward } from '../src/game/progression.ts';
import { QuestSession } from '../src/game/quest/questSystem.ts';
import type {
  CardinalDirection,
  MonsterEntity,
  PlayerGender,
  PlayerState,
  SeasonWorldId,
  WorldId,
} from '../src/game/types.ts';
import { isEyeOfStormBossId } from '../src/game/worlds/eyeOfStorm.ts';
import { createRandomGateSalt } from '../src/game/worlds/gates.ts';
import {
  arePlayersAllied,
  makeAllianceKey,
  type AllianceRequest,
  type ClientToServerMessage,
  type RoomPlayerSummary,
  type ServerToClientMessage,
  type SyncedMonsterState,
} from '../src/multiplayer/types.ts';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS_PER_ROOM = 16;

export interface RoomSocket {
  readonly readyState: number;
  readonly OPEN: number;
  send(data: string): void;
}

function createRandomId(): string {
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }
  return (
    Math.random().toString(36).slice(2, 10) +
    Math.random().toString(36).slice(2, 10)
  );
}

interface ServerPlayer {
  id: string;
  ws: RoomSocket;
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

interface ServerMonsterProjectile {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  life: number;
  color: string;
}

interface GameRoom {
  code: string;
  hostId: string;
  defaultWorldId: SeasonWorldId;
  seed: number;
  gateSalt: number;
  players: Map<string, ServerPlayer>;
  alliances: Map<string, [string, string]>;
  pendingRequests: AllianceRequest[];
  worlds: Map<WorldId, ChunkManager>;
  monsterDamage: Map<string, Map<string, number>>;
  projectilesByWorld: Map<WorldId, ServerMonsterProjectile[]>;
  questSession: QuestSession;
  questStarted: boolean;
}

interface SocketMeta {
  playerId: string;
  roomCode: string | null;
}

function sanitizePlayerName(raw: string): string {
  const trimmed = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 18);
  return trimmed || 'Lãng Khách';
}

function normalizeRoomCode(raw: string): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

function isValidSeasonWorldId(w: unknown): w is SeasonWorldId {
  return typeof w === 'string' && (WORLD_ORDER as readonly string[]).includes(w);
}

function isValidWorldId(w: unknown): w is WorldId {
  return typeof w === 'string' && (ALL_WORLD_IDS as readonly string[]).includes(w);
}

function isValidGender(g: unknown): g is PlayerGender {
  return g === 'male' || g === 'female';
}

function toPlayerSummary(p: ServerPlayer): RoomPlayerSummary {
  return {
    id: p.id,
    name: p.name,
    gender: p.gender,
    worldId: p.worldId,
    x: Math.round(p.x * 10) / 10,
    y: Math.round(p.y * 10) / 10,
    facing: p.facing,
    isMoving: p.isMoving,
    walkPhase: Math.round(p.walkPhase * 100) / 100,
    hp: Math.round(p.hp),
    maxHp: Math.round(p.maxHp),
    shieldHp: Math.round(p.shieldHp),
    level: p.level,
    powerPoints: p.powerPoints,
    kills: p.kills,
    pvpKills: p.pvpKills,
    evolutionLabel: p.evolutionLabel,
    attackDamage: p.attackDamage,
    defensePct: p.defensePct,
    invulnTimer: Math.round(p.invulnTimer * 100) / 100,
    hitFlashTimer: Math.round(p.hitFlashTimer * 100) / 100,
    dead: p.dead,
  };
}

function toSyncedMonster(m: MonsterEntity): SyncedMonsterState {
  return {
    id: m.id,
    species: m.species,
    tier: m.tier,
    worldId: m.worldId,
    x: Math.round(m.x * 10) / 10,
    y: Math.round(m.y * 10) / 10,
    homeX: Math.round(m.homeX * 10) / 10,
    homeY: Math.round(m.homeY * 10) / 10,
    facing: m.facing,
    hp: Math.round(m.hp),
    maxHp: Math.round(m.maxHp),
    aiState: m.aiState,
    stateTimer: Math.round(m.stateTimer * 100) / 100,
    activeSkillKind: m.activeSkillKind,
    teleportTargetX: Math.round(m.teleportTargetX * 10) / 10,
    teleportTargetY: Math.round(m.teleportTargetY * 10) / 10,
    chargeDirX: Math.round(m.chargeDirX * 100) / 100,
    chargeDirY: Math.round(m.chargeDirY * 100) / 100,
    isSprinting: m.isSprinting,
    walkPhase: Math.round(m.walkPhase * 100) / 100,
    hitFlashTimer: Math.round(m.hitFlashTimer * 100) / 100,
    slowTimer: Math.round(m.slowTimer * 100) / 100,
    stunTimer: Math.round(m.stunTimer * 100) / 100,
    dead: m.dead,
    koTimer: Math.round(m.koTimer * 100) / 100,
  };
}

function toAiPlayerProxy(p: ServerPlayer): PlayerState {
  const base = createPlayer({ x: p.x, y: p.y }, p.gender);
  base.hp = p.dead ? 0 : p.hp;
  base.maxHp = p.maxHp;
  base.level = p.level;
  base.facing = p.facing;
  base.invulnTimer = p.invulnTimer;
  return base;
}

export class MultiplayerRoomManager {
  private readonly rooms = new Map<string, GameRoom>();
  private readonly sockets = new Map<RoomSocket, SocketMeta>();

  getRoomCount(): number {
    return this.rooms.size;
  }

  registerConnection(ws: RoomSocket): void {
    const playerId = createRandomId().slice(0, 12);
    this.sockets.set(ws, { playerId, roomCode: null });
  }

  handleDisconnect(ws: RoomSocket): void {
    this.leaveRoom(ws);
    this.sockets.delete(ws);
  }

  private send(ws: RoomSocket, msg: ServerToClientMessage): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private broadcastRoom(
    room: GameRoom,
    msg: ServerToClientMessage,
    excludeId?: string
  ): void {
    const payload = JSON.stringify(msg);
    for (const p of room.players.values()) {
      if (excludeId && p.id === excludeId) continue;
      if (p.ws.readyState === p.ws.OPEN) {
        p.ws.send(payload);
      }
    }
  }

  private broadcastWorld(
    room: GameRoom,
    worldId: WorldId,
    msg: ServerToClientMessage,
    excludeId?: string
  ): void {
    const payload = JSON.stringify(msg);
    for (const p of room.players.values()) {
      if (p.worldId !== worldId) continue;
      if (excludeId && p.id === excludeId) continue;
      if (p.ws.readyState === p.ws.OPEN) {
        p.ws.send(payload);
      }
    }
  }

  private getOrCreateWorldChunks(room: GameRoom, worldId: WorldId): ChunkManager {
    let chunks = room.worlds.get(worldId);
    if (!chunks) {
      chunks = new ChunkManager(worldId, room.seed);
      chunks.setGateSalt(room.gateSalt);
      const spawn = chunks.getSpawnPoint();
      chunks.updateAroundPosition(spawn.x, spawn.y);
      room.worlds.set(worldId, chunks);
    }
    return chunks;
  }

  private getPlayersInQuest(room: GameRoom): ServerPlayer[] {
    const list: ServerPlayer[] = [];
    for (const p of room.players.values()) {
      if (p.worldId === 'quest') list.push(p);
    }
    return list;
  }

  private getQuestAverageLevel(playersInQuest: readonly ServerPlayer[]): number {
    if (playersInQuest.length === 0) return 1;
    let sum = 0;
    for (let i = 0; i < playersInQuest.length; i++) {
      sum += playersInQuest[i].level;
    }
    return Math.max(1, Math.round(sum / playersInQuest.length));
  }

  private ensureQuestWorldActive(room: GameRoom): ChunkManager {
    const chunks = this.getOrCreateWorldChunks(room, 'quest');
    const playersInQuest = this.getPlayersInQuest(room);
    if (
      playersInQuest.length > 0 &&
      (!room.questStarted ||
        (chunks.monsters.length === 0 &&
          !room.questSession.completed &&
          room.questSession.activeMonsterIds.size === 0))
    ) {
      room.questStarted = true;
      const avgLevel = this.getQuestAverageLevel(playersInQuest);
      const spawned = room.questSession.startQuest(
        room.questSession.cycle,
        avgLevel,
        chunks,
        playersInQuest.length
      );
      for (let i = 0; i < spawned.length; i++) {
        chunks.monsters.push(spawned[i]);
      }
    }
    return chunks;
  }

  private generateUniqueRoomCode(): string {
    for (let attempt = 0; attempt < 40; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) {
        code +=
          ROOM_CODE_ALPHABET[
            Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)
          ];
      }
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    return createRandomId().slice(0, 6).toUpperCase();
  }

  private broadcastRoomState(room: GameRoom): void {
    const players = Array.from(room.players.values()).map(toPlayerSummary);
    const alliances = Array.from(room.alliances.values());
    this.broadcastRoom(room, {
      type: 'room:state',
      hostId: room.hostId,
      players,
      alliances,
      pendingRequests: room.pendingRequests,
    });
  }

  private getRoomForSocket(
    ws: RoomSocket
  ): { room: GameRoom; player: ServerPlayer; meta: SocketMeta } | null {
    const meta = this.sockets.get(ws);
    if (!meta || !meta.roomCode) return null;
    const room = this.rooms.get(meta.roomCode);
    if (!room) return null;
    const player = room.players.get(meta.playerId);
    if (!player) return null;
    return { room, player, meta };
  }

  handleMessage(ws: RoomSocket, raw: string): void {
    let msg: ClientToServerMessage;
    try {
      msg = JSON.parse(raw) as ClientToServerMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'room:create':
        this.createRoom(ws, msg);
        break;
      case 'room:join':
        this.joinRoom(ws, msg);
        break;
      case 'room:leave':
        this.leaveRoom(ws);
        break;
      case 'player:sync':
        this.handlePlayerSync(ws, msg);
        break;
      case 'player:heal':
        this.handlePlayerHeal(ws, msg);
        break;
      case 'player:respawn':
        this.handlePlayerRespawn(ws, msg);
        break;
      case 'player:action':
        this.handlePlayerAction(ws, msg);
        break;
      case 'combat:hit_monster':
        this.handleHitMonster(ws, msg);
        break;
      case 'combat:hit_player':
        this.handleHitPlayer(ws, msg);
        break;
      case 'alliance:request':
        this.handleAllianceRequest(ws, msg);
        break;
      case 'alliance:respond':
        this.handleAllianceRespond(ws, msg);
        break;
      case 'alliance:break':
        this.handleAllianceBreak(ws, msg);
        break;
      case 'party:teleport':
        this.handlePartyTeleport(ws, msg);
        break;
      case 'quest:join_teammates':
        this.handleJoinTeammatesQuest(ws);
        break;
    }
  }

  private createRoom(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'room:create' }>
  ): void {
    const meta = this.sockets.get(ws);
    if (!meta) return;
    if (meta.roomCode) {
      this.leaveRoom(ws);
    }

    const worldId: SeasonWorldId = isValidSeasonWorldId(msg.worldId)
      ? msg.worldId
      : 'spring';
    const gender: PlayerGender = isValidGender(msg.gender) ? msg.gender : 'male';
    const name = sanitizePlayerName(msg.playerName);
    const requestedCode = msg.roomCode ? normalizeRoomCode(msg.roomCode) : '';
    const code =
      requestedCode.length >= 4 && !this.rooms.has(requestedCode)
        ? requestedCode
        : this.generateUniqueRoomCode();

    const room: GameRoom = {
      code,
      hostId: meta.playerId,
      defaultWorldId: worldId,
      seed: DEFAULT_WORLD_SEED,
      gateSalt: createRandomGateSalt(),
      players: new Map(),
      alliances: new Map(),
      pendingRequests: [],
      worlds: new Map(),
      monsterDamage: new Map(),
      projectilesByWorld: new Map(),
      questSession: new QuestSession(),
      questStarted: false,
    };

    const chunks = this.getOrCreateWorldChunks(room, worldId);
    const spawn = chunks.getSpawnPoint();

    const player: ServerPlayer = {
      id: meta.playerId,
      ws,
      name,
      gender,
      worldId,
      x: spawn.x,
      y: spawn.y,
      facing: 'down',
      isMoving: false,
      walkPhase: 0,
      hp: PLAYER_MAX_HP,
      maxHp: PLAYER_MAX_HP,
      shieldHp: 0,
      level: 1,
      powerPoints: 0,
      kills: 0,
      pvpKills: 0,
      evolutionLabel: 'Tân Binh',
      attackDamage: PLAYER_BASE_DAMAGE,
      defensePct: 0,
      invulnTimer: 0,
      hitFlashTimer: 0,
      dead: false,
    };

    room.players.set(player.id, player);
    this.rooms.set(code, room);
    meta.roomCode = code;

    this.send(ws, {
      type: 'room:joined',
      roomCode: code,
      playerId: player.id,
      hostId: room.hostId,
      seed: room.seed,
      gateSalt: room.gateSalt,
      worldId,
      players: [toPlayerSummary(player)],
      alliances: [],
      pendingRequests: [],
      monsters: chunks.monsters.map(toSyncedMonster),
    });
  }

  private joinRoom(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'room:join' }>
  ): void {
    const meta = this.sockets.get(ws);
    if (!meta) return;

    const code = normalizeRoomCode(msg.roomCode);
    if (code.length < 4) {
      this.send(ws, {
        type: 'room:error',
        message: 'Mã phòng không hợp lệ.',
      });
      return;
    }

    const room = this.rooms.get(code);
    if (!room) {
      this.send(ws, {
        type: 'room:error',
        message: `Không tìm thấy phòng "${code}".`,
      });
      return;
    }

    if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
      this.send(ws, {
        type: 'room:error',
        message: 'Phòng đã đầy (tối đa 16 người chơi).',
      });
      return;
    }

    if (meta.roomCode) {
      this.leaveRoom(ws);
    }

    const host = room.players.get(room.hostId);
    const startWorld = host?.worldId ?? room.defaultWorldId;
    const chunks = this.getOrCreateWorldChunks(room, startWorld);
    const spawn = chunks.getSpawnPoint();
    const gender: PlayerGender = isValidGender(msg.gender) ? msg.gender : 'male';
    const name = sanitizePlayerName(msg.playerName);

    const player: ServerPlayer = {
      id: meta.playerId,
      ws,
      name,
      gender,
      worldId: startWorld,
      x: spawn.x + ((room.players.size % 3) - 1) * 20,
      y: spawn.y + 18,
      facing: 'down',
      isMoving: false,
      walkPhase: 0,
      hp: PLAYER_MAX_HP,
      maxHp: PLAYER_MAX_HP,
      shieldHp: 0,
      level: 1,
      powerPoints: 0,
      kills: 0,
      pvpKills: 0,
      evolutionLabel: 'Tân Binh',
      attackDamage: PLAYER_BASE_DAMAGE,
      defensePct: 0,
      invulnTimer: 0,
      hitFlashTimer: 0,
      dead: false,
    };

    room.players.set(player.id, player);
    meta.roomCode = code;

    const allPlayers = Array.from(room.players.values()).map(toPlayerSummary);
    const alliances = Array.from(room.alliances.values());
    const questPlayers = this.getPlayersInQuest(room);

    this.send(ws, {
      type: 'room:joined',
      roomCode: code,
      playerId: player.id,
      hostId: room.hostId,
      seed: room.seed,
      gateSalt: room.gateSalt,
      worldId: startWorld,
      players: allPlayers,
      alliances,
      pendingRequests: room.pendingRequests,
      monsters: chunks.monsters.map(toSyncedMonster),
      quest:
        startWorld === 'quest'
          ? room.questSession.toHudState(questPlayers.length)
          : null,
    });

    this.broadcastRoomState(room);
    this.broadcastRoom(
      room,
      {
        type: 'alliance:notice',
        text: `${player.name} đã vào phòng!`,
        kind: 'info',
      },
      player.id
    );
  }

  private leaveRoom(ws: RoomSocket): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player, meta } = ctx;

    room.players.delete(player.id);
    meta.roomCode = null;

    for (const [key, pair] of room.alliances.entries()) {
      if (pair[0] === player.id || pair[1] === player.id) {
        room.alliances.delete(key);
      }
    }
    room.pendingRequests = room.pendingRequests.filter(
      (req) => req.fromId !== player.id && req.toId !== player.id
    );

    if (room.players.size === 0) {
      for (const chunks of room.worlds.values()) {
        chunks.unloadAll();
      }
      this.rooms.delete(room.code);
      return;
    }

    if (room.hostId === player.id) {
      const nextHost = room.players.values().next().value;
      if (nextHost) {
        room.hostId = nextHost.id;
      }
    }

    this.broadcastRoomState(room);
    this.broadcastRoom(room, {
      type: 'alliance:notice',
      text: `${player.name} đã rời phòng.`,
      kind: 'info',
    });
  }

  private handlePlayerSync(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'player:sync' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;

    const prevWorld = player.worldId;
    if (isValidWorldId(msg.worldId)) {
      player.worldId = msg.worldId;
    }
    if (Number.isFinite(msg.x)) player.x = msg.x;
    if (Number.isFinite(msg.y)) player.y = msg.y;
    player.facing = msg.facing;
    player.isMoving = Boolean(msg.isMoving);
    if (Number.isFinite(msg.walkPhase)) player.walkPhase = msg.walkPhase;
    if (isValidGender(msg.gender)) player.gender = msg.gender;

    if (Number.isFinite(msg.level)) {
      player.level = Math.max(1, Math.min(50, Math.trunc(msg.level)));
    }
    if (Number.isFinite(msg.maxHp) && msg.maxHp >= 50) {
      const newMax = Math.round(msg.maxHp);
      if (newMax > player.maxHp && !player.dead) {
        player.hp = Math.min(newMax, player.hp + (newMax - player.maxHp));
      }
      player.maxHp = newMax;
      if (player.hp > player.maxHp) player.hp = player.maxHp;
    }
    if (Number.isFinite(msg.shieldHp)) {
      player.shieldHp = Math.max(0, Math.round(msg.shieldHp));
    }
    if (Number.isFinite(msg.powerPoints)) {
      player.powerPoints = Math.max(0, Math.round(msg.powerPoints));
    }
    if (Number.isFinite(msg.kills)) {
      player.kills = Math.max(0, Math.trunc(msg.kills));
    }
    if (typeof msg.evolutionLabel === 'string') {
      player.evolutionLabel = msg.evolutionLabel.slice(0, 24);
    }
    if (Number.isFinite(msg.attackDamage)) {
      player.attackDamage = Math.max(1, Math.round(msg.attackDamage));
    }
    if (Number.isFinite(msg.defensePct)) {
      player.defensePct = Math.max(0, Math.min(80, Math.round(msg.defensePct)));
    }

    if (prevWorld !== player.worldId) {
      if (player.worldId === 'quest') {
        const qChunks = this.ensureQuestWorldActive(room);
        const qPlayers = this.getPlayersInQuest(room);
        this.send(ws, {
          type: 'world:snapshot',
          worldId: 'quest',
          players: qPlayers.map(toPlayerSummary),
          monsters: qChunks.monsters.map(toSyncedMonster),
          quest: room.questSession.toHudState(qPlayers.length),
        });
      } else {
        this.getOrCreateWorldChunks(room, player.worldId);
      }
      this.broadcastRoomState(room);
    }
  }

  private handlePlayerHeal(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'player:heal' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { player } = ctx;
    if (player.dead || player.hp <= 0) return;

    if (Number.isFinite(msg.amount) && msg.amount > 0) {
      player.hp = Math.min(player.maxHp, player.hp + Math.round(msg.amount));
    }
    if (msg.shieldHp !== undefined && Number.isFinite(msg.shieldHp)) {
      player.shieldHp = Math.max(player.shieldHp, Math.round(msg.shieldHp));
    }
  }

  private handlePlayerRespawn(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'player:respawn' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;

    if (isValidWorldId(msg.worldId)) {
      player.worldId = msg.worldId;
    }
    if (Number.isFinite(msg.x)) player.x = msg.x;
    if (Number.isFinite(msg.y)) player.y = msg.y;

    player.dead = false;
    player.hp = player.maxHp;
    player.shieldHp = 0;
    player.invulnTimer = 1.0;
    player.hitFlashTimer = 0;
    this.broadcastRoomState(room);
  }

  private handlePlayerAction(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'player:action' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    if (player.dead) return;

    this.broadcastWorld(
      room,
      player.worldId,
      {
        type: 'player:action',
        playerId: player.id,
        worldId: player.worldId,
        action: msg.action,
        x: msg.x,
        y: msg.y,
        aimAngle: msg.aimAngle,
        skillId: msg.skillId,
        skillLevel: msg.skillLevel,
      },
      player.id
    );
  }

  private handleHitMonster(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'combat:hit_monster' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    if (player.dead || player.hp <= 0) return;
    if (player.worldId !== msg.worldId) return;

    const chunks = this.getOrCreateWorldChunks(room, msg.worldId);
    const monster = chunks.monsters.find((m) => m.id === msg.monsterId);
    if (!monster || monster.dead || monster.rewardClaimed) return;

    const maxAllowedDamage = Math.max(500, player.attackDamage * 40);
    const dmg = Math.max(
      1,
      Math.min(maxAllowedDamage, Math.round(Number(msg.damage) || 1))
    );
    const actualDamage = Math.min(monster.hp, dmg);
    monster.hp = Math.max(0, monster.hp - dmg);
    monster.hitFlashTimer = 0.09;

    if (msg.slowPct && msg.slowDuration) {
      monster.slowPct = Math.max(monster.slowPct, Math.min(0.85, msg.slowPct));
      monster.slowTimer = Math.max(
        monster.slowTimer,
        Math.min(6, msg.slowDuration)
      );
    }
    if (msg.stunDuration && monster.tierRank < 8) {
      const stunScale = monster.tierRank >= 5 ? 0.5 : 1;
      monster.stunTimer = Math.max(
        monster.stunTimer,
        Math.min(3, msg.stunDuration * stunScale)
      );
    }

    if (msg.knockback) {
      const dir = normalizeVector(msg.pushX || 0, msg.pushY || 0);
      const poiseFactor =
        monster.tierRank >= 5 &&
        (monster.aiState === 'skill_windup' ||
          monster.aiState === 'heal' ||
          monster.aiState === 'teleport_out' ||
          monster.aiState === 'teleport_in')
          ? 0.15
          : 1 - monster.knockbackResist;
      const kb = Math.min(350, Math.max(0, msg.knockback));
      monster.knockbackVx = dir.x * kb * poiseFactor;
      monster.knockbackVy = dir.y * kb * poiseFactor;
    }

    let contribMap = room.monsterDamage.get(monster.id);
    if (!contribMap) {
      contribMap = new Map<string, number>();
      room.monsterDamage.set(monster.id, contribMap);
    }
    contribMap.set(player.id, (contribMap.get(player.id) ?? 0) + actualDamage);

    this.broadcastWorld(room, msg.worldId, {
      type: 'monster:damaged',
      worldId: msg.worldId,
      monsterId: monster.id,
      hp: Math.round(monster.hp),
      maxHp: Math.round(monster.maxHp),
      x: Math.round(monster.x),
      y: Math.round(monster.y),
      damage: dmg,
      attackerId: player.id,
      textColor: msg.textColor,
      particleColor: msg.particleColor,
    });

    if (monster.hp <= 0) {
      monster.dead = true;
      monster.rewardClaimed = true;
      monster.koTimer = 0.34;
      chunks.markMonsterDefeated(monster, !isEyeOfStormBossId(monster.id));

      const rewards: Record<string, number> = {};
      const alliances = Array.from(room.alliances.values());

      for (const [contribId, dealt] of contribMap.entries()) {
        if (dealt <= 0) continue;
        const cp = room.players.get(contribId);
        if (!cp) continue;
        const fullReward = computeMonsterPowerReward(
          monster.powerReward,
          monster.tier,
          cp.level
        );
        const isKillerOrAlly =
          contribId === player.id || arePlayersAllied(alliances, player.id, contribId);
        const finalReward = isKillerOrAlly
          ? fullReward
          : Math.max(1, Math.round(fullReward * 0.75));
        rewards[contribId] = finalReward;
      }

      room.monsterDamage.delete(monster.id);

      this.broadcastWorld(room, msg.worldId, {
        type: 'monster:killed',
        worldId: msg.worldId,
        monsterId: monster.id,
        killerId: player.id,
        killerName: player.name,
        rewards,
      });

      if (msg.worldId === 'quest') {
        const playersInQuest = this.getPlayersInQuest(room);
        const avgLevel = this.getQuestAverageLevel(playersInQuest);
        const outcome = room.questSession.onMonsterKilled(
          monster.id,
          avgLevel,
          chunks
        );
        for (let i = 0; i < outcome.newMonsters.length; i++) {
          chunks.monsters.push(outcome.newMonsters[i]);
        }
        if (outcome.waveAdvanced) {
          this.broadcastWorld(room, 'quest', {
            type: 'alliance:notice',
            text: `Nhiệm vụ: Làn sóng ${room.questSession.wave}/${room.questSession.trial.waves.length} xuất hiện!`,
            kind: 'ally',
          });
        } else if (outcome.questCompleted) {
          const rewardsByPlayer: Record<string, number> = {};
          for (let i = 0; i < playersInQuest.length; i++) {
            const qp = playersInQuest[i];
            rewardsByPlayer[qp.id] = outcome.rewardPowerPoints;
            if (!qp.dead) {
              qp.hp = qp.maxHp;
            }
          }
          this.broadcastWorld(room, 'quest', {
            type: 'quest:completed',
            questId: room.questSession.trial.id,
            title: outcome.questTitle,
            rewardPowerPoints: outcome.rewardPowerPoints,
            rewardsByPlayer,
          });
          this.broadcastWorld(room, 'quest', {
            type: 'alliance:notice',
            text: `Hoàn thành "${outcome.questTitle}"! Mỗi đồng đội nhận +${outcome.rewardPowerPoints} SM.`,
            kind: 'ally',
          });
        }
      }
    } else if (
      monster.aiState === 'idle' ||
      monster.aiState === 'patrol' ||
      monster.aiState === 'return'
    ) {
      monster.aiState = 'chase';
    }
  }

  private handleHitPlayer(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'combat:hit_player' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    if (player.dead || player.hp <= 0) return;

    const target = room.players.get(msg.targetId);
    if (!target || target.id === player.id) return;
    if (target.dead || target.hp <= 0) return;
    if (target.worldId !== player.worldId || player.worldId !== msg.worldId) {
      return;
    }

    // Core rule: Allied players NEVER deal damage to each other
    const alliances = Array.from(room.alliances.values());
    if (arePlayersAllied(alliances, player.id, target.id)) {
      return;
    }

    if (target.invulnTimer > 0) return;

    const dist = Math.hypot(target.x - player.x, target.y - player.y);
    if (dist > 460) return;

    const maxAllowedDamage = Math.max(140, player.attackDamage * 14);
    const rawDamage = Math.max(
      1,
      Math.min(maxAllowedDamage, Math.round(Number(msg.damage) || 1))
    );

    this.damageServerPlayer(
      room,
      target,
      rawDamage,
      player.x,
      player.y,
      player,
      msg.textColor,
      msg.particleColor,
      true
    );
  }

  private damageServerPlayer(
    room: GameRoom,
    target: ServerPlayer,
    rawDamage: number,
    sourceX: number,
    sourceY: number,
    attacker: ServerPlayer | null,
    textColor: string | undefined,
    particleColor: string | undefined,
    isPvp: boolean
  ): boolean {
    if (target.invulnTimer > 0 || target.dead || target.hp <= 0) {
      return false;
    }

    const defenseRatio = Math.max(0, Math.min(0.65, target.defensePct / 100));
    const mitigated = Math.max(1, Math.round(rawDamage * (1 - defenseRatio)));

    let hpDamage = mitigated;
    if (target.shieldHp > 0) {
      const absorbed = Math.min(target.shieldHp, hpDamage);
      target.shieldHp -= absorbed;
      hpDamage -= absorbed;
    }

    target.hp = Math.max(0, target.hp - hpDamage);
    target.invulnTimer = isPvp ? 0.52 : PLAYER_INVULN_DURATION;
    target.hitFlashTimer = 0.14;

    const died = target.hp <= 0;
    if (died) {
      target.dead = true;
      if (isPvp && attacker) {
        attacker.pvpKills += 1;
        this.broadcastRoom(room, {
          type: 'alliance:notice',
          text: `${attacker.name} đã hạ gục ${target.name} trong giao tranh!`,
          kind: 'break',
        });
      }
    }

    this.broadcastWorld(room, target.worldId, {
      type: 'player:damaged',
      worldId: target.worldId,
      targetId: target.id,
      attackerId: attacker?.id ?? null,
      attackerName: attacker?.name ?? null,
      damage: hpDamage,
      hp: Math.round(target.hp),
      maxHp: Math.round(target.maxHp),
      shieldHp: Math.round(target.shieldHp),
      sourceX: Math.round(sourceX),
      sourceY: Math.round(sourceY),
      textColor,
      particleColor,
      died,
      isPvp,
    });

    if (died) {
      this.broadcastRoomState(room);
    }

    return true;
  }

  private handleAllianceRequest(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'alliance:request' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;

    const target = room.players.get(msg.targetId);
    if (!target || target.id === player.id) return;

    const key = makeAllianceKey(player.id, target.id);
    if (room.alliances.has(key)) return;

    // Mutual request auto-accepts
    const reverseIdx = room.pendingRequests.findIndex(
      (r) => r.fromId === target.id && r.toId === player.id
    );
    if (reverseIdx !== -1) {
      room.pendingRequests.splice(reverseIdx, 1);
      room.alliances.set(key, [player.id, target.id]);
      this.broadcastRoomState(room);
      this.broadcastRoom(room, {
        type: 'alliance:notice',
        text: `${player.name} và ${target.name} đã liên minh! (Không gây sát thương cho nhau)`,
        kind: 'ally',
      });
      return;
    }

    room.pendingRequests = room.pendingRequests.filter(
      (r) => !(r.fromId === player.id && r.toId === target.id)
    );
    room.pendingRequests.push({
      fromId: player.id,
      fromName: player.name,
      toId: target.id,
      createdAt: Date.now(),
    });

    this.broadcastRoomState(room);
    this.send(target.ws, {
      type: 'alliance:notice',
      text: `${player.name} mời bạn lập liên minh!`,
      kind: 'ally',
    });
  }

  private handleAllianceRespond(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'alliance:respond' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;

    const idx = room.pendingRequests.findIndex(
      (r) => r.fromId === msg.fromId && r.toId === player.id
    );
    if (idx === -1) return;
    room.pendingRequests.splice(idx, 1);

    const requester = room.players.get(msg.fromId);
    if (msg.accept && requester) {
      const key = makeAllianceKey(requester.id, player.id);
      room.alliances.set(key, [requester.id, player.id]);
      this.broadcastRoomState(room);
      this.broadcastRoom(room, {
        type: 'alliance:notice',
        text: `${requester.name} và ${player.name} đã liên minh! (Không gây sát thương cho nhau)`,
        kind: 'ally',
      });
    } else {
      this.broadcastRoomState(room);
      if (requester) {
        this.send(requester.ws, {
          type: 'alliance:notice',
          text: `${player.name} đã từ chối lời mời liên minh.`,
          kind: 'info',
        });
      }
    }
  }

  private handleAllianceBreak(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'alliance:break' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;

    const key = makeAllianceKey(player.id, msg.targetId);
    if (!room.alliances.has(key)) return;
    room.alliances.delete(key);

    const target = room.players.get(msg.targetId);
    this.broadcastRoomState(room);
    this.broadcastRoom(room, {
      type: 'alliance:notice',
      text: `${player.name} và ${target?.name ?? 'người chơi'} đã hủy liên minh — có thể tấn công nhau!`,
      kind: 'break',
    });
  }

  private handlePartyTeleport(
    ws: RoomSocket,
    msg: Extract<ClientToServerMessage, { type: 'party:teleport' }>
  ): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    const alliances = Array.from(room.alliances.values());

    for (const targetId of msg.targetIds) {
      const ally = room.players.get(targetId);
      if (!ally || ally.worldId !== msg.worldId || ally.dead) continue;
      if (!arePlayersAllied(alliances, player.id, ally.id)) continue;

      this.send(ally.ws, {
        type: 'party:teleport',
        worldId: msg.worldId,
        toX: msg.toX,
        toY: msg.toY,
        fromName: player.name,
      });
    }
  }

  private handleJoinTeammatesQuest(ws: RoomSocket): void {
    const ctx = this.getRoomForSocket(ws);
    if (!ctx) return;
    const { room, player } = ctx;

    const questChunks = this.ensureQuestWorldActive(room);
    const spawn = questChunks.getSpawnPoint();
    player.worldId = 'quest';
    player.x = spawn.x;
    player.y = spawn.y;
    player.invulnTimer = Math.max(player.invulnTimer, 0.8);

    const playersInQuest = this.getPlayersInQuest(room);
    this.send(ws, {
      type: 'party:teleport',
      worldId: 'quest',
      toX: Math.round(spawn.x),
      toY: Math.round(spawn.y),
      fromName: 'Đồng đội',
    });
    this.send(ws, {
      type: 'world:snapshot',
      worldId: 'quest',
      players: playersInQuest.map(toPlayerSummary),
      monsters: questChunks.monsters.map(toSyncedMonster),
      quest: room.questSession.toHudState(playersInQuest.length),
    });
    this.broadcastRoomState(room);
  }

  tick(dt: number): void {
    for (const room of this.rooms.values()) {
      for (const p of room.players.values()) {
        if (p.invulnTimer > 0) p.invulnTimer = Math.max(0, p.invulnTimer - dt);
        if (p.hitFlashTimer > 0) {
          p.hitFlashTimer = Math.max(0, p.hitFlashTimer - dt);
        }
      }

      for (const worldId of ALL_WORLD_IDS) {
        const playersInWorld: ServerPlayer[] = [];
        for (const p of room.players.values()) {
          if (p.worldId === worldId) {
            playersInWorld.push(p);
          }
        }
        if (playersInWorld.length === 0) continue;

        const chunks =
          worldId === 'quest'
            ? this.ensureQuestWorldActive(room)
            : this.getOrCreateWorldChunks(room, worldId);
        chunks.updateAroundPositions(
          playersInWorld.map((p) => ({ x: p.x, y: p.y }))
        );

        const avgX =
          playersInWorld.reduce((s, p) => s + p.x, 0) / playersInWorld.length;
        const avgY =
          playersInWorld.reduce((s, p) => s + p.y, 0) / playersInWorld.length;
        chunks.updateMonsterRespawns(dt, avgX, avgY);

        const proxies = playersInWorld.map(toAiPlayerProxy);
        let projectiles = room.projectilesByWorld.get(worldId);
        if (!projectiles) {
          projectiles = [];
          room.projectilesByWorld.set(worldId, projectiles);
        }

        updateMonsters(chunks.monsters, proxies, chunks, dt, {
          onMeleeStrike: (monster, radius, damageMultiplier = 1) => {
            const dmg = Math.round(monster.damage * damageMultiplier);
            for (const target of playersInWorld) {
              if (target.dead || target.hp <= 0) continue;
              const dist = Math.hypot(target.x - monster.x, target.y - monster.y);
              if (dist <= radius + PLAYER_HITBOX_WIDTH * 0.5) {
                this.damageServerPlayer(
                  room,
                  target,
                  dmg,
                  monster.x,
                  monster.y,
                  null,
                  undefined,
                  undefined,
                  false
                );
              }
            }
          },
          onFireProjectile: (x, y, vx, vy, damage, color, radius = 5) => {
            if (projectiles!.length < 64) {
              projectiles!.push({
                x,
                y,
                vx,
                vy,
                radius,
                damage,
                life: 2.4,
                color,
              });
            }
            this.broadcastWorld(room, worldId, {
              type: 'monster:fx',
              worldId,
              kind: 'projectile',
              monsterId: '',
              x: Math.round(x),
              y: Math.round(y),
              vx: Math.round(vx),
              vy: Math.round(vy),
              damage,
              color,
              radius,
            });
          },
          onMonsterHeal: (monster, healAmount) => {
            this.broadcastWorld(room, worldId, {
              type: 'monster:fx',
              worldId,
              kind: 'heal',
              monsterId: monster.id,
              x: Math.round(monster.x),
              y: Math.round(monster.y),
              amount: healAmount,
            });
          },
          onMonsterTeleport: (x, y, phase, color) => {
            this.broadcastWorld(room, worldId, {
              type: 'monster:fx',
              worldId,
              kind: 'teleport',
              monsterId: '',
              x: Math.round(x),
              y: Math.round(y),
              phase,
              color,
            });
          },
          onMonsterSkill: (monster, skill) => {
            this.broadcastWorld(room, worldId, {
              type: 'monster:fx',
              worldId,
              kind: 'skill',
              monsterId: monster.id,
              x: Math.round(monster.x),
              y: Math.round(monster.y),
              skill,
            });
          },
          onMonsterRemoved: (monster) => {
            chunks.markMonsterDefeated(
              monster,
              !isEyeOfStormBossId(monster.id)
            );
            room.monsterDamage.delete(monster.id);
          },
        });

        // Update server monster projectiles
        for (let i = projectiles.length - 1; i >= 0; i--) {
          const proj = projectiles[i];
          proj.life -= dt;
          proj.x += proj.vx * dt;
          proj.y += proj.vy * dt;
          if (
            proj.life <= 0 ||
            hasCollisionAt(
              { x: proj.x - 3, y: proj.y - 3, width: 6, height: 6 },
              chunks
            )
          ) {
            projectiles.splice(i, 1);
            continue;
          }
          for (const target of playersInWorld) {
            if (target.dead || target.hp <= 0) continue;
            if (
              Math.hypot(proj.x - target.x, proj.y - (target.y - 4)) <=
              proj.radius + 9
            ) {
              this.damageServerPlayer(
                room,
                target,
                proj.damage,
                proj.x,
                proj.y,
                null,
                undefined,
                undefined,
                false
              );
              projectiles.splice(i, 1);
              break;
            }
          }
        }

        if (worldId === 'quest') {
          const avgLevel = this.getQuestAverageLevel(playersInWorld);
          const nextWave = room.questSession.tick(
            dt,
            avgLevel,
            chunks,
            playersInWorld.length
          );
          if (nextWave) {
            for (let i = 0; i < nextWave.length; i++) {
              chunks.monsters.push(nextWave[i]);
            }
          }
        }

        // Broadcast world snapshot to players in this world
        const playerSummaries = playersInWorld.map(toPlayerSummary);
        const syncedMonsters = chunks.monsters.map(toSyncedMonster);
        this.broadcastWorld(room, worldId, {
          type: 'world:snapshot',
          worldId,
          players: playerSummaries,
          monsters: syncedMonsters,
          ...(worldId === 'quest'
            ? { quest: room.questSession.toHudState(playersInWorld.length) }
            : {}),
        });
      }
    }
  }
}
