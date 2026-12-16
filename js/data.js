// Game content: tiers, career branches, upgrades, liveries, names.
// Everything here is data so new series and teams can be added without touching game logic.

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const wrapA = a => { a = (a + Math.PI) % (2 * Math.PI); return a < 0 ? a + Math.PI : a - Math.PI; };

export const MAX_TRACK_DEBRIS = 48;
export const MAX_SPILLS = 120;

// Car footprint: real length lm in meters, width w as a fraction of length. Shared by physics and drawing.
export const CAR = { kart: { lm: 2.0, w: .62 }, formula: { lm: 4.8, w: .42 }, gp: { lm: 5.5, w: .4 }, indy: { lm: 5.1, w: .42 }, gt: { lm: 4.6, w: .47 }, proto: { lm: 4.75, w: .46 }, hyper: { lm: 5.0, w: .47 }, stock: { lm: 4.9, w: .46 }, truck: { lm: 5.2, w: .47 } };

// Normalized body-frame compound colliders (units of halfL, halfW) matched to 3D slot meshes in cars3d*.js.
const openShapes = (wingW, podLy, podHw, rwW) => [
  { kind: 'chassis', slot: 'engineCover', lx: -0.695, ly: 0, hl: 0.255, hw: 0.244 },
  { kind: 'chassis', slot: 'sidepods',    lx: -0.128, ly:  podLy, hl: 0.362, hw: podHw },
  { kind: 'chassis', slot: 'sidepods',    lx: -0.128, ly: -podLy, hl: 0.362, hw: podHw },
  { kind: 'chassis', slot: 'monocoque',   lx: -0.06,  ly: 0, hl: 0.38,  hw: 0.29 },
  { kind: 'chassis', slot: 'monocoque',   lx:  0.66,  ly: 0, hl: 0.34,  hw: 0.16 },
  { kind: 'wing',    slot: 'frontWing',   lx:  0.905, ly: 0, hl: 0.097, hw: wingW, front: true },
  { kind: 'wing',    slot: 'rearWing',    lx: -0.933, ly: 0, hl: 0.087, hw: rwW, front: false },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx:  0.55, ly:  0.83, hl: 0.144, hw: 0.175, front: true,  right: false, ci: 0 },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx:  0.55, ly: -0.83, hl: 0.144, hw: 0.175, front: true,  right: true,  ci: 1 },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx: -0.68, ly:  0.83, hl: 0.152, hw: 0.215, front: false, right: false, ci: 2 },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx: -0.68, ly: -0.83, hl: 0.152, hw: 0.215, front: false, right: true,  ci: 3 },
];
const kartShapes = [
  { kind: 'chassis', slot: 'chassis', lx: -0.02, ly: 0, hl: 0.70,  hw: 0.52 },
  { kind: 'chassis', slot: 'chassis', lx: -0.04, ly: 0, hl: 0.34,  hw: 0.94 },
  { kind: 'chassis', slot: 'bumpers', lx:  0.80, ly: 0, hl: 0.16,  hw: 0.62, front: true },
  { kind: 'chassis', slot: 'bumpers', lx: -0.89, ly: 0, hl: 0.065, hw: 0.90, front: false },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx:  0.61, ly:  0.81, hl: 0.176, hw: 0.145, front: true,  right: false, ci: 0 },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx:  0.61, ly: -0.81, hl: 0.176, hw: 0.145, front: true,  right: true,  ci: 1 },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx: -0.61, ly:  0.81, hl: 0.196, hw: 0.195, front: false, right: false, ci: 2 },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx: -0.61, ly: -0.81, hl: 0.196, hw: 0.195, front: false, right: true,  ci: 3 },
];
const closedAeroShapes = (b, sp, df, rw) => [
  { kind: 'chassis', slot: 'body',     lx: 0.0,   ly: 0, hl: 0.68,  hw: b.midW },
  { kind: 'chassis', slot: 'body',     lx: b.fx,  ly: 0, hl: b.fhl, hw: b.noseW },
  { kind: 'chassis', slot: 'body',     lx: b.rx,  ly: 0, hl: b.rhl, hw: b.tailW },
  { kind: 'chassis', slot: 'splitter', lx: sp.lx, ly: 0, hl: sp.hl, hw: sp.hw, front: true },
  { kind: 'chassis', slot: 'diffuser', lx: df.lx, ly: 0, hl: df.hl, hw: df.hw, front: false },
  { kind: 'wing',    slot: 'rearWing', lx: rw.lx, ly: 0, hl: rw.hl, hw: rw.hw, front: false },
];
const ovalShapes = (b, fb, rb, sp) => [
  { kind: 'chassis', slot: 'body',        lx: 0.0,   ly: 0, hl: 0.68,  hw: b.midW },
  { kind: 'chassis', slot: 'body',        lx: b.fx,  ly: 0, hl: b.fhl, hw: b.noseW },
  { kind: 'chassis', slot: 'body',        lx: b.rx,  ly: 0, hl: b.rhl, hw: b.tailW },
  { kind: 'chassis', slot: 'frontBumper', lx: fb.lx, ly: 0, hl: fb.hl, hw: fb.hw, front: true },
  { kind: 'chassis', slot: 'rearBumper',  lx: rb.lx, ly: 0, hl: rb.hl, hw: rb.hw, front: false },
  { kind: 'wing',    slot: 'spoiler',     lx: sp.lx, ly: 0, hl: sp.hl, hw: sp.hw, front: false },
];
export const CAR_SHAPES = {
  kart: kartShapes,
  formula: openShapes(0.888, 0.47, 0.19, 0.552),
  gp: openShapes(0.969, 0.49, 0.21, 0.572),
  indy: openShapes(0.888, 0.47, 0.19, 0.512),
  gt: closedAeroShapes(
    { midW: 0.944, fx: 0.556, fhl: 0.416, noseW: 0.88, rx: -0.548, rhl: 0.408, tailW: 0.90 },
    { lx: 0.900, hl: 0.088, hw: 0.898 },
    { lx: -0.838, hl: 0.122, hw: 0.720 },
    { lx: -0.879, hl: 0.107, hw: 0.896 },
  ),
  proto: closedAeroShapes(
    { midW: 0.942, fx: 0.580, fhl: 0.420, noseW: 0.88, rx: -0.530, rhl: 0.400, tailW: 0.90 },
    { lx: 0.930, hl: 0.085, hw: 0.981 },
    { lx: -0.872, hl: 0.126, hw: 0.560 },
    { lx: -0.880, hl: 0.140, hw: 0.940 },
  ),
  hyper: closedAeroShapes(
    { midW: 0.894, fx: 0.580, fhl: 0.420, noseW: 0.84, rx: -0.530, rhl: 0.400, tailW: 0.86 },
    { lx: 0.935, hl: 0.115, hw: 0.951 },
    { lx: -0.864, hl: 0.142, hw: 0.720 },
    { lx: -0.919, hl: 0.171, hw: 0.950 },
  ),
  stock: ovalShapes(
    { midW: 0.974, fx: 0.552, fhl: 0.412, noseW: 0.87, rx: -0.546, rhl: 0.406, tailW: 0.90 },
    { lx: 0.900, hl: 0.072, hw: 0.870 },
    { lx: -0.916, hl: 0.036, hw: 0.720 },
    { lx: -0.892, hl: 0.049, hw: 0.800 },
  ),
  truck: ovalShapes(
    { midW: 0.983, fx: 0.550, fhl: 0.410, noseW: 0.86, rx: -0.544, rhl: 0.404, tailW: 0.90 },
    { lx: 0.900, hl: 0.068, hw: 0.860 },
    { lx: -0.908, hl: 0.028, hw: 0.760 },
    { lx: -0.890, hl: 0.044, hw: 0.800 },
  ),
};

// Data-driven modular part specifications: physics, impulse thresholds, aero/grip penalties, debris, and pit repair.
const _CLASS_MASS = { kart: 165, formula: 570, f2: 720, gp: 800, indy: 780, gt: 1320, proto: 930, hyper: 1060, stock: 1500, truck: 1550 };

function _mkSpec(m, o) {
  return {
    mass: o.mass,
    restitution: o.restitution ?? 0.18,
    yieldImpulse: Math.round(m * o.yMul),
    breakImpulse: Math.round(m * o.bMul),
    damageExp: o.damageExp ?? 1.6,
    normalWeight: o.normalWeight ?? 1.0,
    tangentWeight: o.tangentWeight ?? 0.55,
    frontAero: o.frontAero ?? 0,
    rearAero: o.rearAero ?? 0,
    drag: o.drag ?? 0,
    latGrip: o.latGrip ?? 0,
    steerBiasScale: o.steerBiasScale ?? 0,
    detachable: o.detachable ?? true,
    perCorner: !!o.perCorner,
    debrisClass: o.debrisClass ?? 'heavy',
    debrisKind: o.debrisKind ?? 'carbon',
    shatterPieces: o.shatterPieces ?? 2,
    repairable: o.repairable ?? true,
    pitRepairTime: o.pitRepairTime ?? 1.8,
    pitReplaceTime: o.pitReplaceTime ?? 4.8,
    deform: o.deform || { dx: -0.012, dy: -0.008, dz: 0.012, rx: 0.14, ry: 0.10, rz: -0.14 },
  };
}

function _openWheelPartSpecs(kind) {
  const m = _CLASS_MASS[kind];
  const ovalScale = kind === 'indy' ? 1.12 : 1.0;
  return {
    frontWing:   { default: _mkSpec(m, { mass: 11, restitution: 0.16, yMul: 1.45 * ovalScale, bMul: 4.8 * ovalScale, normalWeight: 1.0, tangentWeight: 0.72, frontAero: 0.44, drag: 0.08, steerBiasScale: 0.025, debrisKind: 'wing', shatterPieces: 3, pitRepairTime: 1.6, pitReplaceTime: 5.0, deform: { dx: -0.018, dy: -0.010, dz: 0.014, rx: 0.22, ry: 0.14, rz: -0.20 } }) },
    rearWing:    { default: _mkSpec(m, { mass: 13, restitution: 0.16, yMul: 1.65 * ovalScale, bMul: 5.5 * ovalScale, normalWeight: 1.0, tangentWeight: 0.65, rearAero: 0.46, drag: 0.07, debrisKind: 'wing', shatterPieces: 3, pitRepairTime: 2.0, pitReplaceTime: 6.2, deform: { dx: 0.016, dy: -0.014, dz: 0.012, rx: 0.18, ry: 0.12, rz: 0.18 } }) },
    sidepods:    { default: _mkSpec(m, { mass: 18, restitution: 0.18, yMul: 2.05 * ovalScale, bMul: 7.0 * ovalScale, normalWeight: 0.95, tangentWeight: 0.60, frontAero: 0.06, rearAero: 0.10, drag: 0.10, latGrip: 0.04, debrisKind: 'body', shatterPieces: 2, pitRepairTime: 2.2, pitReplaceTime: 6.5, deform: { dx: -0.008, dy: -0.006, dz: -0.020, rx: 0.12, ry: 0.08, rz: -0.08 } }) },
    engineCover: { default: _mkSpec(m, { mass: 14, restitution: 0.18, yMul: 2.20 * ovalScale, bMul: 7.5 * ovalScale, normalWeight: 0.90, tangentWeight: 0.50, rearAero: 0.08, drag: 0.09, debrisKind: 'body', shatterPieces: 2, pitRepairTime: 1.8, pitReplaceTime: 5.5, deform: { dx: 0.010, dy: -0.008, dz: 0.010, rx: 0.10, ry: 0.08, rz: 0.12 } }) },
    monocoque:   { default: _mkSpec(m, { mass: 65, restitution: 0.20, yMul: 3.20 * ovalScale, bMul: 11.0 * ovalScale, normalWeight: 1.0, tangentWeight: 0.40, frontAero: 0.12, drag: 0.06, latGrip: 0.06, detachable: false, debrisKind: 'body', shatterPieces: 0, repairable: true, pitRepairTime: 2.5, pitReplaceTime: 0, deform: { dx: -0.006, dy: -0.004, dz: 0.006, rx: 0.05, ry: 0.04, rz: -0.05 } }) },
    floor:       { default: _mkSpec(m, { mass: 24, restitution: 0.15, yMul: 2.40 * ovalScale, bMul: 8.2 * ovalScale, normalWeight: 0.90, tangentWeight: 0.70, frontAero: 0.16, rearAero: 0.22, drag: 0.08, latGrip: 0.08, detachable: false, debrisKind: 'carbon', shatterPieces: 0, repairable: true, pitRepairTime: 2.2, pitReplaceTime: 0, deform: { dx: 0, dy: -0.006, dz: 0.008, rx: 0.06, ry: 0.04, rz: -0.04 } }) },
    cockpit:     { default: _mkSpec(m, { mass: 22, restitution: 0.20, yMul: 3.60 * ovalScale, bMul: 12.0 * ovalScale, normalWeight: 1.0, tangentWeight: 0.35, drag: 0.04, detachable: false, debrisKind: 'carbon', shatterPieces: 0, repairable: false, pitRepairTime: 0, pitReplaceTime: 0, deform: { dx: 0, dy: -0.004, dz: 0.004, rx: 0.04, ry: 0.03, rz: -0.03 } }) },
    suspension:  { default: _mkSpec(m, { mass: 16, restitution: 0.18, yMul: 2.10 * ovalScale, bMul: 7.2 * ovalScale, normalWeight: 1.05, tangentWeight: 0.55, latGrip: 0.14, steerBiasScale: 0.09, detachable: false, debrisKind: 'wishbone', shatterPieces: 0, repairable: true, pitRepairTime: 2.4, pitReplaceTime: 0 }) },
    wheels:      { default: _mkSpec(m, { mass: 18, restitution: 0.24, yMul: 2.20 * ovalScale, bMul: 7.5 * ovalScale, normalWeight: 1.10, tangentWeight: 0.65, latGrip: 0.12, steerBiasScale: 0.08, detachable: false, perCorner: true, debrisClass: 'heavy', debrisKind: 'wheel', shatterPieces: 0, repairable: true, pitRepairTime: 1.5, pitReplaceTime: 4.0 }) },
  };
}

function _closedAeroPartSpecs(kind) {
  const m = _CLASS_MASS[kind];
  const isEndur = kind === 'proto' || kind === 'hyper';
  return {
    splitter: { default: _mkSpec(m, { mass: 14, restitution: 0.16, yMul: isEndur ? 1.65 : 1.80, bMul: isEndur ? 5.5 : 6.0, normalWeight: 1.0, tangentWeight: 0.70, frontAero: isEndur ? 0.38 : 0.34, drag: 0.08, steerBiasScale: 0.02, debrisKind: 'wing', shatterPieces: 3, pitRepairTime: 1.6, pitReplaceTime: 4.5, deform: { dx: -0.016, dy: -0.010, dz: 0.012, rx: 0.20, ry: 0.12, rz: -0.18 } }) },
    rearWing: { default: _mkSpec(m, { mass: 16, restitution: 0.16, yMul: isEndur ? 1.85 : 2.00, bMul: isEndur ? 6.0 : 6.5, normalWeight: 1.0, tangentWeight: 0.65, rearAero: isEndur ? 0.42 : 0.36, drag: 0.07, debrisKind: 'wing', shatterPieces: 3, pitRepairTime: 1.9, pitReplaceTime: 5.8, deform: { dx: 0.014, dy: -0.014, dz: 0.012, rx: 0.18, ry: 0.12, rz: 0.18 } }) },
    diffuser: { default: _mkSpec(m, { mass: 15, restitution: 0.15, yMul: 1.80, bMul: 6.0, normalWeight: 0.95, tangentWeight: 0.65, rearAero: 0.26, drag: 0.08, latGrip: 0.04, debrisKind: 'carbon', shatterPieces: 2, pitRepairTime: 1.8, pitReplaceTime: 5.0, deform: { dx: 0.014, dy: -0.010, dz: 0.010, rx: 0.14, ry: 0.10, rz: 0.14 } }) },
    body:     { default: _mkSpec(m, { mass: 95, restitution: 0.18, yMul: 2.80, bMul: 10.0, normalWeight: 0.95, tangentWeight: 0.45, frontAero: 0.08, rearAero: 0.08, drag: 0.09, latGrip: 0.05, detachable: false, debrisKind: 'body', shatterPieces: 0, repairable: true, pitRepairTime: 2.2, pitReplaceTime: 0, deform: { dx: -0.006, dy: -0.004, dz: 0.006, rx: 0.05, ry: 0.04, rz: -0.05 } }) },
    cockpit:  { default: _mkSpec(m, { mass: 45, restitution: 0.18, yMul: 3.50, bMul: 12.0, normalWeight: 1.0, tangentWeight: 0.35, drag: 0.04, detachable: false, debrisKind: 'body', shatterPieces: 0, repairable: false, pitRepairTime: 0, pitReplaceTime: 0, deform: { dx: 0, dy: -0.004, dz: 0.004, rx: 0.04, ry: 0.03, rz: -0.03 } }) },
    wheels:   { default: _mkSpec(m, { mass: 22, restitution: 0.22, yMul: 2.80, bMul: 9.0, normalWeight: 1.05, tangentWeight: 0.55, latGrip: 0.10, steerBiasScale: 0.07, detachable: false, perCorner: true, debrisClass: 'heavy', debrisKind: 'wheel', shatterPieces: 0, repairable: true, pitRepairTime: 1.5, pitReplaceTime: 4.0 }) },
  };
}

function _ovalPartSpecs(kind) {
  const m = _CLASS_MASS[kind];
  return {
    frontBumper: { default: _mkSpec(m, { mass: 22, restitution: 0.19, yMul: 2.50, bMul: 8.5, normalWeight: 1.0, tangentWeight: 0.45, frontAero: 0.16, drag: 0.09, steerBiasScale: 0.02, debrisKind: 'body', shatterPieces: 2, pitRepairTime: 1.8, pitReplaceTime: 4.5, deform: { dx: -0.016, dy: -0.010, dz: 0.012, rx: 0.16, ry: 0.12, rz: -0.16 } }) },
    rearBumper:  { default: _mkSpec(m, { mass: 20, restitution: 0.19, yMul: 2.60, bMul: 8.8, normalWeight: 1.0, tangentWeight: 0.45, rearAero: 0.08, drag: 0.08, debrisKind: 'body', shatterPieces: 2, pitRepairTime: 1.8, pitReplaceTime: 4.5, deform: { dx: 0.016, dy: -0.010, dz: 0.012, rx: 0.14, ry: 0.10, rz: 0.14 } }) },
    spoiler:     { default: _mkSpec(m, { mass: 12, restitution: 0.16, yMul: 2.20, bMul: 7.2, normalWeight: 0.95, tangentWeight: 0.60, rearAero: 0.22, drag: 0.06, debrisKind: 'wing', shatterPieces: 2, pitRepairTime: 1.5, pitReplaceTime: 4.2, deform: { dx: 0.014, dy: -0.010, dz: 0.010, rx: 0.18, ry: 0.10, rz: 0.18 } }) },
    body:        { default: _mkSpec(m, { mass: 120, restitution: 0.20, yMul: 3.50, bMul: 12.5, normalWeight: 0.95, tangentWeight: 0.40, frontAero: 0.06, rearAero: 0.06, drag: 0.08, latGrip: 0.04, detachable: false, debrisKind: 'body', shatterPieces: 0, repairable: true, pitRepairTime: 2.2, pitReplaceTime: 0, deform: { dx: -0.005, dy: -0.004, dz: 0.005, rx: 0.04, ry: 0.03, rz: -0.04 } }) },
    wheels:      { default: _mkSpec(m, { mass: 24, restitution: 0.22, yMul: 3.20, bMul: 10.5, normalWeight: 1.05, tangentWeight: 0.50, latGrip: 0.10, steerBiasScale: 0.07, detachable: false, perCorner: true, debrisClass: 'heavy', debrisKind: 'wheel', shatterPieces: 0, repairable: true, pitRepairTime: 1.5, pitReplaceTime: 4.0 }) },
  };
}

function _kartPartSpecs() {
  const m = _CLASS_MASS.kart;
  return {
    bumpers: { default: _mkSpec(m, { mass: 6, restitution: 0.22, yMul: 2.00, bMul: 7.0, normalWeight: 1.0, tangentWeight: 0.55, drag: 0.06, latGrip: 0.05, debrisKind: 'body', shatterPieces: 2, pitRepairTime: 1.2, pitReplaceTime: 3.5, deform: { dx: -0.014, dy: -0.008, dz: 0.012, rx: 0.16, ry: 0.12, rz: -0.14 } }) },
    chassis: { default: _mkSpec(m, { mass: 32, restitution: 0.20, yMul: 3.00, bMul: 10.0, normalWeight: 1.0, tangentWeight: 0.45, drag: 0.05, latGrip: 0.08, steerBiasScale: 0.05, detachable: false, debrisKind: 'body', shatterPieces: 0, repairable: true, pitRepairTime: 1.8, pitReplaceTime: 0, deform: { dx: -0.005, dy: -0.004, dz: 0.005, rx: 0.04, ry: 0.03, rz: -0.04 } }) },
    wheels:  { default: _mkSpec(m, { mass: 5, restitution: 0.24, yMul: 2.20, bMul: 7.5, normalWeight: 1.05, tangentWeight: 0.55, latGrip: 0.12, steerBiasScale: 0.08, detachable: false, perCorner: true, debrisClass: 'heavy', debrisKind: 'wheel', shatterPieces: 0, repairable: true, pitRepairTime: 1.0, pitReplaceTime: 3.0 }) },
  };
}

export const PART_SPECS = {
  kart: _kartPartSpecs(),
  formula: _openWheelPartSpecs('formula'),
  f2: _openWheelPartSpecs('f2'),
  gp: _openWheelPartSpecs('gp'),
  indy: _openWheelPartSpecs('indy'),
  gt: _closedAeroPartSpecs('gt'),
  proto: _closedAeroPartSpecs('proto'),
  hyper: _closedAeroPartSpecs('hyper'),
  stock: _ovalPartSpecs('stock'),
  truck: _ovalPartSpecs('truck'),
};

export function registerPartSpec(kind, slot, variantId, spec) {
  if (!PART_SPECS[kind]) PART_SPECS[kind] = {};
  if (!PART_SPECS[kind][slot]) PART_SPECS[kind][slot] = {};
  const base = PART_SPECS[kind][slot].default || _mkSpec(_CLASS_MASS[kind] || 800, { mass: 12, yMul: 1.8, bMul: 6.0 });
  PART_SPECS[kind][slot][variantId] = { ...base, ...spec };
  return PART_SPECS[kind][slot][variantId];
}

export function getPartSpec(kind, slot, variantId = 'default') {
  const slotMap = PART_SPECS[kind]?.[slot];
  if (!slotMap) return null;
  return slotMap[variantId] || slotMap.default || null;
}

// Upgrade-ready non-default part variants
registerPartSpec('gp', 'frontWing', 'reinforced', {
  mass: 14,
  yieldImpulse: Math.round(_CLASS_MASS.gp * 2.15),
  breakImpulse: Math.round(_CLASS_MASS.gp * 6.8),
  frontAero: 0.40,
  pitReplaceTime: 5.5,
});
registerPartSpec('gp', 'frontWing', 'lightweight', {
  mass: 8,
  yieldImpulse: Math.round(_CLASS_MASS.gp * 1.15),
  breakImpulse: Math.round(_CLASS_MASS.gp * 3.8),
  frontAero: 0.50,
  pitReplaceTime: 4.5,
});
registerPartSpec('gt', 'splitter', 'reinforced', {
  mass: 18,
  yieldImpulse: Math.round(_CLASS_MASS.gt * 2.40),
  breakImpulse: Math.round(_CLASS_MASS.gt * 7.8),
  frontAero: 0.31,
  pitReplaceTime: 5.0,
});
registerPartSpec('stock', 'frontBumper', 'reinforced', {
  mass: 28,
  yieldImpulse: Math.round(_CLASS_MASS.stock * 3.20),
  breakImpulse: Math.round(_CLASS_MASS.stock * 10.5),
  frontAero: 0.14,
  pitReplaceTime: 5.2,
});

export const PTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];

// feat: series-specific systems (see skills.js)
// field: AI pace multiplier, calibrated so every series has the same climb from rookie to champion
// budget: total cost of the series garage in dollars (real-world scale); purse: prize fund per race
// dur: target race length in game seconds; laps derive from each circuit's lap time
// wear: total tire wear over a race on Normal (1 = fully worn)
export const TIERS = [
  { id: 'kart',  n: 'Kart Club',      car: 'kart',    depth: 0, parent: null,    unlock: 0,     budget: 40000, purse: 940,    dur: 130,  incidentResponseMode: 'marshals', pits: false, wear: .45, field: 1.00, vmax: 100, liv: 'kart',   tracks: ['newcastle', 'southgarda'], feat: {} },
  { id: 'f4',    n: 'Formula 4',      car: 'formula', depth: 1, parent: 'kart',  unlock: 200,    budget: 450000, purse: 9000,   dur: 170, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 235, liv: 'open',   tracks: ['monza', 'silverstone', 'spa'], feat: {} },
  { id: 'f2',    n: 'Formula 2',      car: 'formula', spec: 'f2', depth: 2, parent: 'f4',    unlock: 600,   budget: 2800000, purse: 52000,  dur: 210, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 290, liv: 'open',   tracks: ['monza', 'spa', 'silverstone', 'monaco'], feat: { drs: 1 } },
  { id: 'gp',    n: 'Grand Prix',     car: 'gp',      depth: 3, parent: 'f2',    unlock: 1800, budget: 140000000, purse: 2100000,  dur: 250, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 345, liv: 'open',   tracks: ['monza', 'spa', 'silverstone', 'suzuka', 'monaco'], feat: { om: 1, aa: 1 } },
  { id: 'nxt',   n: 'Indy NXT',       car: 'indy',    depth: 2, parent: 'f4',    unlock: 600,   budget: 1100000, purse: 21000,   dur: 210, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 300, liv: 'indy',   tracks: ['indy', 'longbeach', 'roadamerica', 'iowa'], feat: { p2p: 1 } },
  { id: 'indy',  n: 'IndyCar',        car: 'indy',    depth: 3, parent: 'nxt',   unlock: 1800, budget: 7500000, purse: 120000,  dur: 250, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 370, liv: 'indy',   tracks: ['indy', 'longbeach', 'roadamerica', 'iowa'], feat: { p2p: 1, hybrid: 1 } },
  { id: 'late',  n: 'Late Models',    car: 'stock',   depth: 1, parent: 'kart',  unlock: 200,    budget: 120000, purse: 3100,   dur: 170, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 190, liv: 'stock',  tracks: ['bristol', 'martinsville', 'iowa'], feat: { draft: 1, twotire: 1 } },
  { id: 'truck', n: 'Truck Series',   car: 'truck',   depth: 2, parent: 'late',  unlock: 600,   budget: 3500000, purse: 83000,   dur: 210, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 280, liv: 'stock',  tracks: ['bristol', 'martinsville', 'daytona', 'iowa'], feat: { draft: 1, twotire: 1 } },
  { id: 'cup',   n: 'Cup Series',     car: 'stock',   depth: 3, parent: 'truck', unlock: 1800, budget: 20000000, purse: 430000,  dur: 250, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 320, liv: 'stock',  tracks: ['daytona', 'talladega', 'bristol', 'martinsville'], feat: { draft: 1, twotire: 1 } },
  { id: 'gt4',   n: 'GT4',            car: 'gt',      depth: 1, parent: 'kart',  unlock: 200,    budget: 450000, purse: 8700,   dur: 170, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 240, liv: 'sports', tracks: ['silverstone', 'spa', 'sebring'], feat: { bop: 1 } },
  { id: 'gt3',   n: 'GT3',            car: 'gt',      depth: 2, parent: 'gt4',   unlock: 600,   budget: 1800000, purse: 34000,   dur: 210, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 285, liv: 'sports', tracks: ['spa', 'sebring', 'daytonarc', 'lemans'], feat: { bop: 1 } },
  { id: 'lmp2',  n: 'LMP2',           car: 'proto',   depth: 3, parent: 'gt3',   unlock: 1800, budget: 4500000, purse: 76000,  dur: 250, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 330, liv: 'sports', tracks: ['lemans', 'spa', 'sebring', 'daytonarc'], feat: { fuel: 1 } },
  { id: 'hyper', n: 'Hypercar',       car: 'hyper',   depth: 4, parent: 'lmp2',  unlock: 5400,budget: 90000000, purse: 1200000, dur: 290, incidentResponseMode: 'safety_car', pits: true,  wear: 1.3, field: 1.00, vmax: 345, liv: 'sports', tracks: ['lemans', 'spa', 'sebring', 'daytonarc'], feat: { fuel: 1, hybrid: 1 } },
];
export const TIER = Object.fromEntries(TIERS.map(t => [t.id, t]));

export const BRANCHES = [
  { n: 'Karting', ids: ['kart'] },
  { n: 'Open-wheel', from: 'kart', ids: ['f4', 'f2', 'gp'] },
  { n: 'American open-wheel', from: 'f4', ids: ['nxt', 'indy'] },
  { n: 'Stock car', from: 'kart', ids: ['late', 'truck', 'cup'] },
  { n: 'Sports car and endurance', from: 'kart', ids: ['gt4', 'gt3', 'lmp2', 'hyper'] },
  { n: 'Rally', from: 'kart', ids: [], soon: true },
];


// [primary, secondary, team] — fictional teams in colour schemes typical of each discipline
export const LIV = {
  kart: [['#ffd200', '#111111', 'Bolt Karting'], ['#00a3e0', '#ffffff', 'Wave KC'], ['#2bb24c', '#ffffff', 'Clover Kart'], ['#ff7f00', '#111111', 'Tiger Kart'], ['#e6007e', '#ffffff', 'Nova Kart'], ['#6b2fa3', '#ffd200', 'Royal Kart'], ['#ffffff', '#0b3d91', 'Polar Kart'], ['#111111', '#ff2a1a', 'Ink Kart'], ['#9fe000', '#111111', 'Lime Kart'], ['#0b3d91', '#ff7f00', 'Comet Kart']],
  open: [['#d40000', '#ffd700', 'Rossa Veloce'], ['#c0c4c8', '#00a19b', 'Argento Works'], ['#ff8000', '#2a6fdb', 'Arancia Racing'], ['#16234d', '#e8102c', 'Nightfall Racing'], ['#00594f', '#c6f000', 'Verdant GP'], ['#f05fa5', '#1f5fd6', 'Rosa Motorsport'], ['#0a3b8c', '#ffffff', 'Albion Engineering'], ['#f2f2f2', '#d0021b', 'Lakeshore Racing'], ['#1c2a6b', '#e10600', 'Halcyon Racing'], ['#111111', '#c9a43b', 'Obsidian GP']],
  indy: [['#e10600', '#ffffff', 'Crimson Speedway'], ['#111111', '#ffd200', 'Hornet Racing'], ['#0b3d91', '#ffffff', 'Lakefront Motorsports'], ['#ff7f00', '#0b2a5b', 'Tangerine Racing'], ['#ffffff', '#e10600', 'Gateway Racing'], ['#2bb24c', '#111111', 'Prairie Racing'], ['#6b2fa3', '#ffd200', 'Violet Racing'], ['#00a3e0', '#ff4f9a', 'Coastline Racing'], ['#c8c8c8', '#111111', 'Foundry Racing'], ['#d4af37', '#111111', 'Goldline Racing']],
  stock: [['#ffd200', '#2bb24c', 'Sunburst Motorsports'], ['#e10600', '#111111', 'Firebrand Racing'], ['#0b3d91', '#ff7f00', 'Bluegrass Racing'], ['#9fe000', '#111111', 'Limelight Racing'], ['#6b2fa3', '#ffffff', 'Royal Racing'], ['#ffffff', '#0b3d91', 'Freedom Racing'], ['#111111', '#e10600', 'Blackjack Motorsports'], ['#00a3e0', '#ffd200', 'Skyline Racing'], ['#ff4f9a', '#111111', 'Flamingo Racing'], ['#ff7f00', '#ffffff', 'Ember Racing']],
  sports: [['#ffffff', '#d40000', 'Northlight Motorsport'], ['#e10600', '#111111', 'Okami Racing'], ['#d40000', '#ffd700', 'Corsa Rossa'], ['#111111', '#c9a43b', 'Noir Endurance'], ['#c0c4c8', '#00a19b', 'Silverline'], ['#0b3d91', '#a3e3ff', 'Azure Endurance'], ['#ffffff', '#111111', 'Monochrome Racing'], ['#ff7f00', '#111111', 'Ember GT'], ['#00594f', '#c6f000', 'Racing Green Works'], ['#e6007e', '#111111', 'Magenta Motorsport']],
};

export const DRIVERS = ['Vasquez', 'Okafor', 'Lindqvist', 'Moreau', 'Tanaka', 'Brennan', 'Halloran', 'Castellano', 'Novak', 'Achterberg', 'Ferreira', 'Kowalczyk', 'Mbeki', 'Sorensen', 'Duval', 'Ishikawa', 'Rourke', 'Petrakis', 'Lindgren', 'Abernathy', 'Quintero', 'Varga', 'Delacroix', 'Nakamura', 'Whitfield', 'Oyelaran', 'Brandt', 'Marchetti', 'Calloway', 'Strand', 'Haddad', 'Pellegrini', 'Okonkwo', 'Tremblay', 'Jansen', 'Romero', 'Kask', 'Albrecht', 'Sato', 'McAllister'];
