// Race control: pit lane, safety car, recovery trucks, track cleanliness, spills, and retirements.
import { lineAt, idx, pose, project, surfaceAt, pathCurvature, pitOffsetAt, surfaceDeformDMax } from './geometry.js';
import { maxCornerSpeedTrig, stepVehicle } from './physics.js';
import { resolveCarWallCollision, collectCarContacts, solveContactConstraints, solveTowCableConstraint } from './collisions.js';
import { getPartSpec, clamp, wrapA, MAX_SPILLS } from './data.js';
import { getSurfaceProfile, isDeformableRoadSurface } from './tracks.js';

export { clamp, wrapA };
export const gauss = rng => { let u = 0; for (let i = 0; i < 6; i++) u += rng(); return (u - 3) / Math.sqrt(.5); };
export const gapOf = (R, a, b) => { let dp = a.p - b.p; dp -= Math.round(dp); return dp * R.G.L; };
export const sGapOf = (G, a, b) => { let ds = a.s - b.s; if (ds < -G.L * 0.5) ds += G.L; else if (ds > G.L * 0.5) ds -= G.L; return ds; };
export const onTrack = c => c.pitState === 'none' && !c.ghost && !c.out;
export const wreckOnTrack = (R, c) => c.out && c.rec !== 'done' && c.rec !== 'towed' && Math.abs(c.d) < R.G.hw + R.W;
export const sRelOf = (G, s) => ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;

export function refLineAt(R, s) {
  const G = R.G;
  const arr = (R.sc <= 0 && !R.oval && R.corridorLine) ? R.corridorLine : G.line;
  const ss = ((s % G.L) + G.L) % G.L;
  const u = ss / G.ds, i = Math.floor(u) % G.N, j = (i + 1) % G.N, f = u - Math.floor(u);
  return arr[i] + (arr[j] - arr[i]) * f;
}

export function refLineD1At(R, s) {
  const G = R.G;
  const useCorr = R.sc <= 0 && !R.oval && R.corridorD1;
  const arr = useCorr ? R.corridorD1 : G.lineD1;
  const ss = ((s % G.L) + G.L) % G.L;
  const u = ss / G.ds, i = Math.floor(u) % G.N, j = (i + 1) % G.N, f = u - Math.floor(u);
  if (arr) return arr[i] + (arr[j] - arr[i]) * f;
  const line = (R.sc <= 0 && !R.oval && R.corridorLine) ? R.corridorLine : G.line;
  const im = (i - 1 + G.N) % G.N, jp = (j + 1) % G.N;
  const inv2ds = 0.5 / G.ds;
  const d1i = (line[j] - line[im]) * inv2ds;
  const d1j = (line[jp] - line[i]) * inv2ds;
  return d1i + (d1j - d1i) * f;
}

// How far toward the inside of each bend a car can run and still make the turn on full lock.
// Tight hairpins (Long Beach, Monaco) would otherwise send cars hugging the kerb into a corner they
// physically cannot turn, which reads as a spin. Positive d is the left of the direction of travel.
export function insideLimits(G, veh, W) {
  const N = G.N, rNeed = veh.wb / Math.tan(veh.maxSteer) * 1.1, out = new Float64Array(N);
  const rawKc = new Float64Array(N);
  pathCurvature(G.cx, G.cy, rawKc);
  const rad = Math.max(1, Math.round(8 / G.ds));
  const cnt = 2 * rad + 1;
  for (let i = 0; i < N; i++) {
    let k = 0;
    for (let j = -rad; j <= rad; j++) k += rawKc[(i + j + N) % N];
    k /= cnt;
    out[i] = Math.abs(k) < 1e-6 ? Infinity : Math.sign(k) * Math.max(0.05, 1 / Math.abs(k) - rNeed);
  }
  return out;
}
export const clampInside = (R, s, d) => {
  const lim = R.inMax[idx(R.G, s)];
  return lim > 0 ? Math.min(d, lim) : lim < 0 ? Math.max(d, lim) : d;
};

export function evalPolicyMode(R, c) {
  if (!c.me || !c.policy) return c.mode;
  const left = R.laps - Math.floor(c.p), p = c.policy;
  if (p.pushLast > 0 && left <= p.pushLast && c.wear < .8) return 'push';
  if (p.conserveWear > 0 && c.wear * 100 >= p.conserveWear) return 'conserve';
  return c.baseMode || 'normal';
}

// One physics substep for the whole field.

function pitBoxFrac(G, d) {
  const fastD = G.pit.fastD ?? G.pit.laneD;
  const boxD = G.pit.boxD ?? G.pit.laneD;
  const span = boxD - fastD;
  return Math.abs(span) > 0.2 ? clamp((d - fastD) / span, 0, 1) : 0;
}

function pitStallSlot(G, c) {
  return c.id % G.pit.stalls.length;
}

function pitStallOccupied(R, stallIdx, excludeCar) {
  const G = R.G;
  const stalls = G.pit.stalls;
  if (stallIdx < 0 || stallIdx >= stalls.length) return false;
  const targetS = stalls[stallIdx];
  for (const o of R.cars) {
    if (o === excludeCar || o.out || o.done || o.pitState === 'none') continue;
    if (pitStallSlot(G, o) !== stallIdx) continue;
    if (o.pitState === 'box') return true;
    const oSRel = sRelOf(G, o.s);
    if (o.pitState === 'lane' && oSRel >= targetS - R.L * 2.4 && pitBoxFrac(G, o.d) > 0.35) return true;
    if (o.pitState === 'exit' && oSRel <= targetS + R.L * 1.4 && pitBoxFrac(G, o.d) > 0.25) return true;
  }
  return false;
}

export function pitTargetD(R, c, sRelLook) {
  const G = R.G;
  const pit = G.pit;
  const fastD = pit.fastD ?? pit.laneD;
  const boxD = pit.boxD ?? pit.laneD;
  if (c.pitState === 'entry') {
    const edgeD = pit.side * G.hw * 0.72;
    const blendEnd = pit.limitStartS - Math.min(10, pit.blendLen * 0.16);
    const u = clamp((sRelLook - pit.entryStartS) / Math.max(1, blendEnd - pit.entryStartS), 0, 1);
    const b = u * u * u * (u * (u * 6 - 15) + 10);
    return edgeD + (fastD - edgeD) * b;
  }
  const slot = pitStallSlot(G, c);
  const stallS = pit.stalls[slot];
  if (c.pitState === 'lane') {
    if (pitStallOccupied(R, slot, c)) return fastD;
    const prevBusy = slot > 0 && pitStallOccupied(R, slot - 1, c);
    const inEnd = stallS - R.L * (prevBusy ? 0.25 : 0.9);
    let inStart = stallS - R.L * (prevBusy ? 3.0 : 4.0);
    if (prevBusy) {
      const prevS = pit.stalls[slot - 1];
      inStart = Math.min(inEnd - R.L * 1.4, Math.max(stallS - R.L * 2.5, prevS + R.L * 0.65));
    }
    const u = clamp((sRelLook - inStart) / Math.max(1, inEnd - inStart), 0, 1);
    const b = prevBusy
      ? u * u * u * (u * (u * 6 - 15) + 10)
      : 0.5 - 0.5 * Math.cos(Math.PI * u);
    return fastD + (boxD - fastD) * b;
  }
  if (c.pitState === 'exit') {
    const nextBusy = slot < pit.stalls.length - 1 && pitStallOccupied(R, slot + 1, c);
    const outStart = nextBusy ? stallS : stallS + R.L * 0.1;
    let outEnd = stallS + R.L * 2.8;
    if (nextBusy) {
      const nextS = pit.stalls[slot + 1];
      outEnd = Math.max(outStart + R.L * 1.35, Math.min(stallS + R.L * 1.85, nextS - R.L * 1.1));
    }
    if (sRelLook < outEnd) {
      const u = clamp((sRelLook - outStart) / Math.max(1, outEnd - outStart), 0, 1);
      const b = nextBusy
        ? 1 - Math.pow(1 - u, 2.2)
        : 0.5 - 0.5 * Math.cos(Math.PI * u);
      return boxD + (fastD - boxD) * b;
    }
    return pitOffsetAt(G, sRelLook);
  }
  return boxD;
}

function pitReleaseBlocked(R, c, sRel) {
  const G = R.G;
  const cSlot = pitStallSlot(G, c);
  const upWin = Math.max(20, R.L * 4.2);
  const downWin = Math.max(6, R.L * 1.3);
  for (const o of R.cars) {
    if (o === c || o.out || o.done || o.pitState === 'none' || o.pitState === 'box') continue;
    const ds = sRelOf(G, o.s) - sRel;
    if (ds < -upWin || ds > downWin) continue;
    const oSlot = pitStallSlot(G, o);
    // Double-stack teammate holding behind our box yields so we can leave
    if (o.pitState === 'lane' && oSlot === cSlot && ds < 0) continue;
    // Car already turned deep into an upstream box behind us will stop before reaching us
    if (o.pitState === 'lane' && oSlot < cSlot && pitBoxFrac(G, o.d) > 0.55) continue;
    return true;
  }
  return false;
}

function pitTrafficCap(R, c, sRel, tgtV) {
  const G = R.G;
  const cSlot = pitStallSlot(G, c);
  const cBoxFrac = pitBoxFrac(G, c.d);
  const cInFast = cBoxFrac < 0.62;
  const cTgtD = pitTargetD(R, c, sRel + R.L * 1.2);
  const scanAhead = Math.max(28, R.L * 6.0, c.v * 1.8);
  const minGap = R.L * 1.55;
  const aFollow = c.pitState === 'entry' ? 6.0 : 2.4;
  const headwayT = c.pitState === 'entry' ? 0.55 : 0.45;

  for (const o of R.cars) {
    if (o === c || o.out || o.done || o.pitState === 'none') continue;
    const oSRel = sRelOf(G, o.s);
    const ds = oSRel - sRel;
    if (ds < -R.L * 1.2 || ds > scanAhead) continue;

    const oSlot = pitStallSlot(G, o);
    const dd = Math.abs(o.d - c.d);

    // Parked cars in other boxes stay strictly isolated in the box lane; only own-stall double-stack holds
    if (o.pitState === 'box') {
      if (c.pitState === 'lane' && oSlot === cSlot && ds > 0) {
        const stopGap = R.L * 1.9;
        const vHold = ds <= stopGap ? 0 : Math.sqrt(Math.max(0, 2 * 2.4 * (ds - stopGap)));
        tgtV = Math.min(tgtV, vHold);
      }
      continue;
    }

    const oBoxFrac = pitBoxFrac(G, o.d);
    const oInFast = oBoxFrac < 0.62;
    const oTgtD = pitTargetD(R, o, oSRel + R.L * 0.8);
    const sameCorridor = (cInFast && oInFast)
      || dd < R.W * 1.18
      || Math.abs(cTgtD - o.d) < R.W * 1.12
      || Math.abs(cTgtD - oTgtD) < R.W * 1.08;
    if (!sameCorridor) continue;

    // Fast-lane priority & deadlock tie-breaker for side-by-side or merging conflicts
    if (ds <= 0.15) {
      // A car already inside the lane must clear the entrance for its queued follower.
      if (c.pitState === 'lane' && o.pitState === 'entry' && ds < 0) continue;
      if (cInFast && !oInFast) continue; // fast lane always wins
      if (!cInFast && oInFast && ds > -R.L * 1.2) return 0; // merging car yields to alongside fast-lane car
      if (ds > -0.15 && (ds > 0 || (ds === 0 && o.id < c.id))) return 0; // furthest-forward proceeds
      continue;
    }

    // A box-lane car just ahead is yielding to us (rule above, from its side): keep rolling past it
    // while there is physical room, or both cars wait for each other forever.
    if (cInFast && !oInFast && ds < R.L * 1.2 && dd >= R.W * 1.02) continue;
    // Fast-lane car ignores a car still deep in a box lane ahead unless their paths overlap
    if (cInFast && !oInFast && dd >= R.W * 1.18 && Math.abs(cTgtD - oTgtD) >= R.W * 1.08) continue;

    // Smooth single-file proportional speed matching (no panic brake-slams)
    const desGap = minGap + Math.max(0, o.v) * headwayT;
    let vFollow;
    if (ds <= minGap) {
      vFollow = 0;
    } else if (ds < desGap) {
      const vBrake = Math.sqrt(Math.max(0, o.v * o.v + 2 * aFollow * (ds - minGap)));
      const vMatch = Math.max(0, o.v + (ds - desGap) * 0.85);
      vFollow = Math.min(vBrake, vMatch);
    } else {
      vFollow = o.v + (ds - desGap) * 0.9;
    }
    tgtV = Math.min(tgtV, vFollow);
  }
  return tgtV;
}

export function computePitRepairTime(R, c) {
  let repairT = 0;
  const slotDmg = c.slotDmg;
  if (slotDmg) {
    for (const [slot, entry] of Object.entries(slotDmg)) {
      if (!entry) continue;
      const D = clamp(entry.D ?? (entry.detached || entry.intact === false ? 1 : 0), 0, 1);
      if (D <= 0.05) continue;
      const spec = getPartSpec(R.partKind || R.carKind, slot, c.parts?.[slot] || 'default');
      if (!spec || spec.repairable === false) continue;
      if (entry.detached || entry.intact === false || D >= 1) {
        repairT += spec.pitReplaceTime || 4.5;
      } else {
        repairT += (spec.pitRepairTime || 1.8) * D;
      }
    }
  }
  if ((c.underfloorDragPen || 0) > 0 || (c.underfloorAeroPen || 0) > 0) repairT += 0.8;
  const cornerBad = !!(c.puncture > 0 || (c.cornerDmg && c.cornerDmg.some(cd => cd && (cd.flat || (cd.grip ?? 1) < 0.9 || Math.abs(cd.toe || 0) > 0.01))));
  if (cornerBad) repairT += 1.5;
  return Math.min(14, repairT);
}

// Per-corner contact history survives until this tire is changed.
export function freshTire(wear = 0, temp = 0.5) {
  return { temp, wear, flatSpot: 0, skid: 0, angle: 0, bump: 0, load: 1, scrub: 0, grip: 1, rutS: null, rutD: 0 };
}

export function fitPitTires(c) {
  const tires = c.tireState || (c.tireState = Array.from({ length: 4 }, () => freshTire(c.wear, c.tireTemp)));
  // A two-tire service changes the harder-used side. Keep the other
  // front/rear pair's individual temperatures, wear and flat spots.
  const loss = t => t.wear + t.flatSpot;
  const side = loss(tires[0]) + loss(tires[2]) > loss(tires[1]) + loss(tires[3]) ? 0 : 1;
  c.wear = c.tireTemp = 0;
  for (let i = 0; i < 4; i++) {
    if (!c.twoStop || i % 2 === side) {
      tires[i] = freshTire();
      if (c.tireDirt) c.tireDirt[i] = 0;
    }
    c.wear += 0.25 * tires[i].wear;
    c.tireTemp += 0.25 * tires[i].temp;
  }
}

// Pit decisions and the physical pit lane: entry, speed limit, box, exit.
export function pitLane(R, c, h, rng, ev) {
  const G = R.G;
  // Physical pit lane state machine
  const sRel = sRelOf(G, c.s);
  if (R.pits && c.pitState === 'none' && !c.pitReq && sRel >= G.pit.entryStartS - 240 && sRel < G.pit.entryStartS) {
    if (evalPitWant(R, c)) {
      if (!c.me) c.twoStop = !!(R.feat.twotire && c.st.twoTire && (R.laps - Math.floor(c.p)) < R.laps * .4 && rng() < .5);
      c.pitReq = true;
      c.boost = '';
    }
  }
  if (c.pitReq && c.pitState === 'none' && c.recState === 'NORMAL' && sRel >= G.pit.entryStartS && sRel < G.pit.limitStartS) {
    // Manual box calls bypass the policy check above.
    if (c.me) c.twoStop = !!(R.feat.twotire && c.st.twoTire && c.tires === 2);
    c.pitState = 'entry'; c.pitReq = false; c.stops++; c.pitYieldT = 0;
    const repairT = computePitRepairTime(R, c);
    c.pitRepairT = repairT;
    c.pitDur = c.pitT = Math.max(1.5, R.pitLane * 0.25 + c.st.stop * (c.twoStop ? 0.5 : 1)) + repairT;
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
      c.laneOff = c.laneOffTgt = c.d - refLineAt(R, c.s); c.laneSlope = 0; c.tgt = c.tgtSmooth = c._lastTgt = c.d; c._extTgt = false;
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
      const entryLen = Math.max(1, G.pit.limitStartS - G.pit.entryStartS);
      const latShift = Math.abs((G.pit.fastD ?? G.pit.laneD) - G.pit.side * G.hw * 0.72);
      const blendEff = Math.max(10, entryLen * 0.84);
      const kChute = 0.5 * latShift * (Math.PI / blendEff) * (Math.PI / blendEff);
      const kArr = R.kCenter || G.signedK;
      const k0 = kArr ? Math.abs(kArr[c.segIdx] || 0) : 0;
      const k1 = kArr ? Math.abs(kArr[idx(G, c.s + Math.min(distToLine, 18))] || 0) : 0;
      const kTot = Math.max(k0, k1) + kChute;
      const muEntry = Math.max(0.35, (1 - Math.min(0.4, (c.wear || 0) * 0.25)) * (1 - (c.latGripPen || 0)) * (c.puncture > 0 ? 0.52 : 1) * (c.offTrack ? 0.58 : 1));
      const vLatMax = Math.sqrt(0.45 * (R.veh.mu0 || 1.5) * muEntry * 9.81 / Math.max(1e-4, kTot));
      const baseV = Math.min(lineV, stopV, vLatMax);
      const tgtV = pitTrafficCap(R, c, sRel, baseV);
      const absStr = Math.abs(c.in.str || 0);
      const absBeta = Math.abs(c.beta || 0);
      const maxEntryThr = absStr > 0.35 || absBeta > 0.12 ? 0.35 : 0.9;
      c.inCmd.thr = c.v < tgtV ? clamp((tgtV - c.v) / 4, 0, maxEntryThr) : 0;
      if (c.inCmd.thr > 0 && absBeta > 0.12) c.inCmd.thr *= clamp(1 - (absBeta - 0.12) * 3.0, 0.15, 1);
      if (c.inCmd.thr > 0 && (c.rearSat || 0) > 0.85) c.inCmd.thr *= 0.35;
      c.inCmd.brk = c.v > tgtV ? clamp((c.v - tgtV) / 2.5, 0, 0.95) : 0;
      if (sRel >= G.pit.limitStartS) c.pitState = 'lane';
    } else if (c.pitState === 'lane') {
      const slot = pitStallSlot(G, c);
      const ownBusy = pitStallOccupied(R, slot, c);
      const distToStall = stallS - sRel;
      const baseV = distToStall > 0.15 ? Math.min(pitLimit * 0.92, Math.sqrt(2 * 3.0 * Math.max(0, distToStall - 0.15))) : 0;
      const tgtV = pitTrafficCap(R, c, sRel, baseV);
      if (tgtV <= 0.1) {
        c.inCmd.thr = 0;
        c.inCmd.brk = clamp(c.v / 2.2 + 0.25, 0.3, 1.0);
      } else {
        const dv = tgtV - c.v;
        c.inCmd.thr = dv > 0.15 ? clamp(dv / 3.5, 0, 0.55) : 0;
        c.inCmd.brk = dv < -0.15 ? clamp((-dv) / 3.5, 0, 0.75) : 0;
      }
      if (!ownBusy && ((Math.abs(distToStall) < 0.9 && c.v < 1.2) || sRel > stallS + 1.2)) {
        c.pitState = 'box'; c.pitYieldT = 0;
        c.inCmd.thr = 0; c.inCmd.brk = 1; c.inCmd.str = 0;
      }
    } else if (c.pitState === 'box') {
      c.inCmd.thr = 0; c.inCmd.brk = 1; c.inCmd.str = 0;
      c.pitT = Math.max(0, c.pitT - h);
      if (c.pitT <= 0) {
        if (pitReleaseBlocked(R, c, sRel)) {
          c.pitYieldT += h;
          c.inCmd.thr = 0;
          c.inCmd.brk = 1;
        } else {
          c.pitYieldT = 0;
          fitPitTires(c);
          c.damage = 0;
          c.steerBias = 0;
          c.baseSteerBias = 0;
          c.latGripPen = 0;
          c.baseLatGripPen = 0;
          c.underfloorDragPen = 0;
          c.underfloorAeroPen = 0;
          c.debrisCutRisk = 0;
          c.looseParts = false;
          c.leakT = c.jolt = 0;
          c.dragPen = 0;
          c.massDelta = 0;
          if (c.slotDmg) {
            for (const [slot, entry] of Object.entries(c.slotDmg)) {
              const spec = getPartSpec(R.partKind || R.carKind, slot, c.parts?.[slot] || 'default');
              if (!spec || spec.repairable !== false) {
                entry.D = 0;
                entry.intact = true;
                entry.detached = false;
                entry.biasSign = 0;
                entry.stage = 0;
                entry.loose = false;
                entry.fatigue = 0;
                entry.dents = [];
                entry.dentVer = 0;
              }
            }
          }
          if (c.cornerDmg) for (const d of c.cornerDmg) { d.D = 0; d.toe = 0; d.grip = 1; d.flat = false; d.detached = false; d.tethered = true; d.stage = 0; d.collapsed = false; d.locked = false; d.camber = 0; }
          c.frontAeroLoss = 0;
          c.rearAeroLoss = 0;
          c.puncture = 0;
          c.fuel = R.stint * c.st.fuel;
          if ((c.pitRepairT || 0) > 0) {
            ev.push({ type: 'pitRepair', c, repairT: c.pitRepairT });
            c.pitRepairT = 0;
          }
          c.pitState = 'exit';
        }
      }
    } else if (c.pitState === 'exit') {
      const tgtV = pitTrafficCap(R, c, sRel, pitLimit * 0.95);
      const maxExitThr = Math.abs(c.in.str || 0) > 0.35 || Math.abs(c.yaw || 0) > 0.35 ? 0.35 : 0.65;
      if (tgtV <= 0.1) {
        c.inCmd.thr = 0;
        c.inCmd.brk = clamp(c.v / 2.2 + 0.25, 0.3, 0.95);
      } else {
        const dv = tgtV - c.v;
        c.inCmd.thr = dv > 0.15 ? clamp(dv / 4.0, 0, maxExitThr) : 0;
        if (c.inCmd.thr > 0 && (c.rearSat || 0) > 0.92) c.inCmd.thr *= 0.4;
        c.inCmd.brk = dv < -0.15 ? clamp((-dv) / 3.8, 0, 0.8) : 0;
      }
      if (sRel >= G.pit.exitEndS || (sRel < G.pit.entryStartS && sRel > -G.L * 0.25)) {
        c.pitState = 'none';
        c.recState = 'NORMAL';
        c.stallT = 0;
        c.stuckT = 0;
        c.aiT = 0;
        if (!c.me && (c.tireTemp ?? 0.5) < 0.72 && c.wear < 0.75) {
          c.mode = 'push';
          c.pitOutPush = true;
        }
        c.laneOff = c.laneOffTgt = c.d - refLineAt(R, c.s); c.laneSlope = 0; c.tgt = c.tgtSmooth = c._lastTgt = c.d; c._extTgt = false;
        ev.push({ type: 'pitOut', c });
      }
    }
  }
}

function wrapDs(ds, L) {
  let d = ds % L;
  if (d > L * 0.5) d -= L;
  if (d < -L * 0.5) d += L;
  return d;
}

const SPILL_BINS = 8;
const TRACK_CLEAN_COLS = 6;
const SURFACE_DEFORM_HEIGHT = 256;
const SURFACE_DEFORM_MIN_WIDTH = 2048;
const SURFACE_DEFORM_MAX_WIDTH = 8192;

function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function surfaceDeformWidthForLength(L) {
  const target = Math.ceil(Math.max(1, L) / 0.45);
  return clamp(nextPow2(target), SURFACE_DEFORM_MIN_WIDTH, SURFACE_DEFORM_MAX_WIDTH);
}

// Track-space (s, d) persistent RGBA surface deformation map:
//   U = s / L (RepeatWrapping if isLoop, ClampToEdgeWrapping if open point-to-point stage)
//   V = (d + dMax) / (2 * dMax) (ClampToEdgeWrapping)
//   R = rut depth (0..1), G = raised berm height beside tire edges (0..1),
//   B = turf tear / exposed subsoil (0..1), A = surface wear / moisture (0..1).
export function ensureSurfaceDeform(R, opts = null) {
  if (!R || !R.G) return null;
  if (R.surfaceDeform) return R.surfaceDeform;
  const G = R.G;
  const L = Math.max(1, (opts && opts.L) || G.L || 1);
  const width = Math.max(16, Math.round((opts && opts.width) || surfaceDeformWidthForLength(L)));
  const height = Math.max(16, Math.round((opts && opts.height) || SURFACE_DEFORM_HEIGHT));
  const dMax = Math.max(1, (opts && opts.dMax) || surfaceDeformDMax(G));
  const isLoop = opts && opts.isLoop !== undefined
    ? !!opts.isLoop
    : (R.isLoop !== undefined ? !!R.isLoop : true);
  const persist = opts && opts.persist !== undefined
    ? !!opts.persist
    : !!R.persistSurfaceDeform;
  const hw = Math.max(0, (opts && Number.isFinite(opts.hw)) ? opts.hw : (G.hw || 0));
  const roadSurface = (opts && opts.roadSurface) || R.T?.roadSurface || R.roadSurface || 'tarmac';
  const profile = (opts && opts.profile) || (isDeformableRoadSurface(roadSurface) ? roadSurface : 'grass');
  R.surfaceDeform = {
    width,
    height,
    L,
    dMax,
    hw,
    invL: 1 / L,
    inv2DMax: 1 / (2 * dMax),
    isLoop,
    persist,
    roadSurface,
    profile,
    data: new Uint8Array(width * height * 4),
    recordScar: R.recordScar,
    ver: 0,
  };
  R.surfaceDeform.words = new Uint32Array(R.surfaceDeform.data.buffer);
  return R.surfaceDeform;
}

export function resetSurfaceDeform(R, force = false) {
  if (!R || !R.surfaceDeform) return false;
  const deform = R.surfaceDeform;
  if (!force && (deform.persist || R.persistSurfaceDeform)) return false;
  deform.data.fill(0);
  deform.ver++;
  return true;
}

export function sampleSurfaceDeform(deform, s, d, out = {}) {
  if (!deform?.data || !Number.isFinite(s) || !Number.isFinite(d) || Math.abs(d) > deform.dMax) {
    out.depth = out.berm = out.tear = out.wear = 0;
    return out;
  }
  const { width, height, L, dMax, invL, inv2DMax, isLoop, data } = deform;
  let fx, x0, x1, tx;
  if (isLoop) {
    const u = (((s % L) + L) % L) * invL;
    fx = u * width - 0.5;
    const fl = Math.floor(fx);
    x0 = ((fl % width) + width) % width;
    x1 = (x0 + 1) % width;
    tx = fx - fl;
  } else {
    const u = clamp(s * invL, 0, 1);
    fx = clamp(u * width - 0.5, 0, width - 1);
    x0 = Math.floor(fx);
    x1 = Math.min(width - 1, x0 + 1);
    tx = fx - x0;
  }
  const v = clamp((d + dMax) * inv2DMax, 0, 1);
  const fy = clamp(v * height - 0.5, 0, height - 1);
  const y0 = Math.floor(fy);
  const y1 = Math.min(height - 1, y0 + 1);
  const ty = fy - y0;

  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  const w00 = (1 - tx) * (1 - ty) / 255;
  const w10 = tx * (1 - ty) / 255;
  const w01 = (1 - tx) * ty / 255;
  const w11 = tx * ty / 255;
  out.depth = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
  out.berm = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
  out.tear = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
  out.wear = data[i00 + 3] * w00 + data[i10 + 3] * w10 + data[i01 + 3] * w01 + data[i11 + 3] * w11;
  return out;
}

function stampSurfaceFootprint(deform, s0, d0, s1, d1, widthM, depthAmt, bermAmt, tearAmt, wearAmt) {
  const { width, height, L, dMax, invL, inv2DMax, isLoop, data } = deform;
  if (!Number.isFinite(s0) || !Number.isFinite(d0) || !Number.isFinite(s1) || !Number.isFinite(d1)) return false;

  const mPerTexelS = L / width;
  const mPerTexelD = (2 * dMax) / height;
  const halfW = Math.max(0.06, widthM * 0.5);
  // Anti-aliased metric kernel floors: longitudinal width never undersamples below ~0.75 * mPerTexelS
  // so diagonal ruts interpolate smoothly under GPU LinearFilter without aliasing into lumpy beads.
  const minKernelS = mPerTexelS * 0.85;
  const minKernelD = mPerTexelD * 0.65;

  let sA = s0;
  let dsSeg = s1 - s0;
  if (isLoop) {
    dsSeg = wrapDs(dsSeg, L);
    sA = ((s0 % L) + L) % L;
  }
  const sB = sA + dsSeg;
  const ddSeg = d1 - d0;
  const segLen2 = dsSeg * dsSeg + ddSeg * ddSeg;
  const segLen = Math.sqrt(segLen2);
  const ts = segLen > 1e-5 ? dsSeg / segLen : 1;
  const td = segLen > 1e-5 ? ddSeg / segLen : 0;

  const hasLat = Math.abs(ddSeg) > 1e-6;
  const maxTroughS = Math.max(halfW, minKernelS);
  const maxTroughD = Math.max(halfW, hasLat ? Math.max(minKernelD, minKernelS) : minKernelD);
  const padS = maxTroughS + Math.max(halfW * 0.70, mPerTexelS * 0.90);
  const padD = maxTroughD + Math.max(halfW * 0.70, mPerTexelD * 0.85, hasLat ? mPerTexelS * 0.90 : 0);

  const sMin = Math.min(sA, sB) - padS;
  const sMax = Math.max(sA, sB) + padS;
  const dMin = Math.min(d0, d1) - padD;
  const dMaxBox = Math.max(d0, d1) + padD;

  if (dMaxBox < -dMax || dMin > dMax) return false;
  if (!isLoop && (sMax < 0 || sMin > L)) return false;

  let ixMin = Math.floor(sMin * invL * width);
  let ixMax = Math.ceil(sMax * invL * width);
  if (!isLoop) {
    ixMin = Math.max(0, ixMin);
    ixMax = Math.min(width - 1, ixMax);
  } else if (ixMax - ixMin >= width) {
    ixMax = ixMin + width - 1;
  }
  const iyMin = Math.max(0, Math.floor((dMin + dMax) * inv2DMax * height));
  const iyMax = Math.min(height - 1, Math.ceil((dMaxBox + dMax) * inv2DMax * height));

  const depth255 = clamp(depthAmt, 0, 1) * 255;
  const berm255 = clamp(bermAmt, 0, 1) * 255;
  const tear255 = clamp(tearAmt, 0, 1) * 255;
  const wear255 = clamp(wearAmt, 0, 1) * 255;
  const bermOffS = mPerTexelS * 0.35;
  const bermOffD = mPerTexelD * 0.32;
  const bermHalfS = mPerTexelS * 0.55;
  const bermHalfD = mPerTexelD * 0.50;
  const baseBermOff = halfW * 0.35;
  let changed = false;

  for (let iy = iyMin; iy <= iyMax; iy++) {
    const dTex = ((iy + 0.5) / height) * 2 * dMax - dMax;
    const qd = dTex - d0;
    const rowBase = iy * width;

    for (let ixRaw = ixMin; ixRaw <= ixMax; ixRaw++) {
      let ix = ixRaw;
      if (isLoop) {
        ix = ((ixRaw % width) + width) % width;
      } else if (ixRaw < 0 || ixRaw >= width) {
        continue;
      }

      const sTex = ((ixRaw + 0.5) / width) * L;
      const qs = sTex - sA;
      const t = segLen2 > 1e-10 ? clamp((qs * dsSeg + qd * ddSeg) / segLen2, 0, 1) : 0;
      const ds_m = qs - t * dsSeg;
      const dd_m = qd - t * ddSeg;
      const distM = Math.hypot(ds_m, dd_m);

      let nx = 0;
      let ny = 1;
      if (distM > 1e-9) {
        const invDist = 1 / distM;
        nx = ds_m * invDist;
        ny = dd_m * invDist;
      }

      const effTroughW = Math.max(halfW, Math.hypot(nx * minKernelS, ny * minKernelD));
      const effBermCenter = effTroughW + Math.max(baseBermOff, Math.hypot(nx * bermOffS, ny * bermOffD));
      const effBermHalfW = Math.max(baseBermOff, Math.hypot(nx * bermHalfS, ny * bermHalfD));
      if (distM >= effBermCenter + effBermHalfW) continue;

      let wTrough = 0;
      if (distM < effTroughW) {
        const uT = distM / effTroughW;
        wTrough = 1 - uT * uT;
      }
      let wBerm = 0;
      const dFromBerm = Math.abs(distM - effBermCenter);
      if (dFromBerm < effBermHalfW) {
        const uB = dFromBerm / effBermHalfW;
        wBerm = 1 - uB * uB;
        if (segLen > 1e-5) {
          // Fade berm around segment end-caps so consecutive wheel steps never leave cross-ridges
          const along = Math.abs(ds_m * ts + dd_m * td);
          if (along > 1e-5) wBerm *= clamp(1 - along / effTroughW, 0, 1);
        }
      }
      if (wTrough <= 0 && wBerm <= 0) continue;

      const idx4 = (rowBase + ix) * 4;
      const before = deform.words?.[idx4 >> 2];
      if (wTrough > 0) {
        const targetR = Math.min(255, Math.round(depth255 * wTrough));
        if (targetR > data[idx4]) {
          data[idx4] = targetR;
          changed = true;
        }
        // Carve/flatten any prior berm inside the active tire trough
        const curG = data[idx4 + 1];
        if (curG > 0 && wTrough > 0.15) {
          const nextG = Math.max(0, Math.round(curG * (1 - 0.65 * wTrough)));
          if (nextG !== curG) { data[idx4 + 1] = nextG; changed = true; }
        }
        const targetB = Math.min(255, Math.round(tear255 * Math.sqrt(wTrough)));
        if (targetB > data[idx4 + 2]) {
          data[idx4 + 2] = targetB;
          changed = true;
        }
        const targetA = Math.min(255, Math.round(wear255 * wTrough));
        if (targetA > data[idx4 + 3]) {
          data[idx4 + 3] = targetA;
          changed = true;
        }
      }
      if (wBerm > 0) {
        // Suppress berm build-up where an existing deep trough already sits
        const troughGuard = 1 - (data[idx4] / 255) * 0.65;
        const targetG = Math.min(255, Math.round(berm255 * wBerm * troughGuard));
        if (targetG > data[idx4 + 1]) {
          data[idx4 + 1] = targetG;
          changed = true;
        }
        const targetB = Math.min(255, Math.round(tear255 * 0.15 * wBerm));
        if (targetB > data[idx4 + 2]) {
          data[idx4 + 2] = targetB;
          changed = true;
        }
        const targetA = Math.min(255, Math.round(wear255 * 0.25 * wBerm));
        if (targetA > data[idx4 + 3]) {
          data[idx4 + 3] = targetA;
          changed = true;
        }
      }
      if (deform.recordScar) deform.recordScar(idx4 >> 2, before ^ deform.words[idx4 >> 2]);
    }
  }
  return changed;
}

export function stampSurfaceDeform(deformOrR, s, d, opts = null) {
  const deform = deformOrR && deformOrR.data ? deformOrR : ensureSurfaceDeform(deformOrR);
  if (!deform) return false;
  const roadSurface = (opts && opts.roadSurface) || deform.roadSurface || 'tarmac';
  const hw = deform.hw || 0;
  if (!isDeformableRoadSurface(roadSurface) && hw > 0) {
    const dPrev = opts && Number.isFinite(opts.prevD) ? opts.prevD : d;
    if (Math.abs(d) <= hw && Math.abs(dPrev) <= hw) return false;
  }
  const profileName = (opts && opts.profile) || deform.profile || (isDeformableRoadSurface(roadSurface) ? roadSurface : 'grass');
  const prof = getSurfaceProfile(profileName);
  const rate = prof.deformRate;
  const widthM = opts && Number.isFinite(opts.widthM) ? opts.widthM : 0.26;
  const lengthM = opts && Number.isFinite(opts.lengthM) ? opts.lengthM : 0.55;
  const depthAmt = clamp((opts && Number.isFinite(opts.depth) ? opts.depth : 0.35) * rate, 0, 1);
  const bermAmt = clamp((opts && Number.isFinite(opts.berm) ? opts.berm : 0.10) * rate, 0, 1);
  const tearAmt = clamp((opts && Number.isFinite(opts.tear) ? opts.tear : 0.45) * rate, 0, 1);
  const wearAmt = clamp((opts && Number.isFinite(opts.wear) ? opts.wear : 0.35) * rate, 0, 1);

  let changed = false;
  if (opts && Number.isFinite(opts.prevS) && Number.isFinite(opts.prevD)) {
    changed = stampSurfaceFootprint(deform, opts.prevS, opts.prevD, s, d, widthM, depthAmt, bermAmt, tearAmt, wearAmt);
  } else {
    const halfExtS = Math.max(0, lengthM * 0.5 - Math.max(0.06, widthM * 0.5));
    changed = stampSurfaceFootprint(deform, s - halfExtS, d, s + halfExtS, d, widthM, depthAmt, bermAmt, tearAmt, wearAmt);
  }
  if (changed) deform.ver++;
  return changed;
}

export function ensureTrackClean(R) {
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

export function trackCleanIndex(R, seg_i, d_i) {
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
  if (R.spills.length >= MAX_SPILLS) {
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

export function querySpill(R, s, d, out = null) {
  const spills = R.spills;
  if (!spills || !spills.length) return null;
  const L = R.G.L;
  const halfL = L * 0.5;
  let bestSp = null, bestW = 0, bestBinF = 3.5;
  for (let i = 0; i < spills.length; i++) {
    const sp = spills[i];
    if (sp.amount <= 0.02) continue;
    const dd = sp.d - d;
    if (dd > sp.r || dd < -sp.r) continue;
    let ds = (sp.s - s) % L;
    if (ds > halfL) ds -= L;
    if (ds < -halfL) ds += L;
    if (ds > sp.r || ds < -sp.r) continue;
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
  if (!bestSp) return null;
  const weight = bestW / Math.max(1e-4, bestSp.amount);
  if (out) {
    out.spill = bestSp; out.weight = weight; out.density = bestW; out.binF = bestBinF;
    return out;
  }
  return { spill: bestSp, weight, density: bestW, binF: bestBinF };
}

// Integrate the car, collide with barriers, map back to track coordinates, and score the lap.

export function retire(R, c, why, rng, ev) {
  if (c.out || c.done) return;
  c.out = true; c.why = why; c.boost = ''; c.pitT = 0; c.pitReq = false;
  const stranded = why === 'Crash' || why === 'Beached' || why === 'Detached wheel';
  if (why === 'Detached wheel' && c.cornerDmg && !c.cornerDmg.some(cd => cd?.detached)) {
    c.cornerDmg[0].detached = true;
    c.cornerDmg[0].tethered = false;
  }
  c.rec = 'wait';
  if (why === 'Mechanical' && rng && rng() < 0.18) c.fire = 0.48 + rng() * 0.32;
  ev.push({ type: 'dnf', c, why });
  maybeCaution(R, why === 'Beached' ? 0.65 : stranded ? 1 : 0.35, rng, ev, c);
  checkEnd(R, ev);
}
// Safety car: pit-based pace car driven by an explicit state machine.
// STANDBY_IN_PITS -> DEPLOYING -> CATCHING_LEADER -> PICKING_UP_FIELD -> PACING -> RETURNING_TO_PITS -> STANDBY_IN_PITS
const scStagingS = G => (((G.pit.limitEndS - 14) % G.L) + G.L) % G.L;

export function initStandbySafetyCar(R) {
  const G = R.G;
  if (!G.pit) { R.scCar = null; return null; }
  const s = scStagingS(G), d = G.pit.boxD ?? G.pit.laneD, ps = pose(G, s, d);
  R.scCar = {
    x: ps.x, y: ps.y, theta: ps.a, vx: 0, vy: 0, omega: 0,
    s, d, p: s / G.L, segIdx: idx(G, s), yaw: 0,
    v: 0, vLon: 0, vLat: 0, beta: 0, axLon: 0, ayLat: 0, alphaF: 0, alphaR: 0,
    z: 0, vz: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0, isAirborne: false, landImp: 0, rollImp: 0,
    braking: false, steerBias: 0, latGripPen: 0, frontAeroLoss: 0, rearAeroLoss: 0, puncture: 0, interlockT: 0,
    in: { thr: 0, brk: 1, str: 0, rev: false },
    standby: true, pitting: false, pitDoneT: 0, depT: 0, vTgtS: null, dTgt: null,
  };
  return R.scCar;
}

export function deployVSC(R, ev = []) {
  if (R.incidentResponseMode === 'marshals' || R.sc > 0 || R.vsc > 0) return;
  const lead = R.cars.filter(c => !c.out && !c.done).sort((a, b) => b.p - a.p)[0];
  if (!lead) return;
  R.vsc = 1; R.vscT = 0; R.vscEndT = 0; R.vscUsed = (R.vscUsed || 0) + 1;
  ev.push({ type: 'vsc' });
}

export function vscTick(R, act, h, ev, rng) {
  if (R.vsc <= 0) return;
  if (R.sc > 0) { R.vsc = 0; R.vscT = 0; R.vscEndT = 0; return; }
  R.vscT = (R.vscT || 0) + h;
  if (R.vsc === 1) {
    let wrecksClear = R.cars.every(c => c.rec !== 'wait' && c.rec !== 'marshal_wait' && c.rec !== 'marshal_pull' && c.rec !== 'work' && c.rec !== 'towed');
    if (R.vscT > 35 && !wrecksClear) {
      for (const c of R.cars) if (c.rec === 'wait' || c.rec === 'marshal_wait' || c.rec === 'marshal_pull' || c.rec === 'work') { clearWreck(R, c); ev.push({ type: 'marshalClear', c }); ev.push({ type: 'truckClear', c }); }
      wrecksClear = true;
    }
    if (wrecksClear && R.vscT >= 6) {
      R.vsc = 2;
      R.vscEndT = 4.0;
      ev.push({ type: 'vscEnding' });
    }
  } else if (R.vsc === 2) {
    R.vscEndT = Math.max(0, (R.vscEndT || 0) - h);
    if (R.vscEndT <= 0) {
      R.vsc = 0; R.vscT = 0; R.vscEndT = 0;
      const train = act.filter(c => !c.done).sort((a, b) => b.p - a.p);
      for (let i = 0; i < train.length; i++) {
        const c = train[i];
        c.restartReactT = 0.10 + (1 - (c.drv?.skill ?? 0.6)) * 0.16 + (rng ? rng() : 0.5) * 0.10;
      }
      ev.push({ type: 'vscEnd' });
    }
  }
}

export function deploySafetyCar(R, ev = []) {
  if (R.incidentResponseMode === 'marshals' || R.sc > 0) return;
  const lead = R.cars.filter(c => !c.out && !c.done).sort((a, b) => b.p - a.p)[0];
  if (!lead) return;
  if (!R.scCar || !R.scCar.standby) { if (!initStandbySafetyCar(R)) return; }
  R.vsc = 0; R.vscT = 0; R.vscEndT = 0;
  R.sc = 1; R.scT = 0; R.scPhase = 'DEPLOYING'; R.scUsed++; R.scInCalled = false; R.scPickT = 0; R.scInT = 0;
  R.scCar.standby = false; R.scCar.pitting = false; R.scCar.pitDoneT = 0; R.scCar.depT = 0; R.scCar.vTgtS = 0; R.scCar.dTgt = null;
  R.scCar.p = Math.floor(lead.p) + R.scCar.s / R.G.L;
  ev.push({ type: 'sc', name: R.scName });
}

function stepSafetyCar(R, lead, h) {
  const G = R.G, sc = R.scCar, spec = R.scSpec, pit = G.pit;
  if (!sc || !spec) return;
  if (sc.standby) {
    sc.v = 0; sc.vx = 0; sc.vy = 0; sc.omega = 0; sc.in.thr = 0; sc.in.brk = 1; sc.braking = false;
    return;
  }
  const phase = R.scPhase, pitting = !!sc.pitting, deploying = phase === 'DEPLOYING';
  const sRel = sRelOf(G, sc.s), stopS = pit.limitEndS - 14, pitLimitV = 18;
  if (pitting) sc.pitDoneT = (sc.pitDoneT || 0) + h;
  if (deploying) sc.depT = (sc.depT || 0) + h;
  if ((sc.aiT = (sc.aiT || 0) - h) <= 0) {
    sc.aiT = 0.05;
    let vTgt = R.scPaceV;
    if (pitting) {
      if (sRel < pit.entryStartS - 20) {
        const dist = pit.entryStartS - 20 - sRel;
        if (dist < G.L * 0.45) vTgt = Math.min(vTgt, Math.sqrt(pitLimitV * pitLimitV + 2 * 4.0 * dist));
      } else if (sRel <= pit.exitEndS + 10) {
        vTgt = sRel <= stopS ? Math.min(pitLimitV, Math.sqrt(2 * 3.0 * Math.max(0, stopS - sRel))) : 0;
      }
    } else if (deploying) {
      vTgt = sRel < pit.limitEndS ? Math.min(20, R.scPaceV) : R.scPaceV * 0.68;
    } else if (lead) {
      if (phase === 'CATCHING_LEADER') vTgt = R.scPaceV * 0.68;
      else {
        // Gentle proportional trim keeps the leader ~3.6 car lengths back with no step changes
        const gLead = (sc.p - lead.p) * G.L;
        vTgt = R.scPaceV * (1 + clamp((R.L * 3.6 - gLead) / (R.L * 24), -0.06, 0.06));
      }
    }
    if (sc.vTgtS == null) sc.vTgtS = sc.v;
    sc.vTgtS += clamp(vTgt - sc.vTgtS, -5.0 * 0.05, 3.5 * 0.05);
    vTgt = sc.vTgtS;
    const nLook = Math.min(60, Math.floor(G.N * 0.35));
    const aeroK = (0.5 * 1.225 * (spec.ClA || 0)) / (spec.mass * 9.81);
    const aPlan = Math.min(spec.maxBrakeG, spec.mu0 * 0.50) * 9.81;
    const uSc = sc.s / G.ds, iSc0 = Math.floor(uSc) % G.N, fracSc = uSc - Math.floor(uSc);
    const scCapAt = j => {
      const k = R.kLocal ? R.kLocal[j] : G.ks[j];
      const cosB = G.cosBank[j], sinB = G.sinBank[j];
      const vRaw = maxCornerSpeedTrig(spec, k, cosB, sinB, 0.56);
      const ls = clamp(1 - (spec.loadSens || 0) * (1.4 * aeroK * vRaw * vRaw + 0.3), 0.68, 1.0);
      return maxCornerSpeedTrig(spec, k, cosB, sinB, 0.56 * ls) * (R.lockLim ? R.lockLim[j] : 1);
    };
    let vPlan = vTgt;
    for (let k = nLook; k >= 1; k--) {
      const j = (iSc0 + k) % G.N;
      vPlan = Math.min(scCapAt(j), Math.sqrt(vPlan * vPlan + 2 * aPlan * G.ds));
    }
    const vCapNow = scCapAt(iSc0) + (scCapAt((iSc0 + 1) % G.N) - scCapAt(iSc0)) * fracSc;
    vPlan = Math.min(vCapNow, Math.sqrt(vPlan * vPlan + 2 * aPlan * (1 - fracSc) * G.ds));
    sc.vd = Math.min(vTgt, vPlan);
    // Cap Safety Car speed slightly when threading past an on-track hazard zone
    if (!deploying && !pitting && R.hazardZones && R.hazardZones.length) {
      for (let hi = 0; hi < R.hazardZones.length; hi++) {
        const hz = R.hazardZones[hi];
        const g = wrapDs(hz.s - sc.s, G.L);
        const aheadScan = clamp(Math.max(140, sc.v * 5.0 + (hz.counterFlow ? 30 : 0)), 120, 180);
        const behindScan = (hz.lenHalf || 8) + R.L * 2.5;
        if (g < -behindScan || g > aheadScan) continue;
        const nearDist = (hz.lenHalf || 8) + Math.max(30, sc.v * 1.5);
        const u = g <= nearDist ? 1 : clamp(1 - (g - nearDist) / Math.max(1, aheadScan - nearDist), 0, 1);
        const hazCap = Math.max(12, R.scPaceV * 0.78);
        sc.vd = Math.min(sc.vd, sc.vd + (hazCap - sc.vd) * u);
      }
    }
  }
  const vd = sc.vd ?? R.scPaceV;
  const Ld = Math.max(R.L * 1.4, Math.min(24, R.L * 1.1 + sc.v * 0.32));
  let dLook = clamp(clampInside(R, sc.s + Ld, lineAt(G, sc.s + Ld)), -G.hw * 0.65, G.hw * 0.65);
  // Guide the field around active wrecks, stopped cars, and recovery scenes
  if (!deploying && !pitting && R.hazardZones && R.hazardZones.length) {
    for (let hi = 0; hi < R.hazardZones.length; hi++) {
      const hz = R.hazardZones[hi];
      const g = wrapDs(hz.s - sc.s, G.L);
      const aheadScan = clamp(Math.max(140, sc.v * 5.0 + (hz.counterFlow ? 30 : 0)), 120, 180);
      const behindScan = (hz.lenHalf || 8) + R.L * 2.5;
      if (g < -behindScan || g > aheadScan) continue;
      const limSc = G.hw - R.W * 0.65;
      const safeLo = clamp(hz.safeLo, -limSc, limSc);
      const safeHi = clamp(hz.safeHi, -limSc, limSc);
      const tgtD = clamp(dLook, Math.min(safeLo, safeHi), Math.max(safeLo, safeHi));
      const nearDist = (hz.lenHalf || 8) + Math.max(35, sc.v * 1.8);
      const u = g <= nearDist ? 1 : clamp(1 - (g - nearDist) / Math.max(1, aheadScan - nearDist), 0, 1);
      dLook = dLook + (tgtD - dLook) * u;
    }
  }
  if (pit && deploying) {
    const sLookRel = sRelOf(G, sc.s + Ld);
    if (sLookRel >= pit.limitEndS - 60 && sLookRel <= pit.exitEndS + 4) dLook = pitOffsetAt(G, sLookRel);
  } else if (pit && pitting) {
    const sLookRel = sRelOf(G, sc.s + Ld);
    const fastD = pit.fastD ?? pit.laneD, boxD = pit.boxD ?? pit.laneD;
    if (sLookRel >= pit.entryStartS - 18 && sLookRel <= pit.exitEndS) {
      const blend = clamp((sLookRel - (pit.entryStartS - 12)) / Math.max(10, pit.blendLen), 0, 1);
      const edgeD = pit.side * (G.hw - R.W * 0.8);
      dLook = edgeD + (fastD - edgeD) * blend;
      if (sLookRel > stopS - 36) dLook = fastD + (boxD - fastD) * clamp((sLookRel - (stopS - 36)) / 30, 0, 1);
    } else if (sLookRel < pit.entryStartS && sLookRel > pit.entryStartS - 120) {
      dLook = pit.side * (G.hw - R.W * 1.1);
    }
  }
  if (sc.dTgt == null) sc.dTgt = sc.d;
  const maxLatRate = (deploying || pitting) ? 5.5 : 4.0;
  sc.dTgt += clamp(dLook - sc.dTgt, -maxLatRate * h, maxLatRate * h);
  const tp = pose(G, sc.s + Ld, sc.dTgt);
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

  const scInPit = !!pit && (pitting || deploying) && sRel >= pit.entryStartS - 20 && sRel <= pit.exitEndS + 10;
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
    const sRelAfter = sRelOf(G, sc.s);
    const parked = sRelAfter >= stopS - 3 && sRelAfter <= pit.exitEndS && Math.abs(sc.d) > G.hw * 1.05 && sc.v < 1.0;
    if (parked) {
      sc.standby = true; sc.pitting = false; sc.vTgtS = null; sc.dTgt = null;
      sc.v = 0; sc.vx = 0; sc.vy = 0; sc.omega = 0; sc.in.thr = 0; sc.in.brk = 1;
      R.scPhase = 'STANDBY_IN_PITS';
      return;
    }
    if (sc.pitDoneT > Math.max(60, G.L / 12)) { initStandbySafetyCar(R); R.scPhase = 'STANDBY_IN_PITS'; return; }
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

function endCaution(R, train, ev, rng) {
  R.sc = 0; R.scLead = null; R.scInCalled = false;
  for (let i = 0; i < train.length; i++) {
    const c = train[i];
    c.scAhead = null; c.scAhead2 = null;
    // Human reaction time on the green flag: skilled drivers react faster, cars further back wait for the gap to open
    c.restartReactT = 0.12 + (1 - (c.drv?.skill ?? 0.6)) * 0.22 + (rng ? rng() : 0.5) * 0.14 + Math.min(0.45, i * 0.04);
  }
  ev.push({ type: 'scEnd' });
}

const recoveryComplete = R => R.trucks.length === 0 && R.cars.every(c =>
  c.rec !== 'wait' && c.rec !== 'marshal_wait' && c.rec !== 'marshal_pull' && c.rec !== 'work' && c.rec !== 'towed');

export function scTick(R, act, h, ev, rng) {
  const G = R.G, sc = R.scCar, pit = G.pit;
  if (R.sc <= 0) {
    if (sc) stepSafetyCar(R, null, h);
    return;
  }
  const train = act.filter(c => !c.done).sort((a, b) => b.p - a.p), lead = train[0];
  R.scT += h; R.scLead = lead || null;
  if (sc) stepSafetyCar(R, lead, h);
  const scOn = sc && !sc.standby ? sc : null;
  for (let i = 0; i < train.length; i++) {
    train[i].scAhead = i === 0 ? null : train[i - 1];
    train[i].scAhead2 = i >= 2 ? train[i - 2] : (i === 1 ? scOn : null);
  }
  if (!lead) return;
  if (R.scPhase === 'gather') R.scPhase = 'PACING'; // legacy alias
  const sRel = sc ? sRelOf(G, sc.s) : 0;
  const phase = R.scPhase;
  if (phase === 'DEPLOYING') {
    if (sc && ((sRel >= pit.exitEndS && Math.abs(sc.d) <= G.hw * 0.95) || (R.scT > 6 && Math.abs(sc.d) <= G.hw))) {
      R.scPhase = 'CATCHING_LEADER';
      R.scPickup = null;
    } else if (!sc) R.scPhase = 'PACING';
  } else if (phase === 'CATCHING_LEADER') {
    const g = wrapDs(sc.s - lead.s, G.L);
    // After a late deployment the leader may be nearly a lap behind
    // the pace car on the road. Estimate pickup from actual closing
    // distance, including slow corners. Start over if the leader changes.
    const gap = g < 0 ? g + G.L : g;
    if (R.scPickup?.id !== lead.id) R.scPickup = { id: lead.id, gap, t: R.scT };
    const pickup = R.scPickup, elapsed = R.scT - pickup.t;
    const limit = R.base * 4;
    const closing = (pickup.gap - gap) / Math.max(h, elapsed);
    const tooLate = elapsed >= R.base && gap - closing * (limit - R.scT) > R.L * 14;
    if (g > 0 && g < R.L * 14) {
      sc.p = lead.p + g / G.L;
      R.scPhase = 'PICKING_UP_FIELD'; R.scPickT = 0;
    } else if (R.scT > limit || (tooLate && recoveryComplete(R))) {
      R.scPhase = 'RETURNING_TO_PITS'; R.scInCalled = true; R.scInT = 0; ev.push({ type: 'scIn' });
    }
  } else if (phase === 'PICKING_UP_FIELD') {
    R.scPickT = (R.scPickT || 0) + h;
    const gLead = (sc.p - lead.p) * G.L;
    const same = train.filter(c => c.p > lead.p - 1);
    const bunched = same.every((c, i) => i === 0 || (same[i - 1].p - c.p) * G.L < R.L * 8);
    if ((gLead < R.L * 8 && bunched) || R.scPickT > R.base * 2.5) R.scPhase = 'PACING';
  } else if (phase === 'PACING') {
    const same = train.filter(c => c.p > lead.p - 1);
    const bunched = same.every((c, i) => i === 0 || (same[i - 1].p - c.p) * G.L < R.L * 7);
    // Once pickup times out, limping cars may never close the gap to the train.
    const gathered = bunched || R.scPickT > R.base * 2.5 || R.scT > R.base * 3;
    let ready = gathered && recoveryComplete(R) && R.scT > 8;
    if (R.scT > R.base * 7.5) {
      // Anti-deadlock: recall the crews, then force the track clear
      for (const c of R.cars) if (c.rec === 'wait' || c.rec === 'marshal_wait' || c.rec === 'marshal_pull' || c.rec === 'work' || c.rec === 'towed') clearWreck(R, c);
      for (const tr of R.trucks) { tr.hooked = false; tr.state = 'return'; }
      if (R.trucks.length === 0 || R.scT > R.base * 7.5 + R.base * 0.8) { R.trucks.length = 0; ready = true; }
    }
    if (ready) {
      R.scPhase = 'RETURNING_TO_PITS'; R.scInCalled = true; R.scInT = 0; ev.push({ type: 'scIn' });
    }
  } else if (phase === 'RETURNING_TO_PITS') {
    R.scInT = (R.scInT || 0) + h;
    // IRL procedure: once "SC in this lap" is called, peel into pit entry on approach (never mid-lap)
    if (!sc) { endCaution(R, train, ev, rng); return; }
    if (!sc.pitting && R.scInT > 1.5 && pit && sRel >= pit.entryStartS - 130 && sRel <= pit.entryStartS + 10) {
      sc.pitting = true; sc.pitDoneT = 0; sc.vTgtS = sc.v;
    }
    if (sc.pitting && pit && sRel >= pit.entryStartS - 10 && sRel <= pit.exitEndS && Math.abs(sc.d) > G.hw * 0.95) {
      endCaution(R, train, ev, rng);
    }
  }
}

// Drag a wreck just beyond the barrier line so it no longer sits on the racing surface.
export function clearWreck(R, c) {
  const G = R.G, wall = (c.d >= 0 ? G.wallPos?.[c.segIdx] : G.wallNeg?.[c.segIdx]) ?? R.wall;
  c.d = Math.sign(c.d || 1) * wall * 1.08;
  const cp = pose(G, c.s, c.d); c.x = cp.x; c.y = cp.y;
  c.v = 0; c.vx = 0; c.vy = 0; c.omega = 0; c.yawV = 0;
  c.fire = 0; c.rec = 'done';
}

function dispatchRecoveryTruck(R, G, pit, pitD, truckHalfL, modL, shortDir, headingFor, isIncomingInPitThroat, ev) {
  if (!(R.sc > 0 && R.trucks.length < 2)) return;
  const wait = R.cars.find(c => c.rec === 'wait');
  if (!wait) return;
  wait.rec = 'work';
  const incomingPitBusy = R.trucks.some(isIncomingInPitThroat);
  let retDir = shortDir(wait.s), dir = -retDir; // drive out the short way, tow back the same short way
  let spawnS = pit ? (dir > 0 ? modL(pit.limitEndS - 8) : modL(pit.limitStartS + 8)) : 0;
  let spawnD = (pit && incomingPitBusy) ? (pit.boxD ?? pitD) : pitD;
  if (pit) {
    const sRelW = sRelOf(G, wait.s);
    const pitWallAbs = G.hw + (Math.abs(pit.laneD) - pit.halfW - G.hw) * 0.5;
    const behindPitWall = wait.d * pit.side >= pitWallAbs;
    const inPitEntry = sRelW >= pit.entryStartS && sRelW < pit.limitStartS && (behindPitWall || sRelW <= pit.limitStartS - 18 || wait.d * pit.side >= G.hw * 0.5);
    const inPitLane = sRelW >= pit.limitStartS && sRelW <= pit.limitEndS && behindPitWall;
    const inPitExit = sRelW > pit.limitEndS && sRelW <= pit.exitEndS;
    if (inPitEntry || (inPitLane && sRelW <= 0)) {
      // Direct forward approach from pit entry along the pit lane, then continue forward to pit bay
      dir = 1; retDir = 1;
      const spawnSRel = Math.min(pit.limitStartS - 18, sRelW - 22);
      spawnS = modL(spawnSRel);
      spawnD = pitOffsetAt(G, spawnSRel);
    } else if (inPitLane && sRelW > 0) {
      dir = -1; retDir = -1;
      const spawnSRel = sRelW <= pit.limitEndS - 30 ? pit.limitEndS - 8 : Math.max(pit.limitEndS + 18, sRelW + 22);
      spawnS = modL(spawnSRel);
      spawnD = spawnSRel <= pit.limitEndS ? (incomingPitBusy ? (pit.boxD ?? pitD) : pitD) : pitOffsetAt(G, spawnSRel);
    } else if (inPitExit) {
      retDir = -1;
      if (sRelW >= pit.limitEndS + 26) {
        dir = 1;
        spawnS = modL(pit.limitEndS - 8);
        spawnD = incomingPitBusy ? (pit.boxD ?? pitD) : pitD;
      } else {
        dir = -1;
        const spawnSRel = sRelW + 22;
        spawnS = modL(spawnSRel);
        spawnD = pitOffsetAt(G, spawnSRel);
      }
    }
  }
  const ps0 = pose(G, spawnS, spawnD);
  const th0 = headingFor(spawnS, dir);
  R.truckSeq = (R.truckSeq || 0) + 1;
  R.trucks.push({
    id: R.truckSeq,
    p: spawnS / G.L, s: spawnS, d: spawnD, segIdx: idx(G, spawnS),
    x: ps0.x, y: ps0.y, theta: th0, vx: 0, vy: 0, omega: 0,
    v: 0, vLon: 0, vLat: 0, beta: 0, axLon: 0, yaw: 0,
    z: 0, vz: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0,
    isAirborne: false, landImp: 0, rollImp: 0, braking: false,
    steerBias: 0, latGripPen: 0, frontAeroLoss: 0, rearAeroLoss: 0, puncture: 0, interlockT: 0,
    in: { thr: 0, brk: 0, str: 0, rev: false },
    state: 'enroute', targetCarId: wait.id, workT: 0, workDur: 4.2, crewProg: 0, hooked: false,
    dir, retDir, counterFlow: dir < 0, afterTurn: 'stage', turnT: 0, turnLegT: 0, turnLeg: 0, creepT: 0,
    stageT: 0, alignT: 0, alignResets: 0, alignStuckT: 0, alignParked: false,
    boomLocalX: -truckHalfL * 1.15, carAttachLocalX: R.L * 0.44,
    cableLen: Math.max(1.2, R.L * 0.55), cableLenNom: Math.max(1.2, R.L * 0.55), cableTension: 0, cableDist: 0, towLoad: 0,
    boomX: ps0.x, boomY: ps0.y, attachX: ps0.x, attachY: ps0.y,
    _syncS: spawnS, stuckT: 0, stuckCycles: 0,
  });
  ev.push({ type: 'truckDispatch', c: wait });
}

// Choose accessible hitch end of tgt and compute two-point staging poses in (s, d).
function computeTruckStaging(R, G, pit, truckHalfL, truckHalfW, modL, headingFor, tr, tgt) {
  const boundsAt = (sVal, dRef) => {
    const seg = idx(G, sVal);
    let lo = -(G.wallNeg?.[seg] ?? R.wall);
    let hi = (G.wallPos?.[seg] ?? R.wall);
    if (pit) {
      const sr = sRelOf(G, sVal);
      const pitOuter = Math.abs(pit.laneD) + pit.halfW + 0.8;
      const pitWallAbs = G.hw + (Math.abs(pit.laneD) - pit.halfW - G.hw) * 0.5;
      if (sr >= pit.entryStartS && sr <= pit.exitEndS) {
        if (pit.side > 0) hi = Math.max(hi, pitOuter);
        else lo = Math.min(lo, -pitOuter);
      }
      if (sr >= pit.limitStartS && sr <= pit.limitEndS) {
        if (dRef * pit.side >= pitWallAbs) {
          if (pit.side > 0) lo = Math.max(lo, pitWallAbs + 0.35);
          else hi = Math.min(hi, -(pitWallAbs + 0.35));
        } else {
          if (pit.side > 0) hi = Math.min(hi, pitWallAbs - 0.35);
          else lo = Math.max(lo, -(pitWallAbs - 0.35));
        }
      }
    }
    return { lo, hi };
  };
  const fX = tgt.x + Math.cos(tgt.theta) * (R.L * 0.44);
  const fY = tgt.y + Math.sin(tgt.theta) * (R.L * 0.44);
  const rX = tgt.x - Math.cos(tgt.theta) * (R.L * 0.44);
  const rY = tgt.y - Math.sin(tgt.theta) * (R.L * 0.44);
  const seg = tgt.segIdx ?? idx(G, tgt.s);
  const tgtB = boundsAt(tgt.s, tgt.d);
  const fProj = project(G, fX, fY, seg);
  const rProj = project(G, rX, rY, seg);
  const fWallClr = Math.min(tgtB.hi - fProj.d, fProj.d - tgtB.lo);
  const rWallClr = Math.min(tgtB.hi - rProj.d, rProj.d - tgtB.lo);
  const retAng = headingFor(tgt.s, tr.retDir);
  const fAlign = Math.cos(retAng) * (fX - tgt.x) + Math.sin(retAng) * (fY - tgt.y);
  const rAlign = Math.cos(retAng) * (rX - tgt.x) + Math.sin(retAng) * (rY - tgt.y);
  // Prefer an end with barrier clearance (> 1.1 m), then the end facing stagePose (+retDir)
  const fScore = (fWallClr < 1.1 ? -10 : 0) + fAlign;
  const rScore = (rWallClr < 1.1 ? -10 : 0) + rAlign;
  const useFront = fScore >= rScore;
  const ax = useFront ? fX : rX, ay = useFront ? fY : rY;
  // stagePose sits ~1.3 truck lengths ahead of tgt's bumper along retDir so the reverse leg is short and straight
  const dStage = truckHalfL * 2.6 + R.L * 0.55;
  const stageS = modL(tgt.s + tr.retDir * dStage);
  const stSRel = sRelOf(G, stageS);
  const stInPit = !!(pit && stSRel >= pit.entryStartS && stSRel <= pit.exitEndS);
  const stB = boundsAt(stageS, tgt.d);
  const stPad = stInPit ? 0.35 : 0.8;
  const stLo = stB.lo + truckHalfW + stPad;
  const stHi = stB.hi - truckHalfW - stPad;
  const stageD = stLo <= stHi ? clamp(tgt.d, stLo, stHi) : (stB.lo + stB.hi) * 0.5;
  // Shift turnPose inward and give extra longitudinal room when tgt is near a wall
  const nearWall = Math.min(tgtB.hi - tgt.d, tgt.d - tgtB.lo) < 3.2;
  const dTurn = nearWall ? Math.max(14.0, dStage + 5.5) : Math.max(11.0, dStage + 3.0);
  const turnS = modL(tgt.s + tr.retDir * dTurn);
  const tSRel = sRelOf(G, turnS);
  const tInPit = !!(pit && tSRel >= pit.entryStartS && tSRel <= pit.exitEndS);
  const tB = boundsAt(turnS, tgt.d);
  const tPad = tInPit ? 0.4 : 1.2;
  const tLo = tB.lo + truckHalfW + tPad;
  const tHi = tB.hi - truckHalfW - tPad;
  let turnD;
  if (tInPit) {
    turnD = tLo <= tHi ? clamp(tgt.d, tLo, tHi) : (tB.lo + tB.hi) * 0.5;
  } else {
    const turnMargin = nearWall ? Math.min(G.hw * 0.55, 4.2) : 0;
    const maxTurnDPos = nearWall ? Math.min(G.hw * 0.85, Math.max(0, tHi - turnMargin)) : Math.max(0, tHi);
    const maxTurnDNeg = nearWall ? Math.min(G.hw * 0.85, Math.max(0, -tLo - turnMargin)) : Math.max(0, -tLo);
    turnD = clamp(tgt.d, -maxTurnDNeg, maxTurnDPos);
  }
  return { useFront, ax, ay, stageS, stageD, turnS, turnD, axisAng: headingFor(stageS, tr.retDir), inPit: stInPit, lo: stLo, hi: stHi };
}

export function trucksTick(R, h, rng, ev) {
  const G = R.G, pit = G.pit, pitD = pit?.fastD ?? pit?.laneD ?? (G.pitSide * G.hw * 1.6), maxSpd = Math.min(18, Math.max(12, R.k * 0.28));
  const truckSpec = R.truckSpec;
  const truckHalfL = Math.max(2.3, R.L * 0.54);
  const truckHalfW = Math.max(1.05, R.W * 0.56);
  const truckWidth = truckHalfW * 2;
  const modL = x => ((x % G.L) + G.L) % G.L;
  const hugD = G.pitSide * G.hw * 0.88; // counter-flow trucks keep to the apron on the pit side
  const exitMouth = pit ? modL(pit.exitEndS) : 0, entryMouth = pit ? modL(pit.entryStartS) : 0;
  const headingFor = (s, dir) => { const a = G.ang[idx(G, s)]; return dir > 0 ? a : wrapA(a + Math.PI); };
  // Shortest way from a spot on the lap back to the pit: -1 = back along the lap to pit exit, +1 = on to pit entry
  const shortDir = s => (modL(s - exitMouth) < modL(entryMouth - s) ? -1 : 1);
  // Strict right-of-way: tow > return/working > enroute (tie-break by lower truck ID)
  const truckPrio = t => (t.state === 'tow' ? 3 : (t.state === 'enroute' ? 1 : 2));
  const hasRightOfWay = (a, b) => {
    const pa = truckPrio(a), pb = truckPrio(b);
    return pa !== pb ? pa > pb : (a.id || 0) < (b.id || 0);
  };
  const isIncomingInPitThroat = ot => {
    if (!pit || (ot.state !== 'tow' && ot.state !== 'return')) return false;
    const os = sRelOf(G, ot.s);
    if (os >= pit.entryStartS && os <= pit.exitEndS) return true;
    return ot.dir > 0 ? (os >= pit.entryStartS - 50 && os <= pit.exitEndS) : (os <= pit.exitEndS + 50 && os >= pit.entryStartS);
  };

  dispatchRecoveryTruck(R, G, pit, pitD, truckHalfL, modL, shortDir, headingFor, isIncomingInPitThroat, ev);
  const computeStaging = (tr, tgt) => computeTruckStaging(R, G, pit, truckHalfL, truckHalfW, modL, headingFor, tr, tgt);

  const syncTruckIfTeleported = tr => {
    if (Math.abs(wrapDs(tr.s - (tr._syncS ?? tr.s), G.L)) > 1.5) {
      const tp = pose(G, tr.s, tr.d);
      tr.x = tp.x; tr.y = tp.y; tr.theta = tp.a;
      tr.vx = Math.cos(tp.a) * (tr.v || 0);
      tr.vy = Math.sin(tp.a) * (tr.v || 0);
      tr.omega = 0; tr.segIdx = idx(G, tr.s);
      tr._syncS = tr.s;
    }
  };

  // Integrate the truck, collide with barriers and cars, and map back to track coordinates.
  const integrate = (tr, pitActive, holdBrake, ignoreCar) => {
    stepVehicle(tr, truckSpec, h, {
      surface: surfaceAt(G, tr.s, tr.d, tr.segIdx, pitActive),
      muScale: 0.96,
      bankRad: G.bank[tr.segIdx],
      bankSign: Math.sign(G.signedK[tr.segIdx]),
      trackNx: G.nx[tr.segIdx],
      trackNy: G.ny[tr.segIdx],
      kappa: G.ks[tr.segIdx],
    });
    if (holdBrake && tr.v < 0.15) { tr.vx = 0; tr.vy = 0; tr.v = 0; tr.omega = 0; }
    resolveCarWallCollision(tr, truckHalfL, truckHalfW, truckSpec.mass, truckSpec.Iz, G, R.wall, pitActive);
    const contacts = [];
    for (let ci = 0; ci < R.cars.length; ci++) {
      const oc = R.cars[ci];
      if (!oc || oc.ghost || oc.rec === 'done') continue;
      if (oc === ignoreCar && (tr.state !== 'tow' || holdBrake)) continue;
      const cHit = collectCarContacts(tr, oc, truckHalfL, truckHalfW, truckSpec.mass, truckSpec.Iz, R.veh.mass, R.veh.Iz, { openWheel: false, carKind: 'truck' });
      if (cHit) contacts.push(cHit);
    }
    if (contacts.length) solveContactConstraints(contacts, 4);
    const proj = project(G, tr.x, tr.y, tr.segIdx);
    tr.segIdx = proj.segIdx; tr.s = proj.s; tr.d = proj.d; tr.p = tr.s / G.L;
    tr.yaw = wrapA(tr.theta - proj.heading);
    tr._syncS = tr.s;
  };

  const pitBayAimD = (sLookRel, dir, bayS) => {
    const baseD = pitOffsetAt(G, sLookRel);
    if (bayS == null || !pit || sLookRel < pit.limitStartS || sLookRel > pit.limitEndS) return baseD;
    const fastD = pit.fastD ?? pit.laneD;
    const boxD = pit.boxD ?? pit.laneD;
    const distToBay = dir * (bayS - sLookRel);
    const blend = clamp((28 - distToBay) / 18, 0, 1);
    return fastD + (boxD - fastD) * blend;
  };

  const stepPhysicalTruck = (tr, targetS, targetD, cruiseSpd, stopAtTarget, pitActive, holdBrake, ignoreCar, allowOffTrack = false, pitBayS = null) => {
    syncTruckIfTeleported(tr);
    const dir = tr.dir || 1;
    const remDs = dir > 0 ? modL(targetS - tr.s) : modL(tr.s - targetS);
    let wantD = targetD;
    const surfNow = surfaceAt(G, tr.s, tr.d, tr.segIdx, pitActive);
    const offRoadNow = surfNow === 'grass' || surfNow === 'gravel' || surfNow === 'dirt';
    const effCruise = offRoadNow ? Math.min(cruiseSpd, 9.5) : cruiseSpd;

    // Obstacle avoidance around slow/stopped cars under caution
    let trafficCap = effCruise;
    if (!holdBrake) {
      for (let ci = 0; ci < R.cars.length; ci++) {
        const oc = R.cars[ci];
        if (!oc || oc === ignoreCar || oc.ghost || oc.rec === 'done' || oc.rec === 'towed') continue;
        const ds = dir * wrapDs(oc.s - tr.s, G.L);
        if (ds > -2 && ds < 26) {
          const dd = Math.abs(oc.d - wantD);
          if (dd < R.W * 1.55) {
            const shift = (oc.d >= 0 ? -1 : 1) * (R.W * 1.85);
            if (!pitActive) wantD = clamp(oc.d + shift, -G.hw * 0.92, G.hw * 0.92);
            if (ds > 0 && ds < 14 && Math.abs(oc.d - tr.d) < R.W * 1.4) {
              trafficCap = Math.min(trafficCap, dir > 0 ? Math.max(3, (oc.v || 0) * 0.85) : 3);
            }
          }
        }
      }
    }

    // Single-file discipline, pit-lane throat gate/pull-aside yield, and on-track head-on passing
    let pitYieldD = null;
    let truckPassActive = false;
    if (!holdBrake && R.trucks.length > 1) {
      const sNowRel = sRelOf(G, tr.s);
      const trInPit = !!(pit && pitActive && sNowRel >= pit.entryStartS && sNowRel <= pit.exitEndS);
      for (let ti = 0; ti < R.trucks.length; ti++) {
        const ot = R.trucks[ti];
        if (ot === tr) continue;
        const dsT = dir * wrapDs(ot.s - tr.s, G.L);
        const otSRel = sRelOf(G, ot.s);
        const otInPit = !!(pit && otSRel >= pit.entryStartS && otSRel <= pit.exitEndS);
        const otRow = hasRightOfWay(ot, tr);
        const clearBehind = ot.state === 'tow' ? (truckHalfL * 2 + R.L * 2.2) : (truckHalfL * 3.0);

        if (ot.dir === dir) {
          // Same-direction single-file following
          if (dsT > 0 && dsT < R.L * 4.5) {
            const gapT = Math.max(0, dsT - truckHalfL * 2.6);
            const vFollowT = gapT <= 1.0 ? 0 : Math.sqrt(Math.max(0, (ot.v || 0) * (ot.v || 0) + 2 * 3.5 * gapT));
            trafficCap = Math.min(trafficCap, vFollowT);
          }
        }

        // Pit-lane throat gate & pull-aside yield (lower-priority truck yields to incoming tow/return)
        if (trInPit && otRow && (otInPit || isIncomingInPitThroat(ot))) {
          const oncoming = ot.dir !== dir;
          if ((oncoming && dsT > -clearBehind && dsT < 110) || (!oncoming && dsT > 0 && dsT < 45)) {
            const boxD = pit.boxD ?? pit.laneD;
            const maxApron = pit.halfW - truckHalfW - 0.3;
            pitYieldD = clamp(boxD, pit.laneD - maxApron, pit.laneD + maxApron);
            const onApron = Math.abs(tr.d - pitYieldD) <= 1.1;
            trafficCap = Math.min(trafficCap, (onApron || dsT < 14) ? 0 : 3.5);
            continue;
          }
        }

        // On-track head-on passing (or passing a stationary/aligning truck)
        const otStationary = ot.state === 'work' || ot.state === 'align' || ot.state === 'stage' || ot.state === 'turnaround' || (ot.v || 0) < 1.5;
        if (!trInPit && (ot.dir !== dir || otStationary) && dsT > -clearBehind && dsT < 62) {
          const minLatSep = truckWidth * 2.2;
          if (otRow && (Math.abs(ot.d - wantD) < minLatSep || Math.abs(ot.d - tr.d) < minLatSep)) {
            const seg = tr.segIdx ?? idx(G, tr.s);
            const wPos = (G.wallPos?.[seg] ?? R.wall) - truckHalfW - 0.8;
            const wNeg = (G.wallNeg?.[seg] ?? R.wall) - truckHalfW - 0.8;
            const passSign = (wPos - ot.d) >= (wNeg + ot.d) ? 1 : -1;
            wantD = clamp(ot.d + passSign * minLatSep, -wNeg, wPos);
            truckPassActive = true;
          }
          // Short-range brake/yield fallback if separation drops below safe clearance
          if (dsT > 0 && dsT < truckHalfL * 5.5 && Math.abs(ot.d - tr.d) < truckWidth * 1.35) {
            if (otRow) {
              trafficCap = Math.min(trafficCap, dsT < truckHalfL * 3.5 ? 0 : 2.5);
            } else if (dsT < truckHalfL * 3.2 && Math.abs(ot.d - tr.d) < truckWidth * 1.15) {
              trafficCap = 0;
            }
          }
        }
      }
    }

    if (holdBrake) {
      tr.in.thr = 0; tr.in.brk = 1; tr.in.str = 0; tr.in.rev = false;
    } else {
      // Curvature lookahead speed limit so the heavy truck corners cleanly
      let vCap = Math.min(effCruise, trafficCap);
      const nLook = Math.min(35, Math.ceil(65 / G.ds));
      for (let j = 1; j <= nLook; j++) {
        const k = (((tr.segIdx + dir * j) % G.N) + G.N) % G.N;
        const dist = j * G.ds;
        const kap = Math.max(G.ks[k], Math.abs(G.signedK[k]));
        if (kap > 0.002) {
          const b = G.bank[k] || 0;
          const vc = maxCornerSpeedTrig(truckSpec, kap, Math.cos(b), Math.sin(b), offRoadNow ? 0.62 : 0.78, 1.0, effCruise);
          const vAllow = Math.sqrt(vc * vc + 2 * 5.2 * dist);
          if (vAllow < vCap) vCap = vAllow;
        }
      }
      if (stopAtTarget) {
        const rem = remDs > G.L - R.L * 3 ? 0 : remDs;
        const vStop = rem < 1.2 ? 0 : Math.sqrt(2 * 4.5 * Math.max(0, rem - 0.8));
        vCap = Math.min(vCap, vStop);
      }

      const lookM = clamp(5.5 + (tr.v || 0) * 0.42, 5.5, 18.0);
      const aimS = tr.s + dir * lookM;
      let aimD;
      const sLookRel = sRelOf(G, aimS);
      if (pitActive && pit && sLookRel >= pit.entryStartS && sLookRel <= pit.exitEndS) {
        const pitWallAbs = G.hw + (Math.abs(pit.laneD) - pit.halfW - G.hw) * 0.5;
        const wallBlocksWant = sLookRel >= pit.limitStartS && sLookRel <= pit.limitEndS
          && ((tr.d * pit.side >= pitWallAbs) !== (wantD * pit.side >= pitWallAbs));
        if (pitYieldD !== null) {
          aimD = pitYieldD;
        } else if (tr.state === 'enroute' && allowOffTrack && pitBayS === null && !wallBlocksWant) {
          aimD = wantD;
        } else {
          aimD = pitBayAimD(sLookRel, dir, pitBayS); // follow pit road and pull into garage apron
        }
        const sNowRel = sRelOf(G, tr.s);
        const inChuteNow = (sNowRel >= pit.entryStartS && sNowRel < pit.limitStartS) || (sNowRel > pit.limitEndS && sNowRel <= pit.exitEndS);
        if (inChuteNow && pitYieldD === null && !(tr.state === 'enroute' && allowOffTrack) && Math.abs(tr.d - pitOffsetAt(G, sNowRel)) > 2.0) vCap = Math.min(vCap, 5.5);
      } else if (pitActive) {
        aimD = wantD;
      } else if (allowOffTrack || truckPassActive) {
        const sAimIdx = idx(G, aimS);
        const wPos = (G.wallPos?.[sAimIdx] ?? R.wall) - truckHalfW - 0.6;
        const wNeg = (G.wallNeg?.[sAimIdx] ?? R.wall) - truckHalfW - 0.6;
        aimD = clamp(wantD, -wNeg, wPos);
      } else {
        aimD = clampInside(R, aimS, wantD);
      }
      const aim = pose(G, aimS, aimD);
      const dx = aim.x - tr.x, dy = aim.y - tr.y;
      const dist = Math.hypot(dx, dy) || 1;
      const alpha = wrapA(Math.atan2(dy, dx) - tr.theta);
      const delta = Math.atan2(2 * truckSpec.wb * Math.sin(alpha), Math.max(3.5, dist));
      const yawDamp = 0.45 * clamp(tr.beta || 0, -0.5, 0.5) - 0.18 * (tr.omega || 0);
      tr.in.str = clamp(delta / truckSpec.maxSteer + yawDamp, -1, 1);

      const errV = vCap - (tr.v || 0);
      if (vCap < 0.4 && (tr.v || 0) < 1.0) {
        tr.in.thr = 0; tr.in.brk = 1; tr.in.rev = false;
      } else {
        let thrCmd = errV > 0.25 ? clamp(errV / 4.5, 0, 1) : 0;
        // Low-speed traction & stability control so the truck never spins out on grass/gravel
        if (Math.abs(tr.beta || 0) > 0.14 || (tr.rearSat || 0) > 0.85) thrCmd *= 0.35;
        tr.in.thr = thrCmd;
        tr.in.brk = errV < -0.5 ? clamp(-errV / 5.5, 0, 1) : 0;
        tr.in.rev = false;
      }

      // Stuck recovery: latched reverse-and-realign cycle if blocked or pinned against a wall (never reverse while towing or in pits)
      if (tr.state !== 'tow' && !pitActive && (tr.revT || 0) > 0) {
        tr.revT = Math.max(0, tr.revT - h);
        tr.in.rev = true; tr.in.thr = 0.5; tr.in.brk = 0;
        tr.in.str = Math.sign(tr.yaw || tr.d || 1) * 0.85;
      } else if (tr.state !== 'tow' && !pitActive) {
        const fwdV = (tr.vx || 0) * Math.cos(tr.theta) + (tr.vy || 0) * Math.sin(tr.theta);
        if (vCap > 2.5 && fwdV < 0.6 && Math.abs(tr.v || 0) < 0.6) tr.stuckT = (tr.stuckT || 0) + h;
        else tr.stuckT = Math.max(0, (tr.stuckT || 0) - h * 2);
        if (tr.stuckT > 1.0) {
          tr.stuckT = 0;
          tr.revT = 1.6;
          tr.stuckCycles = (tr.stuckCycles || 0) + 1;
        }
      }
    }
    integrate(tr, pitActive, holdBrake, ignoreCar);
  };

  // Smooth physical turnaround: alternating forward/reverse legs on full lock (no instant 180° snap).
  const turnaroundStep = (tr, targetDir, pitActive, ignoreCar) => {
    syncTruckIfTeleported(tr);
    tr.turnT += h; tr.turnLegT += h;
    const err = wrapA(headingFor(tr.s, targetDir) - tr.theta), sgn = err >= 0 ? 1 : -1;
    const vFwd = (tr.vx || 0) * Math.cos(tr.theta) + (tr.vy || 0) * Math.sin(tr.theta);
    // Allow enough time in each leg to brake, reverse direction, and actually rotate before switching
    if (tr.turnLegT > 2.2 || (tr.turnLegT > 1.15 && Math.abs(vFwd) < 0.15)) {
      tr.turnLeg = 1 - tr.turnLeg; tr.turnLegT = 0;
    }
    if (tr.turnLeg === 0) {
      tr.in.rev = false; tr.in.str = sgn;
      if (vFwd < -0.25) { tr.in.thr = 0; tr.in.brk = 0.75; }
      else { tr.in.thr = vFwd < 3.8 ? 0.65 : 0; tr.in.brk = vFwd > 4.4 ? 0.4 : 0; }
    } else {
      tr.in.rev = true; tr.in.str = -sgn;
      if (vFwd > 0.25) { tr.in.thr = 0; tr.in.brk = 0.75; }
      else { tr.in.thr = vFwd > -2.8 ? 0.65 : 0; tr.in.brk = vFwd < -3.4 ? 0.4 : 0; }
    }
    integrate(tr, pitActive, false, ignoreCar);
    return Math.abs(err);
  };

  for (let i = R.trucks.length - 1; i >= 0; i--) {
    const tr = R.trucks[i], tgt = R.cars[tr.targetCarId];
    if (!tgt) { R.trucks.splice(i, 1); continue; }
    const sRel = sRelOf(G, tr.s);
    const dir = tr.dir || 1;
    const inPitSpan = !!(pit && sRel >= pit.entryStartS - 30 && sRel <= pit.exitEndS + 20);
    tr.counterFlow = dir < 0;

    // Never tension a cable through the solid pit wall. Hand a stranded
    // trackside car to the local crew when the truck is already inside.
    if (pit && (tr.state === 'stage' || tr.state === 'align' || tr.state === 'work' || tr.state === 'tow')
        && sRel >= pit.limitStartS && sRel <= pit.limitEndS) {
      const targetS = sRelOf(G, tgt.s);
      const wall = (G.hw + Math.abs(pit.laneD) - pit.halfW) * 0.5;
      if (targetS >= pit.limitStartS && targetS <= pit.limitEndS && tr.d * pit.side > wall && tgt.d * pit.side < wall) {
        tr.hooked = false;
        tr.state = 'return';
        tgt.rec = 'wait';
      }
    }

    if (tr.state === 'enroute') {
      const stg = computeStaging(tr, tgt);
      const sameDir = dir === tr.retDir;
      // Always place stagePose on tgt.s + retDir * dStage so the truck's rear faces tgt.
      // If arriving same-direction, route past tgt on the clear lateral side to reach stagePose.
      const goalS = sameDir ? stg.stageS : stg.turnS;
      const remDs = dir > 0 ? modL(goalS - tr.s) : modL(tr.s - goalS);
      const closeApproach = remDs < 55;
      let clearSideD = tgt.d >= 0
        ? Math.max(-G.hw * 0.78, tgt.d - R.W * 2.2)
        : Math.min(G.hw * 0.78, tgt.d + R.W * 2.2);
      if (stg.inPit) {
        const roomHi = stg.hi - tgt.d, roomLo = tgt.d - stg.lo;
        clearSideD = clamp(tgt.d + (roomHi >= roomLo ? 1 : -1) * R.W * 1.9, stg.lo, stg.hi);
      }
      const passingTgt = sameDir && Math.abs(wrapDs(tr.s - tgt.s, G.L)) < R.L * 2.5 && (dir * wrapDs(tgt.s - tr.s, G.L) > -R.L * 0.8);
      // Keep enroute trucks single-file on the pit-side apron until close approach so racing cars have a clear lane
      const farD = hugD;
      const wantD = passingTgt ? clearSideD : (closeApproach ? (sameDir ? stg.stageD : stg.turnD) : farD);
      const approachSpd = (remDs < 35 ? Math.min(maxSpd, 10.5) : maxSpd) * (dir < 0 ? 0.85 : 1);
      stepPhysicalTruck(tr, goalS, wantD, approachSpd, true, inPitSpan, false, tgt, closeApproach);
      tr.cableTension = 0; tr.towLoad = 0;
      const goalPose = pose(G, goalS, sameDir ? stg.stageD : stg.turnD);
      const distToGoal = Math.hypot(tr.x - goalPose.x, tr.y - goalPose.y);
      const distToCar = Math.hypot(tr.x - tgt.x, tr.y - tgt.y);
      const postRem = dir > 0 ? modL(goalS - tr.s) : modL(tr.s - goalS);
      const reached = (distToGoal < R.L * 1.35 && tr.v < 4.5) || postRem < 1.4 || postRem > G.L - R.L * 1.2;
      const stuckNear = distToCar < R.L * 3.5 && (tr.stuckCycles || 0) >= 2;
      if (reached || stuckNear) {
        tr.stuckT = 0; tr.stuckCycles = 0;
        if (sameDir) {
          tr.dir = tr.retDir; tr.counterFlow = tr.dir < 0;
          tr.state = 'stage'; tr.stageT = 0; tr.alignResets = 0;
        } else {
          tr.state = 'turnaround'; tr.afterTurn = 'stage';
          tr.turnT = 0; tr.turnLegT = 0; tr.turnLeg = 0;
        }
      }
    } else if (tr.state === 'turnaround') {
      const err = turnaroundStep(tr, tr.retDir, inPitSpan, tr.afterTurn === 'stage' ? tgt : null);
      if ((err < 0.35 && tr.turnT > 0.8) || tr.turnT > 14) {
        tr.dir = tr.retDir; tr.counterFlow = tr.dir < 0;
        tr.state = tr.afterTurn;
        tr.revT = 0; tr.stuckT = 0; tr.stuckCycles = 0;
        if (tr.state === 'stage') {
          tr.stageT = 0; tr.alignResets = 0;
        }
      }
    } else if (tr.state === 'stage') {
      // Drive forward cleanly onto stagePose (aligned to tgt.d and retDir) so the reverse leg is short and straight
      syncTruckIfTeleported(tr);
      const stg = computeStaging(tr, tgt);
      tr.stageT = (tr.stageT || 0) + h;
      const stPose = pose(G, stg.stageS, stg.stageD);
      const dSt = Math.hypot(stPose.x - tr.x, stPose.y - tr.y);
      const angErr = Math.abs(wrapA(stg.axisAng - tr.theta));
      const remSt = tr.retDir * wrapDs(stg.stageS - tr.s, G.L);
      const latSt = Math.abs(tr.d - stg.stageD);
      const vFwd = (tr.vx || 0) * Math.cos(tr.theta) + (tr.vy || 0) * Math.sin(tr.theta);
      const alignedAtStage = (dSt < 2.2 || (remSt < 1.2 && latSt < 1.6)) && angErr < 0.26;
      if (alignedAtStage || tr.stageT > 8.5) {
        tr.state = 'align';
        tr.alignT = 0; tr.alignStuckT = 0; tr.alignParked = false;
      } else {
        // Pure-pursuit forward to stagePose (plus a short lead along axisAng when merging laterally so we finish straight)
        const leadM = latSt > 1.2 ? Math.min(8.0, latSt * 1.1) : 1.5;
        const goalS = remSt > 1.0 ? stg.stageS : modL(tr.s + tr.retDir * leadM);
        const goalP = pose(G, goalS, stg.stageD);
        const dx = goalP.x - tr.x, dy = goalP.y - tr.y;
        const dist = Math.hypot(dx, dy) || 1;
        const alpha = wrapA(Math.atan2(dy, dx) - tr.theta);
        const delta = Math.atan2(2 * truckSpec.wb * Math.sin(alpha), Math.max(3.2, dist));
        tr.in.rev = false;
        tr.in.str = clamp(delta / truckSpec.maxSteer, -1, 1);
        if (vFwd < -0.15) {
          tr.in.thr = 0; tr.in.brk = 0.85;
        } else {
          const tgtSpd = clamp(Math.max(dSt, latSt * 1.4) * 0.65, 2.0, 6.0);
          tr.in.thr = vFwd < tgtSpd ? clamp((tgtSpd - vFwd) / 3.0, 0.25, 0.75) : 0;
          tr.in.brk = vFwd > tgtSpd + 0.6 ? 0.5 : 0;
        }
        integrate(tr, inPitSpan, false, tgt);
      }
      tr.cableTension = 0; tr.towLoad = 0;
    } else if (tr.state === 'align') {
      // Reverse straight back onto tgt's bumper; only enter 'work' once parked and stopped with brake held
      const stg = computeStaging(tr, tgt);
      const boomX = tr.x + Math.cos(tr.theta) * tr.boomLocalX;
      const boomY = tr.y + Math.sin(tr.theta) * tr.boomLocalX;
      const ax = stg.ax, ay = stg.ay;
      const near = Math.hypot(ax - boomX, ay - boomY);
      const vFwd = (tr.vx || 0) * Math.cos(tr.theta) + (tr.vy || 0) * Math.sin(tr.theta);
      const rearHeading = wrapA(tr.theta + Math.PI);
      const toBumper = Math.atan2(ay - boomY, ax - boomX);
      const headingErr = wrapA(toBumper - rearHeading);
      const latErr = -(boomX - ax) * Math.sin(stg.axisAng) + (boomY - ay) * Math.cos(stg.axisAng);
      tr.carAttachLocalX = stg.useFront ? R.L * 0.44 : -R.L * 0.44;
      tr.boomX = boomX; tr.boomY = boomY;
      tr.attachX = ax; tr.attachY = ay;
      tr.cableDist = near;
      tr.cableTension = 0; tr.towLoad = 0;

      if (!tr.alignParked) {
        syncTruckIfTeleported(tr);
        tr.alignT = (tr.alignT || 0) + h;
        const closeEnough = near <= R.L * 0.65 && Math.abs(headingErr) <= 0.25;
        const veryClose = near <= R.L * 0.55;
        const seg = tr.segIdx ?? idx(G, tr.s);
        const wPos = (G.wallPos?.[seg] ?? R.wall);
        const wNeg = (G.wallNeg?.[seg] ?? R.wall);
        const wallBlocked = Math.min(wPos - tr.d, wNeg + tr.d) < truckHalfW + 1.2;
        if (Math.abs(vFwd) < 0.18 && tr.alignT > 0.7) tr.alignStuckT = (tr.alignStuckT || 0) + h;
        else tr.alignStuckT = Math.max(0, (tr.alignStuckT || 0) - h * 2);

        if (closeEnough || veryClose) {
          tr.alignParked = true;
        } else if (Math.abs(headingErr) > 0.35 && near > R.L * 0.95 && (tr.alignResets || 0) < 1 && tr.alignT > 0.8) {
          // One pull-forward reset back to stagePose to straighten out
          tr.alignResets = (tr.alignResets || 0) + 1;
          tr.state = 'stage'; tr.stageT = 0;
        } else if ((wallBlocked && (tr.alignStuckT || 0) > 1.0 && near <= R.L * 1.6) || (tr.alignStuckT || 0) > 2.0 || tr.alignT > 12.5) {
          // Only fall back to wider winch envelope when wall-blocked or timed out
          tr.alignParked = true;
        } else {
          // Pure reverse-align: steer rear directly toward bumper with gentle damped lateral bias
          const latCorr = clamp(latErr / Math.max(4.5, near), -0.18, 0.18);
          const aimErr = wrapA(headingErr + latCorr);
          const tgtRevSpd = clamp((near - R.L * 0.35) * 0.55, 0.55, 2.4);
          tr.in.rev = true;
          tr.in.str = clamp(-aimErr * 1.8, -1, 1);
          tr.in.thr = vFwd > -tgtRevSpd ? 0.48 : 0;
          tr.in.brk = vFwd < -(tgtRevSpd + 0.35) ? 0.5 : 0;
          integrate(tr, inPitSpan, false, tgt);
        }
      }
      if (tr.alignParked) {
        // Hold full brake until completely stopped before entering 'work' (crew exit)
        stepPhysicalTruck(tr, tr.s, tr.d, 0, true, inPitSpan, true, tgt);
        if (Math.abs(tr.v || 0) < 0.25) {
          tr.vx = 0; tr.vy = 0; tr.v = 0; tr.omega = 0;
          tr.state = 'work';
          tr.workDur = (tgt.fire > 0.2 ? 4.8 : 4.0) + rng() * 0.8;
          tr.workT = tr.workDur; tr.crewProg = 0; tr.hooked = false;
        }
      }
    } else if (tr.state === 'work') {
      // Parked and stopped with brake held: crew exits, extinguishes fire, and hooks cable
      const stg = computeStaging(tr, tgt);
      const boomX = tr.x + Math.cos(tr.theta) * tr.boomLocalX;
      const boomY = tr.y + Math.sin(tr.theta) * tr.boomLocalX;
      const ax = stg.ax, ay = stg.ay;
      const near = Math.hypot(ax - boomX, ay - boomY);
      stepPhysicalTruck(tr, tr.s, tr.d, 0, true, inPitSpan, true, tgt);
      tr.workT -= h;
      tr.crewProg = clamp(1 - tr.workT / Math.max(0.1, tr.workDur), 0, 1);
      if (tr.crewProg >= 0.3 && tgt.fire > 0) tgt.fire = Math.max(0, tgt.fire - h * 0.5);
      tr.carAttachLocalX = stg.useFront ? R.L * 0.44 : -R.L * 0.44;
      tr.boomX = boomX; tr.boomY = boomY;
      tr.attachX = ax; tr.attachY = ay;
      tr.cableDist = near;
      if (tr.crewProg >= 0.62 && !tr.hooked) {
        tr.hooked = true;
        tr.cableLenNom = clamp(R.L * 0.55, R.L * 0.38, R.L * 0.75);
        tr.cableLen = Math.max(tr.cableLenNom, Math.min(tr.cableDist + 0.15, R.L * 1.8));
      }
      if (tr.workT <= 0) {
        tr.hooked = true;
        tr.cableLenNom = tr.cableLenNom || clamp(R.L * 0.55, R.L * 0.38, R.L * 0.75);
        tr.cableLen = Math.max(tr.cableLenNom, Math.min(tr.cableDist + 0.12, R.L * 1.8));
        tr.state = 'tow';
        tr.revT = 0; tr.stuckT = 0; tr.stuckCycles = 0;
        tgt.rec = 'towed';
        tgt.fire = 0;
        tgt.roll = 0; tgt.pitch = 0; tgt.z = 0; tgt.vz = 0; tgt.rollRate = 0; tgt.pitchRate = 0;
        ev.push({ type: 'truckClear', c: tgt });
      }
    } else if (tr.state === 'tow') {
      const entryS = pit ? pit.entryStartS : -80;
      const exitS = pit ? pit.exitEndS : 80;
      const limStartS = pit ? pit.limitStartS : -50;
      const limEndS = pit ? pit.limitEndS : 50;
      const laneAbs = pit ? Math.abs(pit.laneD) : G.hw * 2;
      const pitWallAbs = pit ? G.hw + (Math.abs(pit.laneD) - pit.halfW - G.hw) * 0.5 : G.hw;
      const nearPit = !!(pit && (dir > 0 ? (sRel >= entryS - 85 && sRel <= exitS) : (sRel <= exitS + 85 && sRel >= entryS)));
      const inPitWallSpan = !!(pit && sRel >= limStartS && sRel <= limEndS);
      const wantD = hugD;
      const towSpd = Math.min(14, maxSpd * 0.78) * (dir < 0 ? 0.85 : 1);

      // Route into the towed car's pit box/garage apron behind the pit wall and off the fast lane
      const inMargin = pit ? Math.min(28, pit.halfSpan * 0.42) : 20;
      const farMargin = pit ? Math.min(14, pit.halfSpan * 0.22) : 12;
      const towOff = truckHalfL + R.L * 0.5 + (tr.cableLenNom || R.L * 0.55);
      const stallS = pit?.stalls?.[tgt.id % 10] ?? 0;
      const dropS = pit
        ? (dir > 0
          ? clamp(stallS + towOff, limStartS + inMargin, limEndS - farMargin)
          : clamp(stallS - towOff, limStartS + farMargin, limEndS - inMargin))
        : 0;
      const dropSMod = modL(dropS);
      const remToDrop = dir > 0 ? modL(dropSMod - tr.s) : modL(tr.s - dropSMod);
      const atOrPastDrop = remToDrop <= 2.5 || remToDrop > G.L - R.L * 4
        || (inPitWallSpan && (dir > 0 ? sRel >= dropS - 2.5 : sRel <= dropS + 2.5));
      const sTgtPre = sRelOf(G, tgt.s);
      const trInBayPre = !!(pit && sRel >= limStartS + 2 && sRel <= limEndS - 2 && tr.d * pit.side >= laneAbs);
      const tgtInBayPre = !!(pit && sTgtPre >= limStartS + 2 && sTgtPre <= limEndS - 2 && tgt.d * pit.side >= laneAbs);
      const needPullIn = !!(pit && nearPit && atOrPastDrop && !tgtInBayPre && (dir > 0 ? sRel < limEndS - 8 : sRel > limStartS + 8));
      const holdDropBrake = !!(pit && nearPit && trInBayPre && tgtInBayPre && atOrPastDrop);

      // Smoothly winch-in cable from initial hook distance to nominal tow length without a jerk
      const nomLen = tr.cableLenNom || clamp(R.L * 0.55, R.L * 0.38, R.L * 0.75);
      if (tr.cableLen > nomLen) {
        tr.cableLen = Math.max(nomLen, tr.cableLen - 1.4 * h);
      }

      const effTowSpd = needPullIn ? 3.5 : (inPitWallSpan ? Math.min(towSpd, 9.5) : towSpd);
      const stepTargetS = needPullIn ? modL(tr.s + dir * 12) : (nearPit ? dropSMod : modL(tr.s + dir * 60));
      stepPhysicalTruck(tr, stepTargetS, wantD, effTowSpd, nearPit && !needPullIn, nearPit, holdDropBrake, tgt, true, nearPit ? dropS : null);

      // Step the towed car physically in neutral with passive front-wheel caster (brake with truck in the bay)
      tgt.in.thr = 0; tgt.in.rev = false;
      tgt.in.brk = holdDropBrake
        ? 1
        : (nearPit && !needPullIn && (tr.in.brk > 0.15 || (inPitWallSpan && (tr.v || 0) < 1.2 && (atOrPastDrop || (tr.in.thr || 0) <= 0.05))))
          ? Math.max(tr.in.brk || 0, (tr.v || 0) < 1.5 ? 0.85 : 0.45)
          : 0;
      const toTruckAng = Math.atan2(tr.y - tgt.y, tr.x - tgt.x);
      tgt.in.str = clamp(wrapA(toTruckAng - tgt.theta) * 0.45, -0.35, 0.35);
      const tSurf = surfaceAt(G, tgt.s, tgt.d, tgt.segIdx, nearPit);
      stepVehicle(tgt, R.veh, h, {
        surface: tSurf,
        muScale: 0.78,
        bankRad: G.bank[tgt.segIdx],
        bankSign: Math.sign(G.signedK[tgt.segIdx]),
        trackNx: G.nx[tgt.segIdx],
        trackNy: G.ny[tgt.segIdx],
        kappa: G.ks[tgt.segIdx],
      });
      if (holdDropBrake && tgt.v < 0.15) { tgt.vx = 0; tgt.vy = 0; tgt.v = 0; tgt.omega = 0; }

      // Physical unilateral tow cable constraint couples truck boom and towed car hook
      const cab = solveTowCableConstraint(tr, tgt, truckSpec, R.veh, {
        boomLocalX: tr.boomLocalX,
        carAttachLocalX: tr.carAttachLocalX,
        cableLen: tr.cableLen,
      }, h);
      tr.cableTension = cab.tension;
      tr.cableDist = cab.dist;
      tr.boomX = cab.ax; tr.boomY = cab.ay;
      tr.attachX = cab.bx; tr.attachY = cab.by;
      tr.towLoad = clamp(cab.tension * 0.75 + (tr.in.thr || 0) * 0.35, 0, 1);

      resolveCarWallCollision(tgt, R.L * 0.5, R.W * 0.5, R.veh.mass, R.veh.Iz, G, R.wall, nearPit);
      const tProj = project(G, tgt.x, tgt.y, tgt.segIdx);
      tgt.segIdx = tProj.segIdx; tgt.s = tProj.s; tgt.d = tProj.d;
      tgt.yaw = wrapA(tgt.theta - tProj.heading); tgt.yawV = tgt.omega;

      // Delivered only once both truck and towed car are behind the pit wall, off the fast lane, and stopped
      const sNow = sRelOf(G, tr.s);
      const sTgt = sRelOf(G, tgt.s);
      const trBehindWall = !!(pit && sNow >= limStartS + 2 && sNow <= limEndS - 2 && tr.d * pit.side > pitWallAbs + 0.5);
      const tgtBehindWall = !!(pit && sTgt >= limStartS + 2 && sTgt <= limEndS - 2 && tgt.d * pit.side > pitWallAbs + 0.5);
      const trOffFast = !!(pit && trBehindWall && tr.d * pit.side >= laneAbs);
      const tgtOffFast = !!(pit && tgtBehindWall && tgt.d * pit.side >= laneAbs);
      const bothStopped = (tr.v || 0) < 0.3 && (tgt.v || 0) < 0.3;
      if (trBehindWall && tgtBehindWall && bothStopped) tr.pitDropT = (tr.pitDropT || 0) + h;
      else tr.pitDropT = 0;
      const deliveredPit = !!(pit && nearPit && bothStopped && ((trOffFast && tgtOffFast) || (tr.pitDropT || 0) > 4.0));
      if (deliveredPit) {
        tr.hooked = false;
        tr.cableTension = 0;
        tr.towLoad = 0;
        tgt.rec = 'done';
        tgt.v = 0; tgt.vx = 0; tgt.vy = 0; tgt.omega = 0; tgt.yawV = 0;
        R.trucks.splice(i, 1);
      }
    } else if (tr.state === 'return') {
      // Recalled: take the shortest route back into the pit lane bay behind the pit wall
      const rd = (pit && sRel >= pit.entryStartS && sRel <= pit.exitEndS) ? (sRel >= 0 ? -1 : 1) : shortDir(tr.s);
      if (rd !== dir && !tr.retTurned) {
        tr.state = 'turnaround'; tr.afterTurn = 'return'; tr.retDir = rd; tr.retTurned = true;
        tr.turnT = 0; tr.turnLegT = 0; tr.turnLeg = 0;
      } else if (pit) {
        const limStartS = pit.limitStartS, limEndS = pit.limitEndS;
        const laneAbs = Math.abs(pit.laneD);
        const pitWallAbs = G.hw + (Math.abs(pit.laneD) - pit.halfW - G.hw) * 0.5;
        const nearPit = dir > 0 ? (sRel >= pit.entryStartS - 85 && sRel <= pit.exitEndS) : (sRel <= pit.exitEndS + 85 && sRel >= pit.entryStartS);
        const inMargin = Math.min(28, pit.halfSpan * 0.42);
        const bayS = dir > 0 ? limStartS + inMargin : limEndS - inMargin;
        const trBehindWall = sRel >= limStartS + 2 && sRel <= limEndS - 2 && tr.d * pit.side > pitWallAbs + 0.5;
        const trOffFast = trBehindWall && tr.d * pit.side >= laneAbs;
        const trStopped = (tr.v || 0) < 0.3;
        if (trBehindWall && trStopped) tr.pitDropT = (tr.pitDropT || 0) + h;
        else tr.pitDropT = 0;
        if (nearPit && trStopped && (trOffFast || (tr.pitDropT || 0) > 3.0)) {
          R.trucks.splice(i, 1);
        } else {
          const retSpd = nearPit ? Math.min(maxSpd, 10.5) : maxSpd * (dir < 0 ? 0.85 : 1);
          stepPhysicalTruck(tr, nearPit ? modL(bayS) : modL(tr.s + dir * 60), hugD, retSpd, nearPit, nearPit, trOffFast, null, false, nearPit ? bayS : null);
          tr.cableTension = 0; tr.towLoad = 0;
        }
      } else {
        R.trucks.splice(i, 1);
      }
    }
  }
  updateRecoveryHazards(R);
}

// Maintain track-space hazard zones and recovery local yellows for all on-track wrecks, stopped cars, and tow trucks.
export function updateRecoveryHazards(R) {
  const G = R.G;
  const zones = R.hazardZones || (R.hazardZones = []);
  zones.length = 0;
  const ly = R.localYellows || (R.localYellows = []);
  for (let i = ly.length - 1; i >= 0; i--) {
    if (ly[i].source === 'recovery') ly.splice(i, 1);
  }
  const raw = [];
  // 1. Register every on-track wrecked, retired, waiting-recovery, or stopped/crawling car
  if (R.cars && R.cars.length) {
    const carHalfL = R.L * 0.5;
    const carHalfW = R.W * 0.5;
    for (let i = 0; i < R.cars.length; i++) {
      const c = R.cars[i];
      if (c.pitState !== 'none' || c.ghost) continue;
      if (c.rec === 'done' || c.rec === 'towed') continue;
      const seg = c.segIdx ?? idx(G, c.s);
      const wallPos = (G.wallPos?.[seg] ?? R.wall);
      const wallNeg = (G.wallNeg?.[seg] ?? R.wall);
      if (c.d < -wallNeg || c.d > wallPos) continue;
      const isWreckOrWait = !!(c.out || c.rec === 'wait' || c.rec === 'work');
      const isStoppedOnTrack = !c.done && R.t > 4.0 && (c.v || 0) < 4.0 && (G.cn[seg] || 0) < 0.55
        && ((c.stallT || 0) > 0.8 || c.recState !== 'NORMAL');
      if (!isWreckOrWait && !isStoppedOnTrack) continue;
      raw.push({
        s: ((c.s % G.L) + G.L) % G.L,
        dMin: c.d - carHalfW - 0.5,
        dMax: c.d + carHalfW + 0.5,
        lenHalf: carHalfL + 2.0,
        warnR: 120,
        truckId: null,
        counterFlow: false,
        vSigned: c.v || 0,
      });
    }
  }
  // 2. Register active on-track tow trucks
  if (R.trucks && R.trucks.length) {
    const truckHalfL = Math.max(2.3, R.L * 0.54);
    const truckHalfW = Math.max(1.05, R.W * 0.56);
    for (let i = 0; i < R.trucks.length; i++) {
      const tr = R.trucks[i];
      if (Math.abs(tr.d) > G.hw + R.W * 1.8) continue;
      const tgt = tr.targetCarId != null ? R.cars[tr.targetCarId] : null;
      const includeTgt = !!(tgt && tgt.rec !== 'done' && Math.abs(tgt.d) <= G.hw + R.W * 1.8
        && (tr.state === 'stage' || tr.state === 'align' || tr.state === 'work' || tr.state === 'tow' || tr.state === 'turnaround'));
      let dMin = tr.d - truckHalfW - 0.5;
      let dMax = tr.d + truckHalfW + 0.5;
      let sCenter = ((tr.s % G.L) + G.L) % G.L;
      let lenHalf = truckHalfL + 2.0;
      if (includeTgt) {
        dMin = Math.min(dMin, tgt.d - R.W * 0.5 - 0.5);
        dMax = Math.max(dMax, tgt.d + R.W * 0.5 + 0.5);
        const ds = wrapDs(tgt.s - tr.s, G.L);
        sCenter = (((tr.s + ds * 0.5) % G.L) + G.L) % G.L;
        lenHalf = Math.abs(ds) * 0.5 + Math.max(truckHalfL, R.L * 0.5) + 2.5;
      }
      const counterFlow = (tr.dir || 1) < 0;
      raw.push({
        s: sCenter,
        dMin,
        dMax,
        lenHalf,
        warnR: counterFlow ? 160 : 120,
        truckId: tr.id,
        counterFlow,
        vSigned: (tr.v || 0) * (tr.dir || 1),
      });
    }
  }
  if (!raw.length) return;
  // 3. Merge overlapping/nearby hazard zones (e.g., multi-car pileups or wreck + truck)
  const mergeGap = R.L * 3.0;
  let merged = true;
  while (merged && raw.length > 1) {
    merged = false;
    for (let i = 0; i < raw.length && !merged; i++) {
      for (let j = i + 1; j < raw.length; j++) {
        const a = raw[i], b = raw[j];
        const ds = wrapDs(b.s - a.s, G.L);
        if (Math.abs(ds) <= a.lenHalf + b.lenHalf + mergeGap) {
          const loS = Math.min(-a.lenHalf, ds - b.lenHalf);
          const hiS = Math.max(a.lenHalf, ds + b.lenHalf);
          a.s = (((a.s + (loS + hiS) * 0.5) % G.L) + G.L) % G.L;
          a.lenHalf = (hiS - loS) * 0.5;
          a.dMin = Math.min(a.dMin, b.dMin);
          a.dMax = Math.max(a.dMax, b.dMax);
          a.warnR = Math.max(a.warnR, b.warnR);
          a.counterFlow = a.counterFlow || b.counterFlow;
          if (a.truckId == null) a.truckId = b.truckId;
          a.vSigned = a.counterFlow ? Math.min(a.vSigned, b.vSigned) : Math.min(a.vSigned, b.vSigned);
          raw.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }
  // 4. Compute safe corridor for each merged cluster and publish to R.hazardZones and R.localYellows
  const margin = R.W * 0.95;
  for (let i = 0; i < raw.length; i++) {
    const hz = raw[i];
    const posSpace = G.hw - hz.dMax;
    const negSpace = hz.dMin + G.hw;
    const safeSide = posSpace >= negSpace ? 1 : -1;
    const safeLo = safeSide > 0 ? Math.min(G.hw - R.W * 0.5, hz.dMax + margin) : -G.hw + R.W * 0.5;
    const safeHi = safeSide > 0 ? G.hw - R.W * 0.5 : Math.max(-G.hw + R.W * 0.5, hz.dMin - margin);
    zones.push({
      s: hz.s,
      dMin: hz.dMin,
      dMax: hz.dMax,
      lenHalf: hz.lenHalf,
      safeSide,
      safeLo,
      safeHi,
      warnR: hz.warnR,
      truckId: hz.truckId,
      counterFlow: hz.counterFlow,
      vSigned: hz.vSigned,
    });
    ly.push({
      s: hz.s,
      d: (hz.dMin + hz.dMax) * 0.5,
      r: hz.warnR,
      lenHalf: hz.lenHalf,
      source: 'recovery',
      truckId: hz.truckId,
      doubleYellow: true,
    });
  }
}
export function maybeCaution(R, k, rng, ev, strandedCar = null) {
  if (R.incidentResponseMode === 'marshals' || R.sc > 0 || R.leaderDone) return;
  const lead = R.cars.filter(c => !c.out && !c.done).sort((a, b) => b.p - a.p)[0];
  if (!lead) return;
  const activeWrecks = R.cars.filter(c => c.out && c.rec !== 'done' && c.rec !== 'none');
  const narrowBlock = !!(strandedCar && (R.street || R.G.hw < 6.5) && Math.abs(strandedCar.d) < R.G.hw * 0.55);
  // Tier 3 (Full Safety Car): multi-car pileups (2+ stranded) or narrow-circuit track blockages
  if ((activeWrecks.length >= 2 || narrowBlock) && R.scUsed < 2 && R.laps - lead.p >= 1.5) {
    deploySafetyCar(R, ev);
    return;
  }
  // Tier 2 (Virtual Safety Car): default for single stranded/DNF car or heavy debris
  if (R.vsc <= 0 && R.laps - lead.p >= 1.0 && (activeWrecks.length >= 1 || rng() <= R.scProb * k)) {
    deployVSC(R, ev);
  }
}
export function checkEnd(R, ev) {
  if (R.state === 'racing' && R.cars.every(c => c.done || c.out)) {
    for (const c of R.cars) {
      if (c.out) {
        c.v = 0; c.vx = 0; c.vy = 0; c.omega = 0; c.yawV = 0;
        if (c.rec === 'wait' || c.rec === 'work' || c.rec === 'marshal_wait' || c.rec === 'marshal_pull') { clearWreck(R, c); ev.push({ type: 'truckClear', c }); }
      }
    }
    R.vsc = 0; R.vscT = 0; R.vscEndT = 0;
    R.state = 'done';
    ev.push({ type: 'end' });
  }
}

function evalPitWant(R, c) {
  if (!R.pits) return false;
  const left = R.laps - Math.floor(c.p);
  const fuelOut = R.feat.fuel && c.fuel < 1.15 && left >= 1;
  if (left < 2 && !fuelOut) return false;
  const neut = R.sc > 0 || R.vsc > 0;
  const sc = neut ? .65 : 1; // stops cost far less while the field is slowed
  const meWant = c.policy
    ? c.pitReq || (c.policy.autoPit && c.wear >= c.policy.pitWear / 100) || (neut && c.policy.scPit && c.wear >= c.policy.scWear / 100)
    : c.pitReq || (c.auto && c.wear >= c.thr * sc);
  const slotSevere = !!(c.slotDmg && Object.values(c.slotDmg).some(sd => sd && (sd.detached || sd.intact === false || (sd.D ?? 0) >= 0.75)));
  const severeDmg = slotSevere || (c.latGripPen || 0) > 0.07 || Math.abs(c.steerBias || 0) > 0.06 || (c.puncture || 0) > 0 || (c.frontAeroLoss || 0) > 0.15;
  return fuelOut || (c.me
    ? meWant
    : (c.wear >= c.thr * sc && c.wear + left * R.wearLap > .85 * sc) || c.damage > .04 || severeDmg);
}



// Kart series: trackside marshal posts. Marshals wave flags, jog out in a traffic gap and physically push the kart behind the barrier.
const MARSHAL_JOG_OUT = 3.8, MARSHAL_JOG_BACK = 3.4, MARSHAL_PUSH_SPEED = 2.4;

export function initMarshalPosts(R) {
  const G = R.G, posts = R.marshalPosts = [];
  const count = clamp(Math.round(G.L / 140), 6, 8);
  let mid = 0;
  for (let i = 0; i < count; i++) {
    const s = ((i + 0.5) / count) * G.L, seg = idx(G, s);
    const k = G.signedK[seg] || 0;
    const side = Math.abs(k) > 0.002 ? -Math.sign(k) : (i % 2 ? 1 : -1); // outside of the bend, where cars leave the track
    const wallLocal = (side >= 0 ? G.wallPos?.[seg] : G.wallNeg?.[seg]) ?? R.wall;
    const d = side * (wallLocal + 1.35), pp = pose(G, s, d);
    const post = { id: i, s, d, side, x: pp.x, y: pp.y, a: pp.a + (side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5), flag: 'green', marshals: [] };
    for (let j = 0; j < 2; j++) {
      const mp = pose(G, s + (j ? 0.7 : -0.7), d);
      post.marshals.push({
        id: mid++, post: i, homeX: mp.x, homeY: mp.y, x: mp.x, y: mp.y, theta: post.a, s, d, segIdx: seg,
        state: 'post', flag: 'green', stride: 0, targetCarId: null, waitT: 0, pushOff: j ? 0.6 : -0.6, arrived: false,
      });
    }
    posts.push(post);
  }
  R.marshals = posts.flatMap(p => p.marshals);
  return posts;
}

const moveToward = (m, tx, ty, speed, h) => {
  const dx = tx - m.x, dy = ty - m.y, dist = Math.hypot(dx, dy);
  if (dist < 1e-6) return 0;
  const st = Math.min(dist, speed * h);
  m.x += dx / dist * st; m.y += dy / dist * st;
  m.theta = Math.atan2(dy, dx);
  m.stride += st * 2.2;
  return dist - st;
};

function pickupGap(R, act, deb, seconds) {
  const L = R.G.L;
  for (let i = -1; i < act.length; i++) {
    const car = i < 0 ? R.scCar : act[i];
    if (!car || car.standby) continue;
    const gap = (deb.s - car.s + L) % L;
    const closing = Math.min(R.veh.vmax, Math.max(10, car.v + 2 * seconds));
    if (gap > L - R.L * 2 || gap < R.L * 2 + closing * seconds) return false;
  }
  return true;
}

const marshalProjection = {};
export function marshalsTick(R, act, h, ev) {
  const G = R.G, posts = R.marshalPosts;
  if (!posts || !posts.length) return;
  const ly = R.localYellows || (R.localYellows = []);
  for (let i = ly.length - 1; i >= 0; i--) if (ly[i].source === 'marshal') ly.splice(i, 1);
  for (const p of posts) p.flag = 'green';
  const marshals = R.marshals;

  for (const c of R.cars) {
    if (!c.out || c.rec === 'done' || c.rec === 'none') continue;
    const hazard = Math.abs(c.d) < G.hw + R.W * 2;
    // Dispatch the nearest post once the car has stopped (under Full SC, let 1 pit tow truck claim the primary wreck while marshals clear overflow)
    if (c.rec === 'wait' && c.v < 0.8 && (R.sc <= 0 || R.trucks.length >= 1)) {
      const order = posts.map(p => ({ p, dist: Math.hypot(p.x - c.x, p.y - c.y) })).sort((a, b) => a.dist - b.dist);
      for (const { p, dist } of order) {
        const free = p.marshals.filter(m => m.state === 'post');
        if (!free.length) continue;
        const isKart = R.incidentResponseMode === 'marshals';
        const side = Math.abs(c.d) > 0.2 ? Math.sign(c.d) : p.side;
        const wallLocal = (side >= 0 ? G.wallPos?.[c.segIdx] : G.wallNeg?.[c.segIdx]) ?? R.wall;
        const useLocalBarrier = !isKart && dist > 30;
        free.slice(0, 2).forEach((m, k) => {
          m.state = 'wait_gap'; m.targetCarId = c.id; m.waitT = 0; m.prepT = isKart ? 0 : 2.2; m.arrived = false; m.pushOff = k ? 0.6 : -0.6;
          if (useLocalBarrier) {
            const bp = pose(G, c.s + (k ? 0.8 : -0.8), side * (wallLocal + 1.35));
            m.x = m.stageX = bp.x; m.y = m.stageY = bp.y;
          } else {
            m.stageX = m.homeX; m.stageY = m.homeY;
          }
        });
        c.rec = 'marshal_wait';
        break;
      }
    }
    if (hazard && (c.rec === 'wait' || c.rec === 'marshal_wait' || c.rec === 'marshal_pull')) {
      ly.push({ s: c.s, d: c.d, r: 45, carId: c.id, source: 'marshal', doubleYellow: Math.abs(c.d) < G.hw });
      for (const p of posts) {
        const dsUp = wrapDs(c.s - p.s, G.L); // positive: post is upstream of the kart
        if (Math.abs(dsUp) < 30) p.flag = 'double_yellow';
        else if (dsUp > 0 && dsUp < 160 && p.flag !== 'double_yellow') p.flag = 'yellow';
      }
    }
  }

  // Stage at the nearest barrier, reserving time to get back off the racing surface.
  for (const deb of R.debris) {
    if (!deb.settled || deb.debrisClass !== 'heavy' || Math.abs(deb.d) >= G.hw) continue;
    let runner = null, best = Infinity;
    for (const p of posts) {
      const dist = Math.abs(sGapOf(G, p, deb));
      if (dist >= best) continue;
      best = dist;
      runner = p;
    }
    runner.flag = 'double_yellow';
    if (deb.claimed) continue;
    const side = Math.sign(deb.d) || runner.side;
    const wall = (side > 0 ? G.wallPos?.[deb.segIdx] : G.wallNeg?.[deb.segIdx]) ?? R.wall;
    const exitT = (G.hw + 1 - Math.abs(deb.d)) / MARSHAL_JOG_BACK;
    if (!pickupGap(R, act, deb, (wall + 1 - Math.abs(deb.d)) / MARSHAL_JOG_OUT + exitT + 1)) continue;
    for (const m of runner.marshals) {
      if (m.state !== 'post') continue;
      const start = pose(G, deb.s, side * (wall + 1), marshalProjection);
      m.x = m.stageX = start.x; m.y = m.stageY = start.y;
      m.segIdx = deb.segIdx;
      m.targetDebris = deb;
      m.debrisId = deb.id;
      m.exitT = exitT;
      deb.claimed = true;
      m.state = 'jog_out';
      break;
    }
  }
  for (const m of marshals) {
    const post = posts[m.post], c = m.targetCarId != null ? R.cars[m.targetCarId] : null;
    m.flag = post.flag;
    if (m.state === 'post') { m.x = m.homeX; m.y = m.homeY; continue; }
    if (m.targetDebris) {
      const deb = m.targetDebris;
      const index = R.debris.indexOf(deb);
      const time = Math.hypot(m.x - deb.x, m.y - deb.y) / MARSHAL_JOG_OUT + m.exitT;
      if (index < 0 || deb.id !== m.debrisId || !deb.settled || !pickupGap(R, act, deb, time)) {
        m.state = 'jog_back';
      } else if (moveToward(m, deb.x, deb.y, MARSHAL_JOG_OUT, h) < 0.3) {
        R.debris.splice(index, 1);
        ev.push({ type: 'debrisClear', debrisId: deb.id, s: deb.s, d: deb.d });
        m.state = 'jog_back';
      }
      if (m.state === 'jog_back') {
        if (deb.id === m.debrisId) deb.claimed = false;
        m.targetDebris = null;
      }
    }
    if (!m.targetDebris && (!c || c.rec === 'done')) {
      if (m.state !== 'jog_back') m.state = 'jog_back';
    }
    if (m.state === 'wait_gap') {
      m.waitT += h;
      let clear = true;
      for (const o of act) {
        if (o === c) continue;
        const g = sGapOf(G, c, o); // positive: car is ahead of o
        if (g > -6 && g < 22 + o.v * 1.6 && Math.abs(o.d - c.d) < G.hw * 1.4) { clear = false; break; }
      }
      if (clear || m.waitT >= (R.vsc > 0 ? 3 : 5)) m.state = 'jog_out';
    } else if (m.state === 'jog_out' && !m.targetDebris) {
      const side = Math.abs(c.d) > 0.2 ? Math.sign(c.d) : post.side, hd = G.ang[c.segIdx];
      const nx = -Math.sin(hd) * side, ny = Math.cos(hd) * side, tx = Math.cos(hd), ty = Math.sin(hd);
      const px = c.x - nx * (R.W * 0.5 + 0.55) + tx * m.pushOff, py = c.y - ny * (R.W * 0.5 + 0.55) + ty * m.pushOff;
      const left = moveToward(m, px, py, MARSHAL_JOG_OUT, h);
      if (left < 0.3) m.arrived = true;
      if (m.arrived && marshals.filter(o => o.targetCarId === c.id && o.state === 'jog_out').every(o => o.arrived)) {
        if (c.fire > 0) c.fire = Math.max(0, c.fire - h * 0.75);
        if ((m.prepT || 0) > 0) {
          m.prepT = Math.max(0, m.prepT - h);
        } else {
          for (const o of marshals) if (o.targetCarId === c.id && o.state === 'jog_out') o.state = 'pulling';
          c.rec = 'marshal_pull';
        }
      }
    } else if (m.state === 'pulling') {
      const crew = marshals.filter(o => o.targetCarId === c.id && o.state === 'pulling');
      const pushSpeed = R.incidentResponseMode === 'marshals' ? MARSHAL_PUSH_SPEED : 1.6;
      if (crew[0] === m) {
        if (c.fire > 0) c.fire = Math.max(0, c.fire - h * 0.85);
        // First marshal of the crew drives the car, the others walk with it
        const side = Math.abs(c.d) > 0.2 ? Math.sign(c.d) : post.side;
        const wallLocal = (side >= 0 ? G.wallPos?.[c.segIdx] : G.wallNeg?.[c.segIdx]) ?? R.wall;
        const dest = pose(G, c.s, side * (wallLocal + R.W * 1.15));
        const dx = dest.x - c.x, dy = dest.y - c.y, dist = Math.hypot(dx, dy);
        const st = Math.min(dist, pushSpeed * (crew.length > 1 ? 1 : 0.7) * h);
        if (dist > 1e-6) { c.x += dx / dist * st; c.y += dy / dist * st; }
        c.v = 0; c.vx = 0; c.vy = 0; c.omega = 0; c.yawV = 0;
        const prevS = c.s, proj = project(G, c.x, c.y, c.segIdx);
        c.segIdx = proj.segIdx; c.s = proj.s; c.d = proj.d;
        let ds = proj.s - prevS;
        if (ds < -G.L * 0.5) ds += G.L; else if (ds > G.L * 0.5) ds -= G.L;
        c.p += ds / G.L;
        c.yaw = wrapA(c.theta - proj.heading);
        if (Math.abs(c.d) >= wallLocal + R.W * 0.85 || dist - st < 0.2) {
          c.fire = 0;
          c.rec = 'done';
          c.v = 0; c.vx = 0; c.vy = 0; c.omega = 0; c.yawV = 0;
          ev.push({ type: 'marshalClear', c });
          ev.push({ type: 'truckClear', c });
          for (const o of crew) o.state = 'jog_back';
        }
      }
      const hd = G.ang[c.segIdx], side = Math.abs(c.d) > 0.2 ? Math.sign(c.d) : post.side;
      const nx = -Math.sin(hd) * side, ny = Math.cos(hd) * side, tx = Math.cos(hd), ty = Math.sin(hd);
      m.x = c.x - nx * (R.W * 0.5 + 0.55) + tx * m.pushOff; m.y = c.y - ny * (R.W * 0.5 + 0.55) + ty * m.pushOff;
      m.theta = Math.atan2(ny, nx); m.stride += pushSpeed * h * 2.2;
    } else if (m.state === 'jog_back') {
      m.targetCarId = null;
      const bx = m.stageX ?? m.homeX, by = m.stageY ?? m.homeY;
      if (moveToward(m, bx, by, MARSHAL_JOG_BACK, h) < 0.3) { m.x = m.homeX; m.y = m.homeY; m.state = 'post'; m.theta = post.a; m.arrived = false; }
    }
    const pr = project(G, m.x, m.y, m.segIdx, marshalProjection);
    m.segIdx = pr.segIdx; m.s = pr.s; m.d = pr.d;
    if (m.debrisId != null) {
      if (m.state === 'post') m.debrisId = null;
      else if (m.state === 'jog_back') {
        post.flag = 'double_yellow';
        ly.push({ s: m.s, d: m.d, r: 45, source: 'marshal', doubleYellow: true });
      }
    }
  }
}
