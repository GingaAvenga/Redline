export const SUN = { dx: 0.65, dy: 0.76 };

const MEDITERRANEAN = new Set(['monza', 'monaco', 'southgarda']);
const LUSH_GREEN = new Set(['spa', 'silverstone', 'lemans', 'suzuka', 'roadamerica', 'newcastle']);
const COASTAL_STREET = new Set(['longbeach']);
const AMERICAN_SPEEDWAY = new Set(['daytona', 'daytonarc', 'talladega', 'indy', 'bristol', 'iowa', 'martinsville', 'sebring']);

const SPECTATOR_COLS = ['#e05252', '#4a90d9', '#f2c94c', '#f2f2f2', '#56ccf2', '#eb8c34'];

export function themeFor(track) {
  const id = String(track?.id || '').toLowerCase();
  if (MEDITERRANEAN.has(id)) {
    return {
      bg: '#8fa868',
      stripe: '#859e5f',
      farmland: '#b7b973',
      grass: '#86a65a',
      forest: '#4b6b3c',
      canopy: ['#476c39', '#567c44', '#3c5c30'],
      canopyHi: ['#6a9454', '#79a462', '#5b8248'],
      water: '#2b88c8',
      waterRim: '#8fd0f2',
      gravel: '#dcc69e',
      gravelLight: '#ecdcba',
      gravelDark: '#b89f74',
      paddock: '#c8c4b8',
      serviceRoad: '#787670',
      building: '#dfd5c5',
      buildingRim: '#f4ede1',
      buildingRoof: '#c87355',
      grandstand: '#c7bcae',
      grandstandRim: '#e5ddd1',
      barrier: '#e6e8ec',
      asphalt: '#2f343c',
      runoff: '#a5aab2',
      kerbA: '#d93832',
      kerbB: '#f4f6f8',
      shadow: 'rgba(18, 22, 28, 0.24)',
    };
  }
  if (COASTAL_STREET.has(id)) {
    return {
      bg: '#9ea59e',
      stripe: '#939b93',
      farmland: '#99ab87',
      grass: '#74a162',
      forest: '#3d693e',
      canopy: ['#3b6a3d', '#497a49', '#2f5832'],
      canopyHi: ['#5d925c', '#6da36b', '#4d7f4e'],
      water: '#2694d4',
      waterRim: '#9be0ff',
      gravel: '#d5c7ad',
      gravelLight: '#e7dcc6',
      gravelDark: '#b0a288',
      paddock: '#cbc8c0',
      serviceRoad: '#6a7078',
      building: '#d8d4cc',
      buildingRim: '#f0ece4',
      buildingRoof: '#b9b4aa',
      grandstand: '#b4bcc4',
      grandstandRim: '#dce2e8',
      barrier: '#eef2f6',
      asphalt: '#2f343c',
      runoff: '#9ba2aa',
      kerbA: '#d63e38',
      kerbB: '#f4f6f8',
      shadow: 'rgba(16, 20, 26, 0.25)',
    };
  }
  if (AMERICAN_SPEEDWAY.has(id)) {
    return {
      bg: '#6d9c54',
      stripe: '#64924c',
      farmland: '#8fa661',
      grass: '#5fa44d',
      forest: '#346134',
      canopy: ['#326033', '#3e703e', '#285129'],
      canopyHi: ['#538951', '#62995f', '#457644'],
      water: '#2f82c4',
      waterRim: '#8bc8ef',
      gravel: '#d4c3a3',
      gravelLight: '#e5d8bd',
      gravelDark: '#ae9d7e',
      paddock: '#c8ccd0',
      serviceRoad: '#6e737a',
      building: '#cfd4da',
      buildingRim: '#eceff2',
      buildingRoof: '#aeb6bf',
      grandstand: '#aeb7c2',
      grandstandRim: '#d9e0e8',
      barrier: '#eef1f4',
      asphalt: '#2f343c',
      runoff: '#a0a6ae',
      kerbA: '#d93832',
      kerbB: '#f5f7fa',
      shadow: 'rgba(14, 18, 24, 0.25)',
    };
  }
  if (LUSH_GREEN.has(id) || true) {
    return {
      bg: '#6d9756',
      stripe: '#648d4e',
      farmland: '#8ba361',
      grass: '#699950',
      forest: '#315932',
      canopy: ['#2e5b31', '#3b6c3c', '#254a28'],
      canopyHi: ['#4f834f', '#5e945d', '#417042'],
      water: '#2b7cb8',
      waterRim: '#84c2ea',
      gravel: '#d3c19e',
      gravelLight: '#e4d5b6',
      gravelDark: '#ad9b79',
      paddock: '#c5c9cc',
      serviceRoad: '#696e75',
      building: '#ced3d8',
      buildingRim: '#eaedf0',
      buildingRoof: '#a7b0b8',
      grandstand: '#aab2bc',
      grandstandRim: '#d4dbe2',
      barrier: '#ebeff2',
      asphalt: '#2f343c',
      runoff: '#9da3ab',
      kerbA: '#d63630',
      kerbB: '#f4f6f8',
      shadow: 'rgba(14, 18, 24, 0.25)',
    };
  }
}

export function hash2(x, y) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function inPoly(x, y, outer, holes) {
  if (!outer || outer.length < 3 || !inRing(x, y, outer)) return false;
  if (holes) for (const h of holes) if (inRing(x, y, h)) return false;
  return true;
}

export function bboxOfPoints(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i][0], y = pts[i][1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function computeTrees(f, bbox) {
  const trees = [];
  const area = Math.max(1, (bbox.maxX - bbox.minX) * (bbox.maxY - bbox.minY));
  const step = Math.max(8, Math.sqrt(area / 420));
  const x0 = Math.floor(bbox.minX / step);
  const x1 = Math.ceil(bbox.maxX / step);
  const y0 = Math.floor(bbox.minY / step);
  const y1 = Math.ceil(bbox.maxY / step);
  for (let iy = y0; iy <= y1 && trees.length < 450; iy++) {
    for (let ix = x0; ix <= x1 && trees.length < 450; ix++) {
      const wx = (ix + 0.15 + hash2(ix, iy) * 0.7) * step;
      const wy = (iy + 0.15 + hash2(ix + 17, iy + 31) * 0.7) * step;
      if (!inPoly(wx, wy, f.outer, f.holes)) continue;
      const ci = Math.floor(hash2(ix + 11, iy + 7) * 3);
      const r = (0.36 + hash2(ix + 53, iy + 97) * 0.28) * step;
      trees.push({ wx, wy, r, ci });
    }
  }
  return trees;
}

function computeGrandstand(f) {
  const ring = f.outer;
  if (!ring || ring.length < 3) return null;
  let bestLen = -1;
  let ux = 1, uy = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len > bestLen && len > 1e-6) {
      bestLen = len;
      ux = dx / len;
      uy = dy / len;
    }
  }
  const vx = -uy, vy = ux;
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const u = ring[i][0] * ux + ring[i][1] * uy;
    const v = ring[i][0] * vx + ring[i][1] * vy;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }

  const spectators = [];
  // Keep rows across the full stand, including very long oval bleachers.
  const spacing = Math.max(1, Math.sqrt((uMax - uMin) * (vMax - vMin) / 550));
  const uStep = 1.18 * spacing;
  const vStep = 1.32 * spacing;
  for (let v = vMin + 1.2; v < vMax - 0.8 && spectators.length < 280; v += vStep) {
    for (let u = uMin + 1.2; u < uMax - 0.8 && spectators.length < 280; u += uStep) {
      const iu = Math.round(u * 10), iv = Math.round(v * 10);
      if (hash2(iu, iv) < 0.22) continue;
      const jx = (hash2(iu + 7, iv + 13) - 0.5) * 0.36;
      const jy = (hash2(iu + 19, iv + 29) - 0.5) * 0.4;
      const uu = u + jx, vv = v + jy;
      const wx = uu * ux + vv * vx;
      const wy = uu * uy + vv * vy;
      if (!inPoly(wx, wy, f.outer, f.holes)) continue;
      const col = SPECTATOR_COLS[Math.floor(hash2(iu + 37, iv + 53) * SPECTATOR_COLS.length)];
      spectators.push({ wx, wy, col });
    }
  }
  return { ux, uy, vx, vy, uMin, uMax, vMin, vMax, spectators };
}

export function buildEnvCache(env) {
  if (!Array.isArray(env) || !env.length) return [];
  const sorted = [...env].sort((a, b) => (a.z || 0) - (b.z || 0));
  const cache = [];
  for (let i = 0; i < sorted.length; i++) {
    const f = sorted[i];
    const kind = f.kind || 'grass';
    const z = f.z || 0;
    const pts = f.outer || f.line;
    if (!pts || !pts.length) continue;
    const bbox = bboxOfPoints(pts);
    let trees = null, gs = null;
    if (f.outer) {
      if (kind === 'forest') trees = computeTrees(f, bbox);
      else if (kind === 'grandstand') gs = computeGrandstand(f);
    }
    cache.push({ f, kind, z, bbox, trees, gs });
  }
  return cache;
}
