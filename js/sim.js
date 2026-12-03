// Race simulation: pure logic, no DOM. Every car has a race distance p (laps), a lateral offset d
// from the centreline, and a speed v (layout units per second). Cars follow the racing line,
// brake for corners, slipstream, and treat each other as solid: they cannot drive through
// another car, they leave room when alongside, and they back out when squeezed.
import { geo, lineAt, idx } from './geometry.js';
import { CAR, CAR_SCALE } from './data.js';

export const MODES = {
  conserve: { pace: .96, wear: .65, risk: .6 },
  normal:   { pace: 1,   wear: 1,   risk: 1 },
  push:     { pace: 1.03, wear: 1.7, risk: 1.9 },
};
export const tireLoss = w => .06 * w + .75 * Math.max(0, w - .65) ** 2;
export const raceLaps = (tier, track) => Math.max(3, Math.round(tier.dur / track.base));

const STRATS = [
  { k: 'zero', thr: 2, mode: 'normal' },   // stretch it: conserve only when the tires won't last
  { k: 'one', thr: .58, mode: 'normal' },
  { k: 'one', thr: .64, mode: 'normal' },
  { k: 'one', thr: .7, mode: 'normal' },
];
const gauss = rng => { let u = 0; for (let i = 0; i < 6; i++) u += rng(); return (u - 3) / Math.sqrt(.5); };

function mkCar(o, me, id, st) {
  return { id, me, name: o.name, num: o.num, c1: o.c1, c2: o.c2, team: o.team, st,
    p: 0, s: 0, d: 0, v: 0, vFree: 0, tgt: 0, think: 0, back: 0, ballast: 1, ahead: null, aheadGap: 1e9, threat: false,
    wear: 0, mode: 'normal', baseMode: 'normal', thr: .65, auto: false, strat: 'one', tires: 4, twoStop: false,
    pitT: 0, pitDur: 0, pitReq: false, stops: 0, damage: 0, spinT: 0, spinDur: 0, cool: 0,
    done: false, ghost: false, laps: 0, finT: 0, lapStart: 0, lastLap: null, best: null,
    noise: 1, form: 1, out: false, why: '', fuel: Infinity, energy: 1, p2p: 0, drsOn: false, omOn: false, boost: '' };
}

// player: {name,num,c1,c2,team, st, mode, auto, thr, tires, ballast}; ai: [{name,num,c1,c2,team, st}]
export function newRace(tier, track, player, ai, rng) {
  const G = geo(track), laps = raceLaps(tier, track), dim = CAR[tier.car] || { l: 1, w: .45 };
  const L = 2 * G.hw * dim.l * CAR_SCALE, W = L * dim.w, feat = tier.feat || {};
  const R = { tier: tier.id, track: track.id, G, L, W, feat, oval: track.type === 'oval', draft: track.draft || (track.type === 'oval' ? 1.3 : 1),
    laps, base: track.base, k: G.T / track.base, pits: tier.pits, wearLap: tier.wear * track.wear / laps, pitLane: track.pit, crash: track.crash,
    stint: feat.fuel ? Math.max(2, laps * .42) : Infinity, t: 0, state: 'grid', leaderDone: false, order: [], cars: [],
    sc: 0, scName: track.type === 'oval' ? 'Caution' : 'Safety car', scProb: feat.draft ? .95 : track.type === 'oval' ? .85 : .8, scUsed: 0,
    dirty: track.type === 'oval' ? .015 : track.type === 'kart' ? .03 : .05 };
  const pc = mkCar(player, true, 0, player.st);
  Object.assign(pc, { mode: player.mode || 'normal', auto: !!player.auto, thr: player.thr ?? .65, tires: player.tires || 4, ballast: player.ballast || 1 });
  R.cars.push(pc);
  ai.forEach((a, i) => {
    const c = mkCar(a, false, i + 1, a.st), s = STRATS[Math.floor(rng() * STRATS.length)];
    c.strat = s.k; c.thr = tier.pits ? s.thr + (rng() - .5) * .1 : 2;
    c.baseMode = c.mode = tier.pits && !feat.fuel ? s.mode : 'normal';
    R.cars.push(c);
  });
  for (const c of R.cars) { c.fuel = R.stint * c.st.fuel; c.energy = c.st.ers; c.p2p = feat.p2p && !R.oval ? c.st.p2p : 0; c.form = 1 + gauss(rng) * (.026 + c.st.noise * .5);
    const day = rng(); if (day < .1) c.form *= .965; else if (day > .93) c.form *= 1.025; } // off weekends and hero weekends
  return R;
}

// Grid from a short qualifying run: pace plus a little luck. Two columns, staggered.
export function grid(R, rng) {
  const q = c => c.st.pace * c.form * (.5 * c.st.grip + .5 * c.st.top) * c.ballast * (1 + gauss(rng) * .02);
  R.cars.map(c => ({ c, k: q(c) })).sort((a, b) => b.k - a.k).forEach(({ c }, i) => {
    c.p = -(1.4 + i * 1.9) * R.L / R.G.L; c.s = (((c.p % 1) + 1) % 1) * R.G.L; c.d = (i % 2 ? 1 : -1) * R.G.hw * .42; c.tgt = c.d; c.v = 0; c.lapStart = 0;
  });
}

const gapOf = (R, a, b) => { let dp = a.p - b.p; dp -= Math.round(dp); return dp * R.G.L; }; // >0: a is physically ahead of b
const onTrack = c => c.pitT <= 0 && !c.ghost && !c.out;

export function step(R, dt, rng) {
  const ev = [];
  if (R.state !== 'racing') return ev;
  let rem = dt;
  while (rem > 1e-9 && R.state === 'racing') { const h = Math.min(.025, rem); rem -= h; sub(R, h, rng, ev); }
  return ev;
}

function sub(R, h, rng, ev) {
  const G = R.G, lim = G.hw - R.W * .55;
  R.t += h;
  const act = R.cars.filter(onTrack);
  if (R.sc > 0) scTick(R, act, h, ev);
  for (const c of act) c.s = (((c.p % 1) + 1) % 1) * G.L;

  for (const c of R.cars) {
    if (c.cool > 0) c.cool -= h;
    if (c.out) continue;
    if (c.pitT > 0) { pitTick(R, c, h, act, ev); continue; }
    if (c.ghost) { c.p += c.v * h / G.L; c.s = (((c.p % 1) + 1) % 1) * G.L; c.d += (c.tgt - c.d) * Math.min(1, h * 2); continue; }
    if (c.spinT > 0) c.spinT -= h;
    if ((c.think -= h) <= 0) { c.think = .1 + rng() * .06; think(R, c, act, rng, lim); }

    // target speed: corner profile × car pace × tires × line penalty × boosts
    const i = idx(G, c.s), cn = G.cn[i], m = MODES[c.mode];
    let f = c.st.pace * c.form * c.noise * m.pace * (1 - tireLoss(c.wear)) * (1 - c.damage) * ((1 - cn) * c.st.top + cn * c.st.grip) * c.ballast;
    f *= 1 - .35 * cn * Math.min(1, Math.abs(c.d - lineAt(G, c.s)) / G.hw);
    let b = 0; c.boost = '';
    const A = c.ahead;
    if (A && onTrack(A)) {
      const g = gapOf(R, A, c);
      // dirty air: following closely through corners costs grip, so a faster car can't just drive past
      if (g > 0 && g < R.L * 4 && cn > .2 && Math.abs(A.d - c.d) < R.W * 1.5) f *= 1 - R.dirty * cn * (1 - g / (R.L * 4));
      if (g > 0 && g < R.L * 5 && cn < .15 && Math.abs(A.d - c.d) < R.W * 1.2) { b += .025 * R.draft * c.st.draft * (1 - g / (R.L * 5)); if (R.feat.draft) c.boost = 'DRAFT'; }
    }
    if (R.feat.drs && c.drsOn && cn < .06) { b += c.st.drs; c.boost = 'DRS'; }
    if (R.feat.om) {
      if (c.omOn && cn < .1 && c.energy > 0) { b += c.st.om; c.energy = Math.max(0, c.energy - h * .12); c.boost = 'OT'; }
      else if (cn > .25) c.energy = Math.min(c.st.ers, c.energy + h * .05 * c.st.ers);
    }
    if (c.p2p > 0 && cn < .1 && A && (c.aheadGap / Math.max(c.v, 1e-6) < 1 || c.threat)) { b += .05; c.p2p = Math.max(0, c.p2p - h); c.boost = 'P2P'; }
    if (R.feat.hybrid && cn > .04 && cn < .4 && G.cn[(i + 3) % G.N] < cn) { b += c.st.hybrid; c.boost = c.boost || 'HYB'; }
    if (R.sc > 0) { b = 0; c.boost = ''; }
    let vd = G.v[i] * R.k * f * (1 + b);
    c.vFree = vd;
    if (R.sc > 0) {
      // the leader is held behind the safety car; everyone else closes up at racing speed and queues
      if (c === R.scLead) vd = Math.min(vd, R.k * .5);
      else { const q = c.scAhead; if (q) vd = Math.min(vd, Math.max(0, q.v + (gapOf(R, q, c) - R.L * 2) * 1.5)); }
    }
    if (c.spinT > 0) vd = 0;
    if (c.back > 0) { c.back -= h; vd *= .9; }
    // hitbox: never drive into the car directly ahead
    let bg = 1e9, blk = null;
    for (const o of act) if (o !== c) { const g = gapOf(R, o, c); if (g > 0 && g < R.L * 4 && g < bg && Math.abs(o.d - c.d) < R.W * 1.02) { bg = g; blk = o; } }
    if (blk) vd = Math.min(vd, Math.max(0, blk.v + (bg - R.L * 1.15) * 2.5));
    const acc = R.k * .35 * c.st.launch, brk = R.k * 2.2;
    c.v += Math.max(-brk * h, Math.min(acc * h, vd - c.v));
    // move along and across the track
    const prev = c.p;
    c.p += c.v * h / G.L;
    c.s = (((c.p % 1) + 1) % 1) * G.L;
    if (!c.done && c.p > 0) c.wear = Math.min(1, c.wear + c.v * h / G.L * R.wearLap * m.wear * c.st.wear * (R.sc > 0 ? .3 : 1));
    const lat = G.hw * 1.6 * Math.max(.3, Math.min(1, c.v / R.k)) * h;
    const nd = c.d + Math.max(-lat, Math.min(lat, c.tgt - c.d));
    let ok = true;
    for (const o of act) if (o !== c && Math.abs(gapOf(R, o, c)) < R.L && Math.abs(o.d - nd) < R.W * 1.02 && Math.abs(o.d - nd) < Math.abs(o.d - c.d)) { ok = false; break; }
    if (ok) c.d = nd;
    if (Math.floor(c.p) > Math.floor(prev)) cross(R, c, ev, rng);
  }
  const live = R.cars.filter(onTrack);
  resolve(R, live, rng, ev);
  if (R.sc <= 0) incidents(R, live, h, rng, ev);
}

// Decide where on the track to be: racing line, a passing lane, or making room.
function think(R, c, act, rng, lim) {
  const G = R.G;
  if (c.spinT > 0) { c.tgt = Math.sign(c.d || 1) * lim; return; }
  const look = c.s + R.L * 3;
  let tgt = lineAt(G, look);
  let A = null, ag = 1e9, lapper = false; c.threat = false;
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    if (g > 0 && g < R.L * 6 && g < ag && Math.abs(o.d - c.d) < R.W * 2) { A = o; ag = g; }
    if (g < 0 && g > -R.L * 4) { if (o.p > c.p + .5) lapper = true; if (-g < R.L * 2.5 && o.p < c.p + .5) c.threat = true; }
  }
  c.ahead = A; c.aheadGap = ag;
  if (lapper && R.sc <= 0) tgt = (lineAt(G, look) > 0 ? -1 : 1) * lim * .9; // blue flag: move off the line
  else if (R.sc > 0) { /* no overtaking under the safety car */ }
  else if (A && (c.vFree > A.v * 1.004 || ag < R.L * 1.4 || A.spinT > 0) && (A.spinT > 0 || rng() < .35 + c.st.craft * .6)) {
    // pick a side: the inside of the next corner, else the side we're already leaning to
    let apex = 0, best = .2;
    for (let k = 1; k <= 8; k++) { const s = c.s + R.L * k, j = idx(G, s); if (G.cn[j] > best) { best = G.cn[j]; apex = lineAt(G, s); } }
    const opts = [A.d + R.W * 1.25, A.d - R.W * 1.25].filter(x => Math.abs(x) <= lim);
    if (opts.length) {
      const goal = apex ? Math.sign(apex) * lim : c.d;
      tgt = opts.sort((x, y) => Math.abs(x - goal) - Math.abs(y - goal))[0];
    }
  }
  // leave a car's width to anyone alongside; if there's no room left, back out
  let lo = -lim, hi = lim, beside = false;
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    if (Math.abs(g) >= R.L * .97) continue;
    if (g > 0) beside = true;
    if (o.d >= c.d) hi = Math.min(hi, o.d - R.W * 1.12); else lo = Math.max(lo, o.d + R.W * 1.12);
  }
  if (lo > hi) { c.tgt = c.d; c.back = .5; return; }
  // squeezed on the outside into a corner while not ahead: lift and tuck in behind
  if ((tgt < lo || tgt > hi) && beside && G.cn[idx(G, c.s + R.L * 2)] > .3 && rng() > c.st.craft) c.back = .4;
  c.tgt = Math.max(lo, Math.min(hi, tgt));
}

// Hard constraint: overlapping cars are pushed apart; a fast closing speed means contact.
function resolve(R, act, rng, ev) {
  const lim = R.G.hw - R.W * .55;
  for (let a = 0; a < act.length; a++) for (let b = a + 1; b < act.length; b++) {
    let x = act[a], y = act[b], g = gapOf(R, x, y);
    if (g < 0) { [x, y] = [y, x]; g = -g; }
    if (g >= R.L || Math.abs(x.d - y.d) >= R.W) continue;
    const lat = R.W - Math.abs(x.d - y.d), lon = R.L - g;
    if (lon / R.L < lat / R.W) {
      const closing = y.v - x.v;
      y.p -= lon / R.G.L; y.v = Math.min(y.v, x.v);
      if (closing > R.k * .08 && x.cool <= 0 && y.cool <= 0 && rng() < .35 * R.crash * MODES[y.mode].risk * y.st.safe) contact(R, x, y, rng, ev);
    } else {
      const sgn = x.d >= y.d ? 1 : -1;
      x.d = Math.max(-lim, Math.min(lim, x.d + sgn * lat / 2)); y.d = Math.max(-lim, Math.min(lim, y.d - sgn * lat / 2));
    }
  }
}

function contact(R, a, b, rng, ev) {
  const sev = rng();
  b.spinT = b.spinDur = (1.2 + sev * 2.4) * Math.sqrt(b.st.safe);
  b.damage = Math.min(.12, b.damage + sev * .05);
  a.spinT = a.spinDur = .3 + rng() * .8;
  a.damage = Math.min(.12, a.damage + rng() * .02);
  a.cool = b.cool = 6;
  ev.push({ type: 'contact', a, b, sev });
  if (sev > .78 && rng() < .55 * Math.sqrt(b.st.safe)) retire(R, b, 'Crash', rng, ev);
  else if (sev > .5) maybeCaution(R, .25, rng, ev);
}

// A car out of the race: parked off the track and classified behind every runner.
export function retire(R, c, why, rng, ev) {
  if (c.out || c.done) return;
  c.out = true; c.why = why; c.v = 0; c.boost = ''; c.pitT = 0; c.pitReq = false;
  c.d = Math.sign(c.d || 1) * R.G.hw * (1.35 + .3 * rng()); c.p -= rng() * R.L * 1.5 / R.G.L; c.s = (((c.p % 1) + 1) % 1) * R.G.L;
  ev.push({ type: 'dnf', c, why });
  maybeCaution(R, why === 'Crash' ? 1 : .35, rng, ev);
  checkEnd(R, ev);
}
// Safety car: gather the field into a queue behind the leader, then release it about a lap later.
function scTick(R, act, h, ev) {
  const G = R.G, train = act.filter(c => !c.done).sort((a, b) => b.p - a.p), lead = train[0];
  R.scT += h; R.scLead = lead || null;
  for (const c of act) { // nearest car physically ahead, whoever it is
    let best = null, bg = R.L * 10;
    for (const o of act) if (o !== c) { const g = gapOf(R, o, c); if (g > 0 && g < bg) { bg = g; best = o; } }
    c.scAhead = best;
  }
  if (!lead) return;
  if (R.scPhase === 'gather') {
    const same = train.filter(c => c.p > lead.p - 1);
    const bunched = same.every((c, i) => i === 0 || (same[i - 1].p - c.p) * G.L < R.L * 5);
    if (bunched || R.scT > R.base * 4) { R.scPhase = 'in'; R.scEnd = lead.p + .7; ev.push({ type: 'scIn' }); }
  } else if (lead.p >= R.scEnd) { R.sc = 0; R.scLead = null; ev.push({ type: 'scEnd' }); }
}
function maybeCaution(R, k, rng, ev) {
  if (R.sc > 0 || R.leaderDone || R.scUsed >= 2 || rng() > R.scProb * k) return;
  const lead = R.cars.filter(c => !c.out && !c.done).sort((a, b) => b.p - a.p)[0];
  if (!lead || R.laps - lead.p < 1.5) return;
  R.sc = 1; R.scT = 0; R.scPhase = 'gather'; R.scUsed++;
  ev.push({ type: 'sc', name: R.scName });
}
function checkEnd(R, ev) {
  if (R.state === 'racing' && R.cars.every(c => c.done || c.out)) { R.state = 'done'; ev.push({ type: 'end' }); }
}

function incidents(R, act, h, rng, ev) {
  const G = R.G;
  for (let a = 0; a < act.length; a++) for (let b = a + 1; b < act.length; b++) {
    const x = act[a], y = act[b], g = gapOf(R, x, y);
    if (Math.abs(g) > R.L * .9 || Math.abs(x.d - y.d) > R.W * 1.35 || x.cool > 0 || y.cool > 0 || x.spinT > 0 || y.spinT > 0) continue;
    let cn = G.cn[idx(G, x.s)];
    if (R.oval) cn = Math.max(cn, .3); // pack racing: three-wide at 200 mph is risky anywhere
    else if (cn < .25) continue;
    const risk = Math.max(MODES[x.mode].risk, MODES[y.mode].risk) * x.st.safe * y.st.safe;
    if (rng() < .012 * R.crash * risk * cn * h) g > 0 ? contact(R, x, y, rng, ev) : contact(R, y, x, rng, ev);
  }
  for (const c of act) {
    if (c.cool > 0 || c.spinT > 0) continue;
    const cn = G.cn[idx(G, c.s)];
    if (cn < .3) continue;
    const risk = MODES[c.mode].risk * c.st.safe * (c.wear > .85 ? 4 : 1);
    if (rng() < .0012 * R.crash * risk * cn * h) {
      c.spinT = c.spinDur = 1 + rng() * 2; c.damage = Math.min(.12, c.damage + rng() * .02); c.cool = 6;
      ev.push({ type: 'spin', c });
      maybeCaution(R, .2, rng, ev);
    }
  }
}

function cross(R, c, ev, rng) {
  const L = Math.floor(c.p);
  if (L >= 1) {
    const lt = R.t - c.lapStart;
    c.lastLap = lt; if (c.best == null || lt < c.best) c.best = lt;
    if (!c.done) ev.push({ type: 'lap', c, lt });
  }
  c.lapStart = R.t;
  if (c.done || L < 1) return;
  c.laps = L;
  c.noise = 1 + gauss(rng) * c.st.noise;
  if (!c.done && rng() < c.st.rel / R.laps) { retire(R, c, 'Mechanical', rng, ev); return; }
  if (R.feat.fuel) c.fuel -= 1;
  if (L >= R.laps || R.leaderDone) {
    c.done = true; c.ghost = true; c.finT = R.t; c.pitReq = false; c.boost = '';
    c.tgt = -Math.sign(lineAt(R.G, c.s) || 1) * R.G.hw * .7; c.v *= .6;
    R.order.push(c);
    R.order.sort((a, b) => b.laps - a.laps || a.finT - b.finT);
    if (!R.leaderDone) { R.leaderDone = true; ev.push({ type: 'flag', c }); }
    ev.push({ type: 'finish', c });
    checkEnd(R, ev);
    return;
  }
  // within a second of the car ahead at the line: DRS / Overtake Mode next lap
  const tg = c.ahead ? c.aheadGap / Math.max(c.v, 1e-6) : 99;
  c.drsOn = L >= 2 && tg < 1; c.omOn = L >= 1 && tg < 1;
  const left = R.laps - L;
  if (!c.me) {
    if (left <= 2 && c.wear < .8) c.mode = 'push';
    else if (c.strat === 'zero') c.mode = c.wear + left * R.wearLap * c.st.wear > .9 ? 'conserve' : 'normal';
    else c.mode = c.baseMode;
  }
  if (!R.pits) return;
  const fuelOut = R.feat.fuel && c.fuel < 1.15 && left >= 1;
  if (left < 2 && !fuelOut) return;
  const sc = R.sc > 0 ? .65 : 1; // stops cost far less while the field is slowed
  const want = fuelOut || (c.me
    ? c.pitReq || (c.auto && c.wear >= c.thr * sc)
    : (c.wear >= c.thr * sc && c.wear + left * R.wearLap > .85 * sc) || c.damage > .04);
  if (!want) return;
  const two = !!(R.feat.twotire && c.st.twoTire && (c.me ? c.tires === 2 : left < R.laps * .4 && rng() < .5));
  c.twoStop = two;
  c.pitReq = false; c.pitDur = c.pitT = R.pitLane + c.st.stop * (two ? .5 : 1); c.stops++;
  c.v = 0; c.boost = '';
  ev.push({ type: 'pitIn', c });
}

function pitTick(R, c, h, act, ev) {
  c.pitT -= h;
  if (c.pitT > 0) return;
  // rejoin at the line once there is room
  const s0 = Math.floor(c.p) + .0005;
  for (const o of R.cars) { if (o === c || !onTrack(o)) continue; let dp = o.p - s0; dp -= Math.round(dp); if (Math.abs(dp * R.G.L) < R.L * 1.6) { c.pitT = .01; return; } }
  c.pitT = 0; c.p = s0; c.s = (((c.p % 1) + 1) % 1) * R.G.L; c.d = c.tgt = R.G.pitSide * (R.G.hw - R.W * .55); c.v = R.k * .35;
  c.wear = c.twoStop ? Math.min(c.wear, .35) : 0; c.damage = 0; c.fuel = R.stint * c.st.fuel;
  ev.push({ type: 'pitOut', c });
}

export function standings(R) {
  return [...R.order, ...R.cars.filter(c => !c.done && !c.out).sort((a, b) => b.p - a.p), ...R.cars.filter(c => c.out).sort((a, b) => b.p - a.p)];
}
