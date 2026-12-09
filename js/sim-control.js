// Race control: pit lane, safety car, recovery trucks, track cleanliness, spills, and retirements.
import { lineAt, idx, pose, project, surfaceAt, pathCurvature } from './geometry.js';
import { maxCornerSpeedTrig, stepVehicle } from './physics.js';
import { resolveCarWallCollision, collectCarContacts, solveContactConstraints, solveTowCableConstraint } from './collisions.js';
import { getPartSpec } from './data.js';

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const wrapA = a => { a = (a + Math.PI) % (2 * Math.PI); return a < 0 ? a + Math.PI : a - Math.PI; };
export const gauss = rng => { let u = 0; for (let i = 0; i < 6; i++) u += rng(); return (u - 3) / Math.sqrt(.5); };
export const gapOf = (R, a, b) => { let dp = a.p - b.p; dp -= Math.round(dp); return dp * R.G.L; };
export const sGapOf = (G, a, b) => { let ds = a.s - b.s; if (ds < -G.L * 0.5) ds += G.L; else if (ds > G.L * 0.5) ds -= G.L; return ds; };
export const onTrack = c => c.pitState === 'none' && !c.ghost && !c.out;
export const wreckOnTrack = (R, c) => c.out && c.rec !== 'done' && c.rec !== 'towed' && Math.abs(c.d) < R.G.hw + R.W;
export const sRelOf = (G, s) => ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;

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

export function computePitRepairTime(R, c) {
  let repairT = 0;
  const slotDmg = c.slotDmg;
  if (slotDmg) {
    for (const [slot, entry] of Object.entries(slotDmg)) {
      if (!entry) continue;
      const D = clamp(entry.D ?? (entry.detached || entry.intact === false ? 1 : 0), 0, 1);
      if (D <= 0.05) continue;
      const spec = getPartSpec(R.carKind, slot, c.parts?.[slot] || 'default');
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

// Pit decisions and the physical pit lane: entry, speed limit, box, exit.
export function pitLane(R, c, h, rng, ev) {
  const G = R.G;
  // Physical pit lane state machine
  const sRel = sRelOf(G, c.s);
  if (R.pits && c.pitState === 'none' && !c.pitReq && sRel >= G.pit.entryStartS - 240 && sRel < G.pit.entryStartS) {
    if (evalPitWant(R, c)) {
      c.twoStop = !!(R.feat.twotire && c.st.twoTire && (c.me ? c.tires === 2 : (R.laps - Math.floor(c.p)) < R.laps * .4 && rng() < .5));
      c.pitReq = true;
      c.boost = '';
    }
  }
  if (c.pitReq && c.pitState === 'none' && sRel >= G.pit.entryStartS && sRel < G.pit.limitStartS) {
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
          c.baseSteerBias = 0;
          c.latGripPen = 0;
          c.baseLatGripPen = 0;
          c.underfloorDragPen = 0;
          c.underfloorAeroPen = 0;
          c.debrisCutRisk = 0;
          c.dragPen = 0;
          c.massDelta = 0;
          if (c.slotDmg) {
            for (const [slot, entry] of Object.entries(c.slotDmg)) {
              const spec = getPartSpec(R.carKind, slot, c.parts?.[slot] || 'default');
              if (!spec || spec.repairable !== false) {
                entry.D = 0;
                entry.intact = true;
                entry.detached = false;
                entry.biasSign = 0;
                entry.stage = 0;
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

function wrapDs(ds, L) {
  let d = ds % L;
  if (d > L * 0.5) d -= L;
  if (d < -L * 0.5) d += L;
  return d;
}

const SPILL_BINS = 8;
const TRACK_CLEAN_COLS = 6;
const GRASS_WEAR_SIZE = 1024;
const GRASS_WEAR_MARGIN = 60;

export function ensureGrassWear(R) {
  if (!R || !R.G) return null;
  if (R.grassWear) return R.grassWear;
  const [x0, y0, x1, y1] = R.G.bounds;
  const cx0 = (x0 + x1) * 0.5;
  const cy0 = (y0 + y1) * 0.5;
  const spanX = Math.max(1, (x1 - x0) + GRASS_WEAR_MARGIN * 2);
  const spanY = Math.max(1, (y1 - y0) + GRASS_WEAR_MARGIN * 2);
  R.grassWear = {
    size: GRASS_WEAR_SIZE,
    cx0,
    cy0,
    spanX,
    spanY,
    invSpanX: 1 / spanX,
    invSpanY: 1 / spanY,
    data: new Uint8Array(GRASS_WEAR_SIZE * GRASS_WEAR_SIZE),
    ver: 0,
  };
  return R.grassWear;
}

export function sampleGrassWear(R, wx, wy) {
  const gw = R && R.grassWear;
  if (!gw) return 0;
  const u = (wx - gw.cx0) * gw.invSpanX + 0.5;
  const v = (wy - gw.cy0) * gw.invSpanY + 0.5;
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return 0;
  const ix = Math.floor(u * gw.size);
  const iy = Math.floor(v * gw.size);
  return gw.data[iy * gw.size + ix] / 255;
}

export function stampGrassWear(R, wx, wy, deltaWear, radiusM = 0.55) {
  if (!R || !R.G || deltaWear <= 0) return sampleGrassWear(R, wx, wy);
  const gw = ensureGrassWear(R);
  const size = gw.size;
  const u = (wx - gw.cx0) * gw.invSpanX + 0.5;
  const v = (wy - gw.cy0) * gw.invSpanY + 0.5;
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return 0;
  const fx = u * size;
  const fy = v * size;
  const rx = clamp(radiusM * gw.invSpanX * size, 1.0, 6.0);
  const ry = clamp(radiusM * gw.invSpanY * size, 1.0, 6.0);
  const invRx = 1 / rx;
  const invRy = 1 / ry;
  const xMin = Math.max(0, Math.floor(fx - rx));
  const xMax = Math.min(size - 1, Math.ceil(fx + rx));
  const yMin = Math.max(0, Math.floor(fy - ry));
  const yMax = Math.min(size - 1, Math.ceil(fy + ry));
  const data = gw.data;
  const baseInc = deltaWear * 255;
  let changed = false;
  for (let iy = yMin; iy <= yMax; iy++) {
    const dy = (iy + 0.5 - fy) * invRy;
    const dy2 = dy * dy;
    if (dy2 >= 1) continue;
    const row = iy * size;
    for (let ix = xMin; ix <= xMax; ix++) {
      const dx = (ix + 0.5 - fx) * invRx;
      const d2 = dx * dx + dy2;
      if (d2 >= 1) continue;
      const inc = Math.round(baseInc * (1 - d2));
      if (inc <= 0) continue;
      const idx = row + ix;
      const cur = data[idx];
      if (cur < 255) {
        const next = cur + inc > 255 ? 255 : cur + inc;
        if (next !== cur) {
          data[idx] = next;
          changed = true;
        }
      }
    }
  }
  if (changed) gw.ver++;
  const cx = clamp(Math.floor(fx), 0, size - 1);
  const cy = clamp(Math.floor(fy), 0, size - 1);
  return data[cy * size + cx] / 255;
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

export function scTick(R, act, h, ev) {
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
      if (R.debris && R.debris.length) R.debris.length = 0;
      if (R.localYellows && R.localYellows.length) R.localYellows.length = 0;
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
export function clearWreck(R, c) {
  const G = R.G, wall = (c.d >= 0 ? G.wallPos?.[c.segIdx] : G.wallNeg?.[c.segIdx]) ?? R.wall;
  c.d = Math.sign(c.d || 1) * wall * 1.08;
  const cp = pose(G, c.s, c.d); c.x = cp.x; c.y = cp.y;
  c.v = 0; c.vx = 0; c.vy = 0; c.omega = 0; c.yawV = 0;
  c.fire = Math.min(c.fire, 0.12); c.rec = 'done';
}

export function trucksTick(R, h, rng, ev) {
  const G = R.G, pitD = G.pit?.laneD ?? (G.pitSide * G.hw * 1.6), maxSpd = Math.min(18, Math.max(12, R.k * 0.28));
  const truckSpec = R.truckSpec;
  const truckHalfL = Math.max(2.3, R.L * 0.54);
  const truckHalfW = Math.max(1.05, R.W * 0.56);

  if (R.sc > 0 && R.trucks.length < 2) {
    const wait = R.cars.find(c => c.rec === 'wait');
    if (wait) {
      wait.rec = 'work';
      const spawnS = G.pit ? ((G.pit.exitEndS - 12) % G.L + G.L) % G.L : 0;
      const ps0 = pose(G, spawnS, pitD);
      R.truckSeq = (R.truckSeq || 0) + 1;
      R.trucks.push({
        id: R.truckSeq,
        p: spawnS / G.L, s: spawnS, d: pitD, segIdx: idx(G, spawnS),
        x: ps0.x, y: ps0.y, theta: ps0.a, vx: 0, vy: 0, omega: 0,
        v: 0, vLon: 0, vLat: 0, beta: 0, axLon: 0, yaw: 0,
        z: 0, vz: 0, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0,
        isAirborne: false, landImp: 0, rollImp: 0, braking: false,
        steerBias: 0, latGripPen: 0, frontAeroLoss: 0, rearAeroLoss: 0, puncture: 0, interlockT: 0,
        in: { thr: 0, brk: 0, str: 0, rev: false },
        state: 'enroute', targetCarId: wait.id, workT: 0, workDur: 4.2, crewProg: 0, hooked: false,
        boomLocalX: -truckHalfL * 1.15, carAttachLocalX: R.L * 0.44,
        cableLen: Math.max(1.2, R.L * 0.55), cableTension: 0, cableDist: 0, towLoad: 0,
        boomX: ps0.x, boomY: ps0.y, attachX: ps0.x, attachY: ps0.y,
        _syncS: spawnS, stuckT: 0, stuckCycles: 0,
      });
      ev.push({ type: 'truckDispatch', c: wait });
    }
  }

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

  const stepPhysicalTruck = (tr, targetS, targetD, cruiseSpd, stopAtTarget, pitActive, holdBrake, ignoreCar, allowOffTrack = false) => {
    syncTruckIfTeleported(tr);
    const fwdDs = ((targetS - tr.s) % G.L + G.L) % G.L;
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
        const ds = wrapDs(oc.s - tr.s, G.L);
        if (ds > -2 && ds < 26) {
          const dd = Math.abs(oc.d - wantD);
          if (dd < R.W * 1.55) {
            const shift = (oc.d >= 0 ? -1 : 1) * (R.W * 1.85);
            if (!pitActive) wantD = clamp(oc.d + shift, -G.hw * 0.92, G.hw * 0.92);
            if (ds > 0 && ds < 14 && Math.abs(oc.d - tr.d) < R.W * 1.4) {
              trafficCap = Math.min(trafficCap, Math.max(3, (oc.v || 0) * 0.85));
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
        const k = (tr.segIdx + j) % G.N;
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
        const vStop = fwdDs < 1.2 ? 0 : Math.sqrt(2 * 4.5 * Math.max(0, fwdDs - 0.8));
        vCap = Math.min(vCap, vStop);
      }

      const lookM = clamp(5.5 + (tr.v || 0) * 0.42, 5.5, 18.0);
      let aimD;
      if (pitActive) {
        aimD = wantD;
      } else if (allowOffTrack) {
        const sAimIdx = idx(G, tr.s + lookM);
        const wPos = (G.wallPos?.[sAimIdx] ?? R.wall) - truckHalfW - 0.6;
        const wNeg = (G.wallNeg?.[sAimIdx] ?? R.wall) - truckHalfW - 0.6;
        aimD = clamp(wantD, -wNeg, wPos);
      } else {
        aimD = clampInside(R, tr.s + lookM, wantD);
      }
      const aim = pose(G, tr.s + lookM, aimD);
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

      // Stuck recovery: latched reverse-and-realign cycle if blocked or pinned against a wall
      if ((tr.revT || 0) > 0) {
        tr.revT = Math.max(0, tr.revT - h);
        tr.in.rev = true; tr.in.thr = 0.5; tr.in.brk = 0;
        // In reverse, steering toward yaw swings the nose back toward track heading
        tr.in.str = Math.sign(tr.yaw || tr.d || 1) * 0.85;
      } else {
        const fwdV = (tr.vx || 0) * Math.cos(tr.theta) + (tr.vy || 0) * Math.sin(tr.theta);
        if (vCap > 2.5 && fwdV < 0.6) tr.stuckT = (tr.stuckT || 0) + h;
        else tr.stuckT = Math.max(0, (tr.stuckT || 0) - h * 2);
        if (tr.stuckT > 1.0) {
          tr.stuckT = 0;
          tr.revT = 1.6;
          tr.stuckCycles = (tr.stuckCycles || 0) + 1;
        }
      }
    }

    const surf = surfNow;
    stepVehicle(tr, truckSpec, h, {
      surface: surf,
      muScale: 0.96,
      bankRad: G.bank[tr.segIdx],
      bankSign: Math.sign(G.signedK[tr.segIdx]),
      trackNx: G.nx[tr.segIdx],
      trackNy: G.ny[tr.segIdx],
      kappa: G.ks[tr.segIdx],
    });
    if (holdBrake && tr.v < 0.15) { tr.vx = 0; tr.vy = 0; tr.v = 0; tr.omega = 0; }

    resolveCarWallCollision(tr, truckHalfL, truckHalfW, truckSpec.mass, truckSpec.Iz, G, R.wall, pitActive);

    // Physical car-truck collision handling against track cars
    const contacts = [];
    for (let ci = 0; ci < R.cars.length; ci++) {
      const oc = R.cars[ci];
      if (!oc || oc.ghost || oc.rec === 'done') continue;
      if (oc === ignoreCar && tr.state !== 'tow') continue;
      const cHit = collectCarContacts(tr, oc, truckHalfL, truckHalfW, truckSpec.mass, truckSpec.Iz, R.veh.mass, R.veh.Iz, { openWheel: false, carKind: 'truck' });
      if (cHit) contacts.push(cHit);
    }
    if (contacts.length) solveContactConstraints(contacts, 4);

    const proj = project(G, tr.x, tr.y, tr.segIdx);
    tr.segIdx = proj.segIdx; tr.s = proj.s; tr.d = proj.d; tr.p = tr.s / G.L;
    tr.yaw = wrapA(tr.theta - proj.heading);
    tr._syncS = tr.s;
  };

  for (let i = R.trucks.length - 1; i >= 0; i--) {
    const tr = R.trucks[i], tgt = R.cars[tr.targetCarId];
    if (!tgt) { R.trucks.splice(i, 1); continue; }
    const sRel = sRelOf(G, tr.s);
    const inPitSpan = !!(G.pit && sRel >= G.pit.entryStartS - 30 && sRel <= G.pit.exitEndS + 20);

    if (tr.state === 'enroute') {
      const stopS = (tgt.s + R.L * 1.45) % G.L;
      const fwdDs = ((stopS - tr.s) % G.L + G.L) % G.L;
      const closeApproach = fwdDs < 55;
      const wantD = closeApproach ? tgt.d : Math.sign(tgt.d || 1) * Math.min(G.hw * 0.72, Math.abs(tgt.d));
      const approachSpd = fwdDs < 35 ? Math.min(maxSpd, 10.5) : maxSpd;
      stepPhysicalTruck(tr, stopS, wantD, approachSpd, true, inPitSpan, false, tgt, closeApproach);
      tr.cableTension = 0; tr.towLoad = 0;
      const stopPose = pose(G, stopS, tgt.d);
      const distToStop = Math.hypot(tr.x - stopPose.x, tr.y - stopPose.y);
      const distToCar = Math.hypot(tr.x - tgt.x, tr.y - tgt.y);
      const postFwd = ((stopS - tr.s) % G.L + G.L) % G.L;
      const reached = (distToStop < R.L * 1.25 && tr.v < 4.5) || postFwd < 1.2 || postFwd > G.L - R.L * 1.2;
      const stuckNear = distToCar < R.L * 2.6 && (tr.stuckCycles || 0) >= 2;
      if (reached || stuckNear) {
        tr.state = 'work';
        tr.workDur = (tgt.fire > 0.2 ? 4.8 : 4.0) + rng() * 0.8;
        tr.workT = tr.workDur;
        tr.crewProg = 0;
        tr.hooked = false;
        tr.stuckT = 0; tr.stuckCycles = 0;
      }
    } else if (tr.state === 'work') {
      stepPhysicalTruck(tr, tr.s, tr.d, 0, true, inPitSpan, true, tgt);
      tr.workT -= h;
      tr.crewProg = clamp(1 - tr.workT / Math.max(0.1, tr.workDur), 0, 1);
      if (tr.crewProg >= 0.3 && tgt.fire > 0) tgt.fire = Math.max(0, tgt.fire - h * 0.5);
      // Choose whichever end of the wrecked car is closer to the truck's rear boom
      const boomX = tr.x + Math.cos(tr.theta) * tr.boomLocalX;
      const boomY = tr.y + Math.sin(tr.theta) * tr.boomLocalX;
      const fX = tgt.x + Math.cos(tgt.theta) * (R.L * 0.44);
      const fY = tgt.y + Math.sin(tgt.theta) * (R.L * 0.44);
      const rX = tgt.x - Math.cos(tgt.theta) * (R.L * 0.44);
      const rY = tgt.y - Math.sin(tgt.theta) * (R.L * 0.44);
      const dFront = Math.hypot(fX - boomX, fY - boomY);
      const dRear = Math.hypot(rX - boomX, rY - boomY);
      tr.carAttachLocalX = dFront <= dRear ? R.L * 0.44 : -R.L * 0.44;
      tr.boomX = boomX; tr.boomY = boomY;
      tr.attachX = dFront <= dRear ? fX : rX;
      tr.attachY = dFront <= dRear ? fY : rY;
      tr.cableDist = Math.min(dFront, dRear);
      if (tr.crewProg >= 0.62) {
        tr.hooked = true;
        tr.cableLen = clamp(tr.cableDist + 0.15, R.L * 0.38, R.L * 1.15);
      }
      if (tr.workT <= 0) {
        tr.hooked = true;
        tr.cableLen = clamp(tr.cableDist + 0.12, R.L * 0.38, R.L * 1.15);
        tr.state = 'tow';
        tgt.rec = 'towed';
        tgt.fire = 0;
        tgt.roll = 0; tgt.pitch = 0; tgt.z = 0; tgt.vz = 0; tgt.rollRate = 0; tgt.pitchRate = 0;
        ev.push({ type: 'truckClear', c: tgt });
      }
    } else if (tr.state === 'tow') {
      const entryS = G.pit ? G.pit.entryStartS : -80;
      const exitS = G.pit ? G.pit.exitEndS : 80;
      const limEndS = G.pit ? (G.pit.limitEndS || 30) : 30;
      const nearPit = !!(G.pit && sRel >= entryS - 85 && sRel <= exitS);
      const wantD = G.pit
        ? (nearPit ? pitD : G.pitSide * (G.hw * 0.72))
        : (G.pitSide * (G.hw + R.W * 1.35));
      const towSpd = Math.min(14, maxSpd * 0.78);
      const pitTargetS = ((entryS + 20) % G.L + G.L) % G.L;

      stepPhysicalTruck(tr, nearPit ? pitTargetS : (tr.s + 60) % G.L, wantD, towSpd, false, nearPit, false, tgt, true);

      // Step the towed car physically in neutral with passive front-wheel caster
      tgt.in.thr = 0; tgt.in.brk = 0; tgt.in.rev = false;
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

      // Physically delivered once the truck pulls the wreck into the pit lane (or off-track apron on pitless tracks)
      const deliveredPit = !!(G.pit && nearPit && sRel >= entryS && sRel <= Math.max(limEndS, exitS - 8) && Math.abs(tr.d) > G.hw * 0.92);
      const deliveredApron = !G.pit && Math.abs(tgt.d) > G.hw * 1.05;
      if (deliveredPit || deliveredApron) {
        tr.hooked = false;
        tr.cableTension = 0;
        tr.towLoad = 0;
        tgt.rec = 'done';
        tgt.v = 0; tgt.vx = 0; tgt.vy = 0; tgt.omega = 0; tgt.yawV = 0;
        if (deliveredPit) {
          R.trucks.splice(i, 1);
        } else {
          tr.state = 'return';
        }
      }
    } else if (tr.state === 'return') {
      const ds = wrapDs(0 - tr.s, G.L);
      if (Math.abs(ds) <= Math.max(4, maxSpd * h * 2)) {
        R.trucks.splice(i, 1);
      } else {
        stepPhysicalTruck(tr, 0, pitD, maxSpd, true, inPitSpan, false, null);
        tr.cableTension = 0; tr.towLoad = 0;
      }
    }
  }
}
export function maybeCaution(R, k, rng, ev) {
  if (R.sc > 0 || R.leaderDone || R.scUsed >= 2 || rng() > R.scProb * k) return;
  const lead = R.cars.filter(c => !c.out && !c.done).sort((a, b) => b.p - a.p)[0];
  if (!lead || R.laps - lead.p < 1.5) return;
  deploySafetyCar(R, ev);
}
export function checkEnd(R, ev) {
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
  const slotSevere = !!(c.slotDmg && Object.values(c.slotDmg).some(sd => sd && (sd.detached || sd.intact === false || (sd.D ?? 0) >= 0.75)));
  const severeDmg = slotSevere || (c.latGripPen || 0) > 0.07 || Math.abs(c.steerBias || 0) > 0.06 || (c.puncture || 0) > 0 || (c.frontAeroLoss || 0) > 0.15;
  return fuelOut || (c.me
    ? meWant
    : (c.wear >= c.thr * sc && c.wear + left * R.wearLap > .85 * sc) || c.damage > .04 || severeDmg);
}

