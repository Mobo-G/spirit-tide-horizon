import { DEFAULT_BIOME, type Phase1BiomeDef } from '../data/biomes';
import { SpriteProcessor } from './SpriteProcessor';

export const Y_SCALE = 0.78;
export const BAKE_WIDTH = 1792;
export const BAKE_HEIGHT = 1248;
export const LAND_ORIGIN_X = -896;
export const LAND_ORIGIN_Y = -624;

// Expanded inclusive 4px SDF grid: x in [-1120..1120], y_proj in [-864..864]
const SDF_ORIGIN_X = -1120;
const SDF_ORIGIN_Y = -864;
const SDF_STEP = 4;
const SDF_INV_STEP = 0.25;
const SDF_GRID_W = 561; // (2240 / 4) + 1
const SDF_GRID_H = 433; // (1728 / 4) + 1

// 1024-entry sine lookup table
const SIN_LUT = new Float32Array(1024);
for (let i = 0; i < 1024; i++) {
  SIN_LUT[i] = Math.sin((i / 1024) * Math.PI * 2);
}
const sinFast = (rad: number): number =>
  SIN_LUT[Math.floor(rad * 162.974661726) & 1023];

// 16-entry normalized 4x4 Bayer threshold table
const RAW_BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const BAYER4 = new Float32Array(16);
for (let i = 0; i < 16; i++) {
  BAYER4[i] = ((RAW_BAYER4[i] + 0.5) / 16 - 0.5) * 0.014;
}

// Endian-safe Uint32 RGBA pixel packer
const IS_LITTLE_ENDIAN =
  new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 4;

function packColor(r: number, g: number, b: number, a = 255): number {
  if (IS_LITTLE_ENDIAN) {
    return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

function packHex(hex: number, a = 255): number {
  return packColor((hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff, a);
}

// Ocean palette colors (packed once at module load)
const COL_DEEP_OCEAN = packHex(0x10416e);
const COL_MID_COBALT = packHex(0x165e8c);
const COL_REEF_CYAN = packHex(0x1e82ab);
const COL_SHALLOW_TURQ = packHex(0x2da5c2);
const COL_CRYSTAL_SHALLOW = packHex(0x4cc8d8);

const COL_FOAM_WHITE = packHex(0xf2feff);
const COL_FOAM_LACE = packHex(0xb6f0ff);
const COL_WAVE_CREST = packHex(0xe8fcff);
const COL_WAVE_TRAIL = packHex(0x8de4f5);
const COL_WAVE_TROUGH = packHex(0x1c7c9e);

const COL_WHITECAP = packHex(0xddf8ff);
const COL_RIDGE_DEEP = packHex(0x2b7db5);
const COL_RIDGE_MID = packHex(0x42a0ca);
const COL_RIDGE_REEF = packHex(0x76d1e6);
const COL_TROUGH_DEEP = packHex(0x0c345c);
const COL_TROUGH_MID = packHex(0x114b73);

export const HUB_CENTER = { x: -120, y: 220, radius: 160, plazaRadius: 88 } as const;
export const HERO_SPAWN = { x: -120, y: 266 } as const;
export const BOSS_CLEARING = {
  x: DEFAULT_BIOME.bossArenaCenter.x,
  y: DEFAULT_BIOME.bossArenaCenter.y,
  radius: DEFAULT_BIOME.bossArenaRadius,
} as const;

export const SHALLOW_WADE_MAX_D = 0.055;

export interface DockRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export type WorldPropKind = 'tree' | 'foliage' | 'campfire' | 'lantern' | 'obelisk';

export interface WorldProp {
  id: string;
  kind: WorldPropKind;
  x: number;
  y: number;
  radius: number;
  sheetKey: string;
  row: number;
  col: number;
  animated: boolean;
  animFps: number;
  animCols?: number[];
  phase: number;
  speedMult?: number;
  flipX?: boolean;
  drawHeight: number;
  drawWidth?: number;
}

export interface DockPilingPoint {
  wx: number;
  wy: number;
  phase: number;
}

export interface OceanSparkle {
  wx: number;
  wy: number;
  phase: number;
}

function posMod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function mirrorCoord(n: number, size: number): number {
  const period = size * 2;
  const m = posMod(n, period);
  return m < size ? m : period - 1 - m;
}

function hash2i(ix: number, iy: number): number {
  let h = (ix * 374761393 + iy * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface TexturePatch {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

function cropPatch(
  src: ImageData | null,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  fallbackRgb: [number, number, number]
): TexturePatch {
  const data = new Uint8ClampedArray(sw * sh * 4);
  if (!src) {
    for (let i = 0; i < sw * sh * 4; i += 4) {
      data[i] = fallbackRgb[0];
      data[i + 1] = fallbackRgb[1];
      data[i + 2] = fallbackRgb[2];
      data[i + 3] = 255;
    }
    return { w: sw, h: sh, data };
  }

  for (let y = 0; y < sh; y++) {
    const srcY = Math.min(src.height - 1, sy + y);
    for (let x = 0; x < sw; x++) {
      const srcX = Math.min(src.width - 1, sx + x);
      const si = (srcY * src.width + srcX) * 4;
      const di = (y * sw + x) * 4;
      data[di] = src.data[si];
      data[di + 1] = src.data[si + 1];
      data[di + 2] = src.data[si + 2];
      data[di + 3] = 255;
    }
  }
  return { w: sw, h: sh, data };
}

export class SdfWorld {
  public readonly biome: Phase1BiomeDef;
  public readonly shoreYAtDock: number;
  public readonly dockRect: DockRect;
  public readonly props: WorldProp[] = [];
  public readonly solidProps: WorldProp[] = [];
  public readonly dockPilings: DockPilingPoint[] = [];
  public readonly sparkles: OceanSparkle[] = [];

  public readonly landOriginX = LAND_ORIGIN_X;
  public readonly landOriginY = LAND_ORIGIN_Y;
  public readonly landCanvas: HTMLCanvasElement;
  private readonly landCtx: CanvasRenderingContext2D | null;

  private readonly sdfGrid: Float32Array;
  private oceanCanvas: HTMLCanvasElement;
  private oceanCtx: CanvasRenderingContext2D | null;
  private oceanImgData: ImageData | null = null;
  private oceanPixels: Uint32Array | null = null;
  private oceanW = 0;
  private oceanH = 0;

  private dockPlankCanvas: HTMLCanvasElement;
  private bakedFromReadySprites = false;
  private unsubscribeReady: (() => void) | null = null;

  constructor(biome: Phase1BiomeDef = DEFAULT_BIOME) {
    this.biome = biome;

    // Binary search exact waterline at dock X = -120 (y > 0)
    this.shoreYAtDock = this.findShoreYAtX(HUB_CENTER.x);
    this.dockRect = {
      minX: -152,
      maxX: -88,
      minY: Math.round(this.shoreYAtDock - 42),
      maxY: Math.round(this.shoreYAtDock + 92),
    };

    // Precompute inclusive 561 x 433 SDF lookup grid once at boot
    this.sdfGrid = new Float32Array(SDF_GRID_W * SDF_GRID_H);
    this.buildSdfGrid();

    this.landCanvas = document.createElement('canvas');
    this.landCanvas.width = BAKE_WIDTH;
    this.landCanvas.height = BAKE_HEIGHT;
    this.landCtx = this.landCanvas.getContext('2d');

    this.oceanCanvas = document.createElement('canvas');
    this.oceanCtx = this.oceanCanvas.getContext('2d');

    this.dockPlankCanvas = document.createElement('canvas');
    this.dockPlankCanvas.width = 60;
    this.dockPlankCanvas.height = 54;

    this.populateProps();
    this.buildDockPilingPoints();
    this.buildSparkles();
    this.bakeLandOnly();
    this.refreshDockPlanks();
    this.ensureOceanBuffer(512, 288);

    this.unsubscribeReady = SpriteProcessor.onReady(() => {
      this.bakeLandOnly();
      this.refreshDockPlanks();
    });
  }

  public dispose(): void {
    this.unsubscribeReady?.();
    this.unsubscribeReady = null;
  }

  public isBakedWithRealSprites(): boolean {
    return this.bakedFromReadySprites;
  }

  public getDockPlankCanvas(): HTMLCanvasElement {
    return this.dockPlankCanvas;
  }

  private buildSdfGrid(): void {
    let idx = 0;
    for (let gy = 0; gy < SDF_GRID_H; gy++) {
      const wy = (SDF_ORIGIN_Y + gy * SDF_STEP) / Y_SCALE;
      for (let gx = 0; gx < SDF_GRID_W; gx++) {
        const wx = SDF_ORIGIN_X + gx * SDF_STEP;
        this.sdfGrid[idx++] = this.sampleSdf(wx, wy);
      }
    }
  }

  private findShoreYAtX(x: number): number {
    let lo = 200;
    let hi = 800;
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) * 0.5;
      if (this.sampleSdf(x, mid) < 0) lo = mid;
      else hi = mid;
    }
    return (lo + hi) * 0.5;
  }

  public isInsideDockRect(x: number, y: number, pad = 0): boolean {
    return (
      x >= this.dockRect.minX - pad &&
      x <= this.dockRect.maxX + pad &&
      y >= this.dockRect.minY - pad &&
      y <= this.dockRect.maxY + pad
    );
  }

  public sampleSdf(x: number, y: number): number {
    const dx = (x - this.biome.center.x) / this.biome.radius.rx;
    const dy = (y - this.biome.center.y) / this.biome.radius.ry;
    const baseDist = Math.sqrt(dx * dx + dy * dy);
    const angle = Math.atan2(dy, dx);
    let mod = 0;
    for (const h of this.biome.harmonics) {
      mod += Math.sin(angle * h.freq + h.phase) * h.amp;
    }
    return baseDist - (1 + mod);
  }

  /**
   * Computes the live synced coastal tide offset at world (wx, wy).
   */
  public sampleTideAt(wx: number, wy: number, simTime: number): number {
    const wyProj = wy * Y_SCALE;
    const warp =
      0.12 * sinFast(wx * 0.028 - wyProj * 0.022) +
      0.06 * sinFast(wx * 0.055 + wyProj * 0.041);
    const waveCycle = simTime * 0.36 + warp;
    return 0.014 * sinFast(waveCycle * 6.2831853);
  }

  public sampleNormal(x: number, y: number): { nx: number; ny: number } {
    const eps = 2.0;
    const gx = this.sampleSdf(x + eps, y) - this.sampleSdf(x - eps, y);
    const gy = this.sampleSdf(x, y + eps) - this.sampleSdf(x, y - eps);
    const len = Math.max(Math.hypot(gx, gy), 1e-4);
    return { nx: gx / len, ny: gy / len };
  }

  public isWalkable(x: number, y: number): boolean {
    if (this.isInsideDockRect(x, y)) return true;
    return this.sampleSdf(x, y) <= SHALLOW_WADE_MAX_D;
  }

  /**
   * Swept collision with knee-deep shoreline limit (D <= 0.055) while strictly
   * preserving the walkable dockRect override all the way to the pier head.
   */
  public moveWithCollision(
    x: number,
    y: number,
    dx: number,
    dy: number,
    entityRadius: number
  ): { x: number; y: number } {
    const maxStep = 6;
    const dist = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(dist / maxStep));
    const sx = dx / steps;
    const sy = dy / steps;

    let nxPos = x;
    let nyPos = y;

    for (let i = 0; i < steps; i++) {
      let cx = nxPos + sx;
      let cy = nyPos + sy;

      const onDock = this.isInsideDockRect(cx, cy);
      const wasOnDock = this.isInsideDockRect(nxPos, nyPos);
      const d = this.sampleSdf(cx, cy);

      if (onDock) {
        if (d > SHALLOW_WADE_MAX_D * 0.5) {
          if (cx < this.dockRect.minX + entityRadius) cx = this.dockRect.minX + entityRadius;
          if (cx > this.dockRect.maxX - entityRadius) cx = this.dockRect.maxX - entityRadius;
          if (cy > this.dockRect.maxY - entityRadius) cy = this.dockRect.maxY - entityRadius;
        }
      } else if (wasOnDock && d > SHALLOW_WADE_MAX_D) {
        if (cx < this.dockRect.minX + entityRadius) cx = this.dockRect.minX + entityRadius;
        if (cx > this.dockRect.maxX - entityRadius) cx = this.dockRect.maxX - entityRadius;
        if (cy > this.dockRect.maxY - entityRadius) cy = this.dockRect.maxY - entityRadius;
      } else if (d > SHALLOW_WADE_MAX_D) {
        const n = this.sampleNormal(cx, cy);
        const dot = sx * n.nx + sy * n.ny;
        if (dot > 0) {
          cx = nxPos + (sx - n.nx * dot);
          cy = nyPos + (sy - n.ny * dot);
        } else {
          cx = nxPos;
          cy = nyPos;
        }
        const dAfter = this.sampleSdf(cx, cy);
        if (dAfter > SHALLOW_WADE_MAX_D && !this.isInsideDockRect(cx, cy)) {
          const n2 = this.sampleNormal(cx, cy);
          const push = Math.min(
            24,
            (dAfter - SHALLOW_WADE_MAX_D) * this.biome.radius.ry * 1.15 + 1
          );
          cx -= n2.nx * push;
          cy -= n2.ny * push;
        }
      }

      const resolved = this.resolvePropCollisions(cx, cy, entityRadius);
      nxPos = resolved.x;
      nyPos = resolved.y;
    }

    return { x: nxPos, y: nyPos };
  }

  public resolvePropCollisions(x: number, y: number, entityRadius: number): { x: number; y: number } {
    let px = x;
    let py = y;
    for (let i = 0; i < this.solidProps.length; i++) {
      const prop = this.solidProps[i];
      const dx = px - prop.x;
      const dy = py - prop.y;
      const minDist = entityRadius + prop.radius;
      const d2 = dx * dx + dy * dy;
      if (d2 < minDist * minDist) {
        const d = Math.sqrt(d2);
        if (d > 1e-4) {
          const push = minDist - d;
          px += (dx / d) * push;
          py += (dy / d) * push;
        } else {
          py += minDist;
        }
      }
    }
    return { x: px, y: py };
  }

  private getSouthPathCenterX(wy: number): number {
    const endY = Math.max(HUB_CENTER.y + 10, this.dockRect.minY + 4);
    const t = Math.max(0, Math.min(1, (wy - HUB_CENTER.y) / (endY - HUB_CENTER.y)));
    return HUB_CENTER.x + Math.sin(t * Math.PI * 1.25) * 18 * Math.sin(t * Math.PI);
  }

  private samplePlazaOrPathDist(wx: number, wy: number): number {
    const dx = wx - HUB_CENTER.x;
    const dy = wy - HUB_CENTER.y;
    const angle = Math.atan2(dy, dx);
    const organicR = HUB_CENTER.plazaRadius + 5 * Math.sin(3 * angle) + 3 * Math.cos(5 * angle);
    const plazaDist = Math.hypot(dx, dy) - organicR;

    if (wy >= HUB_CENTER.y && wy <= this.dockRect.minY + 8) {
      const cx = this.getSouthPathCenterX(wy);
      const pathDist = Math.abs(wx - cx) - 20;
      return Math.min(plazaDist, pathDist);
    }
    return plazaDist;
  }

  private populateProps(): void {
    this.props.length = 0;
    this.solidProps.length = 0;

    // 1. Hub Campfire at (-120, 220), 36 vpx wide, 8 FPS, solid r = 14
    const campfire: WorldProp = {
      id: 'hub_campfire',
      kind: 'campfire',
      x: HUB_CENTER.x,
      y: HUB_CENTER.y,
      radius: 14,
      sheetKey: 'props_campfire_lights',
      row: 0,
      col: 0,
      animated: true,
      animFps: 8,
      phase: 0,
      drawHeight: 36,
      drawWidth: 36,
    };
    this.props.push(campfire);
    this.solidProps.push(campfire);

    // 2. 4 Paper Lantern Posts (Col 0 Row 1 ONLY, hook-pivoted calm sway in Renderer)
    const lanternAngles = [
      Math.PI * 0.25, // SE (east -> flipX: true)
      Math.PI * 0.75, // SW (west -> flipX: false)
      Math.PI * 1.25, // NW (west -> flipX: false)
      Math.PI * 1.75, // NE (east -> flipX: true)
    ];
    const lanternPhases = [0.0, 1.7, 3.3, 4.8];
    const lanterns: WorldProp[] = [];

    lanternAngles.forEach((angle, idx) => {
      const r = HUB_CENTER.plazaRadius - 14;
      const x = Math.round(HUB_CENTER.x + Math.cos(angle) * r);
      const y = Math.round(HUB_CENTER.y + Math.sin(angle) * r);
      const lantern: WorldProp = {
        id: `lantern_plaza_${idx}`,
        kind: 'lantern',
        x,
        y,
        radius: 6,
        sheetKey: 'props_campfire_lights',
        row: 1,
        col: 0,
        animated: false,
        animFps: 0,
        phase: lanternPhases[idx],
        flipX: x > HUB_CENTER.x,
        drawHeight: 46,
      };
      this.props.push(lantern);
      this.solidProps.push(lantern);
      lanterns.push(lantern);
    });

    // 3. Seal Obelisk (Row 3 Col 2/3, 64 vpx tall, solid r = 16) at NE Boss Clearing rim
    const obelisk: WorldProp = {
      id: 'seal_obelisk_t1',
      kind: 'obelisk',
      x: Math.round(BOSS_CLEARING.x - BOSS_CLEARING.radius * 0.62),
      y: Math.round(BOSS_CLEARING.y - BOSS_CLEARING.radius * 0.56),
      radius: 16,
      sheetKey: 'props_campfire_lights',
      row: 3,
      col: 2,
      animated: true,
      animFps: 2.2,
      animCols: [2, 3],
      phase: 0,
      drawHeight: 64,
    };
    this.props.push(obelisk);
    this.solidProps.push(obelisk);

    // 4. ~28 root-locked Oak trees (Col 0 Row 0 ONLY, 82-88 vpx tall, solid trunk r = 10)
    const rng = createMulberry32(0x51a72027);
    const trees: WorldProp[] = [];
    let attempts = 0;

    while (trees.length < 28 && attempts < 1800) {
      attempts++;
      const x = (rng() * 2 - 1) * (this.biome.radius.rx * 0.9);
      const y = (rng() * 2 - 1) * (this.biome.radius.ry * 0.88);
      const d = this.sampleSdf(x, y);
      if (d > -0.22) continue;
      if (Math.hypot(x - HUB_CENTER.x, y - HUB_CENTER.y) < HUB_CENTER.radius) continue;
      if (Math.hypot(x - BOSS_CLEARING.x, y - BOSS_CLEARING.y) < BOSS_CLEARING.radius) continue;
      if (this.samplePlazaOrPathDist(x, y) < 38) continue;
      if (this.isInsideDockRect(x, y, 48)) continue;

      let tooClose = false;
      for (const existing of this.solidProps) {
        if (Math.hypot(x - existing.x, y - existing.y) < 84) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const tree: WorldProp = {
        id: `oak_${trees.length}`,
        kind: 'tree',
        x: Math.round(x),
        y: Math.round(y),
        radius: 10,
        sheetKey: 'props_trees_sway',
        row: 0,
        col: 0,
        animated: false,
        animFps: 0,
        phase: rng() * Math.PI * 2,
        speedMult: 0.9 + rng() * 0.25,
        drawHeight: 82 + Math.round(rng() * 6), // 82-88 vpx
      };
      this.props.push(tree);
      this.solidProps.push(tree);
      trees.push(tree);
    }

    // 5. Clustered set-dressing foliage
    const addInlandFoliage = (x: number, y: number, idIdx: number, row: number) => {
      this.props.push({
        id: `foliage_meadow_${idIdx}`,
        kind: 'foliage',
        x: Math.round(x),
        y: Math.round(y),
        radius: 0,
        sheetKey: 'props_foliage_herbs',
        row,
        col: Math.floor(rng() * 4),
        animated: false,
        animFps: 0,
        phase: 0,
        drawHeight: 16 + Math.round(rng() * 7),
      });
    };

    let inlandIdx = 0;

    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + (rng() - 0.5) * 0.14;
      const organicR = HUB_CENTER.plazaRadius + 5 * Math.sin(3 * a) + 3 * Math.cos(5 * a);
      const px = HUB_CENTER.x + Math.cos(a) * (organicR + (rng() - 0.4) * 6);
      const py = HUB_CENTER.y + Math.sin(a) * (organicR + (rng() - 0.4) * 6);
      if (py > HUB_CENTER.y + 40 && Math.abs(px - this.getSouthPathCenterX(py)) < 30) continue;
      if (this.sampleSdf(px, py) >= -0.15) continue;
      addInlandFoliage(px, py, inlandIdx++, rng() > 0.45 ? 0 : 1);
    }

    for (let i = 0; i < trees.length; i++) {
      const tree = trees[i];
      const count = 1 + (i % 2 === 0 ? 1 : 0);
      for (let c = 0; c < count; c++) {
        const a = rng() * Math.PI * 2;
        const dist = 16 + rng() * 20;
        const fx = tree.x + Math.cos(a) * dist;
        const fy = tree.y + Math.sin(a) * dist * 0.72;
        if (this.sampleSdf(fx, fy) >= -0.18) continue;
        addInlandFoliage(fx, fy, inlandIdx++, rng() < 0.42 ? 2 : rng() < 0.75 ? 0 : 1);
      }
    }

    for (const lantern of lanterns) {
      addInlandFoliage(lantern.x + (lantern.flipX ? 8 : -8), lantern.y + 4, inlandIdx++, 0);
    }

    let scattered = 0;
    attempts = 0;
    while (scattered < 18 && attempts < 1000) {
      attempts++;
      const x = (rng() * 2 - 1) * (this.biome.radius.rx * 0.86);
      const y = (rng() * 2 - 1) * (this.biome.radius.ry * 0.86);
      if (this.sampleSdf(x, y) >= -0.18) continue;
      if (this.samplePlazaOrPathDist(x, y) < 28) continue;
      if (this.isInsideDockRect(x, y, 28)) continue;
      addInlandFoliage(x, y, inlandIdx++, Math.floor(rng() * 3));
      scattered++;
    }

    let beachCount = 0;
    attempts = 0;
    while (beachCount < 24 && attempts < 2000) {
      attempts++;
      const angle = rng() * Math.PI * 2;
      const distFrac = 0.90 + rng() * 0.085;
      let mod = 0;
      for (const h of this.biome.harmonics) {
        mod += Math.sin(angle * h.freq + h.phase) * h.amp;
      }
      const rScale = distFrac * (1 + mod);
      const x = Math.cos(angle) * this.biome.radius.rx * rScale;
      const y = Math.sin(angle) * this.biome.radius.ry * rScale;
      const d = this.sampleSdf(x, y);
      if (d <= -0.10 || d >= -0.015) continue;
      if (this.isInsideDockRect(x, y, 22)) continue;

      this.props.push({
        id: `foliage_beach_${beachCount}`,
        kind: 'foliage',
        x: Math.round(x),
        y: Math.round(y),
        radius: 0,
        sheetKey: 'props_foliage_herbs',
        row: 3,
        col: Math.floor(rng() * 4),
        animated: false,
        animFps: 0,
        phase: 0,
        drawHeight: 16 + Math.round(rng() * 6),
      });
      beachCount++;
    }
  }

  private buildDockPilingPoints(): void {
    this.dockPilings.length = 0;
    const ys = [
      Math.round(this.shoreYAtDock + 18),
      Math.round(this.shoreYAtDock + 54),
      Math.round(this.shoreYAtDock + 88),
    ];
    let idx = 0;
    for (const wy of ys) {
      for (const wx of [this.dockRect.minX + 5, this.dockRect.maxX - 5]) {
        this.dockPilings.push({ wx, wy, phase: idx * 0.65 });
        idx++;
      }
    }
  }

  /**
   * Keep ~8 small twinkling sparkles strictly in water 0.035 < D < 0.18 (per coastal band).
   */
  private buildSparkles(): void {
    this.sparkles.length = 0;
    const rng = createMulberry32(0x5a2f1e07);
    let attempts = 0;
    while (this.sparkles.length < 18 && attempts < 1000) {
      attempts++;
      const angle = (this.sparkles.length / 18) * Math.PI * 2 + (rng() - 0.5) * 0.2;
      const dTarget = 0.045 + rng() * 0.125;
      let mod = 0;
      for (const h of this.biome.harmonics) {
        mod += Math.sin(angle * h.freq + h.phase) * h.amp;
      }
      const s = 1 + mod + dTarget;
      const wx = Math.cos(angle) * this.biome.radius.rx * s;
      const wy = Math.sin(angle) * this.biome.radius.ry * s;
      const d = this.sampleSdf(wx, wy);
      if (d <= 0.035 || d >= 0.18) continue;
      if (this.isInsideDockRect(wx, wy, 14)) continue;
      this.sparkles.push({ wx, wy, phase: rng() * 6.28 });
    }
  }

  private refreshDockPlanks(): void {
    const plankData = cropPatch(
      SpriteProcessor.getCellImageData('tiles_island1_sunmeadow', 1, 3),
      2,
      4,
      60,
      54,
      [176, 128, 76]
    );
    const pctx = this.dockPlankCanvas.getContext('2d');
    if (pctx) {
      pctx.putImageData(new ImageData(plankData.data, plankData.w, plankData.h), 0, 0);
    }
  }

  /**
   * Static Land-Only Bake: bakes ONLY land + beach + wet sand (D <= 0.032) onto landCanvas.
   * Zero ocean water bands and zero wooden harbor dock baked here.
   */
  public bakeLandOnly(): void {
    const ctx = this.landCtx;
    if (!ctx) return;

    const islandSheet = SpriteProcessor.getSheet('tiles_island1_sunmeadow');
    this.bakedFromReadySprites = Boolean(islandSheet && !islandSheet.isFallback);

    const grass = cropPatch(
      SpriteProcessor.getCellImageData('tiles_island1_sunmeadow', 0, 0),
      0,
      0,
      64,
      64,
      [110, 154, 58]
    );
    const cobble = cropPatch(
      SpriteProcessor.getCellImageData('tiles_island1_sunmeadow', 0, 1),
      8,
      8,
      48,
      48,
      [174, 134, 86]
    );
    const sand = cropPatch(
      SpriteProcessor.getCellImageData('tiles_island1_sunmeadow', 0, 2),
      0,
      0,
      64,
      64,
      [238, 202, 128]
    );

    ctx.clearRect(0, 0, BAKE_WIDTH, BAKE_HEIGHT);
    const out = ctx.createImageData(BAKE_WIDTH, BAKE_HEIGHT);
    const buf = out.data;

    const sampleMirrored = (patch: TexturePatch, ix: number, iy: number): number => {
      const mx = mirrorCoord(ix, patch.w);
      const my = mirrorCoord(iy, patch.h);
      return (my * patch.w + mx) * 4;
    };

    for (let py = 0; py < BAKE_HEIGHT; py += 2) {
      const wyProj = LAND_ORIGIN_Y + py;
      const wy = wyProj / Y_SCALE;
      const iwy = Math.floor(wy);
      const bayerRow = (py >> 1) & 3;

      for (let px = 0; px < BAKE_WIDTH; px += 2) {
        const wx = LAND_ORIGIN_X + px;
        const iwx = Math.floor(wx);

        const dRaw = this.sampleSdf(wx, wy);
        if (dRaw > 0.048) continue;

        const microNoise = 0.01 * Math.sin(wx * 0.055) * Math.cos(wy * 0.055);
        const D = dRaw + microNoise;
        if (D > 0.032) continue;

        const bayer = (RAW_BAYER4[bayerRow * 4 + ((px >> 1) & 3)] + 0.5) / 16;

        let r = 0;
        let g = 0;
        let b = 0;

        if (D <= -0.14) {
          const pDist = this.samplePlazaOrPathDist(wx, wy);
          if (pDist <= 0) {
            const ci = sampleMirrored(cobble, iwx, iwy);
            const onPath = wy > HUB_CENTER.y + HUB_CENTER.plazaRadius - 8;
            const wear =
              onPath && Math.abs(wx - this.getSouthPathCenterX(wy)) > 11 ? 0.92 : 1.0;
            r = Math.round(cobble.data[ci] * wear + (wear < 1 ? 14 : 0));
            g = Math.round(cobble.data[ci + 1] * wear + (wear < 1 ? 6 : 0));
            b = Math.round(cobble.data[ci + 2] * wear);
          } else if (pDist <= 2.4) {
            r = 212;
            g = 178;
            b = 128;
          } else if (pDist <= 4.6) {
            const gi = sampleMirrored(grass, iwx, iwy);
            r = Math.round(grass.data[gi] * 0.8 + 18);
            g = Math.round(grass.data[gi + 1] * 0.78 + 10);
            b = Math.round(grass.data[gi + 2] * 0.72);
          } else {
            const gi = sampleMirrored(grass, iwx, iwy);
            const macro =
              Math.sin(wx * 0.0085 + wy * 0.0055) * 0.55 +
              Math.cos(wx * 0.017 - wy * 0.014) * 0.45;
            const tint = macro > 0.25 ? 1.08 : macro < -0.25 ? 0.88 : 1.0;
            r = Math.min(255, Math.round(grass.data[gi] * tint + (macro > 0.25 ? 8 : 0)));
            g = Math.min(255, Math.round(grass.data[gi + 1] * tint));
            b = Math.max(0, Math.round(grass.data[gi + 2] * (macro < -0.25 ? 0.95 : tint)));
            const fleck = hash2i(px >> 2, py >> 2);
            if (fleck > 0.985) {
              r = 248;
              g = 232;
              b = 148;
            } else if (fleck > 0.962) {
              r = Math.min(255, r + 16);
              g = Math.min(255, g + 20);
              b = Math.min(255, b + 5);
            }
          }
        } else if (D <= -0.11) {
          const pDist = this.samplePlazaOrPathDist(wx, wy);
          if (pDist <= 0) {
            const ci = sampleMirrored(cobble, iwx, iwy);
            r = cobble.data[ci];
            g = cobble.data[ci + 1];
            b = cobble.data[ci + 2];
          } else if (pDist <= 2.2) {
            r = 205;
            g = 170;
            b = 118;
          } else {
            const t = (D - -0.14) / 0.03;
            if (t < bayer) {
              const gi = sampleMirrored(grass, iwx, iwy);
              r = grass.data[gi];
              g = grass.data[gi + 1];
              b = grass.data[gi + 2];
            } else {
              const si = sampleMirrored(sand, iwx, iwy);
              r = sand.data[si];
              g = sand.data[si + 1];
              b = sand.data[si + 2];
            }
          }
        } else {
          const pDist = wy <= this.dockRect.minY + 10 ? this.samplePlazaOrPathDist(wx, wy) : 99;
          if (pDist <= 0) {
            const ci = sampleMirrored(cobble, iwx, iwy);
            r = cobble.data[ci];
            g = cobble.data[ci + 1];
            b = cobble.data[ci + 2];
          } else if (pDist <= 2.2) {
            r = 198;
            g = 160;
            b = 108;
          } else {
            // Beach & glistening wet sand (extends to D <= 0.032 underneath live tide waves)
            const si = sampleMirrored(sand, iwx, iwy);
            const wet = D > -0.022 ? 0.80 : 1.0;
            r = Math.round(sand.data[si] * wet);
            g = Math.round(sand.data[si + 1] * (wet + (wet < 1 ? 0.03 : 0)));
            b = Math.round(sand.data[si + 2] * (wet + (wet < 1 ? 0.06 : 0)));
          }
        }

        for (let dy = 0; dy < 2; dy++) {
          const rowBase = (py + dy) * BAKE_WIDTH;
          for (let dx = 0; dx < 2; dx++) {
            const di = (rowBase + px + dx) * 4;
            buf[di] = r;
            buf[di + 1] = g;
            buf[di + 2] = b;
            buf[di + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(out, 0, 0);
  }

  private ensureOceanBuffer(viewW: number, viewH: number): void {
    const needW = Math.ceil(viewW / 2) + 2;
    const needH = Math.ceil(viewH / 2) + 2;
    if (this.oceanW === needW && this.oceanH === needH && this.oceanImgData && this.oceanPixels) {
      return;
    }
    this.oceanW = needW;
    this.oceanH = needH;
    this.oceanCanvas.width = needW;
    this.oceanCanvas.height = needH;
    this.oceanCtx = this.oceanCanvas.getContext('2d');
    if (this.oceanCtx) {
      this.oceanImgData = this.oceanCtx.createImageData(needW, needH);
      this.oceanPixels = new Uint32Array(this.oceanImgData.data.buffer);
    }
  }

  /**
   * Renders the world-snapped, endian-safe half-res live ocean buffer with:
   * - synced coastal tide
   * - world-locked 4x4 Bayer depth bands
   * - breaking shore surf & frothy lace
   * - smooth-ramped inward coastal wave trains
   * - open-sea swells & whitecaps
   */
  public renderLiveOcean(
    ctx: CanvasRenderingContext2D,
    camLeft: number,
    camTop: number,
    viewW: number,
    viewH: number,
    simTime: number
  ): void {
    this.ensureOceanBuffer(viewW, viewH);
    const oceanCtx = this.oceanCtx;
    const oceanImgData = this.oceanImgData;
    const pixels = this.oceanPixels;
    if (!oceanCtx || !oceanImgData || !pixels) return;

    const oceanOriginX = Math.floor(camLeft / 2) * 2;
    const oceanOriginY = Math.floor(camTop / 2) * 2;
    const w = this.oceanW;
    const h = this.oceanH;
    const grid = this.sdfGrid;
    const maxGx = SDF_GRID_W - 1;
    const maxGy = SDF_GRID_H - 1;

    let outIdx = 0;
    for (let py = 0; py < h; py++) {
      const wyProj = oceanOriginY + py * 2;
      const fy = (wyProj - SDF_ORIGIN_Y) * SDF_INV_STEP;
      const gy = Math.floor(fy);
      const ty = fy - gy;
      const wyBayer = ((wyProj >> 1) & 3) * 4;
      const yOut = gy < 0 || gy >= maxGy;

      for (let px = 0; px < w; px++) {
        const wx = oceanOriginX + px * 2;
        let D: number;
        if (yOut) {
          D = 1.0;
        } else {
          const fx = (wx - SDF_ORIGIN_X) * SDF_INV_STEP;
          const gx = Math.floor(fx);
          if (gx < 0 || gx >= maxGx) {
            D = 1.0;
          } else {
            const tx = fx - gx;
            const i00 = gy * SDF_GRID_W + gx;
            const v00 = grid[i00];
            const v10 = grid[i00 + 1];
            const v01 = grid[i00 + SDF_GRID_W];
            const v11 = grid[i00 + SDF_GRID_W + 1];
            const top = v00 + (v10 - v00) * tx;
            const bot = v01 + (v11 - v01) * tx;
            D = top + (bot - top) * ty;
          }
        }

        if (D < -0.022) {
          pixels[outIdx++] = 0;
          continue;
        }

        // 2. Synced coastal tide & inward wave trains
        const warp =
          0.12 * sinFast(wx * 0.028 - wyProj * 0.022) +
          0.06 * sinFast(wx * 0.055 + wyProj * 0.041);
        const waveCycle = simTime * 0.36 + warp;
        const tide = 0.014 * sinFast(waveCycle * 6.2831853);
        const Dw = D + tide;
        if (Dw <= 0.0) {
          pixels[outIdx++] = 0;
          continue;
        }

        // 3. World-locked 4x4 Bayer depth bands
        const dither = BAYER4[wyBayer + ((wx >> 1) & 3)];
        const DwBand = Dw + dither;
        let col: number;
        let bandTier: 0 | 1 | 2; // 0 = reef/shallow, 1 = mid, 2 = deep
        if (DwBand <= 0.045) {
          col = COL_CRYSTAL_SHALLOW;
          bandTier = 0;
        } else if (DwBand <= 0.105) {
          col = COL_SHALLOW_TURQ;
          bandTier = 0;
        } else if (DwBand <= 0.175) {
          col = COL_REEF_CYAN;
          bandTier = 0;
        } else if (DwBand <= 0.245) {
          col = COL_MID_COBALT;
          bandTier = 1;
        } else {
          col = COL_DEEP_OCEAN;
          bandTier = 2;
        }

        // 4. Breaking Shore Surf (0.000 < Dw <= 0.016)
        if (Dw <= 0.006) {
          col = COL_FOAM_WHITE;
        } else if (Dw <= 0.016) {
          const froth = sinFast(wx * 0.22 + wyProj * 0.19);
          const fT = (Dw - 0.006) / 0.01;
          if (froth > fT * 1.4 - 0.55) {
            col = COL_FOAM_WHITE;
          } else if (froth > fT * 1.2 - 0.9) {
            col = COL_FOAM_LACE;
          }
        } else if (Dw < 0.165) {
          // 5. Smooth-Ramped Inward Coastal Wave Crests (0.016 < Dw < 0.165)
          const u = ((D * 17.0 + waveCycle) % 1 + 1) % 1;
          const shoreFade = Math.min(1, Math.max(0, (0.165 - Dw) / 0.055));
          const noise = 0.5 + 0.5 * sinFast(wx * 0.17 - wyProj * 0.13 + simTime * 0.9);
          const strength = shoreFade * (0.45 + 0.55 * noise);
          if (strength > 0.18) {
            const crestW = 0.10 * strength;
            const trailW = 0.22 * strength;
            const troughW = 0.07 * strength;
            if (u < crestW) {
              col = COL_WAVE_CREST;
            } else if (u < trailW) {
              col = COL_WAVE_TRAIL;
            } else if (u > 1.0 - troughW) {
              col = COL_WAVE_TROUGH;
            }
          }
        }

        // 6. Smooth-Blended Open-Sea Swells & Whitecaps (Dw > 0.105)
        if (Dw > 0.105) {
          const openFade = Math.min(1, (Dw - 0.105) / 0.06);
          const swell =
            (sinFast(wx * 0.032 + wyProj * 0.095 - simTime * 1.45) +
              0.55 * sinFast(wx * 0.058 - wyProj * 0.045 - simTime * 1.95)) *
            openFade;
          if (swell > 1.32) {
            col = COL_WHITECAP;
          } else if (swell > 0.82) {
            col = bandTier === 2 ? COL_RIDGE_DEEP : bandTier === 1 ? COL_RIDGE_MID : COL_RIDGE_REEF;
          } else if (swell < -0.78) {
            col = bandTier === 2 ? COL_TROUGH_DEEP : COL_TROUGH_MID;
          }
        }

        pixels[outIdx++] = col;
      }
    }

    oceanCtx.putImageData(oceanImgData, 0, 0);
    ctx.drawImage(
      this.oceanCanvas,
      oceanOriginX - camLeft,
      oceanOriginY - camTop,
      w * 2,
      h * 2
    );
  }
}
