export interface GameLoopCallbacks {
  update: (dtFixed: number) => void;
  render: (alpha: number, fps: number) => void;
  onFps?: (fps: number) => void;
}

/**
 * Strict 60 Hz fixed-timestep game loop with frame dt clamped to <= 0.05s,
 * render interpolation alpha, live FPS tracking, and pause/resume controls.
 */
export class GameLoop {
  public static readonly FIXED_DT = 1 / 60;
  public static readonly MAX_FRAME_DT = 0.05;

  private readonly callbacks: GameLoopCallbacks;
  private rafId: number | null = null;
  private running = false;
  private paused = false;

  private lastTimestampMs = 0;
  private accumulator = 0;

  private fpsFrameCount = 0;
  private fpsElapsedMs = 0;
  private currentFps = 60;

  constructor(callbacks: GameLoopCallbacks) {
    this.callbacks = callbacks;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTimestampMs = performance.now();
    this.accumulator = 0;
    this.fpsFrameCount = 0;
    this.fpsElapsedMs = 0;
    this.rafId = requestAnimationFrame(this.tick);
  }

  public stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.accumulator = 0;
  }

  public resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.lastTimestampMs = performance.now();
    this.accumulator = 0;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public getFps(): number {
    return this.currentFps;
  }

  private readonly tick = (timestampMs: number): void => {
    if (!this.running) return;

    const rawDeltaMs = timestampMs - this.lastTimestampMs;
    this.lastTimestampMs = timestampMs;

    const clampedDtSec = Math.min(
      GameLoop.MAX_FRAME_DT,
      Math.max(0, rawDeltaMs / 1000)
    );

    // Track live FPS over a 500ms sampling window
    this.fpsFrameCount += 1;
    this.fpsElapsedMs += Math.max(0, rawDeltaMs);
    if (this.fpsElapsedMs >= 500) {
      this.currentFps = Math.round((this.fpsFrameCount * 1000) / this.fpsElapsedMs);
      this.fpsFrameCount = 0;
      this.fpsElapsedMs = 0;
      this.callbacks.onFps?.(this.currentFps);
    }

    if (!this.paused) {
      this.accumulator += clampedDtSec;

      while (this.accumulator >= GameLoop.FIXED_DT) {
        this.callbacks.update(GameLoop.FIXED_DT);
        this.accumulator -= GameLoop.FIXED_DT;
      }

      const alpha = this.accumulator / GameLoop.FIXED_DT;
      this.callbacks.render(alpha, this.currentFps);
    }

    this.rafId = requestAnimationFrame(this.tick);
  };
}
