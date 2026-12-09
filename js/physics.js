// 2D Rigid-Body + Pacejka Tire Physics & Impulse Collisions
import { CAR_SHAPES } from './data.js';

export const RHO = 1.225;
export const GRAV = 9.81;

export const SURFACE = {
  asphalt: { mu: 1.00, crr: 0.015 },
  pit:     { mu: 0.96, crr: 0.016 },
  kerb:    { mu: 0.86, crr: 0.028 },
  dirt:    { mu: 0.56, crr: 0.145 },
  grass:   { mu: 0.42, crr: 0.095 },
  gravel:  { mu: 0.46, crr: 0.340 },
};

export const VEH = {
  kart:    { openWheel: false, solidRearAxle: true, Ix: 18,  Iy: 28,   trackW: 1.05, rideH: 0.035, kSusp: 38000,  cSusp: 2200, kArb: 14000, bumpGap: 0.028, bumpK: 95000,  mass: 165,  Iz: 38,   wb: 1.05, wf: 0.43, hcg: 0.28, maxSteer: 0.48, mu0: 1.45, loadSens: 0.08, B: 10.0, C: 1.45, E: -0.25, rearGripBias: 1.02, brakeBias: 0.77, driveBias: 0,    maxDriveG: 1.00, maxBrakeG: 1.60, CdA: 0.65, ClA: 0.05, aeroBal: 0.45, Crr: 0.015, relaxLen: 0.18 },
  formula: { openWheel: true,  Ix: 180, Iy: 520,  trackW: 1.45, rideH: 0.045, kSusp: 85000,  cSusp: 4800, kArb: 32000, bumpGap: 0.018, bumpK: 320000, mass: 570,  Iz: 580,  wb: 2.75, wf: 0.44, hcg: 0.30, maxSteer: 0.42, mu0: 1.65, loadSens: 0.045, B: 11.5, C: 1.48, E: -0.35, rearGripBias: 1.08, brakeBias: 0.63, driveBias: 0,    maxDriveG: 1.25, maxBrakeG: 2.40, CdA: 0.95, ClA: 1.50, aeroBal: 0.41, Crr: 0.015, relaxLen: 0.25 },
  gp:      { openWheel: true,  Ix: 280, Iy: 950,  trackW: 1.65, rideH: 0.040, kSusp: 120000, cSusp: 6500, kArb: 45000, bumpGap: 0.016, bumpK: 420000, mass: 800,  Iz: 1150, wb: 3.60, wf: 0.46, hcg: 0.28, maxSteer: 0.40, mu0: 1.85, loadSens: 0.040, B: 12.5, C: 1.50, E: -0.35, rearGripBias: 1.10, brakeBias: 0.62, driveBias: 0,    maxDriveG: 1.55, maxBrakeG: 4.80, CdA: 1.18, ClA: 3.80, aeroBal: 0.41, Crr: 0.015, relaxLen: 0.28 },
  indy:    { openWheel: true,  Ix: 250, Iy: 820,  trackW: 1.60, rideH: 0.045, kSusp: 110000, cSusp: 6000, kArb: 40000, bumpGap: 0.018, bumpK: 380000, mass: 780,  Iz: 960,  wb: 3.09, wf: 0.44, hcg: 0.30, maxSteer: 0.40, mu0: 1.75, loadSens: 0.045, B: 11.5, C: 1.48, E: -0.35, rearGripBias: 1.08, brakeBias: 0.62, driveBias: 0,    maxDriveG: 1.45, maxBrakeG: 3.60, CdA: 0.82, ClA: 2.50, aeroBal: 0.42, Crr: 0.015, relaxLen: 0.28 },
  stock:   { openWheel: false, Ix: 650, Iy: 1950, trackW: 1.56, rideH: 0.110, kSusp: 38000,  cSusp: 3800, kArb: 14000, bumpGap: 0.055, bumpK: 120000, mass: 1500, Iz: 2150, wb: 2.79, wf: 0.52, hcg: 0.48, maxSteer: 0.45, mu0: 1.35, loadSens: 0.09, B: 8.5,  C: 1.45, E: -0.20, rearGripBias: 0.99, brakeBias: 0.75, driveBias: 0,    maxDriveG: 0.95, maxBrakeG: 1.60, CdA: 1.05, ClA: 0.85, aeroBal: 0.46, Crr: 0.016, relaxLen: 0.32 },
  truck:   { openWheel: false, Ix: 750, Iy: 2150, trackW: 1.62, rideH: 0.130, kSusp: 36000,  cSusp: 3800, kArb: 12000, bumpGap: 0.065, bumpK: 110000, mass: 1550, Iz: 2350, wb: 2.84, wf: 0.54, hcg: 0.54, maxSteer: 0.45, mu0: 1.30, loadSens: 0.09, B: 8.0,  C: 1.42, E: -0.25, rearGripBias: 0.99, brakeBias: 0.76, driveBias: 0,    maxDriveG: 0.90, maxBrakeG: 1.50, CdA: 1.25, ClA: 0.70, aeroBal: 0.47, Crr: 0.017, relaxLen: 0.34 },
  gt:      { openWheel: false, Ix: 480, Iy: 1550, trackW: 1.58, rideH: 0.070, kSusp: 65000,  cSusp: 4800, kArb: 24000, bumpGap: 0.030, bumpK: 220000, mass: 1320, Iz: 1800, wb: 2.70, wf: 0.48, hcg: 0.42, maxSteer: 0.44, mu0: 1.55, loadSens: 0.08, B: 9.5,  C: 1.45, E: -0.20, rearGripBias: 1.02, brakeBias: 0.73, driveBias: 0,    maxDriveG: 1.15, maxBrakeG: 2.20, CdA: 1.00, ClA: 1.45, aeroBal: 0.45, Crr: 0.015, relaxLen: 0.28 },
  proto:   { openWheel: false, Ix: 340, Iy: 1080, trackW: 1.62, rideH: 0.055, kSusp: 90000,  cSusp: 5500, kArb: 34000, bumpGap: 0.022, bumpK: 300000, mass: 930,  Iz: 1220, wb: 2.95, wf: 0.46, hcg: 0.34, maxSteer: 0.42, mu0: 1.72, loadSens: 0.045, B: 11.5, C: 1.48, E: -0.35, rearGripBias: 1.08, brakeBias: 0.63, driveBias: 0,    maxDriveG: 1.40, maxBrakeG: 3.30, CdA: 0.86, ClA: 2.40, aeroBal: 0.42, Crr: 0.015, relaxLen: 0.26 },
  hyper:   { openWheel: false, Ix: 380, Iy: 1250, trackW: 1.64, rideH: 0.060, kSusp: 88000,  cSusp: 5400, kArb: 32000, bumpGap: 0.024, bumpK: 290000, mass: 1060, Iz: 1450, wb: 3.15, wf: 0.46, hcg: 0.34, maxSteer: 0.42, mu0: 1.75, loadSens: 0.045, B: 11.5, C: 1.48, E: -0.35, rearGripBias: 1.08, brakeBias: 0.62, driveBias: 0.20, maxDriveG: 1.45, maxBrakeG: 3.40, CdA: 0.86, ClA: 2.60, aeroBal: 0.42, Crr: 0.015, relaxLen: 0.26 },
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function buildSpec(tier) {
  const base = VEH[tier.car] || VEH.gt;
  const lr = base.wb * base.wf;
  const lf = base.wb * (1 - base.wf);
  const vmax = tier.vmax / 3.6;
  const FdownMax = 0.5 * RHO * base.ClA * vmax * vmax;
  const P0 = (0.5 * RHO * base.CdA * vmax * vmax + base.Crr * (base.mass * GRAV + FdownMax)) * vmax;
  let alphaPeak = 0.14;
  let bestVal = -1;
  for (let a = 0; a <= 0.6; a += 0.002) {
    const Ba = base.B * a;
    const val = Math.sin(base.C * Math.atan(Ba - base.E * (Ba - Math.atan(Ba))));
    if (val > bestVal) {
      bestVal = val;
      alphaPeak = a;
    }
  }
  return { ...base, openWheel: !!base.openWheel, lr, lf, vmax, FdownMax, P0, alphaPeak };
}

export function maxCornerSpeedTrig(spec, kappa, cosB, sinB, muScale = 1, downforceScale = 1, maxV = spec.vmax) {
  const k = Math.abs(kappa);
  if (k < 1e-6) return maxV;
  const muEff = spec.mu0 * muScale;
  const denom = spec.mass * k * (cosB - muEff * sinB) - 0.5 * RHO * spec.ClA * downforceScale * muEff;
  if (denom <= 1e-6) return maxV;
  const num = spec.mass * GRAV * (muEff * cosB + sinB);
  if (num <= 0) return 0;
  return Math.min(maxV, Math.sqrt(num / denom));
}

export function maxCornerSpeed(spec, kappa, bankRad = 0, muScale = 1, downforceScale = 1, maxV = spec.vmax) {
  return maxCornerSpeedTrig(spec, kappa, Math.cos(bankRad), Math.sin(bankRad), muScale, downforceScale, maxV);
}

function pacejkaLat(alpha, FyMax, B, C, E) {
  if (FyMax <= 0) return 0;
  const Ba = B * alpha;
  const phi = Ba - E * (Ba - Math.atan(Ba));
  return -FyMax * Math.sin(C * Math.atan(phi));
}

// Reusable zero-allocation scratch buffers for stepVehicle
const _lx = new Float64Array(4);
const _ly = new Float64Array(4);
const _sat = new Float64Array(4);
const _fStat = new Float64Array(4);
const _zCorner = new Float64Array(4);
const _vzCorner = new Float64Array(4);
const _arbSign = new Float64Array(4);
const _fzFallback = new Float64Array(4);
const _fzEff = new Float64Array(4);
const _driveSplit = new Float64Array(4);

export function stepVehicle(c, spec, h, env = {}) {
  // Default 6-DOF & damage fields for backwards compatibility
  if (c.z === undefined) c.z = 0;
  if (c.vz === undefined) c.vz = 0;
  if (c.pitch === undefined) c.pitch = 0;
  if (c.roll === undefined) c.roll = 0;
  if (c.pitchRate === undefined) c.pitchRate = 0;
  if (c.rollRate === undefined) c.rollRate = 0;
  if (c.isAirborne === undefined) c.isAirborne = false;
  if (c.landImp === undefined) c.landImp = 0;
  c.rollImp = 0;
  if (c.interlockT === undefined) c.interlockT = 0;
  if (c.steerBias === undefined) c.steerBias = 0;
  if (c.latGripPen === undefined) c.latGripPen = 0;
  if (c.frontAeroLoss === undefined) c.frontAeroLoss = 0;
  if (c.rearAeroLoss === undefined) c.rearAeroLoss = 0;
  if (c.puncture === undefined) c.puncture = 0;

  const inp = c.in || {};
  const thr = clamp(inp.thr || 0, 0, 1);
  const brk = clamp(inp.brk || 0, 0, 1);
  const str = clamp(inp.str || 0, -1, 1);
  const rev = !!inp.rev;

  const surf = SURFACE[env.surface] || SURFACE.asphalt;
  const muScale = env.muScale ?? 1;
  const wheelSurf = env.wheelSurf;
  const wheelMu = env.wheelMu;
  const wheelCrr = env.wheelCrr;
  const wheelZ = env.wheelZ;
  const wheelSlopeD = env.wheelSlopeD;
  const wheelSlopeS = env.wheelSlopeS;
  const floorKerbH = env.floorKerbH;
  const trackNx = env.trackNx ?? 0;
  const trackNy = env.trackNy ?? 1;
  const trackTx = env.trackTx ?? trackNy;
  const trackTy = env.trackTy ?? -trackNx;
  const avgGroundZ = wheelZ ? 0.25 * (wheelZ[0] + wheelZ[1] + wheelZ[2] + wheelZ[3]) : 0;
  const maxGroundZ = wheelZ ? Math.max(wheelZ[0], wheelZ[1], wheelZ[2], wheelZ[3]) : 0;
  if (!c.wheelSurf) c.wheelSurf = ['asphalt', 'asphalt', 'asphalt', 'asphalt'];
  if (!c.wheelGroundZ) c.wheelGroundZ = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    c.wheelSurf[i] = wheelSurf ? (wheelSurf[i] || env.surface || 'asphalt') : (env.surface || 'asphalt');
    c.wheelGroundZ[i] = wheelZ ? (wheelZ[i] || 0) : 0;
  }

  const m = spec.mass;
  const Iz = spec.Iz;
  const cosT = Math.cos(c.theta);
  const sinT = Math.sin(c.theta);

  // Body-frame velocities
  let vLon = c.vx * cosT + c.vy * sinT;
  let vLat = -c.vx * sinT + c.vy * cosT;
  const v = Math.hypot(vLon, vLat);

  // Vertical / airborne state (4-corner suspension integrates z, pitch, roll below)
  c.landImp = 0;
  c.bottomImp = 0;
  c.kerbScrape = 0;
  if (c.interlockT > 0) c.interlockT = Math.max(0, c.interlockT - h);

  const delta = clamp(str + c.steerBias, -1.2, 1.2) * spec.maxSteer;

  // Aerodynamics
  const dragScale = env.dragScale ?? 1;
  const downforceScale = env.downforceScale ?? 1;
  const powerScale = env.powerScale ?? env.driveScale ?? 1;
  const q = 0.5 * RHO * v * v;
  const Fdrag = q * spec.CdA * dragScale;
  const Fdown = q * spec.ClA * downforceScale;
  const FdownF = Fdown * spec.aeroBal * (1 - clamp(c.frontAeroLoss, 0, 1));
  const FdownR = Fdown * (1 - spec.aeroBal) * (1 - clamp(c.rearAeroLoss, 0, 1));

  // Banking normal & lateral gravity component
  const bankRad = env.bankRad || 0;
  const bankSign = env.bankSign || 0;
  const cosB = Math.cos(bankRad);
  const sinB = Math.sin(bankRad);

  const halfT = spec.trackW * 0.5;
  _lx[0] = spec.lf; _lx[1] = spec.lf; _lx[2] = -spec.lr; _lx[3] = -spec.lr;
  _ly[0] = halfT;   _ly[1] = -halfT;  _ly[2] = halfT;    _ly[3] = -halfT;

  // 4-wheel normal loads (use 4-corner suspension c.fz once initialized or present, else static+transfer fallback)
  const axPrev = c.axLon || 0;
  const dFz = (m * axPrev * spec.hcg) / spec.wb;
  const FzStatic = m * (GRAV * cosB + vLon * vLon * Math.abs(env.kappa || 0) * sinB);
  const fzSumPrev = c.fz ? (c.fz[0] + c.fz[1] + c.fz[2] + c.fz[3]) : 0;
  let fzW;
  if (c.fz && (c._suspInit || fzSumPrev > 0)) {
    fzW = c.fz;
  } else {
    const fzF = Math.max(25, (FzStatic * spec.wf + FdownF - dFz) * 0.5);
    const fzR = Math.max(25, (FzStatic * (1 - spec.wf) + FdownR + dFz) * 0.5);
    const sinP0 = Math.sin(c.pitch || 0);
    const sinR0 = Math.sin(c.roll || 0);
    const z0 = c.z || 0;
    for (let i = 0; i < 4; i++) {
      const fBase = i < 2 ? fzF : fzR;
      const zC = spec.rideH + z0 + _lx[i] * sinP0 + _ly[i] * sinR0;
      _fzFallback[i] = zC <= spec.rideH ? fBase : Math.max(0, fBase + (spec.rideH - zC) * spec.kSusp);
    }
    fzW = _fzFallback;
  }

  // Longitudinal force request
  let FxReq = 0;
  let braking = false;
  if (rev) {
    if (vLon > 0.25) {
      braking = true;
      FxReq = -Math.max(brk, thr) * m * GRAV * spec.maxBrakeG * 0.65;
    } else if (vLon > -7.0) {
      FxReq = -thr * m * GRAV * 0.55;
    }
  } else if (brk > 0.01) {
    braking = true;
    FxReq = Math.abs(vLon) > 0.15 ? -Math.sign(vLon) * brk * m * GRAV * spec.maxBrakeG : -vLon * m * 20;
  } else if (thr > 0.01) {
    const vEff = Math.max(v, 3.0);
    const Fpower = (spec.P0 * powerScale) / vEff;
    const FgripMax = m * GRAV * spec.maxDriveG * clamp(powerScale, 0.75, 1.4);
    FxReq = thr * Math.min(Fpower, FgripMax);
  }

  if (!c.alpha) c.alpha = [0, 0, 0, 0];
  if (!c.wheelLock) c.wheelLock = [false, false, false, false];
  if (!c.wheelSpin) c.wheelSpin = [false, false, false, false];
  if (!c.slipPower) c.slipPower = [0, 0, 0, 0];

  for (let i = 0; i < 4; i++) {
    _fzEff[i] = c.cornerDmg?.[i]?.detached ? 0 : Math.max(0, fzW[i]);
  }
  const axleShare = (a, b) => {
    const s = _fzEff[a] + _fzEff[b];
    if (s <= 1) return 0.5;
    if (_fzEff[a] <= 0) return 0;
    if (_fzEff[b] <= 0) return 1;
    return 0.08 * 0.5 + 0.92 * (_fzEff[a] / s);
  };
  const fShare = spec.driveBias > 0 ? axleShare(0, 1) : 0.5;
  const rShare = axleShare(2, 3);
  _driveSplit[0] = spec.driveBias * fShare;
  _driveSplit[1] = spec.driveBias * (1 - fShare);
  _driveSplit[2] = (1 - spec.driveBias) * rShare;
  _driveSplit[3] = (1 - spec.driveBias) * (1 - rShare);

  const cosD = Math.cos(delta), sinD = Math.sin(delta);
  const relK = 1 - Math.exp(-Math.hypot(vLon, 1.5) * h / Math.max(0.1, spec.relaxLen || 0.25));
  const fade = v < 1.0 ? v : 1.0;
  const stab = v < 5.0 ? 1 / (1 + 12 * h * (1 - v / 5.0)) : 1;
  const latGripScale = Math.max(0.2, 1 - c.latGripPen) * (c.puncture > 0 ? 0.55 : 1);
  const FzNom4 = m * GRAV * 0.25;
  const alphaPeak = spec.alphaPeak || 0.14;

  let FxTotal = 0, FyTotal = 0, Mz = 0;
  let sumFzW = 0;
  _sat[0] = 0; _sat[1] = 0; _sat[2] = 0; _sat[3] = 0;

  for (let i = 0; i < 4; i++) {
    const dmg = c.cornerDmg?.[i];
    const fz_i = _fzEff[i];
    sumFzW += fz_i;
    if (dmg?.detached && Math.abs(vLon) > 0.2) {
      const scrapeF = -0.35 * m * GRAV * 0.25 * Math.sign(vLon);
      FxTotal += scrapeF;
      Mz += -_ly[i] * scrapeF;
      c.bottomImp = Math.max(c.bottomImp, 0.8);
    }
    const isFront = i < 2;
    const s_i = (wheelSurf && SURFACE[wheelSurf[i]]) || surf;
    const muSurf_i = s_i.mu * muScale * (wheelMu ? wheelMu[i] : 1);
    const crr_i = s_i.crr + (wheelCrr ? wheelCrr[i] : 0);
    const dmgGrip = dmg ? (dmg.grip ?? 1) * (dmg.flat ? 0.55 : 1) : 1;
    const mu_i = spec.mu0 * (isFront ? 1 : spec.rearGripBias) * muSurf_i * dmgGrip * clamp(1 - spec.loadSens * ((fz_i - FzNom4) / FzNom4), 0.65, 1.15);
    const brkSplit = isFront
      ? spec.brakeBias * 0.5
      : (spec.solidRearAxle ? (1 - spec.brakeBias) * (i === 2 ? rShare : (1 - rShare)) : (1 - spec.brakeBias) * 0.5);
    const split = braking ? brkSplit : _driveSplit[i];
    const FxReq_i = FxReq * split;
    const maxFx_i = mu_i * fz_i;

    const u_i = vLon - c.omega * _ly[i];
    const v_i = vLat + c.omega * _lx[i];
    const uw_i = isFront ? (u_i * cosD + v_i * sinD) : u_i;
    const vw_i = isFront ? (-u_i * sinD + v_i * cosD) : v_i;
    const alpha_ss = Math.atan2(vw_i, Math.hypot(uw_i, 2.0)) + (dmg?.toe || 0);
    c.alpha[i] = c.alpha[i] + (alpha_ss - c.alpha[i]) * relK;

    let Fx_i = 0, Fy_i = 0;
    if (fz_i <= 0) {
      c.wheelLock[i] = false;
      c.wheelSpin[i] = false;
      c.slipPower[i] = 0;
      _sat[i] = 0;
    } else if (braking && Math.abs(FxReq_i) > maxFx_i) {
      c.wheelLock[i] = true;
      c.wheelSpin[i] = false;
      const speedW = Math.hypot(uw_i, vw_i);
      const fSlide = 0.86 * maxFx_i;
      if (speedW > 0.15) {
        Fx_i = -fSlide * (uw_i / speedW);
        Fy_i = -fSlide * (vw_i / speedW) * fade * stab * latGripScale;
        c.slipPower[i] = Math.hypot(Fx_i, Fy_i) * speedW;
      } else {
        Fx_i = -uw_i * m * 5;
        Fy_i = -vw_i * m * 5;
        c.slipPower[i] = 0;
      }
      _sat[i] = maxFx_i > 0 ? Math.abs(FxReq_i) / maxFx_i : 1;
    } else if (!braking && Math.abs(FxReq_i) > maxFx_i) {
      c.wheelLock[i] = false;
      c.wheelSpin[i] = true;
      Fx_i = Math.sign(FxReq_i) * 0.86 * maxFx_i;
      const over = clamp((Math.abs(FxReq_i) / maxFx_i - 1) / 0.35, 0, 1);
      const FyMax_i = (0.45 - 0.27 * over) * maxFx_i;
      Fy_i = pacejkaLat(c.alpha[i], FyMax_i, spec.B, spec.C, spec.E) * fade * stab * latGripScale;
      const vSlipLon = (2.0 + 7.5 * over) * Math.min(1, Math.max(0.25, Math.abs(uw_i) / 10));
      const alphaEx = Math.max(0, Math.abs(c.alpha[i]) - alphaPeak);
      const vSlipLat = Math.hypot(uw_i, vw_i) * Math.sin(alphaEx);
      c.slipPower[i] = Math.abs(Fx_i) * vSlipLon + Math.abs(Fy_i) * vSlipLat;
      _sat[i] = maxFx_i > 0 ? Math.hypot(FxReq_i, Fy_i) / maxFx_i : 1;
    } else {
      c.wheelLock[i] = false;
      c.wheelSpin[i] = false;
      Fx_i = FxReq_i;
      const FyMax_i = Math.sqrt(Math.max(0, maxFx_i * maxFx_i - Fx_i * Fx_i));
      Fy_i = pacejkaLat(c.alpha[i], FyMax_i, spec.B, spec.C, spec.E) * fade * stab * latGripScale;
      const alphaEx = Math.max(0, Math.abs(c.alpha[i]) - alphaPeak);
      const vSlipLat = Math.hypot(uw_i, vw_i) * Math.sin(alphaEx);
      c.slipPower[i] = Math.abs(Fy_i) * vSlipLat;
      _sat[i] = maxFx_i > 0 ? Math.hypot(FxReq_i, Fy_i) / maxFx_i : (Math.abs(FxReq_i) > 1 ? 1 : 0);
    }
    let fxK = 0, fyK = 0;
    if (fz_i > 0 && (wheelSlopeD || wheelSlopeS)) {
      const slD = wheelSlopeD ? (wheelSlopeD[i] || 0) : 0;
      const slS = wheelSlopeS ? (wheelSlopeS[i] || 0) : 0;
      if (slD !== 0 || slS !== 0) {
        const maxBevelF = 0.35 * m * GRAV * 0.25;
        const fTrackS = clamp(-fz_i * slS * 0.55, -maxBevelF, maxBevelF);
        const fTrackD = clamp(-fz_i * slD * 0.55, -maxBevelF, maxBevelF);
        const wxK = fTrackS * trackTx + fTrackD * trackNx;
        const wyK = fTrackS * trackTy + fTrackD * trackNy;
        fxK = wxK * cosT + wyK * sinT;
        fyK = -wxK * sinT + wyK * cosT;
      }
    }
    const Froll_i = crr_i * fz_i * (Math.abs(vLon) > 0.05 ? Math.sign(vLon) : 0);
    const FxW_i = (isFront ? (Fx_i * cosD - Fy_i * sinD) : Fx_i) - Froll_i + fxK;
    const FyW_i = (isFront ? (Fx_i * sinD + Fy_i * cosD) : Fy_i) + fyK;
    FxTotal += FxW_i;
    FyTotal += FyW_i;
    Mz += _lx[i] * FyW_i - _ly[i] * FxW_i;
  }

  FxTotal -= Fdrag * (v > 0.01 ? vLon / v : 0);

  if (c.puncture > 0 && sumFzW > 0 && v > 0.5) {
    const wobble = Math.sin((c.x + c.y) * 1.5) * m * 1.2 * Math.min(1, c.puncture) * Math.min(1, v / 5);
    FyTotal += wobble;
    Mz += wobble * spec.lf * 0.4;
  }
  if (c.interlockT > 0) {
    FxTotal -= 12 * m * Math.sign(vLon);
  }
  const alphaF = 0.5 * (c.alpha[0] + c.alpha[1]);
  const alphaR = 0.5 * (c.alpha[2] + c.alpha[3]);

  let axLon = FxTotal / m;
  let ayLat = FyTotal / m;
  let alphaYaw = Mz / Iz;

  // Banking lateral gravity in world frame projected to body frame
  if (sumFzW > 0 && bankRad !== 0 && env.trackNx !== undefined && env.trackNy !== undefined) {
    const gBank = GRAV * sinB * bankSign;
    const gx = gBank * env.trackNx;
    const gy = gBank * env.trackNy;
    axLon += gx * cosT + gy * sinT;
    ayLat += -gx * sinT + gy * cosT;
  }

  const FzNormal = spec.mass * (GRAV * cosB + vLon * vLon * Math.abs(env.kappa || 0) * sinB);
  let vx = c.vx + (axLon * cosT - ayLat * sinT) * h;
  let vy = c.vy + (axLon * sinT + ayLat * cosT) * h;
  c.omega += alphaYaw * h;

  // 4-corner suspension & 6-DOF pitch / roll / heave integration (4 substeps)
  if (!c.fz) c.fz = [0, 0, 0, 0];
  if (!c.comp) c.comp = [0, 0, 0, 0];
  const fStatF = spec.mass * GRAV * spec.wf * 0.5;
  const fStatR = spec.mass * GRAV * (1 - spec.wf) * 0.5;
  _fStat[0] = fStatF; _fStat[1] = fStatF; _fStat[2] = fStatR; _fStat[3] = fStatR;
  const kerbOff = env.surface === 'kerb' ? 0.015 * Math.sin((c.x + c.y) * 3.5) : 0;
  const hs = h * 0.25;
  let groundedWheels = 0;
  let scrapeDragSum = 0, scrapeMzSum = 0;
  const roofH = spec.openWheel ? 0.52 : 0.72;
  let roofFricImpulse = 0;
  let digLatImpulse = 0;
  for (let sub = 0; sub < 4; sub++) {
    const cosP = Math.cos(c.pitch);
    const cosR = Math.cos(c.roll);
    const sinP = Math.sin(c.pitch);
    const sinR = Math.sin(c.roll);
    const inverted = cosR < 0.25 || cosP < 0.25;
    for (let i = 0; i < 4; i++) {
      const groundZ_i = wheelZ ? (wheelZ[i] || 0) : kerbOff;
      _zCorner[i] = spec.rideH + c.z + _lx[i] * sinP + _ly[i] * sinR - groundZ_i;
      _vzCorner[i] = (c.vz || 0) + _lx[i] * c.pitchRate + _ly[i] * c.rollRate;
    }
    const arbF = (_zCorner[0] - _zCorner[1]) * spec.kArb;
    const arbR = (_zCorner[2] - _zCorner[3]) * spec.kArb;
    _arbSign[0] = -arbF; _arbSign[1] = arbF; _arbSign[2] = -arbR; _arbSign[3] = arbR;
    let sumFz = 0, sumPitchM = 0, sumRollM = 0;
    let maxFloorPen = 0;
    groundedWheels = 0;
    if (!inverted) {
      for (let i = 0; i < 4; i++) {
        const comp = Math.max(0, spec.rideH - _zCorner[i]);
        c.comp[i] = comp;
        let fz = 0;
        if (c.cornerDmg?.[i]?.detached) {
          c.bottomImp = Math.max(c.bottomImp, 0.8);
        } else if (_zCorner[i] <= spec.rideH) {
          groundedWheels++;
          const bumpEx = Math.max(0, comp - spec.bumpGap);
          const fBump = Math.min(m * GRAV * 1.4, bumpEx * spec.bumpK * (1 + bumpEx * 10));
          fz = Math.max(0, _fStat[i] + (spec.rideH - _zCorner[i]) * spec.kSusp - _vzCorner[i] * spec.cSusp + _arbSign[i] + fBump);
        } else {
          const fSpring = _fStat[i] + (spec.rideH - _zCorner[i]) * spec.kSusp + _arbSign[i];
          if (fSpring > 0) fz = Math.max(0, fSpring - _vzCorner[i] * spec.cSusp);
        }
        if (_zCorner[i] <= 0 && !(wheelZ && wheelZ[i] > 0.01)) {
          const pen = -_zCorner[i];
          if (pen > maxFloorPen) maxFloorPen = pen;
          fz += Math.min(m * GRAV * 1.8, pen * spec.bumpK * 4.0 + Math.max(0, -_vzCorner[i]) * spec.cSusp * 1.5);
          if (-_vzCorner[i] > 0.45) c.bottomImp = Math.max(c.bottomImp, -_vzCorner[i]);
        }
        c.fz[i] = c.cornerDmg?.[i]?.detached ? 0 : fz;
        sumFz += fz;
        // Positive fz at front (_lx > 0) pitches nose UP (+pitch); at left (_ly > 0) rolls right-side DOWN (+roll)
        sumPitchM += fz * _lx[i];
        sumRollM += fz * _ly[i];
      }
    } else {
      for (let i = 0; i < 4; i++) {
        c.fz[i] = 0;
        c.comp[i] = 0;
      }
    }
    if (floorKerbH) {
      for (let k = 0; k < 3; k++) {
        const fkH = floorKerbH[k];
        if (!(fkH > 0.002)) continue;
        const lxK = k === 0 ? spec.lf * 1.12 : 0;
        const lyK = k === 0 ? 0 : (k === 1 ? halfT * 0.82 : -halfT * 0.82);
        const floorZ = spec.rideH + c.z + lxK * sinP + lyK * sinR;
        const pen = fkH - floorZ;
        if (pen > 0) {
          const vzK = (c.vz || 0) + lxK * c.pitchRate + lyK * c.rollRate;
          const fFloor = clamp(pen * spec.bumpK * 0.55 + Math.max(0, -vzK) * spec.cSusp * 0.8, 0, m * GRAV * 0.9);
          sumFz += fFloor;
          sumPitchM += fFloor * lxK;
          sumRollM += fFloor * lyK;
          if (pen > maxFloorPen) maxFloorPen = pen;
          c.kerbScrape = Math.max(c.kerbScrape, pen / 0.015);
          const fDragK = 0.22 * fFloor;
          scrapeDragSum += fDragK * 0.25;
          if (Math.abs(vLon) > 0.2) scrapeMzSum += -lyK * fDragK * 0.25 * Math.sign(vLon);
        }
      }
    }
    // Emergent surface dig-in: high-speed sideways slide onto soft deformable surfaces (gravel, dirt, grass)
    let digRollM = 0;
    const absVLat = Math.abs(vLat);
    const vSpeed = Math.hypot(vLon, vLat);
    if (!inverted && absVLat > 4.0 && absVLat / Math.max(1, vSpeed) > 0.35) {
      const digSign = -Math.sign(vLat);
      const leadStart = vLat > 0 ? 0 : 1;
      for (let i = leadStart; i < 4; i += 2) {
        if (c.cornerDmg?.[i]?.detached) continue;
        if (_zCorner[i] > spec.rideH + 0.05) continue;
        const wSurf = c.wheelSurf[i];
        const digK = wSurf === 'gravel' ? 1.35 : (wSurf === 'dirt' ? 0.95 : (wSurf === 'grass' ? 0.75 : 0));
        if (digK > 0) {
          const fLoad = Math.min(c.fz[i] > 0 ? c.fz[i] : _fStat[i], m * GRAV * 0.85);
          const fDig = digK * fLoad * Math.min(1.6, (absVLat - 4.0) / 8.0);
          digRollM += digSign * fDig * spec.hcg;
          sumFz += fDig * 0.22;
          digLatImpulse += digSign * (fDig * 0.25 / m) * hs;
        }
      }
    }
    // Inertial weight transfer moments: braking (axLon < 0) pitches nose DOWN (-pitch); left turn (ayLat > 0) rolls right (+roll)
    const pitchTransfer = spec.mass * axLon * spec.hcg;
    const rollTransfer = spec.mass * ayLat * spec.hcg;
    const az = (sumFz - FzNormal - Fdown) / spec.mass;
    const pitchAcc = (sumPitchM + pitchTransfer) / spec.Iy;
    const rollAcc = (sumRollM + rollTransfer + digRollM) / spec.Ix;
    const prevZ = c.z;
    let landed = false;
    let hardLand = false;
    c.vz = (c.vz || 0) + az * hs;
    c.z += c.vz * hs;
    if (inverted && c.z <= roofH) {
      const roofImpV = Math.max(0, -c.vz);
      c.z = roofH;
      if (roofImpV > 0.35) {
        c.rollImp = Math.max(c.rollImp || 0, roofImpV);
        c.vz = roofImpV > 0.8 ? roofImpV * 0.25 : 0;
      } else if (c.vz < 0) {
        c.vz = 0;
      }
      roofFricImpulse += 0.65 * GRAV * hs;
      c.rollRate *= Math.exp(-3.5 * hs);
      c.pitchRate *= Math.exp(-3.5 * hs);
      c.omega *= Math.exp(-2.5 * hs);
    } else {
      const landThreshold = avgGroundZ > 0 ? avgGroundZ + 0.015 : 0;
      if (prevZ > landThreshold && c.z <= avgGroundZ) {
        const impactV = Math.max(0, -c.vz);
        c.z = avgGroundZ;
        landed = true;
        if (impactV > 0.4) {
          hardLand = true;
          c.landImp = Math.max(c.landImp, impactV);
          if (impactV > 1.3) c.bottomImp = Math.max(c.bottomImp, impactV);
          c.omega += (vLat >= 0 ? 1 : -1) * Math.min(1.4, impactV * 0.22);
          c.vz = impactV > 1.8 ? impactV * 0.22 : c.vz * 0.5;
        }
      }
    }
    if (maxFloorPen > 0 && c.vz < 0) {
      c.z += maxFloorPen * 0.5;
      c.vz = Math.max(0, c.vz * -0.18);
    }
    c.pitchRate = (c.pitchRate + pitchAcc * hs) * Math.exp(-0.4 * hs);
    c.rollRate = (c.rollRate + rollAcc * hs) * Math.exp(-0.4 * hs);
    c.pitch += c.pitchRate * hs;
    c.roll += c.rollRate * hs;
    if (c.pitch > Math.PI) c.pitch -= Math.PI * 2;
    else if (c.pitch < -Math.PI) c.pitch += Math.PI * 2;
    if (c.roll > Math.PI) c.roll -= Math.PI * 2;
    else if (c.roll < -Math.PI) c.roll += Math.PI * 2;
    if (hardLand || (landed && sub === 3)) {
      const sinP2 = Math.sin(c.pitch), sinR2 = Math.sin(c.roll);
      for (let i = 0; i < 4; i++) {
        if (c.cornerDmg?.[i]?.detached) continue;
        const groundZ_i = wheelZ ? (wheelZ[i] || 0) : kerbOff;
        const zC = spec.rideH + c.z + _lx[i] * sinP2 + _ly[i] * sinR2 - groundZ_i;
        const fL = _fStat[i] + (spec.rideH - zC) * spec.kSusp;
        if (fL > c.fz[i]) c.fz[i] = fL;
      }
      if (hardLand) break;
    }
  }
  c._suspInit = true;
  c.isAirborne = c.z > avgGroundZ && c.landImp === 0 && (c.fz[0] <= 0 && c.fz[1] <= 0 && c.fz[2] <= 0 && c.fz[3] <= 0);
  if (digLatImpulse !== 0) {
    vx += -sinT * digLatImpulse;
    vy += cosT * digLatImpulse;
  }
  if (roofFricImpulse > 0) {
    const sp = Math.hypot(vx, vy);
    if (sp > 0.05) {
      const drop = Math.min(sp, roofFricImpulse);
      vx -= (vx / sp) * drop;
      vy -= (vy / sp) * drop;
    }
  }
  if (scrapeDragSum > 0 && Math.abs(vLon) > 0.2) {
    const dvScrape = -Math.sign(vLon) * Math.min(Math.abs(vLon) * 0.4, (scrapeDragSum / m) * h);
    vx += dvScrape * cosT;
    vy += dvScrape * sinT;
    c.omega += (scrapeMzSum / Iz) * h;
  }
  c.ayLat = ayLat;

  c.theta += c.omega * h;
  const cosT2 = Math.cos(c.theta);
  const sinT2 = Math.sin(c.theta);
  vLon = vx * cosT2 + vy * sinT2;
  vLat = -vx * sinT2 + vy * cosT2;
  const vNow = Math.hypot(vLon, vLat);

  // Gentle zero-speed damping ONLY below 0.8 m/s
  if (vNow < 0.8) {
    const damp = Math.exp(-8 * (1 - vNow / 0.8) * h);
    vLat *= damp;
    c.omega *= damp;
    if (brk > 0.01 && thr < 0.01 && Math.abs(vLon) < 0.5) {
      vLon *= Math.exp(-15.0 * h);
    }
  }

  // Reverse speed cap
  if (rev && vLon < -7.0) vLon = -7.0;

  // Optional pit/yellow speed limit
  if (env.speedLimit && vLon > env.speedLimit) {
    vLon = Math.max(env.speedLimit, vLon - 25.0 * h);
  }

  c.vx = vLon * cosT2 - vLat * sinT2;
  c.vy = vLon * sinT2 + vLat * cosT2;
  c.x += c.vx * h;
  c.y += c.vy * h;

  c.vLon = vLon;
  c.vLat = vLat;
  c.v = Math.hypot(vLon, vLat);
  c.axLon = axLon;
  c.alphaF = alphaF;
  c.alphaR = alphaR;
  c.beta = vNow > 0.5 ? Math.atan2(vLat, vLon) : 0;
  const fzFSum = _fzEff[0] + _fzEff[1];
  const fzRSum = _fzEff[2] + _fzEff[3];
  c.frontSat = fzFSum > 1 ? (_sat[0] * _fzEff[0] + _sat[1] * _fzEff[1]) / fzFSum : 0;
  c.rearSat = fzRSum > 1 ? (_sat[2] * _fzEff[2] + _sat[3] * _fzEff[3]) / fzRSum : 0;
  c.braking = braking;
}

// Reusable zero-allocation scratch buffers for OBB narrowphase
const _cAx = new Float64Array(4);
const _cAy = new Float64Array(4);
const _cBx = new Float64Array(4);
const _cBy = new Float64Array(4);
const _axX = new Float64Array(4);
const _axY = new Float64Array(4);

function fillOBBCorners(c, halfL, halfW, outX, outY) {
  const cos = Math.cos(c.theta);
  const sin = Math.sin(c.theta);
  const lx = cos * halfL, ly = sin * halfL;
  const wx = -sin * halfW, wy = cos * halfW;
  outX[0] = c.x + lx + wx; outY[0] = c.y + ly + wy;
  outX[1] = c.x + lx - wx; outY[1] = c.y + ly - wy;
  outX[2] = c.x - lx - wx; outY[2] = c.y - ly - wy;
  outX[3] = c.x - lx + wx; outY[3] = c.y - ly + wy;
  return cos;
}

function satOBB(ax, ay, aTheta, aHL, aHW, bx, by, bTheta, bHL, bHW) {
  const cosA = Math.cos(aTheta), sinA = Math.sin(aTheta);
  const cosB = Math.cos(bTheta), sinB = Math.sin(bTheta);
  _axX[0] = cosA;  _axY[0] = sinA;
  _axX[1] = -sinA; _axY[1] = cosA;
  _axX[2] = cosB;  _axY[2] = sinB;
  _axX[3] = -sinB; _axY[3] = cosB;

  const lxA = cosA * aHL, lyA = sinA * aHL, wxA = -sinA * aHW, wyA = cosA * aHW;
  _cAx[0] = ax + lxA + wxA; _cAy[0] = ay + lyA + wyA;
  _cAx[1] = ax + lxA - wxA; _cAy[1] = ay + lyA - wyA;
  _cAx[2] = ax - lxA - wxA; _cAy[2] = ay - lyA - wyA;
  _cAx[3] = ax - lxA + wxA; _cAy[3] = ay - lyA + wyA;

  const lxB = cosB * bHL, lyB = sinB * bHL, wxB = -sinB * bHW, wyB = cosB * bHW;
  _cBx[0] = bx + lxB + wxB; _cBy[0] = by + lyB + wyB;
  _cBx[1] = bx + lxB - wxB; _cBy[1] = by + lyB - wyB;
  _cBx[2] = bx - lxB - wxB; _cBy[2] = by - lyB - wyB;
  _cBx[3] = bx - lxB + wxB; _cBy[3] = by - lyB + wyB;

  let minPen = Infinity;
  let nx = 0, ny = 0;
  let bestAxis = 0;

  for (let k = 0; k < 4; k++) {
    const u = _axX[k], v = _axY[k];
    let minA = Infinity, maxA = -Infinity;
    let minB = Infinity, maxB = -Infinity;
    for (let i = 0; i < 4; i++) {
      const pA = _cAx[i] * u + _cAy[i] * v;
      if (pA < minA) minA = pA;
      if (pA > maxA) maxA = pA;
      const pB = _cBx[i] * u + _cBy[i] * v;
      if (pB < minB) minB = pB;
      if (pB > maxB) maxB = pB;
    }
    const pen = (maxA < maxB ? maxA : maxB) - (minA > minB ? minA : minB);
    if (pen <= 0) return null;
    if (pen < minPen) {
      minPen = pen;
      nx = u;
      ny = v;
      bestAxis = k;
    }
  }

  if ((bx - ax) * nx + (by - ay) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }

  // Reference face (on box owning bestAxis) and incident face (on other box)
  const refIsA = bestAxis < 2;
  const rnx = refIsA ? nx : -nx;
  const rny = refIsA ? ny : -ny;
  const rtx = -rny, rty = rnx;
  const refExtent = bestAxis === 0 ? aHL : bestAxis === 1 ? aHW : bestAxis === 2 ? bHL : bHW;
  const refSide = bestAxis === 0 ? aHW : bestAxis === 1 ? aHL : bestAxis === 2 ? bHW : bHL;
  const rcx = refIsA ? ax : bx;
  const rcy = refIsA ? ay : by;
  const rfx = rcx + rnx * refExtent;
  const rfy = rcy + rny * refExtent;

  const incX = refIsA ? _cBx : _cAx;
  const incY = refIsA ? _cBy : _cAy;
  const iCos = refIsA ? cosB : cosA;
  const iSin = refIsA ? sinB : sinA;
  // Find incident edge whose outward normal is most opposite to (rnx, rny)
  const dot0 = iCos * rnx + iSin * rny;
  const dot1 = -iSin * rnx + iCos * rny;
  let i0, i1;
  if (Math.abs(dot0) >= Math.abs(dot1)) {
    if (dot0 < 0) { i0 = 0; i1 = 1; } else { i0 = 2; i1 = 3; }
  } else {
    if (dot1 < 0) { i0 = 3; i1 = 0; } else { i0 = 1; i1 = 2; }
  }

  let x1 = incX[i0], y1 = incY[i0];
  let x2 = incX[i1], y2 = incY[i1];
  // Clip segment (x1,y1)-(x2,y2) against side planes ±refSide along (rtx, rty)
  const refC = rfx * rtx + rfy * rty;
  const minS = refC - refSide;
  const maxS = refC + refSide;
  let s1 = x1 * rtx + y1 * rty;
  let s2 = x2 * rtx + y2 * rty;
  if (s1 < minS && s2 >= minS) {
    const t = (minS - s1) / (s2 - s1);
    x1 += (x2 - x1) * t; y1 += (y2 - y1) * t; s1 = minS;
  } else if (s2 < minS && s1 >= minS) {
    const t = (minS - s2) / (s1 - s2);
    x2 += (x1 - x2) * t; y2 += (y1 - y2) * t; s2 = minS;
  }
  if (s1 > maxS && s2 <= maxS) {
    const t = (maxS - s1) / (s2 - s1);
    x1 += (x2 - x1) * t; y1 += (y2 - y1) * t;
  } else if (s2 > maxS && s1 <= maxS) {
    const t = (maxS - s2) / (s1 - s2);
    x2 += (x1 - x2) * t; y2 += (y1 - y2) * t;
  }

  const points = [];
  const p1 = (rfx - x1) * rnx + (rfy - y1) * rny;
  if (p1 >= -1e-4) points.push({ x: x1, y: y1, pen: Math.max(0, p1), jnAcc: 0, jtAcc: 0 });
  const p2 = (rfx - x2) * rnx + (rfy - y2) * rny;
  if (p2 >= -1e-4 && (points.length === 0 || Math.hypot(x2 - x1, y2 - y1) > 1e-4)) {
    points.push({ x: x2, y: y2, pen: Math.max(0, p2), jnAcc: 0, jtAcc: 0 });
  }
  if (points.length === 0) {
    let bestP = Infinity, bxP = (ax + bx) * 0.5, byP = (ay + by) * 0.5;
    for (let i = 0; i < 4; i++) {
      const proj = (_cBx[i] - ax) * nx + (_cBy[i] - ay) * ny;
      if (proj < bestP) { bestP = proj; bxP = _cBx[i]; byP = _cBy[i]; }
    }
    points.push({ x: bxP, y: byP, pen: minPen, jnAcc: 0, jtAcc: 0 });
  }

  let px = 0, py = 0;
  for (let i = 0; i < points.length; i++) { px += points[i].x; py += points[i].y; }
  px /= points.length;
  py /= points.length;

  return { pen: minPen, nx, ny, px, py, points };
}

function applyOBBImpulse(a, b, col, massA, IzA, massB, IzB, e = 0.18, mu = 0.35) {
  const { pen, nx, ny, px, py } = col;
  const invMassA = 1 / massA;
  const invMassB = 1 / massB;
  const invMassSum = invMassA + invMassB;
  const slop = 0.005;
  const corr = Math.max(0, pen - slop) * 0.8 / invMassSum;
  a.x -= nx * corr * invMassA;
  a.y -= ny * corr * invMassA;
  b.x += nx * corr * invMassB;
  b.y += ny * corr * invMassB;

  const rAx = px - a.x, rAy = py - a.y;
  const rBx = px - b.x, rBy = py - b.y;
  const vAx = a.vx - a.omega * rAy;
  const vAy = a.vy + a.omega * rAx;
  const vBx = b.vx - b.omega * rBy;
  const vBy = b.vy + b.omega * rBx;

  const rvx = vBx - vAx;
  const rvy = vBy - vAy;
  const relVn = rvx * nx + rvy * ny;

  if (relVn > 0) {
    return { hit: true, pen, nx, ny, px, py, relVn, jn: 0, jt: 0, impNorm: 0 };
  }

  const rACrossN = rAx * ny - rAy * nx;
  const rBCrossN = rBx * ny - rBy * nx;
  const denomN = invMassSum + (rACrossN * rACrossN) / IzA + (rBCrossN * rBCrossN) / IzB;
  const jn = -(1 + e) * relVn / denomN;

  const tx = -ny, ty = nx;
  const relVt = rvx * tx + rvy * ty;
  const rACrossT = rAx * ty - rAy * tx;
  const rBCrossT = rBx * ty - rBy * tx;
  const denomT = invMassSum + (rACrossT * rACrossT) / IzA + (rBCrossT * rBCrossT) / IzB;
  const jt = clamp(-relVt / denomT, -mu * jn, mu * jn);

  const jx = jn * nx + jt * tx;
  const jy = jn * ny + jt * ty;

  a.vx -= jx * invMassA;
  a.vy -= jy * invMassA;
  a.omega -= (rAx * jy - rAy * jx) / IzA;

  b.vx += jx * invMassB;
  b.vy += jy * invMassB;
  b.omega += (rBx * jy - rBy * jx) / IzB;

  return { hit: true, pen, nx, ny, px, py, relVn, jn, jt, impNorm: Math.hypot(jx, jy) };
}

export function collectCarContacts(a, b, halfL, halfW, massA, IzA, massB, IzB, opts = {}) {
  if (Math.abs((a.z || 0) - (b.z || 0)) > 0.9) return null;
  const yawResist = Math.max(1, opts.yawResist || 1);
  const shapes = CAR_SHAPES[opts.carKind] || (opts.openWheel ? CAR_SHAPES.gp : CAR_SHAPES.gt);
  const cosA = Math.cos(a.theta), sinA = Math.sin(a.theta);
  const cosB = Math.cos(b.theta), sinB = Math.sin(b.theta);
  const skipPart = (car, s) => {
    if (s.kind === 'wheel' && s.ci !== undefined && car.cornerDmg?.[s.ci]?.detached) return true;
    if (s.kind === 'wing' && s.front && (car.frontAeroLoss || 0) > 0.35) return true;
    if (s.kind === 'wing' && !s.front && (car.rearAeroLoss || 0) > 0.35) return true;
    return false;
  };

  const hits = [];
  for (let i = 0; i < shapes.length; i++) {
    const sa = shapes[i];
    if (skipPart(a, sa)) continue;
    const sax = a.x + cosA * (sa.lx * halfL) - sinA * (sa.ly * halfW);
    const say = a.y + sinA * (sa.lx * halfL) + cosA * (sa.ly * halfW);
    const aWheel = sa.kind === 'wheel';
    for (let j = 0; j < shapes.length; j++) {
      const sb = shapes[j];
      if (skipPart(b, sb)) continue;
      const sbx = b.x + cosB * (sb.lx * halfL) - sinB * (sb.ly * halfW);
      const sby = b.y + sinB * (sb.lx * halfL) + cosB * (sb.ly * halfW);
      const col = satOBB(sax, say, a.theta, sa.hl * halfL, sa.hw * halfW, sbx, sby, b.theta, sb.hl * halfL, sb.hw * halfW);
      if (!col) continue;
      const bWheel = sb.kind === 'wheel';
      let contactKind, mu, prio, wa = null, wb = null;
      if (opts.openWheel && aWheel && bWheel) {
        const isFrontRear = (sa.front && !sb.front) || (!sa.front && sb.front);
        contactKind = isFrontRear ? 'wheelCandidate' : 'wheelRub';
        mu = isFrontRear ? 0.55 : 1.15;
        prio = isFrontRear ? 3 : 2;
        wa = sa;
        wb = sb;
      } else if (opts.openWheel && (aWheel || bWheel)) {
        contactKind = 'chassis';
        mu = 0.65;
        prio = 1;
      } else {
        contactKind = 'chassis';
        mu = 0.35;
        prio = 0;
      }
      hits.push({ col, contactKind, mu, e: 0.18, prio, wa, wb });
    }
  }
  if (hits.length === 0) return null;

  let best = hits[0];
  for (let k = 1; k < hits.length; k++) {
    const h = hits[k];
    if (h.prio > best.prio || (h.prio === best.prio && h.col.pen > best.col.pen)) best = h;
  }

  const points = [];
  for (let k = 0; k < best.col.points.length && points.length < 3; k++) {
    const p = best.col.points[k];
    points.push({
      x: p.x, y: p.y, pen: best.col.pen, nx: best.col.nx, ny: best.col.ny,
      mu: best.mu, e: best.e, prio: best.prio, jnAcc: 0, jtAcc: 0,
    });
  }

  if (hits.length > 1 && points.length < 3) {
    const others = [];
    for (let k = 0; k < hits.length; k++) {
      const h = hits[k];
      if (h === best) continue;
      // Skip sub-shape normals pointing opposite to the primary manifold normal
      if (h.col.nx * best.col.nx + h.col.ny * best.col.ny < -0.1) continue;
      for (let m = 0; m < h.col.points.length; m++) {
        const p = h.col.points[m];
        others.push({
          x: p.x, y: p.y, pen: h.col.pen, nx: h.col.nx, ny: h.col.ny,
          mu: h.mu, e: h.e, prio: h.prio, jnAcc: 0, jtAcc: 0,
        });
      }
    }
    others.sort((u, v) => v.pen - u.pen || v.prio - u.prio);
    for (let k = 0; k < others.length && points.length < 3; k++) {
      const cand = others[k];
      let distinct = true;
      for (let m = 0; m < points.length; m++) {
        const q = points[m];
        if (Math.hypot(cand.x - q.x, cand.y - q.y) <= 0.15 && (cand.nx * q.nx + cand.ny * q.ny) >= 0.92) {
          distinct = false;
          break;
        }
      }
      if (distinct) points.push(cand);
    }
  }

  return {
    a, b, massA, IzA, massB, IzB,
    nx: best.col.nx, ny: best.col.ny, pen: best.col.pen, px: best.col.px, py: best.col.py, points,
    e: best.e, mu: best.mu, contactKind: best.contactKind, wa: best.wa, wb: best.wb, yawResist,
  };
}

export function solveContactConstraints(contacts, iterations = 6) {
  const results = [];
  if (!contacts || contacts.length === 0) return results;

  const posConstraints = new Array(contacts.length);
  for (let k = 0; k < contacts.length; k++) {
    const c = contacts[k];
    c.dx0 = c.b.x - c.a.x;
    c.dy0 = c.b.y - c.a.y;
    const rAx = c.px - c.a.x, rAy = c.py - c.a.y;
    const rBx = c.px - c.b.x, rBy = c.py - c.b.y;
    const vAx = c.a.vx - c.a.omega * rAy, vAy = c.a.vy + c.a.omega * rAx;
    const vBx = c.b.vx - c.b.omega * rBy, vBy = c.b.vy + c.b.omega * rBx;
    c.relVn0 = (vBx - vAx) * c.nx + (vBy - vAy) * c.ny;
    const pNorms = [{ nx: c.nx, ny: c.ny, pen: c.pen }];
    for (let i = 0; i < c.points.length; i++) {
      const pt = c.points[i];
      pt.jnAcc = 0;
      pt.jtAcc = 0;
      if (pt.nx !== undefined && pt.ny !== undefined) {
        let matched = false;
        for (let m = 0; m < pNorms.length; m++) {
          if (pNorms[m].nx * pt.nx + pNorms[m].ny * pt.ny >= 0.92) {
            if (pt.pen > pNorms[m].pen) pNorms[m].pen = pt.pen;
            matched = true;
            break;
          }
        }
        if (!matched) pNorms.push({ nx: pt.nx, ny: pt.ny, pen: pt.pen });
      }
    }
    posConstraints[k] = pNorms;
  }

  // Pass 1: velocity impulses only (positions held fixed)
  for (let iter = 0; iter < iterations; iter++) {
    for (let k = 0; k < contacts.length; k++) {
      const c = contacts[k];
      const { a, b, massA, IzA, massB, IzB, points } = c;
      const invMassA = 1 / massA, invMassB = 1 / massB, invMassSum = invMassA + invMassB;
      const yawScale = (c.contactKind === 'chassis' && c.yawResist > 1) ? c.yawResist : 1;
      const invIzA = 1 / (IzA * yawScale);
      const invIzB = 1 / (IzB * yawScale);
      for (let i = 0; i < points.length; i++) {
        const pt = points[i];
        const nx = pt.nx ?? c.nx;
        const ny = pt.ny ?? c.ny;
        const mu = pt.mu ?? c.mu;
        const e = pt.e ?? c.e;
        const tx = -ny, ty = nx;
        const rAx = pt.x - a.x, rAy = pt.y - a.y;
        const rBx = pt.x - b.x, rBy = pt.y - b.y;
        const rvx = (b.vx - b.omega * rBy) - (a.vx - a.omega * rAy);
        const rvy = (b.vy + b.omega * rBx) - (a.vy + a.omega * rAx);
        const vn = rvx * nx + rvy * ny;
        const rACrossN = rAx * ny - rAy * nx;
        const rBCrossN = rBx * ny - rBy * nx;
        const denomN = invMassSum + rACrossN * rACrossN * invIzA + rBCrossN * rBCrossN * invIzB;
        const rest = (iter === 0 && vn < -1.0) ? -e * vn : 0;
        let dJn = (-vn + rest) / denomN;
        const oldJn = pt.jnAcc;
        pt.jnAcc = Math.max(0, oldJn + dJn);
        dJn = pt.jnAcc - oldJn;

        const jnx = dJn * nx, jny = dJn * ny;
        a.vx -= jnx * invMassA; a.vy -= jny * invMassA; a.omega -= (rAx * jny - rAy * jnx) * invIzA;
        b.vx += jnx * invMassB; b.vy += jny * invMassB; b.omega += (rBx * jny - rBy * jnx) * invIzB;

        const rvx2 = (b.vx - b.omega * rBy) - (a.vx - a.omega * rAy);
        const rvy2 = (b.vy + b.omega * rBx) - (a.vy + a.omega * rAx);
        const vt = rvx2 * tx + rvy2 * ty;
        const rACrossT = rAx * ty - rAy * tx;
        const rBCrossT = rBx * ty - rBy * tx;
        const denomT = invMassSum + rACrossT * rACrossT * invIzA + rBCrossT * rBCrossT * invIzB;
        let dJt = -vt / denomT;
        const maxT = mu * pt.jnAcc;
        const oldJt = pt.jtAcc;
        pt.jtAcc = clamp(oldJt + dJt, -maxT, maxT);
        dJt = pt.jtAcc - oldJt;

        const jtx = dJt * tx, jty = dJt * ty;
        a.vx -= jtx * invMassA; a.vy -= jty * invMassA; a.omega -= (rAx * jty - rAy * jtx) * invIzA;
        b.vx += jtx * invMassB; b.vy += jty * invMassB; b.omega += (rBx * jty - rBy * jtx) * invIzB;
      }
    }
  }

  // Pass 2: position correction across all contacts and distinct sub-shape normals
  for (let iter = 0; iter < 4; iter++) {
    for (let k = 0; k < contacts.length; k++) {
      const c = contacts[k];
      const { a, b, massA, massB, dx0, dy0 } = c;
      const invMassA = 1 / massA, invMassB = 1 / massB, invMassSum = invMassA + invMassB;
      const pNorms = posConstraints[k];
      for (let m = 0; m < pNorms.length; m++) {
        const pn = pNorms[m];
        const curPen = pn.pen - (((b.x - a.x) - dx0) * pn.nx + ((b.y - a.y) - dy0) * pn.ny);
        if (curPen <= 0.005) continue;
        const corr = (curPen - 0.005) * 0.65 / invMassSum;
        a.x -= pn.nx * corr * invMassA; a.y -= pn.ny * corr * invMassA;
        b.x += pn.nx * corr * invMassB; b.y += pn.ny * corr * invMassB;
      }
    }
  }

  for (let k = 0; k < contacts.length; k++) {
    const c = contacts[k];
    const { a, b, pen, nx, ny, px, py, relVn0, points, wa, wb } = c;
    let totalJn = 0, totalJt = 0;
    for (let i = 0; i < points.length; i++) {
      totalJn += points[i].jnAcc;
      totalJt += points[i].jtAcc;
    }
    let contactKind = c.contactKind;
    let leading = null, trailing = null, launched = null, closingV = 0;

    if (contactKind === 'wheelCandidate') {
      leading = wb.front ? a : b;
      trailing = wb.front ? b : a;
      const cosL = Math.cos(leading.theta), sinL = Math.sin(leading.theta);
      const lonClosing = (trailing.vx - leading.vx) * cosL + (trailing.vy - leading.vy) * sinL;
      closingV = Math.max(-relVn0, lonClosing);
      if (closingV > 0.35) {
        contactKind = 'wheelInterlock';
        const leadSign = (wb.front ? wa.right : wb.right) ? 1 : -1;
        if (a.interlockT <= 0 && b.interlockT <= 0) {
          leading.omega += leadSign * Math.min(2.2, 0.6 + closingV * 0.25);
          trailing.omega -= leadSign * Math.min(1.8, 0.4 + closingV * 0.20);
        }
        a.interlockT = 0.065;
        b.interlockT = 0.065;
        if ((trailing.z || 0) < 0.25 && closingV > 0.6) {
          const climbDv = clamp(closingV * Math.min(1, pen / 0.12) * 0.16, 0, 1.35);
          trailing.vz = clamp((trailing.vz || 0) + climbDv, -4, 5.2);
          trailing.z = Math.max(trailing.z || 0, climbDv > 0.25 ? 0.025 : 0.005);
          if (climbDv > 0.25) trailing.isAirborne = true;
          trailing.pitchRate = (trailing.pitchRate || 0) + clamp(climbDv * 0.55, 0, 1.4);
          trailing.rollRate = (trailing.rollRate || 0) + leadSign * clamp(climbDv * 0.4, 0, 1.1);
          launched = trailing;
        }
      } else {
        contactKind = 'wheelRub';
      }
    }
    if (contactKind === 'wheelRub' && totalJn > 0) {
      const rubSign = wa.right ? 1 : -1;
      const avgMass = 0.5 * (c.massA + c.massB);
      const rubKick = clamp(totalJn / (avgMass * 12), 0, 0.30);
      a.omega += rubSign * rubKick;
      b.omega -= rubSign * rubKick;
    }

    results.push({
      hit: true, a, b, pen, nx, ny, px, py,
      relVn: relVn0, jn: totalJn, jt: totalJt, impNorm: Math.hypot(totalJn, totalJt),
      contactKind, leading, trailing, launched, closingV,
    });
  }
  return results;
}

export function resolveCarCarCollision(a, b, halfL, halfW, massA, IzA, massB, IzB, opts = {}) {
  const c = collectCarContacts(a, b, halfL, halfW, massA, IzA, massB, IzB, opts);
  if (!c) {
    return { hit: false, pen: 0, nx: 0, ny: 0, px: 0, py: 0, relVn: 0, jn: 0, jt: 0, impNorm: 0, contactKind: 'chassis', launched: null };
  }
  return solveContactConstraints([c], 6)[0];
}

export function resolveCarWallCollision(c, halfL, halfW, mass, Iz, G, wallDist, pitActive) {
  const N = G.N;
  const s = ((c.s || 0) % G.L + G.L) % G.L;
  const u = s / G.ds;
  const i = Math.floor(u) % N;
  const j = (i + 1) % N;
  const f = u - Math.floor(u);
  const cx = G.cx[i] + (G.cx[j] - G.cx[i]) * f;
  const cy = G.cy[i] + (G.cy[j] - G.cy[i]) * f;
  const nxRaw = G.nx[i] + (G.nx[j] - G.nx[i]) * f;
  const nyRaw = G.ny[i] + (G.ny[j] - G.ny[i]) * f;
  const nLen = Math.hypot(nxRaw, nyRaw) || 1;
  const nx = nxRaw / nLen, ny = nyRaw / nLen;
  const pitSide = G.pitSide || 1;
  const basePos = G.wallPos ? G.wallPos[i] + (G.wallPos[j] - G.wallPos[i]) * f : wallDist;
  const baseNeg = G.wallNeg ? G.wallNeg[i] + (G.wallNeg[j] - G.wallNeg[i]) * f : wallDist;

  fillOBBCorners(c, halfL, halfW, _cAx, _cAy);
  let maxPen = 0;
  let hitX = 0, hitY = 0;
  let hitWnx = 0, hitWny = 0;
  let hitPitWall = false;

  let limitPos = basePos;
  let limitNeg = baseNeg;
  let checkPitWall = false;
  let onPitSide = false;
  let wallAbs = 0;
  let sRel = 0;
  const pitWallHalfT = 0.35;
  const trackTx = ny, trackTy = -nx;

  const hasFullPit = !!(
    G.pit &&
    G.hw !== undefined &&
    G.pit.entryStartS !== undefined &&
    G.pit.limitStartS !== undefined &&
    G.pit.limitEndS !== undefined &&
    G.pit.exitEndS !== undefined
  );

  if (hasFullPit) {
    sRel = ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
    wallAbs = G.hw + (Math.abs(G.pit.laneD) - G.pit.halfW - G.hw) * 0.5;
    const pitOuter = Math.abs(G.pit.laneD) + G.pit.halfW + 0.8;
    const dCg = (c.x - cx) * nx + (c.y - cy) * ny;
    onPitSide = (dCg * pitSide) >= wallAbs;

    const inChute = (sRel >= G.pit.entryStartS && sRel < G.pit.limitStartS) ||
                    (sRel > G.pit.limitEndS && sRel <= G.pit.exitEndS);
    const inWallSpan = sRel >= G.pit.limitStartS - halfL && sRel <= G.pit.limitEndS + halfL;

    if (inChute) {
      if (pitSide > 0) limitPos = Math.max(basePos, pitOuter);
      else limitNeg = Math.max(baseNeg, pitOuter);
    } else if (sRel >= G.pit.limitStartS && sRel <= G.pit.limitEndS) {
      if (onPitSide || pitActive) {
        if (pitSide > 0) limitPos = Math.max(basePos, pitOuter);
        else limitNeg = Math.max(baseNeg, pitOuter);
      } else {
        if (pitSide > 0) limitPos = Infinity;
        else limitNeg = Infinity;
      }
    }
    if (inWallSpan) checkPitWall = true;
  } else {
    const pitOuter = G.pit ? Math.abs(G.pit.laneD) + G.pit.halfW + 1.5 : wallDist + 16;
    if (pitActive && pitSide > 0) limitPos = Math.max(basePos, pitOuter);
    if (pitActive && pitSide < 0) limitNeg = Math.max(baseNeg, pitOuter);
  }

  for (let k = 0; k < 4; k++) {
    const px = _cAx[k], py = _cAy[k];
    const d = (px - cx) * nx + (py - cy) * ny;
    if (d > limitPos) {
      const pen = d - limitPos;
      if (pen > maxPen) {
        maxPen = pen;
        hitX = px; hitY = py;
        hitWnx = -nx; hitWny = -ny;
        hitPitWall = false;
      }
    } else if (d < -limitNeg) {
      const pen = -limitNeg - d;
      if (pen > maxPen) {
        maxPen = pen;
        hitX = px; hitY = py;
        hitWnx = nx; hitWny = ny;
        hitPitWall = false;
      }
    }
    if (checkPitWall) {
      const sCorner = sRel + (px - cx) * trackTx + (py - cy) * trackTy;
      if (sCorner >= G.pit.limitStartS && sCorner <= G.pit.limitEndS) {
        let pen = !onPitSide
          ? d * pitSide - (wallAbs - pitWallHalfT)
          : (wallAbs + pitWallHalfT) - d * pitSide;
        let wnx = (!onPitSide ? -pitSide : pitSide) * nx;
        let wny = (!onPitSide ? -pitSide : pitSide) * ny;
        if (sRel < G.pit.limitStartS && sCorner - G.pit.limitStartS < pen) {
          pen = sCorner - G.pit.limitStartS;
          wnx = -trackTx; wny = -trackTy;
        } else if (sRel > G.pit.limitEndS && G.pit.limitEndS - sCorner < pen) {
          pen = G.pit.limitEndS - sCorner;
          wnx = trackTx; wny = trackTy;
        }
        if (pen > maxPen) {
          maxPen = pen;
          hitX = px; hitY = py;
          hitWnx = wnx; hitWny = wny;
          hitPitWall = true;
        }
      }
    }
  }

  if (maxPen <= 0) {
    return { hit: false, imp: 0, jn: 0, px: 0, py: 0, pen: 0 };
  }

  const wnx = hitWnx;
  const wny = hitWny;

  c.x += wnx * maxPen;
  c.y += wny * maxPen;

  const rx = hitX - c.x;
  const ry = hitY - c.y;
  const vxP = c.vx - c.omega * ry;
  const vyP = c.vy + c.omega * rx;
  const vn = vxP * wnx + vyP * wny;

  if (vn >= 0) {
    return { hit: true, imp: 0, jn: 0, px: hitX, py: hitY, pen: maxPen };
  }

  const BARRIER = {
    tire:  { e: 0.05, mu: 0.68 },
    armco: { e: 0.10, mu: 0.52 },
    safer: { e: 0.12, mu: 0.45 },
    concrete: { e: 0.10, mu: 0.50 },
  };
  const bKind = hitPitWall ? 'concrete' : (G.kind === 'street' ? 'armco' : G.kind === 'oval' ? 'safer' : 'tire');
  const { e, mu: muWall } = BARRIER[bKind];
  const rCrossN = rx * wny - ry * wnx;
  const denomN = 1 / mass + (rCrossN * rCrossN) / Iz;
  const jn = -(1 + e) * vn / denomN;

  const tx = -wny, ty = wnx;
  const vt = vxP * tx + vyP * ty;
  const rCrossT = rx * ty - ry * tx;
  const denomT = 1 / mass + (rCrossT * rCrossT) / Iz;
  const jt = clamp(-vt / denomT, -muWall * jn, muWall * jn);

  const jx = jn * wnx + jt * tx;
  const jy = jn * wny + jt * ty;

  const vnCgPre = c.vx * wnx + c.vy * wny;
  c.vx += jx / mass;
  c.vy += jy / mass;
  c.omega += (rx * jy - ry * jx) / Iz;

  // Barrier energy absorption: cap normal CG rebound and scrub tangential speed
  if (vnCgPre < -2.5) {
    const vnCgPost = c.vx * wnx + c.vy * wny;
    const targetVn = e * Math.abs(vnCgPre);
    const dv = targetVn - vnCgPost;
    c.vx += dv * wnx;
    c.vy += dv * wny;
    const vtCg = c.vx * tx + c.vy * ty;
    const scrub = Math.min(Math.abs(vtCg) * 0.5, muWall * Math.abs(vnCgPre) * 0.65);
    c.vx -= Math.sign(vtCg) * scrub * tx;
    c.vy -= Math.sign(vtCg) * scrub * ty;
  }

  const imp = Math.hypot(jx, jy);
  return {
    hit: true,
    imp,
    jn: imp,
    px: hitX,
    py: hitY,
    pen: maxPen,
  };
}
