import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_BIOME } from './data/biomes';
import { GameLoop } from './engine/GameLoop';
import { InputManager, type TouchVisualState } from './engine/InputManager';
import {
  Renderer,
  vecToDir8,
  type HeroRenderState,
  type PaperDollOffsets,
} from './engine/Renderer';
import { BOSS_CLEARING, HERO_SPAWN, SdfWorld } from './engine/SdfWorld';
import { SpriteProcessor } from './engine/SpriteProcessor';
import { PlatformBridge, type PlatformName } from './platform/PlatformBridge';
import { MobileDebugHud, type WarpTarget } from './ui/MobileDebugHud';
import { TouchControlsOverlay } from './ui/TouchControlsOverlay';

const VIRTUAL_H = 232;
const HERO_SPEED = 135;
const HERO_RADIUS = 8;

const DEFAULT_OFFSETS: PaperDollOffsets = {
  hairYOffset: 0,
  armorYOffset: 0,
  capeYOffset: 0,
  swordYOffset: 0,
};

const INITIAL_TOUCH_VISUAL: TouchVisualState = {
  joystickActive: false,
  originShiftX: 0,
  originShiftY: 0,
  knobOffsetX: 0,
  knobOffsetY: 0,
  pressed: {
    attack: false,
    parry: false,
    dodge: false,
    stance: false,
    vent: false,
    interact: false,
  },
};

function computeVirtualWidth(width: number, height: number): number {
  const safeH = Math.max(1, height);
  return Math.max(384, Math.min(520, Math.round(VIRTUAL_H * (width / safeH))));
}

export const App: React.FC = () => {
  const shellRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loopRef = useRef<GameLoop | null>(null);
  const worldRef = useRef<SdfWorld | null>(null);
  const inputRef = useRef<InputManager | null>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const virtualWRef = useRef<number>(412);
  const showHitboxesRef = useRef<boolean>(false);
  const offsetsRef = useRef<PaperDollOffsets>({ ...DEFAULT_OFFSETS });
  const timeRef = useRef<number>(0);

  const heroRef = useRef<HeroRenderState>({
    x: HERO_SPAWN.x,
    y: HERO_SPAWN.y,
    prevX: HERO_SPAWN.x,
    prevY: HERO_SPAWN.y,
    vx: 0,
    vy: 0,
    facing: 2, // South
    radius: HERO_RADIUS,
    walkTime: 0,
    isMoving: false,
  });

  const [fps, setFps] = useState(60);
  const [platformName, setPlatformName] = useState<PlatformName>(
    PlatformBridge.getPlatformName()
  );
  const [audioEnabled, setAudioEnabled] = useState<boolean>(
    PlatformBridge.isAudioEnabled()
  );
  const [userMuted, setUserMuted] = useState(false);
  const [bridgePaused, setBridgePaused] = useState<boolean>(PlatformBridge.isPaused());
  const [bridgePauseReason, setBridgePauseReason] = useState<string | null>(
    PlatformBridge.getPauseReason()
  );
  const [isPortrait, setIsPortrait] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false
  );
  const [showHitboxes, setShowHitboxes] = useState(false);
  const [paperDollOffsets, setPaperDollOffsets] = useState<PaperDollOffsets>({
    ...DEFAULT_OFFSETS,
  });
  const [virtualSizeText, setVirtualSizeText] = useState('412x232');
  const [heroPosText, setHeroPosText] = useState(`${HERO_SPAWN.x}, ${HERO_SPAWN.y} (S)`);
  const [lastTouchText, setLastTouchText] = useState<string>('');
  const [touchVisual, setTouchVisual] = useState<TouchVisualState>(INITIAL_TOUCH_VISUAL);

  useEffect(() => {
    showHitboxesRef.current = showHitboxes;
  }, [showHitboxes]);

  useEffect(() => {
    offsetsRef.current = paperDollOffsets;
  }, [paperDollOffsets]);

  const handleToggleAudioMute = useCallback(() => {
    setUserMuted((prev) => {
      const next = !prev;
      PlatformBridge.setUserMuted(next);
      return next;
    });
  }, []);

  const handleChangeOffset = useCallback((key: keyof PaperDollOffsets, delta: number) => {
    setPaperDollOffsets((prev) => ({
      ...prev,
      [key]: prev[key] + delta,
    }));
  }, []);

  const handleResetOffsets = useCallback(() => {
    setPaperDollOffsets({ ...DEFAULT_OFFSETS });
  }, []);

  const handleWarp = useCallback((target: WarpTarget) => {
    const hero = heroRef.current;
    const renderer = rendererRef.current;
    const world = worldRef.current;
    let tx: number = HERO_SPAWN.x;
    let ty: number = HERO_SPAWN.y;
    if (target === 'WARP_DOCK') {
      tx = -120;
      ty = world ? Math.round(world.shoreYAtDock + 48) : 660;
    } else if (target === 'WARP_BOSS') {
      tx = BOSS_CLEARING.x;
      ty = BOSS_CLEARING.y;
    }
    hero.x = tx;
    hero.y = ty;
    hero.prevX = tx;
    hero.prevY = ty;
    hero.vx = 0;
    hero.vy = 0;
    renderer?.snapCamera(tx, ty);
  }, []);

  // Track portrait orientation lock & ultrawide dynamic VIRTUAL_W
  useEffect(() => {
    const syncViewport = () => {
      const portrait = window.innerHeight > window.innerWidth;
      setIsPortrait(portrait);
      if (portrait) {
        inputRef.current?.resetAllPointers();
      }

      const shell = shellRef.current;
      const canvas = canvasRef.current;
      if (!shell || !canvas) return;
      const rect = shell.getBoundingClientRect();
      const nextW = computeVirtualWidth(rect.width, rect.height);

      // ONLY reassign canvas.width when integer VIRTUAL_W changes
      if (nextW !== virtualWRef.current || canvas.width !== nextW) {
        virtualWRef.current = nextW;
        canvas.width = nextW;
        if (canvas.height !== VIRTUAL_H) {
          canvas.height = VIRTUAL_H;
        }
        setVirtualSizeText(`${nextW}x${VIRTUAL_H}`);
      }
    };

    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', syncViewport);
    };
  }, []);

  // Prevent browser scrolling on wheel and reset pointers on blur
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
    };
    const onBlur = () => {
      inputRef.current?.resetAllPointers();
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Connect PlatformBridge lifecycle subscriptions
  useEffect(() => {
    setPlatformName(PlatformBridge.getPlatformName());

    const unsubPause = PlatformBridge.onPauseChange((paused, reason) => {
      setBridgePaused(paused);
      setBridgePauseReason(reason);
      if (paused) {
        inputRef.current?.resetAllPointers();
      }
    });

    const unsubAudio = PlatformBridge.onAudioChange((enabled) => {
      setAudioEnabled(enabled);
    });

    return () => {
      unsubPause();
      unsubAudio();
    };
  }, []);

  // Pause GameLoop and clear pointers on portrait lock or platform pause
  useEffect(() => {
    const loop = loopRef.current;
    if (!loop) return;
    if (isPortrait || bridgePaused) {
      inputRef.current?.resetAllPointers();
      loop.pause();
    } else {
      loop.resume();
    }
  }, [isPortrait, bridgePaused]);

  // Boot SpriteProcessor, SdfWorld, InputManager, Renderer, and 60 Hz GameLoop
  useEffect(() => {
    const shell = shellRef.current;
    const canvas = canvasRef.current;
    if (!shell || !canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;

    const initialRect = shell.getBoundingClientRect();
    const initialW = computeVirtualWidth(initialRect.width, initialRect.height);
    virtualWRef.current = initialW;
    canvas.width = initialW;
    canvas.height = VIRTUAL_H;
    setVirtualSizeText(`${initialW}x${VIRTUAL_H}`);

    void SpriteProcessor.startLoading();

    const world = new SdfWorld(DEFAULT_BIOME);
    const input = new InputManager({
      onTouchDebug: (cx, cy, pointerType) => {
        setLastTouchText(`${cx}, ${cy} px (${pointerType})`);
      },
      onVisualChange: (state) => {
        setTouchVisual(state);
      },
    });
    input.attach(shell);

    const renderer = new Renderer(HERO_SPAWN.x, HERO_SPAWN.y);

    worldRef.current = world;
    inputRef.current = input;
    rendererRef.current = renderer;

    let hudTick = 0;
    const DIR_LABELS = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'] as const;

    const loop = new GameLoop({
      update: (dtFixed) => {
        timeRef.current += dtFixed;
        const hero = heroRef.current;
        hero.prevX = hero.x;
        hero.prevY = hero.y;

        const snap = input.sample();
        const mag = Math.hypot(snap.moveX, snap.moveY);

        if (mag > 0.01) {
          hero.vx = snap.moveX * HERO_SPEED;
          hero.vy = snap.moveY * HERO_SPEED;
          hero.facing = vecToDir8(snap.moveX, snap.moveY, hero.facing);
          hero.isMoving = true;
          hero.walkTime += dtFixed * Math.max(0.55, mag);

          const moved = world.moveWithCollision(
            hero.x,
            hero.y,
            hero.vx * dtFixed,
            hero.vy * dtFixed,
            hero.radius
          );
          hero.x = moved.x;
          hero.y = moved.y;
        } else {
          hero.vx = 0;
          hero.vy = 0;
          hero.isMoving = false;
          hero.walkTime = 0;
          const resolved = world.resolvePropCollisions(hero.x, hero.y, hero.radius);
          hero.x = resolved.x;
          hero.y = resolved.y;
        }

        renderer.updateCamera(hero.x, hero.y, hero.vx, hero.vy, dtFixed);

        hudTick += 1;
        if (hudTick >= 15) {
          hudTick = 0;
          const d = world.sampleSdf(hero.x, hero.y);
          setHeroPosText(
            `${Math.round(hero.x)}, ${Math.round(hero.y)} (${DIR_LABELS[hero.facing]}) D=${d.toFixed(2)}`
          );
        }
      },
      render: (alpha) => {
        renderer.renderFrame(
          ctx,
          virtualWRef.current,
          VIRTUAL_H,
          world,
          heroRef.current,
          offsetsRef.current,
          timeRef.current,
          alpha,
          showHitboxesRef.current
        );
      },
      onFps: (nextFps) => {
        setFps(nextFps);
      },
    });

    loopRef.current = loop;
    loop.start();
    if (window.innerHeight > window.innerWidth || PlatformBridge.isPaused()) {
      loop.pause();
    }

    return () => {
      loop.stop();
      loopRef.current = null;
      input.detach();
      inputRef.current = null;
      world.dispose();
      worldRef.current = null;
      rendererRef.current = null;
    };
  }, []);

  void userMuted;

  return (
    <main ref={shellRef} className="game-shell">
      <canvas
        ref={canvasRef}
        className="pixel-canvas"
        width={412}
        height={VIRTUAL_H}
        aria-label="Spirit-Tide Horizon game viewport"
      />

      <div className="biome-pill" aria-live="polite">
        {DEFAULT_BIOME.name} • {DEFAULT_BIOME.baseTempC}°C
      </div>

      <TouchControlsOverlay
        inputManagerRef={inputRef}
        visualState={touchVisual}
        visible={!isPortrait && !bridgePaused}
      />

      <MobileDebugHud
        fps={fps}
        platformName={platformName}
        audioEnabled={audioEnabled}
        showHitboxes={showHitboxes}
        onToggleHitboxes={setShowHitboxes}
        onToggleAudioMute={handleToggleAudioMute}
        paperDollOffsets={paperDollOffsets}
        onChangePaperDollOffset={handleChangeOffset}
        onResetPaperDollOffsets={handleResetOffsets}
        onWarp={handleWarp}
        heroPosText={heroPosText}
        lastTouchOverride={lastTouchText || undefined}
        virtualSizeText={virtualSizeText}
      />

      {isPortrait && (
        <div className="overlay-fullscreen" role="alert">
          <div className="rotate-icon" aria-hidden="true" />
          <h1 className="overlay-title">Rotate Phone to Landscape</h1>
          <p className="overlay-subtitle">
            Spirit-Tide Horizon is locked to landscape view. Gameplay is paused until rotated.
          </p>
        </div>
      )}

      {!isPortrait && bridgePaused && (
        <div className="overlay-fullscreen" role="status">
          <h1 className="overlay-title">Paused</h1>
          <p className="overlay-subtitle">
            {bridgePauseReason === 'ad'
              ? 'Ad break in progress...'
              : 'Window inactive. Return to resume.'}
          </p>
        </div>
      )}
    </main>
  );
};

export default App;
