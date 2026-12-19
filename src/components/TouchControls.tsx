import React, { useCallback, useRef, useState } from 'react';
import type { InteractionPrompt } from '../game/types';

interface TouchControlsProps {
  visible: boolean;
  battery: number;
  stamina: number;
  flashlightOn: boolean;
  crouching: boolean;
  sprinting: boolean;
  flares: number;
  prompt: InteractionPrompt | null;
  onMove: (x: number, y: number) => void;
  onLookDelta: (dx: number, dy: number) => void;
  onSprintHeld: (held: boolean) => void;
  onToggleCrouch: () => void;
  onToggleFlashlight: () => void;
  onThrowFlare: () => void;
  onInteractHeld: (held: boolean) => void;
}

const JOY_RADIUS = 46;
const DEADZONE = 0.08;

function RingArc({
  radius,
  stroke,
  progress,
  color,
}: {
  radius: number;
  stroke: number;
  progress: number;
  color: string;
}) {
  const c = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(1, progress));
  return (
    <svg
      className="pointer-events-none absolute inset-0 w-full h-full -rotate-90"
      viewBox="0 0 64 64"
      aria-hidden="true"
    >
      <circle
        cx="32"
        cy="32"
        r={radius}
        fill="none"
        stroke="rgba(230, 226, 216, 0.14)"
        strokeWidth={stroke}
      />
      <circle
        cx="32"
        cy="32"
        r={radius}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeDasharray={c}
        strokeDashoffset={c * (1 - clamped)}
        strokeLinecap="round"
      />
    </svg>
  );
}

export const TouchControls: React.FC<TouchControlsProps> = ({
  visible,
  battery,
  stamina,
  flashlightOn,
  crouching,
  sprinting,
  flares,
  prompt,
  onMove,
  onLookDelta,
  onSprintHeld,
  onToggleCrouch,
  onToggleFlashlight,
  onThrowFlare,
  onInteractHeld,
}) => {
  const joyRef = useRef<HTMLDivElement | null>(null);
  const joyPointerId = useRef<number | null>(null);
  const lookPointerId = useRef<number | null>(null);
  const lastLookPos = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const [puck, setPuck] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [joyActive, setJoyActive] = useState(false);

  const updateJoyFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const el = joyRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > JOY_RADIUS) {
        dx = (dx / dist) * JOY_RADIUS;
        dy = (dy / dist) * JOY_RADIUS;
      }
      setPuck({ x: dx, y: dy });
      let nx = dx / JOY_RADIUS;
      let ny = -dy / JOY_RADIUS; // Up = positive forward
      if (Math.hypot(nx, ny) < DEADZONE) {
        nx = 0;
        ny = 0;
      }
      onMove(nx, ny);
    },
    [onMove]
  );

  const handleJoyDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    joyPointerId.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    setJoyActive(true);
    updateJoyFromClient(e.clientX, e.clientY);
  };

  const handleJoyMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerId.current !== e.pointerId) return;
    e.stopPropagation();
    updateJoyFromClient(e.clientX, e.clientY);
  };

  const handleJoyUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerId.current !== e.pointerId) return;
    e.stopPropagation();
    joyPointerId.current = null;
    setJoyActive(false);
    setPuck({ x: 0, y: 0 });
    onMove(0, 0);
  };

  // Full-surface look drag handler (behind buttons & joystick)
  const handleLookDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookPointerId.current !== null) return;
    lookPointerId.current = e.pointerId;
    lastLookPos.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleLookMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookPointerId.current !== e.pointerId) return;
    const dx = e.clientX - lastLookPos.current.x;
    const dy = e.clientY - lastLookPos.current.y;
    lastLookPos.current = { x: e.clientX, y: e.clientY };
    onLookDelta(dx, dy);
  };

  const handleLookUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookPointerId.current !== e.pointerId) return;
    lookPointerId.current = null;
  };

  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-20 pointer-events-none safe-area-hud">
      {/* Invisible drag surface for smooth camera look on touch/mouse */}
      <div
        className="absolute inset-0 pointer-events-auto"
        data-testid="look-pad"
        onPointerDown={handleLookDown}
        onPointerMove={handleLookMove}
        onPointerUp={handleLookUp}
        onPointerCancel={handleLookUp}
        style={{ touchAction: 'none' }}
      />

      {/* Left Thumb: Virtual Analog Joystick */}
      <div
        ref={joyRef}
        data-testid="virtual-joystick"
        role="application"
        aria-label="Joystick de movimiento"
        onPointerDown={handleJoyDown}
        onPointerMove={handleJoyMove}
        onPointerUp={handleJoyUp}
        onPointerCancel={handleJoyUp}
        className="pointer-events-auto fixed bottom-6 left-5 sm:bottom-8 sm:left-7 w-[116px] h-[116px] rounded-full flex items-center justify-center"
        style={{
          touchAction: 'none',
          background: joyActive ? 'rgba(14, 18, 26, 0.56)' : 'rgba(10, 13, 18, 0.36)',
          border: `1px solid ${joyActive ? 'rgba(226, 180, 109, 0.55)' : 'rgba(230, 226, 216, 0.24)'}`,
          boxShadow: 'inset 0 0 24px rgba(0,0,0,0.45)',
        }}
      >
        {/* Etched compass ticks inside ring */}
        <svg className="pointer-events-none absolute inset-0 w-full h-full opacity-45" viewBox="0 0 116 116" aria-hidden="true">
          <line x1="58" y1="10" x2="58" y2="18" stroke="#e6e2d8" strokeWidth="1.2" />
          <line x1="58" y1="98" x2="58" y2="106" stroke="#e6e2d8" strokeWidth="1.2" />
          <line x1="10" y1="58" x2="18" y2="58" stroke="#e6e2d8" strokeWidth="1.2" />
          <line x1="98" y1="58" x2="106" y2="58" stroke="#e6e2d8" strokeWidth="1.2" />
          <circle cx="58" cy="58" r="24" fill="none" stroke="rgba(230,226,216,0.16)" strokeWidth="1" strokeDasharray="3 4" />
        </svg>

        {/* Thumbstick puck */}
        <div
          className="pointer-events-none w-12 h-12 rounded-full transition-opacity duration-150"
          style={{
            transform: `translate3d(${puck.x}px, ${puck.y}px, 0)`,
            background: joyActive
              ? 'radial-gradient(circle at 35% 30%, rgba(226, 180, 109, 0.92), rgba(145, 98, 42, 0.85))'
              : 'radial-gradient(circle at 35% 30%, rgba(230, 226, 216, 0.45), rgba(65, 72, 84, 0.65))',
            border: '1px solid rgba(255, 250, 238, 0.45)',
            boxShadow: '0 4px 14px rgba(0, 0, 0, 0.55)',
          }}
        />
      </div>

      {/* Right Thumb: Tactile Circular Action Buttons */}
      <div className="pointer-events-none fixed bottom-6 right-5 sm:bottom-8 sm:right-7 flex flex-col items-end gap-3">
        {/* Contextual Interact / Pickup Button */}
        {prompt && (
          <button
            type="button"
            data-testid="btn-interact"
            aria-label={`${prompt.actionText}: ${prompt.label}`}
            onPointerDown={(e) => {
              e.stopPropagation();
              onInteractHeld(true);
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              onInteractHeld(false);
            }}
            onPointerCancel={() => onInteractHeld(false)}
            onPointerLeave={() => onInteractHeld(false)}
            className="pointer-events-auto touch-btn relative flex items-center gap-2.5 h-12 px-4 rounded-full text-xs font-semibold tracking-wide text-[#0b0d12] whitespace-nowrap"
            style={{
              background: 'rgba(226, 180, 109, 0.92)',
              boxShadow: '0 4px 20px rgba(0,0,0,0.55)',
              touchAction: 'none',
            }}
          >
            <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M12 5v14M5 12h14" strokeLinecap="round" />
            </svg>
            <span>{prompt.actionText}</span>
            {prompt.progress > 0 && (
              <span className="font-mono-num text-[11px]">{Math.round(prompt.progress * 100)}%</span>
            )}
          </button>
        )}

        {/* Upper row: Flare & Crouch */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            data-testid="btn-flare"
            aria-label={`Lanzar bengala (${flares} restantes)`}
            onPointerDown={(e) => {
              e.stopPropagation();
              onThrowFlare();
            }}
            className="pointer-events-auto touch-btn relative w-[52px] h-[52px] rounded-full flex items-center justify-center text-[#f1ede4]"
            style={{
              background: flares > 0 ? 'rgba(92, 24, 22, 0.78)' : 'rgba(14, 18, 26, 0.48)',
              border: `1px solid ${flares > 0 ? 'rgba(232, 92, 76, 0.6)' : 'rgba(230, 226, 216, 0.18)'}`,
              boxShadow: '0 4px 12px rgba(0,0,0,0.45)',
              touchAction: 'none',
            }}
          >
            <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.9">
              <path d="M12 3l2.2 4.5L19 9l-3.5 3.2L16.5 17 12 14.5 7.5 17l1-4.8L5 9l4.8-1.5L12 3z" strokeLinejoin="round" />
            </svg>
            <span className="font-mono-num absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-[#12151c] border border-[#e6e2d8]/30 text-[11px] leading-[18px] text-center">
              {flares}
            </span>
          </button>

          <button
            type="button"
            data-testid="btn-crouch"
            aria-label={crouching ? 'Levantarse' : 'Agacharse'}
            aria-pressed={crouching}
            onPointerDown={(e) => {
              e.stopPropagation();
              onToggleCrouch();
            }}
            className="pointer-events-auto touch-btn relative w-[52px] h-[52px] rounded-full flex items-center justify-center text-[#f1ede4]"
            style={{
              background: crouching ? 'rgba(226, 180, 109, 0.34)' : 'rgba(14, 18, 26, 0.64)',
              border: `1px solid ${crouching ? 'rgba(226, 180, 109, 0.8)' : 'rgba(230, 226, 216, 0.28)'}`,
              boxShadow: '0 4px 12px rgba(0,0,0,0.45)',
              touchAction: 'none',
            }}
          >
            <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="6" r="2.2" />
              <path d="M9 12l3-2 3 2M7 18l3-4h4l3 4" />
            </svg>
          </button>
        </div>

        {/* Lower row: Flashlight & Sprint */}
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            data-testid="btn-flashlight"
            aria-label={flashlightOn ? 'Apagar linterna' : 'Encender linterna'}
            aria-pressed={flashlightOn}
            onPointerDown={(e) => {
              e.stopPropagation();
              onToggleFlashlight();
            }}
            className="pointer-events-auto touch-btn relative w-[60px] h-[60px] rounded-full flex items-center justify-center text-[#f6efe0]"
            style={{
              background: flashlightOn ? 'rgba(226, 180, 109, 0.28)' : 'rgba(12, 15, 22, 0.66)',
              border: `1px solid ${flashlightOn ? 'rgba(226, 180, 109, 0.65)' : 'rgba(230, 226, 216, 0.24)'}`,
              boxShadow: '0 4px 14px rgba(0,0,0,0.5)',
              touchAction: 'none',
            }}
          >
            <RingArc
              radius={27}
              stroke={2.6}
              progress={battery / 100}
              color={battery < 22 ? '#d9534f' : flashlightOn ? '#e2b46d' : '#9aa5b4'}
            />
            <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 4h6l1 4-2 2v8a2 2 0 01-2 2h0a2 2 0 01-2-2v-8L8 8l1-4z" />
              {flashlightOn && <path d="M12 1v1M5 5l1 1M19 5l-1 1" />}
            </svg>
          </button>

          <button
            type="button"
            data-testid="btn-sprint"
            aria-label="Correr"
            onPointerDown={(e) => {
              e.stopPropagation();
              onSprintHeld(true);
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              onSprintHeld(false);
            }}
            onPointerCancel={() => onSprintHeld(false)}
            onPointerLeave={() => onSprintHeld(false)}
            className="pointer-events-auto touch-btn relative w-[64px] h-[64px] rounded-full flex items-center justify-center text-[#f6efe0]"
            style={{
              background: sprinting ? 'rgba(226, 180, 109, 0.34)' : 'rgba(12, 15, 22, 0.68)',
              border: `1px solid ${sprinting ? 'rgba(226, 180, 109, 0.85)' : 'rgba(230, 226, 216, 0.28)'}`,
              boxShadow: '0 4px 16px rgba(0,0,0,0.55)',
              touchAction: 'none',
            }}
          >
            <RingArc
              radius={28}
              stroke={2.6}
              progress={stamina / 100}
              color={stamina < 25 ? '#c95c48' : '#e6e2d8'}
            />
            <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="14" cy="5.5" r="2" />
              <path d="M7 18l3-5 3 2 2-4M9 11l3-2 4 1.5M14 19l-1-4" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
};
