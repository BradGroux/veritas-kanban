import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { start, credentials } from './support.js';
import { operations } from '../operations.js';
import { resources } from '../workspace-api.js';
test('vk shares the HTTP directory, permissions and optimistic workspace transaction', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const session = join(s.dir, 'vk');
  async function vk(command, body = '', expected = 0) {
    const native = process.env.VERITAS_TEST_CLI;
    const argv = command.split(' ');
    const p = spawn(native || process.execPath, native ? argv : ['vk.js', ...argv], {
      env: {
        PATH: native ? '' : process.env.PATH,
        PORT: new URL(s.url).port,
        VERITAS_LINK_SESSION: session,
      },
    });
    let out = '',
      err = '';
    p.stdout.on('data', (b) => (out += b));
    p.stderr.on('data', (b) => (err += b));
    p.stdin.end(typeof body === 'string' ? body : JSON.stringify(body));
    const [code] = await once(p, 'close');
    assert.equal(code, expected, command + ' ' + err);
    assert.doesNotMatch(out + err, /vk7=|test passphrase/);
    return out ? JSON.parse(out) : null;
  }
  assert.deepEqual(await vk('api'), { operations, resources });
  await vk('api ../../unknown --stdin', {}, 1);
  await vk('api setup --stdin', credentials);
  assert.equal((await vk('api state')).setup, undefined);
  await vk('logout');
  await vk('login ' + credentials.username, credentials.password);
  await vk('api password --stdin', {
    current: credentials.password,
    password: 'changed fictional passphrase 98',
  });
  assert.equal((await vk('api state')).slot, 0);
  assert.deepEqual(await vk('api operations'), { operations, resources });
  const caps = await vk('api connections/capabilities');
  assert.deepEqual(caps.caller, ['changes.read']);
  const target = { workspace: caps.workspace, version: 1 };
  const { id } = await vk('api connections/reader --stdin', { ...target, scope: 'changes.read' });
  assert.ok(id);
  assert.deepEqual(await vk('api connections/reader --stdin', { ...target, disconnect: id }), {
    disconnected: true,
  });
  function write({ version, revision, workspace }) {
    return { version, revision, workspace, mutation: crypto.randomUUID() };
  }
  const init = write(await vk('list'));
  await vk('initialize', { ...init, project: 'Library' });
  const create = {
    ...write(await vk('list')),
    project: 0,
    title: 'Saturday',
    checks: ['Check schedule'],
  };
  await vk('create', create);
  await vk('create', create);
  await vk('create', { ...create, mutation: crypto.randomUUID() }, 3);
  const tasks = await vk('list');
  const ownerCommand = (command, extra) =>
    vk('api connections/owner --stdin', { ...target, command, ...extra });
  const grant = await ownerCommand('create', {
    policy: {
      caller: 'Local test',
      project: '0',
      action: 'task.create',
      edition: '1',
      fields: ['title', 'revision'],
      maxRequests: 2,
      maxConcurrent: 1,
      maxMillis: 15000,
      maxCents: 0,
      expires: Date.now() + 120000,
      approval: true,
    },
  });
  const discover = () =>
    vk('api connections/caller --stdin', {
      code: grant.code,
      request: { ...target, command: 'discover' },
    });
  await ownerCommand('resume', { grantId: grant.grantId });
  const permissions=await discover();
  assert.deepEqual(permissions.caller, ['task.create']);
  assert.deepEqual(await vk('api connections/caller/v1/discover --stdin',{
    code:grant.code, request:{workspace:tasks.workspace}
  }),permissions);
  await ownerCommand('pause', { grantId: grant.grantId });
  const preview = await vk('api workspace --stdin', {
    action: 'preview-plan',
    workspace: tasks.workspace,
    task: 1,
  });
  assert.equal(preview.edition, null);
  assert.deepEqual(preview.choices, []);
  await vk(
    'api workspace --stdin',
    { action: 'apply-plan', ...write(tasks), task: 1, edition: 1, selected: ['missing'] },
    3
  );
  assert.equal(tasks.data.tasks.length, 1);
  assert.equal((await vk('show 1')).title, 'Saturday');
  for (const resource of Object.keys(resources))
    assert.equal((await vk('read ' + resource)).resource, resource);
  await vk('replace', { ...write(tasks), resource: 'projects', patch: { tasks: [] } }, 1);
  await vk('replace', { ...write(tasks), resource: 'tasks', patch: { tasks: null } }, 1);
  await vk('replace', {
    ...write(tasks),
    resource: 'projects',
    patch: {
      projects: ['Library', 'Science'],
      projectInfo: [null, { manager: -1, landing: 0, icon: 'GitBranch', color: 'Teal' }],
    },
  });
  const projects = await vk('read projects');
  assert.equal(projects.data.projectInfo[1].icon, 'GitBranch');
  assert.equal(projects.data.projectInfo[1].color, 'Teal');
  await vk(
    'replace',
    {
      ...write(projects),
      resource: 'projects',
      patch: { projectInfo: [null, { manager: -1, landing: 0, icon: 'Unknown' }] },
    },
    1
  );
  await vk(
    'replace',
    {
      ...write(projects),
      resource: 'projects',
      patch: { projectInfo: [null, { manager: -1, landing: 0, color: '#123456' }] },
    },
    1
  );
  assert.equal((await vk('read projects')).data.projectInfo[1].color, 'Teal');
  for (const action of ['backlog', 'board', 'archive', 'restore'])
    await vk(action, { ...write(await vk('list')), task: 1 });
  const restored = await vk('list');
  assert.equal(restored.data.tasks[0].bin, '');
  // A workspace can contain task zero even though new tasks start at one.
  const zero = { ...restored.data.tasks[0], id: 0, title: 'Launch' };
  await vk('replace', {
    ...write(restored),
    resource: 'tasks',
    patch: { tasks: [...restored.data.tasks, zero] },
  });
  const zeroPreview = await vk('api workspace --stdin', {
    action: 'preview-plan', workspace: restored.workspace, task: 0,
  });
  assert.equal(zeroPreview.task, 0);
  assert.deepEqual(await vk('preview-plan 0'), zeroPreview);
  await vk('preview-plan 00', '', 1);
  assert.ok((await vk('api changes since=0 limit=1')).events.length);
  await vk('logout');
  await vk('list', '', 1);
});

test('HTTP handlers, vk directory and documented routes agree', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile('server.js', 'utf8');
  const admin = (await readFile('store.js', 'utf8'))
    .split('function admin(')[1]
    .split('\n  function ')[0];
  const docs = await readFile('../docs/API-REFERENCE.md', 'utf8');
  const swagger=JSON.parse(await readFile('../docs/v7/examples/local-actions.swagger.json','utf8'));
  const handlers = new Set(Object.keys(swagger.paths).map(path=>(swagger.basePath+path).slice(5)));
  for (const [, name] of (source + admin).matchAll(/(?<![.\w])action === "([\w/-]+)"/g))
    handlers.add(name);
  for (const [, names] of source.matchAll(/\[([\s"\w,/-]+)\]\.includes\(action\)/g))
    for (const [, name] of names.matchAll(/"([\w/-]+)"/g)) handlers.add(name);
  assert.deepEqual(handlers, new Set(Object.values(operations).flatMap(Object.keys)));
  const routes = Object.entries(operations).flatMap(([method, paths]) =>
    Object.keys(paths).map((path) => method + ' ' + path)
  );
  assert.deepEqual(
    [...docs.matchAll(/^\| (GET|POST) \| `\/api\/([\w./-]+(?:\/\{linkId\})?)` \|/gm)]
      .map(([, method, path]) => method + ' ' + path)
      .sort(),
    routes.sort()
  );
  const native = process.env.VERITAS_TEST_CLI;
  if (native) {
    const actual = execFileSync(native, ['api'], { encoding: 'utf8', timeout: 5000 });
    assert.deepEqual(JSON.parse(actual), { operations, resources });
  }
});

test('unsupported plan and review routes offer read-only recovery without a second request', async t => {
  const native = process.env.VERITAS_TEST_CLI;
  if (native) {
    const { createServer } = await import('node:http');
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(), 'vk-unavailable-'));
    const calls = [];
    const server = createServer((req, res) => {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        calls.push([req.method, req.url, Buffer.concat(chunks).toString()]);
        res.writeHead(405).end('Not available');
      });
    }).listen(0, '127.0.0.1');
    t.after(async () => {
      try {
        await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
    await once(server, 'listening');
    const port = String(server.address().port);
    const session = join(dir, 'session');
    await writeFile(session, JSON.stringify({
      origin: 'http://127.0.0.1:' + port, cookie: 'vk7=' + 'a'.repeat(43),
      actor: crypto.randomUUID(), workspace: crypto.randomUUID(),
    }), { mode: 0o600, flag: 'wx' });
    const request = (route, body) => new Promise((resolve, reject) => {
      const child = execFile(native, ['api', route, '--stdin'], {
        env: { PORT: port, VERITAS_LINK_SESSION: session }, timeout: 5000,
      }, (error, stdout, stderr) => {
        if (error?.code !== 1) reject(error ?? Error('Expected unavailable operation'));
        else resolve({ stdout, stderr });
      });
      child.stdin.end(JSON.stringify(body));
    });
    const probes = [
      ['workspace', { action: 'preview-plan' }, 'Plan'],
      ['workspace', { action: 'apply-plan' }, 'Plan'],
      ['workspace', { action: 'undo-plan' }, 'Plan'],
      ['reviews', { command: 'submit' }, 'Results'],
    ];
    for (const [route, body, view] of probes) {
      const { stdout, stderr } = await request(route, body);
      assert.equal(stdout, '');
      assert.match(stderr, new RegExp(`Open the task in ${view}`));
    }
    assert.deepEqual(calls.map(([method, route, body]) => [method, route, JSON.parse(body)]),
      probes.map(([route, body]) => ['POST', '/api/' + route, body]));
    return;
  }
  const { request } = await import('../link-client.js');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(JSON.parse(options.body));
    return new Response('Not available', { status: 405 });
  });
  for (const action of ['preview-plan','apply-plan','undo-plan'])
    await assert.rejects(request('workspace', {action}), /Open the task in Plan/);
  await assert.rejects(request('reviews', {command:'submit'}), /Open the task in Results/);
  assert.equal(calls.length, 4);
});
