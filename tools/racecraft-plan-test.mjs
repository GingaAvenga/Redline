// Exercise the same decision code that controls a live race. Pose both cars
// at fixed observation points so changing engine acceleration cannot move
// the target to a different corner before these decisions are measured.
import assert from 'node:assert/strict';
import { runRace, seeded, levelsAt } from './harness.mjs';
import { idx, pose } from '../js/geometry.js';
import { refLineAt } from '../js/sim-control.js';
import { think } from '../js/sim-ai.js';
import { callAttack, advanceCall } from '../js/pit-call.js';

function duel() {
  const { R } = runRace('f2', 'monza', { rng: seeded(5), lv: levelsAt('f2', .5), maxT: 0 });
  const [driver, leader, third] = R.cars;
  const { G, W } = R;
  const lim = G.hw - W * .5 - .14;
  R.t = 30;
  function place(car, s, d, v) {
    const p = pose(G, s, d);
    Object.assign(car, {
      s, p: 1 + s / G.L, x: p.x, y: p.y, d, theta: p.a, v,
      vx: Math.cos(p.a) * v, vy: Math.sin(p.a) * v, vLon: v, vLat: 0, segIdx: idx(G, s),
      intent: 'DRAFTING', intentT: 0, passSide: 0, passSideT: 0, back: 0, braking: false,
    });
  }
  function position(s, gap, dv, v = 45) {
    place(driver, s, 0, v);
    place(leader, s + gap, 0, v - dv);
  }
  function decide(cars = [driver, leader]) {
    R.t += .15;
    think(R, driver, cars, () => .5, lim);
    return driver.laneOffTgt + refLineAt(R, driver.s);
  }
  return { R, driver, leader, third, position, place, decide };
}

// A patient approach draws a cover. Reassess once the rival reacts,
// remember that specific opponent once, and keep the second apex in view.
{
  const { R, driver, leader, position, decide } = duel();
  position(820, 10, .5);
  const show = decide();
  const plan = driver.battlePlan;
  assert.equal(plan.targetId, leader.id);
  assert.equal(plan.kind, 'feint');
  assert.equal(plan.phase, 'show');
  assert.ok(plan.second > plan.apex);
  assert.ok(show * plan.turn > .5 * R.W);
  position(840, 10, .5);
  leader.intent = 'DEFENDING';
  const setup = decide();
  assert.equal(driver.battlePlan, plan);
  assert.equal(plan.phase, 'setup');
  assert.ok(setup * plan.turn < 0);
  position(933, 10, .5, 20);
  leader.lockT = .2;
  decide();
  decide();
  assert.equal(plan.phase, 'release');
  assert.deepEqual(driver.rivalReads[leader.id], { duels: 1, covers: 1, misses: 1 });
  assert.equal(driver.battlePlan, plan);
  position(1010, 10, .5, 24);
  decide();
  assert.equal(driver.battlePlan, null);
}

// Run the defender's own decision with identical pace, history and RNG.
// The attacker must actually reach the shown line before this rival covers.
for (const visible of [false, true]) {
  const { R, driver, leader, position, decide, place } = duel();
  position(820, 10, .5);
  const shown = decide();
  assert.equal(driver.intent, 'PEEKING');
  place(driver, 850, visible ? shown : 0, 45);
  place(leader, 860, 0, 44.5);
  driver.intent = 'PEEKING';
  leader.intent = 'CLEAN_AIR';
  think(R, leader, [leader, driver], () => .5, R.G.hw - R.W * .5 - .14);
  assert.equal(leader.intent, visible ? 'DEFENDING' : 'CLEAN_AIR');
  assert.equal(leader.v, 44.5);
}

// A rival who never takes the bait should eventually stop seeing feints.
// An unrelated rival's history must have no influence on this choice.
for (const seen of [true, false]) {
  const { driver, leader, third, position, decide } = duel();
  driver.rivalReads = [];
  driver.rivalReads[seen ? leader.id : third.id] = { duels: 3, covers: 0, misses: 0 };
  position(820, 10, .5);
  decide();
  assert.equal(driver.battlePlan.kind, seen ? 'exit' : 'feint');
}

// With a run, use the outside of the first apex for the inside of the
// second. A local yellow immediately invalidates the plan.
{
  const { R, driver, position, decide } = duel();
  position(820, 6, 3);
  const line = decide();
  assert.equal(driver.battlePlan.kind, 'link');
  assert.equal(driver.intent, 'ATTACK_OUTSIDE');
  assert.ok(line * driver.battlePlan.turn < -R.W);
  R.localYellows = [{ s: 830, r: 50 }];
  decide();
  assert.equal(driver.battlePlan, null);
  assert.equal(driver.intent, 'CLEAN_AIR');
}

// A marginal closing run is worth committing to on request, with the
// same car performance and clearance rules as normal.
for (const armed of [false, true]) {
  const { R, driver, position, decide } = duel();
  position(100, 7, 1.12, 50);
  if (armed) assert.ok(callAttack(R));
  const speed = driver.v, wear = driver.wear;
  const line = decide();
  assert.equal(driver.v, speed);
  assert.equal(driver.wear, wear);
  assert.equal(driver.sendItCommitted, armed);
  assert.equal(driver.intent, armed ? 'PEEKING' : 'DRAFTING');
  if (armed) {
    assert.ok(Math.abs(line) > R.W);
    const events = [];
    advanceCall(R, driver, .01, events);
    assert.equal(events[0].reason, 'committed');
    assert.equal(driver.sendItT, 0);
    assert.equal(callAttack(R), false);
    advanceCall(R, driver, 24.9, events);
    assert.equal(callAttack(R), false);
    advanceCall(R, driver, .2, events);
    assert.equal(callAttack(R), true);
  }
}

// The pit-wall call can convert a half-width feint to a real run when
// the gap closes, without forcing the originally shown side.
{
  const { R, driver, position, decide } = duel();
  position(795, 10, .5);
  decide();
  assert.equal(driver.battlePlan.phase, 'show');
  assert.ok(callAttack(R));
  position(800, 7, 2);
  driver.intent = 'PEEKING';
  driver.intentT = .12;
  const line = decide();
  assert.equal(driver.battlePlan.phase, 'attack');
  assert.ok(driver.sendItCommitted);
  assert.ok(line * driver.passSide > R.W);
}

for (const mode of ['conserve', 'normal', 'push']) {
  const { R, driver, position, decide } = duel();
  position(100, 7, 1.12, 50);
  driver.mode = mode;
  assert.ok(callAttack(R));
  decide();
  assert.ok(driver.sendItCommitted, mode);
  assert.equal(driver.mode, mode);
}

for (const reason of ['vsc', 'hazard', 'pit', 'no run', 'queue', 'launch']) {
  const { R, driver, leader, third, position, decide } = duel();
  position(100, 7, reason === 'no run' ? -.5 : 1.12, 50);
  assert.ok(callAttack(R));
  if (reason === 'vsc') R.vsc = 1;
  if (reason === 'hazard') leader.spinT = .5;
  if (reason === 'pit') driver.pitReq = true;
  if (reason === 'queue') { leader.ahead = third; leader.aheadGap = R.L * 1.5; }
  if (reason === 'launch') { driver.p -= 1; leader.p -= 1; }
  decide();
  assert.equal(driver.sendItCommitted, false, reason);
}
// No cooldown for an unanswered call. A caution around the timing line
// immediately cancels the new call, and cannot be bypassed by re-arming.
{
  const { R, driver, position } = duel();
  position(3, 10, 0);
  const events = [];
  assert.ok(callAttack(R));
  advanceCall(R, driver, 20, events);
  assert.equal(events[0].reason, 'expired');
  assert.ok(callAttack(R));
  R.localYellows = [{ s: R.G.L - 3, r: 20 }];
  advanceCall(R, driver, .01, events);
  assert.equal(events[1].reason, 'cancelled');
  assert.equal(callAttack(R), false);
  R.localYellows = [];
  assert.ok(callAttack(R));
}
console.log('racecraft-plan-test PASS');
