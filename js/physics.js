// 2D Rigid-Body + Pacejka Tire Physics
import { clamp } from './data.js';
import { createDrivetrain, stepDrivetrain, wheelForce } from './drivetrain.js';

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
  formula: { openWheel: true,  Ix: 180, Iy: 520,  trackW: 1.45, rideH: 0.045, kSusp: 95000,  cSusp: 5400, kArb: 40000, bumpGap: 0.018, bumpK: 320000, mass: 570,  Iz: 580,  wb: 2.75, wf: 0.44, hcg: 0.30, maxSteer: 0.42, mu0: 1.65, loadSens: 0.045, B: 11.5, C: 1.48, E: -0.35, rearGripBias: 1.08, brakeBias: 0.63, driveBias: 0,    maxDriveG: 1.25, maxBrakeG: 2.40, CdA: 0.95, ClA: 1.85, aeroBal: 0.43, Crr: 0.015, relaxLen: 0.21 },
  f2:      { openWheel: true,  Ix: 225, Iy: 720,  trackW: 1.55, rideH: 0.042, kSusp: 108000, cSusp: 6000, kArb: 42500, bumpGap: 0.017, bumpK: 370000, mass: 720,  Iz: 850,  wb: 2.95, wf: 0.45, hcg: 0.29, maxSteer: 0.45, mu0: 1.72, loadSens: 0.042, B: 12.0, C: 1.49, E: -0.35, rearGripBias: 1.09, brakeBias: 0.625, driveBias: 0,   maxDriveG: 1.40, maxBrakeG: 3.45, CdA: 1.06, ClA: 2.45, aeroBal: 0.42, Crr: 0.015, relaxLen: 0.24 },
  gp:      { openWheel: true,  Ix: 280, Iy: 950,  trackW: 1.65, rideH: 0.040, kSusp: 120000, cSusp: 6500, kArb: 45000, bumpGap: 0.016, bumpK: 420000, mass: 800,  Iz: 1150, wb: 3.60, wf: 0.46, hcg: 0.28, maxSteer: 0.40, mu0: 1.85, loadSens: 0.040, B: 12.5, C: 1.50, E: -0.35, rearGripBias: 1.10, brakeBias: 0.62, driveBias: 0,    maxDriveG: 1.55, maxBrakeG: 4.80, CdA: 1.18, ClA: 3.80, aeroBal: 0.41, Crr: 0.015, relaxLen: 0.28 },
  indy:    { openWheel: true,  Ix: 250, Iy: 820,  trackW: 1.60, rideH: 0.045, kSusp: 110000, cSusp: 6000, kArb: 40000, bumpGap: 0.018, bumpK: 380000, mass: 780,  Iz: 960,  wb: 3.09, wf: 0.44, hcg: 0.30, maxSteer: 0.40, mu0: 1.75, loadSens: 0.045, B: 11.5, C: 1.48, E: -0.35, rearGripBias: 1.08, brakeBias: 0.62, driveBias: 0,    maxDriveG: 1.45, maxBrakeG: 3.60, CdA: 0.82, ClA: 2.50, aeroBal: 0.42, Crr: 0.015, relaxLen: 0.28 },
  stock:   { openWheel: false, Ix: 650, Iy: 1950, trackW: 1.56, rideH: 0.110, kSusp: 38000,  cSusp: 3800, kArb: 14000, bumpGap: 0.055, bumpK: 120000, mass: 1500, Iz: 2150, wb: 2.79, wf: 0.52, hcg: 0.48, maxSteer: 0.45, mu0: 1.35, loadSens: 0.09, B: 8.5,  C: 1.45, E: -0.20, rearGripBias: 0.99, brakeBias: 0.75, driveBias: 0,    maxDriveG: 0.95, maxBrakeG: 1.60, CdA: 1.05, ClA: 0.85, aeroBal: 0.46, Crr: 0.016, relaxLen: 0.32 },
  truck:   { openWheel: false, Ix: 750, Iy: 2150, trackW: 1.62, rideH: 0.130, kSusp: 36000,  cSusp: 3800, kArb: 12000, bumpGap: 0.065, bumpK: 110000, mass: 1550, Iz: 2350, wb: 2.84, wf: 0.54, hcg: 0.54, maxSteer: 0.45, mu0: 1.30, loadSens: 0.09, B: 8.0,  C: 1.42, E: -0.25, rearGripBias: 0.99, brakeBias: 0.76, driveBias: 0,    maxDriveG: 0.90, maxBrakeG: 1.50, CdA: 1.25, ClA: 0.70, aeroBal: 0.47, Crr: 0.017, relaxLen: 0.34 },
  gt:      { openWheel: false, Ix: 480, Iy: 1550, trackW: 1.58, rideH: 0.070, kSusp: 65000,  cSusp: 4800, kArb: 24000, bumpGap: 0.030, bumpK: 220000, mass: 1320, Iz: 1800, wb: 2.70, wf: 0.48, hcg: 0.42, maxSteer: 0.44, mu0: 1.55, loadSens: 0.08, B: 9.5,  C: 1.45, E: -0.20, rearGripBias: 1.02, brakeBias: 0.70, driveBias: 0,    maxDriveG: 1.15, maxBrakeG: 2.20, CdA: 1.00, ClA: 1.45, aeroBal: 0.45, Crr: 0.015, relaxLen: 0.28 },
  proto:   { openWheel: false, Ix: 340, Iy: 1080, trackW: 1.62, rideH: 0.055, kSusp: 90000,  cSusp: 5500, kArb: 34000, bumpGap: 0.022, bumpK: 300000, mass: 930,  Iz: 1220, wb: 2.95, wf: 0.46, hcg: 0.34, maxSteer: 0.42, mu0: 1.72, loadSens: 0.045, B: 11.5, C: 1.48, E: -0.35, rearGripBias: 1.08, brakeBias: 0.63, driveBias: 0,    maxDriveG: 1.40, maxBrakeG: 3.30, CdA: 0.86, ClA: 2.40, aeroBal: 0.42, Crr: 0.015, relaxLen: 0.26 },
  hyper:   { openWheel: false, Ix: 380, Iy: 1250, trackW: 1.64, rideH: 0.060, kSusp: 88000,  cSusp: 5400, kArb: 32000, bumpGap: 0.024, bumpK: 290000, mass: 1060, Iz: 1450, wb: 3.15, wf: 0.46, hcg: 0.34, maxSteer: 0.42, mu0: 1.75, loadSens: 0.045, B: 11.5, C: 1.48, E: -0.35, rearGripBias: 1.08, brakeBias: 0.62, driveBias: 0.20, maxDriveG: 1.45, maxBrakeG: 3.40, CdA: 0.86, ClA: 2.60, aeroBal: 0.42, Crr: 0.015, relaxLen: 0.26 },
};

export function buildSpec(tier) {
  const base = VEH[tier.spec || tier.car] || VEH.gt;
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
  const rWheel = base.openWheel ? 0.34 : (tier.car === 'kart' ? 0.14 : 0.33);
  const Iwheel = base.openWheel ? 1.15 : (tier.car === 'kart' ? 0.18 : 1.45);
  return { ...base, tierId: tier.id, openWheel: !!base.openWheel, lr, lf, vmax, FdownMax, P0, alphaPeak, rWheel, Iwheel };
}

export function buildTruckSpec() {
  const spec = buildSpec({ car: 'truck', vmax: 95 });
  // Heavy AWD diesel recovery truck: low CG, all-terrain off-road grip, strong low-end torque, steady handling
  return {
    ...spec,
    mass: 2650, Iz: 4400, Ix: 1450, Iy: 3400,
    trackW: 1.80, hcg: 0.38, kArb: 28000, cSusp: 5200,
    driveBias: 0.45, maxDriveG: 0.68, maxBrakeG: 1.15, mu0: 1.38,
    offRoadMuFloor: 0.78, offRoadCrrCap: 0.06,
  };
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
const _det = new Uint8Array(4);
const _col = new Uint8Array(4);
const _sag = new Float64Array(4);

function axleShare(a, b) {
  const s = _fzEff[a] + _fzEff[b];
  if (s <= 1) return 0.5;
  if (_fzEff[a] <= 0) return 0;
  if (_fzEff[b] <= 0) return 1;
  return 0.08 * 0.5 + 0.92 * (_fzEff[a] / s);
}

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
  if (c.dragPen === undefined) c.dragPen = 0;
  if (c.massDelta === undefined) c.massDelta = 0;
  if (c.slotDmg === undefined) c.slotDmg = {};
  if (!c.cornerScrape) c.cornerScrape = [0, 0, 0, 0];
  c.cornerScrape[0] = c.cornerScrape[1] = c.cornerScrape[2] = c.cornerScrape[3] = 0;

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

  const m = Math.max(spec.mass * 0.75, spec.mass + (c.massDelta || 0));
  const Iz = spec.Iz * (m / spec.mass);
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
  const dragScale = (env.dragScale ?? 1) * (1 + clamp(c.dragPen || 0, 0, 0.5));
  const downforceScale = env.downforceScale ?? 1;
  const powerScale = env.powerScale ?? env.driveScale ?? 1;
  const q = 0.5 * RHO * v * v;
  const Fdrag = q * spec.CdA * dragScale;
  const Fdown = q * spec.ClA * downforceScale;
  const FdownF = Fdown * spec.aeroBal * (1 - clamp(c.frontAeroLoss, 0, 1));
  const FdownR = Fdown * (1 - spec.aeroBal) * (1 - clamp(c.rearAeroLoss, 0, 1));
  // The intact chassis is trimmed. Apply the lost load at its own axle.
  const lostF = Fdown * spec.aeroBal - FdownF;
  const lostR = Fdown * (1 - spec.aeroBal) - FdownR;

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
  let drive = 0;
  const driveCap = m * GRAV * spec.maxDriveG * clamp(powerScale, 0.75, 1.4);
  if (spec.tierId) {
    const dt = c.drivetrain ??= createDrivetrain(spec.tierId, spec.vmax);
    stepDrivetrain(dt, c, h, null, vLon, spec);
    if (!rev && vLon >= 0) drive = wheelForce(dt, spec, powerScale, driveCap);
    else if (!rev && dt.running && brk <= 0.01) drive = thr * driveCap;
  } else if (thr > 0.01 && brk <= 0.01) {
    // Recovery trucks and the safety car use their own calibrated controllers.
    drive = thr * Math.min((spec.P0 * powerScale) / Math.max(v, 3), driveCap);
  }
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
  } else {
    FxReq = drive;
  }

  if (!c.alpha) c.alpha = [0, 0, 0, 0];
  if (!c.wheelLock) c.wheelLock = [false, false, false, false];
  if (!c.wheelSpin) c.wheelSpin = [false, false, false, false];
  if (!c.slipPower) c.slipPower = [0, 0, 0, 0];
  const rW = spec.rWheel || 0.33;
  const Iw = spec.Iwheel || 1.2;
  if (!c.wheelOmega) c.wheelOmega = [vLon / rW, vLon / rW, vLon / rW, vLon / rW];

  const cdmg = c.cornerDmg;
  for (let i = 0; i < 4; i++) {
    const d0 = cdmg && cdmg[i]?.detached ? 1 : 0;
    _det[i] = d0;
    _fzEff[i] = d0 ? 0 : Math.max(0, fzW[i]);
  }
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
    const dmg = cdmg?.[i];
    const fz_i = _fzEff[i];
    sumFzW += fz_i;
    const collapsedI = !_det[i] && !!(dmg && (dmg.collapsed || dmg.stage >= 2));
    _col[i] = collapsedI ? 1 : 0;
    _sag[i] = spec.rideH * (collapsedI ? 0.78 : 0.65 * (dmg?.D || 0));
    if (collapsedI && v > 1) {
      // Stage 2: broken corner rim/floor drags on the asphalt and drags the car sideways (crab-walk)
      const scrapeC = -0.32 * m * GRAV * 0.25 * (Math.abs(vLon) > 0.2 ? Math.sign(vLon) : 0);
      FxTotal += scrapeC;
      Mz += -_ly[i] * scrapeC;
      c.cornerScrape[i] = Math.min(1, v / 15);
    }
    if (_det[i] && Math.abs(vLon) > 0.2) {
      c.cornerScrape[i] = Math.min(1, v / 12);
      const scrapeF = -0.35 * m * GRAV * 0.25 * Math.sign(vLon);
      FxTotal += scrapeF;
      Mz += -_ly[i] * scrapeF;
    }
    const isFront = i < 2;
    const s_i = (wheelSurf && SURFACE[wheelSurf[i]]) || surf;
    const baseMu_i = spec.offRoadMuFloor ? Math.max(spec.offRoadMuFloor, s_i.mu) : s_i.mu;
    const baseCrr_i = spec.offRoadCrrCap ? Math.min(spec.offRoadCrrCap, s_i.crr) : s_i.crr;
    const muSurf_i = baseMu_i * muScale * (wheelMu ? wheelMu[i] : 1);
    const crr_i = baseCrr_i + (wheelCrr ? wheelCrr[i] : 0);
    const dmgGrip = dmg ? (collapsedI ? Math.min(0.10, dmg.grip ?? 1) : (dmg.grip ?? 1) * (dmg.flat ? 0.55 : 1)) : 1;
    const mu_i = spec.mu0 * (isFront ? 1 : spec.rearGripBias) * muSurf_i * dmgGrip * clamp(1 - spec.loadSens * ((fz_i - FzNom4) / FzNom4), 0.65, 1.15);
    const brkSplit = isFront
      ? spec.brakeBias * 0.5
      : (spec.solidRearAxle ? (1 - spec.brakeBias) * (i === 2 ? rShare : (1 - rShare)) : (1 - spec.brakeBias) * 0.5);
    const split = braking ? brkSplit * (1 - 0.65 * (dmg?.D || 0)) : _driveSplit[i];
    const FxReq_i = FxReq * split + (braking && !rev ? drive * _driveSplit[i] : 0);
    const retarding = braking || (!rev && drive < 0);
    const maxFx_i = mu_i * fz_i;

    const u_i = vLon - c.omega * _ly[i];
    const v_i = vLat + c.omega * _lx[i];
    const uw_i = isFront ? (u_i * cosD + v_i * sinD) : u_i;
    const vw_i = isFront ? (-u_i * sinD + v_i * cosD) : v_i;
    const speedW = Math.hypot(uw_i, vw_i);
    const fadeW = (Math.abs(c.omega) > 1.5 || Math.abs(c.roll) > 0.20) ? Math.min(1, speedW / 1.0) : fade;
    const alpha_ss = Math.atan2(vw_i, Math.hypot(uw_i, 2.0)) + (dmg?.toe || 0);
    c.alpha[i] = c.alpha[i] + (alpha_ss - c.alpha[i]) * relK;

    let Fx_i = 0, Fy_i = 0;
    if (fz_i <= 0) {
      c.wheelLock[i] = false;
      c.wheelSpin[i] = false;
      c.slipPower[i] = 0;
      _sat[i] = 0;
    } else if ((retarding && Math.abs(FxReq_i) > maxFx_i) || (collapsedI && dmg.locked && v > 0.5)) {
      c.wheelLock[i] = true;
      c.wheelSpin[i] = false;
      const fSlide = 0.86 * maxFx_i;
      if (speedW > 0.15) {
        Fx_i = -fSlide * (uw_i / speedW);
        Fy_i = -fSlide * (vw_i / speedW) * fadeW * stab * latGripScale;
        c.slipPower[i] = Math.hypot(Fx_i, Fy_i) * speedW;
      } else {
        Fx_i = clamp(-uw_i * m * 5, -maxFx_i, maxFx_i);
        Fy_i = clamp(-vw_i * m * 5, -maxFx_i, maxFx_i);
        c.slipPower[i] = 0;
      }
      _sat[i] = maxFx_i > 0 ? Math.abs(FxReq_i) / maxFx_i : 1;
    } else if (Math.abs(FxReq_i) > maxFx_i) {
      c.wheelLock[i] = false;
      c.wheelSpin[i] = true;
      Fx_i = Math.sign(FxReq_i) * 0.86 * maxFx_i;
      const over = clamp((Math.abs(FxReq_i) / maxFx_i - 1) / 0.35, 0, 1);
      const FyMax_i = (0.45 - 0.27 * over) * maxFx_i;
      Fy_i = pacejkaLat(c.alpha[i], FyMax_i, spec.B, spec.C, spec.E) * fadeW * stab * latGripScale;
      const vSlipLon = (2.0 + 7.5 * over) * Math.min(1, Math.max(0.25, Math.abs(uw_i) / 10));
      const alphaEx = Math.max(0, Math.abs(c.alpha[i]) - alphaPeak);
      const vSlipLat = speedW * Math.sin(alphaEx);
      c.slipPower[i] = Math.abs(Fx_i) * vSlipLon + Math.abs(Fy_i) * vSlipLat;
      _sat[i] = maxFx_i > 0 ? Math.hypot(FxReq_i, Fy_i) / maxFx_i : 1;
    } else {
      c.wheelLock[i] = false;
      c.wheelSpin[i] = false;
      Fx_i = FxReq_i;
      const FyMax_i = Math.sqrt(Math.max(0, maxFx_i * maxFx_i - Fx_i * Fx_i));
      Fy_i = pacejkaLat(c.alpha[i], FyMax_i, spec.B, spec.C, spec.E) * fadeW * stab * latGripScale;
      const alphaEx = Math.max(0, Math.abs(c.alpha[i]) - alphaPeak);
      const vSlipLat = speedW * Math.sin(alphaEx);
      c.slipPower[i] = Math.abs(Fy_i) * vSlipLat;
      _sat[i] = maxFx_i > 0 ? Math.hypot(FxReq_i, Fy_i) / maxFx_i : (Math.abs(FxReq_i) > 1 ? 1 : 0);
    }
    // Low-speed tire singularity clamp: smoothly blend lateral force into pure viscous damping
    if (fz_i > 0 && speedW < 0.85 && (Math.abs(c.omega) > 1.5 || Math.abs(c.roll) > 0.20 || Math.abs(c.pitch) > 0.18)) {
      const lowBlend = clamp((speedW - 0.15) / 0.70, 0, 1);
      const visc = Math.min(maxFx_i / 0.5, m * 3.0);
      const FyVisc = clamp(-vw_i * visc, -maxFx_i, maxFx_i);
      Fy_i = Fy_i * lowBlend + FyVisc * (1 - lowBlend);
    }
    // Physical wheel angular velocity integration (rad/s)
    if (_det[i]) {
      c.wheelOmega[i] = 0;
    } else if (fz_i <= 0) {
      // Airborne: coast with physical rotational inertia + drive/brake torque
      let tauAir = -0.22 * c.wheelOmega[i];
      if (retarding && Math.abs(c.wheelOmega[i]) > 0.1) {
        tauAir += -Math.sign(c.wheelOmega[i]) * Math.abs(FxReq_i) * rW;
      } else if (!retarding) {
        tauAir += FxReq_i * rW;
      }
      const nextOm = c.wheelOmega[i] + (tauAir / Iw) * h;
      c.wheelOmega[i] = (retarding && nextOm * c.wheelOmega[i] < 0) ? 0 : clamp(nextOm, -120, 420);
    } else if (c.wheelLock[i]) {
      const decel = Math.max(60, Math.abs(FxReq_i) * rW / Iw);
      const sgn = Math.sign(c.wheelOmega[i]);
      c.wheelOmega[i] = sgn * Math.max(0, Math.abs(c.wheelOmega[i]) - decel * h);
    } else if (c.wheelSpin[i]) {
      const omTarget = uw_i / rW;
      const omCap = Math.max(35, Math.abs(omTarget) * 1.65 + 28);
      const excessTau = (FxReq_i - Fx_i) * rW;
      c.wheelOmega[i] = clamp(c.wheelOmega[i] + (excessTau / Iw) * h, -omCap, omCap);
    } else {
      const omRoll = uw_i / rW;
      const couple = Math.min(1, h * 35);
      c.wheelOmega[i] = c.wheelOmega[i] + (omRoll - c.wheelOmega[i]) * couple;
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
  const rateDampExp = Math.exp(-0.4 * hs);
  let groundedWheels = 0;
  let scrapeDragSum = 0, scrapeLatSum = 0, scrapeMzSum = 0;
  const roofH = spec.openWheel ? 0.52 : 0.72;
  let roofFricImpulse = 0;
  let digLatImpulse = 0;
  const looseFloor = Math.max(c.slotDmg.floor?.D || 0, (c.underfloorAeroPen || 0) * 4);
  const looseNose = c.slotDmg.splitter || c.slotDmg.frontWing;
  const noseDrop = looseNose && !looseNose.detached ? looseNose.D : 0;
  for (let sub = 0; sub < 4; sub++) {
    const cosP = Math.cos(c.pitch);
    const cosR = Math.cos(c.roll);
    const sinP = Math.sin(c.pitch);
    const sinR = Math.sin(c.roll);
    const inverted = cosR < 0.25 || cosP < 0.25;
    const tilted = !inverted && (Math.abs(c.roll) > 0.24 || Math.abs(c.pitch) > 0.20);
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
        const travel = spec.rideH - _zCorner[i] - _sag[i];
        const comp = Math.max(0, travel);
        c.comp[i] = comp;
        let fz = 0;
        if (!_det[i] && travel >= 0) {
          const bumpEx = Math.max(0, comp - spec.bumpGap);
          const fBump = Math.min(m * GRAV * 1.4, bumpEx * spec.bumpK * (1 + bumpEx * 10));
          fz = Math.max(0, (_col[i] ? _fStat[i] * 0.25 : _fStat[i]) + travel * (_col[i] ? spec.kSusp * 0.12 : spec.kSusp) - _vzCorner[i] * spec.cSusp + _arbSign[i] + fBump);
        } else if (!_det[i]) {
          const fSpring = (_col[i] ? _fStat[i] * 0.25 : _fStat[i]) + travel * (_col[i] ? spec.kSusp * 0.12 : spec.kSusp) + _arbSign[i];
          if (fSpring > 0) fz = Math.max(0, fSpring - _vzCorner[i] * spec.cSusp);
        }
        if (!_det[i] && fz > 0) groundedWheels++;
        const hang = i < 2 ? Math.max(looseFloor, noseDrop) : looseFloor;
        if (hang > 0.18 && _zCorner[i] < hang * spec.rideH && v > 2) {
          const rub = Math.min(1, (hang * spec.rideH - _zCorner[i]) / 0.012);
          c.cornerScrape[i] = Math.max(c.cornerScrape[i], rub);
          scrapeDragSum += rub * m * GRAV * 0.006;
        }
        if (_zCorner[i] <= 0 && !(wheelZ && wheelZ[i] > 0.01)) {
          const pen = -_zCorner[i];
          if (pen > maxFloorPen) maxFloorPen = pen;
          const fFloorC = Math.min(m * GRAV * 1.8, pen * spec.bumpK * 4.0 + Math.max(0, -_vzCorner[i]) * spec.cSusp * 1.5);
          fz += fFloorC;
          if (-_vzCorner[i] > 0.45) c.bottomImp = Math.max(c.bottomImp, -_vzCorner[i]);
          // Chassis-to-ground Coulomb scraping friction opposing linear slide and yaw spin
          const uC = vLon - c.omega * _ly[i], vC = vLat + c.omega * _lx[i];
          const spC = Math.hypot(uC, vC);
          if (spC > 0.05) {
            const fScr = 0.72 * Math.min(m * GRAV * 1.2, fFloorC) * 0.25;
            const fxS = -fScr * (uC / spC), fyS = -fScr * (vC / spC);
            scrapeDragSum += -fxS * Math.sign(vLon || 1);
            scrapeLatSum += fyS;
            scrapeMzSum += _lx[i] * fyS - _ly[i] * fxS;
            c.cornerScrape[i] = Math.max(c.cornerScrape[i], clamp(spC / 10, 0.25, 1));
          }
        } else if (tilted && _zCorner[i] <= 0.04 && fz > 0) {
          const uC = vLon - c.omega * _ly[i], vC = vLat + c.omega * _lx[i];
          const spC = Math.hypot(uC, vC);
          if (spC > 0.05) {
            const fScr = 0.72 * Math.min(m * GRAV * 0.6, fz * 0.45) * 0.25;
            const fxS = -fScr * (uC / spC), fyS = -fScr * (vC / spC);
            scrapeDragSum += -fxS * Math.sign(vLon || 1);
            scrapeLatSum += fyS;
            scrapeMzSum += _lx[i] * fyS - _ly[i] * fxS;
            c.cornerScrape[i] = Math.max(c.cornerScrape[i], clamp(spC / 10, 0.25, 1));
          }
        }
        c.fz[i] = _det[i] ? 0 : fz;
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
    if (!inverted && absVLat > 3.5 && absVLat / Math.max(1, vSpeed) > 0.32) {
      const digSign = -Math.sign(vLat);
      const leadStart = vLat > 0 ? 0 : 1;
      const latRatio = absVLat / Math.max(1, vSpeed);
      for (let i = leadStart; i < 4; i += 2) {
        if (_zCorner[i] > spec.rideH + 0.05 && !_det[i]) continue;
        const wSurf = c.wheelSurf[i];
        let digK = 0;
        if (absVLat > 4.0 && latRatio > 0.35) {
          digK = wSurf === 'gravel' ? 1.65 : (wSurf === 'dirt' ? 1.30 : (wSurf === 'grass' ? ((c.wheelGrassWear?.[i] || 0) >= 0.4 ? 1.45 : 1.15) : 0));
        }
        // Sideways kerb trip
        if (digK === 0 && absVLat > 4.5 && latRatio > 0.38 && (wSurf === 'kerb' || (wheelZ && wheelZ[i] > 0.015))) digK = 1.55;
        // Broken corner dropped onto the asphalt digs in
        if (_col[i] || _det[i]) digK = Math.max(digK, 1.45);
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
    const az = (sumFz - FzNormal - Fdown + lostF + lostR) / spec.mass;
    const pitchAcc = (sumPitchM + pitchTransfer + lostF * spec.lf - lostR * spec.lr) / spec.Iy;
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
    c.pitchRate = (c.pitchRate + pitchAcc * hs) * rateDampExp;
    c.rollRate = (c.rollRate + rollAcc * hs) * rateDampExp;
    // Kill Euler's-disk precession: strong angular damping when tilted, scraping, or balancing on <=2 wheels
    if (digRollM === 0 && (tilted || maxFloorPen > 0 || (groundedWheels > 0 && groundedWheels <= 2 && (Math.abs(c.roll) > 0.14 || Math.abs(c.pitch) > 0.14)))) {
      const tiltDamp = Math.exp(-4.2 * hs);
      c.pitchRate *= tiltDamp;
      c.rollRate *= tiltDamp;
      c.omega *= Math.exp(-2.8 * hs);
    }
    c.pitch += c.pitchRate * hs;
    c.roll += c.rollRate * hs;
    if (c.pitch > Math.PI) c.pitch -= Math.PI * 2;
    else if (c.pitch < -Math.PI) c.pitch += Math.PI * 2;
    if (c.roll > Math.PI) c.roll -= Math.PI * 2;
    else if (c.roll < -Math.PI) c.roll += Math.PI * 2;
    if (hardLand || (landed && sub === 3)) {
      const sinP2 = Math.sin(c.pitch), sinR2 = Math.sin(c.roll);
      for (let i = 0; i < 4; i++) {
        if (_det[i]) continue;
        const groundZ_i = wheelZ ? (wheelZ[i] || 0) : kerbOff;
        const zC = spec.rideH + c.z + _lx[i] * sinP2 + _ly[i] * sinR2 - groundZ_i;
        const fL = _fStat[i] + (spec.rideH - zC - _sag[i]) * spec.kSusp;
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
  if (scrapeDragSum > 0 && Math.abs(vLon) > 0.05) {
    const dvScrape = -Math.sign(vLon) * Math.min(Math.abs(vLon) * 0.6, (scrapeDragSum / m) * h);
    vx += dvScrape * cosT;
    vy += dvScrape * sinT;
  }
  if (scrapeLatSum !== 0 && Math.abs(vLat) > 0.05) {
    const dvLatS = Math.sign(scrapeLatSum) * Math.min(Math.abs(vLat) * 0.6, (Math.abs(scrapeLatSum) / m) * h);
    vx += -dvLatS * sinT;
    vy += dvLatS * cosT;
  }
  if (scrapeMzSum !== 0) {
    const dOm = (scrapeMzSum / Iz) * h;
    if (c.omega !== 0 && dOm * c.omega < 0 && Math.abs(dOm) > Math.abs(c.omega)) c.omega = 0;
    else c.omega += dOm;
  }
  c.ayLat = ayLat;

  c.theta += c.omega * h;
  const cosT2 = Math.cos(c.theta);
  const sinT2 = Math.sin(c.theta);
  vLon = vx * cosT2 + vy * sinT2;
  vLat = -vx * sinT2 + vy * cosT2;
  const vNow = Math.hypot(vLon, vLat);

  // Gentle zero-speed damping ONLY below 0.8 m/s + micro-angular settling clamp
  if (vNow < 0.8) {
    const damp = Math.exp(-8 * (1 - vNow / 0.8) * h);
    vLat *= damp;
    c.omega *= damp;
    if (brk > 0.01 && thr < 0.01 && Math.abs(vLon) < 0.5) {
      vLon *= Math.exp(-15.0 * h);
    }
  }
  if (vNow < 0.6 && Math.abs(c.omega) < 0.15 && thr < 0.05 && Math.abs(str) < 0.05) c.omega = 0;
  if (!c.isAirborne && vNow < 1.0 && Math.abs(c.rollRate) < 0.05 && Math.abs(c.roll) < 0.04) c.rollRate = 0;
  if ((Math.cos(c.roll) < 0.25 || Math.cos(c.pitch) < 0.25) && vNow < 0.35 && Math.abs(c.rollRate) < 0.2 && Math.abs(c.pitchRate) < 0.2) {
    c.rollRate = 0; c.pitchRate = 0; c.omega = 0;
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
