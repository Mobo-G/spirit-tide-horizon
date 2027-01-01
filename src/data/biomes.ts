import type { BiomeDef } from './types';

export interface ShorelineHarmonic {
  freq: number;
  amp: number;
  phase: number;
}

export interface Phase1BiomeDef extends BiomeDef {
  kind: 'island' | 'reef' | 'abyss';
  center: { x: number; y: number };
  radius: { rx: number; ry: number };
  harmonics: ShorelineHarmonic[];
  baseTempC: number;
  tilesetKey: string;
  sealBossId: string;
  bossArenaCenter: { x: number; y: number };
  bossArenaRadius: number;
  requiredHullTier: 1 | 2 | 3 | 4 | 5;
  spawnPool: string[];
  resourcePool: string[];
  weatherTable: Record<string, number>;
  milestone: 'v1.0';
}

export const BIOMES: Phase1BiomeDef[] = [
  {
    id: 'island1',
    name: 'Sunmeadow Haven',
    tier: 1,
    kind: 'island',
    center: { x: 0, y: 0 },
    radius: { rx: 760, ry: 620 },
    // Total amplitude = 0.032 + 0.026 + 0.018 = 0.076 <= 0.08
    harmonics: [
      { freq: 3, amp: 0.032, phase: 0.45 },
      { freq: 5, amp: 0.026, phase: -1.1 },
      { freq: 7, amp: 0.018, phase: 2.05 },
    ],
    baseTempC: 22,
    tilesetKey: 'tiles_island1_sunmeadow',
    sealBossId: 'boss_t1_mossback_golem',
    bossArenaCenter: { x: 260, y: -80 },
    bossArenaRadius: 260,
    requiredHullTier: 1,
    spawnPool: [],
    resourcePool: ['driftwood', 'sunherb', 'shell_shard', 'meadow_fiber'],
    weatherTable: { clear: 0.72, breeze: 0.2, drizzle: 0.08 },
    weatherWeights: { clear: 0.72, breeze: 0.2, drizzle: 0.08 },
    palette: {
      waterDeep: '#163554',
      waterShallow: '#68cfd1',
      foam: '#e9f9f9',
      groundPrimary: '#6ca037',
      groundSecondary: '#f0ce84',
      accent: '#f5a638',
    },
    ambientElement: 'bloom',
    spawnTableId: 'sunmeadow_t1',
    musicTrackId: 'bgm_sunmeadow_day',
    elevationMin: 0,
    elevationMax: 12,
    milestone: 'v1.0',
  },
];

export const DEFAULT_BIOME = BIOMES[0];
