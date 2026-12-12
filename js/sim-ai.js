// AI driver: tactical racing line, overtaking/defence, speed planning, steering, pedals, and spin recovery.
import { lineAt, idx, pose, project, pitOffsetAt } from './geometry.js';
import { maxCornerSpeedTrig } from './physics.js';
import { clamp, wrapA, gauss, gapOf, sGapOf, onTrack, wreckOnTrack, sRelOf, clampInside, querySpill, retire } from './sim-control.js';

export const ADAPT_BINS = 48;
const modeAgg = c => Math.max(.1, Math.min(1, (c.drv?.aggression ?? .55) + (c.mode === 'push' ? .22 : c.mode === 'conserve' ? -.28 : 0)));
const safeBrakeA = R => Math.max(4, (R.veh.mu0 || 1.2) * 9.81 * 0.6);
const maxFollowDecel = R => Math.max(6.0, Math.min(R.veh.maxBrakeG || 1.6, R.veh.mu0 || 1.4) * 9.81 * 0.78);

function corridorAt(R, s, kerbWeight) {
  const G = R.G;
  const ss = ((s % G.L) + G.L) % G.L;
  const u = ss / G.ds, i = Math.floor(u) % G.N, j = (i + 1) % G.N, f = u - Math.floor(u);
  const base = G.line[i] + (G.line[j] - G.line[i]) * f;
  if (!R.corridorLine) return base;
  const corr = R.corridorLine[i] + (R.corridorLine[j] - R.corridorLine[i]) * f;
  return base + (corr - base) * kerbWeight;
}

function corridorD1At(R, s, kerbWeight) {
  const G = R.G;
  const ss = ((s % G.L) + G.L) % G.L;
  const u = ss / G.ds, i = Math.floor(u) % G.N, j = (i + 1) % G.N, f = u - Math.floor(u);
  const base = G.lineD1 ? (G.lineD1[i] + (G.lineD1[j] - G.lineD1[i]) * f) : 0;
  if (!R.corridorD1) return base;
  const corr = R.corridorD1[i] + (R.corridorD1[j] - R.corridorD1[i]) * f;
  return base + (corr - base) * kerbWeight;
}

function adaptValAt(arr, G, s) {
  if (!arr) return 0;
  const ss = ((s % G.L) + G.L) % G.L;
  const u = (ss / G.L) * arr.length;
  const i = Math.floor(u) % arr.length;
  const j = (i + 1) % arr.length;
  const f = u - Math.floor(u);
  return arr[i] + (arr[j] - arr[i]) * f;
}

// Track-agnostic online corner adaptation: measures apex miss, understeer, lockup, and off-track
// outcomes per coarse lap bin and refines entry speed & apex bias on subsequent laps.
export function updateCornerAdapt(R, c) {
  if (!c.adaptV || !c.adaptD || c.pitState !== 'none' || c.recState !== 'NORMAL' || R.sc > 0 || c.v < 8) {
    c._adaptBin = -1;
    c._binPeakMiss = 0; c._binPeakSat = 0; c._binPeakCn = 0;
    c._binLocked = false; c._binOff = false; c._binTraffic = false; c._binTurnSign = 0;
    return;
  }
  const G = R.G;
  const nBins = c.adaptV.length;
  const ss = ((c.s % G.L) + G.L) % G.L;
  const bin = Math.floor((ss / G.L) * nBins) % nBins;

  if (c._adaptBin >= 0 && bin !== c._adaptBin) {
    const prev = c._adaptBin;
    if (!c._binTraffic && c._binPeakCn > 0.16) {
      const lr = 0.35 + 0.55 * (c.drv?.skill ?? 0.6) * (c.drv?.consistency ?? 0.6);
      const badCorner = c._binOff || c._binLocked || c._binPeakMiss > 0.75 || (c._binPeakSat > 0.93 && c._binPeakMiss > 0.40);
      if (badCorner) {
        const dv = clamp(
          0.024 + Math.max(0, c._binPeakMiss - 0.5) * 0.022 + (c._binLocked ? 0.024 : 0) + (c._binOff ? 0.050 : 0),
          0.024, 0.090
        ) * lr;
        c.adaptV[prev] = clamp(c.adaptV[prev] - dv, 0.82, 1.04);
        const entryBin = (prev - 1 + nBins) % nBins;
        c.adaptV[entryBin] = clamp(c.adaptV[entryBin] - dv * 0.55, 0.82, 1.04);
        if (c._binTurnSign !== 0 && (c._binPeakMiss > 0.45 || c._binOff)) {
          const pull = Math.min(0.34, Math.max(c._binPeakMiss * 0.16, c._binOff ? 0.26 : 0)) * lr;
          c.adaptD[prev] = clamp(c.adaptD[prev] + c._binTurnSign * pull, -0.90, 0.90);
        }
      } else if (!c._binOff && !c._binLocked && c._binPeakMiss < 0.45 && c._binPeakSat < 0.85 && c._binPeakCn > 0.24) {
        c.adaptV[prev] = clamp(c.adaptV[prev] + 0.014 * lr, 0.82, 1.04);
        c.adaptD[prev] *= 0.92;
      }
    }
    c._binPeakMiss = 0; c._binPeakSat = 0; c._binPeakCn = 0;
    c._binLocked = false; c._binOff = false; c._binTraffic = false; c._binTurnSign = 0;
  }
  c._adaptBin = bin;

  const traffic = c.intent === 'SIDE_BY_SIDE' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'AVOIDING' || c.aheadGap < R.L * 2.5;
  if (traffic) c._binTraffic = true;
  const cn = G.cn[c.segIdx] || 0;
  if (cn > c._binPeakCn) c._binPeakCn = cn;
  if (cn > 0.16 || (R.kLocal?.[c.segIdx] || 0) > 0.0045) {
    const sk = G.signedK[c.segIdx] || R.kCenter?.[c.segIdx] || 0;
    const tSign = Math.abs(sk) > 0.002 ? Math.sign(sk) : 0;
    if (tSign !== 0) {
      const kerbWeight = 0.65 + 0.35 * modeAgg(c);
      const idealD = corridorAt(R, c.s, kerbWeight);
      const miss = (c.d - idealD) * (-tSign);
      if (miss > c._binPeakMiss) { c._binPeakMiss = miss; c._binTurnSign = tSign; }
    }
    const sat = c.frontSat || 0;
    if (sat > c._binPeakSat) c._binPeakSat = sat;
    if (c.wheelLock?.[0] || c.wheelLock?.[1]) c._binLocked = true;
    if (c.offTrack) c._binOff = true;
  }
}

function followBuf(R, c) {
  const baseLen = R.L * (c.p < 0.30 ? 1.35 : 0.85);
  return Math.max(baseLen, c.v * (c.p < 0.30 ? 0.28 : 0.18));
}
function carSideMargin(R, c) {
  const tight = clamp((modeAgg(c) + (c.drv?.skill ?? 0.6)) * 0.5, 0, 1);
  if (R.openWheel) {
    const widthScale = clamp((R.G.hw / R.W - 2.6) / 1.0, 0, 1);
    const hiSpeedPad = R.W * clamp((c.v - 45) / 40, 0, 1) * 0.25 * widthScale;
    return R.W * (1.62 - tight * 0.12) + hiSpeedPad;
  }
  if (R.carKind === 'kart') return R.W * (1.30 - tight * 0.10);
  return R.W * (1.36 - tight * 0.12);
}
function laneClear(R, c, act, d, minG, maxG, ignore = null) {
  const tight = clamp((modeAgg(c) + (c.drv?.skill ?? 0.6)) * 0.5, 0, 1);
  const clr = R.W * (1.24 - tight * 0.10);
  for (const o of act) {
    if (o === c || o === ignore) continue;
    const g = gapOf(R, o, c);
    if (g > minG && g < maxG && Math.abs(o.d - d) < clr) return false;
  }
  return true;
}
function tacticalBounds(R, s, lim) {
  const G = R.G;
  const baseCap = R.oval ? lim - R.W * 0.35 : R.street ? lim - R.W * 0.25 : (G.hw - R.W * 0.5 - 0.40);
  let lo = -baseCap, hi = baseCap;
  for (const ds of [0, 15, 30]) {
    const j = idx(G, s + ds);
    const cHi = R.corridorHi ? Math.min(R.corridorHi[j] - 0.05, G.kerbR?.[j] === 1 ? R.corridorHi[j] - 0.05 : baseCap) : baseCap;
    const cLo = R.corridorLo ? Math.max(R.corridorLo[j] + 0.05, G.kerbL?.[j] === 1 ? R.corridorLo[j] + 0.05 : -baseCap) : -baseCap;
    if (cHi < hi) hi = cHi;
    if (cLo > lo) lo = cLo;
  }
  return { lo, hi };
}
function pickPassLane(R, c, act, A, ag, lim, apex, idealD) {
  const { lo: tacLo, hi: tacHi } = tacticalBounds(R, c.s, lim);
  const passGap = R.carKind === 'kart' ? R.W * 1.36 : R.W * 1.45;
  const goal = apex ? clamp(Math.sign(apex) * Math.min(Math.abs(tacLo), Math.abs(tacHi)) * 0.85, tacLo, tacHi) : clamp(idealD, tacLo, tacHi);
  let bestD = null, bestSide = 0, bestScore = Infinity;
  for (const side of [1, -1]) {
    const raw = A.d + side * passGap;
    if (raw > tacHi || raw < tacLo) continue; // reject grass-side pass completely
    const outer = side > 0
      ? Math.max(raw, Math.min(tacHi, Math.max(c.d, idealD)))
      : Math.min(raw, Math.max(tacLo, Math.min(c.d, idealD)));
    const cand = laneClear(R, c, act, outer, -R.L * 1.1, ag + R.L * 2.5, A) ? outer : raw;
    if (!laneClear(R, c, act, cand, -R.L * 1.1, ag + R.L * 2.5, A)) continue;
    let score = Math.abs(cand - goal) * 0.65 + Math.abs(cand - c.d) * 0.55;
    if (c.passSideT > 0 && side === c.passSide) score -= R.W * 1.15;
    if (score < bestScore) { bestScore = score; bestD = cand; bestSide = side; }
  }
  return bestD !== null ? { d: bestD, side: bestSide } : null;
}


export function planSpeed(R, c, act, pace, lim, rng) {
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

  const dmgRaw = clamp(
    Math.max((c.puncture > 0 ? 0.65 : 0), (c.latGripPen || 0) * 1.4, Math.max(c.frontAeroLoss || 0, c.rearAeroLoss || 0) * 0.8),
    0, 1
  );
  const dmgSev = dmgRaw > 0.28 ? dmgRaw : 0;
  const dmgPaceScale = 1 - dmgSev * 0.14;
  const drvSkillScale = 1 + ((c.drv?.skill ?? 0.6) - 0.6) * 0.025;
  const insideAtkPlan = c.intent === 'ATTACK_INSIDE';
  const drvMargin = (c.mode === 'push' ? 1.02 : c.mode === 'conserve' ? 0.94 : 0.985)
    * drvSkillScale
    * (R.sc <= 0 && c.diveT > 0 && !insideAtkPlan && dmgSev < 0.25 ? 1.03 : 1)
    * dmgPaceScale
    * (1 + (R.sc <= 0 && c.pitState === 'none' ? c.paceBias * (cn > 0.18 ? 1 : 0.25) : 0));
  const muPlan = Math.max(0.35, pace.muScale * (c.offTrack ? 0.58 : 1) * (1 - (c.latGripPen || 0)) * (c.puncture > 0 ? 0.52 : 1));
  const aeroMargin = (R.veh.ClA || 0) > 2.5 ? 0.94 : 1.0;
  const aeroLoss = dmgSev > 0 ? Math.max(c.frontAeroLoss || 0, c.rearAeroLoss || 0) : (c.frontAeroLoss || 0);
  const dfPlan = Math.max(0.2, pace.downforceScale * aeroMargin * (1 - aeroLoss * (dmgSev > 0 ? 0.55 : 0.45)));
  const nLook = Math.min(70, Math.floor(G.N * 0.4));
  const aeroK = (0.5 * 1.225 * (R.veh.ClA || 0) * dfPlan) / (R.veh.mass * 9.81);
  const dragK = (0.5 * 1.225 * (R.veh.CdA || 0) * pace.dragScale) / R.veh.mass;
  const lowDf = R.carKind === 'kart' || (R.veh.ClA || 0) < 1.6;
  const aMech = R.veh.maxBrakeG * 9.81 * 0.88 * (dmgSev > 0 ? (1 - (c.latGripPen || 0) * 0.5) * (c.puncture > 0 ? 0.62 : 1) : 1);
  const brkMargin = (R.sc > 0 ? 0.85 : (c.mode === 'push' ? 0.97 : c.mode === 'conserve' ? 0.87 : 0.93))
    * (R.sc <= 0 && c.drv?.arch === 'Late Braker' && dmgSev < 0.25 ? (lowDf ? 1.00 : 1.03) : 1)
    * (1 - dmgSev * 0.18);
  let vPlan = vTerm * 1.15;
  const holdDist = (c.intent === 'CLEAN_AIR' || c.intent === 'DRAFTING') ? 0 : Math.max(R.L * 8, c.v * 1.2);
  const planTgt = clamp(lineAt(G, c.s) + (c.laneOffTgt || 0), -lim, lim);
  const uCar = c.s / G.ds, i0 = Math.floor(uCar) % G.N, frac = uCar - Math.floor(uCar);
  const veh = R.veh, mu0 = veh.mu0, loadSens = veh.loadSens || 0;
  // Calibrate estimated maxLatAccel to achievable steady-state tire lateral grip; adaptV dials back tricky corners
  const classMuFrac = R.carKind === 'kart' ? 0.97 : (R.veh.ClA || 0) < 1.6 ? 0.93 : 0.86;
  const brkUtil = clamp(0.79 + modeAgg(c) * (lowDf ? 0.03 : 0.05) + (!lowDf && c.drv?.arch === 'Late Braker' && dmgSev < 0.25 ? 0.02 : 0), 0.79, lowDf ? 0.82 : 0.86);
  const vehWf = veh.wf ?? 0.46;
  const vehAeroBal = veh.aeroBal ?? vehWf;
  const vehBrkBias = Math.max(0.50, veh.brakeBias ?? 0.62);
  const effMuCap = (c.diveT > 0 && !insideAtkPlan && dmgSev < 0.25) ? 1.005 : 0.985;
  const muBase = muPlan * Math.min(effMuCap, classMuFrac * drvMargin);
  const cosBank = G.cosBank, sinBank = G.sinBank;
  const refLine = R.corridorLine || G.line;
  let isBeside = c.intent === 'SIDE_BY_SIDE';
  if (!isBeside && R.sc <= 0) {
    for (let oi = 0; oi < act.length; oi++) {
      const o = act[oi];
      if (o === c) continue;
      if (Math.abs(gapOf(R, o, c)) < R.L * 1.15 && Math.abs(o.d - c.d) < R.W * 2.6) { isBeside = true; break; }
    }
  }
  const offLineNow = Math.abs(c.d - refLine[i0]) > 0.35 * R.W;
  let lastKEff = 0, lastDsStep = G.ds;
  const capAt = k => {
    const j = (i0 + k) % G.N;
    const dist = k * G.ds;
    const refJ = refLine[j];
    const laneD = holdDist > 0
      ? (dist <= holdDist ? planTgt : refJ + (planTgt - refJ) * Math.max(0, 1 - (dist - holdDist) / (R.L * 6)))
      : refJ + (c.d - refJ) * Math.max(0, 1 - dist / (R.L * 10));
    const off = Math.abs(laneD - refJ);
    const kLoc = R.kLocal[j];
    let kEff = kLoc;
    const kc = R.kCenter[j];
    if (holdDist > 0 && off > 0.25 && kLoc > 1e-4) {
      const kOff = Math.abs(kc) / Math.max(0.35, 1 - kc * laneD);
      kEff = Math.max(kLoc, kLoc + (kOff - kLoc) * Math.min(1, off / G.hw));
      if (insideAtkPlan) {
        // Shallow inside entry tightens effective turning radius toward the apex
        kEff *= 1 + clamp(off / G.hw, 0, 1) * 0.22;
      }
    }
    lastKEff = kEff;
    lastDsStep = G.ds * clamp(1 - kc * laneD, 0.4, 1.6);
    if (Math.abs(kEff) < 1e-6 && R.lockLim[j] > 0) return Infinity;
    const cosB = cosBank[j], sinB = sinBank[j];
    const vRaw = maxCornerSpeedTrig(veh, kEff, cosB, sinB, muBase, dfPlan, Infinity);
    const vRef = vRaw < vTerm ? vRaw : vTerm;
    const fastCorner = clamp((vRaw - 22) / 28, -1, 1);
    const speedAff = c.drv?.speedAffinity ?? 0;
    const muStyle = muPlan * Math.min(effMuCap, classMuFrac * drvMargin * (1 + speedAff * fastCorner * 0.044));
    const ls = clamp(1 - loadSens * (1.5 * aeroK * vRef * vRef + 0.35), 0.65, 1.0);
    const chicane = R.chicaneFactor ? R.chicaneFactor[j] : 1.0;
    const adaptM = c.adaptV ? adaptValAt(c.adaptV, G, j * G.ds) : 1.0;
    const insideApexM = (insideAtkPlan && off > 0.25 * R.W) ? clamp(0.95 - (off / G.hw) * 0.06, 0.89, 0.95) : 1.0;
    const sbsOffM = isBeside ? 0.95 : ((off > 0.35 * R.W || offLineNow) ? Math.min(0.965, insideApexM) : insideApexM);
    return maxCornerSpeedTrig(veh, kEff, cosB, sinB, muStyle * ls, dfPlan, Infinity) * R.lockLim[j] * chicane * adaptM * sbsOffM;
  };
  const stepBrake = (vCur, kEff) => {
    const fzNorm = 1 + aeroK * vCur * vCur;
    const ls = clamp(1 - loadSens * aeroK * vCur * vCur, 0.65, 1.0);
    // Match pedals()'s live front-axle braking ceiling (front load fraction / brakeBias)
    const fzFrontFrac = (vehWf + aeroK * vCur * vCur * vehAeroBal + 0.08) / fzNorm;
    const frontBrkEff = clamp(fzFrontFrac / vehBrkBias, 0.62, 0.96);
    const aMax = mu0 * muPlan * ls * 9.81 * fzNorm * frontBrkEff * brkUtil;
    const aLat = Math.min(aMax * 0.96, vCur * vCur * kEff);
    const aTire = Math.sqrt(Math.max(0, aMax * aMax - aLat * aLat));
    return Math.max(3.0, (Math.min(aMech, aTire) + dragK * vCur * vCur) * brkMargin);
  };
  for (let k = nLook; k >= 1; k--) {
    const vCap = capAt(k);
    const aStep = stepBrake(vPlan, lastKEff);
    vPlan = Math.min(vCap, Math.sqrt(vPlan * vPlan + 2 * aStep * lastDsStep));
  }
  const vc0 = Math.min(vTerm * 1.25, capAt(0)), kEff0 = lastKEff, dsStep0 = lastDsStep;
  const vc1 = Math.min(vTerm * 1.25, capAt(1));
  const vCapNow = vc0 + (vc1 - vc0) * frac;
  const aStep0 = stepBrake(vPlan, kEff0);
  const vBrakeAhead = Math.sqrt(vPlan * vPlan + 2 * aStep0 * (1 - frac) * dsStep0);
  vPlan = Math.min(vCapNow, vBrakeAhead);
  c._brakeCurveReq = (vBrakeAhead < vCapNow * 0.95) && (c.v > vBrakeAhead * 1.008);
  const aLatGrip = mu0 * muPlan * 9.81 * (1 + aeroK * c.v * c.v);
  c._inCorner = c.pitState === 'none' && c.recState === 'NORMAL'
    && (G.cn[i0] > 0.22 || (R.kLocal[i0] || 0) > 0.012)
    && Math.abs(c.ayLat || 0) > aLatGrip * 0.55
    && vBrakeAhead >= vCapNow * 0.85;
  const angHere = G.ang[i0];
  const vLatTrack = -c.vx * Math.sin(angHere) + c.vy * Math.cos(angHere);
  const edgeHalfW = R.oval ? G.hw * 1.45 : G.hw;
  c._projEdgeDist = edgeHalfW - Math.abs(c.d + vLatTrack * 0.40);
  c.vFree = Math.min(vTerm, vPlan);
  vd = Math.min(vd, vPlan);
  if (c.offTrack) vd = Math.min(vd, Math.max(15, vPlan * 0.82));
  // String-stable caution following: feedforward on the pace-car speed, blended 1- and 2-car lookahead,
  // relative-velocity damping and a gap deadband so small errors are fixed by lifting, not braking.
  c._scFollowing = false; c._scEmergencyBrake = false;
  if (R.sc > 0) {
    const scOn = R.scCar && !R.scCar.standby ? R.scCar : null;
    const phase = R.scPhase, isLead = c === R.scLead, Lg = G.L;
    const wrapG = g => g - Math.round(g / Lg) * Lg;
    const gapTo = q => (q === scOn ? sGapOf(G, q, c) : wrapG((q.p - c.p) * Lg));
    const q1 = isLead ? scOn : c.scAhead;
    const q2 = isLead ? null : (c.scAhead2 || scOn);
    const catching = phase === 'DEPLOYING' || phase === 'CATCHING_LEADER';
    c._scFollowing = true;
    const g1 = q1 ? gapTo(q1) : 0;
    if (isLead && (!q1 || (catching && (g1 <= 0 || g1 > Lg * 0.45)))) {
      vd = Math.min(vd, R.scDeltaV || R.k * 0.52); // SC not yet in front: settle at the caution delta speed
    } else if (q1) {
      const paceV = R.scPaceV || R.k * 0.48;
      const vAhead = Math.max(0, q1.v || 0);
      const pref = c.scGapPref || 1;
      const wantGap = q1 === scOn
        ? R.L * Math.max(3.0, 3.05 * pref) + vAhead * 0.14
        : R.L * Math.max(2.2, 2.35 * pref) + vAhead * 0.12;
      const vSC = scOn && phase !== 'DEPLOYING' ? clamp(scOn.v, 6, paceV * 1.15) : paceV;
      const useQ2 = q2 && q2 !== q1;
      const vBlend = q1 === scOn ? vSC : 0.55 * vAhead + 0.25 * (useQ2 ? q2.v : vSC) + 0.20 * vSC;
      const e1 = g1 - wantGap;
      const vRef = (q1.braking || vAhead < vSC - 1.5) ? Math.min(vBlend, vAhead) : vBlend;
      const eBlend = useQ2 ? 0.75 * e1 + 0.25 * (gapTo(q2) - wantGap * 2) : e1;
      const dv1 = c.v - vAhead;
      const db = R.L * 0.25;
      const eEff = Math.abs(eBlend) <= db ? 0 : eBlend - Math.sign(eBlend) * db;
      const vFollow = Math.max(3, vRef + clamp(0.30 * eEff - 0.65 * dv1, -Math.max(5, vRef * 0.45), Math.max(4, vRef * 0.26)));
      if (e1 > R.L * 2.0) {
        const aCatch = Math.min(1.4, R.veh.maxBrakeG * 9.81 * 0.09);
        let vCatch = Math.min(R.k * 0.82, vRef + Math.sqrt(2 * aCatch * Math.max(0, e1 - R.L * 1.5)));
        if (catching) vCatch = Math.min(vCatch, R.scDeltaV || vCatch);
        vd = Math.min(vd, Math.max(vFollow, vCatch));
      } else {
        vd = Math.min(vd, vFollow);
      }
      // Proactive closing-rate damping & conservative braking inside SC buffer
      const clearGap = Math.max(0, g1 - R.L);
      const aScBrk = Math.max(4.0, maxFollowDecel(R) * 0.55);
      const q1Decel = q1.braking ? Math.max(0, -(q1.axLon || 0)) : 0;
      const dvEff = Math.max(0, dv1) + q1Decel * 0.25;
      const stopGap = dvEff > 0 ? (dvEff * dvEff) / (2 * aScBrk) + dvEff * 0.25 : 0;
      const minSafeClear = isLead ? R.L * 1.4 : R.L * 0.9;
      if (g1 > -R.L && dvEff > 0.35 && clearGap <= stopGap + minSafeClear) {
        const avail = Math.max(0, clearGap - minSafeClear - dvEff * 0.20);
        const vSafe = Math.max(0, vAhead + Math.sqrt(2 * aScBrk * avail) - q1Decel * 0.25);
        vd = Math.min(vd, vSafe);
        if (c.v > vSafe + 0.8 && (dvEff > 1.2 || q1Decel > 1.5 || clearGap < minSafeClear)) c._scEmergencyBrake = true;
      }
      const closeLim = R.L * (isLead ? 2.2 : 1.75);
      if (g1 < closeLim && g1 > -R.L) {
        vd = Math.min(vd, Math.max(0, vAhead - (closeLim - g1) * 1.3));
        if (dv1 > 0.9 || g1 < R.L * (isLead ? 1.75 : 1.45)) c._scEmergencyBrake = true;
      }
    }
  } else if (c.restartReactT > 0) {
    // Green flag: human reaction time before getting back on the power
    vd = Math.min(vd, Math.max(c.v, (R.scPaceV || R.k * 0.48) * 1.02));
  }
  if (R.trucks && R.trucks.length && c.pitState === 'none') {
    for (let ti = 0; ti < R.trucks.length; ti++) {
      const tr = R.trucks[ti];
      if (Math.abs(tr.d) > G.hw + R.W) continue;
      const gT = sGapOf(G, tr, c);
      const vClose = Math.max(c.v, c.v - (tr.v || 0) * (tr.dir || 1));
      if (gT > 0 && gT < Math.max(40, vClose * 2.5)) { vd = Math.min(vd, Math.max(10, (R.scPaceV || R.k * 0.45) * 0.85)); break; }
    }
  }
  c._backLift = c.back > 0;
  let inLocalYellowSpeed = false;
  if (R.localYellows && R.localYellows.length && c.pitState === 'none') {
    const scPaceRef = R.scPaceV || R.k * 0.48;
    for (let yi = 0; yi < R.localYellows.length; yi++) {
      const yz = R.localYellows[yi];
      let ds = yz.s - c.s;
      if (ds < -G.L * 0.5) ds += G.L;
      else if (ds > G.L * 0.5) ds -= G.L;
      if (yz.source === 'recovery') {
        const coreR = (yz.lenHalf || 8) + 18;
        if (ds > -coreR * 0.6 && ds < yz.r) {
          inLocalYellowSpeed = true;
          // Under SC, allow cars in the clear corridor to pass slower tow trucks and catch the safety car
          const capV = R.sc > 0
            ? Math.min(vd, Math.max(scPaceRef * 0.95, 18))
            : Math.min(vd * 0.65, scPaceRef * 0.85);
          // Smooth ramp-in across the upstream warning zone from yz.r down to coreR
          const u = ds <= coreR ? 1 : clamp(1 - (ds - coreR) / Math.max(1, yz.r - coreR), 0, 1);
          const vRamp = vd + (capV - vd) * u;
          vd = Math.min(vd, vRamp);
        }
      } else if (ds > -yz.r * 0.5 && ds < yz.r) {
        inLocalYellowSpeed = true;
        vd *= yz.source === 'marshal' ? 0.80 : 0.88;
        break;
      }
    }
  }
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
  // Predictive relative-velocity traffic following + coast-first gap management
  c._trafficBrakeReq = false;
  c._trafficCoast = false;
  c._vdHard = vd;
  const aMaxBrk = maxFollowDecel(R);
  const noseTailGap = followBuf(R, c);
  const minClear = R.L * (c.p < 0.30 ? 0.70 : (R.openWheel ? 0.65 : 0.35));
  const sideClear = R.carKind === 'kart' ? R.W * 1.14 : R.W * 1.18;
  const trafficScan = Math.max(25, R.L * 7 + c.v * 2.2);
  let bg = 1e9, blk = null, blkLatW = 0;
  for (const o of R.cars) {
    if (o === c) continue;
    const isWreck = wreckOnTrack(R, o);
    if (!isWreck && !onTrack(o)) continue;
    const g = isWreck ? sGapOf(G, o, c) : gapOf(R, o, c);
    if (g <= 0 || g >= trafficScan || g >= bg) continue;
    const latNow = Math.abs(o.d - c.d);
    // Side-by-side overlap: never panic-brake for a car overlapped beside us
    if (g < R.L * 1.15 && latNow > R.W * 0.95) continue;
    const dv = c.v - o.v;
    const tProj = dv > 0.3 ? clamp(g / Math.max(c.v, 8), 0.12, 0.75) : 0.25;
    const dStep = clamp(planTgt - c.d, -3.5 * tProj, 3.5 * tProj);
    const dProj = c.d + dStep * 0.7 + clamp(vLatTrack * tProj, -1.8, 1.8) * 0.3;
    const latProj = Math.abs(o.d - dProj);
    const closeW = clamp(1 - (g - R.L * 1.1) / Math.max(R.L * 1.8, 6), 0, 1);
    const latEff = latProj + (latNow - latProj) * closeW;
    if (latEff < sideClear) {
      bg = g; blk = o;
      blkLatW = clamp(1 - (latEff - R.W * 0.85) / Math.max(0.05, sideClear - R.W * 0.85), 0, 1);
    }
  }
  // Include active on-track tow trucks in predictive traffic braking (accounting for counter-flow closing speed)
  if (R.trucks && R.trucks.length && c.pitState === 'none') {
    const truckSideClr = sideClear + 0.5;
    for (let ti = 0; ti < R.trucks.length; ti++) {
      const tr = R.trucks[ti];
      if (Math.abs(tr.d) > G.hw + R.W) continue;
      const g = sGapOf(G, tr, c);
      const vTrSigned = (tr.v || 0) * (tr.dir || 1);
      const scanTr = Math.max(trafficScan, Math.max(0, c.v - vTrSigned) * 2.6 + R.L * 6);
      if (g <= 0 || g >= scanTr || g >= bg) continue;
      const latNow = Math.abs(tr.d - c.d);
      if (g < R.L * 1.15 && latNow > R.W * 1.15) continue;
      const dv = c.v - vTrSigned;
      const tProj = dv > 0.3 ? clamp(g / Math.max(c.v, 8), 0.12, 0.75) : 0.25;
      const dStep = clamp(planTgt - c.d, -3.5 * tProj, 3.5 * tProj);
      const dProj = c.d + dStep * 0.7 + clamp(vLatTrack * tProj, -1.8, 1.8) * 0.3;
      const latProj = Math.abs(tr.d - dProj);
      const closeW = clamp(1 - (g - R.L * 1.1) / Math.max(R.L * 1.8, 6), 0, 1);
      const latEff = latProj + (latNow - latProj) * closeW;
      if (latEff < truckSideClr) {
        bg = g;
        blk = { v: Math.max(0, vTrSigned), d: tr.d, s: tr.s, braking: false, axLon: 0, laneOffTgt: 0, _isTruck: true };
        blkLatW = clamp(1 - (latEff - R.W * 0.9) / Math.max(0.05, truckSideClr - R.W * 0.9), 0, 1);
      }
    }
  }
  // Under caution the string controller owns spacing to the car ahead; the racing block only handles close or stopped hazards
  if (blk && !(R.sc > 0 && blk === c.scAhead && bg > R.L * 1.35 && blk.v > 4)) {
    const dv = c.v - blk.v;
    const ttcRaw = dv > 0.2 ? Math.max(0, bg - R.L * 1.0) / dv : 1e9;
    if (blk.v < 3.0 && c.recState === 'NORMAL') {
      c.tgt = blk.d >= 0 ? Math.max(-lim, blk.d - R.W * 1.6) : Math.min(lim, blk.d + R.W * 1.6);
      const minPass = bg < R.L * 1.02 ? 0 : 6.0;
      vd = Math.min(vd, Math.max(minPass, blk.v + (bg - R.L * 1.15) * 2.5));
      c._vdHard = Math.min(c._vdHard, vd);
      c._trafficBrakeReq = c.v > vd + 0.35;
    } else {
      const latSepNow = Math.abs(c.d - blk.d);
      const latSepTgt = Math.abs(planTgt - blk.d);
      const latRate = Math.min(3.5, Math.max(1.8, c.v * 0.08));
      const tToClear = Math.max(0, sideClear - latSepNow) / latRate;
      const blkPlanTgt = clamp(lineAt(G, blk.s) + (blk.laneOffTgt || 0), -lim, lim);
      const clearing = R.sc <= 0 && c.recState === 'NORMAL'
        && (
          (latSepNow >= R.W * 1.04 && latSepTgt >= sideClear)
          || (bg > R.L * 1.05
            && latSepTgt >= sideClear
            && (latSepTgt > latSepNow + 0.08 || latSepNow >= R.W * 1.0)
            && Math.abs(planTgt - blkPlanTgt) >= R.W * 1.12
            && laneClear(R, c, act, planTgt, -R.L * 1.0, bg + R.L * 1.5, blk)
            && (tToClear + 0.22 < ttcRaw))
        );
      if (!clearing) {
        const clearGap = Math.max(0, bg - R.L);
        const tReact = 0.20;
        const aCoast = dragK * c.v * c.v + (R.veh.Crr || 0.015) * 9.81 + 0.8;
        const blkBrakeExtra = blk.braking ? Math.max(0, -(blk.axLon || 0) - aCoast) : 0;
        const dvEff = Math.max(0, dv) + blkBrakeExtra * tReact;
        const relStopDist = dvEff > 0 ? (dvEff * dvEff) / (2 * aMaxBrk) + dvEff * tReact : 0;
        const tCrit = 0.45;
        const aCoastRel = aCoast - blkBrakeExtra;
        let coastCloseCrit = 0;
        if (dv > 0 || blkBrakeExtra > 0.5) {
          if (aCoastRel > 0.1 && dv > 0) {
            const tMatch = Math.min(tCrit, dv / aCoastRel);
            coastCloseCrit = Math.max(0, dv * tMatch - 0.5 * aCoastRel * tMatch * tMatch);
          } else {
            coastCloseCrit = Math.max(0, dv * tCrit + 0.5 * Math.max(0, -aCoastRel) * tCrit * tCrit);
          }
        }
        const coastCantSave = (dv > 0.35 || (blkBrakeExtra > 4.0 && dv > -0.2)) && (coastCloseCrit >= clearGap - minClear * 0.5);
        const stopDistHit = dv > 0.35 && clearGap <= relStopDist + minClear * 0.5;
        const critical = coastCantSave || stopDistHit;
        if (critical) {
          const availBrakeDist = Math.max(0, clearGap - minClear * 0.5 - dvEff * tReact);
          const aBrkTarget = aMaxBrk * 0.72;
          const vBlk = Math.max(0, blk.v + Math.sqrt(2 * aBrkTarget * availBrakeDist) - blkBrakeExtra * tReact);
          const vTgt = vBlk + (vd - vBlk) * (1 - blkLatW);
          if (vTgt < vd) {
            vd = vTgt;
            c._vdHard = Math.min(c._vdHard, vd);
            c._trafficBrakeReq = c.v > vd + 0.25;
          }
        } else if (dv > 0.15 || clearGap < minClear) {
          const canDartOut = R.sc <= 0 && !inLocalYellowSpeed && c.recState === 'NORMAL' && c.intent === 'DRAFTING' && c.p >= 0.35 && dv > 0.15 && clearGap > minClear
            && !!pickPassLane(R, c, act, blk, bg, lim, 0, lineAt(G, c.s));
          const coastStopDist = dv > 0 ? (dv * dv) / (2 * Math.max(1.2, aCoast)) : 0;
          const coastWin = Math.max(noseTailGap + R.L * 1.5, coastStopDist + noseTailGap);
          if (!canDartOut && clearGap < coastWin) {
            const vMatch = clearGap >= noseTailGap
              ? blk.v + Math.sqrt(2 * Math.max(1.2, aCoast) * (clearGap - noseTailGap))
              : (clearGap >= minClear
                ? blk.v
                : Math.max(0, blk.v - (minClear - clearGap) * 0.6));
            if (!(c.vTrafficSmooth > 0)) c.vTrafficSmooth = Math.min(vd, vMatch);
            else c.vTrafficSmooth += (vMatch - c.vTrafficSmooth) * 0.30;
            const vCoast = c.vTrafficSmooth + (vd - c.vTrafficSmooth) * (1 - blkLatW);
            if (vCoast < vd) {
              vd = vCoast;
              c._trafficCoast = true;
            }
          } else {
            c.vTrafficSmooth = 0;
          }
        } else {
          c.vTrafficSmooth = 0;
        }
      } else {
        c.vTrafficSmooth = 0;
      }
    }
  } else {
    c.vTrafficSmooth = 0;
  }
  if (c.pitReq && c.pitState === 'none') {
    const sRel = sRelOf(G, c.s);
    const approachWin = Math.max(160, c.v * 3.5);
    if (sRel >= G.pit.entryStartS - approachWin && sRel < G.pit.entryStartS) {
      const pitLimit = R.carKind === 'kart' ? 16.7 : 22.2;
      const entryLen = Math.max(0, G.pit.limitStartS - G.pit.entryStartS);
      const aEntryPlan = Math.min((R.veh.maxBrakeG || 1.8) * 9.81 * 0.52, 11.0);
      const chuteCapV = Math.sqrt(pitLimit * pitLimit + 2 * aEntryPlan * Math.max(0, entryLen - 16));
      const latShift = Math.abs((G.pit.fastD ?? G.pit.laneD) - G.pit.side * G.hw * 0.72);
      const blendEff = Math.max(10, entryLen * 0.84);
      const kEntry = 0.5 * latShift * (Math.PI / blendEff) * (Math.PI / blendEff);
      const vLatMax = Math.sqrt(0.45 * (R.veh.mu0 || 1.5) * muPlan * 9.81 / Math.max(1e-4, kEntry));
      const pitEntryV = Math.max(pitLimit * 1.15, Math.min(pitLimit * 2.15, chuteCapV, vLatMax));
      const distEntry = G.pit.entryStartS - sRel;
      const aPit = Math.max(3, Math.min(aMech, (R.veh.mu0 || 1.5) * muPlan * 9.81 * 0.80) * brkMargin);
      vd = Math.min(vd, Math.sqrt(pitEntryV * pitEntryV + 2 * aPit * 0.75 * Math.max(0, distEntry)));
    }
  }
  const urgentDrop = !!(c._brakeCurveReq || c._trafficBrakeReq || c._scEmergencyBrake || c.pitReq);
  if ((c._trafficBrakeReq || c._scEmergencyBrake) && c.vdSmooth > 0) c.vdSmooth = Math.min(c.vdSmooth, vd);
  if (c.vdSmooth <= 0) c.vdSmooth = vd;
  else c.vdSmooth += (vd - c.vdSmooth) * (vd < c.vdSmooth ? (urgentDrop ? 0.85 : 0.32) : 0.55);
  c.vd = c.vdSmooth;
  return c.vdSmooth;
}

// Continuous path-tracking steering (feed-forward curvature + Stanley cross-track + heading), damped against slides.
export function steer(R, c) {
  const G = R.G;
  const lim = G.hw - R.W * 0.72;
  const sense = c.sense;
  let dDes = c.pitState === 'none' ? clampInside(R, c.s, c.tgtSmooth) : c.tgtSmooth;
  if (c.pitState === 'none' && sense) {
    dDes = clamp(dDes, sense.wallLo, sense.wallHi);
  }
  const s0 = ((c.s % G.L) + G.L) % G.L;
  const u0 = s0 / G.ds, i0 = Math.floor(u0) % G.N, j0 = (i0 + 1) % G.N, f0 = u0 - Math.floor(u0);
  const lineNow = G.line[i0] + (G.line[j0] - G.line[i0]) * f0;
  const limping = (c.puncture || 0) > 0 || (c.latGripPen || 0) > 0.22 || Math.max(c.frontAeroLoss || 0, c.rearAeroLoss || 0) > 0.35;
  const kerbWeight = (R.sc <= 0 && !R.oval && !limping) ? (0.72 + 0.28 * modeAgg(c)) : 0;
  let lineD1AtS = kerbWeight > 0
    ? corridorD1At(R, c.s, kerbWeight)
    : (G.lineD1 ? (G.lineD1[i0] + (G.lineD1[j0] - G.lineD1[i0]) * f0) : 0);
  if (!G.lineD1 && kerbWeight === 0) {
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
    dPrime = clamp(lineD1AtS + (c.laneSlope || 0), -0.34, 0.34);
    const limHi = sense ? Math.min(sense.wallHi, R.corridorHi ? Math.max(lim, R.corridorHi[i0]) : lim) : (R.corridorHi ? Math.max(lim, R.corridorHi[i0]) : lim);
    const limLo = sense ? Math.max(sense.wallLo, R.corridorLo ? Math.min(-lim, R.corridorLo[i0]) : -lim) : (R.corridorLo ? Math.min(-lim, R.corridorLo[i0]) : -lim);
    if (dDes >= limHi - 1e-4) dPrime = Math.min(0, dPrime);
    else if (dDes <= limLo + 1e-4) dPrime = Math.max(0, dPrime);
    // Avoid sweeping into an occupied mirror blind spot
    if (sense?.blindR && dPrime > 0) dPrime = Math.min(dPrime, 0.04);
    if (sense?.blindL && dPrime < 0) dPrime = Math.max(dPrime, -0.04);
  }
  const psiC = G.ang[i0] + wrapA(G.ang[j0] - G.ang[i0]) * f0;
  const kC = R.kCenter[i0] + (R.kCenter[j0] - R.kCenter[i0]) * f0;
  const lookAheadM = sense ? sense.lookDist : clamp(c.v * 0.105, 1.2, 9.0);
  const sP = (((c.s + lookAheadM) % G.L) + G.L) % G.L;
  const uP = sP / G.ds, iP = Math.floor(uP) % G.N, jP = (iP + 1) % G.N, fP = uP - Math.floor(uP);
  const skArr = (kerbWeight > 0 && R.corridorSignedK) ? R.corridorSignedK : G.signedK;
  const kLine = skArr[iP] + (skArr[jP] - skArr[iP]) * fP;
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
  const psiEy = clamp(Math.atan2(ey, Math.max(4.5, c.v * 0.50)), -maxCrossA, maxCrossA);
  // Subtle wall-proximity steering reflex when brushing the barrier margin
  let wallSteer = 0;
  if (c.pitState === 'none' && sense) {
    if (c.d > sense.wallHi) wallSteer = -clamp((c.d - sense.wallHi) * 0.18, 0, 0.14);
    else if (c.d < sense.wallLo) wallSteer = clamp((sense.wallLo - c.d) * 0.18, 0, 0.14);
  }
  const deltaTrack = deltaFF + kPsi * (ePsi + psiEy) + wallSteer;
  // Compensate for bent suspension (steerBias) so a damaged car tracks straight instead of pulling into walls
  const biasComp = (c.steerBias || 0) * 0.85;
  const rawStr = (deltaTrack / R.veh.maxSteer) * (1 - 0.30 * slideBlend) + kBetaStr * betaClamped - kOmega * ((c.omega || 0) - omegaRef) - biasComp;
  let strTgt = clamp(rawStr + (c.recState === 'NORMAL' && c.pitState === 'none' ? c.strNoise : 0), -1, 1);
  const vSlipLo = Math.min(8, R.veh.vmax * 0.16);
  if (c.v > vSlipLo && c.pitState === 'none') {
    const blend = clamp((c.v - vSlipLo) / 5, 0, 1);
    const boldArch = c.drv?.arch === 'Aggressive' || c.drv?.arch === 'Late Braker';
    const alphaMult = boldArch ? 1.22 : (1.10 + clamp(modeAgg(c) - 0.55, 0, 0.45) * 0.14);
    const alphaLim = R.veh.maxSteer * (1 - blend) + (R.alphaPeak * alphaMult) * blend;
    const deltaCenter = Math.atan2((c.vLat || 0) + (c.omega || 0) * R.veh.lf, Math.max(c.vLon || 0, 3.0));
    const deltaClamped = clamp(strTgt * R.veh.maxSteer, deltaCenter - alphaLim, deltaCenter + alphaLim);
    strTgt = clamp(deltaClamped / R.veh.maxSteer, -1, 1);
  }
  c.inCmd.str = strTgt;
  c.inCmd.rev = false;
}

// Throttle and brake: feed-forward downforce-aware braking and traction control.
export function pedals(R, c, vd, pace, rng) {
  const rawSat = c.frontSat || 0;
  const satAlpha = rawSat > (c.frontSatSmooth || 0) ? 0.75 : 0.25;
  c.frontSatSmooth = (c.frontSatSmooth || 0) + (rawSat - (c.frontSatSmooth || 0)) * satAlpha;
  if (c.brkOverT > 0) c.brkOverT = Math.max(0, c.brkOverT - 0.05);
  const vdEff = ((c._trafficBrakeReq || c._scEmergencyBrake) && c._vdHard > 0) ? Math.min(vd, c._vdHard) : vd;
  const vErr = vdEff - c.v;
  const vdDropRaw = Math.max(0, ((c.vdPrev ?? vdEff) - vdEff) / 0.05);
  c.vdPrev = vdEff;
  c.vdDropSmooth = (c.vdDropSmooth || 0) + (vdDropRaw - (c.vdDropSmooth || 0)) * 0.25;
  const vdHard = (c._vdHard > 0 && c._trafficCoast && !c._trafficBrakeReq) ? c._vdHard : vdEff;
  const speedRatio = c.v / Math.max(1.0, vdEff);
  const speedRatioHard = c.v / Math.max(1.0, vdHard);
  const inCorner = !!c._inCorner && c.pitState === 'none' && c.recState === 'NORMAL';
  const leavingTrack = (c._projEdgeDist ?? 1) < 0 && speedRatioHard > 1.02;
  const hardBrk = !!(c._brakeCurveReq || c._trafficBrakeReq || c.pitState !== 'none');
  const majorOverspeed = inCorner
    ? (c._trafficBrakeReq || leavingTrack || speedRatioHard > 1.18)
    : (c._trafficBrakeReq || speedRatioHard > 1.08 || (hardBrk && c.v > vdEff + 0.35));

  // Caution following: lift-and-coast deadband, brakes only for real hazards or large overspeed
  const scCoast = !!c._scFollowing && c.pitState === 'none' && c.recState === 'NORMAL';
  // Brief brake hysteresis: prevent 1-2 tick brake tapping on straights, release immediately mid-corner
  if (scCoast) {
    if (c.brkActive) {
      if (!c._brakeCurveReq && !c._scEmergencyBrake && !c._trafficBrakeReq && vErr > -0.7) c.brkActive = false;
    } else if (c._brakeCurveReq || c._scEmergencyBrake || c._trafficBrakeReq || vErr < -4.5) {
      c.brkActive = true;
      c.brkHoldT = 0.14;
    }
  } else if (c.brkActive) {
    if (inCorner) {
      if (!c._trafficBrakeReq && !leavingTrack && speedRatioHard <= 1.18) c.brkActive = false;
    } else if (c.v <= vdEff || (c.brkHoldT <= 0 && (speedRatioHard <= 1.015 || (!hardBrk && speedRatioHard <= 1.05)))) {
      c.brkActive = false;
    }
  } else if (majorOverspeed) {
    c.brkActive = true;
    c.brkHoldT = inCorner ? 0 : 0.055;
  }

  if (!c.brkActive) {
    c.inCmd.brk = 0;
    if (scCoast) {
      c.inCmd.thr = vErr < -0.25 ? 0 : vErr <= 0.35 ? clamp(0.18 + (vErr + 0.25) * 0.45, 0.08, 0.45) : clamp(0.45 + (vErr - 0.35) * 0.22, 0.45, 0.90);
    } else if (vErr > 0.55) {
      c.inCmd.thr = 1.0;
    } else if (vErr >= 0) {
      c.inCmd.thr = clamp(0.60 + (vErr / 0.55) * 0.40, 0.60, 1.0);
    } else {
      // Minor/mid-corner overspeed zone (no hard braking):
      // never apply brakes; coast or modulate throttle (0%-80%) to scrub speed naturally through tire scrub.
      const latUse = Math.abs(c.alphaF || 0) / Math.max(0.08, R.alphaPeak || 0.14);
      if (c._trafficCoast) {
        c.inCmd.thr = clamp(0.80 * (1 - (speedRatio - 1.0) / 0.08), 0, 0.80);
      } else if (latUse < 0.70 && (c.frontSatSmooth || 0) < 0.78 && (c.rearSat || 0) < 0.80 && speedRatio <= 1.03) {
        c.inCmd.thr = 1.0;
      } else {
        const gripHeadroom = clamp(1 - Math.max(0, latUse - 0.65) * 1.6, 0, 1);
        c.inCmd.thr = clamp((1.10 - speedRatio) / 0.10, 0, 0.80) * gripHeadroom;
      }
    }
    if (c._backLift) {
      const backCap = clamp(0.92 - clamp((c.back || 0) / 0.5, 0, 1) * 0.37, 0.55, 0.92);
      c.inCmd.thr = Math.min(c.inCmd.thr, backCap);
    }
  } else {
    c.inCmd.thr = 0;
    // Feed-forward downforce-aware progressive threshold braking around live front tire grip capacity
    const overspeed = Math.max(0.10, -vErr - 0.15);
    const rawDemand = clamp(overspeed / Math.max(0.9, R.k * 0.015), 0.10, 1);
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
    const brkCapStraight = clamp(maxFxF / Math.max(1, maxCmdFxF), 0.14, 1.0);
    const brkCapFF = clamp(availFxF / Math.max(1, maxCmdFxF), 0.14, 1.0);
    const tierPrec = clamp((R.tierDepth || 0) / 5, 0, 1);
    const drvPrec = clamp(((c.drv?.skill ?? .6) + (c.drv?.braking ?? .6) + (c.drv?.consistency ?? .6)) / 3, 0.2, 1);
    const prec = 0.45 * tierPrec + 0.55 * drvPrec;
    const brkVar = 1 + ((c.noise || 1) - 1) * 0.6 + ((c.drv?.braking ?? .6) - 0.6) * 0.10;
    const press = (c.mode === 'push' ? 0.14 : 0) + (c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING' ? 0.08 : 0);
    const overshoot = (1 - prec) * (0.28 + press * 1.4);
    const sat = c.frontSatSmooth;
    let peakBrk = rawDemand * brkVar * clamp(0.86 + prec * 0.09, 0.78, 0.94) * brkCapFF;
    if (press > 0 && rawDemand > 0.65 && (c.in.brk || 0) < 0.25 && c.brkOverT <= 0 && rng() < overshoot * 0.5) {
      c.brkOverT = 0.25;
      c.brkOverAmt = 0.08 + overshoot * 0.14;
    }
    if (c.brkOverT > 0) peakBrk = Math.min(1.0, peakBrk + c.brkOverAmt * brkCapFF * 1.35);
    let brkMod = 1.0;
    if (sat > 0.88) brkMod = Math.min(brkMod, clamp(1 - (sat - 0.88) * (2.0 + prec * 1.2), 0.45, 1.0));
    if (c.wheelLock?.[0] || c.wheelLock?.[1]) brkMod = Math.min(brkMod, 0.72);
    // Trail-brake release (avoid double-penalizing when availFxF already cut brkCapFF)
    const latUse = Math.abs(c.alphaF || 0) / Math.max(0.08, R.alphaPeak || 0.14);
    if (latUse > 0.50 && brkCapFF > brkCapStraight * 0.60) {
      brkMod = Math.min(brkMod, clamp(1 - (latUse - 0.50) * 0.78, 0.45, 1.0));
    }
    if ((c.rearSat || 0) > 0.92) brkMod = Math.min(brkMod, clamp(1 - ((c.rearSat || 0) - 0.92) * 2.5, 0.40, 1.0));
    if (Math.abs(c.beta || 0) > 0.12) brkMod = Math.min(brkMod, clamp(1 - (Math.abs(c.beta || 0) - 0.12) * 3.0, 0.35, 1.0));
    peakBrk *= brkMod;
    c.inCmd.brk = clamp(peakBrk, 0, 1);
    if (!scCoast && !c._trafficBrakeReq && c.inCmd.brk < 0.14 && vErr > -1.2) {
      c.inCmd.thr = clamp((0.14 - c.inCmd.brk) / 0.14, 0, 1) * (R.openWheel ? 0.10 : 0.22);
    }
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
  const boldArch = c.drv?.arch === 'Aggressive' || c.drv?.arch === 'Late Braker';
  const betaThreshRaw = boldArch ? 0.17 : (0.13 + clamp(modeAgg(c) - 0.55, 0, 0.45) * 0.04);
  const betaThresh = R.openWheel ? Math.min(0.145, betaThreshRaw) : betaThreshRaw;
  const betaGain = boldArch ? 2.2 : 2.8;
  if (c.inCmd.thr > 0 && c.v > vOver && Math.abs(c.beta || 0) > betaThresh) {
    c.inCmd.thr *= clamp(1 - (Math.abs(c.beta) - betaThresh) * betaGain, boldArch ? 0.30 : 0.25, 1);
  }
}

export function applyActuators(c, h) {
  if (c.pitState === 'box') {
    c.in.thr = 0; c.in.brk = 1; c.in.str = 0; c.in.rev = false;
    return;
  }
  const snap = c.drv?.inputSnap ?? 0;
  const strTau = c.recState === 'OUT_OF_CONTROL' ? 0.08 : 0.065 * (1 - 0.25 * snap);
  const maxStrRate = Math.abs(c.beta || 0) > 0.2 ? 6.0 : 4.2 * (1 + 0.28 * snap);
  const thrTau = 0.085 * (1 - 0.22 * snap);
  const thrRate = 5.5 * (1 + 0.25 * snap);
  const brkTau = 0.065 * (1 - 0.25 * snap);
  const brkRate = 7.5 * (1 + 0.25 * snap);
  const dStr = clamp((c.inCmd.str - c.in.str) * (1 - Math.exp(-h / strTau)), -maxStrRate * h, maxStrRate * h);
  c.in.str = clamp(c.in.str + dStr, -1, 1);
  const dThr = clamp((c.inCmd.thr - c.in.thr) * (1 - Math.exp(-h / thrTau)), -thrRate * h, thrRate * h);
  const dBrk = clamp((c.inCmd.brk - c.in.brk) * (1 - Math.exp(-h / brkTau)), -brkRate * h, brkRate * h);
  c.in.thr = clamp(c.in.thr + dThr, 0, 1);
  c.in.brk = clamp(c.in.brk + dBrk, 0, 1);
  c.in.rev = !!c.inCmd.rev;
}

export function steerControl(R, c) {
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
      const uEff = Math.pow(u, 0.78);
      const b = 0.5 - 0.5 * Math.cos(Math.PI * uEff);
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
export function recover(R, c, act, vd, rng, ev) {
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


// Unified spatial awareness: gaze lookahead, left/right mirrors, blind spots, and wall/kerb margins.
function perceive(R, c, act, lim) {
  const G = R.G;
  const cnNow = G.cn[c.segIdx];
  const skill = c.drv?.skill ?? 0.6;
  const agg = modeAgg(c);
  // Dynamic gaze: look further through fast corners and straights, tighter in hairpins
  const lookDist = clamp(c.v * (cnNow > 0.2 ? 0.135 : 0.11), 2.2, 12.5);
  // Wall clearance: skilled/aggressive drivers brush closer to walls and kerbs on the limit
  const wallMargin = clamp(0.24 + (1 - skill) * 0.24 - agg * 0.12, 0.12, 0.52);
  const wPos = G.wallPos ? G.wallPos[c.segIdx] : R.wall;
  const wNeg = G.wallNeg ? G.wallNeg[c.segIdx] : R.wall;
  const wallHi = Math.max(lim * 0.5, wPos - R.W * 0.5 - wallMargin);
  const wallLo = -Math.max(lim * 0.5, wNeg - R.W * 0.5 - wallMargin);

  let blindL = false, blindR = false, mirrorL = null, mirrorR = null;
  let blindLo = -Infinity, blindHi = Infinity, lapperSide = 0, mirrorThreat = false;
  const besideGap = R.L * (R.sc > 0 ? 1.05 : (c.intent === 'SIDE_BY_SIDE' ? 1.12 : 0.97));
  const sideMargin = carSideMargin(R, c);

  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    if (g >= -besideGap || g < -R.L * 5.0) continue;
    const dd = o.d - c.d;
    const dvBack = o.v - c.v;
    const ttcBack = dvBack > 0.4 ? (-g / dvBack) : 1e9;
    const inBlind = (-g < R.L * 2.2) || ttcBack < 1.05;
    if (o.p > c.p + 0.5 && -g < R.L * 4.5) {
      lapperSide = dd >= 0 ? 1 : -1;
    }
    if (dd < -R.W * 0.35) {
      if (!mirrorL || g > mirrorL.g) mirrorL = { o, g, ttc: ttcBack };
      if (inBlind && Math.abs(dd) < R.W * 2.6) {
        blindL = true;
        blindLo = Math.max(blindLo, o.d + sideMargin * 0.92);
      }
    } else if (dd > R.W * 0.35) {
      if (!mirrorR || g > mirrorR.g) mirrorR = { o, g, ttc: ttcBack };
      if (inBlind && Math.abs(dd) < R.W * 2.6) {
        blindR = true;
        blindHi = Math.min(blindHi, o.d - sideMargin * 0.92);
      }
    }
    if ((-g < R.L * 2.5 || ttcBack < 1.3) && o.p < c.p + 0.5) mirrorThreat = true;
  }

  const s = c.sense || (c.sense = {});
  s.lookDist = lookDist;
  s.wallLo = wallLo;
  s.wallHi = wallHi;
  s.blindL = blindL;
  s.blindR = blindR;
  s.blindLo = blindLo;
  s.blindHi = blindHi;
  s.mirrorL = mirrorL;
  s.mirrorR = mirrorR;
  s.lapperSide = lapperSide;
  s.mirrorThreat = mirrorThreat;
  s.splitAttn = false;
  return s;
}

export function think(R, c, act, rng, lim) {
  const G = R.G;
  const sense = perceive(R, c, act, lim);
  const baseLine = lineAt(G, c.s);
  const cnNow = G.cn[c.segIdx];
  const limping = (c.puncture || 0) > 0 || (c.latGripPen || 0) > 0.22 || Math.max(c.frontAeroLoss || 0, c.rearAeroLoss || 0) > 0.35;
  const cornerShape = c.drv?.cornerShape ?? 0;
  const kerbWeight = (R.sc <= 0 && !R.oval && !limping) ? clamp(0.72 + 0.28 * modeAgg(c) + cornerShape * 0.14, 0.35, 1.0) : 0;
  const smoothLine = kerbWeight > 0 ? corridorAt(R, c.s, kerbWeight) : baseLine;
  const adaptBias = (R.sc <= 0 && c.adaptD) ? adaptValAt(c.adaptD, G, c.s) : 0;
  const segLo = R.corridorLo ? R.corridorLo[c.segIdx] : -lim;
  const segHi = R.corridorHi ? R.corridorHi[c.segIdx] : lim;
  const tac = tacticalBounds(R, c.s, lim);
  const turnDir = R.corridorSignedK ? Math.sign(R.corridorSignedK[c.segIdx]) : 0;
  const shapeActive = R.sc <= 0 && !R.oval && R.kSlope && c.intent !== 'SIDE_BY_SIDE' && c.intent !== 'AVOIDING';
  const shapeOffset = shapeActive ? (-cornerShape * R.kSlope[c.segIdx] * turnDir * G.hw * 0.14) : 0;
  let wantD = R.sc > 0
    ? baseLine
    : clamp(
        smoothLine + adaptBias + shapeOffset + c.drv.lineBias * G.hw * (cnNow > 0.2 ? 0.12 : 0.03) + c.wanderD * (cnNow > 0.2 ? 0.22 : 0.04),
        segLo,
        segHi
      );
  if (R.sc <= 0 && cnNow < 0.15) {
    wantD = clamp(wantD, -lim * 0.90, lim * 0.90);
    const spAhead = querySpill(R, c.s + R.L * 3, wantD);
    if (spAhead && spAhead.density > 0.25) {
      wantD += (baseLine - wantD) * 0.5;
    }
  }
  let A = null, ag = 1e9, lapper = false, haz = null, hg = 1e9; c.threat = false;
  const aSafe = safeBrakeA(R), buf = followBuf(R, c);
  const passScan = c.p < 0.35 ? Math.max(18, R.L * 6) : Math.max(25, R.L * 6, c.v * 2.2);
  const passing = c.intent === 'PEEKING' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'SWITCHBACK';
  const spinScan = Math.max(R.L * 5.5, c.v * 1.15);
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    const latWin = (g < R.L * 6 || passing) ? R.W * 2.2 : R.W * 1.35;
    if (g > 0 && g < passScan && g < ag && Math.abs(o.d - c.d) < latWin) { A = o; ag = g; }
    if (g > 0 && g < spinScan && g < hg && (o.spinT > 0 || o.recState === 'OUT_OF_CONTROL' || o.recState === 'RECOVERING' || o.v < 6)) { haz = o; hg = g; }
    if (g < 0 && g > -R.L * 4) { if (o.p > c.p + .5) lapper = true; if (-g < R.L * 2.5 && o.p < c.p + .5) c.threat = true; }
  }
  const wreckScan = Math.max(R.L * 8, c.v * 1.5);
  for (const o of R.cars) {
    if (!wreckOnTrack(R, o)) continue;
    const g = sGapOf(G, o, c);
    if (g > 0 && g < wreckScan && g < hg) { haz = o; hg = g; }
  }
  c.ahead = A; c.aheadGap = ag;
  if (sense.mirrorThreat) c.threat = true;
  sense.splitAttn = !!(A && (sense.blindL || sense.blindR || sense.mirrorThreat));
  const agg = modeAgg(c);
  const pat = c.drv?.patience ?? .6;
  let apex = 0, best = .2, apexDist = R.L * 5;
  for (let k = 1; k <= 9; k++) { const s = c.s + R.L * k, j = idx(G, s); if (G.cn[j] > best) { best = G.cn[j]; apex = lineAt(G, s); apexDist = R.L * k; } }
  if (!c.threat || best <= .15) c.defMoved = false;

  // Sudden-event reaction buffer (120-250ms scaled by skill, +lag when attention is split)
  const sudden = haz || (A && (A.lockT > 0 || A.intent === 'DEFENDING'));
  if (sudden && c.intent !== 'AVOIDING' && c.reactT <= 0) {
    const splitLag = sense.splitAttn ? (0.09 - 0.05 * (c.drv?.skill ?? .6)) : 0;
    c.reactT = 0.25 - 0.13 * (c.drv?.skill ?? .6) + splitLag;
  }

  // Check lateral overlap (SIDE_BY_SIDE) + 2D time-to-collision (TTC) avoidance + wall/blind-spot bounds
  let lo = Math.max(sense.wallLo, segLo);
  let hi = Math.min(sense.wallHi, segHi);
  if (sense.blindL) { const bLo = Math.max(lo, Math.min(c.d, sense.blindLo)); if (bLo <= hi) lo = bLo; }
  if (sense.blindR) { const bHi = Math.min(hi, Math.max(c.d, sense.blindHi)); if (bHi >= lo) hi = bHi; }
  let beside = false, besideOpp = null;
  let sbsLo = -Infinity, sbsHi = Infinity;
  const sideMargin = carSideMargin(R, c);
  const angC = G.ang[c.segIdx];
  const txC = Math.cos(angC), tyC = Math.sin(angC), nxC = -tyC, nyC = txC;
  const vsC = c.vx * txC + c.vy * tyC, vdC = c.vx * nxC + c.vy * nyC;
  const besideGap = R.L * (R.sc > 0 ? 1.05 : (c.intent === 'SIDE_BY_SIDE' ? 1.15 : 1.02));
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    if (Math.abs(g) < besideGap) {
      beside = true;
      if (!besideOpp || Math.abs(o.d - c.d) < Math.abs(besideOpp.d - c.d)) besideOpp = o;
      if (o.d >= c.d) {
        hi = Math.min(hi, o.d - sideMargin);
        sbsHi = Math.min(sbsHi, o.d - sideMargin * 1.06);
      } else {
        lo = Math.max(lo, o.d + sideMargin);
        sbsLo = Math.max(sbsLo, o.d + sideMargin * 1.06);
      }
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
      const vsO = (o.vx || 0) * txC + (o.vy || 0) * tyC;
      const latVO = (o.vx || 0) * nxC + (o.vy || 0) * nyC;
      const ttcW = g > 0 ? Math.min(g / Math.max(1, vsC - vsO), 0.6) : 0;
      const predD = clamp(o.d + latVO * ttcW, -G.hw, G.hw);
      beside = true;
      if (predD >= c.d) hi = Math.min(hi, predD - sideMargin); else lo = Math.max(lo, predD + sideMargin);
    }
  }
  // Hairpins: nobody can run further inside than full lock allows, so a car caught there tucks in behind.
  const inLim = R.inMax[idx(G, c.s + R.L * 2)];
  if (inLim > 0) hi = Math.min(hi, inLim); else if (inLim < 0) lo = Math.max(lo, inLim);

  const dv = A ? Math.max(0, c.v - A.v) : 0;
  const ttcA = A && dv > 0.2 ? Math.max(0, ag - R.L) / dv : 1e9;
  const stopDist = dv > 0 ? (dv * dv) / (2 * maxFollowDecel(R)) + dv * 0.20 : 0;
  const owPullPad = R.openWheel ? clamp((c.v - 45) / 40, 0, 1) * (R.L * 1.4 + dv * 0.35) : 0;
  const pullOutGap = Math.max(R.L * 2.8, stopDist + buf + dv * 1.6 + R.L * 1.5 + owPullPad);
  const closing = !!A && (c.v > A.v + 0.30 || c.vFree > A.v * 1.003);
  const laneBlocked = !A && (passing || c.intent === 'DRAFTING');
  const prevCn = G.cn[(c.segIdx - 2 + G.N) % G.N] || 0;
  const inCornerOrExit = cnNow > 0.14 || prevCn > 0.18 || best > 0.22;

  let inLocalYellow = false;
  if (R.localYellows && R.localYellows.length && c.pitState === 'none') {
    for (let yi = 0; yi < R.localYellows.length; yi++) {
      const yz = R.localYellows[yi];
      let ds = yz.s - c.s;
      if (ds < -G.L * 0.5) ds += G.L;
      else if (ds > G.L * 0.5) ds -= G.L;
      if (ds > -yz.r * 0.5 && ds < yz.r) { inLocalYellow = true; break; }
    }
  }

  // Skill-scaled avoidance of visible settled/slow track debris ahead
  let debHaz = null, debGap = 1e9, debHeavy = false;
  if (R.debris && R.debris.length && c.pitState === 'none') {
    const skill = c.drv?.skill ?? 0.6;
    const debScan = clamp(R.L * 5 + c.v * (0.55 + 0.55 * skill), R.L * 6, R.L * 18);
    let bestPrio = -1;
    for (let di = 0; di < R.debris.length; di++) {
      const deb = R.debris[di];
      if (!deb.settled && Math.hypot(deb.vx || 0, deb.vy || 0) >= 6) continue;
      if (Math.abs(deb.d) > G.hw + 1.0) continue;
      let g = deb.s - c.s;
      if (g < -G.L * 0.5) g += G.L;
      else if (g > G.L * 0.5) g -= G.L;
      if (g <= 0 || g >= debScan) continue;
      const isHeavy = deb.debrisClass === 'heavy';
      const clr = R.W * 0.5 + (deb.radius || 0.4) + (isHeavy ? 0.55 : 0.25) * (0.7 + 0.6 * skill);
      if (Math.abs(wantD - deb.d) >= clr && Math.abs(c.d - deb.d) >= clr) continue;
      const prio = (isHeavy ? 2 : 1) * 1000 - g;
      if (prio > bestPrio) {
        bestPrio = prio;
        debHaz = deb;
        debGap = g;
        debHeavy = isHeavy;
      }
    }
    if (debHaz) {
      const clr = R.W * 0.5 + (debHaz.radius || 0.4) + (debHeavy ? 0.55 : 0.25) * (0.7 + 0.6 * skill);
      const leftD = Math.max(lo, debHaz.d - clr);
      const rightD = Math.min(hi, debHaz.d + clr);
      const leftSpace = debHaz.d - lo;
      const rightSpace = hi - debHaz.d;
      const targetSideD = leftSpace >= rightSpace ? leftD : rightD;
      const avoidWeight = debHeavy ? (0.65 + 0.35 * skill) : (0.35 + 0.55 * skill);
      wantD = wantD + (targetSideD - wantD) * avoidWeight;
      if (debHeavy && debGap < R.L * 4.5 && c.reactT <= 0) {
        c.intent = 'AVOIDING';
        c.intentT = 0.22;
      }
    }
  }

  const curbMargin = R.street ? 0.15 : 0.25;
  const tarmacLim = R.oval ? lim : Math.max(0.5, G.hw - R.W * 0.5 - curbMargin);
  const insideSign = Math.sign(apex || baseLine || 1);
  const insideTarmacGap = A ? (insideSign > 0 ? (tarmacLim - A.d) : (A.d + tarmacLim)) : Infinity;
  const skArr = R.corridorSignedK || G.signedK;
  const vortexWin = Math.max(R.L * 6, c.v * 1.35);
  let vortexK = 0, vortexCn = 0;
  if (!R.oval && skArr) {
    for (let si = 1; si <= 6; si++) {
      const j = idx(G, c.s + (vortexWin * si) / 6);
      const sk = skArr[j] || 0;
      if (Math.abs(sk) > Math.abs(vortexK)) vortexK = sk;
      if (G.cn[j] > vortexCn) vortexCn = G.cn[j];
    }
  }
  const vortexTurnSign = (vortexCn > 0.22 || Math.abs(vortexK) > 0.006) ? Math.sign(vortexK) : 0;
  const vortexCorner = !R.oval && vortexTurnSign !== 0 && vortexTurnSign === insideSign;
  const tarmacWidth = R.oval ? lim * 2 : G.hw * 2;
  const twoWideFits = tarmacWidth >= 2 * R.W + sideMargin;
  const leadOffLineOrSlow = !!A && (
    (insideTarmacGap >= R.W * 1.45 && (A.d * insideSign < 0 || Math.abs(A.d - apex) > R.W * 0.85))
    || dv > 2.2 || A.v < c.v * 0.94 || A.lockT > 0 || A.errT > 0
  );
  const vortexBlocked = vortexCorner && ag > R.L * 0.55 && !(leadOffLineOrSlow && twoWideFits);
  const straightBraking = (c.in.brk || 0) > 0.22 && Math.abs(c.alphaF || 0) < 0.55 * (R.alphaPeak || 0.14);
  const highLatLoad = Math.abs(c.beta || 0) > 0.14
    || Math.abs(c.omega || 0) > 1.6
    || Math.abs(c.alphaF || 0) > 1.05 * (R.alphaPeak || 0.14);
  const brakingHold = (c.in.brk || 0) > 0.22 && !straightBraking && !highLatLoad && (c.passSideT > 0 || passing || c.intent === 'DRAFTING');
  const latVA = A ? ((A.vx || 0) * nxC + (A.vy || 0) * nyC) : 0;
  const doorClosing = A && (insideTarmacGap < R.W * 1.15 || (insideTarmacGap < R.W * 1.25 && (latVA * insideSign > 0.35 || dv > 4.0)));
  if (haz && c.reactT <= 0) {
    const vsH = (haz.vx || 0) * txC + (haz.vy || 0) * tyC;
    const latVH = (haz.vx || 0) * nxC + (haz.vy || 0) * nyC;
    const ttcH = Math.min(Math.max(0, hg - R.L) / Math.max(2, vsC - vsH), 0.6);
    const hazD = clamp(haz.d + latVH * ttcH, -lim, lim);
    const leftClr = Math.abs(-lim - hazD), rightClr = Math.abs(lim - hazD);
    wantD = rightClr >= leftClr ? Math.min(lim, hazD + R.W * 1.8) : Math.max(-lim, hazD - R.W * 1.8);
    c.intent = 'AVOIDING';
    c.intentT = 0.22;
  } else if (beside) {
    const oppSpace = besideOpp ? (c.d >= besideOpp.d ? (tac.hi - besideOpp.d) : (besideOpp.d - tac.lo)) : Infinity;
    if (R.sc <= 0 && besideOpp && gapOf(R, besideOpp, c) > R.L * 0.25 && oppSpace < R.W * 1.15) {
      // Tuck-in abort: lift to drop behind while preserving lateral clearance until clear
      c.intent = 'DRAFTING';
      c.passSide = 0; c.passSideT = 0;
      c.back = Math.max(c.back, 0.22);
      if (sbsLo <= sbsHi) wantD = clamp(wantD, Math.max(lo, sbsLo), Math.min(hi, sbsHi));
      else wantD = clamp(c.d, lo, hi);
    } else {
      c.intent = 'SIDE_BY_SIDE';
      c.intentT = 0.28;
      // Constrain target lateral offset to this car's own lane so neither car cuts across into the other
      if (sbsLo <= sbsHi) wantD = clamp(wantD, Math.max(lo, sbsLo), Math.min(hi, sbsHi));
      else wantD = clamp(c.d, lo, hi);
    }
  } else if (lapper && R.sc <= 0) {
    const yieldSign = sense.lapperSide ? -sense.lapperSide : (baseLine > 0 ? -1 : 1);
    wantD = yieldSign * lim * .9; // blue flag: yield away from the approaching lapper
    c.intent = 'CLEAN_AIR';
  } else if (R.sc > 0 || inLocalYellow) {
    c.intent = 'CLEAN_AIR'; // no overtaking under the safety car or local yellow
    if (R.sc > 0) { c.diveT = 0; c.passSide = 0; c.passSideT = 0; }
    if (R.sc > 0 && c.pitState === 'none') {
      // Human caution habits: offset sightline, plus tyre/brake warming weaves on clear straights
      const stagger = (c.scSightSide || 1) * R.W * (c.scSightAmp || 0.30) * (1 - clamp(cnNow * 1.4, 0, 0.7));
      let weave = 0;
      const phaseSc = R.scPhase;
      if (c.v > 10 && !beside && !haz && !R.scInCalled && phaseSc !== 'DEPLOYING' && phaseSc !== 'CATCHING_LEADER' && phaseSc !== 'RETURNING_TO_PITS') {
        let farCn = best;
        for (let k = 10; k <= 22; k += 4) farCn = Math.max(farCn, G.cn[idx(G, c.s + R.L * k)]);
        const straightF = clamp(1 - farCn / 0.14, 0, 1) * clamp(1 - cnNow / 0.08, 0, 1);
        const scOn = R.scCar && !R.scCar.standby ? R.scCar : null;
        const qG = c === R.scLead ? (scOn ? sGapOf(G, scOn, c) : 99) : (c.scAhead ? gapOf(R, c.scAhead, c) : 99);
        const truckNear = R.trucks.some(tr => Math.abs(sGapOf(G, tr, c)) < R.L * 14 && Math.abs(tr.d) < G.hw + R.W);
        const hazZoneNear = !!(R.hazardZones && R.hazardZones.some(hz => {
          let ds = hz.s - c.s;
          if (ds < -G.L * 0.5) ds += G.L;
          else if (ds > G.L * 0.5) ds -= G.L;
          return ds > -((hz.lenHalf || 8) + R.L * 3) && ds < Math.max(120, R.L * 14);
        }));
        if (straightF > 0 && qG > R.L * 1.9 && !truckNear && !hazZoneNear) {
          weave = straightF * Math.sin(R.t * Math.PI * 2 * (c.scWeaveFreq || 0.55) + (c.scWeavePhase || 0)) * R.W * (0.40 + 0.85 * agg);
        }
      }
      wantD = clamp(baseLine + stagger + weave, -lim * 0.85, lim * 0.85);
    }
  } else if (c.intent === 'ATTACK_INSIDE' && A && ((ag > R.L * 0.45 && doorClosing) || (vortexBlocked && insideTarmacGap < R.W * 1.30))) {
    // Early "door closing" / vortex-of-danger abort: runs even during brakingHold before overlap is established
    c.diveT = 0;
    c.intentT = 0;
    c.passSide = 0; c.passSideT = 0;
    const alt = pickPassLane(R, c, act, A, ag, lim, -apex, wantD);
    if (alt && Math.sign(alt.d) !== insideSign) {
      c.intent = 'SWITCHBACK';
      wantD = alt.d;
      c.passSide = alt.side;
      c.passSideT = 0.8 + rng() * 0.45;
    } else {
      c.intent = 'DRAFTING';
      c.back = Math.max(c.back, 0.30);
      wantD = clamp(A.d + clamp(c.wanderD * 0.4, -R.W * 0.4, R.W * 0.4), -tarmacLim, tarmacLim);
    }
  } else if (!brakingHold && (c.intentT <= 0 || laneBlocked || (c.p >= 0.35 && (c.intent === 'CLEAN_AIR' || c.intent === 'DRAFTING') && closing && (ag <= pullOutGap || ttcA <= 2.2)))) {
    c.intentT = 0.85 + rng() * 0.55;
    if (A && ag < passScan) {
      const defWide = A.intent === 'DEFENDING' || A.defT > 0 || (best > .25 && Math.abs(A.d - apex) > R.W * 0.9);
      const fasterInBend = inCornerOrExit && ag < R.L * 4.2 && (c.vFree > A.v * 1.012 || c.v > A.v + 0.35);
      if ((defWide && best > .22 && ag < R.L * 3.0) || fasterInBend) {
        const alt = pickPassLane(R, c, act, A, ag, lim, apex, wantD);
        if (alt) {
          c.intent = 'SWITCHBACK';
          wantD = alt.d;
          if (c.passSide !== alt.side || c.passSideT <= 0) {
            c.passSide = alt.side;
            c.passSideT = 0.9 + rng() * 0.55;
          }
        } else {
          c.intent = 'DRAFTING';
          wantD = A.d + clamp(c.wanderD * 0.5, -R.W * 0.5, R.W * 0.5);
        }
      } else if ((c.p >= 0.35 && closing && (ag <= pullOutGap || ttcA <= 2.2)) || ag < R.L * 2.0) {
        // Evaluate open passing lanes BEFORE clamping speed; hold committed lane with hysteresis timer
        const pass = pickPassLane(R, c, act, A, ag, lim, apex, wantD);
        if (pass) {
          wantD = pass.d;
          if (c.passSide !== pass.side || c.passSideT <= 0) {
            c.passSide = pass.side;
            c.passSideT = 0.9 + rng() * 0.6;
          }
          const nextIntent = best <= .22 ? 'PEEKING' : (Math.sign(wantD) === insideSign ? 'ATTACK_INSIDE' : 'ATTACK_OUTSIDE');
          if (nextIntent === 'ATTACK_INSIDE') {
            const dsAtEntry = ag - Math.max(0, dv) * (apexDist / Math.max(c.v, 8));
            const cleanInside = !vortexBlocked && dsAtEntry <= R.L * 0.85 && insideTarmacGap >= R.W * 1.2;
            const boldArch = c.drv?.arch === 'Late Braker' || c.drv?.arch === 'Aggressive' || c.drv?.arch === 'Rookie';
            const lungeRisk = clamp(agg * 0.55 + (1 - pat) * 0.30 + (boldArch ? 0.20 : 0) - 0.35, 0, 0.85);
            const borderlineInside = !vortexBlocked && dsAtEntry <= R.L * 1.65 && insideTarmacGap >= R.W * 1.15 && rng() < lungeRisk;
            if (cleanInside || borderlineInside) {
              c.intent = 'ATTACK_INSIDE';
              wantD = clamp(wantD, -tarmacLim, tarmacLim);
            } else {
              const alt = pickPassLane(R, c, act, A, ag, lim, -apex, wantD);
              if (alt && best > .22 && Math.sign(alt.d) !== insideSign) {
                c.intent = 'SWITCHBACK';
                wantD = alt.d;
                c.passSide = alt.side;
                c.passSideT = 0.8 + rng() * 0.45;
              } else {
                c.intent = best <= .28 ? 'PEEKING' : 'DRAFTING';
                wantD = clamp(A.d + clamp(c.wanderD * 0.4, -R.W * 0.4, R.W * 0.4), tac.lo, tac.hi);
              }
            }
          } else if (!straightBraking || nextIntent === 'PEEKING') {
            c.intent = nextIntent;
          }
        } else {
          c.intent = 'DRAFTING';
          wantD = A.d + clamp(c.wanderD * 0.5, -R.W * 0.5, R.W * 0.5);
        }
        if (!R.oval && c.diveCool <= 0 && best > .32 && ag < R.L * 2.2 && G.cn[idx(G, c.s + R.L * 3)] > .25 && c.mode !== 'conserve' && c.diveT <= 0) {
          const diveChance = (agg * .50 + (c.drv?.skill ?? .6) * .15 + (c.drv.arch === 'Late Braker' ? .22 : 0) - pat * .20) * (1 - c.wear * .5);
          if (pass && rng() < diveChance) { c.diveT = 1.1; c.diveCool = 15 / R.rateScale; }
        }
      } else if (ag < Math.max(R.L + 22, R.L * 5.5) && best <= 0.18 && cnNow < 0.12) {
        // Intentionally tuck into lead car's slipstream on straights to build closing speed
        c.intent = 'DRAFTING';
        wantD = clamp(A.d + clamp(c.wanderD * 0.25, -R.W * 0.25, R.W * 0.25), -lim, lim);
      } else if (ag < R.L * 4.5 && best <= 0.20 && cnNow < 0.14) {
        c.intent = 'DRAFTING';
        wantD = A.d + clamp(c.wanderD * 0.55, -R.W * 0.6, R.W * 0.6);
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
        wantD = clamp(c.defSide * lim * .72, tac.lo, tac.hi);
        c.intent = 'DEFENDING';
      } else {
        c.intent = 'CLEAN_AIR';
      }
    } else {
      c.intent = 'CLEAN_AIR';
    }
  } else if (c.intent === 'DEFENDING' && c.defT > 0) {
    wantD = clamp(c.defSide * lim * .72, tac.lo, tac.hi);
  } else if (c.intent === 'DRAFTING' && A) {
    if (cnNow > 0.16) {
      // Follow the racing line through corners instead of tracking a lead car's lateral offset off-line
      c.intent = 'CLEAN_AIR';
    } else {
      wantD = best > 0.22 && ag < R.L * 3.5
        ? clamp(A.d + c.peekSide * R.W * 0.65, -lim, lim)
        : clamp(A.d + clamp(c.wanderD * 0.30, -R.W * 0.3, R.W * 0.3), -lim, lim);
    }
  } else if ((c.intent === 'PEEKING' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'SWITCHBACK') && A) {
    const pass = pickPassLane(R, c, act, A, ag, lim, apex, wantD);
    const passSpace = c.passSide > 0 ? (tac.hi - A.d) : c.passSide < 0 ? (A.d - tac.lo) : Infinity;
    const insideSqueezed = c.intent === 'ATTACK_INSIDE' && (insideTarmacGap < R.W * 1.15 || (vortexBlocked && insideTarmacGap < R.W * 1.30));
    if (pass && passSpace >= R.W * 1.15 && !insideSqueezed) {
      wantD = c.intent === 'ATTACK_INSIDE' ? clamp(pass.d, -tarmacLim, tarmacLim) : pass.d;
      if (c.passSide !== pass.side || c.passSideT <= 0) {
        c.passSide = pass.side;
        c.passSideT = 0.9 + rng() * 0.6;
      }
    } else {
      c.intent = 'DRAFTING';
      c.intentT = 0;
      c.diveT = 0;
      c.passSide = 0; c.passSideT = 0;
      if (passSpace < R.W * 1.15 || insideSqueezed) c.back = Math.max(c.back, 0.28);
      wantD = clamp(A.d + clamp(c.wanderD * 0.5, -R.W * 0.5, R.W * 0.5), -tarmacLim, tarmacLim);
    }
  }

  // Give recovery trucks, recovery hazard zones, and working marshals an early, wide berth
  if (c.pitState === 'none') {
    if (R.hazardZones && R.hazardZones.length) {
      for (let hiIdx = 0; hiIdx < R.hazardZones.length; hiIdx++) {
        const hz = R.hazardZones[hiIdx];
        let g = hz.s - c.s;
        if (g < -G.L * 0.5) g += G.L;
        else if (g > G.L * 0.5) g -= G.L;
        const aheadScan = Math.max(120, c.v * 4.5 + (hz.counterFlow ? 30 : 0));
        const behindScan = (hz.lenHalf || 8) + R.L * 2.5;
        if (g < -behindScan || g > aheadScan) continue;
        // Clamp safe corridor inside sense.wallLo..sense.wallHi for narrow tracks
        const safeLo = clamp(hz.safeLo, sense.wallLo, sense.wallHi);
        const safeHi = clamp(hz.safeHi, sense.wallLo, sense.wallHi);
        const targetCorr = clamp(wantD, Math.min(safeLo, safeHi), Math.max(safeLo, safeHi));
        const nearDist = (hz.lenHalf || 8) + Math.max(25, c.v * 1.4);
        const uShift = g <= nearDist ? 1 : clamp(1 - (g - nearDist) / Math.max(1, aheadScan - nearDist), 0, 1);
        wantD = wantD + (targetCorr - wantD) * uShift;
        // Tighten lo/hi bounds around [dMin, dMax] so cars cannot dart into the recovery lane
        const clampDist = (hz.lenHalf || 8) + Math.max(30, c.v * 1.8);
        if (g > -behindScan && g < clampDist) {
          if (hz.safeSide > 0) {
            const newLo = clamp(hz.dMax + R.W * 0.85, sense.wallLo, sense.wallHi);
            if (newLo <= hi) lo = Math.max(lo, newLo);
          } else {
            const newHi = clamp(hz.dMin - R.W * 0.85, sense.wallLo, sense.wallHi);
            if (newHi >= lo) hi = Math.min(hi, newHi);
          }
        }
      }
    }
    const give = (o, clr, behind, ahead) => {
      if (Math.abs(o.d) > G.hw + R.W * 1.5) return;
      const g = sGapOf(G, o, c);
      if (g < -behind || g > ahead) return;
      const away = (hi - o.d) >= (o.d - lo) ? 1 : -1;
      if (away > 0) { wantD = Math.max(wantD, o.d + clr); if (Math.abs(g) < R.L * 2.2) lo = Math.max(lo, o.d + clr * 0.9); }
      else { wantD = Math.min(wantD, o.d - clr); if (Math.abs(g) < R.L * 2.2) hi = Math.min(hi, o.d - clr * 0.9); }
    };
    for (let ti = 0; ti < R.trucks.length; ti++) give(R.trucks[ti], R.W * 2.1, R.L * 2, Math.max(R.L * 10, c.v * 2.2));
    if (R.marshalPosts && R.marshalPosts.length) {
      for (const p of R.marshalPosts) for (const m of p.marshals) {
        if (m.state === 'jog_out' || m.state === 'pulling' || m.state === 'jog_back') give(m, R.W * 2.2, R.L * 2, Math.max(R.L * 8, c.v * 2.0));
      }
    }
  }
  if (c.pitReq && c.pitState === 'none') {
    const sRel = sRelOf(G, c.s);
    const approachWin = Math.max(160, c.v * 3.5);
    if (sRel >= G.pit.entryStartS - approachWin && sRel < G.pit.entryStartS) {
      wantD = G.pit.side * G.hw * (R.oval ? 0.90 : 0.72);
    }
  }
  if (!R.oval && R.sc <= 0 && c.pitState === 'none' && !haz && c.intent !== 'AVOIDING' && (!R.street || c.intent === 'ATTACK_INSIDE')) {
    const squeezedPos = lo > tarmacLim;
    const squeezedNeg = hi < -tarmacLim;
    if (lo <= hi && (squeezedPos || squeezedNeg)) {
      const yieldingBehind = c.intent === 'ATTACK_INSIDE'
        || (A && ag > R.L * 0.25)
        || (besideOpp && gapOf(R, besideOpp, c) > R.L * 0.25);
      if (c.intent === 'ATTACK_INSIDE') {
        c.intent = 'DRAFTING';
        c.intentT = 0;
        c.diveT = 0;
        c.passSide = 0; c.passSideT = 0;
      }
      if (yieldingBehind) {
        c.back = Math.max(c.back, 0.42);
        const lead = A || besideOpp;
        const safeD = beside
          ? clamp(c.d, -tarmacLim, tarmacLim)
          : clamp(lead ? lead.d : wantD, -tarmacLim, tarmacLim);
        c._extTgt = false;
        c.laneOffTgt = safeD - baseLine;
        return;
      }
      if (squeezedPos) lo = Math.min(lo, tarmacLim);
      if (squeezedNeg) hi = Math.max(hi, -tarmacLim);
      wantD = clamp(wantD, -tarmacLim, tarmacLim);
    } else if (c.intent === 'ATTACK_INSIDE') {
      wantD = clamp(wantD, -tarmacLim, tarmacLim);
    }
  }
  c._extTgt = false;
  if (lo > hi) { c.laneOffTgt = c.d - baseLine; c.back = .5; return; }
  c.laneOffTgt = Math.max(lo, Math.min(hi, wantD)) - baseLine;
}

// Impulse car-car collision resolution with 2-point clipped manifolds and 6-iteration sequential impulses.
