import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareCatalog, compareTraces, validateTraces } from './compare.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = new URL('../../docs/v7/rust/reference/', import.meta.url);
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const [mode, ...args] = process.argv.slice(2);
const catalog = await json(new URL('catalog.json', directory));
const target = new URL('traces.json', directory);
const modules = ['server', 'network', 'worker', 'monitor', 'products', 'client'];

async function capture() {
  const result = [];
  for (const name of modules) {
    const adapter = await import('./' + name + '.mjs');
    const rows = await adapter.capture();
    validateTraces(rows, catalog);
    console.log(name, rows.length, 'traces');
    result.push(...rows);
  }
  validateTraces(result, catalog);
  return result;
}

if (mode === 'compare' && args.length === 2) {
  compareCatalog(catalog, await json(args[0]));
  const observed = await json(args[1]);
  validateTraces(observed, catalog);
  compareTraces(await json(target), observed);
} else if (mode === 'freeze' && !args.length) {
  execFileSync('git', ['diff', '--exit-code', catalog.revision, '--', 'standalone', 'mac'],
    { cwd: root, stdio: 'ignore' });
  const original = await capture();
  const repeat = await capture();
  compareTraces(original, repeat);
  await writeFile(target, JSON.stringify(original, null, 2) + '\n', { flag: 'wx' });
} else if (mode === 'capture' && args.length === 1) {
  const observed = await capture();
  await writeFile(args[0], JSON.stringify(observed, null, 2) + '\n', { flag: 'wx' });
} else {
  throw Error('Use freeze, capture OUTPUT, or compare CATALOG TRACES');
}
console.log('Reference', mode, 'passed');
