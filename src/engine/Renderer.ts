import { PAPER_DOLL_ANCHORS } from '../data/PaperDollAnchors';
import type { Dir8 } from '../data/types';
import {
  BOSS_CLEARING,
  DOCK_RECT,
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

const TREE_SHADOW_W = 44;
const TREE_SHADOW_H = 18;
const TREE_SHADOW_ALPHA = 0.36;

/**
 * Verified 8-direction mapping:
 * East (+X) = 0, SE = 1, South (+Y) = 2, SW = 3,
 * West (-X) = 4, NW = 5, North (-Y) = 6, NE = 7.
 */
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

export class Renderer {
  public camX: number;
  public camY: number;
  private treeAlphas = new Map<string, number>();

  constructor(initialX: number, initialY: number) {
    this.camX = initialX;
    this.camY = initialY;
  }

  public snapCamera(x: number, y: number): void {
    this.camX = x;
    this.camY = y;
  }

  /**
   * Spring look-ahead camera (k = 8.5/s).
   */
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
    // Enforce crisp nearest-neighbor scaling on EVERY render frame
    ctx.imageSmoothingEnabled = false;

    const camLeft = Math.floor(this.camX - viewW / 2);
    const camTop = Math.floor(this.camY * Y_SCALE - viewH / 2);

    // 1. Infinite seamless deep ocean + 1:1 pre-baked continuous SDF island + glints/foam
    world.renderGroundAndOcean(ctx, this.camX, this.camY, viewW, viewH, timeSec);

    const heroWorldX = hero.prevX + (hero.x - hero.prevX) * alpha;
    const heroWorldY = hero.prevY + (hero.y - hero.prevY) * alpha;
    const heroScreenX = Math.round(heroWorldX - camLeft);
    const heroScreenY = Math.round(heroWorldY * Y_SCALE - camTop);

    // 2. Collect Y-sorted ground shadows, foliage, props, and hero
    const drawList: DrawableItem[] = [];

    for (let i = 0; i < world.props.length; i++) {
      const prop = world.props[i];
      const sx = Math.round(prop.x - camLeft);
      const sy = Math.round(prop.y * Y_SCALE - camTop);

      // Generous viewport cull margin for 84-94 vpx tall oak trees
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

      const canopyAlpha = this.computePropAlpha(prop, heroWorldX, heroWorldY, heroScreenX, heroScreenY, sx, sy);

      drawList.push({
        sortKey: prop.y,
        draw: () => {
          this.drawPropShadow(ctx, prop, sx, sy);
          this.drawProp(ctx, prop, sx, sy, timeSec, canopyAlpha);
        },
      });
    }

    // Hero Y-sorted entry
    drawList.push({
      sortKey: heroWorldY + 0.01,
      draw: () => this.drawHeroPaperDoll(ctx, hero, heroScreenX, heroScreenY, offsets),
    });

    drawList.sort((a, b) => a.sortKey - b.sortKey);
    for (let i = 0; i < drawList.length; i++) {
      drawList[i].draw();
    }

    // 3. Campfire embers + warm amber/gold halos + pulsing cyan Seal Obelisk aura
    this.drawPropLightingAndParticles(ctx, world, camLeft, camTop, viewW, viewH, timeSec);

    // 4. Optional Geometry Hitbox Overlay
    if (showHitboxes) {
      this.drawDebugOverlay(ctx, world, heroWorldX, heroWorldY, hero.radius, camLeft, camTop);
    }
  }

  private drawPropShadow(
    ctx: CanvasRenderingContext2D,
    prop: WorldProp,
    sx: number,
    sy: number
  ): void {
    let sw: number;
    let sh: number;
    let alpha: number;

    if (prop.kind === 'tree') {
      sw = TREE_SHADOW_W;
      sh = TREE_SHADOW_H;
      alpha = TREE_SHADOW_ALPHA;
    } else if (prop.kind === 'campfire') {
      sw = 34;
      sh = 14;
      alpha = 0.34;
    } else {
      sw = Math.max(10, Math.round(prop.radius * 2.4));
      sh = Math.max(5, Math.round(prop.radius * 1.2));
      alpha = 0.38;
    }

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

    const bounds = SpriteProcessor.getBounds(prop.sheetKey, 0, prop.row);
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

  private drawProp(
    ctx: CanvasRenderingContext2D,
    prop: WorldProp,
    sx: number,
    sy: number,
    timeSec: number,
    alpha: number
  ): void {
    let col = prop.col;
    if (prop.animated) {
      if (prop.animCols && prop.animCols.length > 0) {
        const idx = Math.floor(timeSec * prop.animFps + prop.phase) % prop.animCols.length;
        col = prop.animCols[idx];
      } else {
        col = Math.floor(timeSec * prop.animFps + prop.phase) % 4;
      }
    }

    const bounds = SpriteProcessor.getBounds(prop.sheetKey, col, prop.row);
    const scale = prop.drawWidth
      ? prop.drawWidth / Math.max(1, bounds.sw)
      : prop.drawHeight / Math.max(1, bounds.sh);

    if (alpha < 0.999) {
      ctx.save();
      ctx.globalAlpha = alpha;
      SpriteProcessor.drawTrimmedUniform(ctx, prop.sheetKey, col, prop.row, sx, sy, scale, 0.5, 1);
      ctx.restore();
    } else {
      SpriteProcessor.drawTrimmedUniform(ctx, prop.sheetKey, col, prop.row, sx, sy, scale, 0.5, 1);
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

    // Col 0 idle; 9 FPS Col 1->2->3->2 walk cycle
    const frameCol = hero.isMoving
      ? WALK_SEQUENCE[Math.floor(hero.walkTime * WALK_FPS) % WALK_SEQUENCE.length]
      : 0;

    // ONE uniform heroScale derived from South Idle body bounds (row=2, col=0)
    const southIdleBounds = SpriteProcessor.getBounds('hero_body_idle_walk', 0, 2);
    const heroScale = HERO_TARGET_HEIGHT_VPX / Math.max(1, southIdleBounds.sh);
    const swordScale = heroScale * SWORD_SCALE_RATIO;

    const bodyBounds = SpriteProcessor.getBounds('hero_body_idle_walk', frameCol, dir);
    const bodyH = bodyBounds.sh * heroScale;
    const bodyTopY = ry - bodyH;

    // 1. Ground shadow (24 x 12 vpx centered at (rx, ry), globalAlpha = 0.46)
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
      SpriteProcessor.drawTrimmedUniform(
        ctx,
        'hero_body_idle_walk',
        frameCol,
        dir,
        rx,
        ry,
        heroScale,
        0.5,
        1
      );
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

    // Directional Z-Order Flip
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

  private drawPropLightingAndParticles(
    ctx: CanvasRenderingContext2D,
    world: SdfWorld,
    camLeft: number,
    camTop: number,
    viewW: number,
    viewH: number,
    timeSec: number
  ): void {
    for (let i = 0; i < world.props.length; i++) {
      const prop = world.props[i];
      if (prop.kind !== 'campfire' && prop.kind !== 'lantern' && prop.kind !== 'obelisk') {
        continue;
      }

      const sx = Math.round(prop.x - camLeft);
      const baseSy = Math.round(prop.y * Y_SCALE - camTop);
      if (sx < -80 || sx > viewW + 80 || baseSy < -96 || baseSy > viewH + 80) continue;

      if (prop.kind === 'campfire') {
        // Warm flickering radial amber glow (radius 56 vpx, alpha 0.24)
        const sy = baseSy - 10;
        const flicker = 0.92 + Math.sin(timeSec * 9.5) * 0.05 + Math.sin(timeSec * 16.3) * 0.03;
        const r = 56 * flicker;
        const grad = ctx.createRadialGradient(sx, sy, 4, sx, sy, r);
        grad.addColorStop(0, 'rgba(255, 196, 86, 0.24)');
        grad.addColorStop(0.55, 'rgba(255, 132, 36, 0.12)');
        grad.addColorStop(1, 'rgba(255, 110, 20, 0)');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = grad;
        ctx.fillRect(Math.round(sx - r), Math.round(sy - r), Math.round(r * 2), Math.round(r * 2));
        ctx.restore();

        // 8 rising 2px orange/gold pixel ember particles
        for (let e = 0; e < 8; e++) {
          const cycle = (timeSec * (0.65 + (e % 3) * 0.18) + e * 0.137) % 1;
          const ex = Math.round(
            sx + Math.sin(timeSec * 3.2 + e * 2.1) * (4 + cycle * 6) + (e - 3.5) * 1.4
          );
          const ey = Math.round(sy - 4 - cycle * 34);
          const alpha = (1 - cycle) * 0.95;
          ctx.fillStyle =
            e % 2 === 0
              ? `rgba(255, 218, 92, ${alpha.toFixed(2)})`
              : `rgba(255, 126, 42, ${alpha.toFixed(2)})`;
          ctx.fillRect(ex, ey, 2, 2);
        }
      } else if (prop.kind === 'lantern') {
        // Soft golden hanging lantern glow halo (radius 28 vpx, alpha 0.22)
        const sy = baseSy - 28;
        const flicker = 0.94 + Math.sin(timeSec * 6.5 + prop.phase) * 0.06;
        const r = 28 * flicker;
        const grad = ctx.createRadialGradient(sx, sy, 2, sx, sy, r);
        grad.addColorStop(0, 'rgba(255, 224, 128, 0.22)');
        grad.addColorStop(0.6, 'rgba(255, 178, 72, 0.09)');
        grad.addColorStop(1, 'rgba(255, 150, 40, 0)');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = grad;
        ctx.fillRect(Math.round(sx - r), Math.round(sy - r), Math.round(r * 2), Math.round(r * 2));
        ctx.restore();
      } else if (prop.kind === 'obelisk') {
        // Subtle pulsing cyan aura around the Seal Obelisk
        const sy = baseSy - 32;
        const pulse = 0.5 + 0.5 * Math.sin(timeSec * 2.4);
        const r = 34 + pulse * 10;
        const grad = ctx.createRadialGradient(sx, sy, 4, sx, sy, r);
        grad.addColorStop(0, `rgba(92, 232, 255, ${(0.18 + pulse * 0.14).toFixed(2)})`);
        grad.addColorStop(1, 'rgba(40, 180, 220, 0)');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = grad;
        ctx.fillRect(Math.round(sx - r), Math.round(sy - r), Math.round(r * 2), Math.round(r * 2));
        ctx.restore();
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

    // Hub 160px safe-zone ellipse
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

    // Boss 260px clearing ellipse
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

    // Walkable dockRect
    ctx.strokeStyle = 'rgba(126, 227, 255, 0.85)';
    ctx.strokeRect(
      Math.round(DOCK_RECT.minX - camLeft) + 0.5,
      Math.round(DOCK_RECT.minY * Y_SCALE - camTop) + 0.5,
      Math.round(DOCK_RECT.maxX - DOCK_RECT.minX),
      Math.round((DOCK_RECT.maxY - DOCK_RECT.minY) * Y_SCALE)
    );

    // Solid prop circles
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

    // Hero green hurtbox
    const hx = Math.round(heroX - camLeft);
    const hy = Math.round(heroY * Y_SCALE - camTop);
    ctx.strokeStyle = '#6ef2a5';
    ctx.beginPath();
    ctx.ellipse(hx, hy, heroRadius, Math.max(2, Math.round(heroRadius * Y_SCALE)), 0, 0, Math.PI * 2);
    ctx.stroke();

    // Yellow SDF normal arrow at hero position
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
