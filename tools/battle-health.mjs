// Run at 1x with 100 ms samples. A pair must swap by a full car length
// each way. Reset on service, spin, recovery or neutralization.
import assert from 'node:assert/strict';
import { runRace, levelsAt, seeded } from './harness.mjs';
import { createDirector, directShot } from '../js/director.js';
import { holdingPost, tracksideShot } from '../js/trackside.js';

const cases = ['monza', 'spa', 'monaco', 'silverstone'].flatMap(track =>
  [9, 10, 11].map(seed => ['gp', track, seed]));
function active(c) {
  return !c.out && !c.done && c.pitState === 'none' && c.spinT <= 0 && c.recState === 'NORMAL';
}
const rows = [];
for (const [tier, track, seed] of cases) {
  if (process.argv[2] && process.argv[2] !== track) continue;
  const tv = createDirector(), pairs = new Map(), plans = new Set(), cuttingBack = new Set();
  let lastT = 0, post = null;
  const row = { tier, track, seed, greenSec: 0, cautionSec: 0, closeSec: 0, passes: 0, later: 0, repasses: 0, onTV: 0, setup: 0,
    feint: 0, link: 0, attack: 0, exit: 0, covers: 0, cutbacks: 0, landings: 0, spins: 0, dnfs: 0 };
  const { R } = runRace(tier, track, {
    rng: seeded(seed), lv: levelsAt(tier, 0.5),
    onEvent(e) {
      if (e.type === 'landing') row.landings++;
      if (e.type === 'spin') row.spins++;
      if (e.type === 'dnf') row.dnfs++;
    },
    onStep(r) {
      const id = directShot(tv, r, .1, holdingPost(post, r.t));
      post = tracksideShot(post, r, r.cars[id]);
      const dt = r.t - lastT;
      lastT = r.t;
      if (r.sc || r.vsc) {
        row.cautionSec += dt;
        pairs.clear();
        cuttingBack.clear();
        return;
      }
      row.greenSec += dt;
      let close = false;
      for (const a of r.cars) {
        if (active(a) && a.intent === 'SWITCHBACK' && a.sbPhase === 2) {
          if (!cuttingBack.has(a)) row.cutbacks++;
          cuttingBack.add(a);
        } else cuttingBack.delete(a);
        if (a.battlePlan && !plans.has(a.battlePlan)) {
          plans.add(a.battlePlan);
          row[a.battlePlan.kind]++;
        }
        for (const b of r.cars) {
          if (a.id >= b.id) continue;
          const key = a.id * r.cars.length + b.id;
          if (!active(a) || !active(b)) { pairs.delete(key); continue; }
          if (!pairs.has(key)) pairs.set(key, { order: 0, focus: 0, last: -Infinity });
          const pair = pairs.get(key);
          pair.focus = tv.focusIds.includes(a.id) && tv.focusIds.includes(b.id) ? pair.focus + 1 : 0;
          const gap = (a.p - b.p) * r.G.L;
          if (Math.max(a.p, b.p) >= 1 && Math.abs(gap) < r.L * 3) close = true;
          if (Math.abs(gap) < r.L) continue;
          const order = Math.sign(gap);
          if (pair.order === -order) {
            row.passes++;
            if (Math.max(a.p, b.p) >= 1) row.later++;
            if (pair.focus) row.onTV++;
            if (pair.focus >= 41) row.setup++;
            if (r.t - pair.last <= 20) row.repasses++;
            pair.last = r.t;
          }
          pair.order = order;
        }
      }
      if (close) row.closeSec += dt;
    },
  });
  for (const key of ['greenSec', 'cautionSec', 'closeSec']) row[key] = Math.round(row[key]);
  assert.equal(R.state, 'done', tier + ' ' + track + ' ' + seed);
  assert.equal(row.feint + row.link + row.attack + row.exit, plans.size);
  for (const plan of plans) if (plan.kind === 'feint' && plan.covered) row.covers++;
  rows.push(row);
  console.log(JSON.stringify(row));
}
assert.ok(rows.length, 'No matching circuit');
const totals = { track: 'Total' };
for (const key of Object.keys(rows[0]).slice(3)) totals[key] = rows.reduce((sum, row) => sum + row[key], 0);
console.log(JSON.stringify(totals));
