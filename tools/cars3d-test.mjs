import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readFileSync } from 'node:fs';

// Lightweight Node mock of THREE sufficient to execute js/cars3d.js without WebGL/DOM
class Vector2 {
  constructor(x = 0, y = 0) { this.x = x; this.y = y; }
}
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  addVectors(a, b) { this.x = a.x + b.x; this.y = a.y + b.y; this.z = a.z + b.z; return this; }
  subVectors(a, b) { this.x = a.x - b.x; this.y = a.y - b.y; this.z = a.z - b.z; return this; }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  lerpVectors(a, b, t) { return this.set(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y), a.z + t * (b.z - a.z)); }
  length() { return Math.hypot(this.x, this.y, this.z); }
}
class Quaternion {
  constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; }
  copy(q) { return Object.assign(this, q); }
  setFromUnitVectors(u, v) {
    const r = u.x * v.x + u.y * v.y + u.z * v.z + 1;
    if (r < 1e-6) {
      this.x = 1; this.y = 0; this.z = 0; this.w = 0;
    } else {
      this.x = u.y * v.z - u.z * v.y;
      this.y = u.z * v.x - u.x * v.z;
      this.z = u.x * v.y - u.y * v.x;
      this.w = r;
    }
    const len = Math.hypot(this.x, this.y, this.z, this.w) || 1;
    this.x /= len; this.y /= len; this.z /= len; this.w /= len;
    return this;
  }
}
class Euler {
  constructor() { this.x = 0; this.y = 0; this.z = 0; this.order = 'XYZ'; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
}
class Color {
  constructor(c = 0xffffff) { this.set(c); }
  set(c) {
    if (typeof c === 'number') {
      this.r = ((c >> 16) & 255) / 255;
      this.g = ((c >> 8) & 255) / 255;
      this.b = (c & 255) / 255;
    } else if (typeof c === 'string' && c[0] === '#') {
      const n = parseInt(c.slice(1, 7), 16) || 0;
      this.r = ((n >> 16) & 255) / 255;
      this.g = ((n >> 8) & 255) / 255;
      this.b = (n & 255) / 255;
    } else if (c && typeof c === 'object') {
      this.r = c.r ?? 1; this.g = c.g ?? 1; this.b = c.b ?? 1;
    } else {
      this.r = 1; this.g = 1; this.b = 1;
    }
    return this;
  }
}
class BufferAttribute {
  constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; }
}
class BufferGeometry {
  constructor() { this.attributes = {}; this.index = null; this.userData = {}; }
  setAttribute(name, attr) { this.attributes[name] = attr; return this; }
  getAttribute(name) { return this.attributes[name]; }
  setIndex(idx) { this.index = Array.isArray(idx) ? new BufferAttribute(new Uint16Array(idx), 1) : idx; return this; }
  computeVertexNormals() {
    const pos = this.attributes.position;
    if (!pos) return;
    const norm = new Float32Array(pos.array.length);
    if (this.index) {
      const idx = this.index.array;
      for (let i = 0; i < idx.length; i += 3) {
        const a = idx[i], b = idx[i + 1], c = idx[i + 2];
        const ax = pos.array[a * 3], ay = pos.array[a * 3 + 1], az = pos.array[a * 3 + 2];
        const bx = pos.array[b * 3] - ax, by = pos.array[b * 3 + 1] - ay, bz = pos.array[b * 3 + 2] - az;
        const cx = pos.array[c * 3] - ax, cy = pos.array[c * 3 + 1] - ay, cz = pos.array[c * 3 + 2] - az;
        const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
        for (const vi of [a, b, c]) {
          norm[vi * 3] += nx; norm[vi * 3 + 1] += ny; norm[vi * 3 + 2] += nz;
        }
      }
    }
    for (let i = 0; i < norm.length; i += 3) {
      const l = Math.hypot(norm[i], norm[i + 1], norm[i + 2]) || 1;
      norm[i] /= l; norm[i + 1] /= l; norm[i + 2] /= l;
    }
    this.attributes.normal = new BufferAttribute(norm, 3);
  }
  scale() { return this; }
  rotateX() { return this; }
  rotateY() { return this; }
  rotateZ() { return this; }
  translate() { return this; }
  clone() { const g = new BufferGeometry(); g.attributes = { ...this.attributes }; g.index = this.index; return g; }
  dispose() {}
}
class BoxGeometry extends BufferGeometry {
  constructor(w = 1, h = 1, d = 1) {
    super();
    const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
    this.setAttribute('position', new BufferAttribute(new Float32Array([
      -hw, -hh, -hd,  hw, -hh, -hd,  hw, hh, -hd, -hw, hh, -hd,
      -hw, -hh,  hd,  hw, -hh,  hd,  hw, hh,  hd, -hw, hh,  hd,
    ]), 3));
  }
}
class CylinderGeometry extends BufferGeometry {}
class SphereGeometry extends BufferGeometry {}
class ConeGeometry extends BufferGeometry {}
class PlaneGeometry extends BufferGeometry {}
class RingGeometry extends BufferGeometry {}
class TorusGeometry extends BufferGeometry {}
class LatheGeometry extends BufferGeometry {}
class ExtrudeGeometry extends BufferGeometry {}
class TubeGeometry extends BufferGeometry {}
class Shape {
  moveTo() {}
  lineTo() {}
  closePath() {}
}
class CatmullRomCurve3 { constructor(pts) { this.pts = pts; } }
class Material {
  constructor(opts = {}) { Object.assign(this, opts); this.color = new Color(opts.color ?? 0xffffff); this.userData = {}; }
  dispose() {}
}
class MeshStandardMaterial extends Material {}
class MeshPhysicalMaterial extends Material {}
class MeshBasicMaterial extends Material {}
class CanvasTexture { constructor() { this.userData = {}; } dispose() {} }
class Object3D {
  constructor() {
    this.isObject3D = true;
    this.children = [];
    this.position = new Vector3();
    this.rotation = new Euler();
    this.scale = new Vector3(1, 1, 1);
    this.quaternion = new Quaternion();
    this.visible = true;
    this.userData = {};
    this.name = '';
  }
  updateMatrix() { this.matrix = this; }
  add(...objs) { for (const o of objs) { if (o) this.children.push(o); } return this; }
  remove(o) { const i = this.children.indexOf(o); if (i >= 0) this.children.splice(i, 1); return this; }
  traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
}
class Group extends Object3D {}
class Mesh extends Object3D {
  constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
}

class InstancedMesh extends Mesh {
  constructor(geometry, material, count) {
    super(geometry, material);
    this.isInstancedMesh = true;
    this.count = count;
    this.instanceMatrix = {};
    this.instanceColor = {};
  }
  setMatrixAt(i, obj) {
    assert.ok(i < this.count);
    for (const v of [obj.position, obj.scale, obj.rotation, obj.quaternion])
      for (const k of ['x', 'y', 'z']) assert.ok(Number.isFinite(v[k]));
    assert.ok(Number.isFinite(obj.quaternion.w));
  }
  setColorAt() {}
}

const THREE_MOCK = {
  InstancedMesh,
  Vector2, Vector3, Quaternion, Euler, Color, BufferAttribute, BufferGeometry,
  BoxGeometry, CylinderGeometry, SphereGeometry, ConeGeometry, PlaneGeometry,
  RingGeometry, TorusGeometry, LatheGeometry, ExtrudeGeometry, TubeGeometry,
  Shape, CatmullRomCurve3, MeshStandardMaterial, MeshPhysicalMaterial,
  MeshBasicMaterial, CanvasTexture, Object3D, Group, Mesh,
  RepeatWrapping: 1, ClampToEdgeWrapping: 2, SRGBColorSpace: 'srgb', DoubleSide: 2,
};

// Load data + cars3d modules using the same __m wrapper approach as build-html.mjs
function loadCarModules() {
  const names = [
    'data',
    'cars3d-geom',
    'cars3d-openwheel',
    'cars3d-gt',
    'cars3d-proto',
    'cars3d-hyper',
    'cars3d-stock',
    'cars3d-truck',
    'cars3d-service',
    'cars3d',
  ];
  const id = s => s.replace(/-/g, '_');
  const parts = ["'use strict';", 'const __m = {};'];
  for (const name of names) {
    const exports = [];
    let src = readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8')
      .replace(/^import\s+\*\s+as\s+THREE\s+from\s+['"]three['"];\s*$/gm, '')
      .replace(/^import\s+\{([^}]+)\}\s+from\s+['"]\.\/([\w-]+)\.js['"];\s*$/gm, (_, ns, mod) => `const {${ns}} = __m.${id(mod)};`)
      .replace(/^export\s+function\s+(\w+)\s*\(/gm, (_, fn) => { exports.push(fn); return `function ${fn}(`; })
      .replace(/^export\s+const\s+(\w+)\s*=/gm, (_, v) => { exports.push(v); return `const ${v} =`; })
      .replace(/^export\s+\{([^}]+)\};\s*$/gm, (_, list) => {
        for (const item of list.split(',')) { const n = item.trim(); if (n) exports.push(n); }
        return '';
      });
    parts.push(`__m.${id(name)} = (() => {\n${src}\nreturn { ${exports.join(', ')} };\n})();`);
  }
  parts.push('return __m.cars3d;');
  return new Function('THREE', parts.join('\n'))(THREE_MOCK);
}

const {
  createVehicleLights,
  OPEN_WHEEL_SLOTS,
  CLOSED_AERO_SLOTS,
  OVAL_SLOTS,
  KART_SLOTS,
  CAR_PART_REGISTRY,
  PART_SPECS,
  getPartSpec,
  registerCarPart,
  applySlotDamageVisuals,
  buildLoftedHull,
  buildWingBladeGeo,
  buildCarMesh,
  buildSafetyCarMesh,
  buildTruckMesh,
  buildDebrisGeometry,
  getDebrisGeometry,
  buildDebrisPartMesh,
  mergeStaticMeshes,
  SUSPENSION_VIS,
  computeRigidTumbleBlend,
} = loadCarModules();

// 1. Verify buildLoftedHull produces finite geometry and outward CCW normals
{
  const stations = [
    { x: -1, pts: [[1, 0], [0, 1], [-1, 0], [0, -1]] },
    { x: 1, pts: [[1, 0], [0, 1], [-1, 0], [0, -1]] },
  ];
  const geo = buildLoftedHull(stations);
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  const idx = geo.index.array;
  assert.ok(pos.count > 0 && idx.length > 0, 'lofted hull must emit vertices and indices');
  for (let i = 0; i < pos.array.length; i++) assert.ok(Number.isFinite(pos.array[i]), 'vertex pos must be finite');
  for (let i = 0; i < norm.array.length; i++) assert.ok(Number.isFinite(norm.array[i]), 'vertex norm must be finite');
  // Every vertex normal must point outward (dot(pos, norm) > 0 for centered symmetric hull)
  for (let i = 0; i < pos.count; i++) {
    const dot = pos.array[i * 3] * norm.array[i * 3]
      + pos.array[i * 3 + 1] * norm.array[i * 3 + 1]
      + pos.array[i * 3 + 2] * norm.array[i * 3 + 2];
    assert.ok(dot > 0, `lofted hull vertex ${i} normal must face outward (dot=${dot})`);
  }
}

// 1b. Verify buildWingBladeGeo has outward-facing normals (top vertices face +Y, bottom face -Y)
{
  const wGeo = buildWingBladeGeo(1.6, 0.28, 0.22, 0.04, 0, 0, 0, 0);
  const pos = wGeo.getAttribute('position');
  const norm = wGeo.getAttribute('normal');
  assert.ok(pos.count > 0 && norm.count === pos.count);
  for (let i = 0; i < pos.count; i++) {
    const py = pos.array[i * 3 + 1];
    const pz = pos.array[i * 3 + 2];
    const ny = norm.array[i * 3 + 1];
    const nz = norm.array[i * 3 + 2];
    if (Math.abs(nz) >= 0.9) {
      assert.ok(pz * nz > 0, `wing blade tip cap vertex ${i} normal Z (${nz}) must face outward (pz=${pz})`);
    } else if (Math.abs(py) > 0.01) {
      assert.ok(py * ny > 0, `wing blade vertex ${i} normal Y (${ny}) must match sign of Y (${py})`);
    }
  }
}

// 2. Verify all 3 open-wheel classes populate 9 slots, camAnchors, setPart, and updateRig
for (const kind of ['formula', 'gp', 'indy']) {
  const rig = buildCarMesh(kind, 5.0, '#e3261b', '#f3f3f1', { num: 7 });
  assert.equal(OPEN_WHEEL_SLOTS.length, 9);
  for (const slot of OPEN_WHEEL_SLOTS) {
    assert.ok(rig.slots[slot], `${kind} missing slot ${slot}`);
    assert.equal(rig.slots[slot].children.length, 1, `${kind} slot ${slot} must have 1 mounted child`);
    assert.ok(CAR_PART_REGISTRY[kind][slot].default, `${kind} registry missing default for ${slot}`);
  }
  for (const camKey of ['tcam', 'nose', 'cockpit', 'rearWing']) {
    assert.ok(rig.camAnchors[camKey], `${kind} missing camAnchor ${camKey}`);
  }

  // Hot-swap frontWing slot
  const customWing = new Group();
  customWing.name = 'customFrontWing';
  assert.equal(rig.setPart('frontWing', customWing), true);
  assert.equal(rig.slots.frontWing.children[0], customWing);
  assert.equal(rig.setPart('frontWing', 'default'), true);

  // Spin & lockup test
  const w0Before = rig.wheels[0].children[0].rotation.z;
  const w1Before = rig.wheels[1].children[0].rotation.z;
  rig.updateRig({
    steer: 0.5,
    v: 50,
    comp: [0.02, 0.03, 0.01, 0.04],
    wheelLock: [true, false, false, false],
    wheelSpin: [false, false, true, false],
    cornerDmg: [{}, {}, {}, { detached: true }],
    drsOpen: true,
    frontAeroLoss: 0.25,
  }, 0.05, 1, 5.0);

  // Locked FL wheel stays stationary; unlocked FR wheel spins negative Z
  assert.equal(rig.wheels[0].children[0].rotation.z, w0Before, `${kind} locked wheel must not spin`);
  assert.ok(rig.wheels[1].children[0].rotation.z < w1Before, `${kind} unlocked wheel must spin forward (-Z)`);
  // Front steering applied
  assert.ok(Math.abs(rig.frontWheels[0].rotation.y + 0.5 * 0.42) < 1e-6, `${kind} front wheel must steer`);
  // Detached RR wheel (tethered by default)
  assert.equal(rig.wheels[3].visible, true, `${kind} detached tethered wheel remains visible`);
  // DRS flap opened
  const rw = rig.slots.rearWing.children[0].userData.drsFlapPivot;
  assert.ok(rw.rotation.z < -0.1, `${kind} DRS flap must open when drsOpen=true`);
  // Suspension struts have finite transforms
  const links = rig.slots.suspension.children[0].userData.cornerLinks;
  assert.equal(links.length, 4);
  for (let i = 0; i < 3; i++) {
    assert.ok(Number.isFinite(links[i].topF.position.x) && Number.isFinite(links[i].topF.scale.y));
    assert.ok(links[i].topF.visible, `intact corner ${i} suspension must be visible`);
  }
  assert.equal(links[3].topF.visible, false, 'detached corner suspension links must hide');

  // Realistic open-wheel proportions & zero front-wing/tire clipping
  const L = 5.0;
  const checkWingClear = (obj, offX = 0) => {
    const xHere = offX + (obj.position?.x || 0);
    if (obj.geometry?.attributes?.position) {
      const pos = obj.geometry.attributes.position.array;
      for (let i = 0; i < pos.length; i += 3) {
        const wx = xHere + pos[i];
        assert.ok(wx > 0.37 * L, `${kind} front wing vertex x=${wx.toFixed(3)} clips into front tire zone (<= ${(0.37 * L).toFixed(3)})`);
      }
    }
    for (const ch of obj.children || []) checkWingClear(ch, xHere);
  };
  checkWingClear(rig.slots.frontWing);
  assert.ok(rig.camAnchors.tcam.position.y / L >= 0.15 && rig.camAnchors.tcam.position.y / L <= 0.21, `${kind} tcam height ratio must be realistic (0.15..0.21)`);
  const frontTireR = rig.wheels[0].children[0].parent?.r ?? (L * 0.072);
  assert.ok(frontTireR / L <= 0.08, `${kind} front tire radius ratio must be <= 0.08`);
}

// 3. Verify all non-open-wheel classes + safety car + recovery truck build & spin cleanly
for (const kind of ['kart', 'gt', 'proto', 'hyper', 'stock', 'truck']) {
  const rig = buildCarMesh(kind, 4.6, '#00a3e0', '#ffffff');
  assert.equal(rig.wheels.length, 4, `${kind} must have 4 wheels`);
  assert.equal(rig.frontWheels.length, 2, `${kind} must have 2 front steering wheels`);
  const before = rig.wheels[0].children[0].rotation.z;
  rig.updateRig({ steer: -0.3, v: 35 }, 0.05, 1, 4.6);
  assert.ok(rig.wheels[0].children[0].rotation.z < before, `${kind} wheels must spin`);
  assert.ok(Math.abs(rig.frontWheels[0].rotation.y - 0.3 * 0.42) < 1e-6, `${kind} front wheels must steer`);
  // Verify wheel tire and inner rim barrel are double-sided (no see-through wheels)
  const spinMeshes = rig.wheels[0].children[0].children;
  const tireM = spinMeshes[0]?.material;
  const barrelM = spinMeshes[3]?.material;
  assert.equal(tireM?.side, THREE_MOCK.DoubleSide, `${kind} tire material must be DoubleSide`);
  assert.equal(barrelM?.side, THREE_MOCK.DoubleSide, `${kind} rim barrel material must be DoubleSide`);
  if (kind === 'kart') {
    assert.ok(rig.camAnchors?.tcam && rig.camAnchors?.cockpit, 'kart must expose camAnchors');
    assert.equal(typeof rig.setNumber, 'function', 'kart must expose setNumber');
    rig.setNumber(21);
    const kartBody = rig.chassisGroup || rig.group;
    const driver = kartBody.children.find(c => c.name === 'driver');
    assert.ok(driver?.children.some(c => c.isInstancedMesh), 'kart must have an articulated suit');
    assert.ok(kartBody.children.length + driver.children.length >= 25, 'kart must retain detailed geometry');
  }
}
// Check the actual grip, elbow bend and clearance at both scale extremes and on a lock reversal.
for (const kind of ['gp', 'formula', 'indy', 'kart']) {
  const kart = kind === 'kart';
  for (const L of [.06, 5]) {
    const rig = buildCarMesh(kind, L, '#c10010', '#ffffff');
    const cockpit = kart ? rig.chassisGroup : rig.slots.cockpit.children[0];
    const { arms, head, wheel } = cockpit.userData.driver;
    const grip = L * (kart ? .056 : .013);
    const bone = L * (kart ? .108 : .031);
    const length = (a, b) => new Vector3().subVectors(a, b).length();
    assert.equal(wheel.rotation.order, 'ZXY');
    for (const steer of [-1, 1, -.96, -.7, -.4, 0, .4, .7, .96, 1]) {
      const motion = { pitch: -.18, roll: .16 * steer, gaze: -.68 * steer, buzz: -1 };
      rig.updateRig({ steer, motion, gear: 4, v: 50 });
      assert.ok(Math.abs(head.rotation.y - motion.gaze) < 1e-8);
      assert.ok(head.rotation.z < -.18);
      for (const { side, shoulder, elbow, hand } of arms) {
        const w = hand.position, a = wheel.rotation.x, tilt = wheel.rotation.z;
        const d = new Vector3().subVectors(w, wheel.position);
        const dy = d.y * Math.cos(tilt) - d.x * Math.sin(tilt);
        assert.ok(Math.abs(d.x * Math.cos(tilt) + d.y * Math.sin(tilt)) < 1e-8);
        assert.ok(Math.abs(dy * Math.cos(a) + d.z * Math.sin(a)) < 1e-8);
        assert.ok(Math.abs(d.z * Math.cos(a) - dy * Math.sin(a) - side * grip) < 1e-8);
        assert.ok(elbow.z * side > 0);
        for (const end of [shoulder, w]) {
          assert.ok(Math.abs(length(end, elbow) - bone) < 1e-8, kind + ' fixed bone length');
        }
        if (kart) {
          assert.ok(w.x + hand.scale.y < .12 * L || w.y - hand.scale.y > .19 * L, 'glove clear of Nassau panel');
        } else {
          assert.ok(w.y - hand.scale.y > .114 * L, 'glove above cockpit floor');
          assert.ok(w.y + hand.scale.y < .156 * L, 'glove below halo');
          assert.ok(Math.abs(elbow.z) < .038 * L, 'elbow inside coaming');
        }
      }
    }
    const before = head.rotation.y;
    rig.updateRig({ steer: 0, skipDriver: true });
    assert.equal(head.rotation.y, before);
    assert.equal(wheel.rotation.x, 1.15);
    if (!kart) {
      rig.setPart('cockpit', 'default');
      rig.updateRig({ steer: -.5 });
      assert.equal(rig.slots.cockpit.children[0].userData.driver.wheel.rotation.x, -.575);
    }
  }
}
const sc = buildSafetyCarMesh(4.8);
assert.ok(sc.group && sc.beacon && sc.updateRig);
const trk = buildTruckMesh(5.2);
assert.ok(trk.group && trk.beacon);

// 4. Verify open-wheel brake lights (single center rain light, no floating twin tail lights)
{
  const ow = buildCarMesh('formula', 5.0, '#e10600', '#111111');
  assert.equal(ow.brakeLights.children.length, 1, 'open-wheel must have single center brake/rain light glow');
  assert.equal(ow.brakeLights.visible, false, 'open-wheel brakeLights initially hidden');
  let rainMesh = null;
  ow.group.traverse(ch => { if (ch.userData?.rainLight) rainMesh = ch; });
  assert.ok(rainMesh && rainMesh.material, 'open-wheel must have rainLight mesh');
  const idleIntensity = rainMesh.material.emissiveIntensity;
  ow.updateRig({ braking: true, v: 40 }, 0.03, 1, 5.0);
  assert.equal(ow.brakeLights.visible, true, 'open-wheel brakeLights visible when braking');
  assert.ok(rainMesh.material.emissiveIntensity > idleIntensity, 'open-wheel rainLight brightens when braking');
}

// 5. Verify modular damage visuals: progressive front wing breaks, body wear, & tethered wheel axles
{
  const ow = buildCarMesh('gp', 5.2, '#0055aa', '#ffffff');
  const fw = ow.slots.frontWing.children[0].userData;
  assert.equal(ow.slots.frontWing.visible, true);
  assert.equal(fw.frontWingPivot.visible, true);
  assert.equal(fw.brokenWingStub.visible, false);
  assert.equal(ow.wearPatches.nose.visible, false);
  // Moderate front damage: missing right endplate, skewed wing, visible nose scuff
  ow.updateRig({ v: 30, frontAeroLoss: 0.12, damage: 0.08 }, 0.016, 1, 5.2);
  assert.equal(fw.frontWingPivot.visible, true);
  assert.equal(fw.frontEndplates[0].visible, false, 'right endplate detached at moderate frontAeroLoss');
  assert.ok(Math.abs(fw.frontWingPivot.rotation.x) > 0.1, 'front wing tilts noticeably at moderate damage');
  assert.equal(ow.wearPatches.nose.visible, true, 'nose wear scuff visible on front damage');
  assert.equal(ow.wearPatches.sideL.visible, true, 'sidepod wear scuff visible on body damage');
  // Heavy front damage: mainplane detached, ragged carbon stub exposed, rear wing detached
  ow.updateRig({
    v: 30,
    frontAeroLoss: 0.45,
    rearAeroLoss: 0.40,
    damage: 0.16,
    fire: 0.5,
    cornerDmg: [
      { detached: true, tethered: true },
      { detached: true, tethered: false },
      null,
      null,
    ],
  }, 0.016, 1, 5.2);
  assert.equal(fw.frontWingPivot.visible, false, 'front wing mainplane hidden when frontAeroLoss > 0.30');
  assert.equal(fw.brokenWingStub.visible, true, 'snapped carbon stub exposed when front wing detaches');
  assert.equal(ow.slots.rearWing.visible, false, 'rear wing hidden when rearAeroLoss > 0.35');
  assert.equal(ow.wearPatches.soot.visible, true, 'soot wear visible when damaged/smoking');
  assert.equal(ow.wheels[0].visible, true, 'tethered detached wheel remains visible');
  assert.ok(ow.wheels[0].rotation.z !== 0, 'tethered detached wheel is tilted');
  assert.equal(ow.wheels[1].visible, false, 'untethered detached wheel is hidden');

  // Closed-wheel GT front bumper skew/detach & wear overlays
  const gt = buildCarMesh('gt', 4.6, '#cc2222', '#ffffff');
  assert.equal(gt.frontBumperPivot.visible, true);
  assert.equal(gt.wearPatches.nose.visible, false);
  gt.updateRig({ v: 25, frontAeroLoss: 0.22, damage: 0.10 }, 0.016, 1, 4.6);
  assert.ok(Math.abs(gt.frontBumperPivot.rotation.x) > 0.15, 'GT front splitter skews on front damage');
  assert.equal(gt.wearPatches.nose.visible, true, 'GT nose scuff visible');
  gt.updateRig({ v: 25, frontAeroLoss: 0.40, damage: 0.14 }, 0.016, 1, 4.6);
  assert.equal(gt.frontBumperPivot.visible, false, 'GT front splitter detaches at heavy front damage');
}

// 6. Verify part-shaped debris geometries
assert.equal(typeof buildDebrisGeometry, 'function', 'buildDebrisGeometry must be exported');
assert.equal(typeof getDebrisGeometry, 'function', 'getDebrisGeometry must be exported');
for (const kind of ['wing', 'endplate', 'wishbone', 'wheel', 'body', 'carbon', 'rubber']) {
  const g1 = getDebrisGeometry(kind);
  const g2 = buildDebrisGeometry(kind);
  assert.ok(g1 && g1 === g2, `debris geometry '${kind}' must be cached`);
  assert.equal(g1.userData?.shared, true, `debris geometry '${kind}' must be marked shared`);
}

// 7. Verify class-family slot sets, registry entries, and per-slot damage visibility
assert.deepEqual(CLOSED_AERO_SLOTS, ['body', 'splitter', 'rearWing', 'diffuser', 'cockpit', 'wheels']);
assert.deepEqual(OVAL_SLOTS, ['body', 'frontBumper', 'rearBumper', 'spoiler', 'wheels']);
assert.deepEqual(KART_SLOTS, ['chassis', 'bumpers', 'wheels']);

for (const [kind, expectedSlots, testSlot] of [
  ['gt', CLOSED_AERO_SLOTS, 'splitter'],
  ['proto', CLOSED_AERO_SLOTS, 'rearWing'],
  ['hyper', CLOSED_AERO_SLOTS, 'diffuser'],
  ['stock', OVAL_SLOTS, 'frontBumper'],
  ['truck', OVAL_SLOTS, 'rearBumper'],
  ['kart', KART_SLOTS, 'bumpers'],
]) {
  const rig = buildCarMesh(kind, 4.6, '#2266cc', '#ffffff');
  for (const slot of expectedSlots) {
    assert.ok(rig.slots[slot], `${kind} missing slot ${slot}`);
    assert.ok(CAR_PART_REGISTRY[kind][slot]?.default, `${kind} registry missing default for ${slot}`);
  }
  assert.equal(rig.slots[testSlot].visible, true, `${kind} ${testSlot} initially visible`);
  rig.updateRig({ v: 20, slotDmg: { [testSlot]: { intact: false, detached: true } } }, 0.016, 1, 4.6);
  assert.equal(rig.slots[testSlot].visible, false, `${kind} ${testSlot} hidden when slotDmg detached`);
  rig.updateRig({ v: 20, slotDmg: { [testSlot]: { intact: true, detached: false } } }, 0.016, 1, 4.6);
  assert.equal(rig.slots[testSlot].visible, true, `${kind} ${testSlot} restored when intact`);
  if (kind !== 'kart') {
    assert.ok(rig.camAnchors?.tcam && rig.camAnchors?.cockpit, `${kind} must expose camAnchors`);
    assert.equal(typeof rig.setNumber, 'function', `${kind} must expose setNumber`);
    assert.equal(typeof rig.setPart, 'function', `${kind} must expose setPart`);
    rig.setNumber(42);
    for (const slot of expectedSlots) {
      assert.equal(rig.slots[slot].children.length, 1, `${kind} slot ${slot} must have 1 mounted child`);
      assert.ok(rig.slots[slot].children[0].children.length > 0, `${kind} slot ${slot} must contain procedural geometry`);
    }
    const customPart = new Group();
    customPart.name = 'customTestPart';
    assert.equal(rig.setPart(testSlot, customPart), true, `${kind} setPart must accept custom Object3D`);
    assert.equal(rig.slots[testSlot].children[0], customPart);
    assert.equal(rig.setPart(testSlot, 'default'), true, `${kind} setPart must restore default`);
  }
}

// A rival's rear wing must keep the same silhouette on short and long circuits.
for (const kind of ['proto', 'hyper']) {
  const wing = L => {
    const points = [];
    const rig = buildCarMesh(kind, L, '#2266cc', '#ffffff');
    rig.group.traverse(mesh => {
      if (mesh.material) assert.equal(typeof mesh.material.dispose, 'function', kind + ' material must support class changes');
    });
    rig.slots.rearWing.traverse(mesh => {
      const positions = mesh.geometry?.attributes.position?.array;
      if (positions) for (const p of positions) points.push(p / L);
    });
    return points;
  };
  const short = wing(4), long = wing(.15);
  assert.ok(short.length && short.every((p, i) => Math.abs(p - long[i]) < 1e-5), kind + ' wing scale');
}

// 8. Verify PART_SPECS export, multi-stage slot deformation/stubs, and real-part debris meshes
{
  assert.ok(PART_SPECS && PART_SPECS.gp?.frontWing?.default, 'PART_SPECS must be exported alongside CAR_PART_REGISTRY');
  assert.equal(typeof getPartSpec, 'function', 'getPartSpec must be exported');
  assert.equal(typeof applySlotDamageVisuals, 'function', 'applySlotDamageVisuals must be exported');
  assert.equal(typeof buildDebrisPartMesh, 'function', 'buildDebrisPartMesh must be exported');

  const gt = buildCarMesh('gt', 4.6, '#cc2222', '#ffffff');
  const spAnchor = gt.slots.splitter;
  const spPart = spAnchor.children[0];
  assert.ok(spPart.userData.crumpledStub, 'GT splitter must have pre-built crumpledStub');
  // Intact (D = 0)
  gt.updateRig({ v: 30, slotDmg: { splitter: { D: 0, intact: true, detached: false, biasSign: 1 } } }, 0.016, 1, 4.6);
  assert.equal(spAnchor.visible, true);
  assert.equal(spAnchor.rotation.x, 0);
  assert.equal(spPart.userData.crumpledStub.visible, false);
  // Deformed (0 < D < 0.5): progressive tilt/shift, intact visible, stub hidden
  gt.updateRig({ v: 30, slotDmg: { splitter: { D: 0.3, intact: true, detached: false, biasSign: 1 } } }, 0.016, 1, 4.6);
  assert.equal(spAnchor.visible, true);
  assert.ok(Math.abs(spAnchor.rotation.x) > 0.02, 'deformed slot anchor must tilt');
  assert.ok(Math.abs(spAnchor.position.x) > 0.005, 'deformed slot anchor must shift');
  assert.equal(spPart.userData.crumpledStub.visible, false, 'crumpledStub stays hidden below D=0.5');
  // Heavy damage (0.5 <= D < 1): swap to crumpledStub
  gt.updateRig({ v: 30, slotDmg: { splitter: { D: 0.7, intact: true, detached: false, biasSign: 1 } } }, 0.016, 1, 4.6);
  assert.equal(spAnchor.visible, true);
  assert.equal(spPart.userData.crumpledStub.visible, true, 'crumpledStub must show at D >= 0.5');
  assert.equal(spPart.userData.intactChildren[0].visible, false, 'intact geometry must hide at D >= 0.5 on detachable slot');
  const flutter = (time, v, jolt = 0) => {
    gt.updateRig({ time, v, jolt, slotDmg: { splitter: { D: 0.7, loose: true } } });
    return spAnchor.rotation.z;
  };
  const rest = flutter(0, 0), fast = flutter(0.01, 60);
  assert(Math.abs(fast - rest) > 3.9 * Math.abs(flutter(0.01, 30) - rest));
  assert.equal(flutter(0.01, 0, 1), fast);
  assert.equal(flutter(0, 60), rest);
  assert(spPart.userData.intactChildren[0].visible);
  // Detached (D >= 1): anchor hidden
  gt.updateRig({ v: 30, slotDmg: { splitter: { D: 1, intact: false, detached: true, biasSign: 1 } } }, 0.016, 1, 4.6);
  assert.equal(spAnchor.visible, false, 'detached slot anchor must hide');

  // Real-part debris mesh & shattered shard fallback
  for (const [k, sl] of [['gp', 'frontWing'], ['gt', 'splitter'], ['stock', 'frontBumper'], ['gp', 'wheels']]) {
    const mReal = buildDebrisPartMesh(k, sl, 'default', 4.8, '#e3261b', '#ffffff', 'wing', false);
    assert.ok(mReal && mReal.children.length > 0, `buildDebrisPartMesh(${k}, ${sl}) must build real part group`);
  }
  const mShard = buildDebrisPartMesh('gp', 'frontWing', 'default', 4.8, '#e3261b', '#ffffff', 'carbon', true);
  assert.ok(mShard && mShard.geometry, 'shattered debris must use shared shard geometry');
  const scaled = buildDebrisPartMesh('gp', 'frontWing', 'default', 0.24, '#e3261b', '#ffffff', 'carbon', true);
  assert.ok(Math.abs(scaled.scale.x * 20 - mShard.scale.x) < 1e-6, 'shards scale with circuit world units');
  assert.equal(mShard.material, buildDebrisPartMesh('gp', 'rearWing', 'default', 4.8, '#ffffff', '#000000', 'carbon', true).material);
}

// 9. Verify mergeStaticMeshes batches matching materials, bakes transforms, and respects skip/numDecal/visibility
{
  const g = new Group();
  const matA = new MeshStandardMaterial({ color: 0xff0000 });
  const matB = new MeshStandardMaterial({ color: 0x00ff00 });
  const m1 = new Mesh(new BoxGeometry(1, 1, 1), matA);
  m1.position.set(2, 0, 0);
  const sub = new Group();
  sub.position.set(0, 3, 0);
  const m2 = new Mesh(new BoxGeometry(1, 1, 1), matA);
  m2.position.set(1, 0, 0);
  sub.add(m2);
  const mSkip = new Mesh(new BoxGeometry(1, 1, 1), matA);
  mSkip.userData.numDecal = true;
  const mHidden = new Mesh(new BoxGeometry(1, 1, 1), matA);
  mHidden.visible = false;
  const mOther = new Mesh(new BoxGeometry(1, 1, 1), matB);
  g.add(m1, sub, mSkip, mHidden, mOther);

  mergeStaticMeshes(g);
  const visibleMeshes = [];
  g.traverse(ch => { if (ch.geometry && ch.visible !== false) visibleMeshes.push(ch); });
  assert.equal(visibleMeshes.length, 3, 'two matA meshes merge into 1, leaving merged matA + numDecal + matB');
  const mergedA = visibleMeshes.find(m => m.material === matA && !m.userData.numDecal);
  assert.ok(mergedA && mergedA.geometry.getAttribute('position').count === 16, 'merged BoxGeometries retain all 16 vertices');
  const posArr = mergedA.geometry.getAttribute('position').array;
  for (let i = 0; i < posArr.length; i++) assert.ok(Number.isFinite(posArr[i]), 'merged vertices must be finite');
}

// 7. Impact vertex denting (permanent, one normal recompute per impact) and 3-stage corner visuals
{
  const rig = buildCarMesh('gp', 5.0, '#e3261b', '#f3f3f1', { num: 7 });
  const part = rig.slots.sidepods.children[0];
  const meshes = [];
  const walk = n => {
    if (String(n.name || '').startsWith('stub:') || n.userData?.numDecal) return;
    if (n.geometry?.attributes?.position) meshes.push(n);
    (n.children || []).forEach(walk);
  };
  walk(part);
  assert.ok(meshes.length > 0, 'sidepods must contain meshes');
  const before = meshes.map(m => Float32Array.from(m.geometry.attributes.position.array));
  let normalCalls = 0;
  for (const m of meshes) {
    const g = m.geometry, orig = g.computeVertexNormals.bind(g);
    g.computeVertexNormals = () => { normalCalls++; orig(); };
  }
  const dmg = { D: 0.5, dentVer: 1, dents: [{ lxNorm: 0, lyNorm: 0.5, nlx: 0, nly: -1, strength: 0.9, radius: 0.44, seed: 3 }] };
  applySlotDamageVisuals(rig.slots, { sidepods: dmg }, 'gp', 5.0, 2.25);
  let moved = 0, dz = 0;
  meshes.forEach((m, mi) => {
    const a = m.geometry.attributes.position.array;
    for (let i = 0; i < a.length; i += 3) {
      if (a[i] !== before[mi][i] || a[i + 1] !== before[mi][i + 1] || a[i + 2] !== before[mi][i + 2]) { moved++; dz += a[i + 2] - before[mi][i + 2]; }
    }
  });
  assert.ok(moved > 0, 'impact must move vertices');
  assert.ok(dz < 0, `dent must push vertices inward along the impulse normal (sum dz=${dz})`);
  assert.ok(normalCalls > 0 && normalCalls <= meshes.length, 'normals recomputed once per mesh on the impact frame');
  const callsAfterHit = normalCalls;
  applySlotDamageVisuals(rig.slots, { sidepods: dmg }, 'gp', 5.0, 2.25);
  assert.equal(normalCalls, callsAfterHit, 'same dentVer must not recompute normals again');
  applySlotDamageVisuals(rig.slots, { sidepods: { D: 0, dentVer: 0, dents: [] } }, 'gp', 5.0, 2.25);
  meshes.forEach((m, mi) => {
    const a = m.geometry.attributes.position.array;
    for (let i = 0; i < a.length; i++) assert.equal(a[i], before[mi][i], 'repair must restore original vertices');
  });

  // Stage 1 crooked camber/toe, Stage 2 collapsed wheel + snapped upper wishbone
  const dmgSet = [{}, {}, { stage: 2, collapsed: true, camber: 0.4, toe: 0.1, locked: true, D: 0.8 }, { stage: 1, D: 0.3, camber: 0.1, toe: 0.05 }];
  rig.updateRig({ steer: 0, v: 20, cornerDmg: dmgSet }, 0.05, 1, 5.0);
  assert.ok(rig.wheels[2].position.y > 0, 'collapsed wheel must be pulled up');
  assert.ok(Math.abs(rig.wheels[2].rotation.x) > 0.3, 'collapsed wheel must have extreme camber');
  const s1 = Math.abs(rig.wheels[3].rotation.x);
  assert.ok(s1 >= 0.08 && s1 <= 0.25, `bent wheel must have crooked camber (got ${s1})`);
  const lk = rig.slots.suspension.children[0].userData.cornerLinks;
  assert.equal(lk[2].topF.visible, false, 'Stage 2 corner upper wishbone must be snapped (hidden)');
  assert.equal(lk[0].topF.visible, true, 'healthy corner keeps its wishbone');
  rig.updateRig({ steer: 0, v: 20, cornerDmg: [{}, {}, {}, {}] }, 0.05, 1, 5.0);
  assert.equal(rig.wheels[3].rotation.x, 0, 'repaired wheel camber must reset');

  const gt = buildCarMesh('gt', 4.6, '#00a3e0', '#ffffff');
  const baseY = gt.wheels[2].position.y;
  gt.updateRig({ v: 20, cornerDmg: [{}, {}, { stage: 2, collapsed: true, camber: 0.4, D: 0.8 }, {}] }, 0.05, 1, 4.6);
  assert.ok(gt.wheels[2].position.y !== baseY, 'closed-wheel collapsed corner must drop/raise the wheel');
  gt.updateRig({ v: 20, cornerDmg: [{}, {}, {}, {}] }, 0.05, 1, 4.6);
  assert.equal(gt.wheels[2].position.y, baseY, 'closed-wheel repair restores wheel height');
}

// 9. Visual-only suspension amplification, roll/pitch center, planted wheels, and kerb/grass jolts
{
  const isDescendant = (root, target) => {
    let found = false;
    root.traverse(n => { if (n === target) found = true; });
    return found;
  };

  const results = {};
  for (const kind of ['gp', 'formula', 'gt']) {
    const L = kind === 'gp' ? 5.5 : kind === 'formula' ? 4.8 : 4.6;
    const rig = buildCarMesh(kind, L, '#e10600', '#ffffff');
    const cfg = SUSPENSION_VIS[kind];
    assert.ok(rig.chassisPivot && rig.chassisGroup, `${kind} must expose chassisPivot and chassisGroup`);
    assert.ok(rig.chassisPivot.position.y > 0, `${kind} roll/pitch center must sit above ground`);
    assert.ok(Math.abs(rig.chassisGroup.position.y + rig.chassisPivot.position.y) < 1e-9, `${kind} chassisGroup must cancel pivot offset`);
    // Wheels must NOT be inside chassisPivot (planted on road plane, independent of body roll/pitch)
    assert.equal(isDescendant(rig.chassisPivot, rig.slots.wheels), false, `${kind} wheels must not inherit chassis roll/pitch`);
    assert.equal(rig.group.children.includes(rig.slots.wheels), true, `${kind} wheels must mount on unsprung root group`);

    // Moderate cornering + heavy braking: check per-class amplification and correct signs
    rig.updateRig({ v: 55, roll: 0.03, pitch: -0.015, heave: -0.006, wheelGroundZ: [0, 0, 0, 0], wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'] }, 0.016, 1, L);
    const visRoll = -rig.chassisPivot.rotation.x;
    const visPitch = rig.chassisPivot.rotation.z;
    assert.ok(Math.abs(visRoll - 0.03 * cfg.rollMul) < 1e-4, `${kind} visual roll must amplify by ${cfg.rollMul}x (got ${visRoll})`);
    assert.ok(Math.abs(visPitch - (-0.015 * cfg.pitchMul)) < 1e-4, `${kind} visual brake dive must amplify by ${cfg.pitchMul}x (got ${visPitch})`);
    // Planted wheels stay at y=0 on flat asphalt
    for (let wi = 0; wi < 4; wi++) {
      assert.equal(rig.wheels[wi].position.y, 0, `${kind} wheel ${wi} must stay planted on flat asphalt`);
    }
    results[kind] = { visRoll, visPitch };

    // Extreme input: verify clamp + ground clearance guard prevents clipping
    rig.updateRig({ v: 60, roll: 0.18, pitch: -0.12, heave: -0.08, wheelGroundZ: [0, 0, 0, 0], wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'] }, 0.016, 1, L);
    const maxR = -rig.chassisPivot.rotation.x;
    const maxP = rig.chassisPivot.rotation.z;
    assert.ok(maxR <= cfg.maxRoll + 1e-6, `${kind} visual roll must clamp to maxRoll`);
    assert.ok(Math.abs(maxP) <= cfg.maxPitch + 1e-6, `${kind} visual pitch must clamp to maxPitch`);
    const heave = rig.chassisPivot.position.y - L * cfg.pivotY;
    const W = L * (kind === 'gp' ? 0.40 : kind === 'formula' ? 0.42 : 0.47);
    const lowestY = L * cfg.clearance + heave - W * cfg.halfBodyW * Math.abs(Math.sin(maxR)) - L * cfg.halfBodyL * Math.abs(Math.sin(maxP));
    assert.ok(lowestY >= L * 0.0029, `${kind} bodywork must never clip into ground (lowestY=${lowestY.toFixed(5)})`);

    // Single-wheel FL kerb strike: FL wheel climbs kerb, other 3 stay flat, chassis jolts FL up (+roll, +pitch, +heave)
    const kerbRig = buildCarMesh(kind, L, '#e10600', '#ffffff');
    kerbRig.updateRig({ v: 45, roll: 0, pitch: 0, heave: 0, wheelGroundZ: [0, 0, 0, 0], wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'] }, 0.016, 1, L);
    kerbRig.updateRig({ v: 45, roll: 0, pitch: 0, heave: 0, wheelGroundZ: [0.055, 0, 0, 0], wheelSurf: ['kerb', 'asphalt', 'asphalt', 'asphalt'] }, 0.016, 1, L);
    assert.ok(kerbRig.wheels[0].position.y > 0.03, `${kind} FL wheel must climb kerb height`);
    assert.equal(kerbRig.wheels[1].position.y, 0, `${kind} FR wheel must stay flat on asphalt`);
    assert.equal(kerbRig.wheels[2].position.y, 0, `${kind} RL wheel must stay flat on asphalt`);
    assert.equal(kerbRig.wheels[3].position.y, 0, `${kind} RR wheel must stay flat on asphalt`);
    assert.ok(-kerbRig.chassisPivot.rotation.x > 0.004, `${kind} FL kerb hit must jolt chassis roll (+roll / left up)`);
    assert.ok(kerbRig.chassisPivot.rotation.z > 0.001, `${kind} FL kerb hit must jolt chassis pitch (+pitch / nose up)`);
    assert.ok(kerbRig.chassisPivot.position.y > L * cfg.pivotY, `${kind} FL kerb hit must jolt chassis heave upward`);

    // Grass transition on FR wheel jolts corresponding corner
    const grassRig = buildCarMesh(kind, L, '#e10600', '#ffffff');
    grassRig.updateRig({ v: 40, roll: 0, pitch: 0, heave: 0, wheelGroundZ: [0, 0, 0, 0], wheelSurf: ['asphalt', 'asphalt', 'asphalt', 'asphalt'] }, 0.016, 1, L);
    grassRig.updateRig({ v: 40, roll: 0, pitch: 0, heave: 0, wheelGroundZ: [0, 0, 0, 0], wheelSurf: ['asphalt', 'grass', 'asphalt', 'asphalt'] }, 0.016, 1, L);
    assert.ok(Math.abs(grassRig.chassisPivot.rotation.x) > 0.002, `${kind} FR grass transition must jolt chassis roll`);
  }

  // Class stiffness hierarchy: GT3 > F4 > GP for identical physics input
  assert.ok(results.gt.visRoll > results.formula.visRoll && results.formula.visRoll > results.gp.visRoll,
    `visual roll must follow GT3 > F4 > GP (got gt=${results.gt.visRoll}, f4=${results.formula.visRoll}, gp=${results.gp.visRoll})`);

  // Rigid tumble blend: 0 during normal driving, 1 during flip/airborne crash
  assert.equal(computeRigidTumbleBlend(0.08, -0.04, 0.05), 0, 'normal driving must have zero rigid tumble blend');
  assert.equal(computeRigidTumbleBlend(1.2, 0.0, 0.0), 1, 'flipped car must have full rigid tumble blend');
  assert.equal(computeRigidTumbleBlend(0.0, 0.0, 0.5), 1, 'airborne car must have full rigid tumble blend');
}

console.log('cars3d-test: all assertions passed');

for (const kind of ['gp', 'formula', 'indy', 'gt', 'proto', 'hyper', 'stock', 'truck', 'kart']) {
  const rig = buildCarMesh(kind, 5, '#abcdef', '#ff0000');
  const light = createVehicleLights(rig);
  const car = { v: 65, in: { brk: 1, thr: 0 }, drivetrain: { shiftCount: 0, lastShiftDir: 1 } };
  const discs = rig.wheels.map(w => w.userData.disc);
  let tip;
  rig.group.traverse(o => { if (o.material?.userData?.hotTip) tip = o.material; });
  assert.ok(tip, kind);
  light(car, 0, 0);
  light(car, 0.9, 0);
  const peak = discs[0].emissiveIntensity;
  assert.ok(peak > discs[3].emissiveIntensity && peak > 0);
  car.in = { brk: 0, thr: 1 };
  car.drivetrain.shiftCount++;
  light(car, 1.2, 1);
  assert.ok(tip.emissiveIntensity > 8 && discs[0].emissiveIntensity < peak);
  light(car, 1.4, 1);
  assert.ok(tip.emissiveIntensity > 0 && tip.emissiveIntensity < 3);
  light(car, 0, 0);
  assert.equal(tip.emissiveIntensity + discs[0].emissiveIntensity, 0);
}
