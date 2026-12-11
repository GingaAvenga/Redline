// 3D race FX system: contact-patch tire/mud ribbons, pixel-volumetric smoke & fire, sparks with glow sprites, debris, shockwave rings, and track spills.
import * as THREE from 'three';
import { pose } from './geometry.js';
import { computeImpactShake } from './track3d-math.js';
import { getDebrisGeometry, buildDebrisPartMesh } from './cars3d.js';

export function createFxSystem(scene, view) {
  const { toWorld, carWorldPose } = view;
  const MAX_RIBBON_QUADS = 3000, MAX_RUT_SEGS = 1800, MAX_VOL = 4096, MAX_SCORCH = 64, MAX_PARTS = 420, MAX_DEBRIS = 520, MAX_RINGS = 16;
  let wheelTrails = new Map(), rutTrails = new Map(), volTime = 0, sparks = [], debris = [], rings = [], spillMeshes = new Map(), trackDebrisMeshes = new Map(), shake = 0, flashT = 0;

  const fxGroup = new THREE.Group();
  scene.add(fxGroup);

  // Pooled impact point lights (brief warm flash on heavy hits)
  const impactLights = [];
  let impactLightNext = 0;
  if (typeof THREE.PointLight === 'function') {
    for (let i = 0; i < 2; i++) {
      const l = new THREE.PointLight(0xffb84d, 0, 14, 2);
      l.castShadow = false;
      fxGroup.add(l);
      impactLights.push({ light: l, t: 1, dur: 0.15, peak: 0 });
    }
  }

  const _dummy = new THREE.Object3D();
  const _col = new THREE.Color();
  const _mat4 = new THREE.Matrix4();

  function patchInstAlphaMat(mat, key, billboard = false) {
    mat.customProgramCacheKey = () => key;
    mat.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aInstAlpha;
          varying float vInstAlpha;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vInstAlpha = aInstAlpha;`
        );
      if (billboard) {
        shader.vertexShader = shader.vertexShader.replace(
          '#include <project_vertex>',
          `vec4 mvPosition = vec4(0.0, 0.0, 0.0, 1.0);
          #ifdef USE_INSTANCING
            mvPosition = modelViewMatrix * instanceMatrix * mvPosition;
            float gSz = length(vec3(instanceMatrix[0].xyz));
          #else
            mvPosition = modelViewMatrix * mvPosition;
            float gSz = 1.0;
          #endif
          mvPosition.xy += transformed.xy * gSz;
          gl_Position = projectionMatrix * mvPosition;`
        );
      }
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying float vInstAlpha;`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          diffuseColor.a *= vInstAlpha;`
        );
    };
    return mat;
  }

  function makeInstPool(baseGeo, mat, maxCount, opts = {}) {
    const geo = baseGeo.clone();
    const alphas = new Float32Array(maxCount);
    let alphaAttr = null;
    if (opts.hasAlpha) {
      alphaAttr = new THREE.InstancedBufferAttribute(alphas, 1);
      geo.setAttribute('aInstAlpha', alphaAttr);
    }
    const inst = new THREE.InstancedMesh(geo, mat, maxCount);
    inst.count = 0;
    inst.frustumCulled = false;
    if (opts.renderOrder !== undefined) inst.renderOrder = opts.renderOrder;
    if (opts.castShadow) inst.castShadow = true;
    if (opts.hasColor) {
      _col.setHex(0xffffff);
      inst.setColorAt(0, _col);
    }
    fxGroup.add(inst);
    return { inst, alphas, alphaAttr };
  }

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
    grass: getDebrisGeometry('grass'),
    turf: getDebrisGeometry('turf'),
  };
  const sparkGeo = new THREE.BoxGeometry(0.032, 0.032, 0.24);
  const glowGeo = new THREE.PlaneGeometry(1.8, 1.8);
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
  const scorchMat = new THREE.MeshBasicMaterial({
    color: 0x0a0a0c, transparent: true, opacity: 0.62, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
  });

  // ---- Pooled ring-buffered contact-patch ribbon mesh (tire rubber + carried-on mud streaks) ----
  const RIBBON_Y = 0.0045;
  const RIBBON_UV_PER_M = 0.5; // texture length = 2 m of tire travel
  const ssm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  function createContactPatchTexture() {
    if (typeof document === 'undefined') return null;
    const TW = 128, TH = 256;
    const c = document.createElement('canvas');
    c.width = TW; c.height = TH;
    const g = c.getContext('2d');
    if (!g || !g.createImageData) return null;
    const img = g.createImageData(TW, TH);
    const px = img.data;
    let seed = 90210;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    // Fine longitudinal rubber-grain striations: coherent per-column weight with slow integer-frequency drift
    // along V (integer cycles keep the texture seamless when it repeats along the ribbon).
    const grain = new Float32Array(TW), gFreq = new Uint8Array(TW), gPhase = new Float32Array(TW);
    for (let x = 0; x < TW; x++) { grain[x] = 0.55 + 0.45 * rnd(); gFreq[x] = 1 + Math.floor(rnd() * 3); gPhase[x] = rnd() * 6.2832; }
    for (let x = 0; x < TW; x++) grain[x] = 0.25 * grain[(x + TW - 1) % TW] + 0.5 * grain[x] + 0.25 * grain[(x + 1) % TW];
    for (let y = 0; y < TH; y++) {
      const v = (y + 0.5) / TH;
      // Subtle longitudinal chatter bands (integer harmonics => tileable)
      const chatter = 0.80 + 0.20 * (0.5 + 0.5 * Math.sin(6.2832 * 3 * v + 1.3)) * (0.55 + 0.45 * Math.sin(6.2832 * 7 * v + 0.4));
      for (let x = 0; x < TW; x++) {
        const u = (x + 0.5) / TW;
        const edge = ssm(0, 0.16, u) * ssm(1, 0.84, u);
        const sh = (Math.abs(u - 0.5) - 0.30) / 0.13;
        const shoulder = 0.78 + 0.28 * Math.exp(-sh * sh);
        const drift = 0.84 + 0.16 * Math.sin(6.2832 * gFreq[x] * v + gPhase[x]);
        const bristle = 0.88 + 0.12 * rnd();
        const a = Math.min(1, Math.max(0, edge * shoulder * grain[x] * drift * chatter * bristle));
        const o = (y * TW + x) * 4;
        px[o] = 255; px[o + 1] = 255; px[o + 2] = 255; px[o + 3] = Math.round(a * 255);
      }
    }
    g.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.userData.shared = true;
    return tex;
  }
  const contactPatchTex = createContactPatchTexture();
  const ribbonMat = new THREE.MeshBasicMaterial({
    map: contactPatchTex, color: 0xffffff, vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });
  ribbonMat.customProgramCacheKey = () => 'redline-fx-ribbon-v1';
  ribbonMat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n attribute float aVertAlpha;\n varying float vVertAlpha;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n vVertAlpha = aVertAlpha;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n varying float vVertAlpha;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.a *= vVertAlpha;');
  };
  const rbPos = new Float32Array(MAX_RIBBON_QUADS * 12), rbUv = new Float32Array(MAX_RIBBON_QUADS * 8);
  const rbCol = new Float32Array(MAX_RIBBON_QUADS * 12), rbAlpha = new Float32Array(MAX_RIBBON_QUADS * 4);
  const rbIdx = new Uint32Array(MAX_RIBBON_QUADS * 6);
  for (let q = 0; q < MAX_RIBBON_QUADS; q++) {
    const v = q * 4, i = q * 6;
    rbIdx[i] = v; rbIdx[i + 1] = v + 1; rbIdx[i + 2] = v + 2; rbIdx[i + 3] = v; rbIdx[i + 4] = v + 2; rbIdx[i + 5] = v + 3;
  }
  const ribbonGeo = new THREE.BufferGeometry();
  const rbAttrs = {
    position: new THREE.BufferAttribute(rbPos, 3), uv: new THREE.BufferAttribute(rbUv, 2),
    color: new THREE.BufferAttribute(rbCol, 3), aVertAlpha: new THREE.BufferAttribute(rbAlpha, 1),
  };
  for (const k in rbAttrs) { if (THREE.DynamicDrawUsage) rbAttrs[k].setUsage(THREE.DynamicDrawUsage); ribbonGeo.setAttribute(k, rbAttrs[k]); }
  ribbonGeo.setIndex(new THREE.BufferAttribute(rbIdx, 1));
  ribbonGeo.setDrawRange(0, 0);
  const ribbonMesh = new THREE.Mesh(ribbonGeo, ribbonMat);
  ribbonMesh.frustumCulled = false;
  ribbonMesh.renderOrder = 16.2;
  fxGroup.add(ribbonMesh);
  let ribbonHead = 0, ribbonCount = 0, ribbonDirty = false;

  // Stamp one tapered quad between two cross-sections (a -> b); each carries centre, perpendicular, half-width, alpha, rgb, V.
  function pushRibbonQuad(a, b) {
    const q = ribbonHead, p = q * 12, u = q * 8, cI = q * 12, aI = q * 4;
    const lx0 = a.x + a.px * a.hw, lz0 = a.z + a.pz * a.hw, rx0 = a.x - a.px * a.hw, rz0 = a.z - a.pz * a.hw;
    const lx1 = b.x + b.px * b.hw, lz1 = b.z + b.pz * b.hw, rx1 = b.x - b.px * b.hw, rz1 = b.z - b.pz * b.hw;
    rbPos[p] = lx0; rbPos[p + 1] = a.y; rbPos[p + 2] = lz0;
    rbPos[p + 3] = rx0; rbPos[p + 4] = a.y; rbPos[p + 5] = rz0;
    rbPos[p + 6] = rx1; rbPos[p + 7] = b.y; rbPos[p + 8] = rz1;
    rbPos[p + 9] = lx1; rbPos[p + 10] = b.y; rbPos[p + 11] = lz1;
    rbUv[u] = 0; rbUv[u + 1] = a.v; rbUv[u + 2] = 1; rbUv[u + 3] = a.v; rbUv[u + 4] = 1; rbUv[u + 5] = b.v; rbUv[u + 6] = 0; rbUv[u + 7] = b.v;
    for (let k = 0; k < 2; k++) {
      rbCol[cI + k * 3] = a.r; rbCol[cI + k * 3 + 1] = a.g; rbCol[cI + k * 3 + 2] = a.b;
      rbCol[cI + 6 + k * 3] = b.r; rbCol[cI + 6 + k * 3 + 1] = b.g; rbCol[cI + 6 + k * 3 + 2] = b.b;
    }
    rbAlpha[aI] = a.a; rbAlpha[aI + 1] = a.a; rbAlpha[aI + 2] = b.a; rbAlpha[aI + 3] = b.a;
    ribbonHead = (ribbonHead + 1) % MAX_RIBBON_QUADS;
    if (ribbonCount < MAX_RIBBON_QUADS) ribbonCount++;
    ribbonGeo.setDrawRange(0, ribbonCount * 6);
    ribbonDirty = true;
  }
  function flushRibbon() {
    if (!ribbonDirty) return;
    for (const k in rbAttrs) rbAttrs[k].needsUpdate = true;
    ribbonDirty = false;
  }
  function endWheelTrail(t, scale) {
    if (!t.has) return;
    t.has = false;
    if (t.a < 0.02) return;
    // Tapered tail: ribbon fades to zero ahead of the last contact point along the heading
    const hx = t.pz, hz = -t.px, len = 0.35 * scale;
    pushRibbonQuad(t, { x: t.x + hx * len, y: t.y, z: t.z + hz * len, px: t.px, pz: t.pz, hw: t.hw * 0.7, a: 0, r: t.r, g: t.g, b: t.b, v: t.v + len * RIBBON_UV_PER_M / scale });
  }
  // One call per tire per frame. opts: { active, wx, wy, s, d, vx, vy, ang, widthM, alpha, r, g, b } (r,g,b linear 0..1)
  function addWheelRibbon(key, o) {
    let t = wheelTrails.get(key);
    if (!t) { t = { has: false, x: 0, y: 0, z: 0, px: 0, pz: 1, hw: 0, a: 0, r: 0, g: 0, b: 0, v: 0 }; wheelTrails.set(key, t); }
    const scale = view.getScale();
    if (!o || !o.active) { endWheelTrail(t, scale); return; }
    const w = toWorld(o.wx, o.wy, o.s || 0, o.d || 0);
    const sp = Math.hypot(o.vx, o.vy);
    // Align to the tire's ground velocity vector (fall back to body heading when nearly stationary)
    const hx = sp > 1.5 ? o.vx / sp : Math.cos(o.ang || 0), hz = sp > 1.5 ? o.vy / sp : Math.sin(o.ang || 0);
    const cur = { x: w.x, y: w.y + RIBBON_Y, z: w.z, px: -hz, pz: hx, hw: Math.max(0.004, o.widthM * scale * 0.5), a: o.alpha, r: o.r, g: o.g, b: o.b, v: 0 };
    if (t.has) {
      const dist = Math.hypot(cur.x - t.x, cur.z - t.z);
      if (dist < 0.08 * scale) return;
      if (dist > 8 * scale) t.has = false;
      else {
        cur.v = t.v + dist * RIBBON_UV_PER_M / scale;
        pushRibbonQuad(t, cur);
        Object.assign(t, cur);
        return;
      }
    }
    // Tapered start: first cross-section is fully transparent and ramps in over the next segment
    Object.assign(t, cur, { a: 0, v: 0, has: true });
  }

  // ---- Pooled ring-buffered 3D grass rut strips (5-vertex sculpted cross-section: outerL, bermL, trough, bermR, outerR) ----
  const RUT_FLOOR_Y = 0.003;
  const RUT_COLS = 5;
  const RUT_VERTS_PER_SEG = RUT_COLS * 2; // 10 verts (a + b) per segment
  const RUT_IDX_PER_SEG = 4 * 6; // 4 quads = 8 tris = 24 indices per segment
  const rutMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, vertexColors: true, roughness: 0.92, metalness: 0.0,
    transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
  });
  rutMat.customProgramCacheKey = () => 'redline-fx-grass-rut-v2';
  rutMat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n attribute float aVertAlpha;\n attribute float aRutRough;\n varying float vVertAlpha;\n varying float vRutRough;\n varying vec3 vRutWorldPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n vVertAlpha = aVertAlpha;\n vRutRough = aRutRough;\n vRutWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float vVertAlpha;
        varying float vRutRough;
        varying vec3 vRutWorldPos;
        float rutHash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
        float rutNoise2(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(rutHash2(i), rutHash2(i + vec2(1.0, 0.0)), u.x),
                     mix(rutHash2(i + vec2(0.0, 1.0)), rutHash2(i + vec2(1.0, 1.0)), u.x), u.y);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 rPos = vRutWorldPos.xz;
        float rClump = rutNoise2(rPos * 5.5 + vec2(2.3, 7.1));
        float rGrain = rutNoise2(rPos * 19.0 + vec2(13.7, 4.9));
        float rEdgeN = rutNoise2(rPos * 11.5 + vec2(8.4, 15.2));
        // Break up outer skirt alpha with high-frequency world-space noise for ragged torn-turf border
        float rAlpha = smoothstep(0.14, 0.78, vVertAlpha + (rEdgeN - 0.5) * 0.42 * (1.0 - vVertAlpha));
        diffuseColor.a *= rAlpha;
        // Multi-scale dirt grain/clump albedo modulation
        diffuseColor.rgb *= mix(0.76, 1.24, rClump * 0.62 + rGrain * 0.38);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float rGrainR = rutNoise2(vRutWorldPos.xz * 19.0 + vec2(13.7, 4.9));
        roughnessFactor = clamp(vRutRough + (rGrainR - 0.5) * 0.12, 0.80, 0.98);`);
  };
  const rtPos = new Float32Array(MAX_RUT_SEGS * RUT_VERTS_PER_SEG * 3);
  const rtNorm = new Float32Array(MAX_RUT_SEGS * RUT_VERTS_PER_SEG * 3);
  const rtCol = new Float32Array(MAX_RUT_SEGS * RUT_VERTS_PER_SEG * 3);
  const rtAlpha = new Float32Array(MAX_RUT_SEGS * RUT_VERTS_PER_SEG);
  const rtRough = new Float32Array(MAX_RUT_SEGS * RUT_VERTS_PER_SEG);
  const rtIdx = new Uint32Array(MAX_RUT_SEGS * RUT_IDX_PER_SEG);
  for (let s = 0; s < MAX_RUT_SEGS; s++) {
    const v0 = s * RUT_VERTS_PER_SEG;
    let o = s * RUT_IDX_PER_SEG;
    for (let k = 0; k < 4; k++) {
      const a0 = v0 + k, a1 = v0 + k + 1, b0 = v0 + RUT_COLS + k, b1 = v0 + RUT_COLS + k + 1;
      rtIdx[o++] = a0; rtIdx[o++] = a1; rtIdx[o++] = b1;
      rtIdx[o++] = a0; rtIdx[o++] = b1; rtIdx[o++] = b0;
    }
  }
  const rutGeo = new THREE.BufferGeometry();
  const rtAttrs = {
    position: new THREE.BufferAttribute(rtPos, 3),
    normal: new THREE.BufferAttribute(rtNorm, 3),
    color: new THREE.BufferAttribute(rtCol, 3),
    aVertAlpha: new THREE.BufferAttribute(rtAlpha, 1),
    aRutRough: new THREE.BufferAttribute(rtRough, 1),
  };
  for (const k in rtAttrs) { if (THREE.DynamicDrawUsage) rtAttrs[k].setUsage(THREE.DynamicDrawUsage); rutGeo.setAttribute(k, rtAttrs[k]); }
  rutGeo.setIndex(new THREE.BufferAttribute(rtIdx, 1));
  rutGeo.setDrawRange(0, 0);
  const rutMesh = new THREE.Mesh(rutGeo, rutMat);
  rutMesh.frustumCulled = false;
  rutMesh.receiveShadow = true;
  rutMesh.renderOrder = 16.1;
  fxGroup.add(rutMesh);
  let rutHead = 0, rutCount = 0, rutDirty = false;
  let lastRutWidthM = 0, lastRutDepthM = 0;

  // Cross-section profile: [latMul, heightMul, alphaMul, roughBase, normTiltP]
  // Concave 3D torn-earth groove: strong inward normal tilt on berm walls so sunlight catches one wall and shadows the other
  const RUT_PROFILE = [
    [ 1.45, 0.0, 0.00, 0.96,  0.32], // outerL torn-turf skirt (feathers into grass)
    [ 0.88, 1.0, 0.86, 0.93, -0.62], // bermL raised lip (inner wall faces -p)
    [ 0.00, 0.0, 1.00, 0.88,  0.00], // trough center (warm dark damp earth)
    [-0.88, 1.0, 0.86, 0.93,  0.62], // bermR raised lip (inner wall faces +p)
    [-1.45, 0.0, 0.00, 0.96, -0.32], // outerR torn-turf skirt (feathers into grass)
  ];
  function writeRutRow(baseVert, sec) {
    const wear = sec.wear || 0;
    // Warm sunlit linear-space earth palette: damp trough, warm exposed soil berms, earthy torn-turf skirts
    const trR = 0.095 + (1 - wear) * 0.015, trG = 0.055 + (1 - wear) * 0.010, trB = 0.025 + (1 - wear) * 0.005;
    const bmR = 0.185 + (1 - wear) * 0.020, bmG = 0.115 + (1 - wear) * 0.014, bmB = 0.055 + (1 - wear) * 0.008;
    const edR = 0.135, edG = 0.088, edB = 0.042;
    for (let k = 0; k < RUT_COLS; k++) {
      const pr = RUT_PROFILE[k];
      const lat = pr[0] * sec.hw;
      const vi = baseVert + k;
      const p3 = vi * 3;
      rtPos[p3] = sec.x + sec.px * lat;
      rtPos[p3 + 1] = sec.y + pr[1] * sec.bermH;
      rtPos[p3 + 2] = sec.z + sec.pz * lat;
      const tilt = pr[4] * (sec.bermH > 1e-5 ? 1 : 0);
      const ny = Math.sqrt(Math.max(0.01, 1 - tilt * tilt));
      rtNorm[p3] = sec.px * tilt;
      rtNorm[p3 + 1] = ny;
      rtNorm[p3 + 2] = sec.pz * tilt;
      if (k === 2) {
        rtCol[p3] = trR; rtCol[p3 + 1] = trG; rtCol[p3 + 2] = trB;
      } else if (k === 1 || k === 3) {
        rtCol[p3] = bmR; rtCol[p3 + 1] = bmG; rtCol[p3 + 2] = bmB;
      } else {
        rtCol[p3] = edR; rtCol[p3 + 1] = edG; rtCol[p3 + 2] = edB;
      }
      rtAlpha[vi] = sec.a * pr[2];
      rtRough[vi] = pr[3];
    }
  }
  function pushRutSeg(a, b) {
    const baseVert = rutHead * RUT_VERTS_PER_SEG;
    writeRutRow(baseVert, a);
    writeRutRow(baseVert + RUT_COLS, b);
    rutHead = (rutHead + 1) % MAX_RUT_SEGS;
    if (rutCount < MAX_RUT_SEGS) rutCount++;
    rutGeo.setDrawRange(0, rutCount * RUT_IDX_PER_SEG);
    rutDirty = true;
  }
  function flushGrassRuts() {
    if (!rutDirty) return;
    for (const k in rtAttrs) rtAttrs[k].needsUpdate = true;
    rutDirty = false;
  }
  function endGrassRut(t, scale) {
    if (!t.has) return;
    t.has = false;
    if (t.a < 0.02) return;
    // Soft tapered tail-out along wheel travel direction
    const hx = t.pz, hz = -t.px, len = 0.32 * scale;
    pushRutSeg(t, { x: t.x + hx * len, y: t.y, z: t.z + hz * len, px: t.px, pz: t.pz, hw: t.hw * 0.72, bermH: 0, a: 0, wear: t.wear });
  }
  // Per-wheel 3D grass rut strip. opts: { active, wx, wy, s, d, vx, vy, ang, widthM, depthM, alpha, wear }
  function addGrassRut(key, o) {
    let t = rutTrails.get(key);
    if (!t) { t = { has: false, segs: 0, x: 0, y: 0, z: 0, px: 0, pz: 1, hw: 0, bermH: 0, a: 0, wear: 0 }; rutTrails.set(key, t); }
    const scale = view.getScale();
    if (!o || !o.active) { endGrassRut(t, scale); return; }
    const w = toWorld(o.wx, o.wy, o.s || 0, o.d || 0);
    const sp = Math.hypot(o.vx, o.vy);
    let hx = sp > 1.0 ? o.vx / sp : Math.cos(o.ang || 0), hz = sp > 1.0 ? o.vy / sp : Math.sin(o.ang || 0);
    const widthM = Math.max(0.18, Math.min(0.45, o.widthM || 0.30));
    const depthM = Math.max(0.016, Math.min(0.042, o.depthM || 0.028));
    lastRutWidthM = widthM;
    lastRutDepthM = depthM;
    const cur = {
      x: w.x, y: w.y + RUT_FLOOR_Y * scale, z: w.z,
      px: -hz, pz: hx, hw: widthM * scale * 0.5,
      bermH: depthM * scale, a: Math.max(0, Math.min(1, o.alpha || 0.78)),
      wear: Math.max(0, Math.min(1, o.wear || 0)),
    };
    if (t.has) {
      const dx = cur.x - t.x, dz = cur.z - t.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.08 * scale) return;
      if (dist > 8 * scale) {
        endGrassRut(t, scale);
      } else {
        // Align cross-section perpendicular to actual segment travel vector so corners join seamlessly without gaps
        const segPx = -dz / dist, segPz = dx / dist;
        cur.px = segPx;
        cur.pz = segPz;
        if (t.segs === 0) {
          t.px = segPx;
          t.pz = segPz;
        }
        pushRutSeg(t, cur);
        Object.assign(t, cur, { has: true, segs: t.segs + 1 });
        return;
      }
    }
    // Soft tapered lead-in: first cross-section starts flush and transparent
    Object.assign(t, cur, { a: 0, bermH: 0, has: true, segs: 0 });
  }
  const scorchPool = makeInstPool(scorchGeo, scorchMat, MAX_SCORCH, { renderOrder: 16 });
  let scorchHead = 0, scorchCount = 0;

  const sparkMat = patchInstAlphaMat(new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 1.0, blending: THREE.AdditiveBlending, depthWrite: false,
  }), 'redline-fx-spark-v1');
  const sparkGlowMat = sparkGlowTex ? patchInstAlphaMat(new THREE.MeshBasicMaterial({
    map: sparkGlowTex, color: 0xffffff, transparent: true, opacity: 1.0, blending: THREE.AdditiveBlending, depthWrite: false,
  }), 'redline-fx-glow-v1', true) : null;
  const ringMat = patchInstAlphaMat(new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 1.0, side: THREE.DoubleSide, depthWrite: false,
  }), 'redline-fx-ring-v1');

  // ---- Teardown-style pixel-volumetric smoke & fire: fixed pool of instanced billboards, custom fragment shader ----
  const VOL_PIXELS = 44;
  const volSunDir = new THREE.Vector3(0.5, 0.8, 0.4).normalize();
  const volFirePos = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()];
  const volUniforms = {
    uTime: { value: 0 }, uPixels: { value: VOL_PIXELS }, uSunDir: { value: volSunDir },
    uSunColor: { value: new THREE.Color(1.0, 0.93, 0.80) }, uAmbient: { value: new THREE.Color(0.36, 0.44, 0.58) },
    uFirePos: { value: volFirePos }, uFireRange: { value: 1 },
  };
  const VOL_VERT = `
    attribute vec4 aCenterSize;
    attribute vec4 aState;
    attribute vec4 aColorGlow;
    attribute float aDens;
    attribute vec3 aVel;
    varying vec2 vUv;
    varying vec4 vState;
    varying vec4 vColorGlow;
    varying vec3 vWorld;
    varying float vRadius;
    varying float vDens;
    void main() {
      vUv = position.xy;
      vState = aState;
      vColorGlow = aColorGlow;
      vRadius = aCenterSize.w;
      vDens = aDens;
      vec2 localP = position.xy;
      // Gently stretch/shear aging puffs along their local velocity/wind vector in view space
      vec2 vScr = (viewMatrix * vec4(aVel, 0.0)).xy;
      float vLen = length(vScr);
      if (vLen > 1e-4 && aState.z < 1.5 || aState.z > 2.5) {
        vec2 vDir = vScr / max(1e-4, vLen);
        vec2 vPerp = vec2(-vDir.y, vDir.x);
        float stretch = clamp(vLen / max(0.06, aCenterSize.w * 2.6), 0.0, 0.55) * smoothstep(0.08, 0.55, aState.x);
        float pAlong = dot(localP, vDir) * (1.0 + stretch);
        float pAcross = dot(localP, vPerp) * (1.0 - stretch * 0.22);
        localP = vDir * pAlong + vPerp * pAcross;
      }
      vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
      vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
      vWorld = aCenterSize.xyz + (camRight * localP.x + camUp * localP.y) * aCenterSize.w;
      vec4 mv = viewMatrix * vec4(aCenterSize.xyz, 1.0);
      mv.xy += localP * aCenterSize.w;
      gl_Position = projectionMatrix * mv;
    }
  `;
  const VOL_FRAG = `
    uniform float uTime;
    uniform float uPixels;
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform vec3 uAmbient;
    uniform vec4 uFirePos[4];
    uniform float uFireRange;
    varying vec2 vUv;
    varying vec4 vState;
    varying vec4 vColorGlow;
    varying vec3 vWorld;
    varying float vRadius;
    varying float vDens;

    float h21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }
    float vn(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y);
    }
    float fbm(vec2 p) { return vn(p) * 0.55 + vn(p * 2.07 + vec2(5.3, 1.7)) * 0.30 + vn(p * 4.19 + vec2(11.1, 7.9)) * 0.15; }
    float bayer2(vec2 a) { a = mod(floor(a), 2.0); return fract(a.x * 0.5 + a.y * a.y * 0.75); }
    float bayer4(vec2 a) { return bayer2(a * 0.5) * 0.25 + bayer2(a); }

    void main() {
      float age = vState.x, seed = vState.y, kind = vState.z, gY = vState.w;
      bool isFire = kind > 1.5 && kind < 2.5;
      bool isWreck = kind > 0.5 && kind < 1.5;
      bool isDust = kind > 2.5;
      // Fine stylized volumetric grid: keep subtle crispness without chunky pixel-art blocks
      vec2 qSnap = (floor((vUv * 0.5 + 0.5) * uPixels) + 0.5) / uPixels * 2.0 - 1.0;
      vec2 q = mix(vUv, qSnap, 0.35);
      float r2 = dot(q, q);
      vec2 sp = q * 1.7 + vec2(seed * 17.3, seed * 9.1);
      vec2 flow = vec2(0.0, -uTime * (isFire ? 2.4 : 0.48));
      // Domain-warped FBM erosion so puff edges stay ragged and wispy instead of circular
      vec2 warp = vec2(fbm(sp * 1.3 + flow), fbm(sp * 1.3 + flow + vec2(4.7, 9.2))) - 0.5;
      float n = fbm(sp + warp * 0.85 + flow);
      float n2v = fbm(sp * 2.1 - warp * 0.6 + flow * 1.35 + 3.7);
      float dist = sqrt(r2) + (n - 0.5) * 0.92 + (n2v - 0.5) * 0.34;
      float body = (1.0 - smoothstep(0.20, 0.96, dist)) * smoothstep(0.16, 0.72, n * 0.7 + n2v * 0.3);
      float ageIn = smoothstep(0.0, 0.06, age);
      float ground = smoothstep(-0.20, 0.45, (vWorld.y - gY) / max(0.02, vRadius));
      float dens = isFire ? 1.0 : isWreck ? 0.96 : isDust ? 0.82 : 0.90;
      float a = body * ageIn * vDens * dens * ground;
      if (a < 0.008) discard;
      float tailDither = smoothstep(0.62, 1.0, age);
      if (!isFire && tailDither > 0.01 && a * 1.4 < bayer4(gl_FragCoord.xy) * tailDither * 0.45) discard;
      float microDither = (bayer4(gl_FragCoord.xy) - 0.5) * 0.025;

      // Procedural spherical normal perturbed by 3-octave FBM, lifted to world space via camera axes
      float zz = sqrt(max(0.0, 1.0 - r2));
      vec3 nV = normalize(vec3(q + (vec2(n, n2v) - 0.5) * 0.55, zz + 0.25));
      vec3 cR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
      vec3 cU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
      vec3 cB = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
      vec3 wN = normalize(cR * nV.x + cU * nV.y + cB * nV.z);
      float sun = clamp(dot(wN, uSunDir) * 0.85 + 0.15, 0.0, 1.0);
      vec3 amb = uAmbient * (0.45 + 0.55 * (wN.y * 0.5 + 0.5));
      vec3 lit = amb * 0.9 + uSunColor * sun * 0.85;
      vec3 base = vColorGlow.rgb;
      float fireL = vColorGlow.w;
      for (int i = 0; i < 4; i++) {
        float w = uFirePos[i].w;
        if (w > 0.0) fireL += w * (1.0 - smoothstep(0.0, uFireRange, distance(vWorld, uFirePos[i].xyz)));
      }
      fireL = clamp(fireL, 0.0, 1.5);
      float under = clamp(-wN.y * 0.8 + 0.3, 0.0, 1.0);
      vec3 col;
      if (isFire) {
        // Smooth multi-stage fire: white-yellow core -> golden orange -> crimson -> rising dark smoke
        float heat = clamp((1.0 - age) * 0.78 + (1.0 - sqrt(r2)) * 0.42 + (n2v - 0.5) * 0.52, 0.0, 1.0);
        vec3 cSmoke = vec3(0.07, 0.065, 0.065) * (0.6 + lit);
        vec3 cRed = vec3(0.76, 0.14, 0.03);
        vec3 cOrange = vec3(1.0, 0.46, 0.07);
        vec3 cYellow = vec3(1.0, 0.78, 0.22);
        vec3 cCore = vec3(1.0, 0.95, 0.72);
        col = mix(cSmoke, cRed, smoothstep(0.16, 0.36, heat));
        col = mix(col, cOrange, smoothstep(0.36, 0.58, heat));
        col = mix(col, cYellow, smoothstep(0.58, 0.78, heat));
        col = mix(col, cCore, smoothstep(0.78, 0.96, heat));
        col *= 0.94 + 0.12 * sin(uTime * 28.0 + seed * 40.0 + q.y * 8.0);
        col = mix(col, cSmoke, smoothstep(0.72, 0.92, age));
      } else if (isWreck) {
        col = (base * 3.0 + 0.02) * lit;
        col += vec3(1.0, 0.42, 0.10) * fireL * under * (1.1 + 0.6 * n);
      } else {
        float rim = pow(clamp(1.0 - zz, 0.0, 1.0), 2.0) * sun * 0.16;
        col = base * (lit + rim) * (isDust ? 1.08 : 1.05);
      }
      // Low per-puff alpha so much larger overlapping clouds stay airy and translucent
      float maxA = isFire ? 0.84 : isWreck ? 0.22 : isDust ? 0.16 : 0.15;
      float outA = clamp(a * (isFire ? 1.1 : 0.28) + microDither, 0.0, maxA);
      gl_FragColor = vec4(col, outA);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `;
  const volMat = new THREE.ShaderMaterial({
    uniforms: volUniforms, vertexShader: VOL_VERT, fragmentShader: VOL_FRAG,
    transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
  });
  volMat.customProgramCacheKey = () => 'redline-fx-vol-v1';
  const volGeo = new THREE.PlaneGeometry(2, 2);
  const volA = new Float32Array(MAX_VOL * 4), volB = new Float32Array(MAX_VOL * 4), volC = new Float32Array(MAX_VOL * 4), volD = new Float32Array(MAX_VOL), volV = new Float32Array(MAX_VOL * 3);
  const volAttrs = {
    aCenterSize: new THREE.InstancedBufferAttribute(volA, 4),
    aState: new THREE.InstancedBufferAttribute(volB, 4),
    aColorGlow: new THREE.InstancedBufferAttribute(volC, 4),
    aDens: new THREE.InstancedBufferAttribute(volD, 1),
    aVel: new THREE.InstancedBufferAttribute(volV, 3),
  };
  for (const k in volAttrs) { if (THREE.DynamicDrawUsage) volAttrs[k].setUsage(THREE.DynamicDrawUsage); volGeo.setAttribute(k, volAttrs[k]); }
  const volMesh = new THREE.InstancedMesh(volGeo, volMat, MAX_VOL);
  volMesh.count = 0;
  volMesh.frustumCulled = false;
  volMesh.renderOrder = 22;
  fxGroup.add(volMesh);
  // Fixed-size zero-GC SoA pool for physically advected volumetric smoke/fire
  const vpX = new Float32Array(MAX_VOL), vpY = new Float32Array(MAX_VOL), vpZ = new Float32Array(MAX_VOL), vpGroundY = new Float32Array(MAX_VOL);
  const vpVx = new Float32Array(MAX_VOL), vpVy = new Float32Array(MAX_VOL), vpVz = new Float32Array(MAX_VOL);
  const vpR0 = new Float32Array(MAX_VOL), vpR = new Float32Array(MAX_VOL), vpRCap = new Float32Array(MAX_VOL), vpMass = new Float32Array(MAX_VOL), vpHeat = new Float32Array(MAX_VOL);
  const vpAge = new Float32Array(MAX_VOL), vpLife = new Float32Array(MAX_VOL), vpDilute = new Float32Array(MAX_VOL), vpSeed = new Float32Array(MAX_VOL);
  const vpCR = new Float32Array(MAX_VOL), vpCG = new Float32Array(MAX_VOL), vpCB = new Float32Array(MAX_VOL), vpGlow = new Float32Array(MAX_VOL);
  const vpKind = new Uint8Array(MAX_VOL);
  let volActive = 0, volSeq = 0, volEvictCursor = 0;
  // Track-level ambient wind (deterministic direction & speed per track, with low-frequency gusting)
  let windDir = 0.65, windBaseMps = 4.2;
  function seedWindFromTrack() {
    const G = view.getG && view.getG();
    const h = G && G.bounds ? Math.abs(Math.round(G.bounds[0] * 13 + G.bounds[1] * 31 + (G.L || 0) * 7)) : 17;
    windDir = ((h % 360) * Math.PI) / 180;
    windBaseMps = 3.8 + (h % 18) * 0.1;
  }
  const MAX_WAKE_CARS = 32;
  const wakeCars = Array.from({ length: MAX_WAKE_CARS }, () => ({
    x: 0, y: 0, z: 0, fx: 1, fz: 0, rx: 0, rz: 1,
    halfL: 1, halfW: 0.5, speedW: 0, speedFrac: 0, wakeStr: 1, boundR2: 1,
  }));
  // Flickering warm point lights around burning wrecks (always in the scene so lit materials never recompile)
  const fireLights = [0, 1].map(() => {
    const l = new THREE.PointLight(0xff7a22, 0, 10, 2);
    fxGroup.add(l);
    return l;
  });
  const VOL_LIFE_MUL = [11.5, 14.0, 1.0, 8.5];
  const VOL_DEF_HEAT = [0.68, 1.15, 1.50, 0.11];
  const VOL_R_CAP = [14.5, 16.5, 1.5, 12.5];
  const sparkPool = makeInstPool(sparkGeo, sparkMat, MAX_PARTS, { hasAlpha: true, hasColor: true });
  const sparkGlowPool = sparkGlowMat ? makeInstPool(glowGeo, sparkGlowMat, MAX_PARTS, { hasAlpha: true, hasColor: true }) : null;
  const ringPool = makeInstPool(ringGeo, ringMat, MAX_RINGS, { hasAlpha: true, hasColor: true });

  const debrisMatRubber = patchInstAlphaMat(new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.9, metalness: 0.2, transparent: true, opacity: 1,
  }), 'redline-fx-debris-v1');
  const debrisMatCarbon = patchInstAlphaMat(new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.45, metalness: 0.35, transparent: true, opacity: 1,
  }), 'redline-fx-debris-v1');
  const debrisMatBody = patchInstAlphaMat(new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.45, metalness: 0.2, transparent: true, opacity: 1,
  }), 'redline-fx-debris-v1');
  const debrisPools = {};
  for (const dk of Object.keys(debrisGeos)) {
    const mat = (dk === 'rubber' || dk === 'grass' || dk === 'turf') ? debrisMatRubber : (dk === 'carbon' || dk === 'wishbone') ? debrisMatCarbon : debrisMatBody;
    debrisPools[dk] = makeInstPool(debrisGeos[dk] || debrisGeo, mat, MAX_DEBRIS, { hasAlpha: true, hasColor: true, castShadow: true });
  }
  const spillGeo = new THREE.PlaneGeometry(2, 2);
  spillGeo.rotateX(-Math.PI / 2);
  const makeSpillTex = kind => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const isGravel = kind === 'gravel';
    const isGrass = kind === 'grass_clippings';
    const isMud = kind === 'dark_mud';
    let seed = isGravel ? 1337 : isGrass ? 7331 : isMud ? 9001 : 4242;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const streakCol = isGravel ? '184,164,130' : isGrass ? '82,114,42' : isMud ? '50,36,24' : '96,72,46';
    // Wispy longitudinal streaks (no round polka-dot blob)
    for (let s = 0; s < 14; s++) {
      const x0 = 8 + rnd() * 34;
      const x1 = 86 + rnd() * 34;
      const y0 = 64 + (rnd() - 0.5) * 34;
      const y1 = y0 + (rnd() - 0.5) * 14;
      const lg = g.createLinearGradient(x0, y0, x1, y1);
      const aPeak = (isGravel ? 0.16 : isMud ? 0.28 : isGrass ? 0.18 : 0.20) + rnd() * 0.14;
      lg.addColorStop(0, `rgba(${streakCol},0)`);
      lg.addColorStop(0.32, `rgba(${streakCol},${aPeak.toFixed(2)})`);
      lg.addColorStop(0.70, `rgba(${streakCol},${(aPeak * 0.72).toFixed(2)})`);
      lg.addColorStop(1, `rgba(${streakCol},0)`);
      g.strokeStyle = lg;
      g.lineWidth = (isMud ? 3.2 : 2.5) + rnd() * 6.5;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(x0, y0);
      g.quadraticCurveTo((x0 + x1) * 0.5, (y0 + y1) * 0.5 + (rnd() - 0.5) * 10, x1, y1);
      g.stroke();
    }
    // Scattered loose grains, shredded blades, or wet mud clods flung along the streak
    const nGrains = isGravel ? 240 : isGrass ? 230 : isMud ? 180 : 190;
    for (let k = 0; k < nGrains; k++) {
      const u = (rnd() + rnd()) * 0.5; // denser in middle along length
      const x = 6 + u * 116;
      const spread = 12 + (1 - Math.abs(u - 0.5) * 1.4) * 32;
      const y = 64 + (rnd() - 0.5) * 2 * spread * Math.pow(rnd(), 0.7);
      const rx = isGrass ? (1.5 + rnd() * 2.8) : isMud ? (1.1 + rnd() * 2.8) : isGravel ? (0.8 + rnd() * 2.1) : (0.9 + rnd() * 2.4);
      const ry = isGrass ? rx * (0.22 + rnd() * 0.24) : rx * (0.45 + rnd() * 0.45);
      const a = 0.35 + rnd() * 0.5;
      g.fillStyle = isGravel
        ? (rnd() > 0.45 ? `rgba(208,190,158,${a.toFixed(2)})` : `rgba(138,120,94,${a.toFixed(2)})`)
        : isGrass
          ? (rnd() > 0.55 ? `rgba(104,138,48,${a.toFixed(2)})` : rnd() > 0.25 ? `rgba(74,108,36,${a.toFixed(2)})` : `rgba(128,144,58,${a.toFixed(2)})`)
          : isMud
            ? (rnd() > 0.45 ? `rgba(61,46,30,${a.toFixed(2)})` : `rgba(40,28,18,${a.toFixed(2)})`)
            : (rnd() > 0.5 ? `rgba(116,88,58,${a.toFixed(2)})` : `rgba(68,50,32,${a.toFixed(2)})`);
      g.save();
      g.translate(x, y);
      g.rotate((rnd() - 0.5) * (isGrass ? 1.8 : 0.7));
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
  const SPILL_TEX = {
    gravel: makeSpillTex('gravel'),
    dirt: makeSpillTex('dirt'),
    grass_clippings: makeSpillTex('grass_clippings'),
    dark_mud: makeSpillTex('dark_mud'),
  };
  function stampSpillTexture(ctx, kind, ang, seed, alpha = 1) {
    const src = (SPILL_TEX[kind] || SPILL_TEX.dirt).image;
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
  function createSpillCanvas(kind, ang, seed) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SPILL_TEX_SIZE;
    const ctx = canvas.getContext('2d');
    stampSpillTexture(ctx, kind, ang, seed, 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return { canvas, ctx, tex };
  }

  function disposeDebrisMesh(obj) {
    obj.traverse(ch => {
      if (ch.geometry && !ch.geometry.userData?.shared) ch.geometry.dispose();
      if (ch.material) {
        const ms = Array.isArray(ch.material) ? ch.material : [ch.material];
        for (const mt of ms) {
          if (!mt || mt.userData?.shared) continue;
          if (mt.map && !mt.map.userData?.shared) mt.map.dispose();
          mt.dispose();
        }
      }
    });
  }

  function clearFxGroup() {
    ribbonHead = 0; ribbonCount = 0; ribbonGeo.setDrawRange(0, 0); wheelTrails.clear();
    rutHead = 0; rutCount = 0; rutGeo.setDrawRange(0, 0); rutTrails.clear();
    scorchHead = 0; scorchCount = 0; scorchPool.inst.count = 0;
    volMesh.count = 0;
    for (const l of fireLights) l.intensity = 0;
    sparkPool.inst.count = 0;
    if (sparkGlowPool) sparkGlowPool.inst.count = 0;
    ringPool.inst.count = 0;
    for (const dk in debrisPools) debrisPools[dk].inst.count = 0;
    for (const rec of spillMeshes.values()) { fxGroup.remove(rec.mesh); rec.mesh.material.dispose(); rec.tex.dispose(); }
    for (const obj of trackDebrisMeshes.values()) { fxGroup.remove(obj); disposeDebrisMesh(obj); }
    spillMeshes.clear();
    trackDebrisMeshes.clear();
    debris = []; volActive = 0; sparks = []; rings = [];
  }

  function resetFx() {
    clearFxGroup();
    seedWindFromTrack();
    shake = 0; flashT = 0;
  }

  function emit(wx, wy, s, vx, vy, rMeters, col, life, kind = 'smoke', glow = 0, opts = null) {
    const scale = view.getScale();
    const isSpark = kind === 'spark';
    const isFire = kind === 'fire';
    const w = toWorld(wx, wy, s, 0);
    const sz = Math.max(0.02, rMeters * scale * (isSpark ? 0.6 : 1.05));
    if (isSpark) {
      if (sparks.length >= MAX_PARTS) sparks.shift();
      _dummy.position.set(w.x, w.y + sz * 0.5, w.z);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.setScalar(sz);
      _dummy.lookAt(w.x + vx * scale, w.y + 0.18, w.z + vy * scale);
      _dummy.updateMatrix();
      _col.set(col);
      sparks.push({
        x: w.x, y: w.y + sz * 0.5, z: w.z, groundY: w.y + 0.05,
        vx: vx * scale, vy: 1.5, vz: vy * scale,
        rx: _dummy.rotation.x, ry: _dummy.rotation.y, rz: _dummy.rotation.z,
        s: sz, t: 0, life,
        r: _col.r * 1.6, g: _col.g * 1.6, b: _col.b * 1.6,
        gr: _col.r, gg: _col.g, gb: _col.b,
      });
      return;
    }
    let idx = volActive;
    if (volActive >= MAX_VOL) {
      // O(1) strided 16-slot oldest-particle recycling (graceful, zero allocation)
      let oldI = volEvictCursor, oldFrac = -1;
      for (let sI = 0; sI < 16; sI++) {
        const j = (volEvictCursor + sI * 251) % MAX_VOL;
        const f = vpAge[j] / Math.max(1e-3, vpLife[j]);
        if (f > oldFrac) { oldFrac = f; oldI = j; }
      }
      volEvictCursor = (volEvictCursor + 1) % MAX_VOL;
      idx = oldI;
    } else {
      volActive++;
    }
    _col.set(col);
    // 0 = tire smoke, 1 = wreck smoke, 2 = fire, 3 = dust/mud; untyped 'smoke' is classified by colour
    const lum = 0.2126 * _col.r + 0.7152 * _col.g + 0.0722 * _col.b;
    const k = kind === 'tire' ? 0 : kind === 'wreck' ? 1 : isFire ? 2 : kind === 'dust' ? 3 : (lum < 0.08 ? 1 : 0);
    const heat = opts && Number.isFinite(opts.heat) ? opts.heat : VOL_DEF_HEAT[k];
    const mass = opts && Number.isFinite(opts.mass) ? opts.mass : (k === 1 ? 1.1 : k === 2 ? 1.2 : k === 3 ? 0.75 : 0.95);
    const initVy = opts && Number.isFinite(opts.vyMps) ? opts.vyMps * scale : (0.25 + heat * 0.60) * scale;
    const lifeSec = opts && Number.isFinite(opts.lifeSec) ? opts.lifeSec : Math.max(0.15, life * VOL_LIFE_MUL[k]);
    const r0 = Math.max(0.018, sz);
    const rCapMul = opts && Number.isFinite(opts.rCapMul) ? opts.rCapMul : VOL_R_CAP[k];
    vpX[idx] = w.x; vpY[idx] = w.y + r0 * 0.45; vpZ[idx] = w.z; vpGroundY[idx] = w.y;
    vpVx[idx] = vx * scale; vpVy[idx] = initVy; vpVz[idx] = vy * scale;
    vpR0[idx] = r0; vpR[idx] = r0; vpRCap[idx] = r0 * rCapMul; vpMass[idx] = mass; vpHeat[idx] = heat;
    vpAge[idx] = 0; vpLife[idx] = Math.max(0.2, lifeSec); vpDilute[idx] = 0;
    vpSeed[idx] = ((++volSeq * 0.61803398875) % 1) * 64;
    vpKind[idx] = k;
    vpCR[idx] = _col.r; vpCG[idx] = _col.g; vpCB[idx] = _col.b; vpGlow[idx] = glow;
  }

  // Distance-interpolated sub-stepping along a moving emitter segment (zero beads, cohesive wispy trails)
  function emitTrail(x0, y0, x1, y1, s, stepM, vx, vy, rMeters, col, lifeSec, kind = 'tire', glow = 0, opts = null) {
    const dx = x1 - x0, dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (!Number.isFinite(dist) || dist > 12) {
      emit(x1, y1, s, vx, vy, rMeters, col, lifeSec, kind, glow, opts ? { ...opts, lifeSec } : { lifeSec });
      return;
    }
    const n = Math.min(6, Math.max(1, Math.ceil(dist / Math.max(0.12, stepM))));
    const invD = dist > 1e-4 ? 1 / dist : 0;
    const px = -dy * invD, py = dx * invD;
    const jit = rMeters * 0.35;
    const oUse = opts ? { ...opts, lifeSec } : { lifeSec };
    for (let i = 0; i < n; i++) {
      const f = n === 1 ? 1 : (i + 1) / n;
      const off = (((volSeq + i) & 1) ? 1 : -1) * jit * (0.4 + 0.6 * ((volSeq * 0.37) % 1));
      emit(x0 + dx * f + px * off, y0 + dy * f + py * off, s, vx, vy, rMeters, col, lifeSec, kind, glow, oUse);
    }
  }

  // Radial multi-puff crash impact cloud (4-8s hanging translucent dust/smoke over wreck site)
  function emitImpactCloud(wx, wy, s, imp, col, carW, isHeavy = false) {
    const n = isHeavy ? 14 : 10;
    const r0 = Math.max(0.14, carW * (isHeavy ? 0.14 : 0.11));
    const baseSp = (1.6 + Math.min(2.5, imp) * 2.2);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.2832 + ((i % 3) - 1) * 0.18;
      const ringF = 0.45 + (i % 3) * 0.28;
      const sp = baseSp * ringF;
      const ox = Math.cos(a) * r0 * 1.4, oy = Math.sin(a) * r0 * 1.4;
      const lifeSec = (isHeavy ? 9.5 : 7.5) + (i % 4) * 0.8;
      emit(wx + ox, wy + oy, s, Math.cos(a) * sp, Math.sin(a) * sp, r0, col, lifeSec, 'dust', 0, {
        heat: isHeavy ? 0.32 : 0.18,
        mass: isHeavy ? 0.95 : 0.80,
        vyMps: 0.6 + (i % 3) * 0.35,
        lifeSec,
      });
    }
  }

  function addMark(m) {
    const G = view.getG(), scale = view.getScale();
    const hasXY = Number.isFinite(m.wx) && Number.isFinite(m.wy);
    const q = hasXY ? { x: m.wx, y: m.wy, a: m.a } : pose(G, m.s, m.d);
    const w = toWorld(q.x, q.y, m.s || 0, m.d || 0);
    if (m.kind === 'skid') {
      const ang = m.a ?? q.a;
      const len = Math.max(0.14, m.len * scale * 1.9), hw = Math.max(0.035, m.w * scale * 0.7);
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const base = { y: w.y + RIBBON_Y, px: -dz, pz: dx, hw, r: 0.05, g: 0.055, b: 0.065 };
      pushRibbonQuad({ ...base, x: w.x - dx * len, z: w.z - dz * len, a: 0, v: 0 }, { ...base, x: w.x, z: w.z, a: 0.5, v: len * RIBBON_UV_PER_M / scale });
    } else {
      const sc = Math.max(0.22, m.r * scale);
      _dummy.position.set(w.x, w.y + 0.0032, w.z);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(sc, sc, sc);
      _dummy.updateMatrix();
      scorchPool.inst.setMatrixAt(scorchHead, _dummy.matrix);
      scorchPool.inst.instanceMatrix.needsUpdate = true;
      scorchHead = (scorchHead + 1) % MAX_SCORCH;
      if (scorchCount < MAX_SCORCH) scorchCount++;
      scorchPool.inst.count = scorchCount;
    }
  }

  function spawnRing(wx, wy, s, maxR, col, life) {
    const scale = view.getScale();
    if (rings.length >= MAX_RINGS) rings.shift();
    const w = toWorld(wx, wy, s, 0);
    _col.set(col);
    rings.push({ x: w.x, y: w.y + 0.08, z: w.z, maxR: Math.max(0.35, maxR * scale), t: 0, life, r: _col.r, g: _col.g, b: _col.b });
  }

  const GRASS_FRESH_COLS = ['#4c7a24', '#638c2d', '#3e621c', '#749c36'];
  const GRASS_TORN_COLS = ['#4c7a24', '#3e621c', '#543c24', '#638c2d'];
  const TURF_CLOD_COLS = ['#3d2a18', '#543c24', '#4a3520', '#3e4f1e'];

  function spawnDebris(wx, wy, s, vx, vz, kind, col, carW, opts) {
    const scale = view.getScale();
    if (debris.length >= MAX_DEBRIS) debris.shift();
    const w = toWorld(wx, wy, s, 0);
    const worldUnits = !!(opts && (opts.worldUnits || Number.isFinite(opts.sxM)));
    const dk = debrisPools[kind] ? kind : 'carbon';
    let sx, sy, sz, y0, groundY, vy, grav, settleVy;
    if (worldUnits) {
      sx = Math.max(0.004 * scale, (opts.sxM ?? 0.04) * scale);
      sy = Math.max(0.002 * scale, (opts.syM ?? opts.sxM ?? 0.04) * scale);
      sz = Math.max(0.004 * scale, (opts.szM ?? opts.sxM ?? 0.04) * scale);
      y0 = w.y + (opts.z0M ?? 0.03) * scale;
      groundY = w.y + sy * 0.5;
      vy = (opts.vyMps ?? 1.5) * scale;
      grav = (opts.gravityMps2 ?? 9.81) * scale;
      settleVy = 0.25 * scale;
    } else {
      const sBase = Math.max(0.025, carW * scale * (kind === 'rubber' ? 0.08 : kind === 'grass' ? 0.28 : kind === 'wheel' ? 0.16 : 0.14));
      sx = sBase; sy = sBase; sz = sBase;
      y0 = w.y + 0.16;
      groundY = w.y + sBase * 0.25;
      vy = opts?.vy ?? (1.8 + Math.random() * 2.8);
      grav = 12;
      settleVy = 0.25;
    }
    _col.set(col);
    const spin = opts?.spin || 14;
    const drag = opts && Number.isFinite(opts.drag) ? opts.drag : 0;
    const vertDrag = opts && Number.isFinite(opts.vertDrag) ? opts.vertDrag : 0;
    const restitution = opts && Number.isFinite(opts.restitution) ? opts.restitution : 0.28;
    const spinDamp = opts && Number.isFinite(opts.spinDamp) ? opts.spinDamp : 1;
    const settleFadeSec = opts && Number.isFinite(opts.settleFadeSec) ? opts.settleFadeSec : 0;
    const maxLifeSec = opts && Number.isFinite(opts.maxLifeSec) ? opts.maxLifeSec : 0;
    debris.push({
      kind: dk,
      x: w.x, y: y0, z: w.z, groundY,
      rotX: opts?.rotX ?? 0, rotY: opts?.rotY ?? 0, rotZ: opts?.rotZ ?? 0,
      sx, sy, sz,
      vx: vx * scale, vy, vz: vz * scale,
      grav, settleVy, restitution, spinDamp,
      rx: opts?.rx ?? (Math.random() - 0.5) * spin,
      ry: opts?.ry ?? (Math.random() - 0.5) * spin,
      rz: opts?.rz ?? (Math.random() - 0.5) * spin,
      drag, vertDrag, t: 0, settledT: 0, settleFadeSec, maxLifeSec,
      moving: true, sweeps: 0, fade: 1,
      r: _col.r, g: _col.g, b: _col.b,
    });
  }

  function spawnGrassRoost(wx, wy, s, tireAng, wheelRadius, vWx, vWy, speedMps, slipG, spinningW, torn, count) {
    const tCos = Math.cos(tireAng), tSin = Math.sin(tireAng);
    const patchBack = 0.7 * wheelRadius;
    const baseKick = 2.4 + Math.min(4.2, speedMps * 0.09) + slipG * 1.8 + (spinningW ? 1.4 : 0);
    const grassCols = torn ? GRASS_TORN_COLS : GRASS_FRESH_COLS;
    const coneHalfRad = 22 * (Math.PI / 180);
    for (let k = 0; k < count; k++) {
      const isClod = Math.random() >= 0.70;
      const latJit = (Math.random() - 0.5) * 0.14;
      const px = wx - tCos * patchBack - tSin * latJit;
      const py = wy - tSin * patchBack + tCos * latJit;
      const z0M = 0.02 + Math.random() * 0.03;
      const launchSpd = baseKick * (0.65 + Math.random() * 0.70);
      const launchAng = tireAng + Math.PI + (Math.random() * 2 - 1) * coneHalfRad;
      const elev = (12 + Math.random() * 18) * (Math.PI / 180);
      const horizSpd = launchSpd * Math.cos(elev);
      const vyMps = Math.min(3.2, Math.max(0.8, launchSpd * Math.sin(elev)));
      const inherit = 0.12 + Math.random() * 0.10;
      const gVx = vWx * inherit + Math.cos(launchAng) * horizSpd;
      const gVy = vWy * inherit + Math.sin(launchAng) * horizSpd;
      const energy = Math.min(2.2, Math.max(0.5, launchSpd / 5.0));
      const spinMax = (isClod ? 12 : 18) * energy;
      let sxM, syM, szM, drag, vertDrag, restitution, settleFadeSec, col;
      if (isClod) {
        const clodM = 0.04 + Math.random() * 0.04;
        sxM = clodM * (0.85 + Math.random() * 0.30);
        syM = clodM * (0.65 + Math.random() * 0.30);
        szM = clodM * (0.80 + Math.random() * 0.30);
        drag = 0.35 + Math.random() * 0.30;
        vertDrag = 0.15;
        restitution = 0.20 + Math.random() * 0.10;
        settleFadeSec = 1.8 + Math.random() * 0.8;
        col = TURF_CLOD_COLS[(Math.random() * TURF_CLOD_COLS.length) | 0];
      } else {
        const lenM = 0.02 + Math.random() * 0.03;
        const aspect = 1.8 + Math.random() * 0.7;
        sxM = lenM;
        szM = lenM / aspect;
        syM = szM * 0.35;
        drag = 4.2 + Math.random() * 1.6;
        vertDrag = 0.65;
        restitution = 0.05;
        settleFadeSec = 1.6 + Math.random() * 0.8;
        col = grassCols[(Math.random() * grassCols.length) | 0];
      }
      spawnDebris(px, py, s, gVx, gVy, isClod ? 'turf' : 'grass', col, 0, {
        worldUnits: true,
        sxM, syM, szM, z0M, vyMps,
        gravityMps2: 9.81,
        drag, vertDrag, restitution,
        spinDamp: 0.55,
        settleFadeSec,
        maxLifeSec: 4.0,
        rotX: Math.random() * 6.283,
        rotY: Math.random() * 6.283,
        rotZ: Math.random() * 6.283,
        rx: (Math.random() * 2 - 1) * spinMax,
        ry: (Math.random() * 2 - 1) * spinMax,
        rz: (Math.random() * 2 - 1) * spinMax,
      });
    }
  }

  function addImpactShake(wx, wy, norm, involvesTarget) {
    const focus = view.getCameraFocus ? view.getCameraFocus() : null;
    const distM = focus ? Math.hypot(wx - focus.x, wy - focus.y) : 0;
    shake = Math.max(shake, computeImpactShake(norm, distM, focus, involvesTarget));
    if (involvesTarget && norm > 0.6) flashT = Math.max(flashT, 0.25);
  }

  function triggerImpactFlash(wx, wy, s, intensity, hexCol = 0xffb84d) {
    const w = toWorld(wx, wy, s, 0);
    const rec = impactLights.length ? impactLights[impactLightNext++ % impactLights.length] : null;
    if (rec) {
      rec.light.position.set(w.x, w.y + 0.6, w.z);
      rec.light.color.set(hexCol);
      rec.peak = 40 * Math.min(1.6, Math.max(0.2, intensity));
      rec.t = 0;
      rec.dur = 0.12 + 0.06 * Math.min(1, intensity);
    }
    emit(wx, wy, s, 0, 0, Math.max(0.3, intensity) * (view.getCarW ? view.getCarW() : 1.2) * 0.6, 0xfff0c0, 0.12, 'fire');
  }

  function emitContactSparks(wx, wy, s, nx, ny, rvx, rvy, count, spMin, spSpan, rMeters, col, life) {
    const hasN = Number.isFinite(nx) && Number.isFinite(ny) && Math.hypot(nx, ny) > 0.1;
    let dirX = 0, dirY = 0;
    if (hasN) {
      const tx = -ny, ty = nx;
      const vt = Number.isFinite(rvx) && Number.isFinite(rvy) ? (rvx * tx + rvy * ty) : 0;
      const tSign = Math.abs(vt) > 0.25 ? Math.sign(vt) : (Math.random() < 0.5 ? 1 : -1);
      dirX = tx * tSign * 0.85 + nx * 0.28;
      dirY = ty * tSign * 0.85 + ny * 0.28;
    } else if (Number.isFinite(rvx) && Number.isFinite(rvy) && Math.hypot(rvx, rvy) > 0.5) {
      dirX = rvx; dirY = rvy;
    }
    const baseAng = (dirX || dirY) ? Math.atan2(dirY, dirX) : Math.random() * 6.28;
    for (let i = 0; i < count; i++) {
      const a = baseAng + (Math.random() - 0.5) * 0.82;
      const sp = spMin + Math.random() * spSpan;
      const jx = (Math.random() - 0.5) * 0.14;
      const jy = (Math.random() - 0.5) * 0.14;
      emit(wx + jx, wy + jy, s, Math.cos(a) * sp, Math.sin(a) * sp, rMeters, col, life * (0.75 + Math.random() * 0.45), 'spark');
    }
  }

  function onEvents(evs, R) {
    const G = view.getG();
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
          const sideSign = i === 0 ? 1 : -1;
          const r0 = Math.max(0.11, carW * 0.095);
          emit(wx, wy, e.s, vWx * 0.09 - sinA * sideSign * 0.6, vWy * 0.09 + cosA * sideSign * 0.6, r0, 0xf2f4f7, 0.72, 'tire', 0, { heat: 0.92, mass: 1.05 });
        }
      } else if (e.type === 'rub') {
        const q = Number.isFinite(e.px) && Number.isFinite(e.py) ? { x: e.px, y: e.py } : pose(G, e.s, e.d);
        emitContactSparks(q.x, q.y, e.s, e.nx, e.ny, e.rvx, e.rvy, 3, u * 1.4, u * 2.2, carW * 0.055, 0xffd24d, 0.16);
      } else if (e.type === 'contact') {
        const q = Number.isFinite(e.px) && Number.isFinite(e.py) ? { x: e.px, y: e.py } : pose(G, e.b.s, e.b.d);
        const mine = e.a.me || e.b.me, sh = e.tier === 'shunt';
        const sevN = Math.min(1.2, e.sev ?? 0.5);
        const nSp = Math.round(4 + sevN * 9);
        emitContactSparks(q.x, q.y, e.b.s, e.nx, e.ny, e.rvx, e.rvy, nSp, u * 1.8 * (1 + sevN), u * 3.0, carW * 0.06, 0xfff3b0, sh ? 0.24 : 0.18);
        emitContactSparks(q.x, q.y, e.b.s, e.nx, e.ny, e.rvx, e.rvy, nSp, u * 1.6 * (1 + sevN), u * 3.2, carW * 0.06, 0xff9e2c, sh ? 0.26 : 0.2);
        if (sevN > 0.45) triggerImpactFlash(q.x, q.y, e.b.s, sevN, 0xffb84d);
        for (let i = 0; i < (sh ? 5 : 3); i++) {
          const a = Math.random() * 6.28, sp = u * (1.2 + Math.random() * 2.6);
          const dk = i % 3 === 0 ? 'rubber' : i % 2 ? 'body' : 'carbon';
          const col = dk === 'rubber' ? '#141414' : dk === 'carbon' ? '#1a1d22' : e.b.c1;
          spawnDebris(q.x, q.y, e.b.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, col, carW);
        }
        if (sh || (e.sev || 0) > 0.45) emitImpactCloud(q.x, q.y, e.b.s, e.sev || 0.8, 0xb8b2a6, carW, sh);
        addImpactShake(q.x, q.y, Math.min(1.2, 0.35 + sevN), !!mine);
      } else if (e.type === 'wall') {
        const q = Number.isFinite(e.px) && Number.isFinite(e.py) ? { x: e.px, y: e.py } : pose(G, e.s, e.d);
        const nSp = e.imp > 0.5 ? 7 : 4;
        const impW = Math.min(1.2, Math.max(0.2, e.imp ?? 0.4));
        const nSpW = Math.round(nSp + impW * 8);
        emitContactSparks(q.x, q.y, e.s, e.nx, e.ny, e.rvx, e.rvy, nSpW, u * 2.0 * (1 + impW * 0.6), u * 3.4, carW * 0.065, 0xfff3b0, 0.22);
        emitContactSparks(q.x, q.y, e.s, e.nx, e.ny, e.rvx, e.rvy, nSpW, u * 1.8 * (1 + impW * 0.6), u * 3.6, carW * 0.065, 0xff9e2c, 0.24);
        if (impW > 0.35) triggerImpactFlash(q.x, q.y, e.s, impW, 0xffb84d);
        for (let i = 0; i < (e.imp > 0.5 ? 5 : 3); i++) {
          const a = Math.random() * 6.28, sp = u * (1.4 + Math.random() * 3.0);
          const dk = i % 3 === 0 ? 'carbon' : i % 4 === 1 ? 'rubber' : 'body';
          const col = dk === 'rubber' ? '#141414' : dk === 'carbon' ? '#1a1d22' : (i % 2 ? e.c.c1 : e.c.c2);
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, col, carW);
        }
        emitImpactCloud(q.x, q.y, e.s, e.imp || 0.7, 0xbcb6aa, carW, (e.imp || 0) > 0.55);
        if (e.fire > 0.4) {
          addMark({ kind: 'scorch', s: e.s, d: e.d, r: R.L * 0.9 });
          for (let i = 0; i < 8; i++) {
            emit(q.x + (Math.random() - 0.5) * u * 0.4, q.y + (Math.random() - 0.5) * u * 0.4, e.s,
              (Math.random() - 0.5) * u * 1.8, (Math.random() - 0.5) * u * 1.8,
              carW * (0.4 + Math.random() * 0.35), i < 3 ? 0xfff3a1 : 0xff6a1a, 0.42, 'fire');
          }
        }
        addImpactShake(q.x, q.y, Math.min(1.3, 0.3 + impW * 1.1), !!e.c.me);
      } else if (e.type === 'landing') {
        const q = pose(G, e.s, e.d);
        const imp = Math.min(2.5, (e.imp || 1) * 0.35);
        const nSparks = e.bottom ? 8 : 5;
        for (let i = 0; i < nSparks; i++) {
          const a = Math.random() * 6.28, sp = u * (1.6 + Math.random() * 2.8) * imp;
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.06, e.bottom ? 0xffe066 : 0xffd24d, 0.20, 'spark');
        }
        emitImpactCloud(q.x, q.y, e.s, imp, 0xc8c0b0, carW, !!e.bottom);
      } else if (e.type === 'aeroLoss') {
        const q = Number.isFinite(e.px) && Number.isFinite(e.py) ? { x: e.px, y: e.py } : pose(G, e.s, e.d);
        for (let i = 0; i < 6; i++) {
          const a = Math.random() * 6.28, sp = u * (1.6 + Math.random() * 3.4);
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, 'carbon', '#1a1d22', carW);
        }
      } else if (e.type === 'interlock') {
        const q = Number.isFinite(e.px) && Number.isFinite(e.py) ? { x: e.px, y: e.py } : pose(G, e.s, e.d);
        emitContactSparks(q.x, q.y, e.s, e.nx, e.ny, e.rvx, e.rvy, 6, u * 1.8, u * 3.2, carW * 0.06, 0xffd24d, 0.22);
        for (let i = 0; i < 5; i++) {
          const a = Math.random() * 6.28, sp = u * (1.5 + Math.random() * 3.2);
          const dk = i % 2 === 0 ? 'rubber' : 'carbon';
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, dk === 'rubber' ? '#141414' : '#1a1d22', carW);
        }
      } else if (e.type === 'wheelRub') {
        const q = Number.isFinite(e.px) && Number.isFinite(e.py) ? { x: e.px, y: e.py } : pose(G, e.s, e.d);
        emitContactSparks(q.x, q.y, e.s, e.nx, e.ny, e.rvx, e.rvy, 3, u * 1.2, u * 2.2, carW * 0.055, 0xffe066, 0.15);
        for (let i = 0; i < 2; i++) {
          emit(q.x, q.y, e.s, (Math.random() - 0.5) * u * 1.0, (Math.random() - 0.5) * u * 1.0, carW * 0.14, 0x26282c, 0.36, 'wreck');
        }
      } else if (e.type === 'spill' || e.type === 'spillKick') {
        const col = e.kind === 'gravel' ? 0xc8b28e : e.kind === 'grass_clippings' ? 0x6b5a42 : e.kind === 'dark_mud' ? 0x3b2c1d : 0x7d6245;
        const hexCol = e.kind === 'gravel' ? '#b8a484' : e.kind === 'grass_clippings' ? '#4f7628' : e.kind === 'dark_mud' ? '#2f2216' : '#6b533b';
        const wx = Number.isFinite(e.wx) ? e.wx : pose(G, e.s, e.d).x;
        const wy = Number.isFinite(e.wy) ? e.wy : pose(G, e.s, e.d).y;
        const nPuff = e.type === 'spill' ? 3 : 2;
        for (let i = 0; i < nPuff; i++) {
          emit(wx, wy, e.s, (Math.random() - 0.5) * carW * 0.45, (Math.random() - 0.5) * carW * 0.45, carW * 0.10, col, 7.2, 'dust', 0, { heat: 0.10, mass: 0.78, lifeSec: 6.8 + i * 0.8 });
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
        emitImpactCloud(q.x, q.y, e.s, imp, 0xb8afa0, carW, imp > 0.8);
        const nSp = Math.round(12 + imp * 6);
        if (imp > 0.7) triggerImpactFlash(q.x, q.y, e.s, imp * 0.6, 0xffb84d);
        addImpactShake(q.x, q.y, Math.min(1.2, imp * 0.5), !!e.c?.me);
        for (let i = 0; i < nSp; i++) {
          const a = Math.random() * 6.28, sp = u * (3.0 + Math.random() * 5.5) * Math.min(1.5, imp);
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * 0.08, 0xffe066, 0.30, 'spark');
        }
        for (let i = 0; i < 5; i++) {
          const a = Math.random() * 6.28, sp = u * (1.8 + Math.random() * 3.6);
          const dk = i % 2 === 0 ? 'carbon' : 'body';
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, dk === 'carbon' ? '#1a1d22' : (e.c?.c1 || '#d03030'), carW);
        }
      } else if (e.type === 'debrisShatter') {
        const q = Number.isFinite(e.px) && Number.isFinite(e.py) ? { x: e.px, y: e.py } : pose(G, e.s, e.d);
        emitContactSparks(q.x, q.y, e.s, 0, 0, 0, 0, 5, u * 1.4, u * 2.8, carW * 0.055, 0xffd24d, 0.18);
        const nShards = Math.min(8, e.count || 4);
        for (let i = 0; i < nShards; i++) {
          const a = Math.random() * 6.28, sp = u * (1.8 + Math.random() * 3.4);
          const dk = i % 3 === 0 ? 'body' : 'carbon';
          spawnDebris(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, dk, dk === 'body' ? (e.c1 || '#1a1d22') : '#1a1d22', carW * 0.75);
        }
      } else if (e.type === 'debrisHit') {
        const q = Number.isFinite(e.px) && Number.isFinite(e.py) ? { x: e.px, y: e.py } : pose(G, e.s, e.d);
        emitContactSparks(q.x, q.y, e.s, e.nx, e.ny, e.c?.vx, e.c?.vy, e.heavy ? 4 : 2, u * 1.2, u * 2.4, carW * 0.05, 0xffe066, 0.15);
      } else if (e.type === 'partBreak') {
        const q = Number.isFinite(e.px) && Number.isFinite(e.py) ? { x: e.px, y: e.py } : (e.c ? carWorldPose(e.c) : pose(G, e.s, e.d));
        const kind = e.part || e.kind || 'carbon';
        const microN = kind === 'rubber' ? 0 : Math.min(25, Math.max(15, e.shatterCount || 18));
        emitContactSparks(q.x, q.y, e.s, e.nx, e.ny, e.c?.vx, e.c?.vy, 4, u * 1.5, u * 2.6, carW * 0.055, 0xffd24d, 0.18);
        // Micro-shards: carry the car's velocity plus an outward/upward burst, tumbling fast
        for (let i = 0; i < microN; i++) {
          const a = Math.random() * 6.28, sp = u * (1.0 + Math.random() * 3.2);
          const dk = i % 3 === 0 ? 'body' : 'carbon';
          const col = dk === 'body' ? (e.c?.c1 || '#1a1d22') : '#1a1d22';
          spawnDebris(q.x, q.y, e.s, (e.c?.vx || 0) * 0.8 + Math.cos(a) * sp, (e.c?.vy || 0) * 0.8 + Math.sin(a) * sp, dk, col, carW * (0.28 + Math.random() * 0.24), { vy: 2.5 + Math.random() * 4.5, spin: 40 });
        }
        if (e.imp > 0.3) triggerImpactFlash(q.x, q.y, e.s, Math.min(1, e.imp), 0xffb84d);
        addImpactShake(q.x, q.y, Math.min(1.1, 0.25 + (e.imp || 0.3) * 0.8), !!e.c?.me);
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

  function updateSpillsAndFx(R, dt) {
    const G = view.getG(), scale = view.getScale(), carMeshes = view.getCarMeshes();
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
          const { canvas, ctx, tex } = createSpillCanvas(sp.kind, sp.ang, sp.seed);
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
          stampSpillTexture(rec.ctx, sp.kind, sp.ang, (sp.seed || 0) + sp.depositVer * 17, 0.55);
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

      // Sync persistent physics-simulated track debris (R.debris) using real detached part geometry when available
      const tDebris = R.debris || [];
      const activeDebrisIds = new Set();
      const carLWorld = (R.L || 4.8) * scale;
      for (let i = 0; i < tDebris.length; i++) {
        const deb = tDebris[i];
        activeDebrisIds.add(deb.id);
        let obj = trackDebrisMeshes.get(deb.id);
        if (!obj) {
          obj = buildDebrisPartMesh(deb.carKind || R.carKind, deb.slot, deb.variantId || 'default', carLWorld, deb.c1, deb.c2, deb.debrisKind || 'carbon', !!deb.shattered);
          obj.rotation.order = 'YXZ';
          fxGroup.add(obj);
          trackDebrisMeshes.set(deb.id, obj);
        }
        const w = toWorld(deb.x, deb.y, deb.s, deb.d);
        obj.position.set(w.x, w.y + 0.02 + Math.max(0, deb.z || 0) * scale, w.z);
        obj.rotation.set(deb.rx || 0, -(deb.theta || 0), deb.rz || 0);
      }
      for (const [id, obj] of trackDebrisMeshes.entries()) {
        if (!activeDebrisIds.has(id)) {
          fxGroup.remove(obj);
          disposeDebrisMesh(obj);
          trackDebrisMeshes.delete(id);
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

      // Update 3D FX particles, debris, and shockwave rings (instanced pools)
      const halfDebLenBase = R.L * 0.58 * scale;
      const halfDebWid = carW * 0.72 * scale;
      const debCounts = {};
      for (const dk in debrisPools) debCounts[dk] = 0;

      for (let i = debris.length - 1; i >= 0; i--) {
        const d = debris[i];
        if (d.moving || (d.settleFadeSec === 0 && d.t < 0.85)) {
          if (d.drag > 0) {
            const dd = Math.exp(-d.drag * dt);
            d.vx *= dd;
            d.vz *= dd;
            if (d.vertDrag > 0) d.vy *= Math.exp(-d.drag * d.vertDrag * dt);
          }
          d.vy -= d.grav * dt;
          d.x += d.vx * dt;
          d.y = Math.max(d.groundY, d.y + d.vy * dt);
          d.z += d.vz * dt;
          if (d.y <= d.groundY) {
            d.vy *= -d.restitution; d.vx *= 0.68; d.vz *= 0.68;
            if (d.spinDamp < 1) {
              d.rx *= d.spinDamp; d.ry *= d.spinDamp; d.rz *= d.spinDamp;
            }
            if (Math.hypot(d.vx, d.vz) < 0.08 * scale && Math.abs(d.vy) < d.settleVy) {
              d.moving = false; d.vx = d.vy = d.vz = 0;
              if (d.spinDamp < 1) { d.rx = d.ry = d.rz = 0; }
            }
          }
          d.rotX += d.rx * dt;
          d.rotY += d.ry * dt;
          d.rotZ += d.rz * dt;
        } else if (d.settleFadeSec > 0) {
          d.settledT += dt;
        }
        const autoFade = (d.settleFadeSec > 0 && d.settledT >= d.settleFadeSec) || (d.maxLifeSec > 0 && d.t >= d.maxLifeSec);
        if (d.sweeps >= 4 || autoFade) {
          d.fade -= dt * 1.4;
          if (d.fade <= 0) {
            debris.splice(i, 1);
            continue;
          }
        } else if (!d.moving && d.t >= 0.35 && sweepCars.length) {
          const px = d.x, pz = d.z;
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
        const pool = debrisPools[d.kind];
        const idx = debCounts[d.kind]++;
        _dummy.position.set(d.x, d.y, d.z);
        _dummy.rotation.set(d.rotX, d.rotY, d.rotZ);
        _dummy.scale.set(d.sx, d.sy, d.sz);
        _dummy.updateMatrix();
        pool.inst.setMatrixAt(idx, _dummy.matrix);
        _col.r = d.r; _col.g = d.g; _col.b = d.b;
        pool.inst.setColorAt(idx, _col);
        pool.alphas[idx] = d.fade;
      }
      for (const dk in debrisPools) {
        const pool = debrisPools[dk];
        const cnt = debCounts[dk];
        pool.inst.count = cnt;
        if (cnt > 0) {
          pool.inst.instanceMatrix.needsUpdate = true;
          if (pool.inst.instanceColor) pool.inst.instanceColor.needsUpdate = true;
          pool.alphaAttr.needsUpdate = true;
        }
      }

      let ringCount = 0;
      for (let i = rings.length - 1; i >= 0; i--) {
        const r = rings[i]; r.t += dt;
        if (r.t >= r.life) { rings.splice(i, 1); continue; }
        const p = r.t / r.life;
        const sc = Math.max(0.05, r.maxR * p);
        _dummy.position.set(r.x, r.y, r.z);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.setScalar(sc);
        _dummy.updateMatrix();
        ringPool.inst.setMatrixAt(ringCount, _dummy.matrix);
        _col.r = r.r; _col.g = r.g; _col.b = r.b;
        ringPool.inst.setColorAt(ringCount, _col);
        ringPool.alphas[ringCount] = (1 - p) * 0.82;
        ringCount++;
      }
      ringPool.inst.count = ringCount;
      if (ringCount > 0) {
        ringPool.inst.instanceMatrix.needsUpdate = true;
        if (ringPool.inst.instanceColor) ringPool.inst.instanceColor.needsUpdate = true;
        ringPool.alphaAttr.needsUpdate = true;
      }

      volTime += dt;
      volUniforms.uTime.value = volTime;
      const sd = view.getSunDir && view.getSunDir();
      if (sd) volSunDir.copy(sd);
      const carLW = (R.L || 4.8) * scale;
      volUniforms.uFireRange.value = Math.max(0.5, carLW * 3.2);
      let nFire = 0;
      for (const c of R.cars) {
        if (!(c.fire > 0.2) || nFire >= 4) continue;
        const wq = carWorldPose(c);
        const fw = toWorld(wq.x, wq.y, c.s, c.d);
        volFirePos[nFire].set(fw.x, fw.y + carLW * 0.2, fw.z, Math.min(1, c.fire * 2.2));
        if (nFire < 2) {
          const fl = fireLights[nFire];
          const flick = 0.75 + 0.25 * Math.sin(volTime * 23 + nFire * 1.7) + 0.15 * Math.sin(volTime * 57 + c.id);
          fl.position.set(fw.x, fw.y + carLW * 0.35, fw.z);
          fl.intensity = 1.8 * carLW * carLW * Math.max(0.3, Math.min(1.4, c.fire * 3)) * flick;
          fl.distance = carLW * 7;
        }
        nFire++;
      }
      for (let i = nFire; i < 4; i++) volFirePos[i].w = 0;
      for (let i = nFire; i < 2; i++) fireLights[i].intensity = 0;
      flushRibbon();
      flushGrassRuts();

      // Populate zero-GC car wake descriptors (active cars, safety car, and moving recovery trucks)
      const carW_W = carW * scale;
      const halfL_W = carLW * 0.5;
      const halfW_W = carW_W * 0.5;
      const baseWakeStr = 0.55 + Math.min(1.65, ((R.veh?.ClA || 0.6) * 0.35) + carW * 0.28);
      const boundR = carLW * 3.6;
      const boundR2 = boundR * boundR;
      let wakeCount = 0;
      const pushWake = (cx, cy, sPos, dPos, ang, vMps, wStr, hL, hW) => {
        if (wakeCount >= MAX_WAKE_CARS || vMps <= 3) return;
        const cw = toWorld(cx, cy, sPos, dPos);
        const wc = wakeCars[wakeCount++];
        const ca = Math.cos(ang), sa = Math.sin(ang);
        wc.x = cw.x; wc.y = cw.y; wc.z = cw.z;
        wc.fx = ca; wc.fz = sa;
        wc.rx = -sa; wc.rz = ca;
        wc.halfL = hL; wc.halfW = hW;
        wc.speedW = vMps * scale;
        wc.speedFrac = Math.min(1.5, vMps / 40);
        wc.wakeStr = wStr;
        wc.boundR2 = boundR2;
      };
      for (let ci = 0; ci < R.cars.length; ci++) {
        const c = R.cars[ci];
        if (!c || c.v <= 3 || (c.z || 0) >= 1.5) continue;
        const wq = carWorldPose(c);
        const ang = Number.isFinite(c.theta) ? wq.a : wq.a + (c.yaw || 0);
        pushWake(wq.x, wq.y, c.s, c.d, ang, c.v, baseWakeStr, halfL_W, halfW_W);
      }
      if (R.scCar && R.scCar.v > 3) {
        pushWake(R.scCar.x, R.scCar.y, R.scCar.s, R.scCar.d, R.scCar.theta, R.scCar.v, 1.45, halfL_W * 1.05, halfW_W * 1.05);
      }
      if (R.trucks && R.trucks.length) {
        for (let ti = 0; ti < R.trucks.length; ti++) {
          const tr = R.trucks[ti];
          if (tr && tr.v > 3) pushWake(tr.x, tr.y, tr.s, tr.d, tr.theta || 0, tr.v, 1.65, halfL_W * 1.15, halfW_W * 1.15);
        }
      }

      // Ambient wind with low-frequency gusting + analytical curl-noise turbulence
      const gust = 1.0 + 0.36 * Math.sin(volTime * 0.41) + 0.20 * Math.sin(volTime * 0.97 + 1.8);
      const windMps = windBaseMps * gust;
      const windSpdW = windMps * scale;
      const windWx = Math.cos(windDir) * windSpdW;
      const windWz = Math.sin(windDir) * windSpdW;
      const curlK = 0.28 / Math.max(0.05, scale);
      const curlAmp = (1.15 + 0.30 * windMps) * scale;

      let smokeCount = 0;
      for (let i = volActive - 1; i >= 0; i--) {
        const ageSec = vpAge[i] + dt;
        const lifeSec = vpLife[i];
        const ageNorm = ageSec / lifeSec;
        if (ageNorm >= 1 || vpDilute[i] >= 0.995) {
          // O(1) swap-remove into fixed SoA pool
          volActive--;
          if (i < volActive) {
            const last = volActive;
            vpX[i] = vpX[last]; vpY[i] = vpY[last]; vpZ[i] = vpZ[last]; vpGroundY[i] = vpGroundY[last];
            vpVx[i] = vpVx[last]; vpVy[i] = vpVy[last]; vpVz[i] = vpVz[last];
            vpR0[i] = vpR0[last]; vpR[i] = vpR[last]; vpRCap[i] = vpRCap[last]; vpMass[i] = vpMass[last]; vpHeat[i] = vpHeat[last];
            vpAge[i] = vpAge[last]; vpLife[i] = vpLife[last]; vpDilute[i] = vpDilute[last]; vpSeed[i] = vpSeed[last];
            vpCR[i] = vpCR[last]; vpCG[i] = vpCG[last]; vpCB[i] = vpCB[last]; vpGlow[i] = vpGlow[last];
            vpKind[i] = vpKind[last];
          }
          continue;
        }
        vpAge[i] = ageSec;
        const k = vpKind[i];
        let px = vpX[i], py = vpY[i], pz = vpZ[i];
        let vx = vpVx[i], vy = vpVy[i], vz = vpVz[i];
        const r0 = vpR0[i];
        let r = vpR[i];

        // Analytical 2D divergence-free curl-noise turbulence + outward radial diffusion (blooms trails into broad clouds)
        const ageTur = 0.55 + 0.95 * ageNorm;
        const cx1 = px * curlK + volTime * 0.45, cz1 = pz * curlK - volTime * 0.32;
        const cx2 = px * curlK * 2.1 - volTime * 0.72, cz2 = pz * curlK * 1.9 + volTime * 0.51;
        const spreadAng = vpSeed[i] * 2.13;
        const spreadSpd = k === 2 ? 0 : (0.45 + 0.85 * ageNorm) * scale;
        const turbX = (-Math.sin(cx1) * Math.sin(cz1) - 0.5 * 1.9 * Math.sin(cx2) * Math.sin(cz2)) * curlAmp * ageTur + Math.cos(spreadAng) * spreadSpd;
        const turbZ = (-Math.cos(cx1) * Math.cos(cz1) - 0.5 * 2.1 * Math.cos(cx2) * Math.cos(cz2)) * curlAmp * ageTur + Math.sin(spreadAng) * spreadSpd;
        const turbY = k === 2 ? 0 : Math.sin(cx1 * 1.3 + cz2) * curlAmp * 0.30 * ageTur;
        const airX = windWx + turbX;
        const airZ = windWz + turbZ;

        // Exponential aerodynamic drag pulling puff velocity toward ambient air (high at spawn, decays with age)
        const dragK = k === 2 ? 3.5 : k === 3 ? (2.8 + 5.5 * Math.exp(-3.0 * ageSec)) : (2.2 + 5.0 * Math.exp(-3.0 * ageSec));
        const dragBlend = 1 - Math.exp(-dragK * dt);
        vx += (airX - vx) * dragBlend;
        vz += (airZ - vz) * dragBlend;

        // Thermal buoyancy + gentle vertical billow: clouds rise and roll as they widen (zero-heat soil mist stays low)
        const dustLift = (k === 3 && vpHeat[i] > 0.01) ? 0.22 * scale * Math.exp(-ageNorm * 1.1) : 0;
        const targetVy = vpHeat[i] * 2.05 * scale * Math.exp(-ageNorm * 0.95) + dustLift + turbY;
        vy += (targetVy - vy) * (1 - Math.exp(-2.6 * dt));

        // Car aerodynamic wake interaction: bow wave, slipstream suction, and counter-rotating trailing vortices
        let wakeShear = 0;
        if (k !== 2 && wakeCount > 0) {
          for (let wi = 0; wi < wakeCount; wi++) {
            const wc = wakeCars[wi];
            const dx = px - wc.x, dz = pz - wc.z;
            if (dx * dx + dz * dz > wc.boundR2) continue;
            const relY = py - wc.y;
            if (relY > carLW * 0.95) continue;
            const along = dx * wc.fx + dz * wc.fz;
            const across = dx * wc.rx + dz * wc.rz;
            const absAcross = Math.abs(across);
            const hL = wc.halfL, hW = wc.halfW;
            const wGain = wc.wakeStr * wc.speedFrac;

            // 1. Bow Wave (front): push smoke outward laterally and slightly upward away from the nose
            if (along > hL * 0.2 && along < hL * 2.1 && absAcross < hW * 2.4) {
              const fAlong = 1 - Math.abs(along - hL * 1.05) / (hL * 1.05);
              const fLat = 1 - absAcross / (hW * 2.4);
              const bow = Math.max(0, fAlong) * fLat * wGain * wc.speedW * 0.55;
              const side = across >= 0 ? 1 : -1;
              vx += wc.rx * side * bow * dt * 5.0;
              vz += wc.rz * side * bow * dt * 5.0;
              vy += bow * 0.22 * dt * 4.0;
              wakeShear += bow * 0.4;
            }
            // 2. Slipstream Suction (rear): pull smoke inward toward centerline and forward along car velocity
            if (along < -hL * 0.4 && along > -hL * 5.2 && absAcross < hW * 2.2) {
              const fAlong = 1 - Math.abs(along + hL * 2.2) / (hL * 3.0);
              const fLat = 1 - absAcross / (hW * 2.2);
              const slip = Math.max(0, fAlong) * fLat * wGain;
              const wakeAgeFade = Math.min(1, Math.max(0, (ageSec - 0.25) / 0.35));
              const pullFwd = slip * wc.speedW * 0.20 * wakeAgeFade;
              const pullIn = -Math.sign(across || 1) * Math.min(1, absAcross / Math.max(1e-4, hW)) * slip * wc.speedW * 0.32;
              vx += (wc.fx * pullFwd + wc.rx * pullIn) * dt * 4.2;
              vz += (wc.fz * pullFwd + wc.rz * pullIn) * dt * 4.2;
              wakeShear += slip * wc.speedW * 0.35;
            }
            // 3. Trailing Vortices (rear edges): opposing swirl on left/right edges (downwash inboard, upwash outboard)
            if (along < -hL * 0.6 && along > -hL * 5.8 && absAcross > hW * 0.35 && absAcross < hW * 2.8) {
              const side = across >= 0 ? 1 : -1;
              const coreAcross = side * hW * 1.15;
              const coreY = wc.y + carLW * 0.18;
              const dLat = across - coreAcross;
              const dUp = py - coreY;
              const distV = Math.hypot(dLat, dUp) + hW * 0.35;
              const fAlong = Math.max(0, 1 - Math.abs(along + hL * 2.8) / (hL * 3.0));
              const vort = fAlong * wGain * wc.speedW * 0.38 / (1 + distV / (hW * 0.9));
              // Tangent around vortex core: right core (+1) gives upwash outboard (+dLat -> +vy) and curl inward above (+dUp -> -vLat)
              const tLat = -side * (dUp / distV) * vort;
              const tUp = side * (dLat / distV) * vort;
              vx += wc.rx * tLat * dt * 4.5;
              vz += wc.rz * tLat * dt * 4.5;
              vy += tUp * dt * 4.5;
              wakeShear += vort * 0.5;
            }
          }
        }

        px += vx * dt;
        py += vy * dt;
        pz += vz * dt;

        // Aggressive air-entrainment billowing (tight core -> 12x-16x broad cloud) & slow wind dilution
        const relSpd = Math.hypot(vx - airX, vz - airZ) / Math.max(1e-4, scale);
        if (k === 2) {
          r = r0 * (ageNorm < 0.38 ? 0.75 + ageNorm * 0.9 : 1.1 - (ageNorm - 0.38) * 0.75);
        } else {
          const entrain = (1.35 + 0.34 * Math.min(20, relSpd) + 0.20 * windMps + wakeShear / Math.max(1e-4, scale) * 0.14);
          const rCap = vpRCap[i];
          r = Math.min(rCap, r + (entrain * r0 * dt) / (1 + 0.22 * Math.max(0, r / r0 - 1)));
          vpDilute[i] = Math.min(1, vpDilute[i] + (0.022 + 0.006 * windMps) * (0.25 + 0.75 * ageNorm) * dt);
        }
        const minY = vpGroundY[i] + r * 0.30;
        if (py < minY) { py = minY; if (vy < 0) vy *= -0.15; }

        vpX[i] = px; vpY[i] = py; vpZ[i] = pz;
        vpVx[i] = vx; vpVy[i] = vy; vpVz[i] = vz;
        vpR[i] = r;

        // Long soft plateau: hold airy translucent haze across middle 60% of life, taper gradually over final 35%
        const plateau = ageNorm <= 0.65 ? 1.0 : Math.pow(Math.max(0, (1 - ageNorm) / 0.35), 1.35);
        const massDens = k === 2
          ? Math.max(0, 1 - ageNorm * 0.85)
          : Math.min(1.25, vpMass[i] * Math.pow(r0 / Math.max(r0, r), 0.58) * (1 - vpDilute[i]) * plateau);

        const o = smokeCount * 4;
        const vO = smokeCount * 3;
        volA[o] = px; volA[o + 1] = py; volA[o + 2] = pz; volA[o + 3] = r;
        volB[o] = ageNorm; volB[o + 1] = vpSeed[i]; volB[o + 2] = k; volB[o + 3] = vpGroundY[i];
        volC[o] = vpCR[i]; volC[o + 1] = vpCG[i]; volC[o + 2] = vpCB[i]; volC[o + 3] = vpGlow[i];
        volD[smokeCount] = massDens;
        volV[vO] = vx; volV[vO + 1] = vy; volV[vO + 2] = vz;
        smokeCount++;
      }
      volMesh.count = smokeCount;
      if (smokeCount > 0) for (const k in volAttrs) volAttrs[k].needsUpdate = true;

      let sparkCount = 0;
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i]; p.t += dt;
        if (p.t >= p.life) { sparks.splice(i, 1); continue; }
        p.vy -= 10 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (p.y < p.groundY) {
          p.y = p.groundY;
          p.vy *= -0.35;
        }
        const fade = 1 - p.t / p.life;
        _dummy.position.set(p.x, p.y, p.z);
        _dummy.rotation.set(p.rx, p.ry, p.rz);
        _dummy.scale.setScalar(p.s);
        _dummy.updateMatrix();
        sparkPool.inst.setMatrixAt(sparkCount, _dummy.matrix);
        _col.r = p.r; _col.g = p.g; _col.b = p.b;
        sparkPool.inst.setColorAt(sparkCount, _col);
        sparkPool.alphas[sparkCount] = fade * 0.98;
        if (sparkGlowPool) {
          _mat4.makeScale(p.s, p.s, p.s);
          _mat4.elements[12] = p.x; _mat4.elements[13] = p.y; _mat4.elements[14] = p.z;
          sparkGlowPool.inst.setMatrixAt(sparkCount, _mat4);
          _col.r = p.gr; _col.g = p.gg; _col.b = p.gb;
          sparkGlowPool.inst.setColorAt(sparkCount, _col);
          sparkGlowPool.alphas[sparkCount] = fade * 0.78;
        }
        sparkCount++;
      }
      sparkPool.inst.count = sparkCount;
      if (sparkGlowPool) sparkGlowPool.inst.count = sparkCount;
      if (sparkCount > 0) {
        sparkPool.inst.instanceMatrix.needsUpdate = true;
        if (sparkPool.inst.instanceColor) sparkPool.inst.instanceColor.needsUpdate = true;
        sparkPool.alphaAttr.needsUpdate = true;
        if (sparkGlowPool) {
          sparkGlowPool.inst.instanceMatrix.needsUpdate = true;
          if (sparkGlowPool.inst.instanceColor) sparkGlowPool.inst.instanceColor.needsUpdate = true;
          sparkGlowPool.alphaAttr.needsUpdate = true;
        }
      }
  }

  function tickShakeFlash(dt, calm) {
    if (calm) { shake = 0; flashT = 0; }
    if (shake > 0) shake = shake > 0.02 ? shake * Math.exp(-11 * dt) : 0;
    if (flashT > 0) flashT = Math.max(0, flashT - dt);
    for (const rec of impactLights) {
      if (rec.t < rec.dur) {
        rec.t += dt;
        const k = Math.max(0, 1 - rec.t / rec.dur);
        rec.light.intensity = rec.peak * k * k;
      } else rec.light.intensity = 0;
    }
  }

  return {
    emit,
    emitTrail,
    emitImpactCloud,
    addMark,
    addWheelRibbon,
    addGrassRut,
    getGrassRutStats: () => ({
      count: rutCount,
      maxSegs: MAX_RUT_SEGS,
      lastWidthM: lastRutWidthM,
      lastDepthM: lastRutDepthM,
      positions: rtPos,
      normals: rtNorm,
      roughness: rtRough,
    }),
    spawnDebris,
    spawnGrassRoost,
    getDebrisStats: () => debris,
    onEvents,
    update: updateSpillsAndFx,
    reset: resetFx,
    tickShakeFlash,
    getShake: () => shake,
    computeImpactShake,
    addImpactShake,
    triggerImpactFlash,
    getFlash: () => flashT,
    getWind: () => ({ dir: windDir, speedMps: windBaseMps }),
    setWind: (dirRad, speedMps) => { if (Number.isFinite(dirRad)) windDir = dirRad; if (Number.isFinite(speedMps)) windBaseMps = Math.max(0, speedMps); },
    getVolStats: () => ({
      count: volActive,
      maxVol: MAX_VOL,
      x: vpX, y: vpY, z: vpZ, vx: vpVx, vy: vpVy, vz: vpVz,
      r0: vpR0, r: vpR, dens: volD, dilute: vpDilute, life: vpLife, kind: vpKind,
    }),
  };
}
