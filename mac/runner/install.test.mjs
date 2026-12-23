import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test('installer keeps a stable Node path and preserves the last action on failure', async (t) => {
  const home = await mkdtemp('/tmp/veritas-install-');
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  await mkdir(bin);
  await symlink(process.execPath, join(bin, 'node'));
  // Isolate the shell installer from the registry. Live acceptance uses real npm ci.
  await writeFile(join(bin, 'npm'), '#!/bin/bash\nexit "${TEST_NPM_EXIT:-0}"\n', { mode: 0o700 });
  const install = (settings = {}) =>
    spawnSync('/bin/bash', ['install.sh'], {
      cwd: import.meta.dirname,
      env: { HOME: home, PATH: bin + ':/usr/bin:/bin', ...settings },
      encoding: 'utf8',
    });
  const first = install();
  assert.equal(first.status, 0, first.stderr);
  const dir = join(home, 'Library/Application Scripts/io.digitalmeld.veritas.mac');
  const action = join(dir, 'veritas-run');
  const initial = await readFile(action, 'utf8');
  const files = await readdir(dir);
  assert.equal(initial.split('\n')[0], '#!' + join(bin, 'node'));
  assert.equal((await stat(action)).mode & 0o777, 0o700);
  for (const settings of [
    { TEST_NPM_EXIT: '1' },
    { VERITAS_OPENCLAW_CODEX_STATE: 'relative', VERITAS_OPENCLAW_CODEX_MODEL: 'openai/test' },
  ]) {
    assert.equal(install(settings).status, 1);
    assert.equal(await readFile(action, 'utf8'), initial);
    assert.deepEqual(await readdir(dir), files);
  }
});
