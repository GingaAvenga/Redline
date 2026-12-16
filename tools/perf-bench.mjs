// Reusable headless performance benchmark for Redline (Phases 1-5).
// Measures car draws/build, track build/draws/tris, FX draws/churn, render/HUD frame time, sim ms/step, and acoustics.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { audioBudget } from './audio-budget.mjs';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { TIER } from '../js/data.js';
import * as tracksMod from '../js/tracks.js';
import * as tracksideMod from '../js/trackside.js';
import * as simControlMod from '../js/sim-control.js';
import * as dataMod from '../js/data.js';
import * as geometryMod from '../js/geometry.js';
import * as renderEnvMod from '../js/render-env.js';
import * as renderArtMod from '../js/render-art.js';
import * as track3dMathMod from '../js/track3d-math.js';
import { newRace, grid, step } from '../js/sim.js';
import { playerStats, aiStats, driverTraits, ARCHETYPES } from '../js/skills.js';
import { buildAcousticWorld, computeVirtualMic, solveCarAcoustics } from '../js/acoustics.js';

const { geo } = geometryMod;
const { TRACKS } = tracksMod;
const ARCHS = Object.keys(ARCHETYPES);

function createMockCanvasEnv() {
  const stats = { ctxCalls: 0, canvases: 0, measureTextCalls: 0 };
  const makeCtx = () => {
    const ctx = {
      fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
      globalAlpha: 1, globalCompositeOperation: 'source-over', font: '', textAlign: 'start', textBaseline: 'alphabetic',
      createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
      putImageData() { stats.ctxCalls++; },
      createLinearGradient() { return { addColorStop() {} }; },
      createRadialGradient() { return { addColorStop() {} }; },
      measureText(t) { stats.measureTextCalls++; return { width: String(t).length * 6 }; },
    };
    const ops = [
      'setTransform', 'save', 'restore', 'beginPath', 'closePath', 'moveTo', 'lineTo',
      'rect', 'roundRect', 'arc', 'ellipse', 'fill', 'stroke', 'clip', 'fillRect',
      'strokeRect', 'clearRect', 'translate', 'rotate', 'scale', 'setLineDash',
      'fillText', 'strokeText', 'quadraticCurveTo', 'bezierCurveTo', 'arcTo', 'drawImage',
    ];
    for (const op of ops) ctx[op] = () => { stats.ctxCalls++; };
    return ctx;
  };
  const makeEl = tag => ({
    tagName: tag.toUpperCase(),
    width: 256,
    height: 256,
    clientWidth: 1280,
    clientHeight: 720,
    style: {},
    classList: { contains: () => false },
    querySelectorAll: () => [],
    addEventListener() {},
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    getContext: () => makeCtx(),
    parentElement: null,
  });
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') stats.canvases++;
      const el = makeEl(tag);
      if (tag === 'canvas') el.parentElement = { clientWidth: 1280, clientHeight: 720, appendChild() {} };
      return el;
    },
    getElementById: () => null,
  };
  globalThis.window = { devicePixelRatio: 1 };
  return stats;
}

function createThreeBenchMock() {
  const counts = { materialsCreated: 0, materialsDisposed: 0, texturesCreated: 0, projMatrixUpdates: 0 };

  class Vector2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    set(x, y) { this.x = x; this.y = y; return this; }
  }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s) { this.x = this.y = this.z = s; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    addVectors(a, b) { this.x = a.x + b.x; this.y = a.y + b.y; this.z = a.z + b.z; return this; }
    subVectors(a, b) { this.x = a.x - b.x; this.y = a.y - b.y; this.z = a.z - b.z; return this; }
    crossVectors(a, b) {
      this.x = a.y * b.z - a.z * b.y;
      this.y = a.z * b.x - a.x * b.z;
      this.z = a.x * b.y - a.y * b.x;
      return this;
    }
    multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
    length() { return Math.hypot(this.x, this.y, this.z); }
    normalize() { const l = this.length() || 1; this.x /= l; this.y /= l; this.z /= l; return this; }
    clone() { return new Vector3(this.x, this.y, this.z); }
    distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
    lerpVectors(a, b, t) { return this.copy(a).lerp(b, t); }
    lerp(v, t) { return this.set(this.x + (v.x - this.x) * t, this.y + (v.y - this.y) * t, this.z + (v.z - this.z) * t); }
    applyQuaternion(q) {
      const x = this.x, y = this.y, z = this.z;
      const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
      const ix = qw * x + qy * z - qz * y;
      const iy = qw * y + qz * x - qx * z;
      const iz = qw * z + qx * y - qy * x;
      const iw = -qx * x - qy * y - qz * z;
      this.x = ix * qw + iw * -qx + iy * -qz - iz * -qy;
      this.y = iy * qw + iw * -qy + iz * -qx - ix * -qz;
      this.z = iz * qw + iw * -qz + ix * -qy - iy * -qx;
      return this;
    }
    project(cam) {
      const dx = this.x - (cam?.position?.x || 0);
      const dy = this.y - (cam?.position?.y || 0);
      const dz = this.z - (cam?.position?.z || 0);
      this.x = dx * 0.01; this.y = dy * 0.01; this.z = Math.max(-0.9, Math.min(0.9, dz * 0.001));
      return this;
    }
  }
  class Vector4 {
    constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; }
    set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  }
  class Euler {
    constructor(x = 0, y = 0, z = 0, order = 'XYZ') { this.x = x; this.y = y; this.z = z; this.order = order; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  }
  class Quaternion {
    constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
    setFromEuler(e) {
      const c1 = Math.cos(e.x * 0.5), c2 = Math.cos(e.y * 0.5), c3 = Math.cos(e.z * 0.5);
      const s1 = Math.sin(e.x * 0.5), s2 = Math.sin(e.y * 0.5), s3 = Math.sin(e.z * 0.5);
      this.x = s1 * c2 * c3 + c1 * s2 * s3;
      this.y = c1 * s2 * c3 - s1 * c2 * s3;
      this.z = c1 * c2 * s3 + s1 * s2 * c3;
      this.w = c1 * c2 * c3 - s1 * s2 * s3;
      return this;
    }
    copy(q) { return Object.assign(this, q); }
    setFromUnitVectors(u, v) {
      const r = u.x * v.x + u.y * v.y + u.z * v.z + 1;
      if (r < 1e-6) { this.x = 1; this.y = 0; this.z = 0; this.w = 0; }
      else {
        this.x = u.y * v.z - u.z * v.y;
        this.y = u.z * v.x - u.x * v.z;
        this.z = u.x * v.y - u.y * v.x;
        this.w = r;
      }
      const l = Math.hypot(this.x, this.y, this.z, this.w) || 1;
      this.x /= l; this.y /= l; this.z /= l; this.w /= l;
      return this;
    }
  }
  class Matrix4 {
    constructor() { this.elements = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]); }
    compose(pos, q, scale) {
      const e = this.elements;
      const x = q.x, y = q.y, z = q.z, w = q.w;
      const x2 = x + x, y2 = y + y, z2 = z + z;
      const xx = x * x2, xy = x * y2, xz = x * z2;
      const yy = y * y2, yz = y * z2, zz = z * z2;
      const wx = w * x2, wy = w * y2, wz = w * z2;
      const sx = scale.x, sy = scale.y, sz = scale.z;
      e[0] = (1 - (yy + zz)) * sx; e[1] = (xy + wz) * sx; e[2] = (xz - wy) * sx; e[3] = 0;
      e[4] = (xy - wz) * sy; e[5] = (1 - (xx + zz)) * sy; e[6] = (yz + wx) * sy; e[7] = 0;
      e[8] = (xz + wy) * sz; e[9] = (yz - wx) * sz; e[10] = (1 - (xx + yy)) * sz; e[11] = 0;
      e[12] = pos.x; e[13] = pos.y; e[14] = pos.z; e[15] = 1;
      return this;
    }
    makeRotationX(t) {
      const c = Math.cos(t), s = Math.sin(t);
      this.elements.set([1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1]); return this;
    }
    makeRotationY(t) {
      const c = Math.cos(t), s = Math.sin(t);
      this.elements.set([c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1]); return this;
    }
    makeRotationZ(t) {
      const c = Math.cos(t), s = Math.sin(t);
      this.elements.set([c,s,0,0, -s,c,0,0, 0,0,1,0, 0,0,0,1]); return this;
    }
    makeTranslation(x, y, z) { this.elements.set([1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,z,1]); return this; }
    makeScale(x, y, z) { this.elements.set([x,0,0,0, 0,y,0,0, 0,0,z,0, 0,0,0,1]); return this; }
  }
  class Color {
    constructor(c = 0xffffff) { this.r = 1; this.g = 1; this.b = 1; this.set(c); }
    set(c) {
      if (typeof c === 'number') {
        this.r = ((c >> 16) & 255) / 255; this.g = ((c >> 8) & 255) / 255; this.b = (c & 255) / 255;
      } else if (typeof c === 'string' && c[0] === '#') {
        const n = parseInt(c.slice(1, 7), 16) || 0;
        this.r = ((n >> 16) & 255) / 255; this.g = ((n >> 8) & 255) / 255; this.b = (n & 255) / 255;
      } else if (c && typeof c === 'object') {
        this.r = c.r ?? 1; this.g = c.g ?? 1; this.b = c.b ?? 1;
      }
      return this;
    }
    setHex(h) { return this.set(h); }
    clone() { return new Color(this); }
    multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; }
    lerp(other, t) {
      this.r += (other.r - this.r) * t; this.g += (other.g - this.g) * t; this.b += (other.b - this.b) * t;
      return this;
    }
  }
  class BufferAttribute {
    constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; this.needsUpdate = false; }
    setUsage() { return this; }
    getX(i) { return this.array[i * this.itemSize]; }
    getY(i) { return this.array[i * this.itemSize + 1]; }
    getZ(i) { return this.array[i * this.itemSize + 2]; }
    setXYZ(i, x, y, z) { const o = i * this.itemSize; this.array[o] = x; this.array[o + 1] = y; this.array[o + 2] = z; }
  }
  class Float32BufferAttribute extends BufferAttribute { constructor(arr, itemSize) { super(new Float32Array(arr), itemSize); } }
  class InstancedBufferAttribute extends BufferAttribute { constructor(arr, itemSize) { super(arr, itemSize); } }

  const transformBuf = (arr, fn) => {
    for (let i = 0; i < arr.length; i += 3) {
      const [x, y, z] = fn(arr[i], arr[i + 1], arr[i + 2]);
      arr[i] = x; arr[i + 1] = y; arr[i + 2] = z;
    }
  };
  class BufferGeometry {
    setDrawRange(start, count) { this.drawRange = { start, count }; }
    constructor() { this.attributes = {}; this.index = null; this.userData = {}; }
    setAttribute(name, attr) { this.attributes[name] = attr; return this; }
    getAttribute(name) { return this.attributes[name]; }
    setIndex(idx) { this.index = Array.isArray(idx) ? new BufferAttribute(new Uint32Array(idx), 1) : idx; return this; }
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
          for (const vi of [a, b, c]) { norm[vi * 3] += nx; norm[vi * 3 + 1] += ny; norm[vi * 3 + 2] += nz; }
        }
      }
      for (let i = 0; i < norm.length; i += 3) {
        const l = Math.hypot(norm[i], norm[i + 1], norm[i + 2]) || 1;
        norm[i] /= l; norm[i + 1] /= l; norm[i + 2] /= l;
      }
      this.attributes.normal = new BufferAttribute(norm, 3);
    }
    rotateX(a) {
      const c = Math.cos(a), s = Math.sin(a);
      if (this.attributes.position) transformBuf(this.attributes.position.array, (x, y, z) => [x, y * c - z * s, y * s + z * c]);
      if (this.attributes.normal) transformBuf(this.attributes.normal.array, (x, y, z) => [x, y * c - z * s, y * s + z * c]);
      return this;
    }
    rotateY(a) {
      const c = Math.cos(a), s = Math.sin(a);
      if (this.attributes.position) transformBuf(this.attributes.position.array, (x, y, z) => [x * c + z * s, y, -x * s + z * c]);
      if (this.attributes.normal) transformBuf(this.attributes.normal.array, (x, y, z) => [x * c + z * s, y, -x * s + z * c]);
      return this;
    }
    rotateZ(a) {
      const c = Math.cos(a), s = Math.sin(a);
      if (this.attributes.position) transformBuf(this.attributes.position.array, (x, y, z) => [x * c - y * s, x * s + y * c, z]);
      if (this.attributes.normal) transformBuf(this.attributes.normal.array, (x, y, z) => [x * c - y * s, x * s + y * c, z]);
      return this;
    }
    translate(tx, ty, tz) {
      if (this.attributes.position) transformBuf(this.attributes.position.array, (x, y, z) => [x + tx, y + ty, z + tz]);
      return this;
    }
    scale(sx, sy, sz) {
      if (this.attributes.position) transformBuf(this.attributes.position.array, (x, y, z) => [x * sx, y * sy, z * sz]);
      return this;
    }
    applyMatrix4(m) {
      const e = m.elements;
      if (this.attributes.position) {
        transformBuf(this.attributes.position.array, (x, y, z) => [
          e[0] * x + e[4] * y + e[8] * z + e[12],
          e[1] * x + e[5] * y + e[9] * z + e[13],
          e[2] * x + e[6] * y + e[10] * z + e[14],
        ]);
      }
      if (this.attributes.normal) {
        transformBuf(this.attributes.normal.array, (x, y, z) => {
          const nx = e[0] * x + e[4] * y + e[8] * z;
          const ny = e[1] * x + e[5] * y + e[9] * z;
          const nz = e[2] * x + e[6] * y + e[10] * z;
          const l = Math.hypot(nx, ny, nz) || 1;
          return [nx / l, ny / l, nz / l];
        });
      }
      return this;
    }
    clone() {
      const g = new BufferGeometry();
      for (const [k, attr] of Object.entries(this.attributes)) {
        g.attributes[k] = new BufferAttribute(new attr.array.constructor(attr.array), attr.itemSize);
      }
      if (this.index) g.index = new BufferAttribute(new this.index.array.constructor(this.index.array), 1);
      return g;
    }
    dispose() {}
  }

  function makeStubGeo(nVerts, idxArr, posArr, normArr, uvArr) {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(posArr, 3));
    g.setAttribute('normal', new Float32BufferAttribute(normArr || new Array(nVerts * 3).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    g.setAttribute('uv', new Float32BufferAttribute(uvArr || new Array(nVerts * 2).fill(0), 2));
    g.setIndex(idxArr);
    return g;
  }

  class PlaneGeometry extends BufferGeometry {
    constructor(w = 1, h = 1) {
      super();
      const hw = w * 0.5, hh = h * 0.5;
      this.setAttribute('position', new Float32BufferAttribute([-hw, -hh, 0, hw, -hh, 0, hw, hh, 0, -hw, hh, 0], 3));
      this.setAttribute('normal', new Float32BufferAttribute([0,0,1, 0,0,1, 0,0,1, 0,0,1], 3));
      this.setAttribute('uv', new Float32BufferAttribute([0,0, 1,0, 1,1, 0,1], 2));
      this.setIndex([0, 1, 2, 0, 2, 3]);
    }
  }
  class BoxGeometry extends BufferGeometry {
    constructor(w = 1, h = 1, d = 1) {
      super();
      const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
      this.setAttribute('position', new Float32BufferAttribute([
        -hw,-hh,-hd, hw,-hh,-hd, hw,hh,-hd, -hw,hh,-hd,
        -hw,-hh, hd, hw,-hh, hd, hw,hh, hd, -hw,hh, hd,
      ], 3));
      this.setAttribute('normal', new Float32BufferAttribute([
        0,0,-1, 0,0,-1, 0,0,-1, 0,0,-1,
        0,0, 1, 0,0, 1, 0,0, 1, 0,0, 1,
      ], 3));
      this.setAttribute('uv', new Float32BufferAttribute(new Array(16).fill(0), 2));
      this.setIndex([
        0,2,1, 0,3,2, 4,5,6, 4,6,7,
        0,1,5, 0,5,4, 2,3,7, 2,7,6,
        1,2,6, 1,6,5, 3,0,4, 3,4,7,
      ]);
    }
  }
  class CylinderGeometry extends BufferGeometry {
    constructor(rt = 1, rb = 1, h = 1, seg = 8) {
      super();
      const s = Math.max(3, seg);
      const pos = [], norm = [], uv = [], idx = [];
      const hh = h * 0.5;
      for (let i = 0; i <= s; i++) {
        const a = (i / s) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        pos.push(ca * rt, hh, sa * rt, ca * rb, -hh, sa * rb);
        norm.push(ca, 0, sa, ca, 0, sa);
        uv.push(i / s, 1, i / s, 0);
        if (i < s) {
          const b = i * 2;
          idx.push(b, b + 1, b + 3, b, b + 3, b + 2);
        }
      }
      this.setAttribute('position', new Float32BufferAttribute(pos, 3));
      this.setAttribute('normal', new Float32BufferAttribute(norm, 3));
      this.setAttribute('uv', new Float32BufferAttribute(uv, 2));
      this.setIndex(idx);
    }
  }
  class SphereGeometry extends CylinderGeometry { constructor(r = 1, w = 8, h = 6) { super(r, r, r * 2, w); } }
  class ConeGeometry extends CylinderGeometry { constructor(r = 1, h = 1, s = 8) { super(0, r, h, s); } }
  class CircleGeometry extends CylinderGeometry { constructor(r = 1, s = 12) { super(r, r, 0, s); } }
  class RingGeometry extends CylinderGeometry { constructor(ri = 0.5, ro = 1, s = 16) { super(ro, ri, 0, s); } }
  class TorusGeometry extends CylinderGeometry { constructor(r = 1, t = 0.2, rs = 6, ts = 12) { super(r, r, t * 2, ts); } }
  class LatheGeometry extends CylinderGeometry { constructor(pts, s = 12) { super(pts?.[0]?.x || 0.3, pts?.[pts.length - 1]?.x || 0.3, 0.2, s); } }
  class ExtrudeGeometry extends BoxGeometry { constructor() { super(0.2, 0.2, 0.05); } }
  class TubeGeometry extends CylinderGeometry { constructor() { super(0.02, 0.02, 0.4, 6); } }
  class IcosahedronGeometry extends SphereGeometry { constructor(r = 1) { super(r, 6, 4); } }
  class Shape { moveTo() {} lineTo() {} closePath() {} }
  class CatmullRomCurve3 { constructor(pts) { this.pts = pts; } }

  class Texture {
    constructor() { this.repeat = new Vector2(1, 1); this.userData = {}; this.disposed = false; counts.texturesCreated++; }
    clone() { const t = new Texture(); t.repeat.set(this.repeat.x, this.repeat.y); return t; }
    dispose() { this.disposed = true; }
  }
  class CanvasTexture extends Texture { constructor(img) { super(); this.image = img; } }
  class DataTexture extends Texture { constructor(data, w, h) { super(); this.data = data; this.width = w; this.height = h; } }

  class Material {
    constructor(opts = {}) {
      counts.materialsCreated++;
      Object.assign(this, opts);
      this.color = new Color(opts.color ?? 0xffffff);
      this.emissive = new Color(opts.emissive ?? 0x000000);
      this.userData = {};
    }
    clone() { const m = new this.constructor(this); m.color = this.color.clone(); m.emissive = this.emissive.clone(); return m; }
    dispose() { counts.materialsDisposed++; }
  }
  class MeshStandardMaterial extends Material {}
  class MeshPhysicalMaterial extends Material {}
  class MeshBasicMaterial extends Material {}
  class ShaderMaterial extends Material {}
  class SpriteMaterial extends Material {}
  class LineBasicMaterial extends Material {}

  class Object3D {
    constructor() {
      this.isObject3D = true;
      this.children = [];
      this.position = new Vector3();
      this.up = new Vector3(0, 1, 0);
      this.rotation = new Euler();
      this.scale = new Vector3(1, 1, 1);
      this.quaternion = new Quaternion();
      this.matrix = new Matrix4();
      this.visible = true;
      this.userData = {};
      this.name = '';
      this.parent = null;
    }
    add(...objs) { for (const o of objs) { if (o) { o.parent = this; this.children.push(o); } } return this; }
    remove(o) { const i = this.children.indexOf(o); if (i >= 0) { this.children.splice(i, 1); o.parent = null; } return this; }
    updateMatrix() {
      this.quaternion.setFromEuler(this.rotation);
      this.matrix.compose(this.position, this.quaternion, this.scale);
    }
    lookAt(x, y, z) {
      const tx = typeof x === 'object' ? x.x : x, ty = typeof x === 'object' ? x.y : y, tz = typeof x === 'object' ? x.z : z;
      const dx = tx - this.position.x, dz = tz - this.position.z;
      this.rotation.y = Math.atan2(dx, dz);
      const dy = ty - this.position.y, horiz = Math.hypot(dx, dz) || 1;
      this.rotation.x = -Math.atan2(dy, horiz);
    }
    localToWorld(v) {
      for (let node = this; node; node = node.parent) {
        node.updateMatrix();
        v.applyQuaternion(node.quaternion).addVectors(v, node.position);
      }
      return v;
    }
    updateMatrixWorld() { this.updateMatrix(); }
    getWorldDirection(v) { return v.set(0, 0, -1).applyQuaternion(this.quaternion); }
    traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
  }
  class Group extends Object3D {}
  class Scene extends Object3D {}
  class Mesh extends Object3D {
    constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; this.castShadow = false; this.receiveShadow = false; }
  }
  class InstancedMesh extends Mesh {
    constructor(geometry, material, count) {
      super(geometry, material);
      this.isInstancedMesh = true;
      this.count = count;
      this.instanceMatrix = { array: new Float32Array(count * 16), needsUpdate: false };
      this.instanceColor = { array: new Float32Array(count * 3), needsUpdate: false };
    }
    setMatrixAt(i, m) { this.instanceMatrix.array.set(m.elements, i * 16); }
    setColorAt(i, c) { this.instanceColor.array[i * 3] = c.r; this.instanceColor.array[i * 3 + 1] = c.g; this.instanceColor.array[i * 3 + 2] = c.b; }
  }
  class Sprite extends Object3D { constructor(material) { super(); this.isSprite = true; this.material = material; } }
  class Line extends Object3D { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }

  class Camera extends Object3D {
    constructor() { super(); this.near = 0.1; this.far = 500; }
    updateProjectionMatrix() { counts.projMatrixUpdates++; }
  }
  class OrthographicCamera extends Camera {
    constructor(l = -1, r = 1, t = 1, b = -1, n = 0.1, f = 500) {
      super(); this.left = l; this.right = r; this.top = t; this.bottom = b; this.near = n; this.far = f;
    }
  }
  class PerspectiveCamera extends Camera {
    constructor(fov = 45, aspect = 1, near = 0.1, far = 1000) {
      super(); this.fov = fov; this.aspect = aspect; this.near = near; this.far = far;
    }
  }
  class Fog { constructor(color, near, far) { this.color = new Color(color); this.near = near; this.far = far; } }
  class HemisphereLight extends Object3D { constructor(s, g, i) { super(); this.color = new Color(s); this.groundColor = new Color(g); this.intensity = i; } }
  class DirectionalLight extends Object3D {
    constructor(c, i) {
      super();
      this.color = new Color(c); this.intensity = i;
      this.target = new Object3D();
      this.shadow = { mapSize: new Vector2(512, 512), camera: new OrthographicCamera(), bias: 0, normalBias: 0, radius: 1 };
    }
  }
  class WebGLRenderer {
    constructor() { this.shadowMap = {}; }
    setPixelRatio() {}
    setSize() {}
    render(scene, camera) { counts.scene = scene; counts.camera = camera; }
  }
  class PMREMGenerator {
    compileEquirectangularShader() {}
    fromScene() { counts.bakes = (counts.bakes || 0) + 1; return { texture: new Texture(), dispose() {} }; }
    dispose() {}
  }
  const ShapeUtils = {
    triangulateShape(contour) {
      const faces = [];
      for (let i = 1; i + 1 < contour.length; i++) faces.push([0, i, i + 1]);
      return faces;
    },
  };

  return {
    THREE: {
      Vector2, Vector3, Vector4, Euler, Quaternion, Matrix4, Color,
      BufferAttribute, Float32BufferAttribute, InstancedBufferAttribute, BufferGeometry,
      PlaneGeometry, BoxGeometry, CylinderGeometry, SphereGeometry, ConeGeometry,
      CircleGeometry, RingGeometry, TorusGeometry, LatheGeometry, ExtrudeGeometry, TubeGeometry, IcosahedronGeometry,
      Shape, CatmullRomCurve3, Texture, CanvasTexture, DataTexture,
      MeshStandardMaterial, MeshPhysicalMaterial, MeshBasicMaterial, ShaderMaterial, SpriteMaterial, LineBasicMaterial,
      Object3D, Group, Scene, Mesh, InstancedMesh, Sprite, Line,
      OrthographicCamera, PerspectiveCamera, Fog, HemisphereLight, DirectionalLight, PointLight: DirectionalLight, SpotLight: DirectionalLight,
      WebGLRenderer, PMREMGenerator, ShapeUtils,
      RepeatWrapping: 1, ClampToEdgeWrapping: 2, SRGBColorSpace: 'srgb', DoubleSide: 2, BackSide: 1,
      RGBAFormat: 1023, LinearFilter: 1006, PCFShadowMap: 1, ACESFilmicToneMapping: 4,
      AdditiveBlending: 2, NormalBlending: 1, DynamicDrawUsage: 35048,
    },
    counts,
  };
}

function loadThreeModules(THREE) {
  const names = [
    'cars3d-geom',
    'cars3d-openwheel',
    'cars3d-gt',
    'cars3d-proto',
    'cars3d-hyper',
    'cars3d-stock',
    'cars3d-truck',
    'cars3d-service',
    'cars3d',
    'textures3d',
    'geo3d',
    'shaders3d',
    'scenery3d',
    'models3d',
    'render-fx',
    'render-hud',
    'render',
  ];
  const id = s => s.replace(/-/g, '_');
  const parts = ["'use strict';"];
  for (const name of names) {
    const exports = [];
    let src = readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8')
      .replace(/^import\s+\*\s+as\s+THREE\s+from\s+['"]three['"];\s*$/gm, '')
      .replace(/^import\s+\{([^}]+)\}\s+from\s+['"]\.\/([\w-]+)\.js['"];\s*$/gm, (_, ns, mod) => `const {${ns}} = __m.${id(mod)};`)
      .replace(/^export\s+(async\s+)?function\s+(\w+)\s*\(/gm, (_, asy, fn) => { exports.push(fn); return `${asy || ''}function ${fn}(`; })
      .replace(/^export\s+const\s+(\w+)\s*=/gm, (_, v) => { exports.push(v); return `const ${v} =`; })
      .replace(/^export\s+\{([^}]+)\};\s*$/gm, (_, list) => {
        for (const item of list.split(',')) { const n = item.trim(); if (n) exports.push(n); }
        return '';
      });
    parts.push(`__m.${id(name)} = (() => {\n${src}\nreturn { ${exports.join(', ')} };\n})();`);
  }
  parts.push('return __m;');
  const __m = {
    data: dataMod,
    geometry: geometryMod,
    render_env: renderEnvMod,
    render_art: renderArtMod,
    track3d_math: track3dMathMod,
    tracks: tracksMod,
    trackside: tracksideMod,
    sim_control: simControlMod,
  };
  return new Function('THREE', '__m', parts.join('\n'))(THREE, __m);
}

function countTreeStats(root) {
  let draws = 0, shadowDraws = 0, instDraws = 0, instances = 0, tris = 0;
  const mats = new Set(), texs = new Set();
  function walk(obj, parentVis) {
    const vis = parentVis && obj.visible !== false;
    if (!vis) return;
    if (obj.geometry && obj.material && !obj.isLine) {
      const nInst = obj.isInstancedMesh ? obj.count : 1;
      if (obj.isInstancedMesh) { instDraws++; instances += obj.count; }
      if (nInst > 0 && obj.geometry.drawRange?.count !== 0) {
        draws++;
        if (obj.castShadow) shadowDraws++;
        const idx = obj.geometry.index;
        const pos = obj.geometry.attributes?.position;
        const t = idx ? idx.count / 3 : (pos ? pos.count / 3 : 0);
        tris += t * nInst;
      }
      const ms = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of ms) {
        if (!m) continue;
        mats.add(m);
        for (const k of ['map', 'bumpMap', 'roughnessMap', 'normalMap']) if (m[k]) texs.add(m[k]);
      }
    } else if (obj.isSprite && obj.material) {
      draws++;
      tris += 2;
      mats.add(obj.material);
    }
    for (const ch of obj.children || []) walk(ch, vis);
  }
  walk(root, true);
  return { draws, shadowDraws, instDraws, instances, tris: Math.round(tris), materials: mats.size, textures: texs.size };
}

const canvasStats = createMockCanvasEnv();
const { THREE, counts } = createThreeBenchMock();
const mods = loadThreeModules(THREE);

const section = process.argv[2] || 'all';
const want = name => section === 'all' || section === name;
console.log(`Node ${process.version} | ${process.platform} ${process.arch} | ${cpus()[0].model.trim()}`);
console.log('Mock Three/Canvas CPU times. Draws are visible scene estimates before frustum culling.');

// 1. Cars benchmark
if (want('cars')) {
  console.log('\n=== 1. Car Grid (10 cars) ===');
  const kinds = ['gp', 'formula', 'indy', 'gt', 'proto', 'hyper', 'kart', 'stock', 'truck'];
  for (const kind of kinds) {
    const t0 = performance.now();
    let mainDraws = 0, shadowDraws = 0, tris = 0;
    const cars = [];
    for (let i = 0; i < 10; i++) {
      const rig = mods.cars3d.buildCarMesh(kind, 4.8, '#e3261b', '#f3f3f1', { num: i + 1 });
      rig.updateRig({ steer: 0.05, v: 45, braking: false }, 0.016, 1, 4.8);
      cars.push(rig);
      const st = countTreeStats(rig.group);
      mainDraws += st.draws;
      shadowDraws += st.shadowDraws;
      tris += st.tris;
    }
    const ms = performance.now() - t0;
    console.log(
      `${kind.padEnd(8)} | build10=${ms.toFixed(1).padStart(5)}ms | main=${String(mainDraws).padStart(4)} | shadow=${String(shadowDraws).padStart(4)} | total=${String(mainDraws + shadowDraws).padStart(4)} | tris=${tris}`
    );
  }
}

// 2. Track scene benchmark
if (want('tracks')) {
  console.log('\n=== 2. Track Scene Build & Grass Shell Culling ===');
  const trackIds = ['lemans', 'silverstone', 'spa', 'daytona', 'monza', 'suzuka', 'monaco', 'southgarda'];
  for (const id of trackIds) {
    const T = TRACKS[id];
    const G = geo(T);
    const [x0, y0, x1, y1] = G.bounds;
    const cx0 = (x0 + x1) * 0.5, cy0 = (y0 + y1) * 0.5;
    const scale = 160 / Math.max(1, x1 - x0, y1 - y0);
    const toWorld = (x, y) => ({ x: (x - cx0) * scale, y: 0, z: (y - cy0) * scale });
    const t0 = performance.now();
    const sceneObj = mods.models3d.buildTrackScene(G, T, toWorld, scale);
    const buildMs = performance.now() - t0;
    sceneObj.update(1.0, { mode: 'iso', targetX: 0, targetZ: 0, halfH: 40 * scale });
    const nearSt = countTreeStats(sceneObj.group);
    sceneObj.update(1.0, { mode: 'iso', targetX: 0, targetZ: 0, halfH: 120 * scale });
    const farSt = countTreeStats(sceneObj.group);
    console.log(
      `${id.padEnd(11)} | build=${buildMs.toFixed(0).padStart(5)}ms | nearDraws=${String(nearSt.draws).padStart(3)} (inst=${nearSt.instDraws}/${nearSt.instances}, sh=${nearSt.shadowDraws}) | farDraws=${String(farSt.draws).padStart(3)} | farTris=${String(farSt.tris).padStart(7)} | mats=${nearSt.materials}`
    );
    sceneObj.dispose();
  }
}

// 3. FX stress benchmark
if (want('fx')) {
  console.log('\n=== 3. FX System Stress (120 frames) ===');
  const T = TRACKS.monza;
  const G = geo(T);
  const [x0, y0, x1, y1] = G.bounds;
  const cx0 = (x0 + x1) * 0.5, cy0 = (y0 + y1) * 0.5;
  const scale = 160 / Math.max(1, x1 - x0, y1 - y0);
  const toWorld = (x, y) => ({ x: (x - cx0) * scale, y: 0, z: (y - cy0) * scale });
  const scene = new THREE.Scene();
  const cars = Array.from({ length: 10 }, (_, i) => ({ id: i, s: i * 40, d: 0, v: 55, c1: '#e3261b', c2: '#fff' }));
  const carMeshes = new Map(cars.map(c => [c.id, {}]));
  const R = { L: 4.8, W: 2.0, carKind: 'gp', veh: { lf: 1.5, lr: 1.5, trackW: 1.6, mass: 800 }, cars, spills: [], debris: [] };
  const fx = mods.render_fx.createFxSystem(scene, {
    getG: () => G,
    getScale: () => scale,
    toWorld,
    carWorldPose: c => geometryMod.pose(G, c.s, c.d),
    getCarMeshes: () => carMeshes,
  });
  const mBefore = counts.materialsCreated;
  const dBefore = counts.materialsDisposed;
  const t0 = performance.now();
  let peakDraws = 0;
  for (let f = 0; f < 120; f++) {
    for (let k = 0; k < 8; k++) {
      const q = geometryMod.pose(G, (f * 20 + k * 5) % G.L, 0);
      fx.addMark({ kind: 'skid', wx: q.x, wy: q.y, s: (f * 20) % G.L, d: 0, a: q.a, w: 0.35, len: 1.5 });
    }
    fx.onEvents([
      { type: 'contact', a: cars[0], b: cars[1], s: 100, d: 0, nx: 0, ny: 1, rvx: 8, rvy: 2, tier: 'shunt', sev: 0.9 },
      { type: 'wall', c: cars[2], s: 200, d: 5, nx: 0, ny: -1, rvx: 10, rvy: -4, imp: 0.8, fire: 0.6 },
      { type: 'rollImpact', c: cars[3], s: 300, d: 0, imp: 1.2 },
    ], R);
    for (const c of cars) c.s = (c.s + 2.5) % G.L;
    fx.update(R, 0.016);
    const st = countTreeStats(scene);
    if (st.draws > peakDraws) peakDraws = st.draws;
  }
  const ms = performance.now() - t0;
  console.log(
    `fx 120f    | total=${ms.toFixed(1)}ms (${(ms / 120).toFixed(3)}ms/f) | peakDraws=${peakDraws} | matsCreated=${counts.materialsCreated - mBefore} | matsDisposed=${counts.materialsDisposed - dBefore}`
  );
  assert.ok(fx.getDebrisStats().length <= 520);
  R.spills = Array.from({ length: dataMod.MAX_SPILLS }, (_, id) =>
    ({ id, s: 0, d: 0, wx: 0, wy: 0, r: 1, peak: 0.6, kind: id % 2 ? 'oil' : 'coolant', seed: id, ang: 0 }));
  R.debris = Array.from({ length: dataMod.MAX_TRACK_DEBRIS }, (_, id) =>
    ({ id, x: 0, y: 0, s: 0, d: 0, slot: 'frontWing', shattered: id % 2 === 0, debrisKind: 'carbon', c1: '#e3261b', c2: '#fff' }));
  fx.update(R, 0.016);
  const mats = counts.materialsCreated, canvases = canvasStats.canvases;
  fx.reset();
  for (const d of [...R.spills, ...R.debris]) d.id += 1000;
  fx.update(R, 0.016);
  assert.equal(canvasStats.canvases, canvases);
  assert.equal(counts.materialsCreated, mats);
  let decals = 0;
  scene.traverse(obj => {
    if (obj.renderOrder !== 16 || !obj.material?.map) return;
    assert.equal(obj.scale.x, scale, 'one-metre spill matches the simulated radius');
    decals++;
  });
  assert.equal(decals, R.spills.length);
  console.log(`FX refill  | decals=${R.spills.length} | parts=${R.debris.length} | no new canvases or materials`);
}

function benchRace(t, trackId) {
  let seed = 42;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const st = playerStats(t, {});
  const ai = Array.from({ length: 9 }, (_, i) => {
    const ast = aiStats(t, rng, i);
    return { name: `AI${i}`, num: i + 2, c1: '#333', c2: '#fff', team: 'T', st: ast, drv: driverTraits(t, ast, ARCHS[i % ARCHS.length], rng) };
  });
  const R = newRace(t, TRACKS[trackId], { name: 'Me', num: 1, c1: '#e3261b', c2: '#fff', team: 'R', st, drv: driverTraits(t, st, 'Balanced', rng), mode: 'normal', ballast: 1 }, ai, rng);
  grid(R, rng);
  R.state = 'racing';
  return { R, rng };
}

// 4. Render + HUD draw benchmark
if (want('render')) {
  console.log('\n=== 4. View + HUD (GP Monza, 120 frames, seed 42, final frame draws) ===');
  const prevWin = globalThis.window;
  globalThis.window = { devicePixelRatio: 1, THREE };
  const view = mods.render.makeView(document.createElement('canvas'));
  view.setTrack(TRACKS.monza);
  view.setFollow(true);
  for (const mode of ['iso', 'onboard', 'trackside']) {
    const { R, rng } = benchRace(TIER.gp, 'monza');
    view.setCamMode(mode);
    view.setFocusGroup([0, 1, 2]);
    step(R, 2, rng);
    for (let i = 0; i < 30; i++) view.draw(R, 'gp', [], .02);
    const calls = canvasStats.ctxCalls, meas = canvasStats.measureTextCalls, proj = counts.projMatrixUpdates;
    let ms = 0;
    for (let f = 0; f < 120; f++) {
      step(R, .02, rng);
      const t0 = performance.now();
      view.draw(R, 'gp', [], .02);
      ms += performance.now() - t0;
      if (mode === 'onboard') {
        const mic = view.getListener(), car = R.cars[0];
        assert.equal(mic.mode, mode);
        assert.ok(Math.hypot(mic.camX - car.x, mic.camY - car.y) < .2 * R.L);
        assert.ok(counts.camera.near < .01 && counts.camera.fov > 60);
      }
      if (mode === 'trackside') {
        assert.ok(counts.camera.fov >= 1.5 && counts.camera.fov <= 32);
        assert.equal(view.getListener().mode, mode);
      }
    }
    const st = countTreeStats(counts.scene);
    console.log(`${mode.padEnd(10)} | ${(ms / 120).toFixed(3)} ms/frame | main=${st.draws} | shadow=${st.shadowDraws} | hudOps/f=${((canvasStats.ctxCalls - calls) / 120).toFixed(0)} | measureText/f=${((canvasStats.measureTextCalls - meas) / 120).toFixed(1)} | projUpdates/f=${((counts.projMatrixUpdates - proj) / 120).toFixed(1)}`);
  }
  // Rewind to the same braking battle. Wall time must not alter the helmet or grips.
  {
    const { R } = benchRace(TIER.gp, 'monza');
    const [car, rival] = R.cars;
    view.setCamMode('onboard');
    Object.assign(car, { theta: 0, v: 45, vx: 45, vy: 0, omega: .6, wheelSurf: ['kerb'] });
    Object.assign(rival, { x: car.x - 1, y: car.y - 2 });
    for (const c of R.cars.slice(2)) c.x += 100;
    const sample = dt => {
      const frames = [];
      for (let i = 0; i < 24; i++) {
        R.t = 1 + .02 * i;
        car.in = { brk: 1, str: i < 10 ? 1 : -1 };
        car.v = 45 - .35 * i;
        view.draw(R, 'gp', [], dt);
        let driver;
        counts.scene.traverse(o => { if (!driver && o.userData?.driver) driver = o.userData.driver; });
        const { x, y, z } = driver.head.rotation;
        frames.push([x, y, z, driver.arms[0].hand.position.y]);
      }
      return frames;
    };
    const poses = sample(.02);
    assert.deepEqual(sample(.01), poses);
    assert.ok(poses[0][1] > .6 && poses.at(-1)[1] < .5, 'mirror glance must end');
    assert.ok(poses[9][2] < -.05 && poses[9][0] < 0, 'braking pitch and cornering roll');
    assert.ok(poses[9][3] > poses[10][3], 'countersteer must reverse the grip height');
    view.setCamMode('trackside');
  }
  // Exercise the low lens limit on a fast flyby, outside the timed frames.
  const { R } = benchRace(TIER.gp, 'monza');
  const site = tracksideMod.tracksideSectors(R.G).find(p => p.height < 4);
  const perch = geometryMod.pose(R.G, site.s, site.d);
  const car = R.cars[0];
  for (let offset = -60; offset <= 60; offset += 2) {
    R.t += .025;
    car.s = site.s + offset;
    car.p = car.s / R.G.L;
    const q = geometryMod.pose(R.G, car.s, 0);
    Object.assign(car, { x: q.x, y: q.y, d: 0, theta: q.a, vx: 80 * Math.cos(q.a), vy: 80 * Math.sin(q.a) });
    view.draw(R, 'gp', [], .025);
    const mic = view.getListener();
    assert.ok(Math.hypot(mic.camX - perch.x, mic.camY - perch.y, mic.camZ - site.height) < 1e-6);
    assert.ok(counts.camera.fov >= 1.5 && counts.camera.fov <= 32);
  }
  const { R: hyper } = benchRace(TIER.hyper, 'monza');
  const bakes = counts.bakes;
  for (const progress of [0, 0.35, 0.62, 1, 0]) {
    hyper.cars[0].p = hyper.laps * progress;
    view.draw(hyper, 'hyper', [], .016);
    const spot = counts.scene.children.find(o => o.distance > 0 && o.target);
    if (progress === 1) assert.ok(spot?.intensity > 0 && counts.scene.environmentIntensity < .1);
    if (!progress) assert.equal(counts.scene.environmentIntensity, .42);
    assert.equal(counts.bakes, bakes);
  }
  globalThis.window = prevWin;
}

// Time the actual suspension loop in a separate in-memory copy. Hard landings can break early.
async function suspensionProbe() {
  const source = file => readFileSync(new URL('../js/' + file, import.meta.url), 'utf8')
    .replace(/from '([.][/][\w-]+\.js)'/g, (_, path) => `from '${new URL('../js/' + path, import.meta.url)}'`);
  const moduleURL = js => 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
  const loop = 'for (let sub = 0; sub < 4; sub++) {';
  const physics = source('physics.js');
  assert.ok(physics.includes(loop) && physics.includes('const hs = h * 0.25;') && physics.includes('c._suspInit = true;'));
  const timed = moduleURL('export const probe = { ms: 0, count: 0 };\n' + physics
    .replace(loop, `const started = performance.now(); ${loop} probe.count++;`)
    .replace('c._suspInit = true;', 'probe.ms += performance.now() - started; c._suspInit = true;'));
  const { probe } = await import(timed);
  const sim = source('sim.js').replace(new URL('../js/physics.js', import.meta.url).href, timed);
  const { step } = await import(moduleURL(sim));
  return { probe, step };
}

// 5. Sim step benchmark
if (want('sim')) {
  console.log('\n=== 5. Simulation (10 cars, seed 42, 500 warmup + 2000 steps) ===');
  console.log('100 Hz = 0.01 s full field. 400 Hz = 0.0025 s suspension per car, separate timed loop including probe overhead.');
  const { probe, step: timedStep } = await suspensionProbe();
  for (const [tierId, trackId] of [['gp', 'monza'], ['gp', 'spa'], ['gp', 'monaco'], ['gp', 'silverstone'], ['kart', 'southgarda'], ['f2', 'monaco'], ['cup', 'bristol']]) {
    const { R, rng } = benchRace(TIER[tierId], trackId);
    const copy = benchRace(TIER[tierId], trackId);
    for (let k = 0; k < 500; k++) step(R, .01, rng);
    const t0 = performance.now();
    for (let k = 0; k < 2000; k++) step(R, .01, rng);
    const ms = performance.now() - t0;
    for (let k = 0; k < 500; k++) timedStep(copy.R, .01, copy.rng);
    probe.ms = probe.count = 0;
    for (let k = 0; k < 2000; k++) timedStep(copy.R, .01, copy.rng);
    assert.ok(Math.abs(R.t - 25) < 1e-6 && probe.ms > 0 && probe.count > 0);
    assert.deepEqual(copy.R.cars.map(c => c.p), R.cars.map(c => c.p));
    console.log(`${(tierId + '/' + trackId).padEnd(16)} | ${(ms / 2000).toFixed(4)} ms/100Hz step | ${(probe.ms * 1000 / probe.count).toFixed(3)} us/400Hz substep | samples=${probe.count}`);
  }
}

// 6. Acoustics benchmark
if (want('acoustics')) {
  await audioBudget(true);
  await audioBudget(false);
  console.log('\n=== 6. Acoustics ===');
  for (const id of ['monaco', 'lemans']) {
    const G = geo(TRACKS[id]);
    const t0 = performance.now();
    const world = buildAcousticWorld(TRACKS[id], G);
    const buildMs = performance.now() - t0;
    const cars = Array.from({ length: 10 }, (_, i) => {
      const q = geometryMod.pose(G, (i * 50) % G.L, 0);
      return { id: i, x: q.x, y: q.y, z: 0, s: (i * 50) % G.L, d: 0, vx: 60, vy: 0 };
    });
    const mic = computeVirtualMic({ camX: G.cx[0], camY: G.cy[0], camZ: 25, targetX: G.cx[0], targetY: G.cy[0], targetZ: 0, fx: 1, fy: 0, fz: 0, rx: 0, ry: 1, rz: 0, ux: 0, uy: 0, uz: 1 }, G);
    const s0 = performance.now();
    for (let f = 0; f < 100; f++) {
      for (let i = 0; i < cars.length; i++) solveCarAcoustics(world, cars[i], mic, {});
    }
    const solveMs = (performance.now() - s0) / 100;
    console.log(`${id.padEnd(10)} | build=${buildMs.toFixed(1)}ms | solve10=${solveMs.toFixed(3)}ms/frame`);
  }
}
