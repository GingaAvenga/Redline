// Game content: tiers, career branches, upgrades, liveries, names.
// Everything here is data so new series and teams can be added without touching game logic.

// Car footprint: length = CAR_SCALE × l × track width, width as a fraction of length. Shared by physics and drawing.
export const CAR_SCALE = .6;
export const CAR = { kart: { l: .72, w: .62 }, formula: { l: .95, w: .42 }, gp: { l: 1.05, w: .4 }, indy: { l: 1, w: .42 }, gt: { l: 1, w: .47 }, proto: { l: 1.08, w: .46 }, hyper: { l: 1.1, w: .47 }, stock: { l: 1.08, w: .46 }, truck: { l: 1.08, w: .47 } };

export const PTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];

// feat: series-specific systems (see skills.js)
// dur: target race length in game seconds; laps derive from each circuit's lap time
// wear: total tire wear over a race on Normal (1 = fully worn)
export const TIERS = [
  { id: 'kart',  n: 'Kart Club',      car: 'kart',    depth: 0, parent: null,    unlock: 0,     ai: 1,  prize: 2,    dur: 80,  pits: false, wear: .45, vmax: 100, liv: 'kart',   tracks: ['riverside', 'hillcrest'], feat: {} },
  { id: 'f4',    n: 'Formula 4',      car: 'formula', depth: 1, parent: 'kart',  unlock: 200,    ai: 3,  prize: 14,   dur: 110, pits: true,  wear: 1.3, vmax: 235, liv: 'open',   tracks: ['monza', 'silverstone', 'spa'], feat: {} },
  { id: 'f2',    n: 'Formula 2',      car: 'formula', depth: 2, parent: 'f4',    unlock: 600,   ai: 9,  prize: 100,  dur: 140, pits: true,  wear: 1.3, vmax: 290, liv: 'open',   tracks: ['monza', 'spa', 'silverstone', 'monaco'], feat: { drs: 1 } },
  { id: 'gp',    n: 'Grand Prix',     car: 'gp',      depth: 3, parent: 'f2',    unlock: 1800,  ai: 27, prize: 700,  dur: 170, pits: true,  wear: 1.3, vmax: 345, liv: 'open',   tracks: ['monza', 'spa', 'silverstone', 'suzuka', 'monaco'], feat: { om: 1, aa: 1 } },
  { id: 'nxt',   n: 'Indy NXT',       car: 'indy',    depth: 2, parent: 'f4',    unlock: 600,   ai: 9,  prize: 95,   dur: 140, pits: true,  wear: 1.3, vmax: 300, liv: 'indy',   tracks: ['indy', 'longbeach', 'roadamerica', 'iowa'], feat: { p2p: 1 } },
  { id: 'indy',  n: 'IndyCar',        car: 'indy',    depth: 3, parent: 'nxt',   unlock: 1800,  ai: 27, prize: 680,  dur: 170, pits: true,  wear: 1.3, vmax: 370, liv: 'indy',   tracks: ['indy', 'longbeach', 'roadamerica', 'iowa'], feat: { p2p: 1, hybrid: 1 } },
  { id: 'late',  n: 'Late Models',    car: 'stock',   depth: 1, parent: 'kart',  unlock: 200,    ai: 3,  prize: 13,   dur: 110, pits: true,  wear: 1.3, vmax: 190, liv: 'stock',  tracks: ['bristol', 'martinsville', 'iowa'], feat: { draft: 1, twotire: 1 } },
  { id: 'truck', n: 'Truck Series',   car: 'truck',   depth: 2, parent: 'late',  unlock: 600,   ai: 9,  prize: 95,   dur: 140, pits: true,  wear: 1.3, vmax: 280, liv: 'stock',  tracks: ['bristol', 'martinsville', 'daytona', 'iowa'], feat: { draft: 1, twotire: 1 } },
  { id: 'cup',   n: 'Cup Series',     car: 'stock',   depth: 3, parent: 'truck', unlock: 1800,  ai: 27, prize: 680,  dur: 170, pits: true,  wear: 1.3, vmax: 320, liv: 'stock',  tracks: ['daytona', 'talladega', 'bristol', 'martinsville'], feat: { draft: 1, twotire: 1 } },
  { id: 'gt4',   n: 'GT4',            car: 'gt',      depth: 1, parent: 'kart',  unlock: 200,    ai: 3,  prize: 13,   dur: 110, pits: true,  wear: 1.3, vmax: 240, liv: 'sports', tracks: ['silverstone', 'spa', 'sebring'], feat: { bop: 1 } },
  { id: 'gt3',   n: 'GT3',            car: 'gt',      depth: 2, parent: 'gt4',   unlock: 600,   ai: 9,  prize: 95,   dur: 140, pits: true,  wear: 1.3, vmax: 285, liv: 'sports', tracks: ['spa', 'sebring', 'daytonarc', 'lemans'], feat: { bop: 1 } },
  { id: 'lmp2',  n: 'LMP2',           car: 'proto',   depth: 3, parent: 'gt3',   unlock: 1800,  ai: 27, prize: 680,  dur: 170, pits: true,  wear: 1.3, vmax: 330, liv: 'sports', tracks: ['lemans', 'spa', 'sebring', 'daytonarc'], feat: { fuel: 1 } },
  { id: 'hyper', n: 'Hypercar',       car: 'hyper',   depth: 4, parent: 'lmp2',  unlock: 5400, ai: 81, prize: 5200, dur: 200, pits: true,  wear: 1.3, vmax: 345, liv: 'sports', tracks: ['lemans', 'spa', 'sebring', 'daytonarc'], feat: { fuel: 1, hybrid: 1 } },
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
