// Drawing: 3D sunlit isometric diorama with procedural sky IBL, dynamic soft shadows,
// OSM scenery, broadcast follow camera, minimap, and 2D HUD overlay.
import * as THREE from 'three';
import { geo, pose } from './geometry.js';
import { SUN, themeFor } from './render-env.js';
import { drawCar, drawCarDot } from './render-art.js';
import { buildCarMesh, buildSafetyCarMesh, buildTruckMesh, buildTrackScene } from './models3d.js';
import { getDebrisGeometry } from './cars3d.js';
import { computeShadowFrustum, evalWheelFx } from './track3d-math.js';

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
    if (child.geometry && !child.geometry.userData?.shared && !seenGeo.has(child.geometry)) {
      seenGeo.add(child.geometry);
      child.geometry.dispose();
    }
    if (child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (!m || m.userData?.shared || seenMat.has(m)) continue;
        seenMat.add(m);
        for (const k of ['map', 'bumpMap', 'roughnessMap', 'normalMap']) {
          if (m[k] && !m[k].userData?.shared && !seenTex.has(m[k])) { seenTex.add(m[k]); m[k].dispose(); }
        }
        m.dispose();
      }
    }
  });
}

const SKY_PALETTES = {
  med: {
    zenith: 0x2666b8, midSky: 0x62a4e4, horizon: 0xf7dfbd, ground: 0x7a8a56, sunColor: 0xfff3d6,
  },
  coastal: {
    zenith: 0x2b74c8, midSky: 0x6fb4ea, horizon: 0xe6eff6, ground: 0x6f7f78, sunColor: 0xfff7e6,
  },
  speedway: {
    zenith: 0x2462b5, midSky: 0x63a6e6, horizon: 0xebe4d4, ground: 0x5c7d48, sunColor: 0xfff4dc,
  },
  lush: {
    zenith: 0x2a66b6, midSky: 0x6baae2, horizon: 0xe2eaf2, ground: 0x557544, sunColor: 0xfff5e0,
  },
};

function skyPaletteKey(T) {
  const id = String(T?.id || '').toLowerCase();
  if (id === 'monza' || id === 'monaco' || id === 'southgarda') return 'med';
  if (id === 'longbeach') return 'coastal';
  if (id === 'daytona' || id === 'daytonarc' || id === 'talladega' || id === 'indy' || id === 'bristol' || id === 'iowa' || id === 'martinsville' || id === 'sebring') return 'speedway';
  return 'lush';
}

function createSkyMaterial(sunDir, palette) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone() },
      uZenith: { value: new THREE.Color(palette.zenith) },
      uMidSky: { value: new THREE.Color(palette.midSky) },
      uHorizon: { value: new THREE.Color(palette.horizon) },
      uGround: { value: new THREE.Color(palette.ground) },
      uSunCol: { value: new THREE.Color(palette.sunColor) },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uZenith;
      uniform vec3 uMidSky;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      uniform vec3 uSunCol;
      varying vec3 vDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 skyCol = mix(uHorizon, uMidSky, smoothstep(0.0, 0.24, max(0.0, h)));
        skyCol = mix(skyCol, uZenith, smoothstep(0.18, 0.85, max(0.0, h)));
        vec3 col = h >= 0.0
          ? skyCol
          : mix(uHorizon * 0.82, uGround, pow(clamp(-h, 0.0, 1.0), 0.45));

        if (h > 0.01) {
          vec2 uv = d.xz / (h + 0.18) * 1.15;
          float n = vnoise(uv) * 0.55 + vnoise(uv * 2.3 + 7.1) * 0.30 + vnoise(uv * 4.8 + 13.7) * 0.15;
          float cloud = smoothstep(0.56, 0.80, n) * smoothstep(0.02, 0.22, h) * (1.0 - smoothstep(0.65, 0.98, h));
          col = mix(col, mix(uSunCol, vec3(1.0), 0.45), cloud * 0.38);
        }

        float sunAmt = max(dot(d, uSunDir), 0.0);
        col += uSunCol * pow(sunAmt, 12.0) * 0.42;
        col += uSunCol * pow(sunAmt, 220.0) * 2.4;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// Procedural sky-dome IBL baked via PMREMGenerator for crisp clearcoat/metal/glass reflections
function createSkyEnvMap(renderer, sunDir, palette) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envScene = new THREE.Scene();
  const skyGeo = new THREE.SphereGeometry(60, 24, 16);
  const skyMat = createSkyMaterial(sunDir, palette);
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
  const sunDir = new THREE.Vector3(SUN.dx, 0.82, SUN.dy).normalize();
  const defaultSkyPal = SKY_PALETTES.lush;
  scene.background = new THREE.Color(defaultSkyPal.horizon);
  const horizonFog = new THREE.Fog(defaultSkyPal.horizon, 260, 1150);
  scene.fog = null;

  const envCache = new Map();
  const getEnvRT = key => {
    let rt = envCache.get(key);
    if (!rt) {
      rt = createSkyEnvMap(renderer, sunDir, SKY_PALETTES[key] || defaultSkyPal);
      envCache.set(key, rt);
    }
    return rt;
  };
  scene.environment = getEnvRT('lush').texture;
  scene.environmentIntensity = 0.55;

  const skyMat = createSkyMaterial(sunDir, defaultSkyPal);
  const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1400, 32, 20), skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -1000;
  scene.add(skyMesh);

  // Golden-hour 3-point daylight rig aligned with SUN = { dx: 0.65, dy: 0.76 }
  const hemi = new THREE.HemisphereLight(0x9acfff, 0x34482c, 0.52);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffedd0, 3.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 25;
  sun.shadow.camera.far = 145;
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.014;
  sun.shadow.radius = 2.0;
  scene.add(sun);
  scene.add(sun.target);

  const rim = new THREE.DirectionalLight(0xaad0ff, 0.36);
  rim.position.set(-70, 38, -60);
  scene.add(rim);

  const camera = new THREE.OrthographicCamera(-80, 80, 50, -50, 10, 500);
  const perspCamera = new THREE.PerspectiveCamera(42, 1, 0.08, 2200);
  let camMode = 'iso';
  try {
    const qCam = new URLSearchParams(location.search).get('cam');
    if (qCam === 'ground') camMode = 'ground';
    else if (qCam === 'top' || qCam === '2d') camMode = 'top';
  } catch { }
  let activeCamera = camMode === 'ground' ? perspCamera : camera;
  let shadowExtent = 0;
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
  let pitTeamKey = '';
  let carMeshes = new Map(), carKind = null, lastCarL = 0;
  let scMesh = null, scShadow = null, scShadowBaseScale = 1, scBeacon = null, scFrontWheels = [], scBrakeLights = null, scUpdateRig = null, truckMeshes = [];
  const ovLights = typeof document !== 'undefined' ? document.getElementById('ov-lights') : null;
  let parts = [], debris = [], marks = [], rings = [], spillMeshes = new Map(), shake = 0, flashT = 0, fxT = 0;
  let cam = { zoom: 1, panX: 0, panY: 0, follow: false, targetId: 0 };
  let focusGroupIds = [];
  let targetZoom = 1, manualZoom = false, focusX = 0, focusZ = 0, focusInit = false;
  let lookDirX = 1, lookDirZ = 0, lookDirInit = false;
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
  const debrisGeo = getDebrisGeometry('carbon');
  const debrisGeos = {
    wing: getDebrisGeometry('wing'),
    endplate: getDebrisGeometry('endplate'),
    wishbone: getDebrisGeometry('wishbone'),
    wheel: getDebrisGeometry('wheel'),
    body: getDebrisGeometry('body'),
    carbon: getDebrisGeometry('carbon'),
    rubber: getDebrisGeometry('rubber'),
  };
  const smokeGeo = new THREE.IcosahedronGeometry(0.45, 1);
  const sparkGeo = new THREE.BoxGeometry(0.055, 0.055, 0.42);
  const sparkGlowTex = (() => {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 2, 32, 32, 31);
    gr.addColorStop(0, 'rgba(255,255,245,1)');
    gr.addColorStop(0.28, 'rgba(255,220,120,0.65)');
    gr.addColorStop(0.65, 'rgba(255,140,35,0.18)');
    gr.addColorStop(1, 'rgba(255,90,10,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  const shadowGeo = new THREE.PlaneGeometry(1.36, 0.86);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 4, 32, 32, 30);
    gr.addColorStop(0, 'rgba(10,12,16,0.34)');
    gr.addColorStop(0.65, 'rgba(10,12,16,0.14)');
    gr.addColorStop(1, 'rgba(10,12,16,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
  });
  const skidMat = new THREE.MeshBasicMaterial({
    color: 0x0d0e11, transparent: true, opacity: 0.48, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
  });
  const scorchMat = new THREE.MeshBasicMaterial({
    color: 0x0a0a0c, transparent: true, opacity: 0.62, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
  });
  const spillGeo = new THREE.PlaneGeometry(2, 2);
  spillGeo.rotateX(-Math.PI / 2);
  const makeSpillTex = isGravel => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    let seed = isGravel ? 1337 : 4242;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    // Wispy longitudinal streaks (no round polka-dot blob)
    for (let s = 0; s < 14; s++) {
      const x0 = 8 + rnd() * 34;
      const x1 = 86 + rnd() * 34;
      const y0 = 64 + (rnd() - 0.5) * 34;
      const y1 = y0 + (rnd() - 0.5) * 14;
      const lg = g.createLinearGradient(x0, y0, x1, y1);
      const col = isGravel ? '184,164,130' : '96,72,46';
      const aPeak = (isGravel ? 0.16 : 0.20) + rnd() * 0.14;
      lg.addColorStop(0, `rgba(${col},0)`);
      lg.addColorStop(0.32, `rgba(${col},${aPeak.toFixed(2)})`);
      lg.addColorStop(0.70, `rgba(${col},${(aPeak * 0.72).toFixed(2)})`);
      lg.addColorStop(1, `rgba(${col},0)`);
      g.strokeStyle = lg;
      g.lineWidth = 2.5 + rnd() * 6.5;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(x0, y0);
      g.quadraticCurveTo((x0 + x1) * 0.5, (y0 + y1) * 0.5 + (rnd() - 0.5) * 10, x1, y1);
      g.stroke();
    }
    // Scattered loose grains & pebbles flung along and outward from the streak
    const nGrains = isGravel ? 240 : 190;
    for (let k = 0; k < nGrains; k++) {
      const u = (rnd() + rnd()) * 0.5; // denser in middle along length
      const x = 6 + u * 116;
      const spread = 12 + (1 - Math.abs(u - 0.5) * 1.4) * 32;
      const y = 64 + (rnd() - 0.5) * 2 * spread * Math.pow(rnd(), 0.7);
      const rx = isGravel ? (0.8 + rnd() * 2.1) : (0.9 + rnd() * 2.4);
      const ry = rx * (0.45 + rnd() * 0.45);
      const a = 0.35 + rnd() * 0.5;
      g.fillStyle = isGravel
        ? (rnd() > 0.45 ? `rgba(208,190,158,${a.toFixed(2)})` : `rgba(138,120,94,${a.toFixed(2)})`)
        : (rnd() > 0.5 ? `rgba(116,88,58,${a.toFixed(2)})` : `rgba(68,50,32,${a.toFixed(2)})`);
      g.save();
      g.translate(x, y);
      g.rotate((rnd() - 0.5) * 0.7);
      g.beginPath();
      g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };
  const SPILL_TEX_SIZE = 128;
  const gravelSpillTex = makeSpillTex(true);
  const dirtSpillTex = makeSpillTex(false);
  function stampSpillTexture(ctx, isGravel, ang, seed, alpha = 1) {
    const src = (isGravel ? gravelSpillTex : dirtSpillTex).image;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = alpha;
    ctx.translate(SPILL_TEX_SIZE * 0.5, SPILL_TEX_SIZE * 0.5);
    const rot = Number.isFinite(ang) ? ang + ((seed % 11) - 5) * 0.035 : (seed || 0) * 0.628;
    ctx.rotate(rot);
    ctx.scale(1.0, 0.72 + ((seed % 7) * 0.05));
    ctx.drawImage(src, -SPILL_TEX_SIZE * 0.5, -SPILL_TEX_SIZE * 0.5, SPILL_TEX_SIZE, SPILL_TEX_SIZE);
    ctx.restore();
  }
  function createSpillCanvas(isGravel, ang, seed) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SPILL_TEX_SIZE;
    const ctx = canvas.getContext('2d');
    stampSpillTexture(ctx, isGravel, ang, seed, 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return { canvas, ctx, tex };
  }

  const projVec = new THREE.Vector3();
  const _camFwd = new THREE.Vector3();
  const _camRight = new THREE.Vector3();
  const _camUp = new THREE.Vector3();
  let listenerPose = null, audioDbg = null, showAcousticOverlay = false;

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
    if (c.pitT > 0 && G && G.pit) return pose(G, G.pit.stalls[c.id % 10], G.pit.boxD ?? G.pit.laneD);
    return G ? pose(G, c.s, c.d) : { x: 0, y: 0, a: 0 };
  }

  function maxZoom() {
    const carL = lastCarL || (T?.type === 'kart' ? 2.0 : 5.0);
    const worldPerPxAt1 = (baseHalfH * 2) / Math.max(1, H);
    const carPxAt1 = Math.max(0.08, (carL * scale) / worldPerPxAt1);
    const wantPx = 0.42 * Math.min(W, H);
    return Math.max(24, Math.min(220, wantPx / carPxAt1));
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
    cam.follow = false; cam.targetId = 0; manualZoom = false; focusInit = false; lookDirInit = false;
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
    if (!cam.follow) { focusInit = false; lookDirInit = false; }
  }

  function setTarget(id) { cam.targetId = id || 0; }
  function setFocusGroup(ids) { focusGroupIds = Array.isArray(ids) ? ids.slice(0, 4) : []; }
  function cutTo(id) {
    if (cam.targetId !== id) { cam.targetId = id || 0; focusInit = false; lookDirInit = false; }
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
    if (camMode === 'top') return { wx: dxPx * worldPerPx, wz: dyPx * worldPerPx };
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
          cam.follow = false; focusInit = false; lookDirInit = false; targetZoom = cam.zoom;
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
    cam.follow = false; focusInit = false; lookDirInit = false; targetZoom = cam.zoom;
    const off = screenToGroundOffset(e.clientX - drag.x, e.clientY - drag.y, cam.zoom);
    cam.panX = drag.px - off.wx;
    cam.panY = drag.py - off.wz;
  });
  cv.addEventListener('pointerup', () => { drag = null; });
  cv.addEventListener('dblclick', resetCam);

  function clearFxGroup() {
    for (const m of marks) fxGroup.remove(m.mesh);
    for (const d of debris) { fxGroup.remove(d.mesh); d.mesh.material.dispose(); }
    for (const p of parts) { fxGroup.remove(p.mesh); p.mesh.material.dispose(); if (p.glow) p.glow.material.dispose(); }
    for (const r of rings) { fxGroup.remove(r.mesh); r.mesh.material.dispose(); }
    for (const rec of spillMeshes.values()) { fxGroup.remove(rec.mesh); rec.mesh.material.dispose(); rec.tex.dispose(); }
    spillMeshes.clear();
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
    if (scMesh) { scene.remove(scMesh); disposeObject(scMesh); scMesh = null; scBeacon = null; scFrontWheels = []; scBrakeLights = null; scUpdateRig = null; }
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

    if (trackGroup) {
      scene.remove(trackGroup);
      disposeObject(trackGroup);
      if (trackObj && trackObj.dispose) trackObj.dispose();
      trackGroup = null;
      trackObj = null;
    }
    pitTeamKey = '';
    clearCars();
    resetFx();

    const theme = themeFor(T);
    const skyKey = skyPaletteKey(T);
    const skyPal = SKY_PALETTES[skyKey] || defaultSkyPal;
    scene.background.setHex(skyPal.horizon);
    horizonFog.color.setHex(skyPal.horizon);
    scene.environment = getEnvRT(skyKey).texture;
    skyMat.uniforms.uZenith.value.setHex(skyPal.zenith);
    skyMat.uniforms.uMidSky.value.setHex(skyPal.midSky);
    skyMat.uniforms.uHorizon.value.setHex(skyPal.horizon);
    skyMat.uniforms.uGround.value.setHex(skyPal.ground);
    skyMat.uniforms.uSunCol.value.setHex(skyPal.sunColor);

    hemi.groundColor.set(theme.grass);
    // Warm Mediterranean sun vs crisp afternoon sun
    const isMed = T.id === 'monza' || T.id === 'monaco' || T.id === 'southgarda';
    sun.color.setHex(isMed ? 0xffe4b5 : 0xffefd2);
    sun.intensity = isMed ? 3.2 : 3.0;
    hemi.color.setHex(isMed ? 0x90c8ff : 0xa4d4ff);
    shadowExtent = 0;

    trackObj = buildTrackScene(G, T, (x, y) => ({ x: (x - cx0) * scale, y: 0, z: (y - cy0) * scale }), scale);
    trackGroup = trackObj.group || trackObj;
    scene.add(trackGroup);
    layout();
  }

  function layout() {
    if (!G) return;
    focusInit = false; lookDirInit = false;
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
    const projW = camMode === 'top' ? ww : ww * Math.cos(AZIMUTH) + wh * Math.sin(AZIMUTH);
    const projH = camMode === 'top' ? wh : (ww * Math.sin(AZIMUTH) + wh * Math.cos(AZIMUTH)) * Math.sin(ELEVATION);
    baseHalfH = Math.max(projH / 2, projW / (2 * aspect)) * 1.06;
  }

  function emit(wx, wy, s, vx, vy, rMeters, col, life, kind = 'smoke') {
    if (parts.length >= 260) {
      const old = parts.shift();
      fxGroup.remove(old.mesh);
      old.mesh.material.dispose();
      if (old.glow) old.glow.material.dispose();
    }
    const isSpark = kind === 'spark';
    const isFire = kind === 'fire';
    const mat = new THREE.MeshBasicMaterial({
      color: isSpark ? new THREE.Color(col).multiplyScalar(1.6) : col,
      transparent: true,
      opacity: isSpark ? 0.98 : isFire ? 0.85 : 0.44,
      blending: isSpark ? THREE.AdditiveBlending : THREE.NormalBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(isSpark ? sparkGeo : smokeGeo, mat);
    let glow = null;
    if (isSpark && sparkGlowTex) {
      const gMat = new THREE.SpriteMaterial({
        map: sparkGlowTex,
        color: col,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      glow = new THREE.Sprite(gMat);
      glow.scale.set(3.4, 3.4, 1);
      mesh.add(glow);
    }
    const w = toWorld(wx, wy, s, 0);
    const sz = Math.max(0.03, rMeters * scale * (isSpark ? 0.85 : 1.9));
    mesh.position.set(w.x, w.y + sz * 0.5, w.z);
    mesh.scale.setScalar(sz);
    if (isSpark) mesh.lookAt(w.x + vx * scale, w.y + 0.25, w.z + vy * scale);
    fxGroup.add(mesh);
    parts.push({
      mesh, glow, groundY: w.y + 0.05,
      vx: vx * scale, vy: isFire ? 2.8 : isSpark ? 2.4 : 1.15, vz: vy * scale,
      s: sz, t: 0, life, kind,
    });
  }

  function addMark(m) {
    if (marks.length >= 900) {
      const old = marks.shift();
      fxGroup.remove(old.mesh);
    }
    const hasXY = Number.isFinite(m.wx) && Number.isFinite(m.wy);
    const q = hasXY ? { x: m.wx, y: m.wy, a: m.a } : pose(G, m.s, m.d);
    const w = toWorld(q.x, q.y, m.s || 0, m.d || 0);
    let mesh;
    if (m.kind === 'skid') {
      const ang = m.a ?? q.a;
      const sx = Math.max(0.14, m.len * scale * 1.9);
      mesh = new THREE.Mesh(skidGeo, skidMat);
      mesh.rotation.y = -ang;
      mesh.scale.set(sx, 1, Math.max(0.07, m.w * scale * 1.4));
      // Trail behind the contact patch so marks never protrude ahead of the tire
      mesh.position.set(w.x - Math.cos(ang) * sx * 0.5, w.y + 0.003, w.z - Math.sin(ang) * sx * 0.5);
      mesh.renderOrder = 16;
    } else {
      mesh = new THREE.Mesh(scorchGeo, scorchMat);
      mesh.scale.setScalar(Math.max(0.22, m.r * scale));
      mesh.position.set(w.x, w.y + 0.0032, w.z);
      mesh.renderOrder = 16;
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
    if (debris.length >= 140) {
      const old = debris.shift();
      fxGroup.remove(old.mesh);
      old.mesh.material.dispose();
    }
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: kind === 'rubber' ? 0.9 : 0.45, metalness: kind === 'carbon' || kind === 'wishbone' ? 0.35 : 0.2, transparent: true, opacity: 1 });
    const mesh = new THREE.Mesh(debrisGeos[kind] || debrisGeo, mat);
    const w = toWorld(wx, wy, s, 0);
    const sz = Math.max(0.025, carW * scale * (kind === 'rubber' ? 0.08 : kind === 'wheel' ? 0.16 : 0.14));
    mesh.scale.setScalar(sz);
    mesh.position.set(w.x, w.y + 0.16, w.z);
    mesh.castShadow = true;
    fxGroup.add(mesh);
    debris.push({
      mesh, groundY: w.y + sz * 0.25,
      vx: vx * scale, vy: 1.8 + Math.random() * 2.8, vz: vz * scale,
      rx: (Math.random() - 0.5) * 14, ry: (Math.random() - 0.5) * 14, rz: (Math.random() - 0.5) * 14,
      t: 0, moving: true, sweeps: 0, fade: 1,
    });
  }

  function onEvents(evs, R) {
    if (!G || !R) return;
    const u = G.hw, carW = R.W || R.L * 0.42;
    for (const e of evs) {
      if (e.type === 'lockup') {
        const c = e.c;
        const wq = c ? carWorldPose(c) : pose(G, e.s, e.d);
        const ang = Number.isFinite(c?.theta) ? wq.a : wq.a + (c?.yaw || 0);
        const lf = R.veh ? R.veh.lf : R.L * 0.30;
        const halfT = R.veh ? R.veh.trackW * 0.5 : carW * 0.42;
        const cosA = Math.cos(ang), sinA = Math.sin(ang);
        const mass = R.veh ? R.veh.mass : 800;
        const fzNom = mass * 9.81 * 0.25;
        const anyLock = !!(c?.wheelLock?.[0] || c?.wheelLock?.[1]);
        for (let i = 0; i < 2; i++) {
          if (c?.cornerDmg?.[i]?.detached) continue;
          if (anyLock && !c.wheelLock[i]) continue;
          if (c?.fz && (c.fz[i] || 0) < fzNom * 0.18) continue;
          const ly = i === 0 ? halfT : -halfT;
          const wx = wq.x + cosA * lf - sinA * ly;
          const wy = wq.y + sinA * lf + cosA * ly;
          const vWx = (c?.vx || 0) - (c?.omega || 0) * (wy - wq.y);
          const vWy = (c?.vy || 0) + (c?.omega || 0) * (wx - wq.x);
          const skidAng = Math.hypot(vWx, vWy) > 2 ? Math.atan2(vWy, vWx) : ang;
          addMark({ kind: 'skid', wx, wy, s: e.s, d: e.d, a: skidAng, w: Math.max(0.24, carW * 0.17), len: R.L * 0.45 });
          for (let k = 0; k < 2; k++) {
            emit(wx, wy, e.s, (Math.random() - 0.5) * u * 1.1, (Math.random() - 0.5) * u * 1.1, carW * (0.18 + Math.random() * 0.12), 0xf0f2f5, 0.72, 'smoke');
          }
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
      } else if (e.type === 'spill' || e.type === 'spillKick') {
        const isGrv = e.kind === 'gravel';
        const col = isGrv ? 0xc8b28e : 0x7d6245;
        const hexCol = isGrv ? '#b8a484' : '#6b533b';
        const wx = Number.isFinite(e.wx) ? e.wx : pose(G, e.s, e.d).x;
        const wy = Number.isFinite(e.wy) ? e.wy : pose(G, e.s, e.d).y;
        const nPuff = e.type === 'spill' ? 2 : 1;
        for (let i = 0; i < nPuff; i++) {
          emit(wx, wy, e.s, (Math.random() - 0.5) * carW * 0.42, (Math.random() - 0.5) * carW * 0.42, carW * 0.11, col, 0.36, 'smoke');
        }
        if (Math.random() < (e.type === 'spill' ? 0.65 : 0.35)) {
          const a = Math.random() * 6.28, sp = carW * (0.45 + Math.random() * 0.95);
          spawnDebris(wx, wy, e.s, Math.cos(a) * sp, Math.sin(a) * sp, 'rubber', hexCol, carW * 0.40);
        }
      } else if (e.type === 'kerbScrape') {
        const q = e.c ? carWorldPose(e.c) : pose(G, e.s, e.d);
        const dirA = Number.isFinite(e.c?.theta) ? e.c.theta : q.a;
        const nSp = Math.min(6, Math.max(4, Math.round(3 + (e.imp || 0.5) * 3)));
        for (let i = 0; i < nSp; i++) {
          const spread = (Math.random() - 0.5) * 0.55;
          const sp = Math.max(u * 2.2, (e.c?.v || 20) * 0.35) * (0.7 + Math.random() * 0.6);
          emit(q.x, q.y, e.s, -Math.cos(dirA + spread) * sp, -Math.sin(dirA + spread) * sp, carW * 0.065, 0xffe484, 0.20, 'spark');
        }
      } else if (e.type === 'rollImpact') {
        const q = e.c ? carWorldPose(e.c) : pose(G, e.s, e.d);
        const imp = Math.min(2.5, Math.max(0.5, e.imp || 1));
        if (imp > 0.7) spawnRing(q.x, q.y, e.s, R.L * 1.8, 0xff9e3d, 0.34);
        const nSp = Math.round(12 + imp * 6);
        for (let i = 0; i < nSp; i++) {
          const a = Math.random() * 6.28, sp = u * (3.0 + Math.random() * 5.5) * Math.min(1.5, imp);
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.08, 0xffe066, 0.30, 'spark');
        }
        for (let i = 0; i < 5; i++) {
          const a = Math.random() * 6.28, sp = u * (1.8 + Math.random() * 3.6);
          const dk = i % 2 === 0 ? 'carbon' : 'body';
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, dk === 'carbon' ? '#1a1d22' : (e.c?.c1 || '#d03030'), carW);
        }
      } else if (e.type === 'partBreak') {
        const q = e.c ? carWorldPose(e.c) : pose(G, e.s, e.d);
        const kind = e.part || e.kind || 'carbon';
        for (let i = 0; i < 8; i++) {
          const a = Math.random() * 6.28, sp = u * (2.6 + Math.random() * 4.5);
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.07, 0xffd24d, 0.25, 'spark');
        }
        const nDeb = kind === 'wheel' ? 1 : 3;
        for (let i = 0; i < nDeb; i++) {
          const a = Math.random() * 6.28, sp = u * (2.0 + Math.random() * 3.8);
          const dk = i === 0 ? kind : 'carbon';
          const col = dk === 'wheel' || dk === 'rubber' ? '#141414' : (dk === 'body' || dk === 'wing' || dk === 'endplate') ? (e.c?.c1 || '#1a1d22') : '#242830';
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, col, carW);
        }
      }
    }
  }

  function projectTo2D(wx, wy, wz) {
    projVec.set(wx, wy, wz).project(activeCamera);
    return {
      x: (projVec.x * 0.5 + 0.5) * W,
      y: (-projVec.y * 0.5 + 0.5) * H,
      vis: projVec.z >= -1 && projVec.z <= 1,
    };
  }

  function updateDynamicShadows(targetX, targetZ, halfW, halfH) {
    const sh = computeShadowFrustum(targetX, targetZ, halfW, halfH, sunDir, ELEVATION, shadowExtent, 2048);
    shadowExtent = sh.extent;
    sun.target.position.set(sh.snapX, sh.snapY, sh.snapZ);
    sun.position.set(sh.snapX + sunDir.x * 85, sh.snapY + sunDir.y * 85, sh.snapZ + sunDir.z * 85);
    sun.shadow.camera.left = -sh.extent;
    sun.shadow.camera.right = sh.extent;
    sun.shadow.camera.top = sh.extent;
    sun.shadow.camera.bottom = -sh.extent;
    sun.shadow.bias = sh.bias;
    sun.shadow.normalBias = sh.normalBias;
    sun.shadow.radius = sh.radius;
    sun.shadow.camera.updateProjectionMatrix();
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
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

  function updateCameraAndShadows(R, tgt, dt) {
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
      const trkA = pose(G, tgt.s, tgt.d).a;
      const trkX = Math.cos(trkA), trkY = Math.sin(trkA);
      let dirX = trkX, dirZ = trkY;
      const vMag = Math.hypot(tgt.vx || 0, tgt.vy || 0);
      if (vMag > 2.5 && !(tgt.spinT > 0)) {
        const vxU = tgt.vx / vMag, vyU = tgt.vy / vMag;
        const fwdAlign = vxU * trkX + vyU * trkY;
        const velW = Math.min(1, Math.max(0, (vMag - 2.5) / 5.0)) * Math.min(1, Math.max(0, fwdAlign));
        if (velW > 0) {
          const bx = trkX + (vxU - trkX) * velW;
          const bz = trkY + (vyU - trkY) * velW;
          const bLen = Math.hypot(bx, bz);
          if (bLen > 1e-4) { dirX = bx / bLen; dirZ = bz / bLen; }
        }
      }
      if (!lookDirInit) {
        lookDirX = dirX; lookDirZ = dirZ; lookDirInit = true;
      } else {
        const ldF = calm ? 1 : 1 - Math.exp(-6 * dt);
        lookDirX += (dirX - lookDirX) * ldF;
        lookDirZ += (dirZ - lookDirZ) * ldF;
        const ldLen = Math.hypot(lookDirX, lookDirZ);
        if (ldLen > 1e-4) { lookDirX /= ldLen; lookDirZ /= ldLen; }
        else { lookDirX = dirX; lookDirZ = dirZ; }
      }
      let wantX = w.x + lookDirX * aheadM * scale;
      let wantZ = w.z + lookDirZ * aheadM * scale;
      if (focusGroupIds.length > 1 && camMode !== 'ground') {
        const aspect = W / Math.max(1, H);
        const curZ = manualZoom ? targetZoom : cam.zoom;
        const visHalfH = baseHalfH / Math.max(1, curZ);
        const visHalfW = visHalfH * aspect;
        const maxDx = visHalfW * 1.25;
        const maxDz = visHalfH * (camMode === 'top' ? 1.25 : 1.25 / Math.sin(ELEVATION));
        // Zoom-aware framing: only average cars that can both fit cleanly within the viewport
        const kept = [w];
        let minX = w.x, maxX = w.x, minZ = w.z, maxZ = w.z;
        for (const id of focusGroupIds) {
          const gc = R.cars[id];
          if (!gc || gc === tgt || gc.out || gc.done) continue;
          const gwq = carWorldPose(gc);
          const gw = toWorld(gwq.x, gwq.y, gc.s, gc.d);
          const nMinX = Math.min(minX, gw.x), nMaxX = Math.max(maxX, gw.x);
          const nMinZ = Math.min(minZ, gw.z), nMaxZ = Math.max(maxZ, gw.z);
          if (manualZoom && ((nMaxX - nMinX) > maxDx || (nMaxZ - nMinZ) > maxDz)) continue;
          kept.push(gw);
          minX = nMinX; maxX = nMaxX; minZ = nMinZ; maxZ = nMaxZ;
        }
        if (kept.length > 1) {
          let sumX = 0, sumZ = 0;
          for (const p of kept) { sumX += p.x; sumZ += p.z; }
          const midX = sumX / kept.length, midZ = sumZ / kept.length;
          if (!manualZoom) {
            const margin = Math.max(16 * scale, (R.L || 4.8) * scale * 3.5);
            const spanX = (maxX - minX) + margin;
            const spanZ = ((maxZ - minZ) + margin) / (camMode === 'top' ? 1 : Math.sin(ELEVATION));
            const fitZoom = Math.min((2 * baseHalfH * aspect) / Math.max(1e-3, spanX), (2 * baseHalfH) / Math.max(1e-3, spanZ));
            const nextZ = clampZoom(Math.min(targetZoom, Math.max(1, fitZoom)));
            const fHalfH = baseHalfH / nextZ, fHalfW = fHalfH * aspect;
            // Only shift focal point to midpoint if every kept car stays inside the central viewport
            if ((maxX - minX) <= fHalfW * 1.45 && (maxZ - minZ) <= fHalfH * 1.45 / (camMode === 'top' ? 1 : Math.sin(ELEVATION))) {
              wantX = midX + lookDirX * aheadM * 0.45 * scale;
              wantZ = midZ + lookDirZ * aheadM * 0.45 * scale;
              targetZoom = nextZ;
            }
          } else {
            wantX = midX + lookDirX * aheadM * 0.45 * scale;
            wantZ = midZ + lookDirZ * aheadM * 0.45 * scale;
          }
        }
      }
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

    const carL = (R?.L || 4.8) * scale;
    const targetX = cam.panX + sx, targetZ = cam.panY + sz;
    if (camMode === 'ground' && G) {
      scene.fog = horizonFog;
      activeCamera = perspCamera;
      perspCamera.aspect = aspect;
      perspCamera.updateProjectionMatrix();
      const gTgt = tgt || (R && R.cars[0]);
      const gwq = gTgt ? carWorldPose(gTgt) : pose(G, 0, 0);
      const gw = toWorld(gwq.x, gwq.y, gTgt ? gTgt.s : 0, gTgt ? gTgt.d : 0);
      const dirX = lookDirInit ? lookDirX : Math.cos(gwq.a);
      const dirZ = lookDirInit ? lookDirZ : Math.sin(gwq.a);
      const sideX = -dirZ, sideZ = dirX;
      const distBack = Math.max(carL * 2.2, 8.5 * scale);
      const camH = Math.max(carL * 0.56, 2.0 * scale);
      perspCamera.position.set(
        gw.x - dirX * distBack + sideX * distBack * 0.16,
        gw.y + camH,
        gw.z - dirZ * distBack + sideZ * distBack * 0.16
      );
      perspCamera.lookAt(gw.x + dirX * distBack * 2.4, gw.y + camH * 0.42, gw.z + dirZ * distBack * 2.4);
      updateDynamicShadows(gw.x + dirX * 20, gw.z + dirZ * 20, 36, 36);
    } else {
      scene.fog = null;
      activeCamera = camera;
      camera.left = -halfW; camera.right = halfW;
      camera.top = halfH; camera.bottom = -halfH;
      camera.updateProjectionMatrix();
      if (camMode === 'top') {
        camera.up.set(0, 0, -1);
        camera.position.set(targetX, CAM_DIST, targetZ);
      } else {
        camera.up.set(0, 1, 0);
        camera.position.set(targetX + camOffset.x, camOffset.y, targetZ + camOffset.z);
      }
      camera.lookAt(targetX, 0, targetZ);
      updateDynamicShadows(targetX, targetZ, halfW, halfH);
    }
    skyMesh.position.copy(activeCamera.position);
    if (G && scale > 0) {
      activeCamera.updateMatrixWorld();
      activeCamera.getWorldDirection(_camFwd);
      _camUp.copy(activeCamera.up).applyQuaternion(activeCamera.quaternion).normalize();
      _camRight.crossVectors(_camFwd, _camUp).normalize();
      const invS = 1 / scale;
      const gTgt = tgt || (R && R.cars[0]);
      const tWorldX = camMode === 'ground' && gTgt ? (carWorldPose(gTgt).x) : (cx0 + targetX * invS);
      const tWorldY = camMode === 'ground' && gTgt ? (carWorldPose(gTgt).y) : (cy0 + targetZ * invS);
      listenerPose = {
        camX: cx0 + activeCamera.position.x * invS,
        camY: cy0 + activeCamera.position.z * invS,
        camZ: activeCamera.position.y * invS,
        targetX: tWorldX,
        targetY: tWorldY,
        targetZ: 0,
        fx: _camFwd.x, fy: _camFwd.z, fz: _camFwd.y,
        rx: _camRight.x, ry: _camRight.z, rz: _camRight.y,
        ux: _camUp.x, uy: _camUp.z, uz: _camUp.y,
        mode: camMode,
        zoom: cam.zoom,
        focusCarId: gTgt ? gTgt.id : 0,
      };
    }

    // Projected screen length of a car to decide overview dot assist
    const carScreenPx = carL * (H / (halfH * 2));
    const useDotAssist = camMode !== 'ground' && carScreenPx < 5.5;
    return { targetX, targetZ, halfW, halfH, carL, useDotAssist };
  }

  function syncVehicles(R, kind, carL, useDotAssist, dt) {
    if (!R || !G) return;
    if (carKind !== kind) { clearCars(); carKind = kind; }
    const u = G.hw, carW = R.W || R.L * 0.42;
    const chance = rate => Math.random() < (1 - Math.exp(-rate * dt));

      for (const c of R.cars) {
        let entry = carMeshes.get(c.id);
        if (!entry) {
          const built = buildCarMesh(kind, carL, c.c1, c.c2, { num: c.num });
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
            num: c.num,
            brakeLights: built.brakeLights,
            boostMesh: built.boostMesh,
            frontWheels: built.frontWheels || [],
            wheels: built.wheels || [],
            updateRig: built.updateRig || null,
            setNumber: built.setNumber || null,
            camAnchors: built.camAnchors || null,
          };
          carMeshes.set(c.id, entry);
        }
        if (entry.c1 !== c.c1 && entry.mat1) { entry.mat1.color.set(c.c1); entry.c1 = c.c1; }
        if (entry.c2 !== c.c2 && entry.mat2) { entry.mat2.color.set(c.c2); entry.c2 = c.c2; }
        if (entry.num !== c.num && entry.setNumber) { entry.setNumber(c.num); entry.num = c.num; }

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
        let wheelLift = 0;
        if (c.wheelGroundZ) {
          let sumGz = 0, maxGz = 0;
          for (let wi = 0; wi < 4; wi++) {
            const gz = Math.max(0, c.wheelGroundZ[wi] || 0);
            sumGz += gz;
            if (gz > maxGz) maxGz = gz;
          }
          wheelLift = Math.max(sumGz * 0.25, maxGz * 0.45);
        }
        // Keep tires riding on top of asphalt, kerbs, and gravel instead of sinking into the surface
        const zOff = Math.max(wheelLift, cz + wheelLift * 0.35) * scale;

        entry.mesh.position.set(w.x, w.y + 0.008 + zOff, w.z);
        entry.mesh.rotation.set(bankRoll - (c.roll || 0), -ang, bridgePitch + (c.pitch || 0));
        entry.mesh.visible = !useDotAssist;

        if (entry.shadow) {
          entry.shadow.visible = !useDotAssist;
          const airFade = cz > 0.02 ? Math.max(0.35, 1 - cz * 0.18) : 1;
          const shScale = entry.shadowBaseScale * (cz > 0.02 ? Math.max(0.65, 1 - cz * 0.1) : 1);
          entry.shadow.position.set(w.x + SUN.dx * zOff * 0.65, w.y + 0.004, w.z + SUN.dy * zOff * 0.65);
          entry.shadow.renderOrder = 17;
          entry.shadow.rotation.set(bankRoll, -ang, bridgePitch);
          entry.shadow.scale.setScalar(shScale);
          entry.shadow.material.opacity = airFade;
        }

        // Live rig animation (steering, wheel spin, suspension, DRS/AA flap, wing damage)
        if (entry.updateRig) {
          const sNorm = ((c.s % G.L) + G.L) % G.L;
          const sIdx = Math.floor(sNorm / G.ds) % G.N;
          const drsOpen = c.boost === 'DRS' || (
            kind === 'gp' && !!R.feat?.aa && R.sc <= 0 && c.pitT <= 0 && !c.out && !c.braking &&
            G.cn[sIdx] < 0.08 && (c.v || 0) > 45
          );
          entry.updateRig({
            steer: c.in?.str || 0,
            v: c.v || 0,
            comp: c.comp,
            wheelLock: c.wheelLock,
            wheelSpin: c.wheelSpin,
            cornerDmg: c.cornerDmg,
            drsOpen,
            frontAeroLoss: c.frontAeroLoss || 0,
            rearAeroLoss: c.rearAeroLoss || 0,
            damage: c.damage || 0,
            braking: !!(c.braking && c.pitT <= 0 && !c.out),
          }, dt, scale, R.L || 4.8);
        } else {
          const steerRad = -(c.in?.str || 0) * 0.42;
          for (const fw of entry.frontWheels) fw.rotation.y = steerRad;
        }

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
        if (!entry.wheelSlipT) entry.wheelSlipT = [0, 0, 0, 0];
        if (c.pitT <= 0 && !c.out && c.v > 4) {
          const cosA = Math.cos(ang), sinA = Math.sin(ang);
          const lf = R.veh ? R.veh.lf : R.L * 0.30;
          const lr = R.veh ? R.veh.lr : R.L * 0.30;
          const halfT = R.veh ? R.veh.trackW * 0.5 : carW * 0.42;
          const lx = [lf, lf, -lr, -lr], ly = [halfT, -halfT, halfT, -halfT];
          const mass = R.veh ? R.veh.mass : 800;
          const fzNom = mass * 9.81 * 0.25;
          const markW = Math.max(0.24, carW * 0.17);
          const markLen = Math.max(0.45, Math.min(2.2, c.v * dt * 1.5));
          for (let i = 0; i < 4; i++) {
            if (c.cornerDmg?.[i]?.detached) {
              entry.wheelSlipT[i] = Math.max(0, entry.wheelSlipT[i] - dt * 4.0);
              continue;
            }
            const fz = c.fz ? (c.fz[i] || 0) : fzNom;
            const fx = evalWheelFx(fz, mass, !!(c.wheelLock && c.wheelLock[i]), !!(c.wheelSpin && c.wheelSpin[i]), (c.slipPower && c.slipPower[i]) || 0, entry.wheelSlipT[i], dt);
            entry.wheelSlipT[i] = fx.slipT;
            if (!fx.mark && fx.smokeRate <= 0) continue;
            const wx = wq.x + cosA * lx[i] - sinA * ly[i];
            const wy = wq.y + sinA * lx[i] + cosA * ly[i];
            const vWx = (c.vx || 0) - (c.omega || 0) * (wy - wq.y);
            const vWy = (c.vy || 0) + (c.omega || 0) * (wx - wq.x);
            const skidAng = Math.hypot(vWx, vWy) > 2 ? Math.atan2(vWy, vWx) : ang;
            if (fx.mark) {
              addMark({ kind: 'skid', wx, wy, s: c.s, d: c.d, a: skidAng, w: markW, len: markLen });
            }
            if (fx.smokeRate > 0 && chance(fx.smokeRate)) {
              const spread = fx.color === 0xf2f4f7 ? 0.7 : 0.6;
              emit(wx, wy, c.s, (Math.random() - 0.5) * u * spread, (Math.random() - 0.5) * u * spread, carW * fx.smokeScale, fx.color, fx.smokeAlpha, 'smoke');
            }
            const ws = c.wheelSurf?.[i];
            if (ws === 'gravel' && Math.random() < 0.40) {
              emit(wx, wy, c.s, (Math.random() - 0.5) * carW * 0.45, (Math.random() - 0.5) * carW * 0.45, carW * 0.12, 0xc8b28e, 0.42, 'smoke');
              if (Math.random() < 0.22) spawnDebris(wx, wy, c.s, (Math.random() - 0.5) * carW * 0.85, (Math.random() - 0.5) * carW * 0.85, 'rubber', '#b8a484', carW * 0.36);
            } else if ((ws === 'grass' || ws === 'dirt') && Math.random() < 0.30) {
              emit(wx, wy, c.s, (Math.random() - 0.5) * carW * 0.38, (Math.random() - 0.5) * carW * 0.38, carW * 0.10, 0x7d6847, 0.38, 'smoke');
            } else if (ws === 'asphalt' && (c.tireDirt?.[i] || 0) > 0.35 && c.v > 6 && Math.random() < 0.20) {
              emit(wx, wy, c.s, (Math.random() - 0.5) * carW * 0.28, (Math.random() - 0.5) * carW * 0.28, carW * 0.08, 0x9b8669, 0.30, 'smoke');
            }
          }
        } else {
          for (let i = 0; i < 4; i++) entry.wheelSlipT[i] = Math.max(0, entry.wheelSlipT[i] - dt * 4.0);
        }
        if (entry.wheels && c.cornerDmg) {
          const cosA = Math.cos(ang), sinA = Math.sin(ang);
          for (let wi = 0; wi < entry.wheels.length; wi++) {
            const det = !!c.cornerDmg[wi]?.detached;
            if (!entry.updateRig || c.cornerDmg[wi]?.tethered === false) {
              entry.wheels[wi].visible = !det;
            }
            if (det && c.v > 3 && chance(45)) {
              const lx = wi < 2 ? R.L * 0.3 : -R.L * 0.3;
              const ly = (wi % 2 === 0 ? 1 : -1) * carW * 0.36;
              const sx = wq.x + cosA * lx - sinA * ly;
              const sy = wq.y + sinA * lx + cosA * ly;
              emit(sx, sy, c.s, (Math.random() - 0.5) * u * 1.8, (Math.random() - 0.5) * u * 1.8, carW * 0.08, 0xffe066, 0.24, 'spark');
            }
          }
        }
        if (c.fire > 0) {
          if (chance(38)) emit(wq.x, wq.y, c.s, (Math.random() - 0.5) * u * 0.8, (Math.random() - 0.5) * u * 0.8, carW * (0.25 + c.fire * 0.35), 0x262930, 0.72, 'smoke');
          if (c.fire > 0.25 && chance(45)) emit(wq.x, wq.y, c.s, (Math.random() - 0.5) * u * 0.7, (Math.random() - 0.5) * u * 0.7, carW * (0.22 + c.fire * 0.3), Math.random() < 0.5 ? 0xff6a1a : 0xffd23f, 0.28, 'fire');
        }
      }

      // Safety car (remains visible while physically driving back into pit lane)
      if ((R.sc > 0 && (R.scCar || R.scLead)) || R.scCar) {
        if (!scMesh) {
          const scLen = carL * (kind === 'kart' ? 0.90 : 1.02);
          const sb = buildSafetyCarMesh(scLen);
          scMesh = sb.group || sb;
          scBeacon = sb.beacon || null;
          scFrontWheels = sb.frontWheels || [];
          scBrakeLights = sb.brakeLights || null;
          scUpdateRig = sb.updateRig || null;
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
        scMesh.position.set(sw.x, sw.y + 0.007 + scZ, sw.z);
        scMesh.rotation.set(scRoll, -sq.a, scPitch);
        scMesh.visible = !useDotAssist;
        if (scShadow) {
          scShadow.visible = !useDotAssist;
          scShadow.position.set(sw.x + SUN.dx * scZ * 0.65, sw.y + 0.004, sw.z + SUN.dy * scZ * 0.65);
          scShadow.renderOrder = 17;
          scShadow.rotation.set(G.pitSide * bankAt(sq.s), -sq.a, Math.atan2(eA - eB, Math.max(0.05, R.L * scale)));
        }
        if (scUpdateRig) {
          scUpdateRig({ steer: sc ? (sc.in?.str || 0) : 0, v: sc ? (sc.v || 0) : 0 }, dt, scale, (R.L || 4.8) * 1.05);
        } else {
          const scSteer = sc ? -(sc.in?.str || 0) * 0.42 : 0;
          for (const fw of scFrontWheels) fw.rotation.y = scSteer;
        }
        if (scBrakeLights) scBrakeLights.visible = !!(sc && sc.braking);
        if (scBeacon && scBeacon.material) scBeacon.material.emissiveIntensity = (R.sc > 0 && !sc?.pitting && (Math.floor(fxT * 8) % 2)) ? 3.5 : 0.25;
      } else {
        if (scMesh) scMesh.visible = false;
        if (scShadow) scShadow.visible = false;
      }

      // Recovery trucks (physically driven, with animated hookup workers & tow cable)
      const trucks = R.trucks || [];
      while (truckMeshes.length < trucks.length) {
        const tb = buildTruckMesh(carL);
        const tm = tb.group || tb;
        scene.add(tm);
        truckMeshes.push({ mesh: tm, beacon: tb.beacon || null, updateTruck: tb.updateTruck || null });
      }
      for (let i = 0; i < truckMeshes.length; i++) {
        const tm = truckMeshes[i];
        if (i < trucks.length) {
          const tr = trucks[i];
          const tq = (Number.isFinite(tr.x) && Number.isFinite(tr.y))
            ? { x: tr.x, y: tr.y, a: tr.theta ?? pose(G, tr.s, tr.d).a }
            : pose(G, tr.s, tr.d);
          const tw = toWorld(tq.x, tq.y, tr.s, tr.d);
          if (tr.state === 'work' && (tr.crewProg || 0) < 0.5 && Math.random() < 0.35) emit(tq.x, tq.y, tr.s, (Math.random() - 0.5) * carW * 0.6, (Math.random() - 0.5) * carW * 0.6, carW * 0.16, 0xf5faff, 0.32, 'smoke');
          tm.mesh.position.set(tw.x, tw.y + 0.008, tw.z);
          tm.mesh.rotation.y = -tq.a;
          tm.mesh.visible = true;
          if (tm.updateTruck) tm.updateTruck(tr, fxT);
          if (tm.beacon && tm.beacon.material) tm.beacon.material.emissiveIntensity = (Math.floor(fxT * 10) % 2) ? 3.5 : 0.4;
        } else {
          tm.mesh.visible = false;
        }
      }
  }

  function updateSpillsAndFx(R, dt) {
    if (!R || !G) return;
    const carW = R.W || R.L * 0.42;
      // Sync dynamic dirt/gravel spill patches on track and carve clean lines where vehicles drive through
      const spills = R.spills || [];
      const activeSpillIds = new Set();
      for (let i = 0; i < spills.length; i++) {
        const sp = spills[i];
        activeSpillIds.add(sp.id);
        let rec = spillMeshes.get(sp.id);
        if (!rec) {
          const { canvas, ctx, tex } = createSpillCanvas(sp.kind === 'gravel', sp.ang, sp.seed);
          const mat = new THREE.MeshBasicMaterial({
            map: tex,
            transparent: true,
            opacity: 0.5,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -0.5,
            polygonOffsetUnits: -1,
          });
          const mesh = new THREE.Mesh(spillGeo, mat);
          const w = toWorld(sp.wx, sp.wy, sp.s, sp.d);
          mesh.position.set(w.x, w.y + 0.0055, w.z);
          mesh.rotation.y = 0;
          mesh.scale.setScalar(Math.max(0.15, sp.r * scale));
          mesh.renderOrder = 16;
          fxGroup.add(mesh);
          rec = { mesh, canvas, ctx, tex, depositVer: sp.depositVer || 1, dirty: false };
          spillMeshes.set(sp.id, rec);
        } else if ((sp.depositVer || 1) > rec.depositVer) {
          stampSpillTexture(rec.ctx, sp.kind === 'gravel', sp.ang, (sp.seed || 0) + sp.depositVer * 17, 0.55);
          rec.depositVer = sp.depositVer;
          rec.tex.needsUpdate = true;
        }
        rec.mesh.material.opacity = Math.min(0.88, 0.18 + (sp.peak ?? sp.amount) * 0.72);
        rec.mesh.scale.setScalar(Math.max(0.15, sp.r * scale));
      }
      for (const [id, rec] of spillMeshes.entries()) {
        if (!activeSpillIds.has(id)) {
          fxGroup.remove(rec.mesh);
          rec.mesh.material.dispose();
          rec.tex.dispose();
          spillMeshes.delete(id);
        }
      }

      // Collect moving vehicles to carve clean tracks through spills and sweep settled 3D debris
      const sweepCars = [];
      const lfSw = R.veh ? R.veh.lf : R.L * 0.30;
      const lrSw = R.veh ? R.veh.lr : R.L * 0.30;
      const halfTSw = R.veh ? R.veh.trackW * 0.5 : carW * 0.42;
      for (const c of R.cars) {
        const entry = carMeshes.get(c.id);
        if (!entry) continue;
        const wq = carWorldPose(c);
        const ang = Number.isFinite(c.theta) ? wq.a : wq.a + (c.yaw || 0);
        const cosA = Math.cos(ang), sinA = Math.sin(ang);
        const curWheels = [
          { x: wq.x + cosA * lfSw - sinA * halfTSw, y: wq.y + sinA * lfSw + cosA * halfTSw },
          { x: wq.x + cosA * lfSw + sinA * halfTSw, y: wq.y + sinA * lfSw - cosA * halfTSw },
          { x: wq.x - cosA * lrSw - sinA * halfTSw, y: wq.y - sinA * lrSw + cosA * halfTSw },
          { x: wq.x - cosA * lrSw + sinA * halfTSw, y: wq.y - sinA * lrSw - cosA * halfTSw },
        ];
        if (c.v > 2 && (c.z || 0) < 0.35 && entry.prevPose && entry.prevWheels) {
          const segDist = Math.hypot(wq.x - entry.prevPose.x, wq.y - entry.prevPose.y);
          if (segDist > 0.04 && segDist < 16) {
            const cw = toWorld(wq.x, wq.y, c.s, c.d);
            sweepCars.push({ c, x: wq.x, y: wq.y, px: entry.prevPose.x, py: entry.prevPose.y, wx: cw.x, wz: cw.z, cosA, sinA, v: c.v, segDist, wheels: curWheels, prevWheels: entry.prevWheels });
          }
        }
        entry.prevPose = { x: wq.x, y: wq.y };
        entry.prevWheels = curWheels;
      }

      if (spills.length && sweepCars.length) {
        for (let si = 0; si < spills.length; si++) {
          const sp = spills[si];
          const rec = spillMeshes.get(sp.id);
          if (!rec) continue;
          const ctx = rec.ctx;
          const invR = 0.5 / Math.max(0.25, sp.r);
          const tirePx = Math.max(3, (carW * 0.26 / (sp.r * 2)) * SPILL_TEX_SIZE);
          const wakePx = Math.max(5, (carW * 0.85 / (sp.r * 2)) * SPILL_TEX_SIZE);
          for (let ci = 0; ci < sweepCars.length; ci++) {
            const sw = sweepCars[ci];
            if (Math.hypot(sw.x - sp.wx, sw.y - sp.wy) > sp.r + R.L * 0.85) continue;
            const stepScale = Math.min(1, sw.segDist / 0.35);
            const tireAlpha = Math.min(0.34, (0.14 + sw.v * 0.004) * stepScale);
            const wakeAlpha = Math.min(0.14, (0.04 + sw.v * 0.0018) * stepScale);
            ctx.save();
            ctx.globalCompositeOperation = 'destination-out';
            ctx.lineCap = 'round';
            // Carve subtle underbody aero wake along vehicle centerline
            ctx.lineWidth = wakePx;
            ctx.strokeStyle = `rgba(0,0,0,${wakeAlpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(((sw.px - sp.wx) * invR + 0.5) * SPILL_TEX_SIZE, ((sw.py - sp.wy) * invR + 0.5) * SPILL_TEX_SIZE);
            ctx.lineTo(((sw.x - sp.wx) * invR + 0.5) * SPILL_TEX_SIZE, ((sw.y - sp.wy) * invR + 0.5) * SPILL_TEX_SIZE);
            ctx.stroke();
            // Carve crisp tire tracks for each attached wheel
            ctx.lineWidth = tirePx;
            ctx.strokeStyle = `rgba(0,0,0,${tireAlpha.toFixed(3)})`;
            for (let wi = 0; wi < 4; wi++) {
              if (sw.c.cornerDmg?.[wi]?.detached) continue;
              const p0 = sw.prevWheels[wi], p1 = sw.wheels[wi];
              ctx.beginPath();
              ctx.moveTo(((p0.x - sp.wx) * invR + 0.5) * SPILL_TEX_SIZE, ((p0.y - sp.wy) * invR + 0.5) * SPILL_TEX_SIZE);
              ctx.lineTo(((p1.x - sp.wx) * invR + 0.5) * SPILL_TEX_SIZE, ((p1.y - sp.wy) * invR + 0.5) * SPILL_TEX_SIZE);
              ctx.stroke();
            }
            ctx.restore();
            rec.dirty = true;
          }
          if (rec.dirty) {
            rec.tex.needsUpdate = true;
            rec.dirty = false;
          }
        }
      }

      // Update 3D FX particles, debris, and shockwave rings
      const halfDebLenBase = R.L * 0.58 * scale;
      const halfDebWid = carW * 0.72 * scale;
      for (let i = debris.length - 1; i >= 0; i--) {
        const d = debris[i];
        if (d.moving || d.t < 0.85) {
          d.vy -= 12 * dt;
          d.mesh.position.x += d.vx * dt;
          d.mesh.position.y = Math.max(d.groundY, d.mesh.position.y + d.vy * dt);
          d.mesh.position.z += d.vz * dt;
          if (d.mesh.position.y <= d.groundY) {
            d.vy *= -0.28; d.vx *= 0.68; d.vz *= 0.68;
            if (Math.hypot(d.vx, d.vz) < 0.08 * scale && Math.abs(d.vy) < 0.25) {
              d.moving = false; d.vx = d.vy = d.vz = 0;
            }
          }
          d.mesh.rotation.x += d.rx * dt;
          d.mesh.rotation.y += d.ry * dt;
          d.mesh.rotation.z += d.rz * dt;
        }
        if (d.sweeps >= 4) {
          d.fade -= dt * 1.4;
          if (d.fade <= 0) {
            fxGroup.remove(d.mesh);
            d.mesh.material.dispose();
            debris.splice(i, 1);
            continue;
          }
          d.mesh.material.opacity = d.fade;
        } else if (!d.moving && d.t >= 0.35 && sweepCars.length) {
          const px = d.mesh.position.x, pz = d.mesh.position.z;
          for (let ci = 0; ci < sweepCars.length; ci++) {
            const sw = sweepCars[ci];
            if (sw.v < 3) continue;
            const dx = px - sw.wx, dz = pz - sw.wz;
            const along = dx * sw.cosA + dz * sw.sinA;
            const across = -dx * sw.sinA + dz * sw.cosA;
            const halfLen = halfDebLenBase + Math.min(4, sw.segDist * 0.5) * scale;
            if (Math.abs(along) < halfLen && Math.abs(across) < halfDebWid) {
              const side = across >= 0 ? 1 : -1;
              const latSpd = (2.6 + sw.v * 0.14 + Math.random() * 1.4) * scale;
              const fwdSpd = (sw.v * 0.14 + Math.random() * 0.8) * scale;
              d.vx = -sw.sinA * side * latSpd + sw.cosA * fwdSpd;
              d.vz = sw.cosA * side * latSpd + sw.sinA * fwdSpd;
              d.vy = 1.0 + Math.random() * 1.6;
              d.rx = (Math.random() - 0.5) * 18;
              d.ry = (Math.random() - 0.5) * 18;
              d.rz = (Math.random() - 0.5) * 18;
              d.moving = true;
              d.t = 0.2;
              d.sweeps = (d.sweeps || 0) + 1;
              break;
            }
          }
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
        if (p.t >= p.life) {
          fxGroup.remove(p.mesh);
          p.mesh.material.dispose();
          if (p.glow) p.glow.material.dispose();
          parts.splice(i, 1);
          continue;
        }
        if (p.kind === 'spark') p.vy -= 10 * dt;
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        if (p.kind === 'spark' && p.mesh.position.y < p.groundY) {
          p.mesh.position.y = p.groundY;
          p.vy *= -0.35;
        }
        const fade = 1 - p.t / p.life;
        p.mesh.material.opacity = fade * (p.kind === 'spark' ? 0.98 : p.kind === 'fire' ? 0.85 : 0.44);
        if (p.glow) p.glow.material.opacity = fade * 0.78;
        if (p.kind === 'smoke') p.mesh.scale.setScalar(p.s * (1 + p.t * 1.45));
      }
  }

  function drawHudOverlay(R, tgt, floaters, targetX, targetZ, halfW, halfH, carL, useDotAssist) {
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
    if (R && trackObj) {
      const key = R.cars.map(c => c.c1 + c.c2).join('|');
      if (key !== pitTeamKey && trackObj.setPitTeams) {
        trackObj.setPitTeams(R.cars);
        pitTeamKey = key;
      }
      if (trackObj.updatePitCrew) trackObj.updatePitCrew(R.cars, fxT);
    }

    const tgt = R && R.cars[0] ? (R.cars[cam.targetId] || R.cars[0]) : null;
    const { targetX, targetZ, halfW, halfH, carL, useDotAssist } = updateCameraAndShadows(R, tgt, dt);
    syncVehicles(R, kind, carL, useDotAssist, dt);
    updateSpillsAndFx(R, dt);

    if (trackObj && trackObj.setOccluderView) {
      const focusCar = cam.follow ? (tgt || (R && R.cars[0])) : null;
      let fx = targetX, fy = 0, fz = targetZ;
      if (focusCar && G) {
        const wq = carWorldPose(focusCar);
        const fw = toWorld(wq.x, wq.y, focusCar.s, focusCar.d);
        fx = fw.x; fy = fw.y; fz = fw.z;
      }
      const focusR = camMode === 'iso' && (cam.follow || cam.zoom > 1.35)
        ? Math.min(Math.max(16 * scale, halfH * 0.36), 42 * scale)
        : 0;
      trackObj.setOccluderView(camMode, camOffset, fx, fy, fz, focusR);
    }
    renderer.render(scene, activeCamera);
    drawHudOverlay(R, tgt, floaters, targetX, targetZ, halfW, halfH, carL, useDotAssist);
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
    setFocusGroup,
    zoomBy,
    resetCam,
    setCamMode: mode => {
      const next = mode === 'ground' ? 'ground' : (mode === 'top' || mode === '2d') ? 'top' : 'iso';
      if (next === camMode) return;
      camMode = next;
      layout();
    },
    getCam: () => ({ ...cam, mode: camMode, maxZoom: maxZoom() }),
    getListener: () => listenerPose,
    setAcousticOverlay: on => { showAcousticOverlay = !!on; },
    setAudioDebug: dbg => { audioDbg = dbg; },
    at: (s, d) => P(s, d || 0),
  };
}
