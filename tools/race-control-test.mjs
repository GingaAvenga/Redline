import assert from 'node:assert/strict';
import { scTick } from '../js/sim-control.js';
import { TIERS } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, step, deploySafetyCar, retire } from '../js/sim.js';
import { pose, pitOffsetAt } from '../js/geometry.js';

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

// A limping car far behind cannot indefinitely extend an otherwise clear caution.
{
  const { R, rng } = makeField('gp', 'monza', 9, 1);
  deploySafetyCar(R);
  R.scPhase = 'PACING';
  R.scT = R.base * 3.1;
  R.cars[1].p = R.cars[0].p - 0.3;
  R.trucks.push({});
  scTick(R, R.cars, 0.01, [], rng);
  assert.equal(R.scPhase, 'PACING');
  R.trucks.length = 0;
  scTick(R, R.cars, 0.01, [], rng);
  assert.equal(R.scPhase, 'RETURNING_TO_PITS');
}

// With an unreachable leader and a clear circuit, recall through pit
// entry. Keep the caution while crews work or the leader can still catch up.
for (const scenario of ['clear', 'truck', 'marshal', 'closing', 'new leader']) {
  const { R, rng } = makeField('gt3', 'spa', 7, 2);
  deploySafetyCar(R);
  R.scPhase = 'CATCHING_LEADER';
  R.scT = R.base + 10;
  const lead = R.cars[0];
  lead.s = (R.scCar.s + R.G.L - 1500) % R.G.L;
  R.scPickup = { id: scenario === 'new leader' ? 1 : lead.id, t: 6, gap: scenario === 'closing' ? 3000 : 1550 };
  if (scenario === 'truck') R.trucks.push({ state: 'return' });
  if (scenario === 'marshal') R.cars[1].rec = 'marshal_pull';
  const events = [];
  scTick(R, [lead], .01, events, rng);
  assert.equal(events.some(e => e.type === 'scIn'), scenario === 'clear', scenario);
  assert.equal(R.scPhase, scenario === 'clear' ? 'RETURNING_TO_PITS' : 'CATCHING_LEADER');
  assert.equal(R.sc, 1, 'recall must not immediately return the field to green');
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
  let lastTowTruck = null, deliveredEntry = null;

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
      if (tr.state === 'tow') lastTowTruck = { s: tr.s, d: tr.d, v: tr.v };
      if (tr.state === 'turnaround') {
        sawTurnaround = true;
        if (prevTruckTheta != null) {
          const dTh = Math.abs(wrapA(tr.theta - prevTruckTheta));
          if (dTh > maxTurnStep) maxTurnStep = dTh;
        }
      }
      prevTruckTheta = tr.theta;
    } else {
      if (lastTowTruck && !deliveredEntry && wreck.rec === 'done') {
        deliveredEntry = { tr: lastTowTruck, car: { s: wreck.s, d: wreck.d, v: wreck.v } };
      }
      prevTruckTheta = null;
    }
    if (R.sc > 0 && (R.scPhase === 'PACING' || R.scPhase === 'PICKING_UP_FIELD')) {
      const act = R.cars.filter(c => !c.out && !c.done && c.pitState === 'none').sort((a, b) => b.p - a.p);
      for (let k = 1; k < act.length; k++) {
        const g = (act[k - 1].p - act[k].p) * G.L;
        if (g > R.L * 1.4 && g < R.L * 4.5 && act[k].v > 15 && G.cn[act[k].segIdx] < 0.08) {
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
  assert.ok(deliveredEntry, 'Expected pit-entry tow delivery to complete');
  {
    const pit = G.pit;
    const sRel = s => ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
    const wallAbs = G.hw + (Math.abs(pit.laneD) - pit.halfW - G.hw) * 0.5;
    const laneAbs = Math.abs(pit.laneD);
    const trS = sRel(deliveredEntry.tr.s), carS = sRel(deliveredEntry.car.s);
    assert.ok(trS >= pit.limitStartS + 2 && trS <= pit.limitEndS - 2, `Pit-entry truck must be inside pit wall span, got sRel=${trS.toFixed(1)}`);
    assert.ok(carS >= pit.limitStartS + 2 && carS <= pit.limitEndS - 2, `Pit-entry towed car must be inside pit wall span, got sRel=${carS.toFixed(1)}`);
    assert.ok(deliveredEntry.tr.d * pit.side > wallAbs + 0.5 && deliveredEntry.tr.d * pit.side >= laneAbs, `Pit-entry truck must be behind pit wall and off fast lane, got d=${deliveredEntry.tr.d.toFixed(2)}`);
    assert.ok(deliveredEntry.car.d * pit.side > wallAbs + 0.5 && deliveredEntry.car.d * pit.side >= laneAbs, `Pit-entry towed car must be behind pit wall and off fast lane, got d=${deliveredEntry.car.d.toFixed(2)}`);
    // lastTowTruck is sampled one 0.05s outer step before delivery (which requires tr.v < 0.3); allow one tick of full braking
    assert.ok(deliveredEntry.tr.v < 1.1 && deliveredEntry.car.v < 0.6, `Expected stopped handoff in pit bay, got tr.v=${deliveredEntry.tr.v.toFixed(2)} car.v=${deliveredEntry.car.v.toFixed(2)}`);
  }
  assert.equal(scInWhileTruckOut, false, 'SC must stay out until all recovery trucks are back in pits');
  const brakeFrac = pacingSamples > 0 ? pacingBrakes / pacingSamples : 0;
  assert.ok(brakeFrac < 0.12, `Expected string-stable coasting with minimal braking on straights (brakeFrac=${(brakeFrac * 100).toFixed(1)}%, samples=${pacingSamples})`);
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
  // Recall the truck mid-dispatch and verify return state parks inside the pit bay behind the pit wall
  for (let i = 0; i < 160; i++) step(R, 0.05, rng);
  assert.ok(R.trucks.length > 0, 'Expected dispatched truck before recall');
  const retId = R.trucks[0].id;
  R.trucks[0].state = 'return';
  R.trucks[0].hooked = false;
  let lastRetTr = null, retDone = false;
  for (let i = 0; i < 2000; i++) {
    step(R, 0.05, rng);
    const tr = R.trucks.find(t => t.id === retId);
    if (tr) {
      lastRetTr = { s: tr.s, d: tr.d, v: tr.v };
    } else {
      retDone = true;
      break;
    }
  }
  assert.ok(retDone && lastRetTr, 'Expected recalled truck to return and park inside pit bay');
  {
    const pit = G.pit;
    const sRel = s => ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
    const wallAbs = G.hw + (Math.abs(pit.laneD) - pit.halfW - G.hw) * 0.5;
    const laneAbs = Math.abs(pit.laneD);
    const trS = sRel(lastRetTr.s);
    assert.ok(trS >= pit.limitStartS + 2 && trS <= pit.limitEndS - 2, `Returned truck must be inside pit wall span, got sRel=${trS.toFixed(1)}`);
    assert.ok(lastRetTr.d * pit.side > wallAbs + 0.5 && lastRetTr.d * pit.side >= laneAbs, `Returned truck must be behind pit wall and off fast lane, got d=${lastRetTr.d.toFixed(2)}`);
    assert.ok(lastRetTr.v < 0.8, `Returned truck must stop in bay before despawn, got v=${lastRetTr.v.toFixed(2)}`);
  }
  console.log('2. Non-kart Turn 1 wreck dispatches forward (dir=+1) and return parks inside pit bay: PASS');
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

// 4. Phase 1: Wall-pinned stranded car staging, reverse-align, smooth winch-in, and delivery
{
  const { R, rng } = makeField('f4', 'monza', 2026, 6);
  const G = R.G;
  for (let i = 0; i < 160; i++) step(R, 0.05, rng);
  const wreck = R.cars[3];
  const crashS = 0.08 * G.L;
  const seg = Math.floor(crashS / G.ds) % G.N;
  const wPos = G.wallPos?.[seg] ?? R.wall;
  const wallD = wPos - R.W * 0.55;
  wreck.p = Math.floor(wreck.p) + 0.08;
  wreck.s = crashS;
  wreck.d = wallD;
  wreck.v = 0; wreck.vx = 0; wreck.vy = 0;
  const psW = pose(G, crashS, wallD);
  wreck.x = psW.x; wreck.y = psW.y; wreck.theta = psW.a + 0.7; // angled against barrier
  step(R, 0.01, rng);
  retire(R, wreck, 'Crash', rng, []);
  if (R.sc <= 0) deploySafetyCar(R, []);

  let sawHooked = false, sawTow = false, sawDelivered = false;
  let hookDistAtAttach = Infinity;
  let workEntryV = null, workEntryDist = null, workEntryErr = null, crewWhileMoving = false;
  let winchShortened = false, prevCableLen = null;
  let lastTowTr = null, deliveredExit = null;
  for (let i = 0; i < 7000; i++) {
    step(R, 0.05, rng);
    const tr = R.trucks.find(t => t.targetCarId === wreck.id);
    if (tr) {
      if (tr.state === 'work' && workEntryV === null) {
        workEntryV = tr.v;
        workEntryDist = tr.cableDist;
        const boomX = tr.x + Math.cos(tr.theta) * tr.boomLocalX;
        const boomY = tr.y + Math.sin(tr.theta) * tr.boomLocalX;
        workEntryErr = Math.abs(wrapA(Math.atan2(tr.attachY - boomY, tr.attachX - boomX) - (tr.theta + Math.PI)));
      }
      if (tr.state === 'work' && tr.crewProg > 0 && Math.abs(tr.v) >= 0.25) crewWhileMoving = true;
      if (tr.hooked && !sawHooked) {
        sawHooked = true;
        hookDistAtAttach = tr.cableDist;
      }
      if (tr.state === 'tow') {
        sawTow = true;
        lastTowTr = { s: tr.s, d: tr.d, v: tr.v };
        if (prevCableLen !== null && tr.cableLen < prevCableLen - 1e-4) winchShortened = true;
        prevCableLen = tr.cableLen;
      }
    }
    if (sawTow && wreck.rec === 'done') {
      sawDelivered = true;
      deliveredExit = { tr: lastTowTr, car: { s: wreck.s, d: wreck.d, v: wreck.v } };
      break;
    }
  }
  assert.ok(sawHooked, 'Expected tow truck to hitch onto wall-pinned car');
  assert.ok(workEntryV !== null && Math.abs(workEntryV) < 0.25, `Expected truck stopped at work entry, got v=${workEntryV}`);
  assert.ok(!crewWhileMoving, 'Crew must never exit (crewProg > 0) while truck is moving');
  assert.ok(workEntryDist <= R.L * 0.72, `Expected tight bumper distance at work entry, got ${workEntryDist?.toFixed(2)}m`);
  assert.ok(workEntryErr <= 0.28, `Expected aligned rear heading at work entry, got ${workEntryErr?.toFixed(3)}rad`);
  assert.ok(sawTow && sawDelivered && deliveredExit?.tr, 'Expected tow truck to tow and deliver wall-pinned car to pits');
  {
    const pit = G.pit;
    const sRel = s => ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
    const wallAbs = G.hw + (Math.abs(pit.laneD) - pit.halfW - G.hw) * 0.5;
    const laneAbs = Math.abs(pit.laneD);
    const trS = sRel(deliveredExit.tr.s), carS = sRel(deliveredExit.car.s);
    assert.ok(trS >= pit.limitStartS + 2 && trS <= pit.limitEndS - 2, `Pit-exit truck must be well past green line behind pit wall, got sRel=${trS.toFixed(1)} (limitEndS=${pit.limitEndS.toFixed(1)})`);
    assert.ok(carS >= pit.limitStartS + 2 && carS <= pit.limitEndS - 2, `Pit-exit towed car must be well past green line behind pit wall, got sRel=${carS.toFixed(1)} (limitEndS=${pit.limitEndS.toFixed(1)})`);
    assert.ok(deliveredExit.tr.d * pit.side > wallAbs + 0.5 && deliveredExit.tr.d * pit.side >= laneAbs, `Pit-exit truck must be behind pit wall and off fast lane, got d=${deliveredExit.tr.d.toFixed(2)}`);
    assert.ok(deliveredExit.car.d * pit.side > wallAbs + 0.5 && deliveredExit.car.d * pit.side >= laneAbs, `Pit-exit towed car must be behind pit wall and off fast lane, got d=${deliveredExit.car.d.toFixed(2)}`);
    assert.ok(deliveredExit.tr.v < 1.0 && deliveredExit.car.v < 0.6, `Expected stopped handoff in pit bay, got tr.v=${deliveredExit.tr.v.toFixed(2)} car.v=${deliveredExit.car.v.toFixed(2)}`);
  }
  console.log(`4. Phase 1 wall-pinned recovery (workEntry rDist=${workEntryDist.toFixed(2)}m, hErr=${workEntryErr.toFixed(3)}rad, v=${workEntryV.toFixed(2)}, winch=${winchShortened}): PASS`);
}

// 5. Phase 2: Dynamic recovery hazard zones, local yellow speed cap, no-overtaking, and corridor shift
{
  const { R, rng } = makeField('f4', 'monza', 3033, 8);
  const G = R.G;
  for (let i = 0; i < 200; i++) step(R, 0.05, rng);
  const wreck = R.cars[4];
  const crashS = 0.94 * G.L;
  wreck.p = Math.floor(wreck.p) + 0.94;
  wreck.s = crashS;
  wreck.d = G.hw * 0.45;
  wreck.v = 0; wreck.vx = 0; wreck.vy = 0;
  const psW = pose(G, crashS, wreck.d);
  wreck.x = psW.x; wreck.y = psW.y; wreck.theta = psW.a;
  // Place an approaching car 600m upstream so it arrives as the truck is actively working on track
  const appCar = R.cars[1];
  const appS = (crashS - 600 + G.L) % G.L;
  appCar.s = appS; appCar.d = wreck.d; appCar.p = Math.floor(appCar.p) + appS / G.L;
  const psA = pose(G, appS, appCar.d);
  appCar.x = psA.x; appCar.y = psA.y; appCar.theta = psA.a;
  appCar.vx = Math.cos(psA.a) * 25; appCar.vy = Math.sin(psA.a) * 25; appCar.v = 25;
  step(R, 0.01, rng);
  retire(R, wreck, 'Crash', rng, []);
  if (R.sc <= 0) deploySafetyCar(R, []);

  let sawHazardZone = false, sawRecoveryYellow = false, sawCorridorShift = false;
  let overtakeInRecoveryYellow = false;
  for (let i = 0; i < 3000; i++) {
    step(R, 0.05, rng);
    if (R.hazardZones && R.hazardZones.length > 0) sawHazardZone = true;
    const recYellows = (R.localYellows || []).filter(y => y.source === 'recovery');
    if (recYellows.length > 0) {
      sawRecoveryYellow = true;
      const hz = R.hazardZones[0];
      for (const c of R.cars) {
        if (c.out || c.done || c.pitState !== 'none') continue;
        let ds = hz.s - c.s;
        if (ds < -G.L * 0.5) ds += G.L;
        else if (ds > G.L * 0.5) ds -= G.L;
        if (ds > 0 && ds < hz.warnR) {
          if (c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'SWITCHBACK') {
            overtakeInRecoveryYellow = true;
          }
          if (ds < 80 && Math.sign(c.d - (hz.dMin + hz.dMax) * 0.5) === hz.safeSide) {
            sawCorridorShift = true;
          }
        }
      }
    }
    if (sawHazardZone && sawRecoveryYellow && sawCorridorShift && i > 800) break;
  }
  assert.ok(sawHazardZone, 'Expected R.hazardZones to be populated for active tow truck');
  assert.ok(sawRecoveryYellow, 'Expected source=recovery local yellow while tow truck is on track');
  assert.ok(!overtakeInRecoveryYellow, 'Racing AI must not initiate overtakes inside recovery local yellow');
  assert.ok(sawCorridorShift, 'Expected approaching racing AI to shift into safe corridor');
  console.log('5. Phase 2 recovery hazard zones, local yellow no-overtaking & corridor shift: PASS');
}

// 6. Safety Car and following pack avoid an on-track wreck before any tow truck arrives
{
  const { R, rng } = makeField('f4', 'monza', 4044, 5);
  const G = R.G;
  R.t = 10;
  deploySafetyCar(R, []);
  R.scPhase = 'PACING';
  R.scT = 5;
  const sc = R.scCar;
  const scStartS = 0.02 * G.L;
  const scStartP = 1 + scStartS / G.L;
  const psSc = pose(G, scStartS, 0);
  sc.standby = false;
  sc.pitting = false;
  sc.s = scStartS; sc.d = 0; sc.p = scStartP; sc.segIdx = Math.floor(scStartS / G.ds) % G.N;
  sc.x = psSc.x; sc.y = psSc.y; sc.theta = psSc.a;
  sc.v = R.scPaceV; sc.vLon = R.scPaceV; sc.vLat = 0;
  sc.vx = Math.cos(psSc.a) * R.scPaceV; sc.vy = Math.sin(psSc.a) * R.scPaceV;
  sc.omega = 0; sc.dTgt = 0; sc.vTgtS = R.scPaceV;

  // Place a wrecked/stopped car in the middle of the track 220m ahead of the Safety Car
  const wreck = R.cars[R.cars.length - 1];
  const crashS = (scStartS + 220) % G.L;
  const psW = pose(G, crashS, 0);
  wreck.out = true;
  wreck.rec = 'wait';
  wreck.recT = 0;
  wreck.s = crashS; wreck.d = 0; wreck.p = 1 + crashS / G.L; wreck.segIdx = Math.floor(crashS / G.ds) % G.N;
  wreck.x = psW.x; wreck.y = psW.y; wreck.theta = psW.a;
  wreck.v = 0; wreck.vx = 0; wreck.vy = 0; wreck.vLon = 0; wreck.vLat = 0;

  // Queue the active pack cleanly behind the Safety Car on centerline
  const pack = R.cars.filter(c => c !== wreck);
  for (let k = 0; k < pack.length; k++) {
    const c = pack[k];
    const sC = (scStartS - (k + 1) * R.L * 3.0 + G.L) % G.L;
    const psC = pose(G, sC, 0);
    c.s = sC; c.d = 0; c.p = scStartP - ((k + 1) * R.L * 3.0) / G.L; c.segIdx = Math.floor(sC / G.ds) % G.N;
    c.x = psC.x; c.y = psC.y; c.theta = psC.a;
    c.v = R.scPaceV; c.vLon = R.scPaceV; c.vLat = 0;
    c.vx = Math.cos(psC.a) * R.scPaceV; c.vy = Math.sin(psC.a) * R.scPaceV;
    c.omega = 0; c.laneOffTgt = 0;
  }

  let sawPreTruckHazard = false;
  let scMinLatAtWreck = Infinity;
  let scPassed = false;
  const packPassed = new Set();
  const packMinLatAtWreck = new Map();
  let wreckCollisions = 0;

  for (let i = 0; i < 1200; i++) {
    // Keep tow trucks un-dispatched for this test so we isolate pre-truck wreck avoidance
    R.trucks.length = 0;
    const evs = step(R, 0.05, rng);
    if (i === 0 && R.hazardZones && R.hazardZones.length > 0) sawPreTruckHazard = true;
    for (const e of evs) {
      if ((e.type === 'hit' || e.type === 'crash') && (e.a === wreck || e.b === wreck || e.c === wreck)) {
        wreckCollisions++;
      }
    }
    let gSc = crashS - sc.s;
    if (gSc < -G.L * 0.5) gSc += G.L;
    else if (gSc > G.L * 0.5) gSc -= G.L;
    if (Math.abs(gSc) < R.L * 1.2) {
      scMinLatAtWreck = Math.min(scMinLatAtWreck, Math.abs(sc.d - wreck.d));
    }
    if (gSc < -20 && gSc > -200) scPassed = true;

    for (const c of pack) {
      let gC = crashS - c.s;
      if (gC < -G.L * 0.5) gC += G.L;
      else if (gC > G.L * 0.5) gC -= G.L;
      if (Math.abs(gC) < R.L * 1.2) {
        const prev = packMinLatAtWreck.get(c.id) ?? Infinity;
        packMinLatAtWreck.set(c.id, Math.min(prev, Math.abs(c.d - wreck.d)));
      }
      if (gC < -20 && gC > -200) packPassed.add(c.id);
    }
    if (scPassed && packPassed.size === pack.length) break;
  }

  assert.ok(sawPreTruckHazard, 'Expected R.hazardZones to include on-track wreck before any tow truck arrives');
  assert.ok(scPassed, 'Expected Safety Car to pass the wreck');
  assert.ok(scMinLatAtWreck > R.W * 1.05, `Expected Safety Car to shift into open corridor past wreck, min lat clearance=${scMinLatAtWreck.toFixed(2)}m`);
  assert.equal(packPassed.size, pack.length, `Expected all ${pack.length} following cars to pass the wreck, got ${packPassed.size}`);
  for (const c of pack) {
    const clr = packMinLatAtWreck.get(c.id) ?? 0;
    assert.ok(clr > R.W * 0.95, `Expected car ${c.id} to shift into open corridor past wreck, min lat clearance=${clr.toFixed(2)}m`);
  }
  assert.equal(wreckCollisions, 0, `Expected zero collisions with wreck, got ${wreckCollisions}`);
  console.log(`6. Pre-truck SC & pack wreck avoidance (scClr=${scMinLatAtWreck.toFixed(2)}m, minPackClr=${Math.min(...packMinLatAtWreck.values()).toFixed(2)}m): PASS`);
}

// 7. Dual tow-truck passing & pit-throat yielding: Truck 1 towing in while Truck 2 dispatches enroute in same corridor
{
  const { R, rng } = makeField('f4', 'monza', 5055, 6);
  const G = R.G;
  for (let i = 0; i < 120; i++) step(R, 0.05, rng);

  const wreck1 = R.cars[3];
  const s1 = 0.065 * G.L;
  const ps1 = pose(G, s1, G.pitSide * G.hw * 0.65);
  wreck1.p = Math.floor(wreck1.p) + 0.065;
  wreck1.s = s1; wreck1.d = G.pitSide * G.hw * 0.65;
  wreck1.x = ps1.x; wreck1.y = ps1.y; wreck1.theta = ps1.a;
  wreck1.v = 0; wreck1.vx = 0; wreck1.vy = 0;
  step(R, 0.01, rng);
  retire(R, wreck1, 'Crash', rng, []);
  if (R.sc <= 0) deploySafetyCar(R, []);

  const wreck2 = R.cars[4];
  let dispatched2 = false;
  let sawConcurrent = false;
  let truckCollisions = 0;
  let minTruckDist = Infinity;
  const truckHalfL = Math.max(2.3, R.L * 0.54);
  const truckHalfW = Math.max(1.05, R.W * 0.56);

  for (let i = 0; i < 9000; i++) {
    step(R, 0.05, rng);
    const t1 = R.trucks.find(t => t.targetCarId === wreck1.id);
    if (!dispatched2 && t1 && t1.state === 'tow') {
      // Dispatch Truck 2 enroute through the same pit-exit / track corridor while Truck 1 is towing back
      dispatched2 = true;
      const s2 = 0.085 * G.L;
      const ps2 = pose(G, s2, G.pitSide * G.hw * 0.6);
      wreck2.p = Math.floor(wreck2.p) + 0.085;
      wreck2.s = s2; wreck2.d = G.pitSide * G.hw * 0.6;
      wreck2.x = ps2.x; wreck2.y = ps2.y; wreck2.theta = ps2.a;
      wreck2.v = 0; wreck2.vx = 0; wreck2.vy = 0;
      retire(R, wreck2, 'Crash', rng, []);
    }
    if (R.trucks.length === 2) {
      const [a, b] = R.trucks;
      if ((a.state === 'tow' && b.state === 'enroute') || (b.state === 'tow' && a.state === 'enroute')) {
        sawConcurrent = true;
      }
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (dist < minTruckDist) minTruckDist = dist;
      let ds = Math.abs(a.s - b.s);
      if (ds > G.L * 0.5) ds = G.L - ds;
      const dd = Math.abs(a.d - b.d);
      if (ds < truckHalfL * 1.95 && dd < truckHalfW * 1.95) {
        truckCollisions++;
      }
    }
    if (dispatched2 && wreck1.rec === 'done' && wreck2.rec === 'done' && R.trucks.length === 0) break;
  }

  assert.ok(dispatched2, 'Expected Wreck 2 to be dispatched while Truck 1 was towing');
  assert.ok(sawConcurrent, 'Expected Truck 1 (tow) and Truck 2 (enroute) to be active concurrently');
  assert.equal(truckCollisions, 0, `Expected zero truck-to-truck collisions, got ${truckCollisions} (minDist=${minTruckDist.toFixed(2)}m)`);
  assert.equal(wreck1.rec, 'done', `Expected Wreck 1 recovery to complete, got rec=${wreck1.rec}`);
  assert.equal(wreck2.rec, 'done', `Expected Wreck 2 recovery to complete, got rec=${wreck2.rec}`);
  assert.equal(R.trucks.length, 0, `Expected all tow trucks to return home cleanly, got ${R.trucks.length} remaining`);
  console.log(`7. Dual tow-truck passing & pit-throat yield (minDist=${minTruckDist.toFixed(2)}m, collisions=0): PASS`);
}

// 8. Safety Car queue spacing & zero rear-end collisions through heavy braking corners
{
  const { R, rng } = makeField('f4', 'monza', 2026, 9);
  const G = R.G;
  // Race 2s off the line so the pack is moving toward pit exit, then deploy SC right ahead of the leader
  for (let i = 0; i < 40; i++) step(R, 0.05, rng);
  if (R.sc <= 0) deploySafetyCar(R, []);
  assert.ok(R.sc > 0, 'Expected Safety Car to be active');

  let scRearEnds = 0;
  let carRearEnds = 0;
  let minScBumperGap = Infinity;
  let minCarBumperGap = Infinity;
  let queuedSamples = 0;

  // Keep SC out for ~2.5 laps (prevent early recall by holding scT < 8 or pacing)
  // Step for 3600 ticks (180s = ~2.5 SC laps at Monza)
  const startLeadP = Math.max(...R.cars.map(c => c.p));
  for (let i = 0; i < 3600; i++) {
    // Keep SC in PACING for at least 2 full laps after deployment so we test multiple heavy braking corners
    const leadP = Math.max(...R.cars.filter(c => !c.out && !c.done).map(c => c.p));
    if (R.scPhase === 'PACING' && leadP - startLeadP < 2.2) {
      R.scT = Math.min(R.scT, 6.0);
    }
    step(R, 0.05, rng);
    if (R.sc <= 0) break;

    const sc = R.scCar;
    const act = R.cars.filter(c => !c.out && !c.done && c.pitState === 'none').sort((a, b) => b.p - a.p);
    if (sc && !sc.standby && R.scPhase !== 'DEPLOYING' && act.length > 0) {
      const lead = act[0];
      let dsSc = sc.s - lead.s;
      if (dsSc < -G.L * 0.5) dsSc += G.L;
      else if (dsSc > G.L * 0.5) dsSc -= G.L;
      const bumperSc = dsSc - R.L;
      if (dsSc > -R.L && dsSc < R.L * 10) {
        if (bumperSc < minScBumperGap) minScBumperGap = bumperSc;
        if (bumperSc <= 0 && Math.abs(sc.d - lead.d) < R.W * 1.05) scRearEnds++;
      }
      if (R.scPhase === 'PICKING_UP_FIELD' || R.scPhase === 'PACING') {
        for (let k = 1; k < act.length; k++) {
          const front = act[k - 1], back = act[k];
          const g = (front.p - back.p) * G.L;
          if (g > -R.L && g < R.L * 8) {
            const bumper = g - R.L;
            queuedSamples++;
            if (bumper < minCarBumperGap) minCarBumperGap = bumper;
            if (bumper <= 0 && Math.abs(front.d - back.d) < R.W * 1.05) carRearEnds++;
          }
        }
      }
    }
  }

  assert.ok(queuedSamples > 500, `Expected substantial SC queue samples, got ${queuedSamples}`);
  assert.equal(scRearEnds, 0, `Expected zero car-to-SC rear-end collisions, got ${scRearEnds} (minScBumperGap=${minScBumperGap.toFixed(2)}m)`);
  assert.equal(carRearEnds, 0, `Expected zero car-to-car rear-end collisions in SC queue, got ${carRearEnds} (minCarBumperGap=${minCarBumperGap.toFixed(2)}m)`);
  assert.ok(minScBumperGap > 0.8, `Expected safe positive leader-to-SC bumper gap, got ${minScBumperGap.toFixed(2)}m`);
  assert.ok(minCarBumperGap > 0.4, `Expected safe positive car-to-car bumper gap in SC queue, got ${minCarBumperGap.toFixed(2)}m`);
  console.log(`8. SC queue spacing & zero rear-ends (minScGap=${minScBumperGap.toFixed(2)}m, minCarGap=${minCarBumperGap.toFixed(2)}m, samples=${queuedSamples}): PASS`);
}

// 9. Pit-entry & pit-lane stranded car: short forward recovery along pit lane (no full lap) and clean bay handoff
for (const scenario of [
  { name: 'pit-entry', sRelFn: pit => (pit.entryStartS + pit.limitStartS) * 0.5, dFn: (G, sr) => pitOffsetAt(G, sr), seed: 6061 },
  { name: 'pit-lane-start', sRelFn: pit => pit.limitStartS + 15, dFn: G => G.pit.fastD, seed: 6062 },
]) {
  const { R, rng } = makeField('f4', 'monza', scenario.seed, 5);
  const G = R.G, pit = G.pit;
  const sRelOf = s => ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
  const modL = x => ((x % G.L) + G.L) % G.L;
  for (let i = 0; i < 80; i++) step(R, 0.05, rng);

  const wreck = R.cars[3];
  const wreckSRel = scenario.sRelFn(pit);
  const wreckS = modL(wreckSRel);
  const wreckD = scenario.dFn(G, wreckSRel);
  const psW = pose(G, wreckS, wreckD);
  wreck.p = Math.floor(wreck.p) + wreckS / G.L;
  wreck.s = wreckS; wreck.d = wreckD;
  wreck.x = psW.x; wreck.y = psW.y; wreck.theta = psW.a;
  wreck.v = 0; wreck.vx = 0; wreck.vy = 0;
  step(R, 0.01, rng);
  retire(R, wreck, 'Crash', rng, []);
  if (R.sc <= 0) deploySafetyCar(R, []);

  let sawDispatch = false, sawCounterFlow = false, leftPitCorridor = false;
  let sawHooked = false, sawTow = false, delivered = null;
  let truckDist = 0, prevX = null, prevY = null, lastTowTr = null;
  for (let i = 0; i < 4000; i++) {
    step(R, 0.05, rng);
    const tr = R.trucks.find(t => t.targetCarId === wreck.id);
    if (tr) {
      if (!sawDispatch) {
        sawDispatch = true;
        assert.equal(tr.dir, 1, `Expected forward dispatch (dir=+1) for ${scenario.name}, got ${tr.dir}`);
        assert.equal(tr.retDir, 1, `Expected forward return (retDir=+1) for ${scenario.name}, got ${tr.retDir}`);
      }
      if (tr.counterFlow || tr.dir < 0) sawCounterFlow = true;
      const trSRel = sRelOf(tr.s);
      if (trSRel < pit.entryStartS - 45 || trSRel > pit.exitEndS + 10) leftPitCorridor = true;
      if (prevX !== null) truckDist += Math.hypot(tr.x - prevX, tr.y - prevY);
      prevX = tr.x; prevY = tr.y;
      if (tr.hooked) sawHooked = true;
      if (tr.state === 'tow') {
        sawTow = true;
        lastTowTr = { s: tr.s, d: tr.d, v: tr.v };
      }
    } else if (sawTow && wreck.rec === 'done') {
      delivered = { tr: lastTowTr, car: { s: wreck.s, d: wreck.d, v: wreck.v } };
      break;
    }
  }

  assert.ok(sawDispatch && sawHooked && sawTow, `Expected full tow recovery for ${scenario.name}`);
  assert.equal(sawCounterFlow, false, `Expected no counter-flow driving for ${scenario.name}`);
  assert.equal(leftPitCorridor, false, `Expected tow truck to stay in pit corridor (no full-lap detour) for ${scenario.name}`);
  assert.ok(truckDist > 20 && truckDist < G.L * 0.12, `Expected short recovery distance (<12% of lap) for ${scenario.name}, got ${truckDist.toFixed(1)}m / ${G.L.toFixed(1)}m`);
  assert.ok(delivered?.tr, `Expected pit-bay handoff to complete for ${scenario.name}`);
  {
    const wallAbs = G.hw + (Math.abs(pit.laneD) - pit.halfW - G.hw) * 0.5;
    const laneAbs = Math.abs(pit.laneD);
    const trS = sRelOf(delivered.tr.s), carS = sRelOf(delivered.car.s);
    assert.ok(trS >= pit.limitStartS + 2 && trS <= pit.limitEndS - 2, `${scenario.name}: truck must be inside pit wall span, got sRel=${trS.toFixed(1)}`);
    assert.ok(carS >= pit.limitStartS + 2 && carS <= pit.limitEndS - 2, `${scenario.name}: towed car must be inside pit wall span, got sRel=${carS.toFixed(1)}`);
    assert.ok(delivered.tr.d * pit.side > wallAbs + 0.5 && delivered.tr.d * pit.side >= laneAbs, `${scenario.name}: truck must be behind pit wall and off fast lane, got d=${delivered.tr.d.toFixed(2)}`);
    assert.ok(delivered.car.d * pit.side > wallAbs + 0.5 && delivered.car.d * pit.side >= laneAbs, `${scenario.name}: towed car must be behind pit wall and off fast lane, got d=${delivered.car.d.toFixed(2)}`);
    assert.ok(delivered.tr.v < 1.0 && delivered.car.v < 0.6, `${scenario.name}: expected stopped handoff, got tr.v=${delivered.tr.v.toFixed(2)} car.v=${delivered.car.v.toFixed(2)}`);
  }
  console.log(`9. Short ${scenario.name} recovery (dist=${truckDist.toFixed(1)}m / ${G.L.toFixed(0)}m, no full lap): PASS`);
}

// 10. Tiered neutralization: single stranded car -> VSC + trackside marshal extraction; 2+ cars or narrow street -> Full SC
{
  const { R, rng } = makeField('f4', 'spa', 2026, 11);
  const G = R.G;
  // Place a green, spaced field on the preceding sector. A free-running
  // start can already have a wreck under recovery before the injected crash.
  for (const c of R.cars) {
    c.p = 0.32 - c.gridPos * 6 * R.L / G.L;
    c.d = 0;
    c.v = R.k * 0.55;
  }
  step(R, 0.05, rng);
  assert.ok(!R.sc && !R.vsc && R.cars.every(c => !c.out));
  const w = R.cars[6], sW = 0.5 * G.L;
  w.p = Math.floor(w.p) + 0.5; w.s = sW; w.d = 2.0; w.v = 0; w.vx = 0; w.vy = 0;
  const ps = pose(G, sW, w.d); w.x = ps.x; w.y = ps.y; w.theta = ps.a;
  const ev0 = [];
  retire(R, w, 'Crash', rng, ev0);
  assert.equal(R.vsc, 1, 'Single stranded car on Spa must deploy VSC');
  assert.equal(R.sc, 0, 'Single stranded car on Spa must not deploy Full SC');
  assert.ok(ev0.some(e => e.type === 'vsc'), 'Must emit vsc event');

  const t0 = R.t;
  let sawClear = false, sawEnding = false, sawEnd = false, tClear = 0, tEnding = 0, tEnd = 0, contacts = 0, maxVscV = 0;
  for (let i = 0; i < 1600; i++) {
    const evs = step(R, 0.05, rng);
    const dt = R.t - t0;
    for (const e of evs) {
      if (e.type === 'marshalClear' && e.c === w) { sawClear = true; tClear = dt; }
      if (e.type === 'vscEnding') { sawEnding = true; tEnding = dt; }
      if (e.type === 'vscEnd') { sawEnd = true; tEnd = dt; }
      if (e.type === 'contact' && R.vsc > 0 && e.a !== w && e.b !== w) contacts++;
    }
    if (R.vsc === 1 && dt > 5.0 && dt < 12.0) {
      for (const c of R.cars) if (!c.out && !c.done) maxVscV = Math.max(maxVscV, c.v);
    }
    if (sawEnd) break;
  }
  const wallLocal = (w.d >= 0 ? G.wallPos?.[w.segIdx] : G.wallNeg?.[w.segIdx]) ?? R.wall;
  assert.ok(sawClear && Math.abs(w.d) >= wallLocal + R.W * 0.8, 'Marshals must extract car behind barrier');
  assert.ok(sawEnding && sawEnd && R.vsc === 0, 'VSC must warn and resume green cleanly');
  assert.ok(tClear >= 8 && tClear <= 28, `Expected ~15-25s marshal extraction, got ${tClear.toFixed(1)}s`);
  assert.ok(tEnd - tEnding >= 3.8 && tEnd - tEnding <= 4.3, `Expected ~4s VSC ENDING, got ${(tEnd - tEnding).toFixed(2)}s`);
  assert.equal(contacts, 0, `Expected 0 pack contacts under VSC, got ${contacts}`);
  assert.ok(maxVscV <= R.k * 0.68, `Expected VSC speed <= 68% of R.k, got ${maxVscV.toFixed(1)}/${R.k.toFixed(1)}`);

  // Escalation: 2nd stranded car escalates VSC -> Full SC
  const { R: R2, rng: rng2 } = makeField('f4', 'spa', 2027, 11);
  for (let i = 0; i < 200; i++) step(R2, 0.05, rng2);
  retire(R2, R2.cars[5], 'Crash', rng2, []);
  assert.equal(R2.vsc, 1); assert.equal(R2.sc, 0);
  retire(R2, R2.cars[6], 'Crash', rng2, []);
  assert.equal(R2.sc, 1); assert.equal(R2.vsc, 0);

  // Narrow street blockage -> Full SC
  const { R: R3, rng: rng3 } = makeField('f2', 'monaco', 2028, 11);
  for (let i = 0; i < 200; i++) step(R3, 0.05, rng3);
  R3.cars[4].d = 0; R3.cars[4].v = 0; R3.cars[4].vx = 0; R3.cars[4].vy = 0;
  retire(R3, R3.cars[4], 'Crash', rng3, []);
  assert.equal(R3.sc, 1); assert.equal(R3.vsc, 0);
  console.log(`10. 12-car VSC + marshal extraction + escalation (extract=${tClear.toFixed(1)}s, end=${tEnd.toFixed(1)}s, maxV=${maxVscV.toFixed(1)}/${R.k.toFixed(1)}): PASS`);
}

console.log('race-control-test: all assertions passed');
