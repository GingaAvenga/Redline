// A fixed post with a panning lens. Track progress stays unwrapped across the line.
import { pose } from './geometry.js';

export function tracksideShot(previous, R, car) {
  const G = R.G;
  const travel = car.p * G.L;
  if (previous && previous.id === car.id && R.t >= previous.t &&
      travel >= previous.from - R.L * 2 && travel < previous.until) return previous;
  const speed = Math.max(8, car.v);
  const near = Math.max(3 * R.L, speed * 0.6);
  let ahead = Math.min(G.L * 0.09, Math.max(5 * R.L, speed * 1.65));
  const heading = pose(G, car.s, 0).a;
  // Do not look through the inside of a tight bend or over the crest of an overpass.
  for (let i = 1; i <= 12; i++) {
    const dist = ahead * i / 12;
    if (Math.cos(pose(G, car.s + dist, 0).a - heading) < 0.48) {
      ahead = Math.min(ahead, Math.max(near * 0.65, dist * 0.7));
      break;
    }
  }
  const s = (car.s + ahead) % G.L;
  const bend = Math.sin(pose(G, s + R.L, 0).a - heading);
  const side = Math.abs(bend) > 0.1 ? -Math.sign(bend) : -(G.pitSide || 1);
  const d = side * (G.hw + (R.street ? 0 : 1.5));
  const height = Math.max(3, Math.min(10, R.L * (R.street ? 2 : 1.4) + Math.abs(bend) * 2));
  return { id: car.id, t: R.t, from: travel, until: travel + ahead + near, s, d, height };
}
