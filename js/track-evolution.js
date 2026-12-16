// The simulation owns all contact history. Rendering and planning only sample it.
import { clamp, freshTire, sampleSurfaceDeform, stampSurfaceDeform } from './sim-control.js';
import { isDeformableRoadSurface } from './tracks.js';

function createRoadGrid(G) {
  const rows = Math.ceil(G.L / 6);
  const cols = Math.ceil(2 * G.hw);
  return {
    rows, cols, revision: 0,
    rubber: new Float32Array(rows * cols),
    marbles: new Float32Array(rows * cols),
    dirt: new Float32Array(rows * cols),
    gravel: new Float32Array(rows * cols),
    dirtRevision: 0,
  };
}

// Cells are centered at (row + .5, col + .5). Traffic lays down rubber
// where it actually drove, so two heavily used lines can both gain grip.
function roadDelta(grid, i) {
  return 0.010 * grid.rubber[i] - 0.050 * grid.marbles[i] - 0.28 * grid.dirt[i] - 0.22 * grid.gravel[i];
}

export function sampleRoadGrip(R, s, d) {
  const grid = R.trackEvolution;
  if (!grid || Math.abs(d) > R.G.hw) return 1;
  const { rows, cols } = grid;
  const x = s * rows / R.G.L - 0.5;
  const y = clamp((d / R.G.hw + 1) * 0.5 * cols - 0.5, 0, cols - 1);
  const row = Math.floor(x), col = Math.floor(y);
  const r = R.isLoop === false ? clamp(row, 0, rows - 1) : ((row % rows) + rows) % rows;
  const next = R.isLoop === false ? clamp(row + 1, 0, rows - 1) : (r + 1) % rows;
  const a = r * cols + col, b = next * cols + col;
  const offset = col + 1 < cols ? 1 : 0;
  const u = x - row, v = y - col;
  return 1 + (1 - u) * ((1 - v) * roadDelta(grid, a) + v * roadDelta(grid, a + offset))
    + u * ((1 - v) * roadDelta(grid, b) + v * roadDelta(grid, b + offset));
}

function depositRubber(R, c, tire, i, s, d, h) {
  const G = R.G;
  const grid = R.trackEvolution || (R.trackEvolution = createRoadGrid(G));
  const { rows, cols, rubber, marbles } = grid;
  const row = Math.min(rows - 1, Math.floor(s * rows / G.L));
  const col = Math.min(cols - 1, Math.floor((d / G.hw + 1) * 0.5 * cols));
  const j = row * cols + col;
  // Integrate per metre of contact, not per frame or second spent in a bend.
  const distance = c.v * h * rows / G.L;
  const coating = c.tireDirt[i];
  if (coating > 0.02 || grid.dirt[j] || grid.gravel[j]) {
    const before = Math.round(grid.dirt[j] * 255) | (Math.round(grid.gravel[j] * 255) << 8);
    const kind = c.tireDirtKind[i];
    // Scale with material leaving the tread. A faint coating cannot foul an entire straight.
    const shed = coating > 0.02 ? distance * coating * coating * (kind === 'dark_mud' ? 0.48 : 0.34) : 0;
    const sweep = Math.max(0, 1 - distance * 0.14);
    const dirt = grid.dirt[j] * sweep + (kind === 'gravel' ? 0 : shed);
    const gravel = grid.gravel[j] * sweep + (kind === 'gravel' ? shed : 0);
    const total = Math.max(1, dirt + gravel);
    grid.dirt[j] = dirt < 0.001 ? 0 : dirt / total;
    grid.gravel[j] = gravel < 0.001 ? 0 : gravel / total;
    if (R.recordScar) {
      const after = Math.round(grid.dirt[j] * 255) | (Math.round(grid.gravel[j] * 255) << 8);
      R.recordScar(~j, before ^ after);
    }
    grid.dirtRevision++;
  }
  const abrasion = distance * tire.load * (0.5 + tire.temp) * (1 + tire.scrub * 1.5);
  rubber[j] += (1 - rubber[j]) * Math.min(1, 0.012 * abrasion);
  marbles[j] *= Math.max(0, 1 - distance * tire.load * 0.4);
  // Cornering throws loose rubber to the outside. On straights the tread
  // sheds to the near side of the car. Debris past the road edge is lost.
  const side = Math.abs(c.omega) > 0.08 ? -Math.sign(c.omega) : (i % 2 ? -1 : 1);
  const outer = col + side * 3;
  if (outer >= 0 && outer < cols) {
    const k = row * cols + outer;
    marbles[k] += (1 - marbles[k]) * Math.min(1, abrasion * (0.001 + tire.scrub * 0.006));
  }
  grid.revision++;
}

const rut = {}, stamp = {};
function stampWheelRut(R, c, tire, i, s, d, rally) {
  const G = R.G;
  const width = clamp(R.W * 0.135, 0.22, 0.36) * (0.92 + 0.14 * tire.scrub);
  const seg = Math.floor(s / G.ds) % G.N;
  const kerb = d < 0 ? G.kerbL?.[seg] : G.kerbR?.[seg];
  if (!rally && Math.abs(d) < G.hw + (kerb ? 1.35 : 0) + width * 0.78) {
    tire.rutS = null;
    return;
  }
  let dist = Infinity;
  if (tire.rutS !== null) {
    let ds = s - tire.rutS;
    if (R.isLoop !== false) ds -= Math.round(ds / G.L) * G.L;
    dist = Math.hypot(ds, d - tire.rutD);
  }
  if (dist < 0.14) return;
  // wheelGrassWear already accounts for weight, slip and previous passes.
  // Don't amplify existing wear simply by reading back last step's stamp.
  const dig = c.wheelGrassWear[i] || clamp(tire.load * 0.2 + tire.scrub * 0.5, 0, 1);
  stamp.prevS = dist < 8 ? tire.rutS : undefined;
  stamp.prevD = dist < 8 ? tire.rutD : undefined;
  stamp.widthM = width;
  stamp.depth = 0.12 + dig * 0.82;
  stamp.berm = 0.05 + dig * 0.36;
  stamp.tear = dig * 0.95;
  stamp.wear = dig;
  stamp.profile = rally && Math.abs(d) <= G.hw ? R.surfaceDeform?.roadSurface || R.T?.roadSurface || R.roadSurface : 'grass';
  stampSurfaceDeform(R, s, d, stamp);
  tire.rutS = s;
  tire.rutD = d;
}

export function tireGrip(wear, temp = 0.5) {
  const excess = Math.max(0, wear - 0.68);
  const tempMu = 1 - 0.045 * Math.max(0, (temp - 0.8) / 0.2);
  return (1 - 0.04 * wear - 0.35 * excess * excess) * tempMu;
}

// Called before the force solve. Loads and slip come from the previous step.
export function evolveWheelContact(R, c, i, s, d, surface, h, verge = null) {
  if (!c.tireState) c.tireState = Array.from({ length: 4 }, () => freshTire(c.wear, c.tireTemp));
  const tire = c.tireState[i];
  const contact = c.fz[i] > 0 && !c.cornerDmg[i].detached && !c.isAirborne;
  let roadGrip = 1;
  const deform = R.surfaceDeform;
  const rally = isDeformableRoadSurface(deform?.roadSurface || R.T?.roadSurface || R.roadSurface);
  tire.bump = tire.extraCrr = 0;
  if (surface === 'grass' || surface === 'gravel' || surface === 'dirt' || rally) {
    const r = verge || sampleSurfaceDeform(deform, s, d, rut);
    tire.bump = 0.035 * r.berm - 0.065 * r.depth * r.depth;
    tire.extraCrr = 0.07 * r.depth * r.depth + 0.015 * r.berm;
    if (contact && c.v > 0.5) stampWheelRut(R, c, tire, i, s, d, rally);
    else tire.rutS = null;
  } else {
    tire.rutS = null;
    if (surface === 'asphalt' && !rally && Math.abs(d) <= R.G.hw) {
      roadGrip = sampleRoadGrip(R, s, d);
      if (R.trackEvolution?.dirtRevision) tire.extraCrr = 0.18 * Math.max(0, 0.99 - roadGrip);
      if (contact && c.v > 3 && c.pitState === 'none') depositRubber(R, c, tire, i, s, d, h);
    }
  }
  if (tire.flatSpot > 0) {
    tire.angle = (tire.angle + h * c.wheelOmega[i]) % (2 * Math.PI);
    const flat = Math.max(0, Math.cos(tire.angle));
    tire.bump -= 0.002 * tire.flatSpot * flat * flat;
  }
  // The pace planner already accounts for the mean tire set. Apply only
  // the difference here, preserving asymmetry through the force solve.
  return roadGrip * tire.grip;
}

// Integrate the four contact patches after the solve. Temperature and wear
// retain their normalized 0..1 scale for race strategy and instrumentation.
export function updateTireState(R, c, h, lapFrac, modeWear) {
  const neutral = R.sc > 0 || R.vsc > 0 || c.pitState !== 'none';
  const baseWear = lapFrac * R.wearLap * modeWear * c.st.wear * (R.sc > 0 ? 0.3 : R.vsc > 0 ? 0.5 : 1);
  const nominalLoad = Math.max(1, (c.fz[0] + c.fz[1] + c.fz[2] + c.fz[3]) * 0.25);
  let wear = 0, temp = 0;
  for (let i = 0; i < 4; i++) {
    const t = c.tireState[i];
    const loaded = c.fz[i] > 0 && !c.cornerDmg[i].detached && !c.isAirborne;
    const load = t.load = loaded ? clamp(c.fz[i] / nominalLoad, 0, 2.5) : 0;
    const sliding = loaded ? clamp(c.slipPower[i] / (nominalLoad * 18), 0, 1) : 0;
    const scrub = t.scrub = loaded ? Math.min(1, Math.abs(c.alpha[i]) / R.veh.alphaPeak + sliding) : 0;
    const work = load * (0.5 * scrub + 0.15 * (i < 2 ? c.in.brk : c.in.thr));
    // The carcass warms over a lap. Surface flash heating from actual
    // dissipated energy responds much faster than the mode-dependent target.
    const target = neutral ? 0.38 : c.mode === 'push' ? 0.94 : c.mode === 'conserve' ? 0.39 : 0.46;
    const thermal = neutral ? Math.max(2 * lapFrac, 0.012 * h) : 1.25 * lapFrac;
    t.temp = clamp(t.temp + (target + 0.22 * work - t.temp) * thermal + 0.10 * sliding * h, 0, 1);
    const hot = Math.max(0, (t.temp - 0.8) / 0.2);
    // A momentary force saturation is not necessarily a stopped tire.
    // Only a wheel sliding well below road speed can grind one spot down.
    const lock = loaded && c.wheelLock[i] && c.v > 6
      ? Math.max(0, 1 - Math.abs(c.wheelOmega[i]) * R.veh.rWheel / (0.5 * c.v)) : 0;
    const grind = h * sliding * lock * Math.min(1, c.v / 30) * Math.min(1, load);
    // Independent lockups rarely grind the same place on the tire. Retain
    // the deepest individual scar, but charge the wear from every slide.
    t.skid = grind > 0 ? Math.min(1, t.skid + 0.55 * grind) : 0;
    if (t.skid > t.flatSpot) {
      t.flatSpot = t.skid;
      t.angle = 0;
    }
    const stress = loaded ? 0.59 + 0.32 * load + 0.32 * work : 0;
    t.wear = Math.min(1, t.wear + baseWear * stress * (1 + 0.4 * hot) + 0.016 * grind);
    wear += t.wear;
    temp += t.temp;
  }
  c.wear = 0.25 * wear;
  c.tireTemp = 0.25 * temp;
  const setGrip = tireGrip(c.wear, c.tireTemp);
  for (let i = 0; i < 4; i++) {
    const t = c.tireState[i];
    const cold = Math.max(0, 0.46 - t.temp);
    t.grip = tireGrip(t.wear, t.temp) / setGrip * (1 - 0.04 * t.flatSpot - 0.09 * cold);
  }
}
