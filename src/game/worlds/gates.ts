import { makeCenterHitbox } from '../collision.ts';
import {
  DEFAULT_WORLD_SEED,
  SOLID_TILES,
  TILE_SIZE,
  WORLD_META,
  WORLD_ORDER,
} from '../constants.ts';
import { rectsOverlap } from '../math.ts';
import { hash2D } from '../noise.ts';
import type { SeasonWorldId, WorldId } from '../types.ts';
import { isInsideEyeOfStormZone } from './eyeOfStorm.ts';
import {
  QUEST_RETURN_GATE_TILE_X,
  QUEST_RETURN_GATE_TILE_Y,
} from './questWorld.ts';
import { getWorldGenerator } from './registry.ts';

export type PortalGateKind = 'seasonal' | 'quest' | 'return';

export interface PortalGate {
  id: string;
  kind: PortalGateKind;
  fromWorld: WorldId;
  targetWorld: WorldId;
  tileX: number;
  tileY: number;
  x: number;
  y: number;
  triggerRadius: number;
  interactRadius: number;
  label: string;
  targetWorldName: string;
  accent: string;
}

export type SeasonalGate = PortalGate;

export const GATE_REGION_TILES = 16;
export const SEASONAL_GATE_SPAWN_CHANCE = 0.025; // Ultra-rare ~2.5% per region
export const QUEST_GATE_SPAWN_CHANCE = 0.34;

const REGION_GATE_CACHE = new Map<string, PortalGate[]>();

const STARTER_QUEST_GATE_REGIONS: readonly { rx: number; ry: number }[] = [
  { rx: -1, ry: 0 },
  { rx: 1, ry: 0 },
];

export function createRandomGateSalt(): number {
  return Math.floor(Math.random() * 900_000) + 100_000;
}

function getQuestReturnGate(): PortalGate {
  return {
    id: 'gate_quest_return',
    kind: 'return',
    fromWorld: 'quest',
    targetWorld: 'spring',
    tileX: QUEST_RETURN_GATE_TILE_X,
    tileY: QUEST_RETURN_GATE_TILE_Y,
    x: (QUEST_RETURN_GATE_TILE_X + 0.5) * TILE_SIZE,
    y: (QUEST_RETURN_GATE_TILE_Y + 0.5) * TILE_SIZE,
    triggerRadius: 18,
    interactRadius: 52,
    label: 'Cửa Trở Về',
    targetWorldName: 'Thế Giới Cũ',
    accent: '#7ce8ff',
  };
}

function tryPlaceGateInRegion(params: {
  worldId: SeasonWorldId;
  seed: number;
  gateSeed: number;
  rx: number;
  ry: number;
  kind: 'seasonal' | 'quest';
  targetWorld: WorldId;
  saltOffset: number;
  avoid?: PortalGate | null;
}): PortalGate | null {
  const {
    worldId,
    seed,
    gateSeed,
    rx,
    ry,
    kind,
    targetWorld,
    saltOffset,
    avoid,
  } = params;

  const gen = getWorldGenerator(worldId);
  const baseTX = rx * GATE_REGION_TILES;
  const baseTY = ry * GATE_REGION_TILES;

  for (let attempt = 0; attempt < 28; attempt++) {
    const ox = Math.floor(
      hash2D(rx * 31 + attempt, ry * 11, gateSeed + saltOffset + 607) *
        (GATE_REGION_TILES - 4)
    );
    const oy = Math.floor(
      hash2D(rx * 13, ry * 29 + attempt, gateSeed + saltOffset + 719) *
        (GATE_REGION_TILES - 4)
    );
    const tx = baseTX + 2 + ox;
    const ty = baseTY + 2 + oy;

    // Never spawn inside the immediate starter plaza or the Eye of the Storm zone
    if (Math.hypot(tx, ty) < 6.0 || isInsideEyeOfStormZone(tx, ty)) continue;

    if (avoid && Math.hypot(tx - avoid.tileX, ty - avoid.tileY) < 4.5) {
      continue;
    }

    const centerSample = gen.sampleTile(tx, ty, seed);
    if (
      SOLID_TILES.has(centerSample.tile) ||
      centerSample.biome === 'special'
    ) {
      continue;
    }

    if (
      SOLID_TILES.has(gen.sampleTile(tx + 1, ty, seed).tile) ||
      SOLID_TILES.has(gen.sampleTile(tx - 1, ty, seed).tile) ||
      SOLID_TILES.has(gen.sampleTile(tx, ty + 1, seed).tile) ||
      SOLID_TILES.has(gen.sampleTile(tx, ty - 1, seed).tile)
    ) {
      continue;
    }

    const cx = Math.floor(tx / GATE_REGION_TILES);
    const cy = Math.floor(ty / GATE_REGION_TILES);
    const props = gen.generateChunkProps(cx, cy, seed, (px, py) =>
      gen.sampleTile(px, py, seed)
    );

    const x = (tx + 0.5) * TILE_SIZE;
    const y = (ty + 0.5) * TILE_SIZE;
    const gateBox = makeCenterHitbox(x, y, 28, 22);
    if (
      props.some((prop) => prop.collider && rectsOverlap(gateBox, prop.collider))
    ) {
      continue;
    }

    if (kind === 'quest') {
      const questMeta = WORLD_META.quest;
      return {
        id: `quest_gate_${worldId}_${rx}_${ry}`,
        kind: 'quest',
        fromWorld: worldId,
        targetWorld: 'quest',
        tileX: tx,
        tileY: ty,
        x,
        y,
        triggerRadius: 17,
        interactRadius: 48,
        label: 'Cửa Nhiệm Vụ',
        targetWorldName: questMeta.name,
        accent: questMeta.accent,
      };
    }

    const meta = WORLD_META[targetWorld];
    return {
      id: `gate_${worldId}_to_${targetWorld}_${rx}_${ry}`,
      kind: 'seasonal',
      fromWorld: worldId,
      targetWorld,
      tileX: tx,
      tileY: ty,
      x,
      y,
      triggerRadius: 17,
      interactRadius: 48,
      label: `Cửa ${meta.shortName}`,
      targetWorldName: meta.name,
      accent: meta.accent,
    };
  }

  return null;
}

function resolveRegionGates(
  worldId: WorldId,
  seed: number,
  runGateSalt: number,
  rx: number,
  ry: number
): PortalGate[] {
  if (worldId === 'quest') {
    return rx === 0 && ry === -1 ? [getQuestReturnGate()] : [];
  }

  const cacheKey = `${worldId}|${seed}|${runGateSalt}|${rx}|${ry}`;
  const cached = REGION_GATE_CACHE.get(cacheKey);
  if (cached) {
    return cached;
  }

  if (REGION_GATE_CACHE.size > 600) {
    REGION_GATE_CACHE.clear();
  }

  const gates: PortalGate[] = [];
  if (rx === 0 && ry === 0) {
    REGION_GATE_CACHE.set(cacheKey, gates);
    return gates;
  }

  const worldOffset = WORLD_META[worldId].seedOffset;
  const gateSeed = seed + runGateSalt * 13 + worldOffset;

  // 1. Seasonal Transition Gate: NO guaranteed inner spawns, ultra-rare (~2.5%) everywhere else
  const seasonalChance = hash2D(rx, ry, gateSeed + 409);
  let seasonalGate: PortalGate | null = null;
  if (seasonalChance <= SEASONAL_GATE_SPAWN_CHANCE) {
    const others = WORLD_ORDER.filter((w) => w !== worldId);
    const idx =
      Math.floor(hash2D(rx * 17, ry * 23, gateSeed + 919) * others.length) %
      others.length;
    const targetWorld = others[idx];
    seasonalGate = tryPlaceGateInRegion({
      worldId,
      seed,
      gateSeed,
      rx,
      ry,
      kind: 'seasonal',
      targetWorld,
      saltOffset: 0,
    });
    if (seasonalGate) {
      gates.push(seasonalGate);
    }
  }

  // 2. Quest Gate: guaranteed near starter regions (-1,0) & (1,0), plus ~34% across outer regions
  const isStarterQuestRegion = STARTER_QUEST_GATE_REGIONS.some(
    (r) => r.rx === rx && r.ry === ry
  );
  const questChance = hash2D(rx * 7 + 5, ry * 13 - 3, gateSeed + 1307);
  if (isStarterQuestRegion || questChance <= QUEST_GATE_SPAWN_CHANCE) {
    const questGate = tryPlaceGateInRegion({
      worldId,
      seed,
      gateSeed,
      rx,
      ry,
      kind: 'quest',
      targetWorld: 'quest',
      saltOffset: 2411,
      avoid: seasonalGate,
    });
    if (questGate) {
      gates.push(questGate);
    }
  }

  REGION_GATE_CACHE.set(cacheKey, gates);
  return gates;
}

/**
 * Returns procedural Seasonal Transition Gates, Quest Gates, and Quest Return Gates
 * around `(centerX, centerY)`.
 */
export function getGatesForWorld(
  worldId: WorldId,
  seed = DEFAULT_WORLD_SEED,
  runGateSalt = 0,
  centerX = 0,
  centerY = 0,
  radiusPx = TILE_SIZE * 28
): PortalGate[] {
  if (worldId === 'quest') {
    const returnGate = getQuestReturnGate();
    if (Math.hypot(returnGate.x - centerX, returnGate.y - centerY) <= radiusPx + 64) {
      return [returnGate];
    }
    return [];
  }

  const minRX = Math.floor((centerX - radiusPx) / (GATE_REGION_TILES * TILE_SIZE));
  const maxRX = Math.floor((centerX + radiusPx) / (GATE_REGION_TILES * TILE_SIZE));
  const minRY = Math.floor((centerY - radiusPx) / (GATE_REGION_TILES * TILE_SIZE));
  const maxRY = Math.floor((centerY + radiusPx) / (GATE_REGION_TILES * TILE_SIZE));

  const gates: PortalGate[] = [];
  for (let ry = minRY; ry <= maxRY; ry++) {
    for (let rx = minRX; rx <= maxRX; rx++) {
      const list = resolveRegionGates(worldId, seed, runGateSalt, rx, ry);
      for (let i = 0; i < list.length; i++) {
        gates.push(list[i]);
      }
    }
  }
  return gates;
}

export const getSeasonalGatesForWorld = getGatesForWorld;

export function findTriggeredGate(
  worldId: WorldId,
  x: number,
  y: number,
  seed = DEFAULT_WORLD_SEED,
  runGateSalt = 0
): PortalGate | null {
  const gates = getGatesForWorld(
    worldId,
    seed,
    runGateSalt,
    x,
    y,
    TILE_SIZE * 4
  );
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i];
    if (Math.hypot(x - g.x, y - g.y) <= g.triggerRadius) {
      return g;
    }
  }
  return null;
}

export function findNearestInteractableGate(
  worldId: WorldId,
  x: number,
  y: number,
  seed = DEFAULT_WORLD_SEED,
  runGateSalt = 0
): PortalGate | null {
  const gates = getGatesForWorld(
    worldId,
    seed,
    runGateSalt,
    x,
    y,
    TILE_SIZE * 4
  );
  let best: PortalGate | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i];
    const d = Math.hypot(x - g.x, y - g.y);
    if (d <= g.interactRadius && d < bestDist) {
      bestDist = d;
      best = g;
    }
  }
  return best;
}
