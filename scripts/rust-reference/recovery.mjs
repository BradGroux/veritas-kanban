// Native operator recovery from a live, disposable two-user workspace.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { readFile, readdir, mkdir, writeFile, access } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';
import { credentials, start } from '../../standalone/test/support.js';
import { client } from '../../standalone/test/round-client.js';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary));
process.env.VERITAS_TEST_NATIVE = binary;
const host = await start();
const run = (dir, ...args) =>
  JSON.parse(
    execFileSync(binary, args, {
      encoding: 'utf8',
      env: { VERITAS_DATA: dir, PATH: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  );
const sha = (s) => createHash('sha256').update(s).digest('hex');
const file = join(host.dir, 'original.vknative');
const dest = join(host.dir, 'clean');
let child;
try {
  const owner = client(host),
    member = client(host);
  const setup = await owner('setup', credentials);
  const invite = await owner('invite', { label: 'Guest' });
  const guest = { ...credentials, name: 'Reader', username: 'reader', code: invite.code };
  const joined = await member('join', guest);
  await owner('role', { id: joined.actor, role: 'admin' });
  const pending = await owner('invite', { label: 'Outstanding' });
  const state = await owner('state');
  const task = {
    id: 1,
    title: 'Rehearsal',
    p: 0,
    s: 0,
    bin: '',
    date: '',
    owner: 1,
    reviewer: 0,
    type: 0,
    minutes: 0,
    events: [],
    checks: [],
    sources: [{ name: 'sample.bin', bytes: 'AP+A' }],
  };
  const mutation = crypto.randomUUID();
  const saved = await owner('save', {
    ...state,
    mutation,
    name: credentials.name,
    data: {
      ...state.prefs,
      projects: ['Private'],
      types: ['Task'],
      messages: [],
      templates: [],
      tasks: [task],
      draft: 'My private text',
    },
  });
  await member('backups', {}, 403);
  const status = await owner('backups', { verify: true });
  assert.equal(status.error, false);
  assert.equal(status.restoredAt, null);
  const daily = join(host.dir, 'automatic-backups', status.last + '.vknative');
  const info = run(host.dir, 'backup', file);
  assert.equal(info.sha256, run(host.dir, 'verify', daily).sha256);
  const absent = join(host.dir, 'unused');
  assert.deepEqual(run(absent, 'verify', file), info);
  await assert.rejects(access(absent));
  const raw = await readFile(file, 'utf8');
  for (const item of [
    credentials.password,
    setup.recovery,
    invite.code,
    joined.recovery,
    pending.code,
  ]) {
    assert.equal(typeof item, 'string');
    assert.ok(!raw.includes(item) && !raw.includes(sha(item)));
  }
  assert.ok(raw.includes('My private text'));
  assert.ok(!JSON.stringify(info).includes('My private text'));
  assert.throws(() => run(host.dir, 'backup', file));
  assert.throws(() => run(host.dir, 'restore', file, host.dir));
  const report = run(absent, 'restore', file, dest);
  assert.equal(report.locked, 2);
  assert.equal(report.owner, credentials.username);
  assert.equal(report.revision, saved.revision);
  const interrupted = join(host.dir, 'interrupted');
  await mkdir(interrupted, { mode: 0o700 });
  await writeFile(join(interrupted, '.restoring'), 'stop', { mode: 0o600 });
  assert.throws(() =>
    execFileSync(binary, ['serve', '--task-preview', '--port', '0', '--data', interrupted], {
      timeout: 3000,
      stdio: 'ignore',
    })
  );
  assert.deepEqual(await readdir(interrupted), ['.restoring']);
  const { keyFile } = run(dest, 'reset', report.owner);
  const code = (await readFile(keyFile, 'utf8')).trim();
  child = spawn(binary, ['serve', '--task-preview', '--port', '0', '--data', dest], {
    env: { PATH: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: child.stdout });
  const [line] = await once(lines, 'line');
  const url = line.match(/^VERITAS listening at (http:\/\/127\.0\.0\.1:\d+)$/)?.[1];
  assert.ok(url);
  const recovered = client({ url });
  await recovered('login', credentials, 403);
  await recovered('login', guest, 403);
  await recovered('recover', { ...credentials, code: setup.recovery }, 403);
  await recovered('join', { ...credentials, username: 'unused', code: pending.code }, 403);
  await recovered('recover', { ...credentials, code });
  const after = await recovered('state');
  assert.equal(after.actor, state.actor);
  assert.equal(after.accounts[1].role, 'viewer');
  assert.equal(after.prefs.draft, 'My private text');
  assert.deepEqual(after.shared, (await owner('state')).shared);
  assert.equal(after.workspace, state.workspace);
  assert.deepEqual(await recovered('migration-receipt', { workspace: after.workspace, mutation }), {
    receipt: { revision: saved.revision },
  });
  const restored = await recovered('backups', { verify: true });
  assert.ok(restored.restoredAt > 0 && !restored.error);
  assert.equal(await readFile(file, 'utf8'), raw);
  console.log(
    JSON.stringify({
      locked: report.locked,
      files: info.inventory.attachments.files,
      history: info.inventory.historyEntries,
      role: after.accounts[1].role,
      receipt: true,
    })
  );
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill();
    await once(child, 'exit');
  }
  await host.close();
}
