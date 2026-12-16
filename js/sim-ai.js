// AI driver: tactical racing line, overtaking/defence, speed planning, steering, pedals, and spin recovery.
import { lineAt, idx, pose, project, pitOffsetAt } from './geometry.js';
import { maxCornerSpeedTrig } from './physics.js';
import { clamp, wrapA, gauss, gapOf, sGapOf, onTrack, wreckOnTrack, sRelOf, refLineAt, refLineD1At, clampInside, retire, pitTargetD } from './sim-control.js';

import { sampleRoadGrip } from './track-evolution.js';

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
  if (!c.adaptV || !c.adaptD || c.pitState !== 'none' || c.recState !== 'NORMAL' || R.sc > 0 || R.vsc > 0 || c.v < 8) {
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
function tacticalBounds(R, s, lim, packPull = 0) {
  const G = R.G;
  const baseCap = R.oval ? lim - R.W * 0.35 : R.street ? lim - R.W * 0.16 : Math.max(R.W * 0.5, G.hw - R.W * 0.5 - 0.22 - packPull);
  let lo = -baseCap, hi = baseCap;
  for (const ds of [0, 15, 30]) {
    const j = idx(G, s + ds);
    const cHi = R.corridorHi ? Math.min(R.corridorHi[j], baseCap) : baseCap;
    const cLo = R.corridorLo ? Math.max(R.corridorLo[j], -baseCap) : -baseCap;
    if (cHi < hi) hi = cHi;
    if (cLo > lo) lo = cLo;
  }
  return { lo, hi };
}
function carLatHalfW(R, o) {
  const G = R.G;
  const seg = o.segIdx != null ? o.segIdx : idx(G, o.s || 0);
  const relYaw = wrapA((o.theta || 0) - (G.ang[seg] || 0));
  return 0.5 * (Math.abs(Math.sin(relYaw)) * R.L + Math.abs(Math.cos(relYaw)) * R.W);
}

function isEarlySpinHazard(R, o, c) {
  if (o.spinT > 0 || o.recState === 'OUT_OF_CONTROL' || o.recState === 'RECOVERING') return true;
  if (o.v < 6 && (!c || c.v > 8)) return true;
  if ((Math.abs(o.beta || 0) > 0.30 || Math.abs(o.omega || 0) > 2.2) && o.v > 8) return true;
  const G = R.G;
  const seg = o.segIdx != null ? o.segIdx : idx(G, o.s || 0);
  const relYaw = Math.abs(wrapA((o.theta || 0) - (G.ang[seg] || 0)));
  if (relYaw > 0.55 && o.v > 2) return true;
  if (c && c.v > 18 && (c.v - o.v) > Math.max(16, c.v * 0.38)) {
    const oBrakingZone = o._brakeCurveReq || (G.cn[seg] || 0) > 0.35;
    if (!oBrakingZone || o.puncture > 0 || o.v < 12) return true;
  }
  return false;
}

function pickPassLane(R, c, act, A, ag, lim, apex, idealD, lo = -Infinity, hi = Infinity) {
  const { lo: tacLo, hi: tacHi } = tacticalBounds(R, c.s, lim, c._packEdgePull || 0);
  const passGap = R.carKind === 'kart' ? R.W * 1.36 : R.W * 1.45;
  const goal = apex ? clamp(Math.sign(apex) * Math.min(Math.abs(tacLo), Math.abs(tacHi)) * 0.85, tacLo, tacHi) : clamp(idealD, tacLo, tacHi);
  let bestD = null, bestSide = 0, bestScore = Infinity;
  for (const side of [1, -1]) {
    const raw = A.d + side * passGap;
    if (raw > tacHi || raw < tacLo) continue; // reject grass-side pass completely
    const outer = side > 0
      ? Math.max(raw, Math.min(tacHi, Math.max(c.d, idealD)))
      : Math.min(raw, Math.max(tacLo, Math.min(c.d, idealD)));
    const chosen = laneClear(R, c, act, outer, -R.L * 1.1, ag + R.L * 2.5, A) ? outer : raw;
    const cand = clamp(chosen, lo, hi);
    if (lo > hi || (cand - A.d) * side < passGap - .001 || cand > tacHi || cand < tacLo) continue;
    if (!laneClear(R, c, act, cand, -R.L * 1.1, ag + R.L * 2.5, A)) continue;
    let score = Math.abs(cand - goal) * 0.65 + Math.abs(cand - c.d) * 0.55;
    if (c.passSideT > 0 && side === c.passSide) score -= R.W * 1.15;
    if (score < bestScore) { bestScore = score; bestD = cand; bestSide = side; }
  }
  return bestD !== null ? { d: bestD, side: bestSide } : null;
}


// Reusable zero-allocation scratch pool for AI traffic hazard scanning in applyTrafficBraking.
const _blockers = [];
const _truckProxies = [];
function nextBlocker(n) {
  let b = _blockers[n];
  if (!b) _blockers[n] = b = { o: null, g: 0, latW: 0, oHalfW: 0, isHaz: false, dynSideClear: 0, latEff: 0 };
  return b;
}
function nextTruckProxy(n) {
  let p = _truckProxies[n];
  if (!p) _truckProxies[n] = p = { v: 0, d: 0, s: 0, braking: false, axLon: 0, laneOffTgt: 0, _isTruck: true };
  return p;
}

function applyTrafficBraking(R, c, act, vd, lim, cn, dragK, planTgt, vLatTrack, inLocalYellowSpeed) {
  const G = R.G;
  const aMaxBrk = maxFollowDecel(R);
  const noseTailGap = followBuf(R, c);
  const minClear = R.L * (c.p < 0.30 ? 0.70 : (R.openWheel ? 0.65 : 0.35));
  const sideClear = R.carKind === 'kart' ? R.W * 1.14 : R.W * 1.18;
  const cornerExtraBase = (!R.oval && cn > 0.35) ? R.W * 0.14 : 0;
  const cornerExtraHaz = (!R.oval && cn > 0.35) ? R.W * 0.35 : 0;
  const trafficScan = Math.max(25, R.L * 7 + c.v * 2.2);
  // Build candidate traffic/hazard list: evaluate ALL overlapping cars ahead (not just the single nearest)
  // so trailing cars react to slow/stopped queues 2-3 positions ahead in hairpins and sideways wrecks.
  let blockerCount = 0;
  for (const o of R.cars) {
    if (o === c) continue;
    const isWreck = wreckOnTrack(R, o);
    if (!isWreck && !onTrack(o)) continue;
    const g = isWreck ? sGapOf(G, o, c) : gapOf(R, o, c);
    if (g <= 0 || g >= trafficScan) continue;
    const oHalfW = carLatHalfW(R, o);
    const isHazO = isWreck || isEarlySpinHazard(R, o, c);
    const dynSideClear = Math.max(sideClear, oHalfW + R.W * 0.5 + (isHazO ? R.W * 0.35 : R.W * 0.18)) + (isHazO ? cornerExtraHaz : cornerExtraBase);
    const latNow = Math.abs(o.d - c.d);
    // Side-by-side overlap: never panic-brake for a straight car overlapped beside us
    if (!isHazO && g < R.L * 1.15 && latNow > R.W * 0.95) continue;
    const dv = c.v - o.v;
    const tProj = dv > 0.3 ? clamp(g / Math.max(c.v, 8), 0.12, 0.75) : 0.25;
    const dStep = clamp(planTgt - c.d, -3.5 * tProj, 3.5 * tProj);
    const dProj = c.d + dStep * 0.7 + clamp(vLatTrack * tProj, -1.8, 1.8) * 0.3;
    const latProj = Math.abs(o.d - dProj);
    if (!isHazO && latNow >= R.W * 1.05 && latProj >= latNow - 0.05) continue;
    const closeW = clamp(1 - (g - R.L * 1.1) / Math.max(R.L * 1.8, 6), 0, 1);
    const latEff = latProj + (latNow - latProj) * closeW;
    if (latEff < dynSideClear) {
      const coreClr = Math.max(R.W * 0.85, oHalfW + R.W * 0.35);
      const latW = clamp(1 - (latEff - coreClr) / Math.max(0.05, dynSideClear - coreClr), 0, 1);
      const b = nextBlocker(blockerCount++);
      b.o = o; b.g = g; b.latW = latW; b.oHalfW = oHalfW; b.isHaz = isHazO; b.dynSideClear = dynSideClear; b.latEff = latEff;
    }
  }
  // Include active on-track tow trucks in predictive traffic braking (accounting for counter-flow closing speed)
  if (R.trucks && R.trucks.length && c.pitState === 'none') {
    const truckSideClr = sideClear + 0.5;
    let truckProxyCount = 0;
    for (let ti = 0; ti < R.trucks.length; ti++) {
      const tr = R.trucks[ti];
      if (Math.abs(tr.d) > G.hw + R.W) continue;
      const g = sGapOf(G, tr, c);
      const vTrSigned = (tr.v || 0) * (tr.dir || 1);
      const scanTr = Math.max(trafficScan, Math.max(0, c.v - vTrSigned) * 2.6 + R.L * 6);
      if (g <= 0 || g >= scanTr) continue;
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
        const latW = clamp(1 - (latEff - R.W * 0.9) / Math.max(0.05, truckSideClr - R.W * 0.9), 0, 1);
        const tp = nextTruckProxy(truckProxyCount++);
        tp.v = Math.max(0, vTrSigned); tp.d = tr.d; tp.s = tr.s;
        const b = nextBlocker(blockerCount++);
        b.o = tp; b.g = g; b.latW = latW; b.oHalfW = R.W * 0.65; b.isHaz = true; b.dynSideClear = truckSideClr; b.latEff = latEff;
      }
    }
  }
  // Under caution the string controller owns spacing to the car ahead; the racing block only handles close or stopped hazards
  let anyCoast = false;
  let bestCoastV = Infinity;
  for (let bi = 0; bi < blockerCount; bi++) {
    const b = _blockers[bi];
    const blk = b.o, bg = b.g, blkLatW = b.latW, oHalfW = b.oHalfW, isHaz = b.isHaz, dynSideClear = b.dynSideClear;
    if (R.sc > 0 && blk === c.scAhead && bg > R.L * 1.35 && blk.v > 4) continue;
    const dv = c.v - blk.v;
    const ttcRaw = dv > 0.2 ? Math.max(0, bg - R.L * 1.0) / dv : 1e9;
    if (blk.v < 3.0 && c.recState === 'NORMAL') {
      const clearMargin = oHalfW + R.W * 0.5 + R.W * 0.20;
      const latNowAbs = Math.abs(c.d - blk.d);
      const physClear = latNowAbs >= clearMargin && Math.abs(planTgt - blk.d) >= clearMargin;
      if (physClear && !c._hazTight) {
        const vSafePass = Math.max(18, (R.scPaceV || R.k * 0.48) * 1.25);
        const vCoastStop = vSafePass + (vd - vSafePass) * (1 - blkLatW * 0.35);
        if (vCoastStop < bestCoastV) {
          bestCoastV = vCoastStop;
          anyCoast = true;
        }
      } else {
        const minPass = (bg < R.L * 1.05 && !physClear) ? 0 : 8.0;
        const vStopRaw = Math.sqrt(Math.max(minPass * minPass, blk.v * blk.v + 2 * (aMaxBrk * 0.66) * Math.max(0, bg - R.L * 1.20)));
        const wStop = c._hazTight ? 1.0 : clamp(Math.max(blkLatW, (clearMargin - latNowAbs) / Math.max(0.4, R.W * 0.6)), 0.25, 1.0);
        const vStopCap = vStopRaw + (vd - vStopRaw) * (1 - wStop);
        if (vStopCap < vd) {
          vd = vStopCap;
          c._vdHard = Math.min(c._vdHard, vd);
          c._trafficBrakeReq = c._trafficBrakeReq || (c.v > vd + 0.45);
        }
      }
    } else {
      const latSepNow = Math.abs(c.d - blk.d);
      const latSepTgt = Math.abs(planTgt - blk.d);
      const latRate = Math.min(3.5, Math.max(1.8, c.v * 0.08));
      const isPassing = c.intent === 'PEEKING' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'SWITCHBACK' || c.intent === 'SIDE_BY_SIDE';
      const clearTgtMin = c.intent === 'SIDE_BY_SIDE' ? R.W * 0.96 : (isPassing ? R.W * 1.02 : dynSideClear);
      const clearTtcPad = isPassing ? 0.10 : 0.22;
      const tToClear = Math.max(0, clearTgtMin - latSepNow) / latRate;
      const blkPlanTgt = clamp(refLineAt(R, blk.s) + (blk.laneOffTgt || 0), -lim, lim);
      const clearing = R.sc <= 0 && c.recState === 'NORMAL' && !isHaz
        && (
          (latSepNow >= (c.intent === 'SIDE_BY_SIDE' ? R.W * 0.96 : R.W * 1.04) && latSepTgt >= clearTgtMin)
          || (bg > R.L * 1.05
            && latSepTgt >= clearTgtMin
            && (latSepTgt > latSepNow + 0.08 || latSepNow >= R.W * 0.98)
            && Math.abs(planTgt - blkPlanTgt) >= R.W * 1.04
            && laneClear(R, c, act, planTgt, -R.L * 1.0, bg + R.L * 1.5, blk)
            && (tToClear + clearTtcPad < ttcRaw))
        );
      if (!clearing) {
        const clearGap = Math.max(0, bg - R.L);
        // Concertina braking buffer: when following a car that is itself in traffic approaching a braking zone
        const blkInTraffic = !isHaz && !blk._isTruck && (
          (blk.ahead && blk.aheadGap < R.L * 5.0)
          || !!blk._trafficBrakeReq
          || !!blk._trafficCoast
          || ((blk._packNear || 0) >= 2 && (blk.braking || blk._brakeCurveReq))
        );
        const heavyBrkApproach = !!(c._brakeCurveReq || blk._brakeCurveReq || blk.braking || (blk.axLon || 0) < -2.5 || cn > 0.28 || (blk.ahead && blk.ahead.braking));
        const concLevel = (R.sc <= 0 && blkInTraffic && heavyBrkApproach)
          ? clamp(0.45 + ((blk.ahead && blk.ahead.braking) ? 0.35 : 0) + (blk._trafficBrakeReq ? 0.25 : 0) + clamp(((c._packNear || 0) - 1) * 0.12, 0, 0.30), 0, 1.0)
          : 0;
        const concMinExtra = concLevel > 0 ? (R.L * (0.45 * concLevel) + c.v * (0.07 * concLevel)) : 0;
        const effMinClear = minClear + concMinExtra;
        const tReact = 0.20 + 0.14 * concLevel;
        const aCoast = dragK * c.v * c.v + (R.veh.Crr || 0.015) * 9.81 + 0.8;
        let blkBrakeExtra = blk.braking ? Math.max(0, -(blk.axLon || 0) - aCoast) : 0;
        if (concLevel > 0 && blk.ahead && blk.ahead.braking) {
          blkBrakeExtra = Math.max(blkBrakeExtra, 3.8 * concLevel);
        }
        const dvEff = Math.max(0, dv) + blkBrakeExtra * tReact;
        const relStopDist = dvEff > 0 ? (dvEff * dvEff) / (2 * aMaxBrk) + dvEff * tReact : 0;
        const tCrit = 0.45 + 0.12 * concLevel;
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
        const coastCantSave = (dv > 0.35 || (blkBrakeExtra > 4.0 && dv > -0.2) || (concLevel > 0.5 && blkBrakeExtra > 2.5 && dv > -0.4)) && (coastCloseCrit >= clearGap - effMinClear * 0.5);
        const stopDistHit = (dv > 0.35 || (concLevel > 0 && dvEff > 1.2)) && clearGap <= relStopDist + effMinClear * 0.5;
        const hazTightHit = isHaz && (c.intent === 'AVOIDING' || c._hazTight) && clearGap < Math.max(R.L * 5, c.v * 1.0);
        const multiOutsideCore = !isHaz && blk !== c.ahead && b.latEff >= R.W * 1.05;
        const blkAccel = !isHaz && !blk.braking && (blk.in?.thr ?? 0) > 0.3 && (blk.in?.brk ?? 0) < 0.05 && concLevel <= 0;
        const accelRearBuf = Math.max(R.L * 0.15, dv > 0 ? (dv * dv) / (2 * (aCoast + 3.5)) + dv * 0.10 : 0);
        const mildAccelClose = blkAccel && dv < 4.5 && clearGap > accelRearBuf;
        const critical = !multiOutsideCore && !mildAccelClose && (coastCantSave || stopDistHit || hazTightHit);
        if (critical) {
          const availBrakeDist = Math.max(0, clearGap - effMinClear * 0.5 - dvEff * tReact);
          const aBrkTarget = aMaxBrk * (isHaz ? 0.65 : (concLevel > 0 ? 0.68 : 0.72));
          const vBlk = Math.max(0, blk.v + Math.sqrt(2 * aBrkTarget * availBrakeDist) - blkBrakeExtra * tReact);
          const wLat = isHaz ? (latSepNow >= oHalfW + R.W * 0.75 ? blkLatW * 0.5 : Math.max(blkLatW, 0.75)) : blkLatW;
          const vTgt = vBlk + (vd - vBlk) * (1 - wLat);
          if (vTgt < vd) {
            vd = vTgt;
            c._vdHard = Math.min(c._vdHard, vd);
            c._trafficBrakeReq = c._trafficBrakeReq || (c.v > vd + 0.25);
          }
        } else if (dv > 0.15 || clearGap < effMinClear) {
          const canDartOut = R.sc <= 0 && R.vsc <= 0 && !inLocalYellowSpeed && c.recState === 'NORMAL' && c.intent === 'DRAFTING' && c.p >= 0.35 && dv > 0.15 && clearGap > effMinClear && !isHaz && concLevel < 0.5
            && !!pickPassLane(R, c, act, blk, bg, lim, 0, lineAt(G, c.s));
          const coastStopDist = dv > 0 ? (dv * dv) / (2 * Math.max(1.2, aCoast)) : 0;
          const effNoseTail = noseTailGap + concMinExtra;
          const coastWin = Math.max(effNoseTail + R.L * 1.5, coastStopDist + effNoseTail);
          if (!canDartOut && clearGap < coastWin) {
            const vMatch = clearGap >= effNoseTail
              ? blk.v + Math.sqrt(2 * Math.max(1.2, aCoast) * (clearGap - effNoseTail))
              : (clearGap >= effMinClear
                ? blk.v
                : Math.max(0, blk.v - (effMinClear - clearGap) * 0.6));
            const vCoastCand = vMatch + (vd - vMatch) * (1 - blkLatW);
            if (vCoastCand < bestCoastV) {
              bestCoastV = vCoastCand;
              anyCoast = true;
            }
          }
        }
      }
    }
  }
  if (anyCoast && bestCoastV < vd) {
    if (!(c.vTrafficSmooth > 0)) c.vTrafficSmooth = Math.min(vd, bestCoastV);
    else c.vTrafficSmooth += (bestCoastV - c.vTrafficSmooth) * 0.30;
    if (c.vTrafficSmooth < vd) {
      vd = c.vTrafficSmooth;
      c._trafficCoast = true;
    }
  } else if (!c._trafficBrakeReq) {
    c.vTrafficSmooth = 0;
  }
  return vd;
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
    c.paceBias = clamp(gauss(rng) * 0.010 * (0.35 + errScale), -0.025, 0.025);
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
  const drvSkill = c.drv?.skill ?? 0.6;
  const skillGain = 0.022 + Math.min(4, R.tierDepth || 0) * 0.004;
  const drvSkillScale = 1 + (drvSkill - 0.6) * skillGain;
  const insideAtkPlan = c.intent === 'ATTACK_INSIDE';
  const holdDist = (c.intent === 'CLEAN_AIR' || c.intent === 'DRAFTING') ? 0 : Math.max(R.L * 8, c.v * 1.2);
  const planTgt = clamp(refLineAt(R, c.s) + (c.laneOffTgt || 0), -lim, lim);
  const uCar = c.s / G.ds, i0 = Math.floor(uCar) % G.N, frac = uCar - Math.floor(uCar);
  const nLook = Math.min(70, Math.floor(G.N * 0.4));
  const refLine = R.corridorLine || G.line;
  // Persistent shallow-entry factor: measures how far inside the corner-entry racing line
  // the car is (or targets) and carries the derating through the apex across state transitions.
  const skArr = R.corridorSignedK || G.signedK;
  const shallowScan = Math.min(nLook, Math.max(10, Math.ceil(Math.max(R.L * 8, c.v * ((insideAtkPlan || c.intent === 'DEFENDING') ? 1.5 : 1.05)) / G.ds)));
  let peakCn = cn, peakK = skArr ? (skArr[i0] || 0) : 0, peakIdx = 0;
  for (let k = 1; k <= shallowScan; k++) {
    const j = (i0 + k) % G.N;
    const cnj = G.cn[j];
    if (cnj > peakCn) { peakCn = cnj; peakIdx = k; }
    if (skArr) {
      const skj = skArr[j] || 0;
      if (Math.abs(skj) > Math.abs(peakK)) peakK = skj;
    }
  }
  const turnSign = (!R.oval && (peakCn > 0.20 || Math.abs(peakK) > 0.008))
    ? Math.sign(peakK || refLine[(i0 + peakIdx) % G.N] || 0) : 0;
  let rawShallow = 0;
  if (R.sc <= 0 && turnSign !== 0 && c.pitState === 'none' && c.recState === 'NORMAL') {
    const refHereSigned = refLine[i0] * turnSign;
    let refEntrySigned = refHereSigned;
    const useTgt = insideAtkPlan || c.intent === 'DEFENDING' || c.intent === 'SIDE_BY_SIDE' || c.intent === 'PEEKING' || (c.intent === 'SWITCHBACK' && c.sbPhase !== 2);
    if (useTgt && Math.abs(planTgt - refLine[i0]) > 0.25 * R.W) {
      for (let k = 1; k <= peakIdx; k++) {
        const rs = refLine[(i0 + k) % G.N] * turnSign;
        if (rs < refEntrySigned) refEntrySigned = rs;
      }
    }
    const curSigned = c.d * turnSign;
    const tgtSigned = planTgt * turnSign;
    const effSigned = useTgt ? Math.max(curSigned, tgtSigned) : curSigned;
    const inShift = effSigned - (useTgt ? refEntrySigned : refHereSigned);
    rawShallow = clamp((inShift - 0.30 * R.W) / Math.max(1.0, G.hw * 0.95), 0, 1);
  }
  if (R.sc > 0) {
    c.shallowEntry = 0;
  } else if (rawShallow > (c.shallowEntry || 0)) {
    c.shallowEntry = rawShallow;
  } else if (c.brkActive || (peakCn > 0.24 && (insideAtkPlan || c.intent === 'DEFENDING' || c.intent === 'SIDE_BY_SIDE'))) {
    c.shallowEntry = c.shallowEntry || 0;
  } else if (R.kSlope && R.kSlope[i0] < -0.005) {
    c.shallowEntry = Math.max(0, (c.shallowEntry || 0) - 0.05);
  } else if (cn > 0.16 && c.intent !== 'CLEAN_AIR') {
    c.shallowEntry = c.shallowEntry || 0;
  } else if (cn > 0.16) {
    c.shallowEntry = Math.max(0, (c.shallowEntry || 0) - 0.04);
  } else {
    c.shallowEntry = Math.max(0, (c.shallowEntry || 0) - 0.08);
  }
  const shallow = c.shallowEntry || 0;
  const shallowNoBoost = insideAtkPlan || shallow > 0.25;
  const drvMargin = (c.mode === 'push' ? 1.02 : c.mode === 'conserve' ? 0.965 : 0.985)
    * drvSkillScale
    * (R.sc <= 0 && c.diveT > 0 && !shallowNoBoost && dmgSev < 0.25 ? 1.03 : 1)
    * dmgPaceScale
    * (1 + (R.sc <= 0 && c.pitState === 'none' ? c.paceBias * (cn > 0.18 ? 1 : 0.25) : 0));
  const muPlan = Math.max(0.35, pace.muScale * (c.offTrack ? 0.58 : 1) * (1 - (c.latGripPen || 0)) * (c.puncture > 0 ? 0.52 : 1));
  const aeroMargin = (R.veh.ClA || 0) > 2.5 ? 0.955 : 1.0;
  const aeroLoss = dmgSev > 0 ? Math.max(c.frontAeroLoss || 0, c.rearAeroLoss || 0) : (c.frontAeroLoss || 0);
  const dfPlan = Math.max(0.2, pace.downforceScale * aeroMargin * (1 - aeroLoss * (dmgSev > 0 ? 0.55 : 0.45)));
  const aeroK = (0.5 * 1.225 * (R.veh.ClA || 0) * dfPlan) / (R.veh.mass * 9.81);
  const dragK = (0.5 * 1.225 * (R.veh.CdA || 0) * pace.dragScale) / R.veh.mass;
  const lowDf = R.carKind === 'kart' || (R.veh.ClA || 0) < 1.6;
  const aMech = R.veh.maxBrakeG * 9.81 * 0.89 * (dmgSev > 0 ? (1 - (c.latGripPen || 0) * 0.5) * (c.puncture > 0 ? 0.62 : 1) : 1);
  const brkMargin = (R.sc > 0 ? 0.85 : (c.mode === 'push' ? 0.955 : c.mode === 'conserve' ? 0.90 : 0.932))
    * (R.sc <= 0 && c.drv?.arch === 'Late Braker' && dmgSev < 0.25 ? (lowDf ? 1.01 : 1.028) : 1)
    * (1 - dmgSev * 0.18);
  let vPlan = vTerm * 1.15;
  const veh = R.veh, mu0 = veh.mu0, loadSens = veh.loadSens || 0;
  // Roll- and load-sensitivity-aware lateral grip fraction across high-downforce and high-CG classes
  const vehWf = veh.wf ?? 0.46;
  const vehAeroBal = veh.aeroBal ?? vehWf;
  const rollRatio = (veh.hcg || 0.32) / Math.max(1.0, veh.trackW || 1.55);
  const rollPen = loadSens * rollRatio * 4.6 + Math.max(0, 1.08 - (veh.rearGripBias || 1.05)) * 0.75;
  const aeroUnderPen = (veh.ClA || 0) > 1.8 ? Math.max(0, vehWf - vehAeroBal) * 0.85 : 0;
  const aeroPen = clamp(((veh.ClA || 0) - 1.8) * 0.015 + aeroUnderPen, 0, 0.048);
  const classMuFrac = R.carKind === 'kart' ? 0.97 : clamp(0.950 - rollPen - aeroPen, 0.812, 0.935);
  const brkUtil = clamp(0.80 + modeAgg(c) * (lowDf ? 0.03 : 0.05) + ((c.drv?.braking ?? 0.6) - 0.6) * 0.04 + (!lowDf && c.drv?.arch === 'Late Braker' && dmgSev < 0.25 ? 0.02 : 0), 0.79, lowDf ? 0.84 : 0.88);
  const vehBrkBias = clamp(veh.brakeBias ?? 0.62, 0.50, 0.82);
  const pitchGeom = (veh.hcg || 0.30) / Math.max(1.5, veh.wb || 2.8);
  const effMuCap = (c.diveT > 0 && !shallowNoBoost && dmgSev < 0.25) ? 1.005 : 0.985;
  const muBase = muPlan * Math.min(effMuCap, classMuFrac * drvMargin);
  const cosBank = G.cosBank, sinBank = G.sinBank;
  let isBeside = c.intent === 'SIDE_BY_SIDE';
  if (!isBeside && R.sc <= 0) {
    for (let oi = 0; oi < act.length; oi++) {
      const o = act[oi];
      if (o === c) continue;
      if (Math.abs(gapOf(R, o, c)) < R.L * 1.15 && Math.abs(o.d - c.d) < R.W * 2.6) { isBeside = true; break; }
    }
  }
  c._isBeside = isBeside;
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
    if (off > 0.25 && kLoc > 1e-4) {
      const kOff = Math.abs(kc) / Math.max(0.35, 1 - kc * laneD);
      kEff = Math.max(kLoc, kLoc + (kOff - kLoc) * Math.min(1, off / G.hw));
    }
    if (shallow > 0.05 && kLoc > 1e-4) {
      // Persistent shallow inside entry tightens effective turning radius through the apex
      kEff *= 1 + shallow * 0.16;
    }
    lastKEff = kEff;
    lastDsStep = G.ds * clamp(1 - kc * laneD, 0.4, 1.6);
    if (Math.abs(kEff) < 1e-6 && R.lockLim[j] > 0) return Infinity;
    const cosB = cosBank[j], sinB = sinBank[j];
    const vRaw = maxCornerSpeedTrig(veh, kEff, cosB, sinB, muBase, dfPlan, Infinity);
    const vRef = vRaw < vTerm ? vRaw : vTerm;
    const fastCorner = clamp((vRaw - 22) / 28, -1, 1);
    const speedAff = c.drv?.speedAffinity ?? 0;
    const muStyle = muPlan * Math.min(effMuCap, classMuFrac * drvMargin * (1 + speedAff * fastCorner * 0.018));
    const ls = clamp(1 - loadSens * (1.25 * aeroK * vRef * vRef + 0.16), 0.68, 1.0);
    const chicane = R.chicaneFactor ? R.chicaneFactor[j] : 1.0;
    const adaptM = c.adaptV ? adaptValAt(c.adaptV, G, j * G.ds) : 1.0;
    const shallowApexM = shallow > 0.05 ? clamp(1 - shallow * 0.055, 0.945, 1.0) : 1.0;
    const sbsBase = clamp(0.936 + (drvSkill * 0.5 + modeAgg(c) * 0.5) * 0.024, 0.934, 0.960);
    // Moderate two-wide speed trim in tight hairpins/chicanes; firmer trim only when 3-wide or bunched off-line
    const tightJ = R.sc <= 0 && !R.oval && (G.cn[j] > 0.38 || chicane < 0.96);
    const threeWide = (c._besideCount || 0) >= 2;
    const packBunched = (c._packNear || 0) >= 2;
    const packTrim = tightJ
      ? (isBeside ? (threeWide ? 0.90 : 0.945) : (packBunched && (off > 0.35 * R.W || offLineNow) ? 0.945 : 1.0))
      : 1.0;
    const sbsOffM = (isBeside ? Math.min(sbsBase, shallowApexM) : ((off > 0.40 * R.W || offLineNow) ? Math.min(0.962, shallowApexM) : shallowApexM)) * packTrim;
    return maxCornerSpeedTrig(veh, kEff, cosB, sinB, muStyle * ls, dfPlan, Infinity) * R.lockLim[j] * chicane * adaptM * sbsOffM;
  };
  const stepBrake = (vCur, kEff) => {
    const fzNorm = 1 + aeroK * vCur * vCur;
    const ls = clamp(1 - loadSens * aeroK * vCur * vCur, 0.66, 1.0);
    // Credit partial dynamic pitch transfer (accounting for actuator & suspension pitch ramp lag)
    const aEstG = Math.min(veh.maxBrakeG, mu0 * muPlan * ls * fzNorm * 0.75);
    const dFzNorm = 0.05 + 0.42 * aEstG * pitchGeom;
    const fzFrontFrac = clamp((vehWf + aeroK * vCur * vCur * vehAeroBal + dFzNorm) / fzNorm, 0.35, 0.82);
    const frontLim = fzFrontFrac / vehBrkBias;
    const rearLim = ((1 - fzFrontFrac) * (veh.rearGripBias || 1.0)) / Math.max(0.15, 1 - vehBrkBias);
    const axleBrkEff = clamp(Math.min(frontLim, rearLim * 1.05), 0.64, 0.97);
    const aMax = mu0 * muPlan * ls * 9.81 * fzNorm * axleBrkEff * brkUtil;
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
  const onKerbHere = !R.oval && !R.street && (c.d < 0 ? G.kerbL?.[i0] : G.kerbR?.[i0]);
  const edgeHalfW = R.oval ? G.hw * 1.45 : (onKerbHere ? G.hw + 0.38 : G.hw);
  c._projEdgeDist = edgeHalfW - Math.abs(c.d + vLatTrack * 0.32);
  c.vFree = Math.min(vTerm, vPlan);
  vd = Math.min(vd, vPlan);
  const wheelGrassPlan = !R.oval && !R.street && c.pitState === 'none' && c.wheelSurf
    && ((c.wheelSurf[0] === 'grass' || c.wheelSurf[0] === 'gravel' ? 1 : 0)
      + (c.wheelSurf[1] === 'grass' || c.wheelSurf[1] === 'gravel' ? 1 : 0)
      + (c.wheelSurf[2] === 'grass' || c.wheelSurf[2] === 'gravel' ? 1 : 0)
      + (c.wheelSurf[3] === 'grass' || c.wheelSurf[3] === 'gravel' ? 1 : 0));
  if (c.offTrack) vd = Math.min(vd, Math.max(15, vPlan * 0.82));
  else if (wheelGrassPlan >= 2) vd = Math.min(vd, Math.max(12, vPlan * 0.88));
  // String-stable caution following: feedforward on the pace-car speed, blended 1- and 2-car lookahead,
  // relative-velocity damping and a gap deadband so small errors are fixed by lifting, not braking.
  c._scFollowing = false; c._scEmergencyBrake = false;
  if (R.sc > 0) {
    const scOn = R.scCar && !R.scCar.standby ? R.scCar : null;
    const phase = R.scPhase, isLead = c === R.scLead, Lg = G.L;
    const gapTo = q => (q === scOn ? sGapOf(G, q, c) : (((q.p - c.p) * Lg) % Lg + Lg) % Lg);
    const q1 = isLead ? scOn : c.scAhead;
    const q2 = isLead ? null : (c.scAhead2 || scOn);
    const catching = phase === 'DEPLOYING' || phase === 'CATCHING_LEADER';
    c._scFollowing = true;
    const g1 = q1 ? gapTo(q1) : 0;
    if (isLead && (!q1 || ((catching || phase === 'RETURNING_TO_PITS') && (g1 <= 0 || g1 > Lg * 0.45)))) {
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
  } else if (R.vsc > 0) {
    // Virtual Safety Car: ramp smoothly from 100% -> 62% of normal target speed over 2.5s to preserve gaps without brake-slamming
    const vscRamp = clamp((R.vscT || 0) / 2.5, 0, 1);
    vd = Math.min(vd, Math.min(vd, R.k) * (1 - 0.38 * vscRamp));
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
        const mult = yz.source === 'marshal' ? 0.80 : 0.88;
        const coreR = Math.min(12, yz.r * 0.35);
        const u = ds <= coreR ? 1 : clamp(1 - (ds - coreR) / Math.max(1, yz.r - coreR), 0, 1);
        vd *= 1 - (1 - mult) * u;
        break;
      }
    }
  }
  // Held unforced-error timer under wear, kerbs, or heavy pressure (including close trailing pressure)
  const composure = c.drv?.composure ?? 0.6;
  const trailPress = R.sc > 0 ? 0 : (c._trailPress ?? (c.threat ? 0.45 : 0));
  const underPressure = c.mode === 'push' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING' || trailPress > 0;
  if (R.sc <= 0 && c.pitState === 'none' && c.recState === 'NORMAL' && c.errT <= 0 && c.errCool <= 0) {
    const basePress = (c.mode === 'push' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING') ? 0.35 : 0;
    const composureAtten = clamp(1.25 - composure * 0.85, 0.35, 1.25);
    const overheat = Math.max(0, ((c.tireTemp ?? 0.5) - 0.80) / 0.20);
    let errStress = (c.wear > 0.55 ? (c.wear - 0.55) * 1.5 : 0) + (c.surface === 'kerb' ? 0.12 : 0) + (basePress + trailPress * 0.40) * composureAtten + overheat * 0.65;
    if (c.mode === 'conserve') errStress *= 0.70;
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
  if (R.sc <= 0 && c._backLift) {
    // Coast-first vd reduction for aborted dives and tuck-ins; only request hard brake when imminently overlapping directly behind A
    const backFrac = clamp(c.back / 0.45, 0, 1);
    const backDv = c.ahead ? (c.v - c.ahead.v) : 0;
    const backTtc = (c.ahead && backDv > 0.5) ? Math.max(0, c.aheadGap - R.L) / backDv : 1e9;
    const closeOverlap = !R.oval && c.ahead && c.aheadGap < R.L * 1.85
      && Math.abs(c.d - c.ahead.d) < R.W * 0.92 && backDv > 4.0 && backTtc < 0.55;
    const backScale = 1 - backFrac * (R.oval ? 0.05 : (closeOverlap ? 0.12 : 0.065));
    const vBack = Math.min(Math.max(c.v * backScale, 6), (closeOverlap && c.ahead) ? Math.max(6, c.ahead.v * (1 - backFrac * 0.08)) : Infinity);
    if (vBack < vd) {
      vd = vBack;
      if (!closeOverlap) {
        c._trafficCoast = true;
      } else {
        c._vdHard = Math.min(c._vdHard, vd);
        if (c.back >= 0.38) c._trafficBrakeReq = true;
      }
    }
  }
  // Leave enough space to cross behind a covering driver instead of
  // catching their rear bumper just as both cars need to rotate.
  if (c.battlePlan?.phase === 'setup' && c.battlePlan.kind !== 'link' && c.ahead
    && c.ahead.id === c.battlePlan.targetId && c.aheadGap < R.L * 2 && c.aheadGap > R.L
    && c.v >= c.ahead.v && c.v > 12 && !R.sc && !R.vsc && !inLocalYellowSpeed
    && (c.intent === 'DRAFTING' || c.intent === 'CLEAN_AIR') && c.ahead.braking) {
    const pocketV = c.ahead.v - .5 * (R.L * 2 - c.aheadGap);
    if (vd > Math.max(6, pocketV)) { vd = Math.max(6, pocketV); c._trafficCoast = true; }
  }
  // Switchback Phase 1 (Entry/Setup): match defender's early braking to hold ~0.7-1.1*R.L crossover pocket at turn-in
  if (R.sc <= 0 && !R.oval && c.intent === 'SWITCHBACK' && c.sbPhase === 1 && c.ahead && c.aheadGap < R.L * 3.0) {
    const clearGapSb = c.aheadGap - R.L;
    if (clearGapSb < R.L * 1.15) {
      const wantGapSb = R.L * 1.9; // ~0.9*R.L bumper-to-bumper breathing room
      const gapErrSb = wantGapSb - c.aheadGap;
      const vSetup = Math.max(6, Math.min(c.ahead.v * 0.96, c.ahead.v - gapErrSb * 0.65));
      if (vSetup < vd) {
        vd = vSetup;
        if ((c.ahead.braking || c._brakeCurveReq) && c.v > vSetup + 1.0) {
          c._vdHard = Math.min(c._vdHard, vSetup);
          c._trafficBrakeReq = true;
        } else {
          c._trafficCoast = true;
        }
      }
    }
  }
  vd = applyTrafficBraking(R, c, act, vd, lim, cn, dragK, planTgt, vLatTrack, inLocalYellowSpeed);
  if (c.hazardLift && !R.sc && !R.vsc) vd *= 1 - c.hazardLift;
  // Proactive kinematic speed curve while approaching a blocked or narrow hazard corridor
  if (c.intent === 'AVOIDING' && c._hazTight && c.recState === 'NORMAL') {
    const gW = c._hazGapW ?? 0;
    const vNeedle = clamp(9 + (gW / Math.max(1, R.W)) * 13, 9, 22);
    const availH = Math.max(0, (c._hazDist ?? 0) - R.L * 1.25);
    const vAvoidCap = Math.sqrt(vNeedle * vNeedle + 2 * (maxFollowDecel(R) * 0.58) * availH);
    if (vAvoidCap < vd) {
      vd = vAvoidCap;
      c._vdHard = Math.min(c._vdHard, vd);
      c._trafficBrakeReq = c._trafficBrakeReq || (c.v > vd + 0.55);
    }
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
      // Line up single-file behind other cars pitting ahead (both pitReq and already in entry chute)
      const entryScan = Math.max(45, c.v * 2.0);
      for (const o of R.cars) {
        if (o === c || o.out || o.done || (o.pitState !== 'entry' && !o.pitReq)) continue;
        const ds = sRelOf(G, o.s) - sRel;
        if (ds > 0 && ds < entryScan) {
          const gap = Math.max(0, ds - R.L * 2.1);
          vd = Math.min(vd, Math.sqrt(Math.max(0, o.v * o.v + 2 * aPit * 0.60 * gap)));
        }
      }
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
  const lim = G.hw - R.W * 0.5 - (R.street ? 0.20 : 0.14);
  const packPull = (!R.oval && !R.street && R.sc <= 0 && c.pitState === 'none') ? (c._packEdgePull || 0) : 0;
  const sense = c.sense;
  let dDes = c.pitState === 'none' ? clampInside(R, c.s, c.tgtSmooth) : c.tgtSmooth;
  if (packPull > 0) {
    const pCap = Math.max(R.W * 0.5, lim - packPull);
    dDes = clamp(dDes, -pCap, pCap);
  }
  const exitCap = Infinity;
  if (c.pitState === 'none' && sense) {
    dDes = clamp(dDes, sense.wallLo, sense.wallHi);
  }
  const s0 = ((c.s % G.L) + G.L) % G.L;
  const u0 = s0 / G.ds, i0 = Math.floor(u0) % G.N, j0 = (i0 + 1) % G.N, f0 = u0 - Math.floor(u0);
  const lineNow = refLineAt(R, c.s);
  const limping = (c.puncture || 0) > 0 || (c.latGripPen || 0) > 0.22 || Math.max(c.frontAeroLoss || 0, c.rearAeroLoss || 0) > 0.35;
  const kerbWeight = (R.sc <= 0 && !R.oval && !limping) ? (0.85 + 0.15 * modeAgg(c)) : 0;
  const lineD1AtS = refLineD1At(R, c.s);
  const edgeStart = G.hw - R.W * 0.78 - packPull * 0.85;
  let dPrime;
  if (c.recState === 'REJOINING' || c._extTgt || c.pitState !== 'none') {
    dPrime = 0;
  } else {
    dPrime = clamp(lineD1AtS + (c.laneSlope || 0), -0.34, 0.34);
    const corrHiEff = packPull > 0 ? Math.max(R.W * 0.5, lim - packPull) : (R.corridorHi ? Math.max(lim, R.corridorHi[i0]) : lim);
    const corrLoEff = packPull > 0 ? -Math.max(R.W * 0.5, lim - packPull) : (R.corridorLo ? Math.min(-lim, R.corridorLo[i0]) : -lim);
    const limHi = Math.min(exitCap, sense ? Math.min(sense.wallHi, corrHiEff) : corrHiEff);
    const limLo = Math.max(-exitCap, sense ? Math.max(sense.wallLo, corrLoEff) : corrLoEff);
    if (dDes >= limHi - 1e-4 || (c.d > dDes + 0.12 && c.d > edgeStart)) dPrime = Math.min(0, dPrime);
    else if (dDes <= limLo + 1e-4 || (c.d < dDes - 0.12 && c.d < -edgeStart)) dPrime = Math.max(0, dPrime);
    if (!R.oval && Math.abs(c.d) > edgeStart && c.d * dPrime > 0) {
      const edgeLim = c.d >= 0 ? limHi : -limLo;
      const edgeTaper = clamp((Math.abs(c.d) - edgeStart) / Math.max(0.35, edgeLim - edgeStart), 0, 1);
      dPrime *= (1 - edgeTaper);
    }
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
    const uLat = clamp(aLatRef / Math.max(8, aGripNom), -0.95, 0.95);
    slipFF = uLat * (0.68 + 0.32 * uLat * uLat) * (R.alphaPeak * 0.86) * clamp(1 - (c.in.brk || 0) * 1.3, 0, 1);
  }
  const deltaFF = Math.atan(R.veh.wb * kPath) + (c.pitState === 'none' ? slipFF : 0);
  const vEff = Math.max(c.v, 6.0);
  const kPsi = clamp((R.veh.wb * 6.5) / vEff, 0.45, 1.05);
  // Track-frame lateral velocity damping only for uncommanded outward drift beyond the racing line near the edge
  const dDot = (c.vx || 0) * (-Math.sin(psiC)) + (c.vy || 0) * Math.cos(psiC);
  const dDotRef = dPrime * c.v;
  const dDotExcess = c.d >= 0 ? Math.max(0, dDot - Math.max(0, dDotRef)) : -Math.max(0, -dDot - Math.max(0, -dDotRef));
  const edgeZone = G.hw - R.W * 1.25;
  const outwardEdge = c.pitState === 'none' && !R.oval && Math.abs(c.d) > edgeZone && (c.d * dDotExcess > 0);
  const edgeProx = outwardEdge ? clamp((Math.abs(c.d) - edgeZone) / Math.max(0.45, G.hw - R.W * 0.5 + 0.15 - edgeZone), 0, 1.35) : 0;
  const edgeSlipLoad = clamp(Math.max((Math.abs(c.beta || 0) - 0.06) / 0.12, ((c.rearSat || 0) - 0.80) / 0.20), 0, 1);
  const edgeThrAtten = 1 - 0.40 * clamp(((c.in.thr || 0) - 0.65) / 0.35, 0, 1) * clamp((c.v - 30) / 10, 0, 1) * edgeSlipLoad;
  const edgeDamp = outwardEdge
    ? clamp((-dDotExcess / Math.max(12, c.v)) * (1.15 + 0.95 * edgeProx) * edgeProx * edgeThrAtten, -0.24 * edgeThrAtten, 0.24 * edgeThrAtten)
    : 0;
  const grassTouch = !R.oval && !R.street && c.pitState === 'none' && c.recState === 'NORMAL'
    && ((c.wheelSurf && (c.wheelSurf[0] === 'grass' || c.wheelSurf[1] === 'grass' || c.wheelSurf[2] === 'grass' || c.wheelSurf[3] === 'grass'
      || c.wheelSurf[0] === 'gravel' || c.wheelSurf[1] === 'gravel' || c.wheelSurf[2] === 'gravel' || c.wheelSurf[3] === 'gravel'))
      || c.surface === 'grass' || c.surface === 'gravel' || c.offTrack);
  const grassGuard = grassTouch || (c._grassGuardT || 0) > 0;
  const maxCrossA = clamp((6.0 + edgeProx * 4.5) / Math.max(c.v, 10), 0.12, 0.38);
  const psiEyRaw = clamp(Math.atan2(ey, Math.max(4.5, c.v * 0.50)), -maxCrossA, maxCrossA);
  // Grass-touch survival: rejoin at a shallow, stable angle instead of snapping full lock across the grass lip
  const psiEy = grassTouch ? psiEyRaw * 0.52 : (grassGuard ? psiEyRaw * 0.78 : psiEyRaw);
  // Subtle wall-proximity steering reflex when brushing the barrier margin
  let wallSteer = 0;
  if (c.pitState === 'none' && sense) {
    if (c.d > sense.wallHi) wallSteer = -clamp((c.d - sense.wallHi) * 0.18, 0, 0.14);
    else if (c.d < sense.wallLo) wallSteer = clamp((sense.wallLo - c.d) * 0.18, 0, 0.14);
  }
  const deltaTrack = (grassTouch ? deltaFF * 0.72 : deltaFF) + kPsi * (ePsi + psiEy) + edgeDamp + wallSteer;
  // A driver can trim a steady pull, less so under braking and high aero load.
  const biasComp = (c.steerBias || 0) * (0.53 + 0.26 * (c.drv?.skill ?? 0.6) - 0.14 * c.in.brk - 0.08 * Math.min(1, c.v * c.v / 4900));
  const grassStab = grassTouch ? 1.40 : (grassGuard ? 1.20 : 1.0);
  const rawStr = (deltaTrack / R.veh.maxSteer) * (1 - 0.30 * slideBlend) + (kBetaStr * grassStab) * betaClamped - (kOmega * grassStab) * ((c.omega || 0) - omegaRef) - biasComp;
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
  let grassWheels = 0;
  if (!R.oval && !R.street && c.pitState === 'none' && c.recState === 'NORMAL') {
    if (c.wheelSurf) {
      for (let wi = 0; wi < 4; wi++) {
        if (c.wheelSurf[wi] === 'grass' || c.wheelSurf[wi] === 'gravel') grassWheels++;
      }
    } else if (c.surface === 'grass' || c.surface === 'gravel') {
      grassWheels = 4;
    }
    if (grassWheels > 0 || c.offTrack) c._grassGuardT = 0.45;
    else if ((c._grassGuardT || 0) > 0) c._grassGuardT = Math.max(0, c._grassGuardT - 0.05);
  } else {
    c._grassGuardT = 0;
  }
  const vdEff = ((c._trafficBrakeReq || c._scEmergencyBrake) && c._vdHard > 0) ? Math.min(vd, c._vdHard) : vd;
  const vErr = vdEff - c.v;
  const vdDropRaw = Math.max(0, ((c.vdPrev ?? vdEff) - vdEff) / 0.05);
  c.vdPrev = vdEff;
  c.vdDropSmooth = (c.vdDropSmooth || 0) + (vdDropRaw - (c.vdDropSmooth || 0)) * 0.25;
  const vdHard = (c._vdHard > 0 && c._trafficCoast && !c._trafficBrakeReq) ? c._vdHard : vdEff;
  const speedRatio = c.v / Math.max(1.0, vdEff);
  const speedRatioHard = c.v / Math.max(1.0, vdHard);
  const inCorner = !!c._inCorner && c.pitState === 'none' && c.recState === 'NORMAL';
  const kSlopeHere = R.kSlope ? (R.kSlope[c.segIdx] || 0) : 0;
  const exitingCorner = c.pitState === 'none' && c.recState === 'NORMAL' && !R.oval && kSlopeHere < -0.005 && !c._brakeCurveReq;
  const aheadPullingAway = !!(c.ahead && !c.ahead.braking && (c.ahead.in?.thr ?? 0) > 0.3 && (c.ahead.in?.brk ?? 0) < 0.05 && c.v <= c.ahead.v + 0.5);
  const leavingTrack = (c._projEdgeDist ?? 1) < 0 && speedRatioHard > 1.02;
  const hardBrk = !!(c._brakeCurveReq || c._trafficBrakeReq || c.pitState !== 'none');
  const cornerOverspeedCeil = (!R.oval && (c._isBeside || (c.shallowEntry || 0) > 0.25)) ? 1.05 : 1.18;
  const majorOverspeed = (inCorner || exitingCorner)
    ? (c._trafficBrakeReq || leavingTrack || speedRatioHard > 1.18)
    : (c._trafficBrakeReq || speedRatioHard > 1.08 || (hardBrk && c.v > vdEff + 0.35));

  // Caution following: lift-and-coast deadband, brakes only for real hazards or large overspeed
  const scCoast = !!c._scFollowing && c.pitState === 'none' && c.recState === 'NORMAL';
  // Brief brake hysteresis: prevent 1-2 tick brake tapping on straights, release immediately mid-corner/exit
  if (scCoast) {
    if (c.brkActive) {
      if (!c._brakeCurveReq && !c._scEmergencyBrake && !c._trafficBrakeReq && vErr > -0.7) c.brkActive = false;
    } else if (c._brakeCurveReq || c._scEmergencyBrake || c._trafficBrakeReq || vErr < -4.5) {
      c.brkActive = true;
      c.brkHoldT = 0.14;
    }
  } else if (c.brkActive) {
    if (exitingCorner) {
      const exitCeil = inCorner ? Math.max(cornerOverspeedCeil, 1.08) : 1.08;
      if (!c._trafficBrakeReq && !leavingTrack && speedRatioHard <= exitCeil) c.brkActive = false;
    } else if (inCorner) {
      if (!c._trafficBrakeReq && !leavingTrack && speedRatioHard <= cornerOverspeedCeil) c.brkActive = false;
    } else if (c.v <= vdEff
      || (!hardBrk && !leavingTrack && aheadPullingAway && speedRatioHard <= 1.08)
      || (c.brkHoldT <= 0 && (speedRatioHard <= 1.015 || (!hardBrk && speedRatioHard <= 1.05)))) {
      c.brkActive = false;
    }
  } else if (majorOverspeed) {
    c.brkActive = true;
    c.brkHoldT = (inCorner || exitingCorner) ? 0 : 0.055;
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
    if (c._backLift && c.v > 6) {
      const lowSpdFloor = R.oval ? 0.55 : clamp((10 - c.v) / 4, 0, 0.35);
      const backCap = clamp(1.0 - clamp((c.back || 0) / 0.35, 0, 1), lowSpdFloor, 0.88);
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
    const surfMu = c.surface === 'grass' ? 0.42 : c.surface === 'gravel' ? 0.48 : grassWheels >= 2 ? 0.62 : grassWheels === 1 ? 0.78 : c.surface === 'kerb' ? 0.90 : 1.0;
    const fzNom4 = R.veh.mass * 9.81 * 0.25;
    const loadSensF = clamp(1 - (R.veh.loadSens || 0) * ((fzF * 0.5 - fzNom4) / fzNom4), 0.65, 1.15);
    const muF = R.veh.mu0 * Math.max(0.35, pace.muScale) * surfMu * loadSensF * (1 - (c.latGripPen || 0));
    const maxFxF = Math.max(100, muF * fzF);
    const latF = Math.abs(c.ayLat || 0) * R.veh.mass * R.veh.wf;
    const availFxF = Math.sqrt(Math.max(0, maxFxF * maxFxF - latF * latF));
    const maxCmdFxF = R.veh.mass * 9.81 * R.veh.maxBrakeG * R.veh.brakeBias;
    const brkCapStraight = clamp(maxFxF / Math.max(1, maxCmdFxF), 0.14, 1.0);
    const brkCapFront = clamp(availFxF / Math.max(1, maxCmdFxF), 0.14, 1.0);
    // Bound against live rear-axle lockup limit as pitch transfer unloads rear tires
    const fzRBrk = (c.fz && (c.fz[2] + c.fz[3]) > 1)
      ? (c.fz[2] + c.fz[3])
      : (R.veh.mass * 9.81 * (1 - R.veh.wf) + 0.5 * 1.225 * (R.veh.ClA || 0) * pace.downforceScale * c.v * c.v * (1 - R.veh.aeroBal) * (1 - clamp(c.rearAeroLoss || 0, 0, 1)));
    const loadSensR = clamp(1 - (R.veh.loadSens || 0) * ((fzRBrk * 0.5 - fzNom4) / fzNom4), 0.65, 1.15);
    const maxFxR = Math.max(80, R.veh.mu0 * (R.veh.rearGripBias || 1.0) * Math.max(0.35, pace.muScale) * surfMu * loadSensR * fzRBrk);
    const latRBrk = Math.abs(c.ayLat || 0) * R.veh.mass * (1 - R.veh.wf) * 0.45;
    const availFxR = Math.sqrt(Math.max(0, maxFxR * maxFxR - latRBrk * latRBrk));
    const maxCmdFxR = R.veh.mass * 9.81 * R.veh.maxBrakeG * Math.max(0.12, 1 - R.veh.brakeBias);
    const brkCapRear = clamp((availFxR / Math.max(1, maxCmdFxR)) * 0.94, 0.32, 1.0);
    const brkCapFF = Math.min(brkCapFront, brkCapRear);
    const tierPrec = clamp((R.tierDepth || 0) / 5, 0, 1);
    const drvBrk = c.drv?.braking ?? 0.6;
    const composure = c.drv?.composure ?? 0.6;
    const drvAgg = c.drv?.aggression ?? 0.55;
    const drvPat = c.drv?.patience ?? 0.6;
    const drvPrec = clamp(((c.drv?.skill ?? .6) + drvBrk + (c.drv?.consistency ?? .6)) / 3, 0.2, 1);
    const prec = 0.45 * tierPrec + 0.55 * drvPrec;
    const brkVar = 1 + ((c.noise || 1) - 1) * 0.6 + (drvBrk - 0.6) * 0.08;
    const trailPress = R.sc > 0 ? 0 : (c._trailPress ?? (c.threat ? 0.45 : 0));
    const overheat = Math.max(0, ((c.tireTemp ?? 0.5) - 0.80) / 0.20);
    const rawPress = (c.mode === 'push' ? 0.09 : 0)
      + overheat * 0.16
      + (c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'DEFENDING' ? 0.08 : 0)
      + trailPress * 0.12;
    const press = rawPress * clamp(1.25 - composure * 0.85, 0.30, 1.25);
    const brkCalm = clamp(1 - (composure * 0.55 + drvBrk * 0.45) * 0.72 + Math.max(0, drvAgg - drvPat) * 0.25, 0.18, 1.15);
    const overshoot = (1 - prec) * (0.24 + press * 1.35) * brkCalm;
    const sat = c.frontSatSmooth;
    let peakBrk = rawDemand * brkVar * clamp(0.90 + prec * 0.065, 0.83, 0.965) * brkCapFF;
    if (press > 0 && rawDemand > 0.65 && (c.in.brk || 0) < 0.25 && c.brkOverT <= 0 && rng() < overshoot * 0.5) {
      c.brkOverT = 0.25;
      c.brkOverAmt = 0.08 + overshoot * 0.14;
    }
    if (c.brkOverT > 0) peakBrk = Math.min(1.0, brkCapRear * 0.96, peakBrk + c.brkOverAmt * brkCapFront * 1.35);
    let brkMod = 1.0;
    if (sat > 0.88) brkMod = Math.min(brkMod, clamp(1 - (sat - 0.88) * (2.0 + prec * 1.2), 0.45, 1.0));
    if (c.wheelLock?.[0] || c.wheelLock?.[1]) brkMod = Math.min(brkMod, 0.72);
    if (c.wheelLock?.[2] || c.wheelLock?.[3]) brkMod = Math.min(brkMod, 0.56);
    // Trail-brake release (avoid double-penalizing when availFxF already cut brkCapFF)
    const latUse = Math.abs(c.alphaF || 0) / Math.max(0.08, R.alphaPeak || 0.14);
    if (latUse > 0.50 && brkCapFF > brkCapStraight * 0.60) {
      brkMod = Math.min(brkMod, clamp(1 - (latUse - 0.50) * 0.78, 0.45, 1.0));
    }
    if ((c.rearSat || 0) > 0.86) brkMod = Math.min(brkMod, clamp(1 - ((c.rearSat || 0) - 0.86) * 3.0, 0.34, 1.0));
    if (Math.abs(c.beta || 0) > 0.10) brkMod = Math.min(brkMod, clamp(1 - (Math.abs(c.beta || 0) - 0.10) * 3.0, 0.32, 1.0));
    // Reserve front lateral friction-circle budget while swerving around an on-track hazard
    if (c.intent === 'AVOIDING' && !c._hazTight && Math.abs((c.tgtSmooth ?? c.d) - c.d) > R.W * 0.35) {
      const swerveU = clamp((Math.abs((c.tgtSmooth ?? c.d) - c.d) - R.W * 0.35) / (R.W * 1.4), 0, 1);
      brkMod = Math.min(brkMod, 1 - 0.28 * swerveU);
    }
    if (grassWheels > 0 && Math.abs(c.beta || 0) > 0.06) {
      brkMod = Math.min(brkMod, clamp(0.70 - Math.abs(c.beta || 0) * 1.2, 0.35, 0.70));
    }
    peakBrk *= brkMod;
    c.inCmd.brk = clamp(peakBrk, 0, 1);
    if (!scCoast && !c._trafficBrakeReq && c.inCmd.brk < 0.14 && vErr > -1.2) {
      c.inCmd.thr = clamp((0.14 - c.inCmd.brk) / 0.14, 0, 1) * (R.openWheel ? 0.10 : 0.22);
    }
  }
  if (c.inCmd.thr > 0 && R.veh.driveBias < 0.5 && c.v > 1) {
    const fzR = (c.fz && (c.fz[2] + c.fz[3]) > 1) ? (c.fz[2] + c.fz[3]) : R.veh.mass * 9.81 * (1 - R.veh.wf);
    const surfMu = c.surface === 'grass' ? 0.42 : c.surface === 'gravel' ? 0.48 : grassWheels >= 2 ? 0.62 : grassWheels === 1 ? 0.78 : c.surface === 'kerb' ? 0.90 : 1;
    const muR = R.veh.mu0 * R.veh.rearGripBias * Math.max(0.35, pace.muScale) * surfMu;
    const maxR = Math.max(100, muR * fzR);
    const latR = Math.abs(c.ayLat || 0) * R.veh.mass * (1 - R.veh.wf);
    const availFx = Math.sqrt(Math.max(0, maxR * maxR - latR * latR)) * (c.mode === 'push' ? 0.96 : 0.88);
    const fMaxDrive = Math.min((R.veh.P0 * pace.powerScale) / Math.max(c.v, 3.0), R.veh.mass * 9.81 * R.veh.maxDriveG * clamp(pace.powerScale, 0.75, 1.4));
    if (fMaxDrive > availFx) {
      c.inCmd.thr = Math.min(c.inCmd.thr, clamp(availFx / fMaxDrive, 0.15, 1));
    }
  }
  const tcSatStart = R.openWheel ? 0.88 : 0.92;
  if (c.inCmd.thr > 0 && (c.rearSat || 0) > tcSatStart) { // traction control, launches included
    const exitErr = c.errT > 0 && c.errKind === 'exit';
    const strActive = Math.abs(c.in.str || 0) > (R.openWheel ? 0.03 : 0.08);
    const tcGain = (strActive ? 0.78 : (R.openWheel ? 0.72 : 0.55)) * (exitErr ? 0.65 : 1);
    const tcFloor = (strActive ? 0.22 : (R.openWheel ? 0.26 : 0.35)) + (exitErr ? 0.18 : 0);
    c.inCmd.thr *= clamp(1 - tcGain * (c.rearSat - tcSatStart) / 0.20, tcFloor, 1);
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
  // Grass-touch survival: brief throttle stabilization guard when wheels drop onto grass on corner exit
  if (c.inCmd.thr > 0 && (grassWheels > 0 || (c._grassGuardT || 0) > 0) && c.v > 6) {
    const absB = Math.abs(c.beta || 0);
    if (grassWheels > 0) {
      const grassCap = clamp(0.36 - (grassWheels >= 2 ? 0.14 : 0) - absB * 1.8, 0.05, 0.36);
      c.inCmd.thr = Math.min(c.inCmd.thr, grassCap);
    } else {
      const recFrac = clamp((c._grassGuardT || 0) / 0.45, 0, 1);
      const recCap = clamp(1.0 - recFrac * (0.55 + absB * 2.0), 0.15, 1.0);
      c.inCmd.thr = Math.min(c.inCmd.thr, recCap);
    }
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
    const sRelNow = sRelOf(G, c.s);
    const inExitChute = c.pitState === 'exit' && sRelNow > G.pit.limitEndS;
    const LdP = inExitChute
      ? Math.max(R.L * 1.8, Math.min(20, c.v * 0.50))
      : Math.max(R.L * 1.05, Math.min(18, c.v * 0.45));
    const sRelLook = sRelOf(G, c.s + LdP);
    const pitTgtD = pitTargetD(R, c, sRelLook);
    const tpP = pose(G, c.s + LdP, pitTgtD);
    const alphaP = wrapA(Math.atan2(tpP.y - c.y, tpP.x - c.x) - c.theta);
    const ppPit = Math.atan2(2 * R.veh.wb * Math.sin(alphaP), LdP) / R.veh.maxSteer;
    const omegaRef = c.v * G.signedK[c.segIdx];
    const betaPit = clamp(c.beta || 0, -0.75, 0.75);
    const slideBlend = c.pitState === 'entry' ? clamp((Math.abs(betaPit) - 0.10) / 0.16, 0, 1) : 0;
    const kBetaPit = c.pitState === 'entry' ? (0.35 + 0.65 * slideBlend) / R.veh.maxSteer : 0.35;
    let strPit = clamp(ppPit * (1 - 0.30 * slideBlend) + kBetaPit * betaPit - 0.14 * ((c.omega || 0) - omegaRef), -1, 1);
    const vSlipLo = Math.min(8, R.veh.vmax * 0.16);
    if (c.pitState === 'entry' && c.v > vSlipLo) {
      const blend = clamp((c.v - vSlipLo) / 5, 0, 1);
      const alphaLim = R.veh.maxSteer * (1 - blend) + (R.alphaPeak * 1.10) * blend;
      const deltaCenter = Math.atan2((c.vLat || 0) + (c.omega || 0) * R.veh.lf, Math.max(c.vLon || 0, 3.0));
      const deltaClamped = clamp(strPit * R.veh.maxSteer, deltaCenter - alphaLim, deltaCenter + alphaLim);
      strPit = clamp(deltaClamped / R.veh.maxSteer, -1, 1);
    }
    c.inCmd.str = strPit;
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
    const stalledInDir = c.recLeg === 0 ? ((c.vLon || 0) <= 0.05 && c.v < 0.35) : ((c.vLon || 0) >= -0.05 && c.v < 0.35);
    if (c.recLegT > 1.8 || (c.recLegT > 0.65 && stalledInDir)) {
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
      const rejoinLim = Math.min(G.hw - R.W * 0.72, G.hw - R.W * 0.5 - 0.35);
      const wantRejoinD = trafficClose ? Math.sign(c.d || 1) * G.hw * 0.82 : lineAt(G, c.s + R.L * 2);
      c.laneOffTgt = clamp(wantRejoinD, -rejoinLim, rejoinLim) - refLineAt(R, c.s);
      c._extTgt = false;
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

// A sustained tow lets a driver anticipate overlap on a straight. Require a
// real speed advantage even on fresh tyres, and give a committed move some
// hysteresis as the car leaves the wake and drag returns.
export function towRunThreshold(c, leader, base, straight, ttc, length) {
  if (!straight || !leader || c.v < 30 || c.braking || leader.braking || c.mode === 'conserve') return base;
  // Don't pull out for a marginal run into a queue with no space to slot in.
  if (leader.ahead && leader.aheadGap < length * 3) return base;
  if (c.intent === 'PEEKING' && c.passSideT > 0 && c.draftT > 0.25 && ttc < 3) return 0.65;
  if (c.draftT < 0.85 || ttc > 2.6) return base;
  const tyreEdge = clamp((leader.wear - c.wear) * 1.5, 0, 0.25);
  return Math.max(0.7, base - 0.24 - tyreEdge - (c.mode === 'push' ? 0.16 : 0));
}

// Forecast two apexes from the actual racing corridor. Only a close pursuer
// scans, at most 3 times/s until a plan sticks. Use unwrapped metres so a
// tactic started on the last bend survives the timing line.
function forecastBattle(R, c, leader, gap, sending) {
  const { G, L, W, veh } = R;
  const horizon = Math.min(G.L * 0.35, Math.max(30 * L, 5 * c.v));
  const stride = Math.max(G.ds, horizon / 80);
  let turn = 0, apex = 0, peak = 0, next = 0, second = 0, peak2 = 0, clear = 0;
  for (let dist = stride; dist <= horizon; dist += stride) {
    const i = idx(G, c.s + dist);
    const k = R.corridorSignedK[i], mag = Math.abs(k);
    if (mag < 0.0045 || G.cn[i] < 0.18) { clear += stride; continue; }
    const sign = Math.sign(k);
    if (!turn) turn = sign;
    if (!next && (sign !== turn || clear > L * 6)) {
      if (peak >= 0.006) next = sign;
      else { turn = sign; peak = 0; }
    }
    if (next) {
      if (sign !== next || (second && clear > L * 6)) break;
      if (mag > peak2) { second = dist; peak2 = mag; }
    } else if (mag > peak) { peak = mag; apex = dist; }
    clear = 0;
  }
  if (peak < 0.006 || apex < L * 3 || apex > c.v * 3.5) return null;
  const linked = peak2 >= 0.006 && second - apex <= Math.max(15 * L, c.v * 2.4);
  const i = idx(G, c.s + apex);
  const exitD = clamp(R.corridorLine[i] - turn * W, -G.hw + W, G.hw - W);
  const entryD = clamp(leader.d + turn * W * 1.45, -G.hw + W, G.hw - W);
  const outsideD = clamp(leader.d - turn * W * 1.45, -G.hw + W, G.hw - W);
  const grip = sampleRoadGrip(R, c.s + apex, exitD);
  const insideGrip = sampleRoadGrip(R, c.s, entryD);
  const wideGrip = sampleRoadGrip(R, c.s, outsideD);
  const apexV = maxCornerSpeedTrig(veh, peak, G.cosBank[i], G.sinBank[i], 0.88 * grip, 0.95);
  const brakeDist = Math.max(0, (c.v * c.v - apexV * apexV) / (2 * maxFollowDecel(R)));
  const timeToBrake = Math.max(0, apex - brakeDist) / Math.max(c.v, 8);
  const projectedGap = gap - (c.v - leader.v) * (timeToBrake + 0.3);
  const progress = c.p * G.L;
  const read = c.rivalReads?.[leader.id];
  const covers = (1 + (read?.covers || 0)) / (2 + (read?.duels || 0));
  const fades = (read?.misses || 0) / (1 + (read?.duels || 0));
  const covered = leader.defT > 0 || leader.intent === 'DEFENDING';
  const patience = c.drv.patience ?? .6;
  const craft = c.drv.skill ?? .6;
  const risk = modeAgg(c) + (sending ? 0.25 : 0);
  // Compare track position in car lengths. An inside run shortens the
  // path but loses exit speed, especially before a long acceleration zone.
  const run = Math.min(2.5, (peak2 >= .006 ? second - apex : horizon - apex) / Math.max(12, apexV));
  const exitLoss = apexV * (1 - Math.sqrt(Math.max(0.75, 1 - peak * W * 1.45)));
  const overlap = 1 - projectedGap / L;
  const attack = overlap + risk * .8 - (covered ? 1 : covers * .45)
    - exitLoss * run / L - (1 - insideGrip) * 8;
  const late = .30 * patience + .2 * craft + fades * .5 + (covered ? .35 : 0)
    + (leader.wear - c.wear) * .4 - (1 - grip) * 8;
  // A rival covering the first apex pays for the tighter radius on exit.
  // Credit that relative gain only in proportion to the chance of a cover.
  const link = linked && next === -turn && (leader.d - outsideD) * turn >= W * 1.2
    ? overlap + .35 * craft + .35 * risk + .4 * covers
      + (covered ? 1 : covers) * Math.min(1, exitLoss * run / L) - (1 - wideGrip) * 8 : -Infinity;
  let kind = 'exit';
  if (link > late && link > attack) kind = 'link';
  else if (attack > late && !covered) kind = 'attack';
  else if (!covered && !R.street && timeToBrake > .42 && covers >= .44 && gap < L * 3
    && (entryD - leader.d) * turn > W && projectedGap > L * 1.2 && craft > .55) kind = 'feint';
  return {
    targetId: leader.id, kind, phase: kind === 'feint' ? 'show' : kind === 'attack' ? 'attack' : 'setup',
    turn, apex: progress + apex, second: linked ? progress + second : 0,
    showUntil: R.t + Math.min(.75, timeToBrake * .72), covered, missed: false, observed: false,
    expires: R.t + 10,
  };
}

function updateBattlePlan(R, c, leader, gap, beside, sending) {
  const metres = c.p * R.G.L;
  let plan = c.battlePlan;
  if (plan && (R.t > plan.expires || metres > (plan.second || plan.apex) + 6 * R.L)) plan = null;
  if (plan) {
    const rival = R.cars[plan.targetId];
    // Keep the same opponent through temporary overlap or lateral separation.
    if (!rival || !onTrack(rival) || rival.done || rival.recState !== 'NORMAL' || rival.spinT > 0
      || rival.p < c.p - R.L / R.G.L || rival.p > c.p + R.L * 7 / R.G.L
      || (leader && leader !== rival && leader.p < rival.p)) return null;
    const toApex = plan.apex - metres;
    plan.covered ||= rival.defT > 0 || rival.intent === 'DEFENDING';
    plan.missed ||= rival.lockT > 0 || rival.offTrack;
    if (toApex <= 0 && !plan.observed) {
      // Count once per encounter, never once per control tick.
      const memory = c.rivalReads ??= [];
      const read = memory[rival.id] ??= { duels: 0, covers: 0, misses: 0 };
      read.duels++;
      if (plan.covered) read.covers++;
      if (plan.missed) read.misses++;
      plan.observed = true;
    }
    if (beside || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE') plan.phase = 'attack';
    else if (toApex < R.L || (c.intent === 'SWITCHBACK' && c.sbPhase === 2)) plan.phase = 'release';
    else if (plan.phase === 'show' && (R.t >= plan.showUntil || plan.covered || c.braking || gap < R.L * 1.6)) {
      plan.phase = 'setup';
    }
    return plan;
  }
  if (!leader || beside || leader.done || leader.offTrack || leader.recState !== 'NORMAL' || leader.spinT > 0
    || leader.p < c.p || gap > R.L * 5 || gap < R.L * 1.1 || c.v < 10 || c.v < leader.v - 2
    || R.G.cn[c.segIdx] > .18 || c.intent === 'SWITCHBACK' || c.intent === 'DEFENDING'
    || R.t < (c.nextBattleScan || 0)) return null;
  c.nextBattleScan = R.t + .35;
  return forecastBattle(R, c, leader, gap, sending);
}

export function think(R, c, act, rng, lim) {
  const G = R.G;
  const sense = perceive(R, c, act, lim);
  const baseLine = refLineAt(R, c.s);
  const cnNow = G.cn[c.segIdx];
  const limping = (c.puncture || 0) > 0 || (c.latGripPen || 0) > 0.22 || Math.max(c.frontAeroLoss || 0, c.rearAeroLoss || 0) > 0.35;
  const cornerShapeBase = c.drv?.cornerShape ?? 0;
  const cornerShape = (c.intent === 'SWITCHBACK' && c.sbPhase === 2)
    ? Math.max(cornerShapeBase, 0.75)
    : cornerShapeBase;
  const kerbWeight = (R.sc <= 0 && !R.oval && !limping) ? clamp(0.85 + 0.15 * modeAgg(c) + cornerShape * 0.10, 0.65, 1.0) : 0;
  const smoothLine = kerbWeight > 0 ? corridorAt(R, c.s, kerbWeight) : baseLine;
  const adaptBias = (R.sc <= 0 && c.adaptD) ? adaptValAt(c.adaptD, G, c.s) : 0;
  const segLo = R.corridorLo ? R.corridorLo[c.segIdx] : -lim;
  const segHi = R.corridorHi ? R.corridorHi[c.segIdx] : lim;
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
    wantD = clamp(wantD, segLo, segHi);
  }
  let A = null, ag = 1e9, lapper = false, haz = null, hg = 1e9; c.threat = false;
  let packNear = 0;
  const hazList = [];
  let trailCar = null, trailGap = 1e9;
  const aSafe = safeBrakeA(R), buf = followBuf(R, c);
  const passScan = c.p < 0.35 ? Math.max(18, R.L * 6) : Math.max(25, R.L * 6, c.v * 2.2);
  const passing = c.intent === 'PEEKING' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'SWITCHBACK';
  const spinScan = Math.max(R.L * 7.0, c.v * 1.65);
  for (const o of act) {
    if (o === c) continue;
    const g = gapOf(R, o, c);
    if (Math.abs(g) <= 25) packNear++;
    const latWin = c.intent === 'SWITCHBACK' ? G.hw * 2.2 : ((g < R.L * 6 || passing) ? R.W * 2.2 : R.W * 1.35);
    if (g > 0 && g < passScan && g < ag && Math.abs(o.d - c.d) < latWin) { A = o; ag = g; }
    if (g > 0 && g < spinScan && isEarlySpinHazard(R, o, c)) {
      hazList.push({ o, g });
      if (g < hg) { haz = o; hg = g; }
    }
    if (g < 0 && g > -R.L * 4) {
      if (o.p > c.p + .5) lapper = true;
      if (o.p < c.p + .5) {
        const tg = -g;
        if (tg < R.L * 2.5) c.threat = true;
        if (tg < trailGap) { trailGap = tg; trailCar = o; }
      }
    }
  }
  const wreckScan = Math.max(R.L * 8, c.v * 1.5);
  for (const o of R.cars) {
    if (!wreckOnTrack(R, o)) continue;
    const g = sGapOf(G, o, c);
    if (g > 0 && g < wreckScan) {
      hazList.push({ o, g });
      if (g < hg) { haz = o; hg = g; }
    }
  }
  c.ahead = A; c.aheadGap = ag;
  c._packNear = packNear;
  if (sense.mirrorThreat) c.threat = true;
  if (R.sc <= 0 && c.threat) {
    const closeAmp = trailGap < R.L * 2.0 ? 0.35 : 0;
    const peekAmp = trailCar && trailCar.intent === 'PEEKING' ? 0.35 : (trailCar && (trailCar.intent === 'ATTACK_INSIDE' || trailCar.intent === 'ATTACK_OUTSIDE') ? 0.20 : 0);
    c._trailPress = clamp(0.40 + closeAmp + peekAmp, 0, 1);
  } else {
    c._trailPress = 0;
  }
  sense.splitAttn = !!(A && (sense.blindL || sense.blindR || sense.mirrorThreat));
  const agg = modeAgg(c);
  const pat = c.drv?.patience ?? .6;
  const skLook = R.corridorSignedK || G.signedK;
  const cnScanDist = Math.max(R.L * 10, c.v * 1.35);
  const kScanDist = Math.max(R.L * 16, c.v * 1.85);
  const scanStep = Math.max(G.ds, R.L * 0.85);
  const nLookSteps = Math.min(44, Math.ceil(kScanDist / scanStep));
  let apex = 0, best = .2, apexDist = R.L * 5, apexIdx = c.segIdx, firstTurnSign = 0, peakCornerK = 0;
  let secondTurnSign = 0, secondApexDist = Infinity;
  for (let k = 1; k <= nLookSteps; k++) {
    const dist = k * scanStep, s = c.s + dist, j = idx(G, s);
    const skj = skLook ? (skLook[j] || 0) : (G.signedK[j] || 0);
    if (!R.oval && Math.abs(skj) > 0.0045) {
      if (firstTurnSign === 0) firstTurnSign = Math.sign(skj);
      else if (Math.sign(skj) !== firstTurnSign && Math.abs(peakCornerK) > 0.006) {
        secondTurnSign = Math.sign(skj);
        secondApexDist = dist;
        break;
      }
      if (Math.abs(skj) > Math.abs(peakCornerK)) {
        peakCornerK = skj;
        apexDist = dist;
        apexIdx = j;
      }
    }
    if (dist <= cnScanDist && G.cn[j] > best) {
      best = G.cn[j];
      if (firstTurnSign === 0) { apexDist = dist; apexIdx = j; apex = lineAt(G, s); }
    }
  }
  if (best > .2 && firstTurnSign !== 0) {
    best = Math.max(best, G.cn[apexIdx]);
    apex = firstTurnSign * Math.max(Math.abs(lineAt(G, apexIdx * G.ds)), G.hw * 0.65);
  }
  // best has a 0.20 floor. Re-arm only after clearing the corner and
  // completing the previous move. On street circuits keep one move per
  // pursuit to avoid repeatedly squeezing the same car against the walls.
  if (!c.threat || (!R.street && best <= .20 && cnNow < .12 && c.defT <= 0)) c.defMoved = false;

  // Sudden-event reaction buffer (bypassed for imminent or fast-closing hazards ahead)
  const hazDv = haz ? Math.max(0, c.v - (haz.v || 0)) : 0;
  const hazTtc = (haz && hazDv > 0.5) ? Math.max(0, hg - R.L) / hazDv : 1e9;
  const imminentHaz = !!(haz && (hg < Math.max(R.L * 4.5, c.v * 0.65) || hazTtc < 1.15));
  if (imminentHaz) {
    c.reactT = 0;
  } else {
    const sudden = haz || (A && (A.lockT > 0 || A.intent === 'DEFENDING'));
    if (sudden && c.intent !== 'AVOIDING' && c.reactT <= 0) {
      const splitLag = sense.splitAttn ? (0.09 - 0.05 * (c.drv?.skill ?? .6)) : 0;
      c.reactT = 0.25 - 0.13 * (c.drv?.skill ?? .6) + splitLag;
    }
  }

  // Check lateral overlap (SIDE_BY_SIDE) + 2D time-to-collision (TTC) avoidance + wall/blind-spot bounds
  let lo = Math.max(sense.wallLo, segLo);
  let hi = Math.min(sense.wallHi, segHi);
  if (sense.blindL) { const bLo = Math.max(lo, Math.min(c.d, sense.blindLo)); if (bLo <= hi) lo = bLo; }
  if (sense.blindR) { const bHi = Math.min(hi, Math.max(c.d, sense.blindHi)); if (bHi >= lo) hi = bHi; }
  let beside = false, besideOpp = null, besideCount = 0, maxBesideGap = 0;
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
      besideCount++;
      if (g > maxBesideGap) maxBesideGap = g;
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
      // Do not lock lateral bounds against an ahead hazard; AVOIDING openGaps chooses the widest safe side around it
      if (g >= besideGap && isEarlySpinHazard(R, o, c)) continue;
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
  c._besideCount = besideCount;
  // Dynamic pack edge margin: keep solo margins tight, pull outside edge inward in dense corner traffic
  // without ever shrinking usable width below what is needed for 2-wide racing.
  const prevCnEdge = G.cn[(c.segIdx - 2 + G.N) % G.N] || 0;
  const inCornerZone = cnNow > 0.12 || best > 0.18 || prevCnEdge > 0.15;
  const denseCorner = packNear >= 2 && (cnNow > 0.16 || best > 0.22);
  const tightTrafficExit = packNear >= 1 && (cnNow > 0.40 || best > 0.48) && (c.intent !== 'CLEAN_AIR' || Math.abs(c.d - baseLine) > R.W * 0.35);
  const maxSafePull = Math.max(0, (G.hw - R.W * 0.5 - 0.22) - Math.max(R.W * 0.5, (sideMargin + R.W * 1.15) * 0.5));
  let packEdgePullRaw = 0;
  if (!R.oval && !R.street && R.sc <= 0 && c.pitState === 'none' && inCornerZone) {
    if (beside || c.intent === 'SIDE_BY_SIDE') {
      packEdgePullRaw = besideCount >= 2 ? 0.45 : (denseCorner ? 0.36 : 0.30);
    } else if (denseCorner) {
      packEdgePullRaw = clamp(0.28 + (packNear - 2) * 0.05, 0.28, 0.42);
    } else if (tightTrafficExit) {
      packEdgePullRaw = 0.30;
    }
    packEdgePullRaw = Math.min(packEdgePullRaw, maxSafePull);
  }
  // Smoothly release pack edge margin over ~0.5s after leaving SIDE_BY_SIDE so cars do not snap outward onto grass on exit
  const packEdgePull = (R.sc > 0 || (packNear === 0 && !beside))
    ? 0
    : Math.min(maxSafePull, Math.max(packEdgePullRaw, Math.max(0, (c._packEdgePull || 0) - 0.04)));
  c._packEdgePull = packEdgePull;
  const tac = tacticalBounds(R, c.s, lim, packEdgePull);
  if (packEdgePull > 0) {
    const packOutCap = Math.max(R.W * 0.5, G.hw - R.W * 0.5 - 0.14 - packEdgePull);
    const packInCap = Math.max(R.W * 0.5, G.hw - R.W * 0.5 - 0.14 - packEdgePull * 0.45);
    if (firstTurnSign > 0) {
      lo = Math.max(lo, -packOutCap);
      hi = Math.min(hi, packInCap);
    } else if (firstTurnSign < 0) {
      hi = Math.min(hi, packOutCap);
      lo = Math.max(lo, -packInCap);
    } else {
      lo = Math.max(lo, -packOutCap);
      hi = Math.min(hi, packOutCap);
    }
    wantD = clamp(wantD, lo, hi);
  }
  // Hairpins: nobody can run further inside than full lock allows, so a car caught there tucks in behind.
  const inLim = R.inMax[idx(G, c.s + R.L * 2)];
  if (inLim > 0) hi = Math.min(hi, inLim); else if (inLim < 0) lo = Math.max(lo, inLim);

  const dv = A ? Math.max(0, c.v - A.v) : 0;
  const ttcA = A && dv > 0.2 ? Math.max(0, ag - R.L) / dv : 1e9;
  const stopDist = dv > 0 ? (dv * dv) / (2 * maxFollowDecel(R)) + dv * 0.20 : 0;
  const owPullPad = R.openWheel ? clamp((c.v - 45) / 40, 0, 1) * (R.L * 1.4 + dv * 0.35) : 0;
  const pullOutGap = Math.max(R.L * 2.8, stopDist + buf + dv * 1.6 + R.L * 1.5 + owPullPad);
  const existingOverlap = !!A && ag <= R.L * 1.05;
  const boldRunArch = c.drv?.arch === 'Late Braker' || c.drv?.arch === 'Aggressive';
  const baseRunDv = clamp(1.48 - agg * 0.58 + pat * 0.24 - (boldRunArch ? 0.20 : 0), 0.72, 1.65);
  // Short ovals have little time to clear another car before the banking.
  const towStraight = best <= 0.20 && cnNow < 0.12 && (!R.oval || G.L > 1600);
  const laneBlocked = !A && (passing || c.intent === 'DRAFTING');
  const prevCn = G.cn[(c.segIdx - 2 + G.N) % G.N] || 0;
  const inCornerOrExit = cnNow > 0.18 || prevCn > 0.22;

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
  c.hazardLift = 0;
  if ((R.debris?.length || R.spills?.length || R.trackEvolution?.dirtRevision) && c.pitState === 'none') {
    const skill = c.drv?.skill ?? 0.6;
    let debScan = clamp(R.L * 5 + c.v * (0.55 + 0.55 * skill), R.L * 6, R.L * 18);
    if (A && Math.abs(A.d - c.d) < R.W * 0.7) debScan = Math.min(debScan, ag + R.L * (1 + skill));
    for (let g = 6; g < debScan; g += 6) {
      if (Math.abs(wrapA(G.ang[idx(G, c.s + g)] - G.ang[c.segIdx])) > 0.48 + skill * 0.4) {
        debScan = g;
        break;
      }
    }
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
      c.hazardLift = (debHeavy ? 0.14 : 0.035) * (0.5 + 0.5 * skill);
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
    } else {
      let worst = 0, patchD = 0;
      for (let i = 0; i < R.spills.length; i++) {
        const sp = R.spills[i], g = sGapOf(G, sp, c);
        if (g <= 0 || g > debScan || Math.abs(sp.d - wantD) > sp.r + R.W * 0.45) continue;
        const risk = sp.amount * (sp.kind === 'oil' ? 1 : sp.kind === 'coolant' ? 0.8 : 0.45);
        if (risk > worst) { worst = risk; patchD = sp.d; }
      }
      if (R.trackEvolution?.dirtRevision) {
        for (let g = 3; g < debScan; g += 5) {
          for (let side = -1; side <= 1; side += 2) {
            const d = wantD + side * R.veh.trackW * 0.5;
            const risk = (0.95 - sampleRoadGrip(R, c.s + g, d)) * 3;
            if (risk > worst) { worst = risk; patchD = d; }
          }
        }
      }
      if (worst > 0.1) {
        c.hazardLift = worst * (0.08 + 0.12 * skill);
        if (!beside && !haz) {
          const side = Math.abs(wantD - patchD) > 0.2 ? Math.sign(wantD - patchD) : (hi - patchD > patchD - lo ? 1 : -1);
          wantD = clamp(wantD + side * R.W * worst * skill, lo, hi);
        }
      }
    }
  }

  if (R._launchGateS === undefined) {
    let t1S = G.L;
    for (let i = 1; i < G.N; i++) {
      if (G.cn[i] > 0.25) { t1S = i * G.ds; break; }
    }
    R._launchGateS = Math.min(G.L * 0.35, R.street ? 320 : clamp(t1S - 146, 90, 320));
  }
  const launchClear = c.p * G.L >= R._launchGateS;
  const curbMargin = (R.street ? 0.15 : 0.25) + packEdgePull * 0.45;
  const tarmacLim = R.oval ? lim : Math.max(0.5, G.hw - R.W * 0.5 - curbMargin);
  const chicHere = R.chicaneFactor ? Math.min(R.chicaneFactor[c.segIdx] ?? 1, R.chicaneFactor[apexIdx] ?? 1) : 1;
  const tightBottleneck = !R.oval && (best > 0.42 || cnNow > 0.38 || chicHere < 0.96 || (c._brakeCurveReq && G.cn[apexIdx] > 0.42));
  let aheadAlreadyTwoWide = false;
  if (A && tightBottleneck) {
    for (const o of act) {
      if (o === c || o === A) continue;
      if (Math.abs(gapOf(R, o, A)) < R.L * 1.5 && Math.abs(o.d - A.d) < R.W * 4.5) {
        aheadAlreadyTwoWide = true;
        break;
      }
    }
  }
  // Only lock out a 3rd car diving into an already 2-wide pair; allow legitimate 2-wide braking battles
  const bottleneck3Wide = tightBottleneck && (aheadAlreadyTwoWide || besideCount >= 2);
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
  const apexK = (!R.oval && skArr) ? (peakCornerK || skArr[apexIdx] || 0) : 0;
  const turnK = firstTurnSign !== 0 ? peakCornerK : (Math.abs(vortexK) >= Math.abs(apexK) ? vortexK : apexK);
  const insideSign = firstTurnSign || Math.sign((!R.oval && Math.abs(turnK) > 0.002) ? turnK : (apex || baseLine || 1));
  const insideTarmacGap = A ? (insideSign > 0 ? (tarmacLim - A.d) : (A.d + tarmacLim)) : Infinity;
  const vortexTurnSign = (vortexCn > 0.22 || Math.abs(vortexK) > 0.006) ? Math.sign(vortexK) : 0;
  const atTurnInZone = cnNow > 0.18 || apexDist < Math.max(R.L * 5.2, c.v * 0.62);
  const vortexCorner = !R.oval && atTurnInZone && vortexTurnSign !== 0 && vortexTurnSign === insideSign;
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
  const safeBattle = launchClear && !R.sc && !R.vsc && !inLocalYellow && !lapper && !limping && !(c.spinT > 0)
    && !haz && !debHaz && !c.pitReq && c.pitState === 'none' && !c.offTrack && c.recState === 'NORMAL'
    && !c.done && !bottleneck3Wide && twoWideFits && !R.hazardZones?.length;
  // An explicit order can take a marginal run earlier, but still requires
  // a positive speed advantage, a reachable overlap and a free lane.
  const sending = safeBattle && c.sendItT > 0 && !c.sendItCommitted && A && !A.done
    && !beside && (towStraight || !doorClosing) && !highLatLoad && !A.offTrack && A.p > c.p && !A.spinT
    && A.recState === 'NORMAL' && !(A.ahead && A.aheadGap < R.L * 2.5);
  const runDv = towRunThreshold(c, A, baseRunDv, towStraight, ttcA, R.L);
  const minRunDv = sending && towStraight && !c.braking && !A.braking && ttcA < 3 ? Math.max(.60, runDv - .35) : runDv;
  const tToTurnIn = best > 0.22 ? Math.max(0.15, (apexDist - R.L * 1.5) / Math.max(c.v, 10)) : 0;
  const canCloseBeforeTurnIn = best <= 0.22 || (ag - dv * tToTurnIn <= R.L * (1.25 + agg * 0.45));
  const realRun = !!A && dv >= minRunDv && canCloseBeforeTurnIn && (ag <= pullOutGap || ttcA <= 2.2 + agg * 0.4);
  const closing = realRun || existingOverlap;
  c.battlePlan = safeBattle && !R.oval && c.mode !== 'conserve'
    ? updateBattlePlan(R, c, A, ag, beside, sending) : null;
  const plan = A && c.battlePlan?.targetId === A.id ? c.battlePlan : null;
  const setup = plan?.phase === 'setup' && (!firstTurnSign || plan.turn === insideSign);
  const release = plan?.phase === 'release';
  const threatPeekInside = !!(trailCar && trailGap < R.L * 3.0 && (
    (trailCar.intent === 'PEEKING' && (trailCar.d * insideSign > c.d * insideSign - R.W * 0.25 || trailCar.passSide === insideSign))
    || trailCar.intent === 'ATTACK_INSIDE'
  ));
  const startSwitchback = (preferWideEntry) => {
    const beforeApex = best > 0.20 && cnNow < best * 0.82 && apexDist > R.L * 1.8;
    const defInsideOrDeep = A && (A.intent === 'DEFENDING' || A.defT > 0 || A.d * insideSign > -R.W * 0.25);
    if (preferWideEntry || (beforeApex && defInsideOrDeep)) {
      const wideGoal = -insideSign * lim;
      const alt = pickPassLane(R, c, act, A, ag, lim, wideGoal, wantD);
      const sbWideLim = Math.min(lim * 0.76, G.hw - R.W * 0.85);
      const wideD = alt && (alt.side === -insideSign || Math.sign(alt.d) === -insideSign)
        ? clamp(alt.d, -sbWideLim, sbWideLim)
        : clamp(-insideSign * sbWideLim, tac.lo, tac.hi);
      if (alt || laneClear(R, c, act, wideD, -R.L * 1.0, ag + R.L * 1.5, A)) {
        c.intent = 'SWITCHBACK';
        c.sbPhase = 1;
        c.sbInside = insideSign;
        wantD = wideD;
        c.passSide = alt ? alt.side : -insideSign;
        c.passSideT = 0.75 + rng() * 0.35;
        return true;
      }
    }
    const altIn = pickPassLane(R, c, act, A, ag, lim, insideSign * lim, wantD);
    if (altIn) {
      c.intent = 'SWITCHBACK';
      c.sbPhase = 2;
      c.sbInside = insideSign;
      wantD = altIn.d;
      if (c.passSide !== altIn.side || c.passSideT <= 0) {
        c.passSide = altIn.side;
        c.passSideT = 0.9 + rng() * 0.55;
      }
      return true;
    }
    return false;
  };
  const stepSwitchback = () => {
    const sbIn = c.sbInside || insideSign;
    const sbInsideGap = A ? (sbIn > 0 ? (tarmacLim - A.d) : (A.d + tarmacLim)) : Infinity;
    if (!c.sbPhase) c.sbPhase = (best > 0.20 && cnNow < best * 0.82 && apexDist > R.L * 1.8) ? 1 : 2;
    if (c.sbPhase === 1) {
      const kHere = R.kLocal ? (R.kLocal[c.segIdx] || 0) : 0;
      const atApexOrPeak = (cnNow >= 0.78 && cnNow >= best * 0.92)
        || (kHere > 0.012 && cnNow >= 0.35 && (cnNow >= best * 0.92 || (R.kSlope && R.kSlope[c.segIdx] < -0.01)))
        || (apexDist <= R.L * 1.6 && cnNow >= 0.28);
      const defWashingWide = cnNow > 0.16 && (
        (A.d * sbIn < 0.25 * R.W && latVA * (-sbIn) > 0.35)
        || (A.v < c.v * 0.90 && sbInsideGap >= R.W * 1.25)
      );
      if (atApexOrPeak || defWashingWide) {
        c.sbPhase = 2;
        c.passSide = sbIn;
        c.passSideT = 0.95;
      }
    }
    if (c.sbPhase === 1) {
      const sbWideLim = Math.min(lim * 0.76, G.hw - R.W * 0.85);
      const passWide = pickPassLane(R, c, act, A, ag, lim, -sbIn * sbWideLim, wantD);
      if (passWide && (passWide.side === -sbIn || Math.sign(passWide.d) === -sbIn)) {
        wantD = clamp(passWide.d, -sbWideLim, sbWideLim);
        c.passSide = passWide.side;
      } else {
        const wideHold = clamp(-sbIn * sbWideLim, tac.lo, tac.hi);
        if (laneClear(R, c, act, wideHold, -R.L * 1.0, ag + R.L * 1.5, A)) {
          wantD = wideHold;
          c.passSide = -sbIn;
        } else {
          c.intent = 'DRAFTING';
          c.sbPhase = 0; c.sbInside = 0;
          c.intentT = 0; c.passSide = 0; c.passSideT = 0;
          c.back = Math.max(c.back, 0.24);
          wantD = clamp(A.d + clamp(c.wanderD * 0.5, -R.W * 0.5, R.W * 0.5), -tarmacLim, tarmacLim);
        }
      }
    } else {
      // Phase 2: cut back to +apex (V-line exit) underneath the defender onto the straight
      const passIn = pickPassLane(R, c, act, A, ag, lim, sbIn * lim, wantD);
      const apexCutD = clamp(sbIn * lim * 0.82, tac.lo, tac.hi);
      if (passIn && (passIn.side === sbIn || Math.sign(passIn.d) === sbIn)) {
        wantD = clamp(passIn.d + sbIn * R.W * 0.20, tac.lo, tac.hi);
        c.passSide = passIn.side;
      } else if ((sbInsideGap >= R.W * 1.15 || ag > R.L * 1.05) && laneClear(R, c, act, apexCutD, -R.L * 1.0, Math.max(R.L * 0.8, ag - R.L * 0.2), A)) {
        wantD = apexCutD;
        c.passSide = sbIn;
      } else if (passIn) {
        wantD = passIn.d;
        c.passSide = passIn.side;
      } else {
        c.intent = 'DRAFTING';
        c.sbPhase = 0; c.sbInside = 0;
        c.intentT = 0; c.passSide = 0; c.passSideT = 0;
        c.back = Math.max(c.back, 0.22);
        wantD = clamp(A.d + clamp(c.wanderD * 0.5, -R.W * 0.5, R.W * 0.5), -tarmacLim, tarmacLim);
      }
      if (c.intent === 'SWITCHBACK' && cnNow < 0.10 && best <= 0.20 && ag > R.L * 1.6) {
        c.sbPhase = 0; c.sbInside = 0;
        c.intent = 'CLEAN_AIR';
      }
    }
  };
  const trailDv = trailCar ? (trailCar.v - c.v) : 0;
  const realDefThreat = !!(trailCar && trailGap < R.L * 3.5 && (
    trailDv > 1.5
    || (threatPeekInside && trailDv > 0 && (trailCar.d - c.d) * insideSign > R.W * .4 && !c.braking)
    || trailCar.intent === 'ATTACK_INSIDE'
    || trailCar.intent === 'ATTACK_OUTSIDE'
  ));
  const canDefendNow = c.threat && realDefThreat && best > 0.22 && (!A || ag > R.L * 3.5);
  const wakeForDefense = canDefendNow && threatPeekInside && !c.defMoved && (c.intent === 'CLEAN_AIR' || c.intent === 'DRAFTING');
  const wakeForSwitchback = c.intent === 'PEEKING' && A && (A.intent === 'DEFENDING' || A.defT > 0) && best > 0.22 && ag < R.L * 3.2;
  // Detect jammed inside arc in tight corners/hairpins (2+ slow cars bunched on the inside half)
  let insideQueue = 0;
  if (!R.oval && R.sc <= 0 && (best > 0.35 || cnNow > 0.30)) {
    const qScan = Math.max(R.L * 8, c.v * 1.4);
    for (const o of act) {
      if (o === c) continue;
      const go = gapOf(R, o, c);
      if (go > 0 && go < qScan && o.d * insideSign > -R.W * 0.15 && o.v < Math.max(22, c.v * 0.92)) {
        insideQueue++;
      }
    }
  }
  const hairpinJammed = insideQueue >= 2;
  // The outside of the first bend becomes the inside of the next. Keep
  // that side through the direction change while the lane remains clear.
  const passApexGoal = hairpinJammed ? -insideSign * lim * .85
    : plan?.kind === 'link' ? -plan.turn * lim * .85
    : (apex || (firstTurnSign !== 0 ? firstTurnSign * lim * 0.75 : 0));
  const openPass = () => bottleneck3Wide ? null
    : pickPassLane(R, c, act, A, ag, lim, passApexGoal, wantD, sending ? lo : -Infinity, sending ? hi : Infinity);
  c._hazTight = false;
  c._hazDist = hg;
  c._hazGapW = G.hw * 2;
  if (haz && (c.reactT <= 0 || imminentHaz)) {
    // Build merged blocked intervals across ALL visible hazards using rotated yaw footprints
    const blocked = [];
    for (let hiIdx = 0; hiIdx < hazList.length; hiIdx++) {
      const ho = hazList[hiIdx].o;
      const hgap = hazList[hiIdx].g;
      const vsH = (ho.vx || 0) * txC + (ho.vy || 0) * tyC;
      const latVH = (ho.vx || 0) * nxC + (ho.vy || 0) * nyC;
      const ttcH = Math.min(Math.max(0, hgap - R.L) / Math.max(2, vsC - vsH), 0.6);
      const hazD = clamp(ho.d + latVH * ttcH, -G.hw, G.hw);
      const clr = carLatHalfW(R, ho) + R.W * 0.5 + R.W * 0.50;
      blocked.push([hazD - clr, hazD + clr]);
    }
    blocked.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (let bi = 0; bi < blocked.length; bi++) {
      const iv = blocked[bi];
      if (!merged.length || iv[0] > merged[merged.length - 1][1]) merged.push([iv[0], iv[1]]);
      else if (iv[1] > merged[merged.length - 1][1]) merged[merged.length - 1][1] = iv[1];
    }
    // Extract open intervals inside [evLo, evHi] (respecting walls and adjacent overlapped cars when feasible)
    const evLo = lo <= hi ? Math.max(-lim, lo) : -lim;
    const evHi = lo <= hi ? Math.min(lim, hi) : lim;
    const extractOpen = (bLo, bHi) => {
      const gaps = [];
      let cur = bLo;
      for (let mi = 0; mi < merged.length; mi++) {
        if (merged[mi][0] > cur) gaps.push([cur, Math.min(bHi, merged[mi][0])]);
        cur = Math.max(cur, merged[mi][1]);
        if (cur >= bHi) break;
      }
      if (cur < bHi) gaps.push([cur, bHi]);
      return gaps;
    };
    let openGaps = extractOpen(evLo, evHi);
    if (!openGaps.length && (evLo > -lim || evHi < lim)) openGaps = extractOpen(-lim, lim);
    const holdSide = R.t < (c.avoidUntilT || 0) ? (c.avoidSide || 0) : 0;
    const hazRefD = clamp(haz.d || 0, -G.hw, G.hw);
    if (openGaps.length) {
      let bestGap = openGaps[0], bestGapScore = -1e9;
      for (let gi = 0; gi < openGaps.length; gi++) {
        const gLo = openGaps[gi][0], gHi = openGaps[gi][1], w = gHi - gLo;
        const gMid = (gLo + gHi) * 0.5;
        const gSide = Math.sign(gMid - hazRefD) || 1;
        const clampedD = clamp(c.d, gLo, gHi);
        let score = w * 1.4 - Math.abs(clampedD - c.d) * 0.55;
        if (holdSide !== 0 && gSide === holdSide && w >= R.W * 0.35) score += R.W * 1.25;
        if (score > bestGapScore) { bestGapScore = score; bestGap = openGaps[gi]; }
      }
      const gLo = bestGap[0], gHi = bestGap[1], gW = gHi - gLo;
      const pad = Math.min(R.W * 0.25, gW * 0.3);
      const prefD = clamp(c.d + (c.drv?.lineBias || 0) * G.hw * 1.5, gLo + pad, gHi - pad);
      const midD = (gLo + gHi) * 0.5;
      wantD = gW < R.W * 0.5 ? midD : prefD + (midD - prefD) * 0.22;
      c._hazGapW = gW;
      // Note: blocked[] already includes carLatHalfW + 1.0 * R.W, so only tiny residual gaps are physically tight
      if (gW < R.W * 0.25) c._hazTight = true;
      c.avoidSide = Math.sign(midD - hazRefD) || c.avoidSide || 1;
      c.avoidUntilT = R.t + 0.90;
    } else {
      // Completely blocked across [-lim, lim]: hug the side with most clearance to nearest hazard and brake smoothly
      const hazD = clamp(haz.d, -lim, lim);
      const leftClr = Math.abs(-lim - hazD), rightClr = Math.abs(lim - hazD);
      const pickRight = holdSide !== 0 && Math.abs(rightClr - leftClr) < R.W * 0.6 ? (holdSide > 0) : (rightClr >= leftClr);
      wantD = pickRight ? lim : -lim;
      c.avoidSide = pickRight ? 1 : -1;
      c.avoidUntilT = R.t + 0.90;
      c._hazGapW = 0;
      c._hazTight = true;
    }
    c.intent = 'AVOIDING';
    c.intentT = 0.22;
  } else if (beside) {
    const oppSpace = besideOpp ? (c.d >= besideOpp.d ? (tac.hi - besideOpp.d) : (besideOpp.d - tac.lo)) : Infinity;
    const tuckYieldGap = R.L * clamp(0.36 + agg * 0.38 + (boldRunArch ? 0.10 : 0) - pat * 0.14, 0.28, 0.85);
    const oppGap = besideOpp ? gapOf(R, besideOpp, c) : 0;
    const skHere = skArr ? (skArr[c.segIdx] || 0) : (G.signedK[c.segIdx] || 0);
    const approachingSecondApex = !R.oval && chicHere < 0.96 && cnNow > 0.35
      && ((secondTurnSign !== 0 && secondApexDist < R.L * 8) || (firstTurnSign !== 0 && Math.abs(skHere) > 0.008 && Math.sign(skHere) !== firstTurnSign));
    const nextTurnSign = approachingSecondApex ? (secondTurnSign || firstTurnSign) : 0;
    const isOutsideForSecond = nextTurnSign !== 0 && besideOpp && (c.d * nextTurnSign < besideOpp.d * nextTurnSign);
    const lostOverlapBeforeSecond = approachingSecondApex && isOutsideForSecond && oppGap > R.L * 0.58;
    const threeWideYield = besideCount >= 2 && (tightBottleneck || c._brakeCurveReq) && maxBesideGap > R.L * 0.12;
    if (R.sc <= 0 && besideOpp && ((oppGap > tuckYieldGap && oppSpace < R.W * 1.12) || lostOverlapBeforeSecond || threeWideYield)) {
      // Tuck-in yield: lift to drop behind while preserving lateral clearance until clear
      c.intent = 'DRAFTING';
      c.passSide = 0; c.passSideT = 0;
      c.back = Math.max(c.back, threeWideYield ? 0.35 : (lostOverlapBeforeSecond ? 0.28 : 0.20));
      if (sbsLo <= sbsHi) wantD = clamp(wantD, Math.max(lo, sbsLo), Math.min(hi, sbsHi));
      else wantD = clamp(c.d, lo, hi);
    } else {
      c.intent = 'SIDE_BY_SIDE';
      c.intentT = 0.28;
      // Constrain target lateral offset to this car's own lane so neither car cuts across into the other
      if (sbsLo <= sbsHi) wantD = clamp(wantD, Math.max(lo, sbsLo), Math.min(hi, sbsHi));
      else wantD = clamp(c.d, lo, hi);
    }
  } else if (lapper && R.sc <= 0 && R.vsc <= 0) {
    const yieldSign = sense.lapperSide ? -sense.lapperSide : (baseLine > 0 ? -1 : 1);
    wantD = yieldSign * lim * .9; // blue flag: yield away from the approaching lapper
    c.intent = 'CLEAN_AIR';
  } else if (R.sc > 0 || R.vsc > 0 || inLocalYellow) {
    c.intent = 'CLEAN_AIR'; // no overtaking under safety car, VSC, or local yellow
    if (R.sc > 0 || R.vsc > 0) { c.diveT = 0; c.passSide = 0; c.passSideT = 0; }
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
  } else if (c.intent === 'ATTACK_INSIDE' && A && ((ag > R.L * 0.45 && doorClosing) || (vortexBlocked && insideTarmacGap < R.W * 1.30) || (bottleneck3Wide && ag > R.L * 0.45) || (tightBottleneck && ag > R.L * 1.50))) {
    // Early "door closing" / vortex-of-danger / 3-wide bottleneck abort: runs even during brakingHold before overlap is established
    c.diveT = 0;
    c.intentT = 0;
    c.passSide = 0; c.passSideT = 0;
    if (!startSwitchback(true)) {
      c.intent = 'DRAFTING';
      c.back = Math.max(c.back, 0.30);
      wantD = clamp(A.d + clamp(c.wanderD * 0.4, -R.W * 0.4, R.W * 0.4), -tarmacLim, tarmacLim);
    }
  } else if (c.intent === 'SWITCHBACK' && A && (c.sbPhase > 0) && ag < R.L * 4.5 && (best > 0.20 || cnNow > 0.12) && !(ag > R.L * 3.5 && c.v < A.v - 0.5)) {
    // Active two-phase switchback: stay committed through Phase 1 (wide setup) -> Phase 2 (inside cutback)
    stepSwitchback();
  } else if (!brakingHold && (c.intentT <= 0 || laneBlocked || (realRun && ((sending && (c.intent === 'PEEKING' || !passing)) || (release && !passing))) || wakeForDefense || wakeForSwitchback || (c.intent === 'PEEKING' && best > 0.22 && A && (closing || ag < R.L * 1.8)) || (launchClear && (c.intent === 'CLEAN_AIR' || c.intent === 'DRAFTING') && realRun))) {
    c.intentT = 0.85 + rng() * 0.55;
    if (canDefendNow && (c.defT > 0 || !c.defMoved)) {
      const peekInsideBoost = threatPeekInside ? 0.35 : 0;
      const defChance = clamp(agg * (0.35 + c.st.craft * 0.35) + peekInsideBoost, 0, 0.92);
      if (!c.defMoved && c.defT <= 0 && rng() < defChance) {
        c.defSide = insideSign;
        c.defT = 1.6;
        c.defMoved = true;
      }
      if (c.defT > 0) {
        wantD = clamp(c.defSide * lim * .72, tac.lo, tac.hi);
        c.intent = 'DEFENDING';
      } else {
        c.intent = 'CLEAN_AIR';
      }
    } else if (A && ag < passScan) {
      const leadDefendingInside = A.intent === 'DEFENDING' || A.defT > 0
        || (best > 0.25 && cnNow < best * 0.85 && A.d * insideSign > R.W * 0.45 && Math.abs(A.d - baseLine) > R.W * 0.65);
      const leadSlowInBend = inCornerOrExit && ag < R.L * 3.0
        && (dv >= 2.2 || (A.v < c.v * 0.93 && c.v > 10) || A.lockT > 0 || A.errT > 0);
      if ((leadDefendingInside && best > .22 && ag < R.L * 3.0 && (dv >= 1.0 || A.intent === 'DEFENDING' || A.defT > 0)) || leadSlowInBend) {
        if (!startSwitchback(false)) {
          c.intent = 'DRAFTING';
          wantD = A.d + clamp(c.wanderD * 0.5, -R.W * 0.5, R.W * 0.5);
        }
      } else if ((launchClear && (realRun || existingOverlap)) || (hairpinJammed && ag < R.L * 5.0)) {
        // Evaluate open passing lanes BEFORE clamping speed; hold committed lane with hysteresis timer
        const pass = openPass();
        if (pass) {
          wantD = pass.d;
          if (c.passSide !== pass.side || c.passSideT <= 0) {
            c.passSide = pass.side;
            c.passSideT = 0.9 + rng() * 0.6;
          }
          const nextIntent = best <= .22 ? 'PEEKING' : (pass.side === insideSign ? 'ATTACK_INSIDE' : 'ATTACK_OUTSIDE');
          if (nextIntent === 'ATTACK_INSIDE') {
            const canAttackInside = closing || ag < R.L * 0.85;
            // Project overlap to braking-zone entry using true physics corner speed at apexIdx
            const kApexEst = Math.max(1e-4, R.kLocal[apexIdx] || Math.abs(peakCornerK) || 0.012);
            const vApexRef = Math.min(c.v, maxCornerSpeedTrig(R.veh, kApexEst, G.cosBank[apexIdx] || 1, G.sinBank[apexIdx] || 0, 0.88, 0.95, R.veh.vmax));
            const vApexInside = vApexRef * 0.92;
            const aBrkEst = Math.max(7.5, Math.min(R.veh.maxBrakeG || 2.0, (R.veh.mu0 || 1.5) * 1.15) * 9.81 * 0.78);
            const brkZoneLen = c.v > vApexInside ? Math.max(0, (c.v * c.v - vApexInside * vApexInside) / (2 * aBrkEst)) : 0;
            const brakeEntryDist = ((c.in.brk || 0) > 0.15 || c._brakeCurveReq) ? 0 : Math.max(0, apexDist - brkZoneLen);
            const extraInsideBrk = Math.max(0, (vApexRef * vApexRef - vApexInside * vApexInside) / (2 * aBrkEst));
            const dsAtBrakeEntry = ag - Math.max(0, dv) * (brakeEntryDist / Math.max(c.v, 8)) + extraInsideBrk * 0.25;
            // Measure post-corner straight length to prioritize exit setup for patient/high-skill drivers
            let postStraightLen = 0;
            const postStep = Math.max(10, R.L * 2.5);
            let exitedBend = false;
            for (let pi = 1; pi <= 15; pi++) {
              const pCn = G.cn[idx(G, c.s + apexDist + R.L * 2 + postStep * pi)];
              if (!exitedBend) {
                if (pCn <= 0.18) exitedBend = true;
                else if (pi >= 4) break;
              }
              if (exitedBend) {
                if (pCn <= 0.16) postStraightLen += postStep;
                else break;
              }
            }
            const skill = c.drv?.skill ?? 0.6;
            const isLateBraker = c.drv?.arch === 'Late Braker';
            const boldArch = isLateBraker || c.drv?.arch === 'Aggressive' || c.drv?.arch === 'Rookie';
            const fastStraightFollows = postStraightLen >= Math.max(85, R.L * 18);
            const exitDeferScore = pat * 0.55 + skill * 0.35 - agg * 0.35 - (boldArch ? 0.28 : 0);
            const deferForExit = !sending && dsAtBrakeEntry > R.L * 1.05
              && ((fastStraightFollows && exitDeferScore > 0.26) || (setup && plan.kind !== 'link'));
            const rawCleanCap = R.L * (1.15 + (isLateBraker ? 0.35 : 0) + agg * 0.25);
            const rawBorderCap = R.L * (1.85 + (isLateBraker ? 0.45 : 0) + agg * 0.35);
            const cleanBrkCap = tightBottleneck ? Math.min(rawCleanCap, R.L * 1.50) : rawCleanCap;
            const borderBrkCap = tightBottleneck ? Math.min(rawBorderCap, R.L * 1.50) : rawBorderCap;
            const cleanInside = !bottleneck3Wide && canAttackInside && !deferForExit && !vortexBlocked && dsAtBrakeEntry <= cleanBrkCap && insideTarmacGap >= R.W * 1.16;
            const lungeRisk = clamp(agg * 0.60 + (1 - pat) * 0.32 + (isLateBraker ? 0.28 : boldArch ? 0.20 : 0) + (sending ? .32 : 0) - 0.26, 0, 0.92);
            const borderlineInside = !bottleneck3Wide && canAttackInside && !deferForExit && !vortexBlocked && dsAtBrakeEntry <= borderBrkCap && insideTarmacGap >= R.W * 1.12 && rng() < lungeRisk;
            if (cleanInside || borderlineInside) {
              c.intent = 'ATTACK_INSIDE';
              wantD = clamp(wantD, -tarmacLim, tarmacLim);
            } else if (best > 0.22 && (leadDefendingInside || leadSlowInBend) && startSwitchback(true)) {
              // Deferred lunge into wide-entry switchback setup against a defending/slow car
            } else {
              if (best <= 0.22 && dv >= 1.5 && ag < R.L * 3.5) {
                c.intent = 'PEEKING';
                wantD = pass.d;
              } else {
                c.passSide = 0; c.passSideT = 0;
                c.intent = best > 0.22 ? 'CLEAN_AIR' : 'DRAFTING';
                if (c.intent === 'DRAFTING') wantD = clamp(A.d + clamp(c.wanderD * 0.4, -R.W * 0.4, R.W * 0.4), tac.lo, tac.hi);
              }
            }
          } else if (!straightBraking || hairpinJammed || nextIntent === 'PEEKING') {
            if (nextIntent === 'PEEKING' && ag >= R.L * 3.6 && dv < 3.0) {
              // Stay tucked in slipstream until close enough to pull fully out into pass.d
              c.intent = 'DRAFTING';
              c.passSide = 0; c.passSideT = 0;
              wantD = clamp(A.d + clamp(c.wanderD * 0.3, -R.W * 0.3, R.W * 0.3), tac.lo, tac.hi);
            } else {
              c.intent = nextIntent;
            }
          }
        } else {
          c.intent = 'DRAFTING';
          wantD = A.d + clamp(c.wanderD * 0.5, -R.W * 0.5, R.W * 0.5);
        }
        if (!R.oval && !bottleneck3Wide && c.diveCool <= 0 && best > .32 && ag < R.L * 2.2 && G.cn[idx(G, c.s + R.L * 3)] > .25 && c.mode !== 'conserve' && c.diveT <= 0) {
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
    } else {
      c.intent = 'CLEAN_AIR';
    }
  } else if (c.intent === 'DEFENDING' && c.defT > 0) {
    if (!c.threat || !trailCar || trailGap > R.L * 3.5 || (trailDv < 0.5 && trailCar.intent !== 'ATTACK_INSIDE' && trailCar.intent !== 'ATTACK_OUTSIDE' && trailCar.intent !== 'SWITCHBACK')) {
      c.defT = 0;
      c.intent = 'CLEAN_AIR';
    } else {
      wantD = clamp(c.defSide * lim * .72, tac.lo, tac.hi);
    }
  } else if (c.intent === 'DRAFTING' && A) {
    if (!bottleneck3Wide && hairpinJammed && ag < R.L * 5.0) {
      const outD = clamp(-insideSign * lim * 0.78, tac.lo, tac.hi);
      if (laneClear(R, c, act, outD, -R.L * 1.0, ag + R.L * 1.5, A)) {
        c.intent = 'ATTACK_OUTSIDE';
        c.passSide = -insideSign;
        c.passSideT = 0.85;
        wantD = outD;
      } else if (cnNow > 0.16) {
        c.intent = 'CLEAN_AIR';
      }
    } else if (cnNow > 0.16 || best > 0.22) {
      // Follow the optimal racing line into and through corners instead of peeking off-line
      c.intent = 'CLEAN_AIR';
    } else {
      wantD = clamp(A.d + clamp(c.wanderD * 0.30, -R.W * 0.3, R.W * 0.3), -lim, lim);
    }
  } else if (c.intent === 'SWITCHBACK' && A) {
    stepSwitchback();
  } else if ((c.intent === 'PEEKING' || c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE') && A) {
    const peekTurnIn = c.intent === 'PEEKING' && (
      (dv < (minRunDv < baseRunDv ? minRunDv : 1.2) && ag > R.L * 1.15)
      || (best > 0.22 && (!canCloseBeforeTurnIn || (c.in.brk || 0) > 0.10 || c._brakeCurveReq || apexDist < R.L * 5.0 || cnNow > 0.12))
    );
    const stalledOutside = c.intent === 'ATTACK_OUTSIDE' && !hairpinJammed && dv < 0.8 && ag > R.L * 1.25 && best <= 0.22;
    if (peekTurnIn || stalledOutside) {
      c.intent = (cnNow > 0.12 || best > 0.22) ? 'CLEAN_AIR' : 'DRAFTING';
      c.intentT = 0;
      c.passSide = 0; c.passSideT = 0;
    } else {
      const pass = openPass();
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
  }
  // A feint must be visible to the leader before it can draw a cover.
  // Only move the requested line, never the physical car or its grip.
  if (plan && !beside && !brakingHold && !highLatLoad && !canDefendNow && ag > R.L * 1.3 &&
      (c.intent === 'DRAFTING' || c.intent === 'CLEAN_AIR' || c.intent === 'PEEKING')) {
    if (plan.phase === 'show' && !(sending && realRun) && !c._brakeCurveReq && !doorClosing && ttcA > 1) {
      const showD = A.d + plan.turn * R.W * .82;
      if (showD > tac.lo && showD < tac.hi && laneClear(R, c, act, showD, -R.L, ag + R.L, A)) {
        wantD = showD;
        c.intent = 'PEEKING';
        c.intentT = .12;
      } else plan.phase = 'setup';
    } else if (setup && !realRun && c.intent !== 'PEEKING' && cnNow < .3) {
      // Give up a fraction of entry speed to open the radius on exit.
      // The normal occupancy checks, lane smoothing and traffic braking
      // still have final authority. Widen only before turning in.
      const wide = clamp(baseLine - plan.turn * R.W * .55, tac.lo, tac.hi);
      if (laneClear(R, c, act, wide, -R.L, ag + R.L, A)) wantD = wide;
    }
  }
  if (c.intent !== 'SWITCHBACK') { c.sbPhase = 0; c.sbInside = 0; }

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
        // Clamp safe corridor inside asphalt/wall bounds so cars stay on track while passing recovery zones
        const corrBoundLo = Math.max(sense.wallLo, -lim);
        const corrBoundHi = Math.min(sense.wallHi, lim);
        const safeLo = clamp(hz.safeLo, corrBoundLo, corrBoundHi);
        const safeHi = clamp(hz.safeHi, corrBoundLo, corrBoundHi);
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
  const passingNow = c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE'
    || (c.intent === 'PEEKING' && realRun && c.passSideT > 0 && (sending || plan?.phase !== 'show'))
    || (c.intent === 'SWITCHBACK' && c.sbPhase === 2 && dv > .5);
  if (passingNow && A && Math.abs(baseLine + c.laneOffTgt - A.d) >= R.W * 1.1) {
    if (plan && (sending || c.intent !== 'PEEKING' || plan.kind === 'link')) plan.phase = 'attack';
    if (sending && ag < R.L * 3.6 && c.back <= 0 && (baseLine + c.laneOffTgt - A.d) * c.passSide > 0
      && laneClear(R, c, act, baseLine + c.laneOffTgt, -R.L * 1.1, ag + R.L * 1.5, A)) c.sendItCommitted = true;
  }
}

// Impulse car-car collision resolution with 2-point clipped manifolds and 6-iteration sequential impulses.
