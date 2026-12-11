import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as geometryMod from '../js/geometry.js';

globalThis.document = {
  createElement() {
    const grad = { addColorStop() {} };
    return {
      width: 128, height: 128,
      getContext: () => ({
        createRadialGradient: () => grad, createLinearGradient: () => grad,
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {}, fillRect() {}, beginPath() {}, moveTo() {}, quadraticCurveTo() {},
        stroke() {}, save() {}, restore() {}, translate() {}, rotate() {}, ellipse() {}, fill() {},
      }),
    };
  },
};

function createThreeMock() {
  class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s) { this.x = this.y = this.z = s; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    normalize() { const l = Math.hypot(this.x, this.y, this.z) || 1; this.x /= l; this.y /= l; this.z /= l; return this; }
  }
  class Vector4 { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } }
  class Matrix4 { constructor() { this.elements = new Float32Array(16); } makeScale() { return this; } }
  class Euler { constructor() { this.x = 0; this.y = 0; this.z = 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
  class Color {
    constructor(c = 0xffffff) { this.set(c); }
    set(c) {
      if (typeof c === 'number') { this.r = ((c >> 16) & 255) / 255; this.g = ((c >> 8) & 255) / 255; this.b = (c & 255) / 255; }
      else { this.r = this.g = this.b = 1; }
      return this;
    }
    setHex(h) { return this.set(h); }
  }
  class BufferAttribute { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.needsUpdate = false; } setUsage() { return this; } }
  class InstancedBufferAttribute extends BufferAttribute {}
  class BufferGeometry {
    constructor() { this.attributes = {}; this.userData = {}; }
    setAttribute(n, a) { this.attributes[n] = a; return this; }
    setIndex(i) { this.index = i; return this; }
    setDrawRange() {}
    rotateX() { return this; }
    clone() { return new BufferGeometry(); }
  }
  class PlaneGeometry extends BufferGeometry {}
  class CircleGeometry extends BufferGeometry {}
  class RingGeometry extends BufferGeometry {}
  class BoxGeometry extends BufferGeometry {}
  class Material { constructor(o = {}) { Object.assign(this, o); } }
  class MeshBasicMaterial extends Material {}
  class MeshStandardMaterial extends Material {}
  class ShaderMaterial extends Material {}
  class Object3D {
    constructor() { this.children = []; this.position = new Vector3(); this.rotation = new Euler(); this.scale = new Vector3(1, 1, 1); this.matrix = new Matrix4(); }
    add(...a) { this.children.push(...a); return this; }
    remove() {}
    lookAt() {}
    updateMatrix() {}
  }
  class Group extends Object3D {}
  class Mesh extends Object3D { constructor(g, m) { super(); this.geometry = g; this.material = m; } }
  class InstancedMesh extends Mesh {
    constructor(g, m, c) { super(g, m); this.count = c; this.instanceMatrix = { needsUpdate: false }; this.instanceColor = { needsUpdate: false }; }
    setMatrixAt() {}
    setColorAt() {}
  }
  class PointLight extends Object3D { constructor(c, i = 0, d = 10) { super(); this.color = c; this.intensity = i; this.distance = d; } }
  class CanvasTexture { constructor(img) { this.image = img; this.userData = {}; } }
  return {
    Vector2, Vector3, Vector4, Matrix4, Euler, Color,
    BufferAttribute, InstancedBufferAttribute, BufferGeometry,
    PlaneGeometry, CircleGeometry, RingGeometry, BoxGeometry,
    MeshBasicMaterial, MeshStandardMaterial, ShaderMaterial,
    Object3D, Group, Mesh, InstancedMesh, PointLight, CanvasTexture,
    DoubleSide: 2, AdditiveBlending: 2, NormalBlending: 1,
    ClampToEdgeWrapping: 2, RepeatWrapping: 1, SRGBColorSpace: 'srgb', DynamicDrawUsage: 35048,
  };
}

function loadRenderFx(THREE) {
  let src = readFileSync(new URL('../js/render-fx.js', import.meta.url), 'utf8')
    .replace(/^import\s+\*\s+as\s+THREE\s+from\s+['"]three['"];\s*$/gm, '')
    .replace(/^import\s+\{([^}]+)\}\s+from\s+['"]\.\/geometry\.js['"];\s*$/gm, 'const {$1} = __geo;')
    .replace(/^import\s+\{([^}]+)\}\s+from\s+['"]\.\/track3d-math\.js['"];\s*$/gm, 'const {$1} = __t3d;')
    .replace(/^import\s+\{([^}]+)\}\s+from\s+['"]\.\/cars3d\.js['"];\s*$/gm, 'const {$1} = __cars3d;')
    .replace(/^export\s+function\s+createFxSystem/gm, 'function createFxSystem');
  const __cars3d = { getDebrisGeometry: () => new THREE.BoxGeometry(), buildDebrisPartMesh: () => new THREE.Group() };
  const __t3d = { computeImpactShake: () => 0 };
  return new Function('THREE', '__geo', '__t3d', '__cars3d', `${src}\nreturn { createFxSystem };`)(THREE, geometryMod, __t3d, __cars3d);
}

const THREE = createThreeMock();
const { createFxSystem } = loadRenderFx(THREE);

function makeFx(scale = 1) {
  const scene = new THREE.Group();
  const G = { L: 1000, hw: 6, bounds: [-200, -200, 200, 200] };
  const carMeshes = new Map();
  const fx = createFxSystem(scene, {
    getG: () => G,
    getScale: () => scale,
    toWorld: (x, y) => ({ x: x * scale, y: 0, z: y * scale }),
    carWorldPose: c => ({ x: c.x, y: c.y, a: c.theta || 0 }),
    getCarMeshes: () => carMeshes,
  });
  return { fx, G };
}

// 1. Mass conservation, smooth radius growth, and thermal buoyancy (hot > cool dust)
{
  const { fx } = makeFx(1);
  fx.setWind(0, 0);
  const R = { L: 4.8, W: 2.0, veh: { mass: 800, ClA: 2.8, lf: 1.5, lr: 1.5, trackW: 1.6 }, cars: [], spills: [], debris: [] };
  fx.emit(0, 0, 0, -8, 0, 0.20, 0xf2f4f7, 1.0, 'tire', 0, { heat: 0.95, mass: 1.0 });
  fx.emit(0, 5, 0, -8, 0, 0.20, 0x9b8669, 1.0, 'dust', 0, { heat: 0.12, mass: 1.0 });
  fx.update(R, 0.02);
  const st0 = fx.getVolStats();
  const rStart = st0.r[0], dStart = st0.dens[0];
  for (let i = 0; i < 60; i++) fx.update(R, 0.025);
  const st1 = fx.getVolStats();
  assert.ok(st1.r[0] > rStart * 2.5, `smoke radius must billow aggressively (${rStart} -> ${st1.r[0]})`);
  assert.ok(st1.dens[0] < dStart * 0.85 && st1.dens[0] > 0.15, `long plateau must hold airy haze while expanding (${dStart} -> ${st1.dens[0]})`);
  assert.ok(st1.y[0] > st1.y[1], `hot tire smoke (y=${st1.y[0]}) must rise faster than cool dust (y=${st1.y[1]})`);
  console.log('PASS: 1. Physical growth, mass conservation, and thermal buoyancy');
}

// 2. Ambient wind advection & stronger dilution in higher wind
{
  const { fx: fxLow } = makeFx(1);
  const { fx: fxHigh } = makeFx(1);
  const R = { L: 4.8, W: 2.0, veh: { mass: 800, ClA: 2.8, lf: 1.5, lr: 1.5, trackW: 1.6 }, cars: [], spills: [], debris: [] };
  fxLow.setWind(0, 1.0);
  fxHigh.setWind(0, 10.0);
  fxLow.emit(0, 0, 0, 0, 0, 0.22, 0xf2f4f7, 1.2, 'tire', 0, { heat: 0.5, mass: 1.0 });
  fxHigh.emit(0, 0, 0, 0, 0, 0.22, 0xf2f4f7, 1.2, 'tire', 0, { heat: 0.5, mass: 1.0 });
  for (let i = 0; i < 40; i++) { fxLow.update(R, 0.025); fxHigh.update(R, 0.025); }
  const sL = fxLow.getVolStats(), sH = fxHigh.getVolStats();
  assert.ok(sH.x[0] > sL.x[0] + 2.0, `stronger wind must advect smoke farther downwind (${sH.x[0]} vs ${sL.x[0]})`);
  assert.ok(sH.dilute[0] > sL.dilute[0], `stronger wind must dilute smoke faster (${sH.dilute[0]} vs ${sL.dilute[0]})`);
  console.log('PASS: 2. Ambient wind advection and wind-scaled dilution');
}

// 3. Car aerodynamic wake: bow wave, rear slipstream suction, trailing vortices, and Formula > Kart wake
{
  const runWake = (ClA, W) => {
    const { fx } = makeFx(1);
    fx.setWind(0, 0);
    const car = { id: 0, x: 0, y: 0, theta: 0, s: 0, d: 0, v: 45, z: 0 };
    const RnoCar = { L: 4.8, W, veh: { mass: 800, ClA, lf: 1.5, lr: 1.5, trackW: W * 0.8 }, cars: [], spills: [], debris: [] };
    const R = { L: 4.8, W, veh: { mass: 800, ClA, lf: 1.5, lr: 1.5, trackW: W * 0.8 }, cars: [car], spills: [], debris: [] };
    // Particle 0: front-right bow zone (along=+2.8, across=+0.6)
    fx.emit(2.8, 0.6, 0, 0, 0, 0.25, 0xf2f4f7, 2.0, 'tire', 0, { heat: 0.0, mass: 1.0, vyMps: 0 });
    // Particle 1: rear centerline slipstream (along=-4.0, across=+0.2)
    fx.emit(-4.0, 0.2, 0, 0, 0, 0.25, 0xf2f4f7, 2.0, 'tire', 0, { heat: 0.0, mass: 1.0, vyMps: 0 });
    // Particle 2 & 3: rear trailing vortex outer edges (along=-5.0, across=+1.8 and -1.8)
    fx.emit(-5.0, 1.8, 0, 0, 0, 0.25, 0xf2f4f7, 2.0, 'tire', 0, { heat: 0.0, mass: 1.0, vyMps: 0 });
    fx.emit(-5.0, -1.8, 0, 0, 0, 0.25, 0xf2f4f7, 2.0, 'tire', 0, { heat: 0.0, mass: 1.0, vyMps: 0 });
    // Fresh puff (< 0.25s) must not be dragged forward by rear slipstream pullFwd
    fx.update(R, 0.03);
    const freshSlipFwd = fx.getVolStats().vx[1];
    // Age lingering puffs past 0.25s gate, then test full wake suction
    for (let i = 0; i < 16; i++) fx.update(RnoCar, 0.03);
    fx.update(R, 0.03);
    const st = fx.getVolStats();
    return {
      freshSlipFwd,
      bowLat: st.vz[0],
      slipFwd: st.vx[1],
      vortRightY: st.vy[2],
      vortLeftY: st.vy[3],
    };
  };
  const gp = runWake(3.4, 2.0);
  const kart = runWake(0.1, 1.3);
  assert.ok(gp.freshSlipFwd < 0.3, `fresh rear puff (<0.25s) must not be dragged forward by pullFwd (vx=${gp.freshSlipFwd})`);
  assert.ok(gp.bowLat > 0.5, `bow wave must push front-right smoke laterally outward (vz=${gp.bowLat})`);
  assert.ok(gp.slipFwd > 0.4, `slipstream must pull lingering rear smoke forward along car velocity (vx=${gp.slipFwd})`);
  assert.ok(gp.vortRightY > 0 && gp.vortLeftY > 0, `outer trailing vortex edges must receive upwash (${gp.vortRightY}, ${gp.vortLeftY})`);
  assert.ok(gp.slipFwd > kart.slipFwd * 1.4, `Formula/GP wake (${gp.slipFwd}) must exceed Kart wake (${kart.slipFwd})`);
  console.log('PASS: 3. Car bow wave, age-gated slipstream suction, trailing vortices, and aero scaling');
}

// 4. Distance-interpolated emitTrail, crash impact clouds, unified dust wake, and 4096 pool recycling
{
  const { fx } = makeFx(1);
  fx.setWind(0, 6.0);
  const car = { id: 0, x: 0, y: 0, theta: 0, s: 0, d: 0, v: 45, z: 0 };
  const R = { L: 4.8, W: 2.0, veh: { mass: 800, ClA: 2.8, lf: 1.5, lr: 1.5, trackW: 1.6 }, cars: [car], spills: [], debris: [] };
  const stCap = fx.getVolStats();
  assert.ok(stCap.maxVol >= 4096, `shared volumetric pool must hold >= 4096 instances (got ${stCap.maxVol})`);

  // Distance-interpolated sub-stepping along a 2.0m fast-moving tire segment
  fx.emitTrail(0, 0, 2.0, 0, 0, 0.35, 0, 0, 0.14, 0xf2f4f7, 5.5, 'tire', 0, { heat: 0.8, mass: 1.0, lifeSec: 5.5 });
  assert.ok(fx.getVolStats().count >= 5, `emitTrail must spawn continuous overlapping micro-puffs (got ${fx.getVolStats().count})`);

  // Crash impact radial cloud (4-8s lingering dust)
  const beforeImp = fx.getVolStats().count;
  fx.emitImpactCloud(-4.0, 0.2, 0, 1.2, 0xb8b2a6, 2.0, true);
  const afterImp = fx.getVolStats().count;
  assert.ok(afterImp - beforeImp >= 10, `emitImpactCloud must spawn radial multi-puff burst (got ${afterImp - beforeImp})`);
  assert.ok(fx.getVolStats().life[beforeImp] >= 7.5 && fx.getVolStats().life[beforeImp] <= 12.5, 'impact cloud lifetime must be 7.5-12.5s');

  // Verify lingering dust particles in rear slipstream also respond to car wake
  for (let i = 0; i < 16; i++) fx.update(R, 0.03);
  const stW = fx.getVolStats();
  let dustPulled = false;
  for (let i = beforeImp; i < stW.count; i++) {
    if (stW.kind[i] === 3 && stW.vx[i] > 1.0) dustPulled = true;
  }
  assert.ok(dustPulled, 'dust clouds must react to car aerodynamic wake just like tire smoke');

  // Stress-fill past 4096 and confirm graceful O(1) recycling without overflow
  for (let i = 0; i < stCap.maxVol + 40; i++) {
    fx.emit(i * 0.01, 0, 0, 0, 0, 0.12, 0xf2f4f7, 5.0, 'tire', 0, { lifeSec: 5.0 });
  }
  assert.equal(fx.getVolStats().count, stCap.maxVol, 'pool must recycle gracefully at maxVol');
  console.log('PASS: 4. emitTrail, emitImpactCloud, unified dust wake, and 4096 O(1) pool recycling');
}

// 5. Inverted drag curve (high initial drag), fire drag k=3.5, and low-expansion zero-lift grass mist
{
  const { fx } = makeFx(1);
  fx.setWind(0, 0);
  const R = { L: 4.8, W: 2.0, veh: { mass: 800, ClA: 2.8, lf: 1.5, lr: 1.5, trackW: 1.6 }, cars: [], spills: [], debris: [] };
  // Fresh tire puff with 10 m/s initial velocity
  fx.emit(0, 0, 0, 10, 0, 0.20, 0xf2f4f7, 4.0, 'tire', 0, { heat: 0.5, mass: 1.0, lifeSec: 4.0 });
  // Fire puff with 10 m/s initial velocity (k=3.5)
  fx.emit(0, 2, 0, 10, 0, 0.20, 0xff6a1a, 0.5, 'fire', 0, { heat: 1.5, mass: 1.2, lifeSec: 0.5 });
  // Grass soil mist: zero heat, capped expansion (rCapMul=3.5), short life
  fx.emit(0, 4, 0, -4, 0, 0.15, 0x6b5a42, 2.0, 'dust', 0, { heat: 0.0, mass: 0.32, vyMps: 0.04, rCapMul: 3.5, lifeSec: 2.0 });
  fx.update(R, 0.10);
  const stEarly = fx.getVolStats();
  // At age=0.10s, smoke dragK ~ 5.9 -> vx drops rapidly from 10 to ~5.5
  assert.ok(stEarly.vx[0] < 6.5, `inverted drag must shed fresh smoke momentum quickly (vx=${stEarly.vx[0]})`);
  // Fire dragK=3.5 -> exp(-0.35) ~ 0.705
  assert.ok(stEarly.vx[1] < 7.6, `fire drag k=3.5 must shed forward velocity rapidly (vx=${stEarly.vx[1]})`);
  for (let i = 0; i < 30; i++) fx.update(R, 0.05);
  const stLate = fx.getVolStats();
  // Find the grass mist particle (kind=3)
  let grassIdx = -1;
  for (let i = 0; i < stLate.count; i++) if (stLate.kind[i] === 3) { grassIdx = i; break; }
  assert.ok(grassIdx >= 0, 'grass mist particle must still be alive at 1.6s');
  assert.ok(stLate.r[grassIdx] <= 0.15 * 1.05 * 3.5 + 0.02, `grass mist radius must stay capped (${stLate.r[grassIdx]})`);
  assert.ok(stLate.y[grassIdx] < 0.8, `zero-heat grass mist must stay low to ground (y=${stLate.y[grassIdx]})`);
  console.log('PASS: 5. Inverted drag curve, fire drag k=3.5, and low-expansion grass soil mist');
}

// 6. Grass/turf debris: world-unit size decoupling, contact-patch roost, clamped vy, tumble, drag, bounce, and auto-fade
{
  const verifyRoost = (scale, wheelR, speedMps) => {
    const { fx } = makeFx(scale);
    const N = 200;
    fx.spawnGrassRoost(10, 0, 0, 0, wheelR, speedMps, 0, speedMps, 0.8, true, false, N);
    const list = fx.getDebrisStats();
    assert.equal(list.length, N, `expected ${N} spawned grass/turf particles`);
    let nGrass = 0, nTurf = 0;
    let minGrassLen = Infinity, maxGrassLen = 0;
    let minTurfMax = Infinity, maxTurfMax = 0;
    let maxVyMps = 0, minZ0M = Infinity, maxZ0M = 0;
    let maxLatAbs = 0;
    for (const d of list) {
      const z0M = d.y / scale;
      const vyMps = d.vy / scale;
      const vxMps = d.vx / scale;
      const vzMps = d.vz / scale;
      const xM = d.x / scale;
      minZ0M = Math.min(minZ0M, z0M);
      maxZ0M = Math.max(maxZ0M, z0M);
      maxVyMps = Math.max(maxVyMps, vyMps);
      maxLatAbs = Math.max(maxLatAbs, Math.abs(vzMps));
      // Contact patch rearward offset: wx=10, tireAng=0 -> px = 10 - 0.7 * wheelR
      assert.ok(Math.abs(xM - (10 - 0.7 * wheelR)) < 0.02, `spawn X (${xM}) must sit at rear edge of contact patch (${10 - 0.7 * wheelR})`);
      // Low forward velocity inheritance: particle must kick rearward relative to car
      assert.ok(vxMps < speedMps * 0.25, `particle vx (${vxMps}) must stay well below car speed (${speedMps})`);
      // 3D tumble
      assert.ok(Math.abs(d.rx) > 0 || Math.abs(d.ry) > 0 || Math.abs(d.rz) > 0, 'particle must have 3D angular velocity');
      if (d.kind === 'grass') {
        nGrass++;
        const lenM = d.sx / scale;
        const widM = d.sz / scale;
        const thkM = d.sy / scale;
        minGrassLen = Math.min(minGrassLen, lenM);
        maxGrassLen = Math.max(maxGrassLen, lenM);
        const aspect = lenM / widM;
        assert.ok(aspect >= 1.79 && aspect <= 2.51, `grass blade aspect (${aspect}) must be 1.8x-2.5x`);
        assert.ok(thkM < widM * 0.5, 'grass blade must be flat');
        assert.ok(d.drag >= 4.2 && d.drag <= 5.8, `grass drag (${d.drag}) must be high (4.2-5.8)`);
      } else if (d.kind === 'turf') {
        nTurf++;
        const sxM = d.sx / scale, syM = d.sy / scale, szM = d.sz / scale;
        const avgM = (sxM + syM + szM) / 3;
        minTurfMax = Math.min(minTurfMax, avgM);
        maxTurfMax = Math.max(maxTurfMax, avgM);
        assert.ok(d.drag >= 0.35 && d.drag <= 0.65, `turf clod drag (${d.drag}) must be low (0.35-0.65)`);
        assert.ok(d.restitution >= 0.20 && d.restitution <= 0.30, `turf clod restitution (${d.restitution}) must be 0.20-0.30`);
      } else {
        assert.fail(`unexpected debris kind: ${d.kind}`);
      }
    }
    assert.ok(nGrass / N > 0.55 && nGrass / N < 0.85, `grass ratio (${nGrass / N}) should be ~70%`);
    assert.ok(nTurf / N > 0.15 && nTurf / N < 0.45, `turf clod ratio (${nTurf / N}) should be ~30%`);
    assert.ok(minGrassLen >= 0.019 && maxGrassLen <= 0.051, `grass blade size (${minGrassLen}-${maxGrassLen}m) must be 0.02-0.05m`);
    assert.ok(minTurfMax >= 0.03 && maxTurfMax <= 0.095, `turf clod size (${minTurfMax}-${maxTurfMax}m) must be ~0.04-0.08m`);
    assert.ok(minZ0M >= 0.019 && maxZ0M <= 0.051, `spawn height (${minZ0M}-${maxZ0M}m) must be 0.02-0.05m`);
    assert.ok(maxVyMps <= 3.21, `max upward velocity (${maxVyMps} m/s) must be clamped <= 3.2 m/s`);
    assert.ok(maxLatAbs > 0.4, `lateral cone spread must produce lateral velocity (got ${maxLatAbs})`);
    return { fx, list };
  };

  // Compare kart track (scale=1.0, small wheelR=0.17m) vs large F4 circuit (scale=0.16, wheelR=0.36m, 50 m/s)
  verifyRoost(1.0, 0.17, 18);
  const { fx: f4Fx } = verifyRoost(0.16, 0.36, 50);

  // Verify differentiated drag, ground bounce + spin damping, and auto-fade cleanup
  const R = { L: 4.8, W: 1.8, veh: { mass: 570, ClA: 1.85, lf: 1.5, lr: 1.25, trackW: 1.45 }, cars: [], spills: [], debris: [] };
  const before = f4Fx.getDebrisStats().length;
  assert.equal(before, 200);
  // Step 5.5s: all grass/turf particles must settle and auto-fade out of the pool
  for (let i = 0; i < 110; i++) f4Fx.update(R, 0.05);
  assert.equal(f4Fx.getDebrisStats().length, 0, 'settled grass/turf debris must auto-fade out of the debris pool');
  console.log('PASS: 6. Grass/turf world-unit size, contact-patch roost, clamped vy, tumble, drag, bounce, and auto-fade');
}

// 7. Per-wheel 3D grass rut strips: continuous shared vertices, matte soil roughness, subtle concave normals, tapering & ring cap
{
  const scale = 0.5;
  const { fx } = makeFx(scale);
  // Stamp a 2-segment continuous rut turning slightly for wheel 'c0_0' with realistic tire width (0.31 m)
  fx.addGrassRut('c0_0', { active: true, wx: 0, wy: 0, s: 0, d: 10, vx: 12, vy: 0, ang: 0, widthM: 0.31, depthM: 0.030, alpha: 0.82, wear: 0.8 });
  fx.addGrassRut('c0_0', { active: true, wx: 1.0, wy: 0, s: 1, d: 10, vx: 12, vy: 0, ang: 0, widthM: 0.31, depthM: 0.030, alpha: 0.82, wear: 0.8 });
  fx.addGrassRut('c0_0', { active: true, wx: 2.0, wy: 0.4, s: 2, d: 10, vx: 12, vy: 4, ang: 0.3, widthM: 0.31, depthM: 0.030, alpha: 0.82, wear: 0.8 });
  let st = fx.getGrassRutStats();
  assert.equal(st.count, 2, 'two travel steps should push two continuous 3D rut segments');
  assert.ok(st.lastWidthM >= 0.22 && st.lastWidthM <= 0.42, `rut width (${st.lastWidthM}m) must be tire-width (0.22-0.42m)`);
  // Inspect row b of segment 0 (verts 5..9) vs row a of segment 1 (verts 10..14): must share exact seam vertices
  const p = st.positions, n = st.normals, rg = st.roughness;
  for (let k = 0; k < 5; k++) {
    const i0 = (5 + k) * 3, i1 = (10 + k) * 3;
    assert.ok(Math.hypot(p[i0] - p[i1], p[i0 + 1] - p[i1 + 1], p[i0 + 2] - p[i1 + 2]) < 1e-6, 'consecutive rut segments must share seam vertices without gaps');
  }
  const yOuterL = p[5 * 3 + 1], yBermL = p[6 * 3 + 1], yTrough = p[7 * 3 + 1], yBermR = p[8 * 3 + 1], yOuterR = p[9 * 3 + 1];
  assert.ok(yBermL > yTrough + 0.01 * scale, 'left berm lip must rise above depressed trough floor');
  assert.ok(yBermR > yTrough + 0.01 * scale, 'right berm lip must rise above depressed trough floor');
  assert.ok(Math.abs(yOuterL - yTrough) < 1e-5 && Math.abs(yOuterR - yTrough) < 1e-5, 'outer skirts must taper back to ground');
  // Strong concave normal tilt on berm walls so sunlight catches one wall and shadows the other
  const nBermLHoriz = Math.hypot(n[6 * 3], n[6 * 3 + 2]);
  const nBermRHoriz = Math.hypot(n[8 * 3], n[8 * 3 + 2]);
  const nTroughY = n[7 * 3 + 1];
  assert.ok(nBermLHoriz > 0.55 && nBermLHoriz < 0.70 && nBermRHoriz > 0.55 && nBermRHoriz < 0.70, 'berm vertex normals must have strong concave tilt (0.55-0.70)');
  assert.ok(nTroughY > 0.99, 'trough floor normal must point straight up');
  // Matte soil roughness across entire cross-section (>= 0.85, no glossy stripe)
  assert.ok(rg[7] >= 0.85 && rg[6] >= 0.90 && rg[8] >= 0.90, `rut roughness (${rg[7]}, ${rg[6]}) must be matte (>= 0.85)`);
  // Soft tail-out taper when wheel leaves grass
  fx.addGrassRut('c0_0', null);
  st = fx.getGrassRutStats();
  assert.equal(st.count, 3, 'ending a grass rut must emit a tapered tail-out segment');
  // Ring buffer cap: stamping past maxSegs recycles without growing count
  for (let i = 0; i < st.maxSegs + 50; i++) {
    fx.addGrassRut('c0_1', { active: true, wx: i * 0.5, wy: 2, s: i * 0.5, d: 12, vx: 10, vy: 0, ang: 0, widthM: 0.28, depthM: 0.012, alpha: 0.8, wear: 0.6 });
  }
  st = fx.getGrassRutStats();
  assert.equal(st.count, st.maxSegs, 'grass rut ring buffer must cap at maxSegs');
  console.log('PASS: 7. Per-wheel 3D grass ruts: continuous seam, matte soil, subtle concave normals, taper & ring cap');
}

console.log('smoke-physics-test: all assertions passed');
