// Shared headless race harness for the tools. Builds races exactly the way the game does:
// the AI field comes from a season's rivals (js/season.js), the player from their garage levels.
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, step, standings } from '../js/sim.js';
import { playerStats, treeFor, driverTraits } from '../js/skills.js';
import { createSeason, DEFAULT_POLICY } from '../js/season.js';

// Deterministic random numbers (Park–Miller), so every tool run is reproducible.
export const seeded = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// Every upgrade in a series at the same fraction of its maximum level (0 = rookie, 1 = fully built).
export const levelsAt = (tierId, f) => Object.fromEntries(treeFor(tierId).map(n => [n.key, Math.round(n.max * f)]));

// Run one race to the flag. onEvent(e, R) sees every simulation event.
export function runRace(tierId, trackId, { lv = {}, rng = seeded(1), onEvent, onStep, policy, maxT = 6000 } = {}) {
  const t = TIER[tierId], tr = TRACKS[trackId];
  const ai = createSeason(t, 7, 1, rng).rivals.map(r => ({ ...r, rivalId: r.id }));
  const st = playerStats(t, lv);
  const pol = policy ?? { ...DEFAULT_POLICY, autoPit: true, pitWear: 62 };
  const R = newRace(t, tr, { name: 'You', num: 7, c1: '#e3261b', c2: '#ffffff', team: 'Test', st, drv: driverTraits(t, st, 'Balanced', rng),
    auto: pol.autoPit, thr: pol.pitWear / 100, tires: pol.tires, policy: pol }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  while (R.state === 'racing' && R.t < maxT) {
    for (const e of step(R, .1, rng)) onEvent?.(e, R);
    onStep?.(R);
  }
  const me = R.cars[0];
  return { R, me, pos: standings(R).indexOf(me) + 1 };
}
