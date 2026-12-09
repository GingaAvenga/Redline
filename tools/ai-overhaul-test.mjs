// Targeted unit & integration tests for the AI cornering momentum, traffic-following,
// overtaking, slipstream, and pack-racing stability overhaul.
import assert from 'node:assert/strict';
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { geo, lineAt, pathCurvature } from '../js/geometry.js';
import { newRace, grid, step } from '../js/sim.js';
import { planSpeed, pedals, think } from '../js/sim-ai.js';

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const baseSt = {
  pace: 1, grip: 1, top: 1, launch: 1, wear: 1, pit: 1, rel: 0, safe: 1,
  fuel: 1, ers: 1, p2p: 0, drs: 0, om: 0, hybrid: 0, draft: 1, craft: 0.7, noise: 0.005,
};
const mkDrv = () => ({
  arch: 'Balanced', skill: 0.8, braking: 0.8, aggression: 0.6,
  composure: 0.8, patience: 0.65, consistency: 0.82, lineBias: 0,
});

function makeTestRace(tierId, trackId, nAi = 3, seed = 42) {
  const rng = mulberry32(seed);
  const ai = Array.from({ length: nAi }, (_, i) => ({
    name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: baseSt, drv: mkDrv(),
  }));
  const R = newRace(
    TIER[tierId], TRACKS[trackId],
    { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st: baseSt, drv: mkDrv(), mode: 'normal' },
    ai, rng
  );
  grid(R, rng);
  R.state = 'racing';
  return { R, rng };
}

function findStraightS(G) {
  for (let i = 0; i < G.N; i++) {
    let ok = true;
    for (let k = 0; k < 18; k++) {
      if (G.cn[(i + k) % G.N] > 0.08) { ok = false; break; }
    }
    if (ok) return i * G.ds;
  }
  return 0;
}

// 1. Curvature computed from actual racing-line corridor + spatial rolling average (no raw centerline kinks)
{
  const { R } = makeTestRace('f2', 'monza', 1, 101);
  const G = R.G;
  const rawCenterK = new Float64Array(G.N);
  pathCurvature(G.cx, G.cy, null, rawCenterK);
  let maxRawDiff = 0, maxSmoothDiff = 0;
  for (let i = 0; i < G.N; i++) {
    const j = (i + 1) % G.N;
    maxRawDiff = Math.max(maxRawDiff, Math.abs(rawCenterK[j] - rawCenterK[i]));
    maxSmoothDiff = Math.max(maxSmoothDiff, Math.abs(R.kLocal[j] - R.kLocal[i]));
  }
  assert.ok(maxSmoothDiff < maxRawDiff * 0.75,
    `Smoothed racing-line curvature jump (${maxSmoothDiff.toFixed(5)}) must be much smoother than raw centerline (${maxRawDiff.toFixed(5)})`);
  console.log('1. Racing-line curvature & spatial rolling average: PASS');
}

// 2. Two-zone overspeed handling (1.00x-1.08x no brakes) + progressive braking (>1.08x) + brake hysteresis
{
  const { R, rng } = makeTestRace('f2', 'spa', 0, 202);
  const c = R.cars[0];
  const pace = { cn: 0.12, powerScale: 1, dragScale: 1, downforceScale: 1, muScale: 1 };
  const vd = 50.0;

  // Minor overspeed (1.025x) with low lateral slip -> no brakes, stays near flat
  c.v = vd * 1.025;
  c.vdPrev = vd; c.vdDropSmooth = 0; c.ayLat = 0;
  c._brakeCurveReq = false; c._trafficBrakeReq = false; c._trafficCoast = false;
  c.brkActive = false; c.brkHoldT = 0;
  c.alphaF = 0.03; c.frontSatSmooth = 0.45; c.rearSat = 0.45;
  pedals(R, c, vd, pace, rng);
  assert.equal(c.inCmd.brk, 0, `Minor overspeed (1.025x) must not apply brakes, got brk=${c.inCmd.brk}`);
  assert.ok(c.inCmd.thr > 0.75, `Minor overspeed with spare grip should stay near flat, got thr=${c.inCmd.thr}`);

  // Minor overspeed (1.06x) with higher lateral slip -> still no brakes, modulated/lifted throttle
  c.v = vd * 1.06;
  c.alphaF = 0.11; c.frontSatSmooth = 0.82;
  pedals(R, c, vd, pace, rng);
  assert.equal(c.inCmd.brk, 0, `Minor overspeed (1.06x) must not apply brakes, got brk=${c.inCmd.brk}`);
  assert.ok(c.inCmd.thr < 0.5, `Minor overspeed near grip limit should lift throttle, got thr=${c.inCmd.thr}`);

  // Major overspeed (>1.08x) -> progressive braking + hysteresis latch set
  c.v = vd * 1.12;
  pedals(R, c, vd, pace, rng);
  assert.ok(c.inCmd.brk > 0.1, `Major overspeed (1.12x) must apply progressive braking, got brk=${c.inCmd.brk}`);
  assert.equal(c.brkActive, true, 'Brake hysteresis latch should be active');
  assert.ok(c.brkHoldT > 0.05, `Brake hysteresis timer should be set, got ${c.brkHoldT}`);

  // Brief hysteresis holds braking for a tick when speed is still slightly above vd
  c.v = vd * 1.03;
  pedals(R, c, vd, pace, rng);
  assert.equal(c.brkActive, true, 'Brake hysteresis should hold during brief timer while still above vd');
  console.log('2. Two-zone overspeed handling & brake hysteresis: PASS');
}

// 3. Momentum-first overtaking: pick open passing lane BEFORE clamping speed, hold lane, suppress braking while clearing
{
  const { R, rng } = makeTestRace('f2', 'monza', 2, 303);
  const G = R.G;
  const s0 = findStraightS(G);
  const lim = G.hw - R.W * 0.72;
  const c = R.cars[0], lead = R.cars[1], far = R.cars[2];

  // Place lead car 14m ahead on centerline going slower; far car well out of the way
  c.p = 1.0 + s0 / G.L; c.s = s0; c.d = 0; c.v = 55; c.vFree = 65; c.intent = 'CLEAN_AIR'; c.intentT = 0;
  lead.p = 1.0 + ((s0 + 14) % G.L) / G.L; lead.s = (s0 + 14) % G.L; lead.d = 0; lead.v = 45;
  far.p = 1.0 + ((s0 + 250) % G.L) / G.L; far.s = (s0 + 250) % G.L; far.d = 0; far.v = 55;
  step(R, 0.01, rng); // sync positions

  const act = [c, lead, far];
  think(R, c, act, rng, lim);
  assert.ok(c.passSide !== 0 && c.passSideT >= 0.8,
    `Closing car with open track must commit to a passing lane with hysteresis, got passSide=${c.passSide}, passSideT=${c.passSideT}`);
  const planTgt = lineAt(G, c.s) + c.laneOffTgt;
  assert.ok(Math.abs(planTgt - lead.d) >= R.W * 1.2,
    `Committed passing lane (${planTgt.toFixed(2)}) must clear lead car (${lead.d.toFixed(2)})`);

  // Once steering clear into the open lane, planSpeed + pedals should suppress braking
  c.d = lead.d + c.passSide * (R.W * 0.55);
  const pace = { cn: 0, powerScale: 1, dragScale: 1, downforceScale: 1, muScale: 1 };
  const vd = planSpeed(R, c, act, pace, lim, rng);
  pedals(R, c, vd, pace, rng);
  assert.equal(c._trafficBrakeReq, false, 'Actively clearing into open lane must suppress traffic braking');
  assert.equal(c.inCmd.brk, 0, `Actively clearing car must not brake, got brk=${c.inCmd.brk}`);
  console.log('3. Momentum-first passing lane selection & projected corridor suppression: PASS');
}

// 4. Lift-and-coast when boxed in (no brake above critical TTC; brake below critical TTC)
{
  const { R, rng } = makeTestRace('f2', 'monza', 2, 404);
  const G = R.G;
  const s0 = findStraightS(G);
  const lim = G.hw - R.W * 0.72;
  const c = R.cars[0], b1 = R.cars[1], b2 = R.cars[2];

  // Box c in: b1 directly ahead at 15m (closing at 5 m/s -> TTC ~ 2.0s > 0.72s), b2 blocking adjacent lane
  c.p = 1.0 + s0 / G.L; c.s = s0; c.d = 0; c.v = 50; c.laneOffTgt = -lineAt(G, s0);
  b1.p = 1.0 + ((s0 + 15) % G.L) / G.L; b1.s = (s0 + 15) % G.L; b1.d = 0; b1.v = 45;
  b2.p = 1.0 + ((s0 + 14) % G.L) / G.L; b2.s = (s0 + 14) % G.L; b2.d = R.W * 1.4; b2.v = 45;
  step(R, 0.01, rng);
  c.laneOffTgt = -lineAt(G, c.s);
  const pace = { cn: 0, powerScale: 1, dragScale: 1, downforceScale: 1, muScale: 1 };
  const vdCoast = planSpeed(R, c, [c, b1, b2], pace, lim, rng);
  c.brkActive = false; c.brkHoldT = 0;
  pedals(R, c, vdCoast, pace, rng);
  assert.equal(c._trafficCoast, true, 'Boxed-in car above critical TTC should enter lift-and-coast');
  assert.equal(c._trafficBrakeReq, false, 'Boxed-in car above critical TTC should not trigger hard traffic braking');
  assert.equal(c.inCmd.brk, 0, `Lift-and-coast should not apply brakes, got brk=${c.inCmd.brk}`);

  // Now drop TTC below critical threshold (~0.4s) -> must trigger braking
  b1.p = c.p + (R.L + 4.0) / G.L; b1.s = (c.s + R.L + 4.0) % G.L; b1.v = 38;
  step(R, 0.01, rng);
  c.laneOffTgt = -lineAt(G, c.s);
  const vdCrit = planSpeed(R, c, [c, b1, b2], pace, lim, rng);
  pedals(R, c, vdCrit, pace, rng);
  assert.equal(c._trafficBrakeReq, true, 'Critical TTC (<0.72s) must trigger traffic braking');
  assert.ok(c.inCmd.brk > 0, `Critical TTC must apply brakes, got brk=${c.inCmd.brk}`);
  console.log('4. Lift-and-coast when boxed in & critical TTC braking: PASS');
}

// 5. Slipstream wake cone (2m-22m longitudinal, ~1.4W lateral taper) & class scaling (GP > Kart)
{
  const gpRun = makeTestRace('gp', 'monza', 1, 505);
  const kartRun = makeTestRace('kart', 'newcastle', 1, 506);

  const measureDragMult = (R, rng, distBehind, latOffsetW) => {
    const G = R.G;
    const s0 = findStraightS(G);
    const c = R.cars[0], lead = R.cars[1];
    c.p = 1.0 + s0 / G.L; c.s = s0; c.d = 0; c.v = R.k * 0.7; c.draftT = 0;
    lead.p = 1.0 + ((s0 + R.L + distBehind) % G.L) / G.L;
    lead.s = (s0 + R.L + distBehind) % G.L;
    lead.d = latOffsetW * R.W; lead.v = R.k * 0.7;
    step(R, 0.02, rng);
    return c.dragMultiplier;
  };

  const gpClose = measureDragMult(gpRun.R, gpRun.rng, 4.0, 0);
  const gpFar = measureDragMult(gpRun.R, gpRun.rng, 16.0, 0);
  const gpWide = measureDragMult(gpRun.R, gpRun.rng, 4.0, 1.8);
  const kartClose = measureDragMult(kartRun.R, kartRun.rng, 4.0, 0);

  assert.ok(gpClose < 0.85, `GP close slipstream should strongly reduce dragMultiplier, got ${gpClose.toFixed(3)}`);
  assert.ok(gpFar > gpClose && gpFar < 0.99, `GP slipstream must smoothly taper with distance (close=${gpClose.toFixed(3)}, far=${gpFar.toFixed(3)})`);
  assert.ok(gpWide >= 0.99, `Outside wake cone laterally must have no slipstream, got ${gpWide.toFixed(3)}`);
  assert.ok(kartClose < 0.99 && kartClose > gpClose,
    `Kart slipstream (${kartClose.toFixed(3)}) must be subtler than GP (${gpClose.toFixed(3)})`);
  console.log(`5. Slipstream wake cone & class scaling (GP=${gpClose.toFixed(3)}, GP@16m=${gpFar.toFixed(3)}, Kart=${kartClose.toFixed(3)}): PASS`);
}

// 6. Side-by-side racing room, accordion damping, and rate-limited lateral transitions
{
  const { R, rng } = makeTestRace('f2', 'monza', 2, 606);
  const G = R.G;
  const s0 = findStraightS(G);
  const lim = G.hw - R.W * 0.72;
  const c = R.cars[0], sideCar = R.cars[1];

  // Side-by-side overlap: both cars constrained to their own halves with clean buffer
  c.p = 1.0 + s0 / G.L; c.s = s0; c.d = -1.2; c.v = 55;
  sideCar.p = 1.0 + ((s0 + 0.5) % G.L) / G.L; sideCar.s = (s0 + 0.5) % G.L; sideCar.d = 1.6; sideCar.v = 55;
  step(R, 0.01, rng);
  think(R, c, [c, sideCar], rng, lim);
  think(R, sideCar, [c, sideCar], rng, lim);
  assert.equal(c.intent, 'SIDE_BY_SIDE', 'Overlapped car must enter SIDE_BY_SIDE');
  assert.equal(sideCar.intent, 'SIDE_BY_SIDE', 'Partner car must enter SIDE_BY_SIDE');
  const tgtC = lineAt(G, c.s) + c.laneOffTgt;
  const tgtS = lineAt(G, sideCar.s) + sideCar.laneOffTgt;
  assert.ok(tgtS - tgtC >= R.W * 1.3, `Side-by-side targets must leave clean room (sep=${(tgtS - tgtC).toFixed(2)}m)`);

  // Rate-limited lateral transitions: large sudden laneOffTgt change does not snap laneOff in one 0.01s substep
  c.intent = 'PEEKING';
  c.laneOff = 0; c.laneSlope = 0; c.laneOffTgt = 3.5;
  const beforeOff = c.laneOff;
  step(R, 0.05, rng);
  const moved = Math.abs(c.laneOff - beforeOff);
  assert.ok(moved > 0.005 && moved < 0.65, `Lateral transition must glide smoothly without snapping, moved ${moved.toFixed(3)}m in 50ms`);
  console.log('6. Side-by-side racing room & rate-limited lateral transitions: PASS');
}

// 7. Mid-apex brake ban: inside corner, moderate overspeed uses throttle/coast only;
// only way-over-speed (>1.18x) or projected track-edge departure (<0) allows braking
{
  const { R, rng } = makeTestRace('kart', 'newcastle', 0, 707);
  const c = R.cars[0];
  const pace = { cn: 0.85, powerScale: 1, dragScale: 1, downforceScale: 1, muScale: 1 };
  const vd = 13.0;
  c._brakeCurveReq = false; c._trafficBrakeReq = false; c._trafficCoast = false;
  c._inCorner = true; c._vdHard = vd; c._backLift = false;
  c.brkActive = false; c.brkHoldT = 0;
  c.alphaF = 0.09; c.frontSatSmooth = 0.84; c.rearSat = 0.82;

  // 1.12x targetSpeed safely on track -> NO brakes, coast/modulated throttle (<= 0.80)
  c.v = vd * 1.12;
  c._projEdgeDist = 1.2;
  pedals(R, c, vd, pace, rng);
  assert.equal(c.inCmd.brk, 0, `Mid-apex 1.12x overspeed on track must NOT brake, got brk=${c.inCmd.brk}`);
  assert.ok(c.inCmd.thr <= 0.80, `Mid-apex overspeed should coast/modulate throttle, got thr=${c.inCmd.thr}`);

  // 1.20x targetSpeed (>1.18x) -> braking allowed
  c.v = vd * 1.20;
  pedals(R, c, vd, pace, rng);
  assert.ok(c.inCmd.brk > 0, `Way over speed (>1.18x) mid-corner must allow braking, got brk=${c.inCmd.brk}`);

  // Reset and test projected track-edge departure (<0) at 1.06x -> braking allowed
  c.brkActive = false; c.brkHoldT = 0;
  c.v = vd * 1.06;
  c._projEdgeDist = -0.2;
  pedals(R, c, vd, pace, rng);
  assert.ok(c.inCmd.brk > 0, `Projected off-track departure (<0) must allow braking, got brk=${c.inCmd.brk}`);
  console.log('7. Mid-apex brake ban & edge-departure safety gate: PASS');
}

// 8. Nose-to-tail relative-velocity following (kart):
//    - closingSpeed <= 0 at ~1.0L clear gap -> 0% brake, 100% throttle (no brick-wall lift)
//    - slow closing in traffic -> coast/throttle-only gap management (0% brake)
//    - high closing speed where coasting cannot prevent rear-end within 0.45s -> brakes fire
{
  const { R, rng } = makeTestRace('kart', 'newcastle', 2, 808);
  const G = R.G;
  const s0 = findStraightS(G);
  const lim = G.hw - R.W * 0.72;
  const c = R.cars[0], lead = R.cars[1], blocker = R.cars[2];
  const pace = { cn: 0, powerScale: 1, dragScale: 1, downforceScale: 1, muScale: 1 };

  // A: 1.0L bumper-to-bumper (bg = 2.0 * R.L), same speed (closingSpeed = 0)
  c.p = 1.0 + s0 / G.L; c.s = s0; c.d = 0; c.v = 24; c.laneOffTgt = -lineAt(G, s0);
  lead.p = 1.0 + ((s0 + R.L * 2.0) % G.L) / G.L; lead.s = (s0 + R.L * 2.0) % G.L; lead.d = 0; lead.v = 24;
  blocker.p = 1.0 + ((s0 + R.L * 1.9) % G.L) / G.L; blocker.s = (s0 + R.L * 1.9) % G.L; blocker.d = R.W * 1.3; blocker.v = 24;
  step(R, 0.01, rng);
  c.laneOffTgt = -lineAt(G, c.s);
  c.brkActive = false; c.brkHoldT = 0;
  const vdMatch = planSpeed(R, c, [c, lead, blocker], pace, lim, rng);
  pedals(R, c, vdMatch, pace, rng);
  assert.equal(c._trafficBrakeReq, false, 'Must not traffic-brake when closingSpeed <= 0 at 1.0L');
  assert.equal(c._trafficCoast, false, 'Must not coast/lift when closingSpeed <= 0 at 1.0L');
  assert.equal(c.inCmd.brk, 0, `Must not apply brakes at 1.0L when closingSpeed <= 0, got brk=${c.inCmd.brk}`);
  assert.equal(c.inCmd.thr, 1.0, `Must keep 100% throttle nose-to-tail when closingSpeed <= 0, got thr=${c.inCmd.thr}`);

  // B: Slowly closing (dv = 1.5 m/s) at 1.2L clear gap -> coast/throttle-only, 0% brake
  lead.p = c.p + (R.L * 2.2) / G.L; lead.s = (c.s + R.L * 2.2) % G.L; lead.v = c.v - 1.5;
  step(R, 0.01, rng);
  c.laneOffTgt = -lineAt(G, c.s);
  const vdSlow = planSpeed(R, c, [c, lead, blocker], pace, lim, rng);
  pedals(R, c, vdSlow, pace, rng);
  assert.equal(c._trafficCoast, true, 'Slow closing in boxed traffic should engage coast/throttle management');
  assert.equal(c._trafficBrakeReq, false, 'Slow closing must not trigger emergency traffic braking');
  assert.equal(c.inCmd.brk, 0, `Slow closing must not brake, got brk=${c.inCmd.brk}`);

  // C: High closing speed (dv = 9 m/s) at 1.0L clear gap -> coasting cannot save within 0.45s -> brake
  lead.p = c.p + (R.L * 2.0) / G.L; lead.s = (c.s + R.L * 2.0) % G.L; lead.v = c.v - 9.0;
  step(R, 0.01, rng);
  c.laneOffTgt = -lineAt(G, c.s);
  const vdFast = planSpeed(R, c, [c, lead, blocker], pace, lim, rng);
  pedals(R, c, vdFast, pace, rng);
  assert.equal(c._trafficBrakeReq, true, 'High closing speed within 0.45s coast window must trigger traffic brake');
  assert.ok(c.inCmd.brk > 0, `High closing speed must apply brakes, got brk=${c.inCmd.brk}`);
  console.log('8. Nose-to-tail relative-velocity following & coast-first gap management: PASS');
}

// 9. Kart Newcastle race integration audit: low mid-apex braking, 0 DNFs, fast lap pace
{
  const { R, rng } = makeTestRace('kart', 'newcastle', 9, 909);
  const G = R.G;
  let apexTicks = 0, apexBrkTicks = 0;
  for (let k = 0; k < 2400 && R.state === 'racing'; k++) {
    step(R, 0.05, rng);
    if (R.t < 4.0) continue;
    for (const c of R.cars) {
      if (c.out || c.done || c.pitState !== 'none') continue;
      const cn = G.cn[c.segIdx] || 0;
      const kHere = R.kLocal[c.segIdx] || 0;
      const kNext = R.kLocal[(c.segIdx + 3) % G.N] || 0;
      if (cn > 0.25 && kHere >= kNext * 0.90) {
        apexTicks++;
        if (c.inCmd.brk > 0.01) apexBrkTicks++;
      }
    }
  }
  const apexBrkPct = (apexBrkTicks / Math.max(1, apexTicks)) * 100;
  const dnfs = R.cars.filter(c => c.out).length;
  const bestLap = Math.min(...R.cars.map(c => c.best || 999));
  assert.ok(apexBrkPct < 6.0, `Kart Newcastle mid-apex braking rate (${apexBrkPct.toFixed(2)}%) must stay < 6.0%`);
  assert.equal(dnfs, 0, `Kart Newcastle must have 0 DNFs, got ${dnfs}`);
  assert.ok(bestLap < 88.5, `Kart Newcastle best lap (${bestLap.toFixed(2)}s) must reflect committed corner speed (< 88.5s)`);
  console.log(`9. Kart Newcastle race audit (apexBrk=${apexBrkPct.toFixed(2)}%, bestLap=${bestLap.toFixed(2)}s, dnfs=${dnfs}): PASS`);
}

console.log('\nai-overhaul-test: all 9 overhaul suites passed!');
