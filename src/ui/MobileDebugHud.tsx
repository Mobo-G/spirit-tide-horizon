import React, { useEffect, useState } from 'react';
import type { PaperDollOffsets } from '../engine/Renderer';
import type { PlatformName } from '../platform/PlatformBridge';

export interface DebugErrorEntry {
  id: number;
  kind: 'error' | 'rejection';
  message: string;
  time: string;
}

export type WarpTarget = 'WARP_HUB' | 'WARP_DOCK' | 'WARP_BOSS';

export interface MobileDebugHudProps {
  fps: number;
  platformName: PlatformName;
  audioEnabled: boolean;
  showHitboxes: boolean;
  onToggleHitboxes: (next: boolean) => void;
  onToggleAudioMute?: () => void;
  version?: string;
  paperDollOffsets?: PaperDollOffsets;
  onChangePaperDollOffset?: (key: keyof PaperDollOffsets, delta: number) => void;
  onResetPaperDollOffsets?: () => void;
  onWarp?: (target: WarpTarget) => void;
  heroPosText?: string;
  lastTouchOverride?: string;
  virtualSizeText?: string;
}

const OFFSET_CONTROLS: Array<{ key: keyof PaperDollOffsets; label: string }> = [
  { key: 'hairYOffset', label: 'Hair Y' },
  { key: 'armorYOffset', label: 'Armor Y' },
  { key: 'capeYOffset', label: 'Cape Y' },
  { key: 'swordYOffset', label: 'Sword Y' },
];

export const MobileDebugHud: React.FC<MobileDebugHudProps> = ({
  fps,
  platformName,
  audioEnabled,
  showHitboxes,
  onToggleHitboxes,
  onToggleAudioMute,
  version = 'v0.2.0-phase1',
  paperDollOffsets,
  onChangePaperDollOffset,
  onResetPaperDollOffsets,
  onWarp,
  heroPosText,
  lastTouchOverride,
  virtualSizeText,
}) => {
  const [open, setOpen] = useState(false);
  const [lastTouch, setLastTouch] = useState<string>('none');
  const [logs, setLogs] = useState<DebugErrorEntry[]>([]);
  const [versionTaps, setVersionTaps] = useState(0);
  const [devUnlocked, setDevUnlocked] = useState(false);

  useEffect(() => {
    let nextId = 1;

    const pushLog = (kind: 'error' | 'rejection', message: string) => {
      const time = new Date().toISOString().slice(11, 19);
      setLogs((prev) => [{ id: nextId++, kind, message, time }, ...prev].slice(0, 12));
    };

    const prevOnError = window.onerror;
    window.onerror = (message, source, lineno, colno, error) => {
      const loc = source ? ` (${source.split('/').pop()}:${lineno ?? 0}:${colno ?? 0})` : '';
      const detail = error instanceof Error ? error.message : String(message);
      pushLog('error', `${detail}${loc}`);
      if (typeof prevOnError === 'function') {
        return prevOnError(message, source, lineno, colno, error);
      }
      return false;
    };

    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msg = reason instanceof Error ? reason.message : String(reason);
      pushLog('rejection', msg);
    };

    const onPointerDown = (event: PointerEvent) => {
      setLastTouch(`${Math.round(event.clientX)}, ${Math.round(event.clientY)} (${event.pointerType})`);
    };

    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('pointerdown', onPointerDown, { passive: true });

    return () => {
      window.onerror = prevOnError;
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, []);

  const handleVersionTap = () => {
    if (devUnlocked) return;
    setVersionTaps((prev) => {
      const next = prev + 1;
      if (next >= 5) {
        setDevUnlocked(true);
      }
      return next;
    });
  };

  const buttonStyle: React.CSSProperties = {
    padding: '3px 6px',
    fontSize: '10px',
    fontWeight: 700,
    background: 'rgba(126, 227, 255, 0.16)',
    color: '#d9f2ff',
    border: '1px solid rgba(126, 227, 255, 0.4)',
    borderRadius: '3px',
    cursor: 'pointer',
  };

  return (
    <div
      data-debug-hud="true"
      style={{
        position: 'fixed',
        top: 'calc(8px + var(--safe-top))',
        right: 'calc(8px + var(--safe-right))',
        zIndex: 50,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: '6px',
        pointerEvents: 'none',
      }}
    >
      <div
        data-top-controls="true"
        style={{
          pointerEvents: 'auto',
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
        }}
      >
        <button
          type="button"
          onClick={() => {
            try {
              const doc = document as Document & {
                webkitFullscreenElement?: Element | null;
                webkitExitFullscreen?: () => Promise<void> | void;
              };
              const el = document.documentElement as HTMLElement & {
                webkitRequestFullscreen?: () => Promise<void> | void;
              };
              if (doc.fullscreenElement || doc.webkitFullscreenElement) {
                if (typeof doc.exitFullscreen === 'function') {
                  void doc.exitFullscreen().catch(() => {});
                } else if (typeof doc.webkitExitFullscreen === 'function') {
                  void doc.webkitExitFullscreen();
                }
              } else if (typeof el.requestFullscreen === 'function') {
                void el.requestFullscreen().catch(() => {});
              } else if (typeof el.webkitRequestFullscreen === 'function') {
                void el.webkitRequestFullscreen();
              }
            } catch {
              // Ignore fullscreen API errors on restricted browsers
            }
          }}
          style={{
            padding: '4px 7px',
            fontSize: '11px',
            fontWeight: 700,
            color: '#7ee3ff',
            background: 'rgba(9, 24, 42, 0.78)',
            border: '1px solid rgba(126, 227, 255, 0.55)',
            borderRadius: '4px',
            cursor: 'pointer',
            backdropFilter: 'blur(4px)',
          }}
          aria-label="Toggle Fullscreen"
          title="Toggle Fullscreen"
        >
          [⛶]
        </button>

        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          style={{
            padding: '4px 8px',
            fontSize: '11px',
            fontWeight: 700,
            letterSpacing: '0.05em',
            color: open ? '#071422' : '#7ee3ff',
            background: open ? '#7ee3ff' : 'rgba(9, 24, 42, 0.78)',
            border: '1px solid rgba(126, 227, 255, 0.55)',
            borderRadius: '4px',
            cursor: 'pointer',
            backdropFilter: 'blur(4px)',
          }}
          aria-expanded={open}
          aria-label="Toggle Debug HUD"
        >
          [DBG]
        </button>
      </div>

      {open && (
        <div
          style={{
            pointerEvents: 'auto',
            width: 'min(278px, calc(100vw - 24px))',
            maxHeight: 'calc(100vh - 64px)',
            overflowY: 'auto',
            padding: '10px',
            borderRadius: '6px',
            background: 'rgba(7, 18, 32, 0.88)',
            border: '1px solid rgba(126, 227, 255, 0.35)',
            backdropFilter: 'blur(6px)',
            fontSize: '11px',
            lineHeight: 1.45,
            color: '#d9f2ff',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 10px' }}>
            <span style={{ color: '#7bb0cc' }}>FPS</span>
            <strong style={{ color: fps >= 55 ? '#6ef2a5' : fps >= 35 ? '#ffd166' : '#ff6b6b' }}>
              {fps}
            </strong>
            <span style={{ color: '#7bb0cc' }}>Platform</span>
            <span>{platformName}</span>
            {virtualSizeText && (
              <>
                <span style={{ color: '#7bb0cc' }}>Canvas</span>
                <span>{virtualSizeText}</span>
              </>
            )}
            {heroPosText && (
              <>
                <span style={{ color: '#7bb0cc' }}>Hero</span>
                <span>{heroPosText}</span>
              </>
            )}
            <span style={{ color: '#7bb0cc' }}>Audio</span>
            <span>
              {audioEnabled ? 'ON' : 'MUTED'}
              {onToggleAudioMute && (
                <button
                  type="button"
                  onClick={onToggleAudioMute}
                  style={{
                    marginLeft: '8px',
                    padding: '1px 5px',
                    fontSize: '10px',
                    background: 'rgba(126, 227, 255, 0.14)',
                    color: '#a8e9ff',
                    border: '1px solid rgba(126, 227, 255, 0.35)',
                    borderRadius: '3px',
                    cursor: 'pointer',
                  }}
                >
                  {audioEnabled ? 'Mute' : 'Unmute'}
                </button>
              )}
            </span>
            <span style={{ color: '#7bb0cc' }}>Last Touch</span>
            <span style={{ wordBreak: 'break-word' }}>{lastTouchOverride || lastTouch}</span>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '5px 7px',
              background: 'rgba(20, 48, 76, 0.65)',
              borderRadius: '4px',
              border: '1px solid rgba(126, 227, 255, 0.25)',
              cursor: 'pointer',
            }}
          >
            <span>Geometry Hitbox Overlay</span>
            <input
              type="checkbox"
              checked={showHitboxes}
              onChange={(e) => onToggleHitboxes(e.target.checked)}
              style={{ accentColor: '#7ee3ff' }}
            />
          </label>

          {paperDollOffsets && onChangePaperDollOffset && (
            <div
              style={{
                borderTop: '1px solid rgba(126, 227, 255, 0.2)',
                paddingTop: '6px',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#7bb0cc' }}>
                <span>Paper-Doll Y Nudgers</span>
                {onResetPaperDollOffsets && (
                  <button
                    type="button"
                    onClick={onResetPaperDollOffsets}
                    style={{
                      fontSize: '10px',
                      background: 'transparent',
                      color: '#7ee3ff',
                      border: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    Reset
                  </button>
                )}
              </div>
              {OFFSET_CONTROLS.map((ctrl) => (
                <div
                  key={ctrl.key}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr auto auto auto',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <span>{ctrl.label}</span>
                  <button
                    type="button"
                    style={buttonStyle}
                    onClick={() => onChangePaperDollOffset(ctrl.key, -1)}
                  >
                    -
                  </button>
                  <span style={{ minWidth: '28px', textAlign: 'center', color: '#ffe066' }}>
                    {paperDollOffsets[ctrl.key] > 0
                      ? `+${paperDollOffsets[ctrl.key]}`
                      : paperDollOffsets[ctrl.key]}
                  </span>
                  <button
                    type="button"
                    style={buttonStyle}
                    onClick={() => onChangePaperDollOffset(ctrl.key, 1)}
                  >
                    +
                  </button>
                </div>
              ))}
            </div>
          )}

          <div
            style={{
              borderTop: '1px solid rgba(126, 227, 255, 0.2)',
              paddingTop: '6px',
            }}
          >
            <div style={{ color: '#7bb0cc', marginBottom: '4px', display: 'flex', justifyContent: 'space-between' }}>
              <span>Errors / Rejections ({logs.length})</span>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLogs([])}
                  style={{
                    fontSize: '10px',
                    background: 'transparent',
                    color: '#7ee3ff',
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  Clear
                </button>
              )}
            </div>
            {logs.length === 0 ? (
              <div style={{ color: '#648aa0', fontStyle: 'italic' }}>No runtime errors caught.</div>
            ) : (
              <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {logs.map((entry) => (
                  <li
                    key={entry.id}
                    style={{
                      padding: '4px 5px',
                      borderRadius: '3px',
                      background: 'rgba(255, 84, 112, 0.16)',
                      border: '1px solid rgba(255, 84, 112, 0.35)',
                      color: '#ffc6cf',
                      wordBreak: 'break-word',
                    }}
                  >
                    <span style={{ opacity: 0.75 }}>[{entry.time} {entry.kind}]</span>{' '}
                    {entry.message}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div
            style={{
              borderTop: '1px solid rgba(126, 227, 255, 0.2)',
              paddingTop: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <button
              type="button"
              onClick={handleVersionTap}
              style={{
                padding: '2px 6px',
                fontSize: '10px',
                borderRadius: '3px',
                background: devUnlocked ? 'rgba(110, 242, 165, 0.2)' : 'rgba(126, 227, 255, 0.12)',
                color: devUnlocked ? '#6ef2a5' : '#9cc8e0',
                border: devUnlocked
                  ? '1px solid rgba(110, 242, 165, 0.5)'
                  : '1px solid rgba(126, 227, 255, 0.25)',
                cursor: 'pointer',
              }}
              title="Tap 5 times to unlock Sandbox Dev Warps"
            >
              {version}
              {!devUnlocked && versionTaps > 0 ? ` (${5 - versionTaps})` : ''}
            </button>
            <span style={{ fontSize: '10px', color: '#648aa0' }}>
              {devUnlocked ? 'Sandbox Unlocked' : '5-tap dev badge'}
            </span>
          </div>

          {devUnlocked && (
            <div
              style={{
                padding: '7px',
                borderRadius: '4px',
                background: 'rgba(18, 56, 46, 0.55)',
                border: '1px solid rgba(110, 242, 165, 0.4)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div style={{ fontWeight: 700, color: '#6ef2a5', letterSpacing: '0.04em' }}>
                SANDBOX DEV WARPS
              </div>
              <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => onWarp?.('WARP_HUB')}
                  style={{ ...buttonStyle, background: '#2ec4b6', color: '#06201e', border: 'none' }}
                >
                  WARP_HUB
                </button>
                <button
                  type="button"
                  onClick={() => onWarp?.('WARP_DOCK')}
                  style={{ ...buttonStyle, background: '#7ee3ff', color: '#071422', border: 'none' }}
                >
                  WARP_DOCK
                </button>
                <button
                  type="button"
                  onClick={() => onWarp?.('WARP_BOSS')}
                  style={{ ...buttonStyle, background: '#ff6b8a', color: '#24050c', border: 'none' }}
                >
                  WARP_BOSS
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
