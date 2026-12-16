// Web Audio 3D spatial acoustic engine: engine voices, baked WAV banks, Doppler delay, reflections, and reverb.
import { ENGINE_PROFILES, SPEED_OF_SOUND, createDrivetrain, stepDrivetrain, buildAcousticWorld, computeVirtualMic, solveCarAcoustics } from './acoustics.js';
import { clamp, safeSet, WORKLET_CODE, createNoiseBuffer, createCrackleBuffer, createVenueIR, computeBankMix, setPannerPos, createSoftLimiterCurve, computeTireMix, computeGearboxWhine, computeFireMix } from './audio-dsp.js';
import { shiftCutSeconds } from './drivetrain.js';
import { createEventSfx } from './audio-sfx.js';

export { computeBankMix, computeFireMix };

// The strongest loaded flat spot drives one thump per wheel revolution.
// Rumble-strip ribs mask that thump, while a broken corner sweeps the noise
// filter into a narrow metallic band as the car slides faster.
export function roadNoise(car) {
  const speed = car.v || 0;
  let kerbs = 0, scrape = 0, flat = 0, flatHz = 0;
  for (let i = 0; i < 4; i++) {
    if (car.wheelSurf?.[i] === 'kerb') kerbs++;
    scrape = Math.max(scrape, car.cornerScrape?.[i] || 0);
    const hz = Math.abs(car.wheelOmega?.[i] || 0) / (2 * Math.PI);
    const beat = (car.tireState?.[i]?.flatSpot || 0) * Math.min(1, hz / 12);
    if (beat > flat && (car.fz?.[i] ?? 1) > 0 && !car.cornerDmg?.[i]?.detached) {
      flat = beat;
      flatHz = hz;
    }
  }
  if (!car.wheelSurf && car.surface === 'kerb') kerbs = 2;
  const gravel = car.surface === 'gravel';
  const rough = kerbs > 0 || gravel || car.surface === 'grass';
  const wind = clamp((speed - 22) / 75, 0, 1) * 0.06;
  const noise = rough && speed > 4 ? Math.min(0.36, speed / 50 * (gravel ? 0.34 : 0.24)) : wind;
  const metal = clamp(scrape * speed / 25, 0, 1);
  const rumble = gravel ? 540 : kerbs ? 155 : 210 + speed * 3.5;
  const ribs = kerbs > 0 && speed > 4;
  return {
    gain: Math.min(0.36, noise + metal * 0.17),
    frequency: rumble + metal * (1100 + speed * 12),
    resonance: 1 + metal * 4,
    beatGain: ribs ? Math.min(0.36, speed / 45 * (0.14 + kerbs * 0.06)) : Math.min(0.22, flat * 0.38),
    beatHz: ribs ? clamp(speed / 0.85, 14, 110) : flatHz,
  };
}

export function createAudioEngine() {
  let ctx = null;
  let masterGain = null;
  let masterComp = null;
  let softLimiter = null;
  let limiterComp = null;
  let engineBus = null;
  let tiresBus = null;
  let impactsBus = null;
  let reverbBus = null;
  let ambientBus = null;
  let noiseBuf = null;
  let crackleBuf = null;
  let revBuses = null;
  let ambBed = null;
  let workletReady = false;
  let workletLoading = false;
  let activeTierId = null;
  let manifestCache = null;
  let manifestPromise = null;
  const familyPromises = new Map();
  const attemptedFamilies = new Set();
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
  const paths = new Map();
  const maxCars = 4;
  const truckVoices = new Map();
  const fireVoices = new Map();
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

  async function getManifest() {
    if (manifestCache) return manifestCache;
    if (manifestPromise) return manifestPromise;
    manifestPromise = (async () => {
      try {
        const embedded = typeof globalThis !== 'undefined' ? globalThis.__REDLINE_ENGINE_BANKS__ : null;
        let manifest = embedded?.manifest || null;
        if (!manifest && typeof fetch === 'function') {
          const res = await fetch('./assets/audio/manifest.json');
          if (!res?.ok) return null;
          manifest = await res.json();
        }
        if (manifest?.families) manifestCache = manifest;
        return manifestCache;
      } catch {
        return null;
      } finally {
        manifestPromise = null;
      }
    })();
    return manifestPromise;
  }

  function findFamilyForTier(manifest, tierId) {
    if (!manifest?.families || !tierId) return null;
    if (manifest.tiers && manifest.tiers[tierId] && manifest.families[manifest.tiers[tierId]]) {
      return [manifest.tiers[tierId], manifest.families[manifest.tiers[tierId]]];
    }
    for (const [famId, fam] of Object.entries(manifest.families)) {
      if (Array.isArray(fam?.tiers) && fam.tiers.includes(tierId)) return [famId, fam];
    }
    return null;
  }

  async function ensureFamilyLoaded(famId, fam) {
    if (!ctx || !famId || !fam || !Array.isArray(fam.zones) || !Array.isArray(fam.tiers)) return false;
    if (attemptedFamilies.has(famId)) return false;
    if (familyPromises.has(famId)) return familyPromises.get(famId);

    const embedded = typeof globalThis !== 'undefined' ? globalThis.__REDLINE_ENGINE_BANKS__ : null;
    const getWavBytes = async rel => {
      if (embedded?.getWavBuffer) return await embedded.getWavBuffer(rel);
      const r = await fetch(`./assets/audio/${rel}`);
      if (!r?.ok) throw new Error(`HTTP ${r?.status}`);
      return await r.arrayBuffer();
    };

    const p = (async () => {
      try {
        const decodedZones = await Promise.all(fam.zones.map(async z => {
          const [offAb, onAb] = await Promise.all([getWavBytes(z.off), getWavBytes(z.on)]);
          const [offLoad, onLoad] = await Promise.all([
            ctx.decodeAudioData(offAb.slice(0)),
            ctx.decodeAudioData(onAb.slice(0)),
          ]);
          return { rpm: z.rpm, offLoad, onLoad };
        }));
        for (const tierId of fam.tiers) loadEngineBank(tierId, { zones: decodedZones });
        attemptedFamilies.add(famId);
        return true;
      } catch {
        // Missing WAVs or offline unbundled file:// keeps CombustionProcessor active without retrying per frame
        attemptedFamilies.add(famId);
        return false;
      } finally {
        familyPromises.delete(famId);
      }
    })();
    familyPromises.set(famId, p);
    return p;
  }

  async function ensureBankForTier(tierId) {
    if (!ctx || !tierId || customBanks.has(tierId)) return;
    const manifest = await getManifest();
    const match = findFamilyForTier(manifest, tierId);
    if (!match) return;
    await ensureFamilyLoaded(match[0], match[1]);
  }

  function connectOptionalBridge() {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    if (window.location.hash !== '#dev') return;
    try {
      const qp = new URLSearchParams(window.location.search);
      const url = qp.get('enginesim');
      if (!url || url === wsUrl) return;
      const parsed = new URL(url);
      if ((parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') || (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1')) return;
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
      ctx = new AC({ latencyHint: 'balanced' });
      masterGain = ctx.createGain();
      masterGain.gain.value = enabled ? volume : 0;

      masterComp = ctx.createDynamicsCompressor();
      masterComp.threshold.value = -12;
      masterComp.knee.value = 18;
      masterComp.ratio.value = 3.5;
      masterComp.attack.value = 0.006;
      masterComp.release.value = 0.16;

      limiterComp = ctx.createDynamicsCompressor();
      limiterComp.threshold.value = -2.5;
      limiterComp.knee.value = 3;
      limiterComp.ratio.value = 12;
      limiterComp.attack.value = 0.001;
      limiterComp.release.value = 0.08;

      engineBus = ctx.createGain();
      engineBus.gain.value = 1.0;
      tiresBus = ctx.createGain();
      tiresBus.gain.value = 0.85;
      impactsBus = ctx.createGain();
      impactsBus.gain.value = 0.95;
      reverbBus = ctx.createGain();
      reverbBus.gain.value = 1.0;
      ambientBus = ctx.createGain();
      ambientBus.gain.value = 1.0;

      engineBus.connect(masterComp);
      tiresBus.connect(masterComp);
      impactsBus.connect(masterComp);
      reverbBus.connect(masterComp);
      ambientBus.connect(masterComp);

      if (ctx.createWaveShaper) {
        softLimiter = ctx.createWaveShaper();
        softLimiter.curve = createSoftLimiterCurve(1024);
        masterComp.connect(softLimiter);
        softLimiter.connect(limiterComp);
      } else {
        masterComp.connect(limiterComp);
      }
      limiterComp.connect(masterGain);
      masterGain.connect(ctx.destination);

      noiseBuf = createNoiseBuffer(ctx, 2.0);
      crackleBuf = createCrackleBuffer(ctx, 2.0);
      // One stereo tail. Filter the three venue sends before convolution.
      const tail = ctx.createConvolver();
      tail.buffer = createVenueIR(ctx, 'concrete');
      tail.connect(reverbBus);
      revBuses = {};
      for (const [kind, hz, level] of [['open', 3600, 0.42], ['forest', 1700, 0.57], ['concrete', 9500, 0.78]]) {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = hz;
        const gain = ctx.createGain();
        gain.gain.value = level;
        filter.connect(gain);
        gain.connect(tail);
        revBuses[kind] = { conv: filter };
      }

      // Subtle shared outdoor ambient bed (open-air breeze + distant grandstand/stadium crowd murmur)
      const ambAirSrc = ctx.createBufferSource();
      ambAirSrc.buffer = noiseBuf;
      ambAirSrc.loop = true;
      const ambAirLp = ctx.createBiquadFilter();
      ambAirLp.type = 'lowpass';
      ambAirLp.frequency.value = 340;
      const ambAirGain = ctx.createGain();
      ambAirGain.gain.value = 0.018;
      ambAirSrc.connect(ambAirLp);
      ambAirLp.connect(ambAirGain);
      ambAirGain.connect(ambientBus);
      ambAirSrc.start(0, 0.1);

      const ambCrowdSrc = ctx.createBufferSource();
      ambCrowdSrc.buffer = noiseBuf;
      ambCrowdSrc.loop = true;
      const ambCrowdBp = ctx.createBiquadFilter();
      ambCrowdBp.type = 'bandpass';
      ambCrowdBp.frequency.value = 520;
      ambCrowdBp.Q.value = 1.4;
      const ambCrowdGain = ctx.createGain();
      ambCrowdGain.gain.value = 0.005;
      ambCrowdSrc.connect(ambCrowdBp);
      ambCrowdBp.connect(ambCrowdGain);
      ambCrowdGain.connect(ambientBus);
      ambCrowdSrc.start(0, 0.9);
      ambBed = { ambAirLp, ambAirGain, ambCrowdBp, ambCrowdGain };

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
          for (const tv of truckVoices.values()) upgradeVoiceToWorklet(tv);
        } catch {
          workletReady = false;
        } finally {
          workletLoading = false;
        }
      }
      if (activeTierId) ensureBankForTier(activeTierId);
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
    const zones = bank.zones.map(z => ({ ...z, phase: Math.random(), layers: null }));
    return { kind: 'bank', zones, dryMix };
  }

  function stopZone(z) {
    if (!z.layers) return;
    for (const { src, gain } of z.layers) {
      src.stop();
      gain.disconnect();
    }
    z.layers = null;
  }

  function updateZone(bank, z, mix, pitch, running, now) {
    const silent = !running || mix.onGain + mix.offGain < 0.0001;
    if (silent && !z.layers) return;
    if (silent && now - z.lastActive > 0.1) return stopZone(z);
    if (!silent) z.lastActive = now;
    const rate = clamp(mix.rate * pitch, 0.35, 3.2);
    if (!z.layers) {
      z.layers = [z.onLoad, z.offLoad].map(buffer => {
        const src = ctx.createBufferSource(), gain = ctx.createGain();
        src.buffer = buffer;
        src.loop = true;
        src.playbackRate.value = rate;
        gain.gain.value = 0;
        src.connect(gain);
        gain.connect(bank.dryMix);
        src.start(now, z.phase * buffer.duration);
        return { src, gain };
      });
    }
    for (let i = 0; i < 2; i++) {
      const { src, gain } = z.layers[i];
      if (!silent) safeSet(src.playbackRate, rate, now, 0.03);
      safeSet(gain.gain, silent ? 0 : i ? mix.offGain : mix.onGain, now, 0.014);
    }
  }

  function disposeSource(src) {
    if (!src) return;
    try {
      if (src.kind === 'worklet') { src.node.port.postMessage('stop'); src.node.disconnect(); }
      else if (src.kind === 'osc') { src.osc1.stop(); src.osc2.stop(); src.osc1.disconnect(); src.osc2.disconnect(); src.gain.disconnect(); }
      else if (src.kind === 'bank') {
        for (const z of src.zones) stopZone(z);
      }
    } catch { }
  }

  function upgradeVoiceToWorklet(v) {
    if (!ctx || !workletReady || !v || v.src?.kind !== 'osc') return;
    disposeSource(v.src);
    v.src = createWorkletSource(v.engineIn || v.dryMix, v.drivetrain.prof);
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

    // Per-car exhaust formant EQ for subtle tonal character without nasal upper-mid spikes
    const toneEq = ctx.createBiquadFilter();
    toneEq.type = 'peaking';
    toneEq.frequency.value = 200 + h2 * 320;
    toneEq.Q.value = 0.9 + h3 * 0.7;
    toneEq.gain.value = -2.5 + h1 * 4.5;
    dryMix.connect(toneEq);

    // Scoop the 550-950 Hz nasal honk and restore low-end body on the V6 turbo bank (f2, hyper)
    let engineIn = dryMix;
    const engineEq = [];
    if (tier.id === 'f2' || tier.id === 'hyper') {
      const v6Notch = ctx.createBiquadFilter();
      v6Notch.type = 'peaking';
      v6Notch.frequency.value = 720;
      v6Notch.Q.value = 1.0;
      v6Notch.gain.value = -6.0;
      const v6Body = ctx.createBiquadFilter();
      v6Body.type = 'lowshelf';
      v6Body.frequency.value = 250;
      v6Body.gain.value = 4.5;
      v6Notch.connect(v6Body);
      v6Body.connect(dryMix);
      engineIn = v6Notch;
      engineEq.push(v6Notch, v6Body);
    }

    const cut = ctx.createGain();
    cut.connect(engineIn);
    engineIn = cut;
    const bank = customBanks.get(tier.id);
    const src = bank
      ? createBankSource(engineIn, bank)
      : workletReady
        ? createWorkletSource(engineIn, prof)
        : createFallbackSource(engineIn, prof);

    // Straight-cut gearbox whine layered onto the engine bus (follows output shaft speed + throttle load)
    const gbOsc1 = ctx.createOscillator();
    gbOsc1.type = 'triangle';
    gbOsc1.frequency.value = 220;
    const gbOsc2 = ctx.createOscillator();
    gbOsc2.type = 'sawtooth';
    gbOsc2.frequency.value = 440;
    const gbOvertoneGain = ctx.createGain();
    gbOvertoneGain.gain.value = 0;
    const gbBp = ctx.createBiquadFilter();
    gbBp.type = 'bandpass';
    gbBp.frequency.value = 900;
    gbBp.Q.value = 2.6;
    const gbGain = ctx.createGain();
    gbGain.gain.value = 0;
    gbOsc1.connect(gbBp);
    gbOsc2.connect(gbOvertoneGain);
    gbOvertoneGain.connect(gbBp);
    gbBp.connect(gbGain);
    gbGain.connect(toneEq);
    gbOsc1.start(0);
    gbOsc2.start(0);

    // Per-voice tire sub-bus (bypasses exhaust toneEq so tire scrub/squeal stay balanced underneath engine)
    const tireBus = ctx.createGain();
    tireBus.gain.value = 0.80;

    // Continuous tire scrub + surface rumble noise
    const tireSrc = ctx.createBufferSource();
    tireSrc.buffer = noiseBuf;
    tireSrc.loop = true;
    const tireBp = ctx.createBiquadFilter();
    tireBp.type = 'bandpass';
    tireBp.frequency.value = 820;
    tireBp.Q.value = 1.5;
    const tireGain = ctx.createGain();
    tireGain.gain.value = 0;
    tireSrc.connect(tireBp);
    tireBp.connect(tireGain);
    tireGain.connect(tireBus);
    tireSrc.start(0, Math.random() * 1.5);

    // Resonant tire squeal layer (dual detuned FM-modulated oscillators, silent during mild grip)
    const squealOsc1 = ctx.createOscillator();
    squealOsc1.type = 'sawtooth';
    squealOsc1.frequency.value = 860;
    const squealOsc2 = ctx.createOscillator();
    squealOsc2.type = 'sawtooth';
    squealOsc2.frequency.value = 875;
    const squealMod = ctx.createOscillator();
    squealMod.type = 'sine';
    squealMod.frequency.value = 24;
    const squealModGain = ctx.createGain();
    squealModGain.gain.value = 10;
    squealMod.connect(squealModGain);
    squealModGain.connect(squealOsc1.frequency);
    squealModGain.connect(squealOsc2.frequency);
    // Audio-rate noise FM adds coarse asphalt/rubber grit so the squeal is rough instead of whistly
    const squealGritGain = ctx.createGain();
    squealGritGain.gain.value = 70;
    tireSrc.connect(squealGritGain);
    squealGritGain.connect(squealOsc1.frequency);
    squealGritGain.connect(squealOsc2.frequency);
    const squealBp = ctx.createBiquadFilter();
    squealBp.type = 'bandpass';
    squealBp.frequency.value = 920;
    squealBp.Q.value = 2.4;
    const squealGain = ctx.createGain();
    squealGain.gain.value = 0;
    squealOsc1.connect(squealBp);
    squealOsc2.connect(squealBp);
    squealBp.connect(squealGain);
    squealGain.connect(tireBus);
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
    rumbleGain.connect(tireBus);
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
    kerbGain.connect(tireBus);
    kerbOsc.start(0);

    // Direct speed-of-sound path
    const directDelay = ctx.createDelay(3.0);
    const directLpf = ctx.createBiquadFilter();
    directLpf.type = 'lowpass';
    directLpf.frequency.value = 8000;
    const directGain = ctx.createGain();
    directGain.gain.value = 0;
    const directPanner = ctx.createPanner();
    directPanner.panningModel = 'equalpower';
    directPanner.distanceModel = 'inverse';
    directPanner.rolloffFactor = 0;

    toneEq.connect(directDelay);
    tireBus.connect(directDelay);
    directDelay.connect(directLpf);
    directLpf.connect(directGain);
    directGain.connect(directPanner);
    directPanner.connect(engineBus);

    // 2 early wall reflection paths
    const reflSlots = [0, 1].map(() => {
      const delay = ctx.createDelay(3.0);
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 3500;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const panner = ctx.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.rolloffFactor = 0;
      toneEq.connect(delay);
      delay.connect(lpf);
      lpf.connect(gain);
      gain.connect(panner);
      panner.connect(engineBus);
      return { delay, lpf, gain, panner, wallId: 0, curDelay: 0, azX: 0, azY: 0, fadingOut: false, fadeT: 0, pending: null };
    });

    // 3 shared venue reverb sends (tapped post-directDelay so reverb never precedes direct arrival and carries Doppler)
    const revOpen = ctx.createGain();
    const revForest = ctx.createGain();
    const revConcrete = ctx.createGain();
    revOpen.gain.value = 0;
    revForest.gain.value = 0;
    revConcrete.gain.value = 0;
    directDelay.connect(revOpen);
    directDelay.connect(revForest);
    directDelay.connect(revConcrete);
    revOpen.connect(revBuses.open.conv);
    revForest.connect(revBuses.forest.conv);
    revConcrete.connect(revBuses.concrete.conv);

    return {
      id: car.id,
      drivetrain,
      src,
      engineIn,
      engineEq,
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
      squealGritGain,
      squealBp,
      squealGain,
      gbOsc1,
      gbOsc2,
      gbOvertoneGain,
      gbBp,
      gbGain,
      tireBus,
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
      lastPop: car.drivetrain?.pop || 0,
      lastShiftCount: car.drivetrain?.shiftCount || 0,
      lastGear: car.drivetrain?.gear || 1,
      cutEnd: 0,
      lastTime: null,
    };
  }

  function createTruckVoice(tr) {
    const prof = ENGINE_PROFILES.tow_diesel;
    const drivetrain = createDrivetrain('tow_diesel', 32);
    const dryMix = ctx.createGain();
    dryMix.gain.value = prof.vol * 0.46;

    // Heavy diesel low-end body shelf
    const dieselBody = ctx.createBiquadFilter();
    dieselBody.type = 'lowshelf';
    dieselBody.frequency.value = 140;
    dieselBody.gain.value = 5.5;
    dieselBody.connect(dryMix);

    const src = workletReady
      ? createWorkletSource(dieselBody, prof)
      : createFallbackSource(dieselBody, prof);

    // Subtle diesel injection clatter layer (bandpassed noise modulated by RPM/load)
    const clatterSrc = ctx.createBufferSource();
    clatterSrc.buffer = noiseBuf;
    clatterSrc.loop = true;
    const clatterBp = ctx.createBiquadFilter();
    clatterBp.type = 'bandpass';
    clatterBp.frequency.value = 1650;
    clatterBp.Q.value = 3.0;
    const clatterGain = ctx.createGain();
    clatterGain.gain.value = 0.025;
    clatterSrc.connect(clatterBp);
    clatterBp.connect(clatterGain);
    clatterGain.connect(dryMix);
    clatterSrc.start(0, Math.random() * 1.5);

    const directDelay = ctx.createDelay(3.0);
    const directLpf = ctx.createBiquadFilter();
    directLpf.type = 'lowpass';
    directLpf.frequency.value = 6000;
    const directGain = ctx.createGain();
    directGain.gain.value = 0;
    const directPanner = ctx.createPanner();
    directPanner.panningModel = 'equalpower';
    directPanner.distanceModel = 'inverse';
    directPanner.rolloffFactor = 0;

    dryMix.connect(directDelay);
    directDelay.connect(directLpf);
    directLpf.connect(directGain);
    directGain.connect(directPanner);
    directPanner.connect(engineBus);

    const revOpen = ctx.createGain();
    const revForest = ctx.createGain();
    const revConcrete = ctx.createGain();
    revOpen.gain.value = 0; revForest.gain.value = 0; revConcrete.gain.value = 0;
    directDelay.connect(revOpen); directDelay.connect(revForest); directDelay.connect(revConcrete);
    revOpen.connect(revBuses.open.conv);
    revForest.connect(revBuses.forest.conv);
    revConcrete.connect(revBuses.concrete.conv);

    return {
      id: tr.id,
      drivetrain,
      src,
      engineIn: dieselBody,
      dieselBody,
      dryMix,
      clatterSrc,
      clatterBp,
      clatterGain,
      directDelay,
      directLpf,
      directGain,
      directPanner,
      revOpen,
      revForest,
      revConcrete,
      curDelay: null,
      snapT: 0,
      lastPop: 0,
      acoustics: null,
    };
  }

  function disposeTruckVoice(tv) {
    if (!tv) return;
    disposeSource(tv.src);
    try {
      tv.clatterSrc.stop();
      tv.dieselBody.disconnect();
      tv.dryMix.disconnect();
      tv.directPanner.disconnect();
      tv.revOpen.disconnect(); tv.revForest.disconnect(); tv.revConcrete.disconnect();
    } catch { }
  }

  function createFireVoice(car) {
    const panner = ctx.createPanner();
    panner.panningModel = 'equalpower';
    panner.distanceModel = 'inverse';
    panner.rolloffFactor = 0;
    panner.connect(ambientBus);

    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = noiseBuf;
    rumbleSrc.loop = true;
    const rumbleLp = ctx.createBiquadFilter();
    rumbleLp.type = 'lowpass';
    rumbleLp.frequency.value = 140;
    rumbleLp.Q.value = 0.85;
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0;
    rumbleSrc.connect(rumbleLp);
    rumbleLp.connect(rumbleGain);
    rumbleGain.connect(panner);
    rumbleSrc.start(0, Math.random() * 1.4);

    const crackleSrc = ctx.createBufferSource();
    crackleSrc.buffer = crackleBuf || noiseBuf;
    crackleSrc.loop = true;
    const crackleBp = ctx.createBiquadFilter();
    crackleBp.type = 'bandpass';
    crackleBp.frequency.value = 2600;
    crackleBp.Q.value = 1.8;
    const crackleGain = ctx.createGain();
    crackleGain.gain.value = 0;
    crackleSrc.connect(crackleBp);
    crackleBp.connect(crackleGain);
    crackleGain.connect(panner);
    crackleSrc.start(0, Math.random() * 1.4);

    return {
      rumbleSrc, rumbleLp, rumbleGain,
      crackleSrc, crackleBp, crackleGain,
      panner,
      phase: ((car?.id || 0) * 1.91) % 6.283,
      fadeOutT: 0,
    };
  }

  function disposeFireVoice(fv) {
    if (!fv) return;
    try {
      fv.rumbleSrc.stop();
      fv.crackleSrc.stop();
      fv.rumbleLp.disconnect();
      fv.rumbleGain.disconnect();
      fv.crackleBp.disconnect();
      fv.crackleGain.disconnect();
      fv.panner.disconnect();
    } catch { }
  }

  function disposeVoice(v) {
    disposeSource(v.src);
    disposeSource(v.fading);
    try {
      v.tireSrc.stop(); v.rumbleSrc.stop(); v.kerbOsc.stop();
      v.squealOsc1.stop(); v.squealOsc2.stop(); v.squealMod.stop();
      v.gbOsc1.stop(); v.gbOsc2.stop();
      for (const eq of v.engineEq || []) eq.disconnect();
      v.gbGain.disconnect();
      v.tireBus.disconnect();
      v.dryMix.disconnect();
      v.directPanner.disconnect();
      for (const r of v.reflSlots) r.panner.disconnect();
      v.revOpen.disconnect(); v.revForest.disconnect(); v.revConcrete.disconnect();
    } catch { }
  }

  function clearVoices() {
    for (const v of voices.values()) disposeVoice(v);
    paths.clear();
    voices.clear();
    for (const tv of truckVoices.values()) disposeTruckVoice(tv);
    truckVoices.clear();
    for (const fv of fireVoices.values()) disposeFireVoice(fv);
    fireVoices.clear();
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
      safeSet(masterGain.gain, 0, ctx.currentTime, 0.025);
      setTimeout(() => {
        if (enabled) return;
        clearVoices();
        setSuspended(true);
      }, 160);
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
    for (const v of voices.values()) {
      if (v.drivetrain.tierId === tierId) v.pendingBank = norm;
    }
    return true;
  }

  const { onEvents } = createEventSfx(() => ({ enabled, ctx, masterGain, impactsBus, noiseBuf, revBuses, world, mic }));

  // Short non-spatial timing cue, through the same limiter and volume as the race.
  function personalBest() {
    if (!enabled || ctx?.state !== 'running' || !limiterComp) return;
    let at = ctx.currentTime;
    for (const hz of [660, 990]) {
      const tone = ctx.createOscillator(), env = ctx.createGain();
      tone.frequency.value = hz;
      env.gain.setValueAtTime(0, at);
      env.gain.linearRampToValueAtTime(0.055, at + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, at + 0.24);
      tone.connect(env);
      env.connect(limiterComp);
      tone.onended = () => { tone.disconnect(); env.disconnect(); };
      tone.start(at);
      tone.stop(at + 0.25);
      at += 0.11;
    }
  }

  function update(R, tier, listenerPose, phase, lightT, effSpeed, rawDt) {
    mic = computeVirtualMic(listenerPose);
    const dt = clamp(rawDt || 0.016, 0.001, 0.1);
    const focusCarId = listenerPose?.focusCarId ?? 0;

    // Debug telemetry is available without a running audio device.
    if (!R || !R.cars || !R.cars.length || !tier) {
      clearVoices();
      lastDebug = { enabled, running: false, worldStats: world?.stats || null, mic, focusCarId, focusDrivetrain: null, reverbMix: { concrete: 0, forest: 0, open: 1 }, loadedBanks: Array.from(customBanks.keys()), rays: [] };
      return;
    }

    rayAcc += dt;
    const solveRays = rayAcc >= 0.05;
    if (solveRays) rayAcc = 0;

    const speedDuck = effSpeed >= 5 ? 0.14 : effSpeed >= 2 ? 0.55 : 1.0;
    const gridRev = phase === 'lights' ? clamp((lightT || 0) / 3.2, 0.05, 0.95) : 0;

    const audioActive = !!(enabled && ctx && ctx.state === 'running');
    if (tier.id) {
      if (activeTierId !== tier.id) clearVoices();
      activeTierId = tier.id;
      if (ctx && enabled && !customBanks.has(tier.id)) ensureBankForTier(tier.id);
    }
    if (!audioActive && !debugRays) {
      const drive = R.cars[focusCarId]?.drivetrain;
      lastDebug = { enabled, running: false, worldStats: world?.stats || null, mic, focusCarId, focusDrivetrain: drive ? { ...drive } : null, reverbMix: lastDebug.reverbMix, loadedBanks: Array.from(customBanks.keys()), rays: [] };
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

    // The nearest pack drives the ambient crowd response.
    const ranked = [];
    for (let i = 0; i < R.cars.length; i++) {
      const c = R.cars[i];
      const cx = Number.isFinite(c.x) ? c.x : 0;
      const cy = Number.isFinite(c.y) ? c.y : 0;
      const d2 = (cx - mic.x) * (cx - mic.x) + (cy - mic.y) * (cy - mic.y);
      ranked.push({ c, d2 });
    }
    ranked.sort((a, b) => a.d2 - b.d2);
    // Rank by actual occluded gain. A small bias keeps adjacent cars from trading slots every frame.
    if (solveRays) paths.clear();
    for (const { c } of ranked) {
      if (!paths.has(c.id)) {
        const maxReflections = debugRays || voices.has(c.id) ? 2 : 0;
        paths.set(c.id, solveCarAcoustics(world, c, mic, { maxReflections }));
      }
    }
    if (audioActive) {
      const now = ctx.currentTime;
      const selected = ranked.filter(({ c }) => !c.ghost && !c.out && paths.get(c.id).gain > 0.012)
        .map(({ c }) => ({ c, score: paths.get(c.id).gain * (voices.has(c.id) ? 1.18 : 1) }))
        .sort((a, b) => b.score - a.score).slice(0, maxCars);
      for (const [id, v] of voices) {
        if (selected.some(({ c }) => c.id === id)) {
          v.releaseAt = null;
          continue;
        }
        if (v.releaseAt == null) {
          v.releaseAt = now + 0.04;
          for (const node of [v.directGain, v.revOpen, v.revConcrete, v.revForest, ...v.reflSlots.map(r => r.gain)]) {
            safeSet(node.gain, 0, now, 0.005);
          }
        }
        if (now >= v.releaseAt) {
          disposeVoice(v);
          voices.delete(id);
        }
      }
      for (const { c } of selected) {
        if (!voices.has(c.id) && voices.size < maxCars) {
          voices.set(c.id, createVoice(c, tier));
          paths.set(c.id, solveCarAcoustics(world, c, mic));
        }
      }
    }

    const raysOut = [];
    let focusDt = null;
    let sumC = 0, sumF = 0, sumO = 0, revW = 0;

    for (let i = 0; i < R.cars.length; i++) {
      const car = R.cars[i];
      const v = voices.get(car.id);
      if (v?.releaseAt != null || (!v && !debugRays && car.id !== focusCarId)) continue;

      // Live and replay both provide a read-only transmission snapshot. Only
      // pre-race revs, engine shutdown and legacy frames need an audio clock.
      let dtState = !gridRev && !car.out && !car.ghost ? car.drivetrain : null;
      if (!dtState) {
        dtState = v ? v.drivetrain : createDrivetrain(tier.id, (tier.vmax || 220) / 3.6);
        if (!v && car.id === focusCarId) {
          const prev = lastDebug.focusDrivetrain;
          if (prev && prev.tierId === tier.id) Object.assign(dtState, prev);
        }
        stepDrivetrain(dtState, car, dt, { gridRev: car.id === focusCarId ? gridRev : gridRev * 0.7 });
      }
      if (car.id === focusCarId) focusDt = { ...dtState };

      const ac = paths.get(car.id);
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
        // Start the new bank in this update, before retiring the previous source.
        if (v.fading && now >= v.fadeEnd) {
          disposeSource(v.fading);
          v.fading = null;
        }
        if (v.pendingBank && !v.fading) {
          v.fading = v.src;
          v.fadeEnd = now + 0.09;
          if (v.src.kind === 'worklet') safeSet(v.src.node.parameters.get('running'), 0, now, 0.014);
          else if (v.src.kind === 'osc') safeSet(v.src.gain.gain, 0, now, 0.014);
          else for (const z of v.src.zones) for (const layer of z.layers || []) safeSet(layer.gain.gain, 0, now, 0.014);
          v.src = createBankSource(v.engineIn, v.pendingBank);
          v.pendingBank = null;
        }
        const prof = dtState.prof;
        const changes = dtState.shiftCount - v.lastShiftCount;
        const elapsed = R.t - v.lastTime;
        // Skip seeks and powertrain resets. At fast playback several shifts can span one frame.
        const seek = changes < 0 || (v.lastTime !== null && (elapsed < 0 || elapsed > 1)) ||
          (changes > 1 && (!(elapsed > 0) || elapsed > dt * effSpeed + 0.1 || changes > 1 + elapsed / 0.1));
        if (seek) {
          v.lastShiftCount = dtState.shiftCount;
          v.lastPop = dtState.pop;
          v.cutEnd = 0;
          const gain = v.engineIn.gain;
          gain.cancelScheduledValues(now);
          gain.setTargetAtTime(1, now, 0.004);
        }
        // Each shift moves one gear, so up + down = changes and up - down = gear delta.
        const upshift = !seek && dtState.running && changes > 0 && dtState.lastShiftDir === 1;
        const cuts = seek || !dtState.running ? 0 : changes > 1
          ? Math.round((changes + dtState.gear - v.lastGear) / 2) : Number(upshift);
        v.lastTime = R.t;
        v.lastGear = dtState.gear;
        for (let i = 0; i < cuts; i++) {
          const gain = v.engineIn.gain;
          const start = Math.max(now, v.cutEnd);
          const end = start + shiftCutSeconds(prof.gears.length);
          gain.setValueAtTime(1, start);
          gain.linearRampToValueAtTime(0.14, start + 0.002);
          gain.setValueAtTime(0.14, end);
          gain.linearRampToValueAtTime(1, end + 0.006);
          v.cutEnd = end + 0.010;
        }
        const ph = v.wobblePhase || 0;
        const jitter = 1 + Math.sin(now * 5.7 + ph) * 0.0045 + Math.sin(now * 13.3 + ph * 2.1) * 0.0028;
        const carPitch = (v.pitchDetune || 1) * jitter;
        if (v.src.kind === 'worklet') {
          const prm = v.src.node.parameters;
          safeSet(prm.get('rpm'), dtState.rpm * carPitch, now, 0.025);
          safeSet(prm.get('load'), dtState.load, now, 0.025);
          safeSet(prm.get('limiter'), dtState.limiter, now, 0.01);
          safeSet(prm.get('pop'), dtState.pop, now, 0.01);
          safeSet(prm.get('running'), dtState.running, now, 0.04);
        } else if (v.src.kind === 'osc') {
          const firingHz = dtState.rpm / 60 * (prof.cyl / (prof.stroke === 2 ? 1 : 2));
          safeSet(v.src.osc1.frequency, Math.max(24, firingHz * carPitch), now, 0.03);
          safeSet(v.src.osc2.frequency, Math.max(48, firingHz * 2 * carPitch), now, 0.03);
          safeSet(v.src.filter.frequency, prof.exhaustHz * (1 + dtState.load * 1.8), now, 0.03);
          safeSet(v.src.gain.gain, dtState.running ? (0.14 + dtState.load * 0.22) : 0, now, 0.03);
        } else if (v.src.kind === 'bank') {
          const mix = computeBankMix(v.src.zones, dtState.rpm, dtState.load, { limiter: dtState.limiter }, now);
          for (let zi = 0; zi < v.src.zones.length; zi++) {
            updateZone(v.src, v.src.zones[zi], mix[zi], carPitch, dtState.running, now);
          }
          // One-shot shift bang / downshift overrun pop injected pre-delay so it echoes off barriers & reverb
          if (dtState.running && (upshift || (dtState.pop > 0.45 && v.lastPop <= 0.45)) && ac.dist < 140 && effSpeed < 5 && noiseBuf) {
            const popSrc = ctx.createBufferSource();
            popSrc.buffer = noiseBuf;
            const popBp = ctx.createBiquadFilter();
            popBp.type = 'bandpass';
            popBp.frequency.value = prof.exhaustHz * (1.5 + Math.random() * 0.7);
            popBp.Q.value = 1.6;
            const popEnv = ctx.createGain();
            const amp = clamp((upshift ? 1 : dtState.pop) * (0.18 + prof.rasp * 0.24), 0.05, 0.42);
            popEnv.gain.setValueAtTime(0.0001, now);
            popEnv.gain.exponentialRampToValueAtTime(amp, now + 0.004);
            popEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);
            popSrc.connect(popBp);
            popBp.connect(popEnv);
            popEnv.connect(v.toneEq);
            popSrc.start(now, Math.random() * 1.2, 0.08);
            popSrc.onended = () => { try { popBp.disconnect(); popEnv.disconnect(); } catch { } };
          }
        }
        v.lastPop = dtState.pop;

        // Straight-cut gearbox whine (driven by output-shaft speed + throttle load/coast modulation)
        const gb = computeGearboxWhine(dtState, dtState.shaftSpeed);
        safeSet(v.gbOsc1.frequency, gb.freqHz * (v.pitchDetune || 1), now, 0.025);
        safeSet(v.gbOsc2.frequency, gb.overtoneHz * (v.pitchDetune || 1), now, 0.025);
        safeSet(v.gbOvertoneGain.gain, gb.gain > 0 ? gb.overtoneGain / Math.max(0.001, gb.gain) : 0, now, 0.03);
        safeSet(v.gbBp.frequency, gb.filterHz * (v.pitchDetune || 1), now, 0.03);
        safeSet(v.gbBp.Q, gb.filterQ, now, 0.03);
        safeSet(v.gbGain.gain, gb.gain, now, 0.025);

        // Mechanical gear-shift transient (low-mid thump + crisp linkage click)
        if (dtState.shiftCount !== v.lastShiftCount) {
          v.lastShiftCount = dtState.shiftCount;
          if (dtState.running && ac.dist < 160 && effSpeed < 5) {
            const isUp = dtState.lastShiftDir >= 0;
            const sVar = 0.92 + Math.random() * 0.16;
            const clunkOsc = ctx.createOscillator();
            clunkOsc.type = 'triangle';
            clunkOsc.frequency.setValueAtTime((isUp ? 155 : 132) * sVar, now);
            clunkOsc.frequency.exponentialRampToValueAtTime((isUp ? 58 : 52) * sVar, now + 0.052);
            const clunkEnv = ctx.createGain();
            clunkEnv.gain.setValueAtTime(0.0001, now);
            clunkEnv.gain.exponentialRampToValueAtTime(isUp ? 0.20 : 0.17, now + 0.004);
            clunkEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.056);
            clunkOsc.connect(clunkEnv);
            clunkEnv.connect(v.toneEq);
            clunkOsc.start(now);
            clunkOsc.stop(now + 0.062);

            if (noiseBuf) {
              const clkSrc = ctx.createBufferSource();
              clkSrc.buffer = noiseBuf;
              const clkBp = ctx.createBiquadFilter();
              clkBp.type = 'bandpass';
              clkBp.frequency.value = (isUp ? 1240 : 1080) * sVar;
              clkBp.Q.value = 3.0;
              const clkEnv = ctx.createGain();
              clkEnv.gain.setValueAtTime(0.0001, now);
              clkEnv.gain.exponentialRampToValueAtTime(0.08, now + 0.002);
              clkEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.026);
              clkSrc.connect(clkBp);
              clkBp.connect(clkEnv);
              clkEnv.connect(v.toneEq);
              clkSrc.start(now, Math.random() * 0.8, 0.032);
              clkSrc.onended = () => { try { clunkEnv.disconnect(); clkBp.disconnect(); clkEnv.disconnect(); } catch { } };
            } else {
              clunkOsc.onended = () => { try { clunkEnv.disconnect(); } catch { } };
            }
          }
        }

        // Balanced tire scrub & two-stage squeal (capped underneath engine audio)
        const slip = Math.max(car.frontSat || 0, car.rearSat || 0);
        const lock = Array.isArray(car.wheelLock) && car.wheelLock.some(Boolean) ? 1 : 0;
        const tm = computeTireMix(slip, lock, car.v || 0, car.rec === 'towed', tier.id === 'kart');
        safeSet(v.tireGain.gain, tm.scrubGain, now, 0.04);
        safeSet(v.tireBp.frequency, tm.scrubHz * (v.squealDetune || 1), now, 0.05);

        const sqWarble = 1 + Math.sin(now * 11.4 + ph * 1.7) * 0.022 + Math.sin(now * 23.1 + ph) * 0.012;
        const squealFreq = tm.squealHz * (v.squealDetune || 1) * sqWarble;
        const squealGainMod = tm.squealGain * (0.86 + 0.14 * Math.sin(now * 17.2 + ph));
        if (tm.squealGain > 0) {
          safeSet(v.squealOsc1.frequency, squealFreq, now, 0.04);
          safeSet(v.squealOsc2.frequency, squealFreq * (v.squealRatio || 1.018), now, 0.04);
          safeSet(v.squealBp.frequency, squealFreq * (1.02 + tm.overLimit * 0.08), now, 0.04);
          safeSet(v.squealBp.Q, tm.squealQ, now, 0.05);
          safeSet(v.squealMod.frequency, tm.modHz + Math.sin(now * 4.3 + ph) * 4, now, 0.05);
          safeSet(v.squealModGain.gain, tm.modDepth, now, 0.05);
          safeSet(v.squealGritGain.gain, tm.gritDepth, now, 0.05);
        }
        safeSet(v.squealGain.gain, squealGainMod, now, 0.035);

        const road = roadNoise(car);
        safeSet(v.rumbleLp.frequency, road.frequency, now, 0.05);
        safeSet(v.rumbleLp.Q, road.resonance, now, 0.04);
        safeSet(v.rumbleGain.gain, road.gain, now, 0.04);
        safeSet(v.kerbOsc.frequency, road.beatHz, now, 0.025);
        safeSet(v.kerbLp.frequency, 150 + road.beatHz * 1.8, now, 0.03);
        safeSet(v.kerbGain.gain, road.beatGain, now, 0.02);

        // Speed-of-sound DelayNode Doppler & occlusion (60 Hz delay tracking with silent snap on camera cuts)
        const carZ = Math.max(0.35, (car.z || 0) + 0.5);
        const liveDist = Math.max(2.5, Math.hypot((car.x ?? ac.carX) - mic.x, (car.y ?? ac.carY) - mic.y, carZ - mic.z));
        const targetDelay = Math.min(2.5, liveDist / SPEED_OF_SOUND);
        let directDuck = 1;
        if (v.curDelay === null) {
          v.curDelay = targetDelay;
          safeSet(v.directDelay.delayTime, targetDelay, now, 0);
        } else if (Math.abs(targetDelay - v.curDelay) > 0.075) {
          if (!v.snapT) v.snapT = now + 0.03;
          directDuck = 0;
          if (now >= v.snapT) {
            v.curDelay = targetDelay;
            safeSet(v.directDelay.delayTime, targetDelay, now, 0.003);
            v.snapT = 0;
          }
        } else {
          v.snapT = 0;
          const maxStep = dt * 0.28;
          v.curDelay += clamp(targetDelay - v.curDelay, -maxStep, maxStep);
          safeSet(v.directDelay.delayTime, v.curDelay, now, 0.02);
        }
        safeSet(v.directLpf.frequency, effSpeed >= 5 ? Math.min(ac.directLpfHz, 700) : ac.directLpfHz, now, 0.085);
        safeSet(v.directGain.gain, ac.gain * speedDuck * directDuck, now, directDuck === 0 ? 0.004 : 0.024);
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
          const sameSurface = !!(ref && slot.wallId && (
            (slot.wallId === ref.wallId && Math.abs(ref.delaySec - slot.curDelay) < 0.045)
            || (Math.abs(ref.delaySec - slot.curDelay) < 0.025 && (slot.azX * ref.azX + slot.azY * ref.azY) > 0.85)
          ));
          if (slot.fadingOut) {
            safeSet(slot.gain.gain, 0, now, 0.005);
            if (now >= slot.fadeT) {
              slot.fadingOut = false;
              const nextRef = ref || slot.pending;
              slot.pending = null;
              if (nextRef) {
                slot.wallId = nextRef.wallId || 0;
                slot.curDelay = nextRef.delaySec;
                slot.azX = nextRef.azX || 0;
                slot.azY = nextRef.azY || 0;
                safeSet(slot.delay.delayTime, nextRef.delaySec, now, 0.003);
                safeSet(slot.lpf.frequency, nextRef.lpfHz, now, 0.03);
                setPannerPos(slot.panner, nextRef.hitX, nextRef.hitY, nextRef.hitZ, now);
                safeSet(slot.gain.gain, nextRef.gain * speedDuck, now, 0.03);
              } else {
                slot.wallId = 0;
              }
            }
          } else if (!ref) {
            safeSet(slot.gain.gain, 0, now, 0.005);
            if (slot.wallId) {
              slot.fadingOut = true;
              slot.fadeT = now + 0.04;
              slot.pending = null;
            }
          } else if (sameSurface) {
            slot.wallId = ref.wallId || slot.wallId;
            slot.azX = ref.azX || 0;
            slot.azY = ref.azY || 0;
            const maxStep = dt * 0.30;
            slot.curDelay += clamp(ref.delaySec - slot.curDelay, -maxStep, maxStep);
            safeSet(slot.delay.delayTime, slot.curDelay, now, 0.02);
            safeSet(slot.lpf.frequency, ref.lpfHz, now, 0.05);
            safeSet(slot.gain.gain, ref.gain * speedDuck, now, 0.04);
            setPannerPos(slot.panner, ref.hitX, ref.hitY, ref.hitZ, now);
          } else if (slot.wallId === 0) {
            slot.wallId = ref.wallId || 0;
            slot.curDelay = ref.delaySec;
            slot.azX = ref.azX || 0;
            slot.azY = ref.azY || 0;
            safeSet(slot.delay.delayTime, ref.delaySec, now, 0.003);
            safeSet(slot.lpf.frequency, ref.lpfHz, now, 0.03);
            setPannerPos(slot.panner, ref.hitX, ref.hitY, ref.hitZ, now);
            safeSet(slot.gain.gain, ref.gain * speedDuck, now, 0.03);
          } else {
            slot.fadingOut = true;
            slot.fadeT = now + 0.04;
            slot.pending = ref;
            safeSet(slot.gain.gain, 0, now, 0.005);
          }
        }

        // Venue reverb sends (ducked during delay snaps so camera cuts never chirp the reverb tail)
        const revScale = speedDuck * directDuck * (ac.gain * 0.7 + 0.08);
        safeSet(v.revConcrete.gain, ac.reverb.concrete * revScale, now, directDuck ? 0.06 : 0.004);
        safeSet(v.revForest.gain, ac.reverb.forest * revScale, now, directDuck ? 0.06 : 0.004);
        safeSet(v.revOpen.gain, ac.reverb.open * revScale, now, directDuck ? 0.06 : 0.004);
      }
    }

    // Spatialized heavy diesel voices for active recovery trucks
    const activeTrucks = Array.isArray(R.trucks) ? R.trucks : [];
    const activeTruckIds = new Set();
    for (let i = 0; i < activeTrucks.length; i++) {
      const tr = activeTrucks[i];
      const tid = tr.id ?? i;
      activeTruckIds.add(tid);
      let tv = truckVoices.get(tid);
      if (!tv && audioActive) {
        tv = createTruckVoice({ ...tr, id: tid });
        truckVoices.set(tid, tv);
      }
      if (!tv) continue;
      stepDrivetrain(tv.drivetrain, tr, dt);
      let tac = tv.acoustics;
      if (solveRays || !tac) {
        tac = solveCarAcoustics(world, tr, mic, { maxReflections: 0 });
        tv.acoustics = tac;
      }
      if (audioActive && tac) {
        const now = ctx.currentTime;
        const dtS = tv.drivetrain;
        const prof = dtS.prof;
        if (tv.src.kind === 'worklet') {
          const prm = tv.src.node.parameters;
          safeSet(prm.get('rpm'), dtS.rpm, now, 0.03);
          safeSet(prm.get('load'), dtS.load, now, 0.03);
          safeSet(prm.get('shiftCut'), dtS.shiftCutT > 0 ? 1 : 0, now, 0.008);
          safeSet(prm.get('limiter'), 0, now, 0.02);
          safeSet(prm.get('pop'), 0, now, 0.02);
          safeSet(prm.get('running'), 1, now, 0.04);
        } else if (tv.src.kind === 'osc') {
          safeSet(tv.src.osc1.frequency, Math.max(22, dtS.firingHz), now, 0.03);
          safeSet(tv.src.osc2.frequency, Math.max(44, dtS.firingHz * 2), now, 0.03);
          safeSet(tv.src.filter.frequency, prof.exhaustHz * (1 + dtS.load * 1.4), now, 0.03);
          safeSet(tv.src.gain.gain, 0.16 + dtS.load * 0.24, now, 0.03);
        }
        safeSet(tv.clatterGain.gain, 0.018 + dtS.load * 0.042, now, 0.04);
        safeSet(tv.clatterBp.frequency, 1350 + (dtS.rpm / prof.redlineRpm) * 750, now, 0.05);

        const tz = Math.max(0.6, (tr.z || 0) + 0.8);
        const liveDist = Math.max(2.5, Math.hypot((tr.x ?? tac.carX) - mic.x, (tr.y ?? tac.carY) - mic.y, tz - mic.z));
        const targetDelay = Math.min(2.5, liveDist / SPEED_OF_SOUND);
        if (tv.curDelay === null) {
          tv.curDelay = targetDelay;
          safeSet(tv.directDelay.delayTime, targetDelay, now, 0);
        } else {
          const maxStep = dt * 0.28;
          tv.curDelay += clamp(targetDelay - tv.curDelay, -maxStep, maxStep);
          safeSet(tv.directDelay.delayTime, tv.curDelay, now, 0.02);
        }
        safeSet(tv.directLpf.frequency, effSpeed >= 5 ? Math.min(tac.directLpfHz, 650) : tac.directLpfHz, now, 0.08);
        safeSet(tv.directGain.gain, tac.gain * speedDuck * 1.05, now, 0.04);
        setPannerPos(tv.directPanner, tr.x ?? tac.carX, tr.y ?? tac.carY, tz, now);
        const revScale = speedDuck * (tac.gain * 0.65 + 0.06);
        safeSet(tv.revConcrete.gain, tac.reverb.concrete * revScale, now, 0.06);
        safeSet(tv.revForest.gain, tac.reverb.forest * revScale, now, 0.06);
        safeSet(tv.revOpen.gain, tac.reverb.open * revScale, now, 0.06);
      }
    }
    for (const [tid, tv] of truckVoices.entries()) {
      if (!activeTruckIds.has(tid)) {
        disposeTruckVoice(tv);
        truckVoices.delete(tid);
      }
    }

    // Spatialized subtle fire rumble + soft crackle with distance attenuation & strict cleanup
    if (audioActive) {
      const now = ctx.currentTime;
      const activeFireIds = new Set();
      for (let i = 0; i < R.cars.length; i++) {
        const car = R.cars[i];
        if (!car || !(car.fire > 0.01) || car.rec === 'done') continue;
        const cx = Number.isFinite(car.x) ? car.x : 0;
        const cy = Number.isFinite(car.y) ? car.y : 0;
        const cz = Math.max(0.4, (car.z || 0) + 0.5);
        const dist = Math.hypot(cx - mic.x, cy - mic.y, cz - mic.z);
        const fm = computeFireMix(car.fire, dist, speedDuck);
        if (!fm.active) continue;
        activeFireIds.add(car.id);
        let fv = fireVoices.get(car.id);
        if (!fv) {
          fv = createFireVoice(car);
          fireVoices.set(car.id, fv);
        }
        fv.fadeOutT = 0;
        const flick = 0.86 + 0.14 * Math.sin(now * 5.2 + fv.phase) + 0.08 * Math.sin(now * 11.7 + fv.phase * 1.9);
        safeSet(fv.rumbleLp.frequency, fm.rumbleHz, now, 0.10);
        safeSet(fv.rumbleGain.gain, fm.rumbleGain * flick, now, 0.12);
        safeSet(fv.crackleBp.frequency, fm.crackleHz, now, 0.10);
        safeSet(fv.crackleGain.gain, fm.crackleGain * (0.85 + 0.15 * Math.sin(now * 8.3 + fv.phase)), now, 0.12);
        setPannerPos(fv.panner, cx, cy, cz, now);
      }
      for (const [cid, fv] of fireVoices.entries()) {
        if (activeFireIds.has(cid)) continue;
        safeSet(fv.rumbleGain.gain, 0, now, 0.12);
        safeSet(fv.crackleGain.gain, 0, now, 0.12);
        fv.fadeOutT += dt;
        if (fv.fadeOutT >= 0.45) {
          disposeFireVoice(fv);
          fireVoices.delete(cid);
        }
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

    const reverbMix = revW > 0 ? { concrete: sumC / revW, forest: sumF / revW, open: sumO / revW } : { concrete: 0, forest: 0, open: 1 };
    if (audioActive && ambBed) {
      const now = ctx.currentTime;
      const swell = 0.88 + 0.12 * Math.sin(now * 0.35);
      const airLevel = (0.014 + 0.014 * clamp(reverbMix.open + reverbMix.forest * 0.7, 0, 1)) * speedDuck * swell;
      const venueCrowd = world?.trackType === 'oval' ? 1.15 : world?.trackType === 'street' ? 0.95 : world?.trackType === 'kart' ? 0.35 : 0.7;
      // Only the nearby pack can lift the crowd. Use positions so replays
      // don't depend on a live driver's perception or strategy state.
      let excitement = 0;
      for (let i = 0; i < Math.min(ranked.length, 6) && ranked[i].d2 < 6400; i++) {
        const a = ranked[i].c;
        if (a.out || a.done || a.pitState !== 'none') continue;
        const proximity = 1 - ranked[i].d2 / 6400;
        if (a.spinT > 0) excitement = Math.max(excitement, proximity);
        if (R.sc || R.vsc || a.v < 15) continue;
        for (let j = 0; j < i; j++) {
          const b = ranked[j].c;
          if (b.out || b.done || b.pitState !== 'none' || b.v < 15) continue;
          const gap = Math.abs(a.p - b.p) * R.G.L;
          if (gap < R.L * 1.5) excitement = Math.max(excitement, proximity * (1 - gap / (R.L * 1.5)));
        }
      }
      const crowdLevel = (0.003 + (0.024 * clamp(reverbMix.concrete, 0, 1) + 0.034 * excitement) * venueCrowd) * speedDuck * (0.9 + 0.1 * Math.sin(now * 0.23 + 1.4));
      safeSet(ambBed.ambAirGain.gain, airLevel, now, 0.15);
      safeSet(ambBed.ambAirLp.frequency, 280 + clamp(mic.z || 10, 0, 80) * 2.2, now, 0.2);
      safeSet(ambBed.ambCrowdGain.gain, crowdLevel, now, excitement > 0.2 ? 0.16 : 0.75);
    }

    lastDebug = {
      enabled,
      running: audioActive,
      worldStats: world?.stats || null,
      mic,
      focusCarId,
      focusDrivetrain: focusDt,
      reverbMix,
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
    personalBest,
    update,
    getDebugState: () => lastDebug,
  };
}

