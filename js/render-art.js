import { pose } from './geometry.js';
import { CAR } from './data.js';

const SUN_DX = 0.65, SUN_DY = 0.76;
const DARK = '#141518';

const wrapA = a => ((a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
export const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
export const ell = (g, x, y, rx, ry) => { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, Math.PI * 2); };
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
  const allowRunoff = !isOval && !isStreet && T.type !== 'kart';

  if (!isOval) {
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      if (G.kerbL?.[i]) kerbs.push({ i, j, side: -1, kind: G.kerbL[i] === 1 ? 'apex' : 'exit' });
      if (G.kerbR?.[i]) kerbs.push({ i, j, side: 1, kind: G.kerbR[i] === 1 ? 'apex' : 'exit' });
    }
  }

  if (allowRunoff) {
    const turnDir = new Int8Array(N);
    for (let i = 0; i < N; i++) {
      const dAng = wrapA(G.ang[(i + 1) % N] - G.ang[(i - 1 + N) % N]);
      turnDir[i] = Math.abs(dAng) > 1e-4 ? Math.sign(dAng) : 0;
    }
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      const dir = turnDir[i];
      const prev1 = (i - 1 + N) % N;
      const prev2 = (i - 2 + N) % N;
      if (G.cn[i] >= 0.22 && G.cn[i] < 0.6 && G.cn[prev1] >= 0.4 && G.cn[prev2] > G.cn[i]) {
        const exitDir = turnDir[prev1] || turnDir[prev2] || dir;
        if (exitDir !== 0) runoffs.push({ i, j, side: -exitDir });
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
