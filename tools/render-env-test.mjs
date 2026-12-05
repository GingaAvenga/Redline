import assert from 'node:assert/strict';
import { buildEnvCache, themeFor } from '../js/render-env.js';
import { buildTrackArt, drawCar, drawCarDot } from '../js/render-art.js';
import {
  makeTrackProfile,
  makeTrackClearance,
  findFallbackGarage,
  findFallbackGrandstand,
} from '../js/track3d-math.js';
import { geo } from '../js/geometry.js';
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
  }

  const [x0, y0, x1, y1] = G.bounds;
  const scale = 160 / Math.max(1, x1 - x0, y1 - y0);
  const profile = makeTrackProfile(G, tr, scale);
  if (id === 'suzuka') {
    assert.ok(profile.overIdx >= 0, 'suzuka must detect figure-8 overpass');
    assert.ok(profile.elevAt(profile.overIdx * G.ds) >= 0.55, 'suzuka bridge peak must elevate >= 0.55');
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

  const clearance = makeTrackClearance(G);
  const envCache = buildEnvCache(tr.env);
  const keptBldgs = [];
  for (const item of envCache) {
    if (!item.f.outer) continue;
    if (item.kind === 'building' && clearance.isPolyClear(item.f.outer, 1.3)) {
      keptBldgs.push(item.bbox);
      assert.ok(clearance.asphaltClearance(item.f.outer[0][0], item.f.outer[0][1]) >= 1.3, `${id} kept building vertex too close`);
    }
    if (item.kind === 'grandstand' && clearance.isPolyClear(item.f.outer, 1.2)) {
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

console.log('render-env-test: all assertions passed');
