// Game content: tiers, career branches, upgrades, liveries, names.
// Everything here is data so new series and teams can be added without touching game logic.

// Car footprint: real length lm in meters, width w as a fraction of length. Shared by physics and drawing.
export const CAR = { kart: { lm: 2.0, w: .62 }, formula: { lm: 4.8, w: .42 }, gp: { lm: 5.5, w: .4 }, indy: { lm: 5.1, w: .42 }, gt: { lm: 4.6, w: .47 }, proto: { lm: 4.75, w: .46 }, hyper: { lm: 5.0, w: .47 }, stock: { lm: 4.9, w: .46 }, truck: { lm: 5.2, w: .47 } };

// Normalized body-frame compound colliders (units of halfL, halfW) mapped 1:1 to OPEN_WHEEL_SLOTS in cars3d.js.
const openShapes = (wingW, podLy, podHw, rwW) => [
  { kind: 'chassis', slot: 'engineCover', lx: -0.66, ly: 0, hl: 0.22, hw: 0.24 },
  { kind: 'chassis', slot: 'sidepods',    lx: -0.11, ly:  podLy, hl: 0.35, hw: podHw },
  { kind: 'chassis', slot: 'sidepods',    lx: -0.11, ly: -podLy, hl: 0.35, hw: podHw },
  { kind: 'chassis', slot: 'monocoque',   lx: -0.06, ly: 0, hl: 0.38, hw: 0.28 },
  { kind: 'chassis', slot: 'monocoque',   lx:  0.64, ly: 0, hl: 0.32, hw: 0.16 },
  { kind: 'wing',    slot: 'frontWing',   lx:  0.92, ly: 0, hl: 0.10, hw: wingW, front: true },
  { kind: 'wing',    slot: 'rearWing',    lx: -0.93, ly: 0, hl: 0.08, hw: rwW, front: false },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx:  0.55, ly:  0.83, hl: 0.144, hw: 0.175, front: true,  right: false, ci: 0 },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx:  0.55, ly: -0.83, hl: 0.144, hw: 0.175, front: true,  right: true,  ci: 1 },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx: -0.68, ly:  0.83, hl: 0.152, hw: 0.215, front: false, right: false, ci: 2 },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx: -0.68, ly: -0.83, hl: 0.152, hw: 0.215, front: false, right: true,  ci: 3 },
];
const kartShapes = [
  { kind: 'chassis', slot: 'chassis', lx: -0.04, ly: 0, hl: 0.66, hw: 0.52 },
  { kind: 'chassis', slot: 'chassis', lx: -0.04, ly: 0, hl: 0.36, hw: 0.92 },
  { kind: 'chassis', slot: 'bumpers', lx:  0.80, ly: 0, hl: 0.16, hw: 0.58, front: true },
  { kind: 'chassis', slot: 'bumpers', lx: -0.89, ly: 0, hl: 0.07, hw: 0.90, front: false },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx:  0.61, ly:  0.81, hl: 0.176, hw: 0.145, front: true,  right: false, ci: 0 },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx:  0.61, ly: -0.81, hl: 0.176, hw: 0.145, front: true,  right: true,  ci: 1 },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx: -0.61, ly:  0.81, hl: 0.196, hw: 0.195, front: false, right: false, ci: 2 },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx: -0.61, ly: -0.81, hl: 0.196, hw: 0.195, front: false, right: true,  ci: 3 },
];
const closedAeroShapes = (noseW, bodyW, tailW) => [
  { kind: 'chassis', slot: 'body', lx: 0.0, ly: 0, hl: 0.68, hw: bodyW },
  { kind: 'chassis', slot: 'body', lx: 0.52, ly: 0, hl: 0.42, hw: noseW },
  { kind: 'chassis', slot: 'body', lx: -0.52, ly: 0, hl: 0.42, hw: tailW },
  { kind: 'chassis', slot: 'splitter', lx: 0.90, ly: 0, hl: 0.10, hw: noseW * 0.98, front: true },
  { kind: 'chassis', slot: 'diffuser', lx: -0.90, ly: 0, hl: 0.10, hw: tailW * 0.92, front: false },
  { kind: 'wing', slot: 'rearWing', lx: -0.92, ly: 0, hl: 0.09, hw: tailW * 0.96, front: false },
];
const ovalShapes = (noseW, bodyW, tailW) => [
  { kind: 'chassis', slot: 'body', lx: 0.0, ly: 0, hl: 0.68, hw: bodyW },
  { kind: 'chassis', slot: 'body', lx: 0.52, ly: 0, hl: 0.42, hw: noseW },
  { kind: 'chassis', slot: 'body', lx: -0.52, ly: 0, hl: 0.42, hw: tailW },
  { kind: 'chassis', slot: 'frontBumper', lx: 0.91, ly: 0, hl: 0.09, hw: noseW, front: true },
  { kind: 'chassis', slot: 'rearBumper', lx: -0.91, ly: 0, hl: 0.09, hw: tailW, front: false },
  { kind: 'wing', slot: 'spoiler', lx: -0.92, ly: 0, hl: 0.08, hw: tailW * 0.94, front: false },
];
export const CAR_SHAPES = {
  kart: kartShapes,
  formula: openShapes(0.88, 0.45, 0.17, 0.54),
  gp: openShapes(0.94, 0.50, 0.22, 0.56),
  indy: openShapes(0.88, 0.45, 0.17, 0.50),
  gt: closedAeroShapes(0.82, 0.94, 0.88),
  proto: closedAeroShapes(0.72, 0.92, 0.84),
  hyper: closedAeroShapes(0.74, 0.92, 0.84),
  stock: ovalShapes(0.84, 0.94, 0.88),
  truck: ovalShapes(0.86, 0.94, 0.90),
};

export const PTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];

// feat: series-specific systems (see skills.js)
// field: AI pace multiplier, calibrated so every series has the same climb from rookie to champion
// budget: total cost of the series garage in dollars (real-world scale); purse: prize fund per race
// dur: target race length in game seconds; laps derive from each circuit's lap time
// wear: total tire wear over a race on Normal (1 = fully worn)
export const TIERS = [
  { id: 'kart',  n: 'Kart Club',      car: 'kart',    depth: 0, parent: null,    unlock: 0,     budget: 40000, purse: 940,    dur: 130,  pits: false, wear: .45, field: 1.00, vmax: 100, liv: 'kart',   tracks: ['newcastle', 'southgarda'], feat: {} },
  { id: 'f4',    n: 'Formula 4',      car: 'formula', depth: 1, parent: 'kart',  unlock: 200,    budget: 450000, purse: 9000,   dur: 170, pits: true,  wear: 1.3, field: 1.00, vmax: 235, liv: 'open',   tracks: ['monza', 'silverstone', 'spa'], feat: {} },
  { id: 'f2',    n: 'Formula 2',      car: 'formula', depth: 2, parent: 'f4',    unlock: 600,   budget: 2800000, purse: 52000,  dur: 210, pits: true,  wear: 1.3, field: 1.00, vmax: 290, liv: 'open',   tracks: ['monza', 'spa', 'silverstone', 'monaco'], feat: { drs: 1 } },
  { id: 'gp',    n: 'Grand Prix',     car: 'gp',      depth: 3, parent: 'f2',    unlock: 1800, budget: 140000000, purse: 2100000,  dur: 250, pits: true,  wear: 1.3, field: 1.00, vmax: 345, liv: 'open',   tracks: ['monza', 'spa', 'silverstone', 'suzuka', 'monaco'], feat: { om: 1, aa: 1 } },
  { id: 'nxt',   n: 'Indy NXT',       car: 'indy',    depth: 2, parent: 'f4',    unlock: 600,   budget: 1100000, purse: 21000,   dur: 210, pits: true,  wear: 1.3, field: 1.00, vmax: 300, liv: 'indy',   tracks: ['indy', 'longbeach', 'roadamerica', 'iowa'], feat: { p2p: 1 } },
  { id: 'indy',  n: 'IndyCar',        car: 'indy',    depth: 3, parent: 'nxt',   unlock: 1800, budget: 7500000, purse: 120000,  dur: 250, pits: true,  wear: 1.3, field: 1.00, vmax: 370, liv: 'indy',   tracks: ['indy', 'longbeach', 'roadamerica', 'iowa'], feat: { p2p: 1, hybrid: 1 } },
  { id: 'late',  n: 'Late Models',    car: 'stock',   depth: 1, parent: 'kart',  unlock: 200,    budget: 120000, purse: 3100,   dur: 170, pits: true,  wear: 1.3, field: 1.00, vmax: 190, liv: 'stock',  tracks: ['bristol', 'martinsville', 'iowa'], feat: { draft: 1, twotire: 1 } },
  { id: 'truck', n: 'Truck Series',   car: 'truck',   depth: 2, parent: 'late',  unlock: 600,   budget: 3500000, purse: 83000,   dur: 210, pits: true,  wear: 1.3, field: 1.00, vmax: 280, liv: 'stock',  tracks: ['bristol', 'martinsville', 'daytona', 'iowa'], feat: { draft: 1, twotire: 1 } },
  { id: 'cup',   n: 'Cup Series',     car: 'stock',   depth: 3, parent: 'truck', unlock: 1800, budget: 20000000, purse: 430000,  dur: 250, pits: true,  wear: 1.3, field: 1.00, vmax: 320, liv: 'stock',  tracks: ['daytona', 'talladega', 'bristol', 'martinsville'], feat: { draft: 1, twotire: 1 } },
  { id: 'gt4',   n: 'GT4',            car: 'gt',      depth: 1, parent: 'kart',  unlock: 200,    budget: 450000, purse: 8700,   dur: 170, pits: true,  wear: 1.3, field: 1.00, vmax: 240, liv: 'sports', tracks: ['silverstone', 'spa', 'sebring'], feat: { bop: 1 } },
  { id: 'gt3',   n: 'GT3',            car: 'gt',      depth: 2, parent: 'gt4',   unlock: 600,   budget: 1800000, purse: 34000,   dur: 210, pits: true,  wear: 1.3, field: 1.00, vmax: 285, liv: 'sports', tracks: ['spa', 'sebring', 'daytonarc', 'lemans'], feat: { bop: 1 } },
  { id: 'lmp2',  n: 'LMP2',           car: 'proto',   depth: 3, parent: 'gt3',   unlock: 1800, budget: 4500000, purse: 76000,  dur: 250, pits: true,  wear: 1.3, field: 1.00, vmax: 330, liv: 'sports', tracks: ['lemans', 'spa', 'sebring', 'daytonarc'], feat: { fuel: 1 } },
  { id: 'hyper', n: 'Hypercar',       car: 'hyper',   depth: 4, parent: 'lmp2',  unlock: 5400,budget: 90000000, purse: 1200000, dur: 290, pits: true,  wear: 1.3, field: 1.00, vmax: 345, liv: 'sports', tracks: ['lemans', 'spa', 'sebring', 'daytonarc'], feat: { fuel: 1, hybrid: 1 } },
];
export const TIER = Object.fromEntries(TIERS.map(t => [t.id, t]));

export const BRANCHES = [
  { n: 'Karting', ids: ['kart'] },
  { n: 'Open-wheel', from: 'kart', ids: ['f4', 'f2', 'gp'] },
  { n: 'American open-wheel', from: 'f4', ids: ['nxt', 'indy'] },
  { n: 'Stock car', from: 'kart', ids: ['late', 'truck', 'cup'] },
  { n: 'Sports car and endurance', from: 'kart', ids: ['gt4', 'gt3', 'lmp2', 'hyper'] },
  { n: 'Rally', from: 'kart', ids: [], soon: true },
];


// [primary, secondary, team] — fictional teams in colour schemes typical of each discipline
export const LIV = {
  kart: [['#ffd200', '#111111', 'Bolt Karting'], ['#00a3e0', '#ffffff', 'Wave KC'], ['#2bb24c', '#ffffff', 'Clover Kart'], ['#ff7f00', '#111111', 'Tiger Kart'], ['#e6007e', '#ffffff', 'Nova Kart'], ['#6b2fa3', '#ffd200', 'Royal Kart'], ['#ffffff', '#0b3d91', 'Polar Kart'], ['#111111', '#ff2a1a', 'Ink Kart'], ['#9fe000', '#111111', 'Lime Kart'], ['#0b3d91', '#ff7f00', 'Comet Kart']],
  open: [['#d40000', '#ffd700', 'Rossa Veloce'], ['#c0c4c8', '#00a19b', 'Argento Works'], ['#ff8000', '#2a6fdb', 'Arancia Racing'], ['#16234d', '#e8102c', 'Nightfall Racing'], ['#00594f', '#c6f000', 'Verdant GP'], ['#f05fa5', '#1f5fd6', 'Rosa Motorsport'], ['#0a3b8c', '#ffffff', 'Albion Engineering'], ['#f2f2f2', '#d0021b', 'Lakeshore Racing'], ['#1c2a6b', '#e10600', 'Halcyon Racing'], ['#111111', '#c9a43b', 'Obsidian GP']],
  indy: [['#e10600', '#ffffff', 'Crimson Speedway'], ['#111111', '#ffd200', 'Hornet Racing'], ['#0b3d91', '#ffffff', 'Lakefront Motorsports'], ['#ff7f00', '#0b2a5b', 'Tangerine Racing'], ['#ffffff', '#e10600', 'Gateway Racing'], ['#2bb24c', '#111111', 'Prairie Racing'], ['#6b2fa3', '#ffd200', 'Violet Racing'], ['#00a3e0', '#ff4f9a', 'Coastline Racing'], ['#c8c8c8', '#111111', 'Foundry Racing'], ['#d4af37', '#111111', 'Goldline Racing']],
  stock: [['#ffd200', '#2bb24c', 'Sunburst Motorsports'], ['#e10600', '#111111', 'Firebrand Racing'], ['#0b3d91', '#ff7f00', 'Bluegrass Racing'], ['#9fe000', '#111111', 'Limelight Racing'], ['#6b2fa3', '#ffffff', 'Royal Racing'], ['#ffffff', '#0b3d91', 'Freedom Racing'], ['#111111', '#e10600', 'Blackjack Motorsports'], ['#00a3e0', '#ffd200', 'Skyline Racing'], ['#ff4f9a', '#111111', 'Flamingo Racing'], ['#ff7f00', '#ffffff', 'Ember Racing']],
  sports: [['#ffffff', '#d40000', 'Northlight Motorsport'], ['#e10600', '#111111', 'Okami Racing'], ['#d40000', '#ffd700', 'Corsa Rossa'], ['#111111', '#c9a43b', 'Noir Endurance'], ['#c0c4c8', '#00a19b', 'Silverline'], ['#0b3d91', '#a3e3ff', 'Azure Endurance'], ['#ffffff', '#111111', 'Monochrome Racing'], ['#ff7f00', '#111111', 'Ember GT'], ['#00594f', '#c6f000', 'Racing Green Works'], ['#e6007e', '#111111', 'Magenta Motorsport']],
};

export const DRIVERS = ['Vasquez', 'Okafor', 'Lindqvist', 'Moreau', 'Tanaka', 'Brennan', 'Halloran', 'Castellano', 'Novak', 'Achterberg', 'Ferreira', 'Kowalczyk', 'Mbeki', 'Sorensen', 'Duval', 'Ishikawa', 'Rourke', 'Petrakis', 'Lindgren', 'Abernathy', 'Quintero', 'Varga', 'Delacroix', 'Nakamura', 'Whitfield', 'Oyelaran', 'Brandt', 'Marchetti', 'Calloway', 'Strand', 'Haddad', 'Pellegrini', 'Okonkwo', 'Tremblay', 'Jansen', 'Romero', 'Kask', 'Albrecht', 'Sato', 'McAllister'];
