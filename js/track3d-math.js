// Pure 3D track math, elevation/banking profiles, and track/pit-lane clearance guards.
// No DOM or Three.js imports so headless Node tests can verify all 18 circuits directly.
import { pose } from './geometry.js';
import { inPoly } from './render-env.js';

export const TRACK_Y = 0.0;
export const TREE_BARRIER_MARGIN = 3.2;

export function pitRoadCenterD(G, sRel) {
  const { pit, hw } = G;
  const edgeD = pit.side * Math.max(0, hw - pit.halfW);
  if (sRel <= pit.entryStartS || sRel >= pit.exitEndS) return edgeD;
  if (sRel >= pit.limitStartS && sRel <= pit.limitEndS) return pit.laneD;
  if (sRel < pit.limitStartS) {
    const u = (sRel - pit.entryStartS) / (pit.limitStartS - pit.entryStartS);
    const b = u * u * u * (u * (u * 6 - 15) + 10);
    return edgeD + (pit.laneD - edgeD) * b;
  }
  const u = (sRel - pit.limitEndS) / (pit.exitEndS - pit.limitEndS);
  const b = u * u * u * (u * (u * 6 - 15) + 10);
  return pit.laneD + (edgeD - pit.laneD) * b;
}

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
        // Real Suzuka: Degner 2 -> Hairpin (earlier i) passes underneath Spoon -> 130R (later j)
        if (d2 < bestD2) { bestD2 = d2; underIdx = i; overIdx = j; }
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
  const cellKey = (ix, iy) => (((ix + 32768) & 0xffff) << 16) | ((iy + 32768) & 0xffff);
  let pitMinX = Infinity, pitMaxX = -Infinity, pitMinY = Infinity, pitMaxY = -Infinity;
  const addPt = (grid, x, y, idx) => {
    const ix = Math.floor(x / cell), iy = Math.floor(y / cell);
    const key = cellKey(ix, iy);
    let arr = grid.get(key);
    if (!arr) { arr = []; grid.set(key, arr); }
    arr.push(x, y, idx);
  };
  for (let i = 0; i < G.N; i++) addPt(trackGrid, G.cx[i], G.cy[i], i);
  let maxWall = G.hw;
  if (G.wallPos && G.wallNeg) {
    for (let i = 0; i < G.N; i++) {
      if (G.wallPos[i] > maxWall) maxWall = G.wallPos[i];
      if (G.wallNeg[i] > maxWall) maxWall = G.wallNeg[i];
    }
  }
  const addPitPt = (x, y) => {
    if (x < pitMinX) pitMinX = x; if (x > pitMaxX) pitMaxX = x;
    if (y < pitMinY) pitMinY = y; if (y > pitMaxY) pitMaxY = y;
    addPt(pitGrid, x, y, -1);
  };
  const pitStep = 1.5;
  for (let s = G.pit.entryStartS; s < G.pit.exitEndS; s += pitStep) {
    const p = pose(G, s, pitRoadCenterD(G, s));
    addPitPt(p.x, p.y);
  }
  const pEnd = pose(G, G.pit.exitEndS, pitRoadCenterD(G, G.pit.exitEndS));
  addPitPt(pEnd.x, pEnd.y);
  const pitMaxR = cell * 3 + 1;
  const halfN = G.N * 0.5;

  function queryDist2(grid, mx, my, skipIdx = -1, skipRange = 0) {
    const ix = Math.floor(mx / cell), iy = Math.floor(my / cell);
    let best2 = Infinity;
    for (let dy = -2; dy <= 2; dy++) {
      const cyKey = (iy + dy + 32768) & 0xffff;
      for (let dx = -2; dx <= 2; dx++) {
        const arr = grid.get((((ix + dx + 32768) & 0xffff) << 16) | cyKey);
        if (!arr) continue;
        for (let k = 0; k < arr.length; k += 3) {
          if (skipIdx >= 0 && skipRange > 0) {
            let di = Math.abs(arr[k + 2] - skipIdx);
            if (di > halfN) di = G.N - di;
            if (di <= skipRange) continue;
          }
          const ddx = mx - arr[k], ddy = my - arr[k + 1];
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 < best2) best2 = d2;
        }
      }
    }
    return best2;
  }

  function queryGrid(grid, mx, my) {
    const ix = Math.floor(mx / cell), iy = Math.floor(my / cell);
    let best2 = Infinity, bx = mx, by = my;
    for (let dy = -2; dy <= 2; dy++) {
      const cyKey = (iy + dy + 32768) & 0xffff;
      for (let dx = -2; dx <= 2; dx++) {
        const arr = grid.get((((ix + dx + 32768) & 0xffff) << 16) | cyKey);
        if (!arr) continue;
        for (let k = 0; k < arr.length; k += 3) {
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
    if (mx < pitMinX - pitMaxR || mx > pitMaxX + pitMaxR || my < pitMinY - pitMaxR || my > pitMaxY + pitMaxR) return t;
    const p = queryGrid(pitGrid, mx, my);
    return p.dist < t.dist ? p : t;
  };
  const pitClearance = (mx, my) => {
    if (mx < pitMinX - pitMaxR || mx > pitMaxX + pitMaxR || my < pitMinY - pitMaxR || my > pitMaxY + pitMaxR) return Infinity;
    return Math.sqrt(queryDist2(pitGrid, mx, my)) - G.pit.halfW;
  };
  const trackClearance = (mx, my) => Math.sqrt(queryDist2(trackGrid, mx, my)) - G.hw;
  const otherSkip = Math.max(6, Math.ceil(G.hw * 2.5 / G.ds));
  const otherTrackClearance = (mx, my, selfIdx) => Math.sqrt(queryDist2(trackGrid, mx, my, selfIdx, otherSkip)) - G.hw;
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

  const isPolyClear = (outer, marginM, holes) => {
    if (!outer || outer.length < 3) return false;
    // Some stadium outlines enclose the entire course. Their edges and
    // centroid clear the road but a solid roof would cover every car.
    if (inPoly(G.cx[0], G.cy[0], outer, holes)) return false;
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

  const isOutsideBarriers = (mx, my, margin = TREE_BARRIER_MARGIN) => {
    const ix = Math.floor(mx / cell), iy = Math.floor(my / cell);
    const rad = Math.max(2, Math.ceil((maxWall + margin + G.ds) / cell));
    const hasWalls = !!(G.wallPos && G.wallNeg);
    for (let dy = -rad; dy <= rad; dy++) {
      const cyKey = (iy + dy + 32768) & 0xffff;
      for (let dx = -rad; dx <= rad; dx++) {
        const arr = trackGrid.get((((ix + dx + 32768) & 0xffff) << 16) | cyKey);
        if (!arr) continue;
        for (let k = 0; k < arr.length; k += 3) {
          const i = arr[k + 2];
          const j = (i + 1) % G.N;
          const ax = G.cx[i], ay = G.cy[i], bx = G.cx[j], by = G.cy[j];
          const abx = bx - ax, aby = by - ay;
          const len2 = abx * abx + aby * aby;
          const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((mx - ax) * abx + (my - ay) * aby) / len2)) : 0;
          const ddx = mx - (ax + abx * t), ddy = my - (ay + aby * t);
          const dist = Math.hypot(ddx, ddy);
          let wallDist = G.hw;
          if (hasWalls) {
            const nx = G.nx[i] * (1 - t) + G.nx[j] * t;
            const ny = G.ny[i] * (1 - t) + G.ny[j] * t;
            wallDist = (ddx * nx + ddy * ny) >= 0
              ? G.wallPos[i] * (1 - t) + G.wallPos[j] * t
              : G.wallNeg[i] * (1 - t) + G.wallNeg[j] * t;
          }
          if (dist <= wallDist + margin) return false;
        }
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
    isOutsideBarriers,
    approxTrackDist2,
    isPolyClear,
    isBoxClear,
  };
}

export function makeTreeClearance({ clearance, envCache = [], osmBuildingsBox = null, osmExcludePolys = null }) {
  const excludePolys = osmExcludePolys ? [...osmExcludePolys] : [];
  const buildingBoxes = osmBuildingsBox ? [...osmBuildingsBox] : [];
  const serviceRoads = [];
  for (let i = 0; i < envCache.length; i++) {
    const item = envCache[i];
    const { f, kind, bbox } = item;
    if (f.outer) {
      if (!osmExcludePolys && (kind === 'water' || kind === 'gravel' || kind === 'asphalt_paddock')) {
        excludePolys.push({ bbox, outer: f.outer, holes: f.holes });
      }
      if (!osmBuildingsBox && (kind === 'building' || kind === 'grandstand')) {
        buildingBoxes.push(bbox);
      } else if (osmBuildingsBox && kind === 'grandstand') {
        buildingBoxes.push(bbox);
      }
    } else if (f.line && f.line.length >= 2 && kind === 'service_road') {
      serviceRoads.push({ bbox, line: f.line });
    }
  }

  return function isTreeClear(mx, my, opts = {}) {
    const barrierMargin = opts.barrierMargin ?? TREE_BARRIER_MARGIN;
    const pitMargin = opts.pitMargin ?? 3.5;
    const roadMargin = opts.roadMargin ?? 5.0;
    const buildingPad = opts.buildingPad ?? 3.5;
    if (!clearance.isOutsideBarriers(mx, my, barrierMargin)) return false;
    if (clearance.pitClearance(mx, my) <= pitMargin) return false;
    for (let i = 0; i < buildingBoxes.length; i++) {
      const b = buildingBoxes[i];
      if (mx >= b.minX - buildingPad && mx <= b.maxX + buildingPad && my >= b.minY - buildingPad && my <= b.maxY + buildingPad) {
        return false;
      }
    }
    for (let i = 0; i < excludePolys.length; i++) {
      const p = excludePolys[i];
      if (mx >= p.bbox.minX && mx <= p.bbox.maxX && my >= p.bbox.minY && my <= p.bbox.maxY && inPoly(mx, my, p.outer, p.holes)) {
        return false;
      }
    }
    const roadMargin2 = roadMargin * roadMargin;
    for (let i = 0; i < serviceRoads.length; i++) {
      const r = serviceRoads[i];
      if (mx < r.bbox.minX - roadMargin || mx > r.bbox.maxX + roadMargin || my < r.bbox.minY - roadMargin || my > r.bbox.maxY + roadMargin) continue;
      const line = r.line;
      for (let k = 0; k < line.length - 1; k++) {
        const ax = line[k][0], ay = line[k][1], bx = line[k + 1][0], by = line[k + 1][1];
        const abx = bx - ax, aby = by - ay, l2 = abx * abx + aby * aby;
        const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((mx - ax) * abx + (my - ay) * aby) / l2)) : 0;
        const dx = mx - (ax + abx * t), dy = my - (ay + aby * t);
        if (dx * dx + dy * dy <= roadMargin2) return false;
      }
    }
    return true;
  };
}

export function clipPolylineByClearance(line, isClearFn, maxStepM = 2.0, minRunLenM = 0) {
  if (!line || line.length < 2) return [];
  const runs = [];
  let cur = [];
  let runLen = 0;
  const flush = () => {
    if (cur.length >= 2 && runLen >= minRunLenM) runs.push(cur);
    cur = [];
    runLen = 0;
  };
  const pushPt = (x, y) => {
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const d = Math.hypot(x - prev[0], y - prev[1]);
      if (d < 1e-4) return;
      runLen += d;
    }
    cur.push([x, y]);
  };

  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i];
    const [bx, by] = line[i + 1];
    const segLen = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(segLen / maxStepM));
    const startS = i === 0 ? 0 : 1;
    for (let s = startS; s <= steps; s++) {
      const f = s / steps;
      const x = ax + (bx - ax) * f;
      const y = ay + (by - ay) * f;
      if (isClearFn(x, y)) pushPt(x, y);
      else flush();
    }
  }
  flush();
  return runs;
}

export function roundPolylineCorners(pts, maxFilletM = 6.0, segsPerCorner = 4) {
  if (!pts || pts.length < 3) return pts ? pts.map(p => [p[0], p[1]]) : [];
  const clean = [[pts[0][0], pts[0][1]]];
  for (let i = 1; i < pts.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(pts[i][0] - prev[0], pts[i][1] - prev[1]) > 1e-4) {
      clean.push([pts[i][0], pts[i][1]]);
    }
  }
  if (clean.length < 3) return clean;

  const out = [clean[0]];
  for (let i = 1; i < clean.length - 1; i++) {
    const a = clean[i - 1], b = clean[i], c = clean[i + 1];
    const v1x = b[0] - a[0], v1y = b[1] - a[1];
    const v2x = c[0] - b[0], v2y = c[1] - b[1];
    const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-4 || l2 < 1e-4) continue;
    const d1x = v1x / l1, d1y = v1y / l1;
    const d2x = v2x / l2, d2y = v2y / l2;
    const cosA = d1x * d2x + d1y * d2y;
    if (cosA > 0.995) {
      out.push(b);
      continue;
    }
    const r = Math.min(maxFilletM, 0.35 * l1, 0.35 * l2);
    const p1x = b[0] - d1x * r, p1y = b[1] - d1y * r;
    const p2x = b[0] + d2x * r, p2y = b[1] + d2y * r;
    for (let k = 0; k <= segsPerCorner; k++) {
      const t = k / segsPerCorner, u = 1 - t;
      out.push([
        u * u * p1x + 2 * u * t * b[0] + t * t * p2x,
        u * u * p1y + 2 * u * t * b[1] + t * t * p2y,
      ]);
    }
  }
  out.push(clean[clean.length - 1]);
  return out;
}

function segIntersect2D(a, b, c, d) {
  const rx = b.x - a.x, rz = b.z - a.z;
  const sx = d.x - c.x, sz = d.z - c.z;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-10) return null;
  const qpx = c.x - a.x, qpz = c.z - a.z;
  const t = (qpx * sz - qpz * sx) / denom;
  const u = (qpx * rz - qpz * rx) / denom;
  if (t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4) {
    return { t, u, x: a.x + t * rx, z: a.z + t * rz };
  }
  return null;
}

// Trim local bowtie self-intersections and 180-degree spikes from offset polylines (walls, kerbs, road edges).
export function unfoldOffsetPolyline(pts, ys = null, closed = false, maxWindow = 64) {
  if (!pts || pts.length < 3) return { pts: pts ? [...pts] : [], ys: ys ? [...ys] : null };
  let p = pts.map(q => (q.m !== undefined ? { x: q.x, z: q.z, m: q.m } : { x: q.x, z: q.z }));
  let y = ys ? [...ys] : null;

  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    let i = 0;
    while (i < (closed ? p.length : p.length - 1)) {
      const n = p.length;
      if (n < (closed ? 4 : 3)) break;
      const segCount = closed ? n : n - 1;
      const iNext = (i + 1) % n;
      const win = Math.min(maxWindow, segCount - 2);
      let trimmed = false;
      for (let gap = 2; gap <= win; gap++) {
        const j = closed ? (i + gap) % n : i + gap;
        if (!closed && j >= segCount) break;
        const jNext = (j + 1) % n;
        if (jNext === i) continue;
        const hit = segIntersect2D(p[i], p[iNext], p[j], p[jNext]);
        if (!hit) continue;
        const yHit = y ? y[i] + (y[iNext] - y[i]) * hit.t : 0;
        const mHit = (p[i].m !== undefined && p[iNext].m !== undefined) ? p[i].m + (p[iNext].m - p[i].m) * hit.t : undefined;
        const hitPt = mHit !== undefined ? { x: hit.x, z: hit.z, m: mHit } : { x: hit.x, z: hit.z };
        const np = [], ny = y ? [] : null;
        if (!closed || i < j) {
          for (let k = 0; k <= i; k++) { np.push(p[k]); if (ny) ny.push(y[k]); }
          np.push(hitPt); if (ny) ny.push(yHit);
          for (let k = j + 1; k < n; k++) { np.push(p[k]); if (ny) ny.push(y[k]); }
        } else {
          // Wrap-around loop [i+1 .. n-1, 0 .. j] trimmed; keep [jNext .. i] + hit
          for (let k = jNext; k <= i; k++) { np.push(p[k]); if (ny) ny.push(y[k]); }
          np.push(hitPt); if (ny) ny.push(yHit);
        }
        p = np; y = ny;
        changed = true; trimmed = true;
        break;
      }
      if (!trimmed) i++;
    }
    // Remove degenerate duplicates and acute hairpin fold-back spikes
    const cleanedP = [], cleanedY = y ? [] : null;
    for (let k = 0; k < p.length; k++) {
      if (cleanedP.length) {
        const prev = cleanedP[cleanedP.length - 1];
        if (Math.hypot(p[k].x - prev.x, p[k].z - prev.z) < 1e-4) continue;
      }
      cleanedP.push(p[k]);
      if (cleanedY) cleanedY.push(y[k]);
    }
    if (closed && cleanedP.length > 2) {
      const first = cleanedP[0], last = cleanedP[cleanedP.length - 1];
      if (Math.hypot(first.x - last.x, first.z - last.z) < 1e-4) {
        cleanedP.pop();
        if (cleanedY) cleanedY.pop();
      }
    }
    p = cleanedP; y = cleanedY;
    const n2 = p.length;
    if (n2 >= 4) {
      const keep = new Uint8Array(n2).fill(1);
      let spikeRemoved = false;
      for (let k = 0; k < n2; k++) {
        if (!closed && (k === 0 || k === n2 - 1)) continue;
        const a = p[(k - 1 + n2) % n2], b = p[k], c = p[(k + 1) % n2];
        const v1x = b.x - a.x, v1z = b.z - a.z, l1 = Math.hypot(v1x, v1z);
        const v2x = c.x - b.x, v2z = c.z - b.z, l2 = Math.hypot(v2x, v2z);
        if (l1 < 1e-5 || l2 < 1e-5) { keep[k] = 0; spikeRemoved = true; continue; }
        const cosA = (v1x * v2x + v1z * v2z) / (l1 * l2);
        if (Math.min(l1, l2) < 1.0 && cosA < -0.85) { keep[k] = 0; spikeRemoved = true; }
      }
      if (spikeRemoved) {
        const np = [], ny = y ? [] : null;
        for (let k = 0; k < n2; k++) if (keep[k]) { np.push(p[k]); if (ny) ny.push(y[k]); }
        p = np; y = ny;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { pts: p, ys: y };
}

// Smooth sharp V-tips and acute corners along an unfolded polyline with a compact 3-point quadratic Bezier fillet.
export function smoothAcuteCorners(pts, ys = null, closed = false, maxFillet = 1.4) {
  if (!pts || pts.length < 3) return { pts: pts ? [...pts] : [], ys: ys ? [...ys] : null };
  const n = pts.length;
  const outPts = [];
  const outYs = ys ? [] : null;
  const pushPt = (pt, yVal) => {
    outPts.push(pt);
    if (outYs) outYs.push(yVal);
  };
  const makePt = (x, z, m) => (m !== undefined ? { x, z, m } : { x, z });

  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      pushPt(pts[i], ys ? ys[i] : 0);
      continue;
    }
    const a = pts[(i - 1 + n) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const v1x = b.x - a.x, v1z = b.z - a.z, l1 = Math.hypot(v1x, v1z);
    const v2x = c.x - b.x, v2z = c.z - b.z, l2 = Math.hypot(v2x, v2z);
    if (l1 < 1e-4 || l2 < 1e-4) {
      pushPt(b, ys ? ys[i] : 0);
      continue;
    }
    const d1x = v1x / l1, d1z = v1z / l1;
    const d2x = v2x / l2, d2z = v2z / l2;
    const cosA = d1x * d2x + d1z * d2z;
    if (cosA >= 0.25) {
      pushPt(b, ys ? ys[i] : 0);
      continue;
    }
    const r = Math.min(maxFillet, 0.35 * l1, 0.35 * l2);
    const p1x = b.x - d1x * r, p1z = b.z - d1z * r;
    const p2x = b.x + d2x * r, p2z = b.z + d2z * r;
    const f1 = r / l1, f2 = r / l2;
    const yA = ys ? ys[(i - 1 + n) % n] : 0;
    const yB = ys ? ys[i] : 0;
    const yC = ys ? ys[(i + 1) % n] : 0;
    const y1 = yB + (yA - yB) * f1;
    const y2 = yB + (yC - yB) * f2;
    const hasM = b.m !== undefined;
    const mA = hasM ? (pts[(i - 1 + n) % n].m ?? b.m) : undefined;
    const mC = hasM ? (pts[(i + 1) % n].m ?? b.m) : undefined;
    const m1 = hasM ? b.m + (mA - b.m) * f1 : undefined;
    const m2 = hasM ? b.m + (mC - b.m) * f2 : undefined;

    for (let k = 0; k <= 2; k++) {
      const t = k * 0.5, u = 1 - t;
      const x = u * u * p1x + 2 * u * t * b.x + t * t * p2x;
      const z = u * u * p1z + 2 * u * t * b.z + t * t * p2z;
      const yVal = u * u * y1 + 2 * u * t * yB + t * t * y2;
      const mVal = hasM ? (u * u * m1 + 2 * u * t * b.m + t * t * m2) : undefined;
      pushPt(makePt(x, z, mVal), yVal);
    }
  }
  return { pts: outPts, ys: outYs };
}

export function buildVisualTrackSamples(G, targetDs = 2.0) {
  const N = G.N;
  const sub = Math.max(1, Math.min(4, Math.ceil(G.ds / targetDs)));
  const vN = N * sub;
  const vDs = G.ds / sub;
  const cx = new Float64Array(vN);
  const cy = new Float64Array(vN);
  const nx = new Float64Array(vN);
  const ny = new Float64Array(vN);
  const s = new Float64Array(vN);
  const line = new Float64Array(vN);
  const cn = new Float64Array(vN);
  const wallPos = new Float64Array(vN);
  const wallNeg = new Float64Array(vN);

  for (let i = 0; i < N; i++) {
    const i0 = (i - 1 + N) % N;
    const i1 = i;
    const i2 = (i + 1) % N;
    const i3 = (i + 2) % N;
    const p0x = G.cx[i0], p0y = G.cy[i0];
    const p1x = G.cx[i1], p1y = G.cy[i1];
    const p2x = G.cx[i2], p2y = G.cy[i2];
    const p3x = G.cx[i3], p3y = G.cy[i3];

    for (let k = 0; k < sub; k++) {
      const vi = i * sub + k;
      const t = k / sub;
      const t2 = t * t, t3 = t2 * t;
      cx[vi] = 0.5 * ((2 * p1x) + (-p0x + p2x) * t + (2 * p0x - 5 * p1x + 4 * p2x - p3x) * t2 + (-p0x + 3 * p1x - 3 * p2x + p3x) * t3);
      cy[vi] = 0.5 * ((2 * p1y) + (-p0y + p2y) * t + (2 * p0y - 5 * p1y + 4 * p2y - p3y) * t2 + (-p0y + 3 * p1y - 3 * p2y + p3y) * t3);

      const dx = 0.5 * ((-p0x + p2x) + 2 * (2 * p0x - 5 * p1x + 4 * p2x - p3x) * t + 3 * (-p0x + 3 * p1x - 3 * p2x + p3x) * t2);
      const dy = 0.5 * ((-p0y + p2y) + 2 * (2 * p0y - 5 * p1y + 4 * p2y - p3y) * t + 3 * (-p0y + 3 * p1y - 3 * p2y + p3y) * t2);
      const dl = Math.hypot(dx, dy) || 1;
      nx[vi] = -dy / dl;
      ny[vi] = dx / dl;

      s[vi] = (i + t) * G.ds;
      line[vi] = (G.line[i1] || 0) * (1 - t) + (G.line[i2] || 0) * t;
      cn[vi] = (G.cn[i1] || 0) * (1 - t) + (G.cn[i2] || 0) * t;
      wallPos[vi] = G.wallPos[i1] * (1 - t) + G.wallPos[i2] * t;
      wallNeg[vi] = G.wallNeg[i1] * (1 - t) + G.wallNeg[i2] * t;
    }
  }

  // Locally relax visual normals only at tight-chicane folds where inside road edge reverses direction
  for (let pass = 0; pass < 8; pass++) {
    const fold = new Uint8Array(vN);
    let anyFold = false;
    for (let i = 0; i < vN; i++) {
      const j = (i + 1) % vN;
      const tx = cx[j] - cx[i], ty = cy[j] - cy[i];
      for (const side of [-1, 1]) {
        const ex = (cx[j] + nx[j] * side * G.hw) - (cx[i] + nx[i] * side * G.hw);
        const ey = (cy[j] + ny[j] * side * G.hw) - (cy[i] + ny[i] * side * G.hw);
        if (tx * ex + ty * ey <= 0) {
          for (let r = -3; r <= 3; r++) fold[(i + r + vN) % vN] = 1;
          anyFold = true;
        }
      }
    }
    if (!anyFold) break;
    const nx2 = new Float64Array(nx), ny2 = new Float64Array(ny);
    for (let i = 0; i < vN; i++) {
      if (!fold[i]) continue;
      let sx = 0, sy = 0;
      for (let r = -2; r <= 2; r++) {
        const k = (i + r + vN) % vN;
        const w = 3 - Math.abs(r);
        sx += nx[k] * w; sy += ny[k] * w;
      }
      const sl = Math.hypot(sx, sy) || 1;
      nx2[i] = sx / sl; ny2[i] = sy / sl;
    }
    nx.set(nx2); ny.set(ny2);
  }

  return { N: vN, ds: vDs, sub, cx, cy, nx, ny, s, line, cn, wallPos, wallNeg };
}

const ISO_DEFAULT_YAW_DEG = 28;
export const ISO_DEFAULT_YAW = (ISO_DEFAULT_YAW_DEG * Math.PI) / 180;
const ISO_DEFAULT_PITCH_DEG = 52;
const ISO_MIN_PITCH_DEG = 7;
const ISO_MAX_PITCH_DEG = 80;
export const ISO_DEFAULT_PITCH = (ISO_DEFAULT_PITCH_DEG * Math.PI) / 180;
export const ISO_MIN_PITCH = (ISO_MIN_PITCH_DEG * Math.PI) / 180;
export const ISO_MAX_PITCH = (ISO_MAX_PITCH_DEG * Math.PI) / 180;

export function shortestAngleDelta(from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

export function clampIsoPitch(rad) {
  if (!Number.isFinite(rad)) return ISO_DEFAULT_PITCH;
  return Math.max(ISO_MIN_PITCH, Math.min(ISO_MAX_PITCH, rad));
}

export function computeIsoCamOffset(azimuth, pitch, dist, out = { x: 0, y: 0, z: 0 }) {
  const p = clampIsoPitch(pitch);
  const cosP = Math.cos(p), sinP = Math.sin(p);
  out.x = Math.sin(azimuth) * cosP * dist;
  out.y = sinP * dist;
  out.z = Math.cos(azimuth) * cosP * dist;
  return out;
}

export function screenToGroundIso(dxPx, dyPx, worldPerPx, azimuth, pitch) {
  const cosA = Math.cos(azimuth), sinA = Math.sin(azimuth);
  const sinE = Math.max(0.15, Math.sin(clampIsoPitch(pitch)));
  const rx = cosA, rz = -sinA;
  const fx = -sinA / sinE, fz = -cosA / sinE;
  return {
    wx: (dxPx * rx - dyPx * fx) * worldPerPx,
    wz: (dxPx * rz - dyPx * fz) * worldPerPx,
  };
}

const SHADOW_TIERS = [10, 18, 36, 72, 136, 240];

export function computeShadowFrustum(targetX, targetZ, halfW, halfH, sunDir, elevation, prevExtent = 0, mapSize = 2048, targetY = 0) {
  const needed = Math.hypot(halfW, halfH / Math.max(0.2, Math.sin(elevation))) * 1.25;
  let extent = SHADOW_TIERS[SHADOW_TIERS.length - 1];
  if (prevExtent > 0 && needed <= prevExtent * 0.96 && needed >= prevExtent * 0.42) {
    extent = prevExtent;
  } else {
    for (let i = 0; i < SHADOW_TIERS.length; i++) {
      if (SHADOW_TIERS[i] >= needed) { extent = SHADOW_TIERS[i]; break; }
    }
  }
  const texelSize = (extent * 2) / mapSize;

  // Normalize sunDir defensively so light-space projection never drifts in Y at large coordinates
  const dLen = Math.hypot(sunDir.x, sunDir.y, sunDir.z) || 1;
  const dx = sunDir.x / dLen, dy = sunDir.y / dLen, dz = sunDir.z / dLen;

  // Orthonormal basis around sunDir
  const rLen = Math.hypot(dx, dz) || 1;
  const rxAxis = -dz / rLen, rzAxis = dx / rLen;
  // sunUp = sunDir x sunRight
  const ux = dy * rzAxis;
  const uy = dz * rxAxis - dx * rzAxis;
  const uz = -dy * rxAxis;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  const uxAxis = ux / uLen, uyAxis = uy / uLen, uzAxis = uz / uLen;

  const rx = Math.round((targetX * rxAxis + targetZ * rzAxis) / texelSize) * texelSize;
  const ry = Math.round((targetX * uxAxis + targetY * uyAxis + targetZ * uzAxis) / texelSize) * texelSize;
  const rz = targetX * dx + targetY * dy + targetZ * dz;

  const snapX = rxAxis * rx + uxAxis * ry + dx * rz;
  const snapY = uyAxis * ry + dy * rz;
  const snapZ = rzAxis * rx + uzAxis * ry + dz * rz;

  // Size depth range to cover the full ground plane across [-extent, +extent] plus car/building elevation
  const groundDepthHalf = extent * (rLen / Math.max(0.25, Math.abs(dy))) + 24;
  const sunDist = Math.max(85, groundDepthHalf + 24);
  const near = Math.max(4, sunDist - groundDepthHalf);
  const far = sunDist + groundDepthHalf;

  const normalBias = Math.min(0.015, Math.max(0.0025, texelSize * 0.22));
  const bias = -0.00018;
  const radius = Math.max(1.1, Math.min(2.2, 0.032 / Math.max(0.012, texelSize)));

  return { extent, texelSize, snapX, snapY, snapZ, sunDist, near, far, normalBias, bias, radius };
}

export function findFallbackGarage(G, clearance, overlapsBuilding) {
  const stallSpan = Math.min(G.pit.halfSpan * 1.92, (G.pit.stalls[9] - G.pit.stalls[0]) + Math.max(8, G.hw * 1.2));
  for (const alignedDep of [7.5, 5.2, 4.2]) {
    const alignedGarD = G.pit.side * (Math.abs(G.pit.laneD) + G.pit.halfW + alignedDep * 0.5 + 3.2);
    const candAligned = pose(G, 0, alignedGarD);
    if (clearance.isBoxClear(candAligned.x, candAligned.y, candAligned.a, stallSpan, alignedDep, 2.2, overlapsBuilding)) {
      return { pose: candAligned, lenM: stallSpan, depM: alignedDep, aligned: true };
    }
  }

  const lenM = Math.min(G.pit.halfSpan * 1.35, Math.max(20, G.hw * 4.2));
  const depM = 8.0;
  const garD = G.pit.side * (Math.abs(G.pit.laneD) + G.pit.halfW + depM * 0.5 + 3.2);
  for (const sTry of [0, -12, 12, -24, 24]) {
    const cand = pose(G, sTry, garD);
    if (clearance.isBoxClear(cand.x, cand.y, cand.a, lenM, depM, 2.2, overlapsBuilding)) {
      return { pose: cand, lenM, depM, aligned: false };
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

export function evalWheelFx(fz, mass, locked, spinning, slipP, prevSlipT, dt, out = null) {
  const r = out || { slipT: 0, mark: false, smokeRate: 0, smokeScale: 0, smokeAlpha: 0, color: 0xebedf0 };
  const fzNom = mass * 9.81 * 0.25;
  const pSmokeThresh = mass * 12.0;
  const pMarkThresh = mass * 18.0;
  if (fz < fzNom * 0.18) {
    r.slipT = Math.max(0, prevSlipT - dt * 4.0);
    r.mark = false; r.smokeRate = 0; r.smokeScale = 0; r.smokeAlpha = 0; r.color = 0xebedf0;
    return r;
  }
  const slipT = slipP > pSmokeThresh ? Math.min(1, prevSlipT + dt) : Math.max(0, prevSlipT - dt * 4.0);
  r.slipT = slipT;
  if (locked) {
    r.mark = true; r.smokeRate = 28 * Math.min(1.4, fz / fzNom); r.smokeScale = 0.16; r.smokeAlpha = 0.5; r.color = 0xf2f4f7;
    return r;
  }
  if (spinning && slipP > pSmokeThresh * 0.7) {
    const spinInt = Math.min(1, slipP / (mass * 30));
    r.mark = slipP > pSmokeThresh; r.smokeRate = 14 + 22 * spinInt; r.smokeScale = 0.12 + 0.08 * spinInt; r.smokeAlpha = 0.45 + 0.15 * spinInt; r.color = 0xebedf0;
    return r;
  }
  if (slipP > pSmokeThresh && slipT >= 0.06) {
    const slipInt = Math.min(1, (slipP - pSmokeThresh) / (mass * 35));
    r.mark = slipP > pMarkThresh; r.smokeRate = 10 + 24 * slipInt; r.smokeScale = 0.12 + 0.08 * slipInt; r.smokeAlpha = 0.45 + 0.15 * slipInt; r.color = 0xebedf0;
    return r;
  }
  r.mark = false; r.smokeRate = 0; r.smokeScale = 0; r.smokeAlpha = 0; r.color = 0xebedf0;
  return r;
}

export function planBarrierBoards({ G, vTrack, profile, clearance, art, scale, isOval, isStreet, overlapsBuilding }) {
  if (isOval) return [];
  const VN = vTrack.N;
  const wallThick = Math.max(0.035, 0.36 * scale);
  const wallHalfThickM = 0.5 * wallThick / scale;
  const bW = Math.max(0.35, 3.6 * scale);
  const bT = Math.max(0.03, 0.14 * scale);
  const boardHalfThickM = 0.5 * bT / scale;
  const panelStepM = bW / scale;
  const gapM = 22;
  const pitPad = isStreet ? 6 : 10;

  const brakeBoards = [];
  if (isStreet && art?.brakeZones) {
    for (const bz of art.brakeZones) {
      for (const b of bz.boards || []) brakeBoards.push({ s: b.s, side: b.side });
    }
  }

  const out = [];
  for (const side of [-1, 1]) {
    const fx = new Float64Array(VN);
    const fy = new Float64Array(VN);
    const dWalls = new Float64Array(VN);
    for (let vi = 0; vi < VN; vi++) {
      const dWall = side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi];
      dWalls[vi] = dWall;
      fx[vi] = vTrack.cx[vi] + vTrack.nx[vi] * side * dWall;
      fy[vi] = vTrack.cy[vi] + vTrack.ny[vi] * side * dWall;
    }

    const cumArc = new Float64Array(VN + 1);
    for (let vi = 0; vi < VN; vi++) {
      const vj = (vi + 1) % VN;
      cumArc[vi + 1] = cumArc[vi] + Math.hypot(fx[vj] - fx[vi], fy[vj] - fy[vi]);
    }
    const totalArc = cumArc[VN];
    if (totalArc < panelStepM * 2) continue;

    const sampleWallAt = (arc) => {
      const a = ((arc % totalArc) + totalArc) % totalArc;
      let lo = 0, hi = VN - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (cumArc[mid] <= a) lo = mid;
        else hi = mid - 1;
      }
      const k = lo;
      const kNext = (k + 1) % VN;
      const segLen = cumArc[k + 1] - cumArc[k];
      const t = segLen > 1e-6 ? (a - cumArc[k]) / segLen : 0;

      const dWall = dWalls[k] + (dWalls[kNext] - dWalls[k]) * t;
      const cx = vTrack.cx[k] + (vTrack.cx[kNext] - vTrack.cx[k]) * t;
      const cy = vTrack.cy[k] + (vTrack.cy[kNext] - vTrack.cy[k]) * t;
      let nx = vTrack.nx[k] + (vTrack.nx[kNext] - vTrack.nx[k]) * t;
      let ny = vTrack.ny[k] + (vTrack.ny[kNext] - vTrack.ny[k]) * t;
      const nl = Math.hypot(nx, ny) || 1;
      nx /= nl;
      ny /= nl;
      const cn = (vTrack.cn[k] || 0) + ((vTrack.cn[kNext] || 0) - (vTrack.cn[k] || 0)) * t;
      const sNext = k === VN - 1 ? G.L : vTrack.s[kNext];
      const s = vTrack.s[k] + (sNext - vTrack.s[k]) * t;
      const sNorm = ((s % G.L) + G.L) % G.L;
      const i = Math.floor(sNorm / G.ds) % G.N;

      const dWallMid = side * (dWall + wallHalfThickM);
      const dFace = side * dWall;
      const dBoard = side * (dWall - boardHalfThickM - 0.02);
      return {
        wx: cx + nx * dWallMid,
        wy: cy + ny * dWallMid,
        fx: cx + nx * dFace,
        fy: cy + ny * dFace,
        bx: cx + nx * dBoard,
        by: cy + ny * dBoard,
        cn,
        s: sNorm,
        i,
        yBase: profile.surfaceYAt(sNorm, side * G.hw),
      };
    };

    const sampleValidPanel = (arc) => {
      const p = sampleWallAt(arc);
      const pPrev = sampleWallAt(arc - panelStepM * 0.5);
      const pNext = sampleWallAt(arc + panelStepM * 0.5);
      const tx = pNext.fx - pPrev.fx;
      const ty = pNext.fy - pPrev.fy;
      if (Math.hypot(tx, ty) < panelStepM * 0.5) return null;
      if (Math.max(p.cn, G.cn[p.i] || 0) >= 0.30) return null;
      if (profile.inPitCorridor(p.s, side, pitPad)) return null;
      if (profile.elevAt(p.s) > 0.04) return null;
      if (!isStreet && G.wallFromOsm && (G.wallFromOsm[p.i] & (side > 0 ? 1 : 2))) return null;
      if (clearance.pitClearance(p.wx, p.wy) <= 1.4 || clearance.asphaltClearance(p.wx, p.wy) <= 0.25) return null;
      if (
        clearance.asphaltClearance(p.bx, p.by) <= 0.5 ||
        clearance.otherTrackClearance(p.bx, p.by, p.i) <= 1.5 ||
        clearance.pitClearance(p.bx, p.by) <= 2.0 ||
        overlapsBuilding(p.bx, p.by, 1.5)
      ) return null;
      if (isStreet) {
        const minBrakeGap = panelStepM * 0.5 + 2.2;
        for (const bb of brakeBoards) {
          if (bb.side !== side) continue;
          let ds = Math.abs(p.s - bb.s);
          if (ds > G.L * 0.5) ds = G.L - ds;
          if (ds < minBrakeGap) return null;
        }
      }
      return {
        mx: p.bx,
        my: p.by,
        yBase: p.yBase,
        yaw: Math.atan2(tx, ty),
        side,
        s: p.s,
        i: p.i,
      };
    };

    let a = 0;
    let runIdx = 0;
    let firstRunStartA = -1;
    while (a < totalArc) {
      const maxPanels = (runIdx % 2 === 0) ? 4 : 3;
      const cand = [];
      for (let k = 0; k < maxPanels; k++) {
        const centerA = a + k * panelStepM;
        if (centerA >= totalArc) break;
        if (firstRunStartA >= 0 && centerA + panelStepM * 0.5 > firstRunStartA + totalArc - gapM) break;
        const panel = sampleValidPanel(centerA);
        if (!panel) break;
        cand.push(panel);
      }
      if (cand.length >= 2) {
        const ci = runIdx % 3;
        for (const p of cand) out.push({ ...p, ci, runIdx });
        if (firstRunStartA < 0) firstRunStartA = a;
        runIdx++;
        a += cand.length * panelStepM + gapM;
      } else {
        a += cand.length === 1 ? panelStepM : 2.0;
      }
    }
  }
  return out;
}

// Camera shake from an impact: faint when zoomed out or far away, punchy when zoomed in / following / close.
export function computeImpactShake(norm, distM, focus, involvesTarget) {
  const distAtten = 1 / (1 + (distM / 38) * (distM / 38));
  let zoomGain = 0.5;
  if (focus) {
    zoomGain = (!focus.follow && focus.zoom <= 1.25)
      ? 0.14
      : Math.min(1.35, Math.max(0.28, 0.28 + Math.log2(Math.max(1, focus.zoom)) * 0.36));
    if (focus.mode === 'ground') zoomGain *= 1.35;
  }
  if (involvesTarget) zoomGain *= 1.25;
  return Math.min(12, norm * 8.5 * distAtten * zoomGain);
}

// Frame-rate-independent exponential smoothing factor: 1 - exp(-dt / tau).
export function expAlpha(dt, tau) {
  if (!(dt > 0)) return 0;
  if (!(tau > 1e-4)) return 1;
  return 1 - Math.exp(-dt / tau);
}

// Exact critically damped spring step (zero overshoot, unconditionally stable for any dt > 0).
export function dampSpring(val, vel, target, tau, dt) {
  if (!(dt > 0)) return { v: val, dv: vel };
  if (!(tau > 1e-4)) return { v: target, dv: 0 };
  const omega = 2 / tau;
  const exp = Math.exp(-omega * dt);
  const diff = val - target;
  const temp = (vel + omega * diff) * dt;
  return {
    v: target + (diff + temp) * exp,
    dv: (vel - omega * temp) * exp,
  };
}

// Broadcast transition rule: pan smoothly to nearby targets, clean-cut across the circuit.
export function shouldCutCamera(distW, viewSpanW, worldSpanW = 160) {
  if (!Number.isFinite(distW) || distW <= 0) return false;
  const maxPan = Math.min(worldSpanW * 0.28, Math.max((viewSpanW || 24) * 2.2, 18));
  return distW > maxPan;
}
