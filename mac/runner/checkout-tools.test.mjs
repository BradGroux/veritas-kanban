import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, symlink, link, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('Buzz checkout tools negotiate stdio, edit text and preserve unrelated data', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'checkout-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, 'work');
  await mkdir(cwd);
  await mkdir(join(cwd, 'src'));
  await mkdir(join(cwd, '.git'));
  await writeFile(join(cwd, 'src/main.js'), 'longer original');
  await writeFile(join(root, 'private'), 'unchanged');
  await symlink(root, join(cwd, 'external'));
  await symlink('../private', join(cwd, 'alias'));
  await link(join(root, 'private'), join(cwd, 'dup'));
  await writeFile(join(cwd, 'binary'), Buffer.from([0, 1, 2]));
  const call = (name, path, content) => ({
    method: 'tools/call',
    params: { name, arguments: { path, content } },
  });
  const sequence = [
    { method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'tools/list' },
    call('list_files'),
    call('read_file', 'src/main.js'),
    call('write_file', 'src/main.js', '✓'),
    call('read_file', 'src/main.js'),
    call('write_file', 'added.txt', 'new'),
    ...[
      '../private',
      join(root, 'private'),
      '.git/config',
      '.GiT/config',
      'external/private',
      'dup',
      'alias',
      'binary',
    ].flatMap((p) => [call('read_file', p), call('write_file', p, 'modified')]),
    call('write_file', 'large', 'x'.repeat(524289)),
    call('shell', 'src/main.js'),
  ];
  const input =
    sequence.map((m, id) => JSON.stringify({ jsonrpc: '2.0', id, ...m })).join('\n') + '\n';
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'checkout-tools.mjs'), cwd],
    { cwd, encoding: 'utf8', input }
  );
  assert.equal(result.status, 0, result.stderr);
  const replies = result.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    replies.map((r) => r.id),
    sequence.map((_, i) => i)
  );
  const results = replies.map((r) => r.result);
  assert.equal(results[0].protocolVersion, '2025-06-18');
  assert.deepEqual(
    results[1].tools.map((t) => t.name),
    ['list_files', 'read_file', 'write_file']
  );
  assert.doesNotMatch(results[2].content[0].text, /external|alias|\.git/);
  assert.equal(results[3].content[0].text, 'longer original');
  assert.equal(results[5].content[0].text, '✓');
  assert.equal(await readFile(join(cwd, 'added.txt'), 'utf8'), 'new');
  for (const r of results.slice(7)) assert.equal(r.isError, true);
  assert.equal(await readFile(join(root, 'private'), 'utf8'), 'unchanged');
});
