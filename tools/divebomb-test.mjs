import assert from 'node:assert/strict';
import { TIERS } from '../js/data.js';
import { TRACKS } from '../js/tracks.js';
import { newRace, grid, step } from '../js/sim.js';
import { pose, idx, lineAt } from '../js/geometry.js';

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const baseSt = {
  pace: 1, grip: 1, top: 1, launch: 1, wear: 1, safe: 1, rel: 0,
  craft: 0.65, fuel: 1, ers: 1, p2p: 0, drs: 0, om: 0, hybrid: 0,
  draft: 1, stop: 2.5, twoTire: false, noise: 0.004,
};

function findHeavyCornerEntry(G, backDist = 55) {
  let bestI = 0, bestCn = 0;
  for (let i = 0; i < G.N; i++) {
    if (G.cn[i] > bestCn) { bestCn = G.cn[i]; bestI = i; }
  }
  const apexS = bestI * G.ds;
  const entryS = ((apexS - backDist) % G.L + G.L) % G.L;
  const insideSign = Math.sign(G.signedK[bestI] || lineAt(G, apexS) || 1);
  return { apexS, entryS, insideSign, bestCn };
}

function placeCar(R, c, s, d, v, initIntent = 'DRAFTING') {
  const G = R.G;
  const ss = ((s % G.L) + G.L) % G.L;
  const ps = pose(G, ss, d);
  c.s = ss;
  c.p = 1 + ss / G.L;
  c.d = d;
  c.x = ps.x; c.y = ps.y;
  c.theta = ps.a;
  c.v = v;
  c.vx = Math.cos(ps.a) * v;
  c.vy = Math.sin(ps.a) * v;
  c.vLon = v; c.vLat = 0;
  c.omega = 0; c.beta = 0; c.yaw = 0;
  c.segIdx = idx(G, ss);
  c.intent = initIntent;
  c.intentT = initIntent === 'ATTACK_INSIDE' ? 0.9 : 0;
  c.passSide = 0;
  c.passSideT = 0;
  c.diveT = 0;
  c.diveCool = 0;
  c.tgt = d;
  c.tgtSmooth = d;
  c.laneOffTgt = d - lineAt(G, ss);
  c.vdSmooth = v;
}

function runScenario({ name, seed, backDist = 55, gapCars, atkSpeedMul = 1.0, defSpeedMul = 0.95, defenderD, closeDoor, initAtkIntent = 'DRAFTING', attackerDrv, ticks = 100 }) {
  const tier = TIERS.find(t => t.id === 'f4');
  const track = TRACKS.monza;
  const rng = mulberry32(seed);
  const p = { name: 'Defender', num: 1, c1: '#e3261b', c2: '#fff', team: 'T', st: baseSt };
  const ai = [{
    name: 'Attacker', num: 2, c1: '#2563eb', c2: '#fff', team: 'T', st: baseSt,
    drv: attackerDrv,
  }];
  const R = newRace(tier, track, p, ai, rng);
  R.laps = 10;
  grid(R, rng);
  R.state = 'racing';
  const G = R.G;
  const { entryS, insideSign } = findHeavyCornerEntry(G, backDist);
  const baseV = (G.vs ? G.vs[idx(G, entryS)] : 36) * 0.88;
  const def = R.cars[0];
  const atk = R.cars[1];
  const defStartD = defenderD * insideSign;
  placeCar(R, def, entryS, defStartD, baseV * defSpeedMul);
  placeCar(R, atk, entryS - R.L * gapCars, initAtkIntent === 'ATTACK_INSIDE' ? (defStartD + insideSign * R.W * 1.3) : defStartD, baseV * atkSpeedMul, initAtkIntent);
  if (initAtkIntent === 'ATTACK_INSIDE') {
    atk.passSide = insideSign;
    atk.passSideT = 1.0;
  }

  const intents = new Set();
  let attackInsideTicks = 0;
  let switchbackTicks = 0;
  let offTrackTicks = 0;
  let maxOverTarmac = 0;
  let sawDoorCloseAbort = false;
  let prevIntent = atk.intent;

  for (let t = 0; t < ticks; t++) {
    if (closeDoor && t >= 2 && t <= 30) {
      // Defender closes the inside door in the braking zone
      def.defT = 1.0;
      def.defSide = insideSign;
      def.intent = 'DEFENDING';
      def.intentT = 0.5;
      def.d = insideSign * Math.max(0, G.hw - R.W * 1.1);
    }
    step(R, 0.05, rng);
    intents.add(atk.intent);
    if (atk.intent === 'ATTACK_INSIDE') attackInsideTicks++;
    if (atk.intent === 'SWITCHBACK') switchbackTicks++;
    if (prevIntent === 'ATTACK_INSIDE' && atk.intent === 'SWITCHBACK') sawDoorCloseAbort = true;
    prevIntent = atk.intent;
    if (atk.offTrack) offTrackTicks++;
    const over = Math.abs(atk.d) - G.hw;
    if (over > maxOverTarmac) maxOverTarmac = over;
  }

  return {
    name,
    intents: [...intents],
    attackInsideTicks,
    switchbackTicks,
    offTrackTicks,
    maxOverTarmac: +maxOverTarmac.toFixed(3),
    sawDoorCloseAbort,
  };
}

// Scenario 1: Unfeasible deep divebomb with defender closing the inside door in the braking zone
const s1 = runScenario({
  name: 'unfeasible-closing-door',
  seed: 4201,
  backDist: 55,
  gapCars: 1.8,
  atkSpeedMul: 1.02,
  defSpeedMul: 0.96,
  defenderD: 0.4,
  closeDoor: true,
  initAtkIntent: 'ATTACK_INSIDE',
  attackerDrv: { arch: 'Balanced', skill: 0.7, braking: 0.65, aggression: 0.55, composure: 0.65, patience: 0.65, consistency: 0.7, lineBias: 0 },
});

// Scenario 2: Feasible aggressive lunge with open inside tarmac
const s2 = runScenario({
  name: 'feasible-aggressive-lunge',
  seed: 4202,
  backDist: 55,
  gapCars: 1.25,
  atkSpeedMul: 1.04,
  defSpeedMul: 0.92,
  defenderD: -2.2, // leaves wide open inside tarmac
  closeDoor: false,
  initAtkIntent: 'ATTACK_INSIDE',
  attackerDrv: { arch: 'Late Braker', skill: 0.8, braking: 0.75, aggression: 0.85, composure: 0.7, patience: 0.35, consistency: 0.75, lineBias: 0 },
});

console.log('Scenario 1:', JSON.stringify(s1));
console.log('Scenario 2:', JSON.stringify(s2));

assert.ok(s1.sawDoorCloseAbort || s1.switchbackTicks > 0, `Unfeasible divebomb should abort into SWITCHBACK, got intents=${s1.intents.join(',')}`);
assert.equal(s1.offTrackTicks, 0, `Unfeasible divebomb should not cut off-track, got ${s1.offTrackTicks} ticks`);
assert.ok(s2.attackInsideTicks > 0, `Feasible aggressive lunge should hold ATTACK_INSIDE, got intents=${s2.intents.join(',')}`);
assert.equal(s2.offTrackTicks, 0, `Feasible aggressive lunge should stick apex without going off-track, got ${s2.offTrackTicks} ticks`);
console.log('divebomb-test PASS');
