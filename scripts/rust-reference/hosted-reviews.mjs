// Invite a fictional hosted reviewer on the Rust host and collect its answer.
// A local request stands in for the owner's HTTPS proxy. Nothing leaves this Mac.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { HOST, ask, assistant, port } from './hosted-support.mjs';
import { workspaceFixture } from './identity-support.mjs';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary), 'Supply an absolute candidate file path');
const MCP = 'https://' + HOST + '/mcp';
const temp = await mkdtemp(join(tmpdir(), 'vk-hosted-reviews-'));
const registry = join(temp, 'reviewers.json');
const host = await workspaceFixture(temp, 'native', binary);
try {
  await host.start({ teamMode: false, apps: { host: HOST, port }, reviewers: registry });
  const author = host.client(), lead = host.client();
  const call = async (person, route, body, status = 200) => {
    const reply = await person.call(route, body, { remote: false });
    assert.equal(reply.status, status, route + ': ' + reply.body.error);
    return reply.body;
  };
  await call(author, 'setup', host.login);
  const { code } = await call(author, 'invite', { label: 'Lead' });
  await call(lead, 'join', { code, username: 'fixture-lead', name: 'Fictional lead', password: 'Fictional lead phrase 43' });
  const { workspace, revision, version, prefs } = await call(author, 'state');
  await call(author, 'save', { workspace, revision, version, mutation: randomUUID(), name: host.login.name, data: {
    ...prefs, projects: ['Fictional launch'], types: ['Content'], messages: [], templates: [],
    tasks: [{ id: 1, p: 0, s: 1, owner: 0, reviewer: 1, type: 0, date: '', minutes: 0, bin: '',
      title: 'Pricing', desc: 'Private fictional note', output: '10 monthly', events: [], checks: [['Currency', true]] }] } });

  const keys = { hosted: randomBytes(32).toString('base64url'), local: randomBytes(32).toString('base64url') };
  const entry = (id, qualified) => ({
    keyHash: createHash('sha256').update(keys[id]).digest('hex'), expires: Date.now() + 120_000,
    evidence: 'Fictional protocol check',
    profile: { id, identity: 'fixture-' + id, operator: null, provider: 'Fixture ' + id, model: null,
      path: id, version: '1', role: 'reviewer', qualified },
  });
  const register = (...reviewers) => writeFile(registry, JSON.stringify({ workspace, version: 1, reviewers }));
  const status = async (key) => (await ask('/mcp', null, { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { authorization: 'Bearer ' + key })).status;

  // No file, or no entry, gives no access.
  assert.equal(await status(keys.hosted), 401);
  await register(entry('hosted', false), entry('local', true));
  assert.equal(await status(keys.local), 401, 'A local reviewer stays on this computer');

  // An unqualified reviewer can check its connection and nothing more.
  const reviewer = assistant(MCP, keys.hosted);
  const { instructions } = await reviewer.say('initialize', { protocolVersion: '2025-11-25' });
  assert.match(instructions, /A person makes the decision/);
  const { tools } = await reviewer.say('tools/list');
  assert.deepEqual(tools.map((tool) => tool.name), ['get_review', 'answer_review']);
  const round = (command, extra = {}) =>
    call(lead, 'reviews', { workspace, apiVersion: 1, task: 1, command, ...extra });
  assert.ok((await reviewer.use('get_review', { task: 1, round: randomUUID() })).error);

  await register(entry('hosted', true), entry('local', true));
  const state = await call(lead, 'state');
  const plan = { mode: 'advice', previous: null, revision: state.revision, deadline: Date.now() + 60_000,
    question: 'Is the currency clear?', seats: [],
    panel: { ids: ['hosted'], minimum: 1, required: ['hosted'], diversity: 'identity' } };
  const preview = await round('preview', plan);
  assert.equal(preview.profiles[0].path, 'hosted', 'The lead sees that this reviewer is hosted');
  const opened = await round('open', { ...plan, consent: preview.consent });
  const invited = { task: 1, round: opened.id ?? (await round('read')).id };

  const packet = await reviewer.use('get_review', invited);
  assert.deepEqual([packet.question, packet.output], [plan.question, '10 monthly']);
  assert.ok(!JSON.stringify(packet).includes('Private fictional note'), 'The note stays private');
  assert.ok((await reviewer.use('get_review', { ...invited, round: randomUUID() })).error);
  const answer = { ...invited, attempt: packet.attempt, revision: packet.revision, elapsedMs: 1000,
    body: packet.checks.map((check) => ({ check: check.key, finding: 'concern', location: 'Price',
      observation: 'The price has no currency.', evidence: '10 monthly', uncertainty: 'The market is unknown.',
      suggestion: 'Include the currency.' })) };
  assert.match((await reviewer.use('answer_review', { ...answer, body: [] })).error, /response/);
  const sealed = await reviewer.use('answer_review', answer);
  assert.ok(sealed.receipt);
  assert.deepEqual(await reviewer.use('answer_review', answer), sealed, 'A repeat returns the same receipt');
  const changed = { ...answer, body: answer.body.map((row) => ({ ...row, finding: 'supported' })) };
  assert.match((await reviewer.use('answer_review', changed)).error, /already sealed/);
  const result = await round('read');
  assert.equal(result.agentReplies.hosted.receipt, sealed.receipt);
  assert.equal(result.decision ?? null, null, 'Advice never decides');

  // Neither kind of key opens the other's requests.
  for (const extra of [{ 'x-veritas-caller': keys.hosted }, { authorization: 'Bearer ' + keys.hosted }]) {
    const reply = await ask('/api/connections/caller/v1/discover', null, { workspace }, extra);
    assert.ok([401, 403].includes(reply.status));
  }
  const made = (await author.call('connections/owner', { workspace, version: 1, command: 'create', policy: {
    caller: 'Fixture', project: '0', action: 'task.create', edition: '1', fields: ['title', 'revision'],
    expires: Date.now() + 86_400_000, maxRequests: 5, maxConcurrent: 1, maxMillis: 15000, maxCents: 0,
    approval: true, hosted: true } }, { remote: false })).body;
  const names = (await assistant(MCP, made.code).say('tools/list')).tools.map((tool) => tool.name);
  assert.ok(!names.includes('get_review') && !names.includes('answer_review'));
  const local = await host.client().call('connections/reviewer',
    { workspace, version: 1, task: 1, round: invited.round, command: 'read' },
    { remote: false, headers: { 'x-veritas-reviewer': keys.hosted } });
  assert.equal(local.status, 403, 'A hosted key works only on the hosted address');

  // Removing the entry ends access at once.
  await register(entry('local', true));
  assert.equal(await status(keys.hosted), 401);
  console.log(JSON.stringify({ offWithoutAnEntry: true, unqualifiedCannotReview: true, oneSealedAnswer: true,
    keysStaySeparate: true, removalEndsAccess: true }));
} finally {
  await host.stop();
  await rm(temp, { recursive: true, force: true });
}
