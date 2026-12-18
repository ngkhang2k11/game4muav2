import { CHUNK_TILES, TILE_SIZE } from '../constants.ts';
import type { PropEntity, Vector2 } from '../types.ts';
import { createPropAtTile } from './shared.ts';
import type { TileSample, WorldGenerator } from './types.ts';

export const QUEST_WORLD_ARENA_RADIUS_TILES = 20;
export const QUEST_RETURN_GATE_TILE_X = 0;
export const QUEST_RETURN_GATE_TILE_Y = -7;

const QUEST_LANDMARK_PROPS: readonly {
  tx: number;
  ty: number;
  kind: 'sakura_shrine' | 'sun_totem' | 'ice_crystal' | 'ruin_pillar' | 'lantern';
}[] = [
  { tx: -10, ty: -10, kind: 'sakura_shrine' },
  { tx: 10, ty: -10, kind: 'sun_totem' },
  { tx: -10, ty: 10, kind: 'ice_crystal' },
  { tx: 10, ty: 10, kind: 'ruin_pillar' },
  { tx: -4, ty: -4, kind: 'lantern' },
  { tx: 4, ty: -4, kind: 'lantern' },
  { tx: -4, ty: 4, kind: 'lantern' },
  { tx: 4, ty: 4, kind: 'lantern' },
  { tx: -2, ty: -7, kind: 'lantern' },
  { tx: 2, ty: -7, kind: 'lantern' },
];

export const questWorld: WorldGenerator = {
  id: 'quest',

  sampleTile(wx: number, wy: number): TileSample {
    const dist = Math.hypot(wx, wy);

    if (dist > QUEST_WORLD_ARENA_RADIUS_TILES + 2) {
      return { tile: 'water', biome: 'water' };
    }
    if (dist > QUEST_WORLD_ARENA_RADIUS_TILES) {
      return { tile: 'cliff_wall', biome: 'special' };
    }

    const onCrossRoad = Math.abs(wx) <= 1.5 || Math.abs(wy) <= 1.5;
    if (dist <= 4.5) {
      return {
        tile: Math.abs(wx) <= 1.5 && Math.abs(wy) <= 1.5 ? 'sun_stone' : 'stone_path',
        biome: 'special',
      };
    }

    if (onCrossRoad) {
      return { tile: 'stone_path', biome: 'special' };
    }

    // Four seasonal sanctuary quadrants inside the Quest World
    if (dist <= 16.5) {
      if (wx < 0 && wy < 0) {
        return { tile: 'spring_meadow', biome: 'plains' };
      }
      if (wx >= 0 && wy < 0) {
        return { tile: 'summer_grass', biome: 'plains' };
      }
      if (wx < 0 && wy >= 0) {
        return { tile: 'packed_snow', biome: 'plains' };
      }
      return { tile: 'leaf_bed', biome: 'plains' };
    }

    return { tile: 'dirt_path', biome: 'special' };
  },

  generateChunkProps(cx: number, cy: number): PropEntity[] {
    if (cx < -2 || cx > 2 || cy < -2 || cy > 2) {
      return [];
    }
    const baseWX = cx * CHUNK_TILES;
    const baseWY = cy * CHUNK_TILES;
    const props: PropEntity[] = [];

    for (let i = 0; i < QUEST_LANDMARK_PROPS.length; i++) {
      const p = QUEST_LANDMARK_PROPS[i];
      if (
        p.tx >= baseWX &&
        p.tx < baseWX + CHUNK_TILES &&
        p.ty >= baseWY &&
        p.ty < baseWY + CHUNK_TILES
      ) {
        props.push(createPropAtTile(`quest_prop_${p.tx}_${p.ty}`, p.kind, p.tx, p.ty));
      }
    }

    return props;
  },

  getSpawnPoint(): Vector2 {
    return {
      x: 0.5 * TILE_SIZE,
      y: 2.5 * TILE_SIZE,
    };
  },
};
