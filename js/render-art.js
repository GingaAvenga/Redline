import { pose, pitOffsetAt } from './geometry.js';
import { CAR } from './data.js';

const SUN_DX = 0.65, SUN_DY = 0.76;
const DARK = '#141518';

const wrapA = a => ((a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
const ell = (g, x, y, rx, ry) => { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, Math.PI * 2); };
const poly = (g, pts) => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); };
const mirror = pts => pts.map(([x, y]) => [x, -y]);

function shade(hex, f) {
  if (!hex || hex[0] !== '#' || hex.length < 7) return hex || '#888';
  const n = parseInt(hex.slice(1, 7), 16);
  return 'rgb(' + [n >> 16, (n >> 8) & 255, n & 255].map(v => Math.min(255, Math.round(v * f))).join(',') + ')';
}

function luma(hex) {
  if (!hex || hex[0] !== '#' || hex.length < 7) return 128;
  const n = parseInt(hex.slice(1, 7), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
}

export function buildTrackArt(G, T) {
  const N = G.N;
  const kerbs = [];
  const runoffs = [];
  const isOval = T.type === 'oval';
  const isStreet = T.type === 'street';
  const allowRunoff = !isOval && !isStreet;

  if (!isOval) {
    const turnDir = new Int8Array(N);
    for (let i = 0; i < N; i++) {
      const dAng = wrapA(G.ang[(i + 1) % N] - G.ang[(i - 1 + N) % N]);
      turnDir[i] = Math.abs(dAng) > 1e-4 ? Math.sign(dAng) : 0;
    }
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      const dir = turnDir[i];
      if (G.cn[i] >= 0.45 && dir !== 0) {
        kerbs.push({ i, j, side: dir, kind: 'apex' });
      }
      const prev1 = (i - 1 + N) % N;
      const prev2 = (i - 2 + N) % N;
      if (G.cn[i] >= 0.22 && G.cn[i] < 0.6 && G.cn[prev1] >= 0.4 && G.cn[prev2] > G.cn[i]) {
        const exitDir = turnDir[prev1] || turnDir[prev2] || dir;
        if (exitDir !== 0) {
          kerbs.push({ i, j, side: -exitDir, kind: 'exit' });
          if (allowRunoff) runoffs.push({ i, j, side: -exitDir });
        }
      }
    }
  }

  const brakeZones = [];
  if (!isOval) {
    for (let i = 0; i < N; i++) {
      const prev = (i - 1 + N) % N;
      const next = (i + 1) % N;
      if (G.cn[i] >= 0.45 && G.v[i] <= G.v[prev] && G.v[i] <= G.v[next]) {
        let startIdx = i;
        let steps = 0;
        while (steps < N / 3) {
          const p = (startIdx - 1 + N) % N;
          if (G.v[p] <= G.v[startIdx]) break;
          startIdx = p;
          steps++;
        }
        const dv = G.v[startIdx] - G.v[i];
        const approachLen = steps * G.ds;
        if (dv >= 0.18 && approachLen >= 35) {
          const dAng = wrapA(G.ang[next] - G.ang[prev]);
          const outsideSide = dAng !== 0 ? -Math.sign(dAng) : 1;
          const apexS = i * G.ds;
          const boards = [];
          for (const dist of [150, 100, 50]) {
            if (T.type === 'kart' && approachLen < dist + 15) continue;
            if (approachLen < dist * 0.7) continue;
            const s = ((apexS - dist) % G.L + G.L) % G.L;
            const bi = Math.floor(s / G.ds) % N;
            if (T.type === 'kart' && G.cn[bi] >= 0.35) continue;
            const wp = pose(G, s, outsideSide * G.hw * 1.59);
            const minD2 = (G.hw * 1.35) ** 2;
            let tooClose = false;
            for (let j = 0; j < N; j++) {
              const dx = wp.x - G.cx[j], dy = wp.y - G.cy[j];
              if (dx * dx + dy * dy < minD2) { tooClose = true; break; }
            }
            if (tooClose) continue;
            boards.push({ s, dist, side: outsideSide });
          }
          brakeZones.push({ startIdx, endIdx: i, boards });
        }
      }
    }
  }

  const carLen = T.type === 'kart' ? 2.0 : 5.0;
  const gridBoxes = [];
  for (let i = 0; i < 10; i++) {
    gridBoxes.push({
      s: -(1.4 + i * 1.9) * carLen,
      d: (i % 2 ? 1 : -1) * G.hw * 0.42,
    });
  }

  const sectors = [G.L / 3, (2 * G.L) / 3];
  const pitStalls = G.pit.stalls.slice();

  return { kerbs, runoffs, brakeZones, gridBoxes, sectors, pitStalls };
}

export function paintTrack(g, G, T, art, theme, patterns, k, ox, oy, tw, zoom = 1, viewRect = null, showDrs = false) {
  const N = G.N;
  const oval = T.type === 'oval';
  const street = T.type === 'street';
  const P = (s, d) => { const q = pose(G, s, d); return { x: q.x * k + ox, y: q.y * k + oy, a: q.a }; };
  const path = d => {
    g.beginPath();
    for (let i = 0; i < N; i++) {
      const x = (G.cx[i] - Math.sin(G.ang[i]) * d) * k + ox;
      const y = (G.cy[i] + Math.cos(G.ang[i]) * d) * k + oy;
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.closePath();
  };

  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';

  // 1. Pit lane with tapered entry/exit blend lines, pit stall boxes, and PIT label
  g.strokeStyle = theme?.pit || '#2b2f36';
  g.lineWidth = G.pit.halfW * 2 * k;
  g.beginPath();
  const pitSteps = 32;
  for (let j = 0; j <= pitSteps; j++) {
    const s = G.pit.entryStartS + (G.pit.exitEndS - G.pit.entryStartS) * (j / pitSteps);
    const q = P(s, pitOffsetAt(G, s));
    j === 0 ? g.moveTo(q.x, q.y) : g.lineTo(q.x, q.y);
  }
  g.stroke();

  if (tw * zoom >= 12 && art?.pitStalls) {
    g.strokeStyle = 'rgba(255,255,255,0.28)';
    g.lineWidth = Math.max(0.5 / zoom, tw * 0.04);
    const boxL = tw * 0.38, boxW = tw * 0.24;
    for (const s of art.pitStalls) {
      const q = P(s, G.pit.laneD);
      g.save();
      g.translate(q.x, q.y);
      g.rotate(q.a);
      g.strokeRect(-boxL / 2, -boxW / 2, boxL, boxW);
      g.restore();
    }
  }

  // 2. Painted runoff aprons behind outer corner kerbs (road/kart)
  if (art?.runoffs?.length && !oval && !street) {
    g.strokeStyle = theme?.runoff || '#2a4a3a';
    g.lineWidth = tw * 0.55;
    g.lineCap = 'butt';
    for (const r of art.runoffs) {
      const d = r.side * G.hw * 1.42;
      g.beginPath();
      g.moveTo((G.cx[r.i] - Math.sin(G.ang[r.i]) * d) * k + ox, (G.cy[r.i] + Math.cos(G.ang[r.i]) * d) * k + oy);
      g.lineTo((G.cx[r.j] - Math.sin(G.ang[r.j]) * d) * k + ox, (G.cy[r.j] + Math.cos(G.ang[r.j]) * d) * k + oy);
      g.stroke();
    }
    g.lineCap = 'round';
  }

  // 3. Track outer shoulder/shadow
  g.strokeStyle = 'rgba(0,0,0,.45)';
  g.lineWidth = tw + Math.min(12, tw * 0.45);
  path(0);
  g.stroke();

  // 4. Track border (non-oval tracks MUST keep #e9e9e4 exact hex)
  if (!oval) {
    g.strokeStyle = '#e9e9e4';
    g.lineWidth = tw + Math.max(0.5 / zoom, tw * 0.14);
    path(0);
    g.stroke();
  }

  // 5. Track asphalt fill + subtle tiled pattern when zoomed in
  g.strokeStyle = theme?.asphalt || (street ? '#42464e' : '#3a3e46');
  g.lineWidth = tw;
  path(0);
  g.stroke();

  if (zoom > 1.15 && patterns?.asphalt) {
    g.save();
    g.strokeStyle = patterns.asphalt;
    g.lineWidth = tw;
    g.globalAlpha = 0.22;
    path(0);
    g.stroke();
    g.restore();
  }

  // 6. Oval banking apron/wall markings or street concrete walls
  if (oval) {
    g.strokeStyle = '#555a63';
    g.lineWidth = tw * 0.3;
    path(G.pitSide * G.hw * 1.15);
    g.stroke();
    g.strokeStyle = '#e8e8e6';
    g.lineWidth = Math.max(0.6 / zoom, tw * 0.14);
    path(-G.pitSide * G.hw * 1.12);
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.55)';
    g.lineWidth = Math.max(0.3 / zoom, tw * 0.06);
    path(G.pitSide * G.hw);
    g.stroke();
  } else if (street) {
    g.strokeStyle = '#c9ccd1';
    g.lineWidth = Math.max(0.5 / zoom, tw * 0.12);
    path(G.hw * 1.16);
    g.stroke();
    path(-G.hw * 1.16);
    g.stroke();
  }

  // 6b. Fallback guardrails where OSM has no barrier on road/kart tracks
  if (!oval && !street && G.wallPos && G.wallNeg && G.wallFromOsm) {
    g.save();
    g.strokeStyle = theme?.barrier || '#dce0e6';
    g.lineWidth = Math.max(0.8 / zoom, 1.3 * k);
    g.globalAlpha = 0.72;
    for (const side of [1, -1]) {
      const bit = side > 0 ? 1 : 2;
      const arr = side > 0 ? G.wallPos : G.wallNeg;
      let open = false;
      g.beginPath();
      for (let i = 0; i < N; i++) {
        const sRel = ((((i * G.ds + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
        const inPitOpen = side === G.pitSide && sRel >= G.pit.entryStartS - 5 && sRel <= G.pit.exitEndS + 5;
        const need = !(G.wallFromOsm[i] & bit) && !inPitOpen;
        if (need) {
          const d = side * arr[i];
          const x = (G.cx[i] - Math.sin(G.ang[i]) * d) * k + ox;
          const y = (G.cy[i] + Math.cos(G.ang[i]) * d) * k + oy;
          if (!open) { g.moveTo(x, y); open = true; }
          else g.lineTo(x, y);
        } else {
          open = false;
        }
      }
      g.stroke();
    }
    g.restore();
  }

  // 7. Dark rubber racing groove along G.line + darker braking streaks
  g.strokeStyle = 'rgba(10,12,15,0.32)';
  g.lineWidth = tw * 0.28;
  g.beginPath();
  for (let i = 0; i < N; i++) {
    const x = (G.cx[i] - Math.sin(G.ang[i]) * G.line[i]) * k + ox;
    const y = (G.cy[i] + Math.cos(G.ang[i]) * G.line[i]) * k + oy;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.closePath();
  g.stroke();

  if (art?.brakeZones?.length) {
    g.strokeStyle = 'rgba(8,10,12,0.42)';
    g.lineWidth = tw * 0.22;
    for (const bz of art.brakeZones) {
      g.beginPath();
      let idx = bz.startIdx;
      let first = true;
      for (let step = 0; step < N; step++) {
        const x = (G.cx[idx] - Math.sin(G.ang[idx]) * G.line[idx]) * k + ox;
        const y = (G.cy[idx] + Math.cos(G.ang[idx]) * G.line[idx]) * k + oy;
        first ? g.moveTo(x, y) : g.lineTo(x, y);
        first = false;
        if (idx === bz.endIdx) break;
        idx = (idx + 1) % N;
      }
      g.stroke();
    }
  }

  // 8. True inside-apex and outside-exit kerbs
  if (art?.kerbs?.length && !oval) {
    const kerbA = theme?.kerbA || '#e3261b';
    const kerbB = theme?.kerbB || '#f3f3f1';
    g.lineCap = 'butt';
    g.lineWidth = Math.max(0.6 / zoom, tw * 0.16);
    for (const kb of art.kerbs) {
      g.strokeStyle = (kb.i >> 1) % 2 ? kerbA : kerbB;
      const d = kb.side * G.hw * 1.04;
      g.beginPath();
      g.moveTo((G.cx[kb.i] - Math.sin(G.ang[kb.i]) * d) * k + ox, (G.cy[kb.i] + Math.cos(G.ang[kb.i]) * d) * k + oy);
      g.lineTo((G.cx[kb.j] - Math.sin(G.ang[kb.j]) * d) * k + ox, (G.cy[kb.j] + Math.cos(G.ang[kb.j]) * d) * k + oy);
      g.stroke();
    }
    g.lineCap = 'round';
  }

  // 9. Sector dashes, staggered white start grid boxes, start/finish checkerboard, and gantry
  if (art?.sectors?.length) {
    g.save();
    if (g.setLineDash) g.setLineDash([Math.max(2, tw * 0.12), Math.max(2, tw * 0.12)]);
    g.strokeStyle = 'rgba(255,255,255,0.45)';
    g.lineWidth = Math.max(0.6 / zoom, tw * 0.05);
    for (const secS of art.sectors) {
      const q = P(secS, 0);
      const nx = -Math.sin(q.a) * (tw * 0.5);
      const ny = Math.cos(q.a) * (tw * 0.5);
      g.beginPath();
      g.moveTo(q.x - nx, q.y - ny);
      g.lineTo(q.x + nx, q.y + ny);
      g.stroke();
    }
    g.restore();
  }

  if (tw * zoom >= 12 && art?.gridBoxes?.length) {
    g.strokeStyle = 'rgba(255,255,255,0.65)';
    g.lineWidth = Math.max(0.6 / zoom, tw * 0.04);
    const boxL = tw * 0.36, boxW = tw * 0.22;
    for (const gb of art.gridBoxes) {
      const q = P(gb.s, gb.d);
      g.save();
      g.translate(q.x, q.y);
      g.rotate(q.a);
      g.beginPath();
      g.moveTo(boxL * 0.5, -boxW * 0.5);
      g.lineTo(boxL * 0.5, boxW * 0.5);
      g.moveTo(-boxL * 0.5, -boxW * 0.5);
      g.lineTo(boxL * 0.5, -boxW * 0.5);
      g.moveTo(-boxL * 0.5, boxW * 0.5);
      g.lineTo(boxL * 0.5, boxW * 0.5);
      g.stroke();
      g.restore();
    }
  }

  const s0 = P(0, 0), sq = tw / 8;
  g.save();
  g.translate(s0.x, s0.y);
  g.rotate(s0.a);
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 2; c++) {
      g.fillStyle = (r + c) % 2 ? '#111' : '#fff';
      g.fillRect(c * sq - sq, -tw / 2 + r * sq, sq, sq);
    }
  }
  g.restore();

  // Start/finish gantry cast shadow + slim gantry bar
  const gOff = tw * 0.14;
  g.save();
  g.translate(s0.x + SUN_DX * gOff, s0.y + SUN_DY * gOff);
  g.rotate(s0.a);
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.fillRect(-tw * 0.05, -tw * 0.58, tw * 0.1, tw * 1.16);
  g.restore();

  g.save();
  g.translate(s0.x, s0.y);
  g.rotate(s0.a);
  g.fillStyle = '#242830';
  g.fillRect(-tw * 0.04, -tw * 0.58, tw * 0.08, tw * 1.16);
  g.fillStyle = '#d9dee6';
  g.fillRect(-tw * 0.015, -tw * 0.54, tw * 0.03, tw * 1.08);
  g.restore();

  // PIT label
  const lb = P(0, G.pitSide * G.hw * 3.4);
  const pitFs = Math.max(2, Math.min(12, tw * 1.1));
  g.fillStyle = '#9aa1ab';
  g.font = `600 ${pitFs}px "Titillium Web",sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('PIT', lb.x, lb.y);

  // 9b. F1-style DRS detection & activation zone markers
  if (showDrs && T.drsZones?.length && tw * zoom >= 12) {
    g.save();
    for (const z of T.drsZones) {
      const dq = P(z.detect * G.L, 0);
      g.strokeStyle = 'rgba(120,230,255,0.75)';
      g.lineWidth = Math.max(0.8 / zoom, tw * 0.06);
      g.setLineDash([tw * 0.14, tw * 0.10]);
      g.beginPath();
      g.moveTo(dq.x - Math.sin(dq.a) * G.hw * k, dq.y + Math.cos(dq.a) * G.hw * k);
      g.lineTo(dq.x + Math.sin(dq.a) * G.hw * k, dq.y - Math.cos(dq.a) * G.hw * k);
      g.stroke();
      g.setLineDash([]);
      const sq = P(z.start * G.L, 0);
      g.strokeStyle = '#35c27a';
      g.lineWidth = Math.max(1.0 / zoom, tw * 0.08);
      g.beginPath();
      g.moveTo(sq.x - Math.sin(sq.a) * G.hw * k, sq.y + Math.cos(sq.a) * G.hw * k);
      g.lineTo(sq.x + Math.sin(sq.a) * G.hw * k, sq.y - Math.cos(sq.a) * G.hw * k);
      g.stroke();
    }
    g.restore();
  }

  // 10. 150/100/50 m brake boards when tw * zoom >= 18 and within viewRect
  if (tw * zoom >= 18 && art?.brakeZones?.length) {
    const bw = tw * 0.13, bh = tw * 0.09;
    for (const bz of art.brakeZones) {
      for (const b of bz.boards) {
        const d = b.side * (G.hw * 1.50 + (bh * 0.5) / k);
        const wq = pose(G, b.s, d);
        if (viewRect && (wq.x < viewRect[0] || wq.x > viewRect[2] || wq.y < viewRect[1] || wq.y > viewRect[3])) continue;
        const sx = wq.x * k + ox, sy = wq.y * k + oy;
        const stripes = b.dist === 150 ? 3 : b.dist === 100 ? 2 : 1;
        g.save();
        g.translate(sx, sy);
        g.rotate(wq.a);
        g.fillStyle = '#f3f3f1';
        g.fillRect(-bw / 2, -bh / 2, bw, bh);
        g.fillStyle = DARK;
        const sw = bw / (stripes * 2 + 1);
        for (let s = 0; s < stripes; s++) {
          g.fillRect(-bw / 2 + sw * (1 + s * 2), -bh * 0.35, sw, bh * 0.7);
        }
        g.restore();
      }
    }
  }

  g.restore();
}

export function drawCar(g, kind, L, c1, c2, num, steer = 0, ang = 0) {
  const W = L * ((CAR[kind] || {}).w || 0.45), cr = W * 0.06;

  // Tight ambient-occlusion contact shadow directly under the car
  g.fillStyle = 'rgba(0,0,0,0.42)';
  rr(g, -L * 0.51, -W * 0.52, L * 1.02, W * 1.04, W * 0.3);
  g.fill();

  // Directional sun shadow projected along (SUN_DX, SUN_DY) rotated by -ang
  const ca = Math.cos(-ang), sa = Math.sin(-ang);
  const sdx = (SUN_DX * ca - SUN_DY * sa) * L * 0.08;
  const sdy = (SUN_DX * sa + SUN_DY * ca) * L * 0.08;
  g.fillStyle = 'rgba(0,0,0,0.28)';
  rr(g, -L / 2 + sdx, -W / 2 + sdy, L, W, W * 0.3);
  g.fill();

  const drawSteeredWheel = (wx, wy, wl, ww) => {
    g.save();
    g.translate(wx, wy);
    g.rotate(steer * 0.35);
    g.fillStyle = '#0c0d10';
    rr(g, -wl / 2, -ww / 2, wl, ww, cr);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.16)';
    g.fillRect(-wl * 0.35, -ww * 0.45, wl * 0.7, ww * 0.22);
    g.restore();
  };

  if (kind === 'kart') {
    for (const [x, y] of [[L * 0.3, -W * 0.4], [L * 0.3, W * 0.4]]) drawSteeredWheel(x, y, L * 0.2, W * 0.22);
    g.fillStyle = '#0c0d10';
    for (const [x, y] of [[-L * 0.3, -W * 0.4], [-L * 0.3, W * 0.4]]) { rr(g, x - L * 0.1, y - W * 0.11, L * 0.2, W * 0.22, cr); g.fill(); }
    g.fillStyle = '#8a8f98'; g.fillRect(-L * 0.42, -W * 0.3, L * 0.84, W * 0.06); g.fillRect(-L * 0.42, W * 0.24, L * 0.84, W * 0.06);
    g.fillStyle = c1; rr(g, L * 0.3, -W * 0.28, L * 0.2, W * 0.56, W * 0.12); g.fill();
    rr(g, -L * 0.18, -W * 0.42, L * 0.34, W * 0.16, W * 0.06); g.fill(); rr(g, -L * 0.18, W * 0.26, L * 0.34, W * 0.16, W * 0.06); g.fill();
    g.fillStyle = DARK; rr(g, -L * 0.22, -W * 0.17, L * 0.3, W * 0.34, W * 0.1); g.fill();
    g.fillStyle = c2; ell(g, -L * 0.06, 0, W * 0.15, W * 0.15); g.fill();
  } else if (kind === 'formula' || kind === 'gp' || kind === 'indy') {
    drawSteeredWheel(L * 0.275, -W * 0.39, L * 0.15, W * 0.22);
    drawSteeredWheel(L * 0.275, W * 0.39, L * 0.15, W * 0.22);
    g.fillStyle = '#0c0d10';
    rr(g, -L * 0.4, -W * 0.5, L * 0.18, W * 0.25, W * 0.08); g.fill();
    rr(g, -L * 0.4, W * 0.25, L * 0.18, W * 0.25, W * 0.08); g.fill();
    g.fillStyle = c1;
    poly(g, [[L * 0.5, -W * 0.04], [L * 0.15, -W * 0.09], [L * 0.05, -W * 0.27], [-L * 0.22, -W * 0.25], [-L * 0.42, -W * 0.12], [-L * 0.42, W * 0.12], [-L * 0.22, W * 0.25], [L * 0.05, W * 0.27], [L * 0.15, W * 0.09], [L * 0.5, W * 0.04]]); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(-L * 0.32, -W * 0.03, L * 0.72, W * 0.03);
    g.fillStyle = c2; g.fillRect(-L * 0.2, -W * 0.23, L * 0.22, W * 0.05); g.fillRect(-L * 0.2, W * 0.18, L * 0.22, W * 0.05);
    g.fillStyle = kind === 'indy' ? c1 : c2; rr(g, L * 0.43, -W * 0.5, L * 0.07, W, cr); g.fill();
    g.fillStyle = kind === 'gp' ? DARK : c2; rr(g, -L * 0.5, -W * 0.38, L * 0.09, W * 0.76, cr); g.fill();
    g.fillStyle = c2; g.fillRect(-L * 0.5, -W * 0.4, L * 0.09, W * 0.07); g.fillRect(-L * 0.5, W * 0.33, L * 0.09, W * 0.07);
    g.fillStyle = DARK; ell(g, -L * 0.04, 0, L * 0.09, W * 0.09); g.fill();
    g.fillStyle = c2; ell(g, -L * 0.05, 0, W * 0.075, W * 0.075); g.fill();
    if (kind === 'indy') { g.fillStyle = 'rgba(190,225,255,.6)'; ell(g, L * 0.06, 0, L * 0.035, W * 0.15); g.fill(); }
    else { g.strokeStyle = '#2a2a2a'; g.lineWidth = W * 0.04; ell(g, -L * 0.04, 0, L * 0.075, W * 0.12); g.stroke(); g.beginPath(); g.moveTo(L * 0.08, 0); g.lineTo(L * 0.03, 0); g.stroke(); }
  } else if (kind === 'gt') {
    g.fillStyle = c1; rr(g, -L / 2, -W / 2, L, W, W * 0.28); g.fill();
    g.fillStyle = c2; g.fillRect(-L * 0.48, -W * 0.09, L * 0.96, W * 0.18);
    g.fillStyle = 'rgba(255,255,255,0.16)'; g.fillRect(-L * 0.36, -W * 0.38, L * 0.72, W * 0.07);
    g.fillStyle = 'rgba(15,17,20,.88)';
    poly(g, [[L * 0.2, -W * 0.36], [L * 0.06, -W * 0.41], [L * 0.06, W * 0.41], [L * 0.2, W * 0.36]]); g.fill();
    poly(g, [[-L * 0.14, -W * 0.34], [-L * 0.24, -W * 0.3], [-L * 0.24, W * 0.3], [-L * 0.14, W * 0.34]]); g.fill();
    g.fillStyle = '#fff2c4'; g.fillRect(L * 0.44, -W * 0.42, L * 0.05, W * 0.12); g.fillRect(L * 0.44, W * 0.3, L * 0.05, W * 0.12);
    g.fillStyle = DARK; rr(g, -L * 0.5, -W * 0.54, L * 0.07, W * 1.08, cr); g.fill();
  } else if (kind === 'proto' || kind === 'hyper') {
    const body = [[L * 0.5, -W * 0.3], [L * 0.32, -W * 0.5], [L * 0.08, -W * 0.44], [-L * 0.24, -W * 0.5], [-L * 0.5, -W * 0.44]];
    g.fillStyle = c1; poly(g, [...body, ...mirror(body).reverse()]); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.16)'; g.fillRect(-L * 0.3, -W * 0.36, L * 0.6, W * 0.06);
    g.fillStyle = c2;
    const fin = [[L * 0.46, -W * 0.33], [L * 0.32, -W * 0.47], [L * 0.18, -W * 0.43], [L * 0.3, -W * 0.3]];
    poly(g, fin); g.fill(); poly(g, mirror(fin)); g.fill();
    g.fillStyle = 'rgba(15,17,20,.9)'; ell(g, L * 0.06, 0, L * 0.15, W * 0.18); g.fill();
    g.strokeStyle = c2; g.lineWidth = W * 0.07; g.beginPath(); g.moveTo(-L * 0.08, 0); g.lineTo(-L * 0.46, 0); g.stroke();
    g.fillStyle = DARK; rr(g, -L * 0.5, -W * 0.46, L * 0.06, W * 0.92, cr); g.fill();
    if (kind === 'hyper') { g.fillStyle = '#fff'; g.fillRect(L * 0.465, -W * 0.26, L * 0.025, W * 0.52); }
  } else {
    if (kind === 'truck') {
      g.fillStyle = shade(c1, 0.7); rr(g, -L / 2, -W / 2, L * 0.52, W, W * 0.12); g.fill();
      g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(-L * 0.46, -W * 0.38, L * 0.42, W * 0.76);
      g.fillStyle = c1; rr(g, -L * 0.02, -W / 2, L * 0.52, W, W * 0.22); g.fill();
    } else {
      g.fillStyle = c1; rr(g, -L / 2, -W / 2, L, W, W * 0.2); g.fill();
    }
    g.fillStyle = 'rgba(255,255,255,0.16)'; g.fillRect(-L * 0.36, -W * 0.36, L * 0.72, W * 0.06);
    g.fillStyle = c2; g.fillRect(-L * 0.46, -W * 0.5, L * 0.92, W * 0.1); g.fillRect(-L * 0.46, W * 0.4, L * 0.92, W * 0.1);
    g.fillStyle = 'rgba(15,17,20,.88)';
    const ws = kind === 'truck' ? 0.18 : 0.1;
    poly(g, [[L * (ws + 0.14), -W * 0.37], [L * ws, -W * 0.41], [L * ws, W * 0.41], [L * (ws + 0.14), W * 0.37]]); g.fill();
    if (kind === 'stock') { poly(g, [[-L * 0.18, -W * 0.38], [-L * 0.28, -W * 0.35], [-L * 0.28, W * 0.35], [-L * 0.18, W * 0.38]]); g.fill(); }
    g.fillStyle = '#fff'; rr(g, kind === 'truck' ? L * 0.02 : -L * 0.14, -W * 0.22, L * 0.13, W * 0.44, W * 0.08); g.fill();
    g.fillStyle = DARK; g.fillRect(-L * 0.5, -W * 0.46, L * 0.03, W * 0.92);
  }

  if (num != null && L >= 26) {
    const roof = kind === 'stock' ? -L * 0.075 : kind === 'truck' ? L * 0.085 : null;
    g.save();
    g.rotate(Math.PI / 2);
    if (roof != null) {
      g.fillStyle = '#111';
      g.font = `900 ${Math.max(5, Math.round(W * 0.3))}px "Titillium Web",sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(num, 0, -roof);
    } else if (kind === 'gt' || kind === 'proto' || kind === 'hyper') {
      g.fillStyle = '#fff'; ell(g, 0, -L * 0.3, W * 0.17, W * 0.17); g.fill();
      g.fillStyle = '#111';
      g.font = `900 ${Math.max(4, Math.round(W * 0.2))}px "Titillium Web",sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(num, 0, -L * 0.3);
    }
    g.restore();
  }
}

export function drawCarDot(g, x, y, r, c1, c2, num, isMe, isTarget) {
  if (isMe || isTarget) {
    g.fillStyle = isMe ? 'rgba(255,255,255,0.28)' : 'rgba(245,197,24,0.28)';
    g.beginPath();
    g.arc(x, y, r * 1.45, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = 'rgba(0,0,0,0.38)';
  g.beginPath();
  g.arc(x + r * 0.18, y + r * 0.2, r, 0, Math.PI * 2);
  g.fill();

  g.fillStyle = c1;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();

  g.strokeStyle = isMe ? '#ffffff' : isTarget ? '#f5c518' : (c2 || '#ffffff');
  g.lineWidth = Math.max(1, r * 0.22);
  g.stroke();

  if (r >= 5 && num != null) {
    g.fillStyle = luma(c1) > 150 ? '#111111' : '#ffffff';
    g.font = `800 ${Math.round(r * 1.05)}px "Titillium Web",sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(num, x, y + 0.5);
  }
}
