import { SpriteProcessor } from './SpriteProcessor';

export type TouchActionId =
  | 'attack'
  | 'parry'
  | 'dodge'
  | 'stance'
  | 'vent'
  | 'interact';

export interface TouchButtonLayout {
  id: TouchActionId;
  label: string;
  row: number;
  col: number;
  /** Center X in virtual canvas px */
  cx: number;
  /** Center Y in virtual canvas px */
  cy: number;
  /** Diameter in virtual canvas px */
  size: number;
  /** Active touch hit radius (size/2 + 6 vpx hit slop) */
  hitRadius: number;
}

export interface InputSnapshot {
  moveX: number;
  moveY: number;
  buttons: Record<TouchActionId, boolean>;
  justPressed: Record<TouchActionId, boolean>;
  lastVirtualTouch: { x: number; y: number } | null;
}

/** Exact (row, col) map for ui_mobile_controls.png */
export const UI_CONTROL_CELLS = {
  joystickRing: { row: 0, col: 0 },
  joystickKnob: { row: 0, col: 1 },
  attack: { row: 0, col: 2 },
  parry: { row: 0, col: 3 },
  dodge: { row: 1, col: 0 },
  stance: { row: 1, col: 1 },
  vent: { row: 1, col: 2 },
  interact: { row: 1, col: 3 },
  potion: { row: 2, col: 0 },
  trap: { row: 2, col: 1 },
  lockOn: { row: 2, col: 2 },
  anchor: { row: 2, col: 3 },
  bag: { row: 3, col: 0 },
  map: { row: 3, col: 1 },
  settings: { row: 3, col: 2 },
  pause: { row: 3, col: 3 },
} as const;

const JOYSTICK_OUTER_RADIUS = 32;
const JOYSTICK_KNOB_RADIUS = 13;
const JOYSTICK_DEADZONE = 5;
const JOYSTICK_MAX_TRAVEL = 26;
const SAFE_PADDING_VPX = 8;
const HIT_SLOP_VPX = 6;

const ACTION_IDS: TouchActionId[] = [
  'attack',
  'parry',
  'dodge',
  'stance',
  'vent',
  'interact',
];

function createActionFlags(): Record<TouchActionId, boolean> {
  return {
    attack: false,
    parry: false,
    dodge: false,
    stance: false,
    vent: false,
    interact: false,
  };
}

export class InputManager {
  private shellEl: HTMLElement | null = null;
  private virtualW = 512;
  private virtualH = 288;

  private keys = new Set<string>();
  private stickPointerId: number | null = null;
  private stickOriginX = 0;
  private stickOriginY = 0;
  private stickKnobX = 0;
  private stickKnobY = 0;
  private stickVecX = 0;
  private stickVecY = 0;

  private buttonPointers = new Map<number, TouchActionId>();
  private buttonsDown = createActionFlags();
  private buttonsPrev = createActionFlags();
  private lastVirtualTouch: { x: number; y: number } | null = null;
  private onTouchDebug?: (vx: number, vy: number, pointerType: string) => void;

  private buttonLayouts: TouchButtonLayout[] = [];
  private attached = false;

  constructor(options?: {
    onTouchDebug?: (vx: number, vy: number, pointerType: string) => void;
  }) {
    this.onTouchDebug = options?.onTouchDebug;
    this.recomputeButtonLayouts();
  }

  public setVirtualSize(virtualW: number, virtualH: number): void {
    if (this.virtualW === virtualW && this.virtualH === virtualH) return;
    this.virtualW = virtualW;
    this.virtualH = virtualH;
    this.recomputeButtonLayouts();
  }

  public attach(shellEl: HTMLElement): void {
    if (this.attached) this.detach();
    this.shellEl = shellEl;
    this.attached = true;

    shellEl.addEventListener('pointerdown', this.handlePointerDown, { passive: false });
    window.addEventListener('pointermove', this.handlePointerMove, { passive: false });
    window.addEventListener('pointerup', this.handlePointerUp, { passive: false });
    window.addEventListener('pointercancel', this.handlePointerCancel, { passive: false });
    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);
  }

  public detach(): void {
    if (!this.attached) return;
    this.attached = false;

    this.shellEl?.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerCancel);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);

    this.resetAllPointers();
    this.keys.clear();
    this.shellEl = null;
  }

  public resetAllPointers(): void {
    this.stickPointerId = null;
    this.stickVecX = 0;
    this.stickVecY = 0;
    this.stickKnobX = this.stickOriginX;
    this.stickKnobY = this.stickOriginY;
    this.buttonPointers.clear();
    for (const id of ACTION_IDS) {
      this.buttonsDown[id] = false;
    }
  }

  public getButtonLayouts(): readonly TouchButtonLayout[] {
    return this.buttonLayouts;
  }

  public isJoystickActive(): boolean {
    return this.stickPointerId !== null;
  }

  private recomputeButtonLayouts(): void {
    const right = this.virtualW - SAFE_PADDING_VPX;
    const bottom = this.virtualH - SAFE_PADDING_VPX;

    // Ergonomic bottom-right arc (Attack 40, Parry & Dodge 32, Stance/Vent/Interact 26)
    const atkSize = 40;
    const midSize = 32;
    const smSize = 26;

    const specs: Array<{
      id: TouchActionId;
      label: string;
      cell: { row: number; col: number };
      cx: number;
      cy: number;
      size: number;
    }> = [
      {
        id: 'attack',
        label: 'ATK',
        cell: UI_CONTROL_CELLS.attack,
        cx: right - 26,
        cy: bottom - 26,
        size: atkSize,
      },
      {
        id: 'dodge',
        label: 'DDG',
        cell: UI_CONTROL_CELLS.dodge,
        cx: right - 68,
        cy: bottom - 20,
        size: midSize,
      },
      {
        id: 'parry',
        label: 'PRY',
        cell: UI_CONTROL_CELLS.parry,
        cx: right - 20,
        cy: bottom - 70,
        size: midSize,
      },
      {
        id: 'interact',
        label: 'ACT',
        cell: UI_CONTROL_CELLS.interact,
        cx: right - 62,
        cy: bottom - 60,
        size: smSize,
      },
      {
        id: 'stance',
        label: 'STN',
        cell: UI_CONTROL_CELLS.stance,
        cx: right - 98,
        cy: bottom - 34,
        size: smSize,
      },
      {
        id: 'vent',
        label: 'VNT',
        cell: UI_CONTROL_CELLS.vent,
        cx: right - 54,
        cy: bottom - 96,
        size: smSize,
      },
    ];

    this.buttonLayouts = specs.map((s) => ({
      id: s.id,
      label: s.label,
      row: s.cell.row,
      col: s.cell.col,
      cx: s.cx,
      cy: s.cy,
      size: s.size,
      hitRadius: s.size * 0.5 + HIT_SLOP_VPX,
    }));
  }

  private toVirtualCoords(clientX: number, clientY: number): { vx: number; vy: number } {
    if (!this.shellEl) return { vx: clientX, vy: clientY };
    const rect = this.shellEl.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const vx = ((clientX - rect.left) / w) * this.virtualW;
    const vy = ((clientY - rect.top) / h) * this.virtualH;
    return { vx, vy };
  }

  private hitTestButton(vx: number, vy: number): TouchButtonLayout | null {
    for (let i = 0; i < this.buttonLayouts.length; i++) {
      const btn = this.buttonLayouts[i];
      const d = Math.hypot(vx - btn.cx, vy - btn.cy);
      if (d <= btn.hitRadius) {
        return btn;
      }
    }
    return null;
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target && target.closest('[data-debug-hud="true"]')) {
      return;
    }

    const { vx, vy } = this.toVirtualCoords(event.clientX, event.clientY);
    this.lastVirtualTouch = { x: Math.round(vx), y: Math.round(vy) };
    this.onTouchDebug?.(this.lastVirtualTouch.x, this.lastVirtualTouch.y, event.pointerType);

    const isLeftZone = vx <= this.virtualW * 0.45;
    if (isLeftZone) {
      if (this.stickPointerId === null) {
        event.preventDefault();
        this.stickPointerId = event.pointerId;
        this.stickOriginX = Math.max(
          JOYSTICK_OUTER_RADIUS + 4,
          Math.min(this.virtualW * 0.42, vx)
        );
        this.stickOriginY = Math.max(
          JOYSTICK_OUTER_RADIUS + 20,
          Math.min(this.virtualH - JOYSTICK_OUTER_RADIUS - 4, vy)
        );
        this.stickKnobX = this.stickOriginX;
        this.stickKnobY = this.stickOriginY;
        this.stickVecX = 0;
        this.stickVecY = 0;
      }
      return;
    }

    // Right 55% zone: test ergonomic touch buttons
    const hit = this.hitTestButton(vx, vy);
    if (hit) {
      event.preventDefault();
      this.buttonPointers.set(event.pointerId, hit.id);
      this.buttonsDown[hit.id] = true;
      if (event.pointerType === 'touch' && typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(8);
      }
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.stickPointerId) return;
    event.preventDefault();

    const { vx, vy } = this.toVirtualCoords(event.clientX, event.clientY);
    const dx = vx - this.stickOriginX;
    const dy = vy - this.stickOriginY;
    const dist = Math.hypot(dx, dy);

    if (dist <= JOYSTICK_DEADZONE) {
      this.stickKnobX = this.stickOriginX + dx;
      this.stickKnobY = this.stickOriginY + dy;
      this.stickVecX = 0;
      this.stickVecY = 0;
      return;
    }

    const clamped = Math.min(JOYSTICK_MAX_TRAVEL, dist);
    const nx = dx / dist;
    const ny = dy / dist;
    this.stickKnobX = this.stickOriginX + nx * clamped;
    this.stickKnobY = this.stickOriginY + ny * clamped;
    const mag = (clamped - JOYSTICK_DEADZONE) / (JOYSTICK_MAX_TRAVEL - JOYSTICK_DEADZONE);
    this.stickVecX = nx * Math.max(0, Math.min(1, mag));
    this.stickVecY = ny * Math.max(0, Math.min(1, mag));
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    this.releasePointer(event.pointerId);
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    this.releasePointer(event.pointerId);
  };

  private releasePointer(pointerId: number): void {
    if (pointerId === this.stickPointerId) {
      this.stickPointerId = null;
      this.stickVecX = 0;
      this.stickVecY = 0;
      this.stickKnobX = this.stickOriginX;
      this.stickKnobY = this.stickOriginY;
    }

    const btnId = this.buttonPointers.get(pointerId);
    if (btnId) {
      this.buttonPointers.delete(pointerId);
      // Only clear if no other active pointer holds this same action
      let stillHeld = false;
      for (const held of this.buttonPointers.values()) {
        if (held === btnId) {
          stillHeld = true;
          break;
        }
      }
      if (!stillHeld) {
        this.buttonsDown[btnId] = false;
      }
    }
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (
      event.code === 'Space' ||
      event.code === 'ArrowUp' ||
      event.code === 'ArrowDown' ||
      event.code === 'ArrowLeft' ||
      event.code === 'ArrowRight'
    ) {
      event.preventDefault();
    }
    this.keys.add(event.code);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private readGamepadStick(): { x: number; y: number } {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return { x: 0, y: 0 };
    }
    const pads = navigator.getGamepads();
    for (const pad of pads) {
      if (!pad || !pad.connected) continue;
      const ax = pad.axes[0] ?? 0;
      const ay = pad.axes[1] ?? 0;
      const mag = Math.hypot(ax, ay);
      if (mag > 0.18) {
        const scaled = Math.min(1, (mag - 0.18) / 0.82);
        return { x: (ax / mag) * scaled, y: (ay / mag) * scaled };
      }
    }
    return { x: 0, y: 0 };
  }

  public sample(): InputSnapshot {
    let moveX = this.stickVecX;
    let moveY = this.stickVecY;

    // Desktop WASD / Arrows fallback
    let kx = 0;
    let ky = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) ky -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) ky += 1;
    if (kx !== 0 || ky !== 0) {
      const len = Math.hypot(kx, ky);
      moveX = kx / len;
      moveY = ky / len;
    } else if (moveX === 0 && moveY === 0) {
      const gp = this.readGamepadStick();
      moveX = gp.x;
      moveY = gp.y;
    }

    const buttons = createActionFlags();
    const justPressed = createActionFlags();

    for (const id of ACTION_IDS) {
      const keyDown =
        (id === 'attack' && (this.keys.has('KeyJ') || this.keys.has('Space'))) ||
        (id === 'parry' && this.keys.has('KeyK')) ||
        (id === 'dodge' && (this.keys.has('ShiftLeft') || this.keys.has('KeyL'))) ||
        (id === 'interact' && this.keys.has('KeyE')) ||
        (id === 'stance' && this.keys.has('KeyQ')) ||
        (id === 'vent' && this.keys.has('KeyR'));

      buttons[id] = this.buttonsDown[id] || keyDown;
      justPressed[id] = buttons[id] && !this.buttonsPrev[id];
      this.buttonsPrev[id] = buttons[id];
    }

    return {
      moveX,
      moveY,
      buttons,
      justPressed,
      lastVirtualTouch: this.lastVirtualTouch,
    };
  }

  /**
   * Draws virtual-pixel-sized dynamic floating joystick & ergonomic action buttons.
   */
  public renderTouchOverlay(ctx: CanvasRenderingContext2D): void {
    // Left floating joystick (visible dynamically while held, subtle hint ring when idle)
    const ringDiam = JOYSTICK_OUTER_RADIUS * 2;
    const knobDiam = JOYSTICK_KNOB_RADIUS * 2;

    if (this.stickPointerId !== null) {
      ctx.save();
      ctx.globalAlpha = 0.72;
      SpriteProcessor.drawCell(
        ctx,
        'ui_mobile_controls',
        UI_CONTROL_CELLS.joystickRing.col,
        UI_CONTROL_CELLS.joystickRing.row,
        this.stickOriginX - JOYSTICK_OUTER_RADIUS,
        this.stickOriginY - JOYSTICK_OUTER_RADIUS,
        ringDiam,
        ringDiam
      );
      ctx.globalAlpha = 0.92;
      SpriteProcessor.drawCell(
        ctx,
        'ui_mobile_controls',
        UI_CONTROL_CELLS.joystickKnob.col,
        UI_CONTROL_CELLS.joystickKnob.row,
        this.stickKnobX - JOYSTICK_KNOB_RADIUS,
        this.stickKnobY - JOYSTICK_KNOB_RADIUS,
        knobDiam,
        knobDiam
      );
      ctx.restore();
    } else {
      // Subtle translucent rest indicator in bottom-left safe area
      ctx.save();
      ctx.globalAlpha = 0.24;
      SpriteProcessor.drawCell(
        ctx,
        'ui_mobile_controls',
        UI_CONTROL_CELLS.joystickRing.col,
        UI_CONTROL_CELLS.joystickRing.row,
        SAFE_PADDING_VPX + 6,
        this.virtualH - SAFE_PADDING_VPX - ringDiam - 6,
        ringDiam,
        ringDiam
      );
      ctx.restore();
    }

    // Right ergonomic arc buttons
    for (let i = 0; i < this.buttonLayouts.length; i++) {
      const btn = this.buttonLayouts[i];
      const pressed = this.buttonsDown[btn.id];
      const drawSize = pressed ? btn.size - 2 : btn.size;
      const half = drawSize * 0.5;

      ctx.save();
      ctx.globalAlpha = pressed ? 0.96 : 0.76;
      SpriteProcessor.drawCell(
        ctx,
        'ui_mobile_controls',
        btn.col,
        btn.row,
        btn.cx - half,
        btn.cy - half,
        drawSize,
        drawSize
      );

      if (pressed) {
        ctx.strokeStyle = 'rgba(255, 244, 179, 0.9)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(Math.round(btn.cx), Math.round(btn.cy), half + 1, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}
