// 3D geometry builders: BufferGeometry merging, polygon triangulation, buildings, ribbons, kerbs, and tree crowns.
import * as THREE from 'three';
import { hash2 } from './render-env.js';
import { unfoldOffsetPolyline, smoothAcuteCorners } from './track3d-math.js';

export function overlapsBuildings(boxes, mx, my, padM) {
  for (const b of boxes) {
    if (mx >= b.minX - padM && mx <= b.maxX + padM && my >= b.minY - padM && my <= b.maxY + padM) return true;
  }
  return false;
}

/* ---------- BufferGeometry merging ---------- */
const MERGE_EXTRA_ATTRS = [
  ['aAlpha', 1],
  ['aEdgeTaper', 1],
  ['aScuff', 1],
  ['aAlong', 3],
  ['aTrackSD', 2],
];

export function mergeGeos(list) {
  if (!list || !list.length) return null;
  let totalV = 0, totalI = 0;
  let hasUv = true, hasCol = true;
  const hasExtra = MERGE_EXTRA_ATTRS.map(() => true);
  for (const g of list) {
    const p = g.getAttribute('position');
    if (!p || !p.count) continue;
    totalV += p.count;
    totalI += g.index ? g.index.count : p.count;
    if (!g.getAttribute('uv')) hasUv = false;
    if (!g.getAttribute('color')) hasCol = false;
    for (let e = 0; e < MERGE_EXTRA_ATTRS.length; e++) {
      if (!g.getAttribute(MERGE_EXTRA_ATTRS[e][0])) hasExtra[e] = false;
    }
  }
  if (!totalV || !totalI) {
    for (const g of list) g.dispose();
    return null;
  }
  const pos = new Float32Array(totalV * 3);
  const norm = new Float32Array(totalV * 3);
  const uv = hasUv ? new Float32Array(totalV * 2) : null;
  const col = hasCol ? new Float32Array(totalV * 3) : null;
  const extras = MERGE_EXTRA_ATTRS.map(([, sz], e) => (hasExtra[e] ? new Float32Array(totalV * sz) : null));
  const idx = totalV > 65535 ? new Uint32Array(totalI) : new Uint16Array(totalI);

  let vOff = 0, iOff = 0;
  for (const g of list) {
    const p = g.getAttribute('position');
    if (!p || !p.count) { g.dispose(); continue; }
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const n = g.getAttribute('normal');
    pos.set(p.array, vOff * 3);
    norm.set(n.array, vOff * 3);
    if (uv) uv.set(g.getAttribute('uv').array, vOff * 2);
    if (col) col.set(g.getAttribute('color').array, vOff * 3);
    for (let e = 0; e < MERGE_EXTRA_ATTRS.length; e++) {
      if (extras[e]) extras[e].set(g.getAttribute(MERGE_EXTRA_ATTRS[e][0]).array, vOff * MERGE_EXTRA_ATTRS[e][1]);
    }
    if (g.index) {
      const src = g.index.array;
      for (let k = 0; k < src.length; k++) idx[iOff + k] = src[k] + vOff;
      iOff += src.length;
    } else {
      for (let k = 0; k < p.count; k++) idx[iOff + k] = vOff + k;
      iOff += p.count;
    }
    vOff += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  if (uv) out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  for (let e = 0; e < MERGE_EXTRA_ATTRS.length; e++) {
    if (extras[e]) out.setAttribute(MERGE_EXTRA_ATTRS[e][0], new THREE.BufferAttribute(extras[e], MERGE_EXTRA_ATTRS[e][1]));
  }
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

/* ---------- Geometry Builders (Correct +Y Upward Winding!) ---------- */
function cleanRing(ring) {
  if (!ring || ring.length < 3) return null;
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1e-4) {
      out.push(p);
    }
  }
  if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-4) {
    out.pop();
  }
  return out.length >= 3 ? out : null;
}

export function triangulatePolyGeo(outer, holes, toWorld, y, tileM = 30) {
  const cOuter = cleanRing(outer);
  if (!cOuter) return null;
  const contour = cOuter.map(([x, py]) => new THREE.Vector2(x, py));
  const holeContours = [];
  const allPts = [...cOuter];
  if (holes && holes.length) {
    for (const h of holes) {
      const ch = cleanRing(h);
      if (ch) {
        holeContours.push(ch.map(([x, py]) => new THREE.Vector2(x, py)));
        for (const p of ch) allPts.push(p);
      }
    }
  }
  let faces;
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, holeContours);
  } catch {
    return null;
  }
  if (!faces || !faces.length) return null;

  const n = allPts.length;
  const pos = new Float32Array(n * 3);
  const norm = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const [mx, my] = allPts[i];
    const w = toWorld(mx, my);
    pos[i * 3] = w.x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = w.z;
    norm[i * 3 + 1] = 1;
    uv[i * 2] = mx / tileM;
    uv[i * 2 + 1] = my / tileM;
  }
  const idx = new Uint32Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    // Reverse ShapeUtils CCW (x,y) -> (+Y) facing in (x,0,z)
    idx[i * 3] = faces[i][0];
    idx[i * 3 + 1] = faces[i][2];
    idx[i * 3 + 2] = faces[i][1];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

export function extrudeBuildingGeos(outer, holes, toWorld, y0, height, wallCol, roofCol, scale, roofAxis = null, roofTileM = 18) {
  const cOuter = cleanRing(outer);
  if (!cOuter) return null;
  const contour = cOuter.map(([x, py]) => new THREE.Vector2(x, py));
  // Ensure consistent signed area for outward wall normals & find longest wall for aligned roof UVs
  let area2 = 0, bestLen = -1, rux = 1, ruy = 0;
  for (let i = 0; i < cOuter.length; i++) {
    const a = cOuter[i], b = cOuter[(i + 1) % cOuter.length];
    area2 += a[0] * b[1] - b[0] * a[1];
    const dl = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (dl > bestLen && dl > 1e-6) { bestLen = dl; rux = (b[0] - a[0]) / dl; ruy = (b[1] - a[1]) / dl; }
  }
  if (roofAxis) { rux = roofAxis.ux; ruy = roofAxis.uy; }
  const rvx = -ruy, rvy = rux;
  const wallRing = area2 < 0 ? [...cOuter].reverse() : cOuter;
  const holeContours = [];
  const allPts = [...cOuter];
  if (holes && holes.length) {
    for (const h of holes) {
      const ch = cleanRing(h);
      if (ch) {
        holeContours.push(ch.map(([x, py]) => new THREE.Vector2(x, py)));
        for (const p of ch) allPts.push(p);
      }
    }
  }
  let faces;
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, holeContours);
  } catch {
    return null;
  }
  if (!faces || !faces.length) return null;

  // Roof geometry with wall-aligned UVs so tiles, seams, and grandstand rows run cleanly along the building
  const rn = allPts.length;
  const rPos = new Float32Array(rn * 3);
  const rNorm = new Float32Array(rn * 3);
  const rUv = new Float32Array(rn * 2);
  const rCol = new Float32Array(rn * 3);
  const yTop = y0 + height;
  for (let i = 0; i < rn; i++) {
    const px = allPts[i][0], py = allPts[i][1];
    const w = toWorld(px, py);
    rPos[i * 3] = w.x; rPos[i * 3 + 1] = yTop; rPos[i * 3 + 2] = w.z;
    rNorm[i * 3 + 1] = 1;
    rUv[i * 2] = (px * rux + py * ruy) / roofTileM;
    rUv[i * 2 + 1] = (px * rvx + py * rvy) / roofTileM;
    rCol[i * 3] = roofCol.r; rCol[i * 3 + 1] = roofCol.g; rCol[i * 3 + 2] = roofCol.b;
  }
  const rIdx = new Uint32Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    rIdx[i * 3] = faces[i][0];
    rIdx[i * 3 + 1] = faces[i][2];
    rIdx[i * 3 + 2] = faces[i][1];
  }
  const roofGeo = new THREE.BufferGeometry();
  roofGeo.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
  roofGeo.setAttribute('normal', new THREE.BufferAttribute(rNorm, 3));
  roofGeo.setAttribute('uv', new THREE.BufferAttribute(rUv, 2));
  roofGeo.setAttribute('color', new THREE.BufferAttribute(rCol, 3));
  roofGeo.setIndex(new THREE.BufferAttribute(rIdx, 1));

  // Wall quads with subtle bottom-to-top AO shading & architectural window UVs
  const m = wallRing.length;
  const wPos = new Float32Array(m * 4 * 3);
  const wNorm = new Float32Array(m * 4 * 3);
  const wUv = new Float32Array(m * 4 * 2);
  const wCol = new Float32Array(m * 4 * 3);
  const wIdx = new Uint32Array(m * 6);
  const hMeters = height / Math.max(1e-5, scale);
  const vTile = Math.max(0.5, hMeters / 12);

  for (let i = 0; i < m; i++) {
    const a = wallRing[i], b = wallRing[(i + 1) % m];
    const wa = toWorld(a[0], a[1]), wb = toWorld(b[0], b[1]);
    const dx = wb.x - wa.x, dz = wb.z - wa.z;
    const segLen = Math.hypot(dx, dz) || 1e-5;
    // For CCW in (x,z) with +z down, outward normal is (dz, -dx)
    const nx = dz / segLen, nz = -dx / segLen;
    const uTile = Math.max(0.5, Math.hypot(b[0] - a[0], b[1] - a[1]) / 14);
    const base = i * 4;
    const pts4 = [
      [wa.x, y0, wa.z, 0, 0, 0.74],
      [wb.x, y0, wb.z, uTile, 0, 0.74],
      [wb.x, yTop, wb.z, uTile, vTile, 1.0],
      [wa.x, yTop, wa.z, 0, vTile, 1.0],
    ];
    for (let k = 0; k < 4; k++) {
      const vi = base + k;
      wPos[vi * 3] = pts4[k][0]; wPos[vi * 3 + 1] = pts4[k][1]; wPos[vi * 3 + 2] = pts4[k][2];
      wNorm[vi * 3] = nx; wNorm[vi * 3 + 1] = 0; wNorm[vi * 3 + 2] = nz;
      wUv[vi * 2] = pts4[k][3]; wUv[vi * 2 + 1] = pts4[k][4];
      const ao = pts4[k][5];
      wCol[vi * 3] = wallCol.r * ao; wCol[vi * 3 + 1] = wallCol.g * ao; wCol[vi * 3 + 2] = wallCol.b * ao;
    }
    wIdx[i * 6] = base; wIdx[i * 6 + 1] = base + 2; wIdx[i * 6 + 2] = base + 1;
    wIdx[i * 6 + 3] = base; wIdx[i * 6 + 4] = base + 3; wIdx[i * 6 + 5] = base + 2;
  }
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.BufferAttribute(wPos, 3));
  wallGeo.setAttribute('normal', new THREE.BufferAttribute(wNorm, 3));
  wallGeo.setAttribute('uv', new THREE.BufferAttribute(wUv, 2));
  wallGeo.setAttribute('color', new THREE.BufferAttribute(wCol, 3));
  wallGeo.setIndex(new THREE.BufferAttribute(wIdx, 1));

  return { wallGeo, roofGeo };
}

// Flat ribbon with upward (+Y) normals and isotropic world-space UVs (tileWorld = world units per 1 UV repeat)
export function buildFlatRibbonGeo(leftPts, rightPts, yLeftFn, yRightFn, closed = false, tileWorld = 1) {
  const n = leftPts.length;
  if (n < 2) return null;
  const pos = new Float32Array(n * 2 * 3);
  const uv = new Float32Array(n * 2 * 2);
  const invTile = 1 / Math.max(1e-4, tileWorld);
  let dist = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const mx0 = (leftPts[i - 1].x + rightPts[i - 1].x) * 0.5;
      const mz0 = (leftPts[i - 1].z + rightPts[i - 1].z) * 0.5;
      const mx1 = (leftPts[i].x + rightPts[i].x) * 0.5;
      const mz1 = (leftPts[i].z + rightPts[i].z) * 0.5;
      dist += Math.hypot(mx1 - mx0, mz1 - mz0);
    }
    const yl = yLeftFn(i), yr = yRightFn ? yRightFn(i) : yl;
    const wSeg = Math.hypot(rightPts[i].x - leftPts[i].x, rightPts[i].z - leftPts[i].z);
    pos[i * 6] = leftPts[i].x; pos[i * 6 + 1] = yl; pos[i * 6 + 2] = leftPts[i].z;
    pos[i * 6 + 3] = rightPts[i].x; pos[i * 6 + 4] = yr; pos[i * 6 + 5] = rightPts[i].z;
    uv[i * 4] = dist * invTile; uv[i * 4 + 1] = 0;
    uv[i * 4 + 2] = dist * invTile; uv[i * 4 + 3] = wSeg * invTile;
  }
  const segs = closed ? n : n - 1;
  const idx = new Uint32Array(segs * 6);
  for (let i = 0; i < segs; i++) {
    const a = i * 2, b = i * 2 + 1;
    const c = ((i + 1) % n) * 2, d = ((i + 1) % n) * 2 + 1;
    // Upward (+Y) winding: (a, b, c) and (b, d, c)
    idx[i * 6] = a; idx[i * 6 + 1] = b; idx[i * 6 + 2] = c;
    idx[i * 6 + 3] = b; idx[i * 6 + 4] = d; idx[i * 6 + 5] = c;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  return geo;
}

// Transition skirt ribbon with per-vertex aAlpha (1.0 inner border, 0.0 outer edge) and +Y upward winding.
export function buildSkirtRibbonGeo(leftPts, rightPts, yLeftFn, yRightFn, leftAlpha = 1, rightAlpha = 0, closed = false, tileWorld = 1) {
  const geo = buildFlatRibbonGeo(leftPts, rightPts, yLeftFn, yRightFn, closed, tileWorld);
  if (!geo) return null;
  const n = leftPts.length;
  const alpha = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    alpha[i * 2] = leftAlpha;
    alpha[i * 2 + 1] = rightAlpha;
  }
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
  return geo;
}

export const VERGE_ACTIVE_STEPS = 16;
export const VERGE_COL_COUNT = 3 + VERGE_ACTIVE_STEPS + 3; // 22 columns: 3 border + 16 fine (~0.51m) active + 3 outer transition

// Computes lateral offsets and aEdgeTaper values for a subdivided deformable verge corridor.
// Keeps ~0.45-0.60m spacing across the first ~9m outside d0, stepping coarser out to dOut,
// with aEdgeTaper=0 at both inner (tarmac/kerb) and outer (ground plane) boundaries.
export function computeVergeColumns(dBorder, skW, dOut) {
  const d0 = dBorder + 0.08;
  const safeOut = Math.max(d0 + 0.45, dOut);
  const d1 = Math.min(safeOut - 0.35, Math.max(d0 + 0.05, dBorder + skW - 0.14));
  const d2 = Math.min(safeOut - 0.25, Math.max(d1 + 0.05, dBorder + skW + 0.40));
  const avail = Math.max(0.10, safeOut - d2);
  const dActive = avail < 0.60
    ? d2 + avail * 0.72
    : Math.min(safeOut - 0.15, Math.max(d2 + 0.10, d0 + 9.0));

  const ds = new Array(VERGE_COL_COUNT);
  const tapers = new Array(VERGE_COL_COUNT);
  ds[0] = d0; tapers[0] = 0.0;
  ds[1] = d1; tapers[1] = 0.30;
  ds[2] = d2; tapers[2] = 0.88;

  const activeSpan = dActive - d2;
  for (let k = 1; k <= VERGE_ACTIVE_STEPS; k++) {
    ds[2 + k] = d2 + (activeSpan * k) / VERGE_ACTIVE_STEPS;
    tapers[2 + k] = 1.0;
  }

  const outerSpan = Math.max(0.06, safeOut - dActive);
  const baseOuter = 3 + VERGE_ACTIVE_STEPS;
  ds[baseOuter] = dActive + outerSpan * 0.35; tapers[baseOuter] = 1.0;
  ds[baseOuter + 1] = dActive + outerSpan * 0.70; tapers[baseOuter + 1] = 0.50;
  ds[baseOuter + 2] = safeOut; tapers[baseOuter + 2] = 0.0;

  return { ds, tapers, dInner: d0, dMid: ds[baseOuter], dOuter: safeOut };
}

// Multi-column trackside grass verge strip with per-vertex aEdgeTaper and track-space aTrackSD (u=s/L, v=(d+dMax)/(2*dMax)).
export function buildGrassVergeGeo(rows, closed = false, tileWorld = 10) {
  const n = rows ? rows.length : 0;
  if (n < 2) return null;
  const nCols = rows[0].pts.length;
  if (nCols < 2) return null;
  const invTile = 1 / Math.max(1e-4, tileWorld);
  // Duplicate seam row with u=1.0 when closed so track-space U interpolates cleanly across the start/finish wrap.
  const vRows = closed ? n + 1 : n;
  const pos = new Float32Array(vRows * nCols * 3);
  const uv = new Float32Array(vRows * nCols * 2);
  const taper = new Float32Array(vRows * nCols);
  const trackSD = new Float32Array(vRows * nCols * 2);
  for (let i = 0; i < vRows; i++) {
    const isSeam = closed && i === n;
    const row = rows[isSeam ? 0 : i];
    for (let c = 0; c < nCols; c++) {
      const vi = i * nCols + c;
      const pt = row.pts[c];
      pos[vi * 3] = pt.x;
      pos[vi * 3 + 1] = row.ys[c];
      pos[vi * 3 + 2] = pt.z;
      uv[vi * 2] = pt.x * invTile;
      uv[vi * 2 + 1] = pt.z * invTile;
      taper[vi] = row.taper[c];
      const sd = row.sd ? row.sd[c] : null;
      if (sd) {
        trackSD[vi * 2] = isSeam ? 1.0 : (Array.isArray(sd) ? sd[0] : sd.u);
        trackSD[vi * 2 + 1] = Array.isArray(sd) ? sd[1] : sd.v;
      } else {
        trackSD[vi * 2] = -1.0;
        trackSD[vi * 2 + 1] = -1.0;
      }
    }
  }
  const segs = closed ? n : n - 1;
  const idx = new Uint32Array(segs * (nCols - 1) * 6);
  for (let i = 0; i < segs; i++) {
    const j = i + 1;
    for (let c = 0; c < nCols - 1; c++) {
      const a = i * nCols + c, b = a + 1, c2 = j * nCols + c, d = c2 + 1;
      const base = (i * (nCols - 1) + c) * 6;
      idx[base] = a; idx[base + 1] = b; idx[base + 2] = c2;
      idx[base + 3] = b; idx[base + 4] = d; idx[base + 5] = c2;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aEdgeTaper', new THREE.BufferAttribute(taper, 1));
  geo.setAttribute('aTrackSD', new THREE.BufferAttribute(trackSD, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  return geo;
}

function computeMiterFrames(pts) {
  if (!pts || pts.length < 2) return null;
  const clean = [pts[0]];
  const cleanIdx = [0];
  for (let i = 1; i < pts.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(pts[i].x - prev.x, pts[i].z - prev.z) > 1e-4) {
      clean.push(pts[i]);
      cleanIdx.push(i);
    }
  }
  const n = clean.length;
  if (n < 2) return null;

  const segT = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = clean[i + 1].x - clean[i].x, dz = clean[i + 1].z - clean[i].z;
    const dl = Math.hypot(dx, dz) || 1;
    segT[i] = { x: dx / dl, z: dz / dl };
  }

  const frames = new Array(n);
  for (let i = 0; i < n; i++) {
    let nx, nz, miter = 1;
    if (i === 0) {
      nx = -segT[0].z; nz = segT[0].x;
    } else if (i === n - 1) {
      nx = -segT[n - 2].z; nz = segT[n - 2].x;
    } else {
      const t0 = segT[i - 1], t1 = segT[i];
      const n0x = -t0.z, n0z = t0.x;
      const n1x = -t1.z, n1z = t1.x;
      const bx = n0x + n1x, bz = n0z + n1z;
      const bl = Math.hypot(bx, bz);
      if (bl < 1e-4) {
        nx = n0x; nz = n0z;
      } else {
        nx = bx / bl; nz = bz / bl;
        const dot = Math.max(0.55, nx * n0x + nz * n0z);
        miter = Math.min(1.6, 1 / dot);
      }
    }
    frames[i] = { nx, nz, miter };
  }
  return { clean, cleanIdx, segT, frames, n };
}

// Clamped-miter flat ribbon with optional semicircular end-caps for smooth road junctions
export function buildMiterRibbonGeo(pts, halfW, yFn, tileWorld = 1, roundCaps = false) {
  const mf = computeMiterFrames(pts);
  if (!mf) return null;
  const { clean, segT, frames, n } = mf;

  const lPts = new Array(n), rPts = new Array(n);
  for (let i = 0; i < n; i++) {
    const { nx, nz, miter } = frames[i];
    const off = halfW * miter;
    lPts[i] = { x: clean[i].x - nx * off, z: clean[i].z - nz * off };
    rPts[i] = { x: clean[i].x + nx * off, z: clean[i].z + nz * off };
  }

  const ribbon = buildFlatRibbonGeo(lPts, rPts, yFn, yFn, false, tileWorld);
  if (!roundCaps || !ribbon) return ribbon;

  const invTile = 1 / Math.max(1e-4, tileWorld);
  const capSegs = 5;
  const parts = [ribbon];
  const addCap = (center, y, dirX, dirZ) => {
    // dir points outward from the ribbon end; +Y winding: (center, pA, pB)
    const ang0 = Math.atan2(dirZ, dirX);
    const vCount = capSegs + 2;
    const pos = new Float32Array(vCount * 3);
    const uv = new Float32Array(vCount * 2);
    const idx = new Uint32Array(capSegs * 3);
    pos[0] = center.x; pos[1] = y; pos[2] = center.z;
    uv[0] = center.x * invTile; uv[1] = center.z * invTile;
    for (let k = 0; k <= capSegs; k++) {
      const a = ang0 - Math.PI * 0.5 + (k / capSegs) * Math.PI;
      const vi = k + 1;
      const px = center.x + Math.cos(a) * halfW;
      const pz = center.z + Math.sin(a) * halfW;
      pos[vi * 3] = px;
      pos[vi * 3 + 1] = y;
      pos[vi * 3 + 2] = pz;
      uv[vi * 2] = px * invTile;
      uv[vi * 2 + 1] = pz * invTile;
    }
    for (let k = 0; k < capSegs; k++) {
      idx[k * 3] = 0;
      idx[k * 3 + 1] = k + 2;
      idx[k * 3 + 2] = k + 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    parts.push(g);
  };
  addCap(clean[0], yFn(0), -segT[0].x, -segT[0].z);
  addCap(clean[n - 1], yFn(n - 1), segT[n - 2].x, segT[n - 2].z);
  return mergeGeos(parts);
}

// Paired left/right ragged transition skirts hugging a mitered road ribbon (pit lane, service roads).
// Optional isEdgeClearFn(x, z) clips each side independently so skirts never render across overlapping asphalt.
export function buildMiterSkirtGeos(pts, halfW, skirtW, yFn, tileWorld = 1, isEdgeClearFn = null) {
  if (!pts || pts.length < 2 || skirtW <= 0) return [];
  const mf = computeMiterFrames(pts);
  if (!mf) return [];
  const { clean, cleanIdx, frames, n } = mf;

  const lIn = new Array(n), lOut = new Array(n), rIn = new Array(n), rOut = new Array(n);
  for (let i = 0; i < n; i++) {
    const { nx, nz, miter } = frames[i];
    const offIn = halfW * miter;
    const offOut = (halfW + skirtW) * miter;
    lIn[i] = { x: clean[i].x - nx * offIn, z: clean[i].z - nz * offIn };
    lOut[i] = { x: clean[i].x - nx * offOut, z: clean[i].z - nz * offOut };
    rIn[i] = { x: clean[i].x + nx * offIn, z: clean[i].z + nz * offIn };
    rOut[i] = { x: clean[i].x + nx * offOut, z: clean[i].z + nz * offOut };
  }

  const out = [];
  const emitSide = (leftArr, rightArr, leftAlpha, rightAlpha) => {
    const clearAt = idx => !isEdgeClearFn || (
      isEdgeClearFn(leftArr[idx].x, leftArr[idx].z) &&
      isEdgeClearFn(rightArr[idx].x, rightArr[idx].z)
    );
    let i = 0;
    while (i < n) {
      if (!clearAt(i)) { i++; continue; }
      let j = i;
      while (j < n && clearAt(j)) j++;
      if (j - i >= 2) {
        const lSub = leftArr.slice(i, j);
        const rSub = rightArr.slice(i, j);
        const ySub = k => yFn(cleanIdx[i + k]);
        const g = buildSkirtRibbonGeo(lSub, rSub, ySub, ySub, leftAlpha, rightAlpha, false, tileWorld);
        if (g) out.push(g);
      }
      i = j;
    }
  };
  emitSide(lOut, lIn, 0, 1);
  emitSide(rIn, rOut, 1, 0);
  return out;
}

// Smooth mitered 3D extruded wall along a polyline (thickness is full wall width)
export function buildWallRibbonGeo(pts, yBaseFn, height, thickness, colA, colB = null, stripeLen = 0, closed = false, scale = 1, scuffFn = null, preSmoothed = false) {
  if (!pts || pts.length < 2) return null;
  const halfThick = thickness * 0.5;
  const rawYs = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) rawYs[i] = yBaseFn(i);
  let p = pts, yArr = rawYs;
  if (!preSmoothed) {
    const unf = unfoldOffsetPolyline(pts, rawYs, closed);
    const sm = smoothAcuteCorners(unf.pts, unf.ys, closed, Math.max(thickness * 2.5, 1.4 * scale));
    p = sm.pts;
    yArr = sm.ys;
  }
  const n = p.length;
  if (n < 2) return null;

  const segCount = closed ? n : n - 1;
  const segN = new Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const j = (i + 1) % n;
    const dx = p[j].x - p[i].x, dz = p[j].z - p[i].z;
    const dl = Math.hypot(dx, dz) || 1;
    segN[i] = { nx: -dz / dl, nz: dx / dl };
  }

  const left = new Array(n), right = new Array(n);
  const dirs = new Array(n);
  for (let i = 0; i < n; i++) {
    let nx, nz, miter = 1;
    if (!closed && i === 0) {
      nx = segN[0].nx; nz = segN[0].nz;
    } else if (!closed && i === n - 1) {
      nx = segN[segCount - 1].nx; nz = segN[segCount - 1].nz;
    } else {
      const n0 = segN[(i - 1 + segCount) % segCount];
      const n1 = segN[i % segCount];
      const bx = n0.nx + n1.nx, bz = n0.nz + n1.nz;
      const bl = Math.hypot(bx, bz);
      if (bl < 1e-4) {
        nx = n0.nx; nz = n0.nz;
      } else {
        nx = bx / bl; nz = bz / bl;
        const dot = Math.max(0.55, nx * n0.nx + nz * n0.nz);
        miter = Math.min(1.5, 1 / dot);
      }
    }
    dirs[i] = { nx, nz };
    const off = halfThick * miter;
    left[i] = { x: p[i].x - nx * off, z: p[i].z - nz * off };
    right[i] = { x: p[i].x + nx * off, z: p[i].z + nz * off };
  }

  const segs = segCount;
  const extraQuads = closed ? 0 : 2;
  const totalQuads = segs * 3 + extraQuads;
  // 3 visible quads per segment (top, left side, right side) + 2 end caps when open
  const pos = new Float32Array(totalQuads * 4 * 3);
  const norm = new Float32Array(totalQuads * 4 * 3);
  const uv = new Float32Array(totalQuads * 4 * 2);
  const col = new Float32Array(totalQuads * 4 * 3);
  const scuff = new Float32Array(totalQuads * 4);
  const idx = new Uint32Array(totalQuads * 6);
  const invScale = 1 / Math.max(1e-4, scale || 1);

  let runDist = 0;
  let vi = 0, ii = 0;
  const pushQuad = (p0, p1, p2, p3, uvs, scVals, nx, ny, nz, c) => {
    const base = vi;
    const arr = [p0, p1, p2, p3];
    for (let k = 0; k < 4; k++) {
      pos[vi * 3] = arr[k][0]; pos[vi * 3 + 1] = arr[k][1]; pos[vi * 3 + 2] = arr[k][2];
      norm[vi * 3] = nx; norm[vi * 3 + 1] = ny; norm[vi * 3 + 2] = nz;
      uv[vi * 2] = uvs[k][0]; uv[vi * 2 + 1] = uvs[k][1];
      col[vi * 3] = c.r; col[vi * 3 + 1] = c.g; col[vi * 3 + 2] = c.b;
      scuff[vi] = scVals[k];
      vi++;
    }
    idx[ii++] = base; idx[ii++] = base + 1; idx[ii++] = base + 2;
    idx[ii++] = base; idx[ii++] = base + 2; idx[ii++] = base + 3;
  };

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    const segL = Math.hypot(p[j].x - p[i].x, p[j].z - p[i].z);
    const y0 = yArr[i], y1 = yArr[j];
    const t0 = y0 + height, t1 = y1 + height;
    const c = (colB && stripeLen > 0 && Math.floor(runDist / stripeLen) % 2 === 1) ? colB : colA;
    const u0 = runDist * invScale;
    const u1 = (runDist + segL) * invScale;
    runDist += segL;

    const s0 = p[i].m !== undefined ? p[i].m : (scuffFn ? scuffFn(p[i].x, p[i].z) : 0.30);
    const s1 = p[j].m !== undefined ? p[j].m : (scuffFn ? scuffFn(p[j].x, p[j].z) : 0.30);
    const l0 = left[i], l1 = left[j], r0 = right[i], r1 = right[j];
    const onx = segN[i].nx, onz = segN[i].nz;

    // Top face (+Y): v = 1.5 tags top cap so grime/scuff bands apply only to vertical sides
    pushQuad([l0.x, t0, l0.z], [r0.x, t0, r0.z], [r1.x, t1, r1.z], [l1.x, t1, l1.z], [[u0, 1.5], [u0, 1.5], [u1, 1.5], [u1, 1.5]], [0, 0, 0, 0], 0, 1, 0, c);
    // Right face (+normal)
    pushQuad([r0.x, y0, r0.z], [r1.x, y1, r1.z], [r1.x, t1, r1.z], [r0.x, t0, r0.z], [[u0, 0], [u1, 0], [u1, 1], [u0, 1]], [s0, s1, s1, s0], onx, 0, onz, c);
    // Left face (-normal)
    pushQuad([l1.x, y1, l1.z], [l0.x, y0, l0.z], [l0.x, t0, l0.z], [l1.x, t1, l1.z], [[u1, 0], [u0, 0], [u0, 1], [u1, 1]], [s1, s0, s0, s1], -onx, 0, -onz, c);
  }

  if (!closed) {
    const capW = (halfThick * 2) * invScale;
    const tx0 = (p[1].x - p[0].x), tz0 = (p[1].z - p[0].z);
    const tl0 = Math.hypot(tx0, tz0) || 1;
    const s0 = p[0].m !== undefined ? p[0].m : (scuffFn ? scuffFn(p[0].x, p[0].z) : 0.30);
    pushQuad(
      [left[0].x, yArr[0], left[0].z], [right[0].x, yArr[0], right[0].z],
      [right[0].x, yArr[0] + height, right[0].z], [left[0].x, yArr[0] + height, left[0].z],
      [[0, 0], [capW, 0], [capW, 1], [0, 1]], [s0, s0, s0, s0],
      -tx0 / tl0, 0, -tz0 / tl0, colA
    );
    const last = n - 1;
    const tx1 = (p[last].x - p[last - 1].x), tz1 = (p[last].z - p[last - 1].z);
    const tl1 = Math.hypot(tx1, tz1) || 1;
    const sN = p[last].m !== undefined ? p[last].m : (scuffFn ? scuffFn(p[last].x, p[last].z) : 0.30);
    const cLast = (colB && stripeLen > 0 && Math.floor(Math.max(0, runDist - 1e-4) / stripeLen) % 2 === 1) ? colB : colA;
    pushQuad(
      [right[last].x, yArr[last], right[last].z], [left[last].x, yArr[last], left[last].z],
      [left[last].x, yArr[last] + height, left[last].z], [right[last].x, yArr[last] + height, right[last].z],
      [[0, 0], [capW, 0], [capW, 1], [0, 1]], [sN, sN, sN, sN],
      tx1 / tl1, 0, tz1 / tl1, cLast
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aScuff', new THREE.BufferAttribute(scuff, 1));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

// Continuous vertical catchfence ribbon along a barrier polyline.
export function buildFenceRibbonGeo(pts, yBaseArr, yOff, height, closed = false) {
  if (!pts || pts.length < 2) return null;
  const n = pts.length;
  const segCount = closed ? n : n - 1;
  const pos = new Float32Array(segCount * 4 * 3);
  const norm = new Float32Array(segCount * 4 * 3);
  const uv = new Float32Array(segCount * 4 * 2);
  const idx = new Uint32Array(segCount * 6);
  let runDist = 0;
  let vi = 0, ii = 0;

  for (let i = 0; i < segCount; i++) {
    const j = (i + 1) % n;
    const p0 = pts[i], p1 = pts[j];
    const dx = p1.x - p0.x, dz = p1.z - p0.z;
    const segL = Math.hypot(dx, dz) || 1e-5;
    const nx = -dz / segL, nz = dx / segL;
    const y0b = yBaseArr[i] + yOff, y1b = yBaseArr[j] + yOff;
    const y0t = y0b + height, y1t = y1b + height;
    const u0 = runDist, u1 = runDist + segL;
    runDist = u1;

    const base = vi;
    const verts = [
      [p0.x, y0b, p0.z, u0, 0],
      [p1.x, y1b, p1.z, u1, 0],
      [p1.x, y1t, p1.z, u1, 1],
      [p0.x, y0t, p0.z, u0, 1],
    ];
    for (let k = 0; k < 4; k++) {
      pos[vi * 3] = verts[k][0]; pos[vi * 3 + 1] = verts[k][1]; pos[vi * 3 + 2] = verts[k][2];
      norm[vi * 3] = nx; norm[vi * 3 + 1] = 0; norm[vi * 3 + 2] = nz;
      uv[vi * 2] = verts[k][3]; uv[vi * 2 + 1] = verts[k][4];
      vi++;
    }
    idx[ii++] = base; idx[ii++] = base + 1; idx[ii++] = base + 2;
    idx[ii++] = base; idx[ii++] = base + 2; idx[ii++] = base + 3;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

export function computeKerbTapers(pts, totalW, stripeLen) {
  const n = pts.length;
  const cumLen = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    cumLen[i] = cumLen[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  const totalLen = cumLen[n - 1];
  const taperLen = Math.min(totalLen * 0.30, Math.max(totalW * 2.8, (stripeLen || 1) * 1.4));
  const tapers = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const dEnd = Math.min(cumLen[i], totalLen - cumLen[i]);
    const tLin = taperLen > 1e-4 ? Math.min(1, dEnd / taperLen) : 1;
    tapers[i] = tLin * tLin * (3 - 2 * tLin);
  }
  return tapers;
}

// Beveled, serrated 3D raised kerb ribbon with longitudinal end tapers and alternating painted rumble ribs
export function buildKerbRibbonGeo(pts, yBaseFn, side, kerbH, widthIn, widthOut, colA, colB, stripeLen) {
  if (!pts || pts.length < 2) return null;
  const rawYs = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) rawYs[i] = yBaseFn(i);
  const unf = unfoldOffsetPolyline(pts, rawYs, false);
  const p = unf.pts, yArr = unf.ys;
  const n = p.length;
  if (n < 2) return null;

  const segCount = n - 1;
  const segN = new Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const dx = p[i + 1].x - p[i].x, dz = p[i + 1].z - p[i].z;
    const dl = Math.hypot(dx, dz) || 1;
    segN[i] = { nx: -dz / dl, nz: dx / dl };
  }

  const dirs = new Array(n);
  const miters = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let nx, nz, miter = 1;
    if (i === 0) {
      nx = segN[0].nx; nz = segN[0].nz;
    } else if (i === n - 1) {
      nx = segN[segCount - 1].nx; nz = segN[segCount - 1].nz;
    } else {
      const n0 = segN[i - 1], n1 = segN[i];
      const bx = n0.nx + n1.nx, bz = n0.nz + n1.nz;
      const bl = Math.hypot(bx, bz);
      if (bl < 1e-4) {
        nx = n0.nx; nz = n0.nz;
      } else {
        nx = bx / bl; nz = bz / bl;
        miter = Math.min(1.45, 1 / Math.max(0.55, nx * n0.nx + nz * n0.nz));
      }
    }
    dirs[i] = { nx: nx * side, nz: nz * side };
    miters[i] = miter;
  }

  const totalW = widthIn + widthOut;
  const tapers = computeKerbTapers(p, totalW, stripeLen);
  const prof = new Array(n);
  for (let i = 0; i < n; i++) {
    const taper = tapers[i];
    const wHere = totalW * (0.04 + 0.96 * taper);
    const hHere = kerbH * taper;
    const rib = (i % 2 === 0) ? 1.0 : 0.86;
    const y0 = yArr[i];
    const hTop = Math.max(0.0025, hHere * rib);
    const ys = [y0 + 0.0022, y0 + hTop, y0 + hTop, y0 - 0.001 * taper];
    const dRow = [-widthIn, -widthIn + wHere * 0.28, -widthIn + wHere * 0.82, -widthIn + wHere];
    const row = new Array(4);
    for (let k = 0; k < 4; k++) {
      const d = dRow[k] * miters[i];
      row[k] = [p[i].x + dirs[i].nx * d, ys[k], p[i].z + dirs[i].nz * d];
    }
    prof[i] = row;
  }

  // 3 quads per segment (inner ramp, crest plateau, outer drop) = 12 verts, 18 indices per seg
  const pos = new Float32Array(segCount * 12 * 3);
  const norm = new Float32Array(segCount * 12 * 3);
  const uv = new Float32Array(segCount * 12 * 2);
  const col = new Float32Array(segCount * 12 * 3);
  const along = new Float32Array(segCount * 12 * 3);
  const idx = new Uint32Array(segCount * 18);
  const latFracs = [0.0, 0.28, 0.82, 1.0];
  const invStripe = 1 / Math.max(1e-4, stripeLen || 1);

  let runDist = 0;
  let vi = 0, ii = 0;
  const pushQuad = (a, b, cPt, dPt, uvs, tx, tz, clr) => {
    const base = vi;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = cPt[0] - a[0], vy = cPt[1] - a[1], vz = cPt[2] - a[2];
    let qnx = uy * vz - uz * vy, qny = uz * vx - ux * vz, qnz = ux * vy - uy * vx;
    const ql = Math.hypot(qnx, qny, qnz) || 1;
    qnx /= ql; qny /= ql; qnz /= ql;
    const arr = [a, b, cPt, dPt];
    for (let k = 0; k < 4; k++) {
      pos[vi * 3] = arr[k][0]; pos[vi * 3 + 1] = arr[k][1]; pos[vi * 3 + 2] = arr[k][2];
      norm[vi * 3] = qnx; norm[vi * 3 + 1] = qny; norm[vi * 3 + 2] = qnz;
      uv[vi * 2] = uvs[k][0]; uv[vi * 2 + 1] = uvs[k][1];
      col[vi * 3] = clr.r; col[vi * 3 + 1] = clr.g; col[vi * 3 + 2] = clr.b;
      along[vi * 3] = tx; along[vi * 3 + 1] = 0; along[vi * 3 + 2] = tz;
      vi++;
    }
    idx[ii++] = base; idx[ii++] = base + 1; idx[ii++] = base + 2;
    idx[ii++] = base; idx[ii++] = base + 2; idx[ii++] = base + 3;
  };

  for (let i = 0; i < segCount; i++) {
    const dx = p[i + 1].x - p[i].x, dz = p[i + 1].z - p[i].z;
    const segL = Math.hypot(dx, dz) || 1e-5;
    const tx = dx / segL, tz = dz / segL;
    const clr = (colB && stripeLen > 0 && Math.floor(runDist / stripeLen) % 2 === 1) ? colB : colA;
    const u0 = runDist * invStripe;
    const u1 = (runDist + segL) * invStripe;
    runDist += segL;
    for (let k = 0; k < 3; k++) {
      const l0 = latFracs[k], l1 = latFracs[k + 1];
      if (side > 0) {
        pushQuad(prof[i][k], prof[i][k + 1], prof[i + 1][k + 1], prof[i + 1][k], [[u0, l0], [u0, l1], [u1, l1], [u1, l0]], tx, tz, clr);
      } else {
        pushQuad(prof[i][k + 1], prof[i][k], prof[i + 1][k], prof[i + 1][k + 1], [[u0, l1], [u0, l0], [u1, l0], [u1, l1]], tx, tz, clr);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aAlong', new THREE.BufferAttribute(along, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

/* ---------- Organic Multi-Lobe Tree Geometries ---------- */
export function buildDeciduousCrownGeo() {
  const parts = [];
  const specs = [
    [0, 0.96, 0, 0.86],
    [0.54, 0.70, 0.34, 0.62],
    [-0.50, 0.74, 0.38, 0.60],
    [0.14, 0.68, -0.54, 0.64],
    [-0.44, 0.76, -0.34, 0.54],
    [0.42, 1.24, -0.22, 0.52],
    [-0.08, 1.46, 0.14, 0.56],
  ];
  for (let s = 0; s < specs.length; s++) {
    const [ox, oy, oz, rad] = specs[s];
    const g = new THREE.IcosahedronGeometry(rad, 1);
    const p = g.getAttribute('position');
    const col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      // Deterministic organic foliage ruffling
      const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
      const j = 0.86 + hash2(Math.round((vx + ox) * 23) + s * 17, Math.round((vz + oz) * 23) + Math.round(vy * 19)) * 0.28;
      const nx = vx * j + ox, ny = vy * j + oy, nz = vz * j + oz;
      p.setXYZ(i, nx, ny, nz);
      const hFrac = Math.max(0, Math.min(1, (ny - 0.1) / 1.95));
      const shade = 0.58 + hFrac * 0.54;
      col[i * 3] = shade * (0.95 + hFrac * 0.10);
      col[i * 3 + 1] = shade * (0.98 + hFrac * 0.06);
      col[i * 3 + 2] = shade * 0.90;
    }
    g.computeVertexNormals();
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }
  return mergeGeos(parts);
}

export function buildCypressCrownGeo() {
  const parts = [];
  const tiers = [
    [0.64, 1.05, 0.50],
    [0.54, 1.05, 1.15],
    [0.40, 1.00, 1.78],
    [0.24, 0.82, 2.30],
  ];
  for (let t = 0; t < tiers.length; t++) {
    const [r, h, cy] = tiers[t];
    const g = new THREE.ConeGeometry(r, h, 8);
    g.rotateY(t * 0.42);
    g.translate(0, cy, 0);
    const p = g.getAttribute('position');
    const col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const hFrac = Math.max(0, Math.min(1, p.getY(i) / 2.7));
      const shade = 0.60 + hFrac * 0.50;
      col[i * 3] = shade;
      col[i * 3 + 1] = shade * 1.04;
      col[i * 3 + 2] = shade * 0.92;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }
  return mergeGeos(parts);
}

/* ---------- Main Track & OSM Diorama Builder (split by job) ---------- */
export function addMergedGround(group, geos, matOrFn, renderOrder = 0) {
  if (!geos || !geos.length) return;
  const merged = mergeGeos(geos);
  if (!merged) return;
  const mat = typeof matOrFn === 'function' ? matOrFn() : matOrFn;
  mat.depthWrite = false;
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = -0.1 * renderOrder;
  mat.polygonOffsetUnits = -0.2 * renderOrder;
  const mesh = new THREE.Mesh(merged, mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = renderOrder;
  group.add(mesh);
}

