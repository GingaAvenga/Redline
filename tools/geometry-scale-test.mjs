import assert from 'node:assert/strict';
import { TRACKS } from '../js/tracks.js';
import { geo } from '../js/geometry.js';
import { TIER } from '../js/data.js';
import { playerStats, aiStats } from '../js/skills.js';
import { newRace } from '../js/sim.js';
import { buildEnvCache } from '../js/render-env.js';
import { makeTrackClearance, makeTreeClearance, TREE_BARRIER_MARGIN } from '../js/track3d-math.js';

const EXPECTED_HW = { road: 7.5, street: 6.0, kart: 4.5, oval: 11.0 };

// 1. All 18 tracks have real-meter half-widths and ds <= 9
for (const t of Object.values(TRACKS)) {
  const G = geo(t);
  assert.equal(G.hw, EXPECTED_HW[t.type], `${t.id} G.hw should be ${EXPECTED_HW[t.type]}, got ${G.hw}`);
  assert.ok(G.ds <= 9, `${t.id} G.ds should be <= 9, got ${G.ds}`);
}

// 2. Synthetic 90-degree corner track is smoothed by centripetal Catmull-Rom
{
  const synth = {
    id: 'synth-90',
    type: 'road',
    corner: 0.5,
    base: 10,
    pts: [[0, 0], [100, 0], [100, 100], [0, 100]],
  };
  const G = geo(synth);
  let maxTurn = 0;
  for (let i = 0; i < G.N; i++) {
    const d = G.ang[(i + 1) % G.N] - G.ang[i];
    const turn = Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
    if (turn > maxTurn) maxTurn = turn;
  }
  assert.ok(maxTurn < Math.PI / 2, `maxTurn ${maxTurn} should be < Math.PI / 2`);
  assert.ok(maxTurn < 0.6, `maxTurn ${maxTurn} should be < 0.6 rad`);
}

// 3. Real-meter car sizing in newRace for Monza (GP) and Le Mans (Hypercar)
{
  let seed = 1;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const makeCrew = tier => {
    const st = playerStats(tier, {});
    const player = { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, mode: 'normal', ballast: 1 };
    const ai = Array.from({ length: 9 }, (_, i) => ({
      name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: aiStats(tier, rng, i),
    }));
    return { player, ai };
  };

  const gp = makeCrew(TIER.gp);
  const rMonza = newRace(TIER.gp, TRACKS.monza, gp.player, gp.ai, rng);
  assert.ok(rMonza.L >= 4 && rMonza.L <= 6, `Monza GP R.L=${rMonza.L} should be in [4, 6]`);
  assert.ok(rMonza.W < rMonza.G.hw, `Monza GP R.W=${rMonza.W} should be < G.hw=${rMonza.G.hw}`);

  const hyp = makeCrew(TIER.hyper);
  const rLemans = newRace(TIER.hyper, TRACKS.lemans, hyp.player, hyp.ai, rng);
  assert.ok(rLemans.L >= 4 && rLemans.L <= 6, `Le Mans Hyper R.L=${rLemans.L} should be in [4, 6]`);
  assert.ok(rLemans.W < rLemans.G.hw, `Le Mans Hyper R.W=${rLemans.W} should be < G.hw=${rLemans.G.hw}`);
}

// IRL barrier geometry checks across all 18 tracks
{
  for (const t of Object.values(TRACKS)) {
    const G = geo(t);
    assert.equal(G.wallPos.length, G.N, `${t.id} wallPos length`);
    assert.equal(G.wallNeg.length, G.N, `${t.id} wallNeg length`);
    assert.equal(G.wallFromOsm.length, G.N, `${t.id} wallFromOsm length`);
    for (let i = 0; i < G.N; i++) {
      if (t.type === 'street') {
        assert.ok(Math.abs(G.wallPos[i] - G.hw * 1.16) < 1e-6 && Math.abs(G.wallNeg[i] - G.hw * 1.16) < 1e-6, `${t.id} street wall mismatch`);
      } else if (t.type === 'oval') {
        const outer = G.pitSide > 0 ? G.wallNeg[i] : G.wallPos[i];
        const inner = G.pitSide > 0 ? G.wallPos[i] : G.wallNeg[i];
        assert.ok(Math.abs(outer - G.hw * 1.12) < 1e-6, `${t.id} oval outer wall mismatch`);
        assert.ok(inner >= G.hw * 1.55 - 1e-6, `${t.id} oval inner wall too close: ${inner}`);
      } else {
        assert.ok(G.wallPos[i] >= G.hw + 2.0 - 1e-6 && G.wallNeg[i] >= G.hw + 2.0 - 1e-6, `${t.id} road/kart wall too close`);
      }
    }
  }
  for (const id of ['spa', 'sebring']) {
    const G = geo(TRACKS[id]);
    let covered = 0;
    for (let i = 0; i < G.N; i++) if (G.wallFromOsm[i] !== 0) covered++;
    assert.ok(covered / G.N > 0.5, `${id} expected >50% OSM barrier coverage, got ${(100 * covered / G.N).toFixed(1)}%`);
  }
}

// Real-world winding & pit-straight alignment
{
  const gMon = geo(TRACKS.monaco);
  let area2 = 0;
  for (let i = 0; i < gMon.N; i++) {
    const j = (i + 1) % gMon.N;
    area2 += gMon.cx[i] * gMon.cy[j] - gMon.cx[j] * gMon.cy[i];
  }
  assert.ok(area2 > 0, `Monaco must run clockwise (+area2), got ${area2.toFixed(0)}`);
  for (const id of ['monaco', 'spa', 'silverstone', 'monza', 'suzuka']) {
    const G = geo(TRACKS[id]);
    assert.equal(G.pitSide, 1, `${id} pitSide should be 1 (inside/right)`);
    let maxKPit = 0;
    for (let i = 0; i < G.N; i++) {
      const sRel = ((((i * G.ds + G.L * 0.5) % G.L) + G.L) % G.L) - G.L * 0.5;
      if (sRel >= G.pit.limitStartS && sRel <= G.pit.limitEndS) maxKPit = Math.max(maxKPit, G.ks[i]);
    }
    assert.ok(maxKPit < 0.005, `${id} pit straight max curvature ${maxKPit.toFixed(4)} should be < 0.005`);
  }
}

// DRS-zone straightness and detect-point checks across all 18 tracks
{
  for (const t of Object.values(TRACKS)) {
    const G = geo(t);
    for (const [idx, z] of (t.drsZones || []).entries()) {
      assert.ok(z.detect >= 0 && z.detect < 1, `${t.id} z${idx} detect out of range: ${z.detect}`);
      assert.ok(z.start >= 0 && z.start < 1, `${t.id} z${idx} start out of range: ${z.start}`);
      assert.ok(z.end >= 0 && z.end < 1, `${t.id} z${idx} end out of range: ${z.end}`);
      const detectToStart = (z.start - z.detect + 1) % 1;
      assert.ok(detectToStart > 0 && detectToStart < 0.2, `${t.id} z${idx} detect->start=${detectToStart.toFixed(3)} invalid`);
      const iStart = Math.floor(z.start * G.N) % G.N;
      const iEnd = Math.floor(z.end * G.N) % G.N;
      let maxCn = 0;
      let sumCn = 0;
      let cnt = 0;
      let i = iStart;
      while (true) {
        const c = G.cn[i];
        if (c > maxCn) maxCn = c;
        sumCn += c;
        cnt++;
        if (i === iEnd) break;
        i = (i + 1) % G.N;
        assert.ok(cnt <= G.N, `${t.id} z${idx} loop exceeded G.N`);
      }
      const avgCn = sumCn / cnt;
      assert.ok(maxCn < 0.25, `${t.id} z${idx} maxCn=${maxCn.toFixed(3)} should be < 0.25`);
      assert.ok(avgCn < 0.12, `${t.id} z${idx} avgCn=${avgCn.toFixed(3)} should be < 0.12`);
    }
  }
}

// Smooth minimum-curvature racing-line checks (no ringing, 0.82*hw apex use, finite derivatives)
{
  const countRevs = (line, eps) => {
    let prev = 0, revs = 0;
    for (let i = 0; i < line.length; i++) {
      const diff = line[(i + 1) % line.length] - line[i];
      if (Math.abs(diff) <= eps) continue;
      const s = diff > 0 ? 1 : -1;
      if (prev && s !== prev) revs++;
      prev = s;
    }
    return revs;
  };
  const gDay = geo(TRACKS.daytona);
  let maxStepDay = 0;
  for (let i = 0; i < gDay.N; i++) maxStepDay = Math.max(maxStepDay, Math.abs(gDay.line[(i + 1) % gDay.N] - gDay.line[i]));
  assert.ok(maxStepDay < 0.8, `Daytona max racing-line step ${maxStepDay.toFixed(3)}m should be < 0.8m`);
  assert.ok(countRevs(gDay.line, 0.05) <= 12, `Daytona 5cm direction reversals (${countRevs(gDay.line, 0.05)}) should be <= 12`);

  const gMon = geo(TRACKS.monaco);
  let maxStepMon = 0;
  for (let i = 0; i < gMon.N; i++) maxStepMon = Math.max(maxStepMon, Math.abs(gMon.line[(i + 1) % gMon.N] - gMon.line[i]));
  assert.ok(maxStepMon < 2.2, `Monaco max racing-line step ${maxStepMon.toFixed(3)}m should be < 2.2m`);

  const gMz = geo(TRACKS.monza);
  let maxApexRatio = 0;
  for (let i = 0; i < gMz.N; i++) maxApexRatio = Math.max(maxApexRatio, Math.abs(gMz.line[i]) / gMz.hw);
  assert.ok(maxApexRatio >= 0.78 && maxApexRatio <= 1.05, `Monza apex ratio ${maxApexRatio.toFixed(3)} should be in [0.78, 1.05]`);
  assert.ok(gMz.line[108] < -3.5 && gMz.line[116] > 1.5 && gMz.line[121] < -4.0 && gMz.line[131] > 2.5,
    `Monza Rettifilo must follow outside-apex-apex-outside line, got [${gMz.line[108].toFixed(1)}, ${gMz.line[116].toFixed(1)}, ${gMz.line[121].toFixed(1)}, ${gMz.line[131].toFixed(1)}]`);
  assert.ok(gMz.line[628] < -4.5 && gMz.line[646] > 4.5 && gMz.line[688] < -1.5,
    `Monza Parabolica must follow outside-apex-outside line, got [${gMz.line[628].toFixed(1)}, ${gMz.line[646].toFixed(1)}, ${gMz.line[688].toFixed(1)}]`);
  assert.ok(Number.isFinite(gMz.lineD1[100]) && Number.isFinite(gMz.signedK[100]), 'lineD1 and signedK must be finite');

  // Tight hairpin racing-line arc-length curvature (Spa La Source, i=40)
  const gSpa = geo(TRACKS.spa);
  const rSpa = newRace(TIER.f2, TRACKS.spa, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st: playerStats(TIER.f2, {}), mode: 'normal', ballast: 1 }, [], () => 0.5);
  assert.ok(gSpa.ks[40] > 0.08, `Spa La Source ks[40]=${gSpa.ks[40].toFixed(4)} should reflect true racing-line arc length (> 0.08)`);
  assert.ok(rSpa.kLocal[40] > 0.11, `Spa La Source kLocal[40]=${rSpa.kLocal[40].toFixed(4)} should be > 0.11`);
  assert.ok(rSpa.corridorSignedK[40] > 0.09, `Spa La Source corridorSignedK[40]=${rSpa.corridorSignedK[40].toFixed(4)} should be > 0.09`);
  assert.ok(rSpa.inMax[40] < gSpa.hw, `Spa La Source inMax[40]=${rSpa.inMax[40].toFixed(2)}m should be < hw=${gSpa.hw}m`);
}

// Tree barrier-clearance check across all 18 tracks (global segment check, OSM + procedural groves)
{
  const hashStr = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  };
  const mulberry32 = (a) => () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (const T of Object.values(TRACKS)) {
    const G = geo(T);
    const envCache = buildEnvCache(T.env);
    const clearance = makeTrackClearance(G);
    const isTreeClear = makeTreeClearance({ clearance, envCache });
    const accepted = [];
    for (const item of envCache) {
      if (item.f.outer && item.kind === 'forest' && item.trees) {
        for (const tr of item.trees) {
          if (isTreeClear(tr.wx, tr.wy)) accepted.push(tr);
        }
      }
    }
    if (T.type !== 'street' && accepted.length < 140) {
      const rng = mulberry32(hashStr(T.id || 'trees'));
      const [bx0, by0, bx1, by1] = G.bounds, pad = Math.max(80, (bx1 - bx0) * 0.35), groveCenters = [];
      for (let g = 0; g < 36 && groveCenters.length < 22; g++) {
        const gx = bx0 - pad + rng() * (bx1 - bx0 + pad * 2), gy = by0 - pad + rng() * (by1 - by0 + pad * 2);
        if (isTreeClear(gx, gy, { buildingPad: 10 })) groveCenters.push([gx, gy]);
      }
      for (const [gx, gy] of groveCenters) {
        const count = 5 + Math.floor(rng() * 7);
        for (let t = 0; t < count; t++) {
          const a = rng() * Math.PI * 2, rad = 3.5 + rng() * 20, tx = gx + Math.cos(a) * rad, ty = gy + Math.sin(a) * rad;
          if (isTreeClear(tx, ty, { buildingPad: 5 })) accepted.push({ wx: tx, wy: ty });
        }
      }
    }
    // Brute-force verify every accepted tree against every track segment
    for (const tr of accepted) {
      for (let i = 0; i < G.N; i++) {
        const j = (i + 1) % G.N;
        const ax = G.cx[i], ay = G.cy[i], bx = G.cx[j], by = G.cy[j];
        const abx = bx - ax, aby = by - ay, len2 = abx * abx + aby * aby;
        const u = len2 > 1e-9 ? Math.max(0, Math.min(1, ((tr.wx - ax) * abx + (tr.wy - ay) * aby) / len2)) : 0;
        const dx = tr.wx - (ax + abx * u), dy = tr.wy - (ay + aby * u);
        const dist = Math.hypot(dx, dy);
        const nx = G.nx[i] * (1 - u) + G.nx[j] * u, ny = G.ny[i] * (1 - u) + G.ny[j] * u;
        const wall = (dx * nx + dy * ny) >= 0
          ? G.wallPos[i] * (1 - u) + G.wallPos[j] * u
          : G.wallNeg[i] * (1 - u) + G.wallNeg[j] * u;
        assert.ok(dist > wall + TREE_BARRIER_MARGIN - 1e-6,
          `${T.id}: tree (${tr.wx.toFixed(1)}, ${tr.wy.toFixed(1)}) violates barrier clearance at seg ${i} (dist=${dist.toFixed(2)} <= wall=${wall.toFixed(2)} + ${TREE_BARRIER_MARGIN})`);
      }
      assert.ok(clearance.pitClearance(tr.wx, tr.wy) > 3.5 - 1e-6,
        `${T.id}: tree (${tr.wx.toFixed(1)}, ${tr.wy.toFixed(1)}) violates pit clearance`);
    }
  }
}

console.log('geometry-scale-test: all assertions passed');
