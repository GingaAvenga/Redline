import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TRACKS } from '../js/tracks.js';
import * as dataMod from '../js/data.js';
import * as geometryMod from '../js/geometry.js';
import * as renderEnvMod from '../js/render-env.js';
import * as renderArtMod from '../js/render-art.js';
import * as track3dMathMod from '../js/track3d-math.js';
const { geo } = geometryMod;

// Minimal mock canvas & document so textures3d.js runs headlessly in Node
function installMockDocument() {
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') return {};
      const canvas = {
        width: 256,
        height: 256,
        getContext() {
          return {
            fillStyle: '',
            strokeStyle: '',
            lineWidth: 1,
            globalAlpha: 1,
            font: '',
            textAlign: 'left',
            textBaseline: 'alphabetic',
            createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
            putImageData() {},
            fillRect() {},
            strokeRect() {},
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            fillText() {},
          };
        },
      };
      return canvas;
    },
  };
}

// Lightweight Three.js mock sufficient to run buildTrackScene + verify geometry & onBeforeCompile hooks
function createThreeMock() {
  class Vector2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    set(x, y) { this.x = x; this.y = y; return this; }
  }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s) { this.x = this.y = this.z = s; return this; }
    normalize() {
      const l = Math.hypot(this.x, this.y, this.z) || 1;
      this.x /= l; this.y /= l; this.z /= l;
      return this;
    }
    clone() { return new Vector3(this.x, this.y, this.z); }
  }
  class Vector4 {
    constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; }
    set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  }
  class Euler {
    constructor() { this.x = 0; this.y = 0; this.z = 0; }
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
        this.r = this.g = this.b = 1;
      }
      return this;
    }
    clone() { return new Color(this); }
    multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; }
    lerp(other, t) {
      this.r += (other.r - this.r) * t;
      this.g += (other.g - this.g) * t;
      this.b += (other.b - this.b) * t;
      return this;
    }
    setHex(h) { return this.set(h); }
  }
  class BufferAttribute {
    constructor(array, itemSize) {
      this.array = array;
      this.itemSize = itemSize;
      this.count = array.length / itemSize;
    }
    getX(i) { return this.array[i * this.itemSize]; }
    getY(i) { return this.array[i * this.itemSize + 1]; }
    getZ(i) { return this.array[i * this.itemSize + 2]; }
    setXYZ(i, x, y, z) {
      const o = i * this.itemSize;
      this.array[o] = x; this.array[o + 1] = y; this.array[o + 2] = z;
    }
  }
  class Float32BufferAttribute extends BufferAttribute {
    constructor(arr, itemSize) { super(new Float32Array(arr), itemSize); }
  }
  class BufferGeometry {
    constructor() { this.attributes = {}; this.index = null; this.userData = {}; }
    setAttribute(name, attr) { this.attributes[name] = attr; return this; }
    getAttribute(name) { return this.attributes[name]; }
    setIndex(idx) {
      this.index = Array.isArray(idx) ? new BufferAttribute(new Uint32Array(idx), 1) : idx;
      return this;
    }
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
    rotateX() { return this; }
    rotateY() { return this; }
    rotateZ() { return this; }
    translate() { return this; }
    scale() { return this; }
    dispose() {}
  }
  class PlaneGeometry extends BufferGeometry {
    constructor(w = 1, h = 1) {
      super();
      const hw = w * 0.5, hh = h * 0.5;
      this.setAttribute('position', new Float32BufferAttribute([-hw, -hh, 0, hw, -hh, 0, hw, hh, 0, -hw, hh, 0], 3));
      this.setAttribute('normal', new Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
      this.setAttribute('uv', new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
      this.setIndex([0, 1, 2, 0, 2, 3]);
    }
  }
  class BoxGeometry extends BufferGeometry {
    constructor(w = 1, h = 1, d = 1) {
      super();
      this.setAttribute('position', new Float32BufferAttribute([0, 0, 0, w, 0, 0, w, h, d], 3));
      this.setAttribute('normal', new Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
      this.setIndex([0, 1, 2]);
    }
  }
  class CylinderGeometry extends BoxGeometry {}
  class SphereGeometry extends BoxGeometry {}
  class ConeGeometry extends BoxGeometry {}
  class IcosahedronGeometry extends BoxGeometry {}
  class Texture {
    constructor() { this.repeat = new Vector2(1, 1); this.userData = {}; this.disposed = false; }
    clone() { const t = new Texture(); t.repeat.set(this.repeat.x, this.repeat.y); return t; }
    dispose() { this.disposed = true; }
  }
  class CanvasTexture extends Texture {}
  class DataTexture extends Texture {
    constructor(data, w, h, format) {
      super();
      this.data = data;
      this.width = w;
      this.height = h;
      this.format = format;
      this.image = { data, width: w, height: h };
    }
  }
  class Material {
    constructor(opts = {}) {
      Object.assign(this, opts);
      this.color = new Color(opts.color ?? 0xffffff);
      this.userData = {};
    }
    dispose() {}
  }
  class MeshStandardMaterial extends Material {}
  class MeshPhysicalMaterial extends Material {}
  class MeshBasicMaterial extends Material {}
  class ShaderMaterial extends Material {}
  class Object3D {
    constructor() {
      this.children = [];
      this.position = new Vector3();
      this.rotation = new Euler();
      this.scale = new Vector3(1, 1, 1);
      this.matrix = {};
      this.userData = {};
    }
    add(...objs) { for (const o of objs) if (o) this.children.push(o); return this; }
    updateMatrix() {}
    traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
  }
  class Group extends Object3D {}
  class Mesh extends Object3D {
    constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
  }
  class InstancedMesh extends Mesh {
    constructor(geometry, material, count) {
      super(geometry, material);
      this.count = count;
      this.instanceColor = { needsUpdate: false };
      this.instanceMatrix = { needsUpdate: false };
    }
    setMatrixAt() {}
    setColorAt() {}
  }
  const ShapeUtils = {
    triangulateShape(contour) {
      const faces = [];
      for (let i = 1; i + 1 < contour.length; i++) faces.push([0, i, i + 1]);
      return faces;
    },
  };
  return {
    Vector2, Vector3, Vector4, Euler, Color,
    BufferAttribute, Float32BufferAttribute, BufferGeometry,
    PlaneGeometry, BoxGeometry, CylinderGeometry, SphereGeometry, ConeGeometry, IcosahedronGeometry,
    CanvasTexture, DataTexture,
    MeshStandardMaterial, MeshPhysicalMaterial, MeshBasicMaterial, ShaderMaterial,
    Object3D, Group, Mesh, InstancedMesh, ShapeUtils,
    RepeatWrapping: 1, ClampToEdgeWrapping: 2, SRGBColorSpace: 'srgb',
    RGBAFormat: 1023, RedFormat: 1028, LinearFilter: 1006,
  };
}

// Load THREE-dependent track-building modules using the exact same bundler wrapper as tools/build-html.mjs
function loadTrackModules(THREE_MOCK) {
  const names = [
    'cars3d-geom',
    'textures3d',
    'geo3d',
    'shaders3d',
    'scenery3d',
    'models3d',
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
  parts.push('return { models3d: __m.models3d, shaders3d: __m.shaders3d, geo3d: __m.geo3d };');
  const __m = {
    data: dataMod,
    geometry: geometryMod,
    render_env: renderEnvMod,
    render_art: renderArtMod,
    track3d_math: track3dMathMod,
  };
  return new Function('THREE', '__m', parts.join('\n'))(THREE_MOCK, __m);
}

// Realistic Three.js r170 MeshStandardMaterial shader templates for compile-hook verification
const STD_VERT_STUB = `
#include <common>
void main() {
  #include <begin_vertex>
  #include <project_vertex>
}
`;

const STD_FRAG_STUB = `
#include <common>
void main() {
  #include <clipping_planes_fragment>
  vec4 diffuseColor = vec4(diffuse, opacity);
  #include <map_fragment>
  #include <color_fragment>
  #include <roughnessmap_fragment>
  #include <normal_fragment_begin>
  #include <normal_fragment_maps>
}
`;

function assertBalancedBraces(src, label) {
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') depth--;
    assert.ok(depth >= 0, `${label}: unexpected '}' at index ${i}`);
  }
  assert.equal(depth, 0, `${label}: unbalanced braces (depth=${depth})`);
}

function compileMaterialHook(mat, label) {
  const shader = {
    uniforms: {},
    vertexShader: STD_VERT_STUB,
    fragmentShader: STD_FRAG_STUB,
  };
  mat.onBeforeCompile(shader);
  assertBalancedBraces(shader.vertexShader, `${label} vert`);
  assertBalancedBraces(shader.fragmentShader, `${label} frag`);
  return shader;
}

installMockDocument();
const THREE_MOCK = createThreeMock();
const { models3d, shaders3d, geo3d } = loadTrackModules(THREE_MOCK);

// Test across all 18 real circuits (road, street, oval, kart, and Suzuka bridge)
const TEST_IDS = Object.keys(TRACKS);
for (const id of TEST_IDS) {
  const T = TRACKS[id];
  const G = geo(T);
  const [x0, y0, x1, y1] = G.bounds;
  const cx0 = (x0 + x1) * 0.5, cy0 = (y0 + y1) * 0.5;
  const scale = 160 / Math.max(1, x1 - x0, y1 - y0);
  const toWorld = (x, y) => ({ x: (x - cx0) * scale, y: 0, z: (y - cy0) * scale });

  const sceneObj = models3d.buildTrackScene(G, T, toWorld, scale);
  assert.ok(sceneObj && sceneObj.group, `${id}: buildTrackScene must return group`);
  assert.ok(sceneObj.grassUniforms, `${id}: buildTrackScene must expose grassUniforms`);

  const meshes = [];
  sceneObj.group.traverse(ch => { if (ch.geometry && ch.material) meshes.push(ch); });

  const byKey = new Map();
  const grassLayerCounts = new Map();
  const hillMeshes = [];
  const skirtMeshes = [];
  let asphaltMesh = null;
  let barrierMeshes = [];
  let kerbMeshes = [];
  let fenceMeshes = [];

  for (const m of meshes) {
    // Verify finite positions on every generated geometry
    const pos = m.geometry.getAttribute('position');
    if (pos) {
      for (let i = 0; i < pos.array.length; i++) {
        assert.ok(Number.isFinite(pos.array[i]), `${id}: non-finite vertex position`);
      }
    }
    const mat = m.material;
    const key = typeof mat.customProgramCacheKey === 'function' ? mat.customProgramCacheKey() : null;
    if (key) {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(m);
    }
    if (m.userData.grassLayer !== undefined) {
      const geoId = m.geometry;
      grassLayerCounts.set(geoId, (grassLayerCounts.get(geoId) || 0) + 1);
      if (m.userData.grassLayer === 0) {
        assert.equal(mat.transparent, false, `${id}: base grass layer must be opaque`);
        assert.equal(mat.depthWrite, true, `${id}: base grass layer must be depth-writing`);
      }
    }
    if (m.userData.distantHills) hillMeshes.push(m);
    if (m.userData.transitionSkirt) skirtMeshes.push(m);
    if (key === 'redline-asphalt-v1') asphaltMesh = m;
    if (key === 'redline-barrier-v1') barrierMeshes.push(m);
    if (key === 'redline-kerb-v1') kerbMeshes.push(m);
    if (m.userData.catchFence) fenceMeshes.push(m);

    // Compile every shader hook & verify required attributes exist on the geometry
    if (typeof mat.onBeforeCompile === 'function') {
      const compiled = compileMaterialHook(mat, `${id}:${key || 'custom'}`);
      if (compiled.vertexShader.includes('attribute float aAlpha;')) {
        assert.ok(m.geometry.getAttribute('aAlpha'), `${id}: skirt geometry missing aAlpha attribute`);
      }
      if (compiled.vertexShader.includes('attribute float aEdgeTaper;')) {
        assert.ok(m.geometry.getAttribute('aEdgeTaper'), `${id}: verge grass geometry missing aEdgeTaper attribute`);
      }
      if (compiled.vertexShader.includes('attribute float aRubber;')) {
        assert.ok(m.geometry.getAttribute('aRubber'), `${id}: asphalt geometry missing aRubber attribute`);
      }
      if (compiled.vertexShader.includes('attribute float aScuff;')) {
        assert.ok(m.geometry.getAttribute('aScuff'), `${id}: barrier geometry missing aScuff attribute`);
      }
      if (compiled.vertexShader.includes('attribute vec3 aAlong;')) {
        assert.ok(m.geometry.getAttribute('aAlong'), `${id}: kerb geometry missing aAlong attribute`);
      }
    }
  }

  // 1. Grass shell invariants: near-track verges use stacked shells on non-street circuits; distant ground/OSM/hills stay single-pass
  assert.ok(shaders3d.GRASS_SHELL_LAYERS >= 5 && shaders3d.GRASS_SHELL_LAYERS <= 8, 'shell count must be 5-8');
  assert.ok(shaders3d.GRASS_SHELL_HEIGHT_M >= 0.16 && shaders3d.GRASS_SHELL_HEIGHT_M <= 0.28, 'shell height must be 0.16-0.28');
  if (T.type !== 'street') {
    assert.ok(grassLayerCounts.size > 0, `${id}: expected shell-textured near-track verge grass`);
    for (const [, count] of grassLayerCounts) {
      assert.equal(count, shaders3d.GRASS_SHELL_LAYERS + 1, `${id}: each verge grass mesh must have base + ${shaders3d.GRASS_SHELL_LAYERS} shells`);
    }
    // Check shell uniforms & shader features on upper verge shells
    const shellMeshes = byKey.get('redline-grass-shell-edge-v1') || [];
    assert.ok(shellMeshes.length >= shaders3d.GRASS_SHELL_LAYERS, `${id}: expected upper verge grass shell meshes`);
    const sampleShellShader = compileMaterialHook(shellMeshes[0].material, `${id}:grass-shell`);
    assert.ok(sampleShellShader.uniforms.uShellHeight.value > 0 && sampleShellShader.uniforms.uShellHeight.value <= 1.0);
    assert.ok(sampleShellShader.fragmentShader.includes('if (gTuft < gThresh) discard;'), 'upper shell must discard sparse blade fragments');
    assert.ok(sampleShellShader.fragmentShader.includes('mix(0.40, 1.12, pow(uShellHeight, 0.82))'), 'upper shell must apply fake AO darkening');
    assert.ok(sampleShellShader.fragmentShader.includes('smoothstep(65.0, 95.0, gDistM)'), 'upper shell must fade/collapse beyond 65-95m per fragment');
    assert.ok(sampleShellShader.vertexShader.includes('sin(uTime + grassMeter0.x * 0.5'), 'upper shell must include vertex wind sway');
    // Distant ground plane and OSM background grass must stay single-pass (no upper discard shells)
    assert.equal((byKey.get('redline-grass-shell-v1') || []).length, 0, `${id}: distant ground/OSM grass must not stack discard shells`);
    assert.ok((byKey.get('redline-grass-base-v1') || []).length >= 1, `${id}: base ground plane must use single-pass procedural grass`);
  } else {
    assert.equal(grassLayerCounts.size, 0, `${id}: street circuits must not stack grass shells`);
  }

  // Verify trackObj.update updates uTime and uGrassCam in both ground and iso modes
  sceneObj.update(4.25, { mode: 'ground', targetX: 10, targetZ: -5, halfH: 20 });
  assert.equal(sceneObj.grassUniforms.uTime.value, 4.25);
  assert.equal(sceneObj.grassUniforms.uGrassCam.value.z, 0);
  sceneObj.update(5.5, { mode: 'iso', targetX: 12, targetZ: -8, halfH: 30 });
  assert.equal(sceneObj.grassUniforms.uTime.value, 5.5);
  assert.equal(sceneObj.grassUniforms.uGrassCam.value.z, 1);
  assert.ok(sceneObj.grassUniforms.uGrassCam.value.w > 0);
  if (T.type !== 'street') {
    const shells = byKey.get('redline-grass-shell-edge-v1') || [];
    sceneObj.update(6.0, { mode: 'iso', targetX: 0, targetZ: 0, halfH: 40 * scale });
    assert.ok(shells.every(m => m.visible === true), `${id}: upper grass shells must be visible at close zoom`);
    sceneObj.update(6.1, { mode: 'iso', targetX: 0, targetZ: 0, halfH: 100 * scale });
    assert.ok(shells.every(m => m.visible === false), `${id}: upper grass shells must hide in ortho when effDistM >= 95`);
    sceneObj.update(6.2, { mode: 'ground', targetX: 0, targetZ: 0, halfH: 100 * scale });
    assert.ok(shells.every(m => m.visible === true), `${id}: upper grass shells must remain visible in ground persp mode`);
  }

  // 2. Ragged asphalt/runoff/pit/service-road transition skirts on non-street circuits
  if (T.type !== 'street') {
    assert.ok(skirtMeshes.length > 0, `${id}: non-street circuit must build ragged transition skirt`);
    assert.ok(skirtMeshes.some(m => m.userData.transitionSkirt === 'pit'), `${id}: non-street circuit must build pit road transition skirt`);
    for (const sm of skirtMeshes) {
      const aAlpha = sm.geometry.getAttribute('aAlpha');
      let hasOne = false, hasZero = false;
      for (let i = 0; i < aAlpha.count; i++) {
        if (aAlpha.array[i] === 1) hasOne = true;
        if (aAlpha.array[i] === 0) hasZero = true;
      }
      assert.ok(hasOne && hasZero, `${id}: transition skirt aAlpha must span 1.0 inner to 0.0 outer`);
      const skShader = compileMaterialHook(sm.material, `${id}:skirt`);
      assert.ok(skShader.fragmentShader.includes('smoothstep(0.0, 1.0, vAlpha + (skNoise - 0.5) * 0.6)'), 'skirt must break up alpha with world-space noise');
    }
    // Near-track verge grass must have tapered aEdgeTaper from 0 (under skirt) through stray tufts to 1
    const vergeMeshes = byKey.get('redline-grass-base-edge-v1') || [];
    assert.ok(vergeMeshes.length > 0, `${id}: non-street circuit must have near-track tapered grass verge`);
    const et = vergeMeshes[0].geometry.getAttribute('aEdgeTaper');
    let sawZero = false, sawStray = false, sawFull = false;
    for (let i = 0; i < et.count; i++) {
      const v = et.array[i];
      if (v === 0) sawZero = true;
      if (v > 0.1 && v < 0.5) sawStray = true;
      if (v === 1) sawFull = true;
    }
    assert.ok(sawZero && sawStray && sawFull, `${id}: verge grass aEdgeTaper must cover underlap (0), stray border tufts, and full turf (1)`);
  }

  // 3. Asphalt & runoff surface variation
  assert.ok(asphaltMesh, `${id}: expected enhanced asphalt mesh`);
  assert.equal(asphaltMesh.material.map.userData?.shared, true, `${id}: asphalt map must be shared across track switches`);
  const aRub = asphaltMesh.geometry.getAttribute('aRubber');
  let maxRub = 0, minRub = 1;
  for (let i = 0; i < aRub.count; i++) {
    maxRub = Math.max(maxRub, aRub.array[i]);
    minRub = Math.min(minRub, aRub.array[i]);
  }
  assert.ok(maxRub > 0.6 && minRub < 0.2, `${id}: asphalt aRubber must vary across racing line (min=${minRub}, max=${maxRub})`);

  // 3b. Strictly ordered depth hierarchy: ground < pit lane < track asphalt < white edge lines
  const groundMesh = meshes.find(m => m.userData?.surfaceLayer === 'ground');
  const pitMesh = meshes.find(m => m.userData?.surfaceLayer === 'pitLane');
  const edgeLineMeshes = meshes.filter(m => m.renderOrder === 11 && m.material && !m.material.transparent && m.geometry?.getAttribute?.('position'));
  assert.ok(groundMesh, `${id}: expected ground plane mesh`);
  assert.ok(pitMesh, `${id}: expected pit-lane surface mesh`);
  assert.ok(edgeLineMeshes.length >= 2, `${id}: expected left and right white track-edge line meshes`);
  assert.ok(groundMesh.position.y < 0, `${id}: ground plane must sit below TRACK_Y`);
  assert.equal(groundMesh.material.polygonOffset, true, `${id}: ground plane must enable polygonOffset`);
  assert.ok(groundMesh.material.polygonOffsetFactor > 0, `${id}: ground plane must use positive polygonOffsetFactor`);

  const minYOf = (mesh) => {
    const p = mesh.geometry.getAttribute('position').array;
    let lo = Infinity;
    for (let i = 1; i < p.length; i += 3) if (p[i] < lo) lo = p[i];
    return lo + (mesh.position?.y || 0);
  };
  assert.equal(pitMesh.material.polygonOffset, true, `${id}: pit lane must enable polygonOffset`);
  assert.equal(pitMesh.material.depthWrite, false, `${id}: pit lane must disable depthWrite`);
  assert.ok(pitMesh.material.polygonOffsetFactor < 0 && pitMesh.material.polygonOffsetUnits < 0, `${id}: pit lane must use negative polygonOffset`);
  assert.ok(minYOf(pitMesh) > groundMesh.position.y, `${id}: pit lane Y must stay strictly above ground plane`);

  assert.equal(asphaltMesh.material.polygonOffset, true, `${id}: track asphalt must enable polygonOffset`);
  assert.ok(asphaltMesh.material.polygonOffsetFactor < pitMesh.material.polygonOffsetFactor, `${id}: track asphalt polygonOffset must be stronger than pit lane`);
  assert.ok(asphaltMesh.renderOrder > pitMesh.renderOrder, `${id}: track asphalt renderOrder must exceed pit lane`);

  const asphaltMinY = minYOf(asphaltMesh);
  for (const em of edgeLineMeshes) {
    assert.equal(em.material.depthWrite, false, `${id}: white edge line must disable depthWrite`);
    assert.equal(em.material.polygonOffset, true, `${id}: white edge line must enable polygonOffset`);
    assert.ok(em.material.polygonOffsetFactor < asphaltMesh.material.polygonOffsetFactor, `${id}: white edge line polygonOffsetFactor must be stronger than asphalt`);
    assert.ok(em.material.polygonOffsetUnits < asphaltMesh.material.polygonOffsetUnits, `${id}: white edge line polygonOffsetUnits must be stronger than asphalt`);
    assert.ok(minYOf(em) > asphaltMinY, `${id}: white edge line Y must sit strictly above track asphalt`);
  }
  const asphShader = compileMaterialHook(asphaltMesh.material, `${id}:asphalt`);
  assert.ok(asphShader.fragmentShader.includes('mix(0.60, 0.90,'), 'asphalt must modulate roughness between 0.60 and 0.90');

  // 4. Concrete barrier walls
  assert.ok(barrierMeshes.length > 0, `${id}: expected enhanced concrete barrier meshes`);
  for (const bm of barrierMeshes) {
    assert.ok(bm.material.roughness >= 0.85 && bm.material.roughness <= 0.95, `${id}: barrier base roughness must be matte 0.85-0.95`);
    assert.ok(bm.geometry.getAttribute('uv') && bm.geometry.getAttribute('aScuff'), `${id}: barrier geometry must have uv and aScuff`);
    const bShader = compileMaterialHook(bm.material, `${id}:barrier`);
    assert.ok(bShader.fragmentShader.includes('float panelLen = 3.5;'), 'barrier must have 3-4m repeating panel seams');
    assert.ok(bShader.fragmentShader.includes('mix(0.85, 0.95, wBlotch)'), 'barrier roughness must vary 0.85-0.95 with blotchy noise');
  }

  // 4b. Continuous catchfence ribbon mesh
  assert.equal(fenceMeshes.length, 1, `${id}: expected a single continuous catchfence mesh`);

  // 5. Red & white curbs (non-oval tracks)
  if (T.type !== 'oval') {
    assert.ok(kerbMeshes.length > 0, `${id}: expected enhanced kerb mesh`);
    const km = kerbMeshes[0];
    const along = km.geometry.getAttribute('aAlong');
    for (let i = 0; i < Math.min(along.count, 100); i++) {
      const len = Math.hypot(along.array[i * 3], along.array[i * 3 + 1], along.array[i * 3 + 2]);
      assert.ok(Math.abs(len - 1) < 1e-4, `${id}: kerb aAlong must be unit length`);
    }
    const kShader = compileMaterialHook(km.material, `${id}:kerb`);
    assert.ok(kShader.fragmentShader.includes('normal = normalize(normal - normalize(vKerbAlongV) * kSlope);'), 'kerb must perturb normal for rumble ridges');
    assert.ok(kShader.fragmentShader.includes('float apexBand ='), 'kerb must blend tire-scuff wear along inner apex edge');
  }

  // 6. Distant background hills: single solid mesh, NO grass shells, flatShading + world-space matte variation
  assert.equal(hillMeshes.length, 1, `${id}: distant background hills must remain a single solid mesh`);
  const hm = hillMeshes[0];
  assert.equal(hm.userData.grassLayer, undefined, `${id}: distant hills must NOT have grass shells`);
  assert.equal(hm.material.flatShading, true, `${id}: distant hills must enable flatShading`);
  assert.equal(hm.material.roughness, 0.95, `${id}: distant hills roughness must be 0.95`);
  const hShader = compileMaterialHook(hm.material, `${id}:hills`);
  assert.ok(hShader.fragmentShader.includes('mix(0.92, 0.99,'), 'hills must apply low-frequency matte roughness variation');

  sceneObj.dispose();
}

// Verify kerb end width and height taper smoothly at both ends
{
  const kPts = Array.from({ length: 16 }, (_, i) => ({ x: i * 1.5, z: 0 }));
  const cA = new THREE_MOCK.Color(0xd93832), cB = new THREE_MOCK.Color(0xf4f5f7);
  const kGeo = geo3d.buildKerbRibbonGeo(kPts, () => 0, 1, 0.08, 0.2, 1.0, cA, cB, 2.0);
  const pos = kGeo.getAttribute('position').array;
  const widthAtSeg = segIdx => {
    const base = segIdx * 12;
    const inX = pos[base * 3], inZ = pos[base * 3 + 2];
    const outX = pos[(base + 9) * 3], outZ = pos[(base + 9) * 3 + 2];
    return Math.hypot(outX - inX, outZ - inZ);
  };
  assert.ok(widthAtSeg(0) < widthAtSeg(7) * 0.5, 'kerb start width must taper down smoothly');
  assert.ok(widthAtSeg(14) < widthAtSeg(7) * 0.85, 'kerb end width must taper down smoothly');
}

// Verify buildWallRibbonGeo extrudes exact full thickness so sponsor boards sit strictly in front of the wall face
{
  const scale = 0.25;
  const wallThick = Math.max(0.035, 0.36 * scale);
  const wallHalfThickM = 0.5 * wallThick / scale;
  const dWall = 12.0;
  const zCenter = (dWall + wallHalfThickM) * scale;
  const wGeo = geo3d.buildWallRibbonGeo(
    [{ x: 0, z: zCenter }, { x: 10, z: zCenter }],
    () => 0,
    1.15 * scale,
    wallThick,
    new THREE_MOCK.Color(0xffffff),
    null,
    0,
    false,
    scale,
    null,
    true
  );
  const pos = wGeo.getAttribute('position').array;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    if (pos[i + 2] < minZ) minZ = pos[i + 2];
    if (pos[i + 2] > maxZ) maxZ = pos[i + 2];
  }
  const actualThick = maxZ - minZ;
  assert.ok(Math.abs(actualThick - wallThick) < 1e-5, `wall thickness mismatch: got ${actualThick}, expected ${wallThick}`);
  const innerFaceM = minZ / scale;
  assert.ok(Math.abs(innerFaceM - dWall) < 1e-4, `wall inner face mismatch: got ${innerFaceM}, expected ${dWall}`);
  const boardHalfThickM = 0.5 * Math.max(0.03, 0.14 * scale) / scale;
  const boardBackM = (dWall - boardHalfThickM - 0.02) + boardHalfThickM;
  assert.ok(boardBackM < innerFaceM, `sponsor board back (${boardBackM}) must clear wall inner face (${innerFaceM})`);
}

// Verify grass wear shader uniforms, shell discard, base mud blend, and dirty-flag upload guard
{
  const uniforms = shaders3d.createGrassSharedUniforms(0.25);
  assert.ok(uniforms.uGrassWearMap && uniforms.uGrassWearMap.value, 'grass uniforms must provide default uGrassWearMap');
  assert.ok(uniforms.uGrassWearInvSpan, 'grass uniforms must provide uGrassWearInvSpan');

  const g = new THREE_MOCK.Group();
  const geo = new THREE_MOCK.PlaneGeometry(4, 4);
  const baseMat = new THREE_MOCK.MeshStandardMaterial({ color: 0x3a6e2a });
  const meshes = shaders3d.addGrassShellMeshes(g, geo, baseMat, uniforms, 0.055, 2, false);
  const topShell = meshes.find(m => m.userData.grassLayer === shaders3d.GRASS_SHELL_LAYERS);
  const baseLayer = meshes.find(m => m.userData.grassLayer === 0);
  const topShader = compileMaterialHook(topShell.material, 'grass-wear-top');
  const baseShader = compileMaterialHook(baseLayer.material, 'grass-wear-base');
  assert.ok(topShader.vertexShader.includes('rlSampleGrassWear'), 'upper shell vertex shader must sample wear map');
  assert.ok(topShader.fragmentShader.includes('gWear > 0.70'), 'upper shell fragment shader must discard blades at wear > 0.70');
  assert.ok(baseShader.fragmentShader.includes('gMudCol'), 'base grass layer must blend toward dark mud albedo');
  assert.ok(baseShader.fragmentShader.includes('mix(0.55, 0.70,'), 'base grass layer must lower roughness toward 0.55-0.70 in mud');

  // Dirty-flag guardrail: needsUpdate only flips when grassWear.ver advances
  const gw = { size: 16, invSpanX: 0.01, invSpanY: 0.01, data: new Uint8Array(256), ver: 1 };
  assert.equal(shaders3d.syncGrassWearUniforms(uniforms, gw), true, 'initial wear map bind must upload');
  uniforms._wearTex.needsUpdate = false;
  assert.equal(shaders3d.syncGrassWearUniforms(uniforms, gw), false, 'unchanged wear ver must skip upload');
  assert.equal(uniforms._wearTex.needsUpdate, false, 'needsUpdate must stay false when clean');
  gw.ver = 2;
  assert.equal(shaders3d.syncGrassWearUniforms(uniforms, gw), true, 'incremented wear ver must trigger upload');
  assert.equal(uniforms._wearTex.needsUpdate, true, 'needsUpdate must flip true on dirty frame');
  uniforms.dispose();
}

console.log(`shaders3d-test: all assertions passed across ${TEST_IDS.length} circuits`);
