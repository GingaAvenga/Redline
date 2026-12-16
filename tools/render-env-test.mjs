import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildEnvCache, inPoly, themeFor } from '../js/render-env.js';
import { buildTrackArt, drawCar, drawCarDot } from '../js/render-art.js';
import {
  pitRoadCenterD,
  makeTrackProfile,
  makeTrackClearance,
  clipPolylineByClearance,
  roundPolylineCorners,
  unfoldOffsetPolyline,
  buildVisualTrackSamples,
  computeShadowFrustum,
  ISO_DEFAULT_YAW,
  ISO_DEFAULT_PITCH,
  ISO_MIN_PITCH,
  ISO_MAX_PITCH,
  clampIsoPitch,
  shortestAngleDelta,
  computeIsoCamOffset,
  screenToGroundIso,
  findFallbackGarage,
  findFallbackGrandstand,
  evalWheelFx,
  planBarrierBoards,
  expAlpha,
  dampSpring,
  shouldCutCamera,
} from '../js/track3d-math.js';
import { geo } from '../js/geometry.js';
import { createHudOverlay } from '../js/render-hud.js';
import { TRACKS } from '../js/tracks.js';

function makeMockCtx(calls) {
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
  };
  const methods = [
    'setTransform', 'save', 'restore', 'beginPath', 'closePath',
    'moveTo', 'lineTo', 'rect', 'roundRect', 'arc', 'ellipse',
    'fill', 'stroke', 'clip', 'fillRect', 'strokeRect', 'clearRect',
    'translate', 'rotate', 'scale', 'setLineDash', 'fillText',
    'quadraticCurveTo', 'drawImage',
  ];
  for (const op of methods) {
    ctx[op] = (...args) => {
      calls.push({ op, args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth });
    };
  }
  ctx.measureText = txt => ({ width: String(txt).length * 6 });
  return ctx;
}

const pts = [
  [-100, -60], [100, -60], [120, -40], [120, 40],
  [100, 60], [-100, 60], [-120, 40], [-120, -40],
];

const trackWithEnv = {
  id: 'test-env',
  type: 'road',
  corner: 0.4,
  base: 12,
  wear: 1,
  crash: 1,
  pit: 3,
  pts,
  env: [
    { kind: 'grandstand', z: 85, outer: [[-60, -90], [60, -90], [60, -75], [-60, -75]] },
    { kind: 'barrier', z: 90, line: [[-130, -70], [130, -70]] },
    {
      kind: 'forest',
      z: 30,
      outer: [[-180, -140], [-80, -140], [-80, -80], [-180, -80]],
      holes: [[[-150, -125], [-110, -125], [-110, -95], [-150, -95]]],
    },
    { kind: 'gravel', z: 50, outer: [[80, 70], [150, 70], [150, 110], [80, 110]] },
    { kind: 'service_road', z: 70, line: [[-140, 80], [0, 80], [60, 100]] },
  ],
};

// 1. buildEnvCache sorts ascending by z and produces deterministic forest trees & grandstand spectators
const cache1 = buildEnvCache(trackWithEnv.env);
const cache2 = buildEnvCache(trackWithEnv.env);
assert.equal(cache1.length, 5);
assert.deepEqual(cache1.map(c => c.z), [30, 50, 70, 85, 90], 'envCache must sort by ascending z');
const forest1 = cache1.find(c => c.kind === 'forest');
const forest2 = cache2.find(c => c.kind === 'forest');
assert.ok(forest1.trees.length > 0, 'expected deterministic tree positions in forest');
assert.deepEqual(forest1.trees, forest2.trees, 'tree positions must be deterministic');
const gs1 = cache1.find(c => c.kind === 'grandstand');
assert.ok(gs1.gs && gs1.gs.spectators.length > 0, 'expected spectators computed for grandstand');

// 2. Empty/undefined env completes cleanly
assert.deepEqual(buildEnvCache([]), []);
assert.deepEqual(buildEnvCache(undefined), []);

// 3. All 18 real OSM circuits: track art, 3D elevation/banking, and clearance invariants
for (const [id, tr] of Object.entries(TRACKS)) {
  const G = geo(tr);
  const art = buildTrackArt(G, tr);
  const theme = themeFor(tr);
  assert.ok(theme.bg && theme.asphalt && theme.water && theme.kerbA, `${id} theme missing required keys`);
  assert.equal(art.gridBoxes.length, 10, `${id} should have 10 starting grid boxes`);
  assert.equal(art.pitStalls.length, 10, `${id} should have 10 pit stalls`);
  if (tr.type !== 'oval') {
    assert.ok(art.kerbs.length > 0, `${id} should generate continuous kerbs`);
    for (const [label, arr] of [['L', G.kerbL], ['R', G.kerbR]]) {
      const firstOff = arr.indexOf(0);
      if (firstOff < 0) continue;
      let p = 0;
      while (p < G.N) {
        if (!arr[(firstOff + p) % G.N]) { p++; continue; }
        let q = p;
        while (q < G.N && arr[(firstOff + q) % G.N]) q++;
        const lenM = (q - p) * G.ds;
        assert.ok(lenM >= 10 - 1e-6, `${id} kerb${label} run too short: ${lenM.toFixed(2)}m`);
        p = q;
      }
    }
  }
  if (tr.type === 'kart') {
    assert.equal(art.runoffs.length, 0, `${id} kart track must not generate concrete runoffs`);
  }

  const [x0, y0, x1, y1] = G.bounds;
  const scale = 160 / Math.max(1, x1 - x0, y1 - y0);
  const profile = makeTrackProfile(G, tr, scale);
  if (id === 'suzuka') {
    assert.ok(profile.overIdx >= 0 && profile.underIdx >= 0, 'suzuka must detect figure-8 overpass and underpass');
    const overFrac = profile.overIdx / G.N;
    const underFrac = profile.underIdx / G.N;
    assert.ok(overFrac > 0.78 && overFrac < 0.83, `suzuka overpass must be on Spoon->130R (got s/L=${overFrac.toFixed(4)})`);
    assert.ok(underFrac > 0.37 && underFrac < 0.42, `suzuka underpass must be on Degner 2->Hairpin (got s/L=${underFrac.toFixed(4)})`);
    assert.ok(profile.elevAt(profile.overIdx * G.ds) >= 0.55, 'suzuka bridge peak must elevate >= 0.55');
    assert.equal(profile.elevAt(profile.underIdx * G.ds), 0, 'suzuka underpass must stay at ground level');
    assert.equal(profile.elevAt(((profile.overIdx + Math.floor(G.N / 2)) % G.N) * G.ds), 0, 'suzuka far from bridge must be flat');
  } else {
    assert.equal(profile.elevAt(0), 0, `${id} non-suzuka track must have 0 bridge elevation`);
  }
  if (tr.bank > 0) {
    let maxBankI = 0;
    for (let i = 1; i < G.N; i++) if (G.bank[i] > G.bank[maxBankI]) maxBankI = i;
    const sBank = maxBankI * G.ds;
    assert.ok(
      profile.surfaceYAt(sBank, -G.pitSide * G.hw) > profile.surfaceYAt(sBank, G.pitSide * G.hw),
      `${id} banked turn outside must sit higher than inside`
    );
  }
  // Flattened ground plane: TRACK_Y = 0.0 so flat tracks sit at y = 0.0 + elev + bank
  assert.equal(profile.surfaceYAt(0, 0), profile.elevAt(0) + profile.bankLiftAt(0, 0), `${id} surfaceYAt must sit flush at 0.0 + elev + bank`);

  const clearance = makeTrackClearance(G);
  const envCache = buildEnvCache(tr.env);
  const keptBldgs = [];
  for (const item of envCache) {
    if (!item.f.outer) continue;
    if (item.kind === 'building' && clearance.isPolyClear(item.f.outer, 1.3, item.f.holes)) {
      keptBldgs.push(item.bbox);
      assert.ok(clearance.asphaltClearance(item.f.outer[0][0], item.f.outer[0][1]) >= 1.3, `${id} kept building vertex too close`);
    }
    if (item.kind === 'grandstand' && clearance.isPolyClear(item.f.outer, 1.2, item.f.holes)) {
      for (let i = 0; i < G.N; i += 10) {
        assert.ok(!inPoly(G.cx[i], G.cy[i], item.f.outer, item.f.holes), id + ' grandstand crosses racing surface');
      }
      assert.ok(clearance.asphaltClearance(item.f.outer[0][0], item.f.outer[0][1]) >= 1.2, `${id} kept grandstand vertex too close`);
    }
  }
  const overlapsBldg = (mx, my, pad) => keptBldgs.some(b => mx >= b.minX - pad && mx <= b.maxX + pad && my >= b.minY - pad && my <= b.maxY + pad);
  const gar = findFallbackGarage(G, clearance, overlapsBldg);
  if (gar) {
    assert.ok(clearance.isBoxClear(gar.pose.x, gar.pose.y, gar.pose.a, gar.lenM, gar.depM, 2.2, overlapsBldg), `${id} fallback garage must be clear`);
  }
  const gs = findFallbackGrandstand(G, clearance, overlapsBldg);
  if (gs) {
    assert.ok(clearance.isBoxClear(gs.pose.x, gs.pose.y, gs.pose.a, gs.lenM, gs.depM, 2.8, overlapsBldg), `${id} fallback grandstand must be clear`);
  }

  // Pit road merge flush with main track edge and centered on laneD at S/F
  assert.ok(Math.abs(Math.abs(pitRoadCenterD(G, G.pit.entryStartS)) + G.pit.halfW - G.hw) < 1e-6, `${id} pit entry outer edge must be flush with track`);
  assert.ok(Math.abs(Math.abs(pitRoadCenterD(G, G.pit.exitEndS)) + G.pit.halfW - G.hw) < 1e-6, `${id} pit exit outer edge must be flush with track`);
  assert.ok(Math.abs(pitRoadCenterD(G, 0) - G.pit.laneD) < 1e-6, `${id} pit center at S/F must equal laneD`);

  // Clipped OSM barriers must never cross track or pit asphalt
  for (const item of envCache) {
    if (item.kind !== 'barrier' || !item.f.line) continue;
    const runs = clipPolylineByClearance(
      item.f.line,
      (x, y) => clearance.asphaltClearance(x, y) > 1.0 && clearance.pitClearance(x, y) > 1.4,
      1.5,
      3.0
    );
    for (const run of runs) {
      for (let k = 0; k < run.length - 1; k++) {
        const [ax, ay] = run[k], [bx, by] = run[k + 1];
        const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 1.5));
        for (let s = 0; s <= steps; s++) {
          const x = ax + (bx - ax) * (s / steps), y = ay + (by - ay) * (s / steps);
          assert.ok(clearance.asphaltClearance(x, y) > 0.9, `${id} kept barrier crossed track asphalt`);
          assert.ok(clearance.pitClearance(x, y) > 1.3, `${id} kept barrier crossed pit lane`);
        }
      }
    }
  }

  // Visual Catmull-Rom track samples: dense spacing, exact node agreement, unit normals
  const vTrack = buildVisualTrackSamples(G, 2.0);
  assert.ok(vTrack.ds <= 2.5, `${id} visual track spacing must be <= 2.5m`);
  for (let i = 0; i < G.N; i++) {
    const vi = i * vTrack.sub;
    assert.ok(Math.hypot(vTrack.cx[vi] - G.cx[i], vTrack.cy[vi] - G.cy[i]) < 1e-6, `${id} visual sample must match node ${i}`);
    assert.ok(Math.abs(Math.hypot(vTrack.nx[vi], vTrack.ny[vi]) - 1) < 1e-6, `${id} visual normal must be unit length`);
  }

  // Barrier boards: grouped runs on straights/approaches, flush on walls, no singletons, 3-color cycle
  const boards = planBarrierBoards({
    G,
    vTrack,
    profile,
    clearance,
    art,
    scale,
    isOval: tr.type === 'oval',
    isStreet: tr.type === 'street',
    overlapsBuilding: overlapsBldg,
  });
  if (tr.type === 'oval') {
    assert.equal(boards.length, 0, `${id} oval must not generate barrier boards`);
  } else {
    assert.ok(boards.length > 0, `${id} non-oval must generate barrier boards`);
    const runsByKey = new Map();
    for (const b of boards) {
      assert.ok(Number.isFinite(b.mx) && Number.isFinite(b.my) && Number.isFinite(b.yBase) && Number.isFinite(b.yaw), `${id} board coords must be finite`);
      assert.ok(b.ci === 0 || b.ci === 1 || b.ci === 2, `${id} board color index must be 0..2, got ${b.ci}`);
      assert.ok(clearance.asphaltClearance(b.mx, b.my) > 0.5, `${id} board must clear asphalt`);
      assert.ok(clearance.otherTrackClearance(b.mx, b.my, b.i) > 1.5, `${id} board must clear other track branches`);
      assert.ok(clearance.pitClearance(b.mx, b.my) > 2.0, `${id} board must clear pit lane`);
      assert.ok(!overlapsBldg(b.mx, b.my, 1.5), `${id} board must not overlap buildings`);
      assert.ok((G.cn[b.i] || 0) < 0.30, `${id} board must sit on straight/approach (cn < 0.30)`);
      assert.ok(!profile.inPitCorridor(b.s, b.side, tr.type === 'street' ? 6 : 10), `${id} board must skip pit corridor`);
      if (tr.type !== 'street' && G.wallFromOsm) {
        assert.equal(G.wallFromOsm[b.i] & (b.side > 0 ? 1 : 2), 0, `${id} board must skip OSM wall segments`);
      }
      const key = `${b.side}:${b.runIdx}`;
      let arr = runsByKey.get(key);
      if (!arr) { arr = []; runsByKey.set(key, arr); }
      arr.push(b);
    }
    for (const side of [-1, 1]) {
      const sideRuns = [...runsByKey.entries()]
        .filter(([k]) => k.startsWith(`${side}:`))
        .map(([, arr]) => arr)
        .sort((a, b) => a[0].runIdx - b[0].runIdx);
      for (let r = 0; r < sideRuns.length; r++) {
        const run = sideRuns[r];
        assert.ok(run.length >= 2 && run.length <= 4, `${id} run length must be 2..4 (no singletons), got ${run.length}`);
        assert.equal(run[0].ci, r % 3, `${id} side ${side} run ${r} must cycle red->yellow->blue`);
        for (const p of run) assert.equal(p.ci, run[0].ci, `${id} all panels in run must share color`);
      }
    }
  }
}

// 3b. roundPolylineCorners preserves endpoints and smooths sharp corners without NaNs
{
  const raw = [[0, 0], [20, 0], [20, 20]];
  const rounded = roundPolylineCorners(raw, 6.0, 4);
  assert.deepEqual(rounded[0], [0, 0], 'roundPolylineCorners must preserve start');
  assert.deepEqual(rounded[rounded.length - 1], [20, 20], 'roundPolylineCorners must preserve end');
  assert.ok(rounded.length > raw.length, 'roundPolylineCorners must subdivide sharp corner');
  for (const [x, y] of rounded) assert.ok(Number.isFinite(x) && Number.isFinite(y), 'rounded coords must be finite');
}

// 4. Tree distance sorting produces finite non-NaN values on >1600-tree circuits (Le Mans, Suzuka)
for (const id of ['lemans', 'suzuka']) {
  const G = geo(TRACKS[id]);
  const clearance = makeTrackClearance(G);
  const envCache = buildEnvCache(TRACKS[id].env);
  const trees = envCache.flatMap(x => x.trees || []);
  assert.ok(trees.length > 1600, `${id} should have >1600 trees`);
  const sorted = trees.map(t => clearance.approxTrackDist2(t.wx, t.wy)).sort((a, b) => a - b);
  assert.ok(Number.isFinite(sorted[0]) && Number.isFinite(sorted[sorted.length - 1]), `${id} tree distances must be finite`);
  assert.ok(sorted[0] <= sorted[1599], `${id} tree sort must be monotonic`);
}

// 5. 2D preview & overview dot helpers draw cleanly across all car kinds
for (const kind of ['kart', 'formula', 'gp', 'indy', 'gt', 'proto', 'hyper', 'stock', 'truck']) {
  const calls = [];
  const ctx = makeMockCtx(calls);
  drawCar(ctx, kind, 80, '#e3261b', '#f3f3f1', 7);
  drawCarDot(ctx, 40, 40, 6, '#e3261b', '#f3f3f1', 7, true, false);
  assert.ok(calls.length > 5, `${kind} should emit drawing commands`);
}

// 6. computeShadowFrustum keeps snapped center within 1 texel across pans, large coords (±1000m), & zoom tiers
{
  const sLen = Math.hypot(0.65, 0.82, 0.76);
  const sunDir = { x: 0.65 / sLen, y: 0.82 / sLen, z: 0.76 / sLen };
  const unnormSunDir = { x: 0.65, y: 0.82, z: 0.76 };
  const elev = (52 * Math.PI) / 180;
  for (const [tx, tz] of [[0, 0], [65, 65], [-70, 55], [1000, -1000], [-1000, 1000]]) {
    for (const hw of [4, 18, 42, 90]) {
      const sh = computeShadowFrustum(tx, tz, hw, hw * 0.65, tx === 1000 ? unnormSunDir : sunDir, elev, 0, 2048, 0);
      assert.ok([10, 18, 36, 72, 136, 240].includes(sh.extent), `extent must belong to discrete tiers, got ${sh.extent}`);
      assert.ok(Math.hypot(sh.snapX - tx, sh.snapY, sh.snapZ - tz) <= sh.texelSize * 1.05, `snapped shadow center at (${tx},${tz}) must stay within 1 texel of target`);
      assert.ok(Math.abs(sh.snapY) <= sh.texelSize * 1.05, `snapY at (${tx},${tz}) must stay near y=0, got ${sh.snapY}`);
      // Verify y=0 ground corners and y=2 car top at ±extent stay strictly inside [near, far]
      const sunX = sh.snapX + sunDir.x * sh.sunDist;
      const sunY = sh.snapY + sunDir.y * sh.sunDist;
      const sunZ = sh.snapZ + sunDir.z * sh.sunDist;
      for (const [ox, oy, oz] of [[0, 0, 0], [0, 2, 0], [sh.extent * 0.7, 0, sh.extent * 0.7], [-sh.extent * 0.7, 0, -sh.extent * 0.7]]) {
        const depth = (sunX - (tx + ox)) * sunDir.x + (sunY - oy) * sunDir.y + (sunZ - (tz + oz)) * sunDir.z;
        assert.ok(depth > sh.near && depth < sh.far, `point depth ${depth.toFixed(1)} must be inside [${sh.near.toFixed(1)}, ${sh.far.toFixed(1)}] at (${tx},${tz})`);
      }
      assert.ok(sh.normalBias <= 0.015 && sh.normalBias >= 0.0025, 'normalBias must stay bounded');
      assert.ok(sh.radius >= 1.1 && sh.radius <= 2.2, 'shadow radius must stay bounded');
    }
  }
  const sh1 = computeShadowFrustum(10, -20, 20, 14, sunDir, elev, 36, 2048);
  assert.equal(sh1.extent, 36, 'hysteresis should keep current tier on small zoom changes');
}

// 7. Regression checks for js/render.js camera, fog, shadow frustum, and dot-assist
{
  const renderSrc = ['render.js', 'render-fx.js', 'render-hud.js']
    .map(f => fs.readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8'))
    .join('\n');
  assert.ok(renderSrc.includes('activeCamera !== perspCamera && carScreenPx < 5.5'), 'perspective views must disable useDotAssist');
  for (const mode of ['ground', 'trackside']) {
    const start = renderSrc.indexOf("if (camMode === '" + mode + "' && G");
    assert.ok(start >= 0, mode + ' camera branch must exist');
    const branch = renderSrc.slice(start, renderSrc.indexOf('    } else', start));
    assert.ok(branch.includes('activeCamera = perspCamera;'), mode + ' must use the perspective camera');
  }
  assert.ok(renderSrc.includes('const horizonFog = new THREE.Fog('), 'horizonFog must be defined');
  assert.ok(renderSrc.includes('scene.fog = horizonFog;'), 'ground mode must restore horizonFog');
  assert.ok(renderSrc.includes('scene.fog = null;'), 'iso mode must disable scene.fog');
  assert.ok(renderSrc.includes('horizonFog.color.setHex('), 'horizonFog color must update on track load');
  assert.ok(renderSrc.includes('updateDynamicShadows(gw.x, gw.z, 36, 36);'), 'ground mode must center shadow frustum on gw with halfW=36, halfH=36');
  assert.ok(renderSrc.includes('new THREE.OrthographicCamera(-80, 80, 50, -50, -350, 1000)'), 'ortho camera near/far must be -350..1000');
  const projCalls = renderSrc.match(/^\s*camera\.updateProjectionMatrix\(\)/gm) || [];
  assert.equal(projCalls.length, 1, 'camera.updateProjectionMatrix() must not be duplicated');
  assert.ok(renderSrc.includes("if (camMode === 'top') {"), 'top-down 2D camera mode must be handled');
  assert.ok(renderSrc.includes('camera.up.set(0, 0, -1);'), 'top-down 2D mode must set camera up vector away from look axis');
  assert.ok(renderSrc.includes('camera.position.set(targetX, CAM_DIST, targetZ);'), 'top-down 2D mode must place camera directly overhead');

  // Regression checks for pit box clearance, isotropic ribbon UVs, and textured OSM surfaces
  const modelsSrc = ['models3d.js', 'textures3d.js', 'geo3d.js', 'scenery3d.js']
    .map(f => fs.readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8'))
    .join('\n');
  assert.ok(modelsSrc.includes('uv[i * 4 + 3] = wSeg * invTile;'), 'flat ribbons must use isotropic meter-based V UVs');
  assert.ok(modelsSrc.includes('map: createOsmGrassTexture(theme), bumpMap: grassBump'), 'OSM grass polygons must use lazy textured grass + bump');
  assert.ok(modelsSrc.includes('map: createRoofTexture('), 'OSM building roofs must use procedural roof texture');
  assert.ok(modelsSrc.includes('map: createGrandstandTexture()'), 'OSM grandstand decks must use terraced seating texture');
  assert.ok(modelsSrc.includes('unfoldOffsetPolyline(pts, rawYs, closed)'), 'walls and kerbs must unfold offset self-intersections');
  assert.ok(modelsSrc.includes('!hasEnoughOsmGravel && G.gravelSide?.[rf.i] === side'), 'concrete runoffs must not overlap procedural gravel');
  assert.ok(modelsSrc.includes('if (eLeftGeo) { const m = new THREE.Mesh(eLeftGeo, whitePaintMat); m.receiveShadow = true; m.renderOrder = 11;'), 'left edge line must render after trackMesh');
  assert.ok(modelsSrc.includes('if (eRightGeo) { const m = new THREE.Mesh(eRightGeo, whitePaintMat); m.receiveShadow = true; m.renderOrder = 11;'), 'right edge line must render after trackMesh');
  assert.ok(modelsSrc.includes('kerbMesh.renderOrder = 12;'), 'kerbMesh must render after edge lines');
  assert.ok(modelsSrc.includes('const ys = [y0 + 0.0022, y0 + hTop, y0 + hTop, y0 - 0.001 * taper];'), 'buildKerbRibbonGeo must clear edge lines and verge');
  assert.ok(modelsSrc.includes('function buildMonacoHarbor('), 'Monaco must build Port Hercule quays and yachts');
  assert.ok(modelsSrc.includes('new THREE.InstancedMesh(hullGeo, matHull, count)'), 'Monaco yachts must use InstancedMesh');
  assert.ok(modelsSrc.includes('function buildTrackOccMask('), 'track scene must build sightline occlusion mask');
  assert.ok(modelsSrc.includes('function createOccluderGhoster('), 'track scene must apply shader occluder ghosting');
  assert.ok(modelsSrc.includes("customProgramCacheKey = () => 'redline-occ-ghost-v1'"), 'occluder materials must share customProgramCacheKey');
  assert.ok(renderSrc.includes('trackObj.setOccluderView('), 'renderer must update occluder ghost uniforms each frame');
  assert.ok(renderSrc.includes('trackObj.dispose()'), 'renderer must dispose occluder mask texture on track switch');

  // unfoldOffsetPolyline removes bowtie loops cleanly while preserving valid sharp hairpins
  const bowtie = [
    { x: 0, z: 0 }, { x: 10, z: 0 }, { x: 12, z: 2 }, { x: 8, z: 2 }, { x: 10, z: -2 }, { x: 10, z: -10 },
  ];
  const unf = unfoldOffsetPolyline(bowtie, [0, 0, 0, 0, 0, 0], false);
  assert.ok(unf.pts.length < bowtie.length, `expected bowtie loop trimmed, got ${unf.pts.length} pts`);
  assert.ok(unf.pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.z)), 'unfolded points must be finite');
  const hairpin = [
    { x: -2, z: 0 }, { x: -1.5, z: 5 }, { x: -1, z: 10 }, { x: -0.5, z: 15 }, { x: 0, z: 20 },
    { x: 0.5, z: 15 }, { x: 1, z: 10 }, { x: 1.5, z: 5 }, { x: 2, z: 0 },
  ];
  const unfHairpin = unfoldOffsetPolyline(hairpin, hairpin.map(() => 0), false);
  assert.equal(unfHairpin.pts.length, hairpin.length, 'valid 170-deg hairpin apex must not be deleted');
  assert.equal(Math.max(...unfHairpin.pts.map(p => p.z)), 20, 'hairpin apex tip must stay at z=20');
  for (const [id, tr] of Object.entries(TRACKS)) {
    const G = geo(tr);
    const boxHalfW = G.pit.halfW * 0.32;
    const innerEdge = Math.abs(G.pit.boxD - G.pit.laneD) - boxHalfW;
    assert.ok(innerEdge > 0.085, `${id} pit box inner edge (${innerEdge.toFixed(3)}m) must clear laneD divider line (0.085m)`);
  }
  assert.ok(renderSrc.includes('evalWheelFx('), 'renderer must gate tire FX through evalWheelFx');
  assert.ok(renderSrc.includes('1 - Math.exp(-rate * dt)'), 'renderer must scale FX emission probability by dt');
  assert.ok(renderSrc.includes('lastShExtent') && renderSrc.includes('lastCamHalfW'), 'renderer must guard redundant projection matrix updates');
  const fxSrc = fs.readFileSync(new URL('../js/render-fx.js', import.meta.url), 'utf8');
  assert.ok(fxSrc.includes('new THREE.InstancedMesh(geo, mat, maxCount)'), 'render-fx must use pooled InstancedMesh');
  assert.ok(fxSrc.includes('aInstAlpha') && fxSrc.includes('diffuseColor.a *= vInstAlpha;'), 'render-fx must use per-instance alpha attribute');
  assert.ok(!fxSrc.includes('new THREE.SpriteMaterial('), 'render-fx must not allocate per-particle SpriteMaterials');
  const scenerySrc = fs.readFileSync(new URL('../js/scenery3d.js', import.meta.url), 'utf8');
  assert.ok(!scenerySrc.includes('0x23272e'), 'dark charcoal board color must be removed');
  assert.ok(scenerySrc.includes('planBarrierBoards('), 'buildChaseScenery must use planBarrierBoards');
  assert.ok(!scenerySrc.includes('isCamForeground(bx'), 'boards must not be culled by isCamForeground');
}

// 8. Tire smoke & skidmark gating (unloaded wheel suppressed, lock/spin/sustained slip power gated)
{
  const mass = 800;
  const fzNom = mass * 9.81 * 0.25;
  // Unloaded inside rear wheel must never emit smoke or skidmarks even with high slipPower
  const unloaded = evalWheelFx(fzNom * 0.12, mass, false, true, mass * 30, 0.2, 0.016);
  assert.equal(unloaded.mark, false, 'unloaded wheel must not emit skidmark');
  assert.equal(unloaded.smokeRate, 0, 'unloaded wheel must not emit smoke');
  // Normal loaded cornering below slipPower threshold emits nothing
  const normal = evalWheelFx(fzNom * 1.1, mass, false, false, mass * 6, 0, 0.016);
  assert.equal(normal.mark, false, 'normal cornering must not emit skidmark');
  assert.equal(normal.smokeRate, 0, 'normal cornering must not emit smoke');
  // Locked loaded wheel emits mark and smoke immediately
  const locked = evalWheelFx(fzNom * 1.2, mass, true, false, mass * 25, 0, 0.016);
  assert.equal(locked.mark, true, 'locked loaded wheel must emit skidmark');
  assert.ok(locked.smokeRate > 20, `locked loaded wheel must emit smoke, got rate=${locked.smokeRate}`);
  // Lateral slip spike below 0.06s duration does not emit yet; sustained >= 0.06s does
  const brief = evalWheelFx(fzNom * 1.1, mass, false, false, mass * 20, 0.02, 0.016);
  assert.equal(brief.mark, false, 'brief lateral slip (<0.06s) must not emit skidmark');
  assert.equal(brief.smokeRate, 0, 'brief lateral slip (<0.06s) must not emit smoke');
  const sustained = evalWheelFx(fzNom * 1.1, mass, false, false, mass * 20, 0.05, 0.016);
  assert.equal(sustained.mark, true, 'sustained high lateral slip must emit skidmark');
  assert.ok(sustained.smokeRate > 10, 'sustained high lateral slip must emit smoke');
}

// 9. HUD overlay offscreen minimap cache & label width cache
{
  const hgCalls = [];
  const offCalls = [];
  const hg = makeMockCtx(hgCalls);
  let measureCalls = 0;
  hg.measureText = txt => { measureCalls++; return { width: String(txt).length * 6 }; };
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return { width: 0, height: 0, getContext: () => makeMockCtx(offCalls) };
    },
  };
  try {
    const G = geo(TRACKS.southgarda);
    const cam = { zoom: 2.0, targetId: 0 };
    const st = { G, W: 1280, H: 720, dpr: 1, cx0: 0, cy0: 0, scale: 1, cam, camMode: 'iso', elevation: 0.7, showAcousticOverlay: false, audioDbg: null, flashT: 0 };
    const overlay = createHudOverlay(hg, {
      toWorld: (x, y) => ({ x, y: 0, z: y }),
      carWorldPose: c => ({ x: c.x, y: c.y, a: 0 }),
      projectTo2D: (x, y, z) => ({ x: 640 + x * 4, y: 360 + z * 4, vis: true }),
      getState: () => st,
    });
    const R = {
      L: 2.0,
      sc: 0,
      cars: [
        { id: 0, me: true, p: 0.2, s: 10, d: 0, x: 0, y: 0, c1: '#e3261b', c2: '#fff', num: 1, out: false, pitT: 0, pitDur: 0 },
        { id: 1, me: false, p: 0.1, s: 5, d: 2, x: 5, y: 0, c1: '#35c27a', c2: '#fff', num: 2, out: false, pitT: 0, pitDur: 0 },
      ],
    };
    overlay.draw(R, R.cars[0], [], 0, 0, 40, 22, 2.0, false);
    const offLinesFrame1 = offCalls.filter(c => c.op === 'lineTo').length;
    const drawImgFrame1 = hgCalls.filter(c => c.op === 'drawImage').length;
    const measFrame1 = measureCalls;
    assert.ok(offLinesFrame1 >= G.N - 1, `expected minimap circuit cached on offscreen canvas (${offLinesFrame1} vs ${G.N})`);
    assert.equal(drawImgFrame1, 1, 'minimap should blit cached offscreen background');
    assert.equal(measFrame1, 2, 'frame 1 should measure both visible car labels');

    overlay.draw(R, R.cars[0], [], 0, 0, 40, 22, 2.0, false);
    overlay.draw(R, R.cars[0], [], 0, 0, 40, 22, 2.0, false);
    assert.equal(offCalls.filter(c => c.op === 'lineTo').length, offLinesFrame1, 'unchanged G/size must not redraw minimap circuit');
    assert.equal(hgCalls.filter(c => c.op === 'drawImage').length, 3, 'subsequent frames should keep blitting cached minimap');
    assert.equal(measureCalls, measFrame1, 'repeated frames must reuse cached label widths without measureText');
  } finally {
    globalThis.document = prevDoc;
  }
}

// 9. Isometric orbit/yaw & pitch/tilt math, screen-to-ground accuracy, shadow frustum, and clipping bounds
{
  const az = ISO_DEFAULT_YAW;
  const dist = 175;
  assert.equal(clampIsoPitch(NaN), ISO_DEFAULT_PITCH, 'non-finite pitch must fall back to default 52 deg');
  assert.equal(clampIsoPitch(-0.2), ISO_MIN_PITCH, 'pitch below 7 deg must clamp to min');
  assert.equal(clampIsoPitch(0), ISO_MIN_PITCH, 'pitch at 0 deg must clamp to 7 deg min');
  assert.equal(clampIsoPitch(ISO_MIN_PITCH), ISO_MIN_PITCH, 'pitch at 7 deg must be allowed');
  assert.equal(clampIsoPitch(Math.PI / 2), ISO_MAX_PITCH, 'pitch above 80 deg must clamp to max');
  const flatPan = screenToGroundIso(10, 10, 0.5, az, ISO_MIN_PITCH);
  assert.ok(Number.isFinite(flatPan.wx) && Number.isFinite(flatPan.wz), 'screenToGroundIso must stay finite at 7 deg pitch');

  const d1 = shortestAngleDelta((350 * Math.PI) / 180, az);
  assert.ok(Math.abs((d1 * 180) / Math.PI - 38) < 1e-6, 'shortestAngleDelta 350->28 must be +38 deg');
  const d2 = shortestAngleDelta((10 * Math.PI) / 180, (350 * Math.PI) / 180);
  assert.ok(Math.abs((d2 * 180) / Math.PI - (-20)) < 1e-6, 'shortestAngleDelta 10->350 must be -20 deg');

  for (const yawDeg of [-135, 28, 120, 245]) {
    const yaw = (yawDeg * Math.PI) / 180;
    for (const deg of [20, 35, 52, 68, 80]) {
      const p = (deg * Math.PI) / 180;
      const off = computeIsoCamOffset(yaw, p, dist);
      assert.ok(Math.abs(Math.hypot(off.x, off.y, off.z) - dist) < 1e-6, `offset distance must equal ${dist} at yaw=${yawDeg}, pitch=${deg}`);
      const gotYaw = Math.atan2(off.x, off.z);
      assert.ok(Math.abs(shortestAngleDelta(gotYaw, yaw)) < 1e-6, `azimuth must match ${yawDeg} deg at pitch=${deg}`);

      // Verify screenToGroundIso is the exact inverse of orthographic view projection onto y=0
      const offLen = Math.hypot(off.x, off.y, off.z);
      const fx = -off.x / offLen, fy = -off.y / offLen, fz = -off.z / offLen;
      // right = normalize(fwd x up(0,1,0)) = normalize(-fz, 0, fx)
      const rLen = Math.hypot(-fz, fx);
      const rx = -fz / rLen, rz = fx / rLen;
      // upCam = right x fwd
      const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;

      for (const worldPerPx of [0.25, 0.002]) {
        const dxPx = 140, dyPx = -95;
        const g = screenToGroundIso(dxPx, dyPx, worldPerPx, yaw, p);
        const projX = g.wx * rx + g.wz * rz;
        const projY = g.wx * ux + g.wz * uz;
        assert.ok(Math.abs(projX - dxPx * worldPerPx) < 1e-6, `screen X round-trip failed at yaw=${yawDeg}, pitch=${deg}, wpp=${worldPerPx}`);
        assert.ok(Math.abs(projY - (-dyPx * worldPerPx)) < 1e-6, `screen Y round-trip failed at yaw=${yawDeg}, pitch=${deg}, wpp=${worldPerPx}`);
      }
    }
  }

  // Shadow frustum & orthographic near/far clipping across min/max pitch and min/max zoom
  const sLen = Math.hypot(0.65, 0.82, 0.76);
  const sunDir = { x: 0.65 / sLen, y: 0.82 / sLen, z: 0.76 / sLen };
  const near = -350, far = 1000;
  for (const deg of [20, 80]) {
    const p = (deg * Math.PI) / 180;
    const off = computeIsoCamOffset(az, p, dist);
    const len = Math.hypot(off.x, off.y, off.z);
    const fx = -off.x / len, fy = -off.y / len, fz = -off.z / len;
    const sinP = Math.sin(p);
    for (const halfH of [90, 1]) {
      const halfW = halfH * 1.6;
      const sh = computeShadowFrustum(0, 0, halfW, halfH, sunDir, p, 0, 2048, 0);
      const sunX = sh.snapX + sunDir.x * sh.sunDist;
      const sunY = sh.snapY + sunDir.y * sh.sunDist;
      const sunZ = sh.snapZ + sunDir.z * sh.sunDist;
      for (const [ox, oy, oz] of [[0, 0, 0], [0, 2, 0], [halfW * 0.8, 0, (halfH / sinP) * 0.8], [-halfW * 0.8, 0, -(halfH / sinP) * 0.8]]) {
        const shDepth = (sunX - ox) * sunDir.x + (sunY - oy) * sunDir.y + (sunZ - oz) * sunDir.z;
        assert.ok(shDepth > sh.near && shDepth < sh.far, `shadow depth ${shDepth.toFixed(1)} out of [${sh.near.toFixed(1)}, ${sh.far.toFixed(1)}] at ${deg} deg`);
      }
      // Ortho view-space depth along camera forward vector for foreground/background ground and y=15 scenery
      const spanZ = halfH / sinP;
      for (const [wx, wy, wz] of [[0, 0, 0], [0, 15, 0], [halfW, 0, spanZ], [-halfW, 15, -spanZ]]) {
        const camDepth = (wx - off.x) * fx + (wy - off.y) * fy + (wz - off.z) * fz;
        assert.ok(camDepth > near && camDepth < far, `ortho depth ${camDepth.toFixed(1)} clipped at ${deg} deg, halfH=${halfH}`);
      }
    }
  }

  const renderJs = fs.readFileSync(new URL('../js/render.js', import.meta.url), 'utf8');
  const mainJs = fs.readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const indexHtml = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(renderJs.includes("kind: 'orbit'") && renderJs.includes("addEventListener('contextmenu'"), 'render.js must wire right/middle orbit+tilt drag and block contextmenu');
  assert.ok(mainJs.includes("a === 'reset-angle'") && mainJs.includes('view.resetAngle()') && mainJs.includes("$('cam-tilt')"), 'main.js must wire tilt slider and reset-angle button');
  assert.ok(indexHtml.includes('id="cam-tilt"') && indexHtml.includes('min="20"') && indexHtml.includes('max="80"') && indexHtml.includes('data-cam="reset-angle"'), 'index.html must include tilt slider (20-80) and Reset Angle button');
}

// 10. Camera smoothing math (expAlpha, dampSpring) and smart pan vs. clean cut
{
  // Frame-rate independence of expAlpha: two 16ms steps equal one 32ms step
  const a1 = expAlpha(0.016, 0.25);
  const a2 = expAlpha(0.032, 0.25);
  const twoStep = 1 - (1 - a1) * (1 - a1);
  assert.ok(Math.abs(twoStep - a2) < 1e-12, 'expAlpha must be frame-rate independent');

  // Critically damped spring: converges monotonically without overshoot and matches sub-steps
  let sA = { v: 0, dv: 0 };
  for (let i = 0; i < 60; i++) sA = dampSpring(sA.v, sA.dv, 10, 0.24, 1 / 60);
  assert.ok(sA.v > 9.95 && sA.v <= 10 + 1e-9, `dampSpring must converge without overshoot, got ${sA.v}`);
  let sB = { v: 0, dv: 0 };
  for (let i = 0; i < 120; i++) sB = dampSpring(sB.v, sB.dv, 10, 0.24, 1 / 120);
  assert.ok(Math.abs(sA.v - sB.v) < 1e-6, 'dampSpring must be frame-rate independent between 60Hz and 120Hz');

  // Smart pan vs. clean cut decision
  assert.equal(shouldCutCamera(12, 24, 160), false, 'nearby target should smoothly pan');
  assert.equal(shouldCutCamera(70, 24, 160), true, 'across-circuit target should clean-cut');
}

console.log('render-env-test: all assertions passed');
