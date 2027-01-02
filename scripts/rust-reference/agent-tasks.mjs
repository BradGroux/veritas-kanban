// Check what an agent token may send on a disposable native workspace.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as open } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { expect, workspaceFixture } from './identity-support.mjs';

const [binary, selected] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary));
const route = 'POST /api/agent/tasks|';
const limit = 256 * 1024;
const root = await mkdtemp(join(tmpdir(), 'veritas-agent-'));
let fixture;
try {
  fixture = await workspaceFixture(root, 'agents', binary);
  await fixture.start({ teamMode: false });
  const owner = fixture.client();
  const call = async (path, body) => expect(await owner.call(path, body, { remote: false }), 200, path);
  await call('setup', fixture.login);
  const { workspace, ...first } = await call('state');
  await call('workspace', { workspace, revision: first.revision, version: first.version,
    mutation: randomUUID(), action: 'initialize', project: 'Fictional project' });
  const issue = async label => (await call('issueToken', { label, project: 0, days: 7,
    permissions: ['read', 'create', 'comment'], revision: (await call('state')).revision })).code;
  const code = await issue('Atlas');
  const retired = await issue('Retired');
  const { agentTokens, revision } = await call('state');
  await call('revokeToken', { id: agentTokens.find(row => row.label === 'Retired').id, revision });

  const origin = new URL(fixture.origin ?? fixture.local ?? owner.origin);
  const json = { 'content-type': 'application/json' };
  const send = (body, { method = 'POST', token = code, chunked, ...headers } = {}) =>
    new Promise((resolve, reject) => {
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      const request = open({ host: '127.0.0.1', port: origin.port, path: '/api/agent/tasks', method,
        headers: { ...json, ...(token ? { authorization: 'Bearer ' + token } : {}),
          ...(chunked ? { 'transfer-encoding': 'chunked' } : { 'content-length': Buffer.byteLength(text) }), ...headers } },
      response => {
        let reply = '';
        response.setEncoding('utf8').on('data', part => { reply += part; });
        response.on('end', () => {
          let data = {};
          try { data = JSON.parse(reply); } catch {}
          resolve({ status: response.statusCode, data });
        });
      });
      request.on('error', reject);
      request.end(text);
    });
  const access = { action: 'access' };
  const sized = size => {
    const text = JSON.stringify(access);
    return ' '.repeat(size - text.length) + text;
  };
  const good = reply => reply.status === 200 && reply.data.agent?.name === 'Atlas';
  const at = (status, value) => reply => reply.status === status && (!value || reply.data.code === value);
  const checks = {
    'agent-token|valid': [() => send(access), good],
    'agent-token|no-origin': [() => send(access), good],
    'agent-token|mixed-browser-credential': [() => send(access, { cookie: 'vk7=' + 'x'.repeat(43) }), good],
    'agent-token|revoked-or-expired': [() => send(access, { token: retired }), at(401, 'sign_in_required')],
    'agent-token|foreign-workspace': [() => send(access, { 'x-veritas-workspace': randomUUID() }), at(404, 'not_found')],
    'agent-token|foreign-origin': [() => send(access, { origin: 'https://example.invalid' }), at(403)],
    'agent-token|body-exact': [() => send(sized(limit)), good],
    'agent-token|body-over': [() => send(sized(limit + 1)), at(413, 'too_large')],
    'agent-token|chunked-body-over': [() => send(sized(limit + 1), { chunked: true }), at(413, 'too_large')],
    'agent-token|malformed-json': [() => send('{'), at(400, 'invalid_request')],
    'agent-token|wrong-mime': [() => send(access, { 'content-type': 'text/plain' }), at(400, 'invalid_request')],
    'owner|wrong-credential-class': [() => send(access, { token: '' }), at(401, 'sign_in_required')],
    ...Object.fromEntries(['GET', 'HEAD', 'OPTIONS'].map(method =>
      ['agent-token|method-' + method.toLowerCase(), [() => send('', { method }), at(403)]])),
  };
  // A removed agent leaves the list and every token it has ends.
  const remove = async (client, name) => {
    const token = await issue(name);
    const agent = (await call('state')).agents.find(row => row.name === name).id;
    const reply = await client.call('agents', { action: 'remove', agent }, { remote: false });
    assert.ok(!(await call('state')).agents.some(row => row.id === agent));
    assert.equal((await send(access, { token })).status, 401);
    return { status: reply.status, data: reply.body ?? {} };
  };
  const admin = async () => {
    const peer = fixture.client();
    const { code: invitation } = await call('invite', { label: 'Second' });
    const joined = expect(await peer.call('join', { code: invitation, username: 'helper',
      name: 'Fixture helper', password: 'Fictional member phrase 433' }, { remote: false }), 200, 'join');
    await call('role', { id: joined.actor, previous: 'member', role: 'admin' });
    return peer;
  };
  checks['POST /api/agents|owner|valid'] = [() => remove(owner, 'Beacon'), at(200)];
  checks['POST /api/agents|admin|valid'] = [async () => remove(await admin(), 'Compass'), at(200)];
  const names = selected ? JSON.parse(selected).map(name => {
    const short = name.startsWith(route) ? name.slice(route.length) : name;
    assert.ok(checks[short], 'Unknown agent case');
    return short;
  }) : Object.keys(checks);
  const rows = [];
  for (const name of names) {
    const [run, accepted] = checks[name];
    const reply = await run();
    assert.ok(accepted(reply), name + ' returned ' + reply.status + ' ' + (reply.data.code ?? ''));
    rows.push({ case: name.startsWith('POST ') ? name : route + name, engine: 'native',
      method: name.includes('|method-') ? name.split('method-')[1].toUpperCase() : 'POST',
      httpStatus: reply.status, contract: true, fixture: 'agent-tasks.mjs' });
  }
  console.log(selected ? JSON.stringify(rows) : 'Verified ' + rows.length + ' agent cases.');
} finally {
  await fixture?.stop();
  await rm(root, { recursive: true, force: true });
}
