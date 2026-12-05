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

function hash2(x, y) {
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

function inPoly(x, y, outer, holes) {
  if (!outer || outer.length < 3 || !inRing(x, y, outer)) return false;
  if (holes) for (const h of holes) if (inRing(x, y, h)) return false;
  return true;
}

function bboxOfPoints(pts) {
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

function traceRing(g, ring, k, ox, oy) {
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i][0] * k + ox, y = ring[i][1] * k + oy;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.closePath();
}

function tracePoly(g, f, k, ox, oy) {
  g.beginPath();
  traceRing(g, f.outer, k, ox, oy);
  if (f.holes) for (const h of f.holes) traceRing(g, h, k, ox, oy);
}

function traceLine(g, line, k, ox, oy) {
  g.beginPath();
  for (let i = 0; i < line.length; i++) {
    const x = line[i][0] * k + ox, y = line[i][1] * k + oy;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
}

export function makePatterns(g) {
  const empty = { asphalt: null, grass: null, gravel: null };
  if (typeof document === 'undefined' || !g || typeof g.createPattern !== 'function') return empty;
  try {
    const makeTile = (paintFn) => {
      const cv = document.createElement('canvas');
      cv.width = 64;
      cv.height = 64;
      const ctx = cv.getContext && cv.getContext('2d');
      if (!ctx) return null;
      paintFn(ctx);
      return g.createPattern(cv, 'repeat') || null;
    };

    const asphalt = makeTile((ctx) => {
      for (let y = 0; y < 64; y += 2) {
        for (let x = 0; x < 64; x += 2) {
          const n = hash2(x + 11, y + 29);
          if (n > 0.72) {
            ctx.fillStyle = 'rgba(255,255,255,0.035)';
            ctx.fillRect(x, y, 2, 2);
          } else if (n < 0.25) {
            ctx.fillStyle = 'rgba(0,0,0,0.06)';
            ctx.fillRect(x, y, 2, 2);
          }
        }
      }
    });

    const grass = makeTile((ctx) => {
      for (let y = 0; y < 64; y += 4) {
        for (let x = 0; x < 64; x += 4) {
          const n = hash2(x + 71, y + 13);
          if (n > 0.68) {
            ctx.fillStyle = 'rgba(255,255,255,0.04)';
            ctx.fillRect(x, y, 3, 2);
          } else if (n < 0.28) {
            ctx.fillStyle = 'rgba(0,0,0,0.045)';
            ctx.fillRect(x, y, 2, 3);
          }
        }
      }
    });

    const gravel = makeTile((ctx) => {
      for (let y = 0; y < 64; y += 3) {
        for (let x = 0; x < 64; x += 3) {
          const n = hash2(x + 101, y + 47);
          if (n > 0.7) {
            ctx.fillStyle = 'rgba(255,250,235,0.10)';
            ctx.fillRect(x, y, 2, 2);
          } else if (n < 0.26) {
            ctx.fillStyle = 'rgba(60,45,25,0.10)';
            ctx.fillRect(x, y, 2, 2);
          }
        }
      }
    });

    return { asphalt, grass, gravel };
  } catch {
    return empty;
  }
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

function computePebbles(f, bbox) {
  const pebbles = [];
  const area = Math.max(1, (bbox.maxX - bbox.minX) * (bbox.maxY - bbox.minY));
  const step = Math.max(3, Math.sqrt(area / 320));
  const x0 = Math.floor(bbox.minX / step);
  const x1 = Math.ceil(bbox.maxX / step);
  const y0 = Math.floor(bbox.minY / step);
  const y1 = Math.ceil(bbox.maxY / step);
  for (let iy = y0; iy <= y1 && pebbles.length < 350; iy++) {
    for (let ix = x0; ix <= x1 && pebbles.length < 350; ix++) {
      const wx = (ix + 0.15 + hash2(ix + 5, iy + 9) * 0.7) * step;
      const wy = (iy + 0.15 + hash2(ix + 29, iy + 43) * 0.7) * step;
      if (!inPoly(wx, wy, f.outer, f.holes)) continue;
      const light = hash2(ix + 23, iy + 41) < 0.5;
      pebbles.push({ wx, wy, light });
    }
  }
  return pebbles;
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
  const uStep = 3.2;
  const vStep = 2.6;
  for (let v = vMin + 1.2; v < vMax - 0.8 && spectators.length < 280; v += vStep) {
    for (let u = uMin + 1.2; u < uMax - 0.8 && spectators.length < 280; u += uStep) {
      const iu = Math.round(u * 10), iv = Math.round(v * 10);
      if (hash2(iu, iv) < 0.35) continue;
      const jx = (hash2(iu + 7, iv + 13) - 0.5) * 1.4;
      const jy = (hash2(iu + 19, iv + 29) - 0.5) * 1.1;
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

function computeBuilding(bbox) {
  const w = bbox.maxX - bbox.minX;
  const h = bbox.maxY - bbox.minY;
  const area = w * h;
  let ridge = null;
  if (area > 180) {
    if (w >= h) {
      const cy = (bbox.minY + bbox.maxY) * 0.5;
      ridge = [[bbox.minX + w * 0.14, cy], [bbox.maxX - w * 0.14, cy]];
    } else {
      const cx = (bbox.minX + bbox.maxX) * 0.5;
      ridge = [[cx, bbox.minY + h * 0.14], [cx, bbox.maxY - h * 0.14]];
    }
  }
  return { area, ridge };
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
    let trees = null, pebbles = null, gs = null, bldg = null;
    if (f.outer) {
      if (kind === 'forest') trees = computeTrees(f, bbox);
      else if (kind === 'gravel') pebbles = computePebbles(f, bbox);
      else if (kind === 'grandstand') gs = computeGrandstand(f);
      else if (kind === 'building') bldg = computeBuilding(bbox);
    }
    cache.push({ f, kind, z, bbox, trees, pebbles, gs, bldg });
  }
  return cache;
}

function intersectsRect(bbox, vMinX, vMinY, vMaxX, vMaxY) {
  if (vMinX === -Infinity) return true;
  return !(bbox.maxX < vMinX || bbox.minX > vMaxX || bbox.maxY < vMinY || bbox.minY > vMaxY);
}

export function paintEnv(g, envCache, theme, patterns, k, ox, oy, zoom = 1, viewRect = null) {
  if (!Array.isArray(envCache) || !envCache.length) return;
  const scale = k * zoom;
  let vMinX = -Infinity, vMinY = -Infinity, vMaxX = Infinity, vMaxY = Infinity;
  if (Array.isArray(viewRect)) {
    vMinX = viewRect[0]; vMinY = viewRect[1]; vMaxX = viewRect[2]; vMaxY = viewRect[3];
  } else if (viewRect && Number.isFinite(viewRect.minX)) {
    vMinX = viewRect.minX; vMinY = viewRect.minY; vMaxX = viewRect.maxX; vMaxY = viewRect.maxY;
  }

  for (let i = 0; i < envCache.length; i++) {
    const item = envCache[i];
    if (!intersectsRect(item.bbox, vMinX, vMinY, vMaxX, vMaxY)) continue;
    const { f, kind } = item;

    if (f.outer) {
      if (kind === 'building') {
        const shX = SUN.dx * 9 * k, shY = SUN.dy * 9 * k;
        g.save();
        g.translate(shX, shY);
        tracePoly(g, f, k, ox, oy);
        g.fillStyle = theme.shadow;
        g.fill('evenodd');
        g.restore();

        tracePoly(g, f, k, ox, oy);
        g.fillStyle = theme.building;
        g.fill('evenodd');
        g.strokeStyle = theme.buildingRim;
        g.lineWidth = Math.max(1, 1.4 * k * 0.25);
        g.stroke();

        if (item.bldg && item.bldg.ridge && scale > 0.35) {
          const [[x0, y0], [x1, y1]] = item.bldg.ridge;
          g.beginPath();
          g.moveTo(x0 * k + ox, y0 * k + oy);
          g.lineTo(x1 * k + ox, y1 * k + oy);
          g.strokeStyle = theme.buildingRoof || theme.buildingRim;
          g.lineWidth = Math.max(1, 1.5 / zoom);
          g.stroke();
        }
      } else if (kind === 'grandstand') {
        const shX = SUN.dx * 12 * k, shY = SUN.dy * 12 * k;
        g.save();
        g.translate(shX, shY);
        tracePoly(g, f, k, ox, oy);
        g.fillStyle = theme.shadow;
        g.fill('evenodd');
        g.restore();

        tracePoly(g, f, k, ox, oy);
        g.fillStyle = theme.grandstand;
        g.fill('evenodd');
        g.strokeStyle = theme.grandstandRim;
        g.lineWidth = Math.max(1, 1.2 / zoom);
        g.stroke();

        if (item.gs) {
          g.save();
          tracePoly(g, f, k, ox, oy);
          g.clip('evenodd');
          const { ux, uy, vx, vy, uMin, uMax, vMin, vMax, spectators } = item.gs;
          g.strokeStyle = 'rgba(255,255,255,.14)';
          g.lineWidth = Math.max(0.8, 1.1 / zoom);
          const step = Math.max(2.4, (vMax - vMin) / 6);
          g.beginPath();
          for (let v = vMin + step * 0.5; v < vMax; v += step) {
            const x0 = (uMin * ux + v * vx) * k + ox;
            const y0 = (uMin * uy + v * vy) * k + oy;
            const x1 = (uMax * ux + v * vx) * k + ox;
            const y1 = (uMax * uy + v * vy) * k + oy;
            g.moveTo(x0, y0);
            g.lineTo(x1, y1);
          }
          g.stroke();

          if (scale > 0.25 && spectators.length) {
            const dotR = Math.max(1.1, 1.1 * k);
            for (let s = 0; s < spectators.length; s++) {
              const sp = spectators[s];
              g.fillStyle = sp.col;
              g.beginPath();
              g.arc(sp.wx * k + ox, sp.wy * k + oy, dotR, 0, Math.PI * 2);
              g.fill();
            }
          }
          g.restore();
        }
      } else if (kind === 'forest') {
        tracePoly(g, f, k, ox, oy);
        g.fillStyle = theme.forest;
        g.fill('evenodd');

        if (item.trees && item.trees.length) {
          const shOffX = SUN.dx * 2.5 * k;
          const shOffY = SUN.dy * 2.5 * k;
          const hiOffX = -SUN.dx * 0.28;
          const hiOffY = -SUN.dy * 0.28;
          for (let t = 0; t < item.trees.length; t++) {
            const tr = item.trees[t];
            if (tr.wx + tr.r < vMinX || tr.wx - tr.r > vMaxX || tr.wy + tr.r < vMinY || tr.wy - tr.r > vMaxY) continue;
            const sx = tr.wx * k + ox;
            const sy = tr.wy * k + oy;
            const r = Math.max(1.5 / zoom, tr.r * k);

            g.fillStyle = theme.shadow;
            g.beginPath();
            g.arc(sx + shOffX, sy + shOffY, r * 0.95, 0, Math.PI * 2);
            g.fill();

            g.fillStyle = theme.canopy[tr.ci % theme.canopy.length];
            g.beginPath();
            g.arc(sx, sy, r, 0, Math.PI * 2);
            g.fill();

            g.fillStyle = theme.canopyHi[tr.ci % theme.canopyHi.length];
            g.beginPath();
            g.arc(sx + r * hiOffX, sy + r * hiOffY, r * 0.56, 0, Math.PI * 2);
            g.fill();
          }
        }
      } else if (kind === 'water') {
        tracePoly(g, f, k, ox, oy);
        g.fillStyle = theme.water;
        g.fill('evenodd');
        g.strokeStyle = theme.waterRim;
        g.lineWidth = Math.max(1.2, 2.2 * k);
        g.stroke();

        g.save();
        tracePoly(g, f, k, ox, oy);
        g.clip('evenodd');
        g.strokeStyle = 'rgba(255,255,255,0.16)';
        g.lineWidth = Math.max(1, 1.4 / zoom);
        const { minX, minY, maxX, maxY } = item.bbox;
        const step = Math.max(14, (maxX - minX + maxY - minY) / 14);
        g.beginPath();
        for (let d = minX - (maxY - minY); d < maxX; d += step) {
          g.moveTo(d * k + ox, minY * k + oy);
          g.lineTo((d + (maxY - minY) * 0.65) * k + ox, maxY * k + oy);
        }
        g.stroke();
        g.restore();
      } else if (kind === 'gravel') {
        tracePoly(g, f, k, ox, oy);
        g.fillStyle = theme.gravel;
        g.fill('evenodd');
        if (patterns && patterns.gravel) {
          g.fillStyle = patterns.gravel;
          g.fill('evenodd');
        }
        if (item.pebbles && item.pebbles.length) {
          const pr = Math.max(0.9 / zoom, 0.9 * k);
          for (let p = 0; p < item.pebbles.length; p++) {
            const pb = item.pebbles[p];
            if (pb.wx < vMinX || pb.wx > vMaxX || pb.wy < vMinY || pb.wy > vMaxY) continue;
            g.fillStyle = pb.light ? theme.gravelLight : theme.gravelDark;
            g.fillRect(pb.wx * k + ox, pb.wy * k + oy, pr, pr);
          }
        }
      } else {
        tracePoly(g, f, k, ox, oy);
        g.fillStyle = theme[kind] || theme.grass;
        g.fill('evenodd');
      }
    } else if (f.line && f.line.length >= 2) {
      if (kind === 'barrier') {
        g.save();
        g.translate(SUN.dx * 1.5 * k, SUN.dy * 1.5 * k);
        traceLine(g, f.line, k, ox, oy);
        g.strokeStyle = theme.shadow;
        g.lineWidth = Math.max(1.5, 2.2 * k);
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.stroke();
        g.restore();

        traceLine(g, f.line, k, ox, oy);
        g.strokeStyle = theme.barrier;
        g.lineWidth = Math.max(1.2, 1.8 * k);
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.stroke();
      } else {
        traceLine(g, f.line, k, ox, oy);
        g.strokeStyle = theme.serviceRoad;
        g.lineWidth = Math.max(1.5, 4.0 * k);
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.stroke();
      }
    }
  }
}
