import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GameLoop } from './engine/GameLoop';
import { PlatformBridge, type PlatformName } from './platform/PlatformBridge';
import { MobileDebugHud } from './ui/MobileDebugHud';

const VIRTUAL_WIDTH = 512;
const VIRTUAL_HEIGHT = 288;
const TILE_SIZE = 16;

interface TestOrb {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
}

interface SimState {
  time: number;
  prevTime: number;
  sunX: number;
  sunY: number;
  prevSunX: number;
  prevSunY: number;
  testOrbs: TestOrb[];
  prevTestOrbs: Array<{ x: number; y: number }>;
}

const ORB_COLORS = ['#7ee3ff', '#6ef2a5', '#ffd166', '#ff9f6e', '#c9a0ff'];

function createInitialSimState(): SimState {
  return {
    time: 0,
    prevTime: 0,
    sunX: VIRTUAL_WIDTH * 0.5,
    sunY: 96,
    prevSunX: VIRTUAL_WIDTH * 0.5,
    prevSunY: 96,
    testOrbs: [],
    prevTestOrbs: [],
  };
}

function drawPixelCircle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  fill: string
): void {
  const rx = Math.round(cx);
  const ry = Math.round(cy);
  const r2 = radius * radius;
  ctx.fillStyle = fill;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy <= r2) {
        ctx.fillRect(rx + dx, ry + dy, 1, 1);
      }
    }
  }
}

function drawPixelRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string
): void {
  const rx = Math.round(cx);
  const ry = Math.round(cy);
  const outer = (radius + 0.5) * (radius + 0.5);
  const inner = (radius - 0.8) * (radius - 0.8);
  ctx.fillStyle = color;
  for (let dy = -radius - 1; dy <= radius + 1; dy++) {
    for (let dx = -radius - 1; dx <= radius + 1; dx++) {
      const d2 = dx * dx + dy * dy;
      if (d2 <= outer && d2 >= inner) {
        ctx.fillRect(rx + dx, ry + dy, 1, 1);
      }
    }
  }
}

export const App: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loopRef = useRef<GameLoop | null>(null);
  const simRef = useRef<SimState>(createInitialSimState());
  const showHitboxesRef = useRef<boolean>(true);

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
  const [showHitboxes, setShowHitboxes] = useState(true);
  const [spawnedCount, setSpawnedCount] = useState(0);

  useEffect(() => {
    showHitboxesRef.current = showHitboxes;
  }, [showHitboxes]);

  const handleSpawnTestOrb = useCallback(() => {
    const sim = simRef.current;
    const idx = sim.testOrbs.length;
    const angle = (idx * 2.399963) % (Math.PI * 2);
    const speed = 34 + (idx % 4) * 14;
    const orb: TestOrb = {
      x: VIRTUAL_WIDTH * 0.5,
      y: 176,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed * 0.65,
      radius: 5 + (idx % 3),
      color: ORB_COLORS[idx % ORB_COLORS.length],
    };
    sim.testOrbs.push(orb);
    sim.prevTestOrbs.push({ x: orb.x, y: orb.y });
    setSpawnedCount(sim.testOrbs.length);
  }, []);

  const handleClearTestOrbs = useCallback(() => {
    simRef.current.testOrbs = [];
    simRef.current.prevTestOrbs = [];
    setSpawnedCount(0);
  }, []);

  const handleToggleAudioMute = useCallback(() => {
    setUserMuted((prev) => {
      const next = !prev;
      PlatformBridge.setUserMuted(next);
      return next;
    });
  }, []);

  // Track portrait orientation lock
  useEffect(() => {
    const checkOrientation = () => {
      setIsPortrait(window.innerHeight > window.innerWidth);
    };
    checkOrientation();
    window.addEventListener('resize', checkOrientation);
    window.addEventListener('orientationchange', checkOrientation);
    return () => {
      window.removeEventListener('resize', checkOrientation);
      window.removeEventListener('orientationchange', checkOrientation);
    };
  }, []);

  // Prevent browser scrolling on wheel, Arrow keys, and Space
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.code === 'Space' ||
        event.code === 'ArrowUp' ||
        event.code === 'ArrowDown' ||
        event.code === 'ArrowLeft' ||
        event.code === 'ArrowRight'
      ) {
        event.preventDefault();
      }
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown, { passive: false });
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Connect PlatformBridge lifecycle subscriptions
  useEffect(() => {
    setPlatformName(PlatformBridge.getPlatformName());

    const unsubPause = PlatformBridge.onPauseChange((paused, reason) => {
      setBridgePaused(paused);
      setBridgePauseReason(reason);
    });

    const unsubAudio = PlatformBridge.onAudioChange((enabled) => {
      setAudioEnabled(enabled);
    });

    return () => {
      unsubPause();
      unsubAudio();
    };
  }, []);

  // Keep GameLoop paused whenever portrait or PlatformBridge pause is active
  useEffect(() => {
    const loop = loopRef.current;
    if (!loop) return;
    if (isPortrait || bridgePaused) {
      loop.pause();
    } else {
      loop.resume();
    }
  }, [isPortrait, bridgePaused]);

  // Initialize fixed 60 Hz canvas loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;

    const loop = new GameLoop({
      update: (dtFixed) => {
        const sim = simRef.current;
        sim.prevTime = sim.time;
        sim.prevSunX = sim.sunX;
        sim.prevSunY = sim.sunY;
        sim.time += dtFixed;

        // Smooth figure-8 horizon orbit for the pixel sun orb
        sim.sunX = VIRTUAL_WIDTH * 0.5 + Math.sin(sim.time * 0.55) * 140;
        sim.sunY = 92 + Math.sin(sim.time * 1.1) * 18;

        for (let i = 0; i < sim.testOrbs.length; i++) {
          const orb = sim.testOrbs[i];
          sim.prevTestOrbs[i] = { x: orb.x, y: orb.y };
          orb.x += orb.vx * dtFixed;
          orb.y += orb.vy * dtFixed;

          if (orb.x - orb.radius < 0) {
            orb.x = orb.radius;
            orb.vx = Math.abs(orb.vx);
          } else if (orb.x + orb.radius > VIRTUAL_WIDTH) {
            orb.x = VIRTUAL_WIDTH - orb.radius;
            orb.vx = -Math.abs(orb.vx);
          }

          if (orb.y - orb.radius < 120) {
            orb.y = 120 + orb.radius;
            orb.vy = Math.abs(orb.vy);
          } else if (orb.y + orb.radius > VIRTUAL_HEIGHT) {
            orb.y = VIRTUAL_HEIGHT - orb.radius;
            orb.vy = -Math.abs(orb.vy);
          }
        }
      },
      render: (alpha) => {
        const sim = simRef.current;
        const t = sim.prevTime + (sim.time - sim.prevTime) * alpha;
        const sunX = sim.prevSunX + (sim.sunX - sim.prevSunX) * alpha;
        const sunY = sim.prevSunY + (sim.sunY - sim.prevSunY) * alpha;
        const horizonY = 120;

        ctx.imageSmoothingEnabled = false;

        // Sky gradient bands (pixel-art stepped bands)
        const skyBands = ['#0d1c38', '#132a4f', '#1c3e68', '#2a587e', '#417691', '#679ca8'];
        const bandHeight = horizonY / skyBands.length;
        for (let i = 0; i < skyBands.length; i++) {
          ctx.fillStyle = skyBands[i];
          ctx.fillRect(0, Math.floor(i * bandHeight), VIRTUAL_WIDTH, Math.ceil(bandHeight) + 1);
        }

        // Subtle pixel stars in upper sky
        ctx.fillStyle = 'rgba(235, 248, 255, 0.75)';
        for (let i = 0; i < 24; i++) {
          const sx = (i * 73 + 29) % VIRTUAL_WIDTH;
          const sy = (i * 31 + 11) % 64;
          const twinkle = Math.sin(t * 2.1 + i) > 0.35 ? 1 : 0;
          if (twinkle || i % 3 === 0) {
            ctx.fillRect(sx, sy, 1, 1);
          }
        }

        // Moving pixel sun orb
        drawPixelCircle(ctx, sunX, sunY, 18, 'rgba(255, 214, 102, 0.25)');
        drawPixelCircle(ctx, sunX, sunY, 13, '#ffbe55');
        drawPixelCircle(ctx, sunX, sunY, 10, '#ffe48f');
        drawPixelCircle(ctx, sunX - 2, sunY - 2, 5, '#fff7cc');

        // Ocean deep backdrop below horizon
        ctx.fillStyle = '#0c3554';
        ctx.fillRect(0, horizonY, VIRTUAL_WIDTH, VIRTUAL_HEIGHT - horizonY);

        // Animated 2.5D pixel-ocean verification grid
        const rows = Math.ceil((VIRTUAL_HEIGHT - horizonY) / TILE_SIZE);
        const scrollX = (t * 18) % TILE_SIZE;
        const scrollY = (t * 12) % TILE_SIZE;

        for (let row = 0; row <= rows; row++) {
          const depth = row / rows;
          const yBase = horizonY + row * TILE_SIZE;
          const crestBand = Math.sin(t * 2.6 - row * 0.85) * 0.5 + 0.5;

          // Stepped ocean band tint
          ctx.fillStyle =
            row % 2 === 0
              ? depth > 0.55
                ? '#0b2f4d'
                : '#114469'
              : depth > 0.55
                ? '#092740'
                : '#0e3c5e';
          ctx.fillRect(0, Math.round(yBase), VIRTUAL_WIDTH, TILE_SIZE);

          // Horizontal verification grid lines
          const gy = Math.round(horizonY + ((row * TILE_SIZE + scrollY) % (VIRTUAL_HEIGHT - horizonY)));
          ctx.fillStyle = crestBand > 0.65 ? 'rgba(130, 232, 255, 0.32)' : 'rgba(64, 168, 212, 0.18)';
          ctx.fillRect(0, gy, VIRTUAL_WIDTH, 1);

          // Sun shimmer reflection strips on the water
          const reflectHalfW = Math.round(14 + depth * 46 + Math.sin(t * 4 + row) * 6);
          ctx.fillStyle = `rgba(255, 224, 130, ${(0.28 * (1 - depth * 0.6)).toFixed(2)})`;
          ctx.fillRect(
            Math.round(sunX - reflectHalfW * 0.5 + Math.sin(t * 3 + row * 1.3) * 3),
            Math.round(yBase + 4),
            reflectHalfW,
            2
          );
        }

        // Perspective-ish vertical verification grid lines
        const cols = Math.ceil(VIRTUAL_WIDTH / TILE_SIZE);
        ctx.fillStyle = 'rgba(84, 198, 240, 0.16)';
        for (let col = 0; col <= cols; col++) {
          const gx = Math.round(col * TILE_SIZE - scrollX);
          ctx.fillRect(gx, horizonY, 1, VIRTUAL_HEIGHT - horizonY);
        }

        // Horizon foam crest
        ctx.fillStyle = '#8ef0ff';
        ctx.fillRect(0, horizonY - 1, VIRTUAL_WIDTH, 2);

        // Sandbox spawned test orbs
        for (let i = 0; i < sim.testOrbs.length; i++) {
          const orb = sim.testOrbs[i];
          const prev = sim.prevTestOrbs[i] ?? orb;
          const ox = prev.x + (orb.x - prev.x) * alpha;
          const oy = prev.y + (orb.y - prev.y) * alpha;
          drawPixelCircle(ctx, ox, oy, orb.radius, orb.color);
          if (showHitboxesRef.current) {
            drawPixelRing(ctx, ox, oy, orb.radius + 2, '#6ef2a5');
          }
        }

        // Debug hitbox ring around the moving pixel sun orb & center anchor crosshair
        if (showHitboxesRef.current) {
          drawPixelRing(ctx, sunX, sunY, 20, '#ff5c8a');
          drawPixelRing(ctx, VIRTUAL_WIDTH * 0.5, horizonY + 84, 16, '#6ef2a5');
          ctx.fillStyle = '#6ef2a5';
          ctx.fillRect(Math.round(sunX) - 2, Math.round(sunY), 5, 1);
          ctx.fillRect(Math.round(sunX), Math.round(sunY) - 2, 1, 5);
        }

        // Crisp HUD footer tag on canvas (pure pixel verification banner)
        ctx.fillStyle = 'rgba(6, 16, 28, 0.65)';
        ctx.fillRect(6, VIRTUAL_HEIGHT - 18, 206, 12);
        ctx.fillStyle = '#9eeeff';
        ctx.font = '8px monospace';
        ctx.textBaseline = 'top';
        ctx.fillText('PHASE 0 // 512x288 60HZ OCEAN GRID', 10, VIRTUAL_HEIGHT - 15);
      },
      onFps: (nextFps) => {
        setFps(nextFps);
      },
    });

    loopRef.current = loop;
    if (window.innerHeight <= window.innerWidth && !PlatformBridge.isPaused()) {
      loop.start();
    } else {
      loop.start();
      loop.pause();
    }

    return () => {
      loop.stop();
      loopRef.current = null;
    };
  }, []);

  void userMuted;

  return (
    <main className="app-viewport">
      <canvas
        ref={canvasRef}
        className="game-canvas"
        width={VIRTUAL_WIDTH}
        height={VIRTUAL_HEIGHT}
        aria-label="Spirit-Tide Horizon game viewport"
      />

      <MobileDebugHud
        fps={fps}
        platformName={platformName}
        audioEnabled={audioEnabled}
        showHitboxes={showHitboxes}
        onToggleHitboxes={setShowHitboxes}
        onSpawnTestOrb={handleSpawnTestOrb}
        onClearTestOrbs={handleClearTestOrbs}
        onToggleAudioMute={handleToggleAudioMute}
        spawnedCount={spawnedCount}
      />

      {isPortrait && (
        <div className="overlay-fullscreen" role="alert">
          <div className="rotate-icon" aria-hidden="true" />
          <h1 className="overlay-title">Rotate Phone to Landscape</h1>
          <p className="overlay-subtitle">
            Spirit-Tide Horizon is locked to 16:9 landscape view. Gameplay is paused until rotated.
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
