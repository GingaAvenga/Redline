// Finds each series' race purse so that fully building its garage takes a target number of races.
// Races (not hours) are the target because players choose their sim speed.
// Usage: node tools/calibrate.mjs tier [tier ...]   (prints suggested purses; edit js/data.js to apply)
import { TIER } from '../js/data.js';
import { career } from './progression.mjs';

export const TARGET_RACES = [30, 35, 40, 45, 50]; // by series depth: Kart Club 30 ... Hypercar 50
const nice = x => { const p = 10 ** Math.max(0, Math.floor(Math.log10(x)) - 1); return Math.round(x / p) * p; };
for (const id of process.argv.slice(2)) {
  const t = TIER[id], target = TARGET_RACES[t.depth];
  let r = career(id);
  for (let it = 0; it < 2 && Math.abs(r.races / target - 1) > .1; it++) { t.purse = nice(t.purse * (r.races / target) ** 1.1); r = career(id); }
  console.log(`${id.padEnd(6)} purse ${String(t.purse).padStart(9)}  races ${r.races} (target ${target})  ${r.hours.toFixed(1)}h at 1×  fame ${r.fame} (next series needs ${Object.values(TIER).filter(x => x.parent === id).map(x => x.unlock).join('/') || '—'})  wins ${r.wins}`);
}
