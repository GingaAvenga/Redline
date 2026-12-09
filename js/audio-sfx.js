// Procedural spatial event SFX: car contacts, heavy crashes/wall hits, and carbon part snaps.
import { solveCarAcoustics } from './acoustics.js';
import { clamp, setPannerPos } from './audio-dsp.js';

export function createEventSfx(getState) {
  const lastEventAt = new Map();

  function onEvents(evs, R) {
    const { enabled, ctx, masterGain, noiseBuf, revBuses, world, mic } = getState();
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

      const car = e.c || e.b || e.a || R.cars[e.id];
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

      const occLpf = ctx.createBiquadFilter();
      occLpf.type = 'lowpass';
      occLpf.frequency.value = ac.directLpfHz;
      occLpf.connect(panner);

      const cleanupNodes = [occLpf, panner];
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
        clackEnv.connect(occLpf);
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
        thudEnv.connect(occLpf);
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
        subEnv.connect(occLpf);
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
        crunchEnv.connect(occLpf);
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
        rattleEnv.connect(occLpf);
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
        snapEnv.connect(occLpf);
        sendReverb(snapEnv, 0.55);
        snapSrc.start(startAt, Math.random() * 0.5, 0.16);
        cleanupNodes.push(snapEnv);

        snapSrc.onended = () => {
          for (const n of cleanupNodes) { try { n.disconnect(); } catch { } }
        };
      }
    }
  }

  return { onEvents };
}
