import assert from 'node:assert/strict';
import { TIERS } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, step } from '../js/sim.js';
import { pose, idx, lineAt, surfaceAt } from '../js/geometry.js';
import { think, towRunThreshold } from '../js/sim-ai.js';

{
  const driver = { v: 58, draftT: 1, wear: 0.1, mode: 'normal', intent: 'DRAFTING' };
  const target = { wear: 0.24 };
  const threshold = (changes = {}, lead = target, straight = true, ttc = 2) =>
    towRunThreshold({ ...driver, ...changes }, lead, 1.45, straight, ttc, 4.8);
  assert.ok(threshold() < threshold({ wear: 0.4 }));
  assert.ok(threshold({ mode: 'push' }) < threshold());
  assert.equal(threshold({ mode: 'conserve' }), 1.45);
  assert.equal(threshold({ draftT: 0.2 }), 1.45);
  assert.equal(threshold({}, target, false), 1.45);
  assert.equal(threshold({}, target, true, 4), 1.45);
  assert.equal(threshold({}, { ...target, ahead: {}, aheadGap: 9 }), 1.45);
  const committed = { intent: 'PEEKING', passSideT: 0.6, draftT: 0.4 };
  assert.equal(threshold(committed), 0.65);
  assert.equal(threshold(committed, { ...target, braking: true }), 1.45);
  assert.equal(threshold({ ...committed, passSideT: 0 }), 1.45);
}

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
  craft: 0.65, fuel: 1, ers: 1, p2p: 0, drs: 0, om: 0, hybrid: 0,
  draft: 1, stop: 2.5, twoTire: false, noise: 0.004,
};

function findHeavyCornerEntry(G, backDist = 55) {
  let bestI = 0, bestCn = 0;
  for (let i = 0; i < G.N; i++) {
    if (G.cn[i] > bestCn) { bestCn = G.cn[i]; bestI = i; }
  }
  const apexS = bestI * G.ds;
  const entryS = ((apexS - backDist) % G.L + G.L) % G.L;
  const insideSign = Math.sign(G.signedK[bestI] || lineAt(G, apexS) || 1);
  return { apexS, entryS, insideSign, bestCn };
}

function placeCar(R, c, s, d, v, initIntent = 'DRAFTING') {
  const G = R.G;
  const ss = ((s % G.L) + G.L) % G.L;
  const ps = pose(G, ss, d);
  c.s = ss;
  c.p = 1 + ss / G.L;
  c.d = d;
  c.x = ps.x; c.y = ps.y;
  c.theta = ps.a;
  c.v = v;
  c.vx = Math.cos(ps.a) * v;
  c.vy = Math.sin(ps.a) * v;
  c.vLon = v; c.vLat = 0;
  c.omega = 0; c.beta = 0; c.yaw = 0;
  c.segIdx = idx(G, ss);
  c.intent = initIntent;
  c.intentT = initIntent === 'ATTACK_INSIDE' ? 0.9 : 0;
  c.passSide = 0;
  c.passSideT = 0;
  c.diveT = 0;
  c.diveCool = 0;
  c.tgt = d;
  c.tgtSmooth = d;
  c.laneOffTgt = d - lineAt(G, ss);
  c.vdSmooth = v;
}

// A late closing run into an occupied lane must resolve identically on rerun.
function closingRun(seed) {
  const rng = mulberry32(seed);
  const car = { name: 'Test', c1: '#333', c2: '#fff', team: 'T', st: baseSt };
  const R = newRace(TIERS.find(t => t.id === 'f4'), TRACKS.monza,
    { ...car, num: 1 }, [{ ...car, num: 2 }], rng);
  grid(R, rng);
  R.state = 'racing';
  const [front, rear] = R.cars;
  placeCar(R, front, 100, 0, 37, 'CLEAN_AIR');
  placeCar(R, rear, 100 - R.L * 1.04, 0.15, 46);
  rear.draftT = 1.5;
  const events = [];
  for (let i = 0; i < 40; i++) {
    for (const e of step(R, .05, rng)) events.push([i, e.type, e.sev, e.imp]);
  }
  const states = R.cars.map(c => [c.p, c.d, c.v, c.damage]);
  assert.ok(states.flat().every(Number.isFinite));
  assert.ok(events.some(([, type]) => type === 'contact' || type === 'wheelRub' || type === 'rub'));
  return { events, states };
}
assert.deepEqual(closingRun(821), closingRun(821));

// Keep the pursuer in range so loss of threat cannot mask a failed reset.
{
  const rng = mulberry32(82);
  const car = { name: 'Test', c1: '#333', c2: '#fff', team: 'T', st: baseSt };
  const R = newRace(TIERS.find(t => t.id === 'f4'), TRACKS.monza,
    { ...car, num: 1 }, [{ ...car, num: 2 }], rng);
  grid(R, rng);
  R.state = 'racing';
  const [front, rear] = R.cars;
  placeCar(R, front, 100, 0, 48, 'CLEAN_AIR');
  placeCar(R, rear, 100 - R.L * 1.8, 0, 49);
  for (const [street, timer, expected] of [[true, 0, true], [false, 1, true], [false, 0, false]]) {
    R.street = street;
    front.defMoved = true;
    front.defT = timer;
    think(R, front, R.cars, rng, R.G.hw - R.W * 0.72);
    assert.ok(front.threat);
    assert.equal(front.defMoved, expected);
  }
}

function runScenario({ name, seed, backDist = 55, gapCars, atkSpeedMul = 1.0, defSpeedMul = 0.95, defenderD, closeDoor, defendInside = false, initAtkIntent = 'DRAFTING', attackerDrv, ticks = 100 }) {
  const tier = TIERS.find(t => t.id === 'f4');
  const track = TRACKS.monza;
  const rng = mulberry32(seed);
  const p = { name: 'Defender', num: 1, c1: '#e3261b', c2: '#fff', team: 'T', st: baseSt };
  const ai = [{
    name: 'Attacker', num: 2, c1: '#2563eb', c2: '#fff', team: 'T', st: baseSt,
    drv: attackerDrv,
  }];
  const R = newRace(tier, track, p, ai, rng);
  R.laps = 10;
  grid(R, rng);
  R.state = 'racing';
  const G = R.G;
  const { entryS, insideSign } = findHeavyCornerEntry(G, backDist);
  const baseV = (G.vs ? G.vs[idx(G, entryS)] : 36) * 0.88;
  const def = R.cars[0];
  const atk = R.cars[1];
  const defStartD = defenderD * insideSign;
  placeCar(R, def, entryS, defStartD, baseV * defSpeedMul, defendInside ? 'DEFENDING' : 'CLEAN_AIR');
  if (defendInside) {
    def.defT = 1.6;
    def.defSide = insideSign;
    def.intentT = 1.2;
  }
  placeCar(R, atk, entryS - R.L * gapCars, initAtkIntent === 'ATTACK_INSIDE' ? (defStartD + insideSign * R.W * 1.3) : defStartD, baseV * atkSpeedMul, initAtkIntent);
  if (initAtkIntent === 'ATTACK_INSIDE') {
    atk.passSide = insideSign;
    atk.passSideT = 1.0;
  }

  const intents = new Set();
  let attackInsideTicks = 0;
  let switchbackTicks = 0;
  let offTrackTicks = 0;
  let maxOverTarmac = 0;
  let sawDoorCloseAbort = false;
  let maxShallowEntry = 0;
  let lockupTicks = 0;
  let sbPhase1Ticks = 0;
  let sbPhase2Ticks = 0;
  let firstPhase1Tick = -1;
  let firstPhase2Tick = -1;
  let phase1WideTarget = false;
  let phase2InsideTarget = false;
  let prevIntent = atk.intent;

  for (let t = 0; t < ticks; t++) {
    if (closeDoor && t >= 2 && t <= 30) {
      // Defender closes the inside door in the braking zone
      def.defT = 1.0;
      def.defSide = insideSign;
      def.intent = 'DEFENDING';
      def.intentT = 0.5;
      def.d = insideSign * Math.max(0, G.hw - R.W * 1.1);
    }
    step(R, 0.05, rng);
    intents.add(atk.intent);
    if (atk.intent === 'ATTACK_INSIDE') attackInsideTicks++;
    if (atk.intent === 'SWITCHBACK') {
      switchbackTicks++;
      const aimD = lineAt(G, atk.s) + (atk.laneOffTgt || 0);
      if (atk.sbPhase === 1) {
        sbPhase1Ticks++;
        if (firstPhase1Tick < 0) firstPhase1Tick = t;
        if (aimD * insideSign < 0) phase1WideTarget = true;
      } else if (atk.sbPhase === 2) {
        sbPhase2Ticks++;
        if (firstPhase2Tick < 0) firstPhase2Tick = t;
        if (aimD * insideSign > 0) phase2InsideTarget = true;
      }
    }
    if (prevIntent === 'ATTACK_INSIDE' && atk.intent === 'SWITCHBACK') sawDoorCloseAbort = true;
    prevIntent = atk.intent;
    if ((atk.shallowEntry || 0) > maxShallowEntry) maxShallowEntry = atk.shallowEntry || 0;
    if ((atk.wheelLock?.[0] && atk.wheelLock?.[1]) || (atk.lockT || 0) > 0 || (atk.brkOverT || 0) > 0) lockupTicks++;
    if (atk.offTrack) offTrackTicks++;
    const over = Math.abs(atk.d) - G.hw;
    if (over > maxOverTarmac) maxOverTarmac = over;
  }

  return {
    name,
    intents: [...intents],
    attackInsideTicks,
    switchbackTicks,
    sbPhase1Ticks,
    sbPhase2Ticks,
    phase1WideTarget,
    phase2InsideTarget,
    sawWideToInside: firstPhase1Tick >= 0 && firstPhase2Tick > firstPhase1Tick && phase1WideTarget && phase2InsideTarget,
    maxShallowEntry: +maxShallowEntry.toFixed(3),
    lockupTicks,
    atkDmg: +(atk.damage || 0).toFixed(4),
    defDmg: +(def.damage || 0).toFixed(4),
    offTrackTicks,
    maxOverTarmac: +maxOverTarmac.toFixed(3),
    sawDoorCloseAbort,
  };
}

// Scenario 1: Unfeasible deep divebomb with defender closing the inside door in the braking zone
const s1 = runScenario({
  name: 'unfeasible-closing-door',
  seed: 4201,
  backDist: 55,
  gapCars: 1.8,
  atkSpeedMul: 1.02,
  defSpeedMul: 0.96,
  defenderD: 0.4,
  closeDoor: true,
  initAtkIntent: 'ATTACK_INSIDE',
  attackerDrv: { arch: 'Balanced', skill: 0.7, braking: 0.65, aggression: 0.55, composure: 0.65, patience: 0.65, consistency: 0.7, lineBias: 0 },
});

// Scenario 2: Feasible aggressive lunge with open inside tarmac
const s2 = runScenario({
  name: 'feasible-aggressive-lunge',
  seed: 4202,
  backDist: 55,
  gapCars: 1.25,
  atkSpeedMul: 1.04,
  defSpeedMul: 0.92,
  defenderD: -2.2, // leaves wide open inside tarmac
  closeDoor: false,
  initAtkIntent: 'ATTACK_INSIDE',
  attackerDrv: { arch: 'Late Braker', skill: 0.8, braking: 0.75, aggression: 0.85, composure: 0.7, patience: 0.35, consistency: 0.75, lineBias: 0 },
});

// Scenario 3: Shallow inside attacker brakes early enough to avoid locking up / spearing outside car
const s3 = runScenario({
  name: 'shallow-inside-braking',
  seed: 4203,
  backDist: 65,
  gapCars: 1.0,
  atkSpeedMul: 1.04,
  defSpeedMul: 0.96,
  defenderD: -2.0, // defender holds normal outside entry line
  closeDoor: false,
  initAtkIntent: 'ATTACK_INSIDE',
  attackerDrv: { arch: 'Balanced', skill: 0.85, braking: 0.85, aggression: 0.65, composure: 0.85, patience: 0.65, consistency: 0.85, lineBias: 0 },
  ticks: 100,
});

// Scenario 4: Trailing car executes wide-entry -> inside-exit two-phase SWITCHBACK against defending lead car
const s4 = runScenario({
  name: 'two-phase-switchback',
  seed: 4204,
  backDist: 75,
  gapCars: 1.8,
  atkSpeedMul: 1.02,
  defSpeedMul: 0.96,
  defenderD: 2.2, // defender covers inside line
  closeDoor: false,
  defendInside: true,
  initAtkIntent: 'DRAFTING',
  attackerDrv: { arch: 'Balanced', skill: 0.80, braking: 0.78, aggression: 0.60, composure: 0.80, patience: 0.75, consistency: 0.80, lineBias: 0 },
  ticks: 120,
});

console.log('Scenario 1:', JSON.stringify(s1));
console.log('Scenario 2:', JSON.stringify(s2));
console.log('Scenario 3:', JSON.stringify(s3));
console.log('Scenario 4:', JSON.stringify(s4));

assert.ok(s1.sawDoorCloseAbort || s1.switchbackTicks > 0, `Unfeasible divebomb should abort into SWITCHBACK, got intents=${s1.intents.join(',')}`);
assert.equal(s1.offTrackTicks, 0, `Unfeasible divebomb should not cut off-track, got ${s1.offTrackTicks} ticks`);
assert.ok(s2.attackInsideTicks > 0, `Feasible aggressive lunge should hold ATTACK_INSIDE, got intents=${s2.intents.join(',')}`);
assert.equal(s2.offTrackTicks, 0, `Feasible aggressive lunge should stick apex without going off-track, got ${s2.offTrackTicks} ticks`);
assert.ok(s3.maxShallowEntry > 0.25, `Shallow inside attacker should latch persistent shallowEntry > 0.25, got ${s3.maxShallowEntry}`);
assert.equal(s3.lockupTicks, 0, `High-composure shallow inside attacker should not lock up, got ${s3.lockupTicks} ticks`);
assert.equal(s3.atkDmg, 0, `Shallow inside attacker should not spear outside car (atkDmg=${s3.atkDmg}, defDmg=${s3.defDmg})`);
assert.equal(s3.offTrackTicks, 0, `Shallow inside attacker should stay on track, got ${s3.offTrackTicks} ticks`);
assert.ok(s4.sawWideToInside, `Trailing car should execute wide-entry -> inside-exit SWITCHBACK (p1=${s4.sbPhase1Ticks}, p2=${s4.sbPhase2Ticks}, wide=${s4.phase1WideTarget}, in=${s4.phase2InsideTarget})`);
assert.equal(s4.offTrackTicks, 0, `Two-phase switchback should stay on track, got ${s4.offTrackTicks} ticks`);

// Scenario 5: Silverstone Club non-pitting car stays on 'asphalt' (not 'pit') and does not spin
{
  for (const tierId of ['f2', 'gp']) {
    const rng = mulberry32(tierId === 'f2' ? 5101 : 5102);
    const tier = TIERS.find(t => t.id === tierId);
    const mk = (name, num) => ({
      name, num, c1: '#e3261b', c2: '#fff', team: 'T', st: { ...baseSt },
      drv: { arch: 'Balanced', skill: 0.78, braking: 0.78, aggression: 0.55, composure: 0.78, patience: 0.65, consistency: 0.80, lineBias: 0 },
    });
    const R = newRace(tier, TRACKS.silverstone, mk('P', 1), [mk('A', 2)], rng);
    grid(R, rng);
    R.state = 'racing';
    const G = R.G;
    const clubS = 0.9633 * G.L;
    assert.equal(surfaceAt(G, clubS, 3.3, idx(G, clubS), false), 'asphalt', `${tierId}: non-pitting car on Silverstone Club must be on asphalt`);
    assert.equal(surfaceAt(G, clubS, 3.3, idx(G, clubS), true), 'pit', `${tierId}: pitting car on Silverstone Club must still be on pit`);
    const car = R.cars[1];
    placeCar(R, R.cars[0], 0.40 * G.L, 0, 45, 'CLEAN_AIR');
    placeCar(R, car, 0.905 * G.L, lineAt(G, 0.905 * G.L), 48, 'CLEAN_AIR');
    let pitSurfTicks = 0, spinTicks = 0;
    for (let i = 0; i < 180; i++) {
      step(R, 0.05, rng);
      if (car.surface === 'pit') pitSurfTicks++;
      if (car.recState === 'OUT_OF_CONTROL' || Math.abs(car.beta || 0) > 0.50) spinTicks++;
    }
    assert.equal(pitSurfTicks, 0, `${tierId}: non-pitting car through Silverstone Vale/Club hit pit surface ${pitSurfTicks} ticks`);
    assert.equal(spinTicks, 0, `${tierId}: non-pitting car spun at Silverstone Vale/Club (${spinTicks} ticks)`);
  }
}

// Scenario 6: High-speed GP/F2 clean-air exit at Silverstone stays on track (|d| <= hw)
{
  for (const tierId of ['f2', 'gp']) {
    const rng = mulberry32(tierId === 'f2' ? 5201 : 5202);
    const tier = TIERS.find(t => t.id === tierId);
    const mk = (name, num) => ({
      name, num, c1: '#1b6be3', c2: '#fff', team: 'T', st: { ...baseSt },
      drv: { arch: 'Balanced', skill: 0.78, braking: 0.78, aggression: 0.60, composure: 0.78, patience: 0.60, consistency: 0.80, lineBias: 0 },
    });
    const R = newRace(tier, TRACKS.silverstone, mk('P', 1), [mk('A', 2)], rng);
    grid(R, rng);
    R.state = 'racing';
    const G = R.G;
    const car = R.cars[1];
    placeCar(R, R.cars[0], 0.55 * G.L, 0, 50, 'CLEAN_AIR');
    placeCar(R, car, 0.195 * G.L, lineAt(G, 0.195 * G.L), 45, 'CLEAN_AIR');
    let maxAbsD = 0;
    for (let i = 0; i < 90; i++) {
      step(R, 0.05, rng);
      if (Math.abs(car.d) > maxAbsD) maxAbsD = Math.abs(car.d);
    }
    assert.ok(maxAbsD <= G.hw, `${tierId}: clean-air Silverstone corner exit ran off-track (maxAbsD=${maxAbsD.toFixed(2)} > hw=${G.hw})`);
  }
}

// Scenario 7: Early spin detection (|beta| = 0.38) & sideways (90 deg) stopped-car avoidance
{
  const rng = mulberry32(5301);
  const tier = TIERS.find(t => t.id === 'gp');
  const mk = (name, num) => ({
    name, num, c1: '#e3261b', c2: '#fff', team: 'T', st: { ...baseSt },
    drv: { arch: 'Balanced', skill: 0.75, braking: 0.75, aggression: 0.55, composure: 0.75, patience: 0.65, consistency: 0.80, lineBias: 0 },
  });
  // 7a: Early spin onset (beta = 0.38, spinT = 0, recState = NORMAL) triggers immediate AVOIDING
  const R1 = newRace(tier, TRACKS.silverstone, mk('Lead', 1), [mk('Trail', 2)], rng);
  grid(R1, rng);
  R1.state = 'racing';
  const G1 = R1.G;
  const straightS = 0.24 * G1.L;
  placeCar(R1, R1.cars[0], straightS + 20, 0, 26, 'CLEAN_AIR');
  R1.cars[0].beta = 0.38;
  R1.cars[0].spinT = 0;
  R1.cars[0].recState = 'NORMAL';
  placeCar(R1, R1.cars[1], straightS, 0, 38, 'CLEAN_AIR');
  R1.cars[1].reactT = 0;
  think(R1, R1.cars[1], R1.cars, rng, R1.G.hw - R1.W * 0.72);
  assert.equal(R1.cars[1].intent, 'AVOIDING', `Early spin (|beta|=0.38) 20m ahead should trigger immediate AVOIDING, got ${R1.cars[1].intent}`);

  // 7b: Sideways (90 deg yaw) stopped car on racing line is cleared without clipping nose/tail
  const R2 = newRace(tier, TRACKS.silverstone, mk('Wreck', 1), [mk('Passer', 2)], rng);
  grid(R2, rng);
  R2.state = 'racing';
  const G2 = R2.G;
  const wreck = R2.cars[0], passer = R2.cars[1];
  placeCar(R2, wreck, straightS + 48, 0.5, 0, 'CLEAN_AIR');
  wreck.theta = pose(G2, straightS + 48, 0.5).a + Math.PI * 0.5;
  wreck.vx = 0; wreck.vy = 0; wreck.v = 0; wreck.vLon = 0; wreck.vLat = 0;
  wreck.recState = 'RECOVERING';
  placeCar(R2, passer, straightS, 0.5, 42, 'CLEAN_AIR');
  let sawAvoiding = false, passed = false;
  for (let i = 0; i < 80; i++) {
    // Keep sideways obstacle stationary for deterministic clearance test
    wreck.vx = 0; wreck.vy = 0; wreck.v = 0; wreck.vLon = 0; wreck.vLat = 0; wreck.omega = 0;
    wreck.theta = pose(G2, straightS + 48, 0.5).a + Math.PI * 0.5;
    step(R2, 0.05, rng);
    if (passer.intent === 'AVOIDING') sawAvoiding = true;
    if (passer.s > wreck.s + R2.L * 1.5) { passed = true; break; }
  }
  assert.ok(sawAvoiding, 'Trailing car should enter AVOIDING for sideways stopped car');
  assert.ok(passed, `Trailing car should pass sideways stopped car (passer.s=${passer.s.toFixed(1)}, wreck.s=${wreck.s.toFixed(1)})`);
  assert.equal(passer.damage, 0, `Trailing car should clear sideways car without clipping nose/tail (damage=${passer.damage})`);
}
console.log('divebomb-test PASS');
