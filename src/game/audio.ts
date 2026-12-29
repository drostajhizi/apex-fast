/**
 * 100% Procedural Web Audio API sound engine for Apex Overdrive.
 * Synthesizes multi-harmonic engine growl, turbo spool whine, wastegate flutter,
 * randomized combustion backfire pops, nitrous roar, tire screech, wet aquaplane hiss,
 * stereo ConvolverNode acoustic tunnel/wall reverb, collisions, and countdown chimes.
 */
export class RacingAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbGain: GainNode | null = null;
  private engineOsc1: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineSub: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  private turboOsc: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;

  private screechGain: GainNode | null = null;
  private screechFilter: BiquadFilterNode | null = null;

  private wetGain: GainNode | null = null;
  private wetFilter: BiquadFilterNode | null = null;

  private nosGain: GainNode | null = null;
  private nosFilter: BiquadFilterNode | null = null;

  private gravelGain: GainNode | null = null;
  private gravelFilter: BiquadFilterNode | null = null;

  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenPhase = 0;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private musicBuffer: AudioBuffer | null = null;
  private musicSource: AudioBufferSourceNode | null = null;
  private musicGain: GainNode | null = null;
  private musicLoading = false;
  private cheerBuffer: AudioBuffer | null = null;
  private cheerLoading = false;
  private musicWanted = false;
  private muted = false;
  private tempMuted = false;
  private initialized = false;
  private prevBoost = 0;
  private prevGear = '1';
  private radioStationIdx = 0;
  private radioTimer: number | null = null;
  private radioStep = 0;
  private readonly radioNames = ['Off', 'Synthwave', 'Night Bass', 'Lo-Fi Cruise'];

  public isMuted() {
    return this.muted;
  }

  public setMuted(m: boolean) {
    this.muted = m;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted || this.tempMuted ? 0 : 0.42, this.ctx.currentTime, 0.04);
    }
    this.syncMusicGain();
  }

  public setTempMuted(m: boolean) {
    this.tempMuted = m;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted || this.tempMuted ? 0 : 0.42, this.ctx.currentTime, 0.04);
    }
    this.syncMusicGain();
  }

  public getRadioStationName(): string {
    return this.radioNames[this.radioStationIdx];
  }

  public cycleRadioStation(): string {
    this.unlock();
    this.radioStationIdx = (this.radioStationIdx + 1) % this.radioNames.length;
    this.restartRadioLoop();
    return this.radioNames[this.radioStationIdx];
  }

  private restartRadioLoop() {
    if (this.radioTimer !== null) {
      window.clearInterval(this.radioTimer);
      this.radioTimer = null;
    }
    if (this.radioStationIdx === 0) return;
    const intervalMs = this.radioStationIdx === 1 ? 220 : this.radioStationIdx === 2 ? 190 : 320;
    this.radioTimer = window.setInterval(() => {
      if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
      this.playRadioStep();
    }, intervalMs);
  }

  private playRadioStep() {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const step = this.radioStep++;
    const idx = this.radioStationIdx;
    // Station 1: Synthwave arpeggio + pulse kick
    // Station 2: Dark Night Bassline
    // Station 3: Warm Lo-Fi chords
    const scales = [
      [],
      [110, 110, 130.81, 146.83, 164.81, 146.83, 130.81, 98],
      [65.41, 65.41, 77.78, 65.41, 58.27, 58.27, 73.42, 65.41],
      [220, 261.63, 329.63, 293.66, 196, 246.94, 293.66, 261.63],
    ];
    const notes = scales[idx];
    if (!notes || notes.length === 0) return;
    const freq = notes[step % notes.length];

    const osc = this.ctx.createOscillator();
    osc.type = idx === 1 ? 'sawtooth' : idx === 2 ? 'square' : 'triangle';
    osc.frequency.setValueAtTime(idx === 1 ? freq * 2 : freq, now);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(idx === 1 ? 1100 : idx === 2 ? 420 : 780, now);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(idx === 3 ? 0.032 : 0.042, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + (idx === 3 ? 0.29 : 0.17));
    osc.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.31);

    // Subtle kick drum pulse on downbeats for Synthwave & Night Bass
    if ((idx === 1 || idx === 2) && step % 2 === 0) {
      const k = this.ctx.createOscillator();
      k.type = 'sine';
      k.frequency.setValueAtTime(125, now);
      k.frequency.exponentialRampToValueAtTime(38, now + 0.09);
      const kg = this.ctx.createGain();
      kg.gain.setValueAtTime(0.085, now);
      kg.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      k.connect(kg);
      kg.connect(this.masterGain);
      k.start(now);
      k.stop(now + 0.12);
    }
  }

  private buildImpulseResponse(ctx: AudioContext, seconds = 1.6, decay = 2.6): AudioBuffer {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const ir = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, decay);
        data[i] = (Math.random() * 2 - 1) * env;
      }
    }
    return ir;
  }

  public unlock() {
    if (!this.initialized) {
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : 0.42;
        this.masterGain.connect(this.ctx.destination);

        // Stereo acoustic canyon / tunnel reverb bus
        this.reverbNode = this.ctx.createConvolver();
        this.reverbNode.buffer = this.buildImpulseResponse(this.ctx, 1.45, 2.8);
        this.reverbGain = this.ctx.createGain();
        this.reverbGain.gain.value = 0.08;
        this.reverbNode.connect(this.reverbGain);
        this.reverbGain.connect(this.masterGain);

        // Pre-build reusable 2s white noise buffer
        const bufLen = this.ctx.sampleRate * 2;
        this.noiseBuffer = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
        const data = this.noiseBuffer.getChannelData(0);
        for (let i = 0; i < bufLen; i++) {
          data[i] = Math.random() * 2 - 1;
        }

        // --- Engine Harmonics (V10/V8 intake + exhaust growl) ---
        this.engineFilter = this.ctx.createBiquadFilter();
        this.engineFilter.type = 'lowpass';
        this.engineFilter.frequency.value = 380;
        this.engineFilter.Q.value = 2.6;

        this.engineGain = this.ctx.createGain();
        this.engineGain.gain.value = 0;

        this.engineOsc1 = this.ctx.createOscillator();
        this.engineOsc1.type = 'sawtooth';
        this.engineOsc1.frequency.value = 55;

        this.engineOsc2 = this.ctx.createOscillator();
        this.engineOsc2.type = 'triangle';
        this.engineOsc2.frequency.value = 110;

        this.engineSub = this.ctx.createOscillator();
        this.engineSub.type = 'square';
        this.engineSub.frequency.value = 27.5;
        const subGain = this.ctx.createGain();
        subGain.gain.value = 0.25;

        this.engineOsc1.connect(this.engineFilter);
        this.engineOsc2.connect(this.engineFilter);
        this.engineSub.connect(subGain);
        subGain.connect(this.engineFilter);

        this.engineFilter.connect(this.engineGain);
        this.engineGain.connect(this.masterGain);
        this.engineGain.connect(this.reverbNode);

        this.engineOsc1.start();
        this.engineOsc2.start();
        this.engineSub.start();

        // --- Turbocharger Spool Whine ---
        this.turboOsc = this.ctx.createOscillator();
        this.turboOsc.type = 'sine';
        this.turboOsc.frequency.value = 1200;
        this.turboGain = this.ctx.createGain();
        this.turboGain.gain.value = 0;
        this.turboOsc.connect(this.turboGain);
        this.turboGain.connect(this.masterGain);
        this.turboOsc.start();

        // --- Tire Screech (looped bandpass noise) ---
        const screechSrc = this.ctx.createBufferSource();
        screechSrc.buffer = this.noiseBuffer;
        screechSrc.loop = true;
        this.screechFilter = this.ctx.createBiquadFilter();
        this.screechFilter.type = 'bandpass';
        this.screechFilter.frequency.value = 1350;
        this.screechFilter.Q.value = 5.5;
        this.screechGain = this.ctx.createGain();
        this.screechGain.gain.value = 0;
        screechSrc.connect(this.screechFilter);
        this.screechFilter.connect(this.screechGain);
        this.screechGain.connect(this.masterGain);
        screechSrc.start();

        // --- Wet Aquaplane Spray Hiss ---
        const wetSrc = this.ctx.createBufferSource();
        wetSrc.buffer = this.noiseBuffer;
        wetSrc.loop = true;
        this.wetFilter = this.ctx.createBiquadFilter();
        this.wetFilter.type = 'highpass';
        this.wetFilter.frequency.value = 1600;
        this.wetGain = this.ctx.createGain();
        this.wetGain.gain.value = 0;
        wetSrc.connect(this.wetFilter);
        this.wetFilter.connect(this.wetGain);
        this.wetGain.connect(this.masterGain);
        wetSrc.start();

        // --- Nitrous Roar ---
        const nosSrc = this.ctx.createBufferSource();
        nosSrc.buffer = this.noiseBuffer;
        nosSrc.loop = true;
        this.nosFilter = this.ctx.createBiquadFilter();
        this.nosFilter.type = 'bandpass';
        this.nosFilter.frequency.value = 460;
        this.nosFilter.Q.value = 0.8;
        this.nosGain = this.ctx.createGain();
        this.nosGain.gain.value = 0;
        nosSrc.connect(this.nosFilter);
        this.nosFilter.connect(this.nosGain);
        this.nosGain.connect(this.masterGain);
        this.nosGain.connect(this.reverbNode);
        nosSrc.start();

        // --- Off-road Gravel & Dirt Crunch ---
        const gravelSrc = this.ctx.createBufferSource();
        gravelSrc.buffer = this.noiseBuffer;
        gravelSrc.loop = true;
        this.gravelFilter = this.ctx.createBiquadFilter();
        this.gravelFilter.type = 'bandpass';
        this.gravelFilter.frequency.value = 540;
        this.gravelFilter.Q.value = 0.7;
        this.gravelGain = this.ctx.createGain();
        this.gravelGain.gain.value = 0;
        gravelSrc.connect(this.gravelFilter);
        this.gravelFilter.connect(this.gravelGain);
        this.gravelGain.connect(this.masterGain);
        gravelSrc.start();

        // --- Police Pursuit Siren ---
        this.sirenOsc = this.ctx.createOscillator();
        this.sirenOsc.type = 'triangle';
        this.sirenOsc.frequency.value = 720;
        const sirenFilter = this.ctx.createBiquadFilter();
        sirenFilter.type = 'bandpass';
        sirenFilter.frequency.value = 1100;
        sirenFilter.Q.value = 1.6;
        this.sirenGain = this.ctx.createGain();
        this.sirenGain.gain.value = 0;
        this.sirenOsc.connect(sirenFilter);
        sirenFilter.connect(this.sirenGain);
        this.sirenGain.connect(this.masterGain);
        this.sirenGain.connect(this.reverbNode);
        this.sirenOsc.start();

        // --- High-Speed & Airborne Wind Rush ---
        const windSrc = this.ctx.createBufferSource();
        windSrc.buffer = this.noiseBuffer;
        windSrc.loop = true;
        this.windFilter = this.ctx.createBiquadFilter();
        this.windFilter.type = 'bandpass';
        this.windFilter.frequency.value = 650;
        this.windFilter.Q.value = 0.6;
        this.windGain = this.ctx.createGain();
        this.windGain.gain.value = 0;
        windSrc.connect(this.windFilter);
        this.windFilter.connect(this.windGain);
        this.windGain.connect(this.masterGain);
        windSrc.start();

        this.musicGain = this.ctx.createGain();
        this.musicGain.gain.value = 0;
        this.musicGain.connect(this.masterGain);

        this.initialized = true;
        this.preloadAudioAssets();
      } catch {
        // Gracefully skip audio if blocked
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private preloadAudioAssets() {
    if (!this.ctx) return;
    if (!this.musicBuffer && !this.musicLoading) {
      this.musicLoading = true;
      fetch('./assets/audio/race_theme.wav')
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((buf) => (buf && this.ctx ? this.ctx.decodeAudioData(buf) : null))
        .then((decoded) => {
          this.musicLoading = false;
          if (!decoded || !this.ctx || !this.musicGain) return;
          this.musicBuffer = decoded;
          this.startMusicSourceIfReady();
          this.syncMusicGain();
        })
        .catch(() => {
          this.musicLoading = false;
        });
    }
    if (!this.cheerBuffer && !this.cheerLoading) {
      this.cheerLoading = true;
      fetch('./assets/audio/crowd_cheer.wav')
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((buf) => (buf && this.ctx ? this.ctx.decodeAudioData(buf) : null))
        .then((decoded) => {
          this.cheerLoading = false;
          if (decoded) this.cheerBuffer = decoded;
        })
        .catch(() => {
          this.cheerLoading = false;
        });
    }
  }

  private startMusicSourceIfReady() {
    if (!this.ctx || !this.musicGain || !this.musicBuffer || this.musicSource) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.musicBuffer;
    src.loop = true;
    src.connect(this.musicGain);
    src.start(0);
    this.musicSource = src;
  }

  private syncMusicGain() {
    if (!this.ctx || !this.musicGain) return;
    const target = this.musicWanted && !this.muted && !this.tempMuted && this.radioStationIdx === 0 ? 0.24 : 0;
    this.musicGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.22);
  }

  public playCrowdCheer(volume = 0.34) {
    if (!this.ctx || !this.masterGain || this.muted || this.tempMuted) return;
    if (!this.cheerBuffer) {
      this.preloadAudioAssets();
      return;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = this.cheerBuffer;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.05, Math.min(0.65, volume)), this.ctx.currentTime);
    src.connect(g);
    g.connect(this.masterGain);
    src.start(0);
  }

  public update(params: {
    active: boolean;
    rpm: number;
    throttle: number;
    gear: string;
    turboNorm: number;
    nosActive: boolean;
    driftAmount: number;
    aquaplane?: number;
    reverbWet?: number;
    backfire?: boolean;
    offroad?: number;
    policeProximity?: number;
    speedKmh?: number;
    airborne?: boolean;
    finalLap?: boolean;
  }) {
    if (!this.initialized || !this.ctx || !this.engineGain || !this.engineOsc1 || !this.engineOsc2 || !this.engineSub || !this.engineFilter) {
      return;
    }
    const now = this.ctx.currentTime;
    this.musicWanted = params.active;
    if (params.active && this.musicBuffer && !this.musicSource) {
      this.startMusicSourceIfReady();
    }
    if (this.musicSource) {
      const targetRate = params.finalLap ? 1.12 : params.nosActive ? 1.07 : 1.0;
      this.musicSource.playbackRate.setTargetAtTime(targetRate, now, 0.35);
    }
    this.syncMusicGain();

    if (!params.active || this.muted || this.tempMuted) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.turboGain?.gain.setTargetAtTime(0, now, 0.08);
      this.screechGain?.gain.setTargetAtTime(0, now, 0.06);
      this.wetGain?.gain.setTargetAtTime(0, now, 0.06);
      this.nosGain?.gain.setTargetAtTime(0, now, 0.06);
      this.gravelGain?.gain.setTargetAtTime(0, now, 0.06);
      this.sirenGain?.gain.setTargetAtTime(0, now, 0.12);
      this.windGain?.gain.setTargetAtTime(0, now, 0.12);
      return;
    }

    const baseFreq = 46 + params.rpm * 145 + (params.nosActive ? 22 : 0);
    this.engineOsc1.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.engineOsc2.frequency.setTargetAtTime(baseFreq * 1.995, now, 0.03);
    this.engineSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.03);
    this.engineFilter.frequency.setTargetAtTime(260 + params.rpm * 1020 + params.throttle * 440, now, 0.04);
    this.engineGain.gain.setTargetAtTime(0.11 + params.throttle * 0.14 + params.rpm * 0.07, now, 0.04);

    if (this.reverbGain) {
      const rw = Math.max(0.05, Math.min(0.45, params.reverbWet ?? 0.1));
      this.reverbGain.gain.setTargetAtTime(rw, now, 0.12);
    }

    if (this.turboOsc && this.turboGain) {
      this.turboOsc.frequency.setTargetAtTime(950 + params.turboNorm * 2400, now, 0.05);
      this.turboGain.gain.setTargetAtTime(params.turboNorm * 0.045, now, 0.05);
    }

    // Wastegate flutter ("stu-tu-tu!") on upshift or sudden boost lift
    if ((params.gear !== this.prevGear && parseInt(params.gear, 10) > parseInt(this.prevGear, 10) && params.turboNorm > 0.35) ||
        (this.prevBoost > 0.58 && params.turboNorm < this.prevBoost - 0.16)) {
      this.playWastegateFlutter(this.prevBoost);
    }
    this.prevBoost = params.turboNorm;
    this.prevGear = params.gear;

    // Combustion exhaust backfire pop
    if (params.backfire) {
      this.playBackfirePop();
    }

    // Tire screech
    if (this.screechGain && this.screechFilter) {
      const sVol = Math.min(0.16, Math.max(0, params.driftAmount) * 0.14);
      this.screechGain.gain.setTargetAtTime(sVol, now, 0.05);
      this.screechFilter.frequency.setTargetAtTime(1180 + Math.min(1, params.driftAmount) * 420, now, 0.05);
    }

    // Wet aquaplane tire spray hiss
    if (this.wetGain && this.wetFilter) {
      const aq = Math.max(0, Math.min(1, params.aquaplane ?? 0));
      this.wetGain.gain.setTargetAtTime(aq * 0.11, now, 0.06);
      this.wetFilter.frequency.setTargetAtTime(1400 + aq * 1600, now, 0.08);
    }

    // Nitrous roar
    if (this.nosGain && this.nosFilter) {
      this.nosGain.gain.setTargetAtTime(params.nosActive ? 0.24 : 0, now, 0.05);
      this.nosFilter.frequency.setTargetAtTime(params.nosActive ? 620 + params.rpm * 380 : 380, now, 0.06);
    }

    // Off-road gravel/dirt shoulder crunch
    if (this.gravelGain && this.gravelFilter) {
      const gr = Math.max(0, Math.min(1, params.offroad ?? 0));
      this.gravelGain.gain.setTargetAtTime(gr * 0.13, now, 0.06);
      this.gravelFilter.frequency.setTargetAtTime(420 + gr * 480, now, 0.06);
    }

    // Distance-attenuated police pursuit siren wail
    if (this.sirenOsc && this.sirenGain) {
      const prox = Math.max(0, Math.min(1, params.policeProximity ?? 0));
      if (prox > 0.03) {
        this.sirenPhase += 0.11;
        const wail = Math.sin(this.sirenPhase) * 0.5 + 0.5;
        this.sirenOsc.frequency.setTargetAtTime(640 + wail * 560, now, 0.04);
        this.sirenGain.gain.setTargetAtTime(prox * 0.068, now, 0.1);
      } else {
        this.sirenGain.gain.setTargetAtTime(0, now, 0.14);
      }
    }

    // High-speed & airborne wind rush
    if (this.windGain && this.windFilter) {
      const spdNorm = Math.max(0, Math.min(1, ((params.speedKmh ?? 0) - 180) / 190));
      const windLevel = Math.max(spdNorm * 0.095, params.airborne ? 0.12 : 0);
      this.windGain.gain.setTargetAtTime(windLevel, now, 0.1);
      this.windFilter.frequency.setTargetAtTime(520 + spdNorm * 950 + (params.airborne ? 320 : 0), now, 0.1);
    }
  }

  private playWastegateFlutter(strength: number) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const t = now + i * 0.062;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2400 - i * 320, t);
      filter.Q.value = 3.2;
      const gain = this.ctx.createGain();
      const peak = Math.min(0.14, (0.06 + strength * 0.07) * Math.pow(0.68, i));
      gain.gain.setValueAtTime(peak, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      if (this.reverbNode) gain.connect(this.reverbNode);
      src.start(t);
      src.stop(t + 0.06);
    }
  }

  public playBackfirePop() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1100 + Math.random() * 550, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + 0.09);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.19, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    if (this.reverbNode) gain.connect(this.reverbNode);
    src.start(now);
    src.stop(now + 0.12);
  }

  public playNearMiss() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1200, now);
    filter.frequency.exponentialRampToValueAtTime(280, now + 0.24);
    filter.Q.value = 1.4;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.27);
  }

  public playCollision(intensity: number) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const vol = Math.min(0.35, 0.08 + intensity * 0.25);

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);
    const oGain = this.ctx.createGain();
    oGain.gain.setValueAtTime(vol, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(oGain);
    oGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  public playBeep(go = false) {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(go ? 880 : 440, now);
    if (go) osc.frequency.exponentialRampToValueAtTime(1046, now + 0.18);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (go ? 0.36 : 0.18));
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + (go ? 0.38 : 0.2));
  }

  public playBoostPad() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.28);
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 1800;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.34);
  }

  public playDriftStageChime(stage: 1 | 2) {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const freqs = stage === 2 ? [659.25, 987.77, 1318.5] : [523.25, 783.99];
    freqs.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = stage === 2 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.04);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.12, now + i * 0.04 + 0.14);
      const filter = this.ctx!.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = stage === 2 ? 3200 : 2400;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.001, now + i * 0.04);
      g.gain.linearRampToValueAtTime(stage === 2 ? 0.11 : 0.095, now + i * 0.04 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.04 + 0.22);
      osc.connect(filter);
      filter.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.04);
      osc.stop(now + i * 0.04 + 0.24);
    });
  }

  public playDriftBoostRelease(stage: 1 | 2) {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const dur = stage === 2 ? 0.56 : 0.36;
    const startF = stage === 2 ? 190 : 240;
    const endF = stage === 2 ? 1120 : 820;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(startF, now);
    osc.frequency.exponentialRampToValueAtTime(endF, now + dur * 0.55);
    osc.frequency.exponentialRampToValueAtTime(startF * 1.8, now + dur);

    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(stage === 2 ? 130 : 110, now);
    sub.frequency.exponentialRampToValueAtTime(48, now + 0.22);

    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(stage === 2 ? 950 : 780, now);
    f.frequency.exponentialRampToValueAtTime(stage === 2 ? 2600 : 1900, now + dur * 0.6);
    f.Q.value = 1.6;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(stage === 2 ? 0.22 : 0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    const subG = this.ctx.createGain();
    subG.gain.setValueAtTime(stage === 2 ? 0.26 : 0.18, now);
    subG.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    osc.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    sub.connect(subG);
    subG.connect(this.masterGain);
    osc.start(now);
    sub.start(now);
    osc.stop(now + dur + 0.02);
    sub.stop(now + 0.26);
  }

  public playCrystalPickup(ultimateReady = false) {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = ultimateReady ? [880, 1174.66, 1567.98, 2093] : [987.77, 1318.5];
    notes.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.045);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.04, now + i * 0.045 + 0.16);
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.001, now + i * 0.045);
      g.gain.linearRampToValueAtTime(ultimateReady ? 0.14 : 0.1, now + i * 0.045 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.045 + 0.24);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.045);
      osc.stop(now + i * 0.045 + 0.26);
    });
  }

  public playShieldBlock() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.16);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  public playLapChime(finalFinish = false) {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = finalFinish ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 659.25];
    notes.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.001, now + i * 0.08);
      g.gain.linearRampToValueAtTime(0.18, now + i * 0.08 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.38);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.08);
      osc.stop(now + i * 0.08 + 0.4);
    });
  }

  public playHorn() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    for (const freq of [392, 493.88]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 1400;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.095, now + 0.02);
      g.gain.setValueAtTime(0.095, now + 0.24);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      osc.connect(f);
      f.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.36);
    }
  }

  public playShutter() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 2200;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    src.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.07);
  }

  public playAchievement() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    [587.33, 880, 1174.66].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.001, now + i * 0.07);
      g.gain.linearRampToValueAtTime(0.14, now + i * 0.07 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.36);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.07);
      osc.stop(now + i * 0.07 + 0.38);
    });
  }

  public playJumpTakeoff() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.26);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.30);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.32);
  }

  public playHeavyLanding(intensity = 0.7) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const vol = Math.min(0.32, 0.12 + intensity * 0.18);
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.22);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.26);
    // Crisp suspension rattle burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 680;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(vol * 0.45, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    src.connect(f);
    f.connect(ng);
    ng.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.16);
  }

  public playPlasmaShot() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(1180, now);
    osc.frequency.exponentialRampToValueAtTime(210, now + 0.13);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(1600, now);
    f.frequency.exponentialRampToValueAtTime(420, now + 0.13);
    f.Q.value = 2.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  public playExplosion(intensity = 0.9) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const amp = Math.min(0.45, 0.18 + intensity * 0.22);
    // Sub bass punch
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(125, now);
    sub.frequency.exponentialRampToValueAtTime(24, now + 0.42);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(amp, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    sub.connect(sg);
    sg.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.5);
    // Filtered rumble burst
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1400, now);
    lp.frequency.exponentialRampToValueAtTime(140, now + 0.55);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(amp * 0.75, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
    noise.connect(lp);
    lp.connect(ng);
    ng.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.6);
  }

  public playShieldActivate() {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    [330, 495, 660, 990].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq * 0.85, now + i * 0.03);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.15, now + 0.34);
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.001, now + i * 0.03);
      g.gain.linearRampToValueAtTime(0.075, now + i * 0.03 + 0.05);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.03);
      osc.stop(now + 0.52);
    });
  }

  public playPowerZap(pitch = 1.0) {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340 * pitch, now);
    osc.frequency.exponentialRampToValueAtTime(1040 * pitch, now + 0.14);
    osc.frequency.exponentialRampToValueAtTime(480 * pitch, now + 0.30);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.36);
  }

  public dispose() {
    if (this.radioTimer !== null) {
      window.clearInterval(this.radioTimer);
      this.radioTimer = null;
    }
    if (this.musicSource) {
      try {
        this.musicSource.stop();
      } catch {
        // ignore if already stopped
      }
      this.musicSource = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.initialized = false;
  }
}
