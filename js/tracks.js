import { OSM_TRACKS } from './osm-data.js';

// Circuits. All 18 circuits use real-world OSM layouts from osm-data.js.
// base: lap time in game seconds; wear/crash: multipliers; pit: pit-lane time loss in seconds.
// corner: share of lap time decided by corner speed (vs straight speed); the speed profile is calibrated to it.

export const TRACKS = {
  newcastle: { corner: 0.6, n: 'New Castle Motorsports Park', loc: 'Indiana, USA', type: 'kart', base: 10, wear: 1, crash: 1.2, pit: 3 },
  southgarda: { corner: 0.62, n: 'South Garda Karting', loc: 'Lonato, Italy', type: 'kart', base: 11, wear: 1.1, crash: 1.2, pit: 3 },
  monza: { corner: 0.33, n: 'Monza', loc: 'Italy', type: 'road', base: 13, wear: .8, crash: 1, pit: 3, drsZones: [{ detect: 0.91, start: 0.97, end: 0.14 }, { detect: 0.48, start: 0.53, end: 0.67 }] },
  silverstone: { corner: 0.5, n: 'Silverstone', loc: 'United Kingdom', type: 'road', base: 14, wear: 1.1, crash: 1, pit: 3, drsZones: [{ detect: 0.29, start: 0.33, end: 0.39 }, { detect: 0.57, start: 0.61, end: 0.72 }] },
  spa: { corner: 0.47, n: 'Spa-Francorchamps', loc: 'Belgium', type: 'road', base: 16, wear: 1, crash: 1.1, pit: 3, drsZones: [{ detect: 0.19, start: 0.25, end: 0.39 }, { detect: 0.92, start: 0.97, end: 0.03 }] },
  monaco: { corner: 0.74, n: 'Monaco', loc: 'Monaco', type: 'street', base: 12, wear: .7, crash: 1.8, pit: 3.5, drsZones: [{ detect: 0.91, start: 0.98, end: 0.10 }] },
  suzuka: { corner: 0.57, n: 'Suzuka', loc: 'Japan', type: 'road', base: 14, wear: 1.15, crash: 1, pit: 3, drsZones: [{ detect: 0.94, start: 0.02, end: 0.17 }] },
  lemans: { corner: 0.28, n: 'Circuit de la Sarthe', loc: 'Le Mans, France', type: 'road', base: 22, wear: .9, crash: 1, pit: 4, drsZones: [{ detect: 0.15, start: 0.18, end: 0.32 }, { detect: 0.57, start: 0.61, end: 0.73 }] },
  sebring: { corner: 0.5, n: 'Sebring', loc: 'Florida, USA', type: 'road', base: 15, wear: 1.25, crash: 1.1, pit: 3, drsZones: [{ detect: 0.76, start: 0.80, end: 0.92 }, { detect: 0.96, start: 0.01, end: 0.10 }] },
  daytonarc: { corner: 0.32, n: 'Daytona Road Course', loc: 'Florida, USA', type: 'road', base: 15, wear: 1, crash: 1.2, pit: 3, drsZones: [{ detect: 0.88, start: 0.93, end: 0.10 }, { detect: 0.55, start: 0.60, end: 0.71 }] },
  longbeach: { corner: 0.58, n: 'Long Beach', loc: 'California, USA', type: 'street', base: 12, wear: .9, crash: 1.5, pit: 3.5, drsZones: [{ detect: 0.94, start: 0.99, end: 0.10 }, { detect: 0.38, start: 0.42, end: 0.53 }] },
  roadamerica: { corner: 0.4, n: 'Road America', loc: 'Wisconsin, USA', type: 'road', base: 16, wear: 1, crash: 1, pit: 3, drsZones: [{ detect: 0.73, start: 0.77, end: 0.93 }, { detect: 0.01, start: 0.05, end: 0.19 }] },
  indy: { corner: 0.1, n: 'Indianapolis', loc: 'Indiana, USA', type: 'oval', base: 9, wear: .8, crash: 1.2, pit: 2.5, bank: 9 },
  iowa: { corner: 0.2, n: 'Iowa Speedway', loc: 'Iowa, USA', type: 'oval', base: 7, wear: 1.2, crash: 1.3, pit: 2.5, bank: 14 },
  bristol: { corner: 0.38, n: 'Bristol', loc: 'Tennessee, USA', type: 'oval', base: 6, wear: 1.3, crash: 1.6, pit: 2.5, bank: 26 },
  martinsville: { corner: 0.48, n: 'Martinsville', loc: 'Virginia, USA', type: 'oval', base: 7, wear: 1.2, crash: 1.5, pit: 2.5, bank: 12 },
  daytona: { corner: 0.05, n: 'Daytona', loc: 'Florida, USA', type: 'oval', draft: 2.2, base: 10, wear: .9, crash: 1.8, pit: 2.5, bank: 31 },
  talladega: { corner: 0.03, n: 'Talladega', loc: 'Alabama, USA', type: 'oval', draft: 2.6, base: 11, wear: .85, crash: 2.2, pit: 2.5, bank: 33 },
};
for (const [id, t] of Object.entries(TRACKS)) {
  t.id = id;
  t.pts = OSM_TRACKS[id].pts;
  t.env = OSM_TRACKS[id].env;
}

export function trackPoints(t) {
  return t.pts;
}
