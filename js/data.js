// Game content: tiers, career branches, upgrades, liveries, names.
// Everything here is data so new series and teams can be added without touching game logic.

// Car footprint: real length lm in meters, width w as a fraction of length. Shared by physics and drawing.
export const CAR = { kart: { lm: 2.0, w: .62 }, formula: { lm: 4.8, w: .42 }, gp: { lm: 5.5, w: .4 }, indy: { lm: 5.1, w: .42 }, gt: { lm: 4.6, w: .47 }, proto: { lm: 4.75, w: .46 }, hyper: { lm: 5.0, w: .47 }, stock: { lm: 4.9, w: .46 }, truck: { lm: 5.2, w: .47 } };

// Normalized body-frame compound colliders (units of halfL, halfW) matched to 3D slot meshes in cars3d*.js.
const openShapes = (wingW, podLy, podHw, rwW) => [
  { kind: 'chassis', slot: 'engineCover', lx: -0.695, ly: 0, hl: 0.255, hw: 0.244 },
  { kind: 'chassis', slot: 'sidepods',    lx: -0.128, ly:  podLy, hl: 0.362, hw: podHw },
  { kind: 'chassis', slot: 'sidepods',    lx: -0.128, ly: -podLy, hl: 0.362, hw: podHw },
  { kind: 'chassis', slot: 'monocoque',   lx: -0.06,  ly: 0, hl: 0.38,  hw: 0.29 },
  { kind: 'chassis', slot: 'monocoque',   lx:  0.66,  ly: 0, hl: 0.34,  hw: 0.16 },
  { kind: 'wing',    slot: 'frontWing',   lx:  0.905, ly: 0, hl: 0.097, hw: wingW, front: true },
  { kind: 'wing',    slot: 'rearWing',    lx: -0.933, ly: 0, hl: 0.087, hw: rwW, front: false },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx:  0.55, ly:  0.83, hl: 0.144, hw: 0.175, front: true,  right: false, ci: 0 },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx:  0.55, ly: -0.83, hl: 0.144, hw: 0.175, front: true,  right: true,  ci: 1 },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx: -0.68, ly:  0.83, hl: 0.152, hw: 0.215, front: false, right: false, ci: 2 },
  { kind: 'wheel',   slot: 'wheels', shape: 'cylinder', lx: -0.68, ly: -0.83, hl: 0.152, hw: 0.215, front: false, right: true,  ci: 3 },
];
const kartShapes = [
  { kind: 'chassis', slot: 'chassis', lx: -0.02, ly: 0, hl: 0.70,  hw: 0.52 },
  { kind: 'chassis', slot: 'chassis', lx: -0.04, ly: 0, hl: 0.34,  hw: 0.94 },
  { kind: 'chassis', slot: 'bumpers', lx:  0.80, ly: 0, hl: 0.16,  hw: 0.62, front: true },
  { kind: 'chassis', slot: 'bumpers', lx: -0.89, ly: 0, hl: 0.065, hw: 0.90, front: false },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx:  0.61, ly:  0.81, hl: 0.176, hw: 0.145, front: true,  right: false, ci: 0 },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx:  0.61, ly: -0.81, hl: 0.176, hw: 0.145, front: true,  right: true,  ci: 1 },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx: -0.61, ly:  0.81, hl: 0.196, hw: 0.195, front: false, right: false, ci: 2 },
  { kind: 'wheel', slot: 'wheels', shape: 'cylinder', lx: -0.61, ly: -0.81, hl: 0.196, hw: 0.195, front: false, right: true,  ci: 3 },
];
const closedAeroShapes = (b, sp, df, rw) => [
  { kind: 'chassis', slot: 'body',     lx: 0.0,   ly: 0, hl: 0.68,  hw: b.midW },
  { kind: 'chassis', slot: 'body',     lx: b.fx,  ly: 0, hl: b.fhl, hw: b.noseW },
  { kind: 'chassis', slot: 'body',     lx: b.rx,  ly: 0, hl: b.rhl, hw: b.tailW },
  { kind: 'chassis', slot: 'splitter', lx: sp.lx, ly: 0, hl: sp.hl, hw: sp.hw, front: true },
  { kind: 'chassis', slot: 'diffuser', lx: df.lx, ly: 0, hl: df.hl, hw: df.hw, front: false },
  { kind: 'wing',    slot: 'rearWing', lx: rw.lx, ly: 0, hl: rw.hl, hw: rw.hw, front: false },
];
const ovalShapes = (b, fb, rb, sp) => [
  { kind: 'chassis', slot: 'body',        lx: 0.0,   ly: 0, hl: 0.68,  hw: b.midW },
  { kind: 'chassis', slot: 'body',        lx: b.fx,  ly: 0, hl: b.fhl, hw: b.noseW },
  { kind: 'chassis', slot: 'body',        lx: b.rx,  ly: 0, hl: b.rhl, hw: b.tailW },
  { kind: 'chassis', slot: 'frontBumper', lx: fb.lx, ly: 0, hl: fb.hl, hw: fb.hw, front: true },
  { kind: 'chassis', slot: 'rearBumper',  lx: rb.lx, ly: 0, hl: rb.hl, hw: rb.hw, front: false },
  { kind: 'wing',    slot: 'spoiler',     lx: sp.lx, ly: 0, hl: sp.hl, hw: sp.hw, front: false },
];
export const CAR_SHAPES = {
  kart: kartShapes,
  formula: openShapes(0.888, 0.47, 0.19, 0.552),
  gp: openShapes(0.969, 0.49, 0.21, 0.572),
  indy: openShapes(0.888, 0.47, 0.19, 0.512),
  gt: closedAeroShapes(
    { midW: 0.944, fx: 0.556, fhl: 0.416, noseW: 0.88, rx: -0.548, rhl: 0.408, tailW: 0.90 },
    { lx: 0.900, hl: 0.088, hw: 0.898 },
    { lx: -0.838, hl: 0.122, hw: 0.720 },
    { lx: -0.879, hl: 0.107, hw: 0.896 },
  ),
  proto: closedAeroShapes(
    { midW: 0.942, fx: 0.580, fhl: 0.420, noseW: 0.88, rx: -0.530, rhl: 0.400, tailW: 0.90 },
    { lx: 0.930, hl: 0.085, hw: 0.981 },
    { lx: -0.872, hl: 0.126, hw: 0.560 },
    { lx: -0.880, hl: 0.140, hw: 0.940 },
  ),
  hyper: closedAeroShapes(
    { midW: 0.894, fx: 0.580, fhl: 0.420, noseW: 0.84, rx: -0.530, rhl: 0.400, tailW: 0.86 },
    { lx: 0.935, hl: 0.115, hw: 0.951 },
    { lx: -0.864, hl: 0.142, hw: 0.720 },
    { lx: -0.919, hl: 0.171, hw: 0.950 },
  ),
  stock: ovalShapes(
    { midW: 0.974, fx: 0.552, fhl: 0.412, noseW: 0.87, rx: -0.546, rhl: 0.406, tailW: 0.90 },
    { lx: 0.900, hl: 0.072, hw: 0.870 },
    { lx: -0.916, hl: 0.036, hw: 0.720 },
    { lx: -0.892, hl: 0.049, hw: 0.800 },
  ),
  truck: ovalShapes(
    { midW: 0.983, fx: 0.550, fhl: 0.410, noseW: 0.86, rx: -0.544, rhl: 0.404, tailW: 0.90 },
    { lx: 0.900, hl: 0.068, hw: 0.860 },
    { lx: -0.908, hl: 0.028, hw: 0.760 },
    { lx: -0.890, hl: 0.044, hw: 0.800 },
  ),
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
