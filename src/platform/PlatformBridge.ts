export type PlatformName = 'playgama' | 'crazygames' | 'local';
export type AdType = 'interstitial' | 'rewarded';

export interface AdResult {
  shown: boolean;
  rewarded: boolean;
  reason?: string;
}

type PauseListener = (paused: boolean, reason: string | null) => void;
type AudioListener = (enabled: boolean, reason: string | null) => void;

interface PlaygamaBridgeGlobal {
  initialize?: () => Promise<void>;
  platform?: {
    id?: string;
    sendMessage?: (message: string) => void;
    isAudioEnabled?: boolean;
    on?: (event: string, cb: (...args: unknown[]) => void) => void;
  };
  game?: {
    on?: (event: string, cb: (...args: unknown[]) => void) => void;
  };
  storage?: {
    get?: (key: string) => Promise<unknown>;
    set?: (key: string, value: unknown) => Promise<void>;
  };
  advertisement?: {
    showInterstitial?: () => Promise<void> | void;
    showRewarded?: () => Promise<void> | void;
    on?: (event: string, cb: (...args: unknown[]) => void) => void;
  };
}

interface CrazyGamesSDKGlobal {
  init?: () => Promise<void>;
  game?: {
    sdkGameLoadingStart?: () => void;
    sdkGameLoadingStop?: () => void;
    gameplayStart?: () => void;
    gameplayStop?: () => void;
  };
  data?: {
    getItem?: (key: string) => string | null;
    setItem?: (key: string, value: string) => void;
  };
  ad?: {
    requestAd?: (
      type: AdType,
      callbacks: {
        adStarted?: () => void;
        adFinished?: () => void;
        adError?: (error: unknown) => void;
      }
    ) => void;
  };
}

declare global {
  interface Window {
    bridge?: PlaygamaBridgeGlobal;
    CrazyGames?: {
      SDK?: CrazyGamesSDKGlobal;
    };
  }
}

export const ENABLE_CRAZYGAMES_FULL = false;
const STORAGE_PREFIX = 'sth_v1_';

class PlatformBridgeImpl {
  private platformName: PlatformName = 'local';
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private lifecycleAttached = false;
  private pauseReasons = new Set<string>();
  private adActive = false;
  private audioMutedByUser = false;
  private platformAudioEnabled = true;

  private pauseListeners = new Set<PauseListener>();
  private audioListeners = new Set<AudioListener>();

  public async init(): Promise<PlatformName> {
    if (this.initialized) {
      return this.platformName;
    }
    if (this.initPromise) {
      await this.initPromise;
      return this.platformName;
    }

    this.initPromise = this.performInit();
    await this.initPromise;
    return this.platformName;
  }

  private async performInit(): Promise<void> {
    this.attachLifecycleListeners();

    if (typeof window !== 'undefined') {
      // 1. Playgama Bridge detection
      if (window.bridge && typeof window.bridge.initialize === 'function') {
        try {
          await window.bridge.initialize();
          this.platformName = 'playgama';
          this.bindPlaygamaEvents(window.bridge);
          this.initialized = true;
          return;
        } catch (err) {
          console.warn('[PlatformBridge] Playgama init failed, falling back:', err);
        }
      }

      // 2. CrazyGames SDK v3 (explicitly gated behind ENABLE_CRAZYGAMES_FULL)
      if (ENABLE_CRAZYGAMES_FULL && window.CrazyGames?.SDK?.init) {
        try {
          await window.CrazyGames.SDK.init();
          this.platformName = 'crazygames';
          window.CrazyGames.SDK.game?.sdkGameLoadingStart?.();
          this.initialized = true;
          return;
        } catch (err) {
          console.warn('[PlatformBridge] CrazyGames init failed, falling back:', err);
        }
      }
    }

    this.platformName = 'local';
    this.initialized = true;
  }

  private bindPlaygamaEvents(bridge: PlaygamaBridgeGlobal): void {
    if (typeof bridge.platform?.isAudioEnabled === 'boolean') {
      this.platformAudioEnabled = bridge.platform.isAudioEnabled;
    }

    bridge.platform?.on?.('audio_state_changed', (isEnabled: unknown) => {
      this.platformAudioEnabled = Boolean(isEnabled);
      this.emitAudioChange('platform_audio_state');
    });

    bridge.game?.on?.('visibility_state_changed', (state: unknown) => {
      if (state === 'hidden') {
        this.addPauseReason('platform_hidden');
      } else {
        this.removePauseReason('platform_hidden');
      }
    });

    bridge.advertisement?.on?.('interstitial_state_changed', (state: unknown) => {
      this.handleAdStateEvent(state);
    });

    bridge.advertisement?.on?.('rewarded_state_changed', (state: unknown) => {
      this.handleAdStateEvent(state);
    });
  }

  private handleAdStateEvent(state: unknown): void {
    if (state === 'opened' || state === 'loading') {
      this.adActive = true;
      this.addPauseReason('ad');
      this.emitAudioChange('ad_started');
    } else if (state === 'closed' || state === 'failed' || state === 'rewarded') {
      this.adActive = false;
      this.removePauseReason('ad');
      this.emitAudioChange('ad_finished');
    }
  }

  private attachLifecycleListeners(): void {
    if (this.lifecycleAttached || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    this.lifecycleAttached = true;

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.addPauseReason('visibility');
      } else {
        this.removePauseReason('visibility');
      }
      this.emitAudioChange('visibilitychange');
    });

    window.addEventListener('blur', () => {
      this.addPauseReason('blur');
      this.emitAudioChange('blur');
    });

    window.addEventListener('focus', () => {
      this.removePauseReason('blur');
      this.emitAudioChange('focus');
    });
  }

  public setLoadingProgress(progress01: number): void {
    const clamped = Math.max(0, Math.min(1, progress01));
    if (this.platformName === 'playgama' && typeof window !== 'undefined') {
      const pct = Math.round(clamped * 100);
      if (pct >= 100) {
        window.bridge?.platform?.sendMessage?.('game_ready');
      }
    }
    // Intentionally lightweight for local/crazygames loading hooks
    void clamped;
  }

  public gameReady(): void {
    if (typeof window === 'undefined') return;
    if (this.platformName === 'playgama') {
      window.bridge?.platform?.sendMessage?.('game_ready');
    } else if (this.platformName === 'crazygames' && ENABLE_CRAZYGAMES_FULL) {
      window.CrazyGames?.SDK?.game?.sdkGameLoadingStop?.();
      window.CrazyGames?.SDK?.game?.gameplayStart?.();
    }
  }

  public async storageGet<T = unknown>(key: string): Promise<T | null> {
    const namespaced = STORAGE_PREFIX + key;
    if (typeof window === 'undefined') return null;

    if (this.platformName === 'playgama' && window.bridge?.storage?.get) {
      try {
        const value = await window.bridge.storage.get(namespaced);
        if (value === undefined || value === null) return null;
        if (typeof value === 'string') {
          try {
            return JSON.parse(value) as T;
          } catch {
            return value as T;
          }
        }
        return value as T;
      } catch (err) {
        console.warn('[PlatformBridge] Playgama storageGet failed, using localStorage:', err);
      }
    }

    if (
      this.platformName === 'crazygames' &&
      ENABLE_CRAZYGAMES_FULL &&
      window.CrazyGames?.SDK?.data?.getItem
    ) {
      try {
        const raw = window.CrazyGames.SDK.data.getItem(namespaced);
        return raw ? (JSON.parse(raw) as T) : null;
      } catch (err) {
        console.warn('[PlatformBridge] CrazyGames getItem failed, using localStorage:', err);
      }
    }

    try {
      const raw = window.localStorage.getItem(namespaced);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  public async storageSet(key: string, value: unknown): Promise<void> {
    const namespaced = STORAGE_PREFIX + key;
    if (typeof window === 'undefined') return;
    const serialized = JSON.stringify(value);

    if (this.platformName === 'playgama' && window.bridge?.storage?.set) {
      try {
        await window.bridge.storage.set(namespaced, serialized);
        return;
      } catch (err) {
        console.warn('[PlatformBridge] Playgama storageSet failed, using localStorage:', err);
      }
    }

    if (
      this.platformName === 'crazygames' &&
      ENABLE_CRAZYGAMES_FULL &&
      window.CrazyGames?.SDK?.data?.setItem
    ) {
      try {
        window.CrazyGames.SDK.data.setItem(namespaced, serialized);
        return;
      } catch (err) {
        console.warn('[PlatformBridge] CrazyGames setItem failed, using localStorage:', err);
      }
    }

    try {
      window.localStorage.setItem(namespaced, serialized);
    } catch (err) {
      console.warn('[PlatformBridge] localStorage setItem failed:', err);
    }
  }

  public async requestAd(type: AdType): Promise<AdResult> {
    if (typeof window === 'undefined') {
      return { shown: false, rewarded: false, reason: 'no_window' };
    }

    this.adActive = true;
    this.addPauseReason('ad');
    this.emitAudioChange('ad_started');

    try {
      if (this.platformName === 'playgama' && window.bridge?.advertisement) {
        if (type === 'rewarded' && window.bridge.advertisement.showRewarded) {
          await window.bridge.advertisement.showRewarded();
          return { shown: true, rewarded: true };
        }
        if (type === 'interstitial' && window.bridge.advertisement.showInterstitial) {
          await window.bridge.advertisement.showInterstitial();
          return { shown: true, rewarded: false };
        }
      }

      if (
        this.platformName === 'crazygames' &&
        ENABLE_CRAZYGAMES_FULL &&
        window.CrazyGames?.SDK?.ad?.requestAd
      ) {
        return await new Promise<AdResult>((resolve) => {
          window.CrazyGames?.SDK?.ad?.requestAd?.(type, {
            adStarted: () => {
              this.adActive = true;
              this.addPauseReason('ad');
              this.emitAudioChange('ad_started');
            },
            adFinished: () => {
              resolve({ shown: true, rewarded: type === 'rewarded' });
            },
            adError: (error) => {
              resolve({
                shown: false,
                rewarded: false,
                reason: error instanceof Error ? error.message : 'ad_error',
              });
            },
          });
        });
      }

      return { shown: false, rewarded: false, reason: 'local_fallback_no_ads' };
    } catch (err) {
      return {
        shown: false,
        rewarded: false,
        reason: err instanceof Error ? err.message : 'ad_exception',
      };
    } finally {
      this.adActive = false;
      this.removePauseReason('ad');
      this.emitAudioChange('ad_finished');
    }
  }

  public setUserMuted(muted: boolean): void {
    this.audioMutedByUser = muted;
    this.emitAudioChange('user_toggle');
  }

  public getPlatformName(): PlatformName {
    return this.platformName;
  }

  public isPaused(): boolean {
    return this.pauseReasons.size > 0;
  }

  public getPauseReason(): string | null {
    const first = this.pauseReasons.values().next();
    return first.done ? null : first.value;
  }

  public isAudioEnabled(): boolean {
    return (
      !this.audioMutedByUser &&
      this.platformAudioEnabled &&
      !this.adActive &&
      !this.pauseReasons.has('visibility') &&
      !this.pauseReasons.has('blur')
    );
  }

  public onPauseChange(listener: PauseListener): () => void {
    this.pauseListeners.add(listener);
    listener(this.isPaused(), this.getPauseReason());
    return () => {
      this.pauseListeners.delete(listener);
    };
  }

  public onAudioChange(listener: AudioListener): () => void {
    this.audioListeners.add(listener);
    listener(this.isAudioEnabled(), null);
    return () => {
      this.audioListeners.delete(listener);
    };
  }

  private addPauseReason(reason: string): void {
    const wasPaused = this.pauseReasons.size > 0;
    this.pauseReasons.add(reason);
    if (!wasPaused || reason === 'ad') {
      this.emitPauseChange();
    }
  }

  private removePauseReason(reason: string): void {
    const existed = this.pauseReasons.delete(reason);
    if (existed) {
      this.emitPauseChange();
    }
  }

  private emitPauseChange(): void {
    const paused = this.isPaused();
    const reason = this.getPauseReason();
    for (const listener of this.pauseListeners) {
      listener(paused, reason);
    }
  }

  private emitAudioChange(reason: string | null): void {
    const enabled = this.isAudioEnabled();
    for (const listener of this.audioListeners) {
      listener(enabled, reason);
    }
  }
}

export const PlatformBridge = new PlatformBridgeImpl();
