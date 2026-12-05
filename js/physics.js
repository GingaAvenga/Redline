// 2D Rigid-Body + Pacejka Tire Physics & Impulse Collisions

export const RHO = 1.225;
export const GRAV = 9.81;

export const SURFACE = {
  asphalt: { mu: 1.00, crr: 0.015 },
  pit:     { mu: 0.96, crr: 0.016 },
  kerb:    { mu: 0.90, crr: 0.025 },
  grass:   { mu: 0.42, crr: 0.085 },
  gravel:  { mu: 0.48, crr: 0.320 },
};

export const VEH = {
  kart:    { mass: 165,  Iz: 38,   wb: 1.05, wf: 0.43, hcg: 0.28, maxSteer: 0.48, mu0: 1.45, loadSens: 0.08, B: 10.0, C: 1.45, E: -0.25, rearGripBias: 1.02, brakeBias: 0.56, driveBias: 0,    maxDriveG: 1.00, maxBrakeG: 1.60, CdA: 0.65, ClA: 0.05, aeroBal: 0.45, Crr: 0.015, relaxLen: 0.18 },
  formula: { mass: 570,  Iz: 580,  wb: 2.75, wf: 0.44, hcg: 0.30, maxSteer: 0.42, mu0: 1.65, loadSens: 0.08, B: 11.0, C: 1.55, E: -0.10, rearGripBias: 1.02, brakeBias: 0.60, driveBias: 0,    maxDriveG: 1.25, maxBrakeG: 2.40, CdA: 0.95, ClA: 1.50, aeroBal: 0.44, Crr: 0.015, relaxLen: 0.25 },
  gp:      { mass: 800,  Iz: 1150, wb: 3.60, wf: 0.46, hcg: 0.28, maxSteer: 0.40, mu0: 1.85, loadSens: 0.07, B: 13.0, C: 1.65, E:  0.00, rearGripBias: 1.02, brakeBias: 0.60, driveBias: 0,    maxDriveG: 1.55, maxBrakeG: 4.80, CdA: 1.18, ClA: 3.80, aeroBal: 0.45, Crr: 0.015, relaxLen: 0.28 },
  indy:    { mass: 780,  Iz: 960,  wb: 3.09, wf: 0.44, hcg: 0.30, maxSteer: 0.40, mu0: 1.75, loadSens: 0.07, B: 11.5, C: 1.58, E: -0.05, rearGripBias: 1.03, brakeBias: 0.59, driveBias: 0,    maxDriveG: 1.45, maxBrakeG: 3.60, CdA: 0.82, ClA: 2.50, aeroBal: 0.45, Crr: 0.015, relaxLen: 0.28 },
  stock:   { mass: 1500, Iz: 2150, wb: 2.79, wf: 0.52, hcg: 0.48, maxSteer: 0.45, mu0: 1.35, loadSens: 0.09, B: 8.5,  C: 1.45, E: -0.20, rearGripBias: 0.99, brakeBias: 0.62, driveBias: 0,    maxDriveG: 0.95, maxBrakeG: 1.60, CdA: 1.05, ClA: 0.85, aeroBal: 0.46, Crr: 0.016, relaxLen: 0.32 },
  truck:   { mass: 1550, Iz: 2350, wb: 2.84, wf: 0.54, hcg: 0.54, maxSteer: 0.45, mu0: 1.30, loadSens: 0.09, B: 8.0,  C: 1.42, E: -0.25, rearGripBias: 0.99, brakeBias: 0.63, driveBias: 0,    maxDriveG: 0.90, maxBrakeG: 1.50, CdA: 1.25, ClA: 0.70, aeroBal: 0.47, Crr: 0.017, relaxLen: 0.34 },
  gt:      { mass: 1320, Iz: 1800, wb: 2.70, wf: 0.48, hcg: 0.42, maxSteer: 0.44, mu0: 1.55, loadSens: 0.08, B: 9.5,  C: 1.45, E: -0.20, rearGripBias: 1.02, brakeBias: 0.61, driveBias: 0,    maxDriveG: 1.15, maxBrakeG: 2.20, CdA: 1.00, ClA: 1.45, aeroBal: 0.45, Crr: 0.015, relaxLen: 0.28 },
  proto:   { mass: 930,  Iz: 1220, wb: 2.95, wf: 0.46, hcg: 0.34, maxSteer: 0.42, mu0: 1.72, loadSens: 0.07, B: 11.5, C: 1.55, E: -0.10, rearGripBias: 1.02, brakeBias: 0.60, driveBias: 0,    maxDriveG: 1.40, maxBrakeG: 3.30, CdA: 0.86, ClA: 2.40, aeroBal: 0.45, Crr: 0.015, relaxLen: 0.26 },
  hyper:   { mass: 1060, Iz: 1450, wb: 3.15, wf: 0.46, hcg: 0.34, maxSteer: 0.42, mu0: 1.75, loadSens: 0.07, B: 11.5, C: 1.55, E: -0.10, rearGripBias: 1.02, brakeBias: 0.60, driveBias: 0.20, maxDriveG: 1.45, maxBrakeG: 3.40, CdA: 0.86, ClA: 2.60, aeroBal: 0.45, Crr: 0.015, relaxLen: 0.26 },
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function buildSpec(tier) {
  const base = VEH[tier.car] || VEH.gt;
  const lr = base.wb * base.wf;
  const lf = base.wb * (1 - base.wf);
  const vmax = tier.vmax / 3.6;
  const FdownMax = 0.5 * RHO * base.ClA * vmax * vmax;
  const P0 = (0.5 * RHO * base.CdA * vmax * vmax + base.Crr * (base.mass * GRAV + FdownMax)) * vmax;
  return { ...base, lr, lf, vmax, FdownMax, P0 };
}

export function maxCornerSpeed(spec, kappa, bankRad = 0, muScale = 1) {
  const k = Math.abs(kappa);
  if (k < 1e-6) return spec.vmax;
  const muEff = spec.mu0 * muScale;
  const cosB = Math.cos(bankRad);
  const sinB = Math.sin(bankRad);
  const denom = spec.mass * k * (cosB - muEff * sinB) - 0.5 * RHO * spec.ClA * muEff;
  if (denom <= 1e-6) return spec.vmax;
  const num = spec.mass * GRAV * (muEff * cosB + sinB);
  if (num <= 0) return 0;
  return Math.min(spec.vmax, Math.sqrt(num / denom));
}

function pacejkaLat(alpha, FyMax, B, C, E) {
  if (FyMax <= 0) return 0;
  const Ba = B * alpha;
  const phi = Ba - E * (Ba - Math.atan(Ba));
  return -FyMax * Math.sin(C * Math.atan(phi));
}

export function stepVehicle(c, spec, h, env = {}) {
  const inp = c.in || {};
  const thr = clamp(inp.thr || 0, 0, 1);
  const brk = clamp(inp.brk || 0, 0, 1);
  const str = clamp(inp.str || 0, -1, 1);
  const rev = !!inp.rev;

  const surf = SURFACE[env.surface] || SURFACE.asphalt;
  const muScale = env.muScale ?? 1;
  const muSurf = surf.mu * muScale;
  const crrSurf = surf.crr;

  const m = spec.mass;
  const Iz = spec.Iz;
  const cosT = Math.cos(c.theta);
  const sinT = Math.sin(c.theta);

  // Body-frame velocities
  let vLon = c.vx * cosT + c.vy * sinT;
  let vLat = -c.vx * sinT + c.vy * cosT;
  const v = Math.hypot(vLon, vLat);

  const delta = str * spec.maxSteer;

  // Aerodynamics
  const dragScale = env.dragScale ?? 1;
  const downforceScale = env.downforceScale ?? 1;
  const powerScale = env.powerScale ?? env.driveScale ?? 1;
  const q = 0.5 * RHO * v * v;
  const Fdrag = q * spec.CdA * dragScale;
  const Fdown = q * spec.ClA * downforceScale;
  const FdownF = Fdown * spec.aeroBal;
  const FdownR = Fdown * (1 - spec.aeroBal);

  // Banking normal & lateral gravity component
  const bankRad = env.bankRad || 0;
  const bankSign = env.bankSign || 0;
  const cosB = Math.cos(bankRad);
  const sinB = Math.sin(bankRad);

  // Normal loads with longitudinal weight transfer from previous step's axLon
  const axPrev = c.axLon || 0;
  const dFz = (m * axPrev * spec.hcg) / spec.wb;
  const FzStatic = m * (GRAV * cosB + vLon * vLon * Math.abs(env.kappa || 0) * sinB);
  const FzF = Math.max(50, FzStatic * spec.wf + FdownF - dFz);
  const FzR = Math.max(50, FzStatic * (1 - spec.wf) + FdownR + dFz);

  // Load-sensitive tire friction
  const FzNom = (m * GRAV) * 0.5;
  const muF = spec.mu0 * muSurf * clamp(1 - spec.loadSens * ((FzF - FzNom) / FzNom), 0.65, 1.15);
  const muR = spec.mu0 * spec.rearGripBias * muSurf * clamp(1 - spec.loadSens * ((FzR - FzNom) / FzNom), 0.65, 1.15);

  // Longitudinal forces (longitudinal-first traction circle)
  let FxReq = 0;
  let braking = false;
  if (rev && vLon <= 0.5) {
    // Reverse gear capped at -7 m/s
    const revMax = -7.0;
    if (vLon > revMax) {
      FxReq = -thr * m * GRAV * 0.55;
    }
  } else if (brk > 0.01 && vLon > 0.1) {
    braking = true;
    FxReq = -brk * m * GRAV * spec.maxBrakeG;
  } else if (brk > 0.01 && vLon <= 0.1) {
    // Hold still under brake
    FxReq = -vLon * m * 20;
  } else if (thr > 0.01) {
    const vEff = Math.max(v, 3.0);
    const Fpower = (spec.P0 * powerScale) / vEff;
    const FgripMax = m * GRAV * spec.maxDriveG;
    FxReq = thr * Math.min(Fpower, FgripMax);
  }

  let FxF = 0;
  let FxR = 0;
  if (FxReq >= 0) {
    FxF = FxReq * spec.driveBias;
    FxR = FxReq * (1 - spec.driveBias);
  } else {
    FxF = FxReq * spec.brakeBias;
    FxR = FxReq * (1 - spec.brakeBias);
  }

  const maxFxF = muF * FzF;
  const maxFxR = muR * FzR;
  const FxReqF = FxF;
  const FxReqR = FxR;

  let FyMaxF, FyMaxR;
  if (Math.abs(FxReqF) > maxFxF) {
    FxF = Math.sign(FxReqF) * 0.86 * maxFxF;
    FyMaxF = 0.18 * maxFxF;
  } else {
    FyMaxF = Math.sqrt(Math.max(0, maxFxF * maxFxF - FxF * FxF));
  }
  if (Math.abs(FxReqR) > maxFxR) {
    FxR = Math.sign(FxReqR) * 0.86 * maxFxR;
    FyMaxR = 0.18 * maxFxR;
  } else {
    FyMaxR = Math.sqrt(Math.max(0, maxFxR * maxFxR - FxR * FxR));
  }

  // Wheel-frame front slip angle + tire relaxation
  const cosD = Math.cos(delta), sinD = Math.sin(delta);
  const vfLat = vLat + spec.lf * c.omega;
  const uwF = vLon * cosD + vfLat * sinD;
  const vwF = -vLon * sinD + vfLat * cosD;
  const alphaF_ss = Math.atan2(vwF, Math.hypot(uwF, 2.0));
  const alphaR_ss = Math.atan2(vLat - spec.lr * c.omega, Math.hypot(vLon, 2.0));

  const relK = 1 - Math.exp(-Math.hypot(vLon, 1.5) * h / Math.max(0.1, spec.relaxLen || 0.25));
  const alphaF = (c.alphaF || 0) + (alphaF_ss - (c.alphaF || 0)) * relK;
  const alphaR = (c.alphaR || 0) + (alphaR_ss - (c.alphaR || 0)) * relK;

  let FyF = pacejkaLat(alphaF, FyMaxF, spec.B, spec.C, spec.E);
  let FyR = pacejkaLat(alphaR, FyMaxR, spec.B, spec.C, spec.E);

  // Low-speed fade below 1.0 m/s + semi-implicit stability scale below 5.0 m/s
  const fade = v < 1.0 ? v : 1.0;
  const stab = v < 5.0 ? 1 / (1 + 12 * h * (1 - v / 5.0)) : 1;
  FyF *= fade * stab;
  FyR *= fade * stab;

  // Rolling resistance + aero drag
  const Froll = crrSurf * (FzF + FzR);
  const FxTotal = FxF * Math.cos(delta) - FyF * Math.sin(delta) + FxR - Fdrag * (v > 0.01 ? vLon / v : 0) - Froll * Math.sign(vLon);
  const FyTotal = FxF * Math.sin(delta) + FyF * Math.cos(delta) + FyR;
  const Mz = spec.lf * (FxF * Math.sin(delta) + FyF * Math.cos(delta)) - spec.lr * FyR;

  let axLon = FxTotal / m;
  let ayLat = FyTotal / m;
  let alphaYaw = Mz / Iz;

  // Banking lateral gravity in world frame projected to body frame
  if (bankRad !== 0 && env.trackNx !== undefined && env.trackNy !== undefined) {
    const gBank = GRAV * sinB * bankSign;
    const gx = gBank * env.trackNx;
    const gy = gBank * env.trackNy;
    axLon += gx * cosT + gy * sinT;
    ayLat += -gx * sinT + gy * cosT;
  }

  vLon += axLon * h;
  vLat += ayLat * h;
  c.omega += alphaYaw * h;

  // Gentle zero-speed damping ONLY below 0.8 m/s
  if (v < 0.8) {
    const damp = Math.exp(-8 * (1 - v / 0.8) * h);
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

  c.theta += c.omega * h;
  const cosT2 = Math.cos(c.theta);
  const sinT2 = Math.sin(c.theta);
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
  c.beta = Math.atan2(vLat, Math.max(Math.abs(vLon), 0.5));
  c.frontSat = Math.hypot(FxReqF, FyF) / Math.max(1, maxFxF);
  c.rearSat = Math.hypot(FxReqR, FyR) / Math.max(1, maxFxR);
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

export function resolveCarCarCollision(a, b, halfL, halfW, massA, IzA, massB, IzB) {
  const cosA = Math.cos(a.theta), sinA = Math.sin(a.theta);
  const cosB = Math.cos(b.theta), sinB = Math.sin(b.theta);
  _axX[0] = cosA;  _axY[0] = sinA;
  _axX[1] = -sinA; _axY[1] = cosA;
  _axX[2] = cosB;  _axY[2] = sinB;
  _axX[3] = -sinB; _axY[3] = cosB;

  fillOBBCorners(a, halfL, halfW, _cAx, _cAy);
  fillOBBCorners(b, halfL, halfW, _cBx, _cBy);

  let minPen = Infinity;
  let nx = 0, ny = 0;

  for (let k = 0; k < 4; k++) {
    const ax = _axX[k], ay = _axY[k];
    let minA = Infinity, maxA = -Infinity;
    let minB = Infinity, maxB = -Infinity;
    for (let i = 0; i < 4; i++) {
      const pA = _cAx[i] * ax + _cAy[i] * ay;
      if (pA < minA) minA = pA;
      if (pA > maxA) maxA = pA;
      const pB = _cBx[i] * ax + _cBy[i] * ay;
      if (pB < minB) minB = pB;
      if (pB > maxB) maxB = pB;
    }
    const pen = (maxA < maxB ? maxA : maxB) - (minA > minB ? minA : minB);
    if (pen <= 0) {
      return { hit: false, pen: 0, nx: 0, ny: 0, px: 0, py: 0, relVn: 0, jn: 0, jt: 0, impNorm: 0 };
    }
    if (pen < minPen) {
      minPen = pen;
      nx = ax;
      ny = ay;
    }
  }

  // Ensure normal points from A to B
  if ((b.x - a.x) * nx + (b.y - a.y) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }

  // Contact point: deepest corner of B into A
  let px = (a.x + b.x) * 0.5;
  let py = (a.y + b.y) * 0.5;
  let bestProj = Infinity;
  for (let i = 0; i < 4; i++) {
    const proj = (_cBx[i] - a.x) * nx + (_cBy[i] - a.y) * ny;
    if (proj < bestProj) {
      bestProj = proj;
      px = _cBx[i];
      py = _cBy[i];
    }
  }

  // Positional split
  const invMassA = 1 / massA;
  const invMassB = 1 / massB;
  const invMassSum = invMassA + invMassB;
  const slop = 0.005;
  const corr = Math.max(0, minPen - slop) * 0.8 / invMassSum;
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
    return { hit: true, pen: minPen, nx, ny, px, py, relVn, jn: 0, jt: 0, impNorm: 0 };
  }

  const e = 0.18;
  const muBody = 0.35;

  const rACrossN = rAx * ny - rAy * nx;
  const rBCrossN = rBx * ny - rBy * nx;
  const denomN = invMassSum + (rACrossN * rACrossN) / IzA + (rBCrossN * rBCrossN) / IzB;
  const jn = -(1 + e) * relVn / denomN;

  const tx = -ny, ty = nx;
  const relVt = rvx * tx + rvy * ty;
  const rACrossT = rAx * ty - rAy * tx;
  const rBCrossT = rBx * ty - rBy * tx;
  const denomT = invMassSum + (rACrossT * rACrossT) / IzA + (rBCrossT * rBCrossT) / IzB;
  const jt = clamp(-relVt / denomT, -muBody * jn, muBody * jn);

  const jx = jn * nx + jt * tx;
  const jy = jn * ny + jt * ty;

  a.vx -= jx * invMassA;
  a.vy -= jy * invMassA;
  a.omega -= (rAx * jy - rAy * jx) / IzA;

  b.vx += jx * invMassB;
  b.vy += jy * invMassB;
  b.omega += (rBx * jy - rBy * jx) / IzB;

  return {
    hit: true,
    pen: minPen,
    nx,
    ny,
    px,
    py,
    relVn,
    jn,
    jt,
    impNorm: Math.hypot(jx, jy),
  };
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
  const pitOuter = G.pit ? Math.abs(G.pit.laneD) + G.pit.halfW + 1.5 : wallDist + 16;
  const basePos = G.wallPos ? G.wallPos[i] + (G.wallPos[j] - G.wallPos[i]) * f : wallDist;
  const baseNeg = G.wallNeg ? G.wallNeg[i] + (G.wallNeg[j] - G.wallNeg[i]) * f : wallDist;

  fillOBBCorners(c, halfL, halfW, _cAx, _cAy);
  let maxPen = 0;
  let hitX = 0, hitY = 0;
  let hitSign = 0;

  const limitPos = (pitActive && pitSide > 0) ? Math.max(basePos, pitOuter) : basePos;
  const limitNeg = (pitActive && pitSide < 0) ? Math.max(baseNeg, pitOuter) : baseNeg;
  for (let k = 0; k < 4; k++) {
    const px = _cAx[k], py = _cAy[k];
    const d = (px - cx) * nx + (py - cy) * ny;
    if (d > limitPos) {
      const pen = d - limitPos;
      if (pen > maxPen) {
        maxPen = pen;
        hitX = px; hitY = py;
        hitSign = 1;
      }
    } else if (d < -limitNeg) {
      const pen = -limitNeg - d;
      if (pen > maxPen) {
        maxPen = pen;
        hitX = px; hitY = py;
        hitSign = -1;
      }
    }
  }

  if (maxPen <= 0) {
    return { hit: false, imp: 0, jn: 0, px: 0, py: 0, pen: 0 };
  }

  const wnx = -hitSign * nx;
  const wny = -hitSign * ny;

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

  const e = 0.22;
  const muWall = 0.30;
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

  c.vx += jx / mass;
  c.vy += jy / mass;
  c.omega += (rx * jy - ry * jx) / Iz;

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
