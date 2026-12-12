// Per-series skill trees. Every series has its own Car, Driver and Team operations branches,
// bought with that series' money and never carried into the next series.
// Node types define the effect; each series gives them its own names and flavour.

const pct = x => (x >= 1 ? '+' : '') + ((x - 1) * 100).toFixed(1) + '%';

// apply(stats, level) mutates stats; txt(level) describes the effect at that level
const NODE = {
  power:   { max: 6, c: 10, apply: (s, l) => { s.pace *= 1.006 ** l; },     txt: l => 'Pace ' + pct(1.006 ** l) },
  grip:    { max: 6, c: 12, apply: (s, l) => { s.grip *= 1.007 ** l; },     txt: l => 'Corner speed ' + pct(1.007 ** l) },
  top:     { max: 5, c: 14, apply: (s, l) => { s.top *= 1.0065 ** l; },     txt: l => 'Straight speed ' + pct(1.0065 ** l) },
  aa:      { max: 5, c: 18, apply: (s, l) => { s.top *= 1.006 ** l; },      txt: l => 'Straight Mode speed ' + pct(1.006 ** l) },
  ers:     { max: 5, c: 18, apply: (s, l) => { s.ers = 1 + .18 * l; },     txt: l => 'Battery ×' + (1 + .18 * l).toFixed(2) },
  drs:     { max: 4, c: 16, apply: (s, l) => { s.drs = .035 * (1 + .15 * l); }, txt: l => 'DRS gain +' + (3.5 * (1 + .15 * l)).toFixed(1) + '%' },
  om:      { max: 5, c: 20, apply: (s, l) => { s.om = .035 * (1 + .14 * l); },  txt: l => 'Overtake Mode +' + (3.5 * (1 + .14 * l)).toFixed(1) + '%' },
  p2p:     { max: 5, c: 16, apply: (s, l) => { s.p2p = 10 + 3.6 * l; },    txt: l => 'Push-to-pass ' + Math.round(10 + 3.6 * l) + 's' },
  hybrid:  { max: 5, c: 18, apply: (s, l) => { s.hybrid = .015 + .0048 * l; }, txt: l => 'Exit boost +' + (1.5 + .48 * l).toFixed(1) + '%' },
  draft:   { max: 5, c: 14, apply: (s, l) => { s.draft *= 1 + .18 * l; },  txt: l => 'Draft ×' + (1 + .18 * l).toFixed(2) },
  tc:      { max: 4, c: 16, apply: (s, l) => { s.safe *= .9 ** l; s.grip *= 1.005 ** l; }, txt: l => 'Spin risk ×' + (.9 ** l).toFixed(2) },
  abs:     { max: 4, c: 16, apply: (s, l) => { s.safe *= .925 ** l; s.grip *= 1.006 ** l; }, txt: l => 'Braking ' + pct(1.006 ** l) },
  craft:   { max: 6, c: 10, apply: (s, l) => { s.safe *= .87 ** l; s.craft = .4 + .1 * l; }, txt: l => 'Incident risk ×' + (.87 ** l).toFixed(2) },
  consist: { max: 5, c: 12, apply: (s, l) => { s.pace *= 1.002 ** l; s.noise *= .82 ** l; }, txt: l => 'Lap-to-lap spread ×' + (.82 ** l).toFixed(2) },
  tyre:    { max: 5, c: 12, apply: (s, l) => { s.wear *= .916 ** l; },    txt: l => 'Tire wear ×' + (.916 ** l).toFixed(2) },
  launch:  { max: 4, c: 10, apply: (s, l) => { s.launch *= 1.05 ** l; },   txt: l => 'Acceleration ' + pct(1.05 ** l) },
  crew:    { max: 6, c: 12, apply: (s, l) => { s.stop = Math.max(1.6, 6 * .8 ** l); }, txt: l => 'Stop ' + Math.max(1.6, 6 * .8 ** l).toFixed(1) + 's' },
  spons:   { max: 6, c: 15, apply: (s, l) => { s.prize *= 1 + .42 * l; }, txt: l => 'Prize ×' + (1 + .42 * l).toFixed(2) },
  eng:     { max: 5, c: 20, apply: (s, l) => { s.pace *= 1.0025 ** l; s.rel *= .8 ** l; }, txt: l => 'Breakdown risk ×' + (.8 ** l).toFixed(2) },
  twotire: { max: 1, c: 60, apply: (s, l) => { s.twoTire = l > 0; },       txt: l => 'Two-tire stops ' + (l ? 'On' : 'Off') },
  fuel:    { max: 5, c: 18, apply: (s, l) => { s.fuel *= 1 + .13 * l; },  txt: l => 'Stint length ×' + (1 + .13 * l).toFixed(2) },
};

const DRIVER = [['craft', 'Racecraft', 'Wheel-to-wheel judgement: braver, cleaner passes and fewer incidents.'], ['consist', 'Consistency', 'Fewer scrappy laps, a touch more pace.'], ['tyre', 'Tire management', 'Make each set last longer.'], ['launch', 'Starts', 'Faster getaways and acceleration out of slow corners.']];
const OPS = [['crew', 'Pit crew', 'Quicker stops.'], ['spons', 'Sponsors', 'More prize money per lap and per race.'], ['eng', 'Engineering', 'Data, simulator and reliability work: a little pace and far fewer breakdowns.']];
const tree = (car, driver = DRIVER, ops = OPS) => ({ car, driver, ops });

const TREES = {
  kart: tree([['power', 'Engine tune', 'Jetting and clutch for a stronger motor.'], ['grip', 'Chassis setup', 'Axle stiffness and tire pressures for corner grip.'], ['top', 'Gearing and sprockets', 'Longer gearing for the straights.']],
    DRIVER, [['spons', 'Local sponsors', 'The hardware store and the pizza place.'], ['eng', 'Data logging', 'A lap timer, a spanner and someone who reads both: pace and reliability.']]),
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
  stock: tree([['power', 'Engine', 'Big V8 horsepower.'], ['grip', 'Chassis and springs', 'Handling for flat tracks and banking.'], ['top', 'Body and aero', 'Low-drag bodywork for the straights.'], ['draft', 'Drafting package', 'Body shaping that hooks up better in the draft.']],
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

// Flat list of nodes for a series, with branch and index. Every upgrade is open from the start, so players
// can build toward the circuits they race (req/reqLv stay in the data shape for any future gated node).
export function treeFor(tierId) {
  const t = TREES[TREE_OF[tierId]], out = [];
  for (const b of ['car', 'driver', 'ops']) t[b].forEach(([type, n, d], i) => out.push({ key: b + ':' + type, type, n, d, b, i, req: null, reqLv: 0, ...NODE[type] }));
  return out;
}
export const reqMet = (node, lv) => !node.req || (lv[node.req] || 0) >= node.reqLv;

const BASE = () => ({ pace: 1, grip: 1, top: 1, wear: 1, safe: 1, craft: .5, launch: 1, noise: .012, rel: .06, stop: 3, prize: 1, drs: .035, om: .035, ers: 1, p2p: 10, hybrid: .015, draft: 1, fuel: 1, twoTire: false });

// The rookie team starts well off the pace of an established field.
export function playerStats(tier, lv = {}) {
  const s = BASE(); s.pace = .955; s.craft = .4; s.stop = 6; s.rel = .08;
  for (const n of treeFor(tier.id)) n.apply(s, lv[n.key] || 0);
  return s;
}
// AI teams form a graded field, front-runners to backmarkers (rank 0 = fastest of 10),
// so every upgrade moves you past a car or so rather than flipping you from last to first.
export function aiStats(tier, rng, rank = Math.floor(rng() * 10)) {
  const s = BASE(), q = rank / 9;
  s.pace = (1.032 - 0.065 * q + (rng() - 0.5) * 0.008) * (tier.field || 1);
  s.craft = .3 + .5 * (1 - q) + rng() * .15; s.safe = .85 + .2 * q + rng() * .1;
  s.stop = 2.4 + rng() * 1.2; s.wear = .9 + rng() * .2; s.noise = .008 + rng() * .008; s.rel = .04 + rng() * .05;
  s.twoTire = true;
  return s;
}

export const RULES = {
  drs: 'DRS: pass a circuit detection point within 1 second of the car ahead (from lap 2) to open your rear wing in the following DRS zone.',
  om: 'Overtake Mode: within 1 second of the car ahead at the line, you get extra electrical power next lap while the battery lasts. Active aero opens the wings on every straight.',
  aa: '',
  p2p: 'Push-to-pass: a limited number of boost seconds per race, used when attacking or defending. Not used on ovals.',
  hybrid: 'Hybrid: harvested energy gives a boost out of the corners.',
  draft: 'Drafting: running close behind another car cuts drag. Huge on superspeedways.',
  twotire: 'Two-tire stops: halve the stop time but leave on partly worn tires.',
  bop: 'Balance of Performance: every win adds success ballast (slower) for following races; finishing off the podium takes it off.',
  fuel: 'Fuel: each tank lasts a set number of laps, so stops are mandatory. Fuel efficiency stretches the stint.',
};

export const ARCHETYPES = {
  'Late Braker': { skill: .05, braking: -.12, aggression: .14, composure: -.04 },
  Smooth:        { skill: .08, braking: .1,   aggression: -.1, composure: .1 },
  Aggressive:    { skill: 0,   braking: -.08, aggression: .18, composure: -.08 },
  Rookie:        { skill: -.14, braking: -.1, aggression: .04, composure: -.14 },
  Balanced:      { skill: 0,   braking: 0,    aggression: 0,   composure: 0 },
};
const clamp01 = v => Math.max(.2, Math.min(1, v));
const clamp11 = v => Math.max(-1, Math.min(1, v));
const STYLE_BIAS = {
  'Late Braker': { shape: .42, snap: .25 },
  Smooth:        { shape: -.45, snap: -.40 },
  Aggressive:    { shape: .32, snap: .35 },
  Rookie:        { shape: .05, snap: .12 },
  Balanced:      { shape: 0,   snap: 0 },
};
function styleNoise(key) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 2147483647.5) - 1; // [-1, +1]
}
export function hydrateDriverStyle(drv, name = '', num = 0) {
  if (!drv) return drv;
  const arch = drv.arch || 'Balanced';
  const b = STYLE_BIAS[arch] || STYLE_BIAS.Balanced;
  const baseKey = `${arch}|${name}|${num}`;
  if (!Number.isFinite(drv.cornerShape)) drv.cornerShape = clamp11(b.shape + styleNoise(baseKey + '|shape') * .55);
  if (!Number.isFinite(drv.inputSnap)) drv.inputSnap = clamp11(b.snap + styleNoise(baseKey + '|snap') * .55);
  if (!Number.isFinite(drv.speedAffinity)) drv.speedAffinity = clamp11(styleNoise(baseKey + '|speed') * .85);
  return drv;
}
export function driverTraits(tier, st, arch = 'Balanced', rng = Math.random) {
  const a = ARCHETYPES[arch] || ARCHETYPES.Balanced, d = (tier?.depth || 0) * .06;
  const b = STYLE_BIAS[arch] || STYLE_BIAS.Balanced;
  const skill = clamp01(.45 + d + (st.craft || .5) * .35 + a.skill);
  const composure = clamp01(.48 + d + (1 - (st.noise || .01) * 20) * .25 + a.composure);
  const patBias = arch === 'Smooth' ? .14 : arch === 'Aggressive' ? -.14 : arch === 'Late Braker' ? -.08 : arch === 'Rookie' ? -.06 : 0;
  const conBias = arch === 'Smooth' ? .08 : arch === 'Rookie' ? -.10 : 0;
  return {
    arch,
    skill,
    braking: clamp01(.5 + d + (1 - (st.safe || 1) * .35) * .25 + a.braking),
    aggression: clamp01(.45 + (st.craft || .5) * .25 + a.aggression),
    composure,
    patience: clamp01(.35 + composure * .45 + patBias),
    consistency: clamp01(.32 + skill * .42 + composure * .24 + conBias),
    lineBias: (rng() - .5) * .24,
    cornerShape: clamp11(b.shape + (rng() - .5) * 1.1),
    inputSnap: clamp11(b.snap + (rng() - .5) * 1.1),
    speedAffinity: clamp11((rng() - .5) * 1.7),
  };
}

// Promotion: a series' garage must be fully built before stepping up.
export function treeProgress(tierId, lv = {}) {
  let have = 0, total = 0;
  for (const n of treeFor(tierId)) { total += n.max; have += Math.min(n.max, lv[n.key] || 0); }
  return { have, total, done: have >= total };
}
