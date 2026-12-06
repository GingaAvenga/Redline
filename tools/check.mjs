import assert from 'node:assert/strict';
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { geo } from '../js/geometry.js';
import { DNF_SHARE, finishMoney, lapMoney, nodeCost } from '../js/economy.js';
import { reqMet, treeFor, treeProgress, playerStats, aiStats, driverTraits, ARCHETYPES } from '../js/skills.js';
const ARCHS = Object.keys(ARCHETYPES);
import { createSeason, seasonStandings, recordSeasonRace, generateOffers, signOffer, sponsorLapBonus, settleSponsorRace, advanceOffline } from '../js/season.js';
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
  const ai = Array.from({ length: 9 }, (_, i) => { const ast = aiStats(TIER.f2, rng); return { name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(TIER.f2, ast, ARCHS[i % ARCHS.length], rng) }; });
  const R = newRace(TIER.f2, TRACKS.monaco, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: driverTraits(TIER.f2, st, 'Balanced', rng), mode: 'push', auto: false, thr: .65, tires: 4, ballast: 1 }, ai, rng);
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
      if (c.spinT <= 0 && !c.out) assert.ok(Math.abs(c.yawV) < 8, `non-spinning yawV leaked: ${c.yawV}`);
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
  const ai = Array.from({ length: 9 }, (_, i) => { const ast = aiStats(TIER.f4, rng, i); return { name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(TIER.f4, ast, ARCHS[i % ARCHS.length], rng) }; });
  const Rsc = newRace(TIER.f4, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: driverTraits(TIER.f4, st, 'Balanced', rng), mode: 'normal', policy: { autoPit: false, pitWear: 65, scPit: true, scWear: 35, pushLast: 0, conserveWear: 0, tires: 4 }, ballast: 1 }, ai, rng);
  grid(Rsc, rng); Rsc.state = 'racing';
  const me = Rsc.cars[0];
  // approach the pit entry under the safety car: the decision is made in the run-up to the pit lane
  const G = Rsc.G, entry = G.pit.entryStartS;
  me.p = 2 + (entry - 25) / G.L; me.v = 30; me.wear = .4; Rsc.sc = 1; Rsc.scPhase = 'gather';
  const evs = step(Rsc, 2, rng);
  assert.ok(evs.some(e => e.type === 'pitIn' && e.c.me), 'SC pit policy should box player when sc > 0 and wear >= scWear');
}

// Persistent Seasons: 9 unique rivals, standings, and championship payout
{
  let seed = 77;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const t = TIER.f2, teamInfo = { name: 'Me', num: 7, c1: '#e3261b', c2: '#fff', team: 'Redline' };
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

// 3-tier contact & class durability
{
  let seed = 9;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const stGp = playerStats(TIER.gp, {}), stCup = playerStats(TIER.cup, {});
  const aiGp = Array.from({ length: 9 }, (_, i) => { const ast = aiStats(TIER.gp, rng, i); return { name: `G${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(TIER.gp, ast, ARCHS[i % ARCHS.length], rng) }; });
  const aiCup = Array.from({ length: 9 }, (_, i) => { const ast = aiStats(TIER.cup, rng, i); return { name: `C${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(TIER.cup, ast, ARCHS[i % ARCHS.length], rng) }; });
  const Rgp = newRace(TIER.gp, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st: stGp, drv: driverTraits(TIER.gp, stGp, 'Balanced', rng), mode: 'push', ballast: 1 }, aiGp, rng);
  const Rcup = newRace(TIER.cup, TRACKS.daytona, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st: stCup, drv: driverTraits(TIER.cup, stCup, 'Balanced', rng), mode: 'conserve', ballast: 1 }, aiCup, rng);
  assert.ok(Rgp.dur < 1 && Rcup.dur > 1, 'open-wheel durability should be lower than stock car durability');

  // Gentle side-by-side overlap -> rub with 0 damage and 0 spin
  grid(Rcup, rng); Rcup.state = 'racing';
  const a = Rcup.cars[0], b = Rcup.cars[1];
  a.p = 1.2; b.p = 1.2; a.d = 0; b.d = Rcup.W * .5; a.v = b.v = Rcup.k * .8;
  const rubEvs = step(Rcup, .02, rng);
  assert.ok(rubEvs.some(e => e.type === 'rub'), 'gentle overlap should emit rub event');
  assert.equal(a.damage, 0); assert.equal(b.damage, 0);
  assert.equal(a.spinT, 0); assert.equal(b.spinT, 0);

  // High-speed rear impact -> contact with tier (shove/shunt)
  grid(Rgp, rng); Rgp.state = 'racing';
  let sawContact = false;
  for (let i = 0; i < 40 && !sawContact; i++) {
    const x = Rgp.cars[0], y = Rgp.cars[1];
    x.p = 1.5; y.p = 1.5 - Rgp.L * .9 / Rgp.G.L; x.d = y.d = 0; x.v = Rgp.k * .3; y.v = Rgp.k * 1.1; x.cool = y.cool = 0;
    const evs = step(Rgp, .02, rng);
    const cEv = evs.find(e => e.type === 'contact');
    if (cEv) {
      sawContact = true;
      assert.ok(cEv.tier === 'shove' || cEv.tier === 'shunt');
    }
  }
  assert.ok(sawContact, 'high-speed rear impact should produce contact event');
}

// Deterministic GP Monza: shunt tier & bounded diveT activations
{
  let sawShunt = false, diveActs = 0;
  for (let s0 = 1; s0 <= 15; s0++) {
    let seed = s0 * 131;
    const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const st = playerStats(TIER.gp, {});
    const ai = Array.from({ length: 9 }, (_, i) => { const ast = aiStats(TIER.gp, rng, i); return { name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(TIER.gp, ast, ARCHS[i % ARCHS.length], rng) }; });
    const R = newRace(TIER.gp, TRACKS.monza, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: driverTraits(TIER.gp, st, 'Balanced', rng), mode: 'push', ballast: 1 }, ai, rng);
    grid(R, rng); R.state = 'racing';
    const prevDive = R.cars.map(() => 0);
    for (let k = 0; k < 24000 && R.state === 'racing'; k++) {
      const evs = step(R, .05, rng);
      for (const e of evs) if (e.type === 'contact' && e.tier === 'shunt') sawShunt = true;
      if (s0 === 1) {
        for (let i = 0; i < R.cars.length; i++) {
          const d = R.cars[i].diveT;
          if (d > prevDive[i]) diveActs++;
          prevDive[i] = d;
        }
      }
    }
  }
  assert.ok(diveActs < 60, `diveT activations too high: ${diveActs}`);
  assert.ok(sawShunt, 'should observe at least one shunt in GP Monza');
}

// Offline progression: 12 races with 10-race sponsor contract & 8-race season
{
  let seed = 101;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const t = TIER.f2, teamInfo = { name: 'Me', num: 7, c1: '#e3261b', c2: '#fff', team: 'Redline' };
  const state = { seasons: {}, trophies: {}, sponsor: { active: null, offers: generateOffers(rng) } };
  assert.equal(signOffer(state.sponsor, 'podium'), true);
  const res = advanceOffline(state, t, teamInfo, 12, 1, 50, 500, rng);
  assert.equal(state.sponsor.active, null);
  assert.equal(state.sponsor.offers.length, 3);
  assert.equal(state.trophies[t.id].seasons, 1);
  assert.equal(state.seasons[t.id].num, 2);
  assert.equal(state.seasons[t.id].round, 4);
  assert.ok(res.seasonsDone === 1 && res.bonusCash > 0 && res.bonusFame > 0);
}

// All 18 OSM circuits: pts, env, finite geo(t), and deterministic race completion
{
  const tracks = Object.values(TRACKS);
  assert.equal(tracks.length, 18, 'expected 18 tracks in TRACKS');
  for (let idx = 0; idx < tracks.length; idx++) {
    const t = tracks[idx];
    const id = t.id;
    assert.ok(Array.isArray(t.pts) && t.pts.length >= 20, `${id} must have t.pts array with >= 20 points`);
    for (const [x, y] of t.pts) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `${id} pts must be finite`);
    }
    assert.ok(Array.isArray(t.env), `${id} must have t.env array`);

    const G = geo(t);
    assert.ok(Number.isFinite(G.L) && G.L > 0, `${id} G.L must be finite > 0`);
    assert.ok(Number.isFinite(G.hw) && G.hw > 0, `${id} G.hw must be finite > 0`);
    assert.ok(Number.isFinite(G.T) && G.T > 0, `${id} G.T must be finite > 0`);
    assert.ok(G.N >= 80, `${id} G.N must be >= 80`);
    for (const b of G.bounds) assert.ok(Number.isFinite(b), `${id} G.bounds must be finite`);

    const tier = t.type === 'kart' ? TIER.kart : t.type === 'oval' ? (id === 'indy' ? TIER.indy : TIER.cup) : t.type === 'street' ? TIER.f2 : TIER.gt3;
    let seed = (idx + 1) * 313;
    const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const st = playerStats(tier, {});
    const ai = Array.from({ length: 9 }, (_, i) => {
      const ast = aiStats(tier, rng, i);
      return { name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(tier, ast, ARCHS[i % ARCHS.length], rng) };
    });
    const R = newRace(tier, t, { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: driverTraits(tier, st, 'Balanced', rng), mode: 'normal', ballast: 1 }, ai, rng);
    grid(R, rng);
    R.state = 'racing';
    for (let k = 0; k < 30000 && R.state === 'racing'; k++) { // 40-lap low-bank ovals (Iowa) finish near ~26.5k steps
      step(R, .05, rng);
      for (const c of R.cars) {
        assert.ok(Number.isFinite(c.p) && Number.isFinite(c.d) && Number.isFinite(c.v) && Number.isFinite(c.yaw), `${id} non-finite car state`);
      }
    }
    assert.equal(R.state, 'done', `${id} race should finish`);
  }
}

console.log('check: all assertions passed');
