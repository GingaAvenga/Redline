// Game shell: economy, saving, race lifecycle and UI. Simulation lives in sim.js, drawing in render.js.
import { TIERS, TIER, BRANCHES, UPG, LIV, DRIVERS, PTS, pitStop } from './data.js';
import { TRACKS } from './tracks.js';
import { newRace, grid, step, standings, raceLaps } from './sim.js';
import { makeView, drawCar } from './render.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hex = (v, d) => /^#[0-9a-f]{6}$/i.test(v) ? v : d;
function fmt(n) {
  if (n < 1000) return n < 100 && n % 1 ? n.toFixed(1) : Math.floor(n).toString();
  const u = ['K', 'M', 'B', 'T', 'Qa', 'Qi'], e = Math.min(u.length, Math.floor(Math.log10(n) / 3)), v = n / 1000 ** e;
  return v.toFixed(v < 100 ? 2 : 1) + u[e - 1];
}
const dur = s => s >= 3600 ? Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm' : Math.max(1, Math.round(s / 60)) + 'm';
const secs = t => t == null ? '–' : t >= 60 ? Math.floor(t / 60) + ':' + (t % 60).toFixed(2).padStart(5, '0') : t.toFixed(2) + 's';

/* ---------- save ---------- */
const KEY = 'redline-v2';
const fresh = () => ({ v: 2, money: 0, tf: {}, tier: 'kart', trackSel: {}, round: {}, unlocked: ['kart'],
  lv: { engine: 0, aero: 0, tires: 0, crew: 0, coach: 0, spons: 0 },
  team: { name: 'Redline Racing', driver: 'You', num: 7, c1: '#e3261b', c2: '#f3f3f1' },
  mode: 'normal', auto: false, thr: 65, autoStart: false, best: {}, races: 0, wins: 0, last: Date.now() });
let S = fresh();
try {
  const d = JSON.parse(localStorage.getItem(KEY));
  if (d && d.v === 2) { const f = fresh(); S = Object.assign(f, d); S.lv = Object.assign(fresh().lv, d.lv); S.team = Object.assign(fresh().team, d.team); if (!TIER[S.tier]) S.tier = 'kart'; }
} catch (e) { }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { } };

/* ---------- derived ---------- */
const tier = () => TIER[S.tier];
const trackId = () => { const t = tier(), s = S.trackSel[t.id]; return t.tracks.includes(s) ? s : t.tracks[0]; };
const track = () => TRACKS[trackId()];
const fame = () => Object.values(S.tf).reduce((a, b) => a + b, 0);
const fanMult = () => 1 + Math.sqrt(fame()) / 20;
const mult = () => (1 + .3 * S.lv.spons) * fanMult();
const power = () => 1.1 ** S.lv.engine * 1.07 ** S.lv.aero;
const cost = u => Math.ceil(u.c * u.g ** S.lv[u.k]);
const lapPrize = () => tier().prize * track().base / 14 * mult();
const racePrize = (laps, pts) => tier().prize * laps * track().base / 14 * 1.2 * (pts / 25 + .15) * mult();
const isUnlocked = id => { const t = TIER[id]; return !t.parent || (S.tf[t.parent] || 0) >= t.unlock; };
const team = () => ({ name: S.team.driver, num: S.team.num, c1: hex(S.team.c1, '#e3261b'), c2: hex(S.team.c2, '#f3f3f1'), team: S.team.name });

function toast(t) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; $('toasts').append(d); setTimeout(() => d.remove(), 5000); }

/* ---------- race lifecycle ---------- */
const view = makeView($('cv'));
let R = null, phase = 'grid', lightT = 0, goAt = 3.4, doneT = 0, feed = [], floaters = [];

function aiField() {
  const t = tier(), pool = [...LIV[t.liv]].sort(() => Math.random() - .5).slice(0, 9), names = [...DRIVERS].sort(() => Math.random() - .5), used = new Set([+S.team.num]);
  return pool.map((l, i) => { let n; do { n = 2 + Math.floor(Math.random() * 97); } while (used.has(n)); used.add(n); return { name: names[i], num: n, c1: l[0], c2: l[1], team: l[2] }; });
}
function syncPlayer() {
  const me = R.cars[0], p = team();
  Object.assign(me, { name: p.name, num: p.num, c1: p.c1, c2: p.c2, team: p.team });
  me.r = power() / tier().ai * (1 + .004 * S.lv.coach);
  me.mode = S.mode; me.auto = S.auto; me.thr = S.thr / 100;
  me.wearMul = .93 ** S.lv.tires; me.stop = pitStop(S.lv.crew); me.safe = .9 ** S.lv.coach;
}
function setupRace() {
  const t = tier(), tr = track();
  R = newRace(t, tr, team(), aiField(), Math.random);
  syncPlayer(); grid(R, Math.random);
  phase = 'grid'; feed = []; floaters = [];
  view.setTrack(tr);
  showOv('grid'); renderGrid(); hud();
}
function startRace() {
  if (phase !== 'grid') return;
  phase = 'lights'; lightT = 0; goAt = 3 + Math.random() * .8;
  showOv('lights');
}
function showOv(which) { for (const k of ['grid', 'lights', 'res']) $('ov-' + k).classList.toggle('on', k === which); }

function log(text, mine) {
  const lead = R ? standings(R)[0] : null;
  feed.unshift({ lap: lead ? Math.min(R.laps, lead.laps + 1) : 1, text, mine });
  feed.length = Math.min(feed.length, 7);
}
function handle(evs) {
  for (const e of evs) {
    const me = e.c && e.c.me;
    if (e.type === 'lap' && me) {
      const g = lapPrize(); S.money += g;
      const q = view.at(e.c.p); floaters.push({ x: q.x, y: q.y, txt: '+$' + fmt(g), t: 0 });
      const k = S.tier + ':' + R.track; if (!S.best[k] || e.lt < S.best[k]) S.best[k] = e.lt;
    } else if (e.type === 'pitIn') log(`${e.c.name} pits (stop ${e.c.stops})`, me);
    else if (e.type === 'contact') {
      const mine = e.a.me || e.b.me;
      log(`Contact: ${e.b.name} hits ${e.a.name}`, mine);
      if (mine) {
        const self = e.a.me ? e.a : e.b, other = e.a.me ? e.b : e.a;
        toast(`Contact with ${other.name}! You lost time` + (self.damage > .005 ? ` and have ${Math.round(self.damage * 100)}% damage. Pit to repair it.` : '.'));
      }
    } else if (e.type === 'spin') { log(`${e.c.name} spins`, me); if (me) toast(e.c.wear > .85 ? 'You spun on worn-out tires!' : 'You spun! Back on track.'); }
    else if (e.type === 'flag') log(`Chequered flag: ${e.c.name} wins`, me);
    else if (e.type === 'end') endRace();
  }
}
function endRace() {
  const order = standings(R), pos = order.findIndex(c => c.me) + 1, t = tier(), pts = PTS[pos - 1] || 0;
  const fm = Math.round(pts * 3 ** t.depth), cash = racePrize(R.laps, pts);
  S.tf[t.id] = (S.tf[t.id] || 0) + fm; S.money += cash; S.races++; if (pos === 1) S.wins++;
  S.round[t.id] = (S.round[t.id] || 0) + 1;
  const i = t.tracks.indexOf(trackId()); S.trackSel[t.id] = t.tracks[(i + 1) % t.tracks.length];
  phase = 'done'; doneT = 6;
  renderResults(order, pos, cash, fm); showOv('res');
  checkUnlocks(); renderTree(); save();
}
function checkUnlocks() {
  for (const t of TIERS) if (!S.unlocked.includes(t.id) && isUnlocked(t.id)) { S.unlocked.push(t.id); toast(`${t.n} unlocked! Find it in the career tree.`); }
}
function away(sec) {
  if (!(sec >= 30)) return;
  sec = Math.min(sec, 8 * 3600);
  const t = tier(), tr = track(), laps = raceLaps(t, tr), eff = power() / t.ai * .95;
  let pos = 1; for (let k = 0; k < 9; k++) if (.95 + .1 * (k + .5) / 9 > eff) pos++;
  const races = sec / (laps * tr.base / Math.min(1.15, Math.max(.5, eff)) + 20), pts = PTS[pos - 1] || 0;
  const cash = races * (laps * lapPrize() + racePrize(laps, pts)) * .5, fm = Math.round(races * pts * 3 ** t.depth * .5);
  S.money += cash; S.tf[t.id] = (S.tf[t.id] || 0) + fm; S.races += Math.floor(races);
  checkUnlocks(); renderTree();
  toast(`While you were away (${dur(sec)}): about ${Math.floor(races)} races at ${tr.n}, typically finishing P${pos}. +$${fmt(cash)} and +${fmt(fm)} fame.`);
}

/* ---------- overlays ---------- */
function renderGrid() {
  const t = tier(), tr = track(), laps = raceLaps(t, tr), wl = t.wear * tr.wear / laps * .93 ** S.lv.tires;
  const cliff = m => Math.max(1, Math.round(.65 / (wl * m)));
  const hint = t.pits ? `Tires reach the drop-off around lap ${cliff(1)} on Normal, ${cliff(.65)} on Conserve, ${cliff(1.7)} on Push.` : 'No pit stops in karting. Tires last the distance.';
  $('ov-grid').innerHTML = `<div class="ovc"><small>${esc(t.n)} · Round ${(S.round[t.id] || 0) + 1}</small><h3>${esc(tr.n)}</h3>
  <p>${esc(tr.loc)} · ${laps} laps · ${t.pits ? 'pit stops allowed' : 'no pit stops'}</p>
  <label class="sel">Circuit <select id="trk">${t.tracks.map(id => `<option value="${id}"${id === tr.id ? ' selected' : ''}>${esc(TRACKS[id].n)}</option>`).join('')}</select></label>
  <p class="hint">${hint}</p><button class="btn go" id="go">Start race</button><small class="kh">or press Space</small></div>`;
}
function renderResults(order, pos, cash, fm) {
  const w = order[0];
  const rows = order.map((c, i) => {
    const gap = i === 0 ? secs(c.finT) : c.laps < w.laps ? `+${w.laps - c.laps} lap${w.laps - c.laps > 1 ? 's' : ''}` : '+' + (c.finT - w.finT).toFixed(1) + 's';
    return `<tr class="${c.me ? 'me' : ''}"><td class="num">P${i + 1}</td><td><span class="sw" style="background:${c.c1};border-color:${c.c2}"></span></td><td><b>#${c.num}</b> ${esc(c.name)}<small>${esc(c.team)}</small></td><td class="num">${c.stops}</td><td class="num r">${gap}</td></tr>`;
  }).join('');
  $('ov-res').innerHTML = `<div class="ovc wide"><small>${esc(TRACKS[R.track].n)} · Final classification</small><h3>You finished P${pos}</h3>
  <p class="num"><b class="up">+$${fmt(cash)}</b> prize money · <b class="up">+${fmt(fm)}</b> fame</p>
  <table class="res"><thead><tr><th>Pos</th><th></th><th>Driver</th><th>Stops</th><th class="r">Time</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="row"><button class="btn go" id="next">Next race</button><span class="kh" id="cd"></span></div></div>`;
}

/* ---------- static UI ---------- */
$('upg').innerHTML = UPG.map(u => `<div class="up"><b>${u.n} <em id="lv-${u.k}"></em></b><small id="fx-${u.k}"></small><button class="btn num" id="buy-${u.k}"></button></div>`).join('');
UPG.forEach(u => $('buy-' + u.k).addEventListener('click', () => {
  const c = cost(u); if (S.money < c || (u.max && S.lv[u.k] >= u.max)) return;
  S.money -= c; S.lv[u.k]++; if (phase === 'grid') renderGrid(); hud(); save();
}));
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { S.mode = b.dataset.mode; hud(); }));
const toggleBox = () => { const me = R.cars[0]; if (!tier().pits || phase !== 'racing' || me.pitT > 0 || me.done) return; me.pitReq = !me.pitReq; hud(); };
$('box').addEventListener('click', toggleBox);
$('auto').addEventListener('change', e => { S.auto = e.target.checked; save(); });
$('thr').addEventListener('input', e => { S.thr = +e.target.value; $('thrv').textContent = S.thr + '%'; });
$('astart').addEventListener('change', e => { S.autoStart = e.target.checked; doneT = 6; save(); });
$('fig').addEventListener('click', e => {
  if (e.target.id === 'go') startRace();
  if (e.target.id === 'next') setupRace();
});
$('fig').addEventListener('change', e => { if (e.target.id === 'trk') { S.trackSel[tier().id] = e.target.value; setupRace(); } });
document.addEventListener('keydown', e => {
  if (e.target.closest('input,select,textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === '1') S.mode = 'conserve'; else if (k === '2') S.mode = 'normal'; else if (k === '3') S.mode = 'push';
  else if (k === 'b') toggleBox();
  else if (k === ' ' && (phase === 'grid' || phase === 'done')) { e.preventDefault(); phase === 'grid' ? startRace() : setupRace(); }
  else return;
  hud();
});

// team
function syncTeamForm() { $('tname').value = S.team.name; $('dname').value = S.team.driver; $('tnum').value = S.team.num; $('tc1').value = hex(S.team.c1, '#e3261b'); $('tc2').value = hex(S.team.c2, '#f3f3f1'); }
let treeTimer = null;
$('teamform').addEventListener('input', () => {
  S.team.name = $('tname').value.trim().slice(0, 24) || 'Redline Racing';
  S.team.driver = $('dname').value.trim().slice(0, 20) || 'You';
  const n = Math.round(+$('tnum').value); if (n >= 0 && n <= 99) S.team.num = n;
  S.team.c1 = hex($('tc1').value, S.team.c1); S.team.c2 = hex($('tc2').value, S.team.c2);
  drawPreview(); clearTimeout(treeTimer); treeTimer = setTimeout(renderTree, 150); save();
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

// career tree
function renderTree() {
  $('tree').innerHTML = BRANCHES.map(b => {
    const from = b.from ? `<small class="from">from ${esc(TIER[b.from].n)}</small>` : '';
    if (b.soon) return `<div class="branch"><h3>${b.n}${from}</h3><div class="tiles"><div class="tile soon"><b>Rally stages</b><small>Coming in the next update</small></div></div></div>`;
    return `<div class="branch"><h3>${b.n}${from}</h3><div class="tiles">${b.ids.map(id => {
      const t = TIER[id], open = isUnlocked(id), cur = id === S.tier, pf = t.parent ? (S.tf[t.parent] || 0) : 0;
      const status = cur ? 'Racing here now' : open ? `Unlocked · ${fmt(S.tf[id] || 0)} fame earned` : `Needs ${fmt(t.unlock)} fame in ${TIER[t.parent].n}`;
      return `<button class="tile${cur ? ' cur' : ''}" data-tier="${id}"${open ? '' : ' disabled'}><canvas class="ico" data-car="${t.car}"></canvas><b>${t.n}</b><small>${status}</small>${open ? '' : `<span class="bar"><i style="width:${Math.min(100, pf / t.unlock * 100)}%"></i></span>`}</button>`;
    }).join('')}</div></div>`;
  }).join('');
  const p = team();
  document.querySelectorAll('canvas.ico').forEach(cv => { const { g, w, h } = sizeCanvas(cv); g.translate(w / 2, h / 2); drawCar(g, cv.dataset.car, w * .8, p.c1, p.c2); });
}
$('tree').addEventListener('click', e => {
  const b = e.target.closest('.tile[data-tier]'); if (!b || b.disabled || b.dataset.tier === S.tier) return;
  S.tier = b.dataset.tier; setupRace(); renderTree(); drawPreview(); save();
});

let armed = null;
$('reset').addEventListener('click', () => {
  const b = $('reset');
  if (!armed) { b.textContent = 'Click again to wipe your save'; armed = setTimeout(() => { armed = null; b.textContent = 'Reset progress'; }, 3000); return; }
  clearTimeout(armed); armed = null; b.textContent = 'Reset progress';
  S = fresh(); save(); syncControls(); syncTeamForm(); setupRace(); renderTree(); drawPreview();
});
function syncControls() { $('auto').checked = S.auto; $('thr').value = S.thr; $('thrv').textContent = S.thr + '%'; $('astart').checked = S.autoStart; }

/* ---------- HUD ---------- */
function hud() {
  if (!R) return;
  const t = tier(), tr = track(), me = R.cars[0], order = standings(R), lead = order[0], racing = phase === 'racing';
  $('money').textContent = '$' + fmt(S.money); $('fame').textContent = fmt(fame()); $('fan').textContent = '×' + fanMult().toFixed(2);
  $('sname').textContent = `${t.n} · ${TRACKS[R.track].n}`;
  const life = 1 - me.wear;
  $('tbar').style.width = (life * 100) + '%'; $('tbar').style.background = life > .5 ? 'var(--green)' : life > .35 ? 'var(--yel)' : 'var(--red)';
  $('tpct').textContent = Math.round(life * 100) + '%';
  document.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === S.mode));
  const box = $('box');
  box.disabled = !t.pits || !racing || me.pitT > 0 || me.done;
  box.textContent = !t.pits ? 'No pit stops here' : me.pitT > 0 ? `In the pits ${me.pitT.toFixed(1)}s` : me.pitReq ? 'Boxing this lap · cancel' : 'Box this lap';
  box.setAttribute('aria-pressed', me.pitReq);
  $('autorow').hidden = !t.pits;
  const pos = order.indexOf(me) + 1;
  $('s-pos').textContent = phase === 'grid' || phase === 'lights' ? 'Grid' : `P${pos}/${order.length}`;
  $('s-lap').textContent = `${Math.min(R.laps, Math.max(1, Math.floor(me.p) + 1))}/${R.laps}`;
  $('s-last').textContent = secs(me.lastLap);
  $('s-best').textContent = secs(S.best[S.tier + ':' + R.track]);
  $('s-stops').textContent = me.stops;
  $('s-dmg').textContent = me.damage > .005 ? Math.round(me.damage * 100) + '%' : 'None';
  $('s-dmg').style.color = me.damage > .005 ? 'var(--red)' : '';
  $('s-spd').textContent = Math.round(t.vmax * Math.pow(me.r, .35)) + ' km/h';
  const avg = R.cars.slice(1).reduce((a, c) => a + c.r, 0) / (R.cars.length - 1), pv = (me.r / avg - 1) * 100;
  $('s-pace').textContent = (pv >= 0 ? '+' : '') + pv.toFixed(1) + '%'; $('s-pace').style.color = pv >= 0 ? 'var(--green)' : 'var(--red)';
  for (const u of UPG) {
    const l = S.lv[u.k], mx = u.max && l >= u.max, c = cost(u), btn = $('buy-' + u.k);
    $('lv-' + u.k).textContent = 'Lv ' + l;
    $('fx-' + u.k).textContent = u.fx(l) + (mx ? '' : ' → ' + u.fx(l + 1).replace(/^[^0-9×]*/, ''));
    btn.textContent = mx ? 'Maxed' : '$' + fmt(c); btn.disabled = mx || S.money < c;
  }
  $('board').innerHTML = order.map((c, i) => {
    let g;
    if (phase === 'grid' || phase === 'lights') g = 'Grid';
    else if (c.done) g = i === 0 ? 'Finished' : c.laps < lead.laps ? `+${lead.laps - c.laps} lap` : '+' + (c.finT - lead.finT).toFixed(1) + 's';
    else if (i === 0) g = 'Leader';
    else { const d = lead.done ? lead.laps - c.p : lead.p - c.p; g = d >= 1 ? `+${Math.floor(d)} lap` : '+' + (d * R.base).toFixed(1) + 's'; }
    const tag = c.pitT > 0 ? '<span class="tag pit">PIT</span>' : c.spinT > 0 ? '<span class="tag inc">SPIN</span>' : c.damage > .005 ? '<span class="tag inc">DMG</span>' : '';
    const lf = Math.round((1 - c.wear) * 100);
    return `<li class="${c.me ? 'me' : ''}"><span class="num">P${i + 1}</span><span class="sw" style="background:${c.c1};border-color:${c.c2}"></span><span class="nm"><b>#${c.num}</b> ${esc(c.name)} ${tag}</span><span class="ty num" title="Tire life and pit stops"><i style="--l:${lf}%"></i>${c.stops ? c.stops + '×' : ''}</span><span class="g num">${g}</span></li>`;
  }).join('');
  $('feed').innerHTML = feed.length ? feed.map(f => `<li class="${f.mine ? 'me' : ''}"><span class="num">L${f.lap}</span> ${esc(f.text)}</li>`).join('') : '<li class="empty">Race control is quiet.</li>';
  const cd = $('cd'); if (cd) cd.textContent = S.autoStart && phase === 'done' ? `Next race starts in ${Math.ceil(doneT)}s` : 'or press Space';
}

/* ---------- loop ---------- */
let lt = performance.now(), acc = 0;
function loop(now) {
  const dt = Math.min(.1, (now - lt) / 1000); lt = now;
  if (phase === 'lights') {
    lightT += dt;
    const n = Math.min(5, Math.floor(lightT / .55) + 1);
    document.querySelectorAll('#ov-lights i').forEach((l, i) => l.classList.toggle('on', i < n && lightT < goAt));
    if (lightT >= goAt) { phase = 'racing'; R.state = 'racing'; setTimeout(() => { if (phase !== 'grid') showOv(null); }, 450); }
  }
  if (phase === 'racing') { syncPlayer(); let rem = dt; while (rem > 1e-6) { const h = Math.min(.05, rem); rem -= h; handle(step(R, h, Math.random)); } }
  if (phase === 'done' && S.autoStart) { doneT -= dt; if (doneT <= 0) { setupRace(); startRace(); } }
  for (const f of floaters) f.t += dt; floaters = floaters.filter(f => f.t < 1.4);
  view.draw(R, tier().car, floaters);
  acc += dt; if (acc > .2) { acc = 0; hud(); }
  S.last = Date.now();
  requestAnimationFrame(loop);
}

/* ---------- boot ---------- */
syncControls(); syncTeamForm();
setupRace(); renderTree(); checkUnlocks();
away((Date.now() - S.last) / 1000); S.last = Date.now();
drawPreview(); hud();
const ro = new ResizeObserver(() => { view.layout(); drawPreview(); }); ro.observe($('fig'));
document.fonts && document.fonts.ready.then(() => { view.layout(); drawPreview(); renderTree(); });
requestAnimationFrame(loop);
setInterval(save, 5000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) save();
  else { away((Date.now() - S.last) / 1000); S.last = Date.now(); lt = performance.now(); }
});
