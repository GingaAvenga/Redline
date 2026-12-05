import assert from 'node:assert/strict';
import { buildEnvCache, paintEnv, themeFor } from '../js/render-env.js';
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
  return created.find(c => c.width === 800 && c.height === 600).calls;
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

// 6. Overview dot LOD, zoomed follow vector skids, minimap, and screen-space tags
{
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
  view.setTrack(trackWithEnv);
  const race = {
    L: 2.0,
    k: 60,
    sc: 0,
    cars: [
      { id: 0, me: true, s: 10, d: 0, v: 45, yaw: 0, p: 100, out: 0, pitT: 0, c1: '#e3261b', c2: '#fff', num: 1 },
      { id: 1, me: false, s: 2, d: 2, v: 44, yaw: 0, p: 92, out: 0, pitT: 0, c1: '#2673e3', c2: '#fff', num: 2 },
    ],
    trucks: [],
  };
  // Overview zoom (zoom = 1) -> dot LOD (arc calls, no car number)
  view.draw(race, 'gt', [], 0.016);
  const overviewArcs = mainCalls.filter(c => c.op === 'arc').length;
  assert.ok(overviewArcs >= 2, 'expected overview dot LOD arcs');

  // Zoomed follow -> vector skids, minimap, and screen-space tags
  mainCalls.length = 0;
  view.onEvents([{ type: 'lockup', s: 10, d: 0, c: race.cars[0] }], race);
  view.setFollow(true);
  view.draw(race, 'gt', [], 1.0);
  const tagTexts = mainCalls.filter(c => c.op === 'fillText').map(c => c.args[0]);
  assert.ok(tagTexts.some(t => String(t).includes('P1') && String(t).includes('YOU')), 'expected screen-space P1 · YOU tag');
  const minimapRects = mainCalls.filter(c => c.op === 'roundRect' && c.fillStyle === 'rgba(15,18,22,.72)');
  assert.ok(minimapRects.length >= 1, 'expected minimap card roundRect');

  // Regression: smooth follow-camera zoom without viewport jump
  for (let i = 0; i < 10; i++) view.draw(race, 'gt', [], 0.1);
  mainCalls.length = 0;
  view.draw(race, 'gt', [], 0.016);
  const startZoom = mainCalls.find(c => c.op === 'scale')?.args[0] || 1;
  assert.ok(startZoom >= 2, `expected settled follow zoom >= 2, got ${startZoom}`);
  const startTag = mainCalls.find(c => c.op === 'fillText' && String(c.args[0]).includes('P1'));
  assert.ok(startTag, 'expected P1 tag before zoomBy');

  view.zoomBy(1.5);
  let prevX = startTag.args[1], prevY = startTag.args[2];
  const zooms = [];
  for (let i = 0; i < 15; i++) {
    mainCalls.length = 0;
    view.draw(race, 'gt', [], 0.016);
    const z = mainCalls.find(c => c.op === 'scale')?.args[0];
    const tag = mainCalls.find(c => c.op === 'fillText' && String(c.args[0]).includes('P1'));
    assert.ok(z !== undefined && tag, `expected scale and P1 tag on frame ${i}`);
    zooms.push(z);
    const jump = Math.hypot(tag.args[1] - prevX, tag.args[2] - prevY);
    assert.ok(jump < 20, `expected continuous car screen pos (<20px), got ${jump.toFixed(2)}px on frame ${i}`);
    prevX = tag.args[1];
    prevY = tag.args[2];
  }
  assert.ok(zooms[0] > startZoom && zooms[0] < startZoom * 1.49, `expected smooth zoom on frame 0, got ${zooms[0]}`);
  assert.ok(zooms[zooms.length - 1] > zooms[0], `expected zoom to continue easing, got ${zooms[zooms.length - 1]} <= ${zooms[0]}`);
}

// 5. Dynamic maxZoom across kart, oval, and GP tracks + crisp high-zoom rendering
{
  const makeTestView = (track) => {
    globalThis.window = { devicePixelRatio: 1 };
    globalThis.document = {
      createElement() {
        const calls = [];
        const ctx = makeMockCtx(calls);
        return { width: 0, height: 0, getContext: () => ctx, calls };
      },
    };
    const mainCalls = [];
    const mainCtx = makeMockCtx(mainCalls);
    const cv = {
      width: 0, height: 0,
      parentElement: { clientWidth: 800, clientHeight: 600 },
      getContext: () => mainCtx,
      addEventListener: () => {},
    };
    const view = makeView(cv);
    view.setTrack(track);
    return { view, mainCalls };
  };

  const kartTrack = { ...trackWithEnv, id: 'kart-test', type: 'kart', base: 8 };
  const gpTrack = {
    ...trackWithEnv, id: 'gp-test', type: 'road', base: 14,
    pts: [[-600, -360], [600, -360], [720, -240], [720, 240], [600, 360], [-600, 360], [-720, 240], [-720, -240]],
  };
  const ovalTrack = { ...trackWithEnv, id: 'oval-test', type: 'oval', base: 14 };

  const kv = makeTestView(kartTrack);
  const gv = makeTestView(gpTrack);
  const ov = makeTestView(ovalTrack);

  kv.view.draw({ L: 2.0, W: 1.4, k: 22, cars: [{ id: 1, s: 0, d: 0, yaw: 0, v: 18, me: true, p: 1, c1: '#e22', c2: '#fff', num: 1, in: {} }] }, 'kart', [], 0.016);
  gv.view.draw({ L: 5.0, W: 2.0, k: 85, cars: [{ id: 1, s: 0, d: 0, yaw: 0, v: 60, me: true, p: 1, c1: '#28e', c2: '#fff', num: 2, in: {} }] }, 'gt', [], 0.016);
  ov.view.draw({ L: 5.0, W: 2.0, k: 90, cars: [{ id: 1, s: 0, d: 0, yaw: 0, v: 70, me: true, p: 1, c1: '#ea2', c2: '#111', num: 3, in: {} }] }, 'stock', [], 0.016);

  const kMax = kv.view.getCam().maxZoom;
  const gMax = gv.view.getCam().maxZoom;
  const oMax = ov.view.getCam().maxZoom;
  assert.ok(kMax >= 18 && kMax <= 120, `kart maxZoom out of [18,120]: ${kMax}`);
  assert.ok(gMax >= 18 && gMax <= 120, `GP maxZoom out of [18,120]: ${gMax}`);
  assert.ok(oMax >= 18 && oMax <= 120, `oval maxZoom out of [18,120]: ${oMax}`);
  assert.ok(gMax > oMax, `expected long GP maxZoom (${gMax}) > short oval maxZoom (${oMax})`);

  // Zoom all the way in to maxZoom on GP track and render with lockup/debris
  gv.view.setFollow(true);
  gv.view.zoomBy(200);
  const gpRace = {
    L: 5.0, W: 2.0, k: 85,
    cars: [{ id: 1, s: 10, d: 0, yaw: 0, v: 40, me: true, p: 1, c1: '#28e', c2: '#fff', num: 2, frontSat: 1.05, in: { brk: 0.8 } }],
  };
  gv.view.onEvents([{ type: 'contact', a: gpRace.cars[0], b: gpRace.cars[0], sev: 0.6, tier: 'shunt' }], gpRace);
  for (let i = 0; i < 60; i++) gv.view.draw(gpRace, 'gt', [], 0.016);
  const camAtMax = gv.view.getCam();
  assert.ok(Math.abs(camAtMax.zoom - gMax) < 0.05, `expected zoom to reach maxZoom (${gMax}), got ${camAtMax.zoom}`);
}

// Regression: paintEnv must cull off-screen features when passed array viewRect [minX, minY, maxX, maxY]
{
  const envCache = buildEnvCache([
    { kind: 'building', z: 80, outer: [[-500, -500], [-480, -500], [-480, -480], [-500, -480]] },
    { kind: 'building', z: 80, outer: [[0, 0], [20, 0], [20, 20], [0, 20]] },
  ]);
  const calls = [];
  const ctx = makeMockCtx(calls);
  paintEnv(ctx, envCache, themeFor({ id: 'monza', type: 'road' }), {}, 1, 0, 0, 2, [-10, -10, 30, 30]);
  const fills = calls.filter(c => c.op === 'fill');
  assert.equal(fills.length, 2, `expected 1 culled and 1 drawn building (2 fills with shadow), got ${fills.length}`);
}

console.log('render-env-test: all assertions passed');
