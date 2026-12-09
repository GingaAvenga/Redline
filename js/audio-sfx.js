// Procedural spatial event SFX: car contacts, heavy crashes/wall hits, and carbon part snaps.
// Impact intensity picks one of three tiers (muted bump, punchy hit, multi-stage crunch) and the
// material (car, concrete/SAFER, armco, tire wall) picks the timbre. All layers share one start time.
import { solveCarAcoustics } from './acoustics.js';
import { clamp, setPannerPos } from './audio-dsp.js';

export const MAX_ACTIVE_VOICES = 8;
const MAX_VOICES_PER_TICK = 4;
const rnd = (lo, hi) => lo + Math.random() * (hi - lo);

// Normalized 0..1.5 impact intensity from the event payload.
export function eventIntensity(e) {
  switch (e.type) {
    case 'contact': return clamp(e.sev ?? 0.5, 0.1, 1.5);
    case 'rub': case 'wheelRub': return clamp((e.sev ?? 0.12) * 0.5, 0.05, 0.3);
    case 'interlock': return 0.45;
    case 'wall': return clamp((e.imp ?? 0.4) * 1.1, 0.1, 1.5);
    case 'rollImpact': return clamp((e.imp ?? 1) / 2.0, 0.25, 1.5);
    case 'landing': return clamp((e.imp ?? 1) / 3.0, 0.1, 1.2);
    case 'crash': case 'blowup': return 1.5;
    case 'partBreak': case 'aeroLoss': return clamp(0.35 + (e.imp ?? 0.4) * 0.6, 0.2, 1.0);
    case 'debrisShatter': return 0.5;
    default: return 0.4;
  }
}

export function eventMaterial(e) {
  if (e.type === 'wall') return e.barrierKind || 'concrete';
  if (e.type === 'partBreak' || e.type === 'aeroLoss' || e.type === 'debrisShatter') return 'snap';
  return 'car';
}

function softClipCurve(n = 1024, k = 6) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return c;
}

export function createEventSfx(getState) {
  const lastEventAt = new Map();
  const voiceEnds = [];
  let busCtx = null, bus = null, shaperCurve = null;

  function getBus(ctx, masterGain) {
    if (busCtx === ctx && bus) return bus;
    busCtx = ctx;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 12;
      comp.ratio.value = 8;
      comp.attack.value = 0.002;
      comp.release.value = 0.12;
      comp.connect(masterGain);
      bus = comp;
    } else {
      bus = masterGain;
    }
    if (!shaperCurve) shaperCurve = softClipCurve();
    return bus;
  }

  function cooldownFor(type) {
    if (type === 'wall' || type === 'landing' || type === 'rollImpact') return 0.06;
    if (type === 'partBreak' || type === 'aeroLoss' || type === 'debrisShatter') return 0.03;
    return 0.045;
  }

  function onEvents(evs, R) {
    const { enabled, ctx, masterGain, noiseBuf, revBuses, world, mic } = getState();
    if (!enabled || !ctx || ctx.state !== 'running' || !Array.isArray(evs) || !evs.length || !R || !R.cars) return;
    const now = ctx.currentTime;
    for (let i = voiceEnds.length - 1; i >= 0; i--) if (voiceEnds[i] <= now) voiceEnds.splice(i, 1);

    // Heaviest impacts first so wrecks always win voices over minor rubs
    const queue = [];
    for (let i = 0; i < evs.length; i++) {
      const e = evs[i];
      if (!e || !e.type) continue;
      const isContact = e.type === 'contact' || e.type === 'rub' || e.type === 'wheelRub' || e.type === 'interlock';
      const isHeavy = e.type === 'wall' || e.type === 'landing' || e.type === 'rollImpact' || e.type === 'crash' || e.type === 'blowup';
      const isBreak = e.type === 'partBreak' || e.type === 'aeroLoss' || e.type === 'debrisShatter';
      if (!isContact && !isHeavy && !isBreak) continue;
      queue.push({ e, intensity: eventIntensity(e) });
    }
    if (!queue.length) return;
    queue.sort((a, b) => b.intensity - a.intensity);

    const out = getBus(ctx, masterGain);
    let spawned = 0;
    for (let qi = 0; qi < queue.length && spawned < MAX_VOICES_PER_TICK; qi++) {
      const { e, intensity } = queue[qi];
      if (voiceEnds.length >= MAX_ACTIVE_VOICES && intensity < 1.0) continue;
      if (voiceEnds.length >= MAX_ACTIVE_VOICES + 2) continue;

      const car = e.c || e.b || e.a || R.cars[e.id];
      if (!car) continue;
      const key = `${e.type}:${car.id ?? -1}`;
      const prevT = lastEventAt.get(key) ?? -1;
      if (now - prevT < cooldownFor(e.type)) continue;

      const ac = solveCarAcoustics(world, car, mic, { maxReflections: 0 });
      if (ac.dist > 450) continue;

      lastEventAt.set(key, now);
      spawned++;

      const material = eventMaterial(e);
      const startAt = now + ac.delaySec; // one shared start time for every layer
      const gain = ac.gain;
      const pitch = rnd(0.85, 1.15);
      const fv = () => rnd(0.82, 1.18);
      const dv = rnd(0.88, 1.12);
      const tier = intensity < 0.30 ? 0 : intensity < 0.68 ? 1 : 2;

      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.rolloffFactor = 0;
      setPannerPos(panner, ac.carX, ac.carY, ac.carZ, now);
      panner.connect(out);

      const occLpf = ctx.createBiquadFilter();
      occLpf.type = 'lowpass';
      occLpf.frequency.value = ac.directLpfHz;
      occLpf.connect(panner);

      const sharedNodes = [occLpf, panner];
      const sendReverb = (node, amount) => {
        if (!revBuses || amount <= 0) return;
        const sends = [
          ['concrete', ac.reverb.concrete * 0.72 * amount],
          ['forest', ac.reverb.forest * 0.52 * amount],
          ['open', ac.reverb.open * 0.35 * amount],
        ];
        for (const [k, g] of sends) {
          if (g < 0.02 || !revBuses[k]?.conv) continue;
          const rs = ctx.createGain();
          rs.gain.value = clamp(g, 0.02, 0.7);
          node.connect(rs);
          rs.connect(revBuses[k].conv);
          sharedNodes.push(rs);
        }
      };

      let endAt = startAt;
      let pending = 0;
      const finish = (src, nodes) => {
        pending++;
        src.onended = () => {
          for (const n of nodes) { try { n.disconnect(); } catch { } }
          if (--pending === 0) for (const n of sharedNodes) { try { n.disconnect(); } catch { } }
        };
      };
      const envOf = (at, peak, atk, dur) => {
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), at + atk);
        g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
        endAt = Math.max(endAt, at + dur);
        return g;
      };
      // Filtered noise burst. shape: optional soft-clip distortion; sweepTo: bandpass freq end
      const noise = (at, { type, f, q = 1, peak, atk = 0.008, dur, shape = false, sweepTo = null, rev = 0 }) => {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        const flt = ctx.createBiquadFilter();
        flt.type = type;
        flt.frequency.setValueAtTime(f, at);
        if (sweepTo) flt.frequency.exponentialRampToValueAtTime(Math.max(60, sweepTo), at + dur);
        flt.Q.value = q;
        const env = envOf(at, peak, atk, dur);
        const nodes = [flt, env];
        src.connect(flt);
        let tail = flt;
        if (shape && typeof ctx.createWaveShaper === 'function') {
          const ws = ctx.createWaveShaper();
          ws.curve = shaperCurve;
          flt.connect(ws);
          tail = ws;
          nodes.push(ws);
        }
        tail.connect(env);
        env.connect(occLpf);
        if (rev > 0) sendReverb(env, rev);
        src.start(at, Math.random() * 0.5, dur + 0.05);
        finish(src, nodes);
      };
      const tone = (at, { type = 'sine', f0, f1, peak, atk = 0.008, dur }) => {
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(f0, at);
        osc.frequency.exponentialRampToValueAtTime(Math.max(18, f1), at + dur * 0.8);
        const env = envOf(at, peak, atk, dur);
        osc.connect(env);
        env.connect(occLpf);
        osc.start(at);
        osc.stop(at + dur + 0.02);
        finish(osc, [env]);
      };

      const base = clamp(gain * (0.18 + intensity * 0.42), 0.012, 0.7);

      if (material === 'snap') {
        // Carbon snap + delayed scatter clicks
        noise(startAt, { type: 'bandpass', f: rnd(2200, 3600) * fv(), q: rnd(1.4, 2.6), peak: clamp(gain * 0.55, 0.02, 0.7), atk: 0.004, dur: 0.14 * dv, rev: 0.55 });
        const clicks = tier >= 1 ? 3 : 1;
        for (let k = 0; k < clicks; k++) {
          noise(startAt + rnd(0.06, 0.30), { type: 'highpass', f: rnd(2600, 5200), peak: base * 0.22, atk: 0.003, dur: rnd(0.04, 0.09) });
        }
      } else if (tier === 0) {
        // Muted low-speed bump
        const lp = rnd(380, 560) * fv();
        noise(startAt, { type: 'lowpass', f: lp, peak: base * 0.7, atk: 0.006, dur: rnd(0.08, 0.12) * dv });
        tone(startAt, { type: 'triangle', f0: rnd(90, 130) * pitch, f1: 45, peak: base * 0.6, dur: 0.09 * dv });
      } else if (tier === 1) {
        // Punchy mid hit: body thud + bandpassed crunch, character per material
        const dur = rnd(0.16, 0.28) * dv;
        const isTire = material === 'tire';
        tone(startAt, { type: 'triangle', f0: (isTire ? 62 : 118 + intensity * 38) * pitch, f1: isTire ? 26 : 44, peak: base * 0.8, dur: isTire ? 0.18 : 0.12 * dv });
        if (material === 'armco') {
          noise(startAt, { type: 'bandpass', f: rnd(480, 680) * fv(), q: 6, peak: base * 0.6, atk: 0.004, dur: dur * 1.2, rev: 0.5 });
          noise(startAt, { type: 'bandpass', f: rnd(1250, 1850) * fv(), q: 5, peak: base * 0.45, atk: 0.004, dur, rev: 0.4 });
        } else if (isTire) {
          noise(startAt, { type: 'lowpass', f: rnd(360, 500) * fv(), peak: base * 0.8, atk: 0.01, dur: dur * 0.8 });
        } else if (material === 'concrete' || material === 'safer') {
          noise(startAt, { type: 'lowpass', f: 950 * fv(), peak: base * 0.8, atk: 0.01, dur: dur * 1.1, rev: 0.9 });
        } else {
          noise(startAt, { type: 'bandpass', f: rnd(1500, 2500) * fv(), q: 2.4, peak: base * 0.75, atk: 0.005, dur, rev: 0.45 });
        }
      } else {
        // High-speed multi-stage crunch: sub-bass thump, distorted crumple, delayed debris scatter
        const sevDur = clamp(0.26 + intensity * 0.16, 0.26, 0.52) * dv;
        const isTire = material === 'tire';
        const isHardWall = material === 'concrete' || material === 'safer';
        tone(startAt, { type: 'sine', f0: (isTire ? 70 : isHardWall ? 78 : rnd(85, 125)) * pitch, f1: isTire ? 24 : rnd(25, 34), peak: base * 0.95, atk: 0.01, dur: isTire ? 0.3 : 0.24 });
        noise(startAt, { type: 'bandpass', f: rnd(1000, 1400) * fv(), q: 0.9, sweepTo: 450, peak: base * 0.9, atk: 0.012, dur: sevDur, shape: !isTire, rev: isHardWall ? 1.0 : 0.85 });
        if (material === 'armco') {
          noise(startAt, { type: 'bandpass', f: rnd(480, 680) * fv(), q: 7, peak: base * 0.5, atk: 0.004, dur: sevDur * 1.3, rev: 0.6 });
          noise(startAt, { type: 'bandpass', f: rnd(1250, 1850) * fv(), q: 5, peak: base * 0.4, atk: 0.004, dur: sevDur, rev: 0.5 });
        } else if (!isTire) {
          noise(startAt, { type: 'highpass', f: 2400 * fv(), peak: base * 0.38, atk: 0.008, dur: sevDur * 0.65 });
        }
        const scatter = 2 + Math.floor(Math.random() * 3);
        for (let k = 0; k < scatter; k++) {
          noise(startAt + rnd(0.07, 0.32), { type: k % 2 ? 'highpass' : 'bandpass', f: rnd(1800, 5200), q: 1.2, peak: base * rnd(0.12, 0.28), atk: 0.004, dur: rnd(0.05, 0.12), rev: 0.3 });
        }
      }

      voiceEnds.push(endAt + 0.05);
      if (pending === 0) for (const n of sharedNodes) { try { n.disconnect(); } catch { } }
    }
  }

  return { onEvents };
}
