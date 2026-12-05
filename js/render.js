// Drawing: 3D circuit diorama and top-down car art. Reads race state, never changes it.
import * as THREE from 'three';
import { geo, pose } from './geometry.js';
import { CAR } from './data.js';
import { buildCarMesh, buildSafetyCarMesh, buildTruckMesh, buildTrackScene } from './models3d.js';

const DARK = '#141518';
const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
const ell = (g, x, y, rx, ry) => { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, Math.PI * 2); };
const poly = (g, pts) => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); };
const mirror = pts => pts.map(([x, y]) => [x, -y]);
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  return 'rgb(' + [n >> 16, (n >> 8) & 255, n & 255].map(v => Math.round(v * f)).join(',') + ')';
}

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

const WORLD_SPAN = 120;
const AZIMUTH = 28 * Math.PI / 180;
const ELEVATION = 44 * Math.PI / 180;
const CAM_DIST = 140;
const GLOW_HEX = { DRS: 0x35c27a, OT: 0x8b7bff, P2P: 0xff4f4f, HYB: 0xf5c518, DRAFT: 0xffffff };

function disposeObject(obj) {
  if (!obj) return;
  obj.traverse(child => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
      else child.material.dispose();
    }
  });
}

export function makeView(cv) {
  const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x16211a);
  scene.fog = new THREE.FogExp2(0x16211a, 0.0022);

  const hemi = new THREE.HemisphereLight(0x99c8f5, 0x3b4a3e, 0.95);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff0d4, 2.4);
  sun.position.set(65, 72, 48);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 260;
  const sd = WORLD_SPAN * 0.75;
  sun.shadow.camera.left = -sd;
  sun.shadow.camera.right = sd;
  sun.shadow.camera.top = sd;
  sun.shadow.camera.bottom = -sd;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 2.5;
  scene.add(sun);

  const rim = new THREE.DirectionalLight(0xc2d8ff, 0.45);
  rim.position.set(-55, 28, -45);
  scene.add(rim);

  const camera = new THREE.OrthographicCamera(-60, 60, 40, -40, 1, 500);
  const camOffset = new THREE.Vector3(
    Math.sin(AZIMUTH) * Math.cos(ELEVATION) * CAM_DIST,
    Math.sin(ELEVATION) * CAM_DIST,
    Math.cos(AZIMUTH) * Math.cos(ELEVATION) * CAM_DIST
  );

  // Sibling 2D HUD overlay canvas
  const hud = document.createElement('canvas');
  hud.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1;';
  if (cv.parentElement) cv.parentElement.appendChild(hud);
  const hg = hud.getContext('2d');

  let G = null, T = null, W = 1, H = 1, dpr = 1;
  let cx0 = 0, cy0 = 0, scale = 1, baseHalfH = 40;
  let trackGroup = null;
  let carMeshes = new Map(), carKind = null;
  let scMesh = null, truckMeshes = [];
  let parts = [], debris = [], marks = [], rings = [], shake = 0, flashT = 0, fxT = 0;
  let cam = { zoom: 1, panX: 0, panY: 0, follow: false, targetId: 0 }, drag = null;
  let calm = false;
  try { calm = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { }

  // Shared FX geometries & groups
  const fxGroup = new THREE.Group();
  scene.add(fxGroup);
  const skidGeo = new THREE.PlaneGeometry(1, 0.35);
  const scorchGeo = new THREE.CircleGeometry(1, 14);
  const debrisGeo = new THREE.BoxGeometry(0.55, 0.22, 0.35);
  const partGeo = new THREE.IcosahedronGeometry(0.34, 1);
  const sparkGeo = new THREE.BoxGeometry(0.14, 0.14, 0.55);
  const ringGeo = new THREE.RingGeometry(0.75, 1, 24);
  const shadowGeo = new THREE.PlaneGeometry(1.3, 0.78);
  const shadowTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 4, 32, 32, 30);
    gr.addColorStop(0, 'rgba(0,0,0,0.45)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    return tex;
  })();
  const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false });
  const projVec = new THREE.Vector3();

  function elevAt(s) {
    if (!G || !G.elev || !G.elev.length) return 0;
    const n = G.N;
    const t = (((s % G.len) + G.len) % G.len) / G.len * n;
    const i0 = Math.floor(t) % n, i1 = (i0 + 1) % n, f = t - Math.floor(t);
    return (G.elev[i0] * (1 - f) + G.elev[i1] * f) * scale;
  }

  function toWorld(x, y, s = 0) {
    return { x: (x - cx0) * scale, y: elevAt(s), z: (y - cy0) * scale };
  }

  function P(s, d = 0) {
    if (!G) return { x: 0, y: 0, z: 0, a: 0 };
    const q = pose(G, s, d);
    const w = toWorld(q.x, q.y, s);
    return { x: w.x, y: w.z, z: w.y, a: q.a };
  }

  const pitD = () => G.pitSide * G.hw * 2.2;
  function pitXY(slot) {
    const s = (-0.5 + slot / 9) * G.hw * 22;
    return P(s, pitD());
  }

  function clampCam() {
    cam.zoom = Math.max(1, Math.min(5, cam.zoom));
    if (cam.zoom <= 1.01) { cam.zoom = 1; cam.panX = 0; cam.panY = 0; }
  }
  function resetCam() { cam.zoom = 1; cam.panX = 0; cam.panY = 0; cam.follow = false; cam.targetId = 0; }
  function setFollow(on) { cam.follow = !!on; if (cam.follow && cam.zoom < 1.8) cam.zoom = 2.6; }
  function setTarget(id) { cam.targetId = id || 0; }
  function zoomBy(f) { cam.zoom *= f; clampCam(); }

  cv.addEventListener('wheel', e => {
    e.preventDefault();
    cam.zoom *= e.deltaY < 0 ? 1.18 : 1 / 1.18;
    clampCam();
  }, { passive: false });

  cv.addEventListener('pointerdown', e => {
    if (e.button === 0) {
      drag = { x: e.clientX, y: e.clientY, px: cam.panX, py: cam.panY };
      cv.setPointerCapture(e.pointerId);
    }
  });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    cam.follow = false;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const worldPerPx = (baseHalfH * 2) / Math.max(1, H * cam.zoom);
    // Project screen drag onto ground plane along camera right/forward axes
    const cosA = Math.cos(AZIMUTH), sinA = Math.sin(AZIMUTH);
    const sinE = Math.sin(ELEVATION);
    const rx = cosA, rz = -sinA;
    const fx = -sinA / sinE, fz = -cosA / sinE;
    cam.panX = drag.px - (dx * rx - dy * fx) * worldPerPx;
    cam.panY = drag.py - (dx * rz - dy * fz) * worldPerPx;
  });
  cv.addEventListener('pointerup', () => { drag = null; });
  cv.addEventListener('dblclick', resetCam);

  function clearFxGroup() {
    for (const m of marks) { fxGroup.remove(m.mesh); m.mesh.material.dispose(); }
    for (const d of debris) { fxGroup.remove(d.mesh); d.mesh.material.dispose(); }
    for (const p of parts) { fxGroup.remove(p.mesh); p.mesh.material.dispose(); }
    for (const r of rings) { fxGroup.remove(r.mesh); r.mesh.material.dispose(); }
    marks = []; debris = []; parts = []; rings = [];
  }

  function resetFx() {
    clearFxGroup();
    shake = 0; flashT = 0;
  }

  function clearCars() {
    for (const entry of carMeshes.values()) { scene.remove(entry.mesh); disposeObject(entry.mesh); }
    carMeshes.clear();
    if (scMesh) { scene.remove(scMesh); disposeObject(scMesh); scMesh = null; }
    for (const tm of truckMeshes) { scene.remove(tm); disposeObject(tm); }
    truckMeshes = [];
  }

  function setTrack(t) {
    if (T === t) return;
    T = t;
    G = geo(t);
    const [x0, y0, x1, y1] = G.bounds;
    cx0 = (x0 + x1) / 2;
    cy0 = (y0 + y1) / 2;
    const span = Math.max(1, x1 - x0, y1 - y0);
    scale = WORLD_SPAN / span;

    if (trackGroup) { scene.remove(trackGroup); disposeObject(trackGroup); trackGroup = null; }
    clearCars();
    resetFx();

    const bgHex = T.type === 'street' ? 0x1a1d22 : 0x16211a;
    scene.background.setHex(bgHex);
    scene.fog.color.setHex(bgHex);
    hemi.groundColor.setHex(T.type === 'street' ? 0x3c3a44 : 0x3b4a3e);
    const tr = buildTrackScene(G, T, toWorld, scale);
    trackGroup = tr.group || tr;
    scene.add(trackGroup);
    layout();
  }

  function layout() {
    if (!G) return;
    const fig = cv.parentElement || cv;
    W = Math.max(1, fig.clientWidth);
    H = Math.max(1, fig.clientHeight);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    hud.width = Math.round(W * dpr);
    hud.height = Math.round(H * dpr);

    const [x0, y0, x1, y1] = G.bounds;
    const ww = (x1 - x0) * scale + G.hw * scale * 5;
    const wh = (y1 - y0) * scale + G.hw * scale * 5;
    const aspect = W / H;
    // Fit full rotated track bounding box into orthographic frustum at zoom=1
    const projW = ww * Math.cos(AZIMUTH) + wh * Math.sin(AZIMUTH);
    const projH = (ww * Math.sin(AZIMUTH) + wh * Math.cos(AZIMUTH)) * Math.sin(ELEVATION);
    baseHalfH = Math.max(projH / 2, projW / (2 * aspect)) * 1.08;
  }

  function emit(wx, wy, vx, vy, r, col, life, kind = 'smoke') {
    if (parts.length >= 260) {
      const old = parts.shift();
      fxGroup.remove(old.mesh);
      old.mesh.material.dispose();
    }
    const mat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: kind === 'spark' ? 0.95 : 0.72, depthWrite: false });
    const mesh = new THREE.Mesh(kind === 'spark' ? sparkGeo : partGeo, mat);
    const w = toWorld(wx, wy);
    mesh.position.set(w.x, w.y + 0.35, w.z);
    const s = Math.max(0.25, r * scale * 2.2);
    mesh.scale.setScalar(s);
    if (kind === 'spark') mesh.lookAt(w.x + vx * scale, w.y + 0.35, w.z + vy * scale);
    fxGroup.add(mesh);
    parts.push({ mesh, groundY: w.y + 0.1, vx: vx * scale, vy: kind === 'fire' ? 4.5 : kind === 'spark' ? 3.5 : 2.2, vz: vy * scale, s, t: 0, life, kind });
  }

  function addMark(m) {
    if (marks.length >= 600) {
      const old = marks.shift();
      fxGroup.remove(old.mesh);
      old.mesh.material.dispose();
    }
    const q = pose(G, m.s, m.d);
    const w = toWorld(q.x, q.y, m.s);
    let mesh;
    if (m.kind === 'skid') {
      const mat = new THREE.MeshBasicMaterial({ color: 0x0c0c0c, transparent: true, opacity: 0.55, depthWrite: false });
      mesh = new THREE.Mesh(skidGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.rotation.z = m.a;
      mesh.scale.set(Math.max(0.6, m.len * scale * 2), Math.max(0.5, m.w * scale * 2), 1);
      mesh.position.set(w.x, w.y + 0.04, w.z);
    } else {
      const mat = new THREE.MeshBasicMaterial({ color: 0x0a0a0a, transparent: true, opacity: 0.65, depthWrite: false });
      mesh = new THREE.Mesh(scorchGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.scale.setScalar(Math.max(0.8, m.r * scale));
      mesh.position.set(w.x, w.y + 0.045, w.z);
    }
    fxGroup.add(mesh);
    marks.push({ mesh });
  }

  function onEvents(evs, R) {
    if (!G || !R) return;
    const u = G.hw;
    for (const e of evs) {
      if (e.type === 'lockup') {
        const q = pose(G, e.s, e.d);
        addMark({ kind: 'skid', s: e.s, d: e.d, a: q.a + e.c.yaw, w: R.L * 0.18, len: R.L * 0.45 });
        for (let i = 0; i < 6; i++) emit(q.x, q.y, (Math.random() - 0.5) * u * 1.6, (Math.random() - 0.5) * u * 1.6, u * (0.32 + Math.random() * 0.24), 0xebebeb, 0.85);
      } else if (e.type === 'contact') {
        const q = pose(G, e.b.s, e.b.d), mine = e.a.me || e.b.me;
        if (e.sev > 0.35) spawnRing(q.x, q.y, e.b.s, R.L * (1.6 + e.sev * 0.8), mine ? 0xff4f4f : 0xffd24d, 0.35);
        for (let i = 0; i < 12; i++) { const a = Math.random() * 6.28, sp = u * (3.5 + Math.random() * 6); emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, u * 0.16, 0xffd24d, 0.32, 'spark'); }
        for (let i = 0; i < 6; i++) { const a = Math.random() * 6.28, sp = u * (1.5 + Math.random() * 3.2); spawnDebris(q.x, q.y, e.b.s, Math.cos(a) * sp, Math.sin(a) * sp, i % 2 ? e.b.c1 : '#111111'); }
        if (mine) { shake = Math.max(shake, 8); flashT = 0.28; } else if (e.sev > 0.6) shake = Math.max(shake, 4);
      } else if (e.type === 'wall') {
        const q = pose(G, e.s, e.d);
        spawnRing(q.x, q.y, e.s, R.L * (e.fire > 0.4 ? 2.8 : 2.0), e.fire > 0.4 ? 0xff551a : 0xffae33, 0.38);
        for (let i = 0; i < 16; i++) { const a = Math.random() * 6.28, sp = u * (4 + Math.random() * 7); emit(q.x, q.y, Math.cos(a) * sp, Math.sin(a) * sp, u * 0.18, 0xffae33, 0.35, 'spark'); }
        for (let i = 0; i < 7; i++) { const a = Math.random() * 6.28, sp = u * (1.8 + Math.random() * 3.8); spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, i % 3 === 0 ? '#111111' : i % 2 ? e.c.c1 : e.c.c2); }
        if (e.fire > 0.4) {
          addMark({ kind: 'scorch', s: e.s, d: e.d, r: R.L * 0.9 });
          for (let i = 0; i < 8; i++) emit(q.x + (Math.random() - 0.5) * u * 0.4, q.y + (Math.random() - 0.5) * u * 0.4, (Math.random() - 0.5) * u * 1.8, (Math.random() - 0.5) * u * 1.8, u * (0.45 + Math.random() * 0.4), i < 3 ? 0xfff3a1 : 0xff6a1a, 0.42, 'fire');
        }
        if (e.c.me) { shake = Math.max(shake, 9.5); flashT = 0.35; } else if (e.imp > 0.45) shake = Math.max(shake, 4.5);
      }
    }
  }

  function spawnRing(wx, wy, s, maxR, col, life) {
    const mat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(ringGeo, mat);
    const w = toWorld(wx, wy, s);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(w.x, w.y + 0.15, w.z);
    fxGroup.add(mesh);
    rings.push({ mesh, maxR: Math.max(1, maxR * scale), t: 0, life });
  }

  function spawnDebris(wx, wy, s, vx, vz, col) {
    if (debris.length >= 80) {
      const old = debris.shift();
      fxGroup.remove(old.mesh);
      old.mesh.material.dispose();
    }
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.6, metalness: 0.3 });
    const mesh = new THREE.Mesh(debrisGeo, mat);
    const w = toWorld(wx, wy, s);
    mesh.position.set(w.x, w.y + 0.4, w.z);
    mesh.castShadow = true;
    fxGroup.add(mesh);
    debris.push({
      mesh, groundY: w.y + 0.12,
      vx: vx * scale, vy: 3 + Math.random() * 4, vz: vz * scale,
      rx: (Math.random() - 0.5) * 14, ry: (Math.random() - 0.5) * 14, rz: (Math.random() - 0.5) * 14,
      t: 0
    });
  }

  function projectTo2D(wx, wy, wz) {
    projVec.set(wx, wy, wz).project(camera);
    return {
      x: (projVec.x * 0.5 + 0.5) * W,
      y: (-projVec.y * 0.5 + 0.5) * H,
      vis: projVec.z >= -1 && projVec.z <= 1
    };
  }

  function draw(R, kind, floaters, dt = 0.016) {
    fxT += dt;
    if (calm) { shake = 0; flashT = 0; }
    if (shake > 0) shake = Math.max(0, shake - dt * 22);
    if (flashT > 0) flashT = Math.max(0, flashT - dt);

    if (cam.follow && R && R.cars[0]) {
      const tgt = R.cars[cam.targetId] || R.cars[0];
      const mq = tgt.pitT > 0 ? pitXY(tgt.id) : P(tgt.s, tgt.d);
      const lerp = Math.min(1, dt * 10);
      cam.panX += (mq.x - cam.panX) * lerp;
      cam.panY += (mq.y - cam.panY) * lerp;
    }

    const sx = shake > 0 ? (Math.random() - 0.5) * 0.25 * shake : 0;
    const sz = shake > 0 ? (Math.random() - 0.5) * 0.25 * shake : 0;
    const aspect = W / H;
    const halfH = baseHalfH / cam.zoom;
    const halfW = halfH * aspect;
    camera.left = -halfW; camera.right = halfW;
    camera.top = halfH; camera.bottom = -halfH;
    camera.updateProjectionMatrix();

    const targetX = cam.panX + sx, targetZ = cam.panY + sz;
    camera.position.set(targetX + camOffset.x, camOffset.y, targetZ + camOffset.z);
    camera.lookAt(targetX, 0, targetZ);

    if (R && G) {
      if (carKind !== kind) { clearCars(); carKind = kind; }
      const L = R.L * scale;
      const u = G.hw;

      // Update cars
      for (const c of R.cars) {
        let entry = carMeshes.get(c.id);
        if (!entry) {
          const built = buildCarMesh(kind, L, c.c1, c.c2);
          const mesh = built.group || built.mesh || built;
          const sh = new THREE.Mesh(shadowGeo, shadowMat);
          sh.rotation.x = -Math.PI / 2;
          sh.position.y = 0.02;
          sh.scale.setScalar(Math.max(1, L * 0.9));
          mesh.add(sh);
          scene.add(mesh);
          entry = { mesh, brakeLights: built.brakeLights || mesh.userData?.brakeLights, boostMesh: built.boostMesh || mesh.userData?.boostMesh };
          carMeshes.set(c.id, entry);
        }
        const q = c.pitT > 0 ? pitXY(c.id) : P(c.s, c.d);
        const wq = c.pitT > 0 ? null : pose(G, c.s, c.d);
        let ang = q.a;
        if (c.pitT <= 0) {
          const ra = P(c.s - R.L * 0.35, c.d);
          const fa = P(c.s + R.L * 0.35, c.d + (c.in?.str || 0) * G.hw * 0.12);
          ang = Math.atan2(fa.y - ra.y, fa.x - ra.x) + c.yaw;
        }
        if (c.pitT <= 0 && !c.out && wq) {
          if (c.spinT > 0 && Math.random() < 0.5) {
            addMark({ kind: 'skid', s: c.s, d: c.d, a: ang, w: R.L * 0.18, len: R.L * 0.16 });
            emit(wq.x, wq.y, (Math.random() - 0.5) * u * 1.2, (Math.random() - 0.5) * u * 1.2, u * 0.25, 0xe6e6e6, 0.5);
          }
          if (c.offTrack && Math.random() < 0.45) {
            emit(wq.x, wq.y, (Math.random() - 0.5) * u * 1.5, (Math.random() - 0.5) * u * 1.5, u * 0.22, 0xa68a62, 0.45);
          }
        }
        if (c.fire > 0 && wq) {
          if (Math.random() < 0.65) emit(wq.x + (Math.random() - 0.5) * u * 0.4, wq.y + (Math.random() - 0.5) * u * 0.4, (Math.random() - 0.5) * u * 0.9, -u * (1.2 + Math.random()), u * (0.22 + c.fire * 0.35), 0x282a2e, 0.75);
          if (c.fire > 0.25 && Math.random() < 0.75) emit(wq.x + (Math.random() - 0.5) * u * 0.3, wq.y + (Math.random() - 0.5) * u * 0.3, (Math.random() - 0.5) * u, -u * (0.6 + Math.random() * 0.8), u * (0.22 + c.fire * 0.35), Math.random() < 0.5 ? 0xff6a1a : 0xffd23f, 0.25, 'fire');
        }
        entry.mesh.position.set(q.x, q.z, q.y);
        entry.mesh.rotation.y = -ang;
        entry.mesh.visible = true;
        const { brakeLights, boostMesh } = entry;
        if (brakeLights) brakeLights.visible = !!(c.braking && c.pitT <= 0 && !c.out);
        if (boostMesh) {
          boostMesh.visible = !!(c.boost && c.pitT <= 0 && !c.out);
          if (boostMesh.visible && boostMesh.material) boostMesh.material.color.setHex(GLOW_HEX[c.boost] || 0x35c27a);
        }
      }

      // Safety car
      if (R.sc > 0 && R.scLead) {
        if (!scMesh) { const sb = buildSafetyCarMesh(L * 1.05); scMesh = sb.group || sb.mesh || sb; scene.add(scMesh); }
        const sq = P(R.scLead.s + R.L * 2.2, R.scLead.d);
        scMesh.position.set(sq.x, sq.z, sq.y);
        scMesh.rotation.y = -sq.a;
        scMesh.visible = true;
      } else if (scMesh) {
        scMesh.visible = false;
      }

      // Recovery trucks
      const trucks = R.trucks || [];
      while (truckMeshes.length < trucks.length) {
        const tb = buildTruckMesh(L);
        const tm = tb.group || tb.mesh || tb;
        scene.add(tm);
        truckMeshes.push(tm);
      }
      for (let i = 0; i < truckMeshes.length; i++) {
        const tm = truckMeshes[i];
        if (i < trucks.length) {
          const tr = trucks[i], tq = P(tr.s, tr.d), twq = pose(G, tr.s, tr.d);
          if (tr.state === 'work' && Math.random() < 0.6) emit(twq.x, twq.y, (Math.random() - 0.5) * u * 1.8, (Math.random() - 0.5) * u * 1.8, u * 0.25, 0xf5faff, 0.35);
          tm.position.set(tq.x, tq.z, tq.y);
          tm.rotation.y = -tq.a;
          tm.visible = true;
        } else {
          tm.visible = false;
        }
      }

      // Update 3D FX
      for (const d of debris) {
        if (d.t < 0.8) {
          d.vy -= 14 * dt;
          d.mesh.position.x += d.vx * dt;
          d.mesh.position.y = Math.max(d.groundY, d.mesh.position.y + d.vy * dt);
          d.mesh.position.z += d.vz * dt;
          if (d.mesh.position.y <= d.groundY) { d.vy *= -0.3; d.vx *= 0.7; d.vz *= 0.7; }
          d.mesh.rotation.x += d.rx * dt;
          d.mesh.rotation.y += d.ry * dt;
          d.mesh.rotation.z += d.rz * dt;
        }
        d.t += dt;
      }
      for (let i = rings.length - 1; i >= 0; i--) {
        const r = rings[i]; r.t += dt;
        if (r.t >= r.life) { fxGroup.remove(r.mesh); r.mesh.material.dispose(); rings.splice(i, 1); continue; }
        const p = r.t / r.life;
        r.mesh.scale.setScalar(Math.max(0.1, r.maxR * p));
        r.mesh.material.opacity = (1 - p) * 0.85;
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]; p.t += dt;
        if (p.t >= p.life) { fxGroup.remove(p.mesh); p.mesh.material.dispose(); parts.splice(i, 1); continue; }
        if (p.kind === 'spark') p.vy -= 12 * dt;
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        if (p.kind === 'spark' && p.mesh.position.y < p.groundY) {
          p.mesh.position.y = p.groundY;
          p.vy *= -0.4;
        }
        p.mesh.material.opacity = (1 - p.t / p.life) * (p.kind === 'spark' ? 0.95 : 0.72);
        if (p.kind === 'smoke') p.mesh.scale.setScalar(p.s * (1 + p.t * 1.5));
      }
    }

    renderer.render(scene, camera);

    // 2D HUD overlay
    hg.setTransform(dpr, 0, 0, dpr, 0, 0);
    hg.clearRect(0, 0, W, H);
    if (G) {
      const lb = P(0, G.pitSide * G.hw * 3.4);
      const lp = projectTo2D(lb.x, lb.z + 0.5, lb.y);
      if (lp.vis) {
        hg.fillStyle = '#9aa1ab';
        hg.font = '600 12px "Titillium Web",sans-serif';
        hg.textAlign = 'center';
        hg.textBaseline = 'middle';
        hg.fillText('PIT', lp.x, lp.y);
      }
    }
    if (R && G) {
      for (const c of R.cars) {
        if (!c.me && c.id !== cam.targetId && !(c.pitT > 0 && c.pitDur > 0)) continue;
        const q = c.pitT > 0 ? pitXY(c.id) : P(c.s, c.d);
        const sp = projectTo2D(q.x, q.z + 1.2, q.y);
        if (!sp.vis) continue;
        if (c.me || c.id === cam.targetId) {
          hg.fillStyle = c.me ? '#fff' : '#f5c518';
          hg.beginPath();
          hg.moveTo(sp.x, sp.y - 10);
          hg.lineTo(sp.x - 6, sp.y - 19);
          hg.lineTo(sp.x + 6, sp.y - 19);
          hg.closePath();
          hg.fill();
        }
        if (c.pitT > 0 && c.pitDur > 0) {
          hg.strokeStyle = '#35c27a';
          hg.lineWidth = 2.5;
          hg.beginPath();
          hg.arc(sp.x, sp.y, 14, -Math.PI / 2, -Math.PI / 2 + Math.min(1, 1 - c.pitT / c.pitDur) * Math.PI * 2);
          hg.stroke();
        }
      }
      hg.textAlign = 'center';
      hg.font = '700 14px "Titillium Web",sans-serif';
      for (const f of floaters) {
        const fp = projectTo2D(f.x, 1.5, f.y);
        if (!fp.vis) continue;
        hg.globalAlpha = Math.max(0, 1 - f.t / 1.4);
        hg.fillStyle = '#35c27a';
        hg.fillText(f.txt, fp.x, fp.y - 16 - f.t * 28);
      }
      hg.globalAlpha = 1;
    }
    if (flashT > 0) {
      hg.fillStyle = `rgba(227,38,27,${(flashT / 0.35) * 0.22})`;
      hg.fillRect(0, 0, W, H);
    }
  }

  return { setTrack, layout, draw, resetFx, onEvents, setFollow, setTarget, zoomBy, resetCam, getCam: () => cam, at: (s, d) => P(s, d || 0) };
}
