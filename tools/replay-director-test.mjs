import assert from 'node:assert/strict';
import { makeTrackClearance } from '../js/track3d-math.js';
import { tracksideShot, tracksideSectors, holdingPost } from '../js/trackside.js';
import { geo, pose } from '../js/geometry.js';
import { TRACKS } from '../js/tracks.js';
import { createReplayController, findReplayPasses } from '../js/replay.js';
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

  const played = [];
  const ctl = createReplayController({
    onEvents(events, state) {
      for (const event of events) {
        assert.equal(event.c, state.cars[1]);
        assert.notEqual(event.c, race.cars[1]);
        played.push(event.type);
      }
    },
    $: id => els[id] || null,
    esc: s => String(s),
    view: { cutTo: id => { lastCut = id; }, setFollow: on => { followOn = !!on; } },
    getRace: () => race,
    setPhase: p => { phase = p; },
    showOv: w => { ov = w; },
  });

  // Record 2 frames across lap + angle wrap-around
  race.cars[0].intent = 'ATTACK_INSIDE';
  race.cars[0].cornerDmg = [{ stage: 2, camber: .21, toe: .1, grip: .6 }];
  race.cars[0].wheelLock = [true, false, false, false];
  race.cars[0].wheelSurf = ['gravel', 'asphalt', 'asphalt', 'asphalt'];
  race.debris = [{ id: 2, x: 14, y: 5, slot: 'frontWing' }];
  race.spills = [{ id: 1, peak: 0.9, kind: 'gravel' }];
  race.trackEvolution = { revision: 1, rows: 1, cols: 1, rubber: [0.2], marbles: [0] };
  race.cars[0].slotDmg = { frontWing: { D: 0.5, dentVer: 1, dents: [{ seed: 42 }] } };
  race.cars[0].battlePlan = { targetId: 1, kind: 'link', phase: 'setup' };
  race.t = 0;
  race.localYellows = [{ s: 999, r: 100 }];
  ctl.recordStep(race, []);
  race.localYellows[0].s = 10;
  race.cars[0].slotDmg.frontWing.dents.length = 0;
  race.cars[0].slotDmg.frontWing.dentVer++;
  race.cars[0].battlePlan.phase = 'attack';
  race.trackEvolution.rubber[0] = 1;
  race.trackEvolution.revision++;
  Object.assign(race.cars[0].cornerDmg[0], { stage: 0, camber: 0, toe: 0, grip: 1 });
  race.cars[0].wheelLock[0] = false;
  race.cars[0].wheelSurf[0] = 'asphalt';
  race.debris[0].x = 40;
  race.spills[0].peak = 0.1;
  race.t = 0.2;
  race.cars[0].p = 1.005;
  race.cars[0].s = 5;
  race.cars[0].x = 10;
  race.cars[0].theta = -3.05; // wraps across +pi/-pi (delta ~ +0.183 rad)
  ctl.recordStep(race, []);

  // Also record beyond 400s (e.g. 850s) with a late incident
  race.order = [race.cars[0]];
  Object.assign(race.cars[0], { done: true, ghost: true, intent: 'CRUISE' });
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
  assert.equal(ctl.focusedIncident().carId, 1);
  assert.equal(followOn, true);
  ctl.tick(3);
  ctl.tick(1);
  assert.deepEqual(played, ['wall'], 'play the last impact once even across a long tick');
  ctl.jumpToIncident(0);
  ctl.cycleSpeed();
  ctl.tick(1.3);
  assert.deepEqual(played, ['wall', 'wall'], 'rewind re-arms effects at accelerated speed');

  // Interpolate midpoint between t=0 and t=0.2 (s=995 -> s=5 wraps through 0; theta wraps through pi)
  ctl.scrub(0);
  assert.equal(ctl.focusedIncident(), null);
  assert.equal(els['rep-label'].textContent, 'Full race replay');
  ctl.togglePlay(); // start playing from t=0
  const midR = ctl.tick(0.05);
  assert.ok(midR, 'tick should return interpolated race state');
  const c0 = midR.cars[0];
  assert.deepEqual(midR.order, []);
  assert.equal(c0.done, false);
  assert.equal(c0.ghost, false);
  assert.equal(c0.intent, 'ATTACK_INSIDE');
  assert.equal(c0.cornerDmg[0].camber, .21);
  assert.equal(c0.cornerDmg[0].stage, 2);
  assert.equal(c0.wheelLock[0], true);
  assert.equal(midR.trackEvolution.rubber[0], 51);
  assert.equal(c0.slotDmg.frontWing.dents[0].seed, 42);
  assert.equal(c0.battlePlan.phase, 'setup');
  assert.equal(c0.wheelSurf[0], 'gravel');
  assert.equal(midR.debris[0].x, 14);
  assert.equal(midR.spills[0].peak, 0.9);
  assert.equal(midR.localYellows[0].s, 999);
  ctl.scrub(1);
  const finish = ctl.tick(0);
  assert.equal(played.length, 2, 'seeking must be silent');
  assert.equal(finish.order[0], finish.cars[0], 'finish order must reference replay cars');
  assert.equal(finish.cars[0].done, true);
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

  const start = createDirector();
  const pack = { t: 1, laps: 5, base: 60, G: { L: 1200 }, L: 4, order: [], cars: [mkCar(0, .01), mkCar(1, .02)] };
  assert.equal(directShot(start, pack, .1), 0);
  assert.match(start.label, /Lights out/);
  pack.t = 4;
  directShot(start, pack, .3);
  assert.match(start.label, /Car1 vs #1 Car0 · 12 m/);
  pack.vsc = 1;
  directShot(start, pack, .3);
  assert.match(start.label, /Virtual Safety Car/);
  pack.t = 1;
  pack.vsc = 0;
  directShot(start, pack, .1);
  assert.match(start.label, /Lights out/, 'seek clears restart timers');

  for (const cause of ['pass', 'retirement', 'pit']) {
    const shot = createDirector();
    const field = { t: 10, laps: 5, base: 60, order: [], cars: [mkCar(0, .5), mkCar(1, .51)] };
    directShot(shot, field, .3);
    if (cause === 'retirement') field.cars[1].out = true;
    else {
      if (cause === 'pit') field.cars[1].pitState = 'entry';
      field.cars[0].p = .515;
    }
    directShot(shot, field, .3);
    assert.equal(shot.swapTimers.has(0), cause === 'pass', cause);
  }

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
  // A fresh trackside angle gets time to settle even if the TV subject
  // has already been on screen for longer than MIN_SHOT.
  for (let k = 0; k < 12; k++) {
    assert.equal(directShot(d, R, .3, true), 1, 'hold the subject through a new angle');
  }
  // On release a clearly better player battle takes over.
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

  const pitShot = createDirector();
  const stop = { laps: 10, base: 60, order: [], cars: [mkCar(0, 3), mkCar(1, 3.502), mkCar(2, 3.5)] };
  assert.equal(directShot(pitShot, stop, .2), 2);
  stop.cars[0].pitState = 'box';
  assert.equal(directShot(pitShot, stop, .8, true), 0, 'show player service during a routine battle');
  assert.deepEqual(pitShot.focusIds, [0]);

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

// Check every circuit at reference pace for two laps. Exclude only the
// partial first shot, since the timing line lies in the middle of a sector.
for (const track of Object.values(TRACKS)) {
  const G = geo(track), sites = tracksideSectors(G), clearance = makeTrackClearance(G);
  assert.equal(tracksideSectors(G), sites);
  assert.ok(sites.some(p => p.height < 4) && sites.some(p => p.height >= 6), G.id + ' camera mix');
  const seen = new Set();
  for (const site of sites) {
    const i = Math.round(site.s / G.ds) % G.N;
    const wall = site.d > 0 ? G.wallPos[i] : G.wallNeg[i];
    const p = pose(G, site.s, site.d);
    assert.ok(Math.abs(site.d) > wall && Math.abs(site.d) <= wall + 2, G.id);
    assert.ok(clearance.asphaltClearance(p.x, p.y) >= 1 && clearance.pitClearance(p.x, p.y) >= 1.4, G.id);
    assert.ok(site.overlap >= .2 * (site.end - site.start));
    assert.ok((site.height >= 2 && site.height <= 4) || (site.height >= 6 && site.height <= 12), G.id);
    seen.add(site.s);
  }
  assert.equal(seen.size, sites.length);
  const pace = G.type === 'kart' ? 32 : G.type === 'street' ? 63 : G.type === 'oval' ? 83 : 77;
  const race = { G, t: 0, L: 4.8 };
  let shot = null, cuts = 0;
  for (let distance = 0; distance < 2 * G.L; race.t += .05) {
    const s = distance % G.L;
    const next = tracksideShot(shot, race, { s });
    if (shot && shot !== next) {
      if (cuts) assert.ok(race.t - shot.t >= 3.6, G.id + ' short shot');
      cuts++;
    }
    assert.equal(next.site, sites[cuts % sites.length], G.id + ' sector order');
    shot = next;
    distance += .05 * pace * Math.max(.32, G.v[Math.floor(s / G.ds)]);
  }
  assert.equal(cuts, 2 * sites.length, G.id);
  if (sites.length > 3) assert.ok(race.t / cuts > 6.5, G.id + ' cuts too frequent');
}

// Follow a nearby car a lap down through the overlap. Do not bounce
// back when the director returns to the trailing car after the handoff.
{
  const G = geo(TRACKS.monza), R = { G, t: 0, L: 4.8 };
  const edge = tracksideSectors(G)[1];
  const end = edge.end;
  const shot = tracksideShot(null, R, { id: 0, s: edge.end - 1.5 * edge.overlap, p: 1.1 });
  assert.equal(shot.site, edge);
  assert.notEqual(tracksideShot(null, R, { s: end - 5 }).site, edge);
  for (const t of [1, 2, 3, 3.5]) {
    R.t = t;
    assert.ok(holdingPost(shot, t));
    assert.equal(tracksideShot(shot, R, { id: 1, s: Math.min(end + 1, end - 1.5 * edge.overlap + 80 * t), p: .1 }), shot);
  }
  R.t = 3.7;
  assert.ok(!holdingPost(shot, R.t));
  const incoming = tracksideShot(shot, R, { id: 1, s: end + 5 });
  assert.notEqual(incoming.site, shot.site);
  R.t += .1;
  assert.equal(tracksideShot(incoming, R, { id: 0, s: end - 5 }), incoming);
  R.t += 5;
  assert.notEqual(tracksideShot(incoming, R, { s: end - 5 }), incoming);
}

// Keep the same camera and microphone across the timing line. Switch
// posts on an actual flyby and reset them when scrubbing back in time.
{
  const G = geo(TRACKS.monza), R = { G, t: 100, L: 4.8 };
  const car = { id: 0, v: 55, s: G.L - 5, p: 1 - 5 / G.L };
  const first = tracksideShot(null, R, car);
  R.t += .2;
  car.s = 6; car.p = 1 + 6 / G.L;
  assert.equal(tracksideShot(first, R, car), first);
  for (const t of [101, 102, 103]) {
    R.t = t;
    car.s = 75 * (t - 100);
    assert.equal(tracksideShot(first, R, car), first);
  }
  R.t = 104;
  car.s = first.until - G.L + 1;
  const next = tracksideShot(first, R, car);
  assert.notEqual(next.s, first.s);
  R.t = 50;
  assert.notEqual(tracksideShot(next, R, car), next);
}

{
  const car = (id, p) => ({ id, num: id + 1, name: 'Test', p, pitState: 'none', recState: 'NORMAL' });
  const race = { L: 5, G: { L: 1000 }, cars: [car(0, 1.1), car(1, 1.11)] };
  const first = { t: 10, cars: race.cars };
  const last = { t: 13, cars: [car(0, 1.2), car(1, 1.19)] };
  const overlap = { t: 12, cars: [car(0, 1.18), car(1, 1.179)] };
  assert.equal(findReplayPasses(race, [first, overlap]).length, 0);
  assert.deepEqual(findReplayPasses(race, [first, overlap, last])[0].pair, [0, 1]);
  assert.equal(findReplayPasses(race, [first, { ...overlap, vsc: 1 }, last]).length, 0);
  overlap.cars[1].pitState = 'lane';
  assert.equal(findReplayPasses(race, [first, overlap, last]).length, 0);
  const director = createDirector();
  race.cars[0].battlePlan = { targetId: 1, kind: 'feint', phase: 'show' };
  directShot(director, { ...race, t: 10, laps: 6, base: 60, order: [] }, 0.1);
  assert.match(director.label, /Showing the nose/);
  assert.deepEqual(director.focusIds, [0, 1]);
}

// Two overtakes in the same frame should be separately selectable.
{
  const car = id => ({ id, num: id + 1, p: id * .01, s: id * 10, recState: 'NORMAL' });
  const race = { L: 5, G: { L: 1000 }, t: 0, cars: [car(0), car(1), car(2)] };
  let group = [], following = false;
  const ctl = createReplayController({
    $: () => null, getRace: () => race, setPhase() {}, showOv() {},
    view: { cutTo() {}, setFollow(on) { following = on; }, setFocusGroup(ids) { group = ids; } },
  });
  ctl.recordStep(race, []);
  race.t = 10;
  race.cars[0].p = .03;
  ctl.recordStep(race, []);
  race.t = 15;
  ctl.recordStep(race, []);
  ctl.enter();
  ctl.nextPass();
  assert.equal(ctl.tick(0).t, 4);
  assert.ok(following);
  assert.deepEqual(group, [0, 1]);
  ctl.nextPass();
  assert.deepEqual(group, [0, 2]);
  ctl.tick(10);
  assert.deepEqual(group, []);
  assert.equal(ctl.focusedIncident(), null);
}

console.log('replay-director-test: all assertions passed');
