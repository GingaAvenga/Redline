// Money. Each series has a real-world-scale garage budget (the total cost of every upgrade level)
// and a purse per race. Most of the money comes from where you finish; a small share is paid per lap.
import { treeFor } from './skills.js';

// Prize share of the purse by finishing position; retirements get a token amount.
export const POS_SHARE = [1, .72, .58, .48, .41, .35, .3, .26, .23, .2];
export const DNF_SHARE = .1;
export const LAP_SHARE = .2; // spread across the laps you complete
export const FASTEST_LAP_SHARE = .08; // bonus for the race's fastest lap, if you finish in the top 10

export const lapMoney = (tier, laps, mult) => tier.purse * LAP_SHARE / laps * mult;
export const sectorMoney = (tier, laps, mult) => lapMoney(tier, laps, mult) / 3;
export const fastestLapMoney = (tier, mult) => tier.purse * FASTEST_LAP_SHARE * mult;
export const finishMoney = (tier, pos, out, mult) => tier.purse * (out ? DNF_SHARE : POS_SHARE[pos - 1] || .15) * mult;

// Upgrade prices: each level costs LEVEL_GROWTH× the one before, scaled so the whole garage
// adds up to the series budget. Prices are rounded to two significant figures.
export const LEVEL_GROWTH = 1.6;
const unitCache = {};
function unit(tier) {
  if (unitCache[tier.id]) return unitCache[tier.id];
  let sum = 0;
  for (const n of treeFor(tier.id)) for (let l = 0; l < n.max; l++) sum += n.c * LEVEL_GROWTH ** l;
  return unitCache[tier.id] = tier.budget / sum;
}
export const nice = x => { const p = 10 ** Math.max(0, Math.floor(Math.log10(x)) - 1); return Math.round(x / p) * p; };
export const nodeCost = (tier, node, lvl) => nice(unit(tier) * node.c * LEVEL_GROWTH ** lvl);
