// Physics smoke test across series: finishing position for rookie / half / fully built garages,
// lap time against the series target, incidents, and "stacked" frames where two running cars sit
// almost on top of each other (collision handling failed). Exit code 1 if any frames stack.
// Usage: node tools/physics.mjs [races=12]
import { TIER } from '../js/data.js';
import { lapTime } from '../js/sim.js';
import { TRACKS } from '../js/tracks.js';
import { runRace, seeded, levelsAt } from './harness.mjs';

const N = +(process.argv[2] || 12), rng = seeded(7);
const CASES = [['kart', 'newcastle'], ['f2', 'spa'], ['gp', 'monza'], ['cup', 'talladega'], ['indy', 'longbeach'], ['lmp2', 'lemans'], ['gt3', 'sebring'], ['f2', 'monaco']];
let stackedTotal = 0;
for (const [tid, trk] of CASES) for (const [name, f] of [['rookie', 0], ['half', .5], ['max', 1]]) {
  let pos = 0, inc = 0, mine = 0, laps = 0, lapSum = 0, stacked = 0, ms = 0;
  for (let k = 0; k < N; k++) {
    const t0 = Date.now();
    const r = runRace(tid, trk, { lv: levelsAt(tid, f), rng, onEvent: (e, R) => {
      if (e.type === 'contact' || e.type === 'spin') { inc++; if (e.c?.me || e.a?.me || e.b?.me) mine++; }
      if (e.type === 'lap' && e.c.me && e.c.laps > 1 && e.c.stops === 0) { lapSum += e.lt; laps++; }
      if (e.type === 'lap' && e.c.me) {
        const live = R.cars.filter(c => c.pitState === 'none' && !c.ghost && !c.out);
        for (let a = 0; a < live.length; a++) for (let b = a + 1; b < live.length; b++)
          if (Math.hypot(live[a].x - live[b].x, live[a].y - live[b].y) < R.W * .5) stacked++;
      }
    } });
    ms += Date.now() - t0; pos += r.pos;
  }
  stackedTotal += stacked;
  const target = lapTime(TIER[tid], TRACKS[trk]);
  console.log(`${tid.padEnd(5)} ${trk.padEnd(10)} ${name.padEnd(6)} avg P${(pos / N).toFixed(1).padStart(4)}  lap ${(lapSum / Math.max(1, laps)).toFixed(1)}s (target ${target.toFixed(1)}s)  incidents/race ${(inc / N).toFixed(1)} (yours ${(mine / N).toFixed(2)})  stacked ${stacked}  ${(ms / N / 1000).toFixed(1)}s/race`);
}
if (stackedTotal) { console.error(`physics: ${stackedTotal} stacked-car samples`); process.exitCode = 1; }
