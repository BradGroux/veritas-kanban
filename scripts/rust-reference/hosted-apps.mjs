// Connect a fictional hosted app through its separate address on the Rust host.
// A local request stands in for the owner's HTTPS proxy. Nothing leaves this Mac.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createProxy, request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { launch, synced } from '../../standalone/test/support.js';
import { workspaceFixture } from './identity-support.mjs';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary), 'Supply an absolute candidate file path');
const HOST = 'apps.fixture.example';
const APP = 'Fictional flow service';
const press = (scope, name) => scope.getByRole('button', { name, exact: true }).press('Enter');
const port = await new Promise((done) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => done(port));
  });
});
const ask = (path, key, body, extra = {}) => new Promise((done, fail) => {
  const sent = request({
    hostname: '127.0.0.1', port, path, method: 'POST', timeout: 8000,
    headers: { host: HOST, 'x-forwarded-proto': 'https', 'content-type': 'application/json',
      ...(key ? { 'x-veritas-caller': key } : {}), ...extra },
  }, (reply) => {
    let text = '';
    reply.setEncoding('utf8').on('data', (part) => { text += part; });
    reply.on('end', () => done({ status: reply.statusCode, body: JSON.parse(text) }));
  });
  sent.on('error', fail);
  sent.end(JSON.stringify(body));
});

/** Send a request the way a service does: from the imported file and the key alone. */
function service(definition, key) {
  assert.equal(definition.host, HOST);
  assert.deepEqual(definition.schemes, ['https']);
  const [scheme] = Object.values(definition.securityDefinitions);
  assert.deepEqual([scheme.type, scheme.in, scheme.name.toLowerCase()], ['apiKey', 'header', 'x-veritas-caller']);
  return (operation, values = {}) => {
    const [path, { post }] = Object.entries(definition.paths).find(([, { post }]) => post.operationId === operation);
    assert.ok(post.parameters.every((p) => p.in === 'body'), 'The file asks for no other header');
    const { schema } = post.parameters[0];
    const hidden = Object.entries(schema.properties).filter(([, p]) => p['x-ms-visibility'] === 'internal');
    assert.ok(hidden.every(([, p]) => p.default !== undefined));
    const body = { ...Object.fromEntries(hidden.map(([name, p]) => [name, p.default])), ...values };
    for (const name of schema.required) assert.ok(name in body, operation + ' needs ' + name);
    return ask(definition.basePath + path, key, body);
  };
}

/** Talk to the assistant endpoint with nothing but its address and the key. */
function assistant(address, key) {
  let id = 0;
  const say = async (method, params = {}) => {
    const reply = await ask(new URL(address).pathname, null, { jsonrpc: '2.0', id: ++id, method, params },
      { authorization: 'Bearer ' + key, accept: 'application/json, text/event-stream' });
    assert.equal(reply.status, 200, method);
    assert.equal(reply.body.id, id);
    return reply.body.result;
  };
  return { say, use: async (name, args = {}) => {
    const result = await say('tools/call', { name, arguments: args });
    const [{ text }] = result.content;
    return result.isError ? { error: text } : JSON.parse(text);
  } };
}

const temp = await mkdtemp(join(tmpdir(), 'vk-hosted-apps-'));
const host = await workspaceFixture(temp, 'native', binary);
let browser;
try {
  browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let actor, workspace;
  const call = async (route, data) => {
    const reply = await context.request.fetch(host.origin + '/api/' + route, {
      method: data ? 'POST' : 'GET',
      headers: { origin: host.origin, ...(actor ? { 'x-veritas-user': actor } : {}) },
      ...(data ? { data } : {}),
    });
    const body = await reply.json();
    assert.equal(reply.status(), 200, route + ': ' + body.error);
    actor = body.actor ?? actor;
    workspace = body.workspace ?? workspace;
    return body;
  };
  const panel = page.locator('vk-callers:not([data-inbox])');
  const card = (label) => panel.locator('section.section').filter({
    has: page.getByRole('heading', { name: label, exact: true }),
  });
  const open = async () => {
    await page.goto(host.origin);
    await page.locator('main header').waitFor();
    await synced(page);
    await page.evaluate(() => go('settings'));
    await press(page, 'Access');
    await press(panel, 'View connections');
    await panel.getByRole('button', { name: 'Connect an app', exact: true }).waitFor();
  };
  const reveal = async () => {
    const field = panel.getByLabel('Connection key', { exact: true });
    await field.waitFor();
    assert.equal(await field.getAttribute('type'), 'password');
    return field.inputValue();
  };

  // Off by default: nothing listens, and the form says what to do.
  await host.start({ teamMode: false });
  await call('setup', host.login);
  const initial = await call('state');
  await call('workspace', { workspace, action: 'initialize', project: 'Fictional launch',
    mutation: randomUUID(), revision: initial.revision, version: initial.version });
  await assert.rejects(ask('/api/connections/caller/v1/discover', 'none', {}), /ECONNREFUSED/);
  await open();
  await press(panel, 'Connect an app');
  const place = panel.getByLabel('Where the app runs');
  assert.equal(await place.inputValue(), 'local');
  await panel.getByText(/Access lasts 15 minutes/).waitFor();
  await place.selectOption('hosted');
  await panel.getByText(/Hosted apps need their own address first/).waitFor();
  assert.ok(await panel.getByRole('button', { name: 'Create connection', exact: true }).isDisabled());
  await host.stop();

  const apps = { host: HOST, port };
  await host.start({ teamMode: false, apps });
  await open();
  await press(panel, 'Connect an app');
  await panel.getByLabel('App name').fill(APP);
  await place.selectOption('hosted');
  await panel.getByText(/Access lasts 30 days\. You review each request/).waitFor();
  assert.equal(await panel.locator('[name=mode]').isVisible(), false, 'Webhooks stay local');
  await place.selectOption('local');
  assert.ok(await panel.locator('[name=mode]').isVisible());
  await place.selectOption('hosted');
  await panel.getByLabel('Days of access', { exact: true }).fill('7');
  await panel.getByText(/Access lasts 7 days/).waitFor();
  if (process.env.VERITAS_SHOT) await page.screenshot({ path: join(process.env.VERITAS_SHOT, 'hosted-form.png') });
  await press(panel, 'Create connection');
  const key = await reveal();
  assert.equal(await panel.getByLabel('Address', { exact: true }).inputValue(), 'https://' + HOST);
  const chatAddress = await panel.getByLabel('Address for AI assistants (MCP)', { exact: true }).inputValue();
  assert.equal(chatAddress, 'https://' + HOST + '/mcp');
  await panel.getByText(/even after you sign out/).waitFor();
  if (process.env.VERITAS_SHOT) await page.screenshot({ path: join(process.env.VERITAS_SHOT, 'hosted-key.png') });
  await press(panel, 'Done');
  const v1 = '/api/connections/caller/v1/';
  assert.equal((await ask(v1 + 'discover', key, { workspace })).status, 403);
  await press(card(APP + ' · paused'), 'Resume connection');
  await card(APP + ' · active').waitFor();
  const access = (await ask(v1 + 'discover', key, { workspace })).body;
  assert.ok(access.expires > Date.now() + 6 * 86400000 && access.expires <= Date.now() + 7 * 86400000);

  const connector = async (label) => {
    const saved = page.waitForEvent('download');
    await press(card(label), 'Download connector');
    const file = await saved;
    return { name: file.suggestedFilename(), text: await readFile(await file.path(), 'utf8') };
  };
  const exported = await connector(APP + ' · active');
  assert.equal(exported.name, 'veritas-fictional-flow-service.swagger.json');
  assert.ok(!exported.text.includes(key), 'The file leaves out the key');
  await panel.getByText(/The file doesn't contain the key/).waitFor();
  const flow = service(JSON.parse(exported.text), key);

  // The key survives a restart. Nothing else on the board is there.
  await host.stop();
  await host.start({ teamMode: false, apps });
  for (const path of ['/', '/api/state', '/api/login', '/api/connections/caller'])
    assert.equal((await ask(path, key, { workspace })).status, 404, path);
  assert.equal((await flow('discover')).body.revision, access.revision);
  const proposal = { key: 'order-17',
    fields: { title: 'Check the fictional order', revision: String(access.revision) } };
  const pending = await flow('taskCreate', proposal);
  assert.equal(pending.body.status, 'pending approval');
  assert.deepEqual((await flow('taskCreate', proposal)).body, pending.body);
  await open();
  const active = card(APP + ' · active');
  await active.getByText('Hosted app · https://' + HOST, { exact: true }).waitFor();
  await press(active, 'View requests');
  await press(active, 'Review request');
  await active.getByLabel(/Reason shared/).fill('Checked the fictional order.');
  await press(active, 'Create task');
  await panel.getByText('Task created.', { exact: true }).waitFor();
  const done = await flow('status', { job: pending.body.id });
  assert.equal((await flow('decision', { job: pending.body.id })).body.decision.reason, 'Checked the fictional order.');
  assert.equal(done.body.status, 'succeeded');
  assert.equal((await call('state')).shared.tasks.length, 1);

  // An assistant makes its own requests and can't decide them.
  const chat = assistant(chatAddress, key);
  const hello = await chat.say('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
  assert.match(hello.instructions, /get_access first/);
  const { tools } = await chat.say('tools/list');
  assert.deepEqual(tools.map((t) => t.name), ['get_access', 'propose_task', 'get_request', 'get_decision',
    'get_file', 'cancel_request', 'list_requests']);
  const seen = await chat.use('get_access');
  const idea = { key: 'idea-1', fields: { title: 'Ask the fictional supplier', revision: String(seen.revision) } };
  const asked = await chat.use('propose_task', idea);
  assert.equal(asked.status, 'pending approval');
  assert.deepEqual(await chat.use('propose_task', idea), asked, 'A repeat returns the same request');
  assert.equal((await chat.use('get_decision', { job: asked.id })).decision, null);
  assert.equal((await chat.use('get_decision', { job: pending.body.id })).decision.choice, 'approve');
  assert.equal((await chat.use('cancel_request', { job: asked.id })).status, 'cancelled');
  assert.equal((await chat.use('list_requests')).receipts.length, 2);
  assert.ok((await chat.use('propose_task', { ...idea, project: '1' })).error);
  assert.equal((await call('state')).shared.tasks.length, 1);

  // Optional: the published client library, from a folder that already has it.
  const library = process.env.VERITAS_MCP_SDK;
  if (library) {
    const { Client } = await import(join(library, 'dist/esm/client/index.js'));
    const { StreamableHTTPClientTransport } = await import(join(library, 'dist/esm/client/streamableHttp.js'));
    const proxy = createProxy((incoming, outgoing) => {
      incoming.pipe(request({ hostname: '127.0.0.1', port, path: incoming.url, method: incoming.method,
        headers: { ...incoming.headers, host: HOST, 'x-forwarded-proto': 'https' } }, (reply) => {
        outgoing.writeHead(reply.statusCode, reply.headers);
        reply.pipe(outgoing);
      }));
    });
    await new Promise((done) => proxy.listen(0, '127.0.0.1', done));
    try {
      const client = new Client({ name: 'fixture', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + proxy.address().port + '/mcp'),
        { requestInit: { headers: { authorization: 'Bearer ' + key } } }));
      assert.equal((await client.listTools()).tools.length, tools.length);
      const reply = await client.callTool({ name: 'get_access', arguments: {} });
      assert.equal(JSON.parse(reply.content[0].text).revision, seen.revision);
      await client.close();
    } finally {
      proxy.closeAllConnections();
      await new Promise((done) => proxy.close(done));
    }
  }

  // A shared file follows the same key and stops when the owner says so.
  const board = await call('state');
  const bytes = Buffer.from('Fictional order notes').toString('base64');
  await call('save', { name: host.login.name, workspace, revision: board.revision, version: board.version,
    mutation: randomUUID(), data: { ...board.shared, ...board.prefs,
      tasks: board.shared.tasks.map((task) => ({ ...task, sources: [{ name: 'order.txt', bytes }] })) } });
  const file = () => ask(v1 + 'attachment', key, { workspace, job: pending.body.id });
  assert.equal((await file()).status, 403);
  await open();
  await press(active, 'View requests');
  await press(active, 'Manage file access');
  await press(active, 'Share file');
  await active.getByRole('button', { name: 'Stop sharing', exact: true }).waitFor();
  assert.deepEqual((await file()).body.attachment, { name: 'order.txt', bytes });
  await press(active, 'Stop sharing');
  await active.getByRole('button', { name: 'Share file', exact: true }).waitFor();
  assert.equal((await file()).status, 403);

  // Hosted subscribers skip the pairing number.
  await open();
  await press(panel, 'Add subscriber');
  await panel.getByLabel('App name').fill('Fictional receiver');
  await place.selectOption('hosted');
  await panel.getByText(/without asking again for up to 30 days/).waitFor();
  await panel.getByLabel('Task created', { exact: true }).press('Space');
  await panel.getByLabel('Task number', { exact: true }).press('Space');
  await press(panel, 'Create connection');
  const reader = await reveal();
  await press(panel, 'Done');
  const receiver = card('Fictional receiver · paused');
  await press(receiver, 'Resume connection');
  await card('Fictional receiver · active').waitFor();
  assert.equal(await panel.getByText(/Verification number/).count(), 0);
  const start = (await ask(v1 + 'discover', reader, { workspace })).body;
  assert.ok(!('pairing' in start));
  const poll = service(JSON.parse((await connector('Fictional receiver · active')).text), reader);
  const before = await call('state');
  const [first] = before.shared.tasks;
  await call('save', { name: host.login.name, workspace, revision: before.revision, version: before.version,
    mutation: randomUUID(), data: { ...before.shared, ...before.prefs,
      tasks: [...before.shared.tasks, { ...first, id: 2, title: 'Second fictional task', sources: [], events: [] }] } });
  let offered, cursor = start.cursor;
  for (let tries = 0; tries < 5 && !offered?.body; tries++) {
    offered = (await poll('next', { cursor })).body;
    cursor = offered.cursor;
  }
  const event = JSON.parse(offered.body);
  assert.deepEqual([event.types, event.fields], [['task.created'], { task: 2 }]);
  assert.equal(offered.signature, createHmac('sha256', reader).update(offered.body).digest('hex'));
  const acked = await poll('ack', { event: event.id, attempt: event.attempt });
  assert.equal(acked.status, 200);
  assert.equal((await poll('next', { cursor: acked.body.cursor })).body.body, undefined, 'Delivered once');

  // Replacing ends the old key at once.
  await press(active, 'Replace key');
  await press(active, 'Pause and replace');
  const next = await reveal();
  await press(panel, 'Done');
  await press(card(APP + ' · paused'), 'Resume connection');
  await active.waitFor();
  assert.equal((await ask(v1 + 'discover', key, { workspace })).status, 401);
  assert.equal((await ask(v1 + 'discover', next, { workspace })).status, 200);

  // Signing out keeps it. A new password ends it and Settings says so.
  await call('logout', {});
  assert.equal((await ask(v1 + 'discover', next, { workspace })).status, 200);
  await call('login', { username: host.login.username, password: host.login.password });
  await call('password', { current: host.login.password,
    password: 'Another fictional phrase 42' });
  assert.equal((await ask(v1 + 'discover', next, { workspace })).status, 401);
  await open();
  await active.getByText(/The key no longer works/).waitFor();
  await page.setViewportSize({ width: 390, height: 820 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Fits a phone');
  if (process.env.VERITAS_SHOT) await page.screenshot({ path: join(process.env.VERITAS_SHOT, 'hosted-list.png') });
  await press(active, 'Revoke access');
  await card(APP + ' · revoked').waitFor();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ offByDefault: true, separateAddress: true, survivesRestartAndSignOut: true,
    approvedOnce: true, replacedKeyRefused: true, passwordEndsKey: true, subscriber: true, connectorFile: true, assistant: true, clientLibrary: Boolean(process.env.VERITAS_MCP_SDK), polledOnce: true, sharedFile: true }));
} finally {
  await browser?.close();
  await host.stop();
  await rm(temp, { recursive: true, force: true });
}
