// Race simulation: pure logic, no DOM. Each car is a 2D rigid body (physics.js) driven by an AI
// driver: it reads the track (geometry.js), plans a speed, picks a lateral target (racing line,
// passing lane, defence) and works throttle, brake and steering. Positions are also kept in track
// coordinates: race distance p (laps), arc length s and lateral offset d (meters from the centreline).
import { geo, lineAt, idx, pose, project, pitOffsetAt, surfaceAt, surfaceHeightAt, kerbColliderAt } from './geometry.js';
import { buildSpec, maxCornerSpeedTrig, stepVehicle, resolveCarCarCollision, resolveCarWallCollision, collectCarContacts, solveContactConstraints } from './physics.js';
import { CAR } from './data.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const wrapA = a => { a = (a + Math.PI) % (2 * Math.PI); return a < 0 ? a + Math.PI : a - Math.PI; };

const MODES = {
  conserve: { pace: .96, wear: .65, risk: .6 },
  normal:   { pace: 1,   wear: 1,   risk: 1 },
  push:     { pace: 1.03, wear: 1.7, risk: 1.9 },
};
const DURABILITY = { kart: .78, formula: .72, gp: .70, indy: .74, gt: 1.05, proto: .95, hyper: .95, stock: 1.35, truck: 1.40 };
const modeAgg = c => Math.max(.1, Math.min(1, (c.drv?.aggression ?? .55) + (c.mode === 'push' ? .22 : c.mode === 'conserve' ? -.28 : 0)));
const tireLoss = w => .06 * w + .75 * Math.max(0, w - .65) ** 2;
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
    z: 0, vz: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0, isAirborne: false, landImp: 0, bottomImp: 0, rollImp: 0, fz: [0, 0, 0, 0], comp: [0, 0, 0, 0], alpha: [0, 0, 0, 0], wheelLock: [false, false, false, false], wheelSpin: [false, false, false, false], slipPower: [0, 0, 0, 0], cornerDmg: [0, 1, 2, 3].map(() => ({ toe: 0, grip: 1, flat: false, detached: false, tethered: true })), interlockT: 0,
    tireDirt: [0, 0, 0, 0], tireDirtKind: ['dirt', 'dirt', 'dirt', 'dirt'], wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'], wheelGroundZ: [0, 0, 0, 0], spillCool: 0,
    steerBias: 0, latGripPen: 0, frontAeroLoss: 0, rearAeroLoss: 0, puncture: 0,
    passSide: 0, passSideT: 0, laneOff: 0, laneOffTgt: 0, laneSlope: 0, _lastTgt: 0, _extTgt: false,
    tgtSmooth: 0, vd: 0, vdSmooth: 0, vdPrev: 0, vdDropSmooth: 0, brkOverT: 0, brkOverAmt: 0,
    stuckT: 0, errT: 0, errCool: 0, errKind: '', frontSatSmooth: 0, pitYieldT: 0,
    in: { thr: 0, brk: 0, str: 0, rev: false },
    inCmd: { thr: 0, brk: 0, str: 0, rev: false } };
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
    spills: [], nextSpillId: 1, trackType: track.type,
    dirty: track.type === 'oval' ? .015 : track.type === 'kart' ? .03 : .05 };
  R.inMax = insideLimits(G, R.veh, W);
  R.kCenter = new Float64Array(G.N);
  const rawKc = new Float64Array(G.N);
  for (let i = 0; i < G.N; i++) {
    const a = (i - 1 + G.N) % G.N, b = (i + 1) % G.N;
    rawKc[i] = wrapA(G.ang[b] - G.ang[a]) / (2 * G.ds);
  }
  const gw5 = [1, 4, 6, 4, 1];
  for (let i = 0; i < G.N; i++) {
    let kc = 0;
    for (let j = -2; j <= 2; j++) kc += rawKc[(i + j + G.N) % G.N] * gw5[j + 2];
    R.kCenter[i] = kc / 16;
  }
  R.kLocal = new Float64Array(G.N);
  R.lockLim = new Float64Array(G.N);
  R.alphaPeak = R.veh.alphaPeak || 0.14;
  const rawKLoc = new Float64Array(G.N);
  for (let i = 0; i < G.N; i++) {
    const jNext = (i + 1) % G.N, jPrev = (i - 1 + G.N) % G.N;
    const headA = Math.atan2(G.ry[jNext] - G.ry[i], G.rx[jNext] - G.rx[i]);
    const headB = Math.atan2(G.ry[i] - G.ry[jPrev], G.rx[i] - G.rx[jPrev]);
    rawKLoc[i] = Math.abs(wrapA(headA - headB)) / G.ds;
    R.lockLim[i] = 0.85 + 0.15 * Math.min(1, Math.abs(R.inMax[i]) / G.hw); // near full lock: tyres scrub, go in slower
  }
  const gw3 = [1, 2, 1];
  for (let i = 0; i < G.N; i++) {
    let kl = 0;
    for (let j = -1; j <= 1; j++) kl += rawKLoc[(i + j + G.N) % G.N] * gw3[j + 1];
    const kTight = kl / 4;
    R.kLocal[i] = kTight > 0.022 ? Math.max(G.ks[i], kTight) : G.ks[i];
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
  for (const c of R.cars) { c.fuel = R.stint * c.st.fuel; c.energy = c.st.ers; c.p2p = feat.p2p && !R.oval ? c.st.p2p : 0; c.form = 1 + gauss(rng) * (0.014 + c.st.noise * 0.4);
    const day = rng(); if (day < .1) c.form *= .982; else if (day > .93) c.form *= 1.015; } // off weekends and hero weekends
  return R;
}

// Grid from a short qualifying run: pace plus a little luck. Two columns, staggered.
export function grid(R, rng) {
  const q = c => c.st.pace * c.form * (.5 * c.st.grip + .5 * c.st.top) * c.ballast * (1 + gauss(rng) * .02);
  R.cars.map(c => ({ c, k: q(c) })).sort((a, b) => b.k - a.k).forEach(({ c }, i) => {
    c.gridPos = i + 1;
    c.p = -(1.4 + i * 1.9) * R.L / R.G.L; c.s = (((c.p % 1) + 1) % 1) * R.G.L; c.d = (i % 2 ? 1 : -1) * R.G.hw * .42; c.tgt = c.d; c.tgtSmooth = c.d; c.v = 0; c.vdSmooth = 0; c.vdPrev = 0; c.vdDropSmooth = 0; c.lapStart = 0;
    c.passSide = 0; c.passSideT = 0; c.laneOff = c.d - lineAt(R.G, c.s); c.laneOffTgt = c.laneOff; c.laneSlope = 0; c._lastTgt = c.tgt; c._extTgt = false;
    const ps = pose(R.G, c.s, c.d);
    c.x = ps.x; c.y = ps.y; c.theta = ps.a; c.vx = 0; c.vy = 0; c.omega = 0; c.segIdx = idx(R.G, c.s);
    c._syncP = c.p; c._syncD = c.d; c._syncV = c.v;
  });
}

const inFrac = (f, a, b) => a <= b ? (f >= a && f <= b) : (f >= a || f <= b);
const crossedFrac = (prevF, curF, target) => prevF <= curF ? (prevF < target && target <= curF) : (prevF < target || target <= curF);
const gapOf = (R, a, b) => { let dp = a.p - b.p; dp -= Math.round(dp); return dp * R.G.L; }; // >0: a is physically ahead of b
const sGapOf = (G, a, b) => { let ds = a.s - b.s; if (ds < -G.L * 0.5) ds += G.L; else if (ds > G.L * 0.5) ds -= G.L; return ds; };
const onTrack = c => c.pitState === 'none' && !c.ghost && !c.out;
const wreckOnTrack = (R, c) => c.out && c.rec !== 'done' && c.rec !== 'towed' && Math.abs(c.d) < R.G.hw + R.W;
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
  let bestD = null, bestSide = 0, bestScore = Infinity;
  for (const side of [1, -1]) {
    const raw = clamp(A.d + side * passGap, -passLim, passLim);
    if (Math.abs(raw - A.d) < minClr) continue;
    const outer = side > 0
      ? Math.max(raw, Math.min(passLim, Math.max(c.d, idealD)))
      : Math.min(raw, Math.max(-passLim, Math.min(c.d, idealD)));
    const cand = laneClear(R, c, act, outer, -R.L * 1.1, ag + R.L * 2.5, A) ? outer : raw;
    if (!laneClear(R, c, act, cand, -R.L * 1.1, ag + R.L * 2.5, A)) continue;
    let score = Math.abs(cand - goal) * 0.65 + Math.abs(cand - c.d) * 0.55;
    if (c.passSideT > 0 && side === c.passSide) score -= R.W * 1.15;
    if (score < bestScore) { bestScore = score; bestD = cand; bestSide = side; }
  }
  return bestD !== null ? { d: bestD, side: bestSide } : null;
}

function syncExtTgt(G, c) {
  c.laneOff = c.laneOffTgt = c.tgt - lineAt(G, c.s);
  c.laneSlope = 0;
  c.tgtSmooth = c.tgt;
  c._lastTgt = c.tgt;
  c._extTgt = true;
}

function syncIfTeleported(R, c) {
  if (c.out) return;
  if (Math.abs(c.p - c._syncP) > 1e-6 || Math.abs(c.d - c._syncD) > 1e-4 || Math.abs(c.v - c._syncV) > 1e-3) {
    c.s = (((c.p % 1) + 1) % 1) * R.G.L;
    const ps = pose(R.G, c.s, c.d);
    c.x = ps.x; c.y = ps.y; c.theta = ps.a + (c.yaw || 0);
    c.vx = Math.cos(c.theta) * c.v; c.vy = Math.sin(c.theta) * c.v; c.omega = c.yawV || 0;
    c.segIdx = idx(R.G, c.s);
    c.aiT = 0;
    c.think = 0;
    c.passSide = 0; c.passSideT = 0;
    c.laneOff = c.d - lineAt(R.G, c.s); c.laneOffTgt = c.laneOff; c.laneSlope = 0; c._lastTgt = c.tgt; c._extTgt = false;
    c.tgtSmooth = c.d;
    c.vdSmooth = 0;
    c.vdPrev = 0;
    c.vdDropSmooth = 0;
    c.inCmd.thr = c.in.thr; c.inCmd.brk = c.in.brk; c.inCmd.str = c.in.str; c.inCmd.rev = c.in.rev;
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
  const G = R.G, lim = G.hw - R.W * 0.72;
  R.t += h;
  const act = R._act || (R._act = []);
  act.length = 0;
  for (let i = 0; i < R.cars.length; i++) if (onTrack(R.cars[i])) act.push(R.cars[i]);
  if (R.sc > 0 || R.scCar) scTick(R, act, h, ev);
  if (R.sc > 0 || R.trucks.length > 0) trucksTick(R, h, rng, ev);
  for (let i = 0; i < act.length; i++) act[i].s = (((act[i].p % 1) + 1) % 1) * G.L;

  for (const c of R.cars) {
    tickTimers(c, h);
    if (c.out) { stepRetired(R, c, h, ev); continue; }
    if (c.ghost) { stepCoolDown(R, c, h); continue; }
    if (c.spinT > 0) c.spinT -= h;
    if (c.intentT > 0) c.intentT = Math.max(0, c.intentT - h);
    if (c.reactT > 0) c.reactT = Math.max(0, c.reactT - h);
    if (c.tgt !== c._lastTgt) syncExtTgt(G, c);
    if ((c.think -= h) <= 0) { c.think = .07 + (1 - c.drv.skill) * .07 + rng() * .03; think(R, c, act, rng, lim); }

    if (c.me && c.policy && !c.done && c.pitState === 'none') c.mode = evalPolicyMode(R, c);
    const pace = paceAndBoosts(R, c, h);
  if (c.back > 0) c.back -= h;
  if (c.lockT > 0) c.lockT = Math.max(0, c.lockT - h);
  const isStalled = c.recState === 'NORMAL' ? c.vLon < 2.0 : (c.recState === 'REJOINING' && c.v < 1.2);
  if (isStalled && R.t > 3.0 && (R.sc <= 0 || c.in.thr > 0.15) && c.pitState !== 'box') {
    c.stallT += h;
  } else {
    c.stallT = 0;
  }

    // the driver updates speed/tactics at 20 Hz, steering & actuators at 100 Hz
    c.aiT -= h;
    if (c.aiT <= 0 || c.pitState === 'box') {
      c.aiT = 0.05;
      const vd = planSpeed(R, c, act, pace, lim, rng);
      pedals(R, c, vd, pace, rng);
      recover(R, c, act, vd, rng, ev);
      pitLane(R, c, h, rng, ev);
    }
    if (c.tgt !== c._lastTgt) {
      syncExtTgt(G, c);
    } else {
      const urgent = c.intent === 'AVOIDING' || c.intent === 'SIDE_BY_SIDE';
      const blendDist = urgent ? Math.max(8, c.v * 0.28) : Math.max(20, c.v * 0.75);
      const maxSlope = urgent ? Math.min(0.24, 6.0 / Math.max(c.v, 10)) : Math.min(0.14, 3.6 / Math.max(c.v, 10));
      const diff = c.laneOffTgt - c.laneOff;
      c.laneSlope = clamp(diff / blendDist, -maxSlope, maxSlope);
      const stepOff = c.laneSlope * Math.max(c.v, 5) * h;
      if (Math.abs(stepOff) >= Math.abs(diff)) {
        c.laneOff = c.laneOffTgt;
        c.laneSlope = 0;
      } else {
        c.laneOff += stepOff;
      }
      const kerbLim = G.hw - R.W * 0.42;
      const loLim = (!R.oval && !R.street && G.kerbL?.[c.segIdx]) ? -kerbLim : -lim;
      const hiLim = (!R.oval && !R.street && G.kerbR?.[c.segIdx]) ? kerbLim : lim;
      c.tgt = clamp(lineAt(G, c.s) + c.laneOff, loLim, hiLim);
      c.tgtSmooth = c.tgt;
      c._lastTgt = c.tgt;
    }
    steerControl(R, c);
    applyActuators(c, h);
    stepCar(R, c, pace, act, h, rng, ev);
  }
  act.length = 0;
  for (let i = 0; i < R.cars.length; i++) if (onTrack(R.cars[i])) act.push(R.cars[i]);
  resolve(R, act, rng, ev);
  if (R.telemetry) recordTelemetry(R, act);
}

function createTelemetry(carClass, veh) {
  return {
    carClass: carClass || 'unknown',
    peakAlphaDeg: +(veh?.alphaPeak ? veh.alphaPeak * 180 / Math.PI : 12).toFixed(2),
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
  if (c.errT > 0) c.errT = Math.max(0, c.errT - h);
  if (c.errCool > 0) c.errCool = Math.max(0, c.errCool - h);
  if (c.passSideT > 0) c.passSideT = Math.max(0, c.passSideT - h);
}

// A retired car: coasts or slides to rest, then waits for recovery.
function stepRetired(R, c, h, ev) {
  const G = R.G;
  if (c.why !== 'Crash' && c.fire > 0) c.fire = Math.max(0, c.fire - h * 0.03);
  if (c.v >= 0.05) {
    let str = 0;
    if (c.why === 'Mechanical') {
      const side = Math.abs(c.d) > 0.4 ? Math.sign(c.d) : (G.pitSide || 1);
      const wall = (side >= 0 ? G.wallPos?.[c.segIdx] : G.wallNeg?.[c.segIdx]) ?? R.wall;
      const pullD = side * Math.min(wall - R.W * 0.65, G.hw + R.W * 0.9);
      const wantYaw = clamp((pullD - c.d) * 0.14, -0.35, 0.35);
      str = clamp((wantYaw - (c.yaw || 0)) * 2.2, -0.75, 0.75);
    }
    c.in.thr = 0; c.in.brk = c.why === 'Mechanical' ? 0.25 : 0.35; c.in.str = str; c.in.rev = false;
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

// Car pace this substep: map upgrades, field spread, modes, wear, damage, dirty air, draft and boosts into physics scales.
function paceAndBoosts(R, c, h) {
  const G = R.G;
  const i = idx(G, c.s), cn = G.cn[i], m = MODES[c.mode];
  const basePerf = c.st.pace * c.form * c.noise * c.ballast;
  const modePow = c.mode === 'push' ? 1.03 : c.mode === 'conserve' ? 0.94 : 1.0;
  const launchBoost = 1 + ((c.st.launch || 1) - 1) * clamp(1 - c.v / (R.veh.vmax * 0.75), 0, 1);
  let powerScale = Math.pow(basePerf, 2.0) * modePow * launchBoost;
  let dragScale = (1 / Math.pow(c.st.top || 1, 2.0)) * (1 / Math.pow(basePerf, 1.0)) * (1 + c.damage * 0.5);
  let downforceScale = Math.pow(c.st.grip || 1, 0.85) * Math.max(0.4, 1 - c.damage * 0.8);
  c.boost = '';
  const A = c.ahead;
  let inDraft = false, dirtyMu = 1, draftFrac = 0;
  if (A && onTrack(A)) {
    const g = gapOf(R, A, c);
    // dirty air: following closely through corners costs downforce and tire grip
    if (g > 0 && g < R.L * 4 && cn > 0.15 && Math.abs(A.d - c.d) < R.W * 1.5) {
      downforceScale *= 1 - clamp(R.dirty * 4.5 * (1 - g / (R.L * 4)), 0, 0.30);
      dirtyMu = 1 - clamp(R.dirty * 0.65 * (1 - g / (R.L * 4)), 0, 0.06);
    }
    if (g > 0 && g < R.L * 5 && cn < 0.15 && Math.abs(A.d - c.d) < R.W * 1.2) {
      inDraft = true;
      draftFrac = 0.11 * R.draft * c.st.draft * (1 - g / (R.L * 5));
      if (R.feat.draft && R.sc <= 0) c.boost = 'DRAFT';
    }
  }
  c.draftT = inDraft ? Math.min(2.5, c.draftT + h) : Math.max(0, c.draftT - h * 0.9);
  if (cn < 0.18 && c.draftT > 0.1) draftFrac += 0.045 * R.draft * c.st.draft * (c.draftT / 2.5);
  if (R.sc <= 0 && draftFrac > 0) dragScale *= 1 - clamp(draftFrac, 0, 0.38);
  if (R.feat.drs && R.sc <= 0 && c.drsArmed && c.pitState === 'none' && (c.in?.brk || 0) < 0.15) {
    const fNow = c.s / G.L;
    for (let zi = 0; zi < R.drsZones.length; zi++) {
      if ((c.drsArmed & (1 << zi)) && inFrac(fNow, R.drsZones[zi].start, R.drsZones[zi].end)) {
        dragScale *= Math.max(0.62, 1 - c.st.drs * 4.5);
        downforceScale *= Math.max(0.75, 1 - c.st.drs * 2.0);
        c.boost = 'DRS';
        break;
      }
    }
  }
  if (R.feat.om) {
    if (R.sc <= 0 && c.omOn && cn < 0.1 && c.energy > 0) {
      powerScale *= 1 + c.st.om * 2.5;
      c.energy = Math.max(0, c.energy - h * 0.12);
      c.boost = 'OT';
    } else if (cn > 0.25) {
      c.energy = Math.min(c.st.ers, c.energy + h * 0.05 * c.st.ers);
    }
  }
  if (R.sc <= 0 && c.p2p > 0 && cn < 0.1 && A && (c.aheadGap / Math.max(c.v, 1e-6) < 1 || c.threat)) {
    powerScale *= 1.125;
    c.p2p = Math.max(0, c.p2p - h);
    c.boost = 'P2P';
  }
  if (R.sc <= 0 && R.feat.hybrid && cn > 0.04 && cn < 0.4 && G.cn[(i + 3) % G.N] < cn) {
    powerScale *= 1 + c.st.hybrid * 2.5;
    c.boost = c.boost || 'HYB';
  }
  if (R.sc > 0) { c.boost = ''; c.drsArmed = 0; c.drsOn = false; }
  const muScale = clamp(Math.pow(c.st.grip || 1, 0.90) * Math.pow(basePerf, 1.35) * (1 - tireLoss(c.wear)) * (1 - c.damage * 0.7) * dirtyMu, 0.45, 1.45);
  return { i, cn, m, powerScale, dragScale, downforceScale, muScale };
}

// Target speed: physical straight equilibrium, lookahead corner/braking horizon, safety car, traffic.
function planSpeed(R, c, act, pace, lim, rng) {
  const G = R.G, { cn } = pace;
  const vTerm = Math.cbrt((R.veh.P0 * pace.powerScale) / Math.max(0.05, 0.5 * 1.225 * R.veh.CdA * pace.dragScale));
  let vd = vTerm * 1.15;
  const isOff = c.pitState === 'none' && !R.street && (R.oval ? Math.abs(c.d) > G.hw * 1.45 : Math.abs(c.d) > G.hw);
  c.offTrack = isOff;

  // 1. Driver wander / pace noise + lookahead braking horizon
  const errScale = Math.max(0.18, 1 - (c.drv?.consistency ?? 0.6)) * (1 + c.wear * 0.45);
  if ((c.wanderT -= 0.05) <= 0) {
    c.wanderT = 1.2 + rng() * 1.8;
    const maxW = Math.min(G.hw * 0.12, R.W * 0.35);
    c.wanderTgt = clamp(gauss(rng) * Math.min(G.hw * 0.07, R.W * 0.24) * (0.45 + errScale * 0.9), -maxW, maxW);
  }
  c.wanderD += (c.wanderTgt - c.wanderD) * 0.12;
  if ((c.paceT -= 0.05) <= 0) {
    c.paceT = 2.0 + rng() * 2.5;
    c.paceBias = clamp(gauss(rng) * 0.025 * (0.35 + errScale), -0.06, 0.06);
    if (rng() < 0.35) c.peekSide = -c.peekSide;
  }
  if (rng() < 0.25) c.strNoiseTgt = (rng() - 0.5) * 0.025 * (1 - (c.drv?.skill ?? 0.6) * 0.65);
  c.strNoise += (c.strNoiseTgt - c.strNoise) * 0.25;

  const drvMargin = (c.mode === 'push' ? 1.005 : c.mode === 'conserve' ? 0.92 : 0.97)
    * (c.diveT > 0 ? 1.035 : 1)
    * (1 + (R.sc <= 0 && c.pitState === 'none' ? c.paceBias * (cn > 0.18 ? 1 : 0.25) : 0));
  const muPlan = Math.max(0.35, pace.muScale * (c.offTrack ? 0.58 : 1) * (1 - (c.latGripPen || 0)) * (c.puncture > 0 ? 0.55 : 1));
  const dfPlan = Math.max(0.2, pace.downforceScale * (1 - (c.frontAeroLoss || 0) * 0.45));
  const nLook = Math.min(70, Math.floor(G.N * 0.4));
  const aeroK = (0.5 * 1.225 * (R.veh.ClA || 0) * dfPlan) / (R.veh.mass * 9.81);
  const dragK = (0.5 * 1.225 * (R.veh.CdA || 0) * pace.dragScale) / R.veh.mass;
  const aMech = R.veh.maxBrakeG * 9.81 * 0.82;
  const brkMargin = (c.mode === 'push' ? 0.96 : c.mode === 'conserve' ? 0.86 : 0.92) * (c.drv?.arch === 'Late Braker' ? 1.04 : 1);
  let vPlan = vTerm * 1.15;
  const holdDist = (c.intent === 'CLEAN_AIR' || c.intent === 'DRAFTING') ? 0 : Math.max(R.L * 8, c.v * 1.2);
  const planTgt = clamp(lineAt(G, c.s) + (c.laneOffTgt || 0), -lim, lim);
  const uCar = c.s / G.ds, i0 = Math.floor(uCar) % G.N, frac = uCar - Math.floor(uCar);
  const veh = R.veh, mu0 = veh.mu0, loadSens = veh.loadSens || 0;
  const muBase = muPlan * (R.carKind === 'kart' ? 0.77 : 0.81) * drvMargin * drvMargin;
  const cosBank = G.cosBank, sinBank = G.sinBank;
  let lastKEff = 0;
  const capAt = k => {
    const j = (i0 + k) % G.N;
    const dist = k * G.ds;
    const laneD = holdDist > 0
      ? (dist <= holdDist ? planTgt : G.line[j] + (planTgt - G.line[j]) * Math.max(0, 1 - (dist - holdDist) / (R.L * 6)))
      : G.line[j] + (c.d - G.line[j]) * Math.max(0, 1 - dist / (R.L * 10));
    const off = Math.abs(laneD - G.line[j]);
    let kEff = R.kLocal[j];
    if (off > 0.25 && R.kLocal[j] > 1e-4) {
      const kc = R.kCenter[j];
      const kOff = Math.abs(kc) / Math.max(0.35, 1 - kc * laneD);
      kEff = Math.max(R.kLocal[j], R.kLocal[j] + (kOff - R.kLocal[j]) * Math.min(1, off / G.hw));
    }
    lastKEff = kEff;
    const marbles = kEff > 0.004 ? 1 - 0.04 * Math.min(1, off / G.hw) : 1;
    const cosB = cosBank[j], sinB = sinBank[j];
    const vRaw = maxCornerSpeedTrig(veh, kEff, cosB, sinB, muBase, dfPlan, Infinity);
    const vRef = vRaw < vTerm ? vRaw : vTerm;
    const ls = clamp(1 - loadSens * (1.5 * aeroK * vRef * vRef + 0.35), 0.65, 1.0);
    return maxCornerSpeedTrig(veh, kEff, cosB, sinB, muBase * ls, dfPlan, Infinity) * R.lockLim[j] * marbles;
  };
  const stepBrake = (vCur, kEff) => {
    const ls = clamp(1 - loadSens * aeroK * vCur * vCur, 0.65, 1.0);
    const aMax = mu0 * muPlan * ls * 9.81 * (1 + aeroK * vCur * vCur) * 0.76;
    const aLat = Math.min(aMax * 0.96, vCur * vCur * kEff);
    const aTire = Math.sqrt(Math.max(0, aMax * aMax - aLat * aLat));
    return Math.max(3.0, (Math.min(aMech, aTire) + dragK * vCur * vCur) * brkMargin);
  };
  for (let k = nLook; k >= 1; k--) {
    const vCap = capAt(k);
    const aStep = stepBrake(vPlan, lastKEff);
    vPlan = Math.min(vCap, Math.sqrt(vPlan * vPlan + 2 * aStep * G.ds));
  }
  const vc0 = Math.min(vTerm * 1.25, capAt(0)), kEff0 = lastKEff;
  const vc1 = Math.min(vTerm * 1.25, capAt(1));
  const vCapNow = vc0 + (vc1 - vc0) * frac;
  const aStep0 = stepBrake(vPlan, kEff0);
  vPlan = Math.min(vCapNow, Math.sqrt(vPlan * vPlan + 2 * aStep0 * (1 - frac) * G.ds));
  c.vFree = Math.min(vTerm, vPlan);
  vd = Math.min(vd, vPlan);
  if (c.offTrack) vd = Math.min(vd, Math.max(15, vPlan * 0.82));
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
  // Held unforced-error timer under wear, kerbs, or heavy pressure
  const underPressure = c.mode === 'push' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING';
  if (R.sc <= 0 && c.pitState === 'none' && c.recState === 'NORMAL' && c.errT <= 0 && c.errCool <= 0) {
    const errStress = (c.wear > 0.55 ? (c.wear - 0.55) * 1.5 : 0) + (c.surface === 'kerb' ? 0.12 : 0) + (underPressure ? 0.4 : 0);
    if (errStress > 0 && (cn > 0.18 || G.cn[idx(G, c.s + R.L * 3)] > 0.20)) {
      const pErr = (1 - (c.drv?.consistency ?? 0.6)) * (c.st.safe || 1) * errStress * 0.015;
      if (rng() < pErr) {
        c.errT = 0.35 + rng() * 0.20;
        c.errCool = 7.0;
        c.errKind = G.cn[idx(G, c.s + R.L * 3)] > cn ? 'entry' : 'exit';
      }
    }
  }
  if (c.errT > 0 && c.errKind === 'entry') vd *= 1.045;
  // Predictive braking: project nearby cars forward along s
  const aSafe = safeBrakeA(R);
  const buf = followBuf(R, c);
  let bg = 1e9, blk = null, blkLatW = 0;
  for (const o of R.cars) {
    if (o === c) continue;
    const isWreck = wreckOnTrack(R, o);
    if (!isWreck && !onTrack(o)) continue;
    const g = isWreck ? sGapOf(G, o, c) : gapOf(R, o, c);
    const latAbs = Math.abs(o.d - c.d);
    if (g > 0 && g < R.L * 7 + c.v * 1.5 && g < bg && latAbs < R.W * 1.25 && !(g < R.L * 0.95 && latAbs > R.W * 0.92)) {
      bg = g; blk = o;
      blkLatW = clamp(1 - (latAbs - R.W * 0.95) / (R.W * 0.30), 0, 1);
    }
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
      const blkPlanTgt = clamp(lineAt(G, blk.s) + (blk.laneOffTgt || 0), -lim, lim);
      const clearing = R.sc <= 0 && c.recState === 'NORMAL' && c.p >= 0.35 && !cornerAhead && !blk.braking
        && bg > minClrGap
        && Math.abs(planTgt - blk.d) >= minLatSep
        && Math.abs(planTgt - blkPlanTgt) >= R.W * 1.25
        && Math.abs(planTgt - blk.d) > Math.abs(c.d - blk.d)
        && laneClear(R, c, act, planTgt, -R.L * 1.0, bg + R.L * 1.5, blk)
        && (R.W * 1.15 - Math.abs(c.d - blk.d)) / latRate + 0.15
           < (bg - R.L * 1.5) / Math.max(0.5, c.v - blk.v);
      if (!clearing) {
        const vBlk = Math.sqrt(blk.v * blk.v + 2 * aSafe * Math.max(0, bg - buf));
        vd = Math.min(vd, vBlk + (vd - vBlk) * (1 - blkLatW));
      }
    }
  }
  if (c.pitReq && c.pitState === 'none') {
    const sRel = sRelOf(G, c.s);
    if (sRel >= G.pit.entryStartS - 160 && sRel < G.pit.entryStartS) {
      const pitEntryV = (R.carKind === 'kart' ? 16.7 : 22.2) * 1.15;
      const distEntry = G.pit.entryStartS - sRel;
      const aPit = Math.max(3, Math.min(aMech, (R.veh.mu0 || 1.5) * muPlan * 9.81 * 0.80) * brkMargin);
      vd = Math.min(vd, Math.sqrt(pitEntryV * pitEntryV + 2 * aPit * 0.75 * Math.max(0, distEntry)));
    }
  }
  if (c.vdSmooth <= 0) c.vdSmooth = vd;
  else c.vdSmooth += (vd - c.vdSmooth) * (vd < c.vdSmooth ? 0.90 : 0.28);
  c.vd = c.vdSmooth;
  return c.vdSmooth;
}

// Continuous path-tracking steering (feed-forward curvature + Stanley cross-track + heading), damped against slides.
function steer(R, c) {
  const G = R.G;
  const lim = G.hw - R.W * 0.72;
  const dDes = c.pitState === 'none' ? clampInside(R, c.s, c.tgtSmooth) : c.tgtSmooth;
  const s0 = ((c.s % G.L) + G.L) % G.L;
  const u0 = s0 / G.ds, i0 = Math.floor(u0) % G.N, j0 = (i0 + 1) % G.N, f0 = u0 - Math.floor(u0);
  const lineNow = G.line[i0] + (G.line[j0] - G.line[i0]) * f0;
  let lineD1AtS;
  if (G.lineD1) {
    lineD1AtS = G.lineD1[i0] + (G.lineD1[j0] - G.lineD1[i0]) * f0;
  } else {
    const im = (i0 - 1 + G.N) % G.N, jp = (j0 + 1) % G.N;
    const inv2ds = 0.5 / G.ds;
    const d1i = (G.line[j0] - G.line[im]) * inv2ds;
    const d1j = (G.line[jp] - G.line[i0]) * inv2ds;
    lineD1AtS = d1i + (d1j - d1i) * f0;
  }
  let dPrime;
  if (c.recState === 'REJOINING' || c._extTgt || c.pitState !== 'none') {
    dPrime = 0;
  } else {
    dPrime = clamp(lineD1AtS + (c.laneSlope || 0), -0.30, 0.30);
    if (dDes >= lim - 1e-4) dPrime = Math.min(0, dPrime);
    else if (dDes <= -lim + 1e-4) dPrime = Math.max(0, dPrime);
  }
  const psiC = G.ang[i0] + wrapA(G.ang[j0] - G.ang[i0]) * f0;
  const kC = R.kCenter[i0] + (R.kCenter[j0] - R.kCenter[i0]) * f0;
  const sP = (((c.s + clamp(c.v * 0.06, 0, 5.0)) % G.L) + G.L) % G.L;
  const uP = sP / G.ds, iP = Math.floor(uP) % G.N, jP = (iP + 1) % G.N, fP = uP - Math.floor(uP);
  const kLine = G.signedK[iP] + (G.signedK[jP] - G.signedK[iP]) * fP;
  const kCPrev = R.kCenter[iP] + (R.kCenter[jP] - R.kCenter[iP]) * fP;
  const psiPath = psiC + Math.atan(dPrime / Math.max(0.35, 1 - kC * dDes));
  const ey = dDes - c.d;
  const ePsi = wrapA(psiPath - c.theta);

  const offBlend = clamp(Math.abs(dDes - lineNow) / G.hw, 0, 1);
  const kOff = kCPrev / Math.max(0.35, 1 - kCPrev * dDes);
  const kPath = kLine + (kOff - kLine) * offBlend;

  const omegaRef = c.v * kPath;
  const betaClamped = clamp(c.beta || 0, -0.75, 0.75);
  const aeroLoad = 1 + (0.5 * 1.225 * (R.veh.ClA || 0) * c.v * c.v) / (R.veh.mass * 9.81);
  const kOmega = (0.09 / R.veh.maxSteer) / Math.pow(aeroLoad, 0.20);
  const comp = c.drv?.composure ?? 0.6;
  const absB = Math.abs(betaClamped);
  const slideBlend = clamp((absB - 0.12) / 0.16, 0, 1);
  const kBetaStr = (0.30 + (0.55 + comp * 0.25) * slideBlend) / R.veh.maxSteer;
  let slipFF = 0;
  if (c.pitState === 'none' && c.v > 10) {
    const aLatRef = c.v * omegaRef;
    const fzTot = R.veh.mass * 9.81 + 0.5 * 1.225 * (R.veh.ClA || 0) * c.v * c.v;
    const aGripNom = (R.veh.mu0 || 1.5) * 9.81 * (fzTot / R.veh.mass);
    slipFF = clamp(aLatRef / Math.max(8, aGripNom), -0.85, 0.85) * (R.alphaPeak * 0.55) * clamp(1 - (c.in.brk || 0) * 1.4, 0, 1);
  }
  const deltaFF = Math.atan(R.veh.wb * kPath) + (c.pitState === 'none' ? slipFF : 0);
  const vEff = Math.max(c.v, 6.0);
  const kPsi = clamp((R.veh.wb * 6.5) / vEff, 0.45, 1.05);
  const maxCrossA = clamp(6.0 / Math.max(c.v, 10), 0.12, 0.36);
  const psiEy = clamp(Math.atan2(ey, Math.max(5.0, c.v * 0.55)), -maxCrossA, maxCrossA);
  const deltaTrack = deltaFF + kPsi * (ePsi + psiEy);
  const rawStr = (deltaTrack / R.veh.maxSteer) * (1 - 0.30 * slideBlend) + kBetaStr * betaClamped - kOmega * ((c.omega || 0) - omegaRef);
  let strTgt = clamp(rawStr + (c.recState === 'NORMAL' && c.pitState === 'none' ? c.strNoise : 0), -1, 1);
  const vSlipLo = Math.min(8, R.veh.vmax * 0.16);
  if (c.v > vSlipLo && c.pitState === 'none') {
    const blend = clamp((c.v - vSlipLo) / 5, 0, 1);
    const alphaLim = R.veh.maxSteer * (1 - blend) + (R.alphaPeak * 1.10) * blend;
    const deltaCenter = Math.atan2((c.vLat || 0) + (c.omega || 0) * R.veh.lf, Math.max(c.vLon || 0, 3.0));
    const deltaClamped = clamp(strTgt * R.veh.maxSteer, deltaCenter - alphaLim, deltaCenter + alphaLim);
    strTgt = clamp(deltaClamped / R.veh.maxSteer, -1, 1);
  }
  c.inCmd.str = strTgt;
  c.inCmd.rev = false;
}

// Throttle and brake: feed-forward downforce-aware braking and traction control.
function pedals(R, c, vd, pace, rng) {
  const rawSat = c.frontSat || 0;
  const satAlpha = rawSat > (c.frontSatSmooth || 0) ? 0.75 : 0.25;
  c.frontSatSmooth = (c.frontSatSmooth || 0) + (rawSat - (c.frontSatSmooth || 0)) * satAlpha;
  if (c.brkOverT > 0) c.brkOverT = Math.max(0, c.brkOverT - 0.05);
  const vErr = vd - c.v;
  const vdDropRaw = Math.max(0, ((c.vdPrev ?? vd) - vd) / 0.05);
  c.vdPrev = vd;
  c.vdDropSmooth = (c.vdDropSmooth || 0) + (vdDropRaw - (c.vdDropSmooth || 0)) * 0.25;
  const aCoast = (0.5 * 1.225 * (R.veh.CdA || 0.9) * pace.dragScale * c.v * c.v) / R.veh.mass + 0.15 * 9.81;
  const hardZone = c.vdDropSmooth > Math.max(2.5, aCoast * 1.8) || (c.ahead && c.aheadGap < R.L * 2.2 && c.v > c.ahead.v + 1.5);
  const coastBand = hardZone ? 0.20 : clamp(0.85 + aCoast * 0.28, 0.90, 2.2);
  if (vErr > 0.55) {
    c.inCmd.thr = 1.0;
    c.inCmd.brk = 0;
  } else if (vErr >= -0.25) {
    c.inCmd.thr = clamp((vErr + 0.25) / 0.80, 0, 1);
    c.inCmd.brk = 0;
  } else if (vErr >= -coastBand) {
    // Natural lift-off / coast band: let aero drag and corner scrub trim small overspeed without stabbing brakes
    c.inCmd.thr = 0;
    c.inCmd.brk = 0;
  } else {
    c.inCmd.thr = 0;
    // Feed-forward downforce-aware threshold braking around live front tire grip capacity
    const rawDemand = clamp((-vErr - coastBand) / Math.max(0.8, R.k * 0.014), 0, 1);
    const fzF = (c.fz && (c.fz[0] + c.fz[1]) > 1)
      ? (c.fz[0] + c.fz[1])
      : (R.veh.mass * 9.81 * R.veh.wf + 0.5 * 1.225 * (R.veh.ClA || 0) * pace.downforceScale * c.v * c.v * R.veh.aeroBal * (1 - clamp(c.frontAeroLoss || 0, 0, 1)));
    const surfMu = c.surface === 'grass' ? 0.42 : c.surface === 'gravel' ? 0.48 : c.surface === 'kerb' ? 0.90 : 1.0;
    const fzNom4 = R.veh.mass * 9.81 * 0.25;
    const loadSensF = clamp(1 - (R.veh.loadSens || 0) * ((fzF * 0.5 - fzNom4) / fzNom4), 0.65, 1.15);
    const muF = R.veh.mu0 * Math.max(0.35, pace.muScale) * surfMu * loadSensF * (1 - (c.latGripPen || 0));
    const maxFxF = Math.max(100, muF * fzF);
    const latF = Math.abs(c.ayLat || 0) * R.veh.mass * R.veh.wf;
    const availFxF = Math.sqrt(Math.max(0, maxFxF * maxFxF - latF * latF));
    const maxCmdFxF = R.veh.mass * 9.81 * R.veh.maxBrakeG * R.veh.brakeBias;
    const brkCapFF = clamp(availFxF / Math.max(1, maxCmdFxF), 0.12, 1.0);
    const tierPrec = clamp((R.tierDepth || 0) / 5, 0, 1);
    const drvPrec = clamp(((c.drv?.skill ?? .6) + (c.drv?.braking ?? .6) + (c.drv?.consistency ?? .6)) / 3, 0.2, 1);
    const prec = 0.45 * tierPrec + 0.55 * drvPrec;
    const brkVar = 1 + ((c.noise || 1) - 1) * 0.6 + ((c.drv?.braking ?? .6) - 0.6) * 0.12;
    const press = (c.mode === 'push' ? 0.14 : 0) + (c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING' ? 0.08 : 0);
    const overshoot = (1 - prec) * (0.28 + press * 1.4);
    const sat = c.frontSatSmooth;
    let peakBrk = rawDemand * brkVar * clamp(0.86 + prec * 0.10, 0.78, 0.96) * brkCapFF;
    if (press > 0 && rawDemand > 0.65 && (c.in.brk || 0) < 0.25 && c.brkOverT <= 0 && rng() < overshoot * 0.5) {
      c.brkOverT = 0.25;
      c.brkOverAmt = 0.08 + overshoot * 0.14;
    }
    if (c.brkOverT > 0) peakBrk = Math.min(1.0, peakBrk + c.brkOverAmt * brkCapFF * 1.35);
    let brkMod = 1.0;
    if (sat > 0.90) brkMod = Math.min(brkMod, clamp(1 - (sat - 0.90) * (1.8 + prec * 1.2), 0.45, 1.0));
    // Trail-brake release: the front tyres can't brake hard and steer hard at once, and rear instability needs brake relief.
    const latUse = Math.abs(c.alphaF || 0) / Math.max(0.08, R.alphaPeak || 0.14);
    if (latUse > 0.55) brkMod = Math.min(brkMod, clamp(1 - (latUse - 0.55) * 0.75, 0.45, 1));
    if ((c.rearSat || 0) > 0.92) brkMod = Math.min(brkMod, clamp(1 - ((c.rearSat || 0) - 0.92) * 2.5, 0.40, 1));
    if (Math.abs(c.beta || 0) > 0.12) brkMod = Math.min(brkMod, clamp(1 - (Math.abs(c.beta || 0) - 0.12) * 3.0, 0.35, 1));
    peakBrk *= brkMod;
    c.inCmd.brk = clamp(peakBrk, 0, 1);
  }
  if (c.inCmd.thr > 0 && R.veh.driveBias < 0.5 && c.v > 1) {
    const fzR = (c.fz && (c.fz[2] + c.fz[3]) > 1) ? (c.fz[2] + c.fz[3]) : R.veh.mass * 9.81 * (1 - R.veh.wf);
    const surfMu = c.surface === 'grass' ? 0.42 : c.surface === 'gravel' ? 0.48 : c.surface === 'kerb' ? 0.90 : 1;
    const muR = R.veh.mu0 * R.veh.rearGripBias * Math.max(0.35, pace.muScale) * surfMu;
    const maxR = Math.max(100, muR * fzR);
    const latR = Math.abs(c.ayLat || 0) * R.veh.mass * (1 - R.veh.wf);
    const availFx = Math.sqrt(Math.max(0, maxR * maxR - latR * latR)) * (c.mode === 'push' ? 0.96 : 0.88);
    const fMaxDrive = Math.min((R.veh.P0 * pace.powerScale) / Math.max(c.v, 3.0), R.veh.mass * 9.81 * R.veh.maxDriveG * clamp(pace.powerScale, 0.75, 1.4));
    if (fMaxDrive > availFx) {
      c.inCmd.thr = Math.min(c.inCmd.thr, clamp(availFx / fMaxDrive, 0.15, 1));
    }
  }
  if (c.inCmd.thr > 0 && (c.rearSat || 0) > 0.92) { // traction control, launches included
    const exitErr = c.errT > 0 && c.errKind === 'exit';
    const tcGain = (Math.abs(c.in.str || 0) > 0.08 ? 0.78 : 0.55) * (exitErr ? 0.65 : 1);
    const tcFloor = (Math.abs(c.in.str || 0) > 0.08 ? 0.22 : 0.35) + (exitErr ? 0.18 : 0);
    c.inCmd.thr *= clamp(1 - tcGain * (c.rearSat - 0.92) / 0.20, tcFloor, 1);
  }
  const vUnder = Math.min(12, R.veh.vmax * 0.22);
  if (c.inCmd.thr > 0 && c.v > vUnder && Math.abs(c.alphaF || 0) > R.alphaPeak * 0.95) {
    c.inCmd.thr *= clamp(1 - (Math.abs(c.alphaF || 0) / Math.max(0.06, R.alphaPeak) - 0.95) * 1.4, 0.30, 1);
  }
  const vOver = Math.min(20, R.veh.vmax * 0.22);
  if (c.inCmd.thr > 0 && c.v > vOver && Math.abs(c.beta || 0) > 0.13) {
    c.inCmd.thr *= clamp(1 - (Math.abs(c.beta) - 0.13) * 2.8, 0.25, 1);
  }
}

function applyActuators(c, h) {
  if (c.pitState === 'box') {
    c.in.thr = 0; c.in.brk = 1; c.in.str = 0; c.in.rev = false;
    return;
  }
  const strTau = c.recState === 'OUT_OF_CONTROL' ? 0.08 : 0.065;
  const maxStrRate = Math.abs(c.beta || 0) > 0.2 ? 6.0 : 4.2;
  const dStr = clamp((c.inCmd.str - c.in.str) * (1 - Math.exp(-h / strTau)), -maxStrRate * h, maxStrRate * h);
  c.in.str = clamp(c.in.str + dStr, -1, 1);
  const dThr = clamp((c.inCmd.thr - c.in.thr) * (1 - Math.exp(-h / 0.085)), -5.5 * h, 5.5 * h);
  const dBrk = clamp((c.inCmd.brk - c.in.brk) * (1 - Math.exp(-h / 0.065)), -7.5 * h, 7.5 * h);
  c.in.thr = clamp(c.in.thr + dThr, 0, 1);
  c.in.brk = clamp(c.in.brk + dBrk, 0, 1);
  c.in.rev = !!c.inCmd.rev;
}

function steerControl(R, c) {
  const G = R.G;
  if (c.pitState !== 'none' && (c.pitState === 'box' || (c.recState !== 'OUT_OF_CONTROL' && c.recState !== 'RECOVERING'))) {
    if (c.pitState === 'box') { c.inCmd.str = 0; return; }
    const stallS = G.pit.stalls[c.id % 10];
    const LdP = Math.max(c.pitState === 'exit' ? R.L * 2.2 : R.L * 1.05, Math.min(20, c.v * 0.50));
    const sRelLook = sRelOf(G, c.s + LdP);
    const fastD = G.pit.fastD ?? G.pit.laneD;
    const boxD = G.pit.boxD ?? G.pit.laneD;
    const boxU = clamp((sRelLook - (stallS - 30)) / 22, 0, 1);
    const boxB = 0.5 - 0.5 * Math.cos(Math.PI * boxU);
    const laneTgtD = fastD + (boxD - fastD) * boxB;
    let pitTgtD = pitOffsetAt(G, sRelLook);
    if (c.pitState === 'entry') {
      const edgeD = G.pit.side * G.hw * 0.72;
      const blendEnd = G.pit.limitStartS - Math.min(10, G.pit.blendLen * 0.16);
      const u = clamp((sRelLook - G.pit.entryStartS) / Math.max(1, blendEnd - G.pit.entryStartS), 0, 1);
      const b = 0.5 - 0.5 * Math.cos(Math.PI * u);
      pitTgtD = edgeD + (laneTgtD - edgeD) * b;
    } else if (c.pitState === 'lane') {
      pitTgtD = laneTgtD;
    } else if (c.pitState === 'exit') {
      if (sRelLook < stallS + 16) {
        const u = clamp((sRelLook - stallS) / 16, 0, 1);
        const b = 0.5 - 0.5 * Math.cos(Math.PI * u);
        pitTgtD = boxD + (fastD - boxD) * b;
      }
    }
    const tpP = pose(G, c.s + LdP, pitTgtD);
    const alphaP = wrapA(Math.atan2(tpP.y - c.y, tpP.x - c.x) - c.theta);
    const ppPit = Math.atan2(2 * R.veh.wb * Math.sin(alphaP), LdP) / R.veh.maxSteer;
    const omegaRef = c.v * G.signedK[c.segIdx];
    c.inCmd.str = clamp(ppPit + 0.35 * clamp(c.beta || 0, -0.5, 0.5) - 0.14 * ((c.omega || 0) - omegaRef), -1, 1);
    return;
  }
  if (c.recState === 'OUT_OF_CONTROL') {
    c.inCmd.str = Math.abs(c.beta || 0) > 1.8
      ? 0
      : clamp((clamp(c.beta || 0, -1.0, 1.0) * 0.9) / R.veh.maxSteer - 0.22 * (c.omega || 0), -1, 1);
  } else if (c.recState === 'REJOINING' || c.recState === 'NORMAL') {
    steer(R, c);
  }
}

// Spin and stall recovery: out of control -> recovering (reverse/forward shuffle) -> rejoining.
function recover(R, c, act, vd, rng, ev) {
  const G = R.G;
  // Recovery state machine transitions
  if (c.recState === 'NORMAL') {
    if (c.pitState === 'none' && (Math.abs(c.beta || 0) > 0.72 || Math.abs(c.yaw || 0) > 1.25 || (Math.abs(c.omega || 0) > 4.2 && Math.abs(c.beta || 0) > 0.30)) && c.v > 4) {
      c.recState = 'OUT_OF_CONTROL';
      if (c.cool <= 0) { c.cool = 6; ev.push({ type: 'spin', c }); }
    } else if (c.stallT > 0.8 || (c.pitState === 'none' && Math.abs(c.yaw || 0) > 1.7 && c.v < 4.5)) {
      c.recState = 'RECOVERING';
      c.recLeg = (Math.abs(c.yaw || 0) > 1.6 || (Math.sin(c.yaw || 0) * (c.d || 0) > 0.25 && Math.abs(c.d || 0) > G.hw * 0.5)) ? 0 : 1;
      c.recLegT = 0; c.recTotalT = 0;
    }
  }

  // Stuck / beached DNF when genuinely stranded off-track or stalled
  if (c.pitState !== 'box' && R.t > 4.0) {
    if (c.recState === 'NORMAL' && !c.offTrack && (c.v > 6 || R.sc > 0 || c.pitState !== 'none')) {
      c.stuckT = 0;
    } else if ((c.recState !== 'NORMAL' && c.v < 4.5) || (c.pitState === 'none' && (c.stallT > 0.5 || (c.offTrack && c.v < 4.5)))) {
      c.stuckT = (c.stuckT || 0) + 0.05;
      if ((c.stuckT >= 13.0 && c.v < 3.0) || c.stuckT >= 15.0) {
        retire(R, c, c.surface === 'gravel' ? 'Beached' : 'Crash', rng, ev);
        c.inCmd.thr = 0; c.inCmd.brk = 0.35; c.inCmd.rev = false;
        return;
      }
    }
  } else {
    c.stuckT = 0;
  }

  if (c.recState === 'OUT_OF_CONTROL') {
    c.spinT = Math.max(c.spinT, 0.2);
    c.inCmd.thr = 0;
    c.inCmd.brk = 0.90;
    c.inCmd.rev = false;
    if (Math.abs(c.yaw || 0) < 0.40 && Math.abs(c.beta || 0) < 0.30 && Math.abs(c.omega || 0) < 1.0 && !c.offTrack) {
      c.recState = 'NORMAL';
    } else if (c.v < 3.0) {
      c.recState = 'RECOVERING';
      c.recLeg = (Math.abs(c.yaw || 0) > 1.6 || (Math.sin(c.yaw || 0) * (c.d || 0) > 0.25 && Math.abs(c.d || 0) > G.hw * 0.5)) ? 0 : 1;
      c.recLegT = 0; c.recTotalT = 0;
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
      // Reverse leg: brake first if still rolling forward
      c.inCmd.rev = true;
      if (c.vLon > 0.3) {
        c.inCmd.thr = 0;
        c.inCmd.brk = 0.8;
      } else {
        c.inCmd.thr = 0.75;
        c.inCmd.brk = 0;
      }
      c.inCmd.str = parallelWall ? wantSign : -wantSign;
    } else {
      // Forward leg: brake first if still rolling backward
      c.inCmd.rev = false;
      if (c.vLon < -0.3) {
        c.inCmd.thr = 0;
        c.inCmd.brk = 0.8;
      } else {
        c.inCmd.thr = 0.65;
        c.inCmd.brk = 0;
      }
      c.inCmd.str = wantSign;
    }
    if (Math.abs(c.yaw || 0) < 0.65 && (c.v > 3.0 || (c.recTotalT >= 1.5 && c.recLeg === 1 && c.vLon > 1.5) || c.recTotalT > 4)) {
      c.recState = 'REJOINING';
      c.stallT = 0;
    }
  } else if (c.recState === 'REJOINING') {
    if (c.stallT > 2.0) {
      c.recState = 'RECOVERING';
      c.recLeg = (Math.abs(c.yaw || 0) > 1.6 || (Math.sin(c.yaw || 0) * (c.d || 0) > 0.25 && Math.abs(c.d || 0) > G.hw * 0.5)) ? 0 : 1;
      c.recLegT = 0; c.recTotalT = 0;
    } else {
      const rejoinV = Math.max(8, Math.min(vd > 2 ? vd : 12, R.veh.vmax * 0.55));
      const trafficClose = act.some(o => o !== c && Math.abs(gapOf(R, o, c)) < R.L * 3.5 && Math.abs(o.d - lineAt(G, c.s)) < R.W * 2);
      c.tgt = trafficClose ? Math.sign(c.d || 1) * G.hw * 0.85 : lineAt(G, c.s + R.L * 2);
      c.inCmd.rev = false;
      c.inCmd.thr = c.v < rejoinV ? clamp((rejoinV - c.v) / 4, 0, 0.8) : 0;
      if (c.offTrack || (c.rearSat || 0) > 0.95) c.inCmd.thr = Math.min(c.inCmd.thr, 0.45);
      c.inCmd.brk = c.v > rejoinV ? clamp((c.v - rejoinV) / 4, 0, 0.8) : 0;
      if (!c.offTrack && Math.abs(c.yaw || 0) < 0.35) c.recState = 'NORMAL';
    }
  }
  if (c.lockT > 0) c.inCmd.brk *= 0.85;
  c.braking = c.inCmd.brk > 0.25 || c.in.brk > 0.25;
}

function pitTrafficCap(R, c, sRel, tgtV) {
  const G = R.G;
  for (const o of R.cars) {
    if (o === c || o.out || o.done || o.pitState === 'none') continue;
    const dsPit = sRelOf(G, o.s) - sRel;
    const ddPit = Math.abs(o.d - c.d);
    if (dsPit > 0 && dsPit < R.L * 4.5 && ddPit < R.W * 1.55) {
      tgtV = Math.min(tgtV, dsPit <= R.L * 1.45 ? 0 : Math.sqrt(Math.max(0, o.v * o.v + 2 * 5.0 * (dsPit - R.L * 1.45))));
    }
  }
  return tgtV;
}

// Pit decisions and the physical pit lane: entry, speed limit, box, exit.
function pitLane(R, c, h, rng, ev) {
  const G = R.G;
  // Physical pit lane state machine
  const sRel = sRelOf(G, c.s);
  if (R.pits && c.pitState === 'none' && !c.pitReq && sRel >= G.pit.entryStartS - 160 && sRel < G.pit.entryStartS) {
    if (evalPitWant(R, c)) {
      c.twoStop = !!(R.feat.twotire && c.st.twoTire && (c.me ? c.tires === 2 : (R.laps - Math.floor(c.p)) < R.laps * .4 && rng() < .5));
      c.pitReq = true;
      c.boost = '';
    }
  }
  if (c.pitReq && c.pitState === 'none' && sRel >= G.pit.entryStartS && sRel < G.pit.limitStartS) {
    c.pitState = 'entry'; c.pitReq = false; c.stops++; c.pitYieldT = 0;
    c.pitDur = c.pitT = Math.max(1.5, R.pitLane * 0.25 + c.st.stop * (c.twoStop ? 0.5 : 1));
    ev.push({ type: 'pitIn', c });
  }
  if (c.pitState !== 'none') {
    const wallAbs = G.hw + (Math.abs(G.pit.laneD) - G.pit.halfW - G.hw) * 0.5;
    const missedOnWall = sRel >= G.pit.limitStartS && sRel <= G.pit.limitEndS && c.d * G.pit.side < wallAbs;
    const wedgedAtEntry = c.pitState === 'entry' && (c.recState === 'RECOVERING' || c.recState === 'OUT_OF_CONTROL') && c.d * G.pit.side < wallAbs;
    if (missedOnWall || wedgedAtEntry) {
      // Missed pit entry or knocked back onto track side of the solid pit wall: abort stop
      if (c.pitState === 'entry' || c.pitState === 'lane') c.stops = Math.max(0, c.stops - 1);
      c.pitState = 'none'; c.pitReq = false; c.pitT = 0; c.pitDur = 0; c.pitYieldT = 0;
      c.laneOff = c.laneOffTgt = c.d - lineAt(G, c.s); c.laneSlope = 0; c.tgt = c.tgtSmooth = c._lastTgt = c.d; c._extTgt = false;
    }
  }
  if (c.pitState !== 'none' && (c.pitState === 'box' || (c.recState !== 'OUT_OF_CONTROL' && c.recState !== 'RECOVERING'))) {
    const pitLimit = R.carKind === 'kart' ? 16.7 : 22.2;
    const stallS = G.pit.stalls[c.id % 10];
    c.inCmd.rev = false;
    if (c.pitState === 'entry') {
      const distToLine = Math.max(0, G.pit.limitStartS - sRel);
      const aEntry = Math.min(R.veh.maxBrakeG * 9.81 * 0.62, 13.5);
      const lineV = Math.sqrt(pitLimit * pitLimit + 2 * aEntry * distToLine);
      const psStall = pose(G, stallS, G.pit.boxD ?? G.pit.laneD);
      const distToStall = Math.min(stallS - sRel, Math.hypot(psStall.x - c.x, psStall.y - c.y));
      const stopV = distToStall > 0.15 ? Math.sqrt(2 * 3.8 * Math.max(0, distToStall - 0.15)) : 0;
      const baseV = Math.min(lineV, stopV);
      const tgtV = pitTrafficCap(R, c, sRel, baseV);
      c.inCmd.thr = c.v < tgtV ? clamp((tgtV - c.v) / 4, 0, 0.9) : 0;
      c.inCmd.brk = c.v > tgtV ? clamp((c.v - tgtV) / 2.5, 0, 0.95) : 0;
      if (sRel >= G.pit.limitStartS) c.pitState = 'lane';
    } else if (c.pitState === 'lane') {
      const distToStall = stallS - sRel;
      const baseV = distToStall > 0.15 ? Math.min(pitLimit * 0.92, Math.sqrt(2 * 3.2 * Math.max(0, distToStall - 0.15))) : 0;
      const tgtV = pitTrafficCap(R, c, sRel, baseV);
      c.inCmd.thr = c.v < tgtV ? clamp((tgtV - c.v) / 3, 0, 0.6) : 0;
      c.inCmd.brk = c.v > tgtV ? clamp((c.v - tgtV) / 2, 0, 1.0) : 0;
      if ((Math.abs(distToStall) < 0.9 && c.v < 1.2) || sRel > stallS + 1.2) {
        c.pitState = 'box'; c.pitYieldT = 0;
        c.inCmd.thr = 0; c.inCmd.brk = 1; c.inCmd.str = 0;
      }
    } else if (c.pitState === 'box') {
      c.inCmd.thr = 0; c.inCmd.brk = 1; c.inCmd.str = 0;
      c.pitT = Math.max(0, c.pitT - h);
      if (c.pitT <= 0) {
        const blocked = R.cars.some(o => {
          if (o === c || o.out || o.done) return false;
          if (o.pitState !== 'entry' && o.pitState !== 'lane' && o.pitState !== 'exit') return false;
          if (o.v <= 2.0) return false;
          const ds = sRelOf(G, o.s) - sRel;
          return ds >= -R.L * 4.2 && ds <= R.L * 1.2;
        });
        if (blocked && c.pitYieldT < 3.5) {
          c.pitYieldT += h;
          c.inCmd.thr = 0;
          c.inCmd.brk = 1;
        } else {
          c.pitYieldT = 0;
          c.wear = c.twoStop ? Math.min(c.wear, 0.35) : 0;
          c.damage = 0;
          c.steerBias = 0;
          c.latGripPen = 0;
          if (c.cornerDmg) for (const d of c.cornerDmg) { d.toe = 0; d.grip = 1; d.flat = false; d.detached = false; d.tethered = true; }
          c.frontAeroLoss = 0;
          c.rearAeroLoss = 0;
          c.puncture = 0;
          c.fuel = R.stint * c.st.fuel;
          c.pitState = 'exit';
        }
      }
    } else if (c.pitState === 'exit') {
      const tgtV = pitTrafficCap(R, c, sRel, pitLimit * 0.95);
      const maxExitThr = Math.abs(c.in.str || 0) > 0.35 || Math.abs(c.yaw || 0) > 0.35 ? 0.35 : 0.65;
      c.inCmd.thr = c.v < tgtV ? clamp((tgtV - c.v) / 4, 0, maxExitThr) : 0;
      if (c.inCmd.thr > 0 && (c.rearSat || 0) > 0.92) c.inCmd.thr *= 0.4;
      c.inCmd.brk = c.v > tgtV ? clamp((c.v - tgtV) / 4, 0, 0.8) : 0;
      if (sRel >= G.pit.exitEndS || (sRel < G.pit.entryStartS && sRel > -G.L * 0.25)) {
        c.pitState = 'none';
        c.laneOff = c.laneOffTgt = c.d - lineAt(G, c.s); c.laneSlope = 0; c.tgt = c.tgtSmooth = c._lastTgt = c.d; c._extTgt = false;
        ev.push({ type: 'pitOut', c });
      }
    }
  }
}

const _wSurf = ['asphalt', 'asphalt', 'asphalt', 'asphalt'];
const _wMu = new Float64Array(4);
const _wCrr = new Float64Array(4);
const _wZ = new Float64Array(4);
const _wSlopeD = new Float64Array(4);
const _wSlopeS = new Float64Array(4);
const _floorKerbH = new Float64Array(3);
const _kCol = { h: 0, dhDd: 0, dhDs: 0, active: false, kind: 0 };

function wrapDs(ds, L) {
  let d = ds % L;
  if (d > L * 0.5) d -= L;
  if (d < -L * 0.5) d += L;
  return d;
}

const SPILL_BINS = 8;
const TRACK_CLEAN_COLS = 6;

function ensureTrackClean(R) {
  if (R.trackClean) return R.trackClean;
  const G = R.G;
  const rows = Math.max(1, Math.ceil(G.N / 4));
  const arr = new Float32Array(rows * TRACK_CLEAN_COLS);
  for (let r = 0; r < rows; r++) {
    const seg = Math.min(G.N - 1, r * 4);
    const lineD = lineAt(G, seg * G.ds);
    for (let col = 0; col < TRACK_CLEAN_COLS; col++) {
      const dCol = ((col + 0.5) / TRACK_CLEAN_COLS * 2 - 1) * G.hw;
      const dist = Math.abs(dCol - lineD);
      arr[r * TRACK_CLEAN_COLS + col] = clamp(1 - Math.max(0, dist - 1.4) / Math.max(2.0, G.hw * 0.85), 0, 1);
    }
  }
  R.trackClean = arr;
  return arr;
}

function trackCleanIndex(R, seg_i, d_i) {
  const G = R.G;
  const row = Math.min(Math.ceil(G.N / 4) - 1, seg_i >> 2);
  const col = clamp(Math.floor(((d_i / Math.max(1, G.hw)) * 0.5 + 0.5) * TRACK_CLEAN_COLS), 0, TRACK_CLEAN_COLS - 1);
  return row * TRACK_CLEAN_COLS + col;
}

export function addSpill(R, s, d, kind, amount, r = 1.8, ang = null) {
  if (!R || !R.G) return null;
  const G = R.G;
  if (Math.abs(d) > G.hw + 0.6) return null;
  if (!R.spills) R.spills = [];
  const sn = ((s % G.L) + G.L) % G.L;
  for (let i = 0; i < R.spills.length; i++) {
    const sp = R.spills[i];
    if (sp.kind === kind && Math.abs(wrapDs(sp.s - sn, G.L)) < 1.15 && Math.abs(sp.d - d) < 0.9) {
      sp.r = Math.min(3.4, Math.max(sp.r, r));
      if (!sp.bins) sp.bins = new Array(SPILL_BINS).fill(sp.amount);
      const bf = clamp((d - (sp.d - sp.r)) / (2 * sp.r), 0, 1) * (SPILL_BINS - 1);
      let sum = 0, peak = 0;
      for (let b = 0; b < SPILL_BINS; b++) {
        const w = Math.max(0.35, 1 - Math.abs(b - bf) * 0.28);
        sp.bins[b] = Math.min(1, sp.bins[b] + amount * 0.65 * w);
        sum += sp.bins[b];
        if (sp.bins[b] > peak) peak = sp.bins[b];
      }
      sp.amount = sum / SPILL_BINS;
      sp.peak = peak;
      sp.depositVer = (sp.depositVer || 1) + 1;
      return sp;
    }
  }
  if (R.spills.length >= 120) {
    let minIdx = 0;
    for (let i = 1; i < R.spills.length; i++) {
      if (R.spills[i].amount < R.spills[minIdx].amount) minIdx = i;
    }
    R.spills.splice(minIdx, 1);
  }
  const id = R.nextSpillId = (R.nextSpillId || 1) + 1;
  const wp = pose(G, sn, d);
  const base = clamp(amount, 0.12, 1);
  const sp = {
    id,
    s: sn,
    d,
    wx: wp.x,
    wy: wp.y,
    ang: Number.isFinite(ang) ? ang : wp.a,
    r,
    kind,
    peak: base,
    amount: base,
    bins: new Array(SPILL_BINS).fill(base),
    depositVer: 1,
    seed: (id * 7919) % 1000,
  };
  R.spills.push(sp);
  return sp;
}

export function querySpill(R, s, d) {
  const spills = R.spills;
  if (!spills || !spills.length) return null;
  const L = R.G.L;
  let bestSp = null, bestW = 0, bestBinF = 3.5;
  for (let i = 0; i < spills.length; i++) {
    const sp = spills[i];
    if (sp.amount <= 0.02) continue;
    const dd = sp.d - d;
    if (Math.abs(dd) > sp.r) continue;
    const ds = wrapDs(sp.s - s, L);
    if (Math.abs(ds) > sp.r) continue;
    const dist = Math.hypot(ds, dd);
    if (dist < sp.r) {
      const rw = 1 - dist / sp.r;
      let binD = sp.amount, binF = 3.5;
      if (sp.bins) {
        binF = clamp((d - (sp.d - sp.r)) / (2 * sp.r), 0, 1) * (sp.bins.length - 1);
        const b0 = Math.floor(binF), b1 = Math.min(sp.bins.length - 1, b0 + 1);
        const f = binF - b0;
        binD = sp.bins[b0] * (1 - f) + sp.bins[b1] * f;
      }
      const eff = rw * binD;
      if (eff > bestW) { bestW = eff; bestSp = sp; bestBinF = binF; }
    }
  }
  return bestSp ? { spill: bestSp, weight: bestW / Math.max(1e-4, bestSp.amount), density: bestW, binF: bestBinF } : null;
}

// Integrate the car, collide with barriers, map back to track coordinates, and score the lap.
function stepCar(R, c, pace, act, h, rng, ev) {
  const G = R.G, { m } = pace;
  const pitActive = c.pitState !== 'none';

  // 2. Per-wheel surface, physical ground height & dirt/gravel spill sampling
  const surf = surfaceAt(G, c.s, c.d, c.segIdx, pitActive);
  if (!c.tireDirt) c.tireDirt = [0, 0, 0, 0];
  if (!c.tireDirtKind) c.tireDirtKind = ['dirt', 'dirt', 'dirt', 'dirt'];
  c.spillCool = Math.max(0, (c.spillCool || 0) - h);
  c.kerbSparkCool = Math.max(0, (c.kerbSparkCool || 0) - h);

  const cosT = Math.cos(c.theta), sinT = Math.sin(c.theta);
  const seg0 = c.segIdx;
  const tx = G.tx ? G.tx[seg0] : Math.cos(G.ang[seg0]);
  const ty = G.ty ? G.ty[seg0] : Math.sin(G.ang[seg0]);
  const nx = G.nx[seg0], ny = G.ny[seg0];
  const lf = R.veh.lf, lr = R.veh.lr, halfT = R.veh.trackW * 0.5;
  const trackType = R.trackType || G.type;

  for (let i = 0; i < 4; i++) {
    const lx = i < 2 ? lf : -lr;
    const ly = (i % 2 === 0 ? 1 : -1) * halfT;
    const dxW = cosT * lx - sinT * ly;
    const dyW = sinT * lx + cosT * ly;
    const s_i = ((c.s + dxW * tx + dyW * ty) % G.L + G.L) % G.L;
    const d_i = c.d + dxW * nx + dyW * ny;
    const seg_i = Math.floor(s_i / G.ds) % G.N;

    const surf_i = surfaceAt(G, s_i, d_i, seg_i, pitActive);
    let gz_i;
    if (surf_i === 'kerb') {
      kerbColliderAt(G, s_i, d_i, seg_i, _kCol);
      gz_i = _kCol.h;
      _wSlopeD[i] = _kCol.dhDd;
      _wSlopeS[i] = _kCol.dhDs;
    } else {
      gz_i = surfaceHeightAt(G, s_i, d_i, seg_i, surf_i, trackType);
      _wSlopeD[i] = 0;
      _wSlopeS[i] = 0;
    }
    let muMult = 1.0;
    let crrAdd = 0.0;

    if (surf_i === 'asphalt') {
      const tc = ensureTrackClean(R);
      const tcIdx = trackCleanIndex(R, seg_i, d_i);
      const clean = tc[tcIdx];
      // Uncleared loose dust/sand outside the driven line reduces per-tire grip until swept by traffic
      muMult = 0.93 + 0.085 * clean;
      if (clean < 1 && c.v > 3) {
        tc[tcIdx] = Math.min(1, clean + h * (0.045 + 0.0022 * c.v));
      }
    }

    const wx_i = c.x + dxW, wy_i = c.y + dyW;
    if (surf_i === 'gravel' || surf_i === 'grass' || surf_i === 'dirt') {
      const pickKind = surf_i === 'gravel' ? 'gravel' : 'dirt';
      c.tireDirt[i] = Math.min(1, c.tireDirt[i] + h * (surf_i === 'gravel' ? 1.15 : 0.70));
      c.tireDirtKind[i] = pickKind;
      if (!pitActive && c.v > 7 && Math.abs(d_i) < G.hw + 3.2 && c.spillCool <= 0) {
        const vLatTrack = c.vx * nx + c.vy * ny;
        if (Math.sign(d_i) * vLatTrack < 1.5 || Math.abs(c.beta || 0) > 0.14) {
          const dSpill = Math.sign(d_i) * Math.max(0, G.hw - 0.25 - rng() * 0.85);
          const sSpill = s_i + (rng() - 0.5) * 1.4;
          const sp = addSpill(R, sSpill, dSpill, pickKind, 0.20 + 0.28 * (c.v / 50), 0.80 + rng() * 1.15, c.theta);
          c.spillCool = 0.04 + rng() * rng() * 0.34;
          if (sp) ev.push({ type: 'spill', kind: pickKind, s: s_i, d: dSpill, wx: wx_i, wy: wy_i, c });
        }
      }
    } else if (surf_i === 'asphalt' || surf_i === 'kerb') {
      if (c.tireDirt[i] > 0.02) {
        muMult *= 1 - c.tireDirt[i] * 0.22;
        if (c.tireDirt[i] > 0.35 && c.v > 4 && c.spillCool <= 0) {
          const sSpill = s_i + (rng() - 0.5) * 1.4;
          const sp = addSpill(R, sSpill, d_i + (rng() - 0.5) * 0.55, c.tireDirtKind[i], 0.16 + c.tireDirt[i] * 0.26, 0.75 + rng() * 1.25, c.theta);
          c.spillCool = 0.03 + rng() * rng() * 0.32;
          if (sp) ev.push({ type: 'spill', kind: c.tireDirtKind[i], s: s_i, d: d_i, wx: wx_i, wy: wy_i, c });
        }
        c.tireDirt[i] = Math.max(0, c.tireDirt[i] - h * (0.14 + 0.007 * c.v));
      }
      const q = querySpill(R, s_i, d_i);
      if (q) {
        const w = q.density;
        if (w > 0.02) {
          muMult *= 1 - w * (q.spill.kind === 'gravel' ? 0.36 : 0.24);
          crrAdd += w * (q.spill.kind === 'gravel' ? 0.085 : 0.035);
          gz_i += w * (q.spill.kind === 'gravel' ? 0.012 : 0.006) * Math.sin(s_i * 6.5 + i);
          if (q.spill.bins) {
            const bins = q.spill.bins, nB = bins.length;
            const bc = Math.round(q.binF);
            const sweep = h * (0.12 + 0.006 * c.v);
            const wake = h * (0.015 + 0.0006 * c.v);
            let sum = 0, peak = 0;
            for (let b = 0; b < nB; b++) {
              const distB = Math.abs(b - bc);
              const dec = distB === 0 ? sweep : distB === 1 ? sweep * 0.6 : wake;
              bins[b] = Math.max(0, bins[b] - dec);
              sum += bins[b];
              if (bins[b] > peak) peak = bins[b];
            }
            q.spill.amount = sum / nB;
            q.spill.peak = peak;
          } else {
            q.spill.amount -= h * (0.035 + 0.0016 * c.v);
          }
          if (c.v > 10 && c.spillCool <= 0) {
            ev.push({ type: 'spillKick', kind: q.spill.kind, s: s_i, d: d_i, wx: wx_i, wy: wy_i, intensity: w });
            c.spillCool = 0.14;
          }
        }
      }
    }

    _wSurf[i] = surf_i;
    _wMu[i] = muMult;
    _wCrr[i] = crrAdd;
    _wZ[i] = gz_i;
  }

  if (R.spills && R.spills.length) {
    for (let i = R.spills.length - 1; i >= 0; i--) {
      if (R.spills[i].amount < 0.04) R.spills.splice(i, 1);
    }
  }

  if (pitActive || Math.abs(c.d) < G.hw - 2.5) {
    _floorKerbH[0] = 0; _floorKerbH[1] = 0; _floorKerbH[2] = 0;
  } else {
    for (let k = 0; k < 3; k++) {
      const lxK = k === 0 ? lf * 1.12 : 0;
      const lyK = k === 0 ? 0 : (k === 1 ? halfT * 0.82 : -halfT * 0.82);
      const dxK = cosT * lxK - sinT * lyK;
      const dyK = sinT * lxK + cosT * lyK;
      const sK = ((c.s + dxK * tx + dyK * ty) % G.L + G.L) % G.L;
      const dK = c.d + dxK * nx + dyK * ny;
      const segK = Math.floor(sK / G.ds) % G.N;
      _floorKerbH[k] = kerbColliderAt(G, sK, dK, segK, _kCol).h;
    }
  }

  stepVehicle(c, R.veh, h, {
    surface: surf,
    wheelSurf: _wSurf,
    wheelMu: _wMu,
    wheelCrr: _wCrr,
    wheelZ: _wZ,
    wheelSlopeD: _wSlopeD,
    wheelSlopeS: _wSlopeS,
    floorKerbH: _floorKerbH,
    muScale: pace.muScale,
    powerScale: pace.powerScale,
    dragScale: pace.dragScale,
    downforceScale: pace.downforceScale,
    bankRad: G.bank[c.segIdx],
    bankSign: Math.sign(G.signedK[c.segIdx]),
    trackTx: tx,
    trackTy: ty,
    trackNx: nx,
    trackNy: ny,
    kappa: G.ks[c.segIdx],
    speedLimit: (c.pitState === 'lane' || c.pitState === 'exit') ? (R.carKind === 'kart' ? 16.7 : 22.2) : 0,
  });

  if (c.kerbScrape > 0.20 && c.v > 12 && c.kerbSparkCool <= 0) {
    ev.push({ type: 'kerbScrape', c, s: c.s, d: c.d, imp: c.kerbScrape });
    c.kerbSparkCool = 0.09;
  }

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
      d.tethered = sev <= 3.2;
      ev.push({ type: 'partBreak', part: 'wheelTether', cornerIdx: idx, s: c.s, d: c.d, imp: sev, c });
      if (!c.out) retire(R, c, 'Detached wheel', rng, ev);
    }
  }
  if (c.landImp > 0.4 || c.bottomImp > 0.35) ev.push({ type: 'landing', c, imp: Math.max(c.landImp, c.bottomImp), bottom: c.bottomImp > 0.35, s: c.s, d: c.d });
  if (c.rollImp > 0.35) {
    ev.push({ type: 'rollImpact', s: c.s, d: c.d, imp: c.rollImp, c });
    if (c.rollImp > 1.2) {
      ev.push({ type: 'partBreak', part: 'body', cornerIdx: -1, s: c.s, d: c.d, imp: c.rollImp, c });
    }
  }
  if (Math.abs(c.omega) > 4.5 || c.recState === 'OUT_OF_CONTROL' || (Math.abs(c.beta) > 0.60 && c.v > 6)) c.spinT = Math.max(c.spinT, 0.5);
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
  const onKerbSide = G.type !== 'oval' && (c.d < 0 ? G.kerbL?.[c.segIdx] : G.kerbR?.[c.segIdx]);
  const trackLim = onKerbSide ? G.hw + 0.45 : G.hw;
  c.offTrack = c.pitState === 'none' && !R.street && (R.oval ? Math.abs(c.d) > G.hw * 1.45 : Math.abs(c.d) > trackLim);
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
  const baseLine = lineAt(G, c.s);
  const cnNow = G.cn[c.segIdx];
  const kerbLim = G.hw - R.W * 0.42;
  const kerbLHere = !!G.kerbL?.[c.segIdx];
  const kerbRHere = !!G.kerbR?.[c.segIdx];
  let wantD = R.sc > 0
    ? baseLine
    : baseLine + c.drv.lineBias * G.hw * (cnNow > 0.2 ? 0.22 : 0.04) + c.wanderD * (cnNow > 0.2 ? 0.45 : 0.06);
  if (R.sc <= 0 && cnNow < 0.15) {
    wantD = clamp(wantD, -lim * 0.90, lim * 0.90);
    const spAhead = querySpill(R, c.s + R.L * 3, wantD);
    if (spAhead && spAhead.density > 0.25) {
      wantD += (baseLine - wantD) * 0.5;
    }
  }
  if (R.sc <= 0 && !R.oval && !R.street) {
    const kerbHug = 0.88 + 0.10 * (c.drv?.aggression ?? 0.55);
    if (kerbLHere && baseLine < -G.hw * 0.32) {
      wantD = Math.min(wantD, -kerbLim * kerbHug);
    } else if (kerbRHere && baseLine > G.hw * 0.32) {
      wantD = Math.max(wantD, kerbLim * kerbHug);
    }
  }
  let A = null, ag = 1e9, lapper = false, haz = null, hg = 1e9; c.threat = false;
  const aSafe = safeBrakeA(R), buf = followBuf(R, c);
  const passScan = c.p < 0.35 ? R.L * 6 : Math.max(R.L * 6, R.L * 4 + c.v * 1.15);
  const passing = c.intent === 'PEEKING' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE';
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    const latWin = (g < R.L * 6 || passing) ? R.W * 2.2 : R.W * 1.35;
    if (g > 0 && g < passScan && g < ag && Math.abs(o.d - c.d) < latWin) { A = o; ag = g; }
    if (g > 0 && g < R.L * 5.5 && g < hg && (o.spinT > 0 || o.recState === 'OUT_OF_CONTROL' || o.recState === 'RECOVERING' || o.v < 6)) { haz = o; hg = g; }
    if (g < 0 && g > -R.L * 4) { if (o.p > c.p + .5) lapper = true; if (-g < R.L * 2.5 && o.p < c.p + .5) c.threat = true; }
  }
  const wreckScan = Math.max(R.L * 8, c.v * 1.3);
  for (const o of R.cars) {
    if (!wreckOnTrack(R, o)) continue;
    const g = sGapOf(G, o, c);
    if (g > 0 && g < wreckScan && g < hg) { haz = o; hg = g; }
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

  // Check lateral overlap (SIDE_BY_SIDE) + 2D time-to-collision (TTC) avoidance
  let lo = (!R.oval && !R.street && kerbLHere) ? -kerbLim : -lim;
  let hi = (!R.oval && !R.street && kerbRHere) ? kerbLim : lim;
  let beside = false;
  const sideMargin = R.openWheel ? R.W * 1.65 : R.W * 1.3;
  const angC = G.ang[c.segIdx];
  const txC = Math.cos(angC), tyC = Math.sin(angC), nxC = -tyC, nyC = txC;
  const vsC = c.vx * txC + c.vy * tyC, vdC = c.vx * nxC + c.vy * nyC;
  const besideGap = R.L * (R.sc > 0 ? 1.05 : (c.intent === 'SIDE_BY_SIDE' ? 1.12 : 0.97));
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    if (Math.abs(g) < besideGap) {
      beside = true;
      if (o.d >= c.d) hi = Math.min(hi, o.d - sideMargin); else lo = Math.max(lo, o.d + sideMargin); // leave a little air beside
      if (R.openWheel && Math.abs(o.d - c.d) < R.W * 1.15 && Math.abs(g) < R.L * 0.85 && c.intent !== 'ATTACK_INSIDE' && c.intent !== 'ATTACK_OUTSIDE') {
        c.back = Math.max(c.back, 0.12); // slight flinch/lift reflex when open wheels get dangerously close
      }
      continue;
    }
    if (R.sc <= 0 && g > -R.L * 1.4 && g < R.L * 4.5 && Math.abs(o.d - c.d) < R.W * 3.5) {
      const vsO = o.vx * txC + o.vy * tyC, vdO = o.vx * nxC + o.vy * nyC;
      const ds = g, dd = o.d - c.d, rvs = vsO - vsC, rvd = vdO - vdC;
      const vRel2 = rvs * rvs + rvd * rvd;
      if (vRel2 > 0.25) {
        const ttc = clamp(-(ds * rvs + dd * rvd) / vRel2, 0, 1.4);
        if (ttc > 0) {
          const dsCpa = Math.abs(ds + rvs * ttc);
          const ddCpa = Math.abs(dd + rvd * ttc);
          if (dsCpa < R.L * 1.08 && ddCpa < sideMargin) {
            const clear = sideMargin * (0.85 + 0.15 * (1 - ttc / 1.4));
            if (Math.abs(dd) >= R.W * 0.45) {
              if (dd > 0) hi = Math.min(hi, o.d - clear); else lo = Math.max(lo, o.d + clear);
            } else if (c.passSide !== 0) {
              if (c.passSide > 0) lo = Math.max(lo, o.d + clear); else hi = Math.min(hi, o.d - clear);
            } else {
              if (o.d >= 0) hi = Math.min(hi, o.d - clear); else lo = Math.max(lo, o.d + clear);
            }
          }
        }
      }
    }
  }
  for (const o of R.cars) {
    if (!wreckOnTrack(R, o)) continue;
    const g = sGapOf(G, o, c);
    if (Math.abs(g) < besideGap) {
      beside = true;
      if (o.d >= c.d) hi = Math.min(hi, o.d - sideMargin); else lo = Math.max(lo, o.d + sideMargin);
    }
  }
  // Hairpins: nobody can run further inside than full lock allows, so a car caught there tucks in behind.
  const inLim = R.inMax[idx(G, c.s + R.L * 2)];
  if (inLim > 0) hi = Math.min(hi, inLim); else if (inLim < 0) lo = Math.max(lo, inLim);

  const dv = A ? Math.max(0, c.v - A.v) : 0;
  const stopDist = dv > 0 ? (c.v * c.v - A.v * A.v) / (2 * aSafe) : 0;
  const pullOutGap = Math.max(R.L * 2.5, stopDist + buf + dv * 1.1 + R.L * 1.8);
  const closing = !!A && (c.v > A.v + 0.35 || c.vFree > A.v * 1.003);
  const laneBlocked = !A && (passing || c.intent === 'DRAFTING' || c.intent === 'SWITCHBACK');

  const brakingHold = (c.in.brk || 0) > 0.22 && (c.passSideT > 0 || passing || c.intent === 'DRAFTING');
  if (haz && c.reactT <= 0) {
    const leftClr = Math.abs(-lim - haz.d), rightClr = Math.abs(lim - haz.d);
    wantD = leftClr >= rightClr ? Math.max(-lim, haz.d - R.W * 1.8) : Math.min(lim, haz.d + R.W * 1.8);
    c.intent = 'AVOIDING';
    c.intentT = 0.22;
  } else if (beside) {
    c.intent = 'SIDE_BY_SIDE';
    c.intentT = 0.28;
  } else if (lapper && R.sc <= 0) {
    wantD = (baseLine > 0 ? -1 : 1) * lim * .9; // blue flag: move off the line
    c.intent = 'CLEAN_AIR';
  } else if (R.sc > 0) {
    c.intent = 'CLEAN_AIR'; // no overtaking under the safety car
  } else if (!brakingHold && (c.intentT <= 0 || laneBlocked || (c.p >= 0.35 && c.intentT <= 0.35 && (c.intent === 'CLEAN_AIR' || c.intent === 'DRAFTING') && closing && ag <= pullOutGap))) {
    c.intentT = 0.85 + rng() * 0.55;
    if (A && ag < passScan) {
      const defWide = A.intent === 'DEFENDING' || A.defT > 0 || (best > .25 && Math.abs(A.d - apex) > R.W * 0.9);
      if (defWide && best > .22 && ag < R.L * 3.0) {
        c.intent = 'SWITCHBACK';
        wantD = apex ? Math.sign(apex) * lim * .65 : baseLine;
      } else if ((c.p >= 0.35 && closing && ag <= pullOutGap) || ag < R.L * 1.9) {
        const pass = pickPassLane(R, c, act, A, ag, lim, apex, wantD);
        if (pass) {
          wantD = pass.d;
          if (c.passSide !== pass.side || c.passSideT <= 0) {
            c.passSide = pass.side;
            c.passSideT = 0.9 + rng() * 0.5;
          }
          const insideSign = Math.sign(apex || baseLine || 1);
          if (best <= .22) c.intent = 'PEEKING';
          else c.intent = Math.sign(wantD) === insideSign ? 'ATTACK_INSIDE' : 'ATTACK_OUTSIDE';
        } else {
          c.intent = 'DRAFTING';
          wantD = A.d + clamp(c.wanderD * 0.65, -R.W * 0.7, R.W * 0.7);
        }
        if (!R.oval && c.diveCool <= 0 && best > .32 && ag < R.L * 2.2 && G.cn[idx(G, c.s + R.L * 3)] > .25 && c.mode !== 'conserve' && c.diveT <= 0) {
          const diveChance = (agg * .50 + (c.drv?.skill ?? .6) * .15 + (c.drv.arch === 'Late Braker' ? .22 : 0) - pat * .20) * (1 - c.wear * .5);
          if (pass && rng() < diveChance) { c.diveT = 1.1; c.diveCool = 15 / R.rateScale; }
        }
      } else if (ag < R.L * 5.5) {
        c.intent = 'DRAFTING';
        wantD = A.d + clamp(c.wanderD * 0.65, -R.W * 0.7, R.W * 0.7);
      } else {
        c.intent = 'CLEAN_AIR';
      }
    } else if (c.threat && best > .22 && !A) {
      if (!c.defMoved && c.defT <= 0 && rng() < agg * (.35 + c.st.craft * .35)) {
        c.defSide = Math.sign(apex || baseLine || 1);
        c.defT = 1.6;
        c.defMoved = true;
      }
      if (c.defT > 0) {
        wantD = c.defSide * lim * .72;
        c.intent = 'DEFENDING';
      } else {
        c.intent = 'CLEAN_AIR';
      }
    } else {
      c.intent = 'CLEAN_AIR';
    }
  } else if (c.intent === 'DEFENDING' && c.defT > 0) {
    wantD = c.defSide * lim * .72;
  } else if (c.intent === 'DRAFTING' && A) {
    wantD = best > 0.22 && ag < R.L * 3.5
      ? clamp(A.d + c.peekSide * R.W * 0.65, -lim, lim)
      : A.d + clamp(c.wanderD * 0.65, -R.W * 0.7, R.W * 0.7);
  } else if ((c.intent === 'PEEKING' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE') && A) {
    const pass = pickPassLane(R, c, act, A, ag, lim, apex, wantD);
    if (pass) {
      wantD = pass.d;
      if (c.passSide !== pass.side || c.passSideT <= 0) {
        c.passSide = pass.side;
        c.passSideT = 0.9 + rng() * 0.5;
      }
    } else {
      c.intent = 'DRAFTING';
      c.intentT = 0;
      wantD = A.d + clamp(c.wanderD * 0.65, -R.W * 0.7, R.W * 0.7);
    }
  } else if (c.intent === 'SWITCHBACK') {
    wantD = apex ? Math.sign(apex) * lim * .65 : baseLine;
  }

  if (c.pitReq && c.pitState === 'none') {
    const sRel = sRelOf(G, c.s);
    if (sRel >= G.pit.entryStartS - 160 && sRel < G.pit.entryStartS) {
      wantD = G.pit.side * G.hw * (R.oval ? 0.90 : 0.72);
    }
  }
  c._extTgt = false;
  if (lo > hi) { c.laneOffTgt = c.d - baseLine; c.back = .5; return; }
  c.laneOffTgt = Math.max(lo, Math.min(hi, wantD)) - baseLine;
}

// Impulse car-car collision resolution with 2-point clipped manifolds and 6-iteration sequential impulses.
function resolve(R, act, rng, ev) {
  const G = R.G;
  const halfL = R.L * 0.5, halfW = R.W * 0.5, mass = R.veh.mass, Iz = R.veh.Iz;
  const T = R.telemetry;
  const yawResist = Math.max(1, 1.8 * R.dur);
  const contacts = [];
  const touched = new Set();
  const reproject = car => {
    const prevS = car.s;
    const prevP = car.p;
    const proj = project(G, car.x, car.y, car.segIdx);
    car.segIdx = proj.segIdx;
    car.s = proj.s;
    car.d = proj.d;
    let deltaS = proj.s - prevS;
    if (deltaS < -G.L * 0.5) deltaS += G.L;
    else if (deltaS > G.L * 0.5) deltaS -= G.L;
    if (!car.out) {
      car.p += deltaS / G.L;
      if (!car.done && car !== R.scCar && Math.floor(car.p) > Math.floor(prevP)) {
        cross(R, car, ev, rng);
      }
    }
    car.yaw = wrapA(car.theta - proj.heading);
    car.yawV = car.omega;
  };

  for (let a = 0; a < act.length; a++) {
    for (let b = a + 1; b < act.length; b++) {
      const x = act[a], y = act[b];
      if (Math.hypot(x.x - y.x, x.y - y.y) > R.L * 1.4) continue;
      const c = collectCarContacts(x, y, halfL, halfW, mass, Iz, mass, Iz, { openWheel: R.openWheel, carKind: R.carKind, yawResist });
      if (c) contacts.push(c);
    }
  }
  if (R.sc > 0 && R.scCar) {
    for (let a = 0; a < act.length; a++) {
      const x = act[a];
      if (Math.hypot(x.x - R.scCar.x, x.y - R.scCar.y) > R.L * 1.4) continue;
      const c = collectCarContacts(x, R.scCar, halfL, halfW, mass, Iz, R.scSpec.mass, R.scSpec.Iz, { openWheel: false, yawResist });
      if (c) { c.isSc = true; contacts.push(c); }
    }
  }
  for (const w of R.cars) {
    if (!wreckOnTrack(R, w)) continue;
    for (let a = 0; a < act.length; a++) {
      const x = act[a];
      if (Math.hypot(x.x - w.x, x.y - w.y) > R.L * 1.4) continue;
      const c = collectCarContacts(x, w, halfL, halfW, mass, Iz, mass, Iz, { openWheel: R.openWheel, carKind: R.carKind, yawResist });
      if (c) contacts.push(c);
    }
  }
  if (contacts.length) {
    const results = solveContactConstraints(contacts, 6);
    for (let k = 0; k < results.length; k++) {
      touched.add(results[k].a);
      touched.add(results[k].b);
    }
    for (const car of touched) reproject(car);
    for (let k = 0; k < results.length; k++) {
      const res = results[k];
      if (contacts[k].isSc) continue;
      const x = res.a, y = res.b;
      if (T) {
        T.contactCount++;
        T.impSum += res.jn;
        if (res.jn > T.maxImpulse) T.maxImpulse = res.jn;
      }
      x.yawV = x.omega; y.yawV = y.omega;
      if (Math.abs(x.omega) > 4.5 || x.recState === 'OUT_OF_CONTROL' || (Math.abs(x.beta) > 0.60 && x.v > 6)) x.spinT = Math.max(x.spinT, 0.5);
      if (Math.abs(y.omega) > 4.5 || y.recState === 'OUT_OF_CONTROL' || (Math.abs(y.beta) > 0.60 && y.v > 6)) y.spinT = Math.max(y.spinT, 0.5);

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
            const prevFront = victim.frontAeroLoss || 0;
            victim.frontAeroLoss = clamp(prevFront + 0.18 + rng() * 0.15, 0, 0.5);
            if (victim.frontAeroLoss > prevFront + 0.05) {
              ev.push({ type: 'partBreak', part: 'frontWing', cornerIdx: -1, s: victim.s, d: victim.d, imp: victim.frontAeroLoss - prevFront, c: victim });
            }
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
  // Low-speed physical separation for cars in the pit lane without race shunts/DNFs
  const pitCars = R.cars.filter(c => c.pitState !== 'none' && !c.out && !c.done);
  if (pitCars.length > 1) {
    const pitContacts = [];
    for (let a = 0; a < pitCars.length; a++) {
      for (let b = a + 1; b < pitCars.length; b++) {
        const x = pitCars[a], y = pitCars[b];
        if (Math.hypot(x.x - y.x, x.y - y.y) > R.L * 1.4) continue;
        const c = collectCarContacts(x, y, halfL, halfW, mass, Iz, mass, Iz, { openWheel: false, carKind: R.carKind, yawResist: 2.5 });
        if (c) pitContacts.push(c);
      }
    }
    if (pitContacts.length) {
      solveContactConstraints(pitContacts, 6);
      touched.clear();
      for (let k = 0; k < pitContacts.length; k++) {
        touched.add(pitContacts[k].a);
        touched.add(pitContacts[k].b);
      }
      for (const p of touched) {
        p.omega = clamp(p.omega, -2, 2);
        reproject(p);
      }
    }
  }
}

export function retire(R, c, why, rng, ev) {
  if (c.out || c.done) return;
  c.out = true; c.why = why; c.boost = ''; c.pitT = 0; c.pitReq = false;
  const stranded = why === 'Crash' || why === 'Beached' || why === 'Detached wheel';
  c.rec = 'wait';
  if (!stranded) c.fire = 0.22;
  ev.push({ type: 'dnf', c, why });
  maybeCaution(R, why === 'Beached' ? 0.65 : stranded ? 1 : 0.35, rng, ev);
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
    z: 0, vz: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0, isAirborne: false, landImp: 0, rollImp: 0,
    braking: false, steerBias: 0, latGripPen: 0, frontAeroLoss: 0, rearAeroLoss: 0, puncture: 0, interlockT: 0,
    in: { thr: 0, brk: 0, str: 0, rev: false },
  };
  ev.push({ type: 'sc', name: R.scName });
}

function stepSafetyCar(R, lead, h) {
  const G = R.G, sc = R.scCar, spec = R.scSpec;
  if (!sc || !spec) return;
  const pitting = !!sc.pitting;
  const sRel = ((((sc.s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
  if (pitting) sc.pitDoneT = (sc.pitDoneT || 0) + h;
  if ((sc.aiT = (sc.aiT || 0) - h) <= 0) {
    sc.aiT = 0.05;
    let vTgt = Math.min(R.k * 0.50, spec.vmax * 0.65);
    if (pitting) {
      if (sRel >= -4 && sRel <= G.pit.limitEndS) vTgt = 0;
      else if (sRel >= G.pit.entryStartS - 20 && sRel <= G.pit.limitEndS) vTgt = Math.min(vTgt, 18);
      else vTgt = Math.min(R.k * 0.58, spec.vmax * 0.72);
    } else if (lead) {
      const gLead = (sc.p - lead.p) * G.L;
      if (gLead > R.L * 6.0) vTgt *= 0.82;
      else if (gLead < R.L * 2.2) vTgt *= 1.12;
    }
    const nLook = Math.min(60, Math.floor(G.N * 0.35));
    const aeroK = (0.5 * 1.225 * (spec.ClA || 0)) / (spec.mass * 9.81);
    const aPlan = Math.min(spec.maxBrakeG, spec.mu0 * 0.50) * 9.81;
    const uSc = sc.s / G.ds, iSc0 = Math.floor(uSc) % G.N, fracSc = uSc - Math.floor(uSc);
    const scCapAt = j => {
      const k = R.kLocal ? R.kLocal[j] : G.ks[j];
      const cosB = G.cosBank[j], sinB = G.sinBank[j];
      const vRaw = maxCornerSpeedTrig(spec, k, cosB, sinB, 0.68);
      const ls = clamp(1 - (spec.loadSens || 0) * (1.4 * aeroK * vRaw * vRaw + 0.3), 0.68, 1.0);
      return maxCornerSpeedTrig(spec, k, cosB, sinB, 0.68 * ls) * (R.lockLim ? R.lockLim[j] : 1);
    };
    let vPlan = vTgt;
    for (let k = nLook; k >= 1; k--) {
      const j = (iSc0 + k) % G.N;
      vPlan = Math.min(scCapAt(j), Math.sqrt(vPlan * vPlan + 2 * aPlan * G.ds));
    }
    const vCapNow = scCapAt(iSc0) + (scCapAt((iSc0 + 1) % G.N) - scCapAt(iSc0)) * fracSc;
    vPlan = Math.min(vCapNow, Math.sqrt(vPlan * vPlan + 2 * aPlan * (1 - fracSc) * G.ds));
    sc.vd = Math.min(vTgt, vPlan);
  }
  const vd = sc.vd ?? Math.min(R.k * 0.50, spec.vmax * 0.65);
  const Ld = Math.max(R.L * 1.4, Math.min(24, R.L * 1.1 + sc.v * 0.32));
  let dLook = clampInside(R, sc.s + Ld, lineAt(G, sc.s + Ld));
  if (pitting && G.pit) {
    const sLookRel = ((((sc.s + Ld + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
    if (sLookRel >= G.pit.entryStartS - 18 && sLookRel <= G.pit.exitEndS) {
      const blend = clamp((sLookRel - (G.pit.entryStartS - 12)) / Math.max(10, G.pit.blendLen), 0, 1);
      const edgeD = G.pit.side * (G.hw - R.W * 0.8);
      dLook = edgeD + ((G.pit.fastD ?? G.pit.laneD) - edgeD) * blend;
    } else if (sLookRel < G.pit.entryStartS && sLookRel > G.pit.entryStartS - 120) {
      dLook = G.pit.side * (G.hw - R.W * 1.1);
    }
  }
  const tp = pose(G, sc.s + Ld, dLook);
  const alpha = wrapA(Math.atan2(tp.y - sc.y, tp.x - sc.x) - sc.theta);
  const ppStr = Math.atan2(2 * spec.wb * Math.sin(alpha), Ld) / spec.maxSteer;
  const omegaRef = sc.v * G.signedK[sc.segIdx];
  const scAlphaPeak = spec.alphaPeak || 0.14;
  const betaClamped = clamp(sc.beta || 0, -0.75, 0.75);
  const slideBlend = clamp((Math.abs(betaClamped) - 0.07) / 0.14, 0, 1);
  const kBetaStr = (0.95 / spec.maxSteer) * slideBlend;
  let slipFF = 0;
  if (sc.v > 8) {
    const aLatRef = sc.v * omegaRef;
    const fzTot = spec.mass * 9.81 + 0.5 * 1.225 * (spec.ClA || 0) * sc.v * sc.v;
    const aGripNom = spec.mu0 * 9.81 * (fzTot / spec.mass);
    slipFF = clamp(aLatRef / Math.max(8, aGripNom), -0.85, 0.85) * (scAlphaPeak * 0.55);
  }
  let strTgt = clamp((ppStr + slipFF / spec.maxSteer) * (1 - 0.5 * slideBlend) + kBetaStr * betaClamped - 0.14 * ((sc.omega || 0) - omegaRef), -1, 1);
  if (sc.v > 6) {
    const blend = clamp((sc.v - 6) / 6, 0, 1);
    const alphaLim = spec.maxSteer * (1 - blend) + (scAlphaPeak * 1.05) * blend;
    const deltaCenter = Math.atan2((sc.vLat || 0) + (sc.omega || 0) * spec.lf, Math.max(sc.vLon || 0, 3.0));
    const deltaClamped = clamp(strTgt * spec.maxSteer, deltaCenter - alphaLim, deltaCenter + alphaLim);
    strTgt = clamp(deltaClamped / spec.maxSteer, -1, 1);
  }
  const lag = 1 - Math.exp(-h / 0.07);
  sc.in.str = clamp(sc.in.str + (strTgt - sc.in.str) * lag, -1, 1);
  sc.in.rev = false;
  const vErr = vd - sc.v;
  let thrTgt = vErr > 0.4 ? 0.85 : vErr >= -0.3 ? clamp(0.45 + vErr * 0.65, 0, 0.85) : 0;
  if (thrTgt > 0 && ((sc.rearSat || 0) > 0.88 || Math.abs(sc.beta || 0) > 0.12 || Math.abs(sc.alphaF || 0) > scAlphaPeak * 0.95)) {
    thrTgt *= 0.25;
  }
  let brkTgt = vErr < -0.3 ? clamp((-vErr - 0.3) / 3.5, 0, 0.72) : 0;
  if ((sc.frontSat || 0) > 0.85) brkTgt *= clamp(1 - ((sc.frontSat || 0) - 0.85) * 3.0, 0.25, 1);
  if (Math.abs(sc.alphaF || 0) > scAlphaPeak * 0.55) {
    brkTgt *= clamp(1 - (Math.abs(sc.alphaF || 0) / scAlphaPeak - 0.55) * 1.1, 0.30, 1);
  }
  sc.in.thr = clamp(sc.in.thr + (thrTgt - sc.in.thr) * lag, 0, 1);
  sc.in.brk = clamp(sc.in.brk + (brkTgt - sc.in.brk) * lag, 0, 1);
  sc.braking = sc.in.brk > 0.25;

  const scInPit = pitting && G.pit && sRel >= G.pit.entryStartS - 20 && sRel <= G.pit.exitEndS + 10;
  stepVehicle(sc, spec, h, {
    surface: surfaceAt(G, sc.s, sc.d, sc.segIdx, scInPit),
    muScale: 1.0,
    bankRad: G.bank[sc.segIdx],
    bankSign: Math.sign(G.signedK[sc.segIdx]),
    trackNx: G.nx[sc.segIdx],
    trackNy: G.ny[sc.segIdx],
    kappa: G.ks[sc.segIdx],
  });
  resolveCarWallCollision(sc, R.L * 0.5, R.W * 0.5, spec.mass, spec.Iz, G, R.wall, scInPit);
  const prevS = sc.s;
  const proj = project(G, sc.x, sc.y, sc.segIdx);
  sc.segIdx = proj.segIdx; sc.s = proj.s; sc.d = proj.d;
  let deltaS = proj.s - prevS;
  if (deltaS < -G.L * 0.5) deltaS += G.L;
  else if (deltaS > G.L * 0.5) deltaS -= G.L;
  sc.p += deltaS / G.L;
  sc.yaw = wrapA(sc.theta - proj.heading);
  if (pitting) {
    const sRelAfter = ((((sc.s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
    if ((sRelAfter >= -6 && sRelAfter <= G.pit.limitEndS && Math.abs(sc.d) > G.hw * 1.05 && sc.v < 1.8) || sc.pitDoneT > Math.max(60, G.L / 12)) {
      R.scCar = null;
      return;
    }
  }
  if (!pitting && (sc.v < 2 || Math.abs(sc.yaw || 0) > 1.3) && R.scT > 2) sc.stallT = (sc.stallT || 0) + h;
  else sc.stallT = 0;
  if (sc.stallT > 3) {
    const ps = pose(G, sc.s, lineAt(G, sc.s));
    sc.x = ps.x; sc.y = ps.y; sc.theta = ps.a;
    sc.vx = Math.cos(ps.a) * 12; sc.vy = Math.sin(ps.a) * 12; sc.omega = 0;
    sc.v = 12; sc.vLon = 12; sc.vLat = 0; sc.yaw = 0; sc.stallT = 0;
  }
}

function scTick(R, act, h, ev) {
  if (R.sc <= 0) {
    if (R.scCar) stepSafetyCar(R, null, h);
    return;
  }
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
      for (const tr of R.trucks) if (tr.state === 'enroute' || tr.state === 'work') tr.state = 'return';
      R.scPhase = 'in'; R.scInT = 0; ev.push({ type: 'scIn' });
    }
  } else if (R.scPhase === 'in') {
    R.scInT = (R.scInT || 0) + h;
    const sc = R.scCar;
    const sRel = sc ? ((((sc.s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5 : 0;
    // IRL procedure: once "SC in this lap" is called, peel into pit entry on approach (never mid-lap)
    if (!sc || (R.scInT > 2.0 && G.pit && sRel >= G.pit.entryStartS - 130 && sRel <= G.pit.entryStartS + 10)) {
      R.scPhase = 'pitting';
      if (sc) { sc.pitting = true; sc.pitDoneT = 0; }
    }
  } else if (R.scPhase === 'pitting') {
    const sc = R.scCar;
    const sRel = sc ? ((((sc.s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5 : 0;
    const offTrackIntoPit = !sc
      || (G.pit && sRel >= G.pit.entryStartS - 10 && sRel <= G.pit.exitEndS && Math.abs(sc.d) > G.hw * 0.95);
    if (offTrackIntoPit) {
      R.sc = 0; R.scLead = null; R.scPhase = '';
      ev.push({ type: 'scEnd' });
    }
  }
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
  const G = R.G, pitD = G.pit?.laneD ?? (G.pitSide * G.hw * 1.6), maxSpd = Math.min(28, R.k * 0.42);
  if (R.sc > 0 && R.trucks.length < 2) {
    const wait = R.cars.find(c => c.rec === 'wait');
    if (wait) {
      wait.rec = 'work';
      const ps0 = pose(G, 0, pitD);
      R.trucks.push({
        p: 0, s: 0, d: pitD, x: ps0.x, y: ps0.y, theta: ps0.a, v: 0,
        state: 'enroute', targetCarId: wait.id, workT: 0, workDur: 4.2, crewProg: 0, hooked: false,
      });
      ev.push({ type: 'truckDispatch', c: wait });
    }
  }
  const driveTruckTo = (tr, targetS, targetD, cruiseSpd, stopAtTarget) => {
    const fwdDs = ((targetS - tr.s) % G.L + G.L) % G.L;
    const wantV = stopAtTarget ? Math.min(cruiseSpd, Math.max(2.5, Math.sqrt(2 * 6.5 * Math.max(0, fwdDs - 0.5)))) : cruiseSpd;
    const accel = wantV > tr.v ? 7.0 : -10.0;
    tr.v = clamp(tr.v + accel * h, 0, cruiseSpd);
    const stepS = Math.min(stopAtTarget ? fwdDs : 1e9, tr.v * h);
    tr.s = ((tr.s + stepS) % G.L + G.L) % G.L;
    tr.p = tr.s / G.L;
    tr.d += (targetD - tr.d) * Math.min(1, h * 2.4);
    const tp = pose(G, tr.s, tr.d);
    tr.x = tp.x; tr.y = tp.y; tr.theta = tp.a;
  };
  for (let i = R.trucks.length - 1; i >= 0; i--) {
    const tr = R.trucks[i], tgt = R.cars[tr.targetCarId];
    if (!tgt) { R.trucks.splice(i, 1); continue; }
    if (tr.state === 'enroute') {
      const stopS = (tgt.s + R.L * 1.15) % G.L;
      const fwdDs = ((stopS - tr.s) % G.L + G.L) % G.L;
      const wantD = fwdDs < 40 ? tgt.d : Math.sign(tgt.d || 1) * Math.min(G.hw * 0.75, Math.abs(tgt.d));
      driveTruckTo(tr, stopS, wantD, maxSpd, true);
      if (fwdDs <= Math.max(0.8, tr.v * h * 1.6)) {
        tr.s = stopS; tr.d = tgt.d; tr.v = 0;
        const tp = pose(G, tr.s, tr.d);
        tr.x = tp.x; tr.y = tp.y; tr.theta = tp.a;
        tr.state = 'work';
        tr.workDur = (tgt.fire > 0.2 ? 4.8 : 4.0) + rng() * 0.8;
        tr.workT = tr.workDur;
        tr.crewProg = 0;
        tr.hooked = false;
      }
    } else if (tr.state === 'work') {
      tr.v = 0;
      tr.workT -= h;
      tr.crewProg = clamp(1 - tr.workT / Math.max(0.1, tr.workDur), 0, 1);
      if (tr.crewProg >= 0.3 && tgt.fire > 0) tgt.fire = Math.max(0, tgt.fire - h * 0.5);
      if (tr.crewProg >= 0.62) tr.hooked = true;
      if (tr.workT <= 0) {
        tr.hooked = true;
        tr.state = 'tow';
        tgt.rec = 'towed';
        tgt.fire = 0;
        ev.push({ type: 'truckClear', c: tgt });
      }
    } else if (tr.state === 'tow') {
      const sRel = ((((tr.s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
      const entryS = G.pit ? G.pit.entryStartS : -80;
      const exitS = G.pit ? G.pit.exitEndS : 80;
      const limEndS = G.pit ? (G.pit.limitEndS || 30) : 30;
      const nearPit = G.pit && sRel >= entryS - 80 && sRel <= exitS;
      const wantD = nearPit ? pitD : G.pitSide * (G.hw + R.W * 0.25);
      const towSpd = Math.min(18, maxSpd * 0.72);
      const pitTargetS = ((entryS + 15) % G.L + G.L) % G.L;
      driveTruckTo(tr, nearPit ? pitTargetS : 0, wantD, towSpd, false);
      // Physically tow the wrecked car behind the truck on the tow strap
      const towS = ((tr.s - R.L * 1.18) % G.L + G.L) % G.L;
      const towD = tgt.d + (tr.d - tgt.d) * Math.min(1, h * 4.5);
      const cp = pose(G, towS, towD);
      tgt.s = towS; tgt.d = towD; tgt.x = cp.x; tgt.y = cp.y; tgt.theta = cp.a;
      tgt.v = tr.v; tgt.vx = Math.cos(cp.a) * tr.v; tgt.vy = Math.sin(cp.a) * tr.v;
      tgt.omega = 0; tgt.roll = 0; tgt.pitch = 0; tgt.z = 0;
      if (!G.pit || (nearPit && sRel >= entryS && sRel <= Math.max(limEndS, exitS - 10) && Math.abs(tr.d) > G.hw * 0.95)) {
        clearWreck(R, tgt);
        R.trucks.splice(i, 1);
      }
    } else if (tr.state === 'return') {
      const ds = ((0 - tr.s + G.L * 1.5) % G.L) - G.L * 0.5;
      if (Math.abs(ds) <= maxSpd * h * 1.5) { R.trucks.splice(i, 1); }
      else {
        driveTruckTo(tr, 0, pitD, maxSpd, false);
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
    if (L <= c.laps) return;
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
