// Game shell: economy, saving, race lifecycle and UI. Simulation lives in sim.js, drawing in render.js.
import { TIERS, TIER, BRANCHES, PTS } from './data.js';
import { TRACKS } from './tracks.js';
import { newRace, grid, step, standings, raceLaps, lapTime, isExciting, deploySafetyCar, addSpill } from './sim.js';
import { makeView, drawCar } from './render.js';
import { geo } from './geometry.js';
import { treeFor, reqMet, playerStats, RULES, BRANCH_NAMES, treeProgress, driverTraits } from './skills.js';
import { nodeCost, lapMoney, finishMoney, sectorMoney, fastestLapMoney } from './economy.js';
import { DEFAULT_POLICY, createSeason, seasonStandings, seasonRival, recordSeasonRace, generateOffers, signOffer, sponsorLapBonus, settleSponsorRace, advanceOffline } from './season.js';
import { flavor } from './flavor.js';
import { createDirector, directShot } from './director.js';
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
let S = fresh(), migrated = false;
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
} catch (e) { }
if (DEV) {
  const qTier = new URLSearchParams(location.search).get('tier');
  if (qTier && TIER[qTier]) { if (!S.unlocked.includes(qTier)) S.unlocked.push(qTier); S.tier = qTier; }
}
S.simSpeed = [1, 2, 5, 10].includes(S.simSpeed) ? S.simSpeed : 1; S.autoSlow = S.autoSlow !== false;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { } };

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
  const m = (mode === 'top' || mode === '2d') ? 'top' : mode === 'ground' ? 'ground' : 'iso';
  view.setCamMode(m);
  if (m !== 'ground') { S.camMode = m; save(); }
}
if (!new URLSearchParams(location.search).get('cam') && S.camMode === 'top') view.setCamMode('top');
// TV camera: a director follows the most exciting battle on track (js/director.js).
let tv = null;
function setTv(on) {
  tv = on ? createDirector() : null; S.tvCam = !!on; save();
  if (!on) { $('tvcap').hidden = true; view?.setFocusGroup?.([]); }
}
if (S.tvCam) tv = createDirector();
const SPEEDS = [1, 2, 5, 10];
let R = null, raceRival = null, phase = 'grid', lightT = 0, goAt = 3.4, doneT = 0, playerDnfT = 0, feed = [], floaters = [], speed = S.simSpeed, slowHold = 0, slowReason = '', raceClean = true;
const REPLAY_DT = 0.10, REPLAY_MAX_FRAMES = 4000;
let replay = { frames: [], incidents: [], t: 0, playing: true, spd: 1, incIdx: -1, viewR: null };
const wrapAngDiff = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
const fmtClock = s => { const m = Math.floor(Math.max(0, s) / 60), r = Math.floor(Math.max(0, s) % 60); return `${m}:${String(r).padStart(2, '0')}`; };

function resetReplay() {
  replay = { frames: [], incidents: [], t: 0, playing: true, spd: 1, incIdx: -1, viewR: null };
  const bar = $('replaybar'); if (bar) bar.hidden = true;
}

function captureReplayFrame(race) {
  if (!race || replay.frames.length >= REPLAY_MAX_FRAMES) return;
  replay.frames.push({
    t: race.t,
    sc: race.sc || 0,
    scPhase: race.scPhase || '',
    scCar: race.scCar ? { x: race.scCar.x, y: race.scCar.y, z: race.scCar.z || 0, s: race.scCar.s, d: race.scCar.d, theta: race.scCar.theta, pitch: race.scCar.pitch || 0, roll: race.scCar.roll || 0, v: race.scCar.v || 0, braking: !!race.scCar.braking, pitting: !!race.scCar.pitting, str: race.scCar.in?.str || 0 } : null,
    trucks: (race.trucks || []).map(tr => ({ s: tr.s, d: tr.d, x: tr.x, y: tr.y, theta: tr.theta, state: tr.state, crewProg: tr.crewProg || 0, hooked: !!tr.hooked })),
    cars: race.cars.map(c => ({
      id: c.id, p: c.p, s: c.s, d: c.d, x: c.x, y: c.y, z: c.z || 0,
      theta: c.theta, yaw: c.yaw || 0, pitch: c.pitch || 0, roll: c.roll || 0,
      v: c.v || 0, braking: !!c.braking, boost: c.boost || '', fire: c.fire || 0,
      out: !!c.out, pitT: c.pitT || 0, pitState: c.pitState || 'none',
      str: c.in?.str || 0, thr: c.in?.thr || 0, brk: c.in?.brk || 0,
      frontAeroLoss: c.frontAeroLoss || 0, rearAeroLoss: c.rearAeroLoss || 0, damage: c.damage || 0,
      det: c.cornerDmg ? c.cornerDmg.map(cd => cd?.detached ? (cd.tethered === false ? 2 : 1) : 0) : null,
    })),
  });
}

function recordReplayStep(race, evs) {
  if (!race) return;
  if (!replay.frames.length || race.t - replay.frames[replay.frames.length - 1].t >= REPLAY_DT) {
    captureReplayFrame(race);
  }
  if (!evs || !evs.length) return;
  for (const e of evs) {
    let type = '', carId = 0, label = '';
    if (e.type === 'contact' && (e.sev || 0) > 0.35) { type = 'crash'; carId = e.b?.id ?? e.a?.id ?? 0; label = `Contact: #${e.a?.num ?? ''} & #${e.b?.num ?? ''}`; }
    else if (e.type === 'wall' && (e.imp || 0) > 0.35) { type = 'crash'; carId = e.c?.id ?? 0; label = `Wall hit: #${e.c?.num ?? ''} ${e.c?.name ?? ''}`; }
    else if (e.type === 'rollImpact') { type = 'crash'; carId = e.c?.id ?? 0; label = `Rollover: #${e.c?.num ?? ''} ${e.c?.name ?? ''}`; }
    else if (e.type === 'interlock') { type = 'crash'; carId = e.c?.id ?? 0; label = `Wheel launch: #${e.c?.num ?? ''} ${e.c?.name ?? ''}`; }
    else if (e.type === 'partBreak') { type = 'crash'; carId = e.c?.id ?? 0; label = `Part break (${e.part}): #${e.c?.num ?? ''}`; }
    else if (e.type === 'dnf') { type = 'crash'; carId = e.c?.id ?? 0; label = `DNF (${e.why}): #${e.c?.num ?? ''} ${e.c?.name ?? ''}`; }
    else if (e.type === 'sc') { type = 'sc'; carId = 0; label = 'Safety Car deployed'; }
    else continue;
    const dup = replay.incidents.some(inc => inc.carId === carId && Math.abs(inc.t - race.t) < 1.8 && inc.type === type);
    if (!dup) replay.incidents.push({ t: race.t, carId, type, label });
  }
}

function buildReplayState(t) {
  const frames = replay.frames;
  if (!frames.length || !R) return R;
  const tEnd = frames[frames.length - 1].t;
  const tc = Math.max(frames[0].t, Math.min(tEnd, t));
  let lo = 0, hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= tc) lo = mid; else hi = mid;
  }
  const f0 = frames[lo], f1 = frames[hi];
  const a = f1.t > f0.t ? (tc - f0.t) / (f1.t - f0.t) : 0;
  const L = R.G.L;
  const cars = f0.cars.map((c0, idx) => {
    const c1 = f1.cars[idx] || c0;
    const base = R.cars[idx] || {};
    let ds = c1.s - c0.s;
    if (ds < -L * 0.5) ds += L; else if (ds > L * 0.5) ds -= L;
    const jump = Math.hypot(c1.x - c0.x, c1.y - c0.y) > 45;
    const k = jump ? 0 : a;
    const cornerDmg = c0.det ? c0.det.map(v => ({ detached: v > 0, tethered: v !== 2 })) : null;
    return {
      ...base,
      p: c0.p + (c1.p - c0.p) * k,
      s: ((c0.s + ds * k) % L + L) % L,
      d: c0.d + (c1.d - c0.d) * k,
      x: c0.x + (c1.x - c0.x) * k,
      y: c0.y + (c1.y - c0.y) * k,
      z: c0.z + (c1.z - c0.z) * k,
      theta: c0.theta + wrapAngDiff(c0.theta, c1.theta) * k,
      yaw: c0.yaw + wrapAngDiff(c0.yaw, c1.yaw) * k,
      pitch: c0.pitch + wrapAngDiff(c0.pitch, c1.pitch) * k,
      roll: c0.roll + wrapAngDiff(c0.roll, c1.roll) * k,
      v: c0.v + (c1.v - c0.v) * k,
      braking: c0.braking, boost: c0.boost, fire: c0.fire, out: c0.out,
      pitT: c0.pitT, pitState: c0.pitState,
      in: { str: c0.str + (c1.str - c0.str) * k, thr: c0.thr, brk: c0.brk },
      frontAeroLoss: c0.frontAeroLoss, rearAeroLoss: c0.rearAeroLoss, damage: c0.damage,
      cornerDmg,
    };
  });
  let scCar = null;
  if (f0.scCar) {
    const s0 = f0.scCar, s1 = f1.scCar || s0;
    const k = Math.hypot(s1.x - s0.x, s1.y - s0.y) > 45 ? 0 : a;
    scCar = {
      ...s0,
      x: s0.x + (s1.x - s0.x) * k, y: s0.y + (s1.y - s0.y) * k, z: s0.z + (s1.z - s0.z) * k,
      theta: s0.theta + wrapAngDiff(s0.theta, s1.theta) * k,
      pitch: s0.pitch + wrapAngDiff(s0.pitch, s1.pitch) * k,
      roll: s0.roll + wrapAngDiff(s0.roll, s1.roll) * k,
      in: { str: s0.str + (s1.str - s0.str) * k },
    };
  }
  return { ...R, t: tc, sc: f0.sc, scPhase: f0.scPhase, scCar, trucks: f0.trucks, cars };
}

function updateReplayUI() {
  const frames = replay.frames;
  if (!frames.length) return;
  const tEnd = Math.max(0.01, frames[frames.length - 1].t);
  const rngEl = $('rep-range');
  if (rngEl) rngEl.value = String(Math.round((replay.t / tEnd) * 1000));
  const tmEl = $('rep-time');
  if (tmEl) tmEl.textContent = `${fmtClock(replay.t)} / ${fmtClock(tEnd)}`;
  const plEl = $('rep-play');
  if (plEl) plEl.textContent = replay.playing ? 'Pause' : 'Play';
  const spEl = $('rep-spd');
  if (spEl) spEl.textContent = replay.spd + '×';
}

function jumpToIncident(idx) {
  if (!replay.incidents.length) return;
  const n = replay.incidents.length;
  replay.incIdx = ((idx % n) + n) % n;
  const inc = replay.incidents[replay.incIdx];
  replay.t = Math.max(0, inc.t - 2.5);
  replay.playing = true;
  if (Number.isFinite(inc.carId)) { view.cutTo(inc.carId); view.setFollow(true); }
  const lbl = $('rep-label'); if (lbl) lbl.textContent = inc.label;
  updateReplayUI();
}

function enterReplay() {
  if (!replay.frames.length) return;
  phase = 'replay';
  showOv(null);
  const bar = $('replaybar'); if (bar) bar.hidden = false;
  const pins = $('rep-pins');
  const tEnd = Math.max(0.01, replay.frames[replay.frames.length - 1].t);
  if (pins) {
    pins.innerHTML = replay.incidents.map((inc, i) =>
      `<button class="rep-pin ${inc.type}" data-inc="${i}" style="left:${Math.min(100, Math.max(0, (inc.t / tEnd) * 100)).toFixed(1)}%" title="${esc(inc.label)} (${fmtClock(inc.t)})"></button>`
    ).join('');
  }
  const lbl = $('rep-label');
  if (replay.incidents.length) jumpToIncident(0);
  else { replay.t = 0; replay.playing = true; if (lbl) lbl.textContent = 'Full race replay'; updateReplayUI(); }
}

function exitReplay() {
  const bar = $('replaybar'); if (bar) bar.hidden = true;
  phase = 'done';
  showOv('res');
}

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
  phase = 'grid'; playerDnfT = 0; slowHold = 0; slowReason = ''; raceClean = true; feed = []; floaters = []; resetReplay();
  view.setTrack(tr); view.resetFx();
  audio.setTrack(tr, geo(tr));
  showOv('grid'); renderGrid(); hud();
}
function startRace() { if (phase !== 'grid') return; phase = 'lights'; lightT = 0; goAt = 3 + Math.random() * .8; view.setFollow(true); showOv('lights'); }
function showOv(which) { for (const k of ['grid', 'lights', 'res']) $('ov-' + k).classList.toggle('on', k === which); }

function log(text, mine) {
  const lead = R ? standings(R)[0] : null;
  feed.unshift({ lap: lead ? Math.min(R.laps, lead.laps + 1) : 1, text, mine });
  feed.length = Math.min(feed.length, 7);
}
function handle(evs) {
  for (const e of evs) {
    const me = e.c && e.c.me;
    if ((e.type === 'sector' || e.type === 'lap') && me) {
      const base = sectorMoney(tier(), R.laps, mult()), sb = sponsorLapBonus(S.sponsor, base), g = base + sb; S.money += g;
      if (sb > 0) renderSponsor();
      const q = view.at(e.c.s, e.c.d); floaters.push({ x: q.x, y: q.y, txt: (e.type === 'sector' ? `S${e.sector} ` : '') + '+' + usd(g), t: 0 });
      if (e.type === 'lap') { const k = S.tier + ':' + R.track; if (!S.best[k] || e.lt < S.best[k]) S.best[k] = e.lt; }
    } else if (e.type === 'pitIn') log(`${e.c.name} pits${e.c.twoStop ? ' for two tires' : ''} (stop ${e.c.stops})`, me);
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
    else if (e.type === 'truckClear') log(`Track clear: ${e.c.name}'s car removed`, false);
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
}
function checkUnlocks() {
  for (const t of TIERS) if (!S.unlocked.includes(t.id) && isUnlocked(t.id)) { S.unlocked.push(t.id); toast(`${t.n} unlocked! Find it in the career tree.`); }
}
// Offline: keep racing the current series and circuit at half rate.
function away(sec) {
  if (!(sec >= 30)) return;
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
  checkUnlocks(); renderCareer(); renderSeason(); renderSponsor();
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
  const tires = t.pits ? `Tires reach the drop-off around lap ${cliff(1)} on Normal, ${cliff(.65)} on Conserve, ${cliff(1.7)} on Push.` : 'No pit stops in karting. Tires last the distance.';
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
  const spLine = sponBonus > 0 ? ` · <b class="up">+${usd(sponBonus)}</b> sponsor` : '';
  const ssLine = seasonNote ? `<p class="hint"><b>${seasonNote.isTitle ? '🏆 Champion!' : `Season ${seasonNote.num} finished P${seasonNote.champPos}`}</b> · <b class="up">+${usd(seasonNote.bonusCash)}</b> · <b class="up">+${fmt(seasonNote.bonusFame)}</b> fame</p>` : '';
  const repBtn = replay.frames.length ? `<button class="btn" id="watch-replay">Watch Replay${replay.incidents.length ? ` (${replay.incidents.length} inc)` : ''}</button>` : '';
  $('ov-res').innerHTML = `<div class="ovc wide"><small>${esc(TRACKS[R.track].n)} · Final classification</small><h3>${pos ? 'You finished P' + pos : 'You retired'}</h3>
  <p class="num"><b class="up">+${usd(cash)}</b> prize money${spLine} · <b class="up">+${fmt(fm)}</b> fame${note ? ' · ' + esc(note) : ''}</p>${ssLine}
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
    const l = lv[n.key] || 0, mx = l >= n.max, ok = reqMet(n, lv), c = nodeCost(t, n, l);
    btn.textContent = mx ? 'Maxed' : !ok ? `Needs ${nodes.find(x => x.key === n.req).n} Lv ${n.reqLv}` : usd(c);
    btn.disabled = mx || !ok || S.money < c;
    btn.classList.toggle('lock', !ok && !mx);
  }
}
$('garage').addEventListener('click', e => {
  const b = e.target.closest('[data-buy]'); if (!b) return;
  const t = tier(), lv = lvOf(t.id), n = treeFor(t.id).find(x => x.key === b.dataset.buy), l = lv[n.key] || 0, c = nodeCost(t, n, l);
  if (l >= n.max || !reqMet(n, lv) || S.money < c) return;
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
  if (e.target.id === 'watch-replay') enterReplay();
  if (e.target.id === 'rep-play') { replay.playing = !replay.playing; updateReplayUI(); }
  if (e.target.id === 'rep-spd') { const spds = [0.5, 1, 2, 4]; replay.spd = spds[(spds.indexOf(replay.spd) + 1) % spds.length]; updateReplayUI(); }
  if (e.target.id === 'rep-prev') jumpToIncident(replay.incIdx - 1);
  if (e.target.id === 'rep-next') jumpToIncident(replay.incIdx + 1);
  if (e.target.id === 'rep-exit') exitReplay();
  if (e.target.classList?.contains('rep-pin')) jumpToIncident(+e.target.dataset.inc);
  const cm = e.target.closest('[data-cam]');
  if (cm) {
    const a = cm.dataset.cam;
    if (a === 'in') view.zoomBy(1.3);
    else if (a === 'out') view.zoomBy(1 / 1.3);
    else if (a === 'iso' || a === 'top' || a === 'ground') setCamMode(a);
    else if (a === 'tv') setTv(!tv);
    else if (a === 'follow') { setTv(false); view.setFollow(!view.getCam().follow); }
    else if (a === 'reset') { setTv(false); view.resetCam(); }
    hud();
  }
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
  else if (k === 'b') toggleBox();
  else if (k === 'f') { setTv(false); view.setFollow(!view.getCam().follow); }
  else if (k === 't') setTv(!tv);
  else if (k === 'v') { const m = view.getCam().mode; setCamMode(m === 'iso' ? 'ground' : m === 'ground' ? 'top' : 'iso'); }
  else if (k === 'm') setAudioOn(!audioOn);
  else if (k === 'a') setAcousticRays(!S.acousticRays);
  else if (k === '[' || k === ']') { const i = SPEEDS.indexOf(speed); setSimSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + (k === ']' ? 1 : -1)))]); }
  else if (k === ' ' && phase === 'replay') { e.preventDefault(); replay.playing = !replay.playing; updateReplayUI(); }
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
  S = fresh(); speed = S.simSpeed; slowHold = 0; slowReason = ''; save(); syncControls(); syncTeamForm(); setupRace(); renderCareer(); renderGarage(); renderSeason(); renderSponsor(); renderJournal(); drawPreview();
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
function hud() {
  if (!R) return;
  const t = tier(), me = R.cars[0], order = standings(R), lead = order[0], racing = phase === 'racing';
  $('money').textContent = usd(S.money); $('fame').textContent = fmt(fame()); $('fan').textContent = '×' + fanMult().toFixed(2);
  $('sname').textContent = `${t.n} · ${TRACKS[R.track].n}`;
  const life = 1 - me.wear;
  $('tbar').style.width = (life * 100) + '%'; $('tbar').style.background = life > .5 ? 'var(--green)' : life > .35 ? 'var(--yel)' : 'var(--red)';
  $('tpct').textContent = Math.round(life * 100) + '%';
  document.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === S.mode));
  document.querySelectorAll('[data-speed]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.speed === speed));
  const sn = $('slownote'), slowing = racing && !(me.out && playerDnfT <= 0) && S.autoSlow && speed > 1 && slowHold > 0;
  sn.hidden = !slowing; if (slowing) sn.textContent = `1× · ${slowReason}`;
  const box = $('box');
  const inPits = me.pitState !== 'none';
  box.disabled = !t.pits || !racing || inPits || me.done || me.out;
  box.textContent = !t.pits ? 'No pit stops here' : me.pitState === 'box' ? `Pit stop ${me.pitT.toFixed(1)}s` : inPits ? 'In the pit lane' : me.pitReq ? 'Boxing this lap · cancel' : 'Box this lap';
  box.setAttribute('aria-pressed', me.pitReq);
  $('autorow').hidden = !t.pits;
  $('tirerow').hidden = !(t.feat.twotire && me.st.twoTire);
  document.querySelectorAll('[data-tires]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.tires === policyOf(S.tier).tires));
  const pn = $('polnote'), ovr = racing && me.mode !== S.mode;
  pn.hidden = !ovr; if (ovr) pn.textContent = `Policy active: ${me.mode[0].toUpperCase() + me.mode.slice(1)}`;
  updateStratSummary();
  const pos = order.indexOf(me) + 1;
  $('s-pos').textContent = phase === 'grid' || phase === 'lights' ? 'Grid' : `P${pos}/${order.length}`;
  $('s-lap').textContent = `${Math.min(R.laps, Math.max(1, Math.floor(me.p) + 1))}/${R.laps}`;
  $('s-last').textContent = secs(me.lastLap);
  $('s-best').textContent = secs(S.best[S.tier + ':' + R.track]);
  $('s-stops').textContent = me.stops;
  $('s-dmg').textContent = me.damage > .005 ? Math.round(me.damage * 100) + '%' : 'None';
  $('s-dmg').style.color = me.damage > .005 ? 'var(--red)' : '';
  const [sl, sv] = sysStat(t, me); $('s-sysl').textContent = sl; $('s-sys').textContent = sv;
  const avg = R.cars.slice(1).reduce((a, c) => a + comp(c.st), 0) / (R.cars.length - 1), pv = (comp(me.st) * me.ballast / avg - 1) * 100;
  $('s-pace').textContent = (pv >= 0 ? '+' : '') + pv.toFixed(1) + '%'; $('s-pace').style.color = pv >= 0 ? 'var(--green)' : 'var(--red)';
  updateGarage(); renderGoals();
  const boardHtml = order.map((c, i) => {
    let g;
    if (phase === 'grid' || phase === 'lights') g = 'Grid';
    else if (c.out) g = 'DNF';
    else if (c.done) g = i === 0 ? 'Finished' : c.laps < lead.laps ? `+${lead.laps - c.laps} lap` : '+' + (c.finT - lead.finT).toFixed(1) + 's';
    else if (i === 0) g = 'Leader';
    else { const d = lead.done ? lead.laps - c.p : lead.p - c.p; g = d >= 1 ? `+${Math.floor(d)} lap` : '+' + (d * R.base).toFixed(1) + 's'; }
    const tag = c.out ? '<span class="tag out">OUT</span>' : c.pitState !== 'none' ? '<span class="tag pit">PIT</span>' : c.spinT > 0 ? '<span class="tag inc">SPIN</span>' : c.damage > .005 ? '<span class="tag inc">DMG</span>' : c.boost && c.boost !== 'DRAFT' ? `<span class="tag b-${c.boost}">${c.boost}</span>` : '';
    const lf = Math.round((1 - c.wear) * 100), sel = c.id === view.getCam().targetId && !c.me;
    const riv = raceRival && c.rivalId === raceRival.rival.id ? ' <span class="tag riv" title="Your championship rival">RIVAL</span>' : '';
    return `<li data-car="${c.id}" class="${c.me ? 'me' : ''}${sel ? ' sel' : ''}"><span class="num">P${i + 1}</span><span class="sw" style="background:${c.c1};border-color:${c.c2}"></span><span class="nm"><b>#${c.num}</b> ${esc(c.name)}${riv} ${tag}</span><span class="ty num" title="Tire life and pit stops"><i style="--l:${lf}%"></i>${c.stops ? c.stops + '×' : ''}</span><span class="g num">${g}</span></li>`;
  }).join('');
  if (boardHtml !== lastBoardHtml) { lastBoardHtml = boardHtml; $('board').innerHTML = boardHtml; }
  const cm = view.getCam();
  const fb = document.querySelector('[data-cam="follow"]');
  if (fb) fb.setAttribute('aria-pressed', cm.follow && !tv);
  document.querySelector('[data-cam="tv"]')?.setAttribute('aria-pressed', !!tv);
  document.querySelector('[data-cam="iso"]')?.setAttribute('aria-pressed', cm.mode === 'iso');
  document.querySelector('[data-cam="ground"]')?.setAttribute('aria-pressed', cm.mode === 'ground');
  document.querySelector('[data-cam="top"]')?.setAttribute('aria-pressed', cm.mode === 'top');
  $('scflag').hidden = !(racing && R.sc > 0); $('scflag').textContent = R.scName;
  const feedHtml = feed.length ? feed.map(f => `<li class="${f.mine ? 'me' : ''}"><span class="num">L${f.lap}</span> ${esc(f.text)}</li>`).join('') : '<li class="empty">Race control is quiet.</li>';
  if (feedHtml !== lastFeedHtml) { lastFeedHtml = feedHtml; $('feed').innerHTML = feedHtml; }
  const cd = $('cd'); if (cd) cd.textContent = S.autoStart && phase === 'done' ? `Next race starts in ${Math.ceil(doneT)}s` : 'or press Space';
  if (DEV) $('devspeed').textContent = speed + '×';
}

/* ---------- loop ---------- */
let lt = performance.now(), acc = 0, lastThr = -1, lastBrk = -1, lastStr = -1;
function loop(now) {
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
    handle(evs); view.onEvents(evs, R); audio.onEvents(evs, R); recordReplayStep(R, evs);
  }
  if (phase === 'replay' && replay.frames.length) {
    const tEnd = replay.frames[replay.frames.length - 1].t;
    if (replay.playing) {
      replay.t += rawDt * replay.spd;
      if (replay.t >= tEnd) { replay.t = tEnd; replay.playing = false; }
    }
    replay.viewR = buildReplayState(replay.t);
    updateReplayUI();
  }
  const drawR = phase === 'replay' && replay.viewR ? replay.viewR : R;
  if (phase === 'done' && S.autoStart) { doneT -= rawDt; if (doneT <= 0) { setupRace(); startRace(); } }
  if (floaters.length) {
    for (const f of floaters) f.t += rawDt;
    floaters = floaters.filter(f => f.t < 1.4);
  }
  if (tv && drawR && (phase === 'racing' || phase === 'replay')) {
    if (tv.id !== null && !view.getCam().follow) setTv(false); // the viewer grabbed the camera
    else {
      view.cutTo(directShot(tv, drawR, rawDt));
      view.setFocusGroup(tv.focusIds);
      const cap = $('tvcap'); cap.hidden = false; if (cap.textContent !== tv.label) cap.textContent = tv.label;
    }
  } else if (tv) $('tvcap').hidden = true;
  view.draw(drawR, tier().car, phase === 'replay' ? [] : floaters, rawDt);
  audio.update(drawR, tier(), view.getListener(), phase === 'replay' ? 'racing' : phase, lightT, phase === 'replay' ? replay.spd : effSpeed, rawDt);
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
away((Date.now() - S.last) / 1000); S.last = Date.now();
drawPreview(); hud(); save();
const ro = new ResizeObserver(() => { view.layout(); drawPreview(); }); ro.observe($('fig'));
document.fonts && document.fonts.ready.then(() => { view.layout(); drawPreview(); renderCareer(); });
requestAnimationFrame(loop);
setInterval(save, 5000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { save(); audio.setSuspended(true); }
  else { away((Date.now() - S.last) / 1000); S.last = Date.now(); lt = performance.now(); audio.setSuspended(false); }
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
    phase = 'racing'; R.state = 'racing'; lightT = 0; playerDnfT = 0; slowHold = 0; slowReason = ''; raceClean = true; feed = []; floaters = []; resetReplay();
    if (opts.speed) speed = opts.speed;
    view.setTrack(tr); view.resetFx(); view.setFollow(true); audio.setTrack(tr, geo(tr)); showOv(null); hud();
    return R;
  },
  getTelemetry() { return R ? R.telemetry : null; },
  getAudio() { return audio.getDebugState(); },
  setAudio(on) { setAudioOn(on); },
  setAcousticRays(on) { setAcousticRays(on); },
  getState() { return { phase, t: R ? R.t : 0, tier: S.tier, track: R ? R.track : null, cars: R ? R.cars.length : 0, speed }; },
  enterReplay() { enterReplay(); },
  getReplay() { return { frames: replay.frames.length, incidents: replay.incidents }; },
};

$('rep-range')?.addEventListener('input', e => {
  if (!replay.frames.length) return;
  const tEnd = replay.frames[replay.frames.length - 1].t;
  replay.t = (+e.target.value / 1000) * tEnd;
  replay.playing = false;
  updateReplayUI();
});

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
  const avgSlip = tel.slipCount ? (tel.slipSumDeg / tel.slipCount).toFixed(2) : '0.00';
  const satPct = tel.slipCount ? ((tel.satCount / tel.slipCount) * 100).toFixed(1) : '0.0';
  const done = tel.logged ? ' [DONE 30s]' : '';
  telHudEl.textContent =
    `class=${tel.class || tier().id} t=${t}s${done}\n` +
    `alpha=${(tel.peakAlphaDeg || 0).toFixed(2)}° avgSlip=${avgSlip}° peakSlip=${(tel.peakSlipDeg || 0).toFixed(2)}° sat=${satPct}%\n` +
    `rub=${tel.rubCount || 0} wheelRub=${tel.wheelRubCount || 0} interlock=${tel.interlockCount || 0}\n` +
    `air=${tel.airborneEvents || 0} maxZ=${(tel.maxZ || 0).toFixed(3)} dmg=${tel.damageEvents || 0}`;
}

{
  const qp = new URLSearchParams(location.search);
  const tierParam = qp.get('tier');
  const trackParam = qp.get('track');
  const speedRaw = Number(qp.get('speed'));
  const speedParam = Number.isFinite(speedRaw) && speedRaw > 0 ? Math.max(1, Math.min(10, speedRaw)) : undefined;
  if (qp.get('autostart') === '1') {
    const tId = tierParam && TIER[tierParam] ? tierParam : S.tier;
    const trId = trackParam && TRACKS[trackParam] ? trackParam : undefined;
    window.__redlineDebug.startTestRace(tId, trId, { telemetry: telemetryEnabled(), speed: speedParam });
    if (qp.get('sc') === '1' && R) deploySafetyCar(R);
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
