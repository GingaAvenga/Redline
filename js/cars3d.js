// Procedural 3D car models: 100% mathematically generated geometry and canvas textures.
// Modular 9-slot architecture for open-wheel classes (formula, gp, indy) with articulated
// suspension, rounded spoked wheels, DRS/active-aero flap, visual wing damage, and camera anchors.
import * as THREE from 'three';
import { CAR } from './data.js';

export const OPEN_WHEEL_SLOTS = [
  'monocoque',
  'floor',
  'sidepods',
  'engineCover',
  'frontWing',
  'rearWing',
  'cockpit',
  'suspension',
  'wheels',
];

export const CAR_PART_REGISTRY = {
  formula: Object.fromEntries(OPEN_WHEEL_SLOTS.map(s => [s, {}])),
  gp: Object.fromEntries(OPEN_WHEEL_SLOTS.map(s => [s, {}])),
  indy: Object.fromEntries(OPEN_WHEEL_SLOTS.map(s => [s, {}])),
};

export function registerCarPart(kind, slot, variantId, builder) {
  if (!CAR_PART_REGISTRY[kind]) {
    CAR_PART_REGISTRY[kind] = Object.fromEntries(OPEN_WHEEL_SLOTS.map(s => [s, {}]));
  }
  if (!CAR_PART_REGISTRY[kind][slot]) CAR_PART_REGISTRY[kind][slot] = {};
  CAR_PART_REGISTRY[kind][slot][variantId] = builder;
}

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

function setShadow(obj, cast = true, recv = true) {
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

function makeStdMat(color, roughness = 0.6, metalness = 0.1, extra = null) {
  return new THREE.MeshStandardMaterial(Object.assign({ color, roughness, metalness }, extra));
}

function makePaintMat(color) {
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

function getSharedAssets() {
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

function makeNumberDecalMaterial(num, bgColor) {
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
export function buildLoftedHull(stations, opts = {}) {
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

  for (let s = 0; s < S - 1; s++) {
    for (let k = 0; k < K; k++) {
      const kn = (k + 1) % K;
      const i00 = s * K + k;
      const i01 = s * K + kn;
      const i10 = (s + 1) * K + k;
      const i11 = (s + 1) * K + kn;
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
function makeFacetedRing(yBot, yTop, hwBot, hwTop, cz = 0, shoulderFrac = 0.72, topCrown = 0.06) {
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
function buildExtrudedPlateGeo(shapePts, thickness, bevel = 0) {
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

function makeStrut(mat, rMajor) {
  const assets = getSharedAssets();
  const mesh = setShadow(new THREE.Mesh(assets.unitStrutGeo, mat));
  mesh.scale.set(rMajor, 1, rMajor);
  return mesh;
}

function aimStrut(mesh, pA, pB) {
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

function addBox(group, w, h, d, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = setShadow(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat));
  m.position.set(x, y, z);
  if (rx || ry || rz) m.rotation.set(rx, ry, rz);
  group.add(m);
  return m;
}

function addCyl(group, rt, rb, h, seg, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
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
  const swOuter = new THREE.Mesh(swGeoOuter, swMat);
  swOuter.position.z = sideSign * (hw * 1.008);
  if (sideSign < 0) swOuter.rotation.y = Math.PI;
  spinGroup.add(swOuter);

  const swInner = new THREE.Mesh(swGeoOuter.clone(), swMat);
  swInner.position.z = -sideSign * (hw * 1.008);
  if (sideSign > 0) swInner.rotation.y = Math.PI;
  spinGroup.add(swInner);

  // 3. Sealed rim barrel, solid inner wheel dish & outer/inner lips (zero see-through)
  const rimBarrelGeo = new THREE.CylinderGeometry(rRim, rRim, w * 0.96, 18, 1, true);
  rimBarrelGeo.rotateX(Math.PI / 2);
  const rimBarrel = new THREE.Mesh(rimBarrelGeo, mats.rimDark);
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

function addStandardWheels(group, xF, xR, zOff, rF, rR, wF, wR, opts = {}) {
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

/* ---------- Brake Lights & Boost Plume ---------- */
function addBrakeLights(group, xRear, y, zOff, L) {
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

function addBoostMesh(group, xRear, y, L, W) {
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

/* ---------- Open-Wheel Modular Part Builders (Default Variants) ---------- */
function openWheelMetrics(kind, L, W) {
  const isGP = kind === 'gp';
  const isIndy = kind === 'indy';
  const rF = L * 0.072;
  const rR = L * 0.076;
  const wF = W * 0.175;
  const wR = W * 0.215;
  const xF = L * 0.275;
  const xR = -L * 0.340;
  const zWheel = W * 0.415;
  return { isGP, isIndy, rF, rR, wF, wR, xF, xR, zWheel };
}

function registerDefaultOpenWheelParts() {
  for (const kind of ['formula', 'gp', 'indy']) {
    // 1. Monocoque & sloped dagger nosecone
    registerCarPart(kind, 'monocoque', 'default', ctx => {
      const { L, W, m, mat1, mat2, numMat, mats } = ctx;
      const g = new THREE.Group();
      const stations = [
        { x: -L * 0.38, pts: makeFacetedRing(L * 0.024, L * 0.080, W * 0.062, W * 0.050) },
        { x: -L * 0.22, pts: makeFacetedRing(L * 0.024, L * 0.110, W * 0.115, W * 0.098) },
        { x: -L * 0.04, pts: makeFacetedRing(L * 0.022, L * 0.112, W * 0.145, W * 0.128, 0, 0.72, 0.02) },
        { x:  L * 0.12, pts: makeFacetedRing(L * 0.025, L * 0.110, W * 0.122, W * 0.105, 0, 0.72, 0.03) },
        { x:  L * 0.27, pts: makeFacetedRing(L * 0.032, L * 0.092, W * 0.084, W * 0.068) },
        { x:  L * 0.40, pts: makeFacetedRing(L * 0.030, L * 0.062, W * 0.058, W * 0.044) },
        { x:  L * 0.50, pts: makeFacetedRing(L * 0.024, L * 0.038, W * 0.040, W * 0.028) },
      ];
      g.add(setShadow(new THREE.Mesh(buildLoftedHull(stations), mat1)));

      // Flush livery accent nose stripe (tracks exact nose upper slope)
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(L * 0.20, L * 0.0025, W * 0.044), mat2);
      stripe.position.set(L * 0.365, L * 0.0755, 0);
      stripe.rotation.z = -0.244;
      g.add(stripe);

      // Crisp nose number decal
      const numGeo = new THREE.PlaneGeometry(L * 0.058, L * 0.058);
      numGeo.rotateX(-Math.PI / 2);
      numGeo.rotateY(Math.PI / 2);
      const numPlane = new THREE.Mesh(numGeo, numMat);
      numPlane.position.set(L * 0.34, L * 0.0825, 0);
      numPlane.rotation.z = -0.244;
      numPlane.userData.numDecal = true;
      g.add(numPlane);

      // GP front nose camera fins
      if (m.isGP) {
        for (const sgn of [-1, 1]) {
          addBox(g, L * 0.032, L * 0.008, W * 0.028, mats.carbon, L * 0.36, L * 0.058, sgn * W * 0.072);
        }
      }
      return g;
    });

    // 2. Wafer-thin carbon floor, Venturi fences, diffuser & rain light
    registerCarPart(kind, 'floor', 'default', ctx => {
      const { L, W, m, mats } = ctx;
      const g = new THREE.Group();
      const floorY = L * 0.018;
      const floorW = W * (m.isGP ? 0.72 : 0.62);

      const plankPts = [
        [ L * 0.165, -floorW * 0.28],
        [ L * 0.11,  -floorW * 0.50],
        [-L * 0.23,  -floorW * 0.50],
        [-L * 0.26,  -W * 0.23],
        [-L * 0.38,  -W * 0.23],
        [-L * 0.38,   W * 0.23],
        [-L * 0.26,   W * 0.23],
        [-L * 0.23,   floorW * 0.50],
        [ L * 0.11,   floorW * 0.50],
        [ L * 0.165,  floorW * 0.28],
      ];
      const shape = new THREE.Shape();
      shape.moveTo(plankPts[0][0], plankPts[0][1]);
      for (let i = 1; i < plankPts.length; i++) shape.lineTo(plankPts[i][0], plankPts[i][1]);
      shape.closePath();
      const plankGeo = new THREE.ExtrudeGeometry(shape, { depth: L * 0.008, bevelEnabled: false });
      plankGeo.rotateX(Math.PI / 2);
      const plank = setShadow(new THREE.Mesh(plankGeo, mats.carbon));
      plank.position.y = floorY + L * 0.008;
      g.add(plank);

      // Sharp floor edge Venturi fences
      for (const sgn of [-1, 1]) {
        addBox(g, L * 0.28, L * 0.014, W * 0.012, mats.carbon, -L * 0.06, floorY + L * 0.012, sgn * floorW * 0.5, 0, 0, 0.02);
      }

      // Upswept multi-tunnel rear diffuser & strakes
      addBox(g, L * 0.11, L * 0.007, W * 0.40, mats.carbon, -L * 0.41, floorY + L * 0.022, 0, 0, 0, -0.26);
      for (const sgn of [-1, -0.45, 0.45, 1]) {
        addBox(g, L * 0.10, L * 0.028, W * 0.010, mats.carbon, -L * 0.415, floorY + L * 0.020, sgn * W * 0.18);
      }

      // Slender rear crash structure & glowing rain light
      addBox(g, L * 0.09, L * 0.024, W * 0.065, mats.carbon, -L * 0.43, L * 0.066, 0);
      const rlMat = new THREE.MeshStandardMaterial({
        color: 0xff1a10,
        emissive: 0xff1100,
        emissiveIntensity: 1.1,
        roughness: 0.25,
      });
      const rl = new THREE.Mesh(new THREE.BoxGeometry(L * 0.014, L * 0.022, W * 0.032), rlMat);
      rl.position.set(-L * 0.476, L * 0.066, 0);
      rl.userData.rainLight = true;
      g.add(rl);
      g.userData.rainLightMesh = rl;

      return g;
    });

    // 3. Faceted angular undercut sidepods (strictly clear of front & rear tires)
    registerCarPart(kind, 'sidepods', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats } = ctx;
      const g = new THREE.Group();
      const hwFront = W * (m.isGP ? 0.12 : 0.10);
      const hwMid = W * (m.isGP ? 0.125 : 0.105);

      for (const sgn of [-1, 1]) {
        const stations = [
          { x: -L * 0.245, pts: makeFacetedRing(L * 0.026, L * 0.068, W * 0.045, W * 0.038, sgn * W * 0.125, 0.68, 0.04) },
          { x: -L * 0.140, pts: makeFacetedRing(L * 0.028, L * 0.090, W * 0.088, W * 0.076, sgn * W * 0.185, 0.68, 0.04) },
          { x: -L * 0.020, pts: makeFacetedRing(L * 0.032, L * 0.112, hwMid * 0.92, hwMid, sgn * W * 0.225, 0.72, 0.04) },
          { x:  L * 0.110, pts: makeFacetedRing(L * 0.048, L * 0.110, hwFront * 0.85, hwFront, sgn * W * 0.215, 0.76, 0.04) },
        ];
        g.add(setShadow(new THREE.Mesh(buildLoftedHull(stations), mat1)));

        // Recessed dark carbon radiator mouth
        const inlet = new THREE.Mesh(new THREE.BoxGeometry(L * 0.012, L * 0.038, hwFront * 1.45), mats.carbon);
        inlet.position.set(L * 0.108, L * 0.084, sgn * W * 0.215);
        inlet.rotation.z = -0.18;
        g.add(inlet);

        // Thin flush livery accent stripe along upper shoulder (matches sidepod slope)
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(L * 0.19, L * 0.003, hwMid * 0.24), mat2);
        stripe.position.set(-L * 0.045, L * 0.108, sgn * W * 0.215);
        stripe.rotation.z = 0.175;
        g.add(stripe);

        // GP cooling louver slits
        if (m.isGP) {
          for (let li = 0; li < 4; li++) {
            const louv = new THREE.Mesh(new THREE.BoxGeometry(L * 0.014, L * 0.0025, hwMid * 0.45), mats.carbon);
            louv.position.set(-L * (0.02 + li * 0.035), L * (0.106 - li * 0.005), sgn * W * 0.210);
            g.add(louv);
          }
        }
      }
      return g;
    });

    // 4. Continuous lofted roll-hoop airbox, tapered dorsal spine, shark fin, exhaust & T-cam
    registerCarPart(kind, 'engineCover', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats, numMat } = ctx;
      const g = new THREE.Group();

      const stations = [
        { x: -L * 0.430, pts: makeFacetedRing(L * 0.036, L * 0.086, W * 0.048, W * 0.022, 0, 0.65, 0.08) },
        { x: -L * 0.240, pts: makeFacetedRing(L * 0.045, L * 0.132, W * 0.092, W * 0.036, 0, 0.65, 0.08) },
        { x: -L * 0.068, pts: makeFacetedRing(L * 0.058, L * 0.168, W * 0.122, W * 0.044, 0, 0.68, 0.08) },
      ];
      g.add(setShadow(new THREE.Mesh(buildLoftedHull(stations), mat1)));

      // Dark roll-hoop airbox intake recess
      const intake = new THREE.Mesh(new THREE.BoxGeometry(L * 0.012, L * 0.026, W * 0.068), mats.carbon);
      intake.position.set(-L * 0.073, L * 0.150, 0);
      g.add(intake);

      // Thin beveled dorsal shark fin
      const finPts = [
        [-L * 0.10, L * 0.158],
        [-L * 0.39, L * 0.115],
        [-L * 0.41, L * 0.086],
        [-L * 0.10, L * 0.128],
      ];
      const finGeo = buildExtrudedPlateGeo(finPts, L * 0.005, L * 0.001);
      g.add(setShadow(new THREE.Mesh(finGeo, m.isGP ? mat2 : mat1)));

      // Crisp side number decals on shark fin
      for (const sgn of [-1, 1]) {
        const dec = new THREE.Mesh(new THREE.PlaneGeometry(L * 0.050, L * 0.050), numMat);
        dec.position.set(-L * 0.23, L * 0.124, sgn * (L * 0.0042));
        if (sgn < 0) dec.rotation.y = Math.PI;
        dec.userData.numDecal = true;
        g.add(dec);
      }

      // Metallic central exhaust tailpipe
      const ex = addCyl(g, L * 0.0085, L * 0.0085, L * 0.08, 10, mats.exhaust, -L * 0.435, L * 0.075, 0, 0, 0, Math.PI / 2);
      ex.castShadow = false;

      // Slim overhead T-cam pod
      addCyl(g, L * 0.003, L * 0.004, L * 0.014, 6, mats.carbon, -L * 0.085, L * 0.174, 0);
      addBox(g, L * 0.018, L * 0.006, W * 0.13, mats.carbon, -L * 0.085, L * 0.181, 0);

      return g;
    });

    // 5. Sleek multi-element swept front wing (strictly ahead of steered tires, zero clipping)
    registerCarPart(kind, 'frontWing', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats } = ctx;
      const g = new THREE.Group();
      const wingSpan = W * (m.isGP ? 0.94 : 0.86);
      const wingPivot = new THREE.Group();
      wingPivot.position.set(L * 0.472, L * 0.025, 0);
      g.add(wingPivot);

      // Swept cambered mainplane
      const mainGeo = buildWingBladeGeo(
        wingSpan,
        L * 0.058,
        L * 0.040,
        L * 0.005,
        L * 0.026,
        0.06,
        0.06,
        m.isGP ? L * 0.006 : 0
      );
      wingPivot.add(setShadow(new THREE.Mesh(mainGeo, m.isIndy ? mat1 : mat2)));

      // Upper flaps (2 on GP, 1 on Formula/Indy)
      const f0Geo = buildWingBladeGeo(wingSpan * 0.96, L * 0.034, L * 0.024, L * 0.004, L * 0.020, 0.07, 0.18, m.isGP ? L * 0.005 : 0);
      const f0 = setShadow(new THREE.Mesh(f0Geo, mat1));
      f0.position.set(-L * 0.024, L * 0.010, 0);
      wingPivot.add(f0);

      if (m.isGP) {
        const f1Geo = buildWingBladeGeo(wingSpan * 0.92, L * 0.024, L * 0.018, L * 0.0038, L * 0.014, 0.07, 0.30, L * 0.004);
        const f1 = setShadow(new THREE.Mesh(f1Geo, mats.carbon));
        f1.position.set(-L * 0.040, L * 0.020, 0);
        wingPivot.add(f1);
      }

      // Thin nose-to-wing mounting pylons
      for (const sgn of [-1, 1]) {
        addBox(wingPivot, L * 0.036, L * 0.018, L * 0.005, mats.carbon, -L * 0.012, L * 0.012, sgn * W * 0.034);
      }

      // Sleek curved thin endplates + diveplane
      const endplates = [];
      const epShape = [
        [ L * 0.024, -L * 0.003],
        [-L * 0.066, -L * 0.003],
        [-L * 0.068,  L * 0.052],
        [-L * 0.018,  L * 0.050],
        [ L * 0.020,  L * 0.018],
      ];
      const epGeo = buildExtrudedPlateGeo(epShape, L * 0.005, L * 0.001);
      for (const sgn of [-1, 1]) {
        const ep = setShadow(new THREE.Mesh(epGeo, mat2));
        ep.position.set(0, 0, sgn * wingSpan * 0.5);
        ep.rotation.y = sgn * 0.05;
        wingPivot.add(ep);
        endplates.push(ep);
      }

      g.userData.frontWingPivot = wingPivot;
      g.userData.frontEndplates = endplates;
      return g;
    });

    // 6. Sleek narrow high-aspect rear wing with pivoting DRS / Active Aero flap
    registerCarPart(kind, 'rearWing', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats } = ctx;
      const g = new THREE.Group();
      const rwSpan = W * (m.isGP ? 0.56 : m.isIndy ? 0.50 : 0.54);
      const rwX = -L * 0.468;
      const rwY = L * 0.146;

      // Thin carbon swan-neck pylon
      const pylonPts = [
        [rwX + L * 0.042, L * 0.082],
        [rwX + L * 0.010, rwY + L * 0.016],
        [rwX - L * 0.016, rwY + L * 0.016],
        [rwX + L * 0.010, L * 0.082],
      ];
      g.add(setShadow(new THREE.Mesh(buildExtrudedPlateGeo(pylonPts, W * 0.012, L * 0.001), mats.carbon)));

      // Thin lower beam wing
      const beamGeo = buildWingBladeGeo(rwSpan * 0.72, L * 0.036, L * 0.030, L * 0.0045, 0, 0.07, 0.16);
      const beam = setShadow(new THREE.Mesh(beamGeo, mats.carbon));
      beam.position.set(rwX, L * 0.095, 0);
      g.add(beam);

      // Mainplane
      const mainGeo = buildWingBladeGeo(rwSpan, L * 0.052, L * 0.046, L * 0.005, 0, 0.08, 0.16);
      const main = setShadow(new THREE.Mesh(mainGeo, m.isGP ? mats.carbon : mat2));
      main.position.set(rwX + L * 0.012, rwY, 0);
      g.add(main);

      // Pivoting DRS / Active Aero upper flap (hinged near trailing edge)
      const drsFlapPivot = new THREE.Group();
      drsFlapPivot.name = 'drsFlapPivot';
      drsFlapPivot.position.set(rwX - L * 0.020, rwY + L * 0.016, 0);
      const flapGeo = buildWingBladeGeo(rwSpan * 0.96, L * 0.036, L * 0.034, L * 0.0042, 0, 0.05, 0.38);
      const flapMesh = setShadow(new THREE.Mesh(flapGeo, mat2));
      flapMesh.position.set(L * 0.012, 0, 0);
      drsFlapPivot.add(flapMesh);
      g.add(drsFlapPivot);

      // Thin sculpted rear wing endplates
      const epShape = [
        [ L * 0.045, -L * 0.064],
        [-L * 0.035, -L * 0.064],
        [-L * 0.042,  L * 0.024],
        [ L * 0.032,  L * 0.022],
      ];
      const epGeo = buildExtrudedPlateGeo(epShape, L * 0.005, L * 0.001);
      for (const sgn of [-1, 1]) {
        const ep = setShadow(new THREE.Mesh(epGeo, m.isIndy ? mat1 : mat2));
        ep.position.set(rwX, rwY, sgn * rwSpan * 0.5);
        g.add(ep);
      }

      g.userData.drsFlapPivot = drsFlapPivot;
      return g;
    });

    // 7. Recessed cockpit, realistic-scale driver + helmet, turning wheel, mirrors, Halo / Aeroscreen
    registerCarPart(kind, 'cockpit', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats } = ctx;
      const g = new THREE.Group();

      // Dark recessed cockpit tub interior (sits cleanly above monocoque deck, zero z-fighting)
      const well = new THREE.Mesh(new THREE.BoxGeometry(L * 0.165, L * 0.012, W * 0.140), mats.carbon);
      well.position.set(L * 0.012, L * 0.116, 0);
      g.add(well);

      // Contoured headrest padding
      const pad = new THREE.Mesh(new THREE.BoxGeometry(L * 0.045, L * 0.018, W * 0.132), mat2);
      pad.position.set(-L * 0.058, L * 0.130, 0);
      g.add(pad);

      // Low-tucked driver shoulders, arms, realistic helmet (r=0.031*L) & visor
      const torso = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.07, L * 0.020, W * 0.115), mat1));
      torso.position.set(-L * 0.018, L * 0.122, 0);
      g.add(torso);
      for (const sgn of [-1, 1]) {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(L * 0.075, L * 0.011, W * 0.026), mat1);
        arm.position.set(L * 0.036, L * 0.124, sgn * W * 0.044);
        arm.rotation.y = sgn * 0.22;
        g.add(arm);
      }

      const helm = setShadow(new THREE.Mesh(new THREE.SphereGeometry(L * 0.031, 14, 10), mat2));
      helm.position.set(-L * 0.014, L * 0.138, 0);
      g.add(helm);
      const visor = new THREE.Mesh(new THREE.BoxGeometry(L * 0.028, L * 0.012, L * 0.046), mats.glass);
      visor.position.set(L * 0.006, L * 0.140, 0);
      g.add(visor);

      // Compact rectangular steering wheel on live column pivot
      const swPivot = new THREE.Group();
      swPivot.position.set(L * 0.075, L * 0.124, 0);
      swPivot.rotation.z = -0.32;
      swPivot.add(new THREE.Mesh(new THREE.BoxGeometry(L * 0.007, L * 0.016, W * 0.068), mats.carbon));
      const dash = new THREE.Mesh(new THREE.BoxGeometry(L * 0.008, L * 0.006, W * 0.034), mats.titanium);
      dash.position.set(-L * 0.002, L * 0.002, 0);
      swPivot.add(dash);
      g.add(swPivot);

      // Slim aerodynamic wing mirrors on angled stalks
      for (const sgn of [-1, 1]) {
        const stalk = new THREE.Mesh(new THREE.BoxGeometry(L * 0.008, L * 0.010, W * 0.055), mats.carbon);
        stalk.position.set(L * 0.085, L * 0.120, sgn * W * 0.155);
        g.add(stalk);
        const mirror = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.024, L * 0.010, W * 0.046), mat1));
        mirror.position.set(L * 0.085, L * 0.126, sgn * W * 0.185);
        g.add(mirror);
      }

      // Slim 3-point Halo (Formula / GP) or Aeroscreen (Indy)
      const haloMat = m.isIndy ? mats.titanium : mats.carbon;
      const haloR = Math.max(0.0024, L * 0.0052);
      const frontPillarCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(L * 0.110, L * 0.118, 0),
        new THREE.Vector3(L * 0.090, L * 0.142, 0),
        new THREE.Vector3(L * 0.052, L * 0.154, 0),
      ]);
      g.add(setShadow(new THREE.Mesh(new THREE.TubeGeometry(frontPillarCurve, 10, haloR, 6, false), haloMat)));

      for (const sgn of [-1, 1]) {
        const hoopCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(L * 0.052, L * 0.154, 0),
          new THREE.Vector3(L * 0.005, L * 0.155, sgn * W * 0.105),
          new THREE.Vector3(-L * 0.065, L * 0.132, sgn * W * 0.105),
        ]);
        g.add(setShadow(new THREE.Mesh(new THREE.TubeGeometry(hoopCurve, 12, haloR, 6, false), haloMat)));
      }

      if (m.isIndy) {
        const screenGeo = new THREE.CylinderGeometry(
          W * 0.106,
          W * 0.116,
          L * 0.034,
          16,
          1,
          true,
          -Math.PI * 0.48,
          Math.PI * 0.96
        );
        screenGeo.rotateY(Math.PI / 2);
        const screen = new THREE.Mesh(screenGeo, mats.aeroscreen);
        screen.position.set(L * 0.008, L * 0.135, 0);
        g.add(screen);
      }

      g.userData.steeringWheelPivot = swPivot;
      return g;
    });

    // 8. Full 4-corner articulated double wishbones + pushrods + tie-rods
    registerCarPart(kind, 'suspension', 'default', ctx => {
      const { L, W, m, mats } = ctx;
      const g = new THREE.Group();
      const rF = m.rF, rR = m.rR;
      const strutR = Math.max(0.0022, L * 0.0042);

      const corners = [
        // 0: FL (+Z), 1: FR (-Z)
        {
          isFront: true,
          sgn: 1,
          inTopF: new THREE.Vector3(m.xF + L * 0.038, L * 0.084, W * 0.068),
          inTopR: new THREE.Vector3(m.xF - L * 0.038, L * 0.084, W * 0.076),
          inBotF: new THREE.Vector3(m.xF + L * 0.038, L * 0.038, W * 0.062),
          inBotR: new THREE.Vector3(m.xF - L * 0.038, L * 0.038, W * 0.070),
          inPush: new THREE.Vector3(m.xF - L * 0.015, L * 0.090, W * 0.064),
          inTie:  new THREE.Vector3(m.xF + L * 0.025, L * 0.058, W * 0.066),
          outX: m.xF,
          outZ: m.zWheel - m.wF * 0.46,
          r: rF,
        },
        {
          isFront: true,
          sgn: -1,
          inTopF: new THREE.Vector3(m.xF + L * 0.038, L * 0.084, -W * 0.068),
          inTopR: new THREE.Vector3(m.xF - L * 0.038, L * 0.084, -W * 0.076),
          inBotF: new THREE.Vector3(m.xF + L * 0.038, L * 0.038, -W * 0.062),
          inBotR: new THREE.Vector3(m.xF - L * 0.038, L * 0.038, -W * 0.070),
          inPush: new THREE.Vector3(m.xF - L * 0.015, L * 0.090, -W * 0.064),
          inTie:  new THREE.Vector3(m.xF + L * 0.025, L * 0.058, -W * 0.066),
          outX: m.xF,
          outZ: -(m.zWheel - m.wF * 0.46),
          r: rF,
        },
        // 2: RL (+Z), 3: RR (-Z)
        {
          isFront: false,
          sgn: 1,
          inTopF: new THREE.Vector3(m.xR + L * 0.045, L * 0.086, W * 0.052),
          inTopR: new THREE.Vector3(m.xR - L * 0.035, L * 0.086, W * 0.045),
          inBotF: new THREE.Vector3(m.xR + L * 0.045, L * 0.036, W * 0.052),
          inBotR: new THREE.Vector3(m.xR - L * 0.035, L * 0.036, W * 0.045),
          inPush: new THREE.Vector3(m.xR + L * 0.035, L * 0.092, W * 0.048),
          outX: m.xR,
          outZ: m.zWheel - m.wR * 0.46,
          r: rR,
        },
        {
          isFront: false,
          sgn: -1,
          inTopF: new THREE.Vector3(m.xR + L * 0.045, L * 0.086, -W * 0.052),
          inTopR: new THREE.Vector3(m.xR - L * 0.035, L * 0.086, -W * 0.045),
          inBotF: new THREE.Vector3(m.xR + L * 0.045, L * 0.036, -W * 0.052),
          inBotR: new THREE.Vector3(m.xR - L * 0.035, L * 0.036, -W * 0.045),
          inPush: new THREE.Vector3(m.xR + L * 0.035, L * 0.092, -W * 0.048),
          outX: m.xR,
          outZ: -(m.zWheel - m.wR * 0.46),
          r: rR,
        },
      ];

      const cornerLinks = corners.map(c => {
        const links = {
          topF: makeStrut(mats.carbon, strutR),
          topR: makeStrut(mats.carbon, strutR),
          botF: makeStrut(mats.carbon, strutR),
          botR: makeStrut(mats.carbon, strutR),
          push: makeStrut(mats.carbon, strutR * 0.9),
          tie: c.isFront ? makeStrut(mats.carbon, strutR * 0.8) : null,
          cfg: c,
          outTop: new THREE.Vector3(),
          outBot: new THREE.Vector3(),
          outTie: new THREE.Vector3(),
        };
        g.add(links.topF, links.topR, links.botF, links.botR, links.push);
        if (links.tie) g.add(links.tie);
        return links;
      });

      g.userData.cornerLinks = cornerLinks;
      return g;
    });

    // 9. Rounded spoked open-wheel tires & rims
    registerCarPart(kind, 'wheels', 'default', ctx => {
      const { m, mat2 } = ctx;
      const g = new THREE.Group();
      const spokes = m.isGP ? 10 : m.isIndy ? 7 : 8;
      const compound = m.isGP ? 'red' : m.isIndy ? 'red' : 'yellow';
      const { wheels, frontWheels } = addStandardWheels(
        g,
        m.xF,
        m.xR,
        m.zWheel,
        m.rF,
        m.rR,
        m.wF,
        m.wR,
        { spokes, compound, openWheel: true, nutMat: mat2 }
      );
      g.userData.wheels = wheels;
      g.userData.frontWheels = frontWheels;
      return g;
    });
  }
}

/* ---------- Open-Wheel Rig Assembly & Animation ---------- */
function createOpenWheelRig(kind, L, W, c1, c2, opts = {}) {
  registerDefaultOpenWheelParts();
  const assets = getSharedAssets();
  const m = openWheelMetrics(kind, L, W);

  const group = new THREE.Group();
  const mat1 = makePaintMat(c1);
  const mat2 = makePaintMat(c2);
  let numMat = makeNumberDecalMaterial(opts.num ?? 7, c1);

  const ctx = {
    kind,
    L,
    W,
    m,
    mat1,
    mat2,
    numMat,
    mats: assets.mats,
  };

  const slots = {};
  for (const slotName of OPEN_WHEEL_SLOTS) {
    const anchor = new THREE.Group();
    anchor.name = 'slot:' + slotName;
    group.add(anchor);
    slots[slotName] = anchor;
  }

  // Camera anchors for future on-car views
  const camAnchors = {
    tcam: new THREE.Object3D(),
    nose: new THREE.Object3D(),
    cockpit: new THREE.Object3D(),
    rearWing: new THREE.Object3D(),
  };
  camAnchors.tcam.name = 'cam:tcam';
  camAnchors.tcam.position.set(-L * 0.085, L * 0.182, 0);
  camAnchors.nose.name = 'cam:nose';
  camAnchors.nose.position.set(L * 0.48, L * 0.062, 0);
  camAnchors.cockpit.name = 'cam:cockpit';
  camAnchors.cockpit.position.set(-L * 0.015, L * 0.140, 0);
  camAnchors.rearWing.name = 'cam:rearWing';
  camAnchors.rearWing.position.set(-L * 0.468, L * 0.162, 0);
  group.add(camAnchors.tcam, camAnchors.nose, camAnchors.cockpit, camAnchors.rearWing);

  const refs = {
    wheels: [],
    frontWheels: [],
    drsFlapPivot: null,
    frontWingPivot: null,
    frontEndplates: [],
    steeringWheelPivot: null,
    cornerLinks: null,
    rainLightMesh: null,
  };

  function syncRigRefs() {
    const flSlot = slots.floor?.children[0];
    refs.rainLightMesh = flSlot?.userData?.rainLightMesh || null;
    const wSlot = slots.wheels.children[0];
    refs.wheels = wSlot?.userData?.wheels || [];
    refs.frontWheels = wSlot?.userData?.frontWheels || [];

    const rwSlot = slots.rearWing.children[0];
    refs.drsFlapPivot = rwSlot?.userData?.drsFlapPivot || null;

    const fwSlot = slots.frontWing.children[0];
    refs.frontWingPivot = fwSlot?.userData?.frontWingPivot || null;
    refs.frontEndplates = fwSlot?.userData?.frontEndplates || [];

    const ckSlot = slots.cockpit.children[0];
    refs.steeringWheelPivot = ckSlot?.userData?.steeringWheelPivot || null;

    const susSlot = slots.suspension.children[0];
    refs.cornerLinks = susSlot?.userData?.cornerLinks || null;
  }

  function disposeNonShared(obj) {
    obj.traverse(ch => {
      if (ch.geometry && !ch.geometry.userData?.shared) ch.geometry.dispose();
      if (ch.material) {
        const ms = Array.isArray(ch.material) ? ch.material : [ch.material];
        for (const mt of ms) {
          if (!mt || mt.userData?.shared || mt === mat1 || mt === mat2 || mt === numMat) continue;
          if (mt.map && !mt.map.userData?.shared) mt.map.dispose();
          mt.dispose();
        }
      }
    });
  }

  function setPart(slotName, variantOrObj = 'default') {
    const anchor = slots[slotName];
    if (!anchor) return false;
    while (anchor.children.length) {
      const prev = anchor.children[0];
      anchor.remove(prev);
      disposeNonShared(prev);
    }
    let child = null;
    if (typeof variantOrObj === 'string') {
      const builder = CAR_PART_REGISTRY[kind]?.[slotName]?.[variantOrObj];
      if (builder) child = builder(ctx);
    } else if (typeof variantOrObj === 'function') {
      child = variantOrObj(ctx);
    } else if (variantOrObj && variantOrObj.isObject3D) {
      child = variantOrObj;
    }
    if (child) anchor.add(child);
    syncRigRefs();
    return !!child;
  }

  for (const s of OPEN_WHEEL_SLOTS) setPart(s, 'default');

  // Single center rear rain/brake light controller (no floating twin tail lights on open-wheel cars)
  const brakeLights = new THREE.Group();
  const rlGlowMat = new THREE.MeshBasicMaterial({
    color: 0xff2818,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  });
  const rlGlow = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.02, L * 0.028), 8, 6), rlGlowMat);
  rlGlow.position.set(-L * 0.482, L * 0.066, 0);
  brakeLights.add(rlGlow);
  brakeLights.visible = false;
  group.add(brakeLights);
  const boostMesh = addBoostMesh(group, -L * 0.49, L * 0.068, L, W);

  function setNumber(newNum) {
    const oldMat = numMat;
    numMat = makeNumberDecalMaterial(newNum, mat1.color);
    ctx.numMat = numMat;
    group.traverse(ch => {
      if (ch.userData?.numDecal) ch.material = numMat;
    });
    if (oldMat) {
      if (oldMat.map && !oldMat.map.userData?.shared) oldMat.map.dispose();
      oldMat.dispose();
    }
  }

  // Wheel tether cables (one per corner, shown when wheel is detached & tethered)
  const tetherGeo = new THREE.CylinderGeometry(L * 0.004, L * 0.004, 1, 6);
  const tetherMat = new THREE.MeshStandardMaterial({ color: 0x16161a, roughness: 0.75, metalness: 0.2 });
  const tetherCables = Array.from({ length: 4 }, () => {
    const m = new THREE.Mesh(tetherGeo, tetherMat);
    m.visible = false;
    group.add(m);
    return m;
  });

  let drsAngle = 0;
  let rainFlashPhase = 0;
  let tetherPhase = 0;

  function updateRig(state, dt = 0.016, scale = 1, carLMeters = 4.8) {
    const steer = state?.steer || 0;
    const steerRad = -steer * 0.42;
    const v = state?.v || 0;
    const comp = state?.comp;
    const wheelLock = state?.wheelLock;
    const wheelSpin = state?.wheelSpin;
    const cornerDmg = state?.cornerDmg;

    // 0. Center rear rain/brake light
    if (state?.braking !== undefined) brakeLights.visible = !!state.braking;
    const isBraking = !!(state?.braking || brakeLights.visible);
    if (refs.rainLightMesh?.material) {
      if (isBraking) {
        rainFlashPhase = (rainFlashPhase + dt * 24) % (Math.PI * 2);
        refs.rainLightMesh.material.emissiveIntensity = 2.6 + 1.8 * (0.5 + 0.5 * Math.sin(rainFlashPhase));
      } else {
        refs.rainLightMesh.material.emissiveIntensity = 1.1;
      }
    }

    // 1. Steering wheel & front uprights
    if (refs.steeringWheelPivot) {
      refs.steeringWheelPivot.rotation.x = steer * 1.15;
    }
    for (let i = 0; i < refs.frontWheels.length; i++) {
      refs.frontWheels[i].rotation.y = steerRad;
    }

    // 2. Wheel spin, lockups, suspension heave, articulated wishbones & tethered axle breaks
    tetherPhase = (tetherPhase + dt * (2.5 + Math.min(18, Math.abs(v) * 0.35))) % (Math.PI * 2);
    for (let i = 0; i < refs.wheels.length; i++) {
      const wa = refs.wheels[i];
      const det = !!(cornerDmg && cornerDmg[i]?.detached);
      const tethered = det && cornerDmg[i]?.tethered !== false;
      const links = refs.cornerLinks?.[i];
      const tether = tetherCables[i];

      if (det && tethered) {
        wa.uprightGroup.visible = true;
        const side = (i % 2 === 0) ? 1 : -1;
        const wob = Math.sin(tetherPhase + i * 1.7);
        const dragBack = -L * (0.04 + 0.015 * Math.sin(tetherPhase * 0.7 + i));
        wa.uprightGroup.position.set(dragBack, -wa.r * 0.20 + wob * wa.r * 0.04, side * wa.r * 0.14);
        wa.uprightGroup.rotation.set(0.32 * side + wob * 0.12, 0.22 * side, -0.42 * side + wob * 0.08);
        if (tether && links?.cfg) {
          const c = links.cfg;
          const hubPos = new THREE.Vector3(c.outX + dragBack, wa.baseY - wa.r * 0.20, c.outZ + side * wa.r * 0.14);
          aimStrut(tether, c.inTopF, hubPos);
        }
      } else {
        wa.uprightGroup.visible = !det;
        wa.uprightGroup.position.x = 0;
        wa.uprightGroup.position.z = 0;
        wa.uprightGroup.rotation.x = 0;
        wa.uprightGroup.rotation.z = 0;
        if (tether) tether.visible = false;

        if (!det) {
          const rMeters = Math.max(0.1, carLMeters * (wa.r / L));
          let omega = v / rMeters;
          if (wheelLock && wheelLock[i]) omega = 0;
          else if (wheelSpin && wheelSpin[i]) omega = omega * 1.45 + 8;
          wa.spinAngle = (wa.spinAngle - omega * dt) % (Math.PI * 2);
          wa.spinGroup.rotation.z = wa.spinAngle;
        }

        // Vertical heave from physics suspension compression
        const rawComp = comp ? comp[i] || 0 : 0;
        const dy = Math.max(-wa.r * 0.22, Math.min(wa.r * 0.28, (rawComp - 0.012) * scale * 2.2));
        wa.uprightGroup.position.y = dy;
      }

      // Articulate wishbones, pushrod & steering tie-rod to upright
      if (links) {
        const hideLinks = det;
        const c = links.cfg;
        const uy = wa.baseY + wa.uprightGroup.position.y;
        const steerLocal = c.isFront ? steerRad : 0;
        const cosS = Math.cos(steerLocal), sinS = Math.sin(steerLocal);
        // Upright inner face offset rotated by steering on front
        const tieLocalX = L * 0.032;
        links.outTop.set(c.outX, uy + c.r * 0.34, c.outZ);
        links.outBot.set(c.outX, uy - c.r * 0.34, c.outZ);
        links.outTie.set(c.outX + tieLocalX * cosS, uy - c.r * 0.08, c.outZ - tieLocalX * sinS);

        if (hideLinks) {
          links.topF.visible = false;
          links.topR.visible = false;
          links.botF.visible = false;
          links.botR.visible = false;
          links.push.visible = false;
          if (links.tie) links.tie.visible = false;
        } else {
          aimStrut(links.topF, c.inTopF, links.outTop);
          aimStrut(links.topR, c.inTopR, links.outTop);
          aimStrut(links.botF, c.inBotF, links.outBot);
          aimStrut(links.botR, c.inBotR, links.outBot);
          aimStrut(links.push, c.inPush, links.outBot);
          if (links.tie) aimStrut(links.tie, c.inTie, links.outTie);
        }
      }
    }

    // 3. DRS / Active Aero rear flap
    if (refs.drsFlapPivot) {
      const targetDrs = state?.drsOpen ? -0.48 : 0;
      const alpha = 1 - Math.exp(-14 * dt);
      drsAngle += (targetDrs - drsAngle) * alpha;
      refs.drsFlapPivot.rotation.z = drsAngle;
    }

    // 4. Visual front & rear wing damage
    const frontLoss = state?.frontAeroLoss || 0;
    const rearLoss = state?.rearAeroLoss || 0;
    const totalDmg = state?.damage || 0;
    slots.frontWing.visible = !(frontLoss > 0.35);
    slots.rearWing.visible = !(rearLoss > 0.35 || totalDmg > 0.78);

    if (refs.frontWingPivot && slots.frontWing.visible) {
      if (frontLoss <= 0.04) {
        refs.frontWingPivot.rotation.set(0, 0, 0);
        if (refs.frontEndplates[0]) refs.frontEndplates[0].visible = true;
        if (refs.frontEndplates[1]) refs.frontEndplates[1].visible = true;
      } else if (frontLoss <= 0.30) {
        refs.frontWingPivot.rotation.set(0.08, 0.04, -0.05);
        if (refs.frontEndplates[0]) refs.frontEndplates[0].visible = frontLoss < 0.18;
        if (refs.frontEndplates[1]) refs.frontEndplates[1].visible = true;
      } else {
        refs.frontWingPivot.rotation.set(0.14, 0.07, -0.10);
        if (refs.frontEndplates[0]) refs.frontEndplates[0].visible = false;
        if (refs.frontEndplates[1]) refs.frontEndplates[1].visible = frontLoss < 0.42;
      }
    }
  }

  // Initial pose so suspension struts are immediately aimed even before first frame
  updateRig({ steer: 0, v: 0 }, 0.016, 1, CAR[kind]?.lm || 4.8);

  return {
    group,
    mat1,
    mat2,
    brakeLights,
    boostMesh,
    frontWheels: refs.frontWheels,
    wheels: refs.wheels.map(w => w.uprightGroup),
    slots,
    camAnchors,
    setPart,
    setNumber,
    updateRig,
  };
}

/* ---------- High-Detail Procedural CIK Racing Kart ---------- */
function createKartRig(L, W, c1, c2, opts = {}) {
  const assets = getSharedAssets();
  const mats = assets.mats;
  const group = new THREE.Group();
  const mat1 = makePaintMat(c1);
  const mat2 = makePaintMat(c2);
  let numMat = makeNumberDecalMaterial(opts.num ?? 7, mat1.color);

  const rF = L * 0.088;
  const rR = L * 0.098;
  const wF = W * 0.145;
  const wR = W * 0.195;
  const xF = L * 0.305;
  const xR = -L * 0.305;
  const zWheel = W * 0.405;

  // 1. Watertight 5-spoke kart slicks
  const wh = addStandardWheels(group, xF, xR, zWheel, rF, rR, wF, wR, {
    spokes: 5,
    compound: 'gray',
    nutMat: mat2,
  });
  const wheels = wh.wheels;
  const frontWheels = wh.frontWheels;

  // 2. Tubular steel frame rails, crossmembers & floor tray
  const frameY = rF * 0.62;
  const tubeR = Math.max(0.003, L * 0.011);
  for (const sgn of [-1, 1]) {
    addCyl(group, tubeR, tubeR, L * 0.70, 8, mats.titanium, -L * 0.01, frameY, sgn * W * 0.195, 0, 0, Math.PI / 2);
    // Side nerf bars protecting sidepods
    addCyl(group, tubeR * 0.85, tubeR * 0.85, L * 0.34, 8, mats.titanium, -L * 0.02, frameY + L * 0.025, sgn * W * 0.34, 0, 0, Math.PI / 2);
  }
  addCyl(group, tubeR, tubeR, W * 0.52, 8, mats.titanium, xF, frameY, 0, Math.PI / 2, 0, 0);
  addCyl(group, tubeR, tubeR, W * 0.44, 8, mats.titanium, -L * 0.18, frameY, 0, Math.PI / 2, 0, 0);
  // Dark composite floor tray + aluminum heel rest + twin pedals
  addBox(group, L * 0.58, L * 0.014, W * 0.36, mats.carbon, L * 0.04, frameY - L * 0.008, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.020, L * 0.048, W * 0.045, mats.titanium, L * 0.27, frameY + L * 0.032, sgn * W * 0.075, 0, 0, -0.25);
  }

  // 3. Sculpted CIK aerodynamic front nosecone fairing
  const noseStations = [
    { x: L * 0.32, pts: makeFacetedRing(rF * 0.46, rF * 1.38, W * 0.28, W * 0.24, 0, 0.70, 0.05) },
    { x: L * 0.41, pts: makeFacetedRing(rF * 0.44, rF * 1.20, W * 0.31, W * 0.26, 0, 0.70, 0.05) },
    { x: L * 0.48, pts: makeFacetedRing(rF * 0.42, rF * 0.90, W * 0.26, W * 0.20, 0, 0.65, 0.04) },
  ];
  group.add(setShadow(new THREE.Mesh(buildLoftedHull(noseStations), mat1)));
  addBox(group, L * 0.14, L * 0.005, W * 0.10, mat2, L * 0.40, rF * 1.18, 0, 0, 0, -0.24);

  // 4. Angled Nassau panel (steering column fairing) + live number decal
  const nassauStations = [
    { x: L * 0.12, pts: makeFacetedRing(rF * 1.10, rF * 2.15, W * 0.14, W * 0.11, 0, 0.72, 0.06) },
    { x: L * 0.22, pts: makeFacetedRing(rF * 0.96, rF * 1.68, W * 0.15, W * 0.12, 0, 0.72, 0.05) },
    { x: L * 0.31, pts: makeFacetedRing(rF * 0.88, rF * 1.32, W * 0.13, W * 0.10, 0, 0.70, 0.04) },
  ];
  group.add(setShadow(new THREE.Mesh(buildLoftedHull(nassauStations), mat1)));
  const numGeo = new THREE.PlaneGeometry(L * 0.115, L * 0.115);
  numGeo.rotateX(-Math.PI / 2);
  numGeo.rotateY(Math.PI / 2);
  const numPlane = new THREE.Mesh(numGeo, numMat);
  numPlane.position.set(L * 0.215, rF * 1.76, 0);
  numPlane.rotation.z = -0.39;
  numPlane.userData.numDecal = true;
  group.add(numPlane);

  // 5. Sculpted left & right CIK sidepods with livery accent stripes
  for (const sgn of [-1, 1]) {
    const podStations = [
      { x: -L * 0.19, pts: makeFacetedRing(rF * 0.44, rF * 1.36, W * 0.11, W * 0.095, sgn * W * 0.325, 0.72, 0.04) },
      { x: -L * 0.02, pts: makeFacetedRing(rF * 0.44, rF * 1.48, W * 0.125, W * 0.11, sgn * W * 0.345, 0.72, 0.04) },
      { x:  L * 0.15, pts: makeFacetedRing(rF * 0.46, rF * 1.24, W * 0.105, W * 0.09, sgn * W * 0.320, 0.70, 0.04) },
    ];
    group.add(setShadow(new THREE.Mesh(buildLoftedHull(podStations), mat1)));
    addBox(group, L * 0.24, L * 0.005, W * 0.055, mat2, -L * 0.02, rF * 1.50, sgn * W * 0.345);
  }

  // 6. Full-width CIK composite rear bumper + twin frame mounts
  addBox(group, L * 0.065, L * 0.075, W * 0.90, mats.carbon, -L * 0.445, rR * 0.96, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.12, L * 0.026, W * 0.04, mats.carbon, -L * 0.38, rR * 0.90, sgn * W * 0.21);
  }

  // 7. Exposed rear live axle, drive sprocket, rear brake rotor & red caliper
  addCyl(group, L * 0.015, L * 0.015, W * 0.74, 12, mats.titanium, xR, rR, 0, Math.PI / 2, 0, 0);
  addCyl(group, rR * 0.56, rR * 0.56, L * 0.016, 16, mats.rotor, xR, rR, W * 0.06, Math.PI / 2, 0, 0);
  addBox(group, rR * 0.38, rR * 0.46, L * 0.036, mats.caliper, xR + rR * 0.36, rR + rR * 0.10, W * 0.06);
  addCyl(group, rR * 0.48, rR * 0.48, L * 0.014, 16, mats.rim, xR, rR, -W * 0.14, Math.PI / 2, 0, 0);

  // 8. Exposed right-side 2-stroke racing engine & curved expansion-chamber exhaust
  const engX = -L * 0.13;
  const engZ = -W * 0.215;
  addBox(group, L * 0.13, L * 0.11, W * 0.12, mats.rimDark, engX, frameY + L * 0.06, engZ);
  for (let fi = 0; fi < 4; fi++) {
    addBox(group, L * 0.145, L * 0.008, W * 0.135, mats.titanium, engX, frameY + L * (0.045 + fi * 0.020), engZ);
  }
  addBox(group, L * 0.11, L * 0.026, W * 0.11, mats.rim, engX, frameY + L * 0.132, engZ);
  // Carbon airbox intake
  addCyl(group, L * 0.034, L * 0.028, L * 0.11, 10, mats.carbon, engX + L * 0.085, frameY + L * 0.10, engZ - W * 0.02, 0, 0, Math.PI / 2);
  // Swept metallic expansion-chamber exhaust
  const exhCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(engX - L * 0.04, frameY + L * 0.095, engZ),
    new THREE.Vector3(-L * 0.28, frameY + L * 0.125, engZ - W * 0.03),
    new THREE.Vector3(-L * 0.37, frameY + L * 0.105, -W * 0.06),
    new THREE.Vector3(-L * 0.37, frameY + L * 0.090, W * 0.12),
  ]);
  group.add(setShadow(new THREE.Mesh(new THREE.TubeGeometry(exhCurve, 14, L * 0.022, 8, false), mats.exhaust)));

  // 9. Contoured racing bucket seat & full driver with turning steering wheel
  addBox(group, L * 0.14, L * 0.022, W * 0.22, mats.carbon, -L * 0.04, frameY + L * 0.024, 0);
  addBox(group, L * 0.030, L * 0.16, W * 0.21, mats.carbon, -L * 0.115, frameY + L * 0.095, 0, 0, 0, 0.28);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.13, L * 0.10, W * 0.024, mats.carbon, -L * 0.06, frameY + L * 0.072, sgn * W * 0.112);
  }

  // Driver suit torso, shoulder stripes, legs/boots, arms & helmet
  addBox(group, L * 0.11, L * 0.155, W * 0.175, mat1, -L * 0.068, frameY + L * 0.115, 0, 0, 0, 0.22);
  addBox(group, L * 0.114, L * 0.155, W * 0.055, mat2, -L * 0.068, frameY + L * 0.116, 0, 0, 0, 0.22);
  for (const sgn of [-1, 1]) {
    // Seated legs reaching forward to pedals + dark racing boots
    addBox(group, L * 0.20, L * 0.045, W * 0.062, mat1, L * 0.08, frameY + L * 0.044, sgn * W * 0.062, 0, 0, -0.06);
    addBox(group, L * 0.065, L * 0.048, W * 0.052, mats.carbon, L * 0.22, frameY + L * 0.042, sgn * W * 0.068);
    // Arms reaching forward to steering wheel
    addBox(group, L * 0.15, L * 0.036, W * 0.048, mat1, L * 0.025, frameY + L * 0.162, sgn * W * 0.092, 0, sgn * 0.18, 0.12);
  }
  const helm = setShadow(new THREE.Mesh(new THREE.SphereGeometry(L * 0.076, 16, 12), mat2));
  helm.position.set(-L * 0.055, frameY + L * 0.245, 0);
  group.add(helm);
  // Curved wrap-around dark visor
  const visorGeo = new THREE.CylinderGeometry(L * 0.079, L * 0.079, L * 0.044, 14, 1, true, -Math.PI * 0.36, Math.PI * 0.72);
  visorGeo.rotateY(Math.PI / 2);
  const visor = new THREE.Mesh(visorGeo, mats.glass);
  visor.position.set(-L * 0.052, frameY + L * 0.250, 0);
  group.add(visor);

  // Angled steering column + live turning round kart steering wheel
  addCyl(group, L * 0.008, L * 0.008, L * 0.20, 8, mats.titanium, L * 0.155, frameY + L * 0.105, 0, 0, 0, -0.68);
  const swPivot = new THREE.Group();
  swPivot.position.set(L * 0.090, frameY + L * 0.178, 0);
  swPivot.rotation.z = -0.58;
  const swRimGeo = new THREE.TorusGeometry(L * 0.056, L * 0.0085, 8, 18);
  swRimGeo.rotateY(Math.PI / 2);
  swPivot.add(new THREE.Mesh(swRimGeo, mats.carbon));
  for (let si = 0; si < 3; si++) {
    const sa = (si / 3) * Math.PI * 2 + Math.PI / 6;
    const sp = new THREE.Mesh(new THREE.BoxGeometry(L * 0.008, L * 0.052, L * 0.011), mats.titanium);
    sp.position.set(0, Math.sin(sa) * L * 0.026, Math.cos(sa) * L * 0.026);
    sp.rotation.x = -sa + Math.PI / 2;
    swPivot.add(sp);
  }
  group.add(swPivot);

  // Live front steering tie-rods
  const tieRods = [-1, 1].map(sgn => {
    const rod = makeStrut(mats.titanium, Math.max(0.0025, L * 0.0055));
    group.add(rod);
    return {
      rod,
      sgn,
      inPt: new THREE.Vector3(L * 0.23, frameY + L * 0.025, sgn * W * 0.04),
      outPt: new THREE.Vector3(xF, rF, sgn * (zWheel - wF * 0.45)),
    };
  });

  const brakeLights = addBrakeLights(group, -L * 0.48, rR * 1.02, W * 0.24, L);
  const boostMesh = addBoostMesh(group, -L * 0.49, rR * 0.92, L, W);

  const camAnchors = {
    tcam: new THREE.Object3D(),
    nose: new THREE.Object3D(),
    cockpit: new THREE.Object3D(),
    rearWing: new THREE.Object3D(),
  };
  camAnchors.tcam.position.set(-L * 0.08, frameY + L * 0.36, 0);
  camAnchors.nose.position.set(L * 0.46, rF * 1.25, 0);
  camAnchors.cockpit.position.set(-L * 0.04, frameY + L * 0.28, 0);
  camAnchors.rearWing.position.set(-L * 0.46, rR * 1.35, 0);
  for (const a of Object.values(camAnchors)) group.add(a);

  function setNumber(newNum) {
    const oldMat = numMat;
    numMat = makeNumberDecalMaterial(newNum, mat1.color);
    group.traverse(ch => {
      if (ch.userData?.numDecal) ch.material = numMat;
    });
    if (oldMat) {
      if (oldMat.map && !oldMat.map.userData?.shared) oldMat.map.dispose();
      oldMat.dispose();
    }
  }

  function updateRig(state, dt = 0.016, _scale = 1, carLMeters = 1.9) {
    const steer = state?.steer || 0;
    const steerRad = -steer * 0.42;
    const v = state?.v || 0;
    const wheelLock = state?.wheelLock;
    const wheelSpin = state?.wheelSpin;
    const cornerDmg = state?.cornerDmg;

    swPivot.rotation.x = steer * 1.15;
    for (let i = 0; i < frontWheels.length; i++) frontWheels[i].rotation.y = steerRad;
    for (let i = 0; i < tieRods.length; i++) {
      const tr = tieRods[i];
      const cosS = Math.cos(steerRad), sinS = Math.sin(steerRad);
      const knuckleX = L * 0.036;
      tr.outPt.set(xF - knuckleX * cosS, rF * 0.85, tr.sgn * (zWheel - wF * 0.42) + knuckleX * sinS);
      aimStrut(tr.rod, tr.inPt, tr.outPt);
    }
    for (let i = 0; i < wheels.length; i++) {
      const wa = wheels[i];
      const det = !!(cornerDmg && cornerDmg[i]?.detached);
      wa.uprightGroup.visible = !det;
      if (!det) {
        const rMeters = Math.max(0.08, carLMeters * (wa.r / L));
        let omega = v / rMeters;
        if (wheelLock && wheelLock[i]) omega = 0;
        else if (wheelSpin && wheelSpin[i]) omega = omega * 1.45 + 8;
        wa.spinAngle = (wa.spinAngle - omega * dt) % (Math.PI * 2);
        wa.spinGroup.rotation.z = wa.spinAngle;
      }
    }
  }

  updateRig({ steer: 0, v: 0 }, 0.016, 1, CAR.kart?.lm || 1.9);

  return {
    group,
    mat1,
    mat2,
    brakeLights,
    boostMesh,
    frontWheels,
    wheels: wheels.map(w => w.uprightGroup),
    camAnchors,
    setNumber,
    updateRig,
  };
}

/* ---------- Main Car Builder (All 9 Classes + Safety + Recovery Truck) ---------- */
export function buildCarMesh(kind, L, c1, c2, opts = {}) {
  const spec = CAR[kind] || {};
  const W = L * (spec.w || 0.45);

  if (kind === 'formula' || kind === 'gp' || kind === 'indy') {
    return createOpenWheelRig(kind, L, W, c1, c2, opts);
  }
  if (kind === 'kart') {
    return createKartRig(L, W, c1, c2, opts);
  }

  const assets = getSharedAssets();
  const mats = assets.mats;
  const group = new THREE.Group();
  const mat1 = makePaintMat(c1);
  const mat2 = makePaintMat(c2);

  const rF = L * 0.132;
  const rR = L * 0.142;
  const wF = W * 0.155;
  const wR = W * 0.185;

  let wheels = [];
  let frontWheels = [];

  if (kind === 'proto' || kind === 'hyper') {
    const isHyper = kind === 'hyper';
    const wh = addStandardWheels(group, L * 0.32, -L * 0.32, W * 0.41, rF, rR, wF * 0.9, wR * 0.9, {
      spokes: 7,
      compound: 'white',
      nutMat: mat2,
    });
    wheels = wh.wheels;
    frontWheels = wh.frontWheels;
    addBox(group, L * 0.94, L * 0.11, W * 0.94, mat1, 0, rF * 0.92, 0);
    for (const sgn of [-1, 1]) {
      addBox(group, L * 0.28, L * 0.075, W * 0.27, mat2, L * 0.27, rF * 1.4, sgn * W * 0.33);
    }
    addBox(group, L * 0.42, L * 0.125, W * 0.44, mats.glass, 0, rF * 1.62, 0);
    addBox(group, L * 0.34, L * 0.13, W * 0.045, mat2, -L * 0.27, rF * 1.72, 0);
    addBox(group, L * 0.11, L * 0.028, W * (isHyper ? 0.92 : 0.86), mats.carbon, -L * 0.44, rF * 2.02, 0);
    for (const sgn of [-1, 1]) {
      addBox(group, L * 0.11, L * 0.15, L * 0.02, mat2, -L * 0.44, rF * 1.56, sgn * W * 0.42);
    }
  } else if (kind === 'truck') {
    const wh = addStandardWheels(group, L * 0.31, -L * 0.31, W * 0.42, rF, rR, wF * 0.9, wR * 0.9, {
      spokes: 6,
      compound: 'gray',
      nutMat: mat2,
    });
    wheels = wh.wheels;
    frontWheels = wh.frontWheels;
    addBox(group, L * 0.94, L * 0.135, W * 0.92, mat1, 0, rF * 1.02, 0);
    addBox(group, L * 0.36, L * 0.155, W * 0.78, mat1, L * 0.08, rF * 1.92, 0);
    addBox(group, L * 0.28, L * 0.115, W * 0.75, mats.glass, L * 0.12, rF * 1.96, 0);
    addBox(group, L * 0.38, L * 0.032, W * 0.84, mat2, -L * 0.27, rF * 1.55, 0);
    addBox(group, L * 0.06, L * 0.08, W * 0.88, mat2, -L * 0.45, rF * 1.75, 0);
  } else {
    const isGT = kind === 'gt';
    const wh = addStandardWheels(group, L * 0.31, -L * 0.31, W * 0.42, rF, rR, wF * 0.9, wR * 0.9, {
      spokes: 6,
      compound: isGT ? 'white' : 'gray',
      nutMat: mat2,
    });
    wheels = wh.wheels;
    frontWheels = wh.frontWheels;
    addBox(group, L * 0.94, L * 0.13, W * 0.92, mat1, 0, rF * 0.98, 0);
    addBox(group, L * 0.92, L * 0.015, W * 0.18, mat2, 0, rF * 1.5, 0);
    addBox(group, L * 0.44, L * 0.12, W * 0.74, mats.glass, -L * 0.03, rF * 1.78, 0);
    addBox(group, L * 0.26, L * 0.038, W * 0.72, mat1, -L * 0.05, rF * 2.15, 0);
    if (isGT) {
      addBox(group, L * 0.1, L * 0.028, W * 0.9, mats.carbon, -L * 0.44, rF * 1.98, 0);
      for (const sgn of [-1, 1]) {
        addBox(group, L * 0.08, L * 0.13, L * 0.02, mats.carbon, -L * 0.43, rF * 1.58, sgn * W * 0.36);
      }
    } else {
      addBox(group, L * 0.06, L * 0.07, W * 0.86, mat2, -L * 0.45, rF * 1.62, 0);
    }
  }

  const brakeLights = addBrakeLights(group, -L * 0.48, rF * 1.15, W * 0.3, L);
  const boostMesh = addBoostMesh(group, -L * 0.49, rF * 0.95, L, W);

  if (kind === 'gt' || kind === 'proto' || kind === 'hyper' || kind === 'stock' || kind === 'truck') {
    const hlMat = new THREE.MeshStandardMaterial({
      color: 0xfff8e2,
      emissive: 0xffe4a8,
      emissiveIntensity: 1.8,
      roughness: 0.15,
    });
    for (const sgn of [-1, 1]) {
      addBox(group, L * 0.04, L * 0.045, W * 0.16, hlMat, L * 0.46, rF * 1.05, sgn * W * 0.3);
    }
  }

  function updateRig(state, dt = 0.016, _scale = 1, carLMeters = 4.6) {
    const steer = state?.steer || 0;
    const steerRad = -steer * 0.42;
    const v = state?.v || 0;
    const wheelLock = state?.wheelLock;
    const wheelSpin = state?.wheelSpin;
    const cornerDmg = state?.cornerDmg;
    for (let i = 0; i < frontWheels.length; i++) frontWheels[i].rotation.y = steerRad;
    for (let i = 0; i < wheels.length; i++) {
      const wa = wheels[i];
      const det = !!(cornerDmg && cornerDmg[i]?.detached);
      wa.uprightGroup.visible = !det;
      if (!det) {
        const rMeters = Math.max(0.1, carLMeters * (wa.r / L));
        let omega = v / rMeters;
        if (wheelLock && wheelLock[i]) omega = 0;
        else if (wheelSpin && wheelSpin[i]) omega = omega * 1.45 + 8;
        wa.spinAngle = (wa.spinAngle - omega * dt) % (Math.PI * 2);
        wa.spinGroup.rotation.z = wa.spinAngle;
      }
    }
  }

  return {
    group,
    mat1,
    mat2,
    brakeLights,
    boostMesh,
    frontWheels,
    wheels: wheels.map(w => w.uprightGroup),
    updateRig,
  };
}

export function buildSafetyCarMesh(L) {
  const built = buildCarMesh('gt', L, 0xe8edf3, 0x0f172a);
  const W = L * ((CAR.gt && CAR.gt.w) || 0.47);
  const carbonMat = makeStdMat(0x16191f, 0.42, 0.25);
  const redTrimMat = makeStdMat(0xe3261b, 0.35, 0.18);
  const ledMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, emissive: 0xe0f2fe, emissiveIntensity: 2.2, roughness: 0.15 });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xffaa00,
    emissive: 0xff8c00,
    emissiveIntensity: 3.0,
    roughness: 0.2,
  });

  // Front carbon splitter, dive planes, and glowing LED DRL headlights
  addBox(built.group, L * 0.09, L * 0.018, W * 1.04, carbonMat, L * 0.47, L * 0.04, 0);
  addBox(built.group, L * 0.06, L * 0.014, W * 0.98, redTrimMat, L * 0.44, L * 0.056, 0);
  for (const sgn of [-1, 1]) {
    addBox(built.group, L * 0.045, L * 0.032, W * 0.19, ledMat, L * 0.44, L * 0.135, sgn * W * 0.34);
  }
  // Sculpted roof lightbar pylon + aerodynamic amber beacon bar
  addBox(built.group, L * 0.08, L * 0.035, W * 0.34, carbonMat, -L * 0.04, L * 0.295, 0);
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.075, L * 0.048, W * 0.56), beaconMat));
  beacon.position.set(-L * 0.04, L * 0.328, 0);
  built.group.add(beacon);
  // Swan-neck GT rear wing + red endplates
  addBox(built.group, L * 0.085, L * 0.018, W * 0.98, carbonMat, -L * 0.46, L * 0.255, 0, 0, 0, 0.12);
  for (const sgn of [-1, 1]) {
    addBox(built.group, L * 0.05, L * 0.09, L * 0.014, carbonMat, -L * 0.44, L * 0.205, sgn * W * 0.22);
    addBox(built.group, L * 0.11, L * 0.075, L * 0.014, redTrimMat, -L * 0.46, L * 0.25, sgn * W * 0.49);
  }

  return {
    group: built.group,
    beacon,
    frontWheels: built.frontWheels,
    brakeLights: built.brakeLights,
    updateRig: built.updateRig,
  };
}

export function buildTruckMesh(L) {
  const W = L * ((CAR.truck && CAR.truck.w) || 0.47);
  const group = new THREE.Group();
  const matCab = makePaintMat(0xf59e0b);
  const matStripe = makeStdMat(0x111827, 0.5, 0.2);
  const matBed = makeStdMat(0x1f2937, 0.65, 0.3);
  const matBoom = makeStdMat(0x94a3b8, 0.38, 0.62);
  const matChrome = makeStdMat(0xe2e8f0, 0.22, 0.85);
  const matGlass = makeStdMat(0x0f172a, 0.12, 0.4);
  const headLed = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff5d6, emissiveIntensity: 2.0, roughness: 0.2 });

  const r = L * 0.14;
  addStandardWheels(group, L * 0.32, -L * 0.3, W * 0.44, r, r, W * 0.17, W * 0.19, {
    spokes: 6,
    compound: 'gray',
  });
  // Sculpted recovery cab, hood, bull-bar, windshield, mirrors & exhaust stacks
  addBox(group, L * 0.16, L * 0.15, W * 0.84, matCab, L * 0.39, r * 1.25, 0);
  addBox(group, L * 0.28, L * 0.25, W * 0.86, matCab, L * 0.19, r * 1.65, 0);
  addBox(group, L * 0.06, L * 0.12, W * 0.90, matChrome, L * 0.48, r * 1.05, 0);
  addBox(group, L * 0.14, L * 0.11, W * 0.78, matGlass, L * 0.27, r * 2.08, 0, 0, 0, -0.22);
  addBox(group, L * 0.36, L * 0.035, W * 0.88, matStripe, L * 0.24, r * 1.38, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.04, L * 0.04, W * 0.16, headLed, L * 0.47, r * 1.38, sgn * W * 0.32);
    addBox(group, L * 0.03, L * 0.28, L * 0.03, matChrome, L * 0.03, r * 1.95, sgn * W * 0.45);
    addBox(group, L * 0.03, L * 0.06, L * 0.05, matStripe, L * 0.28, r * 1.95, sgn * W * 0.49);
  }
  // Flatbed + headache rack + side toolboxes
  addBox(group, L * 0.56, L * 0.08, W * 0.94, matBed, -L * 0.22, r * 1.15, 0);
  addBox(group, L * 0.05, L * 0.20, W * 0.90, matStripe, L * 0.03, r * 1.75, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.48, L * 0.07, L * 0.05, matStripe, -L * 0.22, r * 1.35, sgn * W * 0.44);
  }

  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff9500,
    emissive: 0xff8000,
    emissiveIntensity: 3.2,
    roughness: 0.22,
  });
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.075, L * 0.055, W * 0.62), beaconMat));
  beacon.position.set(L * 0.14, r * 2.65, 0);
  group.add(beacon);

  // Articulated hydraulic wheel-lift tow boom / stinger + crossbar cradle + winch cable
  const boomPivot = new THREE.Group();
  boomPivot.position.set(-L * 0.38, r * 1.25, 0);
  addBox(boomPivot, L * 0.34, L * 0.055, W * 0.14, matBoom, -L * 0.14, 0, 0);
  addBox(boomPivot, L * 0.06, L * 0.045, W * 0.62, matCab, -L * 0.32, -L * 0.01, 0);
  group.add(boomPivot);

  const cableMat = makeStdMat(0x1e293b, 0.75, 0.25);
  const towCable = new THREE.Mesh(new THREE.CylinderGeometry(L * 0.013, L * 0.013, L * 0.68, 6), cableMat);
  towCable.rotation.z = Math.PI / 2;
  towCable.position.set(-L * 0.78, r * 0.95, 0);
  towCable.visible = false;
  group.add(towCable);

  // Two high-vis recovery workers who exit the cab and hook up the tow strap manually
  const workers = [];
  const vestMat = makeStdMat(0xff6b00, 0.7, 0.05);
  const pantMat = makeStdMat(0x1e242c, 0.85, 0.05);
  const helmMat = makeStdMat(0xf8fafc, 0.35, 0.1);
  for (let wi = 0; wi < 2; wi++) {
    const wg = new THREE.Group();
    const sgn = wi === 0 ? 1 : -1;
    addBox(wg, L * 0.06, L * 0.14, L * 0.07, pantMat, 0, L * 0.07, 0);
    addBox(wg, L * 0.07, L * 0.13, L * 0.09, vestMat, 0, L * 0.20, 0);
    addBox(wg, L * 0.065, L * 0.065, L * 0.065, helmMat, 0, L * 0.30, 0);
    wg.position.set(L * 0.18, 0, sgn * W * 0.62);
    wg.visible = false;
    group.add(wg);
    workers.push({ g: wg, sgn });
  }

  function updateTruck(tr, fxT) {
    if (!tr) return;
    const hooked = !!(tr.hooked || tr.state === 'tow');
    towCable.visible = hooked;
    const working = tr.state === 'work';
    const p = tr.crewProg || 0;
    // Hydraulic boom lowers to hitch the car during work, then lifts slightly while towing
    boomPivot.rotation.z = working ? 0.24 * Math.min(1, p * 2.2) : (tr.state === 'tow' ? 0.08 : -0.18);
    for (let wi = 0; wi < workers.length; wi++) {
      const w = workers[wi];
      w.g.visible = working;
      if (!working) continue;
      let walk = 0, kneel = 0;
      if (p < 0.30) walk = p / 0.30;
      else if (p < 0.72) { walk = 1; kneel = Math.sin(((p - 0.30) / 0.42) * Math.PI); }
      else walk = Math.max(0, 1 - (p - 0.72) / 0.28);
      const wx = L * (0.18 - walk * 0.84);
      const wz = w.sgn * W * (0.62 - walk * 0.28);
      const bob = walk > 0.02 && walk < 0.98 ? Math.abs(Math.sin(fxT * 10 + wi * 2)) * L * 0.025 : 0;
      w.g.position.set(wx, bob - kneel * L * 0.04, wz);
      w.g.rotation.z = kneel * 0.45;
    }
  }

  return { group, beacon, updateTruck };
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
