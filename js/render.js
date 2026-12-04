// Drawing: circuit view and top-down car art. Reads race state, never changes it.
import { geo, pose } from './geometry.js';

const DARK = '#141518';
const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
const ell = (g, x, y, rx, ry) => { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, Math.PI * 2); };
const poly = (g, pts) => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); };
const mirror = pts => pts.map(([x, y]) => [x, -y]);
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  return 'rgb(' + [n >> 16, (n >> 8) & 255, n & 255].map(v => Math.round(v * f)).join(',') + ')';
}

const ENV_FILL = {
  farmland: '#1c261b',
  grass: '#1b2b20',
  forest: '#132217',
  water: '#142a3a',
  gravel: '#5c5548',
  asphalt_paddock: '#2a2e35',
  building: '#323740',
  grandstand: '#3d434f',
};
const ENV_OUTLINE = {
  water: ['#1e3d52', 1.2],
  building: ['#454c57', 1],
  grandstand: ['#5a6270', 1],
  asphalt_paddock: ['rgba(255,255,255,.06)', 1],
};
const CANOPY_COLS = ['#1a3320', '#1f3b25', '#162b1b'];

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
  if (!inRing(x, y, outer)) return false;
  if (holes) for (const h of holes) if (inRing(x, y, h)) return false;
  return true;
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

function bboxOf(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function paintEnv(g, env, k, ox, oy, zoom = 1, viewRect = null) {
  if (!Array.isArray(env) || !env.length) return;
  const sorted = [...env].sort((a, b) => (a.z || 0) - (b.z || 0));
  g.save();
  for (const f of sorted) {
    if (f.line && f.line.length >= 2) {
      if (viewRect) {
        const [bx0, by0, bx1, by1] = bboxOf(f.line);
        if (bx1 < viewRect[0] || bx0 > viewRect[2] || by1 < viewRect[1] || by0 > viewRect[3]) continue;
      }
      g.beginPath();
      for (let i = 0; i < f.line.length; i++) {
        const x = f.line[i][0] * k + ox, y = f.line[i][1] * k + oy;
        i ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      if (f.kind === 'service_road') {
        g.strokeStyle = '#2d3138';
        g.lineWidth = Math.max(1.2 / zoom, 4.5 * k);
        g.lineCap = 'round';
        g.lineJoin = 'round';
      } else {
        g.strokeStyle = '#7c838e';
        g.lineWidth = Math.max(0.4 / zoom, Math.min(3 / zoom, 1.5 * k));
        g.lineCap = 'butt';
        g.lineJoin = 'miter';
      }
      g.stroke();
      continue;
    }
    if (!f.outer || f.outer.length < 3) continue;
    const [minX, minY, maxX, maxY] = bboxOf(f.outer);
    if (viewRect && (maxX < viewRect[0] || minX > viewRect[2] || maxY < viewRect[1] || minY > viewRect[3])) continue;
    tracePoly(g, f, k, ox, oy);
    g.fillStyle = ENV_FILL[f.kind] || '#24292e';
    g.fill('evenodd');
    const out = ENV_OUTLINE[f.kind];
    if (out) {
      g.strokeStyle = out[0];
      g.lineWidth = out[1] === 1.2 ? Math.max(1 / zoom, k * 1.2) : out[1] / zoom;
      g.stroke();
    }
    if (f.kind === 'forest' || f.kind === 'gravel') {
      const isForest = f.kind === 'forest';
      const maxCells = isForest ? 400 : 300;
      let step = isForest ? Math.max(5, 6 / k) : Math.max(3, 4 / k);
      const areaCells = ((maxX - minX) / step) * ((maxY - minY) / step);
      if (areaCells > maxCells) step *= Math.sqrt(areaCells / maxCells);
      const ix0 = Math.floor(minX / step), ix1 = Math.floor(maxX / step);
      const iy0 = Math.floor(minY / step), iy1 = Math.floor(maxY / step);
      const gd = 1.5 / zoom;
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const wx = (ix + 0.15 + hash2(ix, iy) * 0.7) * step;
          const wy = (iy + 0.15 + hash2(ix + 17, iy + 31) * 0.7) * step;
          if (!inPoly(wx, wy, f.outer, f.holes)) continue;
          const sx = wx * k + ox, sy = wy * k + oy;
          if (isForest) {
            const ci = Math.floor(hash2(ix + 11, iy + 7) * CANOPY_COLS.length);
            const r = Math.max(1.5 / zoom, (0.38 + hash2(ix + 53, iy + 97) * 0.28) * step * k);
            g.fillStyle = CANOPY_COLS[ci];
            g.beginPath();
            g.arc(sx, sy, r, 0, Math.PI * 2);
            g.fill();
          } else {
            g.fillStyle = hash2(ix + 23, iy + 41) < 0.5 ? 'rgba(255,248,230,.18)' : 'rgba(20,16,12,.22)';
            g.fillRect(sx, sy, gd, gd);
          }
        }
      }
    } else if (f.kind === 'grandstand') {
      let bestLen = 0, ux = 1, uy = 0;
      for (let i = 0; i < f.outer.length; i++) {
        const a = f.outer[i], b = f.outer[(i + 1) % f.outer.length];
        const dx = (b[0] - a[0]) * k, dy = (b[1] - a[1]) * k;
        const len = Math.hypot(dx, dy);
        if (len > bestLen) { bestLen = len; ux = dx / len; uy = dy / len; }
      }
      const vx = -uy, vy = ux;
      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
      for (const [px, py] of f.outer) {
        const sx = px * k + ox, sy = py * k + oy;
        const u = sx * ux + sy * uy, v = sx * vx + sy * vy;
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }
      const tierStep = Math.max(3, (vMax - vMin) / 5);
      g.save();
      tracePoly(g, f, k, ox, oy);
      g.clip('evenodd');
      g.strokeStyle = 'rgba(255,255,255,.14)';
      g.lineWidth = 1 / zoom;
      for (let v = vMin + tierStep; v < vMax - 1; v += tierStep) {
        g.beginPath();
        g.moveTo(uMin * ux + v * vx, uMin * uy + v * vy);
        g.lineTo(uMax * ux + v * vx, uMax * uy + v * vy);
        g.stroke();
      }
      g.restore();
    }
  }
  g.restore();
}

import { CAR } from './data.js';

// Car centred on the origin, nose pointing +x.
export function drawCar(g, kind, L, c1, c2, num) {
  const W = L * ((CAR[kind] || {}).w || .45), sh = L * .04, cr = W * .06;
  g.fillStyle = 'rgba(0,0,0,.35)'; rr(g, -L / 2 + sh, -W / 2 + sh, L, W, W * .3); g.fill();
  if (kind === 'kart') {
    g.fillStyle = DARK;
    for (const [x, y] of [[L * .3, -W * .4], [L * .3, W * .4], [-L * .3, -W * .4], [-L * .3, W * .4]]) { rr(g, x - L * .1, y - W * .11, L * .2, W * .22, cr); g.fill(); }
    g.fillStyle = '#8a8f98'; g.fillRect(-L * .42, -W * .3, L * .84, W * .06); g.fillRect(-L * .42, W * .24, L * .84, W * .06);
    g.fillStyle = c1; rr(g, L * .3, -W * .28, L * .2, W * .56, W * .12); g.fill();
    rr(g, -L * .18, -W * .42, L * .34, W * .16, W * .06); g.fill(); rr(g, -L * .18, W * .26, L * .34, W * .16, W * .06); g.fill();
    g.fillStyle = DARK; rr(g, -L * .22, -W * .17, L * .3, W * .34, W * .1); g.fill();
    g.fillStyle = c2; ell(g, -L * .06, 0, W * .15, W * .15); g.fill();
  } else if (kind === 'formula' || kind === 'gp' || kind === 'indy') {
    g.fillStyle = DARK;
    rr(g, L * .2, -W * .5, L * .15, W * .22, W * .08); g.fill(); rr(g, L * .2, W * .28, L * .15, W * .22, W * .08); g.fill();
    rr(g, -L * .4, -W * .5, L * .18, W * .25, W * .08); g.fill(); rr(g, -L * .4, W * .25, L * .18, W * .25, W * .08); g.fill();
    g.fillStyle = c1;
    poly(g, [[L * .5, -W * .04], [L * .15, -W * .09], [L * .05, -W * .27], [-L * .22, -W * .25], [-L * .42, -W * .12], [-L * .42, W * .12], [-L * .22, W * .25], [L * .05, W * .27], [L * .15, W * .09], [L * .5, W * .04]]); g.fill();
    g.fillStyle = c2; g.fillRect(-L * .2, -W * .23, L * .22, W * .05); g.fillRect(-L * .2, W * .18, L * .22, W * .05);
    g.fillStyle = kind === 'indy' ? c1 : c2; rr(g, L * .43, -W * .5, L * .07, W, cr); g.fill();
    g.fillStyle = kind === 'gp' ? DARK : c2; rr(g, -L * .5, -W * .38, L * .09, W * .76, cr); g.fill();
    g.fillStyle = c2; g.fillRect(-L * .5, -W * .4, L * .09, W * .07); g.fillRect(-L * .5, W * .33, L * .09, W * .07);
    g.fillStyle = DARK; ell(g, -L * .04, 0, L * .09, W * .09); g.fill();
    g.fillStyle = c2; ell(g, -L * .05, 0, W * .075, W * .075); g.fill();
    if (kind === 'indy') { g.fillStyle = 'rgba(190,225,255,.6)'; ell(g, L * .06, 0, L * .035, W * .15); g.fill(); }
    else { g.strokeStyle = '#2a2a2a'; g.lineWidth = W * .04; ell(g, -L * .04, 0, L * .075, W * .12); g.stroke(); g.beginPath(); g.moveTo(L * .08, 0); g.lineTo(L * .03, 0); g.stroke(); }
  } else if (kind === 'gt') {
    g.fillStyle = c1; rr(g, -L / 2, -W / 2, L, W, W * .28); g.fill();
    g.fillStyle = c2; g.fillRect(-L * .48, -W * .09, L * .96, W * .18);
    g.fillStyle = 'rgba(15,17,20,.88)';
    poly(g, [[L * .2, -W * .36], [L * .06, -W * .41], [L * .06, W * .41], [L * .2, W * .36]]); g.fill();
    poly(g, [[-L * .14, -W * .34], [-L * .24, -W * .3], [-L * .24, W * .3], [-L * .14, W * .34]]); g.fill();
    g.fillStyle = '#fff2c4'; g.fillRect(L * .44, -W * .42, L * .05, W * .12); g.fillRect(L * .44, W * .3, L * .05, W * .12);
    g.fillStyle = DARK; rr(g, -L * .5, -W * .54, L * .07, W * 1.08, cr); g.fill();
  } else if (kind === 'proto' || kind === 'hyper') {
    const body = [[L * .5, -W * .3], [L * .32, -W * .5], [L * .08, -W * .44], [-L * .24, -W * .5], [-L * .5, -W * .44]];
    g.fillStyle = c1; poly(g, [...body, ...mirror(body).reverse()]); g.fill();
    g.fillStyle = c2;
    const fin = [[L * .46, -W * .33], [L * .32, -W * .47], [L * .18, -W * .43], [L * .3, -W * .3]];
    poly(g, fin); g.fill(); poly(g, mirror(fin)); g.fill();
    g.fillStyle = 'rgba(15,17,20,.9)'; ell(g, L * .06, 0, L * .15, W * .18); g.fill();
    g.strokeStyle = c2; g.lineWidth = W * .07; g.beginPath(); g.moveTo(-L * .08, 0); g.lineTo(-L * .46, 0); g.stroke();
    g.fillStyle = DARK; rr(g, -L * .5, -W * .46, L * .06, W * .92, cr); g.fill();
    if (kind === 'hyper') { g.fillStyle = '#fff'; g.fillRect(L * .465, -W * .26, L * .025, W * .52); }
  } else {
    if (kind === 'truck') {
      g.fillStyle = shade(c1, .7); rr(g, -L / 2, -W / 2, L * .52, W, W * .12); g.fill();
      g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(-L * .46, -W * .38, L * .42, W * .76);
      g.fillStyle = c1; rr(g, -L * .02, -W / 2, L * .52, W, W * .22); g.fill();
    } else { g.fillStyle = c1; rr(g, -L / 2, -W / 2, L, W, W * .2); g.fill(); }
    g.fillStyle = c2; g.fillRect(-L * .46, -W * .5, L * .92, W * .1); g.fillRect(-L * .46, W * .4, L * .92, W * .1);
    g.fillStyle = 'rgba(15,17,20,.88)';
    const ws = kind === 'truck' ? .18 : .1;
    poly(g, [[L * (ws + .14), -W * .37], [L * ws, -W * .41], [L * ws, W * .41], [L * (ws + .14), W * .37]]); g.fill();
    if (kind === 'stock') { poly(g, [[-L * .18, -W * .38], [-L * .28, -W * .35], [-L * .28, W * .35], [-L * .18, W * .38]]); g.fill(); }
    g.fillStyle = '#fff'; rr(g, kind === 'truck' ? L * .02 : -L * .14, -W * .22, L * .13, W * .44, W * .08); g.fill();
    g.fillStyle = DARK; g.fillRect(-L * .5, -W * .46, L * .03, W * .92);
  }
  if (num != null && L >= 60) {
    const roof = kind === 'stock' ? -L * .075 : kind === 'truck' ? L * .085 : null;
    g.save(); g.rotate(Math.PI / 2);
    if (roof != null) { g.fillStyle = '#111'; g.font = `900 ${Math.round(W * .3)}px "Titillium Web",sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(num, 0, -roof); }
    else if (kind === 'gt' || kind === 'proto' || kind === 'hyper') {
      g.fillStyle = '#fff'; ell(g, 0, -L * .3, W * .17, W * .17); g.fill();
      g.fillStyle = '#111'; g.font = `900 ${Math.round(W * .2)}px "Titillium Web",sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(num, 0, -L * .3);
    }
    g.restore();
  }
}

export function makeView(cv) {
  const g = cv.getContext('2d');
  let G = null, T = null, k = 1, ox = 0, oy = 0, tw = 20, W = 1, H = 1, dpr = 1, bg = null, skids = null;
  let parts = [], debris = [], marks = [], rings = [], shake = 0, flashT = 0, fxT = 0;
  let cam = { zoom: 1, panX: 0, panY: 0, follow: false, targetId: 0 }, drag = null;
  // honour the OS "reduce motion" setting: no screen shake or red flash
  let calm = false; try { calm = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { }

  function clampCam() {
    cam.zoom = Math.max(1, Math.min(16, cam.zoom));
    if (cam.zoom <= 1.01) { cam.zoom = 1; cam.panX = 0; cam.panY = 0; }
  }
  function resetCam() { cam.zoom = 1; cam.panX = 0; cam.panY = 0; cam.follow = false; cam.targetId = 0; }
  function setFollow(on) {
    cam.follow = !!on;
    if (cam.follow) {
      const want = Math.max(2.6, Math.min(10, 48 / Math.max(1, tw)));
      if (cam.zoom < want * .7) cam.zoom = want;
      clampCam();
    }
  }
  function setTarget(id) { cam.targetId = id || 0; }
  function zoomBy(f) { cam.zoom *= f; clampCam(); }
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const r = cv.getBoundingClientRect(), mx = e.clientX - r.left - W / 2, my = e.clientY - r.top - H / 2;
    const oldZ = cam.zoom;
    cam.zoom *= e.deltaY < 0 ? 1.18 : 1 / 1.18; clampCam();
    if (!cam.follow && cam.zoom > 1) { const s = cam.zoom / oldZ; cam.panX = mx - (mx - cam.panX) * s; cam.panY = my - (my - cam.panY) * s; }
  }, { passive: false });
  cv.addEventListener('pointerdown', e => { if (e.button === 0) { drag = { x: e.clientX, y: e.clientY, px: cam.panX, py: cam.panY }; cv.setPointerCapture(e.pointerId); } });
  cv.addEventListener('pointermove', e => { if (!drag) return; cam.follow = false; cam.panX = drag.px + (e.clientX - drag.x); cam.panY = drag.py + (e.clientY - drag.y); });
  cv.addEventListener('pointerup', () => { drag = null; });
  cv.addEventListener('dblclick', resetCam);

  function resetFx() {
    parts = []; debris = []; marks = []; rings = []; shake = 0; flashT = 0;
    if (skids) skids.getContext('2d').clearRect(0, 0, skids.width, skids.height);
  }
  function setTrack(t) { if (T !== t) { T = t; G = geo(t); layout(); } }
  function layout() {
    if (!G) return;
    const fig = cv.parentElement;
    W = Math.max(1, fig.clientWidth); H = Math.max(1, fig.clientHeight); dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const [x0, y0, x1, y1] = G.bounds, m = G.hw * 4.4;
    k = Math.min((W - 16) / (x1 - x0 + 2 * m), (H - 16) / (y1 - y0 + 2 * m));
    ox = (W - (x1 - x0) * k) / 2 - x0 * k; oy = (H - (y1 - y0) * k) / 2 - y0 * k;
    tw = 2 * G.hw * k;
    bg = document.createElement('canvas'); bg.width = cv.width; bg.height = cv.height;
    const bgCtx = bg.getContext('2d'); bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0); paint(bgCtx, 1, null);
    skids = document.createElement('canvas'); skids.width = cv.width; skids.height = cv.height;
    const sg = skids.getContext('2d'); for (const m of marks) paintMark(sg, m);
  }
  const P = (s, d) => { const q = pose(G, s, d); return { x: q.x * k + ox, y: q.y * k + oy, a: q.a }; };
  const ptI = (i, d) => [(G.cx[i] - Math.sin(G.ang[i]) * d) * k + ox, (G.cy[i] + Math.cos(G.ang[i]) * d) * k + oy];
  const pitD = () => G.pitSide * G.hw * 2.2;
  function pitXY(slot) { const s = (-.5 + slot / 9) * G.hw * 22; return P(s, pitD()); }
  function paint(g, zoom = 1, viewRect = null) {
    const street = T.type === 'street', oval = T.type === 'oval', N = G.N;
    g.fillStyle = street ? '#22252b' : '#16211a'; g.fillRect(0, 0, W, H);
    if (street) { g.fillStyle = 'rgba(255,255,255,.035)'; for (let x = 6; x < W; x += 54) for (let y = 6; y < H; y += 42) g.fillRect(x, y, 44, 32); }
    else { g.fillStyle = 'rgba(255,255,255,.022)'; for (let x = -H; x < W; x += 40) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 20, 0); g.lineTo(x + 20 + H, H); g.lineTo(x + H, H); g.fill(); } }
    paintEnv(g, T.env, k, ox, oy, zoom, viewRect);
    const path = d => { g.beginPath(); for (let i = 0; i < N; i++) { const [x, y] = ptI(i, d); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath(); };
    g.lineCap = 'round'; g.lineJoin = 'round';
    // pit lane
    g.strokeStyle = '#2b2f36'; g.lineWidth = tw * .45; g.beginPath();
    for (let j = -14; j <= 14; j++) { const q = P(j * G.hw, pitD()); j === -14 ? g.moveTo(q.x, q.y) : g.lineTo(q.x, q.y); }
    g.stroke();
    g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = tw + Math.min(12, tw * .45); path(0); g.stroke();
    if (oval) {
      g.strokeStyle = '#3a3e46'; g.lineWidth = tw; path(0); g.stroke();
      g.strokeStyle = '#555a63'; g.lineWidth = tw * .3; path(G.pitSide * G.hw * 1.15); g.stroke();
      g.strokeStyle = '#e8e8e6'; g.lineWidth = Math.max(0.6 / zoom, tw * .14); path(-G.pitSide * (G.hw * 1.12)); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = Math.max(0.3 / zoom, tw * .06); path(G.pitSide * G.hw); g.stroke();
    } else {
      g.strokeStyle = '#e9e9e4'; g.lineWidth = tw + Math.max(0.5 / zoom, tw * .14); path(0); g.stroke();
      g.strokeStyle = street ? '#42464e' : '#3a3e46'; g.lineWidth = tw; path(0); g.stroke();
      if (street) { g.strokeStyle = '#c9ccd1'; g.lineWidth = Math.max(0.5 / zoom, tw * .12); path(G.hw * 1.16); g.stroke(); path(-G.hw * 1.16); g.stroke(); }
      g.lineCap = 'butt'; g.lineWidth = Math.max(0.6 / zoom, tw * .16);
      for (let i = 0; i < N; i++) {
        if (G.cn[i] < .62) continue;
        const j = (i + 1) % N; g.strokeStyle = (i >> 1) % 2 ? '#e3261b' : '#f3f3f1';
        for (const sg of [1, -1]) { const d = sg * G.hw * 1.04, [ax, ay] = ptI(i, d), [bx, by] = ptI(j, d); g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke(); }
      }
    }
    // racing line, faint
    g.strokeStyle = 'rgba(255,255,255,.07)'; g.lineWidth = Math.max(0.4 / zoom, tw * .1); g.lineCap = 'round';
    g.beginPath(); for (let i = 0; i < N; i++) { const [x, y] = ptI(i, G.line[i]); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath(); g.stroke();
    const s0 = P(0, 0), sq = tw / 8;
    g.save(); g.translate(s0.x, s0.y); g.rotate(s0.a);
    for (let r = 0; r < 8; r++) for (let c = 0; c < 2; c++) { g.fillStyle = (r + c) % 2 ? '#111' : '#fff'; g.fillRect(c * sq - sq, -tw / 2 + r * sq, sq, sq); }
    g.restore();
    const lb = P(0, G.pitSide * G.hw * 3.4);
    const pitFs = Math.max(2, Math.min(12, tw * 1.1));
    g.fillStyle = '#9aa1ab'; g.font = `600 ${pitFs}px "Titillium Web",sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('PIT', lb.x, lb.y);
  }
  const GLOW = { DRS: '#35c27a', OT: '#8b7bff', P2P: '#ff4f4f', HYB: '#f5c518', DRAFT: 'rgba(255,255,255,.5)' };
  function emit(wx, wy, vx, vy, r, col, life, kind = 'smoke') {
    if (parts.length > 260) parts.shift();
    parts.push({ wx, wy, vx, vy, r, col, t: 0, life, kind });
  }
  function paintMark(sg, m) {
    sg.save(); sg.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (m.kind === 'skid') {
      const q = P(m.s, m.d), w = m.w * k, len = m.len * k;
      const nx = -Math.sin(m.a) * w, ny = Math.cos(m.a) * w, dx = Math.cos(m.a) * len, dy = Math.sin(m.a) * len;
      sg.strokeStyle = m.col; sg.lineWidth = Math.max(1.2, tw * .07); sg.lineCap = 'round';
      for (const sgn of [-1, 1]) { sg.beginPath(); sg.moveTo(q.x + nx * sgn - dx, q.y + ny * sgn - dy); sg.lineTo(q.x + nx * sgn + dx, q.y + ny * sgn + dy); sg.stroke(); }
    } else {
      const q = P(m.s, m.d), rad = Math.max(4, m.r * k);
      const gr = sg.createRadialGradient(q.x, q.y, 1, q.x, q.y, rad);
      gr.addColorStop(0, 'rgba(10,10,10,.75)'); gr.addColorStop(1, 'rgba(10,10,10,0)');
      sg.fillStyle = gr; ell(sg, q.x, q.y, rad, rad); sg.fill();
    }
    sg.restore();
  }
  function addMark(m) {
    if (marks.length >= 600) marks.shift();
    marks.push(m);
    if (skids) paintMark(skids.getContext('2d'), m);
  }
  function skidMark(s, d, a, w, col, len) { addMark({ kind: 'skid', s, d, a, w, col, len }); }
  function scorchMark(s, d, r) { addMark({ kind: 'scorch', s, d, r }); }
  function onEvents(evs, R) {
    if (!G || !R) return;
    const u = G.hw;
    for (const e of evs) {
      if (e.type === 'lockup') {
        const q = pose(G, e.s, e.d);
        skidMark(e.s, e.d, q.a + e.c.yaw, R.L * .18, 'rgba(12,12,12,.65)', R.L * .45);
        for (let i = 0; i < 6; i++) emit(q.x, q.y, (Math.random() - .5) * u * 1.6, (Math.random() - .5) * u * 1.6, u * (.32 + Math.random() * .24), 'rgba(235,235,235,.65)', .85);
      } else if (e.type === 'rub') {
        const q = pose(G, e.s, e.d);
        for (let i = 0; i < 5; i++) { const a = Math.random() * 6.28, sp = u * (2.5 + Math.random() * 4); emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, u * .12, '#ffd24d', .22, 'spark'); }
      } else if (e.type === 'contact') {
        const q = pose(G, e.b.s, e.b.d), mine = e.a.me || e.b.me, sh = e.tier === 'shunt';
        if (e.sev > .35) rings.push({ wx: q.x, wy: q.y, maxR: R.L * (1.6 + e.sev * (sh ? 1.1 : .7)), col: mine ? '#ff4f4f' : '#ffd24d', t: 0, life: .35 });
        for (let i = 0; i < (sh ? 14 : 10); i++) { const a = Math.random() * 6.28, sp = u * (3.5 + Math.random() * 6); emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, u * .16, '#ffd24d', .32, 'spark'); }
        for (let i = 0; i < (sh ? 7 : 4); i++) { const a = Math.random() * 6.28, sp = u * (1.5 + Math.random() * 3.2); debris.push({ wx: q.x, wy: q.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, ang: Math.random() * 6.28, va: (Math.random() - .5) * 12, col: i % 2 ? e.b.c1 : '#111', t: 0 }); }
        if (mine) { shake = Math.max(shake, sh ? 9 : 6); flashT = sh ? .3 : .2; } else if (e.sev > .6) shake = Math.max(shake, sh ? 5 : 3);
      } else if (e.type === 'wall') {
        const q = pose(G, e.s, e.d);
        rings.push({ wx: q.x, wy: q.y, maxR: R.L * (e.fire > .4 ? 2.8 : 2.0), col: e.fire > .4 ? '#ff551a' : '#ffae33', t: 0, life: .38 });
        for (let i = 0; i < 16; i++) { const a = Math.random() * 6.28, sp = u * (4 + Math.random() * 7); emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, u * .18, '#ffae33', .35, 'spark'); }
        for (let i = 0; i < 7; i++) { const a = Math.random() * 6.28, sp = u * (1.8 + Math.random() * 3.8); debris.push({ wx: q.x, wy: q.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, ang: Math.random() * 6.28, va: (Math.random() - .5) * 14, col: i % 3 === 0 ? '#111' : i % 2 ? e.c.c1 : e.c.c2, t: 0 }); }
        if (e.fire > .4) {
          scorchMark(e.s, e.d, R.L * .9);
          for (let i = 0; i < 8; i++) emit(q.x + (Math.random() - .5) * u * .4, q.y + (Math.random() - .5) * u * .4, (Math.random() - .5) * u * 1.8, (Math.random() - .5) * u * 1.8, u * (.45 + Math.random() * .4), i < 3 ? '#fff3a1' : '#ff6a1a', .42, 'fire');
        }
        if (e.c.me) { shake = Math.max(shake, 9.5); flashT = .35; } else if (e.imp > .45) shake = Math.max(shake, 4.5);
      }
    }
  }
  function draw(R, kind, floaters, dt = .016) {
    fxT += dt;
    if (calm) { shake = 0; flashT = 0; }
    if (shake > 0) shake = Math.max(0, shake - dt * 22);
    if (flashT > 0) flashT = Math.max(0, flashT - dt);
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height);
    if (cam.follow && R && R.cars[0]) {
      const tgt = R.cars[cam.targetId] || R.cars[0], mq = tgt.pitT > 0 ? pitXY(tgt.id) : P(tgt.s, tgt.d);
      const tx = (W / 2 - mq.x) * cam.zoom, ty = (H / 2 - mq.y) * cam.zoom;
      cam.panX += (tx - cam.panX) * Math.min(1, dt * 10);
      cam.panY += (ty - cam.panY) * Math.min(1, dt * 10);
    }
    const sx = shake > 0 ? (Math.random() - .5) * 2 * shake * dpr : 0, sy = shake > 0 ? (Math.random() - .5) * 2 * shake * dpr : 0;
    g.save();
    g.setTransform(dpr, 0, 0, dpr, sx, sy);
    g.translate(W / 2 + cam.panX, H / 2 + cam.panY);
    g.scale(cam.zoom, cam.zoom);
    g.translate(-W / 2, -H / 2);
    if (cam.zoom <= 1.15) {
      if (bg) g.drawImage(bg, 0, 0, W, H);
    } else if (G) {
      const cx0 = (-W / 2 - cam.panX) / cam.zoom + W / 2;
      const cx1 = (W / 2 - cam.panX) / cam.zoom + W / 2;
      const cy0 = (-H / 2 - cam.panY) / cam.zoom + H / 2;
      const cy1 = (H / 2 - cam.panY) / cam.zoom + H / 2;
      const pad = G.hw * 6;
      const viewRect = [(cx0 - ox) / k - pad, (cy0 - oy) / k - pad, (cx1 - ox) / k + pad, (cy1 - oy) / k + pad];
      paint(g, cam.zoom, viewRect);
    }
    if (skids) g.drawImage(skids, 0, 0, W, H);
    if (!R || !G) { g.restore(); return; }
    const invZ = 1 / cam.zoom, L = R.L * k, visL = Math.max(L, 10 * invZ), u = G.hw;
    for (const d of debris) {
      if (d.t < .6) { d.wx += d.vx * dt; d.wy += d.vy * dt; d.vx *= Math.exp(-4 * dt); d.vy *= Math.exp(-4 * dt); d.ang += d.va * dt; }
      d.t += dt;
      g.save(); g.translate(d.wx * k + ox, d.wy * k + oy); g.rotate(d.ang); g.fillStyle = d.col;
      const dw = Math.max(2 * invZ, u * .25 * k), dh = Math.max(1.2 * invZ, u * .14 * k);
      g.fillRect(-dw / 2, -dh / 2, dw, dh); g.restore();
    }
    if (debris.length > 80) debris.splice(0, debris.length - 80);

    const cars = [...R.cars].sort((a, b) => (a.out - b.out) || (a.ghost - b.ghost) || (a.me - b.me));
    for (const c of cars) {
      const q = c.pitT > 0 ? pitXY(c.id) : P(c.s, c.d);
      const wq = c.pitT > 0 ? null : pose(G, c.s, c.d);
      let ang = q.a;
      if (c.pitT <= 0) {
        const ra = P(c.s - R.L * .35, c.d), fa = P(c.s + R.L * .35, c.d + (c.in?.str || 0) * G.hw * .12);
        ang = Math.atan2(fa.y - ra.y, fa.x - ra.x) + c.yaw;
      }
      if (c.pitT <= 0 && !c.out && wq) {
        if (c.spinT > 0 && Math.random() < .5) { skidMark(c.s, c.d, ang, R.L * .18, 'rgba(15,15,15,.32)', R.L * .16); emit(wq.x, wq.y, (Math.random() - .5) * u * 1.2, (Math.random() - .5) * u * 1.2, u * .25, 'rgba(230,230,230,.45)', .5); }
        if (c.offTrack && Math.random() < .45) emit(wq.x, wq.y, (Math.random() - .5) * u * 1.5, (Math.random() - .5) * u * 1.5, u * .22, 'rgba(166,138,98,.55)', .45);
      }
      if (c.fire > 0 && wq) {
        if (Math.random() < .65) emit(wq.x + (Math.random() - .5) * u * .4, wq.y + (Math.random() - .5) * u * .4, (Math.random() - .5) * u * .9, -u * (1.2 + Math.random()), u * (.22 + c.fire * .35), 'rgba(40,42,46,.55)', .75);
        if (c.fire > .25 && Math.random() < .75) emit(wq.x + (Math.random() - .5) * u * .3, wq.y + (Math.random() - .5) * u * .3, (Math.random() - .5) * u, -u * (.6 + Math.random() * .8), u * (.22 + c.fire * .35), Math.random() < .5 ? '#ff6a1a' : '#ffd23f', .25, 'fire');
      }
      g.save(); g.translate(q.x, q.y);
      if (c.ghost) g.globalAlpha = .45;
      if (c.out) g.globalAlpha = c.rec === 'done' ? .55 : .85;
      if (c.me && !c.out) { g.fillStyle = 'rgba(255,255,255,.18)'; ell(g, 0, 0, visL * .85, visL * .85); g.fill(); }
      else if (c.id === cam.targetId && !c.me) { g.fillStyle = 'rgba(245,197,24,.3)'; ell(g, 0, 0, visL * .9, visL * .9); g.fill(); }
      g.rotate(ang);
      if (c.braking && c.pitT <= 0 && !c.out) { g.fillStyle = 'rgba(255,40,30,.75)'; ell(g, -visL * .52, -visL * .14, visL * .09, visL * .065); g.fill(); ell(g, -visL * .52, visL * .14, visL * .09, visL * .065); g.fill(); }
      if (c.boost && c.pitT <= 0 && !c.out) { g.strokeStyle = GLOW[c.boost]; g.lineWidth = Math.max(1.5 * invZ, visL * .14); g.beginPath(); g.moveTo(-visL * .55, 0); g.lineTo(-visL * 1.35, 0); g.stroke(); }
      if (c.draftT > .35 && c.pitT <= 0 && !c.out) { g.strokeStyle = 'rgba(255,255,255,.22)'; g.lineWidth = Math.max(0.8 * invZ, visL * .06); for (const sg of [-1, 1]) { g.beginPath(); g.moveTo(-visL * .45, sg * visL * .22); g.lineTo(-visL * 1.15, sg * visL * .25); g.stroke(); } }
      drawCar(g, kind, visL, c.c1, c.c2);
      g.restore(); g.globalAlpha = 1;
      const mw = 5 * invZ, mh = 7 * invZ, my = q.y - visL * .75 - 2 * invZ;
      if (c.me) { g.fillStyle = '#fff'; poly(g, [[q.x, my], [q.x - mw, my - mh], [q.x + mw, my - mh]]); g.fill(); }
      else if (c.id === cam.targetId) { g.fillStyle = '#f5c518'; poly(g, [[q.x, my], [q.x - mw, my - mh], [q.x + mw, my - mh]]); g.fill(); }
      if (c.pitT > 0 && c.pitDur > 0) {
        g.strokeStyle = '#35c27a'; g.lineWidth = 2.5 * invZ; g.beginPath();
        g.arc(q.x, q.y, visL * .8, -Math.PI / 2, -Math.PI / 2 + Math.min(1, 1 - c.pitT / c.pitDur) * Math.PI * 2); g.stroke();
      }
    }

    // Safety car
    if (R.sc > 0 && R.scLead) {
      const sq = P(R.scLead.s + R.L * 2.2, R.scLead.d);
      g.save(); g.translate(sq.x, sq.y); g.rotate(sq.a);
      drawCar(g, 'gt', visL * 1.05, '#e8eaee', '#111');
      if (Math.floor(fxT * 8) % 2) { g.fillStyle = '#ffaa00'; ell(g, 0, 0, visL * .18, visL * .18); g.fill(); }
      g.restore();
    }

    // Recovery trucks
    for (const tr of R.trucks || []) {
      const tq = P(tr.s, tr.d), twq = pose(G, tr.s, tr.d);
      if (tr.state === 'work' && Math.random() < .6) emit(twq.x, twq.y, (Math.random() - .5) * u * 1.8, (Math.random() - .5) * u * 1.8, u * .25, 'rgba(245,250,255,.75)', .35);
      g.save(); g.translate(tq.x, tq.y); g.rotate(tq.a);
      g.fillStyle = '#e5a91a'; rr(g, -visL * .65, -visL * .32, visL * 1.3, visL * .64, 2); g.fill();
      g.fillStyle = '#262a31'; g.fillRect(-visL * .6, -visL * .26, visL * .75, visL * .52);
      if (Math.floor(fxT * 10) % 2) { g.fillStyle = '#ff9900'; ell(g, visL * .25, 0, visL * .16, visL * .16); g.fill(); }
      g.restore();
    }

    // Particles & shockwave rings
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i]; r.t += dt;
      if (r.t >= r.life) { rings.splice(i, 1); continue; }
      const p = r.t / r.life, rad = Math.max(2, r.maxR * k * p);
      g.globalAlpha = (1 - p) * .85; g.strokeStyle = r.col; g.lineWidth = Math.max(1.5, 3 * (1 - p)) * invZ;
      ell(g, r.wx * k + ox, r.wy * k + oy, rad, rad); g.stroke();
    }
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]; p.t += dt;
      if (p.t >= p.life) { parts.splice(i, 1); continue; }
      p.wx += p.vx * dt; p.wy += p.vy * dt;
      g.globalAlpha = 1 - p.t / p.life;
      const sx0 = p.wx * k + ox, sy0 = p.wy * k + oy;
      if (p.kind === 'spark') {
        g.strokeStyle = p.col; g.lineWidth = Math.max(1.5 * invZ, p.r * k); g.lineCap = 'round';
        g.beginPath(); g.moveTo(sx0, sy0); g.lineTo(sx0 - p.vx * k * .04, sy0 - p.vy * k * .04); g.stroke();
      } else {
        g.fillStyle = p.col;
        const pr = p.r * k * (p.kind === 'smoke' ? 1 + p.t * 1.5 : 1);
        ell(g, sx0, sy0, pr, pr); g.fill();
      }
    }
    g.globalAlpha = 1;

    g.textAlign = 'center'; g.font = `700 ${14 * invZ}px "Titillium Web",sans-serif`;
    for (const f of floaters) { g.globalAlpha = Math.max(0, 1 - f.t / 1.4); g.fillStyle = '#35c27a'; g.fillText(f.txt, f.x, f.y - (16 + f.t * 28) * invZ); }
    g.globalAlpha = 1;
    g.restore();
    if (flashT > 0) {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = `rgba(227,38,27,${(flashT / .35) * .22})`;
      g.fillRect(0, 0, W, H);
    }
  }
  return { setTrack, layout, draw, resetFx, onEvents, setFollow, setTarget, zoomBy, resetCam, getCam: () => cam, at: (s, d) => P(s, d || 0) };
}
