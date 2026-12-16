// Independent fixed seeds can run concurrently. Each worker owns its
// simulation scratch buffers. Aggregate event checks span the entire field.
import assert from 'node:assert/strict';
import { parentPort, workerData } from 'node:worker_threads';
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { geo } from '../js/geometry.js';
import { playerStats, aiStats, driverTraits, ARCHETYPES } from '../js/skills.js';
import { newRace, grid, step } from '../js/sim.js';
const ARCHS = Object.keys(ARCHETYPES);
const { index, count } = workerData;

// Car dynamics & recovery crew: deterministic races on Monaco (street)
let sawLockup = false, sawWall = false, sawDispatch = false, sawClear = false;
for (let s0 = 1 + index; s0 <= 12; s0 += count) {
  let seed = s0 * 97;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const st = playerStats(TIER.f2, {});
  const ai = Array.from({ length: 9 }, (_, i) => { const ast = aiStats(TIER.f2, rng); return { name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(TIER.f2, ast, ARCHS[i % ARCHS.length], rng) }; });
  const R = newRace(TIER.f2, TRACKS.monaco, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: driverTraits(TIER.f2, st, 'Balanced', rng), mode: 'push', auto: false, thr: .65, tires: 4, ballast: 1 }, ai, rng);
  grid(R, rng); R.state = 'racing';
  for (let k = 0; k < 24000 && R.state === 'racing'; k++) {
    const evs = step(R, .05, rng);
    for (const e of evs) {
      if (e.type === 'lockup') sawLockup = true;
      if (e.type === 'wall') sawWall = true;
      if (e.type === 'truckDispatch') sawDispatch = true;
      if (e.type === 'truckClear') sawClear = true;
    }
    for (const c of R.cars) {
      assert.ok(Number.isFinite(c.p) && Number.isFinite(c.d) && Number.isFinite(c.v) && Number.isFinite(c.yaw));
      assert.ok(c.in.thr >= 0 && c.in.thr <= 1 && c.in.brk >= 0 && c.in.brk <= 1 && c.in.str >= -1 && c.in.str <= 1);
      if (c.spinT <= 0 && !c.out) assert.ok(Math.abs(c.yawV) < 8, `non-spinning yawV leaked: ${c.yawV}`);
    }
  }
  assert.equal(R.state, 'done', 'race should finish without infinite safety car');
  for (const c of R.cars) if (c.out && c.why === 'Crash') assert.notEqual(c.rec, 'wait', 'crashed cars must be cleared off the track even without a safety car');
  for (const c of R.cars) if (c.out) assert.equal(c.v, 0, 'retired car should decelerate to rest');
}
// Deterministic GP Monza: shunt tier & bounded diveT activations
let sawShunt = false, diveActs = 0;
for (let s0 = 1 + index; s0 <= 15; s0 += count) {
  let seed = s0 * 131;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const st = playerStats(TIER.gp, {});
  const ai = Array.from({ length: 9 }, (_, i) => { const ast = aiStats(TIER.gp, rng, i); return { name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(TIER.gp, ast, ARCHS[i % ARCHS.length], rng) }; });
  const R = newRace(TIER.gp, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: driverTraits(TIER.gp, st, 'Balanced', rng), mode: 'push', ballast: 1 }, ai, rng);
  grid(R, rng); R.state = 'racing';
  const prevDive = R.cars.map(() => 0);
  for (let k = 0; k < 24000 && R.state === 'racing'; k++) {
    const evs = step(R, .05, rng);
    for (const e of evs) if (e.type === 'contact' && e.tier === 'shunt') sawShunt = true;
    if (s0 === 1) {
      for (let i = 0; i < R.cars.length; i++) {
        const d = R.cars[i].diveT;
        if (d > prevDive[i]) diveActs++;
        prevDive[i] = d;
      }
    }
  }
}
// All 18 OSM circuits: pts, env, finite geo(t), and deterministic race completion
{
  const tracks = Object.values(TRACKS);
  assert.equal(tracks.length, 18, 'expected 18 tracks in TRACKS');
  for (let idx = index; idx < tracks.length; idx += count) {
    const t = tracks[idx];
    const id = t.id;
    assert.ok(Array.isArray(t.pts) && t.pts.length >= 20, `${id} must have t.pts array with >= 20 points`);
    for (const [x, y] of t.pts) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `${id} pts must be finite`);
    }
    assert.ok(Array.isArray(t.env), `${id} must have t.env array`);

    const G = geo(t);
    assert.ok(Number.isFinite(G.L) && G.L > 0, `${id} G.L must be finite > 0`);
    assert.ok(Number.isFinite(G.hw) && G.hw > 0, `${id} G.hw must be finite > 0`);
    assert.ok(Number.isFinite(G.T) && G.T > 0, `${id} G.T must be finite > 0`);
    assert.ok(G.N >= 80, `${id} G.N must be >= 80`);
    for (const b of G.bounds) assert.ok(Number.isFinite(b), `${id} G.bounds must be finite`);

    const tier = t.type === 'kart' ? TIER.kart : t.type === 'oval' ? (id === 'indy' ? TIER.indy : TIER.cup) : t.type === 'street' ? TIER.f2 : TIER.gt3;
    let seed = (idx + 1) * 313;
    const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const st = playerStats(tier, {});
    const ai = Array.from({ length: 9 }, (_, i) => {
      const ast = aiStats(tier, rng, i);
      return { name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(tier, ast, ARCHS[i % ARCHS.length], rng) };
    });
    const R = newRace(tier, t, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: driverTraits(tier, st, 'Balanced', rng), mode: 'normal', ballast: 1 }, ai, rng);
    grid(R, rng);
    R.state = 'racing';
    for (let k = 0; k < 30000 && R.state === 'racing'; k++) { // 40-lap low-bank ovals (Iowa) finish near ~26.5k steps
      step(R, .05, rng);
      for (const c of R.cars) {
        assert.ok(Number.isFinite(c.p) && Number.isFinite(c.d) && Number.isFinite(c.v) && Number.isFinite(c.yaw), `${id} non-finite car state`);
      }
    }
    assert.equal(R.state, 'done', `${id} race should finish`);
  }
}

parentPort.postMessage({ sawLockup, sawWall, sawDispatch, sawClear, diveActs, sawShunt });
