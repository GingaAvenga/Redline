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
    extraMats: new Map(),
  };
  return _shared;
}

export function getPooledMat(key, factory) {
  const map = getSharedAssets().extraMats;
  let m = map.get(key);
  if (!m) {
    m = markShared(factory());
    map.set(key, m);
  }
  return m;
}

/* ---------- Pure-Math Static Mesh Batcher (no THREE.Matrix4 dependency for mock compatibility) ---------- */
function eulerToQuat(rx, ry, rz, order = 'XYZ') {
  const c1 = Math.cos(rx * 0.5), s1 = Math.sin(rx * 0.5);
  const c2 = Math.cos(ry * 0.5), s2 = Math.sin(ry * 0.5);
  const c3 = Math.cos(rz * 0.5), s3 = Math.sin(rz * 0.5);
  if (order === 'YXZ') {
    return [
      s1 * c2 * c3 + c1 * s2 * s3,
      c1 * s2 * c3 - s1 * c2 * s3,
      c1 * c2 * s3 - s1 * s2 * c3,
      c1 * c2 * c3 + s1 * s2 * s3,
    ];
  }
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ];
}

function localMat4(obj) {
  const q = obj.quaternion;
  const r = obj.rotation;
  let qx = q?.x || 0, qy = q?.y || 0, qz = q?.z || 0, qw = q?.w ?? 1;
  const qIdent = Math.abs(qw - 1) < 1e-9 && Math.abs(qx) < 1e-9 && Math.abs(qy) < 1e-9 && Math.abs(qz) < 1e-9;
  if (qIdent && r && (r.x || r.y || r.z)) {
    [qx, qy, qz, qw] = eulerToQuat(r.x, r.y, r.z, r.order);
  }
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  const sx = obj.scale?.x ?? 1, sy = obj.scale?.y ?? 1, sz = obj.scale?.z ?? 1;
  const px = obj.position?.x || 0, py = obj.position?.y || 0, pz = obj.position?.z || 0;
  return new Float64Array([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    px, py, pz, 1,
  ]);
}

function mulMat4(a, b) {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    const c4 = c * 4;
    const b0 = b[c4], b1 = b[c4 + 1], b2 = b[c4 + 2], b3 = b[c4 + 3];
    o[c4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    o[c4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    o[c4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    o[c4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return o;
}

function mergeTransformedEntries(entries) {
  let totalV = 0, totalI = 0;
  let hasUv = true, hasCol = true;
  for (let i = 0; i < entries.length; i++) {
    const g = entries[i].mesh.geometry;
    const p = g.attributes.position;
    totalV += p.count;
    totalI += g.index ? g.index.count : p.count;
    if (!g.attributes.uv) hasUv = false;
    if (!g.attributes.color) hasCol = false;
  }
  const pos = new Float32Array(totalV * 3);
  const norm = new Float32Array(totalV * 3);
  const uv = hasUv ? new Float32Array(totalV * 2) : null;
  const col = hasCol ? new Float32Array(totalV * 3) : null;
  const idx = totalV > 65535 ? new Uint32Array(totalI) : new Uint16Array(totalI);

  let vOff = 0, iOff = 0;
  for (let ei = 0; ei < entries.length; ei++) {
    const { mesh, mat } = entries[ei];
    const g = mesh.geometry;
    const pAttr = g.attributes.position;
    if (!g.attributes.normal) g.computeVertexNormals();
    const nAttr = g.attributes.normal;
    const pArr = pAttr.array;
    const nArr = nAttr ? nAttr.array : null;
    const vc = pAttr.count;

    const m0 = mat[0], m1 = mat[1], m2 = mat[2];
    const m4 = mat[4], m5 = mat[5], m6 = mat[6];
    const m8 = mat[8], m9 = mat[9], m10 = mat[10];
    const m12 = mat[12], m13 = mat[13], m14 = mat[14];
    // Cofactor matrix of upper 3x3 handles non-uniform scale; flip sign on negative det.
    const c00 = m5 * m10 - m9 * m6, c01 = -(m4 * m10 - m8 * m6), c02 = m4 * m9 - m8 * m5;
    const det = m0 * c00 + m1 * c01 + m2 * c02;
    const nSign = det < 0 ? -1 : 1;
    const c10 = -(m1 * m10 - m9 * m2), c11 = m0 * m10 - m8 * m2, c12 = -(m0 * m9 - m8 * m1);
    const c20 = m1 * m6 - m5 * m2, c21 = -(m0 * m6 - m4 * m2), c22 = m0 * m5 - m4 * m1;

    for (let k = 0; k < vc; k++) {
      const k3 = k * 3;
      const x = pArr[k3], y = pArr[k3 + 1], z = pArr[k3 + 2];
      const o3 = (vOff + k) * 3;
      pos[o3]     = m0 * x + m4 * y + m8  * z + m12;
      pos[o3 + 1] = m1 * x + m5 * y + m9  * z + m13;
      pos[o3 + 2] = m2 * x + m6 * y + m10 * z + m14;
      if (nArr) {
        const nx = nArr[k3], ny = nArr[k3 + 1], nz = nArr[k3 + 2];
        const tnx = (c00 * nx + c10 * ny + c20 * nz) * nSign;
        const tny = (c01 * nx + c11 * ny + c21 * nz) * nSign;
        const tnz = (c02 * nx + c12 * ny + c22 * nz) * nSign;
        const nl = Math.hypot(tnx, tny, tnz) || 1;
        norm[o3] = tnx / nl; norm[o3 + 1] = tny / nl; norm[o3 + 2] = tnz / nl;
      } else {
        norm[o3 + 1] = 1;
      }
    }
    if (uv) uv.set(g.attributes.uv.array.subarray(0, vc * 2), vOff * 2);
    if (col) col.set(g.attributes.color.array.subarray(0, vc * 3), vOff * 3);

    const flipWinding = det < 0;
    if (g.index) {
      const src = g.index.array;
      for (let k = 0; k < src.length; k += 3) {
        idx[iOff + k] = src[k] + vOff;
        if (flipWinding) {
          idx[iOff + k + 1] = src[k + 2] + vOff;
          idx[iOff + k + 2] = src[k + 1] + vOff;
        } else {
          idx[iOff + k + 1] = src[k + 1] + vOff;
          idx[iOff + k + 2] = src[k + 2] + vOff;
        }
      }
      iOff += src.length;
    } else {
      for (let k = 0; k < vc; k += 3) {
        idx[iOff + k] = vOff + k;
        if (flipWinding && k + 2 < vc) {
          idx[iOff + k + 1] = vOff + k + 2;
          idx[iOff + k + 2] = vOff + k + 1;
        } else {
          if (k + 1 < vc) idx[iOff + k + 1] = vOff + k + 1;
          if (k + 2 < vc) idx[iOff + k + 2] = vOff + k + 2;
        }
      }
      iOff += vc;
    }
    vOff += vc;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  if (uv) out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

export function mergeStaticMeshes(root, opts = {}) {
  if (!root) return root;
  const skip = opts.skip || null;
  const skipFn = opts.skipFn || null;
  const buckets = new Map();
  const ident = new Float64Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);

  function walk(obj, parentObj, parentMat) {
    if (obj !== root) {
      if (obj.visible === false) return;
      if (skip && skip.has(obj)) return;
      if (skipFn && skipFn(obj)) return;
      if (obj.userData?.noMerge || obj.userData?.numDecal || obj.userData?.rainLight) return;
    }
    const mat = obj === root ? ident : mulMat4(parentMat, localMat4(obj));
    if (obj !== root && obj.geometry && obj.material && !Array.isArray(obj.material)
      && !obj.isInstancedMesh && !obj.isSprite && !obj.isLine) {
      const pos = obj.geometry.attributes?.position;
      if (pos && pos.count > 0) {
        let byFlag = buckets.get(obj.material);
        if (!byFlag) { byFlag = new Map(); buckets.set(obj.material, byFlag); }
        const flagKey = `${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}|${obj.renderOrder || 0}`;
        let list = byFlag.get(flagKey);
        if (!list) { list = []; byFlag.set(flagKey, list); }
        list.push({ mesh: obj, parent: parentObj, mat });
      }
    }
    const ch = obj.children;
    for (let i = 0; i < ch.length; i++) walk(ch[i], obj, mat);
  }
  walk(root, null, ident);

  const removeChild = (parent, child) => {
    if (!parent) return;
    if (typeof parent.remove === 'function') parent.remove(child);
    else if (parent.children) {
      const idx = parent.children.indexOf(child);
      if (idx >= 0) parent.children.splice(idx, 1);
    }
  };

  for (const [material, byFlag] of buckets) {
    for (const list of byFlag.values()) {
      if (list.length < 2) continue;
      const mergedGeo = mergeTransformedEntries(list);
      const first = list[0].mesh;
      const merged = new THREE.Mesh(mergedGeo, material);
      merged.castShadow = !!first.castShadow;
      merged.receiveShadow = !!first.receiveShadow;
      if (first.renderOrder) merged.renderOrder = first.renderOrder;
      for (let i = 0; i < list.length; i++) {
        const { mesh: m, parent } = list[i];
        removeChild(parent, m);
        if (m.geometry && !m.geometry.userData?.shared) m.geometry.dispose();
      }
      root.add(merged);
    }
  }

  // Prune empty anonymous helper Groups left after merging (never touch named/slot/userData groups)
  const prune = obj => {
    for (let i = obj.children.length - 1; i >= 0; i--) {
      const c = obj.children[i];
      prune(c);
      if (c.isObject3D && !c.geometry && !c.isSprite && !c.isLine
        && c.children.length === 0 && !c.name && Object.keys(c.userData || {}).length === 0) {
        removeChild(obj, c);
      }
    }
  };
  prune(root);
  return root;
}

export function gearDisplay(gear) {
  return getPooledMat('gear-' + gear, () => {
    const map = makeCanvasTexture(128, 64, ctx => {
      ctx.fillStyle = '#0a1118';
      ctx.fillRect(0, 0, 128, 64);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 50px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(gear || 'N', 64, 56);
      for (let i = 0; i < 8; i++) {
        ctx.fillStyle = i < gear ? '#55ffc5' : '#203f51';
        ctx.fillRect(5 + i * 15, 4, 12, 6);
      }
    });
    return new THREE.MeshBasicMaterial({ map, toneMapped: false });
  });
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

function subdivideStations(stations, steps) {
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
  const col = opts.color ?? 0x0b1018;
  const glassMat = getPooledMat(`glass_${col}`, () => new THREE.MeshPhysicalMaterial({
    color: col,
    roughness: 0.05,
    metalness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  }));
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
  const bucketMat = getPooledMat(`lBucket_${isTail ? 1 : 0}`, () => new THREE.MeshStandardMaterial({
    color: isTail ? 0x140609 : 0x090b10,
    roughness: 0.30,
    metalness: 0.42,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  }));
  group.add(new THREE.Mesh(
    buildSurfacePatch(stations, x0, x1, v0Eval, v1Eval, { smooth, nu, nv, offset: L * 0.0014 }),
    bucketMat
  ));

  // Helper to emit a sub-strip inside the contoured light housing (u in [0..1], f0..f1 in [0..1] across width)
  const ledCol = isTail ? 0xff2222 : (opts.drlColor ?? 0xf4f9ff);
  const ledEm = isTail ? 0xff1010 : (opts.drlEmissive ?? 0xdbeeff);
  const ledInt = opts.intensity ?? (isTail ? 2.4 : 2.8);
  const ledMat = getPooledMat(`lLed_${ledCol}_${ledEm}_${ledInt}`, () => new THREE.MeshStandardMaterial({
    color: ledCol,
    emissive: ledEm,
    emissiveIntensity: ledInt,
    roughness: 0.10,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  }));
  const accCol = opts.accentColor ?? 0xfff5d6;
  const accEm = opts.accentEmissive;
  const accInt = (opts.intensity ?? 2.6) * 0.95;
  const accentMat = accEm ? getPooledMat(`lAcc_${accCol}_${accEm}_${accInt}`, () => new THREE.MeshStandardMaterial({
    color: accCol,
    emissive: accEm,
    emissiveIntensity: accInt,
    roughness: 0.10,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  })) : ledMat;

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
  const lensCol = isTail ? 0x5c060a : (opts.lensTint ?? 0xe8f5ff);
  const lensMat = getPooledMat(`lLens_${isTail ? 1 : 0}_${lensCol}`, () => new THREE.MeshPhysicalMaterial({
    color: lensCol,
    roughness: 0.04,
    metalness: 0.10,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    transparent: true,
    opacity: isTail ? 0.40 : 0.28,
    depthWrite: false,
  }));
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

export function addTaillightCluster(group, x, y, z, len, h, w, rx = 0, ry = 0, rz = 0, opts = {}) {
  const d = Math.min(len, h * 0.85);
  const cluster = new THREE.Group();
  cluster.position.set(x, y, z);
  if (rx || ry || rz) cluster.rotation.set(rx, ry, rz);

  // 1. Opaque dark smoked housing flush inside rear cutout
  const bucketMat = getPooledMat('tlBucket', () => new THREE.MeshStandardMaterial({
    color: 0x10080a,
    roughness: 0.45,
    metalness: 0.30,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  }));
  addBox(cluster, d * 0.55, h * 0.96, w * 0.96, bucketMat, d * 0.12, 0, 0);

  // 2. Crisp recessed LED light-blade signature
  const tlInt = opts.intensity ?? 2.1;
  const ledMat = getPooledMat(`tlLed_${tlInt}`, () => new THREE.MeshStandardMaterial({
    color: 0xff2626,
    emissive: 0xff1212,
    emissiveIntensity: tlInt,
    roughness: 0.18,
    metalness: 0.1,
  }));
  addBox(cluster, d * 0.22, h * 0.24, w * 0.86, ledMat, -d * 0.14, h * 0.14, 0);
  addBox(cluster, d * 0.22, h * 0.18, w * 0.72, ledMat, -d * 0.14, -h * 0.18, 0);

  // 3. Thin flush smoked ruby clearcoated glass lens cover
  const lensMat = getPooledMat('tlLens', () => new THREE.MeshPhysicalMaterial({
    color: 0x6b0808,
    roughness: 0.06,
    metalness: 0.10,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    transparent: true,
    opacity: 0.44,
    depthWrite: false,
  }));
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
  if (mat === _shared?.mats.exhaust) {
    // Cylinder +Y points out of the rotated tailpipe. Keep the inset with its damage slot.
    const inner = makeStdMat(0x190e0c, 0.5, 0.2, { emissive: 0xff3708, emissiveIntensity: 0 });
    inner.userData.hotTip = true;
    const depth = h * 0.51;
    addCyl(group, rt * 0.78, rt * 0.78, h * 0.03, seg, inner,
      x - Math.cos(ry) * depth, y, z + Math.sin(ry) * depth, rx, ry, rz).castShadow = false;
  }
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

  // Merge static rim parts in-place while keeping spinGroup indices 0 (tire) and 3 (rimBarrel) invariant.
  const mergeGroupInPlace = meshes => {
    const valid = meshes.filter(m => m.geometry?.attributes?.position?.count > 0);
    if (valid.length < 2) return;
    const entries = valid.map(m => ({ mesh: m, mat: localMat4(m) }));
    const mergedGeo = mergeTransformedEntries(entries);
    const keep = valid[0];
    if (keep.geometry && !keep.geometry.userData?.shared) keep.geometry.dispose();
    keep.geometry = mergedGeo;
    keep.position.set(0, 0, 0);
    keep.rotation.set(0, 0, 0);
    keep.scale.set(1, 1, 1);
    for (let i = 1; i < valid.length; i++) {
      spinGroup.remove(valid[i]);
      if (valid[i].geometry && !valid[i].geometry.userData?.shared) valid[i].geometry.dispose();
    }
  };
  mergeGroupInPlace([swOuter, swInner]);
  mergeGroupInPlace([rimBarrel, innerDrum, innerLip]);
  mergeGroupInPlace([lipMesh, hubMesh, ...spinGroup.children.filter(c => c.material === mats.rim && c !== lipMesh && c !== hubMesh)]);

  // 5. Stationary brake rotor + caliper + open-wheel brake duct (attached to uprightGroup, NOT spinGroup)
  const disc = makeStdMat(0x8e98a6, 0.38, 0.85, { emissive: 0xff1904, emissiveIntensity: 0 });
  uprightGroup.userData.disc = disc;
  const rotor = addCyl(uprightGroup, r * 0.43, r * 0.43, w * 0.12, 16, disc, 0, 0, -sideSign * (hw * 0.12), Math.PI / 2, 0, 0);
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

/* ---------- Brake Lights & Boost Plume ---------- */
export function addBrakeLights(group, xRear, y, zOff, L) {
  const blGroup = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xff2222,
    emissive: 0xff1100,
    emissiveIntensity: 5.0,
    roughness: 0.2,
  });
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0xff2818,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  const s = L * 0.041;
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
  } else if (k === 'grass') {
    // Unit-normalized flat grass blade/fleck (X=length 1.0, Y=thickness 1.0, Z=width 1.0)
    const pos = new Float32Array([
      -0.50, -0.50, -0.22,   0.00, -0.50, -0.50,   0.50, -0.50, -0.14,   0.04, -0.50,  0.50,
      -0.46,  0.50, -0.18,   0.02,  0.50, -0.44,   0.48,  0.50, -0.10,   0.00,  0.50,  0.46,
    ]);
    const idx = [
      0, 2, 1,  0, 3, 2,
      4, 5, 6,  4, 6, 7,
      0, 1, 5,  0, 5, 4,
      1, 2, 6,  1, 6, 5,
      2, 3, 7,  2, 7, 6,
      3, 0, 4,  3, 4, 7,
    ];
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
  } else if (k === 'turf') {
    // Unit-normalized irregular blocky dirt/turf clod (~1.0 diameter)
    const pos = new Float32Array([
      -0.48, -0.44, -0.42,   0.46, -0.50, -0.36,   0.50, -0.40,  0.44,  -0.40, -0.48,  0.48,
      -0.38,  0.46, -0.46,   0.42,  0.50, -0.32,   0.44,  0.40,  0.40,  -0.46,  0.44,  0.36,
    ]);
    const idx = [
      0, 2, 1,  0, 3, 2,
      4, 5, 6,  4, 6, 7,
      0, 1, 5,  0, 5, 4,
      1, 2, 6,  1, 6, 5,
      2, 3, 7,  2, 7, 6,
      3, 0, 4,  3, 4, 7,
    ];
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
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

/* ---------- Visual-Only Chassis Suspension Amplification & Kerb/Bump Dynamics ---------- */
export const SUSPENSION_VIS = {
  gp:      { rollMul: 1.9, pitchMul: 2.0, heaveMul: 1.8, pivotX: -0.04, pivotY: 0.032, maxRoll: 0.075, maxPitch: 0.032, minHeave: -0.009, maxHeave: 0.022, clearance: 0.018, halfBodyW: 0.36, halfBodyL: 0.48, kerbGain: 0.85, joltFreq: 21, joltZeta: 0.48 },
  formula: { rollMul: 2.2, pitchMul: 2.2, heaveMul: 2.1, pivotX: -0.03, pivotY: 0.035, maxRoll: 0.090, maxPitch: 0.038, minHeave: -0.010, maxHeave: 0.025, clearance: 0.018, halfBodyW: 0.32, halfBodyL: 0.48, kerbGain: 0.95, joltFreq: 20, joltZeta: 0.47 },
  indy:    { rollMul: 2.0, pitchMul: 2.1, heaveMul: 1.9, pivotX: -0.04, pivotY: 0.035, maxRoll: 0.082, maxPitch: 0.035, minHeave: -0.010, maxHeave: 0.024, clearance: 0.018, halfBodyW: 0.33, halfBodyL: 0.48, kerbGain: 0.90, joltFreq: 20, joltZeta: 0.48 },
  proto:   { rollMul: 2.5, pitchMul: 2.6, heaveMul: 2.4, pivotX: -0.03, pivotY: 0.040, maxRoll: 0.100, maxPitch: 0.042, minHeave: -0.012, maxHeave: 0.028, clearance: 0.022, halfBodyW: 0.44, halfBodyL: 0.46, kerbGain: 1.05, joltFreq: 18, joltZeta: 0.46 },
  hyper:   { rollMul: 2.7, pitchMul: 2.8, heaveMul: 2.6, pivotX: -0.03, pivotY: 0.042, maxRoll: 0.105, maxPitch: 0.045, minHeave: -0.012, maxHeave: 0.030, clearance: 0.022, halfBodyW: 0.44, halfBodyL: 0.46, kerbGain: 1.08, joltFreq: 18, joltZeta: 0.46 },
  gt:      { rollMul: 3.2, pitchMul: 3.3, heaveMul: 3.0, pivotX:  0.00, pivotY: 0.052, maxRoll: 0.125, maxPitch: 0.052, minHeave: -0.014, maxHeave: 0.034, clearance: 0.024, halfBodyW: 0.46, halfBodyL: 0.46, kerbGain: 1.25, joltFreq: 16, joltZeta: 0.44 },
  stock:   { rollMul: 3.6, pitchMul: 3.6, heaveMul: 3.4, pivotX:  0.03, pivotY: 0.062, maxRoll: 0.145, maxPitch: 0.060, minHeave: -0.016, maxHeave: 0.038, clearance: 0.028, halfBodyW: 0.46, halfBodyL: 0.46, kerbGain: 1.35, joltFreq: 14, joltZeta: 0.42 },
  truck:   { rollMul: 3.8, pitchMul: 3.7, heaveMul: 3.5, pivotX:  0.04, pivotY: 0.072, maxRoll: 0.155, maxPitch: 0.064, minHeave: -0.018, maxHeave: 0.042, clearance: 0.032, halfBodyW: 0.46, halfBodyL: 0.46, kerbGain: 1.40, joltFreq: 13, joltZeta: 0.42 },
  kart:    { rollMul: 1.5, pitchMul: 1.5, heaveMul: 1.6, pivotX: -0.02, pivotY: 0.045, maxRoll: 0.070, maxPitch: 0.035, minHeave: -0.008, maxHeave: 0.024, clearance: 0.020, halfBodyW: 0.40, halfBodyL: 0.44, kerbGain: 0.90, joltFreq: 24, joltZeta: 0.50 },
};

// Smooth 0..1 blend: 0 during normal suspension driving (wheels planted), 1 during flips/airborne launches.
export function computeRigidTumbleBlend(roll = 0, pitch = 0, z = 0) {
  const rT = (Math.abs(roll) - 0.20) / 0.16;
  const pT = (Math.abs(pitch) - 0.16) / 0.14;
  const zT = (z - 0.12) / 0.20;
  const t = Math.max(rT, pT, zT);
  return t <= 0 ? 0 : (t >= 1 ? 1 : t * t * (3 - 2 * t));
}

export function computeWheelVisualY(wa, i, state, scale = 1) {
  const gz = state?.wheelGroundZ && Number.isFinite(state.wheelGroundZ[i]) ? state.wheelGroundZ[i] : 0;
  const dy = gz * scale;
  return Math.max(-wa.r * 0.10, Math.min(wa.r * 0.36, dy));
}

function _isRoughSurface(s) {
  return s === 'grass' || s === 'dirt' || s === 'gravel';
}

// Work in the sprung chassis frame (+X forward, +Z right). Spin about the tilted column.
export function createDriver(parent, wheel, L, mat1, mat2, kart = false) {
  const driver = new THREE.Group();
  driver.name = 'driver';
  driver.userData.noMerge = true;
  parent.add(driver);
  wheel.rotation.order = 'ZXY';
  const baseY = wheel.position.y;
  const tilt = wheel.rotation.z;
  const grip = L * (kart ? .056 : .013);
  const radius = L * (kart ? .019 : .0058);
  const bone = L * (kart ? .108 : .031);
  const headR = L * (kart ? .076 : .028);
  const head = setShadow(new THREE.Mesh(new THREE.SphereGeometry(headR, 16, 12), mat2));
  head.name = 'helmet';
  const glass = new THREE.CylinderGeometry(headR * 1.025, headR * 1.04, headR * .54, 16, 1, true, -1.24, 2.48);
  glass.rotateY(Math.PI / 2);
  const visor = new THREE.Mesh(glass, getSharedAssets().mats.glass);
  visor.position.y = headR * .07;
  head.add(visor);

  // One draw for the suit, sleeves, elbows, gloves and thumbs.
  const fabric = getPooledMat('driver', () => makeStdMat(0xffffff, .62, .06));
  const suit = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 8), fabric, 13);
  suit.receiveShadow = true;
  driver.add(head, suit);
  const torso = new THREE.Object3D();
  torso.scale.set(kart ? .064 * L : .026 * L, kart ? .092 * L : .013 * L, kart ? .072 * L : .024 * L);
  const arms = [-1, 1].map(side => ({
    side, shoulder: new THREE.Vector3(), elbow: new THREE.Vector3(),
    upper: new THREE.Object3D(), lower: new THREE.Object3D(), joint: new THREE.Object3D(),
    cuff: new THREE.Object3D(), hand: new THREE.Object3D(), thumb: new THREE.Object3D(),
  }));
  const axis = new THREE.Vector3();
  const glove = new THREE.Color(0xf2f4fa);
  let index = 0;
  function draw(part, color) {
    part.updateMatrix();
    suit.setMatrixAt(index, part.matrix);
    suit.setColorAt(index++, color);
  }
  function sleeve(part, a, b) {
    aimStrut(part, a, b);
    part.scale.set(radius, part.scale.y * .5 + radius * .65, radius);
    draw(part, mat1.color);
  }
  function update(state) {
    const motion = state?.motion;
    const pitch = motion?.pitch || 0, roll = motion?.roll || 0;
    const buzz = motion?.buzz || 0, gaze = motion?.gaze || 0;
    const dx = -headR * pitch * .8, dz = headR * (roll * .55 - gaze * .12);
    torso.position.set(L * (kart ? -.065 : -.012) + dx * .55, baseY - L * (kart ? .063 : .008), dz * .45);
    torso.rotation.set(roll * .38, gaze * .16, (kart ? .22 : 0) + pitch * .42);
    head.position.set(L * (kart ? -.055 : -.014) + dx, baseY + L * (kart ? .067 : .009) + headR * buzz * .035, dz);
    head.rotation.set(roll + buzz * .014, gaze, pitch + buzz * .023);
    wheel.position.y = baseY + radius * buzz * .11;
    const angle = wheel.rotation.x;
    index = 0;
    draw(torso, mat1.color);
    for (const { side, shoulder, elbow, upper, lower, joint, cuff, hand, thumb } of arms) {
      shoulder.set(torso.position.x + L * (kart ? .007 : .009),
        baseY + radius * (side * roll - .2), torso.position.z + side * L * (kart ? .055 : .019));
      const wrist = hand.position;
      const rise = -side * grip * Math.sin(angle);
      wrist.set(wheel.position.x - rise * Math.sin(tilt), wheel.position.y + rise * Math.cos(tilt), side * grip * Math.cos(angle));

      // Equal bone lengths put the elbow on a circle halfway along the reach.
      axis.subVectors(wrist, shoulder);
      const reach = axis.length();
      axis.multiplyScalar(1 / reach);
      const down = kart ? -.85 : -.32;
      const dot = down * axis.y + side * axis.z;
      elbow.set(-dot * axis.x, down - dot * axis.y, side - dot * axis.z);
      elbow.multiplyScalar(Math.sqrt(Math.max(0, bone * bone - reach * reach * .25)) / elbow.length());
      elbow.x += (shoulder.x + wrist.x) * .5;
      elbow.y += (shoulder.y + wrist.y) * .5;
      elbow.z += (shoulder.z + wrist.z) * .5;
      sleeve(upper, shoulder, elbow);
      sleeve(lower, elbow, wrist);
      joint.position.copy(elbow);
      joint.scale.set(radius, radius, radius);
      draw(joint, mat1.color);
      cuff.quaternion.copy(lower.quaternion);
      cuff.position.lerpVectors(wrist, elbow, .22);
      cuff.scale.set(radius * 1.04, radius * .64, radius * 1.04);
      draw(cuff, mat2.color);
      hand.rotation.order = 'ZXY';
      hand.rotation.set(angle, 0, tilt);
      hand.scale.set(radius * 1.1, radius * 1.36, radius);
      draw(hand, glove);
      thumb.position.set(wrist.x - radius * .62, wrist.y - rise * .22, wrist.z * .78);
      thumb.scale.set(radius * .68, radius * .6, radius * .65);
      draw(thumb, glove);
    }
    suit.instanceMatrix.needsUpdate = suit.instanceColor.needsUpdate = true;
  }
  return { update, arms, head, wheel };
}

export function createChassisRig(kind, L, W) {
  const cfg = SUSPENSION_VIS[kind] || SUSPENSION_VIS.gt;
  const px = L * cfg.pivotX;
  const py = L * cfg.pivotY;

  const chassisPivot = new THREE.Group();
  chassisPivot.name = 'chassisPivot';
  chassisPivot.position.set(px, py, 0);
  chassisPivot.rotation.order = 'YXZ';

  const chassisGroup = new THREE.Group();
  chassisGroup.name = 'chassisGroup';
  chassisGroup.position.set(-px, -py, 0);
  chassisPivot.add(chassisGroup);

  const prevGroundZ = [0, 0, 0, 0];
  const prevSurf = ['asphalt', 'asphalt', 'asphalt', 'asphalt'];
  let seeded = false;
  let joltHeave = 0, vHeave = 0;
  let joltRoll = 0, vRoll = 0;
  let joltPitch = 0, vPitch = 0;
  let bumpPhase = 0;
  let curRoll = 0, curPitch = 0, curHeave = 0;

  function update(state, dt = 0.016, scale = 1) {
    const physRoll = state?.roll || 0;
    const physPitch = state?.pitch || 0;
    const physHeave = state?.heave || 0;
    const tumble = computeRigidTumbleBlend(physRoll, physPitch, physHeave);
    const sprungW = 1 - tumble;
    const dtC = Math.min(0.05, Math.max(0.001, dt || 0.016));
    const vAbs = Math.abs(state?.v || 0);
    const wgz = state?.wheelGroundZ;
    const wsf = state?.wheelSurf;

    // 1. Detect single-wheel kerb hits & grass/off-track transitions -> corner jolt impulses
    if (wgz || wsf) {
      if (!seeded) {
        for (let i = 0; i < 4; i++) {
          prevGroundZ[i] = wgz ? (wgz[i] || 0) : 0;
          prevSurf[i] = wsf ? (wsf[i] || 'asphalt') : 'asphalt';
        }
        seeded = true;
      } else {
        const spdF = Math.max(0.15, Math.min(1.35, vAbs / 28));
        bumpPhase = (bumpPhase + vAbs * dtC * 2.4) % (Math.PI * 200);
        for (let i = 0; i < 4; i++) {
          const gz = wgz ? (wgz[i] || 0) : 0;
          const surf = wsf ? (wsf[i] || 'asphalt') : 'asphalt';
          const dGz = gz - prevGroundZ[i];
          const wasSurf = prevSurf[i];
          const frontSign = i < 2 ? 1 : -1;
          const sideSign = (i % 2 === 0) ? 1 : -1;

          // Kerb climb / sawtooth rib strike
          const hitKerb = (surf === 'kerb' && wasSurf !== 'kerb');
          if (dGz > 0.004 || hitKerb) {
            const stepH = Math.min(0.06, Math.max(dGz, hitKerb ? 0.026 : 0));
            const imp = stepH * spdF * cfg.kerbGain;
            vHeave += imp * 1.1;
            vRoll += sideSign * imp * 26;
            vPitch += frontSign * imp * 10;
          } else if (dGz < -0.006) {
            const dropH = Math.min(0.05, -dGz);
            const imp = dropH * spdF * cfg.kerbGain * 0.55;
            vHeave -= imp * 0.9;
            vRoll -= sideSign * imp * 18;
            vPitch -= frontSign * imp * 7;
          }

          // Grass / dirt / gravel edge transition jolt
          const isRough = _isRoughSurface(surf);
          const wasRough = _isRoughSurface(wasSurf);
          if (isRough !== wasRough && vAbs > 3) {
            const edgeSign = isRough ? -1 : 1;
            const imp = 0.028 * spdF * cfg.kerbGain;
            vHeave += edgeSign * imp * 0.85;
            vRoll += edgeSign * sideSign * imp * 22;
            vPitch += edgeSign * frontSign * imp * 9;
          }

          // Continuous kerb rumble & rough-surface chatter
          if (vAbs > 4 && (surf === 'kerb' || isRough)) {
            const amp = (surf === 'kerb' ? 0.012 : 0.009) * spdF * cfg.kerbGain;
            const wave = Math.sin(bumpPhase * (surf === 'kerb' ? 1.8 : 1.1) + i * 2.17)
              + 0.45 * Math.sin(bumpPhase * 3.1 + i * 4.3);
            vHeave += wave * amp * 1.4 * dtC * 60;
            vRoll += sideSign * wave * amp * 16 * dtC * 60;
            vPitch += frontSign * wave * amp * 6 * dtC * 60;
          }

          prevGroundZ[i] = gz;
          prevSurf[i] = surf;
        }
      }
    }

    // 2. Integrate damped 3-DOF visual jolt oscillator (2 substeps for frame-rate stability)
    const wN = cfg.joltFreq;
    const wN2 = wN * wN;
    const damp = 2 * cfg.joltZeta * wN;
    const hSub = dtC * 0.5;
    for (let s = 0; s < 2; s++) {
      vHeave += (-wN2 * joltHeave - damp * vHeave) * hSub;
      joltHeave += vHeave * hSub;
      vRoll += (-wN2 * joltRoll - damp * vRoll) * hSub;
      joltRoll += vRoll * hSub;
      vPitch += (-wN2 * joltPitch - damp * vPitch) * hSub;
      joltPitch += vPitch * hSub;
    }
    // Safety clamps on oscillator state
    joltHeave = Math.max(-0.02, Math.min(0.025, joltHeave));
    joltRoll = Math.max(-cfg.maxRoll * 0.65, Math.min(cfg.maxRoll * 0.65, joltRoll));
    joltPitch = Math.max(-cfg.maxPitch * 0.65, Math.min(cfg.maxPitch * 0.65, joltPitch));

    // 3. Combine amplified physics + visual jolt and clamp to prevent ground/tire clipping
    const rawRoll = (physRoll * cfg.rollMul + joltRoll) * sprungW;
    const rawPitch = (physPitch * cfg.pitchMul + joltPitch) * sprungW;
    curRoll = Math.max(-cfg.maxRoll, Math.min(cfg.maxRoll, rawRoll));
    curPitch = Math.max(-cfg.maxPitch, Math.min(cfg.maxPitch, rawPitch));

    const dropRoll = (W * cfg.halfBodyW) * Math.abs(Math.sin(curRoll));
    const dropPitch = (L * cfg.halfBodyL) * Math.abs(Math.sin(curPitch));
    const minSafeHeave = -(L * (cfg.clearance - 0.003) - dropRoll - dropPitch);
    const rawHeave = ((physHeave * scale) * cfg.heaveMul + joltHeave * L) * sprungW;
    const loHeave = Math.max(L * cfg.minHeave, minSafeHeave);
    curHeave = Math.max(loHeave, Math.min(L * cfg.maxHeave, rawHeave));

    chassisPivot.position.set(px, py + curHeave, 0);
    chassisPivot.rotation.set(-curRoll, 0, curPitch);
    return { roll: curRoll, pitch: curPitch, heave: curHeave, tumble };
  }

  function transformPoint(pt, out) {
    const dx = pt.x - px;
    const dy = pt.y - py;
    const dz = pt.z;
    const cosZ = Math.cos(curPitch), sinZ = Math.sin(curPitch);
    const x1 = dx * cosZ - dy * sinZ;
    const y1 = dx * sinZ + dy * cosZ;
    const cosX = Math.cos(-curRoll), sinX = Math.sin(-curRoll);
    const y2 = y1 * cosX - dz * sinX;
    const z2 = y1 * sinX + dz * cosX;
    return out.set(x1 + px, y2 + py + curHeave, z2);
  }

  return { cfg, chassisPivot, chassisGroup, update, transformPoint };
}
