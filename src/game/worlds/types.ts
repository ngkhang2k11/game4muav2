import type { BiomeKind, PropEntity, TileType, Vector2, WorldId } from '../types.ts';

export interface TileSample {
  tile: TileType;
  biome: BiomeKind;
}

export interface WorldGenerator {
  readonly id: WorldId;
  sampleTile(wx: number, wy: number, seed: number): TileSample;
  generateChunkProps(
    cx: number,
    cy: number,
    seed: number,
    sampleFn: (wx: number, wy: number) => TileSample
  ): PropEntity[];
  getSpawnPoint(seed: number): Vector2;
}

export type SeasonalWorldGenerator = WorldGenerator;
