// Track geometry shared by simulation and rendering: an evenly sampled centreline,
// a minimum-curvature racing line, and a speed profile with braking and acceleration zones.
// All distances are in the track's own layout units; lateral offsets are along the left normal.
import { trackPoints } from './tracks.js';

const HALF_WIDTH_M = { road: 7.5, street: 6.0, kart: 4.5, oval: 11.0 }; // real-meter half-widths
const CORNER_REF = { road: 14, street: 14, kart: 9, oval: 4 };          // radius (in half-widths) taken flat out
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
const cache = {};

// Periodic box-constrained minimum-curvature racing line:
// min_{|d|<=lim} 0.5 * sum[ (kc + D2*d)^2 + w1*(D1*d)^2 + w0*d^2 ]
// Solved via cyclic pentadiagonal LDL^T (2x2 Schur complement) + Primal-Dual Active Set.
function solveRacingLine(ang, ds, hw, lim) {
  const N = ang.length;
  const rawKc = new Float64Array(N);
  for (let i = 0; i < N; i++) rawKc[i] = wrapA(ang[(i + 1) % N] - ang[(i - 1 + N) % N]) / (2 * ds);

  // Gaussian smooth kc (sigma = 2.0*hw) to strip C1 Catmull-Rom knot ripples while keeping real corners
  const sigM = hw * 2.0;
  const rad = Math.min(Math.floor((N - 1) / 2), Math.max(1, Math.round(sigM * 2.5 / ds)));
  const kern = new Float64Array(2 * rad + 1);
  let kSum = 0;
  for (let j = -rad; j <= rad; j++) { const w = Math.exp(-0.5 * (j * ds / sigM) ** 2); kern[j + rad] = w; kSum += w; }
  const kc = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let s = 0;
    for (let j = -rad; j <= rad; j++) s += rawKc[(i + j + N) % N] * kern[j + rad];
    kc[i] = s / kSum;
  }

  // Overdamped regularization (w1^2 > 4*w0) guarantees purely real decay roots with zero straight-line ringing
  const ell = hw * 3.2, w1 = 1 / (ell * ell), w0 = 0.22 * w1 * w1;
  const invDs2 = 1 / (ds * ds), invDs4 = invDs2 * invDs2;
  const g = new Float64Array(N);
  for (let i = 0; i < N; i++) g[i] = (kc[(i - 1 + N) % N] - 2 * kc[i] + kc[(i + 1) % N]) * invDs2;
  const h0 = 6 * invDs4 + 2 * w1 * invDs2 + w0;
  const h1 = -4 * invDs4 - w1 * invDs2;
  const h2 = invDs4;

  const n = N - 2;
  const state = new Int8Array(N);
  const d = new Float64Array(N);
  const D = new Float64Array(n), L1 = new Float64Array(n), L2 = new Float64Array(n);
  const rhs = new Float64Array(N), y = new Float64Array(n);
  const v0 = new Float64Array(n), v1 = new Float64Array(n), w0v = new Float64Array(n), w1v = new Float64Array(n);

  const solveA = (b, out) => {
    for (let i = 0; i < n; i++) {
      let s = b[i];
      if (i >= 1) s -= L1[i - 1] * out[i - 1];
      if (i >= 2) s -= L2[i - 2] * out[i - 2];
      out[i] = s;
    }
    for (let i = 0; i < n; i++) out[i] /= D[i];
    for (let i = n - 1; i >= 0; i--) {
      let s = out[i];
      if (i + 1 < n) s -= L1[i] * out[i + 1];
      if (i + 2 < n) s -= L2[i] * out[i + 2];
      out[i] = s;
    }
  };

  const solveFree = () => {
    for (let i = 0; i < n; i++) {
      const si = state[i];
      let di = si ? 1 : h0;
      if (!si) {
        if (i >= 1 && !state[i - 1]) di -= L1[i - 1] * L1[i - 1] * D[i - 1];
        if (i >= 2 && !state[i - 2]) di -= L2[i - 2] * L2[i - 2] * D[i - 2];
      }
      D[i] = di;
      if (i + 1 < n) {
        if (si || state[i + 1]) L1[i] = 0;
        else {
          let s1 = h1;
          if (i >= 1 && !state[i - 1]) s1 -= L2[i - 1] * L1[i - 1] * D[i - 1];
          L1[i] = s1 / di;
        }
      }
      if (i + 2 < n) L2[i] = (si || state[i + 2]) ? 0 : h2 / di;
    }
    v0.fill(0); v1.fill(0);
    const sn0 = state[n], sn1 = state[n + 1];
    if (!sn0) {
      if (!state[0]) v0[0] = h2;
      if (!state[n - 2]) v0[n - 2] = h2;
      if (!state[n - 1]) v0[n - 1] = h1;
    }
    if (!sn1) {
      if (!state[0]) v1[0] = h1;
      if (!state[1]) v1[1] = h2;
      if (!state[n - 1]) v1[n - 1] = h2;
    }
    solveA(v0, w0v);
    solveA(v1, w1v);
    const s00 = (sn0 ? 1 : h0) - (v0[0] * w0v[0] + v0[n - 2] * w0v[n - 2] + v0[n - 1] * w0v[n - 1]);
    const s01 = ((sn0 || sn1) ? 0 : h1) - (v0[0] * w1v[0] + v0[n - 2] * w1v[n - 2] + v0[n - 1] * w1v[n - 1]);
    const s10 = ((sn0 || sn1) ? 0 : h1) - (v1[0] * w0v[0] + v1[1] * w0v[1] + v1[n - 1] * w0v[n - 1]);
    const s11 = (sn1 ? 1 : h0) - (v1[0] * w1v[0] + v1[1] * w1v[1] + v1[n - 1] * w1v[n - 1]);
    const det = s00 * s11 - s01 * s10;
    const is00 = s11 / det, is01 = -s01 / det, is10 = -s10 / det, is11 = s00 / det;
    for (let i = 0; i < N; i++) {
      if (state[i]) rhs[i] = state[i] * lim;
      else {
        const i2 = (i - 2 + N) % N, i1 = (i - 1 + N) % N, j1 = (i + 1) % N, j2 = (i + 2) % N;
        rhs[i] = -g[i] - (state[i2] + state[j2]) * h2 * lim - (state[i1] + state[j1]) * h1 * lim;
      }
    }
    solveA(rhs, y);
    const r0 = rhs[n] - (v0[0] * y[0] + v0[n - 2] * y[n - 2] + v0[n - 1] * y[n - 1]);
    const r1 = rhs[n + 1] - (v1[0] * y[0] + v1[1] * y[1] + v1[n - 1] * y[n - 1]);
    const x0 = is00 * r0 + is01 * r1, x1 = is10 * r0 + is11 * r1;
    for (let i = 0; i < n; i++) d[i] = y[i] - w0v[i] * x0 - w1v[i] * x1;
    d[n] = x0; d[n + 1] = x1;
  };

  const cScale = 1 / h0;
  const pdasStep = () => {
    solveFree();
    let changed = 0;
    for (let i = 0; i < N; i++) {
      const grad = h2 * (d[(i - 2 + N) % N] + d[(i + 2) % N]) + h1 * (d[(i - 1 + N) % N] + d[(i + 1) % N]) + h0 * d[i] + g[i];
      const test = d[i] - cScale * grad;
      const ns = test > lim + 1e-11 ? 1 : test < -lim - 1e-11 ? -1 : 0;
      if (ns !== state[i]) { state[i] = ns; changed++; }
    }
    return changed;
  };

  let converged = false;
  for (let it = 0; it < 16; it++) {
    if (!pdasStep()) { converged = true; break; }
  }
  if (!converged) {
    // Rare 2-cycle on a clamp edge: monotone projected SOR settles boundary, then exact active-set polish
    for (let i = 0; i < N; i++) d[i] = d[i] < -lim ? -lim : d[i] > lim ? lim : d[i];
    for (let it = 0; it < 60; it++) {
      let maxD = 0;
      for (let i = 0; i < N; i++) {
        const i2 = (i - 2 + N) % N, i1 = (i - 1 + N) % N, j1 = (i + 1) % N, j2 = (i + 2) % N;
        const target = -(h2 * (d[i2] + d[j2]) + h1 * (d[i1] + d[j1]) + g[i]) / h0;
        const nv = d[i] + 1.35 * (target - d[i]);
        const c = nv < -lim ? -lim : nv > lim ? lim : nv;
        const diff = Math.abs(c - d[i]);
        if (diff > maxD) maxD = diff;
        d[i] = c;
      }
      if (maxD < 1e-6) break;
    }
    for (let i = 0; i < N; i++) state[i] = d[i] >= lim - 1e-6 ? 1 : d[i] <= -lim + 1e-6 ? -1 : 0;
    for (let it = 0; it < 6; it++) {
      if (!pdasStep()) { converged = true; break; }
    }
    if (!converged) for (let i = 0; i < N; i++) d[i] = d[i] < -lim ? -lim : d[i] > lim ? lim : d[i];
  }
  return d;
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

  // racing line: periodic minimum-curvature QP within ±0.82 * hw
  const lim = hw * 0.82;
  const line = solveRacingLine(ang, ds, hw, lim);
  const rx = new Float64Array(N), ry = new Float64Array(N), lineD1 = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    rx[i] = cx[i] + line[i] * nx[i];
    ry[i] = cy[i] + line[i] * ny[i];
    lineD1[i] = (line[(i + 1) % N] - line[(i - 1 + N) % N]) / (2 * ds);
  }
  const px = k => rx[(k % N + N) % N], py = k => ry[(k % N + N) % N];

  // curvature of the racing line -> corner speeds -> braking and acceleration passes
  const head = new Float64Array(N), kap = new Float64Array(N), signedKap = new Float64Array(N), v = new Float64Array(N);
  for (let i = 0; i < N; i++) head[i] = Math.atan2(py(i + 1) - py(i - 1), px(i + 1) - px(i - 1));
  for (let i = 0; i < N; i++) {
    const sk = wrapA(head[(i + 1) % N] - head[(i - 1 + N) % N]) / (2 * ds);
    signedKap[i] = sk;
    kap[i] = Math.abs(sk);
  }
  const ks = new Float64Array(N), signedK = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let k = 0, sk = 0;
    for (let j = -2; j <= 2; j++) {
      const idxJ = (i + j + N) % N;
      k += kap[idxJ];
      sk += signedKap[idxJ];
    }
    ks[i] = k / 5;
    signedK[i] = sk / 5;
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
  const blendLen = Math.min(hw * 8, L * 0.10);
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
    blendLen,
    side: pitSide,
    laneD,
    fastD,
    boxD,
    halfW,
    entryStartS: -(halfSpan + blendLen),
    limitStartS: -halfSpan,
    limitEndS: halfSpan,
    exitEndS: halfSpan + blendLen,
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
  }

  // cornerShare: the fraction of lap time weighted toward corner speed (the rest toward straight speed)
  return cache[t.id] = { id: t.id, type: t.type, N, ds, L, hw, cx, cy, ang, nx, ny, rx, ry, line, lineD1, v, cn, ks, signedK, bank, cosBank, sinBank, gravelSide, pit, wallPos, wallNeg, wallFromOsm, T, cornerShare: Tc / T, pitSide, bounds: [x0, y0, x1, y1] };
}

const seg = (G, s) => { s = ((s % G.L) + G.L) % G.L; const u = s / G.ds, i = Math.floor(u) % G.N; return [i, (i + 1) % G.N, u - Math.floor(u)]; };
export const idx = (G, s) => seg(G, s)[0];
export function lineAt(G, s) { const [i, j, f] = seg(G, s); return G.line[i] + (G.line[j] - G.line[i]) * f; }
export function lineDerivAt(G, s) { const [i, j, f] = seg(G, s); return G.lineD1[i] + (G.lineD1[j] - G.lineD1[i]) * f; }
export function signedKAt(G, s) { const [i, j, f] = seg(G, s); return G.signedK[i] + (G.signedK[j] - G.signedK[i]) * f; }
export function pose(G, s, d) {
  const [i, j, f] = seg(G, s), a = G.ang[i] + wrapA(G.ang[j] - G.ang[i]) * f;
  return { x: G.cx[i] + (G.cx[j] - G.cx[i]) * f - Math.sin(a) * d, y: G.cy[i] + (G.cy[j] - G.cy[i]) * f + Math.cos(a) * d, a };
}

export function project(G, x, y, hintIdx = -1) {
  const { N, cx, cy, ang, ds, L, hw } = G;
  let bestI = 0, bestT = 0, bestDist2 = Infinity;
  const checkSeg = i => {
    const j = (i + 1) % N;
    const dx = cx[j] - cx[i], dy = cy[j] - cy[i];
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((x - cx[i]) * dx + (y - cy[i]) * dy) / len2)) : 0;
    const qx = cx[i] + dx * t, qy = cy[i] + dy * t;
    const d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
    if (d2 < bestDist2) { bestDist2 = d2; bestI = i; bestT = t; }
  };
  if (hintIdx >= 0) {
    for (let k = -16; k <= 16; k++) checkSeg(((hintIdx + k) % N + N) % N);
  }
  if (hintIdx < 0 || bestDist2 > (hw * 4) ** 2) {
    for (let i = 0; i < N; i++) checkSeg(i);
  }
  const j = (bestI + 1) % N;
  const qx = cx[bestI] + (cx[j] - cx[bestI]) * bestT;
  const qy = cy[bestI] + (cy[j] - cy[bestI]) * bestT;
  const a = ang[bestI] + wrapA(ang[j] - ang[bestI]) * bestT;
  const nx = -Math.sin(a), ny = Math.cos(a);
  const d = (x - qx) * nx + (y - qy) * ny;
  const s = ((bestI + bestT) * ds) % L;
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

export function surfaceAt(G, s, d, segIdx, inPit = false) {
  const { L, hw, pit, gravelSide } = G;
  const sRel = ((((s + L / 2) % L) + L) % L) - L / 2;
  if (inPit || (sRel >= pit.limitStartS && sRel <= pit.limitEndS && Math.abs(d - pit.laneD) <= pit.halfW + 1.4) || (sRel >= pit.entryStartS && sRel <= pit.exitEndS && Math.abs(d - pitOffsetAt(G, sRel)) <= pit.halfW + 1.4)) {
    return 'pit';
  }
  if (G.type === 'oval' && Math.sign(d) === G.pitSide && Math.abs(d) <= hw * 1.45) return 'pit';
  if (Math.abs(d) <= hw) return 'asphalt';
  if (Math.abs(d) <= hw + 1.5) return 'kerb';
  if (gravelSide[segIdx] !== 0 && Math.sign(d) === gravelSide[segIdx]) return 'gravel';
  return 'grass';
}
