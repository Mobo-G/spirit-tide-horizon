import { DEFAULT_BIOME, type Phase1BiomeDef } from '../data/biomes';
import { SpriteProcessor } from './SpriteProcessor';

export const Y_SCALE = 0.78;
export const TILE_SIZE = 32;
export const BAKE_WIDTH = 1792;
export const BAKE_HEIGHT = 1248;
export const BAKE_HALF_W = BAKE_WIDTH / 2; // 896
export const BAKE_HALF_H = BAKE_HEIGHT / 2; // 624

export const HUB_CENTER = { x: -140, y: 40, radius: 160 } as const;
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
  /** Sprite sheet key */
  sheetKey: string;
  row: number;
  /** Fixed col for static props, or starting frame for animated props */
  col: number;
  animated: boolean;
  /** Animation speed in FPS */
  animFps: number;
  /** Deterministic phase offset */
  phase: number;
  /** Target drawn height in virtual px */
  drawHeight: number;
  /** Target drawn width in virtual px (optional; derived from aspect if omitted) */
  drawWidth?: number;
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
 * Picks an ocean_shore_autotiles cell (row, col) from the outward shoreline normal atan2(ny, nx).
 */
function pickShoreAutotile(nx: number, ny: number, d: number): { row: number; col: number } {
  const angleDeg = (Math.atan2(ny, nx) * 180) / Math.PI; // E=0, S=90, W=+-180, N=-90
  // Inner corner bands when slightly recessed inside curved coves
  if (d < -0.025) {
    if (angleDeg >= -165 && angleDeg < -105) return { row: 2, col: 0 }; // inner NW
    if (angleDeg >= 15 && angleDeg < 75) return { row: 2, col: 1 }; // inner SE
    if (angleDeg >= -75 && angleDeg < -15) return { row: 2, col: 2 }; // inner NE
    if (angleDeg >= 105 && angleDeg < 165) return { row: 2, col: 3 }; // inner SW
  }
  // Cardinal shores & outer corners
  if (angleDeg >= -22.5 && angleDeg < 22.5) return { row: 0, col: 1 }; // East
  if (angleDeg >= 22.5 && angleDeg < 67.5) return { row: 1, col: 0 }; // Outer SE
  if (angleDeg >= 67.5 && angleDeg < 112.5) return { row: 0, col: 0 }; // South
  if (angleDeg >= 112.5 && angleDeg < 157.5) return { row: 1, col: 2 }; // Outer SW
  if (angleDeg >= 157.5 || angleDeg < -157.5) return { row: 0, col: 3 }; // West
  if (angleDeg >= -157.5 && angleDeg < -112.5) return { row: 1, col: 1 }; // Outer NW
  if (angleDeg >= -112.5 && angleDeg < -67.5) return { row: 0, col: 2 }; // North
  return { row: 1, col: 3 }; // Outer NE
}

export class SdfWorld {
  public readonly biome: Phase1BiomeDef;
  public readonly dockRect = DOCK_RECT;
  public readonly props: WorldProp[] = [];
  public readonly solidProps: WorldProp[] = [];

  private readonly bakedCanvas: HTMLCanvasElement;
  private readonly bakedCtx: CanvasRenderingContext2D | null;
  private bakedFromReadySprites = false;
  private unsubscribeReady: (() => void) | null = null;

  constructor(biome: Phase1BiomeDef = DEFAULT_BIOME) {
    this.biome = biome;

    this.bakedCanvas = document.createElement('canvas');
    this.bakedCanvas.width = BAKE_WIDTH;
    this.bakedCanvas.height = BAKE_HEIGHT;
    this.bakedCtx = this.bakedCanvas.getContext('2d');

    this.populateProps();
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
   *  D <= -0.15 : inland meadow grass
   *  -0.15..0   : golden sand beach
   *  0..0.08    : shallow turquoise
   *  > 0.08     : deep ocean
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
        // Gently clamp along the dock's left, right, and south pier-head edges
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
        // Check if stepping onto dock top entrance is valid
        const enteringDock =
          cx >= DOCK_RECT.minX &&
          cx <= DOCK_RECT.maxX &&
          cy >= DOCK_RECT.minY &&
          cy <= DOCK_RECT.maxY;
        if (!enteringDock) {
          // Project back along the inward SDF normal so player slides smoothly along shoreline
          const n = this.sampleNormal(cx, cy);
          const dot = sx * n.nx + sy * n.ny;
          if (dot > 0) {
            cx = nxPos + (sx - n.nx * dot);
            cy = nyPos + (sy - n.ny * dot);
          } else {
            cx = nxPos;
            cy = nyPos;
          }
          // Push slightly inward if still outside shoreline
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

  private isOnHubPlazaOrPath(x: number, y: number): boolean {
    // Hub cobblestone plaza around (-140, 40)
    if (Math.hypot(x - HUB_CENTER.x, y - HUB_CENTER.y) <= 92) return true;
    // South harbor road from hub plaza to dock entrance
    if (x >= -168 && x <= -112 && y >= 40 && y <= DOCK_RECT.minY + 12) return true;
    // Northeast trail toward boss clearing
    const ax = HUB_CENTER.x;
    const ay = HUB_CENTER.y;
    const bx = BOSS_CLEARING.x - 180;
    const by = BOSS_CLEARING.y + 40;
    const abx = bx - ax;
    const aby = by - ay;
    const abLen2 = abx * abx + aby * aby;
    if (abLen2 > 0) {
      const t = Math.max(0, Math.min(1, ((x - ax) * abx + (y - ay) * aby) / abLen2));
      const px = ax + abx * t;
      const py = ay + aby * t;
      if (Math.hypot(x - px, y - py) <= 28) return true;
    }
    return false;
  }

  private populateProps(): void {
    this.props.length = 0;
    this.solidProps.length = 0;

    // 1. Hub Campfire at (-140, 20), solid r = 14
    const campfire: WorldProp = {
      id: 'hub_campfire',
      kind: 'campfire',
      x: -140,
      y: 20,
      radius: 14,
      sheetKey: 'props_campfire_lights',
      row: 0,
      col: 0,
      animated: true,
      animFps: 7,
      phase: 0,
      drawHeight: 34,
    };
    this.props.push(campfire);
    this.solidProps.push(campfire);

    // 2. Three swaying Paper Lanterns (Row 1, solid r = 6)
    const lanternPositions = [
      { id: 'lantern_hub_west', x: -206, y: 58 },
      { id: 'lantern_hub_east', x: -74, y: 58 },
      { id: 'lantern_dock_entry', x: -102, y: 496 },
    ];
    lanternPositions.forEach((lp, idx) => {
      const lantern: WorldProp = {
        id: lp.id,
        kind: 'lantern',
        x: lp.x,
        y: lp.y,
        radius: 6,
        sheetKey: 'props_campfire_lights',
        row: 1,
        col: 0,
        animated: true,
        animFps: 5,
        phase: idx * 1.1,
        drawHeight: 34,
      };
      this.props.push(lantern);
      this.solidProps.push(lantern);
    });

    // 3. Dormant Seal Obelisk (Row 3 Col 0, solid r = 16) beside the northeast boss clearing edge
    const obelisk: WorldProp = {
      id: 'seal_obelisk_t1',
      kind: 'obelisk',
      x: BOSS_CLEARING.x - BOSS_CLEARING.radius * 0.72,
      y: BOSS_CLEARING.y - BOSS_CLEARING.radius * 0.45,
      radius: 16,
      sheetKey: 'props_campfire_lights',
      row: 3,
      col: 0,
      animated: false,
      animFps: 0,
      phase: 0,
      drawHeight: 54,
    };
    this.props.push(obelisk);
    this.solidProps.push(obelisk);

    // 4. ~28 swaying 4-frame Sunmeadow Oak trees (Row 0, ~72 vpx tall, solid r = 10)
    const rng = createMulberry32(0x51a72027);
    let treeCount = 0;
    let attempts = 0;
    const targetTrees = 28;

    while (treeCount < targetTrees && attempts < 1400) {
      attempts++;
      const x = (rng() * 2 - 1) * (this.biome.radius.rx * 0.9);
      const y = (rng() * 2 - 1) * (this.biome.radius.ry * 0.88);
      const d = this.sampleSdf(x, y);
      if (d > -0.22) continue; // Keep trees inland on grass
      if (Math.hypot(x - HUB_CENTER.x, y - HUB_CENTER.y) < HUB_CENTER.radius) continue;
      if (Math.hypot(x - BOSS_CLEARING.x, y - BOSS_CLEARING.y) < BOSS_CLEARING.radius) continue;
      if (isInsideDockRect(x, y, 42)) continue;
      if (this.isOnHubPlazaOrPath(x, y)) continue;

      let tooClose = false;
      for (const existing of this.solidProps) {
        if (Math.hypot(x - existing.x, y - existing.y) < 76) {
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
        animated: true,
        animFps: 3.5 + rng() * 0.8,
        phase: rng() * Math.PI * 2,
        drawHeight: 72,
      };
      this.props.push(tree);
      this.solidProps.push(tree);
      treeCount++;
    }

    // 5. ~50 non-blocking grass tufts/flowers/mushrooms/shells
    let foliageCount = 0;
    attempts = 0;
    const targetFoliage = 50;
    while (foliageCount < targetFoliage && attempts < 1500) {
      attempts++;
      const x = (rng() * 2 - 1) * (this.biome.radius.rx * 0.96);
      const y = (rng() * 2 - 1) * (this.biome.radius.ry * 0.96);
      const d = this.sampleSdf(x, y);
      if (d > -0.02) continue;
      if (isInsideDockRect(x, y, 16)) continue;
      if (Math.hypot(x - HUB_CENTER.x, y - HUB_CENTER.y) < 72) continue;

      const isBeach = d > -0.15;
      const row = isBeach ? 3 : Math.floor(rng() * 3);
      const col = Math.floor(rng() * 4);
      const foliage: WorldProp = {
        id: `foliage_${foliageCount}`,
        kind: 'foliage',
        x: Math.round(x),
        y: Math.round(y),
        radius: 0,
        sheetKey: 'props_foliage_herbs',
        row,
        col,
        animated: false,
        animFps: 0,
        phase: rng() * 6.28,
        drawHeight: isBeach ? 14 : 18,
      };
      this.props.push(foliage);
      foliageCount++;
    }
  }

  /**
   * Samples a single tile into an offscreen 32x32 ImageData for Bayer dither blending.
   */
  private extractTilePixels(sheetKey: string, row: number, col: number): ImageData | null {
    const tmp = document.createElement('canvas');
    tmp.width = TILE_SIZE;
    tmp.height = TILE_SIZE;
    const tctx = tmp.getContext('2d');
    if (!tctx) return null;
    tctx.imageSmoothingEnabled = false;
    SpriteProcessor.drawCell(tctx, sheetKey, col, row, 0, 0, TILE_SIZE, TILE_SIZE);
    return tctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
  }

  /**
   * Pre-bakes the static island, reef rings, organic Bayer-dithered meadow edge,
   * hub cobblestone plaza, paths, and southern harbor dock onto one transparent
   * 1792x1248 projected-space offscreen canvas.
   */
  public bakeIsland(): void {
    const ctx = this.bakedCtx;
    if (!ctx) return;

    const oceanSheet = SpriteProcessor.getSheet('ocean_water_tiles');
    const islandSheet = SpriteProcessor.getSheet('tiles_island1_sunmeadow');
    this.bakedFromReadySprites = Boolean(
      oceanSheet && !oceanSheet.isFallback && islandSheet && !islandSheet.isFallback
    );

    ctx.clearRect(0, 0, BAKE_WIDTH, BAKE_HEIGHT);
    ctx.imageSmoothingEnabled = false;

    // Cache 32x32 pixel data for grass & sand variants (cols 0..2) used in Bayer dither blend
    const grassTiles = [0, 1, 2].map((c) => this.extractTilePixels('tiles_island1_sunmeadow', 0, c));
    const sandTiles = [0, 1, 2].map((c) => this.extractTilePixels('tiles_island1_sunmeadow', 2, c));

    const cols = Math.ceil(BAKE_WIDTH / TILE_SIZE);
    const rows = Math.ceil(BAKE_HEIGHT / TILE_SIZE);

    for (let ty = 0; ty < rows; ty++) {
      const py = ty * TILE_SIZE;
      const worldCenterY = (py + TILE_SIZE * 0.5 - BAKE_HALF_H) / Y_SCALE;

      for (let tx = 0; tx < cols; tx++) {
        const px = tx * TILE_SIZE;
        const worldCenterX = px + TILE_SIZE * 0.5 - BAKE_HALF_W;

        const dCenter = this.sampleSdf(worldCenterX, worldCenterY);
        if (dCenter > 0.24) continue; // Quick reject far outside reef

        // Sample corners to detect transition tiles cleanly
        const wx0 = px - BAKE_HALF_W;
        const wx1 = px + TILE_SIZE - BAKE_HALF_W;
        const wy0 = (py - BAKE_HALF_H) / Y_SCALE;
        const wy1 = (py + TILE_SIZE - BAKE_HALF_H) / Y_SCALE;
        const dMin = Math.min(
          dCenter,
          this.sampleSdf(wx0, wy0),
          this.sampleSdf(wx1, wy0),
          this.sampleSdf(wx0, wy1),
          this.sampleSdf(wx1, wy1)
        );
        const dMax = Math.max(
          dCenter,
          this.sampleSdf(wx0, wy0),
          this.sampleSdf(wx1, wy0),
          this.sampleSdf(wx0, wy1),
          this.sampleSdf(wx1, wy1)
        );

        if (dMin > 0.18) continue; // Leave D > 0.18 transparent over infinite ocean

        const variant = Math.floor(hash2i(tx, ty) * 3) % 3; // Cols 0..2 only

        if (dCenter > 0.12 && dCenter <= 0.18) {
          // Mid cobalt
          SpriteProcessor.drawCell(ctx, 'ocean_water_tiles', variant, 1, px, py, TILE_SIZE, TILE_SIZE);
        } else if (dCenter > 0.06 && dCenter <= 0.12) {
          // Reef cyan
          SpriteProcessor.drawCell(ctx, 'ocean_water_tiles', variant, 2, px, py, TILE_SIZE, TILE_SIZE);
        } else if (dCenter > 0 && dCenter <= 0.06) {
          // Shallow turquoise
          SpriteProcessor.drawCell(ctx, 'ocean_water_tiles', variant, 3, px, py, TILE_SIZE, TILE_SIZE);
          // Overlay shore autotile where right at the beach edge
          if (dMin <= 0.028) {
            const n = this.sampleNormal(worldCenterX, worldCenterY);
            const shore = pickShoreAutotile(n.nx, n.ny, dCenter);
            ctx.save();
            ctx.globalAlpha = 0.85;
            SpriteProcessor.drawCell(
              ctx,
              'ocean_shore_autotiles',
              shore.col,
              shore.row,
              px,
              py,
              TILE_SIZE,
              TILE_SIZE
            );
            ctx.restore();
          }
        } else if (dCenter <= 0 && dMax > 0) {
          // Shoreline transition tile: draw sand base with shore foam accent
          SpriteProcessor.drawCell(
            ctx,
            'tiles_island1_sunmeadow',
            variant,
            2,
            px,
            py,
            TILE_SIZE,
            TILE_SIZE
          );
          const n = this.sampleNormal(worldCenterX, worldCenterY);
          const shore = pickShoreAutotile(n.nx, n.ny, dCenter);
          ctx.save();
          ctx.globalAlpha = 0.65;
          SpriteProcessor.drawCell(
            ctx,
            'ocean_shore_autotiles',
            shore.col,
            shore.row,
            px,
            py,
            TILE_SIZE,
            TILE_SIZE
          );
          ctx.restore();
        } else if (dMin <= -0.12 && dMax >= -0.20) {
          // Organic grass-to-sand edge using crisp 4x4 Bayer dither mask
          const gImg = grassTiles[variant];
          const sImg = sandTiles[variant];
          if (gImg && sImg) {
            const out = ctx.createImageData(TILE_SIZE, TILE_SIZE);
            for (let ly = 0; ly < TILE_SIZE; ly++) {
              const wy = (py + ly - BAKE_HALF_H) / Y_SCALE;
              const by = (py + ly) & 3;
              for (let lx = 0; lx < TILE_SIZE; lx++) {
                const wx = px + lx - BAKE_HALF_W;
                const dPx = this.sampleSdf(wx, wy);
                const idx = (ly * TILE_SIZE + lx) * 4;
                let useGrass: boolean;
                if (dPx <= -0.20) {
                  useGrass = true;
                } else if (dPx >= -0.12) {
                  useGrass = false;
                } else {
                  const t = (dPx - -0.20) / 0.08; // 0 = full grass, 1 = full sand
                  const threshold = (BAYER_4X4[by][(px + lx) & 3] + 0.5) / 16;
                  useGrass = t < threshold;
                }
                const src = useGrass ? gImg.data : sImg.data;
                out.data[idx] = src[idx];
                out.data[idx + 1] = src[idx + 1];
                out.data[idx + 2] = src[idx + 2];
                out.data[idx + 3] = 255;
              }
            }
            ctx.putImageData(out, px, py);
          } else {
            SpriteProcessor.drawCell(
              ctx,
              'tiles_island1_sunmeadow',
              variant,
              dCenter <= -0.15 ? 0 : 2,
              px,
              py,
              TILE_SIZE,
              TILE_SIZE
            );
          }
        } else if (dCenter <= -0.15) {
          // Inland meadow grass
          SpriteProcessor.drawCell(
            ctx,
            'tiles_island1_sunmeadow',
            variant,
            0,
            px,
            py,
            TILE_SIZE,
            TILE_SIZE
          );
        } else {
          // Golden beach sand (-0.15 < D <= 0)
          SpriteProcessor.drawCell(
            ctx,
            'tiles_island1_sunmeadow',
            variant,
            2,
            px,
            py,
            TILE_SIZE,
            TILE_SIZE
          );
        }

        // Hub cobblestone plaza & connecting paths (r1, c0..2)
        if (dCenter <= -0.08 && this.isOnHubPlazaOrPath(worldCenterX, worldCenterY)) {
          SpriteProcessor.drawCell(
            ctx,
            'tiles_island1_sunmeadow',
            variant,
            1,
            px,
            py,
            TILE_SIZE,
            TILE_SIZE
          );
        }
      }
    }

    // Bake Southern Harbor Dock planks inside dockRect
    const dockPxMinX = Math.round(DOCK_RECT.minX + BAKE_HALF_W);
    const dockPxMaxX = Math.round(DOCK_RECT.maxX + BAKE_HALF_W);
    const dockPyMinY = Math.round(DOCK_RECT.minY * Y_SCALE + BAKE_HALF_H);
    const dockPyMaxY = Math.round(DOCK_RECT.maxY * Y_SCALE + BAKE_HALF_H);
    const pierHeadY = dockPyMaxY - TILE_SIZE;

    // Subtle timber pilings shadow under dock edges
    ctx.fillStyle = 'rgba(7, 22, 38, 0.45)';
    ctx.fillRect(dockPxMinX + 2, dockPyMinY + 4, dockPxMaxX - dockPxMinX, dockPyMaxY - dockPyMinY + 2);

    // Vertical planks shaft (r3, c1..2)
    for (let y = dockPyMinY; y < pierHeadY; y += TILE_SIZE) {
      const h = Math.min(TILE_SIZE, pierHeadY - y);
      for (let x = dockPxMinX; x < dockPxMaxX; x += TILE_SIZE) {
        const w = Math.min(TILE_SIZE, dockPxMaxX - x);
        const col = Math.floor((x - dockPxMinX) / TILE_SIZE) % 2 === 0 ? 1 : 2;
        SpriteProcessor.drawCell(ctx, 'tiles_island1_sunmeadow', col, 3, x, y, w, h);
      }
    }

    // Horizontal pier head (r3, c0)
    for (let x = dockPxMinX; x < dockPxMaxX; x += TILE_SIZE) {
      const w = Math.min(TILE_SIZE, dockPxMaxX - x);
      SpriteProcessor.drawCell(
        ctx,
        'tiles_island1_sunmeadow',
        0,
        3,
        x,
        pierHeadY,
        w,
        TILE_SIZE
      );
    }

    // Crisp side rails & bollard caps
    ctx.fillStyle = '#573620';
    ctx.fillRect(dockPxMinX, dockPyMinY, 3, dockPyMaxY - dockPyMinY);
    ctx.fillRect(dockPxMaxX - 3, dockPyMinY, 3, dockPyMaxY - dockPyMinY);
    ctx.fillStyle = '#8b5d3a';
    for (let y = dockPyMinY + 8; y <= dockPyMaxY - 4; y += 36) {
      ctx.fillRect(dockPxMinX - 1, y, 5, 5);
      ctx.fillRect(dockPxMaxX - 4, y, 5, 5);
    }
  }

  /**
   * Renders the infinite deep ocean tiling + 1:1 pre-baked island + lightweight
   * 60 FPS animated water glints & coastal white foam pulses inside the visible rect.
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

    // 1. Infinite Deep Ocean (ocean_water_tiles Row 0, Cols 0..2)
    const offsetX = -posMod(camLeft, TILE_SIZE);
    const offsetY = -posMod(camTop, TILE_SIZE);
    const startTileX = Math.floor(camLeft / TILE_SIZE);
    const startTileY = Math.floor(camTop / TILE_SIZE);
    const cols = Math.ceil(viewW / TILE_SIZE) + 2;
    const rows = Math.ceil(viewH / TILE_SIZE) + 2;

    for (let r = 0; r < rows; r++) {
      const py = offsetY + r * TILE_SIZE;
      const wty = startTileY + r;
      for (let c = 0; c < cols; c++) {
        const px = offsetX + c * TILE_SIZE;
        const wtx = startTileX + c;
        const col = Math.floor(hash2i(wtx, wty) * 3) % 3;
        SpriteProcessor.drawCell(ctx, 'ocean_water_tiles', col, 0, px, py, TILE_SIZE, TILE_SIZE);
      }
    }

    // 2. Blit pre-baked island at exact 1:1 integer pixels (zero scroll shimmer)
    const islandDestX = -camLeft - BAKE_HALF_W;
    const islandDestY = -camTop - BAKE_HALF_H;
    ctx.drawImage(this.bakedCanvas, islandDestX, islandDestY);

    // 3. Lightweight 60 FPS 3-harmonic water glints & coastal foam pulses strictly in viewport
    const step = 32;
    const worldMinX = Math.floor(camLeft / step) * step;
    const worldMaxX = camLeft + viewW + step;
    const projMinY = Math.floor(camTop / step) * step;
    const projMaxY = camTop + viewH + step;

    for (let py = projMinY; py <= projMaxY; py += step) {
      const wy = py / Y_SCALE;
      const sy = Math.round(py - camTop);
      for (let wx = worldMinX; wx <= worldMaxX; wx += step) {
        const d = this.sampleSdf(wx, wy);
        if (d < -0.025) continue;

        const sx = Math.round(wx - camLeft);
        if (d <= 0.045) {
          // Coastal white foam pulse right around shoreline
          const pulse = Math.sin(timeSec * 3.1 + wx * 0.04 + wy * 0.03);
          if (pulse > 0.15) {
            const alpha = (pulse - 0.15) * 0.65;
            ctx.fillStyle = `rgba(235, 250, 252, ${alpha.toFixed(2)})`;
            const width = 6 + Math.round(pulse * 8);
            ctx.fillRect(sx - Math.floor(width / 2), sy, width, 2);
          }
        } else {
          // 3-harmonic sunlit ocean glint
          const g =
            Math.sin(timeSec * 1.9 + wx * 0.031) * 0.45 +
            Math.sin(timeSec * 2.7 - wy * 0.047) * 0.35 +
            Math.sin(timeSec * 1.3 + (wx + wy) * 0.023) * 0.2;
          if (g > 0.68) {
            ctx.fillStyle = `rgba(170, 236, 255, ${((g - 0.68) * 1.4).toFixed(2)})`;
            ctx.fillRect(sx, sy, 5, 1);
            ctx.fillRect(sx + 2, sy - 1, 1, 1);
          }
        }
      }
    }
  }
}
