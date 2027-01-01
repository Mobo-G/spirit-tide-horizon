import { DEFAULT_BIOME, type Phase1BiomeDef } from '../data/biomes';
import { SpriteProcessor } from './SpriteProcessor';

export const Y_SCALE = 0.78;
export const TILE_SIZE = 64;
export const BAKE_WIDTH = 1792;
export const BAKE_HEIGHT = 1248;
export const BAKE_HALF_W = BAKE_WIDTH / 2; // 896
export const BAKE_HALF_H = BAKE_HEIGHT / 2; // 624

export const HUB_CENTER = { x: -140, y: 20, radius: 160, plazaRadius: 92 } as const;
export const HERO_SPAWN = { x: -140, y: 68 } as const;
export const BOSS_CLEARING = {
  x: DEFAULT_BIOME.bossArenaCenter.x,
  y: DEFAULT_BIOME.bossArenaCenter.y,
  radius: DEFAULT_BIOME.bossArenaRadius,
} as const;

export const DOCK_RECT = {
  minX: -172,
  maxX: -108,
  minY: 500,
  maxY: 720,
} as const;

export type WorldPropKind = 'tree' | 'foliage' | 'campfire' | 'lantern' | 'obelisk';

export interface WorldProp {
  id: string;
  kind: WorldPropKind;
  x: number;
  y: number;
  /** Solid collision radius in world px (0 for non-blocking foliage) */
  radius: number;
  sheetKey: string;
  row: number;
  col: number;
  animated: boolean;
  animFps: number;
  /** Optional explicit frame list for animated props (e.g. obelisk pulsing cols [2,3]) */
  animCols?: number[];
  phase: number;
  /** Optional sway speed multiplier (0.9..1.15 for oak trees) */
  speedMult?: number;
  /** Mirror horizontally around grounded anchor (east plaza lanterns face inward) */
  flipX?: boolean;
  /** Target drawn height in virtual px */
  drawHeight: number;
  /** Optional target drawn width in virtual px (overrides drawHeight aspect when set) */
  drawWidth?: number;
}

interface ShorePoint {
  angle: number;
  wx: number;
  wy: number;
  nx: number;
  ny: number;
  waveOffset: number;
  skipped: boolean;
}

interface DockPilingPoint {
  wx: number;
  py: number;
}

interface CausticPoint {
  wx: number;
  wy: number;
  phase: number;
  wide: boolean;
}

const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

function posMod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/**
 * Mirror-wrapped coordinate in [0, size-1] so sampled patches tile with ZERO visible grid seams
 * while staying 100% pixel-sharp.
 */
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

function isInsideDockRect(x: number, y: number, pad = 0): boolean {
  return (
    x >= DOCK_RECT.minX - pad &&
    x <= DOCK_RECT.maxX + pad &&
    y >= DOCK_RECT.minY - pad &&
    y <= DOCK_RECT.maxY + pad
  );
}

/**
 * Gently curved south path center X connecting Hub Plaza (-140, 20) to Dock entrance (-140, 504).
 */
function getSouthPathCenterX(wy: number): number {
  const t = Math.max(0, Math.min(1, (wy - HUB_CENTER.y) / (DOCK_RECT.minY - HUB_CENTER.y)));
  return HUB_CENTER.x + Math.sin(t * Math.PI * 1.35) * 20 * Math.sin(t * Math.PI);
}

function getSouthPathHalfWidth(): number {
  return 21; // 42 px wide stone path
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
  fallbackRgb: [number, number, number],
  transform?: (r: number, g: number, b: number) => [number, number, number]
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
      let r = src.data[si];
      let g = src.data[si + 1];
      let b = src.data[si + 2];
      if (transform) {
        [r, g, b] = transform(r, g, b);
      }
      data[di] = r;
      data[di + 1] = g;
      data[di + 2] = b;
      data[di + 3] = 255;
    }
  }
  return { w: sw, h: sh, data };
}

export class SdfWorld {
  public readonly biome: Phase1BiomeDef;
  public readonly dockRect = DOCK_RECT;
  public readonly props: WorldProp[] = [];
  public readonly solidProps: WorldProp[] = [];

  private readonly bakedCanvas: HTMLCanvasElement;
  private readonly bakedCtx: CanvasRenderingContext2D | null;
  private readonly deepOceanTile: HTMLCanvasElement;
  private readonly shoreContour: ShorePoint[] = [];
  private readonly dockPilings: DockPilingPoint[] = [];
  private readonly caustics: CausticPoint[] = [];
  private bakedFromReadySprites = false;
  private unsubscribeReady: (() => void) | null = null;

  constructor(biome: Phase1BiomeDef = DEFAULT_BIOME) {
    this.biome = biome;

    this.bakedCanvas = document.createElement('canvas');
    this.bakedCanvas.width = BAKE_WIDTH;
    this.bakedCanvas.height = BAKE_HEIGHT;
    this.bakedCtx = this.bakedCanvas.getContext('2d');

    this.deepOceanTile = document.createElement('canvas');
    this.deepOceanTile.width = 128;
    this.deepOceanTile.height = 128;

    this.populateProps();
    this.buildShoreContour();
    this.buildDockPilingPoints();
    this.buildCaustics();
    this.bakeIsland();

    // Automatically re-bake once real PNG sprite sheets finish loading
    this.unsubscribeReady = SpriteProcessor.onReady(() => {
      this.bakeIsland();
    });
  }

  public dispose(): void {
    this.unsubscribeReady?.();
    this.unsubscribeReady = null;
  }

  public isBakedWithRealSprites(): boolean {
    return this.bakedFromReadySprites;
  }

  /**
   * Analytical harmonic island SDF:
   *  D <= -0.14 : inland meadow grass
   *  -0.14..-0.11 : Bayer-dithered grass-to-sand rim
   *  -0.11..0.00 : golden beach sand (wet sand -0.022..0.00)
   *  0.00..0.022 : curved white sea-foam shoreline
   *  0.022..0.070 : shallow turquoise
   *  0.070..0.130 : reef cyan
   *  0.130..0.195 : mid cobalt
   *  > 0.195 : transparent over infinite deep ocean
   */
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
   * Guarded finite-difference outward SDF normal.
   */
  public sampleNormal(x: number, y: number): { nx: number; ny: number } {
    const eps = 2.0;
    const gx = this.sampleSdf(x + eps, y) - this.sampleSdf(x - eps, y);
    const gy = this.sampleSdf(x, y + eps) - this.sampleSdf(x, y - eps);
    const len = Math.max(Math.hypot(gx, gy), 1e-4);
    return { nx: gx / len, ny: gy / len };
  }

  public isWalkable(x: number, y: number): boolean {
    if (isInsideDockRect(x, y)) return true;
    return this.sampleSdf(x, y) <= 0.0;
  }

  /**
   * Swept shoreline sliding with walkable southern harbor dock override.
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

      const onDock = isInsideDockRect(cx, cy);
      const wasOnDock = isInsideDockRect(nxPos, nyPos);
      const d = this.sampleSdf(cx, cy);

      if (onDock || (wasOnDock && cy >= DOCK_RECT.minY - 8 && d > 0)) {
        if (cx < DOCK_RECT.minX + entityRadius) {
          cx = DOCK_RECT.minX + entityRadius;
        }
        if (cx > DOCK_RECT.maxX - entityRadius) {
          cx = DOCK_RECT.maxX - entityRadius;
        }
        if (cy > DOCK_RECT.maxY - entityRadius) {
          cy = DOCK_RECT.maxY - entityRadius;
        }
      } else if (d > 0) {
        const enteringDock =
          cx >= DOCK_RECT.minX &&
          cx <= DOCK_RECT.maxX &&
          cy >= DOCK_RECT.minY &&
          cy <= DOCK_RECT.maxY;
        if (!enteringDock) {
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
          if (dAfter > 0 && !isInsideDockRect(cx, cy)) {
            const n2 = this.sampleNormal(cx, cy);
            const push = Math.min(24, dAfter * this.biome.radius.ry * 1.15 + 1);
            cx -= n2.nx * push;
            cy -= n2.ny * push;
          }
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

  /**
   * Signed distance (px) to the circular Hub Cobblestone Plaza or curved south path.
   * Negative = inside stone, 0..2 = warm stone border rim.
   */
  private samplePlazaOrPathDist(wx: number, wy: number): number {
    const plazaDist = Math.hypot(wx - HUB_CENTER.x, wy - HUB_CENTER.y) - HUB_CENTER.plazaRadius;
    if (wy >= HUB_CENTER.y && wy <= DOCK_RECT.minY + 12) {
      const cx = getSouthPathCenterX(wy);
      const pathDist = Math.abs(wx - cx) - getSouthPathHalfWidth();
      return Math.min(plazaDist, pathDist);
    }
    return plazaDist;
  }

  private populateProps(): void {
    this.props.length = 0;
    this.solidProps.length = 0;

    // 1. Hub Campfire at (-140, 20), 38 vpx wide, 8 FPS, solid r = 14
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
      drawHeight: 38,
      drawWidth: 38,
    };
    this.props.push(campfire);
    this.solidProps.push(campfire);

    // 2. 4 Paper Lantern Posts evenly around the circular cobblestone plaza (48 vpx tall, solid r = 6)
    // East-side posts use flipX = true so all 4 lamps hang inward toward the campfire.
    const lanternAngles = [
      Math.PI * 0.25, // SE (east -> flipX: true)
      Math.PI * 0.75, // SW (west -> flipX: false)
      Math.PI * 1.25, // NW (west -> flipX: false)
      Math.PI * 1.75, // NE (east -> flipX: true)
    ];
    const lanternPhases = [0.0, 1.7, 3.3, 4.8];
    const lanternPendulum = [0, 1, 2, 3, 2, 1];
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
        animated: true,
        animFps: 4.5,
        animCols: lanternPendulum,
        phase: lanternPhases[idx],
        flipX: x > HUB_CENTER.x,
        drawHeight: 48,
      };
      this.props.push(lantern);
      this.solidProps.push(lantern);
    });

    // 3. Glowing Seal Obelisk (Row 3 Col 2/3, 66 vpx tall, solid r = 16) at NE Boss Clearing rim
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
      drawHeight: 66,
    };
    this.props.push(obelisk);
    this.solidProps.push(obelisk);

    // 4. ~28 swaying 4-frame Sunmeadow Oak trees (84-94 vpx tall, solid trunk r = 10)
    const rng = createMulberry32(0x51a72027);
    let treeCount = 0;
    let attempts = 0;
    const targetTrees = 28;

    while (treeCount < targetTrees && attempts < 1800) {
      attempts++;
      const x = (rng() * 2 - 1) * (this.biome.radius.rx * 0.9);
      const y = (rng() * 2 - 1) * (this.biome.radius.ry * 0.88);
      const d = this.sampleSdf(x, y);
      if (d > -0.22) continue;
      if (Math.hypot(x - HUB_CENTER.x, y - HUB_CENTER.y) < HUB_CENTER.radius) continue;
      if (Math.hypot(x - BOSS_CLEARING.x, y - BOSS_CLEARING.y) < BOSS_CLEARING.radius) continue;
      if (this.samplePlazaOrPathDist(x, y) < 38) continue;
      if (isInsideDockRect(x, y, 48)) continue;

      let tooClose = false;
      for (const existing of this.solidProps) {
        if (Math.hypot(x - existing.x, y - existing.y) < 82) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const tree: WorldProp = {
        id: `oak_${treeCount}`,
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
        drawHeight: 84 + Math.round(rng() * 10), // 84-94 vpx
      };
      this.props.push(tree);
      this.solidProps.push(tree);
      treeCount++;
    }

    // 5. Strict biome-correct non-blocking foliage (16-24 vpx)
    // Inland meadow: Rows 0 (grass tufts), 1 (wildflowers), 2 (mushrooms/mossy stones/logs)
    let inlandCount = 0;
    attempts = 0;
    while (inlandCount < 42 && attempts < 1800) {
      attempts++;
      const x = (rng() * 2 - 1) * (this.biome.radius.rx * 0.88);
      const y = (rng() * 2 - 1) * (this.biome.radius.ry * 0.88);
      const d = this.sampleSdf(x, y);
      if (d >= -0.18) continue; // Strictly inland grass
      if (this.samplePlazaOrPathDist(x, y) < 16) continue;
      if (isInsideDockRect(x, y, 24)) continue;

      const row = Math.floor(rng() * 3); // 0, 1, or 2 ONLY
      const col = Math.floor(rng() * 4);
      this.props.push({
        id: `foliage_meadow_${inlandCount}`,
        kind: 'foliage',
        x: Math.round(x),
        y: Math.round(y),
        radius: 0,
        sheetKey: 'props_foliage_herbs',
        row,
        col,
        animated: false,
        animFps: 0,
        phase: 0,
        drawHeight: 16 + Math.round(rng() * 8), // 16-24 vpx
      });
      inlandCount++;
    }

    // Beach sand: ONLY Row 3 (seashells, pink starfish, smooth pebbles, driftwood)
    let beachCount = 0;
    attempts = 0;
    while (beachCount < 22 && attempts < 2000) {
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
      if (d <= -0.10 || d >= -0.015) continue; // Strictly beach sand band
      if (isInsideDockRect(x, y, 20)) continue;

      const col = Math.floor(rng() * 4);
      this.props.push({
        id: `foliage_beach_${beachCount}`,
        kind: 'foliage',
        x: Math.round(x),
        y: Math.round(y),
        radius: 0,
        sheetKey: 'props_foliage_herbs',
        row: 3, // Beach Row 3 ONLY
        col,
        animated: false,
        animFps: 0,
        phase: 0,
        drawHeight: 16 + Math.round(rng() * 6), // 16-22 vpx
      });
      beachCount++;
    }
  }

  /**
   * Pre-computes 180 evenly spaced shoreline contour points where sampleSdf(wx, wy) ~= 0,
   * paired with outward unit normals and smooth wave offsets (skipping dockRect).
   */
  private buildShoreContour(): void {
    this.shoreContour.length = 0;
    const count = 180;
    const cx = this.biome.center.x;
    const cy = this.biome.center.y;
    const rx = this.biome.radius.rx;
    const ry = this.biome.radius.ry;

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      // Binary search exact zero crossing of sampleSdf along this ray
      let lo = 0.80;
      let hi = 1.25;
      for (let iter = 0; iter < 14; iter++) {
        const mid = (lo + hi) * 0.5;
        const d = this.sampleSdf(cx + cosA * rx * mid, cy + sinA * ry * mid);
        if (d < 0) lo = mid;
        else hi = mid;
      }
      const s = (lo + hi) * 0.5;
      const wx = cx + cosA * rx * s;
      const wy = cy + sinA * ry * s;
      const n = this.sampleNormal(wx, wy);
      const skipped = isInsideDockRect(wx, wy, 4);
      const waveOffset = Math.sin(angle * 2.0) * 0.12 + Math.cos(angle * 5.0) * 0.06;

      this.shoreContour.push({
        angle,
        wx,
        wy,
        nx: n.nx,
        ny: n.ny,
        waveOffset,
        skipped,
      });
    }
  }

  /**
   * Stores the exact water-line base coordinates for the 6 southern wooden dock pilings.
   */
  private buildDockPilingPoints(): void {
    this.dockPilings.length = 0;
    const minX = Math.round(DOCK_RECT.minX + BAKE_HALF_W);
    const maxX = Math.round(DOCK_RECT.maxX + BAKE_HALF_W);
    const minY = Math.round(DOCK_RECT.minY * Y_SCALE + BAKE_HALF_H);
    const maxY = Math.round(DOCK_RECT.maxY * Y_SCALE + BAKE_HALF_H);
    const height = maxY - minY;
    const pilingYs = [
      minY + Math.round(height * 0.25),
      minY + Math.round(height * 0.62),
      maxY,
    ];
    for (const py of pilingYs) {
      for (const px of [minX + 2, maxX - 8]) {
        this.dockPilings.push({
          wx: px + 3 - BAKE_HALF_W,
          py: py + 13 - BAKE_HALF_H,
        });
      }
    }
  }

  /**
   * Generates deterministic caustic/sun sparkle anchors strictly inside 0.02 < D < 0.14
   * (~220 around the perimeter so ~28 are visible in any coastal viewport frame).
   */
  private buildCaustics(): void {
    this.caustics.length = 0;
    const rng = createMulberry32(0xca571c51);
    const total = 220;
    const cx = this.biome.center.x;
    const cy = this.biome.center.y;
    const rx = this.biome.radius.rx;
    const ry = this.biome.radius.ry;

    for (let i = 0; i < total; i++) {
      const angle = (i / total) * Math.PI * 2 + (rng() - 0.5) * 0.04;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      let mod = 0;
      for (const h of this.biome.harmonics) {
        mod += Math.sin(angle * h.freq + h.phase) * h.amp;
      }
      const dTarget = 0.024 + rng() * 0.112; // Strictly within 0.02 < D < 0.14
      const s = 1 + mod + dTarget;
      const wx = cx + cosA * rx * s;
      const wy = cy + sinA * ry * s;
      const dCheck = this.sampleSdf(wx, wy);
      if (dCheck <= 0.02 || dCheck >= 0.14) continue;
      if (isInsideDockRect(wx, wy, 4)) continue;

      this.caustics.push({
        wx,
        wy,
        phase: rng() * Math.PI * 2,
        wide: rng() > 0.45,
      });
    }
  }

  /**
   * Builds a 128x128 mirror-seamless deep ocean repeating tile from ocean_water_tiles (r0,c0)
   * so scrolling across infinite open water shows zero grid seams.
   */
  private buildSeamlessDeepOceanTile(deepPatch: TexturePatch): void {
    const ctx = this.deepOceanTile.getContext('2d');
    if (!ctx) return;
    const out = ctx.createImageData(128, 128);
    for (let y = 0; y < 128; y++) {
      const sy = mirrorCoord(y, deepPatch.h);
      for (let x = 0; x < 128; x++) {
        const sx = mirrorCoord(x, deepPatch.w);
        const si = (sy * deepPatch.w + sx) * 4;
        const di = (y * 128 + x) * 4;
        out.data[di] = deepPatch.data[si];
        out.data[di + 1] = deepPatch.data[si + 1];
        out.data[di + 2] = deepPatch.data[si + 2];
        out.data[di + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
  }

  /**
   * Smooth continuous SDF bake in 2x2 pixel blocks onto a single 1792x1248 transparent canvas.
   * Zero discrete tile-stamping, zero floating ocean sand squares, zero 32px grid seams.
   */
  public bakeIsland(): void {
    const ctx = this.bakedCtx;
    if (!ctx) return;

    const oceanSheet = SpriteProcessor.getSheet('ocean_water_tiles');
    const islandSheet = SpriteProcessor.getSheet('tiles_island1_sunmeadow');
    this.bakedFromReadySprites = Boolean(
      oceanSheet && !oceanSheet.isFallback && islandSheet && !islandSheet.isFallback
    );

    // Extract seamless texture patches from loaded sheets
    const grass = cropPatch(
      SpriteProcessor.getCellImageData('tiles_island1_sunmeadow', 0, 0),
      0,
      0,
      64,
      64,
      [110, 154, 58]
    );
    // Inner 48x48 cobblestone crop (zero green border edges)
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
    const deepWater = cropPatch(
      SpriteProcessor.getCellImageData('ocean_water_tiles', 0, 0),
      0,
      0,
      64,
      64,
      [22, 48, 82]
    );
    const midWater = cropPatch(
      SpriteProcessor.getCellImageData('ocean_water_tiles', 0, 1),
      0,
      0,
      64,
      64,
      [32, 92, 148]
    );
    const reefWater = cropPatch(
      SpriteProcessor.getCellImageData('ocean_water_tiles', 0, 2),
      0,
      0,
      64,
      64,
      [42, 158, 178]
    );
    // Shallow turquoise: gently cool overly warm sandy corners into clear turquoise
    const shallowWater = cropPatch(
      SpriteProcessor.getCellImageData('ocean_water_tiles', 0, 3),
      0,
      0,
      64,
      64,
      [110, 208, 206],
      (r, g, b) => {
        if (r > g * 0.85) {
          return [
            Math.round(r * 0.48 + 72 * 0.52),
            Math.round(g * 0.8 + 206 * 0.2),
            Math.round(b * 0.72 + 210 * 0.28),
          ];
        }
        return [r, g, b];
      }
    );

    this.buildSeamlessDeepOceanTile(deepWater);

    ctx.clearRect(0, 0, BAKE_WIDTH, BAKE_HEIGHT);
    const out = ctx.createImageData(BAKE_WIDTH, BAKE_HEIGHT);
    const buf = out.data;

    const sampleMirrored = (patch: TexturePatch, ix: number, iy: number): number => {
      const mx = mirrorCoord(ix, patch.w);
      const my = mirrorCoord(iy, patch.h);
      return (my * patch.w + mx) * 4;
    };

    // Bake in crisp 2x2 pixel blocks for <40ms continuous SDF rasterization
    for (let py = 0; py < BAKE_HEIGHT; py += 2) {
      const wy = (py - BAKE_HALF_H) / Y_SCALE;
      const iwy = Math.floor(wy);
      const bayerRow = BAYER_4X4[(py >> 1) & 3];

      for (let px = 0; px < BAKE_WIDTH; px += 2) {
        const wx = px - BAKE_HALF_W;
        const iwx = Math.floor(wx);

        // Quick reject outside max reef band
        const dRaw = this.sampleSdf(wx, wy);
        if (dRaw > 0.23) continue;

        const microNoise = 0.01 * Math.sin(wx * 0.055) * Math.cos(wy * 0.055);
        const D = dRaw + microNoise;
        if (D > 0.195) continue; // Leave transparent over infinite deep ocean

        const bayer = (bayerRow[(px >> 1) & 3] + 0.5) / 16;

        let r = 0;
        let g = 0;
        let b = 0;
        let a = 255;

        if (D <= -0.14) {
          // Check Circular Hub Cobblestone Plaza & curved south path first
          const pDist = this.samplePlazaOrPathDist(wx, wy);
          if (pDist <= 0) {
            const ci = sampleMirrored(cobble, iwx, iwy);
            r = cobble.data[ci];
            g = cobble.data[ci + 1];
            b = cobble.data[ci + 2];
          } else if (pDist <= 2.4) {
            // Crisp 2px warm stone border rim
            r = 212;
            g = 178;
            b = 128;
          } else if (pDist <= 4.0) {
            // Subtle warm edge shadow into grass
            const gi = sampleMirrored(grass, iwx, iwy);
            r = Math.round(grass.data[gi] * 0.78);
            g = Math.round(grass.data[gi + 1] * 0.78);
            b = Math.round(grass.data[gi + 2] * 0.78);
          } else {
            // Seamless meadow grass with subtle clover / wildflower flecks
            const gi = sampleMirrored(grass, iwx, iwy);
            r = grass.data[gi];
            g = grass.data[gi + 1];
            b = grass.data[gi + 2];
            const fleck = hash2i(px >> 2, py >> 2);
            if (fleck > 0.985) {
              // Tiny cream/gold meadow blossom
              r = 248;
              g = 232;
              b = 148;
            } else if (fleck > 0.962) {
              // Soft clover highlight
              r = Math.min(255, r + 18);
              g = Math.min(255, g + 22);
              b = Math.min(255, b + 6);
            }
          }
        } else if (D <= -0.11) {
          // Curved south path continues gracefully over the grass-to-sand rim to dock entrance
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
            const t = (D - -0.14) / 0.03; // 0 = grass, 1 = sand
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
        } else if (D <= 0.0) {
          // Curved path extends to dock entrance across beach sand
          const pDist = wy <= DOCK_RECT.minY + 12 ? this.samplePlazaOrPathDist(wx, wy) : 99;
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
            // Golden beach sand, slightly darkened when wet (-0.022 < D <= 0)
            const si = sampleMirrored(sand, iwx, iwy);
            const wet = D > -0.022 ? 0.84 : 1.0;
            r = Math.round(sand.data[si] * wet);
            g = Math.round(sand.data[si + 1] * (wet + (wet < 1 ? 0.02 : 0)));
            b = Math.round(sand.data[si + 2] * (wet + (wet < 1 ? 0.05 : 0)));
          }
        } else if (D <= 0.022) {
          // Crisp curved frothy white / pale-cyan sea-foam shoreline
          const foamT = D / 0.022;
          const froth = Math.sin(wx * 0.14 + wy * 0.11) * 0.18 + foamT;
          if (froth < 0.72) {
            r = 238;
            g = 251;
            b = 255; // #eefbff
          } else if (froth < bayer + 0.55) {
            r = 189;
            g = 238;
            b = 255; // #bdeeff
          } else {
            const wi = sampleMirrored(shallowWater, iwx, iwy);
            r = shallowWater.data[wi];
            g = shallowWater.data[wi + 1];
            b = shallowWater.data[wi + 2];
          }
        } else if (D <= 0.070) {
          // Shallow turquoise (Bayer dither into reef cyan near outer edge)
          const t = (D - 0.052) / 0.018;
          if (t > 0 && t >= bayer) {
            const wi = sampleMirrored(reefWater, iwx, iwy);
            r = reefWater.data[wi];
            g = reefWater.data[wi + 1];
            b = reefWater.data[wi + 2];
          } else {
            const wi = sampleMirrored(shallowWater, iwx, iwy);
            r = shallowWater.data[wi];
            g = shallowWater.data[wi + 1];
            b = shallowWater.data[wi + 2];
          }
        } else if (D <= 0.130) {
          // Reef cyan (Bayer dither into mid cobalt near outer edge)
          const t = (D - 0.110) / 0.020;
          if (t > 0 && t >= bayer) {
            const wi = sampleMirrored(midWater, iwx, iwy);
            r = midWater.data[wi];
            g = midWater.data[wi + 1];
            b = midWater.data[wi + 2];
          } else {
            const wi = sampleMirrored(reefWater, iwx, iwy);
            r = reefWater.data[wi];
            g = reefWater.data[wi + 1];
            b = reefWater.data[wi + 2];
          }
        } else {
          // Mid cobalt (0.130 < D <= 0.195), Bayer dither out to transparent over infinite deep navy
          const t = (D - 0.172) / 0.023;
          if (t > 0 && t >= bayer) {
            a = 0;
          } else {
            const wi = sampleMirrored(midWater, iwx, iwy);
            r = midWater.data[wi];
            g = midWater.data[wi + 1];
            b = midWater.data[wi + 2];
          }
        }

        if (a === 0) continue;

        // Stamp crisp 2x2 pixel block
        for (let dy = 0; dy < 2; dy++) {
          const rowBase = (py + dy) * BAKE_WIDTH;
          for (let dx = 0; dx < 2; dx++) {
            const di = (rowBase + px + dx) * 4;
            buf[di] = r;
            buf[di + 1] = g;
            buf[di + 2] = b;
            buf[di + 3] = a;
          }
        }
      }
    }

    ctx.putImageData(out, 0, 0);

    // Paint upgraded Wooden Harbor Dock cleanly over shore/water
    this.bakeHarborDock(ctx);
  }

  /**
   * Upgraded Southern Wooden Harbor Dock using ONLY clean vertical wood plank slices
   * from tiles_island1_sunmeadow (r3, c1), dark-brown wooden side rails, and 6 vertical
   * support pilings extending 14 px downward into shallow turquoise water with cyan foam ripples.
   */
  private bakeHarborDock(ctx: CanvasRenderingContext2D): void {
    const minX = Math.round(DOCK_RECT.minX + BAKE_HALF_W);
    const maxX = Math.round(DOCK_RECT.maxX + BAKE_HALF_W);
    const minY = Math.round(DOCK_RECT.minY * Y_SCALE + BAKE_HALF_H);
    const maxY = Math.round(DOCK_RECT.maxY * Y_SCALE + BAKE_HALF_H);
    const width = maxX - minX;
    const height = maxY - minY;

    // Crop clean vertical plank slice (skip sandy top edge y:0..3 & dark bottom edge y:60..63)
    const plankData = cropPatch(
      SpriteProcessor.getCellImageData('tiles_island1_sunmeadow', 1, 3),
      2,
      4,
      60,
      54,
      [176, 128, 76]
    );
    const plankCanvas = document.createElement('canvas');
    plankCanvas.width = plankData.w;
    plankCanvas.height = plankData.h;
    const pctx = plankCanvas.getContext('2d');
    if (pctx) {
      pctx.putImageData(new ImageData(plankData.data, plankData.w, plankData.h), 0, 0);
    }

    // 1. Soft water drop shadow beneath the pier deck
    ctx.fillStyle = 'rgba(7, 24, 42, 0.36)';
    ctx.fillRect(minX + 3, minY + 6, width, height + 10);

    // 2. 6 vertical wooden support pilings extending 14px downward into shallow turquoise water
    const pilingYs = [
      minY + Math.round(height * 0.25),
      minY + Math.round(height * 0.62),
      maxY,
    ];
    for (const py of pilingYs) {
      for (const px of [minX + 2, maxX - 8]) {
        // Subtle cyan water-foam ripple ring at piling base
        const baseY = py + 13;
        ctx.fillStyle = 'rgba(189, 238, 255, 0.65)';
        ctx.fillRect(px - 3, baseY - 1, 12, 3);
        ctx.fillStyle = 'rgba(238, 251, 255, 0.85)';
        ctx.fillRect(px - 2, baseY, 10, 1);

        // Wooden post body + shaded right side
        ctx.fillStyle = '#5c381f';
        ctx.fillRect(px, py - 2, 6, 16);
        ctx.fillStyle = '#8b5934';
        ctx.fillRect(px + 1, py - 2, 2, 15);
        ctx.fillStyle = '#3b2313';
        ctx.fillRect(px + 4, py - 2, 2, 16);
      }
    }

    // 3. Clean vertical plank deck fill
    ctx.imageSmoothingEnabled = false;
    const tileH = 54;
    for (let y = minY; y < maxY; y += tileH) {
      const h = Math.min(tileH, maxY - y);
      ctx.drawImage(plankCanvas, 0, 0, plankCanvas.width, h, minX, y, width, h);
    }

    // Subtle crisp horizontal plank seam accents every 10 px
    ctx.fillStyle = 'rgba(58, 34, 18, 0.32)';
    for (let y = minY + 10; y < maxY; y += 10) {
      ctx.fillRect(minX + 2, y, width - 4, 1);
    }

    // 4. Crisp dark-brown wooden side rails & pier-head beam trim
    ctx.fillStyle = '#472a16';
    ctx.fillRect(minX, minY, 4, height);
    ctx.fillRect(maxX - 4, minY, 4, height);
    ctx.fillRect(minX, maxY - 4, width, 4);

    // Warm sunlit rail top highlight
    ctx.fillStyle = '#8f5f38';
    ctx.fillRect(minX + 1, minY, 1, height - 4);
    ctx.fillRect(maxX - 3, minY, 1, height - 4);
    ctx.fillRect(minX + 1, maxY - 3, width - 2, 1);

    // Corner bollards along dock rails
    for (const py of pilingYs) {
      for (const px of [minX, maxX - 6]) {
        ctx.fillStyle = '#3b2313';
        ctx.fillRect(px, py - 4, 6, 6);
        ctx.fillStyle = '#b47f52';
        ctx.fillRect(px + 1, py - 3, 4, 3);
      }
    }
  }

  /**
   * Renders the drifting infinite seamless deep ocean + 1:1 pre-baked SDF island +
   * rolling 2-cycle shoreline surf arcs + expanding dock piling ripples + shallow caustics.
   */
  public renderGroundAndOcean(
    ctx: CanvasRenderingContext2D,
    camX: number,
    camY: number,
    viewW: number,
    viewH: number,
    timeSec: number
  ): void {
    const camLeft = Math.floor(camX - viewW / 2);
    const camTop = Math.floor(camY * Y_SCALE - viewH / 2);

    // 1. Drifting Infinite Seamless Deep Ocean (integer pixel offsets)
    const scrollX = Math.floor(timeSec * 5);
    const scrollY = Math.floor(timeSec * 2.5);
    const offsetX = -posMod(camLeft - scrollX, 128);
    const offsetY = -posMod(camTop - scrollY, 128);
    for (let py = offsetY; py < viewH + 128; py += 128) {
      for (let px = offsetX; px < viewW + 128; px += 128) {
        ctx.drawImage(this.deepOceanTile, px, py);
      }
    }

    // 2. Blit pre-baked island at exact 1:1 integer pixels (zero scroll shimmer)
    const islandDestX = -camLeft - BAKE_HALF_W;
    const islandDestY = -camTop - BAKE_HALF_H;
    ctx.drawImage(this.bakedCanvas, islandDestX, islandDestY);

    // 3. Rolling Curved Surf Waves (2 staggered inward wave cycles per shore segment)
    const count = this.shoreContour.length;
    for (let i = 0; i < count; i++) {
      const seg = this.shoreContour[i];
      if (seg.skipped) continue;

      const baseSx = seg.wx - camLeft;
      const baseSy = seg.wy * Y_SCALE - camTop;
      if (baseSx < -56 || baseSx > viewW + 56 || baseSy < -56 || baseSy > viewH + 56) {
        continue;
      }

      const next = this.shoreContour[(i + 1) % count];
      const useNext = !next.skipped;
      const dxSeg = useNext ? next.wx - seg.wx : -seg.ny * 18;
      const dySeg = useNext ? next.wy - seg.wy : seg.nx * 18;
      const segLen = Math.hypot(dxSeg, dySeg);
      const steps = Math.max(6, Math.ceil(segLen / 3));

      const phase1 = posMod(timeSec * 0.42 + seg.waveOffset, 1);
      const phase2 = (phase1 + 0.5) % 1;

      for (let k = 0; k < 2; k++) {
        const phase = k === 0 ? phase1 : phase2;
        if (phase < 0.15 || phase > 0.85) continue;

        const u = (phase - 0.15) / 0.70; // 0 -> 1
        // Slide inward from +22 px outward along normal to -4 px onto wet sand
        const dist = 22 - u * 26;
        // Peak opacity right at the wet beach line (u ~= 0.76), fading cleanly as it recedes
        const peakU = 0.76;
        const alpha =
          u < peakU
            ? Math.sin((u / peakU) * Math.PI * 0.5) * 0.9
            : Math.max(0, (1 - (u - peakU) / (1 - peakU)) * 0.9);
        if (alpha <= 0.04) continue;

        // Crisp 1px trailing band (#9be8f5) offset outward behind the crest
        ctx.fillStyle = `rgba(155, 232, 245, ${(alpha * 0.78).toFixed(2)})`;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const wx = useNext ? seg.wx + dxSeg * t : seg.wx + dxSeg * (t - 0.5);
          const wy = useNext ? seg.wy + dySeg * t : seg.wy + dySeg * (t - 0.5);
          const nx = useNext ? seg.nx + (next.nx - seg.nx) * t : seg.nx;
          const ny = useNext ? seg.ny + (next.ny - seg.ny) * t : seg.ny;
          const nLen = Math.max(Math.hypot(nx, ny), 1e-4);
          const unx = nx / nLen;
          const uny = ny / nLen;
          const wobble = Math.sin(t * Math.PI + seg.angle * 3 + timeSec * 1.4) * 1.4;
          const trailDist = dist + 2.5 + wobble;
          const sx = Math.round(wx + unx * trailDist - camLeft);
          const sy = Math.round((wy + uny * trailDist) * Y_SCALE - camTop);
          ctx.fillRect(sx, sy, 2, 1);
        }

        // Crisp 2px crest (#f0fdff)
        ctx.fillStyle = `rgba(240, 253, 255, ${alpha.toFixed(2)})`;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const wx = useNext ? seg.wx + dxSeg * t : seg.wx + dxSeg * (t - 0.5);
          const wy = useNext ? seg.wy + dySeg * t : seg.wy + dySeg * (t - 0.5);
          const nx = useNext ? seg.nx + (next.nx - seg.nx) * t : seg.nx;
          const ny = useNext ? seg.ny + (next.ny - seg.ny) * t : seg.ny;
          const nLen = Math.max(Math.hypot(nx, ny), 1e-4);
          const unx = nx / nLen;
          const uny = ny / nLen;
          const wobble = Math.sin(t * Math.PI + seg.angle * 3 + timeSec * 1.4) * 1.4;
          const crestDist = dist + wobble;
          const sx = Math.round(wx + unx * crestDist - camLeft);
          const sy = Math.round((wy + uny * crestDist) * Y_SCALE - camTop);
          ctx.fillRect(sx, sy, 2, 2);
        }
      }
    }

    // 4. Expanding pixel water rings around the 6 southern wooden dock piling bases
    for (let i = 0; i < this.dockPilings.length; i++) {
      const piling = this.dockPilings[i];
      const sxCenter = piling.wx - camLeft;
      const syCenter = piling.py - camTop;
      if (sxCenter < -24 || sxCenter > viewW + 24 || syCenter < -24 || syCenter > viewH + 24) {
        continue;
      }

      const pPhase = (timeSec * 0.55 + i * 0.21) % 1;
      const rx = 4 + pPhase * 9;
      const ry = 2 + pPhase * 4;
      const alpha = (1 - pPhase) * 0.65;
      const dots = 14;
      for (let d = 0; d < dots; d++) {
        const ang = (d / dots) * Math.PI * 2;
        const px = Math.round(sxCenter + Math.cos(ang) * rx);
        const py = Math.round(syCenter + Math.sin(ang) * ry);
        ctx.fillStyle =
          Math.sin(ang) > 0
            ? `rgba(240, 253, 255, ${alpha.toFixed(2)})`
            : `rgba(155, 232, 245, ${(alpha * 0.8).toFixed(2)})`;
        ctx.fillRect(px, py, 2, 1);
      }
    }

    // 5. Shallow water caustics & sun sparkles strictly inside 0.02 < D < 0.14
    let renderedCaustics = 0;
    for (let i = 0; i < this.caustics.length && renderedCaustics < 34; i++) {
      const pt = this.caustics[i];
      const sx = Math.round(pt.wx - camLeft);
      const sy = Math.round(pt.wy * Y_SCALE - camTop);
      if (sx < -6 || sx > viewW + 6 || sy < -6 || sy > viewH + 6) continue;
      renderedCaustics++;

      const h =
        Math.sin(timeSec * 2.1 + pt.wx * 0.041 + pt.phase) * 0.45 +
        Math.sin(timeSec * 3.3 - pt.wy * 0.053 + pt.phase * 1.4) * 0.35 +
        Math.sin(timeSec * 1.5 + (pt.wx + pt.wy) * 0.029) * 0.2;
      if (h > 0.22) {
        const alpha = Math.min(0.95, ((h - 0.22) / 0.78) * 1.15);
        ctx.fillStyle =
          h > 0.58
            ? `rgba(240, 253, 255, ${alpha.toFixed(2)})`
            : `rgba(164, 242, 255, ${(alpha * 0.88).toFixed(2)})`;
        if (pt.wide) {
          ctx.fillRect(sx - 1, sy, 3, 1);
          if (h > 0.65) ctx.fillRect(sx, sy - 1, 1, 1);
        } else {
          ctx.fillRect(sx, sy, 2, 2);
        }
      }
    }
  }
}
