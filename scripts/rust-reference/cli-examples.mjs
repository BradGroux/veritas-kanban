// Run the documented zsh recipe against an isolated owner and local model.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { credentials, start } from '../../standalone/test/support.js';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary));
process.env.VERITAS_TEST_NATIVE = binary;
const page = await readFile(new URL('../../docs/API-WORKFLOWS.md', import.meta.url), 'utf8');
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
  const env = {
    PORT: new URL(host.url).port,
    VERITAS_LINK_SESSION: join(host.dir, 'client'),
    PATH: dirname(binary) + ':/usr/bin:/bin',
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
  const create = page.split('## Create an engineering task')[1].split('```sh')[1].split('```')[0];
  const work = (await shell(create + '\nprint -r -- "$work"')).trim().split('\n').at(-1);
  assert.ok(isAbsolute(work));
  env.work = work;
  await shell('vk create < "$work/create.json"');
  const tasks = JSON.parse(await shell('vk list')).data.tasks;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, 'Verify order pagination');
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
  assert.ok(isAbsolute(job));
  assert.equal(calls.length, 0);
  env.job = job;
  let result = JSON.parse(await shell(blocks[1]));
  for (let i = 0; i < 20 && result.status === 'running'; i++) {
    result = JSON.parse(
      await shell('sleep 0.05; vk api agent/status --stdin < "$job/pending.json"')
    );
  }
  assert.equal(result.status, 'completed');
  assert.match(JSON.stringify(result), /Fixture reply/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'fixture');
  console.log('Documented preview, launch and lookup passed with one local call.');
} finally {
  await host?.close();
  model.closeAllConnections();
  model.close();
}
