import assert from 'node:assert/strict';
import { buildEnvCache, paintEnv, themeFor } from '../js/render-env.js';
import { buildTrackArt, drawCar, drawCarDot } from '../js/render-art.js';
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
      calls.push({
        op,
        args,
        fillStyle: ctx.fillStyle,
        strokeStyle: ctx.strokeStyle,
        lineWidth: ctx.lineWidth,
      });
    };
  }
  ctx.measureText = txt => ({ width: String(txt).length * 6 });
  ctx.createPattern = () => null;
  ctx.createLinearGradient = () => ({ addColorStop: () => {} });
  ctx.createRadialGradient = () => ({ addColorStop: () => {} });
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

// 2. paintEnv supports holes (evenodd), grandstand clipping, and viewRect culling
{
  const calls = [];
  const ctx = makeMockCtx(calls);
  paintEnv(ctx, cache1, themeFor(trackWithEnv), {}, 2, 400, 300, 1, null);
  assert.ok(calls.some(c => c.op === 'fill' && c.args[0] === 'evenodd'), 'expected evenodd fill for polygons');
  assert.ok(calls.some(c => c.op === 'clip'), 'expected clip call for grandstand tiers');

  const cullCache = buildEnvCache([
    { kind: 'building', z: 80, outer: [[-500, -500], [-480, -500], [-480, -480], [-500, -480]] },
    { kind: 'building', z: 80, outer: [[0, 0], [20, 0], [20, 20], [0, 20]] },
  ]);
  const cullCalls = [];
  paintEnv(makeMockCtx(cullCalls), cullCache, themeFor({ id: 'monza', type: 'road' }), {}, 1, 0, 0, 2, [-10, -10, 30, 30]);
  assert.equal(cullCalls.filter(c => c.op === 'fill').length, 2, 'expected 1 culled and 1 drawn building (shadow + fill)');
}

// 3. Empty/undefined env completes cleanly
assert.deepEqual(buildEnvCache([]), []);
assert.deepEqual(buildEnvCache(undefined), []);

// 4. buildTrackArt and themeFor succeed across all 18 real OSM circuits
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
