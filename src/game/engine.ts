import { SoundManager } from './audio';
import {
  createCamera,
  resizeCamera,
  snapCameraToTarget,
  updateCameraFollow,
  updateTitleTourCamera,
} from './camera';
import { ChunkManager } from './chunkManager';
import {
  CombatFxPool,
  damagePlayer,
  executePlayerNormalAttack,
  facingToAngle,
  getPlayerAttackDamage,
  type CombatCallbacks,
} from './combat';
import {
  BIOME_LABELS,
  DEFAULT_WORLD_SEED,
  PLAYER_HITBOX_HEIGHT,
  PLAYER_HITBOX_WIDTH,
  PLAYER_MAX_HP,
  PLAYER_SPRITE_HEIGHT,
  PLAYER_SPRITE_WIDTH,
  WORLD_META,
} from './constants';
import { InputManager } from './input';
import { MinimapRenderer } from './minimap';
import { updateMonsters } from './monsters/ai';
import { createMonsterInstance } from './monsters/spawner';
import { createMonsterSpriteAtlas } from './monsters/sprites';
import { ParticlePool } from './particles';
import { createPlayer, resolveFacingDirection, updatePlayer } from './player';
import {
  applyPowerPointsGain,
  getPointsForNextLevel,
  LEVELING_CONFIG,
  syncPlayerEvolutionStats,
} from './progression';
import { GameRenderer } from './renderer';
import { createSpriteAtlas } from './sprites';
import {
  LocalStorageProgressAdapter,
  type PlayerProgressRecord,
  type ProgressStorageAdapter,
} from './storage';
import { MultiplayerClient } from '../multiplayer/client';
import {
  arePlayersAllied,
  type AllianceRequest,
  type RoomPlayerSummary,
  type ServerToClientMessage,
  type SyncedMonsterState,
} from '../multiplayer/types';
import { getSkillById } from './skills/catalog';
import {
  createCooldownMap,
  isSkillReady,
  resetAllCooldowns,
  startSkillCooldown,
  tickCooldowns,
} from './skills/cooldowns';
import { SkillRuntimePool } from './skills/executor';
import {
  canUseSkill,
  createInitialLoadout,
  equipSkillInLoadout,
  getMaxSkillSlots,
  normalizeEquippedLoadout,
  unequipSkillFromLoadout,
  type LoadoutMutationResult,
} from './skills/loadout';
import {
  createInitialUnlockedSkills,
  normalizeUnlockedSkills,
  pickRandomLockedSkill,
  unlockRandomSkillsForLevelUp,
} from './skills/unlocks';
import {
  canUpgradeAnyUnlockedSkill,
  getEffectiveSkillDefinition,
  getSkillLevel,
  normalizeSkillLevels,
  upgradeExistingSkill,
  type UpgradeSkillResult,
} from './skills/upgrades';
import type { SkillCooldownMap } from './skills/types';
import { QuestSession } from './quest/questSystem';
import { MONSTER_SPECIES, MONSTER_TIERS } from './monsters/catalog';
import {
  EYE_OF_STORM_APPROACH_TILE_X,
  EYE_OF_STORM_APPROACH_TILE_Y,
  getEyeOfStormCompassDirection,
  isEyeOfStormBossId,
  isInsideEyeOfStormZone,
} from './worlds/eyeOfStorm';
import {
  createRandomGateSalt,
  findNearestInteractableGate,
  findTriggeredGate,
  type PortalGate,
} from './worlds/gates';
import type {
  CameraState,
  CardinalDirection,
  GameState,
  HudSnapshot,
  MultiplayerNoticeHud,
  PlayerGender,
  PlayerState,
  QuestHudState,
  RemotePlayerView,
  RemoteSlashEffect,
  SeasonWorldId,
  Vector2,
} from './types';

const PLAYER_NAME_STORAGE_KEY = 'fsw_player_name_v1';

interface InternalNotice extends MultiplayerNoticeHud {
  timer: number;
}

export interface EngineListeners {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onToggleCollection?: () => void;
  onLevelUpChoiceRequested?: () => void;
  onCloseLevelUpChoice?: () => void;
}

interface SavedWorldPose {
  x: number;
  y: number;
  facing: CardinalDirection;
}

export class GameEngine {
  readonly chunks: ChunkManager;
  readonly player: PlayerState;
  readonly camera: CameraState;
  readonly input: InputManager;
  readonly sound: SoundManager;

  private readonly particles: ParticlePool;
  private readonly combatFx: CombatFxPool;
  private readonly skillRuntime: SkillRuntimePool;
  private readonly renderer: GameRenderer;
  private readonly minimap: MinimapRenderer;
  private readonly storage: ProgressStorageAdapter;
  private readonly savedPoses = new Map<SeasonWorldId, SavedWorldPose>();

  private mainCanvas: HTMLCanvasElement;
  private mainCtx: CanvasRenderingContext2D;
  private minimapCtx: CanvasRenderingContext2D | null = null;

  private cssWidth = 1280;
  private cssHeight = 720;
  private gameState: GameState = 'title';
  private rafId: number | null = null;
  private lastTimestamp = 0;
  private elapsedSec = 0;
  private hitstopTimer = 0;
  private pendingGameOverTimer = 0;
  private levelUpBannerTimer = 0;
  private levelUpBannerLevel: number | null = null;
  private levelUpBannerStage = '';
  private levelUpBannerSkill: string | null = null;
  private gateCooldownTimer = 0;
  private gateTransitionTimer = 0;
  private gateTransitionLabel: string | null = null;
  private syncVersion = 0;
  private pendingAimAngle: number | null = null;
  private mouseClientX: number | null = null;
  private mouseClientY: number | null = null;
  private hasMouseAim = false;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private listeners: EngineListeners;
  private lastSnapshotKey = '';

  private hasStormAuthority: boolean;
  private stormRevealed = false;
  private unlockedSkills: string[];
  private equippedSkills: (string | null)[];
  private skillLevels: Record<string, number>;
  private pendingSkillChoices = 0;
  private skillCooldowns: SkillCooldownMap = createCooldownMap();
  private collectionOpen = false;
  private levelUpChoiceOpen = false;
  private runGateSalt: number;
  private wasInEyeOfStorm = false;
  private eyeBannerTimer = 0;

  private questReturnPose: {
    worldId: SeasonWorldId;
    x: number;
    y: number;
    facing: CardinalDirection;
  } | null = null;
  private soloQuestSession: QuestSession | null = null;
  private mpQuestState: QuestHudState | null = null;

  private readonly soloBaseStormAuthority: boolean;
  private soloProgressBackup: PlayerProgressRecord | null = null;

  private readonly mpClient: MultiplayerClient;
  private mpMode: 'solo' | 'multiplayer' = 'solo';
  private mpStatus: 'idle' | 'connecting' | 'connected' | 'error' = 'idle';
  private mpError: string | null = null;
  private mpRoomCode: string | null = null;
  private mpPlayerId: string | null = null;
  private mpHostId: string | null = null;
  private mpPlayerName = 'Lãng Khách';
  private mpRoomPlayers: RoomPlayerSummary[] = [];
  private mpAlliances: [string, string][] = [];
  private mpPendingRequests: AllianceRequest[] = [];
  private mpNotices: InternalNotice[] = [];
  private remotePlayers: RemotePlayerView[] = [];
  private remoteSlashes: RemoteSlashEffect[] = [];
  private monsterServerTargets = new Map<string, { x: number; y: number }>();
  private mpSyncAccumulator = 0;

  constructor(
    mainCanvas: HTMLCanvasElement,
    listeners: EngineListeners,
    options: {
      initialState?: GameState;
      initialWorld?: SeasonWorldId;
      initialGender?: PlayerGender;
      initialTile?: { x: number; y: number };
      seed?: number;
      storage?: ProgressStorageAdapter;
      stormBearer?: boolean;
    } = {}
  ) {
    this.mainCanvas = mainCanvas;
    this.mainCtx = mainCanvas.getContext('2d')!;
    this.listeners = listeners;
    this.sound = new SoundManager();
    this.storage = options.storage ?? new LocalStorageProgressAdapter();
    this.soloBaseStormAuthority = Boolean(options.stormBearer);
    this.hasStormAuthority = this.soloBaseStormAuthority;

    const saved = this.storage.load();
    const initialWorld = options.initialWorld ?? saved?.worldId ?? 'spring';
    const initialGender: PlayerGender =
      options.initialGender ?? saved?.gender ?? 'male';
    const seed = options.seed ?? saved?.seed ?? DEFAULT_WORLD_SEED;
    this.runGateSalt = saved?.runGateSalt ?? createRandomGateSalt();

    this.chunks = new ChunkManager(initialWorld, seed);
    this.chunks.setGateSalt(this.runGateSalt);
    const spawn = this.chunks.getSpawnPoint();
    this.player = createPlayer(spawn, initialGender);

    if (saved) {
      this.syncVersion = saved.syncVersion;
      this.player.level = saved.level;
      this.player.levelPoints = saved.levelPoints;
      this.player.powerPoints = saved.totalPowerPoints;
      this.player.kills = saved.kills;
      syncPlayerEvolutionStats(this.player, true, this.hasStormAuthority);
      this.chunks.restoreDefeatedByWorld(saved.defeatedByWorld);

      for (const [w, pose] of Object.entries(saved.posesByWorld)) {
        if (pose) {
          this.savedPoses.set(w as SeasonWorldId, pose);
        }
      }
      const restoredPose = this.savedPoses.get(initialWorld);
      if (restoredPose) {
        this.player.x = restoredPose.x;
        this.player.y = restoredPose.y;
        this.player.facing = restoredPose.facing;
      }
    } else {
      syncPlayerEvolutionStats(this.player, true, this.hasStormAuthority);
    }

    this.unlockedSkills = saved
      ? normalizeUnlockedSkills({
          rawUnlocked: saved.unlockedSkills,
          level: this.player.level,
          hasStormAuthority: this.hasStormAuthority,
          fallbackEquipped: saved.equippedSkills,
        })
      : createInitialUnlockedSkills(this.hasStormAuthority);

    this.equippedSkills = saved?.equippedSkills
      ? normalizeEquippedLoadout(
          saved.equippedSkills,
          this.hasStormAuthority,
          this.unlockedSkills
        )
      : createInitialLoadout(this.hasStormAuthority, this.unlockedSkills);

    this.skillLevels = normalizeSkillLevels(saved?.skillLevels, this.unlockedSkills);
    this.pendingSkillChoices = saved?.pendingSkillChoices ?? 0;
    if (this.pendingSkillChoices > 0 && !this.hasAnyAvailableSkillChoice()) {
      this.pendingSkillChoices = 0;
    }

    if (options.initialTile) {
      this.player.x = (options.initialTile.x + 0.5) * this.chunks.tileSize;
      this.player.y = (options.initialTile.y + 0.5) * this.chunks.tileSize;
      this.player.facing = 'right';
    }

    this.chunks.updateAroundPosition(this.player.x, this.player.y);

    const startTileX = Math.floor(this.player.x / this.chunks.tileSize);
    const startTileY = Math.floor(this.player.y / this.chunks.tileSize);
    if (isInsideEyeOfStormZone(startTileX, startTileY)) {
      this.wasInEyeOfStorm = true;
      if (this.hasStormAuthority) {
        this.stormRevealed = true;
      }
    }

    this.camera = createCamera(this.cssWidth, this.cssHeight);
    snapCameraToTarget(this.camera, this.player.x, this.player.y);

    const atlas = createSpriteAtlas();
    const monsterAtlas = createMonsterSpriteAtlas();
    this.particles = new ParticlePool();
    this.combatFx = new CombatFxPool();
    this.skillRuntime = new SkillRuntimePool();
    this.chunks.setDynamicObstaclesProvider((rect, out) =>
      this.skillRuntime.queryDynamicObstacles(rect, out)
    );
    this.renderer = new GameRenderer(atlas, monsterAtlas);
    this.minimap = new MinimapRenderer(160, 120);

    try {
      const savedName = window.localStorage.getItem(PLAYER_NAME_STORAGE_KEY);
      if (savedName && savedName.trim().length > 0) {
        this.mpPlayerName = savedName.trim().slice(0, 18);
      }
    } catch {
      // Ignore storage access errors
    }

    this.mpClient = new MultiplayerClient({
      onMessage: (msg) => this.handleServerMessage(msg),
      onClose: () => {
        if (this.mpMode === 'multiplayer' || this.mpStatus === 'connecting') {
          const wasMultiplayer = this.mpMode === 'multiplayer';
          this.mpStatus = 'error';
          this.mpError = 'Mất kết nối tới máy chủ phòng.';
          this.mpMode = 'solo';
          this.mpRoomCode = null;
          this.mpPlayerId = null;
          this.mpHostId = null;
          this.mpRoomPlayers = [];
          this.mpAlliances = [];
          this.mpPendingRequests = [];
          this.remotePlayers = [];
          this.remoteSlashes = [];
          this.monsterServerTargets.clear();
          if (wasMultiplayer) {
            this.restoreSoloStateAfterMultiplayer();
          }
          this.setGameState('title');
        }
      },
    });

    this.input = new InputManager({
      onStartPressed: () => {
        if (this.gameState === 'title') {
          this.startGame();
        }
      },
      onAttackPressed: () => {
        if (this.gameState === 'playing' && !this.collectionOpen && !this.levelUpChoiceOpen) {
          this.requestAttack();
        }
      },
      onSkillSlot: (slotIndex) => {
        if (this.gameState === 'playing' && !this.collectionOpen && !this.levelUpChoiceOpen) {
          this.castSkillSlot(slotIndex);
        }
      },
      onToggleCollection: () => {
        if (this.gameState === 'playing' && !this.levelUpChoiceOpen) {
          this.listeners.onToggleCollection?.();
        }
      },
      onPauseToggle: () => {
        if (this.levelUpChoiceOpen) {
          this.listeners.onCloseLevelUpChoice?.();
          return;
        }
        if (this.collectionOpen) {
          this.listeners.onToggleCollection?.();
          return;
        }
        if (this.gameState === 'playing') {
          this.pauseGame();
        } else if (this.gameState === 'paused') {
          this.resumeGame();
        }
      },
      onMuteToggle: () => {
        this.toggleMute();
      },
      onInteractPressed: () => {
        if (this.gameState === 'playing' && !this.collectionOpen && !this.levelUpChoiceOpen) {
          this.tryEnterNearbyGate();
        }
      },
    });

    this.onPointerMoveBound = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') {
        this.mouseClientX = e.clientX;
        this.mouseClientY = e.clientY;
        this.hasMouseAim = true;
      }
    };
    this.onPointerDownBound = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') {
        this.mouseClientX = e.clientX;
        this.mouseClientY = e.clientY;
        this.hasMouseAim = true;
      }
    };
    window.addEventListener('pointermove', this.onPointerMoveBound, { passive: true });
    window.addEventListener('pointerdown', this.onPointerDownBound, { passive: true });

    this.setGameState(options.initialState ?? 'title');
  }

  attachMinimapCanvas(canvas: HTMLCanvasElement | null): void {
    this.minimapCtx = canvas ? canvas.getContext('2d') : null;
    if (canvas) {
      this.minimap.invalidate();
    }
  }

  resize(cssWidth: number, cssHeight: number): void {
    const w = Math.max(1, Math.floor(cssWidth));
    const h = Math.max(1, Math.floor(cssHeight));
    this.cssWidth = w;
    this.cssHeight = h;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.mainCanvas.width = Math.floor(w * dpr);
    this.mainCanvas.height = Math.floor(h * dpr);
    this.mainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    resizeCamera(this.camera, w, h);
    if (this.gameState === 'playing') {
      snapCameraToTarget(this.camera, this.player.x, this.player.y);
    }
  }

  start(): void {
    if (this.rafId !== null) return;
    this.lastTimestamp = performance.now();
    const tick = (now: number) => {
      const rawDt = (now - this.lastTimestamp) / 1000;
      this.lastTimestamp = now;
      const dt = Math.min(Math.max(rawDt, 0), 0.05);

      this.update(dt);
      this.render();

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  destroy(): void {
    this.mpClient.disconnect();
    if (this.gameState === 'playing' || this.gameState === 'paused') {
      this.saveProgress();
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerdown', this.onPointerDownBound);
    this.chunks.unloadAll();
    this.input.destroy();
  }

  setMouseScreenPosition(clientX: number, clientY: number): void {
    this.mouseClientX = clientX;
    this.mouseClientY = clientY;
    this.hasMouseAim = true;
  }

  getMouseWorldPosition(): Vector2 | null {
    if (!this.hasMouseAim || this.mouseClientX === null || this.mouseClientY === null) {
      return null;
    }
    if (typeof this.mainCanvas.getBoundingClientRect !== 'function') {
      return null;
    }
    const rect = this.mainCanvas.getBoundingClientRect();
    return {
      x: (this.mouseClientX - rect.left) / this.camera.zoom + this.camera.x,
      y: (this.mouseClientY - rect.top) / this.camera.zoom + this.camera.y,
    };
  }

  private resolveAimAngle(clientX?: number, clientY?: number): number {
    if (clientX !== undefined && clientY !== undefined) {
      this.mouseClientX = clientX;
      this.mouseClientY = clientY;
      this.hasMouseAim = true;
    }
    const worldTarget = this.getMouseWorldPosition();
    if (worldTarget) {
      const dx = worldTarget.x - this.player.x;
      const dy = worldTarget.y - (this.player.y - 6);
      if (Math.hypot(dx, dy) > 2) {
        this.player.facing = resolveFacingDirection(dx, dy, this.player.facing);
        return Math.atan2(dy, dx);
      }
    }
    return facingToAngle(this.player.facing);
  }

  private savePlayerName(name: string): string {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 18) || 'Lãng Khách';
    this.mpPlayerName = clean;
    try {
      window.localStorage.setItem(PLAYER_NAME_STORAGE_KEY, clean);
    } catch {
      // Ignore storage access errors
    }
    return clean;
  }

  clearMultiplayerError(): void {
    this.mpError = null;
    if (this.mpStatus === 'error') {
      this.mpStatus = 'idle';
    }
    this.emitHudSnapshot(true);
  }

  async createMultiplayerRoom(playerName: string): Promise<void> {
    const cleanName = this.savePlayerName(playerName);
    this.mpClient.disconnect();
    this.mpStatus = 'connecting';
    this.mpError = null;
    this.emitHudSnapshot(true);
    try {
      await this.mpClient.connect();
      const rawWorld = this.chunks.getWorldId();
      const startWorld: SeasonWorldId =
        rawWorld === 'quest' ? (this.questReturnPose?.worldId ?? 'spring') : rawWorld;
      this.mpClient.send({
        type: 'room:create',
        playerName: cleanName,
        gender: this.player.gender,
        worldId: startWorld,
      });
    } catch (err) {
      this.mpStatus = 'error';
      this.mpError =
        err instanceof Error ? err.message : 'Không thể tạo phòng.';
      this.emitHudSnapshot(true);
    }
  }

  async joinMultiplayerRoom(
    roomCode: string,
    playerName: string
  ): Promise<void> {
    const cleanName = this.savePlayerName(playerName);
    const cleanCode = roomCode
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8);
    if (cleanCode.length < 4) {
      this.mpStatus = 'error';
      this.mpError = 'Vui lòng nhập mã phòng hợp lệ (tối thiểu 4 ký tự).';
      this.emitHudSnapshot(true);
      return;
    }
    this.mpClient.disconnect();
    this.mpStatus = 'connecting';
    this.mpError = null;
    this.emitHudSnapshot(true);
    try {
      await this.mpClient.connect();
      this.mpClient.send({
        type: 'room:join',
        roomCode: cleanCode,
        playerName: cleanName,
        gender: this.player.gender,
      });
    } catch (err) {
      this.mpStatus = 'error';
      this.mpError =
        err instanceof Error ? err.message : 'Không thể vào phòng.';
      this.emitHudSnapshot(true);
    }
  }

  leaveMultiplayerRoom(): void {
    const wasMultiplayer = this.mpMode === 'multiplayer';
    this.mpClient.disconnect();
    this.mpMode = 'solo';
    this.mpStatus = 'idle';
    this.mpError = null;
    this.mpRoomCode = null;
    this.mpPlayerId = null;
    this.mpHostId = null;
    this.mpRoomPlayers = [];
    this.mpAlliances = [];
    this.mpPendingRequests = [];
    this.mpNotices = [];
    this.remotePlayers = [];
    this.remoteSlashes = [];
    this.monsterServerTargets.clear();
    this.mpQuestState = null;
    this.questReturnPose = null;
    if (wasMultiplayer) {
      this.restoreSoloStateAfterMultiplayer();
    }
    this.setGameState('title');
  }

  requestAlliance(targetId: string): void {
    if (this.mpMode !== 'multiplayer') return;
    this.mpClient.send({ type: 'alliance:request', targetId });
  }

  respondAlliance(fromId: string, accept: boolean): void {
    if (this.mpMode !== 'multiplayer') return;
    this.mpClient.send({ type: 'alliance:respond', fromId, accept });
  }

  breakAlliance(targetId: string): void {
    if (this.mpMode !== 'multiplayer') return;
    this.mpClient.send({ type: 'alliance:break', targetId });
  }

  private pushMpNotice(text: string, kind: 'info' | 'ally' | 'break'): void {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    this.mpNotices.push({ id, text, kind, timer: 5.5 });
    if (this.mpNotices.length > 3) {
      this.mpNotices.shift();
    }
  }

  private sendPlayerSyncNow(): void {
    if (this.mpMode !== 'multiplayer' || !this.mpClient.isConnected()) return;
    this.mpClient.send({
      type: 'player:sync',
      worldId: this.chunks.getWorldId(),
      x: Math.round(this.player.x * 10) / 10,
      y: Math.round(this.player.y * 10) / 10,
      facing: this.player.facing,
      isMoving: this.player.isMoving,
      walkPhase: Math.round(this.player.walkPhase * 100) / 100,
      gender: this.player.gender,
      level: this.player.level,
      maxHp: Math.round(this.player.maxHp),
      shieldHp: Math.round(this.player.shieldHp),
      powerPoints: this.player.powerPoints,
      kills: this.player.kills,
      evolutionLabel: this.player.evolutionLabel,
      attackDamage: getPlayerAttackDamage(this.player),
      defensePct: Math.round(this.player.defenseReduction * 100),
    });
  }

  private syncRemotePlayersFromSummaries(
    summaries: readonly RoomPlayerSummary[]
  ): void {
    const myId = this.mpPlayerId;
    const existingMap = new Map<string, RemotePlayerView>();
    for (let i = 0; i < this.remotePlayers.length; i++) {
      existingMap.set(this.remotePlayers[i].id, this.remotePlayers[i]);
    }

    const nextList: RemotePlayerView[] = [];
    for (let i = 0; i < summaries.length; i++) {
      const s = summaries[i];
      if (s.id === myId) continue;
      const isAlly = myId
        ? arePlayersAllied(this.mpAlliances, myId, s.id)
        : false;
      const prev = existingMap.get(s.id);
      if (prev) {
        const changedWorld = prev.worldId !== s.worldId;
        prev.name = s.name;
        prev.gender = s.gender;
        prev.worldId = s.worldId;
        prev.targetX = s.x;
        prev.targetY = s.y;
        if (changedWorld || Math.hypot(s.x - prev.x, s.y - prev.y) > 220) {
          prev.x = s.x;
          prev.y = s.y;
        }
        prev.facing = s.facing;
        prev.isMoving = s.isMoving;
        prev.walkPhase = s.walkPhase;
        prev.hp = s.hp;
        prev.maxHp = s.maxHp;
        prev.shieldHp = s.shieldHp;
        prev.level = s.level;
        prev.evolutionLabel = s.evolutionLabel;
        prev.isAlly = isAlly;
        prev.dead = s.dead;
        prev.hitFlashTimer = Math.max(prev.hitFlashTimer, s.hitFlashTimer);
        prev.invulnTimer = s.invulnTimer;
        nextList.push(prev);
      } else {
        nextList.push({
          id: s.id,
          name: s.name,
          gender: s.gender,
          worldId: s.worldId,
          x: s.x,
          y: s.y,
          targetX: s.x,
          targetY: s.y,
          facing: s.facing,
          isMoving: s.isMoving,
          walkPhase: s.walkPhase,
          hp: s.hp,
          maxHp: s.maxHp,
          shieldHp: s.shieldHp,
          level: s.level,
          evolutionLabel: s.evolutionLabel,
          isAlly,
          dead: s.dead,
          hitFlashTimer: s.hitFlashTimer,
          invulnTimer: s.invulnTimer,
          spriteWidth: PLAYER_SPRITE_WIDTH,
          spriteHeight: PLAYER_SPRITE_HEIGHT,
          hitboxWidth: PLAYER_HITBOX_WIDTH,
          hitboxHeight: PLAYER_HITBOX_HEIGHT,
        });
      }
    }
    this.remotePlayers = nextList;
  }

  private reconcileServerMonsters(
    synced: readonly SyncedMonsterState[]
  ): void {
    const existing = new Map(this.chunks.monsters.map((m) => [m.id, m]));
    const nextMonsters = [];
    this.monsterServerTargets.clear();

    for (let i = 0; i < synced.length; i++) {
      const sm = synced[i];
      let m = existing.get(sm.id);
      if (!m) {
        m = createMonsterInstance(
          sm.id,
          sm.species,
          sm.tier,
          sm.worldId,
          sm.x,
          sm.y
        );
        m.homeX = sm.homeX;
        m.homeY = sm.homeY;
        this.monsterServerTargets.set(sm.id, { x: sm.x, y: sm.y });
      } else {
        const dist = Math.hypot(sm.x - m.x, sm.y - m.y);
        if (dist > 110) {
          m.x = sm.x;
          m.y = sm.y;
        }
        this.monsterServerTargets.set(sm.id, { x: sm.x, y: sm.y });
      }
      m.facing = sm.facing;
      m.hp = sm.hp;
      m.maxHp = sm.maxHp;
      m.aiState = sm.aiState;
      m.stateTimer = sm.stateTimer;
      m.activeSkillKind = sm.activeSkillKind;
      m.teleportTargetX = sm.teleportTargetX;
      m.teleportTargetY = sm.teleportTargetY;
      m.chargeDirX = sm.chargeDirX;
      m.chargeDirY = sm.chargeDirY;
      m.isSprinting = sm.isSprinting;
      m.walkPhase = sm.walkPhase;
      m.hitFlashTimer = Math.max(m.hitFlashTimer, sm.hitFlashTimer);
      m.slowTimer = sm.slowTimer;
      m.stunTimer = sm.stunTimer;
      m.dead = sm.dead;
      m.koTimer = sm.koTimer;
      nextMonsters.push(m);
    }

    this.chunks.monsters.length = 0;
    for (let i = 0; i < nextMonsters.length; i++) {
      this.chunks.monsters.push(nextMonsters[i]);
    }
  }

  private handleServerMessage(msg: ServerToClientMessage): void {
    switch (msg.type) {
      case 'room:joined': {
        if (this.mpMode !== 'multiplayer') {
          this.soloProgressBackup = this.captureSoloProgressRecord();
        }
        this.mpMode = 'multiplayer';
        this.mpStatus = 'connected';
        this.mpError = null;
        this.mpRoomCode = msg.roomCode;
        this.mpPlayerId = msg.playerId;
        this.mpHostId = msg.hostId;
        this.mpRoomPlayers = msg.players;
        this.mpAlliances = msg.alliances;
        this.mpPendingRequests = msg.pendingRequests;
        this.mpNotices = [];
        this.remoteSlashes = [];
        this.remotePlayers = [];
        this.monsterServerTargets.clear();
        this.savedPoses.clear();
        this.questReturnPose = null;
        this.soloQuestSession = null;
        this.mpQuestState = msg.quest ?? null;

        this.runGateSalt = msg.gateSalt;
        this.chunks.setGateSalt(msg.gateSalt);
        this.chunks.clearDefeatedHistory();
        this.chunks.switchWorld(msg.worldId, msg.seed);

        this.resetPlayerForFreshMultiplayerRoom();

        const me = msg.players.find((p) => p.id === msg.playerId);
        if (me) {
          this.player.x = me.x;
          this.player.y = me.y;
        } else {
          const spawn = this.chunks.getSpawnPoint();
          this.player.x = spawn.x;
          this.player.y = spawn.y;
        }

        this.chunks.updateAroundPosition(this.player.x, this.player.y);
        this.reconcileServerMonsters(msg.monsters);
        this.syncRemotePlayersFromSummaries(msg.players);
        this.particles.clear();
        this.combatFx.clear();
        this.skillRuntime.clear();
        this.minimap.invalidate();
        snapCameraToTarget(this.camera, this.player.x, this.player.y);
        this.sendPlayerSyncNow();
        this.pushMpNotice(
          `Đã vào phòng ${msg.roomCode}! Nhân vật bắt đầu từ Cấp 1 — đánh quái hoặc mời liên minh.`,
          'info'
        );
        this.startGame();
        this.emitHudSnapshot(true);
        break;
      }

      case 'room:error': {
        this.mpStatus = 'error';
        this.mpError = msg.message;
        this.emitHudSnapshot(true);
        break;
      }

      case 'room:state': {
        if (this.mpMode !== 'multiplayer') return;
        this.mpHostId = msg.hostId;
        this.mpRoomPlayers = msg.players;
        this.mpAlliances = msg.alliances;
        this.mpPendingRequests = msg.pendingRequests;
        this.syncRemotePlayersFromSummaries(msg.players);
        this.emitHudSnapshot(true);
        break;
      }

      case 'world:snapshot': {
        if (
          this.mpMode !== 'multiplayer' ||
          msg.worldId !== this.chunks.getWorldId()
        ) {
          return;
        }
        this.reconcileServerMonsters(msg.monsters);
        const byId = new Map(this.mpRoomPlayers.map((p) => [p.id, p]));
        for (let i = 0; i < msg.players.length; i++) {
          byId.set(msg.players[i].id, msg.players[i]);
        }
        this.mpRoomPlayers = Array.from(byId.values());
        this.syncRemotePlayersFromSummaries(this.mpRoomPlayers);
        if (msg.worldId === 'quest' && msg.quest !== undefined) {
          this.mpQuestState = msg.quest;
          this.emitHudSnapshot(false);
        }
        break;
      }

      case 'player:action': {
        if (
          this.mpMode !== 'multiplayer' ||
          msg.playerId === this.mpPlayerId ||
          msg.worldId !== this.chunks.getWorldId()
        ) {
          return;
        }
        if (msg.action === 'slash') {
          this.remoteSlashes.push({
            x: msg.x,
            y: msg.y - 6,
            angle: msg.aimAngle,
            radius: 48,
            timer: 0.16,
            duration: 0.16,
          });
        } else if (msg.action === 'skill' && msg.skillId) {
          const skill = getSkillById(msg.skillId);
          if (skill) {
            const rp = this.remotePlayers.find((r) => r.id === msg.playerId);
            const proxy = createPlayer(
              { x: msg.x, y: msg.y },
              rp?.gender ?? 'male'
            );
            proxy.facing = rp?.facing ?? 'down';
            this.skillRuntime.executeSkill(
              skill,
              proxy,
              msg.aimAngle,
              [],
              this.chunks,
              null,
              null,
              {
                onHitParticles: (x, y, color, count) =>
                  this.particles.spawnBurst(x, y, color, count),
              },
              { visualOnly: true, skillLevel: msg.skillLevel ?? 1 }
            );
          }
        }
        break;
      }

      case 'monster:damaged': {
        if (
          this.mpMode !== 'multiplayer' ||
          msg.worldId !== this.chunks.getWorldId()
        ) {
          return;
        }
        const m = this.chunks.monsters.find((item) => item.id === msg.monsterId);
        if (m) {
          m.hp = msg.hp;
          m.maxHp = msg.maxHp;
          m.hitFlashTimer = 0.09;
        }
        this.combatFx.spawnText(
          msg.x,
          msg.y - (m ? m.spriteSize * 0.8 : 22),
          `-${msg.damage}`,
          msg.textColor ?? '#ffe896'
        );
        this.particles.spawnBurst(
          msg.x,
          msg.y - 8,
          msg.particleColor ?? '#fff2b8',
          6
        );
        if (msg.attackerId === this.mpPlayerId) {
          this.sound.playHit();
        }
        break;
      }

      case 'monster:killed': {
        if (
          this.mpMode !== 'multiplayer' ||
          msg.worldId !== this.chunks.getWorldId()
        ) {
          return;
        }
        const m = this.chunks.monsters.find((item) => item.id === msg.monsterId);
        if (m) {
          m.hp = 0;
          m.dead = true;
          m.rewardClaimed = true;
          m.koTimer = 0.34;
        }
        const reward = this.mpPlayerId ? (msg.rewards[this.mpPlayerId] ?? 0) : 0;
        const fxX = m ? m.x : this.player.x;
        const fxY = m ? m.y - m.spriteSize - 8 : this.player.y - 26;

        if (msg.killerId === this.mpPlayerId) {
          this.player.kills += 1;
          this.sound.playKill();
        }

        if (reward > 0) {
          const award = applyPowerPointsGain(
            {
              level: this.player.level,
              levelPoints: this.player.levelPoints,
              totalPowerPoints: this.player.powerPoints,
            },
            reward
          );
          this.player.level = award.next.level;
          this.player.levelPoints = award.next.levelPoints;
          this.player.powerPoints = award.next.totalPowerPoints;
          if (msg.killerId !== this.mpPlayerId) {
            this.sound.playKill();
          }
          this.combatFx.spawnText(fxX, fxY, `+${reward} SM`, '#7cf29c');
          this.particles.spawnBurst(fxX, fxY + 8, '#7cf29c', 12);

          if (award.levelsGained > 0) {
            syncPlayerEvolutionStats(this.player, true, this.hasStormAuthority);
            this.player.levelUpEffectTimer = 1.35;
            this.combatFx.spawnText(
              this.player.x,
              this.player.y - 36,
              `THĂNG CẤP ${this.player.level}!`,
              '#ffd859'
            );
            this.particles.spawnBurst(
              this.player.x,
              this.player.y - 12,
              '#ffd859',
              22
            );
            this.handleLevelUp(this.player.level, award.levelsGained);
          }
          this.saveProgress();
          this.sendPlayerSyncNow();
          this.emitHudSnapshot(true);
        } else if (msg.killerId === this.mpPlayerId) {
          this.saveProgress();
          this.sendPlayerSyncNow();
          this.emitHudSnapshot(true);
        }
        break;
      }

      case 'monster:fx': {
        if (
          this.mpMode !== 'multiplayer' ||
          msg.worldId !== this.chunks.getWorldId()
        ) {
          return;
        }
        if (msg.kind === 'projectile') {
          this.combatFx.spawnProjectile(
            msg.x,
            msg.y,
            msg.vx ?? 0,
            msg.vy ?? 0,
            0,
            msg.color ?? '#ffd470',
            msg.radius ?? 5
          );
        } else if (msg.kind === 'heal') {
          this.combatFx.spawnText(
            msg.x,
            msg.y - 26,
            `+${msg.amount ?? 0} HP`,
            '#6ef295'
          );
          this.particles.spawnBurst(msg.x, msg.y - 8, '#6ef295', 8);
          this.sound.playHeal();
        } else if (msg.kind === 'teleport') {
          this.particles.spawnBurst(
            msg.x,
            msg.y - 6,
            msg.color ?? '#c88cff',
            msg.phase === 'out' ? 10 : 14
          );
          this.sound.playTeleport();
        } else if (msg.kind === 'skill') {
          if (msg.skill === 'rally') {
            this.particles.spawnBurst(msg.x, msg.y - 6, '#c985ff', 20);
            this.combatFx.spawnText(
              msg.x,
              msg.y - 32,
              'HIỆU LỆNH MẮT BÃO',
              '#ffd859'
            );
            this.camera.shakeTrauma = Math.min(1, this.camera.shakeTrauma + 0.28);
          } else if (msg.skill === 'shockwave') {
            this.particles.spawnBurst(msg.x, msg.y, '#ff6e59', 18);
            this.camera.shakeTrauma = Math.min(1, this.camera.shakeTrauma + 0.24);
          } else {
            this.particles.spawnBurst(msg.x, msg.y - 6, '#ffd470', 10);
          }
          this.sound.playSkill();
        }
        break;
      }

      case 'player:damaged': {
        if (
          this.mpMode !== 'multiplayer' ||
          msg.worldId !== this.chunks.getWorldId()
        ) {
          return;
        }
        if (msg.targetId === this.mpPlayerId) {
          this.player.hp = msg.hp;
          this.player.shieldHp = msg.shieldHp;
          this.player.invulnTimer = msg.isPvp ? 0.52 : 0.72;
          this.player.hitFlashTimer = 0.14;
          this.player.combatTimer = 5.0;

          const dx = this.player.x - msg.sourceX;
          const dy = this.player.y - msg.sourceY;
          const len = Math.hypot(dx, dy);
          if (len > 0.01) {
            this.player.knockbackVx = (dx / len) * 185;
            this.player.knockbackVy = (dy / len) * 185;
          }
          this.camera.shakeTrauma = Math.min(1, this.camera.shakeTrauma + 0.38);
          if (msg.damage > 0) {
            this.combatFx.spawnText(
              this.player.x,
              this.player.y - 24,
              `-${msg.damage}`,
              msg.textColor ?? '#ff5c6c'
            );
          }
          this.particles.spawnBurst(
            this.player.x,
            this.player.y - 8,
            msg.particleColor ?? '#ff5c6c',
            10
          );
          this.sound.playHurt();
          if (msg.died) {
            this.pendingGameOverTimer = 0.45;
            this.saveProgress();
          }
          this.emitHudSnapshot(true);
        } else {
          const rp = this.remotePlayers.find((r) => r.id === msg.targetId);
          if (rp) {
            rp.hp = msg.hp;
            rp.shieldHp = msg.shieldHp;
            rp.dead = msg.died;
            rp.hitFlashTimer = 0.14;
            if (msg.damage > 0) {
              this.combatFx.spawnText(
                rp.x,
                rp.y - 26,
                `-${msg.damage}`,
                msg.textColor ?? '#ff7a6b'
              );
            }
            this.particles.spawnBurst(
              rp.x,
              rp.y - 8,
              msg.particleColor ?? '#ff7a6b',
              8
            );
          }
        }
        break;
      }

      case 'alliance:notice': {
        this.pushMpNotice(msg.text, msg.kind);
        if (msg.kind === 'ally') {
          this.sound.playHeal();
        } else if (msg.kind === 'break') {
          this.sound.playHurt();
        }
        this.emitHudSnapshot(true);
        break;
      }

      case 'party:teleport': {
        if (this.mpMode !== 'multiplayer') return;
        if (msg.worldId !== this.chunks.getWorldId()) {
          if (msg.worldId === 'quest') {
            this.enterQuestWorld();
          } else {
            return;
          }
        }
        this.player.x = msg.toX;
        this.player.y = msg.toY;
        this.player.invulnTimer = Math.max(this.player.invulnTimer, 0.35);
        this.chunks.updateAroundPosition(this.player.x, this.player.y);
        snapCameraToTarget(this.camera, this.player.x, this.player.y);
        this.particles.spawnBurst(this.player.x, this.player.y - 6, '#7cf29c', 16);
        this.combatFx.spawnText(
          this.player.x,
          this.player.y - 28,
          `THEO ${msg.fromName}`,
          '#7cf29c'
        );
        this.sound.playTeleport();
        this.sendPlayerSyncNow();
        break;
      }

      case 'quest:completed': {
        if (this.mpMode !== 'multiplayer') return;
        const reward = this.mpPlayerId
          ? (msg.rewardsByPlayer[this.mpPlayerId] ?? msg.rewardPowerPoints)
          : msg.rewardPowerPoints;
        if (reward > 0) {
          const award = applyPowerPointsGain(
            {
              level: this.player.level,
              levelPoints: this.player.levelPoints,
              totalPowerPoints: this.player.powerPoints,
            },
            reward
          );
          this.player.level = award.next.level;
          this.player.levelPoints = award.next.levelPoints;
          this.player.powerPoints = award.next.totalPowerPoints;
          syncPlayerEvolutionStats(this.player, false, this.hasStormAuthority);
          if (this.player.hp > 0) {
            this.player.hp = this.player.maxHp;
          }
          if (award.levelsGained > 0) {
            syncPlayerEvolutionStats(this.player, true, this.hasStormAuthority);
            this.player.levelUpEffectTimer = 1.35;
            this.handleLevelUp(this.player.level, award.levelsGained);
          }
          this.combatFx.spawnText(
            this.player.x,
            this.player.y - 34,
            `+${reward} SM · HOÀN THÀNH NV!`,
            '#42f59e'
          );
          this.particles.spawnBurst(this.player.x, this.player.y - 12, '#42f59e', 24);
          this.sound.playLevelUp();
          this.sendPlayerSyncNow();
          this.emitHudSnapshot(true);
        }
        break;
      }
    }
  }

  private buildCombatCallbacks(): CombatCallbacks {
    const callbacks: CombatCallbacks = {
      onHitParticles: (x, y, color, count) =>
        this.particles.spawnBurst(x, y, color, count),
      onHitConnect: (killed, _gained, killedMonster) => {
        if (killed) {
          this.sound.playKill();
          if (killedMonster) {
            this.chunks.markMonsterDefeated(
              killedMonster,
              !isEyeOfStormBossId(killedMonster.id)
            );
            if (
              this.mpMode === 'solo' &&
              this.chunks.getWorldId() === 'quest' &&
              this.soloQuestSession
            ) {
              const outcome = this.soloQuestSession.onMonsterKilled(
                killedMonster.id,
                this.player.level,
                this.chunks
              );
              for (let i = 0; i < outcome.newMonsters.length; i++) {
                const nm = outcome.newMonsters[i];
                this.chunks.monsters.push(nm);
                this.particles.spawnBurst(nm.x, nm.y - 8, '#42f59e', 10);
              }
              if (outcome.waveAdvanced) {
                this.combatFx.spawnText(
                  this.player.x,
                  this.player.y - 36,
                  `LÀN SÓNG ${this.soloQuestSession.wave}/${this.soloQuestSession.trial.waves.length}`,
                  '#ffd859'
                );
              } else if (outcome.questCompleted) {
                const award = applyPowerPointsGain(
                  {
                    level: this.player.level,
                    levelPoints: this.player.levelPoints,
                    totalPowerPoints: this.player.powerPoints,
                  },
                  outcome.rewardPowerPoints
                );
                this.player.level = award.next.level;
                this.player.levelPoints = award.next.levelPoints;
                this.player.powerPoints = award.next.totalPowerPoints;
                if (this.player.hp > 0) {
                  this.player.hp = this.player.maxHp;
                }
                if (award.levelsGained > 0) {
                  syncPlayerEvolutionStats(this.player, true, this.hasStormAuthority);
                  this.player.levelUpEffectTimer = 1.35;
                  this.handleLevelUp(this.player.level, award.levelsGained);
                }
                this.combatFx.spawnText(
                  this.player.x,
                  this.player.y - 36,
                  `+${outcome.rewardPowerPoints} SM · HOÀN THÀNH NV!`,
                  '#42f59e'
                );
                this.particles.spawnBurst(this.player.x, this.player.y - 10, '#42f59e', 24);
                this.sound.playLevelUp();
              }
            }
          }
          this.saveProgress();
          this.emitHudSnapshot(true);
        } else {
          this.sound.playHit();
        }
      },
      onLevelUp: (newLevel, levelsGained) => {
        this.handleLevelUp(newLevel, levelsGained);
      },
    };

    if (this.mpMode === 'multiplayer') {
      const worldId = this.chunks.getWorldId();
      callbacks.onAuthoritativeMonsterHit = (
        m,
        damage,
        pushDirX,
        pushDirY,
        knockbackForce,
        options
      ) => {
        this.mpClient.send({
          type: 'combat:hit_monster',
          worldId,
          monsterId: m.id,
          damage,
          pushX: pushDirX,
          pushY: pushDirY,
          knockback: knockbackForce,
          slowPct: options.slowPct,
          slowDuration: options.slowDuration,
          stunDuration: options.stunDuration,
          textColor: options.textColor,
          particleColor: options.particleColor,
        });
      };
      callbacks.remoteTargets = this.remotePlayers
        .filter((rp) => rp.worldId === worldId)
        .map((rp) => ({
          id: rp.id,
          x: rp.x,
          y: rp.y,
          hitboxWidth: rp.hitboxWidth,
          isAlly: rp.isAlly,
          dead: rp.dead,
        }));
      callbacks.onHitRemotePlayer = (
        targetId,
        damage,
        pushDirX,
        pushDirY,
        knockbackForce,
        options
      ) => {
        this.mpClient.send({
          type: 'combat:hit_player',
          worldId,
          targetId,
          damage,
          pushX: pushDirX,
          pushY: pushDirY,
          knockback: knockbackForce,
          textColor: options.textColor,
          particleColor: options.particleColor,
        });
      };
    }

    return callbacks;
  }

  private captureSoloProgressRecord(): PlayerProgressRecord {
    const rawWorld = this.chunks.getWorldId();
    const currentWorld: SeasonWorldId =
      rawWorld === 'quest'
        ? (this.questReturnPose?.worldId ?? 'spring')
        : rawWorld;
    const posesByWorld: PlayerProgressRecord['posesByWorld'] = {};
    for (const [w, pose] of this.savedPoses.entries()) {
      posesByWorld[w] = pose;
    }
    if (rawWorld === 'quest') {
      if (this.questReturnPose) {
        posesByWorld[currentWorld] = {
          x: Math.round(this.questReturnPose.x),
          y: Math.round(this.questReturnPose.y),
          facing: this.questReturnPose.facing,
        };
      }
    } else {
      posesByWorld[currentWorld] = {
        x: Math.round(this.player.x),
        y: Math.round(this.player.y),
        facing: this.player.facing,
      };
    }

    return {
      schemaVersion: 1,
      syncVersion: this.syncVersion,
      updatedAt: Date.now(),
      worldId: currentWorld,
      seed: this.chunks.getSeed(),
      gender: this.player.gender,
      runGateSalt: this.runGateSalt,
      level: this.player.level,
      levelPoints: this.player.levelPoints,
      totalPowerPoints: this.player.powerPoints,
      kills: this.player.kills,
      defeatedByWorld: this.chunks.exportDefeatedByWorld(),
      posesByWorld,
      unlockedSkills: [...this.unlockedSkills],
      equippedSkills: [...this.equippedSkills],
      skillLevels: { ...this.skillLevels },
      pendingSkillChoices: this.pendingSkillChoices,
    };
  }

  private resetPlayerForFreshMultiplayerRoom(): void {
    this.hasStormAuthority = false;
    this.stormRevealed = false;
    this.wasInEyeOfStorm = false;
    this.eyeBannerTimer = 0;

    this.player.facing = 'down';
    this.player.isMoving = false;
    this.player.walkPhase = 0;
    this.player.level = 1;
    this.player.levelPoints = 0;
    this.player.powerPoints = 0;
    this.player.kills = 0;
    this.player.maxHp = PLAYER_MAX_HP;
    syncPlayerEvolutionStats(this.player, true, false);

    this.unlockedSkills = createInitialUnlockedSkills(false);
    this.equippedSkills = createInitialLoadout(false, this.unlockedSkills);
    this.skillLevels = normalizeSkillLevels(undefined, this.unlockedSkills);
    this.pendingSkillChoices = 0;
    this.levelUpChoiceOpen = false;
    this.collectionOpen = false;
    this.levelUpBannerTimer = 0;
    this.levelUpBannerLevel = null;
    this.levelUpBannerStage = '';
    this.levelUpBannerSkill = null;
    resetAllCooldowns(this.skillCooldowns);

    this.player.levelUpEffectTimer = 0;
    this.player.invulnTimer = 0.8;
    this.player.hitFlashTimer = 0;
    this.player.attackCooldown = 0;
    this.player.attackBufferTimer = 0;
    this.player.shieldHp = 0;
    this.player.shieldTimer = 0;
    this.player.speedBuffPct = 0;
    this.player.speedBuffTimer = 0;
    this.player.combatTimer = 0;
    this.player.knockbackVx = 0;
    this.player.knockbackVy = 0;
    this.pendingGameOverTimer = 0;
  }

  private restoreSoloStateAfterMultiplayer(): void {
    this.hasStormAuthority = this.soloBaseStormAuthority;
    this.stormRevealed = false;
    this.questReturnPose = null;
    this.soloQuestSession = null;
    this.mpQuestState = null;
    const record = this.soloProgressBackup ?? this.storage.load();
    this.soloProgressBackup = null;

    this.savedPoses.clear();
    this.chunks.clearDefeatedHistory();

    if (record) {
      this.runGateSalt = record.runGateSalt ?? createRandomGateSalt();
      this.chunks.setGateSalt(this.runGateSalt);
      this.chunks.restoreDefeatedByWorld(record.defeatedByWorld);
      this.chunks.switchWorld(record.worldId, record.seed);

      for (const [w, pose] of Object.entries(record.posesByWorld)) {
        if (pose) {
          this.savedPoses.set(w as SeasonWorldId, pose);
        }
      }
      const restoredPose = this.savedPoses.get(record.worldId);
      const spawn = this.chunks.getSpawnPoint();
      this.player.gender = record.gender ?? 'male';
      this.player.x = restoredPose ? restoredPose.x : spawn.x;
      this.player.y = restoredPose ? restoredPose.y : spawn.y;
      this.player.facing = restoredPose ? restoredPose.facing : 'down';
      this.player.level = record.level;
      this.player.levelPoints = record.levelPoints;
      this.player.powerPoints = record.totalPowerPoints;
      this.player.kills = record.kills;
      syncPlayerEvolutionStats(this.player, true, this.hasStormAuthority);

      this.unlockedSkills = normalizeUnlockedSkills({
        rawUnlocked: record.unlockedSkills,
        level: this.player.level,
        hasStormAuthority: this.hasStormAuthority,
        fallbackEquipped: record.equippedSkills,
      });
      this.equippedSkills = record.equippedSkills
        ? normalizeEquippedLoadout(
            record.equippedSkills,
            this.hasStormAuthority,
            this.unlockedSkills
          )
        : createInitialLoadout(this.hasStormAuthority, this.unlockedSkills);
      this.skillLevels = normalizeSkillLevels(
        record.skillLevels,
        this.unlockedSkills
      );
      this.pendingSkillChoices = record.pendingSkillChoices ?? 0;
      if (this.pendingSkillChoices > 0 && !this.hasAnyAvailableSkillChoice()) {
        this.pendingSkillChoices = 0;
      }
    } else {
      this.runGateSalt = createRandomGateSalt();
      this.chunks.setGateSalt(this.runGateSalt);
      this.chunks.switchWorld('spring', DEFAULT_WORLD_SEED);
      const spawn = this.chunks.getSpawnPoint();
      this.player.x = spawn.x;
      this.player.y = spawn.y;
      this.player.facing = 'down';
      this.player.level = 1;
      this.player.levelPoints = 0;
      this.player.powerPoints = 0;
      this.player.kills = 0;
      this.player.maxHp = PLAYER_MAX_HP;
      syncPlayerEvolutionStats(this.player, true, this.hasStormAuthority);
      this.unlockedSkills = createInitialUnlockedSkills(this.hasStormAuthority);
      this.equippedSkills = createInitialLoadout(
        this.hasStormAuthority,
        this.unlockedSkills
      );
      this.skillLevels = {};
      this.pendingSkillChoices = 0;
    }

    this.player.isMoving = false;
    this.player.walkPhase = 0;
    this.player.shieldHp = 0;
    this.player.shieldTimer = 0;
    this.player.speedBuffPct = 0;
    this.player.speedBuffTimer = 0;
    this.player.combatTimer = 0;
    this.player.invulnTimer = 0;
    this.player.hitFlashTimer = 0;
    this.player.knockbackVx = 0;
    this.player.knockbackVy = 0;
    this.levelUpChoiceOpen = false;
    this.collectionOpen = false;
    this.pendingGameOverTimer = 0;
    this.levelUpBannerTimer = 0;
    this.levelUpBannerLevel = null;
    this.levelUpBannerStage = '';
    this.levelUpBannerSkill = null;
    this.wasInEyeOfStorm = false;
    this.eyeBannerTimer = 0;
    resetAllCooldowns(this.skillCooldowns);
    this.particles.clear();
    this.combatFx.clear();
    this.skillRuntime.clear();
    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    snapCameraToTarget(this.camera, this.player.x, this.player.y);
    this.minimap.invalidate();
  }

  saveProgress(): PlayerProgressRecord {
    const record = this.captureSoloProgressRecord();
    if (this.mpMode === 'multiplayer') {
      return record;
    }
    this.syncVersion += 1;
    record.syncVersion = this.syncVersion;
    this.storage.save(record);
    return record;
  }

  private hasAnyAvailableSkillChoice(): boolean {
    return (
      pickRandomLockedSkill(this.unlockedSkills, this.hasStormAuthority) !== null ||
      canUpgradeAnyUnlockedSkill(this.unlockedSkills, this.skillLevels)
    );
  }

  setCollectionOpen(open: boolean): void {
    this.collectionOpen = open;
    if (open) {
      this.input.clearAll();
    }
    this.emitHudSnapshot(true);
  }

  setLevelUpChoiceOpen(open: boolean): void {
    this.levelUpChoiceOpen = open && this.pendingSkillChoices > 0;
    if (this.levelUpChoiceOpen) {
      this.input.clearAll();
    }
    this.emitHudSnapshot(true);
  }

  isInCombat(): boolean {
    if (this.player.combatTimer > 0) return true;
    for (let i = 0; i < this.chunks.monsters.length; i++) {
      const m = this.chunks.monsters[i];
      if (m.dead) continue;
      if (
        m.aiState === 'chase' ||
        m.aiState === 'sprint' ||
        m.aiState === 'flee' ||
        m.aiState === 'windup' ||
        m.aiState === 'attack' ||
        m.aiState === 'skill_windup' ||
        m.aiState === 'skill_cast' ||
        m.aiState === 'teleport_out' ||
        m.aiState === 'teleport_in'
      ) {
        if (Math.hypot(m.x - this.player.x, m.y - this.player.y) <= 240) {
          return true;
        }
      }
    }
    return false;
  }

  equipSkill(skillId: string, slotIndex: number): LoadoutMutationResult {
    const res = equipSkillInLoadout({
      equipped: this.equippedSkills,
      skillId,
      slotIndex,
      hasStormAuthority: this.hasStormAuthority,
      inCombat: this.isInCombat(),
      unlockedSkills: this.unlockedSkills,
    });
    if (res.ok) {
      this.equippedSkills = res.equipped;
      this.saveProgress();
      this.emitHudSnapshot(true);
    }
    return res;
  }

  unequipSkill(slotIndex: number): LoadoutMutationResult {
    const res = unequipSkillFromLoadout({
      equipped: this.equippedSkills,
      slotIndex,
      hasStormAuthority: this.hasStormAuthority,
      inCombat: this.isInCombat(),
      unlockedSkills: this.unlockedSkills,
    });
    if (res.ok) {
      this.equippedSkills = res.equipped;
      this.saveProgress();
      this.emitHudSnapshot(true);
    }
    return res;
  }

  private handleLevelUp(newLevel: number, levelsGained: number): void {
    this.sound.playLevelUp();
    this.pendingSkillChoices += Math.max(1, Math.floor(levelsGained));
    if (!this.hasAnyAvailableSkillChoice()) {
      this.pendingSkillChoices = 0;
    }

    this.levelUpBannerTimer = 3.2;
    this.levelUpBannerLevel = newLevel;
    this.levelUpBannerStage = this.player.evolutionLabel;
    this.levelUpBannerSkill =
      this.pendingSkillChoices > 0
        ? 'Chọn kỹ năng ngẫu nhiên hoặc nâng cấp!'
        : null;

    if (this.pendingSkillChoices > 0) {
      this.levelUpChoiceOpen = true;
      this.input.clearAll();
      this.listeners.onLevelUpChoiceRequested?.();
    }

    this.saveProgress();
    this.emitHudSnapshot(true);
  }

  claimRandomSkillChoice(): { ok: boolean; skillId?: string; skillName?: string } {
    if (this.pendingSkillChoices <= 0) return { ok: false };
    const unlockRes = unlockRandomSkillsForLevelUp({
      unlockedSkills: this.unlockedSkills,
      equippedSkills: this.equippedSkills,
      levelsGained: 1,
      hasStormAuthority: this.hasStormAuthority,
    });
    const picked = unlockRes.newlyUnlocked[0];
    if (!picked) return { ok: false };

    this.unlockedSkills = unlockRes.unlockedSkills;
    this.equippedSkills = unlockRes.equippedSkills;
    this.skillLevels = normalizeSkillLevels(this.skillLevels, this.unlockedSkills);
    this.pendingSkillChoices = Math.max(0, this.pendingSkillChoices - 1);
    if (this.pendingSkillChoices === 0 || !this.hasAnyAvailableSkillChoice()) {
      this.pendingSkillChoices = 0;
      this.levelUpChoiceOpen = false;
    }

    this.levelUpBannerTimer = 2.8;
    this.levelUpBannerSkill = `Mở mới: ${picked.name}`;
    this.particles.spawnBurst(
      this.player.x,
      this.player.y - 10,
      picked.visual.primaryColor,
      16
    );
    this.combatFx.spawnText(
      this.player.x,
      this.player.y - 32,
      `+${picked.name}`,
      picked.visual.primaryColor
    );
    this.sound.playSkillCast(picked.season);
    this.saveProgress();
    this.emitHudSnapshot(true);
    return { ok: true, skillId: picked.id, skillName: picked.name };
  }

  claimSkillUpgradeChoice(skillId: string): UpgradeSkillResult {
    if (this.pendingSkillChoices <= 0) {
      return {
        ok: false,
        reason: 'not_unlocked',
        skillId,
        previousRank: 0,
        newRank: 0,
        skillLevels: { ...this.skillLevels },
      };
    }

    const res = upgradeExistingSkill({
      skillId,
      unlockedSkills: this.unlockedSkills,
      skillLevels: this.skillLevels,
    });
    if (!res.ok) return res;

    this.skillLevels = res.skillLevels;
    this.pendingSkillChoices = Math.max(0, this.pendingSkillChoices - 1);
    if (this.pendingSkillChoices === 0 || !this.hasAnyAvailableSkillChoice()) {
      this.pendingSkillChoices = 0;
      this.levelUpChoiceOpen = false;
    }

    const skill = getSkillById(skillId);
    if (skill) {
      this.levelUpBannerTimer = 2.8;
      this.levelUpBannerSkill = `Nâng cấp: ${skill.name} (Cấp ${res.newRank})`;
      this.particles.spawnBurst(
        this.player.x,
        this.player.y - 10,
        skill.visual.secondaryColor,
        16
      );
      this.combatFx.spawnText(
        this.player.x,
        this.player.y - 32,
        `${skill.name} C${res.newRank}`,
        '#ffd859'
      );
      this.sound.playLevelUp();
    }

    this.saveProgress();
    this.emitHudSnapshot(true);
    return res;
  }

  /**
   * Future boss event hook: reveals the Storm Bearer when the Eye of the Storm Boss Event starts.
   */
  triggerEyeOfStormEvent(): void {
    if (this.hasStormAuthority) {
      this.stormRevealed = true;
      this.emitHudSnapshot(true);
    }
  }

  castSkillSlot(slotIndex: number): boolean {
    if (this.gameState !== 'playing' || this.player.hp <= 0) return false;
    const capacity = getMaxSkillSlots(this.hasStormAuthority);
    if (slotIndex < 0 || slotIndex >= capacity) return false;

    const skillId = this.equippedSkills[slotIndex];
    if (!skillId) return false;

    const skill = getSkillById(skillId);
    if (!skill || !canUseSkill(skill, this.hasStormAuthority)) return false;
    if (!isSkillReady(this.skillCooldowns, skill.id)) return false;

    this.sound.playSkillCast(skill.season);

    const rank = getSkillLevel(this.skillLevels, skill.id);
    const effectiveSkill = getEffectiveSkillDefinition(skill, rank);
    const aimAngle = this.resolveAimAngle();
    const worldId = this.chunks.getWorldId();
    const prevHp = this.player.hp;
    const prevShield = this.player.shieldHp;

    const partyMembers =
      this.mpMode === 'multiplayer'
        ? this.remotePlayers
            .filter((rp) => rp.worldId === worldId && rp.isAlly && !rp.dead)
            .map((rp) => ({ playerId: rp.id, x: rp.x, y: rp.y }))
        : undefined;

    if (this.mpMode === 'multiplayer') {
      this.mpClient.send({
        type: 'player:action',
        worldId,
        action: 'skill',
        x: Math.round(this.player.x * 10) / 10,
        y: Math.round(this.player.y * 10) / 10,
        aimAngle,
        skillId: skill.id,
        skillLevel: rank,
      });
    }

    const res = this.skillRuntime.executeSkill(
      skill,
      this.player,
      aimAngle,
      this.chunks.monsters,
      this.chunks,
      this.camera,
      this.combatFx,
      this.buildCombatCallbacks(),
      { skillLevel: rank, partyMembers }
    );

    if (this.mpMode === 'multiplayer') {
      if (this.player.hp > prevHp || this.player.shieldHp > prevShield) {
        this.mpClient.send({
          type: 'player:heal',
          amount: Math.max(0, Math.round(this.player.hp - prevHp)),
          shieldHp: Math.round(this.player.shieldHp),
        });
      }
      if (res.teleportedPartyIds && res.teleportedPartyIds.length > 0) {
        this.mpClient.send({
          type: 'party:teleport',
          worldId,
          targetIds: res.teleportedPartyIds,
          toX: Math.round(this.player.x),
          toY: Math.round(this.player.y),
        });
      }
    }

    startSkillCooldown(
      this.skillCooldowns,
      skill,
      res.cooldownOverride,
      effectiveSkill.cooldown
    );
    if (res.hitstop > 0) {
      this.hitstopTimer = res.hitstop;
    }
    this.emitHudSnapshot(true);
    return true;
  }

  toggleMute(): void {
    this.sound.toggleMute();
    this.emitHudSnapshot(true);
  }

  requestAttack(clientX?: number, clientY?: number): void {
    if (this.gameState !== 'playing' || this.player.hp <= 0) return;

    if (clientX !== undefined && clientY !== undefined) {
      this.pendingAimAngle = this.resolveAimAngle(clientX, clientY);
    } else if (this.hasMouseAim) {
      this.pendingAimAngle = this.resolveAimAngle();
    } else {
      this.pendingAimAngle = null;
    }

    this.player.attackBufferTimer = 0.14;
  }

  tryEnterNearbyGate(): boolean {
    if (this.gameState !== 'playing' || this.gateCooldownTimer > 0) return false;
    const gate = findNearestInteractableGate(
      this.chunks.getWorldId(),
      this.player.x,
      this.player.y,
      this.chunks.getSeed(),
      this.runGateSalt
    );
    if (!gate) return false;
    this.enterPortalGate(gate);
    return true;
  }

  enterPortalGate(gate: PortalGate): void {
    if (gate.kind === 'quest') {
      this.enterQuestWorld();
      return;
    }
    if (gate.kind === 'return') {
      this.exitQuestWorld();
      return;
    }
    this.enterSeasonalGate(gate.targetWorld as SeasonWorldId);
  }

  enterQuestWorld(): void {
    const currentWorld = this.chunks.getWorldId();
    if (currentWorld === 'quest') return;

    this.questReturnPose = {
      worldId: currentWorld,
      x: this.player.x,
      y: this.player.y,
      facing: this.player.facing,
    };
    this.savedPoses.set(currentWorld, {
      x: this.player.x,
      y: this.player.y,
      facing: this.player.facing,
    });

    this.chunks.switchWorld('quest', this.chunks.getSeed());
    const spawn = this.chunks.getSpawnPoint();
    this.player.x = spawn.x;
    this.player.y = spawn.y;
    this.player.facing = 'down';
    this.player.isMoving = false;
    this.player.walkPhase = 0;

    this.gateCooldownTimer = 1.0;
    this.gateTransitionTimer = 2.4;
    this.gateTransitionLabel = WORLD_META.quest.name;

    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    this.particles.clear();
    this.particles.spawnBurst(
      this.player.x,
      this.player.y - 6,
      WORLD_META.quest.accent,
      20
    );
    this.combatFx.clear();
    this.skillRuntime.clear();
    this.remoteSlashes = [];
    this.minimap.invalidate();
    snapCameraToTarget(this.camera, this.player.x, this.player.y);
    this.sound.playSkillCast('storm');

    if (this.mpMode === 'solo') {
      this.soloQuestSession = new QuestSession();
      const spawned = this.soloQuestSession.startQuest(
        0,
        this.player.level,
        this.chunks,
        1
      );
      for (let i = 0; i < spawned.length; i++) {
        this.chunks.monsters.push(spawned[i]);
      }
      this.mpQuestState = null;
    } else {
      this.soloQuestSession = null;
      this.mpQuestState = null;
      this.sendPlayerSyncNow();
    }

    this.saveProgress();
    this.emitHudSnapshot(true);
  }

  exitQuestWorld(): void {
    if (this.chunks.getWorldId() !== 'quest') return;
    const ret = this.questReturnPose ?? {
      worldId: 'spring' as SeasonWorldId,
      x: 0,
      y: 0,
      facing: 'down' as CardinalDirection,
    };
    this.questReturnPose = null;
    this.soloQuestSession = null;
    this.mpQuestState = null;

    this.chunks.switchWorld(ret.worldId, this.chunks.getSeed());
    const fallbackSpawn = this.chunks.getSpawnPoint();
    this.player.x = ret.x !== 0 || ret.y !== 0 ? ret.x : fallbackSpawn.x;
    this.player.y = ret.x !== 0 || ret.y !== 0 ? ret.y : fallbackSpawn.y;
    this.player.facing = ret.facing;
    this.player.isMoving = false;
    this.player.walkPhase = 0;

    this.gateCooldownTimer = 1.4;
    this.gateTransitionTimer = 2.2;
    this.gateTransitionLabel = WORLD_META[ret.worldId].name;

    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    this.particles.clear();
    this.particles.spawnBurst(
      this.player.x,
      this.player.y - 6,
      WORLD_META[ret.worldId].accent,
      18
    );
    this.combatFx.clear();
    this.skillRuntime.clear();
    this.remoteSlashes = [];
    this.minimap.invalidate();
    snapCameraToTarget(this.camera, this.player.x, this.player.y);
    this.sound.playSkillCast(ret.worldId);
    this.saveProgress();
    this.sendPlayerSyncNow();
    this.emitHudSnapshot(true);
  }

  joinTeammatesInQuest(): void {
    if (this.mpMode !== 'multiplayer' || this.gameState !== 'playing') return;
    if (this.chunks.getWorldId() === 'quest') return;
    this.enterQuestWorld();
  }

  enterSeasonalGate(targetWorld: SeasonWorldId): void {
    const currentWorld = this.chunks.getWorldId();
    if (currentWorld === targetWorld) return;

    this.questReturnPose = null;
    this.soloQuestSession = null;
    this.mpQuestState = null;

    this.chunks.switchWorld(targetWorld, this.chunks.getSeed());
    const spawn = this.chunks.getSpawnPoint();
    this.player.x = spawn.x;
    this.player.y = spawn.y;
    this.player.facing = 'down';
    this.player.isMoving = false;
    this.player.walkPhase = 0;

    this.gateCooldownTimer = 0.9;
    this.gateTransitionTimer = 2.2;
    this.gateTransitionLabel = WORLD_META[targetWorld].name;

    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    this.particles.clear();
    this.particles.spawnBurst(
      this.player.x,
      this.player.y - 6,
      WORLD_META[targetWorld].accent,
      18
    );
    this.combatFx.clear();
    this.skillRuntime.clear();
    this.remoteSlashes = [];
    this.minimap.invalidate();
    snapCameraToTarget(this.camera, this.player.x, this.player.y);
    this.sound.playSkillCast(targetWorld);
    this.saveProgress();
    this.sendPlayerSyncNow();
    this.emitHudSnapshot(true);
  }

  switchWorld(nextWorldId: SeasonWorldId): void {
    const currentWorld = this.chunks.getWorldId();
    if (currentWorld === nextWorldId) return;

    if (currentWorld !== 'quest') {
      this.savedPoses.set(currentWorld, {
        x: this.player.x,
        y: this.player.y,
        facing: this.player.facing,
      });
    }
    this.questReturnPose = null;
    this.soloQuestSession = null;
    this.mpQuestState = null;

    this.chunks.switchWorld(nextWorldId, this.chunks.getSeed());
    const saved = this.savedPoses.get(nextWorldId);
    const targetPose = saved ?? {
      ...this.chunks.getSpawnPoint(),
      facing: 'down' as CardinalDirection,
    };

    this.player.x = targetPose.x;
    this.player.y = targetPose.y;
    this.player.facing = targetPose.facing;
    this.player.isMoving = false;
    this.player.walkPhase = 0;

    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    this.particles.clear();
    this.combatFx.clear();
    this.skillRuntime.clear();
    this.remoteSlashes = [];
    this.minimap.invalidate();
    snapCameraToTarget(this.camera, this.player.x, this.player.y);
    this.saveProgress();
    this.sendPlayerSyncNow();
    this.emitHudSnapshot(true);
  }

  setGender(gender: PlayerGender): void {
    if (this.player.gender === gender) return;
    this.player.gender = gender;
    this.saveProgress();
    this.sendPlayerSyncNow();
    this.emitHudSnapshot(true);
  }

  startGame(): void {
    this.input.clearAll();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    snapCameraToTarget(this.camera, this.player.x, this.player.y);
    this.setGameState('playing');
    this.mainCanvas.focus();
  }

  pauseGame(): void {
    if (this.gameState !== 'playing') return;
    this.input.clearAll();
    this.saveProgress();
    this.setGameState('paused');
  }

  resumeGame(): void {
    if (this.gameState !== 'paused') return;
    this.input.clearAll();
    this.setGameState('playing');
    this.mainCanvas.focus();
  }

  /**
   * Respawns player at current world's safe spawn with full HP while keeping earned level and Power Points.
   */
  respawnKeepProgress(): void {
    const spawn = this.chunks.getSpawnPoint();
    this.player.x = spawn.x;
    this.player.y = spawn.y;
    this.player.facing = 'down';
    this.player.isMoving = false;
    this.player.walkPhase = 0;
    syncPlayerEvolutionStats(this.player, true, this.hasStormAuthority);
    this.player.invulnTimer = 1.0;
    this.player.hitFlashTimer = 0;
    this.player.attackCooldown = 0;
    this.player.attackBufferTimer = 0;
    this.player.shieldHp = 0;
    this.player.shieldTimer = 0;
    this.player.speedBuffPct = 0;
    this.player.speedBuffTimer = 0;
    this.player.combatTimer = 0;
    this.player.knockbackVx = 0;
    this.player.knockbackVy = 0;

    this.pendingGameOverTimer = 0;
    this.hitstopTimer = 0;
    this.combatFx.clear();
    this.skillRuntime.clear();
    resetAllCooldowns(this.skillCooldowns);
    this.particles.clear();
    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    snapCameraToTarget(this.camera, this.player.x, this.player.y);
    this.minimap.invalidate();
    this.input.clearAll();
    this.saveProgress();
    if (this.mpMode === 'multiplayer') {
      this.mpClient.send({
        type: 'player:respawn',
        worldId: this.chunks.getWorldId(),
        x: Math.round(this.player.x),
        y: Math.round(this.player.y),
      });
      this.sendPlayerSyncNow();
    }
    this.setGameState('playing');
    this.mainCanvas.focus();
  }

  /**
   * Resets all saved character progression back to Level 1 / 0 Power Points.
   */
  restartRun(): void {
    this.storage.clear();
    this.syncVersion = 0;
    this.savedPoses.clear();
    this.runGateSalt = createRandomGateSalt();
    this.chunks.setGateSalt(this.runGateSalt);
    this.chunks.clearDefeatedHistory();
    this.chunks.switchWorld(this.chunks.getWorldId(), this.chunks.getSeed());
    const spawn = this.chunks.getSpawnPoint();

    this.player.x = spawn.x;
    this.player.y = spawn.y;
    this.player.facing = 'down';
    this.player.isMoving = false;
    this.player.walkPhase = 0;
    this.player.level = 1;
    this.player.levelPoints = 0;
    this.player.powerPoints = 0;
    this.player.kills = 0;
    this.player.maxHp = PLAYER_MAX_HP;
    syncPlayerEvolutionStats(this.player, true, this.hasStormAuthority);
    this.unlockedSkills = createInitialUnlockedSkills(this.hasStormAuthority);
    this.equippedSkills = createInitialLoadout(
      this.hasStormAuthority,
      this.unlockedSkills
    );
    this.skillLevels = {};
    this.pendingSkillChoices = 0;
    this.levelUpChoiceOpen = false;
    resetAllCooldowns(this.skillCooldowns);
    this.player.levelUpEffectTimer = 0;
    this.player.invulnTimer = 0;
    this.player.hitFlashTimer = 0;
    this.player.attackCooldown = 0;
    this.player.attackBufferTimer = 0;
    this.player.shieldHp = 0;
    this.player.shieldTimer = 0;
    this.player.speedBuffPct = 0;
    this.player.speedBuffTimer = 0;
    this.player.combatTimer = 0;
    this.player.knockbackVx = 0;
    this.player.knockbackVy = 0;

    this.pendingGameOverTimer = 0;
    this.levelUpBannerTimer = 0;
    this.levelUpBannerLevel = null;
    this.levelUpBannerStage = '';
    this.levelUpBannerSkill = null;
    this.gateCooldownTimer = 0;
    this.gateTransitionTimer = 0;
    this.gateTransitionLabel = null;
    this.hitstopTimer = 0;
    this.combatFx.clear();
    this.skillRuntime.clear();
    this.particles.clear();
    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    snapCameraToTarget(this.camera, this.player.x, this.player.y);
    this.minimap.invalidate();
    this.input.clearAll();
    this.setGameState('playing');
    this.mainCanvas.focus();
  }

  resetPlayerPosition(): void {
    const spawn = this.chunks.getSpawnPoint();
    this.player.x = spawn.x;
    this.player.y = spawn.y;
    this.player.facing = 'down';
    this.player.isMoving = false;
    this.player.walkPhase = 0;
    this.wasInEyeOfStorm = false;
    this.eyeBannerTimer = 0;
    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    snapCameraToTarget(this.camera, this.player.x, this.player.y);
    this.minimap.invalidate();
    this.input.clearAll();
    this.saveProgress();
    this.setGameState('playing');
    this.emitHudSnapshot(true);
  }

  teleportToTile(tx: number, ty: number): void {
    this.player.x = (tx + 0.5) * this.chunks.tileSize;
    this.player.y = (ty + 0.5) * this.chunks.tileSize;
    this.player.facing = 'right';
    this.player.isMoving = false;
    this.player.walkPhase = 0;
    this.player.knockbackVx = 0;
    this.player.knockbackVy = 0;

    this.chunks.updateAroundPosition(this.player.x, this.player.y);
    this.particles.clear();
    this.combatFx.clear();
    this.skillRuntime.clear();
    this.minimap.invalidate();
    snapCameraToTarget(this.camera, this.player.x, this.player.y);

    const tileX = Math.floor(this.player.x / this.chunks.tileSize);
    const tileY = Math.floor(this.player.y / this.chunks.tileSize);
    const inEye = isInsideEyeOfStormZone(tileX, tileY);
    if (inEye && !this.wasInEyeOfStorm) {
      this.eyeBannerTimer = 3.6;
      this.triggerEyeOfStormEvent();
      this.sound.playSkillCast('storm');
      this.particles.spawnBurst(this.player.x, this.player.y - 8, '#c985ff', 22);
    }
    this.wasInEyeOfStorm = inEye;

    this.input.clearAll();
    this.saveProgress();
    this.setGameState('playing');
    this.mainCanvas.focus();
    this.emitHudSnapshot(true);
  }

  approachEyeOfStorm(): void {
    if (this.chunks.getWorldId() === 'quest') {
      const targetWorld = this.questReturnPose?.worldId ?? 'spring';
      this.questReturnPose = null;
      this.soloQuestSession = null;
      this.mpQuestState = null;
      this.chunks.switchWorld(targetWorld, this.chunks.getSeed());
    }
    this.teleportToTile(EYE_OF_STORM_APPROACH_TILE_X, EYE_OF_STORM_APPROACH_TILE_Y);
  }

  returnToTitle(): void {
    this.input.clearAll();
    if (this.player.hp <= 0) {
      this.respawnKeepProgress();
    }
    this.setGameState('title');
  }

  private setGameState(next: GameState): void {
    this.gameState = next;
    document.body.dataset.state = next;
    this.emitHudSnapshot(true);
  }

  private tickMultiplayerVisuals(dt: number): void {
    if (this.mpMode !== 'multiplayer') return;

    const lerpRate = Math.min(1, dt * 18);
    for (let i = 0; i < this.remotePlayers.length; i++) {
      const rp = this.remotePlayers[i];
      rp.x += (rp.targetX - rp.x) * lerpRate;
      rp.y += (rp.targetY - rp.y) * lerpRate;
      if (rp.hitFlashTimer > 0) {
        rp.hitFlashTimer = Math.max(0, rp.hitFlashTimer - dt);
      }
      if (rp.invulnTimer > 0) {
        rp.invulnTimer = Math.max(0, rp.invulnTimer - dt);
      }
      if (rp.isMoving && !rp.dead) {
        rp.walkPhase = (rp.walkPhase + dt * 10) % (Math.PI * 2);
      }
    }

    for (let i = this.remoteSlashes.length - 1; i >= 0; i--) {
      const s = this.remoteSlashes[i];
      s.timer -= dt;
      if (s.timer <= 0) {
        this.remoteSlashes.splice(i, 1);
      }
    }

    let noticeRemoved = false;
    for (let i = this.mpNotices.length - 1; i >= 0; i--) {
      this.mpNotices[i].timer -= dt;
      if (this.mpNotices[i].timer <= 0) {
        this.mpNotices.splice(i, 1);
        noticeRemoved = true;
      }
    }
    if (noticeRemoved) {
      this.emitHudSnapshot(true);
    }
  }

  private update(dt: number): void {
    if (this.gameState === 'paused' || this.gameState === 'gameover') {
      if (this.mpMode === 'multiplayer') {
        this.elapsedSec += dt;
        this.tickMultiplayerVisuals(dt);
        this.particles.update(dt, this.camera, this.chunks.getWorldId());
      }
      return;
    }

    this.elapsedSec += dt;

    if (this.gameState === 'title') {
      updateTitleTourCamera(this.camera, this.elapsedSec);
      this.chunks.updateAroundPosition(
        this.camera.x + this.camera.viewWidth * 0.5,
        this.camera.y + this.camera.viewHeight * 0.5
      );
      this.particles.update(dt, this.camera, this.chunks.getWorldId());
      return;
    }

    this.tickMultiplayerVisuals(dt);

    if (this.collectionOpen || this.levelUpChoiceOpen) {
      return;
    }

    tickCooldowns(this.skillCooldowns, dt);

    // Delayed defeat transition beat
    if (this.pendingGameOverTimer > 0) {
      this.pendingGameOverTimer -= dt;
      this.particles.update(dt, this.camera, this.chunks.getWorldId());
      updateCameraFollow(this.camera, this.player, dt);
      if (this.pendingGameOverTimer <= 0) {
        this.setGameState('gameover');
      }
      return;
    }

    // Hitstop pauses gameplay simulation briefly while camera/particles keep ticking
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
      updateCameraFollow(this.camera, this.player, dt);
      this.particles.update(dt, this.camera, this.chunks.getWorldId());
      return;
    }

    if (this.levelUpBannerTimer > 0) {
      this.levelUpBannerTimer = Math.max(0, this.levelUpBannerTimer - dt);
      if (this.levelUpBannerTimer <= 0) {
        this.levelUpBannerLevel = null;
        this.levelUpBannerStage = '';
        this.levelUpBannerSkill = null;
      }
    }

    if (this.gateCooldownTimer > 0) {
      this.gateCooldownTimer = Math.max(0, this.gateCooldownTimer - dt);
    }
    if (this.gateTransitionTimer > 0) {
      this.gateTransitionTimer = Math.max(0, this.gateTransitionTimer - dt);
      if (this.gateTransitionTimer <= 0) {
        this.gateTransitionLabel = null;
      }
    }

    if (this.eyeBannerTimer > 0) {
      this.eyeBannerTimer = Math.max(0, this.eyeBannerTimer - dt);
    }

    const axis = this.input.getMoveAxis();
    updatePlayer(this.player, axis.x, axis.y, dt, this.chunks);

    const curTileX = Math.floor(this.player.x / this.chunks.tileSize);
    const curTileY = Math.floor(this.player.y / this.chunks.tileSize);
    const nowInEye =
      this.chunks.getWorldId() !== 'quest' &&
      isInsideEyeOfStormZone(curTileX, curTileY);
    if (nowInEye && !this.wasInEyeOfStorm) {
      this.eyeBannerTimer = 3.6;
      this.triggerEyeOfStormEvent();
      this.sound.playSkillCast('storm');
      this.particles.spawnBurst(this.player.x, this.player.y - 8, '#c985ff', 20);
    }
    this.wasInEyeOfStorm = nowInEye;

    if (this.gateCooldownTimer <= 0) {
      const triggeredGate = findTriggeredGate(
        this.chunks.getWorldId(),
        this.player.x,
        this.player.y,
        this.chunks.getSeed(),
        this.runGateSalt
      );
      if (triggeredGate) {
        this.enterPortalGate(triggeredGate);
        return;
      }
    }

    // Buffered normal attack execution
    if (this.player.attackBufferTimer > 0 && this.player.attackCooldown <= 0) {
      const aimAngle =
        this.pendingAimAngle !== null
          ? this.pendingAimAngle
          : facingToAngle(this.player.facing);
      this.pendingAimAngle = null;
      this.sound.playSlash();

      if (this.mpMode === 'multiplayer') {
        this.mpClient.send({
          type: 'player:action',
          worldId: this.chunks.getWorldId(),
          action: 'slash',
          x: Math.round(this.player.x * 10) / 10,
          y: Math.round(this.player.y * 10) / 10,
          aimAngle,
        });
      }

      const res = executePlayerNormalAttack(
        this.player,
        this.chunks.monsters,
        aimAngle,
        this.camera,
        this.combatFx,
        this.buildCombatCallbacks()
      );
      if (res.hitstop > 0) {
        this.hitstopTimer = res.hitstop;
      }
    }

    this.chunks.updateAroundPosition(this.player.x, this.player.y);

    if (this.mpMode === 'solo') {
      if (this.chunks.getWorldId() === 'quest' && this.soloQuestSession) {
        const nextWave = this.soloQuestSession.tick(
          dt,
          this.player.level,
          this.chunks,
          1
        );
        if (nextWave) {
          for (let i = 0; i < nextWave.length; i++) {
            this.chunks.monsters.push(nextWave[i]);
            this.particles.spawnBurst(nextWave[i].x, nextWave[i].y - 6, '#42f59e', 8);
          }
          this.emitHudSnapshot(true);
        }
      }

      const respawned = this.chunks.updateMonsterRespawns(
        dt,
        this.player.x,
        this.player.y
      );
      for (let i = 0; i < respawned.length; i++) {
        const rm = respawned[i];
        this.particles.spawnBurst(rm.x, rm.y - 6, '#d9cbb0', 6);
      }

      // Update monster AI & attacks
      updateMonsters(this.chunks.monsters, this.player, this.chunks, dt, {
        onMeleeStrike: (monster, radius, damageMultiplier = 1) => {
          const dist = Math.hypot(
            this.player.x - monster.x,
            this.player.y - monster.y
          );
          if (dist <= radius + this.player.hitboxWidth * 0.5) {
            damagePlayer(
              this.player,
              Math.round(monster.damage * damageMultiplier),
              monster.x,
              monster.y,
              this.camera,
              this.combatFx,
              {
                onHitParticles: (x, y, color, count) =>
                  this.particles.spawnBurst(x, y, color, count),
                onPlayerHurt: (died) => {
                  this.sound.playHurt();
                  if (died) {
                    this.pendingGameOverTimer = 0.45;
                  }
                },
              }
            );
          }
        },
        onFireProjectile: (x, y, vx, vy, damage, color, radius = 5) => {
          this.combatFx.spawnProjectile(x, y, vx, vy, damage, color, radius);
        },
        onMonsterHeal: (monster, healAmount) => {
          this.combatFx.spawnText(
            monster.x,
            monster.y - monster.spriteSize - 6,
            `+${healAmount} HP`,
            '#6ef295'
          );
          this.particles.spawnBurst(monster.x, monster.y - 8, '#6ef295', 8);
          this.sound.playHeal();
        },
        onMonsterTeleport: (x, y, phase, color) => {
          this.particles.spawnBurst(x, y - 6, color, phase === 'out' ? 10 : 14);
          this.sound.playTeleport();
        },
        onMonsterSkill: (monster, skill) => {
          if (skill === 'rally') {
            this.particles.spawnBurst(monster.x, monster.y - 6, '#c985ff', 22);
            this.combatFx.spawnText(
              monster.x,
              monster.y - monster.spriteSize - 8,
              'HIỆU LỆNH MẮT BÃO',
              '#ffd859'
            );
            this.camera.shakeTrauma = Math.min(1, this.camera.shakeTrauma + 0.3);
          } else if (skill === 'shockwave') {
            const rankBoost = Math.max(0, monster.tierRank - 5);
            this.particles.spawnBurst(
              monster.x,
              monster.y,
              '#ff6e59',
              16 + rankBoost * 4
            );
            this.camera.shakeTrauma = Math.min(1, this.camera.shakeTrauma + 0.28);
          } else {
            this.particles.spawnBurst(monster.x, monster.y - 6, '#ffd470', 10);
          }
          this.sound.playSkill();
        },
        onMonsterRemoved: (monster) => {
          this.chunks.markMonsterDefeated(monster, !isEyeOfStormBossId(monster.id));
        },
      });
    } else {
      // Smooth local monster interpolation & KO fade between snapshots
      const monsterLerp = Math.min(1, dt * 16);
      for (let i = 0; i < this.chunks.monsters.length; i++) {
        const m = this.chunks.monsters[i];
        const target = this.monsterServerTargets.get(m.id);
        if (target) {
          m.x += (target.x - m.x) * monsterLerp;
          m.y += (target.y - m.y) * monsterLerp;
        }
        if (m.hitFlashTimer > 0) {
          m.hitFlashTimer = Math.max(0, m.hitFlashTimer - dt);
        }
        if (m.dead && m.koTimer > 0) {
          m.koTimer = Math.max(0, m.koTimer - dt);
        }
      }
    }

    const hpBeforeSkillUpdate = this.player.hp;
    this.skillRuntime.update(
      dt,
      this.player,
      this.chunks.monsters,
      this.chunks,
      this.combatFx,
      this.buildCombatCallbacks()
    );
    if (this.mpMode === 'multiplayer' && this.player.hp > hpBeforeSkillUpdate) {
      this.mpClient.send({
        type: 'player:heal',
        amount: Math.max(1, Math.round(this.player.hp - hpBeforeSkillUpdate)),
        shieldHp: Math.round(this.player.shieldHp),
      });
    }

    this.combatFx.update(dt, this.player, this.chunks, this.camera, {
      onHitParticles: (x, y, color, count) =>
        this.particles.spawnBurst(x, y, color, count),
      onPlayerHurt: (died) => {
        this.sound.playHurt();
        if (died) {
          this.pendingGameOverTimer = 0.45;
        }
      },
    });

    if (this.mpMode === 'multiplayer') {
      this.mpSyncAccumulator += dt;
      if (this.mpSyncAccumulator >= 0.055) {
        this.mpSyncAccumulator = 0;
        this.sendPlayerSyncNow();
      }
    }

    updateCameraFollow(this.camera, this.player, dt);
    this.particles.update(dt, this.camera, this.chunks.getWorldId());
    this.emitHudSnapshot(false);
  }

  private render(): void {
    const mouseAimWorld =
      this.gameState === 'playing' &&
      !this.collectionOpen &&
      !this.levelUpChoiceOpen
        ? this.getMouseWorldPosition()
        : null;

    this.renderer.render(
      this.mainCtx,
      this.cssWidth,
      this.cssHeight,
      this.chunks,
      this.camera,
      this.player,
      this.particles,
      this.combatFx,
      this.elapsedSec,
      this.skillRuntime,
      this.stormRevealed,
      this.mpMode === 'multiplayer' ? this.remotePlayers : [],
      this.mpMode === 'multiplayer' ? this.remoteSlashes : [],
      mouseAimWorld
    );

    if (this.minimapCtx && this.gameState !== 'title') {
      this.minimap.render(
        this.minimapCtx,
        this.chunks,
        this.player,
        this.camera,
        this.elapsedSec,
        this.mpMode === 'multiplayer' ? this.remotePlayers : []
      );
    }
  }

  private emitHudSnapshot(force: boolean): void {
    const worldId = this.chunks.getWorldId();
    const tileX = Math.floor(this.player.x / this.chunks.tileSize);
    const tileY = Math.floor(this.player.y / this.chunks.tileSize);
    const chunkX = Math.floor(tileX / this.chunks.chunkTiles);
    const chunkY = Math.floor(tileY / this.chunks.chunkTiles);
    const loadedChunks = this.chunks.getLoadedChunkCount();
    const biome = this.chunks.getBiomeAtTile(tileX, tileY);
    const seed = this.chunks.getSeed();
    const hp = Math.round(this.player.hp);
    const atk = getPlayerAttackDamage(this.player);
    const muted = this.sound.isMuted();
    const isMaxLevel = this.player.level >= LEVELING_CONFIG.maxLevel;
    const nextLevelPoints = isMaxLevel
      ? 0
      : getPointsForNextLevel(this.player.level);
    const defensePct = Math.round(this.player.defenseReduction * 100);

    const maxSkillSlots = getMaxSkillSlots(this.hasStormAuthority);
    const inCombat = this.isInCombat();
    const shieldHp = Math.round(this.player.shieldHp);
    const nearbyGate =
      this.gameState === 'playing'
        ? findNearestInteractableGate(
            worldId,
            this.player.x,
            this.player.y,
            seed,
            this.runGateSalt
          )
        : null;
    const cdKey = this.equippedSkills
      .map((id) =>
        id ? `${id}:${Math.ceil((this.skillCooldowns[id] ?? 0) * 10)}` : '-'
      )
      .join(',');
    const unlockKey = this.unlockedSkills.join(',');
    const levelKey = this.unlockedSkills
      .map((id) => `${id}:${getSkillLevel(this.skillLevels, id)}`)
      .join(',');

    const inEyeOfStorm =
      worldId !== 'quest' && isInsideEyeOfStormZone(tileX, tileY);
    const compass = getEyeOfStormCompassDirection(tileX, tileY);
    const overlord = inEyeOfStorm
      ? this.chunks.monsters.find((m) => !m.dead && m.species === 'storm_overlord')
      : undefined;
    const eyeOfStormBoss =
      inEyeOfStorm && overlord
        ? {
            name: MONSTER_SPECIES[overlord.species].name,
            title: 'Chúa Tể Các Boss Cấp Cao',
            hp: Math.max(0, Math.round(overlord.hp)),
            maxHp: overlord.maxHp,
            tierLabel: `${MONSTER_TIERS[overlord.tier].label} (${MONSTER_TIERS[overlord.tier].roman})`,
          }
        : null;
    const eyeBannerActive = inEyeOfStorm && this.eyeBannerTimer > 0;

    const questHud: QuestHudState | null =
      worldId === 'quest'
        ? this.mpMode === 'multiplayer'
          ? this.mpQuestState
          : (this.soloQuestSession?.toHudState(1) ?? null)
        : null;

    const myId = this.mpPlayerId;
    const teammatesInQuestCount =
      this.mpMode === 'multiplayer'
        ? this.mpRoomPlayers.filter(
            (p) => p.id !== myId && p.worldId === 'quest'
          ).length
        : 0;

    const mpPlayersKey = this.mpRoomPlayers
      .map((p) => `${p.id}:${p.worldId}:${p.hp}:${p.level}:${p.dead}`)
      .join(',');
    const mpAlliancesKey = this.mpAlliances.map((a) => a.join(':')).join(',');
    const mpKey = `${this.mpMode}|${this.mpStatus}|${this.mpError ?? ''}|${this.mpRoomCode ?? ''}|${this.mpPlayerId ?? ''}|${this.mpHostId ?? ''}|${this.mpPlayerName}|${mpPlayersKey}|${mpAlliancesKey}|${this.mpPendingRequests.length}|${this.mpNotices.map((n) => n.id).join(',')}`;
    const questKey = questHud
      ? `${questHud.questId}:${questHud.wave}:${questHud.kills}:${questHud.completed}:${questHud.coOpCount}`
      : '';

    const key = `${this.gameState}|${this.player.gender}|${worldId}|${biome}|${tileX}|${tileY}|${chunkX}|${chunkY}|${loadedChunks}|${hp}|${this.player.maxHp}|${this.player.level}|${this.player.levelPoints}|${this.player.powerPoints}|${this.player.kills}|${atk}|${this.levelUpBannerLevel ?? 0}|${this.levelUpBannerSkill ?? ''}|${muted}|${this.player.facing}|${this.player.isMoving}|${inCombat}|${shieldHp}|${this.stormRevealed}|${nearbyGate?.kind ?? ''}:${nearbyGate?.targetWorld ?? ''}|${this.gateTransitionLabel ?? ''}|${this.pendingSkillChoices}|${unlockKey}|${levelKey}|${cdKey}|${inEyeOfStorm}|${compass.distanceTiles}|${compass.arrow}|${eyeOfStormBoss?.hp ?? -1}|${eyeBannerActive}|${questKey}|${teammatesInQuestCount}|${mpKey}`;

    if (!force && key === this.lastSnapshotKey) return;
    this.lastSnapshotKey = key;

    const cooldownSnapshot: Record<string, number> = {};
    for (const [id, rem] of Object.entries(this.skillCooldowns)) {
      cooldownSnapshot[id] = Number(rem.toFixed(1));
    }

    const roomPlayersHud = this.mpRoomPlayers.map((p) => ({
      id: p.id,
      name: p.name,
      gender: p.gender,
      worldId: p.worldId,
      hp: p.hp,
      maxHp: p.maxHp,
      shieldHp: p.shieldHp,
      level: p.level,
      powerPoints: p.powerPoints,
      kills: p.kills,
      pvpKills: p.pvpKills,
      evolutionLabel: p.evolutionLabel,
      dead: p.dead,
      isAlly: myId ? arePlayersAllied(this.mpAlliances, myId, p.id) : false,
    }));

    this.listeners.onHudUpdate({
      gameState: this.gameState,
      gender: this.player.gender,
      worldId,
      worldLabel: WORLD_META[worldId].name,
      biomeLabel:
        worldId === 'quest'
          ? 'Thánh Địa'
          : inEyeOfStorm
          ? 'Mắt Bão'
          : BIOME_LABELS[biome],
      tileX,
      tileY,
      chunkX,
      chunkY,
      loadedChunks,
      seed,
      facing: this.player.facing,
      isMoving: this.player.isMoving,
      hp,
      maxHp: this.player.maxHp,
      level: this.player.level,
      levelPoints: this.player.levelPoints,
      nextLevelPoints: nextLevelPoints,
      isMaxLevel,
      powerPoints: this.player.powerPoints,
      attackDamage: atk,
      defensePct,
      evolutionStage: this.player.evolutionStage,
      evolutionLabel: this.player.evolutionLabel,
      levelUpBannerLevel: this.levelUpBannerLevel,
      levelUpBannerStage: this.levelUpBannerStage,
      levelUpBannerSkill: this.levelUpBannerSkill,
      kills: this.player.kills,
      muted,
      hasStormAuthority: this.hasStormAuthority,
      stormRevealed: this.stormRevealed,
      inCombat,
      maxSkillSlots,
      unlockedSkills: [...this.unlockedSkills],
      equippedSkills: [...this.equippedSkills],
      skillLevels: { ...this.skillLevels },
      pendingSkillChoices: this.pendingSkillChoices,
      skillCooldowns: cooldownSnapshot,
      shieldHp,
      nearbyGate: nearbyGate
        ? {
            kind: nearbyGate.kind,
            targetWorld: nearbyGate.targetWorld,
            label: nearbyGate.label,
            targetWorldName: nearbyGate.targetWorldName,
            accent: nearbyGate.accent,
          }
        : null,
      gateTransitionLabel: eyeBannerActive
        ? 'Mắt Bão (10k, 10k) · Thống Lĩnh Thức Tỉnh'
        : this.gateTransitionLabel,
      quest: questHud,
      teammatesInQuestCount,
      inEyeOfStorm,
      eyeOfStormDistanceTiles: compass.distanceTiles,
      eyeOfStormDirection: compass.arrow,
      eyeOfStormBoss,
      multiplayer: {
        mode: this.mpMode,
        status: this.mpStatus,
        error: this.mpError,
        roomCode: this.mpRoomCode,
        playerId: this.mpPlayerId,
        hostId: this.mpHostId,
        playerName: this.mpPlayerName,
        players: roomPlayersHud,
        alliances: this.mpAlliances.map((a) => [a[0], a[1]]),
        pendingRequests: this.mpPendingRequests.map((r) => ({ ...r })),
        notices: this.mpNotices.map((n) => ({
          id: n.id,
          text: n.text,
          kind: n.kind,
        })),
      },
    });
  }
}
