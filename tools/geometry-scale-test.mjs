import assert from 'node:assert/strict';
import { TRACKS } from '../js/tracks.js';
import { geo } from '../js/geometry.js';
import { TIER } from '../js/data.js';
import { playerStats, aiStats } from '../js/skills.js';
import { newRace } from '../js/sim.js';

const EXPECTED_HW = { road: 7.5, street: 6.0, kart: 4.5, oval: 11.0 };

// 1. All 18 tracks have real-meter half-widths and ds <= 9
for (const t of Object.values(TRACKS)) {
  const G = geo(t);
  assert.equal(G.hw, EXPECTED_HW[t.type], `${t.id} G.hw should be ${EXPECTED_HW[t.type]}, got ${G.hw}`);
  assert.ok(G.ds <= 9, `${t.id} G.ds should be <= 9, got ${G.ds}`);
}

// 2. Synthetic 90-degree corner track is smoothed by centripetal Catmull-Rom
{
  const synth = {
    id: 'synth-90',
    type: 'road',
    corner: 0.5,
    base: 10,
    pts: [[0, 0], [100, 0], [100, 100], [0, 100]],
  };
  const G = geo(synth);
  let maxTurn = 0;
  for (let i = 0; i < G.N; i++) {
    const d = G.ang[(i + 1) % G.N] - G.ang[i];
    const turn = Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
    if (turn > maxTurn) maxTurn = turn;
  }
  assert.ok(maxTurn < Math.PI / 2, `maxTurn ${maxTurn} should be < Math.PI / 2`);
  assert.ok(maxTurn < 0.6, `maxTurn ${maxTurn} should be < 0.6 rad`);
}

// 3. Real-meter car sizing in newRace for Monza (GP) and Le Mans (Hypercar)
{
  let seed = 1;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const makeCrew = tier => {
    const st = playerStats(tier, {});
    const player = { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, mode: 'normal', ballast: 1 };
    const ai = Array.from({ length: 9 }, (_, i) => ({
      name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: aiStats(tier, rng, i),
    }));
    return { player, ai };
  };

  const gp = makeCrew(TIER.gp);
  const rMonza = newRace(TIER.gp, TRACKS.monza, gp.player, gp.ai, rng);
  assert.ok(rMonza.L >= 4 && rMonza.L <= 6, `Monza GP R.L=${rMonza.L} should be in [4, 6]`);
  assert.ok(rMonza.W < rMonza.G.hw, `Monza GP R.W=${rMonza.W} should be < G.hw=${rMonza.G.hw}`);

  const hyp = makeCrew(TIER.hyper);
  const rLemans = newRace(TIER.hyper, TRACKS.lemans, hyp.player, hyp.ai, rng);
  assert.ok(rLemans.L >= 4 && rLemans.L <= 6, `Le Mans Hyper R.L=${rLemans.L} should be in [4, 6]`);
  assert.ok(rLemans.W < rLemans.G.hw, `Le Mans Hyper R.W=${rLemans.W} should be < G.hw=${rLemans.G.hw}`);
}

console.log('geometry-scale-test: all assertions passed');
