import React, { useEffect, useState } from 'react';
import type { PlatformName } from '../platform/PlatformBridge';

export interface DebugErrorEntry {
  id: number;
  kind: 'error' | 'rejection';
  message: string;
  time: string;
}

export interface MobileDebugHudProps {
  fps: number;
  platformName: PlatformName;
  audioEnabled: boolean;
  showHitboxes: boolean;
  onToggleHitboxes: (next: boolean) => void;
  onSpawnTestOrb?: () => void;
  onClearTestOrbs?: () => void;
  onToggleAudioMute?: () => void;
  spawnedCount?: number;
  version?: string;
}

export const MobileDebugHud: React.FC<MobileDebugHudProps> = ({
  fps,
  platformName,
  audioEnabled,
  showHitboxes,
  onToggleHitboxes,
  onSpawnTestOrb,
  onClearTestOrbs,
  onToggleAudioMute,
  spawnedCount = 0,
  version = 'v0.1.0-phase0',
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

  return (
    <div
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
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        style={{
          pointerEvents: 'auto',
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

      {open && (
        <div
          style={{
            pointerEvents: 'auto',
            width: 'min(268px, calc(100vw - 24px))',
            maxHeight: 'calc(100vh - 64px)',
            overflowY: 'auto',
            padding: '10px',
            borderRadius: '6px',
            background: 'rgba(7, 18, 32, 0.86)',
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
            <span style={{ wordBreak: 'break-word' }}>{lastTouch}</span>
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
              title="Tap 5 times to unlock Sandbox Dev Spawner"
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
                SANDBOX DEV SPAWNER
              </div>
              <div style={{ fontSize: '10px', color: '#b9f7d4' }}>
                Active test orbs: {spawnedCount}
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={onSpawnTestOrb}
                  style={{
                    padding: '4px 7px',
                    fontSize: '10px',
                    fontWeight: 700,
                    background: '#2ec4b6',
                    color: '#06201e',
                    border: 'none',
                    borderRadius: '3px',
                    cursor: 'pointer',
                  }}
                >
                  + Spawn Orb
                </button>
                <button
                  type="button"
                  onClick={onClearTestOrbs}
                  style={{
                    padding: '4px 7px',
                    fontSize: '10px',
                    background: 'rgba(255, 255, 255, 0.12)',
                    color: '#d9f2ff',
                    border: '1px solid rgba(255, 255, 255, 0.25)',
                    borderRadius: '3px',
                    cursor: 'pointer',
                  }}
                >
                  Clear Orbs
                </button>
                <button
                  type="button"
                  onClick={() => onToggleHitboxes(!showHitboxes)}
                  style={{
                    padding: '4px 7px',
                    fontSize: '10px',
                    background: 'rgba(126, 227, 255, 0.18)',
                    color: '#d9f2ff',
                    border: '1px solid rgba(126, 227, 255, 0.4)',
                    borderRadius: '3px',
                    cursor: 'pointer',
                  }}
                >
                  Hitboxes: {showHitboxes ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
