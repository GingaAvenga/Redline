// Web Audio 3D spatial acoustic engine: firing-order combustion AudioWorklet (with oscillator fallback),
// pluggable Engine Simulator bank/bridge hooks, speed-of-sound DelayNode Doppler, 2.5D wall occlusion,
// stereo 1st-order wall reflections, and shared venue ConvolverNode reverb buses.
import { ENGINE_PROFILES, SPEED_OF_SOUND, createDrivetrain, stepDrivetrain, buildAcousticWorld, computeVirtualMic, solveCarAcoustics } from './acoustics.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function safeSet(param, value, now, tau = 0.03) {
  if (!param || !Number.isFinite(value)) return;
  const v = clamp(value, -1e6, 1e6);
  if (tau <= 0) param.setValueAtTime(v, now);
  else param.setTargetAtTime(v, now, tau);
}

const WORKLET_CODE = `
class CombustionProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 2000, minValue: 0, maxValue: 22000, automationRate: 'k-rate' },
      { name: 'load', defaultValue: 0.2, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'cyl', defaultValue: 6, minValue: 1, maxValue: 12, automationRate: 'k-rate' },
      { name: 'stroke', defaultValue: 4, minValue: 2, maxValue: 4, automationRate: 'k-rate' },
      { name: 'lope', defaultValue: 0.05, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'rasp', defaultValue: 0.55, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'turbo', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'ers', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'exhaustHz', defaultValue: 220, minValue: 60, maxValue: 1200, automationRate: 'k-rate' },
      { name: 'shiftCut', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'limiter', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'pop', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'running', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.phase = Math.random();
    this.turboPhase = 0;
    this.ersPhase = 0;
    this.sRpm = -1;
    this.sLoad = 0.2;
    this.popLp = 0;
    this.lp1 = 0;
    this.lp2 = 0;
    this.bp1 = 0;
    this.bp2 = 0;
    this.seed = (Math.random() * 1e9) | 0 || 1234567;
  }

  rand() {
    let x = this.seed | 0;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.seed = x;
    return ((x >>> 0) / 4294967296) * 2 - 1;
  }

  process(inputs, outputs, parameters) {
    const out = outputs[0][0];
    if (!out) return true;
    const rpm = parameters.rpm[0];
    const load = parameters.load[0];
    const cyl = Math.max(1, Math.round(parameters.cyl[0]));
    const stroke = parameters.stroke[0] < 3 ? 2 : 4;
    const lope = parameters.lope[0];
    const rasp = parameters.rasp[0];
    const turbo = parameters.turbo[0];
    const ers = parameters.ers[0];
    const exhHz = parameters.exhaustHz[0];
    const shiftCut = parameters.shiftCut[0];
    const limiter = parameters.limiter[0];
    const pop = parameters.pop[0];
    const running = parameters.running[0];

    if (running < 0.02 || rpm < 80) {
      this.sRpm = -1;
      out.fill(0);
      return true;
    }

    if (this.sRpm < 0) {
      this.sRpm = rpm;
      this.sLoad = load;
    }

    const sr = sampleRate;
    const bpQ = 0.92;
    const invCyl = 1 / cyl;

    for (let i = 0; i < out.length; i++) {
      this.sRpm += 0.004 * (rpm - this.sRpm);
      this.sLoad += 0.006 * (load - this.sLoad);
      const sRpm = this.sRpm;
      const sLoad = this.sLoad;

      const cylHz = (sRpm / 60) / (stroke === 2 ? 1 : 2);
      const dPhase = cylHz / sr;
      const tInc = (1100 + sRpm * 0.22) / sr;
      const eInc = (650 + sRpm * 0.16) / sr;
      const fCutoff = Math.min(0.45, (exhHz * (1 + sLoad * 1.4 + (sRpm / 12000))) / sr);
      const bpCoeff = 2 * Math.sin(Math.PI * Math.min(0.42, (exhHz * 1.6) / sr));

      this.phase += dPhase;
      if (this.phase >= 1) this.phase -= 1;

      // Sum firing-order cylinder combustion impulses
      let sum = 0;
      for (let c = 0; c < cyl; c++) {
        const lopeOff = lope * ((c % 2 === 0 ? 0.038 : -0.024) + (c % 3 === 0 ? 0.015 : 0));
        let p = this.phase + c * invCyl + lopeOff;
        p = p - Math.floor(p);
        // Sharp combustion pressure rise + exponential exhaust decay
        const pulse = p < 0.14
          ? Math.sin((p / 0.14) * Math.PI * 0.5)
          : Math.exp(-(p - 0.14) * (5.5 + sLoad * 3.5));
        const bark = Math.sin(p * Math.PI * 2) * 0.35 + Math.sin(p * Math.PI * 4) * (0.18 + rasp * 0.26);
        sum += (pulse * 0.72 + bark * 0.28);
      }
      sum *= invCyl;

      // Throttle load harmonic saturation + low-passed decel crackle
      const drive = 1.1 + sLoad * (2.2 + rasp * 1.4);
      let sig = Math.tanh(sum * drive);

      // Ignition cut / rev limiter stutter
      const cutGate = shiftCut > 0.2 ? 0.12 : (limiter > 0.5 && (this.phase % 0.25) < 0.09 ? 0.18 : 1.0);
      sig *= cutGate;

      // Exhaust pop / decel burble (low-passed to avoid high-frequency chirps)
      const noise = this.rand();
      this.popLp += 0.08 * (noise - this.popLp);
      if (pop > 0.05) sig += this.popLp * pop * 0.42;
      if (sLoad < 0.14 && sRpm > 3600 && noise > 0.96) sig += this.popLp * 0.14 * rasp;

      // Exhaust manifold resonance (LP + damped BP)
      this.lp1 += fCutoff * (sig - this.lp1);
      this.lp2 += fCutoff * (this.lp1 - this.lp2);
      this.bp1 += bpCoeff * this.bp2;
      const hp = sig - this.bp1 - bpQ * this.bp2;
      this.bp2 += bpCoeff * hp;

      let mixed = this.lp2 * 0.65 + this.bp2 * (0.45 + rasp * 0.35) + sig * (0.15 + sLoad * 0.2);

      // Subtle turbocharger spool & ERS electric motor whine
      if (turbo > 0.02) {
        this.turboPhase += tInc;
        if (this.turboPhase >= 1) this.turboPhase -= 1;
        const air = this.popLp * 0.35;
        mixed += (Math.sin(this.turboPhase * 6.283185) + air) * turbo * (0.004 + sLoad * 0.010);
      }
      if (ers > 0.02) {
        this.ersPhase += eInc;
        if (this.ersPhase >= 1) this.ersPhase -= 1;
        mixed += Math.sin(this.ersPhase * 6.283185) * ers * 0.014;
      }

      out[i] = clamp(mixed * running * 0.55, -0.95, 0.95);
    }
    return true;
  }
}
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
registerProcessor('combustion-processor', CombustionProcessor);
`;

function createNoiseBuffer(ctx, seconds = 2.0) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let seed = 987654321;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    data[i] = (seed / 4294967296) * 2 - 1;
  }
  return buf;
}

function createVenueIR(ctx, kind) {
  const sr = ctx.sampleRate;
  const dur = kind === 'concrete' ? 2.1 : kind === 'forest' ? 1.6 : 1.4;
  const len = Math.floor(sr * dur);
  const buf = ctx.createBuffer(2, len, sr);
  let seed = kind === 'concrete' ? 11111 : kind === 'forest' ? 22222 : 33333;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    const alpha = kind === 'concrete' ? 0.55 : kind === 'forest' ? 0.16 : 0.28;
    const decay = kind === 'concrete' ? 3.2 : kind === 'forest' ? 4.4 : 5.2;
    const gain = kind === 'concrete' ? 0.42 : kind === 'forest' ? 0.24 : 0.18;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      let env = Math.exp(-t * decay);
      // Early discrete slap echoes for concrete canyons & stadium bowls
      if (kind === 'concrete' && i > 0) {
        if (Math.abs(t - 0.028) < 0.002 || Math.abs(t - 0.064) < 0.002 || Math.abs(t - 0.11) < 0.0025) {
          env *= 2.2;
        }
      }
      lp += alpha * (nextRand() - lp);
      d[i] = lp * env * gain;
    }
  }
  return buf;
}

export function computeBankMix(zones, rpm, load, dtState = null) {
  const n = Array.isArray(zones) ? zones.length : 0;
  if (!n) return [];
  const r = Math.max(200, Number.isFinite(rpm) ? rpm : zones[0].rpm || 2000);
  const l = clamp(Number.isFinite(load) ? load : 0, 0, 1);
  const cut = dtState?.shiftCutT > 0 ? 0.16 : (dtState?.limiter > 0.5 && (r % 120) < 48 ? 0.45 : 1.0);
  const onBase = l <= 0 ? 0 : (l >= 1 ? 1 : Math.sin(l * Math.PI * 0.5)) * cut * 0.72;
  const offBase = l >= 1 ? 0 : (l <= 0 ? 1 : Math.cos(l * Math.PI * 0.5)) * cut * 0.52;

  let i0 = 0, i1 = 0, w0 = 1, w1 = 0;
  if (n > 1) {
    if (r <= zones[0].rpm) {
      i0 = i1 = 0;
    } else if (r >= zones[n - 1].rpm) {
      i0 = i1 = n - 1;
    } else {
      for (let i = 0; i < n - 1; i++) {
        if (r <= zones[i + 1].rpm) {
          i0 = i;
          i1 = i + 1;
          const span = Math.max(1, zones[i1].rpm - zones[i0].rpm);
          const t = clamp((r - zones[i0].rpm) / span, 0, 1);
          w0 = Math.cos(t * Math.PI * 0.5);
          w1 = Math.sin(t * Math.PI * 0.5);
          break;
        }
      }
    }
  }

  return zones.map((z, i) => {
    const w = i === i0 ? (i0 === i1 ? 1 : w0) : i === i1 ? w1 : 0;
    return {
      rate: clamp(r / Math.max(200, z.rpm || 6000), 0.35, 3.2),
      onGain: onBase * w,
      offGain: offBase * w,
    };
  });
}

export function createAudioEngine() {
  let ctx = null;
  let masterGain = null;
  let limiterComp = null;
  let noiseBuf = null;
  let revBuses = null;
  let workletReady = false;
  let workletLoading = false;
  let banksLoading = false;
  let banksLoaded = false;
  let enabled = false;
  let debugRays = false;
  let volume = 0.7;
  let world = null;
  let mic = computeVirtualMic(null);
  let rayAcc = 0;
  let ws = null;
  let wsUrl = null;
  let wsAcc = 0;

  const voices = new Map();
  const customBanks = new Map();
  let lastDebug = {
    enabled: false,
    running: false,
    worldStats: null,
    mic,
    focusCarId: 0,
    focusDrivetrain: null,
    reverbMix: { concrete: 0, forest: 0, open: 1 },
    loadedBanks: [],
    rays: [],
  };

  function normalizeBank(bank) {
    if (!bank) return null;
    if (Array.isArray(bank.zones) && bank.zones.length) {
      const zones = bank.zones
        .filter(z => z && (z.onLoad || z.offLoad))
        .map(z => ({ rpm: Number(z.rpm) || 6000, onLoad: z.onLoad || z.offLoad, offLoad: z.offLoad || z.onLoad }))
        .sort((a, b) => a.rpm - b.rpm);
      return zones.length ? { zones } : null;
    }
    if (bank.onLoad || bank.offLoad) {
      return { zones: [{ rpm: Number(bank.baseRpm) || 6000, onLoad: bank.onLoad || bank.offLoad, offLoad: bank.offLoad || bank.onLoad }] };
    }
    return null;
  }

  async function loadBuiltInBanks() {
    if (!ctx || banksLoading || banksLoaded) return;
    banksLoading = true;
    try {
      const embedded = typeof globalThis !== 'undefined' ? globalThis.__REDLINE_ENGINE_BANKS__ : null;
      let manifest = embedded?.manifest || null;
      if (!manifest && typeof fetch === 'function') {
        const res = await fetch('./assets/audio/manifest.json');
        if (!res.ok) return;
        manifest = await res.json();
      }
      if (!manifest?.families) return;

      const getWavBytes = async rel => {
        if (embedded?.getWavBuffer) return await embedded.getWavBuffer(rel);
        const r = await fetch(`./assets/audio/${rel}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return await r.arrayBuffer();
      };

      const families = Object.values(manifest.families);
      await Promise.all(families.map(async fam => {
        if (!Array.isArray(fam?.zones) || !Array.isArray(fam?.tiers)) return;
        const decodedZones = await Promise.all(fam.zones.map(async z => {
          const [offAb, onAb] = await Promise.all([getWavBytes(z.off), getWavBytes(z.on)]);
          const [offLoad, onLoad] = await Promise.all([
            ctx.decodeAudioData(offAb.slice(0)),
            ctx.decodeAudioData(onAb.slice(0)),
          ]);
          return { rpm: z.rpm, offLoad, onLoad };
        }));
        for (const tierId of fam.tiers) loadEngineBank(tierId, { zones: decodedZones });
      }));
      banksLoaded = true;
    } catch {
      // Missing WAVs or offline unbundled file:// keeps CombustionProcessor active
    } finally {
      banksLoading = false;
    }
  }

  function connectOptionalBridge() {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    try {
      const qp = new URLSearchParams(window.location.search);
      const url = qp.get('enginesim');
      if (!url || url === wsUrl) return;
      wsUrl = url;
      ws = new WebSocket(url);
      ws.onerror = () => { ws = null; };
      ws.onclose = () => { ws = null; };
    } catch { ws = null; }
  }

  async function ensureContext() {
    if (typeof window === 'undefined') return null;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) {
      ctx = new AC({ latencyHint: 'interactive' });
      masterGain = ctx.createGain();
      masterGain.gain.value = enabled ? volume : 0;

      limiterComp = ctx.createDynamicsCompressor();
      limiterComp.threshold.value = -8;
      limiterComp.knee.value = 12;
      limiterComp.ratio.value = 6;
      limiterComp.attack.value = 0.003;
      limiterComp.release.value = 0.15;

      masterGain.connect(limiterComp);
      limiterComp.connect(ctx.destination);

      noiseBuf = createNoiseBuffer(ctx, 2.0);
      revBuses = {
        open: { conv: ctx.createConvolver(), gain: ctx.createGain() },
        forest: { conv: ctx.createConvolver(), gain: ctx.createGain() },
        concrete: { conv: ctx.createConvolver(), gain: ctx.createGain() },
      };
      revBuses.open.conv.buffer = createVenueIR(ctx, 'open');
      revBuses.forest.conv.buffer = createVenueIR(ctx, 'forest');
      revBuses.concrete.conv.buffer = createVenueIR(ctx, 'concrete');
      revBuses.open.gain.gain.value = 0.55;
      revBuses.forest.gain.gain.value = 0.65;
      revBuses.concrete.gain.gain.value = 0.78;
      for (const b of Object.values(revBuses)) {
        b.conv.connect(b.gain);
        b.gain.connect(masterGain);
      }

      if (ctx.audioWorklet && !workletLoading && !workletReady) {
        workletLoading = true;
        try {
          const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
          const url = URL.createObjectURL(blob);
          await ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          workletReady = true;
          // Upgrade any fallback voices if worklet loaded after voices started
          for (const v of voices.values()) upgradeVoiceToWorklet(v);
        } catch {
          workletReady = false;
        } finally {
          workletLoading = false;
        }
      }
      loadBuiltInBanks();
      connectOptionalBridge();
    }
    if (ctx.state === 'suspended' && enabled) {
      try { await ctx.resume(); } catch { }
    }
    return ctx;
  }

  function createFallbackSource(dryMix, prof) {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const g = ctx.createGain();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    filter.type = 'lowpass';
    filter.frequency.value = prof.exhaustHz * 2;
    g.gain.value = 0.25;
    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(g);
    g.connect(dryMix);
    osc1.start();
    osc2.start();
    return { kind: 'osc', osc1, osc2, filter, gain: g };
  }

  function createWorkletSource(dryMix, prof) {
    const node = new AudioWorkletNode(ctx, 'combustion-processor', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    const now = ctx.currentTime;
    safeSet(node.parameters.get('cyl'), prof.cyl, now, 0);
    safeSet(node.parameters.get('stroke'), prof.stroke, now, 0);
    safeSet(node.parameters.get('lope'), prof.lope, now, 0);
    safeSet(node.parameters.get('rasp'), prof.rasp, now, 0);
    safeSet(node.parameters.get('turbo'), prof.turbo, now, 0);
    safeSet(node.parameters.get('ers'), prof.ers, now, 0);
    safeSet(node.parameters.get('exhaustHz'), prof.exhaustHz, now, 0);
    node.connect(dryMix);
    return { kind: 'worklet', node };
  }

  function createBankSource(dryMix, bank) {
    const phaseBase = Math.random();
    const zones = bank.zones.map((z, idx) => {
      const onSrc = ctx.createBufferSource();
      const offSrc = ctx.createBufferSource();
      onSrc.buffer = z.onLoad;
      offSrc.buffer = z.offLoad;
      onSrc.loop = true;
      offSrc.loop = true;
      const onGain = ctx.createGain();
      const offGain = ctx.createGain();
      onGain.gain.value = 0;
      offGain.gain.value = 0;
      onSrc.connect(onGain);
      offSrc.connect(offGain);
      onGain.connect(dryMix);
      offGain.connect(dryMix);
      const frac = (phaseBase + idx * 0.31) % 1;
      onSrc.start(0, frac * Math.max(0.01, z.onLoad.duration));
      offSrc.start(0, frac * Math.max(0.01, z.offLoad.duration));
      return { rpm: z.rpm, onSrc, offSrc, onGain, offGain };
    });
    return { kind: 'bank', zones };
  }

  function disposeSource(src) {
    if (!src) return;
    try {
      if (src.kind === 'worklet') src.node.disconnect();
      else if (src.kind === 'osc') { src.osc1.stop(); src.osc2.stop(); src.osc1.disconnect(); src.osc2.disconnect(); src.gain.disconnect(); }
      else if (src.kind === 'bank') {
        for (const z of src.zones) {
          z.onSrc.stop(); z.offSrc.stop();
          z.onGain.disconnect(); z.offGain.disconnect();
        }
      }
    } catch { }
  }

  function upgradeVoiceToWorklet(v) {
    if (!ctx || !workletReady || !v || v.src?.kind !== 'osc') return;
    disposeSource(v.src);
    v.src = createWorkletSource(v.dryMix, v.drivetrain.prof);
  }

  function createVoice(car, tier) {
    const prof = ENGINE_PROFILES[tier.id] || ENGINE_PROFILES.gt3;
    const vmax = (tier.vmax || 220) / 3.6;
    const drivetrain = createDrivetrain(tier.id, vmax);

    // Per-car deterministic acoustic fingerprint so pack cars sound distinct rather than robotic unison
    const h1 = Math.abs(Math.sin((car.id + 1) * 12.9898 + (car.num || 1) * 78.233) * 43758.5453) % 1;
    const h2 = Math.abs(Math.sin((car.id + 3) * 39.3468 + (car.num || 1) * 11.135) * 24634.6345) % 1;
    const h3 = Math.abs(Math.sin((car.id + 7) * 93.9898 + (car.num || 1) * 67.345) * 19532.1234) % 1;
    const pitchDetune = 0.962 + h1 * 0.076;
    const squealDetune = 0.86 + h2 * 0.30;
    const squealRatio = 1.012 + h3 * 0.022;
    const wobblePhase = h1 * 6.283;

    const dryMix = ctx.createGain();
    dryMix.gain.value = prof.vol * (0.44 + h3 * 0.08);

    // Per-car exhaust formant EQ for distinct tonal character across the field
    const toneEq = ctx.createBiquadFilter();
    toneEq.type = 'peaking';
    toneEq.frequency.value = 240 + h2 * 880;
    toneEq.Q.value = 1.2 + h3 * 1.6;
    toneEq.gain.value = -3.5 + h1 * 8.5;
    dryMix.connect(toneEq);

    const bank = customBanks.get(tier.id);
    const src = bank
      ? createBankSource(dryMix, bank)
      : workletReady
        ? createWorkletSource(dryMix, prof)
        : createFallbackSource(dryMix, prof);

    // Continuous tire scrub + surface rumble noise
    const tireSrc = ctx.createBufferSource();
    tireSrc.buffer = noiseBuf;
    tireSrc.loop = true;
    const tireBp = ctx.createBiquadFilter();
    tireBp.type = 'bandpass';
    tireBp.frequency.value = 1150;
    tireBp.Q.value = 2.4;
    const tireGain = ctx.createGain();
    tireGain.gain.value = 0;
    tireSrc.connect(tireBp);
    tireBp.connect(tireGain);
    tireGain.connect(dryMix);
    tireSrc.start(0, Math.random() * 1.5);

    // Resonant tire squeal layer (dual detuned FM-modulated oscillators, silent during mild grip)
    const squealOsc1 = ctx.createOscillator();
    squealOsc1.type = 'sawtooth';
    squealOsc1.frequency.value = 920;
    const squealOsc2 = ctx.createOscillator();
    squealOsc2.type = 'sawtooth';
    squealOsc2.frequency.value = 935;
    const squealMod = ctx.createOscillator();
    squealMod.type = 'sine';
    squealMod.frequency.value = 28;
    const squealModGain = ctx.createGain();
    squealModGain.gain.value = 14;
    squealMod.connect(squealModGain);
    squealModGain.connect(squealOsc1.frequency);
    squealModGain.connect(squealOsc2.frequency);
    const squealBp = ctx.createBiquadFilter();
    squealBp.type = 'bandpass';
    squealBp.frequency.value = 960;
    squealBp.Q.value = 5.0;
    const squealGain = ctx.createGain();
    squealGain.gain.value = 0;
    squealOsc1.connect(squealBp);
    squealOsc2.connect(squealBp);
    squealBp.connect(squealGain);
    squealGain.connect(dryMix);
    squealOsc1.start(0);
    squealOsc2.start(0);
    squealMod.start(0);

    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = noiseBuf;
    rumbleSrc.loop = true;
    const rumbleLp = ctx.createBiquadFilter();
    rumbleLp.type = 'lowpass';
    rumbleLp.frequency.value = 180;
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0;
    rumbleSrc.connect(rumbleLp);
    rumbleLp.connect(rumbleGain);
    rumbleGain.connect(dryMix);
    rumbleSrc.start(0, Math.random() * 1.5);

    // Speed-synced rhythmic kerb rumble strip oscillator (rib-crossing thump)
    const kerbOsc = ctx.createOscillator();
    kerbOsc.type = 'sawtooth';
    kerbOsc.frequency.value = 32;
    const kerbLp = ctx.createBiquadFilter();
    kerbLp.type = 'lowpass';
    kerbLp.frequency.value = 210;
    kerbLp.Q.value = 3.2;
    const kerbGain = ctx.createGain();
    kerbGain.gain.value = 0;
    kerbOsc.connect(kerbLp);
    kerbLp.connect(kerbGain);
    kerbGain.connect(dryMix);
    kerbOsc.start(0);

    // Direct speed-of-sound path
    const directDelay = ctx.createDelay(3.0);
    const directLpf = ctx.createBiquadFilter();
    directLpf.type = 'lowpass';
    directLpf.frequency.value = 8000;
    const directGain = ctx.createGain();
    directGain.gain.value = 0;
    const directPanner = ctx.createPanner();
    directPanner.panningModel = 'HRTF';
    directPanner.distanceModel = 'inverse';
    directPanner.rolloffFactor = 0;

    toneEq.connect(directDelay);
    directDelay.connect(directLpf);
    directLpf.connect(directGain);
    directGain.connect(directPanner);
    directPanner.connect(masterGain);

    // 2 early wall reflection paths
    const reflSlots = [0, 1].map(() => {
      const delay = ctx.createDelay(3.0);
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 3500;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.rolloffFactor = 0;
      toneEq.connect(delay);
      delay.connect(lpf);
      lpf.connect(gain);
      gain.connect(panner);
      panner.connect(masterGain);
      return { delay, lpf, gain, panner, wallId: 0, curDelay: 0, fadingOut: false, fadeT: 0, pending: null };
    });

    // 3 shared venue reverb sends
    const revOpen = ctx.createGain();
    const revForest = ctx.createGain();
    const revConcrete = ctx.createGain();
    revOpen.gain.value = 0;
    revForest.gain.value = 0;
    revConcrete.gain.value = 0;
    toneEq.connect(revOpen);
    toneEq.connect(revForest);
    toneEq.connect(revConcrete);
    revOpen.connect(revBuses.open.conv);
    revForest.connect(revBuses.forest.conv);
    revConcrete.connect(revBuses.concrete.conv);

    return {
      id: car.id,
      drivetrain,
      src,
      dryMix,
      toneEq,
      pitchDetune,
      squealDetune,
      squealRatio,
      wobblePhase,
      tireSrc,
      tireBp,
      tireGain,
      squealOsc1,
      squealOsc2,
      squealMod,
      squealModGain,
      squealBp,
      squealGain,
      rumbleSrc,
      rumbleLp,
      rumbleGain,
      kerbOsc,
      kerbLp,
      kerbGain,
      directDelay,
      directLpf,
      directGain,
      directPanner,
      reflSlots,
      revOpen,
      revForest,
      revConcrete,
      curDelay: null,
      snapT: 0,
      acoustics: null,
    };
  }

  function clearVoices() {
    for (const v of voices.values()) {
      disposeSource(v.src);
      try {
        v.tireSrc.stop(); v.rumbleSrc.stop(); v.kerbOsc.stop();
        v.squealOsc1.stop(); v.squealOsc2.stop(); v.squealMod.stop();
        v.dryMix.disconnect();
        v.directPanner.disconnect();
        for (const r of v.reflSlots) r.panner.disconnect();
        v.revOpen.disconnect(); v.revForest.disconnect(); v.revConcrete.disconnect();
      } catch { }
    }
    voices.clear();
  }

  function setTrack(track, G) {
    world = buildAcousticWorld(track, G);
    clearVoices();
    rayAcc = 1;
    lastDebug.worldStats = world.stats;
  }

  async function setEnabled(on) {
    enabled = !!on;
    if (enabled) {
      await ensureContext();
      if (ctx && masterGain) {
        safeSet(masterGain.gain, volume, ctx.currentTime, 0.05);
      }
    } else if (ctx && masterGain) {
      safeSet(masterGain.gain, 0, ctx.currentTime, 0.05);
    }
    lastDebug.enabled = enabled;
    return enabled;
  }

  function setVolume(v) {
    volume = clamp(Number(v) || 0, 0, 1);
    if (ctx && masterGain && enabled) {
      safeSet(masterGain.gain, volume, ctx.currentTime, 0.04);
    }
  }

  function setSuspended(hidden) {
    if (!ctx) return;
    try {
      if (hidden && ctx.state === 'running') ctx.suspend();
      else if (!hidden && enabled && ctx.state === 'suspended') ctx.resume();
    } catch { }
  }

  function loadEngineBank(tierId, bank) {
    const norm = normalizeBank(bank);
    if (!tierId || !norm) return false;
    customBanks.set(tierId, norm);
    lastDebug.loadedBanks = Array.from(customBanks.keys());
    if (ctx) {
      for (const v of voices.values()) {
        if (v.drivetrain.tierId !== tierId) continue;
        disposeSource(v.src);
        v.src = createBankSource(v.dryMix, norm);
      }
    }
    return true;
  }

  function setPannerPos(panner, x, y, z, now) {
    if (!panner) return;
    // Web Audio right-handed: X = track x, Y = altitude z, Z = track y
    if (panner.positionX) {
      safeSet(panner.positionX, x, now, 0.04);
      safeSet(panner.positionY, z, now, 0.04);
      safeSet(panner.positionZ, y, now, 0.04);
    } else {
      panner.setPosition(x, z, y);
    }
  }

  const lastEventAt = new Map();

  function onEvents(evs, R) {
    if (!enabled || !ctx || ctx.state !== 'running' || !Array.isArray(evs) || !evs.length || !R || !R.cars) return;
    const now = ctx.currentTime;
    let spawned = 0;
    const maxVoicesPerTick = 4;

    for (let i = 0; i < evs.length && spawned < maxVoicesPerTick; i++) {
      const e = evs[i];
      if (!e || !e.type) continue;
      const isContact = e.type === 'contact' || e.type === 'rub' || e.type === 'wheelRub';
      const isHeavy = e.type === 'wall' || e.type === 'landing' || e.type === 'rollImpact' || e.type === 'crash' || e.type === 'blowup';
      const isBreak = e.type === 'partBreak' || e.type === 'aeroLoss' || e.type === 'interlock';
      if (!isContact && !isHeavy && !isBreak) continue;

      const prevT = lastEventAt.get(e.type) ?? -1;
      if (now - prevT < 0.035) continue;

      const car = e.c || R.cars[e.id];
      if (!car) continue;
      const ac = solveCarAcoustics(world, car, mic, { maxReflections: 0 });
      if (ac.dist > 450) continue;

      lastEventAt.set(e.type, now);
      spawned++;

      const startAt = now + ac.delaySec;
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.rolloffFactor = 0;
      setPannerPos(panner, ac.carX, ac.carY, ac.carZ, now);
      panner.connect(masterGain);

      const cleanupNodes = [panner];
      const sendReverb = (node, amount) => {
        if (!revBuses || amount <= 0) return;
        const rs = ctx.createGain();
        rs.gain.value = clamp((ac.reverb.concrete * 0.65 + ac.reverb.open * 0.25) * amount, 0.02, 0.7);
        node.connect(rs);
        rs.connect(revBuses.concrete.conv);
        cleanupNodes.push(rs);
      };

      if (isContact) {
        const sev = clamp(e.sev ?? 0.5, 0.15, 1.5);
        const peak = clamp(ac.gain * (0.22 + sev * 0.32), 0.015, 0.65);

        // Sharp metallic/carbon clack
        const clackSrc = ctx.createBufferSource();
        clackSrc.buffer = noiseBuf;
        const clackBp = ctx.createBiquadFilter();
        clackBp.type = 'bandpass';
        clackBp.frequency.value = 1550 + sev * 650;
        clackBp.Q.value = 2.6;
        const clackEnv = ctx.createGain();
        clackEnv.gain.setValueAtTime(0.0001, startAt);
        clackEnv.gain.exponentialRampToValueAtTime(peak, startAt + 0.006);
        clackEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.11);
        clackSrc.connect(clackBp);
        clackBp.connect(clackEnv);
        clackEnv.connect(panner);
        sendReverb(clackEnv, 0.45);
        clackSrc.start(startAt, Math.random() * 0.5, 0.14);

        // Body thud (randomized per-hit pitch/decay for organic impacts)
        const hitVar = 0.80 + Math.random() * 0.42;
        const thudOsc = ctx.createOscillator();
        thudOsc.type = 'triangle';
        thudOsc.frequency.setValueAtTime((118 + sev * 38) * hitVar, startAt);
        thudOsc.frequency.exponentialRampToValueAtTime(42 * (0.85 + Math.random() * 0.3), startAt + 0.09);
        const thudEnv = ctx.createGain();
        thudEnv.gain.setValueAtTime(0.0001, startAt);
        thudEnv.gain.exponentialRampToValueAtTime(peak * 0.75, startAt + 0.008);
        thudEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.1);
        thudOsc.connect(thudEnv);
        thudEnv.connect(panner);
        thudOsc.start(startAt);
        thudOsc.stop(startAt + 0.11);
        cleanupNodes.push(clackEnv, thudEnv);

        clackSrc.onended = () => {
          for (const n of cleanupNodes) { try { n.disconnect(); } catch { } }
        };
      } else if (isHeavy) {
        const imp = clamp(e.imp ?? 0.65, 0.2, 1.8);
        const dur = e.type === 'blowup' ? 0.62 : clamp(0.26 + imp * 0.16, 0.26, 0.52);
        const peak = clamp(ac.gain * (0.38 + imp * 0.34), 0.02, 0.8);

        // Deep sub-bass chassis thump (randomized per-hit character)
        const hVar = 0.78 + Math.random() * 0.44;
        const subOsc = ctx.createOscillator();
        subOsc.type = 'sine';
        subOsc.frequency.setValueAtTime((88 + imp * 22) * hVar, startAt);
        subOsc.frequency.exponentialRampToValueAtTime(28 + Math.random() * 12, startAt + 0.18);
        const subEnv = ctx.createGain();
        subEnv.gain.setValueAtTime(0.0001, startAt);
        subEnv.gain.exponentialRampToValueAtTime(peak * 0.9, startAt + 0.01);
        subEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.22);
        subOsc.connect(subEnv);
        subEnv.connect(panner);
        subOsc.start(startAt);
        subOsc.stop(startAt + 0.24);

        // Crunch / scrape noise burst
        const crunchSrc = ctx.createBufferSource();
        crunchSrc.buffer = noiseBuf;
        const crunchLp = ctx.createBiquadFilter();
        crunchLp.type = 'lowpass';
        crunchLp.frequency.value = 720 + imp * 320;
        const crunchEnv = ctx.createGain();
        crunchEnv.gain.setValueAtTime(0.0001, startAt);
        crunchEnv.gain.exponentialRampToValueAtTime(peak * 0.85, startAt + 0.014);
        crunchEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
        crunchSrc.connect(crunchLp);
        crunchLp.connect(crunchEnv);
        crunchEnv.connect(panner);
        sendReverb(crunchEnv, 0.85);
        crunchSrc.start(startAt, Math.random() * 0.5, dur + 0.05);

        // High metallic rattle
        const rattleSrc = ctx.createBufferSource();
        rattleSrc.buffer = noiseBuf;
        const rattleHp = ctx.createBiquadFilter();
        rattleHp.type = 'highpass';
        rattleHp.frequency.value = 2400;
        const rattleEnv = ctx.createGain();
        rattleEnv.gain.setValueAtTime(0.0001, startAt);
        rattleEnv.gain.exponentialRampToValueAtTime(peak * 0.42, startAt + 0.008);
        rattleEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + dur * 0.65);
        rattleSrc.connect(rattleHp);
        rattleHp.connect(rattleEnv);
        rattleEnv.connect(panner);
        rattleSrc.start(startAt, Math.random() * 0.5, dur * 0.7);
        cleanupNodes.push(subEnv, crunchEnv, rattleEnv);

        crunchSrc.onended = () => {
          for (const n of cleanupNodes) { try { n.disconnect(); } catch { } }
        };
      } else {
        // partBreak / aeroLoss / interlock: crisp carbon shatter/snap transient
        const peak = clamp(ac.gain * 0.55, 0.02, 0.7);
        const snapSrc = ctx.createBufferSource();
        snapSrc.buffer = noiseBuf;
        const snapBp = ctx.createBiquadFilter();
        snapBp.type = 'bandpass';
        snapBp.frequency.value = 2200 + Math.random() * 1400;
        snapBp.Q.value = 1.4 + Math.random() * 1.2;
        const snapEnv = ctx.createGain();
        snapEnv.gain.setValueAtTime(0.0001, startAt);
        snapEnv.gain.exponentialRampToValueAtTime(peak, startAt + 0.004);
        snapEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.14);
        snapSrc.connect(snapBp);
        snapBp.connect(snapEnv);
        snapEnv.connect(panner);
        sendReverb(snapEnv, 0.55);
        snapSrc.start(startAt, Math.random() * 0.5, 0.16);
        cleanupNodes.push(snapEnv);

        snapSrc.onended = () => {
          for (const n of cleanupNodes) { try { n.disconnect(); } catch { } }
        };
      }
    }
  }

  function update(R, tier, listenerPose, phase, lightT, effSpeed, rawDt) {
    mic = computeVirtualMic(listenerPose);
    const dt = clamp(rawDt || 0.016, 0.001, 0.1);
    const focusCarId = listenerPose?.focusCarId ?? 0;

    // Even when muted, keep debug state and virtual drivetrain updated for the focus car if requested
    if (!R || !R.cars || !R.cars.length || !tier) {
      lastDebug = { enabled, running: false, worldStats: world?.stats || null, mic, focusCarId, focusDrivetrain: null, reverbMix: { concrete: 0, forest: 0, open: 1 }, loadedBanks: Array.from(customBanks.keys()), rays: [] };
      return;
    }

    rayAcc += dt;
    const solveRays = rayAcc >= 0.05;
    if (solveRays) rayAcc = 0;

    const speedDuck = effSpeed >= 5 ? 0.14 : effSpeed >= 2 ? 0.55 : 1.0;
    const gridRev = phase === 'lights' ? clamp((lightT || 0) / 3.2, 0.05, 0.95) : 0;

    const audioActive = !!(enabled && ctx && ctx.state === 'running');
    if (!audioActive && !debugRays) {
      lastDebug = { enabled, running: false, worldStats: world?.stats || null, mic, focusCarId, focusDrivetrain: lastDebug.focusDrivetrain, reverbMix: lastDebug.reverbMix, loadedBanks: Array.from(customBanks.keys()), rays: [] };
      return;
    }
    if (!audioActive && !solveRays && lastDebug.rays.length) return;
    if (audioActive) {
      const now = ctx.currentTime;
      const lst = ctx.listener;
      if (lst.positionX) {
        safeSet(lst.positionX, mic.x, now, 0.035);
        safeSet(lst.positionY, mic.z, now, 0.035);
        safeSet(lst.positionZ, mic.y, now, 0.035);
        safeSet(lst.forwardX, mic.fx, now, 0.035);
        safeSet(lst.forwardY, mic.fz, now, 0.035);
        safeSet(lst.forwardZ, mic.fy, now, 0.035);
        safeSet(lst.upX, mic.ux, now, 0.035);
        safeSet(lst.upY, mic.uz, now, 0.035);
        safeSet(lst.upZ, mic.uy, now, 0.035);
      } else if (lst.setPosition) {
        lst.setPosition(mic.x, mic.z, mic.y);
        lst.setOrientation(mic.fx, mic.fz, mic.fy, mic.ux, mic.uz, mic.uy);
      }
    }

    // Rank cars by distance to mic so early reflections only run on the closest 4 cars
    const ranked = [];
    for (let i = 0; i < R.cars.length; i++) {
      const c = R.cars[i];
      const cx = Number.isFinite(c.x) ? c.x : 0;
      const cy = Number.isFinite(c.y) ? c.y : 0;
      const d2 = (cx - mic.x) * (cx - mic.x) + (cy - mic.y) * (cy - mic.y);
      ranked.push({ c, d2 });
    }
    ranked.sort((a, b) => a.d2 - b.d2);
    const reflSet = new Set();
    for (let i = 0; i < Math.min(4, ranked.length); i++) reflSet.add(ranked[i].c.id);

    const raysOut = [];
    let focusDt = null;
    let sumC = 0, sumF = 0, sumO = 0, revW = 0;

    for (let i = 0; i < R.cars.length; i++) {
      const car = R.cars[i];
      let v = voices.get(car.id);
      if (!v && audioActive) {
        v = createVoice(car, tier);
        voices.set(car.id, v);
      }

      const dtState = v ? v.drivetrain : createDrivetrain(tier.id, (tier.vmax || 220) / 3.6);
      if (!v && car.id === focusCarId) {
        // Keep a lightweight focus drivetrain for debug HUD even if muted
        const prev = lastDebug.focusDrivetrain;
        if (prev && prev.tierId === tier.id) Object.assign(dtState, prev);
      }
      stepDrivetrain(dtState, car, dt, { gridRev: car.id === focusCarId ? gridRev : gridRev * 0.7 });
      if (car.id === focusCarId) focusDt = { ...dtState };

      let ac = v?.acoustics;
      if (solveRays || !ac) {
        ac = solveCarAcoustics(world, car, mic, { maxReflections: reflSet.has(car.id) ? 2 : 0 });
        if (v) v.acoustics = ac;
      }

      if (ac) {
        const w = ac.gain + 0.05;
        sumC += ac.reverb.concrete * w;
        sumF += ac.reverb.forest * w;
        sumO += ac.reverb.open * w;
        revW += w;
        if (car.id === focusCarId || ac.dist < 220) {
          raysOut.push({
            id: car.id,
            me: !!car.me,
            focus: car.id === focusCarId,
            carX: ac.carX,
            carY: ac.carY,
            carZ: ac.carZ,
            dist: ac.dist,
            delayMs: ac.delaySec * 1000,
            directLpfHz: ac.directLpfHz,
            occludedWalls: ac.occludedWalls,
            forestMeters: ac.forestMeters,
            gain: ac.gain,
            reflections: ac.reflections.map(r => ({
              hitX: r.hitX,
              hitY: r.hitY,
              hitZ: r.hitZ,
              bounceDelayMs: r.delaySec * 1000,
              gain: r.gain,
              kind: r.kind,
            })),
          });
        }
      }

      if (audioActive && v && ac) {
        const now = ctx.currentTime;
        const prof = dtState.prof;
        const ph = v.wobblePhase || 0;
        const jitter = 1 + Math.sin(now * 5.7 + ph) * 0.0045 + Math.sin(now * 13.3 + ph * 2.1) * 0.0028;
        const carPitch = (v.pitchDetune || 1) * jitter;
        if (v.src.kind === 'worklet') {
          const prm = v.src.node.parameters;
          safeSet(prm.get('rpm'), dtState.rpm * carPitch, now, 0.025);
          safeSet(prm.get('load'), dtState.load, now, 0.025);
          safeSet(prm.get('shiftCut'), dtState.shiftCutT > 0 ? 1 : 0, now, 0.005);
          safeSet(prm.get('limiter'), dtState.limiter, now, 0.01);
          safeSet(prm.get('pop'), dtState.pop, now, 0.01);
          safeSet(prm.get('running'), dtState.running, now, 0.04);
        } else if (v.src.kind === 'osc') {
          safeSet(v.src.osc1.frequency, Math.max(24, dtState.firingHz * carPitch), now, 0.03);
          safeSet(v.src.osc2.frequency, Math.max(48, dtState.firingHz * 2 * carPitch), now, 0.03);
          safeSet(v.src.filter.frequency, prof.exhaustHz * (1 + dtState.load * 1.8), now, 0.03);
          safeSet(v.src.gain.gain, dtState.running ? (0.14 + dtState.load * 0.22) : 0, now, 0.03);
        } else if (v.src.kind === 'bank') {
          const mix = computeBankMix(v.src.zones, dtState.rpm, dtState.load, dtState);
          for (let zi = 0; zi < v.src.zones.length; zi++) {
            const zn = v.src.zones[zi];
            const m = mix[zi];
            safeSet(zn.onSrc.playbackRate, clamp(m.rate * carPitch, 0.35, 3.2), now, 0.03);
            safeSet(zn.offSrc.playbackRate, clamp(m.rate * carPitch, 0.35, 3.2), now, 0.03);
            safeSet(zn.onGain.gain, dtState.running ? m.onGain : 0, now, 0.03);
            safeSet(zn.offGain.gain, dtState.running ? m.offGain : 0, now, 0.03);
          }
        }

        // Tire scrub & surface rumble
        const slip = Math.max(car.frontSat || 0, car.rearSat || 0);
        const lock = Array.isArray(car.wheelLock) && car.wheelLock.some(Boolean) ? 0.5 : 0;
        const tireAmt = dtState.running && (car.v || 0) > 6 ? clamp((slip - 0.55) * 0.45 + lock * 0.25, 0, 0.35) : 0;
        safeSet(v.tireGain.gain, tireAmt, now, 0.04);
        safeSet(v.tireBp.frequency, (900 + slip * 780) * (v.squealDetune || 1), now, 0.05);

        // Resonant tire squeal with organic pitch warble & per-car timbre
        const slideDrive = clamp((slip - 0.72) / 0.28, 0, 1);
        const lockDrive = lock > 0 ? 0.75 : 0;
        const squealDrive = Math.max(slideDrive, lockDrive);
        const squealSpeed = clamp(((car.v || 0) - 5) / 25, 0, 1);
        const sqWarble = 1 + Math.sin(now * 11.4 + ph * 1.7) * 0.025 + Math.sin(now * 23.1 + ph) * 0.015;
        const squealAmt = dtState.running && (car.v || 0) > 5 && squealDrive > 0
          ? Math.pow(squealDrive, 1.35) * squealSpeed * 0.16 * (0.88 + 0.12 * Math.sin(now * 17.2 + ph))
          : 0;
        const squealFreq = (860 + squealDrive * 560 + clamp((car.v || 0) / 80, 0, 1) * 110) * (v.squealDetune || 1) * sqWarble;
        safeSet(v.squealOsc1.frequency, squealFreq, now, 0.04);
        safeSet(v.squealOsc2.frequency, squealFreq * (v.squealRatio || 1.018), now, 0.04);
        safeSet(v.squealBp.frequency, squealFreq * 1.04, now, 0.04);
        safeSet(v.squealBp.Q, 4.2 + squealDrive * 4.8, now, 0.05);
        safeSet(v.squealMod.frequency, 19 + squealDrive * 27 + Math.sin(now * 4.3 + ph) * 5, now, 0.05);
        safeSet(v.squealModGain.gain, 10 + squealDrive * 42, now, 0.05);
        safeSet(v.squealGain.gain, squealAmt, now, 0.035);

        const kerbWheels = Array.isArray(car.wheelSurf) ? car.wheelSurf.filter(s => s === 'kerb').length : (car.surface === 'kerb' ? 2 : 0);
        const onRough = kerbWheels > 0 || car.surface === 'gravel' || car.surface === 'grass';
        const windRush = (car.v || 0) > 22 ? clamp(((car.v - 22) / 75) * 0.06, 0, 0.06) : 0;
        const rumbleAmt = onRough && (car.v || 0) > 4
          ? clamp((car.v / 50) * (car.surface === 'gravel' ? 0.34 : 0.24), 0, 0.36)
          : windRush;
        const rumbleHz = car.surface === 'gravel' ? 540 : kerbWheels > 0 ? 155 : (210 + (car.v || 0) * 3.5);
        safeSet(v.rumbleLp.frequency, rumbleHz, now, 0.05);
        safeSet(v.rumbleGain.gain, rumbleAmt, now, 0.04);

        // Rhythmic kerb rumble strip thump synced to rib spacing (0.85m)
        const kerbAmt = kerbWheels > 0 && (car.v || 0) > 4
          ? clamp((car.v / 45) * (0.14 + kerbWheels * 0.06), 0, 0.36)
          : 0;
        const ribHz = clamp((car.v || 0) / 0.85, 14, 110);
        safeSet(v.kerbOsc.frequency, ribHz, now, 0.025);
        safeSet(v.kerbLp.frequency, 150 + ribHz * 1.8, now, 0.03);
        safeSet(v.kerbGain.gain, kerbAmt, now, 0.02);

        // Speed-of-sound DelayNode Doppler & occlusion (60 Hz delay tracking with silent snap on camera cuts)
        const carZ = Math.max(0.35, (car.z || 0) + 0.5);
        const liveDist = Math.max(2.5, Math.hypot((car.x ?? ac.carX) - mic.x, (car.y ?? ac.carY) - mic.y, carZ - mic.z));
        const targetDelay = Math.min(2.5, liveDist / SPEED_OF_SOUND);
        let directDuck = 1;
        if (v.curDelay === null) {
          v.curDelay = targetDelay;
          v.directDelay.delayTime.setValueAtTime(targetDelay, now);
        } else if (Math.abs(targetDelay - v.curDelay) > 0.075) {
          if (v.snapT <= 0) v.snapT = 0.045;
          v.snapT -= dt;
          directDuck = 0;
          if (v.snapT <= 0.015) {
            v.curDelay = targetDelay;
            v.directDelay.delayTime.setValueAtTime(targetDelay, now);
          }
        } else {
          v.snapT = 0;
          const maxStep = dt * 0.28;
          v.curDelay += clamp(targetDelay - v.curDelay, -maxStep, maxStep);
          safeSet(v.directDelay.delayTime, v.curDelay, now, 0.02);
        }
        safeSet(v.directLpf.frequency, effSpeed >= 5 ? Math.min(ac.directLpfHz, 700) : ac.directLpfHz, now, 0.085);
        safeSet(v.directGain.gain, ac.gain * speedDuck * directDuck, now, directDuck === 0 ? 0.012 : 0.04);
        setPannerPos(v.directPanner, car.x ?? ac.carX, car.y ?? ac.carY, carZ, now);

        // Sticky wall-ID assignment + silent fade-out/snap/fade-in for early reflections
        const refs = effSpeed < 5 ? ac.reflections : [];
        const assigned = [null, null];
        const usedRef = new Set();
        for (let r = 0; r < 2; r++) {
          const slot = v.reflSlots[r];
          if (!slot.wallId) continue;
          const idx = refs.findIndex((rf, k) => !usedRef.has(k) && rf.wallId === slot.wallId);
          if (idx >= 0) {
            assigned[r] = refs[idx];
            usedRef.add(idx);
          }
        }
        for (let r = 0; r < 2; r++) {
          if (assigned[r]) continue;
          const idx = refs.findIndex((_, k) => !usedRef.has(k));
          if (idx >= 0) {
            assigned[r] = refs[idx];
            usedRef.add(idx);
          }
        }

        for (let r = 0; r < 2; r++) {
          const slot = v.reflSlots[r];
          const ref = assigned[r];
          if (slot.fadingOut) {
            slot.fadeT -= dt;
            safeSet(slot.gain.gain, 0, now, 0.012);
            if (slot.fadeT <= 0) {
              slot.fadingOut = false;
              const nextRef = ref || slot.pending;
              slot.pending = null;
              if (nextRef) {
                slot.wallId = nextRef.wallId || 0;
                slot.curDelay = nextRef.delaySec;
                slot.delay.delayTime.setValueAtTime(nextRef.delaySec, now);
                safeSet(slot.lpf.frequency, nextRef.lpfHz, now, 0.03);
                setPannerPos(slot.panner, nextRef.hitX, nextRef.hitY, nextRef.hitZ, now);
                safeSet(slot.gain.gain, nextRef.gain * speedDuck, now, 0.03);
              } else {
                slot.wallId = 0;
              }
            }
          } else if (!ref) {
            safeSet(slot.gain.gain, 0, now, 0.025);
            if (slot.wallId) {
              slot.fadingOut = true;
              slot.fadeT = 0.04;
              slot.pending = null;
            }
          } else if (slot.wallId === ref.wallId && Math.abs(ref.delaySec - slot.curDelay) < 0.045) {
            const maxStep = dt * 0.30;
            slot.curDelay += clamp(ref.delaySec - slot.curDelay, -maxStep, maxStep);
            safeSet(slot.delay.delayTime, slot.curDelay, now, 0.02);
            safeSet(slot.lpf.frequency, ref.lpfHz, now, 0.05);
            safeSet(slot.gain.gain, ref.gain * speedDuck, now, 0.04);
            setPannerPos(slot.panner, ref.hitX, ref.hitY, ref.hitZ, now);
          } else if (slot.wallId === 0) {
            slot.wallId = ref.wallId || 0;
            slot.curDelay = ref.delaySec;
            slot.delay.delayTime.setValueAtTime(ref.delaySec, now);
            safeSet(slot.lpf.frequency, ref.lpfHz, now, 0.03);
            setPannerPos(slot.panner, ref.hitX, ref.hitY, ref.hitZ, now);
            safeSet(slot.gain.gain, ref.gain * speedDuck, now, 0.03);
          } else {
            slot.fadingOut = true;
            slot.fadeT = 0.04;
            slot.pending = ref;
            safeSet(slot.gain.gain, 0, now, 0.012);
          }
        }

        // Venue reverb sends
        const revScale = speedDuck * (ac.gain * 0.7 + 0.08);
        safeSet(v.revConcrete.gain, ac.reverb.concrete * revScale, now, 0.06);
        safeSet(v.revForest.gain, ac.reverb.forest * revScale, now, 0.06);
        safeSet(v.revOpen.gain, ac.reverb.open * revScale, now, 0.06);
      }
    }

    // Optional live Engine Simulator WebSocket stream for focus car
    if (ws && ws.readyState === 1) {
      wsAcc += dt;
      if (wsAcc >= 0.033) {
        wsAcc = 0;
        const fc = R.cars[focusCarId] || R.cars[0];
        if (fc && focusDt) {
          ws.send(JSON.stringify({
            tier: tier.id,
            v: fc.vLon ?? fc.v ?? 0,
            thr: fc.in?.thr || 0,
            brk: fc.in?.brk || 0,
            rpm: focusDt.rpm,
            gear: focusDt.gear,
          }));
        }
      }
    }

    lastDebug = {
      enabled,
      running: audioActive,
      worldStats: world?.stats || null,
      mic,
      focusCarId,
      focusDrivetrain: focusDt,
      reverbMix: revW > 0 ? { concrete: sumC / revW, forest: sumF / revW, open: sumO / revW } : { concrete: 0, forest: 0, open: 1 },
      loadedBanks: Array.from(customBanks.keys()),
      rays: raysOut,
    };
  }

  return {
    setTrack,
    setEnabled,
    setDebugRays: on => { debugRays = !!on; },
    setVolume,
    setSuspended,
    loadEngineBank,
    onEvents,
    update,
    getDebugState: () => lastDebug,
  };
}
