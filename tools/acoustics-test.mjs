import assert from 'node:assert/strict';
import { audioBudget } from './audio-budget.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { TIERS } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { geo } from '../js/geometry.js';
import {
  SPEED_OF_SOUND,
  ENGINE_PROFILES,
  createDrivetrain,
  stepDrivetrain,
  buildAcousticWorld,
  computeVirtualMic,
  solveCarAcoustics,
} from '../js/acoustics.js';
import { computeBankMix, computeFireMix, createAudioEngine } from '../js/audio.js';
import { createSoftLimiterCurve, createCrunchCurve, computeTireMix, computeGearboxWhine } from '../js/audio-dsp.js';
import { createEventSfx, classifyImpact } from '../js/audio-sfx.js';
import { resolveCarWallCollision } from '../js/collisions.js';

const worlds = {};
const t0 = performance.now();
for (const [id, tr] of Object.entries(TRACKS)) {
  const w = buildAcousticWorld(tr, geo(tr));
  worlds[id] = w;
  assert.ok(w.stats.wallCount > 0 || tr.type === 'kart', `${id}: expected wallCount`);
  assert.ok(Number.isFinite(w.stats.avgConcrete) && w.stats.avgConcrete >= 0, `${id}: finite avgConcrete`);
  assert.ok(Number.isFinite(w.stats.avgForest) && w.stats.avgForest >= 0, `${id}: finite avgForest`);
  assert.ok(Number.isFinite(w.stats.avgOpen) && w.stats.avgOpen > 0, `${id}: finite avgOpen`);
}
const buildMs = performance.now() - t0;
assert.ok(buildMs < 3500, `All 18 acoustic worlds built in ${buildMs.toFixed(1)} ms (expected < 3500 ms)`);

// Venue acoustic differentiation
const monaco = worlds.monaco;
const spa = worlds.spa;
const silverstone = worlds.silverstone;
const daytona = worlds.daytona;
const bristol = worlds.bristol;

assert.ok(monaco.stats.avgConcrete > monaco.stats.avgForest, `Monaco concrete (${monaco.stats.avgConcrete.toFixed(2)}) > forest (${monaco.stats.avgForest.toFixed(2)})`);
assert.ok(monaco.stats.avgConcrete > silverstone.stats.avgConcrete, `Monaco concrete (${monaco.stats.avgConcrete.toFixed(2)}) > Silverstone (${silverstone.stats.avgConcrete.toFixed(2)})`);
assert.ok(spa.stats.avgForest > monaco.stats.avgForest, `Spa forest (${spa.stats.avgForest.toFixed(2)}) > Monaco (${monaco.stats.avgForest.toFixed(2)})`);
assert.ok(spa.stats.avgForest > daytona.stats.avgForest, `Spa forest (${spa.stats.avgForest.toFixed(2)}) > Daytona (${daytona.stats.avgForest.toFixed(2)})`);
assert.ok(bristol.stats.avgConcrete > 0.3, `Bristol concrete bowl (${bristol.stats.avgConcrete.toFixed(2)}) > 0.3`);

// Speed-of-sound propagation invariant
{
  const car = { x: 0, y: 0, z: 0, s: 0, d: 0 };
  const mic = { x: 100, y: 0, z: 2.5 };
  const ac = solveCarAcoustics(null, car, mic, { maxReflections: 0 });
  const expectedDist = Math.hypot(100, 0, 2.0);
  assert.ok(Math.abs(ac.dist - expectedDist) < 1e-6, 'exact 3D distance');
  assert.ok(Math.abs(ac.delaySec - expectedDist / SPEED_OF_SOUND) < 1e-6, 'exact delaySec = dist / 343');
}

// Building occlusion test on real Monaco building wall
{
  const bWall = monaco.walls.find(w => w.kind === 'building' && w.len >= 8);
  assert.ok(bWall, 'Monaco has building walls >= 8m');
  const mx = (bWall.x1 + bWall.x2) * 0.5;
  const my = (bWall.y1 + bWall.y2) * 0.5;
  const car = { x: mx + bWall.nx * 12, y: my + bWall.ny * 12, z: 0, s: 0, d: 0 };
  const mic = { x: mx - bWall.nx * 12, y: my - bWall.ny * 12, z: 2.0 };
  const occluded = solveCarAcoustics(monaco, car, mic, { maxReflections: 0 });
  const openAir = solveCarAcoustics(null, car, mic, { maxReflections: 0 });
  assert.ok(occluded.occludedWalls >= 1, `Expected >= 1 occluded wall, got ${occluded.occludedWalls}`);
  assert.ok(occluded.directLpfHz < openAir.directLpfHz, 'Occluded LPF strictly lower than open air');
  assert.ok(occluded.gain < openAir.gain, 'Occluded gain strictly lower than open air');
}

// Forest damping test on real Spa forest polygon
{
  const bigForest = spa.forests.find(f => (f.bbox.maxX - f.bbox.minX) > 40 && (f.bbox.maxY - f.bbox.minY) > 40);
  assert.ok(bigForest, 'Spa has a forest polygon > 40m');
  const cx = (bigForest.bbox.minX + bigForest.bbox.maxX) * 0.5;
  const cy = (bigForest.bbox.minY + bigForest.bbox.maxY) * 0.5;
  const car = { x: bigForest.bbox.minX - 5, y: cy, z: 0, s: 0, d: 0 };
  const mic = { x: bigForest.bbox.maxX + 5, y: cy, z: 2.0 };
  const throughForest = solveCarAcoustics(spa, car, mic, { maxReflections: 0 });
  const openAir = solveCarAcoustics(null, car, mic, { maxReflections: 0 });
  assert.ok(throughForest.forestMeters > 10, `Expected forestMeters > 10, got ${throughForest.forestMeters}`);
  assert.ok(throughForest.directLpfHz < openAir.directLpfHz, 'Forest LPF strictly lower than open air');
}

// 1st-order wall reflection test on Monaco
{
  const bWall = monaco.walls.find(w => w.kind === 'building' && w.len >= 12);
  const mx = (bWall.x1 + bWall.x2) * 0.5;
  const my = (bWall.y1 + bWall.y2) * 0.5;
  const tx = bWall.dx / bWall.len, ty = bWall.dy / bWall.len;
  const car = { x: mx + bWall.nx * 10 - tx * 4, y: my + bWall.ny * 10 - ty * 4, z: 0, s: 0, d: 0 };
  const mic = { x: mx + bWall.nx * 10 + tx * 4, y: my + bWall.ny * 10 + ty * 4, z: 2.0 };
  const ac = solveCarAcoustics(monaco, car, mic, { maxReflections: 2 });
  assert.ok(ac.reflections.length >= 1, 'Expected at least 1 wall reflection');
  const rf = ac.reflections[0];
  assert.ok(rf.delaySec > ac.delaySec, 'Reflection delay strictly greater than direct delay');
  assert.ok(Number.isInteger(rf.wallId) && rf.wallId > 0, 'Reflection includes valid wallId');
  assert.ok(Number.isFinite(rf.hitX) && Number.isFinite(rf.hitY) && Number.isFinite(rf.gain));
}

// Procedural close barriers on kart/road tracks + elevated 3D iso camera reflections + barrier concrete reverb
{
  const sg = worlds.southgarda;
  const sgBarriers = sg.walls.filter(w => w.kind === 'barrier');
  assert.ok(sgBarriers.length > 50, `South Garda must synthesize trackside barrier walls (got ${sgBarriers.length})`);
  assert.ok(sg.stats.avgConcrete > 0.1, `Close trackside barriers must contribute to concrete reverb (${sg.stats.avgConcrete.toFixed(2)})`);

  // Elevated 3D iso mic over a close barrier must still produce 3D reflections with bounceDist > directDist
  const barTrack = { id: 'close_bar', type: 'road', env: [{ kind: 'barrier', line: [[-60, 12], [60, 12]] }] };
  const barWorld = buildAcousticWorld(barTrack, null);
  assert.ok(barWorld.stats.avgConcrete > 0.02, 'Barrier-only world must register concrete reverb');
  const car = { x: 0, y: 0, z: 0, s: 0, d: 0 };
  const onboard = computeVirtualMic({ mode: 'onboard', camX: 45, camY: -17, camZ: 1.12, rx: -.6 });
  assert.deepEqual([onboard.x, onboard.y, onboard.z, onboard.rx], [45, -17, 1.12, -.6]);
  const isoMic = computeVirtualMic({ mode: 'iso', zoom: 2.5, targetX: 0, targetY: 0, targetZ: 0, camX: 10, camY: -50, camZ: 90 });
  const acIso = solveCarAcoustics(barWorld, car, isoMic, { maxReflections: 2 });
  assert.ok(acIso.reflections.length >= 1, `Elevated 3D iso mic (z=${isoMic.z.toFixed(1)}m) must reflect off close barrier`);
  assert.ok(acIso.reflections[0].delaySec > acIso.delaySec, '3D iso reflection delay must exceed direct delay');
}

// Rear-facing exhaust directivity: receding tailpipe blooms louder and brighter than approaching nose
{
  const mic = { x: 0, y: 0, z: 2.0 };
  const approaching = solveCarAcoustics(null, { x: -30, y: 0, z: 0, theta: 0 }, mic, { maxReflections: 0 });
  const receding = solveCarAcoustics(null, { x: 30, y: 0, z: 0, theta: 0 }, mic, { maxReflections: 0 });
  assert.ok(receding.gain > approaching.gain, 'Receding exhaust must be louder than approaching nose');
  assert.ok(receding.directLpfHz > approaching.directLpfHz, 'Receding exhaust must be brighter than approaching nose');
}

// Virtual drivetrain test across all 13 tiers
for (const tier of TIERS) {
  const vmax = tier.vmax / 3.6;
  const dt = createDrivetrain(tier.id, vmax);
  const prof = ENGINE_PROFILES[tier.id];
  assert.ok(prof, `Engine profile exists for ${tier.id}`);
  let sawUpshift = false;
  let sawPop = false;
  for (let step = 0; step < 200; step++) {
    const v = Math.min(vmax, (step / 140) * vmax);
    const prevGear = dt.gear;
    stepDrivetrain(dt, { vLon: v, in: { thr: 1, brk: 0 }, wheelSpin: [false, false, false, false] }, 0.05);
    assert.ok(Number.isFinite(dt.rpm) && dt.rpm >= prof.idleRpm * 0.7 && dt.rpm <= prof.redlineRpm * 1.05, `${tier.id}: sane RPM ${dt.rpm}`);
    if (dt.gear > prevGear) sawUpshift = true;
    if (dt.pop > 0.2) sawPop = true;
  }
  if (prof.gears.length > 1) {
    assert.ok(sawUpshift, `${tier.id}: expected upshift across acceleration sweep`);
    assert.ok(sawPop, `${tier.id}: expected shift pop on upshift`);
  }
  // Deceleration / downshift blip
  for (let step = 0; step < 80; step++) {
    const v = Math.max(5, vmax * (1 - step / 80));
    stepDrivetrain(dt, { vLon: v, in: { thr: 0, brk: 0.8 }, wheelSpin: [false, false, false, false] }, 0.05);
  }
  if (prof.gears.length > 1) {
    assert.ok(dt.gear < prof.gears.length, `${tier.id}: expected downshift under braking`);
  }
}

// Multi-RPM crossfade & loadEngineBank contract
{
  const zones = [{ rpm: 2000 }, { rpm: 5000 }, { rpm: 8000 }];
  const lo = computeBankMix(zones, 1500, 0);
  assert.equal(lo.length, 3);
  assert.ok(lo[0].offGain > 0.4 && lo[1].offGain === 0 && lo[2].offGain === 0, 'clamps below min zone');
  assert.ok(Math.abs(lo[0].rate - 0.75) < 1e-6, 'rate scales below min zone');

  const mid = computeBankMix(zones, 3500, 1);
  assert.ok(Math.abs(mid[0].onGain - mid[1].onGain) < 1e-6, 'equal-power midpoint crossfade');
  assert.ok(mid[2].onGain === 0 && mid[0].offGain === 0, 'only adjacent zones active at midpoint under WOT');
  const cut = computeBankMix(zones, 3500, 1, { shiftCutT: 0.04, limiter: 0 });
  assert.ok(cut[0].onGain < mid[0].onGain * 0.3, 'shift cut ducks bank gain');
  const limOn = computeBankMix(zones, 8000, 1, { shiftCutT: 0, limiter: 1 }, 0.01);
  const limOff = computeBankMix(zones, 8000, 1, { shiftCutT: 0, limiter: 1 }, 0.06);
  assert.ok(limOn[2].onGain < limOff[2].onGain * 0.5, 'time-based limiter stutter must alternate cut/open');

  const eng = createAudioEngine();
  assert.equal(eng.loadEngineBank('gt3', null), false, 'rejects null bank');
  assert.equal(eng.loadEngineBank('gt3', { onLoad: { duration: 0.2 }, baseRpm: 4000 }), true, 'accepts legacy single-RPM bank');
  assert.equal(eng.loadEngineBank('gp', { zones: [{ rpm: 4000, onLoad: { duration: 0.2 }, offLoad: { duration: 0.2 } }] }), true, 'accepts multi-RPM bank');
  assert.ok(eng.getDebugState().loadedBanks.includes('gt3') && eng.getDebugState().loadedBanks.includes('gp'));
}

// Validate baked Engine Simulator WAV banks on disk if present
{
  const manifestUrl = new URL('../assets/audio/manifest.json', import.meta.url);
  if (existsSync(manifestUrl)) {
    const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8'));
    for (const tier of TIERS) {
      const famId = manifest.tiers?.[tier.id];
      assert.ok(famId && manifest.families?.[famId], `${tier.id}: mapped in assets/audio/manifest.json`);
    }
    for (const [famId, fam] of Object.entries(manifest.families)) {
      assert.ok(fam.zones.length >= 2, `${famId}: at least 2 RPM zones`);
      for (const z of fam.zones) {
        for (const rel of [z.off, z.on]) {
          const buf = readFileSync(new URL(`../assets/audio/${rel}`, import.meta.url));
          assert.equal(buf.toString('ascii', 0, 4), 'RIFF', `${rel}: RIFF header`);
          assert.equal(buf.toString('ascii', 8, 12), 'WAVE', `${rel}: WAVE header`);
          assert.equal(buf.readUInt16LE(20), 1, `${rel}: PCM format`);
          assert.equal(buf.readUInt16LE(22), 1, `${rel}: mono`);
          assert.equal(buf.readUInt32LE(24), manifest.sampleRate, `${rel}: sampleRate`);
          assert.equal(buf.readUInt16LE(34), 16, `${rel}: 16-bit`);
          const dataOff = buf.indexOf(Buffer.from('data')) + 8;
          const nSmp = (buf.length - dataOff) / 2;
          assert.ok(nSmp >= 2400, `${rel}: >= 0.1s loop`);
          let sumSq = 0;
          for (let i = 0; i < nSmp; i++) {
            const v = buf.readInt16LE(dataOff + i * 2);
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / nSmp);
          assert.ok(rms > 2000, `${rel}: non-silent RMS (${rms.toFixed(0)})`);
          const seamJump = Math.abs(buf.readInt16LE(dataOff) - buf.readInt16LE(dataOff + (nSmp - 1) * 2));
          assert.ok(seamJump < rms * 1.5, `${rel}: seamless loop boundary (${seamJump} vs rms ${rms.toFixed(0)})`);
        }
      }
      if (famId !== 'kart') {
        const hiRel = fam.zones[fam.zones.length - 1].on;
        const buf = readFileSync(new URL(`../assets/audio/${hiRel}`, import.meta.url));
        const dataOff = buf.indexOf(Buffer.from('data')) + 8;
        const W = Math.min(512, (buf.length - dataOff) / 2);
        const seg = new Float64Array(W);
        for (let i = 0; i < W; i++) seg[i] = buf.readInt16LE(dataOff + i * 2) * 0.5 * (1 - Math.cos((2 * Math.PI * i) / (W - 1)));
        let wSum = 0, pSum = 0, pAbove300 = 0;
        for (let k = 1; k < W >> 1; k++) {
          const f = (k * manifest.sampleRate) / W;
          const ang = (2 * Math.PI * k) / W;
          let re = 0, im = 0;
          for (let i = 0; i < W; i++) { re += seg[i] * Math.cos(ang * i); im += seg[i] * Math.sin(ang * i); }
          const pw = re * re + im * im;
          wSum += f * pw; pSum += pw;
          if (f >= 300) pAbove300 += pw;
        }
        const centroidHz = wSum / Math.max(1e-9, pSum);
        const above300Pct = (100 * pAbove300) / Math.max(1e-9, pSum);
        assert.ok(centroidHz >= 450, `${hiRel}: bright exhaust centroid ${centroidHz.toFixed(1)} Hz >= 450 Hz`);
        assert.ok(above300Pct >= 40, `${hiRel}: energy >=300 Hz ${above300Pct.toFixed(1)}% >= 40%`);
      }
    }
  }
}

// Headless/muted audio engine onEvents safety check + real sim contact/interlock event shape
{
  const engine = createAudioEngine();
  assert.equal(typeof engine.onEvents, 'function', 'createAudioEngine exposes onEvents');
  engine.onEvents([], { cars: [] });
  engine.onEvents([
    { type: 'contact', id: 0, sev: 0.8 },
    { type: 'wall', id: 0, imp: 1.2 },
    { type: 'partBreak', id: 0 },
  ], { cars: [{ id: 0, x: 0, y: 0, z: 0 }] });

  let panners = 0, oscs = 0, bufs = 0;
  const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => ({ connect() {}, disconnect() {}, gain: param(), frequency: param(), Q: param(), start() {}, stop() {}, setPosition() {} });
  const mockCtx = {
    state: 'running',
    currentTime: 1.0,
    createPanner: () => { panners++; return node(); },
    createGain: () => node(),
    createBiquadFilter: () => node(),
    createOscillator: () => { oscs++; return node(); },
    createBufferSource: () => { bufs++; return node(); },
  };
  const revHits = { concrete: 0, forest: 0, open: 0 };
  const revBus = k => ({ conv: { connect() {}, _k: k } });
  const nodeWithTrack = () => {
    const n = node();
    n.connect = dest => { if (dest?._k) revHits[dest._k]++; };
    return n;
  };
  const mockCtx2 = { ...mockCtx, createGain: () => nodeWithTrack() };
  const sfx = createEventSfx(() => ({
    enabled: true,
    ctx: mockCtx2,
    masterGain: node(),
    noiseBuf: {},
    revBuses: { concrete: revBus('concrete'), forest: revBus('forest'), open: revBus('open') },
    world: worlds.monza,
    mic: { x: 0, y: 0, z: 5, fx: 1, fy: 0, fz: 0, rx: 0, ry: 1, rz: 0, ux: 0, uy: 0, uz: 1 },
  }));
  const carA = { id: 0, x: 5, y: 0, z: 0, s: 10, d: 0 };
  const carB = { id: 1, x: 8, y: 0, z: 0, s: 13, d: 0 };
  sfx.onEvents([
    { type: 'contact', a: carA, b: carB, sev: 0.8, tier: 'shunt' },
    { type: 'interlock', a: carA, b: carB, s: 10, d: 0 },
  ], { cars: [carA, carB] });
  assert.equal(panners, 2, 'contact and interlock events with a/b car refs must both spawn spatial SFX');
  assert.ok(oscs >= 1 && bufs >= 2, 'contact clack/thud and interlock snap sources must be created');
  assert.ok(revHits.forest > 0 || revHits.open > 0, 'event SFX must route to non-concrete venue reverb buses too');
}

// Retired / towed car drivetrain must stay off (running=0, rpm->0) even when towed at > 1.5 m/s
{
  const dt = createDrivetrain('f2', 80);
  dt.rpm = 7500;
  dt.load = 0.9;
  dt.pop = 0.8;
  dt.limiter = 1;
  const towedCar = { out: true, rec: 'towed', v: 16, vLon: 16, in: { thr: 1, brk: 0, str: 0 } };
  for (let i = 0; i < 120; i++) {
    stepDrivetrain(dt, towedCar, 0.05, { gridRev: 0.8 });
    assert.equal(dt.running, 0, 'retired/towed car must have running === 0 regardless of speed');
    assert.equal(dt.load, 0, 'retired/towed car must have zero engine load');
    assert.equal(dt.limiter, 0, 'retired/towed car must never trigger rev limiter');
    assert.equal(dt.pop, 0, 'retired/towed car must never emit exhaust pops');
    assert.equal(dt.firingHz, 0, 'retired/towed car must have zero firingHz');
  }
  assert.equal(dt.rpm, 0, `retired/towed car RPM must decay to 0, got ${dt.rpm}`);
}

// Heavy diesel tow truck profile: low-RPM range and towing load strain response
{
  const p = ENGINE_PROFILES.tow_diesel;
  assert.ok(p && p.diesel, 'ENGINE_PROFILES.tow_diesel must exist');
  assert.ok(p.idleRpm < 1000 && p.redlineRpm <= 3200, 'diesel tow profile must use low RPM range');
  const dtFree = createDrivetrain('tow_diesel', 32);
  const dtTowing = createDrivetrain('tow_diesel', 32);
  for (let i = 0; i < 40; i++) {
    stepDrivetrain(dtFree, { v: 12, vLon: 12, in: { thr: 0.35, brk: 0 }, towLoad: 0 }, 0.05);
    stepDrivetrain(dtTowing, { v: 12, vLon: 12, in: { thr: 0.35, brk: 0 }, towLoad: 0.85 }, 0.05);
  }
  assert.equal(dtTowing.running, 1, 'active tow truck diesel engine must run');
  assert.ok(dtTowing.rpm >= p.idleRpm * 0.75 && dtTowing.rpm <= p.redlineRpm * 1.03, 'diesel RPM in range');
  assert.ok(dtTowing.firingHz < 160, `diesel firingHz should stay low, got ${dtTowing.firingHz}`);
  assert.ok(dtTowing.load > dtFree.load + 0.2, `towing strain must raise diesel load (${dtTowing.load} vs ${dtFree.load})`);
}

// Lazy per-family WAV bank decoding: only active tier family decodes until tier changes
{
  const prevWin = globalThis.window;
  const prevBanks = globalThis.__REDLINE_ENGINE_BANKS__;
  const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} });
  const node = () => ({
    connect() {}, disconnect() {}, start() {}, stop() {},
    setPosition() {}, setOrientation() {},
    gain: param(), frequency: param(), Q: param(), playbackRate: param(), delayTime: param(),
    threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(),
  });
  let decodedCount = 0;
  const fetchedRels = [];
  class MockAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 1.0;
      this.sampleRate = 24000;
      this.destination = node();
      this.listener = node();
    }
    createGain() { return node(); }
    createDynamicsCompressor() { return node(); }
    createConvolver() { return node(); }
    createBiquadFilter() { return node(); }
    createOscillator() { return node(); }
    createDelay() { return node(); }
    createPanner() { return node(); }
    createBuffer(_ch, len, sr) { return { length: len, duration: len / sr, getChannelData: () => new Float32Array(len) }; }
    createBufferSource() { return node(); }
    createWaveShaper() { return { curve: null, oversample: 'none', connect() {}, disconnect() {} }; }
    async decodeAudioData() { decodedCount++; return { duration: 0.2 }; }
  }
  globalThis.window = { AudioContext: MockAudioContext, location: { hash: '' } };
  globalThis.__REDLINE_ENGINE_BANKS__ = {
    manifest: {
      families: {
        kart: { tiers: ['kart'], zones: [{ rpm: 2400, off: 'kart/off.wav', on: 'kart/on.wav' }] },
        gp_f1: { tiers: ['gp', 'indy'], zones: [{ rpm: 6000, off: 'gp_f1/off.wav', on: 'gp_f1/on.wav' }] },
      },
    },
    async getWavBuffer(rel) {
      fetchedRels.push(rel);
      return new ArrayBuffer(16);
    },
  };
  try {
    const engine = createAudioEngine();
    engine.setTrack(TRACKS.southgarda, geo(TRACKS.southgarda));
    await engine.setEnabled(true);
    assert.equal(fetchedRels.length, 0, 'setEnabled before first update must not eagerly decode all engine families');

    const R = { cars: [{ id: 0, x: 0, y: 0, z: 0, v: 20, vLon: 20, in: { thr: 0.5, brk: 0 } }], trucks: [] };
    engine.update(R, { id: 'kart', vmax: 80 }, null, 'racing', 0, 1, 0.016);
    await new Promise(r => setTimeout(r, 15));
    assert.deepEqual(fetchedRels, ['kart/off.wav', 'kart/on.wav'], 'only active kart WAVs should load initially');
    assert.equal(decodedCount, 2, 'only 2 WAVs decoded for kart');
    assert.deepEqual(engine.getDebugState().loadedBanks, ['kart']);

    engine.update(R, { id: 'gp', vmax: 320 }, null, 'racing', 0, 1, 0.016);
    await new Promise(r => setTimeout(r, 15));
    assert.ok(fetchedRels.includes('gp_f1/off.wav') && fetchedRels.includes('gp_f1/on.wav'), 'switching tier must lazily decode gp_f1');
    assert.deepEqual(engine.getDebugState().loadedBanks, ['kart', 'gp', 'indy']);
  } finally {
    globalThis.window = prevWin;
    globalThis.__REDLINE_ENGINE_BANKS__ = prevBanks;
  }
}

// Soft limiter & crunch waveshaper curves
{
  const lim = createSoftLimiterCurve(1024);
  assert.equal(lim.length, 1024);
  for (let i = 0; i < lim.length; i++) {
    assert.ok(lim[i] >= -1.0 && lim[i] <= 1.0, 'soft limiter curve must stay within [-1, 1]');
  }
  assert.ok(Math.abs(lim[512]) < 0.01, 'soft limiter curve passes 0 near 0');
  const cr = createCrunchCurve(512, 4.5);
  assert.equal(cr.length, 512);
  assert.ok(cr[511] > 0.9 && cr[0] < -0.9, 'crunch curve saturates near full scale');
}

// Tire mix balance: minor slip -> subtle scrub & zero squeal; heavy slide/lockup -> capped squeal <= 0.11
{
  const idle = computeTireMix(0.1, 0, 0, false, false);
  assert.equal(idle.scrubGain, 0);
  assert.equal(idle.squealGain, 0);

  const minor = computeTireMix(0.55, 0, 35, false, false);
  assert.ok(minor.scrubGain > 0 && minor.scrubGain <= 0.05, `minor slip scrub (${minor.scrubGain}) must be subtle`);
  assert.equal(minor.squealGain, 0, 'minor slip must not trigger high-pitched squeal');

  const heavy = computeTireMix(1.15, 1, 65, false, false);
  assert.ok(heavy.squealGain > 0.04 && heavy.squealGain <= 0.11, `heavy slide/lockup squeal (${heavy.squealGain}) must be capped <= 0.11`);
  assert.ok(heavy.scrubGain <= 0.11, 'scrub gain capped <= 0.11');
}

// Gearbox whine: speed-proportional frequency, accel vs decel modulation, shift-cut dip, and shiftCount tracking
{
  const dt = createDrivetrain('gt3', 75);
  const restWhine = computeGearboxWhine(dt, 0);
  assert.equal(restWhine.gain, 0, 'no gearbox whine at rest');

  dt.running = 1;
  dt.gear = 2;
  dt.load = 0.95;
  const lowSpeed = computeGearboxWhine(dt, 20);
  const highSpeed = computeGearboxWhine(dt, 60);
  assert.ok(highSpeed.freqHz > lowSpeed.freqHz * 1.5, 'gearbox whine frequency must rise with vehicle output speed');
  assert.ok(highSpeed.gain > 0 && highSpeed.gain <= 0.16, 'gearbox whine gain in range');

  dt.load = 0.02;
  const coast = computeGearboxWhine(dt, 60);
  assert.ok(coast.gain > 0 && coast.gain < highSpeed.gain, 'off-throttle coasting produces distinct, quieter whine');
  assert.ok(coast.freqHz < highSpeed.freqHz, 'coast flank pitch slightly lower than full load');

  dt.load = 0.95;
  dt.shiftCutT = 0.04;
  const cut = computeGearboxWhine(dt, 60);
  assert.ok(cut.gain < highSpeed.gain * 0.4, 'shift-cut must dip gearbox whine');

  const dtShift = createDrivetrain('f4', 60);
  for (let i = 0; i < 120; i++) {
    stepDrivetrain(dtShift, { vLon: (i / 80) * 60, in: { thr: 1, brk: 0 } }, 0.05);
  }
  assert.ok(dtShift.shiftCount > 0 && dtShift.lastShiftDir === 1, 'upshift must increment shiftCount');
}

// Impact classification, material differentiation, waveshaper crunch, cooldown & pileup voice cap
{
  const lowCar = classifyImpact({ type: 'rub', relV: 2.0 }, worlds.monza);
  assert.equal(lowCar.tier, 'low');
  assert.equal(lowCar.material, 'car');

  const medArmco = classifyImpact({ type: 'wall', material: 'armco', relV: 7.5, scrapeV: 12 }, worlds.monza);
  assert.equal(medArmco.tier, 'medium');
  assert.equal(medArmco.material, 'barrier_hard');

  const highTire = classifyImpact({ type: 'wall', material: 'tire', relV: 20, imp: 0.9 }, worlds.spa);
  assert.equal(highTire.tier, 'high');
  assert.equal(highTire.material, 'barrier_soft');

  const highCrash = classifyImpact({ type: 'contact', relV: 18, sev: 0.95 }, worlds.monza);
  assert.equal(highCrash.tier, 'high');
  assert.equal(highCrash.material, 'car');

  // Verify waveshaper + delayed debris bursts + voice cap on pileup
  let shapers = 0, panners = 0, bufs = 0;
  const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => ({ connect() {}, disconnect() {}, gain: param(), frequency: param(), Q: param(), start() {}, stop() {}, setPosition() {} });
  const mockCtx = {
    state: 'running',
    currentTime: 2.0,
    createPanner: () => { panners++; return node(); },
    createGain: () => node(),
    createBiquadFilter: () => node(),
    createOscillator: () => node(),
    createBufferSource: () => { bufs++; return node(); },
    createWaveShaper: () => { shapers++; return { curve: null, oversample: 'none', connect() {}, disconnect() {} }; },
  };
  const sfx = createEventSfx(() => ({
    enabled: true,
    ctx: mockCtx,
    masterGain: node(),
    impactsBus: node(),
    noiseBuf: {},
    revBuses: null,
    world: worlds.monza,
    mic: { x: 0, y: 0, z: 5, fx: 1, fy: 0, fz: 0, rx: 0, ry: 1, rz: 0, ux: 0, uy: 0, uz: 1 },
  }));
  const cars = Array.from({ length: 12 }, (_, id) => ({ id, x: id * 2, y: 0, z: 0 }));
  // Trigger a 12-car pileup in one tick; maxVoicesPerTick=3 caps per-tick burst, MAX_ACTIVE_VOICES=8 caps total
  const evs = cars.map(c => ({ type: 'contact', c, relV: 22, sev: 1.0, material: 'car' }));
  sfx.onEvents(evs, { cars });
  assert.equal(panners, 3, 'pileup tick capped to maxVoicesPerTick (3)');
  assert.ok(shapers >= 3, 'high-speed car crashes must use WaveShaperNode crunch');
  assert.ok(bufs >= 9, 'high-speed car crashes must spawn crunch + delayed debris bursts');

  // Per-car cooldown blocks immediate duplicate rub on same car
  mockCtx.currentTime = 2.02;
  sfx.onEvents([{ type: 'rub', c: cars[0], relV: 1.5, material: 'car' }], { cars });
  assert.equal(panners, 3, 'per-car cooldown blocks duplicate hit within 65ms');
}

// resolveCarWallCollision metadata
{
  const G = geo(TRACKS.monza);
  const c = { x: G.cx[0] + G.nx[0] * (G.wallPos[0] + 1.5), y: G.cy[0] + G.ny[0] * (G.wallPos[0] + 1.5), theta: 0, vx: G.nx[0] * 12, vy: G.ny[0] * 12, omega: 0, s: 0, d: G.wallPos[0] + 1.5 };
  const wRes = resolveCarWallCollision(c, 2.2, 0.95, 800, 1200, G, G.wall, false, { carKind: 'gt' });
  assert.ok(wRes.hit, 'wall collision detected');
  assert.equal(wRes.bKind, 'tire', 'road course outer barrier is tire');
  assert.ok(wRes.relVn > 5, `wall relVn (${wRes.relVn}) must be positive normal speed`);
  assert.ok(Number.isFinite(wRes.relVt), 'wall relVt must be finite');
}

// Fire audio mix: distance attenuation, intensity scaling, and silent shutoff
{
  const off = computeFireMix(0, 10, 1);
  assert.equal(off.active, false, 'zero fire intensity must be inactive');
  assert.equal(off.rumbleGain, 0);
  assert.equal(off.crackleGain, 0);

  const far = computeFireMix(0.9, 150, 1);
  assert.equal(far.active, false, 'fire beyond 140m must be silent');
  assert.equal(far.distAtten, 0);

  const near = computeFireMix(0.85, 8, 1);
  const mid = computeFireMix(0.85, 45, 1);
  const low = computeFireMix(0.25, 8, 1);
  assert.ok(near.active && mid.active, 'near and mid fires must be active');
  assert.ok(near.rumbleGain > mid.rumbleGain && near.crackleGain > mid.crackleGain, 'fire audio must attenuate with distance');
  assert.ok(near.rumbleGain > low.rumbleGain && near.rumbleHz > low.rumbleHz, 'higher fire intensity must raise rumble gain and cutoff');
}

console.log(`acoustics-test: PASS (18 tracks built in ${buildMs.toFixed(1)} ms, all invariants verified)`);

await audioBudget(true);
await audioBudget(false);
