import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Dir8 } from '../src/data/types.ts';

const ROOT = path.resolve(process.cwd());

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`[VERIFY FAIL] ${message}`);
  }
}

/**
 * Converts a 2D vector (dx, dy) into Dir8 where:
 * East (+X) = 0, SE = 1, South (+Y) = 2, SW = 3,
 * West (-X) = 4, NW = 5, North (-Y) = 6, NE = 7.
 */
function vecToDir8(dx: number, dy: number): Dir8 {
  if (dx === 0 && dy === 0) return 2; // Default facing South (+Y)
  const angle = Math.atan2(dy, dx); // East=0, South=+PI/2, West=+-PI, North=-PI/2
  const octant = Math.round(angle / (Math.PI / 4));
  const normalized = ((octant % 8) + 8) % 8;
  return normalized as Dir8;
}

/**
 * Tier 1-5 baseline stat curve formula used by Spirit-Tide Horizon balance checks.
 */
function computeTierStats(tier: 1 | 2 | 3 | 4 | 5) {
  const hp = Math.round(40 * Math.pow(1.65, tier - 1));
  const attack = Math.round(8 * Math.pow(1.48, tier - 1));
  const defense = Math.round(3 * Math.pow(1.42, tier - 1));
  const value = Math.round(12 * Math.pow(1.85, tier - 1));
  return { hp, attack, defense, value };
}

/**
 * 32-bit FNV-1a hash for deterministic Daily Rift seeds.
 */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function getDailyRiftSeed(isoDate: string): number {
  return fnv1a32(`spirit-tide-horizon::daily-rift::${isoDate}`);
}

function verifyViteConfig(): void {
  const viteConfigPath = path.join(ROOT, 'vite.config.ts');
  assert(fs.existsSync(viteConfigPath), 'Missing vite.config.ts');
  const content = fs.readFileSync(viteConfigPath, 'utf8');
  assert(
    /base\s*:\s*['"]\.\/['"]/.test(content),
    "vite.config.ts must strictly set base: './'"
  );
  console.log('✓ vite.config.ts uses base: \'./\'');
}

function verifyPlaygamaConfig(): void {
  const configPath = path.join(ROOT, 'public', 'playgama-bridge-config.json');
  assert(fs.existsSync(configPath), 'Missing public/playgama-bridge-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `[VERIFY FAIL] Invalid JSON in public/playgama-bridge-config.json: ${String(err)}`
    );
  }
  assert(
    typeof parsed === 'object' && parsed !== null,
    'playgama-bridge-config.json must be a JSON object'
  );
  const platforms = (parsed as { platforms?: Record<string, { enabled?: boolean }> }).platforms;
  assert(typeof platforms === 'object' && platforms !== null, 'Missing platforms object in playgama-bridge-config.json');
  for (const key of ['playgama', 'crazy_games', 'qa_tool'] as const) {
    assert(
      platforms[key]?.enabled === true,
      `playgama-bridge-config.json must have platforms.${key}.enabled === true`
    );
  }
  console.log('✓ public/playgama-bridge-config.json valid (playgama, crazy_games, qa_tool enabled)');
}

function verifyVecToDir8(): void {
  const cases: Array<[number, number, Dir8, string]> = [
    [1, 0, 0, 'East (+X)'],
    [1, 1, 1, 'South-East (+X,+Y)'],
    [0, 1, 2, 'South (+Y)'],
    [-1, 1, 3, 'South-West (-X,+Y)'],
    [-1, 0, 4, 'West (-X)'],
    [-1, -1, 5, 'North-West (-X,-Y)'],
    [0, -1, 6, 'North (-Y)'],
    [1, -1, 7, 'North-East (+X,-Y)'],
  ];

  for (const [dx, dy, expected, label] of cases) {
    const actual = vecToDir8(dx, dy);
    assert(
      actual === expected,
      `vecToDir8(${dx}, ${dy}) [${label}] returned ${actual}, expected ${expected}`
    );
  }
  console.log('✓ vecToDir8 passed all 8 directions (East=+X=0, South=+Y=2)');
}

function verifyTierStatCurves(): void {
  const tiers: Array<1 | 2 | 3 | 4 | 5> = [1, 2, 3, 4, 5];
  let prevHp = 0;
  let prevAtk = 0;
  let prevDef = 0;
  let prevVal = 0;

  for (const tier of tiers) {
    const stats = computeTierStats(tier);
    for (const [k, v] of Object.entries(stats)) {
      assert(
        typeof v === 'number' && !Number.isNaN(v) && Number.isFinite(v) && v > 0,
        `Tier ${tier} stat "${k}" is invalid: ${v}`
      );
    }
    assert(stats.hp > prevHp, `Tier ${tier} HP must increase monotonically`);
    assert(stats.attack > prevAtk, `Tier ${tier} attack must increase monotonically`);
    assert(stats.defense > prevDef, `Tier ${tier} defense must increase monotonically`);
    assert(stats.value > prevVal, `Tier ${tier} value must increase monotonically`);
    prevHp = stats.hp;
    prevAtk = stats.attack;
    prevDef = stats.defense;
    prevVal = stats.value;
  }
  console.log('✓ Tier 1-5 stat curves finite, positive, and NaN-free');
}

function verifyDailyRiftDeterminism(): void {
  const sampleDate = '2027-01-01';
  const nextDate = '2027-01-02';
  const s1 = getDailyRiftSeed(sampleDate);
  const s2 = getDailyRiftSeed(sampleDate);
  const s3 = getDailyRiftSeed(nextDate);

  assert(Number.isInteger(s1) && s1 >= 0 && s1 <= 0xffffffff, 'Seed must be uint32');
  assert(s1 === s2, `FNV-1a seed not deterministic for ${sampleDate}: ${s1} vs ${s2}`);
  assert(s1 !== s3, `FNV-1a seed collided for consecutive dates ${sampleDate} and ${nextDate}`);
  console.log(`✓ FNV-1a Daily Rift seed deterministic (${sampleDate} -> 0x${s1.toString(16).padStart(8, '0')})`);
}

async function verifyExistingDataRegistries(): Promise<void> {
  const dataDir = path.join(ROOT, 'src', 'data');
  assert(fs.existsSync(dataDir), 'Missing src/data directory');

  const files = fs
    .readdirSync(dataDir)
    .filter((file) => (file.endsWith('.ts') || file.endsWith('.json')) && file !== 'types.ts')
    .sort();

  if (files.length === 0) {
    console.log('✓ src/data/ registry scan complete (Phase 0: types.ts only, no registries yet)');
    return;
  }

  for (const file of files) {
    const fullPath = path.join(dataDir, file);
    if (file.endsWith('.json')) {
      const parsed: unknown = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      validateRegistryShape(file, parsed);
      continue;
    }

    const mod = (await import(pathToFileURL(fullPath).href)) as Record<string, unknown>;
    for (const [exportName, value] of Object.entries(mod)) {
      if (Array.isArray(value) || (typeof value === 'object' && value !== null)) {
        validateRegistryShape(`${file}#${exportName}`, value);
      }
    }
  }

  console.log(`✓ Validated ${files.length} registry file(s) in src/data/`);
}

function validateRegistryShape(label: string, value: unknown): void {
  if (Array.isArray(value)) {
    const seenIds = new Set<string>();
    for (const entry of value) {
      if (typeof entry === 'object' && entry !== null && 'id' in entry) {
        const id = (entry as { id: unknown }).id;
        assert(typeof id === 'string' && id.length > 0, `${label}: entry has invalid id`);
        assert(!seenIds.has(id), `${label}: duplicate id "${id}"`);
        seenIds.add(id);
      }
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assert(typeof v !== 'number' || !Number.isNaN(v), `${label}.${k} is NaN`);
    }
  }
}

async function main(): Promise<void> {
  console.log('Running Spirit-Tide Horizon Phase 0 verification...');
  verifyViteConfig();
  verifyPlaygamaConfig();
  verifyVecToDir8();
  verifyTierStatCurves();
  verifyDailyRiftDeterminism();
  await verifyExistingDataRegistries();
  console.log('All Phase 0 checks passed.');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
