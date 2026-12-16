// Post-race replay recorder, frame interpolator, incident jumper, and playback bar UI.

const REPLAY_DT = 0.10, REPLAY_MAX_FRAMES = 12000;
const wrapAngDiff = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
const fmtClock = s => { const m = Math.floor(Math.max(0, s) / 60), r = Math.floor(Math.max(0, s) % 60); return `${m}:${String(r).padStart(2, '0')}`; };

const fxTypes = new Set(['contact', 'wall', 'wheelRub', 'rub', 'interlock', 'rollImpact', 'partBreak',
  'aeroLoss', 'landing', 'lockup', 'spin', 'kerbScrape', 'debrisShatter', 'debrisHit', 'blowup']);

// Most wheel flags, surfaces and dirt values are unchanged for entire laps.
// Reuse immutable snapshots without retaining mutable simulation arrays.
function wheelValues(values, previous) {
  if (!values) return undefined;
  if (previous && values[0] === previous[0] && values[1] === previous[1]
    && values[2] === previous[2] && values[3] === previous[3]) return previous;
  return values.slice();
}

// Keep a quantized road snapshot every five simulated seconds. Adjacent
// frames share it. Full-resolution per-frame copies would dwarf the cars.
function roadSnapshot(race, previous) {
  const grid = race.trackEvolution;
  if (!grid) return null;
  if (previous && (previous.revision === grid.revision || race.t - previous.t < 5)) return previous;
  const { rows, cols, revision } = grid;
  const encode = values => Uint8Array.from(values, v => Math.round(255 * v));
  return { t: race.t, rows, cols, revision, packed: true, rubber: encode(grid.rubber), marbles: encode(grid.marbles) };
}

// Retain suspension geometry for a rewind past a repair. Most frames
// can share the full set, including the undamaged state.
function suspensionSnapshot(corners, previous) {
  if (!corners) return null;
  let result = previous;
  for (let i = 0; i < corners.length; i++) {
    const { stage, detached, tethered, collapsed, camber, toe, D, grip } = corners[i] || {};
    const old = previous?.[i];
    if (old && stage === old.stage && detached === old.detached && tethered === old.tethered &&
        collapsed === old.collapsed && camber === old.camber && toe === old.toe && D === old.D && grip === old.grip) continue;
    if (result === previous) result = previous?.slice() || [];
    result[i] = { stage, detached, tethered, collapsed, camber, toe, D, grip };
  }
  return result;
}

function damageSnapshot(slots, prev) {
  if (!slots) return null;
  const result = {};
  for (const [name, part] of Object.entries(slots)) {
    const old = prev?.[name];
    result[name] = old && old.D === part.D && old.dentVer === part.dentVer && old.loose === part.loose &&
      old.detached === part.detached && old.biasSign === part.biasSign && old.intact === part.intact
      ? old : { ...part, dents: part.dents?.map(d => ({ ...d })) };
  }
  return result;
}

function replayDrive(a, b, f) {
  if (!a || !b || a.gear !== b.gear) return a || null;
  return { ...a, rpm: a.rpm + (b.rpm - a.rpm) * f, load: a.load + (b.load - a.load) * f };
}

function wheelState(c, prev) {
  return {
    wheelSurf: wheelValues(c.wheelSurf, prev?.wheelSurf),
    wheelLock: wheelValues(c.wheelLock, prev?.wheelLock),
    wheelSpin: wheelValues(c.wheelSpin, prev?.wheelSpin),
    tireDirt: wheelValues(c.tireDirt, prev?.tireDirt),
    tireDirtKind: wheelValues(c.tireDirtKind, prev?.tireDirtKind),
    wheelGrassWear: wheelValues(c.wheelGrassWear, prev?.wheelGrassWear),
    wheelGroundZ: wheelValues(c.wheelGroundZ, prev?.wheelGroundZ),
    cornerScrape: wheelValues(c.cornerScrape, prev?.cornerScrape),
    wheelOmega: c.wheelOmega?.slice(), comp: c.comp?.slice(),
    fz: c.fz?.slice(), alpha: c.alpha?.slice(), slipPower: c.slipPower?.slice(),
  };
}

// Reconstruct passes from recorded positions on entry, not every render.
// Require a full car length on both sides of the swap, then follow both
// drivers from before the pass. Ignore pit cycles, restarts and retirements.
export function findReplayPasses(race, frames) {
  const passes = [], pairs = new Map();
  if (!race.L) return passes;
  const active = c => !c.out && !c.done && c.pitState === 'none' && !c.spinT && c.recState === 'NORMAL';
  for (const f of frames) {
    if (f.sc || f.vsc) { pairs.clear(); continue; }
    for (let i = 1; i < f.cars.length; i++) for (let j = 0; j < i; j++) {
      const a = f.cars[i], b = f.cars[j], key = i * f.cars.length + j;
      if (!active(a) || !active(b)) { pairs.delete(key); continue; }
      const gap = (a.p - b.p) * race.G.L;
      if (Math.abs(gap) < race.L) continue;
      const order = Math.sign(gap);
      if (pairs.get(key) === -order && f.t > 4) {
        const [winner, rival] = order > 0 ? [a, b] : [b, a];
        passes.push({ t: f.t, type: 'pass', carId: winner.id, pair: [winner.id, rival.id],
          label: 'Pass · #' + race.cars[winner.id].num + ' vs #' + race.cars[rival.id].num });
      }
      pairs.set(key, order);
    }
  }
  return passes;
}

export function createReplayController({ $, esc, view, getRace, setPhase, showOv, onEvents }) {
  // XOR is reversible. Keep changed RGBA texels and packed road cells (negative
  // indices) in one 8 MiB ring, plus a single working copy while playing.
  const capacity = 1 << 20;
  let changes, head = 0, cursor = 0, terrain, road, lastRoad;
  function recordScar(index, delta) {
    if (!delta) return;
    changes ??= new Int32Array(capacity * 2);
    const slot = (head++ % capacity) * 2;
    changes[slot] = index;
    changes[slot + 1] = delta;
  }
  function seekScars(R, frame) {
    if (!changes) return;
    if (!terrain && !road) {
      cursor = head;
      if (R.surfaceDeform) {
        const data = R.surfaceDeform.data.slice();
        terrain = { ...R.surfaceDeform, data, words: new Uint32Array(data.buffer), recordScar: null };
      }
      if (R.trackEvolution) {
        const pack = a => Uint8Array.from(a, v => Math.round(v * 255));
        road = { dirt: pack(R.trackEvolution.dirt), gravel: pack(R.trackEvolution.gravel) };
      }
    }
    let roadChanged = false;
    while (cursor !== frame.scarHead) {
      const slot = ((cursor < frame.scarHead ? cursor++ : --cursor) % capacity) * 2;
      const i = changes[slot], delta = changes[slot + 1];
      if (i >= 0) {
        terrain.words[i] ^= delta;
        terrain.ver++;
      } else {
        road.dirt[~i] ^= delta & 255;
        road.gravel[~i] ^= delta >> 8;
        roadChanged = true;
      }
    }
    if (road && (roadChanged || lastRoad !== frame.trackEvolution)) {
      lastRoad = frame.trackEvolution;
      road = { ...lastRoad, dirt: road.dirt, gravel: road.gravel };
    }
  }
  const effects = [];
  let nextEffect = 0, passes = [], selectedPass = null;
  function seekEffects(t, includeStart = false) {
    view.clearTrails?.();
    nextEffect = 0;
    while (nextEffect < effects.length && (includeStart ? effects[nextEffect].t < t : effects[nextEffect].t <= t)) nextEffect++;
  }
  let replay = { frames: [], incidents: [], t: 0, playing: true, spd: 1, incIdx: -1, viewR: null };

  function resetReplay() {
    changes = terrain = road = lastRoad = null;
    head = cursor = 0;
    effects.length = nextEffect = 0;
    selectedPass = null; passes = [];
    replay = { frames: [], incidents: [], t: 0, playing: true, spd: 1, incIdx: -1, viewR: null };
    const bar = $('replaybar'); if (bar) bar.hidden = true;
  }

  function captureReplayFrame(race) {
    if (!race) return;
    if (!replay.frames.length) {
      race.recordScar = recordScar;
      if (race.surfaceDeform) race.surfaceDeform.recordScar = recordScar;
    }
    if (replay.frames.length >= REPLAY_MAX_FRAMES || head - replay.frames[0]?.scarHead > capacity) {
      do { replay.frames.shift(); } while (head - replay.frames[0]?.scarHead > capacity);
      const tMin = replay.frames[0]?.t ?? 0;
      while (effects.length && effects[0].t < tMin) effects.shift();
      if (replay.incidents.length && replay.incidents[0].t < tMin) {
        replay.incidents = replay.incidents.filter(inc => inc.t >= tMin);
      }
    }
    const prev = replay.frames[replay.frames.length - 1];
    replay.frames.push({
      t: race.t,
      scarHead: head, hasTerrain: !!race.surfaceDeform,
      trackEvolution: roadSnapshot(race, prev?.trackEvolution),
      debris: (race.debris || []).map((d, i) => {
        const old = prev?.debris[i];
        if (old?.id === d.id && old.settled && d.settled && old.x === d.x && old.y === d.y && old.shattered === d.shattered) return old;
        return { id: d.id, carKind: d.carKind, slot: d.slot, variantId: d.variantId, c1: d.c1, c2: d.c2,
          debrisKind: d.debrisKind, debrisClass: d.debrisClass, shattered: d.shattered, settled: d.settled,
          x: d.x, y: d.y, z: d.z, s: d.s, d: d.d, theta: d.theta, rx: d.rx, rz: d.rz };
      }),
      spills: (race.spills || []).map((s, i) => {
        const old = prev?.spills[i];
        if (old?.id === s.id && old.depositVer === s.depositVer && old.peak === s.peak) return old;
        const { bins, ...patch } = s;
        return patch;
      }),
      sc: race.sc || 0,
      vsc: race.vsc || 0,
      localYellows: race.localYellows?.map(({ s, r, lenHalf, source }) => ({ s, r, lenHalf, source })),
      scPhase: race.scPhase || '',
      scCar: race.scCar ? { x: race.scCar.x, y: race.scCar.y, z: race.scCar.z || 0, s: race.scCar.s, d: race.scCar.d, theta: race.scCar.theta, pitch: race.scCar.pitch || 0, roll: race.scCar.roll || 0, v: race.scCar.v || 0, braking: !!race.scCar.braking, pitting: !!race.scCar.pitting, standby: !!race.scCar.standby, str: race.scCar.in?.str || 0 } : null,
      trucks: (race.trucks || []).map(tr => ({
        id: tr.id, s: tr.s, d: tr.d, x: tr.x, y: tr.y, theta: tr.theta, pitch: tr.pitch || 0, roll: tr.roll || 0,
        state: tr.state, crewProg: tr.crewProg || 0, hooked: !!tr.hooked, targetCarId: tr.targetCarId, counterFlow: !!tr.counterFlow,
        boomX: tr.boomX, boomY: tr.boomY, attachX: tr.attachX, attachY: tr.attachY,
        cableLen: tr.cableLen || 0, cableDist: tr.cableDist || 0, cableTension: tr.cableTension || 0,
        v: tr.v || 0, towLoad: tr.towLoad || 0, in: { str: tr.in?.str || 0, thr: tr.in?.thr || 0, brk: tr.in?.brk || 0 },
      })),
      marshalPosts: (race.marshalPosts || []).map(p => ({
        id: p.id, s: p.s, d: p.d, x: p.x, y: p.y, a: p.a, flag: p.flag,
        marshals: p.marshals.map(m => ({ id: m.id, x: m.x, y: m.y, s: m.s, d: m.d, theta: m.theta, state: m.state, flag: m.flag, stride: m.stride || 0 })),
      })),
      cars: race.cars.map((c, i) => ({
        id: c.id, p: c.p, s: c.s, d: c.d, x: c.x, y: c.y, z: c.z || 0,
        theta: c.theta, yaw: c.yaw || 0, pitch: c.pitch || 0, roll: c.roll || 0,
        v: c.v || 0, braking: !!c.braking, energy: c.energy, boost: c.boost || '', fire: c.fire || 0,
        done: !!c.done, ghost: !!c.ghost, laps: c.laps, lastLap: c.lastLap, mode: c.mode, stops: c.stops, wear: c.wear, tireTemp: c.tireTemp,
        intent: c.intent, rec: c.rec, recState: c.recState, spinT: c.spinT, vx: c.vx, vy: c.vy,
        omega: c.omega, wheels: wheelState(c, prev?.cars[i]?.wheels),
        jolt: c.jolt || 0, isAirborne: !!c.isAirborne,
        out: !!c.out, pitT: c.pitT || 0, pitState: c.pitState || 'none',
        str: c.in?.str || 0, thr: c.in?.thr || 0, brk: c.in?.brk || 0,
        frontAeroLoss: c.frontAeroLoss || 0, rearAeroLoss: c.rearAeroLoss || 0, damage: c.damage || 0,
        slotDmg: damageSnapshot(c.slotDmg, prev?.cars[i]?.slotDmg),
        surface: c.surface, pitReq: c.pitReq,
        drivetrain: c.drivetrain ? { ...c.drivetrain } : null,
        tireState: c.tireState?.map(({ flatSpot, temp, wear }) => ({ flatSpot, temp, wear })),
        battlePlan: c.battlePlan ? { kind: c.battlePlan.kind, phase: c.battlePlan.phase, targetId: c.battlePlan.targetId } : null,
        sendItT: c.sendItT, sendItCool: c.sendItCool,
        cornerDmg: suspensionSnapshot(c.cornerDmg, prev?.cars[i]?.cornerDmg),
      })),
    });
  }

  function recordReplayStep(race, evs) {
    if (!race) return;
    if (!replay.frames.length || race.state === 'done' || race.t - replay.frames[replay.frames.length - 1].t >= REPLAY_DT) {
      captureReplayFrame(race);
    }
    if (!evs || !evs.length) return;
    for (const e of evs) {
      if (fxTypes.has(e.type)) {
        // Keep the impact point and impulse, never references to live cars.
        const { a, b, c, launched, deb, ...data } = e;
        effects.push({ t: race.t, data, a: a?.id, b: b?.id, c: c?.id });
      }
      let type = '', carId = 0, label = '';
      if (e.type === 'contact' && (e.sev || 0) > 0.35) { type = 'crash'; carId = e.b?.id ?? e.a?.id ?? 0; label = `Contact: #${e.a?.num ?? ''} & #${e.b?.num ?? ''}`; }
      else if (e.type === 'wall' && (e.imp || 0) > 0.35) { type = 'crash'; carId = e.c?.id ?? 0; label = `Wall hit: #${e.c?.num ?? ''} ${e.c?.name ?? ''}`; }
      else if (e.type === 'rollImpact') { type = 'crash'; carId = e.c?.id ?? 0; label = `Rollover: #${e.c?.num ?? ''} ${e.c?.name ?? ''}`; }
      else if (e.type === 'interlock' && e.launched) { const lc = e.c || e.launched; type = 'crash'; carId = lc?.id ?? 0; label = `Wheel launch: #${lc?.num ?? ''} ${lc?.name ?? ''}`; }
      else if (e.type === 'partBreak') { type = 'crash'; carId = e.c?.id ?? 0; label = `Part break (${e.part}): #${e.c?.num ?? ''}`; }
      else if (e.type === 'dnf') { type = 'crash'; carId = e.c?.id ?? 0; label = `DNF (${e.why}): #${e.c?.num ?? ''} ${e.c?.name ?? ''}`; }
      else if (e.type === 'spin') { type = 'spin'; carId = e.c.id; label = `Spin: #${e.c.num} ${e.c.name}`; }
      else if (e.type === 'sc') { type = 'sc'; carId = 0; label = 'Safety Car deployed'; }
      else continue;
      const dup = replay.incidents.some(inc => inc.carId === carId && Math.abs(inc.t - race.t) < 1.8 && inc.type === type);
      if (!dup) replay.incidents.push({ t: race.t, carId, type, label });
    }
  }

  function buildReplayState(t) {
    const R = getRace();
    const frames = replay.frames;
    if (!frames.length || !R) return R;
    const tEnd = frames[frames.length - 1].t;
    const tc = Math.max(frames[0].t, Math.min(tEnd, t));
    let hi = frames.length - 1, lo = tc === tEnd ? hi : 0;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= tc) lo = mid; else hi = mid;
    }
    const f0 = frames[lo], f1 = frames[hi];
    seekScars(R, f0);
    const a = f1.t > f0.t ? (tc - f0.t) / (f1.t - f0.t) : 0;
    const L = R.G.L;
    const cars = f0.cars.map((c0, idx) => {
      const c1 = f1.cars[idx] || c0;
      const base = R.cars[idx] || {};
      let ds = c1.s - c0.s;
      if (ds < -L * 0.5) ds += L; else if (ds > L * 0.5) ds -= L;
      const jump = Math.hypot(c1.x - c0.x, c1.y - c0.y) > 45;
      const k = jump ? 0 : a;
      return {
        ...base,
        done: c0.done, ghost: c0.ghost, laps: c0.laps, lastLap: c0.lastLap, mode: c0.mode, stops: c0.stops, wear: c0.wear, tireTemp: c0.tireTemp,
        intent: c0.intent, rec: c0.rec, recState: c0.recState, spinT: c0.spinT, vx: c0.vx, vy: c0.vy,
        omega: c0.omega, ...c0.wheels,
        jolt: c0.jolt + (c1.jolt - c0.jolt) * k, isAirborne: c0.isAirborne,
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
        braking: c0.braking, energy: c0.energy, boost: c0.boost, fire: c0.fire, out: c0.out,
        pitT: c0.pitT, pitState: c0.pitState,
        in: { str: c0.str + (c1.str - c0.str) * k, thr: c0.thr, brk: c0.brk },
        frontAeroLoss: c0.frontAeroLoss, rearAeroLoss: c0.rearAeroLoss, damage: c0.damage,
        slotDmg: c0.slotDmg || null,
        surface: c0.surface, pitReq: c0.pitReq,
        drivetrain: replayDrive(c0.drivetrain, c1.drivetrain, k),
        tireState: c0.tireState, battlePlan: c0.battlePlan,
        sendItT: c0.sendItT, sendItCool: c0.sendItCool,
        cornerDmg: c0.cornerDmg,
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
    const debris = f0.debris.map((d, i) => {
      if (d.settled || !Number.isFinite(d.theta) || !a) return d;
      const next = f1.debris[i]?.id === d.id ? f1.debris[i] : f1.debris.find(o => o.id === d.id);
      if (!next) return d;
      const ds = next.s - d.s;
      return { ...d, x: d.x + (next.x - d.x) * a, y: d.y + (next.y - d.y) * a, z: d.z + (next.z - d.z) * a,
        s: (d.s + (ds - Math.round(ds / L) * L) * a + L) % L, d: d.d + (next.d - d.d) * a,
        theta: d.theta + wrapAngDiff(d.theta, next.theta) * a, rx: d.rx + (next.rx - d.rx) * a, rz: d.rz + (next.rz - d.rz) * a };
    });
    // standings() needs the frame's car objects, in classification order.
    const order = (R.order || []).map(c => cars[c.id]).filter(c => c.done);
    return { ...R, order, leaderDone: order.length > 0, t: tc, sc: f0.sc, vsc: f0.vsc || 0, localYellows: f0.localYellows, scPhase: f0.scPhase, scCar,
      surfaceDeform: f0.hasTerrain ? terrain || R.surfaceDeform : null,
      trackEvolution: f0.trackEvolution && (road || f0.trackEvolution), debris, spills: f0.spills, trucks: f0.trucks, marshalPosts: f0.marshalPosts || [], cars };
  }

  function updateReplayUI() {
    const frames = replay.frames;
    if (!frames.length) return;
    const tStart = frames[0].t;
    const tEnd = frames[frames.length - 1].t;
    const span = Math.max(0.01, tEnd - tStart);
    const lbl = $('rep-label');
    const label = focusedIncident()?.label || 'Full race replay';
    if (lbl && lbl.textContent !== label) lbl.textContent = label;
    const rngEl = $('rep-range');
    if (rngEl) rngEl.value = String(Math.round(((replay.t - tStart) / span) * 1000));
    const tmEl = $('rep-time');
    if (tmEl) tmEl.textContent = `${fmtClock(replay.t)} / ${fmtClock(tEnd)}`;
    const plEl = $('rep-play');
    if (plEl) plEl.textContent = replay.playing ? 'Pause' : 'Play';
    const spEl = $('rep-spd');
    if (spEl) spEl.textContent = replay.spd + '×';
  }

  // Keep a selected incident in shot through the impact, even with TV enabled.
  function focusedIncident() {
    if (selectedPass && replay.t >= selectedPass.t - 6 && replay.t <= selectedPass.t + 3) return selectedPass;
    const inc = replay.incidents[replay.incIdx];
    return inc && replay.t >= inc.t - 2.5 && replay.t <= inc.t + 2 ? inc : null;
  }

  function nextPass() {
    if (!passes.length) return;
    const start = selectedPass ? passes.indexOf(selectedPass) + 1 : 0;
    selectedPass = passes.find((p, i) => i >= start && p.t > replay.t) || passes[0];
    replay.incIdx = -1;
    replay.t = Math.max(replay.frames[0].t, selectedPass.t - 6);
    seekEffects(replay.t, true);
    replay.playing = true;
    view.setFocusGroup?.(selectedPass.pair);
    view.cutTo(selectedPass.carId);
    view.setFollow(true);
    updateReplayUI();
  }

  function jumpToIncident(idx) {
    if (!replay.incidents.length) return;
    selectedPass = null;
    view.setFocusGroup?.([]);
    const n = replay.incidents.length;
    replay.incIdx = ((idx % n) + n) % n;
    const inc = replay.incidents[replay.incIdx];
    const tStart = replay.frames[0]?.t ?? 0;
    replay.t = Math.max(tStart, inc.t - 2.5);
    seekEffects(replay.t, true);
    replay.playing = true;
    if (Number.isFinite(inc.carId)) { view.cutTo(inc.carId); view.setFollow(true); }
    updateReplayUI();
  }

  function enterReplay() {
    if (!replay.frames.length) return;
    selectedPass = null;
    passes = findReplayPasses(getRace(), replay.frames);
    const passButton = $('rep-pass');
    if (passButton) passButton.disabled = !passes.length;
    setPhase('replay');
    showOv(null);
    const bar = $('replaybar'); if (bar) bar.hidden = false;
    const pins = $('rep-pins');
    const tStart = replay.frames[0].t;
    const tEnd = replay.frames[replay.frames.length - 1].t;
    const span = Math.max(0.01, tEnd - tStart);
    replay.incidents = replay.incidents.filter(inc => inc.t >= tStart && inc.t <= tEnd);
    if (pins) {
      pins.innerHTML = replay.incidents.map((inc, i) =>
        `<button class="rep-pin ${inc.type}" data-inc="${i}" style="left:${Math.min(100, Math.max(0, ((inc.t - tStart) / span) * 100)).toFixed(1)}%" title="${esc(inc.label)} (${fmtClock(inc.t)})"></button>`
      ).join('');
    }
    if (replay.incidents.length) jumpToIncident(0);
    else { replay.t = tStart; seekEffects(tStart, true); replay.playing = true; updateReplayUI(); }
  }

  function exitReplay() {
    const bar = $('replaybar'); if (bar) bar.hidden = true;
    view.setFocusGroup?.([]);
    setPhase('done');
    showOv('res');
  }

  function tick(rawDt) {
    if (!replay.frames.length) return null;
    const tEnd = replay.frames[replay.frames.length - 1].t;
    const advancing = replay.playing && rawDt > 0;
    if (advancing) {
      replay.t += rawDt * replay.spd;
      if (replay.t >= tEnd) { replay.t = tEnd; replay.playing = false; }
    }
    if (selectedPass && replay.t > selectedPass.t + 3) {
      selectedPass = null;
      view.setFocusGroup?.([]);
    }
    replay.viewR = buildReplayState(replay.t);
    if (advancing && effects[nextEffect]?.t <= replay.t) {
      const batch = [], cars = replay.viewR.cars;
      do {
        const e = effects[nextEffect++];
        batch.push({ ...e.data, a: cars[e.a], b: cars[e.b], c: cars[e.c] });
      } while (effects[nextEffect]?.t <= replay.t);
      onEvents?.(batch, replay.viewR);
    }
    updateReplayUI();
    return replay.viewR;
  }

  function togglePlay() { replay.playing = !replay.playing; updateReplayUI(); }
  function cycleSpeed() { const spds = [0.5, 1, 2, 4]; replay.spd = spds[(spds.indexOf(replay.spd) + 1) % spds.length]; updateReplayUI(); }
  function scrub(norm) {
    if (!replay.frames.length) return;
    const tStart = replay.frames[0].t;
    const tEnd = replay.frames[replay.frames.length - 1].t;
    selectedPass = null; replay.incIdx = -1;
    view.setFocusGroup?.([]);
    replay.t = tStart + norm * (tEnd - tStart);
    seekEffects(replay.t);
    replay.playing = false;
    updateReplayUI();
  }

  return {
    reset: resetReplay,
    recordStep: recordReplayStep,
    enter: enterReplay,
    exit: exitReplay,
    tick,
    togglePlay,
    cycleSpeed,
    scrub,
    prevIncident: () => jumpToIncident(replay.incIdx - 1),
    nextIncident: () => jumpToIncident(replay.incIdx + 1),
    jumpToIncident,
    nextPass,
    focusedIncident,
    getViewRace: () => replay.viewR,
    getSpeed: () => replay.spd,
    getSummary: () => ({ frames: replay.frames.length, incidents: replay.incidents }),
  };
}
