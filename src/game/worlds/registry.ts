import type { SeasonWorldId } from '../types.ts';
import { autumnWorld } from './autumnWorld.ts';
import { springWorld } from './springWorld.ts';
import { summerWorld } from './summerWorld.ts';
import type { SeasonalWorldGenerator } from './types.ts';
import { winterWorld } from './winterWorld.ts';

export const WORLD_GENERATORS: Record<SeasonWorldId, SeasonalWorldGenerator> = {
  spring: springWorld,
  summer: summerWorld,
  autumn: autumnWorld,
  winter: winterWorld,
};

export function getWorldGenerator(id: SeasonWorldId): SeasonalWorldGenerator {
  return WORLD_GENERATORS[id];
}
