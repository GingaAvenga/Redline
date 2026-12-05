import assert from 'node:assert/strict';
import {
  VENUES,
  indexElements,
  isTrackWayCandidate,
  selectTrackWays,
  stitchWays,
  extractPrimaryLoopFromGraph,
  rdp,
  roundIntPts,
  clipPolygon,
  polyArea,
  assembleEnvironment,
  pruneEnvironment,
} from './import-osm.mjs';

function makeNode(id, lat, lon) {
  return { type: 'node', id, lat, lon };
}

function makeRectNodes(startId, lat0, lon0, dLat, dLon) {
  return [
    makeNode(startId, lat0, lon0),
    makeNode(startId + 1, lat0, lon0 + dLon),
    makeNode(startId + 2, lat0 + dLat, lon0 + dLon),
    makeNode(startId + 3, lat0 + dLat, lon0),
  ];
}

function pointToSegDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

// 1. Track candidate filtering: exclude barrier=*, leisure=sports_centre, service=pit_lane, raceway=pit_lane
{
  assert.equal(
    isTrackWayCandidate({ id: 944063479, tags: { barrier: 'fence', leisure: 'sports_centre', sport: 'karting' } }),
    false,
    'barrier=fence + leisure=sports_centre must be excluded'
  );
  assert.equal(
    isTrackWayCandidate({ id: 1, tags: { highway: 'raceway', service: 'pit_lane' } }),
    false,
    'service=pit_lane must be excluded'
  );
  assert.equal(
    isTrackWayCandidate({ id: 2, tags: { highway: 'raceway', raceway: 'pit_lane' } }),
    false,
    'raceway=pit_lane must be excluded'
  );
  assert.equal(
    isTrackWayCandidate({ id: 116792873, tags: { highway: 'raceway', name: 'Pit Lane' } }),
    false,
    'name=Pit Lane must be excluded'
  );
  assert.equal(
    isTrackWayCandidate({ id: 323567529, tags: { highway: 'raceway', sport: 'karting' } }),
    true,
    'highway=raceway + sport=karting must be accepted'
  );
  assert.equal(
    isTrackWayCandidate({ id: 3, tags: { leisure: 'track', sport: 'karting' } }),
    true,
    'leisure=track + sport=karting must be accepted'
  );

  // Fixture: large perimeter fence vs smaller highway=raceway loop
  const fenceNodes = makeRectNodes(100, 39.85, -85.39, 0.01, 0.01);
  const trackNodes = makeRectNodes(200, 39.852, -85.388, 0.002, 0.002);
  const data = {
    elements: [
      ...fenceNodes,
      ...trackNodes,
      { type: 'way', id: 944063479, nodes: [100, 101, 102, 103, 100], tags: { barrier: 'fence', leisure: 'sports_centre', sport: 'karting' } },
      { type: 'way', id: 323567529, nodes: [200, 201, 202, 203, 200], tags: { highway: 'raceway', sport: 'karting' } },
    ],
  };
  const idx = indexElements(data);
  const { ways } = selectTrackWays(idx, { discipline: 'kart' });
  assert.equal(ways.length, 1);
  assert.equal(ways[0].id, 323567529);
  const { loop } = extractPrimaryLoopFromGraph(ways, idx.nodes);
  assert.deepEqual(loop, [200, 201, 202, 203]);
}

// 2. Circuit relation selection (--rel / --layout) and public highway=* ways
{
  const ovalNodes = makeRectNodes(10, 39.79, -86.24, 0.01, 0.01);
  const rcNodes = makeRectNodes(20, 39.792, -86.238, 0.004, 0.004);
  const pitNodes = makeRectNodes(30, 39.791, -86.239, 0.001, 0.005);
  const imsData = {
    elements: [
      ...ovalNodes, ...rcNodes, ...pitNodes,
      { type: 'way', id: 1001, nodes: [10, 11, 12], tags: { highway: 'raceway' } },
      { type: 'way', id: 1002, nodes: [12, 13, 10], tags: { highway: 'raceway' } },
      { type: 'way', id: 2001, nodes: [20, 21, 22, 23, 20], tags: { highway: 'raceway' } },
      { type: 'way', id: 3001, nodes: [30, 31, 32, 33, 30], tags: { highway: 'raceway', service: 'pit_lane' } },
      {
        type: 'relation', id: 20573682,
        tags: { type: 'circuit', name: 'Indianapolis Motor Speedway 2026', surface: 'asphalt' },
        members: [{ type: 'way', ref: 1001, role: '' }, { type: 'way', ref: 1002, role: '' }],
      },
      {
        type: 'relation', id: 20573734,
        tags: { type: 'circuit', name: 'Indianapolis RC 2026', surface: 'asphalt' },
        members: [{ type: 'way', ref: 2001, role: '' }],
      },
      {
        type: 'relation', id: 20576994,
        tags: { type: 'circuit', name: 'Indianapolis Pitlane', surface: 'asphalt' },
        members: [{ type: 'way', ref: 3001, role: 'pit_lane' }],
      },
    ],
  };
  const imsIdx = indexElements(imsData);

  const byRel = selectTrackWays(imsIdx, { relId: 20573734 });
  assert.match(byRel.selectionSource, /20573734/);
  assert.deepEqual(byRel.ways.map(w => w.id), [2001]);

  const byLayout = selectTrackWays(imsIdx, { layout: 'RC' });
  assert.match(byLayout.selectionSource, /20573734/);
  assert.deepEqual(byLayout.ways.map(w => w.id), [2001]);

  const byOval = selectTrackWays(imsIdx, { discipline: 'oval' });
  assert.match(byOval.selectionSource, /20573682/);
  assert.deepEqual(byOval.ways.map(w => w.id), [1001, 1002]);

  // Street circuit with public highway=* ways
  const streetNodes = makeRectNodes(40, 43.73, 7.42, 0.003, 0.004);
  const streetData = {
    elements: [
      ...streetNodes,
      { type: 'way', id: 4001, nodes: [40, 41, 42], tags: { highway: 'primary', name: 'Boulevard Albert 1er' } },
      { type: 'way', id: 4002, nodes: [42, 43, 40], tags: { highway: 'residential', name: 'Rue Grimaldi' } },
      {
        type: 'relation', id: 99001,
        tags: { type: 'circuit', name: 'Circuit de Monaco' },
        members: [{ type: 'way', ref: 4001, role: '' }, { type: 'way', ref: 4002, role: '' }],
      },
    ],
  };
  const streetIdx = indexElements(streetData);
  const streetSel = selectTrackWays(streetIdx, { discipline: 'street', layout: 'Monaco' });
  assert.equal(streetSel.ways.length, 2);
  const streetLoop = extractPrimaryLoopFromGraph(streetSel.ways, streetIdx.nodes);
  assert.equal(streetLoop.loop.length, 4);
}

// 3. Multipolygon assembly (outer + inner holes) and graceful handling of broken open rings
{
  const lat0 = 40.0, lon0 = -86.0;
  const bounds = [-1000, -1000, 1000, 1000];
  const outerPts = [
    makeNode(1, 40.002, -86.002),
    makeNode(2, 40.002, -85.998),
    makeNode(3, 39.998, -85.998),
    makeNode(4, 39.998, -86.002),
  ];
  const innerPts = [
    makeNode(5, 40.001, -86.001),
    makeNode(6, 40.001, -85.999),
    makeNode(7, 39.999, -85.999),
    makeNode(8, 39.999, -86.001),
  ];

  // Valid multipolygon: 2-way outer + 1-way inner
  const validEnv = indexElements({
    elements: [
      ...outerPts, ...innerPts,
      { type: 'way', id: 10, nodes: [1, 2, 3] },
      { type: 'way', id: 11, nodes: [3, 4, 1] },
      { type: 'way', id: 12, nodes: [5, 6, 7, 8, 5] },
      {
        type: 'relation', id: 100,
        tags: { type: 'multipolygon', natural: 'wood' },
        members: [
          { type: 'way', ref: 10, role: 'outer' },
          { type: 'way', ref: 11, role: 'outer' },
          { type: 'way', ref: 12, role: 'inner' },
        ],
      },
    ],
  });
  const resValid = assembleEnvironment(validEnv, lon0, lat0, bounds);
  assert.equal(resValid.features.length, 1);
  assert.ok(resValid.features[0].outer.length >= 4);
  assert.equal(resValid.features[0].holes.length, 1);
  assert.equal(resValid.stats.mpHoles, 1);
  assert.equal(resValid.stats.mpBroken, 0);

  // Broken outer ring: does not throw, emits 0 polygons, increments mpBroken
  const brokenOuterEnv = indexElements({
    elements: [
      ...outerPts,
      { type: 'way', id: 20, nodes: [1, 2, 3] },
      {
        type: 'relation', id: 101,
        tags: { type: 'multipolygon', natural: 'wood' },
        members: [{ type: 'way', ref: 20, role: 'outer' }],
      },
    ],
  });
  const resBrokenOuter = assembleEnvironment(brokenOuterEnv, lon0, lat0, bounds);
  assert.equal(resBrokenOuter.features.length, 0);
  assert.equal(resBrokenOuter.stats.mpBroken, 1);

  // Valid outer + broken inner: emits outer with no holes, increments mpBroken
  const brokenInnerEnv = indexElements({
    elements: [
      ...outerPts, ...innerPts,
      { type: 'way', id: 30, nodes: [1, 2, 3, 4, 1] },
      { type: 'way', id: 31, nodes: [5, 6, 7] },
      {
        type: 'relation', id: 102,
        tags: { type: 'multipolygon', natural: 'wood' },
        members: [
          { type: 'way', ref: 30, role: 'outer' },
          { type: 'way', ref: 31, role: 'inner' },
        ],
      },
    ],
  });
  const resBrokenInner = assembleEnvironment(brokenInnerEnv, lon0, lat0, bounds);
  assert.equal(resBrokenInner.features.length, 1);
  assert.equal(resBrokenInner.features[0].holes, undefined);
  assert.equal(resBrokenInner.stats.mpBroken, 1);
}

// 4. Polygon clipping, RDP hairpin preservation, integer-meter rounding, and far-field micro-building pruning
{
  const bigSquare = [[-500, -500], [500, -500], [500, 500], [-500, 500]];
  const clipped = clipPolygon(bigSquare, [-100, -100, 100, 100]);
  assert.equal(polyArea(clipped), 40000);

  // Tight hairpin: straight -> 8 m radius 180-deg turn -> straight
  const hairpin = [];
  for (let x = -40; x <= 0; x += 2) hairpin.push([x, -8]);
  for (let i = 1; i < 24; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / 24;
    hairpin.push([8 * Math.cos(a), 8 * Math.sin(a)]);
  }
  for (let x = 0; x >= -40; x -= 2) hairpin.push([x, 8]);

  for (const eps of [0.5, 1.0]) {
    const simp = rdp(hairpin, eps);
    for (const pt of hairpin) {
      let minD = Infinity;
      for (let i = 0; i < simp.length - 1; i++) {
        minD = Math.min(minD, pointToSegDist(pt, simp[i], simp[i + 1]));
      }
      assert.ok(minD <= 1.0 + 1e-6, `hairpin deviation ${minD} exceeded 1.0 m at eps=${eps}`);
    }
  }

  // Integer-meter rounding + consecutive duplicate removal
  const rounded = roundIntPts([[1.2, 2.7], [1.4, 2.6], [10.4, -3.6]]);
  assert.deepEqual(rounded, [[1, 3], [10, -4]]);
  for (const [x, y] of rounded) {
    assert.ok(Number.isInteger(x) && Number.isInteger(y));
  }

  // Far-field micro-building pruning
  const trackPts = [[-50, 0], [50, 0], [50, 50], [-50, 50]];
  const features = [
    { kind: 'building', z: 80, outer: [[0, 198], [5, 198], [5, 203], [0, 203]] },       // 25 m², ~148 m from track -> drop
    { kind: 'building', z: 80, outer: [[0, 98], [5, 98], [5, 103], [0, 103]] },         // 25 m², ~48 m from track -> keep
    { kind: 'building', z: 80, outer: [[0, 195], [10, 195], [10, 205], [0, 205]] },     // 100 m², ~145 m from track -> keep
    { kind: 'grandstand', z: 85, outer: [[0, 198], [5, 198], [5, 203], [0, 203]] },     // 25 m² grandstand -> keep
  ];
  const pruned = pruneEnvironment(features, trackPts, { minBuildingArea: 40, farFieldDist: 120 });
  assert.equal(pruned.length, 3);
  assert.equal(pruned.some(f => f.kind === 'grandstand'), true);
}

// 5. 18-venue manifest check
{
  const expected = [
    'newcastle', 'southgarda', 'monza', 'silverstone', 'spa', 'monaco',
    'suzuka', 'lemans', 'sebring', 'daytonarc', 'longbeach', 'roadamerica',
    'indy', 'iowa', 'bristol', 'martinsville', 'daytona', 'talladega',
  ];
  const actual = VENUES.map(v => v.id);
  for (const id of expected) {
    assert.ok(actual.includes(id), `VENUES missing ${id}`);
  }
  assert.equal(VENUES.length, 18);
}

// 6. route=raceway / type=route+sport=motor selection & near-closed open-chain closing
{
  const pts = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 11) * 2 * Math.PI * 0.99;
    pts.push(makeNode(1000 + i, 43.735 + 0.004 * Math.sin(a), 7.425 + 0.004 * Math.cos(a)));
  }
  const data = {
    elements: [
      ...pts,
      { type: 'way', id: 5001, nodes: pts.map(p => p.id), tags: { highway: 'primary' } },
      { type: 'relation', id: 9001, tags: { type: 'route', route: 'raceway', name: 'Route Raceway' }, members: [{ type: 'way', ref: 5001, role: '' }] },
      { type: 'relation', id: 9002, tags: { type: 'route', route: 'road', sport: 'motor', name: 'Motor Route' }, members: [{ type: 'way', ref: 5001, role: '' }] },
    ],
  };
  const idx = indexElements(data);
  assert.equal(selectTrackWays(idx, { relId: 9001 }).ways.length, 1);
  assert.equal(selectTrackWays(idx, { relId: 9002 }).ways.length, 1);
  const { loop, lengthM } = extractPrimaryLoopFromGraph(selectTrackWays(idx, { relId: 9001 }).ways, idx.nodes);
  assert.equal(loop.length, 12);
  assert.ok(lengthM > 400);
}

console.log('osm-test: all assertions passed');
