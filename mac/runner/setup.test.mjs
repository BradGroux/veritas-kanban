import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture } from './fixture.mjs';
import { profiles, providerCommand } from './providers.mjs';
import { setup } from './run.mjs';
test('setup checks tools independently without running them', async (t) => {
  const { repository } = fixture();
  const dir = await mkdtemp(join(tmpdir(), 'tools-'));
  t.after(() =>
    Promise.all([repository, dir].map((path) => rm(path, { force: true, recursive: true })))
  );
  const tool = (cmd) =>
    writeFile(join(dir, cmd), '#!/bin/sh\ntouch "' + join(repository, 'ran') + '"\n', {
      mode: 0o700,
    });
  const input = { repository, profile: 'codex-cli', test: 'node', operation: 'check' };
  const absent = await setup(input, dir, async () => {
    throw Error();
  });
  assert.equal(absent.agent, 'missing');
  assert.equal(absent.verification, 'missing');
  assert.equal(absent.scratch, 'unknown');
  await assert.rejects(setup({ ...input, title: 'private' }), /Invalid assignment/);
  await tool('node');
  assert.equal((await setup(input, dir)).agent, 'missing');
  for (const cmd of ['npm', 'python3', 'swift']) await tool(cmd);
  for (const profile of profiles) {
    const command = providerCommand(profile);
    if (!isAbsolute(command)) await tool(command);
    for (const test of ['node', 'npm', 'python', 'swift']) {
      const r = await setup({ ...input, profile, test }, dir, async () => ({
        bsize: 4096,
        bavail: 0,
      }));
      assert.equal(r.scratch, 'full');
      assert.equal(r.authentication, 'unknown');
      assert.match(r.revision, /^[a-f0-9]+$/);
      assert.equal(r.verification, 'available');
      if (!isAbsolute(command)) assert.equal(r.agent, 'available');
      assert.ok(!JSON.stringify(r).includes(repository));
    }
  }
  await writeFile(join(repository, 'dirty'), 'change');
  assert.match((await setup(input, dir)).problem, /unsaved/);
});
