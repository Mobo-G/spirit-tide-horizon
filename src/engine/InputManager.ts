export type TouchActionId =
  | 'attack'
  | 'parry'
  | 'dodge'
  | 'stance'
  | 'vent'
  | 'interact';

export interface TouchVisualState {
  joystickActive: boolean;
  /** Offset in CSS px relative to joystick rest center (clamped within left 45% safe zone) */
  originShiftX: number;
  originShiftY: number;
  /** Knob displacement in CSS px relative to active ring center */
  knobOffsetX: number;
  knobOffsetY: number;
  pressed: Record<TouchActionId, boolean>;
}

export interface InputSnapshot {
  moveX: number;
  moveY: number;
  buttons: Record<TouchActionId, boolean>;
  justPressed: Record<TouchActionId, boolean>;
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

export const JOYSTICK_OUTER_CSS = 112;
export const JOYSTICK_KNOB_CSS = 48;
export const JOYSTICK_MAX_TRAVEL_CSS = 26;
const JOYSTICK_DEADZONE_CSS = 8;
const BUTTON_HIT_SLOP_CSS = 8;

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
  private joystickRestEl: HTMLElement | null = null;
  private buttonElements = new Map<TouchActionId, HTMLElement>();

  private keys = new Set<string>();
  private stickPointerId: number | null = null;
  private stickOriginClientX = 0;
  private stickOriginClientY = 0;
  private stickShiftX = 0;
  private stickShiftY = 0;
  private stickKnobOffsetX = 0;
  private stickKnobOffsetY = 0;
  private stickVecX = 0;
  private stickVecY = 0;

  private buttonPointers = new Map<number, TouchActionId>();
  private buttonsDown = createActionFlags();
  private buttonsPrev = createActionFlags();

  private onTouchDebug?: (cx: number, cy: number, pointerType: string) => void;
  private onVisualChange?: (state: TouchVisualState) => void;
  private attached = false;

  constructor(options?: {
    onTouchDebug?: (cx: number, cy: number, pointerType: string) => void;
    onVisualChange?: (state: TouchVisualState) => void;
  }) {
    this.onTouchDebug = options?.onTouchDebug;
    this.onVisualChange = options?.onVisualChange;
  }

  public registerJoystickRest(el: HTMLElement | null): void {
    this.joystickRestEl = el;
  }

  public registerButtonElement(id: TouchActionId, el: HTMLElement | null): void {
    if (el) {
      this.buttonElements.set(id, el);
    } else {
      this.buttonElements.delete(id);
    }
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
    const changed =
      this.stickPointerId !== null ||
      this.buttonPointers.size > 0 ||
      this.stickKnobOffsetX !== 0 ||
      this.stickKnobOffsetY !== 0;

    this.stickPointerId = null;
    this.stickShiftX = 0;
    this.stickShiftY = 0;
    this.stickKnobOffsetX = 0;
    this.stickKnobOffsetY = 0;
    this.stickVecX = 0;
    this.stickVecY = 0;
    this.buttonPointers.clear();
    for (const id of ACTION_IDS) {
      this.buttonsDown[id] = false;
    }

    if (changed) {
      this.emitVisual();
    }
  }

  public getVisualState(): TouchVisualState {
    return {
      joystickActive: this.stickPointerId !== null,
      originShiftX: this.stickShiftX,
      originShiftY: this.stickShiftY,
      knobOffsetX: this.stickKnobOffsetX,
      knobOffsetY: this.stickKnobOffsetY,
      pressed: { ...this.buttonsDown },
    };
  }

  private emitVisual(): void {
    this.onVisualChange?.(this.getVisualState());
  }

  private hitTestButton(clientX: number, clientY: number): TouchActionId | null {
    let bestId: TouchActionId | null = null;
    let bestDist = Infinity;

    for (const [id, el] of this.buttonElements.entries()) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const radius = Math.max(rect.width, rect.height) * 0.5 + BUTTON_HIT_SLOP_CSS;
      const dist = Math.hypot(clientX - cx, clientY - cy);
      if (dist <= radius && dist < bestDist) {
        bestDist = dist;
        bestId = id;
      }
    }

    return bestId;
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.closest('[data-debug-hud="true"]') || target.closest('[data-top-controls="true"]'))
    ) {
      return;
    }
    if (!this.shellEl) return;

    const shellRect = this.shellEl.getBoundingClientRect();
    const relX = event.clientX - shellRect.left;
    const isLeftZone = relX <= shellRect.width * 0.45;

    this.onTouchDebug?.(
      Math.round(event.clientX),
      Math.round(event.clientY),
      event.pointerType
    );

    if (isLeftZone) {
      if (this.stickPointerId === null) {
        event.preventDefault();
        this.stickPointerId = event.pointerId;

        const halfOuter = JOYSTICK_OUTER_CSS * 0.5;
        const clampedX = Math.max(
          shellRect.left + halfOuter + 8,
          Math.min(shellRect.left + shellRect.width * 0.42, event.clientX)
        );
        const clampedY = Math.max(
          shellRect.top + halfOuter + 44,
          Math.min(shellRect.bottom - halfOuter - 8, event.clientY)
        );

        this.stickOriginClientX = clampedX;
        this.stickOriginClientY = clampedY;

        if (this.joystickRestEl) {
          const restRect = this.joystickRestEl.getBoundingClientRect();
          const restCx = restRect.left + restRect.width * 0.5;
          const restCy = restRect.top + restRect.height * 0.5;
          this.stickShiftX = clampedX - restCx;
          this.stickShiftY = clampedY - restCy;
        } else {
          this.stickShiftX = 0;
          this.stickShiftY = 0;
        }

        this.stickKnobOffsetX = 0;
        this.stickKnobOffsetY = 0;
        this.stickVecX = 0;
        this.stickVecY = 0;
        this.emitVisual();
      }
      return;
    }

    // Right 55% zone: test exact DOM getBoundingClientRect() hitboxes
    const hitId = this.hitTestButton(event.clientX, event.clientY);
    if (hitId) {
      event.preventDefault();
      this.buttonPointers.set(event.pointerId, hitId);
      this.buttonsDown[hitId] = true;
      if (event.pointerType === 'touch' && typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(8);
      }
      this.emitVisual();
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.stickPointerId) return;
    event.preventDefault();

    const dx = event.clientX - this.stickOriginClientX;
    const dy = event.clientY - this.stickOriginClientY;
    const dist = Math.hypot(dx, dy);

    if (dist <= JOYSTICK_DEADZONE_CSS) {
      this.stickKnobOffsetX = dx;
      this.stickKnobOffsetY = dy;
      this.stickVecX = 0;
      this.stickVecY = 0;
      this.emitVisual();
      return;
    }

    const clamped = Math.min(JOYSTICK_MAX_TRAVEL_CSS, dist);
    const nx = dx / dist;
    const ny = dy / dist;
    this.stickKnobOffsetX = nx * clamped;
    this.stickKnobOffsetY = ny * clamped;
    const mag = (clamped - JOYSTICK_DEADZONE_CSS) / (JOYSTICK_MAX_TRAVEL_CSS - JOYSTICK_DEADZONE_CSS);
    this.stickVecX = nx * Math.max(0, Math.min(1, mag));
    this.stickVecY = ny * Math.max(0, Math.min(1, mag));
    this.emitVisual();
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    this.releasePointer(event.pointerId);
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    this.releasePointer(event.pointerId);
  };

  private releasePointer(pointerId: number): void {
    let changed = false;

    if (pointerId === this.stickPointerId) {
      this.stickPointerId = null;
      this.stickShiftX = 0;
      this.stickShiftY = 0;
      this.stickKnobOffsetX = 0;
      this.stickKnobOffsetY = 0;
      this.stickVecX = 0;
      this.stickVecY = 0;
      changed = true;
    }

    const btnId = this.buttonPointers.get(pointerId);
    if (btnId) {
      this.buttonPointers.delete(pointerId);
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
      changed = true;
    }

    if (changed) {
      this.emitVisual();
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
    };
  }
}
