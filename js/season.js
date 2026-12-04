// Pure season, championship, and sponsor contract logic (no DOM).
import { LIV, DRIVERS, PTS } from './data.js';
import { aiStats, driverTraits, ARCHETYPES } from './skills.js';

export const DEFAULT_POLICY = { autoPit: false, pitWear: 65, scPit: true, scWear: 35, pushLast: 0, conserveWear: 0, tires: 4 };

export const CHAMP_CASH = [3, 2, 1.4, 1, .75, .55, .4, .3, .2, .15];
export const CHAMP_FAME = [60, 40, 28, 20, 14, 10, 6, 4, 2, 1];
export const seasonLength = tier => tier.tracks.length * 2;

const shuffle = (arr, rng) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

export function createSeason(tier, playerNum, num = 1, rng = Math.random) {
  const livs = shuffle(LIV[tier.liv], rng).slice(0, 9);
  const names = shuffle(DRIVERS, rng).slice(0, 9);
  const archs = Object.keys(ARCHETYPES);
  const used = new Set([+playerNum]);
  const rivals = livs.map((l, i) => {
    let n;
    do { n = 2 + Math.floor(rng() * 97); } while (used.has(n));
    used.add(n);
    const st = aiStats(tier, rng, i);
    const arch = archs[Math.floor(rng() * archs.length)];
    const drv = driverTraits(tier, st, arch, rng);
    return { id: 'r' + i, name: names[i], num: n, c1: l[0], c2: l[1], team: l[2], arch, rank: i, st, drv, pts: 0, wins: 0, pods: 0 };
  });
  return { num, round: 0, total: seasonLength(tier), rivals, player: { pts: 0, wins: 0, pods: 0 } };
}

export function seasonStandings(season, teamInfo) {
  const me = { me: true, id: 'me', name: teamInfo.name, num: teamInfo.num, c1: teamInfo.c1, c2: teamInfo.c2, team: teamInfo.team, ...season.player };
  return [me, ...season.rivals].sort((a, b) => b.pts - a.pts || b.wins - a.wins || b.pods - a.pods);
}

export function recordSeasonRace(season, tier, order, teamInfo) {
  order.forEach((c, i) => {
    if (c.out) return;
    const pos = i + 1, pts = PTS[pos - 1] || 0;
    const target = c.me ? season.player : season.rivals.find(r => r.id === c.rivalId);
    if (!target) return;
    target.pts += pts;
    if (pos === 1) target.wins++;
    if (pos <= 3) target.pods++;
  });
  season.round++;
  const table = seasonStandings(season, teamInfo);
  const champPos = table.findIndex(r => r.me) + 1;
  if (season.round >= season.total) {
    const bonusCash = tier.purse * (CHAMP_CASH[champPos - 1] || .15);
    const bonusFame = Math.round((CHAMP_FAME[champPos - 1] || 1) * 3 ** tier.depth);
    return { done: true, champPos, isTitle: champPos === 1, bonusCash, bonusFame, table };
  }
  return { done: false, champPos, isTitle: false, bonusCash: 0, bonusFame: 0, table };
}

const SPONSOR_NAMES = {
  lap: ['Apex Fuel', 'Kestrel Oil', 'Meridian Logistics', 'Veloce Parts'],
  podium: ['Vanguard Watch', 'Aurelia Capital', 'Zenith Chrono', 'Sovereign Aero'],
  clean: ['Helios Insurance', 'Clearline Safety', 'Aegis Glass', 'Civic Mobility'],
};
export const CONTRACT_RACES = 10;

export function generateOffers(rng = Math.random) {
  const pick = arr => arr[Math.floor(rng() * arr.length)];
  return [
    { id: 'lap', name: pick(SPONSOR_NAMES.lap), type: 'lap', rate: 0.25, desc: '+25% lap cash every lap', total: CONTRACT_RACES },
    { id: 'podium', name: pick(SPONSOR_NAMES.podium), type: 'podium', rate: 0.60, desc: '+60% race purse on P1–P3 finish', total: CONTRACT_RACES },
    { id: 'clean', name: pick(SPONSOR_NAMES.clean), type: 'clean', rate: 0.35, desc: '+35% race purse for a clean finish (no contact, spin, or DNF)', total: CONTRACT_RACES },
  ];
}

export function signOffer(sponsorState, type) {
  const offer = sponsorState.offers.find(o => o.type === type);
  if (!offer) return false;
  sponsorState.active = { ...offer, left: offer.total, earned: 0 };
  sponsorState.offers = [];
  return true;
}

export function sponsorLapBonus(sponsorState, baseLapCash) {
  if (!sponsorState?.active || sponsorState.active.type !== 'lap') return 0;
  const b = baseLapCash * sponsorState.active.rate;
  sponsorState.active.earned += b;
  return b;
}

export function settleSponsorRace(sponsorState, { pos, out, clean, racePurse }, rng = Math.random) {
  const a = sponsorState?.active;
  if (!a) return { bonus: 0, completed: false, name: '' };
  let bonus = 0;
  if (a.type === 'podium' && !out && pos <= 3) bonus = racePurse * a.rate;
  else if (a.type === 'clean' && !out && clean) bonus = racePurse * a.rate;
  a.earned += bonus;
  a.left--;
  if (a.left <= 0) {
    const name = a.name, totalEarned = a.earned;
    sponsorState.active = null;
    sponsorState.offers = generateOffers(rng);
    return { bonus, completed: true, name, totalEarned };
  }
  return { bonus, completed: false, name: a.name, left: a.left };
}
