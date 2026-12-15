import { runRace, seeded, levelsAt } from './harness.mjs';

// Count a pass only when the pair reverses order by a car length under green.
const cases = [
  ['cup', 'bristol', .25, 5], ['f2', 'monaco', 1, 11], ['gt3', 'spa', .5, 7],
  ['kart', 'newcastle', .5, 3], ['f2', 'monza', .5, 9],
];
for (const [tier, track, f, seed] of cases) {
  const order = new Map(), laps = [], green = [];
  let passes = 0, hits = 0, spins = 0, last = -1, lastYellow = -1, yellow = 0;
  const { R } = runRace(tier, track, {
    rng: seeded(seed), lv: levelsAt(tier, f),
    onEvent(e, r) {
      if (e.type === 'spin') spins++;
      if (e.type === 'lap') {
        laps.push(e.lt);
        if (!r.sc && !r.vsc && r.t - e.lt > lastYellow) green.push(e.lt);
      }
      if ((e.type === 'contact' && e.sev > .35) || (e.type === 'wall' && e.imp > .35)) hits++;
    },
    onStep(r) {
      if (r.sc || r.vsc) { order.clear(); lastYellow = r.t; yellow += .1; return; }
      if (r.t - last < .25) return;
      last = r.t;
      const active = c => !c.out && !c.done && c.pitState === 'none' && c.spinT <= 0 && c.recState === 'NORMAL';
      for (const [i, a] of r.cars.entries()) for (let j = 0; j < i; j++) {
        const b = r.cars[j], key = i * r.cars.length + j;
        if (!active(a) || !active(b)) { order.delete(key); continue; }
        const d = (a.p - b.p) * r.G.L;
        if (Math.abs(d) < r.L) continue;
        if (order.get(key) === -Math.sign(d)) passes++;
        order.set(key, Math.sign(d));
      }
    },
  });
  function median(values) {
    values.sort((a, b) => a - b);
    const mid = values.length >> 1;
    return ((values[mid] + values[(values.length - 1) >> 1]) / 2).toFixed(2);
  }
  console.log(tier, track, R.state, 'median lap', median(laps), 'green', median(green),
    'spins', spins, 'yellow seconds', Math.round(yellow), 'passes', passes, 'hits', hits,
    'finish', R.order.length, '/', R.cars.length, 'SC', R.scUsed);
  if (R.state !== 'done') process.exitCode = 1;
}
