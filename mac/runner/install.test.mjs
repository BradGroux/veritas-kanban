import test from 'node:test';
import { createHash } from 'node:crypto';
import { checkInstalled, codexPairing, launcher } from './installed.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdtemp, mkdir, open, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test('installer keeps a stable Node path and preserves the last action on failure', async (t) => {
  const home = await mkdtemp('/tmp/veritas-install-');
  t.after(() => rm(home, { recursive: true, force: true }));
  // Simulate an unpacked source release, even when the developer ran npm ci.
  const source = join(home, 'source');
  await mkdir(source);
  for (const name of await readdir(import.meta.dirname)) {
    if (name.endsWith('.mjs') || ['install.sh', 'package.json', 'package-lock.json'].includes(name))
      await copyFile(join(import.meta.dirname, name), join(source, name));
  }
  const bin = join(home, 'bin');
  await mkdir(bin);
  await symlink(process.execPath, join(bin, 'node'));
  // Isolate the shell installer from the registry. Live acceptance uses real npm ci.
  await writeFile(join(bin, 'npm'), '#!/bin/bash\nexit "${TEST_NPM_EXIT:-0}"\n', { mode: 0o700 });
  const install = (settings = {}) =>
    spawnSync('/bin/bash', ['install.sh'], {
      cwd: source,
      env: { HOME: home, PATH: bin + ':/usr/bin:/bin', ...settings },
      encoding: 'utf8',
    });
  const first = install();
  assert.equal(first.status, 0, first.stderr);
  const dir = join(home, 'Library/Application Scripts/io.digitalmeld.veritas.mac');
  const action = join(dir, 'veritas-run');
  async function readAction() {
    const handle = await open(action, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      assert(info.isFile());
      assert.equal(info.mode & 0o777, 0o700);
      return await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  }
  const initial = await readAction();
  const files = await readdir(dir);
  assert.equal(initial.split('\n')[0], '#!' + join(bin, 'node'));
  for (const settings of [
    { TEST_NPM_EXIT: '1' },
    { VERITAS_OPENCLAW_CODEX_STATE: 'relative', VERITAS_OPENCLAW_CODEX_MODEL: 'openai/test' },
  ]) {
    assert.equal(install(settings).status, 1);
    assert.equal(await readAction(), initial);
    assert.deepEqual(await readdir(dir), files);
  }

  assert.equal(checkInstalled(home), action);
  assert.throws(() => checkInstalled(home, true), /missing or different/);
  const rehearsal = join(dir, 'veritas-run-rehearsal');
  await writeFile(rehearsal, initial, { mode: 0o700 });
  assert.equal(checkInstalled(home, true), rehearsal);
  await rm(rehearsal);
  const checker = join(home, 'check.mjs');
  await symlink(join(import.meta.dirname, 'installed.mjs'), checker);
  const check = () => spawnSync(process.execPath, [checker], {
    env: { HOME: home }, encoding: 'utf8',
  });
  assert.match(check().stdout, /sources match this checkout/);
  const runner = join(dir, files.find((name) => name.startsWith('runner.')));
  for (const file of ['run.mjs', 'providers.mjs', 'checkout-tools.mjs', 'confine.mjs', 'fixture.mjs', 'package.json', 'package-lock.json']) {
    const path = join(runner, file);
    const original = await readFile(path);
    await writeFile(path, 'stale');
    assert.throws(() => checkInstalled(home), /different from this checkout/);
    await writeFile(path, original);
  }
  await writeFile(action, initial + 'process.exit(0);');
  assert.equal(check().status, 1);
  assert.throws(() => checkInstalled(home), /different from this checkout/);
  assert.equal(install().status, 1);
  assert.equal(await readAction(), initial + 'process.exit(0);');
  assert.equal(install({
    VERITAS_OPENCLAW_CODEX_STATE: join(home, 'test state'),
    VERITAS_OPENCLAW_CODEX_MODEL: 'openai/test',
    PRIVATE_SETTING: 'not-for-launcher',
  }).status, 0);
  assert.doesNotMatch(await readAction(), /not-for-launcher/);
  await rm(runner, { recursive: true });
  assert.equal(checkInstalled(home), action);
  const existing = (await readAction()).split('\n')[1];
  assert.match(existing, /openai\/test/);
  const hook = join(home, '.gitconfig');
  await writeFile(hook, 'unchanged');
  assert.equal(install().status, 0);
  assert.equal((await readAction()).split('\n')[1], existing);
  assert.equal(install({VERITAS_RESET_OPENCLAW:'1'}).status, 0);
  assert.equal(install().status, 0);
  assert.equal((await readAction()).split('\n')[1], initial.split('\n')[1]);
  assert.equal(await readFile(hook, 'utf8'), 'unchanged');
  await rm(join(bin, 'node'));
  assert.throws(() => checkInstalled(home), /Check Node/);
});

test('signed rehearsal reports the selected SDK, external CLI and both manifests offline', async (t) => {
  const home = await mkdtemp('/tmp/veritas-pairing-');
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, 'Library/Application Scripts/io.digitalmeld.veritas.mac');
  const folder = 'runner.selected';
  const runner = join(dir, folder);
  const sdk = join(runner, 'node_modules/@openai/codex-sdk');
  await mkdir(join(sdk, 'dist'), { recursive: true });
  const node = join(home, 'node');
  const cli = join(home, 'codex');
  await writeFile(node, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  await writeFile(cli, '#!/bin/sh\n[ "$*" = "--version" ] || exit 1\necho codex-cli 1.2.3\n', { mode: 0o700 });
  await writeFile(join(dir, 'veritas-run-rehearsal'), launcher(node, folder, {}), { mode: 0o700 });
  for (const file of ['run.mjs', 'providers.mjs', 'checkout-tools.mjs', 'confine.mjs', 'fixture.mjs', 'package.json', 'package-lock.json'])
    await copyFile(join(import.meta.dirname, file), join(runner, file));
  const name = '@openai/codex-sdk';
  const version = JSON.parse(await readFile(join(runner, 'package.json'))).dependencies[name];
  const metadata = { name, version, exports: { '.': { import: './dist/index.js' } } };
  const manifest = join(sdk, 'package.json');
  await writeFile(manifest, JSON.stringify(metadata));
  const entry = join(sdk, 'dist/index.js');
  await writeFile(entry, 'throw Error("Never import the installed SDK");');
  const hash = async file => createHash('sha256').update(await readFile(join(import.meta.dirname, file))).digest('hex');
  assert.deepEqual(codexPairing(home, true), {
    sdk: version, cli: '1.2.3', packageSha256: await hash('package.json'), lockSha256: await hash('package-lock.json'),
  });
  await writeFile(cli, '#!/bin/sh\necho private-diagnostic\n');
  assert.throws(() => codexPairing(home, true), { message: 'Cannot confirm the Codex CLI version for the installed action.' });
  await writeFile(manifest, JSON.stringify({ ...metadata, version: '0.0.1' }));
  assert.throws(() => codexPairing(home, true), /differs from the lock/);
  await writeFile(manifest, JSON.stringify(metadata));
  await rm(entry);
  assert.throws(() => codexPairing(home, true), /ENOENT/);
});
