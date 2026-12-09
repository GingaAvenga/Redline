// TV director: picks the most exciting thing on track for the camera, like iRacing's "Most exciting"
// camera. Pure logic (no DOM), so tools can test it headlessly.
//
// Every car gets a score: how close it is to the car ahead (a battle), how high up the order that
// battle is, side-by-side moments, live incidents, and the last lap. The camera stays on its shot for
// a few seconds before it will cut, and only cuts for something clearly better, so it doesn't flicker.
import { standings } from './sim.js';

const MIN_SHOT = 5;     // seconds a shot is held before the director may cut away
const STALE_SHOT = 2.5; // once the current shot has gone dull for this long, cut to anything better
const CUT_MARGIN = 1.35;

export function createDirector() {
  return { id: null, shotT: 0, dullT: 0, label: '', focusIds: [] };
}

// Excitement of following car c, with o the car directly ahead of it on the road (or null).
function scoreCar(R, c, o, pos, n) {
  if (c.out || c.done || c.pitState !== 'none') return { s: 0, why: '' };
  let s = 0, why = '';
  if (c.spinT > 0 || c.recState !== 'NORMAL') { s += 9; why = 'incident'; }
  if (o && !o.out && !o.done && o.pitState === 'none') {
    const gap = Math.max(0, (o.p - c.p) * R.base); // seconds behind the car ahead
    if (gap < 1.2) {
      const front = 1 + (n - pos) / n;              // a fight for the lead beats one for 9th
      let b = (1.2 - gap) * 8 * front;
      if (gap < 0.2) b += 4;                          // side by side
      if (R.sc > 0) b *= 0.1;                         // nose to tail behind the safety car isn't a battle
      if (c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'SWITCHBACK') b += 2.5;
      if (b > s) why = pos === 2 ? 'lead' : 'battle';
      s += b;
    }
  }
  if (s > 0 && R.laps - c.p < 1) s *= 1.5;            // last lap
  if (c.me) s *= 1.15;                                 // a slight lean towards the player's car
  return { s, why };
}

// Advance the director by dt seconds of real time; returns the id of the car to follow.
export function directShot(d, R, dt) {
  const order = standings(R), n = order.length;
  let best = null, bestS = 0, bestWhy = '', curS = 0, curWhy = '';
  for (let i = 0; i < n; i++) {
    const c = order[i], { s, why } = scoreCar(R, c, i > 0 ? order[i - 1] : null, i + 1, n);
    if (c.id === d.id) { curS = s; curWhy = why; }
    if (s > bestS) { best = c; bestS = s; bestWhy = why; }
  }
  d.shotT += dt;
  d.dullT = curS < 2 ? d.dullT + dt : 0;
  const cur = R.cars[d.id];
  const lost = !cur || cur.out || cur.done;
  const better = best && best.id !== d.id && bestS > curS * CUT_MARGIN + 1;
  if (lost || (better && (d.shotT >= MIN_SHOT || d.dullT >= STALE_SHOT))) {
    // nothing worth showing: settle on the leader (or stay on the player if they're running)
    const pick = best || order.find(c => !c.out && !c.done) || R.cars[0];
    if (pick.id !== d.id) { d.id = pick.id; d.shotT = 0; d.dullT = 0; }
    curWhy = best ? bestWhy : '';
  }
  d.label = shotLabel(order, R.cars[d.id], curWhy);
  const focusIds = [];
  const focusCar = R.cars[d.id];
  if (focusCar) {
    focusIds.push(focusCar.id);
    const idx = order.indexOf(focusCar);
    if (idx >= 0) {
      for (let step = 1; step < n && focusIds.length < 4; step++) {
        for (const j of [idx - step, idx + step]) {
          if (j < 0 || j >= n || focusIds.length >= 4) continue;
          const o = order[j];
          if (o && !o.out && !o.done && o.pitState === 'none') {
            if (Math.abs((o.p - focusCar.p) * R.base) < 0.9) focusIds.push(o.id);
          }
        }
      }
    }
  }
  d.focusIds = focusIds;
  return d.id;
}

function shotLabel(order, c, why) {
  if (!c) return '';
  const pos = order.indexOf(c) + 1, name = `#${c.num} ${c.name}`;
  if (why === 'incident') return `Trouble for ${name}`;
  if (why === 'lead') return `Battle for the lead · ${name} chasing`;
  if (why === 'battle') return `Battle for P${pos - 1} · ${name} chasing`;
  return `Following ${name} · P${pos}`;
}
