import { OSM_TRACKS } from './osm-data.js';

// Circuits. All 18 circuits use real-world OSM layouts from osm-data.js.
// base: lap time in game seconds; wear/crash: multipliers; pit: pit-lane time loss in seconds.
// corner: share of lap time decided by corner speed (vs straight speed); the speed profile is calibrated to it.

// Data-driven surface deformation profiles for trackside grass verges and future rally stages.
// troughColor / bermColor are linear RGB triples; roughness values are PBR roughness in [0, 1].
export const SURFACE_PROFILES = {
  grass: {
    id: 'grass',
    deformRate: 1.0,
    maxDepthM: 0.065,
    maxBermM: 0.020,
    troughColor: [0.065, 0.036, 0.015],
    bermColor: [0.145, 0.088, 0.038],
    troughRoughness: 0.72,
    bermRoughness: 0.94,
  },
  dirt: {
    id: 'dirt',
    deformRate: 1.25,
    maxDepthM: 0.085,
    maxBermM: 0.028,
    troughColor: [0.115, 0.068, 0.032],
    bermColor: [0.220, 0.142, 0.072],
    troughRoughness: 0.84,
    bermRoughness: 0.95,
  },
  gravel: {
    id: 'gravel',
    deformRate: 0.90,
    maxDepthM: 0.055,
    maxBermM: 0.024,
    troughColor: [0.165, 0.150, 0.132],
    bermColor: [0.275, 0.252, 0.222],
    troughRoughness: 0.90,
    bermRoughness: 0.96,
  },
  mud: {
    id: 'mud',
    deformRate: 1.65,
    maxDepthM: 0.120,
    maxBermM: 0.038,
    troughColor: [0.042, 0.025, 0.012],
    bermColor: [0.092, 0.056, 0.026],
    troughRoughness: 0.42,
    bermRoughness: 0.78,
  },
  snow: {
    id: 'snow',
    deformRate: 1.40,
    maxDepthM: 0.110,
    maxBermM: 0.042,
    troughColor: [0.460, 0.520, 0.620],
    bermColor: [0.760, 0.800, 0.860],
    troughRoughness: 0.58,
    bermRoughness: 0.88,
  },
};

export function getSurfaceProfile(name) {
  return (name && SURFACE_PROFILES[name]) || SURFACE_PROFILES.grass;
}

export function isDeformableRoadSurface(roadSurface) {
  return !!(roadSurface && roadSurface !== 'tarmac' && SURFACE_PROFILES[roadSurface]);
}

export const TRACKS = {
  newcastle: { corner: 0.6, n: 'New Castle Motorsports Park', loc: 'Indiana, USA', type: 'kart', base: 10, wear: 1, crash: 1.2, pit: 3 },
  southgarda: { corner: 0.62, n: 'South Garda Karting', loc: 'Lonato, Italy', type: 'kart', base: 11, wear: 1.1, crash: 1.2, pit: 3 },
  monza: { corner: 0.33, n: 'Monza', loc: 'Italy', type: 'road', base: 13, wear: .8, crash: 1, pit: 3, pitSide: 1, drsZones: [{ detect: 0.91, start: 0.97, end: 0.14 }, { detect: 0.48, start: 0.53, end: 0.67 }] },
  silverstone: { corner: 0.5, n: 'Silverstone', loc: 'United Kingdom', type: 'road', base: 14, wear: 1.1, crash: 1, pit: 3, sfFrac: 0.902, pitSide: 1, drsZones: [{ detect: 0.17, start: 0.21, end: 0.29 }, { detect: 0.67, start: 0.71, end: 0.81 }] },
  spa: { corner: 0.47, n: 'Spa-Francorchamps', loc: 'Belgium', type: 'road', base: 16, wear: 1, crash: 1.1, pit: 3, sfFrac: 0.067, pitSide: 1, drsZones: [{ detect: 0.16, start: 0.22, end: 0.32 }, { detect: 0.92, start: 0.98, end: 0.03 }] },
  monaco: { corner: 0.74, n: 'Monaco', loc: 'Monaco', type: 'street', base: 12, wear: .7, crash: 1.8, pit: 3.5, reverse: true, sfFrac: 0.785, pitSide: 1, drsZones: [{ detect: 0.91, start: 0.975, end: 0.035 }] },
  suzuka: { corner: 0.57, n: 'Suzuka', loc: 'Japan', type: 'road', base: 14, wear: 1.15, crash: 1, pit: 3, sfFrac: 0.370, pitSide: 1, drsZones: [{ detect: 0.91, start: 0.95, end: 0.06 }] },
  lemans: { corner: 0.28, n: 'Circuit de la Sarthe', loc: 'Le Mans, France', type: 'road', base: 22, wear: .9, crash: 1, pit: 4, sfFrac: 0.040, pitSide: 1, drsZones: [{ detect: 0.12, start: 0.15, end: 0.28 }, { detect: 0.54, start: 0.57, end: 0.69 }] },
  sebring: { corner: 0.5, n: 'Sebring', loc: 'Florida, USA', type: 'road', base: 15, wear: 1.25, crash: 1.1, pit: 3, sfFrac: 0.045, pitSide: 1, drsZones: [{ detect: 0.71, start: 0.75, end: 0.88 }, { detect: 0.92, start: 0.96, end: 0.06 }] },
  daytonarc: { corner: 0.32, n: 'Daytona Road Course', loc: 'Florida, USA', type: 'road', base: 15, wear: 1, crash: 1.2, pit: 3, pitSide: -1, drsZones: [{ detect: 0.88, start: 0.93, end: 0.10 }, { detect: 0.55, start: 0.60, end: 0.71 }] },
  longbeach: { corner: 0.58, n: 'Long Beach', loc: 'California, USA', type: 'street', base: 12, wear: .9, crash: 1.5, pit: 3.5, sfFrac: 0.045, pitSide: -1, drsZones: [{ detect: 0.10, start: 0.14, end: 0.23 }, { detect: 0.32, start: 0.375, end: 0.49 }] },
  roadamerica: { corner: 0.4, n: 'Road America', loc: 'Wisconsin, USA', type: 'road', base: 16, wear: 1, crash: 1, pit: 3, sfFrac: 0.865, pitSide: 1, drsZones: [{ detect: 0.14, start: 0.19, end: 0.33 }, { detect: 0.87, start: 0.91, end: 0.07 }] },
  indy: { corner: 0.1, n: 'Indianapolis', loc: 'Indiana, USA', type: 'oval', base: 9, wear: .8, crash: 1.2, pit: 2.5, bank: 9, sfFrac: 0.280, pitSide: -1 },
  iowa: { corner: 0.2, n: 'Iowa Speedway', loc: 'Iowa, USA', type: 'oval', base: 7, wear: 1.2, crash: 1.3, pit: 2.5, bank: 14 },
  bristol: { corner: 0.38, n: 'Bristol', loc: 'Tennessee, USA', type: 'oval', base: 6, wear: 1.3, crash: 1.6, pit: 2.5, bank: 26 },
  martinsville: { corner: 0.48, n: 'Martinsville', loc: 'Virginia, USA', type: 'oval', base: 7, wear: 1.2, crash: 1.5, pit: 2.5, bank: 12 },
  daytona: { corner: 0.05, n: 'Daytona', loc: 'Florida, USA', type: 'oval', draft: 2.2, base: 10, wear: .9, crash: 1.8, pit: 2.5, bank: 31 },
  talladega: { corner: 0.03, n: 'Talladega', loc: 'Alabama, USA', type: 'oval', draft: 2.6, base: 11, wear: .85, crash: 2.2, pit: 2.5, bank: 33 },
};
function orientPoints(orig, reverse, sfFrac) {
  let pts = reverse ? [...orig].reverse() : orig;
  if (!sfFrac) return pts;
  const n = pts.length, cum = [0];
  for (let i = 1; i <= n; i++) {
    const a = pts[i - 1], b = pts[i % n];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const L = cum[n], target = (((sfFrac % 1) + 1) % 1) * L;
  let k = 0;
  while (k + 1 < n && cum[k + 1] < target) k++;
  const segL = cum[k + 1] - cum[k];
  const f = segL > 1e-6 ? (target - cum[k]) / segL : 0;
  const a = pts[k], b = pts[(k + 1) % n];
  const p0 = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  return [p0, ...pts.slice(k + 1), ...pts.slice(0, k + 1)];
}
for (const [id, t] of Object.entries(TRACKS)) {
  t.id = id;
  t.roadSurface = t.roadSurface || 'tarmac';
  t.pts = orientPoints(OSM_TRACKS[id].pts, t.reverse, t.sfFrac);
  t.env = OSM_TRACKS[id].env;
}

export function trackPoints(t) {
  return t.pts;
}
