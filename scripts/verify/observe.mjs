// Loaded only by the optional verifier, in isolated test workers. Do not record
// URLs, headers, request data or file contents. The parent filters tracked paths.
import fs from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { basename, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const entry = basename(process.argv[1] || '');
const output = process.env.VK_TEST_OBSERVE;
if (output && entry.endsWith('.test.js')) {
  const seen = new Set();
  function note(input) {
    if (input instanceof URL && input.protocol === 'file:') input = fileURLToPath(input);
    if (typeof input !== 'string') return;
    const name = relative(root, resolve(input)).split(sep).join('/');
    if (!name.startsWith('../') && !name.includes('node_modules/') && !name.startsWith('.git/'))
      seen.add(name);
  }
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      if (url.startsWith('file:')) note(new URL(url));
      return loaded;
    },
  });
  for (const [api, method] of [
    [fs, 'readFileSync'],
    [fs, 'readFile'],
    [fs.promises, 'readFile'],
    [fs, 'createReadStream'],
  ]) {
    const read = api[method];
    api[method] = function (input, ...rest) {
      note(input);
      return Reflect.apply(read, this, [input, ...rest]);
    };
  }
  syncBuiltinESMExports();
  // An explicit test fixture hook keeps this out of product and CLI processes.
  process.on('veritas:test-input', note);
  process.once('exit', () =>
    fs.writeFileSync(resolve(output, entry + '.json'), JSON.stringify([...seen]))
  );
}
