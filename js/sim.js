// Race simulation. Pure logic: no DOM, no drawing. Positions are in laps (p), time in game seconds.

export const MODES = {
  conserve: { pace: .96, wear: .65, risk: .6 },
  normal:   { pace: 1,   wear: 1,   risk: 1 },
  push:     { pace: 1.03, wear: 1.7, risk: 1.9 },
};
// pace lost to tire wear: gentle at first, then a drop-off past 65% wear
export const tireLoss = w => .06 * w + .75 * Math.max(0, w - .65) ** 2;

const STRATS = [
  { k: 'zero', thr: 2, mode: 'conserve' },
  { k: 'one', thr: .6, mode: 'normal' },
  { k: 'one', thr: .7, mode: 'normal' },
  { k: 'aggr', thr: .45, mode: 'push' },
];

export const raceLaps = (tier, track) => Math.max(3, Math.round(tier.dur / track.base));

function mkCar(o, me, id) {
  return { id, me, name: o.name, num: o.num, c1: o.c1, c2: o.c2, team: o.team, r: 1, p: 0, wear: 0, mode: 'normal', baseMode: 'normal',
    pitT: 0, pitDur: 0, pitReq: false, stops: 0, damage: 0, spinT: 0, spinDur: 0, cool: 0, done: false, laps: 0, finT: 0,
    lapStart: 0, lastLap: null, best: null, thr: .65, auto: false, stop: 3, wearMul: 1, safe: 1, strat: 'one', lane: 0 };
}

export function newRace(tier, track, player, ai, rng) {
  const laps = raceLaps(tier, track);
  const R = { tier: tier.id, track: track.id, laps, base: track.base, pits: tier.pits, wearLap: tier.wear * track.wear / laps,
    pitLane: track.pit, crash: track.crash, t: 0, state: 'grid', leaderDone: false, order: [], cars: [mkCar(player, true, 0)] };
  ai.forEach((a, i) => {
    const c = mkCar(a, false, i + 1), s = STRATS[Math.floor(rng() * STRATS.length)];
    c.r = .95 + rng() * .1;
    c.strat = s.k; c.thr = tier.pits ? s.thr + (rng() - .5) * .1 : 2;
    c.baseMode = c.mode = tier.pits ? s.mode : 'normal';
    c.stop = 2.4 + rng() * 1.2; c.wearMul = .9 + rng() * .2;
    R.cars.push(c);
  });
  return R;
}

// Grid order from a quick qualifying run: pace plus a little luck. Call once the player's pace is set.
export function grid(R, rng) {
  R.cars.map(c => ({ c, k: c.r * (1 + (rng() - .5) * .06) })).sort((a, b) => b.k - a.k)
    .forEach(({ c }, i) => { c.p = -(i + 1) * .25 / R.base; c.lane = i % 2 ? 1 : -1; c.lapStart = 0; });
}

export function step(R, dt, rng) {
  const ev = [];
  if (R.state !== 'racing') return ev;
  R.t += dt;
  for (const c of R.cars) {
    if (c.cool > 0) c.cool -= dt;
    if (c.spinT > 0) { c.spinT -= dt; continue; }
    if (c.pitT > 0) {
      c.pitT -= dt;
      if (c.pitT <= 0) { c.pitT = 0; c.wear = 0; c.damage = 0; ev.push({ type: 'pitOut', c }); }
      continue;
    }
    const m = MODES[c.done ? 'conserve' : c.mode];
    const eff = c.r * m.pace * (1 - tireLoss(c.wear)) * (1 - c.damage) * (c.done ? .6 : 1);
    const d = eff / R.base * dt, prev = c.p;
    c.p += d;
    if (!c.done && c.p > 0) c.wear = Math.min(1, c.wear + d * R.wearLap * m.wear * c.wearMul);
    if (Math.floor(c.p) > Math.floor(prev)) cross(R, c, ev);
  }
  if (R.state === 'racing') incidents(R, dt, rng, ev);
  return ev;
}

function cross(R, c, ev) {
  const L = Math.floor(c.p);
  if (L >= 1) {
    const lt = R.t - c.lapStart;
    c.lastLap = lt; if (c.best == null || lt < c.best) c.best = lt;
    if (!c.done) ev.push({ type: 'lap', c, lt });
  }
  c.lapStart = R.t;
  if (c.done || L < 1) return;
  c.laps = L;
  if (L >= R.laps || R.leaderDone) {
    c.done = true; c.finT = R.t; c.pitReq = false;
    R.order.push(c);
    R.order.sort((a, b) => b.laps - a.laps || a.finT - b.finT);
    if (!R.leaderDone) { R.leaderDone = true; ev.push({ type: 'flag', c }); }
    ev.push({ type: 'finish', c });
    if (R.order.length === R.cars.length) { R.state = 'done'; ev.push({ type: 'end' }); }
    return;
  }
  const left = R.laps - L;
  if (!c.me) {
    if (left <= 2 && c.wear < .8) c.mode = 'push';
    else if (c.strat === 'zero') c.mode = c.wear + left * R.wearLap * .65 > 1.05 ? 'conserve' : 'normal';
    else c.mode = c.baseMode;
  }
  if (!R.pits || left < 2) return;
  const want = c.me
    ? c.pitReq || (c.auto && c.wear >= c.thr)
    : (c.wear >= c.thr && c.wear + left * R.wearLap > .85) || c.damage > .04;
  if (want) {
    c.pitReq = false; c.pitDur = c.pitT = R.pitLane + c.stop; c.stops++;
    c.p = L + 1e-6;
    ev.push({ type: 'pitIn', c });
  }
}

function incidents(R, dt, rng, ev) {
  const run = R.cars.filter(c => !c.done && c.pitT <= 0 && c.spinT <= 0).sort((a, b) => b.p - a.p);
  for (let i = 0; i < run.length - 1; i++) {
    const a = run[i], b = run[i + 1];
    if (a.cool > 0 || b.cool > 0 || (a.p - b.p) * R.base > .3) continue;
    const risk = Math.max(MODES[a.mode].risk, MODES[b.mode].risk) * a.safe * b.safe;
    if (rng() < .0022 * R.crash * risk * dt) {
      const sev = rng();
      b.spinT = b.spinDur = (1.2 + sev * 2.6) * Math.sqrt(b.safe);
      b.damage = Math.min(.12, b.damage + sev * .05);
      a.spinT = a.spinDur = .3 + rng() * .9;
      a.damage = Math.min(.12, a.damage + rng() * .02);
      a.cool = b.cool = 6;
      ev.push({ type: 'contact', a, b, sev });
    }
  }
  for (const c of run) {
    if (c.cool > 0 || c.spinT > 0) continue;
    const risk = MODES[c.mode].risk * c.safe * (c.wear > .85 ? 4 : 1);
    if (rng() < .0005 * R.crash * risk * dt) {
      c.spinT = c.spinDur = 1 + rng() * 2; c.damage = Math.min(.12, c.damage + rng() * .02); c.cool = 6;
      ev.push({ type: 'spin', c });
    }
  }
}

export function standings(R) {
  return [...R.order, ...R.cars.filter(c => !c.done).sort((a, b) => b.p - a.p)];
}
