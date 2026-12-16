// One radio call authorizes one opportunity. Timers use simulation time.
export function mayAttack(R, c) {
  if (R.state !== 'racing' || R.sc || R.vsc || c.out || c.done || c.ghost ||
      c.pitState !== 'none' || c.pitReq || c.spinT > 0 || c.recState !== 'NORMAL' ||
      c.puncture > 0 || c.offTrack || c.v < 5) return false;
  const length = R.G.L;
  return !R.localYellows?.some(zone => {
    let ds = zone.s - c.s;
    ds -= Math.round(ds / length) * length;
    return ds > -zone.r * 0.5 && ds < zone.r;
  });
}

export function callAttack(R) {
  const c = R.cars[0];
  if (c.sendItT > 0 || c.sendItCool > 0 || !mayAttack(R, c)) return false;
  c.sendItT = 20;
  c.sendItCommitted = false;
  c.think = 0;
  return true;
}

export function advanceCall(R, c, h, ev) {
  if (c.sendItCool > 0) c.sendItCool = Math.max(0, c.sendItCool - h);
  if (!(c.sendItT > 0)) return;
  c.sendItT -= h;
  const safe = mayAttack(R, c);
  if (safe && c.sendItT > 0 && !c.sendItCommitted) return;
  const reason = !safe ? 'cancelled' : c.sendItCommitted ? 'committed' : 'expired';
  ev.push({ type: 'attackCall', c, reason });
  c.sendItT = 0;
  c.sendItCool = reason === 'committed' ? 25 : 0;
  c.sendItCommitted = false;
}
