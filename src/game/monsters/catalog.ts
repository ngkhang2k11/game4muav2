import type {
  MonsterSpeciesId,
  MonsterSpeciesSpec,
  MonsterTierId,
  MonsterTierSpec,
  SeasonWorldId,
} from '../types.ts';

export const MONSTER_TIER_ORDER: readonly MonsterTierId[] = [
  'low',
  'low_mid',
  'mid',
  'mid_high',
  'high',
  'very_high',
  'extreme',
  'mythic',
  'calamity',
];

export function isEliteMonsterTier(tierId: MonsterTierId): boolean {
  return MONSTER_TIERS[tierId].rank >= 5;
}

/**
 * 10-tier exponential monster progression (Lv1-Lv9 natural wild spawns, Lv10 Storm Overlord).
 * Huge power gaps separate every tier; Ranks V+ gain massive HP, poise, and elite combat abilities.
 */
export const MONSTER_TIERS: Record<MonsterTierId, MonsterTierSpec> = {
  low: {
    id: 'low',
    rank: 1,
    roman: 'I',
    label: 'Thấp',
    color: '#9fd977',
    maxHp: 70,
    damage: 10,
    speed: 60,
    detectRange: 140,
    powerReward: 14,
    scaleMultiplier: 0.96,
    knockbackResist: 0,
    cooldownScale: 1.02,
  },
  low_mid: {
    id: 'low_mid',
    rank: 2,
    roman: 'II',
    label: 'Trung bình thấp',
    color: '#6ec4db',
    maxHp: 350,
    damage: 28,
    speed: 74,
    detectRange: 174,
    powerReward: 65,
    scaleMultiplier: 1.04,
    knockbackResist: 0.25,
    cooldownScale: 0.92,
  },
  mid: {
    id: 'mid',
    rank: 3,
    roman: 'III',
    label: 'Trung bình',
    color: '#f2d252',
    maxHp: 1800,
    damage: 76,
    speed: 90,
    detectRange: 212,
    powerReward: 320,
    scaleMultiplier: 1.14,
    knockbackResist: 0.48,
    cooldownScale: 0.82,
  },
  mid_high: {
    id: 'mid_high',
    rank: 4,
    roman: 'IV',
    label: 'Trung bình cao',
    color: '#f2983d',
    maxHp: 9600,
    damage: 210,
    speed: 108,
    detectRange: 254,
    powerReward: 1650,
    scaleMultiplier: 1.24,
    knockbackResist: 0.68,
    cooldownScale: 0.74,
  },
  high: {
    id: 'high',
    rank: 5,
    roman: 'V',
    label: 'Cao',
    color: '#e65545',
    maxHp: 55000,
    damage: 580,
    speed: 126,
    detectRange: 300,
    powerReward: 9000,
    scaleMultiplier: 1.36,
    knockbackResist: 0.84,
    cooldownScale: 0.66,
  },
  very_high: {
    id: 'very_high',
    rank: 6,
    roman: 'VI',
    label: 'Rất cao',
    color: '#d957b8',
    maxHp: 340000,
    damage: 1620,
    speed: 144,
    detectRange: 348,
    powerReward: 52000,
    scaleMultiplier: 1.48,
    knockbackResist: 0.92,
    cooldownScale: 0.58,
  },
  extreme: {
    id: 'extreme',
    rank: 7,
    roman: 'VII',
    label: 'Cực cao',
    color: '#ff426e',
    maxHp: 2200000,
    damage: 4500,
    speed: 162,
    detectRange: 400,
    powerReward: 320000,
    scaleMultiplier: 1.6,
    knockbackResist: 0.96,
    cooldownScale: 0.52,
  },
  mythic: {
    id: 'mythic',
    rank: 8,
    roman: 'VIII',
    label: 'Thần Thoại',
    color: '#ff7a42',
    maxHp: 15000000,
    damage: 11500,
    speed: 178,
    detectRange: 445,
    powerReward: 2000000,
    scaleMultiplier: 1.72,
    knockbackResist: 0.98,
    cooldownScale: 0.48,
  },
  calamity: {
    id: 'calamity',
    rank: 9,
    roman: 'IX',
    label: 'Thảm Họa',
    color: '#ff2b4f',
    maxHp: 110000000,
    damage: 29000,
    speed: 192,
    detectRange: 490,
    powerReward: 13500000,
    scaleMultiplier: 1.84,
    knockbackResist: 0.99,
    cooldownScale: 0.44,
  },
  overlord: {
    id: 'overlord',
    rank: 10,
    roman: 'X',
    label: 'Thống Lĩnh',
    color: '#c985ff',
    maxHp: 550000000,
    damage: 74000,
    speed: 204,
    detectRange: 530,
    powerReward: 80000000,
    scaleMultiplier: 2.02,
    knockbackResist: 0.995,
    cooldownScale: 0.4,
  },
};

export const MONSTER_SPECIES: Record<MonsterSpeciesId, MonsterSpeciesSpec> = {
  // Spring Ecosystem
  blossom_slime: {
    id: 'blossom_slime',
    name: 'Nhớt Hoa Đào',
    worldId: 'spring',
    behavior: 'stalker',
    attackRange: 28,
    windupDuration: 0.34,
    attackCooldown: 1.15,
    preferredMinRange: 18,
    spriteSize: 28,
    hitboxSize: 16,
  },
  petal_wisp: {
    id: 'petal_wisp',
    name: 'Linh Hoa Xuân',
    worldId: 'spring',
    behavior: 'skirmisher',
    attackRange: 150,
    windupDuration: 0.42,
    attackCooldown: 1.75,
    preferredMinRange: 88,
    spriteSize: 28,
    hitboxSize: 14,
    projectileColor: '#ff94c8',
  },
  moss_boar: {
    id: 'moss_boar',
    name: 'Lợn Rừng Rêu',
    worldId: 'spring',
    behavior: 'charger',
    attackRange: 115,
    windupDuration: 0.48,
    attackCooldown: 2.1,
    preferredMinRange: 36,
    spriteSize: 32,
    hitboxSize: 18,
  },

  // Summer Ecosystem
  sand_crab: {
    id: 'sand_crab',
    name: 'Cua Cát Nắng',
    worldId: 'summer',
    behavior: 'stalker',
    attackRange: 28,
    windupDuration: 0.32,
    attackCooldown: 1.1,
    preferredMinRange: 18,
    spriteSize: 28,
    hitboxSize: 16,
  },
  sun_beetle: {
    id: 'sun_beetle',
    name: 'Bọ Hùng Mặt Trời',
    worldId: 'summer',
    behavior: 'charger',
    attackRange: 120,
    windupDuration: 0.46,
    attackCooldown: 1.95,
    preferredMinRange: 36,
    spriteSize: 30,
    hitboxSize: 18,
  },
  oasis_golem: {
    id: 'oasis_golem',
    name: 'Hộ Vệ Đá Nắng',
    worldId: 'summer',
    behavior: 'guardian',
    attackRange: 38,
    windupDuration: 0.54,
    attackCooldown: 1.65,
    preferredMinRange: 22,
    spriteSize: 36,
    hitboxSize: 20,
  },

  // Autumn Ecosystem
  acorn_imp: {
    id: 'acorn_imp',
    name: 'Tiểu Yêu Hạt Dẻ',
    worldId: 'autumn',
    behavior: 'stalker',
    attackRange: 28,
    windupDuration: 0.32,
    attackCooldown: 1.05,
    preferredMinRange: 18,
    spriteSize: 28,
    hitboxSize: 16,
  },
  spore_shroom: {
    id: 'spore_shroom',
    name: 'Nấm Bào Tử Đỏ',
    worldId: 'autumn',
    behavior: 'skirmisher',
    attackRange: 145,
    windupDuration: 0.44,
    attackCooldown: 1.8,
    preferredMinRange: 84,
    spriteSize: 28,
    hitboxSize: 16,
    projectileColor: '#f5a142',
  },
  bark_treant: {
    id: 'bark_treant',
    name: 'Mộc Tinh Phong Đỏ',
    worldId: 'autumn',
    behavior: 'guardian',
    attackRange: 38,
    windupDuration: 0.55,
    attackCooldown: 1.7,
    preferredMinRange: 22,
    spriteSize: 36,
    hitboxSize: 20,
  },

  // Winter Ecosystem
  frost_wolf: {
    id: 'frost_wolf',
    name: 'Sói Băng Giá',
    worldId: 'winter',
    behavior: 'charger',
    attackRange: 125,
    windupDuration: 0.44,
    attackCooldown: 1.85,
    preferredMinRange: 38,
    spriteSize: 32,
    hitboxSize: 18,
  },
  ice_wisp: {
    id: 'ice_wisp',
    name: 'Hồn Tuyết Kết Tinh',
    worldId: 'winter',
    behavior: 'skirmisher',
    attackRange: 155,
    windupDuration: 0.42,
    attackCooldown: 1.75,
    preferredMinRange: 92,
    spriteSize: 28,
    hitboxSize: 14,
    projectileColor: '#8ae2ff',
  },
  yeti_brute: {
    id: 'yeti_brute',
    name: 'Khổng Lồ Tuyết',
    worldId: 'winter',
    behavior: 'guardian',
    attackRange: 40,
    windupDuration: 0.56,
    attackCooldown: 1.75,
    preferredMinRange: 24,
    spriteSize: 38,
    hitboxSize: 22,
  },

  // Eye of the Storm Supreme Overlord
  storm_overlord: {
    id: 'storm_overlord',
    name: 'Thống Lĩnh Mắt Bão',
    worldId: 'winter',
    behavior: 'guardian',
    attackRange: 64,
    windupDuration: 0.44,
    attackCooldown: 1.35,
    preferredMinRange: 28,
    spriteSize: 40,
    hitboxSize: 26,
    projectileColor: '#c985ff',
  },
};

export const WORLD_SPECIES_POOL: Record<SeasonWorldId, readonly MonsterSpeciesId[]> = {
  spring: ['blossom_slime', 'petal_wisp', 'moss_boar'],
  summer: ['sand_crab', 'sun_beetle', 'oasis_golem'],
  autumn: ['acorn_imp', 'spore_shroom', 'bark_treant'],
  winter: ['frost_wolf', 'ice_wisp', 'yeti_brute'],
};

/**
 * Computes effective monster stats combining 7-tier power progression with subtle species specialization.
 */
export function computeMonsterStats(
  tierId: MonsterTierId,
  speciesId: MonsterSpeciesId
) {
  const tier = MONSTER_TIERS[tierId];
  const species = MONSTER_SPECIES[speciesId];

  const hpMult =
    species.behavior === 'guardian'
      ? 1.28
      : species.behavior === 'skirmisher'
      ? 0.82
      : 1.0;
  const speedMult =
    species.behavior === 'charger'
      ? 1.12
      : species.behavior === 'guardian'
      ? 0.84
      : 1.0;

  return {
    tierRank: tier.rank,
    maxHp: Math.round(tier.maxHp * hpMult),
    damage: tier.damage,
    speed: Math.round(tier.speed * speedMult),
    detectRange: tier.detectRange,
    powerReward: tier.powerReward,
    spriteSize: Math.round(species.spriteSize * tier.scaleMultiplier),
    knockbackResist: tier.knockbackResist,
  };
}
