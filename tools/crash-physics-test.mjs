// Crash overhaul checks: 3D impact torque, wall grab, tripping, 3-stage damage, shake attenuation, collision audio.
import assert from 'node:assert/strict';
import { TIER, getPartSpec } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, step, applySlotImpulseDamage, retire } from '../js/sim.js';
import { clearWreck } from '../js/sim-control.js';
import { pose } from '../js/geometry.js';
import { collectCarContacts, solveContactConstraints, resolveCarWallCollision } from '../js/collisions.js';
import { stepVehicle } from '../js/physics.js';
import { computeImpactShake } from '../js/track3d-math.js';
import { createEventSfx, classifyImpact, MAX_ACTIVE_VOICES } from '../js/audio-sfx.js';
import { playerStats, driverTraits } from '../js/skills.js';

let passed = 0;
function test(name, fn) { fn(); console.log(`PASS: ${name}`); passed++; }

function makeRng(seed = 1234) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 4294967296; };
}
function makeRace(tierId, trackId, nAi = 1, seed = 42) {
  const rng = makeRng(seed);
  const tier = TIER[tierId];
  const st = playerStats(tier, {});
  const drv = driverTraits(tier, st, 'Balanced', rng);
  const ai = Array.from({ length: nAi }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#3355cc', c2: '#ffffff', team: 'T', st, drv: driverTraits(tier, st, 'Balanced', rng) }));
  const R = newRace(tier, TRACKS[trackId], { name: 'Me', num: 1, c1: '#e3261b', c2: '#ffffff', team: 'R', st, drv, mode: 'normal' }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  return R;
}
const wallG = kind => ({ N: 4, ds: 10, L: 40, pitSide: 1, kind, cx: [0, 10, 20, 30], cy: [0, 0, 0, 0], nx: [0, 0, 0, 0], ny: [1, 1, 1, 1] });
const jFor = (spec, t) => (spec.yieldImpulse + (spec.breakImpulse - spec.yieldImpulse) * Math.pow(t, 1 / (spec.damageExp ?? 1.6))) / spec.normalWeight;

test('1. High-speed barrier hit: 3D pitch/roll, wall grab and material kind', () => {
  const kinds = { tire: undefined, armco: 'street', safer: 'oval' };
  let tireJt = 0;
  for (const [expect, gk] of Object.entries(kinds)) {
    const c = { x: 5, y: 9.5, theta: 0.35, vx: 60 * Math.cos(0.35), vy: 60 * Math.sin(0.35), omega: 0, s: 5, pitchRate: 0, rollRate: 0, vz: 0, z: 0 };
    const w = resolveCarWallCollision(c, 2.75, 1.1, 800, 1150, wallG(gk), 10.0, false, { carKind: 'gp', openWheel: true, Ix: 280, Iy: 950, hcg: 0.28 });
    assert.ok(w.hit && w.jn > 0, `${expect}: wall hit`);
    assert.equal(w.barrierKind, expect, 'barrierKind');
    assert.ok(Math.abs(c.pitchRate) + Math.abs(c.rollRate) > 0.3, `${expect}: pitch/roll violence (p=${c.pitchRate}, r=${c.rollRate})`);
    assert.ok(Math.abs(c.omega) > 0.3, `${expect}: yaw whip ${c.omega}`);
    if (expect === 'tire') tireJt = Math.abs(w.jt);
  }
  assert.ok(tireJt > 0, 'tangential wall grab impulse present');
});

test('2. Multi-car pileup applies 3D torque to both cars', () => {
  const a = { x: 0, y: 0, theta: 0, vx: 40, vy: 0, omega: 0, pitchRate: 0, rollRate: 0 };
  const b = { x: 3.2, y: 0.8, theta: -0.2, vx: 8, vy: 0, omega: 0, pitchRate: 0, rollRate: 0 };
  const c = collectCarContacts(a, b, 2.75, 1.1, 800, 1150, 800, 1150, { openWheel: true, carKind: 'gp', Ix: 280, Iy: 950, hcg: 0.28 });
  assert.ok(c, 'contact');
  solveContactConstraints([c], 6);
  assert.ok(Math.abs(a.pitchRate) + Math.abs(a.rollRate) > 0.05, 'rear-ender gets pitch/roll');
  assert.ok(Math.abs(b.pitchRate) + Math.abs(b.rollRate) > 0.05, 'victim gets pitch/roll');
});

test('3. Tripping: sideways slide digs in on grass, broken corner scrapes and drags', () => {
  const R = makeRace('gp', 'monza');
  const run = (surf, mutate) => {
    const c = JSON.parse(JSON.stringify(R.cars[0]));
    c.theta = 0; c.vx = 15; c.vy = 13; c.omega = 0; c.x = 0; c.y = 0; c.in = { thr: 0, brk: 0, str: 0 };
    mutate?.(c);
    let maxRoll = 0, maxAy = 1e-6;
    for (let i = 0; i < 80; i++) {
      stepVehicle(c, R.veh, 0.005, { surface: surf, wheelSurf: [surf, surf, surf, surf] });
      maxRoll = Math.max(maxRoll, Math.abs(c.rollRate));
      maxAy = Math.max(maxAy, Math.abs(c.ayLat || 0));
    }
    return { c, maxRoll, rollPerG: maxRoll / maxAy };
  };
  const asph = run('asphalt');
  const grass = run('grass');
  assert.ok(grass.rollPerG > asph.rollPerG, `grass dig-in roll per lateral accel ${grass.rollPerG} must exceed asphalt ${asph.rollPerG}`);
  const broken = run('asphalt', c => { c.vy = 0; c.vx = 40; c.cornerDmg[2] = { D: 0.8, stage: 2, collapsed: true, locked: true, grip: 0.08, toe: 0.1, flat: true, detached: false, tethered: true }; });
  const clean = run('asphalt', c => { c.vy = 0; c.vx = 40; });
  assert.ok(broken.c.cornerScrape[2] > 0, 'broken corner must scrape');
  assert.ok(Math.abs(broken.c.omega) > Math.abs(clean.c.omega), 'broken corner must yaw the car (crab-walk)');
  assert.ok(broken.c.vx < clean.c.vx, 'dragging corner must slow the car');
});

test('4. 3-stage corner failure, dents, full-velocity detachment and 15-25 shards', () => {
  const R = makeRace('gp', 'monza');
  const c = R.cars[0];
  const ev = [];
  const ws = getPartSpec(R.carKind, 'wheels', 'default');
  assert.ok(ws.perCorner, 'wheels must be per-corner');
  applySlotImpulseDamage(R, c, 'wheels', jFor(ws, 0.3), 0, c.x + 1, c.y + 0.5, 1, 0, null, ev, 0);
  assert.equal(c.cornerDmg[0].stage, 1, 'stage 1 bent');
  assert.ok(c.cornerDmg[0].camber > 0, 'bent camber');
  applySlotImpulseDamage(R, c, 'wheels', jFor(ws, 0.5), 0, c.x + 1, c.y + 0.5, 1, 0, null, ev, 0);
  assert.equal(c.cornerDmg[0].stage, 2, 'stage 2 broken');
  assert.ok(c.cornerDmg[0].collapsed && c.cornerDmg[0].locked && c.cornerDmg[0].grip <= 0.1, 'collapsed, locked, grip killed');
  applySlotImpulseDamage(R, c, 'wheels', jFor(ws, 1) * 1.2, 0, c.x + 1, c.y + 0.5, 1, 0, null, ev, 0);
  assert.equal(c.cornerDmg[0].stage, 3, 'stage 3 detached');
  const pb = ev.find(e => e.type === 'partBreak' && e.cornerIdx === 0);
  assert.ok(pb && pb.shatterCount >= 15 && pb.shatterCount <= 25, `shatterCount ${pb?.shatterCount}`);

  const fw = getPartSpec(R.carKind, 'frontWing', 'default');
  const c2 = R.cars[1];
  c2.theta = 0; c2.vx = 45; c2.vy = 0; c2.omega = 0;
  applySlotImpulseDamage(R, c2, 'frontWing', jFor(fw, 0.4), 0, c2.x + 2, c2.y + 0.3, 1, 0, null, ev);
  const e = c2.slotDmg.frontWing;
  assert.ok(e.dentVer >= 1 && e.dents.length >= 1 && e.stage >= 1, 'dent recorded');
  applySlotImpulseDamage(R, c2, 'frontWing', jFor(fw, 1) * 1.3, 0, c2.x + 2, c2.y + 0.3, 1, 0, null, ev);
  const deb = R.debris[R.debris.length - 1];
  assert.ok(deb && Math.hypot(deb.vx, deb.vy) > 40, `detached part keeps car velocity (${Math.hypot(deb?.vx, deb?.vy)})`);
  assert.ok(deb.vz > 1.5 && Math.abs(deb.vrx) + Math.abs(deb.vry) + Math.abs(deb.vrz) > 3, 'upward kick and spin');
});

test('5. Camera shake: faint far/zoomed out, punchy near/zoomed in', () => {
  const out = computeImpactShake(1, 10, { follow: false, zoom: 1, mode: 'iso' }, false);
  const near = computeImpactShake(1, 10, { follow: true, zoom: 8, mode: 'iso' }, true);
  const far = computeImpactShake(1, 200, { follow: true, zoom: 8, mode: 'iso' }, true);
  assert.ok(out < 1.5, `zoomed out ${out}`);
  assert.ok(near > out * 3, `zoomed in ${near} vs ${out}`);
  assert.ok(far < near * 0.1, `distance attenuation ${far} vs ${near}`);
  assert.ok(computeImpactShake(5, 0, { follow: true, zoom: 50, mode: 'ground' }, true) <= 12, 'capped');
});

function audioRig() {
  const st = { panners: 0, srcs: 0, comps: 0, biquads: [] };
  const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => ({ connect() {}, disconnect() {}, gain: param(), frequency: param(), Q: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), start() {}, stop() {}, setPosition() {} });
  const ctx = {
    state: 'running', currentTime: 1,
    createPanner: () => { st.panners++; return node(); },
    createGain: () => node(),
    createBiquadFilter: () => { const n = node(); st.biquads.push(n); return n; },
    createOscillator: () => { st.srcs++; return node(); },
    createBufferSource: () => { st.srcs++; return node(); },
    createDynamicsCompressor: () => { st.comps++; return node(); },
    createWaveShaper: () => node(),
  };
  const sfx = createEventSfx(() => ({ enabled: true, ctx, masterGain: node(), noiseBuf: {}, revBuses: null, world: null, mic: { x: 0, y: 0, z: 5, fx: 1, fy: 0, fz: 0, rx: 0, ry: 1, rz: 0, ux: 0, uy: 0, uz: 1 } }));
  return { st, ctx, sfx };
}
const carAt = (id, x = 5) => ({ id, x, y: 0, z: 0, s: 10, d: 0 });

test('6. Collision audio: velocity tiers, materials, voice cap, cooldown', () => {
  const srcsFor = (ev) => { const r = audioRig(); r.sfx.onEvents([ev], { cars: [carAt(0)] }); return r.st.srcs; };
  const low = srcsFor({ type: 'contact', a: carAt(0), b: carAt(1), sev: 0.15 });
  const mid = srcsFor({ type: 'contact', a: carAt(0), b: carAt(1), sev: 0.5 });
  const high = srcsFor({ type: 'contact', a: carAt(0), b: carAt(1), sev: 1.0 });
  assert.ok(high >= 4 && high > mid && mid >= low, `tiers low=${low} mid=${mid} high=${high}`);

  const cArmco = classifyImpact({ type: 'wall', imp: 1.0, barrierKind: 'armco' }, null);
  const cTire = classifyImpact({ type: 'wall', imp: 1.0, barrierKind: 'tire' }, null);
  const cConc = classifyImpact({ type: 'wall', imp: 1.0, barrierKind: 'concrete' }, null);
  assert.equal(cArmco.subMaterial, 'armco');
  assert.equal(cTire.material, 'barrier_soft');
  assert.equal(cConc.material, 'barrier_hard');

  const r = audioRig();
  r.sfx.onEvents([{ type: 'wall', c: carAt(0), imp: 0.5, barrierKind: 'concrete' }], { cars: [carAt(0)] });
  const before = r.st.panners;
  r.sfx.onEvents([{ type: 'wall', c: carAt(0), imp: 0.5, barrierKind: 'concrete' }], { cars: [carAt(0)] });
  assert.equal(r.st.panners, before, 'per-car cooldown blocks the repeat');

  const cap = audioRig();
  for (let i = 0; i < 10; i++) {
    const evs = [0, 1, 2, 3].map(k => ({ type: 'wall', c: carAt(i * 4 + k), imp: 0.5, barrierKind: 'concrete' }));
    cap.sfx.onEvents(evs, { cars: [] });
    if (i === 0) assert.ok(cap.st.panners <= 4, 'max voices per tick');
  }
  assert.ok(cap.st.panners <= MAX_ACTIVE_VOICES, `voice cap ${cap.st.panners}`);
});

test('7. Spinning car deflects off neighbor with full angular transfer and resolves overlap', () => {
  const a = { x: 0, y: 0, theta: 0.4, vx: 12, vy: 0, omega: 6.0, spinT: 0.5, pitchRate: 0, rollRate: 0, z: 0 };
  const b = { x: 3.1, y: 0.6, theta: 0, vx: 10, vy: 0, omega: 0, spinT: 0, pitchRate: 0, rollRate: 0, z: 0 };
  const c = collectCarContacts(a, b, 2.75, 1.1, 800, 1150, 800, 1150, { openWheel: true, carKind: 'gp', yawResist: 3.0, Ix: 280, Iy: 950, hcg: 0.28 });
  assert.ok(c && c.pen > 0, 'spinning overlap detected');
  const omBefore = a.omega;
  solveContactConstraints([c], 6);
  assert.ok(a.omega < omBefore - 0.1, `spinning car angular velocity must deflect (before=${omBefore}, after=${a.omega})`);
  const after = collectCarContacts(a, b, 2.75, 1.1, 800, 1150, 800, 1150, { openWheel: true, carKind: 'gp', yawResist: 3.0 });
  assert.ok(!after || after.pen < c.pen * 0.25, `overlap must separate cleanly (before=${c.pen}, after=${after?.pen || 0})`);
});

test('8. Tilted spinning car kills Euler-disk spin via scraping friction and settles cleanly', () => {
  const R = makeRace('f2', 'monza');
  const c = JSON.parse(JSON.stringify(R.cars[0]));
  c.theta = 0; c.vx = 4; c.vy = 2; c.omega = 5.0; c.roll = 0.65; c.rollRate = 3.0; c.pitch = 0.15; c.pitchRate = 1.0;
  c.in = { thr: 0, brk: 0, str: 0 };
  let sawScrape = false;
  for (let i = 0; i < 500; i++) {
    stepVehicle(c, R.veh, 0.005, { surface: 'asphalt', wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'] });
    if (c.cornerScrape?.some(v => v > 0)) sawScrape = true;
  }
  assert.ok(sawScrape, 'tilted chassis contact must emit cornerScrape sparks');
  assert.ok(Math.abs(c.rollRate) < 0.25 && (Math.abs(c.roll) < 0.2 || Math.cos(c.roll) < 0.25), `tilted car must settle upright or stop dead on side/roof (roll=${c.roll.toFixed(3)}, rollRate=${c.rollRate.toFixed(3)})`);
  assert.ok(Math.abs(c.omega) < 0.6, `spin must decay rapidly without Euler-disk precession (omega=${c.omega.toFixed(3)})`);
});

test('9. Physical wheelOmega: locked brakes stop wheel, wheelspin overspeeds, airborne coasts', () => {
  const R = makeRace('f2', 'monza');
  const c = JSON.parse(JSON.stringify(R.cars[0]));
  c.theta = 0; c.vx = 30; c.vy = 0; c.omega = 0; c.z = 0; c.vz = 0;
  c.in = { thr: 0, brk: 1, str: 0 };
  for (let i = 0; i < 20; i++) stepVehicle(c, R.veh, 0.01, { surface: 'asphalt', wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'] });
  assert.ok(c.wheelOmega[0] < (c.vLon / R.veh.rWheel) * 0.6, `locked front wheelOmega (${c.wheelOmega[0].toFixed(1)}) must drop below free-roll`);

  // Airborne wheel coasts with inertia
  const cAir = JSON.parse(JSON.stringify(R.cars[0]));
  cAir.theta = 0; cAir.vx = 30; cAir.vy = 0; cAir.z = 1.5; cAir.vz = 0; cAir.fz = [0, 0, 0, 0]; cAir._suspInit = true;
  cAir.wheelOmega = [90, 90, 90, 90];
  cAir.in = { thr: 0, brk: 0, str: 0 };
  stepVehicle(cAir, R.veh, 0.01, { surface: 'asphalt', wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'] });
  assert.ok(cAir.wheelOmega[0] > 85 && cAir.wheelOmega[0] < 90, `airborne wheel must coast with inertia (got ${cAir.wheelOmega[0]})`);
});

test('10. Open-wheel tread-velocity tire clip vaults trailing car and slows both wheels', () => {
  const rW = 0.34;
  // Leading car at x=2.85, y=1.45 so trailing FL wheel directly clips leading RR wheel
  const lead = { x: 2.85, y: 1.45, theta: 0, vx: 38, vy: 0, omega: 0, z: 0, vz: 0, pitchRate: 0, rollRate: 0, interlockT: 0, wheelOmega: [112, 112, 112, 112] };
  const trail = { x: 0, y: 0, theta: 0, vx: 52, vy: 0, omega: 0, z: 0, vz: 0, pitchRate: 0, rollRate: 0, interlockT: 0, wheelOmega: [153, 153, 153, 153] };
  const c = collectCarContacts(lead, trail, 2.5, 1.0, 570, 580, 570, 580, { openWheel: true, carKind: 'formula', Ix: 180, Iy: 520, hcg: 0.30, rWheel: rW, Iwheel: 1.15 });
  assert.ok(c && c.contactKind === 'wheelCandidate', `expected wheelCandidate, got ${c?.contactKind}`);
  const leadOm0 = lead.wheelOmega[3], trailOm0 = trail.wheelOmega[0];
  const res = solveContactConstraints([c], 6)[0];
  assert.equal(res.contactKind, 'wheelInterlock', 'high-speed tire clip must trigger wheelInterlock launch');
  assert.ok(trail.vz > 1.2 && trail.isAirborne, `trailing car must vault airborne (vz=${trail.vz})`);
  assert.ok(trail.pitchRate > 0.4, `trailing car must pitch up (pitchRate=${trail.pitchRate})`);
  assert.ok(lead.vz < 0, `leading car must receive equal-and-opposite downward impulse (vz=${lead.vz})`);
  assert.ok(trail.wheelOmega[0] < trailOm0 && lead.wheelOmega[3] < leadOm0, 'both colliding wheels must decelerate from tread shear');
});

test('11. Pit entry/exit cars collide with on-track traffic while lane/box cars stay isolated', () => {
  const place = (R, car, sRel, d, v, pitState) => {
    const G = R.G;
    const s = ((sRel % G.L) + G.L) % G.L;
    const ps = pose(G, s, d);
    car.s = s; car.p = 1 + s / G.L; car.d = d; car.v = v;
    car.x = ps.x; car.y = ps.y; car.theta = ps.a;
    car.vx = Math.cos(ps.a) * v; car.vy = Math.sin(ps.a) * v; car.omega = 0;
    car.pitState = pitState;
    car._syncP = car.p; car._syncD = car.d; car._syncV = car.v;
  };

  // Case A: pitState === 'entry' overlaps on-track car near pit entry
  {
    const rng = makeRng(101);
    const R = makeRace('gp', 'silverstone', 1, 101);
    const sEntry = (R.G.pit.entryStartS + R.G.pit.limitStartS) * 0.5;
    const [trackCar, pitCar] = R.cars;
    place(R, trackCar, sEntry, 0, 55, 'none');
    place(R, pitCar, sEntry + 1.5, 0.4, 25, 'entry');
    pitCar.stops = 1;
    const ev = step(R, 0.01, rng);
    const hitEv = ev.some(e => e.type === 'contact' || e.type === 'rub' || e.type === 'wheelRub' || e.type === 'interlock');
    assert.ok(hitEv, 'pit-entry car must collide with on-track car');
    assert.ok(Math.hypot(trackCar.vx, trackCar.vy) < 54, 'on-track car must receive collision impulse');
    assert.ok(Math.hypot(pitCar.vx, pitCar.vy) > 26, 'pit-entry car must receive collision impulse');
  }

  // Case B: pitState === 'exit' overlaps on-track car near pit exit
  {
    const rng = makeRng(102);
    const R = makeRace('gp', 'silverstone', 1, 102);
    const sExit = (R.G.pit.limitEndS + R.G.pit.exitEndS) * 0.5;
    const [trackCar, exitCar] = R.cars;
    place(R, trackCar, sExit, 0, 55, 'none');
    place(R, exitCar, sExit + 1.5, 0.4, 20, 'exit');
    const ev = step(R, 0.01, rng);
    const hitEv = ev.some(e => e.type === 'contact' || e.type === 'rub' || e.type === 'wheelRub' || e.type === 'interlock');
    assert.ok(hitEv, 'pit-exit car must collide with on-track car');
    assert.ok(Math.hypot(exitCar.vx, exitCar.vy) > 21, 'pit-exit car must receive collision impulse');
  }

  // Case C: pitState === 'entry' spun by impact cleanly exits pitState to 'none'
  {
    const rng = makeRng(103);
    const R = makeRace('gp', 'silverstone', 1, 103);
    const sEntry = (R.G.pit.entryStartS + R.G.pit.limitStartS) * 0.5;
    const [trackCar, pitCar] = R.cars;
    place(R, trackCar, sEntry, 0, 65, 'none');
    place(R, pitCar, sEntry + 1.4, 0.6, 20, 'entry');
    pitCar.omega = 5.0;
    pitCar.stops = 1;
    step(R, 0.01, rng);
    assert.equal(pitCar.pitState, 'none', 'spun pit-entry car must exit pit rail guidance');
    assert.equal(pitCar.stops, 0, 'aborted pit-entry stop must decrement stop counter');
  }

  // Case D: pitState === 'lane' and 'box' remain isolated from on-track traffic
  for (const isolatedState of ['lane', 'box']) {
    const rng = makeRng(104);
    const R = makeRace('gp', 'silverstone', 1, 104);
    const sMid = isolatedState === 'lane' ? R.G.pit.limitStartS + 5 : (R.G.pit.limitStartS + R.G.pit.limitEndS) * 0.5;
    const dPit = R.G.pit.laneD;
    const [trackCar, pitCar] = R.cars;
    place(R, trackCar, sMid, dPit, 50, 'none');
    place(R, pitCar, sMid + 1.0, dPit, isolatedState === 'box' ? 0 : 20, isolatedState);
    pitCar.pitT = 5;
    const ev = step(R, 0.01, rng);
    assert.equal(pitCar.pitState, isolatedState, `pitCar must remain in ${isolatedState}`);
    const hitEv = ev.some(e => e.type === 'contact' || e.type === 'rub' || e.type === 'wheelRub' || e.type === 'interlock');
    assert.ok(!hitEv, `pitState='${isolatedState}' car must remain isolated from on-track cars`);
  }
});

test('12. Fire spawn gating (rare blowups, zero on routine DNFs) and clean recovery extinguishment', () => {
  let seed = 101;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const st = playerStats(TIER.f4, {});
  const ai = Array.from({ length: 11 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st, drv: driverTraits(TIER.f4, st, 'Balanced', rng) }));
  const R = newRace(TIER.f4, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: driverTraits(TIER.f4, st, 'Balanced', rng), mode: 'normal' }, ai, rng);
  grid(R, rng); R.state = 'racing';

  // Routine Detached wheel and Beached retirements must never ignite fire
  retire(R, R.cars[1], 'Detached wheel', rng, []);
  retire(R, R.cars[2], 'Beached', rng, []);
  assert.equal(R.cars[1].fire, 0, 'Detached wheel retirement must not trigger fire');
  assert.equal(R.cars[2].fire, 0, 'Beached retirement must not trigger fire');

  // Mechanical retirements only rarely ignite catastrophic engine-bay fire
  let mechFires = 0;
  for (let i = 3; i < 12; i++) {
    retire(R, R.cars[i], 'Mechanical', rng, []);
    if (R.cars[i].fire > 0) mechFires++;
  }
  assert.ok(mechFires < 6, `Mechanical DNFs must rarely catch fire (got ${mechFires}/9)`);

  // clearWreck must completely extinguish fire
  R.cars[1].fire = 0.85;
  clearWreck(R, R.cars[1]);
  assert.equal(R.cars[1].fire, 0, 'clearWreck must extinguish fire to 0');
});

console.log(`crash-physics-test: ${passed} tests passed`);
