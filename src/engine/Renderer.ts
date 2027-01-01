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
import type { InputManager } from './InputManager';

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
const SWORD_SCALE_RATIO = 0.72;
const CAMERA_SPRING_K = 8.5;
const SHADOW_ALPHA = 0.42;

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
    input: InputManager,
    timeSec: number,
    alpha: number,
    showHitboxes: boolean
  ): void {
    // Enforce crisp nearest-neighbor scaling on EVERY render frame
    ctx.imageSmoothingEnabled = false;

    const camLeft = Math.floor(this.camX - viewW / 2);
    const camTop = Math.floor(this.camY * Y_SCALE - viewH / 2);

    // 1. Infinite deep ocean + 1:1 pre-baked island + animated foam/glints
    world.renderGroundAndOcean(ctx, this.camX, this.camY, viewW, viewH, timeSec);

    const heroWorldX = hero.prevX + (hero.x - hero.prevX) * alpha;
    const heroWorldY = hero.prevY + (hero.y - hero.prevY) * alpha;
    const heroScreenX = Math.round(heroWorldX - camLeft);
    const heroScreenY = Math.round(heroWorldY * Y_SCALE - camTop);

    // 2. Collect Y-sorted ground shadows, foliage, props, and hero
    const drawList: DrawableItem[] = [];

    // Ground decals / shadows pass for props
    for (let i = 0; i < world.props.length; i++) {
      const prop = world.props[i];
      const sx = Math.round(prop.x - camLeft);
      const sy = Math.round(prop.y * Y_SCALE - camTop);

      // Viewport culling with generous margin for tall trees
      if (sx < -96 || sx > viewW + 96 || sy < -120 || sy > viewH + 120) {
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

    // 3. Soft warm flicker glow around the Hub Campfire & Paper Lanterns
    this.drawWarmLightHalos(ctx, world, camLeft, camTop, viewW, viewH, timeSec);

    // 4. Optional Geometry Hitbox Overlay
    if (showHitboxes) {
      this.drawDebugOverlay(ctx, world, heroWorldX, heroWorldY, hero.radius, camLeft, camTop);
    }

    // 5. Virtual-pixel mobile touch controls
    input.renderTouchOverlay(ctx);
  }

  private drawPropShadow(
    ctx: CanvasRenderingContext2D,
    prop: WorldProp,
    sx: number,
    sy: number
  ): void {
    const sw = Math.max(8, Math.round(prop.radius * 2.4));
    const sh = Math.max(4, Math.round(prop.radius * 1.2));
    ctx.save();
    ctx.globalAlpha = SHADOW_ALPHA;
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

    // Fade canopy smoothly to 0.42 whenever hero stands behind (hero.y <= tree.y) and overlaps canopy rect
    const bounds = SpriteProcessor.getBounds(prop.sheetKey, 0, prop.row);
    const scale = prop.drawHeight / Math.max(1, bounds.sh);
    const drawW = Math.round(bounds.sw * scale);
    const drawH = Math.round(bounds.sh * scale);
    const left = treeScreenX - drawW * 0.5;
    const right = treeScreenX + drawW * 0.5;
    const top = treeScreenY - drawH;
    const bottom = treeScreenY - 8;

    const overlapping =
      heroWorldY <= prop.y &&
      heroScreenX + 10 >= left &&
      heroScreenX - 10 <= right &&
      heroScreenY >= top &&
      heroScreenY - 36 <= bottom &&
      Math.hypot(heroWorldX - prop.x, heroWorldY - prop.y) < 110;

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
    const col = prop.animated
      ? Math.floor(timeSec * prop.animFps + prop.phase) % 4
      : prop.col;

    const bounds = SpriteProcessor.getBounds(prop.sheetKey, col, prop.row);
    const scale = prop.drawHeight / Math.max(1, bounds.sh);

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

    // 1. Ground shadow (explicitly 22 x 11 vpx centered at (rx, ry), globalAlpha = 0.42)
    ctx.save();
    ctx.globalAlpha = SHADOW_ALPHA;
    SpriteProcessor.drawCell(ctx, 'vfx_shadows_decals', 0, 0, rx - 11, ry - 5, 22, 11);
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
        rx + anchor.handDx + anchor.hiltOx,
        bodyTopY + bodyH * 0.56 + anchor.handDy + anchor.hiltOy + offsets.swordYOffset,
        swordScale,
        0.5,
        0.5
      );
    };

    // Directional Z-Order Flip:
    //  NW(5), N(6), NE(7): Shadow -> Sword -> Body -> Armor -> Hair/Scarf -> Cape
    //  E(0), SE(1), S(2), SW(3), W(4): Shadow -> Cape -> Body -> Armor -> Hair/Scarf -> Sword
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

  private drawWarmLightHalos(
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
      if (prop.kind !== 'campfire' && prop.kind !== 'lantern') continue;

      const sx = Math.round(prop.x - camLeft);
      const sy = Math.round(prop.y * Y_SCALE - camTop) - 10;
      if (sx < -60 || sx > viewW + 60 || sy < -60 || sy > viewH + 60) continue;

      const flicker = 0.85 + Math.sin(timeSec * 8.5 + prop.phase) * 0.15;
      const r = (prop.kind === 'campfire' ? 38 : 22) * flicker;
      const grad = ctx.createRadialGradient(sx, sy, 2, sx, sy, r);
      grad.addColorStop(0, 'rgba(255, 200, 100, 0.22)');
      grad.addColorStop(1, 'rgba(255, 160, 50, 0)');
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = grad;
      ctx.fillRect(Math.round(sx - r), Math.round(sy - r), Math.round(r * 2), Math.round(r * 2));
      ctx.restore();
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

    // Hub 160px safe-zone ellipse (oblique Y_SCALE)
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

    // Small tip dot
    ctx.fillStyle = '#ffe066';
    ctx.fillRect(Math.round(hx + n.nx * 24) - 1, Math.round(hy + n.ny * 24 * Y_SCALE) - 1, 3, 3);

    ctx.restore();
  }
}
