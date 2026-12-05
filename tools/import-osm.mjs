import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

export const VENUES = [
  { id: 'newcastle', name: 'New Castle Motorsports Park', discipline: 'kart', bbox: [39.81, -85.45, 39.90, -85.32], envPad: 250 },
  { id: 'southgarda', name: 'South Garda Karting', discipline: 'kart', bbox: [45.420, 10.500, 45.430, 10.512], envPad: 250 },
  { id: 'monza', name: 'Autodromo Nazionale Monza', discipline: 'road', bbox: [45.609, 9.275, 45.635, 9.302], envPad: 400, layout: 'Monza|Grand Prix|GP' },
  { id: 'silverstone', name: 'Silverstone Circuit', discipline: 'road', bbox: [52.062, -1.032, 52.084, -1.004], envPad: 400, layout: 'Grand Prix|GP' },
  { id: 'spa', name: 'Circuit de Spa-Francorchamps', discipline: 'road', bbox: [50.424, 5.956, 50.450, 5.984], envPad: 400 },
  { id: 'monaco', name: 'Circuit de Monaco', discipline: 'street', bbox: [43.729, 7.416, 43.743, 7.434], envPad: 300, rel: 148194, layout: 'Monaco' },
  { id: 'suzuka', name: 'Suzuka Circuit', discipline: 'road', bbox: [34.836, 136.525, 34.852, 136.548], envPad: 400, layout: 'Grand Prix|Full|Suzuka' },
  { id: 'lemans', name: 'Circuit de la Sarthe', discipline: 'road', bbox: [47.926, 0.194, 47.968, 0.244], envPad: 400, rel: 2126739, layout: '24|Sarthe|Mans' },
  { id: 'sebring', name: 'Sebring International Raceway', discipline: 'road', bbox: [27.444, -81.362, 27.464, -81.338], envPad: 400 },
  { id: 'daytonarc', name: 'Daytona Road Course', discipline: 'road', bbox: [29.176, -81.080, 29.195, -81.058], envPad: 400, rel: 5254136, layout: 'Road|24|Rolex|RC' },
  { id: 'longbeach', name: 'Long Beach Street Circuit', discipline: 'street', bbox: [33.758, -118.202, 33.770, -118.183], envPad: 300, rel: 18052024, layout: 'Long Beach' },
  { id: 'roadamerica', name: 'Road America', discipline: 'road', bbox: [43.788, -88.006, 43.809, -87.982], envPad: 400 },
  { id: 'indy', name: 'Indianapolis Motor Speedway', discipline: 'oval', bbox: [39.779, -86.254, 39.812, -86.216], envPad: 400, rel: 20573682, layout: 'Speedway|Oval' },
  { id: 'iowa', name: 'Iowa Speedway', discipline: 'oval', bbox: [41.670, -93.020, 41.680, -93.008], envPad: 350 },
  { id: 'bristol', name: 'Bristol Motor Speedway', discipline: 'oval', bbox: [36.510, -82.264, 36.521, -82.250], envPad: 350 },
  { id: 'martinsville', name: 'Martinsville Speedway', discipline: 'oval', bbox: [36.628, -79.858, 36.639, -79.844], envPad: 350 },
  { id: 'daytona', name: 'Daytona International Speedway', discipline: 'oval', bbox: [29.176, -81.080, 29.195, -81.058], envPad: 400, rel: 5254137, layout: 'Oval|Tri-Oval' },
  { id: 'talladega', name: 'Talladega Superspeedway', discipline: 'oval', bbox: [33.556, -86.078, 33.577, -86.054], envPad: 400 },
];

const DEFAULT_WIDTH = { kart: 8, street: 10, road: 12, oval: 18 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastHttp = 0;

async function fetchOverpass(cacheDir, cacheKey, query, refresh = false) {
  mkdirSync(cacheDir, { recursive: true });
  const cachePath = join(cacheDir, `${cacheKey}.json`);
  if (!refresh && existsSync(cachePath)) {
    return JSON.parse(readFileSync(cachePath, 'utf8'));
  }
  const wait = 2000 - (Date.now() - lastHttp);
  if (lastHttp > 0 && wait > 0) await sleep(wait);

  let lastErr;
  for (const url of ENDPOINTS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        lastHttp = Date.now();
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Redline-OSM-Importer/1.0',
          },
          body: `data=${encodeURIComponent(query)}`,
          signal: AbortSignal.timeout(45000),
        });
        if (res.status === 429 || res.status === 504 || res.status >= 500) {
          lastErr = new Error(`HTTP ${res.status} from ${url}`);
          await sleep(1500);
          continue;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
        const data = await res.json();
        writeFileSync(cachePath, JSON.stringify(data), 'utf8');
        return data;
      } catch (err) {
        lastErr = err;
        await sleep(1000);
      }
    }
  }
  throw new Error(`All Overpass endpoints failed for ${cacheKey}: ${lastErr?.message}`);
}

export function indexElements(data) {
  const nodes = new Map();
  const ways = new Map();
  const relations = [];
  for (const el of data.elements || []) {
    if (el.type === 'node') nodes.set(el.id, el);
    else if (el.type === 'way') ways.set(el.id, el);
    else if (el.type === 'relation') relations.push(el);
  }
  return { nodes, ways, relations };
}

function distMeters(a, b, lat0) {
  const kx = Math.cos(lat0 * Math.PI / 180) * 111320;
  const ky = 110540;
  return Math.hypot((b.lon - a.lon) * kx, (b.lat - a.lat) * ky);
}

export function isTrackWayCandidate(way) {
  const tags = way?.tags;
  if (!tags) return false;
  if (tags.barrier || tags.leisure === 'sports_centre' || tags.service === 'pit_lane' || tags.raceway === 'pit_lane' || tags.area === 'yes' || /\bpit\s*lane\b/i.test(tags.name || '')) {
    return false;
  }
  if (tags.highway === 'raceway' || tags.sport === 'karting') return true;
  if (tags.leisure === 'track' && /kart|motor/i.test(tags.sport || '')) return true;
  return false;
}

export function selectTrackWays(idx, { relId = null, layout = null, discipline = 'road' } = {}) {
  const circuitRels = idx.relations.filter(
    r => r.tags?.type === 'circuit' || r.tags?.highway === 'raceway' || r.tags?.route === 'raceway' || (r.tags?.type === 'route' && r.tags?.sport === 'motor')
  );
  let chosenRel = null;

  if (relId != null) {
    chosenRel = circuitRels.find(r => r.id === Number(relId));
    if (!chosenRel) throw new Error(`Circuit relation ${relId} not found`);
  } else if (layout) {
    const re = new RegExp(layout, 'i');
    const matches = circuitRels.filter(r => re.test(r.tags?.name || ''));
    const nonPit = /pit/i.test(layout) ? matches : matches.filter(r => !/pit\s*lane/i.test(r.tags?.name || ''));
    chosenRel = nonPit[0] || matches[0] || null;
  } else if (circuitRels.length > 0) {
    const nonPit = circuitRels.filter(r => !/pit\s*lane/i.test(r.tags?.name || ''));
    const pool = nonPit.length > 0 ? nonPit : circuitRels;
    if (discipline === 'oval') {
      chosenRel = pool.find(r => /oval|speedway/i.test(r.tags?.name || '') && !/road|\brc\b|\bgp\b/i.test(r.tags?.name || '')) || pool[0];
    } else {
      chosenRel = pool[0];
    }
  }

  if (chosenRel) {
    const memberWays = [];
    for (const m of chosenRel.members || []) {
      if (m.type !== 'way' || !idx.ways.has(m.ref)) continue;
      if (/pit/i.test(m.role || '')) continue;
      const w = idx.ways.get(m.ref);
      const t = w.tags || {};
      if (t.barrier || t.leisure === 'sports_centre' || t.service === 'pit_lane' || t.raceway === 'pit_lane') continue;
      memberWays.push(w);
    }
    if (memberWays.length > 0) {
      return {
        ways: memberWays,
        selectionSource: `relation:${chosenRel.id} (${chosenRel.tags?.name || 'unnamed'})`,
        chosenRel,
      };
    }
  }

  const candidateWays = [...idx.ways.values()].filter(isTrackWayCandidate);
  return { ways: candidateWays, selectionSource: 'ways-graph', chosenRel: null };
}

export function stitchWays(wayList) {
  const remaining = wayList.map(w => ({ id: w.id, nodes: [...(w.nodes || [])] })).filter(w => w.nodes.length >= 2);
  const loops = [];
  const openChains = [];

  while (remaining.length > 0) {
    const cur = remaining.shift();
    let changed = true;
    while (changed && cur.nodes[0] !== cur.nodes[cur.nodes.length - 1]) {
      changed = false;
      const head = cur.nodes[0];
      const tail = cur.nodes[cur.nodes.length - 1];
      for (let i = 0; i < remaining.length; i++) {
        const w = remaining[i];
        const wHead = w.nodes[0];
        const wTail = w.nodes[w.nodes.length - 1];
        if (wHead === tail) {
          cur.nodes.push(...w.nodes.slice(1));
          remaining.splice(i, 1);
          changed = true;
          break;
        } else if (wTail === tail) {
          cur.nodes.push(...w.nodes.slice(0, -1).reverse());
          remaining.splice(i, 1);
          changed = true;
          break;
        } else if (wTail === head) {
          cur.nodes.unshift(...w.nodes.slice(0, -1));
          remaining.splice(i, 1);
          changed = true;
          break;
        } else if (wHead === head) {
          cur.nodes.unshift(...w.nodes.slice(1).reverse());
          remaining.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    if (cur.nodes[0] === cur.nodes[cur.nodes.length - 1] && cur.nodes.length >= 4) {
      loops.push(cur.nodes.slice(0, -1));
    } else {
      openChains.push(cur.nodes);
    }
  }
  return { loops, openChains };
}

export function extractPrimaryLoopFromGraph(wayList, nodes) {
  const closedWays = wayList.filter(w => w.nodes?.length >= 4 && w.nodes[0] === w.nodes[w.nodes.length - 1]);
  const stitched = stitchWays(wayList);
  const candidates = [
    ...closedWays.map(w => w.nodes.slice(0, -1)),
    ...stitched.loops,
  ];

  if (candidates.length === 0) {
    for (const chain of stitched.openChains) {
      if (chain.length < 10) continue;
      const head = nodes.get(chain[0]), tail = nodes.get(chain[chain.length - 1]);
      if (!head || !tail) continue;
      const gap = distMeters(head, tail, head.lat);
      if (gap <= 50) {
        let len = gap;
        for (let i = 0; i < chain.length - 1; i++) {
          const a = nodes.get(chain[i]), b = nodes.get(chain[i + 1]);
          if (a && b) len += distMeters(a, b, a.lat);
        }
        if (len >= 400) candidates.push(chain);
      }
    }
  }

  if (candidates.length === 0) {
    const adj = new Map();
    for (const w of wayList) {
      const nds = w.nodes || [];
      for (let i = 0; i < nds.length - 1; i++) {
        const u = nds[i], v = nds[i + 1];
        if (!adj.has(u)) adj.set(u, new Set());
        if (!adj.has(v)) adj.set(v, new Set());
        adj.get(u).add(v);
        adj.get(v).add(u);
      }
    }
    const visited = new Set();
    let bestCycle = null;
    let bestLen = 0;

    function dfs(start, cur, path, len) {
      if (path.length > 600) return;
      for (const nxt of adj.get(cur) || []) {
        if (nxt === start && path.length >= 10) {
          const a = nodes.get(cur), b = nodes.get(nxt);
          const total = len + (a && b ? distMeters(a, b, a.lat) : 0);
          if (total > bestLen) {
            bestLen = total;
            bestCycle = [...path];
          }
        } else if (!visited.has(nxt)) {
          const a = nodes.get(cur), b = nodes.get(nxt);
          visited.add(nxt);
          path.push(nxt);
          dfs(start, nxt, path, len + (a && b ? distMeters(a, b, a.lat) : 0));
          path.pop();
          visited.delete(nxt);
        }
      }
    }

    for (const start of adj.keys()) {
      if (adj.get(start).size >= 2) {
        visited.add(start);
        dfs(start, start, [start], 0);
        visited.delete(start);
        if (bestCycle) break;
      }
    }
    if (bestCycle) candidates.push(bestCycle);
  }

  let best = null;
  let bestLen = -1;
  for (const loop of candidates) {
    let len = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = nodes.get(loop[i]);
      const b = nodes.get(loop[(i + 1) % loop.length]);
      if (a && b) len += distMeters(a, b, a.lat);
    }
    if (len > bestLen) {
      bestLen = len;
      best = loop;
    }
  }
  return { loop: best, lengthM: bestLen, candidateCount: candidates.length };
}

export function projectRing(nodeIds, nodes, lon0, lat0) {
  const kx = Math.cos(lat0 * Math.PI / 180) * 111320;
  const ky = 110540;
  const pts = [];
  for (const id of nodeIds) {
    const n = nodes.get(id);
    if (!n) continue;
    pts.push([(n.lon - lon0) * kx, -(n.lat - lat0) * ky]);
  }
  return pts;
}

export function rdp(pts, eps) {
  if (pts.length <= 2) return pts;
  const [x1, y1] = pts[0];
  const [x2, y2] = pts[pts.length - 1];
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  let maxD = -1, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i];
    const d = len === 0 ? Math.hypot(px - x1, py - y1) : Math.abs(dy * px - dx * py + x2 * y1 - y2 * x1) / len;
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > eps) {
    const left = rdp(pts.slice(0, idx + 1), eps);
    const right = rdp(pts.slice(idx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [pts[0], pts[pts.length - 1]];
}

function roundPts(pts) {
  return pts.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
}

export function roundIntPts(pts) {
  const out = [];
  for (const [x, y] of pts) {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== rx || prev[1] !== ry) {
      out.push([rx, ry]);
    }
  }
  return out;
}

function minTurningRadius(pts) {
  let minR = Infinity;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const a = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const b = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const c = Math.hypot(p2[0] - p0[0], p2[1] - p0[1]);
    if (a < 0.5 || b < 0.5 || c < 0.5) continue;
    const area2 = Math.abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]));
    if (area2 > 1e-3) {
      const r = (a * b * c) / (2 * area2);
      if (r < minR) minR = r;
    }
  }
  return Number.isFinite(minR) ? Math.round(minR * 10) / 10 : null;
}

function parseWidth(tags, discipline) {
  const raw = tags?.width;
  if (raw) {
    const m = String(raw).match(/[\d.]+/);
    if (m) return parseFloat(m[0]);
  }
  return DEFAULT_WIDTH[discipline] || 12;
}

export function clipPolygon(pts, bounds) {
  const [minX, minY, maxX, maxY] = bounds;
  const edges = [
    { inside: p => p[0] >= minX, intersect: (a, b) => [minX, a[1] + (b[1] - a[1]) * (minX - a[0]) / (b[0] - a[0])] },
    { inside: p => p[0] <= maxX, intersect: (a, b) => [maxX, a[1] + (b[1] - a[1]) * (maxX - a[0]) / (b[0] - a[0])] },
    { inside: p => p[1] >= minY, intersect: (a, b) => [a[0] + (b[0] - a[0]) * (minY - a[1]) / (b[1] - a[1]), minY] },
    { inside: p => p[1] <= maxY, intersect: (a, b) => [a[0] + (b[0] - a[0]) * (maxY - a[1]) / (b[1] - a[1]), maxY] },
  ];
  let out = pts;
  for (const edge of edges) {
    if (out.length === 0) break;
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i];
      const prev = input[(i - 1 + input.length) % input.length];
      const curIn = edge.inside(cur);
      const prevIn = edge.inside(prev);
      if (curIn) {
        if (!prevIn) out.push(edge.intersect(prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(edge.intersect(prev, cur));
      }
    }
  }
  return out;
}

export function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

export function classifyEnv(tags) {
  if (!tags) return null;
  if (tags.building === 'grandstand' || tags.leisure === 'bleachers' || tags.leisure === 'stadium') return { kind: 'grandstand', z: 85, geom: 'polygon' };
  if (tags.building) return { kind: 'building', z: 80, geom: 'polygon' };
  if (tags.barrier) return { kind: 'barrier', z: 90, geom: 'polyline' };
  if (tags.highway === 'service' || tags.service === 'pit_lane' || tags.raceway === 'pit_lane') return { kind: 'service_road', z: 70, geom: 'polyline' };
  if (tags.amenity === 'parking' || tags.landuse === 'industrial' || tags.landuse === 'commercial') return { kind: 'asphalt_paddock', z: 60, geom: 'polygon' };
  if (['sand', 'scree', 'gravel'].includes(tags.natural) || tags.landuse === 'quarry') return { kind: 'gravel', z: 50, geom: 'polygon' };
  if (tags.natural === 'water' || tags.natural === 'wetland') return { kind: 'water', z: 40, geom: 'polygon' };
  if (tags.natural === 'wood' || tags.landuse === 'forest') return { kind: 'forest', z: 30, geom: 'polygon' };
  if (['grass', 'meadow', 'recreation_ground', 'farmyard', 'residential', 'construction'].includes(tags.landuse) ||
      ['park', 'golf_course', 'pitch'].includes(tags.leisure) ||
      ['grassland', 'scrub', 'heath'].includes(tags.natural)) return { kind: 'grass', z: 20, geom: 'polygon' };
  if (tags.landuse === 'farmland') return { kind: 'farmland', z: 10, geom: 'polygon' };
  return null;
}

export function assembleEnvironment(envIdx, lon0, lat0, bounds) {
  const consumedWayIds = new Set();
  const features = [];
  let mpTotal = 0, mpHoles = 0, mpBroken = 0;
  let rawEnvVerts = 0, simpEnvVerts = 0;

  for (const rel of envIdx.relations) {
    if (rel.tags?.type !== 'multipolygon') continue;
    mpTotal++;
    const cls = classifyEnv(rel.tags);
    if (!cls || cls.geom !== 'polygon') continue;

    const outerWays = [], innerWays = [];
    for (const m of rel.members || []) {
      if (m.type !== 'way' || !envIdx.ways.has(m.ref)) continue;
      consumedWayIds.add(m.ref);
      if (m.role === 'outer') outerWays.push(envIdx.ways.get(m.ref));
      else if (m.role === 'inner') innerWays.push(envIdx.ways.get(m.ref));
    }
    const outStitched = stitchWays(outerWays);
    const inStitched = stitchWays(innerWays);
    if (outStitched.openChains.length > 0 || inStitched.openChains.length > 0) mpBroken++;
    mpHoles += inStitched.loops.length;

    const epsEnv = (cls.kind === 'building' || cls.kind === 'grandstand') ? 0.8 : 2.0;
    for (const ringIds of outStitched.loops) {
      const pts = projectRing(ringIds, envIdx.nodes, lon0, lat0);
      rawEnvVerts += pts.length;
      const clipped = clipPolygon(pts, bounds);
      if (clipped.length < 3) continue;
      const simp = roundIntPts(rdp([...clipped, clipped[0]], epsEnv).slice(0, -1));
      if (simp.length < 3) continue;
      simpEnvVerts += simp.length;

      const holes = [];
      for (const hIds of inStitched.loops) {
        const hPts = projectRing(hIds, envIdx.nodes, lon0, lat0);
        rawEnvVerts += hPts.length;
        const hClip = clipPolygon(hPts, bounds);
        if (hClip.length < 3) continue;
        const hSimp = roundIntPts(rdp([...hClip, hClip[0]], epsEnv).slice(0, -1));
        if (hSimp.length >= 3) {
          simpEnvVerts += hSimp.length;
          holes.push(hSimp);
        }
      }
      features.push({ kind: cls.kind, z: cls.z, outer: simp, ...(holes.length ? { holes } : {}) });
    }
  }

  for (const way of envIdx.ways.values()) {
    if (consumedWayIds.has(way.id)) continue;
    const cls = classifyEnv(way.tags);
    if (!cls) continue;
    const pts = projectRing(way.nodes || [], envIdx.nodes, lon0, lat0);
    if (pts.length < 2) continue;
    rawEnvVerts += pts.length;

    if (cls.geom === 'polygon') {
      const clipped = clipPolygon(pts, bounds);
      if (clipped.length < 3) continue;
      const epsEnv = (cls.kind === 'building' || cls.kind === 'grandstand') ? 0.8 : 2.0;
      const simp = roundIntPts(rdp([...clipped, clipped[0]], epsEnv).slice(0, -1));
      if (simp.length < 3) continue;
      simpEnvVerts += simp.length;
      features.push({ kind: cls.kind, z: cls.z, outer: simp });
    } else {
      const simp = roundIntPts(rdp(pts, 1.5));
      if (simp.length < 2) continue;
      simpEnvVerts += simp.length;
      features.push({ kind: cls.kind, z: cls.z, line: simp });
    }
  }

  features.sort((a, b) => a.z - b.z);
  return { features, stats: { mpTotal, mpHoles, mpBroken, rawEnvVerts, simpEnvVerts } };
}

function pointToClosedPolylineDist(pt, poly) {
  let minD = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / l2));
    const d = Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
    if (d < minD) minD = d;
  }
  return minD;
}

export function pruneEnvironment(features, trackPts, { minBuildingArea = 40, farFieldDist = 120 } = {}) {
  return features.filter(f => {
    if (f.outer) {
      if (f.outer.length < 3) return false;
      const area = polyArea(f.outer);
      if (area < 1) return false;
      if (f.kind === 'building' && area < minBuildingArea && trackPts?.length >= 2) {
        let cx = 0, cy = 0;
        for (const [x, y] of f.outer) { cx += x; cy += y; }
        cx /= f.outer.length;
        cy /= f.outer.length;
        if (pointToClosedPolylineDist([cx, cy], trackPts) > farFieldDist) return false;
      }
      return true;
    }
    if (f.line) return f.line.length >= 2;
    return false;
  });
}

async function fetchRelationFull(cacheDir, cacheKey, relId, refresh = false) {
  mkdirSync(cacheDir, { recursive: true });
  const cachePath = join(cacheDir, `${cacheKey}.json`);
  if (!refresh && existsSync(cachePath)) {
    return JSON.parse(readFileSync(cachePath, 'utf8'));
  }
  const res = await fetch(`https://api.openstreetmap.org/api/0.6/relation/${relId}/full.json`, {
    headers: { 'User-Agent': 'Redline-OSM-Importer/1.0' },
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from OSM relation/${relId}/full.json`);
  const data = await res.json();
  writeFileSync(cachePath, JSON.stringify(data), 'utf8');
  return data;
}

async function processVenue(v, opts) {
  const [s, w, n, e] = v.bbox;
  const relId = opts.relId ?? v.rel ?? null;
  const layout = opts.layout ?? v.layout ?? null;
  const trackQuery = `[out:json][timeout:45];(way["highway"="raceway"](${s},${w},${n},${e});relation["type"="circuit"](${s},${w},${n},${e});relation["highway"="raceway"](${s},${w},${n},${e});relation["route"="raceway"](${s},${w},${n},${e});relation["type"="route"]["sport"="motor"](${s},${w},${n},${e});way["sport"="karting"](${s},${w},${n},${e});way["leisure"="track"]["sport"~"kart|motor"](${s},${w},${n},${e}););(._;>;);out body;`;
  const trackData = relId != null
    ? await fetchRelationFull(opts.cacheDir, `raw-${v.id}-track`, relId, opts.refresh)
    : await fetchOverpass(opts.cacheDir, `raw-${v.id}-track`, trackQuery, opts.refresh);
  const idx = indexElements(trackData);
  const { ways: selectedWays, selectionSource, chosenRel } = selectTrackWays(idx, {
    relId,
    layout,
    discipline: v.discipline,
  });

  const { loop, lengthM, candidateCount } = extractPrimaryLoopFromGraph(selectedWays, idx.nodes);
  if (!loop) throw new Error(`Could not extract closed loop for ${v.id}`);

  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const id of loop) {
    const nd = idx.nodes.get(id);
    if (!nd) continue;
    minLat = Math.min(minLat, nd.lat); maxLat = Math.max(maxLat, nd.lat);
    minLon = Math.min(minLon, nd.lon); maxLon = Math.max(maxLon, nd.lon);
  }
  const lat0 = (minLat + maxLat) / 2;
  const lon0 = (minLon + maxLon) / 2;
  const rawPts = projectRing(loop, idx.nodes, lon0, lat0);
  const eps = v.discipline === 'kart' ? 0.5 : 1.0;
  const simpPts = roundPts(rdp([...rawPts, rawPts[0]], eps).slice(0, -1));

  const primaryTags = chosenRel?.tags || selectedWays[0]?.tags || {};
  const trackObj = {
    id: v.id,
    name: v.name,
    discipline: v.discipline,
    selectionSource,
    widthM: parseWidth(primaryTags, v.discipline),
    surface: primaryTags.surface || 'asphalt',
    lengthM: Math.round(lengthM),
    rawVertices: rawPts.length,
    simplifiedVertices: simpPts.length,
    minTurningRadiusM: minTurningRadius(rawPts),
    points: simpPts,
  };

  const padLat = v.envPad / 110540;
  const padLon = v.envPad / (Math.cos(lat0 * Math.PI / 180) * 111320);
  const es = (minLat - padLat).toFixed(6), ew = (minLon - padLon).toFixed(6);
  const en = (maxLat + padLat).toFixed(6), ee = (maxLon + padLon).toFixed(6);

  const envQuery = `[out:json][timeout:45];(way["natural"~"wood|water|sand|scree|gravel|scrub|heath|wetland|grassland"](${es},${ew},${en},${ee});relation["natural"~"wood|water|sand|scree|gravel|scrub|heath|wetland|grassland"](${es},${ew},${en},${ee});way["landuse"~"forest|grass|meadow|farmland|farmyard|recreation_ground|residential|industrial|commercial|construction|quarry"](${es},${ew},${en},${ee});relation["landuse"~"forest|grass|meadow|farmland|farmyard|recreation_ground|residential|industrial|commercial|construction|quarry"](${es},${ew},${en},${ee});way["leisure"~"pitch|park|golf_course|bleachers|stadium"](${es},${ew},${en},${ee});relation["leisure"~"pitch|park|golf_course|bleachers|stadium"](${es},${ew},${en},${ee});way["building"](${es},${ew},${en},${ee});relation["building"](${es},${ew},${en},${ee});way["amenity"="parking"](${es},${ew},${en},${ee});relation["amenity"="parking"](${es},${ew},${en},${ee});way["highway"="service"](${es},${ew},${en},${ee});way["barrier"~"wall|fence|tire_barrier|guard_rail|retaining_wall"](${es},${ew},${en},${ee}););(._;>;);out body;`;
  const envData = await fetchOverpass(opts.cacheDir, `raw-${v.id}-env`, envQuery, opts.refresh);
  const envIdx = indexElements(envData);

  const kx = Math.cos(lat0 * Math.PI / 180) * 111320;
  const ky = 110540;
  const bounds = [
    (Number(ew) - lon0) * kx,
    -(Number(en) - lat0) * ky,
    (Number(ee) - lon0) * kx,
    -(Number(es) - lat0) * ky,
  ];
  const bboxArea = (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]);

  const { features: rawFeatures, stats } = assembleEnvironment(envIdx, lon0, lat0, bounds);
  const features = pruneEnvironment(rawFeatures, simpPts);

  const counts = {};
  let totalPolyArea = 0;
  for (const f of features) {
    counts[f.kind] = (counts[f.kind] || 0) + 1;
    if (f.outer) totalPolyArea += polyArea(f.outer);
  }

  const outJson = {
    venue: v.id,
    bounds: bounds.map(x => Math.round(x)),
    baseTerrain: 'grass',
    track: trackObj,
    environment: features,
  };
  const serialized = JSON.stringify(outJson);
  if (!opts.dryRun) {
    mkdirSync(opts.outDir, { recursive: true });
    writeFileSync(join(opts.outDir, `${v.id}.json`), serialized, 'utf8');
  }

  console.log(`\n=== ${v.name} (${v.discipline}) ===`);
  console.log(`Track: ${trackObj.lengthM} m | width=${trackObj.widthM} m | surface=${trackObj.surface} | source=${selectionSource}`);
  console.log(`Vertices: ${trackObj.rawVertices} -> ${trackObj.simplifiedVertices} | minTurnRadius=${trackObj.minTurningRadiusM} m | loopCandidates=${candidateCount}`);
  console.log(`Env features: ${rawFeatures.length} -> ${features.length} | multipolygons=${stats.mpTotal} (holes=${stats.mpHoles}, broken=${stats.mpBroken})`);
  console.log(`Env vertices: ${stats.rawEnvVerts} -> ${stats.simpEnvVerts} | area=${Math.round((totalPolyArea / bboxArea) * 100)}% | JSON size: ${(serialized.length / 1024).toFixed(1)} KB${opts.dryRun ? ' (dry-run)' : ''}`);
  console.log(`Layer counts:`, counts);
}

function parseArgs(argv) {
  const opts = {
    venues: [],
    relId: null,
    layout: null,
    outDir: 'data/tracks',
    cacheDir: '.cache/osm',
    refresh: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--venue' && argv[i + 1]) opts.venues.push(argv[++i]);
    else if (a === '--rel' && argv[i + 1]) opts.relId = Number(argv[++i]);
    else if (a === '--layout' && argv[i + 1]) opts.layout = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.outDir = argv[++i];
    else if (a === '--cache' && argv[i + 1]) opts.cacheDir = argv[++i];
    else if (a === '--refresh') opts.refresh = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node tools/import-osm.mjs [--venue <id>] [--rel <id>] [--layout <regex>] [--out <dir>] [--cache <dir>] [--refresh] [--dry-run]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = opts.venues.length > 0
    ? opts.venues.map(id => {
        const found = VENUES.find(v => v.id === id);
        if (!found) {
          console.error(`Unknown venue "${id}". Valid venues: ${VENUES.map(v => v.id).join(', ')}`);
          process.exit(1);
        }
        return found;
      })
    : VENUES;

  for (const v of selected) {
    await processVenue(v, opts);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
