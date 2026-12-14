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

console.log('replay-director-test: all assertions passed');
