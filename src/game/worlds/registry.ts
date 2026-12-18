import type { WorldId } from '../types.ts';
import { autumnWorld } from './autumnWorld.ts';
import { questWorld } from './questWorld.ts';
import { springWorld } from './springWorld.ts';
import { summerWorld } from './summerWorld.ts';
import type { WorldGenerator } from './types.ts';
import { winterWorld } from './winterWorld.ts';

export const WORLD_GENERATORS: Record<WorldId, WorldGenerator> = {
  spring: springWorld,
  summer: summerWorld,
  autumn: autumnWorld,
  winter: winterWorld,
  quest: questWorld,
};

export function getWorldGenerator(id: WorldId): WorldGenerator {
  return WORLD_GENERATORS[id];
}
