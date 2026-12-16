// Shared transmission model. Race cars advance at the physics rate, never at the
// audio callback or render rate. Gears are redline road speeds relative to top gear.
import { clamp } from './data.js';

export const ENGINE_PROFILES = {
  kart:  { cyl: 1, stroke: 2, idleRpm: 3200,  redlineRpm: 15200, gears: [1.0],                                   lope: 0.00, rasp: 0.72, turbo: 0.00, ers: 0.00, exhaustHz: 340, vol: 0.78, gearWhine: 0.06 },
  f4:    { cyl: 4, stroke: 4, idleRpm: 2200,  redlineRpm: 7200,  gears: [0.36, 0.50, 0.64, 0.78, 0.90, 1.0],     lope: 0.04, rasp: 0.52, turbo: 0.00, ers: 0.00, exhaustHz: 230, vol: 0.80, gearWhine: 0.56 },
  f2:    { cyl: 6, stroke: 4, idleRpm: 3400,  redlineRpm: 9200,  gears: [0.34, 0.48, 0.62, 0.76, 0.89, 1.0],     lope: 0.03, rasp: 0.58, turbo: 0.45, ers: 0.00, exhaustHz: 265, vol: 0.86, gearWhine: 0.76 },
  gp:    { cyl: 6, stroke: 4, idleRpm: 4200,  redlineRpm: 12800, gears: [0.28, 0.39, 0.50, 0.61, 0.72, 0.82, 0.91, 1.0], lope: 0.02, rasp: 0.50, turbo: 0.65, ers: 0.55, exhaustHz: 310, vol: 0.90, gearWhine: 0.90 },
  nxt:   { cyl: 4, stroke: 4, idleRpm: 2600,  redlineRpm: 8200,  gears: [0.35, 0.49, 0.63, 0.77, 0.89, 1.0],     lope: 0.03, rasp: 0.55, turbo: 0.35, ers: 0.00, exhaustHz: 245, vol: 0.84, gearWhine: 0.74 },
  indy:  { cyl: 6, stroke: 4, idleRpm: 3600,  redlineRpm: 12000, gears: [0.32, 0.46, 0.60, 0.74, 0.87, 1.0],     lope: 0.02, rasp: 0.56, turbo: 0.55, ers: 0.35, exhaustHz: 295, vol: 0.90, gearWhine: 0.80 },
  late:  { cyl: 8, stroke: 4, idleRpm: 1100,  redlineRpm: 7200,  gears: [0.20, 0.39, 0.66, 1.0],                 lope: 0.28, rasp: 0.68, turbo: 0.00, ers: 0.00, exhaustHz: 155, vol: 0.94, gearWhine: 0.38 },
  truck: { cyl: 8, stroke: 4, idleRpm: 1150,  redlineRpm: 7800,  gears: [0.42, 0.62, 0.82, 1.0],                 lope: 0.26, rasp: 0.70, turbo: 0.00, ers: 0.00, exhaustHz: 165, vol: 0.96, gearWhine: 0.40 },
  cup:   { cyl: 8, stroke: 4, idleRpm: 1300,  redlineRpm: 9000,  gears: [0.42, 0.62, 0.82, 1.0],                 lope: 0.24, rasp: 0.74, turbo: 0.00, ers: 0.00, exhaustHz: 185, vol: 1.00, gearWhine: 0.46 },
  gt4:   { cyl: 6, stroke: 4, idleRpm: 1400,  redlineRpm: 7800,  gears: [0.24, 0.39, 0.54, 0.69, 0.84, 1.0],     lope: 0.08, rasp: 0.54, turbo: 0.20, ers: 0.00, exhaustHz: 190, vol: 0.84, gearWhine: 0.58 },
  gt3:   { cyl: 8, stroke: 4, idleRpm: 1600,  redlineRpm: 8600,  gears: [0.33, 0.47, 0.61, 0.75, 0.88, 1.0],     lope: 0.14, rasp: 0.62, turbo: 0.00, ers: 0.00, exhaustHz: 215, vol: 0.90, gearWhine: 0.74 },
  lmp2:  { cyl: 8, stroke: 4, idleRpm: 2200,  redlineRpm: 9200,  gears: [0.32, 0.46, 0.60, 0.74, 0.88, 1.0],     lope: 0.06, rasp: 0.64, turbo: 0.00, ers: 0.00, exhaustHz: 255, vol: 0.90, gearWhine: 0.86 },
  hyper: { cyl: 6, stroke: 4, idleRpm: 2800,  redlineRpm: 9800,  gears: [0.27, 0.38, 0.49, 0.60, 0.71, 0.82, 0.91, 1.0], lope: 0.04, rasp: 0.52, turbo: 0.50, ers: 0.70, exhaustHz: 245, vol: 0.88, gearWhine: 0.88 },
  tow_diesel: { cyl: 6, stroke: 4, idleRpm: 720, redlineRpm: 2800, gears: [0.22, 0.38, 0.56, 0.77, 1.0], lope: 0.24, rasp: 0.74, turbo: 0.44, ers: 0.00, exhaustHz: 110, vol: 0.94, diesel: true, gearWhine: 0.08 },
};

export function createDrivetrain(tierId, vmaxMps = 65) {
  const prof = ENGINE_PROFILES[tierId] || ENGINE_PROFILES.gt3;
  return {
    tierId: tierId || 'gt3',
    prof,
    vmax: Math.max(15, vmaxMps || 65),
    gear: 1,
    rpm: prof.idleRpm,
    load: 0,
    shiftCool: 0,
    shiftCutT: 0,
    blipT: 0,
    pop: 0,
    limiter: 0,
    firingHz: (prof.idleRpm / 60) * (prof.cyl / (prof.stroke === 2 ? 1 : 2)),
    running: 1,
    speed: 0,
    vNorm: 0,
    thr: 0,
    brk: 0,
    shiftCount: 0,
    lastShiftDir: 0,
    shaftSpeed: 0,
    force: 0,
    initialized: false,
  };
}

// Leave headroom above solo terminal speed for tow, upgrades and overtaking aids.
const TOP_GEAR_MARGIN = 1.105;

export function shiftCutSeconds(count) {
  return count === 4 ? 0.09 : count === 8 ? 0.03 : 0.05;
}

export function stepDrivetrain(st, car, dt, opts, vLon = car.vLon ?? car.v ?? 0, spec = null) {
  const p = st.prof;
  const h = clamp(dt || 0.016, 0.001, 0.1);
  const gears = p.gears, count = gears.length;
  const thr = clamp(car.in?.thr || 0, 0, 1);
  const brk = clamp(car.in?.brk || 0, 0, 1);
  const speed = Math.abs(vLon);
  const top = st.vmax * TOP_GEAR_MARGIN;
  const stock = count === 4;
  st.shiftCool = Math.max(0, st.shiftCool - h);
  st.shiftCutT = Math.max(0, st.shiftCutT - h);
  st.blipT = Math.max(0, st.blipT - h);
  st.pop = Math.max(0, st.pop - h * 6);
  st.running = car.out ? 0 : 1;
  st.speed = speed;
  st.vNorm = clamp(speed / st.vmax, 0, 1.12);
  st.thr = thr;
  st.brk = brk;
  st.force = 0;

  if (car.out) {
    st.rpm *= Math.exp(-8 * h);
    if (st.rpm < 1) st.rpm = 0;
    st.load = st.limiter = st.pop = st.shiftCutT = st.blipT = st.firingHz = st.shaftSpeed = 0;
    return st;
  }
  if (opts?.gridRev > 0) {
    const target = p.idleRpm + (p.redlineRpm * 0.72 - p.idleRpm) * clamp(opts.gridRev, 0, 1);
    st.gear = 1;
    st.rpm += (target - st.rpm) * (1 - Math.exp(-12 * h));
    st.load = clamp(0.25 + 0.65 * opts.gridRev, 0, 1);
    st.firingHz = (st.rpm / 60) * (p.cyl / (p.stroke === 2 ? 1 : 2));
    return st;
  }

  // A rolling start or a recovery can place the car anywhere in the speed range.
  // Select the matching gear without generating fictitious gear changes.
  const first = !st.initialized;
  if (first) {
    st.initialized = true;
    while (st.gear < count && speed > gears[st.gear - 1] * top * 0.96) st.gear++;
  }
  // Use the driven axles for engine flare, but road speed for gear selection.
  // A spinning wheel at launch must not request an early upshift.
  let shaft = speed;
  if (spec && !first && car.wheelOmega) {
    const w = car.wheelOmega, b = spec.driveBias;
    const rear = Math.abs(w[2] + w[3]), front = Math.abs(w[0] + w[1]);
    const driven = ((1 - b) * rear + b * front) * 0.5 * spec.rWheel;
    shaft = clamp(driven, speed * 0.90, speed + 12);
  }
  st.shaftSpeed = shaft;
  if (count > 1 && st.shiftCool <= 0 && !car.in?.rev) {
    const high = gears[st.gear - 1] * top;
    const low = st.gear > 1 ? gears[st.gear - 2] * top : 0;
    if (st.gear < count && speed > high * 0.96 && thr > 0.18 && brk < 0.01) {
      st.gear++;
      st.shiftCount++;
      st.lastShiftDir = 1;
      st.shiftCool = 0.22;
      st.shiftCutT = shiftCutSeconds(count);
      st.pop = 1;
    } else if (speed < low * (brk > 0.15 ? 0.83 : 0.77)) {
      st.gear--;
      st.shiftCount++;
      st.lastShiftDir = -1;
      st.shiftCool = 0.16;
      st.blipT = 0.10;
      st.shiftCutT = 0;
      if (brk > 0.15) st.pop = 0.65;
    }
  }

  const shaftRpm = shaft / (top * gears[st.gear - 1]) * p.redlineRpm;
  // Slip the clutch below launch speed. Karts use a centrifugal single-speed clutch.
  const clutchRpm = p.idleRpm + Math.max(0, p.redlineRpm * (count === 1 ? 0.25 : 0.50) - p.idleRpm) * thr;
  const target = clamp(Math.max(clutchRpm, shaftRpm) + p.redlineRpm * 0.42 * st.blipT, p.idleRpm, p.redlineRpm * 1.03);
  const response = stock ? 18 : count === 8 ? 40 : 27;
  st.rpm += (target - st.rpm) * (first ? 1 : 1 - Math.exp(-response * h));
  st.limiter = st.rpm >= p.redlineRpm && thr > 0.15 ? 1 : 0;
  const demand = st.shiftCutT > 0 || st.limiter ? 0 : thr * 0.96;
  const targetLoad = clamp(demand + (car.towLoad || 0) * 0.45 + 4.5 * st.blipT - brk * 0.25, 0, 1);
  st.load += (targetLoad - st.load) * (1 - Math.exp(-18 * h));
  st.firingHz = (st.rpm / 60) * (p.cyl / (p.stroke === 2 ? 1 : 2));
  return st;
}

// Crank torque (N m) multiplied by the selected overall reduction and divided by
// tire radius. P0 is delivered power, calibrated at the rated road speed. A broad
// power band rolls off at low revs, with clutch slip limiting stationary torque.
export function wheelForce(st, spec, powerScale, cap) {
  if (!st.running || st.shiftCutT > 0 || st.limiter) return 0;
  const p = st.prof;
  const redline = p.redlineRpm * Math.PI / 30;
  const gearSpeed = p.gears[st.gear - 1] * st.vmax * TOP_GEAR_MARGIN;
  const ratio = redline * spec.rWheel / gearSpeed;
  const revs = st.rpm / p.redlineRpm;
  const kart = p.gears.length === 1;
  const band = 1 - (kart ? 0.16 : 0.95) * Math.max(0, 0.88 - revs) ** 2;
  const torque = spec.P0 * powerScale * band / (redline * Math.max(revs, kart ? 0.24 : 0.48));
  const drive = Math.min(cap, torque * ratio / spec.rWheel);
  // Closed-throttle pumping loss acts at the driven wheels only. Decouple at
  // idle and during the rev-matching blip. Fade with brake pressure to avoid
  // double-counting engine braking in the calibrated maxBrakeG.
  const coupled = clamp((st.shaftSpeed / gearSpeed - p.idleRpm / p.redlineRpm) * 6, 0, 1);
  const overrun = coupled * (1 - Math.min(1, st.thr * 5)) * (1 - st.brk) * (1 - st.blipT * 10);
  const drag = spec.mass * (kart ? 0.13 : 0.30) * revs * overrun / p.gears[st.gear - 1];
  return st.force = (st.brk > 0.01 ? 0 : st.thr * drive) - drag;
}
