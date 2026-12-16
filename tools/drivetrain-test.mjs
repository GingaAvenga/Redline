import assert from 'node:assert/strict';
import { TIERS, TIER } from '../js/data.js';
import { buildSpec, stepVehicle } from '../js/physics.js';
import { computeVirtualMic, solveCarAcoustics } from '../js/acoustics.js';
import { createAudioEngine, roadNoise } from '../js/audio.js';

function carAt(speed, thr = 0) {
  return { id: 0, x: 0, y: 0, vx: speed, vy: 0, omega: 0, theta: 0,
    in: { thr, brk: 0, str: 0, rev: false } };
}

// Every class must reach its own terminal speed and physically interrupt
// propulsion during upshifts. The single-speed kart has no such interruption.
for (const tier of TIERS) {
  const spec = buildSpec(tier), car = carAt(0, 1);
  let gear = 1, cuts = 0, down = 0, rpmBefore = 0;
  for (let i = 0; i < 6000; i++) {
    stepVehicle(car, spec, 0.01);
    const dt = car.drivetrain;
    assert.equal(dt.tierId, tier.id);
    assert.ok(dt.rpm >= dt.prof.idleRpm && dt.rpm <= dt.prof.redlineRpm * 1.031);
    if (dt.gear !== gear) {
      assert.equal(dt.gear, gear + 1, tier.id + ' no shift hunting at full throttle');
      assert.ok(dt.pop && dt.shiftCutT && dt.rpm < rpmBefore, tier.id + ' upshift');
      cuts++;
      gear = dt.gear;
    }
    if (dt.shiftCutT > 0) {
      assert.equal(dt.force, 0);
      assert.ok(car.axLon < 0, tier.id + ' drag slows car during an ignition cut');
    }
    rpmBefore = dt.rpm;
  }
  assert.equal(cuts, car.drivetrain.prof.gears.length - 1);
  assert.ok(Math.abs(car.v / spec.vmax - 1) < 0.015, tier.id + ' terminal speed');
  car.in.thr = 0;
  car.in.brk = 0.44;
  for (let i = 0; i < 1800 && gear > 1; i++) {
    stepVehicle(car, spec, 0.01);
    const dt = car.drivetrain;
    if (dt.gear !== gear) {
      assert.equal(dt.gear, gear - 1);
      assert.ok(dt.blipT > 0 && dt.lastShiftDir === -1);
      assert.ok(dt.force <= 0, 'rev matching may relieve drag but never drive through braking');
      down++;
      gear = dt.gear;
    }
  }
  assert.equal(down, cuts, tier.id + ' shifts back to first');
}

const spec = buildSpec(TIER.f2);
const coast = carAt(45), off = carAt(45);
off.out = true;
stepVehicle(coast, spec, 0.01);
stepVehicle(off, spec, 0.01);
assert.ok(coast.axLon < off.axLon && coast.drivetrain.force < 0);
assert.equal(off.drivetrain.running, 0);

// Same road speed and gear, but the rear shaft is spinning faster. The
// response must build over time and feed back into available wheel torque.
const grip = carAt(45, 0.8), slip = carAt(45, 0.8);
for (const car of [grip, slip]) stepVehicle(car, spec, 0.01);
const rpm = slip.drivetrain.rpm;
slip.wheelOmega[2] *= 1.2;
slip.wheelOmega[3] *= 1.2;
for (const car of [grip, slip]) stepVehicle(car, spec, 0.01);
assert.ok(slip.drivetrain.rpm > grip.drivetrain.rpm && slip.drivetrain.rpm < rpm * 1.2);
assert.ok(slip.drivetrain.force < grip.drivetrain.force);
assert.equal(slip.drivetrain.gear, grip.drivetrain.gear);

// A replay scrub must not reselect gears based on road speed or mutate the
// recorded state. A trackside microphone must stay fixed through a pass.
const audio = createAudioEngine();
audio.setDebugRays(true);
const listener = { mode: 'trackside', camX: 150, camY: 8, camZ: 2, targetX: 15 };
const mic = computeVirtualMic(listener);
assert.deepEqual([mic.x, mic.y, mic.z], [150, 8, 2]);
const recorded = Object.freeze({ ...slip.drivetrain });
const replay = { ...slip, drivetrain: recorded, vLon: 3 };
for (const car of [slip, replay]) {
  audio.update({ cars: [car] }, TIER.f2, listener, 'racing', 0, 1, 0.08);
  assert.deepEqual(audio.getDebugState().focusDrivetrain, recorded);
}
const near = solveCarAcoustics(null, { x: 150, y: 0 }, mic);
const far = solveCarAcoustics(null, { x: 120, y: 0 }, mic);
assert.ok(near.gain > far.gain && near.delaySec < far.delaySec);

const damaged = carAt(25);
damaged.cornerDmg = [{ collapsed: true, grip: 0.1 }];
stepVehicle(damaged, spec, 0.01);
assert.equal(damaged.bottomImp, 0, 'sustained dragging does not generate a new landing');
const scrape = roadNoise(damaged), clean = roadNoise({ ...damaged, cornerScrape: null });
assert.ok(scrape.gain > clean.gain && scrape.frequency > clean.frequency);
damaged.tireState = [{}, { flatSpot: 0.35 }];
damaged.wheelOmega[1] = 16 * Math.PI;
assert.equal(roadNoise(damaged).beatHz, 8);
damaged.fz[1] = 0;
assert.equal(roadNoise(damaged).beatGain, 0, 'unloaded tire cannot thump');
console.log('drivetrain-test: 13 series, shift forces, wheelspin, braking, replay audio and trackside mic passed');
