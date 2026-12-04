// Track geometry shared by simulation and rendering: an evenly sampled centreline,
// a minimum-curvature racing line, and a speed profile with braking and acceleration zones.
// All distances are in the track's own layout units; lateral offsets are along the left normal.
import { trackPoints } from './tracks.js';

const HALF_WIDTH_M = { road: 7.5, street: 6.0, kart: 4.5, oval: 11.0 }; // real-meter half-widths
const CORNER_REF = { road: 14, street: 14, kart: 9, oval: 4 };          // radius (in half-widths) taken flat out
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
const cache = {};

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

  // racing line: relax lateral offsets toward a minimum-curvature path within the track limits
  const lim = hw * .66, line = new Float64Array(N);
  const rx = new Float64Array(cx), ry = new Float64Array(cy);
  for (let it = 0; it < 1200; it++) {
    let maxDelta = 0;
    for (let i = 0; i < N; i++) {
      const i2 = (i - 2 + N) % N, i1 = (i - 1 + N) % N, j1 = (i + 1) % N, j2 = (i + 2) % N;
      const tx = (-rx[i2] + 4 * rx[i1] + 4 * rx[j1] - rx[j2]) / 6;
      const ty = (-ry[i2] + 4 * ry[i1] + 4 * ry[j1] - ry[j2]) / 6;
      const v = (tx - cx[i]) * nx[i] + (ty - cy[i]) * ny[i];
      const nv = v < -lim ? -lim : v > lim ? lim : v;
      const d = Math.abs(nv - line[i]);
      if (d > maxDelta) maxDelta = d;
      line[i] = nv;
      rx[i] = cx[i] + nv * nx[i];
      ry[i] = cy[i] + nv * ny[i];
    }
    if (maxDelta < 1e-4) break;
  }
  const px = k => rx[(k % N + N) % N], py = k => ry[(k % N + N) % N];

  // curvature of the racing line -> corner speeds -> braking and acceleration passes
  const head = new Float64Array(N), kap = new Float64Array(N), v = new Float64Array(N);
  for (let i = 0; i < N; i++) head[i] = Math.atan2(py(i + 1) - py(i - 1), px(i + 1) - px(i - 1));
  for (let i = 0; i < N; i++) kap[i] = Math.abs(wrapA(head[(i + 1) % N] - head[(i - 1 + N) % N])) / (2 * ds);
  const ks = new Float64Array(N);
  for (let i = 0; i < N; i++) { let k = 0; for (let j = -2; j <= 2; j++) k += kap[(i + j + N) % N]; ks[i] = k / 5; }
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

  // cornerShare: the fraction of lap time weighted toward corner speed (the rest toward straight speed)
  return cache[t.id] = { id: t.id, type: t.type, N, ds, L, hw, cx, cy, ang, nx, ny, line, v, cn, T, cornerShare: Tc / T, pitSide: t.type === 'oval' ? -out : out, bounds: [x0, y0, x1, y1] };
}

const seg = (G, s) => { s = ((s % G.L) + G.L) % G.L; const u = s / G.ds, i = Math.floor(u) % G.N; return [i, (i + 1) % G.N, u - Math.floor(u)]; };
export const idx = (G, s) => seg(G, s)[0];
export function lineAt(G, s) { const [i, j, f] = seg(G, s); return G.line[i] + (G.line[j] - G.line[i]) * f; }
export function pose(G, s, d) {
  const [i, j, f] = seg(G, s), a = G.ang[i] + wrapA(G.ang[j] - G.ang[i]) * f;
  return { x: G.cx[i] + (G.cx[j] - G.cx[i]) * f - Math.sin(a) * d, y: G.cy[i] + (G.cy[j] - G.cy[i]) * f + Math.cos(a) * d, a };
}
