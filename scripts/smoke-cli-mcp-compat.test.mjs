import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execute = promisify(execFile);

async function smoke(t, scenario, ...args) {
  const root = await mkdtemp(join(tmpdir(), 'vk-compat-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = async (path, value) => writeFile(join(root, path), value);
  for (const dir of ['scripts', 'cli/dist', 'mcp/dist'])
    await mkdir(join(root, dir), { recursive: true });
  for (const dir of ['', 'cli', 'mcp'])
    await files(join(dir, 'package.json'), JSON.stringify({ version: '1.0.0', type: 'module' }));
  await copyFile(
    new URL('./smoke-cli-mcp-compat.mjs', import.meta.url),
    join(root, 'scripts/smoke.mjs')
  );
  await files('calls', '');
  await files(
    'cli/dist/index.js',
    `
    import {appendFileSync} from 'node:fs';
    const action=process.argv[2];
    appendFileSync('calls',action+' ');
    if(action==='--version')console.log(process.env.CASE==='cli-version'?'0.9.0':'1.0.0');
    if(action==='list')console.log(process.env.CASE==='cli-list'?'{}':'[]');
    if(action==='create'||action==='show')console.log('{"id":"fixture"}');
  `
  );
  await files(
    'mcp/dist/index.js',
    `
    import {readFileSync,appendFileSync} from 'node:fs';
    const {id,params}=JSON.parse(readFileSync(0,'utf8'));
    appendFileSync('calls',(params?.name ?? id)+' ');
    const result={
      tools:['list_tasks','create_task','delete_task'].map(name=>({name})),
      resources:[{uri:'kanban://tasks'}],contents:[{text:'[]'}],
      content:[{text:params?.name==='create_task'?'Task created: fixture':params?.name==='delete_task'?'Task deleted: fixture': '[]'}],
      isError:process.env.CASE==='mcp-list' && params?.name==='list_tasks'
    };
    console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
  `
  );
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    const health = req.url === '/api/health';
    res.writeHead(scenario === (health ? 'health' : 'denied') ? 403 : 200, {
      'X-API-Version': scenario === 'api' ? 'v2' : 'v1',
    });
    res.end(
      JSON.stringify(
        health
          ? {
              ok: scenario !== 'unhealthy',
              service: scenario === 'other' ? 'other' : 'veritas-kanban',
              version: scenario === 'skew' ? '0.9.0' : '1.0.0',
            }
          : scenario === 'invalid'
            ? {}
            : scenario === 'skew'
              ? { success: true, data: [] }
              : []
      )
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const env = {
    CASE: scenario,
    VK_API_URL: 'http://127.0.0.1:' + server.address().port,
    VK_API_KEY: scenario === 'local' ? '' : randomBytes(24).toString('hex'),
  };
  const result = await execute(process.execPath, ['scripts/smoke.mjs', ...args], {
    cwd: root,
    env,
    timeout: 10000,
  }).catch((error) => error);
  return {
    calls: await readFile(join(root, 'calls'), 'utf8'),
    requests,
    code: result.code ?? 0,
    output: result.stdout,
  };
}

for (const scenario of [
  'skew',
  'other',
  'unhealthy',
  'invalid',
  'health',
  'denied',
  'api',
  'cli-version',
  'cli-list',
  'mcp-list',
]) {
  test('stops before incompatible writes on ' + scenario, async (t) => {
    const result = await smoke(
      t,
      scenario,
      ...(scenario === 'api' ? ['--allow-version-skew'] : [])
    );
    assert.equal(result.code, 1, result.output);
    assert.doesNotMatch(result.calls, /create_task/);
    if (scenario !== 'mcp-list') assert.doesNotMatch(result.calls, /create/);
    else assert.match(result.calls, /delete/);
  });
}
test('local metadata mismatch stops before contacting the server', async (t) => {
  const result = await smoke(t, 'valid', '--expected-version', '2.0.0');
  assert.equal(result.code, 1);
  assert.deepEqual(result.requests, []);
  assert.equal(result.calls, '');
});
test('local checks require no API key', async (t) => {
  const result = await smoke(t, 'local');
  assert.equal(result.code, 0);
  assert.deepEqual(result.requests, []);
  assert.equal(result.calls, '');
});
test('explicit server version skew still exercises writes and cleanup', async (t) => {
  const result = await smoke(t, 'skew', '--allow-version-skew');
  assert.equal(result.code, 0, result.output);
  assert.match(result.calls, /create show delete .*create_task delete_task/);
  assert.match(result.output, /WARN Server version skew/);
});
