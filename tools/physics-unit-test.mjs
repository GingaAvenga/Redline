import assert from 'node:assert/strict';
import { TIER, CAR_SHAPES } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { geo, pose, kerbHeightAt, kerbColliderAt } from '../js/geometry.js';
import { newRace, grid, step, addSpill, querySpill, deploySafetyCar, retire } from '../js/sim.js';
import { playerStats, driverTraits } from '../js/skills.js';
import {
  RHO, GRAV, SURFACE, VEH,
  buildSpec, buildTruckSpec, maxCornerSpeed, stepVehicle,
} from '../js/physics.js';
import {
  resolveCarCarCollision, resolveCarWallCollision,
  collectCarContacts, solveContactConstraints, solveTowCableConstraint,
} from '../js/collisions.js';

function makeCar(overrides = {}) {
  return {
    x: 0, y: 0, theta: 0,
    vx: 0, vy: 0, omega: 0,
    v: 0, vLon: 0, vLat: 0, axLon: 0,
    alphaF: 0, alphaR: 0, beta: 0,
    frontSat: 0, rearSat: 0, braking: false,
    s: 0,
    in: { thr: 0, brk: 0, str: 0, rev: false },
    ...overrides,
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`PASS: ${name}`);
  passed++;
}

test('1. Standing start reaches ~vmax', () => {
  const spec = buildSpec(TIER.gp);
  const c = makeCar({ in: { thr: 1, brk: 0, str: 0, rev: false } });
  const h = 0.01;
  for (let i = 0; i < 3000; i++) {
    stepVehicle(c, spec, h, { surface: 'asphalt' });
  }
  assert(Number.isFinite(c.v), 'velocity must be finite');
  assert(c.v > spec.vmax * 0.94 && c.v <= spec.vmax * 1.02, `expected ~${spec.vmax.toFixed(1)} m/s, got ${c.v.toFixed(1)} m/s`);
});

test('2. Low-speed stability (0-speed + steer/brk/rev for 5s at h=0.01s)', () => {
  const spec = buildSpec(TIER.gt3);
  const c = makeCar({ in: { thr: 0, brk: 1, str: 1, rev: false } });
  const h = 0.01;
  for (let i = 0; i < 500; i++) {
    stepVehicle(c, spec, h, { surface: 'asphalt' });
  }
  assert(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.theta));
  assert(c.v < 0.1, `braked 0-speed car should stay near 0, got ${c.v}`);

  // Reverse gear capped at -7 m/s
  const revCar = makeCar({ in: { thr: 1, brk: 0, str: 0.5, rev: true } });
  for (let i = 0; i < 500; i++) {
    stepVehicle(revCar, spec, h, { surface: 'asphalt' });
  }
  assert(Number.isFinite(revCar.vLon));
  assert(revCar.vLon >= -7.01 && revCar.vLon < -2.0, `reverse speed should be capped at -7 m/s, got ${revCar.vLon}`);
});

test('3. Pacejka drop-off & traction circle', () => {
  const spec = buildSpec(TIER.gt3);
  const cMod = makeCar({ vx: 30, theta: 0, in: { thr: 0.2, brk: 0, str: 0.25, rev: false } });
  const cHigh = makeCar({ vx: 30, theta: 0, in: { thr: 0.2, brk: 0, str: 1.0, rev: false } });
  stepVehicle(cMod, spec, 0.01, { surface: 'asphalt' });
  stepVehicle(cHigh, spec, 0.01, { surface: 'asphalt' });
  assert(Math.abs(cHigh.alphaF) > Math.abs(cMod.alphaF), 'full steer should produce larger slip angle');
  assert(cHigh.frontSat > 0.5, 'high slip angle should saturate front tire');

  // Heavy braking reduces lateral capacity
  const cBrk = makeCar({ vx: 40, theta: 0, in: { thr: 0, brk: 1, str: 0.5, rev: false } });
  stepVehicle(cBrk, spec, 0.01, { surface: 'asphalt' });
  assert(cBrk.braking === true, 'braking flag should be set');
});

test('4. Oval banking speeds (Daytona > Bristol > Martinsville)', () => {
  const spec = buildSpec(TIER.cup);
  const kappa = 1 / 120; // 120m radius turn
  const deg = (d) => (d * Math.PI) / 180;
  const vMartinsville = maxCornerSpeed(spec, kappa, deg(12));
  const vBristol = maxCornerSpeed(spec, kappa, deg(26));
  const vDaytona = maxCornerSpeed(spec, kappa, deg(31));
  assert(vDaytona > vBristol && vBristol > vMartinsville,
    `expected Daytona (${vDaytona.toFixed(1)}) > Bristol (${vBristol.toFixed(1)}) > Martinsville (${vMartinsville.toFixed(1)})`);
});

test('5. Gravel vs grass deceleration', () => {
  const spec = buildSpec(TIER.gp);
  const cGrass = makeCar({ vx: 40, in: { thr: 0, brk: 0, str: 0, rev: false } });
  const cGravel = makeCar({ vx: 40, in: { thr: 0, brk: 0, str: 0, rev: false } });
  for (let i = 0; i < 200; i++) {
    stepVehicle(cGrass, spec, 0.01, { surface: 'grass' });
    stepVehicle(cGravel, spec, 0.01, { surface: 'gravel' });
  }
  assert(cGravel.v < cGrass.v, `gravel (${cGravel.v.toFixed(2)}) should slow car more than grass (${cGrass.v.toFixed(2)})`);
});

test('6. OBB rear-quarter spin torque & wall scrape torque', () => {
  // Rear-quarter car-car collision
  const a = makeCar({ x: 0, y: 0, vx: 25, vy: 0, theta: 0 });
  const b = makeCar({ x: 4.2, y: 0.8, vx: 15, vy: 0, theta: 0 });
  const res = resolveCarCarCollision(a, b, 2.3, 1.0, 1320, 1800, 1320, 1800);
  assert(res.hit === true, 'OBBs should collide');
  assert(res.impNorm > 0, 'collision impulse should be positive');
  assert(Math.abs(b.omega) > 0.01, `rear-quarter hit should induce yaw torque, got omega=${b.omega}`);

  // Wall scrape torque
  const G = {
    N: 4, ds: 10, L: 40, pitSide: 1,
    cx: [0, 10, 20, 30], cy: [0, 0, 0, 0],
    nx: [0, 0, 0, 0], ny: [1, 1, 1, 1],
  };
  const cw = makeCar({ x: 5, y: 9.6, theta: 0.25, vx: 30 * Math.cos(0.25), vy: 30 * Math.sin(0.25), s: 5 });
  const wRes = resolveCarWallCollision(cw, 2.3, 1.0, 1320, 1800, G, 10.0, false);
  assert(wRes.hit === true, 'car should hit wall');
  assert(wRes.imp > 0, 'wall impulse should be positive');
  assert(Math.abs(cw.omega) > 0.01, `wall scrape should induce yaw torque, got omega=${cw.omega}`);
});

test('7. Reverse steering sign (rev=true, thr=0.5, str=+1 -> omega < 0)', () => {
  const spec = buildSpec(TIER.gt3);
  const c = makeCar({ vx: -3.0, theta: 0, in: { thr: 0.5, brk: 0, str: 1, rev: true } });
  for (let i = 0; i < 20; i++) {
    stepVehicle(c, spec, 0.01, { surface: 'asphalt' });
  }
  assert(c.omega < -0.01, `expected negative omega when reversing with +1 steer, got ${c.omega}`);
});

test('8. Straight-line brake lockup produces frontSat >= 1.0', () => {
  const spec = buildSpec(TIER.gp);
  const c = makeCar({ vx: 50, theta: 0, in: { thr: 0, brk: 1, str: 0, rev: false } });
  stepVehicle(c, spec, 0.01, { surface: 'asphalt', muScale: 0.5 });
  assert(c.frontSat >= 1.0, `expected frontSat >= 1.0 under heavy braking on low grip, got ${c.frontSat}`);
});

test('9. Pit-active car at d = G.pit.laneD (-24.2 m) on Bristol has hit === false', () => {
  const G = {
    N: 4, ds: 10, L: 40, pitSide: -1,
    pit: { laneD: -24.2, halfW: 3.0 },
    cx: [0, 10, 20, 30], cy: [0, 0, 0, 0],
    nx: [0, 0, 0, 0], ny: [1, 1, 1, 1],
  };
  const c = makeCar({ x: 5, y: -24.2, theta: 0, vx: 15, vy: 0, s: 5 });
  const res = resolveCarWallCollision(c, 2.3, 1.0, 1500, 2150, G, 10.0, true);
  assert(res.hit === false, `expected hit === false in pit lane, got hit=${res.hit}, pen=${res.pen}`);
});

test('10. Road-course runoff allows off-track driving before hitting wallPos', () => {
  const G = {
    N: 4, ds: 10, L: 40, hw: 7.5, pitSide: 1,
    pit: { laneD: 16.5, halfW: 3.375 },
    cx: [0, 10, 20, 30], cy: [0, 0, 0, 0],
    nx: [0, 0, 0, 0], ny: [1, 1, 1, 1],
    wallPos: [21, 21, 21, 21],
    wallNeg: [21, 21, 21, 21],
  };
  const cRunoff = makeCar({ x: 5, y: 7.5 * 1.4, theta: 0, vx: 25, vy: 0, s: 5 });
  const r1 = resolveCarWallCollision(cRunoff, 2.4, 1.0, 800, 1400, G, 21, false);
  assert(r1.hit === false, `expected no wall hit on runoff d=${7.5 * 1.4}, got hit=${r1.hit}`);
  const cWall = makeCar({ x: 5, y: 21.2, theta: 0, vx: 25, vy: 5, s: 5 });
  const r2 = resolveCarWallCollision(cWall, 2.4, 1.0, 800, 1400, G, 21, false);
  assert(r2.hit === true, 'expected wall hit at wallPos');
});

test('11. 6-DOF pitch/roll: stock leans more than formula', () => {
  const fSpec = buildSpec({ car: 'formula', vmax: 240 });
  const sSpec = buildSpec({ car: 'stock', vmax: 300 });
  assert(fSpec.openWheel === true && sSpec.openWheel === false, 'openWheel flags');
  const fCar = makeCar({ vx: 35, in: { thr: 0, brk: 0, str: 0.6 } });
  const sCar = makeCar({ vx: 35, in: { thr: 0, brk: 0, str: 0.6 } });
  for (let i = 0; i < 30; i++) {
    stepVehicle(fCar, fSpec, 0.01);
    stepVehicle(sCar, sSpec, 0.01);
  }
  assert(Math.abs(sCar.roll) > Math.abs(fCar.roll) * 1.5, `expected stock roll (${sCar.roll}) > formula roll (${fCar.roll})`);
});

test('12. Airborne zeroes traction and landing triggers bounce/instability', () => {
  const spec = buildSpec({ car: 'gp', vmax: 340 });
  const c = makeCar({ vx: 40, z: 0.5, vz: 2.0, pitchRate: 1.0, in: { thr: 0, brk: 1, str: 1 } });
  stepVehicle(c, spec, 0.01);
  assert(c.isAirborne === true, 'should be airborne');
  assert(c.frontSat === 0 || c.braking === false || c.omega === 0, 'airborne should zero tire steering torque');
  // Step until landing
  for (let i = 0; i < 150 && (c.isAirborne || c.z > 0); i++) stepVehicle(c, spec, 0.01);
  assert(c.isAirborne === false && c.z === 0, 'should land at z=0');
  assert(c.landImp > 1.8 && c.vz > 0, `expected damped bounce on hard landing, landImp=${c.landImp}, vz=${c.vz}`);
  assert(Math.abs(c.omega) > 0, 'expected landing yaw instability');
  const soft = makeCar({ vx: 20, z: 0.005, vz: -1.0 });
  stepVehicle(soft, spec, 0.01);
  assert(soft.landImp > 0.4, `expected landImp on touchdown, got ${soft.landImp}`);
  stepVehicle(soft, spec, 0.01);
  assert(soft.landImp === 0, `expected landImp to reset on next substep, got ${soft.landImp}`);
});

test('13. Open-wheel side-by-side wheel rub', () => {
  const a = makeCar({ x: 0, y: 0, theta: 0, vx: 30, vy: 0 });
  const b = makeCar({ x: 0, y: 1.68, theta: 0, vx: 30, vy: -0.5 });
  const res = resolveCarCarCollision(a, b, 2.4, 1.05, 800, 1150, 800, 1150, { openWheel: true });
  assert(res.hit === true && res.contactKind === 'wheelRub', `expected wheelRub, got ${res.contactKind}`);
  assert(res.launched === null, 'wheelRub should not launch');
  const sA = makeCar({ x: 0, y: 0, theta: 0, vx: 30, vy: 1 });
  const sB = makeCar({ x: 0, y: 1.68, theta: 0, vx: 30, vy: -1 });
  const sep = resolveCarCarCollision(sA, sB, 2.4, 1.05, 800, 1150, 800, 1150, { openWheel: true });
  assert(sep.jn === 0 && sA.omega === 0 && sB.omega === 0, 'separating wheel overlap should not add yaw');
});

test('14. Open-wheel front-to-rear interlock and launch', () => {
  const lead = makeCar({ x: 3.55, y: 1.68, theta: 0, vx: 20, vy: 0 });
  const trail = makeCar({ x: 0, y: 0, theta: 0, vx: 30, vy: 0 });
  const res = resolveCarCarCollision(lead, trail, 2.4, 1.05, 800, 1150, 800, 1150, { openWheel: true });
  assert(res.hit === true && res.contactKind === 'wheelInterlock', `expected wheelInterlock, got ${res.contactKind}`);
  assert(lead.interlockT > 0 && trail.interlockT > 0, 'both cars should have interlockT > 0');
  assert(res.launched === trail && trail.isAirborne === true && trail.vz > 0, 'trailing car should launch');
});

test('15. Damage modifiers: steerBias, latGripPen, frontAeroLoss, puncture', () => {
  const spec = buildSpec({ car: 'gt', vmax: 280 });
  const clean = makeCar({ vx: 40, in: { thr: 0.5, brk: 0, str: 0 } });
  const biased = makeCar({ vx: 40, steerBias: 0.25, in: { thr: 0.5, brk: 0, str: 0 } });
  stepVehicle(clean, spec, 0.02);
  stepVehicle(biased, spec, 0.02);
  assert(Math.abs(biased.omega) > Math.abs(clean.omega) + 0.05, 'steerBias should induce yaw');

  const punct = makeCar({ vx: 40, puncture: 1, in: { thr: 0.5, brk: 0, str: 0.5 } });
  const healthy = makeCar({ vx: 40, in: { thr: 0.5, brk: 0, str: 0.5 } });
  const stopped = makeCar({ vx: 0, vy: 0, puncture: 1, in: { thr: 0, brk: 0, str: 0 } });
  stepVehicle(stopped, spec, 0.02);
  assert(stopped.v < 1e-6, `stopped punctured car should not drift, v=${stopped.v}`);
  stepVehicle(punct, spec, 0.02);
  stepVehicle(healthy, spec, 0.02);
  assert(Math.abs(punct.ayLat) < Math.abs(healthy.ayLat), 'puncture should reduce lateral grip');
});

test('16. Airborne car (z: 1.2) does not collide with grounded car (z: 0)', () => {
  const a = makeCar({ x: 0, y: 0, z: 1.2, theta: 0, vx: 20, vy: 0 });
  const b = makeCar({ x: 0.5, y: 0, z: 0, theta: 0, vx: 20, vy: 0 });
  const res = resolveCarCarCollision(a, b, 2.4, 1.05, 800, 1150, 800, 1150, { openWheel: true });
  assert(res.hit === false, `expected hit === false, got ${res.hit}`);
});

test('17. Airborne trailing car does not re-launch higher and single launch caps vz <= 6.2', () => {
  const lead1 = makeCar({ x: 3.55, y: 1.68, theta: 0, vx: 20, vy: 0 });
  const trail1 = makeCar({ x: 0, y: 0, z: 0.5, vz: 2.0, isAirborne: true, theta: 0, vx: 30, vy: 0 });
  resolveCarCarCollision(lead1, trail1, 2.4, 1.05, 800, 1150, 800, 1150, { openWheel: true });
  assert(trail1.vz === 2.0, `already-airborne trailing car should not re-launch higher, got vz=${trail1.vz}`);

  const lead2 = makeCar({ x: 3.55, y: 1.68, theta: 0, vx: 10, vy: 0 });
  const trail2 = makeCar({ x: 0, y: 0, z: 0, vz: 0, isAirborne: false, theta: 0, vx: 45, vy: 0 });
  const res2 = resolveCarCarCollision(lead2, trail2, 2.4, 1.05, 800, 1150, 800, 1150, { openWheel: true });
  assert(res2.launched === trail2 && trail2.vz <= 6.2, `single launch should cap vz <= 6.2, got vz=${trail2.vz}`);
});

test('18. Open-wheel central nose colliding with exposed corner wheel returns hit === true', () => {
  // Car A central chassis (cHL = 2.4 * 0.94 = 2.256, cHW = 1.05 * 0.5 = 0.525)
  // Car B RL wheel at lx=-0.66*2.4=-1.584, ly=-0.84*1.05=-0.882, wHL=0.528, wHW=0.273
  // Place Car B so its RL wheel overlaps Car A's front nose (x ~ 2.0, y ~ 0), while Car A's wheels and Car B's chassis miss.
  const a = makeCar({ x: 0, y: 0, theta: 0, vx: 25, vy: 0 });
  const b = makeCar({ x: 3.6, y: 0.88, theta: 0, vx: 20, vy: 0 });
  const res = resolveCarCarCollision(a, b, 2.4, 1.05, 800, 1150, 800, 1150, { openWheel: true });
  assert(res.hit === true && res.contactKind === 'chassis', `expected chassis hit, got hit=${res.hit}, kind=${res.contactKind}`);
});

test('19. Parallel flat side-to-side contact produces near-zero yaw (2-point manifold)', () => {
  const a = makeCar({ x: 0, y: 0, theta: 0, vx: 30, vy: 2 });
  const b = makeCar({ x: 0, y: 1.9, theta: 0, vx: 30, vy: -2 });
  const res = resolveCarCarCollision(a, b, 2.45, 1.12, 1500, 2150, 1500, 2150, { openWheel: false });
  assert(res.hit === true, 'expected parallel contact');
  assert(Math.abs(a.omega) < 0.05 && Math.abs(b.omega) < 0.05, `expected near-zero yaw, got a=${a.omega}, b=${b.omega}`);
});

test('20. Three-car pileup converges in 4 sequential-impulse iterations', () => {
  const A = makeCar({ x: 9.75, y: 0, theta: 0, vx: 0, vy: 0 });
  const B = makeCar({ x: 5.0, y: 0, theta: 0, vx: 0, vy: 0 });
  const C = makeCar({ x: 0.3, y: 0, theta: 0, vx: 20, vy: 0 });
  const contacts = [
    collectCarContacts(A, B, 2.45, 1.12, 1500, 2150, 1500, 2150, { openWheel: false }),
    collectCarContacts(B, C, 2.45, 1.12, 1500, 2150, 1500, 2150, { openWheel: false }),
  ].filter(Boolean);
  solveContactConstraints(contacts, 4);
  assert(A.vx > 0 && B.vx > 0, `expected momentum transfer to A and B, got A=${A.vx}, B=${B.vx}`);
  assert(A.x - B.x >= 4.65 && B.x - C.x >= 4.65, `expected residual overlap < 0.05m, got AB=${A.x - B.x}, BC=${B.x - C.x}`);
});

test('21. Open-wheel CAR_SHAPES bounds match front wing and sidepod cutout', () => {
  const a = makeCar({ x: 0, y: 0, theta: 0, vx: 30, vy: 0 });
  const wingHit = makeCar({ x: 4.9, y: 0, theta: 0, vx: 20, vy: 0 });
  const r1 = resolveCarCarCollision(a, wingHit, 2.75, 1.1, 800, 1150, 800, 1150, { openWheel: true, carKind: 'gp' });
  assert(r1.hit === true, 'expected front wing tip to hit');
  const cutoutMiss = makeCar({ x: 0.4, y: 2.35, theta: 0, vx: 30, vy: 0 });
  const r2 = resolveCarCarCollision(a, cutoutMiss, 2.75, 1.1, 800, 1150, 800, 1150, { openWheel: true, carKind: 'gp' });
  assert(r2.hit === false, `expected sidepod/wheel cutout to miss, got hit=${r2.hit}`);
});

test('22. Nose-up airborne drop: rear wheels contact first, inducing negative pitchRate slap-down and settling at z ~ 0', () => {
  const spec = buildSpec({ car: 'gt', vmax: 280 });
  const c = makeCar({ z: 0.45, pitch: 0.25, vz: -1.5, pitchRate: 0 });
  let sawNegPitchRate = false;
  for (let i = 0; i < 150; i++) {
    stepVehicle(c, spec, 0.01);
    if (c.pitchRate < -0.1) sawNegPitchRate = true;
  }
  assert(sawNegPitchRate, 'expected rear-first contact to induce negative pitchRate slap-down');
  assert(Math.abs(c.z) < 0.05 && Math.abs(c.pitch) < 0.05, `expected settled at z~0, pitch~0, got z=${c.z}, pitch=${c.pitch}`);
  assert(Array.isArray(c.comp) && c.comp.length === 4 && Array.isArray(c.fz) && c.fz.length === 4, 'expected 4-corner comp and fz arrays');
});

test('23. Hard braking compresses front struts via inertial transfer; cornering compresses outer struts with fz sum ~ m*g + Fdown', () => {
  const spec = buildSpec({ car: 'gt', vmax: 280 });
  const brkCar = makeCar({ vx: 40, in: { thr: 0, brk: 1, str: 0 } });
  for (let i = 0; i < 20; i++) {
    stepVehicle(brkCar, spec, 0.01);
  }
  assert(brkCar.comp[0] > brkCar.comp[2] && brkCar.comp[1] > brkCar.comp[3],
    `expected front struts more compressed under braking, got comp=${brkCar.comp}`);
  assert(brkCar.pitch < -0.005, `expected nose-down pitch under braking, got pitch=${brkCar.pitch}`);

  const corCar = makeCar({ vx: 35, in: { thr: 0.2, brk: 0, str: 0.8 } });
  for (let i = 0; i < 30; i++) {
    stepVehicle(corCar, spec, 0.01);
  }
  assert(corCar.comp[1] > corCar.comp[0] && corCar.comp[3] > corCar.comp[2],
    `expected outer struts more compressed in left turn, got comp=${corCar.comp}`);
  const fzSum = corCar.fz.reduce((a, b) => a + b, 0);
  const expectedMin = spec.mass * 9.81;
  assert(fzSum > expectedMin * 0.9, `expected fz sum >= ~m*g (${expectedMin.toFixed(0)}), got ${fzSum.toFixed(0)}`);
});

test('24. Front-to-rear wheel overlap ramps trailing.vz smoothly across >= 3 substeps, caps peak < 2.2m, and triggers bottomImp on slap-down', () => {
  const spec = buildSpec({ car: 'gp', vmax: 340 });
  const lead = makeCar({ x: 3.55, y: 1.55, theta: 0, vx: 20, vy: 0, z: 0, vz: 0, in: { thr: 0.3, brk: 0, str: 0 } });
  const trail = makeCar({ x: 0, y: 0, theta: 0, vx: 35, vy: 0, z: 0, vz: 0, in: { thr: 0.5, brk: 0, str: 0 } });
  let maxZ = 0;
  let vzAfterStep1 = 0;
  let sawBottomImp = false;
  for (let i = 0; i < 120; i++) {
    const c = collectCarContacts(trail, lead, 2.4, 1.05, spec.mass, spec.Iz, spec.mass, spec.Iz, { openWheel: true, carKind: 'gp' });
    if (c) solveContactConstraints([c], 4);
    stepVehicle(lead, spec, 0.01);
    stepVehicle(trail, spec, 0.01);
    if (i === 0) vzAfterStep1 = trail.vz;
    if (trail.z > maxZ) maxZ = trail.z;
    if (trail.bottomImp > 0) sawBottomImp = true;
  }
  assert(vzAfterStep1 < 3.0, `expected smooth ramp without substep-1 teleport >= 3.0, got vz=${vzAfterStep1}`);
  assert(maxZ > 0.05 && maxZ < 2.2, `expected wheel-climb hop between 0.05m and 2.2m, got maxZ=${maxZ}`);
  assert(sawBottomImp, 'expected bottomImp > 0 on hard slap-down');
});

test('25. Trail-braking unloads inside front wheel and locks ONLY inside front wheel', () => {
  const spec = buildSpec({ car: 'gt', vmax: 280 });
  const c = makeCar({ vx: 45, in: { thr: 0.2, brk: 0, str: 0.58 } });
  for (let i = 0; i < 25; i++) stepVehicle(c, spec, 0.01);
  c.in.thr = 0;
  c.in.brk = 0.74;
  let sawInsideOnlyLock = false;
  for (let i = 0; i < 40; i++) {
    stepVehicle(c, spec, 0.01);
    if (c.fz[0] < c.fz[1] * 0.65 && c.wheelLock && c.wheelLock[0] === true && c.wheelLock[1] === false) {
      sawInsideOnlyLock = true;
      break;
    }
  }
  assert(sawInsideOnlyLock, `expected inside front wheel (0) unloaded and locked while outside (1) unlocked, fz=${c.fz}, lock=${c.wheelLock}`);
});

test('26. Zeroing FL load under straight-line braking zeroes FL force and pulls yaw toward loaded FR side', () => {
  const spec = buildSpec({ car: 'gt', vmax: 280 });
  const c = makeCar({ vx: 40, fz: [0, 4000, 3000, 3000], in: { thr: 0, brk: 0.8, str: 0 } });
  // Step once with FL unloaded (override comp/zCorner or use fz[0]=0 via roll/pitch)
  // Actually stepVehicle computes c.fz from suspension; simulate FL puncture/airborne by rolling left-up (roll < 0) or testing asymmetric fz
  c.roll = 0.15;
  stepVehicle(c, spec, 0.01);
  assert(c.fz[0] < c.fz[1] * 0.5, `expected FL much lighter than FR, got fz=${c.fz}`);
  assert(c.omega < -0.001, `expected asymmetric braking yaw pull toward loaded FR side (omega < 0), got omega=${c.omega}`);
});

test('27. Road-course tire barrier absorbs > 85% normal KE and scrubs > 20% tangential speed', () => {
  const G = { N: 2, L: 200, ds: 100, cx: [0, 100], cy: [0, 0], nx: [0, 0], ny: [1, 1], kind: 'road' };
  const c = makeCar({ x: 0, y: 12.1, theta: 0, vx: 50, vy: 18 });
  const res = resolveCarWallCollision(c, 2.4, 1.05, 1320, 1800, G, 12.5, false);
  assert(res.hit === true, 'expected wall hit');
  assert(Math.abs(c.vy) < 0.15 * 18, `expected normal rebound < 15% of 18, got vy=${c.vy}`);
  assert(c.vx < 50 * 0.80, `expected > 20% tangential speed scrub, got vx=${c.vx}`);
});

test('28. Detached FL corner drops onto track: fz[0]=0, bottomImp > 0, asymmetric pull toward FL', () => {
  const spec = buildSpec({ car: 'gt', vmax: 280 });
  const c = makeCar({
    vx: 30,
    cornerDmg: [
      { toe: 0, grip: 1, flat: false, detached: true },
      { toe: 0, grip: 1, flat: false, detached: false },
      { toe: 0, grip: 1, flat: false, detached: false },
      { toe: 0, grip: 1, flat: false, detached: false },
    ],
  });
  let sawBottom = false;
  for (let i = 0; i < 20; i++) {
    stepVehicle(c, spec, 0.01);
    if (c.bottomImp > 0) sawBottom = true;
  }
  assert(c.fz[0] === 0, `expected detached FL fz[0]=0, got ${c.fz[0]}`);
  assert(sawBottom, 'expected bottomImp > 0 when detached corner scrapes track');
  assert(c.omega > 0.01, `expected asymmetric drag pull toward FL (omega > 0), got omega=${c.omega}`);
});

test('29. Retired crash wreck decelerates realistically to rest (v === 0) without teleporting', () => {
  const spec = buildSpec({ car: 'gt', vmax: 280 });
  const c = makeCar({ vx: 35, out: true, in: { thr: 0, brk: 0.9, str: 0 } });
  const x0 = c.x;
  for (let i = 0; i < 500; i++) stepVehicle(c, spec, 0.01);
  assert(c.v < 0.1, `expected retired wreck to come to rest, got v=${c.v}`);
  assert(c.x - x0 < 120 && Number.isFinite(c.x), `expected finite non-teleporting stopping distance, got dx=${c.x - x0}`);
});

test('30. Airborne spinning car preserves straight-line momentum while rotating', () => {
  const spec = buildSpec({ car: 'gp', vmax: 340 });
  const c = makeCar({ vx: 40, vy: 0, omega: 4.0, z: 0.5, vz: 1.0 });
  for (let i = 0; i < 30; i++) stepVehicle(c, spec, 0.01);
  assert(c.theta > 1.0, `expected car to rotate in air, got theta=${c.theta}`);
  assert(Math.abs(c.vy) < 0.5, `expected straight-line momentum preserved (|vy| < 0.5), got vy=${c.vy}`);
});

test('31. Backwards/sideways spinning car brakes and damps yaw', () => {
  const spec = buildSpec({ car: 'gp', vmax: 340 });
  const c = makeCar({ vx: -15, vy: 10, omega: 3.0, in: { thr: 0, brk: 0.9, str: 0, rev: false } });
  for (let i = 0; i < 100; i++) stepVehicle(c, spec, 0.01);
  assert(c.braking === true, 'expected braking === true when sliding backwards');
  assert(c.v < 6.0, `expected speed to drop < 6.0 m/s, got v=${c.v}`);
  assert(Math.abs(c.omega) < 2.0, `expected yaw rate to damp < 2.0 rad/s, got omega=${c.omega}`);
});

test('32. Forward-rolling car commanded into reverse brakes down instead of accelerating forward', () => {
  const spec = buildSpec({ car: 'gt', vmax: 280 });
  const c = makeCar({ vx: 3.0, vy: 0, in: { thr: 0.7, brk: 0, str: 0, rev: true } });
  for (let i = 0; i < 50; i++) stepVehicle(c, spec, 0.01);
  assert(c.vLon < 1.0, `expected car to brake down when rev=true while rolling forward, got vLon=${c.vLon}`);
});

test('33. maxCornerSpeed respects downforceScale and optional maxV = Infinity', () => {
  const spec = buildSpec(TIER.gp);
  const k = 0.012;
  const vBase = maxCornerSpeed(spec, k, 0, 1, 1);
  const vDirty = maxCornerSpeed(spec, k, 0, 1, 0.75);
  const vHighDf = maxCornerSpeed(spec, k, 0, 1, 1.25);
  assert(vDirty < vBase, `expected dirty-air downforceScale=0.75 (${vDirty}) < base (${vBase})`);
  assert(vHighDf > vBase, `expected higher downforceScale=1.25 (${vHighDf}) > base (${vBase})`);

  const vCapped = maxCornerSpeed(spec, 0.006, 0, 1, 1);
  const vUncapped = maxCornerSpeed(spec, 0.006, 0, 1, 1, Infinity);
  assert(vCapped === spec.vmax, `expected default maxV to cap at vmax=${spec.vmax}, got ${vCapped}`);
  assert(vUncapped > spec.vmax, `expected maxV=Infinity (${vUncapped}) > vmax (${spec.vmax})`);
  assert(maxCornerSpeed(spec, 0, 0, 1, 1, Infinity) === Infinity, 'expected straight with maxV=Infinity to return Infinity');
});

test('34. Two-sided pit-wall collision on Monza', () => {
  const G = geo(TRACKS.monza);
  const pitSide = G.pitSide;
  const wallAbs = G.hw + (Math.abs(G.pit.laneD) - G.pit.halfW - G.hw) * 0.5;
  const pitWallHalfT = 0.35;
  const halfL = 2.4, halfW = 1.0, mass = 800, Iz = 1150;

  const sampleAt = (sVal) => {
    const sWrap = ((sVal % G.L) + G.L) % G.L;
    const u = sWrap / G.ds;
    const i = Math.floor(u) % G.N;
    const j = (i + 1) % G.N;
    const f = u - Math.floor(u);
    const cx = G.cx[i] + (G.cx[j] - G.cx[i]) * f;
    const cy = G.cy[i] + (G.cy[j] - G.cy[i]) * f;
    const nxR = G.nx[i] + (G.nx[j] - G.nx[i]) * f;
    const nyR = G.ny[i] + (G.ny[j] - G.ny[i]) * f;
    const nLen = Math.hypot(nxR, nyR) || 1;
    const nx = nxR / nLen, ny = nyR / nLen;
    return { s: sWrap, cx, cy, nx, ny, tx: ny, ty: -nx };
  };

  // (a) Track-side car moving toward pit wall at sRel = 0 bounces back to track side (|d| < wallAbs)
  const p0 = sampleAt(0);
  const dTrack = (wallAbs - pitWallHalfT - halfW + 0.25) * pitSide;
  const vInPit = 8 * pitSide;
  const cTrack = makeCar({
    s: p0.s,
    x: p0.cx + dTrack * p0.nx,
    y: p0.cy + dTrack * p0.ny,
    theta: Math.atan2(p0.ty, p0.tx),
    vx: 40 * p0.tx + vInPit * p0.nx,
    vy: 40 * p0.ty + vInPit * p0.ny,
  });
  const resTrack = resolveCarWallCollision(cTrack, halfL, halfW, mass, Iz, G, 20, false);
  assert(resTrack.hit === true, 'expected track-side car to hit pit wall');
  const dTrackAfter = (cTrack.x - p0.cx) * p0.nx + (cTrack.y - p0.cy) * p0.ny;
  const vnTrackAfter = (cTrack.vx * p0.nx + cTrack.vy * p0.ny) * pitSide;
  assert(Math.abs(dTrackAfter) < wallAbs, `expected track-side car pushed back to |d| < ${wallAbs}, got ${Math.abs(dTrackAfter)}`);
  assert(vnTrackAfter < 0, `expected track-side car velocity to bounce back toward track, got ${vnTrackAfter}`);

  // (b) Pit-lane-side car moving toward track at sRel = 0 bounces back to pit-lane side (|d| > wallAbs)
  const dPit = (wallAbs + pitWallHalfT + halfW - 0.25) * pitSide;
  const vTowardTrack = -8 * pitSide;
  const cPit = makeCar({
    s: p0.s,
    x: p0.cx + dPit * p0.nx,
    y: p0.cy + dPit * p0.ny,
    theta: Math.atan2(p0.ty, p0.tx),
    vx: 20 * p0.tx + vTowardTrack * p0.nx,
    vy: 20 * p0.ty + vTowardTrack * p0.ny,
  });
  const resPit = resolveCarWallCollision(cPit, halfL, halfW, mass, Iz, G, 20, true);
  assert(resPit.hit === true, 'expected pit-lane-side car to hit pit wall');
  const dPitAfter = (cPit.x - p0.cx) * p0.nx + (cPit.y - p0.cy) * p0.ny;
  const vnPitAfter = (cPit.vx * p0.nx + cPit.vy * p0.ny) * pitSide;
  assert(Math.abs(dPitAfter) > wallAbs, `expected pit-lane car pushed back to |d| > ${wallAbs}, got ${Math.abs(dPitAfter)}`);
  assert(vnPitAfter > 0, `expected pit-lane car velocity to bounce back into pit lane, got ${vnPitAfter}`);

  // (c) Car in open pit-entry chute passes freely without hitting pit wall
  const sChuteRel = (G.pit.entryStartS + G.pit.limitStartS) * 0.5;
  const pChute = sampleAt(sChuteRel);
  const dChute = wallAbs * pitSide;
  const cChute = makeCar({
    s: pChute.s,
    x: pChute.cx + dChute * pChute.nx,
    y: pChute.cy + dChute * pChute.ny,
    theta: Math.atan2(pChute.ty, pChute.tx),
    vx: 25 * pChute.tx + 5 * pitSide * pChute.nx,
    vy: 25 * pChute.ty + 5 * pitSide * pChute.ny,
  });
  const resChute = resolveCarWallCollision(cChute, halfL, halfW, mass, Iz, G, 20, true);
  assert(resChute.hit === false, `expected no wall hit in open pit-entry chute, got hit=${resChute.hit}, pen=${resChute.pen}`);
});

test('35. Pit-wall nose end-cap near d=wallAbs stops longitudinally without popping laterally', () => {
  const G = geo(TRACKS.monza);
  const halfL = 2.4, halfW = 0.95, mass = 798, Iz = 1200;
  const pitSide = G.pit.side;
  const wallAbs = G.hw + (Math.abs(G.pit.laneD) - G.pit.halfW - G.hw) * 0.5;
  const sNoseRel = G.pit.limitStartS - halfL + 0.05;
  const s = ((sNoseRel % G.L) + G.L) % G.L;
  const dNose = (wallAbs + 0.02) * pitSide;
  const ps = pose(G, s, dNose);
  const tx = Math.cos(ps.a), ty = Math.sin(ps.a);
  const nx = -ty, ny = tx;
  const c = makeCar({
    s, x: ps.x, y: ps.y,
    theta: ps.a,
    vx: 25 * tx, vy: 25 * ty,
  });
  const res = resolveCarWallCollision(c, halfL, halfW, mass, Iz, G, 20, true);
  assert(res.hit === true, 'expected head-on pit-wall nose hit');
  assert(res.pen < 0.15, `expected bounded end-cap penetration < 0.15m, got ${res.pen}`);
  assert(res.imp > mass * 10, `expected concrete end-cap impulse > ${mass * 10}, got ${res.imp}`);
  assert(Math.hypot(c.x - ps.x, c.y - ps.y) < 0.2, `expected bounded end-cap displacement, moved ${Math.hypot(c.x - ps.x, c.y - ps.y)}m`);
  const latDisp = Math.abs((c.x - ps.x) * nx + (c.y - ps.y) * ny);
  assert(latDisp < 0.02, `expected no lateral pop at pit-wall nose, latDisp=${latDisp}m`);
});

test('36. Load-proportionate differential prevents false inside-rear wheelSpin during normal cornering', () => {
  const spec = buildSpec(TIER.gp);
  const c = makeCar({ vx: 45, in: { thr: 0.65, brk: 0, str: 0.11 } });
  for (let i = 0; i < 40; i++) stepVehicle(c, spec, 0.01, { surface: 'asphalt' });
  assert(c.fz[2] < c.fz[3] * 0.85, `expected inside rear (2) unloaded relative to outside (3), fz=${c.fz}`);
  assert(c.wheelSpin[2] === false && c.wheelSpin[3] === false, `expected no false rear wheelSpin, got ${c.wheelSpin}`);
  assert(c.slipPower[2] < spec.mass * 12, `expected low inside-rear slipPower, got ${c.slipPower[2]}`);
});

test('37. Open-wheel multi-subshape contact keeps simultaneous overlaps & yawResist acts inside solver', () => {
  const a = makeCar({ x: 0, y: 0, theta: 0, vx: 30, vy: 0 });
  const b = makeCar({ x: 0, y: 1.35, theta: 0, vx: 30, vy: -2.0 });
  const col = collectCarContacts(a, b, 2.5, 1.05, 800, 1150, 800, 1150, { openWheel: true, carKind: 'gp' });
  assert(col && col.points.length >= 2, `expected multi-point manifold across sub-shapes, got ${col?.points?.length}`);
  const a1 = makeCar({ x: 0, y: 0, theta: 0, vx: 25, vy: 0 }), b1 = makeCar({ x: 4.1, y: 1.5, theta: 0.15, vx: 15, vy: 0 });
  const a2 = makeCar({ x: 0, y: 0, theta: 0, vx: 25, vy: 0 }), b2 = makeCar({ x: 4.1, y: 1.5, theta: 0.15, vx: 15, vy: 0 });
  resolveCarCarCollision(a1, b1, 2.3, 1.0, 1320, 1800, 1320, 1800, { yawResist: 1 });
  resolveCarCarCollision(a2, b2, 2.3, 1.0, 1320, 1800, 1320, 1800, { yawResist: 3 });
  assert(Math.abs(b2.omega) < Math.abs(b1.omega) * 0.75, `expected yawResist inside solver to reduce omega (${b2.omega} vs ${b1.omega})`);
});

test('38. No 2cm global airborne cutoff: pitched 2.5cm hop keeps grounded rear tires active', () => {
  const spec = buildSpec(TIER.gp);
  const c = makeCar({ vx: 35, z: 0.025, pitch: 0.03, vz: 0, in: { thr: 0.7, brk: 0, str: 0.2 } });
  stepVehicle(c, spec, 0.01, { surface: 'asphalt' });
  stepVehicle(c, spec, 0.01, { surface: 'asphalt' });
  assert(c.fz[2] > 0 && c.fz[3] > 0, `expected rear wheels grounded during pitched 2.5cm hop, fz=${c.fz}`);
  assert(c.isAirborne === false, 'car with grounded rear wheels must not be marked airborne');
  assert(c.axLon > 1.0, `expected active drive acceleration from grounded rear wheels, got axLon=${c.axLon}`);
});

test('39. Soft touchdown populates grounded fz and spring droop keeps flat 2.5cm GT/stock hop grounded', () => {
  const gpSpec = buildSpec(TIER.gp);
  for (const [z0, vz0] of [[0.0005, -0.3], [0.0022, -0.25]]) {
    const soft = makeCar({ vx: 30, z: z0, vz: vz0, in: { thr: 0.5, brk: 0, str: 0.1 } });
    stepVehicle(soft, gpSpec, 0.01, { surface: 'asphalt' });
    assert(soft.z <= 0, `soft landing (${z0}, ${vz0}) must reach z<=0, got ${soft.z}`);
    assert(soft.isAirborne === false, `soft landing (${z0}, ${vz0}) must not stay airborne`);
    assert(soft.fz.every(f => f > 0), `soft landing (${z0}, ${vz0}) must populate grounded fz, got ${soft.fz}`);
  }
  for (const tier of [TIER.gt3, TIER.cup]) {
    const spec = buildSpec(tier);
    const hop = makeCar({ vx: 35, z: 0.025, vz: 0, pitch: 0, roll: 0, in: { thr: 0.4, brk: 0, str: 0.2 } });
    stepVehicle(hop, spec, 0.01, { surface: 'asphalt' });
    stepVehicle(hop, spec, 0.01, { surface: 'asphalt' });
    assert(hop.fz.every(f => f > 0), `${tier.id} flat 2.5cm hop must keep droop load on all 4 corners, got ${hop.fz}`);
    assert(hop.isAirborne === false, `${tier.id} flat 2.5cm hop must stay grounded`);
    assert(Math.abs(hop.ayLat) > 1.0, `${tier.id} flat 2.5cm hop must keep lateral grip, got ayLat=${hop.ayLat}`);
  }
});

test('40. kerbHeightAt returns 0 on asphalt/straights, >0.04m on apex kerb with sawtooth ribs', () => {
  const G = geo(TRACKS.monza);
  let apexIdx = -1, apexSide = 1;
  for (let i = 0; i < G.N; i++) {
    if (G.kerbL[i] === 1 && G.kerbEndL[i] === 255) { apexIdx = i; apexSide = -1; break; }
    if (G.kerbR[i] === 1 && G.kerbEndR[i] === 255) { apexIdx = i; apexSide = 1; break; }
  }
  assert(apexIdx >= 0, 'Monza must have a full-height apex kerb');
  const sApex = apexIdx * G.ds;
  assert.equal(kerbHeightAt(G, sApex, 0, apexIdx), 0, 'asphalt center must have 0 kerb height');
  const hs = [0, 0.2125, 0.425, 0.6375].map(off => kerbHeightAt(G, sApex + off, apexSide * (G.hw + 0.55), apexIdx));
  assert(Math.min(...hs) > 0.032, `apex kerb crest must be > 0.032m, got ${Math.min(...hs)}`);
  assert(Math.max(...hs) - Math.min(...hs) > 0.005, `sawtooth kerb ribs must vary along s, got ${hs.join(', ')}`);
  const straightIdx = G.kerbL.findIndex((v, i) => v === 0 && G.kerbR[i] === 0);
  assert(straightIdx >= 0);
  assert.equal(kerbHeightAt(G, straightIdx * G.ds, G.hw + 0.55, straightIdx), 0, 'straight without kerb must be 0');
});

test('41. Asymmetric raised kerb climb compresses inside suspension and induces roll', () => {
  const spec = buildSpec(TIER.gp);
  const c = makeCar({ vx: 40, theta: 0, in: { thr: 0.5, brk: 0, str: 0, rev: false } });
  let maxCompDiff = 0;
  for (let i = 0; i < 12; i++) {
    stepVehicle(c, spec, 0.01, {
      surface: 'asphalt',
      wheelSurf: ['kerb', 'asphalt', 'kerb', 'asphalt'],
      wheelZ: [0.065, 0, 0.065, 0],
    });
    maxCompDiff = Math.max(maxCompDiff, c.comp[0] - c.comp[1]);
  }
  assert(maxCompDiff > 0.02, `left suspension must compress more than right on kerb climb (maxDiff=${maxCompDiff.toFixed(4)})`);
  assert(Math.abs(c.roll) > 0.005, `asymmetric kerb must induce chassis roll, got ${c.roll}`);
});

test('42. Split-surface gravel drag pulls yaw toward gravel side', () => {
  const spec = buildSpec(TIER.gp);
  const c = makeCar({ vx: 45, theta: 0, in: { thr: 0.3, brk: 0, str: 0, rev: false } });
  for (let i = 0; i < 20; i++) {
    stepVehicle(c, spec, 0.01, {
      surface: 'asphalt',
      wheelSurf: ['asphalt', 'gravel', 'asphalt', 'gravel'],
    });
  }
  assert(c.omega < -0.02, `right-side gravel drag must induce negative omega, got ${c.omega}`);
});

test('43. Gravel off-track picks up tireDirt, deposits spill on track, and traffic sweeps it', () => {
  let seed = 17;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const st = playerStats(TIER.gp, {});
  const drv = driverTraits(TIER.gp, st, 'Balanced', rng);
  const ai = Array.from({ length: 9 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st, drv }));
  const R = newRace(TIER.gp, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv, mode: 'normal' }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const G = R.G;
  const grvIdx = G.gravelSide.findIndex(v => v !== 0);
  assert(grvIdx >= 0, 'Monza must have a gravelSide section');
  const side = G.gravelSide[grvIdx];
  const sGrv = grvIdx * G.ds;
  const c = R.cars[0];
  // Place car in gravel moving back toward asphalt
  const pGrv = pose(G, sGrv, side * (G.hw + 2.5));
  c.s = sGrv; c.d = side * (G.hw + 2.5); c.segIdx = grvIdx;
  c.x = pGrv.x; c.y = pGrv.y; c.theta = pGrv.a - side * 0.35;
  c.vx = Math.cos(c.theta) * 28; c.vy = Math.sin(c.theta) * 28; c.v = 28;
  c.inCmd = { thr: 0.4, brk: 0, str: 0, rev: false };
  for (let k = 0; k < 25; k++) step(R, 0.05, rng);
  assert(R.spills.length > 0, 'off-track car rejoining from gravel must deposit at least one spill');
  const sp = R.spills[0];
  assert(Math.abs(sp.d) <= G.hw + 0.6, `spill must land on racing surface (|d| <= ${G.hw + 0.6}), got ${sp.d}`);

  // Sweep test: car driving directly over a fresh centerline spill sweeps sp.amount down
  const sTest = (sGrv + 120) % G.L;
  const sp2 = addSpill(R, sTest, 0, 'gravel', 0.8, 2.5);
  assert(sp2, 'addSpill must create centerline spill');
  const amtBefore = sp2.amount;
  const c2 = R.cars[1];
  const sSweep = ((sTest - 1.5) % G.L + G.L) % G.L;
  const pSp = pose(G, sSweep, R.veh.trackW * 0.5);
  c2.p = sSweep / G.L; c2.s = sSweep; c2.d = R.veh.trackW * 0.5; c2.segIdx = Math.floor(sSweep / G.ds) % G.N;
  c2.x = pSp.x; c2.y = pSp.y; c2.theta = pSp.a;
  c2.vx = Math.cos(pSp.a) * 45; c2.vy = Math.sin(pSp.a) * 45; c2.v = 45;
  for (let k = 0; k < 4; k++) step(R, 0.05, rng);
  assert(sp2.amount < amtBefore, `traffic driving over spill must sweep amount down (${amtBefore} -> ${sp2.amount})`);
});

test('44. Monza GP cars actively ride apex/exit kerbs cleanly without retiring', () => {
  let seed = 31;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const st = playerStats(TIER.gp, {});
  const drv = driverTraits(TIER.gp, st, 'Aggressive', rng);
  const ai = Array.from({ length: 9 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st, drv }));
  const R = newRace(TIER.gp, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv, mode: 'push' }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const G = R.G;
  // Place cars approaching the first apex kerb
  let firstKerbIdx = -1;
  for (let i = 0; i < G.N; i++) {
    if (G.kerbL[i] === 1 || G.kerbR[i] === 1) { firstKerbIdx = i; break; }
  }
  assert(firstKerbIdx >= 0, 'Monza must have an apex kerb');
  const sStart = ((firstKerbIdx * G.ds - 95) % G.L + G.L) % G.L;
  const p0 = pose(G, sStart, 0);
  for (let i = 0; i < 4; i++) {
    const c = R.cars[i];
    const si = ((sStart - i * 14) % G.L + G.L) % G.L;
    const pi = pose(G, si, 0);
    c.p = 1 + si / G.L; c.s = si; c.d = 0; c.segIdx = Math.floor(si / G.ds) % G.N;
    c.x = pi.x; c.y = pi.y; c.theta = pi.a;
    c.vx = Math.cos(pi.a) * 65; c.vy = Math.sin(pi.a) * 65; c.v = 65;
  }
  let sawKerbWheel = false, maxKerbZ = 0;
  for (let k = 0; k < 400; k++) {
    step(R, 0.05, rng);
    for (let i = 0; i < 4; i++) {
      const c = R.cars[i];
      if (c.wheelSurf && c.wheelSurf.includes('kerb')) {
        sawKerbWheel = true;
        maxKerbZ = Math.max(maxKerbZ, ...(c.wheelGroundZ || [0]));
      }
    }
  }
  assert(sawKerbWheel, 'at least one car must ride its wheels onto a kerb');
  assert(maxKerbZ > 0.015, `expected wheelGroundZ > 0.015m on kerb, got ${maxKerbZ}`);
  for (let i = 0; i < 4; i++) assert(!R.cars[i].out, `car ${i} must stay in race after kerb riding`);
});

test('45. 3D kerb collider generates bevel slopes, lateral deflection, and underbody floor scrape', () => {
  const G = geo(TRACKS.monza);
  let apexIdx = -1, apexSide = 1;
  for (let i = 0; i < G.N; i++) {
    if (G.kerbL[i] === 1 && G.kerbEndL[i] === 255) { apexIdx = i; apexSide = -1; break; }
    if (G.kerbR[i] === 1 && G.kerbEndR[i] === 255) { apexIdx = i; apexSide = 1; break; }
  }
  assert(apexIdx >= 0, 'Monza must have a full-height apex kerb');
  const sApex = apexIdx * G.ds;

  const inner = kerbColliderAt(G, sApex, apexSide * (G.hw - 0.15 + 0.18), apexIdx);
  assert(inner.active && inner.h > 0.01, `inner bevel must be active, got h=${inner.h}`);
  assert(Math.sign(inner.dhDd) === apexSide, `inner bevel dhDd must point outward (sign=${apexSide}), got ${inner.dhDd}`);

  const crestA = kerbColliderAt(G, sApex, apexSide * (G.hw + 0.55), apexIdx);
  const crestB = kerbColliderAt(G, sApex + 0.425, apexSide * (G.hw + 0.55), apexIdx);
  assert.equal(crestA.dhDd, 0, 'crest plateau must have 0 lateral slope');
  assert(Math.abs(crestA.dhDs) > 0.01 && Math.sign(crestA.dhDs) !== Math.sign(crestB.dhDs),
    `crest rumble dhDs must oscillate along s, got ${crestA.dhDs}, ${crestB.dhDs}`);

  const outer = kerbColliderAt(G, sApex, apexSide * (G.hw - 0.15 + 1.38), apexIdx);
  assert(Math.sign(outer.dhDd) === -apexSide, `outer bevel dhDd must point inward (sign=${-apexSide}), got ${outer.dhDd}`);

  // Left inner kerb bevel pushes car away from +d (negative vy when theta=0, trackNx=0, trackNy=1; coasting isolates bevel force from LSD torque steer)
  const spec = buildSpec(TIER.gp);
  const cRamp = makeCar({ vx: 35, theta: 0, in: { thr: 0, brk: 0, str: 0, rev: false } });
  for (let i = 0; i < 16; i++) {
    stepVehicle(cRamp, spec, 0.01, {
      surface: 'asphalt',
      wheelSurf: ['kerb', 'asphalt', 'kerb', 'asphalt'],
      wheelZ: [0.028, 0, 0.028, 0],
      wheelSlopeD: [0.13, 0, 0.13, 0],
      wheelSlopeS: [0, 0, 0, 0],
      trackTx: 1, trackTy: 0, trackNx: 0, trackNy: 1,
    });
  }
  assert(!cRamp.isAirborne, 'car climbing 0.028m kerb bevel must stay grounded');
  assert(cRamp.vy < -0.02, `left inner kerb bevel must deflect car toward track center (vy < -0.02), got ${cRamp.vy}`);

  // Low GP car under aero load straddling a 0.06m kerb crest triggers underbody floor scrape & extra drag
  const cScrape = makeCar({ vx: 65, z: -0.015, theta: 0, in: { thr: 0, brk: 0, str: 0, rev: false } });
  const cCtrl = makeCar({ vx: 65, z: -0.015, theta: 0, in: { thr: 0, brk: 0, str: 0, rev: false } });
  let maxScrape = 0;
  for (let i = 0; i < 8; i++) {
    stepVehicle(cScrape, spec, 0.01, {
      surface: 'asphalt',
      floorKerbH: [0.060, 0.060, 0],
    });
    stepVehicle(cCtrl, spec, 0.01, { surface: 'asphalt' });
    maxScrape = Math.max(maxScrape, cScrape.kerbScrape || 0);
  }
  assert(Number.isFinite(cScrape.v) && !cScrape.isAirborne, 'floor scrape must stay finite and grounded');
  assert(maxScrape > 0.2, `expected kerbScrape > 0.2 on low GP plank hit, got ${maxScrape}`);
  assert(cScrape.v < cCtrl.v - 0.02, `floor scrape must slow car vs control (${cScrape.v} vs ${cCtrl.v})`);
});

test('46. Vehicles driving through a spill clean their driven line while off-line dirt remains', () => {
  let seed = 23;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const st = playerStats(TIER.gp, {});
  const drv = driverTraits(TIER.gp, st, 'Balanced', rng);
  const ai = Array.from({ length: 5 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st, drv }));
  const R = newRace(TIER.gp, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv, mode: 'normal' }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const G = R.G;
  const sTest = 260;
  const sp = addSpill(R, sTest, 0, 'gravel', 0.9, 3.2);
  assert(sp && Array.isArray(sp.bins) && sp.bins.length === 8, 'spill must initialize 8 lateral sweep bins');

  // Drive a car repeatedly so its left wheels pass over +dLine while symmetric -dLine stays untouched
  const dCar = 0.8;
  const dLine = dCar + R.veh.trackW * 0.5;
  const c = R.cars[0];
  for (let pass = 0; pass < 8; pass++) {
    const sStart = ((sTest - 3.5) % G.L + G.L) % G.L;
    const p0 = pose(G, sStart, dCar);
    c.p = sStart / G.L; c.s = sStart; c.d = dCar; c.segIdx = Math.floor(sStart / G.ds) % G.N;
    c.x = p0.x; c.y = p0.y; c.theta = p0.a;
    c.vx = Math.cos(p0.a) * 45; c.vy = Math.sin(p0.a) * 45; c.v = 45;
    c.inCmd = { thr: 0.5, brk: 0, str: 0, rev: false };
    for (let k = 0; k < 4; k++) step(R, 0.04, rng);
  }

  const qDriven = querySpill(R, sTest, dLine);
  const qUntouched = querySpill(R, sTest, -dLine);
  const drivenDensity = qDriven ? qDriven.density : 0;
  const untouchedDensity = qUntouched ? qUntouched.density : 0;
  assert(untouchedDensity > 0.2, `off-line untouched side must remain dirty, got ${untouchedDensity}`);
  assert(drivenDensity < untouchedDensity * 0.65, `driven line (${drivenDensity.toFixed(3)}) must be cleaner than untouched side (${untouchedDensity.toFixed(3)})`);
});

test('47. High-speed sideways slide into gravel creates emergent dig-in roll torque and flips car', () => {
  const sSpec = buildSpec({ car: 'stock', vmax: 300 });
  const c = makeCar({ x: 0, y: 0, theta: 0, vx: 0, vy: 26, v: 26 });
  let maxAbsRoll = 0;
  let flipped = false;
  for (let i = 0; i < 180; i++) {
    stepVehicle(c, sSpec, 0.01, { surface: 'gravel', wheelSurf: ['gravel', 'gravel', 'gravel', 'gravel'] });
    if (Math.abs(c.roll) > maxAbsRoll) maxAbsRoll = Math.abs(c.roll);
    if (Math.cos(c.roll) < 0.25) flipped = true;
  }
  assert(flipped, `stock car sliding sideways at 26 m/s on gravel should flip emergently, maxAbsRoll=${maxAbsRoll.toFixed(3)}`);
});

test('48. Normal asphalt cornering stays stable with zero false flips', () => {
  const sSpec = buildSpec({ car: 'stock', vmax: 300 });
  const c = makeCar({ x: 0, y: 0, theta: 0, vx: 42, vy: 0, v: 42, in: { thr: 0.6, brk: 0, str: 0.45, rev: false } });
  let maxAbsRoll = 0;
  for (let i = 0; i < 250; i++) {
    stepVehicle(c, sSpec, 0.01, { surface: 'asphalt', wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'] });
    if (Math.abs(c.roll) > maxAbsRoll) maxAbsRoll = Math.abs(c.roll);
    assert(Math.cos(c.roll) > 0.85, `asphalt cornering must stay upright, got roll=${c.roll.toFixed(3)}`);
  }
  assert(maxAbsRoll < 0.25, `asphalt cornering roll should stay small, got ${maxAbsRoll.toFixed(3)}`);
});

test('49. Roll/roof impacts and wing/axle breaks emit rollImpact and partBreak events', () => {
  const rng = () => 0.5;
  const st = playerStats(TIER.gp, {});
  const drv = driverTraits(TIER.gp, st, 'Balanced', rng);
  const ai = [{ name: 'AI0', num: 2, c1: '#333', c2: '#fff', team: 'T', st, drv }];
  const R = newRace(TIER.gp, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv, mode: 'normal' }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const c = R.cars[0];
  // 1) Inverted roof impact
  c.roll = Math.PI;
  c.z = 0.8;
  c.vz = -3.0;
  let sawRollImpact = false;
  let sawBodyBreak = false;
  for (let k = 0; k < 20; k++) {
    const ev = step(R, 0.02, rng);
    for (const e of ev) {
      if (e.type === 'rollImpact' && e.c === c) sawRollImpact = true;
      if (e.type === 'partBreak' && e.part === 'body' && e.c === c) sawBodyBreak = true;
    }
  }
  assert(sawRollImpact, 'inverted ground contact must emit rollImpact event');
  assert(sawBodyBreak, 'heavy inverted roof impact must emit body partBreak event');
});

test('50. Rebound damper symmetry, front-first brake balance, and kart tight-corner stability', () => {
  for (const tid of ['kart', 'f4', 'gp', 'indy', 'gt3', 'cup']) {
    const spec = buildSpec(TIER[tid]);
    const v0 = spec.vmax * 0.85;
    let firstLock = 'none';
    for (let b = 0.2; b <= 1.001 && firstLock === 'none'; b += 0.05) {
      const c = makeCar({ vx: v0, vLon: v0, v: v0 });
      for (let k = 0; k < 20; k++) stepVehicle(c, spec, 0.01, { surface: 'asphalt' });
      c.in.brk = b;
      for (let k = 0; k < 30; k++) {
        stepVehicle(c, spec, 0.01, { surface: 'asphalt' });
        if (k === 10) {
          const sumFz = c.fz[0] + c.fz[1] + c.fz[2] + c.fz[3];
          assert(sumFz > spec.mass * GRAV * 0.88, `${tid} lost vertical load under braking: sumFz=${sumFz.toFixed(0)} vs mg=${(spec.mass * GRAV).toFixed(0)}`);
        }
        const rL = c.wheelLock[2] || c.wheelLock[3];
        const fL = c.wheelLock[0] || c.wheelLock[1];
        if (rL || fL) { firstLock = rL && !fL ? 'rear' : 'front'; break; }
      }
    }
    assert.notEqual(firstLock, 'rear', `${tid} locked rear wheels before front under straight-line braking`);
  }

  for (const trk of ['newcastle', 'southgarda']) {
    let seed = 42;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const st = playerStats(TIER.kart, {});
    const drv = driverTraits(TIER.kart, st, 'Balanced', rng);
    const ai = Array.from({ length: 7 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st, drv }));
    const R = newRace(TIER.kart, TRACKS[trk], { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv }, ai, rng);
    grid(R, rng);
    R.state = 'racing';
    let sevOff = 0, tot = 0, walls = 0;
    for (let k = 0; k < 4000 && R.state === 'racing'; k++) {
      for (const e of step(R, 0.01, rng)) if (e.type === 'wall') walls++;
      for (const c of R.cars) {
        if (c.out || c.ghost || c.pitState !== 'none') continue;
        tot++;
        if (Math.abs(c.d) > R.G.hw + R.W * 0.5) sevOff++;
      }
    }
    const sevPct = 100 * sevOff / Math.max(1, tot);
    assert(sevPct < 3.0, `kart @ ${trk} severe off-track rate too high: ${sevPct.toFixed(2)}%`);
    assert.equal(walls, 0, `kart @ ${trk} should have 0 wall hits, got ${walls}`);
  }
});

test('51. Safety Car IRL pit-entry restart procedure on Spa', () => {
  let seed = 101;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const st = playerStats(TIER.f4, {});
  const drv = driverTraits(TIER.f4, st, 'Balanced', rng);
  const ai = Array.from({ length: 7 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st, drv }));
  const R = newRace(TIER.f4, TRACKS.spa, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  for (let k = 0; k < 50; k++) step(R, 0.02, rng);
  deploySafetyCar(R);
  assert(R.sc > 0 && R.scCar, 'SC should deploy with a physical scCar');
  // Mid-lap in 'RETURNING_TO_PITS' phase: must NOT pit or end SC early
  R.scPhase = 'RETURNING_TO_PITS';
  R.scInT = 3.0;
  R.scCar.s = R.G.L * 0.45;
  const mp = pose(R.G, R.scCar.s, 0);
  R.scCar.x = mp.x; R.scCar.y = mp.y; R.scCar.theta = mp.a; R.scCar.d = 0;
  for (let k = 0; k < 30; k++) step(R, 0.02, rng);
  assert.equal(R.scPhase, 'RETURNING_TO_PITS', 'SC must stay in RETURNING_TO_PITS phase mid-lap instead of pitting early');
  assert.equal(R.scCar.pitting, false, 'SC must not start pitting mid-lap');
  // Move SC to pit-entry approach: must transition to pitting, peel into pit lane, and emit scEnd
  const appS = ((R.G.pit.entryStartS - 60) % R.G.L + R.G.L) % R.G.L;
  R.scCar.s = appS;
  const ap = pose(R.G, appS, 0);
  R.scCar.x = ap.x; R.scCar.y = ap.y; R.scCar.theta = ap.a; R.scCar.d = 0;
  let sawPitting = false, sawScEnd = false;
  for (let k = 0; k < 500; k++) {
    const evs = step(R, 0.05, rng);
    if (R.scCar?.pitting) sawPitting = true;
    if (evs.some(e => e.type === 'scEnd')) { sawScEnd = true; break; }
  }
  assert(sawPitting, 'SC must enter pitting phase on pit-entry approach');
  assert(sawScEnd && R.sc === 0, 'SC must emit scEnd once it peels into pit lane');
});

test('52. Tow truck physical hookup, non-colliding tow, and pit delivery without extra lap', () => {
  let seed = 202;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const st = playerStats(TIER.f4, {});
  const drv = driverTraits(TIER.f4, st, 'Balanced', rng);
  const ai = Array.from({ length: 5 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st, drv }));
  const R = newRace(TIER.f4, TRACKS.silverstone, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  // Place a wrecked car near the end of the lap so tow distance to pit entry is short
  const wreck = R.cars[1];
  const wreckS = ((R.G.pit.entryStartS - 180) % R.G.L + R.G.L) % R.G.L;
  const wp = pose(R.G, wreckS, R.G.pitSide * R.G.hw * 0.7);
  wreck.out = true; wreck.rec = 'wait'; wreck.s = wreckS; wreck.d = R.G.pitSide * R.G.hw * 0.7;
  wreck.x = wp.x; wreck.y = wp.y; wreck.theta = wp.a; wreck.v = 0; wreck.vx = 0; wreck.vy = 0;
  deploySafetyCar(R);
  let sawDispatch = false, sawTowed = false, sawDone = false, towedContacts = 0;
  for (let k = 0; k < 2600; k++) {
    const evs = step(R, 0.05, rng);
    for (const e of evs) {
      if (e.type === 'truckDispatch' && e.c === wreck) sawDispatch = true;
      if (e.type === 'contact' && (e.a === wreck || e.b === wreck) && wreck.rec === 'towed') towedContacts++;
    }
    if (wreck.rec === 'towed') sawTowed = true;
    if (wreck.rec === 'done') { sawDone = true; break; }
  }
  assert(sawDispatch, 'tow truck must dispatch for a waiting wreck');
  assert(sawTowed, 'tow truck must hook and transition wreck to towed state');
  assert.equal(towedContacts, 0, 'towed wreck must not collide with racing cars');
  assert(sawDone && R.trucks.length === 0, 'tow truck must deliver wreck to pit and finish without looping an extra lap');
});

test('53. Replay start/finish wrap and angle interpolation math', () => {
  const L = 5891;
  const wrapAngDiff = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
  const s0 = L - 6, s1 = 4, a = 0.5;
  let ds = s1 - s0;
  if (ds < -L * 0.5) ds += L; else if (ds > L * 0.5) ds -= L;
  const sMid = ((s0 + ds * a) % L + L) % L;
  assert(Math.abs(sMid - (L - 1)) < 1e-6, `expected sMid=${L - 1}, got ${sMid}`);
  const angMid = (Math.PI - 0.1) + wrapAngDiff(Math.PI - 0.1, -Math.PI + 0.1) * 0.5;
  assert(Math.abs(angMid - Math.PI) < 1e-6, `expected angle wrap across PI, got ${angMid}`);
});

test('54. Tow cable constraint: zero force when slack, momentum-conserving pull & yaw when taut', () => {
  const truckSpec = buildTruckSpec();
  const carSpec = buildSpec(TIER.f4);
  const truck = makeCar({ x: 6.0, y: 0, theta: 0, vx: 12, vy: 0, v: 12 });
  const car = makeCar({ x: 0.0, y: 0, theta: 0, vx: 0, vy: 0, v: 0 });
  // boom at x = 6 - 2.5 = 3.5; car attach at x = 0 + 2.0 = 2.0 -> dist = 1.5 <= cableLen(2.5): slack
  const slack = solveTowCableConstraint(truck, car, truckSpec, carSpec, { boomLocalX: -2.5, carAttachLocalX: 2.0, cableLen: 2.5 }, 0.01);
  assert.equal(slack.taut, false, 'slack cable must report taut=false');
  assert.equal(slack.tension, 0, 'slack cable must apply zero tension');
  assert.equal(truck.vx, 12, 'slack cable must not alter truck velocity');
  assert.equal(car.vx, 0, 'slack cable must not alter car velocity');

  // Move truck forward so dist = 3.2 > cableLen(2.5): taut
  truck.x = 7.7;
  const p0 = truckSpec.mass * truck.vx + carSpec.mass * car.vx;
  const taut = solveTowCableConstraint(truck, car, truckSpec, carSpec, { boomLocalX: -2.5, carAttachLocalX: 2.0, cableLen: 2.5 }, 0.01);
  const p1 = truckSpec.mass * truck.vx + carSpec.mass * car.vx;
  assert.equal(taut.taut, true, 'stretched cable must report taut=true');
  assert(taut.tension > 0 && taut.jn > 0, 'taut cable must apply positive tension impulse');
  assert(car.vx > 0.5, `taut cable must accelerate towed car forward, got vx=${car.vx}`);
  assert(truck.vx < 12, `taut cable must pull back on truck, got vx=${truck.vx}`);
  assert(Math.abs(p1 - p0) < 1e-6, `linear momentum must be conserved: p0=${p0}, p1=${p1}`);

  // Off-center lateral angle induces yaw torque on the towed car
  car.y = 1.5; car.theta = 0; car.omega = 0;
  const yawRes = solveTowCableConstraint(truck, car, truckSpec, carSpec, { boomLocalX: -2.5, carAttachLocalX: 2.0, cableLen: 2.5 }, 0.01);
  assert(yawRes.taut && Math.abs(car.omega) > 0.01, `off-center tow pull must induce yaw torque, got omega=${car.omega}`);
});

test('55. Minor wheel touches do not false-launch; front impacts damage frontAeroLoss; contact events carry edge (px, py)', () => {
  // (a) Minor wheel touch (closingV = 1.0 > old 0.6 threshold) must NOT launch or set isAirborne
  const lead = makeCar({ x: 3.55, y: 1.68, theta: 0, vx: 20, vy: 0, z: 0, vz: 0, isAirborne: false });
  const trail = makeCar({ x: 0, y: 0, theta: 0, vx: 21.0, vy: 0, z: 0, vz: 0, isAirborne: false });
  const minor = resolveCarCarCollision(lead, trail, 2.4, 1.05, 800, 1150, 800, 1150, { openWheel: true });
  assert.equal(minor.hit, true, 'minor wheel touch should register hit');
  assert.equal(minor.contactKind, 'wheelRub', `minor wheel touch should classify as wheelRub, got ${minor.contactKind}`);
  assert.equal(minor.launched, null, 'minor wheel touch must not set launched');
  assert.equal(trail.isAirborne, false, 'minor wheel touch must not set isAirborne');
  assert.equal(trail.z, 0, 'minor wheel touch must not lift car z');

  // (b) Front-end car-to-car impact updates frontAeroLoss and emits edge contact coordinates (px, py)
  const rng = () => 0.5;
  const st = playerStats(TIER.gp, {});
  const drv = driverTraits(TIER.gp, st, 'Balanced', rng);
  const ai = [{ name: 'AI0', num: 2, c1: '#333', c2: '#fff', team: 'T', st, drv }];
  const R = newRace(TIER.gp, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv, mode: 'normal' }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const a = R.cars[0], b = R.cars[1];
  const sBase = 200;
  const pA = pose(R.G, sBase, 0);
  const pB = pose(R.G, sBase + R.L * 0.92, 0);
  a.s = sBase; a.p = sBase / R.G.L; a.d = 0; a.x = pA.x; a.y = pA.y; a.theta = pA.a;
  a.vx = Math.cos(pA.a) * 35; a.vy = Math.sin(pA.a) * 35; a.v = 35;
  a._syncP = a.p; a._syncD = a.d; a._syncV = a.v;
  b.s = sBase + R.L * 0.92; b.p = b.s / R.G.L; b.d = 0; b.x = pB.x; b.y = pB.y; b.theta = pB.a;
  b.vx = Math.cos(pB.a) * 10; b.vy = Math.sin(pB.a) * 10; b.v = 10;
  b._syncP = b.p; b._syncD = b.d; b._syncV = b.v;
  const evs = step(R, 0.02, rng);
  const hitEv = evs.find(e => e.type === 'contact' || e.type === 'rub');
  assert(hitEv, 'head-to-tail collision must emit contact/rub event');
  assert(Number.isFinite(hitEv.px) && Number.isFinite(hitEv.py), 'contact event must carry world contact (px, py)');
  assert(Number.isFinite(hitEv.nx) && Number.isFinite(hitEv.ny), 'contact event must carry contact normal (nx, ny)');
  const distFromCenterA = Math.hypot(hitEv.px - a.x, hitEv.py - a.y);
  assert(distFromCenterA > R.L * 0.25, `contact point should be near car front edge, got dist=${distFromCenterA.toFixed(2)}m`);
  assert((a.frontAeroLoss || 0) > 0.04, `rear-ending car must incur frontAeroLoss, got ${a.frontAeroLoss}`);
});

test('56. Detached-wheel DNF always detaches a 3D corner & recovery truck recovers grass wreck without spinning out', () => {
  // (a) Direct retire with 'Detached wheel' must always mark at least one corner detached
  const rng = () => 0.1;
  const st = playerStats(TIER.gp, {});
  const drv = driverTraits(TIER.gp, st, 'Balanced', rng);
  const ai = [{ name: 'AI0', num: 2, c1: '#333', c2: '#fff', team: 'T', st, drv }];
  const R = newRace(TIER.gp, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv, mode: 'normal' }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  const a = R.cars[0], b = R.cars[1];
  // Trigger a heavy open-wheel interlock between a (lead) and b (trailing) -> 'Detached wheel' DNF
  const sBase = 250;
  const pLead = pose(R.G, sBase + 3.55, 0.85);
  const pTrail = pose(R.G, sBase, -0.85);
  a.s = sBase + 3.55; a.p = a.s / R.G.L; a.d = 0.85; a.x = pLead.x; a.y = pLead.y; a.theta = pLead.a;
  a.vx = Math.cos(pLead.a) * 10; a.vy = Math.sin(pLead.a) * 10; a.v = 10;
  a._syncP = a.p; a._syncD = a.d; a._syncV = a.v;
  b.s = sBase; b.p = b.s / R.G.L; b.d = -0.85; b.x = pTrail.x; b.y = pTrail.y; b.theta = pTrail.a;
  b.vx = Math.cos(pTrail.a) * 48; b.vy = Math.sin(pTrail.a) * 48; b.v = 48;
  b._syncP = b.p; b._syncD = b.d; b._syncV = b.v;
  step(R, 0.01, rng);
  if (b.why === 'Detached wheel') {
    assert(b.cornerDmg.some(cd => cd.detached === true), 'wheelInterlock Detached wheel DNF must set cornerDmg[i].detached = true');
  } else {
    // Also test defensive invariant in retire() directly
    retire(R, b, 'Detached wheel', rng, []);
    assert(b.cornerDmg.some(cd => cd.detached === true), 'retire(Detached wheel) must guarantee at least one cornerDmg[i].detached = true');
  }

  // (b) Recovery truck drives onto grass to recover a wreck without spinning out or getting stuck
  const G = R.G;
  const wS = ((G.pit.entryStartS - 110) % G.L + G.L) % G.L;
  const wD = G.pitSide * (G.hw + 3.0); // 3m off asphalt on grass
  const wp = pose(G, wS, wD);
  b.out = true; b.rec = 'wait'; b.s = wS; b.p = wS / G.L; b.d = wD; b.segIdx = Math.floor(wS / G.ds) % G.N;
  b.x = wp.x; b.y = wp.y; b.theta = wp.a; b.v = 0; b.vx = 0; b.vy = 0; b.omega = 0;
  if (R.sc <= 0) deploySafetyCar(R);
  step(R, 0.05, rng);
  assert(R.trucks.length >= 1, 'recovery truck must dispatch for grass wreck');
  const tr = R.trucks[0];
  let maxTruckBeta = 0, maxTruckRoll = 0, hooked = false;
  for (let k = 0; k < 2000; k++) {
    step(R, 0.05, rng);
    if (R.trucks.includes(tr)) {
      if ((tr.vLon || 0) > 2.5 && !tr.in?.rev) maxTruckBeta = Math.max(maxTruckBeta, Math.abs(tr.beta || 0));
      maxTruckRoll = Math.max(maxTruckRoll, Math.abs(tr.roll || 0));
      if (tr.hooked) hooked = true;
    }
    if (b.rec === 'done') break;
  }
  assert(hooked, 'recovery truck must reach grass wreck and hook up');
  assert(b.rec === 'done' || b.rec === 'towed', `grass wreck must be towed/cleared, got rec=${b.rec}`);
  assert(maxTruckBeta < 0.45, `recovery truck must not spin out on grass, got maxBeta=${maxTruckBeta.toFixed(2)}`);
  assert(maxTruckRoll < 0.28, `recovery truck must not nearly flip on grass, got maxRoll=${maxTruckRoll.toFixed(2)}`);
});

test('57. Slot-tagged CAR_SHAPES, collectCarContacts slot reporting, and per-slot damage penalties', () => {
  const formulaSlots = new Set(CAR_SHAPES.formula.map(s => s.slot));
  for (const s of ['engineCover', 'sidepods', 'monocoque', 'frontWing', 'rearWing', 'wheels']) {
    assert(formulaSlots.has(s), `formula CAR_SHAPES missing slot ${s}`);
  }
  const formulaWheels = CAR_SHAPES.formula.filter(s => s.kind === 'wheel');
  assert.equal(formulaWheels.length, 4, 'formula must have 4 wheel colliders');
  assert(formulaWheels.every(w => w.shape === 'cylinder'), 'formula wheels must use cylinder shape');
  const gtSlots = new Set(CAR_SHAPES.gt.map(s => s.slot));
  for (const s of ['splitter', 'body', 'diffuser', 'rearWing']) {
    assert(gtSlots.has(s), `gt CAR_SHAPES missing slot ${s}`);
  }
  const stockSlots = new Set(CAR_SHAPES.stock.map(s => s.slot));
  for (const s of ['frontBumper', 'body', 'rearBumper', 'spoiler']) {
    assert(stockSlots.has(s), `stock CAR_SHAPES missing slot ${s}`);
  }
  const kartSlots = new Set(CAR_SHAPES.kart.map(s => s.slot));
  for (const s of ['chassis', 'bumpers', 'wheels']) {
    assert(kartSlots.has(s), `kart CAR_SHAPES missing slot ${s}`);
  }
  assert(CAR_SHAPES.gt.every(s => s.kind !== 'wheel'), 'fendered gt must have no wheel shapes');

  // collectCarContacts reports slotA/slotB and skips detached slots
  const a = makeCar({ x: 0, y: 0, theta: 0, vx: 12, vy: 0, kind: 'gt', L: 4.5, W: 1.9, m: 1250 });
  const b = makeCar({ x: 3.8, y: 0, theta: 0, vx: 0, vy: 0, kind: 'gt', L: 4.5, W: 1.9, m: 1250 });
  const contact = collectCarContacts(a, b, 2.25, 0.95, 1250, 1800, 1250, 1800, { carKind: 'gt' });
  assert(contact && contact.points.length > 0, 'nose-to-tail GT contact must be detected');
  assert(contact.slotA && contact.slotB, `expected slotA and slotB on contact, got ${contact.slotA}:${contact.slotB}`);

  a.slotDmg = { [contact.slotA]: { intact: false, detached: true } };
  const contactAfterDetach = collectCarContacts(a, b, 2.25, 0.95, 1250, 1800, 1250, 1800, { carKind: 'gt' });
  assert(!contactAfterDetach || contactAfterDetach.slotA !== contact.slotA,
    `detached ${contact.slotA} must be skipped by collectCarContacts`);
});

test('Damage changes suspension travel, braking yaw, loaded floor contact and axle downforce', () => {
  const spec = buildSpec(TIER.gp);
  const run = (speed, brk, corner, extra) => {
    const c = makeCar({ vx: speed, in: { thr: 0, brk, str: 0 }, cornerDmg: [{}, {}, {}, {}], ...extra });
    if (corner >= 0) c.cornerDmg[corner].D = 0.45;
    for (let i = 0; i < 10; i++) stepVehicle(c, spec, 0.01, { surface: 'asphalt' });
    return c;
  };
  const l = run(35, 0.2, 0), r = run(35, 0.2, 1);
  assert(l.omega * r.omega < 0 && Math.abs(l.omega) > 0.001);
  assert(l.roll * r.roll < 0);
  const loss = v => run(v, 0, -1, { frontAeroLoss: 0.5 }).pitch - run(v, 0, -1).pitch;
  assert(loss(60) > 2 * loss(30) && loss(30) > 0);
  const loose = { slotDmg: { floor: { D: 0.85 } } };
  assert(run(65, 0.4, -1, loose).cornerScrape.some(v => v > 0));
  assert(run(10, 0, -1, loose).cornerScrape.every(v => v === 0));
});

console.log(`\nAll ${passed} physics unit tests passed!`);
