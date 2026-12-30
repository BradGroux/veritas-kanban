import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function launcher(node, folder, environment) {
  const settings = {
    VERITAS_OPENCLAW_CODEX_STATE: environment.VERITAS_OPENCLAW_CODEX_STATE,
    VERITAS_OPENCLAW_CODEX_MODEL: environment.VERITAS_OPENCLAW_CODEX_MODEL,
  };
  return [
    '#!' + node,
    'Object.assign(process.env,' + JSON.stringify(settings) + ');',
    'import("./' + folder + '/run.mjs").then(m=>m.main());',
    '',
  ].join('\n');
}

function readRegular(file, encoding) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw Error();
    return readFileSync(fd, encoding);
  } finally {
    closeSync(fd);
  }
}

function readLauncher(action) {
  const contents = readRegular(action, 'utf8');
  const [first, second, third] = contents.split('\n');
  const node = /^#!(\/[^\s:]+)$/.exec(first)?.[1];
  const folder = /^import\("\.\/(runner\.[a-zA-Z0-9]+)\//.exec(third)?.[1];
  const settings = JSON.parse(/^Object\.assign\(process\.env,(.*)\);$/.exec(second)?.[1]);
  if (!node || !folder || contents !== launcher(node, folder, settings)) throw Error();
  return { node, folder, settings };
}

export function repairSettings(action, env) {
  if (env.VERITAS_RESET_OPENCLAW === '1') return {};
  if (env.VERITAS_OPENCLAW_CODEX_STATE !== undefined ||
      env.VERITAS_OPENCLAW_CODEX_MODEL !== undefined) return env;
  try {
    return readLauncher(action).settings;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw Error('Cannot verify the old action. Supply both OpenClaw settings or set VERITAS_RESET_OPENCLAW=1 to replace it without them.');
  }
}

// Compare the files the launcher actually selects. Older runner.* directories
// may coexist after an update. Never import an installed module to inspect it.
export function checkInstalled(home = process.env.VERITAS_TEST_ACTION_HOME || homedir(), isolated = false) {
  const dir = join(home, 'Library/Application Scripts/io.digitalmeld.veritas.mac');
  const action = join(dir, isolated ? 'veritas-run-rehearsal' : 'veritas-run');
  try {
    accessSync(action, constants.X_OK);
    const { node, folder } = readLauncher(action);
    if (!statSync(node).isFile()) throw Error();
    accessSync(node, constants.X_OK);
    if (!lstatSync(join(dir, folder)).isDirectory()) throw Error();
    for (const file of ['run.mjs', 'providers.mjs', 'checkout-tools.mjs', 'fixture.mjs', 'package.json', 'package-lock.json']) {
      const copy = join(dir, folder, file);
      const source = readFileSync(new URL(file, import.meta.url));
      if (!readRegular(copy).equals(source)) throw Error();
    }
    return action;
  } catch {
    throw Error(
      'Installed Mac action missing or different from this checkout. Check Node and rerun bash mac/runner/install.sh.'
    );
  }
}

if (process.argv[1] && process.argv[1] !== '-' && realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    checkInstalled();
    console.log('Installed Mac action sources match this checkout.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
