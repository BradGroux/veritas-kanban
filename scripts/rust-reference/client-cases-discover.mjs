// Registration probe. Run with Node permissions denying network, writes and subprocesses.
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const rows = [];
let fixture;
let activeProfile;
globalThis.veritasReferenceRegister = (kind, args) => {
  const callback = args.findLast(arg => typeof arg === 'function');
  const options = args.find(arg => arg && typeof arg === 'object') || {};
  const name = typeof args[0] === 'string' ? args[0] : callback?.name;
  if (!name || !callback) throw Error(`Cannot resolve the test registration in ${fixture}`);
  const stack = new Error().stack.split('\n');
  const site = stack.find(line => line.includes(fixture + ':'));
  const line = Number(/:(\d+):\d+\)?$/.exec(site)?.[1]);
  if (!line) throw Error(`Cannot locate ${name} in ${fixture}`);
  rows.push({ file: fixture, name, line, profile: activeProfile, skip: options.skip || kind === 'skip',
    todo: options.todo || kind === 'todo', only: options.only || kind === 'only' });
};

const shim = `const probe = (kind) => (...args) => globalThis.veritasReferenceRegister(kind, args);
export const test = probe('test');
test.test = test;
test.skip = probe('skip');
test.todo = probe('todo');
test.only = probe('only');
export const before = () => {}, after = () => {}, beforeEach = () => {}, afterEach = () => {};
Object.assign(test, { before, after, beforeEach, afterEach });
export default test;`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'node:test' && context.parentURL?.includes('/standalone/test/')) {
      return { url: 'data:text/javascript,' + encodeURIComponent(shim), shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const [profile, ...files] = process.argv.slice(2);
activeProfile = profile;
for (fixture of files) {
  await import(pathToFileURL(resolve(fixture)));
}
process.stdout.write(JSON.stringify(rows) + '\n');
