// Procedural spatial event SFX: velocity- and material-dependent impacts, scrapes, and multi-stage crashes.
import { solveCarAcoustics } from './acoustics.js';
import { clamp, setPannerPos, createCrunchCurve } from './audio-dsp.js';

export const MAX_ACTIVE_VOICES = 8;

export function classifyImpact(e, world) {
  let material = 'car';
  let subMaterial = null;
  const matRaw = e?.material || e?.barrierKind;
  if (matRaw === 'tire') {
    material = 'barrier_soft';
    subMaterial = 'tire';
  } else if (matRaw === 'concrete' || matRaw === 'armco' || matRaw === 'safer') {
    material = 'barrier_hard';
    subMaterial = matRaw;
  } else if (e?.type === 'wall') {
    material = (world?.trackType === 'street' || world?.trackType === 'oval') ? 'barrier_hard' : 'barrier_soft';
    subMaterial = world?.trackType === 'street' ? 'armco' : world?.trackType === 'oval' ? 'safer' : 'tire';
  } else if (e?.type === 'wheelRub' || e?.material === 'rubber') {
    material = 'rubber';
  } else if (e?.type === 'partBreak' || e?.type === 'aeroLoss' || e?.type === 'interlock') {
    material = 'carbon';
  } else if (e?.type === 'landing' || e?.type === 'rollImpact') {
    material = 'ground';
  }

  let relV = 3;
  if (Number.isFinite(e?.relV)) {
    relV = Math.abs(e.relV);
  } else if (Number.isFinite(e?.rvx) && Number.isFinite(e?.rvy) && Number.isFinite(e?.nx) && Number.isFinite(e?.ny)) {
    relV = Math.abs(e.rvx * e.nx + e.rvy * e.ny);
  } else if (Number.isFinite(e?.imp)) {
    relV = Math.abs(e.imp) * 22;
  } else if (Number.isFinite(e?.sev)) {
    relV = Math.abs(e.sev) * 18;
  } else if (e?.type === 'blowup') {
    relV = 28;
  }

  let scrapeV = 0;
  if (Number.isFinite(e?.scrapeV)) {
    scrapeV = Math.abs(e.scrapeV);
  } else if (Number.isFinite(e?.rvx) && Number.isFinite(e?.rvy) && Number.isFinite(e?.nx) && Number.isFinite(e?.ny)) {
    scrapeV = Math.abs(e.rvx * -e.ny + e.rvy * e.nx);
  }

  let tier = 'low';
  if (e?.type === 'blowup' || e?.type === 'crash' || relV >= 12 || (e?.imp ?? 0) >= 0.72 || (e?.sev ?? 0) >= 0.78) {
    tier = 'high';
  } else if (relV >= 4.5 || (e?.imp ?? 0) >= 0.32 || (e?.sev ?? 0) >= 0.35 || e?.type === 'interlock') {
    tier = 'medium';
  }

  return { material, subMaterial, relV, scrapeV, tier };
}

export function createEventSfx(getState) {
  const lastCarHitAt = new Map();
  const maxVoicesPerTick = 3;
  let activeVoices = 0;
  let crunchCurve = null;

  function onEvents(evs, R) {
    const { enabled, ctx, masterGain, impactsBus, noiseBuf, revBuses, world, mic } = getState();
    if (!enabled || !ctx || ctx.state !== 'running' || !Array.isArray(evs) || !evs.length || !R || !R.cars) return;
    if (!crunchCurve) crunchCurve = createCrunchCurve(1024, 4.5);

    const now = ctx.currentTime;
    const destBus = impactsBus || masterGain;

    // Collect & prioritize events so heavy crashes are never starved by light rubs
    const candidates = [];
    for (let i = 0; i < evs.length; i++) {
      const e = evs[i];
      if (!e || !e.type) continue;
      const isContact = e.type === 'contact' || e.type === 'rub' || e.type === 'wheelRub';
      const isHeavy = e.type === 'wall' || e.type === 'landing' || e.type === 'rollImpact' || e.type === 'crash' || e.type === 'blowup';
      const isBreak = e.type === 'partBreak' || e.type === 'aeroLoss' || e.type === 'interlock';
      if (!isContact && !isHeavy && !isBreak) continue;
      const cls = classifyImpact(e, world);
      const prio = cls.tier === 'high' ? 3 : cls.tier === 'medium' ? 2 : isBreak ? 1.5 : 1;
      candidates.push({ e, cls, prio });
    }
    if (!candidates.length) return;
    candidates.sort((a, b) => b.prio - a.prio);

    let spawned = 0;
    for (let i = 0; i < candidates.length && spawned < maxVoicesPerTick && activeVoices < MAX_ACTIVE_VOICES; i++) {
      const { e, cls } = candidates[i];

      const car = e.c || e.b || e.a || R.cars[e.id];
      if (!car) continue;

      // Per-car + material cooldown (bypassed when upgrading from low-tier rub to high-tier crash)
      const carKey = `${car.id ?? e.id ?? 0}:${cls.material}`;
      const prevCar = lastCarHitAt.get(carKey);
      if (prevCar && now - prevCar.t < 0.065 && !(cls.tier === 'high' && prevCar.tier === 'low')) continue;

      const ac = solveCarAcoustics(world, car, mic, { maxReflections: 0 });
      if (ac.dist > 450) continue;

      lastCarHitAt.set(carKey, { t: now, tier: cls.tier });
      spawned++;
      activeVoices++;

      const startAt = now + ac.delaySec;
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.rolloffFactor = 0;
      setPannerPos(panner, ac.carX, ac.carY, ac.carZ, now);
      panner.connect(destBus);

      const occLpf = ctx.createBiquadFilter();
      occLpf.type = 'lowpass';
      occLpf.frequency.value = ac.directLpfHz;
      occLpf.connect(panner);

      const cleanupNodes = [occLpf, panner];
      let voiceReleased = false;
      const releaseVoice = () => {
        if (!voiceReleased) {
          voiceReleased = true;
          activeVoices = Math.max(0, activeVoices - 1);
        }
        for (const n of cleanupNodes) { try { n.disconnect(); } catch { } }
      };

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
          cleanupNodes.push(rs);
        }
      };

      const pitchVar = 0.85 + Math.random() * 0.30;
      const filterVar = 0.84 + Math.random() * 0.32;
      const decayVar = 0.86 + Math.random() * 0.28;
      const isSoftBarrier = cls.material === 'barrier_soft' || cls.material === 'rubber';
      const isHardBarrier = cls.material === 'barrier_hard';
      const isCarbon = cls.material === 'carbon';

      if (isCarbon && cls.tier !== 'high') {
        // Carbon break / aero loss / interlock: crisp shatter transient + short secondary debris tick
        const peak = clamp(ac.gain * 0.52, 0.02, 0.62);
        const snapSrc = ctx.createBufferSource();
        snapSrc.buffer = noiseBuf;
        const snapBp = ctx.createBiquadFilter();
        snapBp.type = 'bandpass';
        snapBp.frequency.value = (2300 + Math.random() * 1300) * filterVar;
        snapBp.Q.value = 1.5 + Math.random() * 1.1;
        const snapEnv = ctx.createGain();
        snapEnv.gain.setValueAtTime(0.0001, startAt);
        snapEnv.gain.exponentialRampToValueAtTime(peak, startAt + 0.004);
        snapEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.13 * decayVar);
        snapSrc.connect(snapBp);
        snapBp.connect(snapEnv);
        snapEnv.connect(occLpf);
        sendReverb(snapEnv, 0.50);
        snapSrc.start(startAt, Math.random() * 0.5, 0.16);
        cleanupNodes.push(snapBp, snapEnv);

        const tickSrc = ctx.createBufferSource();
        tickSrc.buffer = noiseBuf;
        const tickHp = ctx.createBiquadFilter();
        tickHp.type = 'highpass';
        tickHp.frequency.value = 3100 * filterVar;
        const tickEnv = ctx.createGain();
        const tStart = startAt + 0.032 + Math.random() * 0.025;
        tickEnv.gain.setValueAtTime(0.0001, tStart);
        tickEnv.gain.exponentialRampToValueAtTime(peak * 0.45, tStart + 0.003);
        tickEnv.gain.exponentialRampToValueAtTime(0.0001, tStart + 0.08 * decayVar);
        tickSrc.connect(tickHp);
        tickHp.connect(tickEnv);
        tickEnv.connect(occLpf);
        tickSrc.start(tStart, Math.random() * 0.5, 0.10);
        cleanupNodes.push(tickHp, tickEnv);

        tickSrc.onended = releaseVoice;
      } else if (cls.tier === 'low') {
        // Low-speed bumps / rubbing: short muted low-mid thud + brief filtered noise scrape
        const sev = clamp(cls.relV / 6, 0.18, 0.55);
        const peak = clamp(ac.gain * (0.16 + sev * 0.24), 0.012, 0.36);
        const dur = (0.068 + sev * 0.025) * decayVar;

        const thudOsc = ctx.createOscillator();
        thudOsc.type = 'triangle';
        thudOsc.frequency.setValueAtTime((isSoftBarrier ? 82 : 108) * pitchVar, startAt);
        thudOsc.frequency.exponentialRampToValueAtTime(38 * pitchVar, startAt + dur);
        const thudEnv = ctx.createGain();
        thudEnv.gain.setValueAtTime(0.0001, startAt);
        thudEnv.gain.exponentialRampToValueAtTime(peak * 0.72, startAt + 0.007);
        thudEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
        thudOsc.connect(thudEnv);
        thudEnv.connect(occLpf);
        thudOsc.start(startAt);
        thudOsc.stop(startAt + dur + 0.015);

        const scrapeSrc = ctx.createBufferSource();
        scrapeSrc.buffer = noiseBuf;
        const scrapeFlt = ctx.createBiquadFilter();
        scrapeFlt.type = isSoftBarrier ? 'lowpass' : 'bandpass';
        scrapeFlt.frequency.value = (isSoftBarrier ? 420 : isHardBarrier ? 1550 : 1180) * filterVar;
        scrapeFlt.Q.value = isSoftBarrier ? 0.9 : 2.1;
        const scrapeEnv = ctx.createGain();
        scrapeEnv.gain.setValueAtTime(0.0001, startAt);
        scrapeEnv.gain.exponentialRampToValueAtTime(peak * (isSoftBarrier ? 0.38 : 0.62), startAt + 0.006);
        scrapeEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + dur * 1.15);
        scrapeSrc.connect(scrapeFlt);
        scrapeFlt.connect(scrapeEnv);
        scrapeEnv.connect(occLpf);
        sendReverb(scrapeEnv, 0.28);
        scrapeSrc.start(startAt, Math.random() * 0.5, dur * 1.25);
        cleanupNodes.push(thudEnv, scrapeFlt, scrapeEnv);

        scrapeSrc.onended = releaseVoice;
      } else if (cls.tier === 'medium') {
        // Medium-speed impacts: punchy body slap + material-resonant ring + optional contact scrape
        const imp = clamp(cls.relV / 14, 0.3, 0.85);
        const peak = clamp(ac.gain * (0.28 + imp * 0.30), 0.02, 0.58);
        const dur = (0.14 + imp * 0.08) * decayVar;

        const slapOsc = ctx.createOscillator();
        slapOsc.type = 'triangle';
        slapOsc.frequency.setValueAtTime((isSoftBarrier ? 115 : 155) * pitchVar, startAt);
        slapOsc.frequency.exponentialRampToValueAtTime(42 * pitchVar, startAt + 0.11 * decayVar);
        const slapEnv = ctx.createGain();
        slapEnv.gain.setValueAtTime(0.0001, startAt);
        slapEnv.gain.exponentialRampToValueAtTime(peak * 0.82, startAt + 0.006);
        slapEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.13 * decayVar);
        slapOsc.connect(slapEnv);
        slapEnv.connect(occLpf);
        slapOsc.start(startAt);
        slapOsc.stop(startAt + 0.15 * decayVar);

        const bodySrc = ctx.createBufferSource();
        bodySrc.buffer = noiseBuf;
        const bodyFlt = ctx.createBiquadFilter();
        bodyFlt.type = isSoftBarrier ? 'lowpass' : 'bandpass';
        bodyFlt.frequency.value = (isSoftBarrier ? 390 : isHardBarrier ? 1350 : 980) * filterVar;
        bodyFlt.Q.value = isSoftBarrier ? 0.85 : 2.2;
        const bodyEnv = ctx.createGain();
        bodyEnv.gain.setValueAtTime(0.0001, startAt);
        bodyEnv.gain.exponentialRampToValueAtTime(peak * (isSoftBarrier ? 0.65 : 0.78), startAt + 0.008);
        bodyEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
        bodySrc.connect(bodyFlt);
        bodyFlt.connect(bodyEnv);
        bodyEnv.connect(occLpf);
        sendReverb(bodyEnv, isSoftBarrier ? 0.35 : 0.55);
        bodySrc.start(startAt, Math.random() * 0.5, dur + 0.04);
        cleanupNodes.push(slapEnv, bodyFlt, bodyEnv);

        if (!isSoftBarrier) {
          // Resonant metallic / composite ring
          const ringOsc = ctx.createOscillator();
          ringOsc.type = isHardBarrier ? 'sawtooth' : 'sine';
          const ringHz = (isHardBarrier ? 1180 : 860) * pitchVar;
          ringOsc.frequency.setValueAtTime(ringHz, startAt);
          ringOsc.frequency.exponentialRampToValueAtTime(ringHz * 0.72, startAt + 0.12 * decayVar);
          const ringBp = ctx.createBiquadFilter();
          ringBp.type = 'bandpass';
          ringBp.frequency.value = ringHz * 1.1;
          ringBp.Q.value = isHardBarrier ? 4.2 : 3.0;
          const ringEnv = ctx.createGain();
          ringEnv.gain.setValueAtTime(0.0001, startAt);
          ringEnv.gain.exponentialRampToValueAtTime(peak * (isHardBarrier ? 0.34 : 0.24), startAt + 0.004);
          ringEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.13 * decayVar);
          ringOsc.connect(ringBp);
          ringBp.connect(ringEnv);
          ringEnv.connect(occLpf);
          ringOsc.start(startAt);
          ringOsc.stop(startAt + 0.15 * decayVar);
          cleanupNodes.push(ringBp, ringEnv);
        }

        if (cls.scrapeV > 2.0) {
          const grSrc = ctx.createBufferSource();
          grSrc.buffer = noiseBuf;
          const grBp = ctx.createBiquadFilter();
          grBp.type = 'bandpass';
          grBp.frequency.value = (isSoftBarrier ? 520 : 1850) * filterVar;
          grBp.Q.value = isSoftBarrier ? 1.2 : 3.2;
          const grEnv = ctx.createGain();
          const grDur = clamp(0.09 + cls.scrapeV * 0.008, 0.09, 0.24) * decayVar;
          grEnv.gain.setValueAtTime(0.0001, startAt + 0.01);
          grEnv.gain.exponentialRampToValueAtTime(peak * (isSoftBarrier ? 0.24 : 0.42), startAt + 0.025);
          grEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + grDur);
          grSrc.connect(grBp);
          grBp.connect(grEnv);
          grEnv.connect(occLpf);
          grSrc.start(startAt + 0.01, Math.random() * 0.5, grDur + 0.02);
          cleanupNodes.push(grBp, grEnv);
          grSrc.onended = releaseVoice;
        } else {
          bodySrc.onended = releaseVoice;
        }
      } else {
        // High-speed crashes: 3-stage impact (sub-bass thump + waveshaped crunch + delayed debris tail)
        const imp = clamp(Math.max(e.imp ?? 0, cls.relV / 22), 0.65, 1.8);
        const dur = (e.type === 'blowup' ? 0.48 : clamp(0.26 + imp * 0.14, 0.26, 0.44)) * decayVar;
        const peak = clamp(ac.gain * (0.36 + imp * 0.28), 0.03, 0.72);

        // Stage 1: Sub-bass transient thump
        const subOsc = ctx.createOscillator();
        subOsc.type = 'sine';
        subOsc.frequency.setValueAtTime((isSoftBarrier ? 92 : 118) * pitchVar, startAt);
        subOsc.frequency.exponentialRampToValueAtTime((isSoftBarrier ? 26 : 32) * pitchVar, startAt + 0.21 * decayVar);
        const subEnv = ctx.createGain();
        subEnv.gain.setValueAtTime(0.0001, startAt);
        subEnv.gain.exponentialRampToValueAtTime(peak * 0.92, startAt + 0.008);
        subEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.23 * decayVar);
        subOsc.connect(subEnv);
        subEnv.connect(occLpf);
        subOsc.start(startAt);
        subOsc.stop(startAt + 0.25 * decayVar);
        cleanupNodes.push(subEnv);

        // Stage 2: Mid-range waveshaped/distorted crunch burst
        const crunchSrc = ctx.createBufferSource();
        crunchSrc.buffer = noiseBuf;
        const crunchFlt = ctx.createBiquadFilter();
        crunchFlt.type = isSoftBarrier ? 'lowpass' : 'bandpass';
        crunchFlt.frequency.value = (isSoftBarrier ? 470 : isHardBarrier ? 1220 : 960) * filterVar;
        crunchFlt.Q.value = isSoftBarrier ? 0.9 : 1.5;
        const crunchEnv = ctx.createGain();
        crunchEnv.gain.setValueAtTime(0.0001, startAt);
        crunchEnv.gain.exponentialRampToValueAtTime(peak * (isSoftBarrier ? 0.72 : 0.82), startAt + 0.012);
        crunchEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);

        crunchSrc.connect(crunchFlt);
        if (ctx.createWaveShaper) {
          const shaper = ctx.createWaveShaper();
          shaper.curve = crunchCurve;
          shaper.oversample = '2x';
          crunchFlt.connect(shaper);
          shaper.connect(crunchEnv);
          cleanupNodes.push(shaper);
        } else {
          crunchFlt.connect(crunchEnv);
        }
        crunchEnv.connect(occLpf);
        sendReverb(crunchEnv, isSoftBarrier ? 0.55 : 0.85);
        crunchSrc.start(startAt, Math.random() * 0.5, dur + 0.04);
        cleanupNodes.push(crunchFlt, crunchEnv);

        if (isHardBarrier || cls.material === 'car') {
          const ringOsc = ctx.createOscillator();
          ringOsc.type = 'sawtooth';
          const ringHz = (isHardBarrier ? 1320 : 920) * pitchVar;
          ringOsc.frequency.setValueAtTime(ringHz, startAt);
          ringOsc.frequency.exponentialRampToValueAtTime(ringHz * 0.62, startAt + 0.16 * decayVar);
          const ringBp = ctx.createBiquadFilter();
          ringBp.type = 'bandpass';
          ringBp.frequency.value = ringHz;
          ringBp.Q.value = isHardBarrier ? 4.5 : 2.8;
          const ringEnv = ctx.createGain();
          ringEnv.gain.setValueAtTime(0.0001, startAt);
          ringEnv.gain.exponentialRampToValueAtTime(peak * (isHardBarrier ? 0.32 : 0.22), startAt + 0.006);
          ringEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.18 * decayVar);
          ringOsc.connect(ringBp);
          ringBp.connect(ringEnv);
          ringEnv.connect(occLpf);
          ringOsc.start(startAt);
          ringOsc.stop(startAt + 0.20 * decayVar);
          cleanupNodes.push(ringBp, ringEnv);
        }

        // Stage 3: Delayed high-frequency debris/shatter tail (suppressed for soft tire barriers)
        const debrisOffsets = isSoftBarrier ? [] : [0.045, 0.115, 0.195];
        let lastDebrisSrc = null;
        for (let di = 0; di < debrisOffsets.length; di++) {
          const dAt = startAt + debrisOffsets[di] * (0.85 + Math.random() * 0.30);
          const dDur = (0.08 + Math.random() * 0.07) * decayVar;
          const debSrc = ctx.createBufferSource();
          debSrc.buffer = noiseBuf;
          const debBp = ctx.createBiquadFilter();
          debBp.type = di === 0 ? 'bandpass' : 'highpass';
          debBp.frequency.value = (2400 + di * 850) * filterVar;
          debBp.Q.value = 1.6;
          const debEnv = ctx.createGain();
          debEnv.gain.setValueAtTime(0.0001, dAt);
          debEnv.gain.exponentialRampToValueAtTime(peak * (0.34 - di * 0.07), dAt + 0.005);
          debEnv.gain.exponentialRampToValueAtTime(0.0001, dAt + dDur);
          debSrc.connect(debBp);
          debBp.connect(debEnv);
          debEnv.connect(occLpf);
          sendReverb(debEnv, 0.45);
          debSrc.start(dAt, Math.random() * 0.5, dDur + 0.02);
          cleanupNodes.push(debBp, debEnv);
          lastDebrisSrc = debSrc;
        }

        if (lastDebrisSrc) lastDebrisSrc.onended = releaseVoice;
        else crunchSrc.onended = releaseVoice;
      }
    }
  }

  return { onEvents };
}
