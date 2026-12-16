import assert from 'node:assert/strict';
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { playerStats } from '../js/skills.js';
import { grid, newRace, step } from '../js/sim.js';
import { ensureSurfaceDeform, fitPitTires, pitLane, sampleSurfaceDeform } from '../js/sim-control.js';
import { updateTireState, evolveWheelContact, sampleRoadGrip, tireGrip } from '../js/track-evolution.js';
import { seeded } from './harness.mjs';

function fixture() {
  const rng = seeded(43), tier = TIER.cup;
  const st = playerStats(tier, {});
  const R = newRace(tier, TRACKS.bristol, { name: 'Test', num: 7, st }, [], rng);
  grid(R, rng);
  R.state = 'racing';
  return { R, c: R.cars[0], rng };
}

function rolling() {
  const result = fixture(), { R, c } = result;
  c.v = 40;
  c.fz.fill(R.veh.mass * 9.81 * 0.25);
  c.wheelOmega = Array(4).fill(c.v / R.veh.rWheel);
  evolveWheelContact(R, c, 0, 0, 0, 'pit', 0.01);
  return result;
}

// Identical command and mileage, different corner loads and slip energies.
{
  const { R, c } = rolling();
  c.fz[0] *= 1.3;
  c.fz[1] *= 0.7;
  c.alpha[0] = R.veh.alphaPeak;
  c.slipPower[0] = c.fz[0] * 5;
  for (let i = 0; i < 200; i++) updateTireState(R, c, 0.01, 0.4 / R.G.L, 1);
  const [lf, rf] = c.tireState;
  assert(lf.wear > rf.wear && lf.temp > rf.temp);
  assert(lf.grip < rf.grip);
  assert.equal(lf.flatSpot, 0, 'lateral scrub alone cannot cause a flat spot');
  c.wheelLock[0] = true;
  updateTireState(R, c, 0.01, 0.4 / R.G.L, 1);
  assert.equal(lf.flatSpot, 0, 'brake saturation before the wheel stops rolling');
  c.wheelOmega[0] = 0;
  c.slipPower[0] = c.fz[0] * c.v;
  for (let i = 0; i < 40; i++) updateTireState(R, c, 0.01, 0.4 / R.G.L, 1);
  assert(lf.flatSpot > 0.2 && rf.flatSpot === 0);
  assert(lf.grip < 0.995, 'the damaged tread loses local grip');
  evolveWheelContact(R, c, 0, 0, 0, 'pit', 0.01);
  assert(lf.bump < 0);
  c.wheelOmega[0] = Math.PI / 0.02;
  evolveWheelContact(R, c, 0, 0, 0, 'pit', 0.02);
  assert.equal(Math.abs(lf.bump), 0, 'flat spot rotates away from the contact patch');
  c.twoStop = true;
  const oldRF = { ...rf };
  fitPitTires(c);
  assert.deepEqual(c.tireState[1], oldRF);
  assert.equal(c.tireState[0].flatSpot, 0);
  assert.equal(c.tireState[2].wear, 0);
  assert.equal(c.wear, (rf.wear + c.tireState[3].wear) / 4);
  c.twoStop = false;
  fitPitTires(c);
  assert.equal(c.wear, 0);
  assert.equal(c.tireTemp, 0.5);
  assert.equal(tireGrip(c.wear, c.tireTemp), 1);
}

// Manual instructions must honor the same two-tire unlock as automatic calls.
for (const unlocked of [true, false]) {
  const { R, c, rng } = fixture();
  c.pitReq = true;
  c.tires = 2;
  c.st.twoTire = unlocked;
  c.s = R.G.L + R.G.pit.entryStartS + 1;
  pitLane(R, c, 0.01, rng, []);
  assert.equal(c.pitState, 'entry');
  assert.equal(c.twoStop, unlocked);
}

// Traffic builds a high-grip groove, sheds marbles to the outside and
// sweeps a second lane clean. The planning query uses the same grid.
{
  const { R, c } = rolling();
  c.omega = 0.4;
  const tire = c.tireState[0];
  tire.scrub = 1;
  const stamp = d => evolveWheelContact(R, c, 0, 3, d, 'asphalt', 0.01);
  assert.equal(sampleRoadGrip(R, 3, 0.5), 1);
  for (let k = 0; k < 400; k++) stamp(0.5);
  const peak = sampleRoadGrip(R, 3, 0.5), dirty = sampleRoadGrip(R, 3, -2.5);
  assert(peak > 1.001 && dirty < 0.999);
  assert.equal(stamp(-2.5), dirty);
  assert.equal(sampleRoadGrip(R, 3, 0.5), sampleRoadGrip(R, 3 + R.G.L, 0.5));
  for (let k = 0; k < 400; k++) stamp(-2.5);
  assert(sampleRoadGrip(R, 3, -2.5) > 1);
  const rev = R.trackEvolution.revision;
  c.isAirborne = true;
  stamp(0.5);
  c.isAirborne = false;
  c.cornerDmg[0].detached = true;
  stamp(0.5);
  assert.equal(R.trackEvolution.revision, rev);
  assert.equal(sampleRoadGrip(fixture().R, 3, 0.5), 1, 'new race has fresh asphalt');
}

// The headless simulation leaves ruts. No interpolation across gaps in contact.
{
  const { R, c } = rolling();
  ensureSurfaceDeform(R);
  c.wheelGrassWear[0] = 0.9;
  const d = R.G.hw + 3;
  evolveWheelContact(R, c, 0, 3, d, 'grass', 0.01);
  evolveWheelContact(R, c, 0, 4, d, 'grass', 0.01);
  assert(sampleSurfaceDeform(R.surfaceDeform, 3.5, d).wear > 0.1);
  evolveWheelContact(R, c, 0, 5, 0, 'asphalt', 0.01);
  evolveWheelContact(R, c, 0, 9, d, 'grass', 0.01);
  assert.equal(sampleSurfaceDeform(R.surfaceDeform, 6, d).wear, 0);
}

// Integration check with the actual driver, physics and race clock.
{
  const { R, c, rng } = fixture();
  step(R, 12, rng);
  assert(R.trackEvolution?.revision > 0);
  assert(c.tireState.every(t => Number.isFinite(t.grip) && t.wear > 0 && t.temp > 0));
  assert.equal(c.wear, c.tireState.reduce((sum, t) => sum + t.wear, 0) / 4);
}
console.log('Track evolution, individual tires, pit service and headless contact checks passed.');
