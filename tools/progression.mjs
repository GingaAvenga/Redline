// Career simulator: plays a series race by race with the real physics, buying the cheapest
// available upgrade after each race, until the garage is maxed. Reports races, time and results.
// Usage: node tools/progression.mjs [tier ...]
import { TIER, PTS } from '../js/data.js';
import { playerStats, treeFor, reqMet, treeProgress } from '../js/skills.js';
import { nodeCost, lapMoney, finishMoney } from '../js/economy.js';
import { runRace, seeded } from './harness.mjs';

const OVERHEAD = 25; // grid, lights and results screen, seconds per race at 1× speed

export function career(tid, { rng = seeded(11), log = false } = {}) {
  const t = TIER[tid];
  let money = 0, fame = 0, lv = {}, races = 0, secs = 0, wins = 0, pods = 0, dnf = 0, best = 99;
  const firstAt = {};
  while (!treeProgress(tid, lv).done && races < 400) {
    const st = playerStats(t, lv), mult = st.prize * (1 + Math.log10(1 + fame / 50) * .35);
    let laps = 0;
    const { R, me, pos } = runRace(tid, t.tracks[races % t.tracks.length], { lv, rng, onEvent: e => { if (e.type === 'lap' && e.c.me) laps++; } });
    money += laps * lapMoney(t, R.laps, mult) + finishMoney(t, pos, me.out, mult);
    fame += me.out ? 0 : Math.round((PTS[pos - 1] || 0) * 3 ** t.depth);
    races++; secs += R.t + OVERHEAD;
    if (me.out) dnf++; else { if (pos === 1) wins++; if (pos <= 3) pods++; best = Math.min(best, pos); }
    for (const m of [3, 1]) if (best <= m && !firstAt[m]) firstAt[m] = races;
    for (;;) { // greedy: always buy the cheapest available upgrade
      const opts = treeFor(tid).filter(n => (lv[n.key] || 0) < n.max && reqMet(n, lv)).map(n => ({ n, c: nodeCost(t, n, lv[n.key] || 0) })).sort((a, b) => a.c - b.c);
      if (!opts.length || opts[0].c > money) break;
      money -= opts[0].c; lv[opts[0].n.key] = (lv[opts[0].n.key] || 0) + 1;
    }
    if (log && races % 5 === 0) console.log(`  race ${races}: ${treeProgress(tid, lv).have} levels, $${Math.round(money)}`);
  }
  return { tid, races, hours: secs / 3600, fame, wins, pods, dnf, firstPodium: firstAt[3], firstWin: firstAt[1] };
}

if (process.argv[1].endsWith('progression.mjs')) {
  const ids = process.argv.slice(2);
  for (const id of ids.length ? ids : ['kart']) {
    const r = career(id);
    console.log(`${r.tid.padEnd(6)} races ${String(r.races).padStart(4)}  ${r.hours.toFixed(1)}h at 1× speed  fame ${r.fame}  wins ${r.wins} podiums ${r.pods} DNFs ${r.dnf}  first podium race ${r.firstPodium ?? '–'}  first win race ${r.firstWin ?? '–'}`);
  }
}
