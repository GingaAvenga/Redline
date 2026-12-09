import assert from 'node:assert/strict';
import { TIERS } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, step, deploySafetyCar, retire } from '../js/sim.js';
import { pose } from '../js/geometry.js';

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

function makeField(tierId, trackId, seed, nAi = 9) {
  const tier = TIERS.find(t => t.id === tierId);
  const track = TRACKS[trackId];
  const rng = mulberry32(seed);
  const p = { name: 'Player', num: 1, c1: '#e3261b', c2: '#fff', team: 'T', st: baseSt };
  const ai = Array.from({ length: nAi }, (_, i) => ({
    name: 'AI' + i, num: i + 2, c1: '#2563eb', c2: '#fff', team: 'T', st: baseSt,
  }));
  const R = newRace(tier, track, p, ai, rng);
  R.laps = 30;
  grid(R, rng);
  R.state = 'racing';
  return { R, rng };
}

function wrapA(a) {
  a = (a + Math.PI) % (2 * Math.PI);
  return a < 0 ? a + Math.PI : a - Math.PI;
}

// 1. Non-kart crash: SC pit-lane state machine, string stability, human behaviors, and bidirectional counter-flow tow truck
{
  const { R, rng } = makeField('f4', 'monza', 1001, 9);
  const G = R.G;
  assert.equal(R.incidentResponseMode, 'safety_car');
  assert.equal(R.scPhase, 'STANDBY_IN_PITS', 'SC must start in STANDBY_IN_PITS');
  assert.ok(R.scCar && R.scCar.standby && R.scCar.v === 0, 'SC must be parked in pits before deployment');
  assert.ok(Math.abs(R.scCar.d) > G.hw, 'Standby SC must be off the racing surface in pit lane');

  // Verify persistent per-driver caution preferences vary across drivers
  const gapPrefs = new Set(R.cars.map(c => c.scGapPref.toFixed(3)));
  assert.ok(gapPrefs.size >= 5, 'Expected distinct per-driver following distance preferences');

  // Race 12s, then crash a car near the final corner (shorter counter-flow from pit entry)
  for (let i = 0; i < 240; i++) step(R, 0.05, rng);
  const wreck = R.cars[4];
  const crashS = 0.94 * G.L;
  wreck.p = Math.floor(wreck.p) + 0.94;
  wreck.s = crashS;
  wreck.d = 0;
  wreck.v = 0; wreck.vx = 0; wreck.vy = 0;
  const psW = pose(G, crashS, 0);
  wreck.x = psW.x; wreck.y = psW.y; wreck.theta = psW.a;
  step(R, 0.01, rng);
  retire(R, wreck, 'Crash', rng, []);
  if (R.sc <= 0) deploySafetyCar(R, []);

  assert.equal(R.scPhase, 'DEPLOYING', 'SC must enter DEPLOYING from pits, never spawn mid-track');
  assert.ok(Math.abs(R.scCar.d) > G.hw, 'SC must still be in pit lane at the moment of deployment');

  const phases = new Set([R.scPhase]);
  let sawCounterFlowTruck = false;
  let sawTurnaround = false;
  let maxTurnStep = 0;
  let prevTruckTheta = null;
  let sawTruckClear = false;
  let scInWhileTruckOut = false;
  let sawScEnd = false;
  let restartReacts = [];
  let pacingSamples = 0, pacingBrakes = 0, pacingCoasts = 0;
  let sawWeave = false;

  for (let i = 0; i < 12000; i++) {
    const evs = step(R, 0.05, rng);
    phases.add(R.scPhase);
    for (const e of evs) {
      if (e.type === 'truckClear') sawTruckClear = true;
      if (e.type === 'scIn' && R.trucks.length > 0) scInWhileTruckOut = true;
      if (e.type === 'scEnd') {
        sawScEnd = true;
        restartReacts = R.cars.filter(c => !c.out && !c.done).map(c => c.restartReactT);
      }
    }
    if (R.trucks.length > 0) {
      const tr = R.trucks[0];
      if (tr.dir === -1 && tr.counterFlow) sawCounterFlowTruck = true;
      if (tr.state === 'turnaround') {
        sawTurnaround = true;
        if (prevTruckTheta != null) {
          const dTh = Math.abs(wrapA(tr.theta - prevTruckTheta));
          if (dTh > maxTurnStep) maxTurnStep = dTh;
        }
      }
      prevTruckTheta = tr.theta;
    } else {
      prevTruckTheta = null;
    }
    if (R.sc > 0 && (R.scPhase === 'PACING' || R.scPhase === 'PICKING_UP_FIELD')) {
      const act = R.cars.filter(c => !c.out && !c.done && c.pitState === 'none').sort((a, b) => b.p - a.p);
      for (let k = 1; k < act.length; k++) {
        const g = (act[k - 1].p - act[k].p) * G.L;
        if (g > R.L * 1.4 && g < R.L * 3.5 && act[k].v > 15 && G.cn[act[k].segIdx] < 0.08) {
          pacingSamples++;
          if (act[k].in.brk > 0.25) pacingBrakes++;
          if (act[k].in.thr < 0.05 && act[k].in.brk < 0.05) pacingCoasts++;
          if (Math.abs(act[k].laneOffTgt) > R.W * 0.45) sawWeave = true;
        }
      }
    }
    if (sawScEnd && R.scPhase === 'STANDBY_IN_PITS') break;
  }

  assert.ok(phases.has('DEPLOYING'), 'Expected DEPLOYING phase');
  assert.ok(phases.has('CATCHING_LEADER') || phases.has('PICKING_UP_FIELD'), 'Expected CATCHING_LEADER/PICKING_UP_FIELD phase');
  assert.ok(phases.has('PACING') || phases.has('RETURNING_TO_PITS'), 'Expected PACING/RETURNING_TO_PITS phase');
  assert.ok(sawScEnd, 'Expected caution to conclude with green flag (scEnd)');
  assert.equal(R.scPhase, 'STANDBY_IN_PITS', 'SC must return and park in STANDBY_IN_PITS');
  assert.ok(sawCounterFlowTruck, 'Expected tow truck to dispatch counter-flow (dir=-1) for final-corner wreck');
  assert.ok(sawTurnaround, 'Expected tow truck to execute physical turnaround');
  assert.ok(maxTurnStep < 0.35, `Expected smooth turnaround without 180-deg snap (maxTurnStep=${maxTurnStep.toFixed(3)} rad)`);
  assert.ok(sawTruckClear, 'Expected tow truck to clear the wrecked car');
  assert.equal(scInWhileTruckOut, false, 'SC must stay out until all recovery trucks are back in pits');
  const brakeFrac = pacingSamples > 0 ? pacingBrakes / pacingSamples : 0;
  assert.ok(brakeFrac < 0.08, `Expected string-stable coasting with minimal braking on straights (brakeFrac=${(brakeFrac * 100).toFixed(1)}%, samples=${pacingSamples})`);
  assert.ok(sawWeave, 'Expected drivers to weave/stagger on safe straights under SC');
  assert.ok(restartReacts.length >= 4 && Math.max(...restartReacts) - Math.min(...restartReacts) > 0.15,
    'Expected human reaction-time spread on green-flag restart');
  console.log(`1. Non-kart SC + counter-flow truck + string stability (brakeFrac=${(brakeFrac * 100).toFixed(1)}%, maxTurn=${maxTurnStep.toFixed(3)}rad): PASS`);
}

// 2. Non-kart crash near Turn 1: tow truck dispatches forward (dir = +1)
{
  const { R, rng } = makeField('f4', 'monza', 2002, 5);
  const G = R.G;
  for (let i = 0; i < 60; i++) step(R, 0.05, rng);
  const wreck = R.cars[2];
  const crashS = 0.06 * G.L;
  wreck.p = Math.floor(wreck.p) + 0.06;
  wreck.s = crashS; wreck.d = 0; wreck.v = 0; wreck.vx = 0; wreck.vy = 0;
  const psW = pose(G, crashS, 0);
  wreck.x = psW.x; wreck.y = psW.y; wreck.theta = psW.a;
  step(R, 0.01, rng);
  retire(R, wreck, 'Crash', rng, []);
  if (R.sc <= 0) deploySafetyCar(R, []);
  let fwdDir = 0;
  for (let i = 0; i < 40 && fwdDir === 0; i++) {
    step(R, 0.05, rng);
    if (R.trucks.length > 0) fwdDir = R.trucks[0].dir;
  }
  assert.equal(fwdDir, 1, 'Expected tow truck to dispatch forward (dir=+1) for Turn 1 wreck');
  console.log('2. Non-kart Turn 1 wreck dispatches forward tow truck (dir=+1): PASS');
}

// 3. Kart crash: no SC, no tow truck, marshals wave yellow and physically pull kart behind barrier
{
  const { R, rng } = makeField('kart', 'newcastle', 3003, 7);
  const G = R.G;
  assert.equal(R.incidentResponseMode, 'marshals');
  assert.equal(R.scCar, null, 'Kart series must have no Safety Car');
  assert.ok(R.marshalPosts.length >= 6, `Expected >=6 marshal posts, got ${R.marshalPosts.length}`);
  assert.ok(R.marshalPosts.every(p => p.marshals.length === 2), 'Each marshal post must have 2 marshals');

  for (let i = 0; i < 100; i++) step(R, 0.05, rng);
  const kart = R.cars[3];
  kart.v = 0; kart.vx = 0; kart.vy = 0; kart.d = 0.2;
  const psK = pose(G, kart.s, kart.d);
  kart.x = psK.x; kart.y = psK.y; kart.theta = psK.a;
  retire(R, kart, 'Crash', rng, []);
  deploySafetyCar(R, []); // must be a no-op in kart series

  let sawLocalYellow = false, sawYellowFlag = false, sawJogOut = false, sawPulling = false, sawJogBack = false, sawCleared = false;
  let maxKartStep = 0, prevX = kart.x, prevY = kart.y;
  for (let i = 0; i < 800; i++) {
    const evs = step(R, 0.05, rng);
    assert.equal(R.sc, 0, 'Kart series must never activate SC');
    assert.equal(R.scCar, null, 'Kart series must never spawn SC');
    assert.equal(R.trucks.length, 0, 'Kart series must never spawn tow trucks');
    if (R.localYellows.some(y => y.source === 'marshal')) sawLocalYellow = true;
    if (R.marshalPosts.some(p => p.flag === 'yellow' || p.flag === 'double_yellow')) sawYellowFlag = true;
    for (const p of R.marshalPosts) {
      for (const m of p.marshals) {
        if (m.state === 'jog_out') sawJogOut = true;
        if (m.state === 'pulling') sawPulling = true;
        if (m.state === 'jog_back') sawJogBack = true;
      }
    }
    const stepD = Math.hypot(kart.x - prevX, kart.y - prevY);
    if (kart.rec === 'marshal_pull' && stepD > maxKartStep) maxKartStep = stepD;
    prevX = kart.x; prevY = kart.y;
    if (evs.some(e => e.type === 'marshalClear' && e.c === kart)) sawCleared = true;
    if (sawCleared && R.marshalPosts.every(p => p.flag === 'green' && p.marshals.every(m => m.state === 'post'))) break;
  }

  assert.ok(sawLocalYellow, 'Expected marshal local yellow sector');
  assert.ok(sawYellowFlag, 'Expected marshal post to wave yellow/double_yellow flag');
  assert.ok(sawJogOut && sawPulling && sawJogBack, 'Expected marshals to jog out, pull kart, and jog back');
  assert.ok(sawCleared && kart.rec === 'done', 'Expected marshals to clear kart behind barrier');
  assert.ok(Math.abs(kart.d) > G.hw, `Expected kart behind barrier, got d=${kart.d.toFixed(2)}`);
  assert.ok(maxKartStep > 0.02 && maxKartStep < 0.25, `Expected continuous physical drag, not teleport (maxKartStep=${maxKartStep.toFixed(3)}m)`);
  assert.ok(R.marshalPosts.every(p => p.flag === 'green'), 'Expected all marshal flags to return to green after clearance');
  console.log(`3. Kart marshals (no SC/truck, yellow flag, physical drag maxStep=${maxKartStep.toFixed(3)}m): PASS`);
}

console.log('race-control-test: all assertions passed');
