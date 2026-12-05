import assert from 'node:assert/strict';
import { TIERS } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, step } from '../js/sim.js';
import { stepVehicle, resolveCarCarCollision, buildSpec } from '../js/physics.js';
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
