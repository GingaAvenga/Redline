import { OSM_TRACKS } from './osm-data.js';

// Circuits. Road and street layouts are hand-traced approximations of the real circuits
// (control points smoothed with a Catmull-Rom spline); ovals are generated from their proportions.
// base: lap time in game seconds; wear/crash: multipliers; pit: pit-lane time loss in seconds.
// corner: share of lap time decided by corner speed (vs straight speed); the speed profile is calibrated to it.

export const TRACKS = {
  riverside: { corner: 0.6, n: 'New Castle Motorsports Park', loc: 'Indiana, USA', type: 'kart', base: 10, wear: 1, crash: 1.2, pit: 3,
    cp: [[300,420],[500,420],[560,400],[570,360],[530,340],[480,350],[440,320],[460,280],[520,270],[580,250],[600,200],[560,160],[480,170],[420,200],[360,180],[300,140],[240,160],[230,220],[280,250],[300,290],[260,320],[220,360],[240,400]] },
  hillcrest: { corner: 0.62, n: 'South Garda Karting', loc: 'Lonato, Italy', type: 'kart', base: 11, wear: 1.1, crash: 1.2, pit: 3,
    cp: [[350,450],[550,450],[620,420],[630,360],[580,330],[600,280],[650,250],[640,190],[580,170],[520,200],[470,260],[420,250],[400,190],[340,160],[270,180],[250,240],[300,290],[260,340],[200,360],[210,420],[270,450]] },
  monza: { corner: 0.33, n: 'Monza', loc: 'Italy', type: 'road', base: 13, wear: .8, crash: 1, pit: 3,
    cp: [[400,520],[650,520],[720,515],[740,500],[755,512],[775,500],[840,470],[880,400],[880,320],[875,280],[862,268],[870,250],[860,200],[830,170],[790,165],[760,180],[700,220],[640,260],[600,275],[585,262],[565,280],[540,285],[400,330],[250,370],[170,400],[130,440],[140,490],[190,515],[280,520]] },
  silverstone: { corner: 0.5, n: 'Silverstone', loc: 'United Kingdom', type: 'road', base: 14, wear: 1.1, crash: 1, pit: 3,
    cp: [[560,500],[480,500],[420,490],[380,470],[362,445],[378,420],[410,405],[402,378],[372,378],[340,365],[300,330],[255,285],[220,250],[195,235],[170,250],[160,280],[140,300],[115,290],[100,260],[105,220],[120,170],[150,130],[190,115],[215,90],[250,85],[270,105],[300,100],[340,110],[450,220],[560,330],[600,370],[610,400],[600,430],[625,450],[640,480],[620,500]] },
  spa: { corner: 0.47, n: 'Spa-Francorchamps', loc: 'Belgium', type: 'road', base: 16, wear: 1, crash: 1.1, pit: 3,
    cp: [[230,220],[280,170],[330,125],[350,103],[372,103],[378,125],[350,160],[322,195],[305,225],[318,252],[348,256],[380,240],[520,200],[655,160],[695,150],[708,172],[690,192],[712,212],[720,245],[695,268],[655,268],[622,292],[585,330],[575,378],[598,410],[633,422],[645,458],[622,500],[580,512],[460,490],[340,452],[245,395],[195,335],[186,300],[203,286],[192,266],[205,245]] },
  monaco: { corner: 0.74, n: 'Monaco', loc: 'Monaco', type: 'street', base: 12, wear: .7, crash: 1.8, pit: 3.5,
    cp: [[300,400],[390,395],[425,375],[430,345],[480,290],[530,245],[565,232],[600,240],[615,265],[625,295],[650,310],[668,335],[650,352],[628,345],[640,375],[690,395],[780,405],[860,395],[880,415],[860,435],[800,445],[700,450],[640,470],[600,460],[560,475],[520,470],[480,480],[440,470],[400,480],[350,470],[300,460],[270,430]] },
  suzuka: { corner: 0.57, n: 'Suzuka', loc: 'Japan', type: 'road', base: 14, wear: 1.15, crash: 1, pit: 3,
    cp: [[200,420],[200,300],[205,220],[220,170],[255,140],[300,150],[330,180],[370,175],[400,150],[440,150],[470,175],[490,215],[505,250],[500,290],[500,330],[500,380],[495,430],[510,460],[540,455],[600,430],[700,420],[770,410],[800,380],[790,345],[760,333],[650,330],[500,330],[380,330],[320,345],[290,380],[280,420],[262,440],[270,462],[232,470],[205,455]] },
  lemans: { corner: 0.28, n: 'Circuit de la Sarthe', loc: 'Le Mans, France', type: 'road', base: 22, wear: .9, crash: 1, pit: 4,
    cp: [[150,260],[150,180],[160,130],[175,110],[200,100],[230,115],[250,140],[275,150],[420,240],[480,280],[495,275],[510,295],[600,350],[660,390],[675,385],[690,405],[800,470],[860,510],[850,535],[800,540],[650,520],[540,510],[520,520],[505,545],[480,560],[455,545],[420,500],[360,460],[330,430],[310,440],[280,410],[260,390],[220,370],[180,340],[165,320],[158,305],[170,295],[155,285]] },
  sebring: { corner: 0.5, n: 'Sebring', loc: 'Florida, USA', type: 'road', base: 15, wear: 1.25, crash: 1.1, pit: 3,
    cp: [[300,480],[500,480],[560,460],[580,420],[540,380],[560,350],[620,330],[660,290],[640,250],[600,240],[560,200],[520,170],[440,160],[420,120],[380,100],[200,100],[140,130],[110,200],[120,300],[160,400],[220,460]] },
  daytonarc: { corner: 0.32, n: 'Daytona Road Course', loc: 'Florida, USA', type: 'road', base: 15, wear: 1, crash: 1.2, pit: 3,
    cp: [[520,515],[640,492],[700,478],[740,450],[735,410],[690,395],[640,400],[610,375],[630,345],[690,340],[760,330],[820,300],[870,250],[900,190],[860,140],[750,120],[600,120],[560,120],[545,135],[525,135],[510,120],[400,120],[250,120],[140,150],[75,250],[90,380],[160,460],[260,492],[400,512]] },
  longbeach: { corner: 0.58, n: 'Long Beach', loc: 'California, USA', type: 'street', base: 12, wear: .9, crash: 1.5, pit: 3.5,
    cp: [[200,450],[400,470],[600,450],[720,400],[730,360],[700,340],[640,340],[600,320],[600,250],[560,230],[480,230],[460,200],[400,190],[380,230],[300,240],[260,270],[240,320],[200,330],[150,360],[130,400],[150,430]] },
  roadamerica: { corner: 0.4, n: 'Road America', loc: 'Wisconsin, USA', type: 'road', base: 16, wear: 1, crash: 1, pit: 3,
    cp: [[700,500],[705,350],[710,220],[690,190],[650,195],[560,220],[480,240],[450,230],[440,190],[380,150],[260,120],[220,130],[215,165],[260,200],[300,230],[290,260],[250,270],[220,300],[200,350],[210,400],[250,420],[320,430],[420,460],[480,470],[500,500],[540,520],[600,525],[650,520]] },
  indy: { corner: 0.1, n: 'Indianapolis', loc: 'Indiana, USA', type: 'oval', base: 9, wear: .8, crash: 1.2, pit: 2.5, gen: [.3125, .0625, .16, 0] },
  iowa: { corner: 0.2, n: 'Iowa Speedway', loc: 'Iowa, USA', type: 'oval', base: 7, wear: 1.2, crash: 1.3, pit: 2.5, gen: [.12, 0, .16, .03] },
  bristol: { corner: 0.38, n: 'Bristol', loc: 'Tennessee, USA', type: 'oval', base: 6, wear: 1.3, crash: 1.6, pit: 2.5, gen: [.12, 0, .13, 0] },
  martinsville: { corner: 0.48, n: 'Martinsville', loc: 'Virginia, USA', type: 'oval', base: 7, wear: 1.2, crash: 1.5, pit: 2.5, gen: [.28, 0, .06, 0] },
  daytona: { corner: 0.05, n: 'Daytona', loc: 'Florida, USA', type: 'oval', draft: 2.2, base: 10, wear: .9, crash: 1.8, pit: 2.5, gen: [.55, 0, .38, .07] },
  talladega: { corner: 0.03, n: 'Talladega', loc: 'Alabama, USA', type: 'oval', draft: 2.6, base: 11, wear: .85, crash: 2.2, pit: 2.5, gen: [.65, 0, .4, .07] },
};
for (const [id, t] of Object.entries(TRACKS)) {
  t.id = id;
  if (OSM_TRACKS[id]) {
    t.pts = OSM_TRACKS[id].pts;
    t.env = OSM_TRACKS[id].env;
  }
}

// Centripetal Catmull-Rom: follows tight chicanes without looping or overshooting.
function catmull(cp, seg) {
  const out = [], n = cp.length;
  const lerp = (p, q, a, b, t) => { const f = (t - a) / (b - a); return [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]; };
  const knot = (p, q) => Math.max(1e-4, Math.hypot(q[0] - p[0], q[1] - p[1]) ** .5);
  for (let i = 0; i < n; i++) {
    const p0 = cp[(i - 1 + n) % n], p1 = cp[i], p2 = cp[(i + 1) % n], p3 = cp[(i + 2) % n];
    const t0 = 0, t1 = t0 + knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3);
    for (let j = 0; j < seg; j++) {
      const t = t1 + (t2 - t1) * j / seg;
      const a1 = lerp(p0, p1, t0, t1, t), a2 = lerp(p1, p2, t1, t2, t), a3 = lerp(p2, p3, t2, t3, t);
      const b1 = lerp(a1, a2, t0, t2, t), b2 = lerp(a2, a3, t1, t3, t);
      out.push(lerp(b1, b2, t1, t2, t));
    }
  }
  return out;
}

// Rounded-rectangle oval, counter-clockwise from the middle of the front stretch.
// w: half straight length, h: half short-chute length, r: corner radius, b: tri-oval bulge
function oval(w, h, r, b) {
  const pts = [], step = .012, H = Math.PI / 2;
  const seg = (x0, y0, x1, y1) => { const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step)); for (let i = 0; i < n; i++) { const t = i / n; pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]); } };
  const arc = (cx, cy, a0, a1) => { const n = Math.max(4, Math.ceil(Math.abs(a1 - a0) * r / step)); for (let i = 0; i < n; i++) { const a = a0 + (a1 - a0) * i / n; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } };
  seg(0, h + r + b, w, h + r);
  arc(w, h, H, 0);
  if (h > 0) seg(w + r, h, w + r, -h);
  arc(w, -h, 0, -H);
  seg(w, -h - r, -w, -h - r);
  arc(-w, -h, -H, -2 * H);
  if (h > 0) seg(-w - r, -h, -w - r, h);
  arc(-w, h, -2 * H, -3 * H);
  seg(-w, h + r, 0, h + r + b);
  return pts;
}

const cache = {};
export function trackPoints(t) {
  return cache[t.id] || (cache[t.id] = t.pts || (t.gen ? oval(...t.gen) : catmull(t.cp, 16)));
}
