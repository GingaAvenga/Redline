import assert from 'node:assert/strict';
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { playerStats, aiStats, driverTraits, ARCHETYPES } from '../js/skills.js';
import { lapTime, newRace, grid, step, isExciting } from '../js/sim.js';
import { lapMoney, sectorMoney } from '../js/economy.js';

function makeRng(seed = 12345) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// 1. lapTime checks
const kartRiverside = lapTime(TIER.kart, TRACKS.riverside);
assert.ok(kartRiverside >= 70 && kartRiverside <= 100, `kart riverside lapTime ${kartRiverside} not in [70, 100]`);

const gpMonza = lapTime(TIER.gp, TRACKS.monza);
assert.ok(gpMonza >= 65 && gpMonza <= 85, `gp monza lapTime ${gpMonza} not in [65, 85]`);

const f4Monza = lapTime(TIER.f4, TRACKS.monza);
assert.ok(f4Monza > gpMonza, `f4 monza ${f4Monza} should be > gp monza ${gpMonza}`);

const hyperLemans = lapTime(TIER.hyper, TRACKS.lemans);
assert.ok(hyperLemans >= 150 && hyperLemans <= 200, `hyper lemans lapTime ${hyperLemans} not in [150, 200]`);

// 2. newRace k and pitLane checks
const rng1 = makeRng(42);
const player1 = { name: 'Player', st: { ...playerStats(TIER.gp, {}), rel: 0 }, mode: 'normal' };
const ai1 = Array.from({ length: 5 }, (_, i) => {
  const st = aiStats(TIER.gp, rng1, i);
  return { name: `AI ${i + 1}`, st, tr: driverTraits(st, rng1, ARCHETYPES[i % ARCHETYPES.length]) };
});
const R1 = newRace(TIER.gp, TRACKS.monza, player1, ai1, rng1);
assert.ok(Math.abs(R1.k - TIER.gp.vmax / 3.6) < 0.1, `R.k ${R1.k} != ${TIER.gp.vmax / 3.6}`);
assert.ok(R1.pitLane >= 12, `R.pitLane ${R1.pitLane} < 12`);

// 3. Sector events over 2 laps
const rng2 = makeRng(999);
const player2 = { name: 'Player', st: { ...playerStats(TIER.kart, {}), rel: 0 }, mode: 'normal' };
const ai2 = Array.from({ length: 5 }, (_, i) => {
  const st = aiStats(TIER.kart, rng2, i);
  return { name: `AI ${i + 1}`, st, tr: driverTraits(st, rng2, ARCHETYPES[i % ARCHETYPES.length]) };
});
const R2 = newRace(TIER.kart, TRACKS.riverside, player2, ai2, rng2);
grid(R2, rng2);
R2.state = 'racing';
const events = [];
let laps = 0;
for (let i = 0; i < 10000 && laps < 2; i++) {
  const evs = step(R2, 0.05, rng2);
  for (const e of evs) {
    if (e.c === R2.cars[0]) {
      if (e.type === 'sector') events.push(`S${e.sector}`);
      else if (e.type === 'lap') {
        events.push('L');
        laps++;
      }
    }
  }
}
assert.deepEqual(events, ['S1', 'S2', 'L', 'S1', 'S2', 'L']);

// 4. sectorMoney check
assert.ok(Math.abs(sectorMoney(TIER.gp, 10, 1) * 3 - lapMoney(TIER.gp, 10, 1)) < 1e-9);

// 5. isExciting checks
const rng3 = makeRng(777);
const R3 = newRace(TIER.gp, TRACKS.monza, player1, ai1, rng3);
grid(R3, rng3);
R3.state = 'racing';
R3.sc = 0;
R3.laps = 10;
const me = R3.cars[0];
me.p = 2.5;
me.v = R3.k * 0.8;
me.wear = 0.1;
me.pitReq = false;
me.pitT = 0;
me.out = false;
me.done = false;
for (let i = 1; i < R3.cars.length; i++) {
  const o = R3.cars[i];
  o.p = 2.85;
  o.pitT = 0;
  o.out = false;
  o.ghost = false;
}

assert.equal(isExciting(R3, []), null);

// Close battle
const origP1 = R3.cars[1].p;
R3.cars[1].p = me.p + (me.v * 0.5) / R3.G.L;
assert.ok(typeof isExciting(R3, []) === 'string' && isExciting(R3, []).length > 0);
R3.cars[1].p = origP1;

// Safety car
R3.sc = 1;
assert.ok(typeof isExciting(R3, []) === 'string' && isExciting(R3, []).length > 0);
R3.sc = 0;

// Pit window
me.pitReq = true;
assert.ok(typeof isExciting(R3, []) === 'string' && isExciting(R3, []).length > 0);
me.pitReq = false;

me.wear = 0.65;
assert.ok(typeof isExciting(R3, []) === 'string' && isExciting(R3, []).length > 0);
me.wear = 0.1;

// Incident events involving me
for (const type of ['contact', 'spin', 'wall', 'dnf']) {
  const evs = [{ type, c: me }];
  assert.ok(typeof isExciting(R3, evs) === 'string' && isExciting(R3, evs).length > 0, `expected exciting for ${type}`);
}

// Final lap
const origMeP = me.p;
me.p = R3.laps - 0.8;
assert.ok(typeof isExciting(R3, []) === 'string' && isExciting(R3, []).length > 0);
me.p = origMeP;

// Null cases
me.out = true;
assert.equal(isExciting(R3, []), null);
me.out = false;

me.done = true;
assert.equal(isExciting(R3, []), null);
me.done = false;

R3.state = 'finished';
assert.equal(isExciting(R3, []), null);
R3.state = 'racing';

console.log('pacing-test: all assertions passed');
