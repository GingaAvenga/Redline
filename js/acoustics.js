// Pure-JS physical acoustics: OSM building/grandstand/forest spatial world,
// speed-of-sound propagation delay, 2.5D ray occlusion, 1st-order wall reflections, and venue reverb zoning.
// Zero DOM / zero Web Audio dependencies so it runs in Node tests and the standalone bundler.
import { pose } from './geometry.js';
import { inPoly as inPolyRings } from './render-env.js';
import { clamp } from './data.js';
import { ENGINE_PROFILES, createDrivetrain, stepDrivetrain } from './drivetrain.js';

export { ENGINE_PROFILES, createDrivetrain, stepDrivetrain };

export const SPEED_OF_SOUND = 343;

/* ---------- Spatial Hash & Geometry Helpers ---------- */

function cellKey(cx, cy) {
  return ((cx + 32768) << 16) ^ (cy + 32768);
}

function addSegToGrid(grid, seg, cellSize) {
  const minCx = Math.floor(Math.min(seg.x1, seg.x2) / cellSize);
  const maxCx = Math.floor(Math.max(seg.x1, seg.x2) / cellSize);
  const minCy = Math.floor(Math.min(seg.y1, seg.y2) / cellSize);
  const maxCy = Math.floor(Math.max(seg.y1, seg.y2) / cellSize);
  for (let cy = minCy; cy <= maxCy; cy++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      const k = cellKey(cx, cy);
      let bucket = grid.get(k);
      if (!bucket) { bucket = []; grid.set(k, bucket); }
      bucket.push(seg);
    }
  }
}

function addPolyToGrid(grid, poly, cellSize) {
  const b = poly.bbox;
  const minCx = Math.floor(b.minX / cellSize);
  const maxCx = Math.floor(b.maxX / cellSize);
  const minCy = Math.floor(b.minY / cellSize);
  const maxCy = Math.floor(b.maxY / cellSize);
  for (let cy = minCy; cy <= maxCy; cy++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      const k = cellKey(cx, cy);
      let bucket = grid.get(k);
      if (!bucket) { bucket = []; grid.set(k, bucket); }
      bucket.push(poly);
    }
  }
}

function inPoly(x, y, poly) {
  if (x < poly.bbox.minX || x > poly.bbox.maxX || y < poly.bbox.minY || y > poly.bbox.maxY) return false;
  return inPolyRings(x, y, poly.outer, poly.holes);
}

function bboxOfRing(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i][0], y = ring[i][1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function segIntersectParam(ax, ay, bx, by, cx, cy, dx, dy) {
  const rx = bx - ax, ry = by - ay;
  const sx = dx - cx, sy = dy - cy;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-8) return -1;
  const qpx = cx - ax, qpy = cy - ay;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t > 0.002 && t < 0.998 && u >= 0 && u <= 1) return t;
  return -1;
}

function makeWallSeg(x1, y1, x2, y2, height, reflect, kind, id) {
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 2.5) return null;
  const inv = 1 / len;
  return {
    id,
    x1, y1, x2, y2,
    minX: x1 < x2 ? x1 : x2,
    maxX: x1 > x2 ? x1 : x2,
    minY: y1 < y2 ? y1 : y2,
    maxY: y1 > y2 ? y1 : y2,
    dx, dy, len,
    nx: -dy * inv,
    ny: dx * inv,
    height,
    reflect,
    kind,
    _stamp: 0,
  };
}

function addRingWalls(walls, ring, closed, height, reflect, kind, padBounds, idRef) {
  if (!ring || ring.length < 2) return;
  const [bx0, by0, bx1, by1] = padBounds;
  const n = closed ? ring.length : ring.length - 1;
  let ax = ring[0][0], ay = ring[0][1];
  for (let i = 1; i <= n; i++) {
    const p = ring[i % ring.length];
    const bx = p[0], by = p[1];
    // Merge very short edges to keep spatial grid lean
    const d = Math.hypot(bx - ax, by - ay);
    if (d < 3.0 && i < n) continue;
    if (Math.max(ax, bx) >= bx0 && Math.min(ax, bx) <= bx1 && Math.max(ay, by) >= by0 && Math.min(ay, by) <= by1) {
      const seg = makeWallSeg(ax, ay, bx, by, height, reflect, kind, idRef.n++);
      if (seg) walls.push(seg);
    }
    ax = bx; ay = by;
  }
}

/* ---------- Acoustic World Builder ---------- */

export function buildAcousticWorld(track, G) {
  const bounds = G?.bounds || [-500, -500, 500, 500];
  const pad = 350;
  const padBounds = [bounds[0] - pad, bounds[1] - pad, bounds[2] + pad, bounds[3] + pad];
  const wallCell = 40;
  const forestCell = 60;
  const wallGrid = new Map();
  const forestGrid = new Map();
  const walls = [];
  const forests = [];
  const waters = [];
  const idRef = { n: 1 };

  const isOval = track?.type === 'oval';
  const isStreet = track?.type === 'street';
  const env = Array.isArray(track?.env) ? track.env : [];

  for (let i = 0; i < env.length; i++) {
    const f = env[i];
    const kind = f.kind || 'grass';
    if (kind === 'building' && f.outer) {
      const h = isStreet ? 14 : isOval ? 10 : 8;
      addRingWalls(walls, f.outer, true, h, 0.82, 'building', padBounds, idRef);
    } else if (kind === 'grandstand' && f.outer) {
      addRingWalls(walls, f.outer, true, 12, 0.84, 'grandstand', padBounds, idRef);
    } else if (kind === 'barrier') {
      const pts = f.line || f.outer;
      if (pts) addRingWalls(walls, pts, !!f.outer, 2.6, 0.78, 'barrier', padBounds, idRef);
    } else if (kind === 'forest' && f.outer && f.outer.length >= 3) {
      const bbox = bboxOfRing(f.outer);
      if (bbox.maxX >= padBounds[0] && bbox.minX <= padBounds[2] && bbox.maxY >= padBounds[1] && bbox.minY <= padBounds[3]) {
        const poly = { outer: f.outer, holes: f.holes || null, bbox };
        forests.push(poly);
        addPolyToGrid(forestGrid, poly, forestCell);
      }
    } else if (kind === 'water' && f.outer && f.outer.length >= 3) {
      waters.push({ outer: f.outer, holes: f.holes || null, bbox: bboxOfRing(f.outer) });
    }
  }

  // Synthesize procedural trackside barriers & stadium walls matching models3d.js
  // (G.wallPos / G.wallNeg), so road, kart, street, and oval circuits all have acoustic walls.
  if (G && G.N > 8) {
    const step = Math.max(1, Math.round(12 / Math.max(1, G.ds || 5)));
    const inPitCorridor = (sPos, side, margin) => {
      if (!G.pit || side !== G.pit.side) return false;
      const sr = ((((sPos + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
      return sr >= G.pit.entryStartS - margin && sr <= G.pit.exitEndS + margin;
    };
    const minTrackClear2 = Math.pow((G.hw || 6) * 0.92, 2);
    const overlapsOtherAsphalt = (px, py, selfIdx) => {
      const skip = Math.max(4, Math.ceil(((G.hw || 6) * 3.5) / Math.max(1, G.ds || 5)));
      const kStep = Math.max(1, Math.floor(G.N / 160));
      for (let k = 0; k < G.N; k += kStep) {
        let di = Math.abs(k - selfIdx);
        if (di > G.N * 0.5) di = G.N - di;
        if (di <= skip) continue;
        const dx = px - G.cx[k], dy = py - G.cy[k];
        if (dx * dx + dy * dy < minTrackClear2) return true;
      }
      return false;
    };
    const addTrackSideAcousticWalls = (side, condFn, closed, height, reflect, kind, extraOff = 0) => {
      const distArr = side > 0 ? G.wallPos : G.wallNeg;
      const fallbackD = (G.hw || 6) + (isOval ? 8 : isStreet ? 2 : 6);
      if (closed) {
        const ring = [];
        for (let i = 0; i < G.N; i += step) {
          const d = (distArr ? distArr[i] : fallbackD) + extraOff;
          const q = pose(G, i * G.ds, side * d);
          if (!isOval && overlapsOtherAsphalt(q.x, q.y, i)) continue;
          ring.push([q.x, q.y]);
        }
        if (ring.length >= 6) addRingWalls(walls, ring, true, height, reflect, kind, padBounds, idRef);
        return;
      }
      let segPts = [];
      const flush = () => {
        if (segPts.length >= 2) addRingWalls(walls, segPts, false, height, reflect, kind, padBounds, idRef);
        segPts = [];
      };
      for (let i = 0; i < G.N; i += step) {
        if (!condFn(i)) { flush(); continue; }
        const d = (distArr ? distArr[i] : fallbackD) + extraOff;
        const q = pose(G, i * G.ds, side * d);
        if (overlapsOtherAsphalt(q.x, q.y, i)) { flush(); continue; }
        segPts.push([q.x, q.y]);
      }
      flush();
    };

    if (isOval) {
      const outerSide = (G.pitSide || 1) > 0 ? -1 : 1;
      addTrackSideAcousticWalls(outerSide, () => true, true, 12, 0.88, 'stadium', 4);
      addTrackSideAcousticWalls(-outerSide, () => true, true, 10, 0.84, 'grandstand', 8);
    } else if (isStreet) {
      const outerSide = -(G.pitSide || 1);
      addTrackSideAcousticWalls(outerSide, () => true, true, 3.2, 0.84, 'barrier');
      addTrackSideAcousticWalls(G.pitSide || 1, i => !inPitCorridor(i * G.ds, G.pitSide || 1, 6), false, 3.2, 0.84, 'barrier');
    } else {
      for (const side of [-1, 1]) {
        const bit = side > 0 ? 1 : 2;
        addTrackSideAcousticWalls(
          side,
          i => !(G.wallFromOsm && (G.wallFromOsm[i] & bit)) && !inPitCorridor(i * G.ds, side, 10),
          false,
          2.4,
          0.78,
          'barrier',
        );
      }
    }
  }

  for (let i = 0; i < walls.length; i++) {
    addSegToGrid(wallGrid, walls[i], wallCell);
  }

  const world = {
    trackId: track?.id || 'unknown',
    trackType: track?.type || 'road',
    G,
    L: G?.L || 1000,
    wallCell,
    forestCell,
    wallGrid,
    forestGrid,
    walls,
    forests,
    waters,
    reverbStations: [],
    stats: null,
  };

  // Precompute 64-station reverb enclosure profile around the track centerline
  const nStations = 64;
  const nRays = 16;
  const maxRange = 180;
  const rawStations = [];
  let sumC = 0, sumF = 0, sumO = 0;

  for (let si = 0; si < nStations; si++) {
    const s = (si / nStations) * world.L;
    const q = G ? pose(G, s, 0) : { x: 0, y: 0, a: 0 };
    let wallScore = 0;
    let forestScore = 0;
    let distSum = 0;

    for (let ri = 0; ri < nRays; ri++) {
      const ang = (ri / nRays) * Math.PI * 2;
      const tx = q.x + Math.cos(ang) * maxRange;
      const ty = q.y + Math.sin(ang) * maxRange;
      const hits = traceRayEnclosure(world, q.x, q.y, tx, ty, maxRange);
      const d = hits.tall ? hits.tall.dist : (hits.barrier ? hits.barrier.dist : maxRange);
      distSum += d;
      let rayWall = 0;
      if (hits.tall) {
        // Closer & taller walls produce stronger concrete/stadium enclosure
        const hWeight = clamp(hits.tall.wall.height / 10, 0.35, 1.3);
        rayWall += (1 - hits.tall.dist / maxRange) * hWeight * hits.tall.wall.reflect;
      }
      if (hits.barrier && hits.barrier.dist < 48) {
        // Low trackside barriers add local concrete slapback without masking tall structures behind them
        rayWall += (1 - hits.barrier.dist / 48) * 0.28 * hits.barrier.wall.reflect;
      }
      wallScore += Math.min(1.25, rayWall);
      const fM = sampleForestRay(world, q.x, q.y, tx, ty);
      forestScore += clamp(fM / 75, 0, 1);
    }

    const concreteRaw = clamp((wallScore / nRays) * 2.1, 0, 1);
    const forestRaw = clamp((forestScore / nRays) * 1.8, 0, 1);
    const openRaw = clamp(1 - Math.max(concreteRaw * 0.78, forestRaw * 0.72), 0.08, 1);
    const sum = concreteRaw + forestRaw + openRaw;
    rawStations.push({
      concrete: concreteRaw / sum,
      forest: forestRaw / sum,
      open: openRaw / sum,
      meanDist: distSum / nRays,
    });
  }

  // Smooth stations with a 3-point circular kernel so reverb transitions never jump
  for (let si = 0; si < nStations; si++) {
    const prev = rawStations[(si - 1 + nStations) % nStations];
    const cur = rawStations[si];
    const next = rawStations[(si + 1) % nStations];
    const c = 0.25 * prev.concrete + 0.5 * cur.concrete + 0.25 * next.concrete;
    const f = 0.25 * prev.forest + 0.5 * cur.forest + 0.25 * next.forest;
    const o = 0.25 * prev.open + 0.5 * cur.open + 0.25 * next.open;
    const md = 0.25 * prev.meanDist + 0.5 * cur.meanDist + 0.25 * next.meanDist;
    world.reverbStations.push({ concrete: c, forest: f, open: o, meanDist: md });
    sumC += c; sumF += f; sumO += o;
  }

  world.stats = {
    wallCount: walls.length,
    forestCount: forests.length,
    waterCount: waters.length,
    avgConcrete: sumC / nStations,
    avgForest: sumF / nStations,
    avgOpen: sumO / nStations,
  };
  return world;
}

function sampleReverb(world, s) {
  const st = world?.reverbStations;
  if (!st || !st.length) return { concrete: 0.15, forest: 0.15, open: 0.70, meanDist: 140 };
  const n = st.length;
  const L = world.L || 1000;
  const frac = (((s || 0) % L) + L) % L / L;
  const u = frac * n;
  const i = Math.floor(u) % n;
  const j = (i + 1) % n;
  const t = u - Math.floor(u);
  const a = st[i], b = st[j];
  return {
    concrete: a.concrete + (b.concrete - a.concrete) * t,
    forest: a.forest + (b.forest - a.forest) * t,
    open: a.open + (b.open - a.open) * t,
    meanDist: a.meanDist + (b.meanDist - a.meanDist) * t,
  };
}

/* ---------- Ray Queries ---------- */

let _queryStamp = 1;

function gatherGridCells(grid, ax, ay, bx, by, cellSize, outList) {
  outList.length = 0;
  const stamp = ++_queryStamp;
  const x0 = Math.floor((ax < bx ? ax : bx) / cellSize);
  const x1 = Math.floor((ax > bx ? ax : bx) / cellSize);
  const y0 = Math.floor((ay < by ? ay : by) / cellSize);
  const y1 = Math.floor((ay > by ? ay : by) / cellSize);
  for (let cy = y0; cy <= y1; cy++) {
    for (let cx = x0; cx <= x1; cx++) {
      const bucket = grid.get(cellKey(cx, cy));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const item = bucket[i];
        if (item._stamp === stamp) continue;
        item._stamp = stamp;
        outList.push(item);
      }
    }
  }
}

const _wallCandidates = [];
const _forestCandidates = [];
const _tallHit = { dist: 0, wall: null };
const _barHit = { dist: 0, wall: null };
const _enclosureHit = { tall: null, barrier: null };

function traceRayEnclosure(world, ax, ay, bx, by, maxDist) {
  gatherGridCells(world.wallGrid, ax, ay, bx, by, world.wallCell, _wallCandidates);
  const rMinX = ax < bx ? ax : bx, rMaxX = ax > bx ? ax : bx;
  const rMinY = ay < by ? ay : by, rMaxY = ay > by ? ay : by;
  let bestTallT = 2, bestTall = null;
  let bestBarT = 2, bestBar = null;
  for (let i = 0; i < _wallCandidates.length; i++) {
    const w = _wallCandidates[i];
    if (w.maxX < rMinX || w.minX > rMaxX || w.maxY < rMinY || w.minY > rMaxY) continue;
    const t = segIntersectParam(ax, ay, bx, by, w.x1, w.y1, w.x2, w.y2);
    if (t <= 0) continue;
    if (w.height >= 4.0) {
      if (t < bestTallT) { bestTallT = t; bestTall = w; }
    } else if (w.height >= 1.5) {
      if (t < bestBarT) { bestBarT = t; bestBar = w; }
    }
  }
  if (bestTall) { _tallHit.dist = bestTallT * maxDist; _tallHit.wall = bestTall; _enclosureHit.tall = _tallHit; }
  else _enclosureHit.tall = null;
  if (bestBar) { _barHit.dist = bestBarT * maxDist; _barHit.wall = bestBar; _enclosureHit.barrier = _barHit; }
  else _enclosureHit.barrier = null;
  return _enclosureHit;
}

function countOccludedWalls(world, ax, ay, az, bx, by, bz) {
  gatherGridCells(world.wallGrid, ax, ay, bx, by, world.wallCell, _wallCandidates);
  const rMinX = ax < bx ? ax : bx, rMaxX = ax > bx ? ax : bx;
  const rMinY = ay < by ? ay : by, rMaxY = ay > by ? ay : by;
  let count = 0;
  for (let i = 0; i < _wallCandidates.length; i++) {
    const w = _wallCandidates[i];
    if (w.maxX < rMinX || w.minX > rMaxX || w.maxY < rMinY || w.minY > rMaxY) continue;
    const t = segIntersectParam(ax, ay, bx, by, w.x1, w.y1, w.x2, w.y2);
    if (t <= 0) continue;
    const rayZ = az + (bz - az) * t;
    if (w.height > rayZ) count += 1;
  }
  return count;
}

function sampleForestRay(world, ax, ay, bx, by) {
  if (!world.forests.length) return 0;
  gatherGridCells(world.forestGrid, ax, ay, bx, by, world.forestCell, _forestCandidates);
  if (!_forestCandidates.length) return 0;
  const dist = Math.hypot(bx - ax, by - ay);
  if (dist < 1) return 0;
  const samples = Math.min(18, Math.max(4, Math.ceil(dist / 14)));
  const step = dist / samples;
  let hits = 0;
  for (let s = 0; s < samples; s++) {
    const u = (s + 0.5) / samples;
    const px = ax + (bx - ax) * u;
    const py = ay + (by - ay) * u;
    for (let i = 0; i < _forestCandidates.length; i++) {
      if (inPoly(px, py, _forestCandidates[i])) { hits++; break; }
    }
  }
  return hits * step;
}

function findReflections(world, carX, carY, carZ, micX, micY, micZ, directDist, maxReflections) {
  if (maxReflections <= 0 || !world.walls.length) return [];
  const r = 90;
  gatherGridCells(world.wallGrid, carX - r, carY - r, carX + r, carY + r, world.wallCell, _wallCandidates);
  const candidates = [];

  for (let i = 0; i < _wallCandidates.length; i++) {
    const w = _wallCandidates[i];
    // Signed distance from car to wall line
    const dCar = (carX - w.x1) * w.nx + (carY - w.y1) * w.ny;
    const dMic = (micX - w.x1) * w.nx + (micY - w.y1) * w.ny;
    // Car and listener must be on the same side of the wall for a valid reflection
    if (dCar * dMic <= 0) continue;
    const absCar = Math.abs(dCar);
    if (absCar < 1.5 || absCar > 95) continue;

    // Mirror car across wall line
    const mirX = carX - 2 * dCar * w.nx;
    const mirY = carY - 2 * dCar * w.ny;

    // Intersect segment (mir -> mic) with wall segment
    const rx = micX - mirX, ry = micY - mirY;
    const denom = rx * w.dy - ry * w.dx;
    if (Math.abs(denom) < 1e-8) continue;
    const qpx = w.x1 - mirX, qpy = w.y1 - mirY;
    const t = (qpx * w.dy - qpy * w.dx) / denom;
    const u = (qpx * ry - qpy * rx) / denom;
    if (t <= 0.01 || t >= 0.99 || u < 0 || u > 1) continue;

    const hitX = w.x1 + w.dx * u;
    const hitY = w.y1 + w.dy * u;
    const d1xy = Math.hypot(hitX - carX, hitY - carY);
    if (d1xy > 110) continue;
    const d2xy = Math.hypot(micX - hitX, micY - hitY);
    const hitZ = Math.min(w.height * 0.72, carZ + (micZ - carZ) * (d1xy / Math.max(1e-4, d1xy + d2xy)));
    // Use 3D bounce length so elevated 3D/2D iso cameras compare apples-to-apples with 3D directDist
    const d1 = Math.hypot(hitX - carX, hitY - carY, hitZ - carZ);
    const d2 = Math.hypot(micX - hitX, micY - hitY, micZ - hitZ);
    const bounceDist = d1 + d2;
    if (bounceDist <= directDist + 1.0) continue;

    const dirX = hitX - micX, dirY = hitY - micY;
    const dirLen = Math.max(1e-4, Math.hypot(dirX, dirY));
    const gain = (w.reflect * 0.56) / (1 + Math.pow(bounceDist / 26, 1.3));
    const baseLpf = (w.kind === 'barrier' || w.kind === 'stadium') ? 8600 : 7200;
    const score = w.reflect / (1 + bounceDist / 26);
    candidates.push({
      wallId: w.id,
      hitX, hitY, hitZ,
      bounceDist,
      delaySec: Math.min(2.5, bounceDist / SPEED_OF_SOUND),
      gain,
      lpfHz: clamp(baseLpf * Math.exp(-bounceDist / 270), 750, baseLpf),
      kind: w.kind,
      azX: dirX / dirLen,
      azY: dirY / dirLen,
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const picked = [];
  for (let i = 0; i < candidates.length && picked.length < maxReflections; i++) {
    const c = candidates[i];
    if (picked.length > 0) {
      const p0 = picked[0];
      const dot = Math.abs(c.azX * p0.azX + c.azY * p0.azY);
      if (dot > 0.85 && candidates.length > i + 1) continue;
    }
    picked.push(c);
  }
  return picked;
}

/* ---------- Virtual Camera Microphone & Car Acoustic Solver ---------- */

export function computeVirtualMic(camPose) {
  if (!camPose) {
    return {
      x: 0, y: 0, z: 18,
      fx: 0, fy: 1, fz: -0.5,
      rx: 1, ry: 0, rz: 0,
      ux: 0, uy: 0.45, uz: 0.89,
    };
  }
  const mode = camPose.mode || 'iso';
  const zoom = Math.max(1, camPose.zoom || 1);
  const fx = Number.isFinite(camPose.fx) ? camPose.fx : 0;
  const fy = Number.isFinite(camPose.fy) ? camPose.fy : 1;
  const fz = Number.isFinite(camPose.fz) ? camPose.fz : -0.5;
  const rx = Number.isFinite(camPose.rx) ? camPose.rx : 1;
  const ry = Number.isFinite(camPose.ry) ? camPose.ry : 0;
  const rz = Number.isFinite(camPose.rz) ? camPose.rz : 0;
  const ux = Number.isFinite(camPose.ux) ? camPose.ux : 0;
  const uy = Number.isFinite(camPose.uy) ? camPose.uy : 0;
  const uz = Number.isFinite(camPose.uz) ? camPose.uz : 1;

  if (mode === 'ground' || mode === 'trackside' || mode === 'onboard') {
    return {
      x: camPose.camX || 0,
      y: camPose.camY || 0,
      z: Math.max(0.6, camPose.camZ || 2.0),
      fx, fy, fz, rx, ry, rz, ux, uy, uz,
    };
  }

  const tx = camPose.targetX || 0;
  const ty = camPose.targetY || 0;
  const tz = camPose.targetZ || 0;
  const dx = (camPose.camX || 0) - tx;
  const dy = (camPose.camY || 0) - ty;
  const dz = (camPose.camZ || 120) - tz;
  const len = Math.max(1e-4, Math.hypot(dx, dy, dz));
  const micDist = clamp(22 + 95 / Math.sqrt(zoom), 18, 120);
  return {
    x: tx + (dx / len) * micDist,
    y: ty + (dy / len) * micDist,
    z: Math.max(6, tz + (dz / len) * micDist),
    fx, fy, fz, rx, ry, rz, ux, uy, uz,
  };
}

export function solveCarAcoustics(world, car, mic, opts = {}) {
  const G = world?.G;
  let carX = car?.x, carY = car?.y;
  if (!Number.isFinite(carX) || !Number.isFinite(carY)) {
    const q = G ? pose(G, car?.s || 0, car?.d || 0) : { x: 0, y: 0 };
    carX = q.x; carY = q.y;
  }
  const carZ = Math.max(0.35, (car?.z || 0) + 0.5);
  const micX = mic?.x || 0, micY = mic?.y || 0, micZ = Math.max(0.5, mic?.z || 10);

  const dist = Math.max(2.5, Math.hypot(carX - micX, carY - micY, carZ - micZ));
  const delaySec = Math.min(2.5, dist / SPEED_OF_SOUND);

  const occludedWalls = world ? countOccludedWalls(world, carX, carY, carZ, micX, micY, micZ) : 0;
  const forestMeters = world ? sampleForestRay(world, carX, carY, micX, micY) : 0;

  // Rear-facing exhaust directivity: cars bloom brighter and punchier as they pass and expose their tailpipes
  let exhaustGainMul = 1;
  let exhaustLpfMul = 1;
  if (Number.isFinite(car?.theta)) {
    const toMicX = micX - carX, toMicY = micY - carY;
    const hDist = Math.hypot(toMicX, toMicY);
    if (hDist > 1.0) {
      const rearDot = -(Math.cos(car.theta) * toMicX + Math.sin(car.theta) * toMicY) / hDist;
      exhaustGainMul = 1 + rearDot * 0.11;
      exhaustLpfMul = 1 + rearDot * 0.16;
    }
  }

  const airLpf = clamp(16000 * Math.exp(-dist / 340), 650, 16000);
  const occPow = Math.min(2.5, occludedWalls);
  const directLpfHz = clamp(airLpf * exhaustLpfMul * Math.pow(0.32, occPow) * Math.exp(-forestMeters / 90), 480, 16000);
  const baseGain = 1 / (1 + Math.pow(dist / 22, 1.35));
  const gain = clamp(baseGain * exhaustGainMul * Math.pow(0.54, occPow) * Math.exp(-forestMeters / 280), 0, 1);

  const maxRefl = opts.maxReflections ?? 2;
  const reflections = world && dist < 260 && maxRefl > 0
    ? findReflections(world, carX, carY, carZ, micX, micY, micZ, dist, maxRefl)
    : [];

  const rev = sampleReverb(world, car?.s || 0);
  const distWet = clamp(0.35 + (dist / 140) * 0.55, 0.25, 1.15);
  const reverb = {
    concrete: rev.concrete * distWet,
    forest: rev.forest * distWet,
    open: rev.open * distWet,
  };

  return {
    dist,
    delaySec,
    gain,
    directLpfHz,
    occludedWalls,
    forestMeters,
    reflections,
    reverb,
    carX,
    carY,
    carZ,
  };
}
