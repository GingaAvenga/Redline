// 3D diorama models: physical cars with steering front wheels, OSM-driven circuit scenery,
// regional daylight materials, animated water shader, continuous kerbs/barriers, and bridge/banking geometry.
import * as THREE from 'three';
import { CAR, LIV } from './data.js';
import { pose, pitOffsetAt } from './geometry.js';
import { themeFor, buildEnvCache, SUN } from './render-env.js';
import { buildTrackArt } from './render-art.js';
import { buildCarMesh, buildSafetyCarMesh, buildTruckMesh } from './cars3d.js';
import {
  TRACK_Y,
  pitRoadCenterD,
  makeTrackProfile,
  makeTrackClearance,
  clipPolylineByClearance,
  roundPolylineCorners,
  unfoldOffsetPolyline,
  buildVisualTrackSamples,
  findFallbackGarage,
  findFallbackGrandstand,
} from './track3d-math.js';

const MED_IDS = new Set(['monza', 'monaco', 'southgarda']);
const COASTAL_IDS = new Set(['longbeach']);

/* ---------- tiny deterministic helpers ---------- */
function hash2(x, y) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function setShadow(obj, cast = true, recv = true) {
  obj.castShadow = cast;
  obj.receiveShadow = recv;
  return obj;
}

function addBox(group, w, h, d, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = setShadow(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat));
  m.position.set(x, y, z);
  if (rx || ry || rz) m.rotation.set(rx, ry, rz);
  group.add(m);
  return m;
}

function makeStdMat(color, roughness = 0.6, metalness = 0.1, extra = null) {
  return new THREE.MeshStandardMaterial(Object.assign({ color, roughness, metalness }, extra));
}

/* ---------- BufferGeometry merging ---------- */
function mergeGeos(list) {
  if (!list || !list.length) return null;
  let totalV = 0, totalI = 0;
  let hasUv = true, hasCol = true;
  for (const g of list) {
    const p = g.getAttribute('position');
    if (!p || !p.count) continue;
    totalV += p.count;
    totalI += g.index ? g.index.count : p.count;
    if (!g.getAttribute('uv')) hasUv = false;
    if (!g.getAttribute('color')) hasCol = false;
  }
  if (!totalV || !totalI) {
    for (const g of list) g.dispose();
    return null;
  }
  const pos = new Float32Array(totalV * 3);
  const norm = new Float32Array(totalV * 3);
  const uv = hasUv ? new Float32Array(totalV * 2) : null;
  const col = hasCol ? new Float32Array(totalV * 3) : null;
  const idx = totalV > 65535 ? new Uint32Array(totalI) : new Uint16Array(totalI);

  let vOff = 0, iOff = 0;
  for (const g of list) {
    const p = g.getAttribute('position');
    if (!p || !p.count) { g.dispose(); continue; }
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const n = g.getAttribute('normal');
    pos.set(p.array, vOff * 3);
    norm.set(n.array, vOff * 3);
    if (uv) uv.set(g.getAttribute('uv').array, vOff * 2);
    if (col) col.set(g.getAttribute('color').array, vOff * 3);
    if (g.index) {
      const src = g.index.array;
      for (let k = 0; k < src.length; k++) idx[iOff + k] = src[k] + vOff;
      iOff += src.length;
    } else {
      for (let k = 0; k < p.count; k++) idx[iOff + k] = vOff + k;
      iOff += p.count;
    }
    vOff += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  if (uv) out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

/* ---------- 3D Car Models (re-exported from cars3d.js) ---------- */
export { buildCarMesh, buildSafetyCarMesh, buildTruckMesh };

/* ---------- Procedural PBR Textures ---------- */
function tileNoise(x, y, period, seed = 0) {
  const fx = ((x % period) + period) % period;
  const fy = ((y % period) + period) % period;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = (x0 + 1) % period, y1 = (y0 + 1) % period;
  const tx = fx - x0, ty = fy - y0;
  const ux = tx * tx * (3 - 2 * tx), uy = ty * ty * (3 - 2 * ty);
  const a = hash2(x0 + seed * 31, y0 + seed * 17);
  const b = hash2(x1 + seed * 31, y0 + seed * 17);
  const c = hash2(x0 + seed * 31, y1 + seed * 17);
  const d = hash2(x1 + seed * 31, y1 + seed * 17);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}

function fbmTile(u, v, basePeriod, octaves, seed = 0) {
  let sum = 0, amp = 0.5, norm = 0, p = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += tileNoise(u * p, v * p, p, seed + o * 13) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

function makeCanvasTex(size, drawFn, repeat = 1, srgb = true) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  drawFn(c.getContext('2d'), size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (repeat !== 1) tex.repeat.set(repeat, repeat);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function fillPixels(ctx, S, fn) {
  const img = ctx.createImageData(S, S);
  const data = img.data;
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) fn(x, y, x / S, v, data, (y * S + x) * 4);
  }
  ctx.putImageData(img, 0, 0);
}

function setRgb(data, idx, r, g, b) {
  data[idx] = r < 0 ? 0 : r > 255 ? 255 : r;
  data[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
  data[idx + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  data[idx + 3] = 255;
}

function drawOrganicGrass(ctx, S, baseHex, stripeHex, seed = 1) {
  const base = new THREE.Color(baseHex);
  const stripe = new THREE.Color(stripeHex || baseHex);
  const br = base.r * 255, bg = base.g * 255, bb = base.b * 255;
  const sr = stripe.r * 255, sg = stripe.g * 255, sb = stripe.b * 255;
  fillPixels(ctx, S, (x, y, u, v, data, idx) => {
    const macro = fbmTile(u, v, 4, 3, seed);
    const detail = tileNoise(u * 48, v * 48, 48, seed + 41);
    const grain = hash2(x + seed * 19, y + seed * 37);
    const m = (0.5 + 0.5 * Math.sin((u + v) * Math.PI * 6)) * 0.34;
    const patch = (macro - 0.5) * 34 + (detail - 0.5) * 18 + (grain - 0.5) * 16;
    setRgb(data, idx, br + (sr - br) * m + patch * 0.96, bg + (sg - bg) * m + patch * 1.06, bb + (sb - bb) * m + patch * 0.62);
  });
  for (let k = 0; k < Math.floor(S * 4.5); k++) {
    const gx = hash2(k + seed * 7, 11) * S;
    const gy = hash2(k + seed * 13, 29) * S;
    ctx.fillStyle = hash2(k, 53) > 0.45 ? 'rgba(230,238,165,0.14)' : 'rgba(22,48,18,0.16)';
    ctx.fillRect(gx, gy, 1.5, 3.2);
  }
}

function createGrassTextures(theme, isStreet) {
  const map = makeCanvasTex(512, (ctx, S) => {
    if (isStreet) {
      ctx.fillStyle = theme.bg;
      ctx.fillRect(0, 0, S, S);
      const step = 64;
      for (let sy = 0; sy < S; sy += step) {
        for (let sx = 0; sx < S; sx += step) {
          const v = (hash2(sx + 5, sy + 9) - 0.5) * 16;
          ctx.fillStyle = v > 0 ? `rgba(255,252,244,${v / 255})` : `rgba(18,22,28,${-v / 255})`;
          ctx.fillRect(sx, sy, step, step);
        }
      }
      ctx.strokeStyle = 'rgba(20,24,30,0.14)';
      ctx.lineWidth = 2;
      for (let i = 0; i <= S; i += step) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, S); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(S, i); ctx.stroke();
      }
      for (let y = 0; y < S; y += 3) {
        for (let x = 0; x < S; x += 3) {
          const n = hash2(x + 17, y + 41);
          if (n > 0.72) { ctx.fillStyle = 'rgba(255,255,255,0.045)'; ctx.fillRect(x, y, 2, 2); }
          else if (n < 0.25) { ctx.fillStyle = 'rgba(0,0,0,0.055)'; ctx.fillRect(x, y, 2, 2); }
        }
      }
    } else {
      drawOrganicGrass(ctx, S, theme.bg, theme.stripe, 3);
    }
  }, 1, true);

  const bump = makeCanvasTex(256, (ctx, S) => {
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const val = Math.round(70 + (fbmTile(u, v, 12, 3, 23) * 0.55 + hash2(x + 31, y + 71) * 0.45) * 125);
      setRgb(data, idx, val, val, val);
    });
  }, 1, false);

  return { map, bump };
}

function createOsmGrassTexture(theme) {
  return makeCanvasTex(256, (ctx, S) => drawOrganicGrass(ctx, S, theme.grass, theme.stripe, 11), 1, true);
}

function createForestFloorTexture(theme) {
  return makeCanvasTex(256, (ctx, S) => {
    const base = new THREE.Color(theme.forest);
    const br = base.r * 255, bg = base.g * 255, bb = base.b * 255;
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const d = (fbmTile(u, v, 5, 3, 59) - 0.5) * 42 + (hash2(x + 9, y + 73) - 0.5) * 20;
      setRgb(data, idx, br + d * 0.95, bg + d * 1.05, bb + d * 0.7);
    });
    for (let k = 0; k < 420; k++) {
      const lx = hash2(k, 17) * S, ly = hash2(k, 43) * S;
      ctx.fillStyle = hash2(k, 89) > 0.5 ? 'rgba(98,82,48,0.22)' : 'rgba(20,38,18,0.24)';
      ctx.fillRect(lx, ly, 2.5, 2.5);
    }
  }, 1, true);
}

function createAsphaltTextures() {
  const map = makeCanvasTex(512, (ctx, S) => {
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const macro = fbmTile(u, v, 6, 3, 7);
      const med = tileNoise(u * 64, v * 64, 64, 19);
      const grit = hash2(x + 13, y + 29);
      const speck = grit > 0.90 ? 18 : grit < 0.09 ? -16 : (grit - 0.5) * 14;
      const base = 58 + (macro - 0.5) * 15 + (med - 0.5) * 11 + speck;
      setRgb(data, idx, Math.max(24, Math.min(110, base * 0.95)), Math.max(26, Math.min(115, base)), Math.max(30, Math.min(126, base * 1.09)));
    });
    ctx.fillStyle = 'rgba(0,0,0,0.06)';
    ctx.fillRect(0, Math.floor(S * 0.5), S, 2);
  }, 1, true);

  const bump = makeCanvasTex(256, (ctx, S) => {
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const val = Math.round(78 + (tileNoise(u * 48, v * 48, 48, 37) * 0.45 + hash2(x + 71, y + 19) * 0.55) * 104);
      setRgb(data, idx, val, val, val);
    });
  }, 1, false);
  return { map, bump };
}

function createRunoffTexture(baseHex, seed = 21) {
  return makeCanvasTex(256, (ctx, S) => {
    const base = new THREE.Color(baseHex);
    const br = base.r * 255, bg = base.g * 255, bb = base.b * 255;
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const d = (fbmTile(u, v, 8, 3, seed) - 0.5) * 20 + (hash2(x + seed * 11, y + seed * 23) - 0.5) * 14;
      setRgb(data, idx, br + d, bg + d, bb + d);
    });
  }, 1, true);
}

function createGravelTexture(theme) {
  return makeCanvasTex(256, (ctx, S) => {
    ctx.fillStyle = theme.gravel;
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = theme.gravelDark;
    ctx.globalAlpha = 0.2;
    for (let y = 0; y < S; y += 16) ctx.fillRect(0, y, S, 4);
    ctx.fillStyle = theme.gravelLight;
    ctx.globalAlpha = 0.14;
    for (let y = 4; y < S; y += 16) ctx.fillRect(0, y, S, 3);
    ctx.globalAlpha = 1;
    for (let y = 0; y < S; y += 2) {
      for (let x = 0; x < S; x += 2) {
        const n = hash2(x + 101, y + 47);
        if (n > 0.72) { ctx.fillStyle = theme.gravelLight; ctx.fillRect(x, y, 2, 2); }
        else if (n < 0.26) { ctx.fillStyle = theme.gravelDark; ctx.fillRect(x, y, 2, 2); }
      }
    }
  }, 1, true);
}

function createFarmlandTexture(theme) {
  return makeCanvasTex(256, (ctx, S) => {
    const base = new THREE.Color(theme.farmland);
    const br = base.r * 255, bg = base.g * 255, bb = base.b * 255;
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const m = (fbmTile(u, v, 5, 3, 67) - 0.5) * 28 + (hash2(x, y) - 0.5) * 12 + Math.sin(v * Math.PI * 36) * 9;
      setRgb(data, idx, br + m, bg + m * 0.96, bb + m * 0.72);
    });
  }, 1, true);
}

function createPaddockTexture(theme) {
  return makeCanvasTex(256, (ctx, S) => {
    const base = new THREE.Color(theme.paddock);
    const br = base.r * 255, bg = base.g * 255, bb = base.b * 255;
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const n = (fbmTile(u, v, 6, 3, 83) - 0.5) * 22 + (hash2(x + 19, y + 3) - 0.5) * 12;
      setRgb(data, idx, br + n, bg + n, bb + n);
    });
    ctx.strokeStyle = 'rgba(30,36,44,0.14)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i <= S; i += 64) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(S, i); ctx.stroke();
    }
  }, 1, true);
}

function createFacadeTexture() {
  return makeCanvasTex(256, (ctx, S) => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, S, S);
    // Subtle plaster/concrete tonal grain
    for (let y = 0; y < S; y += 4) {
      for (let x = 0; x < S; x += 4) {
        const n = hash2(x + 5, y + 11);
        if (n > 0.68) { ctx.fillStyle = 'rgba(0,0,0,0.035)'; ctx.fillRect(x, y, 4, 4); }
      }
    }
    // Architectural stories with glazed windows, sills, and cornice bands
    for (let y = 14; y < S - 14; y += 36) {
      ctx.fillStyle = 'rgba(0,0,0,0.08)';
      ctx.fillRect(0, y - 5, S, 3);
      for (let x = 10; x < S - 10; x += 32) {
        // Window frame & glass
        ctx.fillStyle = 'rgba(22,36,54,0.52)';
        ctx.fillRect(x, y, 20, 20);
        // Subtle sky reflection in upper pane
        ctx.fillStyle = 'rgba(170,205,235,0.28)';
        ctx.fillRect(x + 2, y + 2, 16, 7);
        // Center mullion & sill
        ctx.fillStyle = 'rgba(240,242,245,0.45)';
        ctx.fillRect(x + 9, y, 2, 20);
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.fillRect(x - 1, y + 20, 22, 3);
      }
    }
  }, 1, true);
}

function createRoofTexture(isMed, isStreet) {
  return makeCanvasTex(256, (ctx, S) => {
    ctx.fillStyle = '#f2f2f2';
    ctx.fillRect(0, 0, S, S);
    if (isMed) {
      // Mediterranean terracotta tile courses (multiplied by roof vertex color)
      for (let y = 0; y < S; y += 16) {
        ctx.fillStyle = 'rgba(0,0,0,0.11)';
        ctx.fillRect(0, y, S, 3);
        ctx.fillStyle = 'rgba(255,245,230,0.09)';
        ctx.fillRect(0, y + 3, S, 4);
        for (let x = (y % 32 ? 8 : 0); x < S; x += 16) {
          ctx.fillStyle = 'rgba(0,0,0,0.07)';
          ctx.fillRect(x, y, 2, 16);
        }
      }
    } else {
      // Standing-seam commercial / industrial metal or membrane roof
      for (let x = 0; x < S; x += 16) {
        ctx.fillStyle = 'rgba(0,0,0,0.08)';
        ctx.fillRect(x, 0, 2, S);
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(x + 2, 0, 2, S);
      }
      // Subtle rooftop skylights / HVAC units for top-down & isometric fidelity
      const units = isStreet ? [[42, 36, 26, 18], [154, 128, 30, 20], [88, 192, 22, 16]] : [[48, 44, 22, 14], [164, 152, 26, 16]];
      for (const [ux, uy, uw, uh] of units) {
        ctx.fillStyle = 'rgba(0,0,0,0.14)';
        ctx.fillRect(ux + 3, uy + 3, uw, uh);
        ctx.fillStyle = 'rgba(215,222,230,0.65)';
        ctx.fillRect(ux, uy, uw, uh);
        ctx.strokeStyle = 'rgba(40,48,58,0.28)';
        ctx.lineWidth = 2;
        ctx.strokeRect(ux, uy, uw, uh);
      }
    }
    for (let y = 0; y < S; y += 4) {
      for (let x = 0; x < S; x += 4) {
        const n = hash2(x + 41, y + 83);
        if (n > 0.7) { ctx.fillStyle = 'rgba(255,255,255,0.04)'; ctx.fillRect(x, y, 4, 4); }
        else if (n < 0.25) { ctx.fillStyle = 'rgba(0,0,0,0.05)'; ctx.fillRect(x, y, 4, 4); }
      }
    }
  }, 1, true);
}

function createGrandstandTexture() {
  return makeCanvasTex(256, (ctx, S) => {
    ctx.fillStyle = '#e8e4dc';
    ctx.fillRect(0, 0, S, S);
    // Stepped seating tiers along U (V runs front-to-back)
    for (let y = 0; y < S; y += 16) {
      ctx.fillStyle = 'rgba(24,30,38,0.20)';
      ctx.fillRect(0, y, S, 4);
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(0, y + 4, S, 3);
      ctx.fillStyle = 'rgba(55,66,82,0.12)';
      ctx.fillRect(0, y + 8, S, 5);
    }
    // Concrete access aisles with subtle yellow stair safety marks
    for (const ax of [60, 188]) {
      ctx.fillStyle = 'rgba(180,184,190,0.65)';
      ctx.fillRect(ax, 0, 12, S);
      ctx.fillStyle = 'rgba(235,190,52,0.55)';
      for (let y = 2; y < S; y += 16) ctx.fillRect(ax + 1, y, 10, 2);
    }
  }, 1, true);
}

function createCheckerTexture() {
  return makeCanvasTex(128, (ctx, S) => {
    const rows = 4, cols = 16;
    const cw = S / cols, ch = S / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#f8fafc' : '#14171d';
        ctx.fillRect(c * cw, r * ch, cw, ch);
      }
    }
  }, 1, true);
}

function createBrakeBoardTexture(dist) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 96;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#f6f7f9';
  ctx.fillRect(0, 0, 128, 96);
  ctx.strokeStyle = '#181c24';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 120, 88);
  ctx.fillStyle = '#d93832';
  ctx.fillRect(8, 8, 112, 12);
  ctx.fillStyle = '#14171d';
  ctx.font = '900 48px "Titillium Web", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(dist), 64, 58);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/* ---------- Animated Sunlit Water Shader ---------- */
function createWaterMaterial(theme) {
  const uniforms = {
    uTime: { value: 0 },
    uDeep: { value: new THREE.Color(theme.water).multiplyScalar(0.76) },
    uShallow: { value: new THREE.Color(theme.water).lerp(new THREE.Color(theme.waterRim), 0.35) },
    uSpec: { value: new THREE.Color(0xfff4d6) },
    uSunDir: { value: new THREE.Vector3(SUN.dx, 0.9, SUN.dy).normalize() },
  };
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uDeep;
      uniform vec3 uShallow;
      uniform vec3 uSpec;
      uniform vec3 uSunDir;
      varying vec3 vWorldPos;
      void main() {
        vec2 p = vWorldPos.xz;
        float w1 = sin(p.x * 0.72 + uTime * 1.1 + cos(p.y * 0.55 - uTime * 0.7));
        float w2 = cos(p.y * 0.95 - uTime * 0.9 + sin(p.x * 0.45 + uTime * 0.6));
        float wave = 0.5 + 0.25 * w1 + 0.25 * w2;
        vec3 col = mix(uDeep, uShallow, wave * 0.68);
        vec3 n = normalize(vec3((w1 - w2) * 0.08, 1.0, (w1 + w2) * 0.08));
        vec3 v = normalize(vec3(0.32, 0.72, 0.61));
        vec3 h = normalize(uSunDir + v);
        float spec = pow(max(dot(n, h), 0.0), 42.0);
        float glint = smoothstep(0.84, 0.99, wave) * 0.14;
        col += uSpec * (spec * 0.55 + glint);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/* ---------- Geometry Builders (Correct +Y Upward Winding!) ---------- */
function cleanRing(ring) {
  if (!ring || ring.length < 3) return null;
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1e-4) {
      out.push(p);
    }
  }
  if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-4) {
    out.pop();
  }
  return out.length >= 3 ? out : null;
}

function triangulatePolyGeo(outer, holes, toWorld, y, tileM = 30) {
  const cOuter = cleanRing(outer);
  if (!cOuter) return null;
  const contour = cOuter.map(([x, py]) => new THREE.Vector2(x, py));
  const holeContours = [];
  const allPts = [...cOuter];
  if (holes && holes.length) {
    for (const h of holes) {
      const ch = cleanRing(h);
      if (ch) {
        holeContours.push(ch.map(([x, py]) => new THREE.Vector2(x, py)));
        for (const p of ch) allPts.push(p);
      }
    }
  }
  let faces;
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, holeContours);
  } catch {
    return null;
  }
  if (!faces || !faces.length) return null;

  const n = allPts.length;
  const pos = new Float32Array(n * 3);
  const norm = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const [mx, my] = allPts[i];
    const w = toWorld(mx, my);
    pos[i * 3] = w.x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = w.z;
    norm[i * 3 + 1] = 1;
    uv[i * 2] = mx / tileM;
    uv[i * 2 + 1] = my / tileM;
  }
  const idx = new Uint32Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    // Reverse ShapeUtils CCW (x,y) -> (+Y) facing in (x,0,z)
    idx[i * 3] = faces[i][0];
    idx[i * 3 + 1] = faces[i][2];
    idx[i * 3 + 2] = faces[i][1];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

function extrudeBuildingGeos(outer, holes, toWorld, y0, height, wallCol, roofCol, scale, roofAxis = null, roofTileM = 18) {
  const cOuter = cleanRing(outer);
  if (!cOuter) return null;
  const contour = cOuter.map(([x, py]) => new THREE.Vector2(x, py));
  // Ensure consistent signed area for outward wall normals & find longest wall for aligned roof UVs
  let area2 = 0, bestLen = -1, rux = 1, ruy = 0;
  for (let i = 0; i < cOuter.length; i++) {
    const a = cOuter[i], b = cOuter[(i + 1) % cOuter.length];
    area2 += a[0] * b[1] - b[0] * a[1];
    const dl = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (dl > bestLen && dl > 1e-6) { bestLen = dl; rux = (b[0] - a[0]) / dl; ruy = (b[1] - a[1]) / dl; }
  }
  if (roofAxis) { rux = roofAxis.ux; ruy = roofAxis.uy; }
  const rvx = -ruy, rvy = rux;
  const wallRing = area2 < 0 ? [...cOuter].reverse() : cOuter;
  const holeContours = [];
  const allPts = [...cOuter];
  if (holes && holes.length) {
    for (const h of holes) {
      const ch = cleanRing(h);
      if (ch) {
        holeContours.push(ch.map(([x, py]) => new THREE.Vector2(x, py)));
        for (const p of ch) allPts.push(p);
      }
    }
  }
  let faces;
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, holeContours);
  } catch {
    return null;
  }
  if (!faces || !faces.length) return null;

  // Roof geometry with wall-aligned UVs so tiles, seams, and grandstand rows run cleanly along the building
  const rn = allPts.length;
  const rPos = new Float32Array(rn * 3);
  const rNorm = new Float32Array(rn * 3);
  const rUv = new Float32Array(rn * 2);
  const rCol = new Float32Array(rn * 3);
  const yTop = y0 + height;
  for (let i = 0; i < rn; i++) {
    const px = allPts[i][0], py = allPts[i][1];
    const w = toWorld(px, py);
    rPos[i * 3] = w.x; rPos[i * 3 + 1] = yTop; rPos[i * 3 + 2] = w.z;
    rNorm[i * 3 + 1] = 1;
    rUv[i * 2] = (px * rux + py * ruy) / roofTileM;
    rUv[i * 2 + 1] = (px * rvx + py * rvy) / roofTileM;
    rCol[i * 3] = roofCol.r; rCol[i * 3 + 1] = roofCol.g; rCol[i * 3 + 2] = roofCol.b;
  }
  const rIdx = new Uint32Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    rIdx[i * 3] = faces[i][0];
    rIdx[i * 3 + 1] = faces[i][2];
    rIdx[i * 3 + 2] = faces[i][1];
  }
  const roofGeo = new THREE.BufferGeometry();
  roofGeo.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
  roofGeo.setAttribute('normal', new THREE.BufferAttribute(rNorm, 3));
  roofGeo.setAttribute('uv', new THREE.BufferAttribute(rUv, 2));
  roofGeo.setAttribute('color', new THREE.BufferAttribute(rCol, 3));
  roofGeo.setIndex(new THREE.BufferAttribute(rIdx, 1));

  // Wall quads with subtle bottom-to-top AO shading & architectural window UVs
  const m = wallRing.length;
  const wPos = new Float32Array(m * 4 * 3);
  const wNorm = new Float32Array(m * 4 * 3);
  const wUv = new Float32Array(m * 4 * 2);
  const wCol = new Float32Array(m * 4 * 3);
  const wIdx = new Uint32Array(m * 6);
  const hMeters = height / Math.max(1e-5, scale);
  const vTile = Math.max(0.5, hMeters / 12);

  for (let i = 0; i < m; i++) {
    const a = wallRing[i], b = wallRing[(i + 1) % m];
    const wa = toWorld(a[0], a[1]), wb = toWorld(b[0], b[1]);
    const dx = wb.x - wa.x, dz = wb.z - wa.z;
    const segLen = Math.hypot(dx, dz) || 1e-5;
    // For CCW in (x,z) with +z down, outward normal is (dz, -dx)
    const nx = dz / segLen, nz = -dx / segLen;
    const uTile = Math.max(0.5, Math.hypot(b[0] - a[0], b[1] - a[1]) / 14);
    const base = i * 4;
    const pts4 = [
      [wa.x, y0, wa.z, 0, 0, 0.74],
      [wb.x, y0, wb.z, uTile, 0, 0.74],
      [wb.x, yTop, wb.z, uTile, vTile, 1.0],
      [wa.x, yTop, wa.z, 0, vTile, 1.0],
    ];
    for (let k = 0; k < 4; k++) {
      const vi = base + k;
      wPos[vi * 3] = pts4[k][0]; wPos[vi * 3 + 1] = pts4[k][1]; wPos[vi * 3 + 2] = pts4[k][2];
      wNorm[vi * 3] = nx; wNorm[vi * 3 + 1] = 0; wNorm[vi * 3 + 2] = nz;
      wUv[vi * 2] = pts4[k][3]; wUv[vi * 2 + 1] = pts4[k][4];
      const ao = pts4[k][5];
      wCol[vi * 3] = wallCol.r * ao; wCol[vi * 3 + 1] = wallCol.g * ao; wCol[vi * 3 + 2] = wallCol.b * ao;
    }
    wIdx[i * 6] = base; wIdx[i * 6 + 1] = base + 2; wIdx[i * 6 + 2] = base + 1;
    wIdx[i * 6 + 3] = base; wIdx[i * 6 + 4] = base + 3; wIdx[i * 6 + 5] = base + 2;
  }
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.BufferAttribute(wPos, 3));
  wallGeo.setAttribute('normal', new THREE.BufferAttribute(wNorm, 3));
  wallGeo.setAttribute('uv', new THREE.BufferAttribute(wUv, 2));
  wallGeo.setAttribute('color', new THREE.BufferAttribute(wCol, 3));
  wallGeo.setIndex(new THREE.BufferAttribute(wIdx, 1));

  return { wallGeo, roofGeo };
}

// Flat ribbon with upward (+Y) normals and isotropic world-space UVs (tileWorld = world units per 1 UV repeat)
function buildFlatRibbonGeo(leftPts, rightPts, yLeftFn, yRightFn, closed = false, tileWorld = 1) {
  const n = leftPts.length;
  if (n < 2) return null;
  const pos = new Float32Array(n * 2 * 3);
  const uv = new Float32Array(n * 2 * 2);
  const invTile = 1 / Math.max(1e-4, tileWorld);
  let dist = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const mx0 = (leftPts[i - 1].x + rightPts[i - 1].x) * 0.5;
      const mz0 = (leftPts[i - 1].z + rightPts[i - 1].z) * 0.5;
      const mx1 = (leftPts[i].x + rightPts[i].x) * 0.5;
      const mz1 = (leftPts[i].z + rightPts[i].z) * 0.5;
      dist += Math.hypot(mx1 - mx0, mz1 - mz0);
    }
    const yl = yLeftFn(i), yr = yRightFn ? yRightFn(i) : yl;
    const wSeg = Math.hypot(rightPts[i].x - leftPts[i].x, rightPts[i].z - leftPts[i].z);
    pos[i * 6] = leftPts[i].x; pos[i * 6 + 1] = yl; pos[i * 6 + 2] = leftPts[i].z;
    pos[i * 6 + 3] = rightPts[i].x; pos[i * 6 + 4] = yr; pos[i * 6 + 5] = rightPts[i].z;
    uv[i * 4] = dist * invTile; uv[i * 4 + 1] = 0;
    uv[i * 4 + 2] = dist * invTile; uv[i * 4 + 3] = wSeg * invTile;
  }
  const segs = closed ? n : n - 1;
  const idx = new Uint32Array(segs * 6);
  for (let i = 0; i < segs; i++) {
    const a = i * 2, b = i * 2 + 1;
    const c = ((i + 1) % n) * 2, d = ((i + 1) % n) * 2 + 1;
    // Upward (+Y) winding: (a, b, c) and (b, d, c)
    idx[i * 6] = a; idx[i * 6 + 1] = b; idx[i * 6 + 2] = c;
    idx[i * 6 + 3] = b; idx[i * 6 + 4] = d; idx[i * 6 + 5] = c;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  return geo;
}

// Clamped-miter flat ribbon with optional semicircular end-caps for smooth road junctions
function buildMiterRibbonGeo(pts, halfW, yFn, tileWorld = 1, roundCaps = false) {
  if (!pts || pts.length < 2) return null;
  const clean = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(pts[i].x - prev.x, pts[i].z - prev.z) > 1e-4) clean.push(pts[i]);
  }
  const n = clean.length;
  if (n < 2) return null;

  const segT = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = clean[i + 1].x - clean[i].x, dz = clean[i + 1].z - clean[i].z;
    const dl = Math.hypot(dx, dz) || 1;
    segT[i] = { x: dx / dl, z: dz / dl };
  }

  const lPts = new Array(n), rPts = new Array(n);
  for (let i = 0; i < n; i++) {
    let nx, nz, miter = 1;
    if (i === 0) {
      nx = -segT[0].z; nz = segT[0].x;
    } else if (i === n - 1) {
      nx = -segT[n - 2].z; nz = segT[n - 2].x;
    } else {
      const t0 = segT[i - 1], t1 = segT[i];
      const n0x = -t0.z, n0z = t0.x;
      const n1x = -t1.z, n1z = t1.x;
      const bx = n0x + n1x, bz = n0z + n1z;
      const bl = Math.hypot(bx, bz);
      if (bl < 1e-4) {
        nx = n0x; nz = n0z;
      } else {
        nx = bx / bl; nz = bz / bl;
        const dot = Math.max(0.55, nx * n0x + nz * n0z);
        miter = Math.min(1.6, 1 / dot);
      }
    }
    const off = halfW * miter;
    lPts[i] = { x: clean[i].x - nx * off, z: clean[i].z - nz * off };
    rPts[i] = { x: clean[i].x + nx * off, z: clean[i].z + nz * off };
  }

  const ribbon = buildFlatRibbonGeo(lPts, rPts, yFn, yFn, false, tileWorld);
  if (!roundCaps || !ribbon) return ribbon;

  const invTile = 1 / Math.max(1e-4, tileWorld);
  const capSegs = 5;
  const parts = [ribbon];
  const addCap = (center, y, dirX, dirZ) => {
    // dir points outward from the ribbon end; +Y winding: (center, pA, pB)
    const ang0 = Math.atan2(dirZ, dirX);
    const vCount = capSegs + 2;
    const pos = new Float32Array(vCount * 3);
    const uv = new Float32Array(vCount * 2);
    const idx = new Uint32Array(capSegs * 3);
    pos[0] = center.x; pos[1] = y; pos[2] = center.z;
    uv[0] = center.x * invTile; uv[1] = center.z * invTile;
    for (let k = 0; k <= capSegs; k++) {
      const a = ang0 - Math.PI * 0.5 + (k / capSegs) * Math.PI;
      const vi = k + 1;
      const px = center.x + Math.cos(a) * halfW;
      const pz = center.z + Math.sin(a) * halfW;
      pos[vi * 3] = px;
      pos[vi * 3 + 1] = y;
      pos[vi * 3 + 2] = pz;
      uv[vi * 2] = px * invTile;
      uv[vi * 2 + 1] = pz * invTile;
    }
    for (let k = 0; k < capSegs; k++) {
      idx[k * 3] = 0;
      idx[k * 3 + 1] = k + 2;
      idx[k * 3 + 2] = k + 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    parts.push(g);
  };
  addCap(clean[0], yFn(0), -segT[0].x, -segT[0].z);
  addCap(clean[n - 1], yFn(n - 1), segT[n - 2].x, segT[n - 2].z);
  return mergeGeos(parts);
}

// Smooth mitered 3D extruded wall along a polyline (unfolds local offset bowties so corners never spike)
function buildWallRibbonGeo(pts, yBaseFn, height, halfThick, colA, colB = null, stripeLen = 0, closed = false) {
  if (!pts || pts.length < 2) return null;
  const rawYs = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) rawYs[i] = yBaseFn(i);
  const unf = unfoldOffsetPolyline(pts, rawYs, closed);
  const p = unf.pts, yArr = unf.ys;
  const n = p.length;
  if (n < 2) return null;

  const segCount = closed ? n : n - 1;
  const segN = new Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const j = (i + 1) % n;
    const dx = p[j].x - p[i].x, dz = p[j].z - p[i].z;
    const dl = Math.hypot(dx, dz) || 1;
    segN[i] = { nx: -dz / dl, nz: dx / dl };
  }

  const left = new Array(n), right = new Array(n);
  const dirs = new Array(n);
  for (let i = 0; i < n; i++) {
    let nx, nz, miter = 1;
    if (!closed && i === 0) {
      nx = segN[0].nx; nz = segN[0].nz;
    } else if (!closed && i === n - 1) {
      nx = segN[segCount - 1].nx; nz = segN[segCount - 1].nz;
    } else {
      const n0 = segN[(i - 1 + segCount) % segCount];
      const n1 = segN[i % segCount];
      const bx = n0.nx + n1.nx, bz = n0.nz + n1.nz;
      const bl = Math.hypot(bx, bz);
      if (bl < 1e-4) {
        nx = n0.nx; nz = n0.nz;
      } else {
        nx = bx / bl; nz = bz / bl;
        const dot = Math.max(0.55, nx * n0.nx + nz * n0.nz);
        miter = Math.min(1.5, 1 / dot);
      }
    }
    dirs[i] = { nx, nz };
    const off = halfThick * miter;
    left[i] = { x: p[i].x - nx * off, z: p[i].z - nz * off };
    right[i] = { x: p[i].x + nx * off, z: p[i].z + nz * off };
  }

  const segs = segCount;
  // 3 visible quads per segment (top, left side, right side) = 12 verts, 18 indices per seg
  const pos = new Float32Array(segs * 12 * 3);
  const norm = new Float32Array(segs * 12 * 3);
  const col = new Float32Array(segs * 12 * 3);
  const idx = new Uint32Array(segs * 18);

  let runDist = 0;
  let vi = 0, ii = 0;
  const pushQuad = (p0, p1, p2, p3, nx, ny, nz, c) => {
    const base = vi;
    const arr = [p0, p1, p2, p3];
    for (let k = 0; k < 4; k++) {
      pos[vi * 3] = arr[k][0]; pos[vi * 3 + 1] = arr[k][1]; pos[vi * 3 + 2] = arr[k][2];
      norm[vi * 3] = nx; norm[vi * 3 + 1] = ny; norm[vi * 3 + 2] = nz;
      col[vi * 3] = c.r; col[vi * 3 + 1] = c.g; col[vi * 3 + 2] = c.b;
      vi++;
    }
    idx[ii++] = base; idx[ii++] = base + 1; idx[ii++] = base + 2;
    idx[ii++] = base; idx[ii++] = base + 2; idx[ii++] = base + 3;
  };

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    const segL = Math.hypot(p[j].x - p[i].x, p[j].z - p[i].z);
    const y0 = yArr[i], y1 = yArr[j];
    const t0 = y0 + height, t1 = y1 + height;
    const c = (colB && stripeLen > 0 && Math.floor(runDist / stripeLen) % 2 === 1) ? colB : colA;
    runDist += segL;

    const l0 = left[i], l1 = left[j], r0 = right[i], r1 = right[j];
    const onx = segN[i].nx, onz = segN[i].nz;

    // Top face (+Y)
    pushQuad([l0.x, t0, l0.z], [r0.x, t0, r0.z], [r1.x, t1, r1.z], [l1.x, t1, l1.z], 0, 1, 0, c);
    // Right face (+normal)
    pushQuad([r0.x, y0, r0.z], [r1.x, y1, r1.z], [r1.x, t1, r1.z], [r0.x, t0, r0.z], onx, 0, onz, c);
    // Left face (-normal)
    pushQuad([l1.x, y1, l1.z], [l0.x, y0, l0.z], [l0.x, t0, l0.z], [l1.x, t1, l1.z], -onx, 0, -onz, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

// Beveled, serrated 3D raised kerb ribbon with longitudinal end tapers and alternating painted rumble ribs
function buildKerbRibbonGeo(pts, yBaseFn, side, kerbH, widthIn, widthOut, colA, colB, stripeLen) {
  if (!pts || pts.length < 2) return null;
  const rawYs = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) rawYs[i] = yBaseFn(i);
  const unf = unfoldOffsetPolyline(pts, rawYs, false);
  const p = unf.pts, yArr = unf.ys;
  const n = p.length;
  if (n < 2) return null;

  const segCount = n - 1;
  const segN = new Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const dx = p[i + 1].x - p[i].x, dz = p[i + 1].z - p[i].z;
    const dl = Math.hypot(dx, dz) || 1;
    segN[i] = { nx: -dz / dl, nz: dx / dl };
  }

  const dirs = new Array(n);
  const miters = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let nx, nz, miter = 1;
    if (i === 0) {
      nx = segN[0].nx; nz = segN[0].nz;
    } else if (i === n - 1) {
      nx = segN[segCount - 1].nx; nz = segN[segCount - 1].nz;
    } else {
      const n0 = segN[i - 1], n1 = segN[i];
      const bx = n0.nx + n1.nx, bz = n0.nz + n1.nz;
      const bl = Math.hypot(bx, bz);
      if (bl < 1e-4) {
        nx = n0.nx; nz = n0.nz;
      } else {
        nx = bx / bl; nz = bz / bl;
        miter = Math.min(1.45, 1 / Math.max(0.55, nx * n0.nx + nz * n0.nz));
      }
    }
    dirs[i] = { nx: nx * side, nz: nz * side };
    miters[i] = miter;
  }

  const totalW = widthIn + widthOut;
  const dFracs = [-widthIn, -widthIn + totalW * 0.28, -widthIn + totalW * 0.82, widthOut];
  const prof = new Array(n);
  for (let i = 0; i < n; i++) {
    const taper = Math.min(1, Math.min(i, n - 1 - i) / 2.2);
    const hHere = kerbH * (0.15 + 0.85 * taper);
    const rib = (i % 2 === 0) ? 1.0 : 0.86;
    const y0 = yArr[i];
    const ys = [y0 + 0.0005, y0 + hHere * rib, y0 + hHere * rib, y0 - 0.003];
    const row = new Array(4);
    for (let k = 0; k < 4; k++) {
      const d = dFracs[k] * miters[i];
      row[k] = [p[i].x + dirs[i].nx * d, ys[k], p[i].z + dirs[i].nz * d];
    }
    prof[i] = row;
  }

  // 3 quads per segment (inner ramp, crest plateau, outer drop) = 12 verts, 18 indices per seg
  const pos = new Float32Array(segCount * 12 * 3);
  const norm = new Float32Array(segCount * 12 * 3);
  const col = new Float32Array(segCount * 12 * 3);
  const idx = new Uint32Array(segCount * 18);

  let runDist = 0;
  let vi = 0, ii = 0;
  const pushQuad = (a, b, cPt, dPt, clr) => {
    const base = vi;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = cPt[0] - a[0], vy = cPt[1] - a[1], vz = cPt[2] - a[2];
    let qnx = uy * vz - uz * vy, qny = uz * vx - ux * vz, qnz = ux * vy - uy * vx;
    const ql = Math.hypot(qnx, qny, qnz) || 1;
    qnx /= ql; qny /= ql; qnz /= ql;
    const arr = [a, b, cPt, dPt];
    for (let k = 0; k < 4; k++) {
      pos[vi * 3] = arr[k][0]; pos[vi * 3 + 1] = arr[k][1]; pos[vi * 3 + 2] = arr[k][2];
      norm[vi * 3] = qnx; norm[vi * 3 + 1] = qny; norm[vi * 3 + 2] = qnz;
      col[vi * 3] = clr.r; col[vi * 3 + 1] = clr.g; col[vi * 3 + 2] = clr.b;
      vi++;
    }
    idx[ii++] = base; idx[ii++] = base + 1; idx[ii++] = base + 2;
    idx[ii++] = base; idx[ii++] = base + 2; idx[ii++] = base + 3;
  };

  for (let i = 0; i < segCount; i++) {
    const segL = Math.hypot(p[i + 1].x - p[i].x, p[i + 1].z - p[i].z);
    const clr = (colB && stripeLen > 0 && Math.floor(runDist / stripeLen) % 2 === 1) ? colB : colA;
    runDist += segL;
    for (let k = 0; k < 3; k++) {
      if (side > 0) {
        pushQuad(prof[i][k], prof[i][k + 1], prof[i + 1][k + 1], prof[i + 1][k], clr);
      } else {
        pushQuad(prof[i][k + 1], prof[i][k], prof[i + 1][k], prof[i + 1][k + 1], clr);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

/* ---------- Organic Multi-Lobe Tree Geometries ---------- */
function buildDeciduousCrownGeo() {
  const parts = [];
  const specs = [
    [0, 0.96, 0, 0.86],
    [0.54, 0.70, 0.34, 0.62],
    [-0.50, 0.74, 0.38, 0.60],
    [0.14, 0.68, -0.54, 0.64],
    [-0.44, 0.76, -0.34, 0.54],
    [0.42, 1.24, -0.22, 0.52],
    [-0.08, 1.46, 0.14, 0.56],
  ];
  for (let s = 0; s < specs.length; s++) {
    const [ox, oy, oz, rad] = specs[s];
    const g = new THREE.IcosahedronGeometry(rad, 1);
    const p = g.getAttribute('position');
    const col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      // Deterministic organic foliage ruffling
      const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
      const j = 0.86 + hash2(Math.round((vx + ox) * 23) + s * 17, Math.round((vz + oz) * 23) + Math.round(vy * 19)) * 0.28;
      const nx = vx * j + ox, ny = vy * j + oy, nz = vz * j + oz;
      p.setXYZ(i, nx, ny, nz);
      const hFrac = Math.max(0, Math.min(1, (ny - 0.1) / 1.95));
      const shade = 0.58 + hFrac * 0.54;
      col[i * 3] = shade * (0.95 + hFrac * 0.10);
      col[i * 3 + 1] = shade * (0.98 + hFrac * 0.06);
      col[i * 3 + 2] = shade * 0.90;
    }
    g.computeVertexNormals();
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }
  return mergeGeos(parts);
}

function buildCypressCrownGeo() {
  const parts = [];
  const tiers = [
    [0.64, 1.05, 0.50],
    [0.54, 1.05, 1.15],
    [0.40, 1.00, 1.78],
    [0.24, 0.82, 2.30],
  ];
  for (let t = 0; t < tiers.length; t++) {
    const [r, h, cy] = tiers[t];
    const g = new THREE.ConeGeometry(r, h, 8);
    g.rotateY(t * 0.42);
    g.translate(0, cy, 0);
    const p = g.getAttribute('position');
    const col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const hFrac = Math.max(0, Math.min(1, p.getY(i) / 2.7));
      const shade = 0.60 + hFrac * 0.50;
      col[i * 3] = shade;
      col[i * 3 + 1] = shade * 1.04;
      col[i * 3 + 2] = shade * 0.92;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }
  return mergeGeos(parts);
}

/* ---------- Main Track & OSM Diorama Builder (split by job) ---------- */
function addMergedGround(group, geos, matOrFn, renderOrder = 0) {
  if (!geos || !geos.length) return;
  const merged = mergeGeos(geos);
  if (!merged) return;
  const mat = typeof matOrFn === 'function' ? matOrFn() : matOrFn;
  mat.depthWrite = false;
  const mesh = new THREE.Mesh(merged, mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = renderOrder;
  group.add(mesh);
}

function buildOsmScenery(ctx) {
  const { G, toWorld, scale, group, theme, envCache, isStreet, isOval, isMed, isCoastal, clearance, isCamForeground, getGravelMat, grassBump, asphaltBump } = ctx;
  const polyBuckets = { farmland: [], grass: [], forest: [], gravel: [], asphalt_paddock: [], water: [] };
  const serviceRoadGeos = [], osmBarrierGeos = [];
  const bldgWallGeos = [], bldgRoofGeos = [], gsTierGeos = [], gsRoofGeos = [];
  const spectatorList = [], treeList = [], osmBuildingsBox = [];
  let hasOsmGrandstands = false;

  const wallColorBase = new THREE.Color(theme.building);
  const roofColorBase = new THREE.Color(theme.buildingRoof || theme.buildingRim);
  const gsBaseCol = new THREE.Color(theme.grandstand);
  const gsRoofCol = new THREE.Color(theme.grandstandRim);
  const barrierColW = new THREE.Color(theme.barrier || '#edf0f4');
  const medWalls = [0xe8dcc8, 0xe2cfb4, 0xd8c6ae, 0xede4d5, 0xdcc2a2].map(c => new THREE.Color(c));
  const medRoofs = [0xc96e4b, 0xb85f40, 0xd17e58, 0xa86048, 0x9b8e7e].map(c => new THREE.Color(c));
  const cityWalls = [0xd6d9de, 0xc8cfd8, 0xe2dfd8, 0xbec7d2, 0xd9d2c7].map(c => new THREE.Color(c));
  const cityRoofs = [0x8b95a2, 0x737d8a, 0xa2abb6, 0x677280].map(c => new THREE.Color(c));

  for (let i = 0; i < envCache.length; i++) {
    const item = envCache[i];
    const { f, kind, bbox } = item;

    if (f.outer) {
      if (kind === 'farmland') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.006, 48);
        if (g) polyBuckets.farmland.push(g);
      } else if (kind === 'grass') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.012, 32);
        if (g) polyBuckets.grass.push(g);
      } else if (kind === 'forest') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.018, 28);
        if (g) polyBuckets.forest.push(g);
        if (item.trees) {
          for (const tr of item.trees) {
            if (clearance.asphaltClearance(tr.wx, tr.wy) > 3.6) treeList.push(tr);
          }
        }
      } else if (kind === 'water') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.024, 40);
        if (g) polyBuckets.water.push(g);
      } else if (kind === 'gravel') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.030, 14);
        if (g) polyBuckets.gravel.push(g);
      } else if (kind === 'asphalt_paddock') {
        const g = triangulatePolyGeo(f.outer, f.holes, toWorld, 0.040, 24);
        if (g) polyBuckets.asphalt_paddock.push(g);
      } else if (kind === 'building') {
        if (!clearance.isPolyClear(f.outer, 1.3)) continue;
        const cx = (bbox.minX + bbox.maxX) * 0.5, cy = (bbox.minY + bbox.maxY) * 0.5;
        const nt = clearance.nearestTrack(cx, cy);
        osmBuildingsBox.push(bbox);
        const hSeed = hash2(Math.round(cx), Math.round(cy));
        const area = Math.max(10, (bbox.maxX - bbox.minX) * (bbox.maxY - bbox.minY));
        const inFront = isCamForeground(cx, cy);
        let hMeters;
        if (inFront) {
          hMeters = isStreet ? (3.8 + hSeed * 3.4) : (3.2 + hSeed * 2.6);
        } else if (isStreet) {
          const backBoost = Math.min(1, Math.max(0.45, (nt.dist - 12) / 55));
          hMeters = (8 + hSeed * 15) * backBoost * (area > 400 ? 1.18 : 0.88);
        } else if (isOval) {
          hMeters = 4.5 + hSeed * 5.5;
        } else {
          hMeters = 3.8 + hSeed * 5.2 + (area > 600 ? 2.4 : 0);
        }
        const hWorld = Math.max(0.24, Math.min(inFront ? 1.05 : 4.2, hMeters * scale));
        let wc, rc;
        if (isMed) {
          wc = medWalls[Math.floor(hSeed * medWalls.length)];
          rc = medRoofs[Math.floor(hash2(Math.round(cx) + 7, Math.round(cy) + 13) * medRoofs.length)];
        } else if (isStreet || isCoastal) {
          wc = cityWalls[Math.floor(hSeed * cityWalls.length)];
          rc = cityRoofs[Math.floor(hash2(Math.round(cx) + 7, Math.round(cy) + 13) * cityRoofs.length)];
        } else {
          wc = wallColorBase.clone().multiplyScalar(0.88 + hSeed * 0.22);
          rc = roofColorBase.clone().multiplyScalar(0.9 + hSeed * 0.18);
        }
        const ex = extrudeBuildingGeos(f.outer, f.holes, toWorld, 0.02, hWorld, wc, rc, scale, null, isMed ? 12 : 20);
        if (ex) { bldgWallGeos.push(ex.wallGeo); bldgRoofGeos.push(ex.roofGeo); }
      } else if (kind === 'grandstand' && item.gs) {
        if (!clearance.isPolyClear(f.outer, 1.2)) continue;
        hasOsmGrandstands = true;
        const cx = (bbox.minX + bbox.maxX) * 0.5, cy = (bbox.minY + bbox.maxY) * 0.5;
        const inFront = isCamForeground(cx, cy);
        const gsH = Math.max(0.28, Math.min(inFront ? 0.85 : 1.55, (inFront ? 4.8 : 8.2) * scale));
        const ex = extrudeBuildingGeos(f.outer, f.holes, toWorld, 0.02, gsH, gsBaseCol, gsRoofCol.clone().multiplyScalar(0.96), scale, { ux: item.gs.ux, uy: item.gs.uy }, 14);
        if (ex) { gsTierGeos.push(ex.wallGeo); gsRoofGeos.push(ex.roofGeo); }
        for (const sp of item.gs.spectators) {
          spectatorList.push({ wx: sp.wx, wy: sp.wy, y: 0.03 + gsH, col: sp.col });
        }
      }
    } else if (f.line && f.line.length >= 2) {
      if (kind === 'service_road') {
        const rHalf = Math.max(0.12, 2.1 * scale);
        const runs = clipPolylineByClearance(
          f.line,
          (x, y) => clearance.asphaltClearance(x, y) > -1.0,
          2.5,
          2.0
        );
        for (const run of runs) {
          const smooth = roundPolylineCorners(run, 6.5, 4);
          const wPts = smooth.map(([x, y]) => toWorld(x, y));
          const g = buildMiterRibbonGeo(wPts, rHalf, () => 0.035, 12 * scale, true);
          if (g) serviceRoadGeos.push(g);
        }
      } else if (kind === 'barrier') {
        const runs = clipPolylineByClearance(
          f.line,
          (x, y) => clearance.asphaltClearance(x, y) > 1.0 && clearance.pitClearance(x, y) > 1.4,
          2.0,
          3.0
        );
        const bH = Math.max(0.11, 1.15 * scale), bT = Math.max(0.035, 0.35 * scale);
        for (const run of runs) {
          const smooth = roundPolylineCorners(run, 3.5, 3);
          const wPts = smooth.map(([x, y]) => toWorld(x, y));
          const g = buildWallRibbonGeo(wPts, () => 0.036, bH, bT, barrierColW, null, 0, false);
          if (g) osmBarrierGeos.push(g);
        }
      }
    }
  }

  addMergedGround(group, polyBuckets.farmland, () => new THREE.MeshStandardMaterial({ map: createFarmlandTexture(theme), bumpMap: grassBump, bumpScale: 0.03, roughness: 0.96, metalness: 0 }), 1);
  addMergedGround(group, polyBuckets.grass, () => new THREE.MeshStandardMaterial({ map: createOsmGrassTexture(theme), bumpMap: grassBump, bumpScale: 0.035, roughness: 0.94, metalness: 0 }), 2);
  addMergedGround(group, polyBuckets.forest, () => new THREE.MeshStandardMaterial({ map: createForestFloorTexture(theme), bumpMap: grassBump, bumpScale: 0.04, roughness: 0.96, metalness: 0 }), 3);

  // Monaco: OSM sea coastlines are polylines rather than water polygons, so add Port Hercule & the Mediterranean basin
  if (ctx.T.id === 'monaco') {
    const portHercule = [
      [-245, 22], [-180, -4], [-105, -14], [-38, -6], [68, -42],
      [185, -92], [335, -185], [415, -285], [485, -420],
      [1400, -420], [1400, 1100], [240, 1100], [210, 460],
      [165, 392], [42, 388], [-105, 398], [-178, 385],
      [-184, 302], [-192, 235], [-202, 185], [-205, 138], [-255, 92],
    ];
    const hg = triangulatePolyGeo(portHercule, null, toWorld, 0.024, 40);
    if (hg) polyBuckets.water.push(hg);
  }

  let waterMat = null;
  if (polyBuckets.water.length) {
    waterMat = createWaterMaterial(theme);
    addMergedGround(group, polyBuckets.water, waterMat, 4);
  }
  const hasEnoughOsmGravel = polyBuckets.gravel.length >= 3;
  addMergedGround(group, polyBuckets.gravel, getGravelMat, 5);
  addMergedGround(group, serviceRoadGeos, () => new THREE.MeshStandardMaterial({ map: createRunoffTexture(theme.serviceRoad, 33), bumpMap: asphaltBump, bumpScale: 0.02, roughness: 0.9, metalness: 0.03 }), 6);
  addMergedGround(group, polyBuckets.asphalt_paddock, () => new THREE.MeshStandardMaterial({ map: createPaddockTexture(theme), bumpMap: asphaltBump, bumpScale: 0.018, roughness: 0.88, metalness: 0.04 }), 7);

  if (bldgWallGeos.length) {
    const m = setShadow(new THREE.Mesh(mergeGeos(bldgWallGeos), new THREE.MeshStandardMaterial({
      map: createFacadeTexture(), vertexColors: true, roughness: 0.76, metalness: 0.08,
    })), true, true);
    ctx.markOccluder(m);
    group.add(m);
  }
  if (bldgRoofGeos.length) {
    const m = setShadow(new THREE.Mesh(mergeGeos(bldgRoofGeos), new THREE.MeshStandardMaterial({
      map: createRoofTexture(isMed, isStreet || isCoastal), vertexColors: true, roughness: 0.68, metalness: 0.12,
    })), true, true);
    ctx.markOccluder(m);
    group.add(m);
  }
  if (gsTierGeos.length) {
    const m = setShadow(new THREE.Mesh(mergeGeos(gsTierGeos), makeStdMat(0xffffff, 0.75, 0.1, { vertexColors: true })), true, true);
    ctx.markOccluder(m);
    group.add(m);
  }
  if (gsRoofGeos.length) {
    const m = setShadow(new THREE.Mesh(mergeGeos(gsRoofGeos), new THREE.MeshStandardMaterial({
      map: createGrandstandTexture(), vertexColors: true, roughness: 0.72, metalness: 0.08,
    })), true, true);
    ctx.markOccluder(m);
    group.add(m);
  }
  if (spectatorList.length) {
    const maxSpec = Math.min(2600, spectatorList.length);
    const spGeo = new THREE.CylinderGeometry(Math.max(0.03, 0.38 * scale), Math.max(0.035, 0.45 * scale), Math.max(0.08, 1.15 * scale), 6);
    const spMesh = new THREE.InstancedMesh(spGeo, makeStdMat(0xffffff, 0.8, 0.05), maxSpec);
    const dummy = new THREE.Object3D(), col = new THREE.Color();
    const stride = spectatorList.length / maxSpec;
    for (let k = 0; k < maxSpec; k++) {
      const sp = spectatorList[Math.floor(k * stride)];
      const w = toWorld(sp.wx, sp.wy);
      dummy.position.set(w.x, sp.y, w.z); dummy.scale.setScalar(1); dummy.rotation.set(0, 0, 0); dummy.updateMatrix();
      spMesh.setMatrixAt(k, dummy.matrix);
      col.set(sp.col); spMesh.setColorAt(k, col);
    }
    if (spMesh.instanceColor) spMesh.instanceColor.needsUpdate = true;
    ctx.markOccluder(spMesh);
    group.add(spMesh);
  }

  return { waterMat, osmBarrierGeos, osmBuildingsBox, hasOsmGrandstands, treeList, hasEnoughOsmGravel };
}

function buildRoadSurface(ctx) {
  const { G, T, N, toWorld, scale, group, vTrack, hw, profile, asphaltMap, asphaltBump, whitePaintMat } = ctx;
  const VN = vTrack.N;
  const trackCols = [-1, -0.5, 0, 0.5, 1];
  const nCols = trackCols.length;
  const aPos = new Float32Array(VN * nCols * 3);
  const aUv = new Float32Array(VN * nCols * 2);
  const aCol = new Float32Array(VN * nCols * 3);
  const aIdx = new Uint32Array(VN * (nCols - 1) * 6);
  const leftEdge1 = [], leftEdge2 = [], rightEdge1 = [], rightEdge2 = [];
  const edgeW = Math.max(0.32, G.hw * 0.055);

  for (let i = 0; i < VN; i++) {
    const s = vTrack.s[i];
    const cx = vTrack.cx[i], cy = vTrack.cy[i], nx = vTrack.nx[i], ny = vTrack.ny[i];
    const lineD = vTrack.line[i] || 0;
    const brakeDark = (vTrack.cn[i] || 0) * 0.14;
    for (let c = 0; c < nCols; c++) {
      const dM = trackCols[c] * G.hw;
      const w = toWorld(cx + nx * dM, cy + ny * dM);
      const y = profile.surfaceYAt(s, dM);
      const vi = i * nCols + c;
      aPos[vi * 3] = w.x; aPos[vi * 3 + 1] = y; aPos[vi * 3 + 2] = w.z;
      aUv[vi * 2] = s / 10; aUv[vi * 2 + 1] = (trackCols[c] * 0.5 + 0.5) * (G.hw * 2 / 10);
      const distLine = Math.abs(dM - lineD) / Math.max(1, G.hw);
      const rubber = Math.exp(-(distLine * distLine) * 4.5) * (0.20 + brakeDark);
      const edgeAO = (c === 0 || c === nCols - 1) ? 0.08 : 0;
      const lum = Math.max(0.62, 1.0 - rubber - edgeAO);
      aCol[vi * 3] = lum; aCol[vi * 3 + 1] = lum; aCol[vi * 3 + 2] = lum * 1.02;
    }
    leftEdge1.push(toWorld(cx - nx * G.hw, cy - ny * G.hw));
    leftEdge2.push(toWorld(cx - nx * (G.hw - edgeW), cy - ny * (G.hw - edgeW)));
    rightEdge1.push(toWorld(cx + nx * (G.hw - edgeW), cy + ny * (G.hw - edgeW)));
    rightEdge2.push(toWorld(cx + nx * G.hw, cy + ny * G.hw));

    const j = (i + 1) % VN;
    for (let c = 0; c < nCols - 1; c++) {
      const a = i * nCols + c, b = a + 1, c2 = j * nCols + c, d = c2 + 1;
      const base = (i * (nCols - 1) + c) * 6;
      aIdx[base] = a; aIdx[base + 1] = b; aIdx[base + 2] = c2;
      aIdx[base + 3] = b; aIdx[base + 4] = d; aIdx[base + 5] = c2;
    }
  }
  const asphaltGeo = new THREE.BufferGeometry();
  asphaltGeo.setAttribute('position', new THREE.BufferAttribute(aPos, 3));
  asphaltGeo.setAttribute('uv', new THREE.BufferAttribute(aUv, 2));
  asphaltGeo.setAttribute('color', new THREE.BufferAttribute(aCol, 3));
  asphaltGeo.setIndex(new THREE.BufferAttribute(aIdx, 1));
  asphaltGeo.computeVertexNormals();

  const trackMesh = new THREE.Mesh(asphaltGeo, new THREE.MeshStandardMaterial({
    map: asphaltMap, bumpMap: asphaltBump, bumpScale: 0.035,
    vertexColors: true, roughness: 0.82, metalness: 0.05,
  }));
  trackMesh.receiveShadow = true;
  trackMesh.castShadow = T.id === 'suzuka';
  trackMesh.renderOrder = 10;
  group.add(trackMesh);

  const eLeftGeo = buildFlatRibbonGeo(leftEdge1, leftEdge2, i => profile.surfaceYAt(vTrack.s[i], -G.hw) + 0.0016, i => profile.surfaceYAt(vTrack.s[i], -(G.hw - edgeW)) + 0.0016, true, 4 * scale);
  const eRightGeo = buildFlatRibbonGeo(rightEdge1, rightEdge2, i => profile.surfaceYAt(vTrack.s[i], G.hw - edgeW) + 0.0016, i => profile.surfaceYAt(vTrack.s[i], G.hw) + 0.0016, true, 4 * scale);
  if (eLeftGeo) { const m = new THREE.Mesh(eLeftGeo, whitePaintMat); m.receiveShadow = true; m.renderOrder = 2; group.add(m); }
  if (eRightGeo) { const m = new THREE.Mesh(eRightGeo, whitePaintMat); m.receiveShadow = true; m.renderOrder = 2; group.add(m); }

  // Narrow tarmac verge outside white edge lines so grass does not razor-cut into the track edge
  if (T.type !== 'oval') {
    const vergeGeos = [];
    const vergeW = Math.min(0.85, G.hw * 0.12);
    for (const side of [-1, 1]) {
      let i = 0;
      while (i < VN) {
        if (profile.inPitCorridor(vTrack.s[i], side, 2)) { i++; continue; }
        const lP = [], rP = [], ys = [];
        let j = i;
        while (j < VN && !profile.inPitCorridor(vTrack.s[j], side, 2)) j++;
        for (let k = i; k < j; k++) {
          const pIn = toWorld(vTrack.cx[k] + vTrack.nx[k] * side * G.hw, vTrack.cy[k] + vTrack.ny[k] * side * G.hw);
          const pOut = toWorld(vTrack.cx[k] + vTrack.nx[k] * side * (G.hw + vergeW), vTrack.cy[k] + vTrack.ny[k] * side * (G.hw + vergeW));
          if (side > 0) { lP.push(pIn); rP.push(pOut); } else { lP.push(pOut); rP.push(pIn); }
          ys.push(profile.surfaceYAt(vTrack.s[k], side * G.hw) - 0.003);
        }
        if (lP.length >= 2) {
          const closed = i === 0 && j === VN;
          const vg = buildFlatRibbonGeo(lP, rP, k => ys[k], k => ys[k], closed, 10 * scale);
          if (vg) vergeGeos.push(vg);
        }
        i = j;
      }
    }
    if (vergeGeos.length) {
      const vm = new THREE.Mesh(mergeGeos(vergeGeos), new THREE.MeshStandardMaterial({
        map: asphaltMap, bumpMap: asphaltBump, bumpScale: 0.02,
        color: 0x9aa0a8, roughness: 0.88, metalness: 0.04, depthWrite: false,
      }));
      vm.receiveShadow = true;
      vm.renderOrder = 9;
      group.add(vm);
    }
  }

  if (T.id === 'suzuka' && profile.overIdx >= 0) {
    const bridgePtsL = [], bridgePtsR = [], bridgeY = [];
    const spanSteps = Math.ceil(profile.bridgeHalfSpan * VN);
    const overVi = profile.overIdx * vTrack.sub;
    for (let k = -spanSteps; k <= spanSteps; k++) {
      const idx = ((overVi + k) % VN + VN) % VN;
      const el = profile.elevAt(vTrack.s[idx]);
      if (el <= 0.04) continue;
      bridgePtsL.push(toWorld(vTrack.cx[idx] - vTrack.nx[idx] * (G.hw + 0.6), vTrack.cy[idx] - vTrack.ny[idx] * (G.hw + 0.6)));
      bridgePtsR.push(toWorld(vTrack.cx[idx] + vTrack.nx[idx] * (G.hw + 0.6), vTrack.cy[idx] + vTrack.ny[idx] * (G.hw + 0.6)));
      bridgeY.push(TRACK_Y + el);
    }
    const bridgeWallCol = new THREE.Color(0xcbd5e1);
    const bridgeDeckH = Math.max(0.14, 1.3 * scale), bridgeParapetH = Math.max(0.12, 1.15 * scale);
    const parapetMat = makeStdMat(0xdce2e8, 0.72, 0.08, { vertexColors: true });
    for (const sidePts of [bridgePtsL, bridgePtsR]) {
      const wg = buildWallRibbonGeo(sidePts, k => bridgeY[k] - bridgeDeckH * 0.65, bridgeDeckH * 0.65 + bridgeParapetH, Math.max(0.05, 0.45 * scale), bridgeWallCol, null, 0, false);
      if (wg) group.add(setShadow(new THREE.Mesh(wg, parapetMat)));
    }
    const pierMat = makeStdMat(0x94a3b8, 0.78, 0.08);
    const underCenter = { x: G.cx[profile.underIdx], y: G.cy[profile.underIdx] };
    for (const off of [-Math.round(N * 0.036), Math.round(N * 0.036)]) {
      const idx = ((profile.overIdx + off) % N + N) % N;
      const el = profile.elevAt(idx * G.ds);
      if (el < 0.2 || Math.hypot(G.cx[idx] - underCenter.x, G.cy[idx] - underCenter.y) < G.hw * 1.9) continue;
      for (const sgn of [-0.65, 0.65]) {
        const pp = toWorld(G.cx[idx] + sgn * G.nx[idx] * G.hw, G.cy[idx] + sgn * G.ny[idx] * G.hw);
        const pier = setShadow(new THREE.Mesh(new THREE.BoxGeometry(hw * 0.35, el, hw * 0.35), pierMat));
        pier.position.set(pp.x, el * 0.5, pp.z);
        group.add(pier);
      }
    }
  }
}

function buildPitLane(ctx) {
  const { G, toWorld, scale, group, art, profile, asphaltMap, asphaltBump } = ctx;
  const pitSteps = Math.max(48, Math.ceil((G.pit.exitEndS - G.pit.entryStartS) / 1.5));
  const pitCtr = [], pitY = [];
  for (let k = 0; k <= pitSteps; k++) {
    const sRel = G.pit.entryStartS + (G.pit.exitEndS - G.pit.entryStartS) * (k / pitSteps);
    const pc = pose(G, sRel, pitRoadCenterD(G, sRel));
    pitCtr.push(toWorld(pc.x, pc.y));
    pitY.push(TRACK_Y - 0.005 + profile.elevAt(sRel));
  }
  const pitHalfW = G.pit.halfW * scale;
  const pitGeo = buildMiterRibbonGeo(pitCtr, pitHalfW, k => pitY[k], 10 * scale, false);
  if (pitGeo) {
    const pitMesh = new THREE.Mesh(pitGeo, new THREE.MeshStandardMaterial({
      map: asphaltMap, bumpMap: asphaltBump, bumpScale: 0.025,
      color: 0xe4e8ee, roughness: 0.84, metalness: 0.04,
    }));
    pitMesh.receiveShadow = true;
    pitMesh.renderOrder = 9;
    group.add(pitMesh);
  }
  const pitWallPts = [], pitWallY = [];
  const pwSteps = Math.max(24, Math.ceil((G.pit.limitEndS - G.pit.limitStartS) / 2.5));
  const pitWallD = G.pit.side * (G.hw + (Math.abs(G.pit.laneD) - G.pit.halfW - G.hw) * 0.5);
  for (let k = 0; k <= pwSteps; k++) {
    const sRel = G.pit.limitStartS + (G.pit.limitEndS - G.pit.limitStartS) * (k / pwSteps);
    const q = pose(G, sRel, pitWallD);
    pitWallPts.push(toWorld(q.x, q.y));
    pitWallY.push(TRACK_Y - 0.005 + profile.elevAt(sRel));
  }
  const pitWallGeo = buildWallRibbonGeo(pitWallPts, k => pitWallY[k], Math.max(0.11, 1.05 * scale), Math.max(0.03, 0.3 * scale), new THREE.Color(0xdbe0e8), null, 0, false);
  if (pitWallGeo) group.add(setShadow(new THREE.Mesh(pitWallGeo, makeStdMat(0xffffff, 0.72, 0.1, { vertexColors: true }))));

  // Fast-lane / pit-box divider line (sized in real meters and kept clear of pit boxes)
  const divL = [], divR = [], divY = [];
  const divHalf = Math.max(0.007, 0.085 * scale);
  for (let k = 0; k <= pwSteps; k++) {
    const sRel = G.pit.limitStartS + (G.pit.limitEndS - G.pit.limitStartS) * (k / pwSteps);
    const q = pose(G, sRel, G.pit.laneD);
    const w = toWorld(q.x, q.y);
    const nx = -Math.sin(q.a), nz = Math.cos(q.a);
    divL.push({ x: w.x - nx * divHalf, z: w.z - nz * divHalf });
    divR.push({ x: w.x + nx * divHalf, z: w.z + nz * divHalf });
    divY.push(TRACK_Y - 0.003 + profile.elevAt(sRel));
  }
  const divGeo = buildFlatRibbonGeo(divL, divR, k => divY[k], k => divY[k], false, 4 * scale);
  if (divGeo) {
    const divMesh = new THREE.Mesh(divGeo, new THREE.MeshStandardMaterial({
      color: 0xf4f6f8, roughness: 0.65, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
    }));
    divMesh.renderOrder = 12;
    group.add(divMesh);
  }
  // Pit speed-limit entry (red) and exit (green) transverse bars
  for (const [sLim, colHex] of [[G.pit.limitStartS, 0xd93832], [G.pit.limitEndS, 0x35c27a]]) {
    const ql = pose(G, sLim, G.pit.laneD);
    const wl = toWorld(ql.x, ql.y);
    const barGeo = new THREE.PlaneGeometry(Math.max(0.03, 0.42 * scale), pitHalfW * 1.94);
    barGeo.rotateX(-Math.PI / 2);
    const bar = new THREE.Mesh(barGeo, new THREE.MeshStandardMaterial({
      color: colHex, roughness: 0.62, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
    }));
    bar.position.set(wl.x, TRACK_Y - 0.0025 + profile.elevAt(sLim), wl.z);
    bar.rotation.y = -ql.a;
    bar.renderOrder = 12;
    group.add(bar);
  }

  const boxD = G.pit.boxD ?? G.pit.laneD;
  const boxLen = Math.max(0.18, 5.6 * scale);
  // Keep inner box edge (boxD - 0.32*halfW = laneD + 0.06*halfW) strictly clear of the laneD divider line
  const boxW = Math.max(0.10, G.pit.halfW * 0.64 * scale);
  const stripT = Math.max(0.01, 0.15 * scale);

  const padGeo = new THREE.PlaneGeometry(boxLen, boxW);
  padGeo.rotateX(-Math.PI / 2);
  padGeo.translate(0, 0.0015, 0);

  const accentParts = [];
  const frontBarGeo = new THREE.PlaneGeometry(Math.max(0.025, 0.28 * scale), boxW * 0.96);
  frontBarGeo.rotateX(-Math.PI / 2);
  frontBarGeo.translate(boxLen * 0.45, 0.0022, 0);
  accentParts.push(frontBarGeo);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const cLong = new THREE.PlaneGeometry(boxLen * 0.22, stripT);
      cLong.rotateX(-Math.PI / 2);
      cLong.translate(sx * (boxLen * 0.5 - boxLen * 0.11), 0.0022, sz * (boxW * 0.5 - stripT * 0.5));
      accentParts.push(cLong);
      const cLat = new THREE.PlaneGeometry(stripT, boxW * 0.28);
      cLat.rotateX(-Math.PI / 2);
      cLat.translate(sx * (boxLen * 0.5 - stripT * 0.5), 0.0022, sz * (boxW * 0.5 - boxW * 0.14));
      accentParts.push(cLat);
    }
  }
  const accentGeo = mergeGeos(accentParts);

  const crewH = Math.max(0.16, 1.75 * scale);
  const legGeo = new THREE.CylinderGeometry(crewH * 0.08, crewH * 0.09, crewH * 0.42, 6);
  legGeo.translate(0, crewH * 0.21, 0);
  const torsoGeo = new THREE.CylinderGeometry(crewH * 0.14, crewH * 0.11, crewH * 0.36, 7);
  torsoGeo.translate(0, crewH * 0.59, 0);
  const helmetGeo = new THREE.SphereGeometry(crewH * 0.125, 8, 6);
  helmetGeo.translate(0, crewH * 0.87, 0);
  const visorGeo = new THREE.BoxGeometry(crewH * 0.14, crewH * 0.06, crewH * 0.06);
  visorGeo.translate(0, crewH * 0.87, -G.pit.side * crewH * 0.10);
  const crewLegMat = makeStdMat(0x1e242c, 0.82, 0.05);
  const crewVisorMat = makeStdMat(0x10141a, 0.2, 0.4);

  const standH = Math.max(0.18, 1.85 * scale);
  const armLen = Math.max(0.14, G.pit.halfW * 0.28 * scale);
  const poleR = Math.max(0.01, 0.04 * scale);
  const discR = Math.max(0.045, 0.34 * scale);
  const discT = Math.max(0.015, 0.07 * scale);
  const standGeo = new THREE.CylinderGeometry(poleR, poleR * 1.3, standH, 6);
  standGeo.translate(0, standH * 0.5, 0);
  const armGeo = new THREE.CylinderGeometry(poleR * 0.85, poleR * 0.85, armLen, 6);
  armGeo.translate(0, armLen * 0.5, 0);
  const discGeo = new THREE.CylinderGeometry(discR, discR, discT * 1.15, 14);
  discGeo.rotateZ(Math.PI / 2);
  discGeo.translate(0, armLen, 0);
  const trimGeo = new THREE.CylinderGeometry(discR * 1.24, discR * 1.24, discT * 0.72, 14);
  trimGeo.rotateZ(Math.PI / 2);
  trimGeo.translate(0, armLen, 0);
  const standMat = makeStdMat(0x2d343f, 0.55, 0.45);

  const crewD = boxD + G.pit.side * (G.pit.halfW * 0.44);
  const lolliD = boxD + G.pit.side * (G.pit.halfW * 0.28);
  const lolliDownAngle = -G.pit.side * (Math.PI * 0.52);
  const crewBobAmp = Math.max(0.015, 0.08 * scale);
  const pitStalls = [];

  for (let slot = 0; slot < 10; slot++) {
    const sStall = G.pit.stalls[slot] ?? art.pitStalls?.[slot] ?? 0;
    const defTeam = LIV.open[slot % LIV.open.length];
    const c1 = defTeam[0], c2 = defTeam[1];

    const padMat = new THREE.MeshStandardMaterial({
      color: c1, transparent: true, opacity: 0.38, roughness: 0.78, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: c2, roughness: 0.55, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
    });
    const suitMat = makeStdMat(c1, 0.7, 0.08);
    const helmetMat = makeStdMat(c2, 0.32, 0.2);
    const lollipopDiscMat = new THREE.MeshStandardMaterial({
      color: c2, emissive: c2, emissiveIntensity: 0.28, roughness: 0.35, metalness: 0.08,
    });
    const lollipopTrimMat = makeStdMat(c1, 0.4, 0.15);

    const q = pose(G, sStall, boxD);
    const w = toWorld(q.x, q.y);
    const stallGroup = new THREE.Group();
    const padMesh = new THREE.Mesh(padGeo, padMat);
    padMesh.receiveShadow = true;
    padMesh.renderOrder = 11;
    stallGroup.add(padMesh);
    if (accentGeo) {
      const accentMesh = new THREE.Mesh(accentGeo, accentMat);
      accentMesh.receiveShadow = true;
      accentMesh.renderOrder = 12;
      stallGroup.add(accentMesh);
    }
    stallGroup.position.set(w.x, TRACK_Y - 0.005 + profile.elevAt(sStall), w.z);
    stallGroup.rotation.y = -q.a;
    group.add(stallGroup);

    const crew = [];
    for (const sOff of [-1.5, 0, 1.5]) {
      const qc = pose(G, sStall + sOff, crewD);
      const wc = toWorld(qc.x, qc.y);
      const baseY = TRACK_Y - 0.005 + profile.elevAt(sStall + sOff);
      const fig = new THREE.Group();
      fig.add(setShadow(new THREE.Mesh(legGeo, crewLegMat)));
      fig.add(setShadow(new THREE.Mesh(torsoGeo, suitMat)));
      fig.add(setShadow(new THREE.Mesh(helmetGeo, helmetMat)));
      fig.add(new THREE.Mesh(visorGeo, crewVisorMat));
      fig.position.set(wc.x, baseY, wc.z);
      fig.rotation.y = -qc.a;
      group.add(fig);
      crew.push({ group: fig, baseY });
    }

    const lolliS = sStall + 2.9;
    const ql = pose(G, lolliS, lolliD);
    const wl = toWorld(ql.x, ql.y);
    const lolliGroup = new THREE.Group();
    lolliGroup.add(setShadow(new THREE.Mesh(standGeo, standMat)));
    const lollipopPivot = new THREE.Group();
    lollipopPivot.position.set(0, standH * 0.92, 0);
    lollipopPivot.add(setShadow(new THREE.Mesh(armGeo, standMat)));
    lollipopPivot.add(new THREE.Mesh(trimGeo, lollipopTrimMat));
    lollipopPivot.add(new THREE.Mesh(discGeo, lollipopDiscMat));
    lolliGroup.add(lollipopPivot);
    lolliGroup.position.set(wl.x, TRACK_Y + profile.elevAt(lolliS), wl.z);
    lolliGroup.rotation.y = -ql.a;
    group.add(lolliGroup);

    pitStalls.push({
      slot,
      sStall,
      padMat,
      accentMat,
      suitMat,
      helmetMat,
      lollipopPivot,
      lollipopDiscMat,
      lollipopTrimMat,
      lolliDownAngle,
      crew,
      crewBobAmp,
    });
  }

  return pitStalls;
}

function buildKerbsAndRunoff(ctx, hasEnoughOsmGravel) {
  const { G, toWorld, scale, group, theme, art, N, vTrack, isOval, isStreet, profile, clearance, getGravelMat } = ctx;
  const VN = vTrack.N, sub = vTrack.sub;
  const kerbGeos = [];
  const kerbColA = new THREE.Color(theme.kerbA), kerbColB = new THREE.Color(theme.kerbB);
  const kerbH = Math.max(0.004, (G.type === 'kart' || G.type === 'oval' ? 0.024 : 0.055) * scale);
  const kerbWIn = 0.75 * scale, kerbWOut = 0.75 * scale;
  const kerbCenterOffset = G.hw + 0.60;

  for (const side of [-1, 1]) {
    const active = new Uint8Array(N);
    const gKerb = side < 0 ? G.kerbL : G.kerbR;
    if (gKerb) {
      for (let i = 0; i < N; i++) {
        if (gKerb[i] && !profile.inPitCorridor(i * G.ds, side, 4)) active[i] = gKerb[i];
      }
    } else {
      for (const kb of art.kerbs) {
        if (kb.side === side && !profile.inPitCorridor(kb.i * G.ds, side, 4)) active[kb.i] = 1;
      }
    }
    let i = 0;
    while (i < N) {
      if (!active[i]) { i++; continue; }
      const runPts = [], runY = [];
      let j = i;
      while (j < N && active[j]) j++;
      const endK = j * sub;
      for (let k = i * sub; k <= endK; k++) {
        const vi = k % VN;
        const dM = side * kerbCenterOffset;
        runPts.push(toWorld(vTrack.cx[vi] + vTrack.nx[vi] * dM, vTrack.cy[vi] + vTrack.ny[vi] * dM));
        runY.push(profile.surfaceYAt(vTrack.s[vi], side * G.hw));
      }
      if (runPts.length >= 2) {
        const kg = buildKerbRibbonGeo(runPts, k => runY[k], side, kerbH, kerbWIn, kerbWOut, kerbColA, kerbColB, Math.max(0.16, 1.8 * scale));
        if (kg) kerbGeos.push(kg);
      }
      i = j;
    }
  }
  if (kerbGeos.length) group.add(setShadow(new THREE.Mesh(mergeGeos(kerbGeos), makeStdMat(0xffffff, 0.62, 0.06, { vertexColors: true })), true, true));

  const runoffGeos = [];
  for (const side of [-1, 1]) {
    const active = new Uint8Array(N);
    for (const rf of art.runoffs) {
      if (rf.side !== side || profile.inPitCorridor(rf.i * G.ds, side, 8)) continue;
      const mx1 = G.cx[rf.i] + G.nx[rf.i] * side * (G.hw * 1.55), my1 = G.cy[rf.i] + G.ny[rf.i] * side * (G.hw * 1.55);
      const mx2 = G.cx[rf.i] + G.nx[rf.i] * side * (G.hw * 2.15), my2 = G.cy[rf.i] + G.ny[rf.i] * side * (G.hw * 2.15);
      if (clearance.pitClearance(mx1, my1) < 1.6 || clearance.pitClearance(mx2, my2) < 1.6) continue;
      if (clearance.otherTrackClearance(mx1, my1, rf.i) < 1.4 || clearance.otherTrackClearance(mx2, my2, rf.i) < 1.4) continue;
      active[rf.i] = 1;
    }
    let i = 0;
    while (i < N) {
      if (!active[i]) { i++; continue; }
      const lP = [], rP = [], ys = [];
      let j = i;
      while (j < N && active[j]) j++;
      const endK = Math.min(VN - 1, j * sub - 1);
      for (let k = i * sub; k <= endK; k++) {
        const vi = k % VN;
        const pIn = toWorld(vTrack.cx[vi] + vTrack.nx[vi] * side * (G.hw + 0.8), vTrack.cy[vi] + vTrack.ny[vi] * side * (G.hw + 0.8));
        const pOut = toWorld(vTrack.cx[vi] + vTrack.nx[vi] * side * (G.hw * 2.15), vTrack.cy[vi] + vTrack.ny[vi] * side * (G.hw * 2.15));
        if (side > 0) { lP.push(pIn); rP.push(pOut); } else { lP.push(pOut); rP.push(pIn); }
        ys.push(0.046 + profile.elevAt(vTrack.s[vi]));
      }
      if (lP.length >= 2) {
        const rg = buildFlatRibbonGeo(lP, rP, k => ys[k], k => ys[k], false, 12 * scale);
        if (rg) runoffGeos.push(rg);
      }
      i = j;
    }
  }
  if (runoffGeos.length) {
    const rm = new THREE.Mesh(mergeGeos(runoffGeos), new THREE.MeshStandardMaterial({
      map: createRunoffTexture(theme.runoff, 47), bumpMap: ctx.asphaltBump, bumpScale: 0.02,
      roughness: 0.9, metalness: 0.03, depthWrite: false,
    }));
    rm.receiveShadow = true;
    rm.renderOrder = 8;
    group.add(rm);
  }

  if (!isOval && !isStreet && !hasEnoughOsmGravel && G.gravelSide) {
    const procGravel = [];
    for (const side of [-1, 1]) {
      const ok = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        if (G.gravelSide[i] !== side || profile.inPitCorridor(i * G.ds, side, 10)) continue;
        let clear = true;
        for (const dm of [side * G.hw * 1.45, side * G.hw * 2.2, side * G.hw * 3.0]) {
          const mx = G.cx[i] + G.nx[i] * dm, my = G.cy[i] + G.ny[i] * dm;
          if (clearance.pitClearance(mx, my) < 2.0 || clearance.otherTrackClearance(mx, my, i) < 1.8) { clear = false; break; }
        }
        if (clear) ok[i] = 1;
      }
      let i = 0;
      while (i < N) {
        if (!ok[i]) { i++; continue; }
        const lP = [], rP = [], ys = [];
        let j = i;
        while (j < N && ok[j]) j++;
        const endK = Math.min(VN - 1, j * sub - 1);
        for (let k = i * sub; k <= endK; k++) {
          const vi = k % VN;
          const pIn = toWorld(vTrack.cx[vi] + vTrack.nx[vi] * side * (G.hw * 1.45), vTrack.cy[vi] + vTrack.ny[vi] * side * (G.hw * 1.45));
          const pOut = toWorld(vTrack.cx[vi] + vTrack.nx[vi] * side * (G.hw * 3.0), vTrack.cy[vi] + vTrack.ny[vi] * side * (G.hw * 3.0));
          if (side > 0) { lP.push(pIn); rP.push(pOut); } else { lP.push(pOut); rP.push(pIn); }
          ys.push(0.030 + profile.elevAt(vTrack.s[vi]));
        }
        if (lP.length >= 2) {
          const gg = buildFlatRibbonGeo(lP, rP, k => ys[k], k => ys[k], false, 14 * scale);
          if (gg) procGravel.push(gg);
        }
        i = j;
      }
    }
    if (procGravel.length) addMergedGround(group, procGravel, getGravelMat, 5);
  }
}

function buildSafetyBarriers(ctx, osmBarrierGeos) {
  const { G, toWorld, scale, group, theme, N, vTrack, isOval, isStreet, profile, clearance } = ctx;
  const VN = vTrack.N, sub = vTrack.sub;
  const trackWallGeos = [];
  const wallH = Math.max(0.12, (isOval ? 1.45 : 1.15) * scale), wallThick = Math.max(0.035, 0.36 * scale);
  const wallHalfThickM = 0.5 * wallThick / scale;
  const barrierColW = new THREE.Color(theme.barrier || '#edf0f4'), barrierColR = new THREE.Color(theme.kerbA || '#d93832');

  const addTrackSideWalls = (side, condFn, closedLoop = false) => {
    if (closedLoop) {
      const pts = [], ys = [];
      for (let vi = 0; vi < VN; vi++) {
        const dM = side * ((side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi]) + wallHalfThickM);
        const wx = vTrack.cx[vi] + vTrack.nx[vi] * dM;
        const wy = vTrack.cy[vi] + vTrack.ny[vi] * dM;
        if (clearance.asphaltClearance(wx, wy) <= 0.25) continue;
        pts.push(toWorld(wx, wy));
        ys.push(profile.surfaceYAt(vTrack.s[vi], side * G.hw));
      }
      const g = buildWallRibbonGeo(pts, k => ys[k], wallH, wallThick, barrierColW, null, 0, true);
      if (g) trackWallGeos.push(g);
      return;
    }
    let i = 0;
    while (i < N) {
      if (!condFn(i)) { i++; continue; }
      let pts = [], ys = [];
      let j = i;
      while (j < N && condFn(j)) j++;
      const endK = Math.min(VN - 1, j * sub - 1);
      const flush = () => {
        if (pts.length >= 2) {
          const g = buildWallRibbonGeo(pts, k => ys[k], wallH, wallThick, barrierColW, isStreet ? barrierColR : null, isStreet ? Math.max(0.5, 8 * scale) : 0, false);
          if (g) trackWallGeos.push(g);
        }
        pts = []; ys = [];
      };
      for (let k = i * sub; k <= endK; k++) {
        const vi = k % VN;
        const dM = side * ((side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi]) + wallHalfThickM);
        const wx = vTrack.cx[vi] + vTrack.nx[vi] * dM;
        const wy = vTrack.cy[vi] + vTrack.ny[vi] * dM;
        if (clearance.pitClearance(wx, wy) <= 1.4 || clearance.asphaltClearance(wx, wy) <= 0.25) {
          flush();
          continue;
        }
        pts.push(toWorld(wx, wy));
        ys.push(profile.surfaceYAt(vTrack.s[vi], side * G.hw));
      }
      flush();
      i = j;
    }
  };

  if (isOval) {
    addTrackSideWalls(-G.pitSide, () => true, true);
  } else if (isStreet) {
    addTrackSideWalls(-G.pitSide, () => true, true);
    addTrackSideWalls(G.pitSide, i => !profile.inPitCorridor(i * G.ds, G.pitSide, 6), false);
  } else {
    for (const side of [-1, 1]) {
      addTrackSideWalls(side, i => {
        if (G.wallFromOsm && (G.wallFromOsm[i] & (side > 0 ? 1 : 2))) return false;
        return !profile.inPitCorridor(i * G.ds, side, 10);
      }, false);
    }
  }

  const allWallGeos = [...osmBarrierGeos, ...trackWallGeos];
  if (allWallGeos.length) group.add(setShadow(new THREE.Mesh(mergeGeos(allWallGeos), makeStdMat(0xffffff, 0.65, 0.14, { vertexColors: true })), true, true));
}

function buildTrackFurniture(ctx, osmBuildingsBox, hasOsmGrandstands) {
  const { G, T, toWorld, scale, group, theme, art, hw, isStreet, profile, clearance, isCamForeground, whitePaintMat } = ctx;
  const sfPose = pose(G, 0, 0), sfWorld = toWorld(sfPose.x, sfPose.y), sfY = profile.surfaceYAt(0, 0);
  const sfGeo = new THREE.PlaneGeometry(Math.max(0.28, 2.2 * scale), hw * 1.96);
  sfGeo.rotateX(-Math.PI / 2);
  const sfStrip = new THREE.Mesh(sfGeo, new THREE.MeshStandardMaterial({
    map: createCheckerTexture(), roughness: 0.72, metalness: 0.04, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
  }));
  sfStrip.rotation.y = -sfPose.a;
  sfStrip.position.set(sfWorld.x, sfY + 0.0025, sfWorld.z);
  sfStrip.receiveShadow = true;
  sfStrip.renderOrder = 13;
  group.add(sfStrip);

  const gridGeos = [];
  const lineT = Math.max(0.025, 0.22 * scale), boxW = Math.max(0.16, 2.1 * scale), boxL = Math.max(0.22, 2.6 * scale);
  for (const gb of art.gridBoxes || []) {
    const q = pose(G, gb.s, gb.d), w = toWorld(q.x, q.y), gy = profile.surfaceYAt(gb.s, gb.d) + 0.002;
    const fb = new THREE.PlaneGeometry(lineT, boxW);
    fb.rotateX(-Math.PI / 2); fb.translate(boxL * 0.4, 0, 0); fb.rotateY(-q.a); fb.translate(w.x, gy, w.z);
    gridGeos.push(fb);
    for (const sgn of [-1, 1]) {
      const sb = new THREE.PlaneGeometry(boxL * 0.45, lineT);
      sb.rotateX(-Math.PI / 2); sb.translate(boxL * 0.18, 0, sgn * boxW * 0.5); sb.rotateY(-q.a); sb.translate(w.x, gy, w.z);
      gridGeos.push(sb);
    }
  }
  if (gridGeos.length) { const gm = new THREE.Mesh(mergeGeos(gridGeos), whitePaintMat); gm.receiveShadow = true; gm.renderOrder = 12; group.add(gm); }

  const secGeos = [];
  for (const secS of art.sectors || []) {
    const q = pose(G, secS, 0), w = toWorld(q.x, q.y);
    const sg = new THREE.PlaneGeometry(Math.max(0.05, 0.45 * scale), hw * 1.92);
    sg.rotateX(-Math.PI / 2); sg.rotateY(-q.a); sg.translate(w.x, profile.surfaceYAt(secS, 0) + 0.0025, w.z);
    secGeos.push(sg);
  }
  if (secGeos.length) {
    const sm = new THREE.Mesh(mergeGeos(secGeos), new THREE.MeshStandardMaterial({
      color: 0xf5c518, transparent: true, opacity: 0.65, roughness: 0.7, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
    }));
    sm.receiveShadow = true; sm.renderOrder = 13; group.add(sm);
  }

  if (T.drsZones && T.drsZones.length) {
    const drsGeos = [];
    for (const z of T.drsZones) {
      const q = pose(G, z.start * G.L, 0), w = toWorld(q.x, q.y);
      const dg = new THREE.PlaneGeometry(Math.max(0.08, 0.7 * scale), hw * 1.92);
      dg.rotateX(-Math.PI / 2); dg.rotateY(-q.a); dg.translate(w.x, profile.surfaceYAt(z.start * G.L, 0) + 0.0025, w.z);
      drsGeos.push(dg);
    }
    if (drsGeos.length) {
      const dm = new THREE.Mesh(mergeGeos(drsGeos), new THREE.MeshStandardMaterial({
        color: 0x35c27a, emissive: 0x1a6b42, emissiveIntensity: 0.35, roughness: 0.6, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -1,
      }));
      dm.receiveShadow = true; dm.renderOrder = 14; group.add(dm);
    }
  }

  const boardTexCache = new Map(), postMat = makeStdMat(0x2d333d, 0.6, 0.4);
  const bw = Math.max(0.18, 1.8 * scale), bh = Math.max(0.14, 1.35 * scale), postH = bh * 0.7;
  for (const bz of art.brakeZones || []) {
    for (const b of bz.boards || []) {
      const q = pose(G, b.s, b.side * (G.hw + 2.4)), w = toWorld(q.x, q.y), by = profile.surfaceYAt(b.s, b.side * G.hw);
      let tex = boardTexCache.get(b.dist);
      if (!tex) { tex = createBrakeBoardTexture(b.dist); boardTexCache.set(b.dist, tex); }
      const bg = new THREE.Group();
      const panel = setShadow(new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.02, 0.14 * scale), bh, bw), makeStdMat(0xffffff, 0.55, 0.05, { map: tex })));
      panel.position.y = postH + bh * 0.5;
      bg.add(panel);
      for (const sgn of [-0.34, 0.34]) {
        const post = setShadow(new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.018, 0.12 * scale), postH, Math.max(0.018, 0.12 * scale)), postMat));
        post.position.set(0, postH * 0.5, sgn * bw);
        bg.add(post);
      }
      bg.position.set(w.x, by, w.z); bg.rotation.y = -q.a; group.add(bg);
    }
  }

  const gantryGroup = new THREE.Group();
  const gHeight = Math.max(0.85, 6.2 * scale), gSpan = hw * 2.45;
  const gBar = setShadow(new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.14, 1.2 * scale), Math.max(0.16, 1.15 * scale), gSpan), makeStdMat(0x181c24, 0.45, 0.3)));
  gBar.position.set(0, gHeight, 0); gantryGroup.add(gBar);
  const gTrim = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.16, 1.3 * scale), Math.max(0.04, 0.25 * scale), gSpan * 1.01), makeStdMat(0xe3261b, 0.42, 0.18));
  gTrim.position.set(0, gHeight + Math.max(0.09, 0.62 * scale), 0); gantryGroup.add(gTrim);
  const postW = Math.max(0.08, 0.65 * scale), gSteelMat = makeStdMat(0x28313e, 0.38, 0.62);
  for (const sgn of [-1, 1]) {
    const post = setShadow(new THREE.Mesh(new THREE.BoxGeometry(postW, gHeight, postW), gSteelMat));
    post.position.set(0, gHeight * 0.5, sgn * gSpan * 0.49);
    gantryGroup.add(post);
  }
  const startLightMats = [], podGeo = new THREE.CylinderGeometry(Math.max(0.04, 0.32 * scale), Math.max(0.04, 0.32 * scale), Math.max(0.06, 0.4 * scale), 10);
  podGeo.rotateZ(Math.PI / 2);
  for (let i = 0; i < 5; i++) {
    const lMat = new THREE.MeshStandardMaterial({ color: 0x3b0d0d, emissive: 0xff2211, emissiveIntensity: 0.15, roughness: 0.25 });
    startLightMats.push(lMat);
    const pod = new THREE.Mesh(podGeo, lMat);
    pod.position.set(-Math.max(0.09, 0.68 * scale), gHeight - Math.max(0.04, 0.2 * scale), (i - 2) * (gSpan * 0.13));
    gantryGroup.add(pod);
  }
  gantryGroup.position.set(sfWorld.x, sfY, sfWorld.z); gantryGroup.rotation.y = -sfPose.a;
  ctx.markOccluder(gantryGroup);
  group.add(gantryGroup);

  const overlapsBuilding = (mx, my, padM) => {
    for (const b of osmBuildingsBox) if (mx >= b.minX - padM && mx <= b.maxX + padM && my >= b.minY - padM && my <= b.maxY + padM) return true;
    return false;
  };
  const bayTrimMats = [];
  const gar = findFallbackGarage(G, clearance, overlapsBuilding);
  if (gar) {
    const gw = toWorld(gar.pose.x, gar.pose.y);
    const gLen = gar.lenM * scale, gDep = Math.max(0.6, gar.depM * scale), gH = Math.max(0.55, 5.0 * scale);
    const garGroup = new THREE.Group();
    addBox(garGroup, gLen, gH, gDep, makeStdMat(0x3a4350, 0.65, 0.18), 0, gH * 0.5, 0);
    addBox(garGroup, gLen * 1.03, gH * 0.14, gDep * 1.15, makeStdMat(0xe8ecf0, 0.52, 0.12), 0, gH * 1.02, -G.pit.side * gDep * 0.08);
    const bayMat = new THREE.MeshStandardMaterial({ color: 0xffe4a8, emissive: 0xffc864, emissiveIntensity: 1.65, roughness: 0.35 });
    const bayFaceZ = -G.pit.side * (gDep * 0.5 + 0.015);
    const baySlotW = gar.aligned
      ? Math.min(gLen / 10, Math.abs(((G.pit.stalls[1] ?? 0) - (G.pit.stalls[0] ?? 0)) * scale) || gLen / 10)
      : gLen / 10;
    const bayGeo = new THREE.BoxGeometry(baySlotW * 0.68, gH * 0.50, 0.04);
    const fasciaGeo = new THREE.BoxGeometry(baySlotW * 0.82, gH * 0.16, 0.06);
    for (let b = 0; b < 10; b++) {
      const bayX = gar.aligned
        ? Math.max(-gLen * 0.46, Math.min(gLen * 0.46, (G.pit.stalls[b] ?? 0) * scale))
        : ((b + 0.5) / 10 - 0.5) * gLen * 0.90;
      const bay = new THREE.Mesh(bayGeo, bayMat);
      bay.position.set(bayX, gH * 0.27, bayFaceZ);
      garGroup.add(bay);
      const trimMat = makeStdMat(LIV.open[b % LIV.open.length][0], 0.45, 0.15);
      bayTrimMats.push(trimMat);
      const fascia = new THREE.Mesh(fasciaGeo, trimMat);
      fascia.position.set(bayX, gH * 0.66, bayFaceZ);
      garGroup.add(fascia);
    }
    garGroup.position.set(gw.x, 0.02, gw.z); garGroup.rotation.y = -gar.pose.a; ctx.markOccluder(garGroup); group.add(garGroup);
  }

  if (!hasOsmGrandstands && !isStreet) {
    const gs = findFallbackGrandstand(G, clearance, overlapsBuilding);
    if (gs) {
      const gw = toWorld(gs.pose.x, gs.pose.y);
      const len = gs.lenM * scale, dep = Math.max(0.65, gs.depM * scale);
      const inFront = isCamForeground(gs.pose.x, gs.pose.y);
      const maxH = Math.max(0.45, Math.min(inFront ? 0.9 : 1.5, (inFront ? 4.4 : 6.0) * scale));
      const gsGroup = new THREE.Group(), gsBaseCol = new THREE.Color(theme.grandstand), backDir = -G.pit.side;
      for (let t = 0; t < 5; t++) {
        const f1 = (t + 1) / 5, th = maxH * (0.2 + 0.8 * f1), tz = backDir * (-0.5 + (t + 0.5) / 5) * dep;
        addBox(gsGroup, len, th, (dep / 5) * 1.02, makeStdMat(gsBaseCol.clone().multiplyScalar(0.84 + 0.16 * f1), 0.72, 0.1), 0, th * 0.5, tz);
      }
      addBox(gsGroup, len * 1.04, maxH * 0.09, dep * 0.75, makeStdMat(theme.grandstandRim, 0.55, 0.12), 0, maxH * 1.2, backDir * dep * 0.15);
      for (let p = 0; p < 5; p++) addBox(gsGroup, Math.max(0.06, 0.45 * scale), maxH * 1.2, Math.max(0.06, 0.45 * scale), makeStdMat(0x525d6d, 0.6, 0.35), ((p / 4) - 0.5) * len * 0.92, maxH * 0.6, backDir * dep * 0.46);
      gsGroup.position.set(gw.x, 0.02, gw.z); gsGroup.rotation.y = -gs.pose.a; ctx.markOccluder(gsGroup); group.add(gsGroup);
    }
  }

  return {
    setStartLights(count) {
      for (let i = 0; i < startLightMats.length; i++) {
        const on = i < count;
        startLightMats[i].color.setHex(on ? 0xff3b28 : 0x3b0d0d);
        startLightMats[i].emissiveIntensity = on ? 3.5 : 0.1;
      }
    },
    bayTrimMats,
  };
}

function buildTrees(ctx, treeList, osmBuildingsBox) {
  const { G, T, toWorld, scale, group, theme, isStreet, isMed, clearance } = ctx;
  const overlapsBuilding = (mx, my, padM) => {
    for (const b of osmBuildingsBox) if (mx >= b.minX - padM && mx <= b.maxX + padM && my >= b.minY - padM && my <= b.maxY + padM) return true;
    return false;
  };
  if (!isStreet && treeList.length < 140) {
    const rng = mulberry32(hashStr(T.id || 'trees'));
    const [bx0, by0, bx1, by1] = G.bounds, pad = Math.max(80, (bx1 - bx0) * 0.35), groveCenters = [];
    for (let g = 0; g < 36 && groveCenters.length < 22; g++) {
      const gx = bx0 - pad + rng() * (bx1 - bx0 + pad * 2), gy = by0 - pad + rng() * (by1 - by0 + pad * 2);
      if (clearance.asphaltClearance(gx, gy) > G.hw * 2.2 && clearance.pitClearance(gx, gy) > 4.0 && !overlapsBuilding(gx, gy, 10) && !ctx.isCamForeground(gx, gy)) groveCenters.push([gx, gy]);
    }
    for (const [gx, gy] of groveCenters) {
      const count = 5 + Math.floor(rng() * 7);
      for (let t = 0; t < count; t++) {
        const a = rng() * Math.PI * 2, rad = 3.5 + rng() * 20, tx = gx + Math.cos(a) * rad, ty = gy + Math.sin(a) * rad;
        if (clearance.asphaltClearance(tx, ty) > G.hw * 1.4 && clearance.pitClearance(tx, ty) > 3.0 && !overlapsBuilding(tx, ty, 5) && !ctx.isCamForeground(tx, ty)) {
          treeList.push({ wx: tx, wy: ty, r: 2.4 + rng() * 3.2, ci: Math.floor(rng() * 3) });
        }
      }
    }
  }
  if (!treeList.length) return;

  let chosen = treeList;
  const MAX_TREES = 2200;
  if (treeList.length > MAX_TREES) {
    chosen = [...treeList]
      .map(t => ({ t, d: clearance.approxTrackDist2(t.wx, t.wy) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, MAX_TREES)
      .map(x => x.t);
  }
  const coniferShare = isMed ? 0.30 : 0.18;
  const decTrees = [], conTrees = [];
  for (let i = 0; i < chosen.length; i++) {
    const tr = chosen[i];
    if (hash2(Math.round(tr.wx) + 3, Math.round(tr.wy) + 11) < coniferShare) conTrees.push(tr);
    else decTrees.push(tr);
  }
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.26, 1.0, 6);
  trunkGeo.translate(0, 0.5, 0);
  const trunkInst = setShadow(new THREE.InstancedMesh(trunkGeo, makeStdMat(0x5c4330, 0.92, 0.02), chosen.length), true, true);
  const dummy = new THREE.Object3D(), palette = theme.canopy.map(c => new THREE.Color(c)), hiPal = theme.canopyHi.map(c => new THREE.Color(c));
  const crownMat = makeStdMat(0xffffff, 0.84, 0.04, { vertexColors: true });
  let trunkIdx = 0;

  const addTreeBatch = (list, crownGeo, isConifer) => {
    if (!list.length) return;
    const crownInst = setShadow(new THREE.InstancedMesh(crownGeo, crownMat, list.length), true, true);
    for (let i = 0; i < list.length; i++) {
      const tr = list[i], w = toWorld(tr.wx, tr.wy);
      const rWorld = Math.max(0.24, Math.min(2.6, tr.r * scale * (isConifer ? 0.76 : 0.88)));
      const hScale = 0.82 + hash2(Math.round(tr.wx), Math.round(tr.wy)) * 0.46;
      const trunkH = rWorld * (isConifer ? 0.52 : 0.72) * hScale;
      const rotY = hash2(trunkIdx, 19) * Math.PI * 2;
      dummy.position.set(w.x, 0.01, w.z); dummy.rotation.set(0, rotY, 0); dummy.scale.set(rWorld * 0.82, trunkH, rWorld * 0.82); dummy.updateMatrix();
      trunkInst.setMatrixAt(trunkIdx++, dummy.matrix);
      dummy.position.set(w.x, 0.01 + trunkH * 0.80, w.z); dummy.scale.set(rWorld, rWorld * hScale, rWorld); dummy.updateMatrix();
      crownInst.setMatrixAt(i, dummy.matrix);
      const ci = tr.ci % palette.length;
      crownInst.setColorAt(i, palette[ci].clone().lerp(hiPal[ci], 0.28 + hash2(i, 7) * 0.44));
    }
    if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
    ctx.markOccluder(crownInst);
    group.add(crownInst);
  };
  addTreeBatch(decTrees, buildDeciduousCrownGeo(), false);
  addTreeBatch(conTrees, buildCypressCrownGeo(), true);
  ctx.markOccluder(trunkInst);
  group.add(trunkInst);
}

/* ---------- Monaco Port Hercule Quays, Pontoons & Luxury Superyachts ---------- */
function buildChaseScenery(ctx, osmBuildingsBox) {
  const { G, T, toWorld, scale, group, theme, N, vTrack, isOval, isStreet, profile, clearance, isCamForeground } = ctx;
  const overlapsBuilding = (mx, my, padM) => {
    for (const b of osmBuildingsBox) if (mx >= b.minX - padM && mx <= b.maxX + padM && my >= b.minY - padM && my <= b.maxY + padM) return true;
    return false;
  };

  // 1. Distant rolling horizon hills / terrain silhouette ring outside circuit bounds
  const [bx0, by0, bx1, by1] = G.bounds;
  const cxM = (bx0 + bx1) * 0.5, cyM = (by0 + by1) * 0.5;
  const spanM = Math.max(220, bx1 - bx0, by1 - by0);
  const centerW = toWorld(cxM, cyM);
  const hillBaseCol = new THREE.Color(theme.grass || '#3a5a32').lerp(new THREE.Color(theme.canopy?.[0] || '#2b4726'), 0.45);
  const hillPeakCol = new THREE.Color(theme.canopy?.[1] || '#385730').lerp(new THREE.Color(theme.bg || '#7e9bb0'), 0.35);
  const hillGeos = [];
  const hillSegs = 72;
  const ringConfigs = [
    { rIn: spanM * 0.85 * scale, rOut: spanM * 1.45 * scale, hBase: 8 * scale, hAmp: 14 * scale, phase: 0.4 },
    { rIn: spanM * 1.38 * scale, rOut: spanM * 2.25 * scale, hBase: 18 * scale, hAmp: 24 * scale, phase: 1.9 },
  ];
  for (const rc of ringConfigs) {
    const pos = [], col = [], idx = [];
    for (let i = 0; i <= hillSegs; i++) {
      const a = (i / hillSegs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const wave = 0.5 + 0.3 * Math.sin(a * 5 + rc.phase) + 0.2 * Math.cos(a * 9 - rc.phase * 1.3);
      const hPeak = Math.max(0.8, rc.hBase + rc.hAmp * wave);
      const rMid = (rc.rIn + rc.rOut) * 0.5;
      // Inner base, ridge peak, outer base
      pos.push(centerW.x + ca * rc.rIn, -0.05, centerW.z + sa * rc.rIn);
      col.push(hillBaseCol.r, hillBaseCol.g, hillBaseCol.b);
      pos.push(centerW.x + ca * rMid, hPeak, centerW.z + sa * rMid);
      col.push(hillPeakCol.r, hillPeakCol.g, hillPeakCol.b);
      pos.push(centerW.x + ca * rc.rOut, -0.05, centerW.z + sa * rc.rOut);
      col.push(hillBaseCol.r, hillBaseCol.g, hillBaseCol.b);
      if (i < hillSegs) {
        const b0 = i * 3, b1 = (i + 1) * 3;
        idx.push(b0, b1, b0 + 1, b0 + 1, b1, b1 + 1);
        idx.push(b0 + 1, b1 + 1, b0 + 2, b0 + 2, b1 + 1, b1 + 2);
      }
    }
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    hg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    hg.setIndex(idx);
    hg.computeVertexNormals();
    hillGeos.push(hg);
  }
  if (hillGeos.length) {
    const hillMesh = new THREE.Mesh(mergeGeos(hillGeos), makeStdMat(0xffffff, 0.96, 0.0, { vertexColors: true }));
    hillMesh.receiveShadow = false;
    hillMesh.castShadow = false;
    group.add(hillMesh);
  }

  // 2. Catch-fencing posts + top rail above barriers
  const wallH = Math.max(0.12, (isOval ? 1.45 : 1.15) * scale);
  const wallThick = Math.max(0.035, 0.36 * scale);
  const wallHalfThickM = 0.5 * wallThick / scale;
  const fenceH = Math.max(0.22, (isOval ? 2.4 : 2.1) * scale);
  const fencePosts = [], fenceRails = [], boards = [], tireStacks = [];
  const stepFence = Math.max(1, Math.floor(8 / Math.max(1, G.ds)));
  const sides = isOval ? [-G.pitSide] : [-1, 1];
  for (const side of sides) {
    for (let i = 0; i < N; i += stepFence) {
      if (profile.inPitCorridor(i * G.ds, side, 10)) continue;
      if (isStreet && side === G.pitSide && profile.inPitCorridor(i * G.ds, G.pitSide, 6)) continue;
      const vi = (i * vTrack.sub) % vTrack.N;
      const dWall = side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi];
      const dM = side * (dWall + wallHalfThickM);
      const wx = vTrack.cx[vi] + vTrack.nx[vi] * dM;
      const wy = vTrack.cy[vi] + vTrack.ny[vi] * dM;
      if (clearance.asphaltClearance(wx, wy) <= 0.4 || clearance.pitClearance(wx, wy) <= 1.6) continue;
      if (isCamForeground(wx, wy)) continue;
      const w = toWorld(wx, wy);
      const yBase = profile.surfaceYAt(vTrack.s[vi], side * G.hw);
      const yaw = Math.atan2(-vTrack.ny[vi], vTrack.nx[vi]);
      fencePosts.push({ x: w.x, y: yBase + wallH, z: w.z, yaw });
      fenceRails.push({ x: w.x, y: yBase + wallH + fenceH * 0.55, z: w.z, yaw });

      // Trackside sponsor / marshal boards every 3rd fence post on straights/approaches
      if ((i / stepFence) % 3 === 0 && !isOval) {
        const dBoard = side * (dWall + wallHalfThickM + 1.1);
        const bx = vTrack.cx[vi] + vTrack.nx[vi] * dBoard;
        const by = vTrack.cy[vi] + vTrack.ny[vi] * dBoard;
        if (clearance.asphaltClearance(bx, by) > 1.5 && clearance.pitClearance(bx, by) > 2.2 && !overlapsBuilding(bx, by, 2) && !isCamForeground(bx, by)) {
          const bw = toWorld(bx, by);
          boards.push({ x: bw.x, y: yBase, z: bw.z, yaw, ci: (i + (side > 0 ? 1 : 0)) % 4 });
        }
      }
    }
  }

  // 3. Tire barrier stacks at corner outsides
  if (!isOval) {
    const stepTire = Math.max(1, Math.floor(4 / Math.max(1, G.ds)));
    for (let i = 0; i < N; i += stepTire) {
      if ((G.cn[i] || 0) < 0.65) continue;
      const side = G.signedK[i] >= 0 ? -1 : 1;
      if (profile.inPitCorridor(i * G.ds, side, 10)) continue;
      const vi = (i * vTrack.sub) % vTrack.N;
      const dWall = side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi];
      const dM = side * (dWall - 0.35);
      const wx = vTrack.cx[vi] + vTrack.nx[vi] * dM;
      const wy = vTrack.cy[vi] + vTrack.ny[vi] * dM;
      if (clearance.asphaltClearance(wx, wy) <= 0.8 || clearance.pitClearance(wx, wy) <= 1.6) continue;
      if (isCamForeground(wx, wy)) continue;
      const w = toWorld(wx, wy);
      const yBase = profile.surfaceYAt(vTrack.s[vi], side * G.hw);
      tireStacks.push({ x: w.x, y: yBase, z: w.z, red: (Math.floor(i / stepTire) % 2) === 0 });
    }
  }

  // 4. Floodlight / timing towers around circuit perimeter
  const towers = [];
  const towerStep = Math.max(1, Math.floor(N / 8));
  for (let i = 0; i < N; i += towerStep) {
    const side = (i % 2 === 0) ? 1 : -1;
    const vi = (i * vTrack.sub) % vTrack.N;
    const dWall = side > 0 ? vTrack.wallPos[vi] : vTrack.wallNeg[vi];
    const dM = side * (dWall + 6.5);
    const wx = vTrack.cx[vi] + vTrack.nx[vi] * dM;
    const wy = vTrack.cy[vi] + vTrack.ny[vi] * dM;
    if (clearance.asphaltClearance(wx, wy) <= G.hw * 1.5 || clearance.pitClearance(wx, wy) <= 4.0) continue;
    if (overlapsBuilding(wx, wy, 4) || isCamForeground(wx, wy)) continue;
    const w = toWorld(wx, wy);
    const yBase = profile.surfaceYAt(vTrack.s[vi], side * G.hw);
    const yaw = Math.atan2(-vTrack.ny[vi], vTrack.nx[vi]) + (side > 0 ? Math.PI : 0);
    towers.push({ x: w.x, y: yBase, z: w.z, yaw });
  }

  const dummy = new THREE.Object3D();
  if (fencePosts.length) {
    const postGeo = new THREE.CylinderGeometry(0.03 * scale, 0.04 * scale, fenceH, 5);
    postGeo.translate(0, fenceH * 0.5, 0);
    const postInst = new THREE.InstancedMesh(postGeo, makeStdMat(0x8c949e, 0.5, 0.6), fencePosts.length);
    for (let i = 0; i < fencePosts.length; i++) {
      const p = fencePosts[i];
      dummy.position.set(p.x, p.y, p.z); dummy.rotation.set(0, p.yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      postInst.setMatrixAt(i, dummy.matrix);
    }
    group.add(postInst);

    const railLen = Math.max(0.5, 8.2 * scale);
    const railGeo = new THREE.BoxGeometry(0.02 * scale, fenceH * 0.72, railLen);
    const railMat = new THREE.MeshStandardMaterial({ color: 0x6f7985, roughness: 0.65, metalness: 0.45, transparent: true, opacity: 0.34, depthWrite: false });
    const railInst = new THREE.InstancedMesh(railGeo, railMat, fenceRails.length);
    for (let i = 0; i < fenceRails.length; i++) {
      const p = fenceRails[i];
      dummy.position.set(p.x, p.y, p.z); dummy.rotation.set(0, p.yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      railInst.setMatrixAt(i, dummy.matrix);
    }
    group.add(railInst);
  }

  if (boards.length) {
    const bW = Math.max(0.35, 3.6 * scale), bH = Math.max(0.14, 1.05 * scale), bT = Math.max(0.03, 0.14 * scale);
    const boardGeo = new THREE.BoxGeometry(bT, bH, bW);
    boardGeo.translate(0, bH * 0.5, 0);
    const boardInst = setShadow(new THREE.InstancedMesh(boardGeo, makeStdMat(0xffffff, 0.55, 0.1), boards.length), true, true);
    const boardCols = [new THREE.Color(0xd93832), new THREE.Color(0x1f5ea8), new THREE.Color(0xe6b422), new THREE.Color(0x23272e)];
    for (let i = 0; i < boards.length; i++) {
      const b = boards[i];
      dummy.position.set(b.x, b.y, b.z); dummy.rotation.set(0, b.yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      boardInst.setMatrixAt(i, dummy.matrix);
      boardInst.setColorAt(i, boardCols[b.ci]);
    }
    if (boardInst.instanceColor) boardInst.instanceColor.needsUpdate = true;
    group.add(boardInst);
  }

  if (tireStacks.length) {
    const tR = Math.max(0.08, 0.36 * scale), tH = Math.max(0.14, 0.95 * scale);
    const tireGeo = new THREE.CylinderGeometry(tR, tR * 1.04, tH, 8);
    tireGeo.translate(0, tH * 0.5, 0);
    const tireInst = setShadow(new THREE.InstancedMesh(tireGeo, makeStdMat(0xffffff, 0.85, 0.05), tireStacks.length), true, true);
    const cRed = new THREE.Color(0xc8322c), cWhite = new THREE.Color(0xe9ecf0);
    for (let i = 0; i < tireStacks.length; i++) {
      const t = tireStacks[i];
      dummy.position.set(t.x, t.y, t.z); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      tireInst.setMatrixAt(i, dummy.matrix);
      tireInst.setColorAt(i, t.red ? cRed : cWhite);
    }
    if (tireInst.instanceColor) tireInst.instanceColor.needsUpdate = true;
    group.add(tireInst);
  }

  if (towers.length) {
    const isKartT = G.type === 'kart';
    const towH = Math.max(0.75, (isKartT ? 5.5 : 10.5) * scale), poleR = Math.max(0.03, (isKartT ? 0.11 : 0.16) * scale);
    const poleGeo = new THREE.CylinderGeometry(poleR * 0.7, poleR, towH, 6);
    poleGeo.translate(0, towH * 0.5, 0);
    const poleInst = setShadow(new THREE.InstancedMesh(poleGeo, makeStdMat(0x525a63, 0.55, 0.5), towers.length), true, true);
    const headGeo = new THREE.BoxGeometry(Math.max(0.08, 0.30 * scale), Math.max(0.07, 0.38 * scale), Math.max(0.18, (isKartT ? 0.95 : 1.35) * scale));
    const headInst = new THREE.InstancedMesh(headGeo, makeStdMat(0xf5f7fa, 0.3, 0.2, { emissive: 0xfff3d6, emissiveIntensity: 0.45 }), towers.length);
    for (let i = 0; i < towers.length; i++) {
      const t = towers[i];
      dummy.position.set(t.x, t.y, t.z); dummy.rotation.set(0, t.yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      poleInst.setMatrixAt(i, dummy.matrix);
      dummy.position.set(t.x, t.y + towH, t.z); dummy.rotation.set(0, t.yaw, 0.25); dummy.updateMatrix();
      headInst.setMatrixAt(i, dummy.matrix);
    }
    ctx.markOccluder(poleInst);
    ctx.markOccluder(headInst);
    group.add(poleInst);
    group.add(headInst);
  }
}

function buildMonacoHarbor(ctx, osmBuildingsBox) {
  const { T, toWorld, scale, group } = ctx;
  if (T.id !== 'monaco') return null;

  const overlapsBuilding = (mx, my, padM) => {
    for (const b of osmBuildingsBox) {
      if (mx >= b.minX - padM && mx <= b.maxX + padM && my >= b.minY - padM && my <= b.maxY + padM) return true;
    }
    return false;
  };

  // Stone harbor seawall edging along Quai des Etats-Unis, Quai Albert 1er, and Quai Antoine 1er
  const quayEdge = [
    [68, -42], [-38, -6], [-105, -14], [-180, -4], [-245, 22],
    [-255, 92], [-205, 138], [-202, 185], [-192, 235], [-184, 302],
    [-178, 385], [-105, 398], [42, 388], [165, 392],
  ].map(([x, y]) => toWorld(x, y));
  const quayGeo = buildWallRibbonGeo(quayEdge, () => 0.022, Math.max(0.06, 0.75 * scale), Math.max(0.08, 1.6 * scale), new THREE.Color(0xd8d2c6), null, 0, false);
  if (quayGeo) group.add(setShadow(new THREE.Mesh(quayGeo, makeStdMat(0xffffff, 0.78, 0.06, { vertexColors: true })), true, true));

  // Floating marina pontoons jutting into Port Hercule
  const pontoonMat = makeStdMat(0xc7b9a4, 0.82, 0.04);
  const deckTimberMat = makeStdMat(0x9b7a52, 0.85, 0.02);
  const pontoons = [
    { x0: -188, y0: 138, x1: -50, y1: 138, w: 4.4 },
    { x0: -184, y0: 242, x1: -42, y1: 242, w: 4.4 },
    { x0: -52, y0: -6, x1: -52, y1: 96, w: 4.0 },
  ];
  for (const pt of pontoons) {
    const w0 = toWorld(pt.x0, pt.y0), w1 = toWorld(pt.x1, pt.y1);
    const len = Math.hypot(w1.x - w0.x, w1.z - w0.z);
    const ang = Math.atan2(w1.z - w0.z, w1.x - w0.x);
    const pGroup = new THREE.Group();
    const pW = pt.w * scale, pH = Math.max(0.04, 0.45 * scale);
    addBox(pGroup, len, pH, pW, pontoonMat, 0, pH * 0.5, 0);
    addBox(pGroup, len * 0.98, pH * 0.16, pW * 0.72, deckTimberMat, 0, pH + pH * 0.06, 0);
    pGroup.position.set((w0.x + w1.x) * 0.5, 0.024, (w0.z + w1.z) * 0.5);
    pGroup.rotation.y = -ang;
    group.add(pGroup);
  }

  // Instanced luxury superyachts (6 InstancedMeshes total instead of ~458 individual meshes)
  const matHull = new THREE.MeshPhysicalMaterial({ color: 0xf6f8fb, roughness: 0.24, metalness: 0.08, clearcoat: 0.72, clearcoatRoughness: 0.16 });
  const matTeak = makeStdMat(0xb88b56, 0.78, 0.04);
  const matGlass = new THREE.MeshPhysicalMaterial({ color: 0x0c1b2e, roughness: 0.08, metalness: 0.22, clearcoat: 1.0 });
  const matMast = makeStdMat(0xe2e8f0, 0.35, 0.55);
  const matStripe = makeStdMat(0xffffff, 0.35, 0.2);
  const stripeCols = [0x1a365d, 0x243447, 0xb88b32, 0x8f1d24, 0x1f5c6e].map(hex => new THREE.Color(hex));
  const wakeMat = new THREE.MeshBasicMaterial({ color: 0xdff4ff, transparent: true, opacity: 0.32, depthWrite: false });
  const matPool = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 0.25, roughness: 0.2 });

  const B0 = 0.24, H0 = 0.11;
  const unitBox = (w, h, d, x, y, z) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g; };
  const bowGeo = new THREE.CylinderGeometry(B0 * 0.5, B0 * 0.5, H0, 3);
  bowGeo.rotateY(Math.PI / 2);
  bowGeo.scale(0.34 / (B0 * 0.866), 1, 1);
  bowGeo.translate(0.32, H0 * 0.5, 0);
  const hullGeo = mergeGeos([
    unitBox(0.70, H0, B0, -0.14, H0 * 0.5, 0),
    bowGeo,
    unitBox(0.52, H0 * 0.72, B0 * 0.76, -0.07, H0 * 1.38, 0),
    unitBox(0.34, H0 * 0.58, B0 * 0.62, -0.04, H0 * 1.98, 0),
  ]);
  const teakGeo = unitBox(0.80, H0 * 0.10, B0 * 0.82, -0.04, H0 * 1.04, 0);
  const glassGeo = mergeGeos([
    unitBox(0.44, H0 * 0.34, B0 * 0.79, -0.04, H0 * 1.44, 0),
    unitBox(0.24, H0 * 0.26, B0 * 0.65, 0.0, H0 * 2.04, 0),
  ]);
  const mastGeo = unitBox(0.05, H0 * 0.75, B0 * 0.38, -0.02, H0 * 2.55, 0);
  const stripeGeo = unitBox(0.72, H0 * 0.22, B0 * 1.03, -0.13, H0 * 0.62, 0);
  const wakeGeo = new THREE.PlaneGeometry(1.10, B0 * 1.24);
  wakeGeo.rotateX(-Math.PI / 2);
  wakeGeo.translate(0, 0.005, 0);

  // Authentic stern-to berths along Port Hercule's quays, pontoons, and outer basin
  const berths = [
    [-212, 24, 24, Math.PI * 0.52], [-186, 16, 28, Math.PI * 0.50], [-158, 12, 32, Math.PI * 0.48],
    [-130, 8, 36, Math.PI * 0.48], [-102, 8, 30, Math.PI * 0.50], [-78, 12, 26, Math.PI * 0.52],
    [-24, 14, 34, Math.PI * 0.46], [8, 4, 38, Math.PI * 0.42], [40, -6, 36, Math.PI * 0.40],
    [-184, 74, 24, 0.10], [-174, 100, 26, 0.05], [-168, 166, 28, 0.04],
    [-166, 194, 30, 0.02], [-164, 218, 24, 0.04], [-158, 272, 28, 0.02],
    [-156, 300, 32, -0.02], [-154, 330, 26, -0.04],
    [-142, 122, 20, -Math.PI * 0.5], [-116, 122, 22, -Math.PI * 0.5], [-90, 122, 20, -Math.PI * 0.5], [-64, 122, 24, -Math.PI * 0.5],
    [-142, 154, 22, Math.PI * 0.5], [-114, 154, 24, Math.PI * 0.5], [-86, 154, 22, Math.PI * 0.5], [-60, 154, 20, Math.PI * 0.5],
    [-134, 226, 22, -Math.PI * 0.5], [-106, 226, 24, -Math.PI * 0.5], [-78, 226, 22, -Math.PI * 0.5], [-52, 226, 20, -Math.PI * 0.5],
    [-134, 258, 24, Math.PI * 0.5], [-104, 258, 26, Math.PI * 0.5], [-76, 258, 22, Math.PI * 0.5], [-50, 258, 24, Math.PI * 0.5],
    [-134, 366, 30, -Math.PI * 0.50], [-102, 368, 36, -Math.PI * 0.50], [-68, 366, 32, -Math.PI * 0.50],
    [-34, 364, 40, -Math.PI * 0.50], [4, 362, 34, -Math.PI * 0.50], [40, 360, 38, -Math.PI * 0.50],
    [76, 360, 34, -Math.PI * 0.50], [110, 360, 30, -Math.PI * 0.50],
    [34, 86, 52, Math.PI * 0.32, true],
    [62, 162, 56, Math.PI * 0.18, true],
    [98, 232, 60, -Math.PI * 0.14, true],
    [38, 294, 48, -Math.PI * 0.25, true],
  ];

  const placed = [];
  for (let i = 0; i < berths.length; i++) {
    const [mx, my, lenM, ang, isMega = false] = berths[i];
    if (overlapsBuilding(mx, my, Math.max(6, lenM * 0.35))) continue;
    const w = toWorld(mx, my);
    const L = lenM * scale;
    const sZ = L * (isMega ? 0.92 : 1.04);
    const sY = Math.max(0.08 / H0, L);
    placed.push({ x: w.x, z: w.z, baseY: 0.026, sX: L, sY, sZ, rotY: -ang, phase: i * 1.13, stripe: i, isMega });
  }
  if (!placed.length) return null;

  const count = placed.length;
  const hullInst = setShadow(new THREE.InstancedMesh(hullGeo, matHull, count), true, true);
  const teakInst = setShadow(new THREE.InstancedMesh(teakGeo, matTeak, count), false, true);
  const glassInst = setShadow(new THREE.InstancedMesh(glassGeo, matGlass, count), false, true);
  const mastInst = setShadow(new THREE.InstancedMesh(mastGeo, matMast, count), true, false);
  const stripeInst = setShadow(new THREE.InstancedMesh(stripeGeo, matStripe, count), false, true);
  const wakeInst = new THREE.InstancedMesh(wakeGeo, wakeMat, count);
  const megaList = placed.filter(p => p.isMega);
  const poolGeo = unitBox(0.10, H0 * 0.08, B0 * 0.32, -0.38, H0 * 1.12, 0);
  const poolInst = megaList.length ? new THREE.InstancedMesh(poolGeo, matPool, megaList.length) : null;

  const dummy = new THREE.Object3D();
  const animMeshes = [hullInst, teakInst, glassInst, mastInst, stripeInst];
  for (let i = 0; i < count; i++) {
    const p = placed[i];
    dummy.position.set(p.x, p.baseY, p.z);
    dummy.rotation.set(0, p.rotY, 0);
    dummy.scale.set(p.sX, p.sY, p.sZ);
    dummy.updateMatrix();
    for (const im of animMeshes) im.setMatrixAt(i, dummy.matrix);
    wakeInst.setMatrixAt(i, dummy.matrix);
    stripeInst.setColorAt(i, stripeCols[p.stripe % stripeCols.length]);
  }
  if (stripeInst.instanceColor) stripeInst.instanceColor.needsUpdate = true;
  for (const im of [...animMeshes, wakeInst]) group.add(im);
  if (poolInst) {
    for (let i = 0; i < megaList.length; i++) {
      const p = megaList[i];
      dummy.position.set(p.x, p.baseY, p.z);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.scale.set(p.sX, p.sY, p.sZ);
      dummy.updateMatrix();
      poolInst.setMatrixAt(i, dummy.matrix);
    }
    group.add(poolInst);
  }

  return function updateYachts(timeSec) {
    for (let i = 0; i < count; i++) {
      const p = placed[i];
      dummy.position.set(p.x, p.baseY + Math.sin(timeSec * 1.1 + p.phase) * 0.004, p.z);
      dummy.rotation.set(0, p.rotY, Math.sin(timeSec * 0.85 + p.phase) * 0.016);
      dummy.scale.set(p.sX, p.sY, p.sZ);
      dummy.updateMatrix();
      for (const im of animMeshes) im.setMatrixAt(i, dummy.matrix);
    }
    for (const im of animMeshes) im.instanceMatrix.needsUpdate = true;
  };
}

/* ---------- Camera-sightline obstruction ghosting ---------- */
function buildTrackOccMask(G, vTrack, toWorld, scale) {
  const [x0, y0, x1, y1] = G.bounds;
  const p0 = toWorld(x0, y0), p1 = toWorld(x1, y1);
  const padW = Math.max(40, (G.pit ? Math.abs(G.pit.laneD) + G.pit.halfW : G.hw) + 18) * scale;
  const minX = Math.min(p0.x, p1.x) - padW, maxX = Math.max(p0.x, p1.x) + padW;
  const minZ = Math.min(p0.z, p1.z) - padW, maxZ = Math.max(p0.z, p1.z) + padW;
  const spanX = Math.max(1e-3, maxX - minX), spanZ = Math.max(1e-3, maxZ - minZ);
  const SIZE = 192;
  const buf = new Uint8Array(SIZE * SIZE);

  const stampDisk = (wx, wz, rCore, rOuter) => {
    const cx = ((wx - minX) / spanX) * (SIZE - 1);
    const cy = ((wz - minZ) / spanZ) * (SIZE - 1);
    const rx = Math.ceil((rOuter / spanX) * (SIZE - 1)) + 1;
    const ry = Math.ceil((rOuter / spanZ) * (SIZE - 1)) + 1;
    const xStart = Math.max(0, Math.floor(cx - rx)), xEnd = Math.min(SIZE - 1, Math.ceil(cx + rx));
    const yStart = Math.max(0, Math.floor(cy - ry)), yEnd = Math.min(SIZE - 1, Math.ceil(cy + ry));
    const invFall = 1 / Math.max(1e-4, rOuter - rCore);
    for (let iy = yStart; iy <= yEnd; iy++) {
      const dz = (iy / (SIZE - 1)) * spanZ + minZ - wz;
      const dz2 = dz * dz;
      const row = iy * SIZE;
      for (let ix = xStart; ix <= xEnd; ix++) {
        const dx = (ix / (SIZE - 1)) * spanX + minX - wx;
        const d2 = dx * dx + dz2;
        if (d2 >= rOuter * rOuter) continue;
        let val = 255;
        if (d2 > rCore * rCore) {
          const t = (Math.sqrt(d2) - rCore) * invFall;
          const s = 1 - t * t * (3 - 2 * t);
          val = Math.round(255 * s);
        }
        if (val > buf[row + ix]) buf[row + ix] = val;
      }
    }
  };

  const rTrackCore = (G.hw + 3.2) * scale, rTrackOuter = (G.hw + 10.5) * scale;
  const VN = vTrack.N;
  for (let i = 0; i < VN; i++) {
    const j = (i + 1) % VN;
    const wa = toWorld(vTrack.cx[i], vTrack.cy[i]);
    const wb = toWorld(vTrack.cx[j], vTrack.cy[j]);
    const segLen = Math.hypot(wb.x - wa.x, wb.z - wa.z);
    const steps = Math.max(1, Math.ceil(segLen / Math.max(0.05, rTrackCore * 0.55)));
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      stampDisk(wa.x + (wb.x - wa.x) * f, wa.z + (wb.z - wa.z) * f, rTrackCore, rTrackOuter);
    }
  }
  if (G.pit) {
    const rPitCore = (G.pit.halfW + 2.2) * scale, rPitOuter = (G.pit.halfW + 8.5) * scale;
    const sStart = G.pit.entryStartS, sEnd = G.pit.exitEndS;
    const pSteps = Math.max(16, Math.ceil((sEnd - sStart) / 3.5));
    for (let k = 0; k <= pSteps; k++) {
      const sRel = sStart + (sEnd - sStart) * (k / pSteps);
      const dPit = (sRel >= G.pit.limitStartS && sRel <= G.pit.limitEndS) ? G.pit.laneD : pitOffsetAt(G, sRel);
      const qp = pose(G, sRel, dPit);
      const wp = toWorld(qp.x, qp.y);
      stampDisk(wp.x, wp.z, rPitCore, rPitOuter);
    }
  }

  const rgba = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i], o = i * 4;
    rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
  }
  const texture = new THREE.DataTexture(rgba, SIZE, SIZE, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return { texture, bounds: new THREE.Vector4(minX, minZ, 1 / spanX, 1 / spanZ) };
}

function createOccluderGhoster(mask) {
  const uniforms = {
    uOccMask: { value: mask.texture },
    uOccBounds: { value: mask.bounds },
    uOccCam: { value: new THREE.Vector4(0, 0, 0, 0.06) },
    uOccFocus: { value: new THREE.Vector4(0, 0, 0, 0) },
    uOccCamDir: { value: new THREE.Vector3(0, 1, 0) },
  };
  const patched = new WeakSet();
  const markOccluder = obj => {
    if (!obj) return;
    obj.traverse(ch => {
      if (!ch.material) return;
      const mats = Array.isArray(ch.material) ? ch.material : [ch.material];
      for (const m of mats) {
        if (!m || patched.has(m)) continue;
        patched.add(m);
        m.customProgramCacheKey = () => 'redline-occ-ghost-v1';
        m.onBeforeCompile = shader => {
          shader.uniforms.uOccMask = uniforms.uOccMask;
          shader.uniforms.uOccBounds = uniforms.uOccBounds;
          shader.uniforms.uOccCam = uniforms.uOccCam;
          shader.uniforms.uOccFocus = uniforms.uOccFocus;
          shader.uniforms.uOccCamDir = uniforms.uOccCamDir;
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vOccWorldPos;')
            .replace(
              '#include <project_vertex>',
              `#include <project_vertex>
              vec4 occWp = vec4(transformed, 1.0);
              #ifdef USE_INSTANCING
                occWp = instanceMatrix * occWp;
              #endif
              vOccWorldPos = (modelMatrix * occWp).xyz;`
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              '#include <common>',
              `#include <common>
              uniform sampler2D uOccMask;
              uniform vec4 uOccBounds;
              uniform vec4 uOccCam;
              uniform vec4 uOccFocus;
              uniform vec3 uOccCamDir;
              varying vec3 vOccWorldPos;`
            )
            .replace(
              '#include <clipping_planes_fragment>',
              `if (uOccCam.z > 0.5 && vOccWorldPos.y > uOccCam.w) {
                float occ = 0.0;
                vec2 projXZ = vOccWorldPos.xz - vOccWorldPos.y * uOccCam.xy;
                vec2 muv = (projXZ - uOccBounds.xy) * uOccBounds.zw;
                if (muv.x > 0.0 && muv.x < 1.0 && muv.y > 0.0 && muv.y < 1.0) {
                  occ = texture2D(uOccMask, muv).r;
                }
                if (uOccFocus.w > 0.01) {
                  vec3 rel = vOccWorldPos - uOccFocus.xyz;
                  float along = dot(rel, uOccCamDir);
                  if (along > 0.08) {
                    float perpDist = length(rel - uOccCamDir * along);
                    float carOcc = 1.0 - smoothstep(uOccFocus.w * 0.42, uOccFocus.w, perpDist);
                    occ = max(occ, carOcc);
                  }
                }
                occ *= smoothstep(uOccCam.w, uOccCam.w + 0.14, vOccWorldPos.y);
                if (occ > 0.01) {
                  vec2 fc = floor(mod(gl_FragCoord.xy, 4.0));
                  vec2 b0 = mod(fc, 2.0);
                  vec2 b1 = floor(fc * 0.5);
                  float bIdx = (2.0 * b0.x + 3.0 * b0.y - 4.0 * b0.x * b0.y) * 4.0
                             + (2.0 * b1.x + 3.0 * b1.y - 4.0 * b1.x * b1.y);
                  float thresh = (bIdx + 0.5) / 16.0;
                  float keep = mix(1.0, 0.12, occ);
                  if (thresh > keep) discard;
                }
              }
              #include <clipping_planes_fragment>`
            );
        };
      }
    });
  };
  const setView = (camMode, camOffset, fx, fy, fz, focusR) => {
    if (camMode === 'ground') {
      uniforms.uOccCam.value.set(0, 0, 0, 0.06);
      uniforms.uOccFocus.value.set(0, 0, 0, 0);
      return;
    }
    if (camMode === 'top') {
      uniforms.uOccCam.value.set(0, 0, 1, 0.06);
      uniforms.uOccCamDir.value.set(0, 1, 0);
      uniforms.uOccFocus.value.set(fx, fy, fz, 0);
      return;
    }
    const cy = Math.max(1e-3, camOffset.y);
    uniforms.uOccCam.value.set(camOffset.x / cy, camOffset.z / cy, 1, 0.06);
    const len = Math.hypot(camOffset.x, camOffset.y, camOffset.z) || 1;
    uniforms.uOccCamDir.value.set(camOffset.x / len, camOffset.y / len, camOffset.z / len);
    uniforms.uOccFocus.value.set(fx, fy, fz, Math.max(0, focusR || 0));
  };
  return { markOccluder, setView, uniforms, dispose: () => mask.texture.dispose() };
}

export function buildTrackScene(G, T, toWorld, scale) {
  const group = new THREE.Group();
  const theme = themeFor(T);
  const envCache = buildEnvCache(T.env);
  const art = buildTrackArt(G, T);
  const profile = makeTrackProfile(G, T, scale);
  const clearance = makeTrackClearance(G);
  const isStreet = T.type === 'street';
  const CAM_HX = Math.sin(28 * Math.PI / 180), CAM_HZ = Math.cos(28 * Math.PI / 180);
  const isCamForeground = (mx, my) => {
    const nt = clearance.nearestTrack(mx, my);
    return nt.dist <= 65 && (mx - nt.tx) * CAM_HX + (my - nt.ty) * CAM_HZ > -3;
  };

  const { map: grassTex, bump: grassBump } = createGrassTextures(theme, isStreet);
  const groundTileM = isStreet ? 28 : 44;
  const groundRep = Math.max(18, Math.min(180, Math.round(2400 / (groundTileM * scale))));
  grassTex.repeat.set(groundRep, groundRep);
  const groundBump = grassBump.clone();
  groundBump.needsUpdate = true;
  groundBump.repeat.set(groundRep, groundRep);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), new THREE.MeshStandardMaterial({
    map: grassTex, bumpMap: groundBump, bumpScale: isStreet ? 0.02 : 0.04,
    roughness: 0.94, metalness: 0.02,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2,
  }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.renderOrder = 0;
  group.add(ground);

  const vTrack = buildVisualTrackSamples(G, 2.0);
  const occGhost = createOccluderGhoster(buildTrackOccMask(G, vTrack, toWorld, scale));
  const { map: asphaltMap, bump: asphaltBump } = createAsphaltTextures();
  let cachedGravelMat = null;
  const getGravelMat = () => cachedGravelMat || (cachedGravelMat = new THREE.MeshStandardMaterial({
    map: createGravelTexture(theme), bumpMap: grassBump, bumpScale: 0.035, roughness: 0.96, metalness: 0,
  }));
  const ctx = {
    G, T, toWorld, scale, group, theme, envCache, art,
    N: G.N, vTrack, hw: G.hw * scale,
    isStreet, isOval: T.type === 'oval', isMed: MED_IDS.has(T.id), isCoastal: COASTAL_IDS.has(T.id),
    profile, clearance, isCamForeground, markOccluder: occGhost.markOccluder,
    asphaltMap, asphaltBump, grassBump, getGravelMat,
    whitePaintMat: new THREE.MeshStandardMaterial({ color: 0xf4f5f7, roughness: 0.72, metalness: 0.02, depthWrite: false }),
  };

  const { waterMat, osmBarrierGeos, osmBuildingsBox, hasOsmGrandstands, treeList, hasEnoughOsmGravel } = buildOsmScenery(ctx);
  buildRoadSurface(ctx);
  const pitStalls = buildPitLane(ctx);
  buildKerbsAndRunoff(ctx, hasEnoughOsmGravel);
  buildSafetyBarriers(ctx, osmBarrierGeos);
  const { setStartLights, bayTrimMats } = buildTrackFurniture(ctx, osmBuildingsBox, hasOsmGrandstands);
  buildTrees(ctx, treeList, osmBuildingsBox);
  buildChaseScenery(ctx, osmBuildingsBox);
  const updateYachts = buildMonacoHarbor(ctx, osmBuildingsBox);

  function setPitTeams(cars) {
    if (!cars) return;
    for (let slot = 0; slot < pitStalls.length; slot++) {
      const car = (Array.isArray(cars) ? cars.find(c => c && c.id === slot) : null) ?? cars[slot];
      if (!car) continue;
      const st = pitStalls[slot];
      if (car.c1) {
        st.padMat.color.set(car.c1);
        st.suitMat.color.set(car.c1);
        st.lollipopTrimMat.color.set(car.c1);
        if (bayTrimMats[slot]) bayTrimMats[slot].color.set(car.c1);
      }
      if (car.c2) {
        st.accentMat.color.set(car.c2);
        st.helmetMat.color.set(car.c2);
        st.lollipopDiscMat.color.set(car.c2);
        st.lollipopDiscMat.emissive.set(car.c2);
      }
    }
  }

  let lastCrewTime = null;
  function updatePitCrew(cars, timeSec = 0) {
    const dt = (lastCrewTime === null || timeSec < lastCrewTime) ? 0.05 : Math.max(0.016, Math.min(0.15, timeSec - lastCrewTime));
    lastCrewTime = timeSec;
    const pivotAlpha = 1 - Math.exp(-10 * dt);
    const crewAlpha = 1 - Math.exp(-14 * dt);
    const list = Array.isArray(cars) ? cars : [];

    for (let slot = 0; slot < pitStalls.length; slot++) {
      const st = pitStalls[slot];
      let stopping = false;
      let servicing = false;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!c || (c.id % 10) !== slot) continue;
        if (c.pitState === 'box') {
          stopping = true;
          servicing = true;
          break;
        }
        if (c.pitState === 'lane') {
          const dist = st.sStall - profile.sRelOf(c.s || 0);
          if (dist >= -2 && dist <= 30) stopping = true;
        }
      }
      const targetRot = stopping ? st.lolliDownAngle : 0;
      st.lollipopPivot.rotation.x += (targetRot - st.lollipopPivot.rotation.x) * pivotAlpha;
      for (let k = 0; k < st.crew.length; k++) {
        const cr = st.crew[k];
        const targetY = servicing
          ? cr.baseY + Math.abs(Math.sin(timeSec * 9.0 + slot * 1.3 + k * 2.1)) * st.crewBobAmp
          : cr.baseY;
        cr.group.position.y += (targetY - cr.group.position.y) * crewAlpha;
      }
    }
  }

  return {
    group,
    theme,
    elevAt: profile.elevAt,
    bankAt: profile.bankAt,
    surfaceYAt: profile.surfaceYAt,
    setStartLights,
    setPitTeams,
    updatePitCrew,
    setOccluderView: occGhost.setView,
    dispose: occGhost.dispose,
    update(timeSec) {
      if (waterMat) waterMat.uniforms.uTime.value = timeSec;
      if (updateYachts) updateYachts(timeSec);
    },
  };
}
