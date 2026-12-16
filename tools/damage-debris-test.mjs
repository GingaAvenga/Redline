import assert from 'node:assert/strict';
import { TIER, CAR_SHAPES, PART_SPECS, registerPartSpec, getPartSpec } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { pose, surfaceAt } from '../js/geometry.js';
import {
  newRace, grid, step,
  recomputeCarDamageFromSlots, applySlotImpulseDamage,
  spawnTrackDebris, stepDebris, computePitRepairTime,
  ensureSurfaceDeform, resetSurfaceDeform, sampleSurfaceDeform, stampSurfaceDeform, addSpill, querySpill,
} from '../js/sim.js';
import { collectCarContacts, solveContactConstraints, resolveCarWallCollision } from '../js/collisions.js';
import { playerStats, driverTraits } from '../js/skills.js';
import { marshalsTick } from '../js/sim-control.js';
import { think } from '../js/sim-ai.js';

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`PASS: ${name}`);
  passed++;
}

function makeRng(seed = 1234) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeRace(tierId, trackId, nAi = 2, seed = 42) {
  const rng = makeRng(seed);
  const tier = TIER[tierId];
  const st = playerStats(tier, {});
  const drv = driverTraits(tier, st, 'Balanced', rng);
  const ai = Array.from({ length: nAi }, (_, i) => ({
    name: `AI${i}`, num: i + 2, c1: '#3355cc', c2: '#ffffff', team: 'T', st,
    drv: driverTraits(tier, st, 'Balanced', rng),
  }));
  const R = newRace(tier, TRACKS[trackId], { name: 'Me', num: 1, c1: '#e3261b', c2: '#ffffff', team: 'R', st, drv, mode: 'normal' }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  return { R, rng };
}

test('1. PART_SPECS covers all 9 car classes & CAR_SHAPES slots with required fields and variants', () => {
  const classes = ['kart', 'formula', 'gp', 'indy', 'gt', 'proto', 'hyper', 'stock', 'truck'];
  const reqFields = ['mass', 'restitution', 'yieldImpulse', 'breakImpulse', 'normalWeight', 'tangentWeight', 'frontAero', 'rearAero', 'drag', 'latGrip', 'steerBiasScale'];
  for (const kind of classes) {
    assert(PART_SPECS[kind], `PART_SPECS missing class ${kind}`);
    const shapeSlots = new Set(CAR_SHAPES[kind].map(s => s.slot));
    for (const slot of shapeSlots) {
      const sp = getPartSpec(kind, slot, 'default');
      assert(sp, `PART_SPECS missing ${kind}.${slot}.default`);
      for (const f of reqFields) {
        assert(Number.isFinite(sp[f]), `${kind}.${slot}.default.${f} must be finite`);
      }
      assert(sp.breakImpulse > sp.yieldImpulse && sp.yieldImpulse > 0, `${kind}.${slot} must have 0 < yield < break`);
    }
  }
  const defWing = getPartSpec('gp', 'frontWing', 'default');
  const reinfWing = getPartSpec('gp', 'frontWing', 'reinforced');
  const lightWing = getPartSpec('gp', 'frontWing', 'lightweight');
  assert(reinfWing.breakImpulse > defWing.breakImpulse && defWing.breakImpulse > lightWing.breakImpulse,
    'reinforced > default > lightweight breakImpulse');
  assert(lightWing.frontAero > defWing.frontAero && lightWing.mass < defWing.mass,
    'lightweight variant has higher frontAero and lower mass');
});

test('2. Elastic vs plastic vs detachment impulse thresholds across classes & variants (zero rng)', () => {
  for (const [tierId, slot, variantId] of [
    ['gp', 'frontWing', 'default'],
    ['gp', 'frontWing', 'reinforced'],
    ['gt3', 'splitter', 'default'],
    ['cup', 'frontBumper', 'default'],
    ['kart', 'bumpers', 'default'],
  ]) {
    const { R } = makeRace(tierId, tierId === 'kart' ? 'newcastle' : 'monza', 1, 7);
    const c = R.cars[0];
    c.parts[slot] = variantId;
    const spec = getPartSpec(R.carKind, slot, variantId);
    const ev = [];

    // Below yieldImpulse -> strictly elastic (D === 0, no debris)
    const elasticJ = (spec.yieldImpulse * 0.85) / spec.normalWeight;
    const r0 = applySlotImpulseDamage(R, c, slot, elasticJ, 0, c.x + 1, c.y + 0.2, 1, 0, null, ev);
    assert.equal(r0.dD, 0, `${tierId}.${slot}.${variantId}: elastic hit must yield dD=0`);
    assert.equal(c.slotDmg[slot]?.D || 0, 0, `${tierId}.${slot}.${variantId}: elastic hit must leave D=0`);
    assert.equal(R.debris.length, 0, 'elastic hit must not spawn debris');

    // Between yield and break -> progressive plastic accumulation (0 < D < 1)
    const midJ = (spec.yieldImpulse + (spec.breakImpulse - spec.yieldImpulse) * 0.55) / spec.normalWeight;
    const r1 = applySlotImpulseDamage(R, c, slot, midJ, 0, c.x + 1, c.y + 0.2, 1, 0, null, ev);
    assert(r1.D > 0 && r1.D < 1 && !r1.detached, `${tierId}.${slot}.${variantId}: mid hit should deform without detaching, got D=${r1.D}`);
    const dAfter1 = r1.D;

    // Repeated plastic hit accumulates deterministically
    const r2 = applySlotImpulseDamage(R, c, slot, midJ, 0, c.x + 1, c.y + 0.2, 1, 0, null, ev);
    assert(r2.D > dAfter1, 'second plastic hit must accumulate damage');

    // Above breakImpulse -> detachment (D === 1, detached === true, debris spawned, massDelta < 0)
    const breakJ = (spec.breakImpulse * 1.15) / spec.normalWeight;
    const r3 = applySlotImpulseDamage(R, c, slot, breakJ, 0, c.x + 1, c.y + 0.2, 1, 0, null, ev);
    assert.equal(r3.detached, true, `${tierId}.${slot}.${variantId}: break hit must detach`);
    assert.equal(c.slotDmg[slot].D, 1);
    assert.equal(R.debris.length, 1, 'detachment must spawn persistent debris in R.debris');
    assert.equal(c.massDelta, -spec.mass, 'detached part must reduce car mass by spec.mass');
  }

  // Custom registered variant drives penalties with zero hardcoded slot branches
  registerPartSpec('gp', 'frontWing', 'testAeroBoost', {
    mass: 9, yieldImpulse: 500, breakImpulse: 1500, frontAero: 0.62, drag: 0.15,
  });
  const { R } = makeRace('gp', 'monza', 1, 9);
  const c = R.cars[0];
  c.parts.frontWing = 'testAeroBoost';
  applySlotImpulseDamage(R, c, 'frontWing', 2000, 0, c.x + 2, c.y, 1, 0, null, []);
  assert.equal(c.slotDmg.frontWing.detached, true);
  assert(Math.abs(c.frontAeroLoss - 0.62) < 1e-6, `expected frontAeroLoss=0.62 from custom variant, got ${c.frontAeroLoss}`);
  assert(Math.abs(c.dragPen - 0.15) < 1e-6, `expected dragPen=0.15 from custom variant, got ${c.dragPen}`);
});

test('3. Multi-point contact attribution in collectCarContacts/solveContactConstraints & wall slot detection', () => {
  // Angled open-wheel contact hitting both frontWing and wheel/sidepod on distinct points
  const a = { x: 0, y: 0, theta: 0, vx: 30, vy: 0, omega: 0 };
  const b = { x: 3.1, y: 1.05, theta: -0.35, vx: 15, vy: -2, omega: 0 };
  const contact = collectCarContacts(a, b, 2.75, 1.1, 800, 1150, 800, 1150, { openWheel: true, carKind: 'gp' });
  assert(contact && contact.points.length >= 2, `expected multi-point contact, got ${contact?.points?.length}`);
  for (const pt of contact.points) {
    assert(pt.slotA && pt.slotB, `every contact point must carry slotA/slotB, got ${pt.slotA}/${pt.slotB}`);
  }
  const solved = solveContactConstraints([contact], 6)[0];
  assert(Array.isArray(solved.points) && solved.points.length === contact.points.length, 'solved result must expose points[]');
  const sumJn = solved.points.reduce((s, p) => s + p.jnAcc, 0);
  assert(Math.abs(sumJn - solved.jn) < 1e-6, 'sum of point jnAcc must equal total jn');

  // Wall collision identifies struck CAR_SHAPES slot(s) and returns jn, jt, slots[]
  const G = {
    N: 4, ds: 10, L: 40, pitSide: 1,
    cx: [0, 10, 20, 30], cy: [0, 0, 0, 0],
    nx: [0, 0, 0, 0], ny: [1, 1, 1, 1],
  };
  const cw = { x: 5, y: 9.5, theta: 0.35, vx: 25 * Math.cos(0.35), vy: 25 * Math.sin(0.35), omega: 0, s: 5 };
  const wRes = resolveCarWallCollision(cw, 2.75, 1.1, 800, 1150, G, 10.0, false, { carKind: 'gp', openWheel: true });
  assert(wRes.hit && wRes.jn > 0, 'wall hit must produce positive normal impulse');
  assert(Array.isArray(wRes.slots) && wRes.slots.length >= 1, 'wall hit must attribute struck CAR_SHAPES slot(s)');
  assert(wRes.slots[0].slot && wRes.slots[0].jn > 0, 'struck wall slot must carry positive jn');
});

test('4. R.debris pool cap eviction (oldest off-line first), settling, heavy SAT collision & secondary shatter', () => {
  const { R, rng } = makeRace('gp', 'monza', 2, 19);
  const c0 = R.cars[0], c1 = R.cars[1];
  const specWing = getPartSpec('gp', 'frontWing', 'default');

  // Fill beyond pool cap (48): verify oldest off-line piece is evicted before on-line pieces
  const pOn = pose(R.G, 300, 0);
  const pOff = pose(R.G, 320, R.G.hw * 1.35);
  const onDeb = spawnTrackDebris(R, c0, 'frontWing', specWing, pOn.x, pOn.y, 1, 0, 2000, 0);
  onDeb.onLine = true; onDeb.age = 20;
  const offDeb = spawnTrackDebris(R, c0, 'frontWing', specWing, pOff.x, pOff.y, 1, 0, 2000, 0);
  offDeb.onLine = false; offDeb.age = 30;
  for (let i = 0; i < 48; i++) {
    const d = spawnTrackDebris(R, c0, 'frontWing', specWing, pOn.x + i * 0.1, pOn.y, 1, 0, 1500, 0);
    d.onLine = true;
  }
  assert.equal(R.debris.length, 48, 'R.debris must stay bounded at pool cap 48');
  assert(!R.debris.includes(offDeb), 'oldest off-line debris must be evicted first');

  // Reset debris and test settling, heavy SAT impulse deflection, and secondary shatter
  R.debris.length = 0;
  const pDeb = pose(R.G, 400, 0);
  const heavy = spawnTrackDebris(R, c0, 'frontWing', specWing, pDeb.x, pDeb.y, 1, 0, 1200, 0);
  heavy.vx = 4; heavy.vy = 0; heavy.vz = 1.5; heavy.z = 0.2; heavy.spawnGrace = 0;
  for (let k = 0; k < 400 && !heavy.settled; k++) {
    stepDebris(R, [], 0.01, rng, []);
  }
  assert.equal(heavy.settled, true, 'debris must settle under gravity and ground friction');

  // High-speed car hits settled heavy debris -> rigid-body deflection + secondary shatter into light pieces
  const pHit = pose(R.G, heavy.s, heavy.d);
  c1.x = heavy.x - Math.cos(pHit.a) * (R.L * 0.48);
  c1.y = heavy.y - Math.sin(pHit.a) * (R.L * 0.48);
  c1.theta = pHit.a; c1.vx = Math.cos(pHit.a) * 35; c1.vy = Math.sin(pHit.a) * 35; c1.v = 35; c1.omega = 0;
  c1.z = 0; c1.s = heavy.s; c1.d = heavy.d;
  const vBefore = c1.v;
  const ev = [];
  stepDebris(R, [c1], 0.01, rng, ev);
  assert(c1.v < vBefore, `heavy debris SAT impact must slow/deflect car (before=${vBefore}, after=${c1.v})`);
  assert(ev.some(e => e.type === 'debrisShatter'), 'high-energy impact on heavy wing debris must trigger secondary shatter');
  assert(R.debris.length >= 2 && R.debris.every(d => d.debrisClass === 'light' && d.shattered),
    'shattered heavy piece must be replaced by light shattered fragments');
  assert(R.debris.every(d => d.mass < 1 && d.radius < heavy.radius));
  // Under pressure, a shatter must not splice out another primary or tick it twice.
  R.debris.length = 0;
  for (let i = 0; i < 48; i++) {
    const d = spawnTrackDebris(R, c0, 'frontWing', specWing,
      c1.x + Math.cos(c1.theta) * R.L * 0.43, c1.y + Math.sin(c1.theta) * R.L * 0.43, 1, 0, 0, 0);
    Object.assign(d, { settled: true, hitCool: i ? 1 : 0, z: 0, vx: 0, vy: 0, omega: 0 });
  }
  const survivors = R.debris.slice(1);
  stepDebris(R, [c1], 0.01, rng, []);
  assert.equal(R.debris.length, 48);
  assert.equal(new Set(R.debris.map(d => d.id)).size, 48);
  assert(R.debris.some(d => d.shattered));
  assert(survivors.every(d => R.debris.includes(d) && d.age === 0.01));
});

test('5. Light debris scatter, underfloor aero/drag penalty & deterministic puncture accumulation', () => {
  const { R, rng } = makeRace('gp', 'monza', 1, 23);
  const c = R.cars[0];
  const p0 = pose(R.G, 500, 0);
  c.x = p0.x; c.y = p0.y; c.theta = p0.a; c.vx = Math.cos(p0.a) * 48; c.vy = Math.sin(p0.a) * 48; c.v = 48;
  c.s = 500; c.d = 0; c.z = 0;

  // Place 3 light carbon shards directly under car path to trigger scatter + underfloor penalty + deterministic puncture
  for (let i = 0; i < 3; i++) {
    const sh = spawnTrackDebris(R, c, 'frontWing', { mass: 1.2, debrisClass: 'light', debrisKind: 'carbon', shatterPieces: 0 }, c.x + 0.1 * i, c.y + 0.1, 1, 0, 0, 0);
    sh.debrisClass = 'light';
    sh.shattered = true;
    sh.settled = true;
    sh.z = 0;
    sh.vx = 0; sh.vy = 0; sh.vz = 0;
    sh.spawnGrace = 0;
    sh.hitCool = 0;
  }
  const ev = [];
  stepDebris(R, [c], 0.01, rng, ev);
  assert(c.underfloorDragPen > 0 && c.underfloorAeroPen > 0, 'light debris must apply underfloor drag/aero penalty');
  assert(R.debris.some(d => !d.settled && Math.hypot(d.vx, d.vy) > 2), 'light debris must scatter on contact');
  assert.equal(c.puncture, 1, 'accumulated high-speed light carbon hits must deterministically puncture tire');
});

test('6. Local yellow, Safety Car cleanup threshold, AI debris avoidance & pit-stop repair', () => {
  const { R, rng } = makeRace('gp', 'monza', 2, 31);
  const c0 = R.cars[0], c1 = R.cars[1];
  const specWing = getPartSpec('gp', 'frontWing', 'default');

  // 1 heavy on-line settled piece -> local yellow, no SC yet
  const p1 = pose(R.G, 600, 0);
  const d1 = spawnTrackDebris(R, c0, 'frontWing', specWing, p1.x, p1.y, 1, 0, 0, 0);
  d1.settled = true; d1.z = 0; d1.vx = 0; d1.vy = 0; d1.onLine = true;
  stepDebris(R, [], 0.01, rng, []);
  assert.equal(R.localYellows.length, 1, 'settled heavy on-track debris must create a local yellow');
  assert.equal(R.sc, 0, 'single heavy debris piece must not immediately deploy SC');

  // 2nd heavy on-line settled piece -> deploys Safety Car
  const p2 = pose(R.G, 610, 0);
  const d2 = spawnTrackDebris(R, c0, 'frontWing', specWing, p2.x, p2.y, 1, 0, 0, 0);
  d2.settled = true; d2.z = 0; d2.vx = 0; d2.vy = 0; d2.onLine = true;
  const scEv = [];
  stepDebris(R, [], 0.01, rng, scEv);
  assert(R.sc > 0 && scEv.some(e => e.type === 'sc'), 'heavy racing-line debris threshold must deploy Safety Car');

  // Pit repair time & restoration
  const { R: Rpit, rng: rngPit } = makeRace('gp', 'monza', 1, 37);
  const cp = Rpit.cars[0];
  assert.equal(computePitRepairTime(Rpit, cp), 0, 'undamaged car has 0 pit repair penalty');
  applySlotImpulseDamage(Rpit, cp, 'frontWing', specWing.breakImpulse * 1.2, 0, cp.x + 2, cp.y, 1, 0, rngPit, []);
  const repT = computePitRepairTime(Rpit, cp);
  assert(Math.abs(repT - specWing.pitReplaceTime) < 1e-6, `detached frontWing must add ${specWing.pitReplaceTime}s pit time, got ${repT}`);

  // Run car through pit stop and verify full repair
  const G = Rpit.G;
  const entryS = (((G.pit.entryStartS + 5) % G.L) + G.L) % G.L;
  cp.p = 1 + entryS / G.L; cp.s = entryS; cp.d = G.pit.side * G.hw * 0.72; cp.v = 25; cp.pitReq = true;
  let sawPitRepair = false;
  for (let i = 0; i < 1600; i++) {
    const evs = step(Rpit, 0.05, rngPit);
    if (evs.some(e => e.type === 'pitRepair' && e.c === cp)) sawPitRepair = true;
    if (sawPitRepair && cp.pitState === 'none') break;
  }
  assert(sawPitRepair, 'pit stop must emit pitRepair event');
  assert.equal(cp.slotDmg.frontWing.detached, false, 'pit stop must replace detached frontWing');
  assert.equal(cp.slotDmg.frontWing.D, 0, 'pit stop must restore slot D to 0');
  assert.equal(cp.frontAeroLoss, 0, 'pit stop must clear frontAeroLoss');
  assert.equal(cp.massDelta, 0, 'pit stop must restore massDelta to 0');
});

test('7. Track-space (s, d) surface deformation, two-stage pickup (grass_clippings -> dark_mud), deposit, and tire cleanup', () => {
  const { R, rng } = makeRace('gp', 'monza', 1, 77);
  const G = R.G;
  const c = R.cars[0];
  // Find a point on grass off-track
  let sTest = 400;
  const dGrass = G.hw + 3.5;
  for (let s = 300; s < G.L - 100; s += 20) {
    const seg = Math.floor(s / G.ds) % G.N;
    if (surfaceAt(G, s, dGrass, seg, false) === 'grass') { sTest = s; break; }
  }
  const segTest = Math.floor(sTest / G.ds) % G.N;
  assert.equal(surfaceAt(G, sTest, dGrass, segTest, false), 'grass', 'test point must be on grass');
  assert.deepEqual(sampleSurfaceDeform(R.surfaceDeform, sTest, dGrass), { depth: 0, berm: 0, tear: 0, wear: 0 }, 'fresh grass starts undeformed');
  assert.equal(R.surfaceDeform, undefined, 'surfaceDeform grid is lazily allocated');

  // Stamp deformation and verify R/B/A in trough, G berms on tire edges, and version increment
  const changed = stampSurfaceDeform(R, sTest, dGrass, { widthM: 0.32, lengthM: 1.5, depth: 0.40, berm: 0.36, tear: 0.45, wear: 0.35 });
  assert.equal(changed, true, 'first stamp must modify surfaceDeform');
  const ver1 = R.surfaceDeform.ver;
  assert(ver1 > 0, 'stamping must increment surfaceDeform.ver');
  const sCenter = sampleSurfaceDeform(R.surfaceDeform, sTest, dGrass);
  assert(sCenter.depth > 0.15 && sCenter.tear > 0.15 && sCenter.wear > 0.10, `trough center must have depth/tear/wear, got ${JSON.stringify(sCenter)}`);
  const sBermL = sampleSurfaceDeform(R.surfaceDeform, sTest, dGrass + 0.32);
  const sBermR = sampleSurfaceDeform(R.surfaceDeform, sTest, dGrass - 0.32);
  assert(sBermL.berm > 0.05 && sBermR.berm > 0.05, `tire edges must push raised G berms, got L=${sBermL.berm}, R=${sBermR.berm}`);

  // Place car on intact grass (tear < 0.5): tire loads grass_clippings
  const sFresh = sTest + 15;
  const pFresh = pose(G, sFresh, dGrass);
  c.s = sFresh; c.d = dGrass; c.segIdx = Math.floor(sFresh / G.ds) % G.N; c.p = sFresh / G.L; c.x = pFresh.x; c.y = pFresh.y; c.theta = pFresh.a;
  c.v = 18; c.vx = Math.cos(pFresh.a) * 18; c.vy = Math.sin(pFresh.a) * 18;
  c.tireDirt = [0, 0, 0, 0]; c.tireDirtKind = ['dirt', 'dirt', 'dirt', 'dirt'];
  step(R, 0.05, rng);
  assert(c.tireDirt.some(v => v > 0), 'driving on grass must load tireDirt');
  assert(c.tireDirtKind.some(k => k === 'grass_clippings'), 'intact grass (<0.5 tear) must load grass_clippings');

  // Tear up the grass past 0.7 tear at a fresh spot, then drive through -> loads dark_mud
  let sRut = sTest + 40;
  for (let s = sTest + 40; s < G.L - 100; s += 20) {
    const seg = Math.floor(s / G.ds) % G.N;
    if (surfaceAt(G, s, dGrass, seg, false) === 'grass') { sRut = s; break; }
  }
  const segRut = Math.floor(sRut / G.ds) % G.N;
  const pRut = pose(G, sRut, dGrass);
  for (let k = -2; k <= 2; k++) {
    stampSurfaceDeform(R, sRut + k * 1.2, dGrass, { widthM: 2.5, lengthM: 2.5, depth: 0.85, berm: 0.6, tear: 0.90, wear: 0.85 });
  }
  assert(sampleSurfaceDeform(R.surfaceDeform, sRut, dGrass).tear >= 0.7, 'torn rut must exceed 0.7 tear');
  c.s = sRut; c.d = dGrass; c.segIdx = segRut; c.p = sRut / G.L; c.x = pRut.x; c.y = pRut.y; c.theta = pRut.a;
  c.v = 16; c.vx = Math.cos(pRut.a) * 16; c.vy = Math.sin(pRut.a) * 16;
  c.tireDirt = [0, 0, 0, 0]; c.tireDirtKind = ['dirt', 'dirt', 'dirt', 'dirt'];
  step(R, 0.05, rng);
  assert(c.tireDirtKind.some(k => k === 'dark_mud'), 'torn grass (>=0.5 tear) must load dark_mud');

  // Return loaded car to asphalt -> deposits dark_mud spill, then subsequent passes sweep/clear it
  const sAsph = 520;
  const segAsph = Math.floor(sAsph / G.ds) % G.N;
  const pAsph = pose(G, sAsph, 0);
  c.s = sAsph; c.d = 0; c.segIdx = segAsph; c.p = sAsph / G.L; c.x = pAsph.x; c.y = pAsph.y; c.theta = pAsph.a;
  c.v = 24; c.vx = Math.cos(pAsph.a) * 24; c.vy = Math.sin(pAsph.a) * 24;
  c.tireDirt = [0.9, 0.9, 0.9, 0.9]; c.tireDirtKind = ['dark_mud', 'dark_mud', 'dark_mud', 'dark_mud'];
  c.spillCool = 0;
  step(R, 0.05, rng);
  assert(R.spills.some(sp => sp.kind === 'dark_mud'), 'muddy tire returning to asphalt must deposit dark_mud spill');

  // Verify tire-cleanup sweeps both grass_clippings and dark_mud spills
  const spG = addSpill(R, 700, 0, 'grass_clippings', 0.8, 2.0);
  const spM = addSpill(R, 720, 0, 'dark_mud', 0.8, 2.0);
  assert(spG && spM, 'both grass_clippings and dark_mud spills must be created');
  const amtG0 = spG.amount, amtM0 = spM.amount;
  const pG = pose(G, 700, 0);
  c.s = 700; c.d = 0; c.segIdx = Math.floor(700 / G.ds) % G.N; c.p = 700 / G.L; c.x = pG.x; c.y = pG.y; c.theta = pG.a;
  c.v = 30; c.vx = Math.cos(pG.a) * 30; c.vy = Math.sin(pG.a) * 30;
  c.tireDirt = [0, 0, 0, 0];
  step(R, 0.05, rng);
  assert(spG.amount < amtG0, 'driving over grass_clippings spill must sweep/reduce its amount');

  const pM = pose(G, 720, 0);
  c.s = 720; c.d = 0; c.segIdx = Math.floor(720 / G.ds) % G.N; c.p = 720 / G.L; c.x = pM.x; c.y = pM.y; c.theta = pM.a;
  c.v = 30; c.vx = Math.cos(pM.a) * 30; c.vy = Math.sin(pM.a) * 30;
  c.tireDirt = [0, 0, 0, 0];
  step(R, 0.05, rng);
  assert(spM.amount < amtM0, 'driving over dark_mud spill must sweep/reduce its amount');
});

test('9. Track-space (s, d) loop-wrapping vs. open-stage clamping & configurable persistence reset/retain', () => {
  // Closed circuit (isLoop = true): stamping near s = L - 0.5 wraps smoothly across s = 0
  const loopR = { G: { L: 200, hw: 7.5 }, isLoop: true, persistSurfaceDeform: false };
  const loopDeform = ensureSurfaceDeform(loopR, { width: 256, height: 64, dMax: 20 });
  assert.equal(loopDeform.isLoop, true);
  assert.equal(loopDeform.persist, false);
  stampSurfaceDeform(loopR, 199.6, 9.0, { widthM: 0.4, lengthM: 2.0, depth: 0.8, berm: 0.6, tear: 0.85, wear: 0.7 });
  const atWrapPos = sampleSurfaceDeform(loopDeform, 0.2, 9.0);
  const atWrapNeg = sampleSurfaceDeform(loopDeform, -0.4, 9.0);
  assert(atWrapPos.depth > 0.2 && atWrapNeg.depth > 0.2, `closed loop must wrap across s=0/L, got +0.2=${atWrapPos.depth}, -0.4=${atWrapNeg.depth}`);
  assert(Math.abs(sampleSurfaceDeform(loopDeform, 199.6, 9.0).depth - sampleSurfaceDeform(loopDeform, 399.6, 9.0).depth) < 1e-6, 'loop sample must be periodic mod L');

  // Default circuit reset clears deformation
  const verBeforeReset = loopDeform.ver;
  assert.equal(resetSurfaceDeform(loopR), true, 'non-persistent circuit must reset on resetSurfaceDeform(R)');
  assert(loopDeform.ver > verBeforeReset, 'reset must increment version');
  assert.equal(sampleSurfaceDeform(loopDeform, 199.6, 9.0).depth, 0, 'reset must zero out deformation');

  // Open point-to-point rally stage (isLoop = false, persistSurfaceDeform = true)
  const rallyR = { G: { L: 200, hw: 6.0 }, isLoop: false, persistSurfaceDeform: true };
  const rallyDeform = ensureSurfaceDeform(rallyR, { width: 256, height: 64, dMax: 20 });
  assert.equal(rallyDeform.isLoop, false);
  assert.equal(rallyDeform.persist, true);
  stampSurfaceDeform(rallyR, 199.6, 8.0, { widthM: 0.4, lengthM: 2.0, depth: 0.85, berm: 0.6, tear: 0.9, wear: 0.75 });
  const atEnd = sampleSurfaceDeform(rallyDeform, 199.6, 8.0);
  const atStart = sampleSurfaceDeform(rallyDeform, 0.2, 8.0);
  const pastEnd = sampleSurfaceDeform(rallyDeform, 250.0, 8.0);
  assert(atEnd.depth > 0.3, 'open stage must stamp near finish s=L');
  assert.equal(atStart.depth, 0, 'open stage must NOT wrap from s=L to s=0');
  assert(Math.abs(pastEnd.depth - sampleSurfaceDeform(rallyDeform, 200.0, 8.0).depth) < 1e-6, 'open stage sample must clamp s > L to L');
  assert.equal(sampleSurfaceDeform(rallyDeform, 100, 25.0).depth, 0, 'out-of-bounds |d| > dMax must return 0');

  // Persistent rally stage retains ruts across normal race reset, clears only on force = true
  assert.equal(resetSurfaceDeform(rallyR, false), false, 'persistent stage must retain ruts on normal reset');
  assert(sampleSurfaceDeform(rallyDeform, 199.6, 8.0).depth > 0.3, 'ruts must remain after non-forced reset');
  assert.equal(resetSurfaceDeform(rallyR, true), true, 'forced reset must clear persistent stage');
  assert.equal(sampleSurfaceDeform(rallyDeform, 199.6, 8.0).depth, 0, 'forced reset must zero all ruts');
});

test('8. Grass wear scales with slip angle and weight: light roll flattens, sideways slide tears dark ruts on the first pass', () => {
  const passOnGrass = (slipYaw, sStart, mass) => {
    const { R, rng } = makeRace('gp', 'monza', 1, 91);
    const G = R.G, c = R.cars[0];
    const dGrass = G.hw + 3.5;
    let sTest = sStart;
    for (let s = sStart; s < G.L - 100; s += 20) {
      const seg = Math.floor(s / G.ds) % G.N;
      if (surfaceAt(G, s, dGrass, seg, false) === 'grass') { sTest = s; break; }
    }
    const seg = Math.floor(sTest / G.ds) % G.N;
    const p = pose(G, sTest, dGrass);
    if (mass) c.massDelta = mass - R.veh.mass;
    c.s = sTest; c.d = dGrass; c.segIdx = seg; c.p = sTest / G.L; c.x = p.x; c.y = p.y; c.theta = p.a;
    c._syncP = c.p; c._syncD = c.d; c._syncV = 18;
    c.v = 18; c.vx = Math.cos(p.a - slipYaw) * 18; c.vy = Math.sin(p.a - slipYaw) * 18; c.omega = 0;
    c.tireDirt = [0, 0, 0, 0]; c.tireDirtKind = ['dirt', 'dirt', 'dirt', 'dirt'];
    step(R, 0.05, rng);
    return { wear: Math.max(...c.wheelGrassWear), kinds: c.tireDirtKind.slice() };
  };
  const roll = passOnGrass(0, 300);
  const slide = passOnGrass(0.6, 300);
  assert(roll.wear > 0.05, `light roll must flatten grass (wear ${roll.wear})`);
  assert(roll.kinds.every(k => k !== 'dark_mud'), 'light straight roll must not tear up mud');
  assert(slide.wear > roll.wear * 2, `sideways slide must wear far more than roll (${slide.wear} vs ${roll.wear})`);
  assert(slide.wear >= 0.5 && slide.kinds.some(k => k === 'dark_mud'), `one sideways pass must tear dark ruts (wear ${slide.wear})`);
  const heavy = passOnGrass(0.3, 300, 1600), light = passOnGrass(0.3, 300, 400);
  assert(heavy.wear > light.wear, `heavier car must dig deeper (${heavy.wear} vs ${light.wear})`);
});

test('10. Dynamic uSurfaceMap longitudinal resolution & smooth diagonal metric capsule continuity', () => {
  // Dynamic width scaling with track length G.L clamped to [2048, 8192], keeping H = 256
  const shortR = { G: { L: 700, hw: 4.5 } };
  const medR = { G: { L: 1800, hw: 7.5 } };
  const longR = { G: { L: 5300, hw: 7.5 } };
  const dShort = ensureSurfaceDeform(shortR);
  const dMed = ensureSurfaceDeform(medR);
  const dLong = ensureSurfaceDeform(longR);
  assert.equal(dShort.width, 2048, 'short kart circuit must stay compact at W=2048');
  assert.equal(dMed.width, 4096, 'medium circuit must scale to W=4096');
  assert.equal(dLong.width, 8192, 'long GP circuit must scale up to W=8192');
  assert.equal(dLong.height, 256, 'surfaceDeform height must remain 256');
  assert(dLong.L / dLong.width < 0.66, `long GP m/texel must be ~0.5-0.65m, got ${dLong.L / dLong.width}`);

  // Diagonal capsule continuity: stamp a 45-deg rut across multiple s-texel columns on a long GP grid
  const s0 = 100.0, d0 = 11.0;
  const s1 = 104.0, d1 = 15.0;
  assert.equal(stampSurfaceDeform(longR, s1, d1, { prevS: s0, prevD: d0, widthM: 0.28, depth: 0.80, berm: 0.20, tear: 0.85, wear: 0.70 }), true);
  let minDepth = Infinity, maxDepth = 0;
  for (let i = 1; i <= 31; i++) {
    const f = i / 32;
    const sample = sampleSurfaceDeform(dLong, s0 + (s1 - s0) * f, d0 + (d1 - d0) * f);
    if (sample.depth < minDepth) minDepth = sample.depth;
    if (sample.depth > maxDepth) maxDepth = sample.depth;
  }
  assert(minDepth > 0.45, `diagonal capsule centerline must stay smooth without beading/gaps (minDepth=${minDepth})`);
  assert(minDepth / Math.max(1e-6, maxDepth) > 0.62, `diagonal capsule depth ripple must stay low (min=${minDepth}, max=${maxDepth})`);
});

test('11. Rally roadSurface profiles: tarmac blocks |d| <= G.hw while dirt/gravel/mud/snow deform full-width with profile deformRate', () => {
  // Tarmac circuit: |d| <= hw must NOT deform; off-track |d| > hw still deforms with grass profile
  const tarmacR = { G: { L: 200, hw: 7.0 }, T: { roadSurface: 'tarmac' }, isLoop: true };
  const tarmacDeform = ensureSurfaceDeform(tarmacR, { width: 256, height: 64, dMax: 20 });
  assert.equal(tarmacDeform.roadSurface, 'tarmac');
  assert.equal(tarmacDeform.profile, 'grass');
  assert.equal(stampSurfaceDeform(tarmacR, 50, 0.0, { widthM: 0.4, lengthM: 2.0, depth: 0.5, berm: 0.2, tear: 0.5, wear: 0.5 }), false, 'tarmac must reject road centerline stamp');
  assert.equal(sampleSurfaceDeform(tarmacDeform, 50, 0.0).depth, 0, 'tarmac road centerline must stay undeformed');
  assert.equal(stampSurfaceDeform(tarmacR, 50, 10.0, { widthM: 0.4, lengthM: 2.0, depth: 0.5, berm: 0.2, tear: 0.5, wear: 0.5 }), true, 'tarmac off-track grass verge must still deform');

  // Rally stages (gravel vs mud): full-width road centerline (d=0) deforms and scales with deformRate (mud > gravel)
  const gravelR = { G: { L: 200, hw: 6.0 }, T: { roadSurface: 'gravel' }, isLoop: false };
  const mudR = { G: { L: 200, hw: 6.0 }, T: { roadSurface: 'mud' }, isLoop: false };
  const gravelDeform = ensureSurfaceDeform(gravelR, { width: 256, height: 64, dMax: 20 });
  const mudDeform = ensureSurfaceDeform(mudR, { width: 256, height: 64, dMax: 20 });
  assert.equal(gravelDeform.profile, 'gravel');
  assert.equal(mudDeform.profile, 'mud');
  assert.equal(stampSurfaceDeform(gravelR, 60, 0.0, { widthM: 0.5, lengthM: 2.0, depth: 0.4, berm: 0.15, tear: 0.4, wear: 0.4 }), true, 'gravel stage must allow full-width road deformation');
  assert.equal(stampSurfaceDeform(mudR, 60, 0.0, { widthM: 0.5, lengthM: 2.0, depth: 0.4, berm: 0.15, tear: 0.4, wear: 0.4 }), true, 'mud stage must allow full-width road deformation');
  const gSample = sampleSurfaceDeform(gravelDeform, 60, 0.0);
  const mSample = sampleSurfaceDeform(mudDeform, 60, 0.0);
  assert(gSample.depth > 0.12, `gravel centerline must record rut depth, got ${gSample.depth}`);
  assert(mSample.depth > gSample.depth * 1.4, `mud (deformRate=1.65) must deform significantly deeper than gravel (0.90): mud=${mSample.depth}, gravel=${gSample.depth}`);
});

test('12. Glancing crush, radiator and engine leaks, load-driven wing separation', () => {
  const { R, rng } = makeRace('gp', 'monza', 0);
  const c = R.cars[0];
  c.theta = Math.PI / 2;
  const hit = slot => {
    const spec = getPartSpec('gp', slot);
    const j = spec.breakImpulse * 0.84 / spec.normalWeight;
    applySlotImpulseDamage(R, c, slot, j, j * 0.08, c.x, c.y + 2, 0, -1, rng, []);
  };
  hit('frontWing');
  const wing = c.slotDmg.frontWing;
  assert(wing.loose && wing.dents[0].nlx < -0.99 && wing.dents[0].nly < 0);
  hit('sidepods');
  c.p = 0.05; c.d = 0; c.v = 55;
  step(R, 0.02, rng);
  assert(wing.fatigue > 0 && R.spills.some(sp => sp.kind === 'coolant'));
  hit('engineCover');
  wing.fatigue = 1 - wing.D - 0.000001;
  const events = step(R, 0.02, rng);
  assert(R.spills.some(sp => sp.kind === 'oil'));
  assert(wing.detached && events.some(e => e.type === 'partBreak' && e.slot === 'frontWing'));
  assert.equal(R.debris.filter(d => d.slot === 'frontWing').length, 1);
});

test('13. Marshal waits through traffic, aborts when the gap closes, then retrieves a settled part', () => {
  for (const [tier, track] of [['gp', 'monza'], ['kart', 'newcastle']]) {
    const { R, rng } = makeRace(tier, track, 0);
    const c = R.cars[0], p = pose(R.G, 4, 0);
    const d = spawnTrackDebris(R, c, 'wheels', getPartSpec(tier, 'wheels'), p.x, p.y, 1, 0, 0, 0);
    d.settled = true;
    c.s = R.G.L - 12; c.v = 35;
    const events = [];
    for (let i = 0; i < 140; i++) marshalsTick(R, [c], 0.05, events);
    assert(!d.claimed && R.debris.includes(d));
    marshalsTick(R, [], 0.05, events);
    assert(d.claimed);
    marshalsTick(R, [c], 0.05, events);
    assert(!d.claimed && R.debris.includes(d));
    for (let i = 0; i < 600; i++) {
      stepDebris(R, [], 0.05, rng, events);
      marshalsTick(R, [], 0.05, events);
    }
    assert(events.some(e => e.type === 'debrisClear' && e.debrisId === d.id));
    assert.equal(R.localYellows.length, 0);
    assert(R.marshals.every(m => m.state === 'post'));
  }
});

test('14. Hazard braking margin responds to skill and clears past the spill', () => {
  const { R, rng } = makeRace('gp', 'monza', 0);
  const c = R.cars[0];
  c.p = 0.01; c.v = 50; c.d = 0;
  step(R, 0.01, rng);
  const sp = addSpill(R, c.s + 20, c.tgt, 'oil', 1, 3.4);
  const lift = skill => {
    c.drv.skill = skill;
    think(R, c, [c], rng, R.G.hw - R.W / 2);
    return c.hazardLift;
  };
  assert(lift(0.95) > lift(0.3) && lift(0.3) > 0);
  sp.s = c.s - 8;
  assert.equal(lift(0.95), 0);
});

console.log(`\nAll ${passed} damage & debris unit tests passed!`);
