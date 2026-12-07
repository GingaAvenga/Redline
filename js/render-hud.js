// 2D HUD canvas overlay: minimap, position tags, overview LOD dots, pit rings, floaters, and acoustic ray debug.
import { pose } from './geometry.js';
import { drawCarDot, rr, ell } from './render-art.js';

export function createHudOverlay(hg, view) {
  const { toWorld, carWorldPose, projectTo2D } = view;
  let miniRect = null;

  function drawMinimap(R, targetX, targetZ, halfW, halfH) {
    const { G, W, H, cx0, cy0, scale, cam, camMode, elevation: ELEVATION } = view.getState();
    const mw = Math.min(170, Math.round(W * 0.26));
    const mh = Math.round(mw * 115 / 170);
    const mx0 = 12, my0 = H - mh - 12;
    const [bx0, by0, bx1, by1] = G.bounds;
    const mk = Math.min((mw - 16) / Math.max(1, bx1 - bx0), (mh - 16) / Math.max(1, by1 - by0));
    const mox = mx0 + (mw - (bx1 - bx0) * mk) / 2 - bx0 * mk;
    const moy = my0 + (mh - (by1 - by0) * mk) / 2 - by0 * mk;

    hg.save();
    hg.fillStyle = 'rgba(15,18,22,.78)';
    hg.strokeStyle = 'rgba(255,255,255,.18)';
    hg.lineWidth = 1;
    rr(hg, mx0, my0, mw, mh, 8);
    hg.fill();
    hg.stroke();

    // Circuit loop
    hg.strokeStyle = 'rgba(220,226,234,.62)';
    hg.lineWidth = 2;
    hg.beginPath();
    for (let i = 0; i < G.N; i++) {
      const px = G.cx[i] * mk + mox, py = G.cy[i] * mk + moy;
      i ? hg.lineTo(px, py) : hg.moveTo(px, py);
    }
    hg.closePath();
    hg.stroke();

    // Start tick
    const s0 = pose(G, 0, 0);
    hg.strokeStyle = '#ffffff';
    hg.lineWidth = 1.5;
    hg.beginPath();
    hg.moveTo(s0.x * mk + mox - Math.sin(s0.a) * 4, s0.y * mk + moy + Math.cos(s0.a) * 4);
    hg.lineTo(s0.x * mk + mox + Math.sin(s0.a) * 4, s0.y * mk + moy - Math.cos(s0.a) * 4);
    hg.stroke();

    // Camera viewport footprint box
    const camMX = targetX / scale + cx0, camMY = targetZ / scale + cy0;
    const vwM = (halfW * 2) / scale, vhM = (halfH * 2 / (camMode === 'top' ? 1 : Math.sin(ELEVATION))) / scale;
    hg.strokeStyle = 'rgba(255,255,255,.45)';
    hg.lineWidth = 1;
    hg.strokeRect((camMX - vwM / 2) * mk + mox, (camMY - vhM / 2) * mk + moy, vwM * mk, vhM * mk);

    // Safety car dot
    if (R.sc > 0 && (R.scCar || R.scLead)) {
      const sq = R.scCar ? { x: R.scCar.x, y: R.scCar.y } : pose(G, R.scLead.s + R.L * 2.2, R.scLead.d);
      hg.fillStyle = '#f5c518';
      ell(hg, sq.x * mk + mox, sq.y * mk + moy, 2.5, 2.5);
      hg.fill();
    }

    // Car dots
    const dots = [];
    const sorted = [...R.cars].sort((a, b) => (a.me - b.me) || (a.id === cam.targetId ? 1 : 0));
    for (const c of sorted) {
      const wq = carWorldPose(c);
      const dx = wq.x * mk + mox, dy = wq.y * mk + moy;
      dots.push({ id: c.id, x: dx, y: dy });
      const rad = c.me ? 3.5 : 2.3;
      hg.fillStyle = c.c1 || '#fff';
      ell(hg, dx, dy, rad, rad);
      hg.fill();
      if (c.me || c.id === cam.targetId) {
        hg.strokeStyle = c.me ? '#fff' : '#f5c518';
        hg.lineWidth = 1.2;
        hg.stroke();
      }
    }
    miniRect = { x: mx0, y: my0, w: mw, h: mh, mk, mox, moy, dots };
    hg.restore();
  }

  function drawPositionTags(R, tgt) {
    const { W, H, scale, cam } = view.getState();
    const ranked = [...R.cars].sort((a, b) => (a.out - b.out) || (b.p - a.p));
    const rankOf = new Map();
    ranked.forEach((c, i) => rankOf.set(c.id, i + 1));
    const refCar = tgt || R.cars.find(c => c.me) || R.cars[0];
    const refPos = carWorldPose(refCar);
    const placed = [];

    hg.save();
    hg.font = '700 10px "Titillium Web",sans-serif';
    hg.textAlign = 'center';
    hg.textBaseline = 'middle';
    for (const c of ranked) {
      if (c.out && !c.me && c.id !== cam.targetId) continue;
      const wq = carWorldPose(c);
      const dist = Math.hypot(wq.x - refPos.x, wq.y - refPos.y);
      if (!c.me && c.id !== cam.targetId && dist > 35) continue;
      const w = toWorld(wq.x, wq.y, c.s, c.d);
      const sp = projectTo2D(w.x, w.y + Math.max(0.25, (R.L || 4.8) * scale * 0.45), w.z);
      if (!sp.vis || sp.x < 24 || sp.x > W - 24 || sp.y < 18 || sp.y > H - 18) continue;
      let sy = sp.y - 16;
      const label = c.me ? `P${rankOf.get(c.id)} · YOU` : `P${rankOf.get(c.id)}`;
      const pw = hg.measureText(label).width + 10, ph = 16;
      for (const b of placed) {
        if (Math.abs(sp.x - b.x) < (pw + b.w) / 2 + 2 && Math.abs(sy - b.y) < ph + 2) sy = b.y - ph - 3;
      }
      placed.push({ x: sp.x, y: sy, w: pw });
      hg.fillStyle = c.me ? 'rgba(20,24,30,.88)' : 'rgba(15,18,22,.74)';
      hg.strokeStyle = c.me ? '#ffffff' : (c.id === cam.targetId ? '#f5c518' : 'rgba(255,255,255,.22)');
      hg.lineWidth = 1;
      rr(hg, sp.x - pw / 2, sy - ph / 2, pw, ph, 4);
      hg.fill();
      hg.stroke();
      hg.fillStyle = c.me ? '#ffffff' : '#e0e4ec';
      hg.fillText(label, sp.x, sy + 0.5);
    }
    hg.restore();
  }

  function drawHudOverlay(R, tgt, floaters, targetX, targetZ, halfW, halfH, carL, useDotAssist) {
    const { G, W, H, dpr, cx0, cy0, scale, cam, showAcousticOverlay, audioDbg, flashT } = view.getState();
    // 2D HUD Overlay
    hg.setTransform(dpr, 0, 0, dpr, 0, 0);
    hg.clearRect(0, 0, W, H);
    if (G) {
      const lp3 = pose(G, 0, G.pit.side * (Math.abs(G.pit.laneD) + G.pit.halfW + 3.2));
      const lw = toWorld(lp3.x, lp3.y, 0, 0);
      const lp = projectTo2D(lw.x, lw.y + 0.5, lw.z);
      if (lp.vis) {
        hg.fillStyle = 'rgba(255,255,255,0.78)';
        hg.font = '700 11px "Titillium Web",sans-serif';
        hg.textAlign = 'center';
        hg.textBaseline = 'middle';
        hg.fillText('PIT', lp.x, lp.y);
      }
    }
    if (R && G) {
      // Overview LOD dots when cars are tiny on huge tracks
      if (useDotAssist) {
        const sorted = [...R.cars].sort((a, b) => (a.me - b.me) || (a.id === cam.targetId ? 1 : 0));
        for (const c of sorted) {
          const wq = carWorldPose(c);
          const w = toWorld(wq.x, wq.y, c.s, c.d);
          const sp = projectTo2D(w.x, w.y + 0.2, w.z);
          if (!sp.vis) continue;
          hg.save();
          if (c.ghost) hg.globalAlpha = 0.45;
          if (c.out) hg.globalAlpha = c.rec === 'done' ? 0.5 : 0.8;
          drawCarDot(hg, sp.x, sp.y, 6.2, c.c1, c.c2, c.num, c.me, c.id === cam.targetId);
          hg.restore();
        }
      } else {
        for (const c of R.cars) {
          if (!c.me && c.id !== cam.targetId && !(c.pitT > 0 && c.pitDur > 0)) continue;
          const wq = carWorldPose(c);
          const w = toWorld(wq.x, wq.y, c.s, c.d);
          const sp = projectTo2D(w.x, w.y + Math.max(0.35, carL * 0.48), w.z);
          if (!sp.vis) continue;
          if (c.me || c.id === cam.targetId) {
            hg.fillStyle = c.me ? '#ffffff' : '#f5c518';
            hg.beginPath();
            hg.moveTo(sp.x, sp.y - 6);
            hg.lineTo(sp.x - 5.5, sp.y - 15);
            hg.lineTo(sp.x + 5.5, sp.y - 15);
            hg.closePath();
            hg.fill();
          }
          if (c.pitT > 0 && c.pitDur > 0) {
            hg.strokeStyle = '#35c27a';
            hg.lineWidth = 2.5;
            hg.beginPath();
            hg.arc(sp.x, sp.y + 6, 14, -Math.PI / 2, -Math.PI / 2 + Math.min(1, 1 - c.pitT / c.pitDur) * Math.PI * 2);
            hg.stroke();
          }
        }
      }

      // Floating payout text
      hg.textAlign = 'center';
      hg.font = '700 14px "Titillium Web",sans-serif';
      for (const f of floaters) {
        const fp = projectTo2D(f.x, 1.2, f.y);
        if (!fp.vis) continue;
        hg.globalAlpha = Math.max(0, 1 - f.t / 1.4);
        hg.fillStyle = '#35c27a';
        hg.fillText(f.txt, fp.x, fp.y - 16 - f.t * 28);
      }
      hg.globalAlpha = 1;

      if (cam.zoom > 1.35) {
        drawPositionTags(R, tgt);
        drawMinimap(R, targetX, targetZ, halfW, halfH);
      } else {
        miniRect = null;
      }
    }

    if (showAcousticOverlay && audioDbg && G) {
      const m = audioDbg.mic;
      const mp = m ? projectTo2D((m.x - cx0) * scale, m.z * scale, (m.y - cy0) * scale) : null;
      const micScr = (mp && mp.vis) ? mp : { x: W * 0.5, y: H * 0.94, vis: false };
      hg.save();
      if (Array.isArray(audioDbg.rays)) {
        for (const r of audioDbg.rays) {
          const cp = projectTo2D((r.carX - cx0) * scale, r.carZ * scale, (r.carY - cy0) * scale);
          if (!cp.vis) continue;
          hg.lineWidth = r.focus ? 2 : 1.1;
          hg.strokeStyle = r.occludedWalls > 0
            ? 'rgba(255,95,80,0.72)'
            : r.forestMeters > 8
              ? 'rgba(72,216,130,0.72)'
              : 'rgba(86,204,242,0.68)';
          hg.setLineDash([]);
          hg.beginPath();
          hg.moveTo(cp.x, cp.y);
          hg.lineTo(micScr.x, micScr.y);
          hg.stroke();

          if (Array.isArray(r.reflections)) {
            for (const rf of r.reflections) {
              const hp = projectTo2D((rf.hitX - cx0) * scale, rf.hitZ * scale, (rf.hitY - cy0) * scale);
              if (!hp.vis) continue;
              hg.strokeStyle = 'rgba(245,197,24,0.85)';
              hg.lineWidth = r.focus ? 1.5 : 1.0;
              hg.setLineDash([4, 4]);
              hg.beginPath();
              hg.moveTo(cp.x, cp.y);
              hg.lineTo(hp.x, hp.y);
              hg.lineTo(micScr.x, micScr.y);
              hg.stroke();
              hg.setLineDash([]);
              hg.fillStyle = '#f5c518';
              hg.beginPath();
              hg.arc(hp.x, hp.y, 3.2, 0, Math.PI * 2);
              hg.fill();
            }
          }
        }
        if (micScr.vis) {
          hg.fillStyle = '#ffffff';
          hg.strokeStyle = '#111111';
          hg.lineWidth = 2;
          hg.beginPath();
          hg.arc(micScr.x, micScr.y, 4.5, 0, Math.PI * 2);
          hg.fill();
          hg.stroke();
        }
      }

      const fd = audioDbg.focusDrivetrain;
      const fr = Array.isArray(audioDbg.rays) ? (audioDbg.rays.find(x => x.focus) || audioDbg.rays[0]) : null;
      const rm = audioDbg.reverbMix || { concrete: 0, forest: 0, open: 1 };
      const lines = [
        `ACOUSTIC RAYS ${audioDbg.running ? 'LIVE' : 'MUTED'}`,
        fd ? `G${fd.gear} · ${Math.round(fd.rpm)} RPM · Load ${Math.round(fd.load * 100)}%` : 'Drivetrain idle',
        fr ? `Delay ${fr.delayMs.toFixed(1)} ms · Dist ${fr.dist.toFixed(0)} m · Occl ${fr.occludedWalls}` : 'No active ray',
        `Reverb C:${Math.round(rm.concrete * 100)}% F:${Math.round(rm.forest * 100)}% O:${Math.round(rm.open * 100)}%`,
      ];
      const bx = Math.max(10, W - 282), by = 10, bw = 272, bh = 66;
      hg.fillStyle = 'rgba(12,14,18,0.82)';
      hg.strokeStyle = 'rgba(255,255,255,0.18)';
      hg.lineWidth = 1;
      rr(hg, bx, by, bw, bh, 6);
      hg.fill();
      hg.stroke();
      hg.fillStyle = '#e8eef5';
      hg.font = '600 11px "Titillium Web",monospace';
      hg.textAlign = 'left';
      hg.textBaseline = 'top';
      for (let i = 0; i < lines.length; i++) {
        hg.fillText(lines[i], bx + 8, by + 6 + i * 14);
      }
      hg.restore();
    }

    if (flashT > 0) {
      hg.fillStyle = `rgba(227,38,27,${(flashT / 0.35) * 0.22})`;
      hg.fillRect(0, 0, W, H);
    }
  }

  return {
    draw: drawHudOverlay,
    getMiniRect: () => miniRect,
    clearMiniRect: () => { miniRect = null; },
  };
}
