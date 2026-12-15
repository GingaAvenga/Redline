// Calibrates each series' AI field strength (tier.field) so a half-built garage finishes about P6
// on average, and checks P1-to-last field spread to catch blown-out grids.
// Usage: node tools/calibrate-field.mjs [races=20] [--check] tier [tier ...]
import { TIER } from '../js/data.js';
import { standings } from '../js/sim.js';
import { runRace, seeded, levelsAt } from './harness.mjs';

const rawArgs = process.argv.slice(2);
const checkOnly = rawArgs.includes('--check');
const args = rawArgs.filter(a => a !== '--check');
const N = /^\d+$/.test(args[0]) ? +args.shift() : 20, TARGET = 6;
const median = arr => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

function evalField(tid, frac = .5, races = N) {
  const t = TIER[tid], rng = seeded(31);
  let sum = 0, n = 0;
  const cleanPcts = [], raceGaps = [], raceGapPcts = [];
  for (let k = 0; k < races; k++) {
    const lastLapT = new Map(), bestLap = new Map(), finT = new Map(), dirtyLap = new Set(), hadInc = new Set();
    let scRace = false;
    const { R, me, pos } = runRace(tid, t.tracks[k % t.tracks.length], {
      lv: levelsAt(tid, frac), rng,
      onEvent: (e, r) => {
        if (e.type === 'sc') { scRace = true; return; }
        if (e.type === 'contact') { if (e.a) { dirtyLap.add(e.a); hadInc.add(e.a); } if (e.b) { dirtyLap.add(e.b); hadInc.add(e.b); } return; }
        if (!e.c) return;
        if (e.type === 'spin' || e.type === 'wall' || e.type === 'pitIn' || e.type === 'pitOut') {
          dirtyLap.add(e.c);
          if (e.type !== 'pitIn' && e.type !== 'pitOut') hadInc.add(e.c);
          return;
        }
        if (e.type !== 'lap') return;
        const prev = lastLapT.get(e.c) ?? 0;
        const dt = r.t - prev;
        lastLapT.set(e.c, r.t);
        const dmg = Math.max(e.c.damage || 0, e.c.frontAeroLoss || 0, e.c.rearAeroLoss || 0, e.c.latGripPen || 0);
        if (prev > 0 && dt > 0 && !dirtyLap.has(e.c) && dmg < 0.12 && r.sc <= 0) {
          bestLap.set(e.c, Math.min(bestLap.get(e.c) ?? Infinity, dt));
        }
        dirtyLap.delete(e.c);
        if (e.c.done && !finT.has(e.c)) finT.set(e.c, r.t);
      },
    });
    if (!me.out) { sum += pos; n++; }
    const runners = standings(R).filter(c => !c.out);
    if (runners.length >= 2) {
      const p1 = runners[0], pLast = runners[runners.length - 1];
      const laps = [...bestLap.entries()].filter(([c]) => !c.out).map(([, v]) => v);
      const refLap = laps.length ? Math.min(...laps) : (R.t / Math.max(1, R.laps));
      if (laps.length >= 2) {
        const fast = Math.min(...laps), slow = Math.max(...laps);
        cleanPcts.push(((slow - fast) / fast) * 100);
      }
      const cleanRunners = runners.filter(c => !hadInc.has(c) && Math.max(c.damage || 0, c.frontAeroLoss || 0, c.rearAeroLoss || 0, c.latGripPen || 0) < 0.12);
      const c1 = cleanRunners[0] || p1, cLast = cleanRunners[cleanRunners.length - 1] || pLast;
      const gap = (finT.has(c1) && finT.has(cLast)) ? (finT.get(cLast) - finT.get(c1)) : Math.max(0, (c1.p - cLast.p) * refLap);
      if (!scRace && cleanRunners.length >= 2) {
        raceGaps.push(gap);
        raceGapPcts.push((gap / Math.max(1, R.laps * refLap)) * 100);
      }
    }
  }
  return {
    avgPos: sum / Math.max(1, n),
    cleanPct: median(cleanPcts),
    raceGap: median(raceGaps),
    raceGapPct: median(raceGapPcts),
  };
}

for (const tid of args) {
  const t = TIER[tid];
  let lo = .9, hi = 1.2, f = t.field || 1, res = evalField(tid, .5);
  if (!checkOnly) {
    for (let it = 0; it < 4 && Math.abs(res.avgPos - TARGET) > .35; it++) {
      if (res.avgPos < TARGET) lo = f; else hi = f;          // finishing too high: strengthen the field
      f = t.field = +((lo + hi) / 2).toFixed(3);
      res = evalField(tid, .5);
    }
  }
  const maxRes = evalField(tid, 1, Math.min(N, 6));
  const maxCleanLimit = t.depth <= 1 ? 5.5 : 6.5;
  const maxRaceLimit = t.depth <= 1 ? 9.5 : 11.0;
  const blown = maxRes.cleanPct > maxCleanLimit || maxRes.raceGapPct > maxRaceLimit;
  const tag = blown ? `BLOWN-OUT (limit ${maxCleanLimit}%/lap clean, ${maxRaceLimit}%/lap race)` : 'OK';
  console.log(
    `${tid.padEnd(6)} field ${String(t.field || 1).padEnd(5)}  half-garage P${res.avgPos.toFixed(1)}  ` +
    `max-garage P1-last: clean ${maxRes.cleanPct.toFixed(2)}%/lap  race ${maxRes.raceGap.toFixed(1)}s (${maxRes.raceGapPct.toFixed(2)}%/lap)  [${tag}]`
  );
  if (blown) process.exitCode = 1;
}
