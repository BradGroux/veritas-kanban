// Run the documented zsh recipe against an isolated owner and local model.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, readFile, stat, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { credentials, start } from '../../standalone/test/support.js';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary));
process.env.VERITAS_TEST_NATIVE = binary;
const page = await readFile(new URL('../../docs/API-WORKFLOWS.md', import.meta.url), 'utf8');
const guide = await readFile(new URL('../../docs/CLI-GUIDE.md', import.meta.url), 'utf8');
const login = guide.split('## Start in a private session')[1].split('```zsh')[1].split('```')[0];
const edits = guide.split('## Read and edit a task')[1].split('\n## ')[0];
const [readTask, editTask] = Array.from(edits.matchAll(/```sh\n([\s\S]*?)```/g), (m) => m[1]);
const section = page.split('### Follow a queued request with vk')[1].split('\n## ')[0];
const blocks = Array.from(section.matchAll(/```sh\n([\s\S]*?)```/g), (m) => m[1]);
assert.equal(blocks.length, 2);
const calls = [];
const model = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  calls.push(JSON.parse(Buffer.concat(chunks)));
  res
    .writeHead(200, { 'Content-Type': 'application/json' })
    .end(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Fixture reply' } }] })
    );
});
model.listen(0, '127.0.0.1');
await once(model, 'listening');
let host;
try {
  host = await start({
    PATH: '',
    VERITAS_NATIVE_LOOPBACK_CHAT: '1',
    VERITAS_HARNESS_URL: 'http://127.0.0.1:' + model.address().port + '/v1/chat/completions',
    VERITAS_HARNESS_NAME: 'fixture',
  });
  const bin = join(host.dir, 'target/debug');
  await mkdir(bin, { recursive: true });
  // The checkout path in the guide must resolve to the supplied binary even when it was renamed.
  await symlink(binary, join(bin, 'vk'));
  const env = {
    PORT: new URL(host.url).port,
    VERITAS_LINK_SESSION: join(host.dir, 'client'),
    PATH: bin + ':/usr/bin:/bin',
    HOME: host.dir,
    TMPDIR: host.dir,
  };
  execFileSync(binary, ['api', 'setup', '--stdin'], { env, input: JSON.stringify(credentials) });
  const shell = async (script) =>
    (
      await promisify(execFile)('/bin/zsh', ['-f', '-ec', script], {
        cwd: host.dir,
        env,
        timeout: 15000,
      })
    ).stdout;
  const state = JSON.parse(await shell('vk api state'));
  execFileSync(binary, ['api', 'save', '--stdin'], {
    env,
    input: JSON.stringify({
      name: credentials.name,
      mutation: crypto.randomUUID(),
      revision: state.revision,
      version: state.version,
      data: {
        ...state.prefs,
        projects: ['Project'],
        types: ['Engineering'],
        templates: [],
        messages: [],
        tasks: [],
      },
    }),
  });
  await shell('vk logout');
  const signedIn = execFileSync(
    '/bin/zsh',
    ['-f', '-ec', login + '\nprint -r -- "$VERITAS_LINK_SESSION"'],
    {
      cwd: host.dir,
      env: { ...env, PATH: '/usr/bin:/bin' },
      input: credentials.password + '\n',
      timeout: 15000,
      encoding: 'utf8',
    }
  );
  assert.equal(signedIn.includes(credentials.password), false);
  env.VERITAS_LINK_SESSION = signedIn.trim().split('\n').at(-1);
  assert.equal(dirname(dirname(env.VERITAS_LINK_SESSION)), host.dir);
  assert.equal((await stat(env.VERITAS_LINK_SESSION)).mode & 0o777, 0o600);
  const create = page.split('## Create an engineering task')[1].split('```sh')[1].split('```')[0];
  const work = (await shell(create + '\nprint -r -- "$work"')).trim().split('\n').at(-1);
  assert.equal(dirname(work), host.dir);
  env.work = work;
  await shell('vk create < "$work/create.json"');
  const tasks = JSON.parse(await shell('vk list')).data.tasks;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, 'Verify order pagination');
  assert.match(await shell(readTask), /Verify order pagination/);
  const before = JSON.parse(await shell('vk api state'));
  const update = editTask.replace(
    'vk update 1 8 5',
    'vk update 1 ' + before.revision + ' ' + before.version
  );
  assert.notEqual(update, editTask);
  await shell(update);
  const after = JSON.parse(await shell('vk list'));
  assert.equal(after.data.tasks[0].desc, 'Check the last page of orders.');
  assert.equal(after.revision, before.revision + 1);
  const receipt = guide
    .split('## Recover a migration or review a delivery')[1]
    .split('```sh')[1]
    .split('```')[0]
    .replace('11111111-1111-4111-8111-111111111111', state.workspace)
    .replace('22222222-2222-4222-8222-222222222222', crypto.randomUUID());
  assert.deepEqual(JSON.parse(await shell(receipt)), { receipt: null });
  const http = page
    .split('## Read a task through HTTP')[1]
    .split('```zsh')[1]
    .split('```')[0]
    .replace('127.0.0.1:7030', '127.0.0.1:' + env.PORT);
  const output = execFileSync('/bin/zsh', ['-f', '-ec', http], {
    cwd: host.dir,
    env,
    input: credentials.password + '\n',
    timeout: 15000,
  });
  assert.match(output.toString(), /Verify order pagination/);
  const job = (await shell(blocks[0] + '\nprint -r -- "$job"')).trim().split('\n').at(-1);
  assert.equal(dirname(job), host.dir);
  assert.equal(calls.length, 0);
  env.job = job;
  let result = JSON.parse(await shell(blocks[1]));
  const ticket = JSON.parse(await readFile(join(job, 'pending.json'), 'utf8'));
  for (let i = 0; ; i++) {
    for (const key of ['queueId', 'attemptId', 'threadId']) {
      assert.ok(ticket[key]);
      assert.equal(result[key], ticket[key]);
    }
    if (result.status === 'completed') break;
    assert.ok(i < 20 && ['running', 'queued'].includes(result.status));
    const delay = result.status === 'queued' ? result.retryAfterMs : 50;
    assert.ok(Number.isSafeInteger(delay) && delay > 0 && delay <= 5000);
    await pause(delay);
    result = JSON.parse(await shell('vk api agent/status --stdin < "$job/pending.json"'));
  }

  assert.match(JSON.stringify(result), /Fixture reply/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'fixture');
  const lookup = page.split('Example ID lookup')[1].split('```sh')[1].split('```')[0];
  await assert.rejects(shell(lookup), /Resolve the source ID/);
  // Project a post-import list locally. Existing tasks cannot acquire a legacy ID by editing.
  const projected = (filter) => lookup.replace('vk list |', `vk list | jq '${filter}' |`);
  const matched = '.data.tasks[0].legacyId = "task_example"';
  assert.equal((await shell(projected(matched))).trim(), '1');
  await assert.rejects(
    shell(projected(matched + ' | .data.tasks += .data.tasks')),
    /Resolve the source ID/
  );
  const monitor = page
    .split('## Follow a local task attempt')[1]
    .split('```sh')[1]
    .split('```')[0]
    .replace('CURRENT_REF', '0'.repeat(64))
    .replace('SESSION_UUID', crypto.randomUUID());
  await assert.rejects(shell(monitor), /Local viewer unavailable/);
  await shell('vk logout');
  await assert.rejects(access(env.VERITAS_LINK_SESSION), { code: 'ENOENT' });
  console.log(
    'Documented login, task, HTTP, launch, lookup and logout passed with one local call.'
  );
} finally {
  await host?.close();
  model.closeAllConnections();
  model.close();
}
