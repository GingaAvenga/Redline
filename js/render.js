// Drawing: 3D sunlit isometric diorama with procedural sky IBL, dynamic soft shadows,
// OSM scenery, broadcast follow camera, vehicle sync, and 2D HUD / FX orchestration.
import * as THREE from 'three';
import { tracksideShot, holdingPost } from './trackside.js';
import { geo, pose } from './geometry.js';
import { SUN, themeFor } from './render-env.js';
import { createHeadlights } from './shaders3d.js';
import { createVehicleLights, buildCarMesh, buildSafetyCarMesh, buildTruckMesh, buildMarshalPostMesh, buildMarshalMesh, computeRigidTumbleBlend } from './cars3d.js';
import { buildTrackScene } from './models3d.js';
import {
  computeShadowFrustum,
  evalWheelFx,
  ISO_DEFAULT_YAW,
  ISO_DEFAULT_PITCH,
  ISO_MIN_PITCH,
  ISO_MAX_PITCH,
  clampIsoPitch,
  shortestAngleDelta,
  computeIsoCamOffset,
  screenToGroundIso,
  expAlpha,
  dampSpring,
  shouldCutCamera,
} from './track3d-math.js';
import { createFxSystem } from './render-fx.js';
import { createHudOverlay } from './render-hud.js';
import { resetSurfaceDeform } from './sim-control.js';

const WORLD_SPAN = 160;
const AZIMUTH = ISO_DEFAULT_YAW;
const ELEVATION = ISO_DEFAULT_PITCH;
const CAM_DIST = 175;
const GLOW_HEX = { DRS: 0x35c27a, OT: 0x8b7bff, P2P: 0xff4f4f, HYB: 0xf5c518, DRAFT: 0xffffff };
// Linear-space tints for contact-patch ribbon vertex colours: charcoal rubber and carried-on mud / grass / gravel
const _s2l = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const _lin = hex => [_s2l(((hex >> 16) & 255) / 255), _s2l(((hex >> 8) & 255) / 255), _s2l((hex & 255) / 255)];
const RUBBER_RGB = _lin(0x111317);
const TIRE_MUD_RGB = { dark_mud: _lin(0x3c2918), grass_clippings: _lin(0x4b5724), gravel: _lin(0x9e8c6e), dirt: _lin(0x5c4329) };


function disposeObject(obj) {
  if (!obj) return;
  const seenGeo = new Set(), seenMat = new Set(), seenTex = new Set();
  obj.traverse(child => {
    if (child.userData && child.userData.shared) return;
    if (child.isInstancedMesh) child.dispose?.();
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
          col = mix(col, mix(uSunCol, uMidSky, 0.24), cloud * 0.38);
        }

        float sunAmt = max(dot(d, uSunDir), 0.0);
        col += uSunCol * pow(sunAmt, 12.0) * 0.42;
        col += uSunCol * pow(sunAmt, 220.0) * 2.4;
        col += uSunCol * smoothstep(0.9997, 0.9999, sunAmt) * 6.0;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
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
  const dayDir = new THREE.Vector3(SUN.dx, 0.82, SUN.dy).normalize();
  const sunDir = dayDir.clone();
  const defaultSkyPal = SKY_PALETTES.lush;
  scene.background = new THREE.Color(defaultSkyPal.horizon);
  const horizonFog = new THREE.Fog(defaultSkyPal.horizon, 260, 1150);
  scene.fog = null;

  const envCache = new Map();
  const getEnvRT = key => {
    let rt = envCache.get(key);
    if (!rt) {
      rt = createSkyEnvMap(renderer, dayDir, SKY_PALETTES[key] || defaultSkyPal);
      envCache.set(key, rt);
    }
    return rt;
  };
  scene.environment = getEnvRT('lush').texture;
  scene.environmentIntensity = 0.42;

  const skyMat = createSkyMaterial(sunDir, defaultSkyPal);
  const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1400, 32, 20), skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -1000;
  scene.add(skyMesh);

  // Golden-hour 3-point daylight rig aligned with SUN = { dx: 0.65, dy: 0.76 }
  const hemi = new THREE.HemisphereLight(0x9acfff, 0x34482c, 0.36);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffedd0, 3.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 20;
  sun.shadow.camera.far = 220;
  sun.shadow.bias = -0.00018;
  sun.shadow.normalBias = 0.008;
  sun.shadow.radius = 1.5;
  scene.add(sun);
  scene.add(sun.target);

  const rim = new THREE.DirectionalLight(0xaad0ff, 0.24);
  rim.position.set(-70, 38, -60);
  scene.add(rim);

  const beams = createHeadlights();
  const spot = new THREE.SpotLight(0xe6f4ff, 0, 1, 0.31, 0.68, 2);
  scene.add(spot, spot.target);
  let night = 0;
  const skyKeys = [
    [0x265792, 0xf09c65, 0xffb260, 0x865835, 0xffa343, 0xffac61, 0x9dafea],
    [0x171439, 0x614387, 0xda6473, 0x362642, 0xef5230, 0xff7648, 0x9c91ed],
    [0x03061a, 0x101d42, 0x273757, 0x10172a, 0x000000, 0xadcfff, 0x809cdf],
  ].map(row => row.map(c => new THREE.Color(c)));
  const colors = ['uZenith', 'uMidSky', 'uHorizon', 'uGround', 'uSunCol'].map(k => skyMat.uniforms[k].value);
  colors.push(sun.color, hemi.color);
  let dayColors = colors.map(c => c.clone()), daySun = 3.5;
  function updateLighting(R) {
    let leader = 0;
    if (R?.laps) for (const c of R.cars) leader = Math.max(leader, (c.p || 0) / R.laps);
    const phase = Math.min(3, Math.max(0, (leader - 0.09) * 3.75));
    const stage = Math.min(2, Math.floor(phase));
    const f = phase - stage, t = f * f * (3 - 2 * f);
    const a = stage ? skyKeys[stage - 1] : dayColors;
    for (let i = 0; i < colors.length; i++) colors[i].set(a[i]).lerp(skyKeys[stage][i], t);
    night = stage === 0 ? 0 : stage === 1 ? 0.68 * t : 0.68 + 0.32 * t;
    const az = Math.atan2(SUN.dy, SUN.dx) + phase * 0.49;
    const elevation = stage === 0 ? 0.82 - t * 0.52 : stage === 1 ? 0.30 - t * 0.22 : 0.08 + t * 0.65;
    sunDir.set(Math.cos(az), elevation, Math.sin(az)).normalize();
    skyMat.uniforms.uSunDir.value.set(Math.cos(az), stage === 2 ? 0.08 - t * 0.48 : elevation, Math.sin(az)).normalize();
    sun.intensity = stage === 0 ? daySun + (2.85 - daySun) * t : stage === 1 ? 2.85 - 2.1 * t : 0.75 - 0.35 * t;
    hemi.intensity = 0.36 + night * 0.30;
    rim.intensity = 0.24 + night * 0.66;
    scene.environmentIntensity = 0.42 - night * 0.34;
    renderer.toneMappingExposure = 1.04 + night * 0.12;
    scene.background.set(colors[2]);
    horizonFog.color.set(colors[2]);
    horizonFog.near = scale * (220 - night * 168);
    horizonFog.far = scale * (1700 - night * 1050);
    trackObj?.setFloodlights(night);
    beams.reset(scale, night);
    spot.intensity = 0;
  }

  const camera = new THREE.OrthographicCamera(-80, 80, 50, -50, -350, 1000);
  const perspCamera = new THREE.PerspectiveCamera(42, 1, 0.02, 2200);
  const postAim = new THREE.Vector3();
  let shotSpread = 0;
  let camMode = 'iso', post = null, lensZoom = 1;
  try {
    const qCam = new URLSearchParams(location.search).get('cam');
    if (qCam === 'trackside' || qCam === 'onboard') camMode = qCam;
    else if (qCam === 'ground' || qCam === 'orbit') camMode = 'ground';
    else if (qCam === 'top' || qCam === '2d') camMode = 'top';
  } catch { }
  const ORBIT_DEF_PITCH = 0.26, ORBIT_MIN_PITCH = 0.06, ORBIT_MAX_PITCH = 1.35;
  const ORBIT_DEF_DIST = 2.5, ORBIT_MIN_DIST = 0.92, ORBIT_MAX_DIST = 7.5;
  let orbitYaw = 0, targetOrbitYaw = 0;
  let orbitPitch = ORBIT_DEF_PITCH, targetOrbitPitch = ORBIT_DEF_PITCH;
  let orbitDist = ORBIT_DEF_DIST, targetOrbitDist = ORBIT_DEF_DIST;
  let orbitInit = false, orbitIdleT = 99;
  const mountedView = () => camMode === 'trackside' || camMode === 'onboard';
  let activeCamera = camMode === 'ground' || mountedView() ? perspCamera : camera;
  let shadowExtent = 0;
  let camPitch = ELEVATION, targetPitch = ELEVATION;
  let camYaw = AZIMUTH, targetYaw = AZIMUTH;
  const camOffset = new THREE.Vector3();
  const syncCamOffset = () => computeIsoCamOffset(camYaw, camPitch, CAM_DIST, camOffset);
  syncCamOffset();

  // Sibling 2D HUD overlay canvas (position tags, minimap, markers, floaters, overview LOD dots)
  const hud = document.createElement('canvas');
  hud.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1;';
  if (cv.parentElement) cv.parentElement.appendChild(hud);
  const hg = hud.getContext('2d');

  let G = null, T = null, W = 1, H = 1, dpr = 1;
  let cx0 = 0, cy0 = 0, scale = 1, baseHalfH = 50;
  let trackObj = null, trackGroup = null, lastRaceRef = null;
  let pitTeamN = -1, lastStartLights = -1;
  const pitTeamC1 = [], pitTeamC2 = [];
  let carMeshes = new Map(), carKind = null, lastCarL = 0;
  let scMesh = null, scShadow = null, scShadowBaseScale = 1, scBeacon = null, scFrontWheels = [], scBrakeLights = null, scUpdateRig = null, truckMeshes = [], marshalPostMeshes = [], marshalMeshes = [];
  const ovLights = typeof document !== 'undefined' ? document.getElementById('ov-lights') : null;
  const ovLightEls = ovLights ? Array.from(ovLights.querySelectorAll('i')) : null;
  let fxT = 0;
  let lastShExtent = 0, lastShNear = 0, lastShFar = 0, lastCamHalfW = 0, lastCamHalfH = 0;
  let cam = { zoom: 1, panX: 0, panY: 0, follow: mountedView(), targetId: 0 };
  let focusGroupIds = [];
  let targetZoom = 1, manualZoom = false, focusX = 0, focusZ = 0, focusVx = 0, focusVz = 0, focusInit = false;
  let lookDirX = 1, lookDirZ = 0, lookDirInit = false;
  let pendingSwitch = false, panTransT = 0;
  let gFocusX = 0, gFocusY = 0, gFocusZ = 0, gFocusVx = 0, gFocusVy = 0, gFocusVz = 0, gFocusInit = false;
  let gCamX = 0, gCamY = 0, gCamZ = 0, gCamInit = false;
  let drag = null;
  let calm = false;
  try { calm = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { }


  // Grounded underbody + 4-tire contact ambient occlusion shadow shared by cars and safety car
  const shadowGeo = new THREE.PlaneGeometry(1.18, 0.62);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    // Broad soft ambient penumbra
    const pen = g.createRadialGradient(64, 64, 14, 64, 64, 62);
    pen.addColorStop(0, 'rgba(6,8,12,0.52)');
    pen.addColorStop(0.60, 'rgba(6,8,12,0.26)');
    pen.addColorStop(1, 'rgba(6,8,12,0)');
    g.fillStyle = pen;
    g.fillRect(0, 0, 128, 128);
    // Tight dark underbody floor occlusion
    g.save();
    g.translate(64, 64);
    g.scale(1.0, 0.62);
    const bodyAo = g.createRadialGradient(0, 0, 6, 0, 0, 46);
    bodyAo.addColorStop(0, 'rgba(4,5,8,0.68)');
    bodyAo.addColorStop(0.65, 'rgba(4,5,8,0.36)');
    bodyAo.addColorStop(1, 'rgba(4,5,8,0)');
    g.fillStyle = bodyAo;
    g.beginPath();
    g.arc(0, 0, 46, 0, Math.PI * 2);
    g.fill();
    g.restore();
    // 4-corner tire contact patch AO footprints
    for (const [wx, wy] of [[28, 24], [28, 104], [98, 24], [98, 104]]) {
      const tAo = g.createRadialGradient(wx, wy, 2, wx, wy, 18);
      tAo.addColorStop(0, 'rgba(3,4,6,0.72)');
      tAo.addColorStop(0.55, 'rgba(3,4,6,0.32)');
      tAo.addColorStop(1, 'rgba(3,4,6,0)');
      g.fillStyle = tAo;
      g.beginPath();
      g.arc(wx, wy, 18, 0, Math.PI * 2);
      g.fill();
    }
    return new THREE.CanvasTexture(c);
  })();
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });

  const projVec = new THREE.Vector3();
  const _camFwd = new THREE.Vector3();
  const _camRight = new THREE.Vector3();
  const _camUp = new THREE.Vector3();
  let listenerPose = null, audioDbg = null, showAcousticOverlay = false;

  const _wOut = { x: 0, y: 0, z: 0 };
  const _gwOut = { x: 0, y: 0, z: 0 };
  const _bwOut = { x: 0, y: 0, z: 0 };
  const _awOut = { x: 0, y: 0, z: 0 };
  const _wqOut = { x: 0, y: 0, a: 0 };
  const _gwqOut = { x: 0, y: 0, a: 0 };
  const _sqOut = { x: 0, y: 0, a: 0, s: 0, d: 0 };
  const _tqOut = { x: 0, y: 0, a: 0 };
  const _keptX = new Float64Array(5), _keptZ = new Float64Array(5);
  const _rigState = {
    steer: 0, v: 0, roll: 0, pitch: 0, heave: 0, comp: null, wheelGroundZ: null, wheelSurf: null,
    wheelLock: null, wheelSpin: null, wheelOmega: null, cornerDmg: null, slotDmg: null,
    drsOpen: false, frontAeroLoss: 0, rearAeroLoss: 0, damage: 0, fire: 0, braking: false,
  };
  const _scRigState = { steer: 0, v: 0, roll: 0, pitch: 0, heave: 0, wheelGroundZ: null, wheelSurf: null };
  const _lx = new Float64Array(4), _ly = new Float64Array(4);
  const _wheelFxOut = { slipT: 0, mark: false, smokeRate: 0, smokeScale: 0, smokeAlpha: 0, color: 0xebedf0 };
  const _camStep = { targetX: 0, targetZ: 0, halfW: 0, halfH: 0, carL: 0, useDotAssist: false };
  const _trackUpd = { mode: 'iso', targetX: 0, targetZ: 0, halfH: 0 };
  const _listenerObj = {
    camX: 0, camY: 0, camZ: 0, targetX: 0, targetY: 0, targetZ: 0,
    fx: 0, fy: 0, fz: 0, rx: 0, ry: 0, rz: 0, ux: 0, uy: 0, uz: 0,
    mode: 'iso', zoom: 1, focusCarId: 0,
  };
  const _hudState = {
    G: null, W: 1, H: 1, dpr: 1, cx0: 0, cy0: 0, scale: 1, cam: null,
    camMode: 'iso', azimuth: AZIMUTH, elevation: ELEVATION, showAcousticOverlay: false, audioDbg: null, flashT: 0,
  };

  function surfaceYAt(s, d = 0) {
    return trackObj && trackObj.surfaceYAt ? trackObj.surfaceYAt(s, d) : 0.0;
  }
  function elevAt(s) {
    return trackObj && trackObj.elevAt ? trackObj.elevAt(s) : 0;
  }
  function bankAt(s) {
    return trackObj && trackObj.bankAt ? trackObj.bankAt(s) : 0;
  }
  function toWorldInto(x, y, s, d, out) {
    out.x = (x - cx0) * scale;
    out.y = surfaceYAt(s, d);
    out.z = (y - cy0) * scale;
    return out;
  }
  function toWorld(x, y, s = 0, d = 0, out = {}) {
    return toWorldInto(x, y, s, d, out);
  }
  function P(s, d = 0) {
    if (!G) return { x: 0, y: 0, z: 0.06, a: 0 };
    const q = pose(G, s, d);
    const w = toWorldInto(q.x, q.y, s, d, _wOut);
    return { x: w.x, y: w.z, z: w.y, a: q.a };
  }
  function carWorldPoseInto(c, out) {
    if (Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.theta) && !(c.pitT > 0 && (!c.pitState || c.pitState === 'none'))) {
      out.x = c.x; out.y = c.y; out.a = c.theta;
      return out;
    }
    const q = (c.pitT > 0 && G && G.pit)
      ? pose(G, G.pit.stalls[c.id % 10], G.pit.boxD ?? G.pit.laneD)
      : (G ? pose(G, c.s, c.d) : null);
    out.x = q ? q.x : 0; out.y = q ? q.y : 0; out.a = q ? q.a : 0;
    return out;
  }
  function carWorldPose(c, out = {}) {
    return carWorldPoseInto(c, out);
  }

  const fxSys = createFxSystem(scene, {
    getG: () => G,
    getScale: () => scale,
    toWorld,
    carWorldPose,
    getCarMeshes: () => carMeshes,
    beams,
    getSunDir: () => sunDir,
    getCameraFocus: () => ({
      x: cx0 + cam.panX / Math.max(1e-6, scale),
      y: cy0 + cam.panY / Math.max(1e-6, scale),
      zoom: cam.zoom, follow: cam.follow, targetId: cam.targetId, mode: camMode,
    }),
  });

  const hudOverlay = createHudOverlay(hg, {
    toWorld,
    carWorldPose,
    projectTo2D,
    getState: () => {
      _hudState.G = G; _hudState.W = W; _hudState.H = H; _hudState.dpr = dpr;
      _hudState.cx0 = cx0; _hudState.cy0 = cy0; _hudState.scale = scale; _hudState.cam = cam;
      _hudState.camMode = camMode; _hudState.azimuth = camYaw; _hudState.elevation = camPitch; _hudState.showAcousticOverlay = showAcousticOverlay;
      _hudState.audioDbg = audioDbg; _hudState.flashT = fxSys.getFlash();
      return _hudState;
    },
  });

  function maxZoom() {
    const carL = lastCarL || (T?.type === 'kart' ? 2.0 : 5.0);
    const worldPerPxAt1 = (baseHalfH * 2) / Math.max(1, H);
    const carPxAt1 = Math.max(0.08, (carL * scale) / worldPerPxAt1);
    const wantPx = 0.55 * Math.min(W, H);
    return Math.max(32, Math.min(290, wantPx / carPxAt1));
  }

  function wantFollowZoom() {
    if (!G) return 3.2;
    const carL = lastCarL || (T?.type === 'kart' ? 2.0 : 5.0);
    // Keep the cars readable even in karting. Pack framing can still widen the shot.
    const spanM = Math.max(48, carL * 21);
    const worldPerPxAt1 = (baseHalfH * 2) / Math.max(1, H);
    const desired = (Math.min(W, H * 1.65) * worldPerPxAt1) / Math.max(1, spanM * scale);
    return Math.max(2.2, Math.min(maxZoom(), desired));
  }

  function clampZoom(z) {
    return Math.max(1, Math.min(maxZoom(), z));
  }

  function setPitch(rad) {
    targetPitch = clampIsoPitch(rad);
    if (calm) { camPitch = targetPitch; syncCamOffset(); }
  }
  function setPitchDeg(deg) {
    setPitch((deg * Math.PI) / 180);
  }
  function resetPitch() {
    setPitch(ELEVATION);
  }
  function setYaw(rad) {
    if (!Number.isFinite(rad)) return;
    targetYaw = rad;
    if (calm) { camYaw = targetYaw; syncCamOffset(); }
  }
  function setYawDeg(deg) {
    setYaw((deg * Math.PI) / 180);
  }
  function resetAngle() {
    targetPitch = ELEVATION;
    targetYaw = camYaw + shortestAngleDelta(camYaw, AZIMUTH);
    targetOrbitPitch = ORBIT_DEF_PITCH;
    targetOrbitDist = ORBIT_DEF_DIST;
    orbitIdleT = 99;
    orbitInit = false;
    if (calm) { camPitch = targetPitch; camYaw = targetYaw; orbitPitch = targetOrbitPitch; orbitDist = targetOrbitDist; syncCamOffset(); }
  }

  function resetCam() {
    if (mountedView()) camMode = 'iso';
    post = null; lensZoom = 1;
    cam.zoom = 1; targetZoom = 1; cam.panX = 0; cam.panY = 0;
    cam.follow = false; cam.targetId = 0; manualZoom = false;
    focusInit = false; lookDirInit = false; focusVx = 0; focusVz = 0;
    pendingSwitch = false; panTransT = 0;
    gFocusInit = false; gCamInit = false; gFocusVx = 0; gFocusVy = 0; gFocusVz = 0;
    resetAngle();
  }

  function setFollow(on) {
    const wasFollow = cam.follow;
    cam.follow = !!on;
    if (cam.follow && !wasFollow) {
      focusX = cam.panX;
      focusZ = cam.panY;
      focusVx = 0;
      focusVz = 0;
      focusInit = true;
      pendingSwitch = true;
    }
    if (cam.follow && !manualZoom) {
      targetZoom = Math.max(targetZoom, wantFollowZoom());
      if (calm) cam.zoom = targetZoom;
    }
    if (!cam.follow) {
      if (mountedView()) camMode = 'iso';
      focusInit = false; lookDirInit = false; focusVx = 0; focusVz = 0;
      pendingSwitch = false; panTransT = 0;
      gFocusInit = false; gCamInit = false;
    }
  }

  function setTarget(id) {
    const next = id || 0;
    if (cam.targetId !== next) {
      cam.targetId = next;
      pendingSwitch = true;
    }
  }
  function setFocusGroup(ids) { focusGroupIds = Array.isArray(ids) ? ids.slice(0, 4) : []; }
  function clearManualZoom() { manualZoom = false; }
  function cutTo(id, opts) {
    const next = id || 0;
    if (cam.targetId !== next) {
      cam.targetId = next;
      if (opts?.hard || !cam.follow || !focusInit) {
        focusInit = false; lookDirInit = false; focusVx = 0; focusVz = 0;
        pendingSwitch = false; panTransT = 0;
        gFocusInit = false; gCamInit = false; orbitInit = false;
      } else {
        pendingSwitch = true;
      }
    }
    setFollow(true);
  }

  function zoomBy(f) {
    if (mountedView()) {
      lensZoom = Math.max(0.7, Math.min(1.8, lensZoom * f));
      return;
    }
    if (camMode === 'ground') {
      targetOrbitDist = Math.max(ORBIT_MIN_DIST, Math.min(ORBIT_MAX_DIST, targetOrbitDist / f));
      if (calm) orbitDist = targetOrbitDist;
      return;
    }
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
    return screenToGroundIso(dxPx, dyPx, worldPerPx, camYaw, camPitch);
  }

  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const f = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    if (mountedView()) return zoomBy(f);
    if (camMode === 'ground') {
      targetOrbitDist = Math.max(ORBIT_MIN_DIST, Math.min(ORBIT_MAX_DIST, targetOrbitDist / f));
      if (calm) orbitDist = targetOrbitDist;
      return;
    }
    const prevTgt = targetZoom;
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

  cv.addEventListener('contextmenu', e => e.preventDefault());

  cv.addEventListener('pointerdown', e => {
    if (camMode === 'ground' && (e.button === 0 || e.button === 1 || e.button === 2)) {
      e.preventDefault();
      orbitIdleT = 0;
      drag = { kind: 'ground-orbit', x: e.clientX, y: e.clientY, pitch: targetOrbitPitch, yaw: targetOrbitYaw, pointerId: e.pointerId };
      cv.setPointerCapture(e.pointerId);
      return;
    }
    if ((e.button === 2 || e.button === 1) && camMode === 'iso') {
      e.preventDefault();
      drag = { kind: 'orbit', x: e.clientX, y: e.clientY, pitch: targetPitch, yaw: targetYaw, pointerId: e.pointerId };
      cv.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    const miniRect = hudOverlay.getMiniRect();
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
          if (mountedView()) camMode = 'iso';
          cam.follow = false; focusInit = false; lookDirInit = false; focusVx = 0; focusVz = 0; pendingSwitch = false; panTransT = 0; targetZoom = cam.zoom;
          cam.panX = w.x; cam.panY = w.z;
        }
        return;
      }
    }
    if (mountedView()) return;
    drag = { kind: 'pan', x: e.clientX, y: e.clientY, px: cam.panX, py: cam.panY, pointerId: e.pointerId };
    cv.setPointerCapture(e.pointerId);
  });

  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    if (drag.kind === 'ground-orbit') {
      const pitchRadPerPx = (ORBIT_MAX_PITCH - ORBIT_MIN_PITCH) / Math.max(180, H * 0.5);
      const yawRadPerPx = (Math.PI * 1.6) / Math.max(320, W * 0.75);
      targetOrbitPitch = Math.max(ORBIT_MIN_PITCH, Math.min(ORBIT_MAX_PITCH, drag.pitch + (e.clientY - drag.y) * pitchRadPerPx));
      targetOrbitYaw = drag.yaw + (e.clientX - drag.x) * yawRadPerPx;
      orbitIdleT = 0;
      if (calm) { orbitPitch = targetOrbitPitch; orbitYaw = targetOrbitYaw; }
      return;
    }
    if (drag.kind === 'orbit') {
      const pitchRadPerPx = (ISO_MAX_PITCH - ISO_MIN_PITCH) / Math.max(180, H * 0.45);
      const yawRadPerPx = (Math.PI * 1.5) / Math.max(320, W * 0.75);
      setPitch(drag.pitch + (e.clientY - drag.y) * pitchRadPerPx);
      setYaw(drag.yaw - (e.clientX - drag.x) * yawRadPerPx);
      return;
    }
    cam.follow = false; focusInit = false; lookDirInit = false; focusVx = 0; focusVz = 0; pendingSwitch = false; panTransT = 0; targetZoom = cam.zoom;
    const off = screenToGroundOffset(e.clientX - drag.x, e.clientY - drag.y, cam.zoom);
    cam.panX = drag.px - off.wx;
    cam.panY = drag.py - off.wz;
  });
  function endDrag(e) {
    if (drag && e?.pointerId !== undefined && cv.hasPointerCapture?.(e.pointerId)) {
      cv.releasePointerCapture(e.pointerId);
    }
    drag = null;
  }
  cv.addEventListener('pointerup', endDrag);
  cv.addEventListener('pointercancel', endDrag);
  cv.addEventListener('dblclick', resetCam);


  function clearCars() {
    for (const entry of carMeshes.values()) {
      scene.remove(entry.mesh);
      disposeObject(entry.mesh);
      if (entry.shadow) scene.remove(entry.shadow);
      if (entry.shadowFadeMat) entry.shadowFadeMat.dispose();
    }
    carMeshes.clear();
    if (scMesh) { scene.remove(scMesh); disposeObject(scMesh); scMesh = null; scBeacon = null; scFrontWheels = []; scBrakeLights = null; scUpdateRig = null; }
    if (scShadow) { scene.remove(scShadow); scShadow = null; }
    for (const tm of truckMeshes) {
      scene.remove(tm.mesh); disposeObject(tm.mesh);
      if (tm.cable) { scene.remove(tm.cable); tm.cable.geometry.dispose(); tm.cable.material.dispose(); }
      if (tm.hook) { scene.remove(tm.hook); tm.hook.geometry.dispose(); tm.hook.material.dispose(); }
    }
    truckMeshes = [];
    for (const pm of marshalPostMeshes) { scene.remove(pm.group); disposeObject(pm.group); }
    marshalPostMeshes = [];
    for (const mm of marshalMeshes) { scene.remove(mm.group); disposeObject(mm.group); }
    marshalMeshes = [];
  }

  function setTrack(t) {
    if (T === t) return;
    T = t;
    post = null;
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
    pitTeamN = -1;
    lastStartLights = -1;
    clearCars();
    if (lastRaceRef) resetSurfaceDeform(lastRaceRef, false);
    fxSys.reset();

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
    sun.intensity = isMed ? 3.6 : 3.4;
    hemi.color.setHex(isMed ? 0x90c8ff : 0xa4d4ff);
    dayColors = colors.map(c => c.clone());
    daySun = sun.intensity;
    shadowExtent = 0;
    lastShExtent = 0; lastShNear = 0; lastShFar = 0;
    lastCamHalfW = 0; lastCamHalfH = 0;

    trackObj = buildTrackScene(G, T, (x, y) => ({ x: (x - cx0) * scale, y: 0, z: (y - cy0) * scale }), scale);
    for (const mat of trackObj.roadMaterials) beams.receive(mat);
    trackGroup = trackObj.group || trackObj;
    scene.add(trackGroup);
    layout();
  }

  function layout() {
    if (!G) return;
    focusInit = false; lookDirInit = false; focusVx = 0; focusVz = 0; pendingSwitch = false; panTransT = 0;
    gFocusInit = false; gCamInit = false;
    lastCamHalfW = 0; lastCamHalfH = 0;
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

  function projectTo2D(wx, wy, wz) {
    projVec.set(wx, wy, wz).project(activeCamera);
    return {
      x: (projVec.x * 0.5 + 0.5) * W,
      y: (-projVec.y * 0.5 + 0.5) * H,
      vis: projVec.z >= -1 && projVec.z <= 1,
    };
  }

  function updateDynamicShadows(targetX, targetZ, halfW, halfH, targetY = 0) {
    const shElev = camMode === 'top' ? Math.PI / 2 : camPitch;
    const sh = computeShadowFrustum(targetX, targetZ, halfW, halfH, sunDir, shElev, shadowExtent, 2048, targetY);
    shadowExtent = sh.extent;
    sun.target.position.set(sh.snapX, sh.snapY, sh.snapZ);
    sun.position.set(sh.snapX + sunDir.x * sh.sunDist, sh.snapY + sunDir.y * sh.sunDist, sh.snapZ + sunDir.z * sh.sunDist);
    sun.shadow.bias = sh.bias;
    sun.shadow.normalBias = sh.normalBias;
    sun.shadow.radius = sh.radius;
    if (sh.extent !== lastShExtent || sh.near !== lastShNear || sh.far !== lastShFar) {
      sun.shadow.camera.left = -sh.extent;
      sun.shadow.camera.right = sh.extent;
      sun.shadow.camera.top = sh.extent;
      sun.shadow.camera.bottom = -sh.extent;
      sun.shadow.camera.near = sh.near;
      sun.shadow.camera.far = sh.far;
      sun.shadow.camera.updateProjectionMatrix();
      lastShExtent = sh.extent; lastShNear = sh.near; lastShFar = sh.far;
    }
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
  }

  function mountOnboard(entry, carL) {
    const lens = entry.camAnchors.tcam;
    const kart = carKind === 'kart';
    const m = entry.motion;
    const jolt = calm ? 0 : m.buzz;
    const pitch = calm ? 0 : m.pitch, roll = calm ? 0 : m.roll;
    const speed = Math.min(1, m.speed / (kart ? 32 : 85));
    const down = kart ? .69 : entry.open ? .34 : .16;
    const pos = perspCamera.position;
    lens.localToWorld(pos.set(-pitch * carL * .02, jolt * scale * .004, roll * carL * .035));
    lens.localToWorld(postAim.set(carL, carL * (-down + pitch * .14 + jolt * .004), -roll * carL * .04));
    lens.localToWorld(perspCamera.up.set(0, carL, roll * carL * .13));
    perspCamera.up.subVectors(perspCamera.up, pos).normalize();
    perspCamera.lookAt(postAim);
    perspCamera.up.set(0, 1, 0);
    perspCamera.aspect = W / H;
    perspCamera.fov = Math.min(98, (kart ? 94 : entry.open ? 76 : 65) / lensZoom + speed * 6);
    perspCamera.near = Math.max(.0002, .05 * scale);
    perspCamera.updateProjectionMatrix();
    updateDynamicShadows(pos.x, pos.z, 36, 36, pos.y);
  }

  function updateCameraAndShadows(R, tgt, dt, playbackRate) {
    const needPitch = Math.abs(targetPitch - camPitch) > 1e-4;
    const needYaw = Math.abs(targetYaw - camYaw) > 1e-4;
    if (needPitch || needYaw) {
      const ap = calm ? 1 : expAlpha(dt, 0.085);
      if (needPitch) {
        camPitch = clampIsoPitch(camPitch + (targetPitch - camPitch) * ap);
        if (Math.abs(targetPitch - camPitch) < 1e-4) camPitch = targetPitch;
      }
      if (needYaw) {
        camYaw += (targetYaw - camYaw) * ap;
        if (Math.abs(targetYaw - camYaw) < 1e-4) camYaw = targetYaw;
      }
      syncCamOffset();
    }
    if (cam.follow && tgt && G) {
      const wq = carWorldPoseInto(tgt, _wqOut);
      const w = toWorldInto(wq.x, wq.y, tgt.s, tgt.d, _wOut);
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

      // Battle centroid & pack velocity lead for 2-4 car battles
      let baseX = w.x, baseZ = w.z, leadWeight = 1.0;
      if (focusGroupIds.length > 1 && camMode !== 'ground' && camMode !== 'onboard') {
        const aspect = W / Math.max(1, H);
        const curZ = manualZoom ? targetZoom : cam.zoom;
        const visHalfH = baseHalfH / Math.max(1, curZ);
        const visHalfW = visHalfH * aspect;
        const maxDx = visHalfW * 1.25;
        const sinPitch = camMode === 'top' ? 1 : Math.max(0.15, Math.sin(camPitch));
        const maxDz = visHalfH * (1.25 / sinPitch);
        _keptX[0] = w.x; _keptZ[0] = w.z;
        let keptN = 1;
        let minX = w.x, maxX = w.x, minZ = w.z, maxZ = w.z;
        let packVx = dirX, packVz = dirZ;
        for (const id of focusGroupIds) {
          const gc = R.cars[id];
          if (!gc || gc === tgt || gc.out || gc.done) continue;
          const gwq = carWorldPoseInto(gc, _gwqOut);
          const gw = toWorldInto(gwq.x, gwq.y, gc.s, gc.d, _gwOut);
          const nMinX = Math.min(minX, gw.x), nMaxX = Math.max(maxX, gw.x);
          const nMinZ = Math.min(minZ, gw.z), nMaxZ = Math.max(maxZ, gw.z);
          if (manualZoom && ((nMaxX - nMinX) > maxDx || (nMaxZ - nMinZ) > maxDz)) continue;
          _keptX[keptN] = gw.x; _keptZ[keptN] = gw.z; keptN++;
          minX = nMinX; maxX = nMaxX; minZ = nMinZ; maxZ = nMaxZ;
          const gvMag = Math.hypot(gc.vx || 0, gc.vy || 0);
          if (gvMag > 2.5 && !(gc.spinT > 0)) {
            packVx += gc.vx / gvMag;
            packVz += gc.vy / gvMag;
          } else {
            const ga = pose(G, gc.s, gc.d).a;
            packVx += Math.cos(ga);
            packVz += Math.sin(ga);
          }
        }
        if (keptN > 1) {
          const pLen = Math.hypot(packVx, packVz);
          if (pLen > 1e-4) { dirX = packVx / pLen; dirZ = packVz / pLen; }
          let sumX = 0, sumZ = 0;
          for (let ki = 0; ki < keptN; ki++) { sumX += _keptX[ki]; sumZ += _keptZ[ki]; }
          const midX = sumX / keptN, midZ = sumZ / keptN;
          if (!manualZoom) {
            const margin = Math.max(18 * scale, (R.L || 4.8) * scale * 4.0);
            const spanX = (maxX - minX) + margin;
            const spanZ = ((maxZ - minZ) + margin) / sinPitch;
            const fitZoom = Math.min((2 * baseHalfH * aspect) / Math.max(1e-3, spanX), (2 * baseHalfH) / Math.max(1e-3, spanZ));
            const nextZ = clampZoom(Math.min(targetZoom, Math.max(1, fitZoom)));
            const fHalfH = baseHalfH / nextZ, fHalfW = fHalfH * aspect;
            if ((maxX - minX) <= fHalfW * 1.45 && (maxZ - minZ) <= fHalfH * 1.45 / sinPitch) {
              baseX = midX; baseZ = midZ; leadWeight = 0.55;
              targetZoom = nextZ;
            }
          } else {
            baseX = midX; baseZ = midZ; leadWeight = 0.55;
          }
        }
      }

      // Smart pan vs. clean broadcast cut on target switches
      let didCleanCut = false;
      if (pendingSwitch) {
        pendingSwitch = false;
        const previewX = baseX + dirX * aheadM * leadWeight * scale;
        const previewZ = baseZ + dirZ * aheadM * leadWeight * scale;
        const viewHalfH = baseHalfH / Math.max(1, cam.zoom);
        const viewSpanW = Math.max(viewHalfH * (W / Math.max(1, H)), viewHalfH) * 2;
        const distW = focusInit ? Math.hypot(previewX - focusX, previewZ - focusZ) : Infinity;
        if (!focusInit || shouldCutCamera(distW, viewSpanW, WORLD_SPAN)) {
          didCleanCut = true;
          lookDirX = dirX; lookDirZ = dirZ; lookDirInit = true;
          focusX = previewX; focusZ = previewZ; focusVx = 0; focusVz = 0; focusInit = true;
          panTransT = 0;
          if (!manualZoom) cam.zoom = targetZoom;
          gFocusInit = false; gCamInit = false; orbitInit = false;
        } else {
          panTransT = 0.65;
        }
      }

      if (!lookDirInit) {
        lookDirX = dirX; lookDirZ = dirZ; lookDirInit = true;
      } else if (!didCleanCut) {
        const ldF = calm ? 1 : expAlpha(dt, 0.22);
        lookDirX += (dirX - lookDirX) * ldF;
        lookDirZ += (dirZ - lookDirZ) * ldF;
        const ldLen = Math.hypot(lookDirX, lookDirZ);
        if (ldLen > 1e-4) { lookDirX /= ldLen; lookDirZ /= ldLen; }
        else { lookDirX = dirX; lookDirZ = dirZ; }
      }

      const wantX = baseX + lookDirX * aheadM * leadWeight * scale;
      const wantZ = baseZ + lookDirZ * aheadM * leadWeight * scale;
      if (!focusInit || calm) {
        focusX = wantX; focusZ = wantZ; focusVx = 0; focusVz = 0; focusInit = true;
      } else if (!didCleanCut) {
        if (panTransT > 0) panTransT = Math.max(0, panTransT - dt);
        const tauPos = panTransT > 0 ? 0.34 : Math.max(0.14, 0.24 - Math.min(0.08, (cam.zoom - 1) * 0.004));
        // At fast forward a real-time spring can trail by an entire screen.
        const followDt = dt * Math.max(1, playbackRate);
        const sx = dampSpring(focusX, focusVx, wantX, tauPos, followDt);
        const sz = dampSpring(focusZ, focusVz, wantZ, tauPos, followDt);
        focusX = sx.v; focusVx = sx.dv;
        focusZ = sz.v; focusVz = sz.dv;
      }
      const az = calm ? 1 : expAlpha(dt, manualZoom ? 0.085 : 0.42);
      cam.zoom = clampZoom(cam.zoom + (targetZoom - cam.zoom) * az);
      if (Math.abs(targetZoom - cam.zoom) < 0.002) cam.zoom = targetZoom;
      const panBlend = Math.min(1, Math.max(0, (cam.zoom - 1) / 0.35));
      cam.panX = focusX * panBlend;
      cam.panY = focusZ * panBlend;
    } else if (!cam.follow) {
      if (Math.abs(targetZoom - cam.zoom) > 0.0005) {
        const oldZ = cam.zoom;
        const az = calm ? 1 : expAlpha(dt, 0.085);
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

    const shake = fxSys.getShake();
    const shHalfH = baseHalfH / Math.max(1, cam.zoom);
    const shAmp = shake > 0 ? 2 * shHalfH * 0.011 * shake : 0;
    const sx = shake > 0 ? (Math.random() - 0.5) * shAmp : 0;
    const sz = shake > 0 ? (Math.random() - 0.5) * shAmp : 0;
    const aspect = W / H;
    const halfH = baseHalfH / cam.zoom;
    const halfW = halfH * aspect;

    const carL = (R?.L || 4.8) * scale;
    let targetX = cam.panX + sx, targetZ = cam.panY + sz;
    if (camMode === 'onboard' && G && tgt) {
      scene.fog = horizonFog;
      activeCamera = perspCamera;
      if (!sun.castShadow) { sun.castShadow = true; renderer.shadowMap.needsUpdate = true; }
      skyMesh.visible = true;
      const entry = carMeshes.get(tgt.id);
      mountOnboard(entry, carL);
      targetX = entry.mesh.position.x;
      targetZ = entry.mesh.position.z;
    } else if (camMode === 'trackside' && G && tgt) {
      scene.fog = horizonFog;
      activeCamera = perspCamera;
      const last = post;
      post = tracksideShot(post, R, tgt);
      const perch = P(post.s, post.d);
      const cut = last !== post;
      perspCamera.position.set(perch.x, perch.z + post.height * scale, perch.y);
      const q = carWorldPoseInto(tgt, _wqOut);
      const subject = toWorld(q.x, q.y, tgt.s, tgt.d);
      subject.y += (R.L * .18 + (tgt.z || 0)) * scale;
      const range = Math.max(1, perspCamera.position.distanceTo(subject) / scale);
      // Ease up to two rivals into frame. Keep the primary car in shot at the lens limit.
      const fit = Math.max(0, range * .28 * Math.min(aspect, 1.85) - R.L * .65);
      let dx = 0, dz = 0, weight = 1, spread = 0, rivals = 0;
      const group = focusGroupIds.length > 1 ? focusGroupIds : R.cars;
      for (const member of group) {
        const c = group === R.cars ? member : R.cars[member];
        if (!c || c === tgt || c.out || c.done || Math.abs(c.p - tgt.p) * G.L >= 4 * R.L) continue;
        const other = carWorldPoseInto(c, _gwqOut);
        const x = other.x - q.x, z = other.y - q.y;
        const gap = Math.hypot(x, z);
        const mix = Math.max(0, Math.min(1, 2 - gap / (2 * R.L), fit / Math.max(1, gap * .5)));
        dx += x * mix; dz += z * mix; weight += mix;
        spread = Math.max(spread, gap * mix);
        if (++rivals === 2) break;
      }
      const offset = Math.min(1 / weight, fit / Math.max(.01, Math.hypot(dx, dz)));
      const velocity = Math.hypot(tgt.vx || 0, tgt.vy || 0);
      const snap = cut || calm;
      const lead = snap ? 0 : Math.min(.075, .55 * R.L / Math.max(1, velocity));
      subject.x += (dx * offset + (tgt.vx || 0) * lead) * scale;
      subject.z += (dz * offset + (tgt.vy || 0) * lead) * scale;
      const pan = snap ? 1 : expAlpha(dt * playbackRate, .06);
      postAim.lerp(subject, pan);
      const error = postAim.distanceTo(subject);
      if (error > carL * .55) postAim.lerp(subject, 1 - carL * .55 / error);
      shotSpread += (spread - shotSpread) * (snap ? 1 : expAlpha(dt * playbackRate, spread > shotSpread ? .12 : .4));
      const span = (1.48 * R.L + .72 * shotSpread) / Math.min(1.85, aspect);
      const fov = Math.min(32, Math.max(1.5, 2 * Math.atan(span / (range * lensZoom)) * 180 / Math.PI));
      const zoomTime = fov > perspCamera.fov ? .07 : .22;
      perspCamera.fov += (fov - perspCamera.fov) * (snap ? 1 : expAlpha(dt * playbackRate, zoomTime));
      perspCamera.aspect = aspect;
      perspCamera.near = .45 * scale;
      perspCamera.updateProjectionMatrix();
      // Wind buffets the head, never the tripod or its virtual microphone.
      const gust = !calm && post.height < 4 && velocity > 48 && range < 28
        ? .035 * scale * (1 - range / 28) * Math.min(1, (velocity - 48) / 30) * Math.sin(R.t * 71) : 0;
      perspCamera.lookAt(postAim.x, postAim.y + gust, postAim.z);
      if (!sun.castShadow) { sun.castShadow = true; renderer.shadowMap.needsUpdate = true; }
      skyMesh.visible = true;
      updateDynamicShadows(subject.x, subject.z, 36, 36);
    } else if (camMode === 'ground' && G) {
      if (perspCamera.fov !== 42) { perspCamera.fov = 42; perspCamera.updateProjectionMatrix(); }
      scene.fog = horizonFog;
      activeCamera = perspCamera;
      const gTgt = tgt || (R && R.cars[0]);
      const gwq = gTgt ? carWorldPoseInto(gTgt, _wqOut) : pose(G, 0, 0);
      const gw = toWorldInto(gwq.x, gwq.y, gTgt ? gTgt.s : 0, gTgt ? gTgt.d : 0, _wOut);
      const carAng = lookDirInit ? Math.atan2(lookDirZ, lookDirX) : gwq.a;
      const behindYaw = carAng + Math.PI;
      if (!orbitInit) {
        orbitYaw = targetOrbitYaw = behindYaw;
        orbitInit = true;
      }
      const isOrbitDragging = drag && drag.kind === 'ground-orbit';
      if (!isOrbitDragging) {
        orbitIdleT += dt;
        const spd = gTgt?.v || 0;
        if (orbitIdleT > 1.8 && spd > 2) {
          const dYaw = Math.atan2(Math.sin(behindYaw - targetOrbitYaw), Math.cos(behindYaw - targetOrbitYaw));
          const recRate = Math.min(3.5, 0.8 + spd * 0.04);
          targetOrbitYaw += dYaw * expAlpha(dt, 1 / recRate);
        }
      }
      const damp = calm ? 1 : expAlpha(dt, 0.12);
      const yawErr = Math.atan2(Math.sin(targetOrbitYaw - orbitYaw), Math.cos(targetOrbitYaw - orbitYaw));
      orbitYaw += yawErr * damp;
      orbitPitch += (targetOrbitPitch - orbitPitch) * damp;
      orbitDist += (targetOrbitDist - orbitDist) * damp;
      const distW = Math.max(carL * orbitDist, 3.0 * scale);
      const cosP = Math.cos(orbitPitch), sinP = Math.sin(orbitPitch);
      const ox = Math.cos(orbitYaw) * cosP * distW;
      const oz = Math.sin(orbitYaw) * cosP * distW;
      const oy = Math.max(0.45 * scale, sinP * distW + carL * 0.14);
      const safeNear = Math.max(0.02, Math.min(2.5, Math.min(distW * 0.05, oy * 0.35)));
      if (perspCamera.aspect !== aspect || Math.abs(perspCamera.near - safeNear) > 1e-4) {
        perspCamera.aspect = aspect;
        perspCamera.near = safeNear;
        perspCamera.updateProjectionMatrix();
      }
      const gSpdFrac = Math.min(1, (gTgt?.v || 0) / Math.max(1, R.k || 50));
      const gLead = carL * 0.45 * gSpdFrac;
      const wantGx = gw.x + (lookDirInit ? lookDirX : Math.cos(gwq.a)) * gLead;
      const wantGy = gw.y + carL * 0.16;
      const wantGz = gw.z + (lookDirInit ? lookDirZ : Math.sin(gwq.a)) * gLead;
      if (!gFocusInit || calm) {
        gFocusX = wantGx; gFocusY = wantGy; gFocusZ = wantGz;
        gFocusVx = 0; gFocusVy = 0; gFocusVz = 0; gFocusInit = true;
      } else {
        const sgx = dampSpring(gFocusX, gFocusVx, wantGx, 0.16, dt);
        const sgy = dampSpring(gFocusY, gFocusVy, wantGy, 0.16, dt);
        const sgz = dampSpring(gFocusZ, gFocusVz, wantGz, 0.16, dt);
        gFocusX = sgx.v; gFocusVx = sgx.dv;
        gFocusY = sgy.v; gFocusVy = sgy.dv;
        gFocusZ = sgz.v; gFocusVz = sgz.dv;
      }
      const wantCamX = gw.x + ox, wantCamY = gw.y + oy, wantCamZ = gw.z + oz;
      if (!gCamInit || calm) {
        gCamX = wantCamX; gCamY = wantCamY; gCamZ = wantCamZ; gCamInit = true;
      } else {
        const gAlpha = expAlpha(dt, 0.10);
        gCamX += (wantCamX - gCamX) * gAlpha;
        gCamY += (wantCamY - gCamY) * gAlpha;
        gCamZ += (wantCamZ - gCamZ) * gAlpha;
      }
      perspCamera.position.set(gCamX, gCamY, gCamZ);
      if (shake > 0) {
        const gAmp = shake * 0.011 * distW * 0.5;
        perspCamera.position.x += (Math.random() - 0.5) * gAmp;
        perspCamera.position.y += (Math.random() - 0.5) * gAmp;
        perspCamera.position.z += (Math.random() - 0.5) * gAmp;
      }
      perspCamera.lookAt(gFocusX, gFocusY, gFocusZ);
      if (!sun.castShadow) { sun.castShadow = true; renderer.shadowMap.needsUpdate = true; }
      skyMesh.visible = true;
      updateDynamicShadows(gw.x, gw.z, 36, 36);
    } else {
      scene.fog = null;
      activeCamera = camera;
      if (halfW !== lastCamHalfW || halfH !== lastCamHalfH) {
        camera.left = -halfW; camera.right = halfW;
        camera.top = halfH; camera.bottom = -halfH;
        camera.updateProjectionMatrix();
        lastCamHalfW = halfW; lastCamHalfH = halfH;
      }
      if (camMode === 'top') {
        camera.up.set(0, 0, -1);
        camera.position.set(targetX, CAM_DIST, targetZ);
        camera.lookAt(targetX, 0, targetZ);
        if (sun.castShadow) sun.castShadow = false;
        skyMesh.visible = false;
      } else {
        camera.up.set(0, 1, 0);
        camera.position.set(targetX + camOffset.x, camOffset.y, targetZ + camOffset.z);
        camera.lookAt(targetX, 0, targetZ);
        if (!sun.castShadow) { sun.castShadow = true; renderer.shadowMap.needsUpdate = true; }
        skyMesh.visible = true;
        updateDynamicShadows(targetX, targetZ, halfW, halfH);
      }
    }
    if (skyMesh.visible) skyMesh.position.copy(activeCamera.position);
    if (G && scale > 0) {
      activeCamera.updateMatrixWorld();
      activeCamera.getWorldDirection(_camFwd);
      _camUp.copy(activeCamera.up).applyQuaternion(activeCamera.quaternion).normalize();
      _camRight.crossVectors(_camFwd, _camUp).normalize();
      const invS = 1 / scale;
      const gTgt = tgt || (R && R.cars[0]);
      const gPose = activeCamera === perspCamera && gTgt ? carWorldPoseInto(gTgt, _wqOut) : null;
      _listenerObj.camX = cx0 + activeCamera.position.x * invS;
      _listenerObj.camY = cy0 + activeCamera.position.z * invS;
      _listenerObj.camZ = activeCamera.position.y * invS;
      _listenerObj.targetX = gPose ? gPose.x : (cx0 + targetX * invS);
      _listenerObj.targetY = gPose ? gPose.y : (cy0 + targetZ * invS);
      _listenerObj.targetZ = 0;
      _listenerObj.fx = _camFwd.x; _listenerObj.fy = _camFwd.z; _listenerObj.fz = _camFwd.y;
      _listenerObj.rx = _camRight.x; _listenerObj.ry = _camRight.z; _listenerObj.rz = _camRight.y;
      _listenerObj.ux = _camUp.x; _listenerObj.uy = _camUp.z; _listenerObj.uz = _camUp.y;
      _listenerObj.mode = camMode;
      _listenerObj.zoom = cam.zoom;
      _listenerObj.focusCarId = gTgt ? gTgt.id : 0;
      listenerPose = _listenerObj;
    }

    // Projected screen length of a car to decide overview dot assist
    const carScreenPx = carL * (H / (halfH * 2));
    const useDotAssist = activeCamera !== perspCamera && carScreenPx < 5.5;
    _camStep.targetX = targetX; _camStep.targetZ = targetZ;
    _camStep.halfW = halfW; _camStep.halfH = halfH;
    _camStep.carL = carL; _camStep.useDotAssist = useDotAssist;
    return _camStep;
  }

  // Use race time so pauses, slow motion and replay seeks never integrate wall time.
  function updateMotion(m, c, R, idx, ang) {
    const t = R.t, dt = t - m.time;
    if (dt === 0) return;
    const continuous = m.time >= 0 && dt > 0 && dt < .25;
    const v = c.v || 0, steer = c.in?.str || 0;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const slip = ((c.vy || 0) * ca - (c.vx || 0) * sa) / Math.max(v, 5);
    const latG = v * (c.omega || 0) / 9.81;
    const longG = continuous ? (v - m.speed) / (9.81 * dt) : (c.in?.thr || 0) - 2 * (c.in?.brk || 0);
    const snap = continuous ? (steer - m.steer) / dt : 0;
    const drive = c.drivetrain;
    const kick = drive?.lastShiftDir === 1 ? (drive.shiftCutT > 0 ? -.085 : .08 * (drive.pop || 0)) : 0;
    const lag = continuous ? expAlpha(dt, .085) : 1;
    const pitch = Math.max(-.15, Math.min(.09, .042 * longG - .035 * (c.in?.brk || 0)));
    const roll = Math.max(-.16, Math.min(.16, -.047 * latG - .08 * slip - .004 * snap));
    m.pitch = (1 - lag) * m.pitch + lag * (pitch + kick);
    m.roll = (1 - lag) * m.roll + lag * roll;
    const ahead = Math.round((R.L + v * .45) / G.ds);
    const bend = G.signedK?.[(idx + ahead) % G.N] || 0;
    let gaze = Math.max(-.46, Math.min(.46, -bend * (R.L + v * .42) - slip * .45));
    let nearest = 2.5 * R.L, mirror = 0;
    for (const other of R.cars) {
      if (other === c || other.out || other.ghost || v < 4) continue;
      const x = other.x - c.x, y = other.y - c.y;
      const along = ca * x + sa * y, across = ca * y - sa * x;
      if (along > .35 * R.L || Math.abs(across) < .4 * R.W || Math.abs(across) > 2.4 * R.W) continue;
      const gap = Math.abs(along) + .5 * Math.abs(across);
      if (!(gap < nearest)) continue;
      nearest = gap;
      mirror = -Math.sign(across);
    }
    // A short check on overlap, then eyes forward even if the battle continues.
    if (!continuous || !mirror) m.mirror = 0;
    if (mirror && mirror !== m.mirror) {
      m.mirror = mirror;
      m.glanceEnd = t + .23;
    }
    if (mirror && t < m.glanceEnd) gaze = mirror * .68;
    m.gaze = continuous ? m.gaze + (gaze - m.gaze) * expAlpha(dt, .075) : gaze;
    let rough = false;
    for (const s of c.wheelSurf || []) {
      if (s === 'kerb' || s === 'grass' || s === 'gravel' || s === 'dirt') rough = true;
    }
    m.buzz = Math.min(v / 24, 1) * (rough ? 1 : .07) * (.65 * Math.sin(t * 109) + .35 * Math.sin(t * 157));
    m.speed = v; m.steer = steer; m.time = t;
  }

  function syncVehicles(R, kind, carL, useDotAssist, dt) {
    if (!R || !G) return;
    if (carKind !== kind) { clearCars(); carKind = kind; }
    const u = G.hw, carW = R.W || R.L * 0.42;
    const onboardCar = camMode === 'onboard' ? R.cars[cam.targetId] || R.cars[0] : null;
    const chance = rate => Math.random() < (1 - Math.exp(-rate * dt));

      for (const c of R.cars) {
        let entry = carMeshes.get(c.id);
        if (!entry) {
          const built = buildCarMesh(kind, carL, c.c1, c.c2, { num: c.num });
          const mesh = built.group || built;
          const sh = new THREE.Mesh(shadowGeo, shadowMat);
          // Contact shadow sits slightly above asphalt (never buried underneath!)
          sh.userData.shared = true;
          const shadowBaseScale = Math.max(0.18, carL * 0.96);
          const shadowWidthRatio = Math.max(0.85, Math.min(1.35, (carW / Math.max(1, R.L)) / 0.44));
          sh.scale.set(shadowBaseScale, 1, shadowBaseScale * shadowWidthRatio);
          sh.rotation.order = 'YXZ';
          scene.add(sh);
          // Draw opaque vehicle meshes after depthWrite:false track markings (renderOrder 10..14) so lines never clip tires
          mesh.traverse(o => { if (o.isMesh && !o.renderOrder && !o.material?.transparent) o.renderOrder = 15; });
          mesh.rotation.order = 'YXZ';
          scene.add(mesh);
          beams.receive(built.mat1, true);
          beams.receive(built.mat2, true);
          built.slots?.diffuser?.traverse(o => {
            if (!o.material?.userData?.shared) return;
            o.material = o.material.clone();
            o.material.userData.shared = false;
            beams.receive(o.material, true);
          });
          entry = {
            lights: createVehicleLights(built),
            mesh,
            shadow: sh,
            shadowFadeMat: null,
            shadowBaseScale,
            shadowWidthRatio,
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
            open: kind === 'kart' || !!built.slots?.cockpit?.children[0]?.userData.driver,
            motion: { time: -1, speed: 0, steer: 0, pitch: 0, roll: 0, gaze: 0, buzz: 0 },
          };
          carMeshes.set(c.id, entry);
        }
        if (entry.c1 !== c.c1 && entry.mat1) { entry.mat1.color.set(c.c1); entry.c1 = c.c1; }
        if (entry.c2 !== c.c2 && entry.mat2) { entry.mat2.color.set(c.c2); entry.c2 = c.c2; }
        if (entry.num !== c.num && entry.setNumber) { entry.setNumber(c.num); entry.num = c.num; }

        const wq = carWorldPoseInto(c, _wqOut);
        const w = toWorldInto(wq.x, wq.y, c.s, c.d, _wOut);
        let ang = wq.a;
        if (c.pitT <= 0 && !Number.isFinite(c.theta)) {
          const ra = pose(G, c.s - R.L * 0.35, c.d);
          const fa = pose(G, c.s + R.L * 0.35, c.d + (c.in?.str || 0) * G.hw * 0.12);
          ang = Math.atan2(fa.y - ra.y, fa.x - ra.x) + (c.yaw || 0);
        }

        // Compute bridge pitch (Suzuka) and oval banking roll; keep root mesh planted on road plane
        // during normal driving so wheels stay grounded while sprung chassis rolls/pitches/heaves inside rig
        const eAhead = elevAt(c.s + R.L * 0.5), eBehind = elevAt(c.s - R.L * 0.5);
        const bridgePitch = Math.atan2(eAhead - eBehind, Math.max(0.05, R.L * scale));
        const bankRoll = G.pitSide * bankAt(c.s);
        const physRoll = c.roll || 0;
        const physPitch = c.pitch || 0;
        const cz = c.z || 0;
        const tumble = computeRigidTumbleBlend(physRoll, physPitch, cz);
        const airLift = (tumble > 0 ? Math.max(0, cz) * tumble : 0) * scale;
        const rigidRoll = physRoll * tumble;
        const rigidPitch = physPitch * tumble;

        entry.mesh.position.set(w.x, w.y + airLift, w.z);
        entry.mesh.rotation.set(bankRoll - rigidRoll, -ang, bridgePitch + rigidPitch);
        entry.mesh.visible = !useDotAssist;

        if (entry.shadow) {
          entry.shadow.visible = !useDotAssist;
          const airH = cz > 0.12 ? (cz - 0.12) : 0;
          const airFade = airH > 0.02 ? Math.max(0.35, 1 - airH * 0.22) : 1;
          const shScale = entry.shadowBaseScale * (airH > 0.02 ? Math.max(0.65, 1 - airH * 0.12) : 1);
          // Anchor ground contact shadow flat on the road plane so chassis roll/dive reads clearly against it
          entry.shadow.position.set(w.x - sunDir.x * airLift * 0.65, w.y + 0.001, w.z - sunDir.z * airLift * 0.65);
          entry.shadow.renderOrder = 17;
          entry.shadow.rotation.set(bankRoll, -ang, bridgePitch);
          entry.shadow.scale.set(shScale, 1, shScale * (entry.shadowWidthRatio || 1));
          if (airFade < 0.999) {
            if (!entry.shadowFadeMat) entry.shadowFadeMat = shadowMat.clone();
            entry.shadowFadeMat.opacity = airFade;
            entry.shadow.material = entry.shadowFadeMat;
          } else if (entry.shadow.material !== shadowMat) {
            entry.shadow.material = shadowMat;
          }
        }

        // Live rig animation (steering, wheel spin, suspension, DRS/AA flap, wing damage)
        if (entry.updateRig) {
          const sNorm = ((c.s % G.L) + G.L) % G.L;
          const sIdx = Math.floor(sNorm / G.ds) % G.N;
          const drsOpen = c.boost === 'DRS' || (
            kind === 'gp' && !!R.feat?.aa && R.sc <= 0 && c.pitT <= 0 && !c.out && !c.braking &&
            G.cn[sIdx] < 0.08 && (c.v || 0) > 45
          );
          const mounted = c === onboardCar;
          const close = onboardCar ? Math.hypot(c.x - onboardCar.x, c.y - onboardCar.y) < 35
            : activeCamera === perspCamera ? entry.mesh.position.distanceTo(perspCamera.position) < 65 * scale
            : carL * H * cam.zoom > 32 * baseHalfH;
          _rigState.skipDriver = useDotAssist || (!mounted && !close);
          _rigState.motion = null;
          if (mounted || (entry.open && !_rigState.skipDriver)) {
            updateMotion(entry.motion, c, R, sIdx, ang);
            _rigState.motion = entry.motion;
          }
          _rigState.gear = c.drivetrain?.gear || 0;
          _rigState.steer = c.in?.str || 0;
          _rigState.v = c.v || 0;
          _rigState.time = R.t;
          _rigState.jolt = c.jolt || 0;
          _rigState.roll = physRoll;
          _rigState.pitch = physPitch;
          _rigState.heave = cz;
          _rigState.comp = c.comp;
          _rigState.wheelGroundZ = c.wheelGroundZ;
          _rigState.wheelSurf = c.wheelSurf;
          _rigState.wheelLock = c.wheelLock;
          _rigState.wheelSpin = c.wheelSpin;
          _rigState.wheelOmega = c.wheelOmega;
          _rigState.cornerDmg = c.cornerDmg;
          _rigState.slotDmg = c.slotDmg;
          _rigState.drsOpen = drsOpen;
          _rigState.frontAeroLoss = c.frontAeroLoss || 0;
          _rigState.rearAeroLoss = c.rearAeroLoss || 0;
          _rigState.damage = c.damage || 0;
          _rigState.fire = c.fire || 0;
          _rigState.braking = !!(c.braking && c.pitT <= 0 && !c.out);
          entry.updateRig(_rigState, dt, scale, R.L || 4.8);
        } else {
          const steerRad = -(c.in?.str || 0) * 0.42;
          for (const fw of entry.frontWheels) fw.rotation.y = steerRad;
        }

        if (entry.brakeLights) {
          entry.brakeLights.visible = !!(c.braking && c.pitT <= 0 && !c.out);
        }
        entry.lights(c, R.t, night);
        if (night && !entry.open && !c.ghost && !useDotAssist && tumble < 0.5) {
          beams.add(w, ang, carL * 0.46);
          if (c.id === cam.targetId) {
            const dx = Math.cos(ang), dz = Math.sin(ang), nose = carL * 0.49;
            spot.position.set(w.x + dx * nose, w.y + 0.72 * scale, w.z + dz * nose);
            spot.target.position.set(w.x + dx * 24 * scale, w.y + bridgePitch * 24 * scale, w.z + dz * 24 * scale);
            spot.distance = 54 * scale;
            spot.intensity = 108 * scale * scale * night;
          }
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
        if (!entry.wheelSmokeAcc) entry.wheelSmokeAcc = [0, 0, 0, 0];
        if (!entry.prevWheelXY) entry.prevWheelXY = [null, null, null, null];
        if (c.pitT <= 0 && !c.out && c.v > 4) {
          const cosA = Math.cos(ang), sinA = Math.sin(ang);
          const steerRad = (c.in?.str || 0) * (R.veh?.maxSteer || 0.42);
          const lf = R.veh ? R.veh.lf : R.L * 0.30;
          const lr = R.veh ? R.veh.lr : R.L * 0.30;
          const halfT = R.veh ? R.veh.trackW * 0.5 : carW * 0.42;
          _lx[0] = lf; _lx[1] = lf; _lx[2] = -lr; _lx[3] = -lr;
          _ly[0] = halfT; _ly[1] = -halfT; _ly[2] = halfT; _ly[3] = -halfT;
          const mass = R.veh ? R.veh.mass : 800;
          const fzNom = mass * 9.81 * 0.25;
          const markW = Math.max(0.24, carW * 0.17);
          for (let i = 0; i < 4; i++) {
            if (c.cornerDmg?.[i]?.detached) {
              entry.wheelSlipT[i] = Math.max(0, entry.wheelSlipT[i] - dt * 4.0);
              entry.wheelSmokeAcc[i] = 0;
              entry.prevWheelXY[i] = null;
              fxSys.addWheelRibbon(c.id + '_' + i, null);
              continue;
            }
            const fz = c.fz ? (c.fz[i] || 0) : fzNom;
            const fx = evalWheelFx(fz, mass, !!(c.wheelLock && c.wheelLock[i]), !!(c.wheelSpin && c.wheelSpin[i]), (c.slipPower && c.slipPower[i]) || 0, entry.wheelSlipT[i], dt, _wheelFxOut);
            entry.wheelSlipT[i] = fx.slipT;
            const ws = c.wheelSurf?.[i];
            const td = c.tireDirt?.[i] || 0;
            const hasSurfFx = ws === 'gravel' || ws === 'grass' || ws === 'dirt' || (ws === 'asphalt' && td > 0.35 && c.v > 6);
            const wx = wq.x + cosA * _lx[i] - sinA * _ly[i];
            const wy = wq.y + sinA * _lx[i] + cosA * _ly[i];
            const prevW = entry.prevWheelXY[i];
            const vWx = (c.vx || 0) - (c.omega || 0) * (wy - wq.y);
            const vWy = (c.vy || 0) + (c.omega || 0) * (wx - wq.x);
            const skidAng = Math.hypot(vWx, vWy) > 2 ? Math.atan2(vWy, vWx) : ang;
            // Contact-patch ribbon: width and alpha follow this tire's vertical load, slip power, and slip angle
            const onPave = ws === 'asphalt' || ws === 'kerb';
            const lockedW = !!(c.wheelLock && c.wheelLock[i]);
            const spinningW = !!(c.wheelSpin && c.wheelSpin[i]);
            const slipP = (c.slipPower && c.slipPower[i]) || 0;
            const fzN = Math.min(2.2, fz / Math.max(1, fzNom));
            const slipAng = Math.abs((c.alpha && c.alpha[i]) || 0);
            let rubA = 0;
            if (onPave && fzN >= 0.16 && (lockedW || slipP > mass * 6)) {
              rubA = lockedW ? 0.6 : Math.min(1, (slipP - mass * 6) / (mass * 34)) * 0.62 + 0.06;
              rubA *= 0.45 + 0.55 * Math.min(1, fzN);
              // Wheel-hop chatter: light-load tires lay rubber in broken dashes
              if (fzN < 0.6) rubA *= 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(fxT * 70 + i * 1.7 + c.id));
            }
            const mudA = onPave && td > 0.06 && c.v > 3 ? Math.min(0.85, td * 0.9) * 0.7 : 0;
            const ribA = 1 - (1 - rubA) * (1 - mudA);
            if (ribA > 0.03) {
              const mk = TIRE_MUD_RGB[c.tireDirtKind?.[i]] || TIRE_MUD_RGB.dirt;
              // Earthy brown fades back to charcoal rubber as the tire cleans off (td -> 0)
              const mx = mudA / (mudA + rubA * 0.8 + 1e-4);
              const rubW = markW * (0.7 + 0.35 * Math.min(1.4, fzN) + 0.5 * Math.min(1, slipAng / 0.3)) * (lockedW ? 1.15 : 1);
              const widthM = Math.max(rubA > 0 ? rubW : 0, mudA > 0 ? carW * 0.15 * (0.6 + 0.4 * td) : 0);
              fxSys.addWheelRibbon(c.id + '_' + i, {
                active: true, wx, wy, s: c.s, d: c.d, vx: vWx, vy: vWy, ang: skidAng, widthM, alpha: Math.min(0.9, ribA),
                r: RUBBER_RGB[0] + (mk[0] - RUBBER_RGB[0]) * mx, g: RUBBER_RGB[1] + (mk[1] - RUBBER_RGB[1]) * mx, b: RUBBER_RGB[2] + (mk[2] - RUBBER_RGB[2]) * mx,
              });
            } else fxSys.addWheelRibbon(c.id + '_' + i, null);
            // Continuous distance-interpolated tire smoke driven by slip velocity, normal load, and friction heat
            const p0x = prevW ? prevW.x : wx, p0y = prevW ? prevW.y : wy;
            if (fx.smokeRate > 0) {
              const tAng = i < 2 ? ang + steerRad : ang;
              const tCos = Math.cos(tAng), tSin = Math.sin(tAng);
              const tLatX = -tSin, tLatY = tCos;
              const vLatW = vWx * tLatX + vWy * tLatY;
              const slipInt = Math.min(1, slipP / Math.max(1, mass * 32));
              const sideSign = i % 2 === 0 ? 1 : -1;
              let ejVx = vWx * 0.08, ejVy = vWy * 0.08;
              if (spinningW) {
                const jet = 5.0 + 9.0 * slipInt;
                ejVx = vWx * 0.06 - tCos * jet;
                ejVy = vWy * 0.06 - tSin * jet;
              } else if (lockedW) {
                ejVx = vWx * 0.09 + tLatX * sideSign * 0.55;
                ejVy = vWy * 0.09 + tLatY * sideSign * 0.55;
              } else {
                ejVx = vWx * 0.09 - tLatX * vLatW * 0.45;
                ejVy = vWy * 0.09 - tLatY * vLatW * 0.45;
              }
              const r0M = Math.max(0.09, carW * 0.082) * (0.85 + 0.28 * Math.min(1.5, fzN));
              const heat = lockedW ? 0.92 : spinningW ? 0.82 : Math.min(0.95, 0.38 + slipInt * 0.55);
              const pMass = Math.min(1.25, 0.62 + 0.50 * Math.max(slipInt, lockedW ? 0.85 : 0) * Math.min(1.4, fzN));
              const lifeSec = 8.5 + 5.0 * Math.max(slipInt, lockedW ? 0.85 : 0);
              const stepM = Math.max(0.16, r0M * 1.45);
              fxSys.emitTrail(p0x, p0y, wx, wy, c.s, stepM, ejVx, ejVy, r0M, fx.color, lifeSec, 'tire', 0, { heat, mass: pMass, lifeSec });
            }
            if (!prevW) entry.prevWheelXY[i] = { x: wx, y: wy };
            else { prevW.x = wx; prevW.y = wy; }
            if (!fx.mark && fx.smokeRate <= 0 && !hasSurfFx) continue;
            if (ws === 'gravel') {
              const rDust = Math.max(0.11, carW * 0.11);
              const bSpd = Math.min(18, c.v * 0.16);
              fxSys.emitTrail(p0x, p0y, wx, wy, c.s, Math.max(0.24, rDust * 1.8), -cosA * bSpd + vWx * 0.06, -sinA * bSpd + vWy * 0.06, rDust, 0xc8b28e, 8.2, 'dust', 0, { heat: 0.11, mass: 0.85, lifeSec: 8.2 });
              if (Math.random() < 0.22) fxSys.spawnDebris(wx, wy, c.s, (Math.random() - 0.5) * carW * 0.85, (Math.random() - 0.5) * carW * 0.85, 'rubber', '#b8a484', carW * 0.36);
            } else if (ws === 'grass') {
              // Carving through grass: faint low earthy soil mist + shredded ballistic turf/clod shards
              const wearG = c.wheelGrassWear?.[i] || 0;
              const slipG = Math.min(1, slipAng * 3);
              const kick = 0.34 + 0.5 * Math.min(1, wearG) + 0.4 * slipG + (c.wheelSpin?.[i] ? 0.35 : 0) + (lockedW ? 0.25 : 0);
              const torn = wearG >= 0.45;
              const backSpd = Math.min(18, c.v * 0.16 + slipG * 4);
              const pVx = -cosA * backSpd + vWx * 0.06;
              const pVy = -sinA * backSpd + vWy * 0.06;
              const rDust = Math.max(0.08, carW * (torn ? 0.09 : 0.075));
              const lifeG = 1.5 + slipG * 1.0;
              fxSys.emitTrail(p0x, p0y, wx, wy, c.s, Math.max(0.42, rDust * 3.2), pVx, pVy, rDust, torn ? 0x4a3826 : 0x6b5a42, lifeG, 'dust', 0, { heat: 0.0, mass: 0.32, vyMps: 0.04, rCapMul: 3.5, lifeSec: lifeG });
              if (Math.random() < Math.min(0.98, kick * 1.25)) {
                const nTuft = kick > 0.75 ? 6 : kick > 0.45 ? 4 : 2;
                const tAng = i < 2 ? ang + steerRad : ang;
                const wheelR = R.carKind === 'kart'
                  ? (i < 2 ? R.L * 0.088 : R.L * 0.098)
                  : (i < 2 ? R.L * 0.072 : R.L * 0.076);
                fxSys.spawnGrassRoost(wx, wy, c.s, tAng, wheelR, vWx, vWy, c.v, slipG, spinningW, torn, nTuft);
              }
            } else if (ws === 'dirt') {
              const rDust = Math.max(0.10, carW * 0.10);
              const bSpd = Math.min(18, c.v * 0.15);
              fxSys.emitTrail(p0x, p0y, wx, wy, c.s, Math.max(0.24, rDust * 1.9), -cosA * bSpd + vWx * 0.06, -sinA * bSpd + vWy * 0.06, rDust, 0x826c4c, 7.8, 'dust', 0, { heat: 0.11, mass: 0.82, lifeSec: 7.8 });
            } else if (ws === 'asphalt' && td > 0.35 && c.v > 6) {
              const dk = c.tireDirtKind?.[i];
              const shedCol = dk === 'dark_mud' ? 0x4a3826 : dk === 'grass_clippings' ? 0x6b5a42 : dk === 'gravel' ? 0xb8a484 : 0x9b8669;
              const rDust = Math.max(0.08, carW * 0.08);
              const bSpd = Math.min(14, c.v * 0.10);
              fxSys.emitTrail(p0x, p0y, wx, wy, c.s, Math.max(0.32, rDust * 2.6), -cosA * bSpd + vWx * 0.08, -sinA * bSpd + vWy * 0.08, rDust, shedCol, 6.0, 'dust', 0, { heat: 0.09, mass: 0.60, lifeSec: 6.0 });
            }
          }
        } else {
          for (let i = 0; i < 4; i++) {
            entry.wheelSlipT[i] = Math.max(0, entry.wheelSlipT[i] - dt * 4.0);
            entry.wheelSmokeAcc[i] = 0;
            entry.prevWheelXY[i] = null;
            fxSys.addWheelRibbon(c.id + '_' + i, null);
          }
        }
        if (entry.wheels && c.cornerDmg) {
          let cosA = 0, sinA = 0, trigInit = false;
          for (let wi = 0; wi < entry.wheels.length; wi++) {
            const det = !!c.cornerDmg[wi]?.detached;
            if (!entry.updateRig || c.cornerDmg[wi]?.tethered === false) {
              entry.wheels[wi].visible = !det;
            }
            const scrapeW = (c.cornerScrape?.[wi] || 0) > 0.1;
            if (scrapeW && c.v > 2.5 && !c.isAirborne && (c.wheelSurf?.[wi] === 'asphalt' || c.wheelSurf?.[wi] === 'kerb')) {
              // Continuous rooster tail: sparks thrown rearward from the scraping corner
              if (!trigInit) { cosA = Math.cos(ang); sinA = Math.sin(ang); trigInit = true; }
              const lx = wi < 2 ? R.L * 0.3 : -R.L * 0.3;
              const ly = (wi % 2 === 0 ? 1 : -1) * carW * 0.36;
              const sx = wq.x + cosA * lx - sinA * ly;
              const sy = wq.y + sinA * lx + cosA * ly;
              const vm = Math.max(1, Math.hypot(c.vx || 0, c.vy || 0));
              const nTail = 1 + Math.floor(Math.min(3, c.v / 25)) + (chance(60) ? 1 : 0);
              for (let k = 0; k < nTail; k++) {
                const back = (0.35 + Math.random() * 0.5) * Math.min(vm, 60);
                fxSys.emit(sx, sy, c.s,
                  -(c.vx || 0) / vm * back + (Math.random() - 0.5) * u * 1.4,
                  -(c.vy || 0) / vm * back + (Math.random() - 0.5) * u * 1.4,
                  carW * 0.07, Math.random() < 0.5 ? 0xfff3b0 : 0xff9e2c, 0.26, 'spark');
              }
            }
          }
        }
        const prevC = entry.prevCarXY;
        const c0x = prevC ? prevC.x : wq.x, c0y = prevC ? prevC.y : wq.y;
        if (c.fire > 0) {
          const engSign = (R.carKind === 'stock' || R.carKind === 'truck' || R.carKind === 'gt') ? 0.22 : -0.22;
          const engOff = (R.L || 4.8) * engSign;
          const fx0 = wq.x + Math.cos(ang) * engOff, fy0 = wq.y + Math.sin(ang) * engOff;
          const prevEng = entry.prevEngXY;
          const e0x = prevEng ? prevEng.x : fx0, e0y = prevEng ? prevEng.y : fy0;
          const spd = Math.hypot(c.vx || 0, c.vy || 0);
          const trailDirX = spd > 0.5 ? -(c.vx || 0) / spd : 0;
          const trailDirY = spd > 0.5 ? -(c.vy || 0) / spd : 0;
          const smTrail = spd > 0.5 ? Math.min(spd * 0.14, 3.2) : 0;
          const flTrail = spd > 0.5 ? Math.min(spd * 0.18, 4.2) : 0;
          const rSm = carW * (0.09 + c.fire * 0.08);
          const lifeSm = 4.2 + Math.min(2.2, c.fire * 2.2);
          if (chance(22)) {
            fxSys.emitTrail(e0x, e0y, fx0, fy0, c.s, Math.max(0.26, rSm * 1.8),
              trailDirX * smTrail + (Math.random() - 0.5) * 0.35,
              trailDirY * smTrail + (Math.random() - 0.5) * 0.35,
              rSm, 0x1e2024, lifeSm, 'wreck', Math.min(0.85, c.fire * 1.4), { heat: 1.35, mass: 0.85, lifeSec: lifeSm });
          }
          if (c.fire > 0.15 && chance(38)) {
            const jx = (Math.random() - 0.5) * carW * 0.18;
            const jy = (Math.random() - 0.5) * carW * 0.18;
            fxSys.emit(fx0 + jx, fy0 + jy, c.s,
              trailDirX * flTrail + (Math.random() - 0.5) * 0.25,
              trailDirY * flTrail + (Math.random() - 0.5) * 0.25,
              carW * (0.10 + c.fire * 0.11), Math.random() < 0.5 ? 0xf54e0a : 0xffaa28,
              0.24 + Math.random() * 0.12, 'fire', 0, { heat: 1.85, mass: 1.1, lifeSec: 0.24 + Math.random() * 0.12 });
          }
          if (!prevEng) entry.prevEngXY = { x: fx0, y: fy0 };
          else { prevEng.x = fx0; prevEng.y = fy0; }
        } else if (c.out && c.why === 'Mechanical' && c.v > 1.5 && c.rec !== 'done') {
          const engSign = (R.carKind === 'stock' || R.carKind === 'truck' || R.carKind === 'gt') ? 0.22 : -0.22;
          const fx0 = wq.x + Math.cos(ang) * (R.L || 4.8) * engSign, fy0 = wq.y + Math.sin(ang) * (R.L || 4.8) * engSign;
          const spd = Math.hypot(c.vx || 0, c.vy || 0);
          const trailX = spd > 0.5 ? -(c.vx || 0) / spd * Math.min(spd * 0.10, 2.2) : 0;
          const trailY = spd > 0.5 ? -(c.vy || 0) / spd * Math.min(spd * 0.10, 2.2) : 0;
          if (chance(14)) {
            fxSys.emit(fx0, fy0, c.s, trailX, trailY, carW * 0.08, 0x6a7078, 3.0, 'wreck', 0, { heat: 0.90, mass: 0.55, lifeSec: 3.0 });
          }
        } else if (!c.out && c.pitT <= 0 && (c.damage || 0) > 0.65 && c.v > 4) {
          // Heavily damaged engine/radiator smoke trail
          const cvx = -(c.vx || 0) * 0.08, cvy = -(c.vy || 0) * 0.08;
          const rEng = carW * 0.09;
          fxSys.emitTrail(c0x, c0y, wq.x, wq.y, c.s, Math.max(0.28, rEng * 2.2), cvx, cvy, rEng, 0x454a54, 4.5, 'wreck', 0, { heat: 0.95, mass: 0.62, lifeSec: 4.5 });
        }
        if (!prevC) entry.prevCarXY = { x: wq.x, y: wq.y };
        else { prevC.x = wq.x; prevC.y = wq.y; }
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
          scMesh.traverse(o => { if (o.isMesh && !o.renderOrder && !o.material?.transparent) o.renderOrder = 15; });
          scMesh.rotation.order = 'YXZ';
          scene.add(scMesh);
          scShadow = new THREE.Mesh(shadowGeo, shadowMat);
          scShadow.userData.shared = true;
          scShadowBaseScale = Math.max(0.18, carL * 1.05 * 0.92);
          scShadow.scale.setScalar(scShadowBaseScale);
          scShadow.rotation.order = 'YXZ';
          scene.add(scShadow);
        }
        const sc = R.scCar;
        if (sc) {
          _sqOut.x = sc.x; _sqOut.y = sc.y; _sqOut.a = sc.theta; _sqOut.s = sc.s; _sqOut.d = sc.d;
        } else {
          const scS = R.scLead.s + R.L * 2.2, scP = pose(G, scS, R.scLead.d);
          _sqOut.x = scP.x; _sqOut.y = scP.y; _sqOut.a = scP.a; _sqOut.s = scS; _sqOut.d = R.scLead.d;
        }
        const sw = toWorldInto(_sqOut.x, _sqOut.y, _sqOut.s, _sqOut.d, _wOut);
        const eA = elevAt(_sqOut.s + R.L * 0.5), eB = elevAt(_sqOut.s - R.L * 0.5);
        const scBridgePitch = Math.atan2(eA - eB, Math.max(0.05, R.L * scale));
        const scBankRoll = G.pitSide * bankAt(_sqOut.s);
        const scPhysRoll = sc ? (sc.roll || 0) : 0;
        const scPhysPitch = sc ? (sc.pitch || 0) : 0;
        const scPhysZ = sc ? (sc.z || 0) : 0;
        const scTumble = computeRigidTumbleBlend(scPhysRoll, scPhysPitch, scPhysZ);
        const scAirLift = (scTumble > 0 ? Math.max(0, scPhysZ) * scTumble : 0) * scale;
        scMesh.position.set(sw.x, sw.y + 0.007 + scAirLift, sw.z);
        scMesh.rotation.set(scBankRoll - scPhysRoll * scTumble, -_sqOut.a, scBridgePitch + scPhysPitch * scTumble);
        scMesh.visible = !useDotAssist;
        if (scMesh.visible) beams.add(sw, _sqOut.a, carL * 0.47);
        if (scShadow) {
          scShadow.visible = !useDotAssist;
          scShadow.position.set(sw.x - sunDir.x * scAirLift * 0.65, sw.y + 0.004, sw.z - sunDir.z * scAirLift * 0.65);
          scShadow.renderOrder = 17;
          scShadow.rotation.set(scBankRoll, -_sqOut.a, scBridgePitch);
        }
        if (scUpdateRig) {
          _scRigState.steer = sc ? (sc.in?.str || 0) : 0;
          _scRigState.v = sc ? (sc.v || 0) : 0;
          _scRigState.roll = scPhysRoll;
          _scRigState.pitch = scPhysPitch;
          _scRigState.heave = scPhysZ;
          _scRigState.wheelGroundZ = sc ? sc.wheelGroundZ : null;
          _scRigState.wheelSurf = sc ? sc.wheelSurf : null;
          scUpdateRig(_scRigState, dt, scale, (R.L || 4.8) * 1.05);
        } else {
          const scSteer = sc ? -(sc.in?.str || 0) * 0.42 : 0;
          for (const fw of scFrontWheels) fw.rotation.y = scSteer;
        }
        if (scBrakeLights) scBrakeLights.visible = !!(sc && sc.braking);
        if (scBeacon && scBeacon.material) scBeacon.material.emissiveIntensity = (R.sc > 0 && !sc?.pitting && !sc?.standby && (Math.floor(fxT * 8) % 2)) ? 3.5 : 0.25;
      } else {
        if (scMesh) scMesh.visible = false;
        if (scShadow) scShadow.visible = false;
      }

      // Kart series trackside marshal posts and marshals (flag waving, jogging out, pushing the kart clear)
      const mPosts = R.marshalPosts || [];
      if (mPosts.length) {
        while (marshalPostMeshes.length < mPosts.length) {
          const pb = buildMarshalPostMesh(scale);
          scene.add(pb.group);
          marshalPostMeshes.push(pb);
        }
        let mi = 0;
        for (let pi = 0; pi < mPosts.length; pi++) {
          const post = mPosts[pi], pm = marshalPostMeshes[pi];
          const pw = toWorldInto(post.x, post.y, post.s, post.d, _wOut);
          pm.group.position.set(pw.x, pw.y, pw.z);
          pm.group.rotation.set(0, -post.a, 0);
          pm.group.visible = !useDotAssist;
          pm.update(post.flag);
          for (const m of post.marshals) {
            if (marshalMeshes.length <= mi) {
              const mb = buildMarshalMesh(scale);
              scene.add(mb.group);
              marshalMeshes.push(mb);
            }
            const mm = marshalMeshes[mi++];
            const mw = toWorldInto(m.x, m.y, m.s, m.d, _wOut);
            mm.group.position.set(mw.x, mw.y, mw.z);
            mm.group.rotation.set(0, -m.theta, 0);
            mm.group.visible = !useDotAssist;
            mm.update(m, fxT);
          }
        }
      }

      // Recovery trucks (physically simulated, with steered wheels, workers & dynamic catenary tow cable)
      const trucks = R.trucks || [];
      while (truckMeshes.length < trucks.length) {
        const tb = buildTruckMesh(carL);
        const tm = tb.group || tb;
        tm.traverse(o => { if (o.isMesh && !o.renderOrder && !o.material?.transparent) o.renderOrder = 15; });
        tm.rotation.order = 'YXZ';
        scene.add(tm);
        const cableSegs = 8;
        const cablePos = new Float32Array((cableSegs + 1) * 3);
        const cableGeo = new THREE.BufferGeometry();
        cableGeo.setAttribute('position', new THREE.BufferAttribute(cablePos, 3));
        const cableMat = new THREE.LineBasicMaterial({ color: 0xe2e8f0 });
        const cable = new THREE.Line(cableGeo, cableMat);
        cable.frustumCulled = false;
        cable.visible = false;
        scene.add(cable);
        const hookGeo = new THREE.SphereGeometry(Math.max(0.03, carL * 0.03), 6, 5);
        const hookMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35, metalness: 0.65 });
        const hook = new THREE.Mesh(hookGeo, hookMat);
        hook.visible = false;
        scene.add(hook);
        truckMeshes.push({ mesh: tm, beacon: tb.beacon || null, updateTruck: tb.updateTruck || null, cable, cablePos, cableSegs, hook });
      }
      for (let i = 0; i < truckMeshes.length; i++) {
        const tm = truckMeshes[i];
        if (i < trucks.length) {
          const tr = trucks[i];
          let tq;
          if (Number.isFinite(tr.x) && Number.isFinite(tr.y)) {
            _tqOut.x = tr.x; _tqOut.y = tr.y;
            _tqOut.a = tr.theta ?? pose(G, tr.s, tr.d).a;
            tq = _tqOut;
          } else {
            tq = pose(G, tr.s, tr.d);
          }
          const tw = toWorldInto(tq.x, tq.y, tr.s, tr.d, _wOut);
          const eA = elevAt(tr.s + R.L * 0.5), eB = elevAt(tr.s - R.L * 0.5);
          const trPitch = Math.atan2(eA - eB, Math.max(0.05, R.L * scale)) + (tr.pitch || 0);
          const trRoll = G.pitSide * bankAt(tr.s) - (tr.roll || 0);
          if (tr.state === 'work' && (tr.crewProg || 0) < 0.5 && Math.random() < 0.35) fxSys.emit(tq.x, tq.y, tr.s, (Math.random() - 0.5) * carW * 0.6, (Math.random() - 0.5) * carW * 0.6, carW * 0.16, 0xf5faff, 0.32, 'tire');
          tm.mesh.position.set(tw.x, tw.y + 0.008, tw.z);
          tm.mesh.rotation.set(trRoll, -tq.a, trPitch);
          tm.mesh.visible = !useDotAssist;
          if (tm.mesh.visible) beams.add(tw, tq.a, carL * 0.68);
          if (tm.updateTruck) tm.updateTruck(tr, fxT);
          if (tm.beacon && tm.beacon.material) tm.beacon.material.emissiveIntensity = (Math.floor(fxT * (tr.counterFlow ? 14 : 10)) % 2) ? 3.5 : 0.4;

          // Dynamic world-space tow cable (sags when slack, pulls straight under tension)
          const showCable = !useDotAssist && !!(tr.hooked || tr.state === 'tow');
          if (showCable) {
            const tgtCar = R.cars[tr.targetCarId];
            const bxM = Number.isFinite(tr.boomX) ? tr.boomX : tq.x - Math.cos(tq.a) * (R.L * 0.58);
            const byM = Number.isFinite(tr.boomY) ? tr.boomY : tq.y - Math.sin(tq.a) * (R.L * 0.58);
            const axM = Number.isFinite(tr.attachX) ? tr.attachX : (tgtCar ? tgtCar.x + Math.cos(tgtCar.theta || 0) * (R.L * 0.44) : bxM);
            const ayM = Number.isFinite(tr.attachY) ? tr.attachY : (tgtCar ? tgtCar.y + Math.sin(tgtCar.theta || 0) * (R.L * 0.44) : byM);
            const bw = toWorldInto(bxM, byM, tr.s, tr.d, _bwOut);
            const aw = toWorldInto(axM, ayM, tgtCar ? tgtCar.s : tr.s, tgtCar ? tgtCar.d : tr.d, _awOut);
            const y0 = bw.y + carL * 0.17;
            const y1 = aw.y + carL * 0.10;
            const groundMin = Math.min(bw.y, aw.y) + 0.025;
            const slackM = Math.max(0, (tr.cableLen || 2.2) - (tr.cableDist || 0));
            const taut = tr.cableTension || 0;
            const sag = taut > 0.12
              ? Math.max(0.004, carL * 0.015 * (1 - Math.min(1, taut)))
              : Math.min(carL * 0.14, (0.04 + slackM * 0.18) * scale);
            const arr = tm.cablePos;
            for (let k = 0; k <= tm.cableSegs; k++) {
              const u = k / tm.cableSegs;
              const px = bw.x + (aw.x - bw.x) * u;
              const pz = bw.z + (aw.z - bw.z) * u;
              const py = Math.max(groundMin, y0 + (y1 - y0) * u - 4 * u * (1 - u) * sag);
              arr[k * 3] = px; arr[k * 3 + 1] = py; arr[k * 3 + 2] = pz;
            }
            tm.cable.geometry.attributes.position.needsUpdate = true;
            tm.cable.material.color.setHex(taut > 0.25 ? 0xf8fafc : 0x94a3b8);
            tm.cable.visible = true;
            tm.hook.position.set(aw.x, y1, aw.z);
            tm.hook.visible = true;
          } else {
            tm.cable.visible = false;
            tm.hook.visible = false;
          }
        } else {
          tm.mesh.visible = false;
          tm.cable.visible = false;
          tm.hook.visible = false;
        }
      }
  }

  function draw(R, kind, floaters, dt = 0.016, playbackRate = 1) {
    fxT += dt;
    updateLighting(R);
    if (R?.L) lastCarL = R.L;
    fxSys.tickShakeFlash(dt, calm);

    // Sync 3D gantry start lights with HUD start lights when counting down
    if (trackObj && trackObj.setStartLights && ovLights) {
      let lit = 0;
      if (ovLights.classList.contains('on') && ovLightEls) {
        for (let i = 0; i < ovLightEls.length; i++) if (ovLightEls[i].classList.contains('on')) lit++;
      }
      if (lit !== lastStartLights) {
        trackObj.setStartLights(lit);
        lastStartLights = lit;
      }
    }
    if (R && trackObj) {
      if (trackObj.setPitTeams) {
        const cars = R.cars;
        let dirty = cars.length !== pitTeamN;
        if (!dirty) {
          for (let i = 0; i < cars.length; i++) {
            if (cars[i].c1 !== pitTeamC1[i] || cars[i].c2 !== pitTeamC2[i]) { dirty = true; break; }
          }
        }
        if (dirty) {
          pitTeamN = cars.length;
          for (let i = 0; i < cars.length; i++) { pitTeamC1[i] = cars[i].c1; pitTeamC2[i] = cars[i].c2; }
          trackObj.setPitTeams(cars);
        }
      }
      trackObj.updateCrowd?.(R, dt);
      trackObj.updateRoad?.(fxT, R.trackEvolution || null);
      if (trackObj.updatePitCrew) trackObj.updatePitCrew(R.cars, fxT);
    }

    lastRaceRef = R || null;
    const tgt = R && R.cars[0] ? (R.cars[cam.targetId] || R.cars[0]) : null;
    // The live anchor must include this frame's banking, suspension and steering.
    const onboard = camMode === 'onboard' && G && tgt;
    if (onboard) syncVehicles(R, kind, R.L * scale, false, dt);
    const { targetX, targetZ, halfW, halfH, carL, useDotAssist } = updateCameraAndShadows(R, tgt, dt, playbackRate);
    if (!onboard) syncVehicles(R, kind, carL, useDotAssist, dt);
    if (trackObj && trackObj.update) {
      _trackUpd.mode = camMode; _trackUpd.targetX = targetX; _trackUpd.targetZ = targetZ; _trackUpd.halfH = halfH;
      trackObj.update(fxT, _trackUpd, R ? R.surfaceDeform : null, !!(R?.sc || R?.vsc), R?.localYellows);
    }
    fxSys.update(R, dt, sun, night);

    if (trackObj && trackObj.setOccluderView) {
      if (camMode === 'trackside' && tgt) {
        trackObj.setOccluderView(camMode, perspCamera.position, postAim.x, postAim.y, postAim.z, carL * 1.8);
      } else {
        const focusCar = cam.follow ? (tgt || (R && R.cars[0])) : null;
        let fx = targetX, fy = 0, fz = targetZ;
        if (focusCar && G) {
          const wq = carWorldPoseInto(focusCar, _wqOut);
          const fw = toWorldInto(wq.x, wq.y, focusCar.s, focusCar.d, _wOut);
          fx = fw.x; fy = fw.y; fz = fw.z;
        }
        const focusR = camMode === 'iso' && (cam.follow || cam.zoom > 1.35)
          ? Math.min(Math.max(16 * scale, halfH * 0.36), 42 * scale)
          : 0;
        trackObj.setOccluderView(camMode, camOffset, fx, fy, fz, focusR);
      }
    }
    renderer.render(scene, activeCamera);
    hudOverlay.draw(R, tgt, floaters, targetX, targetZ, halfW, halfH, carL, useDotAssist);
  }

  function clearTrails() {
    for (const entry of carMeshes.values()) {
      entry.prevWheelXY?.fill(null);
      entry.wheelSlipT?.fill(0);
      entry.wheelSmokeAcc?.fill(0);
      entry.prevCarXY = entry.prevEngXY = null;
      entry.sweep = null;
    }
    fxSys.reset();
  }

  return {
    setTrack,
    layout,
    draw,
    clearTrails,
    resetFx(targetR = null, force = false) {
      const r = targetR || lastRaceRef;
      if (r) resetSurfaceDeform(r, force);
      clearTrails();
    },
    onEvents: fxSys.onEvents,
    setFollow,
    setTarget,
    cutTo,
    setFocusGroup,
    holdingTrackside: time => camMode === 'trackside' && holdingPost(post, time),
    clearManualZoom,
    zoomBy,
    setPitch,
    setPitchDeg,
    resetPitch,
    setYaw,
    setYawDeg,
    resetAngle,
    resetCam,
    setCamMode: mode => {
      const next = mode === 'trackside' || mode === 'onboard' ? mode : (mode === 'ground' || mode === 'orbit') ? 'ground' : (mode === 'top' || mode === '2d') ? 'top' : 'iso';
      if (next === camMode) return;
      camMode = next;
      post = null;
      if (mountedView()) { lensZoom = 1; setFollow(true); }
      if (next === 'ground') orbitInit = false;
      layout();
    },
    getCam: () => ({
      ...cam,
      mode: camMode,
      maxZoom: maxZoom(),
      pitch: camPitch,
      targetPitch,
      pitchDeg: (camPitch * 180) / Math.PI,
      targetPitchDeg: (targetPitch * 180) / Math.PI,
      yaw: camYaw,
      targetYaw,
      yawDeg: (camYaw * 180) / Math.PI,
      targetYawDeg: (targetYaw * 180) / Math.PI,
    }),
    getListener: () => listenerPose,
    getDrawCalls: () => renderer.info.render.calls,
    setAcousticOverlay: on => { showAcousticOverlay = !!on; },
    setAudioDebug: dbg => { audioDbg = dbg; },
    at: (s, d) => P(s, d || 0),
  };
}
