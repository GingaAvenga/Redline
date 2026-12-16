// Race simulation: pure logic, no DOM. Orchestrates race lifecycle, vehicle stepping, collisions, and scoring.
import { geo, lineAt, idx, pose, project, surfaceAt, surfaceHeightAt, kerbColliderAt, solveRacingLine, pathCurvature } from './geometry.js';
import { buildSpec, buildTruckSpec, stepVehicle } from './physics.js';
import { resolveCarWallCollision, collectCarContacts, solveContactConstraints, collideCarWithDebris } from './collisions.js';
import { CAR, CAR_SHAPES, getPartSpec, MAX_TRACK_DEBRIS as DEBRIS_MAX } from './data.js';
import { clamp, wrapA, gauss, gapOf, onTrack, wreckOnTrack, refLineAt, insideLimits, evalPolicyMode, computePitRepairTime, pitLane, ensureTrackClean, trackCleanIndex, ensureSurfaceDeform, resetSurfaceDeform, sampleSurfaceDeform, stampSurfaceDeform, addSpill, querySpill, retire, deploySafetyCar, deployVSC, scTick, vscTick, clearWreck, trucksTick, updateRecoveryHazards, maybeCaution, checkEnd, initStandbySafetyCar, initMarshalPosts, marshalsTick } from './sim-control.js';
import { planSpeed, pedals, applyActuators, steerControl, recover, think, updateCornerAdapt, ADAPT_BINS } from './sim-ai.js';
import { evolveWheelContact, updateTireState, tireGrip } from './track-evolution.js';
import { advanceCall } from './pit-call.js';
import { hydrateDriverStyle } from './skills.js';

export { evalPolicyMode, computePitRepairTime, ensureSurfaceDeform, resetSurfaceDeform, sampleSurfaceDeform, stampSurfaceDeform, addSpill, querySpill, retire, deploySafetyCar, deployVSC };

const MODES = {
  conserve: { wear: .58, risk: .75, fuel: .92 },
  normal:   { wear: 1,   risk: 1,   fuel: 1 },
  push:     { wear: 1.7, risk: 1.35, fuel: 1.08 },
};
const DURABILITY = { kart: .78, formula: .72, gp: .70, indy: .74, gt: 1.05, proto: .95, hyper: .95, stock: 1.35, truck: 1.40 };
const SLIPSTREAM_CLASS = { kart: .15, gt: .17, truck: .20, formula: .22, stock: .24, proto: .24, hyper: .25, indy: .26, gp: .28 };
export const lapTime = (tier, track) => geo(track).T / (tier.vmax / 3.6);
export const raceLaps = (tier, track) => Math.min(40, Math.max(3, Math.round(tier.dur * 3 / lapTime(tier, track))));

const STRATS = [
  { k: 'zero', thr: 2, mode: 'normal' },   // stretch it: conserve only when the tires won't last
  { k: 'one', thr: .58, mode: 'normal' },
  { k: 'one', thr: .64, mode: 'normal' },
  { k: 'one', thr: .7, mode: 'normal' },
];

function mkCar(o, me, id, st) {
  return { id, me, name: o.name, num: o.num, c1: o.c1, c2: o.c2, team: o.team, st,
    p: 0, s: 0, d: 0, v: 0, vFree: 0, tgt: 0, think: 0, back: 0, ballast: 1, ahead: null, aheadGap: 1e9, threat: false,
    wear: 0, tireTemp: 0.5, pitOutPush: false, mode: 'normal', baseMode: 'normal', thr: .65, auto: false, strat: 'one', tires: 4, twoStop: false,
    pitT: 0, pitDur: 0, pitReq: false, stops: 0, damage: 0, spinT: 0, cool: 0, sec: 0,
    done: false, ghost: false, laps: 0, finT: 0, lapStart: 0, lastLap: null, best: null, gridPos: 0, led: 0,
    noise: 1, form: 1, out: false, why: '', fuel: Infinity, energy: 1, p2p: 0, drsOn: false, drsArmed: 0, omOn: false, boost: '',
    yaw: 0, yawV: 0, lockT: 0, braking: false, offTrack: false, fire: 0, rec: 'none',
    defT: 0, defSide: 0, defMoved: false, diveT: 0, diveCool: 0, rubCool: 0, interlockCool: 0, draftT: 0,
    battlePlan: null, sendItT: 0, sendItCool: 0, sendItCommitted: false,
    intent: 'CLEAN_AIR', intentT: 0, reactT: 0,
    scGapPref: 1, scSightSide: 1, scSightAmp: 0.30, scWeavePhase: 0, scWeaveFreq: 0.55, restartReactT: 0, _scFollowing: false, _scEmergencyBrake: false, scAhead: null, scAhead2: null,
    drv: hydrateDriverStyle(o.drv ? { ...o.drv } : { arch: 'Balanced', skill: .6, braking: .6, aggression: .55, composure: .6, patience: .6, consistency: .6, lineBias: 0 }, o.name, o.num),
    rivalId: o.rivalId || null, policy: null,
    x: 0, y: 0, theta: 0, vx: 0, vy: 0, omega: 0, segIdx: 0,
    vLon: 0, vLat: 0, beta: 0, axLon: 0, frontSat: 0, rearSat: 0, surface: 'asphalt',
    _syncP: 0, _syncD: 0, _syncV: 0,
    recState: 'NORMAL', recT: 0, recLeg: 0, recLegT: 0, recTotalT: 0, stallT: 0,
    pitState: 'none', aiT: 0,
    wanderD: 0, wanderTgt: 0, wanderT: 0, paceBias: 0, paceT: 0, strNoise: 0, strNoiseTgt: 0, peekSide: (id % 2 ? 1 : -1),
    z: 0, vz: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0, isAirborne: false, landImp: 0, bottomImp: 0, rollImp: 0, fz: [0, 0, 0, 0], comp: [0, 0, 0, 0], alpha: [0, 0, 0, 0], wheelLock: [false, false, false, false], wheelSpin: [false, false, false, false], slipPower: [0, 0, 0, 0], cornerDmg: [0, 1, 2, 3].map(() => ({ D: 0, toe: 0, grip: 1, flat: false, detached: false, tethered: true })), interlockT: 0,
    tireDirt: [0, 0, 0, 0], tireDirtKind: ['dirt', 'dirt', 'dirt', 'dirt'], wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'], wheelGroundZ: [0, 0, 0, 0], wheelGrassWear: [0, 0, 0, 0], spillCool: 0,
    steerBias: 0, baseSteerBias: 0, latGripPen: 0, baseLatGripPen: 0, frontAeroLoss: 0, rearAeroLoss: 0, puncture: 0,
    dragPen: 0, massDelta: 0, underfloorDragPen: 0, underfloorAeroPen: 0, debrisCutRisk: 0, slotDmg: {}, parts: o.parts ? { ...o.parts } : {}, pitRepairT: 0,
    passSide: 0, passSideT: 0, laneOff: 0, laneOffTgt: 0, laneSlope: 0, _lastTgt: 0, _extTgt: false,
    tgtSmooth: 0, vd: 0, vdSmooth: 0, vdPrev: 0, vdDropSmooth: 0, brkOverT: 0, brkOverAmt: 0,
    brkHoldT: 0, brkActive: false, vTrafficSmooth: 0, dragMultiplier: 1,
    _brakeCurveReq: false, _trafficBrakeReq: false, _trafficCoast: false,
    _inCorner: false, _projEdgeDist: 10, _vdHard: 0, _backLift: false,
    stuckT: 0, errT: 0, errCool: 0, errKind: '', frontSatSmooth: 0, pitYieldT: 0,
    adaptV: null, adaptD: null, _adaptBin: -1, _binPeakMiss: 0, _binPeakSat: 0, _binPeakCn: 0, _binLocked: false, _binOff: false, _binTraffic: false, _binTurnSign: 0,
    in: { thr: 0, brk: 0, str: 0, rev: false },
    inCmd: { thr: 0, brk: 0, str: 0, rev: false } };
}

// player: {name,num,c1,c2,team, st, mode, auto, thr, tires, ballast}; ai: [{name,num,c1,c2,team, st}]
export function newRace(tier, track, player, ai, rng, opts = {}) {
  const G = geo(track), laps = raceLaps(tier, track), dim = CAR[tier.car] || { lm: 4.8, w: .45 };
  const L = dim.lm, W = L * dim.w, feat = tier.feat || {};
  const base = lapTime(tier, track), k = tier.vmax / 3.6, rateScale = Math.min(1, track.base / base);
  const veh = buildSpec(tier);
  const R = { tier: tier.id, tierDepth: tier.depth || 0, track: track.id, carKind: tier.car, partKind: tier.spec || tier.car, openWheel: !!veh.openWheel, dur: DURABILITY[tier.car] || 1, G, L, W, feat, oval: track.type === 'oval', street: track.type === 'street',
    veh,
    scCar: null, scSpec: buildSpec({ car: 'gt', vmax: 270 }),
    incidentResponseMode: tier.incidentResponseMode || (tier.car === 'kart' ? 'marshals' : 'safety_car'), marshalPosts: [], scInCalled: false, scPickT: 0, scInT: 0,
    scPaceV: Math.min(k * 0.48, 270 / 3.6 * 0.62), scDeltaV: Math.min(k * 0.56, Math.min(k * 0.48, 270 / 3.6 * 0.62) * 1.18),
    truckSpec: buildTruckSpec(), truckSeq: 0,
    telemetry: opts.telemetry ? createTelemetry(tier.car, veh) : null,
    wall: track.type === 'street' ? G.hw * 1.16 : track.type === 'oval' ? G.hw * 1.12 : track.type === 'kart' ? G.hw * 2.4 : G.hw * 2.8, trucks: [],
    draft: track.draft || (track.type === 'oval' ? 1.3 : 1),
    laps, base, k, rateScale, pits: tier.pits, drsZones: track.drsZones || [], wearLap: tier.wear * track.wear / laps, pitLane: track.pit * (base / track.base), crash: track.crash,
    stint: feat.fuel ? Math.max(2, laps * .42) : Infinity, t: 0, state: 'grid', leaderDone: false, order: [], cars: [], fastest: null,
    sc: 0, scName: track.type === 'oval' ? 'Caution' : 'Safety car', scProb: feat.draft ? .95 : track.type === 'oval' ? .85 : .8, scUsed: 0,
    vsc: 0, vscT: 0, vscEndT: 0, vscUsed: 0,
    spills: [], nextSpillId: 1, debris: [], nextDebrisId: 1, localYellows: [], trackType: track.type, roadSurface: track.roadSurface || 'tarmac',
    isLoop: opts.isLoop !== undefined ? !!opts.isLoop : true,
    persistSurfaceDeform: !!opts.persistSurfaceDeform,
    dirty: track.type === 'oval' ? .015 : track.type === 'kart' ? .03 : .05 };
  if (opts.surfaceDeform) R.surfaceDeform = opts.surfaceDeform;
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
  for (let i = 0; i < G.N; i++) {
    R.lockLim[i] = 0.85 + 0.15 * Math.min(1, Math.abs(R.inMax[i]) / G.hw); // near full lock: tyres scrub, go in slower
  }
  // Vehicle-, barrier-, and kerb-aware racing corridor preserving G.line min-time apex & exit usage
  const baseLim = G.hw - W * 0.5 - (R.street ? 0.18 : 0.14);
  const corrLo = new Float64Array(G.N);
  const corrHi = new Float64Array(G.N);
  const narrowKerb = R.carKind === 'kart' || G.hw < 5.5;
  for (let i = 0; i < G.N; i++) {
    const sPos = i * G.ds;
    const sRel = ((((sPos + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
    const inPitSpan = !!(G.pit && sRel >= G.pit.entryStartS - 10 && sRel <= G.pit.exitEndS + 10);
    const wPos = (G.wallPos?.[i] ?? R.wall) - W * 0.5 - (R.street ? 0.46 : 0.62);
    const wNeg = (G.wallNeg?.[i] ?? R.wall) - W * 0.5 - (R.street ? 0.46 : 0.62);
    const kerbApexAllow = narrowKerb ? (G.hw - W * 0.5 + 0.08) : (G.hw - W * 0.5 + (R.street ? 0.16 : 0.34));
    const pitCap = G.hw - W * 0.78;
    const hiBase = Math.min(baseLim, wPos, (inPitSpan && G.pitSide > 0) ? pitCap : Infinity);
    const loBase = Math.min(baseLim, wNeg, (inPitSpan && G.pitSide < 0) ? pitCap : Infinity);
    corrHi[i] = (!R.oval && G.kerbR?.[i] === 1 && !(inPitSpan && G.pitSide > 0))
      ? Math.min(kerbApexAllow, wPos)
      : hiBase;
    corrLo[i] = -((!R.oval && G.kerbL?.[i] === 1 && !(inPitSpan && G.pitSide < 0))
      ? Math.min(kerbApexAllow, wNeg)
      : loBase);
  }
  R.corridorLo = corrLo;
  R.corridorHi = corrHi;
  if (R.oval) {
    R.corridorLine = new Float64Array(G.line);
  } else {
    const qpLine = solveRacingLine(G.cx, G.cy, G.nx, G.ny, G.ds, G.hw, corrLo, false, corrHi);
    if (!R.openWheel) {
      const tmpLine = new Float64Array(G.N);
      for (let i = 0; i < G.N; i++) {
        const wApex = 0.36 * clamp((G.cn[i] - 0.30) / 0.45, 0, 1);
        const minTimeD = clamp(G.line[i], corrLo[i], corrHi[i]);
        qpLine[i] = clamp(qpLine[i] + (minTimeD - qpLine[i]) * wApex, corrLo[i], corrHi[i]);
      }
      for (let pass = 0; pass < 4; pass++) {
        tmpLine.set(qpLine);
        for (let i = 0; i < G.N; i++) {
          const sm = 0.22 * tmpLine[(i - 1 + G.N) % G.N] + 0.56 * tmpLine[i] + 0.22 * tmpLine[(i + 1) % G.N];
          qpLine[i] = clamp(sm, corrLo[i], corrHi[i]);
        }
      }
    }
    R.corridorLine = qpLine;
  }
  R.corridorD1 = new Float64Array(G.N);
  R.corridorSignedK = new Float64Array(G.N);
  for (let i = 0; i < G.N; i++) {
    R.corridorD1[i] = (R.corridorLine[(i + 1) % G.N] - R.corridorLine[(i - 1 + G.N) % G.N]) / (2 * G.ds);
  }
  // Compute curvature from the AI's actual racing-line corridor (using track width + apex kerbs)
  // and apply an ~8-15m spatial rolling average so spline kinks do not trigger mid-bend speed dips.
  const crx = new Float64Array(G.N), cry = new Float64Array(G.N);
  const cSk = new Float64Array(G.N), cAbsK = new Float64Array(G.N);
  for (let i = 0; i < G.N; i++) {
    crx[i] = G.cx[i] + R.corridorLine[i] * G.nx[i];
    cry[i] = G.cy[i] + R.corridorLine[i] * G.ny[i];
  }
  pathCurvature(crx, cry, cSk, cAbsK);
  const smoothWinM = clamp(G.hw * 1.35, 8.5, 12.5);
  const smoothRad = Math.max(1, Math.round((smoothWinM * 0.5) / G.ds));
  const smoothW = new Float64Array(2 * smoothRad + 1);
  let wSum = 0;
  for (let j = -smoothRad; j <= smoothRad; j++) {
    const w = 1 - Math.abs(j) / (smoothRad + 1.25);
    smoothW[j + smoothRad] = w;
    wSum += w;
  }
  for (let i = 0; i < G.N; i++) {
    let sumAbs = 0, sumSigned = 0;
    for (let j = -smoothRad; j <= smoothRad; j++) {
      const kIdx = (i + j + G.N) % G.N;
      const w = smoothW[j + smoothRad];
      sumAbs += cAbsK[kIdx] * w;
      sumSigned += cSk[kIdx] * w;
    }
    const kSmooth = sumAbs / wSum;
    R.kLocal[i] = cAbsK[i] > 0.028 ? Math.max(kSmooth, cAbsK[i] * 0.85) : kSmooth;
    R.corridorSignedK[i] = sumSigned / wSum;
  }
  R.kSlope = new Float64Array(G.N);
  const rawKSlope = new Float64Array(G.N);
  const slopeStep = Math.max(1, Math.round(9.0 / G.ds));
  const slopeSpan = 2 * slopeStep * G.ds;
  for (let i = 0; i < G.N; i++) {
    const dk = (R.kLocal[(i + slopeStep) % G.N] - R.kLocal[(i - slopeStep + G.N) % G.N]) / slopeSpan;
    rawKSlope[i] = clamp(dk / 0.0008, -1, 1);
  }
  for (let i = 0; i < G.N; i++) {
    let ks = 0;
    for (let j = -2; j <= 2; j++) ks += rawKSlope[(i + j + G.N) % G.N] * gw5[j + 2];
    R.kSlope[i] = ks / 16;
  }
  R.chicaneFactor = new Float64Array(G.N).fill(1.0);
  if (!R.oval) {
    const rawCf = new Float64Array(G.N).fill(1.0);
    const speedScale = clamp(R.veh.vmax / 72, 0.25, 1.15);
    const minDistM = 18 * speedScale, maxDistM = 115 * speedScale;
    const minSteps = Math.max(2, Math.round(minDistM / G.ds));
    const maxSteps = Math.max(minSteps + 2, Math.round(maxDistM / G.ds));
    for (let i = 0; i < G.N; i++) {
      const k0 = G.signedK[i];
      if (Math.abs(k0) < 0.0055) continue;
      let maxRev = 0;
      for (let stepK = minSteps; stepK <= maxSteps; stepK++) {
        const k1 = G.signedK[(i + stepK) % G.N];
        if (k0 * k1 < 0 && Math.abs(k1) > 0.0055) {
          const dist = stepK * G.ds;
          const prox = clamp(1 - (dist - 25 * speedScale) / Math.max(10, 95 * speedScale), 0.25, 1.0);
          const rev = Math.sqrt(Math.abs(k0) * Math.abs(k1)) * prox;
          if (rev > maxRev) maxRev = rev;
        }
      }
      if (maxRev > 0.0055) {
        const cfFloor = R.carKind === 'kart' ? 0.97 : 0.89;
        rawCf[i] = clamp(1 - (maxRev - 0.0055) * 6.5, cfFloor, 1.0);
      }
    }
    for (let i = 0; i < G.N; i++) {
      let s = 0;
      for (let j = -2; j <= 2; j++) s += rawCf[(i + j + G.N) % G.N] * gw5[j + 2];
      R.chicaneFactor[i] = s / 16;
    }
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
  for (const c of R.cars) {
    c.adaptV = new Float32Array(ADAPT_BINS).fill(1.0);
    c.adaptD = new Float32Array(ADAPT_BINS).fill(0.0);
    c.fuel = R.stint * c.st.fuel; c.energy = c.st.ers; c.p2p = feat.p2p && !R.oval ? c.st.p2p : 0; c.form = 1 + gauss(rng) * (0.004 + c.st.noise * 0.15);
    const day = rng(); if (day < .1) c.form *= .994; else if (day > .93) c.form *= 1.006; // off weekends and hero weekends
    // Persistent caution habits: following distance, sightline side and weave amplitude/rhythm
    const agg = c.drv?.aggression ?? 0.55;
    c.scGapPref = clamp(0.92 + (1 - agg) * 0.28 + (rng() - 0.5) * 0.24, 0.85, 1.35);
    c.scSightSide = rng() < 0.5 ? -1 : 1;
    c.scSightAmp = 0.22 + rng() * 0.22;
    c.scWeavePhase = rng() * Math.PI * 2;
    c.scWeaveFreq = 0.42 + rng() * 0.26;
  }
  if (R.incidentResponseMode === 'safety_car') { R.scPhase = 'STANDBY_IN_PITS'; initStandbySafetyCar(R); }
  initMarshalPosts(R);
  return R;
}

// Grid from a short qualifying run: pace plus a little luck. Two columns, staggered.
export function grid(R, rng) {
  const q = c => c.st.pace * c.form * (.5 * c.st.grip + .5 * c.st.top) * c.ballast * (1 + gauss(rng) * .02);
  R.cars.map(c => ({ c, k: q(c) })).sort((a, b) => b.k - a.k).forEach(({ c }, i) => {
    c.gridPos = i + 1;
    c.rivalReads = null; c.nextBattleScan = 0;
    c.sendItT = c.sendItCool = 0; c.sendItCommitted = false;
    c.drivetrain = null; c.tireState = null; c.battlePlan = null;
    c.tireTemp = 0.5; c.pitOutPush = false;
    c.p = -(1.4 + i * 1.9) * R.L / R.G.L; c.s = (((c.p % 1) + 1) % 1) * R.G.L; c.d = (i % 2 ? 1 : -1) * R.G.hw * .42; c.tgt = c.d; c.tgtSmooth = c.d; c.v = 0; c.vdSmooth = 0; c.vdPrev = 0; c.vdDropSmooth = 0; c.lapStart = 0;
    c.brkHoldT = 0; c.brkActive = false; c.vTrafficSmooth = 0; c.dragMultiplier = 1;
    c._brakeCurveReq = false; c._trafficBrakeReq = false; c._trafficCoast = false;
    c._inCorner = false; c._projEdgeDist = 10; c._vdHard = 0; c._backLift = false;
    c.shallowEntry = 0; c.sbPhase = 0; c.sbInside = 0; c._hazTight = false; c._trailPress = 0; c._isBeside = false;
    c.passSide = 0; c.passSideT = 0; c.laneOff = c.d - refLineAt(R, c.s); c.laneOffTgt = c.laneOff; c.laneSlope = 0; c._lastTgt = c.tgt; c._extTgt = false;
    const ps = pose(R.G, c.s, c.d);
    c.x = ps.x; c.y = ps.y; c.theta = ps.a; c.vx = 0; c.vy = 0; c.omega = 0; c.segIdx = idx(R.G, c.s);
    c._syncP = c.p; c._syncD = c.d; c._syncV = c.v;
  });
}

const inFrac = (f, a, b) => a <= b ? (f >= a && f <= b) : (f >= a || f <= b);
const crossedFrac = (prevF, curF, target) => prevF <= curF ? (prevF < target && target <= curF) : (prevF < target || target <= curF);

function syncExtTgt(R, c) {
  c.laneOff = c.laneOffTgt = c.tgt - refLineAt(R, c.s);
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
    c.drivetrain = null; c.tireState = null; c.battlePlan = null;
    c.tireTemp = 0.5;
    c.aiT = 0;
    c.think = 0;
    c.passSide = 0; c.passSideT = 0;
    c.laneOff = c.d - refLineAt(R, c.s); c.laneOffTgt = c.laneOff; c.laneSlope = 0; c._lastTgt = c.tgt; c._extTgt = false;
    c.tgtSmooth = c.d;
    c.vdSmooth = 0;
    c.vdPrev = 0;
    c.vdDropSmooth = 0;
    c.brkHoldT = 0; c.brkActive = false; c.vTrafficSmooth = 0; c.dragMultiplier = 1;
    c._brakeCurveReq = false; c._trafficBrakeReq = false; c._trafficCoast = false;
    c._inCorner = false; c._projEdgeDist = 10; c._vdHard = 0; c._backLift = false;
    c.shallowEntry = 0; c.sbPhase = 0; c.sbInside = 0; c._hazTight = false; c._trailPress = 0; c._isBeside = false;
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
  if (R.state === 'racing' && R.leaderDone) closeChequer(R, ev);
  return ev;
}


// Chequered-flag time limit, like real race rules: once the winner is home, a car that has not
// taken the flag within two lap times (stuck in the pits, beached, wedged in a deadlock) is
// classified where it stands. A last line of defence so no race can ever run forever.
function closeChequer(R, ev) {
  if (R.t - R.flagT < Math.max(120, R.base * 2)) return;
  const rest = R.cars.filter(c => !c.done && !c.out).sort((a, b) => b.p - a.p);
  for (const c of rest) {
    c.done = true; c.ghost = true; c.finT = R.t; c.laps = Math.floor(c.p); c.pitReq = false; c.boost = '';
    R.order.push(c);
    ev.push({ type: 'finish', c });
  }
  R.order.sort((a, b) => b.laps - a.laps || a.finT - b.finT);
  checkEnd(R, ev);
}

function sub(R, h, rng, ev) {
  const G = R.G, lim = G.hw - R.W * 0.5 - (R.street ? 0.20 : 0.14);
  R.t += h;
  const act = R._act || (R._act = []);
  act.length = 0;
  for (let i = 0; i < R.cars.length; i++) if (onTrack(R.cars[i])) act.push(R.cars[i]);
  updateRecoveryHazards(R);
  if (R.sc > 0 || R.scCar) scTick(R, act, h, ev, rng);
  if (R.vsc > 0) vscTick(R, act, h, ev, rng);
  if (R.incidentResponseMode !== 'marshals' && (R.sc > 0 || R.trucks.length > 0)) trucksTick(R, h, rng, ev);
  for (let i = 0; i < act.length; i++) act[i].s = (((act[i].p % 1) + 1) % 1) * G.L;

  for (const c of R.cars) {
    tickTimers(c, h);
    if (c.leakT > 0 && c.rec !== 'done' && c.rec !== 'towed') {
      c.leakT -= h;
      c.dripT -= h;
      if (c.dripT <= 0) {
        addSpill(R, c.s, c.d, c.fluid, 0.32 + 0.05 * c.leakT, 1.35, c.theta);
        c.dripT = 0.22;
      }
    }
    if (c.me) advanceCall(R, c, h, ev);
    if (c.out || c.done || c.pitState !== 'none') c.battlePlan = null;
    if (c.out) { stepRetired(R, c, h, ev); continue; }
    if (c.ghost) { stepCoolDown(R, c, h); continue; }
    if (c.spinT > 0) c.spinT -= h;
    if (c.intentT > 0) c.intentT = Math.max(0, c.intentT - h);
    if (c.reactT > 0) c.reactT = Math.max(0, c.reactT - h);
    if (c.tgt !== c._lastTgt) syncExtTgt(R, c);
    if (c.pitState === 'none') {
      if ((c.think -= h) <= 0) { c.think = .07 + (1 - c.drv.skill) * .07 + rng() * .03; think(R, c, act, rng, lim); }
    } else {
      c.intent = 'CRUISING'; c.intentT = 0; c.ahead = null; c.aheadGap = 1e9; c.threat = false; c.back = 0;
    }

    if (c.me && c.policy && !c.done && c.pitState === 'none') c.mode = evalPolicyMode(R, c);
    const pace = paceAndBoosts(R, c, act, h);
  if (c.back > 0) c.back -= h;
  if (c.lockT > 0) c.lockT = Math.max(0, c.lockT - h);
  const isStalled = c.recState === 'NORMAL' ? c.vLon < 2.0 : (c.recState === 'REJOINING' && c.v < 1.2);
  const pitWedged = c.pitState !== 'none' && c.pitState !== 'box' && ((c.in.thr > 0.15 && c.vLon < 1.0) || Math.abs(c.yaw || 0) > 1.05);
  if (R.t > 3.0 && ((c.pitState === 'none' && isStalled && (R.sc <= 0 || c.in.thr > 0.15)) || pitWedged)) {
    c.stallT += h;
  } else {
    c.stallT = 0;
  }

    // the driver updates speed/tactics at 20 Hz, steering & actuators at 100 Hz; pit lane runs every substep
    c.aiT -= h;
    const inPit = c.pitState !== 'none';
    if (c.aiT <= 0 || inPit) {
      if (c.aiT <= 0) {
        c.aiT = 0.05;
        if (!inPit) {
          updateCornerAdapt(R, c);
          const vd = planSpeed(R, c, act, pace, lim, rng);
          pedals(R, c, vd, pace, rng);
          recover(R, c, act, vd, rng, ev);
        } else if (c.recState !== 'NORMAL' || c.stallT > 0.8) {
          recover(R, c, act, 8, rng, ev);
        }
      }
      pitLane(R, c, h, rng, ev);
    }
    if (c.pitState === 'none') {
      if (c.tgt !== c._lastTgt) {
        syncExtTgt(R, c);
      } else {
        const urgent = c.intent === 'AVOIDING' || c.intent === 'SIDE_BY_SIDE';
        const activeMove = c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'PEEKING' || c.intent === 'DEFENDING' || c.intent === 'SWITCHBACK';
        const blendDist = urgent ? Math.max(8, c.v * 0.28) : activeMove ? Math.max(12, c.v * 0.42) : Math.max(20, c.v * 0.78);
        const maxSlope = urgent ? Math.min(0.22, 5.5 / Math.max(c.v, 10)) : activeMove ? Math.min(0.18, 4.4 / Math.max(c.v, 10)) : Math.min(0.12, 3.0 / Math.max(c.v, 10));
        const diff = c.laneOffTgt - c.laneOff;
        const wantSlope = clamp(diff / blendDist, -maxSlope, maxSlope);
        const reversing = (c.laneSlope || 0) * wantSlope < 0;
        const maxSlopeRate = (urgent || reversing) ? 1.8 : activeMove ? 1.45 : 0.85;
        c.laneSlope += clamp(wantSlope - (c.laneSlope || 0), -maxSlopeRate * h, maxSlopeRate * h);
        const stepOff = c.laneSlope * Math.max(c.v, 5) * h;
        if (Math.abs(diff) < 0.02 && Math.abs(c.laneSlope) < 0.01) {
          c.laneOff = c.laneOffTgt;
          c.laneSlope = 0;
        } else if (Math.sign(stepOff) === Math.sign(diff) && Math.abs(stepOff) >= Math.abs(diff)) {
          c.laneOff = c.laneOffTgt;
          c.laneSlope *= 0.5;
        } else {
          c.laneOff += stepOff;
        }
        const lineNow = refLineAt(R, c.s);
        const loLim = R.corridorLo ? R.corridorLo[c.segIdx] : -lim;
        const hiLim = R.corridorHi ? R.corridorHi[c.segIdx] : lim;
        const rawTgt = lineNow + c.laneOff;
        c.tgt = clamp(rawTgt, loLim, hiLim);
        if (c.tgt !== rawTgt) {
          c.laneOff = c.tgt - lineNow;
          if ((c.tgt <= loLim + 1e-4 && c.laneSlope < 0) || (c.tgt >= hiLim - 1e-4 && c.laneSlope > 0)) {
            c.laneSlope = 0;
          }
        }
        c.tgtSmooth = c.tgt;
        c._lastTgt = c.tgt;
      }
    }
    steerControl(R, c);
    applyActuators(c, h);
    stepCar(R, c, pace, act, h, rng, ev);
  }
  act.length = 0;
  for (let i = 0; i < R.cars.length; i++) if (onTrack(R.cars[i])) act.push(R.cars[i]);
  resolve(R, act, rng, ev);
  stepDebris(R, act, h, rng, ev);
  if (R.marshalPosts && R.marshalPosts.length) marshalsTick(R, act, h, ev);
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
  if (c.brkHoldT > 0) c.brkHoldT = Math.max(0, c.brkHoldT - h);
  if (c.restartReactT > 0) c.restartReactT = Math.max(0, c.restartReactT - h);
}

// A retired car: coasts or slides to rest, then waits for recovery.
function stepRetired(R, c, h, ev) {
  if (c.rec === 'towed' || c.rec === 'marshal_pull') return;
  const G = R.G;
  if (c.fire > 0) {
    const coolRate = c.rec === 'done' ? 0.65 : (c.why === 'Crash' ? 0.025 : 0.055);
    c.fire = Math.max(0, c.fire - h * coolRate);
  }
  if (c.v >= 0.05) {
    let str = 0;
    if (c.why === 'Mechanical') {
      const side = Math.abs(c.d) > 0.4 ? Math.sign(c.d) : (G.pitSide || 1);
      const wall = (side >= 0 ? G.wallPos?.[c.segIdx] : G.wallNeg?.[c.segIdx]) ?? R.wall;
      const pullD = side * Math.min(wall - R.W * 0.65, G.hw + R.W * 0.9);
      const wantYaw = clamp((pullD - c.d) * 0.14, -0.35, 0.35);
      str = clamp((wantYaw - (c.yaw || 0)) * 2.2, -0.75, 0.75);
    }
    c.in.thr = 0; c.in.brk = c.fire > 0 ? 0.58 : (c.why === 'Mechanical' ? 0.25 : 0.35); c.in.str = str; c.in.rev = false;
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
    afterChassisStep(R, c, surf, h, ev);
    const proj = project(G, c.x, c.y, c.segIdx);
    c.segIdx = proj.segIdx; c.s = proj.s; c.d = proj.d;
    c.yaw = wrapA(c.theta - proj.heading); c.yawV = c.omega;
    const wRes = resolveCarWallCollision(c, R.L * 0.5, R.W * 0.5, R.veh.mass, R.veh.Iz, G, R.wall, false, { carKind: R.carKind, openWheel: R.openWheel, Ix: R.veh.Ix, Iy: R.veh.Iy, hcg: R.veh.hcg });
    if (wRes && wRes.hit && wRes.imp > R.veh.mass * 1.5) {
      for (const sw of wRes.slots || []) {
        applySlotImpulseDamage(R, c, sw.slot, sw.jn, sw.jt, sw.px, sw.py, wRes.nx, wRes.ny, null, ev, sw.cornerIdx);
      }
      const imp = Math.min(1, wRes.imp / (R.veh.mass * 12));
      ev.push({ type: 'wall', c, imp, s: c.s, d: c.d, fire: c.fire, px: wRes.px, py: wRes.py, nx: wRes.nx, ny: wRes.ny, rvx: c.vx, rvy: c.vy, material: wRes.bKind, barrierKind: wRes.barrierKind, relV: wRes.relVn, scrapeV: wRes.relVt, jn: wRes.jn, jt: wRes.jt });
    }
    if (c.v < 0.05) { c.vx = 0; c.vy = 0; c.omega = 0; c.v = 0; c.yawV = 0; }
  } else if (c.v > 0) {
    c.vx = 0; c.vy = 0; c.omega = 0; c.v = 0; c.yawV = 0;
  }
  if (c.v < 0.05) { c.vx = 0; c.vy = 0; c.omega = 0; c.v = 0; c.yawV = 0; }
  if (c.rec === 'wait' && R.sc <= 0 && c.v < 0.05 && R.incidentResponseMode !== 'marshals') {
    c.recT = (c.recT || 0) + h;
    if (c.recT > 25) { clearWreck(R, c); ev.push({ type: 'truckClear', c }); } // fallback if all marshal crews are busy
  }
}

// After the flag: cruise round on a cool-down lap, off the racing line, ignoring other cars.
function stepCoolDown(R, c, h) {
  const G = R.G;
  c.p += c.v * h / G.L; c.s = (((c.p % 1) + 1) % 1) * G.L; c.d += (c.tgt - c.d) * Math.min(1, h * 2);
  const ps = pose(G, c.s, c.d); c.x = ps.x; c.y = ps.y; c.theta = ps.a;
}

// Car pace this substep: map upgrades, field spread, modes, wear, damage, dirty air, draft and boosts into physics scales.
const _paceOut = { i: 0, cn: 0, m: 0, powerScale: 1, dragScale: 1, downforceScale: 1, muScale: 1 };

function paceAndBoosts(R, c, act, h) {
  const G = R.G;
  const i = idx(G, c.s), cn = G.cn[i], m = MODES[c.mode];
  const basePerf = c.st.pace * c.form * c.noise * c.ballast;
  const modePow = c.mode === 'push' ? 1.03 : c.mode === 'conserve' ? 0.975 : 1.0;
  const launchBoost = 1 + ((c.st.launch || 1) - 1) * clamp(1 - c.v / (R.veh.vmax * 0.75), 0, 1);
  let powerScale = Math.pow(basePerf, 2.0) * modePow * launchBoost;
  let dragScale = (1 / Math.pow(c.st.top || 1, 2.0)) * (1 / Math.pow(basePerf, 1.0)) * (1 + c.damage * 0.5);
  let downforceScale = Math.pow(c.st.grip || 1, 0.85) * Math.max(0.4, 1 - c.damage * 0.8);
  c.boost = '';
  const A = c.ahead;
  let inDraft = false, dirtyMu = 1, dirtyDf = 1, bestWake = 0;
  const wakeLatMax = R.W * 1.4;
  const bendW = clamp(1 - (cn - 0.12) / 0.22, 0.15, 1.0);
  const scanCars = act && act.length ? act : (A ? [A] : []);
  for (let si = 0; si < scanCars.length; si++) {
    const o = scanCars[si];
    if (o === c || !onTrack(o)) continue;
    const g = gapOf(R, o, c);
    if (g <= 0 || g > R.L + 38.5) continue;
    const latAbs = Math.abs(o.d - c.d);
    // dirty air: following closely through corners costs downforce and tire grip
    if (g < R.L * 4 && cn > 0.15 && latAbs < R.W * 1.5) {
      const dfLoss = clamp(R.dirty * 2.4 * (1 - g / (R.L * 4)), 0, 0.15);
      const muLoss = clamp(R.dirty * 0.35 * (1 - g / (R.L * 4)), 0, 0.03);
      dirtyDf = Math.min(dirtyDf, 1 - dfLoss);
      dirtyMu = Math.min(dirtyMu, 1 - muLoss);
    }
    // slipstream wake cone: 2m-38m bumper-to-bumper behind a lead car, within ~1.4 car widths laterally
    const distBehind = g - R.L;
    if (distBehind > 0.2 && distBehind < 38.0 && latAbs < wakeLatMax) {
      const lonW = distBehind >= 2.0
        ? Math.pow(clamp((38.0 - distBehind) / 36.0, 0, 1), 1.15)
        : (0.75 + 0.25 * clamp(distBehind / 2.0, 0, 1));
      const latU = latAbs / wakeLatMax;
      const latW = (1 - latU * latU) * (1 - latU * latU);
      const wake = lonW * latW * bendW;
      if (wake > bestWake) bestWake = wake;
    }
  }
  downforceScale *= dirtyDf;
  const classDraft = SLIPSTREAM_CLASS[R.carKind] ?? 0.20;
  inDraft = bestWake > 0.04;
  c.draftT = inDraft ? Math.min(2.5, c.draftT + h) : Math.max(0, c.draftT - h * 0.9);
  let draftFrac = bestWake * classDraft * (R.draft || 1) * (c.st.draft ?? 1);
  if (inDraft && c.draftT > 0.1) draftFrac += 0.03 * classDraft * (R.draft || 1) * (c.st.draft ?? 1) * (c.draftT / 2.5);
  const neut = R.sc > 0 || R.vsc > 0;
  c.dragMultiplier = (!neut && draftFrac > 0) ? (1 - clamp(draftFrac, 0, 0.38)) : 1.0;
  dragScale *= c.dragMultiplier;
  if (inDraft && R.feat.draft && !neut && bestWake > 0.18) c.boost = 'DRAFT';
  if (R.feat.drs && !neut && c.drsArmed && c.pitState === 'none' && (c.in?.brk || 0) < 0.15) {
    const fNow = c.s / G.L;
    for (let zi = 0; zi < R.drsZones.length; zi++) {
      if ((c.drsArmed & (1 << zi)) && inFrac(fNow, R.drsZones[zi].start, R.drsZones[zi].end)) {
        dragScale *= Math.max(0.62, 1 - (c.st.drs || 0) * 4.5);
        downforceScale *= Math.max(0.75, 1 - (c.st.drs || 0) * 2.0);
        c.boost = 'DRS';
        break;
      }
    }
  }
  if (R.feat.om) {
    if (!neut && c.omOn && cn < 0.1 && c.energy > 0) {
      powerScale *= 1 + (c.st.om || 0) * 2.5;
      c.energy = Math.max(0, c.energy - h * 0.12);
      c.boost = 'OT';
    } else if (cn > 0.25) {
      c.energy = Math.min(c.st.ers, c.energy + h * 0.05 * c.st.ers);
    }
  }
  if (!neut && c.p2p > 0 && cn < 0.1 && A && (c.aheadGap / Math.max(c.v, 1e-6) < 1 || c.threat)) {
    powerScale *= 1.125;
    c.p2p = Math.max(0, c.p2p - h);
    c.boost = 'P2P';
  }
  if (!neut && R.feat.hybrid && cn > 0.04 && cn < 0.4 && G.cn[(i + 3) % G.N] < cn) {
    powerScale *= 1 + (c.st.hybrid || 0) * 2.5;
    c.boost = c.boost || 'HYB';
  }
  if (neut) { c.boost = ''; c.drsArmed = 0; c.drsOn = false; }
  const muScale = clamp(Math.pow(c.st.grip || 1, 0.90) * Math.pow(basePerf, 1.35) * tireGrip(c.wear, c.tireTemp) * (1 - c.damage * 0.7) * dirtyMu, 0.45, 1.45);
  _paceOut.i = i; _paceOut.cn = cn; _paceOut.m = m;
  _paceOut.powerScale = powerScale; _paceOut.dragScale = dragScale;
  _paceOut.downforceScale = downforceScale; _paceOut.muScale = muScale;
  return _paceOut;
}

// Target speed: physical straight equilibrium, lookahead corner/braking horizon, safety car, traffic.

const _wSurf = ['asphalt', 'asphalt', 'asphalt', 'asphalt'];
const _wMu = new Float64Array(4);
const _wCrr = new Float64Array(4);
const _wZ = new Float64Array(4);
const _wSlopeD = new Float64Array(4);
const _wSlopeS = new Float64Array(4);
const _floorKerbH = new Float64Array(3);
const _kCol = { h: 0, dhDd: 0, dhDs: 0, active: false, kind: 0 };
const _projOut = { segIdx: 0, s: 0, d: 0, heading: 0, nx: 0, ny: 0, dist2: 0 };
const _spillOut = { spill: null, weight: 0, density: 0, binF: 0 };
const _verge = {};
const _contactOpts = { openWheel: false, carKind: null, yawResist: 1, Ix: 0, Iy: 0, hcg: 0.38, rWheel: 0.34, Iwheel: 1.15 };
const _stepEnv = {
  surface: 'asphalt', wheelSurf: _wSurf, wheelMu: _wMu, wheelCrr: _wCrr,
  wheelZ: _wZ, wheelSlopeD: _wSlopeD, wheelSlopeS: _wSlopeS, floorKerbH: _floorKerbH,
  muScale: 1, powerScale: 1, dragScale: 1, downforceScale: 1,
  bankRad: 0, bankSign: 0, trackTx: 1, trackTy: 0, trackNx: 0, trackNy: 1,
  kappa: 0, speedLimit: 0,
};

function stepCar(R, c, pace, act, h, rng, ev) {
  const G = R.G, { m } = pace;
  const pitActive = c.pitState !== 'none';

  // 2. Per-wheel surface, physical ground height & dirt/gravel spill sampling
  const surf = surfaceAt(G, c.s, c.d, c.segIdx, pitActive);
  if (!c.tireDirt) c.tireDirt = [0, 0, 0, 0];
  if (!c.tireDirtKind) c.tireDirtKind = ['dirt', 'dirt', 'dirt', 'dirt'];
  if (!c.wheelGrassWear) c.wheelGrassWear = [0, 0, 0, 0];
  c.spillCool = Math.max(0, (c.spillCool || 0) - h);
  c.kerbSparkCool = Math.max(0, (c.kerbSparkCool || 0) - h);

  const cosT = Math.cos(c.theta), sinT = Math.sin(c.theta);
  const seg0 = c.segIdx;
  const tx = G.tx ? G.tx[seg0] : Math.cos(G.ang[seg0]);
  const ty = G.ty ? G.ty[seg0] : Math.sin(G.ang[seg0]);
  const nx = G.nx[seg0], ny = G.ny[seg0];
  const lf = R.veh.lf, lr = R.veh.lr, halfT = R.veh.trackW * 0.5;
  const trackType = R.trackType || G.type;

  let tc = R.trackClean;
  let spillDirty = false;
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
      if (!tc) tc = ensureTrackClean(R);
      const tcIdx = trackCleanIndex(R, seg_i, d_i);
      const clean = tc[tcIdx];
      // Uncleared loose dust/sand outside the driven line reduces per-tire grip until swept by traffic
      muMult = 0.93 + 0.085 * clean;
      if (clean < 1 && c.v > 3) {
        tc[tcIdx] = Math.min(1, clean + h * (0.045 + 0.0022 * c.v));
      }
    }

    const wx_i = c.x + dxW, wy_i = c.y + dyW;
    c.wheelGrassWear[i] = 0;
    const grounded = !c.isAirborne && !c.cornerDmg[i].detached;
    if (surf_i === 'gravel' || surf_i === 'grass' || surf_i === 'dirt') {
      let pickKind = surf_i === 'gravel' ? 'gravel' : 'dirt';
      let loadRate = surf_i === 'gravel' ? 1.15 : 0.70;
      if (surf_i === 'grass') {
        const sd = sampleSurfaceDeform(R.surfaceDeform, s_i, d_i, _verge);
        const wearBefore = Math.max(sd.tear, sd.wear);
        let wearNow = wearBefore;
        const vWx = c.vx - c.omega * dyW;
        const vWy = c.vy + c.omega * dxW;
        const vW = Math.hypot(vWx, vWy);
        if (vW > 0.5 && !c.cornerDmg?.[i]?.detached && (c.z || 0) < 0.25) {
          const vLonW = cosT * vWx + sinT * vWy;
          const vLatW = Math.abs(-sinT * vWx + cosT * vWy);
          const slipAngle = Math.atan2(vLatW, Math.max(2.0, Math.abs(vLonW)));
          // Weight scaling: heavier cars and loaded corners dig deeper
          const mass = Math.max(150, R.veh.mass + (c.massDelta || 0));
          const fzNom = mass * 9.81 * 0.25;
          const massScale = clamp(mass / 800, 0.55, 2.2);
          const fzScale = c.fz ? clamp((c.fz[i] || fzNom) / Math.max(1, fzNom), 0.25, 2.0) : 1.0;
          const weightScale = massScale * (0.5 + 0.5 * fzScale);
          // Light roll flattens; sideways slide, wheelspin, or lockup tears deep ruts on the first pass
          const slipMult = 1.0 + Math.min(5.5, slipAngle * 7.5) + (c.wheelSpin?.[i] ? 1.8 : 0) + (c.wheelLock?.[i] ? 1.6 : 0);
          const passTear = clamp((1.0 + vW * 0.06) * 0.052 * slipMult * weightScale, 0, 0.95);
          wearNow = Math.max(wearBefore, passTear);
        }
        c.wheelGrassWear[i] = wearNow;
        pickKind = (wearBefore >= 0.45 || wearNow >= 0.55) ? 'dark_mud' : 'grass_clippings';
        loadRate = pickKind === 'dark_mud' ? 2.6 : 1.5;
        if (wearNow > 0.05) {
          muMult *= 1 - wearNow * 0.16;
          crrAdd += wearNow * 0.055;
        }
      }
      if (grounded) {
        c.tireDirt[i] = Math.min(1, c.tireDirt[i] + h * loadRate);
        c.tireDirtKind[i] = pickKind;
      }
      if (grounded && !pitActive && c.v > 7 && Math.abs(d_i) < G.hw + 3.2 && c.spillCool <= 0) {
        const vLatTrack = c.vx * nx + c.vy * ny;
        if (Math.sign(d_i) * vLatTrack < 1.5 || Math.abs(c.beta || 0) > 0.14) {
          const dSpill = Math.sign(d_i) * Math.max(0, G.hw - 0.25 - rng() * 0.85);
          const sSpill = s_i + (rng() - 0.5) * 1.4;
          const sp = addSpill(R, sSpill, dSpill, pickKind, 0.20 + 0.28 * (c.v / 50), 0.80 + rng() * 1.15, c.theta);
          c.spillCool = 0.04 + rng() * rng() * 0.34;
          if (sp) ev.push({ type: 'spill', kind: pickKind, s: s_i, d: dSpill, wx: wx_i, wy: wy_i, c });
        }
      }
    } else if (grounded && (surf_i === 'asphalt' || surf_i === 'kerb')) {
      if (c.tireDirt[i] > 0.02) {
        const dk = c.tireDirtKind[i];
        const carryPen = dk === 'dark_mud' ? 0.26 : dk === 'grass_clippings' ? 0.24 : 0.22;
        muMult *= 1 - c.tireDirt[i] * carryPen;
        if (c.tireDirt[i] > 0.35 && c.v > 4 && c.spillCool <= 0) {
          const sSpill = s_i + (rng() - 0.5) * 1.4;
          const sp = addSpill(R, sSpill, d_i + (rng() - 0.5) * 0.55, dk, 0.16 + c.tireDirt[i] * 0.26, 0.75 + rng() * 1.25, c.theta);
          c.spillCool = 0.03 + rng() * rng() * 0.32;
          if (sp) ev.push({ type: 'spill', kind: dk, s: s_i, d: d_i, wx: wx_i, wy: wy_i, c });
        }
        c.tireDirt[i] = Math.max(0, c.tireDirt[i] - h * (0.09 + 0.0045 * c.v));
      }
      const q = R.spills && R.spills.length ? querySpill(R, s_i, d_i, _spillOut) : null;
      if (q) {
        const w = q.density;
        if (w > 0.02) {
          const sk = q.spill.kind;
          const fluid = sk === 'oil' || sk === 'coolant';
          const spMuPen = sk === 'oil' ? 0.62 : sk === 'coolant' ? 0.42 : sk === 'dark_mud' ? 0.38 : sk === 'gravel' ? 0.36 : sk === 'grass_clippings' ? 0.30 : 0.24;
          const spCrrPen = fluid ? 0 : sk === 'gravel' ? 0.085 : sk === 'dark_mud' ? 0.050 : sk === 'grass_clippings' ? 0.025 : 0.035;
          const spBump = fluid ? 0 : sk === 'gravel' ? 0.012 : sk === 'grass_clippings' ? 0.003 : 0.006;
          muMult *= 1 - w * spMuPen;
          crrAdd += w * spCrrPen;
          gz_i += w * spBump * Math.sin(s_i * 6.5 + i);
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
          if (q.spill.amount < 0.04) spillDirty = true;
          if (c.v > 10 && c.spillCool <= 0) {
            ev.push({ type: 'spillKick', kind: q.spill.kind, s: s_i, d: d_i, wx: wx_i, wy: wy_i, intensity: w });
            c.spillCool = 0.14;
          }
        }
      }
    }

    muMult *= evolveWheelContact(R, c, i, s_i, d_i, surf_i, h, surf_i === 'grass' ? _verge : null);
    gz_i += c.tireState[i].bump;
    _wSurf[i] = surf_i;
    _wMu[i] = muMult;
    _wCrr[i] = crrAdd + c.tireState[i].extraCrr;
    _wZ[i] = gz_i;
  }

  if (spillDirty && R.spills && R.spills.length) {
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

  _stepEnv.surface = surf;
  _stepEnv.muScale = pace.muScale;
  _stepEnv.powerScale = pace.powerScale;
  _stepEnv.dragScale = pace.dragScale;
  _stepEnv.downforceScale = pace.downforceScale;
  _stepEnv.bankRad = G.bank[c.segIdx];
  _stepEnv.bankSign = Math.sign(G.signedK[c.segIdx]);
  _stepEnv.trackTx = tx; _stepEnv.trackTy = ty;
  _stepEnv.trackNx = nx; _stepEnv.trackNy = ny;
  _stepEnv.kappa = G.ks[c.segIdx];
  _stepEnv.speedLimit = (c.pitState === 'lane' || c.pitState === 'exit') ? (R.carKind === 'kart' ? 16.7 : 22.2) : 0;
  stepVehicle(c, R.veh, h, _stepEnv);
  afterChassisStep(R, c, surf, h, ev);

  if (c.kerbScrape > 0.20 && c.v > 12 && c.kerbSparkCool <= 0) {
    ev.push({ type: 'kerbScrape', c, s: c.s, d: c.d, imp: c.kerbScrape });
    c.kerbSparkCool = 0.09;
  }

  const wRes = resolveCarWallCollision(c, R.L * 0.5, R.W * 0.5, R.veh.mass, R.veh.Iz, G, R.wall, pitActive, { carKind: R.carKind, openWheel: R.openWheel, Ix: R.veh.Ix, Iy: R.veh.Iy, hcg: R.veh.hcg });
  if (wRes.hit && wRes.imp > 0 && wRes.slots && wRes.slots.length) {
    for (let si = 0; si < wRes.slots.length; si++) {
      const sw = wRes.slots[si];
      applySlotImpulseDamage(R, c, sw.slot, sw.jn, sw.jt, sw.px, sw.py, wRes.nx, wRes.ny, rng, ev, sw.cornerIdx);
    }
  }
  // Only a new strike should trigger a landing. Scrapes have continuous effects.
  const strike = Math.max(c.landImp, c.bottomImp);
  if ((c.landImp > 0.4 || c.bottomImp > 0.35) && (R.t >= (c.nextImpactT || 0) || strike > (c.lastImpact || 0) * 1.8)) {
    c.nextImpactT = R.t + 0.12;
    c.lastImpact = strike;
    ev.push({ type: 'landing', c, imp: strike, bottom: c.bottomImp > 0.35, s: c.s, d: c.d });
  }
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
    if (fatal && !c.out) {
      retire(R, c, 'Crash', rng, ev);
      if (imp > 0.78 && c.fire === 0 && rng() < 0.22 * clamp((imp - 0.78) / 0.22, 0.35, 1)) {
        c.fire = 0.62 + rng() * 0.38;
      }
    }
    ev.push({ type: 'wall', c, imp, s: c.s, d: c.d, fire: c.fire, px: wRes.px, py: wRes.py, nx: wRes.nx, ny: wRes.ny, rvx: c.vx, rvy: c.vy, material: wRes.bKind, barrierKind: wRes.barrierKind, relV: wRes.relVn, scrapeV: wRes.relVt, jn: wRes.jn, jt: wRes.jt });
  }

  // 3. Project (x, y) back to track coordinates
  const prevS = c.s;
  const prev = c.p;
  const proj = project(G, c.x, c.y, c.segIdx, _projOut);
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

  if (!c.done && c.p > 0) {
    const lapFrac = Math.max(0, deltaS) / G.L;
    updateTireState(R, c, h, lapFrac, m.wear);
    if (!c.me && c.pitState === 'none' && c.mode === 'push' && c.tireTemp > 0.82) {
      c.mode = (c.strat === 'zero' && c.wear > 0.5) ? 'conserve' : 'normal';
    }
  }

  // 4. Emit lockup on genuine front tire saturation
  if (c.frontSat >= 1.0 && c.in.brk > 0.55 && c.lockT <= 0 && R.sc <= 0) {
    c.lockT = 0.6;
    ev.push({ type: 'lockup', c, s: c.s, d: c.d });
  }

  if (c.p > 0 && !c.done) {
    const frac = c.p - Math.floor(c.p);
    if (c.sec < 1 && frac >= 1 / 3) { c.sec = 1; ev.push({ type: 'sector', c, sector: 1 }); }
    if (c.sec < 2 && frac >= 2 / 3) { c.sec = 2; ev.push({ type: 'sector', c, sector: 2 }); }
  }
  if (Math.floor(c.p) > Math.floor(prev)) cross(R, c, ev, rng);
}

const gouge = {};
function afterChassisStep(R, c, surf, h, ev) {
  if (surf === 'grass' || surf === 'gravel' || surf === 'dirt') {
    const severity = Math.max(c.bottomImp, c.rollImp, Math.abs(c.beta || 0) * c.v / 16, Math.abs(c.roll));
    if (severity > 0.42 && c.v > 2 && (!c.isAirborne || c.rollImp > 0 || c.landImp > 0 || (Math.abs(c.roll) > 1.4 && c.z <= 0.73))) {
      const cut = Math.min(1, severity);
      gouge.widthM = R.W * (0.35 + 0.45 * cut);
      gouge.lengthM = gouge.widthM + c.v * h;
      gouge.depth = gouge.tear = gouge.wear = cut;
      gouge.berm = 0.65 * cut;
      stampSurfaceDeform(R, c.s, c.d, gouge);
    }
  }
  if (!c.looseParts) return;
  const load = Math.min(2, c.v * c.v / 3600);
  c.jolt = Math.max((c.jolt || 0) * 0.90, Math.min(1, c.kerbScrape + c.landImp * 0.25 + c.bottomImp));
  for (const slot in c.slotDmg) {
    const entry = c.slotDmg[slot];
    if (!entry.loose || entry.detached) continue;
    entry.fatigue += h * (load + 4 * c.jolt) * (entry.D - 0.25) * 0.065;
    if (entry.D + entry.fatigue < 1) continue;
    const spec = getPartSpec(R.partKind || R.carKind, slot, c.parts?.[slot] || 'default');
    const sh = CAR_SHAPES[R.carKind].find(s => s.slot === slot);
    const dx = (sh?.lx || 0) * R.L * 0.5, dy = (sh?.ly || 0) * R.W * -entry.biasSign * 0.5;
    const tx = Math.cos(c.theta), ty = Math.sin(c.theta);
    detachPart(R, c, slot, entry, spec, c.x + dx * tx - dy * ty, c.y + dx * ty + dy * tx, -tx, -ty, 0, 0, 0.5, 12, ev);
    recomputeCarDamageFromSlots(R, c);
  }
}

// Recompute car aero, drag, grip, steering bias, and mass loss directly from remaining slot integrity (1 - D).
export function recomputeCarDamageFromSlots(R, c) {
  let frontAero = 0;
  let rearAero = 0;
  let drag = 0;
  let latGrip = 0;
  let steerBias = 0;
  let massLoss = 0;
  const slotDmg = c.slotDmg || {};
  c.looseParts = false;
  for (const [slot, entry] of Object.entries(slotDmg)) {
    if (!entry) continue;
    const spec = getPartSpec(R.partKind || R.carKind, slot, c.parts?.[slot] || 'default');
    if (!spec) continue;
    const D = clamp(entry.D ?? (entry.detached || entry.intact === false ? 1 : 0), 0, 1);
    if (D <= 0) continue;
    entry.loose = spec.detachable && !entry.detached && D >= 0.32 && D < 1;
    if (entry.loose) {
      entry.fatigue ??= 0;
      c.looseParts = true;
    }
    frontAero += spec.frontAero * D;
    rearAero += spec.rearAero * D;
    drag += spec.drag * D;
    latGrip += spec.latGrip * D;
    steerBias += spec.steerBiasScale * D * (entry.biasSign || 0);
    if (entry.detached || entry.intact === false || (spec.detachable && D >= 1)) {
      massLoss += spec.mass || 0;
    }
  }
  c.frontAeroLoss = clamp(frontAero + (c.underfloorAeroPen || 0), 0, 0.85);
  c.rearAeroLoss = clamp(rearAero + (c.underfloorAeroPen || 0) * 0.6, 0, 0.85);
  c.dragPen = clamp(drag + (c.underfloorDragPen || 0), 0, 0.6);
  c.latGripPen = clamp(latGrip + (c.baseLatGripPen || 0), 0, 0.35);
  c.steerBias = clamp(steerBias + (c.baseSteerBias || 0), -0.18, 0.18);
  c.massDelta = -massLoss;
}

const debrisProjection = {}, debrisHit = {};
const debrisStep = new Array(DEBRIS_MAX);

function acquireDebris(R, parent = null) {
  const list = R.debris;
  // Keep the shattering parent and outgoing record stable during replacement.
  const pool = R.debrisPool ??= Array.from({ length: DEBRIS_MAX + 2 }, () => ({}));
  let piece;
  do {
    R.debrisHead = ((R.debrisHead ?? -1) + 1) % pool.length;
    piece = pool[R.debrisHead];
  } while (list.includes(piece) || piece === parent);
  piece.claimed = false;
  piece.yellow = null;
  if (list.length < DEBRIS_MAX) return piece;
  const hw = R.G?.hw || 7.5;
  let bestIdx = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (parent && !d.shattered) continue;
    const offLine = (!d.onLine || Math.abs(d.d) > hw * 0.9) ? 1000 : 0;
    const lightBonus = d.debrisClass === 'light' ? 100 : 0;
    const score = offLine + lightBonus + (d.age || 0);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return null;
  list.splice(bestIdx, 1);
  return piece;
}

export function spawnTrackDebris(R, c, slot, spec, px, py, nx, ny, jn, jt, cornerIdx = -1) {
  if (!R || !R.G) return null;
  if (!R.debris) R.debris = [];
  const deb = acquireDebris(R);
  const G = R.G;
  const shapes = CAR_SHAPES[R.carKind] || CAR_SHAPES.gt;
  const sh = shapes.find(s => s.slot === slot && (cornerIdx < 0 || s.ci === cornerIdx)) || shapes.find(s => s.slot === slot);
  const halfL = (R.L || 4.8) * 0.5, halfW = (R.W || 2.0) * 0.5;
  const hl = Math.max(0.18, sh ? sh.hl * halfL : 0.35);
  const hw = Math.max(0.16, sh ? sh.hw * halfW : 0.30);
  const x0 = Number.isFinite(px) ? px : c.x;
  const y0 = Number.isFinite(py) ? py : c.y;
  const rx = x0 - c.x, ry = y0 - c.y;
  const vpx = (c.vx || 0) - (c.omega || 0) * ry;
  const vpy = (c.vy || 0) + (c.omega || 0) * rx;
  const partMass = Math.max(1.5, spec?.mass || 10);
  const nLen = Math.hypot(nx || 0, ny || 0);
  const ux = nLen > 1e-4 ? nx / nLen : Math.cos(c.theta || 0);
  const uy = nLen > 1e-4 ? ny / nLen : Math.sin(c.theta || 0);
  const tx = -uy, ty = ux;
  const impScale = 1 / Math.max(partMass * 12, (R.veh?.mass || 800) * 0.35);
  const dvN = clamp(Math.abs(jn || 0) * impScale, 1.5, 14);
  const dvT = clamp((jt || 0) * impScale * 0.6, -8, 8);
  // Ejected with the car's full velocity plus an outward/upward kick
  let vx = vpx + ux * dvN + tx * dvT;
  let vy = vpy + uy * dvN + ty * dvT;
  const sp = Math.hypot(vx, vy);
  if (sp > 55) { vx *= 55 / sp; vy *= 55 / sp; }
  const vz = clamp(2.0 + Math.abs(jn || 0) / Math.max(1, (R.veh?.mass || 800) * 1.8), 1.6, 6.8);
  const proj = project(G, x0, y0, c.segIdx || 0, debrisProjection);
  const lineD = lineAt(G, proj.s);
  const id = R.nextDebrisId = (R.nextDebrisId || 1) + 1;
  const spinBase = ((id % 2 ? 1 : -1) * 1.6 * (2.5 + clamp(Math.abs(jt || jn || 0) / Math.max(1, R.veh?.mass || 800), 0, 8)));
  Object.assign(deb, {
    id,
    carKind: R.carKind,
    slot,
    variantId: c.parts?.[slot] || 'default',
    debrisClass: spec?.debrisClass || 'heavy',
    debrisKind: spec?.debrisKind || 'carbon',
    shape: (sh?.shape === 'cylinder' || spec?.perCorner) ? 'cylinder' : 'obb',
    c1: c.c1 || '#d03030',
    c2: c.c2 || '#ffffff',
    mass: partMass,
    Iz: Math.max(0.25, partMass * (hl * hl + hw * hw) / 3),
    hl,
    hw,
    radius: Math.hypot(hl, hw),
    restitution: spec?.restitution ?? 0.20,
    x: x0,
    y: y0,
    z: Math.max(0.12, (c.z || 0) + 0.15),
    vx,
    vy,
    vz,
    theta: c.theta || 0,
    omega: spinBase,
    rx: 0,
    ry: 0,
    rz: 0,
    vrx: clamp(spinBase * 0.8, -16, 16),
    vry: clamp(spinBase * 0.6, -16, 16),
    vrz: clamp(-spinBase * 0.7, -16, 16),
    s: proj.s,
    d: proj.d,
    segIdx: proj.segIdx,
    settled: false,
    shattered: false,
    shatterPieces: spec?.shatterPieces ?? 0,
    age: 0,
    spawnCarId: c.id ?? -1,
    spawnGrace: 0.25,
    hitCool: 0.08,
    sweeps: 0,
    onLine: Math.abs(proj.d) < G.hw && Math.abs(proj.d - lineD) < Math.max(2.2, G.hw * 0.55),
  });
  R.debris.push(deb);
  return deb;
}

// Deterministic impulse-driven modular damage: elastic below yieldImpulse, progressive plastic above, detach at D >= 1.
export function applySlotImpulseDamage(R, c, slot, jn, jt, px, py, nx, ny, rng, ev, cornerIdx = -1) {
  if (!slot) return { dD: 0, D: 0, detached: false };
  const spec = getPartSpec(R.partKind || R.carKind, slot, c.parts?.[slot] || 'default');
  if (!spec) return { dD: 0, D: 0, detached: false };
  if (!c.slotDmg) c.slotDmg = {};

  const existing = c.slotDmg[slot];
  if (existing && (existing.detached || existing.intact === false)) {
    return { dD: 0, D: 1, detached: true };
  }

  const jEff = Math.abs(jn || 0) * spec.normalWeight + Math.abs(jt || 0) * spec.tangentWeight;
  if (jEff <= spec.yieldImpulse) {
    return { dD: 0, D: existing?.D || 0, detached: false };
  }

  const span = Math.max(1, spec.breakImpulse - spec.yieldImpulse);
  const dD = Math.pow((jEff - spec.yieldImpulse) / span, spec.damageExp ?? 1.6);

  const cosT = Math.cos(c.theta || 0), sinT = Math.sin(c.theta || 0);
  const dx = Number.isFinite(px) ? px - c.x : 0;
  const dy = Number.isFinite(py) ? py - c.y : 0;
  const lx = dx * cosT + dy * sinT;
  const ly = -dx * sinT + dy * cosT;
  const biasSign = ly >= 0 ? -1 : 1;
  const shatterCount = 15 + Math.floor(clamp(dD, 0, 1) * 10);
  const nLenD = Math.hypot(nx || 0, ny || 0) || 1;
  // Callers supply the impulse on this car. Include friction in glancing blows.
  const shear = clamp((jt || 0) / Math.max(1, Math.abs(jn)), -0.75, 0.75);
  const ix = ((nx || 0) - shear * (ny || 0)) / nLenD;
  const iy = ((ny || 0) + shear * (nx || 0)) / nLenD;
  const nlx = ix * cosT + iy * sinT;
  const nly = -ix * sinT + iy * cosT;
  const halfLd = (R.L || 4.8) * 0.5, halfWd = (R.W || 2.0) * 0.5;

  if (spec.perCorner && c.cornerDmg) {
    const ci = (cornerIdx >= 0 && cornerIdx <= 3) ? cornerIdx : ((lx >= 0 ? 0 : 2) + (ly >= 0 ? 0 : 1));
    const cd = c.cornerDmg[ci];
    if (cd && !cd.detached) {
      cd.D = clamp((cd.D || 0) + dD, 0, 1);
      cd.grip = Math.max(0.35, 1 - cd.D * 0.55);
      cd.toe = clamp((cd.toe || 0) + biasSign * dD * 0.055, -0.10, 0.10);
      if (cd.D >= 0.18) { cd.stage = Math.max(cd.stage || 0, 1); cd.camber = clamp((cd.camber || 0) + dD * 0.28, 0, 0.25); }
      if (cd.D >= 0.60) {
        // Stage 2: broken and dragging
        cd.stage = 2; cd.collapsed = true; cd.flat = true; cd.locked = cd.D >= 0.72; cd.grip = 0.08;
        cd.toe = clamp(cd.toe + biasSign * dD * 0.12, -0.22, 0.22);
        cd.camber = clamp(0.32 + (cd.D - 0.6) * 0.45, 0.32, 0.52);
      }
      if (cd.D >= 0.7) cd.flat = true;
      if (R.telemetry && dD > 0.15) R.telemetry.damageEvents.bentSusp++;
      if (cd.D >= 1) {
        cd.detached = true;
        cd.stage = 3;
        cd.collapsed = true;
        cd.tethered = jEff <= spec.breakImpulse * 1.45;
        if (R.telemetry) R.telemetry.damageEvents.detachedWheel++;
        if (!cd.tethered) {
          spawnTrackDebris(R, c, slot, spec, px, py, nx, ny, jn, jt, ci);
        }
        ev.push({ type: 'partBreak', part: cd.tethered ? 'wheelTether' : 'wheel', slot, cornerIdx: ci, s: c.s, d: c.d, px, py, nx, ny, imp: clamp(dD, 0.2, 1), jn, jt, shatterCount, c });
        if (!c.out && rng) retire(R, c, 'Detached wheel', rng, ev);
      }
    }
    const entry = c.slotDmg[slot] || (c.slotDmg[slot] = { D: 0, intact: true, detached: false, biasSign });
    entry.D = clamp((entry.D || 0) + dD * 0.5, 0, 0.95);
    entry.biasSign = biasSign;
    recomputeCarDamageFromSlots(R, c);
    return { dD, D: entry.D, detached: false };
  }

  const entry = c.slotDmg[slot] || (c.slotDmg[slot] = { D: 0, intact: true, detached: false, biasSign });
  const prevD = entry.D || 0;
  entry.biasSign = biasSign;
  if (prevD < 0.55 && prevD + dD >= 0.55 && (slot === 'sidepods' || slot === 'engineCover' || slot === 'body')) {
    c.fluid = slot === 'sidepods' || (slot === 'body' && lx > 0) ? 'coolant' : 'oil';
    c.leakT = 2 + 4 * Math.min(1, prevD + dD);
    c.dripT = 0;
  }
  const recordDent = () => {
    if (!entry.dents) entry.dents = [];
    entry.dentVer = (entry.dentVer || 0) + 1;
    entry.dents.push({
      lxNorm: lx / halfLd, lyNorm: ly / halfWd, nlx, nly,
      strength: clamp(dD * 0.85, 0.14, 0.95), radius: clamp(0.20 + dD * 0.16, 0.18, 0.44),
      seed: ((c.id || 0) * 31 + entry.dentVer * 17),
    });
    if (entry.dents.length > 6) entry.dents.shift();
  };
  const stageOf = D => (D >= 1 ? 3 : D >= 0.60 ? 2 : D >= 0.18 ? 1 : 0);

  if (spec.detachable === false) {
    entry.D = clamp(prevD + dD, 0, 0.95);
    entry.stage = stageOf(entry.D);
    if (dD >= 0.05) recordDent();
    entry.intact = true;
    entry.detached = false;
    c.damage = clamp((c.damage || 0) + dD * 0.08, 0, 0.25);
    recomputeCarDamageFromSlots(R, c);
    return { dD, D: entry.D, detached: false };
  }

  entry.D = clamp(prevD + dD, 0, 1);
  entry.stage = stageOf(entry.D);
  if (dD >= 0.05 && entry.D < 1) recordDent();
  if (entry.D >= 1) {
    detachPart(R, c, slot, entry, spec, px, py, nx, ny, jn, jt, dD, shatterCount, ev, cornerIdx);
  } else if (prevD < 0.5 && entry.D >= 0.5 && (spec.frontAero > 0.1 || spec.rearAero > 0.1)) {
    if (R.telemetry) R.telemetry.damageEvents.aeroLoss++;
    ev.push({ type: 'aeroLoss', c, s: c.s, d: c.d, px, py });
  }
  recomputeCarDamageFromSlots(R, c);
  return { dD, D: entry.D, detached: entry.detached };
}

function detachPart(R, c, slot, entry, spec, px, py, nx, ny, jn, jt, dD, shatterCount, ev, cornerIdx = -1) {
  entry.D = 1;
  entry.stage = 3;
  entry.intact = entry.loose = false;
  entry.detached = true;
  spawnTrackDebris(R, c, slot, spec, px, py, nx, ny, jn, jt, cornerIdx);
  ev.push({ type: 'partBreak', part: slot, slot, cornerIdx, s: c.s, d: c.d, px, py, nx, ny, imp: clamp(dD, 0.2, 1), jn, jt, shatterCount, c });
  if (spec.frontAero > 0.1 || spec.rearAero > 0.1) {
    if (R.telemetry) R.telemetry.damageEvents.aeroLoss++;
    ev.push({ type: 'aeroLoss', c, s: c.s, d: c.d, px, py });
  }
}

function shatterDebris(R, deb, c, ev) {
  const G = R.G;
  const n = Math.max(1, Math.min(4, deb.shatterPieces || 2));
  const baseAng = Math.atan2(c.vy || 0, c.vx || 1);
  for (let i = 0; i < n; i++) {
    const shard = acquireDebris(R, deb);
    if (!shard) break;
    const fan = ((i / Math.max(1, n - 1)) - 0.5) * 1.4;
    const ang = baseAng + fan;
    const sp = clamp((c.v || 15) * 0.45 + 4 + i * 1.5, 4, 24);
    const id = R.nextDebrisId = (R.nextDebrisId || 1) + 1;
    const hl = clamp(deb.hl * 0.32, 0.05, 0.18);
    const hw = clamp(deb.hw * 0.26, 0.04, 0.12);
    const proj = project(G, deb.x, deb.y, deb.segIdx || 0, debrisProjection);
    Object.assign(shard, {
      id,
      carKind: deb.carKind,
      slot: deb.slot,
      variantId: deb.variantId,
      debrisClass: 'light',
      debrisKind: 'carbon',
      shape: 'obb',
      c1: deb.c1,
      c2: deb.c2,
      mass: Math.min(0.55, deb.mass * 0.18 / n),
      Iz: 0.15,
      hl,
      hw,
      radius: Math.hypot(hl, hw),
      restitution: 0.15,
      x: deb.x + Math.cos(ang) * 0.25,
      y: deb.y + Math.sin(ang) * 0.25,
      z: 0.18,
      vx: Math.cos(ang) * sp,
      vy: Math.sin(ang) * sp,
      vz: 1.6 + (i % 2) * 0.9,
      theta: ang,
      omega: (i % 2 ? 1 : -1) * 7,
      rx: 0, ry: 0, rz: 0,
      vrx: 6, vry: -5, vrz: 7,
      s: proj.s,
      d: proj.d,
      segIdx: proj.segIdx,
      settled: false,
      shattered: true,
      shatterPieces: 0,
      age: 0,
      spawnCarId: c.id ?? -1,
      spawnGrace: 0.25,
      hitCool: 0.12,
      sweeps: 0,
      onLine: Math.abs(proj.d) < G.hw && Math.abs(proj.d - lineAt(G, proj.s)) < Math.max(2.2, G.hw * 0.55),
    });
    R.debris.push(shard);
  }
  ev.push({ type: 'debrisShatter', s: deb.s, d: deb.d, px: deb.x, py: deb.y, c1: deb.c1, count: n + 3 });
}

export function stepDebris(R, act, h, rng, ev) {
  const list = R.debris;
  if (!list || list.length === 0) {
    if (R.localYellows && R.localYellows.length) {
      for (let i = R.localYellows.length - 1; i >= 0; i--) if (R.localYellows[i].source !== 'marshal' && R.localYellows[i].source !== 'recovery') R.localYellows.splice(i, 1);
    }
    return;
  }
  const G = R.G;
  const halfL = R.L * 0.5, halfW = R.W * 0.5;
  const baseMass = R.veh.mass, baseIz = R.veh.Iz;

  // 1. Free-body kinematics, ground friction, barrier bounce & settling
  const count = list.length;
  for (let i = 0; i < count; i++) debrisStep[i] = list[i];
  const lastId = R.nextDebrisId;
  for (let i = count - 1; i >= 0; i--) {
    const deb = debrisStep[i];
    if (R.nextDebrisId !== lastId && (deb.id > lastId || !list.includes(deb))) continue;
    if (deb.spawnGrace > 0) deb.spawnGrace = Math.max(0, deb.spawnGrace - h);
    if (deb.hitCool > 0) deb.hitCool = Math.max(0, deb.hitCool - h);
    deb.age += h;

    if (!deb.settled) {
      deb.vz -= 9.81 * h;
      deb.z += deb.vz * h;
      if (deb.z <= 0) {
        deb.z = 0;
        if (deb.vz < -0.5) {
          deb.vz = -deb.vz * (deb.debrisClass === 'heavy' ? 0.30 : 0.22);
        } else {
          deb.vz = 0;
        }
        const surf = surfaceAt(G, deb.s, deb.d, deb.segIdx, false);
        const muG = deb.shape === 'cylinder' ? 0.25 : (surf === 'asphalt' || surf === 'kerb' ? 0.55 : 0.95);
        const sp = Math.hypot(deb.vx, deb.vy);
        if (sp > 1e-4) {
          const drop = Math.min(sp, muG * 9.81 * h);
          deb.vx -= (deb.vx / sp) * drop;
          deb.vy -= (deb.vy / sp) * drop;
        }
        const damp = Math.exp(-3.5 * h);
        deb.omega *= damp;
        deb.vrx *= damp;
        deb.vry *= damp;
        deb.vrz *= damp;
      }
      deb.x += deb.vx * h;
      deb.y += deb.vy * h;
      deb.theta += deb.omega * h;
      deb.rx += deb.vrx * h;
      deb.ry += deb.vry * h;
      deb.rz += deb.vrz * h;

      const proj = project(G, deb.x, deb.y, deb.segIdx, debrisProjection);
      deb.segIdx = proj.segIdx;
      deb.s = proj.s;
      deb.d = proj.d;

      // Barrier bounce
      const wPos = (G.wallPos?.[deb.segIdx] ?? R.wall) - deb.radius * 0.5;
      const wNeg = (G.wallNeg?.[deb.segIdx] ?? R.wall) - deb.radius * 0.5;
      if (deb.d > wPos || deb.d < -wNeg) {
        const sign = deb.d > wPos ? 1 : -1;
        const pen = sign > 0 ? (deb.d - wPos) : (-wNeg - deb.d);
        const wnx = -sign * G.nx[deb.segIdx], wny = -sign * G.ny[deb.segIdx];
        deb.x += wnx * pen;
        deb.y += wny * pen;
        deb.d = sign > 0 ? wPos : -wNeg;
        const vn = deb.vx * wnx + deb.vy * wny;
        if (vn < 0) {
          const tx = -wny, ty = wnx;
          const vt = deb.vx * tx + deb.vy * ty;
          deb.vx = -vn * 0.35 * wnx + vt * 0.75 * tx;
          deb.vy = -vn * 0.35 * wny + vt * 0.75 * ty;
          deb.omega += sign * clamp(Math.abs(vn) * 0.4, 0, 5);
        }
      }

      if (deb.z <= 0.01 && Math.abs(deb.vz) < 0.25 && Math.hypot(deb.vx, deb.vy) < 0.30 && Math.abs(deb.omega) < 0.4) {
        deb.settled = true;
        deb.vx = deb.vy = deb.vz = deb.omega = deb.vrx = deb.vry = deb.vrz = 0;
      }
    }
    deb.onLine = Math.abs(deb.d) < G.hw && Math.abs(deb.d - lineAt(G, deb.s)) < Math.max(2.2, G.hw * 0.55);

    // 2. Hybrid car-to-debris interaction
    let removed = false;
    if (deb.z < 0.85 && deb.hitCool <= 0) {
      for (let ci = 0; ci < act.length; ci++) {
        const c = act[ci];
        if (deb.spawnGrace > 0 && c.id === deb.spawnCarId) continue;
        if (Math.abs((c.z || 0) - deb.z) > 0.85) continue;
        const maxDist = halfL * 1.3 + deb.radius;
        const dx = deb.x - c.x, dy = deb.y - c.y;
        if (dx * dx + dy * dy > maxDist * maxDist) continue;

        if (deb.debrisClass === 'heavy') {
          const hit = collideCarWithDebris(c, deb, halfL, halfW, R.carKind, R.openWheel, debrisHit);
          if (!hit) continue;
          const mCar = Math.max(baseMass * 0.75, baseMass + (c.massDelta || 0));
          const izCar = baseIz * (mCar / baseMass);
          const rAx = hit.px - c.x, rAy = hit.py - c.y;
          const rBx = hit.px - deb.x, rBy = hit.py - deb.y;
          const rvx = (deb.vx - deb.omega * rBy) - (c.vx - c.omega * rAy);
          const rvy = (deb.vy + deb.omega * rBx) - (c.vy + c.omega * rAx);
          const vn = rvx * hit.nx + rvy * hit.ny;
          const relV = Math.hypot(rvx, rvy);
          const invMC = 1 / mCar, invMD = 1 / Math.max(1, deb.mass);
          const rACrossN = rAx * hit.ny - rAy * hit.nx;
          const rBCrossN = rBx * hit.ny - rBy * hit.nx;
          const denomN = invMC + invMD + (rACrossN * rACrossN) / izCar + (rBCrossN * rBCrossN) / Math.max(0.2, deb.Iz);
          const e = deb.restitution ?? 0.2;
          const jn = vn < 0 ? -(1 + e) * vn / denomN : 0;
          const tx = -hit.ny, ty = hit.nx;
          const vt = rvx * tx + rvy * ty;
          const rACrossT = rAx * ty - rAy * tx;
          const rBCrossT = rBx * ty - rBy * tx;
          const denomT = invMC + invMD + (rACrossT * rACrossT) / izCar + (rBCrossT * rBCrossT) / Math.max(0.2, deb.Iz);
          const jt = clamp(-vt / denomT, -0.45 * jn, 0.45 * jn);

          if (jn > 0) {
            const jx = jn * hit.nx + jt * tx;
            const jy = jn * hit.ny + jt * ty;
            c.vx -= jx * invMC; c.vy -= jy * invMC;
            c.omega -= (rAx * jy - rAy * jx) / izCar;
            c.v = Math.hypot(c.vx, c.vy);
            deb.vx += jx * invMD; deb.vy += jy * invMD;
            deb.omega += (rBx * jy - rBy * jx) / Math.max(0.2, deb.Iz);
            deb.x += hit.nx * hit.pen;
            deb.y += hit.ny * hit.pen;
            deb.vz = Math.max(deb.vz, clamp(jn / (deb.mass * 12), 0.6, 4.5));
            deb.vrx = clamp(deb.omega * 0.9, -12, 12);
            deb.vry = clamp(-deb.omega * 0.7, -12, 12);
            deb.settled = false;
            deb.yellow = null;
            deb.hitCool = 0.08;
            if (hit.slot) {
              applySlotImpulseDamage(R, c, hit.slot, jn, jt, hit.px, hit.py, -hit.nx, -hit.ny, rng, ev, hit.cornerIdx);
            }
          }
          if (!deb.shattered && deb.shatterPieces > 0 && (relV > 12 || jn > deb.mass * 14)) {
            const index = list.indexOf(deb);
            if (index >= 0) list.splice(index, 1);
            shatterDebris(R, deb, c, ev);
            removed = true;
          } else {
            ev.push({ type: 'debrisHit', c, deb, heavy: true, s: deb.s, d: deb.d, px: hit.px, py: hit.py, nx: hit.nx, ny: hit.ny, imp: jn });
          }
          break;
        } else {
          // Light carbon piece: OBB footprint overlap -> scatter, underfloor drag/aero penalty & deterministic puncture risk
          const cosT = Math.cos(c.theta), sinT = Math.sin(c.theta);
          const along = dx * cosT + dy * sinT;
          const across = -dx * sinT + dy * cosT;
          if (Math.abs(along) < halfL + deb.radius && Math.abs(across) < halfW + deb.radius) {
            const side = across >= 0 ? 1 : -1;
            const latSpd = 3.2 + c.v * 0.16;
            const fwdSpd = c.v * 0.22;
            deb.vx = -sinT * side * latSpd + cosT * fwdSpd;
            deb.vy = cosT * side * latSpd + sinT * fwdSpd;
            deb.vz = 1.2 + Math.min(2.5, c.v * 0.05);
            deb.omega = side * 9;
            deb.vrx = 8; deb.vry = -7; deb.vrz = 6;
            deb.settled = false;
            deb.sweeps = (deb.sweeps || 0) + 1;
            deb.hitCool = 0.12;
            c.underfloorDragPen = clamp((c.underfloorDragPen || 0) + 0.015, 0, 0.12);
            c.underfloorAeroPen = clamp((c.underfloorAeroPen || 0) + 0.02, 0, 0.14);
            c.debrisCutRisk = (c.debrisCutRisk || 0) + clamp(c.v / 55, 0.25, 1.0) * (deb.shattered ? 0.45 : 0.35);
            if (c.debrisCutRisk >= 1.0 && c.v > 18 && !c.puncture) {
              c.puncture = 1;
              c.debrisCutRisk = 0;
              const pCorner = (along >= 0 ? 0 : 2) + (across >= 0 ? 0 : 1);
              if (c.cornerDmg?.[pCorner]) c.cornerDmg[pCorner].flat = true;
              if (R.telemetry) R.telemetry.damageEvents.puncture++;
              ev.push({ type: 'partBreak', part: 'rubber', cornerIdx: pCorner, s: c.s, d: c.d, px: deb.x, py: deb.y, imp: 0.4, c });
            }
            recomputeCarDamageFromSlots(R, c);
            ev.push({ type: 'debrisHit', c, deb, heavy: false, s: deb.s, d: deb.d, px: deb.x, py: deb.y });
            if (deb.sweeps >= 3 && Math.abs(deb.d) > G.hw * 0.95) {
              list.splice(list.indexOf(deb), 1);
              removed = true;
            }
            break;
          }
        }
      }
    }
    if (removed) continue;

    // Retire old isolated off-line settled debris
    if (deb.settled && !deb.claimed && (deb.shattered ? deb.age > 35 : Math.abs(deb.d) > G.hw && deb.age > 45)) {
      list.splice(list.indexOf(deb), 1);
    }
  }

  // 3. Local yellows & Safety Car cleanup threshold
  const yellows = R.localYellows || (R.localYellows = []);
  for (let i = yellows.length - 1; i >= 0; i--) if (yellows[i].source !== 'marshal' && yellows[i].source !== 'recovery') yellows.splice(i, 1);
  let heavyOnLine = 0, heavyOnTrack = 0;
  for (let i = 0; i < list.length; i++) {
    const deb = list[i];
    if (deb.debrisClass === 'heavy' && deb.settled && Math.abs(deb.d) < G.hw) {
      heavyOnTrack++;
      if (deb.onLine) heavyOnLine++;
      yellows.push(deb.yellow ??= { s: deb.s, d: deb.d, r: 35, debrisId: deb.id });
    }
  }
  if (!R.sc && !R.vsc && R.incidentResponseMode !== 'marshals' && (heavyOnLine >= 2 || heavyOnTrack >= 3) && !R.leaderDone && (R.scUsed || 0) < 2) {
    const lead = R.cars.filter(c => !c.out && !c.done).sort((a, b) => b.p - a.p)[0];
    if (lead && R.laps - lead.p >= 1.5) {
      deploySafetyCar(R, ev);
    }
  }
}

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
    const proj = project(G, car.x, car.y, car.segIdx, _projOut);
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

  _contactOpts.openWheel = R.openWheel;
  _contactOpts.carKind = R.carKind;
  _contactOpts.partKind = R.partKind || R.carKind;
  _contactOpts.yawResist = yawResist;
  _contactOpts.Ix = R.veh.Ix; _contactOpts.Iy = R.veh.Iy; _contactOpts.hcg = R.veh.hcg;
  _contactOpts.rWheel = R.veh.rWheel; _contactOpts.Iwheel = R.veh.Iwheel;
  const broadD = R.L * 1.4;
  const broadD2 = broadD * broadD;
  const pitChute = [];
  for (let i = 0; i < R.cars.length; i++) {
    const c = R.cars[i];
    if (!c.out && !c.ghost && (c.pitState === 'entry' || c.pitState === 'exit')) pitChute.push(c);
  }
  const trackExposed = pitChute.length ? act.concat(pitChute) : act;
  for (let a = 0; a < act.length; a++) {
    const x = act[a];
    for (let b = a + 1; b < act.length; b++) {
      const y = act[b];
      const dx = x.x - y.x, dy = x.y - y.y;
      if (dx * dx + dy * dy > broadD2) continue;
      const c = collectCarContacts(x, y, halfL, halfW, mass, Iz, mass, Iz, _contactOpts);
      if (c) contacts.push(c);
    }
    for (let b = 0; b < pitChute.length; b++) {
      const y = pitChute[b];
      const dx = x.x - y.x, dy = x.y - y.y;
      if (dx * dx + dy * dy > broadD2) continue;
      const c = collectCarContacts(x, y, halfL, halfW, mass, Iz, mass, Iz, _contactOpts);
      if (c) contacts.push(c);
    }
  }
  if (R.sc > 0 && R.scCar) {
    _contactOpts.openWheel = false;
    _contactOpts.carKind = null;
    _contactOpts.partKind = null;
    for (let a = 0; a < trackExposed.length; a++) {
      const x = trackExposed[a];
      const dx = x.x - R.scCar.x, dy = x.y - R.scCar.y;
      if (dx * dx + dy * dy > broadD2) continue;
      const c = collectCarContacts(x, R.scCar, halfL, halfW, mass, Iz, R.scSpec.mass, R.scSpec.Iz, _contactOpts);
      if (c) { c.isSc = true; contacts.push(c); }
    }
    _contactOpts.openWheel = R.openWheel;
    _contactOpts.carKind = R.carKind;
    _contactOpts.partKind = R.partKind || R.carKind;
  }
  const wrecks = [];
  for (let wi = 0; wi < R.cars.length; wi++) {
    const w = R.cars[wi];
    if (!w.out || w.rec === 'done' || w.rec === 'towed') continue;
    wrecks.push(w);
    for (let a = 0; a < trackExposed.length; a++) {
      const x = trackExposed[a];
      const dx = x.x - w.x, dy = x.y - w.y;
      if (dx * dx + dy * dy > broadD2) continue;
      const c = collectCarContacts(x, w, halfL, halfW, mass, Iz, mass, Iz, _contactOpts);
      if (c) contacts.push(c);
    }
  }
  for (let i = 0; i < wrecks.length; i++) {
    const wa = wrecks[i];
    for (let j = i + 1; j < wrecks.length; j++) {
      const wb = wrecks[j];
      if ((wa.v || 0) <= 0.2 && Math.abs(wa.omega || 0) <= 0.2 && (wb.v || 0) <= 0.2 && Math.abs(wb.omega || 0) <= 0.2) continue;
      const dx = wa.x - wb.x, dy = wa.y - wb.y;
      if (dx * dx + dy * dy > broadD2) continue;
      const c = collectCarContacts(wa, wb, halfL, halfW, mass, Iz, mass, Iz, _contactOpts);
      if (c) { c.isWreckPair = true; contacts.push(c); }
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
      if (contacts[k].isSc || contacts[k].isWreckPair) continue;
      const x = res.a, y = res.b;
      if (T) {
        T.contactCount++;
        T.impSum += res.jn;
        if (res.jn > T.maxImpulse) T.maxImpulse = res.jn;
      }
      x.yawV = x.omega; y.yawV = y.omega;
      if (Math.abs(x.omega) > 4.5 || x.recState === 'OUT_OF_CONTROL' || (Math.abs(x.beta) > 0.60 && x.v > 6)) x.spinT = Math.max(x.spinT, 0.5);
      if (Math.abs(y.omega) > 4.5 || y.recState === 'OUT_OF_CONTROL' || (Math.abs(y.beta) > 0.60 && y.v > 6)) y.spinT = Math.max(y.spinT, 0.5);

      // Deterministic multi-point slot damage attribution across all contact points
      const pts = res.points || [];
      for (let pi = 0; pi < pts.length; pi++) {
        const pt = pts[pi];
        if (pt.jnAcc <= 0 && pt.jtAcc === 0) continue;
        if (pt.slotA) applySlotImpulseDamage(R, x, pt.slotA, pt.jnAcc, pt.jtAcc, pt.x, pt.y, -pt.nx, -pt.ny, rng, ev, pt.cornerA);
        if (pt.slotB) applySlotImpulseDamage(R, y, pt.slotB, pt.jnAcc, pt.jtAcc, pt.x, pt.y, pt.nx, pt.ny, rng, ev, pt.cornerB);
      }

      const cPt = { px: res.px, py: res.py, nx: res.nx, ny: res.ny, rvx: y.vx - x.vx, rvy: y.vy - x.vy, relV: Math.abs(res.relVn || 0), jn: res.jn, jt: res.jt };
      if (res.contactKind === 'wheelRub') {
        if (x.rubCool <= 0 && y.rubCool <= 0) {
          x.rubCool = y.rubCool = 0.35;
          if (T) T.wheelRubCount++;
          ev.push({ type: 'wheelRub', a: x, b: y, s: x.s, d: (x.d + y.d) * 0.5, material: 'rubber', ...cPt });
        }
      } else if (res.contactKind === 'wheelInterlock' && res.launched) {
        if (x.interlockCool <= 0 && y.interlockCool <= 0) {
          x.interlockCool = y.interlockCool = 0.45;
          if (T) T.interlockCount++;
          ev.push({ type: 'interlock', a: x, b: y, c: res.launched, s: x.s, d: (x.d + y.d) * 0.5, launched: res.launched, ...cPt });
          if (res.jn >= mass * 2.0 && x.cool <= 0 && y.cool <= 0) {
            const tier = res.jn > mass * 5.0 ? 'shunt' : 'shove';
            const sev = clamp(res.jn / (mass * 10), 0.25, 1);
            x.cool = y.cool = 6;
            ev.push({ type: 'contact', a: x, b: y, sev, tier, kind: 'impact', material: 'car', ...cPt });
          }
        }
      } else if (res.jn < mass * 2.5) {
        if (x.rubCool <= 0 && y.rubCool <= 0) {
          x.rubCool = y.rubCool = 0.35;
          if (T) T.rubCount++;
          ev.push({ type: 'rub', a: x, b: y, s: x.s, d: (x.d + y.d) * 0.5, material: 'car', ...cPt });
        }
      } else if (x.cool <= 0 && y.cool <= 0) {
        const tier = res.jn > mass * 5.0 ? 'shunt' : 'shove';
        const sev = clamp(res.jn / (mass * 10), 0.25, 1);
        const dmg = sev * (tier === 'shunt' ? 0.07 : 0.04) / R.dur;
        x.damage = Math.min(0.14, x.damage + dmg * 0.7);
        y.damage = Math.min(0.14, y.damage + dmg);
        x.cool = y.cool = 6;
        ev.push({ type: 'contact', a: x, b: y, sev, tier, kind: 'impact', material: 'car', ...cPt });
        if (tier === 'shunt' && sev > 0.75 && rng() < 0.4 * Math.sqrt(y.st.safe) / R.dur ** 2) { // stock cars are built to rub
          retire(R, y, 'Crash', rng, ev);
          if (sev > 0.88 && y.fire === 0 && rng() < 0.14) y.fire = 0.55 + rng() * 0.35;
        } else if (sev > 0.5) {
          maybeCaution(R, 0.25, rng, ev);
        }
      }
      for (const car of [x, y]) {
        if ((car.pitState === 'entry' || car.pitState === 'exit') && (car.spinT > 0 || car.out)) {
          if (car.pitState === 'entry') car.stops = Math.max(0, car.stops - 1);
          car.pitState = 'none';
          car.pitReq = false;
          car.pitT = 0;
          car.pitDur = 0;
          car.pitYieldT = 0;
          car.laneOff = car.laneOffTgt = car.d - refLineAt(R, car.s);
          car.laneSlope = 0;
          car.tgt = car.tgtSmooth = car._lastTgt = car.d;
          car._extTgt = false;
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
  const m = MODES[c.mode] || MODES.normal;
  if (!c.done && rng() < (c.st.rel * m.risk) / R.laps) { retire(R, c, 'Mechanical', rng, ev); return; }
  if (R.feat.fuel) c.fuel -= m.fuel;
  if (L >= R.laps || R.leaderDone) {
    c.done = true; c.ghost = true; c.finT = R.t; c.pitReq = false; c.boost = '';
    c.tgt = -Math.sign(lineAt(R.G, c.s) || 1) * R.G.hw * .7; c.v *= .6;
    R.order.push(c);
    R.order.sort((a, b) => b.laps - a.laps || a.finT - b.finT);
    if (!R.leaderDone) { R.leaderDone = true; R.flagT = R.t; ev.push({ type: 'flag', c }); }
    ev.push({ type: 'finish', c });
    checkEnd(R, ev);
    return;
  }
  // within a second of the car ahead at the line: Overtake Mode next lap
  const tg = c.ahead ? c.aheadGap / Math.max(c.v, 1e-6) : 99;
  c.omOn = L >= 1 && tg < 1;
  const left = R.laps - L;
  if (!c.me) {
    c.pitOutPush = false;
    if (left <= 2 && c.wear < .8 && (c.tireTemp ?? 0.5) < 0.82) c.mode = 'push';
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
  if (R.vsc > 0) return 'Virtual safety car';
  if (evs.some(e => e.type === 'sc' || ((e.type === 'contact' || e.type === 'spin' || e.type === 'wall' || e.type === 'dnf') && (e.c === me || e.a === me || e.b === me)))) return 'Incident';
  if (me.sendItT > 0 && me.aheadGap < R.L * 6) return 'Attack';
  if (me.pitReq || me.pitState !== 'none' || (R.pits && me.wear >= 0.62)) return 'Pit window';
  if (Math.floor(me.p) >= R.laps - 1) return 'Final lap';
  if (R.cars.some(o => o !== me && onTrack(o) && Math.abs(gapOf(R, o, me)) < Math.max(me.v, 10))) return 'Close battle';
  return null;
}
