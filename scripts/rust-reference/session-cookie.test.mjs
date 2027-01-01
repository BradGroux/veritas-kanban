// Exercise the original link client's private file loader without sending a request.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('session files bind both scoped cookie formats to the declared workspace', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'vk-session-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'session');
  const original = { ...process.env };
  t.after(() => { process.env = original; });
  delete process.env.VERITAS_TEAM_HOST;
  process.env.PORT = '7030';
  process.env.VERITAS_LINK_SESSION = file;
  const { load } = await import('../../standalone/link-client.js');
  const workspace = randomUUID();
  const compact = workspace.replaceAll('-', '');
  const actor = randomUUID();
  const save = async (name, target = workspace, token = 'x'.repeat(43)) =>
    writeFile(file, JSON.stringify({
      workspace: target, actor, origin: 'http://127.0.0.1:7030', cookie: name + '=' + token,
    }), { mode: 0o600 });
  for (const name of ['vk7', 'vk7_' + workspace, 'vk7_preview_' + compact]) {
    await save(name);
    assert.equal((await load()).workspace, workspace);
    if (name !== 'vk7') {
      await save(name, randomUUID());
      await assert.rejects(load);
    }
    await save(name, workspace, 'x'.repeat(42));
    await assert.rejects(load);
  }
  for (const name of ['vk7_' + compact, 'vk7_preview_' + workspace, 'vk7_preview_' + compact + '0']) {
    await save(name);
    await assert.rejects(load);
  }
});
