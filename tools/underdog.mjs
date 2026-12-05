// How results scale with garage completion: win / podium / top-6 / DNF odds, safety cars and
// retirements per race. Usage: node tools/underdog.mjs [races=40] [tier ...]
import { TIER } from '../js/data.js';
import { runRace, seeded, levelsAt } from './harness.mjs';

const args = process.argv.slice(2), N = /^\d+$/.test(args[0] || '') ? +args.shift() : 40;
const tiers = args.length ? args : ['kart', 'f2', 'cup'];
const rng = seeded(5);
for (const tid of tiers) for (const f of [0, .5, .75, 1]) {
  const t = TIER[tid];
  let w = 0, pod = 0, top6 = 0, dnf = 0, sum = 0, sc = 0, dnfs = 0, fin = 0;
  for (let k = 0; k < N; k++) {
    const { me, pos } = runRace(tid, t.tracks[k % t.tracks.length], { lv: levelsAt(tid, f), rng, onEvent: e => { if (e.type === 'sc') sc++; if (e.type === 'dnf') dnfs++; } });
    if (me.out) { dnf++; continue; }
    fin++; sum += pos; if (pos === 1) w++; if (pos <= 3) pod++; if (pos <= 6) top6++;
  }
  const pct = x => (x / N * 100).toFixed(0).padStart(3) + '%';
  console.log(`${tid.padEnd(5)} garage ${String(f * 100).padStart(3)}%  win ${pct(w)}  podium ${pct(pod)}  top-6 ${pct(top6)}  own DNF ${pct(dnf)}  avg finish ${(sum / Math.max(1, fin)).toFixed(1)}  safety cars/race ${(sc / N).toFixed(2)}  DNFs/race ${(dnfs / N).toFixed(2)}`);
}
