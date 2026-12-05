// Calibrates each series' AI field strength (tier.field) so a half-built garage finishes about P6
// on average: the same rookie-to-champion climb in every series. Prints suggested values.
// Usage: node tools/calibrate-field.mjs [races=20] tier [tier ...]
import { TIER } from '../js/data.js';
import { runRace, seeded, levelsAt } from './harness.mjs';

const args = process.argv.slice(2), N = /^\d+$/.test(args[0]) ? +args.shift() : 20, TARGET = 6;
function avgFinish(tid) {
  const t = TIER[tid], rng = seeded(31); let sum = 0, n = 0;
  for (let k = 0; k < N; k++) { const { me, pos } = runRace(tid, t.tracks[k % t.tracks.length], { lv: levelsAt(tid, .5), rng }); if (!me.out) { sum += pos; n++; } }
  return sum / Math.max(1, n);
}
for (const tid of args) {
  const t = TIER[tid];
  let lo = .9, hi = 1.2, f = t.field || 1, got = avgFinish(tid);
  for (let it = 0; it < 4 && Math.abs(got - TARGET) > .35; it++) {
    if (got < TARGET) lo = f; else hi = f;          // finishing too high: strengthen the field
    f = t.field = +((lo + hi) / 2).toFixed(3);
    got = avgFinish(tid);
  }
  console.log(`${tid.padEnd(6)} field ${t.field || 1}  half-garage avg finish P${got.toFixed(1)}`);
}
