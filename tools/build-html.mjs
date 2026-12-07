import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import * as osmData from '../js/osm-data.js';

const modId = s => s.replace(/-/g, '_');
const REL_IMPORT_RE = /^import\s+\{([^}]+)\}\s+from\s+['"]\.\/([\w-]+)\.js['"];\s*$/gm;
const REL_REEXPORT_RE = /^export\s+\{([^}]+)\}\s+from\s+['"]\.\/([\w-]+)\.js['"];\s*$/gm;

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
    for (const re of [REL_IMPORT_RE, REL_REEXPORT_RE]) {
      re.lastIndex = 0;
      for (const m of src.matchAll(re)) deps.push(m[2]);
    }
    for (const dep of deps) visit(dep, [...stack, name]);
    state.set(name, 2);
    order.push(name);
  }
  visit(entry, []);
  return order;
}

const MODULES = resolveModules('main');

function bundleAudioBanks() {
  const manifestUrl = new URL('../assets/audio/manifest.json', import.meta.url);
  if (!existsSync(manifestUrl)) return '';
  const rawManifest = JSON.parse(readFileSync(manifestUrl, 'utf8'));
  const slimFamilies = {};
  const chunks = [];
  const index = {};
  let offset = 0;

  for (const [famId, fam] of Object.entries(rawManifest.families || {})) {
    const zones = [];
    for (const z of fam.zones || []) {
      zones.push({ rpm: z.rpm, off: z.off, on: z.on });
      for (const rel of [z.off, z.on]) {
        if (!rel || index[rel]) continue;
        const wav = readFileSync(new URL(`../assets/audio/${rel}`, import.meta.url));
        index[rel] = [offset, wav.length];
        chunks.push(wav);
        offset += wav.length;
      }
    }
    slimFamilies[famId] = { tiers: fam.tiers || [], zones };
  }

  const b64 = gzipSync(Buffer.concat(chunks), { level: 9 }).toString('base64');
  const slimManifest = { version: rawManifest.version || 1, sampleRate: rawManifest.sampleRate || 24000, families: slimFamilies };
  return `globalThis.__REDLINE_ENGINE_BANKS__ = (() => {\n  const manifest = ${JSON.stringify(slimManifest)};\n  const index = ${JSON.stringify(index)};\n  let bufP = null;\n  const loadBuf = () => (bufP ||= (async () => {\n    const s = atob('${b64}'), u = new Uint8Array(s.length);\n    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);\n    return new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();\n  })());\n  return {\n    manifest,\n    async getWavBuffer(rel) {\n      const e = index[rel];\n      if (!e) return null;\n      return (await loadBuf()).slice(e[0], e[0] + e[1]);\n    },\n  };\n})();`;
}

function bundleModule(name) {
  if (name === 'osm-data') {
    // Gzip static OSM data to keep standalone HTML well under 2 MiB (requires DecompressionStream).
    const b64 = gzipSync(JSON.stringify(osmData), { level: 9 }).toString('base64');
    return {
      name,
      importedRefs: [],
      code: `__m.osm_data = await (async () => {\n  const s = atob('${b64}'), u = new Uint8Array(s.length);\n  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);\n  return JSON.parse(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).text());\n})();`,
    };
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

  // Rewrite `export { a, b } from './foo.js';`
  src = src.replace(REL_REEXPORT_RE, (_, names, mod) => {
    const pairs = names.split(',').map(s => s.trim()).filter(Boolean).map(s => s.split(/\s+as\s+/).map(p => p.trim()));
    importedRefs.push({ mod: modId(mod), syms: pairs.map(p => p[0]) });
    const lines = pairs.map(([orig, alias]) => {
      const out = alias || orig;
      exports.push(out);
      return `const ${out} = __m.${modId(mod)}.${orig};`;
    });
    return lines.join('\n');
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
const audioChunk = bundleAudioBanks();
const bundledMods = MODULES.map(bundleModule);
const body = [
  '(async () => {',
  "'use strict';",
  'const __m = {};',
  ...(audioChunk ? [audioChunk] : []),
  ...bundledMods.map(m => m.code),
  '})();',
].join('\n');

new Function('THREE', body);
const preMain = `${body.split('__m.main =')[0]}return __m;\n})();`;
const loaded = await new Function('THREE', `return ${preMain}`)({});
assert.deepStrictEqual(loaded.osm_data.OSM_TRACKS, osmData.OSM_TRACKS);
// Verify every import in every bundled module resolves to an exported symbol
for (const m of bundledMods) {
  for (const { mod, syms } of m.importedRefs) {
    assert.ok(loaded[mod], `${m.name} imports missing module '${mod}'`);
    for (const sym of syms) {
      assert.ok(sym in loaded[mod], `${m.name} imports missing symbol '${sym}' from module '${mod}'`);
    }
  }
}

const bundled = `<script type="module">\nimport * as THREE from 'three';\n${body}\n</script>`;
const out = html.replace('<script type="module" src="js/main.js"></script>', () => bundled);
writeFileSync(new URL('../redline-standalone.html', import.meta.url), out, 'utf8');
const bytes = Buffer.byteLength(out, 'utf8');
console.log(`Built redline-standalone.html (${(bytes / 1024).toFixed(1)} KB, ${bytes} bytes)`);
