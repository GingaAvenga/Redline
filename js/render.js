// Drawing: circuit view and top-down car art. Reads race state, never changes it.
import { trackPoints } from './tracks.js';

const DARK = '#141518';
const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
const ell = (g, x, y, rx, ry) => { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, Math.PI * 2); };
const poly = (g, pts) => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); };
const mirror = pts => pts.map(([x, y]) => [x, -y]);
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  return 'rgb(' + [n >> 16, (n >> 8) & 255, n & 255].map(v => Math.round(v * f)).join(',') + ')';
}

export const CAR_L = { kart: .72, formula: .95, gp: 1.05, indy: 1, gt: 1, proto: 1.08, hyper: 1.1, stock: 1.08, truck: 1.08 };
const CAR_W = { kart: .62, formula: .42, gp: .4, indy: .42, gt: .47, proto: .46, hyper: .47, stock: .46, truck: .47 };

// Car centred on the origin, nose pointing +x.
export function drawCar(g, kind, L, c1, c2, num) {
  const W = L * (CAR_W[kind] || .45);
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
  let T = null, P = [], tot = 1, tw = 20, W = 1, H = 1, dpr = 1, bg = null, ps = 1, span = 6;

  function setTrack(t) { if (T !== t) { T = t; layout(); } }
  function layout() {
    if (!T) return;
    const fig = cv.parentElement;
    W = Math.max(1, fig.clientWidth); H = Math.max(1, fig.clientHeight); dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const raw = trackPoints(T);
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (const [x, y] of raw) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    tw = Math.max(10, Math.min(28, Math.min(W, H) * .042)) * (T.type === 'oval' ? 1.35 : T.type === 'kart' ? 1.1 : 1);
    const pad = tw * 2.3 + 8, k = Math.min((W - 2 * pad) / (x1 - x0), (H - 2 * pad) / (y1 - y0));
    const ox = (W - (x1 - x0) * k) / 2 - x0 * k, oy = (H - (y1 - y0) * k) / 2 - y0 * k;
    P = raw.map(([x, y]) => ({ x: x * k + ox, y: y * k + oy })); tot = 0;
    P.forEach((p, i) => { const q = P[(i + 1) % P.length]; p.a = Math.atan2(q.y - p.y, q.x - p.x); p.len = Math.hypot(q.x - p.x, q.y - p.y) || 1e-6; p.c = tot; tot += p.len; });
    let cx = 0, cy = 0; P.forEach(p => { cx += p.x; cy += p.y; }); cx /= P.length; cy /= P.length;
    const s = P[0], o = tw * 1.3;
    const out = Math.hypot(s.x - Math.sin(s.a) * o - cx, s.y + Math.cos(s.a) * o - cy) > Math.hypot(s.x + Math.sin(s.a) * o - cx, s.y - Math.cos(s.a) * o - cy) ? 1 : -1;
    ps = T.type === 'oval' ? -out : out; // ovals pit on the infield, road courses outside
    span = Math.max(6, Math.round(P.length * .05));
    bg = document.createElement('canvas'); bg.width = cv.width; bg.height = cv.height; paint(bg.getContext('2d'));
  }
  const off = (p, o) => [p.x - Math.sin(p.a) * o, p.y + Math.cos(p.a) * o];
  function at(p, lane) {
    const s = (((p % 1) + 1) % 1) * tot;
    let lo = 0, hi = P.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (P[m].c <= s) lo = m; else hi = m - 1; }
    const a = P[lo], b = P[(lo + 1) % P.length], f = (s - a.c) / a.len, o = (lane || 0) * tw * .22;
    return { x: a.x + (b.x - a.x) * f - Math.sin(a.a) * o, y: a.y + (b.y - a.y) * f + Math.cos(a.a) * o, a: a.a };
  }
  function pitXY(slot) {
    const N = P.length, i = Math.round(-span * .7 + slot * (1.4 * span / 9)), p = P[(i + N) % N], [x, y] = off(p, ps * tw * 1.3);
    return { x, y, a: p.a };
  }
  function paint(g) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const street = T.type === 'street', oval = T.type === 'oval';
    g.fillStyle = street ? '#22252b' : '#16211a'; g.fillRect(0, 0, W, H);
    if (street) { g.fillStyle = 'rgba(255,255,255,.035)'; for (let x = 6; x < W; x += 54) for (let y = 6; y < H; y += 42) g.fillRect(x, y, 44, 32); }
    else { g.fillStyle = 'rgba(255,255,255,.022)'; for (let x = -H; x < W; x += 40) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 20, 0); g.lineTo(x + 20 + H, H); g.lineTo(x + H, H); g.fill(); } }
    const N = P.length;
    const path = o => { g.beginPath(); P.forEach((p, i) => { const [x, y] = off(p, o); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); };
    g.lineCap = 'round'; g.lineJoin = 'round';
    // pit lane and boxes
    g.strokeStyle = '#2b2f36'; g.lineWidth = tw * .62; g.beginPath();
    for (let i = -span; i <= span; i++) { const [x, y] = off(P[(i + N) % N], ps * tw * 1.3); i === -span ? g.moveTo(x, y) : g.lineTo(x, y); }
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.25)'; g.lineWidth = 1;
    for (let s = 0; s < 10; s++) { const q = pitXY(s); g.save(); g.translate(q.x, q.y); g.rotate(q.a); g.beginPath(); g.moveTo(-tw * .3, -tw * .32); g.lineTo(-tw * .3, tw * .32); g.stroke(); g.restore(); }
    g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = tw + 12; path(0); g.stroke();
    if (oval) {
      g.strokeStyle = '#3a3e46'; g.lineWidth = tw; path(0); g.stroke();
      g.strokeStyle = '#555a63'; g.lineWidth = tw * .35; path(ps * tw * .68); g.stroke();
      g.strokeStyle = '#e8e8e6'; g.lineWidth = 3; path(-ps * (tw / 2 + 1.5)); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,.6)'; g.lineWidth = 1.2; path(ps * tw / 2); g.stroke();
    } else {
      g.strokeStyle = '#e9e9e4'; g.lineWidth = tw + 3; path(0); g.stroke();
      g.strokeStyle = street ? '#42464e' : '#3a3e46'; g.lineWidth = tw; path(0); g.stroke();
      if (street) { g.strokeStyle = '#c9ccd1'; g.lineWidth = 2; path(tw / 2 + 4); g.stroke(); path(-tw / 2 - 4); g.stroke(); }
      g.lineCap = 'butt'; g.lineWidth = 4;
      for (let i = 0; i < N; i++) {
        let d = Math.abs(P[(i + 2) % N].a - P[(i - 2 + N) % N].a); if (d > Math.PI) d = 2 * Math.PI - d;
        if (d < .2) continue;
        const p = P[i], q = P[(i + 1) % N]; g.strokeStyle = (i >> 1) % 2 ? '#e3261b' : '#f3f3f1';
        for (const sg of [1, -1]) { const o = sg * (tw / 2 + 1), nx = -Math.sin(p.a) * o, ny = Math.cos(p.a) * o; g.beginPath(); g.moveTo(p.x + nx, p.y + ny); g.lineTo(q.x + nx, q.y + ny); g.stroke(); }
      }
    }
    const s = P[0], sq = tw / 6;
    g.save(); g.translate(s.x, s.y); g.rotate(s.a);
    for (let r = 0; r < 6; r++) for (let c = 0; c < 2; c++) { g.fillStyle = (r + c) % 2 ? '#111' : '#fff'; g.fillRect(c * sq - sq, -tw / 2 + r * sq, sq, sq); }
    g.restore();
    const [lx, ly] = off(P[0], ps * tw * 2.2);
    g.fillStyle = '#9aa1ab'; g.font = '600 12px "Titillium Web",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('PIT', lx, ly);
  }
  function draw(R, kind, floaters) {
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height);
    if (bg) g.drawImage(bg, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!R) return;
    const L = tw * (CAR_L[kind] || 1);
    const cars = [...R.cars].sort((a, b) => a.me - b.me);
    for (const c of cars) {
      const q = c.pitT > 0 ? pitXY(c.id) : at(c.p, c.lane);
      let ang = q.a;
      if (c.spinT > 0 && c.spinDur > 0) ang += (1 - c.spinT / c.spinDur) * Math.PI * 3;
      g.save(); g.translate(q.x, q.y);
      if (c.me) { g.fillStyle = 'rgba(255,255,255,.16)'; ell(g, 0, 0, L * .72, L * .72); g.fill(); }
      g.rotate(ang); drawCar(g, kind, L, c.c1, c.c2); g.restore();
      if (c.me) { g.fillStyle = '#fff'; poly(g, [[q.x, q.y - L * .62], [q.x - 6, q.y - L * .62 - 9], [q.x + 6, q.y - L * .62 - 9]]); g.fill(); }
      if (c.pitT > 0 && c.pitDur > 0) {
        g.strokeStyle = '#35c27a'; g.lineWidth = 2.5; g.beginPath();
        g.arc(q.x, q.y, L * .62, -Math.PI / 2, -Math.PI / 2 + (1 - c.pitT / c.pitDur) * Math.PI * 2); g.stroke();
      }
    }
    g.textAlign = 'center'; g.font = '700 14px "Titillium Web",sans-serif';
    for (const f of floaters) { g.globalAlpha = Math.max(0, 1 - f.t / 1.4); g.fillStyle = '#35c27a'; g.fillText(f.txt, f.x, f.y - 16 - f.t * 28); }
    g.globalAlpha = 1;
  }
  return { setTrack, layout, draw, at: p => at(p, 0) };
}
