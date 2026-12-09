// Crash overhaul checks: 3D impact torque, wall grab, tripping, 3-stage damage, shake attenuation, collision audio.
import assert from 'node:assert/strict';
import { TIER, getPartSpec } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, applySlotImpulseDamage } from '../js/sim.js';
import { collectCarContacts, solveContactConstraints, resolveCarWallCollision } from '../js/collisions.js';
import { stepVehicle } from '../js/physics.js';
import { computeImpactShake } from '../js/track3d-math.js';
import { createEventSfx, MAX_ACTIVE_VOICES } from '../js/audio-sfx.js';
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

test('6. Collision audio: velocity tiers, materials, voice cap, cooldown, compressor bus', () => {
  const srcsFor = (ev) => { const r = audioRig(); r.sfx.onEvents([ev], { cars: [carAt(0)] }); return r.st.srcs; };
  const low = srcsFor({ type: 'contact', a: carAt(0), b: carAt(1), sev: 0.15 });
  const mid = srcsFor({ type: 'contact', a: carAt(0), b: carAt(1), sev: 0.5 });
  const high = srcsFor({ type: 'contact', a: carAt(0), b: carAt(1), sev: 1.0 });
  assert.ok(high >= 5 && high > mid && mid >= low, `tiers low=${low} mid=${mid} high=${high}`);

  const ringQ = kind => {
    const r = audioRig();
    r.sfx.onEvents([{ type: 'wall', c: carAt(0), imp: 1.0, barrierKind: kind }], { cars: [carAt(0)] });
    return r.st.biquads.filter(b => b.Q.value >= 5).length;
  };
  assert.ok(ringQ('armco') >= 2, 'armco has metallic resonant ring');
  assert.equal(ringQ('tire'), 0, 'tire wall has no metallic ring');
  assert.equal(ringQ('concrete'), 0, 'concrete is a dead thud, no ring');

  const r = audioRig();
  assert.equal(r.st.comps, 0);
  r.sfx.onEvents([{ type: 'wall', c: carAt(0), imp: 0.5, barrierKind: 'concrete' }], { cars: [carAt(0)] });
  assert.equal(r.st.comps, 1, 'non-clipping compressor bus created once');
  const before = r.st.panners;
  r.sfx.onEvents([{ type: 'wall', c: carAt(0), imp: 0.5, barrierKind: 'concrete' }], { cars: [carAt(0)] });
  assert.equal(r.st.panners, before, 'per-car cooldown blocks the repeat');

  const cap = audioRig();
  for (let i = 0; i < 10; i++) {
    const evs = [0, 1, 2, 3].map(k => ({ type: 'wall', c: carAt(i * 4 + k), imp: 0.5, barrierKind: 'concrete' }));
    cap.sfx.onEvents(evs, { cars: [] });
    if (i === 0) assert.ok(cap.st.panners <= 4, 'max 4 voices per tick');
  }
  assert.ok(cap.st.panners <= MAX_ACTIVE_VOICES, `voice cap ${cap.st.panners}`);
});

console.log(`crash-physics-test: ${passed} tests passed`);
