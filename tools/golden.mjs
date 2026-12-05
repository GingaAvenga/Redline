// Golden-run fingerprint: a few fixed-seed races reduced to one hash of final positions, speeds
// and standings. A pure refactor must not change it. Usage:
//   node tools/golden.mjs            print the fingerprint
//   node tools/golden.mjs --record   save it to tools/golden.txt
//   node tools/golden.mjs --verify   exit 1 if it differs from tools/golden.txt
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runRace, seeded, levelsAt } from './harness.mjs';

const CASES = [['kart', 'newcastle', .5, 3], ['f2', 'monaco', 1, 11], ['cup', 'bristol', .25, 5]];
const parts = [];
for (const [tier, track, f, seed] of CASES) {
  const ev = [];
  const { R } = runRace(tier, track, { lv: levelsAt(tier, f), rng: seeded(seed), onEvent: e => ev.push(e.type) });
  parts.push(tier, R.t.toFixed(6), ...R.cars.map(c => [c.id, c.p.toFixed(6), c.d.toFixed(5), c.v.toFixed(5), c.stops, c.out ? c.why : '', c.wear.toFixed(5)].join(':')), ev.join(','));
}
const hash = createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
const file = new URL('./golden.txt', import.meta.url);
if (process.argv.includes('--record')) { writeFileSync(file, hash + '\n'); console.log('recorded', hash); }
else if (process.argv.includes('--verify')) {
  const want = readFileSync(file, 'utf8').trim();
  if (want !== hash) { console.error(`golden: MISMATCH (expected ${want}, got ${hash})`); process.exit(1); }
  console.log('golden: match', hash);
} else console.log(hash);
