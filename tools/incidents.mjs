// Incident rates per race: spins, and crash retirements split by cause (barrier hit vs car contact).
// Use it after touching physics, driving AI or durability to keep racing exciting but not a demolition derby.
// Usage: node tools/incidents.mjs [races=3] tier:track [tier:track ...]
//   e.g. node tools/incidents.mjs 3 cup:bristol indy:longbeach f2:monaco
import { runRace, seeded, levelsAt } from './harness.mjs';

const args = process.argv.slice(2), N = /^\d+$/.test(args[0]) ? +args.shift() : 3;
const cases = (args.length ? args : ['cup:bristol', 'cup:daytona', 'indy:iowa', 'indy:longbeach', 'gp:monaco', 'gt3:spa', 'kart:newcastle']).map(a => a.split(':'));

for (const [tid, trk] of cases) {
  const rng = seeded(9), n = { wall: 0, contact: 0, spins: 0, tows: 0 };
  const lastContact = new Map();
  for (let k = 0; k < N; k++) runRace(tid, trk, { lv: levelsAt(tid, .5), rng, onEvent: (e, R) => {
    if (e.type === 'contact') lastContact.set(e.b, R.t);
    if (e.type === 'spin') n.spins++;
    if (e.type === 'towed') n.tows++;
    if (e.type === 'dnf' && e.why === 'Crash') lastContact.get(e.c) === R.t ? n.contact++ : n.wall++;
  } });
  const per = x => (x / N).toFixed(1);
  console.log(`${tid.padEnd(5)} ${trk.padEnd(12)} crash DNFs/race ${per(n.wall + n.contact)} (barrier ${per(n.wall)}, contact ${per(n.contact)})  spins ${per(n.spins)}  marshal tows ${per(n.tows)}`);
}
