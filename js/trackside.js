// Fixed broadcast positions in track metres. All cars and laps use the same
// plan. Only the choice of post, pan and focal length change during a race.
import { pose } from './geometry.js';
import { makeTrackClearance } from './track3d-math.js';
import { inPoly, bboxOfPoints } from './render-env.js';
import { TRACKS } from './tracks.js';

const plans = new WeakMap();
const wrap = (s, length) => ((s % length) + length) % length;
const MIN_HOLD = 3.6;

export function holdingPost(post, time) {
  return !!post && time >= post.lastT && time - post.lastT <= 1.25 && time - post.t < MIN_HOLD;
}

function placePost(G, start, end, index, clearance, buildings) {
  const { N, ds, L, hw, pit, pitSide, type } = G;
  const oval = type === 'oval', street = type === 'street';
  const length = end - start;
  const samples = [];
  const high = index % 2 === 0;
  const flagSpacing = L / Math.min(90, Math.ceil(L / 64));
  let turn = 0;
  for (let j = start; j < end; j++) {
    const i = wrap(j, N);
    turn += Math.abs(G.signedK[i]) * ds;
    samples.push(pose(G, j * ds, G.line[i]));
  }

  // Compare sightlines from both sides of the braking zone and exit.
  // A car behind the local tangent of the wall is hard to follow from
  // a low post. Prefer the outside, particularly in a linked sequence.
  let best = null, bestScore = -Infinity;
  for (let j = start + Math.floor(length * .26); j < end; j++) {
    const i = wrap(j, N), s = i * ds;
    const sr = s > L / 2 ? s - L : s;
    const phase = (j - start) / length;
    const reach = Math.max(1, Math.round((type === 'kart' ? 10 : 26) / ds));
    const bend = Math.sin(G.ang[wrap(i + 1, N)] - G.ang[wrap(i - reach, N)]);
    for (const side of [-1, 1]) {
      if (side === pitSide && sr > pit.entryStartS - 12 && sr < pit.exitEndS + 12) continue;
      const wall = side > 0 ? G.wallPos[i] : G.wallNeg[i];
      const d = side * (wall + (high ? 1.9 : street ? 1 : 1.4));
      const p = pose(G, s, d);
      if (clearance.asphaltClearance(p.x, p.y) < 1 || clearance.pitClearance(p.x, p.y) < 1.4) continue;
      const nx = side * Math.sin(p.a), ny = -side * Math.cos(p.a);
      let blind = 0;
      for (const q of samples) {
        const inward = (q.x - p.x) * nx + (q.y - p.y) * ny;
        if (inward < hw * .5) blind++;
      }
      const hidden = blind / length;
      const outside = -side * bend;
      const occupied = buildings.find(({ f, bounds: b }) => p.x >= b.minX && p.x <= b.maxX &&
        p.y >= b.minY && p.y <= b.maxY && inPoly(p.x, p.y, f.outer, f.holes));
      // Enclosed ovals can have a stadium roof around the entire outside wall.
      if (occupied && (!oval || occupied.f.kind === 'water')) continue;
      const nearFlag = Math.abs(s - Math.round(s / flagSpacing) * flagSpacing) < 5;
      const score = outside + G.cn[i] * .18 - hidden * (high ? 3 : 6)
        - Math.abs(phase - (high ? .58 : .76)) * 1.65 - (nearFlag ? .45 : 0)
        - (oval && side === pitSide ? 8 : 0) - (occupied ? 16 : 0);
      if (score <= bestScore) continue;
      const height = occupied ? 12 : high ? Math.min(12, 7 + 1.8 * turn + hidden * 4) : Math.min(3.8, 2.6 + turn + hidden * 3);
      best = { s, d, height };
      bestScore = score;
    }
  }
  if (!best) throw new Error('No trackside camera site on ' + G.id);
  return best;
}

export function tracksideSectors(G) {
  if (plans.has(G)) return plans.get(G);
  const { N, ds, type } = G;
  // Divide the lap by estimated time, then slide the cuts away from
  // apexes. The timing line runs through a shot rather than ending one.
  const pace = type === 'kart' ? 32 : type === 'street' ? 63 : type === 'oval' ? 83 : 77;
  const time = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) time[i + 1] = time[i] + ds / (pace * Math.max(.32, G.v[i]));
  const count = Math.max(3, Math.round(time[N] / 7.4));
  const duration = time[N] / count;
  const edges = [];
  let i = 0;
  for (let k = 0; k < count; k++) {
    const target = (k + .5) * duration;
    let best = Infinity, edge = i;
    while (i < N - 1 && time[i] < target - .22 * duration) i++;
    for (; i < N && time[i] < target + .22 * duration; i++) {
      const offset = Math.abs(time[i] - target) / duration;
      // A momentarily straight tangent between two apexes is still part of the complex.
      const reach = Math.round(.65 * pace / ds);
      const bend = Math.max(G.cn[i], G.cn[wrap(i - reach, N)], G.cn[wrap(i + reach, N)]);
      const cost = offset + .32 * bend + Math.min(.16, 12 * Math.abs(G.signedK[i]));
      if (cost < best) { best = cost; edge = i; }
    }
    edges.push(edge);
  }
  const clearance = makeTrackClearance(G);
  const buildings = (TRACKS[G.id]?.env || [])
    .filter(f => f.outer && (f.kind === 'building' || f.kind === 'grandstand' || f.kind === 'water'))
    .filter(f => f.kind === 'water' || clearance.isPolyClear(f.outer, f.kind === 'building' ? 1.3 : 1.2, f.holes))
    .map(f => ({ f, bounds: bboxOfPoints(f.outer) }));
  const sectors = edges.map((end, k) => {
    const start = k ? edges[k - 1] : edges[count - 1] - N;
    const site = placePost(G, start, end, k, clearance, buildings);
    const overlap = (end - start) * ds * .22;
    return { ...site, start: start * ds, end: end * ds, overlap };
  });
  plans.set(G, sectors);
  return sectors;
}

export function tracksideShot(previous, R, car) {
  const { G, t } = R;
  const sectors = tracksideSectors(G);
  // Use the physical location for camera choice, even when the director
  // picks a car a lap down. Unwrap around the last frame for hysteresis.
  const same = previous && previous.sectors === sectors && t >= previous.lastT && t - previous.lastT <= 1.25;
  const travel = same ? car.s + Math.round((previous.travel - car.s) / G.L) * G.L : car.s;
  // A seek or a cut to a distant pack should acquire immediately.
  const continuous = same && Math.abs(travel - previous.travel) <= 6 * R.L + 115 * (t - previous.lastT);
  if (continuous) {
    if (travel >= previous.from && (travel < previous.until || holdingPost(previous, t))) {
      previous.lastT = t;
      previous.travel = travel;
      return previous;
    }
  }
  const s = wrap(travel - sectors[0].start, G.L) + sectors[0].start;
  let k = sectors.findIndex(site => s < site.end);
  if (k < 0) k = 0;
  let site = sectors[k];
  // On a fresh cut, prefer the incoming camera in the overlap. A car
  // already being tracked stays on the outgoing camera through that zone.
  if (s >= site.end - site.overlap) k = (k + 1) % sectors.length;
  site = sectors[k];
  const outgoing = sectors[wrap(k - 1, sectors.length)];
  const lap = Math.round((travel - (site.start + site.end) * .5) / G.L);
  return { s: site.s, d: site.d, height: site.height, site, sectors,
    from: site.start + lap * G.L - outgoing.overlap - 6 * R.L,
    until: site.end + lap * G.L, t, lastT: t, travel };
}
