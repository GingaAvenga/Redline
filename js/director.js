// TV director: picks the most exciting action on track for the broadcast camera.
// Pure logic (no DOM), so tools can test it headlessly.
import { standings } from './sim.js';

const MIN_SHOT = 6.0;          // minimum dwell time (s) before switching to another group
const STALE_SHOT = 2.0;        // cut sooner once the current battle breaks apart
const INCIDENT_MIN_SHOT = 1.5; // brief guard so simultaneous incidents do not strobe
const CUT_MARGIN = 1.30;       // require +30% score margin before switching groups
const EVAL_INTERVAL = 0.25;    // periodic non-urgent re-evaluation cadence (s)
const INCIDENT_FRESH_S = 3.5;  // brief high-priority window for fresh spins/incidents
const SWAP_WINDOW_S = 4.0;     // recent position swap bonus window (s)
const RESTART_WINDOW_S = 8.0;  // Safety Car restart priority window (s)
const PIT_EXIT_WINDOW_S = 3.5; // post pit-exit merge window (s)

export function createDirector() {
  return {
    id: null,
    shotT: 0,
    dullT: 0,
    evalT: EVAL_INTERVAL,
    label: '',
    focusIds: [],
    prevPos: new Map(),
    swapTimers: new Map(),
    incAge: new Map(),
    pitExitT: new Map(),
    prevPit: new Map(),
    prevSc: 0,
    restartT: 0,
    curWhy: '', duelId: null, duelT: 0,
  };
}

function updateTimers(d, R, order, dt) {
  if (dt > 0) {
    for (const [id, t] of d.swapTimers) {
      if (t - dt <= 0) d.swapTimers.delete(id);
      else d.swapTimers.set(id, t - dt);
    }
    for (const [id, t] of d.pitExitT) {
      if (t - dt <= 0) d.pitExitT.delete(id);
      else d.pitExitT.set(id, t - dt);
    }
    if (d.restartT > 0) d.restartT = Math.max(0, d.restartT - dt);
  }
  const scNow = (R.sc || 0) > 0 || (R.vsc || 0) > 0 ? 1 : 0;
  if (d.prevSc > 0 && scNow <= 0) d.restartT = RESTART_WINDOW_S;
  else if ((R.sc || 0) > 0 && R.scPhase === 'RETURNING_TO_PITS') d.restartT = Math.max(d.restartT, 2.0);
  else if ((R.vsc || 0) === 2) d.restartT = Math.max(d.restartT, 2.0);
  d.prevSc = scNow;

  for (let i = 0; i < order.length; i++) {
    const c = order[i];
    const pos = i + 1;
    const pit = c.pitState || 'none';
    if (!c.out && !c.done && pit === 'none' && scNow <= 0 && d.prevPos.has(c.id)) {
      const prev = d.prevPos.get(c.id);
      // A retirement or pit entry can lift everyone behind without an on-track pass.
      if (pos < prev && order.slice(pos, prev).some(o =>
        !o.out && !o.done && (o.pitState || 'none') === 'none' &&
        d.prevPos.get(o.id) < prev && Math.abs(o.p - c.p) * (R.base || 60) < 1.25
      )) d.swapTimers.set(c.id, SWAP_WINDOW_S);
      else if (pos > prev) d.swapTimers.delete(c.id);
    }

    const inInc = !c.out && !c.done && (c.spinT > 0 || (c.recState && c.recState !== 'NORMAL'));
    if (inInc) d.incAge.set(c.id, (d.incAge.get(c.id) || 0) + dt);
    else d.incAge.delete(c.id);

    const prevP = d.prevPit.get(c.id) || 'none';
    if (prevP === 'exit' && pit === 'none') d.pitExitT.set(c.id, PIT_EXIT_WINDOW_S);
    d.prevPit.set(c.id, pit);
  }
  for (let i = 0; i < order.length; i++) d.prevPos.set(order[i].id, i + 1);
}

function scoreCar(d, R, order, i, n) {
  const c = order[i];
  if (c.out || c.done) return { s: 0, why: '', urgent: false };
  const pos = i + 1;
  const o = i > 0 ? order[i - 1] : null;
  const base = R.base || 60;
  const pit = c.pitState || 'none';
  const pitExitActive = pit === 'exit' || (d.pitExitT.get(c.id) || 0) > 0;

  if (pit !== 'none' && !pitExitActive) {
    if (!c.me) return { s: 0, why: '', urgent: false };
    // Service can be over before a normal shot ends at 5× or 10×.
    if (pit === 'box') return { s: 25, why: 'pit', urgent: true };
    return { s: 6.5, why: 'pit', urgent: false };
  }

  let s = 0, why = '', urgent = false;

  // Pit-exit merge into nearby traffic (or player pit exit)
  if (pitExitActive) {
    let merging = false;
    for (let j = 0; j < n; j++) {
      const other = order[j];
      if (!other || other === c || other.out || other.done || (other.pitState || 'none') !== 'none') continue;
      if (Math.abs((other.p - c.p) * base) < 1.8) { merging = true; break; }
    }
    if (merging) {
      s += 8.5 + (c.me ? 2.5 : 0);
      why = 'pitMerge';
    } else if (c.me) {
      s += 6.5;
      why = 'pit';
    }
    if (pit === 'exit') return { s, why, urgent: false };
  }

  // Fresh spins and off-track incidents get a brief high-priority window, then decay
  const inInc = c.spinT > 0 || (c.recState && c.recState !== 'NORMAL');
  if (inInc) {
    const age = d.incAge.get(c.id) || 0;
    const fresh = age <= INCIDENT_FRESH_S;
    const incScore = fresh ? 14 : Math.max(3.5, 9 - (age - INCIDENT_FRESH_S) * 0.8);
    if (incScore > s) why = 'incident';
    s += incScore;
    if (fresh) urgent = true;
  }

  // Safety Car restart focus on the lead pack
  if (d.restartT > 0 && pos <= 2) {
    const rs = (pos === 1 ? 11.5 : 10.5) * (0.65 + 0.35 * Math.min(1, d.restartT / RESTART_WINDOW_S));
    if (rs > s) why = 'restart';
    s += rs;
    if (d.restartT > RESTART_WINDOW_S - 2.0) urgent = true;
  }

  if (R.t < 3 && !inInc && !R.sc && !R.vsc) {
    return c.me ? { s: 10, why: 'start', urgent: false } : { s: 0, why: '', urgent: false };
  }

  // Active battle with car ahead (within ~1.2s, extended for final-lap lead fight)
  let inBattleWithO = false;
  if (!R.sc && !R.vsc && o && !o.out && !o.done && (o.pitState || 'none') === 'none') {
    const gap = Math.max(0, (o.p - c.p) * base);
    const onFinalLap = (R.laps - o.p) < 1.0;
    const maxGap = (pos === 2 && onFinalLap) ? 1.8 : 1.25;
    if (gap < maxGap) {
      inBattleWithO = true;
      const front = 1 + (n - pos) / Math.max(1, n);
      let b = (pos === 2 && onFinalLap)
        ? Math.max(0, 1.8 - gap) * 7.5 * front + 4.0
        : Math.max(0, 1.25 - gap) * 7.5 * front;
      if (gap < 0.22) b += 3.5;
      if (c.intent === 'SIDE_BY_SIDE' || o.intent === 'SIDE_BY_SIDE') b += 5.5;
      else if (c.intent === 'ATTACK_INSIDE' || c.intent === 'ATTACK_OUTSIDE' || c.intent === 'SWITCHBACK') b += 3.5;
      else if (c.intent === 'PEEKING' || o.intent === 'DEFENDING') b += 1.5;

      // Cover the approach before the cars overlap. An emerging run on a
      // straight matters too, even if no corner plan has been chosen yet.
      if (c.battlePlan?.targetId === o.id) b += c.battlePlan.phase === 'show' ? 7 : 5;
      if (c.me && c.sendItT > 0) b += 8;
      const closing = (c.v || 0) - (o.v || 0);
      if (closing > 1 && (o.p - c.p) * R.G?.L < closing * 4 + R.L) b += 4;
      if (c.id === d.id && o.id === d.duelId && d.duelT > 0) b += 3;

      // Multi-car pack bonus (3-4 car battles)
      let extraPack = 0;
      for (let j = Math.max(0, i - 2); j < Math.min(n, i + 3); j++) {
        if (j === i || j === i - 1) continue;
        const pCar = order[j];
        if (!pCar || pCar.out || pCar.done || (pCar.pitState || 'none') !== 'none') continue;
        if (Math.abs((pCar.p - c.p) * base) < 1.2) extraPack++;
      }
      b += Math.min(2, extraPack) * 1.5;

      if (b > s) why = (pos === 2 && onFinalLap) ? 'finalLead' : (pos === 2 ? 'lead' : 'battle');
      s += b;
    }
  }

  // Recent position swap
  const swT = d.swapTimers.get(c.id) || 0;
  if (swT > 0 && !R.sc && !R.vsc) {
    const swScore = 5.0 * (swT / SWAP_WINDOW_S) * (1 + ((n - pos) / Math.max(1, n)) * 0.5);
    if (swScore > s) why = pos === 1 ? 'leadSwap' : 'swap';
    s += swScore;
  }

  // Final lap boost (extra weight on the lead battle)
  if (s > 0 && (R.laps - c.p) < 1.0) {
    if (pos <= 2) s = s * 1.65 + 3.5;
    else s *= 1.4;
  }

  // Healthy player bias (including battles where the player is defending ahead)
  if (c.me) {
    if (s > 0) {
      const activeBoost = (why === 'battle' || why === 'lead' || why === 'finalLead' || why === 'swap' || why === 'leadSwap') ? 2.0 : 0;
      s = s * 1.35 + activeBoost;
    } else {
      s = 1.2;
    }
  } else if (inBattleWithO && o.me && s > 0) {
    s = s * 1.28 + 1.5;
  }

  return { s, why, urgent };
}

// Advance the director by dt seconds of real time; returns the id of the car to follow.
export function directShot(d, R, dt, holdCamera = false) {
  // A replay seek invalidates position changes and incident timers.
  if (R.t < d.lastT || R.t - d.lastT > 2) Object.assign(d, createDirector());
  d.lastT = R.t;
  const order = standings(R), n = order.length;
  updateTimers(d, R, order, dt);

  let best = null, bestS = 0, bestWhy = '', bestUrgent = false;
  let curS = 0, curWhy = '', curUrgent = false;
  for (let i = 0; i < n; i++) {
    const c = order[i];
    const res = scoreCar(d, R, order, i, n);
    if (c.id === d.id) { curS = res.s; curWhy = res.why; curUrgent = res.urgent; }
    if (res.s > bestS) { best = c; bestS = res.s; bestWhy = res.why; bestUrgent = res.urgent; }
  }

  d.shotT += dt;
  d.evalT += dt;
  d.dullT = curS < 2.2 ? d.dullT + dt : 0;

  const cur = R.cars[d.id];
  const lost = !cur || cur.out || cur.done;
  const clearMargin = best && best.id !== d.id && bestS > curS * CUT_MARGIN + 0.8;
  const service = bestWhy === 'pit' && bestUrgent;
  const urgentCut = best && best.id !== d.id && bestUrgent && !curUrgent &&
    d.shotT >= (service ? 0.75 : INCIDENT_MIN_SHOT) && bestS > curS * (service ? 1 : CUT_MARGIN);
  // A change of leader should not cut away from the counterattack.
  d.duelT = Math.max(0, d.duelT - dt);
  const rival = R.cars[d.duelId];
  const holdPair = !R.sc && !R.vsc && d.duelT > 0 && cur && rival && !rival.out && !rival.done &&
    cur.pitState === 'none' && rival.pitState === 'none' && Math.abs(cur.p - rival.p) * (R.base || 60) < 0.7;
  const canSwitch = lost || urgentCut || (!holdCamera && !holdPair && clearMargin && d.evalT >= EVAL_INTERVAL && (d.shotT >= MIN_SHOT || d.dullT >= STALE_SHOT));

  if (canSwitch) {
    const pick = best || order.find(c => !c.out && !c.done && c.me) || order.find(c => !c.out && !c.done) || R.cars[0];
    if (pick && pick.id !== d.id) {
      d.id = pick.id;
      d.duelId = null; d.duelT = 0;
      d.shotT = 0;
      d.dullT = 0;
      d.curWhy = best ? bestWhy : '';
    } else if (pick) {
      d.curWhy = best ? bestWhy : '';
    }
    d.evalT = 0;
  } else if (d.evalT >= EVAL_INTERVAL) {
    d.curWhy = curWhy;
    d.evalT = 0;
  }

  const focusCar = R.cars[d.id];
  d.label = shotLabel(R, order, focusCar, d.curWhy);

  const focusIds = [];
  const base = R.base || 60;
  if (focusCar) {
    focusIds.push(focusCar.id);
    const idx = order.indexOf(focusCar);
    const leader = order[idx - 1];
    if (!R.sc && !R.vsc && leader && focusCar.battlePlan?.targetId === leader.id &&
        !leader.out && !leader.done && leader.pitState === 'none' && (leader.p - focusCar.p) * base < 1.2) {
      if (d.duelId !== leader.id) {
        d.duelId = leader.id;
        d.duelT = 7;
      }
    } else if (d.duelT <= 0 || R.sc || R.vsc) d.duelId = null;
    const partner = R.cars[d.duelId];
    if (partner && !partner.out && !partner.done && partner.pitState === 'none' &&
        focusCar.pitState === 'none' && Math.abs(partner.p - focusCar.p) * base < 1.2) focusIds.push(partner.id);
    if (idx >= 0 && focusCar.pitState !== 'box') {
      for (let step = 1; step < n && focusIds.length < 4; step++) {
        for (const j of [idx - step, idx + step]) {
          if (j < 0 || j >= n || focusIds.length >= 4) continue;
          const o = order[j];
          if (o && !o.out && !o.done && (o.pitState || 'none') === 'none') {
            if (!focusIds.includes(o.id) && Math.abs((o.p - focusCar.p) * base) < 1.2) focusIds.push(o.id);
          }
        }
      }
    }
  }
  d.focusIds = focusIds;
  return d.id;
}

function shotLabel(R, order, c, why) {
  if (!c) return '';
  const pos = order.indexOf(c) + 1, name = `#${c.num} ${c.name}`;
  if (why === 'start') return `Lights out · ${name} · P${pos}`;
  if (why === 'incident') return `Trouble for ${name}`;
  if (why === 'restart') return `Safety Car restart · ${name}`;
  if (why === 'pitMerge') return `Pit exit merge · ${name}`;
  if (why === 'pit') return `Pit stop · ${name}`;
  if (R.vsc) return `Virtual Safety Car · ${name}`;
  if (R.sc) return `${R.scName || 'Safety Car'} · ${name}`;
  const ahead = order[pos - 2];
  if (ahead && (why === 'lead' || why === 'battle' || why === 'finalLead')) {
    const title = why === 'finalLead' ? 'Final lap lead battle' : why === 'lead' ? 'Battle for the lead' : `Battle for P${pos - 1}`;
    const gap = (ahead.p - c.p) * R.G?.L;
    const plan = c.battlePlan?.targetId === ahead.id ? c.battlePlan : null;
    const tactic = !plan || gap < R.L ? '' : plan.phase === 'show' ? ' · Showing the nose'
      : plan.phase === 'release' ? ' · Cutback' : plan.kind === 'link' ? ' · Setting up the next turn'
      : plan.phase === 'setup' ? ' · Setting up the exit' : ' · Attacking';
    const distance = tactic || (Number.isFinite(gap) ? (gap < R.L ? ' · Alongside' : ` · ${Math.round(gap)} m`) : '');
    return `${title} · #${ahead.num} ${ahead.name} vs ${name}${distance}`;
  }
  if (why === 'leadSwap') return `Lead change · ${name}`;
  if (why === 'swap') return `Overtake for P${pos} · ${name}`;
  return `Following ${name} · P${pos}`;
}
