import assert from 'node:assert/strict';
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { DNF_SHARE, finishMoney, lapMoney, nodeCost } from '../js/economy.js';
import { reqMet, treeFor, treeProgress, playerStats, aiStats } from '../js/skills.js';
import { createSeason, seasonStandings, recordSeasonRace, generateOffers, signOffer, sponsorLapBonus, settleSponsorRace } from '../js/season.js';
import { newRace, grid, step, evalPolicyMode } from '../js/sim.js';

const tier = TIER.kart;
const tree = treeFor(tier.id);
const root = tree[0];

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

// reqMet: every upgrade in every series is open from the start
for (const t of Object.values(TIER)) for (const n of treeFor(t.id)) assert.equal(reqMet(n, {}), true, `${t.id} ${n.key} should be open`);

// treeProgress
assert.equal(treeProgress(tier.id, {}).done, false);
const maxed = Object.fromEntries(tree.map(n => [n.key, n.max]));
assert.equal(treeProgress(tier.id, maxed).done, true);

// Car dynamics & recovery crew: deterministic races on Monaco (street)
let sawLockup = false, sawWall = false, sawDispatch = false, sawClear = false;
for (let s0 = 1; s0 <= 12; s0++) {
  let seed = s0 * 97;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const st = playerStats(TIER.f2, {});
  const ai = Array.from({ length: 9 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: aiStats(TIER.f2, rng) }));
  const R = newRace(TIER.f2, TRACKS.monaco, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, mode: 'push', auto: false, thr: .65, tires: 4, ballast: 1 }, ai, rng);
  grid(R, rng); R.state = 'racing';
  for (let k = 0; k < 24000 && R.state === 'racing'; k++) {
    const evs = step(R, .05, rng);
    for (const e of evs) {
      if (e.type === 'lockup') sawLockup = true;
      if (e.type === 'wall') sawWall = true;
      if (e.type === 'truckDispatch') sawDispatch = true;
      if (e.type === 'truckClear') sawClear = true;
    }
    for (const c of R.cars) {
      assert.ok(Number.isFinite(c.p) && Number.isFinite(c.d) && Number.isFinite(c.v) && Number.isFinite(c.yaw));
      assert.ok(c.in.thr >= 0 && c.in.thr <= 1 && c.in.brk >= 0 && c.in.brk <= 1 && c.in.str >= -1 && c.in.str <= 1);
    }
  }
  assert.equal(R.state, 'done', 'race should finish without infinite safety car');
  for (const c of R.cars) if (c.out && c.why === 'Crash') assert.notEqual(c.rec, 'wait', 'crashed cars must be cleared off the track even without a safety car');
  for (const c of R.cars) if (c.out) assert.equal(c.v, 0, 'retired car should decelerate to rest');
}
assert.ok(sawLockup, 'should observe lockup under push');
assert.ok(sawWall, 'should observe wall impact under push');
assert.ok(sawDispatch, 'should dispatch recovery truck');
assert.ok(sawClear, 'dispatched recovery truck should clear wreck');

// Pit Wall Policy: evalPolicyMode + SC pit trigger
{
  const R = { laps: 10, sc: 0 };
  const c = { me: true, p: 5, wear: .4, mode: 'normal', baseMode: 'normal', policy: { pushLast: 2, conserveWear: 60, autoPit: false, pitWear: 65, scPit: true, scWear: 35 } };
  assert.equal(evalPolicyMode(R, c), 'normal');
  c.wear = .62;
  assert.equal(evalPolicyMode(R, c), 'conserve');
  c.p = 8.2;
  assert.equal(evalPolicyMode(R, c), 'push');
  c.wear = .85;
  assert.equal(evalPolicyMode(R, c), 'conserve');

  let seed = 42;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const st = playerStats(TIER.f4, {});
  const ai = Array.from({ length: 9 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: aiStats(TIER.f4, rng, i) }));
  const Rsc = newRace(TIER.f4, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, mode: 'normal', policy: { autoPit: false, pitWear: 65, scPit: true, scWear: 35, pushLast: 0, conserveWear: 0, tires: 4 }, ballast: 1 }, ai, rng);
  grid(Rsc, rng); Rsc.state = 'racing';
  const me = Rsc.cars[0];
  me.p = 1.99; me.v = Rsc.k; me.wear = .4; Rsc.sc = 1; Rsc.scPhase = 'gather';
  const evs = step(Rsc, .5, rng);
  assert.ok(evs.some(e => e.type === 'pitIn' && e.c.me), 'SC pit policy should box player when sc > 0 and wear >= scWear');
}

// Persistent Seasons: 9 unique rivals, standings, and championship payout
{
  let seed = 77;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const t = TIER.kart, teamInfo = { name: 'Me', num: 7, c1: '#e3261b', c2: '#fff', team: 'Redline' };
  const ssn = createSeason(t, 7, 1, rng);
  assert.equal(ssn.rivals.length, 9);
  assert.equal(new Set([7, ...ssn.rivals.map(r => r.num)]).size, 10);
  const order = [{ me: true, out: false }, ...ssn.rivals.map(r => ({ me: false, rivalId: r.id, out: false }))];
  let res;
  for (let r = 0; r < ssn.total; r++) res = recordSeasonRace(ssn, t, order, teamInfo);
  assert.equal(res.done, true);
  assert.equal(res.champPos, 1);
  assert.equal(res.isTitle, true);
  assert.ok(res.bonusCash > 0 && res.bonusFame > 0);
  assert.equal(seasonStandings(ssn, teamInfo)[0].me, true);
}

// Sponsor Contracts: lap, podium, clean, and 10-race expiry
{
  const sp = { active: null, offers: generateOffers() };
  assert.equal(sp.offers.length, 3);
  assert.equal(signOffer(sp, 'lap'), true);
  assert.equal(sponsorLapBonus(sp, 100), 25);
  let settled;
  for (let i = 0; i < 10; i++) settled = settleSponsorRace(sp, { pos: 2, out: false, clean: true, racePurse: 1000 });
  assert.equal(settled.completed, true);
  assert.equal(sp.active, null);
  assert.equal(sp.offers.length, 3);
  signOffer(sp, 'podium');
  assert.equal(settleSponsorRace(sp, { pos: 2, out: false, clean: false, racePurse: 1000 }).bonus, 600);
  sp.active = null; sp.offers = generateOffers();
  signOffer(sp, 'clean');
  assert.equal(settleSponsorRace(sp, { pos: 5, out: false, clean: true, racePurse: 1000 }).bonus, 350);
  assert.equal(settleSponsorRace(sp, { pos: 1, out: false, clean: false, racePurse: 1000 }).bonus, 0);
}

console.log('check: all assertions passed');
