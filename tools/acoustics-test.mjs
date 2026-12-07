import assert from 'node:assert/strict';
import { TIERS } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { geo } from '../js/geometry.js';
import {
  SPEED_OF_SOUND,
  ENGINE_PROFILES,
  createDrivetrain,
  stepDrivetrain,
  buildAcousticWorld,
  solveCarAcoustics,
} from '../js/acoustics.js';

const worlds = {};
const t0 = performance.now();
for (const [id, tr] of Object.entries(TRACKS)) {
  const w = buildAcousticWorld(tr, geo(tr));
  worlds[id] = w;
  assert.ok(w.stats.wallCount > 0 || tr.type === 'kart', `${id}: expected wallCount`);
  assert.ok(Number.isFinite(w.stats.avgConcrete) && w.stats.avgConcrete >= 0, `${id}: finite avgConcrete`);
  assert.ok(Number.isFinite(w.stats.avgForest) && w.stats.avgForest >= 0, `${id}: finite avgForest`);
  assert.ok(Number.isFinite(w.stats.avgOpen) && w.stats.avgOpen > 0, `${id}: finite avgOpen`);
}
const buildMs = performance.now() - t0;
assert.ok(buildMs < 3500, `All 18 acoustic worlds built in ${buildMs.toFixed(1)} ms (expected < 3500 ms)`);

// Venue acoustic differentiation
const monaco = worlds.monaco;
const spa = worlds.spa;
const silverstone = worlds.silverstone;
const daytona = worlds.daytona;
const bristol = worlds.bristol;

assert.ok(monaco.stats.avgConcrete > monaco.stats.avgForest, `Monaco concrete (${monaco.stats.avgConcrete.toFixed(2)}) > forest (${monaco.stats.avgForest.toFixed(2)})`);
assert.ok(monaco.stats.avgConcrete > silverstone.stats.avgConcrete, `Monaco concrete (${monaco.stats.avgConcrete.toFixed(2)}) > Silverstone (${silverstone.stats.avgConcrete.toFixed(2)})`);
assert.ok(spa.stats.avgForest > monaco.stats.avgForest, `Spa forest (${spa.stats.avgForest.toFixed(2)}) > Monaco (${monaco.stats.avgForest.toFixed(2)})`);
assert.ok(spa.stats.avgForest > daytona.stats.avgForest, `Spa forest (${spa.stats.avgForest.toFixed(2)}) > Daytona (${daytona.stats.avgForest.toFixed(2)})`);
assert.ok(bristol.stats.avgConcrete > 0.3, `Bristol concrete bowl (${bristol.stats.avgConcrete.toFixed(2)}) > 0.3`);

// Speed-of-sound propagation invariant
{
  const car = { x: 0, y: 0, z: 0, s: 0, d: 0 };
  const mic = { x: 100, y: 0, z: 2.5 };
  const ac = solveCarAcoustics(null, car, mic, { maxReflections: 0 });
  const expectedDist = Math.hypot(100, 0, 2.0);
  assert.ok(Math.abs(ac.dist - expectedDist) < 1e-6, 'exact 3D distance');
  assert.ok(Math.abs(ac.delaySec - expectedDist / SPEED_OF_SOUND) < 1e-6, 'exact delaySec = dist / 343');
}

// Building occlusion test on real Monaco building wall
{
  const bWall = monaco.walls.find(w => w.kind === 'building' && w.len >= 8);
  assert.ok(bWall, 'Monaco has building walls >= 8m');
  const mx = (bWall.x1 + bWall.x2) * 0.5;
  const my = (bWall.y1 + bWall.y2) * 0.5;
  const car = { x: mx + bWall.nx * 12, y: my + bWall.ny * 12, z: 0, s: 0, d: 0 };
  const mic = { x: mx - bWall.nx * 12, y: my - bWall.ny * 12, z: 2.0 };
  const occluded = solveCarAcoustics(monaco, car, mic, { maxReflections: 0 });
  const openAir = solveCarAcoustics(null, car, mic, { maxReflections: 0 });
  assert.ok(occluded.occludedWalls >= 1, `Expected >= 1 occluded wall, got ${occluded.occludedWalls}`);
  assert.ok(occluded.directLpfHz < openAir.directLpfHz, 'Occluded LPF strictly lower than open air');
  assert.ok(occluded.gain < openAir.gain, 'Occluded gain strictly lower than open air');
}

// Forest damping test on real Spa forest polygon
{
  const bigForest = spa.forests.find(f => (f.bbox.maxX - f.bbox.minX) > 40 && (f.bbox.maxY - f.bbox.minY) > 40);
  assert.ok(bigForest, 'Spa has a forest polygon > 40m');
  const cx = (bigForest.bbox.minX + bigForest.bbox.maxX) * 0.5;
  const cy = (bigForest.bbox.minY + bigForest.bbox.maxY) * 0.5;
  const car = { x: bigForest.bbox.minX - 5, y: cy, z: 0, s: 0, d: 0 };
  const mic = { x: bigForest.bbox.maxX + 5, y: cy, z: 2.0 };
  const throughForest = solveCarAcoustics(spa, car, mic, { maxReflections: 0 });
  const openAir = solveCarAcoustics(null, car, mic, { maxReflections: 0 });
  assert.ok(throughForest.forestMeters > 10, `Expected forestMeters > 10, got ${throughForest.forestMeters}`);
  assert.ok(throughForest.directLpfHz < openAir.directLpfHz, 'Forest LPF strictly lower than open air');
}

// 1st-order wall reflection test on Monaco
{
  const bWall = monaco.walls.find(w => w.kind === 'building' && w.len >= 12);
  const mx = (bWall.x1 + bWall.x2) * 0.5;
  const my = (bWall.y1 + bWall.y2) * 0.5;
  const tx = bWall.dx / bWall.len, ty = bWall.dy / bWall.len;
  const car = { x: mx + bWall.nx * 10 - tx * 4, y: my + bWall.ny * 10 - ty * 4, z: 0, s: 0, d: 0 };
  const mic = { x: mx + bWall.nx * 10 + tx * 4, y: my + bWall.ny * 10 + ty * 4, z: 2.0 };
  const ac = solveCarAcoustics(monaco, car, mic, { maxReflections: 2 });
  assert.ok(ac.reflections.length >= 1, 'Expected at least 1 wall reflection');
  const rf = ac.reflections[0];
  assert.ok(rf.delaySec > ac.delaySec, 'Reflection delay strictly greater than direct delay');
  assert.ok(Number.isInteger(rf.wallId) && rf.wallId > 0, 'Reflection includes valid wallId');
  assert.ok(Number.isFinite(rf.hitX) && Number.isFinite(rf.hitY) && Number.isFinite(rf.gain));
}

// Virtual drivetrain test across all 13 tiers
for (const tier of TIERS) {
  const vmax = tier.vmax / 3.6;
  const dt = createDrivetrain(tier.id, vmax);
  const prof = ENGINE_PROFILES[tier.id];
  assert.ok(prof, `Engine profile exists for ${tier.id}`);
  let sawUpshift = false;
  let sawPop = false;
  for (let step = 0; step < 200; step++) {
    const v = Math.min(vmax, (step / 140) * vmax);
    const prevGear = dt.gear;
    stepDrivetrain(dt, { vLon: v, in: { thr: 1, brk: 0 }, wheelSpin: [false, false, false, false] }, 0.05);
    assert.ok(Number.isFinite(dt.rpm) && dt.rpm >= prof.idleRpm * 0.7 && dt.rpm <= prof.redlineRpm * 1.05, `${tier.id}: sane RPM ${dt.rpm}`);
    if (dt.gear > prevGear) sawUpshift = true;
    if (dt.pop > 0.2) sawPop = true;
  }
  if (prof.gears.length > 1) {
    assert.ok(sawUpshift, `${tier.id}: expected upshift across acceleration sweep`);
    assert.ok(sawPop, `${tier.id}: expected shift pop on upshift`);
  }
  // Deceleration / downshift blip
  for (let step = 0; step < 80; step++) {
    const v = Math.max(5, vmax * (1 - step / 80));
    stepDrivetrain(dt, { vLon: v, in: { thr: 0, brk: 0.8 }, wheelSpin: [false, false, false, false] }, 0.05);
  }
  if (prof.gears.length > 1) {
    assert.ok(dt.gear < prof.gears.length, `${tier.id}: expected downshift under braking`);
  }
}

console.log(`acoustics-test: PASS (18 tracks built in ${buildMs.toFixed(1)} ms, all invariants verified)`);
