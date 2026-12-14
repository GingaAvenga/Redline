import assert from 'node:assert/strict';
import { createReplayController } from '../js/replay.js';
import { createDirector, directShot } from '../js/director.js';

// 1. Replay controller: long races (>400s), lap wrap interpolation, incident jump, and scrubbing
{
  const els = {
    replaybar: { hidden: true },
    'rep-pins': { innerHTML: '' },
    'rep-label': { textContent: '' },
    'rep-range': { value: '' },
    'rep-time': { textContent: '' },
    'rep-play': { textContent: '' },
    'rep-spd': { textContent: '' },
  };
  let phase = 'racing', ov = null, lastCut = null, followOn = false;
  const race = {
    t: 0,
    sc: 0,
    scPhase: '',
    scCar: null,
    trucks: [],
    marshalPosts: [],
    G: { L: 1000 },
    cars: [
      { id: 0, num: 7, name: 'Me', p: 0.995, s: 995, d: 0, x: 0, y: 0, z: 0, theta: 3.05, yaw: 0, pitch: 0, roll: 0, v: 50, in: { str: 0, thr: 1, brk: 0 } },
      { id: 1, num: 12, name: 'Rival', p: 0.5, s: 500, d: 1, x: 10, y: 0, z: 0, theta: 0, yaw: 0, pitch: 0, roll: 0, v: 48, in: { str: 0, thr: 1, brk: 0 } },
    ],
  };

  const ctl = createReplayController({
    $: id => els[id] || null,
    esc: s => String(s),
    view: { cutTo: id => { lastCut = id; }, setFollow: on => { followOn = !!on; } },
    getRace: () => race,
    setPhase: p => { phase = p; },
    showOv: w => { ov = w; },
  });

  // Record 2 frames across lap + angle wrap-around
  race.t = 0;
  ctl.recordStep(race, []);
  race.t = 0.2;
  race.cars[0].p = 1.005;
  race.cars[0].s = 5;
  race.cars[0].x = 10;
  race.cars[0].theta = -3.05; // wraps across +pi/-pi (delta ~ +0.183 rad)
  ctl.recordStep(race, []);

  // Also record beyond 400s (e.g. 850s) with a late incident
  race.t = 850.0;
  race.cars[0].p = 9.0;
  race.cars[0].s = 100;
  ctl.recordStep(race, [{ type: 'wall', imp: 0.8, c: race.cars[1] }]);

  const sum = ctl.getSummary();
  assert.equal(sum.frames, 3, 'should record frames past 400s');
  assert.equal(sum.incidents.length, 1);

  // Enter replay -> jumps to the 850s incident (t = 847.5) and cuts camera to car 1
  ctl.enter();
  assert.equal(phase, 'replay');
  assert.equal(ov, null);
  assert.equal(els.replaybar.hidden, false);
  assert.equal(lastCut, 1);
  assert.equal(followOn, true);

  // Interpolate midpoint between t=0 and t=0.2 (s=995 -> s=5 wraps through 0; theta wraps through pi)
  ctl.scrub(0);
  ctl.togglePlay(); // start playing from t=0
  const midR = ctl.tick(0.1);
  assert.ok(midR, 'tick should return interpolated race state');
  const c0 = midR.cars[0];
  assert.ok(c0.s < 1 || c0.s > 999, `s should wrap through 0/1000, got ${c0.s}`);
  assert.ok(Math.abs(Math.abs(c0.theta) - Math.PI) < 0.05, `theta should wrap near +/-pi, got ${c0.theta}`);
  assert.ok(Math.abs(c0.x - 5) < 1e-6, `x should interpolate to 5, got ${c0.x}`);
}

// 2. TV director: incident priority, shot hold, retirement cut, and focus group
{
  const d = createDirector();
  const R = {
    laps: 10,
    base: 60,
    sc: 0,
    order: [],
    cars: [
      { id: 0, num: 7, name: 'Leader', me: true, p: 2.50, out: false, done: false, pitState: 'none', spinT: 0, recState: 'NORMAL', intent: 'CRUISE' },
      { id: 1, num: 12, name: 'Chaser', me: false, p: 2.495, out: false, done: false, pitState: 'none', spinT: 0, recState: 'NORMAL', intent: 'ATTACK_INSIDE' },
      { id: 2, num: 44, name: 'Spinner', me: false, p: 2.10, out: false, done: false, pitState: 'none', spinT: 1.2, recState: 'SPIN', intent: 'CRUISE' },
    ],
  };

  // Close battle for lead (gap 0.3s) vs incident further back: director picks highest score
  const pick1 = directShot(d, R, 0.5);
  assert.ok(pick1 === 1 || pick1 === 2, `expected active battle or incident car, got ${pick1}`);
  assert.ok(d.label.length > 0);
  assert.ok(d.focusIds.includes(pick1));

  // If current target retires, director must cut immediately regardless of MIN_SHOT
  R.cars[pick1].out = true;
  const pick2 = directShot(d, R, 0.1);
  assert.notEqual(pick2, pick1, 'director should cut away immediately when target retires');
  assert.equal(R.cars[pick2].out, false);
}

// 3. Smarter TV director: dwell hysteresis, +30% margin, player bias, SC restart, pit-exit merge, final lap
{
  const mkCar = (id, p, extra = {}) => ({
    id, num: id + 1, name: `Car${id}`, me: id === 0, p, out: false, done: false,
    pitState: 'none', spinT: 0, recState: 'NORMAL', intent: 'CRUISE', ...extra,
  });

  // 3a. Anti-ping-pong dwell time (6s) and +30% margin
  const d = createDirector();
  const R = {
    laps: 10, base: 60, sc: 0, scPhase: '', order: [],
    cars: [
      mkCar(0, 3.50, { me: false }),
      mkCar(1, 3.495, { me: false, intent: 'SIDE_BY_SIDE' }), // P2 battling P1 (gap 0.3s)
      mkCar(2, 3.10, { me: false }),
      mkCar(3, 3.095, { me: false, intent: 'ATTACK_INSIDE' }), // P4 battling P3
    ],
  };
  assert.equal(directShot(d, R, 0.25), 1, 'should pick lead SIDE_BY_SIDE battle');
  // Make P4 slightly stronger, but within MIN_SHOT (6s) -> must stay on car 1
  R.cars[1].intent = 'CRUISE';
  R.cars[3].intent = 'SIDE_BY_SIDE';
  R.cars[3].me = true;
  for (let k = 0; k < 10; k++) {
    assert.equal(directShot(d, R, 0.3), 1, 'must respect MIN_SHOT dwell time while current battle is active');
  }
  // After MIN_SHOT passes (total > 6s), a clearly better (+30%) player battle takes over
  let switched = false;
  for (let k = 0; k < 15; k++) {
    if (directShot(d, R, 0.3) === 3) { switched = true; break; }
  }
  assert.equal(switched, true, 'should switch after MIN_SHOT when challenger exceeds +30% margin');

  // 3b. Safety Car restart focuses on lead pack
  const dSc = createDirector();
  const Rsc = {
    laps: 10, base: 60, sc: 1, scPhase: 'PACING', order: [],
    cars: [
      mkCar(0, 4.50, { me: false }),
      mkCar(1, 4.49, { me: false }),
      mkCar(2, 4.20, { me: true }),
    ],
  };
  directShot(dSc, Rsc, 0.5);
  Rsc.sc = 0; Rsc.scPhase = 'STANDBY_IN_PITS';
  // Advance past INCIDENT_MIN_SHOT (1.5s) -> urgent restart cut to lead pack
  let scPick = directShot(dSc, Rsc, 1.6);
  assert.ok(scPick === 0 || scPick === 1, `Safety Car green-flag restart should prioritize the lead pack, got ${scPick}`);
  assert.ok(dSc.label.includes('Safety Car restart'), `expected restart label, got "${dSc.label}"`);

  // 3c. Pit-exit merge into traffic beats quiet cruising
  const dPit = createDirector();
  const Rpit = {
    laps: 10, base: 60, sc: 0, scPhase: '', order: [],
    cars: [
      mkCar(0, 5.80, { me: false }),
      mkCar(1, 5.20, { me: false, pitState: 'exit' }),
      mkCar(2, 5.21, { me: false }), // on-track car within 0.6s of pit exit
    ],
  };
  assert.equal(directShot(dPit, Rpit, 0.25), 1, 'pit-exit merge into traffic should be prioritized');
  assert.ok(dPit.label.includes('Pit exit merge'), `expected pit merge label, got "${dPit.label}"`);

  // 3d. Final lap lead battle beats midfield battle
  const dFin = createDirector();
  const Rfin = {
    laps: 10, base: 60, sc: 0, scPhase: '', order: [],
    cars: [
      mkCar(0, 9.50, { me: false }),
      mkCar(1, 9.48, { me: false, intent: 'PEEKING' }),       // P2 1.2s behind P1 on final lap
      mkCar(2, 9.10, { me: false }),
      mkCar(3, 9.092, { me: false, intent: 'ATTACK_INSIDE' }), // P4 0.48s behind P3
    ],
  };
  assert.equal(directShot(dFin, Rfin, 0.25), 1, 'final lap lead battle should win priority');
  assert.ok(dFin.label.includes('Final lap lead battle'), `expected final lap label, got "${dFin.label}"`);
}

console.log('replay-director-test: all assertions passed');
