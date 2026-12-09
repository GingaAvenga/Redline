// Shared 3D car materials, cel shading, pure-math geometry primitives, wheels, and debris.
import * as THREE from 'three';

/* ---------- Lazy Shared Assets & Scratch Math (bundler-safe: no top-level THREE/document) ---------- */
let _shared = null;
let _scratch = null;

function getScratch() {
  if (!_scratch) {
    _scratch = {
      up: new THREE.Vector3(0, 1, 0),
      dir: new THREE.Vector3(),
      mid: new THREE.Vector3(),
      q: new THREE.Quaternion(),
    };
  }
  return _scratch;
}

export function setShadow(obj, cast = true, recv = true) {
  obj.castShadow = cast;
  obj.receiveShadow = recv;
  return obj;
}

function markShared(obj) {
  if (obj) {
    obj.userData = obj.userData || {};
    obj.userData.shared = true;
  }
  return obj;
}

export function makeStdMat(color, roughness = 0.6, metalness = 0.1, extra = null) {
  return new THREE.MeshStandardMaterial(Object.assign({ color, roughness, metalness }, extra));
}

export function makePaintMat(color) {
  const mat = new THREE.MeshPhysicalMaterial({
    color,
    roughness: 0.30,
    metalness: 0.30,
    clearcoat: 0.65,
    clearcoatRoughness: 0.18,
  });
  mat.customProgramCacheKey = () => 'redline-cel-paint-v2';
  mat.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
      {
        float dl = max(reflectedLight.directDiffuse.r, max(reflectedLight.directDiffuse.g, reflectedLight.directDiffuse.b));
        if (dl > 0.001) {
          float cel = 0.22 + smoothstep(0.16, 0.30, dl) * 0.44 + smoothstep(0.56, 0.74, dl) * 0.34;
          reflectedLight.directDiffuse *= mix(1.0, cel / dl, 0.36);
        }
        float rim = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 3.2);
        reflectedLight.indirectSpecular += vec3(0.88, 0.94, 1.0) * rim * 0.13;
      }`
    );
  };
  return mat;
}

function colorLuma(col) {
  const c = new THREE.Color(col);
  return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
}

function makeCanvasTexture(sizeW, sizeH, drawFn, repeatX = 1, repeatY = 1, srgb = true) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = sizeW;
  c.height = sizeH;
  const ctx = c.getContext('2d');
  if (ctx) drawFn(ctx, sizeW, sizeH);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (repeatX !== 1 || repeatY !== 1) tex.repeat.set(repeatX, repeatY);
  if (srgb && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function getSharedAssets() {
  if (_shared) return _shared;

  // 1. Carbon-fiber 2x2 twill weave (map + bump)
  const carbonMap = markShared(makeCanvasTexture(128, 128, (ctx, W, H) => {
    ctx.fillStyle = '#181c23';
    ctx.fillRect(0, 0, W, H);
    const cell = 8;
    for (let y = 0; y < H; y += cell) {
      for (let x = 0; x < W; x += cell) {
        const phase = ((x / cell + y / cell) | 0) % 4;
        ctx.fillStyle = phase < 2 ? '#232934' : '#12151b';
        ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
        if (phase === 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.06)';
          ctx.fillRect(x + 1, y + 1, cell - 2, 2);
        }
      }
    }
  }, 4, 4, true));

  const carbonBump = markShared(makeCanvasTexture(128, 128, (ctx, W, H) => {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, W, H);
    const cell = 8;
    for (let y = 0; y < H; y += cell) {
      for (let x = 0; x < W; x += cell) {
        const phase = ((x / cell + y / cell) | 0) % 4;
        ctx.fillStyle = phase < 2 ? '#b4b4b4' : '#525252';
        ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
      }
    }
  }, 4, 4, false));

  // 2. Tire tread & rubber micro-grain (map + bump)
  const tireMap = markShared(makeCanvasTexture(256, 128, (ctx, W, H) => {
    ctx.fillStyle = '#17191d';
    ctx.fillRect(0, 0, W, H);
    // Subtle circumferential grooves & wear sheen bands
    ctx.fillStyle = '#111216';
    for (const yFrac of [0.22, 0.38, 0.62, 0.78]) {
      ctx.fillRect(0, Math.round(H * yFrac) - 2, W, 4);
    }
    // Micro-sipe & rubber grain
    for (let x = 0; x < W; x += 16) {
      ctx.fillStyle = 'rgba(255,255,255,0.03)';
      ctx.fillRect(x, 0, 2, H);
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(x + 4, 4, 3, 18);
      ctx.fillRect(x + 4, H - 22, 3, 18);
    }
  }, 2, 1, true));

  const tireBump = markShared(makeCanvasTexture(256, 128, (ctx, W, H) => {
    ctx.fillStyle = '#909090';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#383838';
    for (const yFrac of [0.22, 0.38, 0.62, 0.78]) {
      ctx.fillRect(0, Math.round(H * yFrac) - 2, W, 4);
    }
    ctx.fillStyle = '#585858';
    for (let x = 0; x < W; x += 16) {
      ctx.fillRect(x + 4, 4, 3, 18);
      ctx.fillRect(x + 4, H - 22, 3, 18);
    }
  }, 2, 1, false));

  // 3. Sidewall compound ring textures (red, yellow, white, gray)
  const makeSidewallTex = accentHex => markShared(makeCanvasTexture(256, 256, (ctx, W, H) => {
    const cx = W * 0.5, cy = H * 0.5;
    ctx.fillStyle = '#16181c';
    ctx.fillRect(0, 0, W, H);
    // Subtle radial sidewall mold ribs
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 66, cy + Math.sin(a) * 66);
      ctx.lineTo(cx + Math.cos(a) * 118, cy + Math.sin(a) * 118);
      ctx.stroke();
    }
    // Broken compound stripe arcs so rotation is crystal clear
    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 10;
    for (let i = 0; i < 3; i++) {
      const a0 = i * ((Math.PI * 2) / 3) + 0.16;
      const a1 = a0 + (Math.PI * 2) / 3 - 0.34;
      ctx.beginPath();
      ctx.arc(cx, cy, 94, a0, a1);
      ctx.stroke();
    }
    // Inner bead ring
    ctx.strokeStyle = 'rgba(220,226,236,0.18)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, 72, 0, Math.PI * 2);
    ctx.stroke();
  }, 1, 1, true));

  const sidewallMats = {
    red: markShared(makeStdMat(0xffffff, 0.82, 0.05, { map: makeSidewallTex('#e3261b') })),
    yellow: markShared(makeStdMat(0xffffff, 0.82, 0.05, { map: makeSidewallTex('#f5c518') })),
    white: markShared(makeStdMat(0xffffff, 0.82, 0.05, { map: makeSidewallTex('#e8ecf2') })),
    gray: markShared(makeStdMat(0xffffff, 0.85, 0.04, { map: makeSidewallTex('#5d6470') })),
  };

  // Unit-length airfoil-flattened strut geometry along +Y (len = 1, centered at origin)
  const unitStrutGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 8, 1);
  unitStrutGeo.scale(1.35, 1, 0.62);
  markShared(unitStrutGeo);

  const sharedMats = {
    carbon: markShared(makeStdMat(0xffffff, 0.44, 0.24, {
      map: carbonMap,
      bumpMap: carbonBump,
      bumpScale: 0.004,
    })),
    tire: markShared(makeStdMat(0xffffff, 0.86, 0.04, {
      map: tireMap,
      bumpMap: tireBump,
      bumpScale: 0.008,
      side: THREE.DoubleSide,
    })),
    rim: markShared(makeStdMat(0x8e99a8, 0.30, 0.85)),
    rimDark: markShared(makeStdMat(0x232832, 0.34, 0.72, { side: THREE.DoubleSide })),
    rotor: markShared(makeStdMat(0x8e98a6, 0.38, 0.85)),
    caliper: markShared(makeStdMat(0xd92b22, 0.35, 0.35)),
    exhaust: markShared(makeStdMat(0x7c8594, 0.28, 0.88)),
    titanium: markShared(makeStdMat(0xb6c0cc, 0.32, 0.78)),
    rainLight: markShared(new THREE.MeshStandardMaterial({
      color: 0xff2218,
      emissive: 0xff1100,
      emissiveIntensity: 2.2,
      roughness: 0.25,
    })),
    glass: markShared(new THREE.MeshPhysicalMaterial({
      color: 0x0d1624,
      roughness: 0.08,
      metalness: 0.2,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
    })),
    aeroscreen: markShared(new THREE.MeshPhysicalMaterial({
      color: 0xcbe4ff,
      roughness: 0.06,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
    })),
  };

  _shared = {
    carbonMap,
    carbonBump,
    tireMap,
    tireBump,
    sidewallMats,
    unitStrutGeo,
    mats: sharedMats,
  };
  return _shared;
}

export function makeNumberDecalMaterial(num, bgColor) {
  if (typeof document === 'undefined') {
    return makeStdMat(colorLuma(bgColor) > 0.45 ? 0x11151d : 0xf6f8fc, 0.35, 0.1, {
      transparent: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
  }
  const lightBg = colorLuma(bgColor) > 0.45;
  const textFill = lightBg ? '#10141c' : '#f8fafc';
  const outline = lightBg ? 'rgba(255,255,255,0.65)' : 'rgba(10,12,18,0.75)';
  const tex = makeCanvasTexture(128, 128, (ctx, W, H) => {
    ctx.clearRect(0, 0, W, H);
    ctx.font = 'italic 900 78px "Titillium Web", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 12;
    const txt = String(num ?? 7);
    ctx.strokeText(txt, W * 0.5, H * 0.54);
    ctx.fillStyle = textFill;
    ctx.fillText(txt, W * 0.5, H * 0.54);
  }, 1, 1, true);
  if (tex) {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  return new THREE.MeshStandardMaterial({
    map: tex,
    transparent: true,
    roughness: 0.32,
    metalness: 0.08,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
}

/* ---------- Pure-Math Sculpted Geometry Helpers ---------- */
/**
 * Loft an indexed closed hull along X from ordered cross-section stations.
 * Each station: { x, pts: [[y, z], ...] } with identical ring length K >= 3,
 * ordered clockwise when viewed from +X toward -X (top -> +Z -> bottom -> -Z).
 */
function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    (2 * p1)
    + (-p0 + p2) * t
    + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
    + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

export function subdivideStations(stations, steps) {
  const n = stations.length;
  if (n < 3 || steps <= 1) return stations;
  const K = stations[0].pts.length;
  const out = [];
  for (let i = 0; i < n - 1; i++) {
    const s0 = stations[Math.max(0, i - 1)];
    const s1 = stations[i];
    const s2 = stations[i + 1];
    const s3 = stations[Math.min(n - 1, i + 2)];
    for (let j = 0; j < steps; j++) {
      const t = j / steps;
      const x = catmullRom(s0.x, s1.x, s2.x, s3.x, t);
      const pts = new Array(K);
      for (let k = 0; k < K; k++) {
        pts[k] = [
          catmullRom(s0.pts[k][0], s1.pts[k][0], s2.pts[k][0], s3.pts[k][0], t),
          catmullRom(s0.pts[k][1], s1.pts[k][1], s2.pts[k][1], s3.pts[k][1], t),
        ];
      }
      out.push({ x, pts });
    }
  }
  out.push(stations[n - 1]);
  return out;
}

export function addRoundedEnds(stations, rearDrop = 0, frontDrop = 0) {
  const shrinkRing = (st, x, scaleY, scaleZ) => {
    const K = st.pts.length;
    let cy = 0, cz = 0;
    for (let k = 0; k < K; k++) { cy += st.pts[k][0]; cz += st.pts[k][1]; }
    cy /= K; cz /= K;
    return {
      x,
      pts: st.pts.map(([y, z]) => [cy + (y - cy) * scaleY, cz + (z - cz) * scaleZ]),
    };
  };
  const out = [];
  if (rearDrop > 0) {
    const first = stations[0];
    out.push(shrinkRing(first, first.x - rearDrop, 0.35, 0.45));
    out.push(shrinkRing(first, first.x - rearDrop * 0.45, 0.78, 0.84));
  }
  for (const s of stations) out.push(s);
  if (frontDrop > 0) {
    const last = stations[stations.length - 1];
    out.push(shrinkRing(last, last.x + frontDrop * 0.45, 0.78, 0.84));
    out.push(shrinkRing(last, last.x + frontDrop, 0.35, 0.45));
  }
  return out;
}

export function buildLoftedHull(stations, opts = {}) {
  const smoothSteps = opts.smooth || 0;
  if (smoothSteps > 1 && stations.length >= 3) {
    stations = subdivideStations(stations, smoothSteps);
  }
  const capFront = opts.capFront !== false;
  const capRear = opts.capRear !== false;
  const S = stations.length;
  const K = stations[0].pts.length;
  const ringVerts = S * K;
  const extraCaps = (capFront ? K + 1 : 0) + (capRear ? K + 1 : 0);
  const totalV = ringVerts + extraCaps;

  const pos = new Float32Array(totalV * 3);
  const uv = new Float32Array(totalV * 2);
  const indices = [];

  const xMin = stations[0].x;
  const xSpan = Math.max(1e-5, stations[S - 1].x - xMin);

  for (let s = 0; s < S; s++) {
    const st = stations[s];
    const u = (st.x - xMin) / xSpan;
    for (let k = 0; k < K; k++) {
      const idx = s * K + k;
      const [y, z] = st.pts[k];
      pos[idx * 3] = st.x;
      pos[idx * 3 + 1] = y;
      pos[idx * 3 + 2] = z;
      uv[idx * 2] = u;
      uv[idx * 2 + 1] = k / K;
    }
  }

  const cutouts = opts.cutouts || null;
  const inCutout = (i0, i1, i2, i3) => {
    if (!cutouts) return false;
    const cx = (pos[i0 * 3] + pos[i1 * 3] + pos[i2 * 3] + pos[i3 * 3]) * 0.25;
    const cy = (pos[i0 * 3 + 1] + pos[i1 * 3 + 1] + pos[i2 * 3 + 1] + pos[i3 * 3 + 1]) * 0.25;
    const cz = (pos[i0 * 3 + 2] + pos[i1 * 3 + 2] + pos[i2 * 3 + 2] + pos[i3 * 3 + 2]) * 0.25;
    for (let c = 0; c < cutouts.length; c++) {
      const b = cutouts[c];
      const az = b.mirrorZ ? Math.abs(cz) : cz;
      if (cx >= b.xMin && cx <= b.xMax && cy >= b.yMin && cy <= b.yMax && az >= b.zMin && az <= b.zMax) {
        return true;
      }
    }
    return false;
  };

  for (let s = 0; s < S - 1; s++) {
    for (let k = 0; k < K; k++) {
      const kn = (k + 1) % K;
      const i00 = s * K + k;
      const i01 = s * K + kn;
      const i10 = (s + 1) * K + k;
      const i11 = (s + 1) * K + kn;
      if (inCutout(i00, i01, i10, i11)) continue;
      indices.push(i00, i01, i11);
      indices.push(i00, i11, i10);
    }
  }

  let vCursor = ringVerts;
  const addCap = (st, dirSign) => {
    let cy = 0, cz = 0;
    for (let k = 0; k < K; k++) {
      cy += st.pts[k][0];
      cz += st.pts[k][1];
    }
    cy /= K;
    cz /= K;
    const centerIdx = vCursor++;
    pos[centerIdx * 3] = st.x;
    pos[centerIdx * 3 + 1] = cy;
    pos[centerIdx * 3 + 2] = cz;
    uv[centerIdx * 2] = 0.5;
    uv[centerIdx * 2 + 1] = 0.5;

    const rimStart = vCursor;
    for (let k = 0; k < K; k++) {
      const [y, z] = st.pts[k];
      const vi = vCursor++;
      pos[vi * 3] = st.x;
      pos[vi * 3 + 1] = y;
      pos[vi * 3 + 2] = z;
      uv[vi * 2] = 0.5 + z * 0.5;
      uv[vi * 2 + 1] = 0.5 + y * 0.5;
    }
    for (let k = 0; k < K; k++) {
      const kn = (k + 1) % K;
      if (dirSign > 0) indices.push(centerIdx, rimStart + k, rimStart + kn);
      else indices.push(centerIdx, rimStart + kn, rimStart + k);
    }
  };

  if (capFront) addCap(stations[0], -1);
  if (capRear) addCap(stations[S - 1], 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Helper to generate an oval/superellipse/chamfered cross-section ring of K points
 * ordered clockwise looking from +X toward -X: top -> +Z -> bottom -> -Z.
 */
export function makeFacetedRing(yBot, yTop, hwBot, hwTop, cz = 0, shoulderFrac = 0.72, topCrown = 0.06) {
  const h = yTop - yBot;
  const yMid = yBot + h * shoulderFrac;
  const yLow = yBot + h * 0.20;
  const yCrown = yTop + h * topCrown;
  return [
    [yCrown, cz],
    [yTop, cz + hwTop * 0.68],
    [yMid, cz + hwTop],
    [yLow, cz + hwBot],
    [yBot, cz],
    [yLow, cz - hwBot],
    [yMid, cz - hwTop],
    [yTop, cz - hwTop * 0.68],
  ];
}

/**
 * Smooth 24-point superellipse automotive cross-section ring (same clockwise winding as makeFacetedRing).
 * v=0 is top center (+Y), v=0.25 is right shoulder (+Z), v=0.5 is bottom (-Y), v=0.75 is left shoulder (-Z).
 */
export function makeSmoothRing(yBot, yTop, hwBot, hwTop, cz = 0, opts = {}) {
  const K = opts.segments || 24;
  const shoulder = opts.shoulder ?? 0.56;
  const power = opts.power ?? 2.8;
  const crown = opts.crown ?? 0.04;
  const h = Math.max(1e-5, yTop - yBot);
  const yMid = yBot + h * shoulder;
  const hUp = (yTop + h * crown) - yMid;
  const hDn = yMid - yBot;
  const exp = 2 / power;
  const pts = new Array(K);
  for (let k = 0; k < K; k++) {
    const a = (k / K) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const sc = Math.sign(ca) * Math.pow(Math.abs(ca), exp);
    const ss = Math.sign(sa) * Math.pow(Math.abs(sa), exp);
    const y = sc >= 0 ? yMid + sc * hUp : yMid + sc * hDn;
    // Blend smoothly between hwTop above shoulder and hwBot below shoulder
    const tW = Math.max(0, Math.min(1, (y - yBot) / h));
    const hw = hwBot + (hwTop - hwBot) * Math.pow(tW, 0.65);
    pts[k] = [y, cz + ss * hw];
  }
  return pts;
}

function sampleRing(pts, v) {
  const K = pts.length;
  const vf = (((v % 1) + 1) % 1) * K;
  const i0 = Math.floor(vf) % K;
  const i1 = (i0 + 1) % K;
  const f = vf - Math.floor(vf);
  return [
    pts[i0][0] + (pts[i1][0] - pts[i0][0]) * f,
    pts[i0][1] + (pts[i1][1] - pts[i0][1]) * f,
  ];
}

function sampleHullPoint(stations, x, v) {
  const S = stations.length;
  if (x <= stations[0].x) {
    const [y, z] = sampleRing(stations[0].pts, v);
    return [stations[0].x, y, z];
  }
  if (x >= stations[S - 1].x) {
    const [y, z] = sampleRing(stations[S - 1].pts, v);
    return [stations[S - 1].x, y, z];
  }
  let lo = 0, hi = S - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (stations[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const s0 = stations[lo];
  const s1 = stations[hi];
  const t = (x - s0.x) / Math.max(1e-6, s1.x - s0.x);
  const p0 = sampleRing(s0.pts, v);
  const p1 = sampleRing(s1.pts, v);
  return [x, p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t];
}

/**
 * Generates a curved surface patch that conforms 100% mathematically to a lofted hull.
 * Zero clipping, zero protruding box corners, guaranteed outward normals.
 */
export function buildSurfacePatch(stations, x0, x1, v0Fn, v1Fn, opts = {}) {
  const smoothSt = opts.smooth > 1 ? subdivideStations(stations, opts.smooth) : stations;
  const nu = opts.nu || 10;
  const nv = opts.nv || 8;
  const offset = opts.offset ?? 0.002;
  const v0Eval = typeof v0Fn === 'function' ? v0Fn : () => v0Fn;
  const v1Eval = typeof v1Fn === 'function' ? v1Fn : () => v1Fn;

  const xMin = Math.min(x0, x1);
  const xMax = Math.max(x0, x1);
  const dx = Math.max(1e-4, (xMax - xMin) / (nu * 4));
  const dv = 1 / 128;

  const verts = (nu + 1) * (nv + 1);
  const pos = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const indices = [];

  for (let iu = 0; iu <= nu; iu++) {
    const tu = iu / nu;
    const x = xMin + (xMax - xMin) * tu;
    const va = v0Eval(tu);
    const vb = v1Eval(tu);
    const vStart = Math.min(va, vb);
    const vEnd = Math.max(va, vb);
    for (let iv = 0; iv <= nv; iv++) {
      const tv = iv / nv;
      const v = vStart + (vEnd - vStart) * tv;
      const p = sampleHullPoint(smoothSt, x, v);
      const px1 = sampleHullPoint(smoothSt, Math.min(smoothSt[smoothSt.length - 1].x, x + dx), v);
      const px0 = sampleHullPoint(smoothSt, Math.max(smoothSt[0].x, x - dx), v);
      const pv1 = sampleHullPoint(smoothSt, x, v + dv);
      const pv0 = sampleHullPoint(smoothSt, x, v - dv);
      const ux = px1[0] - px0[0], uy = px1[1] - px0[1], uz = px1[2] - px0[2];
      const vx = pv1[0] - pv0[0], vy = pv1[1] - pv0[1], vz = pv1[2] - pv0[2];
      // Outward normal = (dP/dv) x (dP/du)
      let nx = vy * uz - vz * uy;
      let ny = vz * ux - vx * uz;
      let nz = vx * uy - vy * ux;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;

      const idx = iu * (nv + 1) + iv;
      pos[idx * 3]     = p[0] + nx * offset;
      pos[idx * 3 + 1] = p[1] + ny * offset;
      pos[idx * 3 + 2] = p[2] + nz * offset;
      uv[idx * 2] = tu;
      uv[idx * 2 + 1] = tv;
    }
  }

  for (let iu = 0; iu < nu; iu++) {
    for (let iv = 0; iv < nv; iv++) {
      const i00 = iu * (nv + 1) + iv;
      const i01 = iu * (nv + 1) + (iv + 1);
      const i10 = (iu + 1) * (nv + 1) + iv;
      const i11 = (iu + 1) * (nv + 1) + (iv + 1);
      indices.push(i00, i01, i11);
      indices.push(i00, i11, i10);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function addConformalGlass(group, stations, x0, x1, v0Fn, v1Fn, L, opts = {}) {
  const smooth = opts.smooth ?? 3;
  const nu = opts.nu ?? 12;
  const nv = opts.nv ?? 10;
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: opts.color ?? 0x0b1018,
    roughness: 0.05,
    metalness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(
    buildSurfacePatch(stations, x0, x1, v0Fn, v1Fn, { smooth, nu, nv, offset: L * (opts.offsetFrac ?? 0.0022) }),
    glassMat
  );
  group.add(mesh);
  return mesh;
}

export function addConformalLight(group, stations, x0, x1, v0Fn, v1Fn, L, opts = {}) {
  const isTail = opts.type === 'tail';
  const style = opts.style || (isTail ? 'tail-blade' : 'gt');
  const smooth = opts.smooth ?? 3;
  const nu = opts.nu ?? 12;
  const nv = opts.nv ?? 8;
  const v0Eval = typeof v0Fn === 'function' ? v0Fn : () => v0Fn;
  const v1Eval = typeof v1Fn === 'function' ? v1Fn : () => v1Fn;

  // 1. Opaque dark contoured optical housing flush on curved bodywork
  const bucketMat = new THREE.MeshStandardMaterial({
    color: isTail ? 0x140609 : 0x090b10,
    roughness: 0.30,
    metalness: 0.42,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  group.add(new THREE.Mesh(
    buildSurfacePatch(stations, x0, x1, v0Eval, v1Eval, { smooth, nu, nv, offset: L * 0.0014 }),
    bucketMat
  ));

  // Helper to emit a sub-strip inside the contoured light housing (u in [0..1], f0..f1 in [0..1] across width)
  const ledMat = new THREE.MeshStandardMaterial({
    color: isTail ? 0xff2222 : (opts.drlColor ?? 0xf4f9ff),
    emissive: isTail ? 0xff1010 : (opts.drlEmissive ?? 0xdbeeff),
    emissiveIntensity: opts.intensity ?? (isTail ? 2.4 : 2.8),
    roughness: 0.10,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const accentMat = opts.accentEmissive ? new THREE.MeshStandardMaterial({
    color: opts.accentColor ?? 0xfff5d6,
    emissive: opts.accentEmissive,
    emissiveIntensity: (opts.intensity ?? 2.6) * 0.95,
    roughness: 0.10,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  }) : ledMat;

  const xSpan = x1 - x0;
  const isRight = (v0Eval(0.5) + v1Eval(0.5)) >= 0;
  const addSub = (u0, u1, f0, f1, mat = ledMat, off = 0.0025) => {
    const sx0 = x0 + xSpan * u0;
    const sx1 = x0 + xSpan * u1;
    const sv0 = t => {
      const tu = u0 + (u1 - u0) * t;
      const a = v0Eval(tu), b = v1Eval(tu);
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const ff0 = isRight ? f0 : (1 - f1);
      return lo + (hi - lo) * ff0;
    };
    const sv1 = t => {
      const tu = u0 + (u1 - u0) * t;
      const a = v0Eval(tu), b = v1Eval(tu);
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const ff1 = isRight ? f1 : (1 - f0);
      return lo + (hi - lo) * ff1;
    };
    group.add(new THREE.Mesh(
      buildSurfacePatch(stations, sx0, sx1, sv0, sv1, { smooth, nu: 6, nv: 4, offset: L * off }),
      mat
    ));
  };

  // 2. Stylized internal LED DRL / projector / tail-blade optics
  if (style === 'gt') {
    // Swept GT3 L-blade DRL along outer/lower edge + twin inner endurance projector pods
    addSub(0.08, 0.90, 0.72, 0.90, ledMat);
    addSub(0.76, 0.92, 0.14, 0.88, ledMat);
    addSub(0.24, 0.44, 0.24, 0.56, accentMat);
    addSub(0.50, 0.70, 0.26, 0.58, accentMat);
  } else if (style === 'proto') {
    // Endurance LMP dual-lens vertical stack + angled outer DRL slash
    addSub(0.10, 0.88, 0.76, 0.92, ledMat);
    addSub(0.18, 0.46, 0.22, 0.62, accentMat);
    addSub(0.54, 0.82, 0.22, 0.62, accentMat);
  } else if (style === 'hyper') {
    // Aggressive LMH razor-thin horizontal fang blade + side claw ticks
    addSub(0.12, 0.92, 0.66, 0.86, ledMat);
    addSub(0.68, 0.86, 0.14, 0.72, ledMat);
    addSub(0.32, 0.52, 0.20, 0.46, accentMat);
  } else if (style === 'stock') {
    // Next-Gen Cup angry squint-brow DRL + dual inner projector eyes
    addSub(0.12, 0.88, 0.12, 0.30, ledMat);
    addSub(0.26, 0.48, 0.44, 0.76, accentMat);
    addSub(0.56, 0.78, 0.44, 0.76, accentMat);
  } else if (style === 'truck') {
    // Bold pickup C-clamp DRL perimeter + center twin LED bar
    addSub(0.10, 0.90, 0.76, 0.92, ledMat);
    addSub(0.10, 0.28, 0.14, 0.90, ledMat);
    addSub(0.72, 0.90, 0.14, 0.90, ledMat);
    addSub(0.36, 0.64, 0.32, 0.60, accentMat);
  } else if (style === 'tail-dual') {
    // Sculpted dual glowing red LED rings/stripes (GT / Stock)
    addSub(0.16, 0.84, 0.14, 0.34, ledMat);
    addSub(0.16, 0.84, 0.62, 0.84, ledMat);
  } else if (style === 'tail-c') {
    // C-bracket rear LED signature (Truck)
    addSub(0.14, 0.86, 0.14, 0.34, ledMat);
    addSub(0.14, 0.86, 0.66, 0.86, ledMat);
    addSub(0.14, 0.34, 0.14, 0.86, ledMat);
  } else {
    // Razor-thin single LED tail blade
    addSub(0.14, 0.86, 0.34, 0.66, ledMat);
  }

  // 3. Flush clearcoated translucent glass lens covering the contoured housing seamlessly
  const lensMat = new THREE.MeshPhysicalMaterial({
    color: isTail ? 0x5c060a : (opts.lensTint ?? 0xe8f5ff),
    roughness: 0.04,
    metalness: 0.10,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    transparent: true,
    opacity: isTail ? 0.40 : 0.28,
    depthWrite: false,
  });
  group.add(new THREE.Mesh(
    buildSurfacePatch(stations, x0, x1, v0Eval, v1Eval, { smooth, nu, nv, offset: L * 0.0038 }),
    lensMat
  ));
}

export function addSmoothWheelWells(group, xF, xR, zOuter, rF, rR, wellW, linerMat) {
  const corners = [
    { x: xF, r: rF, sgn:  1 },
    { x: xF, r: rF, sgn: -1 },
    { x: xR, r: rR, sgn:  1 },
    { x: xR, r: rR, sgn: -1 },
  ];
  for (const c of corners) {
    const wellGeo = new THREE.CylinderGeometry(c.r * 1.12, c.r * 1.12, wellW, 20);
    wellGeo.rotateX(Math.PI / 2);
    const well = new THREE.Mesh(wellGeo, linerMat);
    well.position.set(c.x, c.r * 1.0, c.sgn * (zOuter - wellW * 0.62));
    group.add(well);
  }
}

/**
 * Lofted cambered airfoil wing blade along Z span (-span/2 .. +span/2).
 * Built with stations along Z mapped into buildLoftedHull-style ring or direct indexed buffer.
 */
export function buildWingBladeGeo(span, chordRoot, chordTip, thick, sweep = 0, camber = 0.08, aoa = 0.08, dihedral = 0) {
  const spanSegs = 8;
  const profPts = 10;
  const S = spanSegs + 1;
  const ringVerts = S * profPts;
  const capVerts = 2 * (profPts + 1);
  const pos = new Float32Array((ringVerts + capVerts) * 3);
  const uv = new Float32Array((ringVerts + capVerts) * 2);
  const indices = [];

  for (let s = 0; s < S; s++) {
    const frac = s / spanSegs; // 0..1 across -span/2 .. +span/2
    const z = (frac - 0.5) * span;
    const tAbs = Math.abs(frac - 0.5) * 2; // 0 at center, 1 at tip
    const chord = chordRoot + (chordTip - chordRoot) * tAbs;
    const xOff = -sweep * tAbs;
    const yOff = dihedral * tAbs;
    const cosA = Math.cos(aoa), sinA = Math.sin(aoa);

    // Closed airfoil loop ordered counter-clockwise when viewed from +Z toward -Z
    for (let k = 0; k < profPts; k++) {
      const ang = (k / profPts) * Math.PI * 2;
      const uChord = 0.5 * (1 + Math.cos(ang)); // 1 at LE (+X), 0 at TE (-X)
      const lx = (uChord - 0.5) * chord;
      const halfT = thick * 0.5 * Math.sin(uChord * Math.PI);
      const yCamber = camber * chord * Math.sin(uChord * Math.PI);
      const ly = yCamber + (Math.sin(ang) >= 0 ? halfT : -halfT);
      const rx = lx * cosA - ly * sinA + xOff;
      const ry = lx * sinA + ly * cosA + yOff;
      const idx = s * profPts + k;
      pos[idx * 3] = rx;
      pos[idx * 3 + 1] = ry;
      pos[idx * 3 + 2] = z;
      uv[idx * 2] = uChord;
      uv[idx * 2 + 1] = frac;
    }
  }

  for (let s = 0; s < S - 1; s++) {
    for (let k = 0; k < profPts; k++) {
      const kn = (k + 1) % profPts;
      const i00 = s * profPts + k;
      const i01 = s * profPts + kn;
      const i10 = (s + 1) * profPts + k;
      const i11 = (s + 1) * profPts + kn;
      indices.push(i00, i01, i11);
      indices.push(i00, i11, i10);
    }
  }

  // Seal both airfoil tips so narrower flaps and beam wings are watertight
  let vCursor = ringVerts;
  const addTipCap = (sIdx, dirZ) => {
    let cx = 0, cy = 0;
    const cz = pos[(sIdx * profPts) * 3 + 2];
    for (let k = 0; k < profPts; k++) {
      const src = (sIdx * profPts + k) * 3;
      cx += pos[src];
      cy += pos[src + 1];
    }
    cx /= profPts;
    cy /= profPts;
    const cIdx = vCursor++;
    pos[cIdx * 3] = cx; pos[cIdx * 3 + 1] = cy; pos[cIdx * 3 + 2] = cz;
    uv[cIdx * 2] = 0.5; uv[cIdx * 2 + 1] = 0.5;
    const rimStart = vCursor;
    for (let k = 0; k < profPts; k++) {
      const src = (sIdx * profPts + k) * 3;
      const vi = vCursor++;
      pos[vi * 3] = pos[src]; pos[vi * 3 + 1] = pos[src + 1]; pos[vi * 3 + 2] = cz;
      uv[vi * 2] = 0.5; uv[vi * 2 + 1] = 0.5;
    }
    for (let k = 0; k < profPts; k++) {
      const kn = (k + 1) % profPts;
      if (dirZ > 0) indices.push(cIdx, rimStart + k, rimStart + kn);
      else indices.push(cIdx, rimStart + kn, rimStart + k);
    }
  };
  addTipCap(0, -1);
  addTipCap(S - 1, 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build a beveled 2D profile extruded along Z (centered on Z = 0).
 * shapePts: [[x, y], ...] in car XY plane.
 */
export function buildExtrudedPlateGeo(shapePts, thickness, bevel = 0) {
  const shape = new THREE.Shape();
  shape.moveTo(shapePts[0][0], shapePts[0][1]);
  for (let i = 1; i < shapePts.length; i++) shape.lineTo(shapePts[i][0], shapePts[i][1]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 6,
  });
  geo.translate(0, 0, -thickness * 0.5);
  return geo;
}

export function makeStrut(mat, rMajor) {
  const assets = getSharedAssets();
  const mesh = setShadow(new THREE.Mesh(assets.unitStrutGeo, mat));
  mesh.scale.set(rMajor, 1, rMajor);
  return mesh;
}

export function aimStrut(mesh, pA, pB) {
  const sc = getScratch();
  sc.dir.subVectors(pB, pA);
  const len = sc.dir.length();
  if (len < 1e-6) {
    mesh.visible = false;
    return;
  }
  mesh.visible = true;
  sc.mid.addVectors(pA, pB).multiplyScalar(0.5);
  mesh.position.copy(sc.mid);
  sc.dir.multiplyScalar(1 / len);
  mesh.quaternion.setFromUnitVectors(sc.up, sc.dir);
  mesh.scale.y = len;
}

export function addPillar(group, x0, y0, z0, x1, y1, z1, radius, mat, embed = 0.06) {
  const m = makeStrut(mat, radius);
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const pA = new THREE.Vector3(x0 - dx * embed, y0 - dy * embed, z0 - dz * embed);
  const pB = new THREE.Vector3(x1 + dx * embed, y1 + dy * embed, z1 + dz * embed);
  aimStrut(m, pA, pB);
  group.add(m);
  return m;
}

export function addSmoothArch(group, points, radius, mat, tubularSegs = 24) {
  const vecs = points.map(p => new THREE.Vector3(p[0], p[1], p[2]));
  const curve = new THREE.CatmullRomCurve3(vecs);
  const geo = new THREE.TubeGeometry(curve, tubularSegs, radius, 10, false);
  const mesh = setShadow(new THREE.Mesh(geo, mat));
  group.add(mesh);
  return mesh;
}

export function addHeadlightCluster(group, x, y, z, len, h, w, rx = 0, ry = 0, rz = 0, opts = {}) {
  const drlColor = opts.drlColor ?? 0xf4f9ff;
  const drlEmissive = opts.drlEmissive ?? 0xdbeeff;
  const lensTint = opts.lensTint ?? 0xeaf6ff;
  const d = Math.min(len, h * 0.9);

  const cluster = new THREE.Group();
  cluster.position.set(x, y, z);
  if (rx || ry || rz) cluster.rotation.set(rx, ry, rz);

  // 1. Opaque dark recessed reflector bucket (sits flush inside body cutout, occludes body behind it)
  const bucketMat = new THREE.MeshStandardMaterial({
    color: 0x0b0d11,
    roughness: 0.45,
    metalness: 0.35,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  addBox(cluster, d * 0.55, h * 0.96, w * 0.96, bucketMat, -d * 0.12, 0, 0);

  // 2. Inner twin projector optics + crisp LED DRL signature strip recessed inside the bucket
  const ledMat = new THREE.MeshStandardMaterial({
    color: drlColor,
    emissive: drlEmissive,
    emissiveIntensity: opts.intensity ?? 2.3,
    roughness: 0.12,
    metalness: 0.1,
  });
  addBox(cluster, d * 0.22, h * 0.20, w * 0.84, ledMat, d * 0.14, -h * 0.22, 0);
  for (const s of [-0.23, 0.21]) {
    const proj = new THREE.Mesh(new THREE.CylinderGeometry(h * 0.20, h * 0.22, d * 0.20, 10), ledMat);
    proj.rotation.z = Math.PI / 2;
    proj.position.set(d * 0.12, h * 0.12, w * s);
    cluster.add(proj);
  }

  // 3. Ultra-thin flush clearcoated polycarbonate glass lens capping the recess
  const lensMat = new THREE.MeshPhysicalMaterial({
    color: lensTint,
    roughness: 0.05,
    metalness: 0.08,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
  });
  const lens = new THREE.Mesh(new THREE.BoxGeometry(d * 0.26, h, w), lensMat);
  lens.position.set(d * 0.24, 0, 0);
  cluster.add(lens);

  group.add(cluster);
  return cluster;
}

export function addTaillightCluster(group, x, y, z, len, h, w, rx = 0, ry = 0, rz = 0, opts = {}) {
  const d = Math.min(len, h * 0.85);
  const cluster = new THREE.Group();
  cluster.position.set(x, y, z);
  if (rx || ry || rz) cluster.rotation.set(rx, ry, rz);

  // 1. Opaque dark smoked housing flush inside rear cutout
  const bucketMat = new THREE.MeshStandardMaterial({
    color: 0x10080a,
    roughness: 0.45,
    metalness: 0.30,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  addBox(cluster, d * 0.55, h * 0.96, w * 0.96, bucketMat, d * 0.12, 0, 0);

  // 2. Crisp recessed LED light-blade signature
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0xff2626,
    emissive: 0xff1212,
    emissiveIntensity: opts.intensity ?? 2.1,
    roughness: 0.18,
    metalness: 0.1,
  });
  addBox(cluster, d * 0.22, h * 0.24, w * 0.86, ledMat, -d * 0.14, h * 0.14, 0);
  addBox(cluster, d * 0.22, h * 0.18, w * 0.72, ledMat, -d * 0.14, -h * 0.18, 0);

  // 3. Thin flush smoked ruby clearcoated glass lens cover
  const lensMat = new THREE.MeshPhysicalMaterial({
    color: 0x6b0808,
    roughness: 0.06,
    metalness: 0.10,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    transparent: true,
    opacity: 0.44,
    depthWrite: false,
  });
  const lens = new THREE.Mesh(new THREE.BoxGeometry(d * 0.26, h, w), lensMat);
  lens.position.set(-d * 0.24, 0, 0);
  cluster.add(lens);

  group.add(cluster);
  return cluster;
}

export function addBox(group, w, h, d, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = setShadow(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat));
  m.position.set(x, y, z);
  if (rx || ry || rz) m.rotation.set(rx, ry, rz);
  group.add(m);
  return m;
}

export function addCyl(group, rt, rb, h, seg, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = setShadow(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat));
  m.position.set(x, y, z);
  if (rx || ry || rz) m.rotation.set(rx, ry, rz);
  group.add(m);
  return m;
}

/* ---------- Shared Rounded Spoked Wheel & Brake Assembly ---------- */
/**
 * Build one complete wheel corner:
 * cornerAnchor -> uprightGroup (steers + translates with heave + holds brake rotor/caliper/duct)
 *   -> spinGroup (rotates around Z: Lathe tire, compound sidewall rings, rim barrel, spokes, center-lock)
 */
function buildWheelAssembly(opts) {
  const {
    r,
    w,
    x,
    z,
    sideSign, // +1 for left (+Z), -1 for right (-Z)
    isFront,
    spokes = 8,
    compound = 'red',
    openWheel = false,
    nutMat,
  } = opts;
  const assets = getSharedAssets();
  const mats = assets.mats;

  const cornerAnchor = new THREE.Group();
  cornerAnchor.name = `${isFront ? 'front' : 'rear'}-${sideSign > 0 ? 'L' : 'R'}`;
  cornerAnchor.position.set(x, r, z);

  const uprightGroup = new THREE.Group();
  cornerAnchor.add(uprightGroup);

  const spinGroup = new THREE.Group();
  uprightGroup.add(spinGroup);

  // 1. Lathe-rounded tire with strictly ascending Y profile -> outward normals
  const hw = w * 0.5;
  const rRim = r * 0.62;
  const rBead = rRim * 0.96;
  const rShoulder = r * 0.94;
  const rCrown = r * 1.0;
  const profile = [
    new THREE.Vector2(rBead, -hw * 0.94),
    new THREE.Vector2(r * 0.72, -hw * 0.99),
    new THREE.Vector2(r * 0.84, -hw),
    new THREE.Vector2(rShoulder, -hw * 0.93),
    new THREE.Vector2(rCrown * 0.992, -hw * 0.58),
    new THREE.Vector2(rCrown, 0),
    new THREE.Vector2(rCrown * 0.992, hw * 0.58),
    new THREE.Vector2(rShoulder, hw * 0.93),
    new THREE.Vector2(r * 0.84, hw),
    new THREE.Vector2(r * 0.72, hw * 0.99),
    new THREE.Vector2(rBead, hw * 0.94),
  ];
  const tireGeo = new THREE.LatheGeometry(profile, 24);
  tireGeo.rotateX(Math.PI / 2); // Lathe axis +Y -> +Z axle
  const tireMesh = setShadow(new THREE.Mesh(tireGeo, mats.tire));
  spinGroup.add(tireMesh);

  // 2. Sidewall compound ring discs (outer & inner)
  const swMat = assets.sidewallMats[compound] || assets.sidewallMats.red;
  const swGeoOuter = new THREE.RingGeometry(rRim * 1.01, r * 0.88, 24);
  const swOuter = setShadow(new THREE.Mesh(swGeoOuter, swMat), false, true);
  swOuter.position.z = sideSign * (hw * 1.008);
  if (sideSign < 0) swOuter.rotation.y = Math.PI;
  spinGroup.add(swOuter);

  const swInner = setShadow(new THREE.Mesh(swGeoOuter.clone(), swMat), false, true);
  swInner.position.z = -sideSign * (hw * 1.008);
  if (sideSign > 0) swInner.rotation.y = Math.PI;
  spinGroup.add(swInner);

  // 3. Sealed rim barrel, solid inner wheel dish & outer/inner lips (zero see-through)
  const rimBarrelGeo = new THREE.CylinderGeometry(rRim, rRim, w * 0.96, 18, 1, true);
  rimBarrelGeo.rotateX(Math.PI / 2);
  const rimBarrel = setShadow(new THREE.Mesh(rimBarrelGeo, mats.rimDark), true, true);
  spinGroup.add(rimBarrel);

  // Solid recessed inner wheel drum/backplate behind the brake rotor
  const innerDrum = addCyl(spinGroup, rRim * 0.99, rRim * 0.99, w * 0.08, 18, mats.rimDark, 0, 0, -sideSign * (hw * 0.36), Math.PI / 2, 0, 0);
  innerDrum.castShadow = false;

  const lipGeo = new THREE.TorusGeometry(rRim * 0.98, Math.max(0.004, r * 0.035), 6, 18);
  const lipMesh = new THREE.Mesh(lipGeo, mats.rim);
  lipMesh.position.z = sideSign * (hw * 0.44);
  spinGroup.add(lipMesh);

  const innerLip = new THREE.Mesh(lipGeo.clone(), mats.rimDark);
  innerLip.position.z = -sideSign * (hw * 0.44);
  spinGroup.add(innerLip);

  // 4. Center hub + radial spokes + center-lock nut
  const hubZ = sideSign * (hw * 0.24);
  const hubMesh = addCyl(spinGroup, rRim * 0.34, rRim * 0.38, w * 0.34, 12, mats.rim, 0, 0, hubZ, Math.PI / 2, 0, 0);
  hubMesh.castShadow = false;

  const spokeLen = rRim * 0.86;
  const spokeThick = Math.max(0.0025, r * 0.055);
  const spokeDepth = Math.max(0.004, w * 0.09);
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2;
    const sp = new THREE.Mesh(new THREE.BoxGeometry(spokeLen, spokeThick, spokeDepth), mats.rim);
    sp.position.set(Math.cos(a) * spokeLen * 0.45, Math.sin(a) * spokeLen * 0.45, sideSign * (hw * 0.33));
    sp.rotation.z = a;
    spinGroup.add(sp);
  }

  const nut = addCyl(
    spinGroup,
    rRim * 0.16,
    rRim * 0.19,
    w * 0.18,
    6,
    nutMat || mats.caliper,
    0,
    0,
    sideSign * (hw * 0.44),
    Math.PI / 2,
    0,
    0
  );
  nut.castShadow = false;

  // 5. Stationary brake rotor + caliper + open-wheel brake duct (attached to uprightGroup, NOT spinGroup)
  const rotor = addCyl(uprightGroup, r * 0.43, r * 0.43, w * 0.12, 16, mats.rotor, 0, 0, -sideSign * (hw * 0.12), Math.PI / 2, 0, 0);
  rotor.castShadow = false;
  const caliper = new THREE.Mesh(new THREE.BoxGeometry(r * 0.24, r * 0.34, w * 0.22), mats.caliper);
  caliper.position.set(isFront ? -r * 0.34 : r * 0.34, r * 0.08, -sideSign * (hw * 0.14));
  uprightGroup.add(caliper);

  if (openWheel) {
    const duct = setShadow(new THREE.Mesh(new THREE.BoxGeometry(r * 0.56, r * 0.62, w * 0.22), mats.carbon));
    duct.position.set(r * 0.08, 0, -sideSign * (hw * 0.62));
    uprightGroup.add(duct);
  }

  return {
    cornerAnchor,
    uprightGroup,
    spinGroup,
    r,
    w,
    baseY: r,
    sideSign,
    isFront,
    spinAngle: 0,
  };
}

export function addStandardWheels(group, xF, xR, zOff, rF, rR, wF, wR, opts = {}) {
  const { spokes = 6, compound = 'gray', openWheel = false, nutMat } = opts;
  const frontWheels = [];
  const wheels = [];
  const corners = [
    { x: xF, r: rF, w: wF, sideSign: 1, isFront: true },
    { x: xF, r: rF, w: wF, sideSign: -1, isFront: true },
    { x: xR, r: rR, w: wR, sideSign: 1, isFront: false },
    { x: xR, r: rR, w: wR, sideSign: -1, isFront: false },
  ];
  for (const c of corners) {
    const wa = buildWheelAssembly({
      r: c.r,
      w: c.w,
      x: c.x,
      z: c.sideSign * zOff,
      sideSign: c.sideSign,
      isFront: c.isFront,
      spokes,
      compound,
      openWheel,
      nutMat,
    });
    group.add(wa.cornerAnchor);
    wheels.push(wa);
    if (c.isFront) frontWheels.push(wa.uprightGroup);
  }
  return { wheels, frontWheels };
}

export function addWheelArches(group, xF, xR, zOuter, rF, rR, archThick, archMat, linerMat) {
  const corners = [
    { x: xF, r: rF, sgn:  1 },
    { x: xF, r: rF, sgn: -1 },
    { x: xR, r: rR, sgn:  1 },
    { x: xR, r: rR, sgn: -1 },
  ];
  for (const c of corners) {
    // Dark recessed wheel-well cavity inboard of the tire
    const wellGeo = new THREE.CylinderGeometry(c.r * 1.09, c.r * 1.09, archThick * 1.15, 14);
    wellGeo.rotateX(Math.PI / 2);
    const well = new THREE.Mesh(wellGeo, linerMat);
    well.position.set(c.x, c.r * 0.98, c.sgn * (zOuter - archThick * 0.92));
    group.add(well);

    // Subtle low-profile fender arch lip hugging the tire (never pokes above hood line)
    const rIn = c.r * 1.05;
    const rOut = c.r * 1.16;
    const segs = 8;
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI;
      pts.push([Math.cos(a) * rOut, Math.sin(a) * rOut]);
    }
    for (let i = segs; i >= 0; i--) {
      const a = (i / segs) * Math.PI;
      pts.push([Math.cos(a) * rIn, Math.sin(a) * rIn]);
    }
    const archGeo = buildExtrudedPlateGeo(pts, archThick * 0.26, 0);
    const arch = setShadow(new THREE.Mesh(archGeo, archMat));
    arch.position.set(c.x, c.r * 0.96, c.sgn * (zOuter - archThick * 0.14));
    group.add(arch);
  }
}

/* ---------- Brake Lights & Boost Plume ---------- */
export function addBrakeLights(group, xRear, y, zOff, L) {
  const blGroup = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xff2222,
    emissive: 0xff1100,
    emissiveIntensity: 3.4,
    roughness: 0.2,
  });
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0xff2818,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  const s = Math.max(0.025, L * 0.052);
  for (const sgn of [-1, 1]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(s * 0.65, s * 0.72, s * 1.6), mat);
    m.position.set(xRear, y, sgn * zOff);
    blGroup.add(m);
    const gl = new THREE.Mesh(new THREE.SphereGeometry(s * 1.15, 8, 6), glowMat);
    gl.position.set(xRear - s * 0.45, y, sgn * zOff);
    blGroup.add(gl);
  }
  blGroup.visible = false;
  group.add(blGroup);
  return blGroup;
}

export function addBoostMesh(group, xRear, y, L, W) {
  const geo = new THREE.ConeGeometry(W * 0.14, L * 0.72, 8);
  geo.rotateZ(Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x35c27a,
    transparent: true,
    opacity: 0.76,
    depthWrite: false,
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.set(xRear - L * 0.36, y, 0);
  m.visible = false;
  group.add(m);
  return m;
}


/* ---------- Part-Shaped Debris Geometries ---------- */
const _debrisGeoCache = new Map();

function _markSharedGeo(geo) {
  geo.userData = geo.userData || {};
  geo.userData.shared = true;
  return geo;
}

export function buildDebrisGeometry(kind = 'carbon') {
  const k = String(kind || 'carbon');
  if (_debrisGeoCache.has(k)) return _debrisGeoCache.get(k);

  let geo;
  if (k === 'wing') {
    geo = buildWingBladeGeo(0.95, 0.28, 0.18, 0.035, 0.10, 0.06, 0.05, 0);
  } else if (k === 'endplate') {
    const pos = new Float32Array([
      -0.22, -0.14, -0.02,   0.26, -0.14, -0.02,   0.18,  0.16, -0.02,  -0.16,  0.14, -0.02,
      -0.22, -0.14,  0.02,   0.26, -0.14,  0.02,   0.18,  0.16,  0.02,  -0.16,  0.14,  0.02,
    ]);
    const idx = [
      0, 2, 1, 0, 3, 2,  4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,  1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6,  3, 0, 4, 3, 4, 7,
    ];
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
  } else if (k === 'wishbone') {
    geo = new THREE.CylinderGeometry(0.028, 0.028, 0.72, 6);
    geo.rotateZ(Math.PI / 2);
  } else if (k === 'wheel') {
    geo = new THREE.CylinderGeometry(0.30, 0.30, 0.24, 12);
    geo.rotateX(Math.PI / 2);
  } else if (k === 'body') {
    const pos = new Float32Array([
      -0.24, -0.02, -0.14,   0.24,  0.02, -0.12,   0.20,  0.08,  0.14,  -0.22,  0.04,  0.12,
      -0.24, -0.05, -0.14,   0.24, -0.01, -0.12,   0.20,  0.05,  0.14,  -0.22,  0.01,  0.12,
    ]);
    const idx = [
      0, 1, 2, 0, 2, 3,  4, 6, 5, 4, 7, 6,
      0, 4, 5, 0, 5, 1,  1, 5, 6, 1, 6, 2,
      2, 6, 7, 2, 7, 3,  3, 7, 4, 3, 4, 0,
    ];
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
  } else if (k === 'rubber') {
    geo = new THREE.SphereGeometry(0.08, 5, 4);
  } else {
    // 'carbon' splinter (default)
    const pos = new Float32Array([
      -0.18, 0.0, -0.05,   0.20, 0.0, 0.0,   -0.08, 0.0, 0.07,
      -0.02, 0.025, 0.0,
    ]);
    const idx = [0, 1, 2,  0, 1, 3,  1, 2, 3,  2, 0, 3];
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
  }

  _markSharedGeo(geo);
  _debrisGeoCache.set(k, geo);
  return geo;
}

export function getDebrisGeometry(kind = 'carbon') {
  return buildDebrisGeometry(kind);
}
