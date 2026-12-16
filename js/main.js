// Game shell: economy, saving, race lifecycle and UI. Simulation lives in sim.js, drawing in render.js.
import { TIERS, TIER, BRANCHES, PTS } from './data.js';
import { TRACKS } from './tracks.js';
import { newRace, grid, step, standings, raceLaps, lapTime, isExciting, deploySafetyCar, addSpill } from './sim.js';
import { mayAttack, callAttack } from './pit-call.js';
import { makeView } from './render.js';
import { drawCar } from './render-art.js';
import { geo } from './geometry.js';
import { treeFor, playerStats, RULES, BRANCH_NAMES, treeProgress, driverTraits } from './skills.js';
import { nodeCost, lapMoney, finishMoney, sectorMoney, fastestLapMoney } from './economy.js';
import { DEFAULT_POLICY, createSeason, seasonStandings, seasonRival, recordSeasonRace, generateOffers, signOffer, sponsorLapBonus, settleSponsorRace, advanceOffline } from './season.js';
import { flavor } from './flavor.js';
import { createDirector, directShot } from './director.js';
import { createReplayController } from './replay.js';
import { createAudioEngine } from './audio.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hex = (v, d) => /^#[0-9a-f]{6}$/i.test(v) ? v : d;
function fmt(n) {
  if (n < 1000) return n < 100 && n % 1 ? n.toFixed(1) : Math.floor(n).toString();
  const u = ['K', 'M', 'B', 'T', 'Qa', 'Qi'], e = Math.min(u.length, Math.floor(Math.log10(n) / 3)), v = n / 1000 ** e;
  return (v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.round(v)) + u[e - 1];
}
const dur = s => s >= 3600 ? Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm' : Math.max(1, Math.round(s / 60)) + 'm';
const secs = t => t == null ? '–' : t >= 60 ? Math.floor(t / 60) + ':' + (t % 60).toFixed(2).padStart(5, '0') : t.toFixed(2) + 's';
const DEV = location.hash === '#dev';
const telemetryEnabled = () => !!(window.REDLINE_TELEMETRY || new URLSearchParams(location.search).get('telemetry') === '1' || location.hash.includes('telemetry'));
const ptsLabel = n => `${n} pt${n === 1 ? "" : "s"}`;

/* ---------- save ---------- */
const KEY = 'redline-v3';
const fresh = () => ({ v: 3, money: 0, tf: {}, tier: 'kart', trackSel: {}, unlocked: ['kart'], lv: {}, ballast: {},
  policy: {}, seasons: {}, trophies: {}, sponsor: { active: null, offers: generateOffers() },
  team: { name: 'Redline Racing', driver: 'You', num: 7, c1: '#e3261b', c2: '#f3f3f1' },
  mode: 'normal', autoStart: false, simSpeed: 1, autoSlow: true, tvCam: false, camMode: 'iso', audioVol: 0.7, acousticRays: false, best: {}, races: 0, wins: 0, journal: [], last: Date.now() });
const RENAMED_TRACKS = { riverside: 'newcastle', hillcrest: 'southgarda' }; // ids changed when the kart circuits became real venues
let S = fresh(), migrated = false, loadFailed = false, saveWarned = false;
try {
  const d = JSON.parse(localStorage.getItem(KEY));
  if (d && d.v === 3) {
    S = Object.assign(fresh(), d); S.team = Object.assign(fresh().team, d.team);
    if (!Array.isArray(S.journal)) S.journal = [];
    if (!S.policy || typeof S.policy !== 'object') S.policy = {};
    if (!Object.keys(S.policy).length) S.policy[S.tier] = { ...DEFAULT_POLICY, autoPit: !!d.auto, pitWear: d.thr || 65, tires: d.tires || 4 };
    for (const k of ['auto', 'thr', 'tires', 'round']) delete S[k]; // superseded by pit-wall policies and seasons
    for (const [t, id] of Object.entries(S.trackSel)) S.trackSel[t] = RENAMED_TRACKS[id] || id;
    for (const k of Object.keys(S.best)) { const [t, id] = k.split(':'); if (RENAMED_TRACKS[id]) { S.best[t + ':' + RENAMED_TRACKS[id]] = S.best[k]; delete S.best[k]; } }
    if (!S.seasons || typeof S.seasons !== 'object') S.seasons = {};
    if (!S.trophies || typeof S.trophies !== 'object') S.trophies = {};
    if (!S.sponsor || typeof S.sponsor !== 'object') S.sponsor = { active: null, offers: generateOffers() };
    if (!S.sponsor.active && (!Array.isArray(S.sponsor.offers) || !S.sponsor.offers.length)) S.sponsor.offers = generateOffers();
  }
  else {
    const o = JSON.parse(localStorage.getItem('redline-v2'));
    if (o && o.v === 2) { // keep the team, fame and bank; garages are per series now
      for (const k of ['money', 'tf', 'unlocked', 'races', 'wins', 'mode', 'autoStart']) if (k in o) S[k] = o[k];
      S.team = Object.assign(fresh().team, o.team); S.tier = TIER[o.tier] ? o.tier : 'kart'; migrated = true;
    }
  }
  if (!TIER[S.tier]) S.tier = 'kart';
} catch (e) { loadFailed = true; S = fresh(); }
if (DEV) {
  const qTier = new URLSearchParams(location.search).get('tier');
  if (qTier && TIER[qTier]) { if (!S.unlocked.includes(qTier)) S.unlocked.push(qTier); S.tier = qTier; }
}
S.simSpeed = [1, 2, 5, 10].includes(S.simSpeed) ? S.simSpeed : 1; S.autoSlow = S.autoSlow !== false;
let debugSession = false;
const save = () => {
  if (debugSession || loadFailed) return;
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) {
    if (!saveWarned) { saveWarned = true; toast('Could not save progress to browser storage.'); }
  }
};

/* ---------- derived ---------- */
const tier = () => TIER[S.tier];
const lvOf = id => S.lv[id] || (S.lv[id] = {});
const stats = () => playerStats(tier(), lvOf(S.tier));
const trackId = () => { const t = tier(), s = S.trackSel[t.id]; return t.tracks.includes(s) ? s : t.tracks[0]; };
const track = () => TRACKS[trackId()];
const fame = () => Object.values(S.tf).reduce((a, b) => a + b, 0);
const fanMult = () => 1 + Math.log10(1 + fame() / 50) * .35;
const mult = () => stats().prize * fanMult();
const lapPrize = laps => lapMoney(tier(), laps, mult());
const racePrize = (pos, out) => finishMoney(tier(), pos, out, mult());
// dollars: exact up to $100K, then $1.25M style
const usd = n => n < 1e5 ? '$' + Math.round(n).toLocaleString('en-US') : '$' + fmt(n);
const fameOk = id => { const t = TIER[id]; return !t.parent || (S.tf[t.parent] || 0) >= t.unlock; };
const garageOk = id => { const t = TIER[id]; return !t.parent || treeProgress(t.parent, S.lv[t.parent] || {}).done; };
// promotion needs both: enough fame in the feeder series and a fully built garage there
const isUnlocked = id => S.unlocked.includes(id) || (fameOk(id) && garageOk(id));
const story = txt => esc(txt.replace(/\{driver\}/g, S.team.driver).replace(/\{team\}/g, S.team.name));
const ballastN = () => tier().feat.bop ? (S.ballast[S.tier] || 0) : 0;
const team = () => ({ name: S.team.driver, num: S.team.num, c1: hex(S.team.c1, '#e3261b'), c2: hex(S.team.c2, '#f3f3f1'), team: S.team.name });
const comp = st => st.pace * (.5 * st.grip + .5 * st.top);
function policyOf(id) {
  if (!S.policy[id]) S.policy[id] = { ...DEFAULT_POLICY };
  return S.policy[id];
}
function seasonOf(id) {
  if (!S.seasons[id]) S.seasons[id] = createSeason(TIER[id], S.team.num, 1, Math.random);
  return S.seasons[id];
}

function toast(t) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; $('toasts').append(d); setTimeout(() => d.remove(), 5500); }

/* ---------- race lifecycle ---------- */
const view = makeView($('cv'));
const audio = createAudioEngine();
let audioOn = false;
function setAudioOn(on) {
  audioOn = !!on;
  audio.setVolume(S.audioVol ?? 0.7);
  audio.setEnabled(audioOn);
  $('audio-btn')?.setAttribute('aria-pressed', audioOn);
}
function setAcousticRays(on) {
  S.acousticRays = !!on;
  view.setAcousticOverlay(S.acousticRays);
  audio.setDebugRays?.(S.acousticRays);
  $('rays-btn')?.setAttribute('aria-pressed', S.acousticRays);
  save();
}
function setCamMode(mode) {
  const m = mode === 'trackside' ? 'trackside' : (mode === 'top' || mode === '2d') ? 'top' : mode === 'ground' ? 'ground' : 'iso';
  view.setCamMode(m);
  if (m !== 'ground' && m !== 'trackside') { S.camMode = m; save(); }
}
if (!new URLSearchParams(location.search).get('cam') && S.camMode === 'top') view.setCamMode('top');
// TV camera: a director follows the most exciting battle on track (js/director.js).
let tv = null;
function setTv(on) {
  tv = on ? createDirector() : null; S.tvCam = !!on; save();
  if (on) view?.clearManualZoom?.();
  else { $('tvcap').hidden = true; view?.setFocusGroup?.([]); }
}
if (S.tvCam) tv = createDirector();
const SPEEDS = [1, 2, 5, 10];
let R = null, raceRival = null, phase = 'grid', lightT = 0, goAt = 3.4, doneT = 0, playerDnfT = 0, pendingAwaySec = 0, feed = [], floaters = [], speed = S.simSpeed, slowHold = 0, slowReason = '', raceClean = true;
const newRaceReport = () => ({ sectors: 0, sponsor: 0, split: '' });
let report = newRaceReport();
function presentEvents(events, race) {
  view.onEvents(events, race);
  audio.onEvents(events, race);
}
const replayCtl = createReplayController({ $, esc, view, getRace: () => R, setPhase: p => { phase = p; }, showOv, onEvents: presentEvents });
function aiField() {
  return seasonOf(S.tier).rivals.map(r => ({ ...r, rivalId: r.id }));
}
function syncPlayer() {
  const me = R.cars[0], p = team(), pol = policyOf(S.tier);
  Object.assign(me, { name: p.name, num: p.num, c1: p.c1, c2: p.c2, team: p.team, baseMode: S.mode, policy: pol, auto: pol.autoPit, thr: pol.pitWear / 100, tires: pol.tires });
  if (!pol.pushLast && !pol.conserveWear) me.mode = S.mode;
}
function setupRace() {
  if (tv) tv = createDirector();
  const t = tier(), tr = track(), st = stats(), pol = policyOf(t.id);
  R = newRace(t, tr, { ...team(), st, drv: driverTraits(t, st, 'Balanced', Math.random), mode: S.mode, auto: pol.autoPit, thr: pol.pitWear / 100, tires: pol.tires, policy: pol, ballast: 1 - .012 * ballastN() }, aiField(), Math.random, { telemetry: telemetryEnabled() });
  grid(R, Math.random);
  raceRival = seasonOf(t.id).round ? seasonRival(seasonOf(t.id), team()) : null; // the championship rival to beat (from round 2)
  phase = 'grid'; playerDnfT = 0; slowHold = 0; slowReason = ''; raceClean = true; report = newRaceReport(); feed = []; floaters = []; replayCtl.reset();
  view.setTrack(tr); view.resetFx();
  audio.setTrack(tr, geo(tr));
  showOv('grid'); renderGrid(); hud();
}
function startRace() { if (phase !== 'grid') return; phase = 'lights'; lightT = 0; goAt = 3 + Math.random() * .8; view.setFollow(true); showOv('lights'); }
function showOv(which) { for (const k of ['grid', 'lights', 'res']) $('ov-' + k).classList.toggle('on', k === which); }

function log(text, mine) {
  const lead = R ? standings(R)[0] : null;
  feed.unshift({ t: R?.t || 0, lap: lead ? Math.min(R.laps, lead.laps + 1) : 1, text, mine });
  feed.length = Math.min(feed.length, 500);
}
function handle(evs) {
  for (const e of evs) {
    const me = e.c && e.c.me;
    if ((e.type === 'sector' || e.type === 'lap') && me) {
      const base = sectorMoney(tier(), R.laps, mult()), sb = sponsorLapBonus(S.sponsor, base), g = base + sb; S.money += g;
      report.sectors += base;
      report.sponsor += sb;
      if (sb > 0) renderSponsor();
      const q = view.at(e.c.s, e.c.d); floaters.push({ x: q.x, y: q.y, txt: (e.type === 'sector' ? `S${e.sector} ` : '') + '+' + usd(g), t: 0 });
      if (e.type === 'lap') {
        const k = S.tier + ':' + R.track, best = S.best[k];
        const improved = !best || e.lt < best;
        if (improved) S.best[k] = e.lt;
        const delta = best ? ` · ${improved ? '−' : '+'}${Math.abs(e.lt - best).toFixed(2)}s` : '';
        report.split = `${improved ? 'Personal best' : 'Last vs best'} ${secs(e.lt)}${delta}`;
        if (improved && best) { log(report.split, true); audio.personalBest(); }
      }
    } else if (e.type === 'pitIn') log(`${me ? 'Boxing' : e.c.name + ' pits'}${e.c.twoStop ? ' for two tires' : ''} (stop ${e.c.stops})`, me);
    else if (e.type === 'pitRepair' && me) log(`Repairs complete · ${e.repairT.toFixed(1)}s added to service`, true);
    else if (e.type === 'pitOut' && me) log(`Rejoined P${standings(R).indexOf(e.c) + 1} · ${e.c.pitDur.toFixed(1)}s service`, true);
    else if (e.type === 'contact') {
      const mine = e.a.me || e.b.me;
      if (mine) raceClean = false;
      log(`${e.tier === 'shunt' ? 'Heavy shunt' : 'Contact'}: ${e.b.name} and ${e.a.name}`, mine);
      if (mine) {
        const self = e.a.me ? e.a : e.b, other = e.a.me ? e.b : e.a;
        toast(`Contact with ${other.name}! You lost time` + (self.damage > .005 ? ` and have ${Math.round(self.damage * 100)}% damage. Pit to repair it.` : '.'));
      }
    } else if (e.type === 'spin') { if (me) raceClean = false; log(`${e.c.name} spins`, me); if (me) toast(e.c.wear > .85 ? 'You spun on worn-out tires!' : 'You spun! Back on track.'); }
    else if (e.type === 'flag') log(`Chequered flag: ${e.c.name} wins`, me);
    else if (e.type === 'dnf') {
      if (me) raceClean = false;
      const reason = e.why === 'Crash' ? 'crash damage' : e.why === 'Beached' ? 'beached in gravel' : e.why === 'Detached wheel' ? 'lost a wheel' : 'mechanical failure';
      log(`${e.c.name} retires: ${reason}`, me);
      if (me) {
        playerDnfT = 3;
        const msg = e.why === 'Crash' ? 'Your race is over: too much damage to continue.'
          : e.why === 'Beached' ? 'Your race is over: beached in the gravel trap.'
          : e.why === 'Detached wheel' ? 'Your race is over: a wheel came off in the impact.'
          : 'Your car has broken down. Out of the race. Engineering upgrades make failures rarer.';
        toast(msg);
      }
    }
    else if (e.type === 'wall' && (e.imp > .45 || e.fire > .4) && !(R.t - (e.c.wallLogT ?? -9) < 4)) { e.c.wallLogT = R.t; // one line per crash, not per bounce
      if (me) raceClean = false; log(`${e.c.name} hits the barrier${e.fire > .4 ? ' — fire!' : ''}`, me); }
    else if (e.type === 'truckDispatch') log(`Recovery crew dispatched for ${e.c.name}`, false);
    else if (e.type === 'marshalClear') log(`Marshals cleared ${e.c.name}'s ${R.carKind === 'kart' ? 'kart' : 'car'} off track`, false);
    else if (e.type === 'truckClear') log(`Track clear: ${e.c.name}'s car removed`, false);
    else if (e.type === 'vsc') { log('Virtual Safety Car: slow to delta, no overtaking', false); toast('Virtual Safety Car: gaps preserved while marshals clear the car.'); }
    else if (e.type === 'vscEnding') log('VSC ending: prepare for green flag', false);
    else if (e.type === 'vscEnd') log('Green flag: racing resumes', false);
    else if (e.type === 'sc') { log(`${e.name}! The field bunches up, no overtaking`, false); toast(`${e.name}: the field bunches up. A chance to make up ground, and a cheap time to pit.`); }
    else if (e.type === 'scEnd') log('Green flag: racing resumes', false);
    else if (e.type === 'end') endRace();
  }
}
function endRace() {
  const order = standings(R), me = R.cars[0], pos = order.indexOf(me) + 1, t = tier(), out = me.out, pts = out ? 0 : PTS[pos - 1] || 0;
  // fastest lap: bonus cash, fame and a championship point if you finish in the top 10
  const fastest = R.fastest ? R.cars[R.fastest.id] : null, myFastest = fastest === me && !out && pos <= 10;
  const flCash = myFastest ? fastestLapMoney(t, mult()) : 0;
  const fm = Math.round((pts + (myFastest ? 1 : 0)) * 3 ** t.depth), cash = racePrize(pos, out) + flCash;
  S.tf[t.id] = (S.tf[t.id] || 0) + fm; S.money += cash; S.races++; if (pos === 1 && !out) S.wins++;
  const rivalCar = raceRival && order.find(c => c.rivalId === raceRival.rival.id);
  const story = { grid: me.gridPos, pos: out ? 0 : pos, led: me.led, clean: raceClean, out, why: me.why,
    fastest: fastest && R.fastest ? { mine: myFastest, name: fastest.name, t: R.fastest.t, cash: flCash } : null,
    rival: rivalCar ? { name: rivalCar.name, pos: order.indexOf(rivalCar) + 1, out: rivalCar.out, beat: !out && (rivalCar.out || order.indexOf(me) < order.indexOf(rivalCar)) } : null };
  const sp = settleSponsorRace(S.sponsor, { pos: out ? 0 : pos, out, clean: raceClean, racePurse: t.purse * mult() });
  if (sp.bonus > 0) S.money += sp.bonus;
  if (sp.completed) {
    toast(`Sponsor contract with ${sp.name} complete! Total earned: ${usd(sp.totalEarned)}.`);
    S.journal.unshift({ s: t.n, n: sp.name, l: 'Contract', x: `Completed 10-race deal with ${sp.name}, earning ${usd(sp.totalEarned)}.` });
    S.journal.length = Math.min(S.journal.length, 80);
  }
  const ssn = seasonOf(t.id), sr = recordSeasonRace(ssn, t, order, team(), fastest);
  let seasonNote = null;
  if (sr.done) {
    const bonusCash = sr.bonusCash * mult();
    S.money += bonusCash; S.tf[t.id] = (S.tf[t.id] || 0) + sr.bonusFame;
    const tr = S.trophies[t.id] || (S.trophies[t.id] = { titles: 0, seasons: 0, bestPos: 99 });
    tr.seasons++; tr.bestPos = Math.min(tr.bestPos, sr.champPos);
    if (sr.isTitle) tr.titles++;
    const titleMsg = sr.isTitle ? `Championship won in ${t.n}!` : `Finished P${sr.champPos} in ${t.n} Season ${ssn.num}.`;
    toast(`${titleMsg} +${usd(bonusCash)} · +${fmt(sr.bonusFame)} fame`);
    S.journal.unshift({ s: t.n, n: `Season ${ssn.num}`, l: sr.isTitle ? '🏆 Champion' : `P${sr.champPos}`, x: `${titleMsg} Bonus: ${usd(bonusCash)} and ${fmt(sr.bonusFame)} fame.` });
    S.journal.length = Math.min(S.journal.length, 80);
    seasonNote = { num: ssn.num, champPos: sr.champPos, isTitle: sr.isTitle, bonusCash, bonusFame: sr.bonusFame };
    S.seasons[t.id] = createSeason(t, S.team.num, ssn.num + 1, Math.random);
  }
  let bopNote = '';
  if (t.feat.bop) {
    const b = S.ballast[t.id] || 0;
    if (pos === 1 && b < 3) { S.ballast[t.id] = b + 1; bopNote = `Success ballast added: now ${b + 1}.`; }
    else if (pos > 3 && b > 0) { S.ballast[t.id] = b - 1; bopNote = `Success ballast reduced: now ${b - 1}.`; }
  }
  const i = t.tracks.indexOf(trackId()); S.trackSel[t.id] = t.tracks[(i + 1) % t.tracks.length];
  phase = 'done'; doneT = 6;
  renderResults(order, out ? 0 : pos, cash, fm, bopNote, sp.bonus, seasonNote, story); showOv('res');
  checkUnlocks(); renderCareer(); renderSeason(); renderSponsor(); renderJournal(); save();
  if (pendingAwaySec >= 30) { const sec = pendingAwaySec; pendingAwaySec = 0; away(sec); }
}
function checkUnlocks() {
  for (const t of TIERS) if (!S.unlocked.includes(t.id) && isUnlocked(t.id)) { S.unlocked.push(t.id); toast(`${t.n} unlocked! Find it in the career tree.`); }
}
// Offline: keep racing the current series and circuit at half rate.
function away(sec) {
  if (debugSession || !(sec >= 30)) return;
  sec = Math.min(sec, 8 * 3600);
  const t = tier(), tr = track(), laps = raceLaps(t, tr), eff = comp(stats()) * (1 - .012 * ballastN()) + .01;
  const pos = 1 + seasonOf(t.id).rivals.filter(r => comp(r.st) > eff).length; // typical finish against this season's field
  const races = sec / (laps * lapTime(t, tr) * 1.12 / Math.max(.6, eff) + 20), whole = Math.floor(races), pts = PTS[pos - 1] || 0;
  let cash = races * (laps * lapPrize(laps) + racePrize(pos, false)) * .5, fm = Math.round(races * pts * 3 ** t.depth * .5);
  if (whole > 0) {
    const off = advanceOffline(S, t, team(), whole, pos, laps * lapPrize(laps) * .5, t.purse * mult() * .5, Math.random);
    cash += off.bonusCash; fm += off.bonusFame;
  }
  S.money += cash; S.tf[t.id] = (S.tf[t.id] || 0) + fm; S.races += whole;
  checkUnlocks(); renderCareer(); renderSeason(); renderSponsor(); save();
  toast(`While you were away (${dur(sec)}): about ${whole} races at ${tr.n}, typically finishing P${pos}. +${usd(cash)} and +${fmt(fm)} fame.`);
}

/* ---------- overlays ---------- */
function rivalLine() {
  const rv = raceRival; if (!rv || !seasonOf(S.tier).round) return '';
  return `<p class="hint">Championship: you're P${rv.myPos}, ${ptsLabel(rv.gap)} ${rv.ahead ? 'behind' : 'ahead of'} <b>#${rv.rival.num} ${esc(rv.rival.name)}</b>, your rival this race.</p>`;
}
// How a circuit splits between corner speed (Corner/grip upgrades) and straight speed (top-speed upgrades)
function character(tr) {
  const c = geo(tr).cornerShare, pc = Math.round(c * 100);
  const what = c > .56 ? 'a cornering track: grip upgrades pay off most' : c < .44 ? 'a power track: straight-line speed pays off most' : 'a balanced track';
  return `Circuit character: ${pc}% corners, ${100 - pc}% straights. ${what[0].toUpperCase() + what.slice(1)}.`;
}
function renderGrid() {
  const t = tier(), tr = track(), laps = raceLaps(t, tr), st = stats(), wl = t.wear * tr.wear / laps * st.wear;
  const cliff = m => Math.max(1, Math.round(.65 / (wl * m)));
  const tires = t.pits ? `Tires reach the drop-off around lap ${cliff(1)} on Normal, ${cliff(.58)} on Conserve, ${cliff(1.7)} on Push.` : 'No pit stops in karting. Tires last the distance.';
  const rules = Object.keys(t.feat).map(k => RULES[k]).filter(Boolean);
  if (t.feat.fuel) rules.push(`Your tank lasts about ${(laps * .42 * st.fuel).toFixed(1)} laps here.`);
  if (t.feat.bop) rules.push(`Your success ballast: ${ballastN()} (${(ballastN() * 1.2).toFixed(1)}% slower).`);
  const ssn = seasonOf(t.id);
  $('ov-grid').innerHTML = `<div class="ovc"><small>${esc(t.n)} · Season ${ssn.num} · Round ${ssn.round + 1}/${ssn.total}</small><h3>${esc(tr.n)}</h3>
  <p>${esc(tr.loc)} · ${laps} laps · ~${secs(lapTime(t, tr))}/lap · ${t.pits ? 'pit stops allowed' : 'no pit stops'}</p>
  <label class="sel">Circuit <select id="trk">${t.tracks.map(id => `<option value="${id}"${id === tr.id ? ' selected' : ''}>${esc(TRACKS[id].n)}</option>`).join('')}</select></label>
  <p class="hint">Purse: ${usd(racePrize(1, false))} to win, ${usd(racePrize(3, false))} for P3, ${usd(racePrize(6, false))} for P6, ${usd(racePrize(10, false))} for P10, plus ${usd(lapPrize(laps))} a lap.</p>
  <p class="hint">${character(tr)}</p>${rivalLine()}
  <p class="hint">${tires}</p>${rules.length ? `<ul class="rules">${rules.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
  <button class="btn go" id="go">Start race</button><small class="kh">or press Space</small></div>`;
}
// Race story: what happened to you, in a few lines.
function storyLines(s) {
  const out = [];
  if (s.out) {
    const reason = s.why === 'Crash' ? 'crash damage' : s.why === 'Beached' ? 'beached in gravel' : s.why === 'Detached wheel' ? 'lost a wheel' : 'mechanical failure';
    out.push(`Started P${s.grid}, retired (${reason})`);
  }
  else { const g = s.grid - s.pos; out.push(`Started P${s.grid}, finished P${s.pos}` + (g > 0 ? ` <b class="up">(+${g})</b>` : g < 0 ? ` (${g})` : '')); }
  if (s.led) out.push(`Led ${s.led} lap${s.led > 1 ? 's' : ''}`);
  if (s.fastest) out.push(s.fastest.mine ? `<b class="up">Fastest lap</b> ${secs(s.fastest.t)}: +${usd(s.fastest.cash)} and a bonus point` : `Fastest lap: ${esc(s.fastest.name)}, ${secs(s.fastest.t)}`);
  if (!s.out && s.clean) out.push('Clean race: no contact, spins or barrier hits');
  if (s.rival) out.push(s.rival.beat ? `<b class="up">Beat your rival</b> ${esc(s.rival.name)}` + (s.rival.out ? ' (retired)' : ` (P${s.rival.pos})`) : `Rival ${esc(s.rival.name)} finished ahead` + (s.rival.out ? '' : ` (P${s.rival.pos})`));
  return out;
}
function renderResults(order, pos, cash, fm, note, sponBonus = 0, seasonNote = null, story = null) {
  const w = order[0];
  const rows = order.map((c, i) => {
    const gap = c.out ? `DNF · ${c.why}` : i === 0 ? secs(c.finT) : c.laps < w.laps ? `+${w.laps - c.laps} lap${w.laps - c.laps > 1 ? 's' : ''}` : '+' + (c.finT - w.finT).toFixed(1) + 's';
    return `<tr class="${c.me ? 'me' : ''}"><td class="num">P${i + 1}</td><td><span class="sw" style="background:${c.c1};border-color:${c.c2}"></span></td><td><b>#${c.num}</b> ${esc(c.name)}<small>${esc(c.team)}</small></td><td class="num">${c.stops}</td><td class="num r">${gap}</td></tr>`;
  }).join('');
  const sponsor = sponBonus + report.sponsor, fastest = story?.fastest?.cash || 0;
  const total = cash + report.sectors + sponsor;
  const breakdown = [`${usd(cash - fastest)} finish`, `${usd(report.sectors)} sectors`];
  if (fastest) breakdown.push(`${usd(fastest)} fastest lap`);
  if (sponsor) breakdown.push(`${usd(sponsor)} sponsor`);
  const ssLine = seasonNote ? `<p class="hint"><b>${seasonNote.isTitle ? '🏆 Champion!' : `Season ${seasonNote.num} finished P${seasonNote.champPos}`}</b> · <b class="up">+${usd(seasonNote.bonusCash)}</b> · <b class="up">+${fmt(seasonNote.bonusFame)}</b> fame</p>` : '';
  const repSum = replayCtl.getSummary(); const repBtn = repSum.frames ? `<button class="btn" id="watch-replay">Watch Replay${repSum.incidents.length ? ` (${repSum.incidents.length} inc)` : ''}</button>` : '';
  $('ov-res').innerHTML = `<div class="ovc wide"><small>${esc(TRACKS[R.track].n)} · Final classification</small><h3>${pos ? 'You finished P' + pos : 'You retired'}</h3>
  <p class="num"><b class="up">+${usd(total)}</b> race earnings · <b class="up">+${fmt(fm)}</b> fame${note ? ' · ' + esc(note) : ''}<small>${breakdown.join(' · ')}</small></p>${ssLine}
  ${story ? `<ul class="story-list">${storyLines(story).map(l => `<li>${l}</li>`).join('')}</ul>` : ''}
  <table class="res"><thead><tr><th>Pos</th><th></th><th>Driver</th><th>Stops</th><th class="r">Time</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="row"><button class="btn go" id="next">Next race</button>${repBtn}<span class="kh" id="cd"></span></div></div>`;
}

/* ---------- garage: per-series skill tree ---------- */
function renderGarage() {
  const t = tier(), lv = lvOf(t.id), nodes = treeFor(t.id);
  const pr = treeProgress(t.id, lv);
  $('garage-title').textContent = `Garage · ${t.n}`;
  $('gprog').innerHTML = `<span class="bar"><i style="width:${pr.have / pr.total * 100}%"></i></span><span class="num">${pr.have}/${pr.total} levels${pr.done ? ' · complete' : ''}</span>`;
  $('garage').innerHTML = ['car', 'driver', 'ops'].map(b => `<div class="br"><h3>${BRANCH_NAMES[b]}</h3>${nodes.filter(n => n.b === b).map(n => {
    const l = lv[n.key] || 0, mx = l >= n.max;
    return `<div class="node${l ? ' has' : ''}" data-key="${n.key}"><div class="nh"><b>${esc(n.n)}</b><span class="pips" aria-label="Level ${l} of ${n.max}">${'<i class="on"></i>'.repeat(l)}${'<i></i>'.repeat(n.max - l)}</span></div>
      <small class="nd">${esc(n.d)}</small>${l ? `<q class="story">${story(flavor(t.id, n.type, l))}</q>` : ''}<small class="fx">${fxText(n, l, mx)}</small>
      <button class="btn buy num" data-buy="${n.key}"></button></div>`;
  }).join('')}</div>`).join('');
  updateGarage();
}
function fxText(n, l, mx) {
  const a = n.txt(l), b = n.txt(l + 1);
  return esc(a) + (mx ? '' : ' → ' + esc(b.slice(b.lastIndexOf(' ') + 1)));
}
function updateGarage() {
  const t = tier(), lv = lvOf(t.id), nodes = treeFor(t.id);
  for (const n of nodes) {
    const btn = document.querySelector(`[data-buy="${n.key}"]`); if (!btn) continue;
    const l = lv[n.key] || 0, mx = l >= n.max, c = nodeCost(t, n, l);
    btn.textContent = mx ? 'Maxed' : usd(c);
    btn.disabled = mx || S.money < c;
  }
}
$('garage').addEventListener('click', e => {
  const b = e.target.closest('[data-buy]'); if (!b) return;
  const t = tier(), lv = lvOf(t.id), n = treeFor(t.id).find(x => x.key === b.dataset.buy), l = lv[n.key] || 0, c = nodeCost(t, n, l);
  if (l >= n.max || S.money < c) return;
  S.money -= c; lv[n.key] = l + 1;
  S.journal.unshift({ s: t.n, n: n.n, l: l + 1, x: flavor(t.id, n.type, l + 1) }); S.journal.length = Math.min(S.journal.length, 80);
  renderJournal();
  if (treeProgress(t.id, lv).done) toast(`${t.n} garage complete! ` + (TIERS.some(x => x.parent === t.id) ? 'Earn the fame and the next series opens up.' : 'This is the top of the ladder.'));
  checkUnlocks(); renderCareer();
  if (R) {
    const prevBias = R.cars[0].drv?.lineBias ?? 0;
    R.cars[0].st = stats();
    R.cars[0].drv = { ...driverTraits(t, R.cars[0].st, 'Balanced', Math.random), lineBias: prevBias };
    if (phase === 'grid') renderGrid();
  }
  renderGarage(); hud(); save();
});

/* ---------- static UI ---------- */
function setSimSpeed(v) { speed = S.simSpeed = SPEEDS.includes(v) ? v : 1; slowHold = 0; slowReason = ''; save(); hud(); }
function requestAttack() {
  if (phase !== 'racing' || !callAttack(R)) return;
  toast('Send it! Looking for an opening.');
  hud();
}
$('send-it').addEventListener('click', requestAttack);
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { S.mode = b.dataset.mode; hud(); }));
document.querySelectorAll('[data-speed]').forEach(b => b.addEventListener('click', () => setSimSpeed(+b.dataset.speed)));
$('autoslow').addEventListener('change', e => { S.autoSlow = e.target.checked; if (!S.autoSlow) { slowHold = 0; slowReason = ''; } save(); hud(); });
document.querySelectorAll('[data-tires]').forEach(b => b.addEventListener('click', () => { policyOf(S.tier).tires = +b.dataset.tires; hud(); save(); }));
const toggleBox = () => { const me = R.cars[0]; if (!tier().pits || phase !== 'racing' || me.pitState !== 'none' || me.done || me.out) return; me.pitReq = !me.pitReq; hud(); };
$('box').addEventListener('click', toggleBox);
$('auto').addEventListener('change', e => { policyOf(S.tier).autoPit = e.target.checked; updateStratSummary(); save(); });
$('thr').addEventListener('input', e => { const v = +e.target.value; policyOf(S.tier).pitWear = v; $('thrv').textContent = v + '%'; updateStratSummary(); save(); });
$('scpit').addEventListener('change', e => { policyOf(S.tier).scPit = e.target.checked; updateStratSummary(); save(); });
$('scthr').addEventListener('input', e => { const v = +e.target.value; policyOf(S.tier).scWear = v; $('scthrv').textContent = v + '%'; updateStratSummary(); save(); });
$('pushlast').addEventListener('change', e => { policyOf(S.tier).pushLast = +e.target.value; hud(); save(); });
$('conswear').addEventListener('change', e => { policyOf(S.tier).conserveWear = +e.target.value; hud(); save(); });
$('astart').addEventListener('change', e => { S.autoStart = e.target.checked; doneT = 6; updateStratSummary(); save(); });
$('fig').addEventListener('click', e => {
  if (e.target.id === 'go') startRace();
  if (e.target.id === 'next') setupRace();
  if (e.target.id === 'watch-replay') replayCtl.enter();
  if (e.target.id === 'rep-play') replayCtl.togglePlay();
  if (e.target.id === 'rep-spd') replayCtl.cycleSpeed();
  if (e.target.id === 'rep-prev') replayCtl.prevIncident();
  if (e.target.id === 'rep-pass') replayCtl.nextPass();
  if (e.target.id === 'rep-next') replayCtl.nextIncident();
  if (e.target.id === 'rep-exit') replayCtl.exit();
  if (e.target.classList?.contains('rep-pin')) replayCtl.jumpToIncident(+e.target.dataset.inc);
  const cm = e.target.closest('[data-cam]');
  if (cm) {
    const a = cm.dataset.cam;
    if (a === 'in') view.zoomBy(1.3);
    else if (a === 'out') view.zoomBy(1 / 1.3);
    else if (a === 'iso' || a === 'top' || a === 'ground' || a === 'trackside') setCamMode(a);
    else if (a === 'tv') setTv(!tv);
    else if (a === 'follow') { setTv(false); view.setFollow(!view.getCam().follow); }
    else if (a === 'reset-angle') view.resetAngle();
    else if (a === 'reset') { setTv(false); view.resetCam(); }
    hud();
  }
});
$('cam-tilt')?.addEventListener('input', e => {
  const deg = +e.target.value;
  view.setPitchDeg(deg);
  const vl = $('cam-tilt-val');
  if (vl) vl.textContent = `${Math.round(deg)}°`;
});
$('board').addEventListener('click', e => {
  const li = e.target.closest('li[data-car]'); if (!li) return;
  setTv(false); view.setTarget(+li.dataset.car); view.setFollow(true); hud();
});
$('fig').addEventListener('change', e => { if (e.target.id === 'trk') { S.trackSel[tier().id] = e.target.value; setupRace(); } });
document.addEventListener('keydown', e => {
  if (e.target.closest('input,select,textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === '1') S.mode = 'conserve'; else if (k === '2') S.mode = 'normal'; else if (k === '3') S.mode = 'push';
  else if (k === 's' && !e.repeat) requestAttack();
  else if (k === 'b') toggleBox();
  else if (k === 'f') { setTv(false); view.setFollow(!view.getCam().follow); }
  else if (k === 't') setTv(!tv);
  else if (k === 'v') { const m = view.getCam().mode; setCamMode(m === 'iso' ? 'ground' : m === 'ground' ? 'trackside' : m === 'trackside' ? 'top' : 'iso'); }
  else if (k === 'm') setAudioOn(!audioOn);
  else if (k === 'a') setAcousticRays(!S.acousticRays);
  else if (k === '[' || k === ']') { const i = SPEEDS.indexOf(speed); setSimSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + (k === ']' ? 1 : -1)))]); }
  else if (k === ' ' && phase === 'replay') { e.preventDefault(); replayCtl.togglePlay(); }
  else if (k === ' ' && (phase === 'grid' || phase === 'done')) { e.preventDefault(); phase === 'grid' ? startRace() : setupRace(); }
  else return;
  hud();
});

// team
function syncTeamForm() { $('tname').value = S.team.name; $('dname').value = S.team.driver; $('tnum').value = S.team.num; $('tc1').value = hex(S.team.c1, '#e3261b'); $('tc2').value = hex(S.team.c2, '#f3f3f1'); }
let careerTimer = null;
$('teamform').addEventListener('input', () => {
  S.team.name = $('tname').value.trim().slice(0, 24) || 'Redline Racing';
  S.team.driver = $('dname').value.trim().slice(0, 20) || 'You';
  const n = Math.round(+$('tnum').value); if (n >= 0 && n <= 99) S.team.num = n;
  S.team.c1 = hex($('tc1').value, S.team.c1); S.team.c2 = hex($('tc2').value, S.team.c2);
  if (R && phase === 'grid') { syncPlayer(); hud(); }
  drawPreview(); clearTimeout(careerTimer); careerTimer = setTimeout(() => { renderCareer(); renderSeason(); renderJournal(); renderGarage(); }, 250); save();
});
$('teamform').addEventListener('submit', e => e.preventDefault());
function sizeCanvas(cv) {
  const d = Math.min(2, window.devicePixelRatio || 1), w = cv.clientWidth || cv.width, h = cv.clientHeight || cv.height;
  cv.width = Math.round(w * d); cv.height = Math.round(h * d);
  const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); return { g, w, h };
}
function drawPreview() {
  const { g, w, h } = sizeCanvas($('prev')), p = team();
  g.fillStyle = '#2c3037'; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(255,255,255,.5)'; g.setLineDash([16, 14]); g.lineWidth = 2; g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke(); g.setLineDash([]);
  g.save(); g.translate(w / 2, h / 2); drawCar(g, tier().car, Math.min(w * .78, h * 1.7), p.c1, p.c2, p.num); g.restore();
  $('prevcap').textContent = `${S.team.name} · #${S.team.num} ${S.team.driver} · ${tier().n} car`;
}

function renderSeason() {
  const ssn = seasonOf(S.tier), table = seasonStandings(ssn, team());
  $('s-meta').textContent = `${tier().n} · Season ${ssn.num} · Round ${ssn.round}/${ssn.total}`;
  $('season').innerHTML = table.map((r, i) => `<li class="${r.me ? 'me' : ''}"><span class="num">P${i + 1}</span><span class="sw" style="background:${r.c1};border-color:${r.c2}"></span><span class="nm"><b>#${r.num}</b> ${esc(r.name)}</span><span class="st num">${r.wins ? r.wins + 'W' : r.pods ? r.pods + 'P' : ''}</span><span class="pts num">${r.pts} pts</span></li>`).join('');
}
function renderSponsor() {
  const sp = S.sponsor, el = $('sponsor');
  if (sp.active) {
    const a = sp.active;
    el.innerHTML = `<div class="spon-act"><b>${esc(a.name)}</b><small>${esc(a.desc)}</small><small class="num">${a.left} of ${a.total} races left · Earned ${usd(a.earned)}</small></div>`;
  } else {
    el.innerHTML = `<div class="spon-offers">${sp.offers.map(o => `<div class="spon-card"><div><b>${esc(o.name)}</b><small>${esc(o.desc)} · ${o.total} races</small></div><button class="btn" data-sign="${o.type}">Sign</button></div>`).join('')}</div>`;
  }
}
$('sponsor').addEventListener('click', e => {
  const b = e.target.closest('[data-sign]'); if (!b) return;
  if (signOffer(S.sponsor, b.dataset.sign)) { renderSponsor(); save(); toast(`Signed sponsor deal with ${S.sponsor.active.name}.`); }
});
function renderJournal() {
  $('journal').innerHTML = S.journal.length ? S.journal.map(j => `<li><small>${esc(j.s)} · ${esc(j.n)} ${j.l}</small>${story(j.x)}</li>`).join('') : '<li class="empty">Your team\'s story starts with its first upgrade.</li>';
}

// career tree
function renderCareer() {
  $('tree').innerHTML = BRANCHES.map(b => {
    const from = b.from ? `<small class="from">from ${esc(TIER[b.from].n)}</small>` : '';
    if (b.soon) return `<div class="branch"><h3>${b.n}${from}</h3><div class="tiles"><div class="tile soon"><b>Rally stages</b><small>Coming in a later update</small></div></div></div>`;
    return `<div class="branch"><h3>${b.n}${from}</h3><div class="tiles">${b.ids.map(id => {
      const t = TIER[id], open = isUnlocked(id), cur = id === S.tier, pf = t.parent ? (S.tf[t.parent] || 0) : 0;
      const gp = t.parent ? treeProgress(t.parent, S.lv[t.parent] || {}) : null;
      const status = cur ? 'Racing here now' : open ? `${fmt(S.tf[id] || 0)} fame earned` : `To step up from ${TIER[t.parent].n}:`;
      const need = open ? '' : `<small class="req">Fame ${fmt(Math.min(pf, t.unlock))}/${fmt(t.unlock)}</small><span class="bar"><i style="width:${Math.min(100, pf / t.unlock * 100)}%"></i></span>
        <small class="req">Garage ${gp.have}/${gp.total} levels</small><span class="bar"><i style="width:${gp.have / gp.total * 100}%"></i></span>`;
      const trp = S.trophies[id]?.titles ? ` <span class="trophy">🏆 ${S.trophies[id].titles}</span>` : '';
      return `<button class="tile${cur ? ' cur' : ''}" data-tier="${id}"${open ? '' : ' disabled'}><canvas class="ico" data-car="${t.car}"></canvas><b>${t.n}${trp}</b><small>${status}</small>${need}</button>`;
    }).join('')}</div></div>`;
  }).join('');
  const p = team();
  document.querySelectorAll('canvas.ico').forEach(cv => { const { g, w, h } = sizeCanvas(cv); g.translate(w / 2, h / 2); drawCar(g, cv.dataset.car, w * .8, p.c1, p.c2); });
}
$('tree').addEventListener('click', e => {
  const b = e.target.closest('.tile[data-tier]'); if (!b || b.disabled || b.dataset.tier === S.tier) return;
  S.tier = b.dataset.tier; syncControls(); setupRace(); renderCareer(); renderGarage(); renderSeason(); drawPreview(); save();
});

let armed = null;
$('reset').addEventListener('click', () => {
  const b = $('reset');
  if (!armed) { b.textContent = 'Click again to wipe your save'; armed = setTimeout(() => { armed = null; b.textContent = 'Reset progress'; }, 3000); return; }
  clearTimeout(armed); armed = null; b.textContent = 'Reset progress';
  S = fresh(); loadFailed = false; saveWarned = false; speed = S.simSpeed; slowHold = 0; slowReason = ''; save(); syncControls(); syncTeamForm(); setupRace(); renderCareer(); renderGarage(); renderSeason(); renderSponsor(); renderJournal(); drawPreview();
});
function updateStratSummary() {
  const t = tier(), pol = policyOf(S.tier), parts = [];
  if (t.pits && pol.autoPit) parts.push(`Auto-pit ${pol.pitWear}%`);
  if (t.pits && pol.scPit) parts.push(`SC ${pol.scWear}%`);
  if (t.feat.twotire && R?.cars[0]?.st?.twoTire) parts.push(`${pol.tires} tires`);
  if (pol.pushLast) parts.push(`Push last ${pol.pushLast}L`);
  if (pol.conserveWear) parts.push(`Conserve ${pol.conserveWear}%`);
  if (S.autoStart) parts.push('Auto-start');
  $('stratsum').textContent = parts.length ? parts.join(' · ') : 'Manual';
}
function syncControls() {
  const p = policyOf(S.tier);
  $('auto').checked = p.autoPit; $('thr').value = p.pitWear; $('thrv').textContent = p.pitWear + '%';
  $('scpit').checked = p.scPit; $('scthr').value = p.scWear; $('scthrv').textContent = p.scWear + '%';
  $('pushlast').value = String(p.pushLast); $('conswear').value = String(p.conserveWear);
  $('astart').checked = S.autoStart;
  $('autoslow').checked = S.autoSlow;
  if ($('audio-vol')) $('audio-vol').value = String(Math.round((S.audioVol ?? 0.7) * 100));
  $('audio-btn')?.setAttribute('aria-pressed', audioOn);
  $('rays-btn')?.setAttribute('aria-pressed', !!S.acousticRays);
  view.setAcousticOverlay(!!S.acousticRays);
  audio.setDebugRays?.(!!S.acousticRays);
  document.querySelectorAll('[data-speed]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.speed === speed));
  updateStratSummary();
}

// developer panel: open the page with #dev
if (DEV) {
  $('dev').hidden = false;
  $('dev').addEventListener('click', e => {
    const a = e.target.dataset.dev; if (!a) return;
    if (a === 'cash') S.money += tier().budget / 10;
    if (a === 'fame') { S.tf[S.tier] = (S.tf[S.tier] || 0) + 100 * 3 ** tier().depth; checkUnlocks(); renderCareer(); }
    if (a.startsWith('x')) speed = +a.slice(1);
    hud();
  });
}

/* ---------- HUD ---------- */
function sysStat(t, me) {
  if (t.feat.om) return ['Battery', Math.round(me.energy / me.st.ers * 100) + '%' + (me.boost === 'OT' ? ' · OT' : me.omOn ? ' · OT ready' : '')];
  if (t.feat.drs) return ['DRS', me.boost === 'DRS' ? 'Open' : me.drsOn ? 'Enabled' : 'Off'];
  if (t.feat.p2p) return ['Push-to-pass', R.oval ? 'Not on ovals' : me.p2p.toFixed(1) + 's left'];
  if (t.feat.fuel) return ['Fuel', Math.max(0, me.fuel).toFixed(1) + ' laps'];
  if (t.feat.bop) return ['Success ballast', ballastN() ? `${ballastN()} (−${(ballastN() * 1.2).toFixed(1)}%)` : 'None'];
  if (t.feat.draft) return ['Draft', me.boost === 'DRAFT' ? 'In the draft' : 'Clean air'];
  return ['Top speed', Math.round(t.vmax * Math.pow(comp(me.st), .35)) + ' km/h'];
}
// Next goals: the upgrade to save for, the road to the next series, and the championship fight.
let lastGoalsHtml = '';
function renderGoals() {
  const t = tier(), lv = lvOf(t.id), pr = treeProgress(t.id, lv);
  const next = treeFor(t.id).filter(n => (lv[n.key] || 0) < n.max).map(n => ({ n, c: nodeCost(t, n, lv[n.key] || 0) })).sort((a, b) => a.c - b.c)[0];
  const up = !next ? ['done', '<b>Garage complete</b> · every upgrade bought']
    : S.money >= next.c ? ['ready', `<b>Upgrade ready:</b> ${esc(next.n.n)} for ${usd(next.c)}`]
    : ['', `<b>Next upgrade:</b> ${esc(next.n.n)} · ${usd(next.c - S.money)} to go`];
  const kids = TIERS.filter(x => x.parent === t.id), locked = kids.filter(x => !isUnlocked(x.id));
  const prom = !kids.length ? ['done', '<b>Top of this ladder</b>']
    : !locked.length ? ['ready', `<b>Promotion earned:</b> ${kids.map(k => esc(k.n)).join(' or ')} in the career tree`]
    : ['', `<b>Step up to ${locked.map(k => esc(k.n)).join(' / ')}:</b> fame ${fmt(Math.min(S.tf[t.id] || 0, locked[0].unlock))}/${fmt(locked[0].unlock)} · garage ${pr.have}/${pr.total}`];
  const ssn = seasonOf(t.id), rv = seasonRival(ssn, team());
  const champ = ['', `<b>Season ${ssn.num}:</b> ` + (!ssn.round ? `${ssn.total} rounds to go` : `P${rv.myPos} after ${ssn.round}/${ssn.total} · ${ptsLabel(rv.gap)} ${rv.ahead ? 'behind' : 'ahead of'} ${esc(rv.rival.name)}`)];
  const html = [[up, 'garage-title'], [prom, 'tree'], [champ, 'season']].map(([[cls, txt], go]) => `<button class="goal ${cls}" data-go="${go}">${txt}</button>`).join('');
  if (html !== lastGoalsHtml) { lastGoalsHtml = html; $('goals').innerHTML = html; }
}
$('goals').addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) $(b.dataset.go).scrollIntoView({ behavior: 'smooth', block: 'start' }); });
let lastBoardHtml = '', lastFeedHtml = '';
const _txtCache = new WeakMap();
const setText = (el, val) => {
  if (!el) return;
  const s = String(val);
  if (_txtCache.get(el) !== s) { _txtCache.set(el, s); el.textContent = s; }
};
const _modeBtns = Array.from(document.querySelectorAll('[data-mode]'));
const _speedBtns = Array.from(document.querySelectorAll('[data-speed]'));
const _tireBtns = Array.from(document.querySelectorAll('[data-tires]'));
const _camFollowBtn = document.querySelector('[data-cam="follow"]');
const _camTvBtn = document.querySelector('[data-cam="tv"]');
const _camIsoBtn = document.querySelector('[data-cam="iso"]');
const _camGroundBtn = document.querySelector('[data-cam="ground"]');
const _camPostBtn = document.querySelector('[data-cam="trackside"]');
const _camTopBtn = document.querySelector('[data-cam="top"]');
function liveTiming(me, pos, racing) {
  $('timing').hidden = !racing;
  if (!racing) return;
  const gain = me.gridPos - pos, sponsor = S.sponsor.active;
  setText($('live-pos'), me.out ? 'DNF' : `P${pos}`);
  setText($('live-gain'), me.out || !gain ? '' : (gain > 0 ? '▲' : '▼') + Math.abs(gain));
  $('live-gain').style.color = gain > 0 ? 'var(--green)' : 'var(--red)';
  setText($('live-lap'), `Lap ${Math.min(R.laps, me.laps + 1)}/${R.laps}`);
  setText($('live-mode'), me.out ? '' : me.done ? 'Finish' : me.pitState !== 'none' ? 'Pit' : me.mode);
  let detail = report.split || 'Opening lap';
  if (!me.out && !me.done) {
    if (me.pitState === 'box') detail = me.pitT > 0 ? `Service · ${me.pitT.toFixed(1)}s left` : 'Waiting for a safe release';
    else if (me.pitState === 'exit') detail = 'Service complete · Pit exit';
    else if (me.pitState !== 'none') detail = `${me.twoStop ? 2 : 4} tires · ${me.pitDur.toFixed(1)}s service`;
    else if (me.pitReq) detail = 'Box this lap';
  }
  setText($('live-split'), detail);
  let target = '';
  if (sponsor?.type === 'lap') target = report.sponsor ? ` incl. ${usd(report.sponsor)} sponsor` : ' · Lap sponsor';
  if (sponsor?.type === 'clean') target = raceClean && !me.out ? ' · Clean so far' : ' · Clean bonus lost';
  if (sponsor?.type === 'podium') target = !me.out && pos <= 3 ? ' · In podium places' : ' · Target P3';
  setText($('live-income'), `+${usd(report.sectors + report.sponsor)}${target || ' on track'}`);
}

function hud() {
  if (!R) return;
  const shown = phase === 'replay' ? replayCtl.getViewRace() || R : R;
  const t = tier(), me = shown.cars[0], order = standings(shown), lead = order[0], racing = phase === 'racing';
  setText($('money'), usd(S.money)); setText($('fame'), fmt(fame())); setText($('fan'), '×' + fanMult().toFixed(2));
  setText($('sname'), `${t.n} · ${TRACKS[R.track].n}`);
  const life = 1 - me.wear;
  const lifePct = Math.round(life * 100);
  const tbar = $('tbar');
  const tbarW = (life * 100).toFixed(1) + '%';
  const tbarBg = life > .5 ? 'var(--green)' : life > .35 ? 'var(--yel)' : 'var(--red)';
  if (tbar.style.width !== tbarW) tbar.style.width = tbarW;
  if (tbar.style.background !== tbarBg) tbar.style.background = tbarBg;
  setText($('tpct'), lifePct + '%');
  const tt = me.tireTemp ?? 0.5;
  const ttemp = $('ttemp');
  if (ttemp) {
    const lbl = tt >= 0.80 ? 'HOT' : tt > 0.72 ? 'WARM' : tt < 0.45 ? 'COOL' : 'OK';
    const cls = tt >= 0.80 ? 'ttemp hot' : tt > 0.72 ? 'ttemp warm' : 'ttemp';
    setText(ttemp, lbl);
    if (ttemp.className !== cls) ttemp.className = cls;
    const corners = ['Front left', 'Front right', 'Rear left', 'Rear right'];
    ttemp.title = me.tireState?.map((t, i) => corners[i] + ' · ' + Math.round(100 * (1 - t.wear)) +
      '% life · ' + (t.temp >= 0.80 ? 'Hot' : t.temp > 0.72 ? 'Warm' : t.temp < 0.45 ? 'Cool' : 'OK') +
      (t.flatSpot > 0.1 ? ' · Flat spot' : '')).join('\n') || 'Tire temperature';
  }
  for (const b of _modeBtns) { const v = String(b.dataset.mode === S.mode); if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v); }
  for (const b of _speedBtns) { const v = String(+b.dataset.speed === speed); if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v); }
  const sn = $('slownote'), slowing = racing && !(me.out && playerDnfT <= 0) && S.autoSlow && speed > 1 && slowHold > 0;
  if (sn.hidden !== !slowing) sn.hidden = !slowing;
  if (slowing) setText(sn, `1× · ${slowReason}`);
  const call = $('send-it');
  const armed = racing && me.sendItT > 0;
  call.disabled = !racing || armed || me.sendItCool > 0 || !mayAttack(R, me);
  call.classList.toggle('armed', armed);
  setText(call, armed ? 'Armed ' + Math.ceil(me.sendItT) + 's' : racing && me.sendItCool > 0 ? 'Reset ' + Math.ceil(me.sendItCool) + 's' : 'Send it');
  const box = $('box');
  const inPits = me.pitState !== 'none';
  const boxDis = !t.pits || !racing || inPits || me.done || me.out;
  if (box.disabled !== boxDis) box.disabled = boxDis;
  setText(box, !t.pits ? 'No pit stops here' : me.pitState === 'box' ? (me.pitT > 0 ? `Pit stop ${me.pitT.toFixed(1)}s` : 'Waiting for traffic') : inPits ? 'In the pit lane' : me.pitReq ? 'Boxing this lap · cancel' : 'Box this lap');
  const pitReqStr = String(!!me.pitReq);
  if (box.getAttribute('aria-pressed') !== pitReqStr) box.setAttribute('aria-pressed', pitReqStr);
  if ($('autorow').hidden !== !t.pits) $('autorow').hidden = !t.pits;
  const hideTire = !(t.feat.twotire && me.st.twoTire);
  if ($('tirerow').hidden !== hideTire) $('tirerow').hidden = hideTire;
  const polTires = policyOf(S.tier).tires;
  for (const b of _tireBtns) { const v = String(+b.dataset.tires === polTires); if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v); }
  const pn = $('polnote'), ovr = racing && me.mode !== S.mode;
  if (pn.hidden !== !ovr) pn.hidden = !ovr;
  if (ovr) setText(pn, `Policy active: ${me.mode[0].toUpperCase() + me.mode.slice(1)}`);
  updateStratSummary();
  const pos = order.indexOf(me) + 1;
  liveTiming(me, pos, racing);
  setText($('s-pos'), phase === 'grid' || phase === 'lights' ? 'Grid' : `P${pos}/${order.length}`);
  setText($('s-lap'), `${Math.min(R.laps, Math.max(1, Math.floor(me.p) + 1))}/${R.laps}`);
  setText($('s-last'), secs(me.lastLap));
  setText($('s-best'), secs(S.best[S.tier + ':' + R.track]));
  setText($('s-stops'), me.stops);
  setText($('s-dmg'), me.damage > .005 ? Math.round(me.damage * 100) + '%' : 'None');
  const dmgCol = me.damage > .005 ? 'var(--red)' : '';
  if ($('s-dmg').style.color !== dmgCol) $('s-dmg').style.color = dmgCol;
  const [sl, sv] = sysStat(t, me); setText($('s-sysl'), sl); setText($('s-sys'), sv);
  let avgSum = 0; for (let i = 1; i < R.cars.length; i++) avgSum += comp(R.cars[i].st);
  const avg = avgSum / (R.cars.length - 1), pv = (comp(me.st) * me.ballast / avg - 1) * 100;
  setText($('s-pace'), (pv >= 0 ? '+' : '') + pv.toFixed(1) + '%');
  const paceCol = pv >= 0 ? 'var(--green)' : 'var(--red)';
  if ($('s-pace').style.color !== paceCol) $('s-pace').style.color = paceCol;
  updateGarage(); renderGoals();
  const cm = view.getCam();
  const boardHtml = order.map((c, i) => {
    let g;
    if (phase === 'grid' || phase === 'lights') g = 'Grid';
    else if (c.out) g = 'DNF';
    else if (c.done) g = i === 0 ? 'Finished' : c.laps < lead.laps ? `+${lead.laps - c.laps} lap` : '+' + (c.finT - lead.finT).toFixed(1) + 's';
    else if (i === 0) g = 'Leader';
    else { const d = lead.done ? lead.laps - c.p : lead.p - c.p; g = d >= 1 ? `+${Math.floor(d)} lap` : '+' + (d * R.base).toFixed(1) + 's'; }
    const tag = c.out ? '<span class="tag out">OUT</span>' : c.pitState !== 'none' ? '<span class="tag pit">PIT</span>' : c.spinT > 0 ? '<span class="tag inc">SPIN</span>' : c.damage > .005 ? '<span class="tag inc">DMG</span>' : c.boost && c.boost !== 'DRAFT' ? `<span class="tag b-${c.boost}">${c.boost}</span>` : '';
    const lf = Math.round((1 - c.wear) * 100), sel = c.id === cm.targetId && !c.me;
    const riv = raceRival && c.rivalId === raceRival.rival.id ? '<span class="tag riv" title="Your championship rival">RIVAL</span>' : '';
    return `<li data-car="${c.id}" class="${c.me ? 'me' : ''}${sel ? ' sel' : ''}"><span class="num">P${i + 1}</span><span class="sw" style="background:${c.c1};border-color:${c.c2}"></span><span class="nm"><span class="nm-txt"><b>#${c.num}</b> ${esc(c.name)}</span>${riv}${tag}</span><span class="ty num" title="Tire life and pit stops"><i style="--l:${lf}%"></i>${c.stops ? c.stops + '×' : ''}</span><span class="g num">${g}</span></li>`;
  }).join('');
  if (boardHtml !== lastBoardHtml) { lastBoardHtml = boardHtml; $('board').innerHTML = boardHtml; }
  const setPressed = (el, on) => { if (!el) return; const v = String(!!on); if (el.getAttribute('aria-pressed') !== v) el.setAttribute('aria-pressed', v); };
  setPressed(_camFollowBtn, cm.follow && !tv);
  setPressed(_camTvBtn, !!tv);
  setPressed(_camIsoBtn, cm.mode === 'iso');
  setPressed(_camGroundBtn, cm.mode === 'ground');
  setPressed(_camPostBtn, cm.mode === 'trackside');
  setPressed(_camTopBtn, cm.mode === 'top');
  const tiltBox = $('camtilt');
  if (tiltBox) {
    if (tiltBox.hidden !== (cm.mode !== 'iso')) tiltBox.hidden = cm.mode !== 'iso';
    const deg = Math.round(cm.targetPitchDeg ?? 52);
    const sl = $('cam-tilt');
    if (sl && document.activeElement !== sl && sl.value !== String(deg)) sl.value = String(deg);
    setText($('cam-tilt-val'), `${deg}°`);
  }
  const hideSc = !(racing && (R.sc > 0 || R.vsc > 0));
  if ($('scflag').hidden !== hideSc) $('scflag').hidden = hideSc;
  $('scflag').classList.toggle('vsc-end', R.sc <= 0 && R.vsc === 2);
  setText($('scflag'), R.sc > 0 ? R.scName : (R.vsc === 2 ? 'VSC ENDING' : 'VIRTUAL SAFETY CAR'));
  const start = phase === 'replay' ? feed.findIndex(f => f.t <= shown.t) : 0;
  const visible = start < 0 ? [] : feed.slice(start, start + 7);
  const feedHtml = visible.length ? visible.map(f => `<li class="${f.mine ? 'me' : ''}"><span class="num">L${f.lap}</span> ${esc(f.text)}</li>`).join('') : '<li class="empty">Race control is quiet.</li>';
  if (feedHtml !== lastFeedHtml) { lastFeedHtml = feedHtml; $('feed').innerHTML = feedHtml; }
  const cd = $('cd'); if (cd) setText(cd, S.autoStart && phase === 'done' ? `Next race starts in ${Math.ceil(doneT)}s` : 'or press Space');
  if (DEV) setText($('devspeed'), speed + '×');
}

/* ---------- loop ---------- */
let lt = performance.now(), acc = 0, lastThr = -1, lastBrk = -1, lastStr = -1;
let frameMs = 0;
function loop(now) {
  frameMs += ((now - lt) - frameMs) * 0.08;
  const rawDt = Math.min(.1, (now - lt) / 1000); lt = now;
  if (playerDnfT > 0) playerDnfT = Math.max(0, playerDnfT - rawDt);
  let effSpeed = speed;
  if (phase === 'racing') {
    if (R.cars[0].out && playerDnfT <= 0) effSpeed = Math.max(speed, 4);
    else if (S.autoSlow && speed > 1) {
      const pre = isExciting(R);
      if (pre) { slowHold = 2.5; slowReason = pre; }
      else if (slowHold > 0) slowHold = Math.max(0, slowHold - rawDt);
      if (slowHold > 0) effSpeed = 1;
    }
  }
  const dt = rawDt * effSpeed;
  if (phase === 'lights') {
    lightT += rawDt;
    const n = Math.min(5, Math.floor(lightT / .55) + 1);
    document.querySelectorAll('#ov-lights i').forEach((l, i) => l.classList.toggle('on', i < n && lightT < goAt));
    if (lightT >= goAt) { phase = 'racing'; R.state = 'racing'; setTimeout(() => { if (phase !== 'grid') showOv(null); }, 450); }
  }
  if (phase === 'racing') {
    syncPlayer();
    const evs = step(R, dt, Math.random);
    if (S.autoSlow && speed > 1 && !(R.cars[0].out && playerDnfT <= 0)) {
      const post = isExciting(R, evs);
      if (post) { slowHold = 2.5; slowReason = post; }
    }
    for (const e of evs) if (e.type === 'attackCall') {
      toast(e.reason === 'committed' ? 'Going for the pass!' : e.reason === 'expired' ? 'No clear opening. Holding position.' : 'Attack called off.');
    }
    replayCtl.recordStep(R, evs); handle(evs); presentEvents(evs, R);
  }
  if (phase === 'replay') replayCtl.tick(rawDt);
  const drawR = phase === 'replay' && replayCtl.getViewRace() ? replayCtl.getViewRace() : R;
  if (phase === 'done' && S.autoStart) { doneT -= rawDt; if (doneT <= 0) { setupRace(); startRace(); } }
  if (floaters.length) {
    for (const f of floaters) f.t += rawDt;
    floaters = floaters.filter(f => f.t < 1.4);
  }
  if (tv && drawR && (phase === 'racing' || phase === 'replay')) {
    if (tv.id !== null && !view.getCam().follow) setTv(false); // the viewer grabbed the camera
    else if (phase === 'replay' && replayCtl.focusedIncident()) {
      const moment = replayCtl.focusedIncident();
      view.setFocusGroup(moment.pair || []);
      view.cutTo(moment.carId);
      $('tvcap').hidden = true;
    } else {
      const nextId = directShot(tv, drawR, rawDt, view.holdingTrackside(drawR.t));
      view.setFocusGroup(tv.focusIds);
      view.cutTo(nextId);
      const cap = $('tvcap'); cap.hidden = false; if (cap.textContent !== tv.label) cap.textContent = tv.label;
    }
  } else if (tv) $('tvcap').hidden = true;
  const playbackRate = phase === 'replay' ? replayCtl.getSpeed() : effSpeed;
  view.draw(drawR, tier().car, phase === 'replay' ? [] : floaters, rawDt, playbackRate);
  audio.update(drawR, tier(), view.getListener(), phase === 'replay' ? 'racing' : phase, lightT, playbackRate, rawDt);
  if (S.acousticRays) view.setAudioDebug(audio.getDebugState());
  if (drawR) {
    const tgt = drawR.cars[view.getCam().targetId] || drawR.cars[0];
    const thr = Math.round((tgt.in?.thr || 0) * 100);
    const brk = Math.round((tgt.in?.brk || 0) * 100);
    const str = Math.round((50 + (tgt.in?.str || 0) * 44) * 10) / 10;
    if (thr !== lastThr) { lastThr = thr; $('t-thr').style.width = thr + '%'; }
    if (brk !== lastBrk) { lastBrk = brk; $('t-brk').style.width = brk + '%'; }
    if (str !== lastStr) { lastStr = str; $('t-str').style.left = str + '%'; }
  }
  acc += rawDt; if (acc > .2) { acc = 0; hud(); updateTelHud(); }
  S.last = Date.now();
  requestAnimationFrame(loop);
}

/* ---------- boot ---------- */
syncControls(); syncTeamForm();
setupRace(); renderCareer(); renderGarage(); renderSeason(); renderSponsor(); renderJournal(); checkUnlocks();
if (migrated) toast('Welcome back! Your team, bank and fame carried over to the new version. Every series now has its own garage.');
if (loadFailed) toast('Saved progress could not be read. Autosave is paused until you reset progress.');
away((Date.now() - S.last) / 1000); S.last = Date.now();
drawPreview(); hud(); save();
const ro = new ResizeObserver(() => { view.layout(); drawPreview(); }); ro.observe($('fig'));
document.fonts && document.fonts.ready.then(() => { view.layout(); drawPreview(); renderCareer(); });
requestAnimationFrame(loop);
setInterval(save, 5000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { save(); audio.setSuspended(true); }
  else {
    const awaySec = (Date.now() - S.last) / 1000;
    S.last = Date.now(); lt = performance.now(); audio.setSuspended(false);
    if (debugSession) return;
    if (phase === 'racing' || phase === 'lights') pendingAwaySec += awaySec;
    else away(awaySec);
  }
});
$('audio-btn')?.addEventListener('click', () => setAudioOn(!audioOn));
$('audio-vol')?.addEventListener('input', e => { S.audioVol = (+e.target.value) / 100; audio.setVolume(S.audioVol); save(); });
$('rays-btn')?.addEventListener('click', () => setAcousticRays(!S.acousticRays));

window.__redlineDebug = {
  startTestRace(tierId, trackId, opts = {}) {
    if (tierId && TIER[tierId]) S.tier = tierId;
    const t = TIER[tierId] || tier();
    const tr = (trackId && TRACKS[trackId]) || track();
    const tel = opts.telemetry !== undefined ? !!opts.telemetry : true;
    window.REDLINE_TELEMETRY = tel;
    const st = stats(), pol = policyOf(t.id);
    R = newRace(t, tr, { ...team(), st, drv: driverTraits(t, st, 'Balanced', Math.random), mode: S.mode, auto: pol.autoPit, thr: pol.pitWear / 100, tires: pol.tires, policy: pol, ballast: 1 - .012 * ballastN() }, aiField(), Math.random, { telemetry: tel });
    grid(R, Math.random);
    phase = 'racing'; R.state = 'racing'; lightT = 0; playerDnfT = 0; slowHold = 0; slowReason = ''; raceClean = true; report = newRaceReport(); feed = []; floaters = []; replayCtl.reset();
    if (opts.speed) speed = opts.speed;
    renderSeason();
    view.setTrack(tr); view.resetFx(); view.setFollow(true); audio.setTrack(tr, geo(tr)); showOv(null); hud();
    return R;
  },
  getTelemetry() { return R ? R.telemetry : null; },
  getAudio() { return audio.getDebugState(); },
  setAudio(on) { setAudioOn(on); },
  setAcousticRays(on) { setAcousticRays(on); },
  getState() { return { phase, t: R ? R.t : 0, tier: S.tier, track: R ? R.track : null, cars: R ? R.cars.length : 0, speed }; },
  enterReplay() { replayCtl.enter(); },
  getReplay() { return replayCtl.getSummary(); },
};

$('rep-range')?.addEventListener('input', e => replayCtl.scrub(+e.target.value / 1000));

/* ---------- URL autostart & live telemetry HUD ---------- */
let telHudEl = null;
function updateTelHud() {
  if (!telemetryEnabled()) return;
  if (!telHudEl) {
    telHudEl = document.createElement('pre');
    telHudEl.id = 'tel-hud';
    telHudEl.style.cssText = 'position:fixed;top:8px;left:8px;margin:0;pointer-events:none;z-index:20;font:11px monospace;background:rgba(10,12,16,0.82);color:#e6f0ff;padding:6px 8px;border-radius:6px;';
    document.body.appendChild(telHudEl);
  }
  const tel = R && R.telemetry;
  if (!tel) { telHudEl.textContent = 'TEL: waiting...'; return; }
  const t = R.t != null ? R.t.toFixed(1) : '0.0';
  const avgSlip = tel.samples ? (tel.slipSumDeg / tel.samples).toFixed(2) : '0.00';
  const satPct = tel.cornerSamples ? ((tel.satSamples / tel.cornerSamples) * 100).toFixed(1) : '0.0';
  const damageCount = Object.values(tel.damageEvents || {}).reduce((total, n) => total + n, 0);
  const done = tel.logged ? ' [DONE 30s]' : '';
  telHudEl.textContent =
    `frame=${frameMs.toFixed(1)}ms calls=${view.getDrawCalls()}\n` +
    `class=${tel.class || tier().id} t=${t}s${done}\n` +
    `alpha=${(tel.peakAlphaDeg || 0).toFixed(2)}° avgSlip=${avgSlip}° peakSlip=${(tel.peakSlipDeg || 0).toFixed(2)}° sat=${satPct}%\n` +
    `rub=${tel.rubCount || 0} wheelRub=${tel.wheelRubCount || 0} interlock=${tel.interlockCount || 0}\n` +
    `air=${tel.airborneEvents || 0} maxZ=${(tel.maxZ || 0).toFixed(3)} dmg=${damageCount}`;
}

{
  const qp = new URLSearchParams(location.search);
  const tierParam = qp.get('tier');
  const trackParam = qp.get('track');
  const speedRaw = Number(qp.get('speed'));
  const speedParam = Number.isFinite(speedRaw) && speedRaw > 0 ? Math.max(1, Math.min(10, speedRaw)) : undefined;
  if (qp.get('autostart') === '1') {
    debugSession = true;
    const tId = tierParam && TIER[tierParam] ? tierParam : S.tier;
    const trId = trackParam && TRACKS[trackParam] ? trackParam : undefined;
    window.__redlineDebug.startTestRace(tId, trId, { telemetry: telemetryEnabled(), speed: speedParam });
    if (qp.get('sc') === '1' && R) deploySafetyCar(R);
    if (qp.get('tow') === '1' && R && R.cars[1]) {
      const c = R.cars[1];
      const G = R.G;
      const onGrass = qp.get('grass') === '1';
      const wS = G.pit ? ((G.pit.entryStartS - 140) % G.L + G.L) % G.L : ((c.s + 60) % G.L);
      const wD = (G.pitSide || 1) * (onGrass ? (G.hw + 3.0) : (G.hw * 0.65));
      const si = Math.floor(wS / G.ds) % G.N;
      c.out = true; c.why = onGrass ? 'Detached wheel' : 'Crash'; c.rec = 'wait';
      if (onGrass && c.cornerDmg?.[0]) { c.cornerDmg[0].detached = true; c.cornerDmg[0].tethered = false; }
      c.p = wS / G.L; c.s = wS; c.d = wD; c.segIdx = si;
      c.v = 0; c.vx = 0; c.vy = 0; c.omega = 0;
      const p0 = view.at(wS, wD);
      c.x = G.cx[si] + G.nx[si] * wD;
      c.y = G.cy[si] + G.ny[si] * wD;
      c.theta = p0.a;
      c._syncP = c.p; c._syncD = c.d; c._syncV = 0;
      if (R.sc <= 0) deploySafetyCar(R);
      step(R, 0.05, Math.random);
      if (R.trucks[0]) R.trucks[0].s = ((wS - 24) % G.L + G.L) % G.L;
      setTv(false);
      view.setTarget(c.id);
      view.setFollow(true);
    }
    if (qp.get('dmg') === '1' && R && R.cars[0]) {
      const c0 = R.cars[0];
      c0.frontAeroLoss = 0.24;
      c0.damage = 0.14;
      if (R.cars[1]) {
        R.cars[1].frontAeroLoss = 0.42;
        R.cars[1].damage = 0.18;
      }
      setTv(false);
      view.setTarget(c0.id);
      view.setFollow(true);
    }
    const startSRaw = Number(qp.get('startS'));
    if (Number.isFinite(startSRaw) && startSRaw > 0 && R && R.cars.length) {
      const G = R.G;
      R.cars.forEach((c, idxC) => {
        const s0 = (((startSRaw - idxC * R.L * 3.2) % G.L) + G.L) % G.L;
        const si = Math.floor(s0 / G.ds) % G.N;
        const d0 = G.line[si];
        c.p = s0 / G.L; c.s = s0; c.d = d0; c.segIdx = si;
        c.x = G.cx[si] + G.nx[si] * d0; c.y = G.cy[si] + G.ny[si] * d0;
        c.theta = G.ang[si]; c.v = 55;
        c.vx = Math.cos(c.theta) * c.v; c.vy = Math.sin(c.theta) * c.v; c.omega = 0;
        c._syncP = c.p; c._syncD = c.d; c._syncV = c.v;
      });
      setTv(false);
      view.setTarget(R.cars[0].id);
      view.setFollow(true);
    }
    if (qp.get('spills') === '1' && R && R.cars.length) {
      const s0 = R.cars[0].s;
      addSpill(R, s0 + 18, 0, 'gravel', 0.95, 3.4);
      addSpill(R, s0 + 25, 0, 'dirt', 0.95, 3.4);
      addSpill(R, s0 + 32, 0, 'gravel', 0.95, 3.4);
    }
    if (qp.get('tv') === '1') setTv(true);
    else if (qp.get('follow') === '1' || qp.get('tv') !== '1') view.setFollow(true);
  }
  updateTelHud();
}
