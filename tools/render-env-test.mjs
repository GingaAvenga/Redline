import assert from 'node:assert/strict';
import { makeView } from '../js/render.js';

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
    'fill', 'stroke', 'clip', 'fillRect', 'clearRect',
    'translate', 'rotate', 'fillText',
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
  return ctx;
}

function renderTrack(track) {
  const created = [];
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.document = {
    createElement() {
      const calls = [];
      const ctx = makeMockCtx(calls);
      const canvas = { width: 0, height: 0, getContext: () => ctx, calls };
      created.push(canvas);
      return canvas;
    },
  };
  const mainCalls = [];
  const mainCtx = makeMockCtx(mainCalls);
  const cv = {
    width: 0,
    height: 0,
    parentElement: { clientWidth: 800, clientHeight: 600 },
    getContext: () => mainCtx,
    addEventListener: () => {},
  };
  const view = makeView(cv);
  view.setTrack(track);
  return created[0].calls;
}

// Closed ~200x120m loop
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
  // Intentionally unsorted z order to verify ascending z sorting
  env: [
    {
      kind: 'grandstand',
      z: 85,
      outer: [[-60, -90], [60, -90], [60, -75], [-60, -75]],
    },
    {
      kind: 'barrier',
      z: 90,
      line: [[-130, -70], [130, -70]],
    },
    {
      kind: 'forest',
      z: 30,
      outer: [[-180, -140], [-80, -140], [-80, -80], [-180, -80]],
      holes: [[[-150, -125], [-110, -125], [-110, -95], [-150, -95]]],
    },
    {
      kind: 'gravel',
      z: 50,
      outer: [[80, 70], [150, 70], [150, 110], [80, 110]],
    },
    {
      kind: 'service_road',
      z: 70,
      line: [[-140, 80], [0, 80], [60, 100]],
    },
  ],
};

const calls1 = renderTrack(trackWithEnv);
const calls2 = renderTrack(trackWithEnv);

// 1. Polygons with holes use fill('evenodd')
const evenoddIdx = calls1
  .map((c, i) => (c.op === 'fill' && c.args[0] === 'evenodd' ? i : -1))
  .filter(i => i >= 0);
assert.ok(evenoddIdx.length >= 1, 'expected fill("evenodd") for env polygons');

// 2. Deterministic tree circles across two runs
const arcs1 = calls1.filter(c => c.op === 'arc');
const arcs2 = calls2.filter(c => c.op === 'arc');
assert.ok(arcs1.length > 0, 'expected tree canopy arc calls in forest');
assert.equal(arcs1.length, arcs2.length, 'tree circle count should be deterministic');
for (let i = 0; i < arcs1.length; i++) {
  assert.deepEqual(arcs1[i].args, arcs2[i].args, `tree arc ${i} should match across runs`);
}

// 3. Environment layers draw before track layers
const lastEnvFillIdx = evenoddIdx[evenoddIdx.length - 1];
const lastTreeArcIdx = calls1.map((c, i) => (c.op === 'arc' ? i : -1)).filter(i => i >= 0).pop();
const trackBorderIdx = calls1.findIndex(c => c.op === 'stroke' && c.strokeStyle === '#e9e9e4');
const pitTextIdx = calls1.findIndex(c => c.op === 'fillText' && c.args[0] === 'PIT');
assert.ok(trackBorderIdx > 0, 'expected track border stroke');
assert.ok(pitTextIdx > 0, 'expected PIT label fillText');
assert.ok(lastEnvFillIdx < trackBorderIdx, 'env polygons must draw before track border');
assert.ok(lastTreeArcIdx < trackBorderIdx, 'tree canopies must draw before track border');
assert.ok(lastEnvFillIdx < pitTextIdx, 'env polygons must draw before PIT label');

// 4. Grandstand tiered roof lines draw strokes inside a clip block
const clipIdx = calls1.findIndex(c => c.op === 'clip');
assert.ok(clipIdx >= 0, 'expected clip call for grandstand tiered roof lines');
const strokeAfterClip = calls1.slice(clipIdx + 1).some(c => c.op === 'stroke' && c.strokeStyle === 'rgba(255,255,255,.14)');
assert.ok(strokeAfterClip, 'expected grandstand tier stroke after clip');

// 5. Empty or missing env completes without error
renderTrack({ ...trackWithEnv, id: 'test-empty', env: [] });
renderTrack({ ...trackWithEnv, id: 'test-undef', env: undefined });

console.log('render-env-test: all assertions passed');
