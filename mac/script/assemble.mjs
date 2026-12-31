import "./design-tokens.mjs";
// Bundle modules once at build time. Preserve the client's classic-script globals.
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const dir = resolve('../standalone/public');
const bridge = resolve('../crates/veritas-api/personal');
const library = resolve('../crates/veritas-api/library');
const accessibility = resolve('../crates/veritas-api/accessibility');
const changed = new Map();
const read = (file) => changed.get(file) ?? readFileSync(resolve(dir, file), 'utf8');
// Apply the same layers as the native server before copying classic scripts
// and bundling imported modules.
function overlay(root, approved) {
  const rules = JSON.parse(readFileSync(join(root, 'overrides.json'), 'utf8'));
  for (const [file, replacements] of Object.entries(rules)) {
    if (!approved.includes(file)) throw Error('Unexpected offline asset ' + file);
    let source = read(file);
    for (const [needle, replacement] of replacements) {
      if (typeof needle !== 'string' || typeof replacement !== 'string'
        || !needle || source.indexOf(needle) < 0 || source.indexOf(needle) !== source.lastIndexOf(needle)) {
        throw Error('Review the shared offline editor hook in ' + file);
      }
      source = source.replace(needle, () => replacement);
    }
    changed.set(file, source);
  }
}
overlay(bridge, ['personal.js', 'portable.js', 'automation-editor.js']);
overlay(library, ['app.js', 'automation-editor.js', 'library.js', 'sops.js']);
overlay(accessibility, ['app.js']);
changed.set('library.js', read('library.js') + readFileSync(join(library, 'editors.js'), 'utf8'));
changed.set('style.css', read('style.css') + readFileSync(join(library, 'editors.css'), 'utf8'));
const entry = read('index.html');
const names = [];
const shell = entry.split('\n').filter((line) => {
  const tag = /^<script src="([a-z0-9-]+\.js)"><\/script>$/.exec(line.trim());
  if (!tag) return true;
  names.push(tag[1]);
  return false;
}).join('\n');
if (!names.length) throw Error('Missing web entry scripts');
const sources = names.map(read);
// app.js is loaded by the session bootstrap. Resolve its imports before quoting it.
const modules = new Set();
const bundleImports = (source) =>
  source.replace(/\bimport\(\s*(['"])(\.\/[^'"]+)\1\s*\)/g, (_, quote, path) => {
    modules.add(path);
    return 'window.vkModules[' + JSON.stringify(path) + ']()';
  });
const appSource = bundleImports(read('app.js'));
for (const [index, source] of sources.entries()) sources[index] = bundleImports(source);
// Include the offline recording store and receipt schema in signed rehearsals.
modules.add('./recording-store.js');
modules.add('./migration-receipts.js');
const input =
  'window.vkModules={' +
  [...modules].map((m) => JSON.stringify(m) + ':()=>import(' + JSON.stringify(m) + ')').join(',') +
  '};';
const stage = mkdtempSync(join(tmpdir(), 'veritas-mac-web-'));
let loader;
try {
  cpSync(dir, stage, { recursive: true });
  symlinkSync(resolve(dir, '../node_modules'), join(stage, 'node_modules'));
  for (const [file, source] of changed) writeFileSync(join(stage, file), source);
  cpSync(join(bridge, 'personal-core.js'), join(stage, 'personal-core.js'));
  loader = execFileSync(
    process.env.ESBUILD || 'esbuild',
    [
      '--bundle', '--format=iife', '--platform=browser',
      // PptxGenJS includes guarded Node-only imports. Keep its browser branch
      // active in WebKit without bundling filesystem or network polyfills.
      '--define:process=undefined', '--external:node:fs', '--external:node:https',
    ],
    { cwd: stage, input, encoding: 'utf8', maxBuffer: 8e6 }
  );
} finally {
  rmSync(stage, { recursive: true, force: true });
}
const img = (name) =>
  'data:image/png;base64,' + readFileSync(resolve(dir, name)).toString('base64');
const script = (s) =>
  '<script nonce="vk-build">' + s.replaceAll(/<\/script/gi, '<\\/script') + '</script>';
const session = sources.at(-1);
const boot = session.slice(
  session.indexOf('const script = document.createElement("script");'),
  session.indexOf('document.body.append(script);')
);
if (!boot || !boot.includes('app.js')) throw Error('Review client bootstrap before packaging');
sources[sources.length - 1] = session
  .replace(
    boot,
    'const script = document.createElement("script"); script.nonce="vk-build"; script.textContent=' +
      JSON.stringify(appSource) +
      ';\n'
  )
  .replace(
    'Opened from this browser’s offline copy.',
    'This Mac can open your personal board offline.'
  );
const policy =
  "default-src 'none'; script-src 'nonce-vk-build'; style-src 'unsafe-inline'; img-src data: blob:; media-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
const page = shell
  .replace('<html', '<html data-personal-offline')
  .replace(
    '<meta charset="utf-8" />',
    '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy + '">'
  )
  .replace(
    '<link rel="stylesheet" href="style.css" />',
    () => '<style>' + read('style.css') + '</style>'
  )
  .replace('favicon.png', img('favicon.png'))
  .replace(
    '</body>',
    () =>
      script(loader) +
      sources
        .map((s) =>
          script(
            s.replaceAll('veritas.png', img('veritas.png'))
          )
        )
        .join('\n') +
      '</body>'
  );
if (
  !page.includes(policy) ||
  !page.includes('data-personal-offline') ||
  /<script src=|<link rel="stylesheet"/.test(page)
) {
  throw Error('Offline policy or bundle missing. Review the web entry point.');
}
writeFileSync(process.argv[2], page);
