// Race simulation: pure logic, no DOM. Every car has a race distance p (laps), a lateral offset d
// from the centreline, and a speed v (layout units per second). Cars follow the racing line,
// brake for corners, slipstream, and treat each other as solid: they cannot drive through
// another car, they leave room when alongside, and they back out when squeezed.
import { geo, lineAt, idx, pose, project, pitOffsetAt, surfaceAt } from './geometry.js';
import { buildSpec, maxCornerSpeed, stepVehicle, resolveCarCarCollision, resolveCarWallCollision } from './physics.js';
import { CAR } from './data.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const wrapA = a => { a = (a + Math.PI) % (2 * Math.PI); return a < 0 ? a + Math.PI : a - Math.PI; };

export const MODES = {
  conserve: { pace: .96, wear: .65, risk: .6 },
  normal:   { pace: 1,   wear: 1,   risk: 1 },
  push:     { pace: 1.03, wear: 1.7, risk: 1.9 },
};
const DURABILITY = { kart: .78, formula: .72, gp: .70, indy: .74, gt: 1.05, proto: .95, hyper: .95, stock: 1.35, truck: 1.40 };
const modeAgg = c => Math.max(.1, Math.min(1, (c.drv?.aggression ?? .55) + (c.mode === 'push' ? .22 : c.mode === 'conserve' ? -.28 : 0)));
export const tireLoss = w => .06 * w + .75 * Math.max(0, w - .65) ** 2;
export const lapTime = (tier, track) => geo(track).T / (tier.vmax / 3.6);
export const raceLaps = (tier, track) => Math.min(40, Math.max(3, Math.round(tier.dur * 3 / lapTime(tier, track))));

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
    pitT: 0, pitDur: 0, pitReq: false, stops: 0, damage: 0, spinT: 0, spinDur: 0, cool: 0, sec: 0,
    done: false, ghost: false, laps: 0, finT: 0, lapStart: 0, lastLap: null, best: null,
    noise: 1, form: 1, out: false, why: '', fuel: Infinity, energy: 1, p2p: 0, drsOn: false, drsArmed: 0, omOn: false, boost: '',
    vd: 0, yaw: 0, yawV: 0, lockT: 0, braking: false, offTrack: false, fire: 0, rec: 'none',
    latV: 0, defT: 0, defSide: 0, defMoved: false, diveT: 0, diveCool: 0, rubCool: 0, draftT: 0,
    intent: 'CLEAN_AIR', intentT: 0, reactT: 0,
    drv: o.drv || { arch: 'Balanced', skill: .6, braking: .6, aggression: .55, composure: .6, patience: .6, consistency: .6, lineBias: 0 },
    rivalId: o.rivalId || null, policy: null,
    x: 0, y: 0, theta: 0, vx: 0, vy: 0, omega: 0, segIdx: 0,
    vLon: 0, vLat: 0, beta: 0, axLon: 0, frontSat: 0, rearSat: 0, surface: 'asphalt',
    _syncP: 0, _syncD: 0, _syncV: 0,
    recState: 'NORMAL', recT: 0, recLeg: 0, recLegT: 0, recTotalT: 0, stallT: 0,
    pitState: 'none', aiT: 0,
    wanderD: 0, wanderTgt: 0, wanderT: 0, paceBias: 0, paceT: 0, strNoise: 0, strNoiseTgt: 0, peekSide: (id % 2 ? 1 : -1),
    in: { thr: 0, brk: 0, str: 0, rev: false } };
}

// player: {name,num,c1,c2,team, st, mode, auto, thr, tires, ballast}; ai: [{name,num,c1,c2,team, st}]
export function newRace(tier, track, player, ai, rng) {
  const G = geo(track), laps = raceLaps(tier, track), dim = CAR[tier.car] || { lm: 4.8, w: .45 };
  const L = dim.lm, W = L * dim.w, feat = tier.feat || {};
  const base = lapTime(tier, track), k = tier.vmax / 3.6, rateScale = Math.min(1, track.base / base);
  const R = { tier: tier.id, tierDepth: tier.depth || 0, track: track.id, carKind: tier.car, dur: DURABILITY[tier.car] || 1, G, L, W, feat, oval: track.type === 'oval', street: track.type === 'street',
    veh: buildSpec(tier),
    wall: track.type === 'street' ? G.hw * 1.16 : track.type === 'oval' ? G.hw * 1.12 : track.type === 'kart' ? G.hw * 2.4 : G.hw * 2.8, trucks: [],
    draft: track.draft || (track.type === 'oval' ? 1.3 : 1),
    laps, base, k, rateScale, pits: tier.pits, drsZones: track.drsZones || [], wearLap: tier.wear * track.wear / laps, pitLane: track.pit * (base / track.base), crash: track.crash,
    stint: feat.fuel ? Math.max(2, laps * .42) : Infinity, t: 0, state: 'grid', leaderDone: false, order: [], cars: [],
    sc: 0, scName: track.type === 'oval' ? 'Caution' : 'Safety car', scProb: feat.draft ? .95 : track.type === 'oval' ? .85 : .8, scUsed: 0,
    dirty: track.type === 'oval' ? .015 : track.type === 'kart' ? .03 : .05 };
  R.vCorner = new Float64Array(G.N);
  for (let i = 0; i < G.N; i++) {
    R.vCorner[i] = Math.min(G.v[i] * k, maxCornerSpeed(R.veh, G.ks[i], G.bank[i], 1.0));
  }
  const pc = mkCar(player, true, 0, player.st);
  Object.assign(pc, { mode: player.mode || 'normal', baseMode: player.mode || 'normal', auto: !!player.auto, thr: player.thr ?? .65, tires: player.tires || 4, ballast: player.ballast || 1, policy: player.policy || null });
  R.cars.push(pc);
  ai.forEach((a, i) => {
    const c = mkCar(a, false, i + 1, a.st), s = STRATS[Math.floor(rng() * STRATS.length)];
    c.rivalId = a.rivalId || null;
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
    const ps = pose(R.G, c.s, c.d);
    c.x = ps.x; c.y = ps.y; c.theta = ps.a; c.vx = 0; c.vy = 0; c.omega = 0; c.segIdx = idx(R.G, c.s);
    c._syncP = c.p; c._syncD = c.d; c._syncV = c.v;
  });
}

const inFrac = (f, a, b) => a <= b ? (f >= a && f <= b) : (f >= a || f <= b);
const crossedFrac = (prevF, curF, target) => prevF <= curF ? (prevF < target && target <= curF) : (prevF < target || target <= curF);
const gapOf = (R, a, b) => { let dp = a.p - b.p; dp -= Math.round(dp); return dp * R.G.L; }; // >0: a is physically ahead of b
const onTrack = c => c.pitState === 'none' && !c.ghost && !c.out;
const sRelOf = (G, s) => ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;

function syncIfTeleported(R, c) {
  if (Math.abs(c.p - c._syncP) > 1e-6 || Math.abs(c.d - c._syncD) > 1e-4 || Math.abs(c.v - c._syncV) > 1e-3) {
    c.s = (((c.p % 1) + 1) % 1) * R.G.L;
    const ps = pose(R.G, c.s, c.d);
    c.x = ps.x; c.y = ps.y; c.theta = ps.a + (c.yaw || 0);
    c.vx = Math.cos(c.theta) * c.v; c.vy = Math.sin(c.theta) * c.v; c.omega = c.yawV || 0;
    c.segIdx = idx(R.G, c.s);
    c.aiT = 0;
  }
}

export function step(R, dt, rng) {
  const ev = [];
  if (R.state !== 'racing') return ev;
  for (const c of R.cars) syncIfTeleported(R, c);
  let rem = dt;
  while (rem > 1e-9 && R.state === 'racing') { const h = Math.min(.01, rem); rem -= h; sub(R, h, rng, ev); }
  for (const c of R.cars) { c._syncP = c.p; c._syncD = c.d; c._syncV = c.v; }
  return ev;
}

export function evalPolicyMode(R, c) {
  if (!c.me || !c.policy) return c.mode;
  const left = R.laps - Math.floor(c.p), p = c.policy;
  if (p.pushLast > 0 && left <= p.pushLast && c.wear < .8) return 'push';
  if (p.conserveWear > 0 && c.wear * 100 >= p.conserveWear) return 'conserve';
  return c.baseMode || 'normal';
}

function sub(R, h, rng, ev) {
  const G = R.G, lim = G.hw - R.W * .55;
  R.t += h;
  const act = R.cars.filter(onTrack);
  if (R.sc > 0) scTick(R, act, h, ev);
  if (R.sc > 0 || R.trucks.length > 0) trucksTick(R, h, rng, ev);
  for (const c of act) c.s = (((c.p % 1) + 1) % 1) * G.L;

  for (const c of R.cars) {
    if (c.cool > 0) c.cool -= h;
    if (c.rubCool > 0) c.rubCool -= h;
    if (c.defT > 0) c.defT -= h;
    if (c.diveT > 0) c.diveT -= h;
    if (c.diveCool > 0) c.diveCool -= h;
    if (c.out) {
      if (c.why !== 'Crash' && c.fire > 0) c.fire = Math.max(0, c.fire - h * 0.03);
      if (c.v >= 0.05) {
        c.in.thr = 0; c.in.brk = 0.35; c.in.str = 0; c.in.rev = false;
        const surf = surfaceAt(G, c.s, c.d, c.segIdx, false);
        stepVehicle(c, R.veh, h, {
          surface: surf,
          muScale: 0.85,
          bankRad: G.bank[c.segIdx],
          bankSign: Math.sign(G.signedK[c.segIdx]),
          trackNx: G.nx[c.segIdx],
          trackNy: G.ny[c.segIdx],
          kappa: G.ks[c.segIdx],
        });
        const proj = project(G, c.x, c.y, c.segIdx);
        c.segIdx = proj.segIdx; c.s = proj.s; c.d = proj.d;
        c.yaw = wrapA(c.theta - proj.heading); c.yawV = c.omega;
        const wRes = resolveCarWallCollision(c, R.L * 0.5, R.W * 0.5, R.veh.mass, R.veh.Iz, G, R.wall, false);
        if (wRes && wRes.hit && wRes.imp > R.veh.mass * 1.5) {
          const imp = Math.min(1, wRes.imp / (R.veh.mass * 12));
          ev.push({ type: 'wall', c, imp, s: c.s, d: c.d, fire: c.fire });
        }
        if (c.v < 0.05) { c.vx = 0; c.vy = 0; c.omega = 0; c.v = 0; c.yawV = 0; }
      }
      if (c.rec === 'wait' && R.sc <= 0 && c.v < 0.05) {
        c.recT = (c.recT || 0) + h;
        if (c.recT > 4) {
          c.fire = Math.min(c.fire, 0.12); c.rec = 'done'; ev.push({ type: 'truckClear', c });
        }
      }
      continue;
    }
    if (c.ghost) {
      c.p += c.v * h / G.L; c.s = (((c.p % 1) + 1) % 1) * G.L; c.d += (c.tgt - c.d) * Math.min(1, h * 2);
      const ps = pose(G, c.s, c.d); c.x = ps.x; c.y = ps.y; c.theta = ps.a;
      continue;
    }
    if (c.spinT > 0) c.spinT -= h;
    if (c.intentT > 0) c.intentT = Math.max(0, c.intentT - h);
    if (c.reactT > 0) c.reactT = Math.max(0, c.reactT - h);
    if ((c.think -= h) <= 0) { c.think = .07 + (1 - c.drv.skill) * .07 + rng() * .03; think(R, c, act, rng, lim); }

    // target speed: corner profile × car pace × tires × line penalty × boosts
    if (c.me && c.policy && !c.done && !c.out && c.pitT <= 0) c.mode = evalPolicyMode(R, c);
    const i = idx(G, c.s), cn = G.cn[i], m = MODES[c.mode];
    let f = c.st.pace * c.form * c.noise * m.pace * (1 - tireLoss(c.wear)) * (1 - c.damage) * ((1 - cn) * c.st.top + cn * c.st.grip) * c.ballast;
    f *= 1 - .35 * cn * Math.min(1, Math.abs(c.d - lineAt(G, c.s)) / G.hw);
    let b = 0; c.boost = '';
    const A = c.ahead;
    let inDraft = false;
    if (A && onTrack(A)) {
      const g = gapOf(R, A, c);
      // dirty air: following closely through corners costs grip, so a faster car can't just drive past
      if (g > 0 && g < R.L * 4 && cn > .2 && Math.abs(A.d - c.d) < R.W * 1.5) f *= 1 - R.dirty * cn * (1 - g / (R.L * 4));
      if (g > 0 && g < R.L * 5 && cn < .15 && Math.abs(A.d - c.d) < R.W * 1.2) { inDraft = true; b += .025 * R.draft * c.st.draft * (1 - g / (R.L * 5)); if (R.feat.draft) c.boost = 'DRAFT'; }
    }
    c.draftT = inDraft ? Math.min(2.5, c.draftT + h) : Math.max(0, c.draftT - h * .9);
    if (cn < .18 && c.draftT > .1) b += .012 * R.draft * c.st.draft * (c.draftT / 2.5);
    if (R.feat.drs && R.sc <= 0 && c.drsArmed && c.pitState === 'none' && (c.in?.brk || 0) < 0.15) {
      const fNow = c.s / G.L;
      for (let zi = 0; zi < R.drsZones.length; zi++) {
        if ((c.drsArmed & (1 << zi)) && inFrac(fNow, R.drsZones[zi].start, R.drsZones[zi].end)) {
          b += c.st.drs; c.boost = 'DRS'; break;
        }
      }
    }
    if (R.feat.om) {
      if (c.omOn && cn < .1 && c.energy > 0) { b += c.st.om; c.energy = Math.max(0, c.energy - h * .12); c.boost = 'OT'; }
      else if (cn > .25) c.energy = Math.min(c.st.ers, c.energy + h * .05 * c.st.ers);
    }
    if (c.p2p > 0 && cn < .1 && A && (c.aheadGap / Math.max(c.v, 1e-6) < 1 || c.threat)) { b += .05; c.p2p = Math.max(0, c.p2p - h); c.boost = 'P2P'; }
    if (R.feat.hybrid && cn > .04 && cn < .4 && G.cn[(i + 3) % G.N] < cn) { b += c.st.hybrid; c.boost = c.boost || 'HYB'; }
    if (R.sc > 0) { b = 0; c.boost = ''; c.drsArmed = 0; c.drsOn = false; }
    if (c.back > 0) c.back -= h;
    if (c.lockT > 0) c.lockT = Math.max(0, c.lockT - h);
    if ((c.recState === 'NORMAL' || c.recState === 'REJOINING') && c.vLon < 2.0 && R.t > 3.0 && (R.sc <= 0 || c.in.thr > 0.15) && c.pitState !== 'box') {
      c.stallT += h;
    } else {
      c.stallT = 0;
    }

    c.aiT -= h;
    if (c.aiT <= 0 || c.pitState === 'box') {
      c.aiT = 0.05;
      let vd = G.v[i] * R.k * f * (1 + b);
      if (c.diveT > 0) vd *= 1.04;
      const isOff = c.pitState === 'none' && !R.street && (R.oval ? Math.abs(c.d) > G.hw * 1.45 : Math.abs(c.d) > G.hw);
      if (isOff) { c.offTrack = true; vd *= 0.78; }
      else c.offTrack = false;
      c.vFree = vd;

      // 1. Lookahead braking horizon + Pure Pursuit + counter-steer damping + feedforward throttle
      const errScale = Math.max(0.18, 1 - (c.drv?.consistency ?? 0.6)) * (1 + c.wear * 0.45);
      if ((c.wanderT -= 0.05) <= 0) {
        c.wanderT = 1.2 + rng() * 1.8;
        const maxW = Math.min(G.hw * 0.28, R.W * 0.75);
        c.wanderTgt = clamp(gauss(rng) * Math.min(G.hw * 0.16, R.W * 0.55) * (0.45 + errScale * 0.9), -maxW, maxW);
      }
      c.wanderD += (c.wanderTgt - c.wanderD) * 0.12;
      if ((c.paceT -= 0.05) <= 0) {
        c.paceT = 2.0 + rng() * 2.5;
        c.paceBias = clamp(gauss(rng) * 0.025 * (0.35 + errScale), -0.06, 0.06);
        if (rng() < 0.35) c.peekSide = -c.peekSide;
      }
      if (rng() < 0.25) c.strNoiseTgt = (rng() - 0.5) * 0.055 * (1 - (c.drv?.skill ?? 0.6) * 0.65);
      c.strNoise += (c.strNoiseTgt - c.strNoise) * 0.25;
      if (R.sc <= 0 && c.pitState === 'none') vd *= 1 + c.paceBias * (cn > 0.18 ? 1 : 0.35);

      const muEst = Math.max(0.35, c.st.grip * (1 - tireLoss(c.wear)) * (1 - c.damage) * (c.offTrack ? 0.65 : 1));
      const muSqrt = Math.sqrt(muEst);
      const nLook = Math.min(60, Math.floor(G.N * 0.4));
      const aPlan = Math.max(2, R.veh.maxBrakeG * 9.81 * 0.62 * muEst);
      const aeroK = (0.5 * 1.225 * (R.veh.ClA || 0)) / (R.veh.mass * 9.81);
      const gripK = (R.veh.mu0 || 1.5) * 0.82 * 9.81 * muEst;
      let vPlan = R.veh.vmax * f * (1 + b);
      const scale = muSqrt * f * (1 + b);
      for (let k = nLook; k >= 0; k--) {
        const j = (c.segIdx + k) % G.N;
        const vCap = R.vCorner[j] * scale;
        const aStep = Math.max(2, Math.min(aPlan, gripK * (1 + aeroK * vPlan * vPlan)));
        vPlan = Math.min(vCap, Math.sqrt(vPlan * vPlan + 2 * aStep * G.ds));
      }
      vd = Math.min(vd, vPlan);
      if (R.sc > 0) {
        if (c === R.scLead) vd = Math.min(vd, R.k * .5);
        else { const q = c.scAhead; if (q) vd = Math.min(vd, Math.max(0, q.v + (gapOf(R, q, c) - R.L * 2) * 1.5)); }
      }
      if (c.back > 0) vd *= .9;
      if (c.intent === 'SWITCHBACK') vd *= .95;
      // Lower-consistency drivers occasionally miss a braking point slightly under pressure
      const underPressure = c.mode === 'push' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING';
      if (underPressure && (c.drv?.consistency ?? .6) < .75 && G.cn[idx(G, c.s + R.L * 3)] > .25 && rng() < (1 - (c.drv?.consistency ?? .6)) * .08) {
        vd *= 1.06;
      }
      // Predictive braking: project nearby cars forward along s
      const aSafe = Math.max(4, (R.veh.mu || 1.2) * 9.81 * 0.72);
      const lap1 = c.p < 0.35;
      const hairpin = G.cn[c.segIdx] > 0.45 || G.cn[idx(G, c.s + R.L * 3)] > 0.45;
      const buf = R.L * (lap1 ? 1.85 : hairpin ? 1.45 : 1.15);
      let bg = 1e9, blk = null;
      for (const o of act) {
        if (o === c) continue;
        const g = gapOf(R, o, c);
        if (g > 0 && g < R.L * 7 && g < bg && Math.abs(o.d - c.d) < R.W * 1.12) { bg = g; blk = o; }
      }
      if (blk) {
        const stopDist = c.v > blk.v ? (c.v * c.v - blk.v * blk.v) / (2 * aSafe) : 0;
        const dynGap = stopDist + buf;
        if (blk.v < 3.0 && c.recState === 'NORMAL') {
          c.tgt = blk.d >= 0 ? Math.max(-lim, blk.d - R.W * 1.6) : Math.min(lim, blk.d + R.W * 1.6);
          const minPass = bg < R.L * 1.02 ? 0 : 6.0;
          vd = Math.min(vd, Math.max(minPass, blk.v + (bg - R.L * 1.15) * 2.5));
        } else if (bg < dynGap) {
          const safeV = Math.max(0, blk.v + (bg - buf) * (lap1 || hairpin ? 1.8 : 2.3));
          vd = Math.min(vd, safeV);
        }
      }

      const Ld = Math.max(R.L * 1.4, Math.min(R.L * 4.5, c.v * 0.45));
      const tp = pose(G, c.s + Ld, c.tgt);
      const alpha = wrapA(Math.atan2(tp.y - c.y, tp.x - c.x) - c.theta);
      const ppStr = Math.atan2(2 * R.veh.wb * Math.sin(alpha), Ld) / R.veh.maxSteer;
      const omegaRef = c.v * G.signedK[c.segIdx];
      const kBeta = 0.65, kOmega = 0.22;
      const rawStr = ppStr - kBeta * (c.beta || 0) - kOmega * ((c.omega || 0) - omegaRef);
      c.in.str = clamp(rawStr + (c.recState === 'NORMAL' && c.pitState === 'none' ? c.strNoise : 0), -1, 1);
      c.in.rev = false;

      const vErr = vd - c.v;
      if (vErr > 0.8) {
        c.in.thr = 1.0;
        c.in.brk = 0;
      } else if (vErr >= -0.5) {
        c.in.thr = clamp(0.5 + vErr * 0.65, 0, 1);
        c.in.brk = 0;
      } else {
        c.in.thr = 0;
        // Threshold braking: modulate around peak grip just below frontSat = 1.0
        const rawDemand = clamp(-vErr / Math.max(2.5, R.k * 0.08), 0, 1);
        const gripEst = (1 - tireLoss(c.wear) * 0.5) * (c.surface !== 'asphalt' ? 0.72 : 1.0);
        const tierPrec = clamp((R.tierDepth || 0) / 5, 0, 1);
        const drvPrec = clamp(((c.drv?.skill ?? .6) + (c.drv?.braking ?? .6) + (c.drv?.consistency ?? .6)) / 3, 0.2, 1);
        const prec = 0.45 * tierPrec + 0.55 * drvPrec;
        const press = (c.mode === 'push' ? 0.14 : 0) + (c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING' ? 0.08 : 0);
        const overshoot = (1 - prec) * (0.28 + press * 1.4);
        const sat = c.frontSat || 0;
        let peakBrk = rawDemand * clamp(0.86 + prec * 0.10, 0.78, 0.96) * clamp(gripEst, 0.65, 1.0);
        if (sat > 0.92) peakBrk *= clamp(1 - (sat - 0.92) * (1.6 + prec * 1.4), 0.55, 1.0);
        if (rng() < overshoot * 0.35 && rawDemand > 0.55) peakBrk = Math.min(1.0, peakBrk + 0.18 + overshoot * 0.25);
        c.in.brk = clamp(peakBrk, 0, 1);
      }
      if (c.in.thr > 0 && c.v > 5 && (c.rearSat || 0) > 0.92) {
        c.in.thr *= clamp(1 - 0.55 * (c.rearSat - 0.92) / 0.25, 0.35, 1);
      }

      // Recovery state machine transitions
      if (c.recState === 'NORMAL') {
        if (c.pitState !== 'box' && (Math.abs(c.beta || 0) > 0.70 || Math.abs(c.omega || 0) > 3.2 || Math.abs(c.yaw || 0) > 1.35) && c.v > 4) {
          c.recState = 'OUT_OF_CONTROL';
          if (c.cool <= 0) { c.cool = 6; ev.push({ type: 'spin', c }); }
        } else if (c.stallT > 0.8) {
          c.recState = 'RECOVERING';
          c.recLeg = 0; c.recLegT = 0; c.recTotalT = 0;
        }
      }

      if (c.recState === 'OUT_OF_CONTROL') {
        c.spinT = Math.max(c.spinT, 0.2);
        c.in.thr = 0;
        c.in.brk = 0.85;
        c.in.str = clamp(-Math.sign((c.beta || 0) + (c.omega || 0) * 0.3 + (c.yaw || 0) * 0.4), -1, 1);
        c.in.rev = false;
        if (Math.abs(c.yaw || 0) < 0.35 && Math.abs(c.beta || 0) < 0.25 && Math.abs(c.omega || 0) < 0.8 && !c.offTrack) {
          c.recState = 'NORMAL';
        } else if (c.v < 4) {
          c.recState = 'RECOVERING';
          c.recLeg = 0; c.recLegT = 0; c.recTotalT = 0;
        }
      } else if (c.recState === 'RECOVERING') {
        c.recLegT += 0.05;
        c.recTotalT += 0.05;
        if (c.recLegT > 1.8 || (c.recLegT > 0.45 && c.v < 0.35)) {
          c.recLeg = 1 - c.recLeg;
          c.recLegT = 0;
        }
        const parallelWall = Math.abs(c.yaw || 0) < 0.45;
        const wantSign = parallelWall ? -Math.sign(c.d || 1) : Math.sign(-c.yaw || 1);
        if (c.recLeg === 0) {
          // Reverse leg
          c.in.rev = true;
          c.in.thr = 0.65;
          c.in.brk = 0;
          c.in.str = parallelWall ? wantSign : -wantSign;
        } else {
          // Forward leg
          c.in.rev = false;
          c.in.thr = 0.65;
          c.in.brk = 0;
          c.in.str = wantSign;
        }
        if (Math.abs(c.yaw || 0) < 0.65 && (c.v > 3.0 || (c.recTotalT >= 1.5 && c.recLeg === 1 && c.vLon > 1.5))) {
          c.recState = 'REJOINING';
          c.stallT = 0;
        } else if (c.recTotalT > 12) {
          retire(R, c, 'Crash', rng, ev);
        }
      } else if (c.recState === 'REJOINING') {
        if (c.stallT > 0.8) {
          c.recState = 'RECOVERING';
          c.recLeg = 0; c.recLegT = 0; c.recTotalT = 0;
        } else {
          const rejoinV = Math.max(8, Math.min(vd > 2 ? vd : 12, R.veh.vmax * 0.55));
          const trafficClose = act.some(o => o !== c && Math.abs(gapOf(R, o, c)) < R.L * 3.5 && Math.abs(o.d - lineAt(G, c.s)) < R.W * 2);
          const rejoinTgt = trafficClose ? Math.sign(c.d || 1) * G.hw * 0.85 : lineAt(G, c.s + R.L * 2);
          const tpR = pose(G, c.s + Math.max(R.L * 1.4, c.v * 0.45), rejoinTgt);
          const alphaR = wrapA(Math.atan2(tpR.y - c.y, tpR.x - c.x) - c.theta);
          c.in.str = clamp(Math.atan2(2 * R.veh.wb * Math.sin(alphaR), Math.max(R.L * 1.4, c.v * 0.45)) / R.veh.maxSteer, -1, 1);
          c.in.rev = false;
          c.in.thr = c.v < rejoinV ? clamp((rejoinV - c.v) / 4, 0, 0.8) : 0;
          c.in.brk = c.v > rejoinV ? clamp((c.v - rejoinV) / 4, 0, 0.8) : 0;
          if (!c.offTrack && Math.abs(c.yaw || 0) < 0.35) c.recState = 'NORMAL';
        }
      }
      if (c.lockT > 0) c.in.brk *= 0.85;
      c.braking = c.in.brk > 0.25;

      // Physical pit lane state machine
      const sRel = sRelOf(G, c.s);
      if (R.pits && c.pitState === 'none' && !c.pitReq && sRel >= G.pit.entryStartS - 45 && sRel < G.pit.entryStartS) {
        if (evalPitWant(R, c)) {
          c.twoStop = !!(R.feat.twotire && c.st.twoTire && (c.me ? c.tires === 2 : (R.laps - Math.floor(c.p)) < R.laps * .4 && rng() < .5));
          c.pitReq = true;
          c.boost = '';
        }
      }
      if (c.pitReq && c.pitState === 'none' && sRel >= G.pit.entryStartS && sRel < G.pit.limitStartS) {
        c.pitState = 'entry'; c.pitReq = false; c.stops++;
        c.pitDur = c.pitT = Math.max(1.5, R.pitLane * 0.25 + c.st.stop * (c.twoStop ? 0.5 : 1));
        ev.push({ type: 'pitIn', c });
      }
      if (c.pitState !== 'none' && (c.pitState === 'box' || (c.recState !== 'OUT_OF_CONTROL' && c.recState !== 'RECOVERING'))) {
        const pitLimit = R.carKind === 'kart' ? 16.7 : 22.2;
        const stallS = G.pit.stalls[c.id % 10];
        const LdP = Math.max(R.L * 2.2, c.v * 0.65);
        const sRelLook = sRelOf(G, c.s + LdP);
        const pitTgtD = pitOffsetAt(G, sRelLook);
        const tpP = pose(G, c.s + LdP, pitTgtD);
        const alphaP = wrapA(Math.atan2(tpP.y - c.y, tpP.x - c.x) - c.theta);
        const ppPit = Math.atan2(2 * R.veh.wb * Math.sin(alphaP), LdP) / R.veh.maxSteer;
        c.in.str = clamp(ppPit - kBeta * (c.beta || 0) - kOmega * ((c.omega || 0) - omegaRef), -1, 1);
        c.in.rev = false;
        if (c.pitState === 'entry') {
          const tgtV = pitLimit * 0.95;
          c.in.thr = c.v < tgtV ? clamp((tgtV - c.v) / 4, 0, 0.7) : 0;
          c.in.brk = c.v > tgtV ? clamp((c.v - tgtV) / 4, 0, 0.65) : 0;
          if (sRel >= G.pit.limitStartS) c.pitState = 'lane';
        } else if (c.pitState === 'lane') {
          const distToStall = stallS - sRel;
          const tgtV = distToStall > 0 ? Math.min(pitLimit * 0.9, Math.sqrt(2 * 3.5 * Math.max(0, distToStall))) : 0;
          c.in.thr = c.v < tgtV ? clamp((tgtV - c.v) / 3, 0, 0.6) : 0;
          c.in.brk = c.v > tgtV ? clamp((c.v - tgtV) / 2, 0, 1.0) : 0;
          if (((Math.abs(sRel - stallS) < 2.2 || sRel > stallS) && c.v < 1.2) || sRel > stallS + 1.0) {
            c.pitState = 'box';
            c.in.thr = 0; c.in.brk = 1; c.in.str = 0;
          }
        } else if (c.pitState === 'box') {
          c.in.thr = 0; c.in.brk = 1; c.in.str = 0;
          c.pitT -= h;
          if (c.pitT <= 0) {
            c.pitT = 0;
            c.wear = c.twoStop ? Math.min(c.wear, 0.35) : 0;
            c.damage = 0;
            c.fuel = R.stint * c.st.fuel;
            c.pitState = 'exit';
          }
        } else if (c.pitState === 'exit') {
          const tgtV = pitLimit * 0.95;
          c.in.thr = c.v < tgtV ? clamp((tgtV - c.v) / 4, 0, 0.8) : 0;
          c.in.brk = c.v > tgtV ? clamp((c.v - tgtV) / 4, 0, 0.8) : 0;
          if (sRel >= G.pit.exitEndS || (sRel < G.pit.entryStartS && sRel > -G.L * 0.25)) {
            c.pitState = 'none';
            ev.push({ type: 'pitOut', c });
          }
        }
      }
    }
    const pitActive = c.pitState !== 'none';

    // 2. Step vehicle physics
    const surf = surfaceAt(G, c.s, c.d, c.segIdx, pitActive);
    stepVehicle(c, R.veh, h, {
      surface: surf,
      muScale: Math.max(0.35, c.st.grip * (1 - tireLoss(c.wear)) * (1 - c.damage)),
      bankRad: G.bank[c.segIdx],
      bankSign: Math.sign(G.signedK[c.segIdx]),
      trackNx: G.nx[c.segIdx],
      trackNy: G.ny[c.segIdx],
      kappa: G.ks[c.segIdx],
      driveScale: f * (1 + b),
      powerScale: Math.pow(f, 1.8) * (1 + b * 2.0) * (c.st.launch || 1),
      dragScale: 1 / Math.max(0.75, (c.st.top || 1) * (1 + b)),
      speedLimit: (c.pitState === 'lane' || c.pitState === 'exit') ? (R.carKind === 'kart' ? 16.7 : 22.2) : 0,
    });

    const wRes = resolveCarWallCollision(c, R.L * 0.5, R.W * 0.5, R.veh.mass, R.veh.Iz, G, R.wall, pitActive);
    if (Math.abs(c.omega) > 2.6) c.spinT = Math.max(c.spinT, 0.5);
    if (wRes && wRes.hit && wRes.imp > R.veh.mass * 1.5) {
      const imp = Math.min(1, wRes.imp / (R.veh.mass * 30));
      c.damage = Math.min(0.2, c.damage + imp * 0.08);
      if (imp > 0.85 && c.fire === 0) c.fire = 0.7 + rng() * 0.3;
      if (imp > 0.85 && !c.out) retire(R, c, 'Crash', rng, ev);
      ev.push({ type: 'wall', c, imp, s: c.s, d: c.d, fire: c.fire });
    }

    // 3. Project (x, y) back to track coordinates
    const prevS = c.s;
    const prev = c.p;
    const proj = project(G, c.x, c.y, c.segIdx);
    c.segIdx = proj.segIdx;
    c.s = proj.s;
    c.d = proj.d;
    let deltaS = proj.s - prevS;
    if (deltaS < -G.L * 0.5) deltaS += G.L;
    else if (deltaS > G.L * 0.5) deltaS -= G.L;
    c.p += deltaS / G.L;
    c.yaw = wrapA(c.theta - proj.heading);
    c.yawV = c.omega;
    c.surface = surfaceAt(G, c.s, c.d, c.segIdx, pitActive);
    c.offTrack = c.pitState === 'none' && !R.street && (R.oval ? Math.abs(c.d) > G.hw * 1.45 : Math.abs(c.d) > G.hw);
    if (R.feat.drs && R.drsZones.length && !c.out && !c.done && c.pitState === 'none' && deltaS > 0) {
      const prevF = prevS / G.L, curF = c.s / G.L;
      for (let zi = 0; zi < R.drsZones.length; zi++) {
        const z = R.drsZones[zi];
        if (crossedFrac(prevF, curF, z.detect)) {
          if (R.sc <= 0 && c.p >= 1.0) {
            let bestG = Infinity;
            for (const o of act) {
              if (o === c || !onTrack(o)) continue;
              const g = gapOf(R, o, c);
              if (g > 0 && g < bestG) bestG = g;
            }
            const tg = bestG / Math.max(c.v, 5);
            if (tg < 1.0) c.drsArmed |= (1 << zi);
            else c.drsArmed &= ~(1 << zi);
          } else {
            c.drsArmed &= ~(1 << zi);
          }
        }
        if (crossedFrac(prevF, curF, z.end)) c.drsArmed &= ~(1 << zi);
      }
      c.drsOn = c.drsArmed !== 0;
    }

    if (!c.done && c.p > 0) c.wear = Math.min(1, c.wear + Math.max(0, deltaS) / G.L * R.wearLap * m.wear * c.st.wear * (R.sc > 0 ? .3 : 1));

    // 4. Emit lockup on genuine front tire saturation
    if (c.frontSat >= 1.0 && c.in.brk > 0.55 && c.lockT <= 0 && R.sc <= 0) {
      c.lockT = 0.6;
      c.wear = Math.min(1, c.wear + 0.006);
      ev.push({ type: 'lockup', c, s: c.s, d: c.d });
    }

    if (c.p > 0 && !c.done) {
      const frac = c.p - Math.floor(c.p);
      if (c.sec < 1 && frac >= 1 / 3) { c.sec = 1; ev.push({ type: 'sector', c, sector: 1 }); }
      if (c.sec < 2 && frac >= 2 / 3) { c.sec = 2; ev.push({ type: 'sector', c, sector: 2 }); }
    }
    if (Math.floor(c.p) > Math.floor(prev)) cross(R, c, ev, rng);
  }
  const live = R.cars.filter(onTrack);
  resolve(R, live, rng, ev);
}

// Decide where on the track to be: racing line, a passing lane, or making room.
function think(R, c, act, rng, lim) {
  const G = R.G;
  if (c.spinT > 0) { c.intent = 'AVOIDING'; c.tgt = Math.sign(c.d || 1) * lim; return; }
  const look = c.s + R.L * (2.6 + c.drv.skill * 1.2);
  const lookCn = G.cn[idx(G, look)];
  let tgt = lineAt(G, look) + c.drv.lineBias * G.hw * (lookCn > 0.2 ? 1.0 : 0.55) + c.wanderD;
  let A = null, ag = 1e9, lapper = false, haz = null, hg = 1e9; c.threat = false;
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    if (g > 0 && g < R.L * 6 && g < ag && Math.abs(o.d - c.d) < R.W * 2) { A = o; ag = g; }
    if (g > 0 && g < R.L * 5.5 && g < hg && (o.spinT > 0 || o.recState === 'OUT_OF_CONTROL' || o.recState === 'RECOVERING' || o.v < 6)) { haz = o; hg = g; }
    if (g < 0 && g > -R.L * 4) { if (o.p > c.p + .5) lapper = true; if (-g < R.L * 2.5 && o.p < c.p + .5) c.threat = true; }
  }
  c.ahead = A; c.aheadGap = ag;
  const agg = modeAgg(c);
  const pat = c.drv?.patience ?? .6;
  let apex = 0, best = .2;
  for (let k = 1; k <= 9; k++) { const s = c.s + R.L * k, j = idx(G, s); if (G.cn[j] > best) { best = G.cn[j]; apex = lineAt(G, s); } }
  if (!c.threat || best <= .15) c.defMoved = false;

  // Sudden-event reaction buffer (120-250ms scaled by skill)
  const sudden = haz || (A && (A.lockT > 0 || A.intent === 'DEFENDING'));
  if (sudden && c.intent !== 'AVOIDING' && c.reactT <= 0) {
    c.reactT = 0.25 - 0.13 * (c.drv?.skill ?? .6);
  }

  // Check lateral overlap first for SIDE_BY_SIDE discipline
  let lo = -lim, hi = lim, beside = false, besideAhead = false;
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    if (Math.abs(g) >= R.L * .97) continue;
    beside = true;
    if (g > 0) besideAhead = true;
    if (o.d >= c.d) hi = Math.min(hi, o.d - R.W * 1.12); else lo = Math.max(lo, o.d + R.W * 1.12);
  }

  if (haz && c.reactT <= 0) {
    const leftClr = Math.abs(-lim - haz.d), rightClr = Math.abs(lim - haz.d);
    tgt = leftClr >= rightClr ? Math.max(-lim, haz.d - R.W * 1.8) : Math.min(lim, haz.d + R.W * 1.8);
    c.intent = 'AVOIDING';
    c.intentT = 0.22;
  } else if (beside) {
    c.intent = 'SIDE_BY_SIDE';
    c.intentT = 0.15;
  } else if (lapper && R.sc <= 0) {
    tgt = (lineAt(G, look) > 0 ? -1 : 1) * lim * .9; // blue flag: move off the line
    c.intent = 'CLEAN_AIR';
  } else if (R.sc > 0) {
    c.intent = 'CLEAN_AIR'; // no overtaking under the safety car
  } else if (c.intentT <= 0) {
    c.intentT = 0.15 + rng() * 0.10;
    if (A && ag < R.L * 6) {
      const defWide = A.intent === 'DEFENDING' || A.defT > 0 || (best > .25 && Math.abs(A.d - apex) > R.W * 0.9);
      if (defWide && best > .22 && ag < R.L * 3.0) {
        c.intent = 'SWITCHBACK';
        tgt = apex ? Math.sign(apex) * lim * .65 : lineAt(G, look);
      } else if (best <= .22 && ag > R.L * 1.6 && c.vFree <= A.v * 1.015) {
        c.intent = 'DRAFTING';
        tgt = A.d + clamp(c.wanderD * 0.65, -R.W * 0.7, R.W * 0.7);
      } else if (c.vFree > A.v * 1.003 || ag < R.L * 1.8) {
        const opts = [A.d + R.W * 1.25, A.d - R.W * 1.25].filter(x => Math.abs(x) <= lim);
        if (opts.length) {
          const goal = apex ? Math.sign(apex) * lim : c.d;
          tgt = opts.sort((x, y) => Math.abs(x - goal) - Math.abs(y - goal))[0];
          const insideSign = Math.sign(apex || lineAt(G, look) || 1);
          if (best <= .22) c.intent = 'PEEKING';
          else c.intent = Math.sign(tgt) === insideSign ? 'ATTACK_INSIDE' : 'ATTACK_OUTSIDE';
        } else {
          c.intent = 'DRAFTING';
        }
        if (!R.oval && c.diveCool <= 0 && best > .32 && ag < R.L * 2.2 && G.cn[idx(G, c.s + R.L * 3)] > .25 && c.mode !== 'conserve' && c.diveT <= 0) {
          const diveChance = (agg * .50 + (c.drv?.skill ?? .6) * .15 + (c.drv.arch === 'Late Braker' ? .22 : 0) - pat * .20) * (1 - c.wear * .5);
          if (opts.length && rng() < diveChance) { c.diveT = 1.1; c.diveCool = 15 / R.rateScale; }
        }
      } else {
        c.intent = 'DRAFTING';
      }
    } else if (c.threat && best > .22 && !A) {
      if (!c.defMoved && c.defT <= 0 && rng() < agg * (.35 + c.st.craft * .35)) {
        c.defSide = Math.sign(apex || lineAt(G, look) || 1);
        c.defT = 1.6;
        c.defMoved = true;
      }
      if (c.defT > 0) {
        tgt = c.defSide * lim * .72;
        c.intent = 'DEFENDING';
      } else {
        c.intent = 'CLEAN_AIR';
      }
    } else {
      c.intent = 'CLEAN_AIR';
    }
  } else if (c.intent === 'DEFENDING' && c.defT > 0) {
    tgt = c.defSide * lim * .72;
  } else if (c.intent === 'DRAFTING' && A) {
    tgt = best > 0.22 && ag < R.L * 3.5
      ? clamp(A.d + c.peekSide * R.W * 0.65, -lim, lim)
      : A.d + clamp(c.wanderD * 0.65, -R.W * 0.7, R.W * 0.7);
  } else if ((c.intent === 'PEEKING' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE') && A) {
    const opts = [A.d + R.W * 1.25, A.d - R.W * 1.25].filter(x => Math.abs(x) <= lim);
    if (opts.length) {
      const goal = apex ? Math.sign(apex) * lim : c.d;
      tgt = opts.sort((x, y) => Math.abs(x - goal) - Math.abs(y - goal))[0];
    }
  } else if (c.intent === 'SWITCHBACK') {
    tgt = apex ? Math.sign(apex) * lim * .65 : lineAt(G, look);
  }

  if (lo > hi) { c.tgt = c.d; c.back = .5; return; }
  // squeezed on the outside into a corner while not ahead: lift and tuck in behind
  if ((tgt < lo || tgt > hi) && besideAhead && G.cn[idx(G, c.s + R.L * 2)] > .3 && rng() > c.st.craft * (c.mode === 'conserve' ? .6 : 1)) c.back = .4;
  c.tgt = Math.max(lo, Math.min(hi, tgt));
}

// Impulse car-car collision resolution with 3-tier contact semantics (rub / shove / shunt).
function resolve(R, act, rng, ev) {
  const halfL = R.L * 0.5, halfW = R.W * 0.5, mass = R.veh.mass, Iz = R.veh.Iz;
  for (let a = 0; a < act.length; a++) {
    for (let b = a + 1; b < act.length; b++) {
      const x = act[a], y = act[b];
      if (Math.hypot(x.x - y.x, x.y - y.y) > R.L * 1.4) continue;
      const res = resolveCarCarCollision(x, y, halfL, halfW, mass, Iz, mass, Iz);
      if (!res || !res.hit) continue;
      x.yawV = x.omega; y.yawV = y.omega;
      if (Math.abs(x.omega) > 2.6) x.spinT = Math.max(x.spinT, 0.5);
      if (Math.abs(y.omega) > 2.6) y.spinT = Math.max(y.spinT, 0.5);
      if (res.jn < mass * 2.5) {
        if (x.rubCool <= 0 && y.rubCool <= 0) {
          x.rubCool = y.rubCool = 0.35;
          ev.push({ type: 'rub', a: x, b: y, s: x.s, d: (x.d + y.d) * 0.5 });
        }
      } else if (x.cool <= 0 && y.cool <= 0) {
        const tier = res.jn > mass * 5.0 ? 'shunt' : 'shove';
        const sev = clamp(res.jn / (mass * 10), 0.25, 1);
        const dmg = sev * (tier === 'shunt' ? 0.07 : 0.04) / R.dur;
        x.damage = Math.min(0.14, x.damage + dmg * 0.7);
        y.damage = Math.min(0.14, y.damage + dmg);
        x.cool = y.cool = 6;
        ev.push({ type: 'contact', a: x, b: y, sev, tier, kind: 'impact' });
        if (tier === 'shunt' && sev > 0.75 && rng() < 0.55 * Math.sqrt(y.st.safe) / R.dur) {
          retire(R, y, 'Crash', rng, ev);
        } else if (sev > 0.5) {
          maybeCaution(R, 0.25, rng, ev);
        }
      }
    }
  }
}

export function retire(R, c, why, rng, ev) {
  if (c.out || c.done) return;
  c.out = true; c.why = why; c.boost = ''; c.pitT = 0; c.pitReq = false;
  if (why === 'Crash') c.rec = 'wait';
  else { c.fire = 0.22; c.rec = 'none'; }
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
    const wrecksClear = R.cars.every(c => c.rec !== 'wait' && c.rec !== 'work');
    if ((bunched && wrecksClear) || R.scT > R.base * 5.5) {
      for (const c of R.cars) if (c.rec === 'wait' || c.rec === 'work') {
        const clearD = (c.d >= 0 ? (G.wallPos ? G.wallPos[c.segIdx] : R.wall) : (G.wallNeg ? G.wallNeg[c.segIdx] : R.wall)) * 1.08;
        c.d = Math.sign(c.d || 1) * clearD; const cp = pose(G, c.s, c.d); c.x = cp.x; c.y = cp.y;
        c.fire = Math.min(c.fire, 0.12); c.rec = 'done';
      }
      for (const tr of R.trucks) tr.state = 'return';
      R.scPhase = 'in'; R.scEnd = lead.p + .7; ev.push({ type: 'scIn' });
    }
  } else if (lead.p >= R.scEnd) { R.sc = 0; R.scLead = null; ev.push({ type: 'scEnd' }); }
}

function trucksTick(R, h, rng, ev) {
  const G = R.G, pitD = G.pitSide * G.hw * 1.4, spd = R.k * 0.45;
  if (R.sc > 0 && R.trucks.length < 2) {
    const wait = R.cars.find(c => c.rec === 'wait');
    if (wait) {
      wait.rec = 'work';
      R.trucks.push({ p: 0, s: 0, d: pitD, v: spd, state: 'enroute', targetCarId: wait.id, workT: 0 });
      ev.push({ type: 'truckDispatch', c: wait });
    }
  }
  for (let i = R.trucks.length - 1; i >= 0; i--) {
    const tr = R.trucks[i], tgt = R.cars[tr.targetCarId];
    if (tr.state === 'enroute') {
      const ds = ((tgt.s - tr.s + G.L * 1.5) % G.L) - G.L * 0.5;
      if (Math.abs(ds) <= spd * h * 1.5) {
        tr.s = tgt.s; tr.d = tgt.d - Math.sign(tgt.d || 1) * R.W * 1.2; tr.state = 'work';
        tr.workT = (tgt.fire > 0.2 ? 4.2 : 3.5) + rng() * 1.3;
      } else {
        tr.p += (ds > 0 ? 1 : -1) * spd * h / G.L;
        tr.s = (((tr.p % 1) + 1) % 1) * G.L;
        tr.d += (Math.sign(tgt.d || 1) * G.hw * 0.85 - tr.d) * Math.min(1, h * 2);
      }
    } else if (tr.state === 'work') {
      tr.workT -= h;
      if (tgt.fire > 0.12) tgt.fire = Math.max(0.12, tgt.fire - h * 0.35);
      if (tr.workT <= 0) {
        const clearD = (tgt.d >= 0 ? (G.wallPos ? G.wallPos[tgt.segIdx] : R.wall) : (G.wallNeg ? G.wallNeg[tgt.segIdx] : R.wall)) * 1.08;
        tgt.d = Math.sign(tgt.d || 1) * clearD; const cp = pose(G, tgt.s, tgt.d); tgt.x = cp.x; tgt.y = cp.y;
        tgt.v = 0; tgt.vd = 0; tgt.yawV = 0;
        tgt.fire = Math.min(tgt.fire, 0.12); tgt.rec = 'done';
        tr.state = 'return';
        ev.push({ type: 'truckClear', c: tgt });
      }
    } else if (tr.state === 'return') {
      const ds = ((0 - tr.s + G.L * 1.5) % G.L) - G.L * 0.5;
      if (Math.abs(ds) <= spd * h * 1.5) { R.trucks.splice(i, 1); }
      else {
        tr.p += (ds > 0 ? 1 : -1) * spd * h / G.L;
        tr.s = (((tr.p % 1) + 1) % 1) * G.L;
        tr.d += (pitD - tr.d) * Math.min(1, h * 2);
      }
    }
  }
}
function maybeCaution(R, k, rng, ev) {
  if (R.sc > 0 || R.leaderDone || R.scUsed >= 2 || rng() > R.scProb * k) return;
  const lead = R.cars.filter(c => !c.out && !c.done).sort((a, b) => b.p - a.p)[0];
  if (!lead || R.laps - lead.p < 1.5) return;
  R.sc = 1; R.scT = 0; R.scPhase = 'gather'; R.scUsed++;
  ev.push({ type: 'sc', name: R.scName });
}
function checkEnd(R, ev) {
  if (R.state === 'racing' && R.cars.every(c => c.done || c.out)) {
    for (const c of R.cars) {
      if (c.out) {
        c.v = 0; c.vx = 0; c.vy = 0; c.omega = 0; c.yawV = 0;
        if (c.rec === 'wait' || c.rec === 'work') {
          const clearD = (c.d >= 0 ? (R.G.wallPos ? R.G.wallPos[c.segIdx] : R.wall) : (R.G.wallNeg ? R.G.wallNeg[c.segIdx] : R.wall)) * 1.08;
          c.d = Math.sign(c.d || 1) * clearD; const cp = pose(R.G, c.s, c.d); c.x = cp.x; c.y = cp.y;
          c.fire = Math.min(c.fire, 0.12);
          c.rec = 'done';
          ev.push({ type: 'truckClear', c });
        }
      }
    }
    R.state = 'done';
    ev.push({ type: 'end' });
  }
}

function evalPitWant(R, c) {
  if (!R.pits) return false;
  const left = R.laps - Math.floor(c.p);
  const fuelOut = R.feat.fuel && c.fuel < 1.15 && left >= 1;
  if (left < 2 && !fuelOut) return false;
  const sc = R.sc > 0 ? .65 : 1; // stops cost far less while the field is slowed
  const meWant = c.policy
    ? c.pitReq || (c.policy.autoPit && c.wear >= c.policy.pitWear / 100) || (R.sc > 0 && c.policy.scPit && c.wear >= c.policy.scWear / 100)
    : c.pitReq || (c.auto && c.wear >= c.thr * sc);
  return fuelOut || (c.me
    ? meWant
    : (c.wear >= c.thr * sc && c.wear + left * R.wearLap > .85 * sc) || c.damage > .04);
}

function cross(R, c, ev, rng) {
  const L = Math.floor(c.p);
  if (L >= 1) {
    c.sec = 0;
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
  // within a second of the car ahead at the line: Overtake Mode next lap
  const tg = c.ahead ? c.aheadGap / Math.max(c.v, 1e-6) : 99;
  c.omOn = L >= 1 && tg < 1;
  const left = R.laps - L;
  if (!c.me) {
    if (left <= 2 && c.wear < .8) c.mode = 'push';
    else if (c.strat === 'zero') c.mode = c.wear + left * R.wearLap * c.st.wear > .9 ? 'conserve' : 'normal';
    else c.mode = c.baseMode;
  }
  if (!R.pits) return;
  if (!evalPitWant(R, c)) return;
  const two = !!(R.feat.twotire && c.st.twoTire && (c.me ? c.tires === 2 : left < R.laps * .4 && rng() < .5));
  c.twoStop = two;
  c.boost = '';
  if (c.pitState === 'none') {
    c.pitState = 'lane'; c.pitReq = false; c.stops++;
    c.pitDur = c.pitT = Math.max(1.5, R.pitLane * 0.25 + c.st.stop * (c.twoStop ? 0.5 : 1));
    ev.push({ type: 'pitIn', c });
  }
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

export function isExciting(R, evs = []) {
  if (!R || R.state !== 'racing') return null;
  const me = R.cars && R.cars[0];
  if (!me || me.out || me.done) return null;
  if (R.sc > 0) return 'Safety car';
  if (evs.some(e => e.type === 'sc' || ((e.type === 'contact' || e.type === 'spin' || e.type === 'wall' || e.type === 'dnf') && (e.c === me || e.a === me || e.b === me)))) return 'Incident';
  if (me.pitReq || me.pitT > 0 || (R.pits && me.wear >= 0.62)) return 'Pit window';
  if (Math.floor(me.p) >= R.laps - 1) return 'Final lap';
  if (R.cars.some(o => o !== me && onTrack(o) && Math.abs(gapOf(R, o, me)) < Math.max(me.v, 10))) return 'Close battle';
  return null;
}
