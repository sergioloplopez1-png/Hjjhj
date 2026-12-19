import { useCallback, useEffect, useRef, useState } from 'react';
import { UmbraEngine } from './game/engine';
import { TouchControls } from './components/TouchControls';
import { Hud } from './components/Hud';
import type { GameSettings, HudSnapshot } from './game/types';

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  health: 100,
  maxHealth: 100,
  stamina: 100,
  battery: 100,
  flashlightOn: true,
  crouching: false,
  sprinting: false,
  fuses: 0,
  totalFuses: 5,
  flares: 2,
  yawDeg: 0,
  threatLevel: 0,
  hurtFlash: 0,
  generatorActive: false,
  generatorProgress: 0,
  elapsedSec: 0,
  prompt: null,
  compassTargets: [],
  zoneName: 'Puerta de Hierro',
  stats: {
    elapsedSec: 0,
    fusesCollected: 0,
    totalFuses: 5,
    flaresLeft: 2,
    healthLeft: 100,
    damageTaken: 0,
  },
  hintMessage: null,
};

const STORAGE_KEY = 'umbra_settings_v1';

function loadSettings(): GameSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { sensitivity: 1.0, muted: false, quality: 'high' };
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return {
      sensitivity: typeof parsed.sensitivity === 'number' ? Math.max(0.4, Math.min(2.0, parsed.sensitivity)) : 1.0,
      muted: Boolean(parsed.muted),
      quality: parsed.quality === 'balanced' ? 'balanced' : 'high',
    };
  } catch {
    return { sensitivity: 1.0, muted: false, quality: 'high' };
  }
}

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<UmbraEngine | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [settings, setSettings] = useState<GameSettings>(loadSettings);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const engine = new UmbraEngine(
      mount,
      (snapshot) => setHud(snapshot),
      loadSettings(),
      (next) => {
        setSettings(next);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
      }
    );
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleStart = useCallback(() => engineRef.current?.startGame(), []);
  const handleResume = useCallback(() => engineRef.current?.togglePause(), []);
  const handleRestart = useCallback(() => engineRef.current?.restartGame(), []);
  const handleTitle = useCallback(() => engineRef.current?.returnToTitle(), []);
  const handleMove = useCallback((x: number, y: number) => engineRef.current?.setTouchMove(x, y), []);
  const handleLookDelta = useCallback((dx: number, dy: number) => engineRef.current?.addLookDelta(dx, dy), []);
  const handleSprintHeld = useCallback((h: boolean) => engineRef.current?.setSprintHeld(h), []);
  const handleToggleCrouch = useCallback(() => engineRef.current?.toggleCrouch(), []);
  const handleToggleFlashlight = useCallback(() => engineRef.current?.toggleFlashlight(), []);
  const handleThrowFlare = useCallback(() => engineRef.current?.throwFlare(), []);
  const handleInteractHeld = useCallback((h: boolean) => engineRef.current?.setInteractHeld(h), []);
  const handleUpdateSettings = useCallback((partial: Partial<GameSettings>) => {
    engineRef.current?.updateSettings(partial);
  }, []);

  return (
    <main className="relative w-full h-full overflow-hidden bg-[#06080c]">
      {/* Isolated WebGL canvas host — React HUD updates never tear down the 3D scene */}
      <div ref={mountRef} className="fixed inset-0 w-full h-full" />

      <TouchControls
        visible={hud.phase === 'playing'}
        battery={hud.battery}
        stamina={hud.stamina}
        flashlightOn={hud.flashlightOn}
        crouching={hud.crouching}
        sprinting={hud.sprinting}
        flares={hud.flares}
        prompt={hud.prompt}
        onMove={handleMove}
        onLookDelta={handleLookDelta}
        onSprintHeld={handleSprintHeld}
        onToggleCrouch={handleToggleCrouch}
        onToggleFlashlight={handleToggleFlashlight}
        onThrowFlare={handleThrowFlare}
        onInteractHeld={handleInteractHeld}
      />

      <Hud
        hud={hud}
        settings={settings}
        onStart={handleStart}
        onResume={handleResume}
        onRestart={handleRestart}
        onTitle={handleTitle}
        onUpdateSettings={handleUpdateSettings}
      />
    </main>
  );
}
