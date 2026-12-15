import assert from 'node:assert/strict';
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { playerStats, aiStats, driverTraits, ARCHETYPES } from '../js/skills.js';
import { newRace, grid, step, deployVSC } from '../js/sim.js';
import { sRelOf } from '../js/sim-control.js';
import { collectCarContacts } from '../js/collisions.js';

const ARCHS = Object.keys(ARCHETYPES);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRace(tierId, trackId, seed, nAi = 9) {
  const rng = mulberry32(seed);
  const tier = TIER[tierId];
  const track = TRACKS[trackId];
  const st = { ...playerStats(tier, {}), rel: 0 };
  const p = {
    name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R',
    st, drv: driverTraits(tier, st, 'Balanced', rng),
    mode: 'normal', auto: false, thr: 0.65, tires: 4, ballast: 1,
  };
  const ai = Array.from({ length: nAi }, (_, i) => {
    const ast = { ...aiStats(tier, rng, i), rel: 0 };
    return {
      name: `AI${i}`, num: i + 2, c1: '#2563eb', c2: '#fff', team: 'T',
      st: ast, drv: driverTraits(tier, ast, ARCHS[i % ARCHS.length], rng),
    };
  });
  const R = newRace(tier, track, p, ai, rng);
  R.laps = 12;
  grid(R, rng);
  R.state = 'racing';
  return { R, rng };
}

function runPitWindowStress({ name, tierId, trackId, seed, nAi, pitIds, useVsc = false }) {
  const { R, rng } = makeRace(tierId, trackId, seed, nAi);
  const G = R.G;
  const halfL = R.L * 0.5, halfW = R.W * 0.5;
  const mass = R.veh.mass, Iz = R.veh.Iz;

  // Race 1 full lap to establish realistic pack spacing
  while (R.cars[0].p < 1.15 && R.t < 200) step(R, 0.05, rng);

  if (useVsc) deployVSC(R, []);

  // Force the target cars to pit within the next 2 laps
  const wantPit = new Set(pitIds);
  for (const c of R.cars) {
    if (wantPit.has(c.id)) {
      c.wear = 0.88;
      c.thr = 0.5;
      c.pitReq = true;
    } else {
      c.wear = 0.05;
      c.thr = 2.0;
    }
  }

  let pitCollisions = 0;
  let unsafeReleases = 0;
  let releaseHolds = 0;
  let panicBrakes = 0;
  let followSamples = 0;
  const prevState = new Map(R.cars.map(c => [c.id, c.pitState]));
  const pitInSet = new Set();
  const pitOutSet = new Set();
  const pitEnterT = new Map();
  let maxPitDuration = 0;

  const tStart = R.t;
  const maxSimT = 180;
  while (R.t - tStart < maxSimT && pitOutSet.size < wantPit.size) {
    // Keep pitReq armed for target cars that haven't pitted yet
    for (const c of R.cars) {
      if (wantPit.has(c.id) && !pitInSet.has(c.id) && c.pitState === 'none' && !c.out) {
        c.pitReq = true;
      }
    }
    const evs = step(R, 0.02, rng);
    for (const e of evs) {
      if (e.type === 'pitIn' && wantPit.has(e.c.id)) {
        pitInSet.add(e.c.id);
        pitEnterT.set(e.c.id, R.t);
      }
      if (e.type === 'pitOut' && wantPit.has(e.c.id)) {
        pitOutSet.add(e.c.id);
        const dur = R.t - (pitEnterT.get(e.c.id) ?? R.t);
        if (dur > maxPitDuration) maxPitDuration = dur;
      }
    }

    // Check box release holds & unsafe release guard
    for (const c of R.cars) {
      const prev = prevState.get(c.id);
      if (c.pitState === 'box' && c.pitT <= 0 && c.pitYieldT > 0.05) {
        releaseHolds++;
      }
      if (prev === 'box' && c.pitState === 'exit') {
        const cSRel = sRelOf(G, c.s);
        const cSlot = c.id % G.pit.stalls.length;
        for (const o of R.cars) {
          if (o === c || o.out || o.done || o.pitState === 'none' || o.pitState === 'box') continue;
          const ds = sRelOf(G, o.s) - cSRel;
          const oSlot = o.id % G.pit.stalls.length;
          if (o.pitState === 'lane' && oSlot === cSlot && ds < 0) continue;
          if (ds >= -Math.max(20, R.L * 4.2) && ds <= Math.max(6, R.L * 1.3)) {
            unsafeReleases++;
          }
        }
      }
      prevState.set(c.id, c.pitState);
    }

    // Check pit-lane car-car physical collisions (inside pit speed-limit zone)
    const pitCars = R.cars.filter(c => c.pitState !== 'none' && !c.out && !c.done);
    for (let a = 0; a < pitCars.length; a++) {
      for (let b = a + 1; b < pitCars.length; b++) {
        const x = pitCars[a], y = pitCars[b];
        if (Math.hypot(x.x - y.x, x.y - y.y) > R.L * 1.4) continue;
        const contact = collectCarContacts(x, y, halfL, halfW, mass, Iz, mass, Iz, { openWheel: false, carKind: R.carKind, yawResist: 2.5 });
        if (contact) pitCollisions++;
      }
    }

    // Check fast-lane smooth following (no full-slam braking when > 2 car lengths behind)
    for (const c of pitCars) {
      if (c.pitState !== 'lane' && c.pitState !== 'exit') continue;
      const sRel = sRelOf(G, c.s);
      const stallS = G.pit.stalls[c.id % G.pit.stalls.length];
      if (c.pitState === 'lane' && stallS - sRel < R.L * 4) continue; // braking for own box
      const aheadFast = pitCars.some(o => {
        if (o === c || o.pitState === 'box') return false;
        const ds = sRelOf(G, o.s) - sRel;
        return ds > R.L * 2.2 && ds < R.L * 6.0 && Math.abs(o.d - c.d) < R.W * 1.2;
      });
      if (aheadFast) {
        followSamples++;
        if (c.in.brk > 0.85 && c.v > 4) panicBrakes++;
      }
    }
  }

  // Verify all non-retired target cars completed their pit stop without deadlock
  const eligible = [...wantPit].filter(id => !R.cars[id].out).length;
  const stuckInPit = R.cars.filter(c => wantPit.has(c.id) && !c.out && !pitOutSet.has(c.id) && c.pitState !== 'none');
  const summary = {
    name,
    pittedIn: pitInSet.size,
    pittedOut: pitOutSet.size,
    target: eligible,
    pitCollisions,
    unsafeReleases,
    releaseHolds,
    panicBrakes,
    followSamples,
    maxPitDuration: +maxPitDuration.toFixed(1),
    stuck: stuckInPit.length,
  };
  console.log('PIT STRESS:', JSON.stringify(summary));

  assert.ok(eligible >= 6, `${name}: expected at least 6 non-retired pitting cars (got ${eligible})`);
  assert.equal(pitOutSet.size, eligible, `${name}: all ${eligible} cars must complete pit stop without deadlock (completed ${pitOutSet.size})`);
  assert.equal(stuckInPit.length, 0, `${name}: zero cars stuck in pit lane`);
  assert.equal(pitCollisions, 0, `${name}: zero pit-lane car-car collisions`);
  assert.equal(unsafeReleases, 0, `${name}: zero unsafe box releases`);
  assert.equal(panicBrakes, 0, `${name}: zero panic brake slams while following in fast lane`);
  return summary;
}

// 1. Monza green-flag 8-car pit window
runPitWindowStress({
  name: 'Monza Green 8-Car',
  tierId: 'f2',
  trackId: 'monza',
  seed: 101,
  nAi: 9,
  pitIds: [0, 1, 2, 3, 4, 5, 6, 7],
  useVsc: false,
});

// 2. Monaco tight pit-lane 8-car VSC pit window
runPitWindowStress({
  name: 'Monaco VSC 8-Car',
  tierId: 'f2',
  trackId: 'monaco',
  seed: 202,
  nAi: 9,
  pitIds: [0, 1, 2, 3, 4, 5, 6, 7],
  useVsc: true,
});

// 3. Double-stack + adjacent-box 12-car stress test (cars 0&10 and 1&11 share stalls)
runPitWindowStress({
  name: 'Monza Double-Stack 12-Car',
  tierId: 'f2',
  trackId: 'monza',
  seed: 303,
  nAi: 11,
  pitIds: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  useVsc: true,
});

console.log('pit-lane-test: ALL PASS');
