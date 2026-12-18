import { hasCollisionAt } from '../collision.ts';
import { TILE_SIZE } from '../constants.ts';
import { MONSTER_SPECIES, MONSTER_TIER_ORDER, MONSTER_TIERS } from '../monsters/catalog.ts';
import { createMonsterInstance } from '../monsters/spawner.ts';
import type {
  MonsterEntity,
  MonsterSpeciesId,
  MonsterTierId,
  QuestHudState,
  WorldQueryProvider,
} from '../types.ts';

interface QuestWaveSpec {
  count: number;
  hasChampion: boolean;
}

interface QuestTrialSpec {
  id: string;
  title: string;
  objective: string;
  waves: readonly QuestWaveSpec[];
  rewardMultiplier: number;
}

export const QUEST_TRIALS: readonly QuestTrialSpec[] = [
  {
    id: 'trial_sanctuary',
    title: 'Thanh Tẩy Thánh Địa',
    objective: 'Tiêu diệt làn sóng quái thú xâm nhập Thánh Địa',
    waves: [
      { count: 4, hasChampion: false },
      { count: 4, hasChampion: true },
    ],
    rewardMultiplier: 2.8,
  },
  {
    id: 'trial_four_seasons',
    title: 'Hợp Lực Tứ Mùa',
    objective: 'Đánh bại liên quân quái vật 4 mùa cùng đồng đội',
    waves: [
      { count: 4, hasChampion: false },
      { count: 5, hasChampion: false },
      { count: 3, hasChampion: true },
    ],
    rewardMultiplier: 3.4,
  },
  {
    id: 'trial_calamity',
    title: 'Hộ Vệ Thánh Tháp',
    objective: 'Ngăn chặn thủ lĩnh tinh anh tiến vào Thánh Địa',
    waves: [
      { count: 5, hasChampion: false },
      { count: 4, hasChampion: true },
    ],
    rewardMultiplier: 3.8,
  },
];

const QUEST_SPECIES_POOL: readonly MonsterSpeciesId[] = [
  'blossom_slime',
  'petal_wisp',
  'moss_boar',
  'sand_crab',
  'sun_beetle',
  'oasis_golem',
  'acorn_imp',
  'spore_shroom',
  'bark_treant',
  'frost_wolf',
  'ice_wisp',
  'yeti_brute',
];

function getBaseTierRankForLevel(avgLevel: number): number {
  if (avgLevel <= 3) return 1;
  if (avgLevel <= 7) return 2;
  if (avgLevel <= 13) return 3;
  if (avgLevel <= 20) return 4;
  if (avgLevel <= 28) return 5;
  if (avgLevel <= 36) return 6;
  if (avgLevel <= 43) return 7;
  return 8;
}

function tierIdFromRank(rank: number): MonsterTierId {
  const idx = Math.max(0, Math.min(MONSTER_TIER_ORDER.length - 1, rank - 1));
  return MONSTER_TIER_ORDER[idx];
}

function computeQuestReward(
  trial: QuestTrialSpec,
  avgLevel: number,
  coOpCount: number
): number {
  const baseRank = getBaseTierRankForLevel(avgLevel);
  const tier = MONSTER_TIERS[tierIdFromRank(Math.min(9, baseRank + 1))];
  const coOpBonus = 1 + Math.max(0, coOpCount - 1) * 0.25;
  return Math.max(120, Math.round(tier.powerReward * trial.rewardMultiplier * coOpBonus));
}

function findQuestSpawnPosition(
  index: number,
  total: number,
  cycle: number,
  wave: number,
  species: MonsterSpeciesId,
  chunks: WorldQueryProvider
): { x: number; y: number } {
  const hitboxSize = MONSTER_SPECIES[species].hitboxSize;
  const baseAngle = ((index / Math.max(1, total)) * Math.PI * 2) + cycle * 0.65 + wave * 0.45;
  const radii = [7.5, 10.5, 13.0, 5.5];

  for (let rIdx = 0; rIdx < radii.length; rIdx++) {
    const r = radii[rIdx] * TILE_SIZE;
    for (let offset = 0; offset < 6; offset++) {
      const ang = baseAngle + offset * 0.32;
      const x = Math.cos(ang) * r;
      const y = Math.sin(ang) * r;
      // Avoid overlapping return gate at tile (0, -7)
      if (Math.hypot(x - 0.5 * TILE_SIZE, y - -6.5 * TILE_SIZE) < 84) {
        continue;
      }
      const box = {
        x: x - hitboxSize * 0.5,
        y: y - hitboxSize * 0.5,
        width: hitboxSize,
        height: hitboxSize,
      };
      if (!hasCollisionAt(box, chunks)) {
        return { x, y };
      }
    }
  }

  return { x: 0.5 * TILE_SIZE, y: 7.5 * TILE_SIZE };
}

export class QuestSession {
  cycle = 0;
  trial: QuestTrialSpec = QUEST_TRIALS[0];
  wave = 1;
  kills = 0;
  targetKills = 0;
  rewardPowerPoints = 0;
  completed = false;
  nextQuestTimer = 0;
  activeMonsterIds = new Set<string>();
  private spawnCounter = 0;

  startQuest(
    cycle: number,
    avgLevel: number,
    chunks: WorldQueryProvider,
    coOpCount: number
  ): MonsterEntity[] {
    this.cycle = cycle;
    this.trial = QUEST_TRIALS[cycle % QUEST_TRIALS.length];
    this.wave = 1;
    this.kills = 0;
    this.targetKills = this.trial.waves.reduce(
      (sum, w) => sum + w.count + (w.hasChampion ? 1 : 0),
      0
    );
    this.rewardPowerPoints = computeQuestReward(this.trial, avgLevel, coOpCount);
    this.completed = false;
    this.nextQuestTimer = 0;
    this.activeMonsterIds.clear();

    return this.spawnWaveMonsters(avgLevel, chunks);
  }

  private spawnWaveMonsters(
    avgLevel: number,
    chunks: WorldQueryProvider
  ): MonsterEntity[] {
    const waveSpec = this.trial.waves[this.wave - 1];
    if (!waveSpec) return [];

    const spawned: MonsterEntity[] = [];
    const baseRank = getBaseTierRankForLevel(avgLevel);
    const normalRank = Math.max(1, Math.min(8, baseRank + (this.wave >= 2 ? 1 : 0)));
    const totalEntities = waveSpec.count + (waveSpec.hasChampion ? 1 : 0);

    for (let i = 0; i < waveSpec.count; i++) {
      const speciesIdx = (this.cycle * 5 + this.wave * 3 + i) % QUEST_SPECIES_POOL.length;
      const species = QUEST_SPECIES_POOL[speciesIdx];
      const tier = tierIdFromRank(normalRank);
      const pos = findQuestSpawnPosition(
        i,
        totalEntities,
        this.cycle,
        this.wave,
        species,
        chunks
      );
      this.spawnCounter += 1;
      const id = `quest_${this.cycle}_${this.wave}_${this.spawnCounter}`;
      const m = createMonsterInstance(id, species, tier, 'quest', pos.x, pos.y);
      m.leashRange = 22 * TILE_SIZE;
      m.detectRange = Math.max(m.detectRange, 12 * TILE_SIZE);
      this.activeMonsterIds.add(id);
      spawned.push(m);
    }

    if (waveSpec.hasChampion) {
      const champSpeciesIdx =
        (this.cycle * 7 + this.wave * 5 + 2) % QUEST_SPECIES_POOL.length;
      const champSpecies = QUEST_SPECIES_POOL[champSpeciesIdx];
      const champRank = Math.max(2, Math.min(9, baseRank + 1 + (this.wave >= 3 ? 1 : 0)));
      const champTier = tierIdFromRank(champRank);
      const pos = findQuestSpawnPosition(
        waveSpec.count,
        totalEntities,
        this.cycle,
        this.wave,
        champSpecies,
        chunks
      );
      this.spawnCounter += 1;
      const id = `quest_champ_${this.cycle}_${this.wave}_${this.spawnCounter}`;
      const boss = createMonsterInstance(
        id,
        champSpecies,
        champTier,
        'quest',
        pos.x,
        pos.y
      );
      boss.leashRange = 22 * TILE_SIZE;
      boss.detectRange = Math.max(boss.detectRange, 14 * TILE_SIZE);
      this.activeMonsterIds.add(id);
      spawned.push(boss);
    }

    return spawned;
  }

  onMonsterKilled(
    monsterId: string,
    avgLevel: number,
    chunks: WorldQueryProvider
  ): {
    waveAdvanced: boolean;
    questCompleted: boolean;
    rewardPowerPoints: number;
    questTitle: string;
    newMonsters: MonsterEntity[];
  } {
    if (!this.activeMonsterIds.has(monsterId)) {
      return {
        waveAdvanced: false,
        questCompleted: false,
        rewardPowerPoints: 0,
        questTitle: this.trial.title,
        newMonsters: [],
      };
    }

    this.activeMonsterIds.delete(monsterId);
    this.kills = Math.min(this.targetKills, this.kills + 1);

    if (this.activeMonsterIds.size > 0) {
      return {
        waveAdvanced: false,
        questCompleted: false,
        rewardPowerPoints: 0,
        questTitle: this.trial.title,
        newMonsters: [],
      };
    }

    if (this.wave < this.trial.waves.length) {
      this.wave += 1;
      const newMonsters = this.spawnWaveMonsters(avgLevel, chunks);
      return {
        waveAdvanced: true,
        questCompleted: false,
        rewardPowerPoints: 0,
        questTitle: this.trial.title,
        newMonsters,
      };
    }

    this.completed = true;
    this.nextQuestTimer = 4.5;
    return {
      waveAdvanced: false,
      questCompleted: true,
      rewardPowerPoints: this.rewardPowerPoints,
      questTitle: this.trial.title,
      newMonsters: [],
    };
  }

  tick(
    dt: number,
    avgLevel: number,
    chunks: WorldQueryProvider,
    coOpCount: number
  ): MonsterEntity[] | null {
    if (!this.completed) return null;
    this.nextQuestTimer = Math.max(0, this.nextQuestTimer - dt);
    if (this.nextQuestTimer <= 0) {
      return this.startQuest(this.cycle + 1, avgLevel, chunks, coOpCount);
    }
    return null;
  }

  toHudState(coOpCount: number): QuestHudState {
    return {
      questId: this.trial.id,
      title: this.trial.title,
      objective: this.trial.objective,
      wave: this.wave,
      maxWaves: this.trial.waves.length,
      kills: this.kills,
      targetKills: this.targetKills,
      rewardPowerPoints: this.rewardPowerPoints,
      completed: this.completed,
      coOpCount,
    };
  }
}
