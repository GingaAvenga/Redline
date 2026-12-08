// Procedural PBR canvas textures, deterministic PRNG helpers, and animated water shader.
import * as THREE from 'three';
import { SUN, hash2 } from './render-env.js';

export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

const _texCache = new Map();

function cachedTex(key, factory) {
  let t = _texCache.get(key);
  if (!t) {
    t = factory();
    if (t) { t.userData = t.userData || {}; t.userData.shared = true; }
    _texCache.set(key, t);
  }
  return t;
}

export function createGrassTextures(theme, isStreet) {
  const map = cachedTex(`grass:${isStreet ? 1 : 0}:${theme.bg}:${theme.stripe || ''}`, () => makeCanvasTex(512, (ctx, S) => {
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
  }, 1, true));

  const bump = cachedTex('grassBump', () => makeCanvasTex(256, (ctx, S) => {
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const val = Math.round(70 + (fbmTile(u, v, 12, 3, 23) * 0.55 + hash2(x + 31, y + 71) * 0.45) * 125);
      setRgb(data, idx, val, val, val);
    });
  }, 1, false));

  return { map, bump };
}

export function createOsmGrassTexture(theme) {
  return cachedTex(`osmGrass:${theme.grass}:${theme.stripe || ''}`, () =>
    makeCanvasTex(256, (ctx, S) => drawOrganicGrass(ctx, S, theme.grass, theme.stripe, 11), 1, true));
}

export function createForestFloorTexture(theme) {
  return cachedTex(`forest:${theme.forest}`, () => makeCanvasTex(256, (ctx, S) => {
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
  }, 1, true));
}

export function createAsphaltTextures() {
  return cachedTex('asphalt', () => {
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
    map.userData.shared = true;

    const bump = makeCanvasTex(256, (ctx, S) => {
      fillPixels(ctx, S, (x, y, u, v, data, idx) => {
        const val = Math.round(78 + (tileNoise(u * 48, v * 48, 48, 37) * 0.45 + hash2(x + 71, y + 19) * 0.55) * 104);
        setRgb(data, idx, val, val, val);
      });
    }, 1, false);
    bump.userData.shared = true;
    return { map, bump };
  });
}

export function createRunoffTexture(baseHex, seed = 21) {
  return cachedTex(`runoff:${baseHex}:${seed}`, () => makeCanvasTex(256, (ctx, S) => {
    const base = new THREE.Color(baseHex);
    const br = base.r * 255, bg = base.g * 255, bb = base.b * 255;
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const d = (fbmTile(u, v, 8, 3, seed) - 0.5) * 20 + (hash2(x + seed * 11, y + seed * 23) - 0.5) * 14;
      setRgb(data, idx, br + d, bg + d, bb + d);
    });
  }, 1, true));
}

export function createGravelTexture(theme) {
  return cachedTex(`gravel:${theme.gravel}:${theme.gravelDark}:${theme.gravelLight}`, () => makeCanvasTex(256, (ctx, S) => {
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
  }, 1, true));
}

export function createFarmlandTexture(theme) {
  return cachedTex(`farmland:${theme.farmland}`, () => makeCanvasTex(256, (ctx, S) => {
    const base = new THREE.Color(theme.farmland);
    const br = base.r * 255, bg = base.g * 255, bb = base.b * 255;
    fillPixels(ctx, S, (x, y, u, v, data, idx) => {
      const m = (fbmTile(u, v, 5, 3, 67) - 0.5) * 28 + (hash2(x, y) - 0.5) * 12 + Math.sin(v * Math.PI * 36) * 9;
      setRgb(data, idx, br + m, bg + m * 0.96, bb + m * 0.72);
    });
  }, 1, true));
}

export function createPaddockTexture(theme) {
  return cachedTex(`paddock:${theme.paddock}`, () => makeCanvasTex(256, (ctx, S) => {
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
  }, 1, true));
}

export function createFacadeTexture() {
  return cachedTex('facade', () => makeCanvasTex(256, (ctx, S) => {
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
  }, 1, true));
}

export function createRoofTexture(isMed, isStreet) {
  return cachedTex(`roof:${isMed ? 1 : 0}:${isStreet ? 1 : 0}`, () => makeCanvasTex(256, (ctx, S) => {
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
  }, 1, true));
}

export function createGrandstandTexture() {
  return cachedTex('grandstand', () => makeCanvasTex(256, (ctx, S) => {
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
  }, 1, true));
}

export function createCheckerTexture() {
  return cachedTex('checker', () => makeCanvasTex(128, (ctx, S) => {
    const rows = 4, cols = 16;
    const cw = S / cols, ch = S / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#f8fafc' : '#14171d';
        ctx.fillRect(c * cw, r * ch, cw, ch);
      }
    }
  }, 1, true));
}

export function createBrakeBoardTexture(dist) {
  return cachedTex(`board:${dist}`, () => {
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
  });
}

/* ---------- Animated Sunlit Water Shader ---------- */
export function createWaterMaterial(theme) {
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

