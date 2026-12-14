// Track geometry shared by simulation and rendering: an evenly sampled centreline,
// a minimum-curvature racing line, and a speed profile with braking and acceleration zones.
// All distances are in the track's own layout units; lateral offsets are along the left normal.
import { trackPoints } from './tracks.js';

const HALF_WIDTH_M = { road: 7.5, street: 6.0, kart: 4.5, oval: 11.0 }; // real-meter half-widths
const CORNER_REF = { road: 14, street: 14, kart: 9, oval: 4 };          // radius (in half-widths) taken flat out
export const SURFACE_DEFORM_EXTRA_D = 30;
export function surfaceDeformDMax(G) {
  return (G && Number.isFinite(G.hw) ? G.hw : 7.5) + SURFACE_DEFORM_EXTRA_D;
}
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
const cache = {};

export function pathCurvature(x, y, outSigned, outAbs = null) {
  const N = x.length;
  for (let i = 0; i < N; i++) {
    const im = (i - 1 + N) % N, ip = (i + 1) % N;
    const dxA = x[ip] - x[i], dyA = y[ip] - y[i];
    const dxB = x[i] - x[im], dyB = y[i] - y[im];
    const dsLoc = 0.5 * (Math.hypot(dxA, dyA) + Math.hypot(dxB, dyB));
    const sk = wrapA(Math.atan2(dyA, dxA) - Math.atan2(dyB, dxB)) / Math.max(0.5, dsLoc);
    if (outSigned) outSigned[i] = sk;
    if (outAbs) outAbs[i] = Math.abs(sk);
  }
}

// Exact 2D periodic box-constrained minimum-curvature racing line (Braghin / Heilmeier QP):
// min_{lo_i<=d_i<=hi_i} 0.5 * sum[ || (r_{k-1} - 2 r_k + r_{k+1}) / ds^2 ||^2 + wD2*(d''/ds^2)^2 + w1*(d'/ds)^2 + w0*d^2 ]
// where r_k = c_k + d_k * n_k. Solved via cyclic pentadiagonal LDL^T (2x2 Schur complement) + PDAS.
export function solveRacingLine(cx, cy, nx, ny, ds, hw, limOrLo, isOval, hiOpt = null) {
  const N = cx.length;
  const loArr = typeof limOrLo === 'number' ? null : limOrLo;
  const hiArr = hiOpt || null;
  const loAt = i => (loArr ? loArr[i] : -limOrLo);
  const hiAt = i => (hiArr ? hiArr[i] : limOrLo);
  const invDs2 = 1 / (ds * ds), invDs4 = invDs2 * invDs2;

  // Lightly Gaussian-smooth c''_k to strip C1 Catmull-Rom OSM knot ripples without blurring chicane apexes
  const rawC2x = new Float64Array(N), rawC2y = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    const km = (k - 1 + N) % N, kp = (k + 1) % N;
    rawC2x[k] = cx[km] - 2 * cx[k] + cx[kp];
    rawC2y[k] = cy[km] - 2 * cy[k] + cy[kp];
  }
  const sigM = hw * (isOval ? 1.5 : 0.65);
  const rad = Math.min(Math.floor((N - 1) / 2), Math.max(1, Math.round(sigM * 2.2 / ds)));
  const kern = new Float64Array(2 * rad + 1);
  let kSum = 0;
  for (let j = -rad; j <= rad; j++) { const w = Math.exp(-0.5 * (j * ds / sigM) ** 2); kern[j + rad] = w; kSum += w; }
  const c2x = new Float64Array(N), c2y = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    let sx = 0, sy = 0;
    for (let j = -rad; j <= rad; j++) {
      const idxK = (k + j + N) % N, w = kern[j + rad];
      sx += rawC2x[idxK] * w; sy += rawC2y[idxK] * w;
    }
    c2x[k] = sx / kSum; c2y[k] = sy / kSum;
  }

  // Assemble symmetric cyclic pentadiagonal Hessian (a0 diag, a1 off+1, a2 off+2) and linear RHS
  const ell = isOval ? 55 : 100;
  const w1 = 1 / (ell * ell);
  const w0 = isOval ? 1e-6 : 2e-8;
  const wD2 = (isOval ? 0.08 : 0.02) * invDs4;
  const a0 = new Float64Array(N), a1 = new Float64Array(N), a2 = new Float64Array(N), rhsBase = new Float64Array(N);
  const ix = [0, 0, 0], vx = [0, 0, 0], vy = [0, 0, 0];
  for (let k = 0; k < N; k++) {
    const km = (k - 1 + N) % N, kp = (k + 1) % N;
    ix[0] = km; ix[1] = k; ix[2] = kp;
    vx[0] = nx[km]; vx[1] = -2 * nx[k]; vx[2] = nx[kp];
    vy[0] = ny[km]; vy[1] = -2 * ny[k]; vy[2] = ny[kp];
    for (let p = 0; p < 3; p++) {
      const ip = ix[p];
      rhsBase[ip] -= (c2x[k] * vx[p] + c2y[k] * vy[p]) * invDs4;
      for (let q = 0; q < 3; q++) {
        const iq = ix[q];
        const diff = (iq - ip + N) % N;
        if (diff > 2) continue;
        const val = (vx[p] * vx[q] + vy[p] * vy[q]) * invDs4;
        if (diff === 0) a0[ip] += val;
        else if (diff === 1) a1[ip] += val;
        else a2[ip] += val;
      }
    }
  }
  for (let i = 0; i < N; i++) {
    a0[i] += 6 * wD2 + 2 * w1 * invDs2 + w0;
    a1[i] += -4 * wD2 - w1 * invDs2;
    a2[i] += wD2;
  }

  const m = N - 2;
  const active = new Int8Array(N);
  const d = new Float64Array(N);
  const D = new Float64Array(m), L1 = new Float64Array(m), L2 = new Float64Array(m);
  const u0 = new Float64Array(m), u1 = new Float64Array(m);
  const z0 = new Float64Array(m), z1 = new Float64Array(m), zr = new Float64Array(m);
  const da0 = new Float64Array(N), drhs = new Float64Array(N);
  const big = 1e11 * invDs4;

  const solveM = (b, out) => {
    for (let i = 0; i < m; i++) {
      let s = b[i];
      if (i >= 1) s -= L1[i - 1] * out[i - 1];
      if (i >= 2) s -= L2[i - 2] * out[i - 2];
      out[i] = s;
    }
    for (let i = m - 1; i >= 0; i--) {
      let s = out[i] / D[i];
      if (i + 1 < m) s -= L1[i] * out[i + 1];
      if (i + 2 < m) s -= L2[i] * out[i + 2];
      out[i] = s;
    }
  };

  const solveActive = () => {
    for (let i = 0; i < N; i++) {
      if (active[i] !== 0) {
        const bound = active[i] > 0 ? hiAt(i) : loAt(i);
        da0[i] = a0[i] + big;
        drhs[i] = rhsBase[i] + big * bound;
      } else {
        da0[i] = a0[i];
        drhs[i] = rhsBase[i];
      }
    }
    for (let i = 0; i < m; i++) {
      let di = da0[i];
      if (i >= 1) di -= L1[i - 1] * L1[i - 1] * D[i - 1];
      if (i >= 2) di -= L2[i - 2] * L2[i - 2] * D[i - 2];
      D[i] = di;
      if (i + 1 < m) {
        let s1 = a1[i];
        if (i >= 1) s1 -= L1[i - 1] * L2[i - 1] * D[i - 1];
        L1[i] = s1 / di;
      }
      if (i + 2 < m) L2[i] = a2[i] / di;
    }
    u0.fill(0); u1.fill(0);
    u0[0] = a2[m]; u0[m - 2] = a2[m - 2]; u0[m - 1] = a1[m - 1];
    u1[0] = a1[m + 1]; u1[1] = a2[m + 1]; u1[m - 1] = a2[m - 1];
    solveM(u0, z0); solveM(u1, z1); solveM(drhs, zr);
    let s00 = da0[m], s01 = a1[m], s11 = da0[m + 1], r0 = drhs[m], r1 = drhs[m + 1];
    for (let i = 0; i < m; i++) {
      s00 -= u0[i] * z0[i]; s01 -= u0[i] * z1[i]; s11 -= u1[i] * z1[i];
      r0 -= u0[i] * zr[i]; r1 -= u1[i] * zr[i];
    }
    const det = s00 * s11 - s01 * s01;
    const xm = (s11 * r0 - s01 * r1) / det;
    const xm1 = (-s01 * r0 + s00 * r1) / det;
    for (let i = 0; i < m; i++) d[i] = zr[i] - z0[i] * xm - z1[i] * xm1;
    d[m] = xm; d[m + 1] = xm1;
  };

  let converged = false;
  for (let it = 0; it < 30; it++) {
    solveActive();
    let changed = 0;
    for (let i = 0; i < N; i++) {
      const im2 = (i - 2 + N) % N, im1 = (i - 1 + N) % N, ip1 = (i + 1) % N, ip2 = (i + 2) % N;
      const g = a0[i] * d[i] + a1[im1] * d[im1] + a1[i] * d[ip1] + a2[im2] * d[im2] + a2[i] * d[ip2] - rhsBase[i];
      let na = 0;
      if (d[i] > hiAt(i) + 1e-6 || (active[i] === 1 && g < 0)) na = 1;
      else if (d[i] < loAt(i) - 1e-6 || (active[i] === -1 && g > 0)) na = -1;
      if (na !== active[i]) { active[i] = na; changed++; }
    }
    if (changed === 0) { converged = true; break; }
  }
  if (!converged) {
    for (let i = 0; i < N; i++) d[i] = d[i] < loAt(i) ? loAt(i) : d[i] > hiAt(i) ? hiAt(i) : d[i];
    for (let it = 0; it < 60; it++) {
      let maxD = 0;
      for (let i = 0; i < N; i++) {
        const im2 = (i - 2 + N) % N, im1 = (i - 1 + N) % N, ip1 = (i + 1) % N, ip2 = (i + 2) % N;
        const target = (rhsBase[i] - a1[im1] * d[im1] - a1[i] * d[ip1] - a2[im2] * d[im2] - a2[i] * d[ip2]) / a0[i];
        const nv = d[i] + 1.3 * (target - d[i]);
        const loI = loAt(i), hiI = hiAt(i);
        const cl = nv < loI ? loI : nv > hiI ? hiI : nv;
        const diff = Math.abs(cl - d[i]);
        if (diff > maxD) maxD = diff;
        d[i] = cl;
      }
      if (maxD < 1e-5) break;
    }
  }
  for (let i = 0; i < N; i++) d[i] = d[i] < loAt(i) ? loAt(i) : d[i] > hiAt(i) ? hiAt(i) : d[i];
  return d;
}

// Multi-scale Gaussian coordinate descent directly on lap time sum(ds_r / v) using kerb-inclusive bounds.
function refineMinTimeLine(cx, cy, nx, ny, hw, R0, d, kerbL, kerbR, type) {
  const N = cx.length;
  const lo = new Float64Array(N), hi = new Float64Array(N);
  const baseLim = type === 'street' ? hw * 0.86 : hw * 0.90;
  const kerbLim = type === 'kart' ? hw + 0.40 : type === 'street' ? hw * 0.92 : hw + 0.25;
  for (let i = 0; i < N; i++) {
    lo[i] = kerbL[i] > 0 ? -kerbLim : -baseLim;
    hi[i] = kerbR[i] > 0 ? kerbLim : baseLim;
  }
  const rx = new Float64Array(N), ry = new Float64Array(N), segL = new Float64Array(N);
  const kap = new Float64Array(N), v0 = new Float64Array(N), v = new Float64Array(N);
  const baseRx = new Float64Array(N), baseRy = new Float64Array(N), baseSegL = new Float64Array(N);
  const baseKap = new Float64Array(N), baseV0 = new Float64Array(N);
  // Anchor low-curvature straights to the min-curvature QP line so braking zones stay pinned to the outside edge
  const d0 = new Float64Array(d);
  const cKap = new Float64Array(N);
  pathCurvature(cx, cy, null, cKap);
  const kStraight = 0.0006;
  const straightW = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const u = Math.max(0, 1 - cKap[i] / kStraight);
    straightW[i] = 0.55 * u * u;
  }
  const kw = [1, 4, 10, 14, 10, 4, 1];
  const Bd = 0.06 / hw, Ad = Bd * 0.5;
  const twoBd = 2 * Bd, twoAd = 2 * Ad;

  const solveVAndTime = (segArr, v0Arr, dArr) => {
    v.set(v0Arr);
    // Back pass 1
    {
      let vn = v[0];
      for (let i = N - 1; i >= 0; i--) {
        const nv = Math.sqrt(vn * vn + twoBd * segArr[i]);
        if (nv < v[i]) v[i] = nv;
        vn = v[i];
      }
      // Back pass 2 (early exit once wrap-around stops lowering v)
      vn = v[0];
      for (let i = N - 1; i >= 0; i--) {
        const nv = Math.sqrt(vn * vn + twoBd * segArr[i]);
        if (nv < v[i]) { v[i] = nv; vn = nv; } else break;
      }
    }
    // Forward pass 1
    {
      let vp = v[N - 1];
      for (let i = 0; i < N; i++) {
        const p = i === 0 ? N - 1 : i - 1;
        const nv = Math.sqrt(vp * vp + twoAd * segArr[p]);
        if (nv < v[i]) v[i] = nv;
        vp = v[i];
      }
      // Forward pass 2 (early exit)
      vp = v[N - 1];
      for (let i = 0; i < N; i++) {
        const p = i === 0 ? N - 1 : i - 1;
        const nv = Math.sqrt(vp * vp + twoAd * segArr[p]);
        if (nv < v[i]) { v[i] = nv; vp = nv; } else break;
      }
    }
    // Final back pass 1 + 2
    {
      let vn = v[0];
      for (let i = N - 1; i >= 0; i--) {
        const nv = Math.sqrt(vn * vn + twoBd * segArr[i]);
        if (nv < v[i]) v[i] = nv;
        vn = v[i];
      }
      vn = v[0];
      for (let i = N - 1; i >= 0; i--) {
        const nv = Math.sqrt(vn * vn + twoBd * segArr[i]);
        if (nv < v[i]) { v[i] = nv; vn = nv; } else break;
      }
    }
    let T = 0;
    for (let i = 0; i < N; i++) {
      const vi = v[i];
      T += segArr[i] / (vi > 0.05 ? vi : 0.05);
      const sw = straightW[i];
      if (sw > 0) {
        const dd = dArr[i] - d0[i];
        T += sw * dd * dd;
      }
    }
    return T;
  };

  // Initial full evaluation into base arrays
  for (let i = 0; i < N; i++) { baseRx[i] = cx[i] + d[i] * nx[i]; baseRy[i] = cy[i] + d[i] * ny[i]; }
  pathCurvature(baseRx, baseRy, null, baseKap);
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    baseSegL[i] = Math.hypot(baseRx[j] - baseRx[i], baseRy[j] - baseRy[i]);
    let k = 0;
    for (let m = -3; m <= 3; m++) k += baseKap[(i + m + N) % N] * kw[m + 3];
    const ks = k / 44;
    baseV0[i] = Math.min(1, Math.sqrt(1 / (Math.max(1e-9, ks) * R0)));
  }
  rx.set(baseRx); ry.set(baseRy); segL.set(baseSegL); kap.set(baseKap); v0.set(baseV0);
  let curT = solveVAndTime(baseSegL, baseV0, d);

  // Incremental window evaluation: only recompute rx, ry, segL, kap, v0 in [c - rad - 4, c + rad + 4]
  const updateWindow = (c, rad, arr, oRx, oRy, oSeg, oKap, oV0) => {
    for (let j = -rad; j <= rad; j++) {
      const i = (c + j + N) % N;
      oRx[i] = cx[i] + arr[i] * nx[i];
      oRy[i] = cy[i] + arr[i] * ny[i];
    }
    for (let j = -rad - 1; j <= rad; j++) {
      const i = (c + j + N) % N;
      const nxt = i + 1 === N ? 0 : i + 1;
      oSeg[i] = Math.hypot(oRx[nxt] - oRx[i], oRy[nxt] - oRy[i]);
    }
    for (let j = -rad - 1; j <= rad + 1; j++) {
      const i = (c + j + N) % N;
      const im = i === 0 ? N - 1 : i - 1;
      const ip = i + 1 === N ? 0 : i + 1;
      const dxA = oRx[ip] - oRx[i], dyA = oRy[ip] - oRy[i];
      const dxB = oRx[i] - oRx[im], dyB = oRy[i] - oRy[im];
      const dsLoc = 0.5 * (Math.hypot(dxA, dyA) + Math.hypot(dxB, dyB));
      oKap[i] = Math.abs(wrapA(Math.atan2(dyA, dxA) - Math.atan2(dyB, dxB)) / Math.max(0.5, dsLoc));
    }
    for (let j = -rad - 4; j <= rad + 4; j++) {
      const i = (c + j + N) % N;
      let k = 0;
      for (let m = -3; m <= 3; m++) k += oKap[(i + m + N) % N] * kw[m + 3];
      const ks = k / 44;
      oV0[i] = Math.min(1, Math.sqrt(1 / (Math.max(1e-9, ks) * R0)));
    }
  };
  const restoreWindow = (c, rad) => {
    for (let j = -rad; j <= rad; j++) { const i = (c + j + N) % N; rx[i] = baseRx[i]; ry[i] = baseRy[i]; }
    for (let j = -rad - 1; j <= rad; j++) { const i = (c + j + N) % N; segL[i] = baseSegL[i]; }
    for (let j = -rad - 1; j <= rad + 1; j++) { const i = (c + j + N) % N; kap[i] = baseKap[i]; }
    for (let j = -rad - 4; j <= rad + 4; j++) { const i = (c + j + N) % N; v0[i] = baseV0[i]; }
  };

  const cand = new Float64Array(N);
  cand.set(d);
  const scales = [
    { rad: 14, step: 1.2, stride: 6, passes: 3 },
    { rad: 9, step: 0.8, stride: 4, passes: 3 },
    { rad: 6, step: 0.45, stride: 3, passes: 3 },
    { rad: 4, step: 0.25, stride: 2, passes: 2 },
  ];
  for (const sc of scales) {
    const sig = sc.rad * 0.5, kern = new Float64Array(2 * sc.rad + 1);
    for (let j = -sc.rad; j <= sc.rad; j++) kern[j + sc.rad] = Math.exp(-0.5 * (j / sig) ** 2);
    for (let pass = 0; pass < sc.passes; pass++) {
      for (let c = 0; c < N; c += sc.stride) {
        let bestDir = 0, bestT = curT;
        for (let dir = -1; dir <= 1; dir += 2) {
          let moved = false;
          for (let j = -sc.rad; j <= sc.rad; j++) {
            const k = (c + j + N) % N;
            const nv = Math.max(lo[k], Math.min(hi[k], d[k] + dir * sc.step * kern[j + sc.rad]));
            if (Math.abs(nv - d[k]) > 1e-4) moved = true;
            cand[k] = nv;
          }
          if (!moved) {
            for (let j = -sc.rad; j <= sc.rad; j++) { const k = (c + j + N) % N; cand[k] = d[k]; }
            continue;
          }
          updateWindow(c, sc.rad, cand, rx, ry, segL, kap, v0);
          const tCand = solveVAndTime(segL, v0, cand);
          if (tCand < bestT - 1e-4) { bestT = tCand; bestDir = dir; }
          restoreWindow(c, sc.rad);
          for (let j = -sc.rad; j <= sc.rad; j++) { const k = (c + j + N) % N; cand[k] = d[k]; }
        }
        if (bestDir !== 0) {
          for (let j = -sc.rad; j <= sc.rad; j++) {
            const k = (c + j + N) % N;
            const nv = Math.max(lo[k], Math.min(hi[k], d[k] + bestDir * sc.step * kern[j + sc.rad]));
            d[k] = nv;
            cand[k] = nv;
          }
          updateWindow(c, sc.rad, d, baseRx, baseRy, baseSegL, baseKap, baseV0);
          restoreWindow(c, sc.rad);
          curT = bestT;
        }
      }
    }
  }
  // Light smoothing passes to eliminate fine-scale straight-line ripples and sharp lateral steps
  for (let p = 0; p < 2; p++) {
    cand.set(d);
    for (let i = 0; i < N; i++) {
      const sm = 0.2 * cand[(i - 1 + N) % N] + 0.6 * cand[i] + 0.2 * cand[(i + 1) % N];
      d[i] = Math.max(lo[i], Math.min(hi[i], sm));
    }
  }
}

export function geo(t) {
  if (cache[t.id]) return cache[t.id];
  const raw = trackPoints(t);
  const hw = HALF_WIDTH_M[t.type] || 7.5;

  // deduplicate consecutive points within 1e-6 m (including wrap-around)
  const pts = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (!pts.length || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 1e-6) pts.push(p);
  }
  if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) <= 1e-6) pts.pop();

  // smooth closed polyline with centripetal Catmull-Rom (alpha = 0.5)
  const m = pts.length, smooth = [];
  if (m >= 3) {
    const knot = (a, b) => Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-6, 0.5);
    const lerp2 = (a, b, ta, tb, u) => {
      const f = (u - ta) / ((tb - ta) || 1e-6);
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    };
    for (let i = 0; i < m; i++) {
      const p0 = pts[(i - 1 + m) % m], p1 = pts[i], p2 = pts[(i + 1) % m], p3 = pts[(i + 2) % m];
      const t0 = 0, t1 = t0 + knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3);
      const sub = Math.max(4, Math.min(32, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 2)));
      for (let s = 0; s < sub; s++) {
        const u = t1 + (t2 - t1) * (s / sub);
        const a1 = lerp2(p0, p1, t0, t1, u), a2 = lerp2(p1, p2, t1, t2, u), a3 = lerp2(p2, p3, t2, t3, u);
        const b1 = lerp2(a1, a2, t0, t2, u), b2 = lerp2(a2, a3, t1, t3, u);
        smooth.push(lerp2(b1, b2, t1, t2, u));
      }
    }
  } else {
    for (const p of pts) smooth.push(p);
  }

  // resample evenly
  const ns = smooth.length, cum = [0];
  for (let i = 1; i <= ns; i++) { const a = smooth[i - 1], b = smooth[i % ns]; cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const L = cum[ns], dsTarget = Math.max(2.5, Math.min(8.0, L / 700)), N = Math.max(80, Math.round(L / dsTarget)), ds = L / N;
  const cx = new Float64Array(N), cy = new Float64Array(N);
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (let i = 0, j = 0; i < N; i++) {
    const s = i * ds; while (cum[j + 1] < s) j++;
    const f = (s - cum[j]) / ((cum[j + 1] - cum[j]) || 1), a = smooth[j], b = smooth[(j + 1) % ns];
    const x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f;
    cx[i] = x; cy[i] = y;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const ang = new Float64Array(N), nx = new Float64Array(N), ny = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = (i - 1 + N) % N, b = (i + 1) % N;
    ang[i] = Math.atan2(cy[b] - cy[a], cx[b] - cx[a]); nx[i] = -Math.sin(ang[i]); ny[i] = Math.cos(ang[i]);
  }

  // racing line: exact 2D minimum-curvature QP within ±0.82 * hw
  const lim = hw * 0.82;
  const line = solveRacingLine(cx, cy, nx, ny, ds, hw, lim, t.type === 'oval');
  const rx = new Float64Array(N), ry = new Float64Array(N), lineD1 = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    rx[i] = cx[i] + line[i] * nx[i];
    ry[i] = cy[i] + line[i] * ny[i];
    lineD1[i] = (line[(i + 1) % N] - line[(i - 1 + N) % N]) / (2 * ds);
  }
  // curvature of the racing line -> corner speeds -> braking and acceleration passes
  const kap = new Float64Array(N), signedKap = new Float64Array(N), v = new Float64Array(N);
  pathCurvature(rx, ry, signedKap, kap);
  const ks = new Float64Array(N), signedK = new Float64Array(N);
  const kw = [1, 4, 10, 14, 10, 4, 1];
  for (let i = 0; i < N; i++) {
    let k = 0, sk = 0;
    for (let j = -3; j <= 3; j++) {
      const idxJ = (i + j + N) % N, w = kw[j + 3];
      k += kap[idxJ] * w;
      sk += signedKap[idxJ] * w;
    }
    ks[i] = k / 44;
    signedK[i] = sk / 44;
  }
  const cn = new Float64Array(N);
  let T = 0, Tc = 0;
  const profile = R0 => {
    for (let i = 0; i < N; i++) v[i] = Math.min(1, Math.sqrt(1 / (Math.max(1e-9, ks[i]) * R0)));
    const Bd = .06 / hw, Ad = Bd * .5;
    const back = () => { for (let k = 2 * N - 1; k >= 0; k--) { const i = k % N, n = (i + 1) % N; v[i] = Math.min(v[i], Math.sqrt(v[n] * v[n] + 2 * Bd * ds)); } };
    back();
    for (let k = 0; k < 2 * N; k++) { const i = k % N, p = (i - 1 + N) % N; v[i] = Math.min(v[i], Math.sqrt(v[p] * v[p] + 2 * Ad * ds)); }
    back();
    T = 0; Tc = 0;
    for (let i = 0; i < N; i++) { cn[i] = Math.min(1, (1 - v[i]) / .5); T += ds / v[i]; Tc += ds / v[i] * cn[i]; }
    return Tc / T;
  };
  // Hand-traced layouts are scaled to fit the screen, which distorts how tight corners look, so the
  // corner-speed reference is tuned until the circuit's corner share matches its real character.
  let R0 = hw * (CORNER_REF[t.type] || 14);
  if (t.corner != null) {
    let lo = Math.log(R0 / 50), hi = Math.log(R0 * 200);
    for (let it = 0; it < 32; it++) { const mid = (lo + hi) / 2; if (profile(Math.exp(mid)) < t.corner) lo = mid; else hi = mid; }
    R0 = Math.exp((lo + hi) / 2);
  }
  profile(R0);

  // pit lane side: outside for road courses, infield for ovals
  let mx = 0, my = 0; for (let i = 0; i < N; i++) { mx += cx[i]; my += cy[i]; } mx /= N; my /= N;
  const out = Math.hypot(cx[0] + nx[0] * hw - mx, cy[0] + ny[0] * hw - my) > Math.hypot(cx[0] - nx[0] * hw - mx, cy[0] - ny[0] * hw - my) ? 1 : -1;
  const pitSide = t.pitSide ?? (t.type === 'oval' ? -out : out);

  // banking angle in radians (>= 0)
  const bank = new Float64Array(N);
  if (t.bank > 0) {
    const kThresh = 0.0012, kRef = 0.0032, rawBank = new Float64Array(N), scale = t.bank * Math.PI / 180;
    for (let i = 0; i < N; i++) rawBank[i] = ks[i] <= kThresh ? 0 : Math.min(1, (ks[i] - kThresh) / (kRef - kThresh));
    for (let i = 0; i < N; i++) {
      let s = 0;
      for (let j = -2; j <= 2; j++) s += rawBank[(i + j + N) % N];
      bank[i] = (s / 5) * scale;
    }
  }
  const cosBank = new Float64Array(N), sinBank = new Float64Array(N);
  for (let i = 0; i < N; i++) { cosBank[i] = Math.cos(bank[i]); sinBank[i] = Math.sin(bank[i]); }

  // gravel runoffs on road/kart tracks at outside of corner exits
  const gravelSide = new Int8Array(N);
  if (t.type !== 'oval' && t.type !== 'street') {
    for (let i = 0; i < N; i++) {
      const prev1 = (i - 1 + N) % N, prev2 = (i - 2 + N) % N;
      if (cn[i] >= 0.22 && cn[i] < 0.6 && cn[prev1] >= 0.4 && cn[prev2] > cn[i]) {
        const turnDir = signedK[i] >= 0 ? 1 : -1;
        const side = -turnDir;
        for (let j = -2; j <= 2; j++) gravelSide[(i + j + N) % N] = side;
      }
    }
  }

  // pit lane geometry
  const halfSpan = Math.min(hw * 14, L * 0.18);
  const exitBlendLen = Math.min(hw * 8, L * 0.10);
  const entryBlendLen = Math.min(L * 0.08, Math.max(hw * 8, Math.min(130, L * 0.025)));
  const laneD = pitSide * hw * 2.35;
  const halfW = hw * 0.62;
  const fastD = laneD - pitSide * halfW * 0.34;
  const boxD = laneD + pitSide * halfW * 0.38;
  const boxMargin = Math.min(22, halfSpan * 0.24);
  const boxSpan = Math.max(8, halfSpan - boxMargin);
  const stalls = [];
  for (let slot = 0; slot < 10; slot++) stalls.push(-boxSpan + (slot / 9) * (boxSpan * 2));
  const pit = {
    halfSpan,
    blendLen: entryBlendLen,
    side: pitSide,
    laneD,
    fastD,
    boxD,
    halfW,
    entryStartS: -(halfSpan + entryBlendLen),
    limitStartS: -halfSpan,
    limitEndS: halfSpan,
    exitEndS: halfSpan + exitBlendLen,
    stalls,
  };

  // per-segment barrier distances (+d and -d) matched to IRL OSM barriers where available
  const wallPos = new Float64Array(N);
  const wallNeg = new Float64Array(N);
  const wallFromOsm = new Uint8Array(N);
  if (t.type === 'street') {
    wallPos.fill(hw * 1.16);
    wallNeg.fill(hw * 1.16);
  } else if (t.type === 'oval') {
    const outerD = hw * 1.12, innerD = hw * 2.0;
    wallPos.fill(pitSide > 0 ? innerD : outerD);
    wallNeg.fill(pitSide < 0 ? innerD : outerD);
  } else if (t.type === 'kart') {
    wallPos.fill(hw * 2.4);
    wallNeg.fill(hw * 2.4);
  } else {
    for (let i = 0; i < N; i++) {
      wallPos[i] = gravelSide[i] > 0 ? hw * 3.4 : hw * 2.8;
      wallNeg[i] = gravelSide[i] < 0 ? hw * 3.4 : hw * 2.8;
    }
  }
  if (t.type !== 'street') {
    const maxSearch = hw * 5.0;
    const minClear = t.type === 'oval' ? hw * 1.55 : hw + 2.0;
    const osmPos = new Float64Array(N).fill(Infinity);
    const osmNeg = new Float64Array(N).fill(Infinity);
    const pitWallLim = Math.abs(pit.laneD) + pit.halfW + 1.5;
    for (const f of t.env || []) {
      if (f.kind !== 'barrier') continue;
      const bpts = f.line || f.outer;
      if (!bpts || bpts.length < 2) continue;
      for (let k = 0; k + 1 < bpts.length; k++) {
        const [bx0, by0] = bpts[k], [bx1, by1] = bpts[k + 1];
        const segL = Math.hypot(bx1 - bx0, by1 - by0);
        const steps = Math.max(1, Math.ceil(segL / 4));
        for (let st = 0; st <= steps; st++) {
          const frac = st / steps;
          const px = bx0 + (bx1 - bx0) * frac, py = by0 + (by1 - by0) * frac;
          if (px < x0 - maxSearch || px > x1 + maxSearch || py < y0 - maxSearch || py > y1 + maxSearch) continue;
          let bestD2 = maxSearch * maxSearch, bestI = -1;
          for (let i = 0; i < N; i++) {
            const dx = px - cx[i];
            if (dx > maxSearch || dx < -maxSearch) continue;
            const dy = py - cy[i];
            if (dy > maxSearch || dy < -maxSearch) continue;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) { bestD2 = d2; bestI = i; }
          }
          if (bestI < 0) continue;
          const d = (px - cx[bestI]) * nx[bestI] + (py - cy[bestI]) * ny[bestI];
          if (Math.abs(d) < minClear) continue;
          if (t.type === 'oval' && Math.sign(d) !== pitSide) continue;
          const sRel = ((((bestI * ds + L * 0.5) % L) + L) % L) - L * 0.5;
          if (Math.sign(d) === pitSide && sRel >= pit.entryStartS - 15 && sRel <= pit.exitEndS + 15 && Math.abs(d) < pitWallLim) continue;
          for (let o = -1; o <= 1; o++) {
            const idxO = (bestI + o + N) % N;
            if (d > 0 && d < osmPos[idxO]) osmPos[idxO] = d;
            if (d < 0 && -d < osmNeg[idxO]) osmNeg[idxO] = -d;
          }
        }
      }
    }
    for (let i = 0; i < N; i++) {
      if (osmPos[i] < Infinity) { wallPos[i] = Math.max(minClear, Math.min(maxSearch, osmPos[i])); wallFromOsm[i] |= 1; }
      if (osmNeg[i] < Infinity) { wallNeg[i] = Math.max(minClear, Math.min(maxSearch, osmNeg[i])); wallFromOsm[i] |= 2; }
    }
    const taper = (arr, floor) => {
      const stepMax = ds * 0.55;
      for (let pass = 0; pass < 2; pass++) {
        for (let i = N - 1; i >= 0; i--) arr[i] = Math.min(arr[i], arr[(i + 1) % N] + stepMax);
        for (let i = 0; i < N; i++) arr[(i + 1) % N] = Math.min(arr[(i + 1) % N], arr[i] + stepMax);
      }
      const tmp = new Float64Array(arr);
      for (let i = 0; i < N; i++) {
        arr[i] = Math.max(floor, 0.25 * tmp[(i - 1 + N) % N] + 0.5 * tmp[i] + 0.25 * tmp[(i + 1) % N]);
      }
    };
    if (t.type === 'oval') taper(pitSide > 0 ? wallPos : wallNeg, minClear);
    else { taper(wallPos, minClear); taper(wallNeg, minClear); }
    for (let i = 0; i < N; i++) {
      if ((wallFromOsm[i] & 1) && (osmPos[i] === Infinity || Math.abs(wallPos[i] - osmPos[i]) > 0.8)) wallFromOsm[i] &= ~1;
      if ((wallFromOsm[i] & 2) && (osmNeg[i] === Infinity || Math.abs(wallNeg[i] - osmNeg[i]) > 0.8)) wallFromOsm[i] &= ~2;
    }
  }

  // Per-segment apex/exit kerbs (matching render-art.js) & longitudinal end tapers
  const kerbL = new Uint8Array(N); // side = -1
  const kerbR = new Uint8Array(N); // side = +1
  const kerbEndL = new Uint8Array(N);
  const kerbEndR = new Uint8Array(N);
  const inPitCorridor = (sPos, side) => {
    if (side !== pit.side) return false;
    const sr = ((((sPos + L * 0.5) % L) + L) % L) - L * 0.5;
    return sr >= pit.entryStartS - 4 && sr <= pit.exitEndS + 4;
  };
  if (t.type === 'oval') {
    for (let i = 0; i < N; i++) {
      if (cn[i] >= 0.35 && !inPitCorridor(i * ds, pit.side)) {
        if (pit.side < 0) kerbL[i] = 1;
        else kerbR[i] = 1;
      }
    }
  } else {
    const turnDir = new Int8Array(N);
    for (let i = 0; i < N; i++) {
      const dAng = wrapA(ang[(i + 1) % N] - ang[(i - 1 + N) % N]);
      turnDir[i] = Math.abs(dAng) > 1e-4 ? Math.sign(dAng) : 0;
    }
    for (let i = 0; i < N; i++) {
      const dir = turnDir[i];
      if (cn[i] >= 0.45 && dir !== 0 && !inPitCorridor(i * ds, dir)) {
        if (dir < 0) kerbL[i] = 1;
        else kerbR[i] = 1;
      }
      const prev1 = (i - 1 + N) % N;
      const prev2 = (i - 2 + N) % N;
      if (cn[i] >= 0.22 && cn[i] < 0.6 && cn[prev1] >= 0.4 && cn[prev2] > cn[i]) {
        const exitDir = turnDir[prev1] || turnDir[prev2] || dir;
        if (exitDir !== 0 && !inPitCorridor(i * ds, -exitDir)) {
          if (-exitDir < 0 && !kerbL[i]) kerbL[i] = 2;
          else if (-exitDir > 0 && !kerbR[i]) kerbR[i] = 2;
        }
      }
    }
  }
  const cleanKerbs = (kArr, side) => {
    const maxGapSeg = Math.floor(12 / ds);
    const minLenSeg = Math.ceil(10 / ds);
    let firstOn = -1, firstOff = -1;
    for (let i = 0; i < N; i++) {
      if (kArr[i] && firstOn < 0) firstOn = i;
      if (!kArr[i] && firstOff < 0) firstOff = i;
    }
    if (firstOn < 0 || firstOff < 0) return;

    // Pass 1: bridge small gaps up to 12m unless blocked by pit corridor
    let p = 0;
    while (p < N) {
      if (kArr[(firstOn + p) % N]) { p++; continue; }
      let q = p;
      while (q < N && !kArr[(firstOn + q) % N]) q++;
      if (q - p <= maxGapSeg) {
        let blocked = false;
        for (let k = p; k < q; k++) {
          if (inPitCorridor(((firstOn + k) % N) * ds, side)) { blocked = true; break; }
        }
        if (!blocked) {
          const prevK = kArr[(firstOn + p - 1 + N) % N];
          const nextK = kArr[(firstOn + q) % N];
          const fillK = (prevK === 1 && nextK === 1) ? 1 : (prevK || nextK || 2);
          for (let k = p; k < q; k++) kArr[(firstOn + k) % N] = fillK;
        }
      }
      p = q;
    }

    // Pass 2: drop short kerb stubs under 10m
    firstOff = -1;
    for (let i = 0; i < N; i++) if (!kArr[i]) { firstOff = i; break; }
    if (firstOff < 0) return;
    p = 0;
    while (p < N) {
      if (!kArr[(firstOff + p) % N]) { p++; continue; }
      let q = p;
      while (q < N && kArr[(firstOff + q) % N]) q++;
      if (q - p < minLenSeg) {
        for (let k = p; k < q; k++) kArr[(firstOff + k) % N] = 0;
      }
      p = q;
    }
  };
  cleanKerbs(kerbL, -1);
  cleanKerbs(kerbR, 1);

  const computeEndTaper = (kArr, endArr) => {
    const taperSegs = Math.max(1, 2.5 / Math.max(0.2, ds));
    for (let i = 0; i < N; i++) {
      if (!kArr[i]) continue;
      let df = 0, db = 0;
      while (df < N && kArr[(i + df + 1) % N]) df++;
      while (db < N && kArr[(i - db - 1 + N) % N]) db++;
      const frac = Math.min(1, (Math.min(df, db) + 0.5) / taperSegs);
      endArr[i] = Math.round(frac * 255);
    }
  };
  computeEndTaper(kerbL, kerbEndL);
  computeEndTaper(kerbR, kerbEndR);

  if (t.type !== 'oval') {
    refineMinTimeLine(cx, cy, nx, ny, hw, R0, line, kerbL, kerbR, t.type);
    for (let i = 0; i < N; i++) {
      rx[i] = cx[i] + line[i] * nx[i];
      ry[i] = cy[i] + line[i] * ny[i];
      lineD1[i] = (line[(i + 1) % N] - line[(i - 1 + N) % N]) / (2 * ds);
    }
    pathCurvature(rx, ry, signedKap, kap);
    for (let i = 0; i < N; i++) {
      let k = 0, sk = 0;
      for (let j = -3; j <= 3; j++) {
        const idxJ = (i + j + N) % N, w = kw[j + 3];
        k += kap[idxJ] * w;
        sk += signedKap[idxJ] * w;
      }
      ks[i] = k / 44;
      signedK[i] = sk / 44;
    }
    profile(R0);
  }

  // cornerShare: the fraction of lap time weighted toward corner speed (the rest toward straight speed)
  return cache[t.id] = { id: t.id, type: t.type, N, ds, L, hw, cx, cy, ang, nx, ny, rx, ry, line, lineD1, v, cn, ks, signedK, bank, cosBank, sinBank, gravelSide, kerbL, kerbR, kerbEndL, kerbEndR, pit, wallPos, wallNeg, wallFromOsm, T, cornerShare: Tc / T, pitSide, bounds: [x0, y0, x1, y1] };
}

export function idx(G, s) {
  const ss = ((s % G.L) + G.L) % G.L;
  return Math.floor(ss / G.ds) % G.N;
}
export function lineAt(G, s) {
  const ss = ((s % G.L) + G.L) % G.L;
  const u = ss / G.ds, fl = Math.floor(u), i = fl % G.N, j = i + 1 === G.N ? 0 : i + 1;
  return G.line[i] + (G.line[j] - G.line[i]) * (u - fl);
}
export function pose(G, s, d, out = null) {
  const ss = ((s % G.L) + G.L) % G.L;
  const u = ss / G.ds, fl = Math.floor(u), i = fl % G.N, j = i + 1 === G.N ? 0 : i + 1, f = u - fl;
  const a = G.ang[i] + wrapA(G.ang[j] - G.ang[i]) * f;
  const x = G.cx[i] + (G.cx[j] - G.cx[i]) * f - Math.sin(a) * d;
  const y = G.cy[i] + (G.cy[j] - G.cy[i]) * f + Math.cos(a) * d;
  if (out) { out.x = x; out.y = y; out.a = a; return out; }
  return { x, y, a };
}

export function project(G, x, y, hintIdx = -1, out = null) {
  const { N, cx, cy, ang, ds, L, hw } = G;
  let bestI = 0, bestT = 0, bestDist2 = Infinity;
  if (hintIdx >= 0) {
    const h = hintIdx < N ? hintIdx : (hintIdx % N);
    const fast = N > 16;
    for (let k = -16; k <= 16; k++) {
      let i = h + k;
      if (fast) { if (i < 0) i += N; else if (i >= N) i -= N; }
      else i = ((i % N) + N) % N;
      const j = i + 1 === N ? 0 : i + 1;
      const cxi = cx[i], cyi = cy[i];
      const dx = cx[j] - cxi, dy = cy[j] - cyi;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((x - cxi) * dx + (y - cyi) * dy) / len2)) : 0;
      const qx = cxi + dx * t, qy = cyi + dy * t;
      const d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
      if (d2 < bestDist2) { bestDist2 = d2; bestI = i; bestT = t; }
    }
  }
  if (hintIdx < 0 || bestDist2 > (hw * 4) ** 2) {
    for (let i = 0; i < N; i++) {
      const j = i + 1 === N ? 0 : i + 1;
      const cxi = cx[i], cyi = cy[i];
      const dx = cx[j] - cxi, dy = cy[j] - cyi;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((x - cxi) * dx + (y - cyi) * dy) / len2)) : 0;
      const qx = cxi + dx * t, qy = cyi + dy * t;
      const d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
      if (d2 < bestDist2) { bestDist2 = d2; bestI = i; bestT = t; }
    }
  }
  const j = bestI + 1 === N ? 0 : bestI + 1;
  const qx = cx[bestI] + (cx[j] - cx[bestI]) * bestT;
  const qy = cy[bestI] + (cy[j] - cy[bestI]) * bestT;
  const a = ang[bestI] + wrapA(ang[j] - ang[bestI]) * bestT;
  const nx = -Math.sin(a), ny = Math.cos(a);
  const d = (x - qx) * nx + (y - qy) * ny;
  const s = ((bestI + bestT) * ds) % L;
  if (out) {
    out.segIdx = bestI; out.s = s; out.d = d; out.heading = a;
    out.nx = nx; out.ny = ny; out.dist2 = bestDist2;
    return out;
  }
  return { segIdx: bestI, s, d, heading: a, nx, ny, dist2: bestDist2 };
}

export function pitOffsetAt(G, sRel) {
  const { pit, hw } = G;
  const edgeD = pit.side * hw * 0.72;
  const fastD = pit.fastD ?? pit.laneD;
  if (sRel <= pit.entryStartS || sRel >= pit.exitEndS) return edgeD;
  if (sRel >= pit.limitStartS && sRel <= pit.limitEndS) return fastD;
  if (sRel < pit.limitStartS) {
    const u = (sRel - pit.entryStartS) / (pit.limitStartS - pit.entryStartS);
    const b = 0.5 - 0.5 * Math.cos(Math.PI * u);
    return edgeD + (fastD - edgeD) * b;
  }
  const u = (sRel - pit.limitEndS) / (pit.exitEndS - pit.limitEndS);
  const b = 0.5 - 0.5 * Math.cos(Math.PI * u);
  return fastD + (edgeD - fastD) * b;
}

export function kerbColliderAt(G, s, d, segIdx, out = null) {
  const res = out || { h: 0, dhDd: 0, dhDs: 0, active: false, kind: 0 };
  if (!G || G.type === 'oval' || !G.kerbL || !G.kerbR) {
    res.h = 0; res.dhDd = 0; res.dhDs = 0; res.active = false; res.kind = 0;
    return res;
  }
  const side = d >= 0 ? 1 : -1;
  const kerbKind = side < 0 ? G.kerbL[segIdx] : G.kerbR[segIdx];
  const dIn = G.hw - 0.15;
  const u = (Math.abs(d) - dIn) / 1.50;
  if (!kerbKind || u < 0 || u > 1) {
    res.h = 0; res.dhDd = 0; res.dhDs = 0; res.active = false; res.kind = 0;
    return res;
  }
  const isLowKerb = G.type === 'kart' || G.type === 'oval';
  const peakH = isLowKerb ? (kerbKind === 1 ? 0.024 : 0.018) : (kerbKind === 1 ? 0.055 : 0.042);
  const endArr = side < 0 ? G.kerbEndL : G.kerbEndR;
  const taper = endArr ? endArr[segIdx] / 255 : 1;

  let ramp = 1;
  let dRampDu = 0;
  if (u < 0.28) {
    ramp = u / 0.28;
    dRampDu = 1 / 0.28;
  } else if (u > 0.82) {
    const drop = 1 - ((u - 0.82) / 0.18) * 0.90;
    if (drop > 0.10) {
      ramp = drop;
      dRampDu = -0.90 / 0.18;
    } else {
      ramp = 0.10;
      dRampDu = 0;
    }
  }

  const kRib = (Math.PI * 2) / 0.85;
  const ribAmp = isLowKerb ? 0.004 : 0.010;
  const onRib = u >= 0.18 && u <= 0.85;
  const rib = onRib ? ribAmp * (0.5 + 0.5 * Math.sin(s * kRib)) : 0;
  const dRibDs = onRib ? ribAmp * 0.5 * kRib * Math.cos(s * kRib) : 0;

  const h = (peakH * ramp + rib * ramp) * taper;
  res.h = h;
  res.dhDd = side * ((peakH + rib) * dRampDu / 1.50) * taper;
  res.dhDs = (dRibDs * ramp) * taper;
  res.active = h > 1e-5;
  res.kind = kerbKind;
  return res;
}

export function kerbHeightAt(G, s, d, segIdx) {
  return kerbColliderAt(G, s, d, segIdx).h;
}

export function surfaceAt(G, s, d, segIdx, inPit = false) {
  const { L, hw, pit, gravelSide } = G;
  const sRel = ((((s + L / 2) % L) + L) % L) - L / 2;
  const absD = Math.abs(d);
  if (inPit || (absD > hw && ((sRel >= pit.limitStartS && sRel <= pit.limitEndS && Math.abs(d - pit.laneD) <= pit.halfW + 1.4) || (sRel >= pit.entryStartS && sRel <= pit.exitEndS && Math.abs(d - pitOffsetAt(G, sRel)) <= pit.halfW + 1.4)))) {
    return 'pit';
  }
  if (G.type === 'oval' && Math.sign(d) === G.pitSide && absD <= hw * 1.45) return 'pit';
  if (absD <= hw - 0.15) return 'asphalt';
  if (absD <= hw + 1.35) {
    const hasKerb = G.type !== 'oval' && (d < 0 ? G.kerbL?.[segIdx] : G.kerbR?.[segIdx]);
    if (hasKerb) return 'kerb';
    if (absD <= hw) return 'asphalt';
  }
  if (gravelSide[segIdx] !== 0 && Math.sign(d) === gravelSide[segIdx]) return 'gravel';
  return 'grass';
}

export function surfaceHeightAt(G, s, d, segIdx, surf, trackType) {
  if (surf === 'kerb') return kerbHeightAt(G, s, d, segIdx);
  if (surf === 'grass') return -0.008 + 0.020 * Math.sin(s * 1.15 + d * 0.7) + 0.010 * Math.cos(s * 2.9 - d * 1.4);
  if (surf === 'gravel') return -0.018 + 0.022 * Math.sin(s * 2.4 + d * 1.3) + 0.014 * Math.cos(s * 5.1 + d * 2.1);
  if (surf === 'dirt') return -0.006 + 0.015 * Math.sin(s * 1.9 + d * 1.1);
  const amp = trackType === 'street' ? 0.008 : trackType === 'oval' ? 0.003 : 0.004;
  const undul = amp * (0.6 * Math.sin(s * 0.21) + 0.4 * Math.sin(s * 0.67 + 1.3));
  const crown = G ? 0.003 * (1 - Math.min(1, (d / Math.max(1, G.hw)) ** 2)) : 0;
  return undul + crown;
}
