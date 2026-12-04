// Drawing: circuit view and top-down car art. Reads race state, never changes it.
import { geo, pose } from './geometry.js';
import { themeFor, makePatterns, buildEnvCache, paintEnv } from './render-env.js';
import { buildTrackArt, paintTrack, drawCar, drawCarDot } from './render-art.js';
export { drawCar };

const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
const ell = (g, x, y, rx, ry) => { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, Math.PI * 2); };
const poly = (g, pts) => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); };

export function makeView(cv) {
  const g = cv.getContext('2d');
  let G = null, T = null, k = 1, ox = 0, oy = 0, tw = 20, W = 1, H = 1, dpr = 1, bg = null, skids = null;
  let theme = null, envCache = [], trackArt = null, patterns = { asphalt: null, grass: null, gravel: null };
  let parts = [], debris = [], marks = [], rings = [], shake = 0, flashT = 0, fxT = 0;
  let cam = { zoom: 1, panX: 0, panY: 0, follow: false, targetId: 0 }, drag = null, manualZoom = false;
  let targetZoom = 1, focusX = 0, focusY = 0, focusInit = false, zoomAnchor = null;
  let miniRect = null, lastCarL = 0, lastCarW = 1.8;
  // honour the OS "reduce motion" setting: no screen shake or red flash
  let calm = false; try { calm = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { }

  function maxZoom() {
    const carL = lastCarL || (T?.type === 'kart' ? 2.0 : 5.0);
    const carScreenAt1 = Math.max(0.05, carL * k);
    const targetScreenL = 0.20 * Math.min(W, H);
    return Math.max(18, Math.min(120, targetScreenL / carScreenAt1));
  }

  function resetCam() {
    cam.zoom = 1; targetZoom = 1; cam.panX = 0; cam.panY = 0;
    cam.follow = false; cam.targetId = 0; manualZoom = false;
    focusInit = false; zoomAnchor = null;
  }
  function setFollow(on) {
    const wasFollow = cam.follow;
    cam.follow = !!on;
    if (cam.follow && !wasFollow) {
      focusX = W / 2 - cam.panX / cam.zoom;
      focusY = H / 2 - cam.panY / cam.zoom;
      focusInit = true;
    }
    if (cam.follow && !manualZoom) {
      const want = G ? Math.max(2.0, Math.min(12, W / (120 * Math.max(0.01, k)))) : Math.max(2.6, Math.min(10, 48 / Math.max(1, tw)));
      targetZoom = Math.max(targetZoom, Math.max(1, Math.min(maxZoom(), want)));
      if (calm) cam.zoom = targetZoom;
    }
    if (!cam.follow) focusInit = false;
  }
  function setTarget(id) { cam.targetId = id || 0; }
  function applyZoomStep(factor, anchor) {
    manualZoom = true;
    targetZoom = Math.max(1, Math.min(maxZoom(), targetZoom * factor));
    zoomAnchor = anchor;
    if (calm) {
      const oldZ = cam.zoom;
      cam.zoom = targetZoom;
      if (cam.follow && focusInit) {
        const panBlend = Math.min(1, Math.max(0, (cam.zoom - 1) / 0.35));
        cam.panX = (W / 2 - focusX) * cam.zoom * panBlend;
        cam.panY = (H / 2 - focusY) * cam.zoom * panBlend;
      } else if (!cam.follow) {
        if (cam.zoom <= 1.01 && targetZoom <= 1.01) {
          cam.zoom = 1; targetZoom = 1; cam.panX = 0; cam.panY = 0;
        } else if (oldZ > 0) {
          const s = cam.zoom / oldZ;
          cam.panX = anchor.mx - (anchor.mx - cam.panX) * s;
          cam.panY = anchor.my - (anchor.my - cam.panY) * s;
        }
      }
    }
  }
  function zoomBy(f) { applyZoomStep(f, { mx: 0, my: 0 }); }
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const r = cv.getBoundingClientRect(), mx = e.clientX - r.left - W / 2, my = e.clientY - r.top - H / 2;
    applyZoomStep(e.deltaY < 0 ? 1.18 : 1 / 1.18, { mx, my });
  }, { passive: false });
  cv.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    if (miniRect && cam.zoom > 1.35 && G) {
      const r = cv.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      if (px >= miniRect.x && px <= miniRect.x + miniRect.w && py >= miniRect.y && py <= miniRect.y + miniRect.h) {
        drag = null;
        let bestDot = null, bestD2 = 100;
        for (const d of miniRect.dots) {
          const dx = px - d.x, dy = py - d.y, d2 = dx * dx + dy * dy;
          if (d2 <= bestD2) { bestD2 = d2; bestDot = d; }
        }
        if (bestDot) {
          cam.targetId = bestDot.id;
          setFollow(true);
        } else {
          const wx = (px - miniRect.mox) / miniRect.mk;
          const wy = (py - miniRect.moy) / miniRect.mk;
          cam.follow = false; focusInit = false; targetZoom = cam.zoom;
          cam.panX = (W / 2 - (wx * k + ox)) * cam.zoom;
          cam.panY = (H / 2 - (wy * k + oy)) * cam.zoom;
        }
        return;
      }
    }
    drag = { x: e.clientX, y: e.clientY, px: cam.panX, py: cam.panY };
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', e => { if (!drag) return; cam.follow = false; focusInit = false; targetZoom = cam.zoom; cam.panX = drag.px + (e.clientX - drag.x); cam.panY = drag.py + (e.clientY - drag.y); });
  cv.addEventListener('pointerup', () => { drag = null; });
  cv.addEventListener('dblclick', resetCam);

  function resetFx() {
    parts = []; debris = []; marks = []; rings = []; shake = 0; flashT = 0;
    if (skids) skids.getContext('2d').clearRect(0, 0, skids.width, skids.height);
  }
  function setTrack(t) {
    if (T !== t) {
      T = t;
      G = geo(t);
      theme = themeFor(T);
      envCache = buildEnvCache(T.env);
      trackArt = buildTrackArt(G, T);
      layout();
    }
  }
  function layout() {
    if (!G) return;
    focusInit = false;
    const fig = cv.parentElement;
    W = Math.max(1, fig.clientWidth); H = Math.max(1, fig.clientHeight); dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    patterns = makePatterns(g);
    const [x0, y0, x1, y1] = G.bounds, m = G.hw * 4.4;
    k = Math.min((W - 16) / (x1 - x0 + 2 * m), (H - 16) / (y1 - y0 + 2 * m));
    ox = (W - (x1 - x0) * k) / 2 - x0 * k; oy = (H - (y1 - y0) * k) / 2 - y0 * k;
    tw = 2 * G.hw * k;
    bg = document.createElement('canvas'); bg.width = cv.width; bg.height = cv.height;
    const bgCtx = bg.getContext('2d'); bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0); paint(bgCtx, 1, null);
    skids = document.createElement('canvas'); skids.width = cv.width; skids.height = cv.height;
    const sg = skids.getContext('2d'); for (const mk of marks) paintMark(sg, mk, true);
  }
  const P = (s, d) => { const q = pose(G, s, d); return { x: q.x * k + ox, y: q.y * k + oy, a: q.a }; };
  const pitD = () => G.pitSide * G.hw * 2.2;
  function pitXY(slot) { const s = (-.5 + slot / 9) * G.hw * 22; return P(s, pitD()); }
  function paint(ctx, zoom = 1, viewRect = null, showDrs = false) {
    const street = T.type === 'street';
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, W, H);
    if (street) {
      ctx.fillStyle = theme.stripe;
      for (let x = 6; x < W; x += 54) for (let y = 6; y < H; y += 42) ctx.fillRect(x, y, 44, 32);
    } else {
      ctx.fillStyle = theme.stripe;
      for (let x = -H; x < W; x += 40) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + 20, 0); ctx.lineTo(x + 20 + H, H); ctx.lineTo(x + H, H); ctx.fill();
      }
      if (patterns.grass) {
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = patterns.grass;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }
    }
    paintEnv(ctx, envCache, theme, patterns, k, ox, oy, zoom, viewRect);
    paintTrack(ctx, G, T, trackArt, theme, patterns, k, ox, oy, tw, zoom, viewRect, showDrs);
  }
  const GLOW = { DRS: '#35c27a', OT: '#8b7bff', P2P: '#ff4f4f', HYB: '#f5c518', DRAFT: 'rgba(255,255,255,.5)' };
  function emit(wx, wy, vx, vy, r, col, life, kind = 'smoke') {
    if (parts.length > 260) parts.shift();
    parts.push({ wx, wy, vx, vy, r, col, t: 0, life, kind });
  }
  function paintMark(sg, m, useDpr = true) {
    sg.save();
    if (useDpr) sg.setTransform(dpr, 0, 0, dpr, 0, 0);
    const q = Number.isFinite(m.wx) && Number.isFinite(m.wy) ? { x: m.wx * k + ox, y: m.wy * k + oy } : P(m.s, m.d);
    if (m.kind === 'skid') {
      const w = m.w * k, len = m.len * k;
      const nx = -Math.sin(m.a) * w, ny = Math.cos(m.a) * w, dx = Math.cos(m.a) * len, dy = Math.sin(m.a) * len;
      sg.strokeStyle = m.col; sg.lineWidth = Math.max(useDpr ? 1.2 : 0.7 / cam.zoom, Math.min(tw * .07, (lastCarW * 0.22) * k)); sg.lineCap = 'round';
      for (const sgn of [-1, 1]) { sg.beginPath(); sg.moveTo(q.x + nx * sgn - dx, q.y + ny * sgn - dy); sg.lineTo(q.x + nx * sgn + dx, q.y + ny * sgn + dy); sg.stroke(); }
    } else {
      const rad = Math.max(useDpr ? 4 : 2 / cam.zoom, m.r * k);
      const gr = sg.createRadialGradient(q.x, q.y, 1, q.x, q.y, rad);
      gr.addColorStop(0, 'rgba(10,10,10,.75)'); gr.addColorStop(1, 'rgba(10,10,10,0)');
      sg.fillStyle = gr; ell(sg, q.x, q.y, rad, rad); sg.fill();
    }
    sg.restore();
  }
  function addMark(m) {
    if (marks.length >= 600) marks.shift();
    marks.push(m);
    if (skids) paintMark(skids.getContext('2d'), m, true);
  }
  function skidMark(s, d, a, w, col, len) { addMark({ kind: 'skid', s, d, a, w, col, len }); }
  function skidMarkWorld(wx, wy, a, w, col, len) { addMark({ kind: 'skid', wx, wy, a, w, col, len }); }
  function scorchMark(s, d, r) { addMark({ kind: 'scorch', s, d, r }); }
  function carWorldPose(c) {
    if (Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.theta) && !(c.pitT > 0 && (!c.pitState || c.pitState === 'none'))) {
      return { x: c.x, y: c.y, a: c.theta };
    }
    return c.pitT > 0 ? pose(G, G.pit.stalls[c.id % 10], G.pit.laneD) : pose(G, c.s, c.d);
  }
  function addDebris(wx, wy, vx, vy, kind, col, carW) {
    let w, h;
    if (kind === 'rubber') {
      w = carW * (0.08 + Math.random() * 0.06);
      h = carW * (0.05 + Math.random() * 0.04);
    } else if (kind === 'carbon') {
      w = carW * (0.14 + Math.random() * 0.14);
      h = carW * (0.05 + Math.random() * 0.05);
    } else {
      w = carW * (0.16 + Math.random() * 0.16);
      h = carW * (0.07 + Math.random() * 0.06);
    }
    debris.push({ wx, wy, vx, vy, ang: Math.random() * 6.28, va: (Math.random() - .5) * 12, col, kind, w, h, t: 0 });
  }
  function onEvents(evs, R) {
    if (!G || !R) return;
    const u = G.hw, carW = R.W || R.L * 0.4;
    for (const e of evs) {
      if (e.type === 'lockup') {
        const q = pose(G, e.s, e.d);
        skidMark(e.s, e.d, q.a + e.c.yaw, R.L * .18, 'rgba(12,12,12,.65)', R.L * .45);
        for (let i = 0; i < 4; i++) emit(q.x, q.y, (Math.random() - .5) * u * 1.1, (Math.random() - .5) * u * 1.1, carW * (.14 + Math.random() * .10), 'rgba(235,235,235,.32)', .75);
      } else if (e.type === 'rub') {
        const q = pose(G, e.s, e.d);
        for (let i = 0; i < 5; i++) { const a = Math.random() * 6.28, sp = u * (2.5 + Math.random() * 4); emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, carW * .04, '#ffd24d', .22, 'spark'); }
      } else if (e.type === 'contact') {
        const q = pose(G, e.b.s, e.b.d), mine = e.a.me || e.b.me, sh = e.tier === 'shunt';
        if (e.sev > .35) rings.push({ wx: q.x, wy: q.y, maxR: R.L * (1.6 + e.sev * (sh ? 1.1 : .7)), col: mine ? '#ff4f4f' : '#ffd24d', t: 0, life: .35 });
        for (let i = 0; i < (sh ? 14 : 10); i++) { const a = Math.random() * 6.28, sp = u * (3.5 + Math.random() * 6); emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, carW * .05, '#ffd24d', .32, 'spark'); }
        for (let i = 0; i < (sh ? 7 : 4); i++) {
          const a = Math.random() * 6.28, sp = u * (1.5 + Math.random() * 3.2);
          const dk = i % 3 === 0 ? 'rubber' : i % 2 ? 'body' : 'carbon';
          const col = dk === 'rubber' ? '#141414' : dk === 'carbon' ? '#1a1d22' : e.b.c1;
          addDebris(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, dk, col, carW);
        }
        if (mine) { shake = Math.max(shake, sh ? 9 : 6); flashT = sh ? .3 : .2; } else if (e.sev > .6) shake = Math.max(shake, sh ? 5 : 3);
      } else if (e.type === 'wall') {
        const q = pose(G, e.s, e.d);
        rings.push({ wx: q.x, wy: q.y, maxR: R.L * (e.fire > .4 ? 2.8 : 2.0), col: e.fire > .4 ? '#ff551a' : '#ffae33', t: 0, life: .38 });
        for (let i = 0; i < 16; i++) { const a = Math.random() * 6.28, sp = u * (4 + Math.random() * 7); emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, carW * .06, '#ffae33', .35, 'spark'); }
        for (let i = 0; i < 7; i++) {
          const a = Math.random() * 6.28, sp = u * (1.8 + Math.random() * 3.8);
          const dk = i % 3 === 0 ? 'carbon' : i % 4 === 1 ? 'rubber' : 'body';
          const col = dk === 'rubber' ? '#141414' : dk === 'carbon' ? '#1a1d22' : (i % 2 ? e.c.c1 : e.c.c2);
          addDebris(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, dk, col, carW);
        }
        if (e.fire > .4) {
          scorchMark(e.s, e.d, R.L * .9);
          for (let i = 0; i < 8; i++) emit(q.x + (Math.random() - .5) * u * .4, q.y + (Math.random() - .5) * u * .4, (Math.random() - .5) * u * 1.8, (Math.random() - .5) * u * 1.8, u * (.45 + Math.random() * .4), i < 3 ? '#fff3a1' : '#ff6a1a', .42, 'fire');
        }
        if (e.c.me) { shake = Math.max(shake, 9.5); flashT = .35; } else if (e.imp > .45) shake = Math.max(shake, 4.5);
      }
    }
  }
  function drawMinimap(R) {
    const mw = Math.min(170, Math.round(W * 0.26));
    const mh = Math.round(mw * 115 / 170);
    const mx0 = 12, my0 = H - mh - 12;
    const [bx0, by0, bx1, by1] = G.bounds;
    const mk = Math.min((mw - 16) / Math.max(1, bx1 - bx0), (mh - 16) / Math.max(1, by1 - by0));
    const mox = mx0 + (mw - (bx1 - bx0) * mk) / 2 - bx0 * mk;
    const moy = my0 + (mh - (by1 - by0) * mk) / 2 - by0 * mk;
    g.save();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = 'rgba(15,18,22,.72)';
    g.strokeStyle = 'rgba(255,255,255,.16)';
    g.lineWidth = 1;
    rr(g, mx0, my0, mw, mh, 8);
    g.fill();
    g.stroke();
    // Circuit outline
    g.strokeStyle = 'rgba(220,225,232,.55)';
    g.lineWidth = 2;
    g.beginPath();
    for (let i = 0; i < G.N; i++) {
      const px = G.cx[i] * mk + mox, py = G.cy[i] * mk + moy;
      i ? g.lineTo(px, py) : g.moveTo(px, py);
    }
    g.closePath();
    g.stroke();
    // Start tick
    const s0 = pose(G, 0, 0);
    g.strokeStyle = '#ffffff';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(s0.x * mk + mox - Math.sin(s0.a) * 4, s0.y * mk + moy + Math.cos(s0.a) * 4);
    g.lineTo(s0.x * mk + mox + Math.sin(s0.a) * 4, s0.y * mk + moy - Math.cos(s0.a) * 4);
    g.stroke();
    // Current viewport box
    const cx0 = (-W / 2 - cam.panX) / cam.zoom + W / 2;
    const cx1 = (W / 2 - cam.panX) / cam.zoom + W / 2;
    const cy0 = (-H / 2 - cam.panY) / cam.zoom + H / 2;
    const cy1 = (H / 2 - cam.panY) / cam.zoom + H / 2;
    const vx0 = ((cx0 - ox) / k) * mk + mox, vy0 = ((cy0 - oy) / k) * mk + moy;
    const vx1 = ((cx1 - ox) / k) * mk + mox, vy1 = ((cy1 - oy) / k) * mk + moy;
    g.strokeStyle = 'rgba(255,255,255,.5)';
    g.lineWidth = 1;
    g.strokeRect(vx0, vy0, vx1 - vx0, vy1 - vy0);
    // Safety car dot
    if (R.sc > 0 && R.scLead) {
      const sq = pose(G, R.scLead.s + R.L * 2.2, R.scLead.d);
      g.fillStyle = '#f5c518';
      ell(g, sq.x * mk + mox, sq.y * mk + moy, 2.5, 2.5);
      g.fill();
    }
    // Colored car dots (player on top)
    const dots = [];
    const sorted = [...R.cars].sort((a, b) => (a.me - b.me) || (a.id === cam.targetId ? 1 : 0));
    for (const c of sorted) {
      const wq = carWorldPose(c);
      const dx = wq.x * mk + mox, dy = wq.y * mk + moy;
      dots.push({ id: c.id, x: dx, y: dy });
      const rad = c.me ? 3.5 : 2.3;
      g.fillStyle = c.c1 || '#fff';
      ell(g, dx, dy, rad, rad);
      g.fill();
      if (c.me || c.id === cam.targetId) {
        g.strokeStyle = c.me ? '#fff' : '#f5c518';
        g.lineWidth = 1.2;
        g.stroke();
      }
    }
    miniRect = { x: mx0, y: my0, w: mw, h: mh, mk, mox, moy, dots };
    g.restore();
  }
  function drawPositionTags(R, tgt) {
    const ranked = [...R.cars].sort((a, b) => (a.out - b.out) || (b.p - a.p));
    const rankOf = new Map();
    ranked.forEach((c, i) => rankOf.set(c.id, i + 1));
    const refCar = tgt || R.cars.find(c => c.me) || R.cars[0];
    const refPos = carWorldPose(refCar);
    const placed = [];
    g.save();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.font = '700 10px "Titillium Web",sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const c of ranked) {
      if (c.out && !c.me && c.id !== cam.targetId) continue;
      const wq = carWorldPose(c);
      const dist = Math.hypot(wq.x - refPos.x, wq.y - refPos.y);
      if (!c.me && c.id !== cam.targetId && dist > 22) continue;
      const sx = ((wq.x * k + ox) - W / 2) * cam.zoom + W / 2 + cam.panX;
      const tagOffset = Math.min(36, Math.max(16, (R.L || 4.8) * k * cam.zoom * 0.55 + 10));
      let sy = ((wq.y * k + oy) - H / 2) * cam.zoom + H / 2 + cam.panY - tagOffset;
      if (sx < 20 || sx > W - 20 || sy < 14 || sy > H - 14) continue;
      const label = c.me ? `P${rankOf.get(c.id)} · YOU` : `P${rankOf.get(c.id)}`;
      const pw = g.measureText(label).width + 10, ph = 16;
      for (const b of placed) {
        if (Math.abs(sx - b.x) < (pw + b.w) / 2 + 2 && Math.abs(sy - b.y) < ph + 2) sy = b.y - ph - 3;
      }
      placed.push({ x: sx, y: sy, w: pw });
      g.fillStyle = c.me ? 'rgba(20,24,30,.88)' : 'rgba(15,18,22,.72)';
      g.strokeStyle = c.me ? '#ffffff' : (c.id === cam.targetId ? '#f5c518' : 'rgba(255,255,255,.22)');
      g.lineWidth = 1;
      rr(g, sx - pw / 2, sy - ph / 2, pw, ph, 4);
      g.fill();
      g.stroke();
      g.fillStyle = c.me ? '#ffffff' : '#e0e4ec';
      g.fillText(label, sx, sy + 0.5);
    }
    g.restore();
  }
  function draw(R, kind, floaters, dt = .016) {
    fxT += dt;
    if (R?.L) lastCarL = R.L;
    if (R?.W) lastCarW = R.W;
    if (calm) { shake = 0; flashT = 0; }
    if (shake > 0) shake = Math.max(0, shake - dt * 22);
    if (flashT > 0) flashT = Math.max(0, flashT - dt);
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height);
    const tgt = R && R.cars[0] ? (R.cars[cam.targetId] || R.cars[0]) : null;
    if (cam.follow && tgt && G) {
      const wq = carWorldPose(tgt);
      const mq = { x: wq.x * k + ox, y: wq.y * k + oy, a: wq.a };
      let ang = mq.a;
      if (tgt.pitT <= 0 && !Number.isFinite(tgt.theta)) {
        const ra = P(tgt.s - R.L * .35, tgt.d), fa = P(tgt.s + R.L * .35, tgt.d + (tgt.in?.str || 0) * G.hw * .12);
        ang = Math.atan2(fa.y - ra.y, fa.x - ra.x) + tgt.yaw;
      }
      const spdFrac = Math.min(1, (tgt.v || 0) / Math.max(1, R.k || 50));
      const mz = maxZoom();
      if (!manualZoom) {
        const baseZoom = Math.max(2.0, Math.min(12, W / (120 * Math.max(0.01, k))));
        targetZoom = Math.max(1, Math.min(mz, baseZoom * (1.10 - 0.22 * spdFrac)));
      }
      const zoomScale = Math.min(1, 3.5 / Math.max(1, cam.zoom));
      let aheadM = (8 + 26 * spdFrac) * (T.type === 'kart' ? 0.55 : 1) * zoomScale;
      const slideT = tgt.spinT > 0 ? 1 : Math.min(1, Math.max(0, (Math.abs(tgt.beta || 0) - 0.15) / 0.25));
      aheadM *= 1 - 0.65 * slideT;
      const ax = Math.cos(ang) * aheadM * k, ay = Math.sin(ang) * aheadM * k;
      const wantFX = mq.x + ax, wantFY = mq.y + ay;
      if (!focusInit) {
        focusX = wantFX; focusY = wantFY; focusInit = true;
      } else {
        const af = calm ? 1 : 1 - Math.exp(-Math.min(14, 10 + cam.zoom * 0.08) * dt);
        focusX += (wantFX - focusX) * af;
        focusY += (wantFY - focusY) * af;
      }
      const az = calm ? 1 : 1 - Math.exp(-(manualZoom ? 12 : 2.5) * dt);
      cam.zoom += (targetZoom - cam.zoom) * az;
      if (Math.abs(targetZoom - cam.zoom) < 0.001) cam.zoom = targetZoom;
      cam.zoom = Math.max(1, Math.min(mz, cam.zoom));
      const panBlend = Math.min(1, Math.max(0, (cam.zoom - 1) / 0.35));
      cam.panX = (W / 2 - focusX) * cam.zoom * panBlend;
      cam.panY = (H / 2 - focusY) * cam.zoom * panBlend;
    } else if (!cam.follow) {
      if (Math.abs(targetZoom - cam.zoom) > 0.0005) {
        const oldZ = cam.zoom;
        const az = calm ? 1 : 1 - Math.exp(-12 * dt);
        cam.zoom += (targetZoom - cam.zoom) * az;
        if (Math.abs(targetZoom - cam.zoom) < 0.002) cam.zoom = targetZoom;
        cam.zoom = Math.max(1, Math.min(maxZoom(), cam.zoom));
        const s = cam.zoom / oldZ;
        const ax = zoomAnchor ? zoomAnchor.mx : 0, ay = zoomAnchor ? zoomAnchor.my : 0;
        cam.panX = ax - (ax - cam.panX) * s;
        cam.panY = ay - (ay - cam.panY) * s;
        if (targetZoom <= 1.01 && oldZ > 1) {
          const pull = Math.min(1, Math.max(0, (cam.zoom - 1) / (oldZ - 1)));
          cam.panX *= pull;
          cam.panY *= pull;
        }
      }
      if (cam.zoom <= 1.01 && targetZoom <= 1.01) {
        cam.zoom = 1; targetZoom = 1; cam.panX = 0; cam.panY = 0;
      }
    }
    const sx = shake > 0 ? (Math.random() - .5) * 2 * shake * dpr : 0, sy = shake > 0 ? (Math.random() - .5) * 2 * shake * dpr : 0;
    g.save();
    g.setTransform(dpr, 0, 0, dpr, sx, sy);
    g.translate(W / 2 + cam.panX, H / 2 + cam.panY);
    g.scale(cam.zoom, cam.zoom);
    g.translate(-W / 2, -H / 2);
    let viewRect = null;
    if (G && cam.zoom > 1.15) {
      const cx0 = (-W / 2 - cam.panX) / cam.zoom + W / 2;
      const cx1 = (W / 2 - cam.panX) / cam.zoom + W / 2;
      const cy0 = (-H / 2 - cam.panY) / cam.zoom + H / 2;
      const cy1 = (H / 2 - cam.panY) / cam.zoom + H / 2;
      const pad = G.hw * 6;
      viewRect = [(cx0 - ox) / k - pad, (cy0 - oy) / k - pad, (cx1 - ox) / k + pad, (cy1 - oy) / k + pad];
    }
    if (cam.zoom <= 1.15) {
      if (bg) g.drawImage(bg, 0, 0, W, H);
      if (skids) g.drawImage(skids, 0, 0, W, H);
    } else if (G) {
      paint(g, cam.zoom, viewRect, !!(R?.feat?.drs));
      for (const mk of marks) {
        if (viewRect) {
          const wq = Number.isFinite(mk.wx) ? { x: mk.wx, y: mk.wy } : pose(G, mk.s, mk.d);
          if (wq.x < viewRect[0] || wq.x > viewRect[2] || wq.y < viewRect[1] || wq.y > viewRect[3]) continue;
        }
        paintMark(g, mk, false);
      }
    }
    if (!R || !G) { g.restore(); miniRect = null; return; }
    const invZ = 1 / cam.zoom, L = R.L * k, carW = R.W || R.L * 0.4, screenL = L * cam.zoom, visL = Math.max(L, 10 * invZ), u = G.hw;
    for (let i = debris.length - 1; i >= 0; i--) {
      const d = debris[i];
      if (d.t < .7) { d.wx += d.vx * dt; d.wy += d.vy * dt; d.vx *= Math.exp(-4.5 * dt); d.vy *= Math.exp(-4.5 * dt); d.ang += d.va * dt; }
      d.t += dt;
      if (d.t >= 14) { debris.splice(i, 1); continue; }
      const alpha = d.t > 8 ? Math.max(0, 1 - (d.t - 8) / 6) : 1;
      g.save(); g.globalAlpha = alpha; g.translate(d.wx * k + ox, d.wy * k + oy); g.rotate(d.ang); g.fillStyle = d.col;
      const dw = Math.max(1.5 * invZ, (d.w || carW * .16) * k), dh = Math.max(1.0 * invZ, (d.h || carW * .07) * k);
      if (d.kind === 'carbon' || d.kind === 'body') {
        poly(g, [[-dw * .5, -dh * .4], [dw * .45, -dh * .5], [dw * .5, dh * .35], [-dw * .35, dh * .5]]);
        g.fill();
      } else {
        g.fillRect(-dw / 2, -dh / 2, dw, dh);
      }
      g.restore();
    }
    if (debris.length > 80) debris.splice(0, debris.length - 80);

    const cars = [...R.cars].sort((a, b) => (a.out - b.out) || (a.ghost - b.ghost) || (a.me - b.me));
    for (const c of cars) {
      const wq = carWorldPose(c);
      const q = { x: wq.x * k + ox, y: wq.y * k + oy, a: wq.a };
      let ang = q.a;
      if (c.pitT <= 0 && !Number.isFinite(c.theta)) {
        const ra = P(c.s - R.L * .35, c.d), fa = P(c.s + R.L * .35, c.d + (c.in?.str || 0) * G.hw * .12);
        ang = Math.atan2(fa.y - ra.y, fa.x - ra.x) + c.yaw;
      }
      if (c.pitT <= 0 && !c.out && wq) {
        const lockup = c.frontSat >= 1.0 && (c.in?.brk || 0) > 0.5;
        const wheelspin = c.rearSat >= 1.02 && (c.in?.thr || 0) > 0.7 && c.v < R.k * 0.45;
        const bigSlide = c.spinT > 0 || Math.abs(c.beta || 0) > 0.35;
        if ((lockup || wheelspin || bigSlide) && Math.random() < .30) {
          skidMarkWorld(wq.x, wq.y, ang, R.L * .18, 'rgba(15,15,15,.32)', R.L * .16);
          emit(wq.x, wq.y, (Math.random() - .5) * carW * 1.1, (Math.random() - .5) * carW * 1.1, carW * (.14 + Math.random() * .10), 'rgba(230,230,230,.28)', .45);
        }
        if ((c.surface === 'grass' || c.offTrack) && Math.random() < .35) emit(wq.x, wq.y, (Math.random() - .5) * carW * 1.4, (Math.random() - .5) * carW * 1.4, carW * (.20 + Math.random() * .06), 'rgba(166,138,98,.42)', .42);
        if (c.surface === 'gravel' && Math.random() < .45) emit(wq.x, wq.y, (Math.random() - .5) * carW * 1.6, (Math.random() - .5) * carW * 1.6, carW * (.20 + Math.random() * .08), 'rgba(195,182,155,.52)', .38);
      }
      if (c.fire > 0 && wq) {
        if (Math.random() < .65) emit(wq.x + (Math.random() - .5) * u * .4, wq.y + (Math.random() - .5) * u * .4, (Math.random() - .5) * u * .9, -u * (1.2 + Math.random()), u * (.22 + c.fire * .35), 'rgba(40,42,46,.55)', .75);
        if (c.fire > .25 && Math.random() < .75) emit(wq.x + (Math.random() - .5) * u * .3, wq.y + (Math.random() - .5) * u * .3, (Math.random() - .5) * u, -u * (.6 + Math.random() * .8), u * (.22 + c.fire * .35), Math.random() < .5 ? '#ff6a1a' : '#ffd23f', .25, 'fire');
      }
      g.save();
      if (c.ghost) g.globalAlpha = .45;
      if (c.out) g.globalAlpha = c.rec === 'done' ? .55 : .85;
      if (screenL < 8) {
        drawCarDot(g, q.x, q.y, 7 * invZ, c.c1, c.c2, c.num, c.me, c.id === cam.targetId);
        g.restore(); g.globalAlpha = 1;
      } else {
        g.translate(q.x, q.y);
        if (c.me && !c.out) { g.fillStyle = 'rgba(255,255,255,.18)'; ell(g, 0, 0, L * .85, L * .85); g.fill(); }
        else if (c.id === cam.targetId && !c.me) { g.fillStyle = 'rgba(245,197,24,.3)'; ell(g, 0, 0, L * .9, L * .9); g.fill(); }
        g.rotate(ang);
        if (c.braking && c.pitT <= 0 && !c.out) { g.fillStyle = 'rgba(255,40,30,.75)'; ell(g, -L * .52, -L * .14, L * .09, L * .065); g.fill(); ell(g, -L * .52, L * .14, L * .09, L * .065); g.fill(); }
        if (c.boost && c.pitT <= 0 && !c.out) { g.strokeStyle = GLOW[c.boost]; g.lineWidth = Math.max(1.5 * invZ, L * .14); g.beginPath(); g.moveTo(-L * .55, 0); g.lineTo(-L * 1.35, 0); g.stroke(); }
        if (c.draftT > .35 && c.pitT <= 0 && !c.out) { g.strokeStyle = 'rgba(255,255,255,.22)'; g.lineWidth = Math.max(0.8 * invZ, L * .06); for (const sg of [-1, 1]) { g.beginPath(); g.moveTo(-L * .45, sg * L * .22); g.lineTo(-L * 1.15, sg * L * .25); g.stroke(); } }
        drawCar(g, kind, L, c.c1, c.c2, c.num, c.in?.str || 0, ang);
        g.restore(); g.globalAlpha = 1;
        const mw = 5 * invZ, mh = 7 * invZ, my = q.y - L * .75 - 2 * invZ;
        if (c.me) { g.fillStyle = '#fff'; poly(g, [[q.x, my], [q.x - mw, my - mh], [q.x + mw, my - mh]]); g.fill(); }
        else if (c.id === cam.targetId) { g.fillStyle = '#f5c518'; poly(g, [[q.x, my], [q.x - mw, my - mh], [q.x + mw, my - mh]]); g.fill(); }
        if (c.pitT > 0 && c.pitDur > 0) {
          g.strokeStyle = '#35c27a'; g.lineWidth = 2.5 * invZ; g.beginPath();
          g.arc(q.x, q.y, L * .8, -Math.PI / 2, -Math.PI / 2 + Math.min(1, 1 - c.pitT / c.pitDur) * Math.PI * 2); g.stroke();
        }
      }
    }

    // Safety car
    if (R.sc > 0 && R.scLead) {
      const sq = P(R.scLead.s + R.L * 2.2, R.scLead.d);
      g.save(); g.translate(sq.x, sq.y); g.rotate(sq.a);
      drawCar(g, 'gt', visL * 1.05, '#e8eaee', '#111', null, 0, sq.a);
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
        g.strokeStyle = p.col; g.lineWidth = Math.max(1.0 * invZ, Math.min(2.5 * invZ, p.r * k)); g.lineCap = 'round';
        g.beginPath(); g.moveTo(sx0, sy0); g.lineTo(sx0 - p.vx * k * .04, sy0 - p.vy * k * .04); g.stroke();
      } else {
        g.fillStyle = p.col;
        const pr = p.r * k * (p.kind === 'smoke' ? 1 + p.t * 0.65 : 1);
        ell(g, sx0, sy0, pr, pr); g.fill();
      }
    }
    g.globalAlpha = 1;

    g.textAlign = 'center'; g.font = `700 ${14 * invZ}px "Titillium Web",sans-serif`;
    for (const f of floaters) { g.globalAlpha = Math.max(0, 1 - f.t / 1.4); g.fillStyle = '#35c27a'; g.fillText(f.txt, f.x, f.y - (16 + f.t * 28) * invZ); }
    g.globalAlpha = 1;
    g.restore();

    if (cam.zoom > 1.35) {
      drawPositionTags(R, tgt);
      drawMinimap(R);
    } else {
      miniRect = null;
    }

    if (flashT > 0) {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = `rgba(227,38,27,${(flashT / .35) * .22})`;
      g.fillRect(0, 0, W, H);
    }
  }
  return { setTrack, layout, draw, resetFx, onEvents, setFollow, setTarget, zoomBy, resetCam, getCam: () => ({ ...cam, maxZoom: maxZoom() }), at: (s, d) => P(s, d || 0) };
}
