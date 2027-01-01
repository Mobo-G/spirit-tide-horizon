import { PAPER_DOLL_ANCHORS } from '../data/PaperDollAnchors';
import type { Dir8 } from '../data/types';
import {
  BOSS_CLEARING,
  HUB_CENTER,
  SdfWorld,
  Y_SCALE,
  type WorldProp,
} from './SdfWorld';
import { SpriteProcessor } from './SpriteProcessor';

export interface PaperDollOffsets {
  hairYOffset: number;
  armorYOffset: number;
  capeYOffset: number;
  swordYOffset: number;
}

export interface HeroRenderState {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  facing: Dir8;
  radius: number;
  walkTime: number;
  isMoving: boolean;
}

const WALK_SEQUENCE = [1, 2, 3, 2] as const;
const WALK_FPS = 9;
const HERO_TARGET_HEIGHT_VPX = 38;
const BASE_SWORD_SCALE_RATIO = 0.72;
const SWORD_SCALE_RATIO = 0.90;
const HILT_SCALE_COMP = SWORD_SCALE_RATIO / BASE_SWORD_SCALE_RATIO;
const CAMERA_SPRING_K = 8.5;

const HERO_SHADOW_W = 24;
const HERO_SHADOW_H = 12;
const HERO_SHADOW_ALPHA = 0.46;

const LEAF_COLORS = ['#9ce35b', '#c9ec63', '#f5da6c', '#74c94c'] as const;
const MAX_LEAVES = 16;
const RUSTLE_DURATION = 0.4;
const RUSTLE_AMP = 0.032;
const RUSTLE_DIST = 22;
const SPLASH_INTERVAL = 0.28;
const SPLASH_LIFE = 0.56;

export function vecToDir8(dx: number, dy: number, fallback: Dir8 = 2): Dir8 {
  if (dx === 0 && dy === 0) return fallback;
  const angle = Math.atan2(dy, dx);
  const octant = Math.round(angle / (Math.PI / 4));
  return (((octant % 8) + 8) % 8) as Dir8;
}

interface DrawableItem {
  sortKey: number;
  draw: () => void;
}

interface TreeRustleState {
  startTime: number;
  dir: number;
  wasNear: boolean;
}

interface DriftingLeaf {
  active: boolean;
  wx: number;
  py: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  phase: number;
  color: string;
}

interface WadeSplash {
  wx: number;
  wy: number;
  startTime: number;
}

export class Renderer {
  public camX: number;
  public camY: number;
  private treeAlphas = new Map<string, number>();
  private treeRustles = new Map<string, TreeRustleState>();
  private readonly leaves: DriftingLeaf[] = [];
  private wadeSplashes: WadeSplash[] = [];
  private lastSplashTime = -10;
  private lastLeafTimeSec: number | null = null;
  private leafRngState = 0x1eaf2027;

  constructor(initialX: number, initialY: number) {
    this.camX = initialX;
    this.camY = initialY;
    // Pre-allocate fixed pool of 16 drifting ambient leaves
    for (let i = 0; i < MAX_LEAVES; i++) {
      this.leaves.push({
        active: false,
        wx: 0,
        py: 0,
        vx: 12,
        vy: 12,
        age: 0,
        life: 3,
        phase: 0,
        color: LEAF_COLORS[i % LEAF_COLORS.length],
      });
    }
  }

  private nextLeafRand(): number {
    let t = (this.leafRngState = (this.leafRngState + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public snapCamera(x: number, y: number): void {
    this.camX = x;
    this.camY = y;
  }

  public updateCamera(heroX: number, heroY: number, heroVx: number, heroVy: number, dtFixed: number): void {
    const lookAheadX = heroVx * 0.16;
    const lookAheadY = heroVy * 0.14;
    const targetX = heroX + lookAheadX;
    const targetY = heroY + lookAheadY;
    const factor = 1 - Math.exp(-CAMERA_SPRING_K * dtFixed);
    this.camX += (targetX - this.camX) * factor;
    this.camY += (targetY - this.camY) * factor;
  }

  public renderFrame(
    ctx: CanvasRenderingContext2D,
    viewW: number,
    viewH: number,
    world: SdfWorld,
    hero: HeroRenderState,
    offsets: PaperDollOffsets,
    timeSec: number,
    alpha: number,
    showHitboxes: boolean
  ): void {
    ctx.imageSmoothingEnabled = false;

    const camLeft = Math.floor(this.camX - viewW / 2);
    const camTop = Math.floor(this.camY * Y_SCALE - viewH / 2);

    // 1. Infinite drifting ocean + baked island + animated ocean sprite layers
    world.renderGroundAndOcean(ctx, this.camX, this.camY, viewW, viewH, timeSec);

    const heroWorldX = hero.prevX + (hero.x - hero.prevX) * alpha;
    const heroWorldY = hero.prevY + (hero.y - hero.prevY) * alpha;
    const heroScreenX = Math.round(heroWorldX - camLeft);
    const heroScreenY = Math.round(heroWorldY * Y_SCALE - camTop);

    // 2. Ground Pass: oak canopy ground shade (radius 36 vpx, alpha 0.24) + Layer A daytime light pools
    this.drawTreeCanopyGroundShades(ctx, world, camLeft, camTop, viewW, viewH);
    this.drawGroundLightPools(ctx, world, camLeft, camTop, viewW, viewH, timeSec);

    // 3. Hero shallow-water wading splashes (ocean_water_vfx) under feet
    this.updateAndDrawWadingVfx(ctx, world, hero, heroWorldX, heroWorldY, camLeft, camTop, timeSec);

    // 4. Collect Y-sorted ground shadows, foliage, props, and hero
    const drawList: DrawableItem[] = [];
    const visibleTrees: WorldProp[] = [];

    for (let i = 0; i < world.props.length; i++) {
      const prop = world.props[i];
      const sx = Math.round(prop.x - camLeft);
      const sy = Math.round(prop.y * Y_SCALE - camTop);

      if (sx < -112 || sx > viewW + 112 || sy < -136 || sy > viewH + 136) {
        continue;
      }

      if (prop.kind === 'foliage') {
        drawList.push({
          sortKey: prop.y - 2,
          draw: () => this.drawProp(ctx, prop, sx, sy, timeSec, 1.0),
        });
        continue;
      }

      if (prop.kind === 'tree') {
        visibleTrees.push(prop);
        const canopyAlpha = this.computePropAlpha(prop, heroWorldX, heroWorldY, heroScreenX, heroScreenY, sx, sy);
        const rustleWobble = this.computeTreeRustle(prop, hero, heroWorldX, heroWorldY, timeSec);
        drawList.push({
          sortKey: prop.y,
          draw: () => {
            this.drawTreeSwaying(ctx, prop, sx, sy, timeSec, canopyAlpha, rustleWobble);
          },
        });
        continue;
      }

      const canopyAlpha = this.computePropAlpha(prop, heroWorldX, heroWorldY, heroScreenX, heroScreenY, sx, sy);

      drawList.push({
        sortKey: prop.y,
        draw: () => {
          this.drawPropShadow(ctx, prop, sx, sy);
          this.drawProp(ctx, prop, sx, sy, timeSec, canopyAlpha);
        },
      });
    }

    drawList.push({
      sortKey: heroWorldY + 0.01,
      draw: () => this.drawHeroPaperDoll(ctx, hero, heroScreenX, heroScreenY, offsets),
    });

    drawList.sort((a, b) => a.sortKey - b.sortKey);
    for (let i = 0; i < drawList.length; i++) {
      drawList[i].draw();
    }

    // 5. Ambient 2x2 sunlit green/gold pixel leaves drifting down-right from visible oaks
    this.updateAndDrawDriftingLeaves(ctx, visibleTrees, camLeft, camTop, viewW, viewH, timeSec);

    // 6. Layer B — Crisp tracking bulb halo, lantern fireflies & rising campfire embers
    this.drawPropLightingAndParticles(ctx, world, camLeft, camTop, viewW, viewH, timeSec);

    // 7. Optional Geometry Hitbox Overlay
    if (showHitboxes) {
      this.drawDebugOverlay(ctx, world, heroWorldX, heroWorldY, hero.radius, camLeft, camTop);
    }
  }

  private drawTreeCanopyGroundShades(
    ctx: CanvasRenderingContext2D,
    world: SdfWorld,
    camLeft: number,
    camTop: number,
    viewW: number,
    viewH: number
  ): void {
    ctx.save();
    ctx.globalAlpha = 0.24;
    for (let i = 0; i < world.props.length; i++) {
      const prop = world.props[i];
      if (prop.kind !== 'tree') continue;
      const sx = Math.round(prop.x - camLeft);
      const sy = Math.round(prop.y * Y_SCALE - camTop) + 2;
      if (sx < -64 || sx > viewW + 64 || sy < -48 || sy > viewH + 48) continue;
      // Soft canopy ground shade (radius 36 vpx ellipse)
      SpriteProcessor.drawCell(ctx, 'vfx_shadows_decals', 0, 0, sx - 36, sy - 16, 72, 32);
    }
    ctx.restore();
  }

  private updateAndDrawWadingVfx(
    ctx: CanvasRenderingContext2D,
    world: SdfWorld,
    hero: HeroRenderState,
    heroX: number,
    heroY: number,
    camLeft: number,
    camTop: number,
    timeSec: number
  ): void {
    const inShallows =
      world.sampleSdf(heroX, heroY) > 0 && !world.isInsideDockRect(heroX, heroY);
    const speed = Math.hypot(hero.vx, hero.vy);

    if (inShallows && speed > 8 && timeSec - this.lastSplashTime >= SPLASH_INTERVAL) {
      this.lastSplashTime = timeSec;
      this.wadeSplashes.push({ wx: heroX, wy: heroY, startTime: timeSec });
      if (this.wadeSplashes.length > 10) {
        this.wadeSplashes.shift();
      }
    }

    // Prune & draw trailing footstep splash crowns (ocean_water_vfx Row 3, Cols 0-2 forward-only)
    for (let i = this.wadeSplashes.length - 1; i >= 0; i--) {
      const sp = this.wadeSplashes[i];
      const age = timeSec - sp.startTime;
      if (age < 0 || age >= SPLASH_LIFE) {
        this.wadeSplashes.splice(i, 1);
        continue;
      }
      const u = age / SPLASH_LIFE;
      const col = Math.min(2, Math.floor(u * 3));
      const fade = u > 0.65 ? (1 - u) / 0.35 : 1;
      const sx = Math.round(sp.wx - camLeft);
      const sy = Math.round(sp.wy * Y_SCALE - camTop);
      ctx.save();
      ctx.globalAlpha = 0.8 * fade;
      SpriteProcessor.drawCell(ctx, 'ocean_water_vfx', col, 3, sx - 10, sy - 11, 20, 20);
      ctx.restore();
    }

    // Standing still in shallow water: slow subtle concentric ring (Row 0, Cols 1-3, 2.5 FPS, alpha 0.45)
    if (inShallows && speed <= 8) {
      const sx = Math.round(heroX - camLeft);
      const sy = Math.round(heroY * Y_SCALE - camTop);
      const col = 1 + (Math.floor(timeSec * 2.5) % 3);
      ctx.save();
      ctx.globalAlpha = 0.45;
      SpriteProcessor.drawCell(ctx, 'ocean_water_vfx', col, 0, sx - 12, sy - 10, 24, 24);
      ctx.restore();
    }
  }

  private drawPropShadow(
    ctx: CanvasRenderingContext2D,
    prop: WorldProp,
    sx: number,
    sy: number
  ): void {
    const sw = prop.kind === 'campfire' ? 32 : Math.max(10, Math.round(prop.radius * 2.4));
    const sh = prop.kind === 'campfire' ? 14 : Math.max(5, Math.round(prop.radius * 1.2));
    const alpha = prop.kind === 'campfire' ? 0.32 : 0.36;

    ctx.save();
    ctx.globalAlpha = alpha;
    SpriteProcessor.drawCell(
      ctx,
      'vfx_shadows_decals',
      0,
      0,
      sx - Math.round(sw * 0.5),
      sy - Math.round(sh * 0.5),
      sw,
      sh
    );
    ctx.restore();
  }

  private computePropAlpha(
    prop: WorldProp,
    heroWorldX: number,
    heroWorldY: number,
    heroScreenX: number,
    heroScreenY: number,
    treeScreenX: number,
    treeScreenY: number
  ): number {
    if (prop.kind !== 'tree') return 1.0;

    // Match full 86-92 vpx canopy rect when hero.y <= tree.y
    const bounds = SpriteProcessor.getBounds(prop.sheetKey, 0, 0);
    const scale = prop.drawHeight / Math.max(1, bounds.sh);
    const drawW = Math.round(bounds.sw * scale);
    const drawH = Math.round(bounds.sh * scale);
    const left = treeScreenX - drawW * 0.5;
    const right = treeScreenX + drawW * 0.5;
    const top = treeScreenY - drawH;
    const bottom = treeScreenY - 12;

    const overlapping =
      heroWorldY <= prop.y &&
      heroScreenX + 12 >= left &&
      heroScreenX - 12 <= right &&
      heroScreenY >= top &&
      heroScreenY - 38 <= bottom &&
      Math.hypot(heroWorldX - prop.x, heroWorldY - prop.y) < 130;

    const target = overlapping ? 0.42 : 1.0;
    const prev = this.treeAlphas.get(prop.id) ?? 1.0;
    const next = prev + (target - prev) * 0.16;
    this.treeAlphas.set(prop.id, next);
    return next;
  }

  private computeTreeRustle(
    prop: WorldProp,
    hero: HeroRenderState,
    heroWorldX: number,
    heroWorldY: number,
    timeSec: number
  ): number {
    const dist = Math.hypot(heroWorldX - prop.x, heroWorldY - prop.y);
    const isNear = dist <= RUSTLE_DIST;
    let state = this.treeRustles.get(prop.id);

    if (isNear && hero.isMoving) {
      if (!state || !state.wasNear || timeSec - state.startTime > RUSTLE_DURATION * 0.65) {
        const pushDir = hero.vx !== 0 ? Math.sign(hero.vx) : heroWorldX < prop.x ? 1 : -1;
        state = { startTime: timeSec, dir: pushDir || 1, wasNear: true };
        this.treeRustles.set(prop.id, state);
      }
    } else if (state && !isNear) {
      state.wasNear = false;
    }

    if (!state) return 0;
    const elapsed = timeSec - state.startTime;
    if (elapsed < 0 || elapsed >= RUSTLE_DURATION) return 0;

    const damp = 1 - elapsed / RUSTLE_DURATION;
    return state.dir * RUSTLE_AMP * damp * Math.cos(elapsed * 22);
  }

  private drawTreeSwaying(
    ctx: CanvasRenderingContext2D,
    prop: WorldProp,
    sx: number,
    sy: number,
    timeSec: number,
    alpha: number,
    rustleWobble: number
  ): void {
    const bounds = SpriteProcessor.getBounds(prop.sheetKey, 0, 0);
    const scale = prop.drawHeight / Math.max(1, bounds.sh);

    const speed = prop.speedMult ?? 1.0;
    const sway =
      Math.sin(timeSec * 1.9 * speed + prop.phase) * 0.042 +
      Math.sin(timeSec * 3.7 * speed + prop.phase * 1.7) * 0.015 +
      rustleWobble;

    ctx.save();
    if (alpha < 0.999) {
      ctx.globalAlpha = alpha;
    }
    ctx.translate(sx, sy);
    ctx.transform(1, 0, -sway, 1, 0, 0);
    SpriteProcessor.drawTrimmedUniform(ctx, prop.sheetKey, 0, 0, 0, 0, scale, 0.5, 1);
    ctx.restore();
  }

  private updateAndDrawDriftingLeaves(
    ctx: CanvasRenderingContext2D,
    visibleTrees: WorldProp[],
    camLeft: number,
    camTop: number,
    viewW: number,
    viewH: number,
    timeSec: number
  ): void {
    const dt =
      this.lastLeafTimeSec === null
        ? 0
        : Math.min(0.05, Math.max(0, timeSec - this.lastLeafTimeSec));
    this.lastLeafTimeSec = timeSec;

    let activeCount = 0;
    for (let i = 0; i < MAX_LEAVES; i++) {
      const leaf = this.leaves[i];
      if (!leaf.active) continue;
      leaf.age += dt;
      leaf.wx += (leaf.vx + Math.sin(timeSec * 2.6 + leaf.phase) * 7) * dt;
      leaf.py += (leaf.vy + Math.cos(timeSec * 2.1 + leaf.phase) * 2.2) * dt;

      const sx = leaf.wx - camLeft;
      const sy = leaf.py - camTop;
      if (
        leaf.age >= leaf.life ||
        sx < -36 ||
        sx > viewW + 36 ||
        sy < -36 ||
        sy > viewH + 36
      ) {
        leaf.active = false;
      } else {
        activeCount++;
      }
    }

    if (visibleTrees.length > 0 && activeCount < MAX_LEAVES) {
      const target = Math.min(MAX_LEAVES, Math.max(6, visibleTrees.length * 4));
      for (let i = 0; i < MAX_LEAVES && activeCount < target; i++) {
        const leaf = this.leaves[i];
        if (leaf.active) continue;
        const tree = visibleTrees[Math.floor(this.nextLeafRand() * visibleTrees.length)];
        leaf.active = true;
        leaf.wx = tree.x + (this.nextLeafRand() * 2 - 1) * 26;
        leaf.py = tree.y * Y_SCALE - (40 + this.nextLeafRand() * 34);
        leaf.vx = 10 + this.nextLeafRand() * 11;
        leaf.vy = 10 + this.nextLeafRand() * 9;
        leaf.age = activeCount < 6 ? this.nextLeafRand() * 1.6 : 0;
        leaf.life = 2.8 + this.nextLeafRand() * 1.8;
        leaf.phase = this.nextLeafRand() * Math.PI * 2;
        leaf.color = LEAF_COLORS[Math.floor(this.nextLeafRand() * LEAF_COLORS.length)];
        activeCount++;
      }
    }

    for (let i = 0; i < MAX_LEAVES; i++) {
      const leaf = this.leaves[i];
      if (!leaf.active) continue;
      const u = leaf.age / leaf.life;
      const alpha = u < 0.15 ? u / 0.15 : u > 0.78 ? (1 - u) / 0.22 : 1.0;
      if (alpha <= 0.05) continue;

      const sx = Math.round(leaf.wx - camLeft);
      const sy = Math.round(leaf.py - camTop);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(0.92, alpha * 0.92));
      ctx.fillStyle = leaf.color;
      ctx.fillRect(sx, sy, 2, 2);
      ctx.restore();
    }
  }

  private getPropFrameCol(prop: WorldProp, timeSec: number): number {
    if (!prop.animated) return prop.col;
    if (prop.animCols && prop.animCols.length > 0) {
      const idx = Math.floor(timeSec * prop.animFps + prop.phase) % prop.animCols.length;
      return prop.animCols[idx];
    }
    return Math.floor(timeSec * prop.animFps + prop.phase) % 4;
  }

  private drawProp(
    ctx: CanvasRenderingContext2D,
    prop: WorldProp,
    sx: number,
    sy: number,
    timeSec: number,
    alpha: number
  ): void {
    const col = this.getPropFrameCol(prop, timeSec);
    const bounds = SpriteProcessor.getBounds(prop.sheetKey, col, prop.row);
    const scale = prop.drawWidth
      ? prop.drawWidth / Math.max(1, bounds.sw)
      : prop.drawHeight / Math.max(1, bounds.sh);
    const flipX = Boolean(prop.flipX);

    if (alpha < 0.999) {
      ctx.save();
      ctx.globalAlpha = alpha;
      SpriteProcessor.drawTrimmedUniform(ctx, prop.sheetKey, col, prop.row, sx, sy, scale, 0.5, 1, flipX);
      ctx.restore();
    } else {
      SpriteProcessor.drawTrimmedUniform(ctx, prop.sheetKey, col, prop.row, sx, sy, scale, 0.5, 1, flipX);
    }
  }

  private drawHeroPaperDoll(
    ctx: CanvasRenderingContext2D,
    hero: HeroRenderState,
    rx: number,
    ry: number,
    offsets: PaperDollOffsets
  ): void {
    const dir = hero.facing;
    const anchor = PAPER_DOLL_ANCHORS[dir];

    const frameCol = hero.isMoving
      ? WALK_SEQUENCE[Math.floor(hero.walkTime * WALK_FPS) % WALK_SEQUENCE.length]
      : 0;

    const southIdleBounds = SpriteProcessor.getBounds('hero_body_idle_walk', 0, 2);
    const heroScale = HERO_TARGET_HEIGHT_VPX / Math.max(1, southIdleBounds.sh);
    const swordScale = heroScale * SWORD_SCALE_RATIO;

    const bodyBounds = SpriteProcessor.getBounds('hero_body_idle_walk', frameCol, dir);
    const bodyH = bodyBounds.sh * heroScale;
    const bodyTopY = ry - bodyH;

    // Ground shadow (24 x 12 vpx, alpha 0.46)
    ctx.save();
    ctx.globalAlpha = HERO_SHADOW_ALPHA;
    SpriteProcessor.drawCell(
      ctx,
      'vfx_shadows_decals',
      0,
      0,
      rx - Math.round(HERO_SHADOW_W * 0.5),
      ry - Math.round(HERO_SHADOW_H * 0.5),
      HERO_SHADOW_W,
      HERO_SHADOW_H
    );
    ctx.restore();

    const drawCape = () => {
      SpriteProcessor.drawTrimmedUniform(
        ctx,
        'hero_cape_cloak',
        frameCol,
        dir,
        rx + anchor.capeDx,
        bodyTopY + bodyH * 0.34 + offsets.capeYOffset,
        heroScale,
        0.5,
        0
      );
    };

    const drawBody = () => {
      SpriteProcessor.drawTrimmedUniform(ctx, 'hero_body_idle_walk', frameCol, dir, rx, ry, heroScale, 0.5, 1);
    };

    const drawArmor = () => {
      SpriteProcessor.drawTrimmedUniform(
        ctx,
        'hero_armor_t1_tunic',
        frameCol,
        dir,
        rx,
        ry + offsets.armorYOffset,
        heroScale,
        0.5,
        1
      );
    };

    const drawHair = () => {
      SpriteProcessor.drawTrimmedUniform(
        ctx,
        'hero_hair_scarf',
        frameCol,
        dir,
        rx + anchor.hairDx,
        bodyTopY - 2 + offsets.hairYOffset,
        heroScale,
        0.5,
        0
      );
    };

    const drawSword = () => {
      SpriteProcessor.drawTrimmedUniform(
        ctx,
        'hero_weapon_sword',
        frameCol,
        dir,
        rx + anchor.handDx + anchor.hiltOx * HILT_SCALE_COMP,
        bodyTopY + bodyH * 0.56 + anchor.handDy + anchor.hiltOy * HILT_SCALE_COMP + offsets.swordYOffset,
        swordScale,
        0.5,
        0.5
      );
    };

    if (anchor.behindBody) {
      drawSword();
      drawBody();
      drawArmor();
      drawHair();
      drawCape();
    } else {
      drawCape();
      drawBody();
      drawArmor();
      drawHair();
      drawSword();
    }
  }

  private computeCandleFlicker(timeSec: number, phase: number): number {
    return (
      0.5 +
      0.3 * Math.sin(timeSec * 7.3 + phase) +
      0.2 * Math.sin(timeSec * 13.7 + phase * 2.1)
    );
  }

  /**
   * Layer A — Warm Daytime Ground Pools (drawn BEFORE actors/props with 'lighter'
   * using deep orange-amber #ff9123 -> #ff5a14 -> transparent so cobbles never clip to white).
   */
  private drawGroundLightPools(
    ctx: CanvasRenderingContext2D,
    world: SdfWorld,
    camLeft: number,
    camTop: number,
    viewW: number,
    viewH: number,
    timeSec: number
  ): void {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < world.props.length; i++) {
      const prop = world.props[i];
      if (prop.kind !== 'campfire' && prop.kind !== 'lantern' && prop.kind !== 'obelisk') {
        continue;
      }

      const sx = Math.round(prop.x - camLeft);
      const sy = Math.round(prop.y * Y_SCALE - camTop);
      if (sx < -96 || sx > viewW + 96 || sy < -96 || sy > viewH + 96) continue;

      if (prop.kind === 'campfire') {
        const flicker = this.computeCandleFlicker(timeSec, prop.phase);
        const r = 60 + flicker * 7;
        const alpha = 0.15 + flicker * 0.07;
        const grad = ctx.createRadialGradient(sx, sy, 4, sx, sy, r);
        grad.addColorStop(0, `rgba(255, 145, 35, ${alpha.toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(255, 90, 20, ${(alpha * 0.5).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255, 90, 20, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(Math.round(sx - r), Math.round(sy - r), Math.round(r * 2), Math.round(r * 2));
      } else if (prop.kind === 'lantern') {
        const flicker = this.computeCandleFlicker(timeSec, prop.phase);
        const lx = Math.round(sx + (prop.flipX ? -1 : 1) * 10);
        const ly = Math.round(sy + 2);
        const r = 26 + flicker * 4;
        const alpha = 0.10 + flicker * 0.05;
        const grad = ctx.createRadialGradient(lx, ly, 2, lx, ly, r);
        grad.addColorStop(0, `rgba(255, 145, 35, ${alpha.toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(255, 90, 20, ${(alpha * 0.45).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255, 90, 20, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(Math.round(lx - r), Math.round(ly - r), Math.round(r * 2), Math.round(r * 2));
      } else if (prop.kind === 'obelisk') {
        const r = 42 + Math.sin(timeSec * 2.4) * 5;
        const grad = ctx.createRadialGradient(sx, sy, 4, sx, sy, r);
        grad.addColorStop(0, 'rgba(56, 217, 255, 0.16)');
        grad.addColorStop(0.6, 'rgba(56, 217, 255, 0.07)');
        grad.addColorStop(1, 'rgba(56, 217, 255, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(Math.round(sx - r), Math.round(sy - r), Math.round(r * 2), Math.round(r * 2));
      }
    }

    ctx.restore();
  }

  /**
   * Layer B — Crisp Tracking Bulb Halo & Embers (drawn AFTER the prop).
   */
  private drawPropLightingAndParticles(
    ctx: CanvasRenderingContext2D,
    world: SdfWorld,
    camLeft: number,
    camTop: number,
    viewW: number,
    viewH: number,
    timeSec: number
  ): void {
    const bulbSwingDx = [0, 1.5, 3, 2] as const;

    for (let i = 0; i < world.props.length; i++) {
      const prop = world.props[i];
      if (prop.kind !== 'campfire' && prop.kind !== 'lantern') continue;

      const sx = Math.round(prop.x - camLeft);
      const baseSy = Math.round(prop.y * Y_SCALE - camTop);
      if (sx < -80 || sx > viewW + 80 || baseSy < -96 || baseSy > viewH + 80) continue;

      if (prop.kind === 'campfire') {
        const flameY = baseSy - 10;
        for (let e = 0; e < 8; e++) {
          const cycle = (timeSec * (0.62 + (e % 3) * 0.19) + e * 0.137) % 1;
          const ex = Math.round(
            sx + Math.sin(timeSec * 3.1 + e * 2.1) * (4 + cycle * 6) + (e - 3.5) * 1.4
          );
          const ey = Math.round(flameY - 4 - cycle * 32);
          const alpha = (1 - cycle) * 0.95;
          const size = e % 3 === 0 ? 1 : 2;
          ctx.fillStyle =
            e % 2 === 0
              ? `rgba(255, 218, 92, ${alpha.toFixed(2)})`
              : `rgba(255, 126, 42, ${alpha.toFixed(2)})`;
          ctx.fillRect(ex, ey, size, size);
        }
      } else if (prop.kind === 'lantern') {
        const col = this.getPropFrameCol(prop, timeSec);
        const dir = prop.flipX ? -1 : 1;
        const bulbX = sx + dir * (10 + (bulbSwingDx[col] ?? 0));
        const bulbY = baseSy - 25;
        const flicker = this.computeCandleFlicker(timeSec, prop.phase);
        const r = 10;
        const alpha = 0.12 + flicker * 0.06;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const grad = ctx.createRadialGradient(bulbX, bulbY, 1, bulbX, bulbY, r);
        grad.addColorStop(0, `rgba(255, 165, 62, ${alpha.toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(255, 102, 28, ${(alpha * 0.45).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255, 90, 20, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(Math.round(bulbX - r), Math.round(bulbY - r), Math.round(r * 2), Math.round(r * 2));
        ctx.restore();

        for (let f = 0; f < 2; f++) {
          const orbitAngle = timeSec * (1.8 + f * 0.7) + prop.phase + f * Math.PI;
          const orbitR = 6.5 + f * 2.5;
          const fx = Math.round(bulbX + Math.cos(orbitAngle) * orbitR);
          const fy = Math.round(bulbY + Math.sin(orbitAngle * 1.3) * (orbitR * 0.65));
          const fAlpha = 0.45 + 0.45 * Math.sin(timeSec * 5.2 + prop.phase + f * 2.4);
          ctx.fillStyle = `rgba(255, 224, 118, ${fAlpha.toFixed(2)})`;
          ctx.fillRect(fx, fy, 1, 1);
        }
      }
    }
  }

  private drawDebugOverlay(
    ctx: CanvasRenderingContext2D,
    world: SdfWorld,
    heroX: number,
    heroY: number,
    heroRadius: number,
    camLeft: number,
    camTop: number
  ): void {
    ctx.save();

    ctx.strokeStyle = 'rgba(110, 242, 165, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(
      Math.round(HUB_CENTER.x - camLeft),
      Math.round(HUB_CENTER.y * Y_SCALE - camTop),
      HUB_CENTER.radius,
      Math.round(HUB_CENTER.radius * Y_SCALE),
      0,
      0,
      Math.PI * 2
    );
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 107, 138, 0.6)';
    ctx.beginPath();
    ctx.ellipse(
      Math.round(BOSS_CLEARING.x - camLeft),
      Math.round(BOSS_CLEARING.y * Y_SCALE - camTop),
      BOSS_CLEARING.radius,
      Math.round(BOSS_CLEARING.radius * Y_SCALE),
      0,
      0,
      Math.PI * 2
    );
    ctx.stroke();

    ctx.strokeStyle = 'rgba(126, 227, 255, 0.85)';
    ctx.strokeRect(
      Math.round(world.dockRect.minX - camLeft) + 0.5,
      Math.round(world.dockRect.minY * Y_SCALE - camTop) + 0.5,
      Math.round(world.dockRect.maxX - world.dockRect.minX),
      Math.round((world.dockRect.maxY - world.dockRect.minY) * Y_SCALE)
    );

    ctx.strokeStyle = 'rgba(255, 179, 71, 0.85)';
    for (let i = 0; i < world.solidProps.length; i++) {
      const p = world.solidProps[i];
      ctx.beginPath();
      ctx.ellipse(
        Math.round(p.x - camLeft),
        Math.round(p.y * Y_SCALE - camTop),
        p.radius,
        Math.max(2, Math.round(p.radius * Y_SCALE)),
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();
    }

    const hx = Math.round(heroX - camLeft);
    const hy = Math.round(heroY * Y_SCALE - camTop);
    ctx.strokeStyle = '#6ef2a5';
    ctx.beginPath();
    ctx.ellipse(hx, hy, heroRadius, Math.max(2, Math.round(heroRadius * Y_SCALE)), 0, 0, Math.PI * 2);
    ctx.stroke();

    const n = world.sampleNormal(heroX, heroY);
    ctx.strokeStyle = '#ffe066';
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(Math.round(hx + n.nx * 24), Math.round(hy + n.ny * 24 * Y_SCALE));
    ctx.stroke();
    ctx.fillStyle = '#ffe066';
    ctx.fillRect(Math.round(hx + n.nx * 24) - 1, Math.round(hy + n.ny * 24 * Y_SCALE) - 1, 3, 3);

    ctx.restore();
  }
}
