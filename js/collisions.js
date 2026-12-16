// 2D OBB Collision Detection, Sequential Impulse Solver & Barrier Impacts
import { CAR_SHAPES, getPartSpec, clamp } from './data.js';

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

function satOBB(ax, ay, aTheta, aHL, aHW, bx, by, bTheta, bHL, bHW, out = null) {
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

  const p1 = (rfx - x1) * rnx + (rfy - y1) * rny;
  const p2 = (rfx - x2) * rnx + (rfy - y2) * rny;
  if (out) {
    // Debris uses only the contact centroid, never a persistent manifold.
    out.pen = minPen; out.nx = nx; out.ny = ny;
    out.px = p1 < -1e-4 ? x2 : p2 < -1e-4 ? x1 : (x1 + x2) * 0.5;
    out.py = p1 < -1e-4 ? y2 : p2 < -1e-4 ? y1 : (y1 + y2) * 0.5;
    return out;
  }
  const points = [];
  if (p1 >= -1e-4) points.push({ x: x1, y: y1, pen: Math.max(0, p1), jnAcc: 0, jtAcc: 0 });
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

function isPartSkipped(car, s) {
  if (s.kind === 'wheel' && s.ci !== undefined && car.cornerDmg?.[s.ci]?.detached) return true;
  if (s.slot && car.slotDmg?.[s.slot]) {
    const sd = car.slotDmg[s.slot];
    if (sd.detached || sd.intact === false || (sd.D ?? 0) >= 1) return true;
  }
  if (s.kind === 'wing' && s.front && (car.frontAeroLoss || 0) > 0.35 && !car.slotDmg?.[s.slot]) return true;
  if (s.kind === 'wing' && !s.front && (car.rearAeroLoss || 0) > 0.35 && !car.slotDmg?.[s.slot]) return true;
  return false;
}

function satOBBCircle(ax, ay, aTheta, aHL, aHW, cx, cy, r, out) {
  const cos = Math.cos(aTheta), sin = Math.sin(aTheta);
  const dx = cx - ax, dy = cy - ay;
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  const clx = clamp(lx, -aHL, aHL);
  const cly = clamp(ly, -aHW, aHW);
  let nxL = lx - clx, nyL = ly - cly;
  let dist = Math.hypot(nxL, nyL);
  let pen = 0;
  if (dist > 1e-6) {
    if (dist >= r) return null;
    pen = r - dist;
    nxL /= dist; nyL /= dist;
  } else {
    const dxEdge = aHL - Math.abs(lx);
    const dyEdge = aHW - Math.abs(ly);
    if (dxEdge < dyEdge) {
      nxL = lx >= 0 ? 1 : -1; nyL = 0; pen = dxEdge + r;
    } else {
      nxL = 0; nyL = ly >= 0 ? 1 : -1; pen = dyEdge + r;
    }
  }
  const nx = cos * nxL - sin * nyL;
  const ny = sin * nxL + cos * nyL;
  const px = ax + cos * clx - sin * cly;
  const py = ay + sin * clx + cos * cly;
  out.pen = pen; out.nx = nx; out.ny = ny; out.px = px; out.py = py;
  return out;
}

const debrisContact = {};
export function collideCarWithDebris(car, deb, halfL, halfW, carKind, openWheel = false, out = null) {
  if (Math.abs((car.z || 0) - (deb.z || 0)) > 0.85) return null;
  const shapes = CAR_SHAPES[carKind] || (openWheel ? CAR_SHAPES.gp : CAR_SHAPES.gt);
  const cosA = Math.cos(car.theta), sinA = Math.sin(car.theta);
  let best = null;
  const isCyl = deb.shape === 'cylinder';
  const debR = Math.max(0.16, deb.radius || Math.max(deb.hl || 0.25, deb.hw || 0.25));
  for (let i = 0; i < shapes.length; i++) {
    const sa = shapes[i];
    if (isPartSkipped(car, sa)) continue;
    const sax = car.x + cosA * (sa.lx * halfL) - sinA * (sa.ly * halfW);
    const say = car.y + sinA * (sa.lx * halfL) + cosA * (sa.ly * halfW);
    const aTheta = (sa.kind === 'wheel' && sa.front) ? car.theta + (car.steerAngle || 0) : car.theta;
    const col = isCyl
      ? satOBBCircle(sax, say, aTheta, sa.hl * halfL, sa.hw * halfW, deb.x, deb.y, debR, debrisContact)
      : satOBB(sax, say, aTheta, sa.hl * halfL, sa.hw * halfW, deb.x, deb.y, deb.theta || 0, Math.max(0.14, deb.hl || 0.25), Math.max(0.14, deb.hw || 0.25), debrisContact);
    if (!col) continue;
    if (!best || col.pen > best.pen) {
      best = Object.assign(out || best || {}, col);
      best.hit = true;
      best.slot = sa.slot || null;
      best.cornerIdx = sa.ci ?? -1;
    }
  }
  return best;
}

// 3D crash response: converts a planar impact impulse at a world contact point into pitch/roll rate
// (nose-dive, inside wheels hiking, slap-back) plus a vertical wedge pop on hard hits.
function apply3DImpactTorque(car, jx, jy, px, py, mass, Ix, Iy, hcg, skipVz = false) {
  const jMag = Math.hypot(jx, jy);
  if (!(jMag >= mass * 0.25)) return 0;
  const cosT = Math.cos(car.theta), sinT = Math.sin(car.theta);
  const dx = px - car.x, dy = py - car.y;
  const jLon = jx * cosT + jy * sinT;
  const jLat = -jx * sinT + jy * cosT;
  const rLon = dx * cosT + dy * sinT;
  const rLat = -dx * sinT + dy * cosT;
  const jz = jMag > mass * 1.8 ? Math.min(mass * 3.0, (jMag - mass * 1.8) * 0.14) : 0;
  const dPitch = clamp((jLon * hcg * 1.15 + jz * rLon * 0.45) / Iy, -4.8, 4.8);
  const dRoll = clamp((jLat * hcg * 1.35 + jz * rLat * 0.55) / Ix, -6.2, 6.2);
  car.pitchRate = clamp((car.pitchRate || 0) + dPitch, -8, 8);
  car.rollRate = clamp((car.rollRate || 0) + dRoll, -10, 10);
  if (!skipVz && jz > 0 && (car.z || 0) < 0.25) {
    const dvz = clamp(jz / mass, 0, 2.8);
    car.vz = Math.min(5.2, (car.vz || 0) + dvz);
    if (dvz > 0.35) car.z = Math.max(car.z || 0, 0.02);
  }
  return jMag;
}

export function collectCarContacts(a, b, halfL, halfW, massA, IzA, massB, IzB, opts = {}) {
  const zBand = 0.9
    + Math.abs(Math.sin(a.roll || 0)) * halfW + Math.abs(Math.sin(b.roll || 0)) * halfW
    + Math.abs(Math.sin(a.pitch || 0)) * halfL * 0.5 + Math.abs(Math.sin(b.pitch || 0)) * halfL * 0.5;
  if (Math.abs((a.z || 0) - (b.z || 0)) > zBand) return null;
  const yawResist = Math.max(1, opts.yawResist || 1);
  const shapes = CAR_SHAPES[opts.carKind] || (opts.openWheel ? CAR_SHAPES.gp : CAR_SHAPES.gt);
  const cosA = Math.cos(a.theta), sinA = Math.sin(a.theta);
  const cosB = Math.cos(b.theta), sinB = Math.sin(b.theta);
  const aTilted = Math.abs(a.roll || 0) > 0.15 || Math.abs(a.pitch || 0) > 0.15;
  const bTilted = Math.abs(b.roll || 0) > 0.15 || Math.abs(b.pitch || 0) > 0.15;
  const aHlScale = aTilted ? Math.max(0.65, Math.abs(Math.cos(a.pitch || 0))) : 1;
  const aHwScale = aTilted ? Math.max(0.65, Math.abs(Math.cos(a.roll || 0))) : 1;
  const aHlPad = aTilted ? Math.abs(Math.sin(a.pitch || 0)) * 0.45 : 0;
  const aHwPad = aTilted ? Math.abs(Math.sin(a.roll || 0)) * 0.45 : 0;
  const bHlScale = bTilted ? Math.max(0.65, Math.abs(Math.cos(b.pitch || 0))) : 1;
  const bHwScale = bTilted ? Math.max(0.65, Math.abs(Math.cos(b.roll || 0))) : 1;
  const bHlPad = bTilted ? Math.abs(Math.sin(b.pitch || 0)) * 0.45 : 0;
  const bHwPad = bTilted ? Math.abs(Math.sin(b.roll || 0)) * 0.45 : 0;
  const exposedWheels = !!(opts.openWheel || opts.carKind === 'kart');

  const hits = [];
  for (let i = 0; i < shapes.length; i++) {
    const sa = shapes[i];
    if (isPartSkipped(a, sa)) continue;
    const sax = a.x + cosA * (sa.lx * halfL) - sinA * (sa.ly * halfW);
    const say = a.y + sinA * (sa.lx * halfL) + cosA * (sa.ly * halfW);
    const aWheel = sa.kind === 'wheel';
    for (let j = 0; j < shapes.length; j++) {
      const sb = shapes[j];
      if (isPartSkipped(b, sb)) continue;
      const sbx = b.x + cosB * (sb.lx * halfL) - sinB * (sb.ly * halfW);
      const sby = b.y + sinB * (sb.lx * halfL) + cosB * (sb.ly * halfW);
      const bWheel = sb.kind === 'wheel';
      const aHL = sa.hl * halfL * aHlScale + aHlPad;
      const aHW = sa.hw * halfW * aHwScale + aHwPad;
      const bHL = sb.hl * halfL * bHlScale + bHlPad;
      const bHW = sb.hw * halfW * bHwScale + bHwPad;
      const rSum = aHL + bHL + aHW + bHW;
      const dxP = sbx - sax, dyP = sby - say;
      if (dxP * dxP + dyP * dyP > rSum * rSum) continue;
      const aTheta = (aWheel && sa.front) ? a.theta + (a.steerAngle || 0) : a.theta;
      const bTheta = (bWheel && sb.front) ? b.theta + (b.steerAngle || 0) : b.theta;
      const col = satOBB(sax, say, aTheta, aHL, aHW, sbx, sby, bTheta, bHL, bHW);
      if (!col) continue;
      let contactKind, mu, prio, wa = null, wb = null;
      if (exposedWheels && aWheel && bWheel) {
        const isFrontRear = (sa.front && !sb.front) || (!sa.front && sb.front);
        contactKind = isFrontRear ? 'wheelCandidate' : 'wheelRub';
        mu = isFrontRear ? 0.55 : 1.15;
        prio = isFrontRear ? 3 : 2;
        wa = sa;
        wb = sb;
      } else if (exposedWheels && (aWheel || bWheel)) {
        contactKind = 'chassis';
        mu = 0.65;
        prio = 1;
      } else {
        contactKind = 'chassis';
        mu = 0.35;
        prio = 0;
      }
      let e = 0.18;
      if (opts.carKind) {
        const pk = opts.partKind || opts.carKind;
        const spA = getPartSpec(pk, sa.slot, a.parts?.[sa.slot] || 'default');
        const spB = getPartSpec(pk, sb.slot, b.parts?.[sb.slot] || 'default');
        if (spA && spB) e = 0.5 * (spA.restitution + spB.restitution);
        else if (spA) e = spA.restitution;
        else if (spB) e = spB.restitution;
      }
      hits.push({
        col, contactKind, mu, e, prio, wa, wb,
        slotA: sa.slot || null, slotB: sb.slot || null,
        cornerA: sa.ci ?? -1, cornerB: sb.ci ?? -1,
      });
    }
  }
  if (hits.length === 0) return null;

  let best = hits[0];
  for (let k = 1; k < hits.length; k++) {
    const h = hits[k];
    if (h.prio > best.prio || (h.prio === best.prio && h.col.pen > best.col.pen)) best = h;
  }

  const points = [];
  for (let k = 0; k < best.col.points.length && points.length < 4; k++) {
    const p = best.col.points[k];
    points.push({
      x: p.x, y: p.y, pen: best.col.pen, nx: best.col.nx, ny: best.col.ny,
      mu: best.mu, e: best.e, prio: best.prio,
      slotA: best.slotA, slotB: best.slotB,
      cornerA: best.cornerA, cornerB: best.cornerB,
      jnAcc: 0, jtAcc: 0,
    });
  }

  if (hits.length > 1 && points.length < 4) {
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
          mu: h.mu, e: h.e, prio: h.prio,
          slotA: h.slotA, slotB: h.slotB,
          cornerA: h.cornerA, cornerB: h.cornerB,
          jnAcc: 0, jtAcc: 0,
        });
      }
    }
    others.sort((u, v) => v.pen - u.pen || v.prio - u.prio);
    for (let k = 0; k < others.length && points.length < 4; k++) {
      const cand = others[k];
      let distinct = true;
      for (let m = 0; m < points.length; m++) {
        const q = points[m];
        const sameSlots = cand.slotA === q.slotA && cand.slotB === q.slotB;
        const minDist = sameSlots ? 0.15 : 0.05;
        if (Math.hypot(cand.x - q.x, cand.y - q.y) <= minDist && (cand.nx * q.nx + cand.ny * q.ny) >= 0.92) {
          distinct = false;
          break;
        }
      }
      if (distinct) points.push(cand);
    }
  }

  return {
    a, b, massA, IzA, massB, IzB, halfL, halfW, carKind: opts.carKind,
    nx: best.col.nx, ny: best.col.ny, pen: best.col.pen, px: best.col.px, py: best.col.py, points,
    e: best.e, mu: best.mu, contactKind: best.contactKind, wa: best.wa, wb: best.wb, yawResist,
    Ix: opts.Ix || IzA * 0.35, Iy: opts.Iy || IzA * 0.85, hcg: opts.hcg || 0.38,
    rWheel: opts.rWheel || (opts.carKind === 'kart' ? 0.14 : 0.34),
    Iwheel: opts.Iwheel || (opts.carKind === 'kart' ? 0.18 : 1.15),
    slotA: best.slotA || null, slotB: best.slotB || null,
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
      // Spinning cars transfer full angular impulse so swinging noses/tails deflect instead of clipping
      const yawScaleA = (c.contactKind === 'chassis' && c.yawResist > 1 && Math.abs(a.omega || 0) < 1.5 && !(a.spinT > 0)) ? c.yawResist : 1;
      const yawScaleB = (c.contactKind === 'chassis' && c.yawResist > 1 && Math.abs(b.omega || 0) < 1.5 && !(b.spinT > 0)) ? c.yawResist : 1;
      const invIzA = 1 / (IzA * yawScaleA);
      const invIzB = 1 / (IzB * yawScaleB);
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
        const bias = (vn < 0 && pt.pen > 0.02) ? Math.min(2.5, (pt.pen - 0.02) * 12) : 0;
        const rest = (iter === 0 && vn < -1.0) ? Math.max(-e * vn, bias) : bias;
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
  for (let iter = 0; iter < 6; iter++) {
    for (let k = 0; k < contacts.length; k++) {
      const c = contacts[k];
      const { a, b, massA, massB, dx0, dy0 } = c;
      const invMassA = 1 / massA, invMassB = 1 / massB, invMassSum = invMassA + invMassB;
      const pNorms = posConstraints[k];
      for (let m = 0; m < pNorms.length; m++) {
        const pn = pNorms[m];
        const curPen = pn.pen - (((b.x - a.x) - dx0) * pn.nx + ((b.y - a.y) - dy0) * pn.ny);
        if (curPen <= 0.002) continue;
        const corr = (curPen - 0.002) * 0.85 / invMassSum;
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
    let leading = null, trailing = null, launched = null, closingV = 0, victimCorner = -1;

    if (contactKind === 'wheelCandidate') {
      leading = wb.front ? a : b;
      trailing = wb.front ? b : a;
      const wTrail = trailing === a ? wa : wb;
      const wLead = wb.front ? wa : wb;
      const ciTrail = (wTrail.front ? 0 : 2) + (wTrail.right ? 1 : 0);
      const ciLead = (wLead.front ? 0 : 2) + (wLead.right ? 1 : 0);
      victimCorner = ciTrail;
      const cosL = Math.cos(leading.theta), sinL = Math.sin(leading.theta);
      const lonClosing = (trailing.vx - leading.vx) * cosL + (trailing.vy - leading.vy) * sinL;
      closingV = Math.max(-relVn0, lonClosing);
      if (closingV > 1.5 && totalJn > 0) {
        const mLead = wb.front ? c.massA : c.massB;
        const mTrail = wb.front ? c.massB : c.massA;
        const Ix = (wb.front ? c.IzB : c.IzA) * 0.25 || 220;
        const Iy = (wb.front ? c.IzB : c.IzA) * 0.80 || 700;
        const rW = c.rWheel || 0.34;
        const Iw = c.Iwheel || 1.15;
        const xTrail = Math.abs(wTrail.lx) * (c.halfL || 2.4);
        const yTrail = Math.abs(wTrail.ly) * (c.halfW || 1.0);
        const xLead = Math.abs(wLead.lx) * (c.halfL || 2.4);
        const yLead = Math.abs(wLead.ly) * (c.halfW || 1.0);
        const vLeadLon = Math.max(0, leading.vx * cosL + leading.vy * sinL);
        const cosT = Math.cos(trailing.theta), sinT = Math.sin(trailing.theta);
        const vTrailLon = Math.max(0, trailing.vx * cosT + trailing.vy * sinT);
        // Physical tread surface velocity at the contact patch: omega_wheel x r_contact
        const wLeadOm = leading.wheelOmega?.[ciLead] ?? (vLeadLon / rW);
        const wTrailOm = trailing.wheelOmega?.[ciTrail] ?? (vTrailLon / rW);
        const vTreadTrailZ = -wTrailOm * rW;
        const vTreadLeadZ = wLeadOm * rW;
        const vRelTanZ = ((trailing.vz || 0) + vTreadTrailZ) - ((leading.vz || 0) + vTreadLeadZ);
        const mEff = 1 / (1 / mTrail + (xTrail * xTrail) / Iy + (yTrail * yTrail) / Ix
          + 1 / mLead + (xLead * xLead) / Iy + (yLead * yLead) / Ix + (rW * rW) / (Iw * 8));
        const muRubber = 1.55;
        const rawJz = vRelTanZ < -4.0
          ? Math.min(muRubber * totalJn * Math.min(1, pen / 0.035), mEff * Math.abs(vRelTanZ))
          : 0;
        const Jz = (trailing.z || 0) < 0.25 ? Math.min(rawJz, mTrail * 2.4) : 0;
        const climbDv = Jz / mTrail;
        const canLaunch = climbDv > 0.22 || ((trailing.z || 0) > 0.025 && climbDv > 0.04);
        if (canLaunch) {
          contactKind = 'wheelInterlock';
          const leadSign = (wb.front ? wa.right : wb.right) ? 1 : -1;
          if (a.interlockT <= 0 && b.interlockT <= 0) {
            leading.omega += leadSign * Math.min(2.2, 0.6 + closingV * 0.25);
            trailing.omega -= leadSign * Math.min(1.8, 0.4 + closingV * 0.20);
          }
          a.interlockT = 0.065;
          b.interlockT = 0.065;
          trailing.vz = clamp((trailing.vz || 0) + climbDv, -4, 5.2);
          trailing.z = Math.max(trailing.z || 0, 0.035);
          trailing.isAirborne = true;
          trailing.pitchRate = (trailing.pitchRate || 0) + clamp((Jz * xTrail) / Iy, 0, 3.2);
          trailing.rollRate = (trailing.rollRate || 0) + leadSign * clamp((Jz * yTrail) / Ix, 0, 2.6);
          leading.vz = clamp((leading.vz || 0) - Jz / mLead, -4, 5.2);
          leading.pitchRate = (leading.pitchRate || 0) + clamp((Jz * xLead) / Iy, 0, 2.0);
          leading.rollRate = (leading.rollRate || 0) - leadSign * clamp((Jz * yLead) / Ix, 0, 1.8);
          // Decelerate both wheels' physical spin from the rubber-on-rubber climbing impulse
          const dOm = (Jz * rW) / Iw;
          if (trailing.wheelOmega && Number.isFinite(trailing.wheelOmega[ciTrail])) {
            const sgn = Math.sign(trailing.wheelOmega[ciTrail]);
            trailing.wheelOmega[ciTrail] = sgn * Math.max(0, Math.abs(trailing.wheelOmega[ciTrail]) - dOm);
          }
          if (leading.wheelOmega && Number.isFinite(leading.wheelOmega[ciLead])) {
            const sgn = Math.sign(leading.wheelOmega[ciLead]);
            leading.wheelOmega[ciLead] = sgn * Math.max(0, Math.abs(leading.wheelOmega[ciLead]) - dOm);
          }
          launched = trailing;
        } else {
          contactKind = 'wheelRub';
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
      if (wa && wb) {
        const ciA = (wa.front ? 0 : 2) + (wa.right ? 1 : 0);
        const ciB = (wb.front ? 0 : 2) + (wb.right ? 1 : 0);
        const scrubOm = Math.min(18, (totalJn * (c.rWheel || 0.34)) / Math.max(0.2, c.Iwheel || 1.15) * 0.15);
        if (a.wheelOmega && Number.isFinite(a.wheelOmega[ciA])) a.wheelOmega[ciA] *= Math.max(0.5, 1 - scrubOm / Math.max(20, Math.abs(a.wheelOmega[ciA])));
        if (b.wheelOmega && Number.isFinite(b.wheelOmega[ciB])) b.wheelOmega[ciB] *= Math.max(0.5, 1 - scrubOm / Math.max(20, Math.abs(b.wheelOmega[ciB])));
      }
    }

    // 3D pitch/roll response from the net solved impulse at the contact point
    if (!c.isSc && totalJn > 0) {
      let netJx = 0, netJy = 0;
      for (let i = 0; i < points.length; i++) {
        const pt = points[i];
        const pnx = pt.nx ?? nx, pny = pt.ny ?? ny;
        netJx += pt.jnAcc * pnx - pt.jtAcc * pny;
        netJy += pt.jnAcc * pny + pt.jtAcc * pnx;
      }
      const skipVz = contactKind === 'wheelInterlock';
      apply3DImpactTorque(a, -netJx, -netJy, px, py, c.massA, c.Ix, c.Iy, c.hcg, skipVz);
      apply3DImpactTorque(b, netJx, netJy, px, py, c.massB, c.Ix, c.Iy, c.hcg, skipVz);
    }

    results.push({
      hit: true, a, b, pen, nx, ny, px, py,
      relVn: relVn0, jn: totalJn, jt: totalJt, impNorm: Math.hypot(totalJn, totalJt),
      contactKind, leading, trailing, launched, closingV, victimCorner,
      slotA: c.slotA || null, slotB: c.slotB || null,
      points: points.map(pt => ({
        x: pt.x, y: pt.y, pen: pt.pen,
        nx: pt.nx ?? nx, ny: pt.ny ?? ny,
        slotA: pt.slotA ?? c.slotA ?? null,
        slotB: pt.slotB ?? c.slotB ?? null,
        cornerA: pt.cornerA ?? -1,
        cornerB: pt.cornerB ?? -1,
        jnAcc: pt.jnAcc,
        jtAcc: pt.jtAcc,
      })),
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

export function resolveCarWallCollision(c, halfL, halfW, mass, Iz, G, wallDist, pitActive, opts = {}) {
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
    return { hit: false, imp: 0, jn: 0, jt: 0, px: 0, py: 0, pen: 0, slot: null, slots: [], bKind: null, relVn: 0, relVt: 0 };
  }

  // Identify struck CAR_SHAPES sub-shape slot(s) against the same wall/pit-wall limits
  const shapes = CAR_SHAPES[opts.carKind || c.kind] || (opts.openWheel ? CAR_SHAPES.gp : CAR_SHAPES.gt);
  const cosC = Math.cos(c.theta), sinC = Math.sin(c.theta);
  const struckMap = new Map();
  let closestShape = null, closestDist = Infinity;
  for (let si = 0; si < shapes.length; si++) {
    const sh = shapes[si];
    if (isPartSkipped(c, sh)) continue;
    const scx = c.x + cosC * (sh.lx * halfL) - sinC * (sh.ly * halfW);
    const scy = c.y + sinC * (sh.lx * halfL) + cosC * (sh.ly * halfW);
    const sTheta = (sh.kind === 'wheel' && sh.front) ? c.theta + (c.steerAngle || 0) : c.theta;
    const dHit = Math.hypot(scx - hitX, scy - hitY);
    if (dHit < closestDist) { closestDist = dHit; closestShape = { sh, scx, scy }; }
    fillOBBCorners({ x: scx, y: scy, theta: sTheta }, sh.hl * halfL, sh.hw * halfW, _cBx, _cBy);
    let bestPen = 0, bx = scx, by = scy;
    for (let k = 0; k < 4; k++) {
      const qx = _cBx[k], qy = _cBy[k];
      const d = (qx - cx) * nx + (qy - cy) * ny;
      let pen = 0;
      if (d > limitPos) pen = d - limitPos;
      else if (d < -limitNeg) pen = -limitNeg - d;
      if (checkPitWall) {
        const sCorner = sRel + (qx - cx) * trackTx + (qy - cy) * trackTy;
        if (sCorner >= G.pit.limitStartS && sCorner <= G.pit.limitEndS) {
          let pPit = !onPitSide
            ? d * pitSide - (wallAbs - pitWallHalfT)
            : (wallAbs + pitWallHalfT) - d * pitSide;
          if (sRel < G.pit.limitStartS && sCorner - G.pit.limitStartS < pPit) pPit = sCorner - G.pit.limitStartS;
          else if (sRel > G.pit.limitEndS && G.pit.limitEndS - sCorner < pPit) pPit = G.pit.limitEndS - sCorner;
          if (pPit > pen) pen = pPit;
        }
      }
      if (pen > bestPen) { bestPen = pen; bx = qx; by = qy; }
    }
    if (bestPen > 0) {
      const key = `${sh.slot || 'body'}:${sh.ci ?? -1}`;
      const prev = struckMap.get(key);
      if (!prev || bestPen > prev.pen) {
        struckMap.set(key, { slot: sh.slot || null, cornerIdx: sh.ci ?? -1, px: bx, py: by, pen: bestPen });
      }
    }
  }
  const struckRaw = Array.from(struckMap.values());
  if (struckRaw.length === 0 && closestShape) {
    struckRaw.push({
      slot: closestShape.sh.slot || null,
      cornerIdx: closestShape.sh.ci ?? -1,
      px: hitX,
      py: hitY,
      pen: maxPen,
    });
  }
  struckRaw.sort((u, v) => v.pen - u.pen);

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
    return { hit: true, imp: 0, jn: 0, jt: 0, px: hitX, py: hitY, nx: wnx, ny: wny, pen: maxPen, slot: struckRaw[0]?.slot || null, slots: [], bKind: null, relVn: 0, relVt: 0 };
  }

  const BARRIER = {
    tire:  { e: 0.04, mu: 0.95 },
    armco: { e: 0.08, mu: 0.78 },
    safer: { e: 0.11, mu: 0.65 },
    concrete: { e: 0.09, mu: 0.72 },
  };
  const bKind = hitPitWall ? 'concrete' : (G.kind === 'street' ? 'armco' : G.kind === 'oval' ? 'safer' : 'tire');
  const { e, mu: muBase } = BARRIER[bKind];
  const rCrossN = rx * wny - ry * wnx;
  const denomN = 1 / mass + (rCrossN * rCrossN) / Iz;
  const jn = -(1 + e) * vn / denomN;

  const tx = -wny, ty = wnx;
  const vt = vxP * tx + vyP * ty;
  // Hard fast scrapes grab harder: nose snaps in, rear whips around into a secondary slap
  const muWall = (vn < -3.0 && Math.abs(vt) > 5.0) ? muBase * clamp(1 + (Math.abs(vn) - 3.0) / 14, 1, 1.55) : muBase;
  const rCrossT = rx * ty - ry * tx;
  const denomT = 1 / mass + (rCrossT * rCrossT) / Iz;
  const jt = clamp(-vt / denomT, -muWall * jn, muWall * jn);

  const jx = jn * wnx + jt * tx;
  const jy = jn * wny + jt * ty;

  const vnCgPre = c.vx * wnx + c.vy * wny;
  c.vx += jx / mass;
  c.vy += jy / mass;
  c.omega += (rx * jy - ry * jx) / Iz;
  const rLonHit = rx * Math.cos(c.theta) + ry * Math.sin(c.theta);
  if (vn < -3.0 && rLonHit > 0.2 * halfL && Math.abs(jt) > 0.3 * Math.abs(jn)) {
    c.omega += Math.sign(rx * jy - ry * jx) * Math.min(1.6, Math.abs(jt) / (mass * 14));
  }
  apply3DImpactTorque(c, jx, jy, hitX, hitY, mass, opts.Ix || Iz * 0.35, opts.Iy || Iz * 0.85, opts.hcg || 0.38);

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
  let penSum = 0;
  for (let i = 0; i < struckRaw.length; i++) penSum += struckRaw[i].pen;
  const slots = struckRaw.map(s => {
    const w = penSum > 1e-6 ? s.pen / penSum : (1 / Math.max(1, struckRaw.length));
    return { slot: s.slot, cornerIdx: s.cornerIdx, px: s.px, py: s.py, pen: s.pen, jn: jn * w, jt: jt * w };
  });
  return {
    hit: true,
    imp,
    jn,
    jt,
    px: hitX,
    py: hitY,
    nx: wnx,
    ny: wny,
    pen: maxPen,
    slot: slots[0]?.slot || null,
    slots,
    bKind,
    barrierKind: bKind,
    relVn: Math.abs(vn),
    relVt: Math.abs(vt),
  };
}

// Unilateral physical tow-cable constraint between truck rear boom and towed car tow point.
// Slack (dist <= cableLen): zero force. Taut (dist > cableLen): equal-and-opposite impulse with torque.
export function solveTowCableConstraint(truck, car, truckSpec, carSpec, opts = {}, h = 0.01) {
  const boomLocalX = opts.boomLocalX ?? -2.7;
  const carAttachLocalX = opts.carAttachLocalX ?? 2.2;
  const cableLen = Math.max(0.3, opts.cableLen ?? 2.5);
  const stiffness = opts.stiffness ?? 0.38;
  const maxForce = opts.maxForce ?? 55000;

  const cosT = Math.cos(truck.theta || 0), sinT = Math.sin(truck.theta || 0);
  const cosC = Math.cos(car.theta || 0), sinC = Math.sin(car.theta || 0);
  const ax = truck.x + cosT * boomLocalX;
  const ay = truck.y + sinT * boomLocalX;
  const bx = car.x + cosC * carAttachLocalX;
  const by = car.y + sinC * carAttachLocalX;

  const dx = bx - ax, dy = by - ay;
  const dist = Math.hypot(dx, dy);
  if (dist <= cableLen || dist < 1e-6) {
    return { taut: false, stretch: 0, tension: 0, jn: 0, force: 0, dist, ax, ay, bx, by };
  }

  const nx = dx / dist, ny = dy / dist;
  const stretch = dist - cableLen;
  const rAx = ax - truck.x, rAy = ay - truck.y;
  const rBx = bx - car.x, rBy = by - car.y;

  const vAx = (truck.vx || 0) - (truck.omega || 0) * rAy;
  const vAy = (truck.vy || 0) + (truck.omega || 0) * rAx;
  const vBx = (car.vx || 0) - (car.omega || 0) * rBy;
  const vBy = (car.vy || 0) + (car.omega || 0) * rBx;
  const relVn = (vBx - vAx) * nx + (vBy - vAy) * ny;

  const invMA = 1 / Math.max(100, truckSpec.mass || 2600);
  const invMB = 1 / Math.max(80, carSpec.mass || 800);
  const izA = Math.max(200, truckSpec.Iz || 4200);
  const izB = Math.max(25, carSpec.Iz || 800);
  const rACrossN = rAx * ny - rAy * nx;
  const rBCrossN = rBx * ny - rBy * nx;
  const effInvM = invMA + invMB + (rACrossN * rACrossN) / izA + (rBCrossN * rBCrossN) / izB;

  const dt = Math.max(0.002, h);
  const bias = (stiffness / dt) * Math.min(stretch, 1.5);
  const maxImp = maxForce * dt;
  const jn = clamp((relVn + bias) / effInvM, 0, maxImp);

  if (jn > 0) {
    const jx = jn * nx, jy = jn * ny;
    truck.vx = (truck.vx || 0) + jx * invMA;
    truck.vy = (truck.vy || 0) + jy * invMA;
    truck.omega = (truck.omega || 0) + (rAx * jy - rAy * jx) / izA;

    car.vx = (car.vx || 0) - jx * invMB;
    car.vy = (car.vy || 0) - jy * invMB;
    car.omega = (car.omega || 0) - (rBx * jy - rBy * jx) / izB;

    truck.v = Math.hypot(truck.vx, truck.vy);
    car.v = Math.hypot(car.vx, car.vy);
  }

  const force = jn / dt;
  return {
    taut: true,
    stretch,
    tension: clamp(force / Math.max(1, maxForce * 0.35), 0, 1),
    jn,
    force,
    dist,
    ax,
    ay,
    bx,
    by,
  };
}
