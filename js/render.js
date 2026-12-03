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

import { CAR } from './data.js';

// Car centred on the origin, nose pointing +x.
export function drawCar(g, kind, L, c1, c2, num) {
  const W = L * ((CAR[kind] || {}).w || .45);
  g.fillStyle = 'rgba(0,0,0,.35)'; rr(g, -L / 2 + 1.5, -W / 2 + 1.5, L, W, W * .3); g.fill();
  if (kind === 'kart') {
    g.fillStyle = DARK;
    for (const [x, y] of [[L * .3, -W * .4], [L * .3, W * .4], [-L * .3, -W * .4], [-L * .3, W * .4]]) { rr(g, x - L * .1, y - W * .11, L * .2, W * .22, 1); g.fill(); }
    g.fillStyle = '#8a8f98'; g.fillRect(-L * .42, -W * .3, L * .84, W * .06); g.fillRect(-L * .42, W * .24, L * .84, W * .06);
    g.fillStyle = c1; rr(g, L * .3, -W * .28, L * .2, W * .56, W * .12); g.fill();
    rr(g, -L * .18, -W * .42, L * .34, W * .16, W * .06); g.fill(); rr(g, -L * .18, W * .26, L * .34, W * .16, W * .06); g.fill();
    g.fillStyle = DARK; rr(g, -L * .22, -W * .17, L * .3, W * .34, W * .1); g.fill();
    g.fillStyle = c2; ell(g, -L * .06, 0, W * .15, W * .15); g.fill();
  } else if (kind === 'formula' || kind === 'gp' || kind === 'indy') {
    g.fillStyle = DARK;
    rr(g, L * .2, -W * .5, L * .15, W * .22, 2); g.fill(); rr(g, L * .2, W * .28, L * .15, W * .22, 2); g.fill();
    rr(g, -L * .4, -W * .5, L * .18, W * .25, 2); g.fill(); rr(g, -L * .4, W * .25, L * .18, W * .25, 2); g.fill();
    g.fillStyle = c1;
    poly(g, [[L * .5, -W * .04], [L * .15, -W * .09], [L * .05, -W * .27], [-L * .22, -W * .25], [-L * .42, -W * .12], [-L * .42, W * .12], [-L * .22, W * .25], [L * .05, W * .27], [L * .15, W * .09], [L * .5, W * .04]]); g.fill();
    g.fillStyle = c2; g.fillRect(-L * .2, -W * .23, L * .22, W * .05); g.fillRect(-L * .2, W * .18, L * .22, W * .05);
    g.fillStyle = kind === 'indy' ? c1 : c2; rr(g, L * .43, -W * .5, L * .07, W, 1); g.fill();
    g.fillStyle = kind === 'gp' ? DARK : c2; rr(g, -L * .5, -W * .38, L * .09, W * .76, 1); g.fill();
    g.fillStyle = c2; g.fillRect(-L * .5, -W * .4, L * .09, W * .07); g.fillRect(-L * .5, W * .33, L * .09, W * .07);
    g.fillStyle = DARK; ell(g, -L * .04, 0, L * .09, W * .09); g.fill();
    g.fillStyle = c2; ell(g, -L * .05, 0, W * .075, W * .075); g.fill();
    if (kind === 'indy') { g.fillStyle = 'rgba(190,225,255,.6)'; ell(g, L * .06, 0, L * .035, W * .15); g.fill(); }
    else { g.strokeStyle = '#2a2a2a'; g.lineWidth = Math.max(1, W * .04); ell(g, -L * .04, 0, L * .075, W * .12); g.stroke(); g.beginPath(); g.moveTo(L * .08, 0); g.lineTo(L * .03, 0); g.stroke(); }
  } else if (kind === 'gt') {
    g.fillStyle = c1; rr(g, -L / 2, -W / 2, L, W, W * .28); g.fill();
    g.fillStyle = c2; g.fillRect(-L * .48, -W * .09, L * .96, W * .18);
    g.fillStyle = 'rgba(15,17,20,.88)';
    poly(g, [[L * .2, -W * .36], [L * .06, -W * .41], [L * .06, W * .41], [L * .2, W * .36]]); g.fill();
    poly(g, [[-L * .14, -W * .34], [-L * .24, -W * .3], [-L * .24, W * .3], [-L * .14, W * .34]]); g.fill();
    g.fillStyle = '#fff2c4'; g.fillRect(L * .44, -W * .42, L * .05, W * .12); g.fillRect(L * .44, W * .3, L * .05, W * .12);
    g.fillStyle = DARK; rr(g, -L * .5, -W * .54, L * .07, W * 1.08, 1); g.fill();
  } else if (kind === 'proto' || kind === 'hyper') {
    const body = [[L * .5, -W * .3], [L * .32, -W * .5], [L * .08, -W * .44], [-L * .24, -W * .5], [-L * .5, -W * .44]];
    g.fillStyle = c1; poly(g, [...body, ...mirror(body).reverse()]); g.fill();
    g.fillStyle = c2;
    const fin = [[L * .46, -W * .33], [L * .32, -W * .47], [L * .18, -W * .43], [L * .3, -W * .3]];
    poly(g, fin); g.fill(); poly(g, mirror(fin)); g.fill();
    g.fillStyle = 'rgba(15,17,20,.9)'; ell(g, L * .06, 0, L * .15, W * .18); g.fill();
    g.strokeStyle = c2; g.lineWidth = Math.max(1, W * .07); g.beginPath(); g.moveTo(-L * .08, 0); g.lineTo(-L * .46, 0); g.stroke();
    g.fillStyle = DARK; rr(g, -L * .5, -W * .46, L * .06, W * .92, 1); g.fill();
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
    g.fillStyle = '#fff'; rr(g, kind === 'truck' ? L * .02 : -L * .14, -W * .22, L * .13, W * .44, 2); g.fill();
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
  let parts = [], debris = [], shake = 0, flashT = 0, fxT = 0;

  function resetFx() {
    parts = []; debris = []; shake = 0; flashT = 0;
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
    bg = document.createElement('canvas'); bg.width = cv.width; bg.height = cv.height; paint(bg.getContext('2d'));
    skids = document.createElement('canvas'); skids.width = cv.width; skids.height = cv.height;
  }
  const P = (s, d) => { const q = pose(G, s, d); return { x: q.x * k + ox, y: q.y * k + oy, a: q.a }; };
  const ptI = (i, d) => [(G.cx[i] - Math.sin(G.ang[i]) * d) * k + ox, (G.cy[i] + Math.cos(G.ang[i]) * d) * k + oy];
  const pitD = () => G.pitSide * G.hw * 2.2;
  function pitXY(slot) { const s = (-.5 + slot / 9) * G.hw * 22; return P(s, pitD()); }
  function paint(g) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const street = T.type === 'street', oval = T.type === 'oval', N = G.N;
    g.fillStyle = street ? '#22252b' : '#16211a'; g.fillRect(0, 0, W, H);
    if (street) { g.fillStyle = 'rgba(255,255,255,.035)'; for (let x = 6; x < W; x += 54) for (let y = 6; y < H; y += 42) g.fillRect(x, y, 44, 32); }
    else { g.fillStyle = 'rgba(255,255,255,.022)'; for (let x = -H; x < W; x += 40) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 20, 0); g.lineTo(x + 20 + H, H); g.lineTo(x + H, H); g.fill(); } }
    const path = d => { g.beginPath(); for (let i = 0; i < N; i++) { const [x, y] = ptI(i, d); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath(); };
    g.lineCap = 'round'; g.lineJoin = 'round';
    // pit lane
    g.strokeStyle = '#2b2f36'; g.lineWidth = tw * .45; g.beginPath();
    for (let j = -14; j <= 14; j++) { const q = P(j * G.hw, pitD()); j === -14 ? g.moveTo(q.x, q.y) : g.lineTo(q.x, q.y); }
    g.stroke();
    g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = tw + 12; path(0); g.stroke();
    if (oval) {
      g.strokeStyle = '#3a3e46'; g.lineWidth = tw; path(0); g.stroke();
      g.strokeStyle = '#555a63'; g.lineWidth = tw * .3; path(G.pitSide * G.hw * 1.15); g.stroke();
      g.strokeStyle = '#e8e8e6'; g.lineWidth = 3; path(-G.pitSide * (G.hw + 1.5 / k)); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1.2; path(G.pitSide * G.hw); g.stroke();
    } else {
      g.strokeStyle = '#e9e9e4'; g.lineWidth = tw + 3; path(0); g.stroke();
      g.strokeStyle = street ? '#42464e' : '#3a3e46'; g.lineWidth = tw; path(0); g.stroke();
      if (street) { g.strokeStyle = '#c9ccd1'; g.lineWidth = 2; path(G.hw + 4 / k); g.stroke(); path(-G.hw - 4 / k); g.stroke(); }
      g.lineCap = 'butt'; g.lineWidth = Math.max(3, tw * .14);
      for (let i = 0; i < N; i++) {
        if (G.cn[i] < .62) continue;
        const j = (i + 1) % N; g.strokeStyle = (i >> 1) % 2 ? '#e3261b' : '#f3f3f1';
        for (const sg of [1, -1]) { const d = sg * (G.hw + .5 / k), [ax, ay] = ptI(i, d), [bx, by] = ptI(j, d); g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke(); }
      }
    }
    // racing line, faint
    g.strokeStyle = 'rgba(255,255,255,.07)'; g.lineWidth = Math.max(1, tw * .12); g.lineCap = 'round';
    g.beginPath(); for (let i = 0; i < N; i++) { const [x, y] = ptI(i, G.line[i]); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath(); g.stroke();
    const s0 = P(0, 0), sq = tw / 8;
    g.save(); g.translate(s0.x, s0.y); g.rotate(s0.a);
    for (let r = 0; r < 8; r++) for (let c = 0; c < 2; c++) { g.fillStyle = (r + c) % 2 ? '#111' : '#fff'; g.fillRect(c * sq - sq, -tw / 2 + r * sq, sq, sq); }
    g.restore();
    const lb = P(0, G.pitSide * G.hw * 3.4);
    g.fillStyle = '#9aa1ab'; g.font = '600 12px "Titillium Web",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('PIT', lb.x, lb.y);
  }
  const GLOW = { DRS: '#35c27a', OT: '#8b7bff', P2P: '#ff4f4f', HYB: '#f5c518', DRAFT: 'rgba(255,255,255,.5)' };
  function emit(x, y, vx, vy, r, col, life, kind = 'smoke') {
    if (parts.length > 260) parts.shift();
    parts.push({ x, y, vx, vy, r, col, t: 0, life, kind });
  }
  function skidMark(s, d, a, w, col, len = 5) {
    if (!skids) return;
    const sg = skids.getContext('2d'), q = P(s, d), nx = -Math.sin(a) * w, ny = Math.cos(a) * w, dx = Math.cos(a) * len, dy = Math.sin(a) * len;
    sg.save(); sg.setTransform(dpr, 0, 0, dpr, 0, 0); sg.strokeStyle = col; sg.lineWidth = Math.max(1.2, tw * .07); sg.lineCap = 'round';
    for (const sgn of [-1, 1]) { sg.beginPath(); sg.moveTo(q.x + nx * sgn - dx, q.y + ny * sgn - dy); sg.lineTo(q.x + nx * sgn + dx, q.y + ny * sgn + dy); sg.stroke(); }
    sg.restore();
  }
  function scorchMark(s, d, rad) {
    if (!skids) return;
    const sg = skids.getContext('2d'), q = P(s, d);
    sg.save(); sg.setTransform(dpr, 0, 0, dpr, 0, 0);
    const gr = sg.createRadialGradient(q.x, q.y, 1, q.x, q.y, rad);
    gr.addColorStop(0, 'rgba(10,10,10,.75)'); gr.addColorStop(1, 'rgba(10,10,10,0)');
    sg.fillStyle = gr; ell(sg, q.x, q.y, rad, rad); sg.fill(); sg.restore();
  }
  function onEvents(evs, R) {
    if (!G || !R) return;
    const L = R.L * k;
    for (const e of evs) {
      if (e.type === 'lockup') {
        const q = P(e.s, e.d);
        skidMark(e.s, e.d, q.a + e.c.yaw, L * .18, 'rgba(15,15,15,.45)', 7);
        for (let i = 0; i < 4; i++) emit(q.x, q.y, (Math.random() - .5) * 18, (Math.random() - .5) * 18, 3 + Math.random() * 3, 'rgba(235,235,235,.55)', .45);
      } else if (e.type === 'contact') {
        const q = P(e.b.s, e.b.d), mine = e.a.me || e.b.me;
        for (let i = 0; i < 10; i++) { const a = Math.random() * 6.28, sp = 40 + Math.random() * 80; emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, 2, '#ffd24d', .28, 'spark'); }
        for (let i = 0; i < 5; i++) { const a = Math.random() * 6.28, sp = 20 + Math.random() * 45; debris.push({ x: q.x, y: q.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, ang: Math.random() * 6.28, va: (Math.random() - .5) * 12, col: i % 2 ? e.b.c1 : '#111', t: 0 }); }
        if (mine) { shake = Math.max(shake, 8); flashT = .28; } else if (e.sev > .6) shake = Math.max(shake, 4);
      } else if (e.type === 'wall') {
        const q = P(e.s, e.d);
        for (let i = 0; i < 14; i++) { const a = Math.random() * 6.28, sp = 50 + Math.random() * 100; emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, 2.2, '#ffae33', .32, 'spark'); }
        for (let i = 0; i < 6; i++) { const a = Math.random() * 6.28, sp = 25 + Math.random() * 55; debris.push({ x: q.x, y: q.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, ang: Math.random() * 6.28, va: (Math.random() - .5) * 14, col: i % 3 === 0 ? '#111' : i % 2 ? e.c.c1 : e.c.c2, t: 0 }); }
        if (e.fire > .4) scorchMark(e.s, e.d, Math.max(8, L * .9));
        if (e.c.me) { shake = Math.max(shake, 9.5); flashT = .35; } else if (e.imp > .45) shake = Math.max(shake, 4.5);
      }
    }
  }
  function draw(R, kind, floaters, dt = .016) {
    fxT += dt;
    if (shake > 0) shake = Math.max(0, shake - dt * 22);
    if (flashT > 0) flashT = Math.max(0, flashT - dt);
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height);
    const sx = shake > 0 ? (Math.random() - .5) * 2 * shake * dpr : 0, sy = shake > 0 ? (Math.random() - .5) * 2 * shake * dpr : 0;
    if (bg) g.drawImage(bg, sx, sy);
    if (skids) g.drawImage(skids, sx, sy);
    g.setTransform(dpr, 0, 0, dpr, sx, sy);
    if (!R || !G) return;
    const L = R.L * k;
    for (const d of debris) {
      if (d.t < .6) { d.x += d.vx * dt; d.y += d.vy * dt; d.vx *= Math.exp(-4 * dt); d.vy *= Math.exp(-4 * dt); d.ang += d.va * dt; }
      d.t += dt;
      g.save(); g.translate(d.x, d.y); g.rotate(d.ang); g.fillStyle = d.col; g.fillRect(-2.5, -1.5, 5, 3); g.restore();
    }
    if (debris.length > 80) debris.splice(0, debris.length - 80);

    const cars = [...R.cars].sort((a, b) => (a.out - b.out) || (a.ghost - b.ghost) || (a.me - b.me));
    for (const c of cars) {
      const q = c.pitT > 0 ? pitXY(c.id) : P(c.s, c.d);
      const ang = q.a + (c.pitT <= 0 ? c.yaw : 0);
      if (c.pitT <= 0 && !c.out) {
        if (c.spinT > 0 && Math.random() < .5) { skidMark(c.s, c.d, ang, L * .18, 'rgba(15,15,15,.32)', 4); emit(q.x, q.y, (Math.random() - .5) * 16, (Math.random() - .5) * 16, 3.5, 'rgba(230,230,230,.45)', .5); }
        if (c.offTrack && Math.random() < .45) emit(q.x, q.y, (Math.random() - .5) * 20, (Math.random() - .5) * 20, 3, 'rgba(166,138,98,.55)', .45);
      }
      if (c.fire > 0) {
        if (Math.random() < .65) emit(q.x + (Math.random() - .5) * 6, q.y + (Math.random() - .5) * 6, (Math.random() - .5) * 12, -16 - Math.random() * 14, 3 + c.fire * 5, 'rgba(40,42,46,.55)', .75);
        if (c.fire > .25 && Math.random() < .75) emit(q.x + (Math.random() - .5) * 5, q.y + (Math.random() - .5) * 5, (Math.random() - .5) * 14, -8 - Math.random() * 10, 3 + c.fire * 5, Math.random() < .5 ? '#ff6a1a' : '#ffd23f', .25, 'fire');
      }
      g.save(); g.translate(q.x, q.y);
      if (c.ghost) g.globalAlpha = .45;
      if (c.out) g.globalAlpha = c.rec === 'done' ? .55 : .85;
      if (c.me && !c.out) { g.fillStyle = 'rgba(255,255,255,.18)'; ell(g, 0, 0, L * .85, L * .85); g.fill(); }
      g.rotate(ang);
      if (c.braking && c.pitT <= 0 && !c.out) { g.fillStyle = 'rgba(255,40,30,.75)'; ell(g, -L * .52, -L * .14, 2.5, 2); g.fill(); ell(g, -L * .52, L * .14, 2.5, 2); g.fill(); }
      if (c.boost && c.pitT <= 0 && !c.out) { g.strokeStyle = GLOW[c.boost]; g.lineWidth = Math.max(2, L * .14); g.beginPath(); g.moveTo(-L * .55, 0); g.lineTo(-L * 1.35, 0); g.stroke(); }
      drawCar(g, kind, L, c.c1, c.c2);
      g.restore(); g.globalAlpha = 1;
      if (c.me) { g.fillStyle = '#fff'; poly(g, [[q.x, q.y - L * .8], [q.x - 6, q.y - L * .8 - 9], [q.x + 6, q.y - L * .8 - 9]]); g.fill(); }
      if (c.pitT > 0 && c.pitDur > 0) {
        g.strokeStyle = '#35c27a'; g.lineWidth = 2.5; g.beginPath();
        g.arc(q.x, q.y, L * .8, -Math.PI / 2, -Math.PI / 2 + Math.min(1, 1 - c.pitT / c.pitDur) * Math.PI * 2); g.stroke();
      }
    }

    // Safety car
    if (R.sc > 0 && R.scLead) {
      const sq = P(R.scLead.s + R.L * 2.2, R.scLead.d);
      g.save(); g.translate(sq.x, sq.y); g.rotate(sq.a);
      drawCar(g, 'gt', L * 1.05, '#e8eaee', '#111');
      if (Math.floor(fxT * 8) % 2) { g.fillStyle = '#ffaa00'; ell(g, 0, 0, L * .18, L * .18); g.fill(); }
      g.restore();
    }

    // Recovery trucks
    for (const tr of R.trucks || []) {
      const tq = P(tr.s, tr.d);
      if (tr.state === 'work' && Math.random() < .6) emit(tq.x, tq.y, (Math.random() - .5) * 26, (Math.random() - .5) * 26, 3.5, 'rgba(245,250,255,.75)', .35);
      g.save(); g.translate(tq.x, tq.y); g.rotate(tq.a);
      g.fillStyle = '#e5a91a'; rr(g, -L * .65, -L * .32, L * 1.3, L * .64, 2); g.fill();
      g.fillStyle = '#262a31'; g.fillRect(-L * .6, -L * .26, L * .75, L * .52);
      if (Math.floor(fxT * 10) % 2) { g.fillStyle = '#ff9900'; ell(g, L * .25, 0, L * .16, L * .16); g.fill(); }
      g.restore();
    }

    // Particles
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]; p.t += dt;
      if (p.t >= p.life) { parts.splice(i, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt;
      g.globalAlpha = 1 - p.t / p.life;
      g.fillStyle = p.col;
      ell(g, p.x, p.y, p.r * (p.kind === 'smoke' ? 1 + p.t * 1.5 : 1), p.r * (p.kind === 'smoke' ? 1 + p.t * 1.5 : 1));
      g.fill();
    }
    g.globalAlpha = 1;

    if (flashT > 0) {
      g.fillStyle = `rgba(227,38,27,${(flashT / .35) * .22})`;
      g.fillRect(0, 0, W, H);
    }

    g.textAlign = 'center'; g.font = '700 14px "Titillium Web",sans-serif';
    for (const f of floaters) { g.globalAlpha = Math.max(0, 1 - f.t / 1.4); g.fillStyle = '#35c27a'; g.fillText(f.txt, f.x, f.y - 16 - f.t * 28); }
    g.globalAlpha = 1;
  }
  return { setTrack, layout, draw, resetFx, onEvents, at: (s, d) => P(s, d || 0) };
}
