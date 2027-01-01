import React, { useEffect, useState } from 'react';
import {
  JOYSTICK_KNOB_CSS,
  JOYSTICK_MAX_TRAVEL_CSS,
  JOYSTICK_OUTER_CSS,
  UI_CONTROL_CELLS,
  type InputManager,
  type TouchActionId,
  type TouchVisualState,
} from '../engine/InputManager';
import { SpriteProcessor } from '../engine/SpriteProcessor';

interface ControlIconMap {
  joystickRing: string | null;
  joystickKnob: string | null;
  attack: string | null;
  parry: string | null;
  dodge: string | null;
  stance: string | null;
  vent: string | null;
  interact: string | null;
}

interface ActionButtonSpec {
  id: TouchActionId;
  label: string;
  size: number;
  right: number;
  bottom: number;
}

const ACTION_BUTTONS: ActionButtonSpec[] = [
  { id: 'attack', label: 'Attack', size: 70, right: 16, bottom: 16 },
  { id: 'parry', label: 'Parry', size: 56, right: 14, bottom: 98 },
  { id: 'dodge', label: 'Dodge', size: 56, right: 98, bottom: 14 },
  { id: 'interact', label: 'Interact', size: 48, right: 92, bottom: 84 },
  { id: 'stance', label: 'Stance', size: 48, right: 158, bottom: 48 },
  { id: 'vent', label: 'Vent', size: 48, right: 78, bottom: 144 },
];

export interface TouchControlsOverlayProps {
  inputManagerRef: React.MutableRefObject<InputManager | null>;
  visualState: TouchVisualState;
  visible: boolean;
}

function loadIcons(): ControlIconMap {
  return {
    joystickRing: SpriteProcessor.getCellDataUrl(
      'ui_mobile_controls',
      UI_CONTROL_CELLS.joystickRing.col,
      UI_CONTROL_CELLS.joystickRing.row,
      true
    ),
    joystickKnob: SpriteProcessor.getCellDataUrl(
      'ui_mobile_controls',
      UI_CONTROL_CELLS.joystickKnob.col,
      UI_CONTROL_CELLS.joystickKnob.row,
      true
    ),
    attack: SpriteProcessor.getCellDataUrl(
      'ui_mobile_controls',
      UI_CONTROL_CELLS.attack.col,
      UI_CONTROL_CELLS.attack.row,
      true
    ),
    parry: SpriteProcessor.getCellDataUrl(
      'ui_mobile_controls',
      UI_CONTROL_CELLS.parry.col,
      UI_CONTROL_CELLS.parry.row,
      true
    ),
    dodge: SpriteProcessor.getCellDataUrl(
      'ui_mobile_controls',
      UI_CONTROL_CELLS.dodge.col,
      UI_CONTROL_CELLS.dodge.row,
      true
    ),
    stance: SpriteProcessor.getCellDataUrl(
      'ui_mobile_controls',
      UI_CONTROL_CELLS.stance.col,
      UI_CONTROL_CELLS.stance.row,
      true
    ),
    vent: SpriteProcessor.getCellDataUrl(
      'ui_mobile_controls',
      UI_CONTROL_CELLS.vent.col,
      UI_CONTROL_CELLS.vent.row,
      true
    ),
    interact: SpriteProcessor.getCellDataUrl(
      'ui_mobile_controls',
      UI_CONTROL_CELLS.interact.col,
      UI_CONTROL_CELLS.interact.row,
      true
    ),
  };
}

export const TouchControlsOverlay: React.FC<TouchControlsOverlayProps> = ({
  inputManagerRef,
  visualState,
  visible,
}) => {
  const [icons, setIcons] = useState<ControlIconMap>(() => loadIcons());

  useEffect(() => {
    const unsub = SpriteProcessor.onReady(() => {
      setIcons(loadIcons());
    });
    return unsub;
  }, []);

  if (!visible) return null;

  const pixelImgStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    imageRendering: 'pixelated',
    display: 'block',
    userSelect: 'none',
    pointerEvents: 'none',
  };

  const knobDist = Math.hypot(visualState.knobOffsetX, visualState.knobOffsetY);
  const knobScale = knobDist > JOYSTICK_MAX_TRAVEL_CSS ? JOYSTICK_MAX_TRAVEL_CSS / knobDist : 1;
  const clampedKnobX = visualState.knobOffsetX * knobScale;
  const clampedKnobY = visualState.knobOffsetY * knobScale;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 25,
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
      aria-hidden="true"
    >
      {/* Bottom-left Dynamic Native-Resolution Bronze Joystick (112px ring, 48px knob) */}
      <div
        ref={(el) => {
          inputManagerRef.current?.registerJoystickRest(el);
        }}
        style={{
          position: 'absolute',
          left: 'calc(20px + var(--safe-left))',
          bottom: 'calc(18px + var(--safe-bottom))',
          width: `${JOYSTICK_OUTER_CSS}px`,
          height: `${JOYSTICK_OUTER_CSS}px`,
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            opacity: visualState.joystickActive ? 0.94 : 0.88,
            transform: `translate(${visualState.originShiftX}px, ${visualState.originShiftY}px)`,
            transition: visualState.joystickActive ? 'none' : 'transform 120ms ease-out',
            filter: 'drop-shadow(0 3px 6px rgba(0, 0, 0, 0.48))',
          }}
        >
          {icons.joystickRing && (
            <img src={icons.joystickRing} alt="" draggable={false} style={pixelImgStyle} />
          )}
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              width: `${JOYSTICK_KNOB_CSS}px`,
              height: `${JOYSTICK_KNOB_CSS}px`,
              transform: `translate(calc(-50% + ${clampedKnobX}px), calc(-50% + ${clampedKnobY}px))`,
              transition: visualState.joystickActive ? 'none' : 'transform 110ms ease-out',
            }}
          >
            {icons.joystickKnob && (
              <img src={icons.joystickKnob} alt="" draggable={false} style={pixelImgStyle} />
            )}
          </div>
        </div>
      </div>

      {/* Bottom-right Native-Resolution Action Arc */}
      {ACTION_BUTTONS.map((btn) => {
        const src = icons[btn.id];
        const pressed = visualState.pressed[btn.id];
        return (
          <div
            key={btn.id}
            ref={(el) => {
              inputManagerRef.current?.registerButtonElement(btn.id, el);
            }}
            style={{
              position: 'absolute',
              right: `calc(${btn.right}px + var(--safe-right))`,
              bottom: `calc(${btn.bottom}px + var(--safe-bottom))`,
              width: `${btn.size}px`,
              height: `${btn.size}px`,
              opacity: pressed ? 1 : 0.88,
              transform: pressed ? 'scale(0.90)' : 'scale(1)',
              transition: 'transform 65ms ease-out, opacity 65ms ease-out',
              filter: pressed
                ? 'brightness(1.22) drop-shadow(0 0 8px rgba(255, 224, 130, 0.72))'
                : 'drop-shadow(0 3px 6px rgba(0, 0, 0, 0.45))',
              pointerEvents: 'none',
            }}
          >
            {src && <img src={src} alt={btn.label} draggable={false} style={pixelImgStyle} />}
          </div>
        );
      })}
    </div>
  );
};
