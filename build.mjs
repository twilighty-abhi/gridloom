// Build: bundle all modules + CSS into ONE self-contained HTML file.
//   node build.mjs                         -> dist/index.html (all modules, minified)
//   node build.mjs --out /tmp/x/index.html --modules render/viewport,ui/layers-panel --dev
// Modules listed in MODULES whose file does not exist yet are skipped with a warning.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const MODULES = [
  'render/viewport',
  'tools/draw', 'tools/shapes', 'tools/fill', 'tools/select', 'tools/text',
  'ui/toolbar', 'ui/optionsbar',
  'ui/color-panel', 'ui/palette-panel', 'ui/layers-panel', 'ui/timeline', 'ui/preview-panel',
  'io/project', 'io/export', 'io/samples',
  'features/craft', 'features/effects',
  'ui/menubar', 'ui/command-palette', 'ui/shortcuts',
];

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const out = path.resolve(arg('--out', path.join(ROOT, 'dist/index.html')));
const dev = args.includes('--dev');
const noGlass = args.includes('--no-glass');
const only = arg('--modules', null)?.split(',').map((s) => s.trim().replace(/\.js$/, '')).filter(Boolean);

const wanted = only || MODULES;
const present = wanted.filter((m) => {
  const ok = fs.existsSync(path.join(ROOT, 'src', m + '.js'));
  if (!ok) console.warn(`[build] skipping missing module ${m}`);
  return ok;
});

const entry = `
import * as core from './core/index.js';
import { bus, initPanels, setDoc, createDoc, setToastImpl } from './core/index.js';
${noGlass ? '' : "import { initGlass, glassToast } from './glass/bridge.tsx';"}
${present.map((m, i) => `import * as m${i} from './${m}.js';`).join('\n')}
const mods = [${present.map((m, i) => `['${m}', m${i}]`).join(', ')}];
window.__gridloom = core;
window.__gridloomModules = Object.fromEntries(mods);
window.__gridloomInitErrors = [];
setDoc(createDoc({ width: 32, height: 32 }));
initPanels();
for (const [name, m] of mods) {
  try { if (typeof m.init === 'function') m.init(); }
  catch (e) { console.error('[init] ' + name + ' failed', e); window.__gridloomInitErrors.push(name); }
}
bus.emit('app:ready');
${noGlass ? '' : `try { initGlass({ onRender: (cb) => { bus.on('pixels:changed', cb); bus.on('view:changed', cb); bus.on('frame:active', cb); bus.on('doc:changed', cb); } }); if (document.documentElement.dataset.glass === 'on') setToastImpl(glassToast); } catch (e) { console.error('[glass] init failed', e); }`}
requestAnimationFrame(() => document.getElementById('boot')?.classList.add('done'));
`;

const result = await esbuild.build({
  stdin: { contents: entry, resolveDir: path.join(ROOT, 'src'), sourcefile: 'entry.js', loader: 'js' },
  bundle: true, format: 'iife', target: ['es2022'], write: false,
  jsx: 'automatic', loader: { '.ts': 'ts', '.tsx': 'tsx' }, define: { 'process.env.NODE_ENV': '"production"' },
  minify: !dev, legalComments: 'eof', logLevel: 'warning',
});
let js = result.outputFiles[0].text;

let twCss = '';
if (!noGlass) {
  const { execFileSync } = await import('node:child_process');
  const tmp = path.join(ROOT, '.lab', `tw-${process.pid}.css`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  execFileSync(process.execPath, [path.join(ROOT, 'node_modules/@tailwindcss/cli/dist/index.mjs'), '-i', path.join(ROOT, 'src/glass/tailwind.css'), '-o', tmp, ...(dev ? [] : ['--minify'])], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });
  twCss = fs.readFileSync(tmp, 'utf8'); fs.rmSync(tmp, { force: true });
}
const cssDir = path.join(ROOT, 'styles');
const cssFiles = ['base.css', ...fs.readdirSync(cssDir).filter((f) => f.endsWith('.css') && f !== 'base.css').sort()];
let css = (twCss ? '/* tailwind (liquid glass kit) */\n' + twCss + '\n' : '') + cssFiles.map((f) => `/* ${f} */\n` + fs.readFileSync(path.join(cssDir, f), 'utf8')).join('\n');
if (!dev) css = (await esbuild.transform(css, { loader: 'css', minify: true })).code;

// Guard against "</script>" / "</style>" inside the inlined code
js = js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
css = css.replace(/<\/style/gi, '<\\/style');

const tpl = fs.readFileSync(path.join(ROOT, 'src/template.html'), 'utf8');
const html = tpl.replace('/*__CSS__*/', () => css).replace('/*__JS__*/', () => js);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log(`[build] ${path.relative(process.cwd(), out) || out}  ${(html.length / 1024).toFixed(1)} KB  modules: ${present.length}/${wanted.length}`);
