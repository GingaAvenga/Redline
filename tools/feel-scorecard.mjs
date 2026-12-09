// Permanent 5-Class Physics Freeze Scorecard:
// Measures apex/pack cleanliness, lockups, wall hits, DNFs, and active racing across 5 disciplines.
import assert from 'node:assert/strict';
import { TIER } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, step } from '../js/sim.js';

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CASES = [
  { tid: 'f2',   trk: 'monza',     seed: 101, maxWalls: 4,  maxLocks: 20, maxSpins: 1, maxDnfs: 0, maxOff0: 120, minPosChg: 2 },
  { tid: 'gp',   trk: 'spa',       seed: 202, maxWalls: 6,  maxLocks: 25, maxSpins: 1, maxDnfs: 0, maxOff0: 120, minPosChg: 3 },
  { tid: 'gt3',  trk: 'monaco',    seed: 303, maxWalls: 14, maxLocks: 25, maxSpins: 1, maxDnfs: 0, maxOff0: 60,  minPosChg: 3 },
  { tid: 'cup',  trk: 'daytona',   seed: 404, maxWalls: 6,  maxLocks: 5,  maxSpins: 1, maxDnfs: 0, maxOff0: 40,  minPosChg: 4 },
  { tid: 'kart', trk: 'newcastle', seed: 505, maxWalls: 4,  maxLocks: 25, maxSpins: 1, maxDnfs: 0, maxOff0: 80,  minPosChg: 4 },
];

console.log('Class Track      Laps  Best    Cnt  Wall  Spin  Lock  DNF   Off0  PosChg  Status');
let failed = 0;

for (const cfg of CASES) {
  const rng = mulberry32(cfg.seed);
  const st = { pace: 1, grip: 1, top: 1, wear: 1, pit: 1, rel: 0, safe: 1, fuel: 1, ers: 1, p2p: 0, craft: 0.65, noise: 0.008 };
  const mkDrv = () => ({ arch: 'Balanced', skill: 0.75, braking: 0.75, aggression: 0.58, composure: 0.75, patience: 0.65, consistency: 0.78, lineBias: 0 });
  const ai = Array.from({ length: 7 }, (_, i) => ({ name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st, drv: mkDrv() }));
  const R = newRace(TIER[cfg.tid], TRACKS[cfg.trk], { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: mkDrv(), mode: 'normal' }, ai, rng);
  R.laps = 4;
  grid(R, rng);
  R.state = 'racing';

  let contacts = 0, walls = 0, spins = 0, locks = 0, dnfs = 0, offSteps = 0, posChg = 0;
  let prevOrd = R.cars.map(c => c.id).join(',');
  for (let k = 0; k < 42000 && R.cars[0].laps < 3; k++) {
    const evs = step(R, 0.01, rng);
    for (const e of evs) {
      if (e.type === 'contact') contacts++;
      if (e.type === 'wall') walls++;
      if (e.type === 'spin') spins++;
      if (e.type === 'lockup') locks++;
      if (e.type === 'dnf') dnfs++;
    }
    if (R.cars[0].offTrack) offSteps++;
    if (k % 50 === 0) {
      const ord = [...R.cars].sort((a, b) => b.p - a.p).map(c => c.id).join(',');
      if (ord !== prevOrd) { posChg++; prevOrd = ord; }
    }
  }

  const c0 = R.cars[0];
  const errs = [];
  if (c0.laps < 3) errs.push(`laps=${c0.laps}<3`);
  if (walls > cfg.maxWalls) errs.push(`walls=${walls}>${cfg.maxWalls}`);
  if (locks > cfg.maxLocks) errs.push(`locks=${locks}>${cfg.maxLocks}`);
  if (spins > cfg.maxSpins) errs.push(`spins=${spins}>${cfg.maxSpins}`);
  if (dnfs > cfg.maxDnfs) errs.push(`dnfs=${dnfs}>${cfg.maxDnfs}`);
  if (offSteps > cfg.maxOff0) errs.push(`off0=${offSteps}>${cfg.maxOff0}`);
  if (posChg < cfg.minPosChg) errs.push(`posChg=${posChg}<${cfg.minPosChg}`);

  const ok = errs.length === 0;
  if (!ok) failed++;
  console.log(
    `${cfg.tid.padEnd(5)} ${cfg.trk.padEnd(10)} ${String(c0.laps).padStart(4)}  ${(c0.best ? c0.best.toFixed(1) + 's' : '-').padStart(6)}  ` +
    `${String(contacts).padStart(3)}  ${String(walls).padStart(4)}  ${String(spins).padStart(4)}  ${String(locks).padStart(4)}  ${String(dnfs).padStart(3)}  ` +
    `${String(offSteps).padStart(5)}  ${String(posChg).padStart(6)}  ${ok ? 'PASS' : 'FAIL (' + errs.join(', ') + ')'}`
  );
}

assert.equal(failed, 0, `${failed} scorecard case(s) failed`);
console.log('\nfeel-scorecard: ALL 5 CLASSES PASSED!');
