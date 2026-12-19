import React, { useEffect, useState } from 'react';
import type { GameSettings, HudSnapshot } from '../game/types';

interface HudProps {
  hud: HudSnapshot;
  settings: GameSettings;
  onStart: () => void;
  onResume: () => void;
  onRestart: () => void;
  onTitle: () => void;
  onUpdateSettings: (partial: Partial<GameSettings>) => void;
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? '0' : ''}${rem}`;
}

const CARDINALS: Array<{ label: string; deg: number }> = [
  { label: 'N', deg: 0 },
  { label: 'E', deg: 90 },
  { label: 'S', deg: 180 },
  { label: 'O', deg: 270 },
];

function wrap180(a: number): number {
  let d = a % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

export const Hud: React.FC<HudProps> = ({
  hud,
  settings,
  onStart,
  onResume,
  onRestart,
  onTitle,
  onUpdateSettings,
}) => {
  // Delayed trailing damage ghost bar for tactile impact feedback
  const [ghostHealth, setGhostHealth] = useState(hud.health);
  useEffect(() => {
    if (hud.health >= ghostHealth) {
      setGhostHealth(hud.health);
      return;
    }
    const t = window.setTimeout(() => setGhostHealth(hud.health), 420);
    return () => window.clearTimeout(t);
  }, [hud.health, ghostHealth]);

  // --- TITLE SCREEN (Live 3D Valley Camera Tour Underneath) ---
  if (hud.phase === 'title') {
    return (
      <div className="fixed inset-0 z-30 flex flex-col justify-between safe-area-hud pointer-events-none">
        {/* Subtle bottom-left / lower scrim for crisp typography without hiding the moonlit gate & chapel */}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 50% 42%, rgba(6,8,12,0.08) 0%, rgba(6,8,12,0.58) 78%, rgba(6,8,12,0.82) 100%)',
          }}
        />

        <div className="relative z-10 flex justify-end">
          <button
            type="button"
            tabIndex={-1}
            aria-label={settings.muted ? 'Activar sonido' : 'Silenciar'}
            onClick={(e) => {
              e.currentTarget.blur();
              onUpdateSettings({ muted: !settings.muted });
            }}
            className="pointer-events-auto w-11 h-11 rounded-md flex items-center justify-center text-[#e6e2d8] transition-colors"
            style={{
              background: 'rgba(10, 12, 18, 0.55)',
              border: '1px solid rgba(230, 226, 216, 0.2)',
            }}
          >
            {settings.muted ? (
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M11 5L6 9H2v6h4l5 4V5zM22 9l-6 6M16 9l6 6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 010 7M19 5a9 9 0 010 14" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>
        </div>

        {/* Center-Lower Lockup framed over calm dark negative space */}
        <div className="relative z-10 flex flex-col items-center text-center mb-10 sm:mb-14">
          <svg
            viewBox="0 0 360 110"
            className="w-[270px] sm:w-[340px] h-auto mb-3 drop-shadow-[0_6px_24px_rgba(0,0,0,0.85)]"
            aria-label="UMBRA"
            role="img"
          >
            <line x1="68" y1="22" x2="150" y2="22" stroke="rgba(226,180,109,0.55)" strokeWidth="1" />
            <path d="M180 12 L189 22 L180 32 L171 22 Z" fill="none" stroke="#e2b46d" strokeWidth="1.4" />
            <circle cx="180" cy="22" r="2.2" fill="#e2b46d" />
            <line x1="210" y1="22" x2="292" y2="22" stroke="rgba(226,180,109,0.55)" strokeWidth="1" />
            <text
              x="180"
              y="79"
              textAnchor="middle"
              fill="#f0eadc"
              fontFamily="Cinzel, Georgia, serif"
              fontSize="58"
              fontWeight="700"
              letterSpacing="12"
            >
              UMBRA
            </text>
            <line x1="92" y1="96" x2="268" y2="96" stroke="rgba(230,226,216,0.28)" strokeWidth="1" />
          </svg>

          <p className="text-[13px] tracking-[0.22em] uppercase text-[#c9c3b6] mb-8 hud-text-shadow">
            Valle del Olvido
          </p>

          <button
            type="button"
            data-start="true"
            onClick={(e) => {
              e.currentTarget.blur();
              onStart();
            }}
            className="pointer-events-auto touch-btn px-12 py-3.5 rounded-sm font-display text-sm font-bold tracking-[0.22em] uppercase text-[#0a0c10] transition-transform cursor-pointer"
            style={{
              background: '#e2b46d',
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.7), inset 0 1px 0 rgba(255,255,255,0.45)',
            }}
          >
            Jugar
          </button>
        </div>

        {/* Single flat control hint line in bottom safe margin */}
        <div className="relative z-10 text-center text-[11px] sm:text-xs tracking-[0.14em] text-[#c7c2b6]/80 hud-text-shadow">
          Joystick izquierdo · Deslizar cámara · Botones táctiles
        </div>
      </div>
    );
  }

  // --- PLAYING HUD (Minimal, Low-Occlusion, World-Matched, Zero Backdrop-Filter) ---
  const showVignette = hud.phase === 'playing';
  const vignetteStrength = Math.min(0.82, hud.threatLevel * 0.48 + hud.hurtFlash * 0.65);

  return (
    <div className="fixed inset-0 z-10 pointer-events-none">
      {/* Peripheral Dread & Damage Vignette */}
      {showVignette && vignetteStrength > 0.02 && (
        <div
          className="fixed inset-0 pointer-events-none transition-opacity duration-100"
          style={{
            background:
              hud.hurtFlash > 0.12
                ? `radial-gradient(circle, transparent 42%, rgba(155, 22, 18, ${vignetteStrength}) 100%)`
                : `radial-gradient(circle, transparent 48%, rgba(8, 10, 14, ${vignetteStrength}) 100%)`,
          }}
        />
      )}

      {/* Top Perimeter Bar */}
      {hud.phase === 'playing' && (
        <div className="fixed top-0 left-0 right-0 safe-area-hud flex items-start justify-between gap-2 pointer-events-none">
          {/* Top-Left: Health bar with ghost drain + Fuse Counter + Zone */}
          <div className="flex flex-col gap-1.5 min-w-[116px]">
            <div className="flex items-center gap-2">
              <div className="w-[104px] sm:w-[132px] h-[6px] bg-black/65 border border-[#e6e2d8]/25 overflow-hidden relative">
                <div
                  className="absolute inset-y-0 left-0 bg-[#e6e2d8]/55 transition-all duration-300"
                  style={{ width: `${ghostHealth}%` }}
                />
                <div
                  className="absolute inset-y-0 left-0 transition-all duration-150"
                  style={{
                    width: `${hud.health}%`,
                    background: hud.health < 35 ? '#c43e32' : '#d7cbb4',
                  }}
                />
              </div>
              <span className="font-mono-num text-[11px] text-[#e6e2d8] hud-text-shadow">
                {hud.health}
              </span>
            </div>

            <div className="flex items-center gap-2 text-[#e6e2d8] hud-text-shadow">
              <svg viewBox="0 0 24 24" className="w-4 h-4 text-[#e2b46d] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.9">
                <rect x="8" y="3" width="8" height="18" rx="1.5" />
                <path d="M12 7v10M8 6h8M8 18h8" />
              </svg>
              <span className="font-mono-num text-sm font-semibold">
                {hud.fuses}/{hud.totalFuses}
              </span>
              <span className="text-[11px] text-[#c7c2b6]/80 truncate max-w-[120px] sm:max-w-none">
                · {hud.zoneName}
              </span>
            </div>
          </div>

          {/* Top-Center: Subtle Brass Compass Strip (hidden on ultra-narrow if tight, clean on phones!) */}
          <div
            className="hidden sm:flex relative w-[210px] md:w-[250px] h-7 overflow-hidden items-center justify-center mt-0.5"
            style={{
              background: 'linear-gradient(90deg, rgba(10,12,18,0) 0%, rgba(10,12,18,0.58) 25%, rgba(10,12,18,0.58) 75%, rgba(10,12,18,0) 100%)',
              borderBottom: '1px solid rgba(230,226,216,0.18)',
            }}
            aria-hidden="true"
          >
            {CARDINALS.map((c) => {
              const rel = wrap180(c.deg - hud.yawDeg);
              if (Math.abs(rel) > 78) return null;
              const pct = 50 + (rel / 78) * 46;
              return (
                <span
                  key={c.label}
                  className="absolute top-0 text-[10px] leading-none font-mono-num text-[#d8d2c5]/80 hud-text-shadow"
                  style={{ left: `${pct}%`, transform: 'translateX(-50%)' }}
                >
                  {c.label}
                </span>
              );
            })}
            {hud.compassTargets.map((t) => {
              const rel = Math.max(-72, Math.min(72, t.bearingDeg));
              const pct = 50 + (rel / 78) * 46;
              return (
                <span
                  key={t.id}
                  className="absolute bottom-0.5 w-2 h-2 rotate-45"
                  style={{
                    left: `${pct}%`,
                    transform: 'translateX(-50%) rotate(45deg)',
                    background: t.kind === 'generator' ? '#67b5a8' : '#e2b46d',
                    boxShadow: `0 0 6px ${t.kind === 'generator' ? 'rgba(103,181,168,0.75)' : 'rgba(226,180,109,0.75)'}`,
                  }}
                />
              );
            })}
            <span className="absolute bottom-0 w-px h-2 bg-[#f1ede4]/85" />
          </div>

          {/* Top-Right: Mute & Pause Square Controls */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              tabIndex={-1}
              aria-label={settings.muted ? 'Activar sonido' : 'Silenciar'}
              onClick={(e) => {
                e.currentTarget.blur();
                onUpdateSettings({ muted: !settings.muted });
              }}
              className="pointer-events-auto touch-btn w-11 h-11 rounded-md flex items-center justify-center text-[#e6e2d8]"
              style={{
                background: 'rgba(10, 12, 18, 0.62)',
                border: '1px solid rgba(230, 226, 216, 0.22)',
              }}
            >
              {settings.muted ? (
                <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M11 5L6 9H2v6h4l5 4V5zM22 9l-6 6M16 9l6 6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 010 7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>

            <button
              type="button"
              tabIndex={-1}
              data-testid="btn-pause"
              aria-label="Pausar partida"
              onClick={(e) => {
                e.currentTarget.blur();
                onResume();
              }}
              className="pointer-events-auto touch-btn w-11 h-11 rounded-md flex items-center justify-center text-[#e6e2d8]"
              style={{
                background: 'rgba(10, 12, 18, 0.62)',
                border: '1px solid rgba(230, 226, 216, 0.22)',
              }}
            >
              <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]" fill="currentColor">
                <rect x="6" y="5" width="4" height="14" rx="1" />
                <rect x="14" y="5" width="4" height="14" rx="1" />
              </svg>
            </button>
          </div>
        </div>
      )}

      {/* Compact mobile-only compass arc indicator below top bar */}
      {hud.phase === 'playing' && (
        <div
          className="sm:hidden fixed top-[68px] left-1/2 -translate-x-1/2 w-[196px] h-7 overflow-hidden pointer-events-none"
          style={{
            background: 'linear-gradient(90deg, rgba(10,12,18,0) 0%, rgba(10,12,18,0.52) 30%, rgba(10,12,18,0.52) 70%, rgba(10,12,18,0) 100%)',
            borderBottom: '1px solid rgba(230,226,216,0.16)',
          }}
          aria-hidden="true"
        >
          {CARDINALS.map((c) => {
            const rel = wrap180(c.deg - hud.yawDeg);
            if (Math.abs(rel) > 78) return null;
            const pct = 50 + (rel / 78) * 45;
            return (
              <span
                key={c.label}
                className="absolute top-0 text-[10px] leading-none font-mono-num text-[#d8d2c5]/80 hud-text-shadow"
                style={{ left: `${pct}%`, transform: 'translateX(-50%)' }}
              >
                {c.label}
              </span>
            );
          })}
          {hud.compassTargets.map((t) => {
            const rel = Math.max(-72, Math.min(72, t.bearingDeg));
            const pct = 50 + (rel / 78) * 45;
            return (
              <span
                key={t.id}
                className="absolute bottom-1 w-1.5 h-1.5 rotate-45"
                style={{
                  left: `${pct}%`,
                  transform: 'translateX(-50%) rotate(45deg)',
                  background: t.kind === 'generator' ? '#67b5a8' : '#e2b46d',
                }}
              />
            );
          })}
          <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-px h-1.5 bg-[#f1ede4]/80" />
        </div>
      )}

      {/* Center Micro Reticle */}
      {hud.phase === 'playing' && (
        <div
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none transition-transform duration-150"
          style={{
            width: hud.prompt ? 8 : 4,
            height: hud.prompt ? 8 : 4,
            borderRadius: '999px',
            background: hud.prompt ? 'rgba(226, 180, 109, 0.92)' : 'rgba(240, 234, 220, 0.55)',
            boxShadow: '0 0 6px rgba(0,0,0,0.85)',
          }}
        />
      )}

      {/* Subtle Contextual Event Hint */}
      {hud.phase === 'playing' && hud.hintMessage && (
        <div className="fixed top-[106px] sm:top-[64px] left-1/2 -translate-x-1/2 text-center px-4 max-w-[90vw] pointer-events-none">
          <span className="text-xs sm:text-[13px] tracking-wide text-[#f0eadc] hud-text-shadow">
            {hud.hintMessage}
          </span>
        </div>
      )}

      {/* PAUSE MODAL */}
      {hud.phase === 'paused' && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-5 pointer-events-auto" style={{ background: 'rgba(6,8,12,0.72)' }}>
          <div
            className="w-full max-w-[340px] p-6 rounded-sm text-[#e6e2d8]"
            style={{
              background: '#0e1218',
              border: '1px solid rgba(230, 226, 216, 0.18)',
              boxShadow: '0 24px 60px rgba(0,0,0,0.75)',
            }}
          >
            <h2 className="font-display text-2xl tracking-[0.14em] text-center mb-5">Pausa</h2>

            <div className="space-y-4 mb-6 text-xs text-[#c7c2b6]">
              <label className="block">
                <div className="flex justify-between mb-1.5">
                  <span>Sensibilidad táctil</span>
                  <span className="font-mono-num text-[#e6e2d8]">{settings.sensitivity.toFixed(1)}×</span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={2.0}
                  step={0.1}
                  value={settings.sensitivity}
                  onChange={(e) => onUpdateSettings({ sensitivity: parseFloat(e.target.value) })}
                  className="umbra-slider w-full"
                />
              </label>

              <div className="flex items-center justify-between">
                <span>Calidad gráfica</span>
                <div className="flex gap-1 bg-black/40 p-0.5 rounded-sm border border-[#e6e2d8]/15">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ quality: 'high' })}
                    className={`px-3 py-1 text-[11px] rounded-sm ${settings.quality === 'high' ? 'bg-[#e2b46d] text-[#0b0d12] font-semibold' : 'text-[#c7c2b6]'}`}
                  >
                    Alta
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ quality: 'balanced' })}
                    className={`px-3 py-1 text-[11px] rounded-sm ${settings.quality === 'balanced' ? 'bg-[#e2b46d] text-[#0b0d12] font-semibold' : 'text-[#c7c2b6]'}`}
                  >
                    Fluida
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                onClick={onResume}
                className="w-full py-3 rounded-sm font-semibold text-sm text-[#0b0d12] tracking-wider uppercase cursor-pointer"
                style={{ background: '#e2b46d' }}
              >
                Reanudar
              </button>
              <button
                type="button"
                onClick={onRestart}
                className="w-full py-2.5 rounded-sm text-sm text-[#e6e2d8] border border-[#e6e2d8]/22 cursor-pointer"
              >
                Reiniciar
              </button>
              <button
                type="button"
                onClick={onTitle}
                className="w-full py-2 text-xs text-[#c7c2b6] tracking-wider cursor-pointer"
              >
                Volver al inicio
              </button>
            </div>
          </div>
        </div>
      )}

      {/* VICTORY / GAME OVER MODAL */}
      {(hud.phase === 'victory' || hud.phase === 'gameover') && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-5 pointer-events-auto" style={{ background: 'rgba(6,8,12,0.82)' }}>
          <div
            className="w-full max-w-[360px] p-7 rounded-sm text-center text-[#e6e2d8]"
            style={{
              background: '#0d1016',
              border: `1px solid ${hud.phase === 'victory' ? 'rgba(103,181,168,0.45)' : 'rgba(196,62,50,0.45)'}`,
              boxShadow: '0 24px 70px rgba(0,0,0,0.85)',
            }}
          >
            <h2
              className="font-display text-2xl sm:text-[26px] tracking-[0.12em] mb-2"
              style={{ color: hud.phase === 'victory' ? '#8ad3c7' : '#d65c50' }}
            >
              {hud.phase === 'victory' ? 'Señal enviada' : 'Consumido por la niebla'}
            </h2>
            <p className="text-xs text-[#c7c2b6] mb-6">
              {hud.phase === 'victory'
                ? 'El generador rugió a la vida y la señal de rescate alcanzó el cielo.'
                : 'Las sombras del bosque te encontraron antes de restaurar la torre.'}
            </p>

            <div className="grid grid-cols-3 gap-2 mb-7 py-3 border-y border-[#e6e2d8]/12">
              <div>
                <div className="font-mono-num text-lg font-semibold text-[#f0eadc]">
                  {formatTime(hud.stats.elapsedSec)}
                </div>
                <div className="text-[10px] tracking-widest uppercase text-[#a8a399]">Tiempo</div>
              </div>
              <div>
                <div className="font-mono-num text-lg font-semibold text-[#e2b46d]">
                  {hud.stats.fusesCollected}/{hud.stats.totalFuses}
                </div>
                <div className="text-[10px] tracking-widest uppercase text-[#a8a399]">Fusibles</div>
              </div>
              <div>
                <div className="font-mono-num text-lg font-semibold text-[#f0eadc]">
                  {hud.phase === 'victory' ? `${hud.stats.healthLeft}%` : `${hud.stats.damageTaken}`}
                </div>
                <div className="text-[10px] tracking-widest uppercase text-[#a8a399]">
                  {hud.phase === 'victory' ? 'Salud' : 'Daño'}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                data-start="true"
                onClick={onRestart}
                className="w-full py-3.5 rounded-sm font-display text-sm font-bold tracking-[0.18em] uppercase text-[#0b0d12] cursor-pointer"
                style={{ background: '#e2b46d' }}
              >
                Jugar de nuevo
              </button>
              <button
                type="button"
                onClick={onTitle}
                className="w-full py-2 text-xs text-[#c7c2b6] tracking-wider cursor-pointer"
              >
                Menú principal
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
