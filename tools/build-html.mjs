import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import * as osmData from '../js/osm-data.js';

const modId = s => s.replace(/-/g, '_');
const REL_IMPORT_RE = /^import\s+\{([^}]+)\}\s+from\s+['"]\.\/([\w-]+)\.js['"];\s*$/gm;

// 85-char printable ASCII alphabet (33..126 minus ' " ` \ < > & / %): safe inside JS strings and HTML <script> tags.
const B85_ALPHA = (() => {
  const skip = new Set(["'", '"', '`', '\\', '<', '>', '&', '/', '%']);
  let s = '';
  for (let c = 33; c <= 126; c++) {
    const ch = String.fromCharCode(c);
    if (!skip.has(ch)) s += ch;
  }
  assert.equal(s.length, 85);
  return s;
})();

function b85Encode(buf) {
  const n = buf.length;
  const out = [];
  let i = 0;
  for (; i + 4 <= n; i += 4) {
    let v = ((buf[i] << 24) | (buf[i + 1] << 16) | (buf[i + 2] << 8) | buf[i + 3]) >>> 0;
    const c4 = v % 85; v = (v - c4) / 85;
    const c3 = v % 85; v = (v - c3) / 85;
    const c2 = v % 85; v = (v - c2) / 85;
    const c1 = v % 85; v = (v - c1) / 85;
    out.push(B85_ALPHA[v], B85_ALPHA[c1], B85_ALPHA[c2], B85_ALPHA[c3], B85_ALPHA[c4]);
  }
  const rem = n - i;
  if (rem > 0) {
    let v = 0;
    for (let k = 0; k < rem; k++) v = v * 256 + buf[i + k];
    const tmp = new Array(rem + 1);
    for (let k = rem; k >= 0; k--) {
      tmp[k] = B85_ALPHA[v % 85];
      v = Math.floor(v / 85);
    }
    for (let k = 0; k <= rem; k++) out.push(tmp[k]);
  }
  return out.join('');
}

const B85_DECODE_SRC = `const __b85 = (() => {
  const lut = new Int8Array(128).fill(-1);
  const a = '${B85_ALPHA}';
  for (let i = 0; i < 85; i++) lut[a.charCodeAt(i)] = i;
  return s => {
    const n = s.length, full = (n / 5) | 0, rem = n - full * 5;
    const out = new Uint8Array(full * 4 + (rem ? rem - 1 : 0));
    let o = 0, p = 0;
    for (let i = 0; i < full; i++) {
      let v = lut[s.charCodeAt(p++)];
      v = v * 85 + lut[s.charCodeAt(p++)];
      v = v * 85 + lut[s.charCodeAt(p++)];
      v = v * 85 + lut[s.charCodeAt(p++)];
      v = v * 85 + lut[s.charCodeAt(p++)];
      out[o++] = (v >>> 24) & 255; out[o++] = (v >>> 16) & 255; out[o++] = (v >>> 8) & 255; out[o++] = v & 255;
    }
    if (rem > 1) {
      let v = 0;
      for (let k = 0; k < rem; k++) v = v * 85 + lut[s.charCodeAt(p++)];
      for (let k = rem - 2; k >= 0; k--) out[o + k] = (v >>> ((rem - 2 - k) * 8)) & 255;
    }
    return out;
  };
})();`;

const b85Decode = new Function(`${B85_DECODE_SRC} return __b85;`)();

function resolveModules(entry) {
  const order = [];
  const state = new Map(); // 1 = visiting, 2 = done
  function visit(name, stack) {
    const st = state.get(name);
    if (st === 2) return;
    if (st === 1) throw new Error(`Circular module dependency: ${[...stack, name].join(' -> ')}`);
    state.set(name, 1);
    const src = readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8');
    const deps = [];
    REL_IMPORT_RE.lastIndex = 0;
    for (const m of src.matchAll(REL_IMPORT_RE)) deps.push(m[2]);
    for (const dep of deps) visit(dep, [...stack, name]);
    state.set(name, 2);
    order.push(name);
  }
  visit(entry, []);
  return order;
}

const MODULES = resolveModules('main');

// Lossless 1st-order 16-bit PCM delta + zigzag + byte-plane split before gzip (100% bit-for-bit reversible).
function bundleAudioBanks() {
  const manifestUrl = new URL('../assets/audio/manifest.json', import.meta.url);
  if (!existsSync(manifestUrl)) return { code: '', verify: () => {} };
  const rawManifest = JSON.parse(readFileSync(manifestUrl, 'utf8'));
  const slimFamilies = {};
  const chunks = [];
  const rawByRel = new Map();
  const index = {};
  let offset = 0;

  for (const [famId, fam] of Object.entries(rawManifest.families || {})) {
    const zones = [];
    for (const z of fam.zones || []) {
      zones.push({ rpm: z.rpm, off: z.off, on: z.on });
      for (const rel of [z.off, z.on]) {
        if (!rel || index[rel]) continue;
        const wav = readFileSync(new URL(`../assets/audio/${rel}`, import.meta.url));
        rawByRel.set(rel, wav);
        const isPcm16 = wav.length >= 44 && wav.toString('ascii', 0, 4) === 'RIFF'
          && wav.toString('ascii', 36, 40) === 'data' && wav.readUInt16LE(34) === 16
          && wav.readUInt32LE(40) === wav.length - 44;
        if (isPcm16) {
          const nSamp = (wav.length - 44) >> 1;
          const packed = Buffer.allocUnsafe(wav.length);
          wav.copy(packed, 0, 0, 44);
          let prev = 0;
          for (let i = 0; i < nSamp; i++) {
            const s = wav.readInt16LE(44 + i * 2);
            const d = ((s - prev) << 16) >> 16;
            const zz = ((d << 1) ^ (d >> 31)) & 0xffff;
            packed[44 + i] = zz & 0xff;
            packed[44 + nSamp + i] = (zz >> 8) & 0xff;
            prev = s;
          }
          index[rel] = [offset, packed.length, 1];
          chunks.push(packed);
          offset += packed.length;
        } else {
          index[rel] = [offset, wav.length, 0];
          chunks.push(wav);
          offset += wav.length;
        }
      }
    }
    slimFamilies[famId] = { tiers: fam.tiers || [], zones };
  }

  const gz = gzipSync(Buffer.concat(chunks), { level: 9 });
  const encoded = b85Encode(gz);
  assert.ok(Buffer.from(b85Decode(encoded)).equals(gz), 'audio base85 round-trip failed');

  const slimManifest = { version: rawManifest.version || 1, sampleRate: rawManifest.sampleRate || 24000, families: slimFamilies };
  const code = `globalThis.__REDLINE_ENGINE_BANKS__ = (() => {
  const manifest = ${JSON.stringify(slimManifest)};
  const index = ${JSON.stringify(index)};
  let bufP = null;
  const loadBuf = () => (bufP ||= __gunzip(__P.a).then(r => r.arrayBuffer()));
  return {
    manifest,
    async getWavBuffer(rel) {
      const e = index[rel];
      if (!e) return null;
      const slice = new Uint8Array(await loadBuf(), e[0], e[1]);
      if (!e[2]) return slice.slice().buffer;
      const nSamp = (e[1] - 44) >> 1;
      const out = new Uint8Array(e[1]);
      out.set(slice.subarray(0, 44), 0);
      let prev = 0;
      for (let i = 0; i < nSamp; i++) {
        const zz = slice[44 + i] | (slice[44 + nSamp + i] << 8);
        const d = (zz >>> 1) ^ -(zz & 1);
        prev = ((prev + d) << 16) >> 16;
        out[44 + i * 2] = prev & 255;
        out[44 + i * 2 + 1] = (prev >> 8) & 255;
      }
      return out.buffer;
    },
  };
})();`;

  const verify = async loadedBanks => {
    for (const [rel, expected] of rawByRel.entries()) {
      const got = Buffer.from(await loadedBanks.getWavBuffer(rel));
      assert.ok(got.equals(expected), `audio round-trip mismatch for ${rel}`);
    }
  };
  return { code, encoded, verify };
}

// Lossless binary zigzag-varint delta packing for OSM_TRACKS coordinates before gzip (100% exact round-trip).
function packOsmData() {
  const bin = [];
  const pushZig = n => {
    let u = n >= 0 ? n * 2 : (-n) * 2 - 1;
    while (u >= 0x80) { bin.push((u & 0x7f) | 0x80); u = Math.floor(u / 128); }
    bin.push(u);
  };
  const pushArr = (arr, mult) => {
    let px = 0, py = 0;
    for (let i = 0; i < arr.length; i++) {
      const ix = Math.round(arr[i][0] * mult), iy = Math.round(arr[i][1] * mult);
      assert.equal(ix / mult, arr[i][0], `OSM x precision loss for ${arr[i][0]}`);
      assert.equal(iy / mult, arr[i][1], `OSM y precision loss for ${arr[i][1]}`);
      pushZig(ix - px);
      pushZig(iy - py);
      px = ix; py = iy;
    }
    return arr.length;
  };
  const meta = {};
  for (const [id, tr] of Object.entries(osmData.OSM_TRACKS)) {
    const entry = {};
    if (tr.pts) entry.p = pushArr(tr.pts, 10);
    if (tr.env) {
      entry.e = tr.env.map(f => {
        const ef = [f.kind, f.z];
        if (f.outer) ef.push('o', pushArr(f.outer, 1));
        if (f.line) ef.push('l', pushArr(f.line, 1));
        if (f.holes) ef.push('h', f.holes.map(h => pushArr(h, 1)));
        return ef;
      });
    }
    meta[id] = entry;
  }
  const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(metaBuf.length, 0);
  const raw = Buffer.concat([lenBuf, metaBuf, Buffer.from(bin)]);

  const code = `__m.osm_data = (() => {
  const u = __P.o;
  const ml = (u[0] | (u[1] << 8) | (u[2] << 16) | (u[3] << 24)) >>> 0;
  const meta = JSON.parse(new TextDecoder().decode(u.subarray(4, 4 + ml)));
  let p = 4 + ml;
  const rd = () => {
    let r = 0, sh = 1, b;
    do { b = u[p++]; r += (b & 127) * sh; sh *= 128; } while (b & 128);
    return (r % 2) ? -(r + 1) / 2 : r / 2;
  };
  const rdArr = (n, div) => {
    const out = new Array(n);
    let x = 0, y = 0;
    for (let i = 0; i < n; i++) { x += rd(); y += rd(); out[i] = [div === 1 ? x : x / div, div === 1 ? y : y / div]; }
    return out;
  };
  const OSM_TRACKS = {};
  for (const [id, tr] of Object.entries(meta)) {
    const o = {};
    if (tr.p !== undefined) o.pts = rdArr(tr.p, 10);
    if (tr.e !== undefined) {
      o.env = tr.e.map(ef => {
        const f = { kind: ef[0], z: ef[1] };
        for (let k = 2; k < ef.length; k += 2) {
          if (ef[k] === 'o') f.outer = rdArr(ef[k + 1], 1);
          else if (ef[k] === 'l') f.line = rdArr(ef[k + 1], 1);
          else if (ef[k] === 'h') f.holes = ef[k + 1].map(hn => rdArr(hn, 1));
        }
        return f;
      });
    }
    OSM_TRACKS[id] = o;
  }
  return { OSM_TRACKS };
})();`;
  return { code, raw };
}

const osmPack = packOsmData();

function bundleModule(name) {
  if (name === 'osm-data') {
    return { name, importedRefs: [], code: osmPack.code };
  }
  let src = readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8');
  const exports = [];
  const importedRefs = [];

  // Strip external three import (provided by outer module wrapper)
  src = src.replace(/^import\s+\*\s+as\s+THREE\s+from\s+['"]three['"];\s*$/gm, '');

  // Rewrite relative imports from './foo.js' -> const { ... } = __m.foo;
  src = src.replace(REL_IMPORT_RE, (_, names, mod) => {
    const syms = names.split(',').map(s => s.trim()).filter(Boolean).map(s => s.split(/\s+as\s+/)[0].trim());
    importedRefs.push({ mod: modId(mod), syms });
    const destruct = names.replace(/(\w+)\s+as\s+(\w+)/g, '$1: $2');
    return `const {${destruct}} = __m.${modId(mod)};`;
  });

  // Rewrite `export [async] function name(`
  src = src.replace(/^export\s+(async\s+)?function\s+(\w+)\s*\(/gm, (_, asy, fn) => {
    exports.push(fn);
    return `${asy || ''}function ${fn}(`;
  });

  // Rewrite `export const name =`
  src = src.replace(/^export\s+const\s+(\w+)\s*=/gm, (_, v) => {
    exports.push(v);
    return `const ${v} =`;
  });

  // Rewrite `export { a, b };` if any
  src = src.replace(/^export\s+\{([^}]+)\};\s*$/gm, (_, list) => {
    for (const item of list.split(',')) {
      const n = item.trim();
      if (n) exports.push(n.replace(/(\w+)\s+as\s+(\w+)/, '$2: $1'));
    }
    return '';
  });

  return {
    name,
    importedRefs,
    code: `__m.${modId(name)} = (() => {\n${src}\nreturn { ${exports.join(', ')} };\n})();`,
  };
}

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const audioPack = bundleAudioBanks();
const bundledMods = MODULES.map(bundleModule);
const innerBody = [
  "'use strict';",
  'const __m = {};',
  ...(audioPack.code ? [audioPack.code] : []),
  ...bundledMods.map(m => m.code),
].join('\n');

// Pack JS + binary OSM into ONE startup gzip stream (encoded once in safe Base85); keep audio lazy in its own single gzip+Base85 stream.
const jsBuf = Buffer.from(innerBody, 'utf8');
const jsLenBuf = Buffer.alloc(4);
jsLenBuf.writeUInt32LE(jsBuf.length, 0);
const startupGz = gzipSync(Buffer.concat([jsLenBuf, jsBuf, osmPack.raw]), { level: 9 });
const startupEnc = b85Encode(startupGz);
assert.ok(Buffer.from(b85Decode(startupEnc)).equals(startupGz), 'startup base85 round-trip failed');

// Verify syntax, exact JS + OSM + WAV round-trips, and every module import resolution
const nodeGunzip = async enc => {
  const buf = gunzipSync(b85Decode(enc));
  return {
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    text: async () => buf.toString('utf8'),
  };
};
const unpackedStartup = gunzipSync(b85Decode(startupEnc));
const unpackedJsLen = unpackedStartup.readUInt32LE(0);
const unpackedJs = unpackedStartup.subarray(4, 4 + unpackedJsLen).toString('utf8');
const unpackedOsm = new Uint8Array(unpackedStartup.subarray(4 + unpackedJsLen));
assert.equal(unpackedJs, innerBody, 'JS bundle round-trip failed');

const nodeP = { a: audioPack.encoded || '', o: unpackedOsm };
new Function('THREE', '__gunzip', '__P', unpackedJs);
const preMain = `${unpackedJs.split('__m.main =')[0]}return __m;`;
const loaded = await new Function('THREE', '__gunzip', '__P', `return (async () => {\n${preMain}\n})();`)({}, nodeGunzip, nodeP);
assert.deepStrictEqual(loaded.osm_data.OSM_TRACKS, osmData.OSM_TRACKS);
if (audioPack.code) await audioPack.verify(globalThis.__REDLINE_ENGINE_BANKS__);
for (const m of bundledMods) {
  for (const { mod, syms } of m.importedRefs) {
    assert.ok(loaded[mod], `${m.name} imports missing module '${mod}'`);
    for (const sym of syms) {
      assert.ok(sym in loaded[mod], `${m.name} imports missing symbol '${sym}' from module '${mod}'`);
    }
  }
}

const loader = [
  '<script type="module">',
  "import * as THREE from 'three';",
  '(async () => {',
  B85_DECODE_SRC,
  "const __gunzip = s => Promise.resolve(new Response(new Blob([__b85(s)]).stream().pipeThrough(new DecompressionStream('gzip'))));",
  `const __st = new Uint8Array(await (await __gunzip('${startupEnc}')).arrayBuffer());`,
  'const __jl = (__st[0] | (__st[1] << 8) | (__st[2] << 16) | (__st[3] << 24)) >>> 0;',
  'const __code = new TextDecoder().decode(__st.subarray(4, 4 + __jl));',
  `const __P = { a: '${audioPack.encoded || ''}', o: __st.subarray(4 + __jl) };`,
  "await new Function('THREE', '__gunzip', '__P', 'return (async()=>{' + __code + '})()')(THREE, __gunzip, __P);",
  '})();',
  '</script>',
].join('\n');

const out = html.replace('<script type="module" src="js/main.js"></script>', () => loader);
writeFileSync(new URL('../redline-standalone.html', import.meta.url), out, 'utf8');
const bytes = Buffer.byteLength(out, 'utf8');
console.log(`Built redline-standalone.html (${(bytes / 1024).toFixed(1)} KB, ${bytes} bytes)`);
