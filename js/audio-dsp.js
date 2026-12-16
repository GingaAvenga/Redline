// Audio DSP primitives: firing-order combustion AudioWorklet source, procedural noise/venue IR, and bank mixing.
import { clamp } from './data.js';

export { clamp };

const targets = new WeakMap();
export function safeSet(param, value, now, tau = 0.03) {
  if (!param || !Number.isFinite(value)) return;
  const v = clamp(value, -1e6, 1e6);
  const prev = targets.get(param);
  if (v === prev || (tau > 0 && v !== 0 && Math.abs(v - prev) < Math.max(0.00001, Math.abs(v) * 0.0001))) return;
  targets.set(param, v);
  param.cancelScheduledValues?.(now);
  if (tau <= 0) param.setValueAtTime(v, now);
  else param.setTargetAtTime(v, now, tau);
}

export const WORKLET_CODE = `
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
    this.stopped = false;
    this.port.onmessage = () => { this.stopped = true; };
    this.offsets = new Float64Array(12);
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
    if (this.stopped) return false;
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
    const bpCoeff = 2 * Math.sin(Math.PI * Math.min(0.42, (exhHz * 1.6) / sr));
    for (let c = 0; c < cyl; c++) {
      this.offsets[c] = c * invCyl + lope * ((c % 2 === 0 ? 0.038 : -0.024) + (c % 3 === 0 ? 0.015 : 0));
    }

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


      this.phase += dPhase;
      if (this.phase >= 1) this.phase -= 1;

      // Sum firing-order cylinder combustion impulses
      let sum = 0;
      for (let c = 0; c < cyl; c++) {
        let p = this.phase + this.offsets[c];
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

export function createNoiseBuffer(ctx, seconds = 2.0) {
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

export function createVenueIR(ctx, kind) {
  const sr = ctx.sampleRate;
  const dur = kind === 'concrete' ? 1.05 : kind === 'forest' ? 0.8 : 0.65;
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
    const preDelay = kind === 'concrete' ? 0.010 : 0.006;
    const slaps = ch === 0 ? [0.024, 0.058, 0.104] : [0.031, 0.069, 0.118];
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      if (t < preDelay) { d[i] = 0; continue; }
      const tr = t - preDelay;
      let env = Math.exp(-tr * decay) * Math.min(1, tr / 0.005, (dur - t) / 0.12);
      // Staggered stereo early slap echoes for concrete canyons & stadium bowls
      if (kind === 'concrete') {
        if (Math.abs(t - slaps[0]) < 0.002 || Math.abs(t - slaps[1]) < 0.002 || Math.abs(t - slaps[2]) < 0.0025) {
          env *= 2.3;
        }
      }
      lp += alpha * (nextRand() - lp);
      d[i] = lp * env * gain;
    }
  }
  return buf;
}

export function computeBankMix(zones, rpm, load, dtState = null, tSec = NaN) {
  const n = Array.isArray(zones) ? zones.length : 0;
  if (!n) return [];
  const r = Math.max(200, Number.isFinite(rpm) ? rpm : zones[0].rpm || 2000);
  const l = clamp(Number.isFinite(load) ? load : 0, 0, 1);
  const limCut = dtState?.limiter > 0.5 && (Number.isFinite(tSec) ? (Math.floor(tSec * 20) % 2) === 0 : (r % 120) < 48);
  const cut = dtState?.shiftCutT > 0 ? 0.16 : (limCut ? 0.36 : 1.0);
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

export function setPannerPos(panner, x, y, z, now) {
  if (!panner) return;
  // Web Audio right-handed: X = track x, Y = altitude z, Z = track y
  if (panner.positionX) {
    safeSet(panner.positionX, x, now, 0.022);
    safeSet(panner.positionY, z, now, 0.022);
    safeSet(panner.positionZ, y, now, 0.022);
  } else {
    panner.setPosition(x, z, y);
  }
}

export function createSoftLimiterCurve(samples = 1024) {
  const n = Math.max(64, samples | 0);
  const curve = new Float32Array(n);
  const knee = 0.72;
  const headroom = 0.95 - knee;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const ax = Math.abs(x);
    if (ax <= knee) {
      curve[i] = x;
    } else {
      const over = (ax - knee) / Math.max(1e-4, headroom);
      curve[i] = Math.sign(x) * (knee + headroom * Math.tanh(over));
    }
  }
  return curve;
}

export function createCrunchCurve(samples = 1024, drive = 4.5) {
  const n = Math.max(64, samples | 0);
  const curve = new Float32Array(n);
  const d = Math.max(1, Number.isFinite(drive) ? drive : 4.5);
  const norm = Math.tanh(d);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    // Slight asymmetry adds metallic/composite crunch harmonics
    const shaped = Math.tanh((x + 0.06 * x * x) * d) / norm;
    curve[i] = clamp(shaped, -0.98, 0.98);
  }
  return curve;
}

export function computeTireMix(slip, lock, speedMps, isTowed = false, isKart = false) {
  const sp = Math.max(0, Number.isFinite(speedMps) ? speedMps : 0);
  const sl = Math.max(0, Number.isFinite(slip) ? slip : 0);
  const lk = lock ? 1 : 0;

  const speedScale = clamp((sp - 2) / 18, 0, 1);
  const minorScrub = clamp((sl - 0.38) / 0.42, 0, 1);
  const dragScrub = isTowed && sp > 2 ? clamp((sp / 22) * 0.08, 0, 0.09) : 0;
  const scrubGain = sp > 2
    ? clamp((Math.pow(minorScrub, 1.45) * 0.07 + (lk > 0 ? 0.055 : 0) + dragScrub) * (0.45 + 0.55 * speedScale), 0, 0.11)
    : 0;
  const scrubHz = 620 + clamp(sl, 0, 1.2) * 460;

  const heavySlide = clamp((sl - 0.78) / 0.22, 0, 1);
  const overLimit = Math.max(clamp((sl - 0.86) / 0.14, 0, 1), lk > 0 ? 0.85 : 0);
  const squealSpeed = clamp((sp - 5) / 22, 0, 1);
  const squealGain = sp > 5 && (heavySlide > 0 || overLimit > 0)
    ? clamp((Math.pow(heavySlide, 1.6) * 0.035 + Math.pow(overLimit, 1.25) * 0.085) * squealSpeed, 0, 0.11)
    : 0;
  const squealHz = 780 + heavySlide * 140 + overLimit * 360 + clamp(sp / 80, 0, 1) * 90;
  const squealQ = 3.8 - overLimit * 1.9;
  const modHz = (isKart ? 20 : 15) + overLimit * (isKart ? 32 : 24);
  const modDepth = 5 + overLimit * (isKart ? 48 : 36);
  const gritDepth = 18 + Math.pow(overLimit, 1.15) * 220;

  return { scrubGain, scrubHz, squealGain, squealHz, squealQ, modHz, modDepth, gritDepth, overLimit };
}

export function computeGearboxWhine(dtState, speedMps) {
  const sp = Math.max(0, Number.isFinite(speedMps) ? speedMps : 0);
  if (!dtState?.running || sp < 2.5) {
    return { freqHz: 220, overtoneHz: 440, gain: 0, overtoneGain: 0, filterHz: 900, filterQ: 2.0, coast: 0 };
  }
  const whineScale = dtState.prof?.gearWhine ?? 0.65;
  const vNorm = clamp(sp / Math.max(15, dtState.vmax || 65), 0, 1.15);
  const load = clamp(dtState.load ?? 0, 0, 1);
  const coast = load < 0.24 ? clamp((0.24 - load) / 0.24, 0, 1) : 0;
  const gear = Math.max(1, dtState.gear || 1);
  const baseHz = (185 + vNorm * 1280) * (1 + (gear - 1) * 0.025) * (1 - coast * 0.035);
  const cutMul = dtState.shiftCutT > 0 ? 0.22 : 1.0;
  const loadFactor = 0.26 + Math.pow(load, 1.2) * 0.74;
  const coastFactor = coast * 0.44 * clamp((sp - 8) / 25, 0, 1);
  const gain = clamp(whineScale * clamp(vNorm * 1.4, 0, 1) * Math.max(loadFactor, coastFactor) * 0.14 * cutMul, 0, 0.16);
  const overtoneGain = clamp(gain * (0.28 + load * 0.48 + coast * 0.18), 0, 0.10);
  const filterHz = baseHz * (1.35 + load * 0.95 - coast * 0.22);
  const filterQ = 2.6 + load * 2.4 - coast * 0.6;
  return { freqHz: baseHz, overtoneHz: baseHz * 2.0, gain, overtoneGain, filterHz, filterQ, coast };
}

export function createCrackleBuffer(ctx, seconds = 2.0) {
  const sr = ctx.sampleRate;
  const len = Math.max(1, Math.floor(sr * seconds));
  const buf = ctx.createBuffer(1, len, sr);
  const data = buf.getChannelData(0);
  let seed = 135792468;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Sparse soft micro-pops (~18/sec) with quick exponential decay instead of continuous static
  const pops = Math.max(8, Math.round(seconds * 18));
  for (let p = 0; p < pops; p++) {
    const start = Math.floor(rnd() * (len - 1));
    const amp = 0.22 + rnd() * 0.55;
    const decaySamples = Math.max(12, Math.floor(sr * (0.002 + rnd() * 0.005)));
    const sign = rnd() < 0.5 ? -1 : 1;
    for (let k = 0; k < decaySamples && start + k < len; k++) {
      const env = Math.exp((-k / decaySamples) * 4.5);
      data[start + k] = clamp(data[start + k] + sign * amp * env * (rnd() * 1.4 - 0.3), -1, 1);
    }
  }
  return buf;
}

export function computeFireMix(fireIntensity, distMeters, speedDuck = 1) {
  const f = clamp(Number.isFinite(fireIntensity) ? fireIntensity : 0, 0, 1.2);
  const d = Math.max(0, Number.isFinite(distMeters) ? distMeters : 1e6);
  const duck = clamp(Number.isFinite(speedDuck) ? speedDuck : 1, 0, 1);
  if (f <= 0.01 || d >= 140 || duck <= 0) {
    return { active: false, distAtten: 0, rumbleGain: 0, crackleGain: 0, rumbleHz: 115, crackleHz: 2200 };
  }
  const distAtten = clamp(1 / (1 + Math.pow(Math.max(0, d - 5) / 18, 1.5)), 0, 1) * clamp((140 - d) / 25, 0, 1);
  const fNorm = clamp(f, 0, 1);
  const rumbleGain = clamp(0.11 * Math.pow(fNorm, 0.85) * distAtten * duck, 0, 0.14);
  const crackleGain = fNorm > 0.05 ? clamp(0.055 * Math.pow(fNorm, 1.1) * distAtten * duck, 0, 0.07) : 0;
  const rumbleHz = 115 + fNorm * 95;
  const crackleHz = 2200 + fNorm * 1200;
  return { active: rumbleGain > 0.0004 || crackleGain > 0.0004, distAtten, rumbleGain, crackleGain, rumbleHz, crackleHz };
}
