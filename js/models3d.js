// 3D diorama models: physical cars with steering front wheels, OSM-driven circuit scenery,
// regional daylight materials, animated water shader, continuous kerbs/barriers, and bridge/banking geometry.
import * as THREE from 'three';
import { CAR } from './data.js';
import { pose, pitOffsetAt } from './geometry.js';
import { themeFor, buildEnvCache, SUN } from './render-env.js';
import { buildTrackArt } from './render-art.js';

const TRACK_Y = 0.06;
const MED_IDS = new Set(['monza', 'monaco', 'hillcrest']);
const COASTAL_IDS = new Set(['longbeach']);

/* ---------- tiny deterministic helpers ---------- */
function hash2(x, y) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function setShadow(obj, cast = true, recv = true) {
  obj.castShadow = cast;
  obj.receiveShadow = recv;
  return obj;
}

function makeStdMat(color, roughness = 0.6, metalness = 0.1, extra = null) {
  return new THREE.MeshStandardMaterial(Object.assign({ color, roughness, metalness }, extra));
}

function makePaintMat(color) {
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness: 0.28,
    metalness: 0.18,
    clearcoat: 0.88,
    clearcoatRoughness: 0.14,
  });
}

/* ---------- BufferGeometry merging ---------- */
function mergeGeos(list) {
  if (!list || !list.length) return null;
  let totalV = 0, totalI = 0;
  let hasUv = true, hasCol = true;
  for (const g of list) {
    const p = g.getAttribute('position');
    if (!p || !p.count) continue;
    totalV += p.count;
    totalI += g.index ? g.index.count : p.count;
    if (!g.getAttribute('uv')) hasUv = false;
    if (!g.getAttribute('color')) hasCol = false;
  }
  if (!totalV || !totalI) {
    for (const g of list) g.dispose();
    return null;
  }
  const pos = new Float32Array(totalV * 3);
  const norm = new Float32Array(totalV * 3);
  const uv = hasUv ? new Float32Array(totalV * 2) : null;
  const col = hasCol ? new Float32Array(totalV * 3) : null;
  const idx = totalV > 65535 ? new Uint32Array(totalI) : new Uint16Array(totalI);

  let vOff = 0, iOff = 0;
  for (const g of list) {
    const p = g.getAttribute('position');
    if (!p || !p.count) { g.dispose(); continue; }
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const n = g.getAttribute('normal');
    pos.set(p.array, vOff * 3);
    norm.set(n.array, vOff * 3);
    if (uv) uv.set(g.getAttribute('uv').array, vOff * 2);
    if (col) col.set(g.getAttribute('color').array, vOff * 3);
    if (g.index) {
      const src = g.index.array;
      for (let k = 0; k < src.length; k++) idx[iOff + k] = src[k] + vOff;
      iOff += src.length;
    } else {
      for (let k = 0; k < p.count; k++) idx[iOff + k] = vOff + k;
      iOff += p.count;
    }
    vOff += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  if (uv) out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

/* ---------- 3D Car Models ---------- */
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

function addWheels(group, xF, xR, zOff, rF, rR, wF, wR, matTire, matRim) {
  const frontWheels = [];
  for (const sgn of [-1, 1]) {
    const piv = new THREE.Group();
    piv.position.set(xF, rF, sgn * zOff);
    addCyl(piv, rF, rF, wF, 14, matTire, 0, 0, 0, Math.PI / 2, 0, 0);
    addCyl(piv, rF * 0.56, rF * 0.56, wF + 0.008, 10, matRim, 0, 0, 0, Math.PI / 2, 0, 0);
    group.add(piv);
    frontWheels.push(piv);
  }
  for (const sgn of [-1, 1]) {
    addCyl(group, rR, rR, wR, 14, matTire, xR, rR, sgn * zOff, Math.PI / 2, 0, 0);
    addCyl(group, rR * 0.56, rR * 0.56, wR + 0.008, 10, matRim, xR, rR, sgn * zOff, Math.PI / 2, 0, 0);
  }
  return frontWheels;
}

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

export function buildCarMesh(kind, L, c1, c2) {
  const spec = CAR[kind] || {};
  const W = L * (spec.w || 0.45);
  const group = new THREE.Group();

  const mat1 = makePaintMat(c1);
  const mat2 = makePaintMat(c2);
  const matCarbon = makeStdMat(0x1b1f27, 0.55, 0.25);
  const matTire = makeStdMat(0x16171b, 0.88, 0.04);
  const matRim = makeStdMat(0xd8e1ec, 0.28, 0.75);
  const matGlass = new THREE.MeshPhysicalMaterial({
    color: 0x0d1624,
    roughness: 0.08,
    metalness: 0.2,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
  });

  const rF = kind === 'kart' ? L * 0.115 : L * 0.132;
  const rR = kind === 'kart' ? L * 0.125 : L * 0.142;
  const wF = kind === 'kart' ? W * 0.18 : W * 0.155;
  const wR = kind === 'kart' ? W * 0.21 : W * 0.185;
  let frontWheels = [];

  if (kind === 'kart') {
    frontWheels = addWheels(group, L * 0.31, -L * 0.31, W * 0.44, rF, rR, wF, wR, matTire, matRim);
    // Tubular chassis rails
    addBox(group, L * 0.84, L * 0.045, W * 0.36, matCarbon, 0, rF * 0.72, 0);
    // Nose fairing & front bumper
    addBox(group, L * 0.26, L * 0.09, W * 0.52, mat1, L * 0.36, rF * 1.05, 0);
    addBox(group, L * 0.42, L * 0.085, W * 0.22, mat2, L * 0.16, rF * 1.18, 0);
    // Sidepods
    addBox(group, L * 0.38, L * 0.09, W * 0.18, mat1, -L * 0.02, rF * 1.05, -W * 0.33);
    addBox(group, L * 0.38, L * 0.09, W * 0.18, mat1, -L * 0.02, rF * 1.05, W * 0.33);
    // Engine & seat
    addBox(group, L * 0.18, L * 0.12, W * 0.24, matCarbon, -L * 0.26, rF * 1.4, W * 0.12);
    // Driver torso & helmet with visor
    addBox(group, L * 0.16, L * 0.15, W * 0.26, matCarbon, -L * 0.04, rF * 1.55, 0);
    const helm = setShadow(new THREE.Mesh(new THREE.SphereGeometry(L * 0.082, 12, 10), mat2));
    helm.position.set(-L * 0.02, rF * 2.55, 0);
    group.add(helm);
    addBox(group, L * 0.06, L * 0.04, L * 0.11, matGlass, L * 0.045, rF * 2.58, 0);
  } else if (kind === 'formula' || kind === 'gp' || kind === 'indy') {
    const isGP = kind === 'gp';
    const isIndy = kind === 'indy';
    frontWheels = addWheels(group, L * 0.33, -L * 0.33, W * 0.43, rF, rR, wF, wR, matTire, matRim);
    // Floor plank & diffuser
    addBox(group, L * 0.68, L * 0.028, W * 0.66, matCarbon, -L * 0.06, rF * 0.46, 0);
    // Tapered monocoque & nose
    addBox(group, L * 0.68, L * 0.105, W * 0.26, mat1, -L * 0.02, rF * 1.02, 0);
    addBox(group, L * 0.28, L * 0.065, W * 0.15, mat1, L * 0.35, rF * 0.85, 0, 0, 0, -0.1);
    // Sculpted sidepods + accent stripe
    addBox(group, L * 0.38, L * 0.105, W * (isGP ? 0.56 : 0.48), mat1, -L * 0.07, rF * 1.0, 0);
    addBox(group, L * 0.28, L * 0.032, W * (isGP ? 0.54 : 0.46), mat2, -L * 0.06, rF * 1.38, 0);
    // Front wing + endplates
    addBox(group, L * 0.11, L * 0.026, W * (isGP ? 0.96 : 0.88), isIndy ? mat1 : mat2, L * 0.46, rF * 0.45, 0);
    for (const sgn of [-1, 1]) {
      addBox(group, L * 0.14, L * 0.07, L * 0.018, mat2, L * 0.45, rF * 0.62, sgn * W * (isGP ? 0.48 : 0.44));
    }
    // Rear wing + endplates
    addBox(group, L * 0.11, L * 0.028, W * (isGP ? 0.78 : 0.72), isGP ? matCarbon : mat2, -L * 0.44, rF * 2.1, 0);
    for (const sgn of [-1, 1]) {
      addBox(group, L * 0.13, L * 0.16, L * 0.02, mat2, -L * 0.44, rF * 1.65, sgn * W * (isGP ? 0.39 : 0.36));
    }
    // Airbox / shark fin & helmet
    addBox(group, L * (isGP ? 0.28 : 0.18), L * 0.125, W * 0.09, mat1, -L * 0.18, rF * 1.68, 0);
    const helm = setShadow(new THREE.Mesh(new THREE.SphereGeometry(L * 0.056, 10, 8), mat2));
    helm.position.set(L * 0.01, rF * 1.72, 0);
    group.add(helm);
    if (isIndy) {
      addBox(group, L * 0.16, L * 0.075, W * 0.22, matGlass, L * 0.06, rF * 1.66, 0);
    } else {
      addBox(group, L * 0.15, L * 0.022, W * 0.18, matCarbon, L * 0.04, rF * 1.92, 0);
    }
  } else if (kind === 'proto' || kind === 'hyper') {
    const isHyper = kind === 'hyper';
    frontWheels = addWheels(group, L * 0.32, -L * 0.32, W * 0.41, rF, rR, wF * 0.9, wR * 0.9, matTire, matRim);
    addBox(group, L * 0.94, L * 0.11, W * 0.94, mat1, 0, rF * 0.92, 0);
    // Front fender arches
    for (const sgn of [-1, 1]) {
      addBox(group, L * 0.28, L * 0.075, W * 0.27, mat2, L * 0.27, rF * 1.4, sgn * W * 0.33);
    }
    // Teardrop canopy
    addBox(group, L * 0.42, L * 0.125, W * 0.44, matGlass, 0, rF * 1.62, 0);
    // Shark fin + rear wing
    addBox(group, L * 0.34, L * 0.13, W * 0.045, mat2, -L * 0.27, rF * 1.72, 0);
    addBox(group, L * 0.11, L * 0.028, W * (isHyper ? 0.92 : 0.86), matCarbon, -L * 0.44, rF * 2.02, 0);
    for (const sgn of [-1, 1]) {
      addBox(group, L * 0.11, L * 0.15, L * 0.02, mat2, -L * 0.44, rF * 1.56, sgn * W * 0.42);
    }
  } else if (kind === 'truck') {
    frontWheels = addWheels(group, L * 0.31, -L * 0.31, W * 0.42, rF, rR, wF * 0.9, wR * 0.9, matTire, matRim);
    addBox(group, L * 0.94, L * 0.135, W * 0.92, mat1, 0, rF * 1.02, 0);
    addBox(group, L * 0.36, L * 0.155, W * 0.78, mat1, L * 0.08, rF * 1.92, 0);
    addBox(group, L * 0.28, L * 0.115, W * 0.75, matGlass, L * 0.12, rF * 1.96, 0);
    addBox(group, L * 0.38, L * 0.032, W * 0.84, mat2, -L * 0.27, rF * 1.55, 0);
    addBox(group, L * 0.06, L * 0.08, W * 0.88, mat2, -L * 0.45, rF * 1.75, 0);
  } else {
    // gt & stock
    const isGT = kind === 'gt';
    frontWheels = addWheels(group, L * 0.31, -L * 0.31, W * 0.42, rF, rR, wF * 0.9, wR * 0.9, matTire, matRim);
    addBox(group, L * 0.94, L * 0.13, W * 0.92, mat1, 0, rF * 0.98, 0);
    // Center racing stripe
    addBox(group, L * 0.92, L * 0.015, W * 0.18, mat2, 0, rF * 1.5, 0);
    // Cabin glass + roof
    addBox(group, L * 0.44, L * 0.12, W * 0.74, matGlass, -L * 0.03, rF * 1.78, 0);
    addBox(group, L * 0.26, L * 0.038, W * 0.72, mat1, -L * 0.05, rF * 2.15, 0);
    if (isGT) {
      addBox(group, L * 0.1, L * 0.028, W * 0.9, matCarbon, -L * 0.44, rF * 1.98, 0);
      for (const sgn of [-1, 1]) {
        addBox(group, L * 0.08, L * 0.13, L * 0.02, matCarbon, -L * 0.43, rF * 1.58, sgn * W * 0.36);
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

  return { group, mat1, mat2, brakeLights, boostMesh, frontWheels };
}

export function buildSafetyCarMesh(L) {
  const { group, frontWheels } = buildCarMesh('gt', L, 0xf1f5f9, 0x0f172a);
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xffaa00,
    emissive: 0xff8c00,
    emissiveIntensity: 3.0,
    roughness: 0.25,
  });
  const W = L * ((CAR.gt && CAR.gt.w) || 0.47);
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.09, L * 0.06, W * 0.5), beaconMat));
  beacon.position.set(-L * 0.04, L * 0.132 * 2.38, 0);
  group.add(beacon);
  return { group, beacon, frontWheels };
}

export function buildTruckMesh(L) {
  const W = L * ((CAR.truck && CAR.truck.w) || 0.47);
  const group = new THREE.Group();
  const matCab = makePaintMat(0xf59e0b);
  const matBed = makeStdMat(0x1f2937, 0.6, 0.25);
  const matBoom = makeStdMat(0x94a3b8, 0.4, 0.55);
  const matTire = makeStdMat(0x16171b, 0.85, 0.05);
  const matRim = makeStdMat(0xd8e1ec, 0.3, 0.7);
  const matGlass = makeStdMat(0x0f172a, 0.15, 0.35);

  const r = L * 0.14;
  addWheels(group, L * 0.32, -L * 0.3, W * 0.43, r, r, W * 0.16, W * 0.18, matTire, matRim);
  addBox(group, L * 0.36, L * 0.22, W * 0.86, matCab, L * 0.24, r * 1.5, 0);
  addBox(group, L * 0.2, L * 0.11, W * 0.78, matGlass, L * 0.28, r * 1.9, 0);
  addBox(group, L * 0.58, L * 0.08, W * 0.92, matBed, -L * 0.22, r * 1.15, 0);
  addBox(group, L * 0.14, L * 0.1, W * 0.18, matBoom, -L * 0.38, r * 1.45, 0);

  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff9500,
    emissive: 0xff8000,
    emissiveIntensity: 3.0,
    roughness: 0.25,
  });
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.08, L * 0.06, W * 0.44), beaconMat));
  beacon.position.set(L * 0.22, r * 2.45, 0);
  group.add(beacon);
  return { group, beacon };
}

/* ---------- Procedural PBR Textures ---------- */
function makeCanvasTex(size, drawFn, repeat = 1, srgb = true) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  drawFn(c.getContext('2d'), size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (repeat !== 1) tex.repeat.set(repeat, repeat);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createGrassTextures(theme, isStreet) {
  const map = makeCanvasTex(512, (ctx, S) => {
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, S, S);
    if (isStreet) {
      // Subtle warm urban plaza slabs
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.lineWidth = 2;
      for (let i = 0; i <= S; i += 64) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, S); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(S, i); ctx.stroke();
      }
      for (let y = 0; y < S; y += 8) {
        for (let x = 0; x < S; x += 8) {
          const n = hash2(x, y);
          if (n > 0.7) { ctx.fillStyle = 'rgba(255,255,255,0.025)'; ctx.fillRect(x, y, 8, 8); }
          else if (n < 0.28) { ctx.fillStyle = 'rgba(0,0,0,0.035)'; ctx.fillRect(x, y, 8, 8); }
        }
      }
    } else {
      // Soft natural meadow variation + gentle mowed bands
      ctx.fillStyle = theme.stripe;
      ctx.globalAlpha = 0.35;
      for (let i = -S; i < S * 2; i += 96) {
        ctx.beginPath();
        ctx.moveTo(i, 0); ctx.lineTo(i + 48, 0); ctx.lineTo(i + 48 + S, S); ctx.lineTo(i + S, S);
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      for (let y = 0; y < S; y += 6) {
        for (let x = 0; x < S; x += 6) {
          const n = hash2(x + 17, y + 41);
          if (n > 0.68) {
            ctx.fillStyle = 'rgba(255,248,200,0.055)';
            ctx.fillRect(x, y, 6, 4);
          } else if (n < 0.26) {
            ctx.fillStyle = 'rgba(18,38,16,0.065)';
            ctx.fillRect(x, y, 5, 6);
          }
        }
      }
    }
  }, 14, true);
  return { map };
}

function createAsphaltTextures() {
  const map = makeCanvasTex(256, (ctx, S) => {
    ctx.fillStyle = '#383d46';
    ctx.fillRect(0, 0, S, S);
    for (let y = 0; y < S; y += 2) {
      for (let x = 0; x < S; x += 2) {
        const n = hash2(x + 13, y + 29);
        if (n > 0.72) {
          ctx.fillStyle = 'rgba(255,255,255,0.075)';
          ctx.fillRect(x, y, 2, 2);
        } else if (n < 0.26) {
          ctx.fillStyle = 'rgba(0,0,0,0.11)';
          ctx.fillRect(x, y, 2, 2);
        }
      }
    }
    // Faint longitudinal paving seams
    ctx.fillStyle = 'rgba(0,0,0,0.05)';
    ctx.fillRect(0, 0, S, 3);
    ctx.fillRect(0, S / 2, S, 2);
  }, 1, true);

  const bump = makeCanvasTex(256, (ctx, S) => {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, S, S);
    for (let y = 0; y < S; y += 2) {
      for (let x = 0; x < S; x += 2) {
        const v = Math.round(90 + hash2(x + 71, y + 19) * 80);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(x, y, 2, 2);
      }
    }
  }, 1, false);
  return { map, bump };
}

function createGravelTexture(theme) {
  return makeCanvasTex(256, (ctx, S) => {
    ctx.fillStyle = theme.gravel;
    ctx.fillRect(0, 0, S, S);
    // Subtle safety-trap rake grooves
    ctx.fillStyle = theme.gravelDark;
    ctx.globalAlpha = 0.16;
    for (let y = 0; y < S; y += 16) ctx.fillRect(0, y, S, 4);
    ctx.globalAlpha = 1;
    for (let y = 0; y < S; y += 3) {
      for (let x = 0; x < S; x += 3) {
        const n = hash2(x + 101, y + 47);
        if (n > 0.72) { ctx.fillStyle = theme.gravelLight; ctx.fillRect(x, y, 2, 2); }
        else if (n < 0.25) { ctx.fillStyle = theme.gravelDark; ctx.fillRect(x, y, 2, 2); }
      }
    }
  }, 1, true);
}

function createFarmlandTexture(theme) {
  return makeCanvasTex(256, (ctx, S) => {
    ctx.fillStyle = theme.farmland;
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = 'rgba(0,0,0,0.065)';
    for (let y = 0; y < S; y += 14) ctx.fillRect(0, y, S, 5);
    ctx.fillStyle = 'rgba(255,248,210,0.05)';
    for (let y = 6; y < S; y += 14) ctx.fillRect(0, y, S, 3);
  }, 1, true);
}

function createPaddockTexture(theme) {
  return makeCanvasTex(256, (ctx, S) => {
    ctx.fillStyle = theme.paddock;
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = 'rgba(30,36,44,0.12)';
    ctx.lineWidth = 2;
    for (let i = 0; i <= S; i += 64) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(S, i); ctx.stroke();
    }
  }, 1, true);
}

function createFacadeTexture() {
  return makeCanvasTex(128, (ctx, S) => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, S, S);
    // Subtle architectural floor bands & windows (multiplied by vertex color)
    for (let y = 10; y < S - 10; y += 22) {
      ctx.fillStyle = 'rgba(32,46,66,0.34)';
      for (let x = 8; x < S - 8; x += 20) {
        ctx.fillRect(x, y, 12, 11);
      }
      ctx.fillStyle = 'rgba(0,0,0,0.07)';
      ctx.fillRect(0, y + 14, S, 2);
    }
  }, 1, true);
}

function createCheckerTexture() {
  return makeCanvasTex(128, (ctx, S) => {
    const rows = 4, cols = 16;
    const cw = S / cols, ch = S / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#f8fafc' : '#14171d';
        ctx.fillRect(c * cw, r * ch, cw, ch);
      }
    }
  }, 1, true);
}

function createBrakeBoardTexture(dist) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 96;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#f6f7f9';
  ctx.fillRect(0, 0, 128, 96);
  ctx.strokeStyle = '#181c24';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 120, 88);
  ctx.fillStyle = '#d93832';
  ctx.fillRect(8, 8, 112, 12);
  ctx.fillStyle = '#14171d';
  ctx.font = '900 48px "Titillium Web", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(dist), 64, 58);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ---------- Animated Sunlit Water Shader ---------- */
function createWaterMaterial(theme) {
  const uniforms = {
    uTime: { value: 0 },
    uDeep: { value: new THREE.Color(theme.water).multiplyScalar(0.76) },
    uShallow: { value: new THREE.Color(theme.water).lerp(new THREE.Color(theme.waterRim), 0.35) },
    uSpec: { value: new THREE.Color(0xfff4d6) },
    uSunDir: { value: new THREE.Vector3(SUN.dx, 0.9, SUN.dy).normalize() },
  };
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uDeep;
      uniform vec3 uShallow;
      uniform vec3 uSpec;
      uniform vec3 uSunDir;
      varying vec3 vWorldPos;
      void main() {
        vec2 p = vWorldPos.xz;
        float w1 = sin(p.x * 0.72 + uTime * 1.1 + cos(p.y * 0.55 - uTime * 0.7));
        float w2 = cos(p.y * 0.95 - uTime * 0.9 + sin(p.x * 0.45 + uTime * 0.6));
        float wave = 0.5 + 0.25 * w1 + 0.25 * w2;
        vec3 col = mix(uDeep, uShallow, wave * 0.68);
        vec3 n = normalize(vec3((w1 - w2) * 0.08, 1.0, (w1 + w2) * 0.08));
        vec3 v = normalize(vec3(0.32, 0.72, 0.61));
        vec3 h = normalize(uSunDir + v);
        float spec = pow(max(dot(n, h), 0.0), 42.0);
        float glint = smoothstep(0.84, 0.99, wave) * 0.14;
        col += uSpec * (spec * 0.55 + glint);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/* ---------- Geometry Builders (Correct +Y Upward Winding!) ---------- */
function cleanRing(ring) {
  if (!ring || ring.length < 3) return null;
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1e-4) {
      out.push(p);
    }
  }
  if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-4) {
    out.pop();
  }
  return out.length >= 3 ? out : null;
}

function triangulatePolyGeo(outer, holes, toWorld, y, tileM = 30) {
  const cOuter = cleanRing(outer);
  if (!cOuter) return null;
  const contour = cOuter.map(([x, py]) => new THREE.Vector2(x, py));
  const holeContours = [];
  const allPts = [...cOuter];
  if (holes && holes.length) {
    for (const h of holes) {
      const ch = cleanRing(h);
      if (ch) {
        holeContours.push(ch.map(([x, py]) => new THREE.Vector2(x, py)));
        for (const p of ch) allPts.push(p);
      }
    }
  }
  let faces;
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, holeContours);
  } catch {
    return null;
  }
  if (!faces || !faces.length) return null;

  const n = allPts.length;
  const pos = new Float32Array(n * 3);
  const norm = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const [mx, my] = allPts[i];
    const w = toWorld(mx, my);
    pos[i * 3] = w.x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = w.z;
    norm[i * 3 + 1] = 1;
    uv[i * 2] = mx / tileM;
    uv[i * 2 + 1] = my / tileM;
  }
  const idx = new Uint32Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    // Reverse ShapeUtils CCW (x,y) -> (+Y) facing in (x,0,z)
    idx[i * 3] = faces[i][0];
    idx[i * 3 + 1] = faces[i][2];
    idx[i * 3 + 2] = faces[i][1];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

function extrudeBuildingGeos(outer, holes, toWorld, y0, height, wallCol, roofCol, scale) {
  const cOuter = cleanRing(outer);
  if (!cOuter) return null;
  const contour = cOuter.map(([x, py]) => new THREE.Vector2(x, py));
  // Ensure consistent signed area for outward wall normals
  let area2 = 0;
  for (let i = 0; i < cOuter.length; i++) {
    const a = cOuter[i], b = cOuter[(i + 1) % cOuter.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  const wallRing = area2 < 0 ? [...cOuter].reverse() : cOuter;
  const holeContours = [];
  const allPts = [...cOuter];
  if (holes && holes.length) {
    for (const h of holes) {
      const ch = cleanRing(h);
      if (ch) {
        holeContours.push(ch.map(([x, py]) => new THREE.Vector2(x, py)));
        for (const p of ch) allPts.push(p);
      }
    }
  }
  let faces;
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, holeContours);
  } catch {
    return null;
  }
  if (!faces || !faces.length) return null;

  // Roof geometry
  const rn = allPts.length;
  const rPos = new Float32Array(rn * 3);
  const rNorm = new Float32Array(rn * 3);
  const rUv = new Float32Array(rn * 2);
  const rCol = new Float32Array(rn * 3);
  const yTop = y0 + height;
  for (let i = 0; i < rn; i++) {
    const w = toWorld(allPts[i][0], allPts[i][1]);
    rPos[i * 3] = w.x; rPos[i * 3 + 1] = yTop; rPos[i * 3 + 2] = w.z;
    rNorm[i * 3 + 1] = 1;
    rUv[i * 2] = allPts[i][0] / 24; rUv[i * 2 + 1] = allPts[i][1] / 24;
    rCol[i * 3] = roofCol.r; rCol[i * 3 + 1] = roofCol.g; rCol[i * 3 + 2] = roofCol.b;
  }
  const rIdx = new Uint32Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    rIdx[i * 3] = faces[i][0];
    rIdx[i * 3 + 1] = faces[i][2];
    rIdx[i * 3 + 2] = faces[i][1];
  }
  const roofGeo = new THREE.BufferGeometry();
  roofGeo.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
  roofGeo.setAttribute('normal', new THREE.BufferAttribute(rNorm, 3));
  roofGeo.setAttribute('uv', new THREE.BufferAttribute(rUv, 2));
  roofGeo.setAttribute('color', new THREE.BufferAttribute(rCol, 3));
  roofGeo.setIndex(new THREE.BufferAttribute(rIdx, 1));

  // Wall quads with subtle bottom-to-top AO shading & architectural window UVs
  const m = wallRing.length;
  const wPos = new Float32Array(m * 4 * 3);
  const wNorm = new Float32Array(m * 4 * 3);
  const wUv = new Float32Array(m * 4 * 2);
  const wCol = new Float32Array(m * 4 * 3);
  const wIdx = new Uint32Array(m * 6);
  const hMeters = height / Math.max(1e-5, scale);
  const vTile = Math.max(0.5, hMeters / 12);

  for (let i = 0; i < m; i++) {
    const a = wallRing[i], b = wallRing[(i + 1) % m];
    const wa = toWorld(a[0], a[1]), wb = toWorld(b[0], b[1]);
    const dx = wb.x - wa.x, dz = wb.z - wa.z;
    const segLen = Math.hypot(dx, dz) || 1e-5;
    // For CCW in (x,z) with +z down, outward normal is (dz, -dx)
    const nx = dz / segLen, nz = -dx / segLen;
    const uTile = Math.max(0.5, Math.hypot(b[0] - a[0], b[1] - a[1]) / 14);
    const base = i * 4;
    const pts4 = [
      [wa.x, y0, wa.z, 0, 0, 0.74],
      [wb.x, y0, wb.z, uTile, 0, 0.74],
      [wb.x, yTop, wb.z, uTile, vTile, 1.0],
      [wa.x, yTop, wa.z, 0, vTile, 1.0],
    ];
    for (let k = 0; k < 4; k++) {
      const vi = base + k;
      wPos[vi * 3] = pts4[k][0]; wPos[vi * 3 + 1] = pts4[k][1]; wPos[vi * 3 + 2] = pts4[k][2];
      wNorm[vi * 3] = nx; wNorm[vi * 3 + 1] = 0; wNorm[vi * 3 + 2] = nz;
      wUv[vi * 2] = pts4[k][3]; wUv[vi * 2 + 1] = pts4[k][4];
      const ao = pts4[k][5];
      wCol[vi * 3] = wallCol.r * ao; wCol[vi * 3 + 1] = wallCol.g * ao; wCol[vi * 3 + 2] = wallCol.b * ao;
    }
    wIdx[i * 6] = base; wIdx[i * 6 + 1] = base + 2; wIdx[i * 6 + 2] = base + 1;
    wIdx[i * 6 + 3] = base; wIdx[i * 6 + 4] = base + 3; wIdx[i * 6 + 5] = base + 2;
  }
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.BufferAttribute(wPos, 3));
  wallGeo.setAttribute('normal', new THREE.BufferAttribute(wNorm, 3));
  wallGeo.setAttribute('uv', new THREE.BufferAttribute(wUv, 2));
  wallGeo.setAttribute('color', new THREE.BufferAttribute(wCol, 3));
  wallGeo.setIndex(new THREE.BufferAttribute(wIdx, 1));

  return { wallGeo, roofGeo };
}

// Flat ribbon with upward (+Y) normals and clean world-space UVs
function buildFlatRibbonGeo(leftPts, rightPts, yLeftFn, yRightFn, closed = false, uScale = 0.08) {
  const n = leftPts.length;
  if (n < 2) return null;
  const pos = new Float32Array(n * 2 * 3);
  const uv = new Float32Array(n * 2 * 2);
  let dist = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const mx0 = (leftPts[i - 1].x + rightPts[i - 1].x) * 0.5;
      const mz0 = (leftPts[i - 1].z + rightPts[i - 1].z) * 0.5;
      const mx1 = (leftPts[i].x + rightPts[i].x) * 0.5;
      const mz1 = (leftPts[i].z + rightPts[i].z) * 0.5;
      dist += Math.hypot(mx1 - mx0, mz1 - mz0);
    }
    const yl = yLeftFn(i), yr = yRightFn ? yRightFn(i) : yl;
    pos[i * 6] = leftPts[i].x; pos[i * 6 + 1] = yl; pos[i * 6 + 2] = leftPts[i].z;
    pos[i * 6 + 3] = rightPts[i].x; pos[i * 6 + 4] = yr; pos[i * 6 + 5] = rightPts[i].z;
    uv[i * 4] = dist * uScale; uv[i * 4 + 1] = 0;
    uv[i * 4 + 2] = dist * uScale; uv[i * 4 + 3] = 1;
  }
  const segs = closed ? n : n - 1;
  const idx = new Uint32Array(segs * 6);
  for (let i = 0; i < segs; i++) {
    const a = i * 2, b = i * 2 + 1;
    const c = ((i + 1) % n) * 2, d = ((i + 1) % n) * 2 + 1;
    // Upward (+Y) winding: (a, b, c) and (b, d, c)
    idx[i * 6] = a; idx[i * 6 + 1] = b; idx[i * 6 + 2] = c;
    idx[i * 6 + 3] = b; idx[i * 6 + 4] = d; idx[i * 6 + 5] = c;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  return geo;
}

// Smooth mitered 3D extruded wall along a polyline (zero X-intersections!)
function buildWallRibbonGeo(pts, yBaseFn, height, halfThick, colA, colB = null, stripeLen = 0, closed = false) {
  const n = pts.length;
  if (n < 2) return null;
  const left = new Array(n), right = new Array(n);
  const dirs = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? pts[i - 1] : (closed ? pts[n - 1] : pts[0]);
    const next = i + 1 < n ? pts[i + 1] : (closed ? pts[0] : pts[n - 1]);
    let tx = next.x - prev.x, tz = next.z - prev.z;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    dirs[i] = { nx: -tz, nz: tx };
    left[i] = { x: pts[i].x - dirs[i].nx * halfThick, z: pts[i].z - dirs[i].nz * halfThick };
    right[i] = { x: pts[i].x + dirs[i].nx * halfThick, z: pts[i].z + dirs[i].nz * halfThick };
  }

  const segs = closed ? n : n - 1;
  // 3 visible quads per segment (top, left side, right side) = 12 verts, 18 indices per seg
  const pos = new Float32Array(segs * 12 * 3);
  const norm = new Float32Array(segs * 12 * 3);
  const col = new Float32Array(segs * 12 * 3);
  const idx = new Uint32Array(segs * 18);

  let runDist = 0;
  let vi = 0, ii = 0;
  const pushQuad = (p0, p1, p2, p3, nx, ny, nz, c) => {
    const base = vi;
    const arr = [p0, p1, p2, p3];
    for (let k = 0; k < 4; k++) {
      pos[vi * 3] = arr[k][0]; pos[vi * 3 + 1] = arr[k][1]; pos[vi * 3 + 2] = arr[k][2];
      norm[vi * 3] = nx; norm[vi * 3 + 1] = ny; norm[vi * 3 + 2] = nz;
      col[vi * 3] = c.r; col[vi * 3 + 1] = c.g; col[vi * 3 + 2] = c.b;
      vi++;
    }
    idx[ii++] = base; idx[ii++] = base + 1; idx[ii++] = base + 2;
    idx[ii++] = base; idx[ii++] = base + 2; idx[ii++] = base + 3;
  };

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    const segL = Math.hypot(pts[j].x - pts[i].x, pts[j].z - pts[i].z);
    const y0 = yBaseFn(i), y1 = yBaseFn(j);
    const t0 = y0 + height, t1 = y1 + height;
    const c = (colB && stripeLen > 0 && Math.floor(runDist / stripeLen) % 2 === 1) ? colB : colA;
    runDist += segL;

    const l0 = left[i], l1 = left[j], r0 = right[i], r1 = right[j];
    const snx = (dirs[i].nx + dirs[j].nx) * 0.5;
    const snz = (dirs[i].nz + dirs[j].nz) * 0.5;
    const sl = Math.hypot(snx, snz) || 1;
    const onx = snx / sl, onz = snz / sl;

    // Top face (+Y)
    pushQuad([l0.x, t0, l0.z], [r0.x, t0, r0.z], [r1.x, t1, r1.z], [l1.x, t1, l1.z], 0, 1, 0, c);
    // Right face (+normal)
    pushQuad([r0.x, y0, r0.z], [r1.x, y1, r1.z], [r1.x, t1, r1.z], [r0.x, t0, r0.z], onx, 0, onz, c);
    // Left face (-normal)
    pushQuad([l1.x, y1, l1.z], [l0.x, y0, l0.z], [l0.x, t0, l0.z], [l1.x, t1, l1.z], -onx, 0, -onz, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

/* ---------- Organic Multi-Lobe Tree Geometries ---------- */
function buildDeciduousCrownGeo() {
  const parts = [];
  const specs = [
    [0, 1.0, 0, 0.92],
    [0.52, 0.72, 0.35, 0.64],
    [-0.48, 0.78, 0.38, 0.62],
    [0.12, 0.72, -0.52, 0.66],
    [0.05, 1.48, 0.04, 0.58],
  ];
  for (const [ox, oy, oz, rad] of specs) {
    const g = new THREE.IcosahedronGeometry(rad, 1);
    g.translate(ox, oy, oz);
    const p = g.getAttribute('position');
    const col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      // Warm sunlit top crown -> rich shaded base
      const hFrac = Math.max(0, Math.min(1, (p.getY(i) - 0.1) / 2.0));
      const shade = 0.64 + hFrac * 0.48;
      col[i * 3] = shade * (0.96 + hFrac * 0.08);
      col[i * 3 + 1] = shade * (0.98 + hFrac * 0.06);
      col[i * 3 + 2] = shade * 0.92;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }
  return mergeGeos(parts);
}

function buildCypressCrownGeo() {
  const parts = [];
  const tiers = [
    [0.65, 1.15, 0.55],
    [0.52, 1.1, 1.25],
    [0.36, 1.05, 1.92],
  ];
  for (const [r, h, cy] of tiers) {
    const g = new THREE.ConeGeometry(r, h, 8);
    g.translate(0, cy, 0);
    const p = g.getAttribute('position');
    const col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const hFrac = Math.max(0, Math.min(1, p.getY(i) / 2.5));
      const shade = 0.65 + hFrac * 0.46;
      col[i * 3] = shade;
      col[i * 3 + 1] = shade * 1.03;
      col[i * 3 + 2] = shade * 0.94;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }
  return mergeGeos(parts);
}

/* ---------- Fast Track & Pit Corridor Clearance Grid ---------- */
function makeTrackClearance(G) {
  const cell = Math.max(12, G.hw * 2.5);
  const trackGrid = new Map();
  const pitGrid = new Map();
  const addPt = (grid, x, y, idx) => {
    const ix = Math.floor(x / cell), iy = Math.floor(y / cell);
    const key = `${ix},${iy}`;
    let arr = grid.get(key);
    if (!arr) { arr = []; grid.set(key, arr); }
    arr.push(x, y, idx);
  };
  for (let i = 0; i < G.N; i++) addPt(trackGrid, G.cx[i], G.cy[i], i);
  const pitStep = Math.max(1.5, Math.min(3.0, G.pit.halfW));
  for (let s = G.pit.entryStartS; s <= G.pit.exitEndS; s += pitStep) {
    const p = pose(G, s, pitOffsetAt(G, s));
    addPt(pitGrid, p.x, p.y, -1);
  }

  function queryGrid(grid, mx, my, skipIdx = -1, skipRange = 0) {
    const ix = Math.floor(mx / cell), iy = Math.floor(my / cell);
    let best2 = Infinity, bx = mx, by = my;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const arr = grid.get(`${ix + dx},${iy + dy}`);
        if (!arr) continue;
        for (let k = 0; k < arr.length; k += 3) {
          if (skipIdx >= 0 && skipRange > 0) {
            let di = Math.abs(arr[k + 2] - skipIdx);
            if (di > G.N * 0.5) di = G.N - di;
            if (di <= skipRange) continue;
          }
          const ddx = mx - arr[k], ddy = my - arr[k + 1];
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 < best2) { best2 = d2; bx = arr[k]; by = arr[k + 1]; }
        }
      }
    }
    return { dist: Math.sqrt(best2), tx: bx, ty: by };
  }

  const nearestTrack = (mx, my) => {
    const t = queryGrid(trackGrid, mx, my);
    const p = queryGrid(pitGrid, mx, my);
    return p.dist < t.dist ? p : t;
  };
  const pitClearance = (mx, my) => queryGrid(pitGrid, mx, my).dist - G.pit.halfW;
  const trackClearance = (mx, my) => queryGrid(trackGrid, mx, my).dist - G.hw;
  const otherTrackClearance = (mx, my, selfIdx) => queryGrid(trackGrid, mx, my, selfIdx, Math.max(6, Math.ceil(G.hw * 2.5 / G.ds))).dist - G.hw;
  const asphaltClearance = (mx, my) => Math.min(trackClearance(mx, my), pitClearance(mx, my));

  const isPolyClear = (outer, marginM) => {
    if (!outer || outer.length < 3) return false;
    let cx = 0, cy = 0;
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i], b = outer[(i + 1) % outer.length];
      cx += a[0]; cy += a[1];
      if (asphaltClearance(a[0], a[1]) < marginM) return false;
      const segL = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const subs = Math.min(8, Math.max(1, Math.ceil(segL / 6)));
      for (let s = 1; s < subs; s++) {
        const f = s / subs;
        if (asphaltClearance(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f) < marginM) return false;
      }
    }
    cx /= outer.length; cy /= outer.length;
    return asphaltClearance(cx, cy) >= marginM;
  };

  return { nearestTrack, pitClearance, trackClearance, otherTrackClearance, asphaltClearance, isPolyClear };
}

/* ---------- Main Track & OSM Diorama Builder ---------- */
export function buildTrackScene(G, T, toWorld, scale) {
  const group = new THREE.Group();
  const theme = themeFor(T);
  const envCache = buildEnvCache(T.env);
  const art = buildTrackArt(G, T);
  const N = G.N;
  const hw = G.hw * scale;
  const isStreet = T.type === 'street';
  const isOval = T.type === 'oval';
  const isMed = MED_IDS.has(T.id);
  const isCoastal = COASTAL_IDS.has(T.id);
  const { nearestTrack, pitClearance, otherTrackClearance, asphaltClearance, isPolyClear } = makeTrackClearance(G);
  const minDistToTrack = (mx, my) => nearestTrack(mx, my).dist;
  const sRelOf = s => ((((s + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
  const inPitCorridor = (s, side, padM = 6) => {
    if (side !== G.pit.side) return false;
    const sr = sRelOf(s);
    return sr >= G.pit.entryStartS - padM && sr <= G.pit.exitEndS + padM;
  };
  // Horizontal camera direction (AZIMUTH = 28 deg): objects on this side of track must stay low so cars are never occluded
  const CAM_HX = Math.sin(28 * Math.PI / 180);
  const CAM_HZ = Math.cos(28 * Math.PI / 180);
  const isCamForeground = (mx, my) => {
    const nt = nearestTrack(mx, my);
    if (nt.dist > 65) return false;
    return (mx - nt.tx) * CAM_HX + (my - nt.ty) * CAM_HZ > -3;
  };

  // Detect Suzuka figure-8 overpass center & underpass center
  let overIdx = -1, underIdx = -1;
  if (T.id === 'suzuka') {
    let bestD2 = Infinity;
    const minGap = Math.floor(N * 0.15);
    for (let i = 0; i < N; i++) {
      for (let j = i + minGap; j < N; j++) {
        if (N - (j - i) < minGap) continue;
        const dx = G.cx[i] - G.cx[j], dy = G.cy[i] - G.cy[j];
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) { bestD2 = d2; overIdx = i; underIdx = j; }
      }
    }
  }

  const bridgeH = Math.max(0.55, 6.4 * scale);
  const bridgeHalfSpan = 0.072;
  const elevAt = (s) => {
    if (T.id !== 'suzuka' || overIdx < 0) return 0;
    const u = ((s / G.L) % 1 + 1) % 1;
    const center = overIdx / N;
    let d = Math.abs(u - center);
    if (d > 0.5) d = 1 - d;
    if (d >= bridgeHalfSpan) return 0;
    return bridgeH * 0.5 * (1 + Math.cos((Math.PI * d) / bridgeHalfSpan));
  };

  const bankAt = (s) => {
    if (!G.bank || !T.bank) return 0;
    const sn = ((s % G.L) + G.L) % G.L;
    const f = sn / G.ds;
    const i0 = Math.floor(f) % N, i1 = (i0 + 1) % N, t = f - Math.floor(f);
    return (G.bank[i0] * (1 - t) + G.bank[i1] * t) * 0.55;
  };

  const bankLiftAt = (s, dMeters) => {
    const b = bankAt(s);
    if (b <= 1e-4) return 0;
    // Inside edge (pitSide) stays grounded; outside edge (-pitSide) rises smoothly
    const outerDist = Math.max(0, Math.min(G.hw * 2.25, -G.pitSide * dMeters + G.hw));
    return outerDist * Math.tan(b) * scale;
  };

  const surfaceYAt = (s, dMeters = 0) => TRACK_Y + elevAt(s) + bankLiftAt(s, dMeters);

  // 1. Expansive sunlit ground plane matching theme
  const { map: grassTex } = createGrassTextures(theme, isStreet);
  const groundMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    roughness: 0.94,
    metalness: 0.02,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(520, 520), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = 0;
  ground.receiveShadow = true;
  group.add(ground);

  // 2. OSM Environment Layers (merged by kind for 60 FPS even on Le Mans!)
  const polyBuckets = {
    farmland: [],
    grass: [],
    forest: [],
    gravel: [],
    asphalt_paddock: [],
    water: [],
  };
  const serviceRoadGeos = [];
  const osmBarrierGeos = [];
  const bldgWallGeos = [];
  const bldgRoofGeos = [];
  const gsTierGeos = [];
  const gsRoofGeos = [];
  const spectatorList = [];
  const treeList = [];

  const wallColorBase = new THREE.Color(theme.building);
  const roofColorBase = new THREE.Color(theme.buildingRoof || theme.buildingRim);
  const gsBaseCol = new THREE.Color(theme.grandstand);
  const gsRoofCol = new THREE.Color(theme.grandstandRim);
  const barrierColW = new THREE.Color(theme.barrier || '#edf0f4');
  const barrierColR = new THREE.Color(theme.kerbA || '#d93832');

  const medWalls = [0xe8dcc8, 0xe2cfb4, 0xd8c6ae, 0xede4d5, 0xdcc2a2].map(c => new THREE.Color(c));
  const medRoofs = [0xc96e4b, 0xb85f40, 0xd17e58, 0xa86048, 0x9b8e7e].map(c => new THREE.Color(c));
  const cityWalls = [0xd6d9de, 0xc8cfd8, 0xe2dfd8, 0xbec7d2, 0xd9d2c7].map(c => new THREE.Color(c));
  const cityRoofs = [0x8b95a2, 0x737d8a, 0xa2abb6, 0x677280].map(c => new THREE.Color(c));

  let hasOsmGrandstands = false;
  const osmBuildingsBox = [];

  for (let i = 0; i < envCache.length; i++) {
    const item = envCache[i];
    const { f, kind, bbox } = item;

    if (f.outer) {
      if (kind === 'farmland') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.005, 48);
        if (g) polyBuckets.farmland.push(g);
      } else if (kind === 'grass') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.009, 32);
        if (g) polyBuckets.grass.push(g);
      } else if (kind === 'forest') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.013, 28);
        if (g) polyBuckets.forest.push(g);
        if (item.trees) {
          for (const tr of item.trees) {
            if (asphaltClearance(tr.wx, tr.wy) > 3.6) treeList.push(tr);
          }
        }
      } else if (kind === 'water') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.016, 40);
        if (g) polyBuckets.water.push(g);
      } else if (kind === 'gravel') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.020, 14);
        if (g) polyBuckets.gravel.push(g);
      } else if (kind === 'asphalt_paddock') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.024, 24);
        if (g) polyBuckets.asphalt_paddock.push(g);
      } else if (kind === 'building') {
        // Skip any OSM building footprint whose vertices, edges, or center touch track or pit lane
        if (!isPolyClear(f.outer, 1.3)) continue;
        const cx = (bbox.minX + bbox.maxX) * 0.5;
        const cy = (bbox.minY + bbox.maxY) * 0.5;
        const nt = nearestTrack(cx, cy);
        osmBuildingsBox.push(bbox);
        const hSeed = hash2(Math.round(cx), Math.round(cy));
        const area = Math.max(10, (bbox.maxX - bbox.minX) * (bbox.maxY - bbox.minY));
        const inFront = isCamForeground(cx, cy);
        let hMeters;
        if (inFront) {
          // Low foreground terrace height so isometric camera always has clear sightlines to cars
          hMeters = isStreet ? (3.8 + hSeed * 3.4) : (3.2 + hSeed * 2.6);
        } else if (isStreet) {
          const backBoost = Math.min(1, Math.max(0.45, (nt.dist - 12) / 55));
          hMeters = (8 + hSeed * 15) * backBoost * (area > 400 ? 1.18 : 0.88);
        } else if (isOval) {
          hMeters = 4.5 + hSeed * 5.5;
        } else {
          hMeters = 3.8 + hSeed * 5.2 + (area > 600 ? 2.4 : 0);
        }
        const maxCap = inFront ? 1.05 : 4.2;
        const hWorld = Math.max(0.24, Math.min(maxCap, hMeters * scale));
        let wc, rc;
        if (isMed) {
          wc = medWalls[Math.floor(hSeed * medWalls.length)];
          rc = medRoofs[Math.floor(hash2(Math.round(cx) + 7, Math.round(cy) + 13) * medRoofs.length)];
        } else if (isStreet || isCoastal) {
          wc = cityWalls[Math.floor(hSeed * cityWalls.length)];
          rc = cityRoofs[Math.floor(hash2(Math.round(cx) + 7, Math.round(cy) + 13) * cityRoofs.length)];
        } else {
          const tint = 0.88 + hSeed * 0.22;
          wc = wallColorBase.clone().multiplyScalar(tint);
          rc = roofColorBase.clone().multiplyScalar(0.9 + hSeed * 0.18);
        }
        const ex = extrudeBuildingGeos(f.outer, f.holes, toWorld, 0.02, hWorld, wc, rc, scale);
        if (ex) {
          bldgWallGeos.push(ex.wallGeo);
          bldgRoofGeos.push(ex.roofGeo);
        }
      } else if (kind === 'grandstand' && item.gs) {
        if (!isPolyClear(f.outer, 1.2)) continue;
        hasOsmGrandstands = true;
        const cx = (bbox.minX + bbox.maxX) * 0.5;
        const cy = (bbox.minY + bbox.maxY) * 0.5;
        const inFront = isCamForeground(cx, cy);
        // Extrude actual OSM polygon footprint (prevents curved/L-shaped grandstands from creating giant overhanging boxes!)
        const gsH = Math.max(0.28, Math.min(inFront ? 0.85 : 1.55, (inFront ? 4.8 : 8.2) * scale));
        const ex = extrudeBuildingGeos(f.outer, f.holes, toWorld, 0.02, gsH, gsBaseCol, gsRoofCol.clone().multiplyScalar(0.92), scale);
        if (ex) {
          gsTierGeos.push(ex.wallGeo);
          gsRoofGeos.push(ex.roofGeo);
        }
        // Place colorful spectators cleanly on top of the open grandstand deck
        for (const sp of item.gs.spectators) {
          spectatorList.push({ wx: sp.wx, wy: sp.wy, y: 0.03 + gsH, col: sp.col });
        }
      }
    } else if (f.line && f.line.length >= 2) {
      if (kind === 'service_road') {
        const wPts = f.line.map(([x, y]) => toWorld(x, y));
        const rHalf = Math.max(0.12, 2.1 * scale);
        const lPts = [], rPts = [];
        for (let k = 0; k < wPts.length; k++) {
          const p0 = wPts[Math.max(0, k - 1)], p1 = wPts[Math.min(wPts.length - 1, k + 1)];
          const dx = p1.x - p0.x, dz = p1.z - p0.z, dl = Math.hypot(dx, dz) || 1;
          const nx = -dz / dl, nz = dx / dl;
          lPts.push({ x: wPts[k].x - nx * rHalf, z: wPts[k].z - nz * rHalf });
          rPts.push({ x: wPts[k].x + nx * rHalf, z: wPts[k].z + nz * rHalf });
        }
        const g = buildFlatRibbonGeo(lPts, rPts, () => 0.028, null, false, 0.2);
        if (g) serviceRoadGeos.push(g);
      } else if (kind === 'barrier') {
        // Clip out barrier vertices that accidentally sit right on the track surface
        const runs = [];
        let cur = [];
        for (let k = 0; k < f.line.length; k++) {
          const [bx, by] = f.line[k];
          if (asphaltClearance(bx, by) > 0.9) {
            cur.push(toWorld(bx, by));
          } else if (cur.length >= 2) {
            runs.push(cur); cur = [];
          } else {
            cur = [];
          }
        }
        if (cur.length >= 2) runs.push(cur);
        const bH = Math.max(0.11, 1.15 * scale);
        const bT = Math.max(0.035, 0.35 * scale);
        for (const run of runs) {
          const g = buildWallRibbonGeo(run, () => 0.025, bH, bT, barrierColW, null, 0, false);
          if (g) osmBarrierGeos.push(g);
        }
      }
    }
  }

  // Emit merged OSM ground meshes
  const addMergedGround = (geos, mat, renderOrder = 0) => {
    const merged = mergeGeos(geos);
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.receiveShadow = true;
    mesh.renderOrder = renderOrder;
    group.add(mesh);
  };

  addMergedGround(polyBuckets.farmland, new THREE.MeshStandardMaterial({
    map: createFarmlandTexture(theme), roughness: 0.96, metalness: 0.0,
  }), 1);
  addMergedGround(polyBuckets.grass, new THREE.MeshStandardMaterial({
    color: theme.grass, roughness: 0.94, metalness: 0.0,
  }), 2);
  addMergedGround(polyBuckets.forest, new THREE.MeshStandardMaterial({
    color: theme.forest, roughness: 0.96, metalness: 0.0,
  }), 3);

  // Animated sunlit water
  let waterMat = null;
  if (polyBuckets.water.length) {
    waterMat = createWaterMaterial(theme);
    addMergedGround(polyBuckets.water, waterMat, 4);
  }

  const gravelTex = createGravelTexture(theme);
  const gravelMat = new THREE.MeshStandardMaterial({
    map: gravelTex, roughness: 0.96, metalness: 0.0,
  });
  addMergedGround(polyBuckets.gravel, gravelMat, 5);

  addMergedGround(polyBuckets.asphalt_paddock, new THREE.MeshStandardMaterial({
    map: createPaddockTexture(theme), roughness: 0.88, metalness: 0.04,
  }), 6);

  addMergedGround(serviceRoadGeos, new THREE.MeshStandardMaterial({
    color: theme.serviceRoad, roughness: 0.9, metalness: 0.03,
  }), 7);

  // 3. Track Surface (5-column asphalt ribbon with smooth rubbered racing groove & banking/elevation)
  const { map: asphaltMap, bump: asphaltBump } = createAsphaltTextures();
  const trackCols = [-1, -0.5, 0, 0.5, 1];
  const nCols = trackCols.length;
  const aPos = new Float32Array(N * nCols * 3);
  const aUv = new Float32Array(N * nCols * 2);
  const aCol = new Float32Array(N * nCols * 3);
  const aIdx = new Uint32Array(N * (nCols - 1) * 6);
  const leftEdge1 = [], leftEdge2 = [], rightEdge1 = [], rightEdge2 = [];
  const edgeW = Math.max(0.32, G.hw * 0.055);

  for (let i = 0; i < N; i++) {
    const s = i * G.ds;
    const cx = G.cx[i], cy = G.cy[i], nx = G.nx[i], ny = G.ny[i];
    const lineD = G.line[i] || 0;
    const brakeDark = (G.cn[i] || 0) * 0.14;
    for (let c = 0; c < nCols; c++) {
      const dM = trackCols[c] * G.hw;
      const w = toWorld(cx + nx * dM, cy + ny * dM);
      const y = surfaceYAt(s, dM);
      const vi = i * nCols + c;
      aPos[vi * 3] = w.x; aPos[vi * 3 + 1] = y; aPos[vi * 3 + 2] = w.z;
      aUv[vi * 2] = s / 16; aUv[vi * 2 + 1] = (trackCols[c] * 0.5 + 0.5) * (G.hw * 2 / 16);
      // Smooth rubbered racing groove darkening around G.line[i]
      const distLine = Math.abs(dM - lineD) / Math.max(1, G.hw);
      const rubber = Math.exp(-(distLine * distLine) * 4.5) * (0.20 + brakeDark);
      const edgeAO = (c === 0 || c === nCols - 1) ? 0.08 : 0;
      const lum = Math.max(0.62, 1.0 - rubber - edgeAO);
      aCol[vi * 3] = lum; aCol[vi * 3 + 1] = lum; aCol[vi * 3 + 2] = lum * 1.02;
    }
    leftEdge1.push(toWorld(cx - nx * G.hw, cy - ny * G.hw));
    leftEdge2.push(toWorld(cx - nx * (G.hw - edgeW), cy - ny * (G.hw - edgeW)));
    rightEdge1.push(toWorld(cx + nx * (G.hw - edgeW), cy + ny * (G.hw - edgeW)));
    rightEdge2.push(toWorld(cx + nx * G.hw, cy + ny * G.hw));

    const j = (i + 1) % N;
    for (let c = 0; c < nCols - 1; c++) {
      const a = i * nCols + c, b = a + 1;
      const c2 = j * nCols + c, d = c2 + 1;
      const base = (i * (nCols - 1) + c) * 6;
      aIdx[base] = a; aIdx[base + 1] = b; aIdx[base + 2] = c2;
      aIdx[base + 3] = b; aIdx[base + 4] = d; aIdx[base + 5] = c2;
    }
  }
  const asphaltGeo = new THREE.BufferGeometry();
  asphaltGeo.setAttribute('position', new THREE.BufferAttribute(aPos, 3));
  asphaltGeo.setAttribute('uv', new THREE.BufferAttribute(aUv, 2));
  asphaltGeo.setAttribute('color', new THREE.BufferAttribute(aCol, 3));
  asphaltGeo.setIndex(new THREE.BufferAttribute(aIdx, 1));
  asphaltGeo.computeVertexNormals();

  const asphaltMat = new THREE.MeshStandardMaterial({
    map: asphaltMap,
    bumpMap: asphaltBump,
    bumpScale: 0.035,
    vertexColors: true,
    roughness: 0.82,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const trackMesh = new THREE.Mesh(asphaltGeo, asphaltMat);
  trackMesh.receiveShadow = true;
  trackMesh.castShadow = T.id === 'suzuka';
  group.add(trackMesh);

  // Track white edge lines
  const whitePaintMat = new THREE.MeshStandardMaterial({
    color: 0xf4f5f7, roughness: 0.72, metalness: 0.02,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
  });
  const eLeftGeo = buildFlatRibbonGeo(leftEdge1, leftEdge2, i => surfaceYAt(i * G.ds, -G.hw) + 0.008, i => surfaceYAt(i * G.ds, -(G.hw - edgeW)) + 0.008, true);
  const eRightGeo = buildFlatRibbonGeo(rightEdge1, rightEdge2, i => surfaceYAt(i * G.ds, G.hw - edgeW) + 0.008, i => surfaceYAt(i * G.ds, G.hw) + 0.008, true);
  if (eLeftGeo) { const m = new THREE.Mesh(eLeftGeo, whitePaintMat); m.receiveShadow = true; group.add(m); }
  if (eRightGeo) { const m = new THREE.Mesh(eRightGeo, whitePaintMat); m.receiveShadow = true; group.add(m); }

  // 4. Suzuka Bridge Deck Structure, Parapet Walls & Support Piers
  if (T.id === 'suzuka' && overIdx >= 0) {
    const bridgePtsL = [], bridgePtsR = [], bridgeY = [];
    const spanSteps = Math.ceil(bridgeHalfSpan * N);
    for (let k = -spanSteps; k <= spanSteps; k++) {
      const idx = ((overIdx + k) % N + N) % N;
      const el = elevAt(idx * G.ds);
      if (el <= 0.04) continue;
      const pL = toWorld(G.cx[idx] - G.nx[idx] * (G.hw + 0.6), G.cy[idx] - G.ny[idx] * (G.hw + 0.6));
      const pR = toWorld(G.cx[idx] + G.nx[idx] * (G.hw + 0.6), G.cy[idx] + G.ny[idx] * (G.hw + 0.6));
      bridgePtsL.push(pL);
      bridgePtsR.push(pR);
      bridgeY.push(TRACK_Y + el);
    }
    const bridgeWallCol = new THREE.Color(0xcbd5e1);
    const bridgeDeckH = Math.max(0.14, 1.3 * scale);
    const bridgeParapetH = Math.max(0.12, 1.15 * scale);
    const parapetMat = makeStdMat(0xdce2e8, 0.72, 0.08, { vertexColors: true });
    for (const sidePts of [bridgePtsL, bridgePtsR]) {
      const wg = buildWallRibbonGeo(sidePts, k => bridgeY[k] - bridgeDeckH * 0.65, bridgeDeckH * 0.65 + bridgeParapetH, Math.max(0.05, 0.45 * scale), bridgeWallCol, null, 0, false);
      if (wg) group.add(setShadow(new THREE.Mesh(wg, parapetMat)));
    }
    // Support piers placed strictly clear of the underpass road
    const pierMat = makeStdMat(0x94a3b8, 0.78, 0.08);
    const underCenter = { x: G.cx[underIdx], y: G.cy[underIdx] };
    for (const off of [-Math.round(N * 0.036), Math.round(N * 0.036)]) {
      const idx = ((overIdx + off) % N + N) % N;
      const el = elevAt(idx * G.ds);
      if (el < 0.2) continue;
      if (Math.hypot(G.cx[idx] - underCenter.x, G.cy[idx] - underCenter.y) < G.hw * 1.9) continue;
      for (const sgn of [-0.65, 0.65]) {
        const pp = toWorld(G.cx[idx] + sgn * G.nx[idx] * G.hw, G.cy[idx] + sgn * G.ny[idx] * G.hw);
        const pier = setShadow(new THREE.Mesh(new THREE.BoxGeometry(hw * 0.35, el, hw * 0.35), pierMat));
        pier.position.set(pp.x, el * 0.5, pp.z);
        group.add(pier);
      }
    }
  }

  // 5. Smoothly Blended Physical Pit Lane (matches geometry.js pitOffsetAt exactly!)
  const pitSteps = Math.max(28, Math.ceil((G.pit.exitEndS - G.pit.entryStartS) / 3.0));
  const pitCtr = [], pitY = [];
  for (let k = 0; k <= pitSteps; k++) {
    const sRel = G.pit.entryStartS + (G.pit.exitEndS - G.pit.entryStartS) * (k / pitSteps);
    const dCenter = pitOffsetAt(G, sRel);
    const pc = pose(G, sRel, dCenter);
    pitCtr.push(toWorld(pc.x, pc.y));
    pitY.push(TRACK_Y - 0.004 + elevAt(sRel));
  }
  const pitHalfW = G.pit.halfW * scale;
  const pitL = [], pitR = [];
  for (let k = 0; k <= pitSteps; k++) {
    const p0 = pitCtr[Math.max(0, k - 1)], p1 = pitCtr[Math.min(pitSteps, k + 1)];
    const dx = p1.x - p0.x, dz = p1.z - p0.z, dl = Math.hypot(dx, dz) || 1;
    const nx = -dz / dl, nz = dx / dl;
    pitL.push({ x: pitCtr[k].x - nx * pitHalfW, z: pitCtr[k].z - nz * pitHalfW });
    pitR.push({ x: pitCtr[k].x + nx * pitHalfW, z: pitCtr[k].z + nz * pitHalfW });
  }
  const pitGeo = buildFlatRibbonGeo(pitL, pitR, k => pitY[k], k => pitY[k], false, 0.1);
  if (pitGeo) {
    const pitMat = new THREE.MeshStandardMaterial({
      map: asphaltMap, bumpMap: asphaltBump, bumpScale: 0.025,
      color: 0xe4e8ee, roughness: 0.84, metalness: 0.04, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    const pitMesh = new THREE.Mesh(pitGeo, pitMat);
    pitMesh.receiveShadow = true;
    group.add(pitMesh);
  }
  // Concrete pit wall between main track and pit lane
  const pitWallPts = [], pitWallY = [];
  const pwSteps = Math.max(10, Math.ceil((G.pit.limitEndS - G.pit.limitStartS) / 6));
  const pitWallD = G.pit.side * (G.hw + (Math.abs(G.pit.laneD) - G.pit.halfW - G.hw) * 0.5);
  for (let k = 0; k <= pwSteps; k++) {
    const sRel = G.pit.limitStartS + (G.pit.limitEndS - G.pit.limitStartS) * (k / pwSteps);
    const q = pose(G, sRel, pitWallD);
    pitWallPts.push(toWorld(q.x, q.y));
    pitWallY.push(TRACK_Y + elevAt(sRel));
  }
  const pitWallGeo = buildWallRibbonGeo(pitWallPts, k => pitWallY[k], Math.max(0.11, 1.05 * scale), Math.max(0.03, 0.3 * scale), new THREE.Color(0xdbe0e8), null, 0, false);
  if (pitWallGeo) group.add(setShadow(new THREE.Mesh(pitWallGeo, makeStdMat(0xffffff, 0.72, 0.1, { vertexColors: true }))));

  // Painted pit stall markings
  const stallGeos = [];
  for (const sStall of art.pitStalls || []) {
    const q = pose(G, sStall, G.pit.laneD);
    const w = toWorld(q.x, q.y);
    const g = new THREE.PlaneGeometry(Math.max(0.14, 3.6 * scale), Math.max(0.1, G.pit.halfW * 1.45 * scale));
    g.rotateX(-Math.PI / 2);
    g.rotateY(-q.a);
    g.translate(w.x, TRACK_Y + 0.008 + elevAt(sStall), w.z);
    stallGeos.push(g);
  }
  if (stallGeos.length) {
    const sm = new THREE.Mesh(mergeGeos(stallGeos), new THREE.MeshStandardMaterial({
      color: 0xe6e8ec, transparent: true, opacity: 0.38, roughness: 0.8,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }));
    sm.receiveShadow = true;
    group.add(sm);
  }

  // 6. Continuous Extruded 3D Kerbs (from buildTrackArt apex & exit kerbs)
  const kerbGeos = [];
  const kerbColA = new THREE.Color(theme.kerbA);
  const kerbColB = new THREE.Color(theme.kerbB);
  const kerbH = Math.max(0.035, 0.16 * scale);
  const kerbHalfW = Math.max(0.05, Math.min(0.45, 0.62 * scale));
  const kerbOffset = G.hw + 0.42;

  for (const side of [-1, 1]) {
    const active = new Uint8Array(N);
    for (const kb of art.kerbs) {
      if (kb.side !== side) continue;
      if (inPitCorridor(kb.i * G.ds, side, 4)) continue;
      active[kb.i] = 1;
    }
    let i = 0;
    while (i < N) {
      if (!active[i]) { i++; continue; }
      const runPts = [], runY = [];
      let j = i;
      while (j < N && active[j]) {
        const dM = side * kerbOffset;
        runPts.push(toWorld(G.cx[j] + G.nx[j] * dM, G.cy[j] + G.ny[j] * dM));
        runY.push(surfaceYAt(j * G.ds, side * G.hw) - 0.005);
        j++;
      }
      // Close smoothly onto next vertex
      const endIdx = j % N;
      runPts.push(toWorld(G.cx[endIdx] + G.nx[endIdx] * side * kerbOffset, G.cy[endIdx] + G.ny[endIdx] * side * kerbOffset));
      runY.push(surfaceYAt(endIdx * G.ds, side * G.hw) - 0.005);
      if (runPts.length >= 2) {
        const kg = buildWallRibbonGeo(runPts, k => runY[k], kerbH, kerbHalfW, kerbColA, kerbColB, Math.max(0.18, 2.4 * scale), false);
        if (kg) kerbGeos.push(kg);
      }
      i = j;
    }
  }
  if (kerbGeos.length) {
    const kerbMesh = setShadow(new THREE.Mesh(mergeGeos(kerbGeos), makeStdMat(0xffffff, 0.62, 0.06, { vertexColors: true })), true, true);
    group.add(kerbMesh);
  }

  // 7. Corner-Exit Paved Runoff Pads & Gravel Traps (guarded against pit lane & overlapping track loops)
  const runoffGeos = [];
  for (const side of [-1, 1]) {
    const active = new Uint8Array(N);
    for (const rf of art.runoffs) {
      if (rf.side !== side) continue;
      const s = rf.i * G.ds;
      if (inPitCorridor(s, side, 8)) continue;
      const dMid = side * (G.hw * 1.55), dOut = side * (G.hw * 2.15);
      const mx1 = G.cx[rf.i] + G.nx[rf.i] * dMid, my1 = G.cy[rf.i] + G.ny[rf.i] * dMid;
      const mx2 = G.cx[rf.i] + G.nx[rf.i] * dOut, my2 = G.cy[rf.i] + G.ny[rf.i] * dOut;
      if (pitClearance(mx1, my1) < 1.6 || pitClearance(mx2, my2) < 1.6) continue;
      if (otherTrackClearance(mx1, my1, rf.i) < 1.4 || otherTrackClearance(mx2, my2, rf.i) < 1.4) continue;
      active[rf.i] = 1;
    }
    let i = 0;
    while (i < N) {
      if (!active[i]) { i++; continue; }
      const lP = [], rP = [], ys = [];
      let j = i;
      while (j < N && active[j]) {
        const dIn = side * (G.hw + 0.8), dOut = side * (G.hw * 2.15);
        const pIn = toWorld(G.cx[j] + G.nx[j] * dIn, G.cy[j] + G.ny[j] * dIn);
        const pOut = toWorld(G.cx[j] + G.nx[j] * dOut, G.cy[j] + G.ny[j] * dOut);
        if (side > 0) { lP.push(pIn); rP.push(pOut); } else { lP.push(pOut); rP.push(pIn); }
        ys.push(0.032 + elevAt(j * G.ds));
        j++;
      }
      if (lP.length >= 2) {
        const rg = buildFlatRibbonGeo(lP, rP, k => ys[k], k => ys[k], false, 0.12);
        if (rg) runoffGeos.push(rg);
      }
      i = j;
    }
  }
  if (runoffGeos.length) {
    const rm = new THREE.Mesh(mergeGeos(runoffGeos), new THREE.MeshStandardMaterial({
      color: theme.runoff, roughness: 0.9, metalness: 0.03,
    }));
    rm.receiveShadow = true;
    group.add(rm);
  }

  // Procedural gravel traps on road/kart tracks if OSM lacks gravel (guarded against pit lane & track overlap)
  if (!isOval && !isStreet && polyBuckets.gravel.length < 3 && G.gravelSide) {
    const procGravel = [];
    for (const side of [-1, 1]) {
      const ok = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        if (G.gravelSide[i] !== side) continue;
        if (inPitCorridor(i * G.ds, side, 10)) continue;
        const dIn = side * (G.hw * 1.45), dMid = side * (G.hw * 2.2), dOut = side * (G.hw * 3.0);
        let clear = true;
        for (const dm of [dIn, dMid, dOut]) {
          const mx = G.cx[i] + G.nx[i] * dm, my = G.cy[i] + G.ny[i] * dm;
          if (pitClearance(mx, my) < 2.0 || otherTrackClearance(mx, my, i) < 1.8) { clear = false; break; }
        }
        if (clear) ok[i] = 1;
      }
      let i = 0;
      while (i < N) {
        if (!ok[i]) { i++; continue; }
        const lP = [], rP = [], ys = [];
        let j = i;
        while (j < N && ok[j]) {
          const dIn = side * (G.hw * 1.45), dOut = side * (G.hw * 3.0);
          const pIn = toWorld(G.cx[j] + G.nx[j] * dIn, G.cy[j] + G.ny[j] * dIn);
          const pOut = toWorld(G.cx[j] + G.nx[j] * dOut, G.cy[j] + G.ny[j] * dOut);
          if (side > 0) { lP.push(pIn); rP.push(pOut); } else { lP.push(pOut); rP.push(pIn); }
          ys.push(0.024 + elevAt(j * G.ds));
          j++;
        }
        if (lP.length >= 2) {
          const gg = buildFlatRibbonGeo(lP, rP, k => ys[k], k => ys[k], false, 0.14);
          if (gg) procGravel.push(gg);
        }
        i = j;
      }
    }
    if (procGravel.length) addMergedGround(procGravel, gravelMat, 5);
  }

  // 8. Continuous 3D Safety Barriers (Street walls, Oval SAFER walls, Outside Corner Barriers, OSM Barriers)
  const trackWallGeos = [];
  const wallH = Math.max(0.12, (isOval ? 1.45 : 1.15) * scale);
  const wallThick = Math.max(0.035, 0.36 * scale);

  const addTrackSideWalls = (side, condFn, closedLoop = false) => {
    if (closedLoop) {
      const pts = [], ys = [];
      for (let i = 0; i < N; i++) {
        const dM = side * (side > 0 ? G.wallPos[i] : G.wallNeg[i]);
        pts.push(toWorld(G.cx[i] + G.nx[i] * dM, G.cy[i] + G.ny[i] * dM));
        ys.push(surfaceYAt(i * G.ds, side * G.hw));
      }
      const g = buildWallRibbonGeo(pts, k => ys[k], wallH, wallThick, barrierColW, null, 0, true);
      if (g) trackWallGeos.push(g);
      return;
    }
    let i = 0;
    while (i < N) {
      if (!condFn(i)) { i++; continue; }
      const pts = [], ys = [];
      let j = i;
      while (j < N && condFn(j)) {
        const dM = side * (side > 0 ? G.wallPos[j] : G.wallNeg[j]);
        pts.push(toWorld(G.cx[j] + G.nx[j] * dM, G.cy[j] + G.ny[j] * dM));
        ys.push(surfaceYAt(j * G.ds, side * G.hw));
        j++;
      }
      if (pts.length >= 2) {
        const g = buildWallRibbonGeo(pts, k => ys[k], wallH, wallThick, barrierColW, isStreet ? barrierColR : null, isStreet ? Math.max(0.5, 8 * scale) : 0, false);
        if (g) trackWallGeos.push(g);
      }
      i = j;
    }
  };

  if (isOval) {
    // Full outer SAFER barrier around oval
    addTrackSideWalls(-G.pitSide, () => true, true);
  } else if (isStreet) {
    // Continuous Armco/concrete street barriers on both sides, breaking cleanly for pit entry/exit
    const inPitOpening = i => {
      const sr = sRelOf(i * G.ds);
      return sr >= G.pit.entryStartS - 6 && sr <= G.pit.exitEndS + 6;
    };
    addTrackSideWalls(-G.pitSide, () => true, true);
    addTrackSideWalls(G.pitSide, i => !inPitOpening(i), false);
  } else {
    // Road / kart: place clean outside tire/Armco barriers ONLY on the outside of sharp corners lacking OSM barriers
    for (const side of [-1, 1]) {
      addTrackSideWalls(side, i => {
        if ((G.cn[i] || 0) < 0.5) return false;
        const outsideSide = G.signedK[i] >= 0 ? -1 : 1;
        if (outsideSide !== side) return false;
        const osmBit = side > 0 ? 1 : 2;
        if (G.wallFromOsm && (G.wallFromOsm[i] & osmBit)) return false;
        const sr = sRelOf(i * G.ds);
        if (side === G.pitSide && sr >= G.pit.entryStartS - 10 && sr <= G.pit.exitEndS + 10) return false;
        return true;
      }, false);
    }
  }

  const allWallGeos = [...osmBarrierGeos, ...trackWallGeos];
  if (allWallGeos.length) {
    const wallMesh = setShadow(new THREE.Mesh(mergeGeos(allWallGeos), makeStdMat(0xffffff, 0.65, 0.14, { vertexColors: true })), true, true);
    group.add(wallMesh);
  }

  // 9. Start/Finish Checkered Line, Starting Grid Boxes, Sector Lines, DRS Markers, Brake Boards
  const sfPose = pose(G, 0, 0);
  const sfWorld = toWorld(sfPose.x, sfPose.y);
  const sfY = surfaceYAt(0, 0);
  const sfMat = new THREE.MeshStandardMaterial({
    map: createCheckerTexture(),
    roughness: 0.72,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const sfGeo = new THREE.PlaneGeometry(Math.max(0.28, 2.2 * scale), hw * 1.96);
  sfGeo.rotateX(-Math.PI / 2);
  const sfStrip = new THREE.Mesh(sfGeo, sfMat);
  sfStrip.rotation.y = -sfPose.a;
  sfStrip.position.set(sfWorld.x, sfY + 0.012, sfWorld.z);
  sfStrip.receiveShadow = true;
  group.add(sfStrip);

  // Starting grid L-boxes
  const gridGeos = [];
  const lineT = Math.max(0.025, 0.22 * scale);
  const boxW = Math.max(0.16, 2.1 * scale);
  const boxL = Math.max(0.22, 2.6 * scale);
  for (const gb of art.gridBoxes || []) {
    const q = pose(G, gb.s, gb.d);
    const w = toWorld(q.x, q.y);
    const gy = surfaceYAt(gb.s, gb.d) + 0.011;
    // Front bar
    const fb = new THREE.PlaneGeometry(lineT, boxW);
    fb.rotateX(-Math.PI / 2);
    fb.translate(boxL * 0.4, 0, 0);
    fb.rotateY(-q.a);
    fb.translate(w.x, gy, w.z);
    gridGeos.push(fb);
    for (const sgn of [-1, 1]) {
      const sb = new THREE.PlaneGeometry(boxL * 0.45, lineT);
      sb.rotateX(-Math.PI / 2);
      sb.translate(boxL * 0.18, 0, sgn * boxW * 0.5);
      sb.rotateY(-q.a);
      sb.translate(w.x, gy, w.z);
      gridGeos.push(sb);
    }
  }
  if (gridGeos.length) {
    const gm = new THREE.Mesh(mergeGeos(gridGeos), whitePaintMat);
    gm.receiveShadow = true;
    group.add(gm);
  }

  // Sector lines
  const secGeos = [];
  for (const secS of art.sectors || []) {
    const q = pose(G, secS, 0);
    const w = toWorld(q.x, q.y);
    const sg = new THREE.PlaneGeometry(Math.max(0.05, 0.45 * scale), hw * 1.92);
    sg.rotateX(-Math.PI / 2);
    sg.rotateY(-q.a);
    sg.translate(w.x, surfaceYAt(secS, 0) + 0.011, w.z);
    secGeos.push(sg);
  }
  if (secGeos.length) {
    const sm = new THREE.Mesh(mergeGeos(secGeos), new THREE.MeshStandardMaterial({
      color: 0xf5c518, transparent: true, opacity: 0.65, roughness: 0.7,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    }));
    sm.receiveShadow = true;
    group.add(sm);
  }

  // DRS activation lines (painted emerald green bars)
  if (T.drsZones && T.drsZones.length) {
    const drsGeos = [];
    for (const z of T.drsZones) {
      const q = pose(G, z.start * G.L, 0);
      const w = toWorld(q.x, q.y);
      const dg = new THREE.PlaneGeometry(Math.max(0.08, 0.7 * scale), hw * 1.92);
      dg.rotateX(-Math.PI / 2);
      dg.rotateY(-q.a);
      dg.translate(w.x, surfaceYAt(z.start * G.L, 0) + 0.012, w.z);
      drsGeos.push(dg);
    }
    if (drsGeos.length) {
      const dm = new THREE.Mesh(mergeGeos(drsGeos), new THREE.MeshStandardMaterial({
        color: 0x35c27a, emissive: 0x1a6b42, emissiveIntensity: 0.35, roughness: 0.6,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      }));
      dm.receiveShadow = true;
      group.add(dm);
    }
  }

  // 3D Brake Marker Boards (150, 100, 50)
  const boardTexCache = new Map();
  const postMat = makeStdMat(0x2d333d, 0.6, 0.4);
  const bw = Math.max(0.18, 1.8 * scale);
  const bh = Math.max(0.14, 1.35 * scale);
  const postH = bh * 0.7;
  for (const bz of art.brakeZones || []) {
    for (const b of bz.boards || []) {
      const q = pose(G, b.s, b.side * (G.hw + 2.4));
      const w = toWorld(q.x, q.y);
      const by = surfaceYAt(b.s, b.side * G.hw);
      let tex = boardTexCache.get(b.dist);
      if (!tex) { tex = createBrakeBoardTexture(b.dist); boardTexCache.set(b.dist, tex); }
      const bg = new THREE.Group();
      const panel = setShadow(new THREE.Mesh(
        new THREE.BoxGeometry(Math.max(0.02, 0.14 * scale), bh, bw),
        makeStdMat(0xffffff, 0.55, 0.05, { map: tex })
      ));
      panel.position.y = postH + bh * 0.5;
      bg.add(panel);
      for (const sgn of [-0.34, 0.34]) {
        const post = setShadow(new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.018, 0.12 * scale), postH, Math.max(0.018, 0.12 * scale)), postMat));
        post.position.set(0, postH * 0.5, sgn * bw);
        bg.add(post);
      }
      bg.position.set(w.x, by, w.z);
      bg.rotation.y = -q.a;
      group.add(bg);
    }
  }

  // 10. Detailed Start/Finish Gantry with 5 Live Red Start-Light Pods
  const gantryGroup = new THREE.Group();
  const gHeight = Math.max(0.85, 6.2 * scale);
  const gSpan = hw * 2.45;
  const gSteelMat = makeStdMat(0x28313e, 0.38, 0.62);
  const gHeaderMat = makeStdMat(0x181c24, 0.45, 0.3);
  const gRedMat = makeStdMat(0xe3261b, 0.42, 0.18);
  const gBar = setShadow(new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.14, 1.2 * scale), Math.max(0.16, 1.15 * scale), gSpan), gHeaderMat));
  gBar.position.set(0, gHeight, 0);
  gantryGroup.add(gBar);
  const gTrim = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.16, 1.3 * scale), Math.max(0.04, 0.25 * scale), gSpan * 1.01), gRedMat);
  gTrim.position.set(0, gHeight + Math.max(0.09, 0.62 * scale), 0);
  gantryGroup.add(gTrim);
  const postW = Math.max(0.08, 0.65 * scale);
  for (const sgn of [-1, 1]) {
    const post = setShadow(new THREE.Mesh(new THREE.BoxGeometry(postW, gHeight, postW), gSteelMat));
    post.position.set(0, gHeight * 0.5, sgn * gSpan * 0.49);
    gantryGroup.add(post);
  }
  // 5 start light pods facing approaching grid
  const startLightMats = [];
  const podR = Math.max(0.04, 0.32 * scale);
  const podGeo = new THREE.CylinderGeometry(podR, podR, Math.max(0.06, 0.4 * scale), 10);
  podGeo.rotateZ(Math.PI / 2);
  for (let i = 0; i < 5; i++) {
    const lMat = new THREE.MeshStandardMaterial({
      color: 0x3b0d0d,
      emissive: 0xff2211,
      emissiveIntensity: 0.15,
      roughness: 0.25,
    });
    startLightMats.push(lMat);
    const pod = new THREE.Mesh(podGeo, lMat);
    pod.position.set(-Math.max(0.09, 0.68 * scale), gHeight - Math.max(0.04, 0.2 * scale), (i - 2) * (gSpan * 0.13));
    gantryGroup.add(pod);
  }
  gantryGroup.position.set(sfWorld.x, sfY, sfWorld.z);
  gantryGroup.rotation.y = -sfPose.a;
  group.add(gantryGroup);

  const setStartLights = (count) => {
    for (let i = 0; i < startLightMats.length; i++) {
      const on = i < count;
      startLightMats[i].color.setHex(on ? 0xff3b28 : 0x3b0d0d);
      startLightMats[i].emissiveIntensity = on ? 3.5 : 0.1;
    }
  };

  // 11. Trackside Pit Garage & Fallback Grandstand (full rotated footprint clearance check!)
  const overlapsBuilding = (mx, my, padM) => {
    for (const b of osmBuildingsBox) {
      if (mx >= b.minX - padM && mx <= b.maxX + padM && my >= b.minY - padM && my <= b.maxY + padM) return true;
    }
    return false;
  };
  const isBoxClear = (cx, cy, ang, lenM, depM, marginM, checkBldgs = true) => {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const nx = -sa, ny = ca;
    for (let iu = -2; iu <= 2; iu++) {
      const u = (iu / 2) * (lenM * 0.5 + 0.8);
      for (let iv = -1; iv <= 1; iv++) {
        const v = iv * (depM * 0.5 + 0.8);
        const mx = cx + ca * u + nx * v;
        const my = cy + sa * u + ny * v;
        if (asphaltClearance(mx, my) < marginM) return false;
        if (checkBldgs && overlapsBuilding(mx, my, 1.5)) return false;
      }
    }
    return true;
  };

  const gLenM = Math.min(G.pit.halfSpan * 1.35, Math.max(20, G.hw * 4.2));
  const gDepM = 8.0;
  const garD = G.pit.side * (Math.abs(G.pit.laneD) + G.pit.halfW + gDepM * 0.5 + 3.2);
  let garPose = null;
  for (const sTry of [0, -12, 12, -24, 24]) {
    const cand = pose(G, sTry, garD);
    if (isBoxClear(cand.x, cand.y, cand.a, gLenM, gDepM, 2.2, true)) { garPose = cand; break; }
  }
  if (garPose) {
    const gw = toWorld(garPose.x, garPose.y);
    const gLen = gLenM * scale;
    const gDep = Math.max(0.6, gDepM * scale);
    const gH = Math.max(0.55, 5.0 * scale);
    const garGroup = new THREE.Group();
    addBox(garGroup, gLen, gH, gDep, makeStdMat(0x3a4350, 0.65, 0.18), 0, gH * 0.5, 0);
    addBox(garGroup, gLen * 1.03, gH * 0.14, gDep * 1.15, makeStdMat(0xe8ecf0, 0.52, 0.12), 0, gH * 1.02, -G.pit.side * gDep * 0.08);
    const bayMat = new THREE.MeshStandardMaterial({
      color: 0xffe4a8,
      emissive: 0xffc864,
      emissiveIntensity: 1.65,
      roughness: 0.35,
    });
    const bayCount = 6;
    const bayFaceZ = -G.pit.side * (gDep * 0.5 + 0.015);
    for (let b = 0; b < bayCount; b++) {
      const bx = ((b + 0.5) / bayCount - 0.5) * gLen * 0.88;
      const bay = new THREE.Mesh(new THREE.BoxGeometry((gLen / bayCount) * 0.66, gH * 0.52, 0.04), bayMat);
      bay.position.set(bx, gH * 0.28, bayFaceZ);
      garGroup.add(bay);
    }
    garGroup.position.set(gw.x, 0.02, gw.z);
    garGroup.rotation.y = -garPose.a;
    group.add(garGroup);
  }

  // Fallback tiered grandstand only if OSM has none AND a straight, fully-clear footprint exists
  if (!hasOsmGrandstands && !isStreet) {
    const gsLenM = Math.max(18, G.hw * 4.2);
    const gsDepM = 8.5;
    let gsPose = null;
    const sTries = [0, -18, 18, -36, 36, -54, 54, -72, 72];
    for (const extraD of [0, 3.5, 7.0]) {
      const gsD = -G.pit.side * (G.hw + gsDepM * 0.5 + 4.5 + extraD);
      for (const sTry of sTries) {
        const sNorm = ((sTry % G.L) + G.L) % G.L;
        const si = Math.floor(sNorm / G.ds) % N;
        if ((G.cn[si] || 0) > 0.35) continue; // keep grandstands on straights, never tucked inside hairpins
        const cand = pose(G, sTry, gsD);
        if (isBoxClear(cand.x, cand.y, cand.a, gsLenM, gsDepM, 2.8, true)) { gsPose = cand; break; }
      }
      if (gsPose) break;
    }
    if (gsPose) {
      const gw = toWorld(gsPose.x, gsPose.y);
      const len = gsLenM * scale;
      const dep = Math.max(0.65, gsDepM * scale);
      const inFront = isCamForeground(gsPose.x, gsPose.y);
      const maxH = Math.max(0.45, Math.min(inFront ? 0.9 : 1.5, (inFront ? 4.4 : 6.0) * scale));
      const gsGroup = new THREE.Group();
      const tiers = 5;
      const backDir = -G.pit.side;
      for (let t = 0; t < tiers; t++) {
        const f1 = (t + 1) / tiers;
        const th = maxH * (0.2 + 0.8 * f1);
        const tz = backDir * (-0.5 + (t + 0.5) / tiers) * dep;
        addBox(gsGroup, len, th, (dep / tiers) * 1.02, makeStdMat(gsBaseCol.clone().multiplyScalar(0.84 + 0.16 * f1), 0.72, 0.1), 0, th * 0.5, tz);
      }
      addBox(gsGroup, len * 1.04, maxH * 0.09, dep * 0.75, makeStdMat(gsRoofCol, 0.55, 0.12), 0, maxH * 1.2, backDir * dep * 0.15);
      for (let p = 0; p < 5; p++) {
        const px = ((p / 4) - 0.5) * len * 0.92;
        addBox(gsGroup, Math.max(0.06, 0.45 * scale), maxH * 1.2, Math.max(0.06, 0.45 * scale), makeStdMat(0x525d6d, 0.6, 0.35), px, maxH * 0.6, backDir * dep * 0.46);
      }
      gsGroup.position.set(gw.x, 0.02, gw.z);
      gsGroup.rotation.y = -gsPose.a;
      group.add(gsGroup);
    }
  }

  // 12. Emit Merged OSM Buildings & Grandstands + Instanced Spectators
  if (bldgWallGeos.length) {
    const facadeMat = new THREE.MeshStandardMaterial({
      map: createFacadeTexture(),
      vertexColors: true,
      roughness: 0.76,
      metalness: 0.08,
    });
    group.add(setShadow(new THREE.Mesh(mergeGeos(bldgWallGeos), facadeMat), true, true));
  }
  if (bldgRoofGeos.length) {
    const roofMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.68,
      metalness: 0.12,
    });
    group.add(setShadow(new THREE.Mesh(mergeGeos(bldgRoofGeos), roofMat), true, true));
  }
  if (gsTierGeos.length) {
    group.add(setShadow(new THREE.Mesh(mergeGeos(gsTierGeos), makeStdMat(0xffffff, 0.75, 0.1, { vertexColors: true })), true, true));
  }
  if (gsRoofGeos.length) {
    group.add(setShadow(new THREE.Mesh(mergeGeos(gsRoofGeos), makeStdMat(0xffffff, 0.52, 0.15, { vertexColors: true })), true, true));
  }
  if (spectatorList.length) {
    const maxSpec = Math.min(2600, spectatorList.length);
    const spGeo = new THREE.CylinderGeometry(Math.max(0.03, 0.38 * scale), Math.max(0.035, 0.45 * scale), Math.max(0.08, 1.15 * scale), 6);
    const spMat = makeStdMat(0xffffff, 0.8, 0.05);
    const spMesh = new THREE.InstancedMesh(spGeo, spMat, maxSpec);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    const stride = spectatorList.length / maxSpec;
    for (let k = 0; k < maxSpec; k++) {
      const sp = spectatorList[Math.floor(k * stride)];
      const w = toWorld(sp.wx, sp.wy);
      dummy.position.set(w.x, sp.y, w.z);
      dummy.scale.setScalar(1);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      spMesh.setMatrixAt(k, dummy.matrix);
      col.set(sp.col);
      spMesh.setColorAt(k, col);
    }
    if (spMesh.instanceColor) spMesh.instanceColor.needsUpdate = true;
    group.add(spMesh);
  }

  // 13. Rich Clustered 3D Trees (OSM forests + organic scenic groves where OSM forests are sparse)
  if (!isStreet && treeList.length < 45) {
    const rng = mulberry32(hashStr(T.id || 'trees'));
    const [bx0, by0, bx1, by1] = G.bounds;
    const pad = Math.max(60, (bx1 - bx0) * 0.25);
    const groveCenters = [];
    for (let g = 0; g < 18 && groveCenters.length < 10; g++) {
      const gx = bx0 - pad + rng() * (bx1 - bx0 + pad * 2);
      const gy = by0 - pad + rng() * (by1 - by0 + pad * 2);
      if (minDistToTrack(gx, gy) > G.hw * 3.5 && !overlapsBuilding(gx, gy, 10)) {
        groveCenters.push([gx, gy]);
      }
    }
    for (const [gx, gy] of groveCenters) {
      const count = 4 + Math.floor(rng() * 5);
      for (let t = 0; t < count; t++) {
        const a = rng() * Math.PI * 2, rad = (4 + rng() * 18);
        const tx = gx + Math.cos(a) * rad, ty = gy + Math.sin(a) * rad;
        if (asphaltClearance(tx, ty) > G.hw * 1.4 && !overlapsBuilding(tx, ty, 5)) {
          treeList.push({ wx: tx, wy: ty, r: 3.4 + rng() * 2.6, ci: Math.floor(rng() * 3) });
        }
      }
    }
  }

  if (treeList.length) {
    // Prioritize trees closer to the track if count exceeds budget
    let chosen = treeList;
    const MAX_TREES = 1600;
    if (treeList.length > MAX_TREES) {
      chosen = [...treeList]
        .map(t => ({ t, d: minDistToTrack(t.wx, t.wy) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, MAX_TREES)
        .map(x => x.t);
    }
    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.26, 1.0, 6);
    trunkGeo.translate(0, 0.5, 0);
    const crownGeo = isMed ? buildCypressCrownGeo() : buildDeciduousCrownGeo();
    const trunkMat = makeStdMat(0x5c4330, 0.92, 0.02);
    const crownMat = makeStdMat(0xffffff, 0.84, 0.04, { vertexColors: true });

    const trunkInst = setShadow(new THREE.InstancedMesh(trunkGeo, trunkMat, chosen.length), true, true);
    const crownInst = setShadow(new THREE.InstancedMesh(crownGeo, crownMat, chosen.length), true, true);
    const dummy = new THREE.Object3D();
    const palette = theme.canopy.map(c => new THREE.Color(c));
    const hiPal = theme.canopyHi.map(c => new THREE.Color(c));

    for (let i = 0; i < chosen.length; i++) {
      const tr = chosen[i];
      const w = toWorld(tr.wx, tr.wy);
      const rWorld = Math.max(0.24, Math.min(2.6, tr.r * scale * 0.82));
      const hScale = 0.85 + hash2(Math.round(tr.wx), Math.round(tr.wy)) * 0.42;
      const trunkH = rWorld * (isMed ? 0.55 : 0.72) * hScale;

      dummy.position.set(w.x, 0.01, w.z);
      dummy.rotation.set(0, hash2(i, 19) * Math.PI * 2, 0);
      dummy.scale.set(rWorld * 0.85, trunkH, rWorld * 0.85);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(w.x, 0.01 + trunkH * 0.82, w.z);
      dummy.scale.set(rWorld, rWorld * hScale, rWorld);
      dummy.updateMatrix();
      crownInst.setMatrixAt(i, dummy.matrix);

      const ci = tr.ci % palette.length;
      const c = palette[ci].clone().lerp(hiPal[ci], 0.35 + hash2(i, 7) * 0.35);
      crownInst.setColorAt(i, c);
    }
    if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
    group.add(trunkInst);
    group.add(crownInst);
  }

  return {
    group,
    theme,
    elevAt,
    bankAt,
    surfaceYAt,
    setStartLights,
    update(timeSec) {
      if (waterMat) waterMat.uniforms.uTime.value = timeSec;
    },
  };
}
