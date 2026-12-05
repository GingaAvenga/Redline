// Pure 3D track math, elevation/banking profiles, and track/pit-lane clearance guards.
// No DOM or Three.js imports so headless Node tests can verify all 18 circuits directly.
import { pose, pitOffsetAt } from './geometry.js';

export const TRACK_Y = 0.06;

export function makeTrackProfile(G, T, scale) {
  const N = G.N;
  let overIdx = -1, underIdx = -1;
  if (T.id === 'suzuka') {
    let bestD2 = Infinity;
    const minGap = Math.floor(N * 0.15);
    for (let i = 0; i < N; i++) {
      for (let j = i + minGap; j < N; j++) {
        if (N - (j - i) < minGap) continue;
        const dx = G.cx[i] - G.cx[j], dy = G.cy[i] - G.cy[j];
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) { bestD2 = d2; overIdx = i; underIdx = j; }
      }
    }
  }

  const bridgeH = Math.max(0.55, 6.4 * scale);
  const bridgeHalfSpan = 0.072;
  const elevAt = (s) => {
    if (T.id !== 'suzuka' || overIdx < 0) return 0;
    const u = ((s / G.L) % 1 + 1) % 1;
    const center = overIdx / N;
    let d = Math.abs(u - center);
    if (d > 0.5) d = 1 - d;
    if (d >= bridgeHalfSpan) return 0;
    return bridgeH * 0.5 * (1 + Math.cos((Math.PI * d) / bridgeHalfSpan));
  };

  const bankAt = (s) => {
    if (!G.bank || !T.bank) return 0;
    const sn = ((s % G.L) + G.L) % G.L;
    const f = sn / G.ds;
    const i0 = Math.floor(f) % N, i1 = (i0 + 1) % N, t = f - Math.floor(f);
    return (G.bank[i0] * (1 - t) + G.bank[i1] * t) * 0.55;
  };

  const bankLiftAt = (s, dMeters) => {
    const b = bankAt(s);
    if (b <= 1e-4) return 0;
    const outerDist = Math.max(0, Math.min(G.hw * 2.25, -G.pitSide * dMeters + G.hw));
    return outerDist * Math.tan(b) * scale;
  };

  const surfaceYAt = (s, dMeters = 0) => TRACK_Y + elevAt(s) + bankLiftAt(s, dMeters);
  const sRelOf = s => ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
  const inPitCorridor = (s, side, padM = 6) => {
    if (side !== G.pit.side) return false;
    const sr = sRelOf(s);
    return sr >= G.pit.entryStartS - padM && sr <= G.pit.exitEndS + padM;
  };

  return { overIdx, underIdx, bridgeH, bridgeHalfSpan, elevAt, bankAt, bankLiftAt, surfaceYAt, sRelOf, inPitCorridor };
}

export function makeTrackClearance(G) {
  const cell = Math.max(12, G.hw * 2.5);
  const trackGrid = new Map();
  const pitGrid = new Map();
  const addPt = (grid, x, y, idx) => {
    const ix = Math.floor(x / cell), iy = Math.floor(y / cell);
    const key = `${ix},${iy}`;
    let arr = grid.get(key);
    if (!arr) { arr = []; grid.set(key, arr); }
    arr.push(x, y, idx);
  };
  for (let i = 0; i < G.N; i++) addPt(trackGrid, G.cx[i], G.cy[i], i);
  const pitStep = Math.max(1.5, Math.min(3.0, G.pit.halfW));
  for (let s = G.pit.entryStartS; s <= G.pit.exitEndS; s += pitStep) {
    const p = pose(G, s, pitOffsetAt(G, s));
    addPt(pitGrid, p.x, p.y, -1);
  }

  function queryGrid(grid, mx, my, skipIdx = -1, skipRange = 0) {
    const ix = Math.floor(mx / cell), iy = Math.floor(my / cell);
    let best2 = Infinity, bx = mx, by = my;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const arr = grid.get(`${ix + dx},${iy + dy}`);
        if (!arr) continue;
        for (let k = 0; k < arr.length; k += 3) {
          if (skipIdx >= 0 && skipRange > 0) {
            let di = Math.abs(arr[k + 2] - skipIdx);
            if (di > G.N * 0.5) di = G.N - di;
            if (di <= skipRange) continue;
          }
          const ddx = mx - arr[k], ddy = my - arr[k + 1];
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 < best2) { best2 = d2; bx = arr[k]; by = arr[k + 1]; }
        }
      }
    }
    return { dist: Math.sqrt(best2), tx: bx, ty: by };
  }

  const nearestTrack = (mx, my) => {
    const t = queryGrid(trackGrid, mx, my);
    const p = queryGrid(pitGrid, mx, my);
    return p.dist < t.dist ? p : t;
  };
  const pitClearance = (mx, my) => queryGrid(pitGrid, mx, my).dist - G.pit.halfW;
  const trackClearance = (mx, my) => queryGrid(trackGrid, mx, my).dist - G.hw;
  const otherTrackClearance = (mx, my, selfIdx) => queryGrid(trackGrid, mx, my, selfIdx, Math.max(6, Math.ceil(G.hw * 2.5 / G.ds))).dist - G.hw;
  const asphaltClearance = (mx, my) => Math.min(trackClearance(mx, my), pitClearance(mx, my));

  // Unbounded finite distance for sorting distant scenery (e.g. >1600 OSM trees on Le Mans/Spa)
  const stride = Math.max(1, Math.floor(G.N / 160));
  const approxTrackDist2 = (mx, my) => {
    let best2 = Infinity;
    for (let i = 0; i < G.N; i += stride) {
      const dx = mx - G.cx[i], dy = my - G.cy[i];
      const d2 = dx * dx + dy * dy;
      if (d2 < best2) best2 = d2;
    }
    return best2;
  };

  const isPolyClear = (outer, marginM) => {
    if (!outer || outer.length < 3) return false;
    let cx = 0, cy = 0;
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i], b = outer[(i + 1) % outer.length];
      cx += a[0]; cy += a[1];
      if (asphaltClearance(a[0], a[1]) < marginM) return false;
      const segL = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const subs = Math.min(8, Math.max(1, Math.ceil(segL / 6)));
      for (let s = 1; s < subs; s++) {
        const f = s / subs;
        if (asphaltClearance(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f) < marginM) return false;
      }
    }
    cx /= outer.length; cy /= outer.length;
    return asphaltClearance(cx, cy) >= marginM;
  };

  const isBoxClear = (cx, cy, ang, lenM, depM, marginM, overlapsBuilding = null) => {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const nx = -sa, ny = ca;
    for (let iu = -2; iu <= 2; iu++) {
      const u = (iu / 2) * (lenM * 0.5 + 0.8);
      for (let iv = -1; iv <= 1; iv++) {
        const v = iv * (depM * 0.5 + 0.8);
        const mx = cx + ca * u + nx * v;
        const my = cy + sa * u + ny * v;
        if (asphaltClearance(mx, my) < marginM) return false;
        if (overlapsBuilding && overlapsBuilding(mx, my, 1.5)) return false;
      }
    }
    return true;
  };

  return {
    nearestTrack,
    pitClearance,
    trackClearance,
    otherTrackClearance,
    asphaltClearance,
    approxTrackDist2,
    isPolyClear,
    isBoxClear,
  };
}

export function findFallbackGarage(G, clearance, overlapsBuilding) {
  const lenM = Math.min(G.pit.halfSpan * 1.35, Math.max(20, G.hw * 4.2));
  const depM = 8.0;
  const garD = G.pit.side * (Math.abs(G.pit.laneD) + G.pit.halfW + depM * 0.5 + 3.2);
  for (const sTry of [0, -12, 12, -24, 24]) {
    const cand = pose(G, sTry, garD);
    if (clearance.isBoxClear(cand.x, cand.y, cand.a, lenM, depM, 2.2, overlapsBuilding)) {
      return { pose: cand, lenM, depM };
    }
  }
  return null;
}

export function findFallbackGrandstand(G, clearance, overlapsBuilding) {
  const lenM = Math.max(18, G.hw * 4.2);
  const depM = 8.5;
  const sTries = [0, -18, 18, -36, 36, -54, 54, -72, 72];
  for (const extraD of [0, 3.5, 7.0]) {
    const gsD = -G.pit.side * (G.hw + depM * 0.5 + 4.5 + extraD);
    for (const sTry of sTries) {
      const sNorm = ((sTry % G.L) + G.L) % G.L;
      const si = Math.floor(sNorm / G.ds) % G.N;
      if ((G.cn[si] || 0) > 0.35) continue;
      const cand = pose(G, sTry, gsD);
      if (clearance.isBoxClear(cand.x, cand.y, cand.a, lenM, depM, 2.8, overlapsBuilding)) {
        return { pose: cand, lenM, depM };
      }
    }
  }
  return null;
}
