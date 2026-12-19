import type { SurfaceType } from './types';

export class HorrorAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private droneGain: GainNode | null = null;
  private droneOsc: OscillatorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private thunderTimers: number[] = [];
  private muted = false;
  private paused = false;
  private unlocked = false;

  public unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    if (typeof navigator !== 'undefined' && 'userActivation' in navigator && !navigator.userActivation.hasBeenActive) {
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.72;
      this.masterGain.connect(this.ctx.destination);

      // Generate reusable 2.5s brown/pink-ish noise buffer
      const sr = this.ctx.sampleRate;
      const len = Math.floor(sr * 2.5);
      this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
      const out = this.noiseBuffer.getChannelData(0);
      let lastOut = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        lastOut = (lastOut + 0.06 * white) / 1.06;
        out[i] = (lastOut * 2.4 + white * 0.35) * 0.5;
      }

      // Continuous rain & wind ambience
      const rainSrc = this.ctx.createBufferSource();
      rainSrc.buffer = this.noiseBuffer;
      rainSrc.loop = true;
      this.rainFilter = this.ctx.createBiquadFilter();
      this.rainFilter.type = 'bandpass';
      this.rainFilter.frequency.value = 1400;
      this.rainFilter.Q.value = 0.6;
      this.rainGain = this.ctx.createGain();
      this.rainGain.gain.value = 0.14;
      rainSrc.connect(this.rainFilter).connect(this.rainGain).connect(this.masterGain);
      rainSrc.start();

      // Slow howling wind LFO
      const windSrc = this.ctx.createBufferSource();
      windSrc.buffer = this.noiseBuffer;
      windSrc.loop = true;
      this.windFilter = this.ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 260;
      this.windFilter.Q.value = 4.2;
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 0.09;
      const lfoGain = this.ctx.createGain();
      lfoGain.gain.value = 140;
      lfo.connect(lfoGain).connect(this.windFilter.frequency);
      lfo.start();
      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0.16;
      windSrc.connect(this.windFilter).connect(this.windGain).connect(this.masterGain);
      windSrc.start();

      // Tension sub-drone responding to enemy proximity
      this.droneOsc = this.ctx.createOscillator();
      this.droneOsc.type = 'sawtooth';
      this.droneOsc.frequency.value = 46;
      const droneLp = this.ctx.createBiquadFilter();
      droneLp.type = 'lowpass';
      droneLp.frequency.value = 120;
      this.droneGain = this.ctx.createGain();
      this.droneGain.gain.value = 0.015;
      this.droneOsc.connect(droneLp).connect(this.droneGain).connect(this.masterGain);
      this.droneOsc.start();

      this.unlocked = true;
    } catch {
      // Ignore audio failures in restricted browsers
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted || this.paused ? 0 : 0.72, this.ctx.currentTime, 0.06);
    }
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (!this.ctx || !this.masterGain) return;
    const target = paused || this.muted ? 0 : 0.72;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.08);
  }

  /** Modulates continuous procedural rain & wind beds smoothly from dynamic weather state (0..1 normalized). */
  public setWeatherAmbience(
    rainLevel: number,
    windLevel: number,
    gustLevel = 0.2,
    canopyDensity = 0.35,
    isHighRidge = false
  ): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const r = Math.max(0, Math.min(1, rainLevel));
    const w = Math.max(0, Math.min(1, windLevel));
    const g = Math.max(0, Math.min(1, gustLevel));
    const canopyAtten = 1 - Math.max(0, Math.min(1, canopyDensity)) * 0.36;
    const ridgeBoost = isHighRidge ? 1.38 : 1.0;
    if (this.rainGain) {
      this.rainGain.gain.setTargetAtTime(r * 0.22 * canopyAtten, now, 0.25);
    }
    if (this.rainFilter) {
      this.rainFilter.frequency.setTargetAtTime(680 + r * 920 * canopyAtten, now, 0.25);
    }
    if (this.windGain) {
      this.windGain.gain.setTargetAtTime((0.02 + w * 0.16 + g * 0.06) * ridgeBoost, now, 0.3);
    }
    if (this.windFilter) {
      this.windFilter.frequency.setTargetAtTime((190 + w * 220 + g * 120) * (isHighRidge ? 1.25 : 1.0), now, 0.3);
    }
  }

  /** Schedules thunder clap using physical speed of sound (distance / 343 m/s). */
  public onLightningStrike(distanceMeters: number, intensity = 1.0): void {
    const safeDist = Math.max(20, Math.min(1500, distanceMeters));
    const delayMs = (safeDist / 343.0) * 1000.0;
    const gainScale = Math.max(0.22, Math.min(1.0, (1.0 - safeDist / 1200) * Math.max(0.4, intensity)));
    const id = window.setTimeout(() => {
      const idx = this.thunderTimers.indexOf(id);
      if (idx >= 0) this.thunderTimers.splice(idx, 1);
      if (!this.paused && !this.muted) {
        this.playThunder(gainScale);
      }
    }, delayMs);
    this.thunderTimers.push(id);
  }

  public setThreat(threat: number): void {
    if (!this.ctx || !this.droneGain || !this.droneOsc) return;
    const now = this.ctx.currentTime;
    const t = Math.max(0, Math.min(1, threat));
    this.droneGain.gain.setTargetAtTime(0.015 + t * 0.11, now, 0.18);
    this.droneOsc.frequency.setTargetAtTime(46 + t * 18, now, 0.2);
  }

  public playFootstep(surface: SurfaceType, sprinting: boolean, crouching: boolean): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    const pitchVar = 0.9 + Math.random() * 0.2;
    const vol = crouching ? 0.04 : sprinting ? 0.22 : 0.12;

    if (surface === 'puddle') {
      filter.type = 'bandpass';
      filter.frequency.value = 1800 * pitchVar;
      filter.Q.value = 1.4;
      gain.gain.setValueAtTime(vol * 1.15, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    } else if (surface === 'wood') {
      filter.type = 'lowpass';
      filter.frequency.value = 340 * pitchVar;
      gain.gain.setValueAtTime(vol * 1.25, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    } else if (surface === 'stone') {
      filter.type = 'bandpass';
      filter.frequency.value = 920 * pitchVar;
      filter.Q.value = 2.0;
      gain.gain.setValueAtTime(vol * 0.95, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    } else if (surface === 'gravel') {
      filter.type = 'highpass';
      filter.frequency.value = 1100 * pitchVar;
      gain.gain.setValueAtTime(vol * 0.85, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = 480 * pitchVar;
      gain.gain.setValueAtTime(vol * 0.9, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    }

    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.16);
  }

  public playFlashlightClick(on: boolean): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(on ? 1500 : 1120, now);
    osc.frequency.exponentialRampToValueAtTime(on ? 480 : 320, now + 0.035);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(gain).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.045);
  }

  public playThunder(gainScale = 1.0): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(240 + 140 * gainScale, now);
    lp.frequency.exponentialRampToValueAtTime(58, now + 2.4);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(0.58 * Math.max(0.15, Math.min(1.2, gainScale)), now + 0.11);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 2.45);
    src.connect(lp).connect(gain).connect(this.masterGain);
    src.start(now, 0, 2.5);
  }

  public playHeartbeat(intensity = 0.6): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const beat = (offset: number, vol: number, freq: number) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + offset);
      osc.frequency.exponentialRampToValueAtTime(28, now + offset + 0.14);
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(vol * intensity, now + offset);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.16);
      osc.connect(g).connect(this.masterGain!);
      osc.start(now + offset);
      osc.stop(now + offset + 0.18);
    };
    beat(0, 0.38, 68);
    beat(0.18, 0.24, 56);
  }

  public playPickup(kind: 'fuse' | 'battery' | 'flare'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const freqs = kind === 'fuse' ? [392, 587, 784] : kind === 'battery' ? [440, 660] : [523, 392];
    freqs.forEach((f, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + i * 0.08);
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.14, now + i * 0.08);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.28);
      osc.connect(g).connect(this.masterGain!);
      osc.start(now + i * 0.08);
      osc.stop(now + i * 0.08 + 0.3);
    });
  }

  public playFlareThrow(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2400, now);
    bp.frequency.exponentialRampToValueAtTime(1100, now + 0.8);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
    src.connect(bp).connect(g).connect(this.masterGain);
    src.start(now, 0, 0.9);
  }

  public playTelegraph(kind: 'stalker' | 'hound' | 'sentinel'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    if (kind === 'sentinel') {
      // Distant dread chapel bell toll
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(164, now);
      const osc2 = this.ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(311, now);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.26, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 1.4);
      osc.connect(g).connect(this.masterGain);
      osc2.connect(g).connect(this.masterGain);
      osc.start(now);
      osc2.start(now);
      osc.stop(now + 1.45);
      osc2.stop(now + 1.45);
      return;
    }

    const osc = this.ctx.createOscillator();
    osc.type = kind === 'stalker' ? 'sawtooth' : 'square';
    const startF = kind === 'stalker' ? 280 : 190;
    const endF = kind === 'stalker' ? 620 : 95;
    osc.frequency.setValueAtTime(startF, now);
    osc.frequency.exponentialRampToValueAtTime(endF, now + 0.42);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = kind === 'stalker' ? 780 : 420;
    filter.Q.value = 3;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, now);
    g.gain.linearRampToValueAtTime(0.22, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
    osc.connect(filter).connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.58);
  }

  public playDamage(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.28);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.45, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.36);

    const n = this.ctx.createBufferSource();
    n.buffer = this.noiseBuffer;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.32, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    n.connect(ng).connect(this.masterGain);
    n.start(now, 0, 0.25);
  }

  public playVictory(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = [261.6, 329.6, 392.0, 523.25];
    notes.forEach((f, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + i * 0.14);
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.18, now + i * 0.14);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.14 + 0.9);
      osc.connect(g).connect(this.masterGain!);
      osc.start(now + i * 0.14);
      osc.stop(now + i * 0.14 + 0.95);
    });
  }

  public dispose(): void {
    for (const id of this.thunderTimers) {
      window.clearTimeout(id);
    }
    this.thunderTimers.length = 0;
    try {
      this.ctx?.close();
    } catch {
      // ignore
    }
    this.ctx = null;
  }
}
