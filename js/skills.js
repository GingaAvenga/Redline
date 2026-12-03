// Per-series skill trees. Every series has its own Car, Driver and Team operations branches,
// bought with that series' money and never carried into the next series.
// Node types define the effect; each series gives them its own names and flavour.

const pct = x => (x >= 1 ? '+' : '') + ((x - 1) * 100).toFixed(1) + '%';

// apply(stats, level) mutates stats; txt(level) describes the effect at that level
export const NODE = {
  power:   { max: 8,  c: 10, g: 1.32, apply: (s, l) => { s.pace *= 1.009 ** l; },   txt: l => 'Pace ' + pct(1.009 ** l) },
  grip:    { max: 8,  c: 12, g: 1.32, apply: (s, l) => { s.grip *= 1.011 ** l; },   txt: l => 'Corner speed ' + pct(1.011 ** l) },
  top:     { max: 6,  c: 14, g: 1.34, apply: (s, l) => { s.top *= 1.011 ** l; },    txt: l => 'Straight speed ' + pct(1.011 ** l) },
  aa:      { max: 6,  c: 18, g: 1.34, apply: (s, l) => { s.top *= 1.008 ** l; },    txt: l => 'Straight Mode speed ' + pct(1.008 ** l) },
  ers:     { max: 6,  c: 18, g: 1.34, apply: (s, l) => { s.ers = 1 + .15 * l; },     txt: l => 'Battery ×' + (1 + .15 * l).toFixed(2) },
  drs:     { max: 5,  c: 16, g: 1.34, apply: (s, l) => { s.drs = .035 * (1 + .12 * l); }, txt: l => 'DRS gain +' + (3.5 * (1 + .12 * l)).toFixed(1) + '%' },
  om:      { max: 6,  c: 20, g: 1.34, apply: (s, l) => { s.om = .035 * (1 + .12 * l); },  txt: l => 'Overtake Mode +' + (3.5 * (1 + .12 * l)).toFixed(1) + '%' },
  p2p:     { max: 6,  c: 16, g: 1.34, apply: (s, l) => { s.p2p = 10 + 3 * l; },      txt: l => 'Push-to-pass ' + (10 + 3 * l) + 's' },
  hybrid:  { max: 6,  c: 18, g: 1.34, apply: (s, l) => { s.hybrid = .015 + .004 * l; }, txt: l => 'Exit boost +' + (1.5 + .4 * l).toFixed(1) + '%' },
  draft:   { max: 6,  c: 14, g: 1.33, apply: (s, l) => { s.draft *= 1 + .15 * l; },  txt: l => 'Draft ×' + (1 + .15 * l).toFixed(2) },
  tc:      { max: 5,  c: 16, g: 1.34, apply: (s, l) => { s.safe *= .92 ** l; s.grip *= 1.004 ** l; }, txt: l => 'Spin risk ×' + (.92 ** l).toFixed(2) },
  abs:     { max: 5,  c: 16, g: 1.34, apply: (s, l) => { s.safe *= .94 ** l; s.grip *= 1.005 ** l; }, txt: l => 'Braking ' + pct(1.005 ** l) },
  craft:   { max: 8,  c: 10, g: 1.32, apply: (s, l) => { s.safe *= .9 ** l; s.craft = .4 + .075 * l; }, txt: l => 'Incident risk ×' + (.9 ** l).toFixed(2) },
  consist: { max: 6,  c: 12, g: 1.34, apply: (s, l) => { s.pace *= 1.003 ** l; s.noise *= .85 ** l; }, txt: l => 'Lap-to-lap spread ×' + (.85 ** l).toFixed(2) },
  tyre:    { max: 6,  c: 12, g: 1.34, apply: (s, l) => { s.wear *= .93 ** l; },     txt: l => 'Tire wear ×' + (.93 ** l).toFixed(2) },
  launch:  { max: 5,  c: 10, g: 1.35, apply: (s, l) => { s.launch *= 1.12 ** l; },  txt: l => 'Acceleration ' + pct(1.12 ** l) },
  crew:    { max: 12, c: 12, g: 1.3,  apply: (s, l) => { s.stop = Math.max(1.6, 6 * .86 ** l); }, txt: l => 'Stop ' + Math.max(1.6, 6 * .86 ** l).toFixed(1) + 's' },
  spons:   { max: 10, c: 15, g: 1.33, apply: (s, l) => { s.prize *= 1 + .25 * l; }, txt: l => 'Prize ×' + (1 + .25 * l).toFixed(2) },
  eng:     { max: 6,  c: 20, g: 1.36, apply: (s, l) => { s.pace *= 1.004 ** l; },   txt: l => 'Pace ' + pct(1.004 ** l) },
  twotire: { max: 1,  c: 40, g: 1,    apply: (s, l) => { s.twoTire = l > 0; },       txt: l => 'Two-tire stops ' + (l ? 'On' : 'Off') },
  fuel:    { max: 8,  c: 18, g: 1.33, apply: (s, l) => { s.fuel *= 1 + .08 * l; },  txt: l => 'Stint length ×' + (1 + .08 * l).toFixed(2) },
};

const DRIVER = [['craft', 'Racecraft', 'Wheel-to-wheel judgement: braver, cleaner passes and fewer incidents.'], ['consist', 'Consistency', 'Fewer scrappy laps, a touch more pace.'], ['tyre', 'Tire management', 'Make each set last longer.'], ['launch', 'Starts', 'Faster getaways and acceleration out of slow corners.']];
const OPS = [['crew', 'Pit crew', 'Quicker stops.'], ['spons', 'Sponsors', 'More prize money per lap and per race.'], ['eng', 'Engineering', 'Simulator and data work for small, steady gains.']];
const tree = (car, driver = DRIVER, ops = OPS) => ({ car, driver, ops });

export const TREES = {
  kart: tree([['power', 'Engine tune', 'Jetting and clutch for a stronger motor.'], ['grip', 'Chassis setup', 'Axle stiffness and tire pressures for corner grip.'], ['top', 'Gearing and sprockets', 'Longer gearing for the straights.']],
    DRIVER, [['spons', 'Local sponsors', 'The hardware store and the pizza place.'], ['eng', 'Data logging', 'A lap timer and someone who reads it.']]),
  f4: tree([['power', 'Engine', 'Spec engine, perfectly prepared.'], ['grip', 'Mechanical grip', 'Dampers, springs and ride height.'], ['top', 'Low-drag setup', 'Trim the wings for the straights.']], DRIVER,
    [['crew', 'Pit crew', 'Quicker stops.'], ['spons', 'Sponsors', 'Junior-formula backers.'], ['eng', 'Simulator program', 'Track prep before every round.']]),
  f2: tree([['power', 'Engine', 'Spec engine, perfectly prepared.'], ['grip', 'Aero balance', 'Downforce for the quick corners.'], ['top', 'Low-drag setup', 'Trim the wings for the straights.'], ['drs', 'DRS efficiency', 'A rear wing that sheds more drag when the flap opens.']], DRIVER,
    [['crew', 'Pit crew', 'Quicker stops.'], ['spons', 'Sponsors', 'Feeder-series backers.'], ['eng', 'Simulator program', 'Track prep before every round.']]),
  gp: tree([['power', 'Power unit', 'Combustion engine and turbo.'], ['grip', 'Corner Mode aero', 'Wings closed for downforce through the turns.'], ['aa', 'Straight Mode aero', 'Wings open to cut drag on the straights.'], ['ers', 'Energy store', 'A bigger battery that harvests more under braking.']],
    [...DRIVER, ['om', 'Overtake Mode', 'Extra electrical power when within a second of the car ahead.']],
    [['crew', 'Pit crew', 'Sub-two-second stops are the goal.'], ['spons', 'Title sponsor', 'Your name on the car, their money in the bank.'], ['eng', 'Wind tunnel and CFD', 'Small aero gains, every week.']]),
  nxt: tree([['power', 'Engine', 'Spec engine, perfectly prepared.'], ['grip', 'Mechanical grip', 'Dampers and springs for road and oval.'], ['top', 'Speedway trim', 'Low-drag package for the straights.']],
    [...DRIVER, ['p2p', 'Push-to-pass', 'A limited budget of extra boost per race. Not used on ovals.']], OPS),
  indy: tree([['power', 'Engine', 'Twin-turbo V6.'], ['grip', 'Mechanical grip', 'Dampers and springs for road and oval.'], ['top', 'Speedway trim', 'Low-drag package for the straights.'], ['hybrid', 'Hybrid ERS', 'Harvested energy deployed out of the corners.']],
    [...DRIVER, ['p2p', 'Push-to-pass', 'A limited budget of extra boost per race. Not used on ovals.']], OPS),
  stock: tree([['power', 'Engine', 'Big V8 horsepower.'], ['grip', 'Chassis and springs', 'Handling for flat tracks and banking.'], ['draft', 'Drafting package', 'Body shaping that hooks up better in the draft.']],
    [['craft', 'Racecraft', 'Door-to-door judgement: fewer wrecks.'], ['consist', 'Consistency', 'Fewer scrappy laps.'], ['tyre', 'Tire conservation', 'Make each set last longer.'], ['launch', 'Starts and restarts', 'Jump the field when the green drops.']],
    [['crew', 'Over-the-wall crew', 'Faster jacks and lug nuts.'], ['twotire', 'Two-tire stops', 'Option to change only two tires: half the stop time, partly worn tires.'], ['spons', 'Sponsors', 'Paint schemes for sale.'], ['eng', 'Engineering', 'Shop work between races.']]),
  gt: tree([['power', 'Engine', 'Within the Balance of Performance.'], ['grip', 'Aero kit', 'Splitter and wing for corner grip.'], ['top', 'Low-drag setup', 'Trim for the straights.'], ['tc', 'Traction control', 'Fewer spins on the throttle.'], ['abs', 'ABS calibration', 'Brake later and more safely.']], DRIVER, OPS),
  proto: tree([['power', 'Engine', 'Spec engine, perfectly prepared.'], ['grip', 'Aero', 'High-downforce bodywork.'], ['top', 'Low-drag kit', 'Le Mans-style trim.']], DRIVER,
    [['crew', 'Pit crew', 'Fuel and tires, fast.'], ['fuel', 'Fuel efficiency', 'More laps from every tank, fewer stops.'], ['spons', 'Sponsors', 'Endurance backers.'], ['eng', 'Engineering', 'Simulator and data work.']]),
  hyper: tree([['power', 'Engine', 'Hybrid prototype powertrain.'], ['grip', 'Aero', 'High-downforce bodywork.'], ['top', 'Low-drag kit', 'Le Mans-style trim.'], ['hybrid', 'Front-axle hybrid', 'Electric boost to the front wheels out of corners.']], DRIVER,
    [['crew', 'Pit crew', 'Fuel and tires, fast.'], ['fuel', 'Fuel efficiency', 'More laps from every tank, fewer stops.'], ['spons', 'Manufacturer budget', 'Factory money.'], ['eng', 'Engineering', 'Simulator and data work.']]),
};
const TREE_OF = { kart: 'kart', f4: 'f4', f2: 'f2', gp: 'gp', nxt: 'nxt', indy: 'indy', late: 'stock', truck: 'stock', cup: 'stock', gt4: 'gt', gt3: 'gt', lmp2: 'proto', hyper: 'hyper' };
export const BRANCH_NAMES = { car: 'Car', driver: 'Driver', ops: 'Team operations' };

// Flat list of nodes for a series, with branch, index and prerequisite (previous node in branch at level 2).
export function treeFor(tierId) {
  const t = TREES[TREE_OF[tierId]], out = [];
  for (const b of ['car', 'driver', 'ops']) t[b].forEach(([type, n, d], i) => out.push({ key: b + ':' + type, type, n, d, b, i, req: i ? b + ':' + t[b][i - 1][0] : null, ...NODE[type] }));
  return out;
}
export const nodeCost = (tier, node, lvl) => Math.ceil(node.c * (tier.prize / 2) * node.g ** lvl);
export const reqMet = (node, lv) => !node.req || (lv[node.req] || 0) >= 2;

const BASE = () => ({ pace: 1, grip: 1, top: 1, wear: 1, safe: 1, craft: .5, launch: 1, noise: .012, stop: 3, prize: 1, drs: .035, om: .035, ers: 1, p2p: 10, hybrid: .015, draft: 1, fuel: 1, twoTire: false });

// The rookie team starts well off the pace of an established field.
export function playerStats(tier, lv = {}) {
  const s = BASE(); s.pace = .875; s.craft = .4; s.stop = 6;
  for (const n of treeFor(tier.id)) n.apply(s, lv[n.key] || 0);
  return s;
}
export function aiStats(tier, rng) {
  const s = BASE();
  s.pace = .95 + rng() * .1; s.craft = .35 + rng() * .5; s.safe = .85 + rng() * .3;
  s.stop = 2.4 + rng() * 1.2; s.wear = .9 + rng() * .2; s.noise = .008 + rng() * .008;
  s.twoTire = true;
  return s;
}

export const RULES = {
  drs: 'DRS: finish a lap within 1 second of the car ahead and your rear wing opens on the straights next lap.',
  om: 'Overtake Mode: within 1 second of the car ahead at the line, you get extra electrical power next lap while the battery lasts. Active aero opens the wings on every straight.',
  aa: '',
  p2p: 'Push-to-pass: a limited number of boost seconds per race, used when attacking or defending. Not used on ovals.',
  hybrid: 'Hybrid: harvested energy gives a boost out of the corners.',
  draft: 'Drafting: running close behind another car cuts drag. Huge on superspeedways.',
  twotire: 'Two-tire stops: halve the stop time but leave on partly worn tires.',
  bop: 'Balance of Performance: every win adds success ballast (slower) for following races; finishing off the podium takes it off.',
  fuel: 'Fuel: each tank lasts a set number of laps, so stops are mandatory. Fuel efficiency stretches the stint.',
};
