import assert from 'node:assert/strict';
import { TIER } from '../js/data.js';
import { DNF_SHARE, finishMoney, lapMoney, nodeCost } from '../js/economy.js';
import { reqMet, treeFor, treeProgress } from '../js/skills.js';

const tier = TIER.kart;
const tree = treeFor(tier.id);
const root = tree.find(n => !n.req);
const dep = tree.find(n => n.req);

// nice rounding (2 sig figs via nodeCost) & nodeCost positive + strictly increasing
let prev = 0;
for (let l = 0; l < root.max; l++) {
  const c = nodeCost(tier, root, l);
  assert.ok(c > 0 && c > prev);
  assert.ok(String(c).replace(/0+$/, '').length <= 2);
  prev = c;
}

// finishMoney normal vs DNF & lapMoney positive
assert.equal(finishMoney(tier, 1, false, 1), tier.purse);
assert.equal(finishMoney(tier, 1, true, 1), tier.purse * DNF_SHARE);
assert.ok(lapMoney(tier, 10, 1) > 0);

// reqMet
assert.equal(reqMet(root, {}), true);
assert.equal(reqMet(dep, {}), false);
assert.equal(reqMet(dep, { [dep.req]: dep.reqLv }), true);

// treeProgress
assert.equal(treeProgress(tier.id, {}).done, false);
const maxed = Object.fromEntries(tree.map(n => [n.key, n.max]));
assert.equal(treeProgress(tier.id, maxed).done, true);

console.log('check: all assertions passed');
