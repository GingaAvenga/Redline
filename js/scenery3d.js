// OSM circuit scenery, trees, chase-cam backdrop, Monaco harbor, and sightline occluder ghosting.
import * as THREE from 'three';
import { pose, pitOffsetAt } from './geometry.js';
import { hash2 } from './render-env.js';
import { clipPolylineByClearance, roundPolylineCorners, planBarrierBoards, makeTreeClearance, TREE_BARRIER_MARGIN } from './track3d-math.js';
import { setShadow, addBox, makeStdMat } from './cars3d-geom.js';
import { hashStr, mulberry32, createOsmGrassTexture, createForestFloorTexture, createRunoffTexture, createFarmlandTexture, createPaddockTexture, createFacadeTexture, createRoofTexture, createGrandstandTexture, createWaterMaterial } from './textures3d.js';
import { overlapsBuildings, mergeGeos, triangulatePolyGeo, extrudeBuildingGeos, buildMiterRibbonGeo, buildMiterSkirtGeos, buildWallRibbonGeo, buildFenceRibbonGeo, buildDeciduousCrownGeo, buildCypressCrownGeo, addMergedGround } from './geo3d.js';
import { enhanceBaseGrassMaterial, createTransitionSkirtMaterial, enhanceRunoffMaterial, enhanceBarrierMaterial, enhanceHillMaterial } from './shaders3d.js';

export function buildOsmScenery(ctx) {
  const { G, toWorld, scale, group, theme, envCache, isStreet, isOval, isMed, isCoastal, clearance, isCamForeground, getGravelMat, grassBump, asphaltBump } = ctx;
  const polyBuckets = { farmland: [], grass: [], forest: [], gravel: [], asphalt_paddock: [], water: [] };
  const serviceRoadGeos = [], serviceRoadSkirtGeos = [], osmBarrierGeos = [];
  const bldgWallGeos = [], bldgRoofGeos = [], gsTierGeos = [], gsRoofGeos = [];
  const spectatorList = [], treeList = [], osmBuildingsBox = [], osmExcludePolys = [];
  let hasOsmGrandstands = false;

  const wallColorBase = new THREE.Color(theme.building);
  const roofColorBase = new THREE.Color(theme.buildingRoof || theme.buildingRim);
  const gsBaseCol = new THREE.Color(theme.grandstand);
  const gsRoofCol = new THREE.Color(theme.grandstandRim);
  const barrierColW = new THREE.Color(theme.barrier || '#edf0f4');
  const medWalls = [0xe8dcc8, 0xe2cfb4, 0xd8c6ae, 0xede4d5, 0xdcc2a2].map(c => new THREE.Color(c));
  const medRoofs = [0xc96e4b, 0xb85f40, 0xd17e58, 0xa86048, 0x9b8e7e].map(c => new THREE.Color(c));
  const cityWalls = [0xd6d9de, 0xc8cfd8, 0xe2dfd8, 0xbec7d2, 0xd9d2c7].map(c => new THREE.Color(c));
  const cityRoofs = [0x8b95a2, 0x737d8a, 0xa2abb6, 0x677280].map(c => new THREE.Color(c));

  for (let i = 0; i < envCache.length; i++) {
    const item = envCache[i];
    const { f, kind, bbox } = item;

    if (f.outer) {
      if (kind === 'farmland') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.0, 48);
        if (g) polyBuckets.farmland.push(g);
      } else if (kind === 'grass') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.0, 32);
        if (g) polyBuckets.grass.push(g);
      } else if (kind === 'forest') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.0, 28);
        if (g) polyBuckets.forest.push(g);
        if (item.trees) {
          for (const tr of item.trees) {
            if (clearance.isOutsideBarriers(tr.wx, tr.wy, TREE_BARRIER_MARGIN)) treeList.push(tr);
          }
        }
      } else if (kind === 'water') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.0, 40);
        if (g) polyBuckets.water.push(g);
        osmExcludePolys.push({ bbox, outer: f.outer, holes: f.holes });
      } else if (kind === 'gravel') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.0, 14);
        if (g) polyBuckets.gravel.push(g);
        osmExcludePolys.push({ bbox, outer: f.outer, holes: f.holes });
      } else if (kind === 'asphalt_paddock') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.0, 24);
        if (g) polyBuckets.asphalt_paddock.push(g);
        osmExcludePolys.push({ bbox, outer: f.outer, holes: f.holes });
      } else if (kind === 'building') {
        if (!clearance.isPolyClear(f.outer, 1.3, f.holes)) continue;
        const cx = (bbox.minX + bbox.maxX) * 0.5, cy = (bbox.minY + bbox.maxY) * 0.5;
        const nt = clearance.nearestTrack(cx, cy);
        osmBuildingsBox.push(bbox);
        const hSeed = hash2(Math.round(cx), Math.round(cy));
        const area = Math.max(10, (bbox.maxX - bbox.minX) * (bbox.maxY - bbox.minY));
        const inFront = isCamForeground(cx, cy);
        let hMeters;
        if (inFront) {
          hMeters = isStreet ? (3.8 + hSeed * 3.4) : (3.2 + hSeed * 2.6);
        } else if (isStreet) {
          const backBoost = Math.min(1, Math.max(0.45, (nt.dist - 12) / 55));
          hMeters = (8 + hSeed * 15) * backBoost * (area > 400 ? 1.18 : 0.88);
        } else if (isOval) {
          hMeters = 4.5 + hSeed * 5.5;
        } else {
          hMeters = 3.8 + hSeed * 5.2 + (area > 600 ? 2.4 : 0);
        }
        const hWorld = Math.max(0.24, Math.min(inFront ? 1.05 : 4.2, hMeters * scale));
        let wc, rc;
        if (isMed) {
          wc = medWalls[Math.floor(hSeed * medWalls.length)];
          rc = medRoofs[Math.floor(hash2(Math.round(cx) + 7, Math.round(cy) + 13) * medRoofs.length)];
        } else if (isStreet || isCoastal) {
          wc = cityWalls[Math.floor(hSeed * cityWalls.length)];
          rc = cityRoofs[Math.floor(hash2(Math.round(cx) + 7, Math.round(cy) + 13) * cityRoofs.length)];
        } else {
          wc = wallColorBase.clone().multiplyScalar(0.88 + hSeed * 0.22);
          rc = roofColorBase.clone().multiplyScalar(0.9 + hSeed * 0.18);
        }
        const ex = extrudeBuildingGeos(f.outer, f.holes, toWorld, 0.02, hWorld, wc, rc, scale, null, isMed ? 12 : 20);
        if (ex) { bldgWallGeos.push(ex.wallGeo); bldgRoofGeos.push(ex.roofGeo); }
      } else if (kind === 'grandstand' && item.gs) {
        if (!clearance.isPolyClear(f.outer, 1.2, f.holes)) continue;
        hasOsmGrandstands = true;
        const cx = (bbox.minX + bbox.maxX) * 0.5, cy = (bbox.minY + bbox.maxY) * 0.5;
        const inFront = isCamForeground(cx, cy);
        const gsH = Math.max(0.28, Math.min(inFront ? 0.85 : 1.55, (inFront ? 4.8 : 8.2) * scale));
        const ex = extrudeBuildingGeos(f.outer, f.holes, toWorld, 0.02, gsH, gsBaseCol, gsRoofCol.clone().multiplyScalar(0.96), scale, { ux: item.gs.ux, uy: item.gs.uy }, 14);
        if (ex) { gsTierGeos.push(ex.wallGeo); gsRoofGeos.push(ex.roofGeo); }
        for (const sp of item.gs.spectators) {
          spectatorList.push({ wx: sp.wx, wy: sp.wy, y: 0.03 + gsH, col: sp.col });
        }
      }
    } else if (f.line && f.line.length >= 2) {
      if (kind === 'service_road') {
        const rHalf = Math.max(0.12, 2.1 * scale);
        const runs = clipPolylineByClearance(
          f.line,
          (x, y) => clearance.asphaltClearance(x, y) > -1.0,
          2.5,
          2.0
        );
        const originW = toWorld(0, 0);
        const isServiceEdgeClear = (wx, wz) => clearance.asphaltClearance((wx - originW.x) / scale, (wz - originW.z) / scale) > 0.25;
        for (const run of runs) {
          const smooth = roundPolylineCorners(run, 6.5, 4);
          const wPts = smooth.map(([x, y]) => toWorld(x, y));
          const g = buildMiterRibbonGeo(wPts, rHalf, () => 0.0, 12 * scale, true);
          if (g) serviceRoadGeos.push(g);
          if (!isStreet) {
            const sk = buildMiterSkirtGeos(wPts, rHalf, Math.max(0.06, 0.42 * scale), () => 0.0, 12 * scale, isServiceEdgeClear);
            for (const sg of sk) serviceRoadSkirtGeos.push(sg);
          }
        }
      } else if (kind === 'barrier') {
        const runs = clipPolylineByClearance(
          f.line,
          (x, y) => clearance.trackClearance(x, y) > 1.0 && clearance.pitClearance(x, y) > 1.4,
          2.0,
          3.0
        );
        const bH = Math.max(0.11, 1.15 * scale), bT = Math.max(0.035, 0.35 * scale);
        for (const run of runs) {
          const smooth = roundPolylineCorners(run, 3.5, 3);
          const wPts = smooth.map(([x, y]) => {
            const w = toWorld(x, y);
            const nt = clearance.nearestTrack(x, y);
            const sc = nt.dist < G.hw + 14 ? 0.55 : 0.25;
            return { x: w.x, z: w.z, m: sc };
          });
          const g = buildWallRibbonGeo(wPts, () => 0.036, bH, bT, barrierColW, null, 0, false, scale);
          if (g) osmBarrierGeos.push(g);
        }
      }
    }
  }

  addMergedGround(group, polyBuckets.farmland, () => new THREE.MeshStandardMaterial({ map: createFarmlandTexture(theme), bumpMap: grassBump, bumpScale: 0.03, roughness: 0.96, metalness: 0 }), 1);
  addMergedGround(group, polyBuckets.grass, () => enhanceBaseGrassMaterial(new THREE.MeshStandardMaterial({ map: createOsmGrassTexture(theme), bumpMap: grassBump, bumpScale: 0.035, roughness: 0.95, metalness: 0 }), ctx.grassUniforms), 2);
  addMergedGround(group, polyBuckets.forest, () => new THREE.MeshStandardMaterial({ map: createForestFloorTexture(theme), bumpMap: grassBump, bumpScale: 0.04, roughness: 0.96, metalness: 0 }), 3);

  // Monaco: OSM sea coastlines are polylines rather than water polygons, so add Port Hercule & the Mediterranean basin
  if (ctx.T.id === 'monaco') {
    const portHercule = [
      [-245, 22], [-180, -4], [-105, -14], [-38, -6], [68, -42],
      [185, -92], [335, -185], [415, -285], [485, -420],
      [1400, -420], [1400, 1100], [240, 1100], [210, 460],
      [165, 392], [42, 388], [-105, 398], [-178, 385],
      [-184, 302], [-192, 235], [-202, 185], [-205, 138], [-255, 92],
    ];
    const hg = triangulatePolyGeo(portHercule, null, toWorld, 0.0, 40);
    if (hg) polyBuckets.water.push(hg);
    osmExcludePolys.push({ bbox: { minX: -260, minY: -425, maxX: 1405, maxY: 1105 }, outer: portHercule, holes: null });
  }

  let waterMat = null;
  if (polyBuckets.water.length) {
    waterMat = createWaterMaterial(theme);
    addMergedGround(group, polyBuckets.water, waterMat, 4);
  }
  const hasEnoughOsmGravel = polyBuckets.gravel.length >= 3;
  addMergedGround(group, polyBuckets.gravel, getGravelMat, 5);
  let serviceRoadTex = null;
  if (serviceRoadGeos.length) {
    serviceRoadTex = createRunoffTexture(theme.serviceRoad, 33);
    addMergedGround(group, serviceRoadGeos, () => enhanceRunoffMaterial(new THREE.MeshStandardMaterial({ map: serviceRoadTex, bumpMap: asphaltBump, bumpScale: 0.02, roughness: 0.9, metalness: 0.03 }), scale), 6);
  }
  if (serviceRoadSkirtGeos.length) {
    const sm = new THREE.Mesh(mergeGeos(serviceRoadSkirtGeos), createTransitionSkirtMaterial(serviceRoadTex || createRunoffTexture(theme.serviceRoad, 33), asphaltBump, 0xffffff, scale));
    sm.receiveShadow = true;
    sm.renderOrder = 6.2;
    sm.userData.transitionSkirt = 'service_road';
    group.add(sm);
  }
  addMergedGround(group, polyBuckets.asphalt_paddock, () => enhanceRunoffMaterial(new THREE.MeshStandardMaterial({ map: createPaddockTexture(theme), bumpMap: asphaltBump, bumpScale: 0.018, roughness: 0.88, metalness: 0.04 }), scale), 7);

  if (bldgWallGeos.length) {
    const m = setShadow(new THREE.Mesh(mergeGeos(bldgWallGeos), new THREE.MeshStandardMaterial({
      map: createFacadeTexture(), vertexColors: true, roughness: 0.76, metalness: 0.08,
    })), true, true);
    ctx.markOccluder(m);
    group.add(m);
  }
  if (bldgRoofGeos.length) {
    const m = setShadow(new THREE.Mesh(mergeGeos(bldgRoofGeos), new THREE.MeshStandardMaterial({
      map: createRoofTexture(isMed, isStreet || isCoastal), vertexColors: true, roughness: 0.68, metalness: 0.12,
    })), true, true);
    ctx.markOccluder(m);
    group.add(m);
  }
  if (gsTierGeos.length) {
    const m = setShadow(new THREE.Mesh(mergeGeos(gsTierGeos), makeStdMat(0xffffff, 0.75, 0.1, { vertexColors: true })), true, true);
    ctx.markOccluder(m);
    group.add(m);
  }
  if (gsRoofGeos.length) {
    const m = setShadow(new THREE.Mesh(mergeGeos(gsRoofGeos), new THREE.MeshStandardMaterial({
      map: createGrandstandTexture(), vertexColors: true, roughness: 0.72, metalness: 0.08,
    })), true, true);
    ctx.markOccluder(m);
    group.add(m);
  }
  const crowdTime = { value: 0 };
  // The nearest grandstand rises as a fight passes. A uniform keeps the
  // reaction local without a CPU loop over thousands of spectators.
  const crowdAction = { value: { x: 0, y: 0, z: 0 } };
  ctx.crowdAction = crowdAction.value;
  if (spectatorList.length) {
    const maxSpec = Math.min(8000, spectatorList.length);
    const spGeo = new THREE.CylinderGeometry(0.34 * scale, 0.42 * scale, 1.15 * scale, 4);
    const spMesh = new THREE.InstancedMesh(spGeo, makeStdMat(0xffffff, 0.8, 0.05), maxSpec);
    const dummy = new THREE.Object3D(), col = new THREE.Color();
    const stride = spectatorList.length / maxSpec;
    for (let k = 0; k < maxSpec; k++) {
      const sp = spectatorList[Math.floor(k * stride)];
      const w = toWorld(sp.wx, sp.wy);
      dummy.position.set(w.x, sp.y + 0.45 * scale, w.z);
      dummy.scale.y = 0.82 + hash2(k, 13) * 0.36;
      dummy.updateMatrix();
      spMesh.setMatrixAt(k, dummy.matrix);
      col.set(sp.col); spMesh.setColorAt(k, col);
    }
    if (spMesh.instanceColor) spMesh.instanceColor.needsUpdate = true;
    ctx.markOccluder(spMesh);
    // Preserve the sightline mask and move small sections of the crowd in
    // waves. No per-spectator CPU work or matrix uploads during the race.
    const ghost = spMesh.material.onBeforeCompile;
    spMesh.material.customProgramCacheKey = () => 'redline-crowd-v1';
    spMesh.material.onBeforeCompile = shader => {
      ghost(shader);
      shader.uniforms.uCrowdTime = crowdTime;
      shader.uniforms.uCrowdAction = crowdAction;
      shader.vertexShader = 'uniform vec3 uCrowdAction; uniform float uCrowdTime;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        float section = dot(instanceMatrix[3].xz, vec2(0.27, 0.19)) / ${scale.toFixed(7)};
        float cheer = smoothstep(0.55, 1.0, sin(section - uCrowdTime * 2.4));
        float localDist = length(instanceMatrix[3].xz - uCrowdAction.xy) / ${scale.toFixed(7)};
        cheer = 0.32 * cheer + (1.0 - smoothstep(25.0, 120.0, localDist)) * uCrowdAction.z;
        float beat = sin(uCrowdTime * 9.0 + instanceMatrix[1].y * 18.0);
        transformed.y += cheer * (0.3 + 0.22 * beat) * ${scale.toFixed(7)};
        transformed.x += cheer * 0.18 * beat * ${scale.toFixed(7)};
      `);
    };
    group.add(spMesh);
  }

  return { crowdTime, waterMat, osmBarrierGeos, osmBuildingsBox, osmExcludePolys, hasOsmGrandstands, treeList, hasEnoughOsmGravel };
}


export function buildTrees(ctx, treeList, osmBuildingsBox, osmExcludePolys = null) {
  const { G, T, toWorld, scale, group, theme, isStreet, isMed, clearance, envCache } = ctx;
  const isTreeClear = makeTreeClearance({ clearance, envCache, osmBuildingsBox, osmExcludePolys });
  const validTrees = treeList.filter(tr => isTreeClear(tr.wx, tr.wy));
  if (!isStreet && validTrees.length < 140) {
    const rng = mulberry32(hashStr(T.id || 'trees'));
    const [bx0, by0, bx1, by1] = G.bounds, pad = Math.max(80, (bx1 - bx0) * 0.35), groveCenters = [];
    for (let g = 0; g < 36 && groveCenters.length < 22; g++) {
      const gx = bx0 - pad + rng() * (bx1 - bx0 + pad * 2), gy = by0 - pad + rng() * (by1 - by0 + pad * 2);
      if (isTreeClear(gx, gy, { buildingPad: 10 }) && !ctx.isCamForeground(gx, gy)) groveCenters.push([gx, gy]);
    }
    for (const [gx, gy] of groveCenters) {
      const count = 5 + Math.floor(rng() * 7);
      for (let t = 0; t < count; t++) {
        const a = rng() * Math.PI * 2, rad = 3.5 + rng() * 20, tx = gx + Math.cos(a) * rad, ty = gy + Math.sin(a) * rad;
        if (isTreeClear(tx, ty, { buildingPad: 5 }) && !ctx.isCamForeground(tx, ty)) {
          validTrees.push({ wx: tx, wy: ty, r: 2.4 + rng() * 3.2, ci: Math.floor(rng() * 3) });
        }
      }
    }
  }
  if (!validTrees.length) return;

  let chosen = validTrees;
  const MAX_TREES = 2200;
  if (validTrees.length > MAX_TREES) {
    chosen = [...validTrees]
      .map(t => ({ t, d: clearance.approxTrackDist2(t.wx, t.wy) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, MAX_TREES)
      .map(x => x.t);
  }
  const coniferShare = isMed ? 0.30 : 0.18;
  const decTrees = [], conTrees = [];
  for (let i = 0; i < chosen.length; i++) {
    const tr = chosen[i];
    if (hash2(Math.round(tr.wx) + 3, Math.round(tr.wy) + 11) < coniferShare) conTrees.push(tr);
    else decTrees.push(tr);
  }
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.26, 1.0, 6);
  trunkGeo.translate(0, 0.5, 0);
  const trunkInst = setShadow(new THREE.InstancedMesh(trunkGeo, makeStdMat(0x5c4330, 0.92, 0.02), chosen.length), true, true);
  const dummy = new THREE.Object3D(), palette = theme.canopy.map(c => new THREE.Color(c)), hiPal = theme.canopyHi.map(c => new THREE.Color(c));
  const crownMat = makeStdMat(0xffffff, 0.84, 0.04, { vertexColors: true });
  let trunkIdx = 0;

  const addTreeBatch = (list, crownGeo, isConifer) => {
    if (!list.length) return;
    const crownInst = setShadow(new THREE.InstancedMesh(crownGeo, crownMat, list.length), true, true);
    for (let i = 0; i < list.length; i++) {
      const tr = list[i], w = toWorld(tr.wx, tr.wy);
      const rWorld = Math.max(0.24, Math.min(2.6, tr.r * scale * (isConifer ? 0.76 : 0.88)));
      const hScale = 0.82 + hash2(Math.round(tr.wx), Math.round(tr.wy)) * 0.46;
      const trunkH = rWorld * (isConifer ? 0.52 : 0.72) * hScale;
      const rotY = hash2(trunkIdx, 19) * Math.PI * 2;
      dummy.position.set(w.x, 0.01, w.z); dummy.rotation.set(0, rotY, 0); dummy.scale.set(rWorld * 0.82, trunkH, rWorld * 0.82); dummy.updateMatrix();
      trunkInst.setMatrixAt(trunkIdx++, dummy.matrix);
      dummy.position.set(w.x, 0.01 + trunkH * 0.80, w.z); dummy.scale.set(rWorld, rWorld * hScale, rWorld); dummy.updateMatrix();
      crownInst.setMatrixAt(i, dummy.matrix);
      const ci = tr.ci % palette.length;
      crownInst.setColorAt(i, palette[ci].clone().lerp(hiPal[ci], 0.28 + hash2(i, 7) * 0.44));
    }
    if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
    ctx.markOccluder(crownInst);
    group.add(crownInst);
  };
  addTreeBatch(decTrees, buildDeciduousCrownGeo(), false);
  addTreeBatch(conTrees, buildCypressCrownGeo(), true);
  ctx.markOccluder(trunkInst);
  group.add(trunkInst);
}

/* ---------- Monaco Port Hercule Quays, Pontoons & Luxury Superyachts ---------- */
export function buildChaseScenery(ctx, osmBuildingsBox, barrierRuns = []) {
  const { G, T, toWorld, scale, group, theme, N, vTrack, isOval, isStreet, art, profile, clearance, isCamForeground } = ctx;
  const overlapsBuilding = (mx, my, padM) => overlapsBuildings(osmBuildingsBox, mx, my, padM);

  // 1. Distant rolling horizon hills / terrain silhouette ring outside circuit bounds
  const [bx0, by0, bx1, by1] = G.bounds;
  const cxM = (bx0 + bx1) * 0.5, cyM = (by0 + by1) * 0.5;
  const spanM = Math.max(220, bx1 - bx0, by1 - by0);
  const centerW = toWorld(cxM, cyM);
  const hillBaseCol = new THREE.Color(theme.grass || '#3a5a32').lerp(new THREE.Color(theme.canopy?.[0] || '#2b4726'), 0.45);
  const hillPeakCol = new THREE.Color(theme.canopy?.[1] || '#385730').lerp(new THREE.Color(theme.bg || '#7e9bb0'), 0.35);
  const hillGeos = [];
  const hillSegs = 72;
  const ringConfigs = [
    { rIn: spanM * 0.85 * scale, rOut: spanM * 1.45 * scale, hBase: 8 * scale, hAmp: 14 * scale, phase: 0.4 },
    { rIn: spanM * 1.38 * scale, rOut: spanM * 2.25 * scale, hBase: 18 * scale, hAmp: 24 * scale, phase: 1.9 },
  ];
  for (const rc of ringConfigs) {
    const pos = [], col = [], idx = [];
    for (let i = 0; i <= hillSegs; i++) {
      const a = (i / hillSegs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const wave = 0.5 + 0.3 * Math.sin(a * 5 + rc.phase) + 0.2 * Math.cos(a * 9 - rc.phase * 1.3);
      const hPeak = Math.max(0.8, rc.hBase + rc.hAmp * wave);
      const rMid = (rc.rIn + rc.rOut) * 0.5;
      // Inner base, ridge peak, outer base
      pos.push(centerW.x + ca * rc.rIn, -0.05, centerW.z + sa * rc.rIn);
      col.push(hillBaseCol.r, hillBaseCol.g, hillBaseCol.b);
      pos.push(centerW.x + ca * rMid, hPeak, centerW.z + sa * rMid);
      col.push(hillPeakCol.r, hillPeakCol.g, hillPeakCol.b);
      pos.push(centerW.x + ca * rc.rOut, -0.05, centerW.z + sa * rc.rOut);
      col.push(hillBaseCol.r, hillBaseCol.g, hillBaseCol.b);
      if (i < hillSegs) {
        const b0 = i * 3, b1 = (i + 1) * 3;
        idx.push(b0, b1, b0 + 1, b0 + 1, b1, b1 + 1);
        idx.push(b0 + 1, b1 + 1, b0 + 2, b0 + 2, b1 + 1, b1 + 2);
      }
    }
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    hg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    hg.setIndex(idx);
    hg.computeVertexNormals();
    hillGeos.push(hg);
  }
  if (hillGeos.length) {
    const hillMat = enhanceHillMaterial(makeStdMat(0xffffff, 0.95, 0.0, { vertexColors: true }), scale);
    const hillMesh = new THREE.Mesh(mergeGeos(hillGeos), hillMat);
    hillMesh.receiveShadow = false;
    hillMesh.castShadow = false;
    hillMesh.userData.distantHills = true;
    group.add(hillMesh);
  }

  // 2. Continuous catch-fencing ribbons and posts along unfolded barriers
  const wallH = Math.max(0.12, (isOval ? 1.45 : 1.15) * scale);
  const fenceH = Math.max(0.22, (isOval ? 2.4 : 2.1) * scale);
  const fencePosts = [], fenceGeos = [], boards = [], tireStacks = [];
  const postStepW = Math.max(0.5, 8.0 * scale);

  for (let rIdx = 0; rIdx < barrierRuns.length; rIdx++) {
    const run = barrierRuns[rIdx];
    const pts = run.pts, ys = run.ys;
    if (!pts || pts.length < 2) continue;
    const fg = buildFenceRibbonGeo(pts, ys, wallH, fenceH * 0.78, run.closed);
    if (fg) fenceGeos.push(fg);

    const n = pts.length;
    const segCount = run.closed ? n : n - 1;
    let nextPostDist = 0;
    let runDist = 0;
    for (let i = 0; i < segCount; i++) {
      const j = (i + 1) % n;
      const p0 = pts[i], p1 = pts[j];
      const dx = p1.x - p0.x, dz = p1.z - p0.z;
      const segL = Math.hypot(dx, dz);
      if (segL < 1e-5) continue;
      const tx = dx / segL, tz = dz / segL;
      const yaw = Math.atan2(-tx, tz);
      while (nextPostDist <= runDist + segL + 1e-6) {
        const f = Math.max(0, Math.min(1, (nextPostDist - runDist) / segL));
        const px = p0.x + dx * f, pz = p0.z + dz * f;
        const py = ys[i] + (ys[j] - ys[i]) * f;
        fencePosts.push({ x: px, y: py + wallH, z: pz, yaw });
        nextPostDist += postStepW;
      }
      runDist += segL;
    }
  }

  for (const b of planBarrierBoards({ G, vTrack, profile, clearance, art, scale, isOval, isStreet, overlapsBuilding })) {
    const bw = toWorld(b.mx, b.my);
    boards.push({ x: bw.x, y: b.yBase, z: bw.z, yaw: b.yaw, ci: b.ci });
  }

  // 3. Tire barrier stacks at corner outsides
  if (!isOval) {
    const stepTire = Math.max(1, Math.floor(4 / Math.max(1, G.ds)));
    for (let i = 0; i < N; i += stepTire) {
      if ((G.cn[i] || 0) < 0.65) continue;
      const side = G.signedK[i] >= 0 ? -1 : 1;
      if (profile.inPitCorridor(i * G.ds, side, 10)) continue;
      const vi = (i * vTrack.sub) % vTrack.N;
      const dWall = side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi];
      const dM = side * (dWall - 0.35);
      const wx = vTrack.cx[vi] + vTrack.nx[vi] * dM;
      const wy = vTrack.cy[vi] + vTrack.ny[vi] * dM;
      if (clearance.asphaltClearance(wx, wy) <= 0.8 || clearance.pitClearance(wx, wy) <= 1.6) continue;
      if (isCamForeground(wx, wy)) continue;
      const w = toWorld(wx, wy);
      const yBase = profile.surfaceYAt(vTrack.s[vi], side * G.hw);
      tireStacks.push({ x: w.x, y: yBase, z: w.z, red: (Math.floor(i / stepTire) % 2) === 0 });
    }
  }

  // 4. Floodlight / timing towers around circuit perimeter
  const towers = [];
  const towerStep = Math.max(1, Math.floor(N / 8));
  for (let i = 0; i < N; i += towerStep) {
    const side = (i % 2 === 0) ? 1 : -1;
    const vi = (i * vTrack.sub) % vTrack.N;
    const dWall = side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi];
    const dM = side * (dWall + 6.5);
    const wx = vTrack.cx[vi] + vTrack.nx[vi] * dM;
    const wy = vTrack.cy[vi] + vTrack.ny[vi] * dM;
    if (clearance.asphaltClearance(wx, wy) <= G.hw * 1.5 || clearance.pitClearance(wx, wy) <= 4.0) continue;
    if (overlapsBuilding(wx, wy, 4) || isCamForeground(wx, wy)) continue;
    const w = toWorld(wx, wy);
    const yBase = profile.surfaceYAt(vTrack.s[vi], side * G.hw);
    const yaw = Math.atan2(-vTrack.ny[vi], vTrack.nx[vi]) + (side > 0 ? Math.PI : 0);
    towers.push({ x: w.x, y: yBase, z: w.z, yaw });
  }

  const dummy = new THREE.Object3D();
  if (fencePosts.length) {
    const postGeo = new THREE.CylinderGeometry(0.03 * scale, 0.04 * scale, fenceH, 5);
    postGeo.translate(0, fenceH * 0.5, 0);
    const postInst = new THREE.InstancedMesh(postGeo, makeStdMat(0x8c949e, 0.5, 0.6), fencePosts.length);
    for (let i = 0; i < fencePosts.length; i++) {
      const p = fencePosts[i];
      dummy.position.set(p.x, p.y, p.z); dummy.rotation.set(0, p.yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      postInst.setMatrixAt(i, dummy.matrix);
    }
    ctx.markOccluder(postInst);
    group.add(postInst);

    if (fenceGeos.length) {
      const mergedFence = mergeGeos(fenceGeos);
      if (mergedFence) {
        const fenceMat = new THREE.MeshStandardMaterial({
          color: 0x6f7985, roughness: 0.65, metalness: 0.45,
          transparent: true, opacity: 0.34, depthWrite: false, side: THREE.DoubleSide,
        });
        const fenceMesh = new THREE.Mesh(mergedFence, fenceMat);
        fenceMesh.userData.catchFence = true;
        ctx.markOccluder(fenceMesh);
        group.add(fenceMesh);
      }
    }
  }

  if (boards.length) {
    const bW = Math.max(0.35, 3.6 * scale), bH = Math.min(wallH, Math.max(0.14, 1.05 * scale)), bT = Math.max(0.03, 0.14 * scale);
    const boardGeo = new THREE.BoxGeometry(bT, bH, bW);
    boardGeo.translate(0, bH * 0.5, 0);
    const boardInst = setShadow(new THREE.InstancedMesh(boardGeo, makeStdMat(0xffffff, 0.55, 0.1), boards.length), true, true);
    const boardCols = [new THREE.Color(0xd93832), new THREE.Color(0xe6b422), new THREE.Color(0x1f5ea8)];
    for (let i = 0; i < boards.length; i++) {
      const b = boards[i];
      dummy.position.set(b.x, b.y, b.z); dummy.rotation.set(0, b.yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      boardInst.setMatrixAt(i, dummy.matrix);
      boardInst.setColorAt(i, boardCols[b.ci]);
    }
    if (boardInst.instanceColor) boardInst.instanceColor.needsUpdate = true;
    ctx.markOccluder(boardInst, true);
    group.add(boardInst);
  }

  if (tireStacks.length) {
    const tR = Math.max(0.08, 0.36 * scale), tH = Math.max(0.14, 0.95 * scale);
    const tireGeo = new THREE.CylinderGeometry(tR, tR * 1.04, tH, 8);
    tireGeo.translate(0, tH * 0.5, 0);
    const tireInst = setShadow(new THREE.InstancedMesh(tireGeo, makeStdMat(0xffffff, 0.85, 0.05), tireStacks.length), true, true);
    const cRed = new THREE.Color(0xc8322c), cWhite = new THREE.Color(0xe9ecf0);
    for (let i = 0; i < tireStacks.length; i++) {
      const t = tireStacks[i];
      dummy.position.set(t.x, t.y, t.z); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      tireInst.setMatrixAt(i, dummy.matrix);
      tireInst.setColorAt(i, t.red ? cRed : cWhite);
    }
    if (tireInst.instanceColor) tireInst.instanceColor.needsUpdate = true;
    ctx.markOccluder(tireInst, true);
    group.add(tireInst);
  }

  if (towers.length) {
    const isKartT = G.type === 'kart';
    const towH = Math.max(0.75, (isKartT ? 5.5 : 10.5) * scale), poleR = Math.max(0.03, (isKartT ? 0.11 : 0.16) * scale);
    const poleGeo = new THREE.CylinderGeometry(poleR * 0.7, poleR, towH, 6);
    poleGeo.translate(0, towH * 0.5, 0);
    const poleInst = setShadow(new THREE.InstancedMesh(poleGeo, makeStdMat(0x525a63, 0.55, 0.5), towers.length), true, true);
    const headGeo = new THREE.BoxGeometry(Math.max(0.08, 0.30 * scale), Math.max(0.07, 0.38 * scale), Math.max(0.18, (isKartT ? 0.95 : 1.35) * scale));
    const headInst = new THREE.InstancedMesh(headGeo, makeStdMat(0xf5f7fa, 0.3, 0.2, { emissive: 0xfff3d6, emissiveIntensity: 0.45 }), towers.length);
    for (let i = 0; i < towers.length; i++) {
      const t = towers[i];
      dummy.position.set(t.x, t.y, t.z); dummy.rotation.set(0, t.yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      poleInst.setMatrixAt(i, dummy.matrix);
      dummy.position.set(t.x, t.y + towH, t.z); dummy.rotation.set(0, t.yaw, 0.25); dummy.updateMatrix();
      headInst.setMatrixAt(i, dummy.matrix);
    }
    ctx.markOccluder(poleInst);
    ctx.markOccluder(headInst);
    group.add(poleInst);
    group.add(headInst);
  }
}

export function buildMonacoHarbor(ctx, osmBuildingsBox) {
  const { T, toWorld, scale, group } = ctx;
  if (T.id !== 'monaco') return null;

  const overlapsBuilding = (mx, my, padM) => overlapsBuildings(osmBuildingsBox, mx, my, padM);

  // Stone harbor seawall edging along Quai des Etats-Unis, Quai Albert 1er, and Quai Antoine 1er
  const quayEdge = [
    [68, -42], [-38, -6], [-105, -14], [-180, -4], [-245, 22],
    [-255, 92], [-205, 138], [-202, 185], [-192, 235], [-184, 302],
    [-178, 385], [-105, 398], [42, 388], [165, 392],
  ].map(([x, y]) => toWorld(x, y));
  const quayGeo = buildWallRibbonGeo(quayEdge, () => 0.022, Math.max(0.06, 0.75 * scale), Math.max(0.08, 1.6 * scale), new THREE.Color(0xd8d2c6), null, 0, false, scale);
  if (quayGeo) group.add(setShadow(new THREE.Mesh(quayGeo, enhanceBarrierMaterial(makeStdMat(0xffffff, 0.88, 0.02, { vertexColors: true }), scale, 0.75)), true, true));

  // Floating marina pontoons jutting into Port Hercule
  const pontoonMat = makeStdMat(0xc7b9a4, 0.82, 0.04);
  const deckTimberMat = makeStdMat(0x9b7a52, 0.85, 0.02);
  const pontoons = [
    { x0: -188, y0: 138, x1: -50, y1: 138, w: 4.4 },
    { x0: -184, y0: 242, x1: -42, y1: 242, w: 4.4 },
    { x0: -52, y0: -6, x1: -52, y1: 96, w: 4.0 },
  ];
  for (const pt of pontoons) {
    const w0 = toWorld(pt.x0, pt.y0), w1 = toWorld(pt.x1, pt.y1);
    const len = Math.hypot(w1.x - w0.x, w1.z - w0.z);
    const ang = Math.atan2(w1.z - w0.z, w1.x - w0.x);
    const pGroup = new THREE.Group();
    const pW = pt.w * scale, pH = Math.max(0.04, 0.45 * scale);
    addBox(pGroup, len, pH, pW, pontoonMat, 0, pH * 0.5, 0);
    addBox(pGroup, len * 0.98, pH * 0.16, pW * 0.72, deckTimberMat, 0, pH + pH * 0.06, 0);
    pGroup.position.set((w0.x + w1.x) * 0.5, 0.024, (w0.z + w1.z) * 0.5);
    pGroup.rotation.y = -ang;
    group.add(pGroup);
  }

  // Instanced luxury superyachts (6 InstancedMeshes total instead of ~458 individual meshes)
  const matHull = new THREE.MeshPhysicalMaterial({ color: 0xf6f8fb, roughness: 0.24, metalness: 0.08, clearcoat: 0.72, clearcoatRoughness: 0.16 });
  const matTeak = makeStdMat(0xb88b56, 0.78, 0.04);
  const matGlass = new THREE.MeshPhysicalMaterial({ color: 0x0c1b2e, roughness: 0.08, metalness: 0.22, clearcoat: 1.0 });
  const matMast = makeStdMat(0xe2e8f0, 0.35, 0.55);
  const matStripe = makeStdMat(0xffffff, 0.35, 0.2);
  const stripeCols = [0x1a365d, 0x243447, 0xb88b32, 0x8f1d24, 0x1f5c6e].map(hex => new THREE.Color(hex));
  const wakeMat = new THREE.MeshBasicMaterial({ color: 0xdff4ff, transparent: true, opacity: 0.32, depthWrite: false });
  const matPool = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 0.25, roughness: 0.2 });

  const B0 = 0.24, H0 = 0.11;
  const unitBox = (w, h, d, x, y, z) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g; };
  const bowGeo = new THREE.CylinderGeometry(B0 * 0.5, B0 * 0.5, H0, 3);
  bowGeo.rotateY(Math.PI / 2);
  bowGeo.scale(0.34 / (B0 * 0.866), 1, 1);
  bowGeo.translate(0.32, H0 * 0.5, 0);
  const hullGeo = mergeGeos([
    unitBox(0.70, H0, B0, -0.14, H0 * 0.5, 0),
    bowGeo,
    unitBox(0.52, H0 * 0.72, B0 * 0.76, -0.07, H0 * 1.38, 0),
    unitBox(0.34, H0 * 0.58, B0 * 0.62, -0.04, H0 * 1.98, 0),
  ]);
  const teakGeo = unitBox(0.80, H0 * 0.10, B0 * 0.82, -0.04, H0 * 1.04, 0);
  const glassGeo = mergeGeos([
    unitBox(0.44, H0 * 0.34, B0 * 0.79, -0.04, H0 * 1.44, 0),
    unitBox(0.24, H0 * 0.26, B0 * 0.65, 0.0, H0 * 2.04, 0),
  ]);
  const mastGeo = unitBox(0.05, H0 * 0.75, B0 * 0.38, -0.02, H0 * 2.55, 0);
  const stripeGeo = unitBox(0.72, H0 * 0.22, B0 * 1.03, -0.13, H0 * 0.62, 0);
  const wakeGeo = new THREE.PlaneGeometry(1.10, B0 * 1.24);
  wakeGeo.rotateX(-Math.PI / 2);
  wakeGeo.translate(0, 0.005, 0);

  // Authentic stern-to berths along Port Hercule's quays, pontoons, and outer basin
  const berths = [
    [-212, 24, 24, Math.PI * 0.52], [-186, 16, 28, Math.PI * 0.50], [-158, 12, 32, Math.PI * 0.48],
    [-130, 8, 36, Math.PI * 0.48], [-102, 8, 30, Math.PI * 0.50], [-78, 12, 26, Math.PI * 0.52],
    [-24, 14, 34, Math.PI * 0.46], [8, 4, 38, Math.PI * 0.42], [40, -6, 36, Math.PI * 0.40],
    [-184, 74, 24, 0.10], [-174, 100, 26, 0.05], [-168, 166, 28, 0.04],
    [-166, 194, 30, 0.02], [-164, 218, 24, 0.04], [-158, 272, 28, 0.02],
    [-156, 300, 32, -0.02], [-154, 330, 26, -0.04],
    [-142, 122, 20, -Math.PI * 0.5], [-116, 122, 22, -Math.PI * 0.5], [-90, 122, 20, -Math.PI * 0.5], [-64, 122, 24, -Math.PI * 0.5],
    [-142, 154, 22, Math.PI * 0.5], [-114, 154, 24, Math.PI * 0.5], [-86, 154, 22, Math.PI * 0.5], [-60, 154, 20, Math.PI * 0.5],
    [-134, 226, 22, -Math.PI * 0.5], [-106, 226, 24, -Math.PI * 0.5], [-78, 226, 22, -Math.PI * 0.5], [-52, 226, 20, -Math.PI * 0.5],
    [-134, 258, 24, Math.PI * 0.5], [-104, 258, 26, Math.PI * 0.5], [-76, 258, 22, Math.PI * 0.5], [-50, 258, 24, Math.PI * 0.5],
    [-134, 366, 30, -Math.PI * 0.50], [-102, 368, 36, -Math.PI * 0.50], [-68, 366, 32, -Math.PI * 0.50],
    [-34, 364, 40, -Math.PI * 0.50], [4, 362, 34, -Math.PI * 0.50], [40, 360, 38, -Math.PI * 0.50],
    [76, 360, 34, -Math.PI * 0.50], [110, 360, 30, -Math.PI * 0.50],
    [34, 86, 52, Math.PI * 0.32, true],
    [62, 162, 56, Math.PI * 0.18, true],
    [98, 232, 60, -Math.PI * 0.14, true],
    [38, 294, 48, -Math.PI * 0.25, true],
  ];

  const placed = [];
  for (let i = 0; i < berths.length; i++) {
    const [mx, my, lenM, ang, isMega = false] = berths[i];
    if (overlapsBuilding(mx, my, Math.max(6, lenM * 0.35))) continue;
    const w = toWorld(mx, my);
    const L = lenM * scale;
    const sZ = L * (isMega ? 0.92 : 1.04);
    const sY = Math.max(0.08 / H0, L);
    placed.push({ x: w.x, z: w.z, baseY: 0.026, sX: L, sY, sZ, rotY: -ang, phase: i * 1.13, stripe: i, isMega });
  }
  if (!placed.length) return null;

  const count = placed.length;
  const hullInst = setShadow(new THREE.InstancedMesh(hullGeo, matHull, count), true, true);
  const teakInst = setShadow(new THREE.InstancedMesh(teakGeo, matTeak, count), false, true);
  const glassInst = setShadow(new THREE.InstancedMesh(glassGeo, matGlass, count), false, true);
  const mastInst = setShadow(new THREE.InstancedMesh(mastGeo, matMast, count), true, false);
  const stripeInst = setShadow(new THREE.InstancedMesh(stripeGeo, matStripe, count), false, true);
  const wakeInst = new THREE.InstancedMesh(wakeGeo, wakeMat, count);
  const megaList = placed.filter(p => p.isMega);
  const poolGeo = unitBox(0.10, H0 * 0.08, B0 * 0.32, -0.38, H0 * 1.12, 0);
  const poolInst = megaList.length ? new THREE.InstancedMesh(poolGeo, matPool, megaList.length) : null;

  const dummy = new THREE.Object3D();
  const animMeshes = [hullInst, teakInst, glassInst, mastInst, stripeInst];
  for (let i = 0; i < count; i++) {
    const p = placed[i];
    dummy.position.set(p.x, p.baseY, p.z);
    dummy.rotation.set(0, p.rotY, 0);
    dummy.scale.set(p.sX, p.sY, p.sZ);
    dummy.updateMatrix();
    for (const im of animMeshes) im.setMatrixAt(i, dummy.matrix);
    wakeInst.setMatrixAt(i, dummy.matrix);
    stripeInst.setColorAt(i, stripeCols[p.stripe % stripeCols.length]);
  }
  if (stripeInst.instanceColor) stripeInst.instanceColor.needsUpdate = true;
  for (const im of [...animMeshes, wakeInst]) group.add(im);
  if (poolInst) {
    for (let i = 0; i < megaList.length; i++) {
      const p = megaList[i];
      dummy.position.set(p.x, p.baseY, p.z);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.scale.set(p.sX, p.sY, p.sZ);
      dummy.updateMatrix();
      poolInst.setMatrixAt(i, dummy.matrix);
    }
    group.add(poolInst);
  }

  return function updateYachts(timeSec) {
    for (let i = 0; i < count; i++) {
      const p = placed[i];
      dummy.position.set(p.x, p.baseY + Math.sin(timeSec * 1.1 + p.phase) * 0.004, p.z);
      dummy.rotation.set(0, p.rotY, Math.sin(timeSec * 0.85 + p.phase) * 0.016);
      dummy.scale.set(p.sX, p.sY, p.sZ);
      dummy.updateMatrix();
      for (const im of animMeshes) im.setMatrixAt(i, dummy.matrix);
    }
    for (const im of animMeshes) im.instanceMatrix.needsUpdate = true;
  };
}

/* ---------- Camera-sightline obstruction ghosting ---------- */
export function buildTrackOccMask(G, vTrack, toWorld, scale) {
  const [x0, y0, x1, y1] = G.bounds;
  const p0 = toWorld(x0, y0), p1 = toWorld(x1, y1);
  const padW = Math.max(40, (G.pit ? Math.abs(G.pit.laneD) + G.pit.halfW : G.hw) + 18) * scale;
  const minX = Math.min(p0.x, p1.x) - padW, maxX = Math.max(p0.x, p1.x) + padW;
  const minZ = Math.min(p0.z, p1.z) - padW, maxZ = Math.max(p0.z, p1.z) + padW;
  const spanX = Math.max(1e-3, maxX - minX), spanZ = Math.max(1e-3, maxZ - minZ);
  const SIZE = 192;
  const buf = new Uint8Array(SIZE * SIZE);

  const stampDisk = (wx, wz, rCore, rOuter) => {
    const cx = ((wx - minX) / spanX) * (SIZE - 1);
    const cy = ((wz - minZ) / spanZ) * (SIZE - 1);
    const rx = Math.ceil((rOuter / spanX) * (SIZE - 1)) + 1;
    const ry = Math.ceil((rOuter / spanZ) * (SIZE - 1)) + 1;
    const xStart = Math.max(0, Math.floor(cx - rx)), xEnd = Math.min(SIZE - 1, Math.ceil(cx + rx));
    const yStart = Math.max(0, Math.floor(cy - ry)), yEnd = Math.min(SIZE - 1, Math.ceil(cy + ry));
    const invFall = 1 / Math.max(1e-4, rOuter - rCore);
    for (let iy = yStart; iy <= yEnd; iy++) {
      const dz = (iy / (SIZE - 1)) * spanZ + minZ - wz;
      const dz2 = dz * dz;
      const row = iy * SIZE;
      for (let ix = xStart; ix <= xEnd; ix++) {
        const dx = (ix / (SIZE - 1)) * spanX + minX - wx;
        const d2 = dx * dx + dz2;
        if (d2 >= rOuter * rOuter) continue;
        let val = 255;
        if (d2 > rCore * rCore) {
          const t = (Math.sqrt(d2) - rCore) * invFall;
          const s = 1 - t * t * (3 - 2 * t);
          val = Math.round(255 * s);
        }
        if (val > buf[row + ix]) buf[row + ix] = val;
      }
    }
  };

  const rTrackCore = (G.hw + 3.2) * scale, rTrackOuter = (G.hw + 10.5) * scale;
  const VN = vTrack.N;
  for (let i = 0; i < VN; i++) {
    const j = (i + 1) % VN;
    const wa = toWorld(vTrack.cx[i], vTrack.cy[i]);
    const wb = toWorld(vTrack.cx[j], vTrack.cy[j]);
    const segLen = Math.hypot(wb.x - wa.x, wb.z - wa.z);
    const steps = Math.max(1, Math.ceil(segLen / Math.max(0.05, rTrackCore * 0.55)));
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      stampDisk(wa.x + (wb.x - wa.x) * f, wa.z + (wb.z - wa.z) * f, rTrackCore, rTrackOuter);
    }
  }
  if (G.pit) {
    const rPitCore = (G.pit.halfW + 2.2) * scale, rPitOuter = (G.pit.halfW + 8.5) * scale;
    const sStart = G.pit.entryStartS, sEnd = G.pit.exitEndS;
    const pSteps = Math.max(16, Math.ceil((sEnd - sStart) / 3.5));
    for (let k = 0; k <= pSteps; k++) {
      const sRel = sStart + (sEnd - sStart) * (k / pSteps);
      const dPit = (sRel >= G.pit.limitStartS && sRel <= G.pit.limitEndS) ? G.pit.laneD : pitOffsetAt(G, sRel);
      const qp = pose(G, sRel, dPit);
      const wp = toWorld(qp.x, qp.y);
      stampDisk(wp.x, wp.z, rPitCore, rPitOuter);
    }
  }

  const rgba = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i], o = i * 4;
    rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
  }
  const texture = new THREE.DataTexture(rgba, SIZE, SIZE, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return { texture, bounds: new THREE.Vector4(minX, minZ, 1 / spanX, 1 / spanZ) };
}

export function createOccluderGhoster(mask, scale) {
  const uniforms = {
    uOccMask: { value: mask.texture },
    uOccBounds: { value: mask.bounds },
    uOccCam: { value: new THREE.Vector4(0, 0, 0, 0.06) },
    uOccFocus: { value: new THREE.Vector4(0, 0, 0, 0) },
    uOccCamDir: { value: new THREE.Vector3(0, 1, 0) },
  };
  const patched = new WeakSet();
  const markOccluder = (obj, tracksideOnly = false) => {
    if (!obj) return;
    obj.traverse(ch => {
      if (!ch.material) return;
      const mats = Array.isArray(ch.material) ? ch.material : [ch.material];
      for (const m of mats) {
        if (!m || patched.has(m)) continue;
        patched.add(m);
        const enhance = m.onBeforeCompile;
        if (tracksideOnly) {
          const key = m.customProgramCacheKey?.() || '';
          m.customProgramCacheKey = () => key + '-trackside';
        } else m.customProgramCacheKey = () => 'redline-occ-ghost-v1';
        m.onBeforeCompile = shader => {
          enhance?.call(m, shader);
          shader.uniforms.uOccMask = uniforms.uOccMask;
          shader.uniforms.uOccBounds = uniforms.uOccBounds;
          shader.uniforms.uOccCam = uniforms.uOccCam;
          shader.uniforms.uOccFocus = uniforms.uOccFocus;
          shader.uniforms.uOccCamDir = uniforms.uOccCamDir;
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vOccWorldPos;')
            .replace(
              '#include <project_vertex>',
              `#include <project_vertex>
              vec4 occWp = vec4(transformed, 1.0);
              #ifdef USE_INSTANCING
                occWp = instanceMatrix * occWp;
              #endif
              vOccWorldPos = (modelMatrix * occWp).xyz;`
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              '#include <common>',
              `#include <common>
              uniform sampler2D uOccMask;
              uniform vec4 uOccBounds;
              uniform vec4 uOccCam;
              uniform vec4 uOccFocus;
              uniform vec3 uOccCamDir;
              varying vec3 vOccWorldPos;`
            )
            .replace(
              '#include <clipping_planes_fragment>',
              `bool trackside = uOccCam.z > 1.5;
              if (trackside || (${tracksideOnly ? 'false' : 'uOccCam.z > 0.5'} && vOccWorldPos.y > uOccCam.w)) {
                float occ = 0.0;
                vec2 projXZ = vOccWorldPos.xz - vOccWorldPos.y * uOccCam.xy;
                vec2 muv = (projXZ - uOccBounds.xy) * uOccBounds.zw;
                if (uOccCam.z < 1.5 && muv.x > 0.0 && muv.x < 1.0 && muv.y > 0.0 && muv.y < 1.0) {
                  occ = texture2D(uOccMask, muv).r;
                }
                if (uOccFocus.w > 0.01) {
                  vec3 rel = vOccWorldPos - uOccFocus.xyz;
                  float along = dot(rel, uOccCamDir);
                  if (along > (trackside ? uOccCam.w : 0.08)) {
                    float perpDist = length(rel - uOccCamDir * along);
                    float carOcc = 1.0 - smoothstep(uOccFocus.w * (trackside ? 0.8 : 0.42), uOccFocus.w, perpDist);
                    occ = max(occ, carOcc);
                  }
                }
                if (!trackside) occ *= smoothstep(uOccCam.w, uOccCam.w + 0.14, vOccWorldPos.y);
                if (occ > 0.01) {
                  vec2 fc = floor(mod(gl_FragCoord.xy, 4.0));
                  vec2 b0 = mod(fc, 2.0);
                  vec2 b1 = floor(fc * 0.5);
                  float bIdx = (2.0 * b0.x + 3.0 * b0.y - 4.0 * b0.x * b0.y) * 4.0
                             + (2.0 * b1.x + 3.0 * b1.y - 4.0 * b1.x * b1.y);
                  float thresh = (bIdx + 0.5) / 16.0;
                  float keep = mix(1.0, trackside ? 0.0 : 0.12, occ);
                  if (thresh > keep) discard;
                }
              }
              #include <clipping_planes_fragment>`
            );
        };
      }
    });
  };
  const setView = (camMode, camOffset, fx, fy, fz, focusR) => {
    if (camMode === 'trackside') {
      // Fade only foreground scenery on this post's actual sightline.
      uniforms.uOccCam.value.set(0, 0, 2, .25 * scale);
      uniforms.uOccFocus.value.set(fx, fy, fz, focusR);
      uniforms.uOccCamDir.value.set(camOffset.x - fx, camOffset.y - fy, camOffset.z - fz).normalize();
      return;
    }
    if (camMode === 'ground' || camMode === 'onboard') {
      uniforms.uOccCam.value.set(0, 0, 0, 0.06);
      uniforms.uOccFocus.value.set(0, 0, 0, 0);
      return;
    }
    if (camMode === 'top') {
      uniforms.uOccCam.value.set(0, 0, 1, 0.06);
      uniforms.uOccCamDir.value.set(0, 1, 0);
      uniforms.uOccFocus.value.set(fx, fy, fz, 0);
      return;
    }
    const cy = Math.max(1e-3, camOffset.y);
    uniforms.uOccCam.value.set(camOffset.x / cy, camOffset.z / cy, 1, 0.06);
    const len = Math.hypot(camOffset.x, camOffset.y, camOffset.z) || 1;
    uniforms.uOccCamDir.value.set(camOffset.x / len, camOffset.y / len, camOffset.z / len);
    uniforms.uOccFocus.value.set(fx, fy, fz, Math.max(0, focusR || 0));
  };
  return { markOccluder, setView, uniforms, dispose: () => mask.texture.dispose() };
}

