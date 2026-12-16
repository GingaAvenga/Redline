// 3D circuit diorama assembler: road surface, pit lane, kerbs/runoff, safety barriers, and track furniture.
import * as THREE from 'three';
import { LIV } from './data.js';
import { pose, surfaceDeformDMax } from './geometry.js';
import { tracksideSectors } from './trackside.js';
import { themeFor, buildEnvCache, inPoly } from './render-env.js';
import { buildTrackArt } from './render-art.js';
import { TRACK_Y, pitRoadCenterD, makeTrackProfile, makeTrackClearance, buildVisualTrackSamples, findFallbackGarage, findFallbackGrandstand, unfoldOffsetPolyline, smoothAcuteCorners } from './track3d-math.js';
import { setShadow, addBox, makeStdMat, mergeStaticMeshes } from './cars3d-geom.js';
import { createGrassTextures, createOsmGrassTexture, createAsphaltTextures, createRunoffTexture, createGravelTexture, createCheckerTexture, createBrakeBoardTexture } from './textures3d.js';
import { overlapsBuildings, mergeGeos, buildFlatRibbonGeo, buildSkirtRibbonGeo, computeVergeColumns, buildGrassVergeGeo, buildMiterRibbonGeo, buildMiterSkirtGeos, buildWallRibbonGeo, computeKerbTapers, buildKerbRibbonGeo, addMergedGround } from './geo3d.js';
import { isDeformableRoadSurface } from './tracks.js';
import { buildOsmScenery, buildTrees, buildChaseScenery, buildMonacoHarbor, buildTrackOccMask, createOccluderGhoster } from './scenery3d.js';
import { GRASS_SHELL_HEIGHT_M, createGrassSharedUniforms, setGrassMask, updateGrassSharedUniforms, enhanceBaseGrassMaterial, addGrassShellMeshes, createTransitionSkirtMaterial, enhanceAsphaltMaterial, enhanceRunoffMaterial, enhanceBarrierMaterial, enhanceKerbMaterial } from './shaders3d.js';

function makePolyTester(polys) {
  if (!polys || !polys.length) return () => false;
  const cell = 40;
  const grid = new Map();
  const large = [];
  for (let i = 0; i < polys.length; i++) {
    const p = polys[i], b = p.bbox;
    const ix0 = Math.floor(b.minX / cell), ix1 = Math.floor(b.maxX / cell);
    const iy0 = Math.floor(b.minY / cell), iy1 = Math.floor(b.maxY / cell);
    if ((ix1 - ix0 + 1) * (iy1 - iy0 + 1) > 64) {
      large.push(p);
      continue;
    }
    for (let iy = iy0; iy <= iy1; iy++) {
      const ky = (iy + 32768) & 0xffff;
      for (let ix = ix0; ix <= ix1; ix++) {
        const k = (((ix + 32768) & 0xffff) << 16) | ky;
        let arr = grid.get(k);
        if (!arr) { arr = []; grid.set(k, arr); }
        arr.push(p);
      }
    }
  }
  return (x, y) => {
    for (let i = 0; i < large.length; i++) {
      const p = large[i], b = p.bbox;
      if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && inPoly(x, y, p.outer, p.holes)) return true;
    }
    const arr = grid.get((((Math.floor(x / cell) + 32768) & 0xffff) << 16) | ((Math.floor(y / cell) + 32768) & 0xffff));
    if (!arr) return false;
    for (let i = 0; i < arr.length; i++) {
      const p = arr[i], b = p.bbox;
      if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && inPoly(x, y, p.outer, p.holes)) return true;
    }
    return false;
  };
}

const MED_IDS = new Set(['monza', 'monaco', 'southgarda']);
const COASTAL_IDS = new Set(['longbeach']);

function buildRoadSurface(ctx) {
  const { G, T, N, toWorld, scale, group, vTrack, hw, isStreet, profile, asphaltMap, asphaltBump, whitePaintMat } = ctx;
  const VN = vTrack.N;
  const trackCols = Array.from({ length: 15 }, (_, i) => i / 7 - 1);
  const nCols = trackCols.length;
  const aPos = new Float32Array(VN * nCols * 3);
  const aUv = new Float32Array(VN * nCols * 2);
  const aCol = new Float32Array(VN * nCols * 3);
  const aRub = new Float32Array(VN * nCols);
  const pools = new Float32Array(VN * nCols);
  ctx.flood = { value: 0 };
  ctx.lightRoad = (index, side) => {
    const radius = Math.ceil(32 * VN / G.L);
    for (let j = -radius; j <= radius; j++) {
      const row = (index + j + VN) % VN;
      for (let c = 0; c < nCols; c++) {
        const k = row * nCols + c;
        const pool = (1 - (j / radius) ** 2) ** 2 * (1 - 0.32 * (trackCols[c] - side * 0.35) ** 2);
        pools[k] = Math.max(pools[k], pool);
      }
    }
  };
  ctx.lightRoad(0, 0);
  const aIdx = new Uint32Array(VN * (nCols - 1) * 6);
  const leftEdge1 = [], leftEdge2 = [], rightEdge1 = [], rightEdge2 = [];
  const edgeW = Math.max(0.32, G.hw * 0.055);

  for (let i = 0; i < VN; i++) {
    const s = vTrack.s[i];
    const cx = vTrack.cx[i], cy = vTrack.cy[i], nx = vTrack.nx[i], ny = vTrack.ny[i];
    const lineD = vTrack.line[i] || 0;
    const brakeDark = (vTrack.cn[i] || 0) * 0.45;
    for (let c = 0; c < nCols; c++) {
      const dM = trackCols[c] * G.hw;
      const w = toWorld(cx + nx * dM, cy + ny * dM);
      const y = profile.surfaceYAt(s, dM);
      const vi = i * nCols + c;
      aPos[vi * 3] = w.x; aPos[vi * 3 + 1] = y; aPos[vi * 3 + 2] = w.z;
      aUv[vi * 2] = s / 10; aUv[vi * 2 + 1] = (trackCols[c] * 0.5 + 0.5) * (G.hw * 2 / 10);
      const distLine = Math.abs(dM - lineD) / Math.max(1, G.hw);
      const rubberAmt = Math.min(1, Math.exp(-(distLine * distLine) * 4.8) * (0.72 + brakeDark));
      aRub[vi] = rubberAmt;
      const edgeAO = (c === 0 || c === nCols - 1) ? 0.07 : 0;
      const lum = Math.max(0.74, 1.0 - rubberAmt * 0.10 - edgeAO);
      aCol[vi * 3] = lum; aCol[vi * 3 + 1] = lum; aCol[vi * 3 + 2] = lum * 1.02;
    }
    leftEdge1.push(toWorld(cx - nx * G.hw, cy - ny * G.hw));
    leftEdge2.push(toWorld(cx - nx * (G.hw - edgeW), cy - ny * (G.hw - edgeW)));
    rightEdge1.push(toWorld(cx + nx * (G.hw - edgeW), cy + ny * (G.hw - edgeW)));
    rightEdge2.push(toWorld(cx + nx * G.hw, cy + ny * G.hw));

    const j = (i + 1) % VN;
    for (let c = 0; c < nCols - 1; c++) {
      const a = i * nCols + c, b = a + 1, c2 = j * nCols + c, d = c2 + 1;
      const base = (i * (nCols - 1) + c) * 6;
      aIdx[base] = a; aIdx[base + 1] = b; aIdx[base + 2] = c2;
      aIdx[base + 3] = b; aIdx[base + 4] = d; aIdx[base + 5] = c2;
    }
  }
  const asphaltGeo = new THREE.BufferGeometry();
  asphaltGeo.setAttribute('position', new THREE.BufferAttribute(aPos, 3));
  asphaltGeo.setAttribute('uv', new THREE.BufferAttribute(aUv, 2));
  asphaltGeo.setAttribute('color', new THREE.BufferAttribute(aCol, 3));
  const baseRubber = aRub.slice();
  const marbles = new Float32Array(aRub.length);
  const rubAttr = new THREE.BufferAttribute(aRub, 1);
  const looseAttr = new THREE.BufferAttribute(marbles, 1);
  const deposits = new Float32Array(aRub.length * 2);
  const dirtAttr = new THREE.BufferAttribute(deposits, 2);
  asphaltGeo.setAttribute('aContamination', dirtAttr);
  asphaltGeo.setAttribute('aRubber', rubAttr);
  asphaltGeo.setAttribute('aPool', new THREE.BufferAttribute(pools, 1));
  asphaltGeo.setAttribute('aMarbles', looseAttr);
  // Sample the live wheel-contact grid at road vertices. Limit uploads and
  // reuse the existing road draw, including when seeking backwards.
  let lastGrid = null, lastRevision = -1, nextUpload = 0;
  ctx.updateRoad = (time, grid) => {
    if (lastGrid === grid && (!grid || lastRevision === grid.revision || time < nextUpload)) return;
    lastGrid = grid;
    lastRevision = grid?.revision;
    nextUpload = time + 0.3;
    if (!grid) {
      aRub.set(baseRubber);
      marbles.fill(0);
      deposits.fill(0);
    } else {
      const unit = grid.packed ? 1 / 255 : 1;
      for (let i = 0; i < VN; i++) {
        const row = Math.floor(vTrack.s[i] * grid.rows / G.L) % grid.rows;
        for (let col = 0; col < nCols; col++) {
          const j = i * nCols + col;
          const k = row * grid.cols + Math.min(grid.cols - 1, Math.floor(col * grid.cols / (nCols - 1)));
          aRub[j] = Math.min(1, baseRubber[j] * 0.46 + 1.45 * grid.rubber[k] * unit);
          marbles[j] = Math.min(1, grid.marbles[k] * unit * 5);
          deposits[2 * j] = (grid.dirt?.[k] || 0) * unit;
          deposits[2 * j + 1] = (grid.gravel?.[k] || 0) * unit;
        }
      }
    }
    rubAttr.needsUpdate = looseAttr.needsUpdate = dirtAttr.needsUpdate = true;
  };
  asphaltGeo.setIndex(new THREE.BufferAttribute(aIdx, 1));
  asphaltGeo.computeVertexNormals();

  const trackMat = enhanceAsphaltMaterial(new THREE.MeshStandardMaterial({
    map: asphaltMap, bumpMap: asphaltBump, bumpScale: 0.035,
    vertexColors: true, roughness: 0.80, metalness: 0.04,
    depthWrite: T.id === 'suzuka',
    polygonOffset: true, polygonOffsetFactor: -0.6, polygonOffsetUnits: -1.2,
  }), scale, ctx.flood);
  ctx.trackMat = trackMat;
  const trackMesh = new THREE.Mesh(asphaltGeo, trackMat);
  trackMesh.receiveShadow = true;
  trackMesh.castShadow = T.id === 'suzuka';
  trackMesh.renderOrder = 10;
  group.add(trackMesh);

  const eLeftGeo = buildFlatRibbonGeo(leftEdge1, leftEdge2, i => profile.surfaceYAt(vTrack.s[i], -G.hw) + 0.002, i => profile.surfaceYAt(vTrack.s[i], -(G.hw - edgeW)) + 0.002, true, 4 * scale);
  const eRightGeo = buildFlatRibbonGeo(rightEdge1, rightEdge2, i => profile.surfaceYAt(vTrack.s[i], G.hw - edgeW) + 0.002, i => profile.surfaceYAt(vTrack.s[i], G.hw) + 0.002, true, 4 * scale);
  if (eLeftGeo) { const m = new THREE.Mesh(eLeftGeo, whitePaintMat); m.receiveShadow = true; m.renderOrder = 11; group.add(m); }
  if (eRightGeo) { const m = new THREE.Mesh(eRightGeo, whitePaintMat); m.receiveShadow = true; m.renderOrder = 11; group.add(m); }

  // Street circuits keep a solid concrete shoulder outside edge lines; road/kart/oval tracks use ragged skirts + shell grass verges
  if (isStreet) {
    const vergeGeos = [];
    const vergeW = Math.min(0.85, G.hw * 0.12);
    for (const side of [-1, 1]) {
      let i = 0;
      while (i < VN) {
        if (profile.inPitCorridor(vTrack.s[i], side, 2)) { i++; continue; }
        const lP = [], rP = [], ys = [];
        let j = i;
        while (j < VN && !profile.inPitCorridor(vTrack.s[j], side, 2)) j++;
        for (let k = i; k < j; k++) {
          const pIn = toWorld(vTrack.cx[k] + vTrack.nx[k] * side * G.hw, vTrack.cy[k] + vTrack.ny[k] * side * G.hw);
          const pOut = toWorld(vTrack.cx[k] + vTrack.nx[k] * side * (G.hw + vergeW), vTrack.cy[k] + vTrack.ny[k] * side * (G.hw + vergeW));
          if (side > 0) { lP.push(pIn); rP.push(pOut); } else { lP.push(pOut); rP.push(pIn); }
          ys.push(profile.surfaceYAt(vTrack.s[k], side * G.hw) - 0.003);
        }
        if (lP.length >= 2) {
          const closed = i === 0 && j === VN;
          const vg = buildFlatRibbonGeo(lP, rP, k => ys[k], k => ys[k], closed, 10 * scale);
          if (vg) vergeGeos.push(vg);
        }
        i = j;
      }
    }
    if (vergeGeos.length) {
      const vm = new THREE.Mesh(mergeGeos(vergeGeos), enhanceRunoffMaterial(new THREE.MeshStandardMaterial({
        map: asphaltMap, bumpMap: asphaltBump, bumpScale: 0.02,
        color: 0x9aa0a8, roughness: 0.88, metalness: 0.04, depthWrite: false,
      }), scale));
      vm.receiveShadow = true;
      vm.renderOrder = 9;
      group.add(vm);
    }
  }

  if (T.id === 'suzuka' && profile.overIdx >= 0) {
    buildSuzukaBridge(ctx);
  }
}

function buildSuzukaBridge(ctx) {
  const { G, toWorld, scale, group, theme, vTrack, profile, clearance, grassBump } = ctx;
  const VN = vTrack.N;
  const overVi = profile.overIdx * vTrack.sub;
  const spanSteps = Math.ceil(profile.bridgeHalfSpan * VN);

  // Underpass axis for computing clean abutment openings outside underpass road & barriers
  const ux0 = G.cx[profile.underIdx], uy0 = G.cy[profile.underIdx];
  const unx = G.nx[profile.underIdx], uny = G.ny[profile.underIdx];
  const underClearPos = Math.max(G.hw + 5.5, (G.wallPos?.[profile.underIdx] ?? G.hw * 2.4) + 1.8);
  const underClearNeg = Math.max(G.hw + 5.5, (G.wallNeg?.[profile.underIdx] ?? G.hw * 2.4) + 1.8);
  const inUnderpassCorridor = (mx, my, pad = 0) => {
    const du = (mx - ux0) * unx + (my - uy0) * uny;
    return du > -(underClearNeg - pad) && du < (underClearPos - pad);
  };

  const samples = [];
  for (let k = -spanSteps; k <= spanSteps; k++) {
    const vi = ((overVi + k) % VN + VN) % VN;
    const el = profile.elevAt(vTrack.s[vi]);
    if (el <= 0.004) continue;
    const cx = vTrack.cx[vi], cy = vTrack.cy[vi], nx = vTrack.nx[vi], ny = vTrack.ny[vi];
    const du = (cx - ux0) * unx + (cy - uy0) * uny;
    samples.push({
      vi,
      nodeI: Math.floor(vi / vTrack.sub) % G.N,
      cx, cy, nx, ny, el,
      isFreeSpan: du > -underClearNeg && du < underClearPos,
    });
  }
  if (samples.length < 4) return;

  const deckHalfW = G.hw + 0.85;
  const deckThick = Math.max(0.08, 1.05 * scale);
  const parapetH = Math.max(0.11, 1.10 * scale);

  // 1. Solid concrete bridge deck: underside soffit, left/right side fascia, and shoulder ledges
  const n = samples.length;
  const segs = n - 1;
  const deckPos = new Float32Array(segs * 5 * 4 * 3);
  const deckNorm = new Float32Array(segs * 5 * 4 * 3);
  const deckCol = new Float32Array(segs * 5 * 4 * 3);
  const deckIdx = new Uint32Array(segs * 5 * 6);
  let dvi = 0, dii = 0;
  const pushDeckQuad = (p0, p1, p2, p3, nx, ny, nz, c0, c1, c2, c3) => {
    const base = dvi;
    const pts = [p0, p1, p2, p3];
    const cols = [c0, c1, c2, c3];
    for (let k = 0; k < 4; k++) {
      deckPos[dvi * 3] = pts[k][0]; deckPos[dvi * 3 + 1] = pts[k][1]; deckPos[dvi * 3 + 2] = pts[k][2];
      deckNorm[dvi * 3] = nx; deckNorm[dvi * 3 + 1] = ny; deckNorm[dvi * 3 + 2] = nz;
      deckCol[dvi * 3] = cols[k][0]; deckCol[dvi * 3 + 1] = cols[k][1]; deckCol[dvi * 3 + 2] = cols[k][2];
      dvi++;
    }
    deckIdx[dii++] = base; deckIdx[dii++] = base + 1; deckIdx[dii++] = base + 2;
    deckIdx[dii++] = base; deckIdx[dii++] = base + 2; deckIdx[dii++] = base + 3;
  };

  const cTop = [0.76, 0.79, 0.83];
  const cMid = [0.64, 0.68, 0.73];
  const cBot = [0.46, 0.50, 0.55];
  const wL = new Array(n), wR = new Array(n), wInL = new Array(n), wInR = new Array(n);
  const yTop = new Float32Array(n), yBot = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    wL[i] = toWorld(s.cx - s.nx * deckHalfW, s.cy - s.ny * deckHalfW);
    wR[i] = toWorld(s.cx + s.nx * deckHalfW, s.cy + s.ny * deckHalfW);
    wInL[i] = toWorld(s.cx - s.nx * (G.hw - 0.1), s.cy - s.ny * (G.hw - 0.1));
    wInR[i] = toWorld(s.cx + s.nx * (G.hw - 0.1), s.cy + s.ny * (G.hw - 0.1));
    yTop[i] = TRACK_Y + s.el - 0.008;
    yBot[i] = Math.max(-0.04, yTop[i] - deckThick);
  }
  for (let i = 0; i < segs; i++) {
    const j = i + 1;
    const s = samples[i];
    // Underside soffit (-Y)
    pushDeckQuad(
      [wL[i].x, yBot[i], wL[i].z], [wL[j].x, yBot[j], wL[j].z],
      [wR[j].x, yBot[j], wR[j].z], [wR[i].x, yBot[i], wR[i].z],
      0, -1, 0, cBot, cBot, cBot, cBot
    );
    // Right fascia (+normal)
    pushDeckQuad(
      [wR[i].x, yBot[i], wR[i].z], [wR[j].x, yBot[j], wR[j].z],
      [wR[j].x, yTop[j], wR[j].z], [wR[i].x, yTop[i], wR[i].z],
      s.nx, 0, s.ny, cMid, cMid, cTop, cTop
    );
    // Left fascia (-normal)
    pushDeckQuad(
      [wL[j].x, yBot[j], wL[j].z], [wL[i].x, yBot[i], wL[i].z],
      [wL[i].x, yTop[i], wL[i].z], [wL[j].x, yTop[j], wL[j].z],
      -s.nx, 0, -s.ny, cMid, cMid, cTop, cTop
    );
    // Left & right top concrete shoulder ledges (+Y)
    pushDeckQuad(
      [wL[i].x, yTop[i], wL[i].z], [wInL[i].x, yTop[i], wInL[i].z],
      [wInL[j].x, yTop[j], wInL[j].z], [wL[j].x, yTop[j], wL[j].z],
      0, 1, 0, cTop, cTop, cTop, cTop
    );
    pushDeckQuad(
      [wInR[i].x, yTop[i], wInR[i].z], [wR[i].x, yTop[i], wR[i].z],
      [wR[j].x, yTop[j], wR[j].z], [wInR[j].x, yTop[j], wInR[j].z],
      0, 1, 0, cTop, cTop, cTop, cTop
    );
  }
  const deckGeo = new THREE.BufferGeometry();
  deckGeo.setAttribute('position', new THREE.BufferAttribute(deckPos, 3));
  deckGeo.setAttribute('normal', new THREE.BufferAttribute(deckNorm, 3));
  deckGeo.setAttribute('color', new THREE.BufferAttribute(deckCol, 3));
  deckGeo.setIndex(new THREE.BufferAttribute(deckIdx, 1));
  const deckMat = makeStdMat(0xffffff, 0.88, 0.04, { vertexColors: true, depthWrite: true });
  const deckMesh = setShadow(new THREE.Mesh(deckGeo, deckMat), true, true);
  deckMesh.renderOrder = 9;
  deckMesh.userData.suzukaBridge = 'deck';
  group.add(deckMesh);

  // 2. Bridge parapet walls following the elevated deck cleanly
  const parapetPtsL = [], parapetPtsR = [], parapetY = [];
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    if (s.el <= 0.03) continue;
    parapetPtsL.push(toWorld(s.cx - s.nx * (G.hw + 0.62), s.cy - s.ny * (G.hw + 0.62)));
    parapetPtsR.push(toWorld(s.cx + s.nx * (G.hw + 0.62), s.cy + s.ny * (G.hw + 0.62)));
    parapetY.push(TRACK_Y + s.el);
  }
  const bridgeWallCol = new THREE.Color(0xcbd5e1);
  const parapetMat = enhanceBarrierMaterial(makeStdMat(0xdce2e8, 0.90, 0.02, { vertexColors: true }), scale, 1.15);
  for (const sidePts of [parapetPtsL, parapetPtsR]) {
    const wg = buildWallRibbonGeo(sidePts, k => parapetY[k] - deckThick * 0.35, deckThick * 0.35 + parapetH, Math.max(0.05, 0.45 * scale), bridgeWallCol, null, 0, false, scale);
    if (wg) {
      const pm = setShadow(new THREE.Mesh(wg, parapetMat), true, true);
      pm.userData.suzukaBridge = 'parapet';
      group.add(pm);
    }
  }

  // 3. Locate free-span opening over the underpass and build concrete abutments flanking both sides
  let spanStart = -1, spanEnd = -1;
  for (let i = 0; i < n; i++) {
    if (samples[i].isFreeSpan) {
      if (spanStart < 0) spanStart = i;
      spanEnd = i;
    }
  }
  const abutGroup = new THREE.Group();
  const abutMat = makeStdMat(0x98a3b0, 0.86, 0.05);
  const abutTrimMat = makeStdMat(0xb4beca, 0.82, 0.04);
  if (spanStart > 0 && spanEnd < n - 1) {
    const abutDepth = Math.max(0.24, 3.2 * scale);
    const abutW = deckHalfW * 2.12 * scale;
    const pilW = Math.max(0.12, 1.6 * scale);
    for (const [aIdx, dir] of [[spanStart - 1, -1], [spanEnd + 1, 1]]) {
      const s = samples[aIdx];
      const sNext = samples[Math.min(n - 1, aIdx + 1)];
      const sPrev = samples[Math.max(0, aIdx - 1)];
      const yaw = -Math.atan2(sNext.cy - sPrev.cy, sNext.cx - sPrev.cx);
      const h = (TRACK_Y + s.el - 0.008) + 0.05;
      const w = toWorld(s.cx, s.cy);
      const ag = new THREE.Group();
      addBox(ag, abutDepth, h, abutW, abutMat, 0, h * 0.5 - 0.05, 0);
      addBox(ag, abutDepth * 1.15, Math.max(0.04, 0.45 * scale), abutW * 1.04, abutTrimMat, 0, h - 0.05 - Math.max(0.02, 0.22 * scale), 0);
      // Flanking wing-wall buttresses anchoring the embankment toe into the abutment
      for (const sgn of [-1, 1]) {
        addBox(ag, abutDepth * 1.6, h * 0.86, pilW, abutMat, dir * abutDepth * 0.65, h * 0.43 - 0.05, sgn * (abutW * 0.5 + pilW * 0.35));
      }
      ag.position.set(w.x, 0, w.z);
      ag.rotation.y = yaw;
      abutGroup.add(ag);
    }
    mergeStaticMeshes(abutGroup);
    abutGroup.traverse(o => { if (o.geometry && o.material) o.userData.suzukaBridge = 'abutments'; });
    group.add(abutGroup);
  }

  // 4. Sloped approach embankments supporting ramp-up and ramp-down down to ground level
  const embRuns = [];
  if (spanStart > 1) embRuns.push([0, spanStart - 1]);
  if (spanEnd >= 0 && spanEnd < n - 2) embRuns.push([spanEnd + 1, n - 1]);
  const embGeos = [];
  const grassCol = new THREE.Color(theme.grass || '#3f6b32');
  const crestCol = grassCol.clone().multiplyScalar(1.06);
  const toeCol = grassCol.clone().multiplyScalar(0.82);

  for (const [rStart, rEnd] of embRuns) {
    const m = rEnd - rStart + 1;
    if (m < 2) continue;
    for (const side of [-1, 1]) {
      const inPts = new Array(m), outPts = new Array(m);
      const inY = new Float32Array(m);
      for (let k = 0; k < m; k++) {
        const s = samples[rStart + k];
        const dIn = G.hw + 0.78;
        let runM = Math.max(1.0, (s.el / scale) * 1.85);
        // Keep embankment toe cleanly clear of the underpass corridor and any adjacent track loop
        for (let shrink = 0; shrink < 5; shrink++) {
          const tx = s.cx + s.nx * side * (dIn + runM);
          const ty = s.cy + s.ny * side * (dIn + runM);
          if (!inUnderpassCorridor(tx, ty, 0.8) && clearance.otherTrackClearance(tx, ty, s.nodeI) > 2.2) break;
          runM = Math.max(0.8, runM * 0.62);
        }
        inPts[k] = toWorld(s.cx + s.nx * side * dIn, s.cy + s.ny * side * dIn);
        outPts[k] = toWorld(s.cx + s.nx * side * (dIn + runM), s.cy + s.ny * side * (dIn + runM));
        inY[k] = TRACK_Y + s.el - 0.025;
      }
      const pos = new Float32Array(m * 2 * 3);
      const uv = new Float32Array(m * 2 * 2);
      const col = new Float32Array(m * 2 * 3);
      const idx = new Uint32Array((m - 1) * 6);
      const invTile = 1 / Math.max(1e-4, 24 * scale);
      for (let k = 0; k < m; k++) {
        const vi0 = k * 2, vi1 = vi0 + 1;
        pos[vi0 * 3] = inPts[k].x; pos[vi0 * 3 + 1] = inY[k]; pos[vi0 * 3 + 2] = inPts[k].z;
        pos[vi1 * 3] = outPts[k].x; pos[vi1 * 3 + 1] = -0.04; pos[vi1 * 3 + 2] = outPts[k].z;
        uv[vi0 * 2] = inPts[k].x * invTile; uv[vi0 * 2 + 1] = inPts[k].z * invTile;
        uv[vi1 * 2] = outPts[k].x * invTile; uv[vi1 * 2 + 1] = outPts[k].z * invTile;
        col[vi0 * 3] = crestCol.r; col[vi0 * 3 + 1] = crestCol.g; col[vi0 * 3 + 2] = crestCol.b;
        col[vi1 * 3] = toeCol.r; col[vi1 * 3 + 1] = toeCol.g; col[vi1 * 3 + 2] = toeCol.b;
      }
      for (let k = 0; k < m - 1; k++) {
        const a = k * 2, b = a + 1, c = (k + 1) * 2, d = c + 1;
        if (side > 0) {
          idx[k * 6] = a; idx[k * 6 + 1] = b; idx[k * 6 + 2] = c;
          idx[k * 6 + 3] = b; idx[k * 6 + 4] = d; idx[k * 6 + 5] = c;
        } else {
          idx[k * 6] = b; idx[k * 6 + 1] = a; idx[k * 6 + 2] = d;
          idx[k * 6 + 3] = a; idx[k * 6 + 4] = c; idx[k * 6 + 5] = d;
        }
      }
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      eg.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      eg.setAttribute('color', new THREE.BufferAttribute(col, 3));
      eg.setIndex(new THREE.BufferAttribute(idx, 1));
      eg.computeVertexNormals();
      embGeos.push(eg);
    }
  }
  if (embGeos.length) {
    const embMat = new THREE.MeshStandardMaterial({
      map: createOsmGrassTexture(theme), bumpMap: grassBump, bumpScale: 0.035,
      vertexColors: true, roughness: 0.94, metalness: 0.0, depthWrite: true,
    });
    const embMesh = setShadow(new THREE.Mesh(mergeGeos(embGeos), embMat), true, true);
    embMesh.renderOrder = 8;
    embMesh.userData.suzukaBridge = 'embankments';
    group.add(embMesh);
  }
}

function buildPitLane(ctx) {
  const { G, toWorld, scale, group, art, profile, asphaltMap, asphaltBump } = ctx;
  const pitSteps = Math.max(48, Math.ceil((G.pit.exitEndS - G.pit.entryStartS) / 1.5));
  const pitCtr = [], pitY = [];
  for (let k = 0; k <= pitSteps; k++) {
    const sRel = G.pit.entryStartS + (G.pit.exitEndS - G.pit.entryStartS) * (k / pitSteps);
    const pc = pose(G, sRel, pitRoadCenterD(G, sRel));
    pitCtr.push(toWorld(pc.x, pc.y));
    pitY.push(TRACK_Y - 0.004 + profile.elevAt(sRel));
  }
  const pitHalfW = G.pit.halfW * scale;
  const pitGeo = buildMiterRibbonGeo(pitCtr, pitHalfW, k => pitY[k], 10 * scale, false);
  if (pitGeo) {
    const pitMesh = new THREE.Mesh(pitGeo, enhanceRunoffMaterial(new THREE.MeshStandardMaterial({
      map: asphaltMap, bumpMap: asphaltBump, bumpScale: 0.025,
      color: 0xe4e8ee, roughness: 0.84, metalness: 0.04,
      depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -0.3, polygonOffsetUnits: -0.6,
    }), scale));
    ctx.pitMat = pitMesh.material;
    pitMesh.receiveShadow = true;
    pitMesh.renderOrder = 9;
    pitMesh.userData.surfaceLayer = 'pitLane';
    group.add(pitMesh);
    if (!ctx.isStreet) {
      const originW = toWorld(0, 0);
      const isPitEdgeClear = (wx, wz) => ctx.clearance.trackClearance((wx - originW.x) / scale, (wz - originW.z) / scale) > 0.25;
      const pitSkirts = buildMiterSkirtGeos(pitCtr, pitHalfW, 0.48 * scale, k => pitY[k] - 0.0008, 10 * scale, isPitEdgeClear);
      if (pitSkirts.length) {
        const sm = new THREE.Mesh(mergeGeos(pitSkirts), createTransitionSkirtMaterial(asphaltMap, asphaltBump, 0xe4e8ee, scale));
        sm.receiveShadow = true;
        sm.renderOrder = 9.2;
        sm.userData.transitionSkirt = 'pit';
        group.add(sm);
      }
    }
  }
  const pitWallPts = [], pitWallY = [];
  const pwSteps = Math.max(24, Math.ceil((G.pit.limitEndS - G.pit.limitStartS) / 2.5));
  const pitWallD = G.pit.side * (G.hw + (Math.abs(G.pit.laneD) - G.pit.halfW - G.hw) * 0.5);
  for (let k = 0; k <= pwSteps; k++) {
    const sRel = G.pit.limitStartS + (G.pit.limitEndS - G.pit.limitStartS) * (k / pwSteps);
    const q = pose(G, sRel, pitWallD);
    pitWallPts.push(toWorld(q.x, q.y));
    pitWallY.push(TRACK_Y - 0.004 + profile.elevAt(sRel));
  }
  const pitWallGeo = buildWallRibbonGeo(pitWallPts, k => pitWallY[k], Math.max(0.11, 1.05 * scale), Math.max(0.03, 0.3 * scale), new THREE.Color(0xdbe0e8), null, 0, false, scale);
  if (pitWallGeo) {
    const wall = setShadow(new THREE.Mesh(pitWallGeo, enhanceBarrierMaterial(makeStdMat(0xffffff, 0.90, 0.02, { vertexColors: true }), scale, 1.05)));
    ctx.markOccluder(wall, true);
    group.add(wall);
  }

  // Fast-lane / pit-box divider line (sized in real meters and kept clear of pit boxes)
  const divL = [], divR = [], divY = [];
  const divHalf = Math.max(0.007, 0.085 * scale);
  for (let k = 0; k <= pwSteps; k++) {
    const sRel = G.pit.limitStartS + (G.pit.limitEndS - G.pit.limitStartS) * (k / pwSteps);
    const q = pose(G, sRel, G.pit.laneD);
    const w = toWorld(q.x, q.y);
    const nx = -Math.sin(q.a), nz = Math.cos(q.a);
    divL.push({ x: w.x - nx * divHalf, z: w.z - nz * divHalf });
    divR.push({ x: w.x + nx * divHalf, z: w.z + nz * divHalf });
    divY.push(TRACK_Y + 0.002 + profile.elevAt(sRel));
  }
  const divGeo = buildFlatRibbonGeo(divL, divR, k => divY[k], k => divY[k], false, 4 * scale);
  if (divGeo) {
    const divMesh = new THREE.Mesh(divGeo, new THREE.MeshStandardMaterial({
      color: 0xf4f6f8, roughness: 0.65, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1.0, polygonOffsetUnits: -2.0,
    }));
    divMesh.renderOrder = 12;
    group.add(divMesh);
  }
  // Pit speed-limit entry (red) and exit (green) transverse bars
  for (const [sLim, colHex] of [[G.pit.limitStartS, 0xd93832], [G.pit.limitEndS, 0x35c27a]]) {
    const ql = pose(G, sLim, G.pit.laneD);
    const wl = toWorld(ql.x, ql.y);
    const barGeo = new THREE.PlaneGeometry(Math.max(0.03, 0.42 * scale), pitHalfW * 1.94);
    barGeo.rotateX(-Math.PI / 2);
    const bar = new THREE.Mesh(barGeo, new THREE.MeshStandardMaterial({
      color: colHex, roughness: 0.62, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1.0, polygonOffsetUnits: -2.0,
    }));
    bar.position.set(wl.x, TRACK_Y + 0.0025 + profile.elevAt(sLim), wl.z);
    bar.rotation.y = -ql.a;
    bar.renderOrder = 12;
    group.add(bar);
  }

  const boxD = G.pit.boxD ?? G.pit.laneD;
  const boxLen = Math.max(0.18, 5.6 * scale);
  // Keep inner box edge (boxD - 0.32*halfW = laneD + 0.06*halfW) strictly clear of the laneD divider line
  const boxW = Math.max(0.10, G.pit.halfW * 0.64 * scale);
  const stripT = Math.max(0.01, 0.15 * scale);

  const padGeo = new THREE.PlaneGeometry(boxLen, boxW);
  padGeo.rotateX(-Math.PI / 2);
  padGeo.translate(0, 0.0015, 0);

  const accentParts = [];
  const frontBarGeo = new THREE.PlaneGeometry(Math.max(0.025, 0.28 * scale), boxW * 0.96);
  frontBarGeo.rotateX(-Math.PI / 2);
  frontBarGeo.translate(boxLen * 0.45, 0.0022, 0);
  accentParts.push(frontBarGeo);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const cLong = new THREE.PlaneGeometry(boxLen * 0.22, stripT);
      cLong.rotateX(-Math.PI / 2);
      cLong.translate(sx * (boxLen * 0.5 - boxLen * 0.11), 0.0022, sz * (boxW * 0.5 - stripT * 0.5));
      accentParts.push(cLong);
      const cLat = new THREE.PlaneGeometry(stripT, boxW * 0.28);
      cLat.rotateX(-Math.PI / 2);
      cLat.translate(sx * (boxLen * 0.5 - stripT * 0.5), 0.0022, sz * (boxW * 0.5 - boxW * 0.14));
      accentParts.push(cLat);
    }
  }
  const accentGeo = mergeGeos(accentParts);

  const crewH = Math.max(0.16, 1.75 * scale);
  const legGeo = new THREE.CylinderGeometry(crewH * 0.08, crewH * 0.09, crewH * 0.42, 6);
  legGeo.translate(0, crewH * 0.21, 0);
  const torsoGeo = new THREE.CylinderGeometry(crewH * 0.14, crewH * 0.11, crewH * 0.36, 7);
  torsoGeo.translate(0, crewH * 0.59, 0);
  const helmetGeo = new THREE.SphereGeometry(crewH * 0.125, 8, 6);
  helmetGeo.translate(0, crewH * 0.87, 0);
  const visorGeo = new THREE.BoxGeometry(crewH * 0.14, crewH * 0.06, crewH * 0.06);
  visorGeo.translate(0, crewH * 0.87, -G.pit.side * crewH * 0.10);
  const crewLegMat = makeStdMat(0x1e242c, 0.82, 0.05);
  const crewVisorMat = makeStdMat(0x10141a, 0.2, 0.4);

  const standH = Math.max(0.18, 1.85 * scale);
  const armLen = Math.max(0.14, G.pit.halfW * 0.28 * scale);
  const poleR = Math.max(0.01, 0.04 * scale);
  const discR = Math.max(0.045, 0.34 * scale);
  const discT = Math.max(0.015, 0.07 * scale);
  const standGeo = new THREE.CylinderGeometry(poleR, poleR * 1.3, standH, 6);
  standGeo.translate(0, standH * 0.5, 0);
  const armGeo = new THREE.CylinderGeometry(poleR * 0.85, poleR * 0.85, armLen, 6);
  armGeo.translate(0, armLen * 0.5, 0);
  const discGeo = new THREE.CylinderGeometry(discR, discR, discT * 1.15, 14);
  discGeo.rotateZ(Math.PI / 2);
  discGeo.translate(0, armLen, 0);
  const trimGeo = new THREE.CylinderGeometry(discR * 1.24, discR * 1.24, discT * 0.72, 14);
  trimGeo.rotateZ(Math.PI / 2);
  trimGeo.translate(0, armLen, 0);
  const standMat = makeStdMat(0x2d343f, 0.55, 0.45);

  const crewD = boxD + G.pit.side * (G.pit.halfW * 0.44);
  const lolliD = boxD + G.pit.side * (G.pit.halfW * 0.28);
  const lolliDownAngle = -G.pit.side * (Math.PI * 0.52);
  const crewBobAmp = Math.max(0.015, 0.08 * scale);
  const pitStalls = [];

  const padInstMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, transparent: true, opacity: 0.38, roughness: 0.78, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -0.8, polygonOffsetUnits: -1.6,
  });
  const accentInstMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.55, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1.0, polygonOffsetUnits: -2.0,
  });
  const padInst = new THREE.InstancedMesh(padGeo, padInstMat, 10);
  padInst.receiveShadow = true;
  padInst.renderOrder = 11;
  const accentInst = accentGeo ? new THREE.InstancedMesh(accentGeo, accentInstMat, 10) : null;
  if (accentInst) { accentInst.receiveShadow = true; accentInst.renderOrder = 12; }

  const suitInstMat = makeStdMat(0xffffff, 0.7, 0.08);
  const helmInstMat = makeStdMat(0xffffff, 0.32, 0.2);
  const crewLegInst = setShadow(new THREE.InstancedMesh(legGeo, crewLegMat, 30));
  const crewTorsoInst = setShadow(new THREE.InstancedMesh(torsoGeo, suitInstMat, 30));
  const crewHelmInst = setShadow(new THREE.InstancedMesh(helmetGeo, helmInstMat, 30));
  const crewVisorInst = new THREE.InstancedMesh(visorGeo, crewVisorMat, 30);

  const standGroup = new THREE.Group();
  const lolliArmInst = setShadow(new THREE.InstancedMesh(armGeo, standMat, 10));
  const lolliTrimMat = makeStdMat(0xffffff, 0.4, 0.15);
  const lolliTrimInst = new THREE.InstancedMesh(trimGeo, lolliTrimMat, 10);

  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';
  const tmpCol = new THREE.Color();
  let crewIdx = 0;

  for (let slot = 0; slot < 10; slot++) {
    const sStall = G.pit.stalls[slot] ?? art.pitStalls?.[slot] ?? 0;
    const defTeam = LIV.open[slot % LIV.open.length];
    const c1 = defTeam[0], c2 = defTeam[1];

    const lollipopDiscMat = new THREE.MeshStandardMaterial({
      color: c2, emissive: c2, emissiveIntensity: 0.28, roughness: 0.35, metalness: 0.08,
    });

    const q = pose(G, sStall, boxD);
    const w = toWorld(q.x, q.y);
    dummy.position.set(w.x, TRACK_Y - 0.005 + profile.elevAt(sStall), w.z);
    dummy.rotation.set(0, -q.a, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    padInst.setMatrixAt(slot, dummy.matrix);
    padInst.setColorAt(slot, tmpCol.set(c1));
    if (accentInst) {
      accentInst.setMatrixAt(slot, dummy.matrix);
      accentInst.setColorAt(slot, tmpCol.set(c2));
    }

    const crew = [];
    for (const sOff of [-1.5, 0, 1.5]) {
      const qc = pose(G, sStall + sOff, crewD);
      const wc = toWorld(qc.x, qc.y);
      const baseY = TRACK_Y - 0.005 + profile.elevAt(sStall + sOff);
      dummy.position.set(wc.x, baseY, wc.z);
      dummy.rotation.set(0, -qc.a, 0);
      dummy.updateMatrix();
      crewLegInst.setMatrixAt(crewIdx, dummy.matrix);
      crewTorsoInst.setMatrixAt(crewIdx, dummy.matrix);
      crewTorsoInst.setColorAt(crewIdx, tmpCol.set(c1));
      crewHelmInst.setMatrixAt(crewIdx, dummy.matrix);
      crewHelmInst.setColorAt(crewIdx, tmpCol.set(c2));
      crewVisorInst.setMatrixAt(crewIdx, dummy.matrix);
      crew.push({ idx: crewIdx, x: wc.x, z: wc.z, yaw: -qc.a, baseY, curY: baseY });
      crewIdx++;
    }

    const lolliS = sStall + 2.9;
    const ql = pose(G, lolliS, lolliD);
    const wl = toWorld(ql.x, ql.y);
    const standBaseY = TRACK_Y + profile.elevAt(lolliS);
    const standMesh = setShadow(new THREE.Mesh(standGeo, standMat));
    standMesh.position.set(wl.x, standBaseY, wl.z);
    standMesh.rotation.y = -ql.a;
    standGroup.add(standMesh);

    const pivY = standBaseY + standH * 0.92;
    dummy.position.set(wl.x, pivY, wl.z);
    dummy.rotation.set(0, -ql.a, 0);
    dummy.updateMatrix();
    lolliArmInst.setMatrixAt(slot, dummy.matrix);
    lolliTrimInst.setMatrixAt(slot, dummy.matrix);
    lolliTrimInst.setColorAt(slot, tmpCol.set(c1));

    const lollipopPivot = new THREE.Group();
    lollipopPivot.position.set(wl.x, pivY, wl.z);
    lollipopPivot.rotation.order = 'YXZ';
    lollipopPivot.rotation.set(0, -ql.a, 0);
    lollipopPivot.add(new THREE.Mesh(discGeo, lollipopDiscMat));
    group.add(lollipopPivot);

    pitStalls.push({
      slot,
      sStall,
      lolliX: wl.x,
      lolliY: pivY,
      lolliZ: wl.z,
      lolliYaw: -ql.a,
      lolliRotX: 0,
      lollipopPivot,
      lollipopDiscMat,
      lolliDownAngle,
      crew,
      crewBobAmp,
    });
  }

  for (const im of [padInst, accentInst, crewTorsoInst, crewHelmInst, lolliTrimInst]) {
    if (im?.instanceColor) im.instanceColor.needsUpdate = true;
  }
  mergeStaticMeshes(standGroup);
  group.add(padInst);
  if (accentInst) group.add(accentInst);
  group.add(crewLegInst, crewTorsoInst, crewHelmInst, crewVisorInst, standGroup, lolliArmInst, lolliTrimInst);

  return {
    pitStalls,
    padInst,
    accentInst,
    crewLegInst,
    crewTorsoInst,
    crewHelmInst,
    crewVisorInst,
    lolliArmInst,
    lolliTrimInst,
  };
}

function buildKerbsAndRunoff(ctx, hasEnoughOsmGravel, osmExcludePolys) {
  const { G, toWorld, scale, group, theme, art, N, vTrack, isOval, isStreet, profile, clearance, getGravelMat } = ctx;
  const VN = vTrack.N, sub = vTrack.sub;
  const kerbGeos = [];
  const kerbColA = new THREE.Color(theme.kerbA), kerbColB = new THREE.Color(theme.kerbB);
  const kerbH = Math.max(0.004, (G.type === 'kart' || G.type === 'oval' ? 0.024 : 0.055) * scale);
  const kerbWIn = 0.75 * scale, kerbWOut = 0.75 * scale;
  const kerbCenterOffset = G.hw + 0.75;
  const kerbActive = { '-1': new Uint8Array(N), '1': new Uint8Array(N) };
  const kerbOuterExtra = { '-1': new Float32Array(VN), '1': new Float32Array(VN) };
  const runoffActive = { '-1': new Uint8Array(N), '1': new Uint8Array(N) };
  const gravelActive = { '-1': new Uint8Array(N), '1': new Uint8Array(N) };
  const stripeLen = Math.max(0.16, 1.8 * scale);

  for (const side of [-1, 1]) {
    const active = kerbActive[String(side)];
    const kExtra = kerbOuterExtra[String(side)];
    const gKerb = side < 0 ? G.kerbL : G.kerbR;
    if (gKerb) {
      for (let i = 0; i < N; i++) {
        if (gKerb[i] && !profile.inPitCorridor(i * G.ds, side, 4)) active[i] = gKerb[i];
      }
    } else {
      for (const kb of art.kerbs) {
        if (kb.side === side && !profile.inPitCorridor(kb.i * G.ds, side, 4)) active[kb.i] = 1;
      }
    }
    const pushKerbRun = (startK, endK) => {
      const runPts = [], runY = [], runVi = [];
      for (let k = startK; k <= endK; k++) {
        const vi = ((k % VN) + VN) % VN;
        const dM = side * kerbCenterOffset;
        runPts.push(toWorld(vTrack.cx[vi] + vTrack.nx[vi] * dM, vTrack.cy[vi] + vTrack.ny[vi] * dM));
        runY.push(profile.surfaceYAt(vTrack.s[vi], side * G.hw));
        runVi.push(vi);
      }
      if (runPts.length >= 2) {
        const tapers = computeKerbTapers(runPts, kerbWIn + kerbWOut, stripeLen);
        for (let m = 0; m < runPts.length; m++) {
          const wHereM = 1.50 * (0.04 + 0.96 * tapers[m]);
          kExtra[runVi[m]] = Math.max(kExtra[runVi[m]], Math.max(0, wHereM - 0.13));
        }
        const kg = buildKerbRibbonGeo(runPts, k => runY[k], side, kerbH, kerbWIn, kerbWOut, kerbColA, kerbColB, stripeLen);
        if (kg) kerbGeos.push(kg);
      }
    };
    const firstOff = active.indexOf(0);
    if (firstOff >= 0) {
      let p = 0;
      while (p < N) {
        if (!active[(firstOff + p) % N]) { p++; continue; }
        let q = p;
        while (q < N && active[(firstOff + q) % N]) q++;
        pushKerbRun(firstOff * sub + p * sub, firstOff * sub + q * sub);
        p = q;
      }
    } else {
      let i = 0;
      while (i < N) {
        if (!active[i]) { i++; continue; }
        let j = i;
        while (j < N && active[j]) j++;
        pushKerbRun(i * sub, j * sub);
        i = j;
      }
    }
  }
  if (kerbGeos.length) {
    const kerbMat = enhanceKerbMaterial(makeStdMat(0xffffff, 0.78, 0.03, { vertexColors: true }), scale);
    const kerbMesh = setShadow(new THREE.Mesh(mergeGeos(kerbGeos), kerbMat), true, true);
    kerbMesh.renderOrder = 12;
    group.add(kerbMesh);
  }

  const runoffGeos = [], runoffSkirtGeos = [];
  const runoffSkirtW = 0.50;
  for (const side of [-1, 1]) {
    const active = runoffActive[String(side)];
    for (const rf of art.runoffs) {
      if (rf.side !== side || profile.inPitCorridor(rf.i * G.ds, side, 8)) continue;
      if (G.type === 'kart' || (!hasEnoughOsmGravel && G.gravelSide?.[rf.i] === side)) continue;
      const mx1 = G.cx[rf.i] + G.nx[rf.i] * side * (G.hw * 1.55), my1 = G.cy[rf.i] + G.ny[rf.i] * side * (G.hw * 1.55);
      const mx2 = G.cx[rf.i] + G.nx[rf.i] * side * (G.hw * 2.15), my2 = G.cy[rf.i] + G.ny[rf.i] * side * (G.hw * 2.15);
      if (clearance.pitClearance(mx1, my1) < 1.6 || clearance.pitClearance(mx2, my2) < 1.6) continue;
      if (clearance.otherTrackClearance(mx1, my1, rf.i) < 1.4 || clearance.otherTrackClearance(mx2, my2, rf.i) < 1.4) continue;
      active[rf.i] = 1;
    }
    let i = 0;
    while (i < N) {
      if (!active[i]) { i++; continue; }
      const lP = [], rP = [], ys = [];
      const skL = [], skR = [];
      let j = i;
      while (j < N && active[j]) j++;
      const endK = Math.min(VN - 1, j * sub - 1);
      for (let k = i * sub; k <= endK; k++) {
        const vi = k % VN;
        const dOut = G.hw * 2.15;
        const pIn = toWorld(vTrack.cx[vi] + vTrack.nx[vi] * side * (G.hw + 0.8), vTrack.cy[vi] + vTrack.ny[vi] * side * (G.hw + 0.8));
        const pOut = toWorld(vTrack.cx[vi] + vTrack.nx[vi] * side * dOut, vTrack.cy[vi] + vTrack.ny[vi] * side * dOut);
        const pSkOut = toWorld(vTrack.cx[vi] + vTrack.nx[vi] * side * (dOut + runoffSkirtW), vTrack.cy[vi] + vTrack.ny[vi] * side * (dOut + runoffSkirtW));
        if (side > 0) {
          lP.push(pIn); rP.push(pOut);
          skL.push(pOut); skR.push(pSkOut);
        } else {
          lP.push(pOut); rP.push(pIn);
          skL.push(pSkOut); skR.push(pOut);
        }
        ys.push(profile.elevAt(vTrack.s[vi]));
      }
      if (lP.length >= 2) {
        const rg = buildFlatRibbonGeo(lP, rP, k => ys[k], k => ys[k], false, 12 * scale);
        if (rg) runoffGeos.push(rg);
        if (!isStreet) {
          const skg = buildSkirtRibbonGeo(skL, skR, k => ys[k], k => ys[k], side > 0 ? 1 : 0, side > 0 ? 0 : 1, false, 12 * scale);
          if (skg) runoffSkirtGeos.push(skg);
        }
      }
      i = j;
    }
  }
  let runoffTex = null;
  if (runoffGeos.length) {
    runoffTex = createRunoffTexture(theme.runoff, 47);
    const rm = new THREE.Mesh(mergeGeos(runoffGeos), enhanceRunoffMaterial(new THREE.MeshStandardMaterial({
      map: runoffTex, bumpMap: ctx.asphaltBump, bumpScale: 0.02,
      roughness: 0.86, metalness: 0.03, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -0.8, polygonOffsetUnits: -1.6,
    }), scale));
    rm.receiveShadow = true;
    rm.renderOrder = 8;
    group.add(rm);
  }
  if (runoffSkirtGeos.length) {
    const skMat = createTransitionSkirtMaterial(runoffTex || createRunoffTexture(theme.runoff, 47), ctx.asphaltBump, 0xffffff, scale);
    const sm = new THREE.Mesh(mergeGeos(runoffSkirtGeos), skMat);
    sm.receiveShadow = true;
    sm.renderOrder = 8.5;
    sm.userData.transitionSkirt = 'runoff';
    group.add(sm);
  }

  if (!isOval && !isStreet && !hasEnoughOsmGravel && G.gravelSide) {
    const procGravel = [];
    for (const side of [-1, 1]) {
      const ok = gravelActive[String(side)];
      for (let i = 0; i < N; i++) {
        if (G.gravelSide[i] !== side || profile.inPitCorridor(i * G.ds, side, 10)) continue;
        let clear = true;
        for (const dm of [side * G.hw * 1.45, side * G.hw * 2.2, side * G.hw * 3.0]) {
          const mx = G.cx[i] + G.nx[i] * dm, my = G.cy[i] + G.ny[i] * dm;
          if (clearance.pitClearance(mx, my) < 2.0 || clearance.otherTrackClearance(mx, my, i) < 1.8) { clear = false; break; }
        }
        if (clear) ok[i] = 1;
      }
      let i = 0;
      while (i < N) {
        if (!ok[i]) { i++; continue; }
        const lP = [], rP = [], ys = [];
        const inM = [], outM = [];
        let j = i;
        while (j < N && ok[j]) j++;
        const endK = Math.min(VN - 1, j * sub - 1);
        for (let k = i * sub; k <= endK; k++) {
          const vi = k % VN;
          const ix = vTrack.cx[vi] + vTrack.nx[vi] * side * (G.hw * 1.45), iy = vTrack.cy[vi] + vTrack.ny[vi] * side * (G.hw * 1.45);
          const ox = vTrack.cx[vi] + vTrack.nx[vi] * side * (G.hw * 3.0), oy = vTrack.cy[vi] + vTrack.ny[vi] * side * (G.hw * 3.0);
          inM.push([ix, iy]); outM.push([ox, oy]);
          const pIn = toWorld(ix, iy);
          const pOut = toWorld(ox, oy);
          if (side > 0) { lP.push(pIn); rP.push(pOut); } else { lP.push(pOut); rP.push(pIn); }
          ys.push(profile.elevAt(vTrack.s[vi]));
        }
        if (lP.length >= 2) {
          const gg = buildFlatRibbonGeo(lP, rP, k => ys[k], k => ys[k], false, 14 * scale);
          if (gg) procGravel.push(gg);
          if (osmExcludePolys) {
            const outer = [...inM, ...outM.reverse()];
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const [px, py] of outer) {
              if (px < minX) minX = px; if (px > maxX) maxX = px;
              if (py < minY) minY = py; if (py > maxY) maxY = py;
            }
            osmExcludePolys.push({ bbox: { minX, minY, maxX, maxY }, outer, holes: null });
          }
        }
        i = j;
      }
    }
    if (procGravel.length) addMergedGround(group, procGravel, getGravelMat, 5);
  }

  return { kerbActive, kerbOuterExtra, runoffActive, gravelActive };
}

// Bake a lightweight static 1-channel grass-exclusion mask (255 = grass allowed, 0 = excluded) once at track build
// so seamless shell grass covers all visible green terrain with zero grass poking through tarmac, kerbs, pit lane,
// gravel traps, runoff, water, buildings, service roads, or overlapping the near-track deformable verge interior.
function bakeStaticGrassMask(ctx, surfaceFlags, osmExcludePolys, osmBuildingsBox, vergeSpans) {
  const { G, vTrack, N, isOval, envCache, grassUniforms } = ctx;
  const VN = vTrack.N, sub = vTrack.sub;
  const { kerbOuterExtra, runoffActive, gravelActive } = surfaceFlags;
  const MASK_SIZE = 512;
  const [x0, y0, x1, y1] = G.bounds;
  const pad = Math.max(80, G.hw * 6);
  const cx0 = (x0 + x1) * 0.5;
  const cy0 = (y0 + y1) * 0.5;
  const spanX = Math.max(1, (x1 - x0) + pad * 2);
  const spanY = Math.max(1, (y1 - y0) + pad * 2);
  const invSpanX = 1 / spanX;
  const invSpanY = 1 / spanY;
  const mask = new Uint8Array(MASK_SIZE * MASK_SIZE);
  mask.fill(255);

  const stampDisc = (mx, my, radM, val = 0, featherM = 0) => {
    const u = (mx - cx0) * invSpanX + 0.5;
    const v = (my - cy0) * invSpanY + 0.5;
    const outerM = radM + featherM;
    const rx = Math.max(0.8, outerM * invSpanX * MASK_SIZE);
    const ry = Math.max(0.8, outerM * invSpanY * MASK_SIZE);
    const fx = u * MASK_SIZE;
    const fy = v * MASK_SIZE;
    const ix0 = Math.max(0, Math.floor(fx - rx));
    const ix1 = Math.min(MASK_SIZE - 1, Math.ceil(fx + rx));
    const iy0 = Math.max(0, Math.floor(fy - ry));
    const iy1 = Math.min(MASK_SIZE - 1, Math.ceil(fy + ry));
    if (ix0 > ix1 || iy0 > iy1) return;
    const invOuter2 = 1 / Math.max(1e-4, outerM * outerM);
    for (let iy = iy0; iy <= iy1; iy++) {
      const py = ((iy + 0.5) / MASK_SIZE - 0.5) * spanY + cy0;
      const dy = py - my;
      const dy2 = dy * dy;
      const row = iy * MASK_SIZE;
      for (let ix = ix0; ix <= ix1; ix++) {
        const px = ((ix + 0.5) / MASK_SIZE - 0.5) * spanX + cx0;
        const dx = px - mx;
        const d2 = dx * dx + dy2;
        if (d2 * invOuter2 >= 1) continue;
        let next = val;
        if (featherM > 0) {
          const dist = Math.sqrt(d2);
          if (dist > radM) {
            const t = Math.min(1, (dist - radM) / featherM);
            next = Math.round(val + (255 - val) * t);
          }
        }
        const idx = row + ix;
        if (next < mask[idx]) mask[idx] = next;
      }
    }
  };

  // 1. Exclude main track tarmac, kerbs, runoff, gravel traps, and deformable verge interior (feathering out at d3..d4)
  for (let vi = 0; vi < VN; vi++) {
    const nodeI = Math.floor(vi / sub) % N;
    const cx = vTrack.cx[vi], cy = vTrack.cy[vi], nx = vTrack.nx[vi], ny = vTrack.ny[vi];
    // Core asphalt corridor
    stampDisc(cx, cy, G.hw + 0.9, 0, 0.8);
    for (const side of [-1, 1]) {
      const key = String(side);
      const isOvalOuter = isOval && side !== G.pitSide;
      const wallDist = side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi];
      const kEx = (!isOvalOuter && !runoffActive[key][nodeI]) ? kerbOuterExtra[key][vi] : 0;
      let exOut = G.hw + kEx + 0.85;
      if (isOvalOuter) exOut = Math.max(exOut, wallDist + 0.8);
      if (runoffActive[key][nodeI]) exOut = Math.max(exOut, G.hw * 2.15 + 0.9);
      if (gravelActive[key][nodeI]) exOut = Math.max(exOut, wallDist + 1.2);

      // Stamp lateral strips across non-grass zones
      for (let d = G.hw; d <= exOut; d += 2.2) {
        stampDisc(cx + nx * side * d, cy + ny * side * d, 1.6, 0, 0.8);
      }

      // Exclude deformable verge interior (up to d3) and feather smoothly to 255 across d3..d4 so global shells hand off seamlessly
      const vSpan = vergeSpans[key]?.[vi];
      if (vSpan) {
        const { dInner, dMid, dOuter } = vSpan;
        const feather = Math.max(1.2, dOuter - dMid);
        for (let d = dInner; d <= dMid; d += 2.4) {
          stampDisc(cx + nx * side * d, cy + ny * side * d, 1.6, 0, feather);
        }
      }
    }
  }

  // 2. Exclude pit lane and pit apron
  if (G.pit) {
    const pit = G.pit;
    const sStart = pit.entryStartS - 8;
    const sEnd = pit.exitEndS + 8;
    const pitHalfW = (pit.halfW || 4) + 1.8;
    for (let sRel = sStart; sRel <= sEnd; sRel += 2.5) {
      const sNorm = ((sRel % G.L) + G.L) % G.L;
      const pCenter = pose(G, sNorm, pit.laneD);
      stampDisc(pCenter.x, pCenter.y, pitHalfW, 0, 1.0);
      // Apron between track edge and pit lane
      const dMidPit = (pit.side * G.hw + pit.laneD) * 0.5;
      const pApron = pose(G, sNorm, dMidPit);
      stampDisc(pApron.x, pApron.y, Math.abs(pit.laneD - pit.side * G.hw) * 0.5 + 1.2, 0, 0.8);
    }
  }

  // 3. Exclude OSM non-grass polygons (water, gravel, asphalt_paddock, Monaco harbor)
  if (osmExcludePolys && osmExcludePolys.length) {
    for (let p = 0; p < osmExcludePolys.length; p++) {
      const poly = osmExcludePolys[p];
      const b = poly.bbox;
      const ix0 = Math.max(0, Math.floor(((b.minX - cx0) * invSpanX + 0.5) * MASK_SIZE));
      const ix1 = Math.min(MASK_SIZE - 1, Math.ceil(((b.maxX - cx0) * invSpanX + 0.5) * MASK_SIZE));
      const iy0 = Math.max(0, Math.floor(((b.minY - cy0) * invSpanY + 0.5) * MASK_SIZE));
      const iy1 = Math.min(MASK_SIZE - 1, Math.ceil(((b.maxY - cy0) * invSpanY + 0.5) * MASK_SIZE));
      for (let iy = iy0; iy <= iy1; iy++) {
        const py = ((iy + 0.5) / MASK_SIZE - 0.5) * spanY + cy0;
        const row = iy * MASK_SIZE;
        for (let ix = ix0; ix <= ix1; ix++) {
          if (mask[row + ix] === 0) continue;
          const px = ((ix + 0.5) / MASK_SIZE - 0.5) * spanX + cx0;
          if (inPoly(px, py, poly.outer, poly.holes)) mask[row + ix] = 0;
        }
      }
    }
  }

  // 4. Exclude OSM buildings and service roads
  if (osmBuildingsBox && osmBuildingsBox.length) {
    for (let i = 0; i < osmBuildingsBox.length; i++) {
      const b = osmBuildingsBox[i];
      const ix0 = Math.max(0, Math.floor(((b.minX - 0.5 - cx0) * invSpanX + 0.5) * MASK_SIZE));
      const ix1 = Math.min(MASK_SIZE - 1, Math.ceil(((b.maxX + 0.5 - cx0) * invSpanX + 0.5) * MASK_SIZE));
      const iy0 = Math.max(0, Math.floor(((b.minY - 0.5 - cy0) * invSpanY + 0.5) * MASK_SIZE));
      const iy1 = Math.min(MASK_SIZE - 1, Math.ceil(((b.maxY + 0.5 - cy0) * invSpanY + 0.5) * MASK_SIZE));
      for (let iy = iy0; iy <= iy1; iy++) {
        const row = iy * MASK_SIZE;
        for (let ix = ix0; ix <= ix1; ix++) mask[row + ix] = 0;
      }
    }
  }
  if (envCache && envCache.length) {
    for (let i = 0; i < envCache.length; i++) {
      const item = envCache[i];
      if (item.kind !== 'service_road' || !item.f?.line || item.f.line.length < 2) continue;
      const line = item.f.line;
      for (let k = 0; k < line.length - 1; k++) {
        const a = line[k], b = line[k + 1];
        const segL = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const steps = Math.max(1, Math.ceil(segL / 2.5));
        for (let s = 0; s <= steps; s++) {
          const f = s / steps;
          stampDisc(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, 2.6, 0, 0.8);
        }
      }
    }
  }

  setGrassMask(grassUniforms, mask, MASK_SIZE, spanX, spanY);
  return { size: MASK_SIZE, spanX, spanY, mask };
}

// Ragged asphalt-to-grass transition skirts, near-track deformable shell-textured verges, and seamless global shell grass.
function buildTrackVergesAndGrass(ctx, surfaceFlags, osmExcludePolys, osmBuildingsBox) {
  const { G, toWorld, scale, group, theme, N, vTrack, isOval, isStreet, profile, clearance, asphaltMap, asphaltBump, grassBump, grassUniforms } = ctx;
  if (isStreet) return;
  const VN = vTrack.N, sub = vTrack.sub;
  const { kerbActive, kerbOuterExtra, runoffActive, gravelActive } = surfaceFlags;
  const dMax = surfaceDeformDMax(G);
  const invL = 1 / Math.max(1, G.L);
  const inv2DMax = 1 / (2 * dMax);

  const underKerbGeos = [];
  const trackSkirtGeos = [];
  const grassVergeGeos = [];
  const vergeSpans = { '-1': new Array(VN), '1': new Array(VN) };
  const skirtW = 0.48;
  const sides = [-1, 1];

  const inExcludedPoly = makePolyTester(osmExcludePolys);
  const isGrassBlocked = (mx, my, nodeIdx) => (
    clearance.pitClearance(mx, my) < 0.7 ||
    clearance.otherTrackClearance(mx, my, nodeIdx) < 0.7 ||
    inExcludedPoly(mx, my)
  );

  for (const side of sides) {
    const kAct = kerbActive[String(side)];
    const kExtra = kerbOuterExtra[String(side)];
    const rAct = runoffActive[String(side)];
    const gAct = gravelActive[String(side)];
    const isOvalOuter = isOval && side !== G.pitSide;

    // 1. Narrow tarmac strip under kerbs + ragged 0.48m transition skirt along non-runoff track borders
    // (Ovals have concrete outer wall flush with the banked outside, so only the inner oval apron gets a skirt.)
    let i = 0;
    while (!isOvalOuter && i < VN) {
      const nodeI = Math.floor(i / sub) % N;
      const inPit = profile.inPitCorridor(vTrack.s[i], side, 2);
      if (inPit || rAct[nodeI]) { i++; continue; }
      const skL = [], skR = [], skY = [];
      const ukL = [], ukR = [], ukY = [];
      let j = i;
      while (j < VN) {
        const nj = Math.floor(j / sub) % N;
        if (profile.inPitCorridor(vTrack.s[j], side, 2) || rAct[nj]) break;
        const extra = kExtra[j];
        const dIn = G.hw + extra;
        const dOut = dIn + skirtW;
        const mxOut = vTrack.cx[j] + vTrack.nx[j] * side * dOut;
        const myOut = vTrack.cy[j] + vTrack.ny[j] * side * dOut;
        if (clearance.pitClearance(mxOut, myOut) <= 0.15 || clearance.otherTrackClearance(mxOut, myOut, nj) <= 0.15) break;
        const pIn = toWorld(vTrack.cx[j] + vTrack.nx[j] * side * dIn, vTrack.cy[j] + vTrack.ny[j] * side * dIn);
        const pOut = toWorld(mxOut, myOut);
        if (side > 0) { skL.push(pIn); skR.push(pOut); } else { skL.push(pOut); skR.push(pIn); }
        skY.push(profile.surfaceYAt(vTrack.s[j], side * G.hw));

        if (extra > 0.05) {
          const uIn = toWorld(vTrack.cx[j] + vTrack.nx[j] * side * G.hw, vTrack.cy[j] + vTrack.ny[j] * side * G.hw);
          const uOut = toWorld(vTrack.cx[j] + vTrack.nx[j] * side * (G.hw + extra + 0.03), vTrack.cy[j] + vTrack.ny[j] * side * (G.hw + extra + 0.03));
          if (side > 0) { ukL.push(uIn); ukR.push(uOut); } else { ukL.push(uOut); ukR.push(uIn); }
          ukY.push(profile.surfaceYAt(vTrack.s[j], side * G.hw));
        } else if (ukL.length >= 2) {
          const ug = buildFlatRibbonGeo(ukL, ukR, k => ukY[k], k => ukY[k], false, 10 * scale);
          if (ug) underKerbGeos.push(ug);
          ukL.length = 0; ukR.length = 0; ukY.length = 0;
        } else {
          ukL.length = 0; ukR.length = 0; ukY.length = 0;
        }
        j++;
      }
      if (ukL.length >= 2) {
        const ug = buildFlatRibbonGeo(ukL, ukR, k => ukY[k], k => ukY[k], false, 10 * scale);
        if (ug) underKerbGeos.push(ug);
      }
      if (skL.length >= 2) {
        const closed = i === 0 && j === VN;
        const sg = buildSkirtRibbonGeo(skL, skR, k => skY[k], k => skY[k], side > 0 ? 1 : 0, side > 0 ? 0 : 1, closed, 10 * scale);
        if (sg) trackSkirtGeos.push(sg);
      }
      i = j > i ? j : i + 1;
    }

    // 2. Near-track grass verge ribbon extending 12-15cm underneath asphalt/runoff skirts with tapered stray border tufts
    let gRows = [];
    const flushGrass = (closed = false) => {
      if (gRows.length >= 2) {
        const gg = buildGrassVergeGeo(gRows, closed, 44 * scale);
        if (gg) grassVergeGeos.push(gg);
      }
      gRows = [];
    };
    let allValid = true;
    let prevHasR = null;
    for (let vi = 0; vi < VN; vi++) {
      const nodeI = Math.floor(vi / sub) % N;
      const elev = profile.elevAt(vTrack.s[vi]);
      if (elev > 0.03 || profile.inPitCorridor(vTrack.s[vi], side, 2) || gAct[nodeI]) {
        allValid = false;
        prevHasR = null;
        flushGrass(false);
        continue;
      }
      const hasR = !isOvalOuter && !!rAct[nodeI];
      if (prevHasR !== null && hasR !== prevHasR) {
        allValid = false;
        flushGrass(false);
      }
      prevHasR = hasR;
      const kEx = (!isOvalOuter && !hasR) ? kExtra[vi] : 0;
      const wallDist = side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi];
      const dBorder = isOvalOuter ? (wallDist + 0.30) : hasR ? (G.hw * 2.15) : (G.hw + kEx);
      const skW = isOvalOuter ? 0.28 : hasR ? 0.50 : skirtW;
      const yBorder = (isOvalOuter || hasR) ? elev : profile.surfaceYAt(vTrack.s[vi], side * G.hw);
      const cx = vTrack.cx[vi], cy = vTrack.cy[vi], nx = vTrack.nx[vi], ny = vTrack.ny[vi];

      // Check that the near-border grass strip itself is clear of gravel, water, paddock, pit lane, and other track loops
      const checkD = dBorder + skW + 0.35;
      if (
        isGrassBlocked(cx + nx * side * checkD, cy + ny * side * checkD, nodeI) ||
        isGrassBlocked(cx + nx * side * (checkD + 0.6), cy + ny * side * (checkD + 0.6), nodeI)
      ) {
        allValid = false;
        flushGrass(false);
        continue;
      }

      // Probe outward in fine steps so verge grass never overhangs gravel, water, paddock, or adjacent track loops
      const sk = G.signedK?.[nodeI] ?? 0;
      let rInsideLim = Infinity;
      if (side * sk > 1e-4) rInsideLim = Math.max(dBorder + skW + 0.8, (1 / Math.abs(sk)) * 0.85);
      const maxOut = Math.min(rInsideLim, dBorder + 20, Math.max(wallDist + 10, dBorder + 12));
      let dOut = Math.min(maxOut, dBorder + skW + 0.6);
      for (let stepD = dBorder + skW + 1.2; stepD <= maxOut + 1e-4; stepD += 1.2) {
        const dTry = Math.min(maxOut, stepD);
        const px = cx + nx * side * (dTry + 0.6), py = cy + ny * side * (dTry + 0.6);
        if (isGrassBlocked(px, py, nodeI)) break;
        dOut = dTry;
      }

      // Subdivided deformable verge corridor: ~0.45-0.60m spacing across the first ~9m outside d0,
      // stepping coarser out to dOut, with aEdgeTaper=0 at both tarmac/kerb and outer boundaries.
      const { ds, tapers: tapersRaw, dInner, dMid, dOuter } = computeVergeColumns(dBorder, skW, dOut);
      const nCols = ds.length;
      const uTrack = vTrack.s[vi] * invL;
      vergeSpans[String(side)][vi] = { dInner, dMid, dOuter };

      const pts = [], ys = [], taper = [], sd = [];
      if (side > 0) {
        for (let c = 0; c < nCols; c++) {
          pts.push(toWorld(cx + nx * ds[c], cy + ny * ds[c]));
          ys.push(yBorder);
          taper.push(tapersRaw[c]);
          sd.push([uTrack, (ds[c] + dMax) * inv2DMax]);
        }
      } else {
        for (let c = nCols - 1; c >= 0; c--) {
          pts.push(toWorld(cx - nx * ds[c], cy - ny * ds[c]));
          ys.push(yBorder);
          taper.push(tapersRaw[c]);
          sd.push([uTrack, (-ds[c] + dMax) * inv2DMax]);
        }
      }
      gRows.push({ pts, ys, taper, sd });
    }
    flushGrass(allValid && gRows.length === VN);
  }

  if (underKerbGeos.length) {
    const um = new THREE.Mesh(mergeGeos(underKerbGeos), enhanceRunoffMaterial(new THREE.MeshStandardMaterial({
      map: asphaltMap, bumpMap: asphaltBump, bumpScale: 0.02,
      color: 0x9aa0a8, roughness: 0.88, metalness: 0.03, depthWrite: false,
    }), scale));
    um.receiveShadow = true;
    um.renderOrder = 9;
    group.add(um);
  }
  if (trackSkirtGeos.length) {
    const skMat = createTransitionSkirtMaterial(asphaltMap, asphaltBump, 0x9aa0a8, scale);
    const sm = new THREE.Mesh(mergeGeos(trackSkirtGeos), skMat);
    sm.receiveShadow = true;
    sm.renderOrder = 11;
    sm.userData.transitionSkirt = 'asphalt';
    group.add(sm);
  }
  const osmGrassTex = createOsmGrassTexture(theme);
  if (grassVergeGeos.length) {
    const mergedVerge = mergeGeos(grassVergeGeos);
    if (mergedVerge) {
      const vergeBaseMat = new THREE.MeshStandardMaterial({
        map: osmGrassTex, bumpMap: grassBump, bumpScale: 0.035,
        roughness: 0.95, metalness: 0.0, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -0.3, polygonOffsetUnits: -0.6,
      });
      addGrassShellMeshes(group, mergedVerge, vergeBaseMat, grassUniforms, GRASS_SHELL_HEIGHT_M * scale, 2.4, true, { useTrackSD: true, useGrassMask: false });
    }
  }

  // Bake static 1-channel grass-exclusion mask once at track build and attach seamless global shell grass
  // across all visible green ground (masked strictly out of tarmac, kerbs, pit lane, gravel, runoff, water, buildings).
  bakeStaticGrassMask(ctx, surfaceFlags, osmExcludePolys, osmBuildingsBox, vergeSpans);
  const globalShellGeo = new THREE.PlaneGeometry(2400, 2400);
  globalShellGeo.rotateX(-Math.PI / 2);
  const globalShellMat = new THREE.MeshStandardMaterial({
    map: ctx.groundMap || osmGrassTex, roughness: 0.95, metalness: 0.0,
  });
  addGrassShellMeshes(group, globalShellGeo, globalShellMat, grassUniforms, GRASS_SHELL_HEIGHT_M * scale, 2.1, false, { useTrackSD: false, useGrassMask: true, skipBase: true });
}

function buildSafetyBarriers(ctx, osmBarrierGeos) {
  const { G, toWorld, scale, group, theme, N, vTrack, isOval, isStreet, profile, clearance } = ctx;
  const VN = vTrack.N, sub = vTrack.sub;
  const trackWallGeos = [];
  const barrierRuns = [];
  const wallH = Math.max(0.12, (isOval ? 1.45 : 1.15) * scale), wallThick = Math.max(0.035, 0.36 * scale);
  const wallHalfThickM = 0.5 * wallThick / scale;
  const barrierColW = new THREE.Color(theme.barrier || '#edf0f4'), barrierColR = new THREE.Color(theme.kerbA || '#d93832');

  const wallScuffAt = (vi, side) => {
    const kIdx = Math.floor(vi / sub) % N;
    const outsideSide = (G.signedK?.[kIdx] ?? 0) >= 0 ? -1 : 1;
    const cn = vTrack.cn[vi] || 0;
    if (isOval) return side === -G.pitSide ? (0.35 + 0.65 * Math.min(1, cn * 1.5)) : 0.18;
    return side === outsideSide ? (0.28 + 0.72 * Math.min(1, cn * 1.4)) : (0.18 + 0.22 * cn);
  };

  const pushWallRun = (pts, ys, colB, stripeLen, closed, side) => {
    if (pts.length < 2) return;
    const unf = unfoldOffsetPolyline(pts, ys, closed);
    const sm = smoothAcuteCorners(unf.pts, unf.ys, closed, Math.max(wallThick * 2.5, 1.4 * scale));
    if (sm.pts.length < 2) return;
    const g = buildWallRibbonGeo(sm.pts, k => sm.ys[k], wallH, wallThick, barrierColW, colB, stripeLen, closed, scale, null, true);
    if (g) trackWallGeos.push(g);
    barrierRuns.push({ pts: sm.pts, ys: sm.ys, closed, side });
  };

  const addTrackSideWalls = (side, condFn, closedLoop = false) => {
    if (closedLoop) {
      const pts = [], ys = [];
      for (let vi = 0; vi < VN; vi++) {
        const dM = side * ((side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi]) + wallHalfThickM);
        const wx = vTrack.cx[vi] + vTrack.nx[vi] * dM;
        const wy = vTrack.cy[vi] + vTrack.ny[vi] * dM;
        if (clearance.asphaltClearance(wx, wy) <= 0.25) continue;
        const w = toWorld(wx, wy);
        pts.push({ x: w.x, z: w.z, m: wallScuffAt(vi, side) });
        ys.push(profile.surfaceYAt(vTrack.s[vi], side * G.hw));
      }
      pushWallRun(pts, ys, null, 0, true, side);
      return;
    }
    let i = 0;
    while (i < N) {
      if (!condFn(i)) { i++; continue; }
      let pts = [], ys = [];
      let j = i;
      while (j < N && condFn(j)) j++;
      const endK = Math.min(VN - 1, j * sub - 1);
      const flush = () => {
        pushWallRun(pts, ys, isStreet ? barrierColR : null, isStreet ? Math.max(0.5, 8 * scale) : 0, false, side);
        pts = []; ys = [];
      };
      for (let k = i * sub; k <= endK; k++) {
        const vi = k % VN;
        const dM = side * ((side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi]) + wallHalfThickM);
        const wx = vTrack.cx[vi] + vTrack.nx[vi] * dM;
        const wy = vTrack.cy[vi] + vTrack.ny[vi] * dM;
        if (clearance.pitClearance(wx, wy) <= 1.4 || clearance.asphaltClearance(wx, wy) <= 0.25) {
          flush();
          continue;
        }
        const w = toWorld(wx, wy);
        pts.push({ x: w.x, z: w.z, m: wallScuffAt(vi, side) });
        ys.push(profile.surfaceYAt(vTrack.s[vi], side * G.hw));
      }
      flush();
      i = j;
    }
  };

  if (isOval) {
    addTrackSideWalls(-G.pitSide, () => true, true);
  } else if (isStreet) {
    addTrackSideWalls(-G.pitSide, () => true, true);
    addTrackSideWalls(G.pitSide, i => !profile.inPitCorridor(i * G.ds, G.pitSide, 6), false);
  } else {
    for (const side of [-1, 1]) {
      addTrackSideWalls(side, i => {
        if (profile.elevAt(i * G.ds) > 0.04) return false;
        if (G.wallFromOsm && (G.wallFromOsm[i] & (side > 0 ? 1 : 2))) return false;
        return !profile.inPitCorridor(i * G.ds, side, 10);
      }, false);
    }
  }

  const allWallGeos = [...osmBarrierGeos, ...trackWallGeos];
  if (allWallGeos.length) {
    const wallMat = enhanceBarrierMaterial(makeStdMat(0xffffff, 0.90, 0.02, { vertexColors: true }), scale, isOval ? 1.45 : 1.15);
    const walls = setShadow(new THREE.Mesh(mergeGeos(allWallGeos), wallMat), true, true);
    ctx.markOccluder(walls, true);
    group.add(walls);
  }
  return barrierRuns;
}

// One instanced batch for barrier mounts and braced camera platforms.
function buildCameraPosts({ G, group, scale, profile, toWorld, markOccluder }) {
  const sites = tracksideSectors(G);
  const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
    makeStdMat(0x77818c, .6, .45), sites.length * 10);
  posts.name = 'Broadcast camera supports';
  const part = new THREE.Object3D();
  let n = 0;
  for (const { s, d, height } of sites) {
    const p = pose(G, s, d), w = toWorld(p.x, p.y);
    const top = profile.surfaceYAt(s, d) + height * scale;
    const base = -.02; // Ground plane, including beneath banked turns.
    const deck = height >= 6 ? top - 1.55 * scale : base;
    function beam(x, y, z, width, h, depth, tilt = 0) {
      part.position.set(w.x + x * scale, y, w.z + z * scale);
      part.scale.set(width * scale, h, depth * scale);
      part.rotation.z = tilt;
      part.updateMatrix();
      posts.setMatrixAt(n++, part.matrix);
    }
    beam(0, (top + deck) / 2, 0, .14, top - deck, .14);
    if (height < 6) continue;
    beam(0, deck, 0, 1.8, .16 * scale, 1.8);
    const h = deck - base, mid = (deck + base) / 2;
    for (const z of [-.72, .72]) for (const x of [-.72, .72]) {
      beam(x, mid, z, .10, h, .10);
      beam(0, mid, z, .07, Math.hypot(h, 2 * x * scale), .07, Math.atan2(2 * x * scale, h));
    }
  }
  posts.count = n;
  markOccluder(posts);
  group.add(posts);
}

// One batch of poles and one rippling cloth mesh for the whole circuit.
function buildTrackFlags(ctx, buildings) {
  const { G, group, vTrack: v, profile, scale, clearance, toWorld } = ctx;
  const sites = [], count = Math.min(90, Math.ceil(G.L / 64));
  for (let k = 0; k < count; k++) {
    const i = Math.floor(k * v.N / count);
    const side = (k % 3 === 2 ? 1 : -1) * G.pitSide;
    if (profile.inPitCorridor(v.s[i], side, 6)) continue;
    const d = side * ((side > 0 ? v.wallPos[i] : v.wallNeg[i]) + 1.2);
    const x = v.cx[i] + v.nx[i] * d, y = v.cy[i] + v.ny[i] * d;
    if (clearance.asphaltClearance(x, y) < 1 || overlapsBuildings(buildings, x, y, 0.6)) continue;
    const w = toWorld(x, y);
    ctx.lightRoad(i, side);
    sites.push({ s: v.s[i], x: w.x, z: w.z, y: profile.surfaceYAt(v.s[i], side * G.hw), dx: -v.ny[i], dz: v.nx[i] });
  }
  if (!sites.length) return null;
  const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09 * scale, 0.12 * scale, 5 * scale, 5),
    new THREE.MeshBasicMaterial({ color: 0xc9cdd2 }), sites.length);
  const panels = new THREE.InstancedMesh(new THREE.BoxGeometry(0.18 * scale, 0.78 * scale, 1.45 * scale),
    new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), sites.length);
  panels.name = 'Caution panels';
  const lamps = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6 * scale, 0.38 * scale, 0.65 * scale), ctx.lampMat, sites.length);
  const dark = new THREE.Color(0x161e27), amber = new THREE.Color(0xffc400);
  const pos = [], colors = [], indices = [], pole = new THREE.Object3D();
  const palette = [0xec342b, 0x1361bd, 0x121c31, 0x038672];
  for (const [k, site] of sites.entries()) {
    pole.position.set(site.x, site.y + 2.5 * scale, site.z);
    pole.updateMatrix();
    poles.setMatrixAt(k, pole.matrix);
    pole.rotation.y = -Math.atan2(site.dz, site.dx);
    pole.position.y = site.y + 2.75 * scale;
    pole.updateMatrix();
    panels.setMatrixAt(k, pole.matrix);
    panels.setColorAt(k, dark);
    pole.position.y = site.y + 5.25 * scale;
    pole.updateMatrix();
    lamps.setMatrixAt(k, pole.matrix);
    for (let j = 0; j < 8; j++) {
      const n = pos.length / 3;
      const col = new THREE.Color(j === 2 || j === 3 ? 0xfff8e9 : palette[k % palette.length]);
      for (let corner = 0; corner < 4; corner++) {
        pos.push(0, 0, 0);
        colors.push(col.r, col.g, col.b);
      }
      indices.push(n, n + 1, n + 2, n + 2, n + 1, n + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  const vertices = new THREE.Float32BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', vertices);
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  const cloth = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  cloth.name = 'Trackside flags';
  ctx.markOccluder(poles, true);
  ctx.markOccluder(cloth, true);
  group.add(poles, cloth, panels, lamps);
  let yellow = false;
  const caution = new THREE.Color(0xffcf00);
  return (time, neutralized, zones) => {
    const flash = time * 3 % 1 < 0.56;
    for (let i = 0; i < sites.length; i++) {
      const site = sites[i];
      const on = flash && (neutralized || !!zones?.some(zone => {
        const ds = (zone.s - site.s + 1.5 * G.L) % G.L - 0.5 * G.L;
        return ds >= -(zone.lenHalf || 8) && ds <= Math.max(zone.r || 0, G.L / count);
      }));
      if (site.on === on) continue;
      site.on = on;
      panels.setColorAt(i, on ? amber : dark);
      panels.instanceColor.needsUpdate = true;
    }
    if (yellow !== neutralized) {
      yellow = neutralized;
      const attr = geo.getAttribute('color');
      if (yellow) {
        for (let i = 0; i < attr.count; i++) attr.setXYZ(i, caution.r, caution.g, caution.b);
      } else attr.array.set(colors);
      attr.needsUpdate = true;
    }
    for (let k = 0; k < sites.length; k++) {
      const { x, y, z, dx, dz } = sites[k];
      for (let j = 0; j <= 8; j++) {
        const u = j / 8, wave = Math.sin(time * 6 - u * 7 + k * 1.7) * u;
        const along = 3.6 * u * scale, across = 0.48 * wave * scale;
        const px = x + dx * along - dz * across, pz = z + dz * along + dx * across;
        const top = y + (4.95 - 0.3 * u + 0.22 * wave) * scale;
        // Duplicate seams so the stripe has sharp edges.
        const n = k * 32 + j * 4;
        for (let i = j ? n - 2 : n; i <= (j === 8 ? n - 2 : n); i += 2) {
          vertices.setXYZ(i, px, top, pz);
          vertices.setXYZ(i + 1, px - dz * scale, top - 1.7 * scale, pz + dx * scale);
        }
      }
    }
    vertices.needsUpdate = true;
  };
}

function buildTrackFurniture(ctx, osmBuildingsBox, hasOsmGrandstands) {
  const { G, T, toWorld, scale, group, theme, art, hw, isStreet, profile, clearance, isCamForeground, whitePaintMat } = ctx;
  const sfPose = pose(G, 0, 0), sfWorld = toWorld(sfPose.x, sfPose.y), sfY = profile.surfaceYAt(0, 0);
  const sfGeo = new THREE.PlaneGeometry(Math.max(0.28, 2.2 * scale), hw * 1.96);
  sfGeo.rotateX(-Math.PI / 2);
  const sfStrip = new THREE.Mesh(sfGeo, new THREE.MeshStandardMaterial({
    map: createCheckerTexture(), roughness: 0.72, metalness: 0.04, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1.2, polygonOffsetUnits: -2.4,
  }));
  sfStrip.rotation.y = -sfPose.a;
  sfStrip.position.set(sfWorld.x, sfY + 0.0025, sfWorld.z);
  sfStrip.receiveShadow = true;
  sfStrip.renderOrder = 13;
  group.add(sfStrip);

  const gridGeos = [];
  const lineT = Math.max(0.025, 0.22 * scale), boxW = Math.max(0.16, 2.1 * scale), boxL = Math.max(0.22, 2.6 * scale);
  for (const gb of art.gridBoxes || []) {
    const q = pose(G, gb.s, gb.d), w = toWorld(q.x, q.y), gy = profile.surfaceYAt(gb.s, gb.d) + 0.002;
    const fb = new THREE.PlaneGeometry(lineT, boxW);
    fb.rotateX(-Math.PI / 2); fb.translate(boxL * 0.4, 0, 0); fb.rotateY(-q.a); fb.translate(w.x, gy, w.z);
    gridGeos.push(fb);
    for (const sgn of [-1, 1]) {
      const sb = new THREE.PlaneGeometry(boxL * 0.45, lineT);
      sb.rotateX(-Math.PI / 2); sb.translate(boxL * 0.18, 0, sgn * boxW * 0.5); sb.rotateY(-q.a); sb.translate(w.x, gy, w.z);
      gridGeos.push(sb);
    }
  }
  if (gridGeos.length) { const gm = new THREE.Mesh(mergeGeos(gridGeos), whitePaintMat); gm.receiveShadow = true; gm.renderOrder = 12; group.add(gm); }

  const secGeos = [];
  for (const secS of art.sectors || []) {
    const q = pose(G, secS, 0), w = toWorld(q.x, q.y);
    const sg = new THREE.PlaneGeometry(Math.max(0.05, 0.45 * scale), hw * 1.92);
    sg.rotateX(-Math.PI / 2); sg.rotateY(-q.a); sg.translate(w.x, profile.surfaceYAt(secS, 0) + 0.0025, w.z);
    secGeos.push(sg);
  }
  if (secGeos.length) {
    const sm = new THREE.Mesh(mergeGeos(secGeos), new THREE.MeshStandardMaterial({
      color: 0xf5c518, transparent: true, opacity: 0.65, roughness: 0.7, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1.2, polygonOffsetUnits: -2.4,
    }));
    sm.receiveShadow = true; sm.renderOrder = 13; group.add(sm);
  }

  if (T.drsZones && T.drsZones.length) {
    const drsGeos = [];
    for (const z of T.drsZones) {
      const q = pose(G, z.start * G.L, 0), w = toWorld(q.x, q.y);
      const dg = new THREE.PlaneGeometry(Math.max(0.08, 0.7 * scale), hw * 1.92);
      dg.rotateX(-Math.PI / 2); dg.rotateY(-q.a); dg.translate(w.x, profile.surfaceYAt(z.start * G.L, 0) + 0.0025, w.z);
      drsGeos.push(dg);
    }
    if (drsGeos.length) {
      const dm = new THREE.Mesh(mergeGeos(drsGeos), new THREE.MeshStandardMaterial({
        color: 0x35c27a, emissive: 0x1a6b42, emissiveIntensity: 0.35, roughness: 0.6, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -1.2, polygonOffsetUnits: -2.4,
      }));
      dm.receiveShadow = true; dm.renderOrder = 14; group.add(dm);
    }
  }

  const boardMatCache = new Map(), postMat = makeStdMat(0x2d333d, 0.6, 0.4);
  const bw = Math.max(0.18, 1.8 * scale), bh = Math.max(0.14, 1.35 * scale), postH = bh * 0.7;
  const boardsGroup = new THREE.Group();
  for (const bz of art.brakeZones || []) {
    for (const b of bz.boards || []) {
      const q = pose(G, b.s, b.side * (G.hw + 2.4)), w = toWorld(q.x, q.y), by = profile.surfaceYAt(b.s, b.side * G.hw);
      let bMat = boardMatCache.get(b.dist);
      if (!bMat) { bMat = makeStdMat(0xffffff, 0.55, 0.05, { map: createBrakeBoardTexture(b.dist) }); boardMatCache.set(b.dist, bMat); }
      const bg = new THREE.Group();
      const panel = setShadow(new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.02, 0.14 * scale), bh, bw), bMat));
      panel.position.y = postH + bh * 0.5;
      bg.add(panel);
      for (const sgn of [-0.34, 0.34]) {
        const post = setShadow(new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.018, 0.12 * scale), postH, Math.max(0.018, 0.12 * scale)), postMat));
        post.position.set(0, postH * 0.5, sgn * bw);
        bg.add(post);
      }
      bg.position.set(w.x, by, w.z); bg.rotation.y = -q.a; boardsGroup.add(bg);
    }
  }
  if (boardsGroup.children.length) {
    mergeStaticMeshes(boardsGroup);
    group.add(boardsGroup);
  }

  const gantryGroup = new THREE.Group();
  const gHeight = Math.max(0.85, 6.2 * scale), gSpan = hw * 2.45;
  const gBar = setShadow(new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.14, 1.2 * scale), Math.max(0.16, 1.15 * scale), gSpan), makeStdMat(0x181c24, 0.45, 0.3)));
  gBar.position.set(0, gHeight, 0); gantryGroup.add(gBar);
  addBox(gantryGroup, 1.35 * scale, 0.14 * scale, gSpan * 0.88, ctx.lampMat, 0, gHeight - Math.max(0.08, 0.575 * scale), 0);
  const gTrim = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.16, 1.3 * scale), Math.max(0.04, 0.25 * scale), gSpan * 1.01), makeStdMat(0xe3261b, 0.42, 0.18));
  gTrim.position.set(0, gHeight + Math.max(0.09, 0.62 * scale), 0); gantryGroup.add(gTrim);
  const postW = Math.max(0.08, 0.65 * scale), gSteelMat = makeStdMat(0x28313e, 0.38, 0.62);
  for (const sgn of [-1, 1]) {
    const post = setShadow(new THREE.Mesh(new THREE.BoxGeometry(postW, gHeight, postW), gSteelMat));
    post.position.set(0, gHeight * 0.5, sgn * gSpan * 0.49);
    gantryGroup.add(post);
  }
  const startLightMats = [], startLightPods = [], podGeo = new THREE.CylinderGeometry(Math.max(0.04, 0.32 * scale), Math.max(0.04, 0.32 * scale), Math.max(0.06, 0.4 * scale), 10);
  podGeo.rotateZ(Math.PI / 2);
  for (let i = 0; i < 5; i++) {
    const lMat = new THREE.MeshStandardMaterial({ color: 0x3b0d0d, emissive: 0xff2211, emissiveIntensity: 0.15, roughness: 0.25 });
    startLightMats.push(lMat);
    const pod = new THREE.Mesh(podGeo, lMat);
    pod.position.set(-Math.max(0.09, 0.68 * scale), gHeight - Math.max(0.04, 0.2 * scale), (i - 2) * (gSpan * 0.13));
    startLightPods.push(pod);
    gantryGroup.add(pod);
  }
  mergeStaticMeshes(gantryGroup, { skip: new Set(startLightPods) });
  gantryGroup.position.set(sfWorld.x, sfY, sfWorld.z); gantryGroup.rotation.y = -sfPose.a;
  ctx.markOccluder(gantryGroup);
  group.add(gantryGroup);

  const overlapsBuilding = (mx, my, padM) => overlapsBuildings(osmBuildingsBox, mx, my, padM);
  let fasciaInst = null;
  const gar = findFallbackGarage(G, clearance, overlapsBuilding);
  if (gar) {
    const gw = toWorld(gar.pose.x, gar.pose.y);
    const gLen = gar.lenM * scale, gDep = Math.max(0.6, gar.depM * scale), gH = Math.max(0.55, 5.0 * scale);
    const garGroup = new THREE.Group();
    addBox(garGroup, gLen, gH, gDep, makeStdMat(0x3a4350, 0.65, 0.18), 0, gH * 0.5, 0);
    addBox(garGroup, gLen * 1.03, gH * 0.14, gDep * 1.15, makeStdMat(0xe8ecf0, 0.52, 0.12), 0, gH * 1.02, -G.pit.side * gDep * 0.08);
    const bayMat = new THREE.MeshStandardMaterial({ color: 0xffe4a8, emissive: 0xffc864, emissiveIntensity: 1.65, roughness: 0.35 });
    ctx.bayMat = bayMat;
    const bayFaceZ = -G.pit.side * (gDep * 0.5 + 0.015);
    const baySlotW = gar.aligned
      ? Math.min(gLen / 10, Math.abs(((G.pit.stalls[1] ?? 0) - (G.pit.stalls[0] ?? 0)) * scale) || gLen / 10)
      : gLen / 10;
    const bayGeo = new THREE.BoxGeometry(baySlotW * 0.68, gH * 0.50, 0.04);
    const fasciaGeo = new THREE.BoxGeometry(baySlotW * 0.82, gH * 0.16, 0.06);
    fasciaInst = new THREE.InstancedMesh(fasciaGeo, makeStdMat(0xffffff, 0.45, 0.15), 10);
    const fDummy = new THREE.Object3D(), fCol = new THREE.Color();
    for (let b = 0; b < 10; b++) {
      const bayX = gar.aligned
        ? Math.max(-gLen * 0.46, Math.min(gLen * 0.46, (G.pit.stalls[b] ?? 0) * scale))
        : ((b + 0.5) / 10 - 0.5) * gLen * 0.90;
      const bay = new THREE.Mesh(bayGeo, bayMat);
      bay.position.set(bayX, gH * 0.27, bayFaceZ);
      garGroup.add(bay);
      fDummy.position.set(bayX, gH * 0.66, bayFaceZ);
      fDummy.updateMatrix();
      fasciaInst.setMatrixAt(b, fDummy.matrix);
      fasciaInst.setColorAt(b, fCol.set(LIV.open[b % LIV.open.length][0]));
    }
    if (fasciaInst.instanceColor) fasciaInst.instanceColor.needsUpdate = true;
    mergeStaticMeshes(garGroup);
    garGroup.add(fasciaInst);
    garGroup.position.set(gw.x, 0.02, gw.z); garGroup.rotation.y = -gar.pose.a; ctx.markOccluder(garGroup); group.add(garGroup);
  }

  if (!hasOsmGrandstands && !isStreet) {
    const gs = findFallbackGrandstand(G, clearance, overlapsBuilding);
    if (gs) {
      const gw = toWorld(gs.pose.x, gs.pose.y);
      const len = gs.lenM * scale, dep = Math.max(0.65, gs.depM * scale);
      const inFront = isCamForeground(gs.pose.x, gs.pose.y);
      const maxH = Math.max(0.45, Math.min(inFront ? 0.9 : 1.5, (inFront ? 4.4 : 6.0) * scale));
      const gsGroup = new THREE.Group(), gsBaseCol = new THREE.Color(theme.grandstand), backDir = -G.pit.side;
      for (let t = 0; t < 5; t++) {
        const f1 = (t + 1) / 5, th = maxH * (0.2 + 0.8 * f1), tz = backDir * (-0.5 + (t + 0.5) / 5) * dep;
        addBox(gsGroup, len, th, (dep / 5) * 1.02, makeStdMat(gsBaseCol.clone().multiplyScalar(0.84 + 0.16 * f1), 0.72, 0.1), 0, th * 0.5, tz);
      }
      addBox(gsGroup, len * 1.04, maxH * 0.09, dep * 0.75, makeStdMat(theme.grandstandRim, 0.55, 0.12), 0, maxH * 1.2, backDir * dep * 0.15);
      const gsPostMat = makeStdMat(0x525d6d, 0.6, 0.35);
      for (let p = 0; p < 5; p++) addBox(gsGroup, Math.max(0.06, 0.45 * scale), maxH * 1.2, Math.max(0.06, 0.45 * scale), gsPostMat, ((p / 4) - 0.5) * len * 0.92, maxH * 0.6, backDir * dep * 0.46);
      mergeStaticMeshes(gsGroup);
      gsGroup.position.set(gw.x, 0.02, gw.z); gsGroup.rotation.y = -gs.pose.a; ctx.markOccluder(gsGroup); group.add(gsGroup);
    }
  }

  return {
    setStartLights(count) {
      for (let i = 0; i < startLightMats.length; i++) {
        const on = i < count;
        startLightMats[i].color.setHex(on ? 0xff3b28 : 0x3b0d0d);
        startLightMats[i].emissiveIntensity = on ? 3.5 : 0.1;
      }
    },
    fasciaInst,
  };
}


export function buildTrackScene(G, T, toWorld, scale) {
  const group = new THREE.Group();
  const theme = themeFor(T);
  const envCache = buildEnvCache(T.env);
  const art = buildTrackArt(G, T);
  const profile = makeTrackProfile(G, T, scale);
  const clearance = makeTrackClearance(G);
  const isStreet = T.type === 'street';
  const CAM_HX = Math.sin(28 * Math.PI / 180), CAM_HZ = Math.cos(28 * Math.PI / 180);
  const isCamForeground = (mx, my) => {
    const nt = clearance.nearestTrack(mx, my);
    return nt.dist <= 65 && (mx - nt.tx) * CAM_HX + (my - nt.ty) * CAM_HZ > -3;
  };

  const { map: grassTex, bump: grassBump } = createGrassTextures(theme, isStreet);
  const groundTileM = isStreet ? 28 : 44;
  const groundRep = Math.max(18, Math.min(180, Math.round(2400 / (groundTileM * scale))));
  const groundMap = grassTex.clone();
  groundMap.needsUpdate = true;
  groundMap.userData = { shared: false };
  groundMap.repeat.set(groundRep, groundRep);
  const groundBump = grassBump.clone();
  groundBump.needsUpdate = true;
  groundBump.userData = { shared: false };
  groundBump.repeat.set(groundRep, groundRep);
  const vTrack = buildVisualTrackSamples(G, 2.0);
  const occGhost = createOccluderGhoster(buildTrackOccMask(G, vTrack, toWorld, scale), scale);
  const surfaceProfileName = isDeformableRoadSurface(T?.roadSurface) ? T.roadSurface : 'grass';
  const grassUniforms = createGrassSharedUniforms(scale, surfaceProfileName);

  const groundGeo = new THREE.PlaneGeometry(2400, 2400);
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = new THREE.MeshStandardMaterial({
    map: groundMap, bumpMap: groundBump, bumpScale: isStreet ? 0.02 : 0.04,
    roughness: 0.94, metalness: 0.02,
    polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4,
  });
  if (!isStreet) enhanceBaseGrassMaterial(groundMat, grassUniforms);
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.position.y = -0.02;
  ground.receiveShadow = true; ground.renderOrder = 0;
  ground.userData.surfaceLayer = 'ground';
  group.add(ground);
  const { map: asphaltMap, bump: asphaltBump } = createAsphaltTextures();
  let cachedGravelMat = null;
  const getGravelMat = () => cachedGravelMat || (cachedGravelMat = new THREE.MeshStandardMaterial({
    map: createGravelTexture(theme), bumpMap: grassBump, bumpScale: 0.035, roughness: 0.96, metalness: 0,
  }));
  const ctx = {
    G, T, toWorld, scale, group, theme, envCache, art,
    N: G.N, vTrack, hw: G.hw * scale,
    isStreet, isOval: T.type === 'oval', isMed: MED_IDS.has(T.id), isCoastal: COASTAL_IDS.has(T.id),
    profile, clearance, isCamForeground, markOccluder: occGhost.markOccluder,
    asphaltMap, asphaltBump, grassBump, groundMap, getGravelMat, grassUniforms,
    whitePaintMat: new THREE.MeshStandardMaterial({
      color: 0xf4f5f7, roughness: 0.72, metalness: 0.02, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1.0, polygonOffsetUnits: -2.0,
    }),
  };

  const { crowdTime, waterMat, osmBarrierGeos, osmBuildingsBox, osmExcludePolys, hasOsmGrandstands, treeList, hasEnoughOsmGravel } = buildOsmScenery(ctx);
  buildRoadSurface(ctx);
  const pitState = buildPitLane(ctx);
  const pitStalls = pitState.pitStalls;
  const surfaceFlags = buildKerbsAndRunoff(ctx, hasEnoughOsmGravel, osmExcludePolys);
  buildTrackVergesAndGrass(ctx, surfaceFlags, osmExcludePolys, osmBuildingsBox);
  const barrierRuns = buildSafetyBarriers(ctx, osmBarrierGeos);
  buildCameraPosts(ctx);
  ctx.lampMat = new THREE.MeshStandardMaterial({ color: 0xc4ccd4, emissive: 0xc4e2ff, emissiveIntensity: 0 });
  const updateFlags = buildTrackFlags(ctx, osmBuildingsBox);
  const { setStartLights, fasciaInst } = buildTrackFurniture(ctx, osmBuildingsBox, hasOsmGrandstands);
  buildTrees(ctx, treeList, osmBuildingsBox, osmExcludePolys);
  buildChaseScenery(ctx, osmBuildingsBox, barrierRuns);
  const updateYachts = buildMonacoHarbor(ctx, osmBuildingsBox);

  const _pitCol = new THREE.Color();
  const _pitDummy = new THREE.Object3D();
  _pitDummy.rotation.order = 'YXZ';

  function setPitTeams(cars) {
    if (!cars) return;
    let c1Dirty = false, c2Dirty = false, fasciaDirty = false;
    for (let slot = 0; slot < pitStalls.length; slot++) {
      const car = (Array.isArray(cars) ? cars.find(c => c && c.id === slot) : null) ?? cars[slot];
      if (!car) continue;
      const st = pitStalls[slot];
      if (car.c1) {
        _pitCol.set(car.c1);
        pitState.padInst.setColorAt(slot, _pitCol);
        pitState.lolliTrimInst.setColorAt(slot, _pitCol);
        for (let k = 0; k < st.crew.length; k++) pitState.crewTorsoInst.setColorAt(st.crew[k].idx, _pitCol);
        if (fasciaInst) { fasciaInst.setColorAt(slot, _pitCol); fasciaDirty = true; }
        c1Dirty = true;
      }
      if (car.c2) {
        _pitCol.set(car.c2);
        if (pitState.accentInst) pitState.accentInst.setColorAt(slot, _pitCol);
        for (let k = 0; k < st.crew.length; k++) pitState.crewHelmInst.setColorAt(st.crew[k].idx, _pitCol);
        st.lollipopDiscMat.color.set(car.c2);
        st.lollipopDiscMat.emissive.set(car.c2);
        c2Dirty = true;
      }
    }
    if (c1Dirty) {
      if (pitState.padInst.instanceColor) pitState.padInst.instanceColor.needsUpdate = true;
      if (pitState.lolliTrimInst.instanceColor) pitState.lolliTrimInst.instanceColor.needsUpdate = true;
      if (pitState.crewTorsoInst.instanceColor) pitState.crewTorsoInst.instanceColor.needsUpdate = true;
    }
    if (c2Dirty) {
      if (pitState.accentInst?.instanceColor) pitState.accentInst.instanceColor.needsUpdate = true;
      if (pitState.crewHelmInst.instanceColor) pitState.crewHelmInst.instanceColor.needsUpdate = true;
    }
    if (fasciaDirty && fasciaInst.instanceColor) fasciaInst.instanceColor.needsUpdate = true;
  }

  let lastCrewTime = null;
  function updatePitCrew(cars, timeSec = 0) {
    const dt = (lastCrewTime === null || timeSec < lastCrewTime) ? 0.05 : Math.max(0.016, Math.min(0.15, timeSec - lastCrewTime));
    lastCrewTime = timeSec;
    const pivotAlpha = 1 - Math.exp(-10 * dt);
    const crewAlpha = 1 - Math.exp(-14 * dt);
    const list = Array.isArray(cars) ? cars : [];
    let lolliDirty = false, crewDirty = false;

    for (let slot = 0; slot < pitStalls.length; slot++) {
      const st = pitStalls[slot];
      let stopping = false;
      let servicing = false, ready = false;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!c || (c.id % 10) !== slot) continue;
        ready = c.pitReq || c.pitState === 'entry' || c.pitState === 'lane';
        if (c.pitState === 'box') {
          stopping = true;
          servicing = true;
          break;
        }
        if (c.pitState === 'lane') {
          const dist = st.sStall - profile.sRelOf(c.s || 0);
          if (dist >= -2 && dist <= 30) stopping = true;
        }
      }
      const targetRot = stopping ? st.lolliDownAngle : 0;
      const nextRot = st.lolliRotX + (targetRot - st.lolliRotX) * pivotAlpha;
      if (Math.abs(nextRot - st.lolliRotX) > 1e-4) {
        st.lolliRotX = nextRot;
        st.lollipopPivot.rotation.x = nextRot;
        _pitDummy.position.set(st.lolliX, st.lolliY, st.lolliZ);
        _pitDummy.rotation.set(nextRot, st.lolliYaw, 0);
        _pitDummy.updateMatrix();
        pitState.lolliArmInst.setMatrixAt(slot, _pitDummy.matrix);
        pitState.lolliTrimInst.setMatrixAt(slot, _pitDummy.matrix);
        lolliDirty = true;
      }
      for (let k = 0; k < st.crew.length; k++) {
        const cr = st.crew[k];
        const targetY = servicing
          ? cr.baseY + Math.abs(Math.sin(timeSec * 9.0 + slot * 1.3 + k * 2.1)) * st.crewBobAmp
          : ready ? cr.baseY + st.crewBobAmp * (0.50 + 0.27 * Math.sin(timeSec * 4 + k)) : cr.baseY;
        const nextY = cr.curY + (targetY - cr.curY) * crewAlpha;
        if (Math.abs(nextY - cr.curY) > 1e-4) {
          cr.curY = nextY;
          _pitDummy.position.set(cr.x, nextY, cr.z);
          _pitDummy.rotation.set(0, cr.yaw, 0);
          _pitDummy.updateMatrix();
          pitState.crewLegInst.setMatrixAt(cr.idx, _pitDummy.matrix);
          pitState.crewTorsoInst.setMatrixAt(cr.idx, _pitDummy.matrix);
          pitState.crewHelmInst.setMatrixAt(cr.idx, _pitDummy.matrix);
          pitState.crewVisorInst.setMatrixAt(cr.idx, _pitDummy.matrix);
          crewDirty = true;
        }
      }
    }
    if (lolliDirty) {
      pitState.lolliArmInst.instanceMatrix.needsUpdate = true;
      pitState.lolliTrimInst.instanceMatrix.needsUpdate = true;
    }
    if (crewDirty) {
      pitState.crewLegInst.instanceMatrix.needsUpdate = true;
      pitState.crewTorsoInst.instanceMatrix.needsUpdate = true;
      pitState.crewHelmInst.instanceMatrix.needsUpdate = true;
      pitState.crewVisorInst.instanceMatrix.needsUpdate = true;
    }
  }

  return {
    group,
    theme,
    elevAt: profile.elevAt,
    bankAt: profile.bankAt,
    surfaceYAt: profile.surfaceYAt,
    setStartLights,
    setPitTeams,
    updatePitCrew,
    roadMaterials: [ctx.trackMat, ctx.pitMat].filter(Boolean),
    setFloodlights(power) {
      ctx.flood.value = power;
      ctx.lampMat.emissiveIntensity = 6 * power;
      if (ctx.bayMat) ctx.bayMat.emissiveIntensity = 0.38 + power * 2.4;
    },
    updateRoad: ctx.updateRoad,
    updateCrowd(R, dt) {
      const action = ctx.crowdAction;
      if (!action) return;
      let best = null, level = 0;
      for (const car of R.cars) {
        if (car.out || car.done || car.pitState !== 'none') continue;
        const score = car.spinT > 0 ? 1.4 : R.sc || R.vsc ? 0 : car.intent === 'SIDE_BY_SIDE' ? 1.2
          : car.battlePlan ? 0.7 : 0;
        if (score > level || (score === level && best && car.p > best.p)) { best = car; level = score; }
      }
      if (best) {
        const w = toWorld(best.x, best.y);
        action.x = w.x; action.y = w.z;
      }
      action.z += (level - action.z) * (1 - Math.exp(-dt * (level > action.z ? 5 : 1.5)));
    },
    setOccluderView: occGhost.setView,
    dispose() {
      occGhost.dispose();
      grassUniforms.dispose();
    },
    grassUniforms,
    update(timeSec, camInfo = null, surfaceDeform = undefined, neutralized = false, zones = null) {
      updateGrassSharedUniforms(grassUniforms, timeSec, camInfo, scale, surfaceDeform);
      if (waterMat) waterMat.uniforms.uTime.value = timeSec;
      if (updateYachts) updateYachts(timeSec);
      crowdTime.value = timeSec;
      if (updateFlags) updateFlags(timeSec, neutralized, zones);
    },
  };
}

