// Drawing: 3D sunlit isometric diorama with procedural sky IBL, dynamic soft shadows,
// OSM scenery, broadcast follow camera, minimap, and 2D HUD overlay.
import * as THREE from 'three';
import { geo, pose } from './geometry.js';
import { SUN, themeFor } from './render-env.js';
import { drawCar, drawCarDot } from './render-art.js';
import { buildCarMesh, buildSafetyCarMesh, buildTruckMesh, buildTrackScene } from './models3d.js';

export { drawCar };

const WORLD_SPAN = 160;
const AZIMUTH = 28 * Math.PI / 180;
const ELEVATION = 52 * Math.PI / 180;
const CAM_DIST = 175;
const GLOW_HEX = { DRS: 0x35c27a, OT: 0x8b7bff, P2P: 0xff4f4f, HYB: 0xf5c518, DRAFT: 0xffffff };

const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
const ell = (g, x, y, rx, ry) => { g.beginPath(); g.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), 0, 0, Math.PI * 2); };

function disposeObject(obj) {
  if (!obj) return;
  const seenGeo = new Set(), seenMat = new Set(), seenTex = new Set();
  obj.traverse(child => {
    if (child.userData && child.userData.shared) return;
    if (child.geometry && !seenGeo.has(child.geometry)) {
      seenGeo.add(child.geometry);
      child.geometry.dispose();
    }
    if (child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (!m || seenMat.has(m)) continue;
        seenMat.add(m);
        for (const k of ['map', 'bumpMap', 'roughnessMap', 'normalMap']) {
          if (m[k] && !seenTex.has(m[k])) { seenTex.add(m[k]); m[k].dispose(); }
        }
        m.dispose();
      }
    }
  });
}

// Procedural golden-hour sky-dome IBL baked via PMREMGenerator for crisp clearcoat/metal/glass reflections
function createSkyEnvMap(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envScene = new THREE.Scene();
  const skyGeo = new THREE.SphereGeometry(60, 24, 16);
  const sunDir = new THREE.Vector3(SUN.dx, 0.92, SUN.dy).normalize();
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { uSunDir: { value: sunDir } },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 zenith = vec3(0.24, 0.54, 0.92);
        vec3 horizon = vec3(1.0, 0.88, 0.72);
        vec3 ground = vec3(0.32, 0.42, 0.28);
        vec3 col = h >= 0.0
          ? mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(horizon * 0.72, ground, pow(clamp(-h, 0.0, 1.0), 0.45));
        float sunAmt = max(dot(d, uSunDir), 0.0);
        col += vec3(1.0, 0.86, 0.62) * pow(sunAmt, 14.0) * 0.85;
        col += vec3(1.0, 0.97, 0.88) * pow(sunAmt, 180.0) * 3.0;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));
  const rt = pmrem.fromScene(envScene, 0.025);
  skyGeo.dispose();
  skyMat.dispose();
  pmrem.dispose();
  return rt;
}

export function makeView(cv) {
  const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // honours shadow.radius for silky soft penumbras
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x6d9756);
  const envRT = createSkyEnvMap(renderer);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.55;

  // Golden-hour 3-point daylight rig aligned with SUN = { dx: 0.65, dy: 0.76 }
  const hemi = new THREE.HemisphereLight(0x9acfff, 0x34482c, 0.52);
  scene.add(hemi);

  const sunDir = new THREE.Vector3(SUN.dx, 0.82, SUN.dy).normalize();
  const sun = new THREE.DirectionalLight(0xffedd0, 3.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 340;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.028;
  sun.shadow.radius = 2.6;
  scene.add(sun);
  scene.add(sun.target);

  const rim = new THREE.DirectionalLight(0xaad0ff, 0.36);
  rim.position.set(-70, 38, -60);
  scene.add(rim);

  const camera = new THREE.OrthographicCamera(-80, 80, 50, -50, 1, 600);
  const camOffset = new THREE.Vector3(
    Math.sin(AZIMUTH) * Math.cos(ELEVATION) * CAM_DIST,
    Math.sin(ELEVATION) * CAM_DIST,
    Math.cos(AZIMUTH) * Math.cos(ELEVATION) * CAM_DIST
  );

  // Sibling 2D HUD overlay canvas (position tags, minimap, markers, floaters, overview LOD dots)
  const hud = document.createElement('canvas');
  hud.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1;';
  if (cv.parentElement) cv.parentElement.appendChild(hud);
  const hg = hud.getContext('2d');

  let G = null, T = null, W = 1, H = 1, dpr = 1;
  let cx0 = 0, cy0 = 0, scale = 1, baseHalfH = 50;
  let trackObj = null, trackGroup = null;
  let carMeshes = new Map(), carKind = null, lastCarL = 0;
  let scMesh = null, scShadow = null, scShadowBaseScale = 1, scBeacon = null, scFrontWheels = [], scBrakeLights = null, truckMeshes = [];
  const ovLights = typeof document !== 'undefined' ? document.getElementById('ov-lights') : null;
  let parts = [], debris = [], marks = [], rings = [], shake = 0, flashT = 0, fxT = 0;
  let cam = { zoom: 1, panX: 0, panY: 0, follow: false, targetId: 0 };
  let targetZoom = 1, manualZoom = false, focusX = 0, focusZ = 0, focusInit = false;
  let drag = null, miniRect = null;
  let calm = false;
  try { calm = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { }

  // Shared FX geometries & soft contact shadow
  const fxGroup = new THREE.Group();
  scene.add(fxGroup);

  const skidGeo = new THREE.PlaneGeometry(1, 0.34);
  skidGeo.rotateX(-Math.PI / 2);
  const scorchGeo = new THREE.CircleGeometry(1, 14);
  scorchGeo.rotateX(-Math.PI / 2);
  const ringGeo = new THREE.RingGeometry(0.76, 1, 24);
  ringGeo.rotateX(-Math.PI / 2);
  const debrisGeo = new THREE.BoxGeometry(1, 0.38, 0.6);
  const smokeGeo = new THREE.IcosahedronGeometry(0.45, 1);
  const sparkGeo = new THREE.BoxGeometry(0.14, 0.14, 0.65);
  const shadowGeo = new THREE.PlaneGeometry(1.36, 0.86);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 4, 32, 32, 30);
    gr.addColorStop(0, 'rgba(10,12,16,0.52)');
    gr.addColorStop(0.65, 'rgba(10,12,16,0.22)');
    gr.addColorStop(1, 'rgba(10,12,16,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  const skidMat = new THREE.MeshBasicMaterial({
    color: 0x0d0e11, transparent: true, opacity: 0.48, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  const scorchMat = new THREE.MeshBasicMaterial({
    color: 0x0a0a0c, transparent: true, opacity: 0.62, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });

  const projVec = new THREE.Vector3();
  const sunRight = new THREE.Vector3();
  const sunUp = new THREE.Vector3();
  const lightOrigin = new THREE.Vector3();

  function surfaceYAt(s, d = 0) {
    return trackObj && trackObj.surfaceYAt ? trackObj.surfaceYAt(s, d) : 0.06;
  }
  function elevAt(s) {
    return trackObj && trackObj.elevAt ? trackObj.elevAt(s) : 0;
  }
  function bankAt(s) {
    return trackObj && trackObj.bankAt ? trackObj.bankAt(s) : 0;
  }
  function toWorld(x, y, s = 0, d = 0) {
    return { x: (x - cx0) * scale, y: surfaceYAt(s, d), z: (y - cy0) * scale };
  }
  function P(s, d = 0) {
    if (!G) return { x: 0, y: 0, z: 0.06, a: 0 };
    const q = pose(G, s, d);
    const w = toWorld(q.x, q.y, s, d);
    return { x: w.x, y: w.z, z: w.y, a: q.a };
  }
  function carWorldPose(c) {
    if (Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.theta) && !(c.pitT > 0 && (!c.pitState || c.pitState === 'none'))) {
      return { x: c.x, y: c.y, a: c.theta };
    }
    if (c.pitT > 0 && G && G.pit) return pose(G, G.pit.stalls[c.id % 10], G.pit.laneD);
    return G ? pose(G, c.s, c.d) : { x: 0, y: 0, a: 0 };
  }

  function maxZoom() {
    const carL = lastCarL || (T?.type === 'kart' ? 2.0 : 5.0);
    const worldPerPxAt1 = (baseHalfH * 2) / Math.max(1, H);
    const carPxAt1 = Math.max(0.08, (carL * scale) / worldPerPxAt1);
    const wantPx = 0.16 * Math.min(W, H);
    return Math.max(14, Math.min(90, wantPx / carPxAt1));
  }

  function wantFollowZoom() {
    if (!G) return 3.2;
    const carL = lastCarL || (T?.type === 'kart' ? 2.0 : 5.0);
    const spanM = Math.max(120, Math.min(260, carL * 32));
    const worldPerPxAt1 = (baseHalfH * 2) / Math.max(1, H);
    const desired = (W * worldPerPxAt1) / Math.max(1, spanM * scale);
    return Math.max(2.2, Math.min(maxZoom(), desired));
  }

  function clampZoom(z) {
    return Math.max(1, Math.min(maxZoom(), z));
  }

  function resetCam() {
    cam.zoom = 1; targetZoom = 1; cam.panX = 0; cam.panY = 0;
    cam.follow = false; cam.targetId = 0; manualZoom = false; focusInit = false;
  }

  function setFollow(on) {
    const wasFollow = cam.follow;
    cam.follow = !!on;
    if (cam.follow && !wasFollow) {
      focusX = cam.panX;
      focusZ = cam.panY;
      focusInit = true;
    }
    if (cam.follow && !manualZoom) {
      targetZoom = Math.max(targetZoom, wantFollowZoom());
      if (calm) cam.zoom = targetZoom;
    }
    if (!cam.follow) focusInit = false;
  }

  function setTarget(id) { cam.targetId = id || 0; }
  function cutTo(id) {
    if (cam.targetId !== id) { cam.targetId = id || 0; focusInit = false; }
    setFollow(true);
  }

  function zoomBy(f) {
    manualZoom = true;
    targetZoom = clampZoom(targetZoom * f);
    if (calm) {
      cam.zoom = targetZoom;
      if (!cam.follow && cam.zoom <= 1.01) { cam.zoom = 1; targetZoom = 1; cam.panX = 0; cam.panY = 0; }
    }
  }

  function screenToGroundOffset(dxPx, dyPx, zoom) {
    const worldPerPx = (baseHalfH * 2) / Math.max(1, H * zoom);
    const cosA = Math.cos(AZIMUTH), sinA = Math.sin(AZIMUTH), sinE = Math.sin(ELEVATION);
    const rx = cosA, rz = -sinA;
    const fx = -sinA / sinE, fz = -cosA / sinE;
    return {
      wx: (dxPx * rx - dyPx * fx) * worldPerPx,
      wz: (dxPx * rz - dyPx * fz) * worldPerPx,
    };
  }

  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const prevTgt = targetZoom;
    const f = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    manualZoom = true;
    targetZoom = clampZoom(targetZoom * f);
    if (!cam.follow && targetZoom > 1.01 && prevTgt > 0) {
      // Gently pull pan toward cursor on manual zoom
      const r = cv.getBoundingClientRect();
      const mx = e.clientX - r.left - W / 2;
      const my = e.clientY - r.top - H / 2;
      const before = screenToGroundOffset(mx, my, prevTgt);
      const after = screenToGroundOffset(mx, my, targetZoom);
      cam.panX += before.wx - after.wx;
      cam.panY += before.wz - after.wz;
    }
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
          cutTo(bestDot.id);
        } else {
          const mx = (px - miniRect.mox) / miniRect.mk;
          const my = (py - miniRect.moy) / miniRect.mk;
          const w = toWorld(mx, my);
          cam.follow = false; focusInit = false; targetZoom = cam.zoom;
          cam.panX = w.x; cam.panY = w.z;
        }
        return;
      }
    }
    drag = { x: e.clientX, y: e.clientY, px: cam.panX, py: cam.panY };
    cv.setPointerCapture(e.pointerId);
  });

  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    cam.follow = false; focusInit = false; targetZoom = cam.zoom;
    const off = screenToGroundOffset(e.clientX - drag.x, e.clientY - drag.y, cam.zoom);
    cam.panX = drag.px - off.wx;
    cam.panY = drag.py - off.wz;
  });
  cv.addEventListener('pointerup', () => { drag = null; });
  cv.addEventListener('dblclick', resetCam);

  function clearFxGroup() {
    for (const m of marks) fxGroup.remove(m.mesh);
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
    for (const entry of carMeshes.values()) {
      scene.remove(entry.mesh);
      disposeObject(entry.mesh);
      if (entry.shadow) { scene.remove(entry.shadow); entry.shadow.material?.dispose(); }
    }
    carMeshes.clear();
    if (scMesh) { scene.remove(scMesh); disposeObject(scMesh); scMesh = null; scBeacon = null; scFrontWheels = []; scBrakeLights = null; }
    if (scShadow) { scene.remove(scShadow); scShadow.material?.dispose(); scShadow = null; }
    for (const tm of truckMeshes) { scene.remove(tm.mesh); disposeObject(tm.mesh); }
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

    if (trackGroup) { scene.remove(trackGroup); disposeObject(trackGroup); trackGroup = null; trackObj = null; }
    clearCars();
    resetFx();

    const theme = themeFor(T);
    scene.background.set(theme.bg);
    hemi.groundColor.set(theme.grass);
    // Warm Mediterranean sun vs crisp afternoon sun
    const isMed = T.id === 'monza' || T.id === 'monaco' || T.id === 'southgarda';
    sun.color.setHex(isMed ? 0xffe4b5 : 0xffefd2);
    sun.intensity = isMed ? 3.2 : 3.0;
    hemi.color.setHex(isMed ? 0x90c8ff : 0xa4d4ff);

    trackObj = buildTrackScene(G, T, (x, y) => ({ x: (x - cx0) * scale, y: 0, z: (y - cy0) * scale }), scale);
    trackGroup = trackObj.group || trackObj;
    scene.add(trackGroup);
    layout();
  }

  function layout() {
    if (!G) return;
    focusInit = false;
    const fig = cv.parentElement || cv;
    W = Math.max(1, fig.clientWidth);
    H = Math.max(1, fig.clientHeight);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    hud.width = Math.round(W * dpr);
    hud.height = Math.round(H * dpr);

    const [x0, y0, x1, y1] = G.bounds;
    const pad = G.hw * scale * 4.5;
    const ww = (x1 - x0) * scale + pad;
    const wh = (y1 - y0) * scale + pad;
    const aspect = W / H;
    const projW = ww * Math.cos(AZIMUTH) + wh * Math.sin(AZIMUTH);
    const projH = (ww * Math.sin(AZIMUTH) + wh * Math.cos(AZIMUTH)) * Math.sin(ELEVATION);
    baseHalfH = Math.max(projH / 2, projW / (2 * aspect)) * 1.06;
  }

  function emit(wx, wy, s, vx, vy, rMeters, col, life, kind = 'smoke') {
    if (parts.length >= 260) {
      const old = parts.shift();
      fxGroup.remove(old.mesh);
      old.mesh.material.dispose();
    }
    const isSpark = kind === 'spark';
    const isFire = kind === 'fire';
    const mat = new THREE.MeshBasicMaterial({
      color: col,
      transparent: true,
      opacity: isSpark ? 0.95 : isFire ? 0.85 : 0.44,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(isSpark ? sparkGeo : smokeGeo, mat);
    const w = toWorld(wx, wy, s, 0);
    const sz = Math.max(0.06, rMeters * scale * (isSpark ? 1.5 : 1.9));
    mesh.position.set(w.x, w.y + sz * 0.5, w.z);
    mesh.scale.setScalar(sz);
    if (isSpark) mesh.lookAt(w.x + vx * scale, w.y + 0.25, w.z + vy * scale);
    fxGroup.add(mesh);
    parts.push({
      mesh, groundY: w.y + 0.05,
      vx: vx * scale, vy: isFire ? 2.8 : isSpark ? 2.4 : 1.15, vz: vy * scale,
      s: sz, t: 0, life, kind,
    });
  }

  function addMark(m) {
    if (marks.length >= 500) {
      const old = marks.shift();
      fxGroup.remove(old.mesh);
    }
    const hasXY = Number.isFinite(m.wx) && Number.isFinite(m.wy);
    const q = hasXY ? { x: m.wx, y: m.wy, a: m.a } : pose(G, m.s, m.d);
    const w = toWorld(q.x, q.y, m.s || 0, m.d || 0);
    let mesh;
    if (m.kind === 'skid') {
      mesh = new THREE.Mesh(skidGeo, skidMat);
      mesh.rotation.y = -(m.a ?? q.a);
      mesh.scale.set(Math.max(0.14, m.len * scale * 1.9), 1, Math.max(0.07, m.w * scale * 1.4));
      mesh.position.set(w.x, w.y + 0.014, w.z);
    } else {
      mesh = new THREE.Mesh(scorchGeo, scorchMat);
      mesh.scale.setScalar(Math.max(0.22, m.r * scale));
      mesh.position.set(w.x, w.y + 0.016, w.z);
    }
    fxGroup.add(mesh);
    marks.push({ mesh });
  }

  function spawnRing(wx, wy, s, maxR, col, life) {
    const mat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.82, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(ringGeo, mat);
    const w = toWorld(wx, wy, s, 0);
    mesh.position.set(w.x, w.y + 0.08, w.z);
    fxGroup.add(mesh);
    rings.push({ mesh, maxR: Math.max(0.35, maxR * scale), t: 0, life });
  }

  function spawnDebris(wx, wy, s, vx, vz, kind, col, carW) {
    if (debris.length >= 90) {
      const old = debris.shift();
      fxGroup.remove(old.mesh);
      old.mesh.material.dispose();
    }
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: kind === 'rubber' ? 0.9 : 0.45, metalness: kind === 'carbon' ? 0.35 : 0.2 });
    const mesh = new THREE.Mesh(debrisGeo, mat);
    const w = toWorld(wx, wy, s, 0);
    const sz = Math.max(0.05, carW * scale * (kind === 'rubber' ? 0.14 : 0.24));
    mesh.scale.set(sz * 1.2, sz * 0.65, sz * 0.85);
    mesh.position.set(w.x, w.y + 0.16, w.z);
    mesh.castShadow = true;
    fxGroup.add(mesh);
    debris.push({
      mesh, groundY: w.y + sz * 0.25,
      vx: vx * scale, vy: 1.8 + Math.random() * 2.8, vz: vz * scale,
      rx: (Math.random() - 0.5) * 14, ry: (Math.random() - 0.5) * 14, rz: (Math.random() - 0.5) * 14,
      t: 0,
    });
  }

  function onEvents(evs, R) {
    if (!G || !R) return;
    const u = G.hw, carW = R.W || R.L * 0.42;
    for (const e of evs) {
      if (e.type === 'lockup') {
        const q = pose(G, e.s, e.d);
        addMark({ kind: 'skid', s: e.s, d: e.d, a: q.a + (e.c?.yaw || 0), w: R.L * 0.18, len: R.L * 0.45 });
        for (let i = 0; i < 4; i++) {
          emit(q.x, q.y, e.s, (Math.random() - 0.5) * u * 1.1, (Math.random() - 0.5) * u * 1.1, carW * (0.2 + Math.random() * 0.14), 0xf0f2f5, 0.72, 'smoke');
        }
      } else if (e.type === 'rub') {
        const q = pose(G, e.s, e.d);
        for (let i = 0; i < 6; i++) {
          const a = Math.random() * 6.28, sp = u * (2.5 + Math.random() * 4);
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.08, 0xffd24d, 0.24, 'spark');
        }
      } else if (e.type === 'contact') {
        const q = pose(G, e.b.s, e.b.d), mine = e.a.me || e.b.me, sh = e.tier === 'shunt';
        if (e.sev > 0.35) spawnRing(q.x, q.y, e.b.s, R.L * (1.6 + e.sev * (sh ? 1.1 : 0.7)), mine ? 0xff4f4f : 0xffd24d, 0.35);
        for (let i = 0; i < (sh ? 14 : 10); i++) {
          const a = Math.random() * 6.28, sp = u * (3.5 + Math.random() * 6);
          emit(q.x, q.y, e.b.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.09, 0xffd24d, 0.32, 'spark');
        }
        for (let i = 0; i < (sh ? 7 : 4); i++) {
          const a = Math.random() * 6.28, sp = u * (1.5 + Math.random() * 3.2);
          const dk = i % 3 === 0 ? 'rubber' : i % 2 ? 'body' : 'carbon';
          const col = dk === 'rubber' ? '#141414' : dk === 'carbon' ? '#1a1d22' : e.b.c1;
          spawnDebris(q.x, q.y, e.b.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, col, carW);
        }
        if (mine) { shake = Math.max(shake, sh ? 9 : 6); flashT = sh ? 0.3 : 0.2; } else if (e.sev > 0.6) shake = Math.max(shake, sh ? 5 : 3);
      } else if (e.type === 'wall') {
        const q = pose(G, e.s, e.d);
        spawnRing(q.x, q.y, e.s, R.L * (e.fire > 0.4 ? 2.8 : 2.0), e.fire > 0.4 ? 0xff551a : 0xffae33, 0.38);
        for (let i = 0; i < 16; i++) {
          const a = Math.random() * 6.28, sp = u * (4 + Math.random() * 7);
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.1, 0xffae33, 0.35, 'spark');
        }
        for (let i = 0; i < 7; i++) {
          const a = Math.random() * 6.28, sp = u * (1.8 + Math.random() * 3.8);
          const dk = i % 3 === 0 ? 'carbon' : i % 4 === 1 ? 'rubber' : 'body';
          const col = dk === 'rubber' ? '#141414' : dk === 'carbon' ? '#1a1d22' : (i % 2 ? e.c.c1 : e.c.c2);
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, col, carW);
        }
        if (e.fire > 0.4) {
          addMark({ kind: 'scorch', s: e.s, d: e.d, r: R.L * 0.9 });
          for (let i = 0; i < 8; i++) {
            emit(q.x + (Math.random() - 0.5) * u * 0.4, q.y + (Math.random() - 0.5) * u * 0.4, e.s,
              (Math.random() - 0.5) * u * 1.8, (Math.random() - 0.5) * u * 1.8,
              carW * (0.4 + Math.random() * 0.35), i < 3 ? 0xfff3a1 : 0xff6a1a, 0.42, 'fire');
          }
        }
        if (e.c.me) { shake = Math.max(shake, 9.5); flashT = 0.35; } else if (e.imp > 0.45) shake = Math.max(shake, 4.5);
      } else if (e.type === 'landing') {
        const q = pose(G, e.s, e.d);
        const imp = Math.min(2.5, (e.imp || 1) * 0.35);
        const nSparks = e.bottom ? 16 : 10;
        for (let i = 0; i < nSparks; i++) {
          const a = Math.random() * 6.28, sp = u * (2.2 + Math.random() * 4.0) * imp;
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.08, e.bottom ? 0xffe066 : 0xffd24d, 0.28, 'spark');
        }
        for (let i = 0; i < 6; i++) {
          const a = Math.random() * 6.28, sp = u * (0.8 + Math.random() * 1.8) * imp;
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * (0.28 + Math.random() * 0.16), 0xd8d2c5, 0.65, 'smoke');
        }
      } else if (e.type === 'aeroLoss') {
        const q = pose(G, e.s, e.d);
        for (let i = 0; i < 8; i++) {
          const a = Math.random() * 6.28, sp = u * (2.0 + Math.random() * 4.2);
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, 'carbon', '#1a1d22', carW);
        }
      } else if (e.type === 'interlock') {
        const q = pose(G, e.s, e.d);
        if (e.launched) spawnRing(q.x, q.y, e.s, R.L * 2.2, 0xff7043, 0.38);
        for (let i = 0; i < 12; i++) {
          const a = Math.random() * 6.28, sp = u * (3.2 + Math.random() * 5.5);
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.09, 0xffd24d, 0.30, 'spark');
        }
        for (let i = 0; i < 6; i++) {
          const a = Math.random() * 6.28, sp = u * (1.8 + Math.random() * 3.8);
          const dk = i % 2 === 0 ? 'rubber' : 'carbon';
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, dk === 'rubber' ? '#141414' : '#1a1d22', carW);
        }
      } else if (e.type === 'wheelRub') {
        const q = pose(G, e.s, e.d);
        for (let i = 0; i < 6; i++) {
          const a = Math.random() * 6.28, sp = u * (2.0 + Math.random() * 3.6);
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.075, 0xffe066, 0.22, 'spark');
        }
        for (let i = 0; i < 3; i++) {
          emit(q.x, q.y, e.s, (Math.random() - 0.5) * u * 1.2, (Math.random() - 0.5) * u * 1.2, carW * 0.18, 0x26282c, 0.42, 'smoke');
        }
      }
    }
  }

  function projectTo2D(wx, wy, wz) {
    projVec.set(wx, wy, wz).project(camera);
    return {
      x: (projVec.x * 0.5 + 0.5) * W,
      y: (-projVec.y * 0.5 + 0.5) * H,
      vis: projVec.z >= -1 && projVec.z <= 1,
    };
  }

  function updateDynamicShadows(targetX, targetZ, halfW, halfH) {
    // Fit 2048x2048 shadow frustum tightly to the visible ground viewport, snapped to texel grid
    const extent = Math.min(135, Math.max(7, Math.hypot(halfW, halfH / Math.sin(ELEVATION)) * 1.28));
    const texelSize = (extent * 2) / 2048;
    // Build orthonormal basis around sunDir to snap shadow camera without shimmer
    sunRight.set(-sunDir.z, 0, sunDir.x).normalize();
    sunUp.crossVectors(sunDir, sunRight).normalize();
    lightOrigin.set(targetX, 0, targetZ);
    const rx = Math.round(lightOrigin.dot(sunRight) / texelSize) * texelSize;
    const ry = Math.round(lightOrigin.dot(sunUp) / texelSize) * texelSize;
    const snapX = sunRight.x * rx + sunUp.x * ry;
    const snapZ = sunRight.z * rx + sunUp.z * ry;

    sun.target.position.set(snapX, 0, snapZ);
    sun.position.set(snapX + sunDir.x * 145, sunDir.y * 145, snapZ + sunDir.z * 145);
    sun.shadow.camera.left = -extent;
    sun.shadow.camera.right = extent;
    sun.shadow.camera.top = extent;
    sun.shadow.camera.bottom = -extent;
    sun.shadow.normalBias = Math.max(0.008, extent * 0.0006);
    sun.shadow.camera.updateProjectionMatrix();
  }

  function drawMinimap(R, targetX, targetZ, halfW, halfH) {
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
    const vwM = (halfW * 2) / scale, vhM = (halfH * 2 / Math.sin(ELEVATION)) / scale;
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

  function draw(R, kind, floaters, dt = 0.016) {
    fxT += dt;
    if (R?.L) lastCarL = R.L;
    if (calm) { shake = 0; flashT = 0; }
    if (shake > 0) shake = Math.max(0, shake - dt * 22);
    if (flashT > 0) flashT = Math.max(0, flashT - dt);

    if (trackObj && trackObj.update) trackObj.update(fxT);
    // Sync 3D gantry start lights with HUD start lights when counting down
    if (trackObj && trackObj.setStartLights && ovLights) {
      const lit = ovLights.classList.contains('on') ? ovLights.querySelectorAll('i.on').length : 0;
      trackObj.setStartLights(lit);
    }

    const tgt = R && R.cars[0] ? (R.cars[cam.targetId] || R.cars[0]) : null;
    if (cam.follow && tgt && G) {
      const wq = carWorldPose(tgt);
      const w = toWorld(wq.x, wq.y, tgt.s, tgt.d);
      const spdFrac = Math.min(1, (tgt.v || 0) / Math.max(1, R.k || 50));
      if (!manualZoom) {
        targetZoom = clampZoom(wantFollowZoom() * (1.08 - 0.20 * spdFrac));
      }
      const zoomScale = Math.min(1, 3.5 / Math.max(1, cam.zoom));
      let aheadM = (7 + 22 * spdFrac) * (T.type === 'kart' ? 0.5 : 1) * zoomScale;
      const slideT = tgt.spinT > 0 ? 1 : Math.min(1, Math.max(0, (Math.abs(tgt.beta || 0) - 0.15) / 0.25));
      aheadM *= 1 - 0.65 * slideT;
      const wantX = w.x + Math.cos(wq.a) * aheadM * scale;
      const wantZ = w.z + Math.sin(wq.a) * aheadM * scale;
      if (!focusInit) {
        focusX = wantX; focusZ = wantZ; focusInit = true;
      } else {
        const af = calm ? 1 : 1 - Math.exp(-Math.min(14, 9 + cam.zoom * 0.08) * dt);
        focusX += (wantX - focusX) * af;
        focusZ += (wantZ - focusZ) * af;
      }
      const az = calm ? 1 : 1 - Math.exp(-(manualZoom ? 12 : 2.8) * dt);
      cam.zoom = clampZoom(cam.zoom + (targetZoom - cam.zoom) * az);
      if (Math.abs(targetZoom - cam.zoom) < 0.002) cam.zoom = targetZoom;
      const panBlend = Math.min(1, Math.max(0, (cam.zoom - 1) / 0.35));
      cam.panX = focusX * panBlend;
      cam.panY = focusZ * panBlend;
    } else if (!cam.follow) {
      if (Math.abs(targetZoom - cam.zoom) > 0.0005) {
        const oldZ = cam.zoom;
        const az = calm ? 1 : 1 - Math.exp(-12 * dt);
        cam.zoom = clampZoom(cam.zoom + (targetZoom - cam.zoom) * az);
        if (Math.abs(targetZoom - cam.zoom) < 0.002) cam.zoom = targetZoom;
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

    const sx = shake > 0 ? (Math.random() - 0.5) * 0.2 * shake / Math.max(1, cam.zoom * 0.4) : 0;
    const sz = shake > 0 ? (Math.random() - 0.5) * 0.2 * shake / Math.max(1, cam.zoom * 0.4) : 0;
    const aspect = W / H;
    const halfH = baseHalfH / cam.zoom;
    const halfW = halfH * aspect;
    camera.left = -halfW; camera.right = halfW;
    camera.top = halfH; camera.bottom = -halfH;
    camera.updateProjectionMatrix();

    const targetX = cam.panX + sx, targetZ = cam.panY + sz;
    camera.position.set(targetX + camOffset.x, camOffset.y, targetZ + camOffset.z);
    camera.lookAt(targetX, 0, targetZ);

    updateDynamicShadows(targetX, targetZ, halfW, halfH);

    // Projected screen length of a car to decide overview dot assist
    const carL = (R?.L || 4.8) * scale;
    const carScreenPx = carL * (H / (halfH * 2));
    const useDotAssist = carScreenPx < 5.5;

    if (R && G) {
      if (carKind !== kind) { clearCars(); carKind = kind; }
      const u = G.hw, carW = R.W || R.L * 0.42;

      for (const c of R.cars) {
        let entry = carMeshes.get(c.id);
        if (!entry) {
          const built = buildCarMesh(kind, carL, c.c1, c.c2);
          const mesh = built.group || built;
          const sh = new THREE.Mesh(shadowGeo, shadowMat.clone());
          // Contact shadow sits slightly above asphalt (never buried underneath!)
          sh.userData.shared = true;
          const shadowBaseScale = Math.max(0.18, carL * 0.92);
          sh.scale.setScalar(shadowBaseScale);
          sh.rotation.order = 'YXZ';
          scene.add(sh);
          mesh.rotation.order = 'YXZ';
          scene.add(mesh);
          entry = {
            mesh,
            shadow: sh,
            shadowBaseScale,
            mat1: built.mat1,
            mat2: built.mat2,
            c1: c.c1,
            c2: c.c2,
            brakeLights: built.brakeLights,
            boostMesh: built.boostMesh,
            frontWheels: built.frontWheels || [],
          };
          carMeshes.set(c.id, entry);
        }
        if (entry.c1 !== c.c1 && entry.mat1) { entry.mat1.color.set(c.c1); entry.c1 = c.c1; }
        if (entry.c2 !== c.c2 && entry.mat2) { entry.mat2.color.set(c.c2); entry.c2 = c.c2; }

        const wq = carWorldPose(c);
        const w = toWorld(wq.x, wq.y, c.s, c.d);
        let ang = wq.a;
        if (c.pitT <= 0 && !Number.isFinite(c.theta)) {
          const ra = pose(G, c.s - R.L * 0.35, c.d);
          const fa = pose(G, c.s + R.L * 0.35, c.d + (c.in?.str || 0) * G.hw * 0.12);
          ang = Math.atan2(fa.y - ra.y, fa.x - ra.x) + (c.yaw || 0);
        }

        // Compute bridge pitch (Suzuka) + 6-DOF pitch/roll/heave, and oval banking roll
        const eAhead = elevAt(c.s + R.L * 0.5), eBehind = elevAt(c.s - R.L * 0.5);
        const bridgePitch = Math.atan2(eAhead - eBehind, Math.max(0.05, R.L * scale));
        const bankRoll = G.pitSide * bankAt(c.s);
        const cz = c.z || 0;
        const zOff = cz * scale;

        entry.mesh.position.set(w.x, w.y + zOff, w.z);
        entry.mesh.rotation.set(bankRoll - (c.roll || 0), -ang, bridgePitch + (c.pitch || 0));
        entry.mesh.visible = !useDotAssist;

        if (entry.shadow) {
          entry.shadow.visible = !useDotAssist;
          const airFade = cz > 0.02 ? Math.max(0.35, 1 - cz * 0.18) : 1;
          const shScale = entry.shadowBaseScale * (cz > 0.02 ? Math.max(0.65, 1 - cz * 0.1) : 1);
          entry.shadow.position.set(w.x + SUN.dx * zOff * 0.65, w.y + 0.014, w.z + SUN.dy * zOff * 0.65);
          entry.shadow.rotation.set(bankRoll, -ang, bridgePitch);
          entry.shadow.scale.setScalar(shScale);
          entry.shadow.material.opacity = airFade;
        }

        // Live front-wheel steering angle
        const steerRad = -(c.in?.str || 0) * 0.42;
        for (const fw of entry.frontWheels) fw.rotation.y = steerRad;

        if (entry.brakeLights) {
          entry.brakeLights.visible = !!(c.braking && c.pitT <= 0 && !c.out);
        }
        if (entry.boostMesh) {
          const showBoost = !!(c.boost && c.pitT <= 0 && !c.out);
          entry.boostMesh.visible = showBoost;
          if (showBoost && entry.boostMesh.material) {
            entry.boostMesh.material.color.setHex(GLOW_HEX[c.boost] || 0x35c27a);
            entry.boostMesh.scale.set(1 + Math.sin(fxT * 28 + c.id) * 0.15, 1, 1);
          }
        }

        // Live tire smoke, gravel dust, and fire FX
        if (c.pitT <= 0 && !c.out && c.v > 4) {
          const fSat = c.frontSat || 0, rSat = c.rearSat || 0;
          if (c.spinT > 0 && Math.random() < 0.5) {
            addMark({ kind: 'skid', wx: wq.x, wy: wq.y, s: c.s, d: c.d, a: ang, w: R.L * 0.18, len: R.L * 0.2 });
            emit(wq.x, wq.y, c.s, (Math.random() - 0.5) * u * 1.1, (Math.random() - 0.5) * u * 1.1, carW * 0.24, 0xebedf0, 0.55, 'smoke');
          } else if ((c.wheelLock?.[0] || c.wheelLock?.[1] || (fSat > 0.96 && (c.in?.brk || 0) > 0.35)) && Math.random() < 0.35) {
            const cosA = Math.cos(ang), sinA = Math.sin(ang);
            const flLocked = c.wheelLock ? c.wheelLock[0] : true;
            const frLocked = c.wheelLock ? c.wheelLock[1] : true;
            for (const [locked, side] of [[flLocked, 1], [frLocked, -1]]) {
              if (!locked) continue;
              const fx = wq.x + cosA * R.L * 0.3 - sinA * side * carW * 0.36;
              const fy = wq.y + sinA * R.L * 0.3 + cosA * side * carW * 0.36;
              addMark({ kind: 'skid', wx: fx, wy: fy, s: c.s, d: c.d, a: ang, w: carW * 0.22, len: R.L * 0.22 });
              emit(fx, fy, c.s, (Math.random() - 0.5) * u * 0.7, (Math.random() - 0.5) * u * 0.7, carW * 0.16, 0xf2f4f7, 0.5, 'smoke');
            }
          } else if (rSat > 0.98 && Math.random() < 0.25) {
            const rx = wq.x - Math.cos(ang) * R.L * 0.3, ry = wq.y - Math.sin(ang) * R.L * 0.3;
            emit(rx, ry, c.s, (Math.random() - 0.5) * u * 0.6, (Math.random() - 0.5) * u * 0.6, carW * 0.16, 0xebebeb, 0.45, 'smoke');
          }
          if (c.offTrack && Math.random() < 0.4) {
            emit(wq.x, wq.y, c.s, (Math.random() - 0.5) * u * 1.2, (Math.random() - 0.5) * u * 1.2, carW * 0.2, 0xc9b08a, 0.45, 'smoke');
          }
        }
        if (entry.wheels && c.cornerDmg) {
          const cosA = Math.cos(ang), sinA = Math.sin(ang);
          for (let wi = 0; wi < entry.wheels.length; wi++) {
            const det = !!c.cornerDmg[wi]?.detached;
            entry.wheels[wi].visible = !det;
            if (det && c.v > 3 && Math.random() < 0.65) {
              const lx = wi < 2 ? R.L * 0.3 : -R.L * 0.3;
              const ly = (wi % 2 === 0 ? 1 : -1) * carW * 0.36;
              const sx = wq.x + cosA * lx - sinA * ly;
              const sy = wq.y + sinA * lx + cosA * ly;
              emit(sx, sy, c.s, (Math.random() - 0.5) * u * 1.8, (Math.random() - 0.5) * u * 1.8, carW * 0.08, 0xffe066, 0.24, 'spark');
            }
          }
        }
        if (c.fire > 0) {
          if (Math.random() < 0.6) emit(wq.x, wq.y, c.s, (Math.random() - 0.5) * u * 0.8, (Math.random() - 0.5) * u * 0.8, carW * (0.25 + c.fire * 0.35), 0x262930, 0.72, 'smoke');
          if (c.fire > 0.25 && Math.random() < 0.7) emit(wq.x, wq.y, c.s, (Math.random() - 0.5) * u * 0.7, (Math.random() - 0.5) * u * 0.7, carW * (0.22 + c.fire * 0.3), Math.random() < 0.5 ? 0xff6a1a : 0xffd23f, 0.28, 'fire');
        }
      }

      // Safety car
      if (R.sc > 0 && (R.scCar || R.scLead)) {
        if (!scMesh) {
          const sb = buildSafetyCarMesh(carL * 1.05);
          scMesh = sb.group || sb;
          scBeacon = sb.beacon || null;
          scFrontWheels = sb.frontWheels || [];
          scBrakeLights = sb.brakeLights || null;
          scMesh.rotation.order = 'YXZ';
          scene.add(scMesh);
          scShadow = new THREE.Mesh(shadowGeo, shadowMat.clone());
          scShadow.userData.shared = true;
          scShadowBaseScale = Math.max(0.18, carL * 1.05 * 0.92);
          scShadow.scale.setScalar(scShadowBaseScale);
          scShadow.rotation.order = 'YXZ';
          scene.add(scShadow);
        }
        const sc = R.scCar;
        const sq = sc ? { x: sc.x, y: sc.y, a: sc.theta, s: sc.s, d: sc.d } : { ...pose(G, R.scLead.s + R.L * 2.2, R.scLead.d), s: R.scLead.s + R.L * 2.2, d: R.scLead.d };
        const sw = toWorld(sq.x, sq.y, sq.s, sq.d);
        const eA = elevAt(sq.s + R.L * 0.5), eB = elevAt(sq.s - R.L * 0.5);
        const scPitch = Math.atan2(eA - eB, Math.max(0.05, R.L * scale)) + (sc ? sc.pitch || 0 : 0);
        const scRoll = G.pitSide * bankAt(sq.s) - (sc ? sc.roll || 0 : 0);
        const scZ = sc ? (sc.z || 0) * scale : 0;
        scMesh.position.set(sw.x, sw.y + scZ, sw.z);
        scMesh.rotation.set(scRoll, -sq.a, scPitch);
        scMesh.visible = !useDotAssist;
        if (scShadow) {
          scShadow.visible = !useDotAssist;
          scShadow.position.set(sw.x + SUN.dx * scZ * 0.65, sw.y + 0.014, sw.z + SUN.dy * scZ * 0.65);
          scShadow.rotation.set(G.pitSide * bankAt(sq.s), -sq.a, Math.atan2(eA - eB, Math.max(0.05, R.L * scale)));
        }
        const scSteer = sc ? -(sc.in?.str || 0) * 0.42 : 0;
        for (const fw of scFrontWheels) fw.rotation.y = scSteer;
        if (scBrakeLights) scBrakeLights.visible = !!(sc && sc.braking);
        if (scBeacon && scBeacon.material) scBeacon.material.emissiveIntensity = (Math.floor(fxT * 8) % 2) ? 3.5 : 0.4;
      } else {
        if (scMesh) scMesh.visible = false;
        if (scShadow) scShadow.visible = false;
      }

      // Recovery trucks
      const trucks = R.trucks || [];
      while (truckMeshes.length < trucks.length) {
        const tb = buildTruckMesh(carL);
        const tm = tb.group || tb;
        scene.add(tm);
        truckMeshes.push({ mesh: tm, beacon: tb.beacon || null });
      }
      for (let i = 0; i < truckMeshes.length; i++) {
        const tm = truckMeshes[i];
        if (i < trucks.length) {
          const tr = trucks[i], tq = pose(G, tr.s, tr.d);
          const tw = toWorld(tq.x, tq.y, tr.s, tr.d);
          if (tr.state === 'work' && Math.random() < 0.5) emit(tq.x, tq.y, tr.s, (Math.random() - 0.5) * u * 1.4, (Math.random() - 0.5) * u * 1.4, carW * 0.22, 0xf5faff, 0.35, 'smoke');
          tm.mesh.position.set(tw.x, tw.y, tw.z);
          tm.mesh.rotation.y = -tq.a;
          tm.mesh.visible = true;
          if (tm.beacon && tm.beacon.material) tm.beacon.material.emissiveIntensity = (Math.floor(fxT * 10) % 2) ? 3.5 : 0.4;
        } else {
          tm.mesh.visible = false;
        }
      }

      // Update 3D FX particles, debris, and shockwave rings
      for (const d of debris) {
        if (d.t < 0.85) {
          d.vy -= 12 * dt;
          d.mesh.position.x += d.vx * dt;
          d.mesh.position.y = Math.max(d.groundY, d.mesh.position.y + d.vy * dt);
          d.mesh.position.z += d.vz * dt;
          if (d.mesh.position.y <= d.groundY) { d.vy *= -0.28; d.vx *= 0.68; d.vz *= 0.68; }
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
        r.mesh.scale.setScalar(Math.max(0.05, r.maxR * p));
        r.mesh.material.opacity = (1 - p) * 0.82;
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]; p.t += dt;
        if (p.t >= p.life) { fxGroup.remove(p.mesh); p.mesh.material.dispose(); parts.splice(i, 1); continue; }
        if (p.kind === 'spark') p.vy -= 10 * dt;
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        if (p.kind === 'spark' && p.mesh.position.y < p.groundY) {
          p.mesh.position.y = p.groundY;
          p.vy *= -0.35;
        }
        const fade = 1 - p.t / p.life;
        p.mesh.material.opacity = fade * (p.kind === 'spark' ? 0.95 : p.kind === 'fire' ? 0.85 : 0.44);
        if (p.kind === 'smoke') p.mesh.scale.setScalar(p.s * (1 + p.t * 1.45));
      }
    }

    renderer.render(scene, camera);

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

    if (flashT > 0) {
      hg.fillStyle = `rgba(227,38,27,${(flashT / 0.35) * 0.22})`;
      hg.fillRect(0, 0, W, H);
    }
  }

  return {
    setTrack,
    layout,
    draw,
    resetFx,
    onEvents,
    setFollow,
    setTarget,
    cutTo,
    zoomBy,
    resetCam,
    getCam: () => ({ ...cam, maxZoom: maxZoom() }),
    at: (s, d) => P(s, d || 0),
  };
}
