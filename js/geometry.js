// Track geometry shared by simulation and rendering: an evenly sampled centreline,
// a minimum-curvature racing line, and a speed profile with braking and acceleration zones.
// All distances are in the track's own layout units; lateral offsets are along the left normal.
import { trackPoints } from './tracks.js';

const HALF_WIDTH = { road: .021, street: .015, kart: .036, oval: .036 }; // fraction of layout size
const CORNER_REF = { road: 14, street: 14, kart: 9, oval: 4 };          // radius (in half-widths) taken flat out
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
const cache = {};

export function geo(t) {
  if (cache[t.id]) return cache[t.id];
  const raw = trackPoints(t), n0 = raw.length;
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const [x, y] of raw) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const hw = Math.max(x1 - x0, y1 - y0) * (HALF_WIDTH[t.type] || .017);

  // resample evenly
  const cum = [0];
  for (let i = 1; i <= n0; i++) { const a = raw[i - 1], b = raw[i % n0]; cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const L = cum[n0], N = Math.max(80, Math.round(L / (hw * .5))), ds = L / N;
  const cx = new Float64Array(N), cy = new Float64Array(N);
  for (let i = 0, j = 0; i < N; i++) {
    const s = i * ds; while (cum[j + 1] < s) j++;
    const f = (s - cum[j]) / ((cum[j + 1] - cum[j]) || 1), a = raw[j], b = raw[(j + 1) % n0];
    cx[i] = a[0] + (b[0] - a[0]) * f; cy[i] = a[1] + (b[1] - a[1]) * f;
  }
  const ang = new Float64Array(N), nx = new Float64Array(N), ny = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = (i - 1 + N) % N, b = (i + 1) % N;
    ang[i] = Math.atan2(cy[b] - cy[a], cx[b] - cx[a]); nx[i] = -Math.sin(ang[i]); ny[i] = Math.cos(ang[i]);
  }

  // racing line: relax lateral offsets toward a minimum-curvature path within the track limits
  const lim = hw * .66, line = new Float64Array(N);
  const px = k => { k = (k % N + N) % N; return cx[k] + line[k] * nx[k]; };
  const py = k => { k = (k % N + N) % N; return cy[k] + line[k] * ny[k]; };
  for (let it = 0; it < 2400; it++) {
    for (let i = 0; i < N; i++) {
      const tx = (-px(i - 2) + 4 * px(i - 1) + 4 * px(i + 1) - px(i + 2)) / 6;
      const ty = (-py(i - 2) + 4 * py(i - 1) + 4 * py(i + 1) - py(i + 2)) / 6;
      const v = (tx - cx[i]) * nx[i] + (ty - cy[i]) * ny[i];
      line[i] = v < -lim ? -lim : v > lim ? lim : v;
    }
  }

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
