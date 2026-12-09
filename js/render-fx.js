// 3D race FX system: skidmarks, tire smoke, sparks with glow sprites, debris, shockwave rings, and track spills.
import * as THREE from 'three';
import { pose } from './geometry.js';
import { computeImpactShake } from './track3d-math.js';
import { getDebrisGeometry, buildDebrisPartMesh } from './cars3d.js';

export function createFxSystem(scene, view) {
  const { toWorld, carWorldPose } = view;
  const MAX_SKIDS = 900, MAX_SCORCH = 64, MAX_PARTS = 420, MAX_DEBRIS = 260, MAX_RINGS = 16;
  let parts = [], sparks = [], debris = [], rings = [], spillMeshes = new Map(), trackDebrisMeshes = new Map(), shake = 0, flashT = 0;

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
  const skidMat = new THREE.MeshBasicMaterial({
    color: 0x0d0e11, transparent: true, opacity: 0.48, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
  });
  const scorchMat = new THREE.MeshBasicMaterial({
    color: 0x0a0a0c, transparent: true, opacity: 0.62, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
  });

  const skidPool = makeInstPool(skidGeo, skidMat, MAX_SKIDS, { renderOrder: 16 });
  const scorchPool = makeInstPool(scorchGeo, scorchMat, MAX_SCORCH, { renderOrder: 16 });
  let skidHead = 0, skidCount = 0, scorchHead = 0, scorchCount = 0;

  const smokeMat = patchInstAlphaMat(new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 1.0, blending: THREE.NormalBlending, depthWrite: false,
  }), 'redline-fx-smoke-v1');
  const sparkMat = patchInstAlphaMat(new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 1.0, blending: THREE.AdditiveBlending, depthWrite: false,
  }), 'redline-fx-spark-v1');
  const sparkGlowMat = sparkGlowTex ? patchInstAlphaMat(new THREE.MeshBasicMaterial({
    map: sparkGlowTex, color: 0xffffff, transparent: true, opacity: 1.0, blending: THREE.AdditiveBlending, depthWrite: false,
  }), 'redline-fx-glow-v1', true) : null;
  const ringMat = patchInstAlphaMat(new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 1.0, side: THREE.DoubleSide, depthWrite: false,
  }), 'redline-fx-ring-v1');

  const smokePool = makeInstPool(smokeGeo, smokeMat, MAX_PARTS, { hasAlpha: true, hasColor: true });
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
    const mat = dk === 'rubber' ? debrisMatRubber : (dk === 'carbon' || dk === 'wishbone') ? debrisMatCarbon : debrisMatBody;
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
    skidHead = 0; skidCount = 0; skidPool.inst.count = 0;
    scorchHead = 0; scorchCount = 0; scorchPool.inst.count = 0;
    smokePool.inst.count = 0;
    sparkPool.inst.count = 0;
    if (sparkGlowPool) sparkGlowPool.inst.count = 0;
    ringPool.inst.count = 0;
    for (const dk in debrisPools) debrisPools[dk].inst.count = 0;
    for (const rec of spillMeshes.values()) { fxGroup.remove(rec.mesh); rec.mesh.material.dispose(); rec.tex.dispose(); }
    for (const obj of trackDebrisMeshes.values()) { fxGroup.remove(obj); disposeDebrisMesh(obj); }
    spillMeshes.clear();
    trackDebrisMeshes.clear();
    debris = []; parts = []; sparks = []; rings = [];
  }

  function resetFx() {
    clearFxGroup();
    shake = 0; flashT = 0;
  }

  function emit(wx, wy, s, vx, vy, rMeters, col, life, kind = 'smoke') {
    const scale = view.getScale();
    const isSpark = kind === 'spark';
    const isFire = kind === 'fire';
    const w = toWorld(wx, wy, s, 0);
    const sz = Math.max(0.025, rMeters * scale * (isSpark ? 0.6 : 1.9));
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
    if (parts.length >= MAX_PARTS) parts.shift();
    _col.set(col);
    parts.push({
      x: w.x, y: w.y + sz * 0.5, z: w.z, groundY: w.y + 0.05,
      vx: vx * scale, vy: isFire ? 2.8 : 1.15, vz: vy * scale,
      s: sz, t: 0, life, kind,
      r: _col.r, g: _col.g, b: _col.b,
    });
  }

  function addMark(m) {
    const G = view.getG(), scale = view.getScale();
    const hasXY = Number.isFinite(m.wx) && Number.isFinite(m.wy);
    const q = hasXY ? { x: m.wx, y: m.wy, a: m.a } : pose(G, m.s, m.d);
    const w = toWorld(q.x, q.y, m.s || 0, m.d || 0);
    if (m.kind === 'skid') {
      const ang = m.a ?? q.a;
      const sx = Math.max(0.14, m.len * scale * 1.9);
      const sz = Math.max(0.07, m.w * scale * 1.4);
      // Trail behind the contact patch so marks never protrude ahead of the tire
      _dummy.position.set(w.x - Math.cos(ang) * sx * 0.5, w.y + 0.003, w.z - Math.sin(ang) * sx * 0.5);
      _dummy.rotation.set(0, -ang, 0);
      _dummy.scale.set(sx, 1, sz);
      _dummy.updateMatrix();
      skidPool.inst.setMatrixAt(skidHead, _dummy.matrix);
      skidPool.inst.instanceMatrix.needsUpdate = true;
      skidHead = (skidHead + 1) % MAX_SKIDS;
      if (skidCount < MAX_SKIDS) skidCount++;
      skidPool.inst.count = skidCount;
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

  function spawnDebris(wx, wy, s, vx, vz, kind, col, carW, opts) {
    const scale = view.getScale();
    if (debris.length >= MAX_DEBRIS) debris.shift();
    const w = toWorld(wx, wy, s, 0);
    const sz = Math.max(0.025, carW * scale * (kind === 'rubber' ? 0.08 : kind === 'wheel' ? 0.16 : 0.14));
    const dk = debrisPools[kind] ? kind : 'carbon';
    _col.set(col);
    const spin = opts?.spin || 14;
    debris.push({
      kind: dk,
      x: w.x, y: w.y + 0.16, z: w.z, groundY: w.y + sz * 0.25,
      rotX: 0, rotY: 0, rotZ: 0, sz,
      vx: vx * scale, vy: opts?.vy ?? (1.8 + Math.random() * 2.8), vz: vz * scale,
      rx: (Math.random() - 0.5) * spin, ry: (Math.random() - 0.5) * spin, rz: (Math.random() - 0.5) * spin,
      t: 0, moving: true, sweeps: 0, fade: 1,
      r: _col.r, g: _col.g, b: _col.b,
    });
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
          const skidAng = Math.hypot(vWx, vWy) > 2 ? Math.atan2(vWy, vWx) : ang;
          addMark({ kind: 'skid', wx, wy, s: e.s, d: e.d, a: skidAng, w: Math.max(0.24, carW * 0.17), len: R.L * 0.45 });
          for (let k = 0; k < 2; k++) {
            emit(wx, wy, e.s, (Math.random() - 0.5) * u * 1.1, (Math.random() - 0.5) * u * 1.1, carW * (0.18 + Math.random() * 0.12), 0xf0f2f5, 0.72, 'smoke');
          }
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
        for (let i = 0; i < 6; i++) {
          const a = Math.random() * 6.28, sp = u * (0.8 + Math.random() * 1.8) * imp;
          emit(q.x, q.y, e.s, Math.cos(a) * sp, Math.sin(a) * sp, carW * (0.28 + Math.random() * 0.16), 0xd8d2c5, 0.65, 'smoke');
        }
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
          emit(q.x, q.y, e.s, (Math.random() - 0.5) * u * 1.0, (Math.random() - 0.5) * u * 1.0, carW * 0.14, 0x26282c, 0.36, 'smoke');
        }
      } else if (e.type === 'spill' || e.type === 'spillKick') {
        const col = e.kind === 'gravel' ? 0xc8b28e : e.kind === 'grass_clippings' ? 0x5d8232 : e.kind === 'dark_mud' ? 0x3b2c1d : 0x7d6245;
        const hexCol = e.kind === 'gravel' ? '#b8a484' : e.kind === 'grass_clippings' ? '#4f7628' : e.kind === 'dark_mud' ? '#2f2216' : '#6b533b';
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
        if (d.moving || d.t < 0.85) {
          d.vy -= 12 * dt;
          d.x += d.vx * dt;
          d.y = Math.max(d.groundY, d.y + d.vy * dt);
          d.z += d.vz * dt;
          if (d.y <= d.groundY) {
            d.vy *= -0.28; d.vx *= 0.68; d.vz *= 0.68;
            if (Math.hypot(d.vx, d.vz) < 0.08 * scale && Math.abs(d.vy) < 0.25) {
              d.moving = false; d.vx = d.vy = d.vz = 0;
            }
          }
          d.rotX += d.rx * dt;
          d.rotY += d.ry * dt;
          d.rotZ += d.rz * dt;
        }
        if (d.sweeps >= 4) {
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
        _dummy.scale.setScalar(d.sz);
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

      let smokeCount = 0;
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]; p.t += dt;
        if (p.t >= p.life) { parts.splice(i, 1); continue; }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        const fade = 1 - p.t / p.life;
        const sc = p.kind === 'smoke' ? p.s * (1 + p.t * 1.45) : p.s;
        _dummy.position.set(p.x, p.y, p.z);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.setScalar(sc);
        _dummy.updateMatrix();
        smokePool.inst.setMatrixAt(smokeCount, _dummy.matrix);
        _col.r = p.r; _col.g = p.g; _col.b = p.b;
        smokePool.inst.setColorAt(smokeCount, _col);
        smokePool.alphas[smokeCount] = fade * (p.kind === 'fire' ? 0.85 : 0.44);
        smokeCount++;
      }
      smokePool.inst.count = smokeCount;
      if (smokeCount > 0) {
        smokePool.inst.instanceMatrix.needsUpdate = true;
        if (smokePool.inst.instanceColor) smokePool.inst.instanceColor.needsUpdate = true;
        smokePool.alphaAttr.needsUpdate = true;
      }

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
    addMark,
    spawnDebris,
    onEvents,
    update: updateSpillsAndFx,
    reset: resetFx,
    tickShakeFlash,
    getShake: () => shake,
    computeImpactShake,
    addImpactShake,
    triggerImpactFlash,
    getFlash: () => flashT,
  };
}
