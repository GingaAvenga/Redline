import { readFileSync, writeFileSync } from 'node:fs';

const MODULES = ['data', 'osm-data', 'tracks', 'geometry', 'flavor', 'skills', 'economy', 'season', 'sim', 'render-env', 'render-art', 'render', 'main'];
const modId = s => s.replace(/-/g, '_');

function bundleModule(name) {
  let src = readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8');
  const exports = [];

  // Rewrite relative imports from './foo.js' -> const { ... } = __m.foo;
  src = src.replace(/^import\s+\{([^}]+)\}\s+from\s+['"]\.\/([\w-]+)\.js['"];\s*$/gm, (_, names, mod) => {
    return `const {${names}} = __m.${modId(mod)};`;
  });

  // Rewrite `export function name(`
  src = src.replace(/^export\s+function\s+(\w+)\s*\(/gm, (_, fn) => {
    exports.push(fn);
    return `function ${fn}(`;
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
      if (n) exports.push(n);
    }
    return '';
  });

  return `__m.${modId(name)} = (() => {\n${src}\nreturn { ${exports.join(', ')} };\n})();`;
}

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const body = [
  "'use strict';",
  'const __m = {};',
  ...MODULES.map(bundleModule),
].join('\n');
new Function(body);
new Function(body.split('__m.main =')[0])();
const bundled = `<script>\n${body}\n</script>`;

const out = html.replace('<script type="module" src="js/main.js"></script>', () => bundled);
writeFileSync(new URL('../redline-standalone.html', import.meta.url), out, 'utf8');
console.log(`Built redline-standalone.html (${(out.length / 1024).toFixed(1)} KB)`);
