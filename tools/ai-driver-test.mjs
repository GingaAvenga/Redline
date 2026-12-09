// Multi-track AI driver benchmark & regression test:
// Verifies track-agnostic apex accuracy, Ascari chicane commitment on Monza (F2),
// tight street/hairpin handling (Monaco), high-speed circuit handling (Spa),
// and lap-over-lap online corner adaptation without per-track hardcoding.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { geo } from '../js/geometry.js';
import { newRace, grid, step } from '../js/sim.js';
import { updateCornerAdapt } from '../js/sim-ai.js';

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function detectCorners(G, kMin = 0.0055) {
  const corners = [];
  let inC = false, peakI = 0, peakK = 0;
  for (let i = 0; i < G.N; i++) {
    if (G.ks[i] > kMin) {
      if (!inC) { inC = true; peakI = i; peakK = G.ks[i]; }
      else if (G.ks[i] > peakK) { peakI = i; peakK = G.ks[i]; }
    } else if (inC) {
      corners.push({ i: peakI, s: peakI * G.ds, k: peakK, sign: Math.sign(G.signedK[peakI]), apexD: G.line[peakI] });
      inC = false;
    }
  }
  return corners;
}

function runTrackBenchmark(trackId, tierId = 'f2', lapsTarget = 3, seed = 101) {
  const rng = mulberry32(seed);
  const tier = TIER[tierId];
  const track = TRACKS[trackId];
  const G = geo(track);
  const corners = detectCorners(G);
  const st = { pace: 1, grip: 1, top: 1, wear: 1, pit: 1, rel: 0, safe: 1, fuel: 1, ers: 1, p2p: 0, craft: 0.65, noise: 0.008 };
  const mkDrv = () => ({ arch: 'Balanced', skill: 0.78, braking: 0.78, aggression: 0.58, composure: 0.76, patience: 0.68, consistency: 0.80, lineBias: 0 });
  const ai = Array.from({ length: 3 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st, drv: mkDrv() }));
  const R = newRace(tier, track, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: mkDrv(), mode: 'normal' }, ai, rng);
  R.laps = lapsTarget + 1;
  grid(R, rng);
  R.state = 'racing';

  const c0 = R.cars[0];
  const perLapMiss = Array.from({ length: lapsTarget }, () => []);
  const cornerObs = corners.map(() => []);
  let prevI = c0.segIdx;
  let offSteps = 0, locks = 0;

  for (let k = 0; k < 56000 && c0.laps < lapsTarget; k++) {
    const evs = step(R, 0.01, rng);
    for (const e of evs) if (e.type === 'lockup' && e.c === c0) locks++;
    if (c0.offTrack) offSteps++;
    if (c0.segIdx !== prevI) {
      for (let ci = 0; ci < corners.length; ci++) {
        const cn = corners[ci];
        if (c0.segIdx === cn.i) {
          const miss = (c0.d - cn.apexD) * (-cn.sign); // positive = washed wide outside apex
          const lapIdx = Math.min(lapsTarget - 1, c0.laps);
          perLapMiss[lapIdx].push(Math.max(0, miss));
          cornerObs[ci].push({ lap: c0.laps + 1, miss, absMiss: Math.abs(miss), v: c0.v });
        }
      }
      prevI = c0.segIdx;
    }
  }

  const avg = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const lapWideMiss = perLapMiss.map(avg);
  const adaptedBins = Array.from(c0.adaptV).filter(v => Math.abs(v - 1.0) > 1e-4).length;
  return {
    trackId,
    laps: c0.laps,
    bestLap: c0.best,
    lastLap: c0.lastLap,
    offSteps,
    locks,
    lapWideMiss,
    adaptedBins,
    corners,
    cornerObs,
    c0,
  };
}

// 1. Verify no per-track hardcoding in js/sim-ai.js
{
  const src = fs.readFileSync(new URL('../js/sim-ai.js', import.meta.url), 'utf8');
  assert.ok(!/\b(monza|monaco|spa|silverstone|ascari|parabolica)\b/i.test(src), 'js/sim-ai.js must not contain per-track hardcoding');
  assert.ok(!/R\.track\s*===|track\.id\s*===/i.test(src), 'js/sim-ai.js must not branch on track IDs');
  console.log('1. Track-agnostic invariant (no per-track hardcoding in js/sim-ai.js): PASS');
}

// 2. Monza (F2 / formula) — Ascari chicane commitment & lap-over-lap adaptation
{
  const res = runTrackBenchmark('monza', 'f2', 3, 101);
  assert.equal(res.laps, 3, `Monza F2 car must complete 3 clean laps, got ${res.laps}`);
  assert.ok(res.bestLap > 70 && res.bestLap < 115, `Monza F2 lap pace must stay realistic, got ${res.bestLap?.toFixed(2)}s`);
  assert.ok(res.offSteps < 60, `Monza F2 off-track steps should stay low (< 60), got ${res.offSteps}`);
  assert.ok(res.adaptedBins >= 4, `Online adaptation must refine corner bins across laps, got ${res.adaptedBins}`);
  // Ascari sequence sits at s ~ 3900..4200m (frac 0.67..0.73)
  const ascariCorners = res.corners
    .map((cn, ci) => ({ cn, obs: res.cornerObs[ci] }))
    .filter(x => x.cn.s >= 3900 && x.cn.s <= 4200);
  assert.ok(ascariCorners.length >= 2, `Expected >= 2 detected Ascari apexes, got ${ascariCorners.length}`);
  const ascariMaxWideLap3 = Math.max(...ascariCorners.map(x => {
    const last = x.obs[x.obs.length - 1];
    return last ? Math.max(0, last.miss) : 99;
  }));
  assert.ok(ascariMaxWideLap3 < 0.75, `Ascari apexes on Lap 3 must be clipped tightly (wide miss < 0.75m), got ${ascariMaxWideLap3.toFixed(2)}m`);
  assert.ok(res.lapWideMiss[2] <= res.lapWideMiss[0] + 0.08 && res.lapWideMiss[2] < 0.45,
    `Lap 3 wide apex miss (${res.lapWideMiss[2].toFixed(2)}m) should refine from Lap 1 (${res.lapWideMiss[0].toFixed(2)}m)`);
  console.log(`2. Monza F2 benchmark (best=${res.bestLap.toFixed(2)}s, wideMiss L1=${res.lapWideMiss[0].toFixed(2)}m -> L3=${res.lapWideMiss[2].toFixed(2)}m, ascariL3Wide=${ascariMaxWideLap3.toFixed(2)}m, offSteps=${res.offSteps}, adaptedBins=${res.adaptedBins}): PASS`);
}

// 3. Monaco (F2 / formula) — tight street / hairpin circuit
{
  const res = runTrackBenchmark('monaco', 'f2', 3, 202);
  assert.equal(res.laps, 3, `Monaco F2 car must complete 3 clean laps, got ${res.laps}`);
  assert.ok(res.lapWideMiss[2] < 0.85, `Monaco F2 Lap 3 average wide apex miss should stay < 0.85m, got ${res.lapWideMiss[2].toFixed(2)}m`);
  assert.ok(res.adaptedBins >= 4, `Monaco F2 must adapt corner bins, got ${res.adaptedBins}`);
  console.log(`3. Monaco F2 benchmark (best=${res.bestLap.toFixed(2)}s, wideMiss L1=${res.lapWideMiss[0].toFixed(2)}m -> L3=${res.lapWideMiss[2].toFixed(2)}m, adaptedBins=${res.adaptedBins}): PASS`);
}

// 4. Spa (F2 / formula) — high-speed flowing circuit
{
  const res = runTrackBenchmark('spa', 'f2', 3, 303);
  assert.equal(res.laps, 3, `Spa F2 car must complete 3 clean laps, got ${res.laps}`);
  assert.ok(res.offSteps < 20, `Spa F2 off-track steps should stay low (< 20), got ${res.offSteps}`);
  assert.ok(res.lapWideMiss[2] < 0.95, `Spa F2 Lap 3 average wide apex miss should stay < 0.95m, got ${res.lapWideMiss[2].toFixed(2)}m`);
  assert.ok(res.adaptedBins >= 4, `Spa F2 must adapt corner bins, got ${res.adaptedBins}`);
  console.log(`4. Spa F2 benchmark (best=${res.bestLap.toFixed(2)}s, wideMiss L1=${res.lapWideMiss[0].toFixed(2)}m -> L3=${res.lapWideMiss[2].toFixed(2)}m, offSteps=${res.offSteps}, adaptedBins=${res.adaptedBins}): PASS`);
}

// 5. Direct unit test of updateCornerAdapt: washout trims adaptV & shifts adaptD inside; clean spare-grip pushes adaptV up
{
  const rng = mulberry32(404);
  const st = { pace: 1, grip: 1, top: 1, wear: 1, pit: 1, rel: 1, safe: 1, fuel: 1, ers: 1, p2p: 0, craft: 0.6, noise: 0.01 };
  const drv = { arch: 'Balanced', skill: 0.85, braking: 0.85, aggression: 0.55, composure: 0.8, patience: 0.6, consistency: 0.85, lineBias: 0 };
  const R = newRace(TIER.f2, TRACKS.monza, { name: 'Me', num: 1, c1: '#f00', c2: '#fff', team: 'R', st, drv }, [], rng);
  const c = R.cars[0];
  c.v = 30; c.pitState = 'none'; c.recState = 'NORMAL'; c.intent = 'CLEAN_AIR'; c.aheadGap = 1e9;
  // Find a high-curvature segment
  let cornerI = 0;
  for (let i = 0; i < R.G.N; i++) if (R.G.cn[i] > 0.5 && Math.abs(R.G.signedK[i]) > 0.01) { cornerI = i; break; }
  const sCorner = cornerI * R.G.ds;
  const bin = Math.floor((sCorner / R.G.L) * c.adaptV.length) % c.adaptV.length;
  const tSign = Math.sign(R.G.signedK[cornerI]);

  // Simulate wide washout + lockup in this bin, then advance to next bin
  c.s = sCorner; c.segIdx = cornerI;
  c.d = R.G.line[cornerI] - tSign * 1.8; // 1.8m wide of apex
  c.frontSat = 0.98; c.wheelLock = [true, false, false, false]; c.offTrack = false;
  updateCornerAdapt(R, c);
  c.s = ((bin + 1.2) / c.adaptV.length) * R.G.L;
  c.segIdx = Math.floor(c.s / R.G.ds) % R.G.N;
  updateCornerAdapt(R, c);
  assert.ok(c.adaptV[bin] < 0.98, `Washout must trim adaptV[${bin}], got ${c.adaptV[bin]}`);
  assert.ok(c.adaptV[(bin - 1 + c.adaptV.length) % c.adaptV.length] < 0.99, 'Washout must also trim entry bin adaptV');
  assert.ok(Math.sign(c.adaptD[bin]) === tSign && Math.abs(c.adaptD[bin]) > 0.05, `Washout must bias adaptD toward inside (${tSign}), got ${c.adaptD[bin]}`);

  // Now simulate clean apex with spare grip on this bin (reset via low-speed/pit path)
  const vBefore = c.adaptV[bin];
  c.v = 0;
  updateCornerAdapt(R, c);
  c.v = 30;
  c.s = sCorner; c.segIdx = cornerI;
  c.d = R.corridorLine[cornerI];
  c.frontSat = 0.62; c.wheelLock = [false, false, false, false]; c.offTrack = false;
  updateCornerAdapt(R, c);
  c.s = ((bin + 1.2) / c.adaptV.length) * R.G.L;
  c.segIdx = Math.floor(c.s / R.G.ds) % R.G.N;
  updateCornerAdapt(R, c);
  assert.ok(c.adaptV[bin] > vBefore, `Clean spare-grip apex must nudge adaptV up (${vBefore} -> ${c.adaptV[bin]})`);
  console.log('5. Online corner adaptation unit check (washout trim + spare-grip push): PASS');
}

console.log('\nai-driver-test: all multi-track benchmarks passed!');
