import assert from 'node:assert/strict';
import { TIERS } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, step, deploySafetyCar, retire } from '../js/sim.js';
import { stepVehicle, buildSpec } from '../js/physics.js';
import { resolveCarCarCollision } from '../js/collisions.js';
import { geo, pose } from '../js/geometry.js';

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const baseSt = {
  pace: 1, grip: 1, top: 1, launch: 1, wear: 1, safe: 1, rel: 0,
  craft: 0.6, fuel: 1, ers: 1, p2p: 0, drs: 0, om: 0, hybrid: 0,
  draft: 1, stop: 2.5, twoTire: false, noise: 0.005,
};

// 1. All 18 tracks finite + complete
{
  const gpTier = TIERS.find(t => t.id === 'gp');
  const stockTier = TIERS.find(t => t.car === 'stock') || gpTier;
  const kartTier = TIERS.find(t => t.id === 'kart');
  for (const track of Object.values(TRACKS)) {
    const tier = track.type === 'kart' ? kartTier : track.type === 'oval' ? stockTier : gpTier;
    const rng = mulberry32(101);
    const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
    const ai = Array.from({ length: 3 }, (_, i) => ({ name: 'A' + i, num: i + 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }));
    const R = newRace(tier, track, p, ai, rng);
    R.laps = 2;
    grid(R, rng);
    R.state = 'racing';
    for (let i = 0; i < 10000 && R.state === 'racing'; i++) {
      step(R, 0.05, rng);
      for (const c of R.cars) {
        assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.v) && Number.isFinite(c.p), `NaN on ${track.id}`);
        assert.ok(c.in.thr >= 0 && c.in.thr <= 1 && c.in.brk >= 0 && c.in.brk <= 1 && c.in.str >= -1 && c.in.str <= 1);
      }
    }
    assert.ok(R.cars.some(c => c.done), `No car finished on ${track.id}`);
  }
  console.log('1. All 18 tracks finite + complete: PASS');
}

// 2. Forced spin/wall 3-point turn recovery (in.rev === true)
{
  const tier = TIERS.find(t => t.id === 'gp');
  const track = TRACKS.monza;
  const rng = mulberry32(202);
  const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const R = newRace(tier, track, p, [], rng);
  grid(R, rng);
  R.state = 'racing';
  const c = R.cars[0];
  const wLocal = R.G.wallPos ? R.G.wallPos[Math.floor(c.s / R.G.ds) % R.G.N] : R.wall;
  c.p = 0.25; c.s = 0.25 * R.G.L; c.d = wLocal * 0.92; c.v = 0.5;
  c.yaw = 2.2; // facing backwards near wall
  step(R, 0.01, rng); // trigger syncIfTeleported
  let sawRev = false;
  for (let i = 0; i < 400; i++) {
    step(R, 0.05, rng);
    if (c.in.rev === true) sawRev = true;
  }
  assert.ok(sawRev, 'Expected 3-point turn recovery to engage in.rev === true');
  console.log('2. Forced spin/wall 3-point turn recovery (in.rev === true): PASS');
}

// 3. Gravel vs grass deceleration
{
  const spec = buildSpec(TIERS.find(t => t.id === 'gp'));
  const cGravel = { x: 0, y: 0, theta: 0, vx: 40, vy: 0, omega: 0, in: { thr: 0, brk: 0, str: 0, rev: false } };
  const cGrass = { x: 0, y: 0, theta: 0, vx: 40, vy: 0, omega: 0, in: { thr: 0, brk: 0, str: 0, rev: false } };
  for (let i = 0; i < 100; i++) {
    stepVehicle(cGravel, spec, 0.01, { surface: 'gravel' });
    stepVehicle(cGrass, spec, 0.01, { surface: 'grass' });
  }
  assert.ok(cGravel.v < cGrass.v, `Expected gravel (${cGravel.v.toFixed(2)}) to decelerate faster than grass (${cGrass.v.toFixed(2)})`);
  console.log('3. Gravel vs grass deceleration: PASS');
}

// 4. Rear-quarter collision spin torque
{
  const spec = buildSpec(TIERS.find(t => t.id === 'gp'));
  const a = { x: 0, y: 0, theta: 0, vx: 30, vy: 0, omega: 0 };
  const b = { x: -3.8, y: 0.7, theta: 0, vx: 45, vy: 0, omega: 0 };
  const res = resolveCarCarCollision(a, b, 2.4, 0.9, spec.mass, spec.Iz, spec.mass, spec.Iz);
  assert.ok(res && res.hit, 'Expected rear-quarter collision');
  assert.ok(Math.abs(a.omega) > 0.1, `Expected spin torque on hit car, got omega=${a.omega}`);
  console.log('4. Rear-quarter collision spin torque: PASS');
}

// 5. Physical pit stop lifecycle (entry -> lane -> box -> exit -> none)
{
  const tier = TIERS.find(t => t.id === 'gp');
  const track = TRACKS.monza;
  const rng = mulberry32(505);
  const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const R = newRace(tier, track, p, [], rng);
  grid(R, rng);
  R.state = 'racing';
  const c = R.cars[0];
  const G = R.G;
  const entryS = (((G.pit.entryStartS + 5) % G.L) + G.L) % G.L;
  c.p = 1 + entryS / G.L;
  c.s = entryS;
  c.d = G.pit.side * G.hw * 0.72;
  c.v = 30;
  c.pitReq = true;
  const seen = new Set();
  for (let i = 0; i < 1200; i++) {
    step(R, 0.05, rng);
    seen.add(c.pitState);
    if (seen.has('exit') && c.pitState === 'none') break;
  }
  for (const st of ['entry', 'lane', 'box', 'exit', 'none']) {
    assert.ok(seen.has(st), `Missing pitState '${st}' in lifecycle: ${[...seen]}`);
  }
  console.log('5. Physical pit stop lifecycle (entry -> lane -> box -> exit -> none): PASS');
}

// 6. Sideways car in the pit lane still reaches its box and exits
{
  const tier = TIERS.find(t => t.id === 'gt3');
  const track = TRACKS.spa;
  const rng = mulberry32(606);
  const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const R = newRace(tier, track, p, [], rng);
  grid(R, rng);
  R.state = 'racing';
  R.t = 10;
  const c = R.cars[0];
  c.id = 7;
  const G = R.G;
  const stallS = G.pit.stalls[c.id % 10];
  const sRel = stallS - 25;
  const s = ((sRel % G.L) + G.L) % G.L;
  const d = G.pit.laneD + G.pit.side * (G.pit.halfW - 0.7);
  c.p = 1 + s / G.L;
  c.s = s;
  c.d = d;
  c.yaw = G.pit.side * (Math.PI / 2);
  c.v = 0;
  c.pitState = 'lane';
  c.pitT = 4;
  c.pitDur = 4;
  let sawRecovering = false, sawBox = false;
  for (let i = 0; i < 1200; i++) {
    step(R, 0.05, rng);
    if (c.recState === 'RECOVERING') sawRecovering = true;
    if (c.pitState === 'box') sawBox = true;
    if (sawBox && c.pitState === 'none') break;
  }
  // A sideways car in the pit lane either drives itself straight or goes through RECOVERING; both are fine
  // as long as it reaches its box and leaves cleanly (no spin detection inside the pit lane).
  void sawRecovering;
  assert.ok(sawBox, 'Expected recovered pit-lane car to reach box');
  assert.equal(c.pitState, 'none', `Expected car to exit pit lane cleanly, got ${c.pitState}`);
  console.log('6. Sideways pit-lane car reaches box and exits: PASS');
}

// 7. Per-track DRS detection points & activation zones
{
  for (const t of Object.values(TRACKS)) {
    if (t.type === 'road' || t.type === 'street') {
      assert.ok(Array.isArray(t.drsZones) && t.drsZones.length >= 1, `${t.id} must define drsZones`);
      for (const z of t.drsZones) {
        assert.ok(z.detect >= 0 && z.detect < 1 && z.start >= 0 && z.start < 1 && z.end >= 0 && z.end < 1, `${t.id} invalid drsZone`);
      }
    }
  }
  const f2 = TIERS.find(t => t.id === 'f2');
  const rng = mulberry32(707);
  const R = newRace(f2, TRACKS.monza, { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt }, [{ name: 'A0', num: 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }], rng);
  grid(R, rng);
  R.state = 'racing';
  const G = R.G, z = TRACKS.monza.drsZones[1]; // { detect: 0.48, start: 0.53, end: 0.67 }
  const lead = R.cars[1], trail = R.cars[0];
  lead.p = 1 + z.detect + 0.005; lead.s = (lead.p % 1) * G.L; lead.v = 65;
  trail.p = 1 + z.detect - 0.002; trail.s = (trail.p % 1) * G.L; trail.v = 65; // ~0.6s behind
  let armed = false, activeInZone = false;
  for (let i = 0; i < 500; i++) {
    step(R, 0.05, rng);
    if (trail.drsOn) armed = true;
    if (trail.boost === 'DRS') activeInZone = true;
    if ((trail.s / G.L) > z.end + 0.02) break;
  }
  assert.ok(armed, 'Expected trailing car within 1s at detection point to arm DRS');
  assert.ok(activeInZone, 'Expected DRS boost to activate inside DRS zone');
  assert.equal(trail.drsOn, false, 'Expected DRS to disarm after leaving zone');
  console.log('7. Per-track DRS detection points & activation zones: PASS');
}

// 8. Lateral line diversity (cars spread naturally off single-file centerline)
{
  const gt3 = TIERS.find(t => t.id === 'gt3');
  const rng = mulberry32(808);
  const ai = Array.from({ length: 9 }, (_, i) => ({
    name: `A${i}`, num: i + 2, c1: '#00f', c2: '#fff', team: 'T',
    st: baseSt,
    drv: { arch: 'Balanced', skill: 0.6, braking: 0.6, aggression: 0.55, composure: 0.6, consistency: 0.55, patience: 0.6, lineBias: (i - 4) * 0.02 },
  }));
  const R = newRace(gt3, TRACKS.monza, { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const offsets = [];
  for (let i = 0; i < 500; i++) {
    step(R, 0.05, rng);
    for (const c of R.cars) {
      assert.ok(Number.isFinite(c.p) && Number.isFinite(c.d) && Number.isFinite(c.v), 'Non-finite car state');
      if (i >= 200 && c.pitState === 'none' && !c.out) offsets.push(c.d);
    }
  }
  const mean = offsets.reduce((a, b) => a + b, 0) / offsets.length;
  const stdDev = Math.sqrt(offsets.reduce((a, b) => a + (b - mean) ** 2, 0) / offsets.length);
  assert.ok(stdDev > 0.25, `Expected natural lateral spread stdDev > 0.25, got ${stdDev.toFixed(3)}`);
  console.log(`8. Lateral line diversity (stdDev=${stdDev.toFixed(2)}m): PASS`);
}

// 9. Faster closing car pulls out and passes without lifting or braking when a lane is open
{
  const gt3 = TIERS.find(t => t.id === 'gt3');
  const rng = mulberry32(42);
  const fastSt = { ...baseSt, pace: 1.08, top: 1.08, grip: 1.06, wear: 0, noise: 0 };
  const slowSt = { ...baseSt, pace: 0.86, top: 0.86, grip: 0.90, wear: 0, noise: 0 };
  const R = newRace(gt3, TRACKS.monza, { name: 'Fast', num: 1, c1: '#f00', c2: '#fff', team: 'A', st: fastSt }, [{ name: 'Slow', num: 2, c1: '#00f', c2: '#fff', team: 'B', st: slowSt }], rng);
  grid(R, rng);
  R.state = 'racing';
  const fast = R.cars[0], slow = R.cars[1];
  fast.form = 1; slow.form = 1;
  slow.p = 1.03; fast.p = 1.03 - 45 / R.G.L;
  slow.d = 0; fast.d = 0; slow.tgt = 0; fast.tgt = 0;
  slow.v = 52; fast.v = 62; fast.in.thr = 1;
  let lifts = 0, brks = 0, passT = -1;
  for (let i = 0; i < 200; i++) {
    step(R, 0.05, rng);
    const gap = (slow.p - fast.p) * R.G.L;
    if (gap < 0 && passT < 0) { passT = i * 0.05; break; }
    if (i > 1 && gap > 0 && fast.in.thr < 0.99) lifts++;
    if (i > 1 && gap > 0 && fast.in.brk > 0.01) brks++;
  }
  assert.ok(passT > 0 && passT < 6.5, `Expected clean pass in <6.5s, got ${passT.toFixed(2)}s`);
  assert.equal(brks, 0, `Expected 0 braking frames while closing on open lane, got ${brks}`);
  assert.ok(lifts <= 2, `Expected <=2 throttle lift frames while closing, got ${lifts}`);
  console.log(`9. Proactive open-lane pass (${passT.toFixed(2)}s, lifts=${lifts}, brks=${brks}): PASS`);
}

// 10. Alternate-line cornering retains speed without artificial off-line power/pace nerf
{
  const gt3 = TIERS.find(t => t.id === 'gt3');
  const rng1 = mulberry32(909);
  const rng2 = mulberry32(909);
  const cleanSt = { ...baseSt, wear: 0, noise: 0 };
  const R1 = newRace(gt3, TRACKS.spa, { name: 'Ideal', num: 1, c1: '#f00', c2: '#fff', team: 'A', st: cleanSt }, [], rng1);
  const R2 = newRace(gt3, TRACKS.spa, { name: 'Alt', num: 1, c1: '#00f', c2: '#fff', team: 'B', st: cleanSt }, [], rng2);
  grid(R1, rng1); grid(R2, rng2);
  R1.state = 'racing'; R2.state = 'racing';
  const c1 = R1.cars[0], c2 = R2.cars[0];
  c1.form = 1; c2.form = 1;
  // Place both at entry to a medium sweeper on Spa (cn ~ 0.25-0.45)
  const startS = 0.20 * R1.G.L;
  c1.p = 1 + startS / R1.G.L; c2.p = 1 + startS / R2.G.L;
  c1.v = 45; c2.v = 45;
  let sum1 = 0, sum2 = 0, n = 0;
  for (let i = 0; i < 80; i++) {
    step(R1, 0.05, rng1);
    c2.tgt = Math.max(-R2.G.hw + R2.W, Math.min(R2.G.hw - R2.W, c2.tgt + 3.2));
    step(R2, 0.05, rng2);
    sum1 += c1.v; sum2 += c2.v; n++;
  }
  const ratio = (sum2 / n) / (sum1 / n);
  assert.ok(ratio >= 0.90, `Expected alternate-line speed ratio >= 0.90, got ${ratio.toFixed(3)}`);
  console.log(`10. Alternate-line speed retention (ratio=${ratio.toFixed(3)}): PASS`);
}

// 11. Boxed-in car still applies predictive braking and avoids high-severity shunt
{
  const gt3 = TIERS.find(t => t.id === 'gt3');
  const rng = mulberry32(111);
  const fastSt = { ...baseSt, pace: 1.08, top: 1.08, grip: 1.06, wear: 0, noise: 0 };
  const slowSt = { ...baseSt, pace: 0.80, top: 0.80, grip: 0.90, wear: 0, noise: 0 };
  const R = newRace(gt3, TRACKS.monaco,
    { name: 'Fast', num: 1, c1: '#f00', c2: '#fff', team: 'A', st: fastSt },
    [{ name: 'BlockL', num: 2, c1: '#00f', c2: '#fff', team: 'B', st: slowSt },
     { name: 'BlockR', num: 3, c1: '#0f0', c2: '#fff', team: 'C', st: slowSt }],
    rng);
  grid(R, rng);
  R.state = 'racing';
  const fast = R.cars[0], bL = R.cars[1], bR = R.cars[2];
  fast.form = 1; bL.form = 1; bR.form = 1;
  bL.p = 1.03; bR.p = 1.03; fast.p = 1.03 - 35 / R.G.L;
  bL.d = -2.2; bR.d = 2.2; fast.d = -2.2;
  bL.tgt = -2.2; bR.tgt = 2.2; fast.tgt = -2.2;
  bL.v = 45; bR.v = 45; fast.v = 65;
  let sawBrk = false, sawShunt = false;
  for (let i = 0; i < 80; i++) {
    bL.tgt = -2.2; bR.tgt = 2.2;
    const evs = step(R, 0.05, rng);
    if (fast.in.brk > 0.1) sawBrk = true;
    if (evs.some(e => e.type === 'contact' && e.tier === 'shunt')) sawShunt = true;
  }
  assert.ok(sawBrk, 'Expected boxed-in car to apply predictive braking');
  assert.equal(sawShunt, false, 'Expected no high-severity shunt when boxed in');
  console.log('11. Boxed-in predictive braking safety: PASS');
}

// 12. Physical safety car + single-file train on Suzuka
{
  const tier = TIERS.find(t => t.id === 'gp');
  const track = TRACKS.suzuka;
  const rng = mulberry32(1212);
  const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = Array.from({ length: 7 }, (_, i) => ({ name: 'A' + i, num: i + 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }));
  const R = newRace(tier, track, p, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  for (let i = 0; i < 60; i++) step(R, 0.05, rng);
  deploySafetyCar(R);
  assert.ok(R.sc > 0 && R.scCar, 'Expected physical safety car to deploy');
  assert.equal(R.scPhase, 'DEPLOYING', 'Expected safety car to deploy from pits, not mid-track');
  let sawPitchOrRoll = false, sawOnTrack = false;
  for (let i = 0; i < 420; i++) {
    step(R, 0.05, rng);
    if (R.scCar) {
      const inPitPhase = R.scPhase === 'DEPLOYING' || R.scPhase === 'STANDBY_IN_PITS' || R.scPhase === 'RETURNING_TO_PITS';
      if (!inPitPhase) {
        sawOnTrack = true;
        assert.ok(Math.abs(R.scCar.d) < R.G.hw + 1.0, `Safety car went off track on Suzuka: d=${R.scCar.d.toFixed(2)}`);
      }
      assert.ok(Math.abs(R.scCar.beta || 0) < 0.45, `Safety car spun on Suzuka: beta=${R.scCar.beta.toFixed(2)}`);
      if (Math.abs(R.scCar.pitch) > 0.001 || Math.abs(R.scCar.roll) > 0.001) sawPitchOrRoll = true;
    }
  }
  assert.ok(sawOnTrack, 'Expected safety car to exit pits onto track');
  assert.ok(R.scCar && Number.isFinite(R.scCar.x) && Number.isFinite(R.scCar.v) && R.scCar.v > 5, 'Safety car should drive cleanly');
  assert.ok(sawPitchOrRoll, 'Safety car should have live 6-DOF pitch/roll');
  const train = R.cars.filter(c => !c.out && !c.done).sort((a, b) => b.p - a.p);
  for (let i = 1; i < train.length; i++) {
    const gap = (train[i - 1].p - train[i].p) * R.G.L;
    if (gap < R.L * 3.0) {
      assert.ok(gap > R.L * 1.1, `Expected single-file longitudinal spacing, got gap=${gap.toFixed(2)} at pos ${i}`);
    }
  }
  console.log('12. Physical safety car + single-file train on Suzuka: PASS');
}

// 13. GP Monza steering smoothness (no 10 Hz Nyquist oscillation)
{
  const tier = TIERS.find(t => t.id === 'gp');
  const track = TRACKS.monza;
  const rng = mulberry32(1313);
  const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = Array.from({ length: 9 }, (_, i) => ({ name: 'A' + i, num: i + 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }));
  const R = newRace(tier, track, p, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const prevStr = new Array(10).fill(0), prevDstr = new Array(10).fill(0);
  const prevThr = new Array(10).fill(0), prevDthr = new Array(10).fill(0);
  const prevBrk = new Array(10).fill(0), prevDbrk = new Array(10).fill(0);
  let samples = 0, reversals = 0, thrRev = 0, brkRev = 0, sumAbsDstr = 0;
  for (let k = 0; k < 800; k++) {
    step(R, 0.05, rng);
    for (let i = 0; i < R.cars.length; i++) {
      const c = R.cars[i];
      if (c.out || c.pitState !== 'none') continue;
      const dStr = c.in.str - prevStr[i];
      const dThr = c.in.thr - prevThr[i];
      const dBrk = c.in.brk - prevBrk[i];
      if (k > 20 && c.v > 20) {
        samples++;
        sumAbsDstr += Math.abs(dStr);
        if (prevDstr[i] * dStr < 0 && Math.abs(dStr) > 0.04) reversals++;
        if (prevDthr[i] * dThr < 0 && Math.abs(dThr) > 0.05) thrRev++;
        if (prevDbrk[i] * dBrk < 0 && Math.abs(dBrk) > 0.05) brkRev++;
      }
      prevDstr[i] = dStr; prevStr[i] = c.in.str;
      prevDthr[i] = dThr; prevThr[i] = c.in.thr;
      prevDbrk[i] = dBrk; prevBrk[i] = c.in.brk;
    }
  }
  const revRate = reversals / Math.max(1, samples);
  const thrRevRate = thrRev / Math.max(1, samples);
  const brkRevRate = brkRev / Math.max(1, samples);
  const avgAbsDstr = sumAbsDstr / Math.max(1, samples);
  assert.ok(revRate < 0.15, `Expected GP Monza steering reversal rate < 15%, got ${(revRate * 100).toFixed(1)}%`);
  assert.ok(avgAbsDstr < 0.04, `Expected GP Monza avg |dStr| < 0.04, got ${avgAbsDstr.toFixed(4)}`);
  assert.ok(thrRevRate < 0.08, `Expected GP Monza throttle reversal rate < 8%, got ${(thrRevRate * 100).toFixed(1)}%`);
  assert.ok(brkRevRate < 0.08, `Expected GP Monza brake reversal rate < 8%, got ${(brkRevRate * 100).toFixed(1)}%`);
  console.log(`13. GP Monza input smoothness (strRev=${(revRate * 100).toFixed(1)}%, thrRev=${(thrRevRate * 100).toFixed(1)}%, brkRev=${(brkRevRate * 100).toFixed(1)}%, avgAbsDstr=${avgAbsDstr.toFixed(4)}): PASS`);
}

// 14. Individual pit boxes & wall-free pit entry/exit
{
  const tier = TIERS.find(t => t.id === 'gp');
  const track = TRACKS.monza;
  const rng = mulberry32(1414);
  const p = { name: 'P0', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = Array.from({ length: 5 }, (_, i) => ({ name: 'A' + i, num: i + 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }));
  const R = newRace(tier, track, p, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const G = R.G;
  const pitWallD = G.pit.side * (G.hw + (Math.abs(G.pit.laneD) - G.pit.halfW - G.hw) * 0.5);
  const c0 = R.cars[0], c5 = R.cars[5];
  for (const [idxCar, c] of [[0, c0], [1, c5]]) {
    const sRelStart = G.pit.entryStartS - 140 - idxCar * 25;
    const s = ((sRelStart % G.L) + G.L) % G.L;
    c.p = 1 + sRelStart / G.L;
    c.s = s;
    c.d = G.pit.side * G.hw * 0.6;
    c.v = 65;
    c.pitReq = true;
  }
  step(R, 0.01, rng); // syncIfTeleported
  const seen0 = new Set(), seen5 = new Set();
  let boxPos0 = null, boxPos5 = null;
  for (let i = 0; i < 1600; i++) {
    step(R, 0.05, rng);
    for (const [c, seen, setBox] of [[c0, seen0, v => { boxPos0 = v; }], [c5, seen5, v => { boxPos5 = v; }]]) {
      seen.add(c.pitState);
      const sRel = ((((c.s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
      if (c.pitState !== 'none' && sRel >= G.pit.limitStartS && sRel <= G.pit.limitEndS) {
        assert.ok(Math.abs(c.d) > Math.abs(pitWallD) - 0.5, `Car ${c.id} crossed pit wall at sRel=${sRel.toFixed(1)}, d=${c.d.toFixed(1)}, wall=${pitWallD.toFixed(1)}`);
      }
      if (c.pitState === 'box' && c.v < 0.5) setBox({ sRel, d: c.d });
    }
    if (seen0.has('exit') && c0.pitState === 'none' && seen5.has('exit') && c5.pitState === 'none') break;
  }
  for (const st of ['entry', 'lane', 'box', 'exit', 'none']) {
    assert.ok(seen0.has(st), `Car 0 missing pitState '${st}'`);
    assert.ok(seen5.has(st), `Car 5 missing pitState '${st}'`);
  }
  assert.ok(boxPos0 && boxPos5, 'Both cars must stop in their pit box');
  assert.ok(Math.abs(boxPos0.sRel - boxPos5.sRel) > 20, `Expected distinct pit boxes (>20m apart), got ${boxPos0.sRel.toFixed(1)} vs ${boxPos5.sRel.toFixed(1)}`);
  assert.ok(Math.abs(boxPos0.sRel - G.pit.stalls[0]) < 3.5, `Car 0 box sRel=${boxPos0.sRel.toFixed(1)} too far from stall[0]=${G.pit.stalls[0].toFixed(1)}`);
  assert.ok(Math.abs(boxPos5.sRel - G.pit.stalls[5]) < 3.5, `Car 5 box sRel=${boxPos5.sRel.toFixed(1)} too far from stall[5]=${G.pit.stalls[5].toFixed(1)}`);
  assert.ok(Math.abs(boxPos0.d - G.pit.boxD) < 1.8, `Car 0 box d=${boxPos0.d.toFixed(1)} not near boxD=${G.pit.boxD.toFixed(1)}`);
  assert.ok(Math.abs(boxPos5.d - G.pit.boxD) < 1.8, `Car 5 box d=${boxPos5.d.toFixed(1)} not near boxD=${G.pit.boxD.toFixed(1)}`);
  console.log(`14. Individual pit boxes & wall-free pit entry/exit (s0=${boxPos0.sRel.toFixed(1)}m, s5=${boxPos5.sRel.toFixed(1)}m): PASS`);
}

// 15. Stuck/beached car attempts 3-point turn and retires (DNF) with zero 'towed' events
{
  const tier = TIERS.find(t => t.id === 'gp');
  const track = TRACKS.monza;
  const rng = mulberry32(1515);
  const p = { name: 'P0', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const R = newRace(tier, track, p, [], rng);
  grid(R, rng);
  R.state = 'racing';
  R.t = 5.0;
  const c = R.cars[0];
  const G = R.G;
  // Wedge car backwards against outer barrier in gravel/runoff
  const wallLocal = G.wallPos ? G.wallPos[Math.floor((0.35 * G.L) / G.ds) % G.N] : R.wall;
  c.p = 1.35;
  c.s = 0.35 * G.L;
  c.d = wallLocal * 0.98;
  c.v = 0.1;
  c.yaw = Math.PI * 0.95;
  step(R, 0.01, rng);
  let sawRev = false, sawTowed = false, dnfEv = null;
  for (let i = 0; i < 450 && !c.out; i++) {
    // Keep car wedged if it tries to pull away so we test the 12-15s DNF timeout
    if (i < 320 && c.v > 2.5) { c.vx *= 0.2; c.vy *= 0.2; c.v *= 0.2; }
    const evs = step(R, 0.05, rng);
    if (c.in.rev) sawRev = true;
    for (const e of evs) {
      if (e.type === 'towed') sawTowed = true;
      if (e.type === 'dnf' && e.c === c) dnfEv = e;
    }
  }
  assert.equal(sawTowed, false, 'Expected zero marshal teleport-tow events');
  assert.ok(sawRev, 'Expected stuck car to attempt reverse 3-point turn');
  assert.ok(c.out && dnfEv, 'Expected truly stuck car to retire with DNF');
  assert.ok(c.why === 'Beached' || c.why === 'Crash', `Expected Beached/Crash DNF reason, got ${c.why}`);
  assert.ok(c.rec === 'wait' || c.rec === 'work' || c.rec === 'done', `Expected recovery crew state, got ${c.rec}`);
  console.log(`15. Stuck car 3-point turn -> real DNF (${c.why}, no tow): PASS`);
}

// 16. Pit-lane fast-lane traffic following & release yielding (no overlap)
{
  const tier = TIERS.find(t => t.id === 'gp');
  const track = TRACKS.monza;
  const rng = mulberry32(1616);
  const p = { name: 'P0', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = Array.from({ length: 3 }, (_, i) => ({ name: 'A' + i, num: i + 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }));
  const R = newRace(tier, track, p, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  R.t = 10.0;
  const G = R.G;
  const c0 = R.cars[0], c1 = R.cars[1];
  // c0 is in its box ready to release; c1 is approaching in the fast lane just behind c0's stall
  const s0 = G.pit.stalls[0];
  c0.p = 1 + s0 / G.L; c0.s = ((s0 % G.L) + G.L) % G.L; c0.d = G.pit.boxD; c0.v = 0; c0.pitState = 'box'; c0.pitT = 0.05; c0.pitDur = 2.0;
  const s1 = s0 - 14;
  c1.p = 1 + s1 / G.L; c1.s = ((s1 % G.L) + G.L) % G.L; c1.d = G.pit.fastD; c1.v = 20; c1.pitState = 'lane'; c1.pitT = 2.0; c1.pitDur = 2.0;
  step(R, 0.01, rng);
  let minDist = Infinity, sawYield = false;
  for (let i = 0; i < 400; i++) {
    step(R, 0.05, rng);
    if (c0.pitState === 'box' && c0.pitT <= 0) sawYield = true;
    const dist = Math.hypot(c0.x - c1.x, c0.y - c1.y);
    if (dist < minDist) minDist = dist;
    if (c0.pitState === 'none' && c1.pitState === 'none') break;
  }
  assert.ok(sawYield, 'Expected releasing car to yield briefly to fast-lane traffic');
  assert.ok(minDist > R.W * 0.85, `Expected pit cars not to drive through each other (minDist=${minDist.toFixed(2)}m, W=${R.W.toFixed(2)}m)`);
  console.log(`16. Pit-lane traffic following & release yielding (minDist=${minDist.toFixed(2)}m): PASS`);
}

// 17. Stalled safety car pinned against a barrier recovers instead of deadlocking the caution
{
  const tier = TIERS.find(t => t.id === 'gp');
  const track = TRACKS.monaco;
  const rng = mulberry32(1717);
  const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = Array.from({ length: 5 }, (_, i) => ({ name: 'A' + i, num: i + 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }));
  const R = newRace(tier, track, p, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  for (let i = 0; i < 120; i++) step(R, 0.05, rng);
  deploySafetyCar(R);
  R.scCar.theta -= Math.PI * 0.5;
  R.scCar.vx = 0; R.scCar.vy = 0; R.scCar.v = 0;
  const pStart = R.scCar.p;
  for (let i = 0; i < 200; i++) step(R, 0.05, rng);
  assert.ok(!R.scCar || (R.scCar.v > 6 && R.scCar.p > pStart + 0.02),
    `Expected stalled safety car to recover and advance (v=${R.scCar?.v?.toFixed(2)}, dp=${((R.scCar?.p ?? 0) - pStart).toFixed(4)})`);
  console.log(`17. Stalled safety car recovers from barrier pin: PASS`);
}

// 18. Car that misses pit entry on the track side of the pit wall aborts pitState instead of grinding on the wall
{
  const tier = TIERS.find(t => t.id === 'cup');
  const track = TRACKS.talladega;
  const rng = mulberry32(1818);
  const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = Array.from({ length: 3 }, (_, i) => ({ name: 'A' + i, num: i + 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }));
  const R = newRace(tier, track, p, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const G = R.G;
  const c = R.cars[0];
  const sEntry = G.pit.limitStartS + 5;
  c.p = 2 + sEntry / G.L;
  c.s = ((sEntry % G.L) + G.L) % G.L;
  c.d = 0; // Track centreline: missed pit entry on track side of pit wall
  c.v = 30;
  c.pitState = 'entry';
  c.stops = 1;
  c.pitT = 4; c.pitDur = 4;
  step(R, 0.1, rng);
  assert.equal(c.pitState, 'none', `Expected missed pit entry on track side to abort pitState, got ${c.pitState}`);
  assert.equal(c.stops, 0, `Expected aborted pit entry to undo stop count, got ${c.stops}`);
  console.log(`18. Missed pit entry on track side aborts stop cleanly: PASS`);
}

// 19. Slot 0 (player) pulls smoothly into pit box centered on (stalls[0], boxD) with near-zero yaw
{
  const tier = TIERS.find(t => t.id === 'f2');
  const track = TRACKS.monza;
  const rng = mulberry32(1919);
  const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = Array.from({ length: 3 }, (_, i) => ({ name: 'A' + i, num: i + 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }));
  const R = newRace(tier, track, p, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const G = R.G;
  const c = R.cars[0];
  const sStart = G.pit.entryStartS - 30;
  c.p = 2 + sStart / G.L; c.s = ((sStart % G.L) + G.L) % G.L; c.d = G.pit.side * G.hw * 0.72; c.v = 30;
  c.pitReq = true;
  for (const o of R.cars) if (o !== c) { o.p = 1.5; o.s = G.L * 0.5; o.v = 30; }
  let boxed = false;
  for (let i = 0; i < 400; i++) {
    step(R, 0.05, rng);
    if (c.pitState === 'box') { boxed = true; break; }
  }
  const sRel = ((((c.s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
  const dd = Math.abs(c.d - G.pit.boxD);
  const ds = Math.abs(sRel - G.pit.stalls[0]);
  const yawDeg = Math.abs(c.yaw) * 180 / Math.PI;
  assert.ok(boxed, 'Expected player car to reach pit box');
  assert.ok(dd < 0.35, `Expected player centered laterally in pit box (dd=${dd.toFixed(2)}m)`);
  assert.ok(ds < 0.60, `Expected player centered longitudinally in pit box (ds=${ds.toFixed(2)}m)`);
  assert.ok(yawDeg < 5, `Expected player aligned with pit box (yaw=${yawDeg.toFixed(1)}deg)`);
  console.log(`19. Slot 0 pit-box pull-in alignment (ds=${ds.toFixed(2)}m, dd=${dd.toFixed(2)}m, yaw=${yawDeg.toFixed(1)}deg): PASS`);
}

// 20. Finish-line collision bumps score forward wrap and never double-score backward wrap
{
  const gtTier = TIERS.find(t => t.id === 'gt3') || TIERS.find(t => t.car === 'gt');
  const rng = mulberry32(404);
  const p = { name: 'P', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = [{ name: 'A', num: 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }];
  const R = newRace(gtTier, TRACKS.monza, p, ai, rng);
  R.laps = 5;
  grid(R, rng);
  R.state = 'racing';
  const [a, b] = R.cars;
  // Forward bump across s=0 from p just below 1
  a.p = 1 - 0.05 / R.G.L; a.d = 0; a.v = 0.01;
  b.p = a.p - (R.L - 0.6) / R.G.L; b.d = 0; b.v = 45;
  const evFwd = step(R, 0.01, rng);
  const fwdLaps = evFwd.filter(e => e.type === 'lap' && e.c === a).length;
  assert.ok(a.p >= 1, `Expected car A bumped past finish line, got p=${a.p}`);
  assert.equal(a.laps, 1, `Expected car A laps=1 after finish-line bump, got ${a.laps}`);
  assert.equal(fwdLaps, 1, `Expected 1 lap event on forward finish-line bump, got ${fwdLaps}`);

  // Backward bump across s=0 then driving forward again must not double-score lap 1
  a.p = 1 + 0.05 / R.G.L; a.d = 0; a.v = 0.01; a.laps = 1;
  b.p = a.p + (R.L - 0.6) / R.G.L; b.d = 0; b.v = -40;
  let extraLaps = 0;
  for (let i = 0; i < 60; i++) {
    const ev = step(R, 0.02, rng);
    extraLaps += ev.filter(e => e.type === 'lap' && e.c === a).length;
  }
  assert.equal(a.laps, 1, `Expected no double-scored lap after backward bump across S/F, got laps=${a.laps}`);
  assert.equal(extraLaps, 0, `Expected 0 extra lap events after backward bump across S/F, got ${extraLaps}`);
  console.log('20. Finish-line collision bump lap scoring & anti-double-count: PASS');
}

// 21. F2 Monza flat-out Curva Grande (0 brake stabs) & smooth 2-car Parabolica following
{
  const f2Tier = TIERS.find(t => t.id === 'f2');
  const rng = mulberry32(505);
  const p = { name: 'Lead', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = [{ name: 'Trail', num: 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt }];
  const R = newRace(f2Tier, TRACKS.monza, p, ai, rng);
  R.laps = 5;
  grid(R, rng);
  R.state = 'racing';
  const [lead, trail] = R.cars;
  // Curva Grande flat-out check (s=1250..1950, before Roggia chicane braking zone)
  lead.p = 1200 / R.G.L; lead.d = R.G.line[Math.floor(1200 / R.G.ds)]; lead.v = 68;
  trail.p = 1120 / R.G.L; trail.d = lead.d; trail.v = 68;
  let curvaBrks = 0;
  for (let i = 0; i < 220; i++) {
    step(R, 0.05, rng);
    if (lead.s >= 1250 && lead.s <= 1950 && lead.in.brk > 0.05) curvaBrks++;
  }
  assert.equal(curvaBrks, 0, `Expected 0 brake ticks in F2 Monza Curva Grande, got ${curvaBrks}`);

  // 2-car close following through Parabolica: bounded braking applications & zero post-apex brake stabs
  lead.p = 4600 / R.G.L; lead.d = -4.5; lead.v = 78;
  trail.p = 4584 / R.G.L; trail.d = -4.5; trail.v = 79;
  let trailPostApexBrks = 0, trailBrkStabs = 0, brkActive = false;
  for (let i = 0; i < 320; i++) {
    step(R, 0.05, rng);
    if (!brkActive && trail.in.brk > 0.10) {
      brkActive = true;
      if (trail.s >= 4900 && trail.s <= 5450) trailBrkStabs++;
    } else if (brkActive && trail.in.brk < 0.01) {
      brkActive = false;
    }
    if (trail.s >= 5175 && trail.s <= 5450 && trail.in.brk > 0.08) trailPostApexBrks++;
  }
  assert.ok(trailPostApexBrks <= 2, `Expected smooth Parabolica post-apex following (brks <= 2), got ${trailPostApexBrks}`);
  assert.ok(trailBrkStabs <= 2, `Expected no repeated Parabolica brake stabs (<= 2), got ${trailBrkStabs}`);
  console.log(`21. F2 Monza Curva Grande (brks=${curvaBrks}) & Parabolica following (postApex=${trailPostApexBrks}, stabs=${trailBrkStabs}): PASS`);
}

// 22. Mechanical DNF in a kart: pulls off line, no noclipping, and recovery/marshals clear track
{
  const kartTier = TIERS.find(t => t.id === 'kart');
  const kartTrack = Object.values(TRACKS).find(t => t.type === 'kart');
  const rng = mulberry32(606);
  const p = { name: 'Me', num: 1, c1: '#f00', c2: '#fff', team: 'T', st: baseSt };
  const ai = [
    { name: 'A1', num: 2, c1: '#00f', c2: '#fff', team: 'T', st: baseSt },
    { name: 'A2', num: 3, c1: '#0f0', c2: '#fff', team: 'T', st: baseSt },
  ];
  const R = newRace(kartTier, kartTrack, p, ai, rng);
  R.laps = 8;
  grid(R, rng);
  R.state = 'racing';
  const [me, follower, rammer] = R.cars;

  // Put all cars on a straight, retire player with Mechanical fault
  me.p = 0.05; me.d = 0.6; me.v = 28;
  follower.p = 0.05 - 22 / R.G.L; follower.d = 0.6; follower.v = 25;
  rammer.p = 0.5; rammer.d = 0; rammer.v = 20;
  step(R, 0.01, rng);
  const evRet = [];
  R.scUsed = 2; // force green flag first to test marshal clearance
  retire(R, me, 'Mechanical', rng, evRet);
  assert.equal(me.rec, 'wait', 'Mechanical DNF must enter recovery wait queue');
  const dAtRetire = Math.abs(me.d);

  // Coast to stop: kart should pull off toward edge; approaching kart should not noclip if colliding
  for (let i = 0; i < 60; i++) step(R, 0.05, rng);
  assert.ok(Math.abs(me.d) > dAtRetire + 0.5, `Mechanical DNF should steer toward edge while coasting (|d| ${dAtRetire.toFixed(2)} -> ${Math.abs(me.d).toFixed(2)})`);

  // Place stationary retired kart right on centerline and drive rammer directly into it -> must physically collide (no noclip)
  me.v = 0; me.vx = 0; me.vy = 0; me.d = 0; me.recT = 0;
  const psMe = pose(R.G, me.s, 0);
  me.x = psMe.x; me.y = psMe.y; me.theta = psMe.a;
  rammer.p = (me.s - R.L * 0.65 + R.G.L) % R.G.L / R.G.L; rammer.d = 0; rammer.v = 22;
  const hitEvs = step(R, 0.02, rng);
  assert.ok(me.v > 1.0 || rammer.v < 18, `Active car must physically collide with retired kart on track, not noclip (me.v=${me.v.toFixed(2)}, rammer.v=${rammer.v.toFixed(2)})`);
  assert.ok(hitEvs.some(e => e.type === 'contact' || e.type === 'rub' || e.type === 'wheelRub' || e.type === 'interlock'), 'Collision with retired kart on track should emit contact/rub/wheelRub');

  // After stopping, trackside marshals jog out and physically drag the retired kart behind the barrier (no SC / no truck)
  assert.equal(R.incidentResponseMode, 'marshals', 'Kart series must use marshal incident response');
  assert.equal(R.sc, 0, 'Kart series must never deploy Safety Car');
  assert.equal(R.scCar, null, 'Kart series must have no Safety Car');
  assert.equal(R.trucks.length, 0, 'Kart series must have no recovery trucks');
  let cleared = false, maxStepMove = 0, prevX = me.x, prevY = me.y;
  for (let i = 0; i < 600 && !cleared; i++) {
    const evs = step(R, 0.05, rng);
    if (me.rec === 'marshal_pull') {
      const stepDist = Math.hypot(me.x - prevX, me.y - prevY);
      if (stepDist > maxStepMove) maxStepMove = stepDist;
    }
    prevX = me.x; prevY = me.y;
    if (evs.some(e => (e.type === 'marshalClear' || e.type === 'truckClear') && e.c === me)) cleared = true;
  }
  assert.ok(cleared && me.rec === 'done' && Math.abs(me.d) > R.G.hw, `Expected retired kart cleared off track by marshals (cleared=${cleared}, rec=${me.rec}, d=${me.d.toFixed(2)})`);
  assert.ok(maxStepMove > 0.01 && maxStepMove < 0.25, `Expected continuous marshal drag without teleporting (maxStepMove=${maxStepMove.toFixed(3)}m)`);

  // Under Safety Car in a non-kart series, a Mechanical DNF must dispatch a recovery truck and clear
  const f4Tier = TIERS.find(t => t.id === 'f4');
  const Rf4 = newRace(f4Tier, TRACKS.monza, p, ai, rng);
  Rf4.laps = 8;
  grid(Rf4, rng);
  Rf4.state = 'racing';
  const f4Car = Rf4.cars[1];
  f4Car.p = 0.05; f4Car.s = 0.05 * Rf4.G.L; f4Car.d = 0; f4Car.v = 0;
  const psF4 = pose(Rf4.G, f4Car.s, 0);
  f4Car.x = psF4.x; f4Car.y = psF4.y; f4Car.theta = psF4.a;
  step(Rf4, 0.01, rng);
  deploySafetyCar(Rf4, []);
  retire(Rf4, f4Car, 'Mechanical', rng, []);
  let dispatched = false, scCleared = false;
  for (let i = 0; i < 1200 && !scCleared; i++) {
    const evs = step(Rf4, 0.05, rng);
    if (evs.some(e => e.type === 'truckDispatch' && e.c === f4Car)) dispatched = true;
    if (evs.some(e => e.type === 'truckClear' && e.c === f4Car)) scCleared = true;
  }
  assert.ok(dispatched && scCleared && (f4Car.rec === 'towed' || f4Car.rec === 'done'), `Expected recovery truck dispatch & clear under SC (dispatched=${dispatched}, scCleared=${scCleared}, rec=${f4Car.rec})`);
  console.log('22. Mechanical DNF pull-off, physical collision (no noclip), and truck/marshal clear: PASS');
}
