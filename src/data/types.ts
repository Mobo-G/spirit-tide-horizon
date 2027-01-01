/**
 * Locked Phase 0 TypeScript contracts for Spirit-Tide Horizon.
 * Dir8 convention: East (+X) = 0, SE = 1, South (+Y) = 2, SW = 3,
 * West (-X) = 4, NW = 5, North (-Y) = 6, NE = 7.
 */

export type Dir8 = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type ElementType =
  | 'physical'
  | 'tide'
  | 'ember'
  | 'gale'
  | 'volt'
  | 'bloom'
  | 'spirit'
  | 'void';

export type StatusEffectId =
  | 'wet'
  | 'burn'
  | 'shock'
  | 'chill'
  | 'brittle'
  | 'root'
  | 'spirit_mark'
  | 'haste'
  | 'shield'
  | 'poison';

export type WeaponClass =
  | 'cutlass'
  | 'spear'
  | 'bow'
  | 'staff'
  | 'chakram'
  | 'hammer'
  | 'talisman';

export type GameMode =
  | 'boot'
  | 'title'
  | 'playing'
  | 'paused'
  | 'cutscene'
  | 'inventory'
  | 'crafting'
  | 'dialog'
  | 'rift'
  | 'gameover';

export interface AssetSheetDef {
  id: string;
  src: string;
  frameWidth: number;
  frameHeight: number;
  columns: number;
  rows: number;
  pivotX?: number;
  pivotY?: number;
  tags?: string[];
}

export interface BiomeDef {
  id: string;
  name: string;
  tier: 1 | 2 | 3 | 4 | 5;
  palette: {
    waterDeep: string;
    waterShallow: string;
    foam: string;
    groundPrimary: string;
    groundSecondary: string;
    accent: string;
    fog?: string;
  };
  ambientElement: ElementType;
  weatherWeights: Record<string, number>;
  spawnTableId: string;
  musicTrackId: string;
  elevationMin: number;
  elevationMax: number;
}

export interface EntityDef {
  id: string;
  name: string;
  kind: 'player' | 'enemy' | 'boss' | 'npc' | 'critter' | 'prop' | 'projectile' | 'vessel';
  sheetId: string;
  radius: number;
  height: number;
  tier: 1 | 2 | 3 | 4 | 5;
  maxHp: number;
  speed: number;
  attack: number;
  defense: number;
  element: ElementType;
  resistances?: Partial<Record<ElementType, number>>;
  aiProfile?: string;
  lootTableId?: string;
  tags?: string[];
}

export interface ItemDef {
  id: string;
  name: string;
  description: string;
  category: 'material' | 'consumable' | 'currency' | 'key' | 'relic' | 'blueprint';
  rarity: 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
  tier: 1 | 2 | 3 | 4 | 5;
  maxStack: number;
  value: number;
  iconIndex: number;
  consumableEffect?: {
    hpRestore?: number;
    staminaRestore?: number;
    spiritRestore?: number;
    applyStatus?: StatusEffectId;
    durationSec?: number;
  };
  tags?: string[];
}

export interface GearDef {
  id: string;
  name: string;
  slot: 'weapon' | 'offhand' | 'helm' | 'armor' | 'charm' | 'sail';
  weaponClass?: WeaponClass;
  tier: 1 | 2 | 3 | 4 | 5;
  rarity: 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
  element: ElementType;
  stats: {
    hpBonus?: number;
    attack?: number;
    defense?: number;
    speedBonus?: number;
    critChance?: number;
    spiritPower?: number;
  };
  recipeId?: string;
  sheetId?: string;
  passiveId?: string;
  description: string;
}

export interface RecipeIngredient {
  itemId: string;
  qty: number;
}

export interface RecipeDef {
  id: string;
  outputId: string;
  outputKind: 'item' | 'gear';
  outputQty: number;
  station: 'hand' | 'hearth' | 'forge' | 'loom' | 'shrine';
  tier: 1 | 2 | 3 | 4 | 5;
  ingredients: RecipeIngredient[];
  craftTimeSec: number;
  unlockQuestId?: string;
}

export interface ChemistryRuleDef {
  id: string;
  sourceElement: ElementType;
  targetStatus: StatusEffectId;
  reactionName: string;
  resultStatus?: StatusEffectId;
  bonusDamageMult: number;
  aoeRadiusPx: number;
  chainCount?: number;
  consumeTargetStatus: boolean;
  vfxId: string;
}

export interface QuestObjectiveDef {
  id: string;
  type: 'kill' | 'collect' | 'visit' | 'craft' | 'interact' | 'survive';
  targetId: string;
  requiredCount: number;
  label: string;
}

export interface QuestDef {
  id: string;
  title: string;
  summary: string;
  tier: 1 | 2 | 3 | 4 | 5;
  act: number;
  prerequisiteQuestIds: string[];
  objectives: QuestObjectiveDef[];
  rewards: {
    xp: number;
    currency: number;
    items: RecipeIngredient[];
    unlockRecipeIds?: string[];
  };
  giverNpcId?: string;
}

export interface DamagePayload {
  sourceId: string;
  targetId: string;
  baseAmount: number;
  element: ElementType;
  isCrit: boolean;
  knockbackX: number;
  knockbackY: number;
  hitstopFrames: number;
  applyStatus?: StatusEffectId;
  statusDurationSec?: number;
  ignoreDefenseRatio?: number;
  timestampMs: number;
}

export interface SaveFileV1 {
  version: 1;
  updatedAt: number;
  seed: number;
  dailyRiftDate: string;
  mode: GameMode;
  player: {
    x: number;
    y: number;
    z: number;
    facing: Dir8;
    hp: number;
    maxHp: number;
    stamina: number;
    spirit: number;
    level: number;
    xp: number;
    currency: number;
    biomeId: string;
    activeStatuses: Array<{ id: StatusEffectId; remainingSec: number }>;
  };
  inventory: Record<string, number>;
  equipped: Partial<Record<GearDef['slot'], string>>;
  unlockedRecipes: string[];
  quests: Record<string, { state: 'locked' | 'active' | 'completed'; progress: number[] }>;
  worldFlags: Record<string, boolean | number | string>;
  settings: {
    masterVolume: number;
    muted: boolean;
    showHitboxes: boolean;
  };
}

export interface HudSnapshot {
  mode: GameMode;
  fps: number;
  platformName: string;
  audioEnabled: boolean;
  paused: boolean;
  pauseReason: string | null;
  playerHp: number;
  playerMaxHp: number;
  playerStamina: number;
  playerMaxStamina: number;
  playerSpirit: number;
  playerMaxSpirit: number;
  biomeName: string;
  facing: Dir8;
  dailyRiftSeed: number;
  currency: number;
  level: number;
  showHitboxes: boolean;
  debugLogCount: number;
  activeQuestTitle?: string;
}
