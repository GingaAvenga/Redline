// Race simulation: pure logic, no DOM. Each car is a 2D rigid body (physics.js) driven by an AI
// driver: it reads the track (geometry.js), plans a speed, picks a lateral target (racing line,
// passing lane, defence) and works throttle, brake and steering. Positions are also kept in track
// coordinates: race distance p (laps), arc length s and lateral offset d (meters from the centreline).
import { geo, lineAt, idx, pose, project, pitOffsetAt, surfaceAt } from './geometry.js';
import { buildSpec, maxCornerSpeed, stepVehicle, resolveCarCarCollision, resolveCarWallCollision, collectCarContacts, solveContactConstraints } from './physics.js';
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
    pitT: 0, pitDur: 0, pitReq: false, stops: 0, damage: 0, spinT: 0, cool: 0, sec: 0,
    done: false, ghost: false, laps: 0, finT: 0, lapStart: 0, lastLap: null, best: null, gridPos: 0, led: 0,
    noise: 1, form: 1, out: false, why: '', fuel: Infinity, energy: 1, p2p: 0, drsOn: false, drsArmed: 0, omOn: false, boost: '',
    yaw: 0, yawV: 0, lockT: 0, braking: false, offTrack: false, fire: 0, rec: 'none',
    defT: 0, defSide: 0, defMoved: false, diveT: 0, diveCool: 0, rubCool: 0, interlockCool: 0, draftT: 0,
    intent: 'CLEAN_AIR', intentT: 0, reactT: 0,
    drv: o.drv || { arch: 'Balanced', skill: .6, braking: .6, aggression: .55, composure: .6, patience: .6, consistency: .6, lineBias: 0 },
    rivalId: o.rivalId || null, policy: null,
    x: 0, y: 0, theta: 0, vx: 0, vy: 0, omega: 0, segIdx: 0,
    vLon: 0, vLat: 0, beta: 0, axLon: 0, frontSat: 0, rearSat: 0, surface: 'asphalt',
    _syncP: 0, _syncD: 0, _syncV: 0,
    recState: 'NORMAL', recT: 0, recLeg: 0, recLegT: 0, recTotalT: 0, stallT: 0,
    pitState: 'none', aiT: 0,
    wanderD: 0, wanderTgt: 0, wanderT: 0, paceBias: 0, paceT: 0, strNoise: 0, strNoiseTgt: 0, peekSide: (id % 2 ? 1 : -1),
    z: 0, vz: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0, isAirborne: false, landImp: 0, bottomImp: 0, fz: [0, 0, 0, 0], comp: [0, 0, 0, 0], alpha: [0, 0, 0, 0], wheelLock: [false, false, false, false], cornerDmg: [0, 1, 2, 3].map(() => ({ toe: 0, grip: 1, flat: false, detached: false })), interlockT: 0,
    steerBias: 0, latGripPen: 0, frontAeroLoss: 0, puncture: 0,
    in: { thr: 0, brk: 0, str: 0, rev: false } };
}

// How far toward the inside of each bend a car can run and still make the turn on full lock.
// Tight hairpins (Long Beach, Monaco) would otherwise send cars hugging the kerb into a corner they
// physically cannot turn, which reads as a spin. Positive d is the left of the direction of travel.
function insideLimits(G, veh, W) {
  const N = G.N, rNeed = veh.wb / Math.tan(veh.maxSteer) * 1.1, out = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let k = 0;
    for (let j = -3; j <= 3; j++) {
      const a = (i + j - 1 + N) % N, b = (i + j + 1 + N) % N;
      k += wrapA(G.ang[b] - G.ang[a]) / (2 * G.ds);
    }
    k /= 7;
    out[i] = Math.abs(k) < 1e-6 ? Infinity : Math.sign(k) * (1 / Math.abs(k) - rNeed);
  }
  return out;
}
const clampInside = (R, s, d) => {
  const lim = R.inMax[idx(R.G, s)];
  return lim > 0 ? Math.min(d, lim) : lim < 0 ? Math.max(d, lim) : d;
};

// player: {name,num,c1,c2,team, st, mode, auto, thr, tires, ballast}; ai: [{name,num,c1,c2,team, st}]
export function newRace(tier, track, player, ai, rng, opts = {}) {
  const G = geo(track), laps = raceLaps(tier, track), dim = CAR[tier.car] || { lm: 4.8, w: .45 };
  const L = dim.lm, W = L * dim.w, feat = tier.feat || {};
  const base = lapTime(tier, track), k = tier.vmax / 3.6, rateScale = Math.min(1, track.base / base);
  const veh = buildSpec(tier);
  const R = { tier: tier.id, tierDepth: tier.depth || 0, track: track.id, carKind: tier.car, openWheel: !!veh.openWheel, dur: DURABILITY[tier.car] || 1, G, L, W, feat, oval: track.type === 'oval', street: track.type === 'street',
    veh,
    scCar: null, scSpec: buildSpec({ car: 'gt', vmax: 270 }),
    telemetry: opts.telemetry ? createTelemetry(tier.car, veh) : null,
    wall: track.type === 'street' ? G.hw * 1.16 : track.type === 'oval' ? G.hw * 1.12 : track.type === 'kart' ? G.hw * 2.4 : G.hw * 2.8, trucks: [],
    draft: track.draft || (track.type === 'oval' ? 1.3 : 1),
    laps, base, k, rateScale, pits: tier.pits, drsZones: track.drsZones || [], wearLap: tier.wear * track.wear / laps, pitLane: track.pit * (base / track.base), crash: track.crash,
    stint: feat.fuel ? Math.max(2, laps * .42) : Infinity, t: 0, state: 'grid', leaderDone: false, order: [], cars: [], fastest: null,
    sc: 0, scName: track.type === 'oval' ? 'Caution' : 'Safety car', scProb: feat.draft ? .95 : track.type === 'oval' ? .85 : .8, scUsed: 0,
    dirty: track.type === 'oval' ? .015 : track.type === 'kart' ? .03 : .05 };
  R.inMax = insideLimits(G, R.veh, W);
  R.kCenter = new Float64Array(G.N);
  for (let i = 0; i < G.N; i++) {
    let kc = 0;
    for (let j = -2; j <= 2; j++) {
      const a = (i + j - 1 + G.N) % G.N, b = (i + j + 1 + G.N) % G.N;
      kc += wrapA(G.ang[b] - G.ang[a]) / (2 * G.ds);
    }
    R.kCenter[i] = kc / 5;
  }
  R.vCorner = new Float64Array(G.N);
  for (let i = 0; i < G.N; i++) {
    const lockLimited = 0.85 + 0.15 * Math.min(1, Math.abs(R.inMax[i]) / G.hw); // near full lock: tyres scrub, go in slower
    R.vCorner[i] = Math.min(G.v[i] * k, maxCornerSpeed(R.veh, G.ks[i], G.bank[i], 1.0)) * lockLimited;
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
    c.gridPos = i + 1;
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
const safeBrakeA = R => Math.max(4, (R.veh.mu0 || 1.2) * 9.81 * 0.6);
function followBuf(R, c) {
  const G = R.G;
  const lap1 = c.p < 0.35;
  const hairpin = G.cn[c.segIdx] > 0.45 || G.cn[idx(G, c.s + R.L * 3)] > 0.45;
  return R.L * (lap1 ? 1.85 : hairpin ? 1.45 : 1.15);
}
function laneClear(R, c, act, d, minG, maxG, ignore = null) {
  for (const o of act) {
    if (o === c || o === ignore) continue;
    const g = gapOf(R, o, c);
    if (g > minG && g < maxG && Math.abs(o.d - d) < R.W * 1.22) return false;
  }
  return true;
}
function pickPassLane(R, c, act, A, ag, lim, apex, idealD) {
  const passLim = (R.street || R.oval) ? lim - R.W * 0.35 : lim;
  const passGap = R.W * 1.45, minClr = R.W * 1.28;
  const goal = apex ? Math.sign(apex) * passLim * 0.85 : idealD;
  let bestD = null, bestScore = Infinity;
  for (const side of [1, -1]) {
    const raw = clamp(A.d + side * passGap, -passLim, passLim);
    if (Math.abs(raw - A.d) < minClr) continue;
    const outer = side > 0
      ? Math.max(raw, Math.min(passLim, Math.max(c.d, idealD)))
      : Math.min(raw, Math.max(-passLim, Math.min(c.d, idealD)));
    const cand = laneClear(R, c, act, outer, -R.L * 1.1, ag + R.L * 2.5, A) ? outer : raw;
    if (!laneClear(R, c, act, cand, -R.L * 1.1, ag + R.L * 2.5, A)) continue;
    const score = Math.abs(cand - goal) * 0.65 + Math.abs(cand - c.d) * 0.55;
    if (score < bestScore) { bestScore = score; bestD = cand; }
  }
  return bestD;
}

function syncIfTeleported(R, c) {
  if (Math.abs(c.p - c._syncP) > 1e-6 || Math.abs(c.d - c._syncD) > 1e-4 || Math.abs(c.v - c._syncV) > 1e-3) {
    c.s = (((c.p % 1) + 1) % 1) * R.G.L;
    const ps = pose(R.G, c.s, c.d);
    c.x = ps.x; c.y = ps.y; c.theta = ps.a + (c.yaw || 0);
    c.vx = Math.cos(c.theta) * c.v; c.vy = Math.sin(c.theta) * c.v; c.omega = c.yawV || 0;
    c.segIdx = idx(R.G, c.s);
    c.aiT = 0;
    c.think = 0;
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

// One physics substep for the whole field.
function sub(R, h, rng, ev) {
  const G = R.G, lim = G.hw - R.W * .55;
  R.t += h;
  const act = R.cars.filter(onTrack);
  if (R.sc > 0) scTick(R, act, h, ev);
  if (R.sc > 0 || R.trucks.length > 0) trucksTick(R, h, rng, ev);
  for (const c of act) c.s = (((c.p % 1) + 1) % 1) * G.L;

  for (const c of R.cars) {
    tickTimers(c, h);
    if (c.out) { stepRetired(R, c, h, ev); continue; }
    if (c.ghost) { stepCoolDown(R, c, h); continue; }
    if (c.spinT > 0) c.spinT -= h;
    if (c.intentT > 0) c.intentT = Math.max(0, c.intentT - h);
    if (c.reactT > 0) c.reactT = Math.max(0, c.reactT - h);
    if ((c.think -= h) <= 0) { c.think = .07 + (1 - c.drv.skill) * .07 + rng() * .03; think(R, c, act, rng, lim); }

    if (c.me && c.policy && !c.done && c.pitState === 'none') c.mode = evalPolicyMode(R, c);
    const pace = paceAndBoosts(R, c, h);
  if (c.back > 0) c.back -= h;
  if (c.lockT > 0) c.lockT = Math.max(0, c.lockT - h);
  if ((c.recState === 'NORMAL' || c.recState === 'REJOINING') && c.vLon < 2.0 && R.t > 3.0 && (R.sc <= 0 || c.in.thr > 0.15) && c.pitState !== 'box') {
    c.stallT += h;
  } else {
    c.stallT = 0;
  }

    // the driver updates inputs at 20 Hz (every substep while stopped in the pit box)
    c.aiT -= h;
    if (c.aiT <= 0 || c.pitState === 'box') {
      c.aiT = 0.05;
      const vd = planSpeed(R, c, act, pace, lim, rng);
      steer(R, c);
      pedals(R, c, vd, rng);
      recover(R, c, act, vd, rng, ev);
      pitLane(R, c, h, rng, ev);
    }
    stepCar(R, c, pace, act, h, rng, ev);
  }
  const onTrk = R.cars.filter(onTrack);
  resolve(R, onTrk, rng, ev);
  if (R.telemetry) recordTelemetry(R, onTrk);
}

function pacejkaPeakDeg(veh) {
  if (!veh) return 12;
  let bestA = 0, bestF = -1;
  for (let a = 0; a <= 0.6; a += 0.002) {
    const Ba = veh.B * a;
    const f = Math.sin(veh.C * Math.atan(Ba - veh.E * (Ba - Math.atan(Ba))));
    if (f > bestF) { bestF = f; bestA = a; }
  }
  return bestA * 180 / Math.PI;
}

export function createTelemetry(carClass, veh) {
  return {
    carClass: carClass || 'unknown',
    peakAlphaDeg: +pacejkaPeakDeg(veh).toFixed(2),
    logged: false,
    samples: 0,
    cornerSamples: 0,
    satSamples: 0,
    slipSumDeg: 0,
    peakSlipDeg: 0,
    avgSlipDeg: 0,
    satPct: 0,
    contactCount: 0,
    impSum: 0,
    avgImpulse: 0,
    maxImpulse: 0,
    rubCount: 0,
    wheelRubCount: 0,
    interlockCount: 0,
    airborneEvents: 0,
    maxZ: 0,
    damageEvents: { bentSusp: 0, aeroLoss: 0, puncture: 0, detachedWheel: 0 },
  };
}

function recordTelemetry(R, act) {
  const T = R.telemetry;
  if (!T || T.logged) return;
  for (const c of act) {
    if (c.out || c.pitState !== 'none') continue;
    const slipDeg = Math.max(Math.abs(c.alphaF || 0), Math.abs(c.alphaR || 0)) * 180 / Math.PI;
    T.samples++;
    T.slipSumDeg += slipDeg;
    if (slipDeg > T.peakSlipDeg) T.peakSlipDeg = slipDeg;
    const inCorner = Math.abs(R.G.signedK[c.segIdx] || 0) > 0.002 && c.v > 10;
    if (inCorner) {
      T.cornerSamples++;
      if (slipDeg > T.peakAlphaDeg) T.satSamples++;
    }
    if ((c.z || 0) > T.maxZ) T.maxZ = c.z;
    if (c.landImp > 0.4) T.airborneEvents++;
  }
  if (R.t >= 30 && !T.logged) {
    T.logged = true;
    T.avgSlipDeg = T.samples ? +(T.slipSumDeg / T.samples).toFixed(2) : 0;
    T.peakSlipDeg = +T.peakSlipDeg.toFixed(2);
    T.satPct = T.cornerSamples ? +((T.satSamples / T.cornerSamples) * 100).toFixed(1) : 0;
    T.avgImpulse = T.contactCount ? +(T.impSum / T.contactCount).toFixed(1) : 0;
    T.maxImpulse = +T.maxImpulse.toFixed(1);
    T.maxZ = +T.maxZ.toFixed(3);
    console.log('[TELEMETRY]', JSON.stringify({
      class: T.carClass,
      t: +R.t.toFixed(2),
      avgSlipDeg: T.avgSlipDeg,
      peakSlipDeg: T.peakSlipDeg,
      peakAlphaDeg: T.peakAlphaDeg,
      satPct: T.satPct,
      contactCount: T.contactCount,
      avgImpulse: T.avgImpulse,
      maxImpulse: T.maxImpulse,
      rubCount: T.rubCount,
      wheelRubCount: T.wheelRubCount,
      interlockCount: T.interlockCount,
      airborneEvents: T.airborneEvents,
      maxZ: T.maxZ,
      damageEvents: T.damageEvents,
    }));
  }
}

function tickTimers(c, h) {
  if (c.cool > 0) c.cool -= h;
  if (c.rubCool > 0) c.rubCool -= h;
  if (c.interlockCool > 0) c.interlockCool -= h;
  if (c.defT > 0) c.defT -= h;
  if (c.diveT > 0) c.diveT -= h;
  if (c.diveCool > 0) c.diveCool -= h;
}

// A retired car: coasts or slides to rest, then waits for recovery.
function stepRetired(R, c, h, ev) {
  const G = R.G;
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
    if (c.recT > 4) { clearWreck(R, c); ev.push({ type: 'truckClear', c }); } // no safety car: marshals push it clear
  }
}

// After the flag: cruise round on a cool-down lap, off the racing line, ignoring other cars.
function stepCoolDown(R, c, h) {
  const G = R.G;
  c.p += c.v * h / G.L; c.s = (((c.p % 1) + 1) % 1) * G.L; c.d += (c.tgt - c.d) * Math.min(1, h * 2);
  const ps = pose(G, c.s, c.d); c.x = ps.x; c.y = ps.y; c.theta = ps.a;
}

// Car pace this substep: corner profile × pace × tires × line penalty, plus slipstream and series boosts.
function paceAndBoosts(R, c, h) {
  const G = R.G;
  const i = idx(G, c.s), cn = G.cn[i], m = MODES[c.mode];
  let f = c.st.pace * c.form * c.noise * m.pace * (1 - tireLoss(c.wear)) * (1 - c.damage) * ((1 - cn) * c.st.top + cn * c.st.grip) * c.ballast;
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
  return { i, cn, m, f, b };
}

// Target speed: racing pace, braking horizon, safety car, traffic.
function planSpeed(R, c, act, { i, cn, f, b }, lim, rng) {
  const G = R.G;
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
  const gripK = (R.veh.mu0 || 1.5) * 0.7 * 9.81 * muEst; // margin for braking while turning in
  let vPlan = R.veh.vmax * f * (1 + b);
  const scale = muSqrt * f; // boosts (DRS, draft, push-to-pass) add straight-line speed, never cornering grip
  const holdDist = (c.intent === 'CLEAN_AIR' || c.intent === 'DRAFTING') ? 0 : Math.max(R.L * 8, c.v * 1.2);
  for (let k = nLook; k >= 0; k--) {
    const j = (c.segIdx + k) % G.N;
    const dist = k * G.ds;
    const laneD = holdDist > 0
      ? (dist <= holdDist ? c.tgt : G.line[j] + (c.tgt - G.line[j]) * Math.max(0, 1 - (dist - holdDist) / (R.L * 6)))
      : G.line[j] + (c.d - G.line[j]) * Math.max(0, 1 - dist / (R.L * 10));
    let baseCap = R.vCorner[j];
    const off = Math.abs(laneD - G.line[j]);
    if (off > 0.25 && G.ks[j] > 1e-4) {
      const kc = R.kCenter[j];
      const kOff = Math.abs(kc) / Math.max(0.35, 1 - kc * laneD);
      const kEff = G.ks[j] + (kOff - G.ks[j]) * Math.min(1, off / G.hw);
      if (kEff > G.ks[j]) baseCap *= Math.sqrt(G.ks[j] / kEff);
      if (G.cn[j] > 0.35) {
        baseCap *= 1 - 0.14 * ((G.cn[j] - 0.35) / 0.65) * Math.min(1, off / G.hw);
      }
    }
    const vCap = baseCap * scale;
    const aStep = Math.max(2, Math.min(aPlan, gripK * (1 + aeroK * vPlan * vPlan)));
    vPlan = Math.min(vCap, Math.sqrt(vPlan * vPlan + 2 * aStep * G.ds));
  }
  vd = Math.min(vd, vPlan);
  if (R.sc > 0) {
    const q = c === R.scLead ? R.scCar : c.scAhead;
    const wantGap = R.L * 2.15;
    if (q) {
      const g = (q.p - c.p) * R.G.L;
      if (g < wantGap && g > -R.L * 2) {
        vd = Math.min(vd, Math.max(q.v * 0.65, q.v - (wantGap - g) * 1.2));
      } else if (g >= wantGap) {
        const aSc = R.veh.maxBrakeG * 9.81 * 0.28;
        vd = Math.min(vd, Math.sqrt(q.v * q.v + 2 * aSc * (g - wantGap)));
      }
    } else if (c === R.scLead) {
      vd = Math.min(vd, R.k * .5);
    }
  }
  if (c.back > 0) vd *= .9;
  // Lower-consistency drivers occasionally miss a braking point slightly under pressure
  const underPressure = c.mode === 'push' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING';
  if (underPressure && (c.drv?.consistency ?? .6) < .75 && G.cn[idx(G, c.s + R.L * 3)] > .25 && rng() < (1 - (c.drv?.consistency ?? .6)) * .08) {
    vd *= 1.06;
  }
  // Predictive braking: project nearby cars forward along s
  const aSafe = safeBrakeA(R);
  const buf = followBuf(R, c);
  let bg = 1e9, blk = null;
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    if (g > 0 && g < R.L * 7 + c.v * 1.5 && g < bg && Math.abs(o.d - c.d) < R.W * 1.12) { bg = g; blk = o; }
  }
  if (blk) {
    const stopDist = c.v > blk.v ? (c.v * c.v - blk.v * blk.v) / (2 * aSafe) : 0;
    const dynGap = stopDist + buf;
    if (blk.v < 3.0 && c.recState === 'NORMAL') {
      c.tgt = blk.d >= 0 ? Math.max(-lim, blk.d - R.W * 1.6) : Math.min(lim, blk.d + R.W * 1.6);
      const minPass = bg < R.L * 1.02 ? 0 : 6.0;
      vd = Math.min(vd, Math.max(minPass, blk.v + (bg - R.L * 1.15) * 2.5));
    } else if (bg < dynGap) { // the fastest speed from which we can still settle in behind
      const cornerAhead = G.cn[c.segIdx] > 0.22 || G.cn[idx(G, c.s + R.L * 3)] > 0.22 || (R.oval && G.ks[c.segIdx] > 0.002);
      const latRate = Math.min(3.5, Math.max(1.8, c.v * 0.08));
      const minClrGap = R.oval ? R.L * 2.5 : R.L * 1.85;
      const minLatSep = R.oval ? R.W * 1.45 : R.W * 1.32;
      const clearing = R.sc <= 0 && c.recState === 'NORMAL' && c.p >= 0.35 && !cornerAhead && !blk.braking
        && bg > minClrGap
        && Math.abs(c.tgt - blk.d) >= minLatSep
        && Math.abs(c.tgt - blk.tgt) >= R.W * 1.25
        && Math.abs(c.tgt - blk.d) > Math.abs(c.d - blk.d)
        && laneClear(R, c, act, c.tgt, -R.L * 1.0, bg + R.L * 1.5, blk)
        && (R.W * 1.15 - Math.abs(c.d - blk.d)) / latRate + 0.15
           < (bg - R.L * 1.5) / Math.max(0.5, c.v - blk.v);
      if (!clearing) {
        vd = Math.min(vd, Math.sqrt(blk.v * blk.v + 2 * aSafe * Math.max(0, bg - buf)));
      }
    }
  }
  return vd;
}

const K_BETA = 0.65, K_OMEGA = 0.22; // steering damping on slip angle and yaw-rate error

// Pure-pursuit steering toward the chosen lateral target, damped against slides.
function steer(R, c) {
  const G = R.G;
  const Ld = Math.max(R.L * 1.4, Math.min(R.L * 4.5, c.v * 0.45));
  // Approach the target lane at a sane angle: at low speed the look-ahead is short, and aiming
  // straight at a far-off lane would swing the car sideways (and round, with power on).
  const want = c.pitState === 'none' ? clampInside(R, c.s + Ld, c.tgt) : c.tgt;
  const tp = pose(G, c.s + Ld, c.pitState === 'none' ? c.d + clamp(want - c.d, -Ld * 0.35, Ld * 0.35) : want);
  const alpha = wrapA(Math.atan2(tp.y - c.y, tp.x - c.x) - c.theta);
  const ppStr = Math.atan2(2 * R.veh.wb * Math.sin(alpha), Ld) / R.veh.maxSteer;
  const omegaRef = c.v * G.signedK[c.segIdx];
  const kBeta = 0.48 + (c.drv?.composure ?? 0.6) * 0.12;
  const pushSlip = Math.abs(c.beta || 0) > 0.05 && Math.abs(c.beta || 0) < 0.28
    ? Math.sign(c.beta) * 0.08 * (1 - (c.drv?.composure ?? 0.6))
    : 0;
  const rawStr = ppStr - kBeta * (c.beta || 0) - K_OMEGA * ((c.omega || 0) - omegaRef) + pushSlip;
  c.in.str = clamp(rawStr + (c.recState === 'NORMAL' && c.pitState === 'none' ? c.strNoise : 0), -1, 1);
  c.in.rev = false;
}

// Throttle and brake: feed-forward throttle, threshold braking modulated by skill and series.
function pedals(R, c, vd, rng) {
  const vErr = vd - c.v;
  if (vErr > 0.55) {
    c.in.thr = 1.0;
    c.in.brk = 0;
  } else if (vErr >= -0.5) {
    c.in.thr = clamp(0.55 + vErr * 0.82, 0, 1);
    c.in.brk = 0;
  } else {
    c.in.thr = 0;
    // Threshold braking: modulate around peak grip just below frontSat = 1.0
    const rawDemand = clamp(-vErr / Math.max(1.5, R.k * 0.03), 0, 1); // tight gain: track the braking curve, don't trail it
    const gripEst = (1 - tireLoss(c.wear) * 0.5) * (c.surface !== 'asphalt' ? 0.72 : 1.0);
    const tierPrec = clamp((R.tierDepth || 0) / 5, 0, 1);
    const drvPrec = clamp(((c.drv?.skill ?? .6) + (c.drv?.braking ?? .6) + (c.drv?.consistency ?? .6)) / 3, 0.2, 1);
    const prec = 0.45 * tierPrec + 0.55 * drvPrec;
    const brkVar = 1 + ((c.noise || 1) - 1) * 0.6 + ((c.drv?.braking ?? .6) - 0.6) * 0.12;
    const press = (c.mode === 'push' ? 0.14 : 0) + (c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING' ? 0.08 : 0);
    const overshoot = (1 - prec) * (0.28 + press * 1.4);
    const sat = c.frontSat || 0;
    let peakBrk = rawDemand * brkVar * clamp(0.86 + prec * 0.10, 0.78, 0.96) * clamp(gripEst, 0.65, 1.0);
    if (sat > 0.92) peakBrk *= clamp(1 - (sat - 0.92) * (1.6 + prec * 1.4), 0.55, 1.0);
    if (rng() < overshoot * 0.35 && rawDemand > 0.55) peakBrk = Math.min(1.0, peakBrk + 0.18 + overshoot * 0.25);
    // Trail-brake release: the front tyres can't brake hard and steer hard at once.
    const lock = Math.abs(c.in.str || 0);
    if (lock > 0.45) peakBrk *= clamp(1 - (lock - 0.45) * 1.3, 0.3, 1);
    c.in.brk = clamp(peakBrk, 0, 1);
  }
  if (c.in.thr > 0 && (c.rearSat || 0) > 0.92) { // traction control, launches included
    const tcGain = Math.abs(c.in.str || 0) > 0.08 ? 0.78 : 0.55;
    const tcFloor = Math.abs(c.in.str || 0) > 0.08 ? 0.22 : 0.35;
    c.in.thr *= clamp(1 - tcGain * (c.rearSat - 0.92) / 0.20, tcFloor, 1);
  }
}

// Spin and stall recovery: out of control -> recovering (reverse/forward shuffle) -> rejoining.
function recover(R, c, act, vd, rng, ev) {
  const G = R.G;
  // Recovery state machine transitions
  if (c.recState === 'NORMAL') {
    if (c.pitState === 'none' && (Math.abs(c.beta || 0) > 0.70 || Math.abs(c.omega || 0) > 3.2 || Math.abs(c.yaw || 0) > 1.35) && c.v > 4) {
      c.recState = 'OUT_OF_CONTROL';
      if (c.cool <= 0) { c.cool = 6; ev.push({ type: 'spin', c }); }
    } else if (c.stallT > 0.8) {
      c.recState = 'RECOVERING';
      c.recLeg = 0; c.recLegT = 0; c.recTotalT = 0;
    }
  }

  // Marshals: a car that has been stuck (spun, beached, wedged on a barrier) for a long time is
  // towed back to the edge of the track facing the right way. It loses the time, not the race.
  if (c.recState === 'NORMAL' && !c.offTrack && c.v > 8) c.stuckT = 0;
  else if (c.recState !== 'NORMAL' || c.stallT > 0 || (c.offTrack && c.v < 12)) c.stuckT = (c.stuckT || 0) + 0.05;
  if (c.stuckT > 20 && (c.v < 3 || c.stuckT > 30)) {
    const edge = Math.sign(c.d || 1) * G.hw * 0.6, ps = pose(G, c.s, edge);
    const vTow = R.oval ? 14 : 6;
    Object.assign(c, { d: edge, tgt: edge, x: ps.x, y: ps.y, theta: ps.a, yaw: 0, vx: Math.cos(ps.a) * vTow, vy: Math.sin(ps.a) * vTow, v: vTow, omega: 0, yawV: 0, stuckT: 0, stallT: -3, recState: 'NORMAL' });
    ev.push({ type: 'towed', c });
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
    // Stuck facing the wrong way: after a few seconds of shuffling the driver pivots the car round
    // on the spot (a slow three-point turn, abstracted) instead of shuffling forever.
    if (c.recTotalT > 4 && c.v < 3) {
      c.theta += clamp(-(c.yaw || 0), -1, 1) * 0.9 * 0.05;
      c.omega = 0;
    }
    if (Math.abs(c.yaw || 0) < 0.65 && (c.v > 3.0 || (c.recTotalT >= 1.5 && c.recLeg === 1 && c.vLon > 1.5) || c.recTotalT > 4)) {
      c.recState = 'REJOINING';
      c.stallT = 0;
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
}

// Pit decisions and the physical pit lane: entry, speed limit, box, exit.
function pitLane(R, c, h, rng, ev) {
  const G = R.G, omegaRef = c.v * G.signedK[c.segIdx];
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
    c.in.str = clamp(ppPit - K_BETA * (c.beta || 0) - K_OMEGA * ((c.omega || 0) - omegaRef), -1, 1);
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
        c.steerBias = 0;
        c.latGripPen = 0;
        if (c.cornerDmg) for (const d of c.cornerDmg) { d.toe = 0; d.grip = 1; d.flat = false; d.detached = false; }
        c.frontAeroLoss = 0;
        c.puncture = 0;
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

// Integrate the car, collide with barriers, map back to track coordinates, and score the lap.
function stepCar(R, c, { m, f, b }, act, h, rng, ev) {
  const G = R.G;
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
  if (wRes.hit && wRes.imp > R.veh.mass * 7.2 && c.cornerDmg) {
    const cosT = Math.cos(c.theta), sinT = Math.sin(c.theta);
    const dx = wRes.px - c.x, dy = wRes.py - c.y;
    const lx = dx * cosT + dy * sinT, ly = -dx * sinT + dy * cosT;
    const idx = (lx >= 0 ? 0 : 2) + (ly >= 0 ? 0 : 1);
    const d = c.cornerDmg[idx];
    const sev = wRes.imp / (R.veh.mass * 12);
    d.grip = Math.max(0.35, d.grip - sev * 0.25);
    d.toe = Math.max(-0.08, Math.min(0.08, d.toe + (ly >= 0 ? -1 : 1) * sev * 0.02));
    if (sev > 0.9) d.flat = true;
    if (sev > 2.0 && !d.detached) {
      d.detached = true;
      if (!c.out) retire(R, c, 'Detached wheel', rng, ev);
    }
  }
  if (c.landImp > 0.4 || c.bottomImp > 0.35) ev.push({ type: 'landing', c, imp: Math.max(c.landImp, c.bottomImp), bottom: c.bottomImp > 0.35, s: c.s, d: c.d });
  if (Math.abs(c.omega) > 2.6) c.spinT = Math.max(c.spinT, 0.5);
  if (wRes && wRes.hit && wRes.imp > R.veh.mass * 1.5) {
    const imp = Math.min(1, wRes.imp / (R.veh.mass * 30));
    c.damage = Math.min(0.2, c.damage + imp * 0.08);
    // Big hits usually end the race; tougher cars (stock, GT) shrug off more of them.
    const fatal = imp > 0.65 && rng() < clamp((imp - 0.65) / 0.35, 0, 1) ** 2 / R.dur;
    if (fatal && c.fire === 0) c.fire = 0.7 + rng() * 0.3;
    if (fatal && !c.out) retire(R, c, 'Crash', rng, ev);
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

// Decide where on the track to be: racing line, a passing lane, or making room.
function think(R, c, act, rng, lim) {
  const G = R.G;
  if (c.spinT > 0) { c.intent = 'AVOIDING'; c.tgt = Math.sign(c.d || 1) * lim; return; }
  const look = c.s + R.L * (2.6 + c.drv.skill * 1.2);
  const lookCn = G.cn[idx(G, look)];
  let tgt = R.sc > 0
    ? lineAt(G, look)
    : lineAt(G, look) + c.drv.lineBias * G.hw * (lookCn > 0.2 ? 1.0 : 0.55) + c.wanderD;
  let A = null, ag = 1e9, lapper = false, haz = null, hg = 1e9; c.threat = false;
  const aSafe = safeBrakeA(R), buf = followBuf(R, c);
  const passScan = c.p < 0.35 ? R.L * 6 : Math.max(R.L * 6, R.L * 4 + c.v * 1.15);
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    const latWin = g < R.L * 6 ? R.W * 2.0 : R.W * 1.35;
    if (g > 0 && g < passScan && g < ag && Math.abs(o.d - c.d) < latWin) { A = o; ag = g; }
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
    if (Math.abs(g) >= R.L * (R.sc > 0 ? 1.05 : .97)) continue;
    beside = true;
    if (g > 0) besideAhead = true;
    const sideMargin = R.openWheel ? R.W * 1.65 : R.W * 1.3;
    if (o.d >= c.d) hi = Math.min(hi, o.d - sideMargin); else lo = Math.max(lo, o.d + sideMargin); // leave a little air beside
    if (R.openWheel && Math.abs(o.d - c.d) < R.W * 1.15 && Math.abs(g) < R.L * 0.85 && c.intent !== 'ATTACK_INSIDE' && c.intent !== 'ATTACK_OUTSIDE') {
      c.back = Math.max(c.back, 0.12); // slight flinch/lift reflex when open wheels get dangerously close
    }
  }
  // Hairpins: nobody can run further inside than full lock allows, so a car caught there tucks in behind.
  const inLim = R.inMax[idx(G, c.s + R.L * 2)];
  if (inLim > 0) hi = Math.min(hi, inLim); else if (inLim < 0) lo = Math.max(lo, inLim);

  const dv = A ? Math.max(0, c.v - A.v) : 0;
  const stopDist = dv > 0 ? (c.v * c.v - A.v * A.v) / (2 * aSafe) : 0;
  const pullOutGap = Math.max(R.L * 2.5, stopDist + buf + dv * 1.1 + R.L * 1.8);
  const closing = !!A && (c.v > A.v + 0.35 || c.vFree > A.v * 1.003);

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
  } else if (c.intentT <= 0 || (c.p >= 0.35 && (c.intent === 'CLEAN_AIR' || c.intent === 'DRAFTING') && closing && ag <= pullOutGap)) {
    c.intentT = 0.15 + rng() * 0.10;
    if (A && ag < passScan) {
      const defWide = A.intent === 'DEFENDING' || A.defT > 0 || (best > .25 && Math.abs(A.d - apex) > R.W * 0.9);
      if (defWide && best > .22 && ag < R.L * 3.0) {
        c.intent = 'SWITCHBACK';
        tgt = apex ? Math.sign(apex) * lim * .65 : lineAt(G, look);
      } else if ((c.p >= 0.35 && closing && ag <= pullOutGap) || ag < R.L * 1.9) {
        const passD = pickPassLane(R, c, act, A, ag, lim, apex, tgt);
        if (passD !== null) {
          tgt = passD;
          const insideSign = Math.sign(apex || lineAt(G, look) || 1);
          if (best <= .22) c.intent = 'PEEKING';
          else c.intent = Math.sign(tgt) === insideSign ? 'ATTACK_INSIDE' : 'ATTACK_OUTSIDE';
        } else {
          c.intent = 'DRAFTING';
          tgt = A.d + clamp(c.wanderD * 0.65, -R.W * 0.7, R.W * 0.7);
        }
        if (!R.oval && c.diveCool <= 0 && best > .32 && ag < R.L * 2.2 && G.cn[idx(G, c.s + R.L * 3)] > .25 && c.mode !== 'conserve' && c.diveT <= 0) {
          const diveChance = (agg * .50 + (c.drv?.skill ?? .6) * .15 + (c.drv.arch === 'Late Braker' ? .22 : 0) - pat * .20) * (1 - c.wear * .5);
          if (passD !== null && rng() < diveChance) { c.diveT = 1.1; c.diveCool = 15 / R.rateScale; }
        }
      } else if (ag < R.L * 5.5) {
        c.intent = 'DRAFTING';
        tgt = A.d + clamp(c.wanderD * 0.65, -R.W * 0.7, R.W * 0.7);
      } else {
        c.intent = 'CLEAN_AIR';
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
    const passD = pickPassLane(R, c, act, A, ag, lim, apex, tgt);
    if (passD !== null) tgt = passD;
  } else if (c.intent === 'SWITCHBACK') {
    tgt = apex ? Math.sign(apex) * lim * .65 : lineAt(G, look);
  }

  if (lo > hi) { c.tgt = c.d; c.back = .5; return; }
  c.tgt = Math.max(lo, Math.min(hi, tgt));
}

// Impulse car-car collision resolution with 2-point clipped manifolds and 4-iteration sequential impulses.
function resolve(R, act, rng, ev) {
  const halfL = R.L * 0.5, halfW = R.W * 0.5, mass = R.veh.mass, Iz = R.veh.Iz;
  const T = R.telemetry;
  const contacts = [];
  const preOmega = new Map();
  for (let i = 0; i < act.length; i++) preOmega.set(act[i].id, act[i].omega);

  for (let a = 0; a < act.length; a++) {
    for (let b = a + 1; b < act.length; b++) {
      const x = act[a], y = act[b];
      if (Math.hypot(x.x - y.x, x.y - y.y) > R.L * 1.4) continue;
      const c = collectCarContacts(x, y, halfL, halfW, mass, Iz, mass, Iz, { openWheel: R.openWheel, carKind: R.carKind });
      if (c) contacts.push(c);
    }
  }
  if (R.sc > 0 && R.scCar) {
    for (let a = 0; a < act.length; a++) {
      const x = act[a];
      if (Math.hypot(x.x - R.scCar.x, x.y - R.scCar.y) > R.L * 1.4) continue;
      const c = collectCarContacts(x, R.scCar, halfL, halfW, mass, Iz, R.scSpec.mass, R.scSpec.Iz, { openWheel: false });
      if (c) { c.isSc = true; contacts.push(c); }
    }
  }
  if (!contacts.length) return;

  const results = solveContactConstraints(contacts, 4);
  for (let k = 0; k < results.length; k++) {
    const res = results[k];
    if (contacts[k].isSc) continue;
    const x = res.a, y = res.b;
    const wx = preOmega.get(x.id) ?? x.omega;
    const wy = preOmega.get(y.id) ?? y.omega;
    if (T) {
      T.contactCount++;
      T.impSum += res.jn;
      if (res.jn > T.maxImpulse) T.maxImpulse = res.jn;
    }
    if (res.contactKind !== 'wheelRub' && res.contactKind !== 'wheelInterlock') {
      // A rigid-body corner impulse overstates yaw: real tyres and drivers soak up light contact.
      // Keep only part of the yaw kick, less for rubs and for cars built to lean on each other.
      const keep = clamp(res.jn / (mass * 8), 0.1, 0.8) / R.dur;
      x.omega = wx + (x.omega - wx) * Math.min(1, keep);
      y.omega = wy + (y.omega - wy) * Math.min(1, keep);
    } else {
      x.omega = clamp(x.omega, -6, 6);
      y.omega = clamp(y.omega, -6, 6);
    }
    x.yawV = x.omega; y.yawV = y.omega;
    if (Math.abs(x.omega) > 2.6) x.spinT = Math.max(x.spinT, 0.5);
    if (Math.abs(y.omega) > 2.6) y.spinT = Math.max(y.spinT, 0.5);

    if (res.contactKind === 'wheelRub') {
      if (x.rubCool <= 0 && y.rubCool <= 0) {
        x.rubCool = y.rubCool = 0.35;
        if (T) T.wheelRubCount++;
        ev.push({ type: 'wheelRub', a: x, b: y, s: x.s, d: (x.d + y.d) * 0.5 });
        if (res.jn < mass * 2.8 && rng() < 0.35) {
          const victim = rng() < 0.5 ? x : y;
          victim.steerBias = clamp((victim.steerBias || 0) + (rng() < 0.5 ? 1 : -1) * (0.04 + rng() * 0.05), -0.14, 0.14);
          victim.latGripPen = clamp((victim.latGripPen || 0) + 0.05 + rng() * 0.05, 0, 0.25);
          if (T) T.damageEvents.bentSusp++;
        }
      }
    } else if (res.contactKind === 'wheelInterlock') {
      if (x.interlockCool <= 0 && y.interlockCool <= 0) {
        x.interlockCool = y.interlockCool = 0.45;
        if (T) T.interlockCount++;
        ev.push({ type: 'interlock', a: x, b: y, s: x.s, d: (x.d + y.d) * 0.5, launched: res.launched || null });
        if (res.jn >= mass * 2.0 && x.cool <= 0 && y.cool <= 0) {
          const tier = res.jn > mass * 5.0 ? 'shunt' : 'shove';
          const sev = clamp(res.jn / (mass * 10), 0.25, 1);
          x.cool = y.cool = 6;
          ev.push({ type: 'contact', a: x, b: y, sev, tier, kind: 'impact' });
        }
        const victim = res.trailing || y;
        if (res.jn >= mass * 4.5) {
          if (rng() < 0.45 / R.dur) {
            if (T) T.damageEvents.detachedWheel++;
            retire(R, victim, 'Detached wheel', rng, ev);
          } else {
            victim.puncture = 1;
            if (T) T.damageEvents.puncture++;
          }
        } else if (res.jn >= mass * 2.0) {
          victim.frontAeroLoss = clamp((victim.frontAeroLoss || 0) + 0.18 + rng() * 0.15, 0, 0.5);
          if (T) T.damageEvents.aeroLoss++;
          ev.push({ type: 'aeroLoss', c: victim, s: victim.s, d: victim.d });
        }
      }
    } else if (res.jn < mass * 2.5) {
      if (x.rubCool <= 0 && y.rubCool <= 0) {
        x.rubCool = y.rubCool = 0.35;
        if (T) T.rubCount++;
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
      if (tier === 'shunt' && sev > 0.75 && rng() < 0.4 * Math.sqrt(y.st.safe) / R.dur ** 2) { // stock cars are built to rub
        retire(R, y, 'Crash', rng, ev);
      } else if (sev > 0.5) {
        maybeCaution(R, 0.25, rng, ev);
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
// Safety car: physical GT pace car + deterministic single-file queue behind the leader.
export function deploySafetyCar(R, ev = []) {
  if (R.sc > 0) return;
  const G = R.G;
  const lead = R.cars.filter(c => !c.out && !c.done).sort((a, b) => b.p - a.p)[0];
  if (!lead) return;
  R.sc = 1; R.scT = 0; R.scPhase = 'gather'; R.scUsed++;
  const s = (lead.s + R.L * 3.2) % G.L;
  const d = lineAt(G, s);
  const ps = pose(G, s, d);
  const v0 = Math.min(Math.max(lead.v, 15), R.k * 0.5);
  R.scCar = {
    x: ps.x, y: ps.y, theta: ps.a,
    vx: Math.cos(ps.a) * v0, vy: Math.sin(ps.a) * v0, omega: 0,
    s, d, p: lead.p + (R.L * 3.2) / G.L, segIdx: idx(G, s),
    v: v0, vLon: v0, vLat: 0, beta: 0, axLon: 0, ayLat: 0, alphaF: 0, alphaR: 0,
    z: 0, vz: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0, isAirborne: false, landImp: 0,
    braking: false, steerBias: 0, latGripPen: 0, frontAeroLoss: 0, puncture: 0, interlockT: 0,
    in: { thr: 0, brk: 0, str: 0, rev: false },
  };
  ev.push({ type: 'sc', name: R.scName });
}

function stepSafetyCar(R, lead, h) {
  const G = R.G, sc = R.scCar, spec = R.scSpec;
  if (!sc || !spec) return;
  let vTgt = Math.min(R.k * 0.50, spec.vmax * 0.65);
  if (lead) {
    const gLead = (sc.p - lead.p) * G.L;
    if (gLead > R.L * 6.0) vTgt *= 0.82;
    else if (gLead < R.L * 2.2) vTgt *= 1.12;
  }
  const nLook = Math.min(40, Math.floor(G.N * 0.25));
  const aPlan = Math.max(2, spec.maxBrakeG * 9.81 * 0.55);
  let vPlan = vTgt;
  for (let k = nLook; k >= 0; k--) {
    const j = (sc.segIdx + k) % G.N;
    const vCap = maxCornerSpeed(spec, G.ks[j], G.bank[j], 0.82);
    vPlan = Math.min(vCap, Math.sqrt(vPlan * vPlan + 2 * aPlan * G.ds));
  }
  const vd = Math.min(vTgt, vPlan);
  const Ld = Math.max(R.L * 1.8, sc.v * 0.5);
  const tp = pose(G, sc.s + Ld, clampInside(R, sc.s + Ld, lineAt(G, sc.s + Ld)));
  const alpha = wrapA(Math.atan2(tp.y - sc.y, tp.x - sc.x) - sc.theta);
  const ppStr = Math.atan2(2 * spec.wb * Math.sin(alpha), Ld) / spec.maxSteer;
  const omegaRef = sc.v * G.signedK[sc.segIdx];
  sc.in.str = clamp(ppStr - 0.65 * (sc.beta || 0) - 0.22 * ((sc.omega || 0) - omegaRef), -1, 1);
  sc.in.rev = false;
  const vErr = vd - sc.v;
  sc.in.thr = vErr > 0.5 ? 0.85 : vErr >= -0.5 ? clamp(0.45 + vErr * 0.7, 0, 0.85) : 0;
  sc.in.brk = vErr < -0.5 ? clamp((-vErr - 0.5) / 8, 0, 0.85) : 0;
  sc.braking = sc.in.brk > 0.25;

  stepVehicle(sc, spec, h, {
    surface: surfaceAt(G, sc.s, sc.d, sc.segIdx, false),
    muScale: 1.0,
    bankRad: G.bank[sc.segIdx],
    bankSign: Math.sign(G.signedK[sc.segIdx]),
    trackNx: G.nx[sc.segIdx],
    trackNy: G.ny[sc.segIdx],
    kappa: G.ks[sc.segIdx],
  });
  resolveCarWallCollision(sc, R.L * 0.5, R.W * 0.5, spec.mass, spec.Iz, G, R.wall, false);
  const prevS = sc.s;
  const proj = project(G, sc.x, sc.y, sc.segIdx);
  sc.segIdx = proj.segIdx; sc.s = proj.s; sc.d = proj.d;
  let deltaS = proj.s - prevS;
  if (deltaS < -G.L * 0.5) deltaS += G.L;
  else if (deltaS > G.L * 0.5) deltaS -= G.L;
  sc.p += deltaS / G.L;
  sc.yaw = wrapA(sc.theta - proj.heading);
  if (sc.v < 4 && R.scT > 2) {
    const ps = pose(G, sc.s, lineAt(G, sc.s));
    sc.x = ps.x; sc.y = ps.y; sc.theta = ps.a;
    sc.vx = Math.cos(ps.a) * 12; sc.vy = Math.sin(ps.a) * 12; sc.omega = 0;
  }
}

function scTick(R, act, h, ev) {
  const G = R.G, train = act.filter(c => !c.done).sort((a, b) => b.p - a.p), lead = train[0];
  R.scT += h; R.scLead = lead || null;
  if (R.scCar) stepSafetyCar(R, lead, h);
  for (let i = 0; i < train.length; i++) {
    train[i].scAhead = i === 0 ? null : train[i - 1];
  }
  if (!lead) return;
  if (R.scPhase === 'gather') {
    const same = train.filter(c => c.p > lead.p - 1);
    const bunched = same.every((c, i) => i === 0 || (same[i - 1].p - c.p) * G.L < R.L * 5);
    const wrecksClear = R.cars.every(c => c.rec !== 'wait' && c.rec !== 'work');
    if ((bunched && wrecksClear) || R.scT > R.base * 5.5) {
      for (const c of R.cars) if (c.rec === 'wait' || c.rec === 'work') clearWreck(R, c);
      for (const tr of R.trucks) tr.state = 'return';
      R.scPhase = 'in'; R.scEnd = lead.p + .7; ev.push({ type: 'scIn' });
    }
  } else if (lead.p >= R.scEnd) { R.sc = 0; R.scLead = null; R.scCar = null; ev.push({ type: 'scEnd' }); }
}

// Drag a wreck just beyond the barrier line so it no longer sits on the racing surface.
function clearWreck(R, c) {
  const G = R.G, wall = (c.d >= 0 ? G.wallPos?.[c.segIdx] : G.wallNeg?.[c.segIdx]) ?? R.wall;
  c.d = Math.sign(c.d || 1) * wall * 1.08;
  const cp = pose(G, c.s, c.d); c.x = cp.x; c.y = cp.y;
  c.v = 0; c.vx = 0; c.vy = 0; c.omega = 0; c.yawV = 0;
  c.fire = Math.min(c.fire, 0.12); c.rec = 'done';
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
        clearWreck(R, tgt);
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
  deploySafetyCar(R, ev);
}
function checkEnd(R, ev) {
  if (R.state === 'racing' && R.cars.every(c => c.done || c.out)) {
    for (const c of R.cars) {
      if (c.out) {
        c.v = 0; c.vx = 0; c.vy = 0; c.omega = 0; c.yawV = 0;
        if (c.rec === 'wait' || c.rec === 'work') { clearWreck(R, c); ev.push({ type: 'truckClear', c }); }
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
  const severeDmg = (c.latGripPen || 0) > 0.07 || Math.abs(c.steerBias || 0) > 0.06 || (c.puncture || 0) > 0 || (c.frontAeroLoss || 0) > 0.15;
  return fuelOut || (c.me
    ? meWant
    : (c.wear >= c.thr * sc && c.wear + left * R.wearLap > .85 * sc) || c.damage > .04 || severeDmg);
}

function cross(R, c, ev, rng) {
  const L = Math.floor(c.p);
  if (L >= 1) {
    c.sec = 0;
    const lt = R.t - c.lapStart;
    c.lastLap = lt; if (c.best == null || lt < c.best) c.best = lt;
    if (!c.done) {
      if (!R.fastest || lt < R.fastest.t) R.fastest = { id: c.id, t: lt, lap: L }; // fastest lap of the race
      if (R.cars.every(o => o === c || o.out || o.p <= c.p)) c.led++;             // leading as this lap is completed
      ev.push({ type: 'lap', c, lt });
    }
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
  if (me.pitReq || me.pitState !== 'none' || (R.pits && me.wear >= 0.62)) return 'Pit window';
  if (Math.floor(me.p) >= R.laps - 1) return 'Final lap';
  if (R.cars.some(o => o !== me && onTrack(o) && Math.abs(gapOf(R, o, me)) < Math.max(me.v, 10))) return 'Close battle';
  return null;
}
