import { DEFAULT_BIOME, type Phase1BiomeDef } from '../data/biomes';
import { SpriteProcessor } from './SpriteProcessor';

export const Y_SCALE = 0.78;
export const TILE_SIZE = 64;
export const BAKE_WIDTH = 1792;
export const BAKE_HEIGHT = 1248;
export const BAKE_HALF_W = BAKE_WIDTH / 2; // 896
export const BAKE_HALF_H = BAKE_HEIGHT / 2; // 624

export const HUB_CENTER = { x: -120, y: 220, radius: 160, plazaRadius: 88 } as const;
export const HERO_SPAWN = { x: -120, y: 266 } as const;
export const BOSS_CLEARING = {
  x: DEFAULT_BIOME.bossArenaCenter.x,
  y: DEFAULT_BIOME.bossArenaCenter.y,
  radius: DEFAULT_BIOME.bossArenaRadius,
} as const;

export const SHALLOW_WADE_MAX_D = 0.082;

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
  wy: number;
  py: number;
  phase: number;
}

interface OceanFoamPuff {
  wx: number;
  wy: number;
  flipX: boolean;
  phase: number;
}

interface OceanWhitecap {
  baseX: number;
  baseY: number;
  phase: number;
  speed: number;
  driftX: number;
}

interface OceanCaustic {
  wx: number;
  wy: number;
  phase: number;
  driftAmp: number;
}

interface OceanSparkle {
  wx: number;
  wy: number;
  phase: number;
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
  public readonly shoreYAtDock: number;
  public readonly dockRect: DockRect;
  public readonly props: WorldProp[] = [];
  public readonly solidProps: WorldProp[] = [];

  private readonly bakedCanvas: HTMLCanvasElement;
  private readonly bakedCtx: CanvasRenderingContext2D | null;
  private readonly deepOceanTile: HTMLCanvasElement;
  private readonly shoreContour: ShorePoint[] = [];
  private readonly dockPilings: DockPilingPoint[] = [];
  private readonly foamPuffs: OceanFoamPuff[] = [];
  private readonly whitecaps: OceanWhitecap[] = [];
  private readonly caustics: OceanCaustic[] = [];
  private readonly sparkles: OceanSparkle[] = [];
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
    this.buildOceanAnimations();
    this.bakeIsland();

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
   * Swept collision with walkable southern harbor dock override and shallow-water wading.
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
        // Gentle rail bounds past shoreline so hero walks cleanly to the pier head
        if (d > SHALLOW_WADE_MAX_D * 0.5) {
          if (cx < this.dockRect.minX + entityRadius) {
            cx = this.dockRect.minX + entityRadius;
          }
          if (cx > this.dockRect.maxX - entityRadius) {
            cx = this.dockRect.maxX - entityRadius;
          }
          if (cy > this.dockRect.maxY - entityRadius) {
            cy = this.dockRect.maxY - entityRadius;
          }
        }
      } else if (wasOnDock && d > SHALLOW_WADE_MAX_D) {
        // Keep player inside dock bounds at the deep pier head
        if (cx < this.dockRect.minX + entityRadius) {
          cx = this.dockRect.minX + entityRadius;
        }
        if (cx > this.dockRect.maxX - entityRadius) {
          cx = this.dockRect.maxX - entityRadius;
        }
        if (cy > this.dockRect.maxY - entityRadius) {
          cy = this.dockRect.maxY - entityRadius;
        }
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
          const push = Math.min(24, (dAfter - SHALLOW_WADE_MAX_D) * this.biome.radius.ry * 1.15 + 1);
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

  /**
   * Curved south path center X connecting Hub Plaza (-120, 220) to Dock entrance (-120, dockRect.minY).
   */
  private getSouthPathCenterX(wy: number): number {
    const endY = Math.max(HUB_CENTER.y + 10, this.dockRect.minY + 4);
    const t = Math.max(0, Math.min(1, (wy - HUB_CENTER.y) / (endY - HUB_CENTER.y)));
    return HUB_CENTER.x + Math.sin(t * Math.PI * 1.25) * 18 * Math.sin(t * Math.PI);
  }

  /**
   * Organic circular Hub Cobblestone Plaza perimeter: r = 88 + 5*sin(3*a) + 3*cos(5*a)
   * merged smoothly with a gently curved 40px-wide stone path south to the dock.
   */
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

    // 2. 4 Paper Lantern Posts around cobblestone plaza (46 vpx tall, flipX on east side)
    const lanternAngles = [
      Math.PI * 0.25, // SE (east -> flipX: true)
      Math.PI * 0.75, // SW (west -> flipX: false)
      Math.PI * 1.25, // NW (west -> flipX: false)
      Math.PI * 1.75, // NE (east -> flipX: true)
    ];
    const lanternPhases = [0.0, 1.7, 3.3, 4.8];
    const lanternPendulum = [0, 1, 2, 3, 2, 1];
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
        animated: true,
        animFps: 4.5,
        animCols: lanternPendulum,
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

    // 4. ~28 root-locked Oak trees (Col 0 Row 0 ONLY, 86-92 vpx tall, solid trunk r = 10)
    const rng = createMulberry32(0x51a72027);
    const trees: WorldProp[] = [];
    let attempts = 0;
    const targetTrees = 28;

    while (trees.length < targetTrees && attempts < 1800) {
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
        drawHeight: 86 + Math.round(rng() * 6), // 86-92 vpx
      };
      this.props.push(tree);
      this.solidProps.push(tree);
      trees.push(tree);
    }

    // 5. Clustered set-dressing foliage (~70% grouped around oak roots, lanterns, plaza rim)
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

    // 5a. Grass tufts & wildflowers overlapping the organic cobblestone plaza rim (skip south path opening)
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + (rng() - 0.5) * 0.14;
      const organicR = HUB_CENTER.plazaRadius + 5 * Math.sin(3 * a) + 3 * Math.cos(5 * a);
      const px = HUB_CENTER.x + Math.cos(a) * (organicR + (rng() - 0.4) * 6);
      const py = HUB_CENTER.y + Math.sin(a) * (organicR + (rng() - 0.4) * 6);
      // Leave the south path lane clean
      if (py > HUB_CENTER.y + 40 && Math.abs(px - this.getSouthPathCenterX(py)) < 30) continue;
      if (this.sampleSdf(px, py) >= -0.15) continue;
      addInlandFoliage(px, py, inlandIdx++, rng() > 0.45 ? 0 : 1);
    }

    // 5b. Clusters tucked around oak tree roots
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

    // 5c. Small tufts near lantern post bases
    for (const lantern of lanterns) {
      const fx = lantern.x + (lantern.flipX ? 8 : -8);
      const fy = lantern.y + 4;
      addInlandFoliage(fx, fy, inlandIdx++, 0);
    }

    // 5d. Scattered meadow accents (~30% open meadow, keeping walking paths clean)
    let scattered = 0;
    attempts = 0;
    while (scattered < 18 && attempts < 1000) {
      attempts++;
      const x = (rng() * 2 - 1) * (this.biome.radius.rx * 0.86);
      const y = (rng() * 2 - 1) * (this.biome.radius.ry * 0.86);
      const d = this.sampleSdf(x, y);
      if (d >= -0.18) continue;
      if (this.samplePlazaOrPathDist(x, y) < 28) continue;
      if (this.isInsideDockRect(x, y, 28)) continue;
      addInlandFoliage(x, y, inlandIdx++, Math.floor(rng() * 3));
      scattered++;
    }

    // 5e. Beach sand ONLY Row 3 (seashells, starfish, pebbles, driftwood) strictly in -0.10 < D < -0.015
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

  /**
   * Pre-computes 140 evenly spaced shoreline points where sampleSdf ~= 0 (skipping dockRect).
   */
  private buildShoreContour(): void {
    this.shoreContour.length = 0;
    const count = 140;
    const cx = this.biome.center.x;
    const cy = this.biome.center.y;
    const rx = this.biome.radius.rx;
    const ry = this.biome.radius.ry;

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      let lo = 0.80;
      let hi = 1.25;
      for (let iter = 0; iter < 14; iter++) {
        const mid = (lo + hi) * 0.5;
        if (this.sampleSdf(cx + cosA * rx * mid, cy + sinA * ry * mid) < 0) lo = mid;
        else hi = mid;
      }
      const s = (lo + hi) * 0.5;
      const wx = cx + cosA * rx * s;
      const wy = cy + sinA * ry * s;
      const n = this.sampleNormal(wx, wy);

      this.shoreContour.push({
        angle,
        wx,
        wy,
        nx: n.nx,
        ny: n.ny,
        waveOffset: Math.sin(angle * 2.0) * 0.12 + Math.cos(angle * 5.0) * 0.06,
        skipped: this.isInsideDockRect(wx, wy, 4),
      });
    }
  }

  /**
   * Places the 6 wooden support pilings in pairs strictly in water at
   * shoreYAtDock + 18, + 54, and + 88.
   */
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
        this.dockPilings.push({
          wx,
          wy,
          py: Math.round(wy * Y_SCALE),
          phase: idx * 0.65,
        });
        idx++;
      }
    }
  }

  /**
   * Seeds all sprite-animated ocean layers:
   * - ~12 spaced breaking sea-foam puffs (Row 3, Cols 0-2)
   * - ~10 drifting open-ocean whitecaps (Row 0, Cols 0-3, D > 0.10, >= 140px apart)
   * - ~18 shallow water caustics (Row 1, Cols 0-3, 0.025 < D < 0.13)
   * - ~14 twinkling sun sparkles (Row 2, Cols 0-3, reef/mid water)
   */
  private buildOceanAnimations(): void {
    const rng = createMulberry32(0x0c3a4f09);

    // 1. ~12 spaced breaking sea-foam puffs around south/SE/SW/east/west beaches
    this.foamPuffs.length = 0;
    const puffIndices = [0, 12, 24, 38, 52, 66, 80, 94, 108, 122, 131, 45];
    for (let i = 0; i < puffIndices.length; i++) {
      const seg = this.shoreContour[puffIndices[i] % this.shoreContour.length];
      if (!seg || seg.skipped) continue;
      // Only south/SE/SW/east/west (skip very steep north back face)
      if (seg.ny < -0.78) continue;
      this.foamPuffs.push({
        wx: seg.wx + seg.nx * 5,
        wy: seg.wy + seg.ny * 5,
        flipX: seg.nx < -0.25,
        phase: rng() * 3.0,
      });
    }

    // 2. ~10 open-ocean rolling whitecaps (D > 0.10, spaced >= 140 px apart)
    this.whitecaps.length = 0;
    let attempts = 0;
    while (this.whitecaps.length < 10 && attempts < 1000) {
      attempts++;
      const angle = rng() * Math.PI * 2;
      const distExtra = 0.115 + rng() * 0.28;
      let mod = 0;
      for (const h of this.biome.harmonics) {
        mod += Math.sin(angle * h.freq + h.phase) * h.amp;
      }
      const s = 1 + mod + distExtra;
      const wx = Math.cos(angle) * this.biome.radius.rx * s;
      const wy = Math.sin(angle) * this.biome.radius.ry * s;
      if (this.sampleSdf(wx, wy) <= 0.10) continue;
      if (this.isInsideDockRect(wx, wy, 36)) continue;

      let tooClose = false;
      for (const existing of this.whitecaps) {
        if (Math.hypot(wx - existing.baseX, wy - existing.baseY) < 140) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      this.whitecaps.push({
        baseX: wx,
        baseY: wy,
        phase: rng() * 10,
        speed: 0.28 + rng() * 0.16,
        driftX: 12 + rng() * 14,
      });
    }

    // 3. ~18 shallow water caustic webs (0.025 < D < 0.13)
    this.caustics.length = 0;
    attempts = 0;
    while (this.caustics.length < 18 && attempts < 1000) {
      attempts++;
      const angle = (this.caustics.length / 18) * Math.PI * 2 + (rng() - 0.5) * 0.18;
      const dTarget = 0.032 + rng() * 0.092;
      let mod = 0;
      for (const h of this.biome.harmonics) {
        mod += Math.sin(angle * h.freq + h.phase) * h.amp;
      }
      const s = 1 + mod + dTarget;
      const wx = Math.cos(angle) * this.biome.radius.rx * s;
      const wy = Math.sin(angle) * this.biome.radius.ry * s;
      const d = this.sampleSdf(wx, wy);
      if (d <= 0.025 || d >= 0.13) continue;
      if (this.isInsideDockRect(wx, wy, 12)) continue;

      this.caustics.push({
        wx,
        wy,
        phase: rng() * Math.PI * 2,
        driftAmp: 3 + rng() * 3,
      });
    }

    // 4. ~14 twinkling sun sparkle clusters across reef/mid water
    this.sparkles.length = 0;
    attempts = 0;
    while (this.sparkles.length < 14 && attempts < 1000) {
      attempts++;
      const angle = (this.sparkles.length / 14) * Math.PI * 2 + (rng() - 0.5) * 0.24;
      const dTarget = 0.055 + rng() * 0.15;
      let mod = 0;
      for (const h of this.biome.harmonics) {
        mod += Math.sin(angle * h.freq + h.phase) * h.amp;
      }
      const s = 1 + mod + dTarget;
      const wx = Math.cos(angle) * this.biome.radius.rx * s;
      const wy = Math.sin(angle) * this.biome.radius.ry * s;
      if (this.sampleSdf(wx, wy) <= 0.045) continue;
      if (this.isInsideDockRect(wx, wy, 16)) continue;

      this.sparkles.push({
        wx,
        wy,
        phase: rng() * 6.28,
      });
    }
  }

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

  public bakeIsland(): void {
    const ctx = this.bakedCtx;
    if (!ctx) return;

    const oceanSheet = SpriteProcessor.getSheet('ocean_water_tiles');
    const islandSheet = SpriteProcessor.getSheet('tiles_island1_sunmeadow');
    this.bakedFromReadySprites = Boolean(
      oceanSheet && !oceanSheet.isFallback && islandSheet && !islandSheet.isFallback
    );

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

    for (let py = 0; py < BAKE_HEIGHT; py += 2) {
      const wy = (py - BAKE_HALF_H) / Y_SCALE;
      const iwy = Math.floor(wy);
      const bayerRow = BAYER_4X4[(py >> 1) & 3];

      for (let px = 0; px < BAKE_WIDTH; px += 2) {
        const wx = px - BAKE_HALF_W;
        const iwx = Math.floor(wx);

        const dRaw = this.sampleSdf(wx, wy);
        if (dRaw > 0.23) continue;

        const microNoise = 0.01 * Math.sin(wx * 0.055) * Math.cos(wy * 0.055);
        const D = dRaw + microNoise;
        if (D > 0.195) continue;

        const bayer = (bayerRow[(px >> 1) & 3] + 0.5) / 16;

        let r = 0;
        let g = 0;
        let b = 0;
        let a = 255;

        if (D <= -0.14) {
          const pDist = this.samplePlazaOrPathDist(wx, wy);
          if (pDist <= 0) {
            const ci = sampleMirrored(cobble, iwx, iwy);
            // Soft warm dirt wear along the curved stone path south of the plaza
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
            // Smooth multi-octave sunlit warm-green & deeper moss-green modulation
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
        } else if (D <= 0.0) {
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
            const si = sampleMirrored(sand, iwx, iwy);
            const wet = D > -0.022 ? 0.84 : 1.0;
            r = Math.round(sand.data[si] * wet);
            g = Math.round(sand.data[si + 1] * (wet + (wet < 1 ? 0.02 : 0)));
            b = Math.round(sand.data[si + 2] * (wet + (wet < 1 ? 0.05 : 0)));
          }
        } else if (D <= 0.022) {
          const foamT = D / 0.022;
          const froth = Math.sin(wx * 0.14 + wy * 0.11) * 0.18 + foamT;
          if (froth < 0.72) {
            r = 238;
            g = 251;
            b = 255;
          } else if (froth < bayer + 0.55) {
            r = 189;
            g = 238;
            b = 255;
          } else {
            const wi = sampleMirrored(shallowWater, iwx, iwy);
            r = shallowWater.data[wi];
            g = shallowWater.data[wi + 1];
            b = shallowWater.data[wi + 2];
          }
        } else if (D <= 0.070) {
          const t = (D - 0.052) / 0.018;
          const wi = sampleMirrored(t > 0 && t >= bayer ? reefWater : shallowWater, iwx, iwy);
          const src = t > 0 && t >= bayer ? reefWater : shallowWater;
          r = src.data[wi];
          g = src.data[wi + 1];
          b = src.data[wi + 2];
        } else if (D <= 0.130) {
          const t = (D - 0.110) / 0.020;
          const wi = sampleMirrored(t > 0 && t >= bayer ? midWater : reefWater, iwx, iwy);
          const src = t > 0 && t >= bayer ? midWater : reefWater;
          r = src.data[wi];
          g = src.data[wi + 1];
          b = src.data[wi + 2];
        } else {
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
    this.bakeHarborDock(ctx);
  }

  private bakeHarborDock(ctx: CanvasRenderingContext2D): void {
    const minX = Math.round(this.dockRect.minX + BAKE_HALF_W);
    const maxX = Math.round(this.dockRect.maxX + BAKE_HALF_W);
    const minY = Math.round(this.dockRect.minY * Y_SCALE + BAKE_HALF_H);
    const maxY = Math.round(this.dockRect.maxY * Y_SCALE + BAKE_HALF_H);
    const width = maxX - minX;
    const height = maxY - minY;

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

    // 1. Drop shadow under pier
    ctx.fillStyle = 'rgba(7, 24, 42, 0.36)';
    ctx.fillRect(minX + 3, minY + 6, width, height + 10);

    // 2. 6 vertical wooden support pilings strictly in water at shoreYAtDock + 18, + 54, + 88
    for (const piling of this.dockPilings) {
      const px = Math.round(piling.wx - 3 + BAKE_HALF_W);
      const py = Math.round(piling.py + BAKE_HALF_H);
      ctx.fillStyle = '#5c381f';
      ctx.fillRect(px, py - 14, 6, 18);
      ctx.fillStyle = '#8b5934';
      ctx.fillRect(px + 1, py - 14, 2, 17);
      ctx.fillStyle = '#3b2313';
      ctx.fillRect(px + 4, py - 14, 2, 18);
    }

    // 3. Vertical plank deck fill
    ctx.imageSmoothingEnabled = false;
    const tileH = 54;
    for (let y = minY; y < maxY; y += tileH) {
      const h = Math.min(tileH, maxY - y);
      ctx.drawImage(plankCanvas, 0, 0, plankCanvas.width, h, minX, y, width, h);
    }

    ctx.fillStyle = 'rgba(58, 34, 18, 0.32)';
    for (let y = minY + 10; y < maxY; y += 10) {
      ctx.fillRect(minX + 2, y, width - 4, 1);
    }

    // 4. Crisp side rails & pier-head beam trim
    ctx.fillStyle = '#472a16';
    ctx.fillRect(minX, minY, 4, height);
    ctx.fillRect(maxX - 4, minY, 4, height);
    ctx.fillRect(minX, maxY - 4, width, 4);

    ctx.fillStyle = '#8f5f38';
    ctx.fillRect(minX + 1, minY, 1, height - 4);
    ctx.fillRect(maxX - 3, minY, 1, height - 4);
    ctx.fillRect(minX + 1, maxY - 3, width - 2, 1);

    // Bollard caps along the 3 piling pairs
    for (const piling of this.dockPilings) {
      const px = Math.round(piling.wx - 3 + BAKE_HALF_W);
      const py = Math.round(piling.py + BAKE_HALF_H) - 16;
      ctx.fillStyle = '#3b2313';
      ctx.fillRect(px, py, 6, 6);
      ctx.fillStyle = '#b47f52';
      ctx.fillRect(px + 1, py + 1, 4, 3);
    }
  }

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

    // 1. Drifting Infinite Deep Ocean (integer pixel offsets)
    const scrollX = Math.floor(timeSec * 5);
    const scrollY = Math.floor(timeSec * 2.5);
    const offsetX = -posMod(camLeft - scrollX, 128);
    const offsetY = -posMod(camTop - scrollY, 128);
    for (let py = offsetY; py < viewH + 128; py += 128) {
      for (let px = offsetX; px < viewW + 128; px += 128) {
        ctx.drawImage(this.deepOceanTile, px, py);
      }
    }

    // 2. Blit pre-baked island at exact 1:1 integer pixels
    const islandDestX = -camLeft - BAKE_HALF_W;
    const islandDestY = -camTop - BAKE_HALF_H;
    ctx.drawImage(this.bakedCanvas, islandDestX, islandDestY);

    // 3. Shallow Water Caustics (ocean_surface_anim Row 1, Cols 0-3, ~38 vpx, 4.5 FPS, alpha 0.28)
    ctx.save();
    ctx.globalAlpha = 0.28;
    for (let i = 0; i < this.caustics.length; i++) {
      const c = this.caustics[i];
      const wx = c.wx + Math.sin(timeSec * 0.6 + c.phase) * c.driftAmp;
      const wy = c.wy + Math.cos(timeSec * 0.45 + c.phase) * (c.driftAmp * 0.65);
      const sx = Math.round(wx - camLeft);
      const sy = Math.round(wy * Y_SCALE - camTop);
      if (sx < -28 || sx > viewW + 28 || sy < -28 || sy > viewH + 28) continue;
      const col = Math.floor(timeSec * 4.5 + c.phase) % 4;
      SpriteProcessor.drawCell(ctx, 'ocean_surface_anim', col, 1, sx - 19, sy - 19, 38, 38);
    }
    ctx.restore();

    // 4. Open-Ocean Rolling Whitecaps (ocean_surface_anim Row 0, Cols 0-3, ~28 vpx, 4.5 FPS)
    for (let i = 0; i < this.whitecaps.length; i++) {
      const w = this.whitecaps[i];
      const cycle = (timeSec * w.speed + w.phase) % 1;
      const alpha = Math.sin(cycle * Math.PI) * 0.62;
      if (alpha <= 0.04) continue;
      const wx = w.baseX + (cycle - 0.5) * w.driftX;
      const wy = w.baseY;
      const sx = Math.round(wx - camLeft);
      const sy = Math.round(wy * Y_SCALE - camTop);
      if (sx < -24 || sx > viewW + 24 || sy < -24 || sy > viewH + 24) continue;
      const col = Math.floor(timeSec * 4.5 + w.phase) % 4;
      ctx.save();
      ctx.globalAlpha = alpha;
      SpriteProcessor.drawCell(ctx, 'ocean_surface_anim', col, 0, sx - 14, sy - 14, 28, 28);
      ctx.restore();
    }

    // 5. Continuous 360° Curved Shore Surf (2 staggered arcs: +16 px -> -3 px)
    const count = this.shoreContour.length;
    for (let i = 0; i < count; i++) {
      const seg = this.shoreContour[i];
      if (seg.skipped) continue;

      const baseSx = seg.wx - camLeft;
      const baseSy = seg.wy * Y_SCALE - camTop;
      if (baseSx < -48 || baseSx > viewW + 48 || baseSy < -48 || baseSy > viewH + 48) {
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
        if (phase < 0.12 || phase > 0.88) continue;

        const u = (phase - 0.12) / 0.76;
        // Slide inward from +16 px shallow water to -3 px wet sand
        const dist = 16 - u * 19;
        const peakU = 0.76;
        const alpha =
          u < peakU
            ? Math.sin((u / peakU) * Math.PI * 0.5) * 0.88
            : Math.max(0, (1 - (u - peakU) / (1 - peakU)) * 0.88);
        if (alpha <= 0.04) continue;

        ctx.fillStyle = `rgba(155, 232, 245, ${(alpha * 0.78).toFixed(2)})`;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const wx = useNext ? seg.wx + dxSeg * t : seg.wx + dxSeg * (t - 0.5);
          const wy = useNext ? seg.wy + dySeg * t : seg.wy + dySeg * (t - 0.5);
          const nx = useNext ? seg.nx + (next.nx - seg.nx) * t : seg.nx;
          const ny = useNext ? seg.ny + (next.ny - seg.ny) * t : seg.ny;
          const nLen = Math.max(Math.hypot(nx, ny), 1e-4);
          const wobble = Math.sin(t * Math.PI + seg.angle * 3 + timeSec * 1.4) * 1.2;
          const trailDist = dist + 2.2 + wobble;
          const sx = Math.round(wx + (nx / nLen) * trailDist - camLeft);
          const sy = Math.round((wy + (ny / nLen) * trailDist) * Y_SCALE - camTop);
          ctx.fillRect(sx, sy, 2, 1);
        }

        ctx.fillStyle = `rgba(240, 253, 255, ${alpha.toFixed(2)})`;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const wx = useNext ? seg.wx + dxSeg * t : seg.wx + dxSeg * (t - 0.5);
          const wy = useNext ? seg.wy + dySeg * t : seg.wy + dySeg * (t - 0.5);
          const nx = useNext ? seg.nx + (next.nx - seg.nx) * t : seg.nx;
          const ny = useNext ? seg.ny + (next.ny - seg.ny) * t : seg.ny;
          const nLen = Math.max(Math.hypot(nx, ny), 1e-4);
          const wobble = Math.sin(t * Math.PI + seg.angle * 3 + timeSec * 1.4) * 1.2;
          const crestDist = dist + wobble;
          const sx = Math.round(wx + (nx / nLen) * crestDist - camLeft);
          const sy = Math.round((wy + (ny / nLen) * crestDist) * Y_SCALE - camTop);
          ctx.fillRect(sx, sy, 2, 2);
        }
      }
    }

    // 6. Breaking Sea-Foam Puffs (ocean_surface_anim Row 3, Cols 0-2 ONLY, forward-only then fade)
    for (let i = 0; i < this.foamPuffs.length; i++) {
      const p = this.foamPuffs[i];
      const sx = Math.round(p.wx - camLeft);
      const sy = Math.round(p.wy * Y_SCALE - camTop);
      if (sx < -24 || sx > viewW + 24 || sy < -24 || sy > viewH + 24) continue;

      const cycle = (timeSec * (4.5 / 4) + p.phase) % 1;
      if (cycle > 0.85) continue; // Fade pause before next breaker
      const col = Math.min(2, Math.floor((cycle / 0.85) * 3)); // Forward-only 0 -> 1 -> 2
      const fade = cycle > 0.62 ? (0.85 - cycle) / 0.23 : 1.0;
      ctx.save();
      ctx.globalAlpha = 0.72 * fade;
      SpriteProcessor.drawCell(
        ctx,
        'ocean_surface_anim',
        col,
        3,
        sx - 15,
        sy - 15,
        30,
        30,
        p.flipX
      );
      ctx.restore();
    }

    // 7. Dock Piling Ripples (ocean_water_vfx Row 0, Cols 1-3 ONLY, ~22 vpx, 4.5 FPS, alpha 0.60)
    ctx.save();
    ctx.globalAlpha = 0.6;
    for (let i = 0; i < this.dockPilings.length; i++) {
      const piling = this.dockPilings[i];
      const sx = Math.round(piling.wx - camLeft);
      const sy = Math.round(piling.py - camTop);
      if (sx < -24 || sx > viewW + 24 || sy < -24 || sy > viewH + 24) continue;
      const col = 1 + (Math.floor(timeSec * 4.5 + piling.phase) % 3); // Cols 1, 2, 3 ONLY
      SpriteProcessor.drawCell(ctx, 'ocean_water_vfx', col, 0, sx - 11, sy - 9, 22, 22);
    }
    ctx.restore();

    // 8. Twinkling Sun Sparkles (ocean_surface_anim Row 2, Cols 0-3, ~20 vpx, 5.5 FPS, alpha 0.74)
    ctx.save();
    ctx.globalAlpha = 0.74;
    for (let i = 0; i < this.sparkles.length; i++) {
      const sp = this.sparkles[i];
      const sx = Math.round(sp.wx - camLeft);
      const sy = Math.round(sp.wy * Y_SCALE - camTop);
      if (sx < -18 || sx > viewW + 18 || sy < -18 || sy > viewH + 18) continue;
      const col = Math.floor(timeSec * 5.5 + sp.phase) % 4;
      SpriteProcessor.drawCell(ctx, 'ocean_surface_anim', col, 2, sx - 10, sy - 10, 20, 20);
    }
    ctx.restore();
  }
}
